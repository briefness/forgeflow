<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  CreateProjectInput,
  GateAction,
  IncidentSeverity,
  LiveLogEntry,
  ProjectRecord,
  RunDetail,
  StageId,
  UpdateProjectInput,
} from '../../src/core/types.js';
import type { AuthStatePayload, MetaPayload } from './lib/api.js';
import { api } from './lib/api.js';
import { parseMarkdownBlocks } from './lib/markdown.js';
import CreateProjectModal from './components/CreateProjectModal.vue';
import GateBanner from './components/GateBanner.vue';
import ProjectSettingsModal from './components/ProjectSettingsModal.vue';
import TeamAuthModal from './components/TeamAuthModal.vue';

type ActiveTab = 'files' | 'logs' | 'quality' | 'ops' | 'repairs' | 'audit' | 'secrets' | 'profiles';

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

const liveLogs = ref<LiveLogEntry[]>([]);
const settingsModalOpen = ref(false);
const settingsSaving = ref(false);

const replayStep = ref<number>(0);
const eventFilterStage = ref<string>('ALL');

const modalOpen = ref(false);
const submitting = ref(false);
const gateBusy = ref(false);
const actionBusy = ref(false);
const toastMessage = ref<string | null>(null);
const sseConnected = ref(false);
const browserOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true);

const showIterationBox = ref(false);
const iterationChangeRequest = ref('');
const newSecretKey = ref('');
const newSecretValue = ref('');

const selectedRollbackTag = ref('');
const rollbackReason = ref('');
const incidentTitle = ref('');
const incidentSeverity = ref<IncidentSeverity>('critical');
const incidentDetail = ref('');
const incidentAutoRollback = ref(true);

const previewBusy = ref(false);
const newFlagKey = ref('');
const newFlagDesc = ref('');
const newLessonTitle = ref('');
const newLessonRule = ref('');

let unsubscribeSse: (() => void) | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

const requiresLogin = computed(
  () => Boolean(authState.value?.teamAuthActive && !authState.value?.user)
);

const canWrite = computed(() => {
  const role = meta.value?.currentUser.role ?? authState.value?.user?.role;
  return role === 'admin' || role === 'developer';
});

const selectedProject = computed(
  () => projects.value.find((p) => p.id === selectedProjectId.value) ?? null
);

const pendingGate = computed(
  () => runDetail.value?.gates.find((g) => g.status === 'pending') ?? null
);

const canResume = computed(() =>
  ['interrupted', 'failed', 'cancelled'].includes(runDetail.value?.run.status ?? '')
);

const canCancel = computed(() =>
  ['running', 'queued'].includes(runDetail.value?.run.status ?? '')
);

const isMarkdownFile = computed(() =>
  Boolean(selectedFilePath.value && selectedFilePath.value.toLowerCase().endsWith('.md'))
);

const openIncidentCount = computed(
  () => (runDetail.value?.incidents ?? []).filter((i) => i.status !== 'resolved').length
);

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
  await refreshSelectedRun();

  unsubscribeSse = api.subscribeEvents(
    (event) => {
      sseConnected.value = true;
      if (event.type === 'log_chunk') {
        const entry = event.data.entry as LiveLogEntry | undefined;
        if (entry && entry.runId === (selectedRunId.value ?? runDetail.value?.run.id)) {
          liveLogs.value = [...liveLogs.value.slice(-299), entry];
        }
        return;
      }
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void refreshProjectsAndRun();
      }, 120);
    },
    (connected, reconnected) => {
      sseConnected.value = connected;
      if (reconnected) {
        showToast('实时连接已恢复，已自动同步最新流水线状态');
        void refreshProjectsAndRun();
      }
    }
  );
  sseConnected.value = true;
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

async function refreshProjectsAndRun() {
  if (requiresLogin.value) return;
  const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
  meta.value = m;
  projects.value = p.projects;
  const proj = p.projects.find((item) => item.id === selectedProjectId.value);
  if (proj && !selectedRunId.value) {
    selectedRunId.value = proj.latestRunId;
  }
  await refreshSelectedRun();
}

async function refreshSelectedRun() {
  const proj = selectedProject.value;
  const targetRunId = selectedRunId.value ?? proj?.latestRunId ?? null;
  if (!targetRunId) {
    runDetail.value = null;
    selectedFilePath.value = null;
    fileContent.value = '';
    return;
  }
  const [detail, logsRes] = await Promise.all([
    api.getRunDetail(targetRunId),
    api.getRunLogs(targetRunId).catch(() => ({ logs: [] as LiveLogEntry[] })),
  ]);
  runDetail.value = detail;
  liveLogs.value = logsRes.logs;
  replayStep.value = detail.events.length;

  if (detail.workspaceFiles.length > 0) {
    const exists = detail.workspaceFiles.some((f) => f.path === selectedFilePath.value);
    const nextFile = exists ? selectedFilePath.value! : detail.workspaceFiles[0]!.path;
    await openWorkspaceFile(nextFile);
  } else {
    selectedFilePath.value = null;
    fileContent.value = '';
  }
}

async function openWorkspaceFile(relPath: string) {
  if (!runDetail.value) return;
  selectedFilePath.value = relPath;
  fileLoading.value = true;
  try {
    const res = await api.getWorkspaceFile(runDetail.value.run.id, relPath);
    fileContent.value = res.content;
  } catch (err) {
    fileContent.value = err instanceof Error ? err.message : '读取失败';
  } finally {
    fileLoading.value = false;
  }
}

