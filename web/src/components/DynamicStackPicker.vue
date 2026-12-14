<script setup lang="ts">
import { computed } from 'vue';
import {
  BACKEND_FRAMEWORKS,
  CSS_LIBRARIES,
  DATABASE_CHOICES,
  FRONTEND_FRAMEWORKS,
  UI_LIBRARIES,
  normalizeStackPreferences,
  resolveFrameworkPlan,
  type BackendFrameworkId,
  type CssLibraryId,
  type DatabaseChoiceId,
  type FrontendFrameworkId,
  type StackPreferences,
  type UiLibraryId,
} from '../../../src/core/profiles/framework-catalog.js';
import type { TargetType } from '../../../src/core/types.js';

const props = defineProps<{
  modelValue: StackPreferences | null;
  requirement: string;
  targetType: TargetType;
  idPrefix: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: StackPreferences | null];
}>();

const frontendFramework = computed<FrontendFrameworkId>(
  () => props.modelValue?.frontendFramework ?? 'auto'
);
const uiLibrary = computed<UiLibraryId>(
  () => props.modelValue?.uiLibrary ?? 'auto'
);
const cssLibrary = computed<CssLibraryId>(
  () => props.modelValue?.cssLibrary ?? 'auto'
);
const backendFramework = computed<BackendFrameworkId>(
  () => props.modelValue?.backendFramework ?? 'auto'
);
const databaseChoice = computed<DatabaseChoiceId>(
  () => props.modelValue?.database ?? 'auto'
);

const resolvedPlan = computed(() =>
  resolveFrameworkPlan({
    requirement: props.requirement,
    targetType: props.targetType,
    preferences: props.modelValue,
  })
);

const isCustomized = computed(
  () =>
    frontendFramework.value !== 'auto' ||
    uiLibrary.value !== 'auto' ||
    cssLibrary.value !== 'auto' ||
    backendFramework.value !== 'auto' ||
    databaseChoice.value !== 'auto'
);

function updatePart(patch: Partial<StackPreferences>) {
  const next: StackPreferences = {
    frontendFramework: patch.frontendFramework ?? frontendFramework.value,
    uiLibrary: patch.uiLibrary ?? uiLibrary.value,
    cssLibrary: patch.cssLibrary ?? cssLibrary.value,
    backendFramework: patch.backendFramework ?? backendFramework.value,
    database: patch.database ?? databaseChoice.value,
  };
  emit('update:modelValue', normalizeStackPreferences(next));
}

function resetAuto() {
  emit('update:modelValue', null);
}
</script>

