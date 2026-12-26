<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ProjectRecord, StageId } from '../../src/core/types.js';
import { api } from './lib/api.js';
import {
  activeSectionStatusHint, formatLogSourceLabel, formatTime, shortStageLabel, stageDotClass, statusLabel,
  type ActiveTab,
} from './lib/workspace-helpers.js';
import { useWorkspaceState } from './composables/useWorkspaceState.js';
import { t } from './i18n/index.js';
import { translateGateCopy, translateRunnerName, translateStackOption, translateStageMeta, translateTerminalBadge } from './i18n/meta-translations.js';
import AuthLoginScreen from './components/AuthLoginScreen.vue';
import ConfirmDialog from './components/ConfirmDialog.vue';
import type { DesignStudioTab } from './components/DesignStudioModal.vue';
import GateBanner from './components/GateBanner.vue';
import LaunchpadComposer from './components/LaunchpadComposer.vue';
import LiveActivityPane from './components/LiveActivityPane.vue';
import ProjectSidebar from './components/ProjectSidebar.vue';

const CodeExplorerPane = defineAsyncComponent(() => import('./components/CodeExplorerPane.vue'));
const CommandPaletteModal = defineAsyncComponent(() => import('./components/CommandPaletteModal.vue'));
const CreateProjectModal = defineAsyncComponent(() => import('./components/CreateProjectModal.vue'));
const DesignStudioModal = defineAsyncComponent(() => import('./components/DesignStudioModal.vue'));
const OpsPanel = defineAsyncComponent(() => import('./components/OpsPanel.vue'));
const ProjectSettingsModal = defineAsyncComponent(() => import('./components/ProjectSettingsModal.vue'));
const QualityVerificationPanel = defineAsyncComponent(() => import('./components/QualityVerificationPanel.vue'));
const ReleaseCenterModal = defineAsyncComponent(() => import('./components/ReleaseCenterModal.vue'));
const RunnerSettingsModal = defineAsyncComponent(() => import('./components/RunnerSettingsModal.vue'));
const SecondaryWorkspaceTabs = defineAsyncComponent(() => import('./components/SecondaryWorkspaceTabs.vue'));
const TasteAndInspirationModal = defineAsyncComponent(() => import('./components/TasteAndInspirationModal.vue'));
const TeamAuthModal = defineAsyncComponent(() => import('./components/TeamAuthModal.vue'));
const VirtualDeviceEmulator = defineAsyncComponent(() => import('./components/VirtualDeviceEmulator.vue'));

const VALID_TABS = new Set<ActiveTab>(['gate', 'files', 'logs', 'quality', 'ops', 'repairs', 'audit', 'secrets', 'profiles']);
const readStoredTab = (): ActiveTab => {
  try {
    const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('ff-active-tab') : null;
    return saved && VALID_TABS.has(saved as ActiveTab) ? (saved as ActiveTab) : 'files';
  } catch { return 'files'; }
};
const activeTab = ref<ActiveTab>(readStoredTab());
watch(activeTab, (tab) => { try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('ff-active-tab', tab); } catch { /* ignore */ } });
const logStageFilter = ref<StageId | 'ALL'>('ALL');
const ws = useWorkspaceState(activeTab);
watch(() => ws.runDetail.value?.run.id, (id) => {
  if (id && activeTab.value === 'gate' && !ws.pendingGate.value) activeTab.value = ws.canCancel.value ? 'logs' : 'files';
});

const previewMarkdown = ref(true);
const previewDesignProto = ref(true);
const modalOpen = ref(false);
const settingsModalOpen = ref(false);
const releaseCenterOpen = ref(false);
const releaseCenterTab = ref<'device' | 'cloud' | 'store' | undefined>(undefined);
const runnerModalOpen = ref(false);
const tasteModalOpen = ref(false);
const teamModalOpen = ref(false);
const designStudioOpen = ref(false);
const designStudioTab = ref<DesignStudioTab>('prototype');
const commandPaletteOpen = ref(false);
const designExportMenuOpen = ref(false);
const artifactExportMenuOpen = ref(false);
const moreTabsMenuOpen = ref(false);
const designExportMenuRef = ref<HTMLElement | null>(null);
const artifactExportMenuRef = ref<HTMLElement | null>(null);
const moreTabsMenuRef = ref<HTMLElement | null>(null);
const mobileSidebarOpen = ref(false);
const infoDrawerOpen = ref(false);
const showIterationBox = ref(false);
const iterationChangeRequest = ref('');

function openDesignStudio(tab: DesignStudioTab = 'prototype') {
  designExportMenuOpen.value = false; artifactExportMenuOpen.value = false;
  designStudioTab.value = tab; designStudioOpen.value = true;
}

function openReleaseCenter(tab?: 'device' | 'cloud' | 'store') {
  releaseCenterTab.value = tab;
  releaseCenterOpen.value = true;
}

function handleStageCardClick(stageId: StageId) {
  if (activeTab.value === 'logs') {
    logStageFilter.value = logStageFilter.value === stageId ? 'ALL' : stageId;
    return;
  }
  const st = ws.getStageRecord(stageId)?.status;
  if (st === 'waiting_gate' && ws.pendingGate.value && ws.canWrite.value) { activeTab.value = 'gate'; return; }
  if (st === 'running') { activeTab.value = 'logs'; return; }
  if (stageId === 'S2_ARCH_DB' && ws.runDetail.value?.hasDesignPrototype) { activeTab.value = 'files'; void ws.openWorkspaceFile('.pipeline/design-prototype.html'); return; }
  activeTab.value = stageId === 'S5_STAGE_VERIFY' ? 'quality' : stageId === 'S6_DEPLOY_VERIFY' ? 'ops' : 'files';
}

function selectProject(proj: ProjectRecord) {
  ws.selectedProjectId.value = proj.id; ws.selectedRunId.value = proj.latestRunId;
  logStageFilter.value = 'ALL';
  showIterationBox.value = designExportMenuOpen.value = artifactExportMenuOpen.value = moreTabsMenuOpen.value = infoDrawerOpen.value = mobileSidebarOpen.value = false;
}

