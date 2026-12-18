<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ProjectRecord } from '../../../src/core/types.js';
import type { MetaPayload } from '../lib/api.js';
import { formatTime, stageDotClass, statusLabel, type ThemePreference } from '../lib/workspace-helpers.js';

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
  selectProject: [project: ProjectRecord];
  deleteProject: [project: ProjectRecord];
  openRunners: [];
  openTeam: [];
}>();

const searchQuery = ref('');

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
    <div class="shrink-0 px-3 pt-3 pb-2.5 space-y-2 ff-hairline-b">
      <div class="flex items-center justify-between gap-2 px-0.5">
        <button type="button" class="flex items-center gap-2 min-w-0 text-left ff-press" @click="emit('goHome'); emit('update:mobileOpen', false)">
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
          <button type="button" :title="`外观主题：${themeLabel}（点击切换）`" :aria-label="`切换外观主题，当前：${themeLabel}`" class="ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center" @click="emit('cycleTheme')">
            <svg v-if="themePreference === 'dark'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>
            <svg v-else-if="themePreference === 'light'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" /></svg>
            <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8m-4-4v4" /></svg>
          </button>
          <button type="button" aria-label="关闭侧栏" class="lg:hidden ff-hit-40 ff-btn-ghost h-6 w-6 rounded-md grid place-items-center" @click="emit('update:mobileOpen', false)">✕</button>
        </div>
      </div>
      <div class="flex items-center gap-1.5">
        <button v-if="canWrite" type="button" class="flex-1 h-8 rounded-lg text-xs font-medium ff-btn-primary inline-flex items-center justify-center gap-1.5" @click="emit('createClick'); emit('update:mobileOpen', false)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          <span>新建项目</span>
        </button>
        <button type="button" title="打开全局命令面板 (⌘K)" aria-label="打开全局命令面板" class="h-8 px-2 rounded-lg text-[11px] ff-btn-ghost bg-black/[0.03] dark:bg-white/[0.04] inline-flex items-center gap-1 shrink-0" @click="emit('openPalette'); emit('update:mobileOpen', false)">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span class="ff-kbd">⌘K</span>
        </button>
      </div>
    </div>

    <div class="flex-1 min-h-0 flex flex-col px-2 py-2 gap-1.5 overflow-hidden">
      <div class="shrink-0 flex items-center justify-between gap-2 px-1.5">
        <span class="text-[11px] font-medium text-[var(--text-muted)]">项目</span>
        <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ filteredProjects.length }}<template v-if="searchQuery.trim()">/{{ projects.length }}</template></span>
      </div>
      <input v-if="projects.length >= 4" v-model="searchQuery" type="search" aria-label="筛选项目" placeholder="搜索项目…" class="ff-input !h-7 !py-0 !px-2 !text-[11px] shrink-0 mx-1" />
      <div v-if="!filteredProjects.length" class="px-2 py-6 text-center text-[11px] text-[var(--text-muted)] leading-relaxed">{{ projects.length === 0 ? '暂无项目，在右侧输入想法即可开始' : '无匹配项目' }}</div>
      <ul v-else class="flex-1 min-h-0 overflow-y-auto scroller space-y-0.5 pr-0.5">
        <li v-for="proj in filteredProjects" :key="proj.id">
          <div class="group relative rounded-lg px-2 py-2 cursor-pointer transition-[background-color] duration-150" :class="proj.id === selectedProjectId ? 'bg-black/[0.06] dark:bg-white/[0.08]' : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.04]'" @click="emit('selectProject', proj)">
            <div class="flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-2 min-w-0">
                <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="stageDotClass(proj.status)"></span>
                <span class="text-xs truncate min-w-0" :class="proj.id === selectedProjectId ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]/90'" :title="proj.name">{{ proj.name }}</span>
              </div>
              <button v-if="canWrite" type="button" aria-label="删除项目" class="ff-hit-40 ff-press opacity-0 group-hover:opacity-100 focus-visible:opacity-100 h-5 w-5 rounded text-[10px] text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-[opacity,color] shrink-0 grid place-items-center" @click.stop="emit('deleteProject', proj)">✕</button>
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
      <button v-if="isAdmin" type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="emit('openRunners'); emit('update:mobileOpen', false)">
        <span class="truncate">AI 模型引擎</span><span class="text-[10px] opacity-65">配置</span>
      </button>
      <button type="button" class="w-full h-7 px-2 rounded-md ff-btn-ghost flex items-center justify-between text-[11px] font-medium" @click="emit('openTeam'); emit('update:mobileOpen', false)">
        <span class="truncate">{{ meta?.currentUser.displayName ?? '本地管理员' }}</span><span class="text-[10px] opacity-65">{{ meta?.teamAuthActive ? meta.currentUser.role : '权限' }}</span>
      </button>
    </div>
  </aside>
</template>
