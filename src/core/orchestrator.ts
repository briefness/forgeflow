import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { detectVacuousSkippedAcceptanceOutput, isLikelyTransientFlake } from './anti-loop.js';
import {
  captureBrownfieldBaseline, getChangedFilesSinceBase,
  loadBrownfieldBaseline, resolveEffectiveCommands,
} from './brownfield.js';
import type { CodeReviewReport } from './code-reviewer.js';
import type { ForgeFlowDB } from './db.js';
import {
  hasDesignPrototype, listDesignReferences, loadDesignSpec,
  type DesignSpec, type DesignUploadInput,
} from './design-system.js';
import { loadIdeationSession } from './design/ideation-sampler.js';
import { extractTasteRulesFromGateFeedback, mergeTasteRulesIntoProfile } from './design/taste-and-inspiration.js';
import { loadDesignVariantsManifest, readDesignVariantArtifact } from './design/variant-explorer.js';
import { readDesignAssetBuffer } from './design/visual-asset-generator.js';
import {
  cloneRepository, cloneRepositoryAsync, commitAllAsync, ensureGitRepoAsync,
  restoreFilesFromHead, type TestLockManifest,
} from './git.js';
import { listProjectLessons, recordProjectLesson } from './lessons-memory.js';
import { sendWebhookNotification, type NotificationPayload } from './notifier.js';
import { buildGateReviewDigest, formatRunReportMarkdown } from './orchestration/gate-digest.js';
import { loadNormalizedTaskSlices, loadNormalizedTaskSlicesOptional } from './orchestration/task-slices.js';
import {
  captureProjectFigmaSceneOp, createWorkspaceArchiveOp, getProjectDesignOp,
  importFigmaUrlToProjectOp, readDesignFigmaSvgForRunOp,
  readDesignFigmaTokensForRunOp, readDesignPrototypeHtmlForRunOp, readDesignReferenceForRunOp,
  readProjectDesignArtifactOp, readProjectDesignReferenceOp, readScreenshotBufferOp,
  readWorkspaceFileOp, reportIncidentOp, resolveIncidentOp, rollbackProjectOp,
  selectDesignDirectionForRunOp, startHotfixForIncidentOp, streamTerminalExportArchiveOp,
  streamWorkspaceArchiveOp, updateProjectDesignOp,
} from './orchestration/ops-service.js';
import {
  applyProjectDesignImport, buildProjectSettingsPatch, prepareProjectRecord,
} from './orchestration/project-records.js';
import {
  runS1PrdStack, runS2ArchDesign, runS3TasksAndTests, runS5StageVerify, runS6DeployVerify,
} from './orchestration/stage-handlers.js';
import { clearS4Progress, hasUnfinishedS4FullGateProgress, runBuildAndSelfHealStage } from './orchestration/stage-s4-heal.js';
import { readJsonFileSafe, type BrownfieldExecContext, type OrchestratorHost, type StageOutcome } from './orchestration/types.js';
import { WorkspaceLogStore } from './orchestration/workspace-logs.js';
import type { LivePreviewInfo, LivePreviewManager } from './preview-manager.js';
import { resolveFrameworkPlan } from './profiles/framework-catalog.js';
import { getProfileById, recommendProfile } from './profiles/registry.js';
import type { StackProfile } from './profiles/types.js';
import type { QualityScorecard } from './quality-gate.js';
import { RunConcurrencyQueue, type QueueStatus } from './queue.js';
import { buildFeatureFlagEnv, listFeatureFlags } from './release-policy.js';
import {
  consumeNodeDiagCapture, createNodeDiagCaptureFile, withNodeTestDiagnosticOptions,
} from './security.js';
import type { RunnerRegistry } from './runners/registry.js';
import type { AgentTaskContext, AgentTaskResult } from './runners/types.js';
import type { RuntimeVerificationReport } from './runtime-verifier.js';
import { resolveDefaultSandboxImage, runInSandbox } from './sandbox.js';
import { listProjectSecretKeys, loadProjectEnv, redactObject, redactSecrets } from './security.js';
import {
  PIPELINE_STAGES, type AuditEventRecord, type CreateProjectInput, type GateAction,
  type GateRecord, type IncidentRecord, type IncidentSeverity, type IncidentSource,
  type LiveLogEntry, type PipelineStreamEvent, type ProjectRecord, type RunDetail,
  type RunRecord, type StageId, type StageRunRecord, type TaskSlice,
  type UpdateProjectInput, type WatchdogProjectStatus,
} from './types.js';

export class PipelineOrchestrator extends EventEmitter {
  private readonly activeExecutions = new Map<string, Promise<void>>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly wsStore = new WorkspaceLogStore();
  private readonly queue: RunConcurrencyQueue;
  private readonly host: OrchestratorHost;
  private watchdogStatusProvider: ((projectId: string) => WatchdogProjectStatus | null) | null = null;
  private previewManager: LivePreviewManager | null = null;

  constructor(
    private readonly db: ForgeFlowDB,
    private readonly runners: RunnerRegistry,
    private readonly workspacesRoot: string,
    options?: { maxConcurrency?: number }
  ) {
    super();
    fs.mkdirSync(this.workspacesRoot, { recursive: true });
    this.queue = new RunConcurrencyQueue(options?.maxConcurrency);
    this.host = {
      db: this.db, runners: this.runners, queue: this.queue,
      requireRunAndProject: (id) => this.requireRunAndProject(id),
      resolveProjectProfile: (p) => this.resolveProjectProfile(p),
      resolveBrownfieldContext: (p, prof) => this.resolveBrownfieldContext(p, prof),
      invokeRunner: (p, r, ctx) => this.invokeRunner(p, r, ctx),
      runProfileCommand: (p, r, s, l, cmd, sig) => this.runProfileCommand(p, r, s, l, cmd, sig),
      assertRequiredFiles: (ws, rels, ctx) => this.assertRequiredFiles(ws, rels, ctx),
      loadTaskSlices: (ws) => this.loadTaskSlices(ws),
      loadTestLock: (ws) => this.loadTestLock(ws),
      recordAudit: (r, ev, s, a, m, pl, ws) => this.recordAudit(r, ev, s, a, m, pl, ws),
      pauseAtGate: (r, s, k, t, d) => this.pauseAtGate(r, s, k, t, d),
      notify: (r, ev, t, s) => this.notify(r, ev, t, s),
      emitStream: (t, pid, rid, d) => this.emitStream(t, pid, rid, d),
      invalidateWorkspaceView: (ws) => this.wsStore.invalidateWorkspaceView(ws),
      flushRunLogWrites: (rid) => this.wsStore.flushRunLogWrites(rid),
      appendLiveLog: (r, s, src, st, txt, ws) => this.appendLiveLog(r, s, src, st, txt, ws),
      startRun: (pid, opts) => this.startRun(pid, opts),
      getRunDetail: (rid) => this.getRunDetail(rid),
      exportRunReportMarkdown: (rid) => this.exportRunReportMarkdown(rid),
    };
  }

  setWatchdogStatusProvider(fn: (projectId: string) => WatchdogProjectStatus | null): void { this.watchdogStatusProvider = fn; }
  setPreviewManager(pm: LivePreviewManager): void { this.previewManager = pm; }
  getQueueStatus(): QueueStatus { return this.queue.getStatus(); }

  async startPreviewForRun(runId: string): Promise<LivePreviewInfo> {
    if (!this.previewManager) throw new Error('实时预览管理器未初始化');
    const { run, project } = this.requireRunAndProject(runId);
    const profile = this.resolveProjectProfile(project);
    const stackPlan = resolveFrameworkPlan({ requirement: project.requirement, targetType: profile.targetType, preferences: project.stackPreferences ?? null });
    const info = await this.previewManager.startPreview({
      runId, workspacePath: project.workspacePath, targetType: profile.targetType,
      terminalFormFactor: stackPlan.terminalFormFactor, projectName: project.name,
      boot: { startCommand: project.appStartCommand, healthPath: project.appHealthPath, sandboxMode: project.sandboxMode, dockerImage: project.sandboxImage },
    });
    this.recordAudit(run, 'live_preview_started', run.currentStage, 'preview-manager', `已启动临时在线实时预览环境：${info.previewUrl}（有效期至 ${info.expiresAt}）`, { previewUrl: info.previewUrl, port: info.port });
    return info;
  }

