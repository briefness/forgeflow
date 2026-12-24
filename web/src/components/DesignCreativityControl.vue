<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n/index.js';

const props = withDefaults(defineProps<{
  modelValue: number;
  compact?: boolean;
  disabled?: boolean;
  idPrefix?: string;
}>(), {
  compact: false,
  disabled: false,
  idPrefix: 'creativity',
});

const emit = defineEmits<{
  'update:modelValue': [value: number];
}>();

const val = computed(() => Math.max(0, Math.min(100, Math.round(Number(props.modelValue ?? 50)))));
const tier = computed(() => (val.value <= 30 ? 'precision' : val.value <= 65 ? 'balanced' : 'avant-garde'));
const tierLabel = computed(() =>
  tier.value === 'precision' ? t('极简精密', 'Precision')
    : tier.value === 'balanced' ? t('均衡旗舰', 'Balanced')
      : t('先锋创意', 'Avant-Garde')
);
const tierClass = computed(() =>
  tier.value === 'precision'
    ? 'bg-slate-500/12 text-slate-700 dark:text-slate-300'
    : tier.value === 'balanced'
      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
      : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
);
const tierHint = computed(() =>
  tier.value === 'precision'
    ? t('单色克制、极速微交互、零多余 3D，聚焦信息密度与效率', 'Monochrome discipline, crisp micro-feedback, zero decorative 3D.')
    : tier.value === 'balanced'
      ? t('默认最优：360° OKLCH 洁净原创色 + 智能匹配参数化 3D 与活业务动效', 'Default flagship: clean OKLCH palette + matched parametric 3D & living UI.')
      : t('大胆物理隐喻、非常规非对称构图、强交互 3D 主舞台与完整滚轮叙事（对比度与洁净度仍锁死）', 'Bold physical metaphor, asymmetric rhythm, hero 3D & scroll narrative (contrast stays locked).')
);

const presets = computed(() => [
  { v: 20, label: t('20 极简', '20 Minimal') },
  { v: 50, label: t('50 默认', '50 Default') },
  { v: 85, label: t('85 先锋', '85 Bold') },
]);

function update(raw: number) {
  emit('update:modelValue', Math.max(0, Math.min(100, Math.round(raw))));
}
</script>

<template>
  <div :class="compact ? 'space-y-2 text-xs' : 'space-y-2.5 rounded-xl p-3 surface-card text-xs'">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <label :for="`${idPrefix}-slider`" class="font-medium shrink-0">{{ t('设计创意度', 'Design Creativity') }}</label>
        <span class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold shrink-0" :class="tierClass">{{ tierLabel }}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button v-if="val !== 50 && !disabled" type="button" class="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] underline" @click="update(50)">{{ t('恢复默认', 'Reset') }}</button>
        <span class="font-mono font-semibold tabular-nums text-[var(--text-primary)]">{{ val }}</span>
      </div>
    </div>

    <input
      :id="`${idPrefix}-slider`"
      type="range"
      min="0"
      max="100"
      step="5"
      :disabled="disabled"
      :value="val"
      :aria-label="t('设计创意度滑块 0 到 100', 'Design creativity slider 0 to 100')"
      class="w-full accent-[var(--text-primary)] cursor-pointer disabled:opacity-50"
      @input="update(Number(($event.target as HTMLInputElement).value))"
    />

    <div class="flex flex-wrap items-center justify-between gap-1.5">
      <div class="flex items-center gap-1">
        <button
          v-for="p in presets"
          :key="p.v"
          type="button"
          :disabled="disabled"
          class="h-6 px-2 rounded-md text-[10px] font-medium ff-press disabled:opacity-50"
          :class="val === p.v ? 'ff-btn-primary' : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
          @click="update(p.v)"
        >{{ p.label }}</button>
      </div>
    </div>
    <p class="m-0 text-[10px] leading-relaxed text-[var(--text-muted)]">{{ tierHint }}</p>
  </div>
</template>
