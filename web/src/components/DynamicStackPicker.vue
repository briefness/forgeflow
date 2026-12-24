<script setup lang="ts">
import { computed } from 'vue';
import {
  BACKEND_FRAMEWORKS, CSS_LIBRARIES, DATABASE_CHOICES, FRONTEND_FRAMEWORKS, UI_LIBRARIES,
  normalizeStackPreferences, resolveFrameworkPlan,
  type QualityTier, type StackPreferences,
} from '../../../src/core/profiles/framework-catalog.js';
import type { TargetType } from '../../../src/core/types.js';
import { t } from '../i18n/index.js';
import {
  translateArchitecturePattern, translateSelectionRationale, translateStackAdvisory,
} from '../i18n/catalog-translations.js';
import { translateStackOption } from '../i18n/meta-translations.js';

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

const translatedArch = computed(() => translateArchitecturePattern(resolvedPlan.value.architecture));
const translatedRationale = computed(() => translateSelectionRationale(resolvedPlan.value.selectionRationale));
const translatedAdvisories = computed(() =>
  resolvedPlan.value.advisories.map((adv) => ({ ...adv, ...translateStackAdvisory(adv) }))
);

const fields = computed(() => [
  { key: 'frontendFramework', suffix: 'fe', cat: 'fe' as const, label: t('前端框架', 'Frontend Framework'), auto: t(`智能自动推断（${resolvedPlan.value.frontend.shortName}）`, `Auto (${translateStackOption(resolvedPlan.value.frontend, 'fe').shortName})`), value: props.modelValue?.frontendFramework ?? 'auto', options: FRONTEND_FRAMEWORKS },
  { key: 'uiLibrary', suffix: 'ui', cat: 'ui' as const, label: t('UI 组件库与图标体系（支持动态启用或关闭）', 'UI Kit & Icons'), auto: t(`智能自动匹配（${resolvedPlan.value.uiLibrary.shortName}）`, `Auto (${translateStackOption(resolvedPlan.value.uiLibrary, 'ui').shortName})`), value: props.modelValue?.uiLibrary ?? 'auto', options: UI_LIBRARIES },
  { key: 'cssLibrary', suffix: 'css', cat: 'css' as const, label: t('CSS 样式库（自动匹配框架，避免全手写冗余 CSS）', 'CSS Styling Library'), auto: t(`智能自动匹配（${resolvedPlan.value.cssLibrary.shortName}）`, `Auto (${translateStackOption(resolvedPlan.value.cssLibrary, 'css').shortName})`), value: props.modelValue?.cssLibrary ?? 'auto', options: CSS_LIBRARIES },
  { key: 'backendFramework', suffix: 'be', cat: 'be' as const, label: t('后端框架', 'Backend Framework'), auto: t(`智能自动推断（${resolvedPlan.value.backend.shortName}）`, `Auto (${translateStackOption(resolvedPlan.value.backend, 'be').shortName})`), value: props.modelValue?.backendFramework ?? 'auto', options: BACKEND_FRAMEWORKS },
  { key: 'database', suffix: 'db', cat: 'db' as const, label: t('数据库 / 存储', 'Database / Storage'), auto: t(`智能自动推断（${resolvedPlan.value.database.shortName}）`, `Auto (${translateStackOption(resolvedPlan.value.database, 'db').shortName})`), value: props.modelValue?.database ?? 'auto', options: DATABASE_CHOICES },
] as const);

const isCustomized = computed(() => fields.value.some((f) => f.value !== 'auto'));

const scoreBadgeClass = (score: number) =>
  score >= 90
    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
    : score >= 80
      ? 'bg-blue-500/12 text-blue-700 dark:text-blue-300'
      : 'bg-amber-500/14 text-amber-800 dark:text-amber-300';

const tierHint = (opt: { securityTier: QualityTier; performanceTier: QualityTier }) =>
  t(`[安全 ${opt.securityTier} · 性能 ${opt.performanceTier}]`, `[Sec ${opt.securityTier} · Perf ${opt.performanceTier}]`);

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

