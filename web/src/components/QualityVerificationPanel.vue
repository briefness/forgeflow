<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { TerminalProfileSpec } from '../../../src/core/profiles/terminal-standards.js';
import type { RunDetail } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { buildQualityModuleBreakdown, type QualityModuleKey } from '../lib/quality-modules.js';
import { t } from '../i18n/index.js';
import { translatePackLabel } from '../i18n/meta-translations.js';
import QualityExecutiveHero from './QualityExecutiveHero.vue';
import QualityModuleCheckGroup from './QualityModuleCheckGroup.vue';
import QualityPerformanceCockpit from './QualityPerformanceCockpit.vue';
import VirtualDeviceEmulator from './VirtualDeviceEmulator.vue';

const props = defineProps<{
  runDetail: RunDetail | null;
  isMobileTerminal?: boolean;
  terminalSpec?: TerminalProfileSpec | null;
  livePreview?: LivePreviewInfo | null;
  previewBusy?: boolean;
  canWrite?: boolean;
  isAppBuilt?: boolean;
}>();
const emit = defineEmits<{ startPreview: [silent?: boolean]; stopPreview: [] }>();
const autoBootedRuns = new Set<string>();
watch(
  () => [props.runDetail?.run.id, props.isMobileTerminal, props.isAppBuilt, props.livePreview?.active, props.canWrite] as const,
  ([runId, isMob, built, active, writable]) => {
    if (runId && isMob && built && !active && writable && !props.previewBusy && !autoBootedRuns.has(runId)) {
      autoBootedRuns.add(runId);
      emit('startPreview', true);
    }
  },
  { immediate: true }
);
const activeModule = ref<QualityModuleKey>('all');
const expandAllPassed = ref(false);
const routingOpen = ref(false);
const lightboxRef = ref<HTMLDialogElement | null>(null);
const lightboxItem = ref<{ url: string; title: string; tag: string } | null>(null);

const modules = computed(() => (props.runDetail ? buildQualityModuleBreakdown(props.runDetail) : null));
const showModule = (key: Exclude<QualityModuleKey, 'all'>) => activeModule.value === 'all' || activeModule.value === key;

const badge = (ok: boolean) => ok ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
const tabCls = (key: QualityModuleKey) => activeModule.value === key
  ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]'
  : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]';
const shotTag = (s: string) => s.startsWith('failure-') ? t('失败现场取证', 'Failure Capture') : s.startsWith('scenario-') ? t('业务节点截图', 'Scenario Capture') : s.includes('miniprogram-device') ? t('小程序虚拟真机 390×844', 'Mini-App Device 390×844') : s.includes('mobile-device') ? t('App 虚拟真机 393×852', 'App Device 393×852') : s.includes('desktop') ? 'Desktop 1280×800' : s.includes('mobile') ? 'Mobile 390×844' : 'Device';

const openLightbox = (url: string, title: string, tag: string) => {
  lightboxItem.value = { url, title, tag };
  lightboxRef.value?.showModal();
};
const closeLightbox = () => lightboxRef.value?.close();
const onLightboxBackdrop = (e: MouseEvent) => {
  if (e.target === lightboxRef.value) closeLightbox();
};
</script>

