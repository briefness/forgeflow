<script setup lang="ts">
import { computed, ref } from 'vue';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import { t } from '../i18n/index.js';

const props = defineProps<{
  livePreview?: LivePreviewInfo | null;
  previewBusy?: boolean;
  canWrite?: boolean;
  compactToolbar?: boolean;
}>();

const emit = defineEmits<{
  startPreview: [];
  stopPreview: [];
  closeInline?: [];
}>();

const viewport = ref<'desktop' | 'mobile'>('desktop');
const reloadSeq = ref(0);

const activeSrc = computed(() => {
  const url = props.livePreview?.active ? props.livePreview.previewUrl : null;
  if (!url) return null;
  if (reloadSeq.value <= 0) return url;
  return `${url}${url.includes('?') ? '&' : '?'}r=${reloadSeq.value}`;
});
</script>

<template>
  <div class="flex-1 min-h-0 flex flex-col overflow-hidden ff-dot-canvas">
    <div class="shrink-0 h-10 px-3 sm:px-4 ff-hairline-b bg-[var(--bg-surface)]/90 backdrop-blur-md flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
          <button
            v-for="vp in (['desktop', 'mobile'] as const)"
            :key="vp"
            type="button"
            class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-press"
            :class="viewport === vp ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
            @click="viewport = vp"
          >{{ vp === 'desktop' ? 'Desktop' : 'Mobile 390' }}</button>
        </div>
        <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] text-[11px] font-mono text-[var(--text-muted)] truncate max-w-[240px]">
          <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="livePreview?.active ? 'bg-emerald-500' : 'bg-zinc-400'"></span>
          <span class="truncate">{{ livePreview?.active ? livePreview.previewUrl : t('预发沙盒待启动', 'Sandbox idle') }}</span>
        </span>
      </div>

      <div class="flex items-center gap-1 shrink-0">
        <button v-if="activeSrc" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="reloadSeq += 1">{{ t('刷新 ↻', 'Reload ↻') }}</button>
        <a v-if="livePreview?.active" :href="livePreview.previewUrl" target="_blank" rel="noopener noreferrer" class="inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost">{{ t('新窗口 ↗', 'Open ↗') }}</a>
        <button v-if="canWrite && livePreview?.active" type="button" :disabled="previewBusy" class="h-7 px-2 rounded-md text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 ff-press" @click="emit('stopPreview')">{{ t('停止', 'Stop') }}</button>
        <button v-else-if="canWrite" type="button" :disabled="previewBusy" class="h-7 px-2.5 rounded-md text-[11px] font-medium ff-btn-primary disabled:opacity-50" @click="emit('startPreview')">{{ previewBusy ? t('启动中…', 'Starting…') : t('启动预览', 'Start') }}</button>
        <button v-if="!compactToolbar" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('closeInline')">{{ t('看源码', 'Source') }}</button>
      </div>
    </div>

    <div class="flex-1 min-h-0 p-3 sm:p-5 flex items-center justify-center overflow-auto scroller">
      <template v-if="activeSrc">
        <div v-if="viewport === 'mobile'" class="w-full max-w-[390px] h-full max-h-[760px] min-h-[500px] flex flex-col rounded-[28px] overflow-hidden shadow-2xl ring-1 ring-black/15 dark:ring-white/15 bg-zinc-950 p-1.5">
          <div class="shrink-0 flex items-center justify-between px-3.5 py-1.5 text-[10px] text-zinc-300">
            <span class="font-medium">{{ t('移动端响应式视口', 'Mobile Responsive') }}</span>
            <span class="font-mono text-zinc-500">390 × 760</span>
          </div>
          <iframe :src="activeSrc" :title="t('实时应用移动端预览', 'Live mobile web preview')" sandbox="allow-scripts allow-forms" class="flex-1 w-full border-0 bg-white rounded-[22px] overflow-hidden" />
        </div>
        <iframe v-else :src="activeSrc" :title="t('实时全栈应用沙盒预览', 'Live web application preview')" sandbox="allow-scripts allow-forms" class="w-full h-full min-h-[480px] border-0 bg-white rounded-xl shadow-2xl ff-img-outline" />
      </template>

      <div v-else class="max-w-sm rounded-2xl surface-card p-6 text-center space-y-3">
        <div class="text-xs font-semibold text-[var(--text-primary)]">{{ previewBusy ? t('正在拉起隔离预发实例…', 'Booting isolated preview server…') : t('在当前工作台内直接试玩真实应用', 'Run & interact with your live app inline') }}</div>
        <p class="m-0 text-[11.5px] text-[var(--text-muted)] leading-relaxed">{{ t('无需跳出浏览器或担心弹窗拦截，一键启动后端数据库与前端沙盒同源预览。', 'Boots your live backend & frontend inside an isolated sandbox right inside this pane.') }}</p>
        <button v-if="canWrite" type="button" :disabled="previewBusy" class="h-8 px-4 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="emit('startPreview')">{{ previewBusy ? t('启动中…', 'Starting…') : t('立即启动实时预览', 'Launch Live Preview') }}</button>
      </div>
    </div>
  </div>
</template>
