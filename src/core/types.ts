import type { LoopGuardVerdict } from './anti-loop.js';
import type { ProjectCustomCommands } from './brownfield.js';
import type { CodeReviewReport } from './code-reviewer.js';
import type {
  DesignMode,
  DesignReferenceAsset,
  DesignSpec,
  DesignUploadInput,
} from './design-system.js';
import type { LessonRecord } from './lessons-memory.js';
import type { LivePreviewInfo } from './preview-manager.js';
import type { QualityScorecard } from './quality-gate.js';
import type { FeatureFlagRecord } from './release-policy.js';
import type { RuntimeVerificationReport } from './runtime-verifier.js';
import type { SandboxMode } from './sandbox.js';
import type { StackPreferences } from './profiles/framework-catalog.js';

export type { StackPreferences };

export type GitDeliveryMode = 'direct-push' | 'pull-request';

export type StageId =
  | 'S1_PRD_STACK'
  | 'S2_ARCH_DB'
  | 'S3_TASKS_TESTS'
  | 'S4_BUILD_HEAL'
  | 'S5_STAGE_VERIFY'
  | 'S6_DEPLOY_VERIFY';

export const PIPELINE_STAGES: readonly {
  id: StageId;
  order: number;
  label: string;
  description: string;
  gateAfter?: {
    id: 'GATE_0_PRD' | 'GATE_1_SPEC' | 'GATE_1B_TESTS' | 'GATE_2_RELEASE';
    title: string;
    description: string;
    optionalByDefault?: boolean;
  };
}[] = [
  {
    id: 'S1_PRD_STACK',
    order: 1,
    label: '需求分析 & 选型',
    description: '解析原始需求或迭代变更、澄清边界并匹配最优技术栈 Profile',
    gateAfter: {
      id: 'GATE_0_PRD',
      title: '人工卡点 0：确认 PRD 需求边界与技术栈选型',
      description: '在进入多轮架构与 UI 视觉生成前，确认业务范围、角色边界与选定技术栈无误。',
      optionalByDefault: true,
    },
  },
  {
    id: 'S2_ARCH_DB',
    order: 2,
    label: '架构 & 设计规范',
    description: '生成系统架构、DDL 表结构、OpenAPI 契约与 UI 设计规范/原型（旧项目自动保持原风格）',
    gateAfter: {
      id: 'GATE_1_SPEC',
      title: '人工卡点 1：确认 PRD、架构 Schema 与 UI 设计稿',
      description: '冻结核心表结构、验收口径与前端设计原型（支持一键导出至 Figma）后再进入编码，避免返工与意图漂移。',
    },
  },
  {
    id: 'S3_TASKS_TESTS',
    order: 3,
    label: '任务切片 & 锁定测试',
    description: '初始化 Profile 契约骨架、拆解垂直切片并建立 SHA-256 验收测试锁',
    gateAfter: {
      id: 'GATE_1B_TESTS',
      title: '人工卡点 1.5：确认任务切片与 SHA-256 锁定验收用例',
      description: '在 AI 消耗主要编码预算前，审阅拆解切片、业务验收剧本与即将锁定的测试清单，防止锁定错误的验收口径。',
      optionalByDefault: true,
    },
  },
  {
    id: 'S4_BUILD_HEAL',
    order: 4,
    label: '开发 & 自愈修复环',
    description: '执行安全/破坏性迁移扫描、L1/L2/L3 门禁与 6 层防死循环自愈引擎',
  },
  {
    id: 'S5_STAGE_VERIFY',
    order: 5,
    label: '预发部署 & 自动验收',
    description: '执行构建、预发部署、端到端冒烟验证与验收报告留痕',
    gateAfter: {
      id: 'GATE_2_RELEASE',
      title: '人工卡点 2：预发环境验收与上线放行',
      description: '审阅验收报告、安全扫描结果、自愈修复 Diff 后放行生产或批注打回。',
    },
  },
  {
    id: 'S6_DEPLOY_VERIFY',
    order: 6,
    label: '生产发布 & 线上探针',
    description: '打 Release Git Tag、执行健康探针，失败自动回滚至上一个健康版本',
  },
] as const;

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_gate'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type StageStatus = 'pending' | 'running' | 'completed' | 'failed' | 'blocked';

export type GateStatus = 'pending' | 'approved' | 'changes_requested' | 'rejected';

export type GateAction = 'approve' | 'changes_requested' | 'reject';

export type GateLayer = 'L1_SECURITY' | 'L1_STATIC' | 'L2_TEST' | 'L3_E2E' | 'L4_DEPLOY';

export type RunnerKind = 'builtin' | 'cli' | 'api';

export type TargetType = 'web' | 'mobile' | 'api' | 'desktop';

