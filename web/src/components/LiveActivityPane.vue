<script setup lang="ts">
import { ref, watch } from 'vue';
import type { StageId } from '../../../src/core/types.js';
import { api } from '../lib/api.js';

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
  formatStageLabel: (stageId: StageId) => string;
  formatSourceLabel: (source: string) => string;
  formatTime: (iso: string) => string;
  summarizeRunningSection: (sec: LiveLogSectionItem) => string;
}>();

const emit = defineEmits<{
  openAudit: [];
  clearLogs: [];
}>();

const expandedIds = ref<Set<string>>(new Set());

watch(
  () => props.sections.length,
  (len) => {
    const latest = props.sections[len - 1];
    if (latest) {
      const next = new Set(expandedIds.value);
      next.add(latest.id);
      expandedIds.value = next;
    }
  },
  { immediate: true }
);

function isExpanded(sec: LiveLogSectionItem, idx: number): boolean {
  if (idx === props.sections.length - 1) return true;
  if (sec.stream === 'stderr') return true;
  return expandedIds.value.has(sec.id);
}

function toggleSection(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}

function expandAll() {
  expandedIds.value = new Set(props.sections.map((s) => s.id));
}

function collapseAll() {
  const last = props.sections[props.sections.length - 1];
  expandedIds.value = last ? new Set([last.id]) : new Set();
}

function extractTouchedFiles(text: string): string[] {
  const found = new Set<string>();
  const matches = text.matchAll(/(?:^|[\s`'"(])((?:\.pipeline|src|web|tests|migrations|public)\/[\w./-]+\.(?:ts|tsx|js|mjs|vue|html|css|json|sql|md|svg))/g);
  for (const m of matches) {
    if (m[1]) found.add(m[1]);
    if (found.size >= 6) break;
  }
  return [...found];
}

function firstSummaryLine(sec: LiveLogSectionItem): string {
  const lines = sec.text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '执行中…';
  return (lines[lines.length - 1] ?? lines[0]!).slice(0, 120);
}
</script>

<template>
  <div class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]">
    <!-- Slim Action Bar -->
    <div class="shrink-0 h-10 px-4 ff-hairline-b flex items-center justify-between gap-2 text-xs">
      <div class="flex items-center gap-2 min-w-0 text-[var(--text-muted)]">
        <span class="font-medium text-[var(--text-primary)]">结构化执行时间线</span>
        <span class="tabular-nums text-[11px]">{{ sections.length }} 步</span>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button v-if="sections.length > 1" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost" @click="expandAll">
          展开全部
        </button>
        <button v-if="sections.length > 1" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost" @click="collapseAll">
          收起
        </button>
        <button type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost" @click="emit('openAudit')">
          完整审计 →
        </button>
        <a
          v-if="runId"
          :href="api.getLogsDownloadUrl(runId)"
          class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost"
        >
          下载 .log
        </a>
        <button v-if="sections.length > 0" type="button" class="h-7 px-2 rounded-md text-[11px] ff-btn-ghost" @click="emit('clearLogs')">
          清屏
        </button>
      </div>
    </div>

    <!-- Structured Timeline Feed -->
    <div class="flex-1 min-h-0 overflow-y-auto scroller px-4 sm:px-6 py-5">
      <div v-if="sections.length === 0" class="max-w-2xl mx-auto py-16 text-center text-xs text-[var(--text-muted)]">
        暂无执行记录。启动流水线或提交增量迭代后，各阶段 AI 角色动作、文件生成回执与沙箱测试结果将按步骤实时呈现在此。
      </div>

      <div v-else class="max-w-4xl mx-auto space-y-2.5">
        <article
          v-for="(sec, sIdx) in sections"
          :key="sec.id"
          class="rounded-xl surface-subtle overflow-hidden"
        >
          <!-- Step Card Header -->
          <button
            type="button"
            class="w-full px-3.5 py-2.5 flex items-start justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors"
            @click="toggleSection(sec.id)"
          >
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span
                  class="h-1.5 w-1.5 rounded-full shrink-0"
                  :class="
                    canCancel && sIdx === sections.length - 1
                      ? 'bg-blue-500 animate-pulse'
                      : sec.stream === 'stderr'
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                  "
                ></span>
                <span class="font-mono text-[11px] text-[var(--text-muted)]">
                  {{ formatStageLabel(sec.stageId) }}
                </span>
                <span class="font-medium text-[var(--text-primary)]">
                  {{ formatSourceLabel(sec.source) }}
                </span>
                <span
                  v-if="canCancel && sIdx === sections.length - 1"
                  class="text-[11px] text-blue-600 dark:text-blue-400 tabular-nums"
                >
                  运行中 · {{ liveElapsedLabel }}
                </span>
              </div>

              <!-- Concise Summary when collapsed -->
              <div
                v-if="!isExpanded(sec, sIdx)"
                class="text-[11px] font-mono text-[var(--text-muted)] truncate pl-3.5"
              >
                {{ firstSummaryLine(sec) }}
              </div>

              <!-- Extracted File Chips -->
              <div
                v-if="extractTouchedFiles(sec.text).length > 0"
                class="flex flex-wrap items-center gap-1 pl-3.5 pt-0.5"
              >
                <span
                  v-for="fp in extractTouchedFiles(sec.text)"
                  :key="fp"
                  class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]"
                >
                  {{ fp }}
                </span>
              </div>
            </div>

            <div class="flex items-center gap-2 shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
              <span>{{ formatTime(sec.timestamp) }}</span>
              <span class="text-[9px] transition-transform" :class="isExpanded(sec, sIdx) ? 'rotate-180' : ''">▾</span>
            </div>
          </button>

          <!-- Collapsible Terminal Output -->
          <div v-if="isExpanded(sec, sIdx)" class="ff-hairline-t bg-zinc-950 text-zinc-200 font-mono text-[11.5px]">
            <pre
              v-if="sec.text"
              class="p-3.5 m-0 leading-relaxed whitespace-pre-wrap break-words max-h-[380px] overflow-auto scroller scroller-dark"
              :class="sec.stream === 'stderr' ? 'text-amber-300' : 'text-zinc-200'"
            >{{ sec.text }}</pre>
            <div
              v-if="canCancel && sIdx === sections.length - 1"
              class="px-3.5 py-2 border-t border-white/10 text-[11px] text-blue-300 flex items-center justify-between gap-2"
            >
              <span class="truncate">{{ summarizeRunningSection(sec) }}</span>
              <span class="tabular-nums shrink-0 opacity-75">{{ liveElapsedLabel }}</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
