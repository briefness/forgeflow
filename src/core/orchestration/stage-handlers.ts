import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ACCEPTANCE_SCENARIOS_FILE, validateAcceptanceScenariosFile } from '../acceptance-runner.js';
import { extractLiveWebsiteStyleDna, findFirstPublicHttpsReferenceUrl } from '../aesthetic-intelligence.js';
import {
  computeAdaptiveBlastRadiusLimits,
  computeWorkspaceStateHash,
  detectBandAidPatchSmells,
  extractSalientErrorExcerpt,
  formatBlastRadiusSummary,
  isBlastRadiusExceeded,
  measureDiffBlastRadius,
  normalizeErrorFingerprint,
  RepairLoopGuard,
  selectRepairStrategy,
} from '../anti-loop.js';
import { captureBrownfieldBaseline, hasExistingCodebase, loadBrownfieldBaseline } from '../brownfield.js';
import { buildCodeReviewReport, isBlockingReviewFinding, type CodeReviewReport } from '../code-reviewer.js';
import { executeDeployAdapter, verifyDeployedUrlHealth } from '../deploy-adapter.js';
import { loadReleaseConfig, saveReleaseConfig } from '../release-center.js';
import {
  DESIGN_PROTOTYPE_REL,
  attachVisualDnaToDesignSpec,
  ensureDesignArtifactsForS2,
  hasDesignPrototype,
  inspectPrototypeStaticIntegrity,
  loadDesignSpec,
  promoteDesignPrototypeToExpoRn,
  promoteDesignPrototypeToMiniProgram,
  promoteDesignPrototypeToPublic,
} from '../design-system.js';
import {
  commitAllAsync,
  computeTestLock,
  createReleaseTagAsync,
  deleteReleaseTagAsync,
  getWorkingDiffAsync,
  listReleaseTagsAsync,
  pushBranchAndCreatePr,
  pushReleaseToRemoteAsync,
  restoreFilesFromHeadAsync,
  rollbackToTagAsync,
  verifyTestLock,
} from '../git.js';
import { resolveFrameworkPlan } from '../profiles/framework-catalog.js';
import { recommendProfile } from '../profiles/registry.js';
import type { StackProfile } from '../profiles/types.js';
import { evaluateWorkspaceQuality, formatQualityGateFailure, type QualityScorecard } from '../quality-gate.js';
import { evaluateFreezeWindow } from '../release-policy.js';
import { runRuntimeVerification, type RuntimeVerificationReport } from '../runtime-verifier.js';
import { loadProjectEnv, redactSecrets, scanWorkspaceSecurity } from '../security.js';
import { checkStackToolchainPreflight } from '../sandbox.js';
import { saveVisualBaselines } from '../shadow-replay.js';
import type { GateLayer, ProjectRecord, RepairAttemptRecord, RunRecord, StageId } from '../types.js';
import { captureAndCritiqueDesignPrototype, extractDesignVisualDnaWithVlm } from '../visual-qa.js';
import { runVerificationGates, trimGateExcerpt } from './stage-s4-heal.js';
import { MAX_QA_ARBITRATION_ROUNDS, tryIndependentQaTestArbitration } from './qa-arbitration.js';
import {
  inspectMissingStageDeliverables,
  inspectPreLockTestContracts,
  inspectReadonlyKitTestDeadlocks,
  inspectSelfContradictoryTestDeadlocks,
  inspectStageContractQuality,
  listMaestroFlowFiles,
  stripFailingReadonlyKitAssertions,
} from './stage-contracts.js';
import { discoverWorkspaceTestFiles } from './task-slices.js';
import { TERMINAL_STOP_VERDICTS, type OrchestratorHost, type StageOutcome } from './types.js';

