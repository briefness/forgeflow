<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ProjectRecord } from '../../../src/core/types.js';
import type { MetaPayload } from '../lib/api.js';
import { formatTime, stageDotClass, statusLabel, type ThemePreference } from '../lib/workspace-helpers.js';
import { locale, t } from '../i18n/index.js';
import { translateActorName } from '../i18n/meta-translations.js';

const props = defineProps<{
  mobileOpen: boolean;
  projects: ProjectRecord[];
  selectedProjectId: string | null;
  meta: MetaPayload | null;
  canWrite: boolean;
  isAdmin: boolean;
  sseConnected: boolean;
  themePreference: ThemePreference;
  themeLabel: string;
}>();

const emit = defineEmits<{
  'update:mobileOpen': [value: boolean];
  goHome: [];
  createClick: [];
  openPalette: [];
  cycleTheme: [];
  toggleLocale: [];
  selectProject: [project: ProjectRecord];
  deleteProject: [project: ProjectRecord];
  openRunners: [];
  openTasteStudio: [];
  openTeam: [];
}>();

const searchQuery = ref('');

function projectTerminalShortTag(proj: ProjectRecord): string {
  const pid = proj.resolvedProfileId ?? proj.requestedProfileId;
  if (pid === 'api-service') return 'API';
  if (/小程序|taro|uniapp|微信/i.test(proj.requirement)) return t('小程序', 'Mini');
  if (pid === 'mobile-expo' || /移动端|原生移动|ios|android|flutter/i.test(proj.requirement)) return 'App';
  return 'Web';
}

function handleMacWindowDrag(e: MouseEvent) {
  if (e.button !== 0 || typeof document === 'undefined' || document.documentElement.dataset.ffDesktop !== 'macos') return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('button, input, a, select, textarea, [role="button"]')) return;
  const bridge = (window as unknown as { webkit?: { messageHandlers?: { forgeflow?: { postMessage: (msg: unknown) => void } } } }).webkit?.messageHandlers?.forgeflow;
  bridge?.postMessage({ type: 'window_drag' });
}

const filteredProjects = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return q
    ? props.projects.filter((p) =>
        p.name.toLowerCase().includes(q)
        || p.requirement.toLowerCase().includes(q)
        || (p.resolvedProfileId ?? p.requestedProfileId).toLowerCase().includes(q))
    : props.projects;
});
</script>