export type StressTestTier = 'auto' | 'fast' | 'standard' | 'deep';

export type VerificationPackId =
  | 'terminal-web'
  | 'terminal-miniprogram'
  | 'terminal-mobile-app'
  | 'terminal-hybrid-app'
  | 'terminal-desktop'
  | 'terminal-api'
  | 'domain-financial-ledger'
  | 'domain-rbac-idor'
  | 'domain-public-seo';

export interface VerificationPolicyConfig {
  stressTier?: StressTestTier;
  forceEnablePacks?: VerificationPackId[];
  forceSkipPacks?: VerificationPackId[];
}

export type MobileTestTarget =
  | 'auto'
  | 'local-usb'
  | 'remote-adb'
  | 'appium-farm'
  | 'cloud-farm'
  | 'redroid-docker'
  | 'contract-only';

export const MOBILE_TEST_TARGETS: readonly {
  id: MobileTestTarget;
  label: string;
  description: string;
  needsEndpoint: boolean;
  endpointPlaceholder?: string;
}[] = [
  {
    id: 'auto',
    label: '智能自动选择（真机优先 + 自动兜底）',
    description: '按「远程真机池/ADB → 本机 USB 真机/模拟器 → ReDroid 云手机 → 云端契约校验」自动降级兜底',
    needsEndpoint: false,
  },
  {
    id: 'local-usb',
    label: '本机 USB 真机 / iOS 模拟器',
    description: '直接调用本机连接的 Android ADB 真机或 macOS iOS Simulator + Maestro CLI 执行 UI 与断网流',
    needsEndpoint: false,
  },
  {
    id: 'remote-adb',
    label: '远程 ADB 真机（兼容 GADS / Sonic / STF）',
    description: '通过 adb connect 连接局域网/远程真机隧道，支持自动抓屏与 logcat 崩溃栈回传',
    needsEndpoint: true,
    endpointPlaceholder: '192.168.1.50:5555',
  },
  {
    id: 'appium-farm',
    label: 'Appium Device Farm / Sonic / GADS 真机池 API',
    description: '通过 HTTP 接口对接私有真机池调度节点，自动探测在线真机并下发自动化会话',
    needsEndpoint: true,
    endpointPlaceholder: 'http://192.168.1.60:4723',
  },
  {
    id: 'cloud-farm',
    label: '公有云真机平台（BrowserStack / Firebase / Maestro Cloud）',
    description: '将 Maestro UI 流与构建契约推送至云真机 HTTP 调度接口（凭据读取自隔离密钥 CLOUD_DEVICE_FARM_TOKEN）',
    needsEndpoint: true,
    endpointPlaceholder: 'https://api.device-farm.example.com/v1/runs',
  },
  {
    id: 'redroid-docker',
    label: 'ReDroid Docker 开源云手机',
    description: '连接同宿主机或 Compose 启动的 ReDroid Android 容器 (adb connect redroid:5555)',
    needsEndpoint: true,
    endpointPlaceholder: 'redroid:5555',
  },
  {
    id: 'contract-only',
    label: '仅云端契约与后端四维校验（零设备兜底）',
    description: '不依赖任何真机或模拟器，执行包名清单、Maestro↔testID 同步、安全区、客户端弱网安全与后端压测',
    needsEndpoint: false,
  },
] as const;

export type DeployTarget =
  | 'local-sandbox'
  | 'docker-local'
  | 'webhook-cd'
  | 'ssh-docker'
  | 'eas-build'
  | 'wechat-miniprogram-ci';