<template>
  <details class="rounded-2xl p-3.5 surface-subtle text-xs">
    <summary class="cursor-pointer select-none flex flex-wrap items-center justify-between gap-2">
      <span class="font-semibold">
        动态技术栈、CSS / UI 组件库与模块化架构（可随时切换）
      </span>
      <span class="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span class="px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-700 dark:text-blue-300 font-medium">
          {{ resolvedPlan.frontend.shortName }}
        </span>
        <span class="text-[var(--text-muted)]">·</span>
        <span class="px-2 py-0.5 rounded-md bg-cyan-500/12 text-cyan-800 dark:text-cyan-300 font-medium">
          {{ resolvedPlan.cssLibrary.shortName }}
        </span>
        <span class="text-[var(--text-muted)]">·</span>
        <span class="px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-300 font-medium">
          {{ resolvedPlan.uiLibrary.shortName }}
        </span>
        <span class="text-[var(--text-muted)]">+</span>
        <span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium">
          {{ resolvedPlan.backend.shortName }}
        </span>
        <span class="text-[var(--text-muted)]">+</span>
        <span class="px-2 py-0.5 rounded-md bg-slate-500/12 text-[var(--text-primary)] font-medium">
          {{ resolvedPlan.database.shortName }}
        </span>
        <span class="text-[10px] text-[var(--text-muted)]">
          {{ isCustomized ? '· 已定制' : '· 自动推断' }}
        </span>
      </span>
    </summary>

    <div class="pt-3 mt-2.5 border-t border-slate-500/15 space-y-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label :for="`${idPrefix}-fe`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
            前端框架
          </label>
          <select
            :id="`${idPrefix}-fe`"
            :value="frontendFramework"
            class="ff-input text-xs"
            @change="updatePart({ frontendFramework: ($event.target as HTMLSelectElement).value as FrontendFrameworkId })"
          >
            <option value="auto">智能自动推断（{{ resolvedPlan.frontend.shortName }}）</option>
            <option v-for="fw in FRONTEND_FRAMEWORKS" :key="fw.id" :value="fw.id">
              {{ fw.name }}
            </option>
          </select>
        </div>

        <div>
          <label :for="`${idPrefix}-ui`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
            UI 组件库与图标体系（支持动态启用或关闭）
          </label>
          <select
            :id="`${idPrefix}-ui`"
            :value="uiLibrary"
            class="ff-input text-xs"
            @change="updatePart({ uiLibrary: ($event.target as HTMLSelectElement).value as UiLibraryId })"
          >
            <option value="auto">智能自动匹配（{{ resolvedPlan.uiLibrary.shortName }}）</option>
            <option v-for="lib in UI_LIBRARIES" :key="lib.id" :value="lib.id">
              {{ lib.name }}
            </option>
          </select>
        </div>

        <div>
          <label :for="`${idPrefix}-css`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
            CSS 样式库（自动匹配框架，避免全手写冗余 CSS）
          </label>
          <select
            :id="`${idPrefix}-css`"
            :value="cssLibrary"
            class="ff-input text-xs"
            @change="updatePart({ cssLibrary: ($event.target as HTMLSelectElement).value as CssLibraryId })"
          >
            <option value="auto">智能自动匹配（{{ resolvedPlan.cssLibrary.shortName }}）</option>
            <option v-for="css in CSS_LIBRARIES" :key="css.id" :value="css.id">
              {{ css.name }}
            </option>
          </select>
        </div>

        <div>
          <label :for="`${idPrefix}-be`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
            后端框架
          </label>
          <select
            :id="`${idPrefix}-be`"
            :value="backendFramework"
            class="ff-input text-xs"
            @change="updatePart({ backendFramework: ($event.target as HTMLSelectElement).value as BackendFrameworkId })"
          >
            <option value="auto">智能自动推断（{{ resolvedPlan.backend.shortName }}）</option>
            <option v-for="fw in BACKEND_FRAMEWORKS" :key="fw.id" :value="fw.id">
              {{ fw.name }}
            </option>
          </select>
        </div>

        <div>
          <label :for="`${idPrefix}-db`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
            数据库 / 存储
          </label>
          <select
            :id="`${idPrefix}-db`"
            :value="databaseChoice"
            class="ff-input text-xs"
            @change="updatePart({ database: ($event.target as HTMLSelectElement).value as DatabaseChoiceId })"
          >
            <option value="auto">智能自动推断（{{ resolvedPlan.database.shortName }}）</option>
            <option v-for="db in DATABASE_CHOICES" :key="db.id" :value="db.id">
              {{ db.name }}
            </option>
          </select>
        </div>
      </div>

      <div class="rounded-xl px-3 py-2.5 bg-[var(--surface)] ring-1 ring-slate-500/15 space-y-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-[var(--text-primary)]">
            组件库策略与模块化架构蓝图（单文件 ≤ 300 行 · 零循环依赖）
          </span>
          <button
            v-if="isCustomized"
            type="button"
            class="text-[11px] text-blue-600 dark:text-blue-400 hover:underline active:scale-[0.96] transition-[transform] duration-150"
            @click="resetAuto"
          >
            恢复自动推断
          </button>
        </div>
        <p><strong class="text-[var(--text-primary)]">CSS 样式体系：</strong>{{ resolvedPlan.cssLibrary.name }} — {{ resolvedPlan.cssLibrary.tagline }}</p>
        <p><strong class="text-[var(--text-primary)]">UI 组件与图标：</strong>{{ resolvedPlan.uiLibrary.tagline }}</p>
        <p><strong class="text-[var(--text-primary)]">前端模块：</strong>{{ resolvedPlan.frontend.moduleLayout }}</p>
        <p><strong class="text-[var(--text-primary)]">后端模块：</strong>{{ resolvedPlan.backend.moduleLayout }}</p>
      </div>
    </div>
  </details>
</template>
