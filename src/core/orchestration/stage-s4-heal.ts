import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import {
  computeAdaptiveBlastRadiusLimits,
  computeWorkspaceStateHash,
  detectBandAidPatchSmells,
  extractSalientErrorExcerpt,
  formatBlastRadiusSummary,
  hasGateLayerProgressed,
  measureDiffBlastRadius,
  normalizeErrorFingerprint,
  RepairLoopGuard,
  selectRepairStrategy,
} from '../anti-loop.js';
import {
  commitAllAsync,
  getWorkingDiffAsync,
  restoreFilesFromHeadAsync,
  verifyTestLock,
  type TestLockManifest,
} from '../git.js';
import { scanDestructiveMigrations } from '../migration-guard.js';
import { runMobileChecks } from '../mobile-verifier.js';
import type { StackProfile } from '../profiles/types.js';
import { auditPrototypeToProductionParity } from '../qa/pixel-parity.js';
import { evaluateWorkspaceQuality, findResidualDebugTraces } from '../quality-gate.js';
import { redactSecrets, scanWorkspaceSecurity } from '../security.js';
import type { FastAutoFixConfig, GateLayer, ProjectRecord, RepairAttemptRecord, RunRecord, StageId, TaskSlice } from '../types.js';
import { MAX_QA_ARBITRATION_ROUNDS, tryIndependentQaTestArbitration } from './qa-arbitration.js';
import { inspectSelfContradictoryTestDeadlocks } from './stage-contracts.js';
import {
  readJsonFileSafe,
  TERMINAL_STOP_VERDICTS,
  type GateFailureInfo,
  type OrchestratorHost,
  type S4Progress,
  type StageOutcome,
} from './types.js';

const SLICE_SCOPE_RANK: Record<string, number> = {
  database: 0,
  backend: 1,
  frontend: 2,
  mobile: 2,
  integration: 3,
};

export function orderSlicesByDependencyTier<
  T extends { id: string; scope?: string; title?: string; acceptanceCriteria?: string[] },
>(slices: T[]): T[] {
  const laterSliceHasAc1 = slices
    .slice(1)
    .some((s) => (s.acceptanceCriteria ?? []).some((ac) => /^\s*AC-0*1\b/i.test(ac)));
  return slices
    .map((s, idx) => {
      const scopeLower = (s.scope ?? '').toLowerCase();
      let rank = SLICE_SCOPE_RANK[scopeLower] ?? 2;
      if (scopeLower === 'integration' && idx === 0 && slices.length > 1) {
        const hasAc1 = !laterSliceHasAc1 && (s.acceptanceCriteria ?? []).some((ac) => /^\s*AC-0*1\b/i.test(ac));
        const hasFoundationTitle = /(?:底座|基础架构|鉴权|会话|初始化|数据库|foundation|auth|bootstrap|schema)/i.test(s.title ?? '');
        if (hasAc1 || hasFoundationTitle) rank = 1;
      }
      return { s, idx, rank };
    })
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
    .map((x) => x.s);
}

function hasLockedTestRequiringRecordInput(workspacePath: string): boolean {
  for (const rel of ['.maestro/smoke-flow.yaml', '.maestro/offline-resilience.yaml', '.pipeline/acceptance-scenarios.json', 'tests/acceptance.test.mjs']) {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      if (/\brecord-input\b/.test(fs.readFileSync(abs, 'utf8'))) return true;
    } catch { /* ignore */ }
  }
  return false;
}

export async function inspectS4MobileClientReadiness(workspacePath: string): Promise<string[]> {
  const appEntry = path.join(workspacePath, 'app/App.tsx');
  if (!fs.existsSync(appEntry)) return [];
  const issues: string[] = [];

  const hasProto = fs.existsSync(path.join(workspacePath, '.pipeline/design-prototype.html'));
  const specAbs = path.join(workspacePath, '.pipeline/02-spec.md');
  const specText = fs.existsSync(specAbs) ? fs.readFileSync(specAbs, 'utf8') : '';
  const isBespokeNonRecordsDomain =
    /\/api\/v\d+\/(?!records\b)[a-z]/i.test(specText) && !/\/api\/records\b/i.test(specText);

  if (hasProto || isBespokeNonRecordsDomain) {
    const appSrc = fs.readFileSync(appEntry, 'utf8');
    const usesLegacyRecordScaffold = /\.\/src\/components\/RecordCard\b|\buseRecordsStore\b|\bfunction\s+RecordsScreen\b/.test(appSrc);
    if (
      usesLegacyRecordScaffold &&
      (appSrc.split(/\r?\n/).length < 90 || (isBespokeNonRecordsDomain && !hasLockedTestRequiringRecordInput(workspacePath)))
    ) {
      issues.push('[MOBILE_SCAFFOLD_UNIMPLEMENTED] app/App.tsx 仍使用默认 RecordCard / useRecordsStore 脚手架演示页代替真实业务主流程，尚未按已确认的 S2 设计稿与产品规格实现真实移动端业务屏幕与 API 对接（请基于 app/src/design/tokens.ts 与 PrototypeIcons.tsx 按职责拆分为 <=450 行模块实现全部主导航屏幕）');
    }
    if (/\bPlaceholder(?:Screen|Tab|View|Page)\b/.test(appSrc)) {
      issues.push('[NO_PLACEHOLDER_SCREEN] app/App.tsx 存在 PlaceholderScreen 占位 Tab，所有底部导航 Tab 必须实现完整的业务交互与真实接口数据流，禁止使用占位空壳页');
    }
  }

  if (hasProto) {
    const parityCriticals = auditPrototypeToProductionParity(workspacePath).filter(
      (f) => f.severity === 'critical' && !f.title.includes('像素差异')
    );
    for (const f of parityCriticals) {
      issues.push(`[MOBILE_DESIGN_PARITY] ${f.title}：${f.detail}`);
    }
  }

  const mobChecks = await runMobileChecks(workspacePath);
  const maestroSync = mobChecks.find((c) => c.id === 'MOBILE_MAESTRO_TESTID_SYNC' && !c.passed);
  if (maestroSync) {
    issues.push(`[MOBILE_MAESTRO_TESTID_SYNC] ${maestroSync.detail}`);
  }
  return issues;
}

export async function restoreFrozenSpecIfTampered(ws: string): Promise<boolean> {
  if (!fs.existsSync(path.join(ws, '.git'))) return false;
  try {
    const { stdout } = await execFileAsync('git', ['diff', '--name-only', 'HEAD', '--', '.pipeline/02-spec.md'], { cwd: ws });
    if (!stdout.trim()) return false;
    await restoreFilesFromHeadAsync(ws, ['.pipeline/02-spec.md']);
    return true;
  } catch {
    return false;
  }
}