<template>
  <div class="space-y-4">
    <VirtualDeviceEmulator
      v-if="isMobileTerminal && terminalSpec && runDetail"
      :run-detail="runDetail"
      :terminal-spec="terminalSpec"
      :live-preview="livePreview"
      :preview-busy="previewBusy"
      :can-write="canWrite"
      @start-preview="emit('startPreview', false)"
      @stop-preview="emit('stopPreview')"
    />
    <div v-if="!runDetail?.qualityScorecard && !runDetail?.verificationReport" class="surface-subtle rounded-2xl p-6 text-center text-sm text-[var(--text-muted)]">
      {{ t('质量评分卡与实时验收报告将在 S5 预发验收阶段自动生成，涵盖安全一票否决评估、6 维真实环境性能打分与多端体验验收。', 'Quality scorecard and runtime verification report are generated in Stage S5 (security veto gate, 6-factor performance scoring, and multi-terminal UX checks).') }}
    </div>

    <template v-else-if="runDetail && modules">
      <QualityExecutiveHero
        :run-detail="runDetail"
        :modules="modules"
        :active-module="activeModule"
        @select-module="(k) => activeModule = k"
      />

      <!-- Module Filter Tabs + Global Controls -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div role="tablist" :aria-label="t('验收模块视图切换', 'Verification module filter')" class="flex flex-wrap gap-1.5">
          <button type="button" role="tab" :aria-selected="activeModule === 'all'" @click="activeModule = 'all'" class="ff-press text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer tabular-nums" :class="tabCls('all')">
            {{ t('全部模块', 'All') }} ({{ modules.totalChecks }})
          </button>
          <button type="button" role="tab" :aria-selected="activeModule === 'security'" @click="activeModule = 'security'" class="ff-press text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer inline-flex items-center gap-1.5 tabular-nums" :class="tabCls('security')">
            <span class="w-1.5 h-1.5 rounded-full" :class="modules.security.passed ? 'bg-emerald-500' : 'bg-rose-500'" />{{ t('安全', 'Security') }} {{ modules.security.score }}
          </button>
          <button type="button" role="tab" :aria-selected="activeModule === 'performance'" @click="activeModule = 'performance'" class="ff-press text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer inline-flex items-center gap-1.5 tabular-nums" :class="tabCls('performance')">
            <span class="w-1.5 h-1.5 rounded-full" :class="modules.performance.passed ? 'bg-emerald-500' : 'bg-rose-500'" />{{ t('真实性能', 'Performance') }} {{ modules.performance.score }}
          </button>
          <button type="button" role="tab" :aria-selected="activeModule === 'experience'" @click="activeModule = 'experience'" class="ff-press text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer inline-flex items-center gap-1.5 tabular-nums" :class="tabCls('experience')">
            <span class="w-1.5 h-1.5 rounded-full" :class="modules.experience.passed ? 'bg-emerald-500' : 'bg-rose-500'" />{{ t('体验', 'Experience') }} {{ modules.experience.score }}
          </button>
          <button type="button" role="tab" :aria-selected="activeModule === 'engineering'" @click="activeModule = 'engineering'" class="ff-press text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer inline-flex items-center gap-1.5 tabular-nums" :class="tabCls('engineering')">
            {{ t('工程规范与 AC', 'Engineering & AC') }}
          </button>
        </div>

        <button
          type="button"
          @click="expandAllPassed = !expandAllPassed"
          class="ff-press text-[11px] font-medium px-2.5 py-1 rounded-full surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
        >{{ expandAllPassed ? t('收起已通过明细', 'Collapse Passed') : t('展开全部明细', 'Expand All') }}</button>
      </div>

      <!-- Compact Adaptive Verification Plan -->
      <div v-if="runDetail.verificationReport?.verificationPlan" class="surface-subtle rounded-xl px-3.5 py-2 text-xs">
        <button type="button" @click="routingOpen = !routingOpen" class="w-full flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-semibold">{{ t('自适应验收路由', 'Adaptive Verification Plan') }}</span>
            <span class="text-[11px] text-emerald-700 dark:text-emerald-300 tabular-nums">{{ t(`已启用 ${runDetail.verificationReport.verificationPlan.packs.filter((p) => p.active).length} 个专项包`, `${runDetail.verificationReport.verificationPlan.packs.filter((p) => p.active).length} active packs`) }}</span>
            <span v-if="runDetail.verificationReport.verificationPlan.packs.some((p) => !p.active)" class="text-[11px] text-[var(--text-muted)] tabular-nums">
              · {{ t(`已跳过 ${runDetail.verificationReport.verificationPlan.packs.filter((p) => !p.active).length} 个冗余陪跑包`, `${runDetail.verificationReport.verificationPlan.packs.filter((p) => !p.active).length} skipped`) }}
            </span>
          </div>
          <span class="font-mono text-[10px] text-[var(--text-muted)]">{{ routingOpen ? t('收起 ▴', 'Hide ▴') : t('详情 ▾', 'Details ▾') }}</span>
        </button>
        <div v-if="routingOpen" class="pt-2 space-y-1.5">
          <div class="flex flex-wrap gap-1.5">
            <span v-for="pk in runDetail.verificationReport.verificationPlan.packs.filter((p) => p.active)" :key="pk.id" :title="pk.reason" class="px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">✓ {{ translatePackLabel(pk.id, pk.label) }}</span>
          </div>
          <div v-if="runDetail.verificationReport.verificationPlan.packs.some((p) => !p.active)" class="text-[11px] text-[var(--text-muted)]">
            {{ t('已按需跳过：', 'Skipped: ') }}{{ runDetail.verificationReport.verificationPlan.packs.filter((p) => !p.active).map((p) => translatePackLabel(p.id, p.label)).join(', ') }}
          </div>
        </div>
      </div>

      <!-- ① Security Module -->
      <section v-if="runDetail.verificationReport && showModule('security')" :aria-label="t('安全模块', 'Security Module')" class="surface-subtle rounded-2xl p-4 space-y-3 border-l-4" :class="modules.security.passed ? 'border-l-emerald-500' : 'border-l-rose-500'">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm font-bold">{{ t('安全模块 · 全栈四层与领域纵深防御', 'Security · Full-Stack Defense in Depth') }}</h4>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-700 dark:text-rose-300">{{ t('一票否决制 · 权重 40%', 'Veto Gate · 40% weight') }}</span>
          </div>
          <span class="text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums" :class="badge(modules.security.passed)">
            {{ modules.security.score }}/100 ({{ modules.security.grade }}) · {{ modules.security.passedCount }}/{{ modules.security.totalCount }} {{ t('通过', 'passed') }} · {{ modules.security.durationMs }}ms
          </span>
        </div>
        <div class="flex flex-wrap gap-1.5 text-[11px] tabular-nums">
          <span class="px-2 py-0.5 rounded-md font-medium" :class="badge(modules.security.reviewSecurityFindings === 0)">{{ t('审查安全项', 'Review Findings') }} {{ modules.security.reviewSecurityFindings }}</span>
          <span class="px-2 py-0.5 rounded-md font-medium" :class="badge(modules.security.blockerSecurityCount === 0)">{{ t('安全阻塞', 'Blockers') }} {{ modules.security.blockerSecurityCount }}</span>
          <span class="px-2 py-0.5 rounded-md bg-slate-500/10 text-[var(--text-muted)]">{{ t('加密密钥隔离', 'Isolated Secrets') }} {{ modules.security.secretKeysCount }}</span>
        </div>
        <div class="space-y-2"><QualityModuleCheckGroup v-for="g in modules.security.groups" :key="g.id" :group="g" :force-expand="expandAllPassed" /></div>
      </section>

      <!-- ② Real-Environment Performance Module -->
      <section v-if="runDetail.verificationReport && showModule('performance')" :aria-label="t('性能模块', 'Performance Module')" class="surface-subtle rounded-2xl p-4 space-y-3 border-l-4" :class="!modules.performance.passed ? 'border-l-rose-500' : modules.performance.score >= 85 ? 'border-l-blue-500' : 'border-l-amber-500'">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm font-bold">{{ t('真实环境性能模块 · 6 维实测（含冷启动 / 尾延迟 / 弱网 / 离线 / 内存 / 线上校准）', 'Real-Env Performance · 6-Factor Live Benchmark') }}</h4>
            <span class="font-mono text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300" :title="modules.performance.stressReason">{{ modules.performance.stressTier }} · {{ t('权重 35%', '35% weight') }}</span>
          </div>
          <span class="text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums" :class="badge(modules.performance.passed)">
            {{ modules.performance.score }}/100 ({{ modules.performance.grade }}) · {{ modules.performance.durationMs }}ms
          </span>
        </div>

        <QualityPerformanceCockpit :performance="modules.performance" :metrics="runDetail.verificationReport.performance" />

        <div v-if="runDetail.verificationReport.shadowReplay" class="rounded-xl px-3.5 py-2.5 bg-black/[0.02] dark:bg-white/[0.025] flex items-center justify-between gap-2 text-xs tabular-nums">
          <div><span class="font-semibold">{{ t('影子流量回放（生产 vs 预发）', 'Shadow Traffic Replay (Prod vs Staging)') }}</span><span class="text-[var(--text-muted)] ml-2">{{ runDetail.verificationReport.shadowReplay.endpoints.length }} {{ t('条真实契约比对', 'contracts compared') }}</span></div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" :class="badge(runDetail.verificationReport.shadowReplay.passed)">{{ runDetail.verificationReport.shadowReplay.passed ? 'PASS' : 'FAIL' }}</span>
        </div>

        <div class="space-y-2"><QualityModuleCheckGroup v-for="g in modules.performance.groups" :key="g.id" :group="g" :force-expand="expandAllPassed" /></div>
      </section>

      <!-- ③ Experience & Multi-Terminal Module -->
      <section v-if="runDetail.verificationReport && showModule('experience')" :aria-label="t('体验模块', 'Experience Module')" class="surface-subtle rounded-2xl p-4 space-y-3 border-l-4" :class="modules.experience.passed ? 'border-l-purple-500' : 'border-l-rose-500'">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm font-bold">{{ t('体验模块 · 多端适配、1:1 视觉还原与真实交互闭环', 'Experience · Multi-Terminal UX & 1:1 Fidelity') }}</h4>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-purple-500/10 text-purple-700 dark:text-purple-300">{{ modules.experience.terminalLabel }} · {{ t('权重 25%', '25% weight') }}</span>
          </div>
          <span class="text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums" :class="badge(modules.experience.passed)">
            {{ modules.experience.score }}/100 ({{ modules.experience.grade }}) · {{ modules.experience.passedCount }}/{{ modules.experience.totalCount }} {{ t('通过', 'passed') }}
          </span>
        </div>

        <div class="space-y-2"><QualityModuleCheckGroup v-for="g in modules.experience.groups" :key="g.id" :group="g" :force-expand="expandAllPassed" /></div>

        <div v-if="runDetail.verificationReport.visualQa || runDetail.verificationReport.visualDiff || runDetail.verificationReport.architectureDrift" class="grid grid-cols-1 lg:grid-cols-3 gap-2.5 text-xs tabular-nums">
          <div v-if="runDetail.verificationReport.visualQa" class="rounded-xl p-3 bg-black/[0.02] dark:bg-white/[0.025] space-y-1">
            <div class="flex items-center justify-between gap-2"><span class="font-semibold">{{ t('多模态 AI 视觉 QA', 'AI Visual QA') }}</span><span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" :class="badge(runDetail.verificationReport.visualQa.passed)">{{ runDetail.verificationReport.visualQa.score }}/100</span></div>
            <div class="text-[11px] text-[var(--text-muted)] line-clamp-2">{{ runDetail.verificationReport.visualQa.summary }}</div>
          </div>
          <div v-if="runDetail.verificationReport.visualDiff" class="rounded-xl p-3 bg-black/[0.02] dark:bg-white/[0.025] space-y-1">
            <div class="flex items-center justify-between gap-2"><span class="font-semibold">{{ t('像素级基线对比', 'Pixel Diff Baseline') }}</span><span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" :class="badge(runDetail.verificationReport.visualDiff.passed)">{{ runDetail.verificationReport.visualDiff.passed ? 'PASS' : 'FAIL' }}</span></div>
            <div class="text-[11px] text-[var(--text-muted)]">{{ t('最大像素变化', 'Max diff') }} {{ runDetail.verificationReport.visualDiff.maxDiffPercent }}%</div>
          </div>
          <div v-if="runDetail.verificationReport.architectureDrift" class="rounded-xl p-3 bg-black/[0.02] dark:bg-white/[0.025] space-y-1">
            <div class="flex items-center justify-between gap-2"><span class="font-semibold">{{ t('架构漂移体检', 'Architecture Drift') }}</span><span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" :class="badge(runDetail.verificationReport.architectureDrift.passed)">{{ runDetail.verificationReport.architectureDrift.passed ? t('零漂移', 'Clean') : t('拦截', 'Blocked') }}</span></div>
            <div class="text-[11px] text-[var(--text-muted)]">{{ runDetail.verificationReport.architectureDrift.currentTableCount }} {{ t('张表', 'tables') }} · {{ runDetail.verificationReport.architectureDrift.currentRouteCount }} {{ t('条 API', 'routes') }}</div>
          </div>
        </div>

        <div v-if="runDetail.verificationReport.scenarioResults?.length" class="space-y-2 pt-1">
          <div class="text-xs font-semibold">{{ t('业务验收剧本留痕', 'Acceptance Scenarios') }} ({{ modules.experience.scenarioPassed }}/{{ modules.experience.scenarioTotal }})</div>
          <div v-for="sc in runDetail.verificationReport.scenarioResults" :key="sc.id" class="rounded-xl p-3 bg-black/[0.02] dark:bg-white/[0.025] space-y-2 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2"><span class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold" :class="badge(sc.passed)">{{ sc.passed ? 'PASS' : 'FAIL' }}</span><span class="font-semibold">{{ sc.title }}</span><span class="font-mono text-[10px] text-[var(--text-muted)]">{{ sc.kind === 'browser' ? 'Chrome CDP' : 'API' }}</span></div>
              <span class="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">{{ sc.steps.length }} {{ t('步', 'steps') }} · {{ sc.durationMs }}ms</span>
            </div>
            <div v-if="sc.beforeScreenshot || sc.afterScreenshot" class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <template v-for="pair in ([[t('操作前 (Before)', 'Before'), sc.beforeScreenshot], [t('操作后 (After)', 'After'), sc.afterScreenshot]] as const)" :key="pair[0]">
                <button v-if="pair[1]" type="button" @click="openLightbox(api.getScreenshotUrl(runDetail.run.id, pair[1]), sc.title, pair[0])" class="rounded-xl p-2 bg-slate-500/5 space-y-1.5 text-left cursor-zoom-in hover:ring-1 hover:ring-[var(--accent)]/50 transition-shadow">
                  <div class="text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between"><span>{{ pair[0] }}</span><span>{{ t('点击放大 ⤢', 'Zoom ⤢') }}</span></div>
                  <img :src="api.getScreenshotUrl(runDetail.run.id, pair[1])" :alt="`${sc.title} ${pair[0]}`" loading="lazy" class="w-full max-h-48 object-contain rounded-lg ff-img-outline bg-white dark:bg-slate-900" />
                </button>
              </template>
            </div>
          </div>
        </div>

        <div v-if="runDetail.screenshots.length" class="space-y-2 pt-1">
          <div class="text-xs font-semibold">{{ t('多端真实验收截图', 'Multi-Terminal Screenshots') }} ({{ runDetail.screenshots.length }} · {{ t('点击放大检视', 'click to zoom') }})</div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button v-for="shot in runDetail.screenshots" :key="shot" type="button" @click="openLightbox(api.getScreenshotUrl(runDetail.run.id, shot), shot, shotTag(shot))" class="rounded-xl p-2.5 bg-black/[0.02] dark:bg-white/[0.025] space-y-1.5 text-left cursor-zoom-in hover:ring-1 hover:ring-[var(--accent)]/50 transition-shadow">
              <div class="text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between gap-2"><span class="truncate">{{ shot }}</span><span class="shrink-0">{{ shotTag(shot) }} ⤢</span></div>
              <img :src="api.getScreenshotUrl(runDetail.run.id, shot)" :alt="shot" loading="lazy" class="w-full max-h-56 object-contain rounded-lg ff-img-outline bg-white dark:bg-slate-900" />
            </button>
          </div>
        </div>
      </section>

      <!-- ④ Engineering Standards, AC Traceability & Adversarial Code Review -->
      <section v-if="showModule('engineering')" :aria-label="t('工程规范与 AC 追溯', 'Engineering Standards & AC Matrix')" class="surface-subtle rounded-2xl p-4 space-y-3 border-l-4 border-l-indigo-500">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-sm font-bold">{{ t('工程规范、AC 追溯矩阵与独立对抗审查', 'Engineering Standards, AC Traceability & Adversarial Review') }}</h4>
          <span v-if="runDetail.qualityScorecard" class="text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums" :class="badge(runDetail.qualityScorecard.passed)">
            {{ t('代码', 'Code') }} {{ runDetail.qualityScorecard.codeQualityScore }} · AC {{ runDetail.qualityScorecard.acCoveragePercent }}% · {{ t('产品就绪', 'Readiness') }} {{ runDetail.qualityScorecard.productReadinessScore }}
          </span>
        </div>

        <div v-if="runDetail.qualityScorecard" class="flex flex-wrap gap-1.5">
          <span v-for="ac in runDetail.qualityScorecard.specAcIds" :key="ac" class="font-mono text-xs px-2.5 py-1 rounded-lg font-medium" :class="badge(runDetail.qualityScorecard.coveredAcIds.includes(ac))">
            {{ runDetail.qualityScorecard.coveredAcIds.includes(ac) ? '✓' : '✕' }} {{ ac }}
          </span>
          <span v-if="!runDetail.qualityScorecard.specAcIds.length" class="text-xs text-[var(--text-muted)]">{{ t('未在 02-spec.md 中检测到 AC-N 编号', 'No AC-N identifiers detected in 02-spec.md') }}</span>
        </div>

        <div v-if="runDetail.verificationReport?.mutationTest" class="rounded-xl px-3.5 py-2.5 bg-black/[0.02] dark:bg-white/[0.025] flex items-center justify-between gap-2 text-xs tabular-nums">
          <div><span class="font-semibold">{{ t('增量变异测试（防 AI 写水测试）', 'Mutation Testing') }}</span><span class="text-[var(--text-muted)] ml-2">{{ t('击杀', 'Killed') }} {{ runDetail.verificationReport.mutationTest.killed }}/{{ runDetail.verificationReport.mutationTest.totalMutants }} · {{ t('得分', 'Score') }} {{ runDetail.verificationReport.mutationTest.scorePercent }}%</span></div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" :class="badge(runDetail.verificationReport.mutationTest.passed)">{{ runDetail.verificationReport.mutationTest.passed ? 'PASS' : 'FAIL' }}</span>
        </div>

        <div v-if="runDetail.codeReviewReport" class="rounded-xl p-3 bg-black/[0.02] dark:bg-white/[0.025] space-y-2 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2"><span class="font-semibold">{{ t('独立对抗式代码审查', 'Adversarial Code Review') }}</span><span class="font-mono text-[10px] text-[var(--text-muted)]">{{ runDetail.codeReviewReport.reviewer }}</span></div>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" :class="badge(runDetail.codeReviewReport.approved)">{{ runDetail.codeReviewReport.approved ? 'APPROVED' : 'BLOCKED' }}</span>
          </div>
          <div class="text-[var(--text-muted)]">{{ runDetail.codeReviewReport.summary }}</div>
          <ul v-if="runDetail.codeReviewReport.findings.length" class="space-y-1.5">
            <li v-for="(f, idx) in runDetail.codeReviewReport.findings" :key="idx" class="rounded-xl p-2" :class="f.severity === 'critical' ? 'bg-rose-500/15' : 'bg-amber-500/10'">
              <span class="font-mono font-semibold uppercase">[{{ f.severity }} · {{ f.category }}]</span><span class="font-mono text-[var(--text-muted)] ml-1">{{ f.file }}</span>
              <div class="font-medium mt-0.5">{{ f.title }}</div><div class="text-[var(--text-muted)]">{{ f.detail }}</div>
            </li>
          </ul>
        </div>
      </section>

      <!-- Click-to-Zoom Screenshot Lightbox -->
      <dialog ref="lightboxRef" class="ff-modal ff-modal-wide" @click="onLightboxBackdrop">
        <div v-if="lightboxItem" class="flex flex-col max-h-[88dvh]">
          <div class="px-5 py-3.5 ff-hairline-b flex items-center justify-between gap-3 shrink-0">
            <div class="min-w-0">
              <div class="text-sm font-semibold truncate">{{ lightboxItem.title }}</div>
              <div class="text-[11px] font-mono text-[var(--text-muted)]">{{ lightboxItem.tag }}</div>
            </div>
            <button type="button" @click="closeLightbox" class="ff-btn-ghost px-2.5 py-1 rounded-lg text-xs cursor-pointer">{{ t('关闭 (Esc)', 'Close (Esc)') }}</button>
          </div>
          <div class="p-4 overflow-auto scroller flex-1 flex items-center justify-center bg-[var(--bg-canvas)]">
            <img :src="lightboxItem.url" :alt="lightboxItem.title" class="max-w-full max-h-[72dvh] object-contain rounded-xl ff-img-outline bg-white dark:bg-slate-900" />
          </div>
        </div>
      </dialog>
    </template>
  </div>
</template>
