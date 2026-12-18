import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ACCEPTANCE_SCENARIOS_FILE } from '../acceptance-runner.js';
import { extractLiveWebsiteStyleDna, findFirstPublicHttpsReferenceUrl } from '../aesthetic-intelligence.js';
import {
  computeWorkspaceStateHash,
  extractSalientErrorExcerpt,
  normalizeErrorFingerprint,
  RepairLoopGuard,
  selectRepairStrategy,
} from '../anti-loop.js';
import { captureBrownfieldBaseline, hasExistingCodebase, loadBrownfieldBaseline } from '../brownfield.js';
import { buildCodeReviewReport, type CodeReviewReport } from '../code-reviewer.js';
import { executeDeployAdapter } from '../deploy-adapter.js';
import {
  DESIGN_PROTOTYPE_REL,
  attachVisualDnaToDesignSpec,
  ensureDesignArtifactsForS2,
  hasDesignPrototype,
  inspectPrototypeStaticIntegrity,
  loadDesignSpec,
  promoteDesignPrototypeToPublic,
} from '../design-system.js';
import {
  commitAllAsync,
  computeTestLock,
  createReleaseTagAsync,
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
import { evaluateWorkspaceQuality, type QualityScorecard } from '../quality-gate.js';
import { evaluateFreezeWindow } from '../release-policy.js';
import { runRuntimeVerification, type RuntimeVerificationReport } from '../runtime-verifier.js';
import { loadProjectEnv, redactSecrets, scanWorkspaceSecurity } from '../security.js';
import { saveVisualBaselines } from '../shadow-replay.js';
import type { GateLayer, ProjectRecord, RepairAttemptRecord, RunRecord, StageId } from '../types.js';
import { captureAndCritiqueDesignPrototype, extractDesignVisualDnaWithVlm } from '../visual-qa.js';
import { runVerificationGates } from './stage-s4-heal.js';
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
    host.recordAudit(run, 'brownfield_detected', stageId, 'brownfield-adapter', `识别为存量旧仓库（技术栈: ${baseline.detectedStack} · 基线 Commit: ${baseline.baseCommitSha?.slice(0, 7) ?? 'none'}），自动启用 Diff-Only 增量质量/安全门禁与仓库原生命令探测`, { detectedStack: baseline.detectedStack, detectedCommands: baseline.detectedCommands });
  }
  const { profile: selected, reason } = recommendProfile(`${project.requirement}\n${run.changeRequest ?? ''}`, project.resolvedProfileId ?? project.requestedProfileId);
  host.db.updateProject(project.id, { resolvedProfileId: selected.id });
  host.recordAudit(run, 'profile_selected', stageId, 'product-analyst', reason, { profileId: selected.id, targetType: selected.targetType });
  const res = await host.invokeRunner(project, run, {
    role: 'product-analyst', stageId, projectName: project.name, slug: project.slug,
    requirement: project.requirement, profile: selected, workspacePath: ws, humanFeedback, signal,
  });
  host.assertRequiredFiles(ws, ['.pipeline/01-prd.md'], { runnerId: project.runnerId, rawOutput: res.rawOutput });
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
  const res = await host.invokeRunner(project, run, { ...baseCtx, role: 'solution-architect' });
  host.assertRequiredFiles(ws, ['.pipeline/02-spec.md'], { runnerId: project.runnerId, rawOutput: res.rawOutput });

  const creativeFiles: string[] = [];
  if (wantsCreative) {
    const refDnaRel = '.pipeline/reference-url-dna.json', refDnaAbs = path.join(ws, refDnaRel);
    if (!fs.existsSync(refDnaAbs)) {
      const refUrl = findFirstPublicHttpsReferenceUrl(`${project.requirement}\n${loadDesignSpec(ws)?.designNotes ?? ''}`);
      if (refUrl) {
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

    for (let pass = 1; pass <= 2; pass++) {
      const critique = await captureAndCritiqueDesignPrototype(ws, project.requirement);
      if (!critique) break;
      ranUnverified = false;
      snapBest(critique.aestheticScore);
      const detCount = critique.deterministicViolations?.length ?? 0;
      const shouldPolish = critique.needsPolish && Boolean(critique.actionableFeedback) && !signal.aborted && (pass === 1 || detCount > 0);
      host.recordAudit(run, 'design_prototype_visual_critique', stageId, 'creative-director-vlm', `S2 原型无头渲染与交互实测（第 ${pass} 轮）评分 ${critique.aestheticScore}/100${shouldPolish ? '（触发自动修复打磨）' : '（布局与交互达标）'}：${critique.critiqueSummary}`, { round: pass, aestheticScore: critique.aestheticScore, needsPolish: critique.needsPolish, deterministicViolations: detCount, verifiedInteractions: critique.verifiedInteractions ?? 0 });
      if (!shouldPolish) break;
      const patchHint = detCount > 0 && detCount <= 3 ? '\nIMPORTANT: Prefer minimal standalone Aider SEARCH/REPLACE patch blocks on `.pipeline/design-prototype.html` to fix ONLY these specific issues instead of re-emitting the entire 30KB HTML file (prevents max_tokens truncation!).' : '';
      creativeFiles.push(...(await host.invokeRunner(project, run, { ...baseCtx, role: 'creative-director', visualCritique: `${critique.critiqueSummary}\n${critique.actionableFeedback}${patchHint}` })).filesWritten);
      ranUnverified = true;
    }

    if (bestHtml && fs.existsSync(protoAbs)) {
      const finalIntegrity = inspectPrototypeStaticIntegrity(fs.readFileSync(protoAbs, 'utf8'));
      if (finalIntegrity.hasFatalSyntaxOrTagError) {
        fs.writeFileSync(protoAbs, bestHtml, 'utf8');
        if (ranUnverified) host.recordAudit(run, 'design_prototype_rollback', stageId, 'design-system', `最终打磨轮次产出了截断或语法异常的 HTML，已自动回滚至先前通过校验的最佳版本（评分 ${bestScore}/100）`, { reason: finalIntegrity.violations.slice(0, 3) });
      } else if (ranUnverified && !signal.aborted) {
        const fc = await captureAndCritiqueDesignPrototype(ws, project.requirement);
        if (fc && fc.aestheticScore < bestScore && (fc.deterministicViolations?.length ?? 0) > 0) {
          fs.writeFileSync(protoAbs, bestHtml, 'utf8');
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
  host.recordAudit(run, 'design_spec_prepared', stageId, 'design-system', designOut.spec.summary, {
    mode: designOut.spec.mode, authoredBy: designOut.spec.authoredBy, topology: designOut.spec.topology, isBrownfield,
    hasPrototype: Boolean(designOut.spec.prototypeFile), healedSlopPrototype: Boolean(designOut.healedSlopPrototype), referenceCount: designOut.spec.references.length,
  });
  return { summary: `${res.summary}；${designOut.spec.summary}`, artifacts: [...new Set([...preFiles, ...res.filesWritten, ...creativeFiles, ...designOut.filesWritten])] };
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
    host.recordAudit(run, 'profile_scaffolded', stageId, 'orchestrator', `已初始化 ${profile.id} 基础契约骨架（${scaffoldFiles.length} 个文件）`, { profileId: profile.id, files: scaffoldFiles });
    const ds = loadDesignSpec(ws);
    if ((profile.targetType === 'web' || profile.targetType === 'mobile') && ds?.mode !== 'preserve-existing' && hasDesignPrototype(ws) && (host.runners.get(project.runnerId).info.kind !== 'builtin' || ds?.authoredBy === 'user-edited')) {
      const promoted = promoteDesignPrototypeToPublic(ws);
      if (promoted.promoted) {
        scaffoldFiles.push(...promoted.filesWritten);
        host.recordAudit(run, 'design_prototype_promoted', stageId, 'design-system', `已将确认后的 S2 设计稿 1:1 注入前端预览骨架（${promoted.filesWritten.join(', ')}），确保 Web / 移动端预览与设计稿像素级同源`, { files: promoted.filesWritten });
      }
    }
  }

  const baseCtx = { role: 'qa-engineer' as const, stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, signal };
  const res = await host.invokeRunner(project, run, { ...baseCtx, humanFeedback });
  host.assertRequiredFiles(ws, ['.pipeline/03-tasks.json'], { runnerId: project.runnerId, rawOutput: res.rawOutput });

  const lockedSet = new Set(host.loadTaskSlices(ws).flatMap((t) => t.testFiles));
  if (fs.existsSync(path.join(ws, ACCEPTANCE_SCENARIOS_FILE))) lockedSet.add(ACCEPTANCE_SCENARIOS_FILE);
  const lockedFiles = [...lockedSet];

  const preLockErrors: string[] = [];
  for (const rel of lockedFiles) {
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    if (rel.endsWith('.json')) { try { JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { preLockErrors.push(`${rel}: JSON 解析失败 (${e instanceof Error ? e.message : String(e)})`); } }
    else if (/\.(?:m?js|cjs)$/i.test(rel)) {
      try { execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe', timeout: 10_000 }); }
      catch (e: unknown) { preLockErrors.push(`${rel}: JS 语法校验失败 (${String((e as { stderr?: Buffer | string })?.stderr ?? e).trim().slice(0, 260)})`); }
    }
  }
  const preSec = scanWorkspaceSecurity(ws, { changedFilesOnly: lockedFiles });
  if (!preSec.passed) preLockErrors.push(...preSec.findings.map((f) => `[L1_SECURITY ${f.rule}] ${f.file}: ${f.detail}`));

  if (preLockErrors.length && host.runners.get(project.runnerId).info.kind !== 'builtin') {
    host.recordAudit(run, 'test_prelock_syntax_heal', stageId, 'qa-engineer', `加锁前检测到验收测试/剧本语法异常，自动触发 1 轮修复后再加锁：${preLockErrors.join('；')}`, { errors: preLockErrors });
    res.filesWritten.push(...(await host.invokeRunner(project, run, { ...baseCtx, humanFeedback: `Pre-lock syntax check failed on your generated test/scenario files — fix these syntax/JSON errors cleanly before locking:\n${preLockErrors.join('\n')}` })).filesWritten);
  }

  const lockRel = '.pipeline/test-lock.json';
  fs.writeFileSync(path.join(ws, lockRel), `${JSON.stringify(computeTestLock(ws, lockedFiles), null, 2)}\n`, 'utf8');
  host.recordAudit(run, 'test_lock_created', stageId, 'qa-engineer', `已为 ${lockedFiles.length} 个验收测试文件建立 SHA-256 哈希锁`, { lockedFiles });
  return { summary: res.summary, artifacts: [...scaffoldFiles, ...res.filesWritten, lockRel] };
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

  const maxRepairs = Math.min(3, Math.max(0, run.maxRepairAttempts));
  const approvedLg = host.db.listGates(run.id).some((g) => g.gateKey === 'GATE_LOOP_GUARD' && g.status === 'approved');
  const guard = new RepairLoopGuard(computeWorkspaceStateHash(ws), approvedLg ? { maxFilesPerRepair: 16, maxLinesPerRepair: 2400 } : undefined);
  const persisted = host.db.listRepairAttempts(run.id).filter((r) => r.sliceId === 'S5_VERIFY');
  guard.hydrateFromPersistedAttempts(persisted, { clearTerminalBlockForHumanOverride: true });
  const lockManifest = fs.existsSync(path.join(ws, '.pipeline/test-lock.json')) ? host.loadTestLock(ws) : null;
  const lockedTestFiles = lockManifest ? Object.keys(lockManifest.files) : [];

  const verifyRel = '.pipeline/verification-report.json', qualRel = '.pipeline/quality-report.json', revRel = '.pipeline/code-review.json';
  let verification: RuntimeVerificationReport | null = null, scorecard: QualityScorecard | null = null, codeReview: CodeReviewReport | null = null;
  let seeded = false, reusePreRevert = false;

  for (let s5Attempt = 0; s5Attempt <= maxRepairs; s5Attempt++) {
    if (!reusePreRevert || !verification || !scorecard || !codeReview) {
      const liveBf = host.resolveBrownfieldContext(project, profile);
      for (const [k, label] of [['build', '构建失败'], ['e2e', '预发 E2E 冒烟失败']] as const) {
        if (liveBf.commands[k]) {
          const r = await host.runProfileCommand(project, run, stageId, k, liveBf.commands[k]!, signal);
          if (!r.ok) throw new Error(`${label}：${r.output}`);
        }
      }
      verification = await runRuntimeVerification(ws, profile.targetType, {
        mobile: { target: project.mobileTestTarget, endpoint: project.mobileDeviceEndpoint, strictRealDevice: project.mobileStrictRealDevice },
        boot: { startCommand: project.appStartCommand, healthPath: project.appHealthPath },
        testCommand: liveBf.commands.test ?? undefined, productionUrl: project.productionUrl,
        changedFiles: liveBf.changedFilesOnly, isBrownfield: liveBf.isBrownfield, sandboxMode: project.sandboxMode,
        dockerImage: project.sandboxImage, iterationNo: run.iterationNo,
        terminalFormFactor: resolveFrameworkPlan({ requirement: project.requirement, targetType: profile.targetType, preferences: project.stackPreferences }).terminalFormFactor,
      });
      fs.writeFileSync(path.join(ws, verifyRel), `${JSON.stringify(verification, null, 2)}\n`, 'utf8');
      host.recordAudit(run, verification.passed ? 'runtime_verification_passed' : 'runtime_verification_failed', stageId, 'runtime-verifier', `四维运行时验证：综合 ${verification.overallScore}/100（UI ${verification.dimensions.uiContract.score} · 安全DAST ${verification.dimensions.securityDast.score} · 弱网韧性 ${verification.dimensions.networkResilience.score} · 性能P95=${verification.performance?.p95Ms ?? 0}ms）`, { overallScore: verification.overallScore, passed: verification.passed, performance: verification.performance, s5Attempt });

      scorecard = evaluateWorkspaceQuality(ws, profile.targetType, { changedFilesOnly: liveBf.changedFilesOnly, isBrownfield: liveBf.isBrownfield });
      fs.writeFileSync(path.join(ws, qualRel), `${JSON.stringify(scorecard, null, 2)}\n`, 'utf8');
      host.recordAudit(run, scorecard.passed ? 'quality_gate_passed' : 'quality_gate_failed', stageId, 'quality-gate', `质量评分卡：综合 ${scorecard.overallScore}/100（代码 ${scorecard.codeQualityScore} · AC覆盖 ${scorecard.acCoveragePercent}% · 产品就绪 ${scorecard.productReadinessScore}）`, { overallScore: scorecard.overallScore, acCoveragePercent: scorecard.acCoveragePercent, blockers: scorecard.blockers.length, s5Attempt });

      const reviewRes = await host.invokeRunner(project, run, { role: 'code-reviewer', stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, signal });
      codeReview = buildCodeReviewReport({ workspacePath: ws, reviewerName: `adversarial-reviewer(${project.runnerId})`, aiReviewRaw: reviewRes.rawOutput, changedFilesOnly: liveBf.changedFilesOnly });
      fs.writeFileSync(path.join(ws, revRel), `${JSON.stringify(codeReview, null, 2)}\n`, 'utf8');
      host.recordAudit(run, codeReview.approved ? 'code_review_passed' : 'code_review_blocked', stageId, 'code-reviewer', codeReview.summary, { approved: codeReview.approved, findings: codeReview.findings.length, critical: codeReview.findings.filter((f) => f.severity === 'critical').length, s5Attempt });
    }
    reusePreRevert = false;
    if (verification.passed && scorecard.passed && codeReview.approved) break;

    const failureParts: string[] = [];
    if (!codeReview.approved) failureParts.push(`独立对抗式代码审查拦截高危问题：${codeReview.findings.filter((f) => f.severity === 'critical').map((f) => `[${f.category}] ${f.file}: ${f.title} — ${f.detail}`).join('; ') || codeReview.summary}`);
    if (!verification.passed) {
      failureParts.push(`四维运行时验证门禁未通过：${verification.checks.filter((c) => !c.passed).map((c) => `[${c.id}] ${c.detail}`).join('; ')}`);
      for (const sc of verification.scenarioResults.filter((s) => !s.passed && s.forensics)) {
        const f = sc.forensics!;
        failureParts.push(`剧本[${sc.id}]失败现场：Step #${f.failedStepIndex}, URL=${f.currentUrl ?? 'unknown'}, pageExceptions=${f.pageExceptions.join(' | ') || 'none'}, consoleErrors=${f.consoleErrors.join(' | ') || 'none'}, failedAPI=${f.failedNetworkRequests.map((r) => `${r.method} ${r.url} -> ${r.status}`).join(', ') || 'none'}`);
      }
    }
    if (!scorecard.passed) failureParts.push(`质量门禁未通过（评分 ${scorecard.overallScore}/100，阻塞项 ${scorecard.blockers.length}）：${scorecard.blockers.map((b) => `[${b.rule}] ${b.file}: ${b.detail}`).join('; ')}`);
    const combinedError = failureParts.join('\n');
    if (signal.aborted) throw new Error('RUN_CANCELLED');
    const curRun = host.db.getRun(run.id)!;
    if (s5Attempt >= maxRepairs || curRun.estimatedCostUsd > curRun.maxBudgetUsd) throw new Error(combinedError);

    const localRound = s5Attempt + 1, attemptNo = persisted.length + localRound;
    const failureFp = !seeded ? guard.recordInitialFailure('L3_E2E', combinedError) : normalizeErrorFingerprint('L3_E2E', combinedError);
    seeded = true;
    const strategy = selectRepairStrategy(((attemptNo - 1) % 3) + 1);
    host.recordAudit(run, 's5_repair_triggered', stageId, 'repair-engineer', `S5 真实验收未通过，自动回流 S4 启动第 ${localRound}/${maxRepairs} 轮现场自愈（累计 #${attemptNo} · fp=${failureFp} · ${strategy.strategy}）`, { repairRound: localRound, attemptNo, errorFingerprint: failureFp, error: combinedError.slice(0, 600) });

    const repairRes = await host.invokeRunner(project, run, {
      role: 'repair-engineer', stageId: 'S4_BUILD_HEAL', projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, signal,
      repairContext: { attemptNo, gateLayer: 'L3_E2E', errorFingerprint: failureFp, errorOutput: combinedError, lockedTestFiles, strategyInstruction: strategy.instruction, previousAttemptsDigest: guard.formatEpisodicMemory() },
    });
    await host.flushRunLogWrites(run.id);
    const postLock = lockManifest ? verifyTestLock(ws, lockManifest) : { valid: true, tamperedFiles: [] as string[] };
    if (!postLock.valid) await restoreFilesFromHeadAsync(ws, lockedTestFiles);
    const diff = redactSecrets(await getWorkingDiffAsync(ws));
    const reg = postLock.valid ? await runVerificationGates(host, project, run, profile, signal) : { layer: 'L3_E2E' as GateLayer, output: `测试/业务剧本锁被破坏（已自动还原）：${postLock.tamperedFiles.join(', ')}` };
    const ev = guard.evaluateAttempt({ attemptNo, previousLayer: 'L3_E2E', nextLayer: reg?.layer ?? null, nextError: reg?.output ?? null, rootCause: repairRes.rootCause ?? repairRes.summary, gitDiff: diff, postStateHash: computeWorkspaceStateHash(ws), allowModularRefactorSplit: combinedError.includes('GOD_FILE_MONOLITH') });

    const errSum = (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid')
      ? `[REVERTED ${ev.verdict} -> ${reg?.layer ?? 'L3_E2E'}] ${extractSalientErrorExcerpt(reg?.output || ev.reason, 900)}` : combinedError;
    const rec: RepairAttemptRecord = {
      id: crypto.randomUUID(), runId: run.id, sliceId: 'S5_VERIFY', attemptNo, gateLayer: 'L3_E2E', testLockValid: postLock.valid,
      errorFingerprint: failureFp, loopVerdict: ev.verdict, errorSummary: redactSecrets(errSum).slice(0, 1200),
      rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary), gitDiff: diff.slice(0, 4000) || '(no working diff captured)',
      passed: postLock.valid && reg === null && ev.verdict === 'continue', createdAt: new Date().toISOString(),
    };
    host.db.insertRepairAttempt(rec);
    host.emitStream('repair_recorded', project.id, run.id, { repair: rec });

    if (!postLock.valid) { await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws); throw new Error(`S5 回流修复企图篡改锁定测试/业务剧本（已还原）：${postLock.tamperedFiles.join(', ')}`); }
    if (TERMINAL_STOP_VERDICTS.has(ev.verdict)) {
      if (ev.verdict === 'stop_blast_radius') { await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']); host.invalidateWorkspaceView(ws); }
      const reason = ev.verdict === 'stop_no_op' && repairRes.skippedReadonlyFiles?.length ? `检测到只读文件死锁：修复 Agent 试图修改只读内置引擎文件（${repairRes.skippedReadonlyFiles.join(', ')}）被安全护栏拦截为空改动。` : ev.reason;
      host.recordAudit(run, 'loop_guard_stopped', stageId, 'anti-loop-guard', `[S5 回流防死循环熔断 · ${ev.verdict}] ${reason}`, { attemptNo, verdict: ev.verdict });
      throw new Error(`S5 回流自愈触发防死循环熔断 (${ev.verdict})：${reason}`);
    }
    if (ev.verdict === 'revert_regression' || ev.verdict === 'revert_band_aid') {
      await restoreFilesFromHeadAsync(ws, ['.', ':(exclude).pipeline']);
      host.invalidateWorkspaceView(ws);
      host.recordAudit(run, ev.verdict === 'revert_band_aid' ? 'band_aid_reverted' : 'regression_reverted', stageId, 'anti-loop-guard', `S5 回流修复被质量守卫回滚（第 ${localRound}/${maxRepairs} 轮）：${ev.reason}`, { attemptNo, repairRound: localRound, verdict: ev.verdict });
      if (localRound >= maxRepairs) throw new Error(`S5 回流自愈被防退化/防创可贴守卫拦截并回滚（已达 ${maxRepairs} 轮上限）：${ev.reason}\n原始待修问题：${combinedError}`);
      reusePreRevert = true;
      continue;
    }
    await host.flushRunLogWrites(run.id);
    await commitAllAsync(ws, `fix(s5-verify): automated repair round ${attemptNo} for ${failureFp}`);
    host.invalidateWorkspaceView(ws);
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
  const ws = project.workspacePath, stageId: StageId = 'S6_DEPLOY_VERIFY';
  const freeze = evaluateFreezeWindow(project.freezeWindows);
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
  const s6Bf = host.resolveBrownfieldContext(project, profile);
  const health = s6Bf.commands.healthcheck ? await host.runProfileCommand(project, run, stageId, 'healthcheck', s6Bf.commands.healthcheck, signal) : { ok: true, output: 'Skipped' };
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

  const res = await host.invokeRunner(project, run, { role: 'release-verifier', stageId, projectName: project.name, slug: project.slug, requirement: project.requirement, profile, workspacePath: ws, humanFeedback, signal });
  const tagName = `release/v${run.iterationNo}-${run.id.slice(0, 6)}`;
  await host.flushRunLogWrites(run.id);
  await commitAllAsync(ws, `release(pipeline): v${run.iterationNo} production verified`);
  await createReleaseTagAsync(ws, tagName);
  host.invalidateWorkspaceView(ws);
  host.db.updateRun(run.id, { releaseTag: tagName });
  host.recordAudit(run, 'release_tagged', stageId, 'release-verifier', `生产验证通过，已创建可回滚 Release Tag: ${tagName}`, { tagName });

  if (project.repoUrl) {
    if (project.gitDeliveryMode === 'pull-request') {
      const projEnv = loadProjectEnv(ws);
      const pr = await pushBranchAndCreatePr({
        workspacePath: ws, repoUrl: project.repoUrl, branchName: `forgeflow/v${run.iterationNo}-${run.id.slice(0, 6)}`,
        title: `[ForgeFlow v${run.iterationNo}] ${project.name}${run.changeRequest ? `: ${run.changeRequest.slice(0, 60)}` : ''}`,
        body: host.exportRunReportMarkdown(run.id), githubToken: projEnv.GITHUB_TOKEN || process.env.GITHUB_TOKEN || null,
      });
      host.db.updateRun(run.id, { branchName: pr.branchName, prUrl: pr.prUrl });
      host.recordAudit(run, pr.pushed ? 'pr_created' : 'pr_push_skipped', stageId, 'git-remote', pr.detail, { branchName: pr.branchName, prUrl: pr.prUrl, pushed: pr.pushed });
    } else {
      const pushed = await pushReleaseToRemoteAsync(ws, project.repoUrl, tagName);
      host.recordAudit(run, pushed.pushed ? 'release_pushed' : 'release_push_skipped', stageId, 'git-remote', pushed.detail, { tagName, pushed: pushed.pushed });
    }
  }

  const prodDeploy = await executeDeployAdapter({ project, run, environment: 'production', releaseTag: tagName });
  host.recordAudit(run, prodDeploy.ok ? 'production_deployed' : 'production_deploy_failed', stageId, `deploy(${prodDeploy.target})`, prodDeploy.detail, { environment: 'production', tagName, deployedUrl: prodDeploy.deployedUrl });
  if (!prodDeploy.ok) throw new Error(`生产环境外部发布失败：${prodDeploy.detail}`);
  if (prodDeploy.deployedUrl && !project.productionUrl) host.db.updateProjectSettings(project.id, { productionUrl: prodDeploy.deployedUrl });
  saveVisualBaselines(ws);
  return { summary: `${res.summary} (Tag: ${tagName})`, artifacts: res.filesWritten };
}
