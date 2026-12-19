<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { StageId } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { followNestedScrollToBottom, useStickyAutoScroll } from '../composables/useAutoScroll.js';
import { parseActivityLog, summarizeParsedActivity, type FileChangeKind, type ParsedActivityLog } from '../lib/log-parser.js';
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
const localStageFilter = ref<StageId | 'ALL'>(props.stageFilter ?? 'ALL');
const expandedIds = ref<Set<string>>(new Set());
const seenAutoIds = new Set<string>();
const seenErrorIds = new Set<string>();
const thoughtToggleMap = ref<Record<string, boolean>>({});
const feedScrollRef = ref<HTMLElement | null>(null);
const { pinned: autoFollowPinned, hasUnread, notifyContentChanged, jumpToBottom } = useStickyAutoScroll(feedScrollRef);

watch(() => props.stageFilter, (val) => {
  if (val !== undefined) localStageFilter.value = val;
});

function setStageFilter(stage: StageId | 'ALL') {
  onlyIssues.value = false;
  localStageFilter.value = stage;
  emit('update:stageFilter', stage);
}

const hasIssue = (sec: LiveLogSectionItem, parsed: ParsedActivityLog) =>
  sec.stream === 'stderr'
  || parsed.checks.some((c) => !c.passed)
  || Boolean(parsed.rootCause)
  || sec.source.includes('repair-engineer');

const parsedSections = computed(() =>
  props.sections.map((sec, idx) => {
    const parsed = parseActivityLog(sec.text);
    const isLatestRunning = props.canCancel && idx === props.sections.length - 1;
    const changedCount = parsed.fileChanges.filter((f) => f.kind !== 'read' && f.kind !== 'skipped').length;
    const failedChecksCount = parsed.checks.filter((c) => !c.passed).length;
    const isIssue = hasIssue(sec, parsed);
    return { sec, parsed, isLatestRunning, changedCount, failedChecksCount, isIssue };
  })
);

const stageChips = computed(() => {
  const counts = new Map<StageId, { count: number; hasFail: boolean }>();
  for (const item of parsedSections.value) {
    const prev = counts.get(item.sec.stageId) ?? { count: 0, hasFail: false };
    counts.set(item.sec.stageId, {
      count: prev.count + 1,
      hasFail: prev.hasFail || item.sec.stream === 'stderr' || item.failedChecksCount > 0,
    });
  }
  return [...counts.entries()].map(([stageId, meta]) => ({ stageId, ...meta }));
});

const issueCount = computed(() => parsedSections.value.filter((item) => item.isIssue).length);

const filteredSections = computed(() =>
  parsedSections.value.filter((item) => {
    if (onlyIssues.value) return item.isIssue;
    if (localStageFilter.value !== 'ALL') return item.sec.stageId === localStageFilter.value;
    return true;
  })
);

