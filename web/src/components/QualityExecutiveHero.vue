<script setup lang="ts">
import type { RunDetail } from '../../../src/core/types.js';
import type { ActionableTargetModule, QualityModuleBreakdown, QualityModuleKey } from '../lib/quality-modules.js';

const props = defineProps<{
  runDetail: RunDetail;
  modules: QualityModuleBreakdown;
  activeModule: QualityModuleKey;
}>();

const emit = defineEmits<{
  (e: 'selectModule', key: QualityModuleKey): void;
}>();

const toggleCard = (key: ActionableTargetModule) => {
  emit('selectModule', props.activeModule === key ? 'all' : key);
};

const gradeCls = (grade: string, passed: boolean) => {
  if (grade === 'BLOCKED' || !passed) return 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
  if (grade === 'S+' || grade === 'S' || grade === 'A') return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
  return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
};

const barStyle = (score: number) => ({
  transform: `scaleX(${Math.max(0.03, Math.min(1, score / 100)).toFixed(3)})`,
});

const moduleLabel: Record<ActionableTargetModule, string> = {
  security: '安全模块',
  performance: '性能模块',
  experience: '体验模块',
  engineering: '工程规范',
};

const secPerfSummary = () => {
  const p = props.runDetail.verificationReport?.performance;
  if (!p) return `${props.modules.performance.passedCount}/${props.modules.performance.totalCount} 预算与韧性通过`;
  return `P95 ${p.p95Ms}ms · ${p.rps} rps · ${props.modules.performance.factors.filter((f) => f.active).length} 维实测`;
};
</script>