export const DEPLOY_TARGETS: readonly {
  id: DeployTarget;
  label: string;
  description: string;
  needsEndpoint: boolean;
  endpointPlaceholder?: string;
}[] = [
  {
    id: 'local-sandbox',
    label: '本地隔离沙箱发布（默认兜底）',
    description: '运行项目内置构建与预发契约脚本并执行临时端口真实 HTTP 探针，零外部云账号依赖',
    needsEndpoint: false,
  },
  {
    id: 'webhook-cd',
    label: '云端 CD Webhook（阿里云云效 / 腾讯云 CODING / Vercel / GitHub Actions）',
    description: '向外部 CD 平台发送带 HMAC 签名与 DEPLOY_TOKEN 鉴权的发布请求，自动回填线上 URL 供哨兵持续巡检',
    needsEndpoint: true,
    endpointPlaceholder: 'https://api.deploy.example.com/v1/deployments',
  },
  {
    id: 'ssh-docker',
    label: '阿里云 ECS / 腾讯云 CVM / Linux 服务器（SSH + Docker + 自动 HTTPS）',
    description: '通过非交互 SSH 连接目标主机，自动拉取最新 Release Tag 并执行 docker compose up -d --build（有 Caddyfile 时自动签发 HTTPS）',
    needsEndpoint: true,
    endpointPlaceholder: 'deploy@203.0.113.10:/srv/apps/my-app',
  },
  {
    id: 'docker-local',
    label: '本机 / 同宿主机 Docker 镜像构建部署',
    description: '基于工作区 Dockerfile 执行 docker build 验证镜像可打包性（无 Docker 时自动降级兜底）',
    needsEndpoint: false,
  },
  {
    id: 'eas-build',
    label: 'Expo EAS 云端构建与商店自动提审（iOS / Android）',
    description: '自动补齐图标/隐私清单并调用 eas build / --auto-submit 推送至 TestFlight 与 Google Play（凭据隔离存于 .env.local）',
    needsEndpoint: false,
  },
  {
    id: 'wechat-miniprogram-ci',
    label: '微信小程序官方 CI（真机扫码预览 / 自动上传体验版）',
    description: '自动生成完整多页 Taro/uni-app 小程序工程并调用 miniprogram-ci 出码预览或上传体验版（需 AppID 与上传私钥）',
    needsEndpoint: false,
  },
] as const;

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  requirement: string;
  requestedProfileId: string;
  resolvedProfileId: string | null;
  stackPreferences?: StackPreferences | null;
  workspacePath: string;
  runnerId: string;
  sandboxMode: SandboxMode;
  sandboxImage: string | null;
  customCommands: ProjectCustomCommands | null;
  designMode: DesignMode;
  designCreativity: number;
  webhookUrl: string | null;
  repoUrl: string | null;
  gitDeliveryMode: GitDeliveryMode;
  canaryEnabled: boolean;
  freezeWindows: string | null;
  mobileTestTarget: MobileTestTarget;
  mobileDeviceEndpoint: string | null;
  mobileStrictRealDevice: boolean;
  verificationPolicy?: VerificationPolicyConfig | null;
  deployTarget: DeployTarget;
  deployEndpoint: string | null;
  appStartCommand: string | null;
  appHealthPath: string | null;
  productionUrl: string | null;
  autoRollbackOnIncident: boolean;
  autoHotfixOnIncident: boolean;
  createdBy: string;
  maxRepairAttempts: number;
  maxBudgetUsd: number;
  requirePrdGate: boolean;
  requireGate1: boolean;
  requireTestGate: boolean;
  requireGate2: boolean;
  status: RunStatus | 'idle';
  latestRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunRecord {
  id: string;
  projectId: string;
  iterationNo: number;
  changeRequest: string | null;
  triggeredBy: string;
  status: RunStatus;
  currentStage: StageId;
  maxRepairAttempts: number;
  maxBudgetUsd: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  durationMs: number;
  releaseTag: string | null;
  branchName?: string | null;
  prUrl?: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface StageRunRecord {
  id: string;
  runId: string;
  stageId: StageId;
  status: StageStatus;
  summary: string | null;
  commitSha: string | null;
  artifactFiles: string[];
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface GateRecord {
  id: string;
  runId: string;
  stageId: StageId;
  gateKey: string;
  title: string;
  description: string;
  status: GateStatus;
  reviewerNote: string | null;
  resolvedBy: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface RepairAttemptRecord {
  id: string;
  runId: string;
  sliceId: string;
  attemptNo: number;
  gateLayer: GateLayer;
  testLockValid: boolean;
  errorFingerprint: string;
  loopVerdict: LoopGuardVerdict;
  errorSummary: string;
  rootCause: string;
  gitDiff: string;
  passed: boolean;
  createdAt: string;
}

export interface AuditEventRecord {
  id: string;
  runId: string;
  projectId: string;
  eventType: string;
  stageId: StageId | null;
  actor: string;
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface TaskSlice {
  id: string;
  title: string;
  scope: 'database' | 'backend' | 'frontend' | 'mobile' | 'integration';
  description: string;
  acceptanceCriteria: string[];
  testFiles: string[];
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  message: string;
  date: string;
  author: string;
}

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  category: 'pipeline' | 'source';
}

export type IncidentSource = 'watchdog' | 'sentry' | 'alertmanager' | 'webhook' | 'manual';
export type IncidentSeverity = 'critical' | 'high' | 'medium';
export type IncidentStatus = 'open' | 'rolled_back' | 'hotfix_running' | 'resolved';

export interface IncidentRecord {
  id: string;
  projectId: string;
  releaseTag: string | null;
  source: IncidentSource;
  severity: IncidentSeverity;
  title: string;
  errorDetail: string;
  status: IncidentStatus;
  rollbackTag: string | null;
  hotfixRunId: string | null;
  reportedBy: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface WatchdogProjectStatus {
  projectId: string;
  productionUrl: string;
  state: 'healthy' | 'degraded' | 'failing' | 'unknown';
  consecutiveFailures: number;
  failureThreshold: number;
  lastCheckedAt: string | null;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface CreateProjectInput {
  name: string;
  requirement: string;
  requestedProfileId: string;
  stackPreferences?: StackPreferences | null;
  runnerId?: string;
  sandboxMode?: SandboxMode;
  sandboxImage?: string | null;
  customCommands?: ProjectCustomCommands | null;
  designMode?: DesignMode;
  designCreativity?: number;
  designImport?: DesignUploadInput | null;
  webhookUrl?: string | null;
  repoUrl?: string | null;
  gitDeliveryMode?: GitDeliveryMode;
  canaryEnabled?: boolean;
  freezeWindows?: string | null;
  mobileTestTarget?: MobileTestTarget;
  mobileDeviceEndpoint?: string | null;
  mobileStrictRealDevice?: boolean;
  verificationPolicy?: VerificationPolicyConfig | null;
  deployTarget?: DeployTarget;
  deployEndpoint?: string | null;
  appStartCommand?: string | null;
  appHealthPath?: string | null;
  productionUrl?: string | null;
  autoRollbackOnIncident?: boolean;
  autoHotfixOnIncident?: boolean;
  createdBy?: string;
  maxRepairAttempts?: number;
  maxBudgetUsd?: number;
  requirePrdGate?: boolean;
  requireGate1?: boolean;
  requireTestGate?: boolean;
  requireGate2?: boolean;
}

export type UpdateProjectInput = Partial<Omit<CreateProjectInput, 'requestedProfileId' | 'createdBy'>>;

export interface FastAutoFixConfig {
  enabled: boolean;
  runnerId: string | null;
  model: string | null;
}

export interface GateEscalationOption {
  id: string;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  action: GateAction;
  note: string;
  recommended?: boolean;
}

export interface GateReviewDigest {
  prdExcerpt: string | null;
  archExcerpt: string | null;
  isBriefRequirement?: boolean;
  uxCompletions?: string[];
  restrainedNonGoals?: string[];
  autoAssumptions?: string[];
  taskSlices: {
    id: string;
    title: string;
    scope: string;
    acCount: number;
    testFiles: string[];
  }[];
  lockedTestFiles: string[];
  acceptanceScenarioTitles: string[];
  destructiveSqlFindings: { file: string; rule: string; detail: string }[];
  escalationOptions?: GateEscalationOption[];
  releaseSummary: {
    verificationScore: number | null;
    verificationPassed: boolean | null;
    qualityScore: number | null;
    acCoveragePercent: number | null;
    codeReviewApproved: boolean | null;
    codeReviewSummary: string | null;
    warningFindingsCount: number;
    repairCount: number;
    deliveryPack?: {
      acItems: { id: string; covered: boolean }[];
      dimensions: { id: string; label: string; score: number; passed: boolean }[];
      changedFilesCount: number;
      changedFilesSample: string[];
      screenshots: string[];
      riskNotes: string[];
    };
  } | null;
}

export interface LiveLogEntry {
  id: string;
  runId: string;
  stageId: StageId;
  source: string;
  stream: 'stdout' | 'stderr';
  text: string;
  timestamp: string;
}

export interface RunDetail {
  project: ProjectRecord;
  run: RunRecord;
  runs: RunRecord[];
  stages: StageRunRecord[];
  gates: GateRecord[];
  repairs: RepairAttemptRecord[];
  events: AuditEventRecord[];
  gitCommits: GitCommitSummary[];
  artifacts: { name: string; size: number; updatedAt: string }[];
  workspaceFiles: WorkspaceFileEntry[];
  secretKeys: string[];
  qualityScorecard: QualityScorecard | null;
  codeReviewReport: CodeReviewReport | null;
  verificationReport: RuntimeVerificationReport | null;
  screenshots: string[];
  releaseTags: string[];
  incidents: IncidentRecord[];
  watchdogStatus: WatchdogProjectStatus | null;
  lessons: LessonRecord[];
  featureFlags: FeatureFlagRecord[];
  livePreview: LivePreviewInfo | null;
  designSpec: DesignSpec | null;
  hasDesignPrototype: boolean;
  designRefs: DesignReferenceAsset[];
  designVariants?: import('./design/variant-explorer.js').DesignVariantsManifest | null;
  gateDigest?: GateReviewDigest | null;
}

export interface PipelineStreamEvent {
  type:
    | 'run_updated'
    | 'stage_updated'
    | 'gate_created'
    | 'gate_resolved'
    | 'repair_recorded'
    | 'audit_event'
    | 'log_chunk'
    | 'incident_updated';
  projectId: string;
  runId: string;
  timestamp: string;
  data: Record<string, unknown>;
}
