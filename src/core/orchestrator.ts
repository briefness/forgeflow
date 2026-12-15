import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ACCEPTANCE_SCENARIOS_FILE } from './acceptance-runner.js';
import {
  extractLiveWebsiteStyleDna,
  findFirstPublicHttpsReferenceUrl,
} from './aesthetic-intelligence.js';
import {
  captureBrownfieldBaseline,
  getChangedFilesSinceBase,
  hasExistingCodebase,
  loadBrownfieldBaseline,
  resolveEffectiveCommands,
  sanitizeCustomCommands,
  validateSandboxImage,
} from './brownfield.js';
import { buildCodeReviewReport, type CodeReviewReport } from './code-reviewer.js';
import { normalizeStackPreferences } from './profiles/framework-catalog.js';
import {
  DESIGN_PROTOTYPE_REL,
  attachVisualDnaToDesignSpec,
  ensureDesignArtifactsForS2,
  hasDesignPrototype,
  inspectPrototypeStaticIntegrity,
  listDesignReferences,
  loadDesignSpec,
  normalizeDesignMode,
  prepareSandboxedPrototypeHtml,
  promoteDesignPrototypeToPublic,
  readDesignFigmaSvgRaw,
  readDesignMarkdown,
  readDesignPrototypeHtml,
  readDesignReferenceBuffer,
  readDesignTokensCss,
  renderFigmaSvgForDirection,
  renderFigmaTokensForWorkspace,
  renderPrototypeHtmlForDirection,
  saveImportedDesignAssets,
  selectDesignDirectionForWorkspace,
  type DesignReferenceAsset,
  type DesignSpec,
  type DesignUploadInput,
} from './design-system.js';
import {
  captureAndCritiqueDesignPrototype,
  extractDesignVisualDnaWithVlm,
} from './visual-qa.js';
import {
  computeWorkspaceStateHash,
  extractSalientErrorExcerpt,
  hasGateLayerProgressed,
  isLikelyTransientFlake,
  normalizeErrorFingerprint,
  RepairLoopGuard,
  selectRepairStrategy,
} from './anti-loop.js';
import {
  executeDeployAdapter,
  normalizeDeployTarget,
  validateDeployEndpoint,
} from './deploy-adapter.js';
import type { ForgeFlowDB } from './db.js';
import {
  cloneRepository,
  cloneRepositoryAsync,
  commitAllAsync,
  computeTestLock,
  createReleaseTagAsync,
  ensureGitRepoAsync,
  getGitLog,
  getHeadCommitSha,
  getWorkingDiffAsync,
  listReleaseTags,
  listReleaseTagsAsync,
  pushBranchAndCreatePr,
  pushReleaseToRemoteAsync,
  restoreFilesFromHeadAsync,
  rollbackToTagAsync,
  validateRepoUrl,
  verifyTestLock,
  type TestLockManifest,
} from './git.js';
import { listProjectLessons, recordProjectLesson } from './lessons-memory.js';
import { scanDestructiveMigrations, type MigrationFinding } from './migration-guard.js';
import {
  normalizeMobileTestTarget,
  validateMobileDeviceEndpoint,
} from './mobile-verifier.js';
import { sendWebhookNotification, type NotificationPayload } from './notifier.js';
import type { LivePreviewInfo, LivePreviewManager } from './preview-manager.js';
import { getProfileById, recommendProfile } from './profiles/registry.js';
import type { StackProfile } from './profiles/types.js';
import { evaluateWorkspaceQuality, type QualityScorecard } from './quality-gate.js';
import {
  buildFeatureFlagEnv,
  evaluateFreezeWindow,
  listFeatureFlags,
} from './release-policy.js';
import { saveVisualBaselines } from './shadow-replay.js';
import {
  runRuntimeVerification,
  type RuntimeVerificationReport,
} from './runtime-verifier.js';
import { RunConcurrencyQueue, type QueueStatus } from './queue.js';
import { parsePrdUxExpansionSections } from './runners/cli-runner.js';
import type { RunnerRegistry } from './runners/registry.js';
import type { AgentTaskContext, AgentTaskResult } from './runners/types.js';
import { runInSandbox } from './sandbox.js';
import {
  buildSafeSubprocessEnv,
  isRealPathInsideRoot,
  listProjectSecretKeys,
  loadProjectEnv,
  redactObject,
  redactSecrets,
  scanWorkspaceSecurity,
  validateExternalHttpUrl,
} from './security.js';
import {
  PIPELINE_STAGES,
  type AuditEventRecord,
  type CreateProjectInput,
  type GateAction,
  type GateLayer,
  type GateRecord,
  type GateReviewDigest,
  type IncidentRecord,
  type IncidentSeverity,
  type IncidentSource,
  type LiveLogEntry,
  type PipelineStreamEvent,
  type ProjectRecord,
  type RepairAttemptRecord,
  type RunDetail,
  type RunRecord,
  type StageId,
  type StageRunRecord,
  type TaskSlice,
  type UpdateProjectInput,
  type WatchdogProjectStatus,
  type WorkspaceFileEntry,
} from './types.js';

const IGNORED_TREE_DIRS = new Set(['.git', 'node_modules', 'dist', 'data']);

function slugify(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = crypto.randomBytes(2).toString('hex');
  return ascii ? `${ascii}-${suffix}` : `app-${suffix}`;
}

const MAX_LIVE_LOG_RUN_BUCKETS = 32;
const WORKSPACE_VIEW_CACHE_TTL_MS = 1500;

interface CachedWorkspaceView {
  headSha: string | null;
  cachedAt: number;
  workspaceFiles: WorkspaceFileEntry[];
  gitCommits: ReturnType<typeof getGitLog>;
  releaseTags: string[];
}

