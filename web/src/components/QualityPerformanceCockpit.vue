<script setup lang="ts">
import type { ExtendedPerformanceMetrics } from '../../../src/core/qa/stress-profiler.js';
import type { PerfFactorStatus } from '../../../src/core/qa/real-env-scoring.js';
import type { PerformanceModuleVm } from '../lib/quality-modules.js';
import { t } from '../i18n/index.js';

defineProps<{
  performance: PerformanceModuleVm;
  metrics: ExtendedPerformanceMetrics | null;
}>();

const statusBadge: Record<PerfFactorStatus, { zh: string; en: string; cls: string; bar: string }> = {
  excellent: { zh: '极佳', en: 'Excellent', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300', bar: 'bg-emerald-500' },
  good: { zh: '良好', en: 'Good', cls: 'bg-blue-500/15 text-blue-700 dark:text-blue-300', bar: 'bg-blue-500' },
  warning: { zh: '亚健康扣分', en: 'Degraded', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', bar: 'bg-amber-500' },
  critical: { zh: '未达标', en: 'Critical', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300', bar: 'bg-rose-500' },
};

const barStyle = (pct: number) => ({
  transform: `scaleX(${Math.max(0.03, Math.min(1, pct / 100)).toFixed(3)})`,
});

const pctOfMax = (val: number | undefined, max: number) =>
  val === undefined || max <= 0 ? 0 : Math.min(100, Math.round((val / max) * 100));
</script>

<template>
  <div class="space-y-3">
    <!-- Latency Percentile Ladder & Key Real-Env Stats -->
    <div v-if="metrics" class="rounded-xl p-3.5 bg-black/[0.025] dark:bg-white/[0.03] space-y-3 text-xs tabular-nums">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-semibold">{{ t('真实负载延迟分位阶梯 (P50 → P95 → P99 → Max)', 'Latency Percentile Ladder (P50 → P95 → P99 → Max)') }}</span>
          <span
            v-if="performance.tailJitterRatio !== null"
            class="font-mono text-[10px] px-2 py-0.5 rounded-full"
            :class="performance.tailJitterRatio > 6 && (metrics.p99Ms ?? 0) > 80 ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-slate-500/10 text-[var(--text-muted)]'"
          >{{ t('尾延迟放大', 'Tail Jitter') }} {{ performance.tailJitterRatio }}×</span>
        </div>
        <span class="font-mono text-[11px] text-[var(--text-muted)]">
          {{ t('并发', 'Conc') }} {{ metrics.concurrency }} · {{ metrics.totalRequests }} {{ t('请求', 'req') }} · {{ metrics.rps }} req/s
        </span>
      </div>

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div v-for="pt in ([
          { label: t('P50 中位延迟', 'P50 Median'), val: metrics.p50Ms, color: 'bg-emerald-500' },
          { label: t('P95 业务 SLA', 'P95 SLA'), val: metrics.p95Ms, color: metrics.p95Ms > 500 ? 'bg-amber-500' : 'bg-blue-500' },
          { label: t('P99 尾延迟', 'P99 Tail'), val: metrics.p99Ms, color: (metrics.p99Ms ?? 0) > 800 ? 'bg-amber-500' : 'bg-indigo-500' },
          { label: t('Max 峰值延迟', 'Max Peak'), val: metrics.maxMs, color: metrics.maxMs > 1000 ? 'bg-rose-500' : 'bg-slate-500' },
        ])" :key="pt.label" class="space-y-1">
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-[var(--text-muted)]">{{ pt.label }}</span>
            <span class="font-mono font-semibold">{{ pt.val !== undefined ? `${pt.val}ms` : '—' }}</span>
          </div>
          <div class="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
            <div class="h-full origin-left rounded-full" :class="pt.color" :style="barStyle(pctOfMax(pt.val, Math.max(100, metrics.maxMs, 1000)))" />
          </div>
        </div>
      </div>

      <div v-if="performance.deductionNotes.length" class="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
        <span class="font-semibold text-amber-700 dark:text-amber-300">{{ t('实测扣分原因：', 'Deductions: ') }}</span>
        <span
          v-for="note in performance.deductionNotes"
          :key="note"
          class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-200"
        >{{ note }}</span>
      </div>
    </div>

    <!-- 6-Factor Real-Environment Telemetry Grid -->
    <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 text-xs tabular-nums">
      <div
        v-for="factor in performance.factors.filter((f) => f.active)"
        :key="factor.id"
        class="rounded-xl p-3 bg-black/[0.02] dark:bg-white/[0.025] space-y-1.5"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold truncate">{{ factor.label }}</span>
          <span class="inline-flex items-center gap-1 shrink-0">
            <span class="font-mono font-bold">{{ factor.score }}</span>
            <span class="text-[10px] px-1.5 py-0.5 rounded-full font-semibold" :class="statusBadge[factor.status].cls">
              {{ t(statusBadge[factor.status].zh, statusBadge[factor.status].en) }}
            </span>
          </span>
        </div>
        <div class="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
          <div class="h-full origin-left rounded-full" :class="statusBadge[factor.status].bar" :style="barStyle(factor.score)" />
        </div>
        <div class="font-mono text-[11px] text-[var(--text-primary)]">{{ factor.metricSummary }}</div>
        <div class="text-[11px] text-[var(--text-muted)] leading-snug">{{ factor.note }}</div>
      </div>
    </div>
  </div>
</template>
