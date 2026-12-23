<script setup lang="ts">
import { ref } from 'vue';
import type { IncidentSeverity, ProjectRecord, RunDetail } from '../../../src/core/types.js';
import { t } from '../i18n/index.js';
import { translateWatchdogState } from '../i18n/meta-translations.js';

defineProps<{
  selectedProject: ProjectRecord | null;
  runDetail: RunDetail | null;
  canWrite: boolean;
  actionBusy: boolean;
}>();

const emit = defineEmits<{
  openSettings: [];
  openReleaseCenter: [];
  probeProduction: [];
  instantRollback: [payload: { targetTag?: string; reason?: string; incidentId?: string }];
  addFlag: [payload: { key: string; description: string }];
  toggleFlag: [payload: { key: string; enabled: boolean; description: string }];
  deleteFlag: [key: string];
  addLesson: [payload: { title: string; rule: string }];
  deleteLesson: [lessonId: string];
  reportIncident: [payload: { title: string; errorDetail: string; severity: IncidentSeverity; autoRollback: boolean }];
  startHotfix: [incidentId: string];
  resolveIncident: [incidentId: string];
}>();

const selectedRollbackTag = ref('');
const rollbackReason = ref('');
const newFlagKey = ref('');
const newFlagDesc = ref('');
const newLessonTitle = ref('');
const newLessonRule = ref('');
const incidentTitle = ref('');
const incidentSeverity = ref<IncidentSeverity>('critical');
const incidentDetail = ref('');
const incidentAutoRollback = ref(true);

const incidentStatusLabel = (status: string) =>
  status === 'open' ? t('待处理', 'Open')
    : status === 'rolled_back' ? t('已回滚止损', 'Rolled Back')
      : status === 'hotfix_running' ? t('AI 热修中', 'Hotfix Running')
        : status === 'resolved' ? t('已闭环解决', 'Resolved') : status;

function triggerRollback(targetTag?: string, incidentId?: string) {
  emit('instantRollback', { targetTag: targetTag || selectedRollbackTag.value || undefined, reason: rollbackReason.value.trim() || undefined, incidentId });
  rollbackReason.value = '';
}
function submitFlag() {
  if (!newFlagKey.value.trim()) return;
  emit('addFlag', { key: newFlagKey.value.trim(), description: newFlagDesc.value.trim() });
  newFlagKey.value = newFlagDesc.value = '';
}
function submitLesson() {
  if (!newLessonTitle.value.trim() || !newLessonRule.value.trim()) return;
  emit('addLesson', { title: newLessonTitle.value.trim(), rule: newLessonRule.value.trim() });
  newLessonTitle.value = newLessonRule.value = '';
}
function submitIncident() {
  const title = incidentTitle.value.trim();
  if (!title) return;
  emit('reportIncident', { title, errorDetail: incidentDetail.value.trim() || title, severity: incidentSeverity.value, autoRollback: incidentAutoRollback.value });
  incidentTitle.value = incidentDetail.value = '';
}
</script>

