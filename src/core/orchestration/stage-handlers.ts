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
  extractPrototypeDesignSystem,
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
import { checkAcTraceability, evaluateWorkspaceQuality, formatQualityGateFailure, type QualityScorecard } from '../quality-gate.js';
import { evaluateFreezeWindow } from '../release-policy.js';
import { runRuntimeVerification, type RuntimeVerificationReport } from '../runtime-verifier.js';
import { loadProjectEnv, redactSecrets, scanWorkspaceSecurity } from '../security.js';
import { checkStackToolchainPreflight } from '../sandbox.js';
import { saveVisualBaselines } from '../shadow-replay.js';
import { isMobileLikeTerminal } from '../profiles/terminal-standards.js';
import { collectRecentDesignFingerprints } from '../design-brief.js';
import { loadIdeationSession, runVerbalizedIdeationPrepass, type IdeationCandidate } from '../design/ideation-sampler.js';
import { extractRegionPatchContext, parseSurgicalPatchDirective } from '../design/surgical-patch.js';
import { formatInspirationAnchorForPrompt, formatTasteProfileForPrompt, loadTasteProfile, pickCrossDomainInspiration } from '../design/taste-and-inspiration.js';
import { buildBespokeVariantPrompt, generateDesignConceptVariants, selectDesignVariant } from '../design/variant-explorer.js';
import { generateLocalDesignAssets, shouldGenerateBespokeImages } from '../design/visual-asset-generator.js';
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
import { readJsonFileSafe, TERMINAL_STOP_VERDICTS, type OrchestratorHost, type StageOutcome } from './types.js';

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
  const s1Plan = resolveFrameworkPlan({ requirement: project.requirement, targetType: selected.targetType, preferences: project.stackPreferences ?? null });
  const displayReason =
    selected.id === 'mobile-expo' && s1Plan.terminalFormFactor === 'miniprogram'
      ? reason.replace('移动 App (Expo) + 后端数据库 (mobile-expo)', '小程序双端架构 + 后端数据库 (miniprogram)')
      : reason;
  host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `▶ 任务目标：解析业务需求与匹配技术栈架构\n  ↳ ${displayReason}\n`, ws);
  host.recordAudit(run, 'profile_selected', stageId, 'product-analyst', displayReason, { profileId: selected.id, targetType: selected.targetType, terminalFormFactor: s1Plan.terminalFormFactor });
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

export interface S2Checkpoint {
  runId: string;
  feedbackHash: string;
  creativity: number;
  ideationDone?: boolean;
  prototypeVerified?: boolean;
  prototypeScore?: number;
  updatedAt: string;
}

export const S2_CHECKPOINT_REL = '.pipeline/s2-checkpoint.json';