export async function runS1PrdStack(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  humanFeedback: string | null,
  signal: AbortSignal
): Promise<StageOutcome> {
  const ws = project.workspacePath, stageId: StageId = 'S1_PRD_STACK';
  const baseline = captureBrownfieldBaseline(ws);
  if (baseline.isBrownfield) {
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🏗 识别为存量旧仓库（技术栈: ${baseline.detectedStack}），已启用 Diff-Only 增量安全与质量门禁\n`, ws);
    host.recordAudit(run, 'brownfield_detected', stageId, 'brownfield-adapter', `识别为存量旧仓库（技术栈: ${baseline.detectedStack} · 基线 Commit: ${baseline.baseCommitSha?.slice(0, 7) ?? 'none'}），自动启用 Diff-Only 增量质量/安全门禁与仓库原生命令探测`, { detectedStack: baseline.detectedStack, detectedCommands: baseline.detectedCommands });
  }
  const { profile: selected, reason } = recommendProfile(`${project.requirement}\n${run.changeRequest ?? ''}`, project.resolvedProfileId ?? project.requestedProfileId);
  host.db.updateProject(project.id, { resolvedProfileId: selected.id });
  host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `▶ 任务目标：解析业务需求与匹配技术栈架构\n  ↳ ${reason}\n`, ws);
  host.recordAudit(run, 'profile_selected', stageId, 'product-analyst', reason, { profileId: selected.id, targetType: selected.targetType });
  const s1Plan = resolveFrameworkPlan({ requirement: project.requirement, targetType: selected.targetType, preferences: project.stackPreferences ?? null });
  const preflight = checkStackToolchainPreflight({
    workspacePath: ws,
    sandboxMode: project.sandboxMode,
    backendFramework: s1Plan.backend.id,
    frontendFramework: s1Plan.frontend.id,
    database: s1Plan.database.id,
  });
  if (!preflight.ok) {
    const missingSummary = preflight.missing.map((m) => `${m.tool}（${m.installHint}）`).join('；');
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stderr', `⚠ 环境工具链预检提醒：当前选型缺少本地/沙箱依赖 ${missingSummary}\n`, ws);
    host.recordAudit(run, 'toolchain_preflight_warning', stageId, 'sandbox-preflight', `所选技术栈缺少执行工具链：${missingSummary}`, { missing: preflight.missing, sandboxMode: project.sandboxMode });
  }
  const res = await host.invokeRunner(project, run, {
    role: 'product-analyst', stageId, projectName: project.name, slug: project.slug,
    requirement: project.requirement, profile: selected, workspacePath: ws, humanFeedback, signal,
  });
  const missingS1 = inspectMissingStageDeliverables({ stageId, role: 'product-analyst', workspacePath: ws, profile: selected });
  if (missingS1.length > 0 && host.runners.get(project.runnerId).info.kind !== 'builtin' && !signal.aborted) {
    host.recordAudit(run, 'stage_missing_deliverable_heal', stageId, 'product-analyst', `检测到 S1 缺少必要产物（${missingS1.join(', ')}），自动触发 1 轮补齐`, { missing: missingS1 });
    res.filesWritten.push(...(await host.invokeRunner(project, run, {
      role: 'product-analyst', stageId, projectName: project.name, slug: project.slug,
      requirement: project.requirement, profile: selected, workspacePath: ws, signal,
      humanFeedback: `Missing required stage deliverable file(s): ${missingS1.join(', ')}. Create them on disk right now.`,
    })).filesWritten);
  }
  host.assertRequiredFiles(ws, ['.pipeline/01-prd.md'], { runnerId: project.runnerId, rawOutput: res.rawOutput });
  const s1Issues = inspectStageContractQuality({
    stageId, workspacePath: ws, requirement: project.requirement, targetType: selected.targetType,
    stackPreferences: project.stackPreferences ?? null, isBrownfield: baseline.isBrownfield,
  });
  if (s1Issues.length > 0 && host.runners.get(project.runnerId).info.kind !== 'builtin' && !signal.aborted) {
    host.recordAudit(run, 's1_contract_quality_heal', stageId, 'product-analyst', `S1 PRD 结构化契约校验发现缺项，自动触发 1 轮补齐：${s1Issues.join('；')}`, { issues: s1Issues });
    res.filesWritten.push(...(await host.invokeRunner(project, run, {
      role: 'product-analyst', stageId, projectName: project.name, slug: project.slug,
      requirement: project.requirement, profile: selected, workspacePath: ws, signal,
      humanFeedback: `Contract quality check failed on .pipeline/01-prd.md. Update it immediately to fix:\n- ${s1Issues.join('\n- ')}`,
    })).filesWritten);
  }
  return { summary: res.summary, artifacts: res.filesWritten };
}

export async function runS2ArchDesign(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  profile: StackProfile,
  humanFeedback: string | null,
  signal: AbortSignal
): Promise<StageOutcome> {
  const ws = project.workspacePath, stageId: StageId = 'S2_ARCH_DB';
  const baseline = loadBrownfieldBaseline(ws);
  const isBrownfield = baseline ? baseline.isBrownfield : Boolean(project.repoUrl || hasExistingCodebase(ws));
  const isGenerative = host.runners.get(project.runnerId).info.kind !== 'builtin';
  const existingDesign = loadDesignSpec(ws);

  if (existingDesign?.mode === 'imported' && existingDesign.references.length > 0 && !existingDesign.visualDna) {
    host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `🎨 正在从导入的 ${existingDesign.references.length} 张参考图中提取视觉基因（色彩 / 字阶 / 构图）…\n`, ws);
    const dna = await extractDesignVisualDnaWithVlm(ws);
    if (dna) {
      attachVisualDnaToDesignSpec(ws, project.name, dna);
      host.recordAudit(run, 'design_visual_dna_extracted', stageId, 'visual-qa', '已通过多模态 VLM 从导入设计稿中提取视觉 DNA 并写入 DESIGN.md', { referenceCount: existingDesign.references.length });
    }
  }

  const asksVisual = Boolean(humanFeedback?.trim() || (run.changeRequest && /界面|视觉|设计|配色|风格|主题|动画|动效|布局|改版|ui|ux|design|theme|layout|style|animation/i.test(run.changeRequest)));
  const hasPriorProto = run.iterationNo > 1 && hasDesignPrototype(ws) && !asksVisual;
  const wantsCreative = isGenerative && !isBrownfield && !hasPriorProto && !(existingDesign?.customPrototypeImported && !asksVisual) && profile.targetType !== 'api' && project.designMode !== 'preserve-existing' && project.designMode !== 'imported' && existingDesign?.mode !== 'imported';

  const preFiles = wantsCreative ? [] : ensureDesignArtifactsForS2({ workspacePath: ws, projectName: project.name, requirement: project.requirement, requestedMode: project.designMode, isBrownfield, targetType: profile.targetType, humanFeedback }).filesWritten;
  const baseCtx = { stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, humanFeedback, signal };

  // Run creative-director BEFORE solution-architect so .pipeline/02-spec.md aligns 1:1 with the finalized prototype DOM & 3D mode.
  const creativeFiles: string[] = [];
  if (wantsCreative) {
    const refDnaRel = '.pipeline/reference-url-dna.json', refDnaAbs = path.join(ws, refDnaRel);
    if (!fs.existsSync(refDnaAbs)) {
      const refUrl = findFirstPublicHttpsReferenceUrl(`${project.requirement}\n${loadDesignSpec(ws)?.designNotes ?? ''}`);
      if (refUrl) {
        host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `🎨 正在通过无头浏览器解析参考网站视觉风格 (${refUrl})…\n`, ws);
        const urlDna = await extractLiveWebsiteStyleDna(refUrl, { saveScreenshotPath: path.join(ws, '.pipeline/reference-url-desktop.png') });
        if (urlDna) {
          fs.mkdirSync(path.dirname(refDnaAbs), { recursive: true });
          fs.writeFileSync(refDnaAbs, `${JSON.stringify(urlDna, null, 2)}\n`, 'utf8');
          creativeFiles.push(refDnaRel, ...(urlDna.screenshotFile ? [`.pipeline/${urlDna.screenshotFile}`] : []));
          host.recordAudit(run, 'reference_url_style_extracted', stageId, 'aesthetic-intelligence', `已实时解析对标网站结构与视觉 DNA（${urlDna.url} · ${urlDna.polarity} · 主强调色 ${urlDna.accentColor} · 导航 ${urlDna.navItems?.length ?? 0} 项 · 区块 ${urlDna.sections?.length ?? 0} 段）`, { url: urlDna.url, polarity: urlDna.polarity, accentColor: urlDna.accentColor, navCount: urlDna.navItems?.length ?? 0, sectionCount: urlDna.sections?.length ?? 0, screenshotFile: urlDna.screenshotFile ?? null });
        } else {
          host.recordAudit(run, 'reference_url_extract_failed', stageId, 'aesthetic-intelligence', `参考网站 ${refUrl} 当前无法由无头浏览器直接拉取（可能受反爬验证或网络阻断），已回退为领域审美引擎方案`, { url: refUrl });
        }
      }
    }

    const protoAbs = path.join(ws, DESIGN_PROTOTYPE_REL);
    let bestHtml: string | null = null, bestScore = -1, ranUnverified = false;
    const snapBest = (score: number) => {
      if (!fs.existsSync(protoAbs)) return;
      const cand = fs.readFileSync(protoAbs, 'utf8');
      if (cand.trim().length >= 900 && !inspectPrototypeStaticIntegrity(cand).hasFatalSyntaxOrTagError && score >= bestScore) { bestHtml = cand; bestScore = score; }
    };

    creativeFiles.push(...(await host.invokeRunner(project, run, { ...baseCtx, role: 'creative-director' })).filesWritten);
    snapBest(0);

    const s2FormFactor = resolveFrameworkPlan({ requirement: project.requirement, targetType: profile.targetType, preferences: project.stackPreferences ?? null }).terminalFormFactor;
    for (let pass = 1; pass <= 2; pass++) {
      host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `${pass === 1 ? '▶ 任务目标：S2 设计原型无头浏览器实测与交互体检\n' : ''}🖥 正在启动${s2FormFactor === 'miniprogram' ? '小程序虚拟真机' : s2FormFactor === 'web' || s2FormFactor === 'desktop' ? '无头浏览器' : '移动端虚拟真机'}渲染设计原型（第 ${pass} 轮）…\n`, ws);
      const critique = await captureAndCritiqueDesignPrototype(ws, project.requirement, { terminalFormFactor: s2FormFactor });
      if (!critique) break;
      ranUnverified = false;
      snapBest(critique.aestheticScore);
      const detCount = critique.deterministicViolations?.length ?? 0;
      const shouldPolish = critique.needsPolish && Boolean(critique.actionableFeedback) && !signal.aborted && (pass === 1 || detCount > 0);
      host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `✓ 第 ${pass} 轮原型实测评分 ${critique.aestheticScore}/100${shouldPolish ? ' — 发现可打磨视觉细节，触发精准微调…' : ' — 布局、对比度与交互全部达标'}\n`, ws);
      host.recordAudit(run, 'design_prototype_visual_critique', stageId, 'creative-director-vlm', `S2 原型无头渲染与交互实测（第 ${pass} 轮）评分 ${critique.aestheticScore}/100${shouldPolish ? '（触发自动修复打磨）' : '（布局与交互达标）'}：${critique.critiqueSummary}`, { round: pass, aestheticScore: critique.aestheticScore, needsPolish: critique.needsPolish, deterministicViolations: detCount, verifiedInteractions: critique.verifiedInteractions ?? 0 });
      if (!shouldPolish) break;
      const patchHint = '\nIMPORTANT: Output ONLY minimal standalone Aider SEARCH/REPLACE patch blocks on `.pipeline/design-prototype.html` (and `.pipeline/design-tokens.css` only if needed) to fix these specific issues instead of re-emitting the entire HTML file.';
      creativeFiles.push(...(await host.invokeRunner(project, run, { ...baseCtx, role: 'creative-director', visualCritique: `${critique.critiqueSummary}\n${critique.actionableFeedback}${patchHint}` })).filesWritten);
      ranUnverified = true;
    }

    if (bestHtml && fs.existsSync(protoAbs)) {
      const finalIntegrity = inspectPrototypeStaticIntegrity(fs.readFileSync(protoAbs, 'utf8'));
      if (finalIntegrity.hasFatalSyntaxOrTagError) {
        fs.writeFileSync(protoAbs, bestHtml, 'utf8');
        if (ranUnverified) {
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `↺ 打磨轮次产出异常，已自动保留先前最佳已验证设计稿（${bestScore}/100）\n`, ws);
          host.recordAudit(run, 'design_prototype_rollback', stageId, 'design-system', `最终打磨轮次产出了截断或语法异常的 HTML，已自动回滚至先前通过校验的最佳版本（评分 ${bestScore}/100）`, { reason: finalIntegrity.violations.slice(0, 3) });
        }
      } else if (ranUnverified && !signal.aborted) {
        const fc = await captureAndCritiqueDesignPrototype(ws, project.requirement, { terminalFormFactor: s2FormFactor });
        if (fc && fc.aestheticScore < bestScore && (fc.deterministicViolations?.length ?? 0) > 0) {
          fs.writeFileSync(protoAbs, bestHtml, 'utf8');
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `↺ 打磨轮次出现退化（${fc.aestheticScore} < ${bestScore}），已自动保留先前最佳设计稿\n`, ws);
          host.recordAudit(run, 'design_prototype_rollback', stageId, 'design-system', `最终打磨轮次无头实测退化（${fc.aestheticScore} < ${bestScore}），已自动回滚至最佳已验证版本`, { finalScore: fc.aestheticScore, restoredScore: bestScore });
        }
      }
    }
  }

  const designOut = ensureDesignArtifactsForS2({
    workspacePath: ws, projectName: project.name, requirement: project.requirement, requestedMode: project.designMode,
    isBrownfield, targetType: profile.targetType, humanFeedback: wantsCreative ? null : humanFeedback,
    preserveAgentAuthored: wantsCreative || (hasPriorProto && existingDesign?.authoredBy === 'ai-art-director'),
  });

  const res = await host.invokeRunner(project, run, { ...baseCtx, role: 'solution-architect' });
  const missingS2 = inspectMissingStageDeliverables({ stageId, role: 'solution-architect', workspacePath: ws, profile });
  if (missingS2.length > 0 && host.runners.get(project.runnerId).info.kind !== 'builtin' && !signal.aborted) {
    host.recordAudit(run, 'stage_missing_deliverable_heal', stageId, 'solution-architect', `检测到 S2 缺少必要产物（${missingS2.join(', ')}），自动触发 1 轮补齐`, { missing: missingS2 });
    res.filesWritten.push(...(await host.invokeRunner(project, run, {
      ...baseCtx, role: 'solution-architect',
      humanFeedback: `Missing required stage deliverable file(s): ${missingS2.join(', ')}. Create them on disk right now.`,
    })).filesWritten);
  }
  host.assertRequiredFiles(ws, ['.pipeline/02-spec.md'], { runnerId: project.runnerId, rawOutput: res.rawOutput });
  const s2Issues = inspectStageContractQuality({
    stageId, workspacePath: ws, requirement: project.requirement, targetType: profile.targetType,
    stackPreferences: project.stackPreferences ?? null, isBrownfield,
  });
  if (s2Issues.length > 0 && isGenerative && !signal.aborted) {
    host.recordAudit(run, 's2_contract_quality_heal', stageId, 'solution-architect', `S2 架构规格契约校验发现缺项，自动触发 1 轮补齐：${s2Issues.join('；')}`, { issues: s2Issues });
    res.filesWritten.push(...(await host.invokeRunner(project, run, {
      ...baseCtx, role: 'solution-architect',
      humanFeedback: `Contract quality check failed on .pipeline/02-spec.md. Update it immediately to fix:\n- ${s2Issues.join('\n- ')}`,
    })).filesWritten);
  }

  host.recordAudit(run, 'design_spec_prepared', stageId, 'design-system', designOut.spec.summary, {
    mode: designOut.spec.mode, authoredBy: designOut.spec.authoredBy, topology: designOut.spec.topology, isBrownfield,
    hasPrototype: Boolean(designOut.spec.prototypeFile), healedSlopPrototype: Boolean(designOut.healedSlopPrototype), referenceCount: designOut.spec.references.length,
  });
  return { summary: `${res.summary}；${designOut.spec.summary}`, artifacts: [...new Set([...preFiles, ...creativeFiles, ...designOut.filesWritten, ...res.filesWritten])] };
}

export async function runS3TasksAndTests(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  profile: StackProfile,
  humanFeedback: string | null,
  signal: AbortSignal
): Promise<StageOutcome> {
  const ws = project.workspacePath, stageId: StageId = 'S3_TASKS_TESTS', scaffoldFiles: string[] = [];
  if (!hasExistingCodebase(ws)) {
    scaffoldFiles.push(...profile.scaffold(ws, { projectName: project.name, slug: project.slug, requirement: project.requirement, stackPreferences: project.stackPreferences ?? null }));
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🏗 已初始化 ${profile.id} 工程骨架（${scaffoldFiles.length} 个基础文件）\n`, ws);
    host.recordAudit(run, 'profile_scaffolded', stageId, 'orchestrator', `已初始化 ${profile.id} 基础契约骨架（${scaffoldFiles.length} 个文件）`, { profileId: profile.id, files: scaffoldFiles });
    const ds = loadDesignSpec(ws);
    if ((profile.targetType === 'web' || profile.targetType === 'mobile') && ds?.mode !== 'preserve-existing' && hasDesignPrototype(ws) && (host.runners.get(project.runnerId).info.kind !== 'builtin' || ds?.authoredBy === 'user-edited')) {
      const s3FormFactor = resolveFrameworkPlan({ requirement: project.requirement, targetType: profile.targetType, preferences: project.stackPreferences ?? null }).terminalFormFactor;
      if (s3FormFactor === 'miniprogram') {
        const promoted = promoteDesignPrototypeToMiniProgram(ws);
        if (promoted.promoted) {
          scaffoldFiles.push(...promoted.filesWritten);
          host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🎨 已将确认后的 S2 设计稿令牌编译至小程序样式层（${promoted.filesWritten.join(', ')}）\n`, ws);
          host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿令牌确定性编译至小程序单源样式层（${promoted.filesWritten.join(', ')}），避免双端撕裂`, { terminalFormFactor: s3FormFactor, files: promoted.filesWritten });
        }
      } else if (s3FormFactor === 'mobile-cross' || s3FormFactor === 'native-ios' || s3FormFactor === 'native-android') {
        const promoted = promoteDesignPrototypeToExpoRn(ws, { overwriteAppEntry: true });
        if (promoted.promoted) {
          scaffoldFiles.push(...promoted.filesWritten);
          host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🎨 已将确认后的 S2 设计稿令牌与 ${promoted.symbolCount} 个 SVG 矢量图标确定性编译至 RN 源码（${promoted.filesWritten.join(', ')}）\n`, ws);
          host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿令牌与 ${promoted.symbolCount} 个矢量图标编译至 \`app/src/design/\`，避免移动端维护两套重复前端`, { terminalFormFactor: s3FormFactor, symbolCount: promoted.symbolCount, files: promoted.filesWritten });
        }
      } else {
        const promoted = promoteDesignPrototypeToPublic(ws, { terminalFormFactor: s3FormFactor });
        if (promoted.promoted) {
          scaffoldFiles.push(...promoted.filesWritten);
          host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🎨 已将确认后的 S2 设计稿 1:1 注入前端预览骨架（${promoted.filesWritten.join(', ')}）\n`, ws);
          host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿 1:1 注入前端预览骨架（${promoted.filesWritten.join(', ')}），确保预览与设计稿像素级同源`, { terminalFormFactor: s3FormFactor, files: promoted.filesWritten });
        }
      }
    }
  }

  const baseCtx = { role: 'qa-engineer' as const, stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, signal };
  const res = await host.invokeRunner(project, run, { ...baseCtx, humanFeedback });
  const isNonBuiltin = host.runners.get(project.runnerId).info.kind !== 'builtin';
  let didHealMissing = false;

  const missingS3 = inspectMissingStageDeliverables({ stageId, role: 'qa-engineer', workspacePath: ws, profile });
  if (missingS3.length > 0 && isNonBuiltin && !signal.aborted) {
    didHealMissing = true;
    host.recordAudit(run, 's3_missing_deliverable_heal', stageId, 'qa-engineer', `检测到 S3 缺少必要切片或验收测试文件（${missingS3.join(', ')}），自动触发 1 轮补齐后再建立测试锁`, { missing: missingS3 });
    res.filesWritten.push(...(await host.invokeRunner(project, run, {
      ...baseCtx,
      humanFeedback: `CRITICAL: Required S3 deliverable file(s) are missing on disk: ${missingS3.join(', ')}. Create every missing file right now so all testFiles declared in .pipeline/03-tasks.json exist and are runnable.`,
    })).filesWritten);
  }

  host.assertRequiredFiles(ws, ['.pipeline/03-tasks.json'], { runnerId: project.runnerId, rawOutput: res.rawOutput });

  const resolveLockCandidates = (): string[] => {
    const taskSlices = host.loadTaskSlices(ws);
    const set = new Set<string>(
      taskSlices
        .flatMap((t) => (Array.isArray(t.testFiles) ? t.testFiles : []))
        .filter((rel): rel is string => typeof rel === 'string' && rel.trim().length > 0)
    );
    for (const discovered of discoverWorkspaceTestFiles(ws)) {
      if (/^tests\/(?:acceptance\.test\.|acceptance\/)/i.test(discovered) || set.size === 0) {
        set.add(discovered);
      }
    }
    if (fs.existsSync(path.join(ws, ACCEPTANCE_SCENARIOS_FILE))) set.add(ACCEPTANCE_SCENARIOS_FILE);
    for (const mf of listMaestroFlowFiles(ws)) set.add(mf);
    return [...set];
  };

  let lockedFiles = resolveLockCandidates();
  const collectPreLockErrors = (candidates: string[]): string[] => {
    const errs: string[] = [];
    for (const rel of candidates) {
      const abs = path.join(ws, rel);
      if (!fs.existsSync(abs)) {
        errs.push(`${rel}: 声明的验收测试文件不存在`);
        continue;
      }
      if (rel.endsWith('.json')) { try { JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { errs.push(`${rel}: JSON 解析失败 (${e instanceof Error ? e.message : String(e)})`); } }
      else if (/\.(?:m?js|cjs)$/i.test(rel)) {
        try { execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe', timeout: 10_000 }); }
        catch (e: unknown) { errs.push(`${rel}: JS 语法校验失败 (${String((e as { stderr?: Buffer | string })?.stderr ?? e).trim().slice(0, 260)})`); }
      }
    }
    const existingForSec = candidates.filter((rel) => fs.existsSync(path.join(ws, rel)));
    const preSec = scanWorkspaceSecurity(ws, { changedFilesOnly: existingForSec });
    if (!preSec.passed) errs.push(...preSec.findings.map((f) => `[L1_SECURITY ${f.rule}] ${f.file}: ${f.detail}`));
    errs.push(...inspectReadonlyKitTestDeadlocks(ws, existingForSec));
    errs.push(...inspectSelfContradictoryTestDeadlocks(ws, existingForSec));
    errs.push(...inspectPreLockTestContracts(ws, existingForSec));
    return errs;
  };

  let preLockErrors = collectPreLockErrors(lockedFiles);
  const maxPreLockRounds = isNonBuiltin && !signal.aborted ? 2 : 0;
  for (let round = 1; round <= maxPreLockRounds && preLockErrors.length > 0; round++) {
    const hasSyntaxOrSecErrors = preLockErrors.some((e) => !e.endsWith('声明的验收测试文件不存在'));
    if (round === 1 && didHealMissing && !hasSyntaxOrSecErrors) break;
    host.recordAudit(run, 'test_prelock_syntax_heal', stageId, 'qa-engineer', `加锁前检测到验收测试/剧本缺失、语法异常或契约缺陷（第 ${round}/${maxPreLockRounds} 轮），自动触发修复并复验：${preLockErrors.join('；')}`, { round, errors: preLockErrors });
    res.filesWritten.push(...(await host.invokeRunner(project, run, { ...baseCtx, humanFeedback: `Pre-lock check failed (round ${round}/${maxPreLockRounds}) on your generated test/scenario files — fix EVERY error below cleanly before locking:\n${preLockErrors.join('\n')}` })).filesWritten);
    lockedFiles = resolveLockCandidates();
    preLockErrors = collectPreLockErrors(lockedFiles);
  }
  lockedFiles = lockedFiles.filter((rel) => fs.existsSync(path.join(ws, rel)));

  const remainingScenarioErrors = preLockErrors.filter((e) => e.includes('ACCEPTANCE_SCENARIO_SCHEMA_ERROR'));
  if (remainingScenarioErrors.length > 0 && isNonBuiltin) {
    const msg = `S3 验收剧本在 2 轮自动修复后仍存在格式/占位符缺陷，已拒绝加锁防止流入 S4/S5 引发假性熔断：${remainingScenarioErrors.slice(0, 6).join('；')}`;
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stderr', `⛔ ${msg}\n`, ws);
    host.recordAudit(run, 's3_scenario_contract_blocked', stageId, 'guardrail', msg, { errors: remainingScenarioErrors });
    host.pauseAtGate(run, stageId, 'GATE_LOOP_GUARD', 'S3 验收剧本契约校验未通过（锁定前拦截）', msg);
    return { summary: msg, artifacts: [...scaffoldFiles, ...res.filesWritten], pausedForGate: true };
  }

  const prunedKitTests = stripFailingReadonlyKitAssertions(ws, lockedFiles);
  if (prunedKitTests.length > 0) {
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `ⓘ 已自动剔除锁定前针对只读内置引擎的不可能断言（${prunedKitTests.join(', ')}），防止 S4 死锁\n`, ws);
    host.recordAudit(run, 'test_readonly_kit_assertion_pruned', stageId, 'guardrail', `已自动剔除锁定前针对只读内置引擎的不可能断言，防止 S4 死锁：${prunedKitTests.join(', ')}`, { files: prunedKitTests });
  }

  const stillMissing = inspectMissingStageDeliverables({ stageId, role: 'qa-engineer', workspacePath: ws, profile });
  if (stillMissing.length > 0) {
    const discovered = discoverWorkspaceTestFiles(ws);
    if (discovered.length > 0) {
      const tasksPath = path.join(ws, '.pipeline/03-tasks.json');
      const taskSlices = host.loadTaskSlices(ws).map((t) => {
        const kept = t.testFiles.filter((rel) => fs.existsSync(path.join(ws, rel)));
        return { ...t, testFiles: kept.length > 0 ? kept : discovered };
      });
      fs.writeFileSync(tasksPath, `${JSON.stringify({ iterationNo: run.iterationNo, tasks: taskSlices }, null, 2)}\n`, 'utf8');
      lockedFiles = resolveLockCandidates().filter((rel) => fs.existsSync(path.join(ws, rel)));
      host.recordAudit(run, 'test_lock_pruned_missing_refs', stageId, 'qa-engineer', `已自动清理 03-tasks.json 中不存在的测试引用（${stillMissing.join(', ')}），并锁定磁盘实际存在的 ${lockedFiles.length} 个验收文件`, { pruned: stillMissing, lockedFiles });
    } else {
      host.assertRequiredFiles(ws, stillMissing, { runnerId: project.runnerId, rawOutput: res.rawOutput });
    }
  }

  const lockRel = '.pipeline/test-lock.json';
  fs.writeFileSync(path.join(ws, lockRel), `${JSON.stringify(computeTestLock(ws, lockedFiles), null, 2)}\n`, 'utf8');
  host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🔒 已锁定 ${lockedFiles.length} 个验收测试与业务剧本文件（SHA-256 防篡改保护已生效）\n`, ws);
  host.recordAudit(run, 'test_lock_created', stageId, 'qa-engineer', `已为 ${lockedFiles.length} 个验收测试文件建立 SHA-256 哈希锁`, { lockedFiles });
  return { summary: res.summary, artifacts: [...scaffoldFiles, ...res.filesWritten, lockRel] };
}

/** Computes canonical S5 failure fingerprint; includes quality warnings when score fails with 0 blockers. */
export function computeS5FailureFingerprint(
  v: RuntimeVerificationReport,
  sc: QualityScorecard,
  cr: CodeReviewReport
): { keyCount: number; fp: string } {
  const qualityIssuesForFp = !sc.passed
    ? (sc.blockers.length > 0 ? sc.blockers : sc.warnings)
    : [];
  const keys = [
    ...v.checks.filter((c) => !c.passed).map((c) => `chk:${c.id}`),
    ...v.scenarioResults.filter((s) => !s.passed).map((s) => `scn:${s.id}@${s.forensics?.failedStepIndex ?? 0}`),
    ...qualityIssuesForFp.map((b) => `q:${b.rule}@${b.file}`),
    ...cr.findings.filter(isBlockingReviewFinding).map((f) => `cr:${f.category}@${f.file}`),
  ].sort();
  if ((!v.passed || !sc.passed || !cr.approved) && keys.length === 0) {
    keys.push(`gate:${!v.passed ? 'verify' : ''}:${!sc.passed ? `qual-${sc.overallScore}` : ''}:${!cr.approved ? 'review' : ''}`);
  }
  return {
    keyCount: keys.length,
    fp: crypto.createHash('sha256').update(keys.join('|') || 'none').digest('hex').slice(0, 16),
  };
}

export async function runS5StageVerify(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  profile: StackProfile,
  humanFeedback: string | null,
  signal: AbortSignal
): Promise<StageOutcome> {
  const ws = project.workspacePath, stageId: StageId = 'S5_STAGE_VERIFY';
  const bf = host.resolveBrownfieldContext(project, profile);
  if (bf.commands.deploy) {
    const r = await host.runProfileCommand(project, run, stageId, 'deploy', bf.commands.deploy, signal);
    if (!r.ok) throw new Error(`预发部署失败：${r.output}`);
  }
  const stageDeploy = await executeDeployAdapter({ project, run, environment: 'staging' });
  host.recordAudit(run, stageDeploy.ok ? 'deploy_adapter_succeeded' : 'deploy_adapter_failed', stageId, `deploy(${stageDeploy.target})`, stageDeploy.detail, { environment: 'staging', deployedUrl: stageDeploy.deployedUrl });
  if (!stageDeploy.ok) throw new Error(`外部预发部署失败：${stageDeploy.detail}`);

  const allGates = host.db.listGates(run.id);
  const approvedLg = allGates.some((g) => g.gateKey === 'GATE_LOOP_GUARD' && g.status === 'approved');
  const overrides = allGates.filter((g) => (g.gateKey === 'GATE_CIRCUIT_BREAKER' || g.gateKey === 'GATE_LOOP_GUARD') && g.status === 'approved').length;
  const { maxFilesPerRepair: maxFiles, maxLinesPerRepair: maxLines } = computeAdaptiveBlastRadiusLimits(ws, { approvedOverride: approvedLg });
  const guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), { maxFilesPerRepair: maxFiles, maxLinesPerRepair: maxLines });
  const persisted = host.db.listRepairAttempts(run.id).filter((r) => r.sliceId === 'S5_VERIFY');
  guard.hydrateFromPersistedAttempts(persisted, { clearTerminalBlockForHumanOverride: overrides > 0 });
  const lockManifest = fs.existsSync(path.join(ws, '.pipeline/test-lock.json')) ? host.loadTestLock(ws) : null;
  const lockedTestFiles = lockManifest ? Object.keys(lockManifest.files) : [];
  const isNonBuiltin = host.runners.get(project.runnerId).info.kind !== 'builtin';
  let s5QaArbitrationRounds = 0, s5EmptyPatchRetries = 0, s5EmptyPatchNudge = false;

  const verifyRel = '.pipeline/verification-report.json', qualRel = '.pipeline/quality-report.json', revRel = '.pipeline/code-review.json';
  let verification: RuntimeVerificationReport | null = null, scorecard: QualityScorecard | null = null, codeReview: CodeReviewReport | null = null;
  let seeded = false, reusePreRevert = false, prevMutationPassed = false, prevReviewApproved = false;
  let pendingS5CommitMsg: string | null = null;
  const visitedS5States = new Set<string>([computeWorkspaceStateHash(ws)]);
  const seenS5Fingerprints = new Set<string>();
  let prevFailedCount: number | null = null;
  const getMaxS5Repairs = (curRun: RunRecord) => Math.min(2, Math.max(0, curRun.maxRepairAttempts)) + overrides * 2;
  const buildCanonicalS5Fp = (v: RuntimeVerificationReport, sc: QualityScorecard, cr: CodeReviewReport) =>
    computeS5FailureFingerprint(v, sc, cr);
  const logS5 = (curRun: RunRecord, text: string, stream: 'stdout' | 'stderr' = 'stdout') =>
    host.appendLiveLog(curRun, stageId, 'verifier:s5', stream, `${text}\n`, ws);
  const pauseS5Circuit = (curRun: RunRecord, key: 'GATE_LOOP_GUARD' | 'GATE_CIRCUIT_BREAKER', title: string, reason: string): StageOutcome => {
    logS5(curRun, `⛔ ${title}：${reason}`, 'stderr');
    host.recordAudit(curRun, 'loop_guard_stopped', stageId, 'anti-loop-guard', `[${title}] ${reason}`, { gateKey: key });
    host.pauseAtGate(curRun, stageId, key, title, reason);
    return { summary: reason, artifacts: [qualRel, revRel, verifyRel], pausedForGate: true };
  };

  for (let s5Attempt = 0; ; s5Attempt++) {
    const curProject = host.db.getProject(project.id) ?? project;
    const curRun = host.db.getRun(run.id) ?? run;
    const maxRepairs = getMaxS5Repairs(curRun);
    if (s5Attempt > maxRepairs) break;
    const reusedSnapshot = reusePreRevert && Boolean(verification && scorecard && codeReview);
    if (!reusePreRevert || !verification || !scorecard || !codeReview) {
      logS5(curRun, `▶ 任务目标：S5 全维度验收（安全第一 → 性能韧性 → 体验契约）${s5Attempt > 0 ? ` · 第 ${s5Attempt} 轮复验` : ''}`);
      const liveBf = host.resolveBrownfieldContext(curProject, profile);
      for (const [k, label] of [['build', '构建失败'], ['e2e', '预发 E2E 冒烟失败']] as const) {
        if (liveBf.commands[k]) {
          const r = await host.runProfileCommand(curProject, curRun, stageId, k, liveBf.commands[k]!, signal);
          if (!r.ok) {
            if (pendingS5CommitMsg) {
              await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
              pendingS5CommitMsg = null;
              host.invalidateWorkspaceView(ws);
            }
            throw new Error(`${label}：${r.output}`);
          }
        }
      }
      verification = await runRuntimeVerification(ws, profile.targetType, {
        mobile: { target: curProject.mobileTestTarget, endpoint: curProject.mobileDeviceEndpoint, strictRealDevice: curProject.mobileStrictRealDevice },
        boot: { startCommand: curProject.appStartCommand, healthPath: curProject.appHealthPath },
        testCommand: liveBf.commands.test ?? undefined, productionUrl: curProject.productionUrl,
        changedFiles: liveBf.changedFilesOnly, isBrownfield: liveBf.isBrownfield, sandboxMode: curProject.sandboxMode,
        dockerImage: curProject.sandboxImage, iterationNo: curRun.iterationNo,
        terminalFormFactor: resolveFrameworkPlan({ requirement: curProject.requirement, targetType: profile.targetType, preferences: curProject.stackPreferences }).terminalFormFactor,
        requirement: curProject.requirement,
        stackPreferences: curProject.stackPreferences ?? null,
        verificationPolicy: curProject.verificationPolicy ?? null,
        skipMutationTest: s5Attempt > 0 && prevMutationPassed,
        onLog: (line, st) => logS5(curRun, line, st),
      });
      if (verification.mutationTest?.passed) prevMutationPassed = true;
      fs.writeFileSync(path.join(ws, verifyRel), `${JSON.stringify(verification, null, 2)}\n`, 'utf8');
      host.recordAudit(curRun, verification.passed ? 'runtime_verification_passed' : 'runtime_verification_failed', stageId, 'runtime-verifier', `四维运行时验证：综合 ${verification.overallScore}/100（安全DAST ${verification.dimensions.securityDast.score} · 性能P95=${verification.performance?.p95Ms ?? 0}ms · 弱网韧性 ${verification.dimensions.networkResilience.score} · UI体验 ${verification.dimensions.uiContract.score} · 档位 ${verification.verificationPlan?.stressTier ?? 'fast'}）`, { overallScore: verification.overallScore, passed: verification.passed, performance: verification.performance, activePacks: verification.verificationPlan?.activePackIds, stressTier: verification.verificationPlan?.stressTier, s5Attempt });

      scorecard = evaluateWorkspaceQuality(ws, profile.targetType, { changedFilesOnly: liveBf.changedFilesOnly, isBrownfield: liveBf.isBrownfield });
      fs.writeFileSync(path.join(ws, qualRel), `${JSON.stringify(scorecard, null, 2)}\n`, 'utf8');
      logS5(curRun, `${scorecard.passed ? '✓' : '✕'} [质量评分卡] 综合 ${scorecard.overallScore}/100（代码 ${scorecard.codeQualityScore} · AC覆盖 ${scorecard.acCoveragePercent}% · 阻塞项 ${scorecard.blockers.length}）`, scorecard.passed ? 'stdout' : 'stderr');
      host.recordAudit(curRun, scorecard.passed ? 'quality_gate_passed' : 'quality_gate_failed', stageId, 'quality-gate', `质量评分卡：综合 ${scorecard.overallScore}/100（代码 ${scorecard.codeQualityScore} · AC覆盖 ${scorecard.acCoveragePercent}% · 产品就绪 ${scorecard.productReadinessScore}）`, { overallScore: scorecard.overallScore, acCoveragePercent: scorecard.acCoveragePercent, blockers: scorecard.blockers.length, s5Attempt });

      if (s5Attempt > 0 && prevReviewApproved) {
        codeReview = buildCodeReviewReport({ workspacePath: ws, reviewerName: 'deterministic-recheck', aiReviewRaw: '', changedFilesOnly: liveBf.changedFilesOnly });
        logS5(curRun, `${codeReview.approved ? '✓' : '✕'} [代码审查复核] ${codeReview.summary}`, codeReview.approved ? 'stdout' : 'stderr');
      } else {
        const reviewRes = await host.invokeRunner(curProject, curRun, { role: 'code-reviewer', stageId, projectName: curProject.name, slug: curProject.slug, requirement: curProject.requirement, profile, workspacePath: ws, signal });
        codeReview = buildCodeReviewReport({ workspacePath: ws, reviewerName: `adversarial-reviewer(${curProject.runnerId})`, aiReviewRaw: reviewRes.rawOutput, changedFilesOnly: liveBf.changedFilesOnly });
        if (codeReview.aiParseFailed && host.runners.get(curProject.runnerId).info.kind !== 'builtin' && !signal.aborted) {
          host.recordAudit(curRun, 'code_review_json_retry', stageId, 'code-reviewer', 'AI 审查器首次返回非合法 JSON，已自动触发 1 轮严格 JSON 格式重试', {});
          const retryRes = await host.invokeRunner(curProject, curRun, {
            role: 'code-reviewer', stageId, projectName: curProject.name, slug: curProject.slug,
            requirement: curProject.requirement, profile, workspacePath: ws, signal,
            humanFeedback: 'Your previous output could not be parsed as valid JSON. Respond STRICTLY with a single JSON object matching { "approved": boolean, "summary": string, "findings": [...] } and no surrounding prose.',
          });
          codeReview = buildCodeReviewReport({ workspacePath: ws, reviewerName: `adversarial-reviewer(${curProject.runnerId})`, aiReviewRaw: retryRes.rawOutput, changedFilesOnly: liveBf.changedFilesOnly });
        }
        logS5(curRun, `${codeReview.approved ? '✓' : '✕'} [独立对抗式审查] ${codeReview.summary}`, codeReview.approved ? 'stdout' : 'stderr');
      }
      prevReviewApproved = codeReview.approved;
      fs.writeFileSync(path.join(ws, revRel), `${JSON.stringify(codeReview, null, 2)}\n`, 'utf8');
      host.recordAudit(curRun, codeReview.approved ? 'code_review_passed' : 'code_review_blocked', stageId, 'code-reviewer', codeReview.summary, { approved: codeReview.approved, findings: codeReview.findings.length, critical: codeReview.findings.filter((f) => f.severity === 'critical').length, s5Attempt });
    }
    reusePreRevert = false;
    if (verification.passed && scorecard.passed && codeReview.approved) {
      if (pendingS5CommitMsg) {
        await host.flushRunLogWrites(curRun.id);
        await commitAllAsync(ws, pendingS5CommitMsg);
        pendingS5CommitMsg = null;
        host.invalidateWorkspaceView(ws);
      }
      logS5(curRun, `✓ 阶段生成完成：S5 全维度验收通过（综合 ${verification.overallScore}/100 · 安全 ${verification.dimensions.securityDast.score} · 性能基线 ${verification.dimensions.performanceBaseline.score} · 弱网韧性 ${verification.dimensions.networkResilience.score} · 体验 ${verification.dimensions.uiContract.score}）`);
      break;
    }

    const failureParts: string[] = [];
    if (!codeReview.approved) failureParts.push(`独立对抗式代码审查拦截高危问题：${codeReview.findings.filter(isBlockingReviewFinding).map((f) => `[${f.category}] ${f.file}: ${f.title} — ${f.detail}`).join('; ') || codeReview.summary}`);
    if (!verification.passed) {
      failureParts.push(`四维运行时验证门禁未通过：${verification.checks.filter((c) => !c.passed).map((c) => `[${c.id}] ${c.detail}`).join('; ')}`);
      for (const sc of verification.scenarioResults.filter((s) => !s.passed && s.forensics)) {
        const f = sc.forensics!;
        failureParts.push(`剧本[${sc.id}]失败现场：Step #${f.failedStepIndex}, URL=${f.currentUrl ?? 'unknown'}, pageExceptions=${f.pageExceptions.join(' | ') || 'none'}, consoleErrors=${f.consoleErrors.join(' | ') || 'none'}, failedAPI=${f.failedNetworkRequests.map((r) => `${r.method} ${r.url} -> ${r.status}`).join(', ') || 'none'}`);
      }
    }
    if (!scorecard.passed) failureParts.push(formatQualityGateFailure(scorecard));
    const combinedError = failureParts.join('\n');
    if (signal.aborted) throw new Error('RUN_CANCELLED');

    const latestProject = host.db.getProject(project.id) ?? curProject;
    const latestRun = host.db.getRun(run.id) ?? curRun;
    const liveMaxRepairs = getMaxS5Repairs(latestRun);
    const { keyCount: curFailedCount, fp: canonicalFp } = buildCanonicalS5Fp(verification, scorecard, codeReview);

    // Anti-Loop Guard 1 & 2 apply only on fresh post-commit S5 verification runs (not after a rolled-back patch reuses the pre-revert snapshot)
    if (!reusedSnapshot) {
      if (seenS5Fingerprints.has(canonicalFp)) {
        if (pendingS5CommitMsg) {
          await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
          pendingS5CommitMsg = null;
          host.invalidateWorkspaceView(ws);
        }
        return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈未收敛已自动熔断 (stop_duplicate_error)', `连续修复后仍出现完全相同的失败集合 (fp=${canonicalFp} · ${curFailedCount} 项未通过)，立即停止循环并转人工拍板：${trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 320), 260)}`);
      }
      if (prevFailedCount !== null && curFailedCount > prevFailedCount) {
        await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
        pendingS5CommitMsg = null;
        host.invalidateWorkspaceView(ws);
        return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈引发失败项激增已回滚熔断', `修复后失败项从 ${prevFailedCount} 项恶化至 ${curFailedCount} 项，已自动回滚并熔断停止无休止修补。`);
      }
      if (pendingS5CommitMsg) {
        await host.flushRunLogWrites(latestRun.id);
        await commitAllAsync(ws, pendingS5CommitMsg);
        pendingS5CommitMsg = null;
        host.invalidateWorkspaceView(ws);
      }
      seenS5Fingerprints.add(canonicalFp);
      prevFailedCount = curFailedCount;
    }

    // Anti-Loop Guard 2b: Locked-test-only mutation failure cannot be fixed by editing production code in S5
    const failedChecksForGuard = verification.checks.filter((c) => !c.passed);
    const onlyMutationFailed =
      scorecard.passed &&
      codeReview.approved &&
      verification.scenarioResults.every((s) => s.passed) &&
      failedChecksForGuard.length > 0 &&
      failedChecksForGuard.every((c) => c.id === 'MUTATION_TEST_EFFECTIVENESS') &&
      lockedTestFiles.length > 0;
    if (onlyMutationFailed) {
      return pauseS5Circuit(
        latestRun,
        'GATE_LOOP_GUARD',
        '锁定测试变异覆盖不足拦截（需回退 S3 补充断言）',
        `S5 其余安全、性能、体验与代码审查均已通过，仅锁定测试变异覆盖不足（S5 无权修改锁定测试文件，继续自愈业务代码无效）。请点击「+ 回退 S3 修正锁定测试」补充针对性断言：${trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 320), 260)}`
      );
    }

    // Anti-Loop Guard 2c: Locked acceptance-scenario DSL/placeholder defects cannot be fixed by editing app code in S5
    const onlyScenarioFailed =
      scorecard.passed &&
      codeReview.approved &&
      failedChecksForGuard.length > 0 &&
      failedChecksForGuard.every((c) => c.id.startsWith('SCENARIO_')) &&
      lockedTestFiles.length > 0;
    if (onlyScenarioFailed) {
      const failedScenarioIds = new Set(verification.scenarioResults.filter((s) => !s.passed).map((s) => s.id));
      const scenarioSchemaErrors = validateAcceptanceScenariosFile(ws).filter(
        (err) => !err.includes(' [') || [...failedScenarioIds].some((id) => err.includes(`[${id} `))
      );
      const hasUnresolvedPlaceholder = verification.scenarioResults
        .filter((s) => !s.passed)
        .some((s) => s.steps.some((st) => /未解析的模板占位符|\{\{[a-zA-Z0-9_.-]+\}\}/.test(st.error ?? '')));
      if (scenarioSchemaErrors.length > 0 || hasUnresolvedPlaceholder) {
        const detail = scenarioSchemaErrors.length > 0
          ? scenarioSchemaErrors.slice(0, 4).join('；')
          : trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 320), 260);
        return pauseS5Circuit(
          latestRun,
          'GATE_LOOP_GUARD',
          '锁定验收剧本存在格式/占位符缺陷（需回退 S3 修正）',
          `S5 其余门禁均已通过，仅锁定验收剧本自身存在语法或未解析占位符缺陷（S5 无权修改锁定剧本，继续改业务代码无效）。请点击「+ 回退 S3 修正锁定测试」修复剧本：${detail}`
        );
      }
    }

    // Anti-Loop Guard 3: Hard S5 cap & global budget cap
    if (s5Attempt >= liveMaxRepairs) {
      return pauseS5Circuit(latestRun, 'GATE_CIRCUIT_BREAKER', `S5 验收自愈达到上限熔断 (${liveMaxRepairs} 轮)`, `已执行 ${liveMaxRepairs} 轮自动修复仍未全部通过，已停止重试转人工审阅：${trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 340), 280)}`);
    }
    const effectiveMaxBudget = Math.max(latestRun.maxBudgetUsd, latestProject.maxBudgetUsd);
    if (latestRun.estimatedCostUsd > effectiveMaxBudget) {
      host.pauseAtGate(latestRun, stageId, 'GATE_BUDGET_EXCEEDED', `预发自愈成本熔断：$${latestRun.estimatedCostUsd.toFixed(4)} / $${effectiveMaxBudget.toFixed(2)}`, '预发验收自愈修复前超出成本预算，已暂停等待人工确认。');
      return { summary: '超出预算已熔断', artifacts: [qualRel, revRel, verifyRel], pausedForGate: true };
    }

    const localRound = s5Attempt + 1, attemptNo = persisted.length + localRound;
    const failureFp = !seeded ? guard.recordInitialFailure('L3_E2E', combinedError) : normalizeErrorFingerprint('L3_E2E', combinedError);
    seeded = true;
    const strategy = selectRepairStrategy(((attemptNo - 1) % 3) + 1);
    const effectiveInstruction = s5EmptyPatchNudge
      ? `${strategy.instruction}\n\nIMPORTANT: Your previous turn produced ZERO file edits (empty patch). You MUST call your file-editing tool right now to apply a concrete root-cause fix on disk.`
      : strategy.instruction;
    s5EmptyPatchNudge = false;
    logS5(latestRun, `↻ 触发 S5 自愈修复 #${localRound}/${liveMaxRepairs}（${strategy.strategy} · 失败集合 fp=${canonicalFp}）`);
    host.recordAudit(latestRun, 's5_repair_triggered', stageId, 'repair-engineer', `S5 真实验收未通过，自动回流 S4 启动第 ${localRound}/${liveMaxRepairs} 轮现场自愈（累计 #${attemptNo} · fp=${canonicalFp} · ${strategy.strategy}）`, { repairRound: localRound, attemptNo, errorFingerprint: canonicalFp, error: combinedError.slice(0, 600) });

    const repairRes = await host.invokeRunner(latestProject, latestRun, {
      role: 'repair-engineer', stageId: 'S4_BUILD_HEAL', projectName: latestProject.name, slug: latestProject.slug, requirement: latestProject.requirement, profile, workspacePath: ws, signal,
      repairContext: { attemptNo, gateLayer: 'L3_E2E', errorFingerprint: failureFp, errorOutput: combinedError, lockedTestFiles, strategyInstruction: effectiveInstruction, previousAttemptsDigest: guard.formatEpisodicMemory(), maxFilesBudget: maxFiles, maxLinesBudget: maxLines },
    });
    await host.flushRunLogWrites(run.id);
    const postLock = lockManifest ? verifyTestLock(ws, lockManifest) : { valid: true, tamperedFiles: [] as string[] };
    if (!postLock.valid) await restoreFilesFromHeadAsync(ws, lockedTestFiles);
    const diff = redactSecrets(await getWorkingDiffAsync(ws));
    const postStateHash = computeWorkspaceStateHash(ws);

    // Pre-reverify fast anti-loop checks (zero wasted S5 re-runs!)
    if (!postLock.valid) {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', '安全熔断：S5 自愈企图篡改锁定测试', `已自动还原：${postLock.tamperedFiles.join(', ')}`);
    }
    if (!diff || diff === '(no working diff captured)') {
      const staticDeadlocks = lockedTestFiles.length > 0 ? inspectSelfContradictoryTestDeadlocks(ws, lockedTestFiles) : [];
      const conflictMsg = repairRes.lockedConstraintReason
        || (repairRes.skippedReadonlyFiles?.length ? `只读内置文件冲突: ${repairRes.skippedReadonlyFiles.join(', ')}` : '')
        || staticDeadlocks[0]
        || '';
      if (conflictMsg && lockManifest && lockedTestFiles.length > 0 && s5QaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS && !signal.aborted) {
        s5QaArbitrationRounds++;
        const arb = await tryIndependentQaTestArbitration({
          host, project: latestProject, run: latestRun, profile, stageId: 'S5_STAGE_VERIFY',
          lockedTestFiles, lockManifest, conflictSummary: conflictMsg, errorOutput: combinedError,
          round: s5QaArbitrationRounds, signal,
        });
        if (arb.resolved) {
          reusePreRevert = false;
          visitedS5States.clear();
          seenS5Fingerprints.clear();
          s5Attempt--;
          continue;
        }
      } else if (!conflictMsg && isNonBuiltin && s5EmptyPatchRetries < 1 && !signal.aborted) {
        s5EmptyPatchRetries++;
        s5EmptyPatchNudge = true;
        reusePreRevert = true;
        s5Attempt--;
        logS5(latestRun, '↻ S5 检测到非预期空补丁（第 1 次），自动补充定向落盘提示重试 1 轮');
        continue;
      }

      const rec: RepairAttemptRecord = { id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: 'L3_E2E', testLockValid: true, errorFingerprint: canonicalFp, loopVerdict: 'stop_no_op', errorSummary: redactSecrets(combinedError).slice(0, 1200), rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: '(no working diff captured)', passed: false, createdAt: new Date().toISOString() };
      host.db.insertRepairAttempt(rec); host.emitStream('repair_recorded', project.id, run.id, { repair: rec });
      if (repairRes.lockedConstraintReason) {
        return pauseS5Circuit(
          latestRun,
          'GATE_LOOP_GUARD',
          '锁定测试冲突拦截（需回退 S3 修正）',
          `修复工程师检测到锁定测试约束冲突（S5 无权修改锁定测试）：${trimGateExcerpt(redactSecrets(repairRes.lockedConstraintReason), 260)}。请点击「+ 回退 S3 修正锁定测试」并打回重跑。`
        );
      }
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈空补丁熔断 (stop_no_op)', '修复引擎未产生任何有效源码改动，立即停止空转并转人工介入。');
    }
    if (visitedS5States.has(postStateHash)) {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
      const rec: RepairAttemptRecord = { id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: 'L3_E2E', testLockValid: true, errorFingerprint: canonicalFp, loopVerdict: 'stop_oscillation', errorSummary: redactSecrets(combinedError).slice(0, 1200), rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: diff.slice(0, 4000), passed: false, createdAt: new Date().toISOString() };
      host.db.insertRepairAttempt(rec); host.emitStream('repair_recorded', project.id, run.id, { repair: rec });
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈状态振荡熔断 (stop_oscillation)', `代码状态哈希 ${postStateHash} 与历史快照完全重复，已拦截 A↔B 往复修改。`);
    }
    const blast = measureDiffBlastRadius(diff);
    const allowSplit = combinedError.includes('GOD_FILE_MONOLITH');
    const effMaxFiles = allowSplit ? Math.max(maxFiles, 16) : maxFiles, effMaxLines = allowSplit ? Math.max(maxLines, 1600) : maxLines;
    if (isBlastRadiusExceeded(blast, { maxFiles: effMaxFiles, maxLines: effMaxLines })) {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈爆炸半径熔断 (stop_blast_radius)', `单轮改动过大（${formatBlastRadiusSummary(blast)}，上限 ${effMaxFiles} 文件 / ${effMaxLines} 行），已回滚防止越修越烂。`);
    }
    const bandAidSmells = detectBandAidPatchSmells(diff);
    if (bandAidSmells.length) {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
      logS5(latestRun, `⚠ 已拦截创可贴补丁并回滚：${bandAidSmells.join('；')}`, 'stderr');
      if (localRound >= liveMaxRepairs) return pauseS5Circuit(latestRun, 'GATE_CIRCUIT_BREAKER', 'S5 验收自愈达上限（创可贴补丁已拦截）', bandAidSmells.join('；'));
      reusePreRevert = true;
      continue;
    }
    visitedS5States.add(postStateHash);

    const reg = await runVerificationGates(host, latestProject, latestRun, profile, signal);
    const ev = guard.evaluateAttempt({ attemptNo, previousLayer: 'L3_E2E', nextLayer: reg?.layer ?? null, nextError: reg?.output ?? null, rootCause: repairRes.rootCause ?? repairRes.summary, gitDiff: diff, postStateHash, allowModularRefactorSplit: allowSplit });
    const errSum = (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid')
      ? `[REVERTED ${ev.verdict} -> ${reg?.layer ?? 'L3_E2E'}] ${extractSalientErrorExcerpt(reg?.output || ev.reason, 900)}` : combinedError;
    const rec: RepairAttemptRecord = {
      id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: 'L3_E2E', testLockValid: true,
      errorFingerprint: canonicalFp, loopVerdict: ev.verdict, errorSummary: redactSecrets(errSum).slice(0, 1200),
      rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: diff.slice(0, 4000) || '(no working diff captured)',
      passed: reg === null && ev.verdict === 'continue', createdAt: new Date().toISOString(),
    };
    host.db.insertRepairAttempt(rec);
    host.emitStream('repair_recorded', project.id, run.id, { repair: rec });

    if (TERMINAL_STOP_VERDICTS.has(ev.verdict)) {
      if (ev.verdict === 'stop_blast_radius') { await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws); }
      const reason = ev.verdict === 'stop_no_op' && repairRes.skippedReadonlyFiles?.length ? `检测到只读文件死锁：修复 Agent 试图修改只读内置引擎文件（${repairRes.skippedReadonlyFiles.join(', ')}）被安全护栏拦截为空改动。` : ev.reason;
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', `S5 回流防死循环熔断 (${ev.verdict})`, reason);
    }
    if (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid') {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
      host.invalidateWorkspaceView(ws);
      logS5(latestRun, `⚠ S5 修复破坏已有门禁，已自动回滚：${ev.reason}`, 'stderr');
      host.recordAudit(latestRun, ev.verdict === 'revert_band_aid' ? 'band_aid_reverted' : 'regression_reverted', stageId, 'anti-loop-guard', `S5 回流修复被质量守卫回滚（第 ${localRound}/${liveMaxRepairs} 轮）：${ev.reason}`, { attemptNo, repairRound: localRound, verdict: ev.verdict });
      if (localRound >= liveMaxRepairs) return pauseS5Circuit(latestRun, 'GATE_CIRCUIT_BREAKER', `S5 验收自愈达上限熔断 (${liveMaxRepairs} 轮)`, `修复被防退化守卫拦截并回滚：${ev.reason}`);
      reusePreRevert = true;
      continue;
    }
    pendingS5CommitMsg = `fix(s5-verify): verified repair round ${attemptNo} for ${canonicalFp}`;
  }

  const res = await host.invokeRunner(project, run, { role: 'release-verifier', stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, humanFeedback, signal });
  return { summary: `${res.summary} (质量 ${scorecard?.overallScore ?? 0}/100 · 审查 ${codeReview?.approved ? '通过' : '拦截'} · 四维验证 ${verification?.overallScore ?? 0}/100)`, artifacts: [...res.filesWritten, qualRel, revRel, verifyRel] };
}

