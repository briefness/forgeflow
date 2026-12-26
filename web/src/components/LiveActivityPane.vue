<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { StageId } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { followNestedScrollToBottom, useStickyAutoScroll } from '../composables/useAutoScroll.js';
import { parseActivityLog, summarizeParsedActivity, type FileChangeKind, type ParsedActivityLog } from '../lib/log-parser.js';
import { t } from '../i18n/index.js';
import LiveLogCheckList from './LiveLogCheckList.vue';

export interface LiveLogSectionItem {
  id: string;
  stageId: StageId;
  source: string;
  stream: 'stdout' | 'stderr' | 'system';
  timestamp: string;
  text: string;
}

const props = defineProps<{
  sections: LiveLogSectionItem[];
  runId: string | null;
  canCancel: boolean;
  liveElapsedLabel: string;
  stageFilter?: StageId | 'ALL';
  formatStageLabel: (stageId: StageId) => string;
  formatSourceLabel: (source: string) => string;
  formatTime: (iso: string) => string;
  summarizeRunningSection: (sec: LiveLogSectionItem) => string;
}>();

const emit = defineEmits<{
  openAudit: [];
  clearLogs: [];
  openFile: [path: string];
  'update:stageFilter': [stageId: StageId | 'ALL'];
}>();

const viewMode = ref<'structured' | 'raw'>('structured');
const onlyIssues = ref(false);
const logSearchQuery = ref('');
const localStageFilter = ref<StageId | 'ALL'>(props.stageFilter ?? 'ALL');
const expandedIds = ref<Set<string>>(new Set());
const seenAutoIds = new Set<string>();
const seenErrorIds = new Set<string>();
const thoughtToggleMap = ref<Record<string, boolean>>({});
const contextReadToggleMap = ref<Record<string, boolean>>({});
const terminalToggleMap = ref<Record<string, boolean>>({});
const feedScrollRef = ref<HTMLElement | null>(null);
const feedContentRef = ref<HTMLElement | null>(null);
const { pinned: autoFollowPinned, hasUnread, notifyContentChanged, jumpToBottom } = useStickyAutoScroll(feedScrollRef, feedContentRef);

watch(() => props.stageFilter, (val) => {
  if (val !== undefined) localStageFilter.value = val;
});

function setStageFilter(stage: StageId | 'ALL') {
  onlyIssues.value = false;
  localStageFilter.value = stage;
  emit('update:stageFilter', stage);
}

const isSelfCheckCategory = (cat?: string) => cat === '自检命令' || cat === 'Self-Check';

const isCompletedAgentStep = (sec: LiveLogSectionItem, parsed: ParsedActivityLog) =>
  Boolean(parsed.engineMeta && parsed.completion)
  && !sec.source.startsWith('verifier:')
  && !sec.source.startsWith('cmd:')
  && !sec.source.startsWith('system:');

const isRealError = (sec: LiveLogSectionItem, parsed: ParsedActivityLog) => {
  const completedAgent = isCompletedAgentStep(sec, parsed);
  const hasAuthoritativeFailedCheck = parsed.checks.some(
    (c) => !c.passed && (!completedAgent || !isSelfCheckCategory(c.category))
  );
  return hasAuthoritativeFailedCheck
    || (!parsed.completion && sec.stream === 'stderr' && (parsed.terminalLines.length > 0 || !parsed.hasStructured));
};

const hasSoftWarning = (sec: LiveLogSectionItem, parsed: ParsedActivityLog) =>
  !isRealError(sec, parsed)
  && (parsed.warnings.length > 0 || sec.stream === 'stderr')
  && !parsed.completion;

const hasIssue = (sec: LiveLogSectionItem, parsed: ParsedActivityLog) =>
  isRealError(sec, parsed) || Boolean(parsed.rootCause) || sec.source.includes('repair-engineer');

