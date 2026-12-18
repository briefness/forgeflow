<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  AuditEventRecord, CreateProjectInput, GateAction, IncidentSeverity, LiveLogEntry,
  ProjectRecord, RepairAttemptRecord, RunDetail, StageId, StageRunRecord, TargetType, UpdateProjectInput,
} from '../../src/core/types.js';
import { resolveFrameworkPlan } from '../../src/core/profiles/framework-catalog.js';
import { getTerminalProfileSpec, isMobileLikeTerminal, type TerminalFormFactor } from '../../src/core/profiles/terminal-standards.js';
import { api, type AuthStatePayload, type MetaPayload } from './lib/api.js';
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
type ThemePreference = 'system' | 'dark' | 'light';
interface MergedLogSection { id: string; stageId: StageId; source: string; stream: 'stdout' | 'stderr'; timestamp: string; text: string; }
interface WorkspaceTabItem { id: ActiveTab; label: string; count?: number | string; accent?: 'gate'; }

const ROLE_NAMES: Readonly<Record<string, string>> = {
  'product-analyst': 'AI 产品体验分析师', 'solution-architect': 'AI 解决方案架构师', 'creative-director': 'AI 创意视觉主创',
  'qa-engineer': 'AI 测试与切片工程师', 'fullstack-coder': 'AI 全栈研发工程师', 'repair-engineer': 'AI 根因自愈工程师',
  'code-reviewer': 'AI 对抗式代码审查员', 'release-engineer': 'AI 预发与发布工程师',
};
const SHORT_STAGES: Record<number, string> = { 1: '需求', 2: '设计', 3: '切片', 4: '开发', 5: '验收', 6: '发布' };
const STATUS_LABELS: Record<string, string> = {
  idle: '待启动', queued: '队列等待', pending: '待执行', running: '执行中', waiting_gate: '等待人工卡点',
  interrupted: '可断点续跑', blocked: '已中断', completed: '已完成', failed: '失败', cancelled: '已终止',
  approved: '已通过', changes_requested: '打回修订', rejected: '已拒绝',
};
const VERDICT_LABELS: Record<string, string> = {
  continue: '正常推进', stop_no_op: '空补丁熔断', stop_duplicate_error: '同错重复熔断', stop_oscillation: '状态振荡熔断',
  stop_blast_radius: '爆炸半径熔断', stop_stagnation: '横向打地鼠停滞熔断', revert_regression: '回归倒退已回滚', revert_band_aid: '治标补丁已拦截回滚',
};

const authState = ref<AuthStatePayload | null>(null);
const loginUsername = ref(''), loginPassword = ref(''), loginError = ref<string | null>(null);
const meta = ref<MetaPayload | null>(null);
const projects = ref<ProjectRecord[]>([]);
const selectedProjectId = ref<string | null>(null);
const selectedRunId = ref<string | null>(null);
const runDetail = ref<RunDetail | null>(null);

const activeTab = ref<ActiveTab>('files');
const selectedFilePath = ref<string | null>(null);
const fileContent = ref(''), fileLoading = ref(false);
const previewMarkdown = ref(true), previewDesignProto = ref(true);
const liveLogs = ref<LiveLogEntry[]>([]);
const logContainerRef = ref<HTMLElement | null>(null);
const replayStep = ref(0), eventFilterStage = ref('ALL');

const modalOpen = ref(false), settingsModalOpen = ref(false), runnerModalOpen = ref(false), teamModalOpen = ref(false);
const designStudioOpen = ref(false), designStudioTab = ref<DesignStudioTab>('prototype'), commandPaletteOpen = ref(false);
const designExportMenuOpen = ref(false), artifactExportMenuOpen = ref(false), moreTabsMenuOpen = ref(false);
const designExportMenuRef = ref<HTMLElement | null>(null), artifactExportMenuRef = ref<HTMLElement | null>(null), moreTabsMenuRef = ref<HTMLElement | null>(null);
const mobileSidebarOpen = ref(false), infoDrawerOpen = ref(false), showIterationBox = ref(false);
const projectSearchQuery = ref(''), iterationChangeRequest = ref(''), newSecretKey = ref(''), newSecretValue = ref('');
const submitting = ref(false), settingsSaving = ref(false), gateBusy = ref(false), actionBusy = ref(false), previewBusy = ref(false);
const toastMessage = ref<string | null>(null);
const preferredRunnerId = ref<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('ff-preferred-runner') : null);
const sseConnected = ref(false), sseDisconnected = ref(false);
const browserOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true);
const liveClockMs = ref(Date.now());

const confirmDialogState = ref<{ open: boolean; title: string; message: string; confirmLabel: string; danger: boolean; resolve: ((ok: boolean) => void) | null }>({
  open: false, title: '', message: '', confirmLabel: '确认', danger: true, resolve: null,
});

const storedTheme = typeof localStorage !== 'undefined' ? localStorage.getItem('ff-theme') : null;
const themePreference = ref<ThemePreference>(storedTheme === 'dark' || storedTheme === 'light' || storedTheme === 'system' ? storedTheme : 'system');
const themeLabel = computed(() => themePreference.value === 'dark' ? '暗黑' : themePreference.value === 'light' ? '浅色' : '跟随系统');

let unsubscribeSse: (() => void) | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let sidebarRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let liveClockTimer: ReturnType<typeof setInterval> | undefined;
let colorSchemeMedia: MediaQueryList | null = null;
let loadedRunLogsId: string | null = null, loadedFileRunKey: string | null = null;

const requiresLogin = computed(() => Boolean(authState.value?.teamAuthActive && !authState.value?.user));
const currentRole = computed(() => meta.value?.currentUser.role ?? authState.value?.user?.role);
const canWrite = computed(() => currentRole.value === 'admin' || currentRole.value === 'developer');
const isAdmin = computed(() => currentRole.value === 'admin');
const selectedProject = computed(() => projects.value.find((p) => p.id === selectedProjectId.value) ?? null);
const selectedProjectRunnerInfo = computed(() => meta.value?.runners.find((r) => r.id === selectedProject.value?.runnerId) ?? null);
const selectedProjectStackPlan = computed(() => {
  const p = selectedProject.value;
  if (!p) return null;
  const pid = p.resolvedProfileId ?? p.requestedProfileId;
  const targetType: TargetType = pid === 'mobile-expo' ? 'mobile' : pid === 'api-service' ? 'api' : 'web';
  return resolveFrameworkPlan({ requirement: p.requirement, targetType, preferences: p.stackPreferences ?? null });
});
const activeTerminalFormFactor = computed<TerminalFormFactor>(() => selectedProjectStackPlan.value?.terminalFormFactor ?? 'web');
const activeTerminalSpec = computed(() => getTerminalProfileSpec(activeTerminalFormFactor.value));
const isMobileTerminalPreview = computed(() => isMobileLikeTerminal(activeTerminalFormFactor.value));
const alternateReadyRealRunner = computed(() => {
  const list = meta.value?.runners ?? [], curId = selectedProject.value?.runnerId;
  return (preferredRunnerId.value && preferredRunnerId.value !== curId && list.find((r) => r.id === preferredRunnerId.value && r.kind !== 'builtin' && r.available))
    || list.find((r) => r.kind !== 'builtin' && r.available && r.id !== curId) || null;
});
const pendingGate = computed(() => runDetail.value?.gates.find((g) => g.status === 'pending') ?? null);
const canResume = computed(() => ['interrupted', 'failed', 'cancelled'].includes(runDetail.value?.run.status ?? ''));
const canCancel = computed(() => ['running', 'queued'].includes(runDetail.value?.run.status ?? ''));
const isAppCodeBuiltForPreview = computed(() => Boolean(runDetail.value && (runDetail.value.run.iterationNo > 1 || runDetail.value.stages.some((s) => s.stageId === 'S4_BUILD_HEAL' && s.status === 'completed'))));
const currentRunningStageLabel = computed(() => {
  const sid = runDetail.value?.run.currentStage;
  if (!sid) return '队列调度中';
  const m = meta.value?.stages.find((s) => s.id === sid);
  return m ? `S${m.order} · ${m.label}` : sid;
});
const isMarkdownFile = computed(() => Boolean(selectedFilePath.value?.toLowerCase().endsWith('.md')));
const isDesignPrototypeFile = computed(() => selectedFilePath.value === '.pipeline/design-prototype.html');
const isDesignFigmaSvgFile = computed(() => selectedFilePath.value === '.pipeline/design-figma.svg');
const isDesignTokensFile = computed(() => selectedFilePath.value === '.pipeline/design-tokens.figma.json' || selectedFilePath.value === '.pipeline/design-tokens.css');
const canExportFigmaDesign = computed(() => Boolean(runDetail.value?.designSpec && (runDetail.value.designSpec.mode === 'generate' || runDetail.value.designSpec.mode === 'imported')));
const hasExportableDesign = computed(() => Boolean(runDetail.value && (runDetail.value.hasDesignPrototype || canExportFigmaDesign.value)));
const markdownBlocks = computed(() => isMarkdownFile.value && fileContent.value ? parseMarkdownBlocks(fileContent.value) : []);
const openIncidentCount = computed(() => (runDetail.value?.incidents ?? []).filter((i) => i.status !== 'resolved').length);

const filteredSidebarProjects = computed(() => {
  const q = projectSearchQuery.value.trim().toLowerCase();
  return q ? projects.value.filter((p) => p.name.toLowerCase().includes(q) || p.requirement.toLowerCase().includes(q) || (p.resolvedProfileId ?? p.requestedProfileId).toLowerCase().includes(q)) : projects.value;
});

const getStageRecord = (stageId: StageId) => runDetail.value?.stages.find((s) => s.stageId === stageId);
const pipelineProgressRatio = computed(() => {
  const stages = meta.value?.stages ?? [];
  if (!stages.length) return 0;
  return Math.min(1, stages.reduce((acc, s) => acc + (getStageRecord(s.id)?.status === 'completed' ? 1 : ['running', 'waiting_gate'].includes(getStageRecord(s.id)?.status ?? '') ? 0.5 : 0), 0) / stages.length);
});

