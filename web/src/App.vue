<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  AuditEventRecord,
  CreateProjectInput,
  GateAction,
  IncidentSeverity,
  LiveLogEntry,
  ProjectRecord,
  RepairAttemptRecord,
  RunDetail,
  StageId,
  StageRunRecord,
  TargetType,
  UpdateProjectInput,
} from '../../src/core/types.js';
import { resolveFrameworkPlan } from '../../src/core/profiles/framework-catalog.js';
import type { AuthStatePayload, MetaPayload } from './lib/api.js';
import { api } from './lib/api.js';
import { parseMarkdownBlocks } from './lib/markdown.js';
import CreateProjectModal from './components/CreateProjectModal.vue';
import DesignStudioModal, { type DesignStudioTab } from './components/DesignStudioModal.vue';
import GateBanner from './components/GateBanner.vue';
import OpsPanel from './components/OpsPanel.vue';
import ProjectSettingsModal from './components/ProjectSettingsModal.vue';
import QualityVerificationPanel from './components/QualityVerificationPanel.vue';
import RunnerSettingsModal from './components/RunnerSettingsModal.vue';
import TeamAuthModal from './components/TeamAuthModal.vue';

type ActiveTab = 'gate' | 'files' | 'logs' | 'quality' | 'ops' | 'repairs' | 'audit' | 'secrets' | 'profiles';

const authState = ref<AuthStatePayload | null>(null);
const loginUsername = ref('');
const loginPassword = ref('');
const loginError = ref<string | null>(null);
const teamModalOpen = ref(false);

const meta = ref<MetaPayload | null>(null);
const projects = ref<ProjectRecord[]>([]);
const selectedProjectId = ref<string | null>(null);
const selectedRunId = ref<string | null>(null);
const runDetail = ref<RunDetail | null>(null);

const activeTab = ref<ActiveTab>('files');
const selectedFilePath = ref<string | null>(null);
const fileContent = ref<string>('');
const fileLoading = ref(false);
const previewMarkdown = ref(true);
const previewDesignProto = ref(true);

const liveLogs = ref<LiveLogEntry[]>([]);
const logContainerRef = ref<HTMLElement | null>(null);
const settingsModalOpen = ref(false);
const settingsSaving = ref(false);
const runnerModalOpen = ref(false);

const replayStep = ref<number>(0);
const eventFilterStage = ref<string>('ALL');

const modalOpen = ref(false);
const submitting = ref(false);
const gateBusy = ref(false);
const actionBusy = ref(false);
const toastMessage = ref<string | null>(null);
const sseConnected = ref(false);
const sseDisconnected = ref(false);
const preferredRunnerId = ref<string | null>(null);
const browserOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true);

const showIterationBox = ref(false);
const iterationChangeRequest = ref('');
const requirementExpanded = ref(false);
const newSecretKey = ref('');
const newSecretValue = ref('');

const previewBusy = ref(false);

let unsubscribeSse: (() => void) | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let sidebarRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let loadedRunLogsId: string | null = null;
let loadedFileRunKey: string | null = null;

const requiresLogin = computed(
  () => Boolean(authState.value?.teamAuthActive && !authState.value?.user)
);

const canWrite = computed(() => {
  const role = meta.value?.currentUser.role ?? authState.value?.user?.role;
  return role === 'admin' || role === 'developer';
});

const isAdmin = computed(() => {
  const role = meta.value?.currentUser.role ?? authState.value?.user?.role;
  return role === 'admin';
});

function handleRunnersUpdated(nextRunners: MetaPayload['runners'], savedRunnerId?: string) {
  if (meta.value) {
    meta.value = { ...meta.value, runners: nextRunners };
  }
  if (savedRunnerId) {
    preferredRunnerId.value = savedRunnerId;
  }
}

const selectedProject = computed(
  () => projects.value.find((p) => p.id === selectedProjectId.value) ?? null
);

const selectedProjectRunnerInfo = computed(
  () => meta.value?.runners.find((r) => r.id === selectedProject.value?.runnerId) ?? null
);

const selectedProjectStackPlan = computed(() => {
  const proj = selectedProject.value;
  if (!proj) return null;
  const pid = proj.resolvedProfileId ?? proj.requestedProfileId;
  const targetType: TargetType =
    pid === 'mobile-expo' ? 'mobile' : pid === 'api-service' ? 'api' : 'web';
  return resolveFrameworkPlan({
    requirement: proj.requirement,
    targetType,
    preferences: proj.stackPreferences ?? null,
  });
});

const alternateReadyRealRunner = computed(() => {
  const list = meta.value?.runners ?? [];
  const curId = selectedProject.value?.runnerId;
  if (preferredRunnerId.value && preferredRunnerId.value !== curId) {
    const pref = list.find(
      (r) => r.id === preferredRunnerId.value && r.kind !== 'builtin' && r.available
    );
    if (pref) return pref;
  }
  return list.find((r) => r.kind !== 'builtin' && r.available && r.id !== curId) ?? null;
});

const pendingGate = computed(
  () => runDetail.value?.gates.find((g) => g.status === 'pending') ?? null
);

const canResume = computed(() =>
  ['interrupted', 'failed', 'cancelled'].includes(runDetail.value?.run.status ?? '')
);

const canCancel = computed(() =>
  ['running', 'queued'].includes(runDetail.value?.run.status ?? '')
);

const isAppCodeBuiltForPreview = computed(() => {
  const detail = runDetail.value;
  if (!detail) return false;
  if (detail.run.iterationNo > 1) return true;
  return detail.stages.some((s) => s.stageId === 'S4_BUILD_HEAL' && s.status === 'completed');
});

const currentRunningStageLabel = computed(() => {
  const stageId = runDetail.value?.run.currentStage;
  if (!stageId) return '队列调度中';
  const stageMeta = meta.value?.stages.find((s) => s.id === stageId);
  return stageMeta ? `S${stageMeta.order} · ${stageMeta.label}` : stageId;
});

const ROLE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  'product-analyst': 'AI 产品体验分析师',
  'solution-architect': 'AI 解决方案架构师',
  'creative-director': 'AI 创意视觉主创',
  'qa-engineer': 'AI 测试与切片工程师',
  'fullstack-coder': 'AI 全栈研发工程师',
  'repair-engineer': 'AI 根因自愈工程师',
  'code-reviewer': 'AI 对抗式代码审查员',
  'release-engineer': 'AI 预发与发布工程师',
};

function formatLogSourceLabel(source: string): string {
  const parts = source.split(':');
  if (parts.length === 2 && parts[0] && parts[1]) {
    const roleLabel = ROLE_DISPLAY_NAMES[parts[1]] ?? parts[1];
    return `${roleLabel} (${parts[0]})`;
  }
  return `沙箱终端 · ${source}`;
}

function formatLogStageLabel(stageId: StageId): string {
  const found = meta.value?.stages.find((s) => s.id === stageId);
  return found ? `S${found.order} ${found.label}` : stageId;
}

function normalizeLogDisplayText(raw: string): string {
  // Collapse any historical raw <<<FILE>>> or JSON "files" source-code dumps from older runs into concise 1-line operational receipts
  let out = raw;
  if (/<<<\s*FILE\b/i.test(out)) {
    const firstMarkerIdx = out.search(/SUMMARY:|<<<\s*FILE\b/i);
    if (firstMarkerIdx > 120) {
      const prefix = out.slice(0, firstMarkerIdx);
      const keptLines = prefix
        .split(/\r?\n/)
        .filter((l) => /^\s*(?:\[|▶|↳|💭|📋|🔍|📄|✎|✓|⚠|✕|\$)/.test(l));
      out = `${keptLines.join('\n')}${keptLines.length ? '\n' : ''}💭 模型已完成方案推演\n${out.slice(firstMarkerIdx)}`;
    }
    out = out.replace(
      /<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>[ \t]*\r?\n([\s\S]*?)(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|(?=<<<\s*FILE\b)|$)/gi,
      (_all, filePath: string, body: string) => {
        const cleanPath = String(filePath).trim().replace(/^[`"']+|[`"']+$/g, '');
        const lines = String(body).split(/\r?\n/).length;
        return `✓ 已生成文件：${cleanPath}（${lines} 行 · 源码请切至「产物与源码」查看）\n`;
      }
    );
  } else if (out.includes('"files"') && /"path"\s*:\s*"/.test(out)) {
    const filePaths = [...out.matchAll(/"path"\s*:\s*"([^"\r\n]+)"/g)].map((m) => m[1]);
    const kept = out
      .split(/\r?\n/)
      .filter((l) => /^\s*(?:\[|▶|↳|💭|📋|🔍|📄|✎|✓|⚠|✕|\$)/.test(l));
    const fileLines = filePaths.map(
      (fp) => `✓ 已生成文件：${fp}（源码请切至「产物与源码」查看）`
    );
    out = [...kept, ...fileLines].join('\n');
  }

  // Strip repetitive legacy "⏳ 模型持续推理中（已耗时 Xs）..." / "⏳ 正在持续生成产物..." timer spam lines
  const hasRealThoughts = /^\s*💭\s*思考：/m.test(out);
  const cleanedLines = out.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (/^⏳\s*(?:模型持续推理中|正在持续生成产物)/.test(trimmed)) {
      return false;
    }
    if (hasRealThoughts && trimmed === '💭 模型正在进行任务分析与方案推理...') {
      return false;
    }
    return true;
  });
  return cleanedLines.join('\n');
}

interface MergedLogSection {
  id: string;
  stageId: StageId;
  source: string;
  stream: 'stdout' | 'stderr';
  timestamp: string;
  text: string;
}

const mergedLogSections = computed<MergedLogSection[]>(() => {
  const sections: MergedLogSection[] = [];
  for (const item of liveLogs.value) {
    const prev = sections[sections.length - 1];
    if (
      prev &&
      prev.stageId === item.stageId &&
      prev.source === item.source &&
      prev.stream === item.stream
    ) {
      prev.text += item.text;
    } else {
      sections.push({
        id: item.id,
        stageId: item.stageId,
        source: item.source,
        stream: item.stream,
        timestamp: item.timestamp,
        text: item.text,
      });
    }
  }
  return sections.map((sec) => ({
    ...sec,
    text: normalizeLogDisplayText(sec.text).trimEnd(),
  }));
});

const latestLiveActivityLine = computed(() => {
  const activeId = runDetail.value?.run.id;
  if (!activeId) return '';
  const lastSec = mergedLogSections.value[mergedLogSections.value.length - 1];
  if (lastSec) {
    const lines = lastSec.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length > 0) {
      const last = lines[lines.length - 1]!;
      return last.length > 150 ? `${last.slice(0, 150)}…` : last;
    }
  }
  const lastEvent = runDetail.value?.events.at(-1)?.message?.trim();
  if (lastEvent) {
    return lastEvent.length > 150 ? `${lastEvent.slice(0, 150)}…` : lastEvent;
  }
  return runDetail.value?.run.status === 'queued'
    ? '已在调度队列就绪，即将分配沙箱执行...'
    : 'AI 引擎与沙箱流水线正在执行当前阶段...';
});

const isMarkdownFile = computed(() =>
  Boolean(selectedFilePath.value && selectedFilePath.value.toLowerCase().endsWith('.md'))
);
const isDesignPrototypeFile = computed(
  () => selectedFilePath.value === '.pipeline/design-prototype.html'
);
const isDesignFigmaSvgFile = computed(
  () => selectedFilePath.value === '.pipeline/design-figma.svg'
);
const isDesignTokensFile = computed(
  () =>
    selectedFilePath.value === '.pipeline/design-tokens.figma.json' ||
    selectedFilePath.value === '.pipeline/design-tokens.css'
);
const canExportFigmaDesign = computed(() =>
  Boolean(
    runDetail.value?.designSpec &&
      (runDetail.value.designSpec.mode === 'generate' ||
        runDetail.value.designSpec.mode === 'imported')
  )
);
const hasExportableDesign = computed(() =>
  Boolean(runDetail.value && (runDetail.value.hasDesignPrototype || canExportFigmaDesign.value))
);
const designExportMenuOpen = ref(false);
const designExportMenuRef = ref<HTMLElement | null>(null);
const designStudioOpen = ref(false);
const designStudioTab = ref<DesignStudioTab>('prototype');

function openDesignStudio(tab: DesignStudioTab = 'prototype') {
  designExportMenuOpen.value = false;
  designStudioTab.value = tab;
  designStudioOpen.value = true;
}

function handleDesignMenuOutsideClick(event: MouseEvent) {
  if (!designExportMenuOpen.value) return;
  const target = event.target as Node | null;
  if (designExportMenuRef.value && target && !designExportMenuRef.value.contains(target)) {
    designExportMenuOpen.value = false;
  }
}

function handleDesignMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && designExportMenuOpen.value) {
    designExportMenuOpen.value = false;
  }
}

