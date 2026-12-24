<script setup lang="ts">
import { computed, ref } from 'vue';
import type { VerificationCheckItem } from '../../../src/core/runtime-verifier.js';
import { t } from '../i18n/index.js';

export interface NetworkLogEntry {
  id: string; method: string; url: string; status: number; ok: boolean; durationMs: number; networkMode?: string; error?: string; ts: string;
}
export interface ConsoleLogEntry {
  id: string; level: 'error' | 'warn' | 'info' | 'trap'; text: string; ts: string;
}
export interface StorageSnapshot {
  pageStack: string[];
  storageEntries: Array<[string, string]>;
  setDataMaxBytes: number;
  activeRequests: number;
}
export interface TraceStepVm {
  stepIndex: number; flowFile: string; action: string; label: string; xRatio: number; yRatio: number; endXRatio?: number; endYRatio?: number; passed: boolean; durationMs: number;
}

const props = defineProps<{
  networkLogs: NetworkLogEntry[];
  consoleLogs: ConsoleLogEntry[];
  storage: StorageSnapshot;
  vdevChecks: VerificationCheckItem[];
  traceSteps: TraceStepVm[];
  replaying: boolean;
  activeTraceIndex: number;
}>();

const emit = defineEmits<{
  clearNetwork: [];
  clearConsole: [];
  refreshStorage: [];
  replayTrace: [];
  focusTraceStep: [step: TraceStepVm, idx: number];
}>();

type TabId = 'network' | 'console' | 'storage' | 'checks';
const activeTab = ref<TabId>('checks');
const trapAndErrCount = computed(() => props.consoleLogs.filter((c) => c.level === 'error' || c.level === 'trap').length);
const checksPassed = computed(() => props.vdevChecks.filter((c) => c.passed).length);

const statusCls = (n: NetworkLogEntry) => n.ok ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
const levelCls = (lv: ConsoleLogEntry['level']) =>
  lv === 'trap' ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
    : lv === 'error' ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
      : lv === 'warn' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
        : 'bg-slate-500/12 text-[var(--text-muted)]';
const tabCls = (id: TabId) => activeTab.value === id ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]';
</script>