function purgeUntrackedScratchDebugScripts(ws: string): string[] {
  if (!fs.existsSync(ws)) return [];
  let pkgRaw = '';
  const pkgPath = path.join(ws, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try { pkgRaw = fs.readFileSync(pkgPath, 'utf8'); } catch { /* ignore */ }
  }
  const lockedSet = new Set<string>();
  const lockPath = path.join(ws, '.pipeline/test-lock.json');
  if (fs.existsSync(lockPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { files?: Record<string, string> };
      for (const rel of Object.keys(parsed.files ?? {})) lockedSet.add(rel.replace(/\\/g, '/'));
    } catch { /* ignore */ }
  }
  const removed: string[] = [];
  const scratchRe = /^(?:_(?:debug|tmp|scratch|probe|diag)|tmp[-_](?:run|test|debug|probe|check|repro|acceptance))[^/]*\.(?:m?js|cjs|ts|json)$/i;
  for (const dirRel of ['.', 'scripts', 'backend/scripts', 'tests']) {
    const dirAbs = path.join(ws, dirRel);
    if (!fs.existsSync(dirAbs)) continue;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isFile() || !scratchRe.test(ent.name)) continue;
      const rel = dirRel === '.' ? ent.name : `${dirRel}/${ent.name}`;
      if (lockedSet.has(rel) || pkgRaw.includes(ent.name)) continue;
      try {
        fs.unlinkSync(path.join(ws, rel));
        removed.push(rel);
      } catch { /* ignore */ }
    }
  }
  return removed;
}

export function isFastAutoFixEligible(layer: GateLayer, errorOutput: string): boolean {
  if (/GOD_FILE_MONOLITH|NO_PLACEHOLDER_SCREEN|MOBILE_SCAFFOLD_UNIMPLEMENTED/i.test(errorOutput)) return false;
  if (layer === 'L1_STATIC') return true;
  if (layer === 'L1_SECURITY') {
    return /MISSING_SECURITY_HEADER|CSP|X-Content-Type-Options|X-Frame-Options|Referrer-Policy|NO_INLINE_EVENT|NO_TS_SUPPRESSION|RESIDUAL_DEBUG_TRACE/i.test(errorOutput);
  }
  return false;
}