async function handleCopyDesignToFigma(runId: string) {
  designExportMenuOpen.value = false;
  try {
    const svg = await api.fetchDesignFigmaSvgText(runId);
    await navigator.clipboard.writeText(svg);
    showToast('已复制分层矢量画板！打开 Figma 直接按 ⌘V / Ctrl+V 即可粘贴为可编辑图层');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '复制失败，请直接点击下载 .svg 文件拖入 Figma');
  }
}

const openIncidentCount = computed(
  () => (runDetail.value?.incidents ?? []).filter((i) => i.status !== 'resolved').length
);

interface WorkspaceTabItem {
  id: ActiveTab;
  label: string;
  accent?: 'gate';
}

const workspaceTabs = computed<WorkspaceTabItem[]>(() => {
  const tabs: WorkspaceTabItem[] = [];
  if (pendingGate.value && canWrite.value) {
    tabs.push({
      id: 'gate',
      label: `待审批 · ${pendingGate.value.gateKey}`,
      accent: 'gate',
    });
  }
  const qualityScore =
    runDetail.value?.verificationReport?.overallScore ??
    runDetail.value?.qualityScorecard?.overallScore;
  tabs.push(
    { id: 'files', label: `产物与源码 (${runDetail.value?.workspaceFiles.length ?? 0})` },
    { id: 'logs', label: `运行日志 (${mergedLogSections.value.length})` },
    { id: 'quality', label: `质量与验证${qualityScore !== undefined ? ` (${qualityScore})` : ''}` },
    { id: 'ops', label: `线上运维${openIncidentCount.value > 0 ? ` (${openIncidentCount.value})` : ''}` },
    { id: 'repairs', label: `自愈修复 (${runDetail.value?.repairs.length ?? 0})` },
    { id: 'audit', label: `留痕回放 (${runDetail.value?.events.length ?? 0})` },
    { id: 'secrets', label: `密钥隔离 (${runDetail.value?.secretKeys.length ?? 0})` },
    { id: 'profiles', label: `技术栈 (${meta.value?.profiles.length ?? 0})` }
  );
  return tabs;
});

function stageDotClass(status: string): string {
  switch (status) {
    case 'completed':
    case 'approved':
      return 'bg-emerald-500';
    case 'running':
      return 'bg-blue-500 animate-pulse';
    case 'waiting_gate':
    case 'interrupted':
    case 'blocked':
    case 'queued':
      return 'bg-amber-500';
    case 'failed':
    case 'rejected':
    case 'cancelled':
      return 'bg-rose-500';
    default:
      return 'bg-slate-400/70';
  }
}

const markdownBlocks = computed(() =>
  isMarkdownFile.value && fileContent.value ? parseMarkdownBlocks(fileContent.value) : []
);

const filteredEvents = computed(() => {
  const all = runDetail.value?.events ?? [];
  const byStage =
    eventFilterStage.value === 'ALL'
      ? all
      : all.filter((e) => e.stageId === eventFilterStage.value);
  if (replayStep.value > 0 && replayStep.value < byStage.length) {
    return byStage.slice(0, replayStep.value);
  }
  return byStage;
});

function showToast(msg: string) {
  toastMessage.value = msg;
  setTimeout(() => {
    if (toastMessage.value === msg) toastMessage.value = null;
  }, 3600);
}

async function bootApp() {
  unsubscribeSse?.();
  unsubscribeSse = null;
  sseDisconnected.value = false;
  authState.value = await api.getAuthMe();
  if (requiresLogin.value) {
    meta.value = null;
    projects.value = [];
    runDetail.value = null;
    return;
  }

  const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
  meta.value = m;
  projects.value = p.projects;
  if (!selectedProjectId.value && p.projects[0]) {
    selectedProjectId.value = p.projects[0].id;
    selectedRunId.value = p.projects[0].latestRunId;
  }
  await refreshSelectedRun({ reloadLogs: true, reloadFile: true });

  unsubscribeSse = api.subscribeEvents(
    (event) => {
      sseConnected.value = true;
      sseDisconnected.value = false;
      const activeRunId = selectedRunId.value ?? runDetail.value?.run.id ?? null;

      if (event.type === 'log_chunk') {
        const entry = event.data.entry as LiveLogEntry | undefined;
        if (entry && entry.runId === activeRunId) {
          const el = logContainerRef.value;
          const wasNearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 90;
          const last = liveLogs.value[liveLogs.value.length - 1];
          if (
            last &&
            last.stageId === entry.stageId &&
            last.source === entry.source &&
            last.stream === entry.stream &&
            last.text.length + entry.text.length <= 24_000
          ) {
            last.text += entry.text;
          } else {
            liveLogs.value.push({ ...entry });
            if (liveLogs.value.length > 300) {
              liveLogs.value.splice(0, liveLogs.value.length - 300);
            }
          }
          if (wasNearBottom && activeTab.value === 'logs') {
            void nextTick(() => {
              if (logContainerRef.value) {
                logContainerRef.value.scrollTop = logContainerRef.value.scrollHeight;
              }
            });
          }
        }
        return;
      }

      // Events from other projects only need a lightweight sidebar/queue refresh (never reload active file/run!)
      if (selectedProjectId.value && event.projectId !== selectedProjectId.value) {
        clearTimeout(sidebarRefreshTimer);
        sidebarRefreshTimer = setTimeout(() => {
          void refreshSidebarOnly();
        }, 400);
        return;
      }

      // Incremental in-memory merge for high-frequency audit & repair events on the active run
      if (event.type === 'audit_event' && runDetail.value && event.runId === activeRunId) {
        const ev = event.data.event as AuditEventRecord | undefined;
        if (ev && !runDetail.value.events.some((x) => x.id === ev.id)) {
          const wasPinnedToLatest = replayStep.value >= runDetail.value.events.length;
          runDetail.value.events.push(ev);
          if (wasPinnedToLatest) {
            replayStep.value = runDetail.value.events.length;
          }
        }
        return;
      }

      if (event.type === 'repair_recorded' && runDetail.value && event.runId === activeRunId) {
        const rep = event.data.repair as RepairAttemptRecord | undefined;
        if (rep && !runDetail.value.repairs.some((x) => x.id === rep.id)) {
          runDetail.value.repairs.push(rep);
        }
        return;
      }

      const stagePayload =
        event.type === 'stage_updated'
          ? (event.data.stage as Partial<StageRunRecord> | undefined)
          : undefined;
      if (stagePayload?.stageId && runDetail.value && event.runId === activeRunId) {
        const idx = runDetail.value.stages.findIndex((s) => s.stageId === stagePayload.stageId);
        if (idx >= 0 && stagePayload.status === 'running') {
          runDetail.value.stages[idx] = {
            ...runDetail.value.stages[idx]!,
            ...stagePayload,
          } as StageRunRecord;
          runDetail.value.run.currentStage = stagePayload.stageId;
          return;
        }
      }

      const shouldReloadFile =
        (event.type === 'stage_updated' && stagePayload?.status === 'completed') ||
        event.type === 'run_updated';

      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void refreshProjectsAndRun({ reloadFile: shouldReloadFile, silentFile: true });
      }, 160);
    },
    (connected, reconnected) => {
      sseConnected.value = connected;
      sseDisconnected.value = !connected;
      if (reconnected) {
        showToast('实时连接已恢复，已自动同步最新流水线状态');
        void refreshProjectsAndRun({ reloadLogs: true, reloadFile: true, silentFile: true });
      }
    }
  );
  sseConnected.value = true;
  sseDisconnected.value = false;
}

async function handleTeamLogin() {
  loginError.value = null;
  try {
    await api.login(loginUsername.value, loginPassword.value);
    loginUsername.value = '';
    loginPassword.value = '';
    await bootApp();
  } catch (err) {
    loginError.value = err instanceof Error ? err.message : '登录失败';
  }
}

async function refreshSidebarOnly() {
  if (requiresLogin.value) return;
  const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
  meta.value = m;
  projects.value = p.projects;
}

async function refreshProjectsAndRun(options?: {
  reloadLogs?: boolean;
  reloadFile?: boolean;
  silentFile?: boolean;
}) {
  if (requiresLogin.value) return;
  const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
  meta.value = m;
  projects.value = p.projects;
  const proj = p.projects.find((item) => item.id === selectedProjectId.value);
  if (proj && !selectedRunId.value) {
    selectedRunId.value = proj.latestRunId;
  }
  await refreshSelectedRun(options);
}

async function refreshSelectedRun(options?: {
  reloadLogs?: boolean;
  reloadFile?: boolean;
  silentFile?: boolean;
}) {
  const proj = selectedProject.value;
  const targetRunId = selectedRunId.value ?? proj?.latestRunId ?? null;
  if (!targetRunId) {
    runDetail.value = null;
    selectedFilePath.value = null;
    fileContent.value = '';
    loadedRunLogsId = null;
    loadedFileRunKey = null;
    return;
  }

  const needLogs = Boolean(options?.reloadLogs || loadedRunLogsId !== targetRunId);
  const [detail, logsRes] = await Promise.all([
    api.getRunDetail(targetRunId),
    needLogs ? api.getRunLogs(targetRunId).catch(() => ({ logs: [] as LiveLogEntry[] })) : Promise.resolve(null),
  ]);
  const wasPinnedToLatest =
    !runDetail.value ||
    runDetail.value.run.id !== targetRunId ||
    replayStep.value >= runDetail.value.events.length;
  runDetail.value = detail;
  if (logsRes) {
    liveLogs.value = logsRes.logs;
    loadedRunLogsId = targetRunId;
  }
  if (wasPinnedToLatest) {
    replayStep.value = detail.events.length;
  }

  if (detail.workspaceFiles.length > 0) {
    const exists = detail.workspaceFiles.some((f) => f.path === selectedFilePath.value);
    const nextFile = exists ? selectedFilePath.value! : detail.workspaceFiles[0]!.path;
    const nextKey = `${targetRunId}::${nextFile}`;
    if (options?.reloadFile || loadedFileRunKey !== nextKey) {
      await openWorkspaceFile(nextFile, { silent: options?.silentFile });
    }
  } else {
    selectedFilePath.value = null;
    fileContent.value = '';
    loadedFileRunKey = null;
  }
}

async function openWorkspaceFile(relPath: string, options?: { silent?: boolean }) {
  if (!runDetail.value) return;
  const runId = runDetail.value.run.id;
  selectedFilePath.value = relPath;
  if (!options?.silent) {
    fileLoading.value = true;
  }
  try {
    const res = await api.getWorkspaceFile(runId, relPath);
    fileContent.value = res.content;
    loadedFileRunKey = `${runId}::${relPath}`;
  } catch (err) {
    fileContent.value = err instanceof Error ? err.message : '读取失败';
  } finally {
    fileLoading.value = false;
  }
}

async function handleCreateProject(payload: CreateProjectInput & { autoStart: boolean }) {
  submitting.value = true;
  try {
    const { designImport, ...basePayload } = payload;
    const hasDesignAssets = Boolean(
      designImport &&
        ((designImport.images?.length ?? 0) > 0 ||
          designImport.designNotes ||
          designImport.designTokensJson)
    );
    const created = await api.createProject({
      ...basePayload,
      autoStart: hasDesignAssets ? false : basePayload.autoStart,
    });
    let run = created.run;
    if (hasDesignAssets && designImport) {
      await api.updateProjectDesign(created.project.id, designImport);
      if (basePayload.autoStart !== false) {
        const started = await api.startRun(created.project.id);
        run = started.run;
      }
    }
    modalOpen.value = false;
    await refreshSidebarOnly();
    selectedProjectId.value = created.project.id;
    selectedRunId.value = run?.id ?? created.project.latestRunId;
    if (basePayload.autoStart !== false && basePayload.runnerId && basePayload.runnerId !== 'builtin-sandbox') {
      activeTab.value = 'logs';
    }
    showToast(`项目「${created.project.name}」已创建并进入调度队列`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '创建失败');
  } finally {
    submitting.value = false;
  }
}

