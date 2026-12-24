<script setup lang="ts">
import { computed, ref } from 'vue';
import type { RunDetail } from '../../../src/core/types.js';
import type { MetaPayload } from '../lib/api.js';
import { formatTime, verdictLabel } from '../lib/workspace-helpers.js';
import { t } from '../i18n/index.js';
import { translateActorName, translateProfileMeta, translateStageMeta } from '../i18n/meta-translations.js';

const props = defineProps<{
  tab: 'repairs' | 'audit' | 'secrets' | 'profiles';
  runDetail: RunDetail | null;
  meta: MetaPayload | null;
  canWrite: boolean;
  replayStep: number;
}>();

const emit = defineEmits<{
  'update:replayStep': [step: number];
  saveSecret: [payload: { key: string; value: string }];
  deleteSecret: [key: string];
}>();

const eventFilterStage = ref('ALL');
const newSecretKey = ref('');
const newSecretValue = ref('');

const filteredEvents = computed(() => {
  const all = props.runDetail?.events ?? [];
  const byStage = eventFilterStage.value === 'ALL' ? all : all.filter((e) => e.stageId === eventFilterStage.value);
  return props.replayStep > 0 && props.replayStep < byStage.length ? byStage.slice(0, props.replayStep) : byStage;
});

function submitSecret() {
  if (!newSecretKey.value.trim()) return;
  emit('saveSecret', { key: newSecretKey.value, value: newSecretValue.value });
  newSecretKey.value = '';
  newSecretValue.value = '';
}
</script>