  async stopPreviewForRun(runId: string): Promise<boolean> { return this.previewManager ? this.previewManager.stopPreview(runId) : false; }

  async shutdown(reason = 'SIGTERM'): Promise<void> {
    for (const run of this.db.listStaleRunningRuns()) {
      this.queue.removeQueued(run.id);
      this.abortControllers.get(run.id)?.abort();
      const msg = `服务收到停机信号 (${reason})，已优雅保存断点，重启后可一键续跑`;
      this.markActiveRunningStages(run, 'blocked', msg);
      this.db.updateRun(run.id, { status: 'interrupted', errorMessage: msg });
      this.db.updateProject(run.projectId, { status: 'interrupted' });
    }
    const pending = [...this.activeExecutions.values()];
    if (pending.length) await Promise.race([Promise.allSettled(pending), new Promise((r) => setTimeout(r, 4000))]);
    await this.previewManager?.stopAll();
  }

  recoverInterruptedRuns(): RunRecord[] {
    if (this.hasAnotherLiveEngineLease()) {
      return [];
    }
    const stale = this.db.listStaleRunningRuns();
    for (const run of stale) {
      if (this.activeExecutions.has(run.id)) continue;
      const msg = '服务曾重启或异常中断，可点击“断点续跑”从当前阶段安全恢复。';
      this.markActiveRunningStages(run, 'blocked', msg);
      this.db.updateRun(run.id, { status: 'interrupted', errorMessage: msg });
      this.db.updateProject(run.projectId, { status: 'interrupted' });
      this.recordAudit(run, 'run_interrupted', run.currentStage, 'orchestrator', `检测到未完成运行（停留在 ${run.currentStage}），已标记为可断点续跑状态`, {});
    }
    for (const project of this.db.listProjects()) {
      for (const run of this.db.listRunsForProject(project.id, 20)) {
        if (run.status !== 'completed') {
          const synced = this.reconcileRunLimitsWithProject(run, project, 'ceiling_sync');
          this.reconcileOrphanPendingGates(synced);
        } else {
          this.reconcileOrphanPendingGates(run);
        }
      }
    }
    return stale;
  }

  private reconcileOrphanPendingGates(run: RunRecord): GateRecord[] {
    const gates = this.db.listGates(run.id);
    const pending = gates.filter((g) => g.status === 'pending');
    if (pending.length === 0) return gates;

    if (run.status !== 'waiting_gate') {
      for (const g of pending) {
        this.db.resolveGate(g.id, 'rejected', '运行状态已推进或变更，自动归档历史残留卡点', 'orchestrator');
      }
      return this.db.listGates(run.id);
    }

    if (pending.length === 1) return gates;

    let keep = pending[pending.length - 1]!;
    for (let i = pending.length - 1; i >= 0; i--) {
      if (pending[i]!.stageId === run.currentStage) {
        keep = pending[i]!;
        break;
      }
    }
    for (const g of pending) {
      if (g.id !== keep.id) {
        this.db.resolveGate(g.id, 'rejected', '已被最新阶段卡点取代，自动归档历史并发残留卡点', 'orchestrator');
      }
    }
    return this.db.listGates(run.id);
  }