function normalizeLogText(raw: string): string {
  let out = raw;
  if (/<<<\s*FILE\b/i.test(out)) {
    const idx = out.search(/SUMMARY:|<<<\s*FILE\b/i);
    if (idx > 120) {
      const kept = out.slice(0, idx).split(/\r?\n/).filter((l) => /^\s*(?:\[|▶|↳|💭|📋|🔍|📄|✎|✓|⚠|✕|\$)/.test(l));
      out = `${kept.join('\n')}${kept.length ? '\n' : ''}💭 模型已完成方案推演\n${out.slice(idx)}`;
    }
    out = out.replace(/<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>[ \t]*\r?\n([\s\S]*?)(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|(?=<<<\s*FILE\b)|$)/gi,
      (_a, fp: string, body: string) => `✓ 已生成文件：${String(fp).trim().replace(/^[`"']+|[`"']+$/g, '')}（${String(body).split(/\r?\n/).length} 行 · 源码请切至「产物与源码」查看）\n`);
  } else if (out.includes('"files"') && /"path"\s*:\s*"/.test(out)) {
    const kept = out.split(/\r?\n/).filter((l) => /^\s*(?:\[|▶|↳|💭|📋|🔍|📄|✎|✓|⚠|✕|\$)/.test(l));
    const files = [...out.matchAll(/"path"\s*:\s*"([^"\r\n]+)"/g)].map((m) => `✓ 已生成文件：${m[1]}（源码请切至「产物与源码」查看）`);
    out = [...kept, ...files].join('\n');
  }
  const hasThoughts = /^\s*💭\s*思考：/m.test(out);
  return out.split(/\r?\n/).filter((l) => {
    const t = l.trim();
    return !/^⏳\s*(?:模型持续推理中|正在持续生成产物)/.test(t) && !(hasThoughts && t === '💭 模型正在进行任务分析与方案推理...');
  }).join('\n');
}

const mergedLogSections = computed<MergedLogSection[]>(() => {
  const out: MergedLogSection[] = [];
  for (const item of liveLogs.value) {
    const prev = out.at(-1);
    if (prev && prev.stageId === item.stageId && prev.source === item.source && prev.stream === item.stream) prev.text += item.text;
    else out.push({ ...item });
  }
  return out.map((s) => ({ ...s, text: normalizeLogText(s.text).trimEnd() }));
});

const latestLiveActivityLine = computed(() => {
  if (!runDetail.value?.run.id) return '';
  const lastLine = mergedLogSections.value.at(-1)?.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
  if (lastLine) return lastLine.length > 150 ? `${lastLine.slice(0, 150)}…` : lastLine;
  const ev = runDetail.value.events.at(-1)?.message?.trim();
  if (ev) return ev.length > 150 ? `${ev.slice(0, 150)}…` : ev;
  return runDetail.value.run.status === 'queued' ? '已在调度队列就绪，即将分配沙箱执行...' : 'AI 引擎与沙箱流水线正在执行当前阶段...';
});

const primaryWorkspaceTabs = computed<WorkspaceTabItem[]>(() => {
  const qScore = runDetail.value?.verificationReport?.overallScore ?? runDetail.value?.qualityScorecard?.overallScore;
  return [
    ...(pendingGate.value && canWrite.value ? [{ id: 'gate' as const, label: '审阅放行', accent: 'gate' as const }] : []),
    { id: 'files', label: '预览与源码', count: runDetail.value?.workspaceFiles.length ?? 0 },
    { id: 'quality', label: '质量验收', count: qScore !== undefined ? `${qScore}` : undefined },
    { id: 'logs', label: '实时日志', count: mergedLogSections.value.length || undefined },
  ];
});

const secondaryWorkspaceTabs = computed<WorkspaceTabItem[]>(() => [
  { id: 'ops', label: '上线运维与回滚', count: openIncidentCount.value > 0 ? openIncidentCount.value : undefined },
  { id: 'repairs', label: '自愈修复轨迹', count: runDetail.value?.repairs.length ?? 0 },
  { id: 'audit', label: '留痕与时间轴回放', count: runDetail.value?.events.length ?? 0 },
  { id: 'secrets', label: '隔离环境变量与密钥', count: runDetail.value?.secretKeys.length ?? 0 },
  { id: 'profiles', label: '技术栈模板规范', count: meta.value?.profiles.length ?? 0 },
]);
const activeSecondaryTab = computed(() => secondaryWorkspaceTabs.value.find((t) => t.id === activeTab.value) ?? null);

const filteredEvents = computed(() => {
  const all = runDetail.value?.events ?? [];
  const byStage = eventFilterStage.value === 'ALL' ? all : all.filter((e) => e.stageId === eventFilterStage.value);
  return replayStep.value > 0 && replayStep.value < byStage.length ? byStage.slice(0, replayStep.value) : byStage;
});

const formatLogSourceLabel = (s: string) => { const [id, role] = s.split(':'); return id && role ? `${ROLE_NAMES[role] ?? role} (${id})` : `沙箱终端 · ${s}`; };
const formatLogStageLabel = (sid: StageId) => { const f = meta.value?.stages.find((s) => s.id === sid); return f ? `S${f.order} ${f.label}` : sid; };
const shortStageLabel = (order: number, fb: string) => SHORT_STAGES[order] ?? fb;
const statusLabel = (s: string) => STATUS_LABELS[s] ?? s;
const verdictLabel = (v: string) => VERDICT_LABELS[v] ?? v;
const formatTime = (iso?: string | null) => iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) : '—';
const formatSectionElapsed = (iso?: string | null) => {
  if (!iso) return '1s';
  const sec = Math.max(1, Math.floor((liveClockMs.value - new Date(iso).getTime()) / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
};
function stageDotClass(status: string): string {
  if (status === 'completed' || status === 'approved') return 'bg-emerald-500';
  if (status === 'running') return 'bg-blue-500 animate-pulse';
  if (['waiting_gate', 'interrupted', 'blocked', 'queued'].includes(status)) return 'bg-amber-500';
  if (['failed', 'rejected', 'cancelled'].includes(status)) return 'bg-rose-500';
  return 'bg-slate-400/70';
}
function activeSectionStatusHint(sec: MergedLogSection): string {
  const lines = sec.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const wm = l.match(/^📄\s*正在(?:编写|生成)文件：(.+)$/);
    if (wm?.[1]) return `正在流式编写 ${wm[1]}，生成完毕后将自动落盘校验...`;
    const pm = l.match(/^✎\s*正在生成增量补丁：(.+)$/);
    if (pm?.[1]) return `正在生成 ${pm[1]} 的增量修复补丁...`;
    if (l.startsWith('💭 思考：')) return '模型正在推演实现细节，即将输出目标代码文件...';
    if (l.startsWith('$')) return '沙箱正在执行自动化命令校验...';
  }
  return sec.source.includes(':') ? '已载入工作区源码与验收契约，正在推演方案...' : '正在执行当前阶段任务...';
}

function showToast(msg: string) {
  toastMessage.value = msg;
  setTimeout(() => { if (toastMessage.value === msg) toastMessage.value = null; }, 3600);
}

async function runBusyAction(fn: () => Promise<string | void>, fallbackErr: string, busyRef = actionBusy) {
  if (busyRef.value) return;
  busyRef.value = true;
  try { const msg = await fn(); if (msg) showToast(msg); }
  catch (err) { showToast(err instanceof Error ? err.message : fallbackErr); }
  finally { busyRef.value = false; }
}

function requestConfirm(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    confirmDialogState.value = { open: true, title: opts.title, message: opts.message, confirmLabel: opts.confirmLabel ?? '确认', danger: opts.danger ?? true, resolve };
  });
}
function settleConfirmDialog(accepted: boolean) {
  const r = confirmDialogState.value.resolve;
  confirmDialogState.value = { ...confirmDialogState.value, open: false, resolve: null };
  r?.(accepted);
}

const resolveEffectiveTheme = (p: ThemePreference): 'dark' | 'light' =>
  p === 'dark' || p === 'light' ? p : (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function applyThemePreference(pref: ThemePreference) {
  themePreference.value = pref;
  try { localStorage.setItem('ff-theme', pref); } catch { /* ignore */ }
  document.documentElement.setAttribute('data-theme', resolveEffectiveTheme(pref));
}
function handleSystemThemeChange() {
  if (themePreference.value === 'system') document.documentElement.setAttribute('data-theme', resolveEffectiveTheme('system'));
}
function cycleThemePreference() {
  const order: ThemePreference[] = ['system', 'dark', 'light'];
  const next = order[(order.indexOf(themePreference.value) + 1) % 3]!;
  applyThemePreference(next);
  showToast(`外观已切换为「${next === 'dark' ? '暗黑' : next === 'light' ? '浅色' : '跟随系统'}」模式`);
}

async function handleRunnersUpdated(nextRunners: MetaPayload['runners'], savedId?: string) {
  if (meta.value) meta.value = { ...meta.value, runners: nextRunners };
  if (!savedId) return;
  preferredRunnerId.value = savedId;
  try { localStorage.setItem('ff-preferred-runner', savedId); } catch { /* ignore */ }
  const savedMeta = nextRunners.find((r) => r.id === savedId);
  const proj = selectedProject.value;
  const curRunner = nextRunners.find((r) => r.id === proj?.runnerId);
  const shouldAdopt = Boolean(
    proj && canWrite.value && savedMeta?.available && proj.runnerId !== savedId && !canCancel.value
    && (!curRunner?.available || proj.runnerId === 'builtin-sandbox' || runDetail.value?.run.status === 'failed')
  );
  if (shouldAdopt && proj) {
    try {
      await api.updateProject(proj.id, { runnerId: savedId });
      await refreshProjectsAndRun();
      showToast(`已将当前项目引擎切换为「${savedMeta!.name}」，点击「断点续跑 / 重试续跑」即可使用`);
    } catch { /* keep manual switch fallback */ }
  }
}
function openDesignStudio(tab: DesignStudioTab = 'prototype') {
  designExportMenuOpen.value = false; artifactExportMenuOpen.value = false;
  designStudioTab.value = tab; designStudioOpen.value = true;
}
function handleStageCardClick(stageId: StageId) {
  const st = getStageRecord(stageId)?.status;
  if (st === 'waiting_gate' && pendingGate.value && canWrite.value) { activeTab.value = 'gate'; return; }
  if (st === 'running') { activeTab.value = 'logs'; return; }
  if (stageId === 'S2_ARCH_DB' && runDetail.value?.hasDesignPrototype) { activeTab.value = 'files'; void openWorkspaceFile('.pipeline/design-prototype.html'); return; }
  activeTab.value = stageId === 'S5_STAGE_VERIFY' ? 'quality' : stageId === 'S6_DEPLOY_VERIFY' ? 'ops' : 'files';
}

function handleGlobalClick(e: MouseEvent) {
  const t = e.target as Node | null;
  if (designExportMenuOpen.value && designExportMenuRef.value && t && !designExportMenuRef.value.contains(t)) designExportMenuOpen.value = false;
  if (artifactExportMenuOpen.value && artifactExportMenuRef.value && t && !artifactExportMenuRef.value.contains(t)) artifactExportMenuOpen.value = false;
  if (moreTabsMenuOpen.value && moreTabsMenuRef.value && t && !moreTabsMenuRef.value.contains(t)) moreTabsMenuOpen.value = false;
}
function handleGlobalKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); commandPaletteOpen.value = !commandPaletteOpen.value; return; }
  if (e.key === 'Escape') { commandPaletteOpen.value = mobileSidebarOpen.value = designExportMenuOpen.value = artifactExportMenuOpen.value = moreTabsMenuOpen.value = infoDrawerOpen.value = false; }
}

