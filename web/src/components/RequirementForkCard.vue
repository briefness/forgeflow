<script setup lang="ts">
import type { RequirementForkAssessment } from '../../../src/core/profiles/requirement-forks.js';
import { t } from '../i18n/index.js';

const props = defineProps<{
  assessment: RequirementForkAssessment;
  modelValue: Record<string, string>;
  dismissed: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [next: Record<string, string>];
  dismiss: [];
}>();

function isSelected(forkId: string, optionId: string, defaultOptionId: string): boolean {
  return (props.modelValue[forkId] ?? defaultOptionId) === optionId;
}

function selectOption(forkId: string, optionId: string) {
  emit('update:modelValue', { ...props.modelValue, [forkId]: optionId });
}
</script>

<template>
  <div
    v-if="!dismissed && assessment.level === 'red' && assessment.forks.length > 0"
    class="rounded-2xl p-3.5 bg-amber-500/[0.07] ring-1 ring-amber-500/25 space-y-2.5 text-xs"
    role="region"
    :aria-label="t('关键架构分叉确认', 'Critical architecture fork confirmation')"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <span class="h-2 w-2 rounded-full bg-amber-500 shrink-0"></span>
        <span class="font-semibold text-[var(--text-primary)]">
          {{ t(`发现 ${assessment.forks.length} 处关键架构分叉（已预选推荐值，直接创建也可）`, `${assessment.forks.length} key architecture choice(s) pre-selected — adjust or create now`) }}
        </span>
      </div>
      <button
        type="button"
        class="h-6 px-2 rounded-md text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.05] dark:hover:bg-white/[0.06] ff-press shrink-0"
        @click="emit('dismiss')"
      >
        {{ t('按默认跳过', 'Use defaults & hide') }}
      </button>
    </div>

    <div class="space-y-2">
      <div v-for="fork in assessment.forks" :key="fork.id" class="space-y-1">
        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span class="font-medium text-[var(--text-primary)]">{{ t(fork.titleZh, fork.titleEn) }}</span>
          <span class="text-[11px] text-[var(--text-muted)]">{{ t(fork.reasonZh, fork.reasonEn) }}</span>
        </div>
        <div class="flex flex-wrap gap-1.5" role="radiogroup" :aria-label="t(fork.titleZh, fork.titleEn)">
          <button
            v-for="opt in fork.options"
            :key="opt.id"
            type="button"
            role="radio"
            :aria-checked="isSelected(fork.id, opt.id, fork.defaultOptionId)"
            class="h-7 px-2.5 rounded-lg text-[11px] font-medium ring-1 transition ff-press inline-flex items-center gap-1"
            :class="isSelected(fork.id, opt.id, fork.defaultOptionId)
              ? 'ff-btn-primary ring-transparent'
              : 'bg-[var(--bg-surface)] text-[var(--text-primary)] ring-slate-500/20 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'"
            @click="selectOption(fork.id, opt.id)"
          >
            <span>{{ t(opt.labelZh, opt.labelEn) }}</span>
            <span
              v-if="opt.recommended"
              class="text-[9px] px-1 py-px rounded"
              :class="isSelected(fork.id, opt.id, fork.defaultOptionId) ? 'bg-white/20 text-white' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'"
            >
              {{ t('推荐', 'Best') }}
            </span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