async function handleStartIteration() {
  if (!selectedProject.value || actionBusy.value) return;
  actionBusy.value = true;
  const changeText = iterationChangeRequest.value.trim();
  try {
    const { run } = await api.startRun(selectedProject.value.id, changeText || undefined);
    iterationChangeRequest.value = '';
    showIterationBox.value = false;
    await refreshSidebarOnly();
    selectedRunId.value = run.id;
    showToast(changeText ? `已启动迭代 v${run.iterationNo}（增量变更）` : `已启动第 v${run.iterationNo} 轮全量运行`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '启动失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleResumeRun() {
  if (!runDetail.value || actionBusy.value) return;
  actionBusy.value = true;
  try {
    await api.resumeRun(runDetail.value.run.id);
    await refreshProjectsAndRun();
    showToast(`已从断点 ${runDetail.value.run.currentStage} 恢复运行`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '续跑失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleSwitchRunnerAndResume(targetRunnerId: string) {
  if (!selectedProject.value || !runDetail.value || actionBusy.value) return;
  actionBusy.value = true;
  try {
    await api.updateProject(selectedProject.value.id, { runnerId: targetRunnerId });
    await api.resumeRun(runDetail.value.run.id);
    if (targetRunnerId !== 'builtin-sandbox') {
      activeTab.value = 'logs';
    }
    await refreshProjectsAndRun();
    const targetName =
      meta.value?.runners.find((r) => r.id === targetRunnerId)?.name ?? targetRunnerId;
    showToast(`已切换至「${targetName}」并从 ${runDetail.value.run.currentStage} 恢复执行`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '切换引擎续跑失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleCancelRun() {
  if (!runDetail.value || actionBusy.value) return;
  actionBusy.value = true;
  try {
    await api.cancelRun(runDetail.value.run.id, '用户在控制台手动中止');
    await refreshProjectsAndRun();
    showToast('已中止当前运行');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '中止失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleResolveGate(gateId: string, action: GateAction, note: string) {
  gateBusy.value = true;
  try {
    await api.resolveGate(gateId, action, note);
    await refreshProjectsAndRun();
    showToast(
      action === 'approve'
        ? '已放行，流水线继续推进'
        : action === 'changes_requested'
          ? '已写入修订批注并回退重跑'
          : '已终止当前运行'
    );
  } catch (err) {
    showToast(err instanceof Error ? err.message : '审批失败');
  } finally {
    gateBusy.value = false;
  }
}

async function handleSaveSecret() {
  if (!selectedProject.value || !newSecretKey.value.trim() || actionBusy.value) return;
  actionBusy.value = true;
  try {
    await api.saveSecret(selectedProject.value.id, newSecretKey.value, newSecretValue.value);
    newSecretKey.value = '';
    newSecretValue.value = '';
    await refreshSelectedRun();
    showToast('已安全写入 gitignored .env.local');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '写入密钥失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleDeleteSecret(key: string) {
  if (!selectedProject.value) return;
  if (!window.confirm(`确认删除隔离密钥「${key}」？删除后下次构建与部署将不再生效。`)) return;
  await api.deleteSecret(selectedProject.value.id, key);
  await refreshSelectedRun();
  showToast(`已删除环境变量 ${key}`);
}

async function handleUpdateDesignComposition(payload: {
  directionId?: string;
  topology?: string;
  aestheticElementIds?: string[];
  motionPresetId?: string;
}) {
  if (!runDetail.value || gateBusy.value) return;
  gateBusy.value = true;
  try {
    const { designSpec } = await api.selectDesignDirection(runDetail.value.run.id, payload);
    runDetail.value = {
      ...runDetail.value,
      designSpec,
      hasDesignPrototype: Boolean(designSpec.prototypeFile),
    };
    showToast(designSpec.summary);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '更新设计组合失败');
  } finally {
    gateBusy.value = false;
  }
}

async function handleDesignStudioSaved(updated: {
  designMode: ProjectRecord['designMode'];
  designSpec: NonNullable<RunDetail['designSpec']>;
  hasDesignPrototype: boolean;
  designRefs: RunDetail['designRefs'];
}) {
  if (runDetail.value) {
    runDetail.value = {
      ...runDetail.value,
      designSpec: updated.designSpec,
      hasDesignPrototype: updated.hasDesignPrototype,
      designRefs: updated.designRefs,
    };
  }
  const currentFile = selectedFilePath.value;
  await refreshProjectsAndRun();
  if (currentFile && currentFile.startsWith('.pipeline/design-')) {
    await openWorkspaceFile(currentFile);
  }
  showToast(updated.designSpec.summary);
}

async function handleSaveProjectSettings(patch: UpdateProjectInput) {
  if (!selectedProject.value) return;
  settingsSaving.value = true;
  try {
    const { designImport, ...settingsPatch } = patch;
    await api.updateProject(selectedProject.value.id, settingsPatch);
    if (designImport) {
      await api.updateProjectDesign(selectedProject.value.id, designImport);
    }
    settingsModalOpen.value = false;
    await refreshProjectsAndRun();
    showToast(designImport ? '项目配置与设计稿基线已更新' : '项目运行策略已更新');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '保存配置失败');
  } finally {
    settingsSaving.value = false;
  }
}

async function handleProbeProduction() {
  if (!selectedProject.value || actionBusy.value) return;
  actionBusy.value = true;
  try {
    const { watchdogStatus } = await api.probeProduction(selectedProject.value.id);
    await refreshProjectsAndRun();
    showToast(
      watchdogStatus.state === 'healthy'
        ? `线上探测健康 (${watchdogStatus.lastStatusCode} · ${watchdogStatus.lastLatencyMs}ms)`
        : `线上探测异常：${watchdogStatus.lastError ?? '请检查服务'}`
    );
  } catch (err) {
    showToast(err instanceof Error ? err.message : '线上探测失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleInstantRollback(payload: {
  targetTag?: string;
  reason?: string;
  incidentId?: string;
}) {
  if (!selectedProject.value || actionBusy.value) return;
  const tagLabel = payload.targetTag || '上一稳定版本';
  if (
    !window.confirm(
      `确认将项目「${selectedProject.value.name}」紧急回滚至 ${tagLabel} 并触发生产重新部署？`
    )
  ) {
    return;
  }
  actionBusy.value = true;
  try {
    const res = await api.rollbackProject(selectedProject.value.id, {
      targetTag: payload.targetTag,
      reason: payload.reason,
      incidentId: payload.incidentId,
    });
    await refreshProjectsAndRun();
    showToast(
      `已秒级止损回滚至稳定版本 ${res.rolledBackTo}${res.redeployed ? '，并已触发线上重新部署' : ''}`
    );
  } catch (err) {
    showToast(err instanceof Error ? err.message : '回滚失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleReportIncident(payload: {
  title: string;
  errorDetail: string;
  severity: IncidentSeverity;
  autoRollback: boolean;
}) {
  if (!selectedProject.value || !payload.title.trim() || actionBusy.value) return;
  actionBusy.value = true;
  try {
    const res = await api.reportIncident(selectedProject.value.id, payload);
    await refreshProjectsAndRun();
    showToast(
      res.rollbackTag
        ? `事故已建单并自动回滚止损至 ${res.rollbackTag}`
        : '线上事故已建单，可一键发起 AI 热修'
    );
  } catch (err) {
    showToast(err instanceof Error ? err.message : '上报事故失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleStartHotfix(incidentId: string) {
  if (actionBusy.value) return;
  actionBusy.value = true;
  try {
    const res = await api.startHotfix(incidentId);
    selectedRunId.value = res.run.id;
    await refreshProjectsAndRun();
    showToast(`已发起 AI 热修流水线 v${res.run.iterationNo}（含回归测试锁）`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '发起热修失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleResolveIncident(incidentId: string) {
  if (actionBusy.value) return;
  actionBusy.value = true;
  try {
    await api.resolveIncident(incidentId, '值班人员确认线上恢复');
    await refreshProjectsAndRun();
    showToast('事故已标记为闭环解决');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '关闭事故失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleStartPreview() {
  if (!runDetail.value || previewBusy.value) return;
  previewBusy.value = true;
  try {
    const { preview } = await api.startPreview(runDetail.value.run.id);
    await refreshSelectedRun();
    showToast(`临时实时预览已就绪：${preview.previewUrl}`);
    window.open(preview.previewUrl, '_blank', 'noopener,noreferrer');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '启动预览失败');
  } finally {
    previewBusy.value = false;
  }
}

async function handleStopPreview() {
  if (!runDetail.value || previewBusy.value) return;
  previewBusy.value = true;
  try {
    await api.stopPreview(runDetail.value.run.id);
    await refreshSelectedRun();
    showToast('已回收临时预览进程');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '关闭预览失败');
  } finally {
    previewBusy.value = false;
  }
}

async function handleAddFlag(payload: { key: string; description: string }) {
  if (!selectedProject.value || !payload.key.trim()) return;
  actionBusy.value = true;
  try {
    await api.upsertFlag(selectedProject.value.id, {
      key: payload.key.trim(),
      enabled: true,
      rolloutPercent: 100,
      description: payload.description.trim(),
    });
    await refreshSelectedRun();
    showToast('特性开关已保存（自动注入构建与发布环境）');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '保存特性开关失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleToggleFlag(payload: {
  key: string;
  enabled: boolean;
  description: string;
}) {
  if (!selectedProject.value) return;
  actionBusy.value = true;
  try {
    await api.upsertFlag(selectedProject.value.id, {
      key: payload.key,
      enabled: payload.enabled,
      rolloutPercent: payload.enabled ? 100 : 0,
      description: payload.description,
    });
    await refreshSelectedRun();
    showToast(`特性开关 ${payload.key} 已${payload.enabled ? '开启' : '秒级熔断关闭'}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '切换开关失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleDeleteFlag(key: string) {
  if (!selectedProject.value) return;
  try {
    await api.deleteFlag(selectedProject.value.id, key);
    await refreshSelectedRun();
    showToast(`已移除特性开关 ${key}`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除开关失败');
  }
}

async function handleAddLesson(payload: { title: string; rule: string }) {
  if (!selectedProject.value || !payload.title.trim() || !payload.rule.trim()) return;
  actionBusy.value = true;
  try {
    await api.addLesson(selectedProject.value.id, {
      category: 'manual',
      title: payload.title.trim(),
      rule: payload.rule.trim(),
    });
    await refreshSelectedRun();
    showToast('已写入项目踩坑免疫记忆库，后续所有迭代自动注入 AI 提示词');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '写入经验失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleDeleteLesson(lessonId: string) {
  if (!selectedProject.value) return;
  try {
    await api.deleteLesson(selectedProject.value.id, lessonId);
    await refreshSelectedRun();
    showToast('已移除该条免疫记忆');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '移除记忆失败');
  }
}

async function handleDeleteProject(project: ProjectRecord) {
  if (
    !window.confirm(
      `确认永久删除项目「${project.name}」及其运行记录与本地工作区文件？该操作不可恢复。`
    )
  ) {
    return;
  }
  try {
    await api.deleteProject(project.id);
    if (selectedProjectId.value === project.id) {
      selectedProjectId.value = null;
      selectedRunId.value = null;
    }
    await refreshProjectsAndRun();
    if (!selectedProjectId.value && projects.value[0]) {
      selectedProjectId.value = projects.value[0].id;
      selectedRunId.value = projects.value[0].latestRunId;
      await refreshSelectedRun();
    }
    showToast(`已移除项目记录「${project.name}」`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除失败');
  }
}

function selectProject(proj: ProjectRecord) {
  selectedProjectId.value = proj.id;
  selectedRunId.value = proj.latestRunId;
  showIterationBox.value = false;
  requirementExpanded.value = false;
  designExportMenuOpen.value = false;
}

function getStageRecord(stageId: StageId) {
  return runDetail.value?.stages.find((s) => s.stageId === stageId);
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'completed':
    case 'approved':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/30';
    case 'running':
      return 'bg-blue-500/15 text-blue-700 dark:text-blue-300 ring-1 ring-blue-500/30';
    case 'waiting_gate':
    case 'interrupted':
    case 'blocked':
    case 'queued':
    case 'pending':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-1 ring-amber-500/30';
    case 'failed':
    case 'rejected':
    case 'cancelled':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 ring-1 ring-rose-500/30';
    default:
      return 'bg-slate-500/15 text-[var(--text-muted)]';
  }
}

function statusLabel(status: string): string {
  const map: Record<string, string> = {
    idle: '待启动',
    queued: '队列等待',
    pending: '待执行',
    running: '执行中',
    waiting_gate: '等待人工卡点',
    interrupted: '可断点续跑',
    blocked: '已中断',
    completed: '已完成',
    failed: '失败',
    cancelled: '已终止',
    approved: '已通过',
    changes_requested: '打回修订',
    rejected: '已拒绝',
  };
  return map[status] ?? status;
}

function verdictLabel(verdict: string): string {
  const map: Record<string, string> = {
    continue: '正常推进',
    stop_no_op: '空补丁熔断',
    stop_duplicate_error: '同错重复熔断',
    stop_oscillation: '状态振荡熔断',
    stop_blast_radius: '爆炸半径熔断',
    stop_stagnation: '横向打地鼠停滞熔断',
    revert_regression: '回归倒退已回滚',
    revert_band_aid: '治标补丁已拦截回滚',
  };
  return map[verdict] ?? verdict;
}

const liveClockMs = ref(Date.now());
let liveClockTimer: ReturnType<typeof setInterval> | undefined;

function syncLiveClockTicker() {
  const active =
    runDetail.value?.run.status === 'running' || runDetail.value?.run.status === 'queued';
  if (active && !liveClockTimer) {
    liveClockMs.value = Date.now();
    liveClockTimer = setInterval(() => {
      liveClockMs.value = Date.now();
    }, 1000);
  } else if (!active && liveClockTimer) {
    clearInterval(liveClockTimer);
    liveClockTimer = undefined;
  }
}

watch(
  () => runDetail.value?.run.status,
  () => syncLiveClockTicker(),
  { immediate: true }
);

function formatSectionElapsed(iso: string | null | undefined): string {
  if (!iso) return '1s';
  const sec = Math.max(1, Math.floor((liveClockMs.value - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

function activeSectionStatusHint(sec: MergedLogSection): string {
  const lines = sec.text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    const writeMatch = line.match(/^📄\s*正在(?:编写|生成)文件：(.+)$/);
    if (writeMatch?.[1]) {
      return `正在流式编写 ${writeMatch[1]}，生成完毕后将自动落盘校验...`;
    }
    const patchMatch = line.match(/^✎\s*正在生成增量补丁：(.+)$/);
    if (patchMatch?.[1]) {
      return `正在生成 ${patchMatch[1]} 的增量修复补丁...`;
    }
    if (line.startsWith('💭 思考：')) {
      return '模型正在推演实现细节，即将输出目标代码文件...';
    }
    if (line.startsWith('$')) {
      return '沙箱正在执行自动化命令校验...';
    }
  }
  return sec.source.includes(':')
    ? '已载入工作区源码与验收契约，正在推演方案...'
    : '正在执行当前阶段任务...';
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
}

watch(
  () => pendingGate.value?.id ?? null,
  (nextGateId, prevGateId) => {
    if (nextGateId && canWrite.value && nextGateId !== prevGateId) {
      activeTab.value = 'gate';
    } else if (!nextGateId && activeTab.value === 'gate') {
      activeTab.value = canCancel.value ? 'logs' : 'files';
    }
  },
  { immediate: true }
);

watch([selectedProjectId, selectedRunId], () => {
  if (!requiresLogin.value) void refreshSelectedRun();
});

function handleWindowOnline() {
  browserOnline.value = true;
  showToast('网络已恢复，正在同步最新运行状态...');
  void bootApp();
}

function handleWindowOffline() {
  browserOnline.value = false;
  sseConnected.value = false;
}

onMounted(() => {
  window.addEventListener('online', handleWindowOnline);
  window.addEventListener('offline', handleWindowOffline);
  window.addEventListener('click', handleDesignMenuOutsideClick);
  window.addEventListener('keydown', handleDesignMenuKeydown);
  syncLiveClockTicker();
  void bootApp();
});

onBeforeUnmount(() => {
  window.removeEventListener('online', handleWindowOnline);
  window.removeEventListener('offline', handleWindowOffline);
  window.removeEventListener('click', handleDesignMenuOutsideClick);
  window.removeEventListener('keydown', handleDesignMenuKeydown);
  unsubscribeSse?.();
  clearTimeout(refreshTimer);
  clearTimeout(sidebarRefreshTimer);
  if (liveClockTimer) {
    clearInterval(liveClockTimer);
    liveClockTimer = undefined;
  }
});
</script>

<template>
  <!-- Full-Screen Team Login Gate (when Team RBAC is enabled & user is logged out) -->
  <div v-if="requiresLogin" class="min-h-dvh grid place-items-center p-6">
    <section class="surface-card rounded-3xl p-8 max-w-md w-full space-y-5">
      <div class="space-y-1">
        <div class="h-10 w-10 rounded-xl bg-blue-600 text-white font-bold grid place-items-center text-sm mb-3">
          FF
        </div>
        <h1 class="text-xl font-bold tracking-tight">登录 ForgeFlow 团队云端平台</h1>
        <p class="text-xs text-[var(--text-muted)]">
          已启用团队多用户 RBAC 鉴权。请使用管理员分配的账号登录。
        </p>
      </div>

      <div v-if="loginError" class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-600 dark:text-rose-300">
        {{ loginError }}
      </div>

      <form class="space-y-3" @submit.prevent="handleTeamLogin">
        <input
          v-model="loginUsername"
          required
          autocomplete="username"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          placeholder="用户名"
          class="ff-input text-sm"
        />
        <input
          v-model="loginPassword"
          type="password"
          required
          autocomplete="current-password"
          placeholder="密码"
          class="ff-input text-sm"
        />
        <button
          type="submit"
          class="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold active:scale-[0.96] transition-[transform,background-color]"
        >
          登录团队空间
        </button>
      </form>

      <div v-if="!authState?.hasUsers" class="pt-2 border-t border-slate-500/15">
        <button
          type="button"
          class="text-xs text-blue-600 dark:text-blue-400 underline"
          @click="teamModalOpen = true"
        >
          首次部署？点击初始化首位团队管理员
        </button>
      </div>
    </section>

    <DesignStudioModal
      :open="designStudioOpen"
      :project="selectedProject"
      :can-write="canWrite"
      :has-built-run="isAppCodeBuiltForPreview"
      :initial-tab="designStudioTab"
      @close="designStudioOpen = false"
      @saved="handleDesignStudioSaved"
    />

    <TeamAuthModal
      :open="teamModalOpen"
      :team-auth-active="Boolean(authState?.teamAuthActive)"
      :has-users="Boolean(authState?.hasUsers)"
      :requires-bootstrap-token="Boolean(authState?.requiresBootstrapToken)"
      :current-user="authState?.user ?? null"
      @close="teamModalOpen = false"
      @auth-changed="bootApp"
    />
  </div>

  <!-- Main Authenticated Dashboard: Zero-Outer-Scroll Desktop Cockpit -->
  <div v-else class="min-h-dvh lg:h-dvh lg:overflow-hidden flex flex-col lg:flex-row">
    <!-- Left Sidebar -->
    <aside
      class="w-full lg:w-[248px] 2xl:w-[272px] shrink-0 surface-card lg:h-full lg:overflow-hidden flex flex-col border-b lg:border-b-0 lg:border-r border-slate-500/15"
    >
      <!-- Sidebar Top: Brand + New Project CTA -->
      <div class="shrink-0 p-3 pb-2.5 space-y-2.5 border-b border-slate-500/10">
        <div class="flex items-center justify-between gap-2 px-0.5">
          <div class="flex items-center gap-2 min-w-0">
            <div class="h-8 w-8 rounded-xl bg-blue-600 text-white font-bold grid place-items-center text-xs shadow-sm shrink-0">
              FF
            </div>
            <div class="min-w-0">
              <div class="text-sm font-semibold tracking-tight leading-tight truncate">ForgeFlow</div>
              <div class="text-[10px] text-[var(--text-muted)] truncate">全自动研发控制台</div>
            </div>
          </div>
          <span
            class="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full surface-subtle shrink-0 font-medium"
            :title="sseConnected ? '实时事件流已连接' : '实时事件流未连接'"
          >
            <span class="h-1.5 w-1.5 rounded-full" :class="sseConnected ? 'bg-emerald-500' : 'bg-slate-400'"></span>
            SSE
          </span>
        </div>

        <button
          v-if="canWrite"
          type="button"
          class="w-full h-9 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold active:scale-[0.97] transition-[transform,background-color] duration-150 shadow-sm"
          @click="modalOpen = true"
        >
          + 提交新需求
        </button>
      </div>

      <!-- Sidebar Middle: Independently Scrollable Project List -->
      <div class="flex-1 min-h-0 flex flex-col px-3 py-2.5 gap-1.5 overflow-hidden">
        <div class="shrink-0 flex items-center justify-between px-0.5">
          <span class="text-[11px] font-semibold text-[var(--text-muted)]">项目列表</span>
          <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ projects.length }}</span>
        </div>

        <div
          v-if="projects.length === 0"
          class="rounded-xl surface-subtle p-3.5 text-center text-xs text-[var(--text-muted)]"
        >
          还没有项目。点击上方按钮提交一个网站、移动 App 或后端服务需求即可开始。
        </div>

        <ul v-else class="flex-1 min-h-0 max-h-[34dvh] lg:max-h-none overflow-y-auto scroller space-y-1.5 pr-0.5">
          <li v-for="proj in projects" :key="proj.id">
            <div
              class="group rounded-xl px-2.5 py-2 cursor-pointer transition-[background-color,box-shadow] duration-150"
              :class="
                proj.id === selectedProjectId
                  ? 'bg-blue-500/12 ring-1 ring-blue-500/40'
                  : 'surface-subtle hover:bg-slate-500/10'
              "
              @click="selectProject(proj)"
            >
              <div class="flex items-center justify-between gap-1.5">
                <div class="font-semibold text-xs truncate min-w-0" :title="proj.name">{{ proj.name }}</div>
                <button
                  v-if="canWrite"
                  type="button"
                  aria-label="删除项目记录"
                  class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 h-5 w-5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-[opacity,color] shrink-0 grid place-items-center"
                  @click.stop="handleDeleteProject(proj)"
                >
                  ✕
                </button>
              </div>
              <div class="mt-1 flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span
                    class="text-[10px] px-1.5 py-px rounded font-medium shrink-0"
                    :class="statusBadgeClass(proj.status)"
                  >
                    {{ statusLabel(proj.status) }}
                  </span>
                  <span class="text-[10px] text-[var(--text-muted)] truncate">
                    {{ proj.resolvedProfileId ?? proj.requestedProfileId }} · {{ proj.sandboxMode }}
                  </span>
                </div>
                <span class="text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
                  {{ formatTime(proj.updatedAt) }}
                </span>
              </div>
            </div>
          </li>
        </ul>
      </div>

      <!-- Sidebar Footer: Compact 2x2 Infra Grid + Settings -->
      <div class="shrink-0 p-2.5 border-t border-slate-500/12 space-y-1.5">
        <div class="surface-subtle rounded-xl p-2 grid grid-cols-2 gap-x-2 gap-y-1.5 text-[10px] tabular-nums">
          <div
            class="flex items-center justify-between gap-1 min-w-0"
            :title="`运行 ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2} · 排队 ${meta?.queue.queuedCount ?? 0}`"
          >
            <span class="text-[var(--text-muted)] shrink-0">队列</span>
            <span class="font-mono font-semibold truncate">
              {{ meta?.queue.activeCount ?? 0 }}/{{ meta?.queue.maxConcurrency ?? 2 }}
              <template v-if="(meta?.queue.queuedCount ?? 0) > 0">+{{ meta?.queue.queuedCount }}</template>
            </span>
          </div>
          <div class="flex items-center justify-between gap-1 min-w-0">
            <span class="text-[var(--text-muted)] shrink-0">沙箱</span>
            <span
              class="px-1 py-px rounded font-medium truncate"
              :class="
                meta?.dockerAvailable
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{ meta?.dockerAvailable ? 'Docker' : '本机' }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-1 min-w-0">
            <span class="text-[var(--text-muted)] shrink-0">浏览器</span>
            <span
              class="px-1 py-px rounded font-medium truncate"
              :title="meta?.browserToolchain?.summary"
              :class="
                meta?.browserToolchain?.available
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{ meta?.browserToolchain?.available ? 'CDP' : '契约' }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-1 min-w-0">
            <span class="text-[var(--text-muted)] shrink-0">移动端</span>
            <span
              class="px-1 py-px rounded font-medium truncate"
              :title="meta?.mobileToolchain?.bootedDeviceSummary"
              :class="
                meta?.mobileToolchain?.iosSimulatorBooted || meta?.mobileToolchain?.androidDeviceConnected
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{
                meta?.mobileToolchain?.iosSimulatorBooted || meta?.mobileToolchain?.androidDeviceConnected
                  ? (meta.mobileToolchain.maestroAvailable ? '真机+M' : '在线')
                  : '契约'
              }}
            </span>
          </div>
        </div>

        <button
          v-if="isAdmin"
          type="button"
          title="配置 DeepSeek / 千问 / 豆包 / 智谱 / Kimi / Ollama 等 AI 引擎"
          class="w-full surface-subtle hover:bg-slate-500/15 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 text-left transition-[background-color]"
          @click="runnerModalOpen = true"
        >
          <span class="text-[11px] font-semibold truncate">AI 大模型 / Ollama</span>
          <span class="text-[11px] text-blue-600 dark:text-blue-400 shrink-0 font-medium">配置</span>
        </button>

        <button
          type="button"
          class="w-full surface-subtle hover:bg-slate-500/15 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 text-left transition-[background-color]"
          @click="teamModalOpen = true"
        >
          <div class="min-w-0 flex items-center gap-1.5">
            <span class="text-[11px] font-semibold truncate">
              {{ meta?.currentUser.displayName ?? '本地管理员' }}
            </span>
            <span class="text-[10px] text-[var(--text-muted)] truncate">
              {{ meta?.teamAuthActive ? meta.currentUser.role : '本地' }}
            </span>
          </div>
          <span class="text-[11px] text-blue-600 dark:text-blue-400 shrink-0 font-medium">管理</span>
        </button>
      </div>
    </aside>

    <!-- Main Workspace: Fixed-Viewport Flex Column -->
    <main class="flex-1 min-w-0 lg:h-full lg:overflow-hidden flex flex-col p-2.5 sm:p-3 gap-2.5">
      <!-- Offline / Weak-Network Reconnection Banner -->
      <div
        v-if="!browserOnline || sseDisconnected"
        role="status"
        aria-live="polite"
        class="shrink-0 rounded-xl px-3 py-1.5 bg-amber-500/15 ring-1 ring-amber-500/35 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200"
      >
        <span class="truncate">
          <strong>{{ !browserOnline ? '当前处于离线断网状态' : '实时事件流连接中断（弱网重连中）' }}：</strong>
          网络恢复后将自动补拉最新阶段、审批卡点与审计日志。
        </span>
        <button
          type="button"
          class="h-7 px-2.5 rounded-lg font-semibold bg-amber-600 text-white hover:bg-amber-500 shrink-0 text-[11px]"
          @click="bootApp"
        >
          立即重连同步
        </button>
      </div>

      <div
        v-if="toastMessage"
        role="status"
        class="fixed bottom-4 right-4 z-40 rounded-xl px-3.5 py-2 text-xs font-medium surface-card ring-1 ring-blue-500/35 shadow-lg"
      >
        {{ toastMessage }}
      </div>

      <div
        v-if="!selectedProject"
        class="flex-1 min-h-0 flex items-center justify-center overflow-y-auto scroller p-2"
      >
        <section class="surface-card rounded-3xl p-8 sm:p-10 max-w-3xl w-full space-y-5">
          <div class="space-y-2">
            <span class="inline-flex items-center rounded-full px-3 py-1 text-xs font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300">
              多用户 RBAC · 云端并发队列 · 6 层防死循环 · Docker 断网沙箱 · Webhook 告警
            </span>
            <h1 class="text-2xl sm:text-3xl font-bold tracking-tight">
              面向团队与云端无人值守的全自动软件工程流水线
            </h1>
            <p class="text-sm text-[var(--text-muted)] leading-relaxed">
              支持 Web 全栈、Expo 移动 App、独立后端 API；自动拦截破坏性 SQL 迁移与硬编码密钥；采用指纹去重 + 状态哈希振荡检测 + 倒退自动回滚从结构上杜绝修复死循环。
            </p>
          </div>

          <button
            v-if="canWrite"
            type="button"
            class="h-10 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold active:scale-[0.96] transition-[transform,background-color] duration-150"
            @click="modalOpen = true"
          >
            立即创建第一个项目并进入调度队列
          </button>
        </section>
      </div>

      <template v-else>
        <!-- Compact Unified Command Header -->
        <header class="shrink-0 surface-card rounded-2xl px-3.5 py-2.5 space-y-2">
          <!-- Row 1: Identity + Primary Actions -->
          <div class="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2">
            <div class="flex flex-wrap xl:flex-nowrap items-center gap-1.5 min-w-0 flex-1">
              <h1
                class="text-base sm:text-lg font-bold tracking-tight truncate max-w-[200px] 2xl:max-w-[320px] shrink-0"
                :title="selectedProject.name"
              >
                {{ selectedProject.name }}
              </h1>
              <span
                class="text-[11px] px-2 py-0.5 rounded-full font-medium shrink-0"
                :class="statusBadgeClass(runDetail?.run.status ?? selectedProject.status)"
              >
                {{ statusLabel(runDetail?.run.status ?? selectedProject.status) }}
              </span>
              <span class="text-[11px] px-2 py-0.5 rounded-full surface-subtle font-mono hidden sm:inline-flex shrink-0">
                {{ selectedProject.resolvedProfileId ?? selectedProject.requestedProfileId }} · {{ selectedProject.sandboxMode }}
              </span>
              <button
                v-if="selectedProjectStackPlan"
                type="button"
                title="点击动态调整前端、UI 组件库、后端与数据库选型"
                class="text-[11px] px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20 active:scale-[0.97] transition-[transform,background-color] duration-150 font-medium truncate min-w-0 max-w-[165px] 2xl:max-w-[240px]"
                @click="settingsModalOpen = true"
              >
                {{ selectedProjectStackPlan.frontend.shortName }} · {{ selectedProjectStackPlan.uiLibrary.shortName }} · {{ selectedProjectStackPlan.backend.shortName }}
              </button>
              <span
                v-if="runDetail?.run.releaseTag"
                class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono shrink-0"
              >
                {{ runDetail.run.releaseTag }}
              </span>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 shrink-0">
              <select
                v-if="(runDetail?.runs.length ?? 0) > 1"
                v-model="selectedRunId"
                aria-label="切换历史迭代运行"
                class="ff-input !h-8 !py-0 !px-2 !text-xs !w-auto tabular-nums"
              >
                <option v-for="r in runDetail?.runs ?? []" :key="r.id" :value="r.id">
                  v{{ r.iterationNo }} · {{ statusLabel(r.status) }}
                </option>
              </select>

              <button
                v-if="canWrite && canResume"
                type="button"
                class="h-8 px-2.5 rounded-lg text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 active:scale-[0.97] transition-[transform,background-color]"
                @click="handleResumeRun"
              >
                断点续跑
              </button>

              <button
                v-if="canWrite && canCancel"
                type="button"
                class="h-8 px-2.5 rounded-lg text-xs font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 active:scale-[0.97] transition-[transform,background-color]"
                @click="handleCancelRun"
              >
                中止运行
              </button>

              <button
                v-if="canWrite"
                type="button"
                class="h-8 px-2.5 rounded-lg text-xs font-semibold surface-subtle hover:bg-slate-500/15 active:scale-[0.97] transition-[transform,background-color]"
                @click="showIterationBox = !showIterationBox"
              >
                + 迭代
              </button>

              <button
                v-if="canWrite"
                type="button"
                title="项目设置"
                class="h-8 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.97] transition-[transform,background-color]"
                @click="settingsModalOpen = true"
              >
                设置
              </button>

              <template v-if="runDetail && canWrite">
                <a
                  v-if="!isAppCodeBuiltForPreview && runDetail.hasDesignPrototype"
                  :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="S4 正式应用仍在构建或待续跑，点击直接预览 S2 生成的完整交互设计原型"
                  class="inline-flex items-center h-8 px-2.5 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 active:scale-[0.97] transition-[transform,background-color]"
                >
                  预览 S2 ↗
                </a>
                <template v-if="runDetail.livePreview?.active">
                  <a
                    v-if="isAppCodeBuiltForPreview"
                    :href="runDetail.livePreview.previewUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex items-center h-8 px-2.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 active:scale-[0.97] transition-[transform,background-color]"
                  >
                    实时预览 ↗
                  </a>
                  <button
                    type="button"
                    :disabled="previewBusy"
                    class="h-8 px-2.5 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20"
                    @click="handleStopPreview"
                  >
                    回收
                  </button>
                </template>
                <button
                  v-else-if="isAppCodeBuiltForPreview"
                  type="button"
                  :disabled="previewBusy"
                  class="h-8 px-2.5 rounded-lg text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-[0.97] transition-[transform,background-color]"
                  @click="handleStartPreview"
                >
                  {{ previewBusy ? '启动中...' : '在线预览' }}
                </button>
                <span
                  v-else-if="!runDetail.hasDesignPrototype"
                  title="S1–S3 阶段正在生成需求、高保真设计原型与锁定测试，S2 完成后可预览设计稿，S4 完成后可启动全栈在线预览"
                  class="inline-flex items-center h-8 px-2.5 rounded-lg text-[11px] font-medium text-[var(--text-muted)] surface-subtle cursor-not-allowed select-none"
                >
                  待预览
                </span>
              </template>

              <div
                v-if="selectedProject && (hasExportableDesign || canWrite)"
                ref="designExportMenuRef"
                class="relative"
              >
                <button
                  type="button"
                  aria-haspopup="menu"
                  :aria-expanded="designExportMenuOpen"
                  class="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-semibold text-indigo-700 dark:text-indigo-200 bg-indigo-500/12 hover:bg-indigo-500/20 ring-1 ring-indigo-500/25 active:scale-[0.97] transition-[transform,background-color]"
                  @click.stop="designExportMenuOpen = !designExportMenuOpen"
                >
                  <span>设计稿</span>
                  <span class="text-[10px] opacity-80" aria-hidden="true">{{ designExportMenuOpen ? '▴' : '▾' }}</span>
                </button>
                <div
                  v-if="designExportMenuOpen"
                  role="menu"
                  aria-label="设计稿导出与再导入菜单"
                  class="absolute right-0 mt-1.5 w-64 rounded-2xl surface-card ring-1 ring-slate-500/20 shadow-xl p-1.5 z-40 space-y-0.5"
                >
                  <button
                    v-if="canWrite"
                    type="button"
                    role="menuitem"
                    class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-semibold text-indigo-700 dark:text-indigo-200 bg-indigo-500/10 hover:bg-indigo-500/20 transition-colors text-left"
                    @click="openDesignStudio('prototype')"
                  >
                    <span>导入 / 调整设计稿…</span>
                    <span class="text-[11px] opacity-80">随时生效</span>
                  </button>
                  <div
                    v-if="canWrite && runDetail && hasExportableDesign"
                    class="my-1 border-t border-slate-500/15"
                  ></div>
                  <template v-if="runDetail && hasExportableDesign">
                    <a
                      v-if="runDetail.hasDesignPrototype"
                      role="menuitem"
                      :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-medium hover:bg-slate-500/12 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>新窗口预览设计稿</span>
                      <span class="text-[11px] text-[var(--text-muted)]">↗</span>
                    </a>
                    <a
                      v-if="runDetail.hasDesignPrototype"
                      role="menuitem"
                      :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '', true)"
                      download
                      title="单文件离线可运行 HTML（含 Token 与 120fps 动效/3D，支持修改后再导入）"
                      class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-medium hover:bg-slate-500/12 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>下载交互原型 (.html)</span>
                      <span class="text-[11px] text-[var(--text-muted)]">离线可改</span>
                    </a>
                    <div
                      v-if="runDetail.hasDesignPrototype && canExportFigmaDesign"
                      class="my-1 border-t border-slate-500/15"
                    ></div>
                    <button
                      v-if="canExportFigmaDesign"
                      type="button"
                      role="menuitem"
                      class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-semibold text-blue-600 dark:text-blue-300 hover:bg-blue-500/12 transition-colors text-left"
                      @click="handleCopyDesignToFigma(runDetail.run.id)"
                    >
                      <span>复制至 Figma</span>
                      <span class="text-[11px] opacity-80">⌘V 粘贴图层</span>
                    </button>
                    <a
                      v-if="canExportFigmaDesign"
                      role="menuitem"
                      :href="api.designFigmaSvgUrl(runDetail.run.id, { rev: runDetail.designSpec?.generatedAt ?? '', download: true })"
                      download
                      class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-medium hover:bg-slate-500/12 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>导出 Figma 分层稿</span>
                      <span class="text-[11px] text-[var(--text-muted)]">.svg</span>
                    </a>
                    <a
                      v-if="canExportFigmaDesign"
                      role="menuitem"
                      :href="api.designFigmaTokensUrl(runDetail.run.id, true)"
                      download
                      class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-medium hover:bg-slate-500/12 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>导出 Figma Variables</span>
                      <span class="text-[11px] text-[var(--text-muted)]">.json</span>
                    </a>
                    <a
                      v-if="selectedProject && runDetail.designSpec?.tokensCssFile"
                      role="menuitem"
                      :href="api.projectDesignArtifactUrl(selectedProject.id, 'tokens-css', { rev: runDetail.designSpec?.generatedAt ?? '', download: true })"
                      download
                      class="flex items-center justify-between w-full px-3 py-2 rounded-xl text-xs font-medium hover:bg-slate-500/12 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>导出 CSS Tokens</span>
                      <span class="text-[11px] text-[var(--text-muted)]">.css</span>
                    </a>
                  </template>
                </div>
              </div>

              <a
                v-if="runDetail"
                :href="api.getDownloadUrl(runDetail.run.id)"
                title="下载完整源码包"
                class="inline-flex items-center h-8 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.97] transition-[transform,background-color]"
              >
                源码包
              </a>

              <a
                v-if="runDetail"
                :href="api.getExportUrl(runDetail.run.id)"
                title="导出全程审计报告"
                class="inline-flex items-center h-8 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.97] transition-[transform,background-color]"
              >
                审计报告
              </a>
            </div>
          </div>

          <!-- Row 2: Requirement Line + Inline Telemetry Metrics -->
          <div class="flex flex-wrap xl:flex-nowrap items-center justify-between gap-x-3 gap-y-1.5 text-xs">
            <div class="flex items-center gap-1.5 min-w-0 flex-1">
              <p
                class="m-0 text-[var(--text-muted)] min-w-0"
                :class="requirementExpanded ? 'whitespace-normal leading-relaxed' : 'truncate'"
                :title="selectedProject.requirement"
              >
                {{ selectedProject.requirement }}
              </p>
              <button
                v-if="selectedProject.requirement.length > 48"
                type="button"
                class="shrink-0 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                @click="requirementExpanded = !requirementExpanded"
              >
                {{ requirementExpanded ? '收起' : '展开' }}
              </button>
              <span
                v-if="runDetail?.run.changeRequest"
                class="shrink-0 max-w-[220px] truncate text-[11px] px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-700 dark:text-blue-300"
                :title="`v${runDetail.run.iterationNo} 迭代变更：${runDetail.run.changeRequest}`"
              >
                v{{ runDetail.run.iterationNo }} 变更：{{ runDetail.run.changeRequest }}
              </span>
            </div>

            <div
              v-if="runDetail"
              class="flex flex-wrap items-center gap-1.5 shrink-0 text-[11px] tabular-nums"
            >
              <span class="surface-subtle rounded-lg px-2 py-0.5 inline-flex items-center gap-1">
                <span class="text-[var(--text-muted)]">迭代</span>
                <strong class="font-semibold">v{{ runDetail.run.iterationNo }} · {{ runDetail.run.triggeredBy }}</strong>
              </span>
              <span class="surface-subtle rounded-lg px-2 py-0.5 inline-flex items-center gap-1">
                <span class="text-[var(--text-muted)]">耗时</span>
                <strong class="font-semibold">{{ (runDetail.run.durationMs / 1000).toFixed(2) }}s</strong>
              </span>
              <span class="surface-subtle rounded-lg px-2 py-0.5 inline-flex items-center gap-1">
                <span class="text-[var(--text-muted)]">成本</span>
                <strong class="font-semibold">
                  ${{ runDetail.run.estimatedCostUsd.toFixed(4) }}/${{ runDetail.run.maxBudgetUsd.toFixed(2) }}
                </strong>
              </span>
              <span class="surface-subtle rounded-lg px-2 py-0.5 inline-flex items-center gap-1">
                <span class="text-[var(--text-muted)]">质量</span>
                <strong class="font-semibold">
                  <template v-if="runDetail.qualityScorecard">
                    {{ runDetail.qualityScorecard.overallScore }}/100 · AC {{ runDetail.qualityScorecard.acCoveragePercent }}%
                  </template>
                  <template v-else>
                    {{ runDetail.repairs.length }} 修复 · {{ runDetail.secretKeys.length }} 密钥
                  </template>
                </strong>
              </span>
            </div>
          </div>

          <!-- Incremental Iteration Form -->
          <div
            v-if="showIterationBox && canWrite"
            class="surface-subtle rounded-xl p-3 space-y-2 ring-1 ring-blue-500/30"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <label for="change-req-input" class="text-xs font-semibold">
                提交增量迭代需求（开启 v{{ (runDetail?.run.iterationNo ?? 1) + 1 }}，保留已有代码、迁移与 Tag）
              </label>
              <div class="flex items-center gap-1.5">
                <button type="button" class="h-7 px-2.5 rounded-lg text-xs font-medium surface-card" @click="showIterationBox = false">
                  取消
                </button>
                <button
                  type="button"
                  class="h-7 px-3 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 active:scale-[0.97]"
                  @click="handleStartIteration"
                >
                  启动下一轮迭代
                </button>
              </div>
            </div>
            <textarea
              id="change-req-input"
              v-model="iterationChangeRequest"
              rows="2"
              placeholder="例如：在现有基础上新增 CSV 导出接口，并在数据库补充 priority 字段。"
              class="ff-input !py-1.5 text-xs"
            ></textarea>
          </div>

          <!-- Row 3: Compact Horizontal 6-Stage Pipeline Bar -->
          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
            <div
              v-for="stage in meta?.stages ?? []"
              :key="stage.id"
              class="rounded-xl px-2.5 py-1.5 surface-subtle flex flex-col gap-1 min-w-0"
              :class="
                getStageRecord(stage.id)?.status === 'running'
                  ? 'ring-2 ring-blue-500/60'
                  : getStageRecord(stage.id)?.status === 'completed'
                    ? 'ring-1 ring-emerald-500/30'
                    : ''
              "
            >
              <div class="flex items-center justify-between gap-1.5 min-w-0">
                <div class="flex items-center gap-1 min-w-0">
                  <span class="text-[10px] font-mono font-semibold text-[var(--text-muted)] tabular-nums shrink-0">
                    S{{ stage.order }}
                  </span>
                  <span class="text-[11px] font-semibold truncate" :title="stage.label">
                    {{ stage.label }}
                  </span>
                </div>
                <span
                  class="h-1.5 w-1.5 rounded-full shrink-0"
                  :class="stageDotClass(getStageRecord(stage.id)?.status ?? 'pending')"
                ></span>
              </div>
              <div class="flex items-center justify-between gap-1 text-[10px]">
                <span
                  class="px-1.5 py-px rounded font-medium leading-tight shrink-0"
                  :class="statusBadgeClass(getStageRecord(stage.id)?.status ?? 'pending')"
                >
                  {{ statusLabel(getStageRecord(stage.id)?.status ?? 'pending') }}
                </span>
                <span
                  v-if="getStageRecord(stage.id)?.commitSha"
                  class="font-mono text-[var(--text-muted)] tabular-nums truncate"
                >
                  {{ getStageRecord(stage.id)?.commitSha?.slice(0, 7) }}
                </span>
              </div>
            </div>
          </div>

          <!-- Row 4: Slim Live Streaming Activity Bar while run is running or queued -->
          <div
            v-if="canCancel && runDetail"
            role="status"
            aria-live="polite"
            class="rounded-xl px-2.5 py-1.5 bg-blue-500/10 ring-1 ring-blue-500/30 flex items-center justify-between gap-2 text-xs"
          >
            <div class="flex items-center gap-2 min-w-0 flex-1">
              <span class="relative flex h-2 w-2 shrink-0">
                <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                <span class="relative inline-flex rounded-full h-2 w-2 bg-blue-600"></span>
              </span>
              <span class="font-semibold text-blue-700 dark:text-blue-300 shrink-0 text-[11px]">
                {{ currentRunningStageLabel }}
              </span>
              <span class="font-mono text-[11px] text-[var(--text-muted)] truncate">
                {{ latestLiveActivityLine }}
              </span>
            </div>
            <button
              v-if="activeTab !== 'logs'"
              type="button"
              class="h-6 px-2 rounded-md text-[11px] font-semibold bg-blue-600 text-white hover:bg-blue-500 shrink-0 transition"
              @click="activeTab = 'logs'"
            >
              实时日志 →
            </button>
          </div>
        </header>

        <!-- Compact Pending Gate Reminder Bar (when user switched to inspect another tab) -->
        <div
          v-if="pendingGate && canWrite && activeTab !== 'gate'"
          role="status"
          class="shrink-0 rounded-xl px-3 py-1.5 bg-amber-500/12 ring-1 ring-amber-500/35 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div class="flex items-center gap-2 min-w-0">
            <span class="h-2 w-2 rounded-full bg-amber-500 animate-pulse shrink-0"></span>
            <span class="font-semibold text-amber-800 dark:text-amber-200 shrink-0">
              等待人工审批 · {{ pendingGate.gateKey }}
            </span>
            <span class="text-[var(--text-muted)] truncate">{{ pendingGate.title }}</span>
          </div>
          <button
            type="button"
            class="h-6 px-2.5 rounded-md text-[11px] font-semibold bg-amber-600 text-white hover:bg-amber-500 shrink-0"
            @click="activeTab = 'gate'"
          >
            去审阅放行 →
          </button>
        </div>

        <!-- Compact Error Recovery Strip -->
        <section
          v-if="runDetail?.run.errorMessage"
          class="shrink-0 rounded-xl px-3 py-2 bg-rose-500/10 ring-1 ring-rose-500/35 text-xs text-rose-700 dark:text-rose-300 space-y-1.5"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0">
              <strong>运行提示：</strong> {{ runDetail.run.errorMessage }}
              <span
                v-if="selectedProjectRunnerInfo && !selectedProjectRunnerInfo.available"
                class="ml-1.5 text-[var(--text-primary)]"
              >
                （根因：引擎「{{ selectedProjectRunnerInfo.name }}」未就绪 — {{ selectedProjectRunnerInfo.detail }}）
              </span>
            </div>
            <div
              v-if="canWrite && runDetail.run.status === 'failed'"
              class="flex flex-wrap items-center gap-1.5 shrink-0"
            >
              <button
                v-if="selectedProjectRunnerInfo?.available"
                type="button"
                :disabled="actionBusy"
                class="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 transition"
                @click="handleResumeRun"
              >
                重试续跑 ({{ runDetail.run.currentStage }})
              </button>
              <button
                v-else-if="alternateReadyRealRunner"
                type="button"
                :disabled="actionBusy"
                class="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 transition"
                @click="handleSwitchRunnerAndResume(alternateReadyRealRunner.id)"
              >
                切换「{{ alternateReadyRealRunner.name }}」续跑
              </button>
              <button
                v-if="isAdmin"
                type="button"
                class="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-blue-600 text-white hover:bg-blue-500 transition"
                @click="runnerModalOpen = true"
              >
                配置 AI 模型
              </button>
              <button
                v-if="selectedProject?.runnerId !== 'builtin-sandbox'"
                type="button"
                :disabled="actionBusy"
                class="h-7 px-2.5 rounded-lg text-[11px] font-medium bg-[var(--surface)] text-[var(--text-primary)] ring-1 ring-slate-500/25 hover:bg-slate-500/10 disabled:opacity-50 transition"
                @click="handleSwitchRunnerAndResume('builtin-sandbox')"
              >
                内置离线体验 ($0)
              </button>
            </div>
          </div>
        </section>

        <!-- Full-Height Tabbed Inspector (Zero Outer Scroll; Internal Scroll Per Pane) -->
        <section class="flex-1 min-h-0 surface-card rounded-2xl flex flex-col overflow-hidden">
          <div
            role="tablist"
            aria-label="项目工作台视图切换"
            class="shrink-0 flex items-center gap-1 px-2.5 py-2 border-b border-slate-500/15 overflow-x-auto scroller-x"
          >
            <button
              v-for="tab in workspaceTabs"
              :key="tab.id"
              role="tab"
              :aria-selected="activeTab === tab.id"
              type="button"
              class="whitespace-nowrap shrink-0 h-8 px-3 rounded-lg text-xs font-medium tabular-nums inline-flex items-center gap-1.5 active:scale-[0.97] transition-[transform,background-color,color] duration-150"
              :class="
                activeTab === tab.id
                  ? tab.accent === 'gate'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'bg-blue-600 text-white shadow-xs'
                  : tab.accent === 'gate'
                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200 ring-1 ring-amber-500/35 hover:bg-amber-500/25'
                    : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-slate-500/12'
              "
              @click="activeTab = tab.id"
            >
              <span
                v-if="tab.accent === 'gate'"
                class="h-1.5 w-1.5 rounded-full animate-pulse"
                :class="activeTab === tab.id ? 'bg-white' : 'bg-amber-500'"
              ></span>
              {{ tab.label }}
            </button>
          </div>

          <!-- Tab Content Viewport -->
          <div class="flex-1 min-h-0 overflow-hidden flex flex-col">
            <!-- Tab 0: Pending Human Approval Gate -->
            <div
              v-if="activeTab === 'gate' && pendingGate && canWrite"
              class="flex-1 min-h-0 overflow-y-auto scroller p-3"
            >
              <GateBanner
                :gate="pendingGate"
                :busy="gateBusy"
                :preview-busy="previewBusy"
                :run-id="runDetail?.run.id"
                :design-spec="runDetail?.designSpec"
                :has-design-prototype="runDetail?.hasDesignPrototype"
                :design-refs="runDetail?.designRefs"
                :gate-digest="runDetail?.gateDigest"
                :live-preview="runDetail?.livePreview"
                :available-aesthetic-elements="meta?.designCatalog?.aestheticElements"
                :available-motion-presets="meta?.designCatalog?.motionPresets"
                :available-topologies="meta?.designCatalog?.topologies"
                @resolve="handleResolveGate"
                @start-preview="handleStartPreview"
                @open-design-studio="openDesignStudio($event ?? 'prototype')"
                @update-design="handleUpdateDesignComposition"
              />
            </div>

            <!-- Tab 1: Files -->
            <div
              v-else-if="activeTab === 'files'"
              class="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden"
            >
              <div class="lg:col-span-3 min-h-0 flex flex-col overflow-hidden">
                <ul
                  v-if="runDetail?.workspaceFiles.length"
                  class="flex-1 min-h-0 max-h-56 lg:max-h-none overflow-y-auto scroller space-y-1 pr-1"
                >
                  <li v-for="f in runDetail.workspaceFiles" :key="f.path">
                    <button
                      type="button"
                      class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-mono flex items-center justify-between gap-2 transition-[background-color]"
                      :class="
                        selectedFilePath === f.path
                          ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'surface-subtle hover:bg-slate-500/10'
                      "
                      @click="openWorkspaceFile(f.path)"
                    >
                      <span class="truncate" :title="f.path">{{ f.path }}</span>
                      <span class="text-[10px] text-[var(--text-muted)] shrink-0 tabular-nums">
                        {{ (f.size / 1024).toFixed(1) }}K
                      </span>
                    </button>
                  </li>
                </ul>
                <div v-else class="surface-subtle rounded-xl p-4 text-xs text-[var(--text-muted)]">暂无文件</div>
              </div>

              <div class="lg:col-span-9 min-h-0 flex flex-col gap-2 overflow-hidden">
                <div v-if="selectedFilePath" class="shrink-0 flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <span class="font-mono text-xs text-[var(--text-muted)] truncate">{{ selectedFilePath }}</span>
                  <div v-if="isDesignPrototypeFile && runDetail" class="flex flex-wrap items-center gap-1 text-xs">
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium"
                      :class="previewDesignProto ? 'bg-blue-600 text-white' : 'surface-subtle'"
                      @click="previewDesignProto = true"
                    >
                      交互沙箱预览
                    </button>
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium"
                      :class="!previewDesignProto ? 'bg-blue-600 text-white' : 'surface-subtle'"
                      @click="previewDesignProto = false"
                    >
                      HTML 源码
                    </button>
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15"
                      @click="handleCopyDesignToFigma(runDetail.run.id)"
                    >
                      复制至 Figma (⌘V)
                    </button>
                    <a
                      :href="api.designFigmaSvgUrl(runDetail.run.id, { download: true })"
                      download
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
                    >
                      Figma (.svg)
                    </a>
                    <a
                      :href="api.designFigmaTokensUrl(runDetail.run.id, true)"
                      download
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
                    >
                      Variables (.json)
                    </a>
                    <a
                      :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '', true)"
                      download
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
                    >
                      下载 .html
                    </a>
                    <button
                      v-if="canWrite"
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-semibold bg-indigo-600 text-white hover:bg-indigo-500"
                      @click="openDesignStudio('prototype')"
                    >
                      导入修改稿
                    </button>
                    <a
                      :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
                    >
                      新窗口 ↗
                    </a>
                  </div>
                  <div v-else-if="isDesignFigmaSvgFile && runDetail" class="flex flex-wrap items-center gap-1 text-xs">
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium"
                      :class="previewDesignProto ? 'bg-blue-600 text-white' : 'surface-subtle'"
                      @click="previewDesignProto = true"
                    >
                      Figma 画板预览
                    </button>
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium"
                      :class="!previewDesignProto ? 'bg-blue-600 text-white' : 'surface-subtle'"
                      @click="previewDesignProto = false"
                    >
                      SVG 源码
                    </button>
                    <button
                      v-if="canWrite"
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-semibold bg-indigo-600 text-white hover:bg-indigo-500"
                      @click="openDesignStudio('svg')"
                    >
                      导入修改稿
                    </button>
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-semibold bg-blue-600 text-white hover:bg-blue-500"
                      @click="handleCopyDesignToFigma(runDetail.run.id)"
                    >
                      复制至 Figma (⌘V)
                    </button>
                    <a
                      :href="api.designFigmaSvgUrl(runDetail.run.id, { download: true })"
                      download
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
                    >
                      下载 .svg
                    </a>
                  </div>
                  <div v-else-if="isDesignTokensFile && selectedProject" class="flex flex-wrap items-center gap-1 text-xs">
                    <button
                      v-if="canWrite"
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-semibold bg-indigo-600 text-white hover:bg-indigo-500"
                      @click="openDesignStudio('tokens')"
                    >
                      导入修改稿 / 在线编辑
                    </button>
                    <a
                      :href="
                        api.projectDesignArtifactUrl(
                          selectedProject.id,
                          selectedFilePath === '.pipeline/design-tokens.css' ? 'tokens-css' : 'figma-tokens',
                          { rev: runDetail?.designSpec?.generatedAt ?? '', download: true }
                        )
                      "
                      download
                      class="h-7 px-2.5 rounded-lg font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
                    >
                      下载
                    </a>
                  </div>
                  <div v-else-if="isMarkdownFile" class="flex items-center gap-1 text-xs">
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium"
                      :class="previewMarkdown ? 'bg-blue-600 text-white' : 'surface-subtle'"
                      @click="previewMarkdown = true"
                    >
                      渲染预览
                    </button>
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-lg font-medium"
                      :class="!previewMarkdown ? 'bg-blue-600 text-white' : 'surface-subtle'"
                      @click="previewMarkdown = false"
                    >
                      原文
                    </button>
                  </div>
                </div>
                <div class="flex-1 min-h-[300px] lg:min-h-0 surface-subtle rounded-xl p-3.5 overflow-auto scroller flex flex-col">
                  <div v-if="fileLoading" class="text-xs text-[var(--text-muted)]">加载文件内容中...</div>
                  <div
                    v-else-if="isDesignPrototypeFile && previewDesignProto && runDetail"
                    class="flex-1 min-h-[340px] w-full"
                  >
                    <iframe
                      :src="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
                      title="交互设计原型预览"
                      sandbox="allow-scripts"
                      class="block w-full h-full min-h-[340px] rounded-lg border border-slate-500/20 bg-white"
                    ></iframe>
                  </div>
                  <div
                    v-else-if="isDesignFigmaSvgFile && previewDesignProto && runDetail"
                    class="w-full overflow-x-auto"
                  >
                    <img
                      :src="api.designFigmaSvgUrl(runDetail.run.id, { rev: runDetail.designSpec?.generatedAt ?? '' })"
                      alt="Figma 多画板矢量分层设计稿预览"
                      loading="lazy"
                      decoding="async"
                      class="block min-w-[860px] w-full rounded-xl bg-slate-200 ff-img-outline"
                    />
                  </div>
                  <div
                    v-else-if="fileContent && isMarkdownFile && previewMarkdown"
                    class="space-y-1.5"
                  >
                    <template v-for="(blk, bIdx) in markdownBlocks" :key="bIdx">
                      <h1
                        v-if="blk.kind === 'heading' && blk.level === 1"
                        class="text-base font-bold mt-3 mb-1.5"
                      >
                        <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                          <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-slate-500/15 text-[11px]">{{ sp.value }}</code>
                          <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                          <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                          <template v-else>{{ sp.value }}</template>
                        </template>
                      </h1>
                      <h2
                        v-else-if="blk.kind === 'heading' && blk.level === 2"
                        class="text-sm font-bold mt-3 mb-1 border-b border-slate-500/15 pb-1"
                      >
                        <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                          <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-slate-500/15 text-[11px]">{{ sp.value }}</code>
                          <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                          <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                          <template v-else>{{ sp.value }}</template>
                        </template>
                      </h2>
                      <h3
                        v-else-if="blk.kind === 'heading'"
                        class="text-xs font-semibold mt-2 mb-1"
                      >
                        <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                          <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-slate-500/15 text-[11px]">{{ sp.value }}</code>
                          <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                          <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                          <template v-else>{{ sp.value }}</template>
                        </template>
                      </h3>
                      <blockquote
                        v-else-if="blk.kind === 'quote'"
                        class="border-l-2 border-blue-500/60 pl-3 py-0.5 my-1.5 text-xs text-[var(--text-muted)]"
                      >
                        <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                          <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-slate-500/15 text-[11px]">{{ sp.value }}</code>
                          <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                          <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                          <template v-else>{{ sp.value }}</template>
                        </template>
                      </blockquote>
                      <ul
                        v-else-if="blk.kind === 'list'"
                        class="list-disc pl-5 space-y-1 my-1.5 text-xs leading-relaxed"
                      >
                        <li v-for="(item, iIdx) in blk.items" :key="iIdx">
                          <template v-for="(sp, sIdx) in item" :key="sIdx">
                            <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-slate-500/15 text-[11px]">{{ sp.value }}</code>
                            <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                            <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                            <template v-else>{{ sp.value }}</template>
                          </template>
                        </li>
                      </ul>
                      <pre
                        v-else-if="blk.kind === 'code'"
                        class="rounded-xl p-3 bg-slate-900/90 text-slate-100 text-[11px] overflow-x-auto my-2"
                      ><code>{{ blk.code }}</code></pre>
                      <p v-else class="text-xs leading-relaxed my-1.5">
                        <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                          <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-slate-500/15 text-[11px]">{{ sp.value }}</code>
                          <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                          <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                          <template v-else>{{ sp.value }}</template>
                        </template>
                      </p>
                    </template>
                  </div>
                  <pre v-else-if="fileContent" class="text-xs leading-relaxed whitespace-pre-wrap break-words m-0">{{ fileContent }}</pre>
                  <div v-else class="text-xs text-[var(--text-muted)]">选择左侧文件查看内容（敏感凭据已自动脱敏）</div>
                </div>
              </div>
            </div>

            <!-- Tab 1.5: Execution & Command Logs (Independently Scrollable Terminal) -->
            <div
              v-else-if="activeTab === 'logs'"
              class="flex-1 min-h-0 flex flex-col gap-2 p-3 overflow-hidden"
            >
              <div class="shrink-0 flex flex-wrap items-center justify-between gap-2">
                <div class="text-xs text-[var(--text-muted)] truncate min-w-0">
                  记录阶段任务动作、文件生成回执、沙箱测试/构建命令输出与报错堆栈（源码全文在「产物与源码」查看）
                </div>
                <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    class="h-7 px-2.5 rounded-lg text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-500/12 hover:bg-blue-500/20 transition"
                    @click="activeTab = 'audit'"
                  >
                    阶段步骤日志 →
                  </button>
                  <a
                    v-if="runDetail?.run.id"
                    :href="api.getLogsDownloadUrl(runDetail.run.id)"
                    class="h-7 px-2.5 rounded-lg text-xs inline-flex items-center font-medium surface-subtle hover:bg-slate-500/15"
                  >
                    下载 .log
                  </a>
                  <button
                    v-if="liveLogs.length > 0"
                    type="button"
                    class="h-7 px-2.5 rounded-lg text-xs surface-subtle hover:bg-slate-500/15"
                    @click="liveLogs = []"
                  >
                    清屏
                  </button>
                </div>
              </div>
              <div
                ref="logContainerRef"
                class="flex-1 min-h-[280px] lg:min-h-0 rounded-xl bg-slate-950 text-slate-100 p-3.5 overflow-y-auto scroller scroller-dark font-mono text-xs space-y-3"
              >
                <div v-if="mergedLogSections.length === 0" class="text-slate-400">
                  暂无实时流输出。启动运行或触发下一轮迭代后，AI 思考/生成过程与沙箱命令输出将按阶段整洁展示在此处。
                </div>
                <section
                  v-for="(sec, sIdx) in mergedLogSections"
                  :key="sec.id"
                  class="rounded-xl bg-slate-900/80 ring-1 ring-slate-800 overflow-hidden"
                >
                  <div class="px-3 py-1.5 bg-slate-900 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div class="flex items-center gap-2">
                      <span class="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 font-semibold">
                        {{ formatLogStageLabel(sec.stageId) }}
                      </span>
                      <span class="text-slate-300 font-medium">
                        {{ formatLogSourceLabel(sec.source) }}
                      </span>
                    </div>
                    <span class="text-slate-500 tabular-nums select-none">
                      {{ formatTime(sec.timestamp) }}
                    </span>
                  </div>
                  <pre
                    v-if="sec.text"
                    class="p-3 m-0 leading-relaxed whitespace-pre-wrap break-words font-mono text-xs"
                    :class="sec.stream === 'stderr' ? 'text-amber-300' : 'text-slate-200'"
                  >{{ sec.text }}</pre>
                  <div
                    v-if="sIdx === mergedLogSections.length - 1 && runDetail?.run.status === 'running'"
                    class="px-3 py-2 bg-blue-950/45 border-t border-blue-500/20 flex items-center justify-between gap-3 text-[11px] text-blue-200"
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="h-2 w-2 rounded-full bg-emerald-400 animate-pulse shrink-0"></span>
                      <span class="truncate">{{ activeSectionStatusHint(sec) }}</span>
                    </div>
                    <span class="tabular-nums text-blue-300 font-semibold shrink-0 select-none">
                      已运行 {{ formatSectionElapsed(sec.timestamp) }}
                    </span>
                  </div>
                </section>
              </div>
            </div>

            <!-- Tab 1.6: Quality Scorecard & AC Traceability -->
            <div v-else-if="activeTab === 'quality'" class="flex-1 min-h-0 overflow-y-auto scroller p-3">
              <QualityVerificationPanel :run-detail="runDetail" />
            </div>

            <!-- Tab 1.7: Day-2 Production Operations, Instant Rollback & Auto-Hotfix -->
            <div v-else-if="activeTab === 'ops'" class="flex-1 min-h-0 overflow-y-auto scroller p-3">
              <OpsPanel
                :selected-project="selectedProject"
                :run-detail="runDetail"
                :can-write="canWrite"
                :action-busy="actionBusy"
                @open-settings="settingsModalOpen = true"
                @probe-production="handleProbeProduction"
                @instant-rollback="handleInstantRollback"
                @add-flag="handleAddFlag"
                @toggle-flag="handleToggleFlag"
                @delete-flag="handleDeleteFlag"
                @add-lesson="handleAddLesson"
                @delete-lesson="handleDeleteLesson"
                @report-incident="handleReportIncident"
                @start-hotfix="handleStartHotfix"
                @resolve-incident="handleResolveIncident"
              />
            </div>

            <!-- Tab 2: Anti-Loop Self-Heal Repairs -->
            <div v-else-if="activeTab === 'repairs'" class="flex-1 min-h-0 overflow-y-auto scroller p-3 space-y-3">
              <div v-if="!runDetail?.repairs.length" class="surface-subtle rounded-2xl p-6 text-center text-sm text-[var(--text-muted)]">
                当前运行尚未触发 Bug 自愈修复循环。
              </div>

              <article
                v-for="r in runDetail?.repairs ?? []"
                :key="r.id"
                class="surface-subtle rounded-2xl p-4 space-y-3"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">
                      {{ r.sliceId }} · 第 {{ r.attemptNo }} 轮
                    </span>
                    <span class="text-xs font-mono px-2 py-0.5 rounded bg-slate-500/15">{{ r.gateLayer }}</span>
                    <span v-if="r.errorFingerprint" class="text-xs font-mono px-2 py-0.5 rounded bg-slate-500/15">
                      fp:{{ r.errorFingerprint }}
                    </span>
                    <span
                      class="text-xs px-2 py-0.5 rounded font-medium"
                      :class="
                        r.loopVerdict === 'continue'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                      "
                    >
                      {{ verdictLabel(r.loopVerdict) }}
                    </span>
                  </div>
                  <span
                    class="text-xs font-semibold px-2.5 py-0.5 rounded-full"
                    :class="
                      r.passed
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    "
                  >
                    {{ r.passed ? '回归通过' : '未通过' }}
                  </span>
                </div>

                <div class="text-sm">
                  <span class="font-semibold">根因诊断：</span>
                  <span class="text-[var(--text-muted)]">{{ r.rootCause }}</span>
                </div>

                <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  <div class="rounded-xl p-3 bg-rose-500/8 ring-1 ring-rose-500/20">
                    <div class="text-[11px] font-semibold mb-1.5 text-rose-600 dark:text-rose-300">触发报错栈</div>
                    <pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller m-0">{{ r.errorSummary }}</pre>
                  </div>
                  <div class="rounded-xl p-3 bg-emerald-500/8 ring-1 ring-emerald-500/20">
                    <div class="text-[11px] font-semibold mb-1.5 text-emerald-700 dark:text-emerald-300">纯净源码补丁 Diff</div>
                    <pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller m-0">{{ r.gitDiff }}</pre>
                  </div>
                </div>
              </article>
            </div>

            <!-- Tab 3: Audit Replay -->
            <div
              v-else-if="activeTab === 'audit'"
              class="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden"
            >
              <div class="lg:col-span-8 min-h-0 flex flex-col gap-2 overflow-hidden">
                <div class="shrink-0 flex flex-wrap items-center justify-between gap-2 surface-subtle rounded-xl px-3 py-2">
                  <div class="flex items-center gap-2">
                    <label for="stage-filter" class="text-xs text-[var(--text-muted)]">阶段筛选</label>
                    <select id="stage-filter" v-model="eventFilterStage" class="ff-input !py-1 !text-xs !w-auto">
                      <option value="ALL">全部阶段</option>
                      <option v-for="s in meta?.stages ?? []" :key="s.id" :value="s.id">
                        S{{ s.order }} {{ s.label }}
                      </option>
                    </select>
                  </div>

                  <div v-if="(runDetail?.events.length ?? 0) > 0" class="flex items-center gap-2 text-xs">
                    <label for="replay-range" class="text-[var(--text-muted)]">时间轴回放</label>
                    <input id="replay-range" v-model.number="replayStep" type="range" min="1" :max="runDetail?.events.length ?? 1" class="w-32" />
                    <span class="font-mono tabular-nums">{{ Math.min(replayStep, runDetail?.events.length ?? 0) }}/{{ runDetail?.events.length ?? 0 }}</span>
                  </div>
                </div>

                <ol class="flex-1 min-h-0 max-h-96 lg:max-h-none overflow-y-auto scroller space-y-1.5 pr-1">
                  <li v-for="ev in filteredEvents" :key="ev.id" class="surface-subtle rounded-xl px-3 py-2 text-xs space-y-0.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="flex items-center gap-2">
                        <span class="font-mono px-1.5 py-0.5 rounded bg-slate-500/15 text-[10px]">{{ ev.stageId ?? 'SYSTEM' }}</span>
                        <span class="font-semibold">{{ ev.actor }}</span>
                        <span class="text-[var(--text-muted)] font-mono text-[10px]">{{ ev.eventType }}</span>
                      </div>
                      <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ formatTime(ev.createdAt) }}</span>
                    </div>
                    <div class="text-xs leading-snug">{{ ev.message }}</div>
                  </li>
                </ol>
              </div>

              <div class="lg:col-span-4 min-h-0 flex flex-col gap-2 overflow-hidden">
                <div class="shrink-0 text-xs font-semibold text-[var(--text-muted)] px-1">
                  Git 提交留痕 ({{ runDetail?.gitCommits.length ?? 0 }})
                </div>
                <ul class="flex-1 min-h-0 max-h-72 lg:max-h-none overflow-y-auto scroller space-y-1.5 pr-1">
                  <li v-for="c in runDetail?.gitCommits ?? []" :key="c.sha" class="surface-subtle rounded-xl px-3 py-2 text-xs space-y-0.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-mono font-semibold text-blue-600 dark:text-blue-400">{{ c.shortSha }}</span>
                      <span class="text-[10px] text-[var(--text-muted)] tabular-nums">{{ formatTime(c.date) }}</span>
                    </div>
                    <div class="leading-snug">{{ c.message }}</div>
                  </li>
                </ul>
              </div>
            </div>

            <!-- Tab 4: Secrets -->
            <div v-else-if="activeTab === 'secrets'" class="flex-1 min-h-0 overflow-y-auto scroller p-3 space-y-3">
              <div v-if="canWrite" class="surface-subtle rounded-2xl p-4 space-y-3">
                <div>
                  <h2 class="text-sm font-semibold">隔离环境变量与密钥 (.env.local)</h2>
                  <p class="text-xs text-[var(--text-muted)] mt-0.5">
                    写入权限 0600 且自动 gitignore；不回显明文，不入库，审计日志自动脱敏。
                  </p>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <input v-model="newSecretKey" type="text" placeholder="KEY（如 DATABASE_URL）" aria-label="环境变量名" class="ff-input text-sm font-mono sm:col-span-4" />
                  <input v-model="newSecretValue" type="password" placeholder="密钥明文值" aria-label="环境变量值" class="ff-input text-sm sm:col-span-6" />
                  <button type="button" class="h-10 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 active:scale-[0.96] sm:col-span-2" @click="handleSaveSecret">
                    安全保存
                  </button>
                </div>
              </div>

              <ul v-if="runDetail?.secretKeys.length" class="space-y-2">
                <li v-for="k in runDetail.secretKeys" :key="k" class="surface-subtle rounded-xl px-4 py-3 flex items-center justify-between gap-2 text-xs">
                  <div class="flex items-center gap-3">
                    <span class="font-mono font-semibold">{{ k }}</span>
                    <span class="font-mono text-[var(--text-muted)]">••••••••••••</span>
                  </div>
                  <button v-if="canWrite" type="button" class="h-8 px-3 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-500/15" @click="handleDeleteSecret(k)">
                    删除
                  </button>
                </li>
              </ul>
              <div v-else class="text-xs text-[var(--text-muted)] px-1">当前项目尚未配置隔离密钥。</div>
            </div>

            <!-- Tab 5: Profiles -->
            <div v-else class="flex-1 min-h-0 overflow-y-auto scroller p-3">
              <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                <article v-for="p in meta?.profiles ?? []" :key="p.id" class="surface-subtle rounded-2xl p-4 space-y-2.5">
                  <div class="flex items-center justify-between gap-2">
                    <h3 class="text-sm font-semibold">{{ p.name }}</h3>
                    <span class="font-mono text-[11px] px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">{{ p.id }}</span>
                  </div>
                  <p class="text-xs text-[var(--text-muted)] leading-relaxed">{{ p.tagline }}</p>
                  <div class="flex flex-wrap gap-1.5">
                    <span v-for="tech in p.stack" :key="tech" class="text-[11px] px-2 py-0.5 rounded-md surface-card">{{ tech }}</span>
                  </div>
                  <ul class="space-y-1 font-mono text-[11px] pt-2 border-t border-slate-500/15">
                    <li v-for="(cmd, key) in p.commands" :key="key" class="flex gap-2">
                      <span class="text-blue-600 dark:text-blue-400 w-20 shrink-0">{{ key }}</span>
                      <span class="truncate text-[var(--text-muted)]" :title="cmd">{{ cmd }}</span>
                    </li>
                  </ul>
                </article>
              </div>
            </div>
          </div>
        </section>
      </template>
    </main>

    <CreateProjectModal
      :open="modalOpen"
      :profiles="meta?.profiles ?? []"
      :runners="meta?.runners ?? []"
      :preferred-runner-id="preferredRunnerId"
      :mobile-test-targets="meta?.mobileTestTargets ?? []"
      :deploy-targets="meta?.deployTargets ?? []"
      :docker-available="Boolean(meta?.dockerAvailable)"
      :submitting="submitting"
      @close="modalOpen = false"
      @open-runner-settings="runnerModalOpen = true"
      @submit="handleCreateProject"
    />

    <RunnerSettingsModal
      :open="runnerModalOpen"
      @close="runnerModalOpen = false"
      @updated="handleRunnersUpdated"
    />

    <ProjectSettingsModal
      :open="settingsModalOpen"
      :project="selectedProject"
      :runners="meta?.runners ?? []"
      :mobile-test-targets="meta?.mobileTestTargets ?? []"
      :deploy-targets="meta?.deployTargets ?? []"
      :docker-available="Boolean(meta?.dockerAvailable)"
      :saving="settingsSaving"
      @close="settingsModalOpen = false"
      @save="handleSaveProjectSettings"
    />

    <DesignStudioModal
      :open="designStudioOpen"
      :project="selectedProject"
      :can-write="canWrite"
      :has-built-run="isAppCodeBuiltForPreview"
      :initial-tab="designStudioTab"
      @close="designStudioOpen = false"
      @saved="handleDesignStudioSaved"
    />

    <TeamAuthModal
      :open="teamModalOpen"
      :team-auth-active="Boolean(authState?.teamAuthActive)"
      :has-users="Boolean(authState?.hasUsers)"
      :requires-bootstrap-token="Boolean(authState?.requiresBootstrapToken)"
      :current-user="meta?.currentUser ?? authState?.user ?? null"
      @close="teamModalOpen = false"
      @auth-changed="bootApp"
    />
  </div>
</template>