const parsedSections = computed(() =>
  props.sections.map((sec, idx) => {
    const parsed = parseActivityLog(sec.text);
    const isLatestRunning = props.canCancel && idx === props.sections.length - 1;
    const completedAgent = !isLatestRunning && isCompletedAgentStep(sec, parsed);
    const mutatedFiles = parsed.fileChanges.filter((f) => f.kind !== 'read' && f.kind !== 'skipped');
    const contextFiles = parsed.fileChanges.filter((f) => f.kind === 'read' || f.kind === 'skipped');
    const changedCount = mutatedFiles.length;
    const effectiveChecks = completedAgent
      ? parsed.checks.filter((c) => c.passed || !isSelfCheckCategory(c.category))
      : parsed.checks;
    const failedChecksCount = effectiveChecks.filter((c) => !c.passed).length;
    const passedChecksCount = effectiveChecks.filter((c) => c.passed).length;
    const totalEffectiveChecks = effectiveChecks.length;
    const realError = isRealError(sec, parsed);
    const softWarning = hasSoftWarning(sec, parsed);
    const isIssue = hasIssue(sec, parsed);
    return {
      sec, parsed, mutatedFiles, contextFiles, isLatestRunning,
      changedCount, failedChecksCount, passedChecksCount, totalEffectiveChecks,
      realError, softWarning, isIssue,
    };
  })
);

const stageChips = computed(() => {
  const counts = new Map<StageId, { count: number; hasFail: boolean; isRunning: boolean }>();
  for (const item of parsedSections.value) {
    const prev = counts.get(item.sec.stageId) ?? { count: 0, hasFail: false, isRunning: false };
    counts.set(item.sec.stageId, {
      count: prev.count + 1,
      hasFail: prev.hasFail || item.realError,
      isRunning: prev.isRunning || (props.canCancel && item.isLatestRunning),
    });
  }
  return [...counts.entries()].map(([stageId, meta]) => ({ stageId, ...meta }));
});

const issueCount = computed(() => parsedSections.value.filter((item) => item.isIssue).length);

const filteredSections = computed(() => {
  const q = logSearchQuery.value.trim().toLowerCase();
  return parsedSections.value.filter((item) => {
    if (onlyIssues.value && !item.isIssue) return false;
    if (!onlyIssues.value && localStageFilter.value !== 'ALL' && item.sec.stageId !== localStageFilter.value) return false;
    if (q) {
      return item.sec.text.toLowerCase().includes(q) || item.sec.source.toLowerCase().includes(q);
    }
    return true;
  });
});

// Auto-expand newly arriving latest section or any section that hits an error, while letting users collapse any card freely.
watch(parsedSections, (list) => {
  let changed = false;
  const next = new Set(expandedIds.value);
  const lastId = list.at(-1)?.sec.id;
  for (const item of list) {
    if (!seenAutoIds.has(item.sec.id)) {
      seenAutoIds.add(item.sec.id);
      if (item.sec.id === lastId || item.realError) {
        next.add(item.sec.id);
        changed = true;
      }
    }
    if (item.realError && !seenErrorIds.has(item.sec.id)) {
      seenErrorIds.add(item.sec.id);
      if (!next.has(item.sec.id)) {
        next.add(item.sec.id);
        changed = true;
      }
    }
  }
  if (changed) expandedIds.value = next;
}, { immediate: true });

watch(() => props.runId, () => {
  seenAutoIds.clear();
  seenErrorIds.clear();
  thoughtToggleMap.value = {};
  contextReadToggleMap.value = {};
  terminalToggleMap.value = {};
  onlyIssues.value = false;
  localStageFilter.value = 'ALL';
  emit('update:stageFilter', 'ALL');
  const last = props.sections.at(-1);
  expandedIds.value = last ? new Set([last.id]) : new Set();
  nextTick(() => {
    jumpToBottom(true);
    followActiveNestedBoxes({ force: true, instant: true });
  });
});

function followActiveNestedBoxes(options?: { force?: boolean; instant?: boolean }) {
  const host = feedScrollRef.value;
  if (!host) return;
  const activeArticle = host.querySelector('article:last-of-type');
  if (!activeArticle) return;
  for (const box of activeArticle.querySelectorAll<HTMLElement>('[data-ff-auto-box]')) {
    followNestedScrollToBottom(box, options);
  }
}