async function bootApp() {
  unsubscribeSse?.(); unsubscribeSse = null; sseDisconnected.value = false;
  authState.value = await api.getAuthMe();
  if (requiresLogin.value) { meta.value = null; projects.value = []; runDetail.value = null; return; }
  const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
  meta.value = m; projects.value = p.projects;
  if (!selectedProjectId.value && p.projects[0]) { selectedProjectId.value = p.projects[0].id; selectedRunId.value = p.projects[0].latestRunId; }
  await refreshSelectedRun({ reloadLogs: true, reloadFile: true });

  unsubscribeSse = api.subscribeEvents((event) => {
    sseConnected.value = true; sseDisconnected.value = false;
    const activeRunId = selectedRunId.value ?? runDetail.value?.run.id ?? null;
    if (event.type === 'log_chunk') {
      const entry = event.data.entry as LiveLogEntry | undefined;
      if (entry && entry.runId === activeRunId) {
        const el = logContainerRef.value, nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 90;
        const last = liveLogs.value.at(-1);
        if (last && last.stageId === entry.stageId && last.source === entry.source && last.stream === entry.stream && last.text.length + entry.text.length <= 24_000) last.text += entry.text;
        else { liveLogs.value.push({ ...entry }); if (liveLogs.value.length > 300) liveLogs.value.splice(0, liveLogs.value.length - 300); }
        if (nearBottom && activeTab.value === 'logs') void nextTick(() => { if (logContainerRef.value) logContainerRef.value.scrollTop = logContainerRef.value.scrollHeight; });
      }
      return;
    }
    if (selectedProjectId.value && event.projectId !== selectedProjectId.value) {
      clearTimeout(sidebarRefreshTimer); sidebarRefreshTimer = setTimeout(() => void refreshSidebarOnly(), 400); return;
    }
    if (event.type === 'audit_event' && runDetail.value && event.runId === activeRunId) {
      const ev = event.data.event as AuditEventRecord | undefined;
      if (ev && !runDetail.value.events.some((x) => x.id === ev.id)) {
        const pinned = replayStep.value >= runDetail.value.events.length;
        runDetail.value.events.push(ev);
        if (pinned) replayStep.value = runDetail.value.events.length;
      }
      return;
    }
    if (event.type === 'repair_recorded' && runDetail.value && event.runId === activeRunId) {
      const rep = event.data.repair as RepairAttemptRecord | undefined;
      if (rep && !runDetail.value.repairs.some((x) => x.id === rep.id)) runDetail.value.repairs.push(rep);
      return;
    }
    const sp = event.type === 'stage_updated' ? (event.data.stage as Partial<StageRunRecord> | undefined) : undefined;
    if (sp?.stageId && runDetail.value && event.runId === activeRunId && sp.status === 'running') {
      const idx = runDetail.value.stages.findIndex((s) => s.stageId === sp.stageId);
      if (idx >= 0) { runDetail.value.stages[idx] = { ...runDetail.value.stages[idx]!, ...sp } as StageRunRecord; runDetail.value.run.currentStage = sp.stageId; return; }
    }
    const reloadFile = (event.type === 'stage_updated' && sp?.status === 'completed') || event.type === 'run_updated';
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void refreshProjectsAndRun({ reloadFile, silentFile: true }), 160);
  }, (connected, reconnected) => {
    sseConnected.value = connected; sseDisconnected.value = !connected;
    if (reconnected) { showToast('实时连接已恢复，已自动同步最新流水线状态'); void refreshProjectsAndRun({ reloadLogs: true, reloadFile: true, silentFile: true }); }
  });
  sseConnected.value = true;
}

async function handleTeamLogin() {
  loginError.value = null;
  try { await api.login(loginUsername.value, loginPassword.value); loginUsername.value = ''; loginPassword.value = ''; await bootApp(); }
  catch (err) { loginError.value = err instanceof Error ? err.message : '登录失败'; }
}
async function refreshSidebarOnly() {
  if (requiresLogin.value) return;
  const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
  meta.value = m; projects.value = p.projects;
}
async function refreshProjectsAndRun(options?: { reloadLogs?: boolean; reloadFile?: boolean; silentFile?: boolean }) {
  if (requiresLogin.value) return;
  await refreshSidebarOnly();
  const proj = projects.value.find((item) => item.id === selectedProjectId.value);
  if (proj && !selectedRunId.value) selectedRunId.value = proj.latestRunId;
  await refreshSelectedRun(options);
}
async function refreshSelectedRun(options?: { reloadLogs?: boolean; reloadFile?: boolean; silentFile?: boolean }) {
  const targetRunId = selectedRunId.value ?? selectedProject.value?.latestRunId ?? null;
  if (!targetRunId) { runDetail.value = null; selectedFilePath.value = null; fileContent.value = ''; loadedRunLogsId = loadedFileRunKey = null; return; }
  const needLogs = Boolean(options?.reloadLogs || loadedRunLogsId !== targetRunId);
  const [detail, logsRes] = await Promise.all([api.getRunDetail(targetRunId), needLogs ? api.getRunLogs(targetRunId).catch(() => ({ logs: [] as LiveLogEntry[] })) : Promise.resolve(null)]);
  const pinned = !runDetail.value || runDetail.value.run.id !== targetRunId || replayStep.value >= runDetail.value.events.length;
  runDetail.value = detail;
  if (logsRes) { liveLogs.value = logsRes.logs; loadedRunLogsId = targetRunId; }
  if (pinned) replayStep.value = detail.events.length;
  if (detail.workspaceFiles.length) {
    const nextFile = detail.workspaceFiles.some((f) => f.path === selectedFilePath.value) ? selectedFilePath.value! : detail.workspaceFiles[0]!.path;
    if (options?.reloadFile || loadedFileRunKey !== `${targetRunId}::${nextFile}`) await openWorkspaceFile(nextFile, { silent: options?.silentFile });
  } else { selectedFilePath.value = null; fileContent.value = ''; loadedFileRunKey = null; }
}
async function openWorkspaceFile(relPath: string, options?: { silent?: boolean }) {
  if (!runDetail.value) return;
  const runId = runDetail.value.run.id;
  selectedFilePath.value = relPath;
  if (!options?.silent) fileLoading.value = true;
  try { fileContent.value = (await api.getWorkspaceFile(runId, relPath)).content; loadedFileRunKey = `${runId}::${relPath}`; }
  catch (err) { fileContent.value = err instanceof Error ? err.message : '读取失败'; }
  finally { fileLoading.value = false; }
}

const handleCreateProject = (payload: CreateProjectInput & { autoStart: boolean }) => runBusyAction(async () => {
  const { designImport, ...base } = payload;
  const hasAssets = Boolean(designImport && ((designImport.images?.length ?? 0) > 0 || designImport.designNotes || designImport.designTokensJson));
  const created = await api.createProject({ ...base, autoStart: hasAssets ? false : base.autoStart });
  let run = created.run;
  if (hasAssets && designImport) {
    await api.updateProjectDesign(created.project.id, designImport);
    if (base.autoStart !== false) run = (await api.startRun(created.project.id)).run;
  }
  modalOpen.value = false;
  await refreshSidebarOnly();
  selectedProjectId.value = created.project.id;
  selectedRunId.value = run?.id ?? created.project.latestRunId;
  if (base.autoStart !== false && base.runnerId && base.runnerId !== 'builtin-sandbox') activeTab.value = 'logs';
  return `项目「${created.project.name}」已创建并进入调度队列`;
}, '创建失败', submitting);

const handleStartIteration = () => {
  if (!selectedProject.value) return;
  const changeText = iterationChangeRequest.value.trim();
  return runBusyAction(async () => {
    const { run } = await api.startRun(selectedProject.value!.id, changeText || undefined);
    iterationChangeRequest.value = ''; showIterationBox.value = false;
    await refreshSidebarOnly(); selectedRunId.value = run.id;
    return changeText ? `已启动迭代 v${run.iterationNo}（增量变更）` : `已启动第 v${run.iterationNo} 轮全量运行`;
  }, '启动失败');
};
const handleResumeRun = () => runDetail.value && runBusyAction(async () => { await api.resumeRun(runDetail.value!.run.id); await refreshProjectsAndRun(); return `已从断点 ${runDetail.value!.run.currentStage} 恢复运行`; }, '续跑失败');
const handleCancelRun = () => runDetail.value && runBusyAction(async () => { await api.cancelRun(runDetail.value!.run.id, '用户在控制台手动中止'); await refreshProjectsAndRun(); return '已中止当前运行'; }, '中止失败');
const handleSwitchRunnerAndResume = (targetId: string) => selectedProject.value && runDetail.value && runBusyAction(async () => {
  await api.updateProject(selectedProject.value!.id, { runnerId: targetId });
  await api.resumeRun(runDetail.value!.run.id);
  if (targetId !== 'builtin-sandbox') activeTab.value = 'logs';
  await refreshProjectsAndRun();
  return `已切换至「${meta.value?.runners.find((r) => r.id === targetId)?.name ?? targetId}」并从 ${runDetail.value!.run.currentStage} 恢复执行`;
}, '切换引擎续跑失败');

