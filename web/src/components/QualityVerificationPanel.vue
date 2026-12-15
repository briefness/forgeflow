<script setup lang="ts">
import type { RunDetail } from '../../../src/core/types.js';
import { api } from '../lib/api.js';

defineProps<{
  runDetail: RunDetail | null;
}>();
</script>

<template>
  <div class="space-y-4">
    <div
      v-if="!runDetail?.qualityScorecard"
      class="surface-subtle rounded-2xl p-6 text-center text-sm text-[var(--text-muted)]"
    >
      质量评分卡将在 S5 预发验收阶段自动生成，评估代码规范、Spec-to-Test AC 覆盖率与产品就绪度。
    </div>
    <template v-else>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
        <div class="surface-subtle rounded-2xl p-4">
          <div class="text-xs text-[var(--text-muted)]">综合质量评分</div>
          <div class="text-2xl font-bold mt-1 flex items-center gap-2">
            <span>{{ runDetail.qualityScorecard.overallScore }}/100</span>
            <span
              class="text-[11px] px-2 py-0.5 rounded-full font-semibold"
              :class="
                runDetail.qualityScorecard.passed
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
              "
            >
              {{ runDetail.qualityScorecard.passed ? 'PASSED' : 'FAILED' }}
            </span>
          </div>
        </div>
        <div class="surface-subtle rounded-2xl p-4">
          <div class="text-xs text-[var(--text-muted)]">代码质量</div>
          <div class="text-2xl font-bold mt-1">{{ runDetail.qualityScorecard.codeQualityScore }}/100</div>
        </div>
        <div class="surface-subtle rounded-2xl p-4">
          <div class="text-xs text-[var(--text-muted)]">AC 验收覆盖率</div>
          <div class="text-2xl font-bold mt-1">{{ runDetail.qualityScorecard.acCoveragePercent }}%</div>
        </div>
        <div class="surface-subtle rounded-2xl p-4">
          <div class="text-xs text-[var(--text-muted)]">产品就绪度</div>
          <div class="text-2xl font-bold mt-1">{{ runDetail.qualityScorecard.productReadinessScore }}/100</div>
        </div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-2.5">
        <div class="text-xs font-semibold">Spec-to-Test 验收标准追溯矩阵</div>
        <div class="flex flex-wrap gap-2">
          <span
            v-for="ac in runDetail.qualityScorecard.specAcIds"
            :key="ac"
            class="font-mono text-xs px-2.5 py-1 rounded-lg font-medium"
            :class="
              runDetail.qualityScorecard.coveredAcIds.includes(ac)
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
            "
          >
            {{ runDetail.qualityScorecard.coveredAcIds.includes(ac) ? '✓' : '✕' }} {{ ac }}
          </span>
          <span v-if="runDetail.qualityScorecard.specAcIds.length === 0" class="text-xs text-[var(--text-muted)]">
            未在 02-spec.md 中检测到 AC-N 编号
          </span>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div class="surface-subtle rounded-2xl p-4 space-y-2">
          <div class="text-xs font-semibold text-rose-600 dark:text-rose-300">
            阻塞项 Blockers ({{ runDetail.qualityScorecard.blockers.length }})
          </div>
          <ul v-if="runDetail.qualityScorecard.blockers.length" class="space-y-1.5 text-xs">
            <li
              v-for="(b, idx) in runDetail.qualityScorecard.blockers"
              :key="idx"
              class="rounded-xl p-2.5 bg-rose-500/10"
            >
              <span class="font-mono font-semibold">[{{ b.rule }}]</span>
              <span class="font-mono text-[var(--text-muted)] ml-1">{{ b.file }}</span>
              <div class="mt-0.5">{{ b.detail }}</div>
            </li>
          </ul>
          <div v-else class="text-xs text-emerald-700 dark:text-emerald-300">零阻塞问题</div>
        </div>

        <div class="surface-subtle rounded-2xl p-4 space-y-2">
          <div class="text-xs font-semibold text-amber-700 dark:text-amber-300">
            优化建议 Warnings ({{ runDetail.qualityScorecard.warnings.length }})
          </div>
          <ul v-if="runDetail.qualityScorecard.warnings.length" class="space-y-1.5 text-xs">
            <li
              v-for="(w, idx) in runDetail.qualityScorecard.warnings"
              :key="idx"
              class="rounded-xl p-2.5 bg-amber-500/10"
            >
              <span class="font-mono font-semibold">[{{ w.rule }}]</span>
              <span class="font-mono text-[var(--text-muted)] ml-1">{{ w.file }}</span>
              <div class="mt-0.5">{{ w.detail }}</div>
            </li>
          </ul>
          <div v-else class="text-xs text-[var(--text-muted)]">无额外警告</div>
        </div>
      </div>

      <!-- Independent Adversarial Code Review Report -->
      <div
        v-if="runDetail.codeReviewReport"
        class="surface-subtle rounded-2xl p-4 space-y-2 text-xs"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="font-semibold">独立对抗式代码审查</span>
            <span class="font-mono text-[10px] text-[var(--text-muted)]">
              {{ runDetail.codeReviewReport.reviewer }}
            </span>
          </div>
          <span
            class="px-2 py-0.5 rounded-full text-[11px] font-semibold"
            :class="
              runDetail.codeReviewReport.approved
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
            "
          >
            {{ runDetail.codeReviewReport.approved ? 'APPROVED' : 'BLOCKED' }}
          </span>
        </div>
        <div class="text-[var(--text-muted)]">{{ runDetail.codeReviewReport.summary }}</div>
        <ul v-if="runDetail.codeReviewReport.findings.length > 0" class="space-y-1.5 pt-1">
          <li
            v-for="(f, idx) in runDetail.codeReviewReport.findings"
            :key="idx"
            class="rounded-xl p-2.5"
            :class="f.severity === 'critical' ? 'bg-rose-500/15' : 'bg-amber-500/10'"
          >
            <span class="font-mono font-semibold uppercase">[{{ f.severity }} · {{ f.category }}]</span>
            <span class="font-mono text-[var(--text-muted)] ml-1">{{ f.file }}</span>
            <div class="font-medium mt-0.5">{{ f.title }}</div>
            <div class="text-[var(--text-muted)]">{{ f.detail }}</div>
          </li>
        </ul>
      </div>

      <!-- 4-Dimensional Runtime Verification Suite -->
      <div v-if="runDetail.verificationReport" class="pt-4 ff-hairline-t space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-bold">
            S5 四维运行时实战验证（UI 交互契约 · 动态安全 DAST · 弱网断连韧性 · 并发性能基线）
          </h3>
          <span
            class="text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums"
            :class="
              runDetail.verificationReport.passed
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
            "
          >
            {{ runDetail.verificationReport.overallScore }}/100 · {{ runDetail.verificationReport.passed ? '全部通过' : '存在未通过项' }}
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
          <div class="surface-subtle rounded-2xl p-3.5">
            <div class="text-xs text-[var(--text-muted)]">UI 与契约冒烟</div>
            <div class="text-lg font-bold mt-1">{{ runDetail.verificationReport.dimensions.uiContract.score }}/100</div>
          </div>
          <div class="surface-subtle rounded-2xl p-3.5">
            <div class="text-xs text-[var(--text-muted)]">动态安全渗透 (DAST)</div>
            <div class="text-lg font-bold mt-1">{{ runDetail.verificationReport.dimensions.securityDast.score }}/100</div>
          </div>
          <div class="surface-subtle rounded-2xl p-3.5">
            <div class="text-xs text-[var(--text-muted)]">弱网与断连韧性</div>
            <div class="text-lg font-bold mt-1">{{ runDetail.verificationReport.dimensions.networkResilience.score }}/100</div>
          </div>
          <div class="surface-subtle rounded-2xl p-3.5">
            <div class="text-xs text-[var(--text-muted)]">并发压测 P95 / 吞吐</div>
            <div class="text-lg font-bold mt-1">
              <template v-if="runDetail.verificationReport.performance">
                {{ runDetail.verificationReport.performance.p95Ms }}ms · {{ runDetail.verificationReport.performance.rps }} rps
              </template>
              <template v-else>—</template>
            </div>
          </div>
        </div>

        <!-- Advanced Reliability Gates Strip (Mutation Testing + Argos Pixel Diff + Shadow Replay) -->
        <div
          v-if="runDetail.verificationReport.mutationTest || runDetail.verificationReport.visualDiff || runDetail.verificationReport.shadowReplay"
          class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs tabular-nums"
        >
          <div v-if="runDetail.verificationReport.mutationTest" class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <div class="text-[11px] text-[var(--text-muted)]">增量变异测试（防 AI 写水测试）</div>
              <div class="font-semibold mt-0.5">
                得分 {{ runDetail.verificationReport.mutationTest.scorePercent }}%
                （击杀 {{ runDetail.verificationReport.mutationTest.killed }}/{{ runDetail.verificationReport.mutationTest.totalMutants }}）
              </div>
            </div>
            <span
              class="px-2 py-0.5 rounded-full text-[10px] font-semibold"
              :class="runDetail.verificationReport.mutationTest.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
            >
              {{ runDetail.verificationReport.mutationTest.passed ? 'PASS' : 'FAIL' }}
            </span>
          </div>
          <div v-if="runDetail.verificationReport.visualDiff" class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <div class="text-[11px] text-[var(--text-muted)]">Argos 像素级基线对比</div>
              <div class="font-semibold mt-0.5">
                最大像素变化 {{ runDetail.verificationReport.visualDiff.maxDiffPercent }}%
              </div>
            </div>
            <span
              class="px-2 py-0.5 rounded-full text-[10px] font-semibold"
              :class="runDetail.verificationReport.visualDiff.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
            >
              {{ runDetail.verificationReport.visualDiff.passed ? 'PASS' : 'FAIL' }}
            </span>
          </div>
          <div v-if="runDetail.verificationReport.shadowReplay" class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <div class="text-[11px] text-[var(--text-muted)]">影子流量回放（生产 vs 预发）</div>
              <div class="font-semibold mt-0.5">
                {{ runDetail.verificationReport.shadowReplay.endpoints.length }} 条契约比对
              </div>
            </div>
            <span
              class="px-2 py-0.5 rounded-full text-[10px] font-semibold"
              :class="runDetail.verificationReport.shadowReplay.passed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
            >
              {{ runDetail.verificationReport.shadowReplay.passed ? 'PASS' : 'FAIL' }}
            </span>
          </div>
        </div>

        <ul class="space-y-1.5 text-xs">
          <li
            v-for="chk in runDetail.verificationReport.checks"
            :key="chk.id"
            class="surface-subtle rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
          >
            <div class="min-w-0 space-y-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold"
                  :class="
                    chk.passed
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  "
                >
                  {{ chk.passed ? 'PASS' : 'FAIL' }}
                </span>
                <span class="font-semibold">{{ chk.title }}</span>
                <span class="font-mono text-[10px] text-[var(--text-muted)]">{{ chk.id }}</span>
              </div>
              <div class="text-[var(--text-muted)]">{{ chk.detail }}</div>
            </div>
            <span class="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
              {{ chk.durationMs }}ms
            </span>
          </li>
        </ul>

        <!-- Requirement-Driven Business Acceptance Scenarios Trace -->
        <div
          v-if="runDetail.verificationReport.scenarioResults && runDetail.verificationReport.scenarioResults.length > 0"
          class="pt-2 space-y-2.5"
        >
          <div class="text-xs font-semibold">
            业务验收剧本与交互/跳转逐步留痕 ({{ runDetail.verificationReport.scenarioResults.length }})
          </div>
          <div class="space-y-2.5">
            <div
              v-for="sc in runDetail.verificationReport.scenarioResults"
              :key="sc.id"
              class="surface-subtle rounded-2xl p-3.5 space-y-2 text-xs"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span
                    class="font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold"
                    :class="
                      sc.passed
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    "
                  >
                    {{ sc.passed ? 'PASS' : 'FAIL' }}
                  </span>
                  <span class="font-semibold">{{ sc.title }}</span>
                  <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300">
                    {{ sc.kind === 'browser' ? 'Chrome CDP 真实点击/跳转' : '业务接口规则' }}
                  </span>
                  <span
                    v-if="sc.viewportLabel"
                    class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-500/10 text-[var(--text-muted)]"
                  >
                    {{ sc.viewportLabel }}
                  </span>
                </div>
                <span class="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {{ sc.steps.length }} 步 · {{ sc.durationMs }}ms
                </span>
              </div>

              <ol class="space-y-1 pl-1">
                <li
                  v-for="st in sc.steps"
                  :key="st.index"
                  class="flex flex-wrap items-start justify-between gap-2 rounded-lg px-2.5 py-1.5"
                  :class="st.passed ? 'bg-slate-500/5' : 'bg-rose-500/15'"
                >
                  <div class="min-w-0">
                    <span class="font-mono text-[10px] text-[var(--text-muted)] mr-1.5">
                      #{{ st.index }} {{ st.action }}
                    </span>
                    <span>{{ st.summary }}</span>
                    <div v-if="st.error" class="text-rose-700 dark:text-rose-300 mt-0.5 font-mono text-[11px]">
                      ✕ {{ st.error }}
                    </div>
                  </div>
                  <span class="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
                    {{ st.durationMs }}ms
                  </span>
                </li>
              </ol>

              <!-- Playwright Trace-Style Before/After Visual Proof -->
              <div
                v-if="sc.beforeScreenshot || sc.afterScreenshot"
                class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1"
              >
                <figure v-if="sc.beforeScreenshot" class="rounded-xl p-2 bg-slate-500/5 space-y-1.5 m-0">
                  <figcaption class="text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between">
                    <span>操作前 (Before)</span>
                    <span>{{ sc.beforeScreenshot }}</span>
                  </figcaption>
                  <img
                    :src="api.getScreenshotUrl(runDetail.run.id, sc.beforeScreenshot)"
                    :alt="`${sc.title} 操作前`"
                    loading="lazy"
                    class="w-full max-h-52 object-contain rounded-lg ff-img-outline bg-white dark:bg-slate-900"
                  />
                </figure>
                <figure v-if="sc.afterScreenshot" class="rounded-xl p-2 bg-slate-500/5 space-y-1.5 m-0">
                  <figcaption class="text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between">
                    <span>操作后 (After)</span>
                    <span>{{ sc.afterScreenshot }}</span>
                  </figcaption>
                  <img
                    :src="api.getScreenshotUrl(runDetail.run.id, sc.afterScreenshot)"
                    :alt="`${sc.title} 操作后`"
                    loading="lazy"
                    class="w-full max-h-52 object-contain rounded-lg ff-img-outline bg-white dark:bg-slate-900"
                  />
                </figure>
              </div>

              <div
                v-if="sc.forensics"
                class="rounded-xl p-2.5 bg-rose-500/10 text-[11px] text-rose-800 dark:text-rose-200 space-y-1 font-mono"
              >
                <div>
                  失败现场：Step #{{ sc.forensics.failedStepIndex }} · URL={{ sc.forensics.currentUrl || '—' }}
                </div>
                <div>
                  Console 报错：{{ sc.forensics.consoleErrors.length }} · 未捕获异常：{{ sc.forensics.pageExceptions.length }} · 异常 API：{{ sc.forensics.failedNetworkRequests.length }}
                </div>
                <div
                  v-for="(nr, nIdx) in sc.forensics.failedNetworkRequests"
                  :key="nIdx"
                  class="rounded-lg bg-rose-500/10 p-1.5 text-[10px] break-all"
                >
                  {{ nr.method }} {{ nr.url }} → HTTP {{ nr.status }}
                  <span v-if="nr.responseBody"> · 响应：{{ nr.responseBody }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Cross-Iteration Architecture Drift & Database/Table Standards Card -->
        <div
          v-if="runDetail.verificationReport.architectureDrift"
          class="surface-subtle rounded-2xl p-3.5 space-y-2 text-xs"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold">跨迭代架构漂移与数据库/API 契约体检</span>
              <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">
                {{ runDetail.verificationReport.architectureDrift.currentTableCount }} 张表 ·
                {{ runDetail.verificationReport.architectureDrift.currentRouteCount }} 条 API
              </span>
            </div>
            <span
              class="px-2 py-0.5 rounded-full text-[11px] font-semibold"
              :class="
                runDetail.verificationReport.architectureDrift.passed
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
              "
            >
              {{ runDetail.verificationReport.architectureDrift.passed ? '零破坏性变更' : '拦截高危漂移' }}
            </span>
          </div>
          <div class="text-[var(--text-muted)]">{{ runDetail.verificationReport.architectureDrift.summary }}</div>
          <ul
            v-if="runDetail.verificationReport.architectureDrift.findings.length > 0"
            class="space-y-1.5 pt-1"
          >
            <li
              v-for="(df, dIdx) in runDetail.verificationReport.architectureDrift.findings"
              :key="dIdx"
              class="rounded-xl p-2"
              :class="
                df.severity === 'critical'
                  ? 'bg-rose-500/15'
                  : df.severity === 'warning'
                    ? 'bg-amber-500/10'
                    : 'bg-emerald-500/10'
              "
            >
              <span class="font-mono font-semibold uppercase">[{{ df.severity }} · {{ df.rule }}]</span>
              <span class="font-mono text-[var(--text-muted)] ml-1">{{ df.target }}</span>
              <div class="mt-0.5">{{ df.detail }}</div>
            </li>
          </ul>
        </div>

        <!-- Multimodal VLM Visual QA Card -->
        <div
          v-if="runDetail.verificationReport.visualQa"
          class="surface-subtle rounded-2xl p-3.5 space-y-2 text-xs"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold">多模态 AI 视觉 QA（看截图审白屏/排版/遮挡）</span>
              <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-700 dark:text-purple-300">
                {{ runDetail.verificationReport.visualQa.mode === 'vlm' ? runDetail.verificationReport.visualQa.provider : 'PNG 完整性兜底' }}
              </span>
            </div>
            <span
              class="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
              :class="
                runDetail.verificationReport.visualQa.passed
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
              "
            >
              {{ runDetail.verificationReport.visualQa.score }}/100 · {{ runDetail.verificationReport.visualQa.passed ? '通过' : '发现视觉缺陷' }}
            </span>
          </div>
          <div class="text-[var(--text-muted)]">{{ runDetail.verificationReport.visualQa.summary }}</div>
          <ul v-if="runDetail.verificationReport.visualQa.findings.length > 0" class="space-y-1.5 pt-1">
            <li
              v-for="(vf, vIdx) in runDetail.verificationReport.visualQa.findings"
              :key="vIdx"
              class="rounded-xl p-2"
              :class="vf.severity === 'critical' ? 'bg-rose-500/15' : 'bg-amber-500/10'"
            >
              <span class="font-mono font-semibold uppercase">[{{ vf.severity }} · {{ vf.category }}]</span>
              <span class="font-mono text-[var(--text-muted)] ml-1">{{ vf.screenshot }}</span>
              <div class="font-medium mt-0.5">{{ vf.title }}</div>
              <div class="text-[var(--text-muted)]">{{ vf.detail }}</div>
            </li>
          </ul>
        </div>

        <!-- Real Browser / Device Verification Screenshots Gallery -->
        <div v-if="runDetail.screenshots.length > 0" class="pt-2 space-y-2.5">
          <div class="text-xs font-semibold">多端真实验收与业务节点截图留痕 ({{ runDetail.screenshots.length }})</div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <figure
              v-for="shot in runDetail.screenshots"
              :key="shot"
              class="surface-subtle rounded-2xl p-3 space-y-2 m-0"
            >
              <figcaption class="text-xs font-mono text-[var(--text-muted)] flex items-center justify-between">
                <span>{{ shot }}</span>
                <span>
                  {{
                    shot.startsWith('failure-')
                      ? '失败现场取证'
                      : shot.startsWith('scenario-')
                        ? '业务节点截图'
                        : shot.includes('desktop')
                          ? 'Desktop 1280×800'
                          : shot.includes('mobile')
                            ? 'Mobile 390×844'
                            : 'Device'
                  }}
                </span>
              </figcaption>
              <img
                :src="api.getScreenshotUrl(runDetail.run.id, shot)"
                :alt="shot"
                loading="lazy"
                class="w-full max-h-64 object-contain rounded-lg ff-img-outline bg-white dark:bg-slate-900"
              />
            </figure>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