<template>
  <div class="space-y-3.5">
    <!-- Release Verdict Strip -->
    <div
      class="rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 border-l-4 surface-subtle"
      :class="modules.passed ? 'border-l-emerald-500' : 'border-l-rose-500'"
    >
      <div class="space-y-1 min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <span
            class="inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-bold shrink-0"
            :class="modules.passed ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/20 text-rose-700 dark:text-rose-300'"
          >{{ modules.passed ? '✓' : '✕' }}</span>
          <h3 class="text-sm font-bold">{{ modules.verdictTitle }}</h3>
          <span class="font-mono text-[10px] px-2 py-0.5 rounded-full font-semibold" :class="gradeCls(modules.overallGrade, modules.passed)">
            {{ modules.overallGrade }}
          </span>
        </div>
        <p class="text-xs text-[var(--text-muted)] leading-relaxed">{{ modules.verdictSummary }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums shrink-0">
        <span class="px-2 py-0.5 rounded-full bg-purple-500/10 text-purple-700 dark:text-purple-300 font-medium">{{ modules.experience.terminalLabel }}</span>
        <span class="px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 font-mono font-medium">{{ modules.performance.stressTier }}</span>
        <span v-if="runDetail.watchdogStatus" class="px-2 py-0.5 rounded-full font-mono font-medium" :class="gradeCls(runDetail.watchdogStatus.state === 'healthy' ? 'A' : 'D', runDetail.watchdogStatus.state === 'healthy')">
          哨兵 {{ runDetail.watchdogStatus.state.toUpperCase() }}<template v-if="runDetail.watchdogStatus.lastLatencyMs !== null"> · {{ runDetail.watchdogStatus.lastLatencyMs }}ms</template>
        </span>
        <span class="px-2 py-0.5 rounded-full bg-slate-500/10 text-[var(--text-muted)] font-mono">
          {{ modules.totalPassedChecks }}/{{ modules.totalChecks }} · {{ modules.totalDurationMs }}ms
        </span>
      </div>
    </div>

    <!-- 4 Unified Standalone Pillar Cards -->
    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 tabular-nums">
      <button
        type="button"
        @click="emit('selectModule', 'all')"
        class="ff-press text-left surface-subtle rounded-2xl p-4 space-y-2 cursor-pointer transition-shadow"
        :class="activeModule === 'all' ? 'ring-2 ring-[var(--accent)]/60' : 'hover:ring-1 hover:ring-[var(--surface-ring)]'"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-[var(--text-muted)]">综合交付评级</span>
          <span class="font-mono text-[10px] px-2 py-0.5 rounded-full font-semibold" :class="gradeCls(modules.overallGrade, modules.passed)">{{ modules.overallGrade }}</span>
        </div>
        <div class="flex items-baseline gap-1.5">
          <span class="text-2xl font-bold">{{ modules.overallScore }}</span>
          <span class="text-xs text-[var(--text-muted)]">/ 100</span>
        </div>
        <div class="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
          <div class="h-full origin-left rounded-full transition-transform duration-300" :class="modules.passed ? 'bg-emerald-500' : 'bg-rose-500'" :style="barStyle(modules.overallScore)" />
        </div>
        <div class="text-[11px] text-[var(--text-muted)]">安全 40% · 真实性能 35% · 体验 25%</div>
      </button>

      <button
        type="button"
        @click="toggleCard('security')"
        class="ff-press text-left surface-subtle rounded-2xl p-4 space-y-2 cursor-pointer transition-shadow"
        :class="activeModule === 'security' ? 'ring-2 ring-emerald-500/70' : 'hover:ring-1 hover:ring-[var(--surface-ring)]'"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-[var(--text-muted)]">安全独立评分</span>
          <span class="font-mono text-[10px] px-2 py-0.5 rounded-full font-semibold" :class="gradeCls(modules.security.grade, modules.security.passed)">
            {{ modules.security.vetoTriggered ? '一票否决' : modules.security.grade }}
          </span>
        </div>
        <div class="flex items-baseline gap-1.5">
          <span class="text-2xl font-bold" :class="modules.security.vetoTriggered ? 'text-rose-600 dark:text-rose-300' : ''">{{ modules.security.score }}</span>
          <span class="text-xs text-[var(--text-muted)]">/ 100</span>
        </div>
        <div class="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
          <div class="h-full origin-left rounded-full transition-transform duration-300" :class="modules.security.passed ? 'bg-emerald-500' : 'bg-rose-500'" :style="barStyle(modules.security.score)" />
        </div>
        <div class="text-[11px] text-[var(--text-muted)]">
          {{ modules.security.passedCount }}/{{ modules.security.totalCount }} 防线通过 · 密钥隔离 {{ modules.security.secretKeysCount }} 项
        </div>
      </button>

      <button
        type="button"
        @click="toggleCard('performance')"
        class="ff-press text-left surface-subtle rounded-2xl p-4 space-y-2 cursor-pointer transition-shadow"
        :class="activeModule === 'performance' ? 'ring-2 ring-blue-500/70' : 'hover:ring-1 hover:ring-[var(--surface-ring)]'"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-[var(--text-muted)]">真实环境性能分</span>
          <span class="font-mono text-[10px] px-2 py-0.5 rounded-full font-semibold" :class="gradeCls(modules.performance.grade, modules.performance.passed)">{{ modules.performance.grade }}</span>
        </div>
        <div class="flex items-baseline gap-1.5">
          <span class="text-2xl font-bold">{{ modules.performance.score }}</span>
          <span class="text-xs text-[var(--text-muted)]">/ 100</span>
        </div>
        <div class="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
          <div class="h-full origin-left rounded-full transition-transform duration-300" :class="!modules.performance.passed ? 'bg-rose-500' : modules.performance.score >= 85 ? 'bg-blue-500' : 'bg-amber-500'" :style="barStyle(modules.performance.score)" />
        </div>
        <div class="text-[11px] text-[var(--text-muted)]">{{ secPerfSummary() }}</div>
      </button>

      <button
        type="button"
        @click="toggleCard('experience')"
        class="ff-press text-left surface-subtle rounded-2xl p-4 space-y-2 cursor-pointer transition-shadow"
        :class="activeModule === 'experience' ? 'ring-2 ring-purple-500/70' : 'hover:ring-1 hover:ring-[var(--surface-ring)]'"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-[var(--text-muted)]">体验与工程质量</span>
          <span class="font-mono text-[10px] px-2 py-0.5 rounded-full font-semibold" :class="gradeCls(modules.experience.grade, modules.experience.passed)">{{ modules.experience.grade }}</span>
        </div>
        <div class="flex items-baseline gap-1.5">
          <span class="text-2xl font-bold">{{ modules.experience.score }}</span>
          <span class="text-xs text-[var(--text-muted)]">/ 100</span>
        </div>
        <div class="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
          <div class="h-full origin-left rounded-full transition-transform duration-300" :class="modules.experience.passed ? 'bg-purple-500' : 'bg-rose-500'" :style="barStyle(modules.experience.score)" />
        </div>
        <div class="text-[11px] text-[var(--text-muted)]">
          <template v-if="modules.experience.visualQaScore !== null">视觉 {{ modules.experience.visualQaScore }} · </template>
          <template v-if="runDetail.qualityScorecard">AC {{ runDetail.qualityScorecard.acCoveragePercent }}% · 代码 {{ runDetail.qualityScorecard.codeQualityScore }}</template>
          <template v-else>{{ modules.experience.passedCount }}/{{ modules.experience.totalCount }} 体验项通过</template>
        </div>
      </button>
    </div>

    <!-- Exception-First Tray (Only shown when issues exist) -->
    <div v-if="modules.exceptions.length" class="surface-subtle rounded-2xl p-4 space-y-2 border border-rose-500/25 bg-rose-500/[0.04]">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-bold text-rose-700 dark:text-rose-300">待处理阻断与异常速览 ({{ modules.exceptions.length }})</span>
        <span class="text-[11px] text-[var(--text-muted)]">点击条目直达对应模块明细</span>
      </div>
      <ul class="space-y-1.5 text-xs">
        <li
          v-for="item in modules.exceptions.slice(0, 6)"
          :key="item.id"
          class="rounded-xl px-3 py-2 bg-rose-500/10 flex flex-wrap items-start justify-between gap-2"
        >
          <div class="min-w-0 flex-1 space-y-0.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase bg-rose-500/20 text-rose-700 dark:text-rose-300">{{ item.severity }}</span>
              <span class="font-mono font-semibold">[{{ item.rule }}]</span>
              <span class="font-medium">{{ item.title }}</span>
            </div>
            <div class="text-[var(--text-muted)] break-words">{{ item.detail }}</div>
          </div>
          <button
            type="button"
            @click="emit('selectModule', item.targetModule)"
            class="ff-press text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] text-rose-700 dark:text-rose-300 shrink-0 cursor-pointer"
          >定位{{ moduleLabel[item.targetModule] }} →</button>
        </li>
      </ul>
      <div v-if="modules.exceptions.length > 6" class="text-[11px] text-[var(--text-muted)]">
        其余 {{ modules.exceptions.length - 6 }} 项异常已自动在对应模块中展开。
      </div>
    </div>
  </div>
</template>
