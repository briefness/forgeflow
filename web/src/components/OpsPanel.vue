<script setup lang="ts">
import { ref } from 'vue';
import type {
  IncidentSeverity,
  ProjectRecord,
  RunDetail,
} from '../../../src/core/types.js';

defineProps<{
  selectedProject: ProjectRecord | null;
  runDetail: RunDetail | null;
  canWrite: boolean;
  actionBusy: boolean;
}>();

const emit = defineEmits<{
  openSettings: [];
  probeProduction: [];
  instantRollback: [payload: { targetTag?: string; reason?: string; incidentId?: string }];
  addFlag: [payload: { key: string; description: string }];
  toggleFlag: [payload: { key: string; enabled: boolean; description: string }];
  deleteFlag: [key: string];
  addLesson: [payload: { title: string; rule: string }];
  deleteLesson: [lessonId: string];
  reportIncident: [
    payload: {
      title: string;
      errorDetail: string;
      severity: IncidentSeverity;
      autoRollback: boolean;
    },
  ];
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

function triggerRollback(targetTag?: string, incidentId?: string) {
  emit('instantRollback', {
    targetTag: targetTag || selectedRollbackTag.value || undefined,
    reason: rollbackReason.value.trim() || undefined,
    incidentId,
  });
  rollbackReason.value = '';
}

function submitFlag() {
  const key = newFlagKey.value.trim();
  if (!key) return;
  emit('addFlag', { key, description: newFlagDesc.value.trim() });
  newFlagKey.value = '';
  newFlagDesc.value = '';
}

function submitLesson() {
  const title = newLessonTitle.value.trim();
  const rule = newLessonRule.value.trim();
  if (!title || !rule) return;
  emit('addLesson', { title, rule });
  newLessonTitle.value = '';
  newLessonRule.value = '';
}

function submitIncident() {
  const title = incidentTitle.value.trim();
  if (!title) return;
  emit('reportIncident', {
    title,
    errorDetail: incidentDetail.value.trim() || title,
    severity: incidentSeverity.value,
    autoRollback: incidentAutoRollback.value,
  });
  incidentTitle.value = '';
  incidentDetail.value = '';
}

function incidentStatusLabel(status: string): string {
  const map: Record<string, string> = {
    open: '待处理',
    rolled_back: '已回滚止损',
    hotfix_running: 'AI 热修中',
    resolved: '已闭环解决',
  };
  return map[status] ?? status;
}
</script>

<template>
  <div class="space-y-4">
    <!-- Top Row: Watchdog Monitor + 1-Click Historical Rollback -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">上线后健康哨兵（Watchdog）</h3>
            <p class="text-xs text-[var(--text-muted)]">
              持续探测生产地址；连续 3 次异常自动建事故单并按策略先回滚止损
            </p>
          </div>
          <button
            v-if="canWrite && selectedProject?.productionUrl"
            type="button"
            :disabled="actionBusy"
            class="h-9 px-3.5 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 shrink-0"
            @click="emit('probeProduction')"
          >
            立即探测
          </button>
        </div>

        <div v-if="selectedProject?.productionUrl" class="rounded-xl p-3 surface-card text-xs space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono truncate">{{ selectedProject.productionUrl }}</span>
            <span
              class="px-2 py-0.5 rounded-full font-semibold shrink-0"
              :class="
                runDetail?.watchdogStatus?.state === 'healthy'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : runDetail?.watchdogStatus?.state === 'failing'
                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
              "
            >
              {{ runDetail?.watchdogStatus?.state ?? '待探测' }}
            </span>
          </div>
          <div class="text-[11px] text-[var(--text-muted)] tabular-nums">
            连续失败 {{ runDetail?.watchdogStatus?.consecutiveFailures ?? 0 }}/{{ runDetail?.watchdogStatus?.failureThreshold ?? 3 }}
            · 延迟 {{ runDetail?.watchdogStatus?.lastLatencyMs ?? '—' }} ms
            · 策略：{{ selectedProject.autoRollbackOnIncident ? '自动回滚' : '仅告警' }}{{ selectedProject.autoHotfixOnIncident ? ' + 自动 AI 热修' : '' }}
          </div>
          <div v-if="runDetail?.watchdogStatus?.lastError" class="text-[11px] text-rose-600 dark:text-rose-300">
            最近异常：{{ runDetail.watchdogStatus.lastError }}
          </div>
        </div>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)] flex items-center justify-between gap-2">
          <span>尚未配置生产健康地址 (productionUrl)。</span>
          <button
            v-if="canWrite"
            type="button"
            class="text-blue-600 dark:text-blue-400 font-medium underline shrink-0"
            @click="emit('openSettings')"
          >
            去项目设置配置
          </button>
        </div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <h3 class="text-sm font-semibold">秒级一键回滚历史稳定版</h3>
          <p class="text-xs text-[var(--text-muted)]">
            基于不可变 Git Release Tag 瞬间止血，自动提交回滚快照并推送 Webhook 通知
          </p>
        </div>

        <div v-if="runDetail?.releaseTags.length" class="space-y-2.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select
              v-model="selectedRollbackTag"
              aria-label="选择目标回滚版本"
              class="ff-input text-xs font-mono"
            >
              <option value="">自动选择上一个稳定版 ({{ runDetail.releaseTags[1] ?? runDetail.releaseTags[0] }})</option>
              <option v-for="tag in runDetail.releaseTags" :key="tag" :value="tag">
                {{ tag }}
              </option>
            </select>
            <input
              v-model="rollbackReason"
              type="text"
              placeholder="回滚原因（如：v2 支付回调 500 激增）"
              class="ff-input text-xs"
            />
          </div>
          <button
            v-if="canWrite"
            type="button"
            :disabled="actionBusy"
            class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color]"
            @click="triggerRollback()"
          >
            立即回滚止损
          </button>
        </div>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">
          项目首次完成 S6 生产发布后，此处将列出所有可回滚的 Release Tag。
        </div>
      </div>
    </div>

    <!-- Feature Flags & Lessons Learned -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">特性开关（Feature Flags 秒级开关止血）</h3>
            <p class="text-xs text-[var(--text-muted)]">
              发布与功能解耦，自动以 <code class="font-mono text-[11px]">FF_FLAG_*</code> 与 <code class="font-mono text-[11px]">FORGEFLOW_FLAGS_JSON</code> 注入运行与 CD 环境
            </p>
          </div>
        </div>

        <form v-if="canWrite" class="flex flex-wrap gap-2" @submit.prevent="submitFlag">
          <input
            v-model="newFlagKey"
            required
            placeholder="开关 Key（如 new_checkout）"
            class="ff-input text-xs font-mono flex-1 min-w-[140px]"
          />
          <input
            v-model="newFlagDesc"
            placeholder="用途说明（可选）"
            class="ff-input text-xs flex-1 min-w-[140px]"
          />
          <button
            type="submit"
            :disabled="actionBusy"
            class="h-9 px-3.5 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50"
          >
            + 添加开关
          </button>
        </form>

        <ul v-if="runDetail?.featureFlags.length" class="space-y-1.5 text-xs">
          <li
            v-for="fl in runDetail.featureFlags"
            :key="fl.key"
            class="surface-card rounded-xl px-3 py-2 flex items-center justify-between gap-2"
          >
            <div class="min-w-0">
              <div class="font-mono font-semibold truncate">{{ fl.key }}</div>
              <div v-if="fl.description" class="text-[11px] text-[var(--text-muted)] truncate">{{ fl.description }}</div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button
                v-if="canWrite"
                type="button"
                class="h-7 px-2.5 rounded-lg text-[11px] font-semibold"
                :class="fl.enabled ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'"
                @click="emit('toggleFlag', { key: fl.key, enabled: !fl.enabled, description: fl.description })"
              >
                {{ fl.enabled ? 'ON · 点击关停' : 'OFF · 已熔断' }}
              </button>
              <button
                v-if="canWrite"
                type="button"
                class="h-7 px-2 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-rose-500"
                @click="emit('deleteFlag', fl.key)"
              >
                ✕
              </button>
            </div>
          </li>
        </ul>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">
          尚未创建特性开关。上线高风险功能前可配置开关实现无需重新发版的秒级关停。
        </div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <h3 class="text-sm font-semibold">跨迭代踩坑免疫记忆库（Lessons Learned）</h3>
          <p class="text-xs text-[var(--text-muted)]">
            每次线上事故与人工卡点退回自动沉淀至 <code class="font-mono text-[11px]">.pipeline/lessons-learned.md</code>，自动注入后续所有迭代，避免 AI 再踩同一坑
          </p>
        </div>

        <form v-if="canWrite" class="space-y-2" @submit.prevent="submitLesson">
          <div class="flex flex-wrap gap-2">
            <input
              v-model="newLessonTitle"
              required
              placeholder="铁律标题（如：禁止裸写金额浮点运算）"
              class="ff-input text-xs flex-1 min-w-[160px]"
            />
            <button
              type="submit"
              :disabled="actionBusy"
              class="h-9 px-3.5 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50"
            >
              + 沉淀铁律
            </button>
          </div>
          <input
            v-model="newLessonRule"
            required
            placeholder="具体约束（如：所有金额必须以整数分存储，前端展示时再格式化）"
            class="ff-input text-xs"
          />
        </form>

        <ul v-if="runDetail?.lessons.length" class="space-y-1.5 text-xs max-h-48 overflow-y-auto scroller pr-0.5">
          <li
            v-for="ls in runDetail.lessons"
            :key="ls.id"
            class="surface-card rounded-xl px-3 py-2 flex items-start justify-between gap-2"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300 uppercase">
                  {{ ls.category }}
                </span>
                <span class="font-semibold truncate">{{ ls.title }}</span>
              </div>
              <div class="text-[11px] text-[var(--text-muted)] mt-0.5">{{ ls.rule }}</div>
            </div>
            <button
              v-if="canWrite"
              type="button"
              class="h-6 px-1.5 rounded text-[11px] text-[var(--text-muted)] hover:text-rose-500 shrink-0"
              @click="emit('deleteLesson', ls.id)"
            >
              ✕
            </button>
          </li>
        </ul>
        <div v-else class="rounded-xl p-3 surface-card text-xs text-[var(--text-muted)]">
          暂无历史踩坑记忆；触发线上事故或退回人工卡点时会自动沉淀。
        </div>
      </div>
    </div>

    <!-- Incident Reporting & ChatOps Hint -->
    <div v-if="canWrite" class="surface-subtle rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-semibold">线上事故接警、ChatOps 群聊指令与 AI 热修入口</h3>
          <p class="text-xs text-[var(--text-muted)]">
            Sentry / Alertmanager 告警指向 <code class="font-mono text-[11px]">POST /api/projects/{{ selectedProject?.id }}/incidents</code>
            · 飞书 / Slack 群聊机器人指令指向 <code class="font-mono text-[11px]">POST /api/chatops/webhook</code>（支持 <code>/build</code>、<code>/approve</code>、<code>/status</code>、<code>/rollback</code>）
          </p>
        </div>
      </div>
      <form class="space-y-2.5" @submit.prevent="submitIncident">
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <input
            v-model="incidentTitle"
            required
            placeholder="事故标题（如：生产环境提交空表单偶发 500）"
            class="ff-input text-xs sm:col-span-8"
          />
          <select v-model="incidentSeverity" aria-label="事故严重级别" class="ff-input text-xs sm:col-span-4">
            <option value="critical">Critical（P0 阻断）</option>
            <option value="high">High（P1 严重）</option>
            <option value="medium">Medium（P2 一般）</option>
          </select>
        </div>
        <textarea
          v-model="incidentDetail"
          rows="2"
          placeholder="粘贴线上报错堆栈、请求参数或监控告警详情（发起热修时将自动注入并生成锁定回归用例）"
          class="ff-input text-xs font-mono"
        ></textarea>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="flex items-center gap-2 text-xs cursor-pointer">
            <input v-model="incidentAutoRollback" type="checkbox" class="h-4 w-4" />
            <span>建单同时先自动回滚至上一稳定版本（推荐）</span>
          </label>
          <button
            type="submit"
            :disabled="actionBusy"
            class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 disabled:opacity-50"
          >
            上报线上事故
          </button>
        </div>
      </form>
    </div>

    <!-- Incidents List -->
    <div class="space-y-2.5">
      <div class="text-xs font-semibold text-[var(--text-muted)] px-1">
        生产事故与热修闭环记录 ({{ runDetail?.incidents.length ?? 0 }})
      </div>
      <div
        v-if="!runDetail?.incidents.length"
        class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]"
      >
        当前项目零线上事故记录，系统运行健康。
      </div>
      <article
        v-for="inc in runDetail?.incidents ?? []"
        :key="inc.id"
        class="surface-subtle rounded-2xl p-4 space-y-2.5 text-xs"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span
              class="font-mono px-2 py-0.5 rounded font-semibold uppercase"
              :class="
                inc.severity === 'critical'
                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  : inc.severity === 'high'
                    ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                    : 'bg-slate-500/15'
              "
            >
              {{ inc.severity }}
            </span>
            <span class="font-semibold text-sm">{{ inc.title }}</span>
            <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-500/15">{{ inc.source }}</span>
            <span v-if="inc.releaseTag" class="font-mono text-[10px] text-[var(--text-muted)]">
              触发版本 {{ inc.releaseTag }}
            </span>
            <span v-if="inc.rollbackTag" class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">
              已回滚 → {{ inc.rollbackTag }}
            </span>
          </div>
          <span
            class="px-2.5 py-0.5 rounded-full font-semibold"
            :class="
              inc.status === 'resolved'
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : inc.status === 'hotfix_running'
                  ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
            "
          >
            {{ incidentStatusLabel(inc.status) }}
          </span>
        </div>

        <pre class="rounded-xl p-3 surface-card text-[11px] whitespace-pre-wrap break-words max-h-36 overflow-auto scroller m-0">{{ inc.errorDetail }}</pre>

        <div v-if="canWrite && inc.status !== 'resolved'" class="flex flex-wrap items-center gap-2 pt-1">
          <button
            v-if="runDetail?.releaseTags.length && !inc.rollbackTag"
            type="button"
            :disabled="actionBusy"
            class="h-8 px-3 rounded-lg font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25"
            @click="triggerRollback(undefined, inc.id)"
          >
            先回滚止损
          </button>
          <button
            v-if="inc.status !== 'hotfix_running'"
            type="button"
            :disabled="actionBusy"
            class="h-8 px-3 rounded-lg font-semibold text-white bg-blue-600 hover:bg-blue-500"
            @click="emit('startHotfix', inc.id)"
          >
            一键发起 AI 热修（含回归测试锁）
          </button>
          <button
            type="button"
            :disabled="actionBusy"
            class="h-8 px-3 rounded-lg font-medium surface-card hover:bg-slate-500/15"
            @click="emit('resolveIncident', inc.id)"
          >
            标记已解决
          </button>
        </div>
      </article>
    </div>
  </div>
</template>