const handleResolveGate = (gateId: string, action: GateAction, note: string) => runBusyAction(async () => {
  await api.resolveGate(gateId, action, note); await refreshProjectsAndRun();
  return action === 'approve' ? '已放行，流水线继续推进' : action === 'changes_requested' ? '已写入修订批注并回退重跑' : '已终止当前运行';
}, '审批失败', gateBusy);

const handleSaveSecret = () => selectedProject.value && newSecretKey.value.trim() && runBusyAction(async () => {
  await api.saveSecret(selectedProject.value!.id, newSecretKey.value, newSecretValue.value);
  newSecretKey.value = ''; newSecretValue.value = ''; await refreshSelectedRun();
  return '已安全写入 gitignored .env.local';
}, '写入密钥失败');

async function handleDeleteSecret(key: string) {
  if (!selectedProject.value || !(await requestConfirm({ title: '删除隔离密钥', message: `确认删除环境变量「${key}」？删除后下次构建与部署将不再生效。`, confirmLabel: '确认删除' }))) return;
  await api.deleteSecret(selectedProject.value.id, key); await refreshSelectedRun(); showToast(`已删除环境变量 ${key}`);
}
const handleUpdateDesignComposition = (p: { directionId?: string; topology?: string; aestheticElementIds?: string[]; motionPresetId?: string }) =>
  runDetail.value && runBusyAction(async () => {
    const { designSpec } = await api.selectDesignDirection(runDetail.value!.run.id, p);
    runDetail.value = { ...runDetail.value!, designSpec, hasDesignPrototype: Boolean(designSpec.prototypeFile) };
    return designSpec.summary;
  }, '更新设计组合失败', gateBusy);

async function handleDesignStudioSaved(updated: { designMode: ProjectRecord['designMode']; designSpec: NonNullable<RunDetail['designSpec']>; hasDesignPrototype: boolean; designRefs: RunDetail['designRefs'] }) {
  if (runDetail.value) runDetail.value = { ...runDetail.value, designSpec: updated.designSpec, hasDesignPrototype: updated.hasDesignPrototype, designRefs: updated.designRefs };
  const cur = selectedFilePath.value;
  await refreshProjectsAndRun();
  if (cur?.startsWith('.pipeline/design-')) await openWorkspaceFile(cur);
  showToast(updated.designSpec.summary);
}
const handleSaveProjectSettings = (patch: UpdateProjectInput) => selectedProject.value && runBusyAction(async () => {
  const { designImport, ...rest } = patch;
  await api.updateProject(selectedProject.value!.id, rest);
  if (designImport) await api.updateProjectDesign(selectedProject.value!.id, designImport);
  settingsModalOpen.value = false; await refreshProjectsAndRun();
  return designImport ? '项目配置与设计稿基线已更新' : '项目运行策略已更新';
}, '保存配置失败', settingsSaving);

const handleProbeProduction = () => selectedProject.value && runBusyAction(async () => {
  const { watchdogStatus: w } = await api.probeProduction(selectedProject.value!.id); await refreshProjectsAndRun();
  return w.state === 'healthy' ? `线上探测健康 (${w.lastStatusCode} · ${w.lastLatencyMs}ms)` : `线上探测异常：${w.lastError ?? '请检查服务'}`;
}, '线上探测失败');

async function handleInstantRollback(p: { targetTag?: string; reason?: string; incidentId?: string }) {
  if (!selectedProject.value || actionBusy.value) return;
  if (!(await requestConfirm({ title: '确认紧急回滚', message: `将项目「${selectedProject.value.name}」立即回滚至 ${p.targetTag || '上一稳定版本'} 并触发生产重新部署？`, confirmLabel: '立即回滚' }))) return;
  await runBusyAction(async () => {
    const res = await api.rollbackProject(selectedProject.value!.id, p); await refreshProjectsAndRun();
    return `已秒级止损回滚至稳定版本 ${res.rolledBackTo}${res.redeployed ? '，并已触发线上重新部署' : ''}`;
  }, '回滚失败');
}
const handleReportIncident = (p: { title: string; errorDetail: string; severity: IncidentSeverity; autoRollback: boolean }) =>
  selectedProject.value && p.title.trim() && runBusyAction(async () => {
    const res = await api.reportIncident(selectedProject.value!.id, p); await refreshProjectsAndRun();
    return res.rollbackTag ? `事故已建单并自动回滚止损至 ${res.rollbackTag}` : '线上事故已建单，可一键发起 AI 热修';
  }, '上报事故失败');
const handleStartHotfix = (id: string) => runBusyAction(async () => { const res = await api.startHotfix(id); selectedRunId.value = res.run.id; await refreshProjectsAndRun(); return `已发起 AI 热修流水线 v${res.run.iterationNo}（含回归测试锁）`; }, '发起热修失败');
const handleResolveIncident = (id: string) => runBusyAction(async () => { await api.resolveIncident(id, '值班人员确认线上恢复'); await refreshProjectsAndRun(); return '事故已标记为闭环解决'; }, '关闭事故失败');
const handleStartPreview = () => runDetail.value && runBusyAction(async () => {
  const { preview } = await api.startPreview(runDetail.value!.run.id); await refreshSelectedRun();
  window.open(preview.previewUrl, '_blank', 'noopener,noreferrer');
  return `临时实时预览已就绪：${preview.previewUrl}`;
}, '启动预览失败', previewBusy);
const handleStopPreview = () => runDetail.value && runBusyAction(async () => { await api.stopPreview(runDetail.value!.run.id); await refreshSelectedRun(); return '已回收临时预览进程'; }, '关闭预览失败', previewBusy);
const handleAddFlag = (p: { key: string; description: string }) => selectedProject.value && p.key.trim() && runBusyAction(async () => {
  await api.upsertFlag(selectedProject.value!.id, { key: p.key.trim(), enabled: true, rolloutPercent: 100, description: p.description.trim() }); await refreshSelectedRun();
  return '特性开关已保存（自动注入构建与发布环境）';
}, '保存特性开关失败');
const handleToggleFlag = (p: { key: string; enabled: boolean; description: string }) => selectedProject.value && runBusyAction(async () => {
  await api.upsertFlag(selectedProject.value!.id, { key: p.key, enabled: p.enabled, rolloutPercent: p.enabled ? 100 : 0, description: p.description }); await refreshSelectedRun();
  return `特性开关 ${p.key} 已${p.enabled ? '开启' : '秒级熔断关闭'}`;
}, '切换开关失败');
const handleDeleteFlag = (key: string) => selectedProject.value && runBusyAction(async () => { await api.deleteFlag(selectedProject.value!.id, key); await refreshSelectedRun(); return `已移除特性开关 ${key}`; }, '删除开关失败');
const handleAddLesson = (p: { title: string; rule: string }) => selectedProject.value && p.title.trim() && p.rule.trim() && runBusyAction(async () => {
  await api.addLesson(selectedProject.value!.id, { category: 'manual', title: p.title.trim(), rule: p.rule.trim() }); await refreshSelectedRun();
  return '已写入项目踩坑免疫记忆库，后续所有迭代自动注入 AI 提示词';
}, '写入经验失败');
const handleDeleteLesson = (id: string) => selectedProject.value && runBusyAction(async () => { await api.deleteLesson(selectedProject.value!.id, id); await refreshSelectedRun(); return '已移除该条免疫记忆'; }, '移除记忆失败');

async function handleDeleteProject(project: ProjectRecord) {
  if (!(await requestConfirm({ title: '永久删除项目', message: `确认删除「${project.name}」及其所有运行记录与本地工作区文件？该操作不可恢复。`, confirmLabel: '永久删除' }))) return;
  await runBusyAction(async () => {
    await api.deleteProject(project.id);
    if (selectedProjectId.value === project.id) { selectedProjectId.value = null; selectedRunId.value = null; }
    await refreshProjectsAndRun();
    if (!selectedProjectId.value && projects.value[0]) { selectedProjectId.value = projects.value[0].id; selectedRunId.value = projects.value[0].latestRunId; await refreshSelectedRun(); }
    return `已移除项目记录「${project.name}」`;
  }, '删除失败');
}
async function handleCopyDesignToFigma(runId: string) {
  designExportMenuOpen.value = false;
  try { await navigator.clipboard.writeText(await api.fetchDesignFigmaSvgText(runId)); showToast('已复制分层矢量画板！打开 Figma 直接按 ⌘V / Ctrl+V 即可粘贴为可编辑图层'); }
  catch (err) { showToast(err instanceof Error ? err.message : '复制失败，请直接点击下载 .svg 文件拖入 Figma'); }
}
function selectProject(proj: ProjectRecord) {
  selectedProjectId.value = proj.id; selectedRunId.value = proj.latestRunId;
  showIterationBox.value = designExportMenuOpen.value = artifactExportMenuOpen.value = moreTabsMenuOpen.value = infoDrawerOpen.value = mobileSidebarOpen.value = false;
}

function syncLiveClockTicker() {
  const active = runDetail.value?.run.status === 'running' || runDetail.value?.run.status === 'queued';
  if (active && !liveClockTimer) { liveClockMs.value = Date.now(); liveClockTimer = setInterval(() => { liveClockMs.value = Date.now(); }, 1000); }
  else if (!active && liveClockTimer) { clearInterval(liveClockTimer); liveClockTimer = undefined; }
}
watch(() => runDetail.value?.run.status, syncLiveClockTicker, { immediate: true });
watch(() => pendingGate.value?.id ?? null, (next, prev) => {
  if (next && canWrite.value && next !== prev) activeTab.value = 'gate';
  else if (!next && activeTab.value === 'gate') activeTab.value = canCancel.value ? 'logs' : 'files';
}, { immediate: true });
watch([selectedProjectId, selectedRunId], () => { if (!requiresLogin.value) void refreshSelectedRun(); });

