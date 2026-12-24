<script setup lang="ts">
import { ref, watch } from 'vue';
import type { CheckGroupVm } from '../lib/quality-modules.js';
import { t } from '../i18n/index.js';

const props = defineProps<{
  group: CheckGroupVm;
  forceExpand?: boolean;
}>();

const isOpen = ref(!props.group.passed || Boolean(props.forceExpand));

watch(
  () => props.forceExpand,
  (val) => {
    if (val !== undefined) isOpen.value = !props.group.passed || val;
  }
);
watch(
  () => props.group.passed,
  (passed) => {
    if (!passed) isOpen.value = true;
  }
);

const badge = (ok: boolean) =>
  ok
    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
</script>

<template>
  <div
    class="rounded-xl bg-black/[0.02] dark:bg-white/[0.025] overflow-hidden"
    :class="group.passed ? '' : 'ring-1 ring-rose-500/35'"
  >
    <button
      type="button"
      :aria-expanded="isOpen"
      @click="isOpen = !isOpen"
      class="w-full px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors"
    >
      <div class="flex flex-wrap items-center gap-2 min-w-0 flex-1">
        <span class="font-mono text-[10px] w-4 h-4 rounded-full inline-flex items-center justify-center font-bold shrink-0" :class="badge(group.passed)">
          {{ group.passed ? '✓' : '✕' }}
        </span>
        <span class="text-xs font-semibold">{{ group.label }}</span>
        <div v-if="!isOpen && group.passed" class="hidden sm:flex flex-wrap items-center gap-1 min-w-0">
          <span
            v-for="chk in group.items.slice(0, 3)"
            :key="chk.id"
            class="text-[10px] px-1.5 py-0.5 rounded bg-slate-500/10 text-[var(--text-muted)] truncate max-w-[160px]"
          >{{ chk.title }}</span>
          <span v-if="group.items.length > 3" class="text-[10px] text-[var(--text-muted)]">+{{ group.items.length - 3 }}</span>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0 tabular-nums">
        <span class="font-mono text-[10px] px-2 py-0.5 rounded-full font-semibold" :class="badge(group.passed)">
          {{ group.passedCount }}/{{ group.totalCount }} {{ t('通过', 'passed') }}
        </span>
        <span class="font-mono text-[10px] text-[var(--text-muted)]">{{ group.durationMs }}ms</span>
        <span
          aria-hidden="true"
          class="text-[10px] text-[var(--text-muted)] transition-transform duration-150 inline-block"
          :class="isOpen ? 'rotate-90' : ''"
        >▸</span>
      </div>
    </button>

    <ul v-if="isOpen" class="space-y-1.5 text-xs px-3 pb-3 pt-1">
      <li
        v-for="chk in group.items"
        :key="chk.id"
        class="surface-subtle rounded-xl px-3 py-2 flex flex-wrap items-start justify-between gap-2"
        :class="chk.passed ? '' : 'ring-1 ring-rose-500/35'"
      >
        <div class="min-w-0 space-y-0.5 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0" :class="badge(chk.passed)">
              {{ chk.passed ? 'PASS' : 'FAIL' }}
            </span>
            <span class="font-semibold">{{ chk.title }}</span>
            <span class="font-mono text-[10px] text-[var(--text-muted)]">{{ chk.id }}</span>
          </div>
          <div class="text-[var(--text-muted)] leading-relaxed break-words">{{ chk.detail }}</div>
        </div>
        <span class="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">{{ chk.durationMs }}ms</span>
      </li>
    </ul>
  </div>
</template>