export class PipelineOrchestrator extends EventEmitter {
  private readonly activeExecutions = new Map<string, Promise<void>>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly liveLogs = new Map<string, LiveLogEntry[]>();
  private readonly logWriteChains = new Map<string, Promise<void>>();
  private readonly workspaceViewCache = new Map<string, CachedWorkspaceView>();
  private readonly queue: RunConcurrencyQueue;
  private watchdogStatusProvider: ((projectId: string) => WatchdogProjectStatus | null) | null =
    null;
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
  }

  private invalidateWorkspaceView(workspacePath: string): void {
    this.workspaceViewCache.delete(path.resolve(workspacePath));
  }

  private getCachedWorkspaceView(workspacePath: string): CachedWorkspaceView {
    const key = path.resolve(workspacePath);
    const now = Date.now();
    const existing = this.workspaceViewCache.get(key);
    if (existing && now - existing.cachedAt < WORKSPACE_VIEW_CACHE_TTL_MS) {
      return existing;
    }

    const headSha = getHeadCommitSha(workspacePath);
    if (existing && headSha && existing.headSha === headSha && now - existing.cachedAt < 10_000) {
      return existing;
    }

    const fresh: CachedWorkspaceView = {
      headSha,
      cachedAt: now,
      workspaceFiles: this.listWorkspaceFiles(workspacePath),
      gitCommits: existing && headSha && existing.headSha === headSha ? existing.gitCommits : getGitLog(workspacePath),
      releaseTags: existing && headSha && existing.headSha === headSha ? existing.releaseTags : listReleaseTags(workspacePath),
    };
    this.workspaceViewCache.set(key, fresh);
    return fresh;
  }

  private pruneLiveLogsMemory(): void {
    while (this.liveLogs.size > MAX_LIVE_LOG_RUN_BUCKETS) {
      let victimId: string | undefined;
      for (const candidateId of this.liveLogs.keys()) {
        if (!this.activeExecutions.has(candidateId)) {
          victimId = candidateId;
          break;
        }
      }
      if (!victimId) break;
      this.liveLogs.delete(victimId);
    }
  }

  setWatchdogStatusProvider(fn: (projectId: string) => WatchdogProjectStatus | null): void {
    this.watchdogStatusProvider = fn;
  }

  setPreviewManager(pm: LivePreviewManager): void {
    this.previewManager = pm;
  }

  async startPreviewForRun(runId: string): Promise<LivePreviewInfo> {
    if (!this.previewManager) {
      throw new Error('实时预览管理器未初始化');
    }
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);
    const profile = this.resolveProjectProfile(project);
    const info = await this.previewManager.startPreview({
      runId,
      workspacePath: project.workspacePath,
      targetType: profile.targetType,
      boot: {
        startCommand: project.appStartCommand,
        healthPath: project.appHealthPath,
        sandboxMode: project.sandboxMode,
        dockerImage: project.sandboxImage,
      },
    });
    this.recordAudit(
      run,
      'live_preview_started',
      run.currentStage,
      'preview-manager',
      `已启动临时在线实时预览环境：${info.previewUrl}（有效期至 ${info.expiresAt}）`,
      { previewUrl: info.previewUrl, port: info.port }
    );
    return info;
  }

  async stopPreviewForRun(runId: string): Promise<boolean> {
    if (!this.previewManager) return false;
    return this.previewManager.stopPreview(runId);
  }

  getQueueStatus(): QueueStatus {
    return this.queue.getStatus();
  }

  /**
   * Graceful shutdown hook for SIGTERM / SIGINT (Docker/K8s rolling restarts):
   * aborts in-flight runners/subprocesses cleanly and persists active/queued runs as `interrupted`
   * so they can resume cleanly from the last completed stage checkpoint after restart.
   */
  async shutdown(reason = 'SIGTERM'): Promise<void> {
    const staleRuns = this.db.listStaleRunningRuns();
    for (const run of staleRuns) {
      this.queue.removeQueued(run.id);
      this.abortControllers.get(run.id)?.abort();
      const msg = `服务收到停机信号 (${reason})，已优雅保存断点，重启后可一键续跑`;
      this.markActiveRunningStages(run, 'blocked', msg);
      this.db.updateRun(run.id, {
        status: 'interrupted',
        errorMessage: msg,
      });
      this.db.updateProject(run.projectId, { status: 'interrupted' });
    }
    const pending = [...this.activeExecutions.values()];
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    }
    await this.previewManager?.stopAll();
  }

  recoverInterruptedRuns(): RunRecord[] {
    const stale = this.db.listStaleRunningRuns();
    for (const run of stale) {
      if (this.activeExecutions.has(run.id)) continue;
      const msg = '服务曾重启或异常中断，可点击“断点续跑”从当前阶段安全恢复。';
      this.markActiveRunningStages(run, 'blocked', msg);
      this.db.updateRun(run.id, {
        status: 'interrupted',
        errorMessage: msg,
      });
      this.db.updateProject(run.projectId, { status: 'interrupted' });
      this.recordAudit(
        run,
        'run_interrupted',
        run.currentStage,
        'orchestrator',
        `检测到未完成运行（停留在 ${run.currentStage}），已标记为可断点续跑状态`,
        {}
      );
    }
    return stale;
  }

  private prepareProjectRecord(input: CreateProjectInput): ProjectRecord {
    const cleanName = input.name.trim();
    const cleanReq = input.requirement.trim();
    if (!cleanName) throw new Error('项目名称不能为空');
    if (!cleanReq) throw new Error('项目需求描述不能为空');

    this.runners.get(input.runnerId);
    const repoUrl = input.repoUrl?.trim() ? validateRepoUrl(input.repoUrl) : null;
    const mobileTestTarget = normalizeMobileTestTarget(input.mobileTestTarget);
    const mobileDeviceEndpoint = validateMobileDeviceEndpoint(
      mobileTestTarget,
      input.mobileDeviceEndpoint
    );
    const deployTarget = normalizeDeployTarget(input.deployTarget);
    const deployEndpoint = validateDeployEndpoint(deployTarget, input.deployEndpoint);
    const webhookUrl = input.webhookUrl?.trim()
      ? validateExternalHttpUrl(input.webhookUrl, 'Webhook URL')
      : null;
    const productionUrl = input.productionUrl?.trim()
      ? validateExternalHttpUrl(input.productionUrl, '线上探测地址 (productionUrl)')
      : null;

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const slug = slugify(cleanName);
    const workspacePath = path.join(this.workspacesRoot, slug);
    const maxRepairAttempts = Math.max(1, Math.min(8, Number(input.maxRepairAttempts ?? 3)));
    const maxBudgetUsd = Math.max(0.1, Math.min(200, Number(input.maxBudgetUsd ?? 5.0)));
    const sandboxImage = validateSandboxImage(input.sandboxImage);
    const customCommands = sanitizeCustomCommands(input.customCommands);

    return {
      id,
      name: cleanName,
      slug,
      requirement: cleanReq,
      requestedProfileId: input.requestedProfileId || 'auto',
      resolvedProfileId: null,
      stackPreferences: normalizeStackPreferences(input.stackPreferences),
      workspacePath,
      runnerId: input.runnerId,
      sandboxMode: input.sandboxMode === 'docker' ? 'docker' : 'host',
      sandboxImage,
      customCommands,
      designMode: normalizeDesignMode(input.designMode),
      webhookUrl,
      repoUrl,
      gitDeliveryMode: input.gitDeliveryMode === 'pull-request' ? 'pull-request' : 'direct-push',
      canaryEnabled: Boolean(input.canaryEnabled),
      freezeWindows: input.freezeWindows?.trim() || null,
      mobileTestTarget,
      mobileDeviceEndpoint,
      mobileStrictRealDevice: Boolean(input.mobileStrictRealDevice),
      deployTarget,
      deployEndpoint,
      appStartCommand: input.appStartCommand?.trim() ? sanitizeStartCommand(input.appStartCommand) : null,
      appHealthPath: input.appHealthPath?.trim() ? sanitizeHealthPath(input.appHealthPath) : null,
      productionUrl,
      autoRollbackOnIncident: input.autoRollbackOnIncident ?? true,
      autoHotfixOnIncident: Boolean(input.autoHotfixOnIncident),
      createdBy: input.createdBy?.trim() || 'local',
      maxRepairAttempts,
      maxBudgetUsd,
      requirePrdGate: Boolean(input.requirePrdGate),
      requireGate1: input.requireGate1 ?? true,
      requireTestGate: Boolean(input.requireTestGate),
      requireGate2: input.requireGate2 ?? true,
      status: 'idle',
      latestRunId: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  createProject(input: CreateProjectInput): ProjectRecord {
    const project = this.prepareProjectRecord(input);
    if (project.repoUrl) {
      cloneRepository(project.repoUrl, project.workspacePath);
      captureBrownfieldBaseline(project.workspacePath);
    }
    if (input.designImport) {
      const profile = this.resolveProjectProfile(project);
      const isBrownfield = Boolean(project.repoUrl || hasExistingCodebase(project.workspacePath));
      saveImportedDesignAssets(project.workspacePath, input.designImport, {
        projectName: project.name,
        requirement: project.requirement,
        isBrownfield,
        targetType: profile.targetType,
        requestedMode: project.designMode,
      });
    }
    this.db.insertProject(project);
    return project;
  }

  async createProjectAsync(input: CreateProjectInput): Promise<ProjectRecord> {
    const project = this.prepareProjectRecord(input);
    if (project.repoUrl) {
      await cloneRepositoryAsync(project.repoUrl, project.workspacePath);
      captureBrownfieldBaseline(project.workspacePath);
    }
    if (input.designImport) {
      const profile = this.resolveProjectProfile(project);
      const isBrownfield = Boolean(project.repoUrl || hasExistingCodebase(project.workspacePath));
      saveImportedDesignAssets(project.workspacePath, input.designImport, {
        projectName: project.name,
        requirement: project.requirement,
        isBrownfield,
        targetType: profile.targetType,
        requestedMode: project.designMode,
      });
    }
    this.db.insertProject(project);
    return project;
  }

  updateProjectSettings(
    projectId: string,
    input: UpdateProjectInput,
    actor = 'human-operator'
  ): ProjectRecord {
    const existing = this.db.getProject(projectId);
    if (!existing) throw new Error(`Project not found: ${projectId}`);

    if (input.runnerId) {
      this.runners.get(input.runnerId);
    }
    const cleanName = input.name !== undefined ? input.name.trim() : undefined;
    if (cleanName !== undefined && !cleanName) {
      throw new Error('项目名称不能为空');
    }
    const cleanReq = input.requirement !== undefined ? input.requirement.trim() : undefined;
    if (cleanReq !== undefined && !cleanReq) {
      throw new Error('项目需求描述不能为空');
    }
    const cleanWebhook =
      input.webhookUrl !== undefined
        ? input.webhookUrl?.trim()
          ? validateExternalHttpUrl(input.webhookUrl, 'Webhook URL')
          : null
        : undefined;
    const cleanRepoUrl =
      input.repoUrl !== undefined
        ? input.repoUrl?.trim()
          ? validateRepoUrl(input.repoUrl)
          : null
        : undefined;
    const nextMobileTarget =
      input.mobileTestTarget !== undefined
        ? normalizeMobileTestTarget(input.mobileTestTarget)
        : existing.mobileTestTarget;
    const cleanMobileEndpoint =
      input.mobileDeviceEndpoint !== undefined
        ? validateMobileDeviceEndpoint(nextMobileTarget, input.mobileDeviceEndpoint)
        : input.mobileTestTarget !== undefined
          ? validateMobileDeviceEndpoint(nextMobileTarget, existing.mobileDeviceEndpoint)
          : undefined;
    const nextDeployTarget =
      input.deployTarget !== undefined
        ? normalizeDeployTarget(input.deployTarget)
        : existing.deployTarget;
    const cleanDeployEndpoint =
      input.deployEndpoint !== undefined
        ? validateDeployEndpoint(nextDeployTarget, input.deployEndpoint)
        : input.deployTarget !== undefined
          ? validateDeployEndpoint(nextDeployTarget, existing.deployEndpoint)
          : undefined;
    const cleanProductionUrl =
      input.productionUrl !== undefined
        ? input.productionUrl?.trim()
          ? validateExternalHttpUrl(input.productionUrl, '线上探测地址 (productionUrl)')
          : null
        : undefined;
    const cleanStartCmd =
      input.appStartCommand !== undefined
        ? input.appStartCommand?.trim()
          ? sanitizeStartCommand(input.appStartCommand)
          : null
        : undefined;
    const cleanHealthPath =
      input.appHealthPath !== undefined
        ? input.appHealthPath?.trim()
          ? sanitizeHealthPath(input.appHealthPath)
          : null
        : undefined;

    const updated = this.db.updateProjectSettings(projectId, {
      name: cleanName,
      requirement: cleanReq,
      stackPreferences:
        input.stackPreferences !== undefined
          ? normalizeStackPreferences(input.stackPreferences)
          : undefined,
      runnerId: input.runnerId,
      sandboxMode:
        input.sandboxMode !== undefined
          ? input.sandboxMode === 'docker'
            ? 'docker'
            : 'host'
          : undefined,
      sandboxImage:
        input.sandboxImage !== undefined ? validateSandboxImage(input.sandboxImage) : undefined,
      customCommands:
        input.customCommands !== undefined
          ? sanitizeCustomCommands(input.customCommands)
          : undefined,
      designMode:
        input.designMode !== undefined ? normalizeDesignMode(input.designMode) : undefined,
      webhookUrl: cleanWebhook,
      repoUrl: cleanRepoUrl,
      gitDeliveryMode:
        input.gitDeliveryMode !== undefined
          ? input.gitDeliveryMode === 'pull-request'
            ? 'pull-request'
            : 'direct-push'
          : undefined,
      canaryEnabled: input.canaryEnabled,
      freezeWindows:
        input.freezeWindows !== undefined ? input.freezeWindows?.trim() || null : undefined,
      mobileTestTarget: input.mobileTestTarget !== undefined ? nextMobileTarget : undefined,
      mobileDeviceEndpoint: cleanMobileEndpoint,
      mobileStrictRealDevice: input.mobileStrictRealDevice,
      deployTarget: input.deployTarget !== undefined ? nextDeployTarget : undefined,
      deployEndpoint: cleanDeployEndpoint,
      appStartCommand: cleanStartCmd,
      appHealthPath: cleanHealthPath,
      productionUrl: cleanProductionUrl,
      autoRollbackOnIncident: input.autoRollbackOnIncident,
      autoHotfixOnIncident: input.autoHotfixOnIncident,
      maxRepairAttempts:
        input.maxRepairAttempts !== undefined
          ? Math.max(1, Math.min(8, Number(input.maxRepairAttempts)))
          : undefined,
      maxBudgetUsd:
        input.maxBudgetUsd !== undefined
          ? Math.max(0.1, Math.min(200, Number(input.maxBudgetUsd)))
          : undefined,
      requirePrdGate: input.requirePrdGate,
      requireGate1: input.requireGate1,
      requireTestGate: input.requireTestGate,
      requireGate2: input.requireGate2,
    })!;

    if (updated.latestRunId) {
      const latestRun = this.db.getRun(updated.latestRunId);
      if (latestRun) {
        this.recordAudit(
          latestRun,
          'project_settings_updated',
          latestRun.currentStage,
          actor,
          `已更新项目配置（Runner: ${updated.runnerId} · Sandbox: ${updated.sandboxMode} · 预算上限 $${updated.maxBudgetUsd}）`,
          {
            runnerId: updated.runnerId,
            sandboxMode: updated.sandboxMode,
            maxRepairAttempts: updated.maxRepairAttempts,
            maxBudgetUsd: updated.maxBudgetUsd,
            requirePrdGate: updated.requirePrdGate,
            requireGate1: updated.requireGate1,
            requireTestGate: updated.requireTestGate,
            requireGate2: updated.requireGate2,
          }
        );
      }
    }
    return updated;
  }

  deleteProject(projectId: string, actor = 'human-operator'): boolean {
    const project = this.db.getProject(projectId);
    if (!project) return false;

    const runs = this.db.listRunsForProject(projectId);
    for (const run of runs) {
      if (run.status === 'running' || run.status === 'queued' || this.activeExecutions.has(run.id)) {
        this.queue.removeQueued(run.id);
        this.abortControllers.get(run.id)?.abort();
      }
      void this.previewManager?.stopPreview(run.id);
      this.liveLogs.delete(run.id);
    }

    const deleted = this.db.deleteProject(projectId);
    if (deleted) {
      this.invalidateWorkspaceView(project.workspacePath);
      const rootAbs = path.resolve(this.workspacesRoot);
      const wsAbs = path.resolve(project.workspacePath);
      if (wsAbs.startsWith(`${rootAbs}${path.sep}`) && fs.existsSync(wsAbs)) {
        fs.rmSync(wsAbs, { recursive: true, force: true });
      }
      this.emitStream('run_updated', projectId, project.latestRunId ?? projectId, {
        status: 'deleted',
        actor,
      });
    }
    return deleted;
  }

  getRunLogs(runId: string): LiveLogEntry[] {
    const cached = this.liveLogs.get(runId);
    if (cached && cached.length > 0) return cached;
    const run = this.db.getRun(runId);
    if (!run) return [];
    const project = this.db.getProject(run.projectId);
    if (!project) return [];
    const logPath = this.getRunLogFilePath(project.workspacePath, runId);
    if (!fs.existsSync(logPath)) return [];
    try {
      const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
      const parsed: LiveLogEntry[] = [];
      for (const line of lines.slice(-600)) {
        try {
          parsed.push(JSON.parse(line) as LiveLogEntry);
        } catch {
          // skip malformed line
        }
      }
      return parsed;
    } catch {
      return [];
    }
  }

  exportRunLogsText(runId: string): string {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const logPath = this.getRunLogFilePath(project.workspacePath, runId);
    let entries: LiveLogEntry[] = [];
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          entries.push(JSON.parse(line) as LiveLogEntry);
        } catch {
          // ignore corrupted line
        }
      }
    } else {
      entries = this.liveLogs.get(runId) ?? [];
    }
    if (entries.length === 0) {
      return `# ForgeFlow Run Log (${runId}) — 暂无原始终端日志输出\n`;
    }
    const merged: LiveLogEntry[] = [];
    for (const item of entries) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.stageId === item.stageId &&
        prev.source === item.source &&
        prev.stream === item.stream
      ) {
        prev.text += item.text;
      } else {
        merged.push({ ...item });
      }
    }
    return (
      merged
        .map(
          (e) =>
            `=== [${e.timestamp}] [${e.stageId}] [${e.source}:${e.stream}] ===\n${e.text.replace(/\r?\n$/, '')}\n`
        )
        .join('\n') + '\n'
    );
  }

  private getRunLogFilePath(workspacePath: string, runId: string): string {
    const safeRunId = path.basename(runId).replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(workspacePath, '.pipeline/logs', `${safeRunId}.jsonl`);
  }

  /**
   * Instant Production Rollback (Day-2 Ops): restores workspace to a specific or previous stable
   * `release/v*` Git Tag, commits rollback snapshot, pushes to remote if configured,
   * triggers the configured production Deploy Adapter to actually redeploy the stable release,
   * and notifies the team.
   */
  async rollbackProject(
    projectId: string,
    options?: {
      targetTag?: string | null;
      reason?: string | null;
      incidentId?: string | null;
      actor?: string;
    }
  ): Promise<{
    rolledBackTo: string;
    commitSha: string | null;
    pushed: boolean;
    redeployed: boolean;
    deployDetail: string;
  }> {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);

    return this.queue.runProjectExclusive(projectId, async () => {
      const tags = await listReleaseTagsAsync(project.workspacePath);
      if (tags.length === 0) {
        throw new Error('当前项目尚无任何可回滚的历史 Release Tag（需至少完成过一次 S6 发布）');
      }

      const requested = options?.targetTag?.trim();
      const targetTag = requested
        ? tags.includes(requested)
          ? requested
          : null
        : (tags[1] ?? tags[0]!);
      if (!targetTag) {
        throw new Error(`指定的 Release Tag 不存在：${requested}`);
      }

      const ok = await rollbackToTagAsync(project.workspacePath, targetTag);
      if (!ok) {
        throw new Error(`执行 Git 回滚至 ${targetTag} 失败`);
      }

      const actor = options?.actor?.trim() || 'human-operator';
      const reason = redactSecrets(options?.reason?.trim() || '生产异常紧急止损回滚');
      const commitSha = await commitAllAsync(
        project.workspacePath,
        `revert(ops): rollback to ${targetTag} — ${reason.slice(0, 64)}`
      );

      let pushed = false;
      if (project.repoUrl) {
        const rollbackRefTag = `rollback/${Date.now()}`;
        await createReleaseTagAsync(project.workspacePath, rollbackRefTag);
        pushed = (await pushReleaseToRemoteAsync(project.workspacePath, project.repoUrl, rollbackRefTag))
          .pushed;
      }
      this.invalidateWorkspaceView(project.workspacePath);

      // Trigger real Deploy Adapter so production runtime actually switches back to the stable Release Tag
      const latestRun = project.latestRunId ? this.db.getRun(project.latestRunId) : null;
      const deployRun: RunRecord = latestRun ?? {
        id: `rollback-${Date.now()}`,
        projectId,
        iterationNo: 0,
        changeRequest: reason,
        triggeredBy: actor,
        status: 'running',
        currentStage: 'S6_DEPLOY_VERIFY',
        maxRepairAttempts: project.maxRepairAttempts,
        maxBudgetUsd: project.maxBudgetUsd,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        durationMs: 0,
        releaseTag: targetTag,
        branchName: null,
        prUrl: null,
        errorMessage: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
      };
      const redeployRes = await executeDeployAdapter({
        project,
        run: deployRun,
        environment: 'production',
        releaseTag: targetTag,
      });

      if (options?.incidentId) {
        this.db.updateIncident(options.incidentId, {
          status: 'rolled_back',
          rollbackTag: targetTag,
        });
      }

      if (latestRun) {
        this.recordAudit(
          latestRun,
          'production_rollback_executed',
          'S6_DEPLOY_VERIFY',
          actor,
          `已一键回滚生产代码至稳定版本 ${targetTag} 并触发重新部署（${redeployRes.ok ? '成功' : '降级/异常'}：${redeployRes.detail}；原因：${reason}）`,
          {
            targetTag,
            commitSha,
            pushed,
            redeployed: redeployRes.ok,
            deployDetail: redeployRes.detail,
            incidentId: options?.incidentId ?? null,
          }
        );
        void this.notify(
          latestRun,
          'rollback_executed',
          `生产已止损回滚至 ${targetTag}`,
          `操作人：${actor}；部署同步：${redeployRes.detail}；原因：${reason}`
        );
      }

      this.emitStream('incident_updated', projectId, latestRun?.id ?? projectId, {
        action: 'rollback',
        targetTag,
        redeployed: redeployRes.ok,
        incidentId: options?.incidentId ?? null,
      });

      return {
        rolledBackTo: targetTag,
        commitSha,
        pushed,
        redeployed: redeployRes.ok,
        deployDetail: redeployRes.detail,
      };
    });
  }

  /**
   * Production Incident Intake: accepts direct ForgeFlow reports, Sentry webhooks, or
   * Prometheus Alertmanager alerts. Enforces "Rollback First -> Optional AI Auto-Hotfix".
   */
  async reportIncident(
    projectId: string,
    rawInput: Record<string, unknown> & {
      title?: string;
      errorDetail?: string;
      source?: IncidentSource;
      severity?: IncidentSeverity;
      reportedBy?: string;
      autoRollback?: boolean;
      autoHotfix?: boolean;
    }
  ): Promise<{ incident: IncidentRecord; rollbackTag: string | null; hotfixRun: RunRecord | null }> {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);

    const normalized = normalizeIncidentPayload(rawInput);
    const tags = listReleaseTags(project.workspacePath);
    const currentReleaseTag = tags[0] ?? null;

    const incident: IncidentRecord = {
      id: crypto.randomUUID(),
      projectId,
      releaseTag: currentReleaseTag,
      source: normalized.source,
      severity: normalized.severity,
      title: redactSecrets(normalized.title).slice(0, 180),
      errorDetail: redactSecrets(normalized.errorDetail).slice(0, 4000),
      status: 'open',
      rollbackTag: null,
      hotfixRunId: null,
      reportedBy: normalized.reportedBy,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };

    this.db.insertIncident(incident);

    // Cross-iteration immunity memory: record production incident into .pipeline/lessons-learned.md
    try {
      recordProjectLesson(project.workspacePath, {
        category: 'incident',
        title: `线上事故：${incident.title}`,
        rule: `严防复发（来源 ${incident.source}/${incident.severity}）：${incident.errorDetail.slice(0, 260)}`,
        source: incident.reportedBy,
      });
    } catch {
      // Non-fatal if workspace not initialized or blocked by admission control
    }

    const latestRun = project.latestRunId ? this.db.getRun(project.latestRunId) : null;
    if (latestRun) {
      this.recordAudit(
        latestRun,
        'incident_reported',
        'S6_DEPLOY_VERIFY',
        incident.reportedBy,
        `[${incident.severity.toUpperCase()} · ${incident.source}] 收到线上事故：${incident.title}`,
        { incidentId: incident.id, releaseTag: currentReleaseTag }
      );
      void this.notify(
        latestRun,
        'incident_opened',
        `线上事故告警 (${incident.severity.toUpperCase()})：${incident.title}`,
        incident.errorDetail.slice(0, 320)
      );
    }

    let rollbackTag: string | null = null;
    const shouldRollback =
      rawInput.autoRollback !== undefined
        ? Boolean(rawInput.autoRollback)
        : incident.severity === 'critical' && project.autoRollbackOnIncident;

    if (shouldRollback && tags.length > 0) {
      try {
        const rb = await this.rollbackProject(projectId, {
          targetTag: tags[1] ?? tags[0],
          reason: `事故 ${incident.id.slice(0, 8)} 自动止损：${incident.title}`,
          incidentId: incident.id,
          actor: 'incident-guard',
        });
        rollbackTag = rb.rolledBackTo;
      } catch {
        // Non-fatal if workspace lacks git tag
      }
    }

    let hotfixRun: RunRecord | null = null;
    const shouldHotfix =
      rawInput.autoHotfix !== undefined ? Boolean(rawInput.autoHotfix) : project.autoHotfixOnIncident;

    if (shouldHotfix) {
      hotfixRun = this.startHotfixForIncident(incident.id, 'auto-hotfix').run;
    }

    const freshIncident = this.db.getIncident(incident.id)!;
    this.emitStream('incident_updated', projectId, latestRun?.id ?? projectId, {
      incident: freshIncident,
    });
    return { incident: freshIncident, rollbackTag, hotfixRun };
  }

  /**
   * Launches an AI Auto-Hotfix pipeline run for a production incident, injecting full error context
   * and instructing S3 to lock a regression test preventing the same outage from recurring.
   */
  startHotfixForIncident(
    incidentId: string,
    actor = 'human-operator'
  ): { incident: IncidentRecord; run: RunRecord } {
    const incident = this.db.getIncident(incidentId);
    if (!incident) throw new Error(`Incident not found: ${incidentId}`);
    const project = this.db.getProject(incident.projectId);
    if (!project) throw new Error(`Project not found: ${incident.projectId}`);

    const hotfixDocPath = path.join(project.workspacePath, '.pipeline/incident-hotfix.md');
    fs.mkdirSync(path.dirname(hotfixDocPath), { recursive: true });
    fs.writeFileSync(
      hotfixDocPath,
      [
        `# 线上事故热修上下文 (Incident ${incident.id.slice(0, 8)})`,
        `- **严重级别**: ${incident.severity}`,
        `- **来源**: ${incident.source}`,
        `- **受影响版本**: ${incident.releaseTag ?? 'unknown'}`,
        `- **已回滚至**: ${incident.rollbackTag ?? '未回滚'}`,
        `- **故障标题**: ${incident.title}`,
        '',
        '## 报错堆栈与现象',
        incident.errorDetail,
        '',
        '## 热修强约束',
        '1. S3 阶段必须补充复现本次线上事故的自动化回归用例并写入 SHA-256 锁定测试。',
        '2. S4 阶段从根因修复，禁止临时打补丁或削弱验收测试。',
        '3. 须通过 S5 四维验证（UI 契约 / DAST 安全 / 弱网韧性 / 并发压测）后方可重新放行。',
      ].join('\n') + '\n',
      'utf8'
    );

    const changeRequest = `[HOTFIX Incident ${incident.id.slice(0, 8)}] 修复线上故障「${incident.title}」：${incident.errorDetail.slice(0, 400)}。要求补充复现回归测试并锁定，确保彻底根治不再复发。`;
    const run = this.startRun(project.id, { changeRequest, triggeredBy: actor });
    const updatedIncident = this.db.updateIncident(incident.id, {
      status: 'hotfix_running',
      hotfixRunId: run.id,
    })!;

    this.recordAudit(
      run,
      'hotfix_started',
      'S1_PRD_STACK',
      actor,
      `已针对线上事故「${incident.title}」发起 AI 热修流水线 v${run.iterationNo}`,
      { incidentId: incident.id, hotfixRunId: run.id }
    );
    void this.notify(
      run,
      'hotfix_started',
      `已启动线上事故 AI 热修 (v${run.iterationNo})`,
      `事故：${incident.title}；已注入报错上下文与回归测试锁要求`
    );
    this.emitStream('incident_updated', project.id, run.id, { incident: updatedIncident });
    return { incident: updatedIncident, run };
  }

  resolveIncident(
    incidentId: string,
    note?: string,
    actor = 'human-operator'
  ): IncidentRecord {
    const incident = this.db.getIncident(incidentId);
    if (!incident) throw new Error(`Incident not found: ${incidentId}`);
    const updated = this.db.updateIncident(incidentId, {
      status: 'resolved',
      resolvedAt: new Date().toISOString(),
    })!;
    const project = this.db.getProject(incident.projectId);
    const latestRun = project?.latestRunId ? this.db.getRun(project.latestRunId) : null;
    if (latestRun) {
      this.recordAudit(
        latestRun,
        'incident_resolved',
        'S6_DEPLOY_VERIFY',
        actor,
        `线上事故「${incident.title}」已闭环解决${note ? `（说明：${note}）` : ''}`,
        { incidentId }
      );
    }
    this.emitStream('incident_updated', incident.projectId, latestRun?.id ?? incident.projectId, {
      incident: updated,
    });
    return updated;
  }

  createWorkspaceArchive(runId: string): { filename: string; buffer: Buffer } {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    if (!fs.existsSync(project.workspacePath)) {
      throw new Error('Workspace directory does not exist yet');
    }

    const buffer = execFileSync(
      'tar',
      [
        '-czf',
        '-',
        '--exclude=.git',
        '--exclude=node_modules',
        '--exclude=data',
        '--exclude=.env',
        '--exclude=.env.local',
        '.',
      ],
      {
        cwd: project.workspacePath,
        env: buildSafeSubprocessEnv(),
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    return {
      filename: `${project.slug}-v${run.iterationNo}.tar.gz`,
      buffer,
    };
  }

  async streamWorkspaceArchive(
    runId: string,
    res: ServerResponse,
    securityHeaders: Record<string, string>
  ): Promise<void> {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    if (!fs.existsSync(project.workspacePath)) {
      throw new Error('Workspace directory does not exist yet');
    }

    const filename = `${project.slug}-v${run.iterationNo}.tar.gz`;
    await new Promise<void>((resolve, reject) => {
      const tarProc = spawn(
        'tar',
        [
          '-czf',
          '-',
          '--exclude=.git',
          '--exclude=node_modules',
          '--exclude=data',
          '--exclude=.env',
          '--exclude=.env.local',
          '.',
        ],
        {
          cwd: project.workspacePath,
          env: buildSafeSubprocessEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );

      let stderr = '';
      tarProc.stderr?.on('data', (c: Buffer) => {
        if (stderr.length < 2048) stderr += c.toString('utf8');
      });

      res.writeHead(200, {
        ...securityHeaders,
        'content-type': 'application/gzip',
        'content-disposition': `attachment; filename="${filename}"`,
      });

      tarProc.stdout?.pipe(res);
      res.on('close', () => {
        if (tarProc.exitCode === null) tarProc.kill('SIGTERM');
      });
      tarProc.on('error', (err) => {
        if (!res.headersSent) reject(err);
        else {
          res.destroy();
          resolve();
        }
      });
      tarProc.on('close', (code) => {
        if (code !== 0 && !res.headersSent) {
          reject(new Error(`tar archive failed (${code}): ${stderr.trim()}`));
          return;
        }
        resolve();
      });
    });
  }

  startRun(
    projectId: string,
    options?: { changeRequest?: string | null; triggeredBy?: string }
  ): RunRecord {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);

    const previousRuns = this.db.listRunsForProject(projectId);
    // Supersede any stale waiting_gate runs on this project so outdated pending gates cannot overwrite newer runs
    for (const prev of previousRuns) {
      if (prev.status === 'waiting_gate') {
        for (const gate of this.db.listGates(prev.id)) {
          if (gate.status === 'pending') {
            this.db.resolveGate(gate.id, 'rejected', '已被新发起的迭代/热修运行自动取代', 'orchestrator');
          }
        }
        void this.previewManager?.stopPreview(prev.id);
        this.db.updateRun(prev.id, {
          status: 'cancelled',
          errorMessage: '已被新发起的迭代或热修运行自动取代',
          finishedAt: new Date().toISOString(),
        });
      }
    }
    const iterationNo = (previousRuns[0]?.iterationNo ?? 0) + 1;
    const changeRequest = options?.changeRequest?.trim() || null;
    const triggeredBy = options?.triggeredBy?.trim() || 'local';

    if (changeRequest) {
      const logPath = path.join(project.workspacePath, '.pipeline/changelog-requests.md');
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(
        logPath,
        `\n## Iteration v${iterationNo} by ${triggeredBy} (${new Date().toISOString()})\n${changeRequest}\n`,
        'utf8'
      );
    }

    const now = new Date().toISOString();
    const run: RunRecord = {
      id: crypto.randomUUID(),
      projectId,
      iterationNo,
      changeRequest,
      triggeredBy,
      status: 'queued',
      currentStage: 'S1_PRD_STACK',
      maxRepairAttempts: project.maxRepairAttempts,
      maxBudgetUsd: project.maxBudgetUsd,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: null,
      branchName: null,
      prUrl: null,
      errorMessage: null,
      startedAt: now,
      finishedAt: null,
    };

    this.db.insertRun(run);
    for (const stage of PIPELINE_STAGES) {
      this.db.upsertStageRun({
        id: crypto.randomUUID(),
        runId: run.id,
        stageId: stage.id,
        status: 'pending',
        summary: null,
        commitSha: null,
        artifactFiles: [],
        startedAt: null,
        finishedAt: null,
      });
    }

    this.db.updateProject(projectId, {
      status: 'queued',
      latestRunId: run.id,
      updatedAt: now,
    });

    this.recordAudit(
      run,
      'run_enqueued',
      'S1_PRD_STACK',
      triggeredBy,
      `发起迭代 v${iterationNo}${changeRequest ? `（增量变更）` : ''}，已进入云端并发调度队列`,
      { sandboxMode: project.sandboxMode }
    );
    this.emitStream('run_updated', projectId, run.id, { status: 'queued', iterationNo });
    this.scheduleExecution(run.id, 'S1_PRD_STACK', null);
    return this.db.getRun(run.id)!;
  }

  resumeRun(runId: string, actor = 'human-operator'): RunRecord {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    if (this.activeExecutions.has(runId)) return run;
    if (!['interrupted', 'failed', 'cancelled'].includes(run.status)) {
      throw new Error(`当前状态 (${run.status}) 不可断点续跑`);
    }

    this.db.updateRun(runId, { status: 'queued', errorMessage: null, finishedAt: null });
    this.db.updateProject(run.projectId, { status: 'queued', latestRunId: runId });
    this.recordAudit(
      run,
      'run_resumed',
      run.currentStage,
      actor,
      `从断点阶段 ${run.currentStage} 恢复执行`,
      {}
    );
    this.emitStream('run_updated', run.projectId, runId, {
      status: 'queued',
      currentStage: run.currentStage,
    });
    this.scheduleExecution(runId, run.currentStage, null);
    return this.db.getRun(runId)!;
  }

  cancelRun(runId: string, reason?: string, actor = 'human-operator'): RunRecord {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);

    this.queue.removeQueued(runId);
    const controller = this.abortControllers.get(runId);
    if (controller) {
      controller.abort();
    }
    void this.previewManager?.stopPreview(runId);

    const msg = reason?.trim() || '用户手动中止运行';
    const finishedAt = new Date().toISOString();
    this.markActiveRunningStages(run, 'blocked', msg);
    this.db.updateRun(runId, { status: 'cancelled', errorMessage: msg, finishedAt });
    this.db.updateProject(run.projectId, { status: 'cancelled', updatedAt: finishedAt });
    this.recordAudit(run, 'run_cancelled', run.currentStage, actor, msg, {});
    this.emitStream('run_updated', run.projectId, runId, { status: 'cancelled', errorMessage: msg });
    return this.db.getRun(runId)!;
  }

  resolveGate(
    gateId: string,
    action: GateAction,
    note?: string,
    actor = 'human-reviewer'
  ): GateRecord {
    const gate = this.db.getGate(gateId);
    if (!gate) throw new Error(`Gate not found: ${gateId}`);
    if (gate.status !== 'pending') {
      throw new Error(`Gate ${gateId} already resolved (${gate.status})`);
    }
    const run = this.db.getRun(gate.runId);
    if (!run) throw new Error(`Run not found: ${gate.runId}`);

    const cleanNote = note?.trim() || null;
    const targetStatus =
      action === 'approve'
        ? 'approved'
        : action === 'changes_requested'
          ? 'changes_requested'
          : 'rejected';

    const updatedGate = this.db.resolveGate(gateId, targetStatus, cleanNote, actor)!;
    void this.previewManager?.stopPreview(run.id);
    this.recordAudit(
      run,
      'gate_resolved',
      gate.stageId,
      actor,
      `人工卡点「${gate.title}」决策：${targetStatus}${cleanNote ? ` — 批注：${cleanNote}` : ''}`,
      { gateId, action, note: cleanNote }
    );
    this.emitStream('gate_resolved', run.projectId, run.id, { gate: updatedGate });

    if (action === 'reject') {
      this.db.updateRun(run.id, {
        status: 'cancelled',
        errorMessage: cleanNote ? `人工终止 (${actor})：${cleanNote}` : '人工卡点拒绝放行，流水线已终止',
        finishedAt: new Date().toISOString(),
      });
      this.db.updateProject(run.projectId, { status: 'cancelled' });
      this.emitStream('run_updated', run.projectId, run.id, { status: 'cancelled' });
      return updatedGate;
    }

    if (action === 'changes_requested') {
      const project = this.db.getProject(run.projectId)!;
      const feedbackPath = path.join(project.workspacePath, '.pipeline/human-feedback.md');
      fs.mkdirSync(path.dirname(feedbackPath), { recursive: true });
      const entry = `\n## [${new Date().toISOString()}] ${actor} · Gate ${gate.gateKey} (${gate.stageId})\n${cleanNote ?? '请根据规范修订当前阶段产物'}\n`;
      fs.appendFileSync(feedbackPath, entry, 'utf8');

      if (cleanNote) {
        try {
          recordProjectLesson(project.workspacePath, {
            category: 'gate_feedback',
            title: `人工卡点退回规范 (${gate.gateKey})`,
            rule: cleanNote,
            source: actor,
          });
        } catch {
          // Non-fatal if blocked by admission control
        }
      }

      const gateMentionsLockedTest = Boolean(
        gate.description &&
          /(?:tests\/[^\s:：]+|acceptance\.test|测试锁|只读.*文件|L1_SECURITY:[^\n]*tests\/)/i.test(
            gate.description
          )
      );
      const wantsS3TestLockRewind =
        gate.stageId === 'S4_BUILD_HEAL' &&
        (gate.gateKey === 'GATE_LOOP_GUARD' || gate.gateKey === 'GATE_CIRCUIT_BREAKER') &&
        (gateMentionsLockedTest ||
          Boolean(
            cleanNote &&
              /回退\s*s3|修正.*测试|重写.*测试|测试锁|acceptance\.test|只读.*文件|motion-kit/i.test(cleanNote)
          ));
      const rewindStage: StageId =
        gate.gateKey === 'GATE_2_RELEASE'
          ? 'S4_BUILD_HEAL'
          : wantsS3TestLockRewind
            ? 'S3_TASKS_TESTS'
            : gate.stageId;
      if (rewindStage === 'S4_BUILD_HEAL' || rewindStage === 'S3_TASKS_TESTS') {
        this.clearS4Progress(project.workspacePath);
      }
      this.db.updateRun(run.id, { status: 'queued', currentStage: rewindStage, errorMessage: null });
      this.db.updateProject(run.projectId, { status: 'queued' });
      this.emitStream('run_updated', run.projectId, run.id, {
        status: 'queued',
        currentStage: rewindStage,
      });
      this.scheduleExecution(run.id, rewindStage, cleanNote);
      return updatedGate;
    }

    const resumeSameStage =
      gate.gateKey === 'GATE_CIRCUIT_BREAKER' ||
      gate.gateKey === 'GATE_LOOP_GUARD' ||
      gate.gateKey === 'GATE_BUDGET_EXCEEDED' ||
      gate.gateKey === 'GATE_FREEZE_WINDOW' ||
      gate.gateKey === 'GATE_DESTRUCTIVE_SQL';

    if (gate.gateKey === 'GATE_BUDGET_EXCEEDED') {
      this.db.updateRun(run.id, { errorMessage: null });
    }
    const nextStage = resumeSameStage ? gate.stageId : this.getNextStage(gate.stageId);

    if (!nextStage) {
      this.db.updateRun(run.id, { status: 'completed', finishedAt: new Date().toISOString() });
      this.db.updateProject(run.projectId, { status: 'completed' });
      this.emitStream('run_updated', run.projectId, run.id, { status: 'completed' });
      return updatedGate;
    }

    this.db.updateRun(run.id, { status: 'queued', currentStage: nextStage, errorMessage: null });
    this.db.updateProject(run.projectId, { status: 'queued' });
    this.emitStream('run_updated', run.projectId, run.id, {
      status: 'queued',
      currentStage: nextStage,
    });
    this.scheduleExecution(run.id, nextStage, cleanNote);
    return updatedGate;
  }

  async waitForRunIdle(runId: string): Promise<void> {
    const active = this.activeExecutions.get(runId);
    if (active) await active;
  }

  getRunDetail(runId: string): RunDetail | null {
    const run = this.db.getRun(runId);
    if (!run) return null;
    const project = this.db.getProject(run.projectId);
    if (!project) return null;

    const runs = this.db.listRunsForProject(project.id);
    const rawStages = this.db.listStageRuns(runId);
    const stages = rawStages.map((s) => {
      if (s.status !== 'running') return s;
      if (run.status === 'failed') return { ...s, status: 'failed' as const };
      if (run.status === 'cancelled' || run.status === 'interrupted') {
        return { ...s, status: 'blocked' as const };
      }
      return s;
    });
    const gates = this.db.listGates(runId);
    const repairs = this.db.listRepairAttempts(runId);
    const events = this.db.listAuditEvents(runId);
    const cachedWs = this.getCachedWorkspaceView(project.workspacePath);
    const gitCommits = cachedWs.gitCommits;
    const artifacts = this.listPipelineArtifacts(project.workspacePath);
    const workspaceFiles = cachedWs.workspaceFiles;
    const secretKeys = listProjectSecretKeys(project.workspacePath);
    const qualityScorecard = this.loadQualityScorecard(project.workspacePath);
    const codeReviewReport = this.loadCodeReviewReport(project.workspacePath);
    const verificationReport = this.loadVerificationReport(project.workspacePath);
    const screenshots = this.listScreenshots(project.workspacePath);
    const releaseTags = cachedWs.releaseTags;
    const incidents = this.db.listIncidentsForProject(project.id);
    const watchdogStatus = this.watchdogStatusProvider?.(project.id) ?? null;
    const lessons = listProjectLessons(project.workspacePath);
    const featureFlags = listFeatureFlags(project.workspacePath);
    const livePreview = this.previewManager?.getStatus(runId) ?? null;
    const designSpec = loadDesignSpec(project.workspacePath);
    const designProtoExists = hasDesignPrototype(project.workspacePath);
    const designRefs = listDesignReferences(project.workspacePath);
    const profile = this.resolveProjectProfile(project);
    const gateDigest = this.buildGateReviewDigest(
      project.workspacePath,
      project.requirement,
      profile.targetType,
      verificationReport,
      qualityScorecard,
      codeReviewReport,
      repairs.length
    );

    return {
      project,
      run,
      runs,
      stages,
      gates,
      repairs,
      events,
      gitCommits,
      artifacts,
      workspaceFiles,
      secretKeys,
      qualityScorecard,
      codeReviewReport,
      verificationReport,
      screenshots,
      releaseTags,
      incidents,
      watchdogStatus,
      lessons,
      featureFlags,
      livePreview,
      designSpec,
      hasDesignPrototype: designProtoExists,
      designRefs,
      gateDigest,
    };
  }

  private buildGateReviewDigest(
    workspacePath: string,
    requirement: string,
    targetType: StackProfile['targetType'],
    verificationReport: RuntimeVerificationReport | null,
    qualityScorecard: QualityScorecard | null,
    codeReviewReport: CodeReviewReport | null,
    repairCount: number
  ): GateReviewDigest | null {
    if (!fs.existsSync(workspacePath)) return null;
    const readRaw = (rel: string): string | null => {
      const abs = path.join(workspacePath, rel);
      if (!fs.existsSync(abs)) return null;
      try {
        return redactSecrets(fs.readFileSync(abs, 'utf8')).trim();
      } catch {
        return null;
      }
    };
    const clip = (raw: string | null, maxChars: number): string | null =>
      raw ? (raw.length > maxChars ? `${raw.slice(0, maxChars).trim()}…` : raw) : null;

    const fullPrd = readRaw('.pipeline/01-prd.md');
    const uxPlan = parsePrdUxExpansionSections(fullPrd, requirement, targetType);

    let taskSlices: GateReviewDigest['taskSlices'] = [];
    const tasksAbs = path.join(workspacePath, '.pipeline/03-tasks.json');
    if (fs.existsSync(tasksAbs)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(tasksAbs, 'utf8')) as { tasks?: TaskSlice[] };
        if (Array.isArray(parsed.tasks)) {
          taskSlices = parsed.tasks.map((t) => ({
            id: t.id,
            title: t.title,
            scope: t.scope,
            acCount: Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria.length : 0,
            testFiles: Array.isArray(t.testFiles) ? t.testFiles : [],
          }));
        }
      } catch {
        // non-fatal
      }
    }

    let lockedTestFiles: string[] = [];
    const lockAbs = path.join(workspacePath, '.pipeline/test-lock.json');
    if (fs.existsSync(lockAbs)) {
      try {
        const lock = JSON.parse(fs.readFileSync(lockAbs, 'utf8')) as TestLockManifest;
        lockedTestFiles = Object.keys(lock.files ?? {});
      } catch {
        // non-fatal
      }
    }

    let acceptanceScenarioTitles: string[] = [];
    const scenAbs = path.join(workspacePath, ACCEPTANCE_SCENARIOS_FILE);
    if (fs.existsSync(scenAbs)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(scenAbs, 'utf8')) as {
          scenarios?: { title?: string; id?: string }[];
        };
        if (Array.isArray(parsed.scenarios)) {
          acceptanceScenarioTitles = parsed.scenarios
            .map((s) => String(s.title ?? s.id ?? '').trim())
            .filter(Boolean);
        }
      } catch {
        // non-fatal
      }
    }

    const mig = scanDestructiveMigrations(workspacePath);
    const hasReleaseEvidence = Boolean(verificationReport || qualityScorecard || codeReviewReport);
    const releaseSummary: GateReviewDigest['releaseSummary'] = hasReleaseEvidence
      ? {
          verificationScore: verificationReport?.overallScore ?? null,
          verificationPassed: verificationReport?.passed ?? null,
          qualityScore: qualityScorecard?.overallScore ?? null,
          acCoveragePercent: qualityScorecard?.acCoveragePercent ?? null,
          codeReviewApproved: codeReviewReport?.approved ?? null,
          codeReviewSummary: codeReviewReport?.summary ?? null,
          warningFindingsCount: codeReviewReport?.findings.length ?? 0,
          repairCount,
        }
      : null;

    return {
      prdExcerpt: clip(fullPrd, 620),
      archExcerpt: clip(readRaw('.pipeline/02-spec.md'), 680),
      isBriefRequirement: uxPlan.isBriefRequirement,
      uxCompletions: uxPlan.uxCompletions,
      restrainedNonGoals: uxPlan.restrainedNonGoals,
      taskSlices,
      lockedTestFiles,
      acceptanceScenarioTitles,
      destructiveSqlFindings: mig.findings,
      releaseSummary,
    };
  }

  getProjectDesign(projectId: string): {
    designMode: ProjectRecord['designMode'];
    designSpec: DesignSpec | null;
    hasDesignPrototype: boolean;
    hasFigmaSvg: boolean;
    hasFigmaTokens: boolean;
    hasDesignTokensCss: boolean;
    designRefs: DesignReferenceAsset[];
  } {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const spec = loadDesignSpec(project.workspacePath);
    const hasProto = hasDesignPrototype(project.workspacePath);
    const canFigma = Boolean(spec && (spec.mode === 'generate' || spec.mode === 'imported'));
    return {
      designMode: project.designMode,
      designSpec: spec,
      hasDesignPrototype: hasProto,
      hasFigmaSvg: Boolean(readDesignFigmaSvgRaw(project.workspacePath) || canFigma),
      hasFigmaTokens: canFigma,
      hasDesignTokensCss: Boolean(readDesignTokensCss(project.workspacePath)),
      designRefs: listDesignReferences(project.workspacePath),
    };
  }

  updateProjectDesign(
    projectId: string,
    input: DesignUploadInput,
    actor = 'human-operator'
  ): {
    designMode: ProjectRecord['designMode'];
    designSpec: DesignSpec;
    hasDesignPrototype: boolean;
    hasFigmaSvg: boolean;
    hasFigmaTokens: boolean;
    hasDesignTokensCss: boolean;
    designRefs: DesignReferenceAsset[];
  } {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const nextMode =
      input.designMode !== undefined ? normalizeDesignMode(input.designMode) : project.designMode;
    if (input.designMode !== undefined && nextMode !== project.designMode) {
      this.db.updateProjectSettings(projectId, { designMode: nextMode });
    }
    const profile = this.resolveProjectProfile(project);
    const baseline = loadBrownfieldBaseline(project.workspacePath);
    const isBrownfield = baseline
      ? baseline.isBrownfield
      : Boolean(project.repoUrl || hasExistingCodebase(project.workspacePath));
    const spec = saveImportedDesignAssets(project.workspacePath, input, {
      projectName: project.name,
      requirement: project.requirement,
      isBrownfield,
      targetType: profile.targetType,
      requestedMode: nextMode,
    });
    this.invalidateWorkspaceView(project.workspacePath);
    if (project.latestRunId) {
      const latestRun = this.db.getRun(project.latestRunId);
      if (latestRun) {
        this.recordAudit(
          latestRun,
          'design_assets_updated',
          latestRun.currentStage,
          actor,
          spec.summary,
          {
            mode: spec.mode,
            refCount: spec.references.length,
            hasPrototype: Boolean(spec.prototypeFile),
            customPrototypeImported: Boolean(spec.customPrototypeImported),
            customFigmaSvgImported: Boolean(spec.customFigmaSvgImported),
          }
        );
      }
    }
    const canFigma = spec.mode === 'generate' || spec.mode === 'imported';
    return {
      designMode: nextMode,
      designSpec: spec,
      hasDesignPrototype: hasDesignPrototype(project.workspacePath),
      hasFigmaSvg: Boolean(readDesignFigmaSvgRaw(project.workspacePath) || canFigma),
      hasFigmaTokens: canFigma,
      hasDesignTokensCss: Boolean(readDesignTokensCss(project.workspacePath)),
      designRefs: spec.references,
    };
  }

  readProjectDesignArtifact(
    projectId: string,
    kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md',
    options?: { raw?: boolean; rawDownload?: boolean }
  ): { content: string; contentType: string; filename: string } {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const slug = project.slug || projectId.slice(0, 8);

    if (kind === 'prototype') {
      const rawHtml = readDesignPrototypeHtml(project.workspacePath);
      if (!rawHtml) throw new Error('Design prototype not found');
      const content = options?.raw
        ? rawHtml
        : prepareSandboxedPrototypeHtml(project.workspacePath, rawHtml, {
            includeStorageShim: !options?.rawDownload,
          });
      return {
        content,
        contentType: 'text/html; charset=utf-8',
        filename: `forgeflow-${slug}-prototype.html`,
      };
    }

    if (kind === 'figma-svg') {
      const svg =
        readDesignFigmaSvgRaw(project.workspacePath) ??
        renderFigmaSvgForDirection({
          workspacePath: project.workspacePath,
          projectName: project.name,
          requirement: project.requirement,
        });
      if (!svg) throw new Error('Figma SVG design export not found');
      return {
        content: svg,
        contentType: 'image/svg+xml; charset=utf-8',
        filename: `forgeflow-${slug}-figma.svg`,
      };
    }

    if (kind === 'figma-tokens') {
      const json = renderFigmaTokensForWorkspace(project.workspacePath, project.name);
      if (!json) throw new Error('Figma Variables JSON not found');
      return {
        content: json,
        contentType: 'application/json; charset=utf-8',
        filename: `forgeflow-${slug}-figma-tokens.json`,
      };
    }

    if (kind === 'tokens-css') {
      const css = readDesignTokensCss(project.workspacePath);
      if (!css) throw new Error('Design tokens CSS not found');
      return {
        content: css,
        contentType: 'text/css; charset=utf-8',
        filename: `forgeflow-${slug}-design-tokens.css`,
      };
    }

    const md = readDesignMarkdown(project.workspacePath);
    if (!md) throw new Error('DESIGN.md not found');
    return {
      content: md,
      contentType: 'text/markdown; charset=utf-8',
      filename: `forgeflow-${slug}-DESIGN.md`,
    };
  }

  readProjectDesignReference(
    projectId: string,
    filename: string
  ): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const safeName = path.basename(filename);
    const ref = readDesignReferenceBuffer(project.workspacePath, safeName);
    if (!ref) throw new Error(`Design reference not found: ${safeName}`);
    return ref;
  }

  readDesignPrototypeHtmlForRun(
    runId: string,
    directionId?: string | null,
    topology?: string | null,
    options?: { rawDownload?: boolean }
  ): string {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const html =
      directionId || topology
        ? renderPrototypeHtmlForDirection({
            workspacePath: project.workspacePath,
            projectName: project.name,
            requirement: project.requirement,
            directionId,
            topology,
          })
        : readDesignPrototypeHtml(project.workspacePath);
    if (!html) throw new Error('Design prototype not found');
    return prepareSandboxedPrototypeHtml(project.workspacePath, html, {
      includeStorageShim: !options?.rawDownload,
    });
  }

  readDesignFigmaSvgForRun(
    runId: string,
    directionId?: string | null,
    topology?: string | null
  ): string {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const svg = renderFigmaSvgForDirection({
      workspacePath: project.workspacePath,
      projectName: project.name,
      requirement: project.requirement,
      directionId,
      topology,
    });
    if (!svg) throw new Error('Figma SVG design export not available for this run');
    return svg;
  }

  readDesignFigmaTokensForRun(runId: string): string {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const json = renderFigmaTokensForWorkspace(project.workspacePath, project.name);
    if (!json) throw new Error('Figma Variables JSON export not available for this run');
    return json;
  }

  selectDesignDirectionForRun(
    runId: string,
    options: {
      directionId?: string | null;
      topology?: string | null;
      aestheticElementIds?: string[] | null;
      motionPresetId?: string | null;
    },
    actor = 'human-operator'
  ): DesignSpec {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const updated = selectDesignDirectionForWorkspace({
      workspacePath: project.workspacePath,
      projectName: project.name,
      requirement: project.requirement,
      directionId: options.directionId,
      topology: options.topology,
      aestheticElementIds: options.aestheticElementIds,
      motionPresetId: options.motionPresetId,
    });
    this.invalidateWorkspaceView(project.workspacePath);
    this.recordAudit(
      run,
      'design_direction_selected',
      run.currentStage,
      actor,
      updated.summary,
      {
        directionId: updated.selectedDirectionId,
        topology: updated.topology,
        aestheticElements: updated.aestheticElements.map((e) => e.id),
        motionPresetId: updated.motionProfile.id,
      }
    );
    return updated;
  }

  readDesignReferenceForRun(
    runId: string,
    filename: string
  ): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const safeName = path.basename(filename);
    const ref = readDesignReferenceBuffer(project.workspacePath, safeName);
    if (!ref) throw new Error(`Design reference not found: ${safeName}`);
    return ref;
  }

  readScreenshotBuffer(runId: string, filename: string): Buffer {
    const safeName = path.basename(filename);
    if (!isAllowedScreenshotName(safeName)) {
      throw new Error(`Unsupported screenshot artifact: ${safeName}`);
    }
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');
    const abs = path.join(project.workspacePath, '.pipeline', safeName);
    if (!fs.existsSync(abs)) {
      throw new Error(`Screenshot not found: ${safeName}`);
    }
    return fs.readFileSync(abs);
  }

  readArtifact(runId: string, filename: string): string {
    const safeName = path.basename(filename);
    return this.readWorkspaceFile(runId, path.join('.pipeline', safeName));
  }

  readWorkspaceFile(runId: string, relativePath: string): string {
    const run = this.db.getRun(runId);
    if (!run) throw new Error('Run not found');
    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error('Project not found');

    const normalized = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, '');
    if (path.basename(normalized).startsWith('.env') && path.basename(normalized) !== '.env.example') {
      throw new Error('SECURITY_BLOCKED: 不允许通过文件接口读取敏感 .env 文件');
    }
    const root = path.resolve(project.workspacePath);
    const target = path.resolve(root, normalized);
    if (
      !isRealPathInsideRoot(root, target) ||
      !fs.existsSync(target) ||
      fs.lstatSync(target).isSymbolicLink() ||
      !fs.statSync(target).isFile()
    ) {
      throw new Error(`File not found: ${normalized}`);
    }
    return redactSecrets(fs.readFileSync(target, 'utf8'));
  }

  exportRunReportMarkdown(runId: string): string {
    const detail = this.getRunDetail(runId);
    if (!detail) throw new Error(`Run not found: ${runId}`);

    const lines: string[] = [
      `# ForgeFlow 交付与留痕审计报告 — ${detail.project.name} (v${detail.run.iterationNo})`,
      '',
      `- **Project ID**: \`${detail.project.id}\` (创建人: ${detail.project.createdBy})`,
      `- **Run ID**: \`${detail.run.id}\` (触发人: ${detail.run.triggeredBy})`,
      `- **Profile / Sandbox**: \`${detail.project.resolvedProfileId ?? detail.project.requestedProfileId}\` / \`${detail.project.sandboxMode}\``,
      `- **Runner**: \`${detail.project.runnerId}\``,
      `- **最终状态**: \`${detail.run.status}\``,
      `- **Release Tag**: \`${detail.run.releaseTag ?? '—'}\``,
      ...(detail.run.branchName
        ? [`- **隔离分支 / PR**: \`${detail.run.branchName}\`${detail.run.prUrl ? ` (${detail.run.prUrl})` : ''}`]
        : []),
      `- **总耗时**: ${(detail.run.durationMs / 1000).toFixed(2)}s`,
      `- **Token / 估算成本**: ${detail.run.inputTokens} in / ${detail.run.outputTokens} out ($${detail.run.estimatedCostUsd.toFixed(4)})`,
      '',
      '## 1. 原始需求与迭代变更',
      detail.project.requirement,
    ];

    if (detail.run.changeRequest) {
      lines.push('', `### 本轮迭代需求 (v${detail.run.iterationNo})`, detail.run.changeRequest);
    }

    lines.push('', '## 2. 阶段执行与 Git 留痕', '| 阶段 | 状态 | Commit | 摘要 |', '|---|---|---|---|');
    for (const s of detail.stages) {
      lines.push(
        `| ${s.stageId} | ${s.status} | \`${s.commitSha?.slice(0, 7) ?? '—'}\` | ${(s.summary ?? '—').replace(/\|/g, '\\|')} |`
      );
    }

    if (detail.designSpec) {
      const ds = detail.designSpec;
      lines.push(
        '',
        '## 2.2 UI 设计契约与视觉方案',
        `- **生效模式**: \`${ds.mode}\`（来源: \`${ds.authoredBy ?? 'deterministic-engine'}\` · 拓扑: \`${ds.topology ?? '—'}\`）`,
        `- **主色 / 圆角 / 动效**: \`${ds.tokens.primaryColor}\` / \`${ds.tokens.borderRadius}\` / \`${ds.motionProfile?.name ?? '—'}\``,
        `- **Figma 协同资产**: ${ds.figmaSvgFile ? `\`${ds.figmaSvgFile}\` (可编辑多画板矢量分层稿)` : '—'}${ds.figmaTokensFile ? ` · \`${ds.figmaTokensFile}\` (W3C Figma Variables)` : ''}`,
        `- **摘要**: ${ds.summary}`
      );
    }

    if (detail.qualityScorecard) {
      const q = detail.qualityScorecard;
      lines.push(
        '',
        '## 2.5 代码与产品质量评分卡',
        `- **综合评分**: ${q.overallScore}/100（${q.passed ? 'PASSED' : 'FAILED'}）`,
        `- **代码质量**: ${q.codeQualityScore}/100 · **需求 AC 覆盖率**: ${q.acCoveragePercent}% (${q.coveredAcIds.length}/${q.specAcIds.length}) · **产品就绪度**: ${q.productReadinessScore}/100`,
        `- **阻塞项**: ${q.blockers.length} · **警告项**: ${q.warnings.length}`
      );
    }

    if (detail.codeReviewReport) {
      const cr = detail.codeReviewReport;
      lines.push(
        '',
        '## 2.55 独立对抗式代码审查报告',
        `- **审查结论**: ${cr.approved ? 'APPROVED' : 'BLOCKED'} (${cr.reviewer}) — ${cr.summary}`
      );
      for (const f of cr.findings) {
        lines.push(`  - [${f.severity.toUpperCase()} / ${f.category}] \`${f.file}\` ${f.title}: ${f.detail}`);
      }
    }

    if (detail.verificationReport) {
      const v = detail.verificationReport;
      lines.push(
        '',
        '## 2.6 四维运行时验证报告（UI契约 · 动态安全DAST · 弱网断连韧性 · 并发性能基线）',
        `- **验证结论**: ${v.overallScore}/100（${v.passed ? 'PASSED' : 'FAILED'}）`,
        `- **分项得分**: UI契约 ${v.dimensions.uiContract.score} · 安全DAST ${v.dimensions.securityDast.score} · 弱网韧性 ${v.dimensions.networkResilience.score} · 性能基线 ${v.dimensions.performanceBaseline.score}`
      );
      if (v.performance) {
        lines.push(
          `- **并发压测基线**: ${v.performance.concurrency} 并发 · 错误率 ${v.performance.errorRatePercent}% · P50=${v.performance.p50Ms}ms · P95=${v.performance.p95Ms}ms · 吞吐 ${v.performance.rps} req/s`
        );
      }
      if (v.mutationTest) {
        lines.push(
          `- **增量变异测试（防 AI 写水测试）**: 得分 ${v.mutationTest.scorePercent}%（击杀 ${v.mutationTest.killed}/${v.mutationTest.totalMutants} 个变异体 · ${v.mutationTest.passed ? 'PASSED' : 'FAILED'}）`
        );
      }
      if (v.visualDiff) {
        lines.push(
          `- **Argos 像素基线回归对比**: 最大像素变化 ${v.visualDiff.maxDiffPercent}%（${v.visualDiff.passed ? 'PASSED' : 'FAILED'}）`
        );
      }
      if (v.shadowReplay) {
        lines.push(
          `- **影子流量回放（生产 vs 预发）**: ${v.shadowReplay.endpoints.length} 条只读契约比对（${v.shadowReplay.passed ? 'PASSED' : 'FAILED'}）`
        );
      }
      for (const c of v.checks) {
        lines.push(`  - [${c.passed ? 'PASS' : 'FAIL'}] \`${c.id}\` ${c.title} (${c.durationMs}ms): ${c.detail}`);
      }
      if (v.visualQa) {
        lines.push(
          '',
          '### 多模态 AI 视觉 QA（截图排版与白屏审查）',
          `- **模式 / 评分**: \`${v.visualQa.mode}\` (${v.visualQa.provider}) · ${v.visualQa.score}/100 · ${v.visualQa.passed ? 'PASSED' : 'FAILED'}`,
          `- **摘要**: ${v.visualQa.summary}`
        );
        for (const vf of v.visualQa.findings) {
          lines.push(`  - [${vf.severity.toUpperCase()} / ${vf.category}] \`${vf.screenshot}\` ${vf.title}: ${vf.detail}`);
        }
      }
      if (Array.isArray(v.scenarioResults) && v.scenarioResults.length > 0) {
        lines.push('', '### 业务验收剧本逐步留痕');
        for (const sc of v.scenarioResults) {
          lines.push(`- **${sc.title}** (\`${sc.kind}\` · ${sc.passed ? 'PASSED' : 'FAILED'} · ${sc.durationMs}ms)`);
          for (const st of sc.steps) {
            lines.push(
              `  - Step ${st.index} [${st.passed ? 'OK' : 'FAIL'}] \`${st.action}\` ${st.summary} (${st.durationMs}ms)${st.error ? ` — ${st.error}` : ''}`
            );
          }
          if (sc.forensics) {
            lines.push(
              `  - 现场取证: URL=\`${sc.forensics.currentUrl ?? '—'}\` · ConsoleErrors=${sc.forensics.consoleErrors.length} · FailedAPI=${sc.forensics.failedNetworkRequests.length}${sc.forensics.failureScreenshot ? ` · 截图=\`${sc.forensics.failureScreenshot}\`` : ''}`
            );
          }
        }
      }
    }

    if (detail.incidents.length > 0 || detail.releaseTags.length > 0) {
      lines.push('', '## 2.7 线上运维、历史版本与事故闭环记录');
      lines.push(`- **可回滚历史 Release Tags**: ${detail.releaseTags.length > 0 ? detail.releaseTags.map((t) => `\`${t}\``).join(', ') : '暂无'}`);
      for (const inc of detail.incidents) {
        lines.push(
          `- [${inc.status.toUpperCase()} / ${inc.severity.toUpperCase()}] **${inc.title}** (来源: ${inc.source}${inc.rollbackTag ? ` · 已回滚至 \`${inc.rollbackTag}\`` : ''}${inc.hotfixRunId ? ` · 热修 Run \`${inc.hotfixRunId.slice(0, 8)}\`` : ''})`
        );
      }
    }

    lines.push('', '## 3. 人工审批卡点记录');
    if (detail.gates.length === 0) {
      lines.push('- 本轮运行未配置人工卡点（无人值守模式）。');
    } else {
      for (const g of detail.gates) {
        lines.push(
          `- **${g.title}** (\`${g.gateKey}\`): \`${g.status}\`${g.resolvedBy ? ` by ${g.resolvedBy}` : ''}${g.reviewerNote ? ` — 批注：${g.reviewerNote}` : ''}`
        );
      }
    }

    lines.push('', '## 4. 自动修复闭环与防死循环记录');
    if (detail.repairs.length === 0) {
      lines.push('- 本轮运行未触发 Bug 自愈修复。');
    } else {
      for (const r of detail.repairs) {
        lines.push(
          `### ${r.sliceId} · 第 ${r.attemptNo} 轮 (${r.gateLayer}, fp=\`${r.errorFingerprint}\`, verdict=\`${r.loopVerdict}\`) — ${r.passed ? 'PASSED' : 'FAILED'}`,
          `- **SHA-256 测试锁**: ${r.testLockValid ? '完整' : '被破坏'}`,
          `- **根因**: ${r.rootCause}`,
          '```diff',
          r.gitDiff,
          '```'
        );
      }
    }

    lines.push('', '## 5. 全程审计事件时间轴');
    for (const ev of detail.events) {
      lines.push(`- \`${ev.createdAt}\` [${ev.stageId ?? 'SYSTEM'}] **${ev.actor}** (${ev.eventType}): ${ev.message}`);
    }

    return `${redactSecrets(lines.join('\n'))}\n`;
  }

  private scheduleExecution(runId: string, fromStage: StageId, feedback: string | null): void {
    const controller = new AbortController();
    this.abortControllers.set(runId, controller);
    const projectId = this.db.getRun(runId)?.projectId ?? runId;

    const { promise } = this.queue.enqueue(
      runId,
      async () => {
        if (controller.signal.aborted) return;
        try {
          await this.executeFromStage(runId, fromStage, feedback, controller.signal);
        } catch (err) {
          const run = this.db.getRun(runId);
          if (!run) return;
          const msg = redactSecrets(err instanceof Error ? err.message : String(err));
          if (controller.signal.aborted || msg === 'RUN_CANCELLED') {
            return;
          }
          this.markActiveRunningStages(run, 'failed', msg);
          this.db.updateRun(runId, {
            status: 'failed',
            errorMessage: msg,
            finishedAt: new Date().toISOString(),
          });
          this.db.updateProject(run.projectId, { status: 'failed' });
          this.recordAudit(run, 'run_failed', run.currentStage, 'orchestrator', `流水线异常终止：${msg}`, {
            error: msg,
          });
          this.emitStream('run_updated', run.projectId, runId, { status: 'failed', errorMessage: msg });
          void this.notify(run, 'run_failed', '流水线执行失败', msg);
        } finally {
          await this.flushRunLogWrites(runId);
          this.activeExecutions.delete(runId);
          this.abortControllers.delete(runId);
          this.pruneLiveLogsMemory();
        }
      },
      projectId
    );

    this.activeExecutions.set(runId, promise);
  }

  private async executeFromStage(
    runId: string,
    startStage: StageId,
    initialFeedback: string | null,
    signal: AbortSignal
  ): Promise<void> {
    const startIdx = PIPELINE_STAGES.findIndex((s) => s.id === startStage);
    if (startIdx < 0) throw new Error(`Invalid stage: ${startStage}`);

    let feedback = initialFeedback;

    for (let i = startIdx; i < PIPELINE_STAGES.length; i += 1) {
      if (signal.aborted) return;

      const stageMeta = PIPELINE_STAGES[i]!;
      const run = this.db.getRun(runId)!;
      const project = this.db.getProject(run.projectId)!;

      await ensureGitRepoAsync(project.workspacePath);
      this.db.updateRun(runId, { currentStage: stageMeta.id, status: 'running' });
      this.db.updateProject(project.id, { status: 'running' });
      const stageStartMs = Date.now();
      const stageStartIso = new Date(stageStartMs).toISOString();

      this.upsertStage(run, {
        stageId: stageMeta.id,
        status: 'running',
        summary: `正在执行 ${stageMeta.label}...`,
        commitSha: null,
        artifactFiles: [],
        startedAt: stageStartIso,
        finishedAt: null,
      });

      this.recordAudit(
        run,
        'stage_started',
        stageMeta.id,
        'orchestrator',
        `进入阶段 ${stageMeta.order}/6：${stageMeta.label}`,
        { runnerId: project.runnerId, sandboxMode: project.sandboxMode, iterationNo: run.iterationNo }
      );

      let outcome: { summary: string; artifacts: string[]; pausedForGate?: boolean };
      try {
        outcome = await this.runSingleStage(project, run, stageMeta.id, feedback, signal);
      } catch (stageErr) {
        const failedElapsedMs = Date.now() - stageStartMs;
        this.db.addRunUsage(runId, {
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          durationMs: failedElapsedMs,
        });
        const errMsg = redactSecrets(
          stageErr instanceof Error ? stageErr.message : String(stageErr)
        );
        const cancelled = signal.aborted || errMsg === 'RUN_CANCELLED';
        this.upsertStage(run, {
          stageId: stageMeta.id,
          status: cancelled ? 'blocked' : 'failed',
          summary: errMsg.slice(0, 240),
          commitSha: null,
          artifactFiles: [],
          startedAt: stageStartIso,
          finishedAt: new Date().toISOString(),
        });
        throw stageErr;
      }
      feedback = null;

      const elapsedMs = Date.now() - stageStartMs;
      this.db.addRunUsage(runId, {
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        durationMs: elapsedMs,
      });

      if (signal.aborted || outcome.pausedForGate) {
        await this.flushRunLogWrites(runId);
        this.invalidateWorkspaceView(project.workspacePath);
        return;
      }

      await this.flushRunLogWrites(runId);
      const commitSha = await commitAllAsync(
        project.workspacePath,
        `chore(pipeline): v${run.iterationNo} ${stageMeta.id} — ${outcome.summary.slice(0, 68)}`
      );
      this.invalidateWorkspaceView(project.workspacePath);

      this.upsertStage(run, {
        stageId: stageMeta.id,
        status: 'completed',
        summary: outcome.summary,
        commitSha,
        artifactFiles: outcome.artifacts,
        startedAt: stageStartIso,
        finishedAt: new Date().toISOString(),
      });

      this.recordAudit(
        run,
        'stage_completed',
        stageMeta.id,
        'orchestrator',
        `完成阶段 ${stageMeta.label}（${(elapsedMs / 1000).toFixed(2)}s, Commit: ${commitSha?.slice(0, 7) ?? 'none'}）`,
        { summary: outcome.summary, commitSha, elapsedMs, artifacts: outcome.artifacts }
      );

      const updatedRun = this.db.getRun(runId)!;
      if (updatedRun.estimatedCostUsd > updatedRun.maxBudgetUsd) {
        this.pauseAtGate(
          updatedRun,
          stageMeta.id,
          'GATE_BUDGET_EXCEEDED',
          `成本预算熔断：当前 $${updatedRun.estimatedCostUsd.toFixed(4)} 超出上限 $${updatedRun.maxBudgetUsd.toFixed(2)}`,
          '为防止异常循环烧毁预算，流水线已自动暂停。确认可继续放行或直接终止。'
        );
        return;
      }

      const gateSpec = stageMeta.gateAfter;
      const shouldPause =
        gateSpec &&
        ((gateSpec.id === 'GATE_0_PRD' && project.requirePrdGate) ||
          (gateSpec.id === 'GATE_1_SPEC' && project.requireGate1) ||
          (gateSpec.id === 'GATE_1B_TESTS' && project.requireTestGate) ||
          (gateSpec.id === 'GATE_2_RELEASE' && project.requireGate2));

      if (gateSpec && shouldPause) {
        this.pauseAtGate(updatedRun, stageMeta.id, gateSpec.id, gateSpec.title, gateSpec.description);
        return;
      }
    }

    const doneRun = this.db.getRun(runId)!;
    const finishedAt = new Date().toISOString();
    this.db.updateRun(runId, { status: 'completed', finishedAt });
    this.db.updateProject(doneRun.projectId, { status: 'completed', updatedAt: finishedAt });

    // Auto-resolve any production incident linked to this Hotfix run!
    const linkedIncident = this.db.findIncidentByHotfixRunId(runId);
    if (linkedIncident && linkedIncident.status !== 'resolved') {
      const resolved = this.db.updateIncident(linkedIncident.id, {
        status: 'resolved',
        resolvedAt: finishedAt,
      })!;
      this.recordAudit(
        doneRun,
        'incident_resolved',
        'S6_DEPLOY_VERIFY',
        'auto-hotfix',
        `热修版本 ${doneRun.releaseTag ?? `v${doneRun.iterationNo}`} 验证上线，线上事故「${linkedIncident.title}」已自动闭环`,
        { incidentId: linkedIncident.id, releaseTag: doneRun.releaseTag }
      );
      this.emitStream('incident_updated', doneRun.projectId, runId, { incident: resolved });
    }

    this.recordAudit(
      doneRun,
      'run_completed',
      'S6_DEPLOY_VERIFY',
      'orchestrator',
      `迭代 v${doneRun.iterationNo} 全部 6 个阶段完成，已发布、验证并留痕。`,
      { releaseTag: doneRun.releaseTag }
    );
    this.emitStream('run_updated', doneRun.projectId, runId, { status: 'completed', finishedAt });
    void this.notify(
      doneRun,
      'run_completed',
      '软件交付完成',
      `迭代 v${doneRun.iterationNo} 全部门禁通过，Release Tag: ${doneRun.releaseTag ?? 'none'}`
    );
  }

  private async invokeRunner(
    project: ProjectRecord,
    run: RunRecord,
    ctx: Omit<AgentTaskContext, 'iterationNo' | 'changeRequest' | 'onLog'>
  ): Promise<AgentTaskResult> {
    const runner = this.runners.get(project.runnerId);
    const res = await runner.runTask({
      ...ctx,
      stackPreferences: ctx.stackPreferences ?? project.stackPreferences ?? null,
      iterationNo: run.iterationNo,
      changeRequest: run.changeRequest,
      onLog: (chunk, stream) => {
        this.appendLiveLog(
          run,
          ctx.stageId,
          `${project.runnerId}:${ctx.role}`,
          stream,
          chunk,
          project.workspacePath
        );
      },
    });
    this.invalidateWorkspaceView(project.workspacePath);
    if (res.rawOutput && runner.info.kind === 'builtin') {
      this.appendLiveLog(
        run,
        ctx.stageId,
        `${project.runnerId}:${ctx.role}`,
        'stdout',
        `${res.summary}\n`,
        project.workspacePath
      );
    }
    if (res.usage) {
      this.db.addRunUsage(run.id, {
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        estimatedCostUsd: res.usage.estimatedCostUsd,
        durationMs: 0,
      });
    }
    return res;
  }

  private async runSingleStage(
    project: ProjectRecord,
    run: RunRecord,
    stageId: StageId,
    humanFeedback: string | null,
    signal: AbortSignal
  ): Promise<{ summary: string; artifacts: string[]; pausedForGate?: boolean }> {
    const profile = this.resolveProjectProfile(project);

    if (stageId === 'S1_PRD_STACK') {
      const baseline = captureBrownfieldBaseline(project.workspacePath);
      if (baseline.isBrownfield) {
        this.recordAudit(
          run,
          'brownfield_detected',
          stageId,
          'brownfield-adapter',
          `识别为存量旧仓库（技术栈: ${baseline.detectedStack} · 基线 Commit: ${baseline.baseCommitSha?.slice(0, 7) ?? 'none'}），自动启用 Diff-Only 增量质量/安全门禁与仓库原生命令探测`,
          { detectedStack: baseline.detectedStack, detectedCommands: baseline.detectedCommands }
        );
      }

      const { profile: selected, reason } = recommendProfile(
        `${project.requirement}\n${run.changeRequest ?? ''}`,
        project.resolvedProfileId ?? project.requestedProfileId
      );
      this.db.updateProject(project.id, { resolvedProfileId: selected.id });
      this.recordAudit(run, 'profile_selected', stageId, 'product-analyst', reason, {
        profileId: selected.id,
        targetType: selected.targetType,
      });

      const res = await this.invokeRunner(project, run, {
        role: 'product-analyst',
        stageId,
        projectName: project.name,
        slug: project.slug,
        requirement: project.requirement,
        profile: selected,
        workspacePath: project.workspacePath,
        humanFeedback,
        signal,
      });
      this.assertRequiredFiles(project.workspacePath, ['.pipeline/01-prd.md'], {
        runnerId: project.runnerId,
        rawOutput: res.rawOutput,
      });
      return { summary: res.summary, artifacts: res.filesWritten };
    }

    if (stageId === 'S2_ARCH_DB') {
      const baseline = loadBrownfieldBaseline(project.workspacePath);
      const isBrownfield = baseline
        ? baseline.isBrownfield
        : Boolean(project.repoUrl || hasExistingCodebase(project.workspacePath));
      const runnerInfo = this.runners.get(project.runnerId).info;
      const isGenerativeRunner = runnerInfo.kind !== 'builtin';

      // Extract VLM Visual DNA upfront if imported design mockups/moodboards exist
      const existingDesign = loadDesignSpec(project.workspacePath);
      if (
        existingDesign?.mode === 'imported' &&
        existingDesign.references.length > 0 &&
        !existingDesign.visualDna
      ) {
        const dna = await extractDesignVisualDnaWithVlm(project.workspacePath);
        if (dna) {
          attachVisualDnaToDesignSpec(project.workspacePath, project.name, dna);
          this.recordAudit(
            run,
            'design_visual_dna_extracted',
            stageId,
            'visual-qa',
            '已通过多模态 VLM 从导入设计稿中提取视觉 DNA 并写入 DESIGN.md',
            { referenceCount: existingDesign.references.length }
          );
        }
      }

      const asksForVisualChange = Boolean(
        humanFeedback?.trim() ||
          (run.changeRequest &&
            /界面|视觉|设计|配色|风格|主题|动画|动效|布局|改版|ui|ux|design|theme|layout|style|animation/i.test(
              run.changeRequest
            ))
      );
      const hasPriorGreenfieldPrototype =
        run.iterationNo > 1 && hasDesignPrototype(project.workspacePath) && !asksForVisualChange;

      const wantsCreativeDirectorPass =
        isGenerativeRunner &&
        !isBrownfield &&
        !hasPriorGreenfieldPrototype &&
        !(existingDesign?.customPrototypeImported && !asksForVisualChange) &&
        profile.targetType !== 'api' &&
        project.designMode !== 'preserve-existing' &&
        project.designMode !== 'imported' &&
        existingDesign?.mode !== 'imported';

      // Pre-seed deterministic files ONLY for builtin/offline or brownfield/imported modes
      const preFiles: string[] = [];
      if (!wantsCreativeDirectorPass) {
        const preDesign = ensureDesignArtifactsForS2({
          workspacePath: project.workspacePath,
          projectName: project.name,
          requirement: project.requirement,
          requestedMode: project.designMode,
          isBrownfield,
          targetType: profile.targetType,
          humanFeedback,
        });
        preFiles.push(...preDesign.filesWritten);
      }

      // Pass 1: Solution Architect (pure system architecture, API contracts & DB DDL)
      const res = await this.invokeRunner(project, run, {
        role: 'solution-architect',
        stageId,
        projectName: project.name,
        slug: project.slug,
        requirement: project.requirement,
        profile,
        workspacePath: project.workspacePath,
        humanFeedback,
        signal,
      });
      this.assertRequiredFiles(project.workspacePath, ['.pipeline/02-spec.md'], {
        runnerId: project.runnerId,
        rawOutput: res.rawOutput,
      });

      // Pass 2: Dedicated Creative Art Director + Closed-Loop Headless Render & VLM Critique Polish
      const creativeFiles: string[] = [];
      if (wantsCreativeDirectorPass) {
        const refDnaRel = '.pipeline/reference-url-dna.json';
        const refDnaAbs = path.join(project.workspacePath, refDnaRel);
        if (!fs.existsSync(refDnaAbs)) {
          const existingDs = loadDesignSpec(project.workspacePath);
          const refUrl = findFirstPublicHttpsReferenceUrl(
            `${project.requirement}\n${existingDs?.designNotes ?? ''}`
          );
          if (refUrl) {
            const refShotAbs = path.join(project.workspacePath, '.pipeline/reference-url-desktop.png');
            const urlDna = await extractLiveWebsiteStyleDna(refUrl, {
              saveScreenshotPath: refShotAbs,
            });
            if (urlDna) {
              fs.mkdirSync(path.dirname(refDnaAbs), { recursive: true });
              fs.writeFileSync(refDnaAbs, `${JSON.stringify(urlDna, null, 2)}\n`, 'utf8');
              creativeFiles.push(refDnaRel);
              if (urlDna.screenshotFile) {
                creativeFiles.push(`.pipeline/${urlDna.screenshotFile}`);
              }
              this.recordAudit(
                run,
                'reference_url_style_extracted',
                stageId,
                'aesthetic-intelligence',
                `已实时解析对标网站结构与视觉 DNA（${urlDna.url} · ${urlDna.polarity} · 主强调色 ${urlDna.accentColor} · 导航 ${urlDna.navItems?.length ?? 0} 项 · 区块 ${urlDna.sections?.length ?? 0} 段）`,
                {
                  url: urlDna.url,
                  polarity: urlDna.polarity,
                  accentColor: urlDna.accentColor,
                  navCount: urlDna.navItems?.length ?? 0,
                  sectionCount: urlDna.sections?.length ?? 0,
                  screenshotFile: urlDna.screenshotFile ?? null,
                }
              );
            } else {
              this.recordAudit(
                run,
                'reference_url_extract_failed',
                stageId,
                'aesthetic-intelligence',
                `参考网站 ${refUrl} 当前无法由无头浏览器直接拉取（可能受反爬验证或网络阻断），已回退为领域审美引擎方案`,
                { url: refUrl }
              );
            }
          }
        }

        const protoAbs = path.join(project.workspacePath, DESIGN_PROTOTYPE_REL);
        let bestValidProtoHtml: string | null = null;
        let bestValidProtoScore = -1;
        const snapshotValidProto = (scoreHint: number) => {
          if (!fs.existsSync(protoAbs)) return;
          const candidate = fs.readFileSync(protoAbs, 'utf8');
          if (candidate.trim().length < 900) return;
          const check = inspectPrototypeStaticIntegrity(candidate);
          if (!check.hasFatalSyntaxOrTagError && scoreHint >= bestValidProtoScore) {
            bestValidProtoHtml = candidate;
            bestValidProtoScore = scoreHint;
          }
        };

        const cdRes = await this.invokeRunner(project, run, {
          role: 'creative-director',
          stageId,
          projectName: project.name,
          slug: project.slug,
          requirement: project.requirement,
          profile,
          workspacePath: project.workspacePath,
          humanFeedback,
          signal,
        });
        creativeFiles.push(...cdRes.filesWritten);
        snapshotValidProto(0);

        const maxPrototypeVerifyPasses = 2;
        let ranUnverifiedPolish = false;
        for (let protoPass = 1; protoPass <= maxPrototypeVerifyPasses; protoPass += 1) {
          const critique = await captureAndCritiqueDesignPrototype(
            project.workspacePath,
            project.requirement
          );
          if (!critique) break;
          ranUnverifiedPolish = false;
          snapshotValidProto(critique.aestheticScore);

          const hasDetBugs = (critique.deterministicViolations?.length ?? 0) > 0;
          const shouldPolish =
            critique.needsPolish &&
            Boolean(critique.actionableFeedback) &&
            !signal.aborted &&
            (protoPass === 1 || hasDetBugs);

          this.recordAudit(
            run,
            'design_prototype_visual_critique',
            stageId,
            'creative-director-vlm',
            `S2 原型无头渲染与交互实测（第 ${protoPass} 轮）评分 ${critique.aestheticScore}/100${shouldPolish ? '（触发自动修复打磨）' : '（布局与交互达标）'}：${critique.critiqueSummary}`,
            {
              round: protoPass,
              aestheticScore: critique.aestheticScore,
              needsPolish: critique.needsPolish,
              deterministicViolations: critique.deterministicViolations?.length ?? 0,
              verifiedInteractions: critique.verifiedInteractions ?? 0,
            }
          );

          if (!shouldPolish) break;

          const patchPreferenceNote =
            hasDetBugs && (critique.deterministicViolations?.length ?? 0) <= 3
              ? '\nIMPORTANT: Prefer minimal standalone Aider SEARCH/REPLACE patch blocks on `.pipeline/design-prototype.html` to fix ONLY these specific issues instead of re-emitting the entire 30KB HTML file (prevents max_tokens truncation!).'
              : '';
          const polishRes = await this.invokeRunner(project, run, {
            role: 'creative-director',
            stageId,
            projectName: project.name,
            slug: project.slug,
            requirement: project.requirement,
            profile,
            workspacePath: project.workspacePath,
            humanFeedback,
            visualCritique: `${critique.critiqueSummary}\n${critique.actionableFeedback}${patchPreferenceNote}`,
            signal,
          });
          creativeFiles.push(...polishRes.filesWritten);
          ranUnverifiedPolish = true;
        }

        // Verify the final polish pass if one ran on the last loop iteration; roll back to bestValidProtoHtml
        // if it got truncated, introduced fatal syntax/tag errors, or regressed below the best verified draft!
        if (ranUnverifiedPolish && fs.existsSync(protoAbs)) {
          const finalHtml = fs.readFileSync(protoAbs, 'utf8');
          const finalIntegrity = inspectPrototypeStaticIntegrity(finalHtml);
          if (finalIntegrity.hasFatalSyntaxOrTagError && bestValidProtoHtml) {
            fs.writeFileSync(protoAbs, bestValidProtoHtml, 'utf8');
            this.recordAudit(
              run,
              'design_prototype_rollback',
              stageId,
              'design-system',
              `最终打磨轮次产出了截断或语法异常的 HTML，已自动回滚至先前通过校验的最佳版本（评分 ${bestValidProtoScore}/100）`,
              { reason: finalIntegrity.violations.slice(0, 3) }
            );
          } else if (!finalIntegrity.hasFatalSyntaxOrTagError && !signal.aborted) {
            const finalCritique = await captureAndCritiqueDesignPrototype(
              project.workspacePath,
              project.requirement
            );
            if (
              finalCritique &&
              bestValidProtoHtml &&
              finalCritique.aestheticScore < bestValidProtoScore &&
              (finalCritique.deterministicViolations?.length ?? 0) > 0
            ) {
              fs.writeFileSync(protoAbs, bestValidProtoHtml, 'utf8');
              this.recordAudit(
                run,
                'design_prototype_rollback',
                stageId,
                'design-system',
                `最终打磨轮次无头实测退化（${finalCritique.aestheticScore} < ${bestValidProtoScore}），已自动回滚至最佳已验证版本`,
                { finalScore: finalCritique.aestheticScore, restoredScore: bestValidProtoScore }
              );
            }
          }
        } else if (bestValidProtoHtml && fs.existsSync(protoAbs)) {
          const finalHtml = fs.readFileSync(protoAbs, 'utf8');
          if (inspectPrototypeStaticIntegrity(finalHtml).hasFatalSyntaxOrTagError) {
            fs.writeFileSync(protoAbs, bestValidProtoHtml, 'utf8');
          }
        }
      }

      // Preserve AI Art Director's original DESIGN.md, design-tokens.css & prototype; fallback/heal only if missing or sloppy
      const designOut = ensureDesignArtifactsForS2({
        workspacePath: project.workspacePath,
        projectName: project.name,
        requirement: project.requirement,
        requestedMode: project.designMode,
        isBrownfield,
        targetType: profile.targetType,
        humanFeedback: wantsCreativeDirectorPass ? null : humanFeedback,
        preserveAgentAuthored:
          wantsCreativeDirectorPass ||
          (hasPriorGreenfieldPrototype && existingDesign?.authoredBy === 'ai-art-director'),
      });
      this.recordAudit(
        run,
        'design_spec_prepared',
        stageId,
        'design-system',
        designOut.spec.summary,
        {
          mode: designOut.spec.mode,
          authoredBy: designOut.spec.authoredBy,
          topology: designOut.spec.topology,
          isBrownfield,
          hasPrototype: Boolean(designOut.spec.prototypeFile),
          healedSlopPrototype: Boolean(designOut.healedSlopPrototype),
          referenceCount: designOut.spec.references.length,
        }
      );

      const allArtifacts = [
        ...new Set([
          ...preFiles,
          ...res.filesWritten,
          ...creativeFiles,
          ...designOut.filesWritten,
        ]),
      ];
      return {
        summary: `${res.summary}；${designOut.spec.summary}`,
        artifacts: allArtifacts,
      };
    }

    if (stageId === 'S3_TASKS_TESTS') {
      const scaffoldFiles: string[] = [];
      if (!hasExistingCodebase(project.workspacePath)) {
        scaffoldFiles.push(
          ...profile.scaffold(project.workspacePath, {
            projectName: project.name,
            slug: project.slug,
            requirement: project.requirement,
            stackPreferences: project.stackPreferences ?? null,
          })
        );
        this.recordAudit(
          run,
          'profile_scaffolded',
          stageId,
          'orchestrator',
          `已初始化 ${profile.id} 基础契约骨架（${scaffoldFiles.length} 个文件）`,
          { profileId: profile.id, files: scaffoldFiles }
        );

        const designSpec = loadDesignSpec(project.workspacePath);
        const runner = this.runners.get(project.runnerId);
        if (
          (profile.targetType === 'web' || profile.targetType === 'mobile') &&
          designSpec?.mode !== 'preserve-existing' &&
          hasDesignPrototype(project.workspacePath) &&
          (runner.info.kind !== 'builtin' || designSpec?.authoredBy === 'user-edited')
        ) {
          const promoted = promoteDesignPrototypeToPublic(project.workspacePath);
          if (promoted.promoted) {
            scaffoldFiles.push(...promoted.filesWritten);
            this.recordAudit(
              run,
              'design_prototype_promoted',
              stageId,
              'design-system',
              `已将确认后的 S2 设计稿 1:1 注入前端预览骨架（${promoted.filesWritten.join(', ')}），确保 Web / 移动端预览与设计稿像素级同源`,
              { files: promoted.filesWritten }
            );
          }
        }
      }

      const res = await this.invokeRunner(project, run, {
        role: 'qa-engineer',
        stageId,
        projectName: project.name,
        slug: project.slug,
        requirement: project.requirement,
        profile,
        workspacePath: project.workspacePath,
        humanFeedback,
        signal,
      });

      this.assertRequiredFiles(project.workspacePath, ['.pipeline/03-tasks.json'], {
        runnerId: project.runnerId,
        rawOutput: res.rawOutput,
      });
      const tasks = this.loadTaskSlices(project.workspacePath);
      const lockedSet = new Set(tasks.flatMap((t) => t.testFiles));
      if (fs.existsSync(path.join(project.workspacePath, ACCEPTANCE_SCENARIOS_FILE))) {
        lockedSet.add(ACCEPTANCE_SCENARIOS_FILE);
      }
      const lockedFiles = [...lockedSet];

      // Pre-lock sanity check: never SHA-256 lock a syntactically broken JS/MJS test file or invalid JSON scenarios file
      const validateLockedFilesSyntax = (): string[] => {
        const errors: string[] = [];
        for (const rel of lockedFiles) {
          const abs = path.join(project.workspacePath, rel);
          if (!fs.existsSync(abs)) continue;
          if (rel.endsWith('.json')) {
            try {
              JSON.parse(fs.readFileSync(abs, 'utf8'));
            } catch (e) {
              errors.push(`${rel}: JSON 解析失败 (${e instanceof Error ? e.message : String(e)})`);
            }
          } else if (/\.(?:m?js|cjs)$/i.test(rel)) {
            try {
              execFileSync(process.execPath, ['--check', abs], {
                stdio: 'pipe',
                timeout: 10_000,
              });
            } catch (e) {
              const stderr =
                e && typeof e === 'object' && 'stderr' in e
                  ? String((e as { stderr?: Buffer | string }).stderr ?? '').trim()
                  : '';
              errors.push(`${rel}: JS 语法校验失败 (${(stderr || String(e)).slice(0, 260)})`);
            }
          }
        }
        // Pre-lock L1_SECURITY check: never SHA-256 lock a test file that would fail L1_SECURITY in S4 (prevents Catch-22 deadlock!)
        const preLockSec = scanWorkspaceSecurity(project.workspacePath, {
          changedFilesOnly: lockedFiles,
        });
        if (!preLockSec.passed) {
          for (const f of preLockSec.findings) {
            errors.push(`[L1_SECURITY ${f.rule}] ${f.file}: ${f.detail}`);
          }
        }
        return errors;
      };

      const preLockErrors = validateLockedFilesSyntax();
      if (preLockErrors.length > 0 && this.runners.get(project.runnerId).info.kind !== 'builtin') {
        this.recordAudit(
          run,
          'test_prelock_syntax_heal',
          stageId,
          'qa-engineer',
          `加锁前检测到验收测试/剧本语法异常，自动触发 1 轮修复后再加锁：${preLockErrors.join('；')}`,
          { errors: preLockErrors }
        );
        const healRes = await this.invokeRunner(project, run, {
          role: 'qa-engineer',
          stageId,
          projectName: project.name,
          slug: project.slug,
          requirement: project.requirement,
          profile,
          workspacePath: project.workspacePath,
          humanFeedback: `Pre-lock syntax check failed on your generated test/scenario files — fix these syntax/JSON errors cleanly before locking:\n${preLockErrors.join('\n')}`,
          signal,
        });
        res.filesWritten.push(...healRes.filesWritten);
      }

      const manifest = computeTestLock(project.workspacePath, lockedFiles);
      const lockRel = '.pipeline/test-lock.json';
      fs.writeFileSync(
        path.join(project.workspacePath, lockRel),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8'
      );

      this.recordAudit(
        run,
        'test_lock_created',
        stageId,
        'qa-engineer',
        `已为 ${lockedFiles.length} 个验收测试文件建立 SHA-256 哈希锁`,
        { lockedFiles }
      );
      return {
        summary: res.summary,
        artifacts: [...scaffoldFiles, ...res.filesWritten, lockRel],
      };
    }

    if (stageId === 'S4_BUILD_HEAL') {
      return this.runBuildAndSelfHealStage(project, run, profile, humanFeedback, signal);
    }

    if (stageId === 'S5_STAGE_VERIFY') {
      const bf = this.resolveBrownfieldContext(project, profile);
      if (bf.commands.deploy) {
        const deployRes = await this.runProfileCommand(
          project,
          run,
          stageId,
          'deploy',
          bf.commands.deploy,
          signal
        );
        if (!deployRes.ok) throw new Error(`预发部署失败：${deployRes.output}`);
      }
      const stageDeploy = await executeDeployAdapter({
        project,
        run,
        environment: 'staging',
      });
      this.recordAudit(
        run,
        stageDeploy.ok ? 'deploy_adapter_succeeded' : 'deploy_adapter_failed',
        stageId,
        `deploy(${stageDeploy.target})`,
        stageDeploy.detail,
        { environment: 'staging', deployedUrl: stageDeploy.deployedUrl }
      );
      if (!stageDeploy.ok) throw new Error(`外部预发部署失败：${stageDeploy.detail}`);

      const maxS5Repairs = Math.min(3, Math.max(0, run.maxRepairAttempts));
      const s5LoopGuardApproved = this.db
        .listGates(run.id)
        .some((g) => g.gateKey === 'GATE_LOOP_GUARD' && g.status === 'approved');
      const s5LoopGuard = new RepairLoopGuard(
        computeWorkspaceStateHash(project.workspacePath),
        s5LoopGuardApproved ? { maxFilesPerRepair: 16, maxLinesPerRepair: 2400 } : undefined
      );
      const persistedS5Repairs = this.db
        .listRepairAttempts(run.id)
        .filter((r) => r.sliceId === 'S5_VERIFY');
      s5LoopGuard.hydrateFromPersistedAttempts(persistedS5Repairs, {
        clearTerminalBlockForHumanOverride: true,
      });
      const s5AttemptOffset = persistedS5Repairs.length;
      const hasLockManifest = fs.existsSync(path.join(project.workspacePath, '.pipeline/test-lock.json'));
      const lockManifest = hasLockManifest ? this.loadTestLock(project.workspacePath) : null;
      const lockedTestFiles = lockManifest ? Object.keys(lockManifest.files) : [];

      const verifyReportRel = '.pipeline/verification-report.json';
      const reportRel = '.pipeline/quality-report.json';
      const reviewReportRel = '.pipeline/code-review.json';
      let verification: RuntimeVerificationReport | null = null;
      let scorecard: QualityScorecard | null = null;
      let codeReview: CodeReviewReport | null = null;
      let seededS5Failure = false;
      let reusePreRevertResults = false;

      for (let s5Attempt = 0; s5Attempt <= maxS5Repairs; s5Attempt += 1) {
        if (!reusePreRevertResults || !verification || !scorecard || !codeReview) {
          const liveBf = this.resolveBrownfieldContext(project, profile);
          if (liveBf.commands.build) {
            const buildRes = await this.runProfileCommand(
              project,
              run,
              stageId,
              'build',
              liveBf.commands.build,
              signal
            );
            if (!buildRes.ok) throw new Error(`构建失败：${buildRes.output}`);
          }
          if (liveBf.commands.e2e) {
            const e2eRes = await this.runProfileCommand(
              project,
              run,
              stageId,
              'e2e',
              liveBf.commands.e2e,
              signal
            );
            if (!e2eRes.ok) throw new Error(`预发 E2E 冒烟失败：${e2eRes.output}`);
          }

          // 4-Dimensional Runtime Verification (UI DOM + Business Acceptance Scenarios + Dynamic Security DAST + Weak-Net/Disconnect Resilience + Concurrent P95 Perf + Mutation)
          verification = await runRuntimeVerification(project.workspacePath, profile.targetType, {
            mobile: {
              target: project.mobileTestTarget,
              endpoint: project.mobileDeviceEndpoint,
              strictRealDevice: project.mobileStrictRealDevice,
            },
            boot: {
              startCommand: project.appStartCommand,
              healthPath: project.appHealthPath,
            },
            testCommand: liveBf.commands.test ?? undefined,
            productionUrl: project.productionUrl,
            changedFiles: liveBf.changedFilesOnly,
            isBrownfield: liveBf.isBrownfield,
            sandboxMode: project.sandboxMode,
            dockerImage: project.sandboxImage,
          });
          fs.writeFileSync(
            path.join(project.workspacePath, verifyReportRel),
            `${JSON.stringify(verification, null, 2)}\n`,
            'utf8'
          );
          this.recordAudit(
            run,
            verification.passed ? 'runtime_verification_passed' : 'runtime_verification_failed',
            stageId,
            'runtime-verifier',
            `四维运行时验证：综合 ${verification.overallScore}/100（UI ${verification.dimensions.uiContract.score} · 安全DAST ${verification.dimensions.securityDast.score} · 弱网韧性 ${verification.dimensions.networkResilience.score} · 性能P95=${verification.performance?.p95Ms ?? 0}ms）`,
            {
              overallScore: verification.overallScore,
              passed: verification.passed,
              performance: verification.performance,
              s5Attempt,
            }
          );

          // Independent Quality Scorecard Gate (Diff-Only for brownfield legacy repos, full-repo for greenfield)
          scorecard = evaluateWorkspaceQuality(project.workspacePath, profile.targetType, {
            changedFilesOnly: liveBf.changedFilesOnly,
            isBrownfield: liveBf.isBrownfield,
          });
          fs.writeFileSync(
            path.join(project.workspacePath, reportRel),
            `${JSON.stringify(scorecard, null, 2)}\n`,
            'utf8'
          );
          this.recordAudit(
            run,
            scorecard.passed ? 'quality_gate_passed' : 'quality_gate_failed',
            stageId,
            'quality-gate',
            `质量评分卡：综合 ${scorecard.overallScore}/100（代码 ${scorecard.codeQualityScore} · AC覆盖 ${scorecard.acCoveragePercent}% · 产品就绪 ${scorecard.productReadinessScore}）`,
            {
              overallScore: scorecard.overallScore,
              acCoveragePercent: scorecard.acCoveragePercent,
              blockers: scorecard.blockers.length,
              s5Attempt,
            }
          );

          // Independent Adversarial Code Review Agent (read-only diff + spec security/logic audit)
          const reviewRes = await this.invokeRunner(project, run, {
            role: 'code-reviewer',
            stageId,
            projectName: project.name,
            slug: project.slug,
            requirement: project.requirement,
            profile,
            workspacePath: project.workspacePath,
            signal,
          });
          codeReview = buildCodeReviewReport({
            workspacePath: project.workspacePath,
            reviewerName: `adversarial-reviewer(${project.runnerId})`,
            aiReviewRaw: reviewRes.rawOutput,
            changedFilesOnly: liveBf.changedFilesOnly,
          });
          fs.writeFileSync(
            path.join(project.workspacePath, reviewReportRel),
            `${JSON.stringify(codeReview, null, 2)}\n`,
            'utf8'
          );
          this.recordAudit(
            run,
            codeReview.approved ? 'code_review_passed' : 'code_review_blocked',
            stageId,
            'code-reviewer',
            codeReview.summary,
            {
              approved: codeReview.approved,
              findings: codeReview.findings.length,
              critical: codeReview.findings.filter((f) => f.severity === 'critical').length,
              s5Attempt,
            }
          );
        }
        reusePreRevertResults = false;

        if (verification.passed && scorecard.passed && codeReview.approved) {
          break;
        }

        const failureParts: string[] = [];
        if (!codeReview.approved) {
          const critText = codeReview.findings
            .filter((f) => f.severity === 'critical')
            .map((f) => `[${f.category}] ${f.file}: ${f.title} — ${f.detail}`)
            .join('; ');
          failureParts.push(`独立对抗式代码审查拦截高危问题：${critText || codeReview.summary}`);
        }
        if (!verification.passed) {
          const failedChecks = verification.checks
            .filter((c) => !c.passed)
            .map((c) => `[${c.id}] ${c.detail}`);
          failureParts.push(`四维运行时验证门禁未通过：${failedChecks.join('; ')}`);
          for (const sc of verification.scenarioResults.filter((s) => !s.passed)) {
            if (sc.forensics) {
              failureParts.push(
                `剧本[${sc.id}]失败现场：Step #${sc.forensics.failedStepIndex}, URL=${sc.forensics.currentUrl ?? 'unknown'}, pageExceptions=${sc.forensics.pageExceptions.join(' | ') || 'none'}, consoleErrors=${sc.forensics.consoleErrors.join(' | ') || 'none'}, failedAPI=${sc.forensics.failedNetworkRequests.map((r) => `${r.method} ${r.url} -> ${r.status}`).join(', ') || 'none'}`
              );
            }
          }
        }
        if (!scorecard.passed) {
          const blockerText = scorecard.blockers
            .map((b) => `[${b.rule}] ${b.file}: ${b.detail}`)
            .join('; ');
          failureParts.push(
            `质量门禁未通过（评分 ${scorecard.overallScore}/100，阻塞项 ${scorecard.blockers.length}）：${blockerText}`
          );
        }
        const combinedError = failureParts.join('\n');

        if (signal.aborted) {
          throw new Error('RUN_CANCELLED');
        }

        // Exhausted automated S5->S4 repair budget or budget exceeded -> fail cleanly with full forensics
        const currentRun = this.db.getRun(run.id)!;
        if (s5Attempt >= maxS5Repairs || currentRun.estimatedCostUsd > currentRun.maxBudgetUsd) {
          throw new Error(combinedError);
        }

        const localRound = s5Attempt + 1;
        const attemptNo = s5AttemptOffset + localRound;
        const failureFp = !seededS5Failure
          ? s5LoopGuard.recordInitialFailure('L3_E2E', combinedError)
          : normalizeErrorFingerprint('L3_E2E', combinedError);
        seededS5Failure = true;
        const strategyStep = ((attemptNo - 1) % 3) + 1;
        const strategy = selectRepairStrategy(strategyStep);

        this.recordAudit(
          run,
          's5_repair_triggered',
          stageId,
          'repair-engineer',
          `S5 真实验收未通过，自动回流 S4 启动第 ${localRound}/${maxS5Repairs} 轮现场自愈（累计 #${attemptNo} · fp=${failureFp} · ${strategy.strategy}）`,
          { repairRound: localRound, attemptNo, errorFingerprint: failureFp, error: combinedError.slice(0, 600) }
        );

        const repairRes = await this.invokeRunner(project, run, {
          role: 'repair-engineer',
          stageId: 'S4_BUILD_HEAL',
          projectName: project.name,
          slug: project.slug,
          requirement: project.requirement,
          profile,
          workspacePath: project.workspacePath,
          signal,
          repairContext: {
            attemptNo,
            gateLayer: 'L3_E2E',
            errorFingerprint: failureFp,
            errorOutput: combinedError,
            lockedTestFiles,
            strategyInstruction: strategy.instruction,
            previousAttemptsDigest: s5LoopGuard.formatEpisodicMemory(),
          },
        });

        await this.flushRunLogWrites(run.id);
        const postLock = lockManifest
          ? verifyTestLock(project.workspacePath, lockManifest)
          : { valid: true, tamperedFiles: [] as string[] };
        if (!postLock.valid) {
          await restoreFilesFromHeadAsync(project.workspacePath, lockedTestFiles);
        }

        const diff = redactSecrets(await getWorkingDiffAsync(project.workspacePath));
        const postStateHash = computeWorkspaceStateHash(project.workspacePath);

        // Verify the S5 patch did not regress L1 security / static / L2 locked tests
        const regressionCheck = postLock.valid
          ? await this.runVerificationGates(project, run, profile, signal)
          : {
              layer: 'L3_E2E' as GateLayer,
              output: `测试/业务剧本锁被破坏（已自动还原）：${postLock.tamperedFiles.join(', ')}`,
            };

        const evaluation = s5LoopGuard.evaluateAttempt({
          attemptNo,
          previousLayer: 'L3_E2E',
          nextLayer: regressionCheck ? regressionCheck.layer : null,
          nextError: regressionCheck ? regressionCheck.output : null,
          rootCause: repairRes.rootCause ?? repairRes.summary,
          gitDiff: diff,
          postStateHash,
          allowModularRefactorSplit: combinedError.includes('GOD_FILE_MONOLITH'),
        });

        const persistedErrorSummary =
          evaluation.verdict === 'revert_regression' || evaluation.verdict === 'revert_band_aid'
            ? `[REVERTED ${evaluation.verdict} -> ${regressionCheck?.layer ?? 'L3_E2E'}] ${extractSalientErrorExcerpt(regressionCheck?.output || evaluation.reason, 900)}`
            : combinedError;

        const attemptRecord: RepairAttemptRecord = {
          id: crypto.randomUUID(),
          runId: run.id,
          sliceId: 'S5_VERIFY',
          attemptNo,
          gateLayer: 'L3_E2E',
          testLockValid: postLock.valid,
          errorFingerprint: failureFp,
          loopVerdict: evaluation.verdict,
          errorSummary: redactSecrets(persistedErrorSummary).slice(0, 1200),
          rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary),
          gitDiff: diff.slice(0, 4000) || '(no working diff captured)',
          passed: postLock.valid && regressionCheck === null && evaluation.verdict === 'continue',
          createdAt: new Date().toISOString(),
        };
        this.db.insertRepairAttempt(attemptRecord);
        this.emitStream('repair_recorded', project.id, run.id, { repair: attemptRecord });

        if (!postLock.valid) {
          await restoreFilesFromHeadAsync(project.workspacePath, ['.', ':(exclude).pipeline']);
          this.invalidateWorkspaceView(project.workspacePath);
          throw new Error(`S5 回流修复企图篡改锁定测试/业务剧本（已还原）：${postLock.tamperedFiles.join(', ')}`);
        }

        if (
          evaluation.verdict === 'stop_no_op' ||
          evaluation.verdict === 'stop_duplicate_error' ||
          evaluation.verdict === 'stop_oscillation' ||
          evaluation.verdict === 'stop_blast_radius' ||
          evaluation.verdict === 'stop_stagnation'
        ) {
          if (evaluation.verdict === 'stop_blast_radius') {
            await restoreFilesFromHeadAsync(project.workspacePath, ['.', ':(exclude).pipeline']);
            this.invalidateWorkspaceView(project.workspacePath);
          }
          const s5StopReason =
            evaluation.verdict === 'stop_no_op' && repairRes.skippedReadonlyFiles?.length
              ? `检测到只读文件死锁：修复 Agent 试图修改只读内置引擎文件（${repairRes.skippedReadonlyFiles.join(', ')}）被安全护栏拦截为空改动。`
              : evaluation.reason;
          this.recordAudit(
            run,
            'loop_guard_stopped',
            stageId,
            'anti-loop-guard',
            `[S5 回流防死循环熔断 · ${evaluation.verdict}] ${s5StopReason}`,
            { attemptNo, verdict: evaluation.verdict }
          );
          throw new Error(`S5 回流自愈触发防死循环熔断 (${evaluation.verdict})：${s5StopReason}`);
        }

        if (
          evaluation.verdict === 'revert_regression' ||
          evaluation.verdict === 'revert_band_aid'
        ) {
          await restoreFilesFromHeadAsync(project.workspacePath, ['.', ':(exclude).pipeline']);
          this.invalidateWorkspaceView(project.workspacePath);
          this.recordAudit(
            run,
            evaluation.verdict === 'revert_band_aid' ? 'band_aid_reverted' : 'regression_reverted',
            stageId,
            'anti-loop-guard',
            `S5 回流修复被质量守卫回滚（第 ${localRound}/${maxS5Repairs} 轮）：${evaluation.reason}`,
            { attemptNo, repairRound: localRound, verdict: evaluation.verdict }
          );
          if (localRound >= maxS5Repairs) {
            throw new Error(
              `S5 回流自愈被防退化/防创可贴守卫拦截并回滚（已达 ${maxS5Repairs} 轮上限）：${evaluation.reason}\n原始待修问题：${combinedError}`
            );
          }
          reusePreRevertResults = true;
          continue;
        }

        await this.flushRunLogWrites(run.id);
        await commitAllAsync(
          project.workspacePath,
          `fix(s5-verify): automated repair round ${attemptNo} for ${failureFp}`
        );
        this.invalidateWorkspaceView(project.workspacePath);
      }

      const res = await this.invokeRunner(project, run, {
        role: 'release-verifier',
        stageId,
        projectName: project.name,
        slug: project.slug,
        requirement: project.requirement,
        profile,
        workspacePath: project.workspacePath,
        humanFeedback,
        signal,
      });
      return {
        summary: `${res.summary} (质量 ${scorecard?.overallScore ?? 0}/100 · 审查 ${codeReview?.approved ? '通过' : '拦截'} · 四维验证 ${verification?.overallScore ?? 0}/100)`,
        artifacts: [...res.filesWritten, reportRel, reviewReportRel, verifyReportRel],
      };
    }

    // S6_DEPLOY_VERIFY with Release Freeze Windows, Release Tag, Visual Baseline & Auto-Rollback
    const freezeEval = evaluateFreezeWindow(project.freezeWindows);
    const linkedHotfixIncident = this.db.findIncidentByHotfixRunId(run.id);
    const isEmergencyHotfix = Boolean(
      linkedHotfixIncident && linkedHotfixIncident.severity === 'critical'
    );
    const freezeBreakGlassApproved = this.db
      .listGates(run.id)
      .some((g) => g.gateKey === 'GATE_FREEZE_WINDOW' && g.status === 'approved');

    if (freezeEval.frozen && !isEmergencyHotfix && !freezeBreakGlassApproved) {
      this.recordAudit(
        run,
        'freeze_window_blocked',
        stageId,
        'release-policy',
        freezeEval.reason,
        { matchedRule: freezeEval.matchedRule }
      );
      this.pauseAtGate(
        run,
        stageId,
        'GATE_FREEZE_WINDOW',
        `发布冻结窗拦截（${freezeEval.matchedRule ?? 'policy'}）`,
        freezeEval.reason
      );
      return { summary: freezeEval.reason, artifacts: [], pausedForGate: true };
    }
    if (freezeEval.frozen && isEmergencyHotfix) {
      this.recordAudit(
        run,
        'freeze_window_hotfix_bypass',
        stageId,
        'release-policy',
        `检测到 P0 线上事故热修，已按破窗策略绕过冻结窗（${freezeEval.matchedRule ?? 'policy'}）继续发布`,
        { matchedRule: freezeEval.matchedRule, incidentId: linkedHotfixIncident?.id ?? null }
      );
    }

    const previousTags = await listReleaseTagsAsync(project.workspacePath);
    const s6Bf = this.resolveBrownfieldContext(project, profile);
    const health = s6Bf.commands.healthcheck
      ? await this.runProfileCommand(
          project,
          run,
          stageId,
          'healthcheck',
          s6Bf.commands.healthcheck,
          signal
        )
      : { ok: true, output: 'Brownfield repository has no custom healthcheck script (skipped)' };

    if (!health.ok) {
      const rollbackTag = previousTags[0] ?? null;
      if (rollbackTag) {
        await this.flushRunLogWrites(run.id);
        const ok = await rollbackToTagAsync(project.workspacePath, rollbackTag);
        this.invalidateWorkspaceView(project.workspacePath);
        const msg = ok
          ? `生产健康探针失败，已自动回滚工作区至上一个健康版本 ${rollbackTag}`
          : `生产健康探针失败，自动回滚至 ${rollbackTag} 失败，需人工处理`;
        this.recordAudit(run, 'rollback_executed', stageId, 'release-guard', msg, {
          rollbackTag,
          healthOutput: health.output.slice(0, 800),
        });
        void this.notify(run, 'rollback_executed', '生产探针失败已触发自动回滚', msg);
      }
      throw new Error(`生产健康探针失败（已触发回滚保护）：${health.output}`);
    }

    const res = await this.invokeRunner(project, run, {
      role: 'release-verifier',
      stageId,
      projectName: project.name,
      slug: project.slug,
      requirement: project.requirement,
      profile,
      workspacePath: project.workspacePath,
      humanFeedback,
      signal,
    });

    const tagName = `release/v${run.iterationNo}-${run.id.slice(0, 6)}`;
    await this.flushRunLogWrites(run.id);
    await commitAllAsync(
      project.workspacePath,
      `release(pipeline): v${run.iterationNo} production verified`
    );
    await createReleaseTagAsync(project.workspacePath, tagName);
    this.invalidateWorkspaceView(project.workspacePath);
    this.db.updateRun(run.id, { releaseTag: tagName });

    this.recordAudit(
      run,
      'release_tagged',
      stageId,
      'release-verifier',
      `生产验证通过，已创建可回滚 Release Tag: ${tagName}`,
      { tagName }
    );

    if (project.repoUrl) {
      if (project.gitDeliveryMode === 'pull-request') {
        const branchName = `forgeflow/v${run.iterationNo}-${run.id.slice(0, 6)}`;
        const projEnv = loadProjectEnv(project.workspacePath);
        const prBody = this.exportRunReportMarkdown(run.id);
        const prRes = await pushBranchAndCreatePr({
          workspacePath: project.workspacePath,
          repoUrl: project.repoUrl,
          branchName,
          title: `[ForgeFlow v${run.iterationNo}] ${project.name}${run.changeRequest ? `: ${run.changeRequest.slice(0, 60)}` : ''}`,
          body: prBody,
          githubToken: projEnv.GITHUB_TOKEN || process.env.GITHUB_TOKEN || null,
        });
        this.db.updateRun(run.id, {
          branchName: prRes.branchName,
          prUrl: prRes.prUrl,
        });
        this.recordAudit(
          run,
          prRes.pushed ? 'pr_created' : 'pr_push_skipped',
          stageId,
          'git-remote',
          prRes.detail,
          { branchName: prRes.branchName, prUrl: prRes.prUrl, pushed: prRes.pushed }
        );
      } else {
        const pushRes = await pushReleaseToRemoteAsync(
          project.workspacePath,
          project.repoUrl,
          tagName
        );
        this.recordAudit(
          run,
          pushRes.pushed ? 'release_pushed' : 'release_push_skipped',
          stageId,
          'git-remote',
          pushRes.detail,
          { tagName, pushed: pushRes.pushed }
        );
      }
    }

    const prodDeploy = await executeDeployAdapter({
      project,
      run,
      environment: 'production',
      releaseTag: tagName,
    });
    this.recordAudit(
      run,
      prodDeploy.ok ? 'production_deployed' : 'production_deploy_failed',
      stageId,
      `deploy(${prodDeploy.target})`,
      prodDeploy.detail,
      { environment: 'production', tagName, deployedUrl: prodDeploy.deployedUrl }
    );
    if (!prodDeploy.ok) {
      throw new Error(`生产环境外部发布失败：${prodDeploy.detail}`);
    }
    if (prodDeploy.deployedUrl && !project.productionUrl) {
      this.db.updateProjectSettings(project.id, { productionUrl: prodDeploy.deployedUrl });
    }

    // Save verified screenshots as Argos-style pixel regression baselines for future iterations
    saveVisualBaselines(project.workspacePath);

    return { summary: `${res.summary} (Tag: ${tagName})`, artifacts: res.filesWritten };
  }

  private async healCorruptedWorkingFilesFromHead(workspacePath: string): Promise<string[]> {
    if (!fs.existsSync(workspacePath)) return [];
    const corrupted: string[] = [];
    const checkDirs = ['src', 'public', 'app', 'migrations'];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          const stat = fs.statSync(abs);
          if (stat.size > 256 * 1024) continue;
          const raw = fs.readFileSync(abs, 'utf8').trim();
          const isToolTagStub =
            /^<(?:read|view|cat|open|file_view|tool_call|seed:tool_call)\b[\s\S]*>$/i.test(raw) &&
            raw.length < 512;
          const hasUnresolvedSearchMarker =
            raw.includes('<<<<<<< SEARCH') && raw.includes('>>>>>>> REPLACE');
          if (isToolTagStub || hasUnresolvedSearchMarker) {
            corrupted.push(path.relative(workspacePath, abs).replace(/\\/g, '/'));
          }
        }
      }
    };
    for (const sub of checkDirs) {
      walk(path.join(workspacePath, sub));
    }
    if (corrupted.length > 0) {
      await restoreFilesFromHeadAsync(workspacePath, corrupted);
      this.invalidateWorkspaceView(workspacePath);
    }
    return corrupted;
  }

  private loadS4Progress(
    workspacePath: string,
    runId: string,
    iterationNo: number
  ): { runId: string; iterationNo: number; draftedSlices: string[]; verifiedSlices: string[] } {
    const file = path.join(workspacePath, '.pipeline/s4-progress.json');
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
          runId?: string;
          iterationNo?: number;
          draftedSlices?: string[];
          verifiedSlices?: string[];
        };
        if (parsed.runId === runId && parsed.iterationNo === iterationNo) {
          return {
            runId,
            iterationNo,
            draftedSlices: Array.isArray(parsed.draftedSlices) ? [...parsed.draftedSlices] : [],
            verifiedSlices: Array.isArray(parsed.verifiedSlices) ? [...parsed.verifiedSlices] : [],
          };
        }
      }
    } catch {
      // Ignore corrupt checkpoint and start clean
    }
    return { runId, iterationNo, draftedSlices: [], verifiedSlices: [] };
  }

  private saveS4Progress(
    workspacePath: string,
    progress: { runId: string; iterationNo: number; draftedSlices: string[]; verifiedSlices: string[] }
  ): void {
    try {
      const file = path.join(workspacePath, '.pipeline/s4-progress.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(progress, null, 2)}\n`, 'utf8');
    } catch {
      // Non-fatal checkpoint persistence failure
    }
  }

  private clearS4Progress(workspacePath: string): void {
    try {
      const file = path.join(workspacePath, '.pipeline/s4-progress.json');
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } catch {
      // Non-fatal cleanup failure
    }
  }

  private coalesceExcessTaskSlices(tasks: TaskSlice[], maxSlices = 3): TaskSlice[] {
    if (tasks.length <= maxSlices) return tasks;
    const coalesced: TaskSlice[] = [];
    let cursor = 0;
    for (let groupIdx = 0; groupIdx < maxSlices && cursor < tasks.length; groupIdx += 1) {
      const remainingItems = tasks.length - cursor;
      const remainingGroups = maxSlices - groupIdx;
      const takeCount = Math.ceil(remainingItems / remainingGroups);
      const chunk = tasks.slice(cursor, cursor + takeCount);
      cursor += takeCount;
      if (chunk.length === 1) {
        coalesced.push(chunk[0]!);
      } else {
        const first = chunk[0]!;
        const last = chunk[chunk.length - 1]!;
        coalesced.push({
          id: `${first.id}_${last.id}`,
          title: chunk.map((t) => t.title).join(' + ').slice(0, 140),
          scope: first.scope,
          description: chunk.map((t) => `[${t.id}] ${t.title}: ${t.description}`).join('\n'),
          acceptanceCriteria: [...new Set(chunk.flatMap((t) => t.acceptanceCriteria ?? []))],
          testFiles: [...new Set(chunk.flatMap((t) => t.testFiles ?? []))],
        });
      }
    }
    return coalesced;
  }

  private async runBuildAndSelfHealStage(
    project: ProjectRecord,
    run: RunRecord,
    profile: StackProfile,
    humanFeedback: string | null,
    signal: AbortSignal
  ): Promise<{ summary: string; artifacts: string[]; pausedForGate?: boolean }> {
    const healedFiles = await this.healCorruptedWorkingFilesFromHead(project.workspacePath);
    if (healedFiles.length > 0) {
      this.recordAudit(
        run,
        'corrupted_files_healed',
        'S4_BUILD_HEAL',
        'guardrail',
        `已自动从最近一次干净 Git 基线恢复受损源码文件：${healedFiles.join(', ')}`,
        { healedFiles }
      );
    }

    const rawTasks = this.loadTaskSlices(project.workspacePath);
    const lockManifest = this.loadTestLock(project.workspacePath);
    const lockedTestFiles = Object.keys(lockManifest.files);
    const allArtifacts: string[] = [];
    const s4Progress = this.loadS4Progress(project.workspacePath, run.id, run.iterationNo);

    // Prevent 6~10 micro-slice fragmentation on fresh S4 runs (which forces repeated re-edits of server/app entrypoints
    // and multiplies potential repair loops by slice count); preserve existing IDs if a run is already mid-stream.
    let tasks = rawTasks;
    if (
      rawTasks.length > 3 &&
      s4Progress.draftedSlices.length === 0 &&
      s4Progress.verifiedSlices.length === 0
    ) {
      tasks = this.coalesceExcessTaskSlices(rawTasks, 3);
      try {
        const tasksFile = path.join(project.workspacePath, '.pipeline/03-tasks.json');
        fs.writeFileSync(
          tasksFile,
          `${JSON.stringify({ iterationNo: run.iterationNo, tasks }, null, 2)}\n`,
          'utf8'
        );
      } catch {
        // Non-fatal
      }
      this.recordAudit(
        run,
        'slices_coalesced',
        'S4_BUILD_HEAL',
        'orchestrator',
        `检测到任务切片过碎（${rawTasks.length} 个微切片），已自动收敛合并为 ${tasks.length} 个高内聚垂直里程碑，防止跨切片反复覆盖路由与状态引发冗余修复循环`,
        { originalCount: rawTasks.length, coalescedCount: tasks.length }
      );
    }

    const allGates = this.db.listGates(run.id);
    const loopGuardApproved = allGates.some(
      (g) => g.gateKey === 'GATE_LOOP_GUARD' && g.status === 'approved'
    );
    const humanRepairOverrides = allGates.filter(
      (g) =>
        (g.gateKey === 'GATE_CIRCUIT_BREAKER' || g.gateKey === 'GATE_LOOP_GUARD') &&
        g.status === 'approved'
    ).length;
    const effectiveSliceMaxAttempts = run.maxRepairAttempts * (1 + humanRepairOverrides);
    const baseRunMaxRepairs = Math.min(
      8,
      Math.max(run.maxRepairAttempts + 2, run.maxRepairAttempts * 2)
    );
    const effectiveRunMaxRepairs =
      baseRunMaxRepairs + humanRepairOverrides * run.maxRepairAttempts;
    const loopGuardLimits = loopGuardApproved
      ? { maxFilesPerRepair: 16, maxLinesPerRepair: 2400 }
      : undefined;

    for (let sliceIdx = 0; sliceIdx < tasks.length; sliceIdx += 1) {
      const slice = tasks[sliceIdx]!;
      if (signal.aborted) return { summary: '运行已中止', artifacts: allArtifacts, pausedForGate: true };

      if (s4Progress.verifiedSlices.includes(slice.id)) {
        continue;
      }

      // Intermediate slices (0 .. N-2) enforce L1 security + destructive SQL + L1 static code quality + typecheck + migrate,
      // while deferring whole-project acceptance-test & e2e-smoke until the final slice (N-1) when all slices are implemented.
      const isIntermediateSlice = sliceIdx < tasks.length - 1;
      const verificationOpts = { compileAndMigrateOnly: isIntermediateSlice };

      if (!s4Progress.draftedSlices.includes(slice.id)) {
        const buildRes = await this.invokeRunner(project, run, {
          role: 'fullstack-coder',
          stageId: 'S4_BUILD_HEAL',
          projectName: project.name,
          slug: project.slug,
          requirement: project.requirement,
          profile,
          workspacePath: project.workspacePath,
          humanFeedback,
          slice,
          lockedTestFiles,
          signal,
        });
        allArtifacts.push(...buildRes.filesWritten);

        const postCoderLock = verifyTestLock(project.workspacePath, lockManifest);
        if (!postCoderLock.valid) {
          const tamperDiff = redactSecrets(await getWorkingDiffAsync(project.workspacePath));
          await restoreFilesFromHeadAsync(project.workspacePath, lockedTestFiles);
          const msg = `检测到锁定测试文件被篡改（已自动从 Git 还原测试文件并熔断）：${postCoderLock.tamperedFiles.join(', ')}`;
          this.recordAudit(run, 'test_lock_violation', 'S4_BUILD_HEAL', 'guardrail', msg, {
            tamperedFiles: postCoderLock.tamperedFiles,
            evidenceDiff: tamperDiff.slice(0, 1200),
          });
          this.pauseAtGate(
            run,
            'S4_BUILD_HEAL',
            'GATE_CIRCUIT_BREAKER',
            '安全熔断：锁定测试文件被篡改（已自动还原）',
            msg
          );
          return { summary: msg, artifacts: allArtifacts, pausedForGate: true };
        }

        // Commit fullstack-coder's initial slice implementation BEFORE entering repair-engineer loop
        // so repair blast-radius measures ONLY the repair delta (never fullstack-coder's greenfield code)
        // and any repair rollback preserves fullstack-coder's implementation rather than reverting to S3 scaffold!
        await this.flushRunLogWrites(run.id);
        await commitAllAsync(
          project.workspacePath,
          `feat(s4): initial implementation for ${slice.id}`
        );
        this.invalidateWorkspaceView(project.workspacePath);
        s4Progress.draftedSlices.push(slice.id);
        this.saveS4Progress(project.workspacePath, s4Progress);
      } else {
        this.recordAudit(
          run,
          'slice_draft_resumed',
          'S4_BUILD_HEAL',
          'orchestrator',
          `断点续跑：切片 ${slice.id} 已具备初始实现基线，跳过重复生成并直接衔接门禁与自愈修复环${loopGuardApproved ? '（人工已授权放宽单轮修复半径至 16 文件 / 2400 行）' : ''}`,
          { sliceId: slice.id, loopGuardApproved }
        );
      }

      const loopGuard = new RepairLoopGuard(
        computeWorkspaceStateHash(project.workspacePath),
        loopGuardLimits
      );
      const persistedSliceRepairs = this.db
        .listRepairAttempts(run.id)
        .filter((r) => r.sliceId === slice.id);
      loopGuard.hydrateFromPersistedAttempts(persistedSliceRepairs, {
        clearTerminalBlockForHumanOverride: humanRepairOverrides > 0,
      });
      let attempt = persistedSliceRepairs.length;
      let seededCurrentLoopFailure = false;
      let slicePassed = false;
      let currentFailure: {
        layer: GateLayer;
        output: string;
        destructiveSqlFindings?: MigrationFinding[];
      } | null = null;

      while (!slicePassed) {
        if (signal.aborted) return { summary: '运行已中止', artifacts: allArtifacts, pausedForGate: true };

        const lockCheck = verifyTestLock(project.workspacePath, lockManifest);
        if (!lockCheck.valid) {
          const tamperDiff = redactSecrets(await getWorkingDiffAsync(project.workspacePath));
          await restoreFilesFromHeadAsync(project.workspacePath, lockedTestFiles);
          const msg = `检测到锁定测试文件被篡改（已自动从 Git 还原测试文件并熔断）：${lockCheck.tamperedFiles.join(', ')}`;
          this.recordAudit(run, 'test_lock_violation', 'S4_BUILD_HEAL', 'guardrail', msg, {
            tamperedFiles: lockCheck.tamperedFiles,
            evidenceDiff: tamperDiff.slice(0, 1200),
          });
          this.pauseAtGate(
            run,
            'S4_BUILD_HEAL',
            'GATE_CIRCUIT_BREAKER',
            '安全熔断：锁定测试文件被篡改（已自动还原）',
            msg
          );
          return { summary: msg, artifacts: allArtifacts, pausedForGate: true };
        }

        const gateFailure: {
          layer: GateLayer;
          output: string;
          destructiveSqlFindings?: MigrationFinding[];
        } | null =
          currentFailure ??
          (await this.runVerificationGates(project, run, profile, signal, verificationOpts));
        if (!gateFailure) {
          slicePassed = true;
          if (!s4Progress.verifiedSlices.includes(slice.id)) {
            s4Progress.verifiedSlices.push(slice.id);
            this.saveS4Progress(project.workspacePath, s4Progress);
          }
          this.recordAudit(
            run,
            'slice_verified',
            'S4_BUILD_HEAL',
            'verifier',
            isIntermediateSlice
              ? `切片 ${slice.id} (${sliceIdx + 1}/${tasks.length}) 通过 L1 安全/静态语法/质量门禁与数据库迁移校验（全量验收测试将在末位切片完成后统一执行）`
              : `切片 ${slice.id} 通过安全/迁移扫描、L1/L2/L3 门禁与测试锁校验`,
            { sliceId: slice.id, repairRounds: attempt, compileAndMigrateOnly: isIntermediateSlice }
          );
          break;
        }

        if (gateFailure.destructiveSqlFindings && gateFailure.destructiveSqlFindings.length > 0) {
          const filesList = [
            ...new Set(gateFailure.destructiveSqlFindings.map((f) => `${f.file} (${f.rule})`)),
          ].join(', ');
          const desc = `执行数据库迁移前拦截到高危破坏性 DDL：${filesList}。若属预期清理操作请由管理员批准放行；若属 AI 误写请打回修订为兼容迁移。`;
          this.pauseAtGate(
            run,
            'S4_BUILD_HEAL',
            'GATE_DESTRUCTIVE_SQL',
            `高危变更拦截：检测到破坏性 SQL 迁移（${gateFailure.destructiveSqlFindings.length} 处）`,
            desc
          );
          return { summary: desc, artifacts: allArtifacts, pausedForGate: true };
        }

        if (gateFailure.layer === 'L1_SECURITY' && lockedTestFiles.length > 0) {
          const secLines = gateFailure.output
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          const allInLockedTests =
            secLines.length > 0 &&
            secLines.every((line) => lockedTestFiles.some((lf) => line.includes(lf)));
          if (allInLockedTests) {
            const msg = `检测到 S3 已锁定测试文件触发 L1_SECURITY（S4 无权修改锁定测试，强行重试会陷入死循环）。请直接点击「打回重跑本阶段」自动回退 S3 修正并重新加锁：${gateFailure.output.slice(0, 320)}`;
            this.recordAudit(run, 'locked_test_deadlock_guard', 'S4_BUILD_HEAL', 'orchestrator', msg, {
              sliceId: slice.id,
              lockedTestFiles,
            });
            this.pauseAtGate(
              run,
              'S4_BUILD_HEAL',
              'GATE_LOOP_GUARD',
              '锁定测试冲突拦截（需回退 S3 修正）',
              msg
            );
            return { summary: msg, artifacts: allArtifacts, pausedForGate: true };
          }
        }

        const failureFp = !seededCurrentLoopFailure
          ? loopGuard.recordInitialFailure(gateFailure.layer, gateFailure.output)
          : normalizeErrorFingerprint(gateFailure.layer, gateFailure.output);
        seededCurrentLoopFailure = true;

        attempt += 1;
        const totalS4RepairsSoFar = this.db
          .listRepairAttempts(run.id)
          .filter((r) => r.sliceId !== 'S5_VERIFY').length;
        if (
          attempt > effectiveSliceMaxAttempts ||
          totalS4RepairsSoFar + 1 > effectiveRunMaxRepairs
        ) {
          const hitGlobalCap =
            attempt <= effectiveSliceMaxAttempts &&
            totalS4RepairsSoFar + 1 > effectiveRunMaxRepairs;
          const msg = hitGlobalCap
            ? `本轮流水线累计自动修复已达全局防无限循环上限 (${effectiveRunMaxRepairs} 轮)，已自动熔断转人工介入（当前切片 ${slice.id}，最近报错指纹 ${failureFp}）：${gateFailure.output.slice(0, 260)}`
            : `切片 ${slice.id} 达到最大自动修复上限 (${effectiveSliceMaxAttempts} 轮)，已自动熔断转人工介入。最近报错指纹 ${failureFp}：${gateFailure.output.slice(0, 260)}`;
          this.recordAudit(run, 'circuit_breaker_triggered', 'S4_BUILD_HEAL', 'orchestrator', msg, {
            sliceId: slice.id,
            gateLayer: gateFailure.layer,
            errorFingerprint: failureFp,
            hitGlobalCap,
          });
          this.pauseAtGate(
            run,
            'S4_BUILD_HEAL',
            'GATE_CIRCUIT_BREAKER',
            hitGlobalCap
              ? `全局修复上限熔断：累计自动修复已达 ${effectiveRunMaxRepairs} 轮`
              : `自动修复熔断：切片 ${slice.id} 达到最大轮次上限`,
            msg
          );
          return { summary: msg, artifacts: allArtifacts, pausedForGate: true };
        }

        const currentRun = this.db.getRun(run.id)!;
        if (currentRun.estimatedCostUsd > currentRun.maxBudgetUsd) {
          this.pauseAtGate(
            currentRun,
            'S4_BUILD_HEAL',
            'GATE_BUDGET_EXCEEDED',
            `修复循环成本熔断：$${currentRun.estimatedCostUsd.toFixed(4)} / $${currentRun.maxBudgetUsd.toFixed(2)}`,
            `切片 ${slice.id} 在第 ${attempt} 轮修复前超出成本预算，已暂停等待人工确认。`
          );
          return { summary: '超出预算已熔断', artifacts: allArtifacts, pausedForGate: true };
        }

        const strategyStep = ((attempt - 1) % Math.max(1, run.maxRepairAttempts)) + 1;
        const strategy = selectRepairStrategy(strategyStep);
        this.recordAudit(
          run,
          'repair_started',
          'S4_BUILD_HEAL',
          'repair-engineer',
          `[${gateFailure.layer} · fp=${failureFp} · ${strategy.strategy}] 启动第 ${attempt}/${effectiveSliceMaxAttempts} 轮根因自愈（全局累计 ${totalS4RepairsSoFar + 1}/${effectiveRunMaxRepairs}）`,
          { sliceId: slice.id, errorFingerprint: failureFp, strategy: strategy.strategy, error: gateFailure.output.slice(0, 600) }
        );

        const repairRes = await this.invokeRunner(project, run, {
          role: 'repair-engineer',
          stageId: 'S4_BUILD_HEAL',
          projectName: project.name,
          slug: project.slug,
          requirement: project.requirement,
          profile,
          workspacePath: project.workspacePath,
          humanFeedback,
          slice,
          signal,
          repairContext: {
            attemptNo: attempt,
            gateLayer: gateFailure.layer,
            errorFingerprint: failureFp,
            errorOutput: gateFailure.output,
            lockedTestFiles,
            strategyInstruction: strategy.instruction,
            previousAttemptsDigest: loopGuard.formatEpisodicMemory(),
          },
        });

        const postLock = verifyTestLock(project.workspacePath, lockManifest);
        await this.flushRunLogWrites(run.id);
        const diff = redactSecrets(await getWorkingDiffAsync(project.workspacePath));
        const postStateHash = computeWorkspaceStateHash(project.workspacePath);

        if (!postLock.valid) {
          await restoreFilesFromHeadAsync(project.workspacePath, lockedTestFiles);
        }

        const recheck: {
          layer: GateLayer;
          output: string;
          destructiveSqlFindings?: MigrationFinding[];
        } | null = postLock.valid
          ? await this.runVerificationGates(project, run, profile, signal, verificationOpts)
          : {
              layer: gateFailure.layer,
              output: `测试锁被破坏（已自动还原）: ${postLock.tamperedFiles.join(', ')}`,
            };

        const evaluation = loopGuard.evaluateAttempt({
          attemptNo: attempt,
          previousLayer: gateFailure.layer,
          nextLayer: recheck ? recheck.layer : null,
          nextError: recheck ? recheck.output : null,
          rootCause: repairRes.rootCause ?? repairRes.summary,
          gitDiff: diff,
          postStateHash,
          allowModularRefactorSplit: gateFailure.output.includes('GOD_FILE_MONOLITH'),
        });

        const s4PersistedErrorSummary =
          evaluation.verdict === 'revert_regression' || evaluation.verdict === 'revert_band_aid'
            ? `[REVERTED ${evaluation.verdict} -> ${recheck?.layer ?? gateFailure.layer}] ${extractSalientErrorExcerpt(recheck?.output || evaluation.reason, 900)}`
            : gateFailure.output;

        const attemptRecord: RepairAttemptRecord = {
          id: crypto.randomUUID(),
          runId: run.id,
          sliceId: slice.id,
          attemptNo: attempt,
          gateLayer: gateFailure.layer,
          testLockValid: postLock.valid,
          errorFingerprint: failureFp,
          loopVerdict: evaluation.verdict,
          errorSummary: redactSecrets(s4PersistedErrorSummary).slice(0, 1200),
          rootCause: redactSecrets(repairRes.rootCause ?? repairRes.summary),
          gitDiff: diff.slice(0, 4000) || '(no working diff captured)',
          passed: postLock.valid && recheck === null && evaluation.verdict === 'continue',
          createdAt: new Date().toISOString(),
        };
        this.db.insertRepairAttempt(attemptRecord);
        this.emitStream('repair_recorded', project.id, run.id, { repair: attemptRecord });

        if (attemptRecord.passed) {
          slicePassed = true;
          currentFailure = null;
          await this.flushRunLogWrites(run.id);
          await commitAllAsync(
            project.workspacePath,
            `fix(s4): verified repair round ${attempt} for ${slice.id}`
          );
          this.invalidateWorkspaceView(project.workspacePath);
          if (!s4Progress.verifiedSlices.includes(slice.id)) {
            s4Progress.verifiedSlices.push(slice.id);
            this.saveS4Progress(project.workspacePath, s4Progress);
          }
          this.recordAudit(
            run,
            'repair_succeeded',
            'S4_BUILD_HEAL',
            'repair-engineer',
            `第 ${attempt} 轮自动修复成功，安全/迁移扫描与门禁回归通过`,
            { repairId: attemptRecord.id, rootCause: attemptRecord.rootCause }
          );
          break;
        }

        // Anti-Loop Structural Enforcement!
        if (
          evaluation.verdict === 'stop_no_op' ||
          evaluation.verdict === 'stop_duplicate_error' ||
          evaluation.verdict === 'stop_oscillation' ||
          evaluation.verdict === 'stop_blast_radius' ||
          evaluation.verdict === 'stop_stagnation'
        ) {
          let gateReason = evaluation.reason;
          const activeFailureLayer = recheck?.layer ?? gateFailure.layer;
          const salientFailure = redactSecrets(
            extractSalientErrorExcerpt(recheck?.output ?? gateFailure.output, 280)
          ).replace(/\s+/g, ' ');
          if (evaluation.verdict === 'stop_no_op' && repairRes.skippedReadonlyFiles?.length) {
            gateReason = `检测到只读文件与测试锁死锁：修复 Agent 试图修改只读内置引擎文件（${repairRes.skippedReadonlyFiles.join(', ')}）以满足被锁定的测试，导致补丁被安全护栏拦截为空改动。失败门禁（${activeFailureLayer}）：${salientFailure}。建议点击下方「+ 回退 S3 修正锁定测试」并打回重跑，以解除死锁。`;
          } else if (evaluation.verdict === 'stop_blast_radius') {
            const progressedCleanly =
              postLock.valid &&
              hasGateLayerProgressed(gateFailure.layer, recheck ? recheck.layer : null);
            if (progressedCleanly) {
              await this.flushRunLogWrites(run.id);
              await commitAllAsync(
                project.workspacePath,
                `fix(s4): checkpoint large forward-progress repair round ${attempt} for ${slice.id}`
              );
              this.invalidateWorkspaceView(project.workspacePath);
              gateReason = `${evaluation.reason.replace(/，已拦截回滚.*$/, '')}；但本次修复已消除 ${gateFailure.layer} 层报错且未破坏测试锁，已保留该推进基线——点击「放宽限制并继续本阶段自愈」即可直接衔接后续校验。`;
            } else {
              await restoreFilesFromHeadAsync(project.workspacePath, ['.', ':(exclude).pipeline']);
              this.invalidateWorkspaceView(project.workspacePath);
            }
          } else if (salientFailure) {
            gateReason = `${evaluation.reason}（当前失败门禁 ${activeFailureLayer}：${salientFailure}）`;
          }
          this.recordAudit(
            run,
            'loop_guard_stopped',
            'S4_BUILD_HEAL',
            'anti-loop-guard',
            `[防死循环熔断 · ${evaluation.verdict}] ${gateReason}`,
            { sliceId: slice.id, attemptNo: attempt, verdict: evaluation.verdict, errorFingerprint: evaluation.errorFingerprint }
          );
          this.pauseAtGate(
            run,
            'S4_BUILD_HEAL',
            'GATE_LOOP_GUARD',
            `防死循环引擎已提前熔断 (${evaluation.verdict})`,
            gateReason
          );
          return { summary: gateReason, artifacts: allArtifacts, pausedForGate: true };
        }

        if (
          evaluation.verdict === 'revert_regression' ||
          evaluation.verdict === 'revert_band_aid'
        ) {
          // Revert bad or band-aid patch back to HEAD so the next attempt fixes the real root cause cleanly
          await restoreFilesFromHeadAsync(project.workspacePath, ['.', ':(exclude).pipeline']);
          this.invalidateWorkspaceView(project.workspacePath);
          this.recordAudit(
            run,
            evaluation.verdict === 'revert_band_aid' ? 'band_aid_reverted' : 'regression_reverted',
            'S4_BUILD_HEAL',
            'anti-loop-guard',
            evaluation.reason,
            { sliceId: slice.id, attemptNo: attempt, verdict: evaluation.verdict }
          );
          currentFailure = gateFailure;
        } else {
          // Non-regressing forward progress: checkpoint this step so next round's diff & rollback are isolated to round attempt+1
          await this.flushRunLogWrites(run.id);
          await commitAllAsync(
            project.workspacePath,
            `fix(s4): automated repair round ${attempt} for ${slice.id} (${failureFp})`
          );
          this.invalidateWorkspaceView(project.workspacePath);
          currentFailure = recheck;
        }
      }
    }

    return {
      summary: `完成 ${tasks.length} 个切片开发，安全/迁移门禁与防死循环自愈回归全部通过`,
      artifacts: allArtifacts,
    };
  }

  private resolveBrownfieldContext(project: ProjectRecord, profile: StackProfile) {
    const baseline = loadBrownfieldBaseline(project.workspacePath);
    const isBrownfield = Boolean(baseline?.isBrownfield);
    const changedFilesOnly = isBrownfield
      ? getChangedFilesSinceBase(project.workspacePath, baseline?.baseCommitSha ?? null)
      : null;
    const commands = resolveEffectiveCommands({
      workspacePath: project.workspacePath,
      profile,
      customCommands: project.customCommands,
      isBrownfield,
    });
    return { isBrownfield, changedFilesOnly, commands };
  }

  private async runVerificationGates(
    project: ProjectRecord,
    run: RunRecord,
    profile: StackProfile,
    signal: AbortSignal,
    options?: { compileAndMigrateOnly?: boolean }
  ): Promise<{
    layer: GateLayer;
    output: string;
    destructiveSqlFindings?: MigrationFinding[];
  } | null> {
    const bf = this.resolveBrownfieldContext(project, profile);

    // 1. L1 Security Gate (secrets & dangerous code; Diff-Only for brownfield legacy repos)
    const sec = scanWorkspaceSecurity(project.workspacePath, {
      changedFilesOnly: bf.changedFilesOnly,
    });
    if (!sec.passed) {
      const summary = sec.findings
        .map((f) => `[${f.severity.toUpperCase()} ${f.rule}] ${f.file}: ${f.detail}`)
        .join('\n');
      this.recordAudit(
        run,
        'security_scan_failed',
        'S4_BUILD_HEAL',
        'security-gate',
        `[FAIL] L1 安全扫描发现 ${sec.findings.length} 项高危风险`,
        { findings: sec.findings }
      );
      return { layer: 'L1_SECURITY', output: summary };
    }

    // 2. L1 Destructive SQL Migration Guard (pauses for human DBA/admin authorization before executing migrate)
    const mig = scanDestructiveMigrations(project.workspacePath);
    if (!mig.passed) {
      const destructiveHumanApproved = this.db
        .listGates(run.id)
        .some((g) => g.gateKey === 'GATE_DESTRUCTIVE_SQL' && g.status === 'approved');
      if (!destructiveHumanApproved) {
        const summary = mig.findings
          .map((f) => `[DESTRUCTIVE_SQL ${f.rule}] ${f.file}: ${f.detail}`)
          .join('\n');
        this.recordAudit(
          run,
          'migration_guard_failed',
          'S4_BUILD_HEAL',
          'migration-guard',
          `[INTERCEPTED] 破坏性 SQL 迁移门禁拦截 ${mig.findings.length} 项危险 DDL，转入人工高危审批`,
          { findings: mig.findings }
        );
        return {
          layer: 'L1_SECURITY',
          output: summary,
          destructiveSqlFindings: mig.findings,
        };
      }
      this.recordAudit(
        run,
        'migration_guard_human_approved',
        'S4_BUILD_HEAL',
        'migration-guard',
        `[APPROVED] 破坏性 SQL 迁移已获人工高危卡点授权放行（${mig.findings.length} 处）`,
        { findings: mig.findings }
      );
    }

    this.recordAudit(
      run,
      'security_scan_passed',
      'S4_BUILD_HEAL',
      'security-gate',
      bf.isBrownfield
        ? `[PASS] L1 增量静态安全（Diff-Only · ${bf.changedFilesOnly?.length ?? 0} 个改动文件）与破坏性 SQL 迁移双门禁通过`
        : '[PASS] L1 静态安全与破坏性 SQL 迁移双门禁通过',
      {}
    );

    // 3. L1 Static Code Quality Blockers (Diff-Only for brownfield legacy repos so untouched legacy debt won't block)
    const qualityCheck = evaluateWorkspaceQuality(project.workspacePath, profile.targetType, {
      changedFilesOnly: bf.changedFilesOnly,
      isBrownfield: bf.isBrownfield,
    });
    const codeBlockers = qualityCheck.blockers.filter((b) => b.category === 'code_quality');
    if (codeBlockers.length > 0) {
      const summary = codeBlockers.map((b) => `[${b.rule}] ${b.file}: ${b.detail}`).join('\n');
      this.recordAudit(
        run,
        'code_quality_failed',
        'S4_BUILD_HEAL',
        'quality-gate',
        `[FAIL] L1 代码质量门禁拦截 ${codeBlockers.length} 项阻塞问题`,
        { blockers: codeBlockers }
      );
      return { layer: 'L1_STATIC', output: summary };
    }

    const checks: { layer: GateLayer; name: string; command: string | null }[] = options?.compileAndMigrateOnly
      ? [
          { layer: 'L1_STATIC', name: 'typecheck', command: bf.commands.typecheck },
          { layer: 'L2_TEST', name: 'migrate', command: bf.commands.migrate },
        ]
      : [
          { layer: 'L1_STATIC', name: 'typecheck', command: bf.commands.typecheck },
          { layer: 'L2_TEST', name: 'migrate', command: bf.commands.migrate },
          { layer: 'L2_TEST', name: 'acceptance-test', command: bf.commands.test },
          { layer: 'L3_E2E', name: 'e2e-smoke', command: bf.commands.e2e },
        ];

    for (const check of checks) {
      if (!check.command) continue;
      const res = await this.runProfileCommand(
        project,
        run,
        'S4_BUILD_HEAL',
        check.name,
        check.command,
        signal
      );
      if (!res.ok) {
        return { layer: check.layer, output: res.output };
      }
    }
    return null;
  }

  private async runProfileCommand(
    project: ProjectRecord,
    run: RunRecord,
    stageId: StageId,
    label: string,
    command: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; output: string }> {
    const projectEnv = {
      ...loadProjectEnv(project.workspacePath),
      ...buildFeatureFlagEnv(project.workspacePath),
    };
    const onLog = (chunk: string, stream: 'stdout' | 'stderr') => {
      this.appendLiveLog(run, stageId, `cmd:${label}`, stream, chunk, project.workspacePath);
    };
    this.appendLiveLog(run, stageId, `cmd:${label}`, 'stdout', `$ ${command}\n`, project.workspacePath);
    let result = await runInSandbox({
      mode: project.sandboxMode,
      cwd: project.workspacePath,
      command,
      env: projectEnv,
      timeoutMs: 60_000,
      signal,
      dockerImage: project.sandboxImage ?? undefined,
      onLog,
    });

    // Flaky environment guard: retry once on transient port/network flake before blaming source code
    if (!result.ok && isLikelyTransientFlake(result.output) && !signal?.aborted) {
      this.recordAudit(
        run,
        'flake_retry',
        stageId,
        'anti-loop-guard',
        `检测到疑似环境瞬态抖动 (${label})，300ms 后自动重试一次以防假性修复循环`,
        {}
      );
      await new Promise((r) => setTimeout(r, 300));
      result = await runInSandbox({
        mode: project.sandboxMode,
        cwd: project.workspacePath,
        command,
        env: projectEnv,
        timeoutMs: 60_000,
        signal,
        dockerImage: project.sandboxImage ?? undefined,
        onLog,
      });
    }

    this.recordAudit(
      run,
      result.ok ? 'command_passed' : 'command_failed',
      stageId,
      `gate-runner(${result.modeUsed})`,
      `[${result.ok ? 'PASS' : 'FAIL'}] ${label}: ${command}`,
      { output: result.output.slice(0, 1200) }
    );
    return { ok: result.ok, output: result.output };
  }

  private assertRequiredFiles(
    workspacePath: string,
    relativePaths: string[],
    context?: { runnerId?: string; rawOutput?: string }
  ): void {
    for (const rel of relativePaths) {
      if (!fs.existsSync(path.join(workspacePath, rel))) {
        const firstLine = context?.rawOutput
          ? context.rawOutput
              .split('\n')
              .map((l) => l.trim())
              .find(Boolean)
              ?.slice(0, 160)
          : undefined;
        const detail = context?.runnerId
          ? `（当前引擎 ${context.runnerId} 未在工作区写出该文件${firstLine ? `；输出摘要：${firstLine}` : ''}）`
          : '';
        throw new Error(`阶段契约缺失必要产物：${rel}${detail}`);
      }
    }
  }

  private markActiveRunningStages(
    run: RunRecord,
    nextStatus: 'failed' | 'blocked',
    summary: string
  ): void {
    const now = new Date().toISOString();
    for (const st of this.db.listStageRuns(run.id)) {
      if (st.status === 'running') {
        this.upsertStage(run, {
          stageId: st.stageId,
          status: nextStatus,
          summary: summary.slice(0, 240),
          commitSha: st.commitSha,
          artifactFiles: st.artifactFiles,
          startedAt: st.startedAt,
          finishedAt: now,
        });
      }
    }
  }

  private pauseAtGate(
    run: RunRecord,
    stageId: StageId,
    gateKey: string,
    title: string,
    description: string
  ): void {
    const gate: GateRecord = {
      id: crypto.randomUUID(),
      runId: run.id,
      stageId,
      gateKey,
      title,
      description: redactSecrets(description),
      status: 'pending',
      reviewerNote: null,
      resolvedBy: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    this.db.insertGate(gate);
    this.db.updateRun(run.id, { status: 'waiting_gate', currentStage: stageId });
    this.db.updateProject(run.projectId, { status: 'waiting_gate' });
    this.recordAudit(run, 'gate_paused', stageId, 'orchestrator', `流水线暂停，等待人工确认：${title}`, {
      gateId: gate.id,
      gateKey,
    });
    this.emitStream('gate_created', run.projectId, run.id, { gate });
    this.emitStream('run_updated', run.projectId, run.id, { status: 'waiting_gate', currentStage: stageId });
    void this.notify(
      run,
      gateKey === 'GATE_LOOP_GUARD' ? 'loop_stopped' : 'gate_paused',
      title,
      description
    );
  }

  private async notify(
    run: RunRecord,
    event: NotificationPayload['event'],
    title: string,
    summary: string
  ): Promise<void> {
    const project = this.db.getProject(run.projectId);
    if (!project) return;
    const res = await sendWebhookNotification(project.webhookUrl, {
      event,
      projectName: project.name,
      projectId: project.id,
      runId: run.id,
      iterationNo: run.iterationNo,
      title,
      summary,
      timestamp: new Date().toISOString(),
    });
    if (res.sent) {
      this.recordAudit(run, 'webhook_notified', run.currentStage, 'notifier', `已发送无人值守告警通知：${title}`, {
        event,
        status: res.status,
      });
    }
  }

  private upsertStage(run: RunRecord, stage: Omit<StageRunRecord, 'id' | 'runId'>): void {
    this.db.upsertStageRun({
      id: crypto.randomUUID(),
      runId: run.id,
      ...stage,
    });
    this.emitStream('stage_updated', run.projectId, run.id, { stage });
  }

  private enqueueAsyncFileAppend(runId: string, filePath: string, line: string, maxBytes = 2 * 1024 * 1024): void {
    const prev = this.logWriteChains.get(runId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        try {
          const stat = await fs.promises.stat(filePath);
          if (stat.size >= maxBytes) return;
        } catch {
          // file does not exist yet
        }
        await fs.promises.appendFile(filePath, line, 'utf8');
      })
      .catch(() => {
        // Non-fatal disk write error should not crash pipeline execution
      });
    this.logWriteChains.set(runId, next);
  }

  private async flushRunLogWrites(runId: string): Promise<void> {
    while (true) {
      const pending = this.logWriteChains.get(runId);
      if (!pending) return;
      await pending.catch(() => {});
      if (this.logWriteChains.get(runId) === pending) {
        this.logWriteChains.delete(runId);
        return;
      }
    }
  }

  private recordAudit(
    run: RunRecord,
    eventType: string,
    stageId: StageId | null,
    actor: string,
    message: string,
    payload: Record<string, unknown>,
    workspacePath?: string
  ): void {
    const event: AuditEventRecord = {
      id: crypto.randomUUID(),
      runId: run.id,
      projectId: run.projectId,
      eventType,
      stageId,
      actor,
      message: redactSecrets(message),
      payload: redactObject(payload),
      createdAt: new Date().toISOString(),
    };
    this.db.insertAuditEvent(event);

    const wsPath = workspacePath ?? this.db.getProject(run.projectId)?.workspacePath;
    if (wsPath) {
      const logPath = path.join(wsPath, '.pipeline/run-log.jsonl');
      this.enqueueAsyncFileAppend(run.id, logPath, `${JSON.stringify(event)}\n`, 8 * 1024 * 1024);
    }

    this.emitStream('audit_event', run.projectId, run.id, { event });
  }

  private appendLiveLog(
    run: RunRecord,
    stageId: StageId,
    source: string,
    stream: 'stdout' | 'stderr',
    rawText: string,
    workspacePath?: string
  ): void {
    const text = redactSecrets(rawText);
    if (!text) return;
    const entry: LiveLogEntry = {
      id: crypto.randomUUID(),
      runId: run.id,
      stageId,
      source,
      stream,
      text: text.slice(0, 4000),
      timestamp: new Date().toISOString(),
    };
    const bucket = this.liveLogs.get(run.id) ?? [];
    const prev = bucket[bucket.length - 1];
    if (
      prev &&
      prev.stageId === stageId &&
      prev.source === source &&
      prev.stream === stream &&
      prev.text.length + entry.text.length <= 16_000
    ) {
      prev.text += entry.text;
    } else {
      bucket.push({ ...entry });
      if (bucket.length > 400) {
        bucket.splice(0, bucket.length - 400);
      }
    }
    this.liveLogs.set(run.id, bucket);

    // Persist raw log line asynchronously (.pipeline/logs/<runId>.jsonl) without blocking event loop
    const wsPath = workspacePath ?? this.db.getProject(run.projectId)?.workspacePath;
    if (wsPath && fs.existsSync(wsPath)) {
      const logPath = this.getRunLogFilePath(wsPath, run.id);
      this.enqueueAsyncFileAppend(run.id, logPath, `${JSON.stringify(entry)}\n`, 2 * 1024 * 1024);
    }

    this.emitStream('log_chunk', run.projectId, run.id, { entry });
  }

  private emitStream(
    type: PipelineStreamEvent['type'],
    projectId: string,
    runId: string,
    data: Record<string, unknown>
  ): void {
    const payload: PipelineStreamEvent = {
      type,
      projectId,
      runId,
      timestamp: new Date().toISOString(),
      data,
    };
    this.emit('stream', payload);
  }

  private resolveProjectProfile(project: ProjectRecord): StackProfile {
    if (project.resolvedProfileId) {
      const resolved = getProfileById(project.resolvedProfileId);
      if (resolved) return resolved;
    }
    return recommendProfile(project.requirement, project.requestedProfileId).profile;
  }

  private loadTaskSlices(workspacePath: string): TaskSlice[] {
    const file = path.join(workspacePath, '.pipeline/03-tasks.json');
    if (!fs.existsSync(file)) {
      throw new Error('Missing .pipeline/03-tasks.json from S3_TASKS_TESTS');
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks?: TaskSlice[] };
    if (!Array.isArray(parsed.tasks) || parsed.tasks.length === 0) {
      throw new Error('.pipeline/03-tasks.json contains no task slices');
    }
    return parsed.tasks;
  }

  private loadTestLock(workspacePath: string): TestLockManifest {
    const file = path.join(workspacePath, '.pipeline/test-lock.json');
    if (!fs.existsSync(file)) {
      throw new Error('Missing .pipeline/test-lock.json from S3_TASKS_TESTS');
    }
    return JSON.parse(fs.readFileSync(file, 'utf8')) as TestLockManifest;
  }

  private loadQualityScorecard(workspacePath: string): QualityScorecard | null {
    const file = path.join(workspacePath, '.pipeline/quality-report.json');
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as QualityScorecard;
    } catch {
      return null;
    }
  }

  private loadCodeReviewReport(workspacePath: string): CodeReviewReport | null {
    const file = path.join(workspacePath, '.pipeline/code-review.json');
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as CodeReviewReport;
    } catch {
      return null;
    }
  }

  private loadVerificationReport(workspacePath: string): RuntimeVerificationReport | null {
    const file = path.join(workspacePath, '.pipeline/verification-report.json');
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as RuntimeVerificationReport;
    } catch {
      return null;
    }
  }

  private getNextStage(current: StageId): StageId | null {
    const idx = PIPELINE_STAGES.findIndex((s) => s.id === current);
    if (idx < 0 || idx + 1 >= PIPELINE_STAGES.length) return null;
    return PIPELINE_STAGES[idx + 1]!.id;
  }

  private listScreenshots(workspacePath: string): string[] {
    const dir = path.join(workspacePath, '.pipeline');
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => isAllowedScreenshotName(name))
      .sort((a, b) => a.localeCompare(b));
  }

  private listPipelineArtifacts(workspacePath: string): {
    name: string;
    size: number;
    updatedAt: string;
  }[] {
    const dir = path.join(workspacePath, '.pipeline');
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => !name.startsWith('.'))
      .map((name) => {
        const stat = fs.statSync(path.join(dir, name));
        return { name, size: stat.size, updatedAt: stat.mtime.toISOString() };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private listWorkspaceFiles(workspacePath: string): WorkspaceFileEntry[] {
    if (!fs.existsSync(workspacePath)) return [];
    const results: WorkspaceFileEntry[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (IGNORED_TREE_DIRS.has(entry.name)) continue;
        if (entry.name === '.env' || entry.name === '.env.local') continue;
        const abs = path.join(dir, entry.name);
        const rel = path.relative(workspacePath, abs);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          const stat = fs.statSync(abs);
          results.push({
            path: rel,
            size: stat.size,
            category: rel.startsWith('.pipeline/') ? 'pipeline' : 'source',
          });
        }
      }
    };
    walk(workspacePath);
    return results.sort((a, b) => {
      if (a.category !== b.category) return a.category === 'pipeline' ? -1 : 1;
      return a.path.localeCompare(b.path);
    });
  }
}