const onOnline = () => { browserOnline.value = true; showToast('网络已恢复，正在同步最新运行状态...'); void bootApp(); };
const onOffline = () => { browserOnline.value = false; sseConnected.value = false; };
onMounted(() => {
  applyThemePreference(themePreference.value);
  colorSchemeMedia = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
  colorSchemeMedia?.addEventListener?.('change', handleSystemThemeChange);
  window.addEventListener('online', onOnline); window.addEventListener('offline', onOffline);
  window.addEventListener('click', handleGlobalClick); window.addEventListener('keydown', handleGlobalKeydown);
  syncLiveClockTicker(); void bootApp();
});
onBeforeUnmount(() => {
  colorSchemeMedia?.removeEventListener?.('change', handleSystemThemeChange);
  window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline);
  window.removeEventListener('click', handleGlobalClick); window.removeEventListener('keydown', handleGlobalKeydown);
  unsubscribeSse?.(); clearTimeout(refreshTimer); clearTimeout(sidebarRefreshTimer);
  if (liveClockTimer) clearInterval(liveClockTimer);
});
</script>

<template>
  <div v-if="requiresLogin" class="min-h-dvh grid place-items-center p-6">
    <section class="surface-card rounded-3xl p-8 max-w-md w-full space-y-5">
      <div class="space-y-1">
        <div class="h-10 w-10 rounded-xl ff-btn-primary grid place-items-center mb-3" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z" /></svg>
        </div>
        <h1 class="text-xl font-bold tracking-tight">登录 ForgeFlow 团队云端平台</h1>
        <p class="text-xs text-[var(--text-muted)]">已启用团队多用户 RBAC 鉴权。请使用管理员分配的账号登录。</p>
      </div>
      <div v-if="loginError" class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-600 dark:text-rose-300">{{ loginError }}</div>
      <form class="space-y-3" @submit.prevent="handleTeamLogin">
        <input v-model="loginUsername" required autocomplete="username" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="用户名" class="ff-input text-sm" />
        <input v-model="loginPassword" type="password" required autocomplete="current-password" placeholder="密码" class="ff-input text-sm" />
        <button type="submit" class="w-full h-11 rounded-xl text-sm font-medium ff-btn-primary">登录团队空间</button>
      </form>
      <div v-if="!authState?.hasUsers" class="pt-2 border-t border-slate-500/15">
        <button type="button" class="text-xs text-blue-600 dark:text-blue-400 underline" @click="teamModalOpen = true">首次部署？点击初始化首位团队管理员</button>
      </div>
    </section>
    <DesignStudioModal :open="designStudioOpen" :project="selectedProject" :can-write="canWrite" :has-built-run="isAppCodeBuiltForPreview" :initial-tab="designStudioTab" @close="designStudioOpen = false" @saved="handleDesignStudioSaved" />
    <TeamAuthModal :open="teamModalOpen" :team-auth-active="Boolean(authState?.teamAuthActive)" :has-users="Boolean(authState?.hasUsers)" :requires-bootstrap-token="Boolean(authState?.requiresBootstrapToken)" :current-user="authState?.user ?? null" @close="teamModalOpen = false" @auth-changed="bootApp" />
  </div>

  <div v-else class="h-dvh overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
    <Transition name="ff-drawer">
      <div v-if="mobileSidebarOpen" class="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] lg:hidden" aria-hidden="true" @click="mobileSidebarOpen = false"></div>
    </Transition>

    <aside class="fixed inset-y-0 left-0 z-50 lg:static w-[264px] max-w-[82vw] lg:w-[236px] 2xl:w-[252px] shrink-0 h-full bg-[var(--bg-surface)] ff-hairline-r flex flex-col transition-transform duration-200 ease-out" :class="mobileSidebarOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full lg:translate-x-0'">
      <div class="shrink-0 px-3 pt-3 pb-2.5 space-y-2 ff-hairline-b">
        <div class="flex items-center justify-between gap-2 px-0.5">
          <button type="button" class="flex items-center gap-2 min-w-0 text-left ff-press" @click="selectedProjectId = null; mobileSidebarOpen = false">
            <span class="h-6 w-6 rounded-md ff-btn-primary grid place-items-center shrink-0" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z" /></svg>
            </span>
            <span class="text-[13px] font-semibold tracking-tight truncate">ForgeFlow</span>
          </button>
          <div class="flex items-center gap-1 shrink-0">
            <span class="h-6 w-6 grid place-items-center" :title="sseConnected ? '实时事件流已连接' : '实时事件流连接中'">
              <span class="relative flex h-1.5 w-1.5">
                <span v-if="sseConnected" class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60"></span>
                <span class="relative inline-flex rounded-full h-1.5 w-1.5" :class="sseConnected ? 'bg-emerald-500' : 'bg-zinc-400'"></span>
              </span>
            </span>
            <button type="button" :title="`外观主题：${themeLabel}（点击切换）`" :aria-label="`切换外观主题，当前：${themeLabel}`" class="ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center" @click="cycleThemePreference">
              <svg v-if="themePreference === 'dark'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>
              <svg v-else-if="themePreference === 'light'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" /></svg>
              <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8m-4-4v4" /></svg>
            </button>
            <button type="button" aria-label="关闭侧栏" class="lg:hidden ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center" @click="mobileSidebarOpen = false">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <button v-if="canWrite" type="button" class="flex-1 h-8 rounded-lg text-xs font-medium ff-btn-primary inline-flex items-center justify-center gap-1.5" @click="selectedProjectId ? (selectedProjectId = null, mobileSidebarOpen = false) : (modalOpen = true, mobileSidebarOpen = false)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            <span>新建项目</span>
          </button>
          <button type="button" title="打开全局命令面板 (⌘K)" aria-label="打开全局命令面板" class="h-8 px-2 rounded-lg text-[11px] ff-btn-ghost bg-black/[0.03] dark:bg-white/[0.04] inline-flex items-center gap-1 shrink-0" @click="commandPaletteOpen = true; mobileSidebarOpen = false">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <span class="ff-kbd">⌘K</span>
          </button>
        </div>
      </div>

      <div class="flex-1 min-h-0 flex flex-col px-2 py-2 gap-1.5 overflow-hidden">
        <div class="shrink-0 flex items-center justify-between gap-2 px-1.5">
          <span class="text-[11px] font-medium text-[var(--text-muted)]">项目</span>
          <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ filteredSidebarProjects.length }}<template v-if="projectSearchQuery.trim()">/{{ projects.length }}</template></span>
        </div>
        <input v-if="projects.length >= 4" v-model="projectSearchQuery" type="search" aria-label="筛选项目" placeholder="搜索项目…" class="ff-input !h-7 !py-0 !px-2 !text-[11px] shrink-0 mx-1" />
        <div v-if="!filteredSidebarProjects.length" class="px-2 py-6 text-center text-[11px] text-[var(--text-muted)] leading-relaxed">{{ projects.length === 0 ? '暂无项目，在右侧输入想法即可开始' : '无匹配项目' }}</div>
        <ul v-else class="flex-1 min-h-0 overflow-y-auto scroller space-y-0.5 pr-0.5">
          <li v-for="proj in filteredSidebarProjects" :key="proj.id">
            <div class="group relative rounded-lg px-2 py-2 cursor-pointer transition-[background-color] duration-150" :class="proj.id === selectedProjectId ? 'bg-black/[0.06] dark:bg-white/[0.08]' : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]'" @click="selectProject(proj)">
              <div class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="stageDotClass(proj.status)"></span>
                  <span class="text-xs truncate min-w-0" :class="proj.id === selectedProjectId ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]/90'" :title="proj.name">{{ proj.name }}</span>
                </div>
                <button v-if="canWrite" type="button" aria-label="删除项目" class="ff-hit-40 ff-press opacity-0 group-hover:opacity-100 focus-visible:opacity-100 h-5 w-5 rounded text-[10px] text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-[opacity,color] shrink-0 grid place-items-center" @click.stop="handleDeleteProject(proj)">✕</button>
              </div>
              <div class="mt-0.5 pl-3.5 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span class="truncate">{{ statusLabel(proj.status) }}</span>
                <span class="tabular-nums shrink-0 opacity-80">{{ formatTime(proj.updatedAt) }}</span>
              </div>
            </div>
          </li>
        </ul>
      </div>

      <div class="shrink-0 px-2.5 py-2 ff-hairline-t space-y-1">
        <div class="px-1.5 py-1 flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums" :title="`队列 ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2} · 沙箱 ${meta?.dockerAvailable ? 'Docker' : '本机'} · 浏览器 ${meta?.browserToolchain?.available ? 'CDP' : '契约'}`">
          <span class="inline-flex items-center gap-1.5"><span class="h-1.5 w-1.5 rounded-full" :class="meta?.browserToolchain?.available ? 'bg-emerald-500' : 'bg-zinc-400'"></span><span>{{ meta?.browserToolchain?.available ? 'CDP 就绪' : '契约模式' }}</span></span>
          <span>队列 {{ meta?.queue.activeCount ?? 0 }}/{{ meta?.queue.maxConcurrency ?? 2 }} · {{ meta?.dockerAvailable ? 'Docker' : '本机' }}</span>
        </div>
        <button v-if="isAdmin" type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="runnerModalOpen = true; mobileSidebarOpen = false">
          <span class="truncate">AI 模型引擎</span><span class="text-[10px] opacity-65">配置</span>
        </button>
        <button type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="teamModalOpen = true; mobileSidebarOpen = false">
          <span class="truncate">{{ meta?.currentUser.displayName ?? '本地管理员' }}</span><span class="text-[10px] opacity-65">{{ meta?.teamAuthActive ? meta.currentUser.role : '权限' }}</span>
        </button>
      </div>
    </aside>

    <main class="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
      <div v-if="!browserOnline || sseDisconnected" role="status" aria-live="polite" class="shrink-0 px-3 sm:px-4 py-1.5 bg-amber-500/12 ff-hairline-b flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200">
        <span class="truncate"><strong>{{ !browserOnline ? '离线状态' : '实时流重连中' }}：</strong>网络恢复后自动同步最新进度。</span>
        <button type="button" class="h-6 px-2.5 rounded-md font-medium bg-amber-600 text-white hover:bg-amber-500 shrink-0 text-[11px] ff-press" @click="bootApp">重连</button>
      </div>

      <Transition name="ff-toast">
        <div v-if="toastMessage" role="status" class="fixed bottom-4 right-4 z-50 rounded-xl px-3.5 py-2.5 text-xs font-medium surface-card shadow-xl flex items-center gap-2 cursor-pointer ff-press" @click="toastMessage = null">
          <span class="h-1.5 w-1.5 rounded-full bg-[var(--text-primary)] shrink-0" aria-hidden="true"></span><span>{{ toastMessage }}</span>
        </div>
      </Transition>

      <template v-if="!selectedProject">
        <header class="lg:hidden shrink-0 h-12 px-3 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between">
          <button type="button" aria-label="打开项目侧栏" class="ff-hit-40 ff-btn-ghost h-8 w-8 rounded-lg grid place-items-center" @click="mobileSidebarOpen = true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <span class="text-xs font-semibold">ForgeFlow</span>
          <button type="button" aria-label="打开命令面板" class="ff-hit-40 ff-btn-ghost h-8 px-2 rounded-lg text-[11px]" @click="commandPaletteOpen = true">⌘K</button>
        </header>
        <LaunchpadComposer :can-write="canWrite" :is-admin="isAdmin" :submitting="submitting" :runners="meta?.runners ?? []" :preferred-runner-id="preferredRunnerId" :docker-available="Boolean(meta?.dockerAvailable)" @submit="handleCreateProject" @open-advanced-modal="modalOpen = true" @open-runner-settings="runnerModalOpen = true" />
      </template>

      <template v-else>
        <header class="shrink-0 h-12 px-2.5 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <button type="button" aria-label="打开项目侧栏" class="lg:hidden ff-hit-40 ff-btn-ghost h-8 w-8 rounded-lg grid place-items-center shrink-0" @click="mobileSidebarOpen = true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>
            <h1 class="text-sm font-semibold tracking-tight whitespace-nowrap truncate min-w-0 flex-1 sm:flex-none sm:max-w-[260px]" :title="selectedProject.name">{{ selectedProject.name }}</h1>
            <span class="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] shrink-0">
              <span class="h-1.5 w-1.5 rounded-full" :class="stageDotClass(runDetail?.run.status ?? selectedProject.status)"></span>
              <span>{{ statusLabel(runDetail?.run.status ?? selectedProject.status) }}</span>
            </span>
            <span class="hidden md:inline-flex text-[11px] px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] font-mono shrink-0">{{ activeTerminalSpec.shortBadge }}</span>
            <button type="button" :aria-expanded="infoDrawerOpen" title="展开需求原文、技术栈选型与运行遥测" class="h-6 px-1.5 rounded-md text-[11px] ff-btn-ghost inline-flex items-center gap-1 shrink-0 tabular-nums" :class="infoDrawerOpen ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[var(--text-primary)]' : ''" @click="infoDrawerOpen = !infoDrawerOpen">
              <span>v{{ runDetail?.run.iterationNo ?? 1 }}</span><span class="text-[9px] opacity-70">{{ infoDrawerOpen ? '▴' : '▾' }}</span>
            </button>
          </div>

          <div class="flex items-center gap-1 shrink-0">
            <button v-if="canWrite" type="button" class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost" @click="showIterationBox = !showIterationBox">+ 迭代</button>

            <div v-if="selectedProject && (hasExportableDesign || canWrite)" ref="designExportMenuRef" class="relative hidden sm:block">
              <button type="button" aria-haspopup="menu" :aria-expanded="designExportMenuOpen" class="h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost inline-flex items-center gap-1" @click.stop="designExportMenuOpen = !designExportMenuOpen; artifactExportMenuOpen = moreTabsMenuOpen = false">
                <span>设计稿</span><span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
              </button>
              <Transition name="ff-menu">
                <div v-if="designExportMenuOpen" role="menu" aria-label="设计稿导出与编辑" class="absolute right-0 mt-1.5 w-60 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5">
                  <button v-if="canWrite" type="button" role="menuitem" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left" @click="openDesignStudio('prototype')">
                    <span>打开设计工作室…</span><span class="text-[10px] text-[var(--text-muted)]">编辑/导入</span>
                  </button>
                  <div v-if="canWrite && runDetail && hasExportableDesign" class="my-1 ff-hairline-t"></div>
                  <template v-if="runDetail && hasExportableDesign">
                    <a v-if="runDetail.hasDesignPrototype" role="menuitem" :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')" target="_blank" rel="noopener noreferrer" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>新窗口预览</span><span class="text-[10px] text-[var(--text-muted)]">↗</span></a>
                    <a v-if="runDetail.hasDesignPrototype" role="menuitem" :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '', true)" download class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>下载交互原型</span><span class="text-[10px] text-[var(--text-muted)]">.html</span></a>
                    <button v-if="canExportFigmaDesign" type="button" role="menuitem" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left" @click="handleCopyDesignToFigma(runDetail.run.id)"><span>复制至 Figma</span><span class="text-[10px] text-[var(--text-muted)]">⌘V</span></button>
                    <a v-if="canExportFigmaDesign" role="menuitem" :href="api.designFigmaSvgUrl(runDetail.run.id, { rev: runDetail.designSpec?.generatedAt ?? '', download: true })" download class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>导出 Figma 图层</span><span class="text-[10px] text-[var(--text-muted)]">.svg</span></a>
                    <a v-if="canExportFigmaDesign" role="menuitem" :href="api.designFigmaTokensUrl(runDetail.run.id, true)" download class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>导出 Variables</span><span class="text-[10px] text-[var(--text-muted)]">.json</span></a>
                  </template>
                </div>
              </Transition>
            </div>

            <div v-if="runDetail" ref="artifactExportMenuRef" class="relative hidden sm:block">
              <button type="button" aria-haspopup="menu" :aria-expanded="artifactExportMenuOpen" class="h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost inline-flex items-center gap-1" @click.stop="artifactExportMenuOpen = !artifactExportMenuOpen; designExportMenuOpen = moreTabsMenuOpen = false">
                <span>导出</span><span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
              </button>
              <Transition name="ff-menu">
                <div v-if="artifactExportMenuOpen" role="menu" aria-label="工程导出菜单" class="absolute right-0 mt-1.5 w-60 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5">
                  <a v-if="activeTerminalFormFactor !== 'api'" role="menuitem" :href="api.getTerminalExportUrl(runDetail.run.id)" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="artifactExportMenuOpen = false"><span>{{ isMobileTerminalPreview ? `${activeTerminalSpec.shortBadge} 工程包` : 'Vite 编译工程包' }}</span><span class="text-[10px] text-[var(--text-muted)]">.tar.gz</span></a>
                  <a role="menuitem" :href="api.getDownloadUrl(runDetail.run.id)" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="artifactExportMenuOpen = false"><span>完整工作区源码</span><span class="text-[10px] text-[var(--text-muted)]">.tar.gz</span></a>
                  <a role="menuitem" :href="api.getExportUrl(runDetail.run.id)" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="artifactExportMenuOpen = false"><span>审计与验收报告</span><span class="text-[10px] text-[var(--text-muted)]">.md</span></a>
                </div>
              </Transition>
            </div>

            <button v-if="canWrite" type="button" title="项目设置与技术栈" aria-label="项目设置" class="ff-hit-40 ff-btn-ghost h-7 w-7 rounded-md grid place-items-center" @click="settingsModalOpen = true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></svg>
            </button>

            <template v-if="canWrite">
              <button v-if="canResume" type="button" class="h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1" @click="handleResumeRun">断点续跑</button>
              <button v-else-if="canCancel" type="button" class="h-7 px-2.5 rounded-md text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/18 ff-press ml-1" @click="handleCancelRun">中止</button>
              <template v-else-if="runDetail">
                <a v-if="isAppCodeBuiltForPreview && runDetail.livePreview?.active" :href="runDetail.livePreview.previewUrl" target="_blank" rel="noopener noreferrer" class="inline-flex items-center h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1">预览 ↗</a>
                <button v-else-if="isAppCodeBuiltForPreview" type="button" :disabled="previewBusy" class="h-7 px-3 rounded-md text-xs font-medium ff-btn-primary disabled:opacity-50 ml-1" @click="handleStartPreview">{{ previewBusy ? '启动中…' : '启动预览' }}</button>
                <a v-else-if="runDetail.hasDesignPrototype" :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')" target="_blank" rel="noopener noreferrer" class="inline-flex items-center h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1">预览 ↗</a>
              </template>
            </template>
          </div>
        </header>

        <div v-if="infoDrawerOpen && runDetail" class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-elevated)]/60 text-xs flex flex-wrap items-start justify-between gap-3">
          <p class="m-0 text-[var(--text-primary)]/90 leading-relaxed max-w-3xl">{{ selectedProject.requirement }}</p>
          <div class="flex flex-wrap items-center gap-2 shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
            <select v-if="runDetail.runs.length > 1" v-model="selectedRunId" aria-label="切换历史迭代" class="ff-input !h-6 !py-0 !px-2 !text-[11px] !w-auto">
              <option v-for="r in runDetail.runs" :key="r.id" :value="r.id">v{{ r.iterationNo }} · {{ statusLabel(r.status) }}</option>
            </select>
            <span>耗时 <strong class="text-[var(--text-primary)] font-medium">{{ (runDetail.run.durationMs / 1000).toFixed(2) }}s</strong></span>
            <span>成本 <strong class="text-[var(--text-primary)] font-medium">${{ runDetail.run.estimatedCostUsd.toFixed(4) }}/${{ runDetail.run.maxBudgetUsd.toFixed(2) }}</strong></span>
            <span v-if="runDetail.qualityScorecard">质量 <strong class="text-[var(--text-primary)] font-medium">{{ runDetail.qualityScorecard.overallScore }}/100</strong></span>
            <button v-if="selectedProjectStackPlan" type="button" class="underline decoration-dotted hover:text-[var(--text-primary)]" @click="settingsModalOpen = true">{{ selectedProjectStackPlan.frontend.shortName }} · {{ selectedProjectStackPlan.backend.shortName }}</button>
            <button v-if="runDetail.livePreview?.active && canWrite" type="button" class="text-rose-600 dark:text-rose-400 hover:underline" @click="handleStopPreview">回收预览实例</button>
          </div>
        </div>

        <div v-if="showIterationBox && canWrite" class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-elevated)]/70 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <input id="change-req-input" v-model="iterationChangeRequest" type="text" :placeholder="`输入 v${(runDetail?.run.iterationNo ?? 1) + 1} 增量迭代需求，例如：新增 CSV 导出与优先级筛选…`" class="ff-input !h-8 !py-0 text-xs flex-1" @keydown.enter.prevent="handleStartIteration" />
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="h-8 px-2.5 rounded-md text-xs ff-btn-ghost" @click="showIterationBox = false">取消</button>
            <button type="button" class="h-8 px-3 rounded-md text-xs font-medium ff-btn-primary" @click="handleStartIteration">启动迭代</button>
          </div>
        </div>

        <div class="shrink-0 relative h-10 px-2.5 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-3">
          <div class="flex items-center h-full min-w-0 flex-1 xl:flex-none">
            <div role="tablist" aria-label="工作台视图" class="flex items-center gap-0.5 sm:gap-1 h-full overflow-x-auto scroller-x min-w-0">
              <button v-for="tab in primaryWorkspaceTabs" :key="tab.id" role="tab" :aria-selected="activeTab === tab.id" type="button" class="relative h-full px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors" :class="activeTab === tab.id ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="activeTab = tab.id">
                <span v-if="tab.accent === 'gate'" class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                <span>{{ tab.label }}</span>
                <span v-if="tab.count !== undefined" class="text-[10px] tabular-nums opacity-65">{{ tab.count }}</span>
                <span v-if="activeTab === tab.id" aria-hidden="true" class="absolute bottom-0 left-1.5 right-1.5 h-[2px] rounded-t-full bg-[var(--text-primary)]"></span>
              </button>
            </div>
            <div ref="moreTabsMenuRef" class="relative h-full flex items-center shrink-0">
              <button type="button" aria-haspopup="menu" :aria-expanded="moreTabsMenuOpen" class="relative h-full px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1 transition-colors" :class="activeSecondaryTab ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click.stop="moreTabsMenuOpen = !moreTabsMenuOpen; designExportMenuOpen = artifactExportMenuOpen = false">
                <span>{{ activeSecondaryTab ? activeSecondaryTab.label : '更多' }}</span><span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
                <span v-if="activeSecondaryTab" aria-hidden="true" class="absolute bottom-0 left-1.5 right-1.5 h-[2px] rounded-t-full bg-[var(--text-primary)]"></span>
              </button>
              <Transition name="ff-menu">
                <div v-if="moreTabsMenuOpen" role="menu" aria-label="更多工程视图" class="absolute right-0 sm:left-0 sm:right-auto top-full mt-1 w-52 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5">
                  <button v-for="tab in secondaryWorkspaceTabs" :key="tab.id" type="button" role="menuitem" class="w-full px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors text-left" :class="activeTab === tab.id ? 'bg-black/[0.06] dark:bg-white/[0.09] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'" @click="activeTab = tab.id; moreTabsMenuOpen = false">
                    <span>{{ tab.label }}</span><span v-if="tab.count !== undefined" class="text-[10px] tabular-nums opacity-70">{{ tab.count }}</span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>

          <nav aria-label="六阶段工程进度" class="hidden xl:flex items-center gap-0.5 shrink-0">
            <button v-for="stage in meta?.stages ?? []" :key="stage.id" type="button" :title="`S${stage.order} ${stage.label} · ${statusLabel(getStageRecord(stage.id)?.status ?? 'pending')}${getStageRecord(stage.id)?.commitSha ? ' · ' + getStageRecord(stage.id)?.commitSha?.slice(0, 7) : ''}`" class="h-6 px-2 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors ff-press" :class="getStageRecord(stage.id)?.status === 'waiting_gate' ? 'text-amber-700 dark:text-amber-300 bg-amber-500/12 font-medium' : getStageRecord(stage.id)?.status === 'running' ? 'text-blue-600 dark:text-blue-300 bg-blue-500/10 font-medium' : getStageRecord(stage.id)?.status === 'completed' ? 'text-[var(--text-primary)]/85 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]' : 'text-[var(--text-muted)]/65 hover:text-[var(--text-muted)]'" @click="handleStageCardClick(stage.id)">
              <span v-if="getStageRecord(stage.id)?.status === 'completed'" class="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold" aria-hidden="true">✓</span>
              <span v-else class="h-1.5 w-1.5 rounded-full shrink-0" :class="stageDotClass(getStageRecord(stage.id)?.status ?? 'pending')"></span>
              <span class="tabular-nums">{{ shortStageLabel(stage.order, stage.label) }}</span>
            </button>
          </nav>

          <div class="pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] overflow-hidden" aria-hidden="true">
            <div class="h-full w-full bg-[var(--text-primary)]/25 origin-left transition-transform duration-300 ease-out" :style="{ transform: `scaleX(${pipelineProgressRatio})` }"></div>
          </div>
        </div>

        <div v-if="canCancel && runDetail" role="status" aria-live="polite" class="shrink-0 h-8 px-3 sm:px-4 ff-hairline-b bg-blue-500/[0.06] flex items-center justify-between gap-2 text-[11px]">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <span class="relative flex h-1.5 w-1.5 shrink-0"><span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span><span class="relative inline-flex rounded-full h-1.5 w-1.5 bg-blue-500"></span></span>
            <span class="font-medium text-blue-700 dark:text-blue-300 shrink-0">{{ currentRunningStageLabel }}</span>
            <span class="font-mono text-[var(--text-muted)] truncate">{{ latestLiveActivityLine }}</span>
          </div>
          <button v-if="activeTab !== 'logs'" type="button" class="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0" @click="activeTab = 'logs'">查看日志 →</button>
        </div>

        <div v-if="pendingGate && canWrite && activeTab !== 'gate'" role="status" class="shrink-0 h-8 px-3 sm:px-4 ff-hairline-b bg-amber-500/[0.08] flex items-center justify-between gap-2 text-[11px]">
          <div class="flex items-center gap-2 min-w-0"><span class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span><span class="font-medium text-amber-800 dark:text-amber-200 truncate">{{ pendingGate.title }}</span></div>
          <button type="button" class="font-medium text-amber-800 dark:text-amber-200 hover:underline shrink-0" @click="activeTab = 'gate'">回到审阅 →</button>
        </div>

        <div v-if="runDetail?.run.errorMessage" class="shrink-0 px-3 sm:px-4 py-2 ff-hairline-b bg-rose-500/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
          <div class="min-w-0 flex-1"><strong>运行异常：</strong> {{ runDetail.run.errorMessage }}<span v-if="selectedProjectRunnerInfo && !selectedProjectRunnerInfo.available" class="ml-1 opacity-85">（{{ selectedProjectRunnerInfo.name }} 未就绪）</span></div>
          <div v-if="canWrite && runDetail.run.status === 'failed'" class="flex items-center gap-1.5 shrink-0">
            <button v-if="selectedProjectRunnerInfo?.available" type="button" :disabled="actionBusy" class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50" @click="handleResumeRun">重试续跑</button>
            <button v-else-if="alternateReadyRealRunner" type="button" :disabled="actionBusy" class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50" @click="handleSwitchRunnerAndResume(alternateReadyRealRunner.id)">切换 {{ alternateReadyRealRunner.name }}</button>
            <button v-if="isAdmin" type="button" class="h-6 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="runnerModalOpen = true">配置模型</button>
          </div>
        </div>

        <section class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]">
          <div class="flex-1 min-h-0 overflow-hidden flex flex-col">
            <div v-if="activeTab === 'gate' && pendingGate && canWrite" class="flex-1 min-h-0 flex flex-col overflow-hidden">
              <GateBanner :gate="pendingGate" :busy="gateBusy" :preview-busy="previewBusy" :run-id="runDetail?.run.id" :terminal-form-factor="activeTerminalFormFactor" :design-spec="runDetail?.designSpec" :has-design-prototype="runDetail?.hasDesignPrototype" :design-refs="runDetail?.designRefs" :gate-digest="runDetail?.gateDigest" :live-preview="runDetail?.livePreview" :available-aesthetic-elements="meta?.designCatalog?.aestheticElements" :available-motion-presets="meta?.designCatalog?.motionPresets" :available-topologies="meta?.designCatalog?.topologies" @resolve="handleResolveGate" @start-preview="handleStartPreview" @open-design-studio="openDesignStudio($event ?? 'prototype')" @update-design="handleUpdateDesignComposition" />
            </div>

            <CodeExplorerPane v-else-if="activeTab === 'files'" :run-detail="runDetail" :project-id="selectedProject?.id ?? null" :selected-file-path="selectedFilePath" :file-content="fileContent" :file-loading="fileLoading" :can-write="canWrite" :preview-design-proto="previewDesignProto" :preview-markdown="previewMarkdown" :is-design-prototype-file="isDesignPrototypeFile" :is-design-figma-svg-file="isDesignFigmaSvgFile" :is-design-tokens-file="isDesignTokensFile" :is-markdown-file="isMarkdownFile" :is-mobile-terminal-preview="isMobileTerminalPreview" :active-terminal-spec="activeTerminalSpec" :markdown-blocks="markdownBlocks" @select-file="openWorkspaceFile" @update:preview-design-proto="previewDesignProto = $event" @update:preview-markdown="previewMarkdown = $event" @copy-figma="handleCopyDesignToFigma" @open-design-studio="openDesignStudio" />

            <LiveActivityPane v-else-if="activeTab === 'logs'" :sections="mergedLogSections" :run-id="runDetail?.run.id ?? null" :can-cancel="canCancel && runDetail?.run.status === 'running'" :live-elapsed-label="mergedLogSections.length ? formatSectionElapsed(mergedLogSections.at(-1)!.timestamp) : '0s'" :format-stage-label="formatLogStageLabel" :format-source-label="formatLogSourceLabel" :format-time="formatTime" :summarize-running-section="activeSectionStatusHint" @open-audit="activeTab = 'audit'" @clear-logs="liveLogs = []" />

            <div v-else-if="activeTab === 'quality'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5"><div class="max-w-5xl mx-auto"><QualityVerificationPanel :run-detail="runDetail" /></div></div>

            <div v-else-if="activeTab === 'ops'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
              <div class="max-w-5xl mx-auto">
                <OpsPanel :selected-project="selectedProject" :run-detail="runDetail" :can-write="canWrite" :action-busy="actionBusy" @open-settings="settingsModalOpen = true" @probe-production="handleProbeProduction" @instant-rollback="handleInstantRollback" @add-flag="handleAddFlag" @toggle-flag="handleToggleFlag" @delete-flag="handleDeleteFlag" @add-lesson="handleAddLesson" @delete-lesson="handleDeleteLesson" @report-incident="handleReportIncident" @start-hotfix="handleStartHotfix" @resolve-incident="handleResolveIncident" />
              </div>
            </div>

            <div v-else-if="activeTab === 'repairs'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
              <div class="max-w-4xl mx-auto space-y-4">
                <div v-if="!runDetail?.repairs.length" class="py-16 text-center text-xs text-[var(--text-muted)]">当前运行尚未触发 Bug 自愈修复循环。</div>
                <article v-for="r in runDetail?.repairs ?? []" :key="r.id" class="rounded-xl surface-subtle overflow-hidden">
                  <div class="px-4 py-3 ff-hairline-b flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div class="flex flex-wrap items-center gap-2"><span class="font-mono font-semibold">{{ r.sliceId }} · #{{ r.attemptNo }}</span><span class="font-mono text-[11px] text-[var(--text-muted)]">{{ r.gateLayer }}</span><span v-if="r.errorFingerprint" class="font-mono text-[10px] text-[var(--text-muted)]">fp:{{ r.errorFingerprint }}</span><span class="text-[11px] text-[var(--text-muted)]">· {{ verdictLabel(r.loopVerdict) }}</span></div>
                    <span class="inline-flex items-center gap-1.5 text-[11px] font-medium" :class="r.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'"><span class="h-1.5 w-1.5 rounded-full" :class="r.passed ? 'bg-emerald-500' : 'bg-rose-500'"></span>{{ r.passed ? '回归通过' : '未通过' }}</span>
                  </div>
                  <div class="p-4 space-y-3">
                    <div class="text-xs leading-relaxed"><span class="font-medium">根因诊断：</span><span class="text-[var(--text-muted)]">{{ r.rootCause }}</span></div>
                    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      <div class="rounded-lg bg-zinc-950 text-rose-200 p-3 ff-img-outline"><div class="text-[10px] font-mono uppercase tracking-wider text-rose-400 mb-1.5">Error Trace</div><pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller scroller-dark m-0">{{ r.errorSummary }}</pre></div>
                      <div class="rounded-lg bg-zinc-950 text-emerald-200 p-3 ff-img-outline"><div class="text-[10px] font-mono uppercase tracking-wider text-emerald-400 mb-1.5">Patch Diff</div><pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller scroller-dark m-0">{{ r.gitDiff }}</pre></div>
                    </div>
                  </div>
                </article>
              </div>
            </div>

            <div v-else-if="activeTab === 'audit'" class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
              <div class="flex-1 min-h-0 flex flex-col overflow-hidden lg:ff-hairline-r">
                <div class="shrink-0 h-11 px-4 ff-hairline-b flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div class="flex items-center gap-2">
                    <label for="stage-filter" class="text-[var(--text-muted)]">阶段</label>
                    <select id="stage-filter" v-model="eventFilterStage" class="ff-input !h-7 !py-0 !text-xs !w-auto">
                      <option value="ALL">全部阶段</option>
                      <option v-for="s in meta?.stages ?? []" :key="s.id" :value="s.id">S{{ s.order }} {{ s.label }}</option>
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
                      <div class="flex items-center gap-2"><span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ ev.stageId ?? 'SYSTEM' }}</span><span class="font-medium">{{ ev.actor }}</span><span class="text-[var(--text-muted)] font-mono text-[10px]">{{ ev.eventType }}</span></div>
                      <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ formatTime(ev.createdAt) }}</span>
                    </div>
                    <div class="text-xs text-[var(--text-primary)]/85 leading-snug">{{ ev.message }}</div>
                  </li>
                </ol>
              </div>
              <div class="w-full lg:w-[320px] xl:w-[360px] shrink-0 max-h-60 lg:max-h-none flex flex-col overflow-hidden ff-hairline-t lg:border-t-0">
                <div class="shrink-0 h-11 px-4 ff-hairline-b flex items-center justify-between text-xs"><span class="font-medium">Git 提交留痕</span><span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ runDetail?.gitCommits.length ?? 0 }}</span></div>
                <ul class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
                  <li v-for="c in runDetail?.gitCommits ?? []" :key="c.sha" class="px-4 py-2.5 text-xs space-y-0.5">
                    <div class="flex items-center justify-between gap-2"><span class="font-mono text-[11px] font-medium text-[var(--text-primary)]">{{ c.shortSha }}</span><span class="text-[10px] text-[var(--text-muted)] tabular-nums">{{ formatTime(c.date) }}</span></div>
                    <div class="text-[11px] text-[var(--text-muted)] leading-snug">{{ c.message }}</div>
                  </li>
                </ul>
              </div>
            </div>

            <div v-else-if="activeTab === 'secrets'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-6">
              <div class="max-w-3xl mx-auto space-y-6">
                <div v-if="canWrite" class="space-y-3 pb-5 ff-hairline-b">
                  <div><h2 class="text-sm font-semibold">隔离环境变量与密钥 (.env.local)</h2><p class="m-0 text-xs text-[var(--text-muted)] mt-0.5">权限 0600 且自动忽略提交；不回显明文、不入库、日志自动脱敏。</p></div>
                  <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input v-model="newSecretKey" type="text" placeholder="KEY（如 DATABASE_URL）" aria-label="环境变量名" class="ff-input !h-9 text-xs font-mono sm:col-span-4" />
                    <input v-model="newSecretValue" type="password" placeholder="密钥明文值" aria-label="环境变量值" class="ff-input !h-9 text-xs sm:col-span-6" />
                    <button type="button" class="h-9 rounded-lg text-xs font-medium ff-btn-primary sm:col-span-2" @click="handleSaveSecret">保存</button>
                  </div>
                </div>
                <ul v-if="runDetail?.secretKeys.length" class="divide-y divide-[var(--hairline)] rounded-xl surface-subtle overflow-hidden">
                  <li v-for="k in runDetail.secretKeys" :key="k" class="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div class="flex items-center gap-3"><span class="font-mono font-medium">{{ k }}</span><span class="font-mono text-[var(--text-muted)]">••••••••••••</span></div>
                    <button v-if="canWrite" type="button" class="h-7 px-2.5 rounded-md text-xs text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 ff-press" @click="handleDeleteSecret(k)">删除</button>
                  </li>
                </ul>
                <div v-else class="text-xs text-[var(--text-muted)]">当前项目尚未配置隔离密钥。</div>
              </div>
            </div>

            <div v-else class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-6">
              <div class="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-4">
                <article v-for="p in meta?.profiles ?? []" :key="p.id" class="rounded-xl surface-subtle p-4 space-y-3">
                  <div class="flex items-center justify-between gap-2"><h3 class="text-sm font-semibold">{{ p.name }}</h3><span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ p.id }}</span></div>
                  <p class="m-0 text-xs text-[var(--text-muted)] leading-relaxed">{{ p.tagline }}</p>
                  <div class="flex flex-wrap gap-1.5"><span v-for="tech in p.stack" :key="tech" class="text-[10px] px-2 py-0.5 rounded-md bg-[var(--bg-surface)] text-[var(--text-muted)]">{{ tech }}</span></div>
                  <ul class="space-y-1 font-mono text-[11px] pt-2.5 ff-hairline-t">
                    <li v-for="(cmd, key) in p.commands" :key="key" class="flex gap-2"><span class="text-[var(--text-primary)]/80 w-20 shrink-0">{{ key }}</span><span class="truncate text-[var(--text-muted)]" :title="cmd">{{ cmd }}</span></li>
                  </ul>
                </article>
              </div>
            </div>
          </div>
        </section>
      </template>
    </main>

    <CreateProjectModal :open="modalOpen" :profiles="meta?.profiles ?? []" :runners="meta?.runners ?? []" :preferred-runner-id="preferredRunnerId" :mobile-test-targets="meta?.mobileTestTargets ?? []" :deploy-targets="meta?.deployTargets ?? []" :docker-available="Boolean(meta?.dockerAvailable)" :submitting="submitting" @close="modalOpen = false" @open-runner-settings="runnerModalOpen = true" @submit="handleCreateProject" />
    <RunnerSettingsModal :open="runnerModalOpen" @close="runnerModalOpen = false" @updated="handleRunnersUpdated" />
    <ProjectSettingsModal :open="settingsModalOpen" :project="selectedProject" :runners="meta?.runners ?? []" :mobile-test-targets="meta?.mobileTestTargets ?? []" :deploy-targets="meta?.deployTargets ?? []" :docker-available="Boolean(meta?.dockerAvailable)" :saving="settingsSaving" @close="settingsModalOpen = false" @save="handleSaveProjectSettings" />
    <DesignStudioModal :open="designStudioOpen" :project="selectedProject" :can-write="canWrite" :has-built-run="isAppCodeBuiltForPreview" :initial-tab="designStudioTab" @close="designStudioOpen = false" @saved="handleDesignStudioSaved" />
    <TeamAuthModal :open="teamModalOpen" :team-auth-active="Boolean(authState?.teamAuthActive)" :has-users="Boolean(authState?.hasUsers)" :requires-bootstrap-token="Boolean(authState?.requiresBootstrapToken)" :current-user="meta?.currentUser ?? authState?.user ?? null" @close="teamModalOpen = false" @auth-changed="bootApp" />
    <CommandPaletteModal :open="commandPaletteOpen" :projects="projects" :selected-project-id="selectedProjectId" :can-write="canWrite" :is-admin="isAdmin" :has-active-project="Boolean(selectedProject)" :theme-label="themeLabel" @close="commandPaletteOpen = false" @select-project="selectProject" @create-project="modalOpen = true" @open-runners="runnerModalOpen = true" @open-settings="settingsModalOpen = true" @open-design-studio="openDesignStudio('prototype')" @open-team="teamModalOpen = true" @switch-tab="(t) => (activeTab = t)" @toggle-theme="cycleThemePreference" />
    <ConfirmDialog :open="confirmDialogState.open" :title="confirmDialogState.title" :message="confirmDialogState.message" :confirm-label="confirmDialogState.confirmLabel" :danger="confirmDialogState.danger" @confirm="settleConfirmDialog(true)" @cancel="settleConfirmDialog(false)" />
  </div>
</template>