function submitIteration() {
  void ws.handleStartIteration(iterationChangeRequest.value, () => {
    iterationChangeRequest.value = '';
    showIterationBox.value = false;
  });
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

function handleMacHeaderDrag(e: MouseEvent) {
  if (e.button !== 0 || typeof document === 'undefined' || document.documentElement.dataset.ffDesktop !== 'macos') return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('button, input, a, select, textarea, [role="button"], [role="menu"]')) return;
  const bridge = (window as unknown as { webkit?: { messageHandlers?: { forgeflow?: { postMessage: (msg: unknown) => void } } } }).webkit?.messageHandlers?.forgeflow;
  bridge?.postMessage({ type: 'window_drag' });
}

type DesktopNavigatePayload = { projectId?: string; runId?: string; tab?: ActiveTab; action?: 'preview' | 'prototype' };
async function handleDesktopNavigate(payload: DesktopNavigatePayload) {
  if (payload.projectId && !ws.projects.value.some((p) => p.id === payload.projectId)) {
    await ws.refreshProjectsAndRun();
  }
  if (payload.projectId) {
    const target = ws.projects.value.find((p) => p.id === payload.projectId);
    if (target) selectProject(target);
    else ws.selectedProjectId.value = payload.projectId;
  }
  if (payload.runId) ws.selectedRunId.value = payload.runId;
  if (payload.tab && VALID_TABS.has(payload.tab)) activeTab.value = payload.tab;
  if (payload.action === 'preview' || payload.action === 'prototype') {
    await ws.refreshSelectedRun();
    if (payload.action === 'prototype') {
      activeTab.value = 'files';
      await ws.openWorkspaceFile('.pipeline/design-prototype.html');
    } else if (ws.isAppCodeBuiltForPreview.value) {
      await ws.handleStartPreview();
    } else if (ws.runDetail.value?.hasDesignPrototype) {
      activeTab.value = 'files';
      await ws.openWorkspaceFile('.pipeline/design-prototype.html');
    }
  }
}

watch(
  [() => ws.selectedProjectId.value, () => ws.selectedRunId.value],
  ([projectId, runId]) => {
    if (typeof document === 'undefined' || document.documentElement.dataset.ffDesktop !== 'macos') return;
    const bridge = (window as unknown as { webkit?: { messageHandlers?: { forgeflow?: { postMessage: (msg: unknown) => void } } } }).webkit?.messageHandlers?.forgeflow;
    bridge?.postMessage({ type: 'select_context', projectId: projectId ?? null, runId: runId ?? null });
  },
  { immediate: true }
);

onMounted(() => {
  window.addEventListener('click', handleGlobalClick);
  window.addEventListener('keydown', handleGlobalKeydown);
  (window as unknown as { __ffDesktopNavigate?: typeof handleDesktopNavigate }).__ffDesktopNavigate = handleDesktopNavigate;
});
onBeforeUnmount(() => {
  window.removeEventListener('click', handleGlobalClick);
  window.removeEventListener('keydown', handleGlobalKeydown);
  delete (window as unknown as { __ffDesktopNavigate?: typeof handleDesktopNavigate }).__ffDesktopNavigate;
});
</script>