function normalizeIncidentPayload(raw: Record<string, unknown>): {
  source: IncidentSource;
  severity: IncidentSeverity;
  title: string;
  errorDetail: string;
  reportedBy: string;
} {
  // 1. Prometheus Alertmanager Webhook format
  if (Array.isArray(raw.alerts) && raw.alerts.length > 0) {
    const first = raw.alerts[0] as {
      labels?: Record<string, string>;
      annotations?: Record<string, string>;
    };
    const sev = String(first.labels?.severity ?? 'critical').toLowerCase();
    return {
      source: 'alertmanager',
      severity: sev === 'warning' || sev === 'medium' ? 'medium' : sev === 'high' ? 'high' : 'critical',
      title:
        first.annotations?.summary ||
        first.labels?.alertname ||
        'Prometheus Alertmanager 生产告警',
      errorDetail:
        first.annotations?.description || JSON.stringify(first.labels ?? raw.alerts[0]),
      reportedBy: 'alertmanager-webhook',
    };
  }

  // 2. Sentry Webhook format
  if (raw.data && typeof raw.data === 'object' && 'issue' in (raw.data as Record<string, unknown>)) {
    const issue = (raw.data as { issue?: Record<string, unknown> }).issue ?? {};
    const level = String(issue.level ?? 'error').toLowerCase();
    return {
      source: 'sentry',
      severity: level === 'fatal' ? 'critical' : level === 'warning' ? 'medium' : 'high',
      title: String(issue.title ?? 'Sentry 线上异常事件'),
      errorDetail: String(issue.culprit ?? issue.permalink ?? JSON.stringify(issue).slice(0, 800)),
      reportedBy: 'sentry-webhook',
    };
  }

  // 3. Direct ForgeFlow / Manual / Generic Webhook format
  const rawSource = String(raw.source ?? 'manual');
  const source: IncidentSource = ['watchdog', 'sentry', 'alertmanager', 'webhook', 'manual'].includes(
    rawSource
  )
    ? (rawSource as IncidentSource)
    : 'webhook';
  const rawSev = String(raw.severity ?? 'high').toLowerCase();
  const severity: IncidentSeverity = ['critical', 'high', 'medium'].includes(rawSev)
    ? (rawSev as IncidentSeverity)
    : 'high';
  const title = String(raw.title ?? '').trim();
  const errorDetail = String(raw.errorDetail ?? raw.message ?? '').trim();
  if (!title) {
    throw new Error('事故标题不能为空');
  }
  return {
    source,
    severity,
    title,
    errorDetail: errorDetail || title,
    reportedBy: String(raw.reportedBy ?? 'human-operator'),
  };
}

function sanitizeStartCommand(raw: string): string {
  const clean = raw.trim();
  if (/[\r\n\0]/.test(clean) || clean.length > 400) {
    throw new Error('自定义启动命令 (appStartCommand) 不合法（禁止换行/空字节且长度 <= 400）');
  }
  return clean;
}

function sanitizeHealthPath(raw: string): string {
  const clean = raw.trim();
  if (!clean.startsWith('/') || /[\s\r\n\0]/.test(clean) || clean.includes('..')) {
    throw new Error('自定义健康检查路径 (appHealthPath) 必须以 "/" 开头且不含空白或路径穿越');
  }
  return clean;
}

const ALLOWED_SCREENSHOT_RE =
  /^(?:web-desktop-screenshot|web-mobile-screenshot|mobile-device-screenshot|design-prototype-preview|(?:scenario|failure)-[a-zA-Z0-9_-]{1,64})\.png$/;

function isAllowedScreenshotName(name: string): boolean {
  return ALLOWED_SCREENSHOT_RE.test(name);
}