<template>
  <div class="space-y-4">
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">{{ t('上线后健康哨兵（Watchdog）', 'Production Watchdog') }}</h3>
            <p class="text-xs text-[var(--text-muted)]">{{ t('持续探测生产地址；连续 3 次异常自动建事故单并按策略先回滚止损', 'Continuously probes production; after 3 consecutive failures, opens an incident and auto-rolls back.') }}</p>
          </div>
          <button v-if="canWrite && selectedProject?.productionUrl" type="button" :disabled="actionBusy" class="h-9 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50 shrink-0" @click="emit('probeProduction')">{{ t('立即探测', 'Probe Now') }}</button>
        </div>
        <div v-if="selectedProject?.productionUrl" class="rounded-xl p-3 surface-card text-xs space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono truncate">{{ selectedProject.productionUrl }}</span>
            <span class="px-2 py-0.5 rounded-full font-semibold shrink-0" :class="runDetail?.watchdogStatus?.state === 'healthy' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : runDetail?.watchdogStatus?.state === 'failing' ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'">{{ translateWatchdogState(runDetail?.watchdogStatus?.state) }}</span>
          </div>
          <div class="text-[11px] text-[var(--text-muted)] tabular-nums">
            {{ t('连续失败', 'Consecutive fails') }} {{ runDetail?.watchdogStatus?.consecutiveFailures ?? 0 }}/{{ runDetail?.watchdogStatus?.failureThreshold ?? 3 }} · {{ t('延迟', 'Latency') }} {{ runDetail?.watchdogStatus?.lastLatencyMs ?? '—' }} ms · {{ t('策略：', 'Policy: ') }}{{ selectedProject.autoRollbackOnIncident ? t('自动回滚', 'Auto-rollback') : t('仅告警', 'Alert only') }}{{ selectedProject.autoHotfixOnIncident ? t(' + 自动 AI 热修', ' + Auto AI Hotfix') : '' }}
          </div>
          <div v-if="runDetail?.watchdogStatus?.lastError" class="text-[11px] text-rose-600 dark:text-rose-300">{{ t('最近异常：', 'Last error: ') }}{{ runDetail.watchdogStatus.lastError }}</div>
        </div>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)] flex items-center justify-between gap-2">
          <span>{{ t('尚未配置生产健康地址 (productionUrl)。', 'No production health URL configured.') }}</span>
          <div v-if="canWrite" class="flex items-center gap-3 shrink-0">
            <button type="button" class="text-blue-600 dark:text-blue-400 font-medium underline" @click="emit('openReleaseCenter')">{{ t('发布与上架中心', 'Release Center') }}</button>
            <button type="button" class="text-[var(--text-muted)] hover:text-[var(--text-primary)] underline" @click="emit('openSettings')">{{ t('项目设置', 'Settings') }}</button>
          </div>
        </div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <h3 class="text-sm font-semibold">{{ t('秒级一键回滚历史稳定版', 'Instant Git Tag Rollback') }}</h3>
          <p class="text-xs text-[var(--text-muted)]">{{ t('基于不可变 Git Release Tag 瞬间止血，自动提交回滚快照并推送 Webhook 通知', 'Restore an immutable release tag in seconds, snapshot the rollback, and notify webhooks.') }}</p>
        </div>
        <div v-if="runDetail?.releaseTags.length" class="space-y-2.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select v-model="selectedRollbackTag" :aria-label="t('选择目标回滚版本', 'Rollback target tag')" class="ff-input text-xs font-mono">
              <option value="">{{ t('自动选择上一个稳定版', 'Previous stable tag') }} ({{ runDetail.releaseTags[1] ?? runDetail.releaseTags[0] }})</option>
              <option v-for="tag in runDetail.releaseTags" :key="tag" :value="tag">{{ tag }}</option>
            </select>
            <input v-model="rollbackReason" type="text" :placeholder="t('回滚原因（如：v2 支付回调 500 激增）', 'Reason (e.g. spike in 500s on checkout)')" class="ff-input text-xs" />
          </div>
          <button v-if="canWrite" type="button" :disabled="actionBusy" class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 ff-press" @click="triggerRollback()">{{ t('立即回滚止损', 'Rollback Now') }}</button>
        </div>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">{{ t('项目首次完成 S6 生产发布后，此处将列出所有可回滚的 Release Tag。', 'Rollback tags will appear after the first S6 production release.') }}</div>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <h3 class="text-sm font-semibold">{{ t('特性开关（Feature Flags 秒级开关止血）', 'Feature Flags (Kill Switches)') }}</h3>
          <p class="text-xs text-[var(--text-muted)]">{{ t('发布与功能解耦，自动以', 'Decouple deploys from releases via') }} <code class="font-mono text-[11px]">FF_FLAG_*</code> {{ t('与', '&') }} <code class="font-mono text-[11px]">FORGEFLOW_FLAGS_JSON</code></p>
        </div>
        <form v-if="canWrite" class="flex flex-wrap gap-2" @submit.prevent="submitFlag">
          <input v-model="newFlagKey" required :placeholder="t('开关 Key（如 new_checkout）', 'Flag key (e.g. new_checkout)')" class="ff-input text-xs font-mono flex-1 min-w-[140px]" />
          <input v-model="newFlagDesc" :placeholder="t('用途说明（可选）', 'Description (optional)')" class="ff-input text-xs flex-1 min-w-[140px]" />
          <button type="submit" :disabled="actionBusy" class="h-9 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50">{{ t('+ 添加开关', '+ Add Flag') }}</button>
        </form>
        <ul v-if="runDetail?.featureFlags.length" class="space-y-1.5 text-xs">
          <li v-for="fl in runDetail.featureFlags" :key="fl.key" class="surface-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="font-mono font-semibold truncate">{{ fl.key }}</div>
              <div v-if="fl.description" class="text-[11px] text-[var(--text-muted)] truncate">{{ fl.description }}</div>
            </div>
            <div v-if="canWrite" class="flex items-center gap-1.5 shrink-0">
              <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold" :class="fl.enabled ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'" @click="emit('toggleFlag', { key: fl.key, enabled: !fl.enabled, description: fl.description })">{{ fl.enabled ? t('ON · 点击关停', 'ON · Disable') : t('OFF · 已熔断', 'OFF · Disabled') }}</button>
              <button type="button" class="h-7 px-2 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-rose-500" @click="emit('deleteFlag', fl.key)">✕</button>
            </div>
          </li>
        </ul>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">{{ t('尚未创建特性开关。上线高风险功能前可配置开关实现无需重新发版的秒级关停。', 'No feature flags yet. Add flags before risky launches for instant shutoff.') }}</div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <h3 class="text-sm font-semibold">{{ t('跨迭代踩坑免疫记忆库（Lessons Learned）', 'Lessons Learned Memory') }}</h3>
          <p class="text-xs text-[var(--text-muted)]">{{ t('每次线上事故与人工卡点退回自动沉淀至', 'Incidents and gate revisions auto-persist to') }} <code class="font-mono text-[11px]">.pipeline/lessons-learned.md</code> {{ t('，自动注入后续所有迭代，避免 AI 再踩同一坑', ' and inject into future AI prompts.') }}</p>
        </div>
        <form v-if="canWrite" class="space-y-2" @submit.prevent="submitLesson">
          <div class="flex flex-wrap gap-2">
            <input v-model="newLessonTitle" required :placeholder="t('铁律标题（如：禁止裸写金额浮点运算）', 'Rule title (e.g. No floating-point currency math)')" class="ff-input text-xs flex-1 min-w-[160px]" />
            <button type="submit" :disabled="actionBusy" class="h-9 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50">{{ t('+ 沉淀铁律', '+ Add Rule') }}</button>
          </div>
          <input v-model="newLessonRule" required :placeholder="t('具体约束（如：所有金额必须以整数分存储，前端展示时再格式化）', 'Constraint (e.g. Store money in integer cents, format only for display)')" class="ff-input text-xs" />
        </form>
        <ul v-if="runDetail?.lessons.length" class="space-y-1.5 text-xs max-h-48 overflow-y-auto scroller pr-0.5">
          <li v-for="ls in runDetail.lessons" :key="ls.id" class="surface-card rounded-xl px-3 py-2 flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5"><span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300 uppercase">{{ ls.category }}</span><span class="font-semibold truncate">{{ ls.title }}</span></div>
              <div class="text-[11px] text-[var(--text-muted)] mt-0.5">{{ ls.rule }}</div>
            </div>
            <button v-if="canWrite" type="button" class="h-6 px-1.5 rounded text-[11px] text-[var(--text-muted)] hover:text-rose-500 shrink-0" @click="emit('deleteLesson', ls.id)">✕</button>
          </li>
        </ul>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">{{ t('暂无历史踩坑记忆；触发线上事故或退回人工卡点时会自动沉淀。', 'No lessons recorded yet. Incidents and rejected gates capture them automatically.') }}</div>
      </div>
    </div>

    <div v-if="canWrite" class="surface-subtle rounded-2xl p-4 space-y-3">
      <div>
        <h3 class="text-sm font-semibold">{{ t('线上事故接警、ChatOps 群聊指令与 AI 热修入口', 'Incident Intake, ChatOps & AI Hotfix') }}</h3>
        <p class="text-xs text-[var(--text-muted)]">
          {{ t('Sentry / Alertmanager 告警指向', 'Sentry / Alertmanager webhook:') }} <code class="font-mono text-[11px]">POST /api/projects/{{ selectedProject?.id }}/incidents</code> · {{ t('飞书 / Slack 群聊机器人指令指向', 'Feishu / Slack bot:') }} <code class="font-mono text-[11px]">POST /api/chatops/webhook</code> (<code>/build</code>, <code>/approve</code>, <code>/status</code>, <code>/rollback</code>)
        </p>
      </div>
      <form class="space-y-2.5" @submit.prevent="submitIncident">
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <input v-model="incidentTitle" required :placeholder="t('事故标题（如：生产环境提交空表单偶发 500）', 'Incident title (e.g. Empty form submits return 500)')" class="ff-input text-xs sm:col-span-8" />
          <select v-model="incidentSeverity" :aria-label="t('事故严重级别', 'Incident severity')" class="ff-input text-xs sm:col-span-4">
            <option value="critical">Critical ({{ t('P0 阻断', 'P0 Blocker') }})</option><option value="high">High ({{ t('P1 严重', 'P1 Major') }})</option><option value="medium">Medium ({{ t('P2 一般', 'P2 Minor') }})</option>
          </select>
        </div>
        <textarea v-model="incidentDetail" rows="2" :placeholder="t('粘贴线上报错堆栈、请求参数或监控告警详情（发起热修时将自动注入并生成锁定回归用例）', 'Paste stack trace, request payload, or alert details (injected into AI hotfix & regression test lock)')" class="ff-input text-xs font-mono"></textarea>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="flex items-center gap-2 text-xs cursor-pointer"><input v-model="incidentAutoRollback" type="checkbox" class="h-4 w-4" /><span>{{ t('建单同时先自动回滚至上一稳定版本（推荐）', 'Auto-rollback to last stable tag immediately (recommended)') }}</span></label>
          <button type="submit" :disabled="actionBusy" class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 disabled:opacity-50">{{ t('上报线上事故', 'Report Incident') }}</button>
        </div>
      </form>
    </div>

    <div class="space-y-2.5">
      <div class="text-xs font-semibold text-[var(--text-muted)] px-1">{{ t('生产事故与热修闭环记录', 'Incidents & Hotfix History') }} ({{ runDetail?.incidents.length ?? 0 }})</div>
      <div v-if="!runDetail?.incidents.length" class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]">{{ t('当前项目零线上事故记录，系统运行健康。', 'No production incidents logged. System is healthy.') }}</div>
      <article v-for="inc in runDetail?.incidents ?? []" :key="inc.id" class="surface-subtle rounded-2xl p-4 space-y-2.5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono px-2 py-0.5 rounded font-semibold uppercase" :class="inc.severity === 'critical' ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300' : inc.severity === 'high' ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200' : 'bg-slate-500/15'">{{ inc.severity }}</span>
            <span class="font-semibold text-sm">{{ inc.title }}</span>
            <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-500/15">{{ inc.source }}</span>
            <span v-if="inc.releaseTag" class="font-mono text-[10px] text-[var(--text-muted)]">{{ t('触发版本', 'Tag') }} {{ inc.releaseTag }}</span>
            <span v-if="inc.rollbackTag" class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">{{ t('已回滚 →', 'Rolled back →') }} {{ inc.rollbackTag }}</span>
          </div>
          <span class="px-2.5 py-0.5 rounded-full font-semibold" :class="inc.status === 'resolved' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : inc.status === 'hotfix_running' ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'">{{ incidentStatusLabel(inc.status) }}</span>
        </div>
        <pre class="rounded-xl p-3 surface-card text-[11px] whitespace-pre-wrap break-words max-h-36 overflow-auto scroller m-0">{{ inc.errorDetail }}</pre>
        <div v-if="canWrite && inc.status !== 'resolved'" class="flex flex-wrap items-center gap-2 pt-1">
          <button v-if="runDetail?.releaseTags.length && !inc.rollbackTag" type="button" :disabled="actionBusy" class="h-8 px-3 rounded-lg font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25" @click="triggerRollback(undefined, inc.id)">{{ t('先回滚止损', 'Rollback First') }}</button>
          <button v-if="inc.status !== 'hotfix_running'" type="button" :disabled="actionBusy" class="h-8 px-3 rounded-lg font-medium ff-btn-primary" @click="emit('startHotfix', inc.id)">{{ t('一键发起 AI 热修（含回归测试锁）', 'Start AI Hotfix') }}</button>
          <button type="button" :disabled="actionBusy" class="h-8 px-3 rounded-lg font-medium surface-card hover:bg-slate-500/15" @click="emit('resolveIncident', inc.id)">{{ t('标记已解决', 'Mark Resolved') }}</button>
        </div>
      </article>
    </div>
  </div>
</template>