<template>
  <div v-if="tab === 'repairs'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
    <div class="max-w-4xl mx-auto space-y-4">
      <div v-if="!runDetail?.repairs.length" class="py-16 text-center text-xs text-[var(--text-muted)]">{{ t('当前运行尚未触发 Bug 自愈修复循环。', 'No self-heal repair attempts recorded for this run.') }}</div>
      <article v-for="r in runDetail?.repairs ?? []" :key="r.id" class="rounded-xl surface-subtle overflow-hidden">
        <div class="px-4 py-3 ff-hairline-b flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap items-center gap-2"><span class="font-mono font-semibold">{{ r.sliceId }} · #{{ r.attemptNo }}</span><span class="font-mono text-[11px] text-[var(--text-muted)]">{{ r.gateLayer }}</span><span v-if="r.errorFingerprint" class="font-mono text-[10px] text-[var(--text-muted)]">fp:{{ r.errorFingerprint }}</span><span class="text-[11px] text-[var(--text-muted)]">· {{ verdictLabel(r.loopVerdict) }}</span></div>
          <span class="inline-flex items-center gap-1.5 text-[11px] font-medium" :class="r.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'"><span class="h-1.5 w-1.5 rounded-full" :class="r.passed ? 'bg-emerald-500' : 'bg-rose-500'"></span>{{ r.passed ? t('回归通过', 'Regression Passed') : t('未通过', 'Failed') }}</span>
        </div>
        <div class="p-4 space-y-3">
          <div class="text-xs leading-relaxed"><span class="font-medium">{{ t('根因诊断：', 'Root Cause: ') }}</span><span class="text-[var(--text-muted)]">{{ r.rootCause }}</span></div>
          <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div class="rounded-lg bg-zinc-950 text-rose-200 p-3 ff-img-outline"><div class="text-[10px] font-mono uppercase tracking-wider text-rose-400 mb-1.5">Error Trace</div><pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller scroller-dark m-0">{{ r.errorSummary }}</pre></div>
            <div class="rounded-lg bg-zinc-950 text-emerald-200 p-3 ff-img-outline"><div class="text-[10px] font-mono uppercase tracking-wider text-emerald-400 mb-1.5">Patch Diff</div><pre class="text-[11px] whitespace-pre-wrap break-words max-h-48 overflow-auto scroller scroller-dark m-0">{{ r.gitDiff }}</pre></div>
          </div>
        </div>
      </article>
    </div>
  </div>

  <div v-else-if="tab === 'audit'" class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
    <div class="flex-1 min-h-0 flex flex-col overflow-hidden lg:ff-hairline-r">
      <div class="shrink-0 h-11 px-4 ff-hairline-b flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2">
          <label for="stage-filter" class="text-[var(--text-muted)]">{{ t('阶段', 'Stage') }}</label>
          <select id="stage-filter" v-model="eventFilterStage" class="ff-input !h-7 !py-0 !text-xs !w-auto">
            <option value="ALL">{{ t('全部阶段', 'All Stages') }}</option>
            <option v-for="s in meta?.stages ?? []" :key="s.id" :value="s.id">S{{ s.order }} {{ translateStageMeta(s).label }}</option>
          </select>
        </div>
        <div v-if="(runDetail?.events.length ?? 0) > 0" class="flex items-center gap-2">
          <label for="replay-range" class="text-[var(--text-muted)]">{{ t('回放', 'Replay') }}</label>
          <input id="replay-range" :value="replayStep" type="range" min="1" :max="runDetail?.events.length ?? 1" class="w-28" @input="emit('update:replayStep', Number(($event.target as HTMLInputElement).value))" />
          <span class="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">{{ Math.min(replayStep, runDetail?.events.length ?? 0) }}/{{ runDetail?.events.length ?? 0 }}</span>
        </div>
      </div>
      <ol class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
        <li v-for="ev in filteredEvents" :key="ev.id" class="px-4 py-2.5 text-xs space-y-0.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2"><span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ ev.stageId ?? 'SYSTEM' }}</span><span class="font-medium">{{ translateActorName(ev.actor) }}</span><span class="text-[var(--text-muted)] font-mono text-[10px]">{{ ev.eventType }}</span></div>
            <span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ formatTime(ev.createdAt) }}</span>
          </div>
          <div class="text-xs text-[var(--text-primary)]/85 leading-snug">{{ ev.message }}</div>
        </li>
      </ol>
    </div>
    <div class="w-full lg:w-[320px] xl:w-[360px] shrink-0 max-h-60 lg:max-h-none flex flex-col overflow-hidden ff-hairline-t lg:border-t-0">
      <div class="shrink-0 h-11 px-4 ff-hairline-b flex items-center justify-between text-xs"><span class="font-medium">{{ t('Git 提交留痕', 'Git Commit History') }}</span><span class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ runDetail?.gitCommits.length ?? 0 }}</span></div>
      <ul class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
        <li v-for="c in runDetail?.gitCommits ?? []" :key="c.sha" class="px-4 py-2.5 text-xs space-y-0.5">
          <div class="flex items-center justify-between gap-2"><span class="font-mono text-[11px] font-medium text-[var(--text-primary)]">{{ c.shortSha }}</span><span class="text-[10px] text-[var(--text-muted)] tabular-nums">{{ formatTime(c.date) }}</span></div>
          <div class="text-[11px] text-[var(--text-muted)] leading-snug">{{ c.message }}</div>
        </li>
      </ul>
    </div>
  </div>

  <div v-else-if="tab === 'secrets'" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-6">
    <div class="max-w-3xl mx-auto space-y-6">
      <div v-if="canWrite" class="space-y-3 pb-5 ff-hairline-b">
        <div><h2 class="text-sm font-semibold">{{ t('隔离环境变量与密钥 (.env.local)', 'Isolated Env & Secrets (.env.local)') }}</h2><p class="m-0 text-xs text-[var(--text-muted)] mt-0.5">{{ t('权限 0600 且自动忽略提交；不回显明文、不入库、日志自动脱敏。', 'Mode 0600 and gitignored. Never echoed, stored in DB, or leaked to logs.') }}</p></div>
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input v-model="newSecretKey" type="text" :placeholder="t('KEY（如 DATABASE_URL）', 'KEY (e.g. DATABASE_URL)')" :aria-label="t('环境变量名', 'Variable name')" class="ff-input !h-9 text-xs font-mono sm:col-span-4" />
          <input v-model="newSecretValue" type="password" :placeholder="t('密钥明文值', 'Secret value')" :aria-label="t('环境变量值', 'Variable value')" class="ff-input !h-9 text-xs sm:col-span-6" />
          <button type="button" class="h-9 rounded-lg text-xs font-medium ff-btn-primary sm:col-span-2" @click="submitSecret">{{ t('保存', 'Save') }}</button>
        </div>
      </div>
      <ul v-if="runDetail?.secretKeys.length" class="divide-y divide-[var(--hairline)] rounded-xl surface-subtle overflow-hidden">
        <li v-for="k in runDetail.secretKeys" :key="k" class="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-3"><span class="font-mono font-medium">{{ k }}</span><span class="font-mono text-[var(--text-muted)]">••••••••••••</span></div>
          <button v-if="canWrite" type="button" class="h-7 px-2.5 rounded-md text-xs text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 ff-press" @click="emit('deleteSecret', k)">{{ t('删除', 'Delete') }}</button>
        </li>
      </ul>
      <div v-else class="text-xs text-[var(--text-muted)]">{{ t('当前项目尚未配置隔离密钥。', 'No isolated secrets configured yet.') }}</div>
    </div>
  </div>

  <div v-else class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-6">
    <div class="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-4">
      <article v-for="rawP in meta?.profiles ?? []" :key="rawP.id" class="rounded-xl surface-subtle p-4 space-y-3">
        <div class="flex items-center justify-between gap-2"><h3 class="text-sm font-semibold">{{ translateProfileMeta(rawP).name }}</h3><span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ rawP.id }}</span></div>
        <p class="m-0 text-xs text-[var(--text-muted)] leading-relaxed">{{ translateProfileMeta(rawP).tagline }}</p>
        <div class="flex flex-wrap gap-1.5"><span v-for="tech in rawP.stack" :key="tech" class="text-[10px] px-2 py-0.5 rounded-md bg-[var(--bg-surface)] text-[var(--text-muted)]">{{ tech }}</span></div>
        <ul class="space-y-1 font-mono text-[11px] pt-2.5 ff-hairline-t">
          <li v-for="(cmd, key) in rawP.commands" :key="key" class="flex gap-2"><span class="text-[var(--text-primary)]/80 w-20 shrink-0">{{ key }}</span><span class="truncate text-[var(--text-muted)]" :title="cmd">{{ cmd }}</span></li>
        </ul>
      </article>
    </div>
  </div>
</template>