function applyRecommendedPatch(patch?: Partial<StackPreferences>) {
  if (!patch) return;
  const next: StackPreferences = {
    frontendFramework: props.modelValue?.frontendFramework ?? 'auto',
    uiLibrary: props.modelValue?.uiLibrary ?? 'auto',
    cssLibrary: props.modelValue?.cssLibrary ?? 'auto',
    backendFramework: props.modelValue?.backendFramework ?? 'auto',
    database: props.modelValue?.database ?? 'auto',
    ...patch,
  };
  emit('update:modelValue', normalizeStackPreferences(next));
}
</script>

<template>
  <details class="rounded-2xl p-3.5 surface-subtle text-xs">
    <summary class="cursor-pointer select-none flex flex-wrap items-center justify-between gap-2">
      <span class="font-semibold">{{ t('安全与性能优先 · 动态技术栈与架构选型器', 'Security & Performance First · Stack & Architecture Selector') }}</span>
      <span class="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span
          v-if="translatedAdvisories.length > 0"
          class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-200 font-semibold"
        >{{ t(`⚠ ${translatedAdvisories.length} 项提示`, `⚠ ${translatedAdvisories.length} alert(s)`) }}</span>
        <span class="px-2 py-0.5 rounded-md font-semibold tabular-nums" :class="scoreBadgeClass(resolvedPlan.securityScore)">{{ t(`安全 ${resolvedPlan.securityScore}`, `Sec ${resolvedPlan.securityScore}`) }}</span>
        <span class="px-2 py-0.5 rounded-md font-semibold tabular-nums" :class="scoreBadgeClass(resolvedPlan.performanceScore)">{{ t(`性能 ${resolvedPlan.performanceScore}`, `Perf ${resolvedPlan.performanceScore}`) }}</span>
        <span class="px-2 py-0.5 rounded-md bg-violet-500/12 text-violet-700 dark:text-violet-300 font-medium">{{ translatedArch.shortName }}</span>
        <span
          v-if="resolvedPlan.hardwareCrypto.tier !== 'standard'"
          class="px-2 py-0.5 rounded-md font-semibold"
          :class="resolvedPlan.hardwareCrypto.tier === 'financial_strict' ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300' : 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'"
        >{{ t(resolvedPlan.hardwareCrypto.labelZh, resolvedPlan.hardwareCrypto.labelEn) }}</span>
        <span class="px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-700 dark:text-blue-300 font-medium">{{ translateStackOption(resolvedPlan.frontend, 'fe').shortName }}</span>
        <span class="text-[var(--text-muted)]">+</span>
        <span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium">{{ translateStackOption(resolvedPlan.backend, 'be').shortName }}</span>
        <span class="text-[var(--text-muted)]">+</span>
        <span class="px-2 py-0.5 rounded-md bg-slate-500/12 text-[var(--text-primary)] font-medium">{{ translateStackOption(resolvedPlan.database, 'db').shortName }}</span>
        <span class="text-[10px] text-[var(--text-muted)]">{{ isCustomized ? t('· 已定制', '· Custom') : t('· 自动推断', '· Auto') }}</span>
      </span>
    </summary>

    <div class="pt-3 mt-2.5 ff-hairline-t space-y-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div v-for="fld in fields" :key="fld.key">
          <label :for="`${idPrefix}-${fld.suffix}`" class="block text-[11px] font-medium text-[var(--text-muted)] mb-1">{{ fld.label }}</label>
          <select :id="`${idPrefix}-${fld.suffix}`" :value="fld.value" class="ff-input text-xs" @change="updatePart(fld.key, ($event.target as HTMLSelectElement).value)">
            <option value="auto">{{ fld.auto }}</option>
            <option v-for="opt in fld.options" :key="opt.id" :value="opt.id">{{ translateStackOption(opt, fld.cat).name }} {{ tierHint(opt) }}</option>
          </select>
        </div>
      </div>

      <div v-if="translatedAdvisories.length" class="space-y-1.5">
        <div
          v-for="adv in translatedAdvisories"
          :key="adv.code"
          class="rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] leading-relaxed"
          :class="adv.severity === 'warning' ? 'bg-amber-500/12 text-amber-900 dark:text-amber-200 ring-1 ring-amber-500/25' : 'bg-blue-500/10 text-blue-800 dark:text-blue-200 ring-1 ring-blue-500/20'"
        >
          <div class="min-w-0 flex-1">
            <strong class="font-semibold">{{ adv.title }}</strong>
            <span class="ml-1 opacity-90">{{ adv.detail }}</span>
          </div>
          <button
            v-if="adv.recommendedPatch"
            type="button"
            class="shrink-0 h-6 px-2.5 rounded-md font-medium bg-amber-600 text-white hover:bg-amber-500 ff-press cursor-pointer text-[11px]"
            @click="applyRecommendedPatch(adv.recommendedPatch)"
          >{{ adv.recommendedLabel || t('采纳更优推荐', 'Apply Recommended') }}</button>
        </div>
      </div>

      <div class="rounded-xl px-3 py-2.5 bg-[var(--surface)] ring-1 ring-slate-500/15 space-y-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-[var(--text-primary)]">{{ t('架构蓝图与安全性能评级（单文件 ≤ 300 行 · 零循环依赖）', 'Architecture Blueprint & Ratings (≤ 300 lines/file · acyclic)') }}</span>
          <button v-if="isCustomized" type="button" class="text-[11px] text-blue-600 dark:text-blue-400 hover:underline ff-press" @click="emit('update:modelValue', null)">{{ t('恢复自动推断', 'Reset to Auto') }}</button>
        </div>
        <p><strong class="text-[var(--text-primary)]">{{ t('6 维需求画像：', '6D Profile: ') }}</strong><code class="text-[10px]">{{ resolvedPlan.requirementProfile.carrier }} · {{ resolvedPlan.requirementProfile.workload }} · {{ resolvedPlan.requirementProfile.securityLevel }} · {{ resolvedPlan.requirementProfile.dataShape }} · {{ resolvedPlan.requirementProfile.hardwareCapability }}</code></p>
        <p><strong class="text-[var(--text-primary)]">{{ t('架构模式：', 'Architecture: ') }}</strong>{{ translatedArch.name }} — {{ translatedArch.coreInvariants }}</p>
        <p v-if="resolvedPlan.mobileSecurity && resolvedPlan.mobileSecurity.tier !== 'standard'"><strong class="text-[var(--text-primary)]">{{ t('移动端安全分层：', 'Mobile Security Layer: ') }}</strong>{{ t(resolvedPlan.mobileSecurity.labelZh, resolvedPlan.mobileSecurity.labelEn) }} — {{ t(resolvedPlan.mobileSecurity.summaryZh, resolvedPlan.mobileSecurity.summaryEn) }}</p>
        <p v-if="resolvedPlan.hardwareCrypto.tier !== 'standard'"><strong class="text-[var(--text-primary)]">{{ t('硬件加密（按需启用）：', 'Hardware Crypto (Scenario-Gated): ') }}</strong>{{ t(resolvedPlan.hardwareCrypto.labelZh, resolvedPlan.hardwareCrypto.labelEn) }} ({{ resolvedPlan.hardwareCrypto.capabilities.join(', ') }}) — {{ t(resolvedPlan.hardwareCrypto.rationaleZh, resolvedPlan.hardwareCrypto.rationaleEn) }}</p>
        <p><strong class="text-[var(--text-primary)]">{{ t('选型依据：', 'Rationale: ') }}</strong>{{ translatedRationale }}</p>
        <p><strong class="text-[var(--text-primary)]">{{ t('CSS 样式体系：', 'CSS Stack: ') }}</strong>{{ translateStackOption(resolvedPlan.cssLibrary, 'css').name }} — {{ translateStackOption(resolvedPlan.cssLibrary, 'css').tagline }}</p>
        <p><strong class="text-[var(--text-primary)]">{{ t('UI 组件与图标：', 'UI & Icons: ') }}</strong>{{ translateStackOption(resolvedPlan.uiLibrary, 'ui').tagline }}</p>
        <p><strong class="text-[var(--text-primary)]">{{ t('前端模块：', 'Frontend Layout: ') }}</strong>{{ translateStackOption(resolvedPlan.frontend, 'fe').moduleLayout }}</p>
        <p><strong class="text-[var(--text-primary)]">{{ t('后端模块：', 'Backend Layout: ') }}</strong>{{ translateStackOption(resolvedPlan.backend, 'be').moduleLayout }}</p>
      </div>
    </div>
  </details>
</template>