<template>
  <div class="rounded-xl p-3 bg-black/[0.025] dark:bg-white/[0.03] space-y-2.5">
    <div role="tablist" :aria-label="t('虚拟真机调试透视台', 'Device inspector')" class="flex flex-wrap items-center gap-1.5">
      <button type="button" role="tab" :aria-selected="activeTab === 'checks'" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press tabular-nums" :class="tabCls('checks')" @click="activeTab = 'checks'">
        {{ t('S5 验收', 'S5 Checks') }} {{ checksPassed }}/{{ vdevChecks.length }}
      </button>
      <button type="button" role="tab" :aria-selected="activeTab === 'network'" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press tabular-nums" :class="tabCls('network')" @click="activeTab = 'network'">
        Network ({{ networkLogs.length }})
      </button>
      <button type="button" role="tab" :aria-selected="activeTab === 'console'" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press tabular-nums inline-flex items-center gap-1" :class="tabCls('console')" @click="activeTab = 'console'">
        <span>Console</span>
        <span v-if="trapAndErrCount" class="px-1 rounded bg-rose-600 text-white text-[9px]">{{ trapAndErrCount }}</span>
      </button>
      <button type="button" role="tab" :aria-selected="activeTab === 'storage'" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press tabular-nums" :class="tabCls('storage')" @click="activeTab = 'storage'; emit('refreshStorage')">
        {{ t('Storage & 路由栈', 'Storage & Stack') }}
      </button>
    </div>

    <!-- Tab: S5 Checks & Trace Replay -->
    <div v-if="activeTab === 'checks'" class="space-y-2.5">
      <div v-if="traceSteps.length" class="flex flex-wrap items-center justify-between gap-2 pb-1.5 ff-hairline-b">
        <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ t(`已录制 ${traceSteps.length} 步触控/断网轨迹`, `${traceSteps.length} touch/network steps recorded`) }}</span>
        <button type="button" :disabled="replaying" class="h-7 px-3 rounded-lg text-[11px] font-semibold ff-btn-primary disabled:opacity-50" @click="emit('replayTrace')">
          {{ replaying ? t(`回放中 ${activeTraceIndex + 1}/${traceSteps.length}…`, `Replaying ${activeTraceIndex + 1}/${traceSteps.length}…`) : t('▶ 回放自动化触控轨迹', '▶ Replay Touch Trace') }}
        </button>
      </div>
      <div v-if="traceSteps.length" class="flex flex-wrap gap-1 max-h-24 overflow-y-auto scroller">
        <button
          v-for="(st, idx) in traceSteps"
          :key="`${st.flowFile}-${st.stepIndex}`"
          type="button"
          class="px-2 py-0.5 rounded-md text-[10px] font-mono transition-colors cursor-pointer"
          :class="activeTraceIndex === idx ? 'bg-sky-500 text-white' : st.passed ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
          @click="emit('focusTraceStep', st, idx)"
        >#{{ st.stepIndex }} {{ st.label }}</button>
      </div>
      <ul v-if="vdevChecks.length" class="space-y-1.5 text-[11px] m-0 p-0 list-none max-h-56 overflow-y-auto scroller">
        <li v-for="chk in vdevChecks" :key="chk.id" class="flex items-start gap-2 leading-snug">
          <span class="shrink-0 font-bold" :class="chk.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'">{{ chk.passed ? '✓' : '✕' }}</span>
          <span class="min-w-0 flex-1 text-[var(--text-muted)]"><strong class="text-[var(--text-primary)] font-medium">{{ chk.title }}</strong> — {{ chk.detail }}</span>
        </li>
      </ul>
      <div v-else class="text-[11px] text-[var(--text-muted)] py-3 text-center">{{ t('运行 S5 验收后将自动展示虚拟真机检查与可回放触控轨迹。', 'Device checks and replayable touch traces appear after Stage S5.') }}</div>
    </div>

    <!-- Tab: Live Network Waterfall -->
    <div v-else-if="activeTab === 'network'" class="space-y-2">
      <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
        <span>{{ t('实时拦截 fetch / wx.request', 'Live fetch / wx.request capture') }}</span>
        <button v-if="networkLogs.length" type="button" class="hover:text-[var(--text-primary)]" @click="emit('clearNetwork')">{{ t('清空', 'Clear') }}</button>
      </div>
      <div v-if="!networkLogs.length" class="text-[11px] text-[var(--text-muted)] py-4 text-center">{{ t('暂无请求，在左侧虚拟真机内操作后将实时抓包显示。', 'No requests yet. Interact with the device to inspect traffic.') }}</div>
      <div v-else class="space-y-1 max-h-56 overflow-y-auto scroller font-mono text-[11px] tabular-nums">
        <div v-for="n in networkLogs" :key="n.id" class="flex items-center gap-2 rounded-lg px-2.5 py-1.5 surface-subtle">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0" :class="statusCls(n)">{{ n.status || 'ERR' }}</span>
          <span class="font-semibold shrink-0 text-[10px]">{{ n.method }}</span>
          <span class="truncate flex-1 text-[var(--text-muted)]" :title="n.error || n.url">{{ n.url || '/' }}<template v-if="n.error"> · {{ n.error }}</template></span>
          <span class="text-[10px] text-[var(--text-muted)] shrink-0">{{ n.durationMs }}ms</span>
        </div>
      </div>
    </div>

    <!-- Tab: Console & Host Traps -->
    <div v-else-if="activeTab === 'console'" class="space-y-2">
      <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
        <span>{{ t('JS 报错 · Promise 异常 · iOS/小程序陷阱', 'JS errors · Rejections · Host traps') }}</span>
        <button v-if="consoleLogs.length" type="button" class="hover:text-[var(--text-primary)]" @click="emit('clearConsole')">{{ t('清空', 'Clear') }}</button>
      </div>
      <div v-if="!consoleLogs.length" class="text-[11px] text-[var(--text-muted)] py-4 text-center">{{ t('零报错、零宿主兼容陷阱。', 'Zero runtime errors or host traps.') }}</div>
      <div v-else class="space-y-1 max-h-56 overflow-y-auto scroller font-mono text-[11px]">
        <div v-for="c in consoleLogs" :key="c.id" class="flex items-start gap-2 rounded-lg px-2.5 py-1.5" :class="levelCls(c.level)">
          <span class="uppercase text-[9px] font-bold shrink-0 mt-0.5">{{ c.level }}</span>
          <span class="break-words flex-1 min-w-0">{{ c.text }}</span>
          <span class="text-[9px] opacity-70 shrink-0">{{ c.ts }}</span>
        </div>
      </div>
    </div>

    <!-- Tab: Storage & Route Stack -->
    <div v-else class="space-y-2.5 text-[11px] font-mono tabular-nums">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-[var(--text-muted)]">{{ t('路由栈:', 'Route Stack:') }}</span>
        <span v-for="(r, idx) in storage.pageStack" :key="`${r}-${idx}`" class="px-2 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08]">{{ r }}</span>
      </div>
      <div class="flex flex-wrap gap-3 text-[var(--text-muted)]">
        <span>{{ t('并发请求:', 'In-flight:') }} <strong class="text-[var(--text-primary)]">{{ storage.activeRequests }}/10</strong></span>
        <span>{{ t('setData 峰值:', 'setData Peak:') }} <strong class="text-[var(--text-primary)]">{{ (storage.setDataMaxBytes / 1024).toFixed(1) }}KB / 256KB</strong></span>
      </div>
      <div v-if="storage.storageEntries.length" class="space-y-1 max-h-40 overflow-y-auto scroller">
        <div v-for="[k, v] in storage.storageEntries" :key="k" class="flex items-start gap-2 rounded-lg px-2.5 py-1.5 surface-subtle">
          <span class="font-semibold shrink-0">{{ k }}</span>
          <span class="text-[var(--text-muted)] truncate flex-1">{{ v }}</span>
        </div>
      </div>
      <div v-else class="text-[var(--text-muted)] py-2">{{ t('当前本地 Storage 为空。', 'Local storage is empty.') }}</div>
    </div>
  </div>
</template>
