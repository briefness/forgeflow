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
import {
  getTerminalProfileSpec,
  isMobileLikeTerminal,
  type TerminalFormFactor,
} from '../../src/core/profiles/terminal-standards.js';
import type { AuthStatePayload, MetaPayload } from './lib/api.js';
import { api } from './lib/api.js';
import { parseMarkdownBlocks } from './lib/markdown.js';
import CodeExplorerPane from './components/CodeExplorerPane.vue';
import CommandPaletteModal from './components/CommandPaletteModal.vue';
import ConfirmDialog from './components/ConfirmDialog.vue';
import CreateProjectModal from './components/CreateProjectModal.vue';
import DesignStudioModal, { type DesignStudioTab } from './components/DesignStudioModal.vue';
import GateBanner from './components/GateBanner.vue';
import LaunchpadComposer from './components/LaunchpadComposer.vue';
import LiveActivityPane from './components/LiveActivityPane.vue';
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

const activeTerminalFormFactor = computed<TerminalFormFactor>(() => {
  const p = selectedProject.value;
  if (!p) return 'web';
  const profileId = p.resolvedProfileId || p.requestedProfileId || '';
  const targetType: TargetType =
    profileId === 'mobile-expo' ? 'mobile' : profileId === 'api-service' ? 'api' : 'web';
  return resolveFrameworkPlan({
    requirement: p.requirement,
    targetType,
    preferences: p.stackPreferences,
  }).terminalFormFactor;
});
const activeTerminalSpec = computed(() => getTerminalProfileSpec(activeTerminalFormFactor.value));
const isMobileTerminalPreview = computed(() => isMobileLikeTerminal(activeTerminalFormFactor.value));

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
const artifactExportMenuOpen = ref(false);
const artifactExportMenuRef = ref<HTMLElement | null>(null);
const designStudioOpen = ref(false);
const designStudioTab = ref<DesignStudioTab>('prototype');
const commandPaletteOpen = ref(false);
const projectSearchQuery = ref('');
const mobileSidebarOpen = ref(false);
const moreTabsMenuOpen = ref(false);
const moreTabsMenuRef = ref<HTMLElement | null>(null);
const infoDrawerOpen = ref(false);

const confirmDialogState = ref<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  resolve: ((accepted: boolean) => void) | null;
}>({
  open: false,
  title: '',
  message: '',
  confirmLabel: '确认',
  danger: true,
  resolve: null,
});

function requestConfirm(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    confirmDialogState.value = {
      open: true,
      title: opts.title,
      message: opts.message,
      confirmLabel: opts.confirmLabel ?? '确认',
      danger: opts.danger ?? true,
      resolve,
    };
  });
}

function settleConfirmDialog(accepted: boolean) {
  const resolver = confirmDialogState.value.resolve;
  confirmDialogState.value = {
    ...confirmDialogState.value,
    open: false,
    resolve: null,
  };
  resolver?.(accepted);
}

type ThemePreference = 'system' | 'dark' | 'light';
const themePreference = ref<ThemePreference>(
  (typeof localStorage !== 'undefined' &&
    (['system', 'dark', 'light'].includes(localStorage.getItem('ff-theme') ?? '')
      ? (localStorage.getItem('ff-theme') as ThemePreference)
      : 'system')) ||
    'system'
);
const themeLabel = computed(() =>
  themePreference.value === 'dark' ? '暗黑' : themePreference.value === 'light' ? '浅色' : '跟随系统'
);
let colorSchemeMedia: MediaQueryList | null = null;
function resolveEffectiveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}
function applyThemePreference(pref: ThemePreference) {
  themePreference.value = pref;
  try {
    localStorage.setItem('ff-theme', pref);
  } catch {
    // ignore storage quota errors
  }
  document.documentElement.setAttribute('data-theme', resolveEffectiveTheme(pref));
}
function handleSystemThemeChange() {
  if (themePreference.value === 'system') {
    document.documentElement.setAttribute('data-theme', resolveEffectiveTheme('system'));
  }
}
function cycleThemePreference() {
  const order: ThemePreference[] = ['system', 'dark', 'light'];
  const next = order[(order.indexOf(themePreference.value) + 1) % order.length]!;
  applyThemePreference(next);
  showToast(`外观已切换为「${next === 'dark' ? '暗黑' : next === 'light' ? '浅色' : '跟随系统'}」模式`);
}

const filteredSidebarProjects = computed(() => {
  const q = projectSearchQuery.value.trim().toLowerCase();
  if (!q) return projects.value;
  return projects.value.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.requirement.toLowerCase().includes(q) ||
      (p.resolvedProfileId ?? p.requestedProfileId).toLowerCase().includes(q)
  );
});

const pipelineProgressRatio = computed(() => {
  const stages = meta.value?.stages ?? [];
  if (stages.length === 0) return 0;
  let score = 0;
  for (const s of stages) {
    const st = getStageRecord(s.id)?.status;
    if (st === 'completed') score += 1;
    else if (st === 'running' || st === 'waiting_gate') score += 0.5;
  }
  return Math.min(1, score / stages.length);
});

function handleStageCardClick(stageId: StageId) {
  const st = getStageRecord(stageId)?.status;
  if (st === 'waiting_gate' && pendingGate.value && canWrite.value) {
    activeTab.value = 'gate';
    return;
  }
  if (st === 'running') {
    activeTab.value = 'logs';
    return;
  }
  if (stageId === 'S2_ARCH_DB' && runDetail.value?.hasDesignPrototype) {
    activeTab.value = 'files';
    void openWorkspaceFile('.pipeline/design-prototype.html');
    return;
  }
  if (stageId === 'S5_STAGE_VERIFY') {
    activeTab.value = 'quality';
    return;
  }
  if (stageId === 'S6_DEPLOY_VERIFY') {
    activeTab.value = 'ops';
    return;
  }
  activeTab.value = 'files';
}

function openDesignStudio(tab: DesignStudioTab = 'prototype') {
  designExportMenuOpen.value = false;
  artifactExportMenuOpen.value = false;
  designStudioTab.value = tab;
  designStudioOpen.value = true;
}

function handleDesignMenuOutsideClick(event: MouseEvent) {
  const target = event.target as Node | null;
  if (designExportMenuOpen.value && designExportMenuRef.value && target && !designExportMenuRef.value.contains(target)) {
    designExportMenuOpen.value = false;
  }
  if (artifactExportMenuOpen.value && artifactExportMenuRef.value && target && !artifactExportMenuRef.value.contains(target)) {
    artifactExportMenuOpen.value = false;
  }
  if (moreTabsMenuOpen.value && moreTabsMenuRef.value && target && !moreTabsMenuRef.value.contains(target)) {
    moreTabsMenuOpen.value = false;
  }
}

function handleDesignMenuKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    commandPaletteOpen.value = !commandPaletteOpen.value;
    return;
  }
  if (event.key === 'Escape') {
    if (commandPaletteOpen.value) commandPaletteOpen.value = false;
    if (mobileSidebarOpen.value) mobileSidebarOpen.value = false;
    if (designExportMenuOpen.value) designExportMenuOpen.value = false;
    if (artifactExportMenuOpen.value) artifactExportMenuOpen.value = false;
    if (moreTabsMenuOpen.value) moreTabsMenuOpen.value = false;
    if (infoDrawerOpen.value) infoDrawerOpen.value = false;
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
  count?: number | string;
  accent?: 'gate';
}

const primaryWorkspaceTabs = computed<WorkspaceTabItem[]>(() => {
  const tabs: WorkspaceTabItem[] = [];
  if (pendingGate.value && canWrite.value) {
    tabs.push({
      id: 'gate',
      label: '审阅放行',
      accent: 'gate',
    });
  }
  const qualityScore =
    runDetail.value?.verificationReport?.overallScore ??
    runDetail.value?.qualityScorecard?.overallScore;
  tabs.push(
    { id: 'files', label: '预览与源码', count: runDetail.value?.workspaceFiles.length ?? 0 },
    { id: 'quality', label: '质量验收', count: qualityScore !== undefined ? `${qualityScore}` : undefined },
    { id: 'logs', label: '实时日志', count: mergedLogSections.value.length || undefined }
  );
  return tabs;
});

const secondaryWorkspaceTabs = computed<WorkspaceTabItem[]>(() => [
  { id: 'ops', label: '上线运维与回滚', count: openIncidentCount.value > 0 ? openIncidentCount.value : undefined },
  { id: 'repairs', label: '自愈修复轨迹', count: runDetail.value?.repairs.length ?? 0 },
  { id: 'audit', label: '留痕与时间轴回放', count: runDetail.value?.events.length ?? 0 },
  { id: 'secrets', label: '隔离环境变量与密钥', count: runDetail.value?.secretKeys.length ?? 0 },
  { id: 'profiles', label: '技术栈模板规范', count: meta.value?.profiles.length ?? 0 },
]);

const activeSecondaryTab = computed(
  () => secondaryWorkspaceTabs.value.find((t) => t.id === activeTab.value) ?? null
);

function shortStageLabel(order: number, fallback: string): string {
  const map: Record<number, string> = {
    1: '需求',
    2: '设计',
    3: '切片',
    4: '开发',
    5: '验收',
    6: '发布',
  };
  return map[order] ?? fallback;
}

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
  const ok = await requestConfirm({
    title: '删除隔离密钥',
    message: `确认删除环境变量「${key}」？删除后下次构建与部署将不再生效。`,
    confirmLabel: '确认删除',
    danger: true,
  });
  if (!ok) return;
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
  const ok = await requestConfirm({
    title: '确认紧急回滚',
    message: `将项目「${selectedProject.value.name}」立即回滚至 ${tagLabel} 并触发生产重新部署？`,
    confirmLabel: '立即回滚',
    danger: true,
  });
  if (!ok) return;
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
  const ok = await requestConfirm({
    title: '永久删除项目',
    message: `确认删除「${project.name}」及其所有运行记录与本地工作区文件？该操作不可恢复。`,
    confirmLabel: '永久删除',
    danger: true,
  });
  if (!ok) return;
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
  artifactExportMenuOpen.value = false;
  moreTabsMenuOpen.value = false;
  infoDrawerOpen.value = false;
  mobileSidebarOpen.value = false;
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
  applyThemePreference(themePreference.value);
  if (typeof window !== 'undefined' && window.matchMedia) {
    colorSchemeMedia = window.matchMedia('(prefers-color-scheme: dark)');
    colorSchemeMedia.addEventListener?.('change', handleSystemThemeChange);
  }
  window.addEventListener('online', handleWindowOnline);
  window.addEventListener('offline', handleWindowOffline);
  window.addEventListener('click', handleDesignMenuOutsideClick);
  window.addEventListener('keydown', handleDesignMenuKeydown);
  syncLiveClockTicker();
  void bootApp();
});