async function handleCreateProject(payload: CreateProjectInput & { autoStart: boolean }) {
  submitting.value = true;
  try {
    const { project, run } = await api.createProject(payload);
    modalOpen.value = false;
    await refreshProjectsAndRun();
    selectedProjectId.value = project.id;
    selectedRunId.value = run?.id ?? project.latestRunId;
    await refreshSelectedRun();
    showToast(`项目「${project.name}」已创建并进入调度队列`);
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
    selectedRunId.value = run.id;
    iterationChangeRequest.value = '';
    showIterationBox.value = false;
    await refreshProjectsAndRun();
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
  await api.deleteSecret(selectedProject.value.id, key);
  await refreshSelectedRun();
  showToast(`已删除环境变量 ${key}`);
}

async function handleSaveProjectSettings(patch: UpdateProjectInput) {
  if (!selectedProject.value) return;
  settingsSaving.value = true;
  try {
    await api.updateProject(selectedProject.value.id, patch);
    settingsModalOpen.value = false;
    await refreshProjectsAndRun();
    showToast('项目运行策略已更新');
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

async function handleInstantRollback(targetTag?: string, incidentId?: string) {
  if (!selectedProject.value || actionBusy.value) return;
  actionBusy.value = true;
  try {
    const res = await api.rollbackProject(selectedProject.value.id, {
      targetTag: targetTag || selectedRollbackTag.value || undefined,
      reason: rollbackReason.value.trim() || undefined,
      incidentId,
    });
    rollbackReason.value = '';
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

async function handleReportIncident() {
  if (!selectedProject.value || !incidentTitle.value.trim() || actionBusy.value) return;
  actionBusy.value = true;
  try {
    const res = await api.reportIncident(selectedProject.value.id, {
      title: incidentTitle.value.trim(),
      errorDetail: incidentDetail.value.trim() || incidentTitle.value.trim(),
      severity: incidentSeverity.value,
      autoRollback: incidentAutoRollback.value,
    });
    incidentTitle.value = '';
    incidentDetail.value = '';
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

async function handleAddFlag() {
  if (!selectedProject.value || !newFlagKey.value.trim()) return;
  actionBusy.value = true;
  try {
    await api.upsertFlag(selectedProject.value.id, {
      key: newFlagKey.value.trim(),
      enabled: true,
      rolloutPercent: 100,
      description: newFlagDesc.value.trim(),
    });
    newFlagKey.value = '';
    newFlagDesc.value = '';
    await refreshSelectedRun();
    showToast('特性开关已保存（自动注入构建与发布环境）');
  } catch (err) {
    showToast(err instanceof Error ? err.message : '保存特性开关失败');
  } finally {
    actionBusy.value = false;
  }
}

async function handleToggleFlag(key: string, nextEnabled: boolean, description: string) {
  if (!selectedProject.value) return;
  actionBusy.value = true;
  try {
    await api.upsertFlag(selectedProject.value.id, {
      key,
      enabled: nextEnabled,
      rolloutPercent: nextEnabled ? 100 : 0,
      description,
    });
    await refreshSelectedRun();
    showToast(`特性开关 ${key} 已${nextEnabled ? '开启' : '秒级熔断关闭'}`);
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

async function handleAddLesson() {
  if (!selectedProject.value || !newLessonTitle.value.trim() || !newLessonRule.value.trim()) return;
  actionBusy.value = true;
  try {
    await api.addLesson(selectedProject.value.id, {
      category: 'manual',
      title: newLessonTitle.value.trim(),
      rule: newLessonRule.value.trim(),
    });
    newLessonTitle.value = '';
    newLessonRule.value = '';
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

function incidentStatusLabel(status: string): string {
  const map: Record<string, string> = {
    open: '待处理',
    rolled_back: '已回滚止损',
    hotfix_running: 'AI 热修中',
    resolved: '已闭环解决',
  };
  return map[status] ?? status;
}

async function handleDeleteProject(project: ProjectRecord) {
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
    revert_regression: '回归倒退已回滚',
  };
  return map[verdict] ?? verdict;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
}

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
  void bootApp();
});

onBeforeUnmount(() => {
  window.removeEventListener('online', handleWindowOnline);
  window.removeEventListener('offline', handleWindowOffline);
  unsubscribeSse?.();
  clearTimeout(refreshTimer);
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

    <TeamAuthModal
      :open="teamModalOpen"
      :team-auth-active="Boolean(authState?.teamAuthActive)"
      :has-users="Boolean(authState?.hasUsers)"
      :current-user="authState?.user ?? null"
      @close="teamModalOpen = false"
      @auth-changed="bootApp"
    />
  </div>

  <!-- Main Authenticated Dashboard -->
  <div v-else class="min-h-dvh flex flex-col lg:flex-row">
    <!-- Left Sidebar -->
    <aside
      class="w-full lg:w-80 shrink-0 surface-card lg:min-h-dvh flex flex-col justify-between p-4 gap-4"
    >
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-2 px-1">
          <div class="flex items-center gap-2.5">
            <div class="h-9 w-9 rounded-xl bg-blue-600 text-white font-bold grid place-items-center text-sm shadow-sm">
              FF
            </div>
            <div>
              <div class="font-semibold tracking-tight leading-tight">ForgeFlow</div>
              <div class="text-[11px] text-[var(--text-muted)]">团队云端全自动研发平台</div>
            </div>
          </div>
          <span class="inline-flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-full surface-subtle">
            <span class="h-2 w-2 rounded-full" :class="sseConnected ? 'bg-emerald-500' : 'bg-slate-400'"></span>
            SSE
          </span>
        </div>

        <button
          v-if="canWrite"
          type="button"
          class="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold active:scale-[0.96] transition-[transform,background-color] duration-150 shadow-sm"
          @click="modalOpen = true"
        >
          + 提交新需求
        </button>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between px-1">
            <span class="text-xs font-medium text-[var(--text-muted)]">项目列表</span>
            <span class="text-xs text-[var(--text-muted)] tabular-nums">{{ projects.length }}</span>
          </div>

          <div
            v-if="projects.length === 0"
            class="rounded-2xl surface-subtle p-4 text-center text-xs text-[var(--text-muted)]"
          >
            还没有项目。点击上方按钮提交一个网站、移动 App 或后端服务需求即可开始。
          </div>

          <ul v-else class="space-y-2 scroller max-h-[38dvh] overflow-y-auto pr-0.5">
            <li v-for="proj in projects" :key="proj.id">
              <div
                class="group rounded-2xl p-3 cursor-pointer transition-[background-color,box-shadow] duration-150"
                :class="
                  proj.id === selectedProjectId
                    ? 'bg-blue-500/12 ring-1 ring-blue-500/40'
                    : 'surface-subtle hover:bg-slate-500/10'
                "
                @click="selectProject(proj)"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="font-medium text-sm truncate">{{ proj.name }}</div>
                    <div class="text-[11px] text-[var(--text-muted)] mt-0.5 flex items-center gap-1.5">
                      <span>{{ proj.resolvedProfileId ?? proj.requestedProfileId }}</span>
                      <span>·</span>
                      <span>{{ proj.sandboxMode }}</span>
                    </div>
                  </div>
                  <button
                    v-if="canWrite"
                    type="button"
                    aria-label="删除项目记录"
                    class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 h-7 w-7 rounded-lg text-xs text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-[opacity,color]"
                    @click.stop="handleDeleteProject(proj)"
                  >
                    ✕
                  </button>
                </div>
                <div class="mt-2 flex items-center justify-between gap-2">
                  <span
                    class="text-[11px] px-2 py-0.5 rounded-md font-medium"
                    :class="statusBadgeClass(proj.status)"
                  >
                    {{ statusLabel(proj.status) }}
                  </span>
                  <span class="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {{ formatTime(proj.updatedAt) }}
                  </span>
                </div>
              </div>
            </li>
          </ul>
        </div>
      </div>

      <!-- Cloud Status + Team Identity Footer -->
      <div class="space-y-2.5">
        <div class="surface-subtle rounded-2xl p-3.5 space-y-1.5 text-xs tabular-nums">
          <div class="flex items-center justify-between">
            <span class="font-semibold">云端调度队列</span>
            <span class="font-mono text-[11px] text-[var(--text-muted)]">
              运行 {{ meta?.queue.activeCount ?? 0 }}/{{ meta?.queue.maxConcurrency ?? 2 }} · 排队 {{ meta?.queue.queuedCount ?? 0 }}
            </span>
          </div>
          <div class="flex items-center justify-between">
            <span class="text-[var(--text-muted)]">Docker 断网沙箱</span>
            <span
              class="px-1.5 py-0.5 rounded text-[10px] font-medium"
              :class="
                meta?.dockerAvailable
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{ meta?.dockerAvailable ? '就绪' : '未运行' }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-[var(--text-muted)] shrink-0">Web 真实浏览器</span>
            <span
              class="px-1.5 py-0.5 rounded text-[10px] font-medium truncate"
              :title="meta?.browserToolchain?.summary"
              :class="
                meta?.browserToolchain?.available
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{ meta?.browserToolchain?.available ? 'Chrome CDP 就绪' : '契约模式' }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-[var(--text-muted)] shrink-0">移动端真机/模拟器</span>
            <span
              class="px-1.5 py-0.5 rounded text-[10px] font-medium truncate"
              :title="meta?.mobileToolchain?.bootedDeviceSummary"
              :class="
                meta?.mobileToolchain?.iosSimulatorBooted || meta?.mobileToolchain?.androidDeviceConnected
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{
                meta?.mobileToolchain?.iosSimulatorBooted || meta?.mobileToolchain?.androidDeviceConnected
                  ? (meta.mobileToolchain.maestroAvailable ? '真机+Maestro就绪' : '设备在线')
                  : '云端契约模式'
              }}
            </span>
          </div>
        </div>

        <button
          type="button"
          class="w-full surface-subtle hover:bg-slate-500/15 rounded-2xl p-3 flex items-center justify-between gap-2 text-left transition-[background-color]"
          @click="teamModalOpen = true"
        >
          <div class="min-w-0">
            <div class="text-xs font-semibold truncate">
              {{ meta?.currentUser.displayName ?? '本地管理员' }}
            </div>
            <div class="text-[11px] text-[var(--text-muted)]">
              {{ meta?.teamAuthActive ? `团队模式 · ${meta.currentUser.role}` : '本地模式 · 点击启用团队 RBAC' }}
            </div>
          </div>
          <span class="text-xs text-blue-600 dark:text-blue-400 shrink-0">管理</span>
        </button>
      </div>
    </aside>

    <!-- Main Workspace -->
    <main class="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 space-y-6">
      <!-- Offline / Weak-Network Reconnection Banner -->
      <div
        v-if="!browserOnline || !sseConnected"
        role="status"
        aria-live="polite"
        class="rounded-2xl px-4 py-3 bg-amber-500/15 ring-1 ring-amber-500/35 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200"
      >
        <span>
          <strong>{{ !browserOnline ? '当前处于离线断网状态' : '实时事件流连接中断（弱网重连中）' }}：</strong>
          网络恢复后将自动补拉最新阶段、审批卡点与审计日志。
        </span>
        <button
          type="button"
          class="h-8 px-3 rounded-lg font-semibold bg-amber-600 text-white hover:bg-amber-500"
          @click="bootApp"
        >
          立即重连同步
        </button>
      </div>

      <div
        v-if="toastMessage"
        role="status"
        class="fixed bottom-5 right-5 z-40 rounded-xl px-4 py-2.5 text-sm font-medium surface-card ring-1 ring-blue-500/35"
      >
        {{ toastMessage }}
      </div>

      <section
        v-if="!selectedProject"
        class="surface-card rounded-3xl p-8 sm:p-10 max-w-3xl mx-auto mt-6 space-y-6"
      >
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
          class="h-11 px-6 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold active:scale-[0.96] transition-[transform,background-color] duration-150"
          @click="modalOpen = true"
        >
          立即创建第一个项目并进入调度队列
        </button>
      </section>

      <template v-else>
        <header class="surface-card rounded-3xl p-5 sm:p-6 space-y-4">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="space-y-1.5 min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-xl sm:text-2xl font-bold tracking-tight">
                  {{ selectedProject.name }}
                </h1>
                <span
                  class="text-xs px-2.5 py-0.5 rounded-full font-medium"
                  :class="statusBadgeClass(runDetail?.run.status ?? selectedProject.status)"
                >
                  {{ statusLabel(runDetail?.run.status ?? selectedProject.status) }}
                </span>
                <span class="text-xs px-2.5 py-0.5 rounded-full surface-subtle font-mono">
                  {{ selectedProject.resolvedProfileId ?? selectedProject.requestedProfileId }} · {{ selectedProject.sandboxMode }}
                </span>
                <span
                  v-if="runDetail?.run.releaseTag"
                  class="text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono"
                >
                  {{ runDetail.run.releaseTag }}
                </span>
              </div>
              <p class="text-sm text-[var(--text-muted)]">{{ selectedProject.requirement }}</p>
              <p
                v-if="runDetail?.run.changeRequest"
                class="text-xs px-3 py-1.5 rounded-xl bg-blue-500/10 text-blue-700 dark:text-blue-300"
              >
                <strong>v{{ runDetail.run.iterationNo }} 迭代变更：</strong> {{ runDetail.run.changeRequest }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <select
                v-if="(runDetail?.runs.length ?? 0) > 1"
                v-model="selectedRunId"
                aria-label="切换历史迭代运行"
                class="ff-input !py-2 !text-xs !w-auto tabular-nums"
              >
                <option v-for="r in runDetail?.runs ?? []" :key="r.id" :value="r.id">
                  v{{ r.iterationNo }} · {{ statusLabel(r.status) }}
                </option>
              </select>

              <button
                v-if="canWrite && canResume"
                type="button"
                class="h-10 px-4 rounded-xl text-sm font-semibold text-white bg-amber-600 hover:bg-amber-500 active:scale-[0.96] transition-[transform,background-color]"
                @click="handleResumeRun"
              >
                断点续跑
              </button>

              <button
                v-if="canWrite && canCancel"
                type="button"
                class="h-10 px-4 rounded-xl text-sm font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 active:scale-[0.96] transition-[transform,background-color]"
                @click="handleCancelRun"
              >
                中止运行
              </button>

              <button
                v-if="canWrite"
                type="button"
                class="h-10 px-4 rounded-xl text-sm font-semibold surface-subtle hover:bg-slate-500/15 active:scale-[0.96] transition-[transform,background-color]"
                @click="showIterationBox = !showIterationBox"
              >
                + 迭代变更
              </button>

              <button
                v-if="canWrite"
                type="button"
                class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.96] transition-[transform,background-color]"
                @click="settingsModalOpen = true"
              >
                项目设置
              </button>

              <template v-if="runDetail && canWrite">
                <a
                  v-if="runDetail.livePreview?.active"
                  :href="runDetail.livePreview.previewUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center h-10 px-4 rounded-xl text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 active:scale-[0.96] transition-[transform,background-color]"
                >
                  打开实时预览 ↗
                </a>
                <button
                  v-if="runDetail.livePreview?.active"
                  type="button"
                  :disabled="previewBusy"
                  class="h-10 px-3 rounded-xl text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20"
                  @click="handleStopPreview"
                >
                  回收预览
                </button>
                <button
                  v-else
                  type="button"
                  :disabled="previewBusy"
                  class="h-10 px-4 rounded-xl text-sm font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-[0.96] transition-[transform,background-color]"
                  @click="handleStartPreview"
                >
                  {{ previewBusy ? '启动预览中...' : '启动在线预览' }}
                </button>
              </template>

              <a
                v-if="runDetail"
                :href="api.getDownloadUrl(runDetail.run.id)"
                class="inline-flex items-center h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.96] transition-[transform,background-color]"
              >
                下载源码包
              </a>

              <a
                v-if="runDetail"
                :href="api.getExportUrl(runDetail.run.id)"
                class="inline-flex items-center h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.96] transition-[transform,background-color]"
              >
                导出审计报告
              </a>
            </div>
          </div>

          <!-- Incremental Iteration Form -->
          <div
            v-if="showIterationBox && canWrite"
            class="surface-subtle rounded-2xl p-4 space-y-2.5 ring-1 ring-blue-500/30"
          >
            <label for="change-req-input" class="block text-xs font-semibold">
              提交增量迭代需求（开启 v{{ (runDetail?.run.iterationNo ?? 1) + 1 }}，保留已有代码、迁移与 Tag）
            </label>
            <textarea
              id="change-req-input"
              v-model="iterationChangeRequest"
              rows="2"
              placeholder="例如：在现有基础上新增 CSV 导出接口，并在数据库补充 priority 字段。"
              class="ff-input text-sm"
            ></textarea>
            <div class="flex items-center justify-end gap-2">
              <button type="button" class="h-9 px-3.5 rounded-xl text-xs font-medium surface-card" @click="showIterationBox = false">
                取消
              </button>
              <button
                type="button"
                class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 active:scale-[0.96]"
                @click="handleStartIteration"
              >
                启动下一轮迭代
              </button>
            </div>
          </div>

          <!-- Telemetry Metrics Bar -->
          <div v-if="runDetail" class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1 text-xs tabular-nums">
            <div class="surface-subtle rounded-xl px-3 py-2">
              <div class="text-[var(--text-muted)] text-[11px]">迭代 / 触发人</div>
              <div class="font-semibold mt-0.5 truncate">v{{ runDetail.run.iterationNo }} · {{ runDetail.run.triggeredBy }}</div>
            </div>
            <div class="surface-subtle rounded-xl px-3 py-2">
              <div class="text-[var(--text-muted)] text-[11px]">累计耗时</div>
              <div class="font-semibold mt-0.5">{{ (runDetail.run.durationMs / 1000).toFixed(2) }} s</div>
            </div>
            <div class="surface-subtle rounded-xl px-3 py-2">
              <div class="text-[var(--text-muted)] text-[11px]">估算成本 / 预算上限</div>
              <div class="font-semibold mt-0.5">
                ${{ runDetail.run.estimatedCostUsd.toFixed(4) }} / ${{ runDetail.run.maxBudgetUsd.toFixed(2) }}
              </div>
            </div>
            <div class="surface-subtle rounded-xl px-3 py-2">
              <div class="text-[var(--text-muted)] text-[11px]">质量评分 / AC 覆盖</div>
              <div class="font-semibold mt-0.5">
                <template v-if="runDetail.qualityScorecard">
                  {{ runDetail.qualityScorecard.overallScore }}/100 · AC {{ runDetail.qualityScorecard.acCoveragePercent }}%
                </template>
                <template v-else>
                  {{ runDetail.repairs.length }} 次修复 · {{ runDetail.secretKeys.length }} 密钥
                </template>
              </div>
            </div>
          </div>

          <!-- 6-Stage Stepper -->
          <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5 pt-1">
            <div
              v-for="stage in meta?.stages ?? []"
              :key="stage.id"
              class="rounded-2xl p-3 surface-subtle flex flex-col justify-between gap-2"
              :class="
                getStageRecord(stage.id)?.status === 'running'
                  ? 'ring-2 ring-blue-500/60'
                  : getStageRecord(stage.id)?.status === 'completed'
                    ? 'ring-1 ring-emerald-500/30'
                    : ''
              "
            >
              <div class="flex items-center justify-between gap-1">
                <span class="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">S{{ stage.order }}</span>
                <span class="text-[10px] px-1.5 py-0.5 rounded font-medium" :class="statusBadgeClass(getStageRecord(stage.id)?.status ?? 'pending')">
                  {{ statusLabel(getStageRecord(stage.id)?.status ?? 'pending') }}
                </span>
              </div>
              <div>
                <div class="text-xs font-semibold leading-snug">{{ stage.label }}</div>
                <div v-if="getStageRecord(stage.id)?.commitSha" class="text-[10px] font-mono text-[var(--text-muted)] mt-1 tabular-nums">
                  git {{ getStageRecord(stage.id)?.commitSha?.slice(0, 7) }}
                </div>
              </div>
            </div>
          </div>
        </header>

        <GateBanner
          v-if="pendingGate && canWrite"
          :gate="pendingGate"
          :busy="gateBusy"
          @resolve="handleResolveGate"
        />

        <section
          v-if="runDetail?.run.errorMessage"
          class="rounded-2xl p-4 bg-rose-500/10 ring-1 ring-rose-500/35 text-sm text-rose-700 dark:text-rose-300"
        >
          <strong>运行提示：</strong> {{ runDetail.run.errorMessage }}
        </section>

        <!-- Tabbed Inspector -->
        <section class="surface-card rounded-3xl p-4 sm:p-6 space-y-4">
          <div class="flex flex-wrap items-center gap-2 border-b border-slate-500/15 pb-3">
            <button
              v-for="tab in [
                { id: 'files', label: `产物与源码 (${runDetail?.workspaceFiles.length ?? 0})` },
                { id: 'logs', label: `实时日志流 (${liveLogs.length})` },
                { id: 'quality', label: `质量与四维验证${runDetail?.verificationReport ? ` (${runDetail.verificationReport.overallScore})` : runDetail?.qualityScorecard ? ` (${runDetail.qualityScorecard.overallScore})` : ''}` },
                { id: 'ops', label: `线上运维与止损${openIncidentCount > 0 ? ` (${openIncidentCount})` : ''}` },
                { id: 'repairs', label: `防死循环修复环 (${runDetail?.repairs.length ?? 0})` },
                { id: 'audit', label: `全程留痕回放 (${runDetail?.events.length ?? 0})` },
                { id: 'secrets', label: `密钥隔离 (${runDetail?.secretKeys.length ?? 0})` },
                { id: 'profiles', label: `技术栈 Profile (${meta?.profiles.length ?? 0})` },
              ]"
              :key="tab.id"
              type="button"
              class="h-10 px-4 rounded-xl text-sm font-medium tabular-nums active:scale-[0.96] transition-[transform,background-color,color] duration-150"
              :class="
                activeTab === tab.id
                  ? 'bg-blue-600 text-white'
                  : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              "
              @click="activeTab = tab.id as ActiveTab"
            >
              {{ tab.label }}
            </button>
          </div>

          <!-- Tab 1: Files -->
          <div v-if="activeTab === 'files'" class="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div class="lg:col-span-4 space-y-1.5 max-h-[540px] overflow-y-auto scroller pr-1">
              <ul v-if="runDetail?.workspaceFiles.length" class="space-y-1.5">
                <li v-for="f in runDetail.workspaceFiles" :key="f.path">
                  <button
                    type="button"
                    class="w-full text-left px-3 py-2 rounded-xl text-xs font-mono flex items-center justify-between gap-2 transition-[background-color]"
                    :class="
                      selectedFilePath === f.path
                        ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300 font-semibold'
                        : 'surface-subtle hover:bg-slate-500/10'
                    "
                    @click="openWorkspaceFile(f.path)"
                  >
                    <span class="truncate">{{ f.path }}</span>
                    <span class="text-[10px] text-[var(--text-muted)] shrink-0 tabular-nums">
                      {{ (f.size / 1024).toFixed(1) }}K
                    </span>
                  </button>
                </li>
              </ul>
              <div v-else class="surface-subtle rounded-2xl p-4 text-xs text-[var(--text-muted)]">暂无文件</div>
            </div>

            <div class="lg:col-span-8 space-y-2">
              <div v-if="selectedFilePath" class="flex items-center justify-between gap-2 px-1">
                <span class="font-mono text-xs text-[var(--text-muted)] truncate">{{ selectedFilePath }}</span>
                <div v-if="isMarkdownFile" class="flex items-center gap-1 text-xs">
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
              <div class="surface-subtle rounded-2xl p-4 min-h-[340px] max-h-[540px] overflow-auto scroller">
                <div v-if="fileLoading" class="text-xs text-[var(--text-muted)]">加载文件内容中...</div>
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

          <!-- Tab 1.5: Live Execution Terminal Logs -->
          <div v-else-if="activeTab === 'logs'" class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-xs text-[var(--text-muted)]">
                实时流式接收 Runner 与沙箱命令输出，并永久落盘至 <code>.pipeline/logs/</code>（服务重启不丢失，密钥已脱敏）
              </div>
              <div class="flex items-center gap-2">
                <a
                  v-if="runDetail?.run.id"
                  :href="api.getLogsDownloadUrl(runDetail.run.id)"
                  class="h-8 px-3 rounded-lg text-xs inline-flex items-center font-medium surface-subtle hover:bg-slate-500/15"
                >
                  下载原始日志 (.log)
                </a>
                <button
                  v-if="liveLogs.length > 0"
                  type="button"
                  class="h-8 px-3 rounded-lg text-xs surface-subtle hover:bg-slate-500/15"
                  @click="liveLogs = []"
                >
                  清屏
                </button>
              </div>
            </div>
            <div class="rounded-2xl bg-slate-950 text-slate-100 p-4 min-h-[320px] max-h-[520px] overflow-auto scroller font-mono text-xs space-y-1.5">
              <div v-if="liveLogs.length === 0" class="text-slate-400">
                暂无实时终端输出。启动运行或触发下一轮迭代后，命令与 AI Runner 日志将实时显示在此处。
              </div>
              <div
                v-for="entry in liveLogs"
                :key="entry.id"
                class="leading-relaxed whitespace-pre-wrap break-words"
                :class="entry.stream === 'stderr' ? 'text-amber-300' : 'text-slate-200'"
              >
                <span class="text-slate-500 select-none">[{{ formatTime(entry.timestamp) }} {{ entry.stageId }} · {{ entry.source }}] </span>{{ entry.text }}
              </div>
            </div>
          </div>

          <!-- Tab 1.6: Quality Scorecard & AC Traceability -->
          <div v-else-if="activeTab === 'quality'" class="space-y-4">
            <div
              v-if="!runDetail?.qualityScorecard"
              class="surface-subtle rounded-2xl p-6 text-center text-sm text-[var(--text-muted)]"
            >
              质量评分卡将在 S5 预发验收阶段自动生成，评估代码规范、Spec-to-Test AC 覆盖率与产品就绪度。
            </div>
            <template v-else>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                <div class="surface-subtle rounded-2xl p-4">
                  <div class="text-xs text-[var(--text-muted)]">综合质量评分</div>
                  <div class="text-2xl font-bold mt-1 flex items-center gap-2">
                    <span>{{ runDetail.qualityScorecard.overallScore }}/100</span>
                    <span
                      class="text-[11px] px-2 py-0.5 rounded-full font-semibold"
                      :class="
                        runDetail.qualityScorecard.passed
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      "
                    >
                      {{ runDetail.qualityScorecard.passed ? 'PASSED' : 'FAILED' }}
                    </span>
                  </div>
                </div>
                <div class="surface-subtle rounded-2xl p-4">
                  <div class="text-xs text-[var(--text-muted)]">代码质量</div>
                  <div class="text-2xl font-bold mt-1">{{ runDetail.qualityScorecard.codeQualityScore }}/100</div>
                </div>
                <div class="surface-subtle rounded-2xl p-4">
                  <div class="text-xs text-[var(--text-muted)]">AC 验收覆盖率</div>
                  <div class="text-2xl font-bold mt-1">{{ runDetail.qualityScorecard.acCoveragePercent }}%</div>
                </div>
                <div class="surface-subtle rounded-2xl p-4">
                  <div class="text-xs text-[var(--text-muted)]">产品就绪度</div>
                  <div class="text-2xl font-bold mt-1">{{ runDetail.qualityScorecard.productReadinessScore }}/100</div>
                </div>
              </div>

              <div class="surface-subtle rounded-2xl p-4 space-y-2.5">
                <div class="text-xs font-semibold">Spec-to-Test 验收标准追溯矩阵</div>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="ac in runDetail.qualityScorecard.specAcIds"
                    :key="ac"
                    class="font-mono text-xs px-2.5 py-1 rounded-lg font-medium"
                    :class="
                      runDetail.qualityScorecard.coveredAcIds.includes(ac)
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    "
                  >
                    {{ runDetail.qualityScorecard.coveredAcIds.includes(ac) ? '✓' : '✕' }} {{ ac }}
                  </span>
                  <span v-if="runDetail.qualityScorecard.specAcIds.length === 0" class="text-xs text-[var(--text-muted)]">
                    未在 02-spec.md 中检测到 AC-N 编号
                  </span>
                </div>
              </div>

              <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div class="surface-subtle rounded-2xl p-4 space-y-2">
                  <div class="text-xs font-semibold text-rose-600 dark:text-rose-300">
                    阻塞项 Blockers ({{ runDetail.qualityScorecard.blockers.length }})
                  </div>
                  <ul v-if="runDetail.qualityScorecard.blockers.length" class="space-y-1.5 text-xs">
                    <li
                      v-for="(b, idx) in runDetail.qualityScorecard.blockers"
                      :key="idx"
                      class="rounded-xl p-2.5 bg-rose-500/10"
                    >
                      <span class="font-mono font-semibold">[{{ b.rule }}]</span>
                      <span class="font-mono text-[var(--text-muted)] ml-1">{{ b.file }}</span>
                      <div class="mt-0.5">{{ b.detail }}</div>
                    </li>
                  </ul>
                  <div v-else class="text-xs text-emerald-700 dark:text-emerald-300">零阻塞问题</div>
                </div>

                <div class="surface-subtle rounded-2xl p-4 space-y-2">
                  <div class="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    优化建议 Warnings ({{ runDetail.qualityScorecard.warnings.length }})
                  </div>
                  <ul v-if="runDetail.qualityScorecard.warnings.length" class="space-y-1.5 text-xs">
                    <li
                      v-for="(w, idx) in runDetail.qualityScorecard.warnings"
                      :key="idx"
                      class="rounded-xl p-2.5 bg-amber-500/10"
                    >
                      <span class="font-mono font-semibold">[{{ w.rule }}]</span>
                      <span class="font-mono text-[var(--text-muted)] ml-1">{{ w.file }}</span>
                      <div class="mt-0.5">{{ w.detail }}</div>
                    </li>
                  </ul>
                  <div v-else class="text-xs text-[var(--text-muted)]">无额外警告</div>
                </div>
              </div>

              <!-- Independent Adversarial Code Review Report -->
              <div
                v-if="runDetail.codeReviewReport"
                class="surface-subtle rounded-2xl p-4 space-y-2 text-xs"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2">
                    <span class="font-semibold">独立对抗式代码审查</span>
                    <span class="font-mono text-[10px] text-[var(--text-muted)]">
                      {{ runDetail.codeReviewReport.reviewer }}
                    </span>
                  </div>
                  <span
                    class="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                    :class="
                      runDetail.codeReviewReport.approved
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    "
                  >
                    {{ runDetail.codeReviewReport.approved ? 'APPROVED' : 'BLOCKED' }}
                  </span>
                </div>
                <div class="text-[var(--text-muted)]">{{ runDetail.codeReviewReport.summary }}</div>
                <ul v-if="runDetail.codeReviewReport.findings.length > 0" class="space-y-1.5 pt-1">
                  <li
                    v-for="(f, idx) in runDetail.codeReviewReport.findings"
                    :key="idx"
                    class="rounded-xl p-2.5"
                    :class="f.severity === 'critical' ? 'bg-rose-500/15' : 'bg-amber-500/10'"
                  >
                    <span class="font-mono font-semibold uppercase">[{{ f.severity }} · {{ f.category }}]</span>
                    <span class="font-mono text-[var(--text-muted)] ml-1">{{ f.file }}</span>
                    <div class="font-medium mt-0.5">{{ f.title }}</div>
                    <div class="text-[var(--text-muted)]">{{ f.detail }}</div>
                  </li>
                </ul>
              </div>

              <!-- 4-Dimensional Runtime Verification Suite -->
              <div v-if="runDetail.verificationReport" class="pt-3 border-t border-slate-500/15 space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h3 class="text-sm font-bold">
                    S5 四维运行时实战验证（UI 交互契约 · 动态安全 DAST · 弱网断连韧性 · 并发性能基线）
                  </h3>
                  <span
                    class="text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums"
                    :class="
                      runDetail.verificationReport.passed
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    "
                  >
                    {{ runDetail.verificationReport.overallScore }}/100 · {{ runDetail.verificationReport.passed ? '全部通过' : '存在未通过项' }}
                  </span>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                  <div class="surface-subtle rounded-2xl p-3.5">
                    <div class="text-xs text-[var(--text-muted)]">UI 与契约冒烟</div>
                    <div class="text-lg font-bold mt-1">{{ runDetail.verificationReport.dimensions.uiContract.score }}/100</div>
                  </div>
                  <div class="surface-subtle rounded-2xl p-3.5">
                    <div class="text-xs text-[var(--text-muted)]">动态安全渗透 (DAST)</div>
                    <div class="text-lg font-bold mt-1">{{ runDetail.verificationReport.dimensions.securityDast.score }}/100</div>
                  </div>
                  <div class="surface-subtle rounded-2xl p-3.5">
                    <div class="text-xs text-[var(--text-muted)]">弱网与断连韧性</div>
                    <div class="text-lg font-bold mt-1">{{ runDetail.verificationReport.dimensions.networkResilience.score }}/100</div>
                  </div>
                  <div class="surface-subtle rounded-2xl p-3.5">
                    <div class="text-xs text-[var(--text-muted)]">并发压测 P95 / 吞吐</div>
                    <div class="text-lg font-bold mt-1">
                      <template v-if="runDetail.verificationReport.performance">
                        {{ runDetail.verificationReport.performance.p95Ms }}ms · {{ runDetail.verificationReport.performance.rps }} rps
                      </template>
                      <template v-else>—</template>
                    </div>
                  </div>
                </div>

                <!-- Advanced Reliability Gates Strip (Mutation Testing + Argos Pixel Diff + Shadow Replay) -->
                <div
                  v-if="runDetail.verificationReport.mutationTest || runDetail.verificationReport.visualDiff || runDetail.verificationReport.shadowReplay"
                  class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs tabular-nums"
                >
                  <div v-if="runDetail.verificationReport.mutationTest" class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div class="text-[11px] text-[var(--text-muted)]">增量变异测试（防 AI 写水测试）</div>
                      <div class="font-semibold mt-0.5">
                        得分 {{ runDetail.verificationReport.mutationTest.scorePercent }}%
                        （击杀 {{ runDetail.verificationReport.mutationTest.killed }}/{{ runDetail.verificationReport.mutationTest.totalMutants }}）
                      </div>
                    </div>
                    <span
                      class="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      :class="runDetail.verificationReport.mutationTest.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
                    >
                      {{ runDetail.verificationReport.mutationTest.passed ? 'PASS' : 'FAIL' }}
                    </span>
                  </div>
                  <div v-if="runDetail.verificationReport.visualDiff" class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div class="text-[11px] text-[var(--text-muted)]">Argos 像素级基线对比</div>
                      <div class="font-semibold mt-0.5">
                        最大像素变化 {{ runDetail.verificationReport.visualDiff.maxDiffPercent }}%
                      </div>
                    </div>
                    <span
                      class="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      :class="runDetail.verificationReport.visualDiff.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
                    >
                      {{ runDetail.verificationReport.visualDiff.passed ? 'PASS' : 'FAIL' }}
                    </span>
                  </div>
                  <div v-if="runDetail.verificationReport.shadowReplay" class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div class="text-[11px] text-[var(--text-muted)]">影子流量回放（生产 vs 预发）</div>
                      <div class="font-semibold mt-0.5">
                        {{ runDetail.verificationReport.shadowReplay.endpoints.length }} 条契约比对
                      </div>
                    </div>
                    <span
                      class="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      :class="runDetail.verificationReport.shadowReplay.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
                    >
                      {{ runDetail.verificationReport.shadowReplay.passed ? 'PASS' : 'FAIL' }}
                    </span>
                  </div>
                </div>

                <ul class="space-y-1.5 text-xs">
                  <li
                    v-for="chk in runDetail.verificationReport.checks"
                    :key="chk.id"
                    class="surface-subtle rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div class="min-w-0 space-y-0.5">
                      <div class="flex flex-wrap items-center gap-2">
                        <span
                          class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold"
                          :class="
                            chk.passed
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          "
                        >
                          {{ chk.passed ? 'PASS' : 'FAIL' }}
                        </span>
                        <span class="font-semibold">{{ chk.title }}</span>
                        <span class="font-mono text-[10px] text-[var(--text-muted)]">{{ chk.id }}</span>
                      </div>
                      <div class="text-[var(--text-muted)]">{{ chk.detail }}</div>
                    </div>
                    <span class="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                      {{ chk.durationMs }}ms
                    </span>
                  </li>
                </ul>

                <!-- Requirement-Driven Business Acceptance Scenarios Trace -->
                <div
                  v-if="runDetail.verificationReport.scenarioResults && runDetail.verificationReport.scenarioResults.length > 0"
                  class="pt-2 space-y-2.5"
                >
                  <div class="text-xs font-semibold">
                    业务验收剧本与交互/跳转逐步留痕 ({{ runDetail.verificationReport.scenarioResults.length }})
                  </div>
                  <div class="space-y-2.5">
                    <div
                      v-for="sc in runDetail.verificationReport.scenarioResults"
                      :key="sc.id"
                      class="surface-subtle rounded-2xl p-3.5 space-y-2 text-xs"
                    >
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-2">
                          <span
                            class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            :class="
                              sc.passed
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            "
                          >
                            {{ sc.passed ? 'PASS' : 'FAIL' }}
                          </span>
                          <span class="font-semibold">{{ sc.title }}</span>
                          <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300">
                            {{ sc.kind === 'browser' ? 'Chrome CDP 真实点击/跳转' : '业务接口规则' }}
                          </span>
                        </div>
                        <span class="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                          {{ sc.steps.length }} 步 · {{ sc.durationMs }}ms
                        </span>
                      </div>

                      <ol class="space-y-1 pl-1">
                        <li
                          v-for="st in sc.steps"
                          :key="st.index"
                          class="flex flex-wrap items-start justify-between gap-2 rounded-lg px-2.5 py-1.5"
                          :class="st.passed ? 'bg-slate-500/5' : 'bg-rose-500/15'"
                        >
                          <div class="min-w-0">
                            <span class="font-mono text-[10px] text-[var(--text-muted)] mr-1.5">
                              #{{ st.index }} {{ st.action }}
                            </span>
                            <span>{{ st.summary }}</span>
                            <div v-if="st.error" class="text-rose-700 dark:text-rose-300 mt-0.5 font-mono text-[11px]">
                              ✕ {{ st.error }}
                            </div>
                          </div>
                          <span class="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
                            {{ st.durationMs }}ms
                          </span>
                        </li>
                      </ol>

                      <div
                        v-if="sc.forensics"
                        class="rounded-xl p-2.5 bg-rose-500/10 text-[11px] text-rose-800 dark:text-rose-200 space-y-1 font-mono"
                      >
                        <div>
                          失败现场：Step #{{ sc.forensics.failedStepIndex }} · URL={{ sc.forensics.currentUrl || '—' }}
                        </div>
                        <div>
                          Console 报错：{{ sc.forensics.consoleErrors.length }} · 未捕获异常：{{ sc.forensics.pageExceptions.length }} · 异常 API：{{ sc.forensics.failedNetworkRequests.length }}
                        </div>
                        <div
                          v-for="(nr, nIdx) in sc.forensics.failedNetworkRequests"
                          :key="nIdx"
                          class="rounded-lg bg-rose-500/10 p-1.5 text-[10px] break-all"
                        >
                          {{ nr.method }} {{ nr.url }} → HTTP {{ nr.status }}
                          <span v-if="nr.responseBody"> · 响应：{{ nr.responseBody }}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- Multimodal VLM Visual QA Card -->
                <div
                  v-if="runDetail.verificationReport.visualQa"
                  class="surface-subtle rounded-2xl p-3.5 space-y-2 text-xs"
                >
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="font-semibold">多模态 AI 视觉 QA（看截图审白屏/排版/遮挡）</span>
                      <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-700 dark:text-purple-300">
                        {{ runDetail.verificationReport.visualQa.mode === 'vlm' ? runDetail.verificationReport.visualQa.provider : 'PNG 完整性兜底' }}
                      </span>
                    </div>
                    <span
                      class="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
                      :class="
                        runDetail.verificationReport.visualQa.passed
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      "
                    >
                      {{ runDetail.verificationReport.visualQa.score }}/100 · {{ runDetail.verificationReport.visualQa.passed ? '通过' : '发现视觉缺陷' }}
                    </span>
                  </div>
                  <div class="text-[var(--text-muted)]">{{ runDetail.verificationReport.visualQa.summary }}</div>
                  <ul v-if="runDetail.verificationReport.visualQa.findings.length > 0" class="space-y-1.5 pt-1">
                    <li
                      v-for="(vf, vIdx) in runDetail.verificationReport.visualQa.findings"
                      :key="vIdx"
                      class="rounded-xl p-2"
                      :class="vf.severity === 'critical' ? 'bg-rose-500/15' : 'bg-amber-500/10'"
                    >
                      <span class="font-mono font-semibold uppercase">[{{ vf.severity }} · {{ vf.category }}]</span>
                      <span class="font-mono text-[var(--text-muted)] ml-1">{{ vf.screenshot }}</span>
                      <div class="font-medium mt-0.5">{{ vf.title }}</div>
                      <div class="text-[var(--text-muted)]">{{ vf.detail }}</div>
                    </li>
                  </ul>
                </div>

                <!-- Real Browser / Device Verification Screenshots Gallery -->
                <div v-if="runDetail.screenshots.length > 0" class="pt-2 space-y-2.5">
                  <div class="text-xs font-semibold">多端真实验收与业务节点截图留痕 ({{ runDetail.screenshots.length }})</div>
                  <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <figure
                      v-for="shot in runDetail.screenshots"
                      :key="shot"
                      class="surface-subtle rounded-2xl p-3 space-y-2 m-0"
                    >
                      <figcaption class="text-xs font-mono text-[var(--text-muted)] flex items-center justify-between">
                        <span>{{ shot }}</span>
                        <span>
                          {{
                            shot.startsWith('failure-')
                              ? '失败现场取证'
                              : shot.startsWith('scenario-')
                                ? '业务节点截图'
                                : shot.includes('desktop')
                                  ? 'Desktop 1280×800'
                                  : shot.includes('mobile')
                                    ? 'Mobile 390×844'
                                    : 'Device'
                          }}
                        </span>
                      </figcaption>
                      <img
                        :src="api.getScreenshotUrl(runDetail.run.id, shot)"
                        :alt="shot"
                        loading="lazy"
                        class="w-full max-h-64 object-contain rounded-xl ring-1 ring-slate-500/20 bg-white dark:bg-slate-900"
                      />
                    </figure>
                  </div>
                </div>
              </div>
            </template>
          </div>

          <!-- Tab 1.7: Day-2 Production Operations, Instant Rollback & Auto-Hotfix -->
          <div v-else-if="activeTab === 'ops'" class="space-y-4">
            <!-- Top Row: Watchdog Monitor + 1-Click Historical Rollback -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div class="surface-subtle rounded-2xl p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                  <div>
                    <h3 class="text-sm font-semibold">上线后健康哨兵（Watchdog）</h3>
                    <p class="text-xs text-[var(--text-muted)]">
                      持续探测生产地址；连续 3 次异常自动建事故单并按策略先回滚止损
                    </p>
                  </div>
                  <button
                    v-if="canWrite && selectedProject?.productionUrl"
                    type="button"
                    :disabled="actionBusy"
                    class="h-9 px-3.5 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 shrink-0"
                    @click="handleProbeProduction"
                  >
                    立即探测
                  </button>
                </div>

                <div v-if="selectedProject?.productionUrl" class="rounded-xl p-3 surface-card text-xs space-y-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-mono truncate">{{ selectedProject.productionUrl }}</span>
                    <span
                      class="px-2 py-0.5 rounded-full font-semibold shrink-0"
                      :class="
                        runDetail?.watchdogStatus?.state === 'healthy'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : runDetail?.watchdogStatus?.state === 'failing'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      "
                    >
                      {{ runDetail?.watchdogStatus?.state ?? '待探测' }}
                    </span>
                  </div>
                  <div class="text-[11px] text-[var(--text-muted)] tabular-nums">
                    连续失败 {{ runDetail?.watchdogStatus?.consecutiveFailures ?? 0 }}/{{ runDetail?.watchdogStatus?.failureThreshold ?? 3 }}
                    · 延迟 {{ runDetail?.watchdogStatus?.lastLatencyMs ?? '—' }} ms
                    · 策略：{{ selectedProject.autoRollbackOnIncident ? '自动回滚' : '仅告警' }}{{ selectedProject.autoHotfixOnIncident ? ' + 自动 AI 热修' : '' }}
                  </div>
                  <div v-if="runDetail?.watchdogStatus?.lastError" class="text-[11px] text-rose-600 dark:text-rose-300">
                    最近异常：{{ runDetail.watchdogStatus.lastError }}
                  </div>
                </div>
                <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)] flex items-center justify-between gap-2">
                  <span>尚未配置生产健康地址 (productionUrl)。</span>
                  <button
                    v-if="canWrite"
                    type="button"
                    class="text-blue-600 dark:text-blue-400 font-medium underline shrink-0"
                    @click="settingsModalOpen = true"
                  >
                    去项目设置配置
                  </button>
                </div>
              </div>

              <div class="surface-subtle rounded-2xl p-4 space-y-3">
                <div>
                  <h3 class="text-sm font-semibold">秒级一键回滚历史稳定版</h3>
                  <p class="text-xs text-[var(--text-muted)]">
                    基于不可变 Git Release Tag 瞬间止血，自动提交回滚快照并推送 Webhook 通知
                  </p>
                </div>

                <div v-if="runDetail?.releaseTags.length" class="space-y-2.5">
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      v-model="selectedRollbackTag"
                      aria-label="选择目标回滚版本"
                      class="ff-input text-xs font-mono"
                    >
                      <option value="">自动选择上一个稳定版 ({{ runDetail.releaseTags[1] ?? runDetail.releaseTags[0] }})</option>
                      <option v-for="tag in runDetail.releaseTags" :key="tag" :value="tag">
                        {{ tag }}
                      </option>
                    </select>
                    <input
                      v-model="rollbackReason"
                      type="text"
                      placeholder="回滚原因（如：v2 支付回调 500 激增）"
                      class="ff-input text-xs"
                    />
                  </div>
                  <button
                    v-if="canWrite"
                    type="button"
                    :disabled="actionBusy"
                    class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color]"
                    @click="handleInstantRollback()"
                  >
                    立即回滚止损
                  </button>
                </div>
                <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">
                  项目首次完成 S6 生产发布后，此处将列出所有可回滚的 Release Tag。
                </div>
              </div>
            </div>

            <!-- Incident Reporting & External Monitoring Webhook Hint -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <!-- OpenFeature-Style Feature Flags (Instant Kill-Switch) -->
              <div class="surface-subtle rounded-2xl p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                  <div>
                    <h3 class="text-sm font-semibold">特性开关（Feature Flags 秒级开关止血）</h3>
                    <p class="text-xs text-[var(--text-muted)]">
                      发布与功能解耦，自动以 <code class="font-mono text-[11px]">FF_FLAG_*</code> 与 <code class="font-mono text-[11px]">FORGEFLOW_FLAGS_JSON</code> 注入运行与 CD 环境
                    </p>
                  </div>
                </div>

                <form v-if="canWrite" class="flex flex-wrap gap-2" @submit.prevent="handleAddFlag">
                  <input
                    v-model="newFlagKey"
                    required
                    placeholder="开关 Key（如 new_checkout）"
                    class="ff-input text-xs font-mono flex-1 min-w-[140px]"
                  />
                  <input
                    v-model="newFlagDesc"
                    placeholder="用途说明（可选）"
                    class="ff-input text-xs flex-1 min-w-[140px]"
                  />
                  <button
                    type="submit"
                    :disabled="actionBusy"
                    class="h-9 px-3.5 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50"
                  >
                    + 添加开关
                  </button>
                </form>

                <ul v-if="runDetail?.featureFlags.length" class="space-y-1.5 text-xs">
                  <li
                    v-for="fl in runDetail.featureFlags"
                    :key="fl.key"
                    class="surface-card rounded-xl px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div class="min-w-0">
                      <div class="font-mono font-semibold truncate">{{ fl.key }}</div>
                      <div v-if="fl.description" class="text-[11px] text-[var(--text-muted)] truncate">{{ fl.description }}</div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button
                        v-if="canWrite"
                        type="button"
                        class="h-7 px-2.5 rounded-lg text-[11px] font-semibold"
                        :class="fl.enabled ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
                        @click="handleToggleFlag(fl.key, !fl.enabled, fl.description)"
                      >
                        {{ fl.enabled ? 'ON · 点击关停' : 'OFF · 已熔断' }}
                      </button>
                      <button
                        v-if="canWrite"
                        type="button"
                        class="h-7 px-2 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-rose-500"
                        @click="handleDeleteFlag(fl.key)"
                      >
                        ✕
                      </button>
                    </div>
                  </li>
                </ul>
                <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">
                  尚未创建特性开关。上线高风险功能前可配置开关实现无需重新发版的秒级关停。
                </div>
              </div>

              <!-- Cross-Iteration Lessons-Learned Immunity Memory -->
              <div class="surface-subtle rounded-2xl p-4 space-y-3">
                <div>
                  <h3 class="text-sm font-semibold">跨迭代踩坑免疫记忆库（Lessons Learned）</h3>
                  <p class="text-xs text-[var(--text-muted)]">
                    每次线上事故与人工卡点退回自动沉淀至 <code class="font-mono text-[11px]">.pipeline/lessons-learned.md</code>，自动注入后续所有迭代，避免 AI 再踩同一坑
                  </p>
                </div>

                <form v-if="canWrite" class="space-y-2" @submit.prevent="handleAddLesson">
                  <div class="flex flex-wrap gap-2">
                    <input
                      v-model="newLessonTitle"
                      required
                      placeholder="铁律标题（如：禁止裸写金额浮点运算）"
                      class="ff-input text-xs flex-1 min-w-[160px]"
                    />
                    <button
                      type="submit"
                      :disabled="actionBusy"
                      class="h-9 px-3.5 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50"
                    >
                      + 沉淀铁律
                    </button>
                  </div>
                  <input
                    v-model="newLessonRule"
                    required
                    placeholder="具体约束（如：所有金额必须以整数分存储，前端展示时再格式化）"
                    class="ff-input text-xs"
                  />
                </form>

                <ul v-if="runDetail?.lessons.length" class="space-y-1.5 text-xs max-h-48 overflow-y-auto scroller pr-0.5">
                  <li
                    v-for="ls in runDetail.lessons"
                    :key="ls.id"
                    class="surface-card rounded-xl px-3 py-2 flex items-start justify-between gap-2"
                  >
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5">
                        <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300 uppercase">
                          {{ ls.category }}
                        </span>
                        <span class="font-semibold truncate">{{ ls.title }}</span>
                      </div>
                      <div class="text-[11px] text-[var(--text-muted)] mt-0.5">{{ ls.rule }}</div>
                    </div>
                    <button
                      v-if="canWrite"
                      type="button"
                      class="h-6 px-1.5 rounded text-[11px] text-[var(--text-muted)] hover:text-rose-500 shrink-0"
                      @click="handleDeleteLesson(ls.id)"
                    >
                      ✕
                    </button>
                  </li>
                </ul>
                <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">
                  暂无历史踩坑记忆；触发线上事故或退回人工卡点时会自动沉淀。
                </div>
              </div>
            </div>

            <div v-if="canWrite" class="surface-subtle rounded-2xl p-4 space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 class="text-sm font-semibold">线上事故接警、ChatOps 群聊指令与 AI 热修入口</h3>
                  <p class="text-xs text-[var(--text-muted)]">
                    Sentry / Alertmanager 告警指向 <code class="font-mono text-[11px]">POST /api/projects/{{ selectedProject?.id }}/incidents</code>
                    · 飞书 / Slack 群聊机器人指令指向 <code class="font-mono text-[11px]">POST /api/chatops/webhook</code>（支持 <code>/build</code>、<code>/approve</code>、<code>/status</code>、<code>/rollback</code>）
                  </p>
                </div>
              </div>
              <form class="space-y-2.5" @submit.prevent="handleReportIncident">
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <input
                    v-model="incidentTitle"
                    required
                    placeholder="事故标题（如：生产环境提交空表单偶发 500）"
                    class="ff-input text-xs sm:col-span-8"
                  />
                  <select v-model="incidentSeverity" aria-label="事故严重级别" class="ff-input text-xs sm:col-span-4">
                    <option value="critical">Critical（P0 阻断）</option>
                    <option value="high">High（P1 严重）</option>
                    <option value="medium">Medium（P2 一般）</option>
                  </select>
                </div>
                <textarea
                  v-model="incidentDetail"
                  rows="2"
                  placeholder="粘贴线上报错堆栈、请求参数或监控告警详情（发起热修时将自动注入并生成锁定回归用例）"
                  class="ff-input text-xs font-mono"
                ></textarea>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <label class="flex items-center gap-2 text-xs cursor-pointer">
                    <input v-model="incidentAutoRollback" type="checkbox" class="h-4 w-4" />
                    <span>建单同时先自动回滚至上一稳定版本（推荐）</span>
                  </label>
                  <button
                    type="submit"
                    :disabled="actionBusy"
                    class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 disabled:opacity-50"
                  >
                    上报线上事故
                  </button>
                </div>
              </form>
            </div>

            <!-- Incidents List -->
            <div class="space-y-2.5">
              <div class="text-xs font-semibold text-[var(--text-muted)] px-1">
                生产事故与热修闭环记录 ({{ runDetail?.incidents.length ?? 0 }})
              </div>
              <div
                v-if="!runDetail?.incidents.length"
                class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]"
              >
                当前项目零线上事故记录，系统运行健康。
              </div>
              <article
                v-for="inc in runDetail?.incidents ?? []"
                :key="inc.id"
                class="surface-subtle rounded-2xl p-4 space-y-2.5 text-xs"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class="font-mono px-2 py-0.5 rounded font-semibold uppercase"
                      :class="
                        inc.severity === 'critical'
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          : inc.severity === 'high'
                            ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                            : 'bg-slate-500/15'
                      "
                    >
                      {{ inc.severity }}
                    </span>
                    <span class="font-semibold text-sm">{{ inc.title }}</span>
                    <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-500/15">{{ inc.source }}</span>
                    <span v-if="inc.releaseTag" class="font-mono text-[10px] text-[var(--text-muted)]">
                      触发版本 {{ inc.releaseTag }}
                    </span>
                    <span v-if="inc.rollbackTag" class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">
                      已回滚 → {{ inc.rollbackTag }}
                    </span>
                  </div>
                  <span
                    class="px-2.5 py-0.5 rounded-full font-semibold"
                    :class="
                      inc.status === 'resolved'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : inc.status === 'hotfix_running'
                          ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                          : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    "
                  >
                    {{ incidentStatusLabel(inc.status) }}
                  </span>
                </div>

                <pre class="rounded-xl p-3 surface-card text-[11px] whitespace-pre-wrap break-words max-h-36 overflow-auto scroller m-0">{{ inc.errorDetail }}</pre>

                <div v-if="canWrite && inc.status !== 'resolved'" class="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    v-if="runDetail?.releaseTags.length && !inc.rollbackTag"
                    type="button"
                    :disabled="actionBusy"
                    class="h-8 px-3 rounded-lg font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25"
                    @click="handleInstantRollback(undefined, inc.id)"
                  >
                    先回滚止损
                  </button>
                  <button
                    v-if="inc.status !== 'hotfix_running'"
                    type="button"
                    :disabled="actionBusy"
                    class="h-8 px-3 rounded-lg font-semibold text-white bg-blue-600 hover:bg-blue-500"
                    @click="handleStartHotfix(inc.id)"
                  >
                    一键发起 AI 热修（含回归测试锁）
                  </button>
                  <button
                    type="button"
                    :disabled="actionBusy"
                    class="h-8 px-3 rounded-lg font-medium surface-card hover:bg-slate-500/15"
                    @click="handleResolveIncident(inc.id)"
                  >
                    标记已解决
                  </button>
                </div>
              </article>
            </div>
          </div>

          <!-- Tab 2: Anti-Loop Self-Heal Repairs -->
          <div v-else-if="activeTab === 'repairs'" class="space-y-3">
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
          <div v-else-if="activeTab === 'audit'" class="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div class="lg:col-span-8 space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-3 surface-subtle rounded-2xl p-3">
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

              <ol class="space-y-2 max-h-[460px] overflow-y-auto scroller pr-1">
                <li v-for="ev in filteredEvents" :key="ev.id" class="surface-subtle rounded-xl p-3 text-xs space-y-1">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="font-mono px-1.5 py-0.5 rounded bg-slate-500/15 text-[10px]">{{ ev.stageId ?? 'SYSTEM' }}</span>
                      <span class="font-semibold">{{ ev.actor }}</span>
                      <span class="text-[var(--text-muted)] font-mono text-[10px]">{{ ev.eventType }}</span>
                    </div>
                    <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ formatTime(ev.createdAt) }}</span>
                  </div>
                  <div class="text-sm leading-snug">{{ ev.message }}</div>
                </li>
              </ol>
            </div>

            <div class="lg:col-span-4 space-y-2">
              <div class="text-xs font-semibold text-[var(--text-muted)] px-1">Git 提交留痕 ({{ runDetail?.gitCommits.length ?? 0 }})</div>
              <ul class="space-y-2 max-h-[460px] overflow-y-auto scroller">
                <li v-for="c in runDetail?.gitCommits ?? []" :key="c.sha" class="surface-subtle rounded-xl p-3 text-xs space-y-1">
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
          <div v-else-if="activeTab === 'secrets'" class="space-y-4">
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
          <div v-else class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <article v-for="p in meta?.profiles ?? []" :key="p.id" class="surface-subtle rounded-2xl p-5 space-y-3">
              <div class="flex items-center justify-between gap-2">
                <h3 class="text-base font-semibold">{{ p.name }}</h3>
                <span class="font-mono text-xs px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">{{ p.id }}</span>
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
        </section>
      </template>
    </main>

    <CreateProjectModal
      :open="modalOpen"
      :profiles="meta?.profiles ?? []"
      :runners="meta?.runners ?? []"
      :mobile-test-targets="meta?.mobileTestTargets ?? []"
      :deploy-targets="meta?.deployTargets ?? []"
      :docker-available="Boolean(meta?.dockerAvailable)"
      :submitting="submitting"
      @close="modalOpen = false"
      @submit="handleCreateProject"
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

    <TeamAuthModal
      :open="teamModalOpen"
      :team-auth-active="Boolean(authState?.teamAuthActive)"
      :has-users="Boolean(authState?.hasUsers)"
      :current-user="meta?.currentUser ?? authState?.user ?? null"
      @close="teamModalOpen = false"
      @auth-changed="bootApp"
    />
  </div>
</template>