function handleJumpToLatest() {
  jumpToBottom(false);
  nextTick(() => followActiveNestedBoxes({ force: true, instant: false }));
}

const liveStreamSignature = computed(() => {
  const len = filteredSections.value.length;
  const lastItem = filteredSections.value[len - 1];
  const last = lastItem?.sec;
  const lp = lastItem?.parsed;
  return `${props.runId ?? ''}:${localStageFilter.value}:${onlyIssues.value}:${len}:${last?.id ?? ''}:${last?.text.length ?? 0}:${lp?.thoughts.length ?? 0}:${lp?.terminalLines.length ?? 0}:${lp?.fileChanges.length ?? 0}:${expandedIds.value.size}:${viewMode.value}`;
});

watch(liveStreamSignature, (_next, prev) => {
  const isInitialOrSwitch = !prev || prev.split(':')[0] !== (props.runId ?? '');
  nextTick(() => {
    notifyContentChanged({ instant: isInitialOrSwitch });
    if (autoFollowPinned.value || isInitialOrSwitch) {
      followActiveNestedBoxes({ force: isInitialOrSwitch, instant: isInitialOrSwitch });
    }
  });
});

onMounted(() => {
  nextTick(() => {
    jumpToBottom(true);
    followActiveNestedBoxes({ force: true, instant: true });
  });
});

const isExpanded = (id: string) => expandedIds.value.has(id);
function toggleSection(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  expandedIds.value = next;
}
function collapseAll() { expandedIds.value = new Set(); }
// Keep internal AI thoughts collapsed into a single live status ticker by default (click to expand details).
const isThoughtsExpanded = (id: string) => Boolean(thoughtToggleMap.value[id]);
const toggleThoughts = (id: string) => { thoughtToggleMap.value = { ...thoughtToggleMap.value, [id]: !isThoughtsExpanded(id) }; };
const isContextExpanded = (id: string) => Boolean(contextReadToggleMap.value[id]);
const toggleContext = (id: string) => { contextReadToggleMap.value = { ...contextReadToggleMap.value, [id]: !isContextExpanded(id) }; };
const isTerminalExpanded = (id: string, realError: boolean, softWarning: boolean) =>
  terminalToggleMap.value[id] ?? (realError || softWarning);
const toggleTerminal = (id: string, realError: boolean, softWarning: boolean) => {
  terminalToggleMap.value = { ...terminalToggleMap.value, [id]: !isTerminalExpanded(id, realError, softWarning) };
};
const isActivelyThinking = (parsed: ParsedActivityLog, isLatestRunning: boolean) =>
  isLatestRunning && !parsed.fileChanges.some((f) => f.kind === 'writing' || f.kind === 'created' || f.kind === 'modified' || f.kind === 'patched');

function fileBadgeLabel(kind: FileChangeKind): string {
  switch (kind) {
    case 'writing': return t('编写中', 'Writing');
    case 'created': return t('新建', 'Created');
    case 'modified': return t('修改', 'Modified');
    case 'patched': return t('补丁', 'Patched');
    case 'read': return t('读取', 'Read');
    case 'skipped': return t('跳过', 'Skipped');
  }
}

function fileBadgeClass(kind: FileChangeKind): string {
  switch (kind) {
    case 'writing': return 'bg-blue-500/12 text-blue-700 dark:text-blue-300 border-blue-500/25';
    case 'created': return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25';
    case 'modified': return 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25';
    case 'patched': return 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25';
    case 'read': return 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--text-muted)] border-transparent';
    case 'skipped': return 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20';
  }
}
</script>