<template>
  <Transition name="ff-drawer">
    <div v-if="mobileOpen" class="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] lg:hidden" aria-hidden="true" @click="emit('update:mobileOpen', false)"></div>
  </Transition>

  <aside class="fixed inset-y-0 left-0 z-50 lg:static w-[264px] max-w-[82vw] lg:w-[236px] 2xl:w-[252px] shrink-0 h-full bg-[var(--bg-surface)] ff-hairline-r flex flex-col transition-transform duration-200 ease-out" :class="mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full lg:translate-x-0'">
    <div class="shrink-0 px-3 pt-3 pb-2.5 space-y-2 ff-hairline-b ff-macos-sidebar-top ff-macos-drag-strip" @mousedown="handleMacWindowDrag">
      <div class="flex items-center justify-between gap-2 px-0.5">
        <button type="button" class="flex items-center gap-2 min-w-0 text-left ff-press" @click="emit('goHome'); emit('update:mobileOpen', false)">
          <span class="h-6 w-6 rounded-md ff-btn-primary grid place-items-center shrink-0" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6.7 4H19.3L18.3 8H9.7L8.7 12H4.7Z" /><path d="M10.9 10H18.1L17.1 14H13.5L12 20H8.4Z" opacity="0.82" /></svg>
          </span>
          <span class="text-[13px] font-semibold tracking-tight truncate">ForgeFlow</span>
        </button>
        <div class="flex items-center gap-1 shrink-0">
          <span class="h-6 w-6 grid place-items-center" :title="sseConnected ? t('实时事件流已连接', 'Live stream connected') : t('实时事件流连接中', 'Connecting live stream…')">
            <span class="relative flex h-1.5 w-1.5">
              <span v-if="sseConnected" class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60"></span>
              <span class="relative inline-flex rounded-full h-1.5 w-1.5" :class="sseConnected ? 'bg-emerald-500' : 'bg-zinc-400'"></span>
            </span>
          </span>
          <button
            type="button"
            :title="t('切换为英文 (English)', 'Switch to Chinese (中文)')"
            :aria-label="t('切换语言为英文', 'Switch language to Chinese')"
            class="ff-hit-40 h-6 px-1.5 rounded-md text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.05] dark:hover:bg-white/[0.06] ff-press"
            @click="emit('toggleLocale')"
          >{{ locale === 'zh' ? 'EN' : '中' }}</button>
          <button type="button" :title="t(`外观主题：${themeLabel}（点击切换）`, `Theme: ${themeLabel} (click to cycle)`)" :aria-label="t(`切换外观主题，当前：${themeLabel}`, `Switch theme, current: ${themeLabel}`)" class="ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center" @click="emit('cycleTheme')">
            <svg v-if="themePreference === 'dark'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>
            <svg v-else-if="themePreference === 'light'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" /></svg>
            <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8m-4-4v4" /></svg>
          </button>
          <button type="button" :aria-label="t('关闭侧栏', 'Close sidebar')" class="lg:hidden ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center" @click="emit('update:mobileOpen', false)">✕</button>
        </div>
      </div>
      <div class="flex items-center gap-1.5">
        <button v-if="canWrite" type="button" class="flex-1 h-8 rounded-lg text-xs font-medium ff-btn-primary inline-flex items-center justify-center gap-1.5" @click="emit('createClick'); emit('update:mobileOpen', false)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          <span>{{ t('新建项目', 'New Project') }}</span>
        </button>
        <button type="button" :title="t('打开全局命令面板 (⌘K)', 'Open command palette (⌘K)')" :aria-label="t('打开全局命令面板', 'Open command palette')" class="h-8 px-2 rounded-lg text-[11px] ff-btn-ghost bg-black/[0.03] dark:bg-white/[0.04] inline-flex items-center gap-1 shrink-0" @click="emit('openPalette'); emit('update:mobileOpen', false)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span class="ff-kbd">⌘K</span>
        </button>
      </div>
    </div>

    <div class="flex-1 min-h-0 flex flex-col px-2 py-2 gap-1.5 overflow-hidden">
      <div class="shrink-0 flex items-center justify-between gap-2 px-1.5">
        <span class="text-[11px] font-medium text-[var(--text-muted)]">{{ t('项目', 'Projects') }}</span>
        <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ filteredProjects.length }}<template v-if="searchQuery.trim()">/{{ projects.length }}</template></span>
      </div>
      <input v-if="projects.length >= 4" v-model="searchQuery" type="search" :aria-label="t('筛选项目', 'Filter projects')" :placeholder="t('搜索项目…', 'Search projects…')" class="ff-input !h-7 !py-0 !px-2 !text-[11px] shrink-0 mx-1" />
      <div v-if="!filteredProjects.length" class="px-2 py-6 text-center text-[11px] text-[var(--text-muted)] leading-relaxed">{{ projects.length === 0 ? t('暂无项目，在右侧输入想法即可开始', 'No projects yet. Describe an idea to start.') : t('无匹配项目', 'No matching projects') }}</div>
      <ul v-else class="flex-1 min-h-0 overflow-y-auto scroller space-y-0.5 pr-0.5">
        <li v-for="proj in filteredProjects" :key="proj.id">
          <div class="group relative rounded-lg px-2 py-2 cursor-pointer transition-[background-color] duration-150" :class="proj.id === selectedProjectId ? 'bg-black/[0.06] dark:bg-white/[0.08]' : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]'" @click="emit('selectProject', proj)">
            <div class="flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-2 min-w-0">
                <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="stageDotClass(proj.status)"></span>
                <span class="text-xs truncate min-w-0" :class="proj.id === selectedProjectId ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]/90'" :title="proj.name">{{ proj.name }}</span>
              </div>
              <button v-if="canWrite" type="button" :aria-label="t('删除项目', 'Delete project')" class="ff-press opacity-0 group-hover:opacity-100 focus-visible:opacity-100 h-5 w-5 rounded text-[10px] text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-[opacity,color] shrink-0 grid place-items-center" @click.stop="emit('deleteProject', proj)">✕</button>
            </div>
            <div class="mt-0.5 pl-3.5 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
              <span class="inline-flex items-center gap-1.5 min-w-0 truncate"><span class="px-1 py-px rounded bg-black/[0.045] dark:bg-white/[0.07] font-mono text-[9.5px] shrink-0">{{ projectTerminalShortTag(proj) }}</span><span class="truncate">{{ statusLabel(proj.status) }}</span></span>
              <span class="tabular-nums shrink-0 opacity-80">{{ formatTime(proj.updatedAt) }}</span>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <div class="shrink-0 px-2.5 py-2 ff-hairline-t space-y-1">
      <div class="px-1.5 py-1 flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums" :title="t(`队列 ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2} · 沙箱 ${meta?.dockerAvailable ? 'Docker' : '本机'} · 浏览器 ${meta?.browserToolchain?.available ? 'CDP' : '契约'}`, `Queue ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2} · Sandbox ${meta?.dockerAvailable ? 'Docker' : 'Host'} · Browser ${meta?.browserToolchain?.available ? 'CDP' : 'Contract'}`)">
        <span class="inline-flex items-center gap-1.5"><span class="h-1.5 w-1.5 rounded-full" :class="meta?.browserToolchain?.available ? 'bg-emerald-500' : 'bg-zinc-400'"></span><span>{{ meta?.browserToolchain?.available ? t('CDP 就绪', 'CDP Ready') : t('契约模式', 'Contract') }}</span></span>
        <span>{{ t(`队列 ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2}`, `Q ${meta?.queue.activeCount ?? 0}/${meta?.queue.maxConcurrency ?? 2}`) }} · {{ meta?.dockerAvailable ? 'Docker' : t('本机', 'Host') }}</span>
      </div>
      <button type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="emit('openTasteStudio'); emit('update:mobileOpen', false)">
        <span class="truncate">{{ t('审美与灵感库', 'Taste & Ideas') }}</span><span class="text-[10px] opacity-65">TASTE</span>
      </button>
      <button v-if="isAdmin" type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="emit('openRunners'); emit('update:mobileOpen', false)">
        <span class="truncate">{{ t('AI 模型引擎', 'AI Models') }}</span><span class="text-[10px] opacity-65">{{ t('配置', 'Config') }}</span>
      </button>
      <button type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="emit('openTeam'); emit('update:mobileOpen', false)">
        <span class="truncate">{{ translateActorName(meta?.currentUser) }}</span><span class="text-[10px] opacity-65">{{ meta?.teamAuthActive ? meta.currentUser.role : t('权限', 'Access') }}</span>
      </button>
    </div>
  </aside>
</template>