  private hasAnotherLiveEngineLease(): boolean {
    try {
      const leaseFile = path.join(this.db.getDataDir(), 'engine-lease.json');
      if (!fs.existsSync(leaseFile)) return false;
      const parsed = JSON.parse(fs.readFileSync(leaseFile, 'utf8')) as { pid?: number; updatedAt?: number };
      const ownerPid = Number(parsed?.pid ?? 0);
      const updatedAt = Number(parsed?.updatedAt ?? 0);
      if (!Number.isInteger(ownerPid) || ownerPid <= 1 || ownerPid === process.pid) return false;
      if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > 20_000) return false;
      process.kill(ownerPid, 0);
      return true;
    } catch {
      return false;
    }
  }

  // --- Project CRUD ---
  createProject(input: CreateProjectInput): ProjectRecord {
    const project = prepareProjectRecord(input, this.runners, this.workspacesRoot);
    if (project.repoUrl) { cloneRepository(project.repoUrl, project.workspacePath); captureBrownfieldBaseline(project.workspacePath); }
    applyProjectDesignImport(project, this.resolveProjectProfile(project), input.designImport);
    this.db.insertProject(project);
    return project;
  }

  async createProjectAsync(input: CreateProjectInput): Promise<ProjectRecord> {
    const project = prepareProjectRecord(input, this.runners, this.workspacesRoot);
    if (project.repoUrl) { await cloneRepositoryAsync(project.repoUrl, project.workspacePath); captureBrownfieldBaseline(project.workspacePath); }
    applyProjectDesignImport(project, this.resolveProjectProfile(project), input.designImport);
    this.db.insertProject(project);
    return project;
  }

  updateProjectSettings(projectId: string, input: UpdateProjectInput, actor = 'human-operator'): ProjectRecord {
    const existing = this.db.getProject(projectId);
    if (!existing) throw new Error(`Project not found: ${projectId}`);
    const updated = this.db.updateProjectSettings(projectId, buildProjectSettingsPatch(existing, input, this.runners))!;
    for (const run of this.db.listRunsForProject(projectId, 20)) {
      if (run.status !== 'completed') this.reconcileRunLimitsWithProject(run, updated, 'explicit_save');
    }
    const latestRun = updated.latestRunId ? this.db.getRun(updated.latestRunId) : null;
    if (latestRun) {
      this.recordAudit(latestRun, 'project_settings_updated', latestRun.currentStage, actor, `已更新项目配置（Runner: ${updated.runnerId} · Sandbox: ${updated.sandboxMode} · 修复上限 ${updated.maxRepairAttempts} 轮 · 预算上限 $${updated.maxBudgetUsd}）`, {
        runnerId: updated.runnerId, sandboxMode: updated.sandboxMode, maxRepairAttempts: updated.maxRepairAttempts, maxBudgetUsd: updated.maxBudgetUsd,
        requirePrdGate: updated.requirePrdGate, requireGate1: updated.requireGate1, requireTestGate: updated.requireTestGate, requireGate2: updated.requireGate2,
      });
      if (latestRun.status !== 'completed') {
        this.emitStream('run_updated', projectId, latestRun.id, { maxBudgetUsd: updated.maxBudgetUsd, maxRepairAttempts: updated.maxRepairAttempts });
      }
      if (latestRun.status === 'waiting_gate') {
        const pendingGates = this.db.listGates(latestRun.id).filter((g) => g.status === 'pending');
        for (const gate of pendingGates) {
          if (gate.gateKey === 'GATE_BUDGET_EXCEEDED' && updated.maxBudgetUsd > latestRun.estimatedCostUsd) {
            this.resolveGate(
              gate.id,
              'approve',
              `已将单次预算上限上调至 $${updated.maxBudgetUsd.toFixed(2)}（当前累计成本 $${latestRun.estimatedCostUsd.toFixed(4)}），自动解除预算熔断并继续执行`,
              actor
            );
          } else if (['GATE_0_PRD', 'GATE_1_SPEC', 'GATE_1B_TESTS', 'GATE_2_RELEASE'].includes(gate.gateKey) && !this.isGateRequiredByProject(updated, gate.gateKey)) {
            this.resolveGate(gate.id, 'approve', '已在项目运行配置中关闭该人工卡点，自动放行继续推进', actor);
          }
        }
      }
    }
    return updated;
  }

  deleteProject(projectId: string, actor = 'human-operator'): boolean {
    const project = this.db.getProject(projectId);
    if (!project) return false;
    for (const run of this.db.listRunsForProject(projectId)) {
      if (run.status === 'running' || run.status === 'queued' || this.activeExecutions.has(run.id)) {
        this.queue.removeQueued(run.id);
        this.abortControllers.get(run.id)?.abort();
      }
      void this.previewManager?.stopPreview(run.id);
      this.wsStore.deleteRunLogs(run.id);
    }
    const deleted = this.db.deleteProject(projectId);
    if (deleted) {
      this.wsStore.invalidateWorkspaceView(project.workspacePath);
      const rootAbs = path.resolve(this.workspacesRoot), wsAbs = path.resolve(project.workspacePath);
      if (wsAbs.startsWith(`${rootAbs}${path.sep}`) && fs.existsSync(wsAbs)) fs.rmSync(wsAbs, { recursive: true, force: true });
      this.emitStream('run_updated', projectId, project.latestRunId ?? projectId, { status: 'deleted', actor });
    }
    return deleted;
  }

  getRunLogs(runId: string): LiveLogEntry[] {
    const run = this.db.getRun(runId);
    const project = run ? this.db.getProject(run.projectId) : null;
    return this.wsStore.getRunLogs(runId, project?.workspacePath ?? null);
  }

  exportRunLogsText(runId: string): string {
    return this.wsStore.exportRunLogsText(runId, this.requireRunAndProject(runId).project.workspacePath);
  }

  // --- Delegated Ops, Archives & Design Artifacts ---
  rollbackProject(projectId: string, options?: { targetTag?: string | null; reason?: string | null; incidentId?: string | null; actor?: string }) { return rollbackProjectOp(this.host, projectId, options); }
  reportIncident(projectId: string, rawInput: Record<string, unknown> & { title?: string; errorDetail?: string; source?: IncidentSource; severity?: IncidentSeverity; reportedBy?: string; autoRollback?: boolean; autoHotfix?: boolean }) { return reportIncidentOp(this.host, projectId, rawInput); }
  startHotfixForIncident(incidentId: string, actor = 'human-operator'): { incident: IncidentRecord; run: RunRecord } { return startHotfixForIncidentOp(this.host, incidentId, actor); }
  resolveIncident(incidentId: string, note?: string, actor = 'human-operator'): IncidentRecord { return resolveIncidentOp(this.host, incidentId, note, actor); }
  createWorkspaceArchive(runId: string): { filename: string; buffer: Buffer } { return createWorkspaceArchiveOp(this.host, runId); }
  streamWorkspaceArchive(runId: string, res: ServerResponse, securityHeaders: Record<string, string>): Promise<void> { return streamWorkspaceArchiveOp(this.host, runId, res, securityHeaders); }
  streamTerminalExportArchive(runId: string, res: ServerResponse, securityHeaders: Record<string, string>): Promise<void> { return streamTerminalExportArchiveOp(this.host, runId, res, securityHeaders); }
  getProjectDesign(projectId: string) { return getProjectDesignOp(this.host, projectId); }
  updateProjectDesign(projectId: string, input: DesignUploadInput, actor = 'human-operator') { return updateProjectDesignOp(this.host, projectId, input, actor); }
  captureProjectFigmaScene(projectId: string, options?: { force?: boolean; includeMobile?: boolean }) { return captureProjectFigmaSceneOp(this.host, projectId, options); }
  importFigmaUrlToProject(projectId: string, params: { figmaUrl: string; accessToken: string }, actor = 'human-operator') { return importFigmaUrlToProjectOp(this.host, projectId, params, actor); }
  readProjectDesignArtifact(projectId: string, kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md', options?: { raw?: boolean; rawDownload?: boolean }) { return readProjectDesignArtifactOp(this.host, projectId, kind, options); }
  readProjectDesignReference(projectId: string, filename: string) { return readProjectDesignReferenceOp(this.host, projectId, filename); }
  readDesignPrototypeHtmlForRun(runId: string, directionId?: string | null, topology?: string | null, options?: { rawDownload?: boolean; hostedInDeviceFrame?: boolean; inspectorMode?: boolean; variantId?: string | null }): string { return readDesignPrototypeHtmlForRunOp(this.host, runId, directionId, topology, options); }
  getDesignVariantsForRun(runId: string) { const { project } = this.host.requireRunAndProject(runId); return loadDesignVariantsManifest(project.workspacePath); }
  readDesignVariantForRun(runId: string, variantId: string, kind: 'html' | 'png') {
    const { project } = this.host.requireRunAndProject(runId);
    const buf = readDesignVariantArtifact(project.workspacePath, variantId, kind);
    if (!buf) throw new Error(`Design variant not found: ${variantId}.${kind}`);
    return { buffer: buf, contentType: kind === 'html' ? 'text/html; charset=utf-8' : 'image/png' };
  }
  readDesignAssetForRun(runId: string, filename: string) {
    const { project } = this.host.requireRunAndProject(runId);
    const asset = readDesignAssetBuffer(project.workspacePath, path.basename(filename));
    if (!asset) throw new Error(`Design asset not found: ${filename}`);
    return asset;
  }
  readProjectDesignAsset(projectId: string, filename: string) {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const asset = readDesignAssetBuffer(project.workspacePath, path.basename(filename));
    if (!asset) throw new Error(`Design asset not found: ${filename}`);
    return asset;
  }
  readDesignFigmaSvgForRun(runId: string, directionId?: string | null, topology?: string | null): string { return readDesignFigmaSvgForRunOp(this.host, runId, directionId, topology); }
  readDesignFigmaTokensForRun(runId: string): string { return readDesignFigmaTokensForRunOp(this.host, runId); }
  selectDesignDirectionForRun(runId: string, options: { directionId?: string | null; topology?: string | null; aestheticElementIds?: string[] | null; motionPresetId?: string | null }, actor = 'human-operator'): DesignSpec { return selectDesignDirectionForRunOp(this.host, runId, options, actor); }
  readDesignReferenceForRun(runId: string, filename: string) { return readDesignReferenceForRunOp(this.host, runId, filename); }
  readScreenshotBuffer(runId: string, filename: string): Buffer { return readScreenshotBufferOp(this.host, runId, filename); }
  readArtifact(runId: string, filename: string): string { return readWorkspaceFileOp(this.host, runId, path.join('.pipeline', path.basename(filename))); }
  readWorkspaceFile(runId: string, relativePath: string): string { return readWorkspaceFileOp(this.host, runId, relativePath); }

  exportRunReportMarkdown(runId: string): string {
    const detail = this.getRunDetail(runId);
    if (!detail) throw new Error(`Run not found: ${runId}`);
    return formatRunReportMarkdown(detail);
  }

  // --- Run Lifecycle & Gate State Machine ---
  startRun(projectId: string, options?: { changeRequest?: string | null; triggeredBy?: string }): RunRecord {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const previousRuns = this.db.listRunsForProject(projectId);
    for (const prev of previousRuns) {
      if (prev.status !== 'waiting_gate') continue;
      for (const g of this.db.listGates(prev.id)) if (g.status === 'pending') this.db.resolveGate(g.id, 'rejected', '已被新发起的迭代/热修运行自动取代', 'orchestrator');
      void this.previewManager?.stopPreview(prev.id);
      this.db.updateRun(prev.id, { status: 'cancelled', errorMessage: '已被新发起的迭代或热修运行自动取代', finishedAt: new Date().toISOString() });
    }
    const iterationNo = (previousRuns[0]?.iterationNo ?? 0) + 1;
    const changeRequest = options?.changeRequest?.trim() || null;
    const triggeredBy = options?.triggeredBy?.trim() || 'local';
    if (changeRequest) {
      const p = path.join(project.workspacePath, '.pipeline/changelog-requests.md');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.appendFileSync(p, `\n## Iteration v${iterationNo} by ${triggeredBy} (${new Date().toISOString()})\n${changeRequest}\n`, 'utf8');
    }

    const now = new Date().toISOString();
    const run: RunRecord = {
      id: crypto.randomUUID(), projectId, iterationNo, changeRequest, triggeredBy, status: 'queued', currentStage: 'S1_PRD_STACK',
      maxRepairAttempts: project.maxRepairAttempts, maxBudgetUsd: project.maxBudgetUsd,
      inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, durationMs: 0,
      releaseTag: null, branchName: null, prUrl: null, errorMessage: null, startedAt: now, finishedAt: null,
    };
    this.db.insertRun(run);
    for (const st of PIPELINE_STAGES) {
      this.db.upsertStageRun({ id: crypto.randomUUID(), runId: run.id, stageId: st.id, status: 'pending', summary: null, commitSha: null, artifactFiles: [], startedAt: null, finishedAt: null });
    }
    this.db.updateProject(projectId, { status: 'queued', latestRunId: run.id, updatedAt: now });
    this.recordAudit(run, 'run_enqueued', 'S1_PRD_STACK', triggeredBy, `发起迭代 v${iterationNo}${changeRequest ? '（增量变更）' : ''}，已进入云端并发调度队列`, { sandboxMode: project.sandboxMode });
    this.emitStream('run_updated', projectId, run.id, { status: 'queued', iterationNo });
    this.scheduleExecution(run.id, 'S1_PRD_STACK', null);
    return this.db.getRun(run.id)!;
  }

  resumeRun(runId: string, actor = 'human-operator'): RunRecord {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    if (this.activeExecutions.has(runId)) return run;
    if (!['interrupted', 'failed', 'cancelled'].includes(run.status)) throw new Error(`当前状态 (${run.status}) 不可断点续跑`);
    const project = this.db.getProject(run.projectId);
    if (project) {
      try { fs.rmSync(path.join(project.workspacePath, '.pipeline/s5-eval-cache.json'), { force: true }); } catch { /* non-fatal */ }
    }
    let resumeStage: StageId = run.currentStage;
    if (project && (run.currentStage === 'S5_STAGE_VERIFY' || run.currentStage === 'S6_DEPLOY_VERIFY')) {
      const activeTasks = loadNormalizedTaskSlicesOptional(project.workspacePath);
      if (activeTasks.length > 0 && hasUnfinishedS4FullGateProgress(project.workspacePath, run.id, run.iterationNo, activeTasks)) {
        resumeStage = 'S4_BUILD_HEAL';
        const s5Rec = this.db.listStageRuns(runId).find((s) => s.stageId === 'S5_STAGE_VERIFY');
        if (s5Rec && s5Rec.status !== 'pending') {
          this.db.upsertStageRun({ ...s5Rec, status: 'pending', summary: null, startedAt: null, finishedAt: null });
        }
        this.appendLiveLog(
          run,
          'S4_BUILD_HEAL',
          'system:pipeline',
          'stdout',
          'ⓘ 检测到前序 S4 切片尚未完成全量构建与验收测试收敛，已自动回退至 S4 先行修复基线后再进入 S5 验收\n',
          project.workspacePath,
        );
      }
    }
    this.db.updateRun(runId, {
      status: 'queued', currentStage: resumeStage, errorMessage: null, finishedAt: null,
      ...(project ? { maxBudgetUsd: Math.max(run.maxBudgetUsd, project.maxBudgetUsd), maxRepairAttempts: project.maxRepairAttempts } : {}),
    });
    this.reconcileOrphanPendingGates(this.db.getRun(runId)!);
    this.db.updateProject(run.projectId, { status: 'queued', latestRunId: runId });
    this.recordAudit(run, 'run_resumed', resumeStage, actor, `从断点阶段 ${resumeStage} 恢复执行`, {});
    this.emitStream('run_updated', run.projectId, runId, { status: 'queued', currentStage: resumeStage });
    this.scheduleExecution(runId, resumeStage, null);
    return this.db.getRun(runId)!;
  }

  cancelRun(runId: string, reason?: string, actor = 'human-operator'): RunRecord {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    this.queue.removeQueued(runId);
    this.abortControllers.get(runId)?.abort();
    void this.previewManager?.stopPreview(runId);
    const msg = reason?.trim() || '用户手动中止运行', finishedAt = new Date().toISOString();
    this.markActiveRunningStages(run, 'blocked', msg);
    this.db.updateRun(runId, { status: 'cancelled', errorMessage: msg, finishedAt });
    this.reconcileOrphanPendingGates(this.db.getRun(runId)!);
    this.db.updateProject(run.projectId, { status: 'cancelled', updatedAt: finishedAt });
    this.recordAudit(run, 'run_cancelled', run.currentStage, actor, msg, {});
    this.emitStream('run_updated', run.projectId, runId, { status: 'cancelled', errorMessage: msg });
    return this.db.getRun(runId)!;
  }

  resolveGate(gateId: string, action: GateAction, note?: string, actor = 'human-reviewer'): GateRecord {
    const gate = this.db.getGate(gateId);
    if (!gate) throw new Error(`Gate not found: ${gateId}`);
    if (gate.status !== 'pending') throw new Error(`Gate ${gateId} already resolved (${gate.status})`);
    const run = this.db.getRun(gate.runId);
    if (!run) throw new Error(`Run not found: ${gate.runId}`);
    const project = this.db.getProject(run.projectId)!;
    const syncedRun = this.reconcileRunLimitsWithProject(run, project, 'ceiling_sync');

    const cleanNote = note?.trim() || null;
    const targetStatus = action === 'approve' ? 'approved' : action === 'changes_requested' ? 'changes_requested' : 'rejected';
    const updatedGate = this.db.resolveGate(gateId, targetStatus, cleanNote, actor)!;
    for (const other of this.db.listGates(run.id)) {
      if (other.status === 'pending' && other.id !== gateId) {
        this.db.resolveGate(other.id, 'rejected', '已随当前卡点决策一并归档历史残留卡点', 'orchestrator');
      }
    }
    if (this.activeExecutions.has(run.id)) {
      this.queue.removeQueued(run.id);
      this.abortControllers.get(run.id)?.abort();
    }
    void this.previewManager?.stopPreview(run.id);
    this.recordAudit(syncedRun, 'gate_resolved', gate.stageId, actor, `人工卡点「${gate.title}」决策：${targetStatus}${cleanNote ? ` — 批注：${cleanNote}` : ''}`, { gateId, action, note: cleanNote });
    if (gate.gateKey === 'GATE_1_SPEC' && (action === 'approve' || action === 'changes_requested')) {
      try {
        const session = loadIdeationSession(project.workspacePath);
        const activeCand = session?.candidates.find((c) => c.id === session.activeSelectedId) ?? null;
        const extracted = extractTasteRulesFromGateFeedback(cleanNote ?? '', action, action === 'approve' && activeCand ? { polarity: activeCand.polarity, displayFont: activeCand.displayFontId, heroComposition: activeCand.heroComposition } : undefined);
        mergeTasteRulesIntoProfile(this.db, extracted, this.db.getDataDir());
      } catch { /* non-fatal taste memory */ }
    }
    const stageName = (sid: StageId) => PIPELINE_STAGES.find((s) => s.id === sid)?.label ?? sid;
    const explicitArchPivot = Boolean(cleanNote && /\[ARCHITECTURAL_PIVOT\]/i.test(cleanNote));
    const wantsS3Rewind = action === 'changes_requested'
      && (gate.stageId === 'S4_BUILD_HEAL' || gate.stageId === 'S5_STAGE_VERIFY')
      && (gate.gateKey === 'GATE_LOOP_GUARD' || gate.gateKey === 'GATE_CIRCUIT_BREAKER')
      && !explicitArchPivot
      && (Boolean(gate.description && /(?:tests\/[^\s:：]+|acceptance\.test|测试锁|锁定(?:验收)?(?:测试|剧本)|变异测试|MUTATION_TEST_EFFECTIVENESS|只读.*文件|L1_SECURITY:[^\n]*tests\/)/i.test(gate.description))
        || Boolean(cleanNote && /\[REWIND_S3\]|回退\s*s3|(?:修正|修订|重写)[^\n]{0,28}(?:测试|剧本)|测试锁|锁定(?:验收)?(?:测试|剧本)|变异测试|MUTATION_TEST_EFFECTIVENESS|acceptance\.test|只读.*文件|motion-kit/i.test(cleanNote)));
    const plannedRewindStage: StageId = gate.gateKey === 'GATE_2_RELEASE' ? 'S4_BUILD_HEAL' : wantsS3Rewind ? 'S3_TASKS_TESTS' : gate.stageId;
    const actionLabel = action === 'approve'
      ? '确认放行，继续推进后续阶段'
      : action === 'changes_requested'
        ? (plannedRewindStage !== gate.stageId
          ? `提交修订意见，正在回退至「${stageName(plannedRewindStage)}」重新校准并续跑`
          : '提交修订意见，在当前阶段重新生成')
        : '终止运行';
    this.appendLiveLog(syncedRun, gate.stageId, 'system:pipeline', 'stdout', `▶ 人工卡点「${gate.title}」已${actionLabel}${cleanNote ? `（批注：${cleanNote}）` : ''}\n`, project.workspacePath);
    this.emitStream('gate_resolved', run.projectId, run.id, { gate: updatedGate });

    if (action === 'reject') {
      this.db.updateRun(run.id, { status: 'cancelled', errorMessage: cleanNote ? `人工终止 (${actor})：${cleanNote}` : '人工卡点拒绝放行，流水线已终止', finishedAt: new Date().toISOString() });
      this.db.updateProject(run.projectId, { status: 'cancelled' });
      this.emitStream('run_updated', run.projectId, run.id, { status: 'cancelled' });
      return updatedGate;
    }

    if (gate.gateKey !== 'GATE_BUDGET_EXCEEDED') {
      try { fs.rmSync(path.join(project.workspacePath, '.pipeline/s5-eval-cache.json'), { force: true }); } catch { /* non-fatal */ }
    }

    if (action === 'changes_requested') {
      if (explicitArchPivot) {
        try {
          restoreFilesFromHead(project.workspacePath, ['.', ':(exclude).pipeline']);
          this.wsStore.invalidateWorkspaceView(project.workspacePath);
        } catch { /* non-fatal */ }
      }
      const fbPath = path.join(project.workspacePath, '.pipeline/human-feedback.md');
      fs.mkdirSync(path.dirname(fbPath), { recursive: true });
      fs.appendFileSync(fbPath, `\n## [${new Date().toISOString()}] ${actor} · Gate ${gate.gateKey} (${gate.stageId})\n${cleanNote ?? '请根据规范修订当前阶段产物'}\n`, 'utf8');
      if (cleanNote) { try { recordProjectLesson(project.workspacePath, { category: 'gate_feedback', title: `人工卡点退回规范 (${gate.gateKey})`, rule: cleanNote, source: actor }); } catch { /* non-fatal */ } }

      const rewindStage: StageId = plannedRewindStage;
      if (rewindStage === 'S4_BUILD_HEAL' || rewindStage === 'S3_TASKS_TESTS') clearS4Progress(project.workspacePath);
      this.db.updateRun(run.id, { status: 'queued', currentStage: rewindStage, errorMessage: null });
      this.db.updateProject(run.projectId, { status: 'queued' });
      this.emitStream('run_updated', run.projectId, run.id, { status: 'queued', currentStage: rewindStage });
      this.scheduleExecution(run.id, rewindStage, cleanNote);
      return updatedGate;
    }

    let nextStage: StageId | null;
    let effectiveBudgetOverride: number | undefined;
    if (gate.gateKey === 'GATE_BUDGET_EXCEEDED') {
      const baseBudget = Math.max(syncedRun.maxBudgetUsd, project.maxBudgetUsd);
      const effectiveBudget = baseBudget > syncedRun.estimatedCostUsd
        ? baseBudget
        : Number((syncedRun.estimatedCostUsd + Math.max(5, project.maxBudgetUsd * 0.5)).toFixed(2));
      effectiveBudgetOverride = effectiveBudget;
      this.db.updateRun(run.id, { maxBudgetUsd: effectiveBudget, maxRepairAttempts: project.maxRepairAttempts, errorMessage: null });
      if (effectiveBudget > baseBudget) {
        this.recordAudit(syncedRun, 'budget_headroom_granted', gate.stageId, actor, `人工放行预算熔断，已自动为本轮运行扩容至 $${effectiveBudget.toFixed(2)}（当前累计成本 $${syncedRun.estimatedCostUsd.toFixed(4)}）`, { previousBudgetUsd: baseBudget, effectiveBudgetUsd: effectiveBudget });
      }
      const stageRecord = this.db.listStageRuns(run.id).find((s) => s.stageId === gate.stageId);
      if (stageRecord?.status === 'completed') {
        const stageMeta = PIPELINE_STAGES.find((s) => s.id === gate.stageId);
        const gateSpec = stageMeta?.gateAfter;
        const alreadyApproved = gateSpec
          ? this.db.listGates(run.id).some((g) => g.gateKey === gateSpec.id && g.stageId === gate.stageId && g.status === 'approved')
          : false;
        if (gateSpec && this.isGateRequiredByProject(project, gateSpec.id) && !alreadyApproved) {
          this.pauseAtGate(this.db.getRun(run.id)!, gate.stageId, gateSpec.id, gateSpec.title, gateSpec.description);
          return updatedGate;
        }
        nextStage = this.getNextStage(gate.stageId);
      } else {
        nextStage = gate.stageId;
      }
    } else {
      const resumeSame = ['GATE_CIRCUIT_BREAKER', 'GATE_LOOP_GUARD', 'GATE_FREEZE_WINDOW', 'GATE_DESTRUCTIVE_SQL'].includes(gate.gateKey);
      const gateOrder = PIPELINE_STAGES.findIndex((s) => s.id === gate.stageId);
      const runOrder = PIPELINE_STAGES.findIndex((s) => s.id === syncedRun.currentStage);
      nextStage = resumeSame
        ? (runOrder > gateOrder && gateOrder >= 0 ? syncedRun.currentStage : gate.stageId)
        : this.getNextStage(gate.stageId);
    }

    if (!nextStage) {
      this.finalizeCompletedRun(run.id);
      return updatedGate;
    }
    this.db.updateRun(run.id, { status: 'queued', currentStage: nextStage, errorMessage: null });
    this.db.updateProject(run.projectId, { status: 'queued' });
    this.emitStream('run_updated', run.projectId, run.id, {
      status: 'queued', currentStage: nextStage,
      ...(effectiveBudgetOverride !== undefined ? { maxBudgetUsd: effectiveBudgetOverride } : {}),
    });
    this.scheduleExecution(run.id, nextStage, cleanNote);
    return updatedGate;
  }

  async waitForRunIdle(runId: string): Promise<void> { await this.activeExecutions.get(runId); }

  getRunDetail(runId: string): RunDetail | null {
    const rawRun = this.db.getRun(runId);
    if (!rawRun) return null;
    const project = this.db.getProject(rawRun.projectId);
    if (!project) return null;
    const run = this.reconcileRunLimitsWithProject(rawRun, project, 'ceiling_sync');
    const ws = project.workspacePath;
    const stages = this.db.listStageRuns(runId).map((s) =>
      s.status !== 'running' ? s : run.status === 'failed' ? { ...s, status: 'failed' as const } : (run.status === 'cancelled' || run.status === 'interrupted') ? { ...s, status: 'blocked' as const } : s
    );
    const cachedWs = this.wsStore.getCachedWorkspaceView(ws);
    const repairs = this.db.listRepairAttempts(runId);
    const qualityScorecard = readJsonFileSafe<QualityScorecard>(ws, '.pipeline/quality-report.json');
    const codeReviewReport = readJsonFileSafe<CodeReviewReport>(ws, '.pipeline/code-review.json');
    const verificationReport = readJsonFileSafe<RuntimeVerificationReport>(ws, '.pipeline/verification-report.json');

    const gates = this.reconcileOrphanPendingGates(run);
    const pendingGate = run.status === 'waiting_gate'
      ? ([...gates].reverse().find((g) => g.status === 'pending') ?? null)
      : null;
    const screenshots = this.wsStore.listScreenshots(ws);
    return {
      project, run, runs: this.db.listRunsForProject(project.id), stages,
      gates, repairs, events: this.db.listAuditEvents(runId),
      gitCommits: cachedWs.gitCommits, artifacts: this.wsStore.listPipelineArtifacts(ws), workspaceFiles: cachedWs.workspaceFiles,
      secretKeys: listProjectSecretKeys(ws), qualityScorecard, codeReviewReport, verificationReport,
      screenshots, releaseTags: cachedWs.releaseTags,
      incidents: this.db.listIncidentsForProject(project.id),
      watchdogStatus: this.watchdogStatusProvider?.(project.id) ?? null,
      lessons: listProjectLessons(ws), featureFlags: listFeatureFlags(ws),
      livePreview: this.previewManager?.getStatus(runId) ?? null,
      designSpec: loadDesignSpec(ws), hasDesignPrototype: hasDesignPrototype(ws), designRefs: listDesignReferences(ws),
      designVariants: loadDesignVariantsManifest(ws),
      gateDigest: buildGateReviewDigest(
        ws, project.requirement, this.resolveProjectProfile(project).targetType,
        verificationReport, qualityScorecard, codeReviewReport, repairs.length,
        { pendingGate, screenshots, workspaceFiles: cachedWs.workspaceFiles.map((f) => f.path) },
      ),
    };
  }

  // --- Internal Execution Engine ---
  private scheduleExecution(runId: string, fromStage: StageId, feedback: string | null): void {
    const controller = new AbortController();
    this.abortControllers.set(runId, controller);
    const projectId = this.db.getRun(runId)?.projectId ?? runId;
    const { promise } = this.queue.enqueue(runId, async () => {
      if (controller.signal.aborted) return;
      try {
        await this.executeFromStage(runId, fromStage, feedback, controller.signal);
      } catch (err) {
        const run = this.db.getRun(runId);
        if (!run) return;
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        if (controller.signal.aborted || msg === 'RUN_CANCELLED') return;
        const rawStack = err instanceof Error && typeof err.stack === 'string' ? err.stack : '';
        const frameMatch = rawStack.match(/(?:^|\s|\()([^\s()]*?(?:src|dist\/server)\/[^\s():]+:\d+:\d+)/);
        const stackLoc = frameMatch?.[1]
          ? redactSecrets(frameMatch[1].replace(/^.*?((?:src|dist\/server)\/)/, '$1'))
          : null;
        this.markActiveRunningStages(run, 'failed', msg);
        this.db.updateRun(runId, { status: 'failed', errorMessage: msg, finishedAt: new Date().toISOString() });
        this.db.updateProject(run.projectId, { status: 'failed' });
        this.recordAudit(
          run,
          'run_failed',
          run.currentStage,
          'orchestrator',
          `流水线异常终止：${msg}`,
          { error: msg, ...(stackLoc ? { location: stackLoc } : {}) }
        );
        this.appendLiveLog(
          run,
          run.currentStage,
          'system:pipeline',
          'stderr',
          `✕ 流水线内部异常：${msg}${stackLoc ? ` (${stackLoc})` : ''}\n`
        );
        this.emitStream('run_updated', run.projectId, runId, { status: 'failed', errorMessage: msg });
        void this.notify(run, 'run_failed', '流水线执行失败', msg);
      } finally {
        await this.wsStore.flushRunLogWrites(runId);
        this.activeExecutions.delete(runId);
        this.abortControllers.delete(runId);
        this.wsStore.pruneLiveLogsMemory((id) => this.activeExecutions.has(id));
      }
    }, projectId);
    this.activeExecutions.set(runId, promise);
  }

  private async executeFromStage(runId: string, startStage: StageId, initialFeedback: string | null, signal: AbortSignal): Promise<void> {
    const startIdx = PIPELINE_STAGES.findIndex((s) => s.id === startStage);
    if (startIdx < 0) throw new Error(`Invalid stage: ${startStage}`);
    let feedback = initialFeedback;

    for (let i = startIdx; i < PIPELINE_STAGES.length; i++) {
      if (signal.aborted) return;
      const stageMeta = PIPELINE_STAGES[i]!;
      const { run, project } = this.requireRunAndProject(runId);
      await ensureGitRepoAsync(project.workspacePath);
      this.db.updateRun(runId, { currentStage: stageMeta.id, status: 'running' });
      this.reconcileOrphanPendingGates(this.db.getRun(runId)!);
      this.db.updateProject(project.id, { status: 'running' });
      this.emitStream('run_updated', project.id, runId, { status: 'running', currentStage: stageMeta.id });
      const stageStartMs = Date.now(), stageStartIso = new Date(stageStartMs).toISOString();
      this.upsertStage(run, { stageId: stageMeta.id, status: 'running', summary: `正在执行 ${stageMeta.label}...`, commitSha: null, artifactFiles: [], startedAt: stageStartIso, finishedAt: null });
      this.recordAudit(run, 'stage_started', stageMeta.id, 'orchestrator', `进入阶段 ${stageMeta.order}/6：${stageMeta.label}`, { runnerId: project.runnerId, sandboxMode: project.sandboxMode, iterationNo: run.iterationNo });

      let outcome: StageOutcome;
      try {
        outcome = await this.dispatchStage(project, run, stageMeta.id, feedback, signal);
      } catch (err) {
        this.db.addRunUsage(runId, { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, durationMs: Date.now() - stageStartMs });
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        this.upsertStage(run, { stageId: stageMeta.id, status: signal.aborted || msg === 'RUN_CANCELLED' ? 'blocked' : 'failed', summary: msg.slice(0, 240), commitSha: null, artifactFiles: [], startedAt: stageStartIso, finishedAt: new Date().toISOString() });
        throw err;
      }
      feedback = null;
      const elapsedMs = Date.now() - stageStartMs;
      this.db.addRunUsage(runId, { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, durationMs: elapsedMs });
      if (signal.aborted || outcome.pausedForGate) { await this.wsStore.flushRunLogWrites(runId); this.wsStore.invalidateWorkspaceView(project.workspacePath); return; }

      await this.wsStore.flushRunLogWrites(runId);
      const commitSha = await commitAllAsync(project.workspacePath, `chore(pipeline): v${run.iterationNo} ${stageMeta.id} — ${outcome.summary.slice(0, 68)}`);
      this.wsStore.invalidateWorkspaceView(project.workspacePath);
      this.upsertStage(run, { stageId: stageMeta.id, status: 'completed', summary: outcome.summary, commitSha, artifactFiles: outcome.artifacts, startedAt: stageStartIso, finishedAt: new Date().toISOString() });
      this.recordAudit(run, 'stage_completed', stageMeta.id, 'orchestrator', `完成阶段 ${stageMeta.label}（${(elapsedMs / 1000).toFixed(2)}s, Commit: ${commitSha?.slice(0, 7) ?? 'none'}）`, { summary: outcome.summary, commitSha, elapsedMs, artifacts: outcome.artifacts });

      const latestProject = this.db.getProject(project.id) ?? project;
      const updatedRun = this.reconcileRunLimitsWithProject(this.db.getRun(runId)!, latestProject, 'ceiling_sync');
      if (updatedRun.estimatedCostUsd > updatedRun.maxBudgetUsd) {
        this.pauseAtGate(updatedRun, stageMeta.id, 'GATE_BUDGET_EXCEEDED', `成本预算熔断：当前 $${updatedRun.estimatedCostUsd.toFixed(4)} 超出上限 $${updatedRun.maxBudgetUsd.toFixed(2)}`, '为防止异常循环烧毁预算，流水线已自动暂停。确认可继续放行或直接终止。');
        return;
      }
      const gateSpec = stageMeta.gateAfter;
      if (gateSpec && this.isGateRequiredByProject(latestProject, gateSpec.id)) { this.pauseAtGate(updatedRun, stageMeta.id, gateSpec.id, gateSpec.title, gateSpec.description); return; }
    }

    this.finalizeCompletedRun(runId);
  }

  private finalizeCompletedRun(runId: string): void {
    const doneRun = this.db.getRun(runId)!, finishedAt = new Date().toISOString();
    this.db.updateRun(runId, { status: 'completed', finishedAt });
    this.db.updateProject(doneRun.projectId, { status: 'completed', updatedAt: finishedAt });
    const linked = this.db.findIncidentByHotfixRunId(runId);
    if (linked && linked.status !== 'resolved') {
      const resolved = this.db.updateIncident(linked.id, { status: 'resolved', resolvedAt: finishedAt })!;
      this.recordAudit(doneRun, 'incident_resolved', 'S6_DEPLOY_VERIFY', 'auto-hotfix', `热修版本 ${doneRun.releaseTag ?? `v${doneRun.iterationNo}`} 验证上线，线上事故「${linked.title}」已自动闭环`, { incidentId: linked.id, releaseTag: doneRun.releaseTag });
      this.emitStream('incident_updated', doneRun.projectId, runId, { incident: resolved });
    }
    this.recordAudit(doneRun, 'run_completed', 'S6_DEPLOY_VERIFY', 'orchestrator', `迭代 v${doneRun.iterationNo} 全部 6 个阶段完成，已发布、验证并留痕。`, { releaseTag: doneRun.releaseTag });
    this.emitStream('run_updated', doneRun.projectId, runId, { status: 'completed', finishedAt });
    void this.notify(doneRun, 'run_completed', '软件交付完成', `迭代 v${doneRun.iterationNo} 全部门禁通过，Release Tag: ${doneRun.releaseTag ?? 'none'}`);
  }

  private isGateRequiredByProject(project: ProjectRecord, gateKey: string): boolean {
    if (gateKey === 'GATE_0_PRD') return project.requirePrdGate;
    if (gateKey === 'GATE_1_SPEC') return project.requireGate1;
    if (gateKey === 'GATE_1B_TESTS') return project.requireTestGate;
    if (gateKey === 'GATE_2_RELEASE') return project.requireGate2;
    return false;
  }

  private reconcileRunLimitsWithProject(run: RunRecord, project: ProjectRecord, mode: 'explicit_save' | 'ceiling_sync'): RunRecord {
    if (run.status === 'completed') return run;
    const nextBudget = mode === 'explicit_save' ? project.maxBudgetUsd : Math.max(run.maxBudgetUsd, project.maxBudgetUsd);
    const nextRepairs = project.maxRepairAttempts;
    if (nextBudget === run.maxBudgetUsd && nextRepairs === run.maxRepairAttempts) return run;
    this.db.updateRun(run.id, { maxBudgetUsd: nextBudget, maxRepairAttempts: nextRepairs });
    return this.db.getRun(run.id)!;
  }

  private dispatchStage(project: ProjectRecord, run: RunRecord, stageId: StageId, humanFeedback: string | null, signal: AbortSignal): Promise<StageOutcome> {
    const profile = this.resolveProjectProfile(project);
    switch (stageId) {
      case 'S1_PRD_STACK': return runS1PrdStack(this.host, project, run, humanFeedback, signal);
      case 'S2_ARCH_DB': return runS2ArchDesign(this.host, project, run, profile, humanFeedback, signal);
      case 'S3_TASKS_TESTS': return runS3TasksAndTests(this.host, project, run, profile, humanFeedback, signal);
      case 'S4_BUILD_HEAL': return runBuildAndSelfHealStage(this.host, project, run, profile, humanFeedback, signal);
      case 'S5_STAGE_VERIFY': return runS5StageVerify(this.host, project, run, profile, humanFeedback, signal);
      case 'S6_DEPLOY_VERIFY': return runS6DeployVerify(this.host, project, run, profile, humanFeedback, signal);
    }
  }

  private async invokeRunner(project: ProjectRecord, run: RunRecord, ctx: Omit<AgentTaskContext, 'iterationNo' | 'changeRequest' | 'onLog'>): Promise<AgentTaskResult> {
    const liveProject = this.db.getProject(project.id) ?? project;
    const requestedId = ctx.runnerOverrideId?.trim() || liveProject.runnerId;
    const overrideRunner = ctx.runnerOverrideId ? this.runners.get(requestedId) : null;
    const runner = overrideRunner?.info.available ? overrideRunner : this.runners.get(liveProject.runnerId);
    const activeRunnerId = runner.info.id;
    const res = await runner.runTask({
      ...ctx, stackPreferences: ctx.stackPreferences ?? liveProject.stackPreferences ?? null,
      iterationNo: run.iterationNo, changeRequest: run.changeRequest,
      onLog: (chunk, stream) => this.appendLiveLog(run, ctx.stageId, `${activeRunnerId}:${ctx.role}`, stream, chunk, liveProject.workspacePath),
    });
    this.wsStore.invalidateWorkspaceView(liveProject.workspacePath);
    if (res.rawOutput && runner.info.kind === 'builtin') this.appendLiveLog(run, ctx.stageId, `${activeRunnerId}:${ctx.role}`, 'stdout', `${res.summary}\n`, liveProject.workspacePath);
    if (res.usage) {
      this.db.addRunUsage(run.id, { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, estimatedCostUsd: res.usage.estimatedCostUsd, durationMs: 0 });
      this.db.addStageRunUsage(run.id, ctx.stageId, res.usage);
    }
    return res;
  }

  private async runProfileCommand(project: ProjectRecord, run: RunRecord, stageId: StageId, label: string, command: string, signal?: AbortSignal): Promise<{ ok: boolean; output: string }> {
    const liveProject = this.db.getProject(project.id) ?? project;
    const rawEnv = { ...loadProjectEnv(liveProject.workspacePath), ...buildFeatureFlagEnv(liveProject.workspacePath) };
    const isNodeTestOrE2e =
      (label === 'acceptance-test' || label === 'red-light-probe' || label === 'e2e-smoke' || label === 'test') &&
      (/\b(?:node|npm|pnpm|yarn|npx|tsx|vitest)\b/.test(command) || fs.existsSync(path.join(liveProject.workspacePath, 'package.json')));
    const runWithDiag = async () => {
      const diagFile = isNodeTestOrE2e && liveProject.sandboxMode === 'host' ? createNodeDiagCaptureFile() : null;
      const env = isNodeTestOrE2e
        ? withNodeTestDiagnosticOptions(diagFile ? { ...rawEnv, FF_NODE_DIAG_FILE: diagFile } : rawEnv)
        : rawEnv;
      const r = await runInSandbox({ mode: liveProject.sandboxMode, cwd: liveProject.workspacePath, command, env, timeoutMs: 60_000, signal, dockerImage: liveProject.sandboxImage ?? resolveDefaultSandboxImage(liveProject.workspacePath, liveProject.stackPreferences?.backendFramework), onLog });
      return { ...r, output: consumeNodeDiagCapture(diagFile, r.output) };
    };
    const onLog = (chunk: string, stream: 'stdout' | 'stderr') => this.appendLiveLog(run, stageId, `cmd:${label}`, stream, chunk, liveProject.workspacePath);
    this.appendLiveLog(run, stageId, `cmd:${label}`, 'stdout', `$ ${command}\n`, liveProject.workspacePath);
    let result = await runWithDiag();
    if (!result.ok && isLikelyTransientFlake(result.output) && !signal?.aborted) {
      this.recordAudit(run, 'flake_retry', stageId, 'anti-loop-guard', `检测到疑似环境瞬态抖动 (${label})，300ms 后自动重试一次以防假性修复循环`, {});
      await new Promise((r) => setTimeout(r, 300));
      result = await runWithDiag();
    }
    if (result.ok && label === 'acceptance-test' && !loadBrownfieldBaseline(liveProject.workspacePath)?.isBrownfield) {
      const vacuous = detectVacuousSkippedAcceptanceOutput(result.output);
      if (vacuous.vacuous) {
        this.appendLiveLog(run, stageId, `cmd:${label}`, 'stderr', `✕ ${vacuous.reason}\n`, liveProject.workspacePath);
        result = { ...result, ok: false, output: `${vacuous.reason}\n${result.output}` };
      }
    }
    this.recordAudit(run, result.ok ? 'command_passed' : 'command_failed', stageId, `gate-runner(${result.modeUsed})`, `[${result.ok ? 'PASS' : 'FAIL'}] ${label}: ${command}`, { output: result.output.slice(0, 1200) });
    return { ok: result.ok, output: result.output };
  }

  private resolveBrownfieldContext(project: ProjectRecord, profile: StackProfile): BrownfieldExecContext {
    const liveProject = this.db.getProject(project.id) ?? project;
    const baseline = loadBrownfieldBaseline(liveProject.workspacePath);
    const isBrownfield = Boolean(baseline?.isBrownfield);
    return {
      isBrownfield,
      changedFilesOnly: isBrownfield ? getChangedFilesSinceBase(liveProject.workspacePath, baseline?.baseCommitSha ?? null) : null,
      commands: resolveEffectiveCommands({ workspacePath: liveProject.workspacePath, profile, customCommands: liveProject.customCommands, isBrownfield }),
    };
  }

  private requireRunAndProject(runId: string): { run: RunRecord; project: ProjectRecord } {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);
    return { run, project };
  }

  private assertRequiredFiles(ws: string, rels: string[], ctx?: { runnerId?: string; rawOutput?: string }): void {
    for (const rel of rels) {
      if (fs.existsSync(path.join(ws, rel))) continue;
      const first = ctx?.rawOutput?.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 160);
      throw new Error(`阶段契约缺失必要产物：${rel}${ctx?.runnerId ? `（当前引擎 ${ctx.runnerId} 未在工作区写出该文件${first ? `；输出摘要：${first}` : ''}）` : ''}`);
    }
  }

  private markActiveRunningStages(run: RunRecord, nextStatus: 'failed' | 'blocked', summary: string): void {
    const now = new Date().toISOString();
    for (const st of this.db.listStageRuns(run.id)) {
      if (st.status === 'running') this.upsertStage(run, { stageId: st.stageId, status: nextStatus, summary: summary.slice(0, 240), commitSha: st.commitSha, artifactFiles: st.artifactFiles, startedAt: st.startedAt, finishedAt: now });
    }
  }

  private pauseAtGate(run: RunRecord, stageId: StageId, gateKey: string, title: string, description: string): void {
    for (const prev of this.db.listGates(run.id)) {
      if (prev.status === 'pending') {
        this.db.resolveGate(prev.id, 'rejected', '已被新卡点取代，自动归档历史残留卡点', 'orchestrator');
      }
    }
    const gate: GateRecord = { id: crypto.randomUUID(), runId: run.id, stageId, gateKey, title, description: redactSecrets(description), status: 'pending', reviewerNote: null, resolvedBy: null, createdAt: new Date().toISOString(), resolvedAt: null };
    this.db.insertGate(gate);
    this.db.updateRun(run.id, { status: 'waiting_gate', currentStage: stageId });
    this.db.updateProject(run.projectId, { status: 'waiting_gate' });
    this.recordAudit(run, 'gate_paused', stageId, 'orchestrator', `流水线暂停，等待人工确认：${title}`, { gateId: gate.id, gateKey });
    this.appendLiveLog(run, stageId, 'system:pipeline', gateKey.includes('LOOP') || gateKey.includes('CIRCUIT') || gateKey.includes('BUDGET') ? 'stderr' : 'stdout', `⏸ 等待人工审阅确认：${title}\n`);
    this.emitStream('gate_created', run.projectId, run.id, { gate });
    this.emitStream('run_updated', run.projectId, run.id, { status: 'waiting_gate', currentStage: stageId });
    void this.notify(run, gateKey === 'GATE_LOOP_GUARD' ? 'loop_stopped' : 'gate_paused', title, description);
  }

  private async notify(run: RunRecord, event: NotificationPayload['event'], title: string, summary: string): Promise<void> {
    const project = this.db.getProject(run.projectId);
    if (!project) return;
    const res = await sendWebhookNotification(project.webhookUrl, { event, projectName: project.name, projectId: project.id, runId: run.id, iterationNo: run.iterationNo, title, summary, timestamp: new Date().toISOString() });
    if (res.sent) this.recordAudit(run, 'webhook_notified', run.currentStage, 'notifier', `已发送无人值守告警通知：${title}`, { event, status: res.status });
  }

  private upsertStage(run: RunRecord, stage: Omit<StageRunRecord, 'id' | 'runId'>): void {
    this.db.upsertStageRun({ id: crypto.randomUUID(), runId: run.id, ...stage });
    this.emitStream('stage_updated', run.projectId, run.id, { stage });
  }

  private recordAudit(run: RunRecord, eventType: string, stageId: StageId | null, actor: string, message: string, payload: Record<string, unknown>, workspacePath?: string): void {
    const event: AuditEventRecord = { id: crypto.randomUUID(), runId: run.id, projectId: run.projectId, eventType, stageId, actor, message: redactSecrets(message), payload: redactObject(payload), createdAt: new Date().toISOString() };
    this.db.insertAuditEvent(event);
    const ws = workspacePath ?? this.db.getProject(run.projectId)?.workspacePath;
    if (ws) this.wsStore.enqueueAsyncFileAppend(run.id, path.join(ws, '.pipeline/run-log.jsonl'), `${JSON.stringify(event)}\n`, 8 * 1024 * 1024);
    this.emitStream('audit_event', run.projectId, run.id, { event });
  }

  private appendLiveLog(run: RunRecord, stageId: StageId, source: string, stream: 'stdout' | 'stderr', rawText: string, workspacePath?: string): void {
    const ws = workspacePath ?? this.db.getProject(run.projectId)?.workspacePath;
    const entry = this.wsStore.appendLiveLog(run, stageId, source, stream, rawText, ws);
    if (entry) this.emitStream('log_chunk', run.projectId, run.id, { entry });
  }

  private emitStream(type: PipelineStreamEvent['type'], projectId: string, runId: string, data: Record<string, unknown>): void {
    this.emit('stream', { type, projectId, runId, timestamp: new Date().toISOString(), data } as PipelineStreamEvent);
  }

  private resolveProjectProfile(project: ProjectRecord): StackProfile {
    return (project.resolvedProfileId ? getProfileById(project.resolvedProfileId) : null) ?? recommendProfile(project.requirement, project.requestedProfileId).profile;
  }

  private loadTaskSlices(ws: string): TaskSlice[] {
    return loadNormalizedTaskSlices(ws);
  }

  private loadTestLock(ws: string): TestLockManifest {
    const parsed = readJsonFileSafe<TestLockManifest>(ws, '.pipeline/test-lock.json');
    if (!parsed) throw new Error('Missing .pipeline/test-lock.json from S3_TASKS_TESTS');
    return parsed;
  }

  private getNextStage(current: StageId): StageId | null {
    const idx = PIPELINE_STAGES.findIndex((s) => s.id === current);
    return idx >= 0 && idx + 1 < PIPELINE_STAGES.length ? PIPELINE_STAGES[idx + 1]!.id : null;
  }
}