onBeforeUnmount(() => {
  colorSchemeMedia?.removeEventListener?.('change', handleSystemThemeChange);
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
        <div class="h-10 w-10 rounded-xl ff-btn-primary grid place-items-center mb-3" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z" />
          </svg>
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
          class="w-full h-11 rounded-xl text-sm font-medium ff-btn-primary"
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

  <!-- Main Authenticated Studio: Edge-to-Edge Hairline Cockpit -->
  <div v-else class="h-dvh overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
    <!-- Mobile Slide-Over Backdrop (< lg) -->
    <Transition name="ff-drawer">
      <div
        v-if="mobileSidebarOpen"
        class="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] lg:hidden"
        aria-hidden="true"
        @click="mobileSidebarOpen = false"
      ></div>
    </Transition>

    <!-- Left Navigation Rail (Desktop Fixed | Mobile Slide-Over Drawer) -->
    <aside
      class="fixed inset-y-0 left-0 z-50 lg:static w-[264px] max-w-[82vw] lg:w-[236px] 2xl:w-[252px] shrink-0 h-full bg-[var(--bg-surface)] ff-hairline-r flex flex-col transition-transform duration-200 ease-out"
      :class="mobileSidebarOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full lg:translate-x-0'"
    >
      <!-- Sidebar Top: Monochrome Brand + Actions -->
      <div class="shrink-0 px-3 pt-3 pb-2.5 space-y-2 ff-hairline-b">
        <div class="flex items-center justify-between gap-2 px-0.5">
          <button
            type="button"
            class="flex items-center gap-2 min-w-0 text-left ff-press"
            @click="selectedProjectId = null; mobileSidebarOpen = false"
          >
            <span
              class="h-6 w-6 rounded-md ff-btn-primary grid place-items-center shrink-0"
              aria-hidden="true"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z" />
              </svg>
            </span>
            <span class="text-[13px] font-semibold tracking-tight truncate">ForgeFlow</span>
          </button>

          <div class="flex items-center gap-1 shrink-0">
            <span
              class="h-6 w-6 grid place-items-center"
              :title="sseConnected ? '实时事件流已连接' : '实时事件流连接中'"
            >
              <span class="relative flex h-1.5 w-1.5">
                <span v-if="sseConnected" class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60"></span>
                <span class="relative inline-flex rounded-full h-1.5 w-1.5" :class="sseConnected ? 'bg-emerald-500' : 'bg-zinc-400'"></span>
              </span>
            </span>
            <button
              type="button"
              :title="`外观主题：${themeLabel}（点击切换）`"
              :aria-label="`切换外观主题，当前：${themeLabel}`"
              class="ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center"
              @click="cycleThemePreference"
            >
              <svg v-if="themePreference === 'dark'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
              <svg v-else-if="themePreference === 'light'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" />
              </svg>
              <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8m-4-4v4" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="关闭侧栏"
              class="lg:hidden ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center"
              @click="mobileSidebarOpen = false"
            >
              ✕
            </button>
          </div>
        </div>

        <div class="flex items-center gap-1.5">
          <button
            v-if="canWrite"
            type="button"
            class="flex-1 h-8 rounded-lg text-xs font-medium ff-btn-primary inline-flex items-center justify-center gap-1.5"
            @click="selectedProjectId ? (selectedProjectId = null, mobileSidebarOpen = false) : (modalOpen = true, mobileSidebarOpen = false)"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            <span>新建项目</span>
          </button>
          <button
            type="button"
            title="打开全局命令面板 (⌘K)"
            aria-label="打开全局命令面板"
            class="h-8 px-2 rounded-lg text-[11px] ff-btn-ghost bg-black/[0.03] dark:bg-white/[0.04] inline-flex items-center gap-1 shrink-0"
            @click="commandPaletteOpen = true; mobileSidebarOpen = false"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <span class="ff-kbd">⌘K</span>
          </button>
        </div>
      </div>

      <!-- Sidebar Middle: Flat Clean Project List -->
      <div class="flex-1 min-h-0 flex flex-col px-2 py-2 gap-1.5 overflow-hidden">
        <div class="shrink-0 flex items-center justify-between gap-2 px-1.5">
          <span class="text-[11px] font-medium text-[var(--text-muted)]">项目</span>
          <span class="text-[11px] text-[var(--text-muted)] tabular-nums">
            {{ filteredSidebarProjects.length }}<template v-if="projectSearchQuery.trim()">/{{ projects.length }}</template>
          </span>
        </div>

        <input
          v-if="projects.length >= 4"
          v-model="projectSearchQuery"
          type="search"
          aria-label="筛选项目"
          placeholder="搜索项目…"
          class="ff-input !h-7 !py-0 !px-2 !text-[11px] shrink-0 mx-1"
        />

        <div
          v-if="filteredSidebarProjects.length === 0"
          class="px-2 py-6 text-center text-[11px] text-[var(--text-muted)] leading-relaxed"
        >
          {{ projects.length === 0 ? '暂无项目，在右侧输入想法即可开始' : '无匹配项目' }}
        </div>

        <ul v-else class="flex-1 min-h-0 overflow-y-auto scroller space-y-0.5 pr-0.5">
          <li v-for="proj in filteredSidebarProjects" :key="proj.id">
            <div
              class="group relative rounded-lg px-2 py-2 cursor-pointer transition-[background-color] duration-150"
              :class="
                proj.id === selectedProjectId
                  ? 'bg-black/[0.06] dark:bg-white/[0.08]'
                  : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]'
              "
              @click="selectProject(proj)"
            >
              <div class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-2 min-w-0">
                  <span
                    class="h-1.5 w-1.5 rounded-full shrink-0"
                    :class="stageDotClass(proj.status)"
                  ></span>
                  <span
                    class="text-xs truncate min-w-0"
                    :class="proj.id === selectedProjectId ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]/90'"
                    :title="proj.name"
                  >
                    {{ proj.name }}
                  </span>
                </div>
                <button
                  v-if="canWrite"
                  type="button"
                  aria-label="删除项目"
                  class="ff-hit-40 ff-press opacity-0 group-hover:opacity-100 focus-visible:opacity-100 h-5 w-5 rounded text-[10px] text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-[opacity,color] shrink-0 grid place-items-center"
                  @click.stop="handleDeleteProject(proj)"
                >
                  ✕
                </button>
              </div>
              <div class="mt-0.5 pl-3.5 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span class="truncate">{{ statusLabel(proj.status) }}</span>
                <span class="tabular-nums shrink-0 opacity-80">{{ formatTime(proj.updatedAt) }}</span>
              </div>
            </div>
          </li>
        </ul>
      </div>

      <!-- Sidebar Footer: Quiet Hairline Infra Strip + Flat Settings Links -->
      <div class="shrink-0 px-2.5 py-2 ff-hairline-t space-y-1">
        <div
          class="px-1.5 py-1 flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums"
          :title="`队列 ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2} · 沙箱 ${meta?.dockerAvailable ? 'Docker' : '本机'} · 浏览器 ${meta?.browserToolchain?.available ? 'CDP' : '契约'}`"
        >
          <span class="inline-flex items-center gap-1.5">
            <span class="h-1.5 w-1.5 rounded-full" :class="meta?.browserToolchain?.available ? 'bg-emerald-500' : 'bg-zinc-400'"></span>
            <span>{{ meta?.browserToolchain?.available ? 'CDP 就绪' : '契约模式' }}</span>
          </span>
          <span>队列 {{ meta?.queue.activeCount ?? 0 }}/{{ meta?.queue.maxConcurrency ?? 2 }} · {{ meta?.dockerAvailable ? 'Docker' : '本机' }}</span>
        </div>

        <button
          v-if="isAdmin"
          type="button"
          class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium"
          @click="runnerModalOpen = true; mobileSidebarOpen = false"
        >
          <span class="truncate">AI 模型引擎</span>
          <span class="text-[10px] opacity-65">配置</span>
        </button>

        <button
          type="button"
          class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium"
          @click="teamModalOpen = true; mobileSidebarOpen = false"
        >
          <span class="truncate">{{ meta?.currentUser.displayName ?? '本地管理员' }}</span>
          <span class="text-[10px] opacity-65">{{ meta?.teamAuthActive ? meta.currentUser.role : '权限' }}</span>
        </button>
      </div>
    </aside>

    <!-- Main Workspace Column: Edge-to-Edge Canvas -->
    <main class="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
      <!-- Offline / Weak-Network Banner -->
      <div
        v-if="!browserOnline || sseDisconnected"
        role="status"
        aria-live="polite"
        class="shrink-0 px-3 sm:px-4 py-1.5 bg-amber-500/12 ff-hairline-b flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200"
      >
        <span class="truncate">
          <strong>{{ !browserOnline ? '离线状态' : '实时流重连中' }}：</strong>网络恢复后自动同步最新进度。
        </span>
        <button
          type="button"
          class="h-6 px-2.5 rounded-md font-medium bg-amber-600 text-white hover:bg-amber-500 shrink-0 text-[11px] ff-press"
          @click="bootApp"
        >
          重连
        </button>
      </div>

      <!-- Animated Sonner-style Toast -->
      <Transition name="ff-toast">
        <div
          v-if="toastMessage"
          role="status"
          class="fixed bottom-4 right-4 z-50 rounded-xl px-3.5 py-2.5 text-xs font-medium surface-card shadow-xl flex items-center gap-2 cursor-pointer ff-press"
          @click="toastMessage = null"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-[var(--text-primary)] shrink-0" aria-hidden="true"></span>
          <span>{{ toastMessage }}</span>
        </div>
      </Transition>

      <!-- Empty / New Project State: Zero-Friction Centered AI Prompt Launchpad -->
      <template v-if="!selectedProject">
        <!-- Mobile Top Bar on Empty State -->
        <header class="lg:hidden shrink-0 h-12 px-3 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between">
          <button
            type="button"
            aria-label="打开项目侧栏"
            class="ff-hit-40 ff-btn-ghost h-8 w-8 rounded-lg grid place-items-center"
            @click="mobileSidebarOpen = true"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <span class="text-xs font-semibold">ForgeFlow</span>
          <button
            type="button"
            aria-label="打开命令面板"
            class="ff-hit-40 ff-btn-ghost h-8 px-2 rounded-lg text-[11px]"
            @click="commandPaletteOpen = true"
          >
            ⌘K
          </button>
        </header>

        <LaunchpadComposer
          :can-write="canWrite"
          :is-admin="isAdmin"
          :submitting="submitting"
          :runners="meta?.runners ?? []"
          :preferred-runner-id="preferredRunnerId"
          :docker-available="Boolean(meta?.dockerAvailable)"
          @submit="handleCreateProject"
          @open-advanced-modal="modalOpen = true"
          @open-runner-settings="runnerModalOpen = true"
        />
      </template>

      <!-- Active Project Studio -->
      <template v-else>
        <!-- Slim Single-Row Top Command Bar (48px) -->
        <header class="shrink-0 h-12 px-2.5 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2">
          <!-- Left: Drawer Toggle (Mobile) + Identity + Info Trigger -->
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              aria-label="打开项目侧栏"
              class="lg:hidden ff-hit-40 ff-btn-ghost h-8 w-8 rounded-lg grid place-items-center shrink-0"
              @click="mobileSidebarOpen = true"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>

            <h1
              class="text-sm font-semibold tracking-tight whitespace-nowrap truncate min-w-0 flex-1 sm:flex-none sm:max-w-[260px]"
              :title="selectedProject.name"
            >
              {{ selectedProject.name }}
            </h1>

            <span class="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] shrink-0">
              <span class="h-1.5 w-1.5 rounded-full" :class="stageDotClass(runDetail?.run.status ?? selectedProject.status)"></span>
              <span>{{ statusLabel(runDetail?.run.status ?? selectedProject.status) }}</span>
            </span>

            <span class="hidden md:inline-flex text-[11px] px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] font-mono shrink-0">
              {{ activeTerminalSpec.shortBadge }}
            </span>

            <button
              type="button"
              :aria-expanded="infoDrawerOpen"
              title="展开需求原文、技术栈选型与运行遥测"
              class="h-6 px-1.5 rounded-md text-[11px] ff-btn-ghost inline-flex items-center gap-1 shrink-0 tabular-nums"
              :class="infoDrawerOpen ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[var(--text-primary)]' : ''"
              @click="infoDrawerOpen = !infoDrawerOpen"
            >
              <span>v{{ runDetail?.run.iterationNo ?? 1 }}</span>
              <span class="text-[9px] opacity-70">{{ infoDrawerOpen ? '▴' : '▾' }}</span>
            </button>
          </div>

          <!-- Right: Quiet Secondary Actions + 1 Monochrome Primary CTA -->
          <div class="flex items-center gap-1 shrink-0">
            <button
              v-if="canWrite"
              type="button"
              class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost"
              @click="showIterationBox = !showIterationBox"
            >
              + 迭代
            </button>

            <!-- Design Popover -->
            <div
              v-if="selectedProject && (hasExportableDesign || canWrite)"
              ref="designExportMenuRef"
              class="relative hidden sm:block"
            >
              <button
                type="button"
                aria-haspopup="menu"
                :aria-expanded="designExportMenuOpen"
                class="h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost inline-flex items-center gap-1"
                @click.stop="designExportMenuOpen = !designExportMenuOpen; artifactExportMenuOpen = false; moreTabsMenuOpen = false"
              >
                <span>设计稿</span>
                <span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
              </button>
              <Transition name="ff-menu">
                <div
                  v-if="designExportMenuOpen"
                  role="menu"
                  aria-label="设计稿导出与编辑"
                  class="absolute right-0 mt-1.5 w-60 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5"
                >
                  <button
                    v-if="canWrite"
                    type="button"
                    role="menuitem"
                    class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left"
                    @click="openDesignStudio('prototype')"
                  >
                    <span>打开设计工作室…</span>
                    <span class="text-[10px] text-[var(--text-muted)]">编辑/导入</span>
                  </button>
                  <div v-if="canWrite && runDetail && hasExportableDesign" class="my-1 ff-hairline-t"></div>
                  <template v-if="runDetail && hasExportableDesign">
                    <a
                      v-if="runDetail.hasDesignPrototype"
                      role="menuitem"
                      :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>新窗口预览</span>
                      <span class="text-[10px] text-[var(--text-muted)]">↗</span>
                    </a>
                    <a
                      v-if="runDetail.hasDesignPrototype"
                      role="menuitem"
                      :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '', true)"
                      download
                      class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>下载交互原型</span>
                      <span class="text-[10px] text-[var(--text-muted)]">.html</span>
                    </a>
                    <button
                      v-if="canExportFigmaDesign"
                      type="button"
                      role="menuitem"
                      class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left"
                      @click="handleCopyDesignToFigma(runDetail.run.id)"
                    >
                      <span>复制至 Figma</span>
                      <span class="text-[10px] text-[var(--text-muted)]">⌘V</span>
                    </button>
                    <a
                      v-if="canExportFigmaDesign"
                      role="menuitem"
                      :href="api.designFigmaSvgUrl(runDetail.run.id, { rev: runDetail.designSpec?.generatedAt ?? '', download: true })"
                      download
                      class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>导出 Figma 图层</span>
                      <span class="text-[10px] text-[var(--text-muted)]">.svg</span>
                    </a>
                    <a
                      v-if="canExportFigmaDesign"
                      role="menuitem"
                      :href="api.designFigmaTokensUrl(runDetail.run.id, true)"
                      download
                      class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                      @click="designExportMenuOpen = false"
                    >
                      <span>导出 Variables</span>
                      <span class="text-[10px] text-[var(--text-muted)]">.json</span>
                    </a>
                  </template>
                </div>
              </Transition>
            </div>

            <!-- Export Popover -->
            <div v-if="runDetail" ref="artifactExportMenuRef" class="relative hidden sm:block">
              <button
                type="button"
                aria-haspopup="menu"
                :aria-expanded="artifactExportMenuOpen"
                class="h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost inline-flex items-center gap-1"
                @click.stop="artifactExportMenuOpen = !artifactExportMenuOpen; designExportMenuOpen = false; moreTabsMenuOpen = false"
              >
                <span>导出</span>
                <span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
              </button>
              <Transition name="ff-menu">
                <div
                  v-if="artifactExportMenuOpen"
                  role="menu"
                  aria-label="工程导出菜单"
                  class="absolute right-0 mt-1.5 w-60 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5"
                >
                  <a
                    v-if="activeTerminalFormFactor !== 'api'"
                    role="menuitem"
                    :href="api.getTerminalExportUrl(runDetail.run.id)"
                    class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                    @click="artifactExportMenuOpen = false"
                  >
                    <span>{{ isMobileTerminalPreview ? `${activeTerminalSpec.shortBadge} 工程包` : 'Vite 编译工程包' }}</span>
                    <span class="text-[10px] text-[var(--text-muted)]">.tar.gz</span>
                  </a>
                  <a
                    role="menuitem"
                    :href="api.getDownloadUrl(runDetail.run.id)"
                    class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                    @click="artifactExportMenuOpen = false"
                  >
                    <span>完整工作区源码</span>
                    <span class="text-[10px] text-[var(--text-muted)]">.tar.gz</span>
                  </a>
                  <a
                    role="menuitem"
                    :href="api.getExportUrl(runDetail.run.id)"
                    class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors"
                    @click="artifactExportMenuOpen = false"
                  >
                    <span>审计与验收报告</span>
                    <span class="text-[10px] text-[var(--text-muted)]">.md</span>
                  </a>
                </div>
              </Transition>
            </div>

            <button
              v-if="canWrite"
              type="button"
              title="项目设置与技术栈"
              aria-label="项目设置"
              class="ff-hit-40 ff-btn-ghost h-7 w-7 rounded-md grid place-items-center"
              @click="settingsModalOpen = true"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></svg>
            </button>

            <!-- Single Contextual High-Contrast Action -->
            <template v-if="canWrite">
              <button
                v-if="canResume"
                type="button"
                class="h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1"
                @click="handleResumeRun"
              >
                断点续跑
              </button>
              <button
                v-else-if="canCancel"
                type="button"
                class="h-7 px-2.5 rounded-md text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/18 ff-press ml-1"
                @click="handleCancelRun"
              >
                中止
              </button>
              <template v-else-if="runDetail">
                <a
                  v-if="isAppCodeBuiltForPreview && runDetail.livePreview?.active"
                  :href="runDetail.livePreview.previewUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1"
                >
                  预览 ↗
                </a>
                <button
                  v-else-if="isAppCodeBuiltForPreview"
                  type="button"
                  :disabled="previewBusy"
                  class="h-7 px-3 rounded-md text-xs font-medium ff-btn-primary disabled:opacity-50 ml-1"
                  @click="handleStartPreview"
                >
                  {{ previewBusy ? '启动中…' : '启动预览' }}
                </button>
                <a
                  v-else-if="runDetail.hasDesignPrototype"
                  :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1"
                >
                  预览 ↗
                </a>
              </template>
            </template>
          </div>
        </header>

        <!-- Collapsible Project Details & Telemetry Drawer (Zero Permanent Height Cost) -->
        <div
          v-if="infoDrawerOpen && runDetail"
          class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-elevated)]/60 text-xs space-y-2"
        >
          <div class="flex flex-wrap items-start justify-between gap-3">
            <p class="m-0 text-[var(--text-primary)]/90 leading-relaxed max-w-3xl">
              {{ selectedProject.requirement }}
            </p>
            <div class="flex flex-wrap items-center gap-2 shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
              <select
                v-if="runDetail.runs.length > 1"
                v-model="selectedRunId"
                aria-label="切换历史迭代"
                class="ff-input !h-6 !py-0 !px-2 !text-[11px] !w-auto"
              >
                <option v-for="r in runDetail.runs" :key="r.id" :value="r.id">
                  v{{ r.iterationNo }} · {{ statusLabel(r.status) }}
                </option>
              </select>
              <span>耗时 <strong class="text-[var(--text-primary)] font-medium">{{ (runDetail.run.durationMs / 1000).toFixed(2) }}s</strong></span>
              <span>成本 <strong class="text-[var(--text-primary)] font-medium">${{ runDetail.run.estimatedCostUsd.toFixed(4) }}/${{ runDetail.run.maxBudgetUsd.toFixed(2) }}</strong></span>
              <span v-if="runDetail.qualityScorecard">质量 <strong class="text-[var(--text-primary)] font-medium">{{ runDetail.qualityScorecard.overallScore }}/100</strong></span>
              <button
                v-if="selectedProjectStackPlan"
                type="button"
                class="underline decoration-dotted hover:text-[var(--text-primary)]"
                @click="settingsModalOpen = true"
              >
                {{ selectedProjectStackPlan.frontend.shortName }} · {{ selectedProjectStackPlan.backend.shortName }}
              </button>
              <button
                v-if="runDetail.livePreview?.active && canWrite"
                type="button"
                class="text-rose-600 dark:text-rose-400 hover:underline"
                @click="handleStopPreview"
              >
                回收预览实例
              </button>
            </div>
          </div>
        </div>

        <!-- Inline Incremental Iteration Composer (On Demand) -->
        <div
          v-if="showIterationBox && canWrite"
          class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-elevated)]/70 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
        >
          <input
            id="change-req-input"
            v-model="iterationChangeRequest"
            type="text"
            :placeholder="`输入 v${(runDetail?.run.iterationNo ?? 1) + 1} 增量迭代需求，例如：新增 CSV 导出与优先级筛选…`"
            class="ff-input !h-8 !py-0 text-xs flex-1"
            @keydown.enter.prevent="handleStartIteration"
          />
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="h-8 px-2.5 rounded-md text-xs ff-btn-ghost" @click="showIterationBox = false">
              取消
            </button>
            <button type="button" class="h-8 px-3 rounded-md text-xs font-medium ff-btn-primary" @click="handleStartIteration">
              启动迭代
            </button>
          </div>
        </div>

        <!-- Unified Slim Tab + 6-Step Inline Stepper Bar (40px) -->
        <div class="shrink-0 relative h-10 px-2.5 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-3">
          <!-- Left: 4 Focused Underline Tabs + Unclipped More Overflow -->
          <div class="flex items-center h-full min-w-0 flex-1 xl:flex-none">
            <div
              role="tablist"
              aria-label="工作台视图"
              class="flex items-center gap-0.5 sm:gap-1 h-full overflow-x-auto scroller-x min-w-0"
            >
              <button
                v-for="tab in primaryWorkspaceTabs"
                :key="tab.id"
                role="tab"
                :aria-selected="activeTab === tab.id"
                type="button"
                class="relative h-full px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors"
                :class="
                  activeTab === tab.id
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                "
                @click="activeTab = tab.id"
              >
                <span
                  v-if="tab.accent === 'gate'"
                  class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse"
                ></span>
                <span>{{ tab.label }}</span>
                <span
                  v-if="tab.count !== undefined"
                  class="text-[10px] tabular-nums opacity-65"
                >
                  {{ tab.count }}
                </span>
                <span
                  v-if="activeTab === tab.id"
                  aria-hidden="true"
                  class="absolute bottom-0 left-1.5 right-1.5 h-[2px] rounded-t-full bg-[var(--text-primary)]"
                ></span>
              </button>
            </div>

            <!-- Secondary Tabs Overflow Dropdown (Outside overflow-x-auto so menu never clips) -->
            <div ref="moreTabsMenuRef" class="relative h-full flex items-center shrink-0">
              <button
                type="button"
                aria-haspopup="menu"
                :aria-expanded="moreTabsMenuOpen"
                class="relative h-full px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1 transition-colors"
                :class="
                  activeSecondaryTab
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                "
                @click.stop="moreTabsMenuOpen = !moreTabsMenuOpen; designExportMenuOpen = false; artifactExportMenuOpen = false"
              >
                <span>{{ activeSecondaryTab ? activeSecondaryTab.label : '更多' }}</span>
                <span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
                <span
                  v-if="activeSecondaryTab"
                  aria-hidden="true"
                  class="absolute bottom-0 left-1.5 right-1.5 h-[2px] rounded-t-full bg-[var(--text-primary)]"
                ></span>
              </button>

              <Transition name="ff-menu">
                <div
                  v-if="moreTabsMenuOpen"
                  role="menu"
                  aria-label="更多工程视图"
                  class="absolute right-0 sm:left-0 sm:right-auto top-full mt-1 w-52 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5"
                >
                  <button
                    v-for="tab in secondaryWorkspaceTabs"
                    :key="tab.id"
                    type="button"
                    role="menuitem"
                    class="w-full px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors text-left"
                    :class="
                      activeTab === tab.id
                        ? 'bg-black/[0.06] dark:bg-white/[0.09] font-semibold text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                    "
                    @click="activeTab = tab.id; moreTabsMenuOpen = false"
                  >
                    <span>{{ tab.label }}</span>
                    <span v-if="tab.count !== undefined" class="text-[10px] tabular-nums opacity-70">{{ tab.count }}</span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>

          <!-- Right (xl+): Razor-Thin 6-Step Inline Pipeline Stepper -->
          <nav
            aria-label="六阶段工程进度"
            class="hidden xl:flex items-center gap-0.5 shrink-0"
          >
            <button
              v-for="stage in meta?.stages ?? []"
              :key="stage.id"
              type="button"
              :title="`S${stage.order} ${stage.label} · ${statusLabel(getStageRecord(stage.id)?.status ?? 'pending')}${getStageRecord(stage.id)?.commitSha ? ' · ' + getStageRecord(stage.id)?.commitSha?.slice(0, 7) : ''}`"
              class="h-6 px-2 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors ff-press"
              :class="
                getStageRecord(stage.id)?.status === 'waiting_gate'
                  ? 'text-amber-700 dark:text-amber-300 bg-amber-500/12 font-medium'
                  : getStageRecord(stage.id)?.status === 'running'
                    ? 'text-blue-600 dark:text-blue-300 bg-blue-500/10 font-medium'
                    : getStageRecord(stage.id)?.status === 'completed'
                      ? 'text-[var(--text-primary)]/85 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                      : 'text-[var(--text-muted)]/65 hover:text-[var(--text-muted)]'
              "
              @click="handleStageCardClick(stage.id)"
            >
              <span
                v-if="getStageRecord(stage.id)?.status === 'completed'"
                class="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold"
                aria-hidden="true"
              >✓</span>
              <span
                v-else
                class="h-1.5 w-1.5 rounded-full shrink-0"
                :class="stageDotClass(getStageRecord(stage.id)?.status ?? 'pending')"
              ></span>
              <span class="tabular-nums">{{ shortStageLabel(stage.order, stage.label) }}</span>
            </button>
          </nav>

          <!-- Subtle 1.5px Progress Hairline Along Bottom Edge -->
          <div class="pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] overflow-hidden" aria-hidden="true">
            <div
              class="h-full w-full bg-[var(--text-primary)]/25 origin-left transition-transform duration-300 ease-out"
              :style="{ transform: `scaleX(${pipelineProgressRatio})` }"
            ></div>
          </div>
        </div>

        <!-- Live Streaming Activity Strip (Only When Running) -->
        <div
          v-if="canCancel && runDetail"
          role="status"
          aria-live="polite"
          class="shrink-0 h-8 px-3 sm:px-4 ff-hairline-b bg-blue-500/[0.06] flex items-center justify-between gap-2 text-[11px]"
        >
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <span class="relative flex h-1.5 w-1.5 shrink-0">
              <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
              <span class="relative inline-flex rounded-full h-1.5 w-1.5 bg-blue-500"></span>
            </span>
            <span class="font-medium text-blue-700 dark:text-blue-300 shrink-0">{{ currentRunningStageLabel }}</span>
            <span class="font-mono text-[var(--text-muted)] truncate">{{ latestLiveActivityLine }}</span>
          </div>
          <button
            v-if="activeTab !== 'logs'"
            type="button"
            class="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0"
            @click="activeTab = 'logs'"
          >
            查看日志 →
          </button>
        </div>

        <!-- Pending Gate Strip (Only When User Left Gate Tab) -->
        <div
          v-if="pendingGate && canWrite && activeTab !== 'gate'"
          role="status"
          class="shrink-0 h-8 px-3 sm:px-4 ff-hairline-b bg-amber-500/[0.08] flex items-center justify-between gap-2 text-[11px]"
        >
          <div class="flex items-center gap-2 min-w-0">
            <span class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span>
            <span class="font-medium text-amber-800 dark:text-amber-200 truncate">{{ pendingGate.title }}</span>
          </div>
          <button
            type="button"
            class="font-medium text-amber-800 dark:text-amber-200 hover:underline shrink-0"
            @click="activeTab = 'gate'"
          >
            回到审阅 →
          </button>
        </div>

        <!-- Compact Error Recovery Strip -->
        <div
          v-if="runDetail?.run.errorMessage"
          class="shrink-0 px-3 sm:px-4 py-2 ff-hairline-b bg-rose-500/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300"
        >
          <div class="min-w-0 flex-1">
            <strong>运行异常：</strong> {{ runDetail.run.errorMessage }}
            <span v-if="selectedProjectRunnerInfo && !selectedProjectRunnerInfo.available" class="ml-1 opacity-85">
              （{{ selectedProjectRunnerInfo.name }} 未就绪）
            </span>
          </div>
          <div v-if="canWrite && runDetail.run.status === 'failed'" class="flex items-center gap-1.5 shrink-0">
            <button
              v-if="selectedProjectRunnerInfo?.available"
              type="button"
              :disabled="actionBusy"
              class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50"
              @click="handleResumeRun"
            >
              重试续跑
            </button>
            <button
              v-else-if="alternateReadyRealRunner"
              type="button"
              :disabled="actionBusy"
              class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50"
              @click="handleSwitchRunnerAndResume(alternateReadyRealRunner.id)"
            >
              切换 {{ alternateReadyRealRunner.name }}
            </button>
            <button
              v-if="isAdmin"
              type="button"
              class="h-6 px-2 rounded-md text-[11px] font-medium ff-btn-ghost"
              @click="runnerModalOpen = true"
            >
              配置模型
            </button>
          </div>
        </div>

        <!-- Full-Height Edge-to-Edge Content Viewport -->
        <section class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]">
          <div class="flex-1 min-h-0 overflow-hidden flex flex-col">
            <!-- Tab 0: Full-Height Edge-to-Edge Split Studio Gate -->
            <div
              v-if="activeTab === 'gate' && pendingGate && canWrite"
              class="flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              <GateBanner
                :gate="pendingGate"
                :busy="gateBusy"
                :preview-busy="previewBusy"
                :run-id="runDetail?.run.id"
                :terminal-form-factor="activeTerminalFormFactor"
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

            <!-- Tab 1: World-Class Code & Artifact Explorer -->
            <CodeExplorerPane
              v-else-if="activeTab === 'files'"
              :run-detail="runDetail"
              :project-id="selectedProject?.id ?? null"
              :selected-file-path="selectedFilePath"
              :file-content="fileContent"
              :file-loading="fileLoading"
              :can-write="canWrite"
              :preview-design-proto="previewDesignProto"
              :preview-markdown="previewMarkdown"
              :is-design-prototype-file="isDesignPrototypeFile"
              :is-design-figma-svg-file="isDesignFigmaSvgFile"
              :is-design-tokens-file="isDesignTokensFile"
              :is-markdown-file="isMarkdownFile"
              :is-mobile-terminal-preview="isMobileTerminalPreview"
              :active-terminal-spec="activeTerminalSpec"
              :markdown-blocks="markdownBlocks"
              @select-file="openWorkspaceFile"
              @update:preview-design-proto="previewDesignProto = $event"
              @update:preview-markdown="previewMarkdown = $event"
              @copy-figma="handleCopyDesignToFigma"
              @open-design-studio="openDesignStudio"
            />

            <!-- Tab 1.5: Structured Live Execution Timeline -->
            <LiveActivityPane
              v-else-if="activeTab === 'logs'"
              :sections="mergedLogSections"
              :run-id="runDetail?.run.id ?? null"
              :can-cancel="canCancel && runDetail?.run.status === 'running'"
              :live-elapsed-label="mergedLogSections.length ? formatSectionElapsed(mergedLogSections[mergedLogSections.length - 1]!.timestamp) : '0s'"
              :format-stage-label="formatLogStageLabel"
              :format-source-label="formatLogSourceLabel"
              :format-time="formatTime"
              :summarize-running-section="activeSectionStatusHint"
              @open-audit="activeTab = 'audit'"
              @clear-logs="liveLogs = []"
            />

            <!-- Tab 1.6: Quality Scorecard & 4D Runtime Verification -->
            <div v-else-if="activeTab === 'quality'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
              <div class="max-w-5xl mx-auto">
                <QualityVerificationPanel :run-detail="runDetail" />
              </div>
            </div>

            <!-- Tab 1.7: Day-2 Production Operations -->
            <div v-else-if="activeTab === 'ops'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
              <div class="max-w-5xl mx-auto">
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
            </div>

            <!-- Tab 2: Anti-Loop Self-Heal Repairs -->
            <div v-else-if="activeTab === 'repairs'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
              <div class="max-w-4xl mx-auto space-y-4">
                <div v-if="!runDetail?.repairs.length" class="py-16 text-center text-xs text-[var(--text-muted)]">
                  当前运行尚未触发 Bug 自愈修复循环。
                </div>

                <article
                  v-for="r in runDetail?.repairs ?? []"
                  :key="r.id"
                  class="rounded-xl surface-subtle overflow-hidden"
                >
                  <div class="px-4 py-3 ff-hairline-b flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="font-mono font-semibold">{{ r.sliceId }} · #{{ r.attemptNo }}</span>
                      <span class="font-mono text-[11px] text-[var(--text-muted)]">{{ r.gateLayer }}</span>
                      <span v-if="r.errorFingerprint" class="font-mono text-[10px] text-[var(--text-muted)]">fp:{{ r.errorFingerprint }}</span>
                      <span class="text-[11px] text-[var(--text-muted)]">· {{ verdictLabel(r.loopVerdict) }}</span>
                    </div>
                    <span
                      class="inline-flex items-center gap-1.5 text-[11px] font-medium"
                      :class="r.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'"
                    >
                      <span class="h-1.5 w-1.5 rounded-full" :class="r.passed ? 'bg-emerald-500' : 'bg-rose-500'"></span>
                      {{ r.passed ? '回归通过' : '未通过' }}
                    </span>
                  </div>

                  <div class="p-4 space-y-3">
                    <div class="text-xs leading-relaxed">
                      <span class="font-medium">根因诊断：</span>
                      <span class="text-[var(--text-muted)]">{{ r.rootCause }}</span>
                    </div>

                    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      <div class="rounded-lg bg-zinc-950 text-rose-200 p-3 ff-img-outline">
                        <div class="text-[10px] font-mono uppercase tracking-wider text-rose-400 mb-1.5">Error Trace</div>
                        <pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller scroller-dark m-0">{{ r.errorSummary }}</pre>
                      </div>
                      <div class="rounded-lg bg-zinc-950 text-emerald-200 p-3 ff-img-outline">
                        <div class="text-[10px] font-mono uppercase tracking-wider text-emerald-400 mb-1.5">Patch Diff</div>
                        <pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller scroller-dark m-0">{{ r.gitDiff }}</pre>
                      </div>
                    </div>
                  </div>
                </article>
              </div>
            </div>

            <!-- Tab 3: Audit Replay & Git Commits -->
            <div
              v-else-if="activeTab === 'audit'"
              class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden"
            >
              <div class="flex-1 min-h-0 flex flex-col overflow-hidden lg:ff-hairline-r">
                <div class="shrink-0 h-11 px-4 ff-hairline-b flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div class="flex items-center gap-2">
                    <label for="stage-filter" class="text-[var(--text-muted)]">阶段</label>
                    <select id="stage-filter" v-model="eventFilterStage" class="ff-input !h-7 !py-0 !text-xs !w-auto">
                      <option value="ALL">全部阶段</option>
                      <option v-for="s in meta?.stages ?? []" :key="s.id" :value="s.id">
                        S{{ s.order }} {{ s.label }}
                      </option>
                    </select>
                  </div>
                  <div v-if="(runDetail?.events.length ?? 0) > 0" class="flex items-center gap-2">
                    <label for="replay-range" class="text-[var(--text-muted)]">回放</label>
                    <input id="replay-range" v-model.number="replayStep" type="range" min="1" :max="runDetail?.events.length ?? 1" class="w-28" />
                    <span class="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">{{ Math.min(replayStep, runDetail?.events.length ?? 0) }}/{{ runDetail?.events.length ?? 0 }}</span>
                  </div>
                </div>

                <ol class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
                  <li v-for="ev in filteredEvents" :key="ev.id" class="px-4 py-2.5 text-xs space-y-0.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="flex items-center gap-2">
                        <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ ev.stageId ?? 'SYSTEM' }}</span>
                        <span class="font-medium">{{ ev.actor }}</span>
                        <span class="text-[var(--text-muted)] font-mono text-[10px]">{{ ev.eventType }}</span>
                      </div>
                      <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ formatTime(ev.createdAt) }}</span>
                    </div>
                    <div class="text-xs text-[var(--text-primary)]/85 leading-snug">{{ ev.message }}</div>
                  </li>
                </ol>
              </div>

              <div class="w-full lg:w-[320px] xl:w-[360px] shrink-0 max-h-60 lg:max-h-none flex flex-col overflow-hidden ff-hairline-t lg:border-t-0">
                <div class="shrink-0 h-11 px-4 ff-hairline-b flex items-center justify-between text-xs">
                  <span class="font-medium">Git 提交留痕</span>
                  <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ runDetail?.gitCommits.length ?? 0 }}</span>
                </div>
                <ul class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
                  <li v-for="c in runDetail?.gitCommits ?? []" :key="c.sha" class="px-4 py-2.5 text-xs space-y-0.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-mono text-[11px] font-medium text-[var(--text-primary)]">{{ c.shortSha }}</span>
                      <span class="text-[10px] text-[var(--text-muted)] tabular-nums">{{ formatTime(c.date) }}</span>
                    </div>
                    <div class="text-[11px] text-[var(--text-muted)] leading-snug">{{ c.message }}</div>
                  </li>
                </ul>
              </div>
            </div>

            <!-- Tab 4: Isolated Secrets -->
            <div v-else-if="activeTab === 'secrets'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-6">
              <div class="max-w-3xl mx-auto space-y-6">
                <div v-if="canWrite" class="space-y-3 pb-5 ff-hairline-b">
                  <div>
                    <h2 class="text-sm font-semibold">隔离环境变量与密钥 (.env.local)</h2>
                    <p class="m-0 text-xs text-[var(--text-muted)] mt-0.5">
                      权限 0600 且自动忽略提交；不回显明文、不入库、日志自动脱敏。
                    </p>
                  </div>
                  <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input v-model="newSecretKey" type="text" placeholder="KEY（如 DATABASE_URL）" aria-label="环境变量名" class="ff-input !h-9 text-xs font-mono sm:col-span-4" />
                    <input v-model="newSecretValue" type="password" placeholder="密钥明文值" aria-label="环境变量值" class="ff-input !h-9 text-xs sm:col-span-6" />
                    <button type="button" class="h-9 rounded-lg text-xs font-medium ff-btn-primary sm:col-span-2" @click="handleSaveSecret">
                      保存
                    </button>
                  </div>
                </div>

                <ul v-if="runDetail?.secretKeys.length" class="divide-y divide-[var(--hairline)] rounded-xl surface-subtle overflow-hidden">
                  <li v-for="k in runDetail.secretKeys" :key="k" class="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div class="flex items-center gap-3">
                      <span class="font-mono font-medium">{{ k }}</span>
                      <span class="font-mono text-[var(--text-muted)]">••••••••••••</span>
                    </div>
                    <button v-if="canWrite" type="button" class="h-7 px-2.5 rounded-md text-xs text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 ff-press" @click="handleDeleteSecret(k)">
                      删除
                    </button>
                  </li>
                </ul>
                <div v-else class="text-xs text-[var(--text-muted)]">当前项目尚未配置隔离密钥。</div>
              </div>
            </div>

            <!-- Tab 5: Profiles Catalog -->
            <div v-else class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-6">
              <div class="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-4">
                <article v-for="p in meta?.profiles ?? []" :key="p.id" class="rounded-xl surface-subtle p-4 space-y-3">
                  <div class="flex items-center justify-between gap-2">
                    <h3 class="text-sm font-semibold">{{ p.name }}</h3>
                    <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ p.id }}</span>
                  </div>
                  <p class="m-0 text-xs text-[var(--text-muted)] leading-relaxed">{{ p.tagline }}</p>
                  <div class="flex flex-wrap gap-1.5">
                    <span v-for="tech in p.stack" :key="tech" class="text-[10px] px-2 py-0.5 rounded-md bg-[var(--bg-surface)] text-[var(--text-muted)]">{{ tech }}</span>
                  </div>
                  <ul class="space-y-1 font-mono text-[11px] pt-2.5 ff-hairline-t">
                    <li v-for="(cmd, key) in p.commands" :key="key" class="flex gap-2">
                      <span class="text-[var(--text-primary)]/80 w-20 shrink-0">{{ key }}</span>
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

    <CommandPaletteModal
      :open="commandPaletteOpen"
      :projects="projects"
      :selected-project-id="selectedProjectId"
      :can-write="canWrite"
      :is-admin="isAdmin"
      :has-active-project="Boolean(selectedProject)"
      :theme-label="themeLabel"
      @close="commandPaletteOpen = false"
      @select-project="selectProject"
      @create-project="modalOpen = true"
      @open-runners="runnerModalOpen = true"
      @open-settings="settingsModalOpen = true"
      @open-design-studio="openDesignStudio('prototype')"
      @open-team="teamModalOpen = true"
      @switch-tab="(t) => (activeTab = t)"
      @toggle-theme="cycleThemePreference"
    />

    <ConfirmDialog
      :open="confirmDialogState.open"
      :title="confirmDialogState.title"
      :message="confirmDialogState.message"
      :confirm-label="confirmDialogState.confirmLabel"
      :danger="confirmDialogState.danger"
      @confirm="settleConfirmDialog(true)"
      @cancel="settleConfirmDialog(false)"
    />
  </div>
</template>
