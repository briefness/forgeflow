<script setup lang="ts">
import { computed } from 'vue';
import type { GateReviewDigest } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';

type DeliveryPack = NonNullable<NonNullable<GateReviewDigest['releaseSummary']>['deliveryPack']>;

const props = defineProps<{
  deliveryPack: DeliveryPack;
  runId?: string | null;
}>();

const acCoveredCount = computed(() => props.deliveryPack.acItems.filter((a) => a.covered).length);

function shotLabel(filename: string): string {
  if (/desktop/i.test(filename)) return t('桌面态', 'Desktop');
  if (/mobile/i.test(filename)) return t('移动态', 'Mobile');
  if (/error|failure/i.test(filename)) return t('异常/离线态', 'Error/Offline');
  if (/scenario/i.test(filename)) return t('剧本取证', 'Scenario');
  return filename.replace(/\.(?:png|webp)$/i, '');
}
</script>

<template>
  <div class="rounded-xl p-3.5 surface-subtle space-y-3 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="font-medium">{{ t('终审交付证据包（10 秒拍板视图）', 'Executive Delivery Evidence Pack') }}</span>
      <span class="text-[11px] text-[var(--text-muted)] tabular-nums">
        {{ t(`工作区文件 ${deliveryPack.changedFilesCount} 个`, `${deliveryPack.changedFilesCount} workspace files`) }}
      </span>
    </div>

    <div v-if="deliveryPack.acItems.length" class="space-y-1.5">
      <div class="text-[11px] text-[var(--text-muted)] tabular-nums">
        {{ t(`验收标准覆盖（${acCoveredCount}/${deliveryPack.acItems.length}）`, `AC Coverage (${acCoveredCount}/${deliveryPack.acItems.length})`) }}
      </div>
      <div class="flex flex-wrap gap-1.5">
        <span
          v-for="ac in deliveryPack.acItems"
          :key="ac.id"
          class="px-2 py-0.5 rounded-md font-mono text-[11px] font-medium"
          :class="ac.covered ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
        >
          {{ ac.covered ? '✓' : '✕' }} {{ ac.id }}
        </span>
      </div>
    </div>

    <div v-if="deliveryPack.dimensions.length" class="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
      <div
        v-for="dim in deliveryPack.dimensions"
        :key="dim.id"
        class="rounded-lg px-2.5 py-1.5 bg-black/[0.03] dark:bg-white/[0.04] flex items-center justify-between gap-1"
      >
        <span class="text-[11px] text-[var(--text-muted)] truncate">{{ dim.label }}</span>
        <span class="font-semibold text-[11px]" :class="dim.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'">{{ dim.score }}</span>
      </div>
    </div>

    <div v-if="deliveryPack.screenshots.length && runId" class="space-y-1.5">
      <div class="text-[11px] text-[var(--text-muted)]">{{ t('多状态截屏证据', 'Multi-State Screenshot Evidence') }}</div>
      <div class="flex flex-wrap gap-1.5">
        <a
          v-for="shot in deliveryPack.screenshots"
          :key="shot"
          :href="api.getScreenshotUrl(runId, shot)"
          target="_blank"
          rel="noopener noreferrer"
          class="h-6 px-2.5 rounded-md bg-[var(--bg-surface)] ring-1 ring-slate-500/20 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] inline-flex items-center gap-1 text-[11px] font-medium"
        >
          {{ shotLabel(shot) }} <span class="opacity-60">↗</span>
        </a>
      </div>
    </div>

    <div v-if="deliveryPack.changedFilesSample.length" class="space-y-1">
      <div class="text-[11px] text-[var(--text-muted)]">{{ t('核心交付文件样本', 'Key Deliverable Files') }}</div>
      <div class="flex flex-wrap gap-1">
        <code v-for="f in deliveryPack.changedFilesSample" :key="f" class="px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[10px]">{{ f }}</code>
      </div>
    </div>

    <div v-if="deliveryPack.riskNotes.length" class="rounded-lg px-3 py-2 bg-amber-500/[0.09] space-y-1">
      <div class="text-[11px] font-medium text-amber-700 dark:text-amber-300">{{ t('需关注风险提示', 'Risk Notes') }}</div>
      <ul class="m-0 pl-4 space-y-0.5 text-[11px] text-[var(--text-primary)]/85">
        <li v-for="(note, idx) in deliveryPack.riskNotes" :key="idx">{{ note }}</li>
      </ul>
    </div>
    <div v-else class="text-[11px] text-emerald-700 dark:text-emerald-300">
      {{ t('✓ 零阻断风险与未处理告警，可安全放行交付。', '✓ Zero blocking risks or unresolved warnings — ready for sign-off.') }}
    </div>
  </div>
</template>