<template>
  <div class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]">
    <div class="shrink-0 h-10 px-4 ff-hairline-b flex items-center justify-between gap-2 text-xs">
      <div class="flex items-center gap-2 min-w-0 text-[var(--text-muted)]">
        <span class="font-medium text-[var(--text-primary)]">{{ t('AI 思考与执行动态', 'AI Thinking & Execution Feed') }}</span>
        <span class="tabular-nums text-[11px]">{{ filteredSections.length }}<template v-if="filteredSections.length !== sections.length">/{{ sections.length }}</template> {{ t('步', 'steps') }}</span>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <div class="inline-flex items-center rounded-md p-0.5 bg-black/[0.04] dark:bg-white/[0.06] mr-1" role="tablist" :aria-label="t('日志视图切换', 'Log view toggle')">
          <button type="button" role="tab" :aria-selected="viewMode === 'structured'" class="h-6 px-2 rounded text-[11px] transition-colors cursor-pointer" :class="viewMode === 'structured' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="viewMode = 'structured'">{{ t('过程视图', 'Structured') }}</button>
          <button type="button" role="tab" :aria-selected="viewMode === 'raw'" class="h-6 px-2 rounded text-[11px] transition-colors cursor-pointer" :class="viewMode === 'raw' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="viewMode = 'raw'">{{ t('原始日志', 'Raw') }}</button>
        </div>
        <button v-if="filteredSections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="expandedIds = new Set(sections.map((s) => s.id))">{{ t('展开全部', 'Expand All') }}</button>
        <button v-if="filteredSections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="collapseAll">{{ t('收起', 'Collapse') }}</button>
        <button type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="emit('openAudit')">{{ t('完整审计 →', 'Full Audit →') }}</button>
        <a v-if="runId" :href="api.getLogsDownloadUrl(runId)" class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost">{{ t('下载 .log', 'Export .log') }}</a>
        <button v-if="sections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="emit('clearLogs')">{{ t('清屏', 'Clear') }}</button>
      </div>
    </div>

    <!-- Stage & Issue Quick Filters -->
    <div v-if="sections.length > 1" class="shrink-0 px-4 py-2 ff-hairline-b flex items-center gap-1.5 overflow-x-auto scroller-x text-[11px]">
      <button type="button" class="h-6 px-2.5 rounded-full shrink-0 transition-colors cursor-pointer tabular-nums" :class="!onlyIssues && localStageFilter === 'ALL' ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] font-medium' : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="setStageFilter('ALL')">{{ t('全部', 'All') }} ({{ sections.length }})</button>
      <button
        v-for="chip in stageChips"
        :key="chip.stageId"
        type="button"
        class="h-6 px-2.5 rounded-full shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
        :class="!onlyIssues && localStageFilter === chip.stageId ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] font-medium' : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
        @click="setStageFilter(localStageFilter === chip.stageId ? 'ALL' : chip.stageId)"
      >
        <span v-if="chip.isRunning" class="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse"></span>
        <span v-else-if="chip.hasFail" class="h-1.5 w-1.5 rounded-full bg-rose-500"></span>
        <span>{{ formatStageLabel(chip.stageId) }}</span>
        <span class="opacity-65">{{ chip.count }}</span>
      </button>
      <button
        v-if="issueCount > 0"
        type="button"
        class="h-6 px-2.5 rounded-full shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
        :class="onlyIssues ? 'bg-rose-600 text-white font-medium' : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/18'"
        @click="onlyIssues = !onlyIssues"
      >{{ t('仅看异常 / 自愈', 'Issues & Heals') }} ({{ issueCount }})</button>
      <div class="relative ml-auto shrink-0 w-36 sm:w-48">
        <input v-model="logSearchQuery" type="search" :aria-label="t('搜索日志步骤', 'Search log steps')" :placeholder="t('过滤文件名 / AC / 报错…', 'Filter file / AC / error…')" class="ff-input !h-6 !py-0 !pl-2.5 !pr-5 !text-[11px] !rounded-full" />
        <button v-if="logSearchQuery" type="button" :aria-label="t('清空日志搜索', 'Clear log search')" class="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]" @click="logSearchQuery = ''">×</button>
      </div>
    </div>

    <div class="relative flex-1 min-h-0 flex flex-col overflow-hidden">
      <div ref="feedScrollRef" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
        <div v-if="!filteredSections.length" class="max-w-2xl mx-auto py-16 text-center text-xs text-[var(--text-muted)]">
          {{ sections.length ? t('当前筛选条件下没有匹配的步骤记录。', 'No steps match the current filter.') : t('暂无执行记录。启动流水线或提交增量迭代后，AI 思考过程、文件修改记录与自动化校验结果将按步骤实时呈现在此。', 'No execution logs yet. Start a run to stream AI reasoning, file edits, and verification results step by step.') }}
        </div>
        <div v-else ref="feedContentRef" class="max-w-4xl mx-auto space-y-3">
          <article v-for="({ sec, parsed, mutatedFiles, contextFiles, isLatestRunning, changedCount, failedChecksCount, passedChecksCount, totalEffectiveChecks, realError, softWarning }) in filteredSections" :key="sec.id" class="rounded-xl surface-subtle overflow-hidden">
            <button type="button" class="w-full px-3.5 py-2.5 flex items-start justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors cursor-pointer" @click="toggleSection(sec.id)">
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                  <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="isLatestRunning ? 'bg-blue-500 animate-pulse' : realError ? 'bg-rose-500' : softWarning ? 'bg-amber-500' : 'bg-emerald-500'"></span>
                  <span class="font-mono text-[11px] text-[var(--text-muted)]">{{ formatStageLabel(sec.stageId) }}</span>
                  <span class="font-medium text-[var(--text-primary)]">{{ formatSourceLabel(sec.source) }}</span>
                  <span v-if="changedCount > 0" class="text-[10.5px] px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 tabular-nums">{{ changedCount }} {{ t('个文件变更', 'files changed') }}</span>
                  <span v-if="failedChecksCount > 0" class="text-[10.5px] px-1.5 py-0.5 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 tabular-nums">{{ failedChecksCount }} {{ t('项未通过', 'failed') }}</span>
                  <span v-else-if="totalEffectiveChecks > 0" class="text-[10.5px] px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 tabular-nums">{{ passedChecksCount }}/{{ totalEffectiveChecks }} {{ t('通过', 'passed') }}</span>
                  <span v-if="isLatestRunning" class="text-[11px] text-blue-600 dark:text-blue-400 tabular-nums">{{ t('运行中', 'Running') }} · {{ liveElapsedLabel }}</span>
                </div>
                <div v-if="!isExpanded(sec.id)" class="text-[12px] text-[var(--text-muted)] truncate pl-3.5">{{ summarizeParsedActivity(parsed, isLatestRunning) }}</div>
              </div>
              <div class="flex items-center gap-2 shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                <span>{{ formatTime(sec.timestamp) }}</span>
                <span class="text-[9px] transition-transform" :class="isExpanded(sec.id) ? 'rotate-180' : ''">▾</span>
              </div>
            </button>

            <div v-if="isExpanded(sec.id) && viewMode === 'structured' && parsed.hasStructured" class="ff-hairline-t bg-[var(--bg-surface)] px-3.5 py-3 space-y-3 text-xs">
              <div v-if="parsed.objective || parsed.summary || parsed.rootCause || parsed.command" class="space-y-1.5">
                <div v-if="parsed.objective" class="flex flex-wrap items-baseline justify-between gap-2 text-[12px] text-[var(--text-primary)]">
                  <span class="font-medium">{{ parsed.objective }}</span>
                  <span v-if="parsed.engineMeta" class="text-[11px] text-[var(--text-muted)]">{{ parsed.engineMeta }}</span>
                </div>
                <div v-if="parsed.command" class="font-mono text-[11px] px-2.5 py-1 rounded-md bg-black/[0.035] dark:bg-white/[0.05] text-[var(--text-muted)] truncate" :title="parsed.command">$ {{ parsed.command }}</div>
                <div v-if="parsed.summary" class="rounded-lg px-2.5 py-1.5 bg-emerald-500/[0.07] border border-emerald-500/15 text-[12px] text-emerald-800 dark:text-emerald-200 leading-relaxed"><span class="font-medium">{{ t('方案结论：', 'Summary: ') }}</span>{{ parsed.summary }}</div>
                <div v-if="parsed.rootCause" class="rounded-lg px-2.5 py-1.5 bg-amber-500/[0.08] border border-amber-500/20 text-[12px] text-amber-800 dark:text-amber-200 leading-relaxed"><span class="font-medium">{{ t('根因定位：', 'Root Cause: ') }}</span>{{ parsed.rootCause }}</div>
              </div>

              <div v-if="isLatestRunning && parsed.progressHeartbeat && !mutatedFiles.length" class="rounded-lg px-2.5 py-1.5 bg-blue-500/[0.06] border border-blue-500/15 text-[11.5px] text-blue-700 dark:text-blue-300 flex items-center gap-2">
                <span class="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse shrink-0"></span>
                <span class="truncate">{{ parsed.progressHeartbeat }}</span>
              </div>

              <ul v-if="parsed.milestones.length" class="space-y-1 text-[12px]">
                <li v-for="(ms, mIdx) in parsed.milestones" :key="mIdx" class="px-2.5 py-1.5 rounded-lg bg-black/[0.02] dark:bg-white/[0.025] text-[var(--text-primary)]/90 leading-relaxed">{{ ms }}</li>
              </ul>

              <div v-if="mutatedFiles.length" class="space-y-1.5">
                <div class="text-[11px] font-medium text-[var(--text-muted)] flex items-center justify-between"><span>{{ t('产出与修改文件', 'Deliverables & Modified Files') }}</span><span class="tabular-nums">{{ mutatedFiles.length }} {{ t('个文件', 'files') }}</span></div>
                <div class="rounded-lg border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden">
                  <button v-for="f in mutatedFiles" :key="f.path" type="button" class="group w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.03] transition-colors cursor-pointer" :title="t(`点击在「预览与源码」中查看 ${f.path}`, `Open ${f.path} in Preview & Code`)" @click="emit('openFile', f.path)">
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-medium" :class="fileBadgeClass(f.kind)"><span v-if="f.kind === 'writing'" class="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse"></span>{{ fileBadgeLabel(f.kind) }}</span>
                      <span class="font-mono text-[11.5px] text-[var(--text-primary)] truncate">{{ f.path }}</span>
                    </div>
                    <div class="flex items-center gap-2 shrink-0 text-[11px] tabular-nums">
                      <span v-if="f.added !== undefined && f.removed !== undefined" class="inline-flex items-center gap-1 font-mono"><span class="text-emerald-600 dark:text-emerald-400">+{{ f.added }}</span><span class="text-rose-600 dark:text-rose-400">-{{ f.removed }}</span></span>
                      <span v-else-if="f.detail" class="text-[var(--text-muted)] max-w-[200px] truncate">{{ f.detail }}</span>
                      <span class="text-[10.5px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity">{{ t('查看 →', 'Open →') }}</span>
                    </div>
                  </button>
                </div>
              </div>

              <LiveLogCheckList v-if="parsed.checks.length" :checks="parsed.checks" />

              <div v-if="parsed.thoughts.length" class="rounded-lg border border-black/[0.05] dark:border-white/[0.07] bg-black/[0.016] dark:bg-white/[0.018] overflow-hidden">
                <button type="button" class="w-full px-3 py-2 flex items-center justify-between gap-2.5 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.025] transition-colors cursor-pointer" :aria-expanded="isThoughtsExpanded(sec.id)" @click="toggleThoughts(sec.id)">
                  <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="isActivelyThinking(parsed, isLatestRunning) ? 'bg-blue-500 animate-pulse' : 'bg-[var(--text-muted)]/45'"></span>
                    <span class="text-[11.5px] shrink-0" :class="isActivelyThinking(parsed, isLatestRunning) ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-muted)]'">{{ isActivelyThinking(parsed, isLatestRunning) ? t('思考中', 'Thinking') : t('思考摘要', 'Reasoning') }}</span>
                    <Transition v-if="!isThoughtsExpanded(sec.id) && isActivelyThinking(parsed, isLatestRunning)" name="ff-ticker" mode="out-in">
                      <span :key="parsed.thoughts[parsed.thoughts.length - 1]" class="text-[11.5px] text-[var(--text-muted)] truncate min-w-0 flex-1">{{ parsed.thoughts[parsed.thoughts.length - 1] }}</span>
                    </Transition>
                    <span v-else-if="!isThoughtsExpanded(sec.id)" class="text-[11px] text-[var(--text-muted)]/80 tabular-nums truncate">· {{ t(`已完成 ${parsed.thoughts.length} 步推演（默认折叠）`, `${parsed.thoughts.length} steps (collapsed)`) }}</span>
                  </div>
                  <span class="text-[10.5px] text-[var(--text-muted)] shrink-0 tabular-nums">{{ isThoughtsExpanded(sec.id) ? t('收起 ▴', 'Hide ▴') : t('展开明细 ▾', 'Details ▾') }}</span>
                </button>
                <ol v-if="isThoughtsExpanded(sec.id)" data-ff-auto-box class="px-3 pb-2.5 pt-0.5 space-y-1.5 max-h-[240px] overflow-y-auto scroller">
                  <li v-for="(thought, tIdx) in parsed.thoughts" :key="tIdx" class="pl-3 border-l-2 border-blue-500/25 text-[12px] leading-relaxed text-[var(--text-primary)]/80 break-words">{{ thought }}</li>
                </ol>
              </div>

              <div v-if="contextFiles.length || parsed.inspections.length" class="rounded-lg border border-black/[0.04] dark:border-white/[0.06] bg-black/[0.012] dark:bg-white/[0.015] overflow-hidden">
                <button type="button" class="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer" @click="toggleContext(sec.id)">
                  <span class="truncate">
                    {{
                      contextFiles.length && parsed.inspections.length
                        ? t(`已查阅 ${contextFiles.length} 个上下文文件 · ${parsed.inspections.length} 次目录/代码检索`, `Inspected ${contextFiles.length} context files · ${parsed.inspections.length} searches`)
                        : contextFiles.length
                          ? t(`已查阅 ${contextFiles.length} 个上下文文件`, `Inspected ${contextFiles.length} context files`)
                          : t(`已执行 ${parsed.inspections.length} 次目录/代码检索`, `Ran ${parsed.inspections.length} directory/code searches`)
                    }}
                  </span>
                  <span class="shrink-0 text-[10.5px]">{{ isContextExpanded(sec.id) ? t('收起 ▴', 'Hide ▴') : t('查看 ▾', 'Show ▾') }}</span>
                </button>
                <div v-if="isContextExpanded(sec.id)" class="px-3 pb-2.5 pt-1 space-y-2 border-t border-black/[0.04] dark:border-white/[0.06]">
                  <div v-if="contextFiles.length" class="flex flex-wrap gap-1.5">
                    <button v-for="f in contextFiles" :key="f.path" type="button" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-[11px] font-mono text-[var(--text-muted)] cursor-pointer" @click="emit('openFile', f.path)">
                      <span>{{ fileBadgeLabel(f.kind) }}</span>
                      <span class="text-[var(--text-primary)]/85">{{ f.path }}</span>
                    </button>
                  </div>
                  <div v-if="parsed.inspections.length" class="flex flex-wrap gap-1.5">
                    <span v-for="(item, idx) in parsed.inspections" :key="idx" class="inline-flex items-center px-2 py-0.5 rounded-md bg-black/[0.035] dark:bg-white/[0.05] text-[10.5px] text-[var(--text-muted)]">{{ item }}</span>
                  </div>
                </div>
              </div>

              <ul v-if="parsed.notices.length" class="space-y-1.5">
                <li v-for="(notice, idx) in parsed.notices" :key="idx" class="rounded-lg px-2.5 py-1.5 bg-sky-500/[0.06] border border-sky-500/15 text-[12px] text-sky-900 dark:text-sky-200 leading-relaxed flex items-start gap-2">
                  <span class="mt-1.5 h-1.5 w-1.5 rounded-full bg-sky-500 shrink-0"></span>
                  <span class="min-w-0 break-words">{{ notice }}</span>
                </li>
              </ul>
              <ul v-if="parsed.warnings.length" class="space-y-1.5">
                <li v-for="(warn, idx) in parsed.warnings" :key="idx" class="rounded-lg px-2.5 py-1.5 bg-amber-500/[0.08] border border-amber-500/20 text-[12px] text-amber-900 dark:text-amber-200 leading-relaxed flex items-start gap-2">
                  <span class="mt-1.5 h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0"></span>
                  <span class="min-w-0 break-words">{{ warn }}</span>
                </li>
              </ul>

              <div v-if="parsed.terminalLines.length" class="rounded-lg border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
                <button v-if="!realError && !softWarning" type="button" class="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-[11px] bg-black/[0.02] dark:bg-white/[0.025] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer" @click="toggleTerminal(sec.id, realError, softWarning)">
                  <span class="truncate">{{ summarizeParsedActivity(parsed, false) }}</span>
                  <span class="shrink-0 text-[10.5px]">{{ isTerminalExpanded(sec.id, realError, softWarning) ? t('收起终端输出 ▴', 'Hide output ▴') : t('终端原文 ▾', 'Raw output ▾') }}</span>
                </button>
                <pre v-if="isTerminalExpanded(sec.id, realError, softWarning)" data-ff-auto-box class="p-3 m-0 bg-zinc-950 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words max-h-[220px] overflow-auto scroller scroller-dark" :class="sec.stream === 'stderr' ? 'text-amber-300' : 'text-zinc-200'">{{ parsed.terminalLines.join('\n') }}</pre>
              </div>

              <div v-if="isLatestRunning && (!parsed.thoughts.length || !isActivelyThinking(parsed, isLatestRunning))" class="pt-2 border-t border-black/[0.05] dark:border-white/[0.07] text-[11.5px] text-blue-600 dark:text-blue-400 flex items-center justify-between gap-2">
                <span class="inline-flex items-center gap-2 min-w-0"><span class="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse shrink-0"></span><span class="truncate">{{ summarizeRunningSection(sec) }}</span></span>
                <span class="tabular-nums shrink-0 opacity-75">{{ liveElapsedLabel }}</span>
              </div>
              <div v-else-if="parsed.completion" class="pt-2 border-t border-black/[0.05] dark:border-white/[0.07] text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5"><span>✓</span><span>{{ parsed.completion }}</span></div>
            </div>

            <div v-else-if="isExpanded(sec.id)" class="ff-hairline-t bg-zinc-950 text-zinc-200 font-mono text-[11.5px]">
              <pre v-if="sec.text" data-ff-auto-box class="p-3.5 m-0 leading-relaxed whitespace-pre-wrap break-words max-h-[380px] overflow-auto scroller scroller-dark" :class="sec.stream === 'stderr' ? 'text-amber-300' : 'text-zinc-200'">{{ sec.text }}</pre>
              <div v-if="isLatestRunning" class="px-3.5 py-2 border-t border-white/10 text-[11px] text-blue-300 flex items-center justify-between gap-2"><span class="truncate">{{ summarizeRunningSection(sec) }}</span><span class="tabular-nums shrink-0 opacity-75">{{ liveElapsedLabel }}</span></div>
            </div>
          </article>
        </div>
      </div>

      <Transition name="ff-toast">
        <div v-if="!autoFollowPinned && filteredSections.length > 0" class="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center z-20 px-4">
          <button type="button" class="pointer-events-auto inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[11.5px] font-medium surface-card shadow-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.08] ff-press cursor-pointer" @click="handleJumpToLatest">
            <span v-if="hasUnread || canCancel" class="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse shrink-0"></span>
            <span>{{ hasUnread ? t('有新动态 · 回到最新', 'New activity · Jump to latest') : t('回到最新', 'Jump to latest') }}</span>
            <span aria-hidden="true" class="text-[11px] opacity-75">↓</span>
          </button>
        </div>
      </Transition>
    </div>
  </div>
</template>