export async function runS6DeployVerify(
  host: OrchestratorHost,
  project: ProjectRecord,
  run: RunRecord,
  profile: StackProfile,
  humanFeedback: string | null,
  signal: AbortSignal
): Promise<StageOutcome> {
  const liveProject = host.db.getProject(project.id) ?? project;
  const ws = liveProject.workspacePath, stageId: StageId = 'S6_DEPLOY_VERIFY';
  const freeze = evaluateFreezeWindow(liveProject.freezeWindows);
  const hotfixInc = host.db.findIncidentByHotfixRunId(run.id);
  const isEmergency = Boolean(hotfixInc?.severity === 'critical');
  const breakGlass = host.db.listGates(run.id).some((g) => g.gateKey === 'GATE_FREEZE_WINDOW' && g.status === 'approved');
  if (freeze.frozen && !isEmergency && !breakGlass) {
    host.recordAudit(run, 'freeze_window_blocked', stageId, 'release-policy', freeze.reason, { matchedRule: freeze.matchedRule });
    host.pauseAtGate(run, stageId, 'GATE_FREEZE_WINDOW', `发布冻结窗拦截（${freeze.matchedRule ?? 'policy'}）`, freeze.reason);
    return { summary: freeze.reason, artifacts: [], pausedForGate: true };
  }
  if (freeze.frozen && isEmergency) host.recordAudit(run, 'freeze_window_hotfix_bypass', stageId, 'release-policy', `检测到 P0 线上事故热修，已按破窗策略绕过冻结窗（${freeze.matchedRule ?? 'policy'}）继续发布`, { matchedRule: freeze.matchedRule, incidentId: hotfixInc?.id ?? null });

  const prevTags = await listReleaseTagsAsync(ws);
  const s6Bf = host.resolveBrownfieldContext(liveProject, profile);
  const health = s6Bf.commands.healthcheck ? await host.runProfileCommand(liveProject, run, stageId, 'healthcheck', s6Bf.commands.healthcheck, signal) : { ok: true, output: 'Skipped' };
  if (!health.ok) {
    const rbTag = prevTags[0] ?? null;
    if (rbTag) {
      await host.flushRunLogWrites(run.id);
      const ok = await rollbackToTagAsync(ws, rbTag);
      host.invalidateWorkspaceView(ws);
      const msg = ok ? `生产健康探针失败，已自动回滚工作区至上一个健康版本 ${rbTag}` : `生产健康探针失败，自动回滚至 ${rbTag} 失败，需人工处理`;
      host.recordAudit(run, 'rollback_executed', stageId, 'release-guard', msg, { rollbackTag: rbTag, healthOutput: health.output.slice(0, 800) });
      void host.notify(run, 'rollback_executed', '生产探针失败已触发自动回滚', msg);
    }
    throw new Error(`生产健康探针失败（已触发回滚保护）：${health.output}`);
  }

  const res = await host.invokeRunner(liveProject, run, { role: 'release-verifier', stageId, projectName: liveProject.name, slug: liveProject.slug, requirement: liveProject.requirement, profile, workspacePath: ws, humanFeedback, signal });
  const tagName = `release/v${run.iterationNo}-${run.id.slice(0, 6)}`;
  await host.flushRunLogWrites(run.id);
  await commitAllAsync(ws, `release(pipeline): v${run.iterationNo} production verified`);
  await createReleaseTagAsync(ws, tagName);
  host.invalidateWorkspaceView(ws);
  host.db.updateRun(run.id, { releaseTag: tagName });
  host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🏷 已创建可秒级回滚发布标签：${tagName}\n`, ws);
  host.recordAudit(run, 'release_tagged', stageId, 'release-verifier', `生产验证通过，已创建可回滚 Release Tag: ${tagName}`, { tagName });

  const deployProject = host.db.getProject(project.id) ?? liveProject;
  const pushRemoteIfConfigured = async () => {
    if (!deployProject.repoUrl) return;
    if (deployProject.gitDeliveryMode === 'pull-request') {
      const projEnv = loadProjectEnv(ws);
      const pr = await pushBranchAndCreatePr({
        workspacePath: ws, repoUrl: deployProject.repoUrl, branchName: `forgeflow/v${run.iterationNo}-${run.id.slice(0, 6)}`,
        title: `[ForgeFlow v${run.iterationNo}] ${deployProject.name}${run.changeRequest ? `: ${run.changeRequest.slice(0, 60)}` : ''}`,
        body: host.exportRunReportMarkdown(run.id), githubToken: projEnv.GITHUB_TOKEN || process.env.GITHUB_TOKEN || null,
      });
      host.db.updateRun(run.id, { branchName: pr.branchName, prUrl: pr.prUrl });
      host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🚀 ${pr.detail}\n`, ws);
      host.recordAudit(run, pr.pushed ? 'pr_created' : 'pr_push_skipped', stageId, 'git-remote', pr.detail, { branchName: pr.branchName, prUrl: pr.prUrl, pushed: pr.pushed });
    } else {
      const pushed = await pushReleaseToRemoteAsync(ws, deployProject.repoUrl, tagName);
      host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🚀 ${pushed.detail}\n`, ws);
      host.recordAudit(run, pushed.pushed ? 'release_pushed' : 'release_push_skipped', stageId, 'git-remote', pushed.detail, { tagName, pushed: pushed.pushed });
    }
  };

  // ssh-docker pulls from git remote on the target host, so push before invoking it.
  let pushedBeforeDeploy = false;
  if (deployProject.deployTarget === 'ssh-docker' && deployProject.repoUrl) {
    await pushRemoteIfConfigured();
    pushedBeforeDeploy = true;
  }

  const rollbackFailedProdDeploy = async (reason: string) => {
    await deleteReleaseTagAsync(ws, tagName);
    host.db.updateRun(run.id, { releaseTag: null });
    const rbTag = prevTags[0] ?? null;
    if (rbTag) {
      const localOk = await rollbackToTagAsync(ws, rbTag);
      host.invalidateWorkspaceView(ws);
      let remoteDetail = '无需远端回滚';
      if (deployProject.deployTarget !== 'local-sandbox') {
        const rbRes = await executeDeployAdapter({ project: deployProject, run, environment: 'production', releaseTag: rbTag }).catch((e) => ({ ok: false, detail: e instanceof Error ? e.message : String(e) }));
        remoteDetail = rbRes.ok ? `远端已回滚至 ${rbTag}` : `远端回滚异常：${rbRes.detail}`;
      }
      const msg = localOk
        ? `生产发布/探针失败，已撤回标签 ${tagName} 并回滚至 ${rbTag}（${remoteDetail}）`
        : `生产发布/探针失败，已撤回标签 ${tagName}，但本地回滚至 ${rbTag} 失败`;
      host.recordAudit(run, 'rollback_executed', stageId, 'release-guard', msg, { failedTag: tagName, rollbackTag: rbTag, reason, remoteDetail });
      void host.notify(run, 'rollback_executed', '生产发布失败已触发回滚', msg);
    } else {
      host.recordAudit(run, 'release_tag_reverted', stageId, 'release-guard', `生产发布/探针失败，已撤回未生效标签 ${tagName}（无更早历史标签可回滚）`, { failedTag: tagName, reason });
    }
  };

  const prodDeploy = await executeDeployAdapter({ project: deployProject, run, environment: 'production', releaseTag: tagName });
  host.appendLiveLog(run, stageId, 'system:pipeline', prodDeploy.ok ? 'stdout' : 'stderr', `${prodDeploy.ok ? '🚀 生产环境部署核验完成：' : '✕ 生产环境部署失败：'}${prodDeploy.detail}\n`, ws);
  host.recordAudit(run, prodDeploy.ok ? 'production_deployed' : 'production_deploy_failed', stageId, `deploy(${prodDeploy.target})`, prodDeploy.detail, { environment: 'production', tagName, deployedUrl: prodDeploy.deployedUrl });
  if (!prodDeploy.ok) {
    await rollbackFailedProdDeploy(prodDeploy.detail);
    throw new Error(`生产环境外部发布失败：${prodDeploy.detail}`);
  }

  if (deployProject.deployTarget !== 'local-sandbox' && deployProject.deployTarget !== 'eas-build' && deployProject.deployTarget !== 'wechat-miniprogram-ci' && prodDeploy.deployedUrl) {
    const liveProbe = await verifyDeployedUrlHealth(prodDeploy.deployedUrl);
    host.appendLiveLog(run, stageId, 'system:pipeline', liveProbe.ok ? 'stdout' : 'stderr', `${liveProbe.ok ? '✓' : '✕'} 部署后线上探针：${liveProbe.detail}\n`, ws);
    host.recordAudit(run, liveProbe.ok ? 'post_deploy_probe_passed' : 'post_deploy_probe_failed', stageId, 'release-guard', liveProbe.detail, { deployedUrl: prodDeploy.deployedUrl, statusCode: liveProbe.statusCode, tagName });
    if (!liveProbe.ok) {
      await rollbackFailedProdDeploy(liveProbe.detail);
      throw new Error(`部署后线上探针校验失败（已触发回滚保护）：${liveProbe.detail}`);
    }
  }

  if (!pushedBeforeDeploy && deployProject.repoUrl) await pushRemoteIfConfigured();
  if (prodDeploy.deployedUrl && !deployProject.productionUrl) host.db.updateProjectSettings(deployProject.id, { productionUrl: prodDeploy.deployedUrl });
  if (prodDeploy.deployedUrl?.startsWith('https://')) {
    try {
      const relCfg = loadReleaseConfig(ws, deployProject);
      if (relCfg.cloud.autoSyncApiBase) {
        saveReleaseConfig(ws, {
          cloud: { productionDomain: prodDeploy.deployedUrl },
          mobile: { apiBaseUrl: prodDeploy.deployedUrl },
          miniprogram: { apiBaseUrl: prodDeploy.deployedUrl },
        }, deployProject);
      }
    } catch { /* non-fatal sync */ }
  }
  saveVisualBaselines(ws);
  return { summary: `${res.summary} (Tag: ${tagName})`, artifacts: res.filesWritten };
}
