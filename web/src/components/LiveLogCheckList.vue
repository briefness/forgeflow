<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ParsedCheckResult } from '../lib/log-parser.js';
import { t } from '../i18n/index.js';

const props = defineProps<{
  checks: ParsedCheckResult[];
}>();

const showPassed = ref(props.checks.length <= 6);

const failedChecks = computed(() => props.checks.filter((c) => !c.passed));
const passedChecks = computed(() => props.checks.filter((c) => c.passed));
const allPassed = computed(() => failedChecks.value.length === 0);
const visibleChecks = computed(() =>
  showPassed.value ? [...failedChecks.value, ...passedChecks.value] : failedChecks.value
);
</script>

<template>
  <div class="rounded-lg border overflow-hidden" :class="allPassed ? 'border-emerald-500/20' : 'border-rose-500/30'">
    <div
      class="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
      :class="allPassed ? 'bg-emerald-500/[0.06] text-emerald-800 dark:text-emerald-200' : 'bg-rose-500/[0.08] text-rose-800 dark:text-rose-200'"
    >
      <div class="flex items-center gap-2 font-medium tabular-nums">
        <span>{{ allPassed ? '✓' : '✕' }}</span>
        <span v-if="allPassed">{{ t(`${passedChecks.length}/${checks.length} 项校验通过`, `${passedChecks.length}/${checks.length} checks passed`) }}</span>
        <span v-else>{{ t(`${failedChecks.length} 项未通过 · ${passedChecks.length}/${checks.length} 通过`, `${failedChecks.length} failed · ${passedChecks.length}/${checks.length} passed`) }}</span>
      </div>
      <button
        v-if="passedChecks.length > 0 && checks.length > 6"
        type="button"
        class="text-[11px] opacity-85 hover:opacity-100 underline decoration-dotted cursor-pointer"
        @click="showPassed = !showPassed"
      >{{ showPassed ? t('收起通过项 ▴', 'Hide passed ▴') : t(`展开全部 ${passedChecks.length} 项通过明细 ▾`, `Show all ${passedChecks.length} passed ▾`) }}</button>
    </div>

    <ul v-if="visibleChecks.length" class="divide-y divide-black/[0.05] dark:divide-white/[0.06] bg-[var(--bg-surface)]">
      <li
        v-for="(chk, idx) in visibleChecks"
        :key="`${chk.category ?? ''}:${chk.title}:${idx}`"
        class="px-3 py-1.5 flex items-start justify-between gap-2 text-[11.5px]"
        :class="chk.passed ? '' : 'bg-rose-500/[0.04]'"
      >
        <div class="min-w-0 flex-1 space-y-0.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <span
              class="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full text-[9px] font-bold shrink-0"
              :class="chk.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/20 text-rose-700 dark:text-rose-300'"
            >{{ chk.passed ? '✓' : '✕' }}</span>
            <span v-if="chk.category" class="px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.07] text-[10px] text-[var(--text-muted)] shrink-0">{{ chk.category }}</span>
            <span :class="chk.passed ? 'text-[var(--text-primary)]/90' : 'font-medium text-rose-700 dark:text-rose-300'">{{ chk.title }}</span>
          </div>
          <div v-if="chk.detail" class="pl-5 text-[11px] text-[var(--text-muted)] leading-relaxed break-words">{{ chk.detail }}</div>
        </div>
        <span v-if="chk.duration" class="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums shrink-0">{{ chk.duration }}</span>
      </li>
    </ul>
  </div>
</template>