// Auto-expand newly arriving latest section or any section that hits an error, while letting users collapse any card freely.
watch(parsedSections, (list) => {
  let changed = false;
  const next = new Set(expandedIds.value);
  const lastId = list.at(-1)?.sec.id;
  for (const item of list) {
    if (!seenAutoIds.has(item.sec.id)) {
      seenAutoIds.add(item.sec.id);
      if (item.sec.id === lastId || item.failedChecksCount > 0 || item.sec.stream === 'stderr') {
        next.add(item.sec.id);
        changed = true;
      }
    }
    if ((item.failedChecksCount > 0 || item.sec.stream === 'stderr') && !seenErrorIds.has(item.sec.id)) {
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
  onlyIssues.value = false;
  const last = props.sections.at(-1);
  expandedIds.value = last ? new Set([last.id]) : new Set();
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
  const last = filteredSections.value[len - 1]?.sec;
  return `${props.runId ?? ''}:${localStageFilter.value}:${onlyIssues.value}:${len}:${last?.id ?? ''}:${last?.text.length ?? 0}:${viewMode.value}`;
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
const isThoughtsExpanded = (id: string) => Boolean(thoughtToggleMap.value[id]);
const toggleThoughts = (id: string) => { thoughtToggleMap.value = { ...thoughtToggleMap.value, [id]: !thoughtToggleMap.value[id] }; };
const isActivelyThinking = (parsed: ParsedActivityLog, isLatestRunning: boolean) =>
  isLatestRunning && !parsed.fileChanges.some((f) => f.kind === 'writing' || f.kind === 'created' || f.kind === 'modified' || f.kind === 'patched');

function fileBadgeLabel(kind: FileChangeKind): string {
  switch (kind) {
    case 'writing': return '编写中';
    case 'created': return '新建';
    case 'modified': return '修改';
    case 'patched': return '补丁';
    case 'read': return '读取';
    case 'skipped': return '跳过';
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
        <span class="font-medium text-[var(--text-primary)]">AI 思考与执行动态</span>
        <span class="tabular-nums text-[11px]">{{ filteredSections.length }}<template v-if="filteredSections.length !== sections.length">/{{ sections.length }}</template> 步</span>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <div class="inline-flex items-center rounded-md p-0.5 bg-black/[0.04] dark:bg-white/[0.06] mr-1" role="tablist" aria-label="日志视图切换">
          <button type="button" role="tab" :aria-selected="viewMode === 'structured'" class="h-6 px-2 rounded text-[11px] transition-colors cursor-pointer" :class="viewMode === 'structured' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="viewMode = 'structured'">过程视图</button>
          <button type="button" role="tab" :aria-selected="viewMode === 'raw'" class="h-6 px-2 rounded text-[11px] transition-colors cursor-pointer" :class="viewMode === 'raw' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="viewMode = 'raw'">原始日志</button>
        </div>
        <button v-if="filteredSections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="expandedIds = new Set(sections.map((s) => s.id))">展开全部</button>
        <button v-if="filteredSections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="collapseAll">收起</button>
        <button type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="emit('openAudit')">完整审计 →</button>
        <a v-if="runId" :href="api.getLogsDownloadUrl(runId)" class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost">下载 .log</a>
        <button v-if="sections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost cursor-pointer" @click="emit('clearLogs')">清屏</button>
      </div>
    </div>

    <!-- Stage & Issue Quick Filters -->
    <div v-if="sections.length > 1" class="shrink-0 px-4 py-2 ff-hairline-b flex items-center gap-1.5 overflow-x-auto scroller-x text-[11px]">
      <button type="button" class="h-6 px-2.5 rounded-full shrink-0 transition-colors cursor-pointer tabular-nums" :class="!onlyIssues && localStageFilter === 'ALL' ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] font-medium' : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="setStageFilter('ALL')">全部 ({{ sections.length }})</button>
      <button
        v-for="chip in stageChips"
        :key="chip.stageId"
        type="button"
        class="h-6 px-2.5 rounded-full shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
        :class="!onlyIssues && localStageFilter === chip.stageId ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] font-medium' : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
        @click="setStageFilter(localStageFilter === chip.stageId ? 'ALL' : chip.stageId)"
      >
        <span v-if="chip.hasFail" class="h-1.5 w-1.5 rounded-full bg-rose-500"></span>
        <span>{{ formatStageLabel(chip.stageId) }}</span>
        <span class="opacity-65">{{ chip.count }}</span>
      </button>
      <button
        v-if="issueCount > 0"
        type="button"
        class="h-6 px-2.5 rounded-full shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
        :class="onlyIssues ? 'bg-rose-600 text-white font-medium' : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/18'"
        @click="onlyIssues = !onlyIssues"
      >仅看异常 / 自愈 ({{ issueCount }})</button>
    </div>

    <div class="relative flex-1 min-h-0 flex flex-col overflow-hidden">
      <div ref="feedScrollRef" class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
        <div v-if="!filteredSections.length" class="max-w-2xl mx-auto py-16 text-center text-xs text-[var(--text-muted)]">
          {{ sections.length ? '当前筛选条件下没有匹配的步骤记录。' : '暂无执行记录。启动流水线或提交增量迭代后，AI 思考过程、文件修改记录与自动化校验结果将按步骤实时呈现在此。' }}
        </div>
        <div v-else class="max-w-4xl mx-auto space-y-3">
          <article v-for="({ sec, parsed, isLatestRunning, changedCount, failedChecksCount }) in filteredSections" :key="sec.id" class="rounded-xl surface-subtle overflow-hidden">
            <button type="button" class="w-full px-3.5 py-2.5 flex items-start justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors cursor-pointer" @click="toggleSection(sec.id)">
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                  <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="isLatestRunning ? 'bg-blue-500 animate-pulse' : (failedChecksCount > 0 || sec.stream === 'stderr') ? 'bg-rose-500' : 'bg-emerald-500'"></span>
                  <span class="font-mono text-[11px] text-[var(--text-muted)]">{{ formatStageLabel(sec.stageId) }}</span>
                  <span class="font-medium text-[var(--text-primary)]">{{ formatSourceLabel(sec.source) }}</span>
                  <span v-if="changedCount > 0" class="text-[10.5px] px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 tabular-nums">{{ changedCount }} 个文件变更</span>
                  <span v-if="failedChecksCount > 0" class="text-[10.5px] px-1.5 py-0.5 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 tabular-nums">{{ failedChecksCount }} 项未通过</span>
                  <span v-else-if="parsed.checks.length > 0" class="text-[10.5px] px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 tabular-nums">{{ parsed.checks.length }}/{{ parsed.checks.length }} 通过</span>
                  <span v-if="isLatestRunning" class="text-[11px] text-blue-600 dark:text-blue-400 tabular-nums">运行中 · {{ liveElapsedLabel }}</span>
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
                <div v-if="parsed.summary" class="rounded-lg px-2.5 py-1.5 bg-emerald-500/[0.07] border border-emerald-500/15 text-[12px] text-emerald-800 dark:text-emerald-200 leading-relaxed"><span class="font-medium">方案结论：</span>{{ parsed.summary }}</div>
                <div v-if="parsed.rootCause" class="rounded-lg px-2.5 py-1.5 bg-amber-500/[0.08] border border-amber-500/20 text-[12px] text-amber-800 dark:text-amber-200 leading-relaxed"><span class="font-medium">根因定位：</span>{{ parsed.rootCause }}</div>
              </div>

              <ul v-if="parsed.milestones.length" class="space-y-1 text-[12px]">
                <li v-for="(ms, mIdx) in parsed.milestones" :key="mIdx" class="px-2.5 py-1.5 rounded-lg bg-black/[0.02] dark:bg-white/[0.025] text-[var(--text-primary)]/90 leading-relaxed">{{ ms }}</li>
              </ul>

              <div v-if="parsed.fileChanges.length" class="space-y-1.5">
                <div class="text-[11px] font-medium text-[var(--text-muted)] flex items-center justify-between"><span>文件读写与修改过程</span><span class="tabular-nums">{{ parsed.fileChanges.length }} 项</span></div>
                <div class="rounded-lg border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden">
                  <button v-for="f in parsed.fileChanges" :key="f.path" type="button" class="group w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.03] transition-colors cursor-pointer" :title="`点击在「预览与源码」中查看 ${f.path}`" @click="emit('openFile', f.path)">
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-medium" :class="fileBadgeClass(f.kind)"><span v-if="f.kind === 'writing'" class="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse"></span>{{ fileBadgeLabel(f.kind) }}</span>
                      <span class="font-mono text-[11.5px] text-[var(--text-primary)] truncate">{{ f.path }}</span>
                    </div>
                    <div class="flex items-center gap-2 shrink-0 text-[11px] tabular-nums">
                      <span v-if="f.added !== undefined && f.removed !== undefined" class="inline-flex items-center gap-1 font-mono"><span class="text-emerald-600 dark:text-emerald-400">+{{ f.added }}</span><span class="text-rose-600 dark:text-rose-400">-{{ f.removed }}</span></span>
                      <span v-else-if="f.detail" class="text-[var(--text-muted)] max-w-[200px] truncate">{{ f.detail }}</span>
                      <span class="text-[10.5px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity">查看 →</span>
                    </div>
                  </button>
                </div>
              </div>

              <LiveLogCheckList v-if="parsed.checks.length" :checks="parsed.checks" />

              <div v-if="parsed.thoughts.length" class="rounded-lg border border-black/[0.05] dark:border-white/[0.07] bg-black/[0.016] dark:bg-white/[0.018] overflow-hidden">
                <button type="button" class="w-full px-3 py-2 flex items-center justify-between gap-2.5 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.025] transition-colors cursor-pointer" :aria-expanded="isThoughtsExpanded(sec.id)" @click="toggleThoughts(sec.id)">
                  <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="isActivelyThinking(parsed, isLatestRunning) ? 'bg-blue-500 animate-pulse' : 'bg-[var(--text-muted)]/45'"></span>
                    <span class="text-[11.5px] shrink-0" :class="isActivelyThinking(parsed, isLatestRunning) ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-muted)]'">{{ isActivelyThinking(parsed, isLatestRunning) ? '思考中' : '已思考' }}</span>
                    <Transition v-if="!isThoughtsExpanded(sec.id) && isActivelyThinking(parsed, isLatestRunning)" name="ff-ticker" mode="out-in">
                      <span :key="parsed.thoughts[parsed.thoughts.length - 1]" class="text-[11.5px] text-[var(--text-muted)] truncate min-w-0 flex-1">{{ parsed.thoughts[parsed.thoughts.length - 1] }}</span>
                    </Transition>
                    <span v-else-if="!isThoughtsExpanded(sec.id)" class="text-[11px] text-[var(--text-muted)]/80 tabular-nums truncate">· {{ parsed.thoughts.length }} 步推演</span>
                  </div>
                  <span class="text-[10.5px] text-[var(--text-muted)] shrink-0 tabular-nums">{{ isThoughtsExpanded(sec.id) ? '收起 ▴' : isActivelyThinking(parsed, isLatestRunning) ? `${parsed.thoughts.length} ▾` : '查看 ▾' }}</span>
                </button>
                <ol v-if="isThoughtsExpanded(sec.id)" data-ff-auto-box class="px-3 pb-2.5 pt-0.5 space-y-1.5 max-h-[260px] overflow-y-auto scroller">
                  <li v-for="(thought, tIdx) in parsed.thoughts" :key="tIdx" class="pl-3 border-l-2 border-blue-500/25 text-[12px] leading-relaxed text-[var(--text-primary)]/80 break-words">{{ thought }}</li>
                </ol>
              </div>

              <div v-if="parsed.inspections.length" class="flex flex-wrap gap-1.5"><span v-for="(item, idx) in parsed.inspections" :key="idx" class="inline-flex items-center px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] text-[11px] text-[var(--text-muted)]">{{ item }}</span></div>
              <div v-if="parsed.notices.length" class="flex flex-wrap gap-1.5"><span v-for="(notice, idx) in parsed.notices" :key="idx" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300"><span class="h-1 w-1 rounded-full bg-amber-500 shrink-0"></span><span>{{ notice }}</span></span></div>

              <div v-if="parsed.terminalLines.length" class="rounded-lg bg-zinc-950 text-zinc-200 font-mono text-[11.5px] overflow-hidden">
                <pre data-ff-auto-box class="p-3 m-0 leading-relaxed whitespace-pre-wrap break-words max-h-[220px] overflow-auto scroller scroller-dark" :class="sec.stream === 'stderr' ? 'text-amber-300' : 'text-zinc-200'">{{ parsed.terminalLines.join('\n') }}</pre>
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
            <span>{{ hasUnread ? '有新动态 · 回到最新' : '回到最新' }}</span>
            <span aria-hidden="true" class="text-[11px] opacity-75">↓</span>
          </button>
        </div>
      </Transition>
    </div>
  </div>
</template>