export function isSilentLogicAssertionFailure(layer: string, output: string): boolean {
  if (layer !== 'L2_TEST') return false;
  if (/SyntaxError|Cannot find module|ERR_MODULE_NOT_FOUND|TypeError:.*is not a function|\bTS\d{4}\b/i.test(output)) return false;
  return /AssertionError|ERR_ASSERTION|strictEqual|deepStrictEqual|\bExpected\b|期望 HTTP|toBe\(|toEqual\(/i.test(output);
}

export function trimGateExcerpt(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean.replace(/[。\s]+$/, '');
  let cut = clean.slice(0, maxLen);
  const boundary = Math.max(
    cut.lastIndexOf(' '),
    cut.lastIndexOf(' | '),
    cut.lastIndexOf('；'),
    cut.lastIndexOf(';'),
    cut.lastIndexOf(','),
  );
  if (boundary >= Math.floor(maxLen * 0.6)) cut = cut.slice(0, boundary);
  cut = cut
    .replace(/[\s,.;:：；，、([{\-`]+$/, '')
    .replace(/\s*\([a-zA-Z0-9_./-]*$/, '')
    .replace(/[\s,.;:：；，、([{\-`]+$/, '');
  return `${cut}…`;
}

export function clearS4Progress(ws: string): void {
  try {
    const f = path.join(ws, '.pipeline/s4-progress.json');
    if (fs.existsSync(f)) fs.unlinkSync(f);
  } catch { /* non-fatal */ }
}

function loadS4Progress(ws: string, runId: string, iterationNo: number): S4Progress {
  const p = readJsonFileSafe<Partial<S4Progress>>(ws, '.pipeline/s4-progress.json');
  return p && p.runId === runId && p.iterationNo === iterationNo
    ? {
        runId,
        iterationNo,
        draftedSlices: Array.isArray(p.draftedSlices) ? [...p.draftedSlices] : [],
        verifiedSlices: Array.isArray(p.verifiedSlices) ? [...p.verifiedSlices] : [],
        ...(typeof p.fullGateVerified === 'boolean' ? { fullGateVerified: p.fullGateVerified } : {}),
      }
    : { runId, iterationNo, draftedSlices: [], verifiedSlices: [] };
}

export function hasUnfinishedS4FullGateProgress(
  ws: string,
  runId: string,
  iterationNo: number,
  activeTasks: TaskSlice[],
): boolean {
  const p = readJsonFileSafe<Partial<S4Progress>>(ws, '.pipeline/s4-progress.json');
  if (!p || p.runId !== runId || p.iterationNo !== iterationNo) return false;
  if (p.fullGateVerified === false) return true;
  const activeIds = new Set(activeTasks.map((t) => t.id));
  const verifiedSet = new Set(Array.isArray(p.verifiedSlices) ? p.verifiedSlices : []);
  const drafted = Array.isArray(p.draftedSlices) ? p.draftedSlices : [];
  if (drafted.some((id) => !activeIds.has(id) && !verifiedSet.has(id))) return true;
  return activeTasks.some((t) => !verifiedSet.has(t.id));
}

function saveS4Progress(ws: string, progress: S4Progress): void {
  try {
    const f = path.join(ws, '.pipeline/s4-progress.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `${JSON.stringify(progress, null, 2)}\n`, 'utf8');
  } catch { /* non-fatal */ }
}

function coalesceExcessTaskSlices(tasks: TaskSlice[], maxSlices = 3): TaskSlice[] {
  if (tasks.length <= maxSlices) return tasks;
  const out: TaskSlice[] = [];
  for (let g = 0, cur = 0; g < maxSlices && cur < tasks.length; g++) {
    const take = Math.ceil((tasks.length - cur) / (maxSlices - g));
    const chunk = tasks.slice(cur, cur += take);
    out.push(chunk.length === 1 ? chunk[0]! : {
      id: `${chunk[0]!.id}_${chunk.at(-1)!.id}`,
      title: chunk.map((t) => t.title).join(' + ').slice(0, 140),
      scope: chunk[0]!.scope,
      description: chunk.map((t) => `[${t.id}] ${t.title}: ${t.description}`).join('\n'),
      acceptanceCriteria: [...new Set(chunk.flatMap((t) => t.acceptanceCriteria ?? []))],
      testFiles: [...new Set(chunk.flatMap((t) => t.testFiles ?? []))],
    });
  }
  return out;
}

async function healCorruptedWorkingFilesFromHead(host: OrchestratorHost, ws: string): Promise<string[]> {
  if (!fs.existsSync(ws)) return [];
  const corrupted: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && fs.statSync(abs).size <= 256 * 1024) {
        const raw = fs.readFileSync(abs, 'utf8').trim();
        if ((/^<(?:read|view|cat|open|file_view|tool_call|seed:tool_call)\b[\s\S]*>$/i.test(raw) && raw.length < 512) || (raw.includes('<<<<<<< SEARCH') && raw.includes('>>>>>>> REPLACE'))) {
          corrupted.push(path.relative(ws, abs).replace(/\\/g, '/'));
        }
      }
    }
  };
  for (const sub of ['src', 'public', 'app', 'migrations']) walk(path.join(ws, sub));
  if (corrupted.length) {
    await restoreFilesFromHeadAsync(ws, corrupted);
    host.invalidateWorkspaceView(ws);
  }
  return corrupted;
}

async function checkTestLockOrPause(
  host: OrchestratorHost,
  ws: string,
  run: RunRecord,
  lockManifest: TestLockManifest,
  lockedTestFiles: string[]
): Promise<string | null> {
  const check = verifyTestLock(ws, lockManifest);
  if (check.valid) return null;
  const tamperDiff = redactSecrets(await getWorkingDiffAsync(ws));
  await restoreFilesFromHeadAsync(ws, lockedTestFiles);
  const msg = `检测到锁定测试文件被篡改（已自动从 Git 还原测试文件并熔断）：${check.tamperedFiles.join(', ')}`;
  host.recordAudit(run, 'test_lock_violation', 'S4_BUILD_HEAL', 'guardrail', msg, { tamperedFiles: check.tamperedFiles, evidenceDiff: tamperDiff.slice(0, 1200) });
  host.pauseAtGate(run, 'S4_BUILD_HEAL', 'GATE_CIRCUIT_BREAKER', '安全熔断：锁定测试文件被篡改（已自动还原）', msg);
  return msg;
}

export async function runVerificationGates(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  profile: StackProfile,
  signal: AbortSignal,
  options?: { compileAndMigrateOnly?: boolean; stageId?: StageId }
): Promise<GateFailureInfo | null> {
  const activeStageId: StageId = options?.stageId ?? 'S4_BUILD_HEAL';
  const bf = host.resolveBrownfieldContext(project, profile);
  const sec = scanWorkspaceSecurity(project.workspacePath, { changedFilesOnly: bf.changedFilesOnly });
  if (!sec.passed) {
    const out = sec.findings.map((f) => `[${f.severity.toUpperCase()} ${f.rule}] ${f.file}: ${f.detail}`).join('\n');
    host.recordAudit(run, 'security_scan_failed', activeStageId, 'security-gate', `[FAIL] L1 安全扫描发现 ${sec.findings.length} 项高危风险`, { findings: sec.findings });
    return { layer: 'L1_SECURITY', output: out };
  }

  const mig = scanDestructiveMigrations(project.workspacePath);
  if (!mig.passed) {
    if (!host.db.listGates(run.id).some((g) => g.gateKey === 'GATE_DESTRUCTIVE_SQL' && g.status === 'approved')) {
      const out = mig.findings.map((f) => `[DESTRUCTIVE_SQL ${f.rule}] ${f.file}: ${f.detail}`).join('\n');
      host.recordAudit(run, 'migration_guard_failed', activeStageId, 'migration-guard', `[INTERCEPTED] 破坏性 SQL 迁移门禁拦截 ${mig.findings.length} 项危险 DDL，转入人工高危审批`, { findings: mig.findings });
      return { layer: 'L1_SECURITY', output: out, destructiveSqlFindings: mig.findings };
    }
    host.recordAudit(run, 'migration_guard_human_approved', activeStageId, 'migration-guard', `[APPROVED] 破坏性 SQL 迁移已获人工高危卡点授权放行（${mig.findings.length} 处）`, { findings: mig.findings });
  }
  host.recordAudit(run, 'security_scan_passed', activeStageId, 'security-gate', bf.isBrownfield ? `[PASS] L1 增量静态安全（Diff-Only · ${bf.changedFilesOnly?.length ?? 0} 个改动文件）与破坏性 SQL 迁移双门禁通过` : '[PASS] L1 静态安全与破坏性 SQL 迁移双门禁通过', {});

  const blockers = evaluateWorkspaceQuality(project.workspacePath, profile.targetType, { changedFilesOnly: bf.changedFilesOnly, isBrownfield: bf.isBrownfield }).blockers.filter((b) => b.category === 'code_quality');
  if (blockers.length) {
    const out = blockers.map((b) => `[${b.rule}] ${b.file}: ${b.detail}`).join('\n');
    host.recordAudit(run, 'code_quality_failed', activeStageId, 'quality-gate', `[FAIL] L1 代码质量门禁拦截 ${blockers.length} 项阻塞问题`, { blockers });
    return { layer: 'L1_STATIC', output: out };
  }

  const checks: Array<{ layer: GateLayer; name: string; command: string | null }> = options?.compileAndMigrateOnly
    ? [{ layer: 'L1_STATIC', name: 'typecheck', command: bf.commands.typecheck }, { layer: 'L2_TEST', name: 'migrate', command: bf.commands.migrate }]
    : [
        { layer: 'L1_STATIC', name: 'typecheck', command: bf.commands.typecheck },
        { layer: 'L1_STATIC', name: 'build', command: bf.commands.build },
        { layer: 'L2_TEST', name: 'migrate', command: bf.commands.migrate },
        { layer: 'L2_TEST', name: 'acceptance-test', command: bf.commands.test },
        { layer: 'L3_E2E', name: 'e2e-smoke', command: bf.commands.e2e },
      ];
  for (const c of checks) {
    if (!c.command) continue;
    const r = await host.runProfileCommand(project, run, activeStageId, c.name, c.command, signal);
    if (!r.ok) return { layer: c.layer, output: r.output, command: c.command };
  }

  if (
    !options?.compileAndMigrateOnly &&
    !bf.isBrownfield &&
    profile.targetType === 'mobile' &&
    host.runners.get(project.runnerId).info.kind !== 'builtin'
  ) {
    const mobileReadinessErrors = await inspectS4MobileClientReadiness(project.workspacePath);
    if (mobileReadinessErrors.length > 0) {
      const out = mobileReadinessErrors.join('\n');
      host.recordAudit(run, 's4_mobile_readiness_failed', activeStageId, 'mobile-gate', `[FAIL] S4 移动端客户端契约与 Maestro testID 校验拦截 ${mobileReadinessErrors.length} 项未实现项`, { errors: mobileReadinessErrors });
      return { layer: 'L2_TEST', output: out };
    }
  }
  return null;
}

export async function runBuildAndSelfHealStage(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  profile: StackProfile,
  humanFeedback: string | null,
  signal: AbortSignal
): Promise<StageOutcome> {
  const ws = project.workspacePath;
  const healedFiles = await healCorruptedWorkingFilesFromHead(host, ws);
  if (healedFiles.length) host.recordAudit(run, 'corrupted_files_healed', 'S4_BUILD_HEAL', 'guardrail', `已自动从最近一次干净 Git 基线恢复受损源码文件：${healedFiles.join(', ')}`, { healedFiles });

  const rawTasks = host.loadTaskSlices(ws);
  const lockManifest = host.loadTestLock(ws);
  const lockedTestFiles = Object.keys(lockManifest.files);
  const allArtifacts: string[] = [];
  const progress = loadS4Progress(ws, run.id, run.iterationNo);

  let tasks = rawTasks;
  if (!progress.draftedSlices.length && !progress.verifiedSlices.length) {
    if (tasks.length > 3) {
      tasks = coalesceExcessTaskSlices(tasks, 3);
      host.appendLiveLog(run, 'S4_BUILD_HEAL', 'system:pipeline', 'stdout', `ⓘ 已将 ${rawTasks.length} 个细碎子任务合并为 ${tasks.length} 个高内聚开发里程碑，减少跨文件反复改写\n`, ws);
      host.recordAudit(run, 'slices_coalesced', 'S4_BUILD_HEAL', 'orchestrator', `检测到任务切片过碎（${rawTasks.length} 个微切片），已自动收敛合并为 ${tasks.length} 个高内聚垂直里程碑，防止跨切片反复覆盖路由与状态引发冗余修复循环`, { originalCount: rawTasks.length, coalescedCount: tasks.length });
    }
    const ordered = orderSlicesByDependencyTier(tasks);
    const orderChanged = ordered.some((s, idx) => s.id !== tasks[idx]?.id);
    tasks = ordered;
    if (rawTasks.length > 3 || orderChanged) {
      try { fs.writeFileSync(path.join(ws, '.pipeline/03-tasks.json'), `${JSON.stringify({ iterationNo: run.iterationNo, tasks }, null, 2)}\n`, 'utf8'); } catch { /* non-fatal */ }
    }
    if (orderChanged) {
      host.appendLiveLog(run, 'S4_BUILD_HEAL', 'system:pipeline', 'stdout', `ⓘ 已按依赖拓扑自动重排切片顺序（数据层/后端优先 → 客户端/集成）：${tasks.map((t) => `${t.id}(${t.scope})`).join(' → ')}\n`, ws);
    }
  }

  const allGates = host.db.listGates(run.id);
  const lgApproved = allGates.some((g) => g.gateKey === 'GATE_LOOP_GUARD' && (g.status === 'approved' || g.status === 'changes_requested'));
  const overrides = allGates.filter((g) => (g.gateKey === 'GATE_CIRCUIT_BREAKER' || g.gateKey === 'GATE_LOOP_GUARD') && (g.status === 'approved' || g.status === 'changes_requested')).length;
  const lgLimits = computeAdaptiveBlastRadiusLimits(ws, { approvedOverride: lgApproved });
  const isNonBuiltin = host.runners.get(project.runnerId).info.kind !== 'builtin';
  let qaArbitrationRounds = 0;
  const computeRepairCaps = (curRun: RunRecord) => {
    const baseCap = Math.max(1, curRun.maxRepairAttempts);
    const maxSliceAttempts = baseCap * (1 + overrides);
    const maxRunRepairs = Math.min(24, Math.max(baseCap + 4, baseCap * 2)) + overrides * baseCap;
    return { baseCap, maxSliceAttempts, maxRunRepairs };
  };

  const activeTaskIdSet = new Set(tasks.map((t) => t.id));
  const hasFoldedUnverifiedDraft = progress.draftedSlices.some(
    (id) => !activeTaskIdSet.has(id) && !progress.verifiedSlices.includes(id),
  );

  for (let sliceIdx = 0; sliceIdx < tasks.length; sliceIdx++) {
    const slice = tasks[sliceIdx]!;
    const isInter = sliceIdx < tasks.length - 1;
    if (signal.aborted) return { summary: '运行已中止', artifacts: allArtifacts, pausedForGate: true };
    const canSkipVerified =
      progress.verifiedSlices.includes(slice.id) &&
      (isInter || (progress.fullGateVerified !== false && !hasFoldedUnverifiedDraft));
    if (canSkipVerified) continue;
    if (!isInter && progress.verifiedSlices.includes(slice.id)) {
      progress.verifiedSlices = progress.verifiedSlices.filter((id) => id !== slice.id);
      progress.fullGateVerified = false;
      saveS4Progress(ws, progress);
    }

    const sliceProject = host.db.getProject(project.id) ?? project;
    const sliceRun = host.db.getRun(run.id) ?? run;
    const verOpts = { compileAndMigrateOnly: isInter };
    if (!progress.draftedSlices.includes(slice.id)) {
      const buildRes = await host.invokeRunner(sliceProject, sliceRun, { role: 'fullstack-coder', stageId: 'S4_BUILD_HEAL', projectName: sliceProject.name, slug: sliceProject.slug, requirement: sliceProject.requirement, profile, workspacePath: ws, humanFeedback, slice, lockedTestFiles, signal });
      purgeUntrackedScratchDebugScripts(ws);
      allArtifacts.push(...buildRes.filesWritten);
      const tamperMsg = await checkTestLockOrPause(host, ws, run, lockManifest, lockedTestFiles);
      if (tamperMsg) return { summary: tamperMsg, artifacts: allArtifacts, pausedForGate: true };
      if (await restoreFrozenSpecIfTampered(ws)) {
        host.appendLiveLog(run, 'S4_BUILD_HEAL', 'verifier:s4', 'stderr', '🔒 检测到 S4 尝试篡改已冻结的规格契约 (.pipeline/02-spec.md)，已自动还原为冻结基线\n', ws);
        host.recordAudit(run, 's4_frozen_spec_restored', 'S4_BUILD_HEAL', 'guardrail', '已自动还原被 S4 修改的冻结规格契约 .pipeline/02-spec.md', { sliceId: slice.id });
      }
      await host.flushRunLogWrites(run.id);
      await commitAllAsync(ws, `feat(s4): initial implementation for ${slice.id}`);
      host.invalidateWorkspaceView(ws);
      progress.draftedSlices.push(slice.id);
      saveS4Progress(ws, progress);
    } else {
      host.recordAudit(run, 'slice_draft_resumed', 'S4_BUILD_HEAL', 'orchestrator', `断点续跑：切片 ${slice.id} 已具备初始实现基线，跳过重复生成并直接衔接门禁与自愈修复环${lgApproved ? '（人工已授权放宽单轮修复半径至 16 文件 / 2400 行）' : ''}`, { sliceId: slice.id, loopGuardApproved: lgApproved });
    }

    let guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), lgLimits);
    const persisted = host.db
      .listRepairAttempts(run.id)
      .filter((r) => r.sliceId === slice.id || (!isInter && !activeTaskIdSet.has(r.sliceId) && r.sliceId !== 'S5_VERIFY'));
    guard.hydrateFromPersistedAttempts(persisted, { clearTerminalBlockForHumanOverride: overrides > 0 });
    let attempt = persisted.length, seeded = false, currentFailure: GateFailureInfo | null = null;
    let l2PivotCount = 0;
    let pendingPivotMemo = '';
    let emptyPatchRetries = 0, emptyPatchNudge = false;

    while (true) {
      if (signal.aborted) return { summary: '运行已中止', artifacts: allArtifacts, pausedForGate: true };
      const tamperMsg = await checkTestLockOrPause(host, ws, run, lockManifest, lockedTestFiles);
      if (tamperMsg) return { summary: tamperMsg, artifacts: allArtifacts, pausedForGate: true };

      const curProject = host.db.getProject(project.id) ?? project;
      const curRun = host.db.getRun(run.id) ?? run;
      if (curRun.status === 'cancelled' || curRun.status === 'waiting_gate') {
        return { summary: '运行已暂停或中止', artifacts: allArtifacts, pausedForGate: true };
      }
      const fail: GateFailureInfo | null = currentFailure ?? (await runVerificationGates(host, curProject, curRun, profile, signal, verOpts));
      if (!fail) {
        if (!progress.verifiedSlices.includes(slice.id)) progress.verifiedSlices.push(slice.id);
        progress.fullGateVerified = !isInter;
        saveS4Progress(ws, progress);
        host.appendLiveLog(run, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', `✓ 里程碑 ${sliceIdx + 1}/${tasks.length} [${slice.id}] 静态安全、SQL 迁移保护与门禁校验通过\n`, ws);
        host.recordAudit(run, 'slice_verified', 'S4_BUILD_HEAL', 'verifier', isInter ? `切片 ${slice.id} (${sliceIdx + 1}/${tasks.length}) 通过 L1 安全/静态语法/质量门禁与数据库迁移校验（全量验收测试将在末位切片完成后统一执行）` : `切片 ${slice.id} 通过安全/迁移扫描、L1/L2/L3 门禁与测试锁校验`, { sliceId: slice.id, repairRounds: attempt, compileAndMigrateOnly: isInter });
        break;
      }

      if (fail.destructiveSqlFindings?.length) {
        const filesList = [...new Set(fail.destructiveSqlFindings.map((f) => `${f.file} (${f.rule})`))].join(', ');
        const desc = `执行数据库迁移前拦截到高危破坏性 DDL：${filesList}。若属预期清理操作请由管理员批准放行；若属 AI 误写请打回修订为兼容迁移。`;
        host.pauseAtGate(run, 'S4_BUILD_HEAL', 'GATE_DESTRUCTIVE_SQL', `高危变更拦截：检测到破坏性 SQL 迁移（${fail.destructiveSqlFindings.length} 处）`, desc);
        return { summary: desc, artifacts: allArtifacts, pausedForGate: true };
      }

      if (fail.layer === 'L1_SECURITY' && lockedTestFiles.length) {
        const lines = fail.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length && lines.every((l) => lockedTestFiles.some((lf) => l.includes(lf)))) {
          if (qaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS && !signal.aborted) {
            qaArbitrationRounds++;
            const arb = await tryIndependentQaTestArbitration({
              host, project: curProject, run: curRun, profile, stageId: 'S4_BUILD_HEAL',
              lockedTestFiles, lockManifest, conflictSummary: `锁定测试文件触发 L1_SECURITY 静态安全告警：${fail.output.slice(0, 400)}`,
              errorOutput: fail.output, round: qaArbitrationRounds, signal,
            });
            if (arb.resolved) {
              currentFailure = null;
              guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), lgLimits);
              seeded = false;
              continue;
            }
          }
          const msg = `检测到 S3 已锁定测试文件触发 L1_SECURITY（S4 无权修改锁定测试，强行重试会陷入死循环）。请直接点击「打回重跑本阶段」自动回退 S3 修正并重新加锁：${fail.output.slice(0, 320)}`;
          host.recordAudit(run, 'locked_test_deadlock_guard', 'S4_BUILD_HEAL', 'orchestrator', msg, { sliceId: slice.id, lockedTestFiles });
          host.pauseAtGate(run, 'S4_BUILD_HEAL', 'GATE_LOOP_GUARD', '锁定测试冲突拦截（需回退 S3 修正）', msg);
          return { summary: msg, artifacts: allArtifacts, pausedForGate: true };
        }
      }

      if (
        fail.layer === 'L3_E2E' &&
        isNonBuiltin &&
        lockedTestFiles.includes('tests/mobile-contract-e2e.mjs') &&
        qaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS &&
        !signal.aborted
      ) {
        const staleE2eDeadlocks = inspectSelfContradictoryTestDeadlocks(ws, ['tests/mobile-contract-e2e.mjs']);
        if (staleE2eDeadlocks.length > 0) {
          qaArbitrationRounds++;
          const arb = await tryIndependentQaTestArbitration({
            host,
            project: curProject,
            run: curRun,
            profile,
            stageId: 'S4_BUILD_HEAL',
            lockedTestFiles,
            lockManifest,
            conflictSummary: staleE2eDeadlocks[0]!,
            errorOutput: fail.output,
            round: qaArbitrationRounds,
            signal,
          });
          if (arb.resolved) {
            Object.assign(lockManifest, host.loadTestLock(ws));
            currentFailure = null;
            guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), lgLimits);
            seeded = false;
            continue;
          }
        }
      }

      const fp = !seeded ? guard.recordInitialFailure(fail.layer, fail.output) : normalizeErrorFingerprint(fail.layer, fail.output);
      seeded = true;
      attempt++;
      const { baseCap, maxSliceAttempts, maxRunRepairs } = computeRepairCaps(curRun);
      const totalSoFar = host.db.listRepairAttempts(run.id).filter((r) => r.sliceId !== 'S5_VERIFY').length;
      const canExtend = attempt > maxSliceAttempts && attempt <= maxSliceAttempts + 3 && totalSoFar + 1 <= maxRunRepairs && guard.isMakingMonotonicProgress();
      if (canExtend) {
        host.recordAudit(curRun, 'repair_budget_auto_extended', 'S4_BUILD_HEAL', 'orchestrator', `切片 ${slice.id} 处于单调收敛进展（每轮均解决不同错误指纹且无死循环），按进展感知策略自动顺延至第 ${attempt} 轮继续收口（免人工中断）`, { sliceId: slice.id, attempt, baseSliceCap: maxSliceAttempts, errorFingerprint: fp });
      } else if (attempt > maxSliceAttempts || totalSoFar + 1 > maxRunRepairs) {
        const hitGlobal = attempt <= maxSliceAttempts + 3 && totalSoFar + 1 > maxRunRepairs;
        const salient = extractSalientErrorExcerpt(fail.output, 280);
        const msg = hitGlobal ? `本轮流水线累计自动修复已达全局防无限循环上限 (${maxRunRepairs} 轮)，已自动熔断转人工介入（当前切片 ${slice.id}，最近报错指纹 ${fp}）：${salient}` : `切片 ${slice.id} 达到最大自动修复上限 (${maxSliceAttempts} 轮)，已自动熔断转人工介入。最近报错指纹 ${fp}：${salient}`;
        host.recordAudit(curRun, 'circuit_breaker_triggered', 'S4_BUILD_HEAL', 'orchestrator', msg, { sliceId: slice.id, gateLayer: fail.layer, errorFingerprint: fp, hitGlobalCap: hitGlobal });
        host.pauseAtGate(curRun, 'S4_BUILD_HEAL', 'GATE_CIRCUIT_BREAKER', hitGlobal ? `全局修复上限熔断：累计自动修复已达 ${maxRunRepairs} 轮` : `自动修复熔断：切片 ${slice.id} 达到最大轮次上限`, msg);
        return { summary: msg, artifacts: allArtifacts, pausedForGate: true };
      }

      const effectiveMaxBudget = Math.max(curRun.maxBudgetUsd, curProject.maxBudgetUsd);
      if (curRun.estimatedCostUsd > effectiveMaxBudget) {
        host.pauseAtGate(curRun, 'S4_BUILD_HEAL', 'GATE_BUDGET_EXCEEDED', `修复循环成本熔断：$${curRun.estimatedCostUsd.toFixed(4)} / $${effectiveMaxBudget.toFixed(2)}`, `切片 ${slice.id} 在第 ${attempt} 轮修复前超出成本预算，已暂停等待人工确认。`);
        return { summary: '超出预算已熔断', artifacts: allArtifacts, pausedForGate: true };
      }

      const strategy = selectRepairStrategy(((attempt - 1) % baseCap) + 1);
      const justResumedFromOverride = overrides > 0 && attempt === persisted.length + 1;
      let deadEndMemo = pendingPivotMemo;
      pendingPivotMemo = '';
      if (!deadEndMemo && attempt >= 3 && strategy.strategy === 'architectural_escalation' && !justResumedFromOverride && !guard.isMakingMonotonicProgress() && l2PivotCount < 2 && !signal.aborted) {
        const prePivotDiff = await getWorkingDiffAsync(ws);
        if (prePivotDiff.trim()) {
          await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
          l2PivotCount++;
          deadEndMemo = guard.buildDeadEndMemo();
          host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', `↺ [L2 死路重置 #${l2PivotCount}] 连续修补未收敛，已回滚脏补丁至本切片绿灯基准并注入《死路备忘录》，强制换路重写…\n`, ws);
          host.recordAudit(curRun, 's4_l2_dead_end_pivot', 'S4_BUILD_HEAL', 'orchestrator', `切片 ${slice.id} 触发 L2 死路重置 (#${l2PivotCount})：已回滚脏补丁并注入死路备忘录强制换路`, { sliceId: slice.id, attempt, pivotCount: l2PivotCount });
        }
      }
      const whiteBoxDirective =
        attempt >= 2 && isSilentLogicAssertionFailure(fail.layer, fail.output)
          ? '\n\nWHITE-BOX DIAGNOSTIC PROTOCOL (silent logic mismatch): Do NOT guess blindly. First inspect/instrument the failing path with temporary structured "[DEBUG_TRACE]" console logs, run the failing test to observe real runtime inputs/outputs, fix the root cause, and REMOVE ALL "[DEBUG_TRACE]" logs before finishing.'
          : '';
      const effectiveInstruction = (emptyPatchNudge
        ? `${strategy.instruction}\n\nIMPORTANT: Your previous turn produced ZERO file edits (empty patch). You MUST call your file-editing tool right now to apply a concrete root-cause fix on disk.`
        : strategy.instruction) + (deadEndMemo ? `\n\n${deadEndMemo}` : '') + whiteBoxDirective;
      emptyPatchNudge = false;
      host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', `↻ 门禁 [${fail.layer}] 未通过，启动第 ${attempt}/${maxSliceAttempts} 轮自动根因修复（策略：${strategy.strategy}）\n`, ws);
      host.recordAudit(curRun, 'repair_started', 'S4_BUILD_HEAL', 'repair-engineer', `[${fail.layer} · fp=${fp} · ${strategy.strategy}] 启动第 ${attempt}/${maxSliceAttempts} 轮根因自愈（全局累计 ${totalSoFar + 1}/${maxRunRepairs}）`, { sliceId: slice.id, errorFingerprint: fp, strategy: strategy.strategy, error: fail.output.slice(0, 600) });

      const fastCfg = typeof host.db?.getAppSetting === 'function'
        ? host.db.getAppSetting<FastAutoFixConfig>('fast_autofix_config')
        : null;
      const useFastAutoFix = Boolean(
        fastCfg?.enabled &&
        fastCfg.runnerId &&
        attempt <= 2 &&
        isFastAutoFixEligible(fail.layer, fail.output)
      );
      if (useFastAutoFix && fastCfg?.runnerId) {
        host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', `⚡ [AutoFix 快修工] 静态/轻门禁已路由至高速通道 (${fastCfg.runnerId}${fastCfg.model ? ` · ${fastCfg.model}` : ''}) 秒级修复…\n`, ws);
        host.recordAudit(curRun, 'fast_autofix_routed', 'S4_BUILD_HEAL', 'orchestrator', `静态/轻门禁 (${fail.layer}) 已路由至 Fast AutoFix 高速通道: ${fastCfg.runnerId}${fastCfg.model ? ` / ${fastCfg.model}` : ''}`, { sliceId: slice.id, attempt, runnerId: fastCfg.runnerId, model: fastCfg.model });
      }
      const allowS4ModularSplit = /GOD_FILE_MONOLITH|MOBILE_SCAFFOLD_UNIMPLEMENTED|NO_PLACEHOLDER_SCREEN/i.test(fail.output);
      const effectiveMaxFilesBudget = allowS4ModularSplit ? Math.max(lgLimits.maxFilesPerRepair, 12) : lgLimits.maxFilesPerRepair;
      const effectiveMaxLinesBudget = allowS4ModularSplit ? Math.max(lgLimits.maxLinesPerRepair, 1600) : lgLimits.maxLinesPerRepair;
      const repairRes = await host.invokeRunner(curProject, curRun, {
        role: 'repair-engineer', stageId: 'S4_BUILD_HEAL', projectName: curProject.name, slug: curProject.slug, requirement: curProject.requirement, profile, workspacePath: ws, humanFeedback, slice, signal,
        ...(useFastAutoFix && fastCfg?.runnerId ? { runnerOverrideId: fastCfg.runnerId, modelOverride: fastCfg.model ?? undefined } : {}),
        repairContext: { attemptNo: attempt, gateLayer: fail.layer, errorFingerprint: fp, errorOutput: fail.output, lockedTestFiles, strategyInstruction: effectiveInstruction, previousAttemptsDigest: guard.formatEpisodicMemory(), maxFilesBudget: effectiveMaxFilesBudget, maxLinesBudget: effectiveMaxLinesBudget, gateCommand: fail.command },
      });
      purgeUntrackedScratchDebugScripts(ws);
      const postLock = verifyTestLock(ws, lockManifest);
      if (!postLock.valid) {
        await restoreFilesFromHeadAsync(ws, lockedTestFiles);
        host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stderr', `🔒 检测到修复轮次涉及受保护的锁定测试文件（${postLock.tamperedFiles.join(', ')}），已自动无损还原为锁定基线\n`, ws);
        host.recordAudit(curRun, 's4_locked_test_restored', 'S4_BUILD_HEAL', 'guardrail', `已自动还原修复轮次触碰的锁定测试文件：${postLock.tamperedFiles.join(', ')}`, { sliceId: slice.id, attempt, tamperedFiles: postLock.tamperedFiles });
      }
      if (await restoreFrozenSpecIfTampered(ws)) {
        host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stderr', '🔒 检测到 S4 修复轮次尝试篡改冻结规格契约 (.pipeline/02-spec.md)，已自动还原为冻结基线\n', ws);
        host.recordAudit(curRun, 's4_frozen_spec_restored', 'S4_BUILD_HEAL', 'guardrail', '已自动还原被修复轮次修改的冻结规格契约 .pipeline/02-spec.md', { sliceId: slice.id, attempt });
      }
      await host.flushRunLogWrites(run.id);
      // Capture working diff AFTER restoring locked tests & frozen spec so locked-only edits never masquerade as non-empty diffs returning to baseline stateHash (false stop_oscillation)
      const diff = redactSecrets(await getWorkingDiffAsync(ws));
      const hasBusinessDiff = Boolean(diff.trim());

      let recheck: GateFailureInfo | null = hasBusinessDiff
        ? await runVerificationGates(host, curProject, curRun, profile, signal, verOpts)
        : fail;
      if (recheck === null) {
        const leftoverTraces = findResidualDebugTraces(ws);
        if (leftoverTraces.length > 0) {
          recheck = {
            layer: 'L1_STATIC',
            output: `[RESIDUAL_DEBUG_TRACE] 检测到未清理的临时排查日志 [DEBUG_TRACE]：${leftoverTraces.slice(0, 6).map((t) => `${t.file}:${t.line}`).join(', ')}。请清理全部临时日志后再提交绿灯快照。`,
          };
        }
      }
      const rawEv = guard.evaluateAttempt({ attemptNo: attempt, previousLayer: fail.layer, previousError: fail.output, nextLayer: recheck?.layer ?? null, nextError: recheck?.output ?? null, rootCause: repairRes.rootCause ?? repairRes.summary, gitDiff: diff, postStateHash: computeWorkspaceStateHash(ws), allowModularRefactorSplit: allowS4ModularSplit });
      const blast = measureDiffBlastRadius(diff);
      const existingUnitsChanged = blast.modifiedExistingUnits ?? blast.modifiedExistingFiles ?? blast.filesChanged;
      const autoAcceptCleanPass =
        rawEv.verdict === 'stop_blast_radius' &&
        recheck === null &&
        existingUnitsChanged <= Math.max(lgLimits.maxFilesPerRepair * 2, 24) &&
        blast.linesChanged <= Math.max(lgLimits.maxLinesPerRepair * 3, 2400) &&
        detectBandAidPatchSmells(diff).length === 0;
      const ev = autoAcceptCleanPass
        ? {
            ...rawEv,
            verdict: 'continue' as const,
            errorFingerprint: 'PASSED',
            reason: `本轮修复已通过全部门禁（${formatBlastRadiusSummary(blast)}），无创可贴异味，已自动保留并推进后续切片`,
          }
        : rawEv;
      if (autoAcceptCleanPass) {
        host.recordAudit(curRun, 'blast_radius_auto_accepted', 'S4_BUILD_HEAL', 'orchestrator', ev.reason, { sliceId: slice.id, attemptNo: attempt, blast });
      }

      const isTerminalRevertStop = ev.verdict === 'stop_stagnation' && ev.reason.includes('自动回滚');
      const errSum = (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid' || isTerminalRevertStop)
        ? `[REVERTED ${ev.verdict} -> ${recheck?.layer ?? fail.layer}] ${extractSalientErrorExcerpt(recheck?.output || ev.reason, 900)}` : fail.output;

      const lockedTamperConflict = !postLock.valid && !hasBusinessDiff
        ? `修复尝试修改锁定测试文件 (${postLock.tamperedFiles.join(', ')})，疑似锁定测试断言与规格契约冲突`
        : '';

      if (ev.verdict === 'stop_no_op') {
        const staticDeadlocks = lockedTestFiles.length > 0 ? inspectSelfContradictoryTestDeadlocks(ws, lockedTestFiles) : [];
        const conflictMsg = repairRes.lockedConstraintReason
          || (repairRes.skippedReadonlyFiles?.length ? `只读内置文件冲突: ${repairRes.skippedReadonlyFiles.join(', ')}` : '')
          || staticDeadlocks[0]
          || lockedTamperConflict
          || '';
        if (conflictMsg && lockedTestFiles.length > 0 && qaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS && !signal.aborted) {
          qaArbitrationRounds++;
          const arb = await tryIndependentQaTestArbitration({
            host, project: curProject, run: curRun, profile, stageId: 'S4_BUILD_HEAL',
            lockedTestFiles, lockManifest, conflictSummary: conflictMsg, errorOutput: recheck?.output ?? fail.output,
            round: qaArbitrationRounds, signal,
          });
          if (arb.resolved) {
            currentFailure = null;
            guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), lgLimits);
            seeded = false;
            attempt = Math.max(0, attempt - 1);
            continue;
          }
        } else if (!conflictMsg && isNonBuiltin && emptyPatchRetries < 1 && !signal.aborted) {
          emptyPatchRetries++;
          emptyPatchNudge = true;
          host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', '↻ 检测到非预期空补丁（第 1 次），自动补充定向落盘提示重试 1 轮\n', ws);
          guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), lgLimits);
          seeded = false;
          currentFailure = fail;
          attempt = Math.max(0, attempt - 1);
          continue;
        }
      }

      const rec: RepairAttemptRecord = {
        id: crypto.randomUUID(), runId: run.id, sliceId: slice.id, attemptNo: attempt, gateLayer: fail.layer, testLockValid: postLock.valid,
        errorFingerprint: fp, loopVerdict: ev.verdict, errorSummary: redactSecrets(extractSalientErrorExcerpt(errSum, 1200)),
        rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: diff.slice(0, 4000) || '(no working diff captured)',
        passed: recheck === null && ev.verdict === 'continue', createdAt: new Date().toISOString(),
      };
      host.db.insertRepairAttempt(rec);
      host.emitStream('repair_recorded', project.id, run.id, { repair: rec });

      if (rec.passed) {
        await host.flushRunLogWrites(run.id);
        await commitAllAsync(ws, `fix(s4): verified repair round ${attempt} for ${slice.id}`);
        host.invalidateWorkspaceView(ws);
        if (!progress.verifiedSlices.includes(slice.id)) progress.verifiedSlices.push(slice.id);
        progress.fullGateVerified = !isInter;
        saveS4Progress(ws, progress);
        host.appendLiveLog(run, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', `✓ 第 ${attempt} 轮自动修复验证通过，回归测试全绿\n`, ws);
        host.recordAudit(run, 'repair_succeeded', 'S4_BUILD_HEAL', 'repair-engineer', `第 ${attempt} 轮自动修复成功，安全/迁移扫描与门禁回归通过`, { repairId: rec.id, rootCause: rec.rootCause });
        break;
      }

      if (
        isNonBuiltin &&
        (ev.verdict === 'stop_duplicate_error' ||
          ev.verdict === 'stop_oscillation' ||
          (ev.verdict === 'stop_stagnation' && !ev.reason.includes('自动回滚'))) &&
        l2PivotCount < 1 &&
        attempt < maxSliceAttempts &&
        totalSoFar + 1 < maxRunRepairs &&
        !repairRes.lockedConstraintReason &&
        !lockedTamperConflict &&
        !signal.aborted
      ) {
        await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
        host.invalidateWorkspaceView(ws);
        l2PivotCount++;
        guard.allowOneShotDeadEndPivot(ev.errorFingerprint, computeWorkspaceStateHash(ws));
        pendingPivotMemo = guard.buildDeadEndMemo();
        const pivotMsg =
          ev.verdict === 'stop_stagnation'
            ? `检测到横向修补停滞 (${ev.errorFingerprint})，已自动回退本轮未收敛改动并注入死路备忘录换路自愈 (${l2PivotCount}/1)`
            : `检测到修复路径出现重复报错回环 (${ev.errorFingerprint})，已自动回退本轮无效改动并注入死路备忘录换路自愈 (${l2PivotCount}/1)`;
        host.appendLiveLog(curRun, 'S4_BUILD_HEAL', 'verifier:s4', 'stdout', `↺ ${pivotMsg}…\n`, ws);
        host.recordAudit(curRun, 's4_auto_pivot_on_duplicate', 'S4_BUILD_HEAL', 'anti-loop-guard', pivotMsg, {
          sliceId: slice.id,
          attemptNo: attempt,
          verdict: ev.verdict,
          errorFingerprint: ev.errorFingerprint,
          pivotCount: l2PivotCount,
        });
        currentFailure = null;
        continue;
      }

      if (TERMINAL_STOP_VERDICTS.has(ev.verdict)) {
        let gateReason = ev.reason;
        let gateTitle = `防死循环引擎已提前熔断 (${ev.verdict})`;
        const activeLayer = recheck?.layer ?? fail.layer;
        const salient = trimGateExcerpt(redactSecrets(extractSalientErrorExcerpt(recheck?.output ?? fail.output, 320)), 280);
        if (ev.verdict === 'stop_no_op' && (repairRes.lockedConstraintReason || lockedTamperConflict)) {
          const reasonExcerpt = trimGateExcerpt(redactSecrets(repairRes.lockedConstraintReason || lockedTamperConflict), 260);
          gateTitle = '锁定测试冲突拦截（需回退 S3 修正）';
          gateReason = `修复工程师检测到锁定测试约束冲突（S4 无权修改锁定测试，强行重试会陷入死锁）：${reasonExcerpt}。失败门禁（${activeLayer}）：${salient}。请点击下方「回退 S3 核对并修订锁定测试」以解除死锁。`;
        } else if (ev.verdict === 'stop_no_op' && repairRes.skippedReadonlyFiles?.length) {
          gateReason = `检测到只读文件与测试锁死锁：修复 Agent 试图修改只读内置引擎文件（${repairRes.skippedReadonlyFiles.join(', ')}）以满足被锁定的测试，导致补丁被安全护栏拦截为空改动。失败门禁（${activeLayer}）：${salient}。建议点击下方「+ 回退 S3 修正锁定测试」并打回重跑，以解除死锁。`;
        } else if (ev.verdict === 'stop_no_op' && lockedTestFiles.length > 0) {
          const staticDeadlocks = inspectSelfContradictoryTestDeadlocks(ws, lockedTestFiles);
          if (staticDeadlocks.length > 0) {
            gateTitle = '锁定测试冲突拦截（需回退 S3 修正）';
            gateReason = `静态死锁扫描检测到锁定测试存在自相矛盾（S4 无权修改锁定测试，强行重试会陷入死锁）：${trimGateExcerpt(staticDeadlocks[0]!, 260)}。失败门禁（${activeLayer}）：${salient}。请点击下方「+ 回退 S3 修正锁定测试」并打回重跑，以解除死锁。`;
          } else if (salient) {
            gateReason = `${ev.reason}（当前失败门禁 ${activeLayer}：${salient}）`;
          }
        } else if (ev.verdict === 'stop_blast_radius') {
          if (postLock.valid && hasGateLayerProgressed(fail.layer, recheck?.layer ?? null)) {
            await host.flushRunLogWrites(run.id);
            await commitAllAsync(ws, `fix(s4): checkpoint large forward-progress repair round ${attempt} for ${slice.id}`);
            host.invalidateWorkspaceView(ws);
            gateReason = `${ev.reason.replace(/，已拦截回滚.*$/, '')}；但本次修复已消除 ${fail.layer} 层报错且未破坏测试锁，已保留该推进基线——点击「保留推进基线，放宽限制并继续校验」即可直接衔接后续校验。`;
          } else {
            await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
            host.invalidateWorkspaceView(ws);
          }
        } else {
          if (isTerminalRevertStop) {
            await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
            host.invalidateWorkspaceView(ws);
          }
          if (salient) {
            gateReason = `${ev.reason}（当前失败门禁 ${activeLayer}：${salient}）`;
          }
        }

        host.recordAudit(run, 'loop_guard_stopped', 'S4_BUILD_HEAL', 'anti-loop-guard', `[防死循环熔断 · ${ev.verdict}] ${gateReason}`, { sliceId: slice.id, attemptNo: attempt, verdict: ev.verdict, errorFingerprint: ev.errorFingerprint });
        host.pauseAtGate(run, 'S4_BUILD_HEAL', 'GATE_LOOP_GUARD', gateTitle, gateReason);
        return { summary: gateReason, artifacts: allArtifacts, pausedForGate: true };
      }

      if (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid') {
        await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
        host.invalidateWorkspaceView(ws);
        host.appendLiveLog(run, 'S4_BUILD_HEAL', 'verifier:s4', 'stderr', `↺ 第 ${attempt} 轮补丁引发回归或治标嗅探，已自动回滚至干净快照：${ev.reason}\n`, ws);
        host.recordAudit(run, ev.verdict === 'revert_band_aid' ? 'band_aid_reverted' : 'regression_reverted', 'S4_BUILD_HEAL', 'anti-loop-guard', ev.reason, { sliceId: slice.id, attemptNo: attempt, verdict: ev.verdict });
        currentFailure = fail;
      } else {
        await host.flushRunLogWrites(run.id);
        await commitAllAsync(ws, `fix(s4): automated repair round ${attempt} for ${slice.id} (${fp})`);
        host.invalidateWorkspaceView(ws);
        currentFailure = recheck;
      }
    }
  }

  return { summary: `完成 ${tasks.length} 个切片开发，安全/迁移门禁与防死循环自愈回归全部通过`, artifacts: allArtifacts };
}