export function computeS2FeedbackHash(humanFeedback: string | null | undefined): string {
  const normalized = (humanFeedback ?? '').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

export function loadValidS2Checkpoint(
  workspacePath: string,
  expected: { runId: string; feedbackHash: string; creativity: number }
): S2Checkpoint | null {
  const abs = path.join(workspacePath, S2_CHECKPOINT_REL);
  if (!fs.existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as Partial<S2Checkpoint>;
    if (
      parsed.runId !== expected.runId ||
      parsed.feedbackHash !== expected.feedbackHash ||
      parsed.creativity !== expected.creativity
    ) {
      return null;
    }
    return {
      runId: parsed.runId,
      feedbackHash: parsed.feedbackHash,
      creativity: parsed.creativity,
      ideationDone: Boolean(parsed.ideationDone),
      prototypeVerified: Boolean(parsed.prototypeVerified),
      prototypeScore: typeof parsed.prototypeScore === 'number' ? parsed.prototypeScore : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return null;
  }
}

export function saveS2Checkpoint(workspacePath: string, checkpoint: Omit<S2Checkpoint, 'updatedAt'>): void {
  const abs = path.join(workspacePath, S2_CHECKPOINT_REL);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const payload: S2Checkpoint = { ...checkpoint, updatedAt: new Date().toISOString() };
  fs.writeFileSync(abs, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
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
  const freshProject = (host.db && typeof host.db.getProject === 'function' ? host.db.getProject(project.id) : null) ?? project;
  if (typeof freshProject.designCreativity === 'number') project.designCreativity = freshProject.designCreativity;
  let activeCreativity = freshProject.designCreativity ?? project.designCreativity ?? 50;
  const creMatch = humanFeedback?.match(/\[AESTHETIC_CREATIVITY:(\d{1,3})\]/);
  if (creMatch?.[1]) {
    activeCreativity = Math.max(0, Math.min(100, Math.round(Number(creMatch[1]))));
    if (activeCreativity !== project.designCreativity) host.db.updateProjectSettings(project.id, { designCreativity: activeCreativity });
  }
  const baseCtx = { stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, designCreativity: activeCreativity, humanFeedback, signal };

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
    const tokensAbs = path.join(ws, '.pipeline/design-tokens.css');
    const s2FormFactor = resolveFrameworkPlan({ requirement: project.requirement, targetType: profile.targetType, preferences: project.stackPreferences ?? null }).terminalFormFactor;
    const isMobileS2 = isMobileLikeTerminal(s2FormFactor);
    const surgicalPatch = parseSurgicalPatchDirective(humanFeedback);
    const wantsExploreVariants = Boolean(humanFeedback && /\[EXPLORE_VARIANTS\]/i.test(humanFeedback));
    const selectVariantMatch = humanFeedback?.match(/\[SELECT_VARIANT:(v[1-9]\d?)\]/i)?.[1] ?? null;

    const feedbackHash = computeS2FeedbackHash(humanFeedback);
    const s2Checkpoint = loadValidS2Checkpoint(ws, { runId: run.id, feedbackHash, creativity: activeCreativity });
    const canResumeVerifiedPrototype = Boolean(
      !surgicalPatch &&
      !wantsExploreVariants &&
      !selectVariantMatch &&
      s2Checkpoint?.prototypeVerified &&
      fs.existsSync(protoAbs) &&
      fs.existsSync(tokensAbs) &&
      !inspectPrototypeStaticIntegrity(fs.readFileSync(protoAbs, 'utf8')).hasFatalSyntaxOrTagError
    );

    if (canResumeVerifiedPrototype) {
      host.appendLiveLog(
        run,
        stageId,
        'verifier:s2',
        'stdout',
        `⏩ 命中 S2 原型断点缓存（已通过无头实测 ${s2Checkpoint?.prototypeScore ?? 80}/100），跳过重绘直接进入架构与 DDL 生成…\n`,
        ws
      );
      creativeFiles.push(DESIGN_PROTOTYPE_REL, '.pipeline/design-tokens.css');
      if (fs.existsSync(path.join(ws, 'DESIGN.md'))) creativeFiles.push('DESIGN.md');
    } else {

    const hasDbKv = Boolean(host.db && typeof host.db.getAppSetting === 'function');
    const tasteProfile = hasDbKv ? loadTasteProfile(host.db, typeof host.db.getDataDir === 'function' ? host.db.getDataDir() : undefined) : null;
    const tastePromptBlock = formatTasteProfileForPrompt(tasteProfile);
    const savedInspirations = host.db && typeof host.db.listDesignInspirations === 'function' ? host.db.listDesignInspirations() : [];
    const chosenInspiration = pickCrossDomainInspiration(savedInspirations, project.requirement, activeCreativity);
    const inspirationAnchorBlock = formatInspirationAnchorForPrompt(chosenInspiration);

    let bestHtml: string | null = null, bestScore = -1, ranUnverified = false;
    const snapBest = (score: number) => {
      if (!fs.existsSync(protoAbs)) return;
      const cand = fs.readFileSync(protoAbs, 'utf8');
      if (cand.trim().length >= 900 && !inspectPrototypeStaticIntegrity(cand).hasFatalSyntaxOrTagError && score >= bestScore) { bestHtml = cand; bestScore = score; }
    };

    let activeIdeationCandidate: IdeationCandidate | null = null;
    let generatedAssetPaths: string[] = [];

    if (surgicalPatch && fs.existsSync(protoAbs)) {
      const curHtml = fs.readFileSync(protoAbs, 'utf8');
      const regionCtx = extractRegionPatchContext(curHtml, surgicalPatch.selector, surgicalPatch.instruction);
      snapBest(0);
      host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `🎯 执行局部区域精准微调（${surgicalPatch.selector}），锁定其余已确认区块…\n`, ws);
      host.recordAudit(run, 'design_surgical_patch_started', stageId, 'creative-director', `针对区域 ${surgicalPatch.selector} 执行局部微调：${surgicalPatch.instruction.slice(0, 120)}`, { selector: surgicalPatch.selector });
      creativeFiles.push(...(await host.invokeRunner(project, run, {
        ...baseCtx,
        role: 'creative-director',
        tastePromptBlock,
        visualCritique: regionCtx.promptDirective,
      })).filesWritten);
      ranUnverified = true;
    } else {
      if (selectVariantMatch) {
        const picked = selectDesignVariant(ws, selectVariantMatch);
        if (picked) {
          activeIdeationCandidate = picked.candidate;
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `✓ 已选定概念方案 ${picked.label}（${picked.title}），正在扩写并精修全站原型…\n`, ws);
          host.recordAudit(run, 'design_variant_selected', stageId, 'human-reviewer', `已选定概念方向「${picked.title}」（p=${picked.typicalityProb.toFixed(2)}）进入全站精修`, { variantId: picked.id, title: picked.title });
        } else {
          const prevSession = loadIdeationSession(ws);
          activeIdeationCandidate = prevSession?.candidates.find((c) => c.id === selectVariantMatch) ?? null;
        }
      }

      if (!activeIdeationCandidate && !wantsExploreVariants && s2Checkpoint?.ideationDone) {
        const prevSess = loadIdeationSession(ws);
        const cachedIdeation = (prevSess?.activeSelectedId ? prevSess.candidates.find((c) => c.id === prevSess.activeSelectedId) : null) ?? prevSess?.candidates[0] ?? null;
        if (cachedIdeation) {
          activeIdeationCandidate = cachedIdeation;
          creativeFiles.push('.pipeline/design-ideation.json');
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `⏩ 复用本轮已采样的创意构思方向（${cachedIdeation.title}）…\n`, ws);
        }
      }

      if (!activeIdeationCandidate) {
        const wantCount = (activeCreativity >= 70 || wantsExploreVariants) ? 3 : 1;
        const recentFingerprints = collectRecentDesignFingerprints(ws);
        const runnersMaybe = host.runners as {
          getTextCompleter?: (id: string) => ((sys: string, user: string, sig?: AbortSignal, opts?: { json?: boolean; cwd?: string }) => Promise<string>) | null;
          getApiRunner?: (id: string) => { info: { available: boolean }; completeJson: (sys: string, user: string, sig?: AbortSignal) => Promise<string> } | null;
        };
        const textCompleter = typeof runnersMaybe.getTextCompleter === 'function' ? runnersMaybe.getTextCompleter(project.runnerId) : null;
        const apiRunner = !textCompleter && typeof runnersMaybe.getApiRunner === 'function' ? runnersMaybe.getApiRunner(project.runnerId) : null;
        const completeJsonFn = textCompleter
          ? (sys: string, user: string, sig?: AbortSignal) => textCompleter(sys, user, sig, { json: true, cwd: ws })
          : apiRunner?.info.available
            ? (sys: string, user: string, sig?: AbortSignal) => apiRunner.completeJson(sys, user, sig)
            : null;
        const useLiveLlmIdeation = Boolean(completeJsonFn && process.env.VITEST !== 'true');
        const ideationT0 = Date.now();
        const ideationOut = await runVerbalizedIdeationPrepass({
          projectName: project.name,
          requirement: project.requirement,
          workspacePath: ws,
          formFactor: s2FormFactor,
          isMobile: isMobileS2,
          creativity: activeCreativity,
          recentFingerprints,
          tastePromptBlock,
          inspirationAnchorBlock,
          count: wantCount,
          callJsonLlm: useLiveLlmIdeation
            ? (prompt) => completeJsonFn!(
                'You are an award-winning Creative Director performing Verbalized Sampling (arXiv:2510.01171). Output ONLY valid JSON with 5 genuinely distinct, domain-credible high-craft visual concepts (never off-domain gimmicks or template labels).',
                prompt,
                signal
              )
            : undefined,
        });
        const ideationElapsedMs = Date.now() - ideationT0;
        const runnerInfo = typeof host.runners.listInfo === 'function' ? host.runners.listInfo().find((r) => r.id === project.runnerId) : undefined;
        const isSlowReasoningEndpoint =
          ideationElapsedMs >= 45_000 ||
          /volces\.com/i.test(runnerInfo?.activeBaseUrl ?? '') ||
          /(?:ark-code|deepseek-r1|qwq|\bo1\b|\bo3\b)/i.test(runnerInfo?.activeModel ?? '');
        activeIdeationCandidate = ideationOut.primaryCandidate;
        creativeFiles.push('.pipeline/design-ideation.json');
        saveS2Checkpoint(ws, { runId: run.id, feedbackHash, creativity: activeCreativity, ideationDone: true, prototypeVerified: false });
        host.recordAudit(run, 'design_ideation_sampled', stageId, 'ideation-sampler', `已完成 Verbalized Sampling 构思采样（${ideationOut.session.source} · 创意度 ${activeCreativity}/100 · 主方向：${activeIdeationCandidate.title} p=${activeIdeationCandidate.typicalityProb.toFixed(2)}）`, {
          source: ideationOut.session.source,
          creativity: activeCreativity,
          count: ideationOut.selectedCandidates.length,
          primaryTitle: activeIdeationCandidate.title,
          typicalityProb: activeIdeationCandidate.typicalityProb,
        });

        if (ideationOut.selectedCandidates.length >= 2) {
          const useBespokeVariants = Boolean(textCompleter && process.env.VITEST !== 'true' && activeCreativity >= 70 && !isSlowReasoningEndpoint);
          if (isSlowReasoningEndpoint && activeCreativity >= 70) {
            host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `ⓘ 当前模型推理较慢（构思耗时 ${Math.round(ideationElapsedMs / 1000)}s），已自动切换为快速概念选优以节省等待时间…\n`, ws);
          } else {
            host.appendLiveLog(
              run,
              stageId,
              'verifier:s2',
              'stdout',
              useBespokeVariants
                ? `🎨 正在并行生成 ${ideationOut.selectedCandidates.length} 套差异化设计方案并执行浏览器实测选优…\n`
                : `🎨 正在基于 ${ideationOut.selectedCandidates.length} 个正交构思方向生成概念板并挑选初始方向…\n`,
              ws
            );
          }
          const manifest = await generateDesignConceptVariants({
            workspacePath: ws,
            projectName: project.name,
            requirement: project.requirement,
            formFactor: s2FormFactor,
            creativity: activeCreativity,
            candidates: ideationOut.selectedCandidates,
            autoSelectBest: true,
            signal,
            perVariantTimeoutMs: 75_000,
            generateVariantHtml: useBespokeVariants
              ? async (cand, _idx, varSignal) => {
                  try {
                    return await textCompleter!(
                      'You are a Principal Design Engineer. Output ONLY raw self-contained <!doctype html>...</html> (160-240 lines). Zero markdown fences, zero external CDN, zero innerHTML.',
                      buildBespokeVariantPrompt(cand, project.name, project.requirement, s2FormFactor, activeCreativity),
                      varSignal ?? signal,
                      { json: false, cwd: ws }
                    );
                  } catch {
                    return null;
                  }
                }
              : undefined,
          });
          const winner = manifest.variants.find((v) => v.selected);
          if (winner) {
            activeIdeationCandidate = winner.candidate;
            const winnerLog = winner.source === 'concept-fallback'
              ? `🏆 已选定初始视觉方向：${winner.label}「${winner.title}」（配色与对比度 ${winner.tasteScore} · 方向差异度 ${winner.noveltyScore} · 概念初选，成稿后将做完整实测体检）\n`
              : `🏆 方案实测优胜：${winner.label}「${winner.title}」（综合 ${winner.compositeScore} · 视觉规范 ${winner.tasteScore} · 结构差异 ${winner.noveltyScore}）\n`;
            host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', winnerLog, ws);
          }
          creativeFiles.push('.pipeline/design-variants/manifest.json');
          host.recordAudit(run, 'design_variants_generated', stageId, 'variant-explorer', `已生成 ${manifest.variants.length} 套差异化概念原型并完成 Taste×Novelty 赛马选优（优胜：${winner?.title ?? activeIdeationCandidate.title}）`, {
            variantIds: manifest.variants.map((v) => v.id),
            titles: manifest.variants.map((v) => v.title),
            activeVariantId: manifest.activeVariantId,
          });
        }
      }

      if (hasDbKv && shouldGenerateBespokeImages(project.requirement, s2FormFactor)) {
        const assetRes = await generateLocalDesignAssets({
          db: host.db,
          workspacePath: ws,
          projectName: project.name,
          requirement: project.requirement,
          candidate: activeIdeationCandidate,
          maxImages: 1,
        });
        if (assetRes.generated.length > 0) {
          generatedAssetPaths = assetRes.generated;
          creativeFiles.push(...assetRes.generated);
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `🖼 已生成并本地落盘 ${assetRes.generated.length} 张色调对齐主视觉资产（离线零外链）\n`, ws);
          host.recordAudit(run, 'design_assets_generated', stageId, 'visual-asset-generator', `已生成 ${assetRes.generated.length} 张与 OKLCH 色板对齐的本地视觉资产`, { assets: assetRes.generated });
        }
      }

      const creativeCtx = {
        ...baseCtx,
        role: 'creative-director' as const,
        ideationCandidate: activeIdeationCandidate,
        tastePromptBlock,
        inspirationAnchorBlock,
        generatedAssetPaths,
      };
      const cdRes = await host.invokeRunner(project, run, creativeCtx);
      creativeFiles.push(...cdRes.filesWritten);
      const wrotePrototype = cdRes.filesWritten.some(
        (f) => f.replace(/\\/g, '/').replace(/^\.\//, '') === DESIGN_PROTOTYPE_REL
      );
      if (!wrotePrototype && !signal.aborted) {
        host.appendLiveLog(
          run,
          stageId,
          'verifier:s2',
          'stderr',
          '⚠ 本轮设计总监未输出 .pipeline/design-prototype.html，自动触发 1 轮定向补齐…\n',
          ws
        );
        host.recordAudit(
          run,
          'design_prototype_missing_heal',
          stageId,
          'creative-director',
          '设计总监首轮未输出 .pipeline/design-prototype.html，自动触发 1 轮补齐生成',
          { writtenFiles: cdRes.filesWritten }
        );
        const healFeedback = [
          baseCtx.humanFeedback?.trim(),
          '[MISSING_PROTOTYPE_RETRY] CRITICAL: Your previous response omitted `.pipeline/design-prototype.html`. Emit the complete, self-contained `.pipeline/design-prototype.html` (~450–750 lines, <= 45 KB, zero `.innerHTML`, zero external CDN) right now using <<<FILE: .pipeline/design-prototype.html>>>...<<<END_FILE>>>.',
        ]
          .filter(Boolean)
          .join('\n\n');
        const healRes = await host.invokeRunner(project, run, {
          ...creativeCtx,
          humanFeedback: healFeedback,
        });
        creativeFiles.push(...healRes.filesWritten);
      }
      if (fs.existsSync(path.join(ws, '.pipeline/design-brief.json')) && !creativeFiles.includes('.pipeline/design-brief.json')) {
        creativeFiles.push('.pipeline/design-brief.json');
      }
      snapBest(0);
    }

    const polishCtx = {
      ...baseCtx,
      role: 'creative-director' as const,
      ideationCandidate: activeIdeationCandidate,
      tastePromptBlock,
      inspirationAnchorBlock,
      generatedAssetPaths,
    };
    for (let pass = 1; pass <= 2; pass++) {
      host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `${pass === 1 ? '▶ 任务目标：S2 设计原型无头浏览器实测与交互体检\n' : ''}🖥 正在启动${s2FormFactor === 'miniprogram' ? '小程序虚拟真机' : s2FormFactor === 'web' || s2FormFactor === 'desktop' ? '无头浏览器' : '移动端虚拟真机'}渲染设计原型（第 ${pass} 轮）…\n`, ws);
      const critique = await captureAndCritiqueDesignPrototype(ws, project.requirement, { terminalFormFactor: s2FormFactor, designCreativity: activeCreativity });
      if (!critique) break;
      ranUnverified = false;
      snapBest(critique.aestheticScore);
      const detCount = critique.deterministicViolations?.length ?? 0;
      const shouldPolish = critique.needsPolish && Boolean(critique.actionableFeedback) && !signal.aborted && (pass === 1 || detCount > 0);
      const icon = shouldPolish ? '↻' : '✓';
      const critiqueLog = critique.scoringMode === 'vlm'
        ? `${icon} 第 ${pass} 轮视觉评审 ${critique.aestheticScore}/100${shouldPolish ? ' — 发现可打磨视觉细节，正在精准微调…' : ' — 视觉、布局与交互全部达标'}\n`
        : `${icon} 第 ${pass} 轮原型基础体检 ${critique.aestheticScore}/100（布局 / 对比度 / 交互项实测）${shouldPolish ? ' — 发现待修细节，正在自动微调…' : ' — 基础工程项全部通过'}\n`;
      host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', critiqueLog, ws);
      host.recordAudit(run, 'design_prototype_visual_critique', stageId, 'creative-director-vlm', `S2 原型无头渲染与交互实测（第 ${pass} 轮）评分 ${critique.aestheticScore}/100${shouldPolish ? '（触发自动修复打磨）' : '（布局与交互达标）'}：${critique.critiqueSummary}`, { round: pass, aestheticScore: critique.aestheticScore, needsPolish: critique.needsPolish, deterministicViolations: detCount, verifiedInteractions: critique.verifiedInteractions ?? 0 });
      if (!shouldPolish) break;
      const patchHint = '\nIMPORTANT: Output ONLY minimal standalone Aider SEARCH/REPLACE patch blocks on `.pipeline/design-prototype.html` (and `.pipeline/design-tokens.css` only if needed) to fix these specific issues instead of re-emitting the entire HTML file.';
      creativeFiles.push(...(await host.invokeRunner(project, run, { ...polishCtx, visualCritique: `${critique.critiqueSummary}\n${critique.actionableFeedback}${patchHint}` })).filesWritten);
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
        const fc = await captureAndCritiqueDesignPrototype(ws, project.requirement, { terminalFormFactor: s2FormFactor, designCreativity: activeCreativity });
        if (fc && fc.aestheticScore < bestScore && (fc.deterministicViolations?.length ?? 0) > 0) {
          fs.writeFileSync(protoAbs, bestHtml, 'utf8');
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `↺ 打磨轮次出现退化（${fc.aestheticScore} < ${bestScore}），已自动保留先前最佳设计稿\n`, ws);
          host.recordAudit(run, 'design_prototype_rollback', stageId, 'design-system', `最终打磨轮次无头实测退化（${fc.aestheticScore} < ${bestScore}），已自动回滚至最佳已验证版本`, { finalScore: fc.aestheticScore, restoredScore: bestScore });
        } else if (fc) {
          if (fc.aestheticScore > bestScore) bestScore = fc.aestheticScore;
          host.appendLiveLog(run, stageId, 'verifier:s2', 'stdout', `✓ 微调复检完成：设计稿实测评分 ${fc.aestheticScore}/100（布局、对比度与交互已收口）\n`, ws);
        }
      }
    }

    if (
      !signal.aborted &&
      fs.existsSync(protoAbs) &&
      fs.existsSync(tokensAbs) &&
      !inspectPrototypeStaticIntegrity(fs.readFileSync(protoAbs, 'utf8')).hasFatalSyntaxOrTagError
    ) {
      saveS2Checkpoint(ws, {
        runId: run.id,
        feedbackHash,
        creativity: activeCreativity,
        ideationDone: true,
        prototypeVerified: true,
        prototypeScore: bestScore > 0 ? bestScore : undefined,
      });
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

export function checkVacuousTestAssertions(workspacePath: string, testFiles: readonly string[]): string[] {
  const issues: string[] = [];
  for (const rel of testFiles) {
    if (!/\.(?:test|spec)\.(?:m?js|cjs|ts|tsx)$/i.test(rel)) continue;
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) continue;
    let src = '';
    try { src = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const cleaned = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const hasRealAssert = /\b(?:assert\s*[.(]|expect\s*\(|should\.|strictEqual|deepStrictEqual|deepEqual|notEqual|throws|rejects|matches)\b/.test(cleaned);
    if (!hasRealAssert) {
      issues.push(`[VACUOUS_TEST_ERROR] ${rel}: 验收测试缺少有效断言（assert.* / expect(...)），属于空断言水测试`);
      continue;
    }
    const assertCalls = [...cleaned.matchAll(/\b(?:assert\.(?:ok|strictEqual|equal)\s*\(\s*true\s*(?:,\s*[^)]*)?\)|expect\s*\(\s*true\s*\)\s*\.toBe\s*\(\s*true\s*\)|expect\s*\(\s*1\s*\)\s*\.toBe\s*\(\s*1\s*\))/g)];
    const allAssertCount = (cleaned.match(/\b(?:assert\s*\.\s*\w+\s*\(|assert\s*\(|expect\s*\()/g) ?? []).length;
    if (assertCalls.length > 0 && assertCalls.length >= allAssertCount) {
      issues.push(`[VACUOUS_TEST_ERROR] ${rel}: 验收测试全部为永真断言（如 assert.ok(true) / expect(true).toBe(true)），必须改写为绑定需求 AC 的真实失败红灯断言`);
    }
  }
  return issues;
}

function hasNoBusinessImplementationYet(workspacePath: string): boolean {
  const candidates = [
    'src/server.mjs', 'src/server.js', 'src/server.ts', 'src/index.ts', 'src/index.mjs',
    'src/app.ts', 'src/main.ts', 'public/app.js', 'app/main.py', 'main.go',
  ];
  if (candidates.some((rel) => {
    const abs = path.join(workspacePath, rel);
    return fs.existsSync(abs) && fs.statSync(abs).size >= 240;
  })) {
    return false;
  }
  const hasRichDirModules = (dirRel: string, minFiles: number, minTotalBytes: number): boolean => {
    const dirAbs = path.join(workspacePath, dirRel);
    if (!fs.existsSync(dirAbs)) return false;
    let files = 0;
    let bytes = 0;
    const walk = (cur: string) => {
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (ent.name === 'design' || ent.name === 'node_modules') continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && /\.(?:m?js|cjs|tsx?|py|go|rs)$/i.test(ent.name)) {
          files++;
          try { bytes += fs.statSync(full).size; } catch { /* ignore */ }
        }
      }
    };
    walk(dirAbs);
    return files >= minFiles || bytes >= minTotalBytes;
  };
  if (
    hasRichDirModules('backend/src', 5, 14_000) ||
    hasRichDirModules('app/src/presentation', 1, 400) ||
    hasRichDirModules('app/src/screens', 1, 400) ||
    hasRichDirModules('app/src/domain', 1, 400) ||
    hasRichDirModules('pages', 2, 2_500) ||
    hasRichDirModules('cmd', 1, 400) ||
    hasRichDirModules('internal', 1, 400)
  ) {
    return false;
  }
  return true;
}

function hasDownstreamCodingEverStarted(host: OrchestratorHost, run: RunRecord, workspacePath: string): boolean {
  if (fs.existsSync(path.join(workspacePath, '.pipeline/s4-progress.json'))) return true;
  if (host.db.listRepairAttempts(run.id).length > 0) return true;
  return host.db
    .listStageRuns(run.id)
    .some(
      (s) =>
        (s.stageId === 'S4_BUILD_HEAL' || s.stageId === 'S5_STAGE_VERIFY' || s.stageId === 'S6_DEPLOY_VERIFY') &&
        (s.startedAt !== null || s.status !== 'pending')
    );
}

function isDesignSourceNewerThanTarget(workspacePath: string, targetRel: string): boolean {
  const targetAbs = path.join(workspacePath, targetRel);
  if (!fs.existsSync(targetAbs)) return true;
  let targetMtime = 0;
  try {
    targetMtime = fs.statSync(targetAbs).mtimeMs;
  } catch {
    return true;
  }
  let latestSourceMtime = 0;
  for (const rel of ['.pipeline/design-tokens.css', '.pipeline/design-prototype.html']) {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      latestSourceMtime = Math.max(latestSourceMtime, fs.statSync(abs).mtimeMs);
    } catch { /* ignore */ }
  }
  return latestSourceMtime > targetMtime;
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
  const s3FormFactor = resolveFrameworkPlan({ requirement: project.requirement, targetType: profile.targetType, preferences: project.stackPreferences ?? null }).terminalFormFactor;
  const isFreshScaffold = !hasExistingCodebase(ws);
  if (isFreshScaffold) {
    scaffoldFiles.push(...profile.scaffold(ws, { projectName: project.name, slug: project.slug, requirement: project.requirement, stackPreferences: project.stackPreferences ?? null }));
    const scaffoldLabel = profile.id === 'mobile-expo' && s3FormFactor === 'miniprogram' ? '小程序双端' : profile.id;
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🏗 已初始化 ${scaffoldLabel} 工程骨架（${scaffoldFiles.length} 个基础文件）\n`, ws);
    host.recordAudit(run, 'profile_scaffolded', stageId, 'orchestrator', `已初始化 ${scaffoldLabel} 基础契约骨架（${scaffoldFiles.length} 个文件）`, { profileId: profile.id, terminalFormFactor: s3FormFactor, files: scaffoldFiles });
  }

  const ds = loadDesignSpec(ws);
  if ((profile.targetType === 'web' || profile.targetType === 'mobile') && ds?.mode !== 'preserve-existing' && hasDesignPrototype(ws) && (host.runners.get(project.runnerId).info.kind !== 'builtin' || ds?.authoredBy === 'user-edited')) {
    if (s3FormFactor === 'miniprogram') {
      if (isFreshScaffold || isDesignSourceNewerThanTarget(ws, 'styles/design-tokens.wxss')) {
        const promoted = promoteDesignPrototypeToMiniProgram(ws);
        if (promoted.promoted) {
          scaffoldFiles.push(...promoted.filesWritten);
          host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🎨 已将确认后的 S2 设计稿令牌编译至小程序样式层（${promoted.filesWritten.join(', ')}）\n`, ws);
          host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿令牌确定性编译至小程序单源样式层（${promoted.filesWritten.join(', ')}），避免双端撕裂`, { terminalFormFactor: s3FormFactor, files: promoted.filesWritten, refreshed: !isFreshScaffold });
        }
      }
    } else if (s3FormFactor === 'mobile-cross' || s3FormFactor === 'native-ios' || s3FormFactor === 'native-android') {
      const promoted = promoteDesignPrototypeToExpoRn(ws, { overwriteAppEntry: true });
      if (promoted.promoted) {
        scaffoldFiles.push(...promoted.filesWritten);
        host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🎨 已将确认后的 S2 设计稿令牌与 ${promoted.symbolCount} 个 SVG 矢量图标确定性编译至 RN 源码（${promoted.filesWritten.join(', ')}）\n`, ws);
        host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿令牌与 ${promoted.symbolCount} 个矢量图标编译至 \`app/src/design/\`，避免移动端维护两套重复前端`, { terminalFormFactor: s3FormFactor, symbolCount: promoted.symbolCount, files: promoted.filesWritten, refreshed: !isFreshScaffold });
      }
    } else if (isFreshScaffold || (hasNoBusinessImplementationYet(ws) && isDesignSourceNewerThanTarget(ws, 'public/design-tokens.css'))) {
      const promoted = promoteDesignPrototypeToPublic(ws, { terminalFormFactor: s3FormFactor });
      if (promoted.promoted) {
        scaffoldFiles.push(...promoted.filesWritten);
        host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🎨 已将确认后的 S2 设计稿 1:1 注入前端预览骨架（${promoted.filesWritten.join(', ')}）\n`, ws);
        host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿 1:1 注入前端预览骨架（${promoted.filesWritten.join(', ')}），确保预览与设计稿像素级同源`, { terminalFormFactor: s3FormFactor, files: promoted.filesWritten, refreshed: !isFreshScaffold });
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
    errs.push(...checkVacuousTestAssertions(ws, existingForSec));
    if (!loadBrownfieldBaseline(ws)?.isBrownfield) {
      const acCheck = checkAcTraceability(ws, undefined, false);
      if (acCheck.missingAcIds.length > 0) {
        errs.push(
          `[UNCOVERED_ACCEPTANCE_CRITERION] .pipeline/02-spec.md 中仍有 ${acCheck.missingAcIds.length}/${acCheck.specAcIds.length} 项验收标准未在 .pipeline/03-tasks.json 或验收测试/剧本中覆盖：${acCheck.missingAcIds.join(', ')}（请立即补齐到 03-tasks.json 的 acceptanceCriteria 及对应 tests/ 用例中）`
        );
      }
    }
    return errs;
  };

  let preLockErrors = collectPreLockErrors(lockedFiles);
  const maxPreLockRounds = isNonBuiltin && !signal.aborted ? 2 : 0;
  for (let round = 1; round <= maxPreLockRounds && preLockErrors.length > 0; round++) {
    const hasSyntaxOrSecErrors = preLockErrors.some((e) => !e.endsWith('声明的验收测试文件不存在'));
    if (round === 1 && didHealMissing && !hasSyntaxOrSecErrors) break;
    host.recordAudit(run, 'test_prelock_syntax_heal', stageId, 'qa-engineer', `加锁前检测到验收测试/剧本缺失、语法异常或契约缺陷（第 ${round}/${maxPreLockRounds} 轮），自动触发修复并复验：${preLockErrors.join('；')}`, { round, errors: preLockErrors });
    res.filesWritten.push(...(await host.invokeRunner(project, run, { ...baseCtx, humanFeedback: `SURGICAL PRE-LOCK FIX ONLY (round ${round}/${maxPreLockRounds}): Fix ONLY the exact listed error(s) in your generated test/scenario file(s) below using edit_file/write_file. DO NOT edit application source files (src/, backend/, app/) and DO NOT rewrite unrelated passing files:\n${preLockErrors.join('\n')}` })).filesWritten);
    lockedFiles = resolveLockCandidates();
    preLockErrors = collectPreLockErrors(lockedFiles);
  }
  lockedFiles = lockedFiles.filter((rel) => fs.existsSync(path.join(ws, rel)));

  const remainingBlockingPreLockErrors = preLockErrors.filter(
    (e) =>
      /\[(?:ACCEPTANCE_SCENARIO_SCHEMA_ERROR|SELF_CONTRADICTORY_TEST_DEADLOCK|ANON_PROTECTED_ROUTE_TEST_DEADLOCK|PHANTOM_AUTH_ENDPOINT_DEADLOCK|STALE_SCAFFOLD_TEST_LOCK|MONOLITH_FORCING_UI_TEST|L1_SECURITY)\b/.test(e) ||
      /(?:JSON 解析失败|语法校验失败|语法预检失败|未知的 Maestro 指令|缺少必需的 "---"|未闭合引号)/.test(e)
  );
  if (remainingBlockingPreLockErrors.length > 0 && isNonBuiltin) {
    const msg = `S3 验收测试/剧本在 2 轮自动修复后仍存在阻断级契约或语法缺陷，已拒绝带病加锁防止流入 S4/S5 引发非正常熔断：${remainingBlockingPreLockErrors.slice(0, 6).join('；')}`;
    host.appendLiveLog(run, stageId, 'system:pipeline', 'stderr', `⛔ ${msg}\n`, ws);
    host.recordAudit(run, 's3_scenario_contract_blocked', stageId, 'guardrail', msg, { errors: remainingBlockingPreLockErrors });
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

  // S3 TDD Red-Light effectiveness probe: ONLY on fresh greenfield iteration 1 BEFORE S4 has ever started
  const s3Baseline = loadBrownfieldBaseline(ws);
  const s3TestCmd = profile.commands.test;
  const hasJsTests = lockedFiles.some((f) => /\.(?:test|spec)\.(?:m?js|cjs|ts)$/i.test(f));
  if (
    !s3Baseline?.isBrownfield &&
    run.iterationNo === 1 &&
    isNonBuiltin &&
    !signal.aborted &&
    preLockErrors.length === 0 &&
    Boolean(s3TestCmd) &&
    hasJsTests &&
    !hasDownstreamCodingEverStarted(host, run, ws) &&
    hasNoBusinessImplementationYet(ws)
  ) {
    const probe = await host.runProfileCommand(project, run, stageId, 'red-light-probe', s3TestCmd!, signal);
    if (probe.ok) {
      host.appendLiveLog(run, stageId, 'system:pipeline', 'stderr', '⚠ S3 红灯基准检测异常：尚未编写 S4 业务代码但验收测试已全绿，疑似空断言/永真测试，触发 1 轮重写…\n', ws);
      host.recordAudit(run, 's3_tdd_redlight_heal', stageId, 'qa-engineer', 'S3 锁定前红灯探针检测到测试在零业务实现下已全绿，自动触发 1 轮重写为真实契约红灯断言', { testFiles: lockedFiles });
      res.filesWritten.push(...(await host.invokeRunner(project, run, {
        ...baseCtx,
        humanFeedback: 'TDD RED-LIGHT GATE FAILED: Your newly generated acceptance tests PASSED before any S4 production business code exists. Replace vacuous/mocked-out assertions with real failing RED contract assertions tied to `.pipeline/01-prd.md` AC items.',
      })).filesWritten);
      lockedFiles = resolveLockCandidates().filter((rel) => fs.existsSync(path.join(ws, rel)));
      preLockErrors = collectPreLockErrors(lockedFiles);
      const redlightBlocking = preLockErrors.filter(
        (e) =>
          /\[(?:ACCEPTANCE_SCENARIO_SCHEMA_ERROR|SELF_CONTRADICTORY_TEST_DEADLOCK|ANON_PROTECTED_ROUTE_TEST_DEADLOCK|PHANTOM_AUTH_ENDPOINT_DEADLOCK|STALE_SCAFFOLD_TEST_LOCK|MONOLITH_FORCING_UI_TEST|L1_SECURITY)\b/.test(e) ||
          /(?:JSON 解析失败|语法校验失败|语法预检失败|未知的 Maestro 指令|缺少必需的 "---"|未闭合引号)/.test(e)
      );
      if (redlightBlocking.length > 0) {
        const msg = `S3 红灯重写后验收测试存在契约或语法缺陷，已拒绝带病加锁：${redlightBlocking.slice(0, 6).join('；')}`;
        host.appendLiveLog(run, stageId, 'system:pipeline', 'stderr', `⛔ ${msg}\n`, ws);
        host.recordAudit(run, 's3_scenario_contract_blocked', stageId, 'guardrail', msg, { errors: redlightBlocking });
        host.pauseAtGate(run, stageId, 'GATE_LOOP_GUARD', 'S3 验收剧本契约校验未通过（锁定前拦截）', msg);
        return { summary: msg, artifacts: [...scaffoldFiles, ...res.filesWritten], pausedForGate: true };
      }
    }
  }

  const lockRel = '.pipeline/test-lock.json';
  fs.writeFileSync(path.join(ws, lockRel), `${JSON.stringify(computeTestLock(ws, lockedFiles), null, 2)}\n`, 'utf8');
  host.appendLiveLog(run, stageId, 'system:pipeline', 'stdout', `🔒 已锁定 ${lockedFiles.length} 个验收测试与业务剧本文件（SHA-256 防篡改保护已生效）\n`, ws);
  host.recordAudit(run, 'test_lock_created', stageId, 'qa-engineer', `已为 ${lockedFiles.length} 个验收测试文件建立 SHA-256 哈希锁`, { lockedFiles });
  return { summary: res.summary, artifacts: [...scaffoldFiles, ...res.filesWritten, lockRel] };
}

function normalizeS5FailureAnchor(raw: string): string {
  return raw
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<TS>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<PORT>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|ops\/ms)\b/gi, '<DUR>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Computes canonical S5 failure fingerprint; includes salient check/finding anchors so partial progress never misfires stop_duplicate_error. */
export function computeS5FailureFingerprint(
  v: RuntimeVerificationReport,
  sc: QualityScorecard,
  cr: CodeReviewReport,
  preGate?: { layer: GateLayer; output: string } | null
): { keyCount: number; detFailedCount: number; fp: string } {
  const qualityIssuesForFp = !sc.passed
    ? (sc.blockers.length > 0 ? sc.blockers : sc.warnings)
    : [];
  const detKeys = [
    ...(preGate ? [`pre:${preGate.layer}:${normalizeS5FailureAnchor(extractSalientErrorExcerpt(preGate.output, 160))}`] : []),
    ...v.checks.filter((c) => !c.passed).map((c) => `chk:${c.id}:${normalizeS5FailureAnchor(c.detail ?? '')}`),
    ...v.scenarioResults.filter((s) => !s.passed).map((s) => `scn:${s.id}@${s.forensics?.failedStepIndex ?? 0}`),
    ...qualityIssuesForFp.map((b) => `q:${b.rule}@${b.file}`),
  ];
  const reviewKeys = cr.findings
    .filter(isBlockingReviewFinding)
    .map((f) => `cr:${f.category}@${f.file}:${normalizeS5FailureAnchor(f.title ?? '')}`);
  const keys = [...detKeys, ...reviewKeys].sort();
  if ((!v.passed || !sc.passed || !cr.approved) && keys.length === 0) {
    keys.push(`gate:${!v.passed ? 'verify' : ''}:${!sc.passed ? `qual-${sc.overallScore}` : ''}:${!cr.approved ? 'review' : ''}`);
  }
  return {
    keyCount: keys.length,
    detFailedCount: detKeys.length,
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

  if (profile.targetType === 'mobile' && hasDesignPrototype(ws)) {
    const tokensRel = 'app/src/design/tokens.ts';
    const tokensAbs = path.join(ws, tokensRel);
    const lockAbs = path.join(ws, '.pipeline/test-lock.json');
    try {
      let synced = false;
      if (fs.existsSync(tokensAbs)) {
        const prevTokens = fs.readFileSync(tokensAbs, 'utf8');
        if (prevTokens.startsWith('/** Auto-generated deterministically')) {
          promoteDesignPrototypeToExpoRn(ws);
          const nextTokens = fs.readFileSync(tokensAbs, 'utf8');
          if (nextTokens !== prevTokens) synced = true;
        }
      }
      const ds = extractPrototypeDesignSystem(ws);
      if (ds && ds.colors.bg.toLowerCase() !== '#07130f' && fs.existsSync(lockAbs)) {
        const preLock = host.loadTestLock(ws);
        const lockKeys = Object.keys(preLock.files);
        let testUpdated = false;
        for (const rel of lockKeys) {
          if (!/\.(?:m?js|cjs|tsx?)$/i.test(rel)) continue;
          const testAbs = path.join(ws, rel);
          if (!fs.existsSync(testAbs)) continue;
          const prevTest = fs.readFileSync(testAbs, 'utf8');
          if (!/#07130f/i.test(prevTest) || !/#91e7c2/i.test(prevTest)) continue;
          const nextTest = prevTest
            .replace(/#07130f\b/gi, ds.colors.bg)
            .replace(/#91e7c2\b/gi, ds.colors.primary)
            .replace(/#d9ba7c\b/gi, ds.colors.accent)
            .replace(/#162b22\b/gi, ds.colors.surfacePressed);
          if (nextTest !== prevTest) {
            fs.writeFileSync(testAbs, nextTest, 'utf8');
            testUpdated = true;
          }
        }
        if (testUpdated) {
          const refreshedLock = computeTestLock(ws, lockKeys);
          fs.writeFileSync(lockAbs, `${JSON.stringify(refreshedLock, null, 2)}\n`, 'utf8');
          synced = true;
        }
      }
      if (synced) {
        await commitAllAsync(ws, 'chore(s5): sync deterministic mobile design tokens with approved S2 prototype');
        host.invalidateWorkspaceView(ws);
      }
    } catch { /* non-fatal */ }
  }

  const allGates = host.db.listGates(run.id);
  const approvedLg = allGates.some((g) => g.gateKey === 'GATE_LOOP_GUARD' && (g.status === 'approved' || g.status === 'changes_requested'));
  const overrides = allGates.filter((g) => (g.gateKey === 'GATE_CIRCUIT_BREAKER' || g.gateKey === 'GATE_LOOP_GUARD') && (g.status === 'approved' || g.status === 'changes_requested')).length;
  const { maxFilesPerRepair: maxFiles, maxLinesPerRepair: maxLines } = computeAdaptiveBlastRadiusLimits(ws, { approvedOverride: approvedLg });
  const guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), { maxFilesPerRepair: maxFiles, maxLinesPerRepair: maxLines });
  const persisted = host.db.listRepairAttempts(run.id).filter((r) => r.sliceId === 'S5_VERIFY');
  guard.hydrateFromPersistedAttempts(persisted, { clearTerminalBlockForHumanOverride: overrides > 0 });
  const lockManifest = fs.existsSync(path.join(ws, '.pipeline/test-lock.json')) ? host.loadTestLock(ws) : null;
  const lockedTestFiles = lockManifest ? Object.keys(lockManifest.files) : [];
  const isNonBuiltin = host.runners.get(project.runnerId).info.kind !== 'builtin';
  let s5QaArbitrationRounds = 0, s5EmptyPatchRetries = 0, s5EmptyPatchNudge = false;

  const verifyRel = '.pipeline/verification-report.json', qualRel = '.pipeline/quality-report.json', revRel = '.pipeline/code-review.json';
  const S5_EVAL_CACHE_VERSION = 3;
  const s5EvalCacheAbs = path.join(ws, '.pipeline/s5-eval-cache.json');
  const clearS5EvalCache = () => {
    try { if (fs.existsSync(s5EvalCacheAbs)) fs.unlinkSync(s5EvalCacheAbs); } catch { /* non-fatal */ }
  };
  const lastResolvedS5Gate = [...allGates].reverse().find((g) => g.stageId === stageId && g.status !== 'pending');
  const allowBudgetEvalCache = lastResolvedS5Gate?.gateKey === 'GATE_BUDGET_EXCEEDED';
  let pendingHumanFeedback = humanFeedback;
  let preGate: { layer: GateLayer; output: string } | null = null, prevPreGate: { layer: GateLayer; output: string } | null = null;
  let lastVerifiedPreGateHash: string | null = null;
  let verification: RuntimeVerificationReport | null = null, scorecard: QualityScorecard | null = null, codeReview: CodeReviewReport | null = null;
  let prevVerification: RuntimeVerificationReport | null = null, prevScorecard: QualityScorecard | null = null, prevCodeReview: CodeReviewReport | null = null;
  let seeded = false, reusePreRevert = false, prevMutationPassed = false, prevReviewApproved = false;
  let pendingS5CommitMsg: string | null = null;
  const visitedS5States = new Set<string>([computeWorkspaceStateHash(ws)]);
  const seenS5Fingerprints = new Set<string>();
  let prevDetFailedCount: number | null = null;
  let prevPillarsPassed: number | null = null;
  let s5RegressionReverts = 0, s5BlastRadiusReverts = 0, s5RegressionNote = '';
  const getMaxS5Repairs = (curRun: RunRecord) => Math.min(5, Math.max(0, curRun.maxRepairAttempts)) + overrides * 2;
  const buildCanonicalS5Fp = (v: RuntimeVerificationReport, sc: QualityScorecard, cr: CodeReviewReport, pg?: { layer: GateLayer; output: string } | null) =>
    computeS5FailureFingerprint(v, sc, cr, pg);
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
    const curStateHash = computeWorkspaceStateHash(ws);
    let restoredFromBudgetResumeCache = false;
    if (!reusePreRevert && s5Attempt === 0 && fs.existsSync(s5EvalCacheAbs)) {
      if (!allowBudgetEvalCache) {
        clearS5EvalCache();
      } else {
        try {
          const cached = JSON.parse(fs.readFileSync(s5EvalCacheAbs, 'utf8')) as {
            cacheVersion?: number;
            runId?: string;
            stateHash?: string;
            preGate?: { layer: GateLayer; output: string } | null;
            verification?: RuntimeVerificationReport;
            scorecard?: QualityScorecard;
            codeReview?: CodeReviewReport;
          };
          if (
            cached.cacheVersion === S5_EVAL_CACHE_VERSION &&
            cached.runId === curRun.id &&
            cached.stateHash === curStateHash &&
            cached.verification &&
            cached.scorecard &&
            cached.codeReview
          ) {
            const livePreGate = cached.preGate ?? await runVerificationGates(host, curProject, curRun, profile, signal, { stageId });
            if (cached.preGate == null && livePreGate !== null) {
              clearS5EvalCache();
            } else {
              preGate = livePreGate;
              if (preGate === null) lastVerifiedPreGateHash = curStateHash;
              verification = cached.verification;
              scorecard = cached.scorecard;
              codeReview = cached.codeReview;
              prevMutationPassed = Boolean(verification.mutationTest?.passed);
              prevReviewApproved = Boolean(codeReview.approved);
              restoredFromBudgetResumeCache = true;
              logS5(curRun, 'ⓘ 检测到工作区源码快照未变更且基线门禁一致，已复用预算放行前的 S5 验收结论衔接自愈修复');
            }
          } else {
            clearS5EvalCache();
          }
        } catch {
          clearS5EvalCache();
        }
      }
    }
    const reusedPreGateOnly = reusePreRevert && preGate !== null;
    const reusedSnapshot = ((reusePreRevert && Boolean(verification && scorecard && codeReview)) || restoredFromBudgetResumeCache) && Boolean(verification && scorecard && codeReview);
    if (!reusedPreGateOnly && ((!reusePreRevert && !restoredFromBudgetResumeCache) || !verification || !scorecard || !codeReview)) {
      logS5(curRun, `▶ 任务目标：S5 全维度验收（安全第一 → 性能韧性 → 体验契约）${s5Attempt > 0 ? ` · 第 ${s5Attempt} 轮复验` : ''}`);
      if (lastVerifiedPreGateHash === curStateHash) {
        preGate = null;
      } else {
        preGate = await runVerificationGates(host, curProject, curRun, profile, signal, { stageId });
        if (preGate === null) lastVerifiedPreGateHash = curStateHash;
      }
      if (preGate) {
        if (
          preGate.layer === 'L3_E2E' &&
          isNonBuiltin &&
          lockManifest &&
          lockedTestFiles.includes('tests/mobile-contract-e2e.mjs') &&
          s5QaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS &&
          !signal.aborted
        ) {
          const staleE2e = inspectSelfContradictoryTestDeadlocks(ws, ['tests/mobile-contract-e2e.mjs']);
          if (staleE2e.length > 0) {
            s5QaArbitrationRounds++;
            const arb = await tryIndependentQaTestArbitration({
              host,
              project: curProject,
              run: curRun,
              profile,
              stageId,
              lockedTestFiles,
              lockManifest,
              conflictSummary: staleE2e[0]!,
              errorOutput: preGate.output,
              round: s5QaArbitrationRounds,
              signal,
            });
            if (arb.resolved) {
              Object.assign(lockManifest, host.loadTestLock(ws));
              clearS5EvalCache();
              s5Attempt--;
              continue;
            }
          }
        }
        logS5(curRun, `✕ [基线门禁 ${preGate.layer}] 锁定测试或静态门禁存在待修项，优先执行基线自愈收敛后再启动四维验收：${trimGateExcerpt(extractSalientErrorExcerpt(preGate.output, 220), 200)}`, 'stderr');
        verification = null;
        scorecard = null;
        codeReview = null;
      } else {
        const liveBf = host.resolveBrownfieldContext(curProject, profile);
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
        try {
          fs.writeFileSync(
            s5EvalCacheAbs,
            `${JSON.stringify({ cacheVersion: S5_EVAL_CACHE_VERSION, runId: curRun.id, stateHash: curStateHash, preGate, verification, scorecard, codeReview })}\n`,
            'utf8'
          );
        } catch { /* non-fatal */ }
        host.recordAudit(curRun, codeReview.approved ? 'code_review_passed' : 'code_review_blocked', stageId, 'code-reviewer', codeReview.summary, { approved: codeReview.approved, findings: codeReview.findings.length, critical: codeReview.findings.filter((f) => f.severity === 'critical').length, s5Attempt });
      }
    }
    reusePreRevert = false;
    if (preGate === null && verification?.passed && scorecard?.passed && codeReview?.approved) {
      clearS5EvalCache();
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
    if (preGate) {
      failureParts.push(`锁定验收测试与静态校验门禁 (${preGate.layer}) 未通过：\n${extractSalientErrorExcerpt(preGate.output, 1600)}`);
    }
    if (codeReview && !codeReview.approved) failureParts.push(`独立对抗式代码审查拦截高危问题：${codeReview.findings.filter(isBlockingReviewFinding).map((f) => `[${f.category}] ${f.file}: ${f.title} — ${f.detail}`).join('; ') || codeReview.summary}`);
    if (verification && !verification.passed) {
      failureParts.push(`四维运行时验证门禁未通过：${verification.checks.filter((c) => !c.passed).map((c) => `[${c.id}] ${c.detail}`).join('; ')}`);
      for (const sc of verification.scenarioResults.filter((s) => !s.passed && s.forensics)) {
        const f = sc.forensics!;
        failureParts.push(`剧本[${sc.id}]失败现场：Step #${f.failedStepIndex}, URL=${f.currentUrl ?? 'unknown'}, pageExceptions=${f.pageExceptions.join(' | ') || 'none'}, consoleErrors=${f.consoleErrors.join(' | ') || 'none'}, failedAPI=${f.failedNetworkRequests.map((r) => `${r.method} ${r.url} -> ${r.status}`).join(', ') || 'none'}`);
      }
    }
    if (scorecard && !scorecard.passed) failureParts.push(formatQualityGateFailure(scorecard));
    const combinedError = failureParts.join('\n');
    if (signal.aborted) throw new Error('RUN_CANCELLED');

    const latestProject = host.db.getProject(project.id) ?? curProject;
    const latestRun = host.db.getRun(run.id) ?? curRun;
    const liveMaxRepairs = getMaxS5Repairs(latestRun);
    const { keyCount: curFailedCount, detFailedCount: curDetFailedCount, fp: canonicalFp } =
      verification && scorecard && codeReview
        ? buildCanonicalS5Fp(verification, scorecard, codeReview, preGate)
        : { keyCount: 1, detFailedCount: 1, fp: normalizeErrorFingerprint(preGate?.layer ?? 'L2_TEST', preGate?.output ?? combinedError) };
    const curPillarsPassed =
      verification && scorecard && codeReview
        ? Number(preGate === null) + Number(verification.passed) + Number(scorecard.passed) + Number(codeReview.approved)
        : 0;

    // Anti-Loop Guard 1 & 2 apply only on fresh post-commit S5 4-pillar verification runs
    if (!reusedSnapshot && verification && scorecard && codeReview) {
      if (seenS5Fingerprints.has(canonicalFp)) {
        if (pendingS5CommitMsg) {
          await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
          pendingS5CommitMsg = null;
          host.invalidateWorkspaceView(ws);
        }
        const hasLockedTestCoupledFailure = verification.checks.some(
          (c) => !c.passed && (c.id.startsWith('SCENARIO_') || c.id === 'VDEV_MAESTRO_TOUCH_FLOW')
        );
        if (
          hasLockedTestCoupledFailure &&
          isNonBuiltin &&
          lockManifest &&
          lockedTestFiles.length > 0 &&
          s5QaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS &&
          !signal.aborted
        ) {
          s5QaArbitrationRounds++;
          const arb = await tryIndependentQaTestArbitration({
            host,
            project: latestProject,
            run: latestRun,
            profile,
            stageId: 'S5_STAGE_VERIFY',
            lockedTestFiles,
            lockManifest,
            conflictSummary: 'S5 连续修复后仍重复出现相同的锁定验收剧本或 Maestro 用例失败，请独立核查锁定测试中的 selector / testID / 断言是否与规格存在笔误或冲突',
            errorOutput: combinedError,
            round: s5QaArbitrationRounds,
            signal,
          });
          if (arb.resolved) {
            seenS5Fingerprints.clear();
            prevDetFailedCount = null;
            prevPillarsPassed = null;
            prevPreGate = null;
            prevVerification = null;
            prevScorecard = null;
            prevCodeReview = null;
            seeded = false;
            reusePreRevert = false;
            s5Attempt--;
            continue;
          }
        }
        return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈未收敛已自动熔断 (stop_duplicate_error)', `连续修复后仍出现完全相同的失败集合 (fp=${canonicalFp} · ${curFailedCount} 项未通过)，立即停止循环并转人工拍板：${trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 320), 260)}`);
      }
      if (
        prevDetFailedCount !== null &&
        curDetFailedCount >= prevDetFailedCount + 2 &&
        (prevPillarsPassed === null || curPillarsPassed <= prevPillarsPassed)
      ) {
        await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
        pendingS5CommitMsg = null;
        host.invalidateWorkspaceView(ws);
        s5RegressionReverts++;
        if (
          s5RegressionReverts <= 1 &&
          s5Attempt < liveMaxRepairs &&
          prevVerification &&
          prevScorecard &&
          prevCodeReview &&
          !signal.aborted
        ) {
          const msg = `S5 本轮修复导致确定性失败项从 ${prevDetFailedCount} 增至 ${curDetFailedCount}，已自动回滚并切换策略重试（第 ${s5RegressionReverts}/1 次容错）`;
          logS5(latestRun, `↺ ${msg}`, 'stderr');
          host.recordAudit(latestRun, 's5_regression_reverted_retry', stageId, 'anti-loop-guard', msg, { prevFailedCount: prevDetFailedCount, curFailedCount: curDetFailedCount, attempt: s5Attempt, revertCount: s5RegressionReverts });
          s5RegressionNote = `IMPORTANT: Your previous repair attempt was reverted because deterministic failures regressed from ${prevDetFailedCount} to ${curDetFailedCount} (${trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 260), 220)}). Take a strictly smaller, orthogonal root-cause fix.`;
          preGate = prevPreGate;
          verification = prevVerification;
          scorecard = prevScorecard;
          codeReview = prevCodeReview;
          reusePreRevert = true;
          s5Attempt--;
          continue;
        }
        return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈引发失败项激增已回滚熔断', `修复后确定性失败项从 ${prevDetFailedCount} 项恶化至 ${curDetFailedCount} 项，已自动回滚并熔断停止无休止修补。`);
      }
      if (pendingS5CommitMsg) {
        await host.flushRunLogWrites(latestRun.id);
        await commitAllAsync(ws, pendingS5CommitMsg);
        pendingS5CommitMsg = null;
        host.invalidateWorkspaceView(ws);
      }
      seenS5Fingerprints.add(canonicalFp);
      prevDetFailedCount = curDetFailedCount;
      prevPillarsPassed = curPillarsPassed;
      prevPreGate = preGate;
      prevVerification = verification;
      prevScorecard = scorecard;
      prevCodeReview = codeReview;
    }

    // Anti-Loop Guard 2b & 2c: Locked-test-only mutation or scenario DSL defects (only applicable when 4-pillar verification ran)
    if (verification && scorecard && codeReview) {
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
    }

    // Anti-Loop Guard 2d: Pre-repair deterministic locked-test deadlock check (avoids 10+ min futile repair turns on self-contradictory locked tests)
    if (isNonBuiltin && lockManifest && lockedTestFiles.length > 0 && s5QaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS && !signal.aborted) {
      const preRepairConflicts = [
        ...inspectReadonlyKitTestDeadlocks(ws, lockedTestFiles),
        ...inspectSelfContradictoryTestDeadlocks(ws, lockedTestFiles),
        ...inspectPreLockTestContracts(ws, lockedTestFiles),
      ];
      if (preRepairConflicts.length > 0) {
        s5QaArbitrationRounds++;
        logS5(latestRun, `⚖ 检测到锁定验收测试/剧本存在契约或脚手架冲突（${preRepairConflicts.length} 项），优先启动独立 QA 仲裁修订测试锁（第 ${s5QaArbitrationRounds}/${MAX_QA_ARBITRATION_ROUNDS} 轮）…`);
        const arb = await tryIndependentQaTestArbitration({
          host,
          project: latestProject,
          run: latestRun,
          profile,
          stageId: 'S5_STAGE_VERIFY',
          lockedTestFiles,
          lockManifest,
          conflictSummary: preRepairConflicts.slice(0, 6).join('；'),
          errorOutput: `${preRepairConflicts.join('\n')}\n\n${combinedError}`,
          round: s5QaArbitrationRounds,
          signal,
        });
        if (arb.resolved) {
          clearS5EvalCache();
          lastVerifiedPreGateHash = null;
          reusePreRevert = false;
          seeded = false;
          prevPreGate = null;
          visitedS5States.clear();
          seenS5Fingerprints.clear();
          s5Attempt--;
          continue;
        }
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
    const activeBaseLayer: GateLayer = preGate?.layer ?? 'L3_E2E';
    const seedErrorSource = preGate ? preGate.output : combinedError;
    const failureFp = !seeded ? guard.recordInitialFailure(activeBaseLayer, seedErrorSource) : normalizeErrorFingerprint(activeBaseLayer, seedErrorSource);
    seeded = true;
    const strategy = selectRepairStrategy(((attemptNo - 1) % 3) + 1);
    const baseInstruction = s5EmptyPatchNudge
      ? `${strategy.instruction}\n\nIMPORTANT: Your previous turn produced ZERO file edits (empty patch). You MUST call your file-editing tool right now to apply a concrete root-cause fix on disk.`
      : strategy.instruction;
    const effectiveInstruction = s5RegressionNote ? `${baseInstruction}\n\n${s5RegressionNote}` : baseInstruction;
    s5EmptyPatchNudge = false;
    s5RegressionNote = '';
    logS5(latestRun, `↻ 触发 S5 自愈修复 #${localRound}/${liveMaxRepairs}（${strategy.strategy} · 失败集合 fp=${canonicalFp}）`);
    host.recordAudit(latestRun, 's5_repair_triggered', stageId, 'repair-engineer', `S5 真实验收未通过，自动回流 S4 启动第 ${localRound}/${liveMaxRepairs} 轮现场自愈（累计 #${attemptNo} · fp=${canonicalFp} · ${strategy.strategy}）`, { repairRound: localRound, attemptNo, errorFingerprint: canonicalFp, error: combinedError.slice(0, 600) });

    const allowSplit = /GOD_FILE_MONOLITH|MOBILE_SCAFFOLD_UNIMPLEMENTED|NO_PLACEHOLDER_SCREEN|PlaceholderScreen|records scaffold|Core [^\n]{0,60}journeys are missing|核心[^\n]{0,40}未落地|脚手架/i.test(combinedError);
    const effMaxFiles = allowSplit ? Math.max(maxFiles, 18) : maxFiles, effMaxLines = allowSplit ? Math.max(maxLines, 2200) : maxLines;
    const turnFeedback = pendingHumanFeedback;
    pendingHumanFeedback = null;
    const repairRes = await host.invokeRunner(latestProject, latestRun, {
      role: 'repair-engineer', stageId, projectName: latestProject.name, slug: latestProject.slug, requirement: latestProject.requirement, profile, workspacePath: ws, humanFeedback: turnFeedback, signal,
      repairContext: { attemptNo, roundLabel: `S5 第 ${localRound}/${liveMaxRepairs} 轮`, gateLayer: activeBaseLayer, errorFingerprint: failureFp, errorOutput: combinedError, lockedTestFiles, strategyInstruction: effectiveInstruction, previousAttemptsDigest: guard.formatEpisodicMemory(), maxFilesBudget: effMaxFiles, maxLinesBudget: effMaxLines },
    });
    await host.flushRunLogWrites(run.id);
    const postLock = lockManifest ? verifyTestLock(ws, lockManifest) : { valid: true, tamperedFiles: [] as string[] };
    if (!postLock.valid) {
      await restoreFilesFromHeadAsync(ws, postLock.tamperedFiles.length > 0 ? postLock.tamperedFiles : lockedTestFiles);
      logS5(latestRun, `ⓘ 已自动拦截并无损还原对锁定验收文件的修改：${postLock.tamperedFiles.join(', ')}`);
    }
    const diff = redactSecrets(await getWorkingDiffAsync(ws));
    const postStateHash = computeWorkspaceStateHash(ws);
    const hasBusinessDiff = Boolean(diff && diff !== '(no working diff captured)');
    const lockedTamperConflict = !postLock.valid && !hasBusinessDiff
      ? `修复尝试修改锁定测试文件 (${postLock.tamperedFiles.join(', ')})，疑似锁定测试断言与规格契约冲突`
      : '';

    // Pre-reverify fast anti-loop checks (zero wasted S5 re-runs!)
    if (!hasBusinessDiff) {
      const staticDeadlocks = lockedTestFiles.length > 0 ? inspectSelfContradictoryTestDeadlocks(ws, lockedTestFiles) : [];
      const conflictMsg = repairRes.lockedConstraintReason
        || (repairRes.skippedReadonlyFiles?.length ? `只读内置文件冲突: ${repairRes.skippedReadonlyFiles.join(', ')}` : '')
        || staticDeadlocks[0]
        || lockedTamperConflict
        || '';
      if (conflictMsg && lockManifest && lockedTestFiles.length > 0 && s5QaArbitrationRounds < MAX_QA_ARBITRATION_ROUNDS && !signal.aborted) {
        s5QaArbitrationRounds++;
        const arb = await tryIndependentQaTestArbitration({
          host, project: latestProject, run: latestRun, profile, stageId: 'S5_STAGE_VERIFY',
          lockedTestFiles, lockManifest, conflictSummary: conflictMsg, errorOutput: combinedError,
          round: s5QaArbitrationRounds, signal,
        });
        if (arb.resolved) {
          clearS5EvalCache();
          lastVerifiedPreGateHash = null;
          reusePreRevert = false;
          seeded = false;
          prevPreGate = null;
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

      const rec: RepairAttemptRecord = { id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: 'L3_E2E', testLockValid: postLock.valid, errorFingerprint: canonicalFp, loopVerdict: 'stop_no_op', errorSummary: redactSecrets(extractSalientErrorExcerpt(combinedError, 1200)), rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: '(no working diff captured)', passed: false, createdAt: new Date().toISOString() };
      host.db.insertRepairAttempt(rec); host.emitStream('repair_recorded', project.id, run.id, { repair: rec });
      if (repairRes.lockedConstraintReason || lockedTamperConflict) {
        const reasonText = repairRes.lockedConstraintReason ?? lockedTamperConflict;
        return pauseS5Circuit(
          latestRun,
          'GATE_LOOP_GUARD',
          '锁定测试冲突拦截（需回退 S3 修正）',
          `修复工程师检测到锁定测试约束冲突（S5 无权修改锁定测试）：${trimGateExcerpt(redactSecrets(reasonText), 260)}。请点击「+ 回退 S3 修正锁定测试」并打回重跑。`
        );
      }
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈空补丁熔断 (stop_no_op)', '修复引擎未产生任何有效源码改动，立即停止空转并转人工介入。');
    }
    if (visitedS5States.has(postStateHash)) {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
      const rec: RepairAttemptRecord = { id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: 'L3_E2E', testLockValid: true, errorFingerprint: canonicalFp, loopVerdict: 'stop_oscillation', errorSummary: redactSecrets(extractSalientErrorExcerpt(combinedError, 1200)), rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: diff.slice(0, 4000), passed: false, createdAt: new Date().toISOString() };
      host.db.insertRepairAttempt(rec); host.emitStream('repair_recorded', project.id, run.id, { repair: rec });
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈状态振荡熔断 (stop_oscillation)', `代码状态哈希 ${postStateHash} 与历史快照完全重复，已拦截 A↔B 往复修改。`);
    }
    const blast = measureDiffBlastRadius(diff);
    const bandAidSmells = detectBandAidPatchSmells(diff);
    if (bandAidSmells.length) {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
      logS5(latestRun, `⚠ 已拦截创可贴补丁并回滚：${bandAidSmells.join('；')}`, 'stderr');
      if (localRound >= liveMaxRepairs) return pauseS5Circuit(latestRun, 'GATE_CIRCUIT_BREAKER', 'S5 验收自愈达上限（创可贴补丁已拦截）', bandAidSmells.join('；'));
      reusePreRevert = true;
      continue;
    }

    const reg = await runVerificationGates(host, latestProject, latestRun, profile, signal, { stageId });
    let s5AutoAcceptedBlast = false;
    if (isBlastRadiusExceeded(blast, { maxFiles: effMaxFiles, maxLines: effMaxLines, allowModularRefactorSplit: allowSplit })) {
      const existingUnits = blast.modifiedExistingUnits ?? blast.modifiedExistingFiles ?? blast.filesChanged;
      if (reg === null && existingUnits <= Math.max(effMaxFiles * 2, 24) && blast.linesChanged <= Math.max(effMaxLines * 3, 2400)) {
        s5AutoAcceptedBlast = true;
        const msg = `本轮 S5 修复改动较大（${formatBlastRadiusSummary(blast)}），但已干净通过全部门禁且无创可贴异味，已自动放行进入复验`;
        logS5(latestRun, `ⓘ ${msg}`);
        host.recordAudit(latestRun, 's5_blast_radius_auto_accepted', stageId, 'orchestrator', msg, { attemptNo, repairRound: localRound, blast });
      } else {
        await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws);
        if (isNonBuiltin && s5BlastRadiusReverts < 1 && localRound < liveMaxRepairs && !signal.aborted) {
          s5BlastRadiusReverts++;
          const retryMsg = `S5 本轮修复改动超过单轮安全半径（${formatBlastRadiusSummary(blast)}，上限 ${effMaxFiles} 文件 / ${effMaxLines} 行），已自动回滚并切换小粒度精准补丁重试 (${s5BlastRadiusReverts}/1)`;
          logS5(latestRun, `↺ ${retryMsg}`, 'stderr');
          host.recordAudit(latestRun, 's5_blast_radius_reverted_retry', stageId, 'anti-loop-guard', retryMsg, { attemptNo, repairRound: localRound, blast });
          s5RegressionNote = `CRITICAL BLAST-RADIUS REVERT: Your previous patch was rolled back because it changed ${formatBlastRadiusSummary(blast)} (limit ${effMaxFiles} files / ${effMaxLines} lines)${reg ? ` and broke ${reg.layer}` : ''}. Apply ONLY small surgical edit_file / SEARCH-REPLACE hunks (<= 120 changed lines total) instead of full-file rewrites, and NEVER import uninstalled third-party npm packages not in package.json (use Node 22 built-in "node:sqlite" DatabaseSync, NEVER "better-sqlite3").`;
          reusePreRevert = true;
          continue;
        }
        return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', 'S5 验收自愈爆炸半径熔断 (stop_blast_radius)', `单轮改动过大（${formatBlastRadiusSummary(blast)}，上限 ${effMaxFiles} 文件 / ${effMaxLines} 行），已回滚防止越修越烂。`);
      }
    }
    visitedS5States.add(postStateHash);

    const ev = guard.evaluateAttempt({ attemptNo, previousLayer: activeBaseLayer, previousError: preGate?.output ?? null, nextLayer: reg?.layer ?? null, nextError: reg?.output ?? null, rootCause: repairRes.rootCause ?? repairRes.summary, gitDiff: diff, postStateHash, allowModularRefactorSplit: allowSplit });
    const isTerminalRevertStop = ev.verdict === 'stop_stagnation' && ev.reason.includes('自动回滚');
    const errSum = (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid' || isTerminalRevertStop)
      ? `[REVERTED ${ev.verdict} -> ${reg?.layer ?? activeBaseLayer}] ${extractSalientErrorExcerpt(reg?.output || ev.reason, 900)}` : combinedError;
    const rec: RepairAttemptRecord = {
      id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: activeBaseLayer, testLockValid: true,
      errorFingerprint: canonicalFp, loopVerdict: s5AutoAcceptedBlast && ev.verdict === 'stop_blast_radius' ? 'continue' : ev.verdict, errorSummary: redactSecrets(extractSalientErrorExcerpt(errSum, 1200)),
      rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: diff.slice(0, 4000) || '(no working diff captured)',
      passed: reg === null && (ev.verdict === 'continue' || (s5AutoAcceptedBlast && ev.verdict === 'stop_blast_radius')), createdAt: new Date().toISOString(),
    };
    host.db.insertRepairAttempt(rec);
    host.emitStream('repair_recorded', project.id, run.id, { repair: rec });

    if (TERMINAL_STOP_VERDICTS.has(ev.verdict) && !(ev.verdict === 'stop_blast_radius' && s5AutoAcceptedBlast)) {
      if (ev.verdict === 'stop_blast_radius' || isTerminalRevertStop) {
        await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
        host.invalidateWorkspaceView(ws);
      }
      const activeFailLayer = reg?.layer ?? activeBaseLayer;
      const salient = trimGateExcerpt(redactSecrets(extractSalientErrorExcerpt(reg?.output || combinedError, 320)), 260);
      const reason = ev.verdict === 'stop_no_op' && repairRes.skippedReadonlyFiles?.length
        ? `检测到只读文件死锁：修复 Agent 试图修改只读内置引擎文件（${repairRes.skippedReadonlyFiles.join(', ')}）被安全护栏拦截为空改动。`
        : salient
          ? `${ev.reason}（当前失败门禁 ${activeFailLayer}：${salient}）`
          : ev.reason;
      return pauseS5Circuit(latestRun, 'GATE_LOOP_GUARD', `S5 回流防死循环熔断 (${ev.verdict})`, reason);
    }
    if (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid') {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
      host.invalidateWorkspaceView(ws);
      logS5(latestRun, `⚠ S5 修复破坏已有门禁，已自动回滚：${ev.reason}`, 'stderr');
      host.recordAudit(latestRun, ev.verdict === 'revert_band_aid' ? 'band_aid_reverted' : 'regression_reverted', stageId, 'anti-loop-guard', `S5 回流修复被质量守卫回滚（第 ${localRound}/${liveMaxRepairs} 轮）：${ev.reason}`, { attemptNo, repairRound: localRound, verdict: ev.verdict });
      if (localRound >= liveMaxRepairs) {
        const regDetail = trimGateExcerpt(extractSalientErrorExcerpt(reg?.output || ev.reason, 220), 200);
        const s5Detail = trimGateExcerpt(extractSalientErrorExcerpt(combinedError, 220), 200);
        const cleanEvReason = ev.reason.replace(/并注入教训后再试。?$/, '且已达 S5 自愈轮次上限，停止自动重试。');
        const fullReason = `修复被防退化守卫拦截并回滚：${cleanEvReason}${regDetail ? `（触发回滚原因：${regDetail}）` : ''}${s5Detail ? `；当前待解 S5 验收项：${s5Detail}` : ''}`;
        return pauseS5Circuit(latestRun, 'GATE_CIRCUIT_BREAKER', `S5 验收自愈达上限熔断 (${liveMaxRepairs} 轮)`, fullReason);
      }
      reusePreRevert = true;
      continue;
    }
    clearS5EvalCache();
    if (preGate !== null) {
      await host.flushRunLogWrites(latestRun.id);
      await commitAllAsync(ws, `fix(s5-pregate): verified baseline heal round ${attemptNo} for ${canonicalFp}`);
      host.invalidateWorkspaceView(ws);
      const healedHash = computeWorkspaceStateHash(ws);
      visitedS5States.add(healedHash);
      if (reg === null) {
        lastVerifiedPreGateHash = healedHash;
        preGate = null;
        seeded = false;
      }
      continue;
    }
    if (reg === null) lastVerifiedPreGateHash = postStateHash;
    pendingS5CommitMsg = `fix(s5-verify): verified repair round ${attemptNo} for ${canonicalFp}`;
  }

  const res = await host.invokeRunner(project, run, { role: 'release-verifier', stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, humanFeedback, signal });
  return { summary: `${res.summary} (质量 ${scorecard?.overallScore ?? 0}/100 · 审查 ${codeReview?.approved ? '通过' : '拦截'} · 四维验证 ${verification?.overallScore ?? 0}/100)`, artifacts: [...res.filesWritten, qualRel, revRel, verifyRel] };
}

export function appendReleaseChangelog(
  ws: string,
  params: {
    projectName: string;
    iterationNo: number;
    releaseTag: string;
    changeRequest?: string | null;
    prevTag?: string | null;
    qualityScore?: number | null;
    acCoveragePercent?: number | null;
    verificationScore?: number | null;
  }
): string {
  const filePath = path.join(ws, 'CHANGELOG.md');
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  if (existing.includes(`\`${params.releaseTag}\``)) return filePath;
  const dateStr = new Date().toISOString().slice(0, 10);
  const summary = params.changeRequest?.trim() || 'Initial production-verified release';
  const metrics: string[] = [];
  if (typeof params.qualityScore === 'number') metrics.push(`质量评分 ${params.qualityScore}/100`);
  if (typeof params.acCoveragePercent === 'number') metrics.push(`AC 覆盖 ${params.acCoveragePercent}%`);
  if (typeof params.verificationScore === 'number') metrics.push(`运行时验证 ${params.verificationScore}/100`);
  const entry = [
    `## v1.${params.iterationNo}.0 (\`${params.releaseTag}\`) — ${dateStr}`,
    '',
    `- **变更摘要**: ${summary.replace(/\r?\n/g, ' ').slice(0, 240)}`,
    ...(metrics.length ? [`- **质量证据**: ${metrics.join(' · ')}`] : []),
    ...(params.prevTag ? [`- **秒级回滚命令**: \`git checkout ${params.prevTag}\``] : []),
    '',
  ].join('\n');
  const header = `# Changelog — ${params.projectName}\n\n`;
  const body = existing.startsWith('# Changelog')
    ? existing.replace(/^# Changelog[^\n]*\n+/, '')
    : existing.trimStart();
  fs.writeFileSync(filePath, `${header}${entry}\n${body}`, 'utf8');
  return filePath;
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
  const qRep = readJsonFileSafe<QualityScorecard>(ws, '.pipeline/quality-report.json');
  const vRep = readJsonFileSafe<RuntimeVerificationReport>(ws, '.pipeline/verification-report.json');
  appendReleaseChangelog(ws, {
    projectName: liveProject.name,
    iterationNo: run.iterationNo,
    releaseTag: tagName,
    changeRequest: run.changeRequest,
    prevTag: prevTags[0] ?? null,
    qualityScore: qRep?.overallScore ?? null,
    acCoveragePercent: qRep?.acCoveragePercent ?? null,
    verificationScore: vRep?.overallScore ?? null,
  });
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
