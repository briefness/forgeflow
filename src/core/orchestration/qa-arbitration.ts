import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ACCEPTANCE_SCENARIOS_FILE } from '../acceptance-runner.js';
import {
  commitAllAsync,
  computeTestLock,
  getWorkingDiffAsync,
  restoreFilesFromHeadAsync,
  type TestLockManifest,
} from '../git.js';
import type { StackProfile } from '../profiles/types.js';
import { redactSecrets, scanWorkspaceSecurity } from '../security.js';
import type { ProjectRecord, RunRecord } from '../types.js';
import {
  inspectPreLockTestContracts,
  inspectReadonlyKitTestDeadlocks,
  inspectSelfContradictoryTestDeadlocks,
} from './stage-contracts.js';
import type { OrchestratorHost } from './types.js';

export const MAX_QA_ARBITRATION_ROUNDS = 2;

export interface LockedTestIntegritySnapshot {
  testCount: number;
  acIds: Set<string>;
  assertCount: number;
  skipCount: number;
  scenarioCount: number;
}

const SKIP_PATTERN_RE = /(?:\.(?:skip|todo)\s*\(|\bskip\s*:\s*true\b|\bassert\.ok\s*\(\s*true\s*\))/g;
const TEST_DECL_RE = /\b(?:test|it)\s*\(/g;
const ASSERT_CALL_RE = /\b(?:assert\.[A-Za-z_]+|expect\s*\()/g;
const AC_ID_RE = /\bAC-?0*(\d+)\b/gi;

export function inspectLockedTestIntegritySnapshot(ws: string, lockedTestFiles: string[]): LockedTestIntegritySnapshot {
  let testCount = 0;
  let assertCount = 0;
  let skipCount = 0;
  let scenarioCount = 0;
  const acIds = new Set<string>();

  for (const rel of lockedTestFiles) {
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    let raw = '';
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    for (const m of raw.matchAll(AC_ID_RE)) {
      if (m[1]) acIds.add(`AC-${m[1]}`);
    }
    if (rel === ACCEPTANCE_SCENARIOS_FILE || rel.endsWith('acceptance-scenarios.json')) {
      try {
        const parsed = JSON.parse(raw) as { scenarios?: unknown[] };
        if (Array.isArray(parsed.scenarios)) scenarioCount += parsed.scenarios.length;
      } catch { /* handled by JSON validator */ }
      continue;
    }
    if (/\.(?:m?js|cjs|tsx?)$/i.test(rel)) {
      testCount += [...raw.matchAll(TEST_DECL_RE)].length;
      assertCount += [...raw.matchAll(ASSERT_CALL_RE)].length;
      skipCount += [...raw.matchAll(SKIP_PATTERN_RE)].length;
    }
  }

  return { testCount, acIds, assertCount, skipCount, scenarioCount };
}

export function validateArbitratedTestIntegrity(
  before: LockedTestIntegritySnapshot,
  after: LockedTestIntegritySnapshot
): { ok: boolean; reason?: string } {
  if (after.skipCount > before.skipCount) {
    return { ok: false, reason: `禁止插入 .skip / .todo / assert.ok(true) 绕过断言 (${before.skipCount} -> ${after.skipCount})` };
  }
  if (after.testCount < before.testCount) {
    return { ok: false, reason: `禁止删除验收测试用例 (${before.testCount} -> ${after.testCount})` };
  }
  const droppedAcs = [...before.acIds].filter((id) => !after.acIds.has(id));
  if (droppedAcs.length > 0) {
    return { ok: false, reason: `禁止删减 AC 覆盖编号 (${droppedAcs.join(', ')})` };
  }
  if (before.assertCount >= 6 && after.assertCount < Math.floor(before.assertCount * 0.7)) {
    return { ok: false, reason: `有效断言数量异常锐减超过 30% (${before.assertCount} -> ${after.assertCount})，疑似削弱验收口径` };
  }
  if (after.scenarioCount < before.scenarioCount) {
    return { ok: false, reason: `禁止删除验收剧本场景 (${before.scenarioCount} -> ${after.scenarioCount})` };
  }
  return { ok: true };
}

function captureLockedFilesSnapshot(ws: string, lockedTestFiles: string[]): Map<string, string | null> {
  const snap = new Map<string, string | null>();
  for (const rel of lockedTestFiles) {
    const abs = path.join(ws, rel);
    snap.set(rel, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);
  }
  return snap;
}

function restoreLockedFilesSnapshot(ws: string, snap: Map<string, string | null>): void {
  for (const [rel, content] of snap) {
    const abs = path.join(ws, rel);
    if (content === null) {
      try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch { /* ignore */ }
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
  }
}

function collectPreLockValidationErrors(ws: string, lockedTestFiles: string[]): string[] {
  const errs: string[] = [];
  for (const rel of lockedTestFiles) {
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) { errs.push(`${rel}: 锁定测试文件丢失`); continue; }
    if (rel.endsWith('.json')) {
      try { JSON.parse(fs.readFileSync(abs, 'utf8')); }
      catch (e) { errs.push(`${rel}: JSON 解析失败 (${e instanceof Error ? e.message : String(e)})`); }
    } else if (/\.(?:m?js|cjs)$/i.test(rel)) {
      try { execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe', timeout: 10_000 }); }
      catch (e: unknown) {
        errs.push(`${rel}: JS 语法校验失败 (${String((e as { stderr?: Buffer | string })?.stderr ?? e).trim().slice(0, 220)})`);
      }
    }
  }
  const existing = lockedTestFiles.filter((rel) => fs.existsSync(path.join(ws, rel)));
  const preSec = scanWorkspaceSecurity(ws, { changedFilesOnly: existing });
  if (!preSec.passed) errs.push(...preSec.findings.map((f) => `[L1_SECURITY ${f.rule}] ${f.file}: ${f.detail}`));
  errs.push(...inspectReadonlyKitTestDeadlocks(ws, existing));
  errs.push(...inspectSelfContradictoryTestDeadlocks(ws, existing));
  errs.push(...inspectPreLockTestContracts(ws, existing));
  return errs;
}

export interface QaArbitrationParams {
  host: OrchestratorHost;
  project: ProjectRecord;
  run: RunRecord;
  profile: StackProfile;
  stageId: 'S4_BUILD_HEAL' | 'S5_STAGE_VERIFY';
  lockedTestFiles: string[];
  lockManifest: TestLockManifest;
  conflictSummary: string;
  errorOutput: string;
  round: number;
  signal: AbortSignal;
}

export async function tryIndependentQaTestArbitration(
  params: QaArbitrationParams
): Promise<{ resolved: boolean; reason: string; updatedLock?: TestLockManifest }> {
  const { host, project, run, profile, stageId, lockedTestFiles, lockManifest, conflictSummary, errorOutput, round, signal } = params;
  const ws = project.workspacePath;
  if (!lockedTestFiles.length || signal.aborted) {
    return { resolved: false, reason: '无可仲裁的锁定测试文件或任务已取消' };
  }

  const beforeSnap = inspectLockedTestIntegritySnapshot(ws, lockedTestFiles);
  const origFiles = captureLockedFilesSnapshot(ws, lockedTestFiles);
  const lockedSet = new Set(lockedTestFiles.map((f) => f.replace(/\\/g, '/')));

  host.appendLiveLog(
    run, stageId, 'qa-arbitrator', 'stdout',
    `⚖ 启动独立 QA 仲裁闭环（第 ${round}/${MAX_QA_ARBITRATION_ROUNDS} 轮）：隔离排查锁定测试自身矛盾，避免非正常熔断\n`,
    ws
  );
  host.recordAudit(run, 'locked_test_qa_arbitration_started', stageId, 'qa-engineer',
    `检测到锁定测试自身矛盾/死锁，自动拉起独立 QA 仲裁（第 ${round}/${MAX_QA_ARBITRATION_ROUNDS} 轮）：${redactSecrets(conflictSummary).slice(0, 280)}`,
    { round, conflictSummary: redactSecrets(conflictSummary).slice(0, 500), lockedTestFiles }
  );

  const feedback = [
    `[INDEPENDENT QA TEST ARBITRATION — ROUND ${round}/${MAX_QA_ARBITRATION_ROUNDS}]`,
    `Downstream ${stageId} detected a contradiction/defect inside the locked test suite itself.`,
    `Your ONLY responsibility is to verify the conflict against .pipeline/01-prd.md, .pipeline/02-spec.md, .pipeline/schema.sql, and .pipeline/design-prototype.html, and fix the genuine test bug.`,
    `ALLOWED FILES TO MODIFY (STRICT): ${lockedTestFiles.join(', ')}`,
    `STRICT ANTI-CHEAT & REALITY-ALIGNMENT RULES (enforced deterministically — violations will auto-rollback):`,
    `- NEVER edit any business source file outside the locked test list.`,
    `- NEVER delete test(...) / it(...) cases or drop any AC-xx identifier.`,
    `- NEVER add .skip, .todo, skip: true, or assert.ok(true).`,
    `- NEVER gut assertions (keep full test rigor faithful to 02-spec.md).`,
    `- NEVER assert line-count/function-length limits or internal source regexes on read-only platform kit files (public/ui-kit.*, public/motion-kit.*, public/globe-3d.js, public/webgl-stage.js, public/prototype-runtime.js, public/prototype-module.js) — ALWAYS exclude them when scanning public/.`,
    `- Gate-1-approved .pipeline/design-prototype.html and .pipeline/schema.sql are AUTHORITATIVE over S1 draft names: before asserting table names, data-nav attributes, CSS classes, or icon markup (<svg> vs data-ff-icon), READ .pipeline/schema.sql and .pipeline/design-prototype.html on disk and match their actual names/markup.`,
    `- In Node node:assert/strict, use assert.doesNotMatch (NEVER non-existent assert.notMatch), and NEVER call res.json()/res.text() twice on the same fetch Response.`,
    ``,
    `CONFLICT DIAGNOSIS:\n${redactSecrets(conflictSummary).slice(0, 1800)}`,
    ``,
    `RECENT GATE FAILURE OUTPUT:\n${redactSecrets(errorOutput).slice(0, 2200)}`,
  ].join('\n');

  const qaRes = await host.invokeRunner(project, run, {
    role: 'qa-engineer',
    stageId,
    projectName: project.name,
    slug: project.slug,
    requirement: project.requirement,
    profile,
    workspacePath: ws,
    allowedWritePaths: lockedTestFiles,
    humanFeedback: feedback,
    signal,
  });
  await host.flushRunLogWrites(run.id);

  // Enforce strict Separation of Duties: restore ANY non-locked file touched by QA
  const nonLockedWritten = qaRes.filesWritten
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => !lockedSet.has(f) && f !== '.pipeline/test-lock.json');
  if (nonLockedWritten.length > 0) {
    await restoreFilesFromHeadAsync(ws, nonLockedWritten);
  }
  const diffOut = await getWorkingDiffAsync(ws);
  for (const m of diffOut.matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)) {
    const rel = (m[2] ?? m[1] ?? '').replace(/\\/g, '/');
    if (rel && !lockedSet.has(rel) && !rel.startsWith('.pipeline/')) {
      await restoreFilesFromHeadAsync(ws, [rel]);
    }
  }

  let anyLockedChanged = false;
  for (const [rel, origContent] of origFiles) {
    const abs = path.join(ws, rel);
    const cur = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (cur !== origContent) { anyLockedChanged = true; break; }
  }
  if (!anyLockedChanged) {
    return { resolved: false, reason: '独立 QA 仲裁未对锁定测试做出修改' };
  }

  const afterSnap = inspectLockedTestIntegritySnapshot(ws, lockedTestFiles);
  const integrity = validateArbitratedTestIntegrity(beforeSnap, afterSnap);
  if (!integrity.ok) {
    restoreLockedFilesSnapshot(ws, origFiles);
    host.appendLiveLog(run, stageId, 'qa-arbitrator', 'stderr', `✕ 独立 QA 仲裁被防作弊护栏驳回并已无损还原：${integrity.reason}\n`, ws);
    host.recordAudit(run, 'locked_test_qa_arbitration_rejected', stageId, 'anti-cheat-guard',
      `独立 QA 仲裁因违反防作弊护栏已自动回滚还原：${integrity.reason}`,
      { round, reason: integrity.reason }
    );
    return { resolved: false, reason: `独立 QA 仲裁被防作弊护栏驳回：${integrity.reason}` };
  }

  let preErrs = collectPreLockValidationErrors(ws, lockedTestFiles);
  if (preErrs.length > 0 && host.runners.get(project.runnerId).info.kind !== 'builtin' && !signal.aborted) {
    host.appendLiveLog(
      run, stageId, 'qa-arbitrator', 'stdout',
      `↻ 独立 QA 仲裁产物存在 ${preErrs.length} 项联动契约缺项，自动执行 1 轮加锁前收口补齐…\n`,
      ws
    );
    const healRes = await host.invokeRunner(project, run, {
      role: 'qa-engineer',
      stageId,
      projectName: project.name,
      slug: project.slug,
      requirement: project.requirement,
      profile,
      workspacePath: ws,
      allowedWritePaths: lockedTestFiles,
      humanFeedback: [
        `[INDEPENDENT QA TEST ARBITRATION — PRE-LOCK FOLLOW-UP]`,
        `Your test edits passed anti-cheat integrity checks, but pre-lock validation detected remaining issue(s) across the locked suite:`,
        ...preErrs.map((e) => `- ${e}`),
        `ALLOWED FILES TO MODIFY (STRICT): ${lockedTestFiles.join(', ')}`,
        `Fix ONLY the listed pre-lock issue(s) right now without deleting any test case or AC identifier.`,
      ].join('\n'),
      signal,
    });
    await host.flushRunLogWrites(run.id);
    const healNonLocked = healRes.filesWritten
      .map((f) => f.replace(/\\/g, '/'))
      .filter((f) => !lockedSet.has(f) && f !== '.pipeline/test-lock.json');
    if (healNonLocked.length > 0) await restoreFilesFromHeadAsync(ws, healNonLocked);
    const healDiff = await getWorkingDiffAsync(ws);
    for (const m of healDiff.matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)) {
      const rel = (m[2] ?? m[1] ?? '').replace(/\\/g, '/');
      if (rel && !lockedSet.has(rel) && !rel.startsWith('.pipeline/')) {
        await restoreFilesFromHeadAsync(ws, [rel]);
      }
    }
    const healIntegrity = validateArbitratedTestIntegrity(beforeSnap, inspectLockedTestIntegritySnapshot(ws, lockedTestFiles));
    if (!healIntegrity.ok) {
      restoreLockedFilesSnapshot(ws, origFiles);
      host.appendLiveLog(run, stageId, 'qa-arbitrator', 'stderr', `✕ 独立 QA 仲裁收口补齐违反防作弊护栏，已无损还原：${healIntegrity.reason}\n`, ws);
      return { resolved: false, reason: `独立 QA 仲裁被防作弊护栏驳回：${healIntegrity.reason}` };
    }
    preErrs = collectPreLockValidationErrors(ws, lockedTestFiles);
  }
  if (preErrs.length > 0) {
    restoreLockedFilesSnapshot(ws, origFiles);
    const detail = preErrs.slice(0, 3).join('；');
    host.appendLiveLog(run, stageId, 'qa-arbitrator', 'stderr', `✕ 独立 QA 仲裁产物未通过锁定前校验，已无损还原：${detail}\n`, ws);
    host.recordAudit(
      run, 'locked_test_qa_arbitration_prelock_failed', stageId, 'qa-engineer',
      `独立 QA 仲裁后的测试未通过锁定前契约校验并已还原：${detail}`,
      { round, errors: preErrs.slice(0, 6) }
    );
    return { resolved: false, reason: `独立 QA 仲裁后的测试未通过锁定前校验：${detail}` };
  }

  const updatedLock = computeTestLock(ws, lockedTestFiles);
  fs.writeFileSync(path.join(ws, '.pipeline/test-lock.json'), `${JSON.stringify(updatedLock, null, 2)}\n`, 'utf8');
  Object.assign(lockManifest, updatedLock);
  await commitAllAsync(ws, `fix(qa-arbitration): resolve locked test conflict (round ${round}/${MAX_QA_ARBITRATION_ROUNDS})`);
  host.invalidateWorkspaceView(ws);

  const summary = `独立 QA 仲裁（第 ${round}/${MAX_QA_ARBITRATION_ROUNDS} 轮）已修正锁定测试矛盾、通过防作弊校验并重新建立 SHA-256 哈希锁，自动续跑 ${stageId}`;
  host.appendLiveLog(run, stageId, 'qa-arbitrator', 'stdout', `✓ ${summary}\n`, ws);
  host.recordAudit(run, 'locked_test_qa_arbitrated', stageId, 'qa-engineer', summary, {
    round, beforeTests: beforeSnap.testCount, afterTests: afterSnap.testCount,
    beforeAsserts: beforeSnap.assertCount, afterAsserts: afterSnap.assertCount,
  });
  return { resolved: true, reason: summary, updatedLock };
}