<template>
  <div v-if="ws.requiresLogin.value" class="min-h-dvh grid place-items-center p-6">
    <AuthLoginScreen :auth-state="ws.authState.value" :login-error="ws.loginError.value" @login="ws.handleTeamLogin" @open-bootstrap="teamModalOpen = true" />
    <DesignStudioModal :open="designStudioOpen" :project="ws.selectedProject.value" :can-write="ws.canWrite.value" :has-built-run="ws.isAppCodeBuiltForPreview.value" :initial-tab="designStudioTab" @close="designStudioOpen = false" @saved="ws.handleDesignStudioSaved" />
    <TeamAuthModal :open="teamModalOpen" :team-auth-active="Boolean(ws.authState.value?.teamAuthActive)" :has-users="Boolean(ws.authState.value?.hasUsers)" :requires-bootstrap-token="Boolean(ws.authState.value?.requiresBootstrapToken)" :current-user="ws.authState.value?.user ?? null" @close="teamModalOpen = false" @auth-changed="ws.bootApp" />
  </div>

  <div v-else class="h-dvh overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
    <ProjectSidebar
      v-model:mobile-open="mobileSidebarOpen"
      :projects="ws.projects.value"
      :selected-project-id="ws.selectedProjectId.value"
      :meta="ws.meta.value"
      :can-write="ws.canWrite.value"
      :is-admin="ws.isAdmin.value"
      :sse-connected="ws.sseConnected.value"
      :theme-preference="ws.themePreference.value"
      :theme-label="ws.themeLabel.value"
      @go-home="ws.selectedProjectId.value = null"
      @create-click="ws.selectedProjectId.value ? (ws.selectedProjectId.value = null) : (modalOpen = true)"
      @open-palette="commandPaletteOpen = true"
      @cycle-theme="ws.cycleThemePreference"
      @toggle-locale="ws.cycleLocale"
      @select-project="selectProject"
      @delete-project="ws.handleDeleteProject"
      @open-runners="runnerModalOpen = true"
      @open-taste-studio="tasteModalOpen = true"
      @open-team="teamModalOpen = true"
    />

    <main class="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
      <div v-if="!ws.browserOnline.value || ws.sseDisconnected.value" role="status" aria-live="polite" class="shrink-0 px-3 sm:px-4 py-1.5 bg-amber-500/12 ff-hairline-b flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200">
        <span class="truncate"><strong>{{ !ws.browserOnline.value ? t('离线状态', 'Offline') : t('实时流重连中', 'Reconnecting') }}：</strong>{{ t('网络恢复后自动同步最新进度。', 'Live updates will sync automatically once back online.') }}</span>
        <button type="button" class="h-6 px-2.5 rounded-md font-medium bg-amber-600 text-white hover:bg-amber-500 shrink-0 text-[11px] ff-press" @click="ws.bootApp">{{ t('重连', 'Retry') }}</button>
      </div>

      <Transition name="ff-toast">
        <div v-if="ws.toastMessage.value" role="status" class="fixed bottom-4 right-4 z-50 rounded-xl px-3.5 py-2.5 text-xs font-medium surface-card shadow-xl flex items-center gap-2 cursor-pointer ff-press" @click="ws.toastMessage.value = null">
          <span class="h-1.5 w-1.5 rounded-full bg-[var(--text-primary)] shrink-0" aria-hidden="true"></span><span>{{ ws.toastMessage.value }}</span>
        </div>
      </Transition>

      <template v-if="!ws.selectedProject.value">
        <header class="lg:hidden shrink-0 h-12 px-3 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2">
          <button type="button" :aria-label="t('打开项目侧栏', 'Open sidebar')" class="ff-hit-40 ff-btn-ghost h-8 w-8 rounded-lg grid place-items-center" @click="mobileSidebarOpen = true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <span class="text-xs font-semibold">ForgeFlow</span>
          <div class="flex items-center gap-1">
            <button type="button" :aria-label="t('切换语言为英文', 'Switch language to Chinese')" class="ff-hit-40 ff-btn-ghost h-8 px-2 rounded-lg text-[11px] font-semibold" @click="ws.cycleLocale">{{ ws.locale.value === 'zh' ? 'EN' : '中' }}</button>
            <button type="button" :aria-label="t('打开命令面板', 'Open command palette')" class="ff-hit-40 ff-btn-ghost h-8 px-2 rounded-lg text-[11px]" @click="commandPaletteOpen = true">⌘K</button>
          </div>
        </header>
        <LaunchpadComposer :can-write="ws.canWrite.value" :is-admin="ws.isAdmin.value" :submitting="ws.submitting.value" :runners="ws.meta.value?.runners ?? []" :preferred-runner-id="ws.preferredRunnerId.value" :docker-available="Boolean(ws.meta.value?.dockerAvailable)" @submit="(p) => ws.handleCreateProject(p, () => { modalOpen = false; })" @open-advanced-modal="modalOpen = true" @open-runner-settings="runnerModalOpen = true" />
      </template>

      <template v-else>
        <header class="shrink-0 h-12 px-2.5 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2 ff-macos-drag-strip" @mousedown="handleMacHeaderDrag">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <button type="button" :aria-label="t('打开项目侧栏', 'Open sidebar')" class="lg:hidden ff-hit-40 ff-btn-ghost h-8 w-8 rounded-lg grid place-items-center shrink-0" @click="mobileSidebarOpen = true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>
            <h1 class="text-sm font-semibold tracking-tight whitespace-nowrap truncate min-w-0 flex-1 sm:flex-none sm:max-w-[260px]" :title="ws.selectedProject.value.name">{{ ws.selectedProject.value.name }}</h1>
            <span class="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] shrink-0">
              <span class="h-1.5 w-1.5 rounded-full" :class="stageDotClass(ws.runDetail.value?.run.status ?? ws.selectedProject.value.status)"></span>
              <span>{{ statusLabel(ws.runDetail.value?.run.status ?? ws.selectedProject.value.status) }}</span>
            </span>
            <span class="hidden md:inline-flex text-[11px] px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] font-mono shrink-0">{{ translateTerminalBadge(ws.activeTerminalSpec.value.shortBadge) }}</span>
            <button type="button" :aria-expanded="infoDrawerOpen" :title="t('展开需求原文、技术栈选型与运行遥测', 'Toggle requirement details, stack & telemetry')" class="h-6 px-1.5 rounded-md text-[11px] ff-btn-ghost inline-flex items-center gap-1 shrink-0 tabular-nums" :class="infoDrawerOpen ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[var(--text-primary)]' : ''" @click="infoDrawerOpen = !infoDrawerOpen">
              <span>v{{ ws.runDetail.value?.run.iterationNo ?? 1 }}</span><span class="text-[9px] opacity-70">{{ infoDrawerOpen ? '▴' : '▾' }}</span>
            </button>
          </div>

          <div class="flex items-center gap-1 shrink-0">
            <button v-if="ws.canWrite.value" type="button" :disabled="ws.canCancel.value" :title="ws.canCancel.value ? t('当前流水线正在运行，请等待完成或中止后再发起新迭代', 'Pipeline is currently running — wait or stop before starting a new iteration') : ''" class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost disabled:opacity-40 disabled:pointer-events-none" @click="showIterationBox = !showIterationBox">{{ t('+ 迭代', '+ Iterate') }}</button>
            <button v-if="ws.selectedProject.value" type="button" class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost" @click="openReleaseCenter()">{{ t('发布与上架', 'Release') }}</button>

            <div v-if="ws.selectedProject.value && (ws.hasExportableDesign.value || ws.canWrite.value)" ref="designExportMenuRef" class="relative hidden sm:block">
              <button type="button" aria-haspopup="menu" :aria-expanded="designExportMenuOpen" class="h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost inline-flex items-center gap-1" @click.stop="designExportMenuOpen = !designExportMenuOpen; artifactExportMenuOpen = moreTabsMenuOpen = false">
                <span>{{ t('设计稿', 'Design') }}</span><span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
              </button>
              <Transition name="ff-menu">
                <div v-if="designExportMenuOpen" role="menu" :aria-label="t('设计稿导出与编辑', 'Design export & edit')" class="absolute right-0 mt-1.5 w-60 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5">
                  <button v-if="ws.canWrite.value" type="button" role="menuitem" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left" @click="openDesignStudio('prototype')">
                    <span>{{ t('打开设计工作室…', 'Open Design Studio…') }}</span><span class="text-[10px] text-[var(--text-muted)]">{{ t('编辑/导入', 'Edit/Import') }}</span>
                  </button>
                  <div v-if="ws.canWrite.value && ws.runDetail.value && ws.hasExportableDesign.value" class="my-1 ff-hairline-t"></div>
                  <template v-if="ws.runDetail.value && ws.hasExportableDesign.value">
                    <button v-if="ws.runDetail.value.hasDesignPrototype && ws.isMobileTerminalPreview.value" type="button" role="menuitem" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left" @click="designExportMenuOpen = false; ws.openVirtualDevicePreview()"><span>{{ t('虚拟真机预览', 'Virtual Device Preview') }}</span><span class="text-[10px] text-[var(--text-muted)]">{{ t('真机', 'Device') }}</span></button>
                    <a v-else-if="ws.runDetail.value.hasDesignPrototype" role="menuitem" :href="api.designPrototypeUrl(ws.runDetail.value.run.id, null, ws.runDetail.value.designSpec?.generatedAt ?? '')" target="_blank" rel="noopener noreferrer" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>{{ t('新窗口预览', 'Open Preview') }}</span><span class="text-[10px] text-[var(--text-muted)]">↗</span></a>
                    <a v-if="ws.runDetail.value.hasDesignPrototype" role="menuitem" :href="api.designPrototypeUrl(ws.runDetail.value.run.id, null, ws.runDetail.value.designSpec?.generatedAt ?? '', true)" download class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>{{ t('下载交互原型', 'Download Prototype') }}</span><span class="text-[10px] text-[var(--text-muted)]">.html</span></a>
                    <button v-if="ws.canExportFigmaDesign.value" type="button" role="menuitem" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors text-left" @click="designExportMenuOpen = false; ws.handleCopyDesignToFigma(ws.runDetail.value.run.id)"><span>{{ t('复制至 Figma', 'Copy to Figma') }}</span><span class="text-[10px] text-[var(--text-muted)]">⌘V</span></button>
                    <a v-if="ws.canExportFigmaDesign.value" role="menuitem" :href="api.designFigmaSvgUrl(ws.runDetail.value.run.id, { rev: ws.runDetail.value.designSpec?.generatedAt ?? '', download: true })" download class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>{{ t('导出 Figma 图层', 'Export Figma Layers') }}</span><span class="text-[10px] text-[var(--text-muted)]">.svg</span></a>
                    <a v-if="ws.canExportFigmaDesign.value" role="menuitem" :href="api.designFigmaTokensUrl(ws.runDetail.value.run.id, true)" download class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="designExportMenuOpen = false"><span>{{ t('导出 Variables', 'Export Variables') }}</span><span class="text-[10px] text-[var(--text-muted)]">.json</span></a>
                  </template>
                </div>
              </Transition>
            </div>

            <div v-if="ws.runDetail.value" ref="artifactExportMenuRef" class="relative hidden sm:block">
              <button type="button" aria-haspopup="menu" :aria-expanded="artifactExportMenuOpen" class="h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost inline-flex items-center gap-1" @click.stop="artifactExportMenuOpen = !artifactExportMenuOpen; designExportMenuOpen = moreTabsMenuOpen = false">
                <span>{{ t('导出', 'Export') }}</span><span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
              </button>
              <Transition name="ff-menu">
                <div v-if="artifactExportMenuOpen" role="menu" :aria-label="t('工程导出菜单', 'Project export menu')" class="absolute right-0 mt-1.5 w-60 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5">
                  <a v-if="ws.activeTerminalFormFactor.value !== 'api'" role="menuitem" :href="api.getTerminalExportUrl(ws.runDetail.value.run.id)" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs font-medium hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="artifactExportMenuOpen = false"><span>{{ ws.isMobileTerminalPreview.value ? `${translateTerminalBadge(ws.activeTerminalSpec.value.shortBadge)} ${t('工程包', 'Bundle')}` : t('Vite 编译工程包', 'Built Web Bundle') }}</span><span class="text-[10px] text-[var(--text-muted)]">.tar.gz</span></a>
                  <a role="menuitem" :href="api.getDownloadUrl(ws.runDetail.value.run.id)" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="artifactExportMenuOpen = false"><span>{{ t('完整工作区源码', 'Full Workspace Source') }}</span><span class="text-[10px] text-[var(--text-muted)]">.tar.gz</span></a>
                  <a role="menuitem" :href="api.getExportUrl(ws.runDetail.value.run.id)" class="flex items-center justify-between w-full px-3 py-2 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/6 transition-colors" @click="artifactExportMenuOpen = false"><span>{{ t('审计与验收报告', 'Audit & QA Report') }}</span><span class="text-[10px] text-[var(--text-muted)]">.md</span></a>
                </div>
              </Transition>
            </div>

            <button v-if="ws.canWrite.value" type="button" :title="t('项目设置与技术栈', 'Project settings & stack')" :aria-label="t('项目设置', 'Project settings')" class="ff-hit-40 ff-btn-ghost h-7 w-7 rounded-md grid place-items-center" @click="settingsModalOpen = true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></svg>
            </button>

            <template v-if="ws.canWrite.value">
              <button v-if="ws.canResume.value" type="button" class="h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1" @click="ws.handleResumeRun">{{ t('断点续跑', 'Resume') }}</button>
              <button v-else-if="ws.canCancel.value" type="button" class="h-7 px-2.5 rounded-md text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/18 ff-press ml-1" @click="ws.handleCancelRun">{{ t('中止', 'Stop') }}</button>
              <template v-else-if="ws.runDetail.value">
                <button v-if="ws.isMobileTerminalPreview.value && (ws.isAppCodeBuiltForPreview.value || ws.runDetail.value.hasDesignPrototype)" type="button" :disabled="ws.previewBusy.value" class="inline-flex items-center h-7 px-3 rounded-md text-xs font-medium ff-btn-primary disabled:opacity-50 ml-1" @click="ws.openVirtualDevicePreview">{{ ws.previewBusy.value ? t('启动中…', 'Starting…') : t('虚拟真机', 'Device') }}</button>
                <template v-else-if="ws.isAppCodeBuiltForPreview.value && ws.runDetail.value.livePreview?.active">
                  <button type="button" class="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium ff-btn-primary ml-1" @click="activeTab = 'files'; ws.inlineWebPreviewOpen.value = true"><span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span><span>{{ t('实时预览', 'Live App') }}</span></button>
                  <a :href="ws.runDetail.value.livePreview.previewUrl" target="_blank" rel="noopener noreferrer" :title="t('在新浏览器窗口打开预览', 'Open preview in new tab')" class="inline-flex items-center h-7 px-2 rounded-md text-xs font-medium ff-btn-ghost">↗</a>
                </template>
                <button v-else-if="ws.isAppCodeBuiltForPreview.value" type="button" :disabled="ws.previewBusy.value" class="h-7 px-3 rounded-md text-xs font-medium ff-btn-primary disabled:opacity-50 ml-1" @click="ws.handleStartPreview">{{ ws.previewBusy.value ? t('启动中…', 'Starting…') : t('启动预览', 'Start Preview') }}</button>
                <button v-else-if="ws.runDetail.value.hasDesignPrototype" type="button" class="inline-flex items-center h-7 px-3 rounded-md text-xs font-medium ff-btn-primary ml-1" @click="activeTab = 'files'; ws.inlineWebPreviewOpen.value = false; previewDesignProto = true; ws.openWorkspaceFile('.pipeline/design-prototype.html')">{{ t('预览设计稿', 'Prototype') }}</button>
              </template>
            </template>
          </div>
        </header>

        <div v-if="infoDrawerOpen && ws.runDetail.value" class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-elevated)]/60 text-xs flex flex-wrap items-start justify-between gap-3">
          <p class="m-0 text-[var(--text-primary)]/90 leading-relaxed max-w-3xl">{{ ws.selectedProject.value.requirement }}</p>
          <div class="flex flex-wrap items-center gap-2 shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
            <select v-if="ws.runDetail.value.runs.length > 1" v-model="ws.selectedRunId.value" :aria-label="t('切换历史迭代', 'Switch iteration')" class="ff-input !h-6 !py-0 !px-2 !text-[11px] !w-auto">
              <option v-for="r in ws.runDetail.value.runs" :key="r.id" :value="r.id">v{{ r.iterationNo }} · {{ statusLabel(r.status) }}</option>
            </select>
            <span>{{ t('耗时', 'Duration') }} <strong class="text-[var(--text-primary)] font-medium">{{ (ws.runDetail.value.run.durationMs / 1000).toFixed(2) }}s</strong></span>
            <span>{{ t('成本', 'Cost') }} <strong class="text-[var(--text-primary)] font-medium">${{ ws.runDetail.value.run.estimatedCostUsd.toFixed(4) }}/${{ ws.runDetail.value.run.maxBudgetUsd.toFixed(2) }}</strong></span>
            <span v-if="ws.runDetail.value.qualityScorecard">{{ t('质量', 'Quality') }} <strong class="text-[var(--text-primary)] font-medium">{{ ws.runDetail.value.qualityScorecard.overallScore }}/100</strong></span>
            <button v-if="ws.selectedProjectStackPlan.value" type="button" class="underline decoration-dotted hover:text-[var(--text-primary)]" @click="settingsModalOpen = true">{{ translateStackOption(ws.selectedProjectStackPlan.value.frontend, 'fe').shortName }} · {{ translateStackOption(ws.selectedProjectStackPlan.value.backend, 'be').shortName }}</button>
            <button v-if="ws.runDetail.value.livePreview?.active && ws.canWrite.value" type="button" class="text-rose-600 dark:text-rose-400 hover:underline" @click="ws.handleStopPreview">{{ t('回收预览实例', 'Stop Preview') }}</button>
          </div>
        </div>

        <div v-if="showIterationBox && ws.canWrite.value" class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-elevated)]/70 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <input id="change-req-input" v-model="iterationChangeRequest" type="text" :placeholder="t(`输入 v${(ws.runDetail.value?.run.iterationNo ?? 1) + 1} 增量迭代需求，例如：新增 CSV 导出与优先级筛选…`, `Describe changes for v${(ws.runDetail.value?.run.iterationNo ?? 1) + 1}, e.g. add CSV export and priority filters…`)" class="ff-input !h-8 !py-0 text-xs flex-1" @keydown.enter.prevent="submitIteration" />
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="h-8 px-2.5 rounded-md text-xs ff-btn-ghost" @click="showIterationBox = false">{{ t('取消', 'Cancel') }}</button>
            <button type="button" class="h-8 px-3 rounded-md text-xs font-medium ff-btn-primary" @click="submitIteration">{{ t('启动迭代', 'Start Iteration') }}</button>
          </div>
        </div>

        <div class="shrink-0 relative h-10 px-2.5 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-3">
          <div class="flex items-center h-full min-w-0 flex-1 xl:flex-none">
            <div role="tablist" :aria-label="t('工作台视图', 'Workspace views')" class="flex items-center gap-0.5 sm:gap-1 h-full overflow-x-auto scroller-x min-w-0">
              <button v-for="tab in ws.primaryWorkspaceTabs.value" :key="tab.id" role="tab" :aria-selected="activeTab === tab.id" type="button" class="relative h-full px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors" :class="activeTab === tab.id ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="activeTab = tab.id">
                <span v-if="tab.accent === 'gate'" class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                <span>{{ tab.label }}</span>
                <span v-if="tab.count !== undefined" class="text-[10px] tabular-nums opacity-65">{{ tab.count }}</span>
                <span v-if="activeTab === tab.id" aria-hidden="true" class="absolute bottom-0 left-1.5 right-1.5 h-[2px] rounded-t-full bg-[var(--text-primary)]"></span>
              </button>
            </div>
            <div ref="moreTabsMenuRef" class="relative h-full flex items-center shrink-0">
              <button type="button" aria-haspopup="menu" :aria-expanded="moreTabsMenuOpen" class="relative h-full px-2 sm:px-2.5 text-xs whitespace-nowrap shrink-0 inline-flex items-center gap-1 transition-colors" :class="ws.activeSecondaryTab.value ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click.stop="moreTabsMenuOpen = !moreTabsMenuOpen; designExportMenuOpen = artifactExportMenuOpen = false">
                <span>{{ ws.activeSecondaryTab.value ? ws.activeSecondaryTab.value.label : t('更多', 'More') }}</span><span class="text-[9px] opacity-65" aria-hidden="true">▾</span>
                <span v-if="ws.activeSecondaryTab.value" aria-hidden="true" class="absolute bottom-0 left-1.5 right-1.5 h-[2px] rounded-t-full bg-[var(--text-primary)]"></span>
              </button>
              <Transition name="ff-menu">
                <div v-if="moreTabsMenuOpen" role="menu" :aria-label="t('更多工程视图', 'More engineering views')" class="absolute right-0 sm:left-0 sm:right-auto top-full mt-1 w-52 rounded-2xl surface-card shadow-2xl p-1.5 z-40 space-y-0.5">
                  <button v-for="tab in ws.secondaryWorkspaceTabs.value" :key="tab.id" type="button" role="menuitem" class="w-full px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors text-left" :class="activeTab === tab.id ? 'bg-black/[0.06] dark:bg-white/[0.09] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'" @click="activeTab = tab.id; moreTabsMenuOpen = false">
                    <span>{{ tab.label }}</span><span v-if="tab.count !== undefined" class="text-[10px] tabular-nums opacity-70">{{ tab.count }}</span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>

          <nav :aria-label="t('六阶段工程进度', 'Six-stage pipeline progress')" class="hidden md:flex items-center gap-0.5 shrink-0">
            <button v-for="stage in ws.meta.value?.stages ?? []" :key="stage.id" type="button" :title="`S${stage.order} ${translateStageMeta(stage).label} · ${statusLabel(ws.getStageRecord(stage.id)?.status ?? 'pending')}${ws.getStageRecord(stage.id)?.commitSha ? ' · ' + ws.getStageRecord(stage.id)?.commitSha?.slice(0, 7) : ''}`" class="h-6 px-1.5 xl:px-2 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors ff-press" :class="ws.getStageRecord(stage.id)?.status === 'waiting_gate' ? 'text-amber-700 dark:text-amber-300 bg-amber-500/12 font-medium' : ws.getStageRecord(stage.id)?.status === 'running' ? 'text-blue-600 dark:text-blue-300 bg-blue-500/10 font-medium' : ws.getStageRecord(stage.id)?.status === 'completed' ? 'text-[var(--text-primary)]/85 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]' : 'text-[var(--text-muted)]/65 hover:text-[var(--text-muted)]'" @click="handleStageCardClick(stage.id)">
              <span v-if="ws.getStageRecord(stage.id)?.status === 'completed'" class="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold" aria-hidden="true">✓</span>
              <span v-else class="h-1.5 w-1.5 rounded-full shrink-0" :class="stageDotClass(ws.getStageRecord(stage.id)?.status ?? 'pending')"></span>
              <span class="tabular-nums font-mono text-[10.5px] xl:hidden">S{{ stage.order }}</span>
              <span class="tabular-nums" :class="['running', 'waiting_gate', 'failed'].includes(ws.getStageRecord(stage.id)?.status ?? '') ? 'inline xl:hidden' : 'hidden'">{{ shortStageLabel(stage.order, translateStageMeta(stage).label).replace(/^S\d\s*/, '') }}</span>
              <span class="tabular-nums hidden xl:inline">{{ shortStageLabel(stage.order, translateStageMeta(stage).label) }}</span>
            </button>
          </nav>

          <div class="pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] overflow-hidden" aria-hidden="true">
            <div class="h-full w-full bg-[var(--text-primary)]/25 origin-left transition-transform duration-300 ease-out" :style="{ transform: `scaleX(${ws.pipelineProgressRatio.value})` }"></div>
          </div>
        </div>

        <div v-if="ws.canCancel.value && ws.runDetail.value" role="status" aria-live="polite" class="shrink-0 h-8 px-3 sm:px-4 ff-hairline-b bg-blue-500/[0.06] flex items-center justify-between gap-2 text-[11px]">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <span class="relative flex h-1.5 w-1.5 shrink-0"><span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span><span class="relative inline-flex rounded-full h-1.5 w-1.5 bg-blue-500"></span></span>
            <span class="font-medium text-blue-700 dark:text-blue-300 shrink-0">{{ ws.currentRunningStageLabel.value }}</span>
            <span class="font-mono text-[var(--text-muted)] truncate">{{ ws.latestLiveActivityLine.value }}</span>
          </div>
          <div class="flex items-center gap-2.5 shrink-0 tabular-nums">
            <span v-if="ws.mergedLogSections.value.length" class="text-[var(--text-muted)] font-mono">{{ ws.formatSectionElapsed(ws.mergedLogSections.value.at(-1)!.timestamp) }}</span>
            <span v-if="ws.runDetail.value.run.estimatedCostUsd > 0" class="hidden sm:inline text-[var(--text-muted)] font-mono">${{ ws.runDetail.value.run.estimatedCostUsd.toFixed(3) }}</span>
            <button v-if="activeTab !== 'logs'" type="button" class="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline" @click="activeTab = 'logs'">{{ t('查看日志 →', 'View Logs →') }}</button>
          </div>
        </div>

        <div v-if="ws.pendingGate.value && ws.canWrite.value && activeTab !== 'gate'" role="status" class="shrink-0 h-8 px-3 sm:px-4 ff-hairline-b bg-amber-500/[0.08] flex items-center justify-between gap-2 text-[11px]">
          <div class="flex items-center gap-2 min-w-0"><span class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span><span class="font-medium text-amber-800 dark:text-amber-200 truncate">{{ translateGateCopy(ws.pendingGate.value).title }}</span></div>
          <button type="button" class="font-medium text-amber-800 dark:text-amber-200 hover:underline shrink-0" @click="activeTab = 'gate'">{{ t('回到审阅 →', 'Review Gate →') }}</button>
        </div>

        <div v-if="ws.runDetail.value?.run.errorMessage" class="shrink-0 px-3 sm:px-4 py-2 ff-hairline-b bg-rose-500/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
          <div class="min-w-0 flex-1"><strong>{{ t('运行异常：', 'Run Error: ') }}</strong> {{ ws.runDetail.value.run.errorMessage }}<span v-if="ws.selectedProjectRunnerInfo.value && !ws.selectedProjectRunnerInfo.value.available" class="ml-1 opacity-85">({{ translateRunnerName(ws.selectedProjectRunnerInfo.value) }} {{ t('未就绪', 'unconfigured') }})</span></div>
          <div v-if="ws.canWrite.value && ws.runDetail.value.run.status === 'failed'" class="flex items-center gap-1.5 shrink-0">
            <button v-if="ws.selectedProjectRunnerInfo.value?.available" type="button" :disabled="ws.actionBusy.value" class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50" @click="ws.handleResumeRun">{{ t('重试续跑', 'Retry / Resume') }}</button>
            <button v-else-if="ws.alternateReadyRealRunner.value" type="button" :disabled="ws.actionBusy.value" class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50" @click="ws.handleSwitchRunnerAndResume(ws.alternateReadyRealRunner.value.id)">{{ t('切换 ', 'Use ') }}{{ translateRunnerName(ws.alternateReadyRealRunner.value) }}</button>
            <button v-if="ws.isAdmin.value" type="button" class="h-6 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="runnerModalOpen = true">{{ t('配置模型', 'Models') }}</button>
          </div>
        </div>

        <section class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]">
          <div class="flex-1 min-h-0 overflow-hidden flex flex-col">
            <div v-if="activeTab === 'gate' && ws.pendingGate.value && ws.canWrite.value" class="flex-1 min-h-0 flex flex-col overflow-hidden">
              <GateBanner :gate="ws.pendingGate.value" :busy="ws.gateBusy.value" :preview-busy="ws.previewBusy.value" :run-id="ws.runDetail.value?.run.id" :terminal-form-factor="ws.activeTerminalFormFactor.value" :design-spec="ws.runDetail.value?.designSpec" :design-creativity="ws.selectedProject.value?.designCreativity ?? 50" :design-variants="ws.runDetail.value?.designVariants ?? null" :has-design-prototype="ws.runDetail.value?.hasDesignPrototype" :design-refs="ws.runDetail.value?.designRefs" :gate-digest="ws.runDetail.value?.gateDigest" :live-preview="ws.runDetail.value?.livePreview" :available-aesthetic-elements="ws.meta.value?.designCatalog?.aestheticElements" :available-motion-presets="ws.meta.value?.designCatalog?.motionPresets" :available-topologies="ws.meta.value?.designCatalog?.topologies" @resolve="ws.handleResolveGate" @start-preview="ws.handleStartPreview" @stop-preview="ws.handleStopPreview" @open-virtual-device="ws.openVirtualDevicePreview" @open-release-center="openReleaseCenter()" @open-taste-studio="tasteModalOpen = true" @open-design-studio="openDesignStudio($event ?? 'prototype')" @view-logs="activeTab = 'logs'" @update-design="ws.handleUpdateDesignComposition" />
            </div>

            <CodeExplorerPane v-else-if="activeTab === 'files'" v-model:show-live-app="ws.inlineWebPreviewOpen.value" :run-detail="ws.runDetail.value" :project-id="ws.selectedProject.value?.id ?? null" :selected-file-path="ws.selectedFilePath.value" :file-content="ws.fileContent.value" :file-loading="ws.fileLoading.value" :can-write="ws.canWrite.value" :preview-design-proto="previewDesignProto" :preview-markdown="previewMarkdown" :is-design-prototype-file="ws.isDesignPrototypeFile.value" :is-design-figma-svg-file="ws.isDesignFigmaSvgFile.value" :is-design-tokens-file="ws.isDesignTokensFile.value" :is-markdown-file="ws.isMarkdownFile.value" :is-mobile-terminal-preview="ws.isMobileTerminalPreview.value" :is-app-built="ws.isAppCodeBuiltForPreview.value" :live-preview="ws.runDetail.value?.livePreview" :preview-busy="ws.previewBusy.value" :active-terminal-spec="ws.activeTerminalSpec.value" :markdown-blocks="ws.markdownBlocks.value" @select-file="ws.openWorkspaceFile" @update:preview-design-proto="previewDesignProto = $event" @update:preview-markdown="previewMarkdown = $event" @start-preview="ws.handleStartPreview" @stop-preview="ws.handleStopPreview" @copy-figma="ws.handleCopyDesignToFigma" @open-design-studio="openDesignStudio" />

            <LiveActivityPane v-else-if="activeTab === 'logs'" v-model:stage-filter="logStageFilter" :sections="ws.mergedLogSections.value" :run-id="ws.runDetail.value?.run.id ?? null" :can-cancel="ws.canCancel.value && ws.runDetail.value?.run.status === 'running'" :live-elapsed-label="ws.mergedLogSections.value.length ? ws.formatSectionElapsed(ws.mergedLogSections.value.at(-1)!.timestamp) : '0s'" :format-stage-label="ws.formatLogStageLabel" :format-source-label="formatLogSourceLabel" :format-time="formatTime" :summarize-running-section="activeSectionStatusHint" @open-audit="activeTab = 'audit'" @clear-logs="ws.liveLogs.value = []" @open-file="(fp) => { activeTab = 'files'; ws.openWorkspaceFile(fp); }" />

            <div v-else-if="activeTab === 'quality'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5"><div class="max-w-5xl mx-auto"><QualityVerificationPanel :run-detail="ws.runDetail.value" :is-mobile-terminal="ws.isMobileTerminalPreview.value" :terminal-spec="ws.activeTerminalSpec.value" :live-preview="ws.runDetail.value?.livePreview" :preview-busy="ws.previewBusy.value" :can-write="ws.canWrite.value" :is-app-built="ws.isAppCodeBuiltForPreview.value" @start-preview="ws.handleStartPreview" @stop-preview="ws.handleStopPreview" /></div></div>

            <div v-else-if="activeTab === 'ops'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
              <div class="max-w-5xl mx-auto">
                <OpsPanel :selected-project="ws.selectedProject.value" :run-detail="ws.runDetail.value" :can-write="ws.canWrite.value" :action-busy="ws.actionBusy.value" @open-settings="settingsModalOpen = true" @open-release-center="openReleaseCenter()" @probe-production="ws.handleProbeProduction" @instant-rollback="ws.handleInstantRollback" @add-flag="ws.handleAddFlag" @toggle-flag="ws.handleToggleFlag" @delete-flag="ws.handleDeleteFlag" @add-lesson="ws.handleAddLesson" @delete-lesson="ws.handleDeleteLesson" @report-incident="ws.handleReportIncident" @start-hotfix="ws.handleStartHotfix" @resolve-incident="ws.handleResolveIncident" />
              </div>
            </div>

            <SecondaryWorkspaceTabs v-else :tab="activeTab as 'repairs' | 'audit' | 'secrets' | 'profiles'" :run-detail="ws.runDetail.value" :meta="ws.meta.value" :can-write="ws.canWrite.value" :replay-step="ws.replayStep.value" @update:replay-step="ws.replayStep.value = $event" @save-secret="ws.handleSaveSecret" @delete-secret="ws.handleDeleteSecret" />
          </div>
        </section>
      </template>
    </main>

    <CreateProjectModal :open="modalOpen" :profiles="ws.meta.value?.profiles ?? []" :runners="ws.meta.value?.runners ?? []" :preferred-runner-id="ws.preferredRunnerId.value" :mobile-test-targets="ws.meta.value?.mobileTestTargets ?? []" :deploy-targets="ws.meta.value?.deployTargets ?? []" :docker-available="Boolean(ws.meta.value?.dockerAvailable)" :submitting="ws.submitting.value" @close="modalOpen = false" @open-runner-settings="runnerModalOpen = true" @submit="(p) => ws.handleCreateProject(p, () => { modalOpen = false; })" />
    <RunnerSettingsModal :open="runnerModalOpen" @close="runnerModalOpen = false" @updated="ws.handleRunnersUpdated" />
    <TasteAndInspirationModal :open="tasteModalOpen" :can-write="ws.canWrite.value" @close="tasteModalOpen = false" />
    <ProjectSettingsModal :open="settingsModalOpen" :project="ws.selectedProject.value" :runners="ws.meta.value?.runners ?? []" :mobile-test-targets="ws.meta.value?.mobileTestTargets ?? []" :deploy-targets="ws.meta.value?.deployTargets ?? []" :docker-available="Boolean(ws.meta.value?.dockerAvailable)" :saving="ws.settingsSaving.value" @close="settingsModalOpen = false" @save="(p) => ws.handleSaveProjectSettings(p, () => { settingsModalOpen = false; })" />
    <ReleaseCenterModal :open="releaseCenterOpen" :project="ws.selectedProject.value" :can-write="ws.canWrite.value" :initial-tab="releaseCenterTab" @close="releaseCenterOpen = false" @updated="ws.bootApp" />
    <DesignStudioModal :open="designStudioOpen" :project="ws.selectedProject.value" :can-write="ws.canWrite.value" :has-built-run="ws.isAppCodeBuiltForPreview.value" :initial-tab="designStudioTab" @close="designStudioOpen = false" @saved="ws.handleDesignStudioSaved" />
    <TeamAuthModal :open="teamModalOpen" :team-auth-active="Boolean(ws.authState.value?.teamAuthActive)" :has-users="Boolean(ws.authState.value?.hasUsers)" :requires-bootstrap-token="Boolean(ws.authState.value?.requiresBootstrapToken)" :current-user="ws.meta.value?.currentUser ?? ws.authState.value?.user ?? null" @close="teamModalOpen = false" @auth-changed="ws.bootApp" />
    <CommandPaletteModal :open="commandPaletteOpen" :projects="ws.projects.value" :selected-project-id="ws.selectedProjectId.value" :can-write="ws.canWrite.value" :is-admin="ws.isAdmin.value" :has-active-project="Boolean(ws.selectedProject.value)" :theme-label="ws.themeLabel.value" @close="commandPaletteOpen = false" @select-project="selectProject" @create-project="modalOpen = true" @open-runners="runnerModalOpen = true" @open-settings="settingsModalOpen = true" @open-design-studio="openDesignStudio('prototype')" @open-team="teamModalOpen = true" @switch-tab="(tab) => (activeTab = tab)" @toggle-theme="ws.cycleThemePreference" @toggle-locale="ws.cycleLocale" />
    <ConfirmDialog :open="ws.confirmDialogState.value.open" :title="ws.confirmDialogState.value.title" :message="ws.confirmDialogState.value.message" :confirm-label="ws.confirmDialogState.value.confirmLabel" :danger="ws.confirmDialogState.value.danger" @confirm="ws.settleConfirmDialog(true)" @cancel="ws.settleConfirmDialog(false)" />
    <div v-if="ws.virtualDeviceOpen.value && ws.runDetail.value" class="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" :aria-label="t('内置虚拟真机', 'Virtual Device')" @click.self="ws.virtualDeviceOpen.value = false">
      <div class="w-full max-w-5xl max-h-[92dvh] overflow-y-auto scroller rounded-2xl surface-card shadow-2xl p-4 space-y-3">
        <div class="flex items-center justify-between gap-2 pb-2 ff-hairline-b">
          <div class="text-sm font-semibold">{{ ws.selectedProject.value?.name }} · {{ t('内置高拟真虚拟真机', 'Built-in Virtual Device') }}</div>
          <button type="button" :aria-label="t('关闭虚拟真机', 'Close virtual device')" class="h-8 w-8 rounded-lg ff-btn-ghost grid place-items-center" @click="ws.virtualDeviceOpen.value = false">✕</button>
        </div>
        <VirtualDeviceEmulator :run-detail="ws.runDetail.value" :terminal-spec="ws.activeTerminalSpec.value" :live-preview="ws.runDetail.value.livePreview" :preview-busy="ws.previewBusy.value" :can-write="ws.canWrite.value" :prefer-prototype="!ws.isAppCodeBuiltForPreview.value" @start-preview="ws.handleStartPreview" @stop-preview="ws.handleStopPreview" />
      </div>
    </div>
  </div>
</template>
