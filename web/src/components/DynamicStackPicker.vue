<script setup lang="ts">
import { computed } from 'vue';
import {
  BACKEND_FRAMEWORKS, CSS_LIBRARIES, DATABASE_CHOICES, FRONTEND_FRAMEWORKS, UI_LIBRARIES,
  normalizeStackPreferences, resolveFrameworkPlan,
  type StackPreferences,
} from '../../../src/core/profiles/framework-catalog.js';
import type { TargetType } from '../../../src/core/types.js';

const props = defineProps<{
  modelValue: StackPreferences | null;
  requirement: string;
  targetType: TargetType;
  idPrefix: string;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: StackPreferences | null] }>();

const resolvedPlan = computed(() =>
  resolveFrameworkPlan({ requirement: props.requirement, targetType: props.targetType, preferences: props.modelValue })
);

const fields = computed(() => [
  { key: 'frontendFramework', suffix: 'fe', label: '前端框架', auto: `智能自动推断（${resolvedPlan.value.frontend.shortName}）`, value: props.modelValue?.frontendFramework ?? 'auto', options: FRONTEND_FRAMEWORKS },
  { key: 'uiLibrary', suffix: 'ui', label: 'UI 组件库与图标体系（支持动态启用或关闭）', auto: `智能自动匹配（${resolvedPlan.value.uiLibrary.shortName}）`, value: props.modelValue?.uiLibrary ?? 'auto', options: UI_LIBRARIES },
  { key: 'cssLibrary', suffix: 'css', label: 'CSS 样式库（自动匹配框架，避免全手写冗余 CSS）', auto: `智能自动匹配（${resolvedPlan.value.cssLibrary.shortName}）`, value: props.modelValue?.cssLibrary ?? 'auto', options: CSS_LIBRARIES },
  { key: 'backendFramework', suffix: 'be', label: '后端框架', auto: `智能自动推断（${resolvedPlan.value.backend.shortName}）`, value: props.modelValue?.backendFramework ?? 'auto', options: BACKEND_FRAMEWORKS },
  { key: 'database', suffix: 'db', label: '数据库 / 存储', auto: `智能自动推断（${resolvedPlan.value.database.shortName}）`, value: props.modelValue?.database ?? 'auto', options: DATABASE_CHOICES },
] as const);

const isCustomized = computed(() => fields.value.some((f) => f.value !== 'auto'));

function updatePart(key: keyof StackPreferences, val: string) {
  const next: StackPreferences = {
    frontendFramework: props.modelValue?.frontendFramework ?? 'auto',
    uiLibrary: props.modelValue?.uiLibrary ?? 'auto',
    cssLibrary: props.modelValue?.cssLibrary ?? 'auto',
    backendFramework: props.modelValue?.backendFramework ?? 'auto',
    database: props.modelValue?.database ?? 'auto',
    [key]: val,
  };
  emit('update:modelValue', normalizeStackPreferences(next));
}
</script>

<template>
  <details class="rounded-2xl p-3.5 surface-subtle text-xs">
    <summary class="cursor-pointer select-none flex flex-wrap items-center justify-between gap-2">
      <span class="font-semibold">动态技术栈、CSS / UI 组件库与模块化架构（可随时切换）</span>
      <span class="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span class="px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-700 dark:text-blue-300 font-medium">{{ resolvedPlan.frontend.shortName }}</span>
        <span class="text-[var(--text-muted)]">·</span>
        <span class="px-2 py-0.5 rounded-md bg-cyan-500/12 text-cyan-800 dark:text-cyan-300 font-medium">{{ resolvedPlan.cssLibrary.shortName }}</span>
        <span class="text-[var(--text-muted)]">·</span>
        <span class="px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-300 font-medium">{{ resolvedPlan.uiLibrary.shortName }}</span>
        <span class="text-[var(--text-muted)]">+</span>
        <span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium">{{ resolvedPlan.backend.shortName }}</span>
        <span class="text-[var(--text-muted)]">+</span>
        <span class="px-2 py-0.5 rounded-md bg-slate-500/12 text-[var(--text-primary)] font-medium">{{ resolvedPlan.database.shortName }}</span>
        <span class="text-[10px] text-[var(--text-muted)]">{{ isCustomized ? '· 已定制' : '· 自动推断' }}</span>
      </span>
    </summary>

    <div class="pt-3 mt-2.5 ff-hairline-t space-y-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div v-for="fld in fields" :key="fld.key">
          <label :for="`${idPrefix}-${fld.suffix}`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">{{ fld.label }}</label>
          <select :id="`${idPrefix}-${fld.suffix}`" :value="fld.value" class="ff-input text-xs" @change="updatePart(fld.key, ($event.target as HTMLSelectElement).value)">
            <option value="auto">{{ fld.auto }}</option>
            <option v-for="opt in fld.options" :key="opt.id" :value="opt.id">{{ opt.name }}</option>
          </select>
        </div>
      </div>

      <div class="rounded-xl px-3 py-2.5 bg-[var(--surface)] ring-1 ring-slate-500/15 space-y-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-[var(--text-primary)]">组件库策略与模块化架构蓝图（单文件 ≤ 300 行 · 零循环依赖）</span>
          <button v-if="isCustomized" type="button" class="text-[11px] text-blue-600 dark:text-blue-400 hover:underline ff-press" @click="emit('update:modelValue', null)">恢复自动推断</button>
        </div>
        <p><strong class="text-[var(--text-primary)]">CSS 样式体系：</strong>{{ resolvedPlan.cssLibrary.name }} — {{ resolvedPlan.cssLibrary.tagline }}</p>
        <p><strong class="text-[var(--text-primary)]">UI 组件与图标：</strong>{{ resolvedPlan.uiLibrary.tagline }}</p>
        <p><strong class="text-[var(--text-primary)]">前端模块：</strong>{{ resolvedPlan.frontend.moduleLayout }}</p>
        <p><strong class="text-[var(--text-primary)]">后端模块：</strong>{{ resolvedPlan.backend.moduleLayout }}</p>
      </div>
    </div>
  </details>
</template>
