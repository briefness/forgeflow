<script setup lang="ts">
import { computed, h, ref, watch, type FunctionalComponent } from 'vue';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { TerminalProfileSpec } from '../../../src/core/profiles/terminal-standards.js';
import type { RunDetail } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';
import { translateTerminalBadge } from '../i18n/meta-translations.js';
import LiveWebPreviewFrame from './LiveWebPreviewFrame.vue';
import {
  buildWorkspaceFileTree,
  classifySourceDomain,
  collectAllDirPaths,
  computeSmartCollapsedDirs,
  describeFileLanguage,
  detectSourceDomainChips,
  flattenVisibleFileTree,
  formatFileSize,
  getAncestorDirPaths,
  isDocsOrPipelineFile,
  type ExplorerSection,
  type SourceDomainId,
} from '../lib/file-tree.js';
import type { InlineSpan, MarkdownBlock } from '../lib/markdown.js';

const props = defineProps<{
  runDetail: RunDetail | null;
  projectId: string | null;
  selectedFilePath: string | null;
  fileContent: string;
  fileLoading: boolean;
  canWrite: boolean;
  previewDesignProto: boolean;
  previewMarkdown: boolean;
  isDesignPrototypeFile: boolean;
  isDesignFigmaSvgFile: boolean;
  isDesignTokensFile: boolean;
  isMarkdownFile: boolean;
  isMobileTerminalPreview: boolean;
  isAppBuilt?: boolean;
  livePreview?: LivePreviewInfo | null;
  previewBusy?: boolean;
  showLiveApp?: boolean;
  activeTerminalSpec: TerminalProfileSpec;
  markdownBlocks: MarkdownBlock[];
}>();

const emit = defineEmits<{
  selectFile: [filePath: string];
  'update:previewDesignProto': [value: boolean];
  'update:previewMarkdown': [value: boolean];
  'update:showLiveApp': [value: boolean];
  startPreview: [];
  stopPreview: [];
  copyFigma: [runId: string];
  openDesignStudio: [tab: 'prototype' | 'svg' | 'tokens'];
}>();

const activeSection = ref<ExplorerSection>('source');
const activeDomain = ref<SourceDomainId>('all');
const fileFilter = ref('');
const collapsedDirs = ref<Set<string>>(new Set());
const smartInitRunId = ref<string | null>(null);
const wrapLines = ref(false);
const copied = ref(false);

const TOKEN_CLASS: Record<TokenKind, string> = {
  comment: 'text-zinc-400 dark:text-zinc-500 italic',
  string: 'text-emerald-700 dark:text-emerald-400',
  keyword: 'text-purple-700 dark:text-purple-400 font-medium',
  number: 'text-amber-700 dark:text-amber-300',
  tag: 'text-blue-700 dark:text-sky-400',
  plain: '',
};
const KEYWORDS = new Set([
  'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'async', 'await',
  'return', 'if', 'else', 'for', 'of', 'in', 'while', 'switch', 'case', 'break', 'continue',
  'try', 'catch', 'finally', 'throw', 'new', 'class', 'extends', 'interface', 'type', 'enum',
  'public', 'private', 'readonly', 'true', 'false', 'null', 'undefined', 'void', 'typeof',
  'SELECT', 'FROM', 'WHERE', 'CREATE', 'TABLE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'INDEX',
  'PRIMARY', 'KEY', 'NOT', 'NULL', 'DEFAULT', 'REFERENCES', 'FOREIGN', 'ALTER', 'ADD',
]);

type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number' | 'tag';
interface CodeToken { kind: TokenKind; text: string }

/** Pure VNode inline Markdown span renderer (zero v-html / zero innerHTML). */
const MdSpans: FunctionalComponent<{ spans: InlineSpan[]; smallCode?: boolean }> = (p) =>
  p.spans.map((sp, i) =>
    sp.kind === 'code'
      ? h('code', { key: i, class: `px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] ${p.smallCode ? 'text-[11px]' : 'text-xs'}` }, sp.value)
      : sp.kind === 'strong' ? h('strong', { key: i }, sp.value)
      : sp.kind === 'em' ? h('em', { key: i }, sp.value)
      : sp.value
  );

const allFiles = computed(() => props.runDetail?.workspaceFiles ?? []);
const sourceFiles = computed(() => allFiles.value.filter((f) => !isDocsOrPipelineFile(f.path)));
const docsFiles = computed(() => allFiles.value.filter((f) => isDocsOrPipelineFile(f.path)));
const hasMiniProgramRoot = computed(() => sourceFiles.value.some((f) => /(?:^|\/)(?:project\.config\.json|app\.json)$|\.(?:wxml|wxss|wxs)$/i.test(f.path)));
const domainChips = computed(() => detectSourceDomainChips(allFiles.value));
const isFiltering = computed(() => fileFilter.value.trim().length > 0);

const visibleSourceFiles = computed(() => {
  const base = activeSection.value === 'source' ? sourceFiles.value : docsFiles.value;
  const q = fileFilter.value.trim().toLowerCase();
  if (q) return allFiles.value.filter((f) => f.path.toLowerCase().includes(q));
  if (activeSection.value === 'source' && activeDomain.value !== 'all') {
    return base.filter((f) => {
      const d = classifySourceDomain(f.path, { hasMiniProgramRoot: hasMiniProgramRoot.value });
      return d === activeDomain.value || d === 'config';
    });
  }
  return base;
});

const treeNodes = computed(() => buildWorkspaceFileTree(visibleSourceFiles.value, { compactFolders: true }));
const allDirPaths = computed(() => collectAllDirPaths(treeNodes.value));
const visibleRows = computed(() => flattenVisibleFileTree(treeNodes.value, collapsedDirs.value, isFiltering.value));
const allCollapsed = computed(() => allDirPaths.value.length > 0 && allDirPaths.value.every((p) => collapsedDirs.value.has(p)));

watch(() => props.runDetail?.run.id, (runId) => {
  if (!runId || smartInitRunId.value === runId) return;
  activeDomain.value = 'all';
  if (props.selectedFilePath) activeSection.value = isDocsOrPipelineFile(props.selectedFilePath) ? 'docs' : 'source';
  else activeSection.value = sourceFiles.value.length > 0 ? 'source' : 'docs';
  collapsedDirs.value = computeSmartCollapsedDirs(treeNodes.value, props.selectedFilePath);
  smartInitRunId.value = runId;
}, { immediate: true });

watch(() => props.selectedFilePath, (nextPath) => {
  if (!nextPath) return;
  const targetSection: ExplorerSection = isDocsOrPipelineFile(nextPath) ? 'docs' : 'source';
  if (activeSection.value !== targetSection && !isFiltering.value) activeSection.value = targetSection;
  const ancestors = getAncestorDirPaths(treeNodes.value, nextPath);
  if (!ancestors.size) return;
  const updated = new Set(collapsedDirs.value);
  let changed = false;
  for (const a of ancestors) if (updated.delete(a)) changed = true;
  if (changed) collapsedDirs.value = updated;
});

const selectedBreadcrumbs = computed(() => {
  if (!props.selectedFilePath) return { dirs: [] as string[], name: '' };
  const parts = props.selectedFilePath.replace(/\\/g, '/').split('/').filter(Boolean);
  return { dirs: parts.slice(0, -1), name: parts.at(-1) ?? props.selectedFilePath };
});

const selectedFileMeta = computed(() => {
  if (!props.selectedFilePath) return null;
  const entry = allFiles.value.find((f) => f.path === props.selectedFilePath);
  const name = selectedBreadcrumbs.value.name;
  const dot = name.lastIndexOf('.');
  const ext = dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
  const lang = describeFileLanguage(ext, name);
  const lineCount = props.fileContent ? props.fileContent.split('\n').length : 0;
  return { langLabel: lang.label, lineCount, sizeLabel: entry ? formatFileSize(entry.size) : '' };
});

function toggleDir(dirPath: string) {
  const next = new Set(collapsedDirs.value);
  if (next.has(dirPath)) next.delete(dirPath); else next.add(dirPath);
  collapsedDirs.value = next;
}

function toggleAllDirs() {
  collapsedDirs.value = allCollapsed.value ? new Set() : new Set(allDirPaths.value);
}

function switchSection(sec: ExplorerSection) {
  activeSection.value = sec;
  activeDomain.value = 'all';
}

function downloadCurrentFile() {
  if (!props.fileContent || !selectedBreadcrumbs.value.name) return;
  const blob = new Blob([props.fileContent], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = selectedBreadcrumbs.value.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copySource() {
  if (!props.fileContent) return;
  try {
    await navigator.clipboard.writeText(props.fileContent);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2000);
  } catch { /* ignore clipboard errors */ }
}

function tokenizeLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev?.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };
  for (let i = 0; i < line.length;) {
    const ch = line[i]!;
    const rest = line.slice(i);
    if (rest.startsWith('//') || rest.startsWith('--') || (ch === '#' && (i === 0 || /\s/.test(line[i - 1] ?? '')))) {
      push('comment', rest);
      break;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
      j = Math.min(line.length, j + 1);
      push('string', line.slice(i, j));
      i = j;
      continue;
    }
    const tag = ch === '<' ? rest.match(/^<\/?[A-Za-z][\w:-]*/) : null;
    if (tag) { push('tag', tag[0]); i += tag[0].length; continue; }
    const num = /\d/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line[i - 1] ?? '')) ? rest.match(/^(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)/) : null;
    if (num) { push('number', num[0]); i += num[0].length; continue; }
    const id = /[A-Za-z_$]/.test(ch) ? rest.match(/^[A-Za-z_$][\w$-]*/) : null;
    if (id) { push(KEYWORDS.has(id[0]) ? 'keyword' : 'plain', id[0]); i += id[0].length; continue; }
    push('plain', ch);
    i += 1;
  }
  return tokens;
}

const highlightedLines = computed(() => {
  if (!props.fileContent) return [];
  const raw = props.fileContent.split('\n');
  const hl = raw.length <= 1500;
  return raw.map((line, idx) => ({ no: idx + 1, tokens: hl ? tokenizeLine(line) : [{ kind: 'plain' as TokenKind, text: line }] }));
});
</script>

<template>
  <div class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden bg-[var(--bg-surface)]">
    <aside class="w-full lg:w-[276px] xl:w-[296px] shrink-0 max-h-64 lg:max-h-none lg:h-full ff-hairline-b lg:border-b-0 lg:ff-hairline-r flex flex-col overflow-hidden bg-[var(--bg-surface)]">
      <div class="shrink-0 p-2 space-y-2 ff-hairline-b">
        <div role="tablist" :aria-label="t('文件分类', 'File sections')" class="grid grid-cols-2 p-0.5 rounded-xl bg-black/[0.045] dark:bg-white/[0.06]">
          <button type="button" role="tab" :aria-selected="activeSection === 'source'" class="h-6 rounded-[10px] text-[11px] font-medium tabular-nums transition-colors duration-150 inline-flex items-center justify-center gap-1" :class="activeSection === 'source' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="switchSection('source')">
            <span>{{ t('项目源码', 'Source') }}</span><span class="text-[10px] opacity-60">{{ sourceFiles.length }}</span>
          </button>
          <button type="button" role="tab" :aria-selected="activeSection === 'docs'" class="h-6 rounded-[10px] text-[11px] font-medium tabular-nums transition-colors duration-150 inline-flex items-center justify-center gap-1" :class="activeSection === 'docs' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="switchSection('docs')">
            <span>{{ t('设计与文档', 'Design & Docs') }}</span><span class="text-[10px] opacity-60">{{ docsFiles.length }}</span>
          </button>
        </div>

        <div v-if="activeSection === 'source' && domainChips.length >= 2 && !isFiltering" class="flex flex-wrap gap-1">
          <button type="button" class="h-5 px-2 rounded-md text-[10px] font-medium tabular-nums transition-colors duration-150" :class="activeDomain === 'all' ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]' : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="activeDomain = 'all'">{{ t('全部', 'All') }}</button>
          <button v-for="chip in domainChips" :key="chip.id" type="button" class="h-5 px-2 rounded-md text-[10px] font-medium tabular-nums transition-colors duration-150" :class="activeDomain === chip.id ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]' : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="activeDomain = chip.id">{{ chip.label }} {{ chip.count }}</button>
        </div>

        <div class="flex items-center gap-1.5">
          <div class="relative flex-1 min-w-0">
            <input v-model="fileFilter" type="search" :aria-label="t('筛选工作区文件', 'Filter workspace files')" :placeholder="t('筛选文件名或路径…', 'Filter files or paths…')" class="ff-input !h-7 !py-0 !pl-2.5 !pr-6 !text-[11px]" />
            <button v-if="fileFilter" type="button" :aria-label="t('清空筛选', 'Clear filter')" class="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]" @click="fileFilter = ''">×</button>
          </div>
          <button v-if="allDirPaths.length > 0 && !isFiltering" type="button" class="h-7 px-2 rounded-lg text-[10px] font-medium shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] bg-black/[0.035] dark:bg-white/[0.05] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors duration-150" @click="toggleAllDirs">{{ allCollapsed ? t('展开', 'Expand') : t('折叠', 'Collapse') }}</button>
        </div>
      </div>

      <div v-if="visibleRows.length === 0" class="p-4 text-xs text-[var(--text-muted)] text-center">{{ allFiles.length === 0 ? t('暂无生成文件', 'No generated files yet') : t('无匹配文件', 'No matching files') }}</div>
      <div v-else class="flex-1 min-h-0 overflow-y-auto scroller py-1.5 px-1.5 space-y-px" role="tree" :aria-label="t('工作区文件树', 'Workspace file tree')">
        <template v-for="row in visibleRows" :key="row.key">
          <button v-if="row.kind === 'dir'" type="button" role="treeitem" :aria-expanded="!row.collapsed" class="relative w-full text-left pr-2 py-1 rounded-md text-[11.5px] font-medium text-[var(--text-primary)]/85 hover:text-[var(--text-primary)] hover:bg-black/[0.035] dark:hover:bg-white/[0.045] flex items-center justify-between gap-1.5 transition-colors duration-150" :style="{ paddingLeft: `${8 + row.depth * 13}px` }" @click="toggleDir(row.path)">
            <span v-if="row.depth > 0" aria-hidden="true" class="absolute top-0 bottom-0 w-px bg-black/[0.07] dark:bg-white/[0.08]" :style="{ left: `${10 + (row.depth - 1) * 13}px` }" />
            <span class="inline-flex items-center gap-1.5 min-w-0">
              <span class="text-[9px] text-[var(--text-muted)] shrink-0 transition-transform duration-150" :class="row.collapsed ? '-rotate-90' : ''">▾</span>
              <svg viewBox="0 0 16 16" class="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]/80" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M1.75 4.25A1.25 1.25 0 0 1 3 3h3l1.4 1.6H13a1.25 1.25 0 0 1 1.25 1.25v5.9A1.25 1.25 0 0 1 13 13H3a1.25 1.25 0 0 1-1.25-1.25Z" /></svg>
              <span class="truncate font-mono" :title="row.path">{{ row.name }}</span>
              <span v-if="row.badge" class="px-1.5 py-px rounded text-[9.5px] font-sans font-medium bg-black/[0.045] dark:bg-white/[0.07] text-[var(--text-muted)] shrink-0">{{ row.badge }}</span>
            </span>
            <span class="text-[10px] tabular-nums text-[var(--text-muted)]/60 shrink-0">{{ row.fileCount }}</span>
          </button>

          <button v-else type="button" role="treeitem" :aria-selected="selectedFilePath === row.path && !showLiveApp" class="relative w-full text-left pr-2 py-1 rounded-md text-[11.5px] font-mono flex items-center justify-between gap-2 transition-colors duration-150" :class="selectedFilePath === row.path && !showLiveApp ? 'bg-black/[0.07] dark:bg-white/[0.09] text-[var(--text-primary)] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'" :style="{ paddingLeft: `${18 + row.depth * 13}px` }" @click="emit('update:showLiveApp', false); emit('selectFile', row.path)">
            <span v-if="row.depth > 0" aria-hidden="true" class="absolute top-0 bottom-0 w-px bg-black/[0.07] dark:bg-white/[0.08]" :style="{ left: `${10 + (row.depth - 1) * 13}px` }" />
            <span class="inline-flex items-center gap-1.5 min-w-0">
              <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="describeFileLanguage(row.ext, row.name).dotClass" />
              <span class="truncate" :title="row.path">{{ row.name }}</span>
              <span v-if="row.hint" class="truncate text-[10px] font-sans font-normal text-[var(--text-muted)]/75">{{ row.hint }}</span>
            </span>
            <span class="text-[10px] opacity-60 shrink-0 tabular-nums">{{ formatFileSize(row.size) }}</span>
          </button>
        </template>
      </div>
    </aside>

    <div class="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
      <LiveWebPreviewFrame
        v-if="showLiveApp && !isMobileTerminalPreview && isAppBuilt"
        :live-preview="livePreview"
        :preview-busy="previewBusy"
        :can-write="canWrite"
        @start-preview="emit('startPreview')"
        @stop-preview="emit('stopPreview')"
        @close-inline="emit('update:showLiveApp', false)"
      />
      <template v-else>
      <div v-if="selectedFilePath" class="shrink-0 h-10 px-3 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <nav :aria-label="t('文件路径面包屑', 'File breadcrumb')" class="font-mono text-[11.5px] truncate min-w-0 flex items-center gap-1">
            <template v-for="(seg, sIdx) in selectedBreadcrumbs.dirs" :key="`${seg}-${sIdx}`">
              <span class="text-[var(--text-muted)]/70 hidden sm:inline truncate">{{ seg }}</span>
              <span class="text-[var(--text-muted)]/40 hidden sm:inline">›</span>
            </template>
            <span class="text-[var(--text-primary)] font-semibold truncate" :title="selectedFilePath">{{ selectedBreadcrumbs.name }}</span>
          </nav>
          <span v-if="selectedFileMeta" class="hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
            {{ selectedFileMeta.langLabel }}<template v-if="selectedFileMeta.lineCount"> · {{ selectedFileMeta.lineCount }} {{ t('行', 'lines') }}</template><template v-if="selectedFileMeta.sizeLabel"> · {{ selectedFileMeta.sizeLabel }}</template>
          </span>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <button v-if="!isMobileTerminalPreview && isAppBuilt" type="button" class="h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 ff-press mr-0.5" :class="livePreview?.active ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'surface-subtle text-[var(--text-primary)]'" @click="emit('update:showLiveApp', true); if (!livePreview?.active && canWrite && !previewBusy) emit('startPreview')">
            <span class="h-1.5 w-1.5 rounded-full" :class="livePreview?.active ? 'bg-emerald-500' : 'bg-blue-500'"></span>
            <span>{{ t('实时成品预览', 'Live App') }}</span>
          </button>
          <template v-if="(isDesignPrototypeFile || isDesignFigmaSvgFile) && runDetail">
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] mr-1">
              <button type="button" class="h-6 px-2 rounded-md text-[11px] font-medium ff-press" :class="previewDesignProto ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="emit('update:previewDesignProto', true)">{{ isDesignPrototypeFile ? t('预览', 'Preview') : t('画板', 'Canvas') }}</button>
              <button type="button" class="h-6 px-2 rounded-md text-[11px] font-medium ff-press" :class="!previewDesignProto ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="emit('update:previewDesignProto', false)">{{ isDesignPrototypeFile ? t('源码', 'Source') : 'SVG' }}</button>
            </div>
            <button type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" :class="isDesignPrototypeFile ? 'hidden sm:inline-flex items-center' : ''" @click="emit('copyFigma', runDetail.run.id)">{{ isDesignPrototypeFile ? 'Figma ⌘V' : t('复制至 Figma', 'Copy to Figma') }}</button>
            <button v-if="canWrite" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('openDesignStudio', isDesignPrototypeFile ? 'prototype' : 'svg')">{{ t('调整', 'Edit') }}</button>
            <a v-if="isDesignPrototypeFile && !isMobileTerminalPreview" :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')" target="_blank" rel="noopener noreferrer" class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost">↗</a>
          </template>
          <template v-else-if="isDesignTokensFile && projectId">
            <button v-if="canWrite" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('openDesignStudio', 'tokens')">{{ t('编辑 Tokens', 'Edit Tokens') }}</button>
            <a :href="api.projectDesignArtifactUrl(projectId, selectedFilePath === '.pipeline/design-tokens.css' ? 'tokens-css' : 'figma-tokens', { rev: runDetail?.designSpec?.generatedAt ?? '', download: true })" download class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost">{{ t('下载', 'Download') }}</a>
          </template>
          <div v-else-if="isMarkdownFile" class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] mr-1">
            <button type="button" class="h-6 px-2 rounded-md text-[11px] font-medium ff-press" :class="previewMarkdown ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="emit('update:previewMarkdown', true)">{{ t('阅读', 'Preview') }}</button>
            <button type="button" class="h-6 px-2 rounded-md text-[11px] font-medium ff-press" :class="!previewMarkdown ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="emit('update:previewMarkdown', false)">{{ t('原文', 'Raw') }}</button>
          </div>
          <template v-if="fileContent && !((isDesignPrototypeFile || isDesignFigmaSvgFile) && previewDesignProto) && !(isMarkdownFile && previewMarkdown)">
            <button type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost hidden sm:inline-flex items-center" :class="wrapLines ? 'text-[var(--text-primary)] bg-black/[0.05] dark:bg-white/[0.08]' : ''" @click="wrapLines = !wrapLines">{{ t('换行', 'Wrap') }}</button>
            <button type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost hidden sm:inline-flex items-center" @click="downloadCurrentFile">{{ t('下载', 'Download') }}</button>
          </template>
          <button v-if="fileContent && !((isDesignPrototypeFile || isDesignFigmaSvgFile) && previewDesignProto)" type="button" class="h-7 px-2.5 rounded-md text-[11px] font-medium ff-btn-ghost" @click="copySource">{{ copied ? t('✓ 已复制', '✓ Copied') : t('复制', 'Copy') }}</button>
        </div>
      </div>

      <div class="flex-1 min-h-0 overflow-auto scroller flex flex-col">
        <div v-if="fileLoading" class="p-6 text-xs text-[var(--text-muted)]">{{ t('加载文件内容中…', 'Loading file…') }}</div>

        <div v-else-if="isDesignPrototypeFile && previewDesignProto && runDetail" class="flex-1 min-h-[420px] w-full p-4 ff-dot-canvas flex items-center justify-center">
          <div v-if="isMobileTerminalPreview" class="w-full max-w-[390px] h-full max-h-[760px] min-h-[520px] flex flex-col rounded-[28px] overflow-hidden shadow-2xl ring-1 ring-black/15 dark:ring-white/15 bg-zinc-950 p-1.5">
            <div class="shrink-0 flex items-center justify-between px-3.5 py-1.5 text-[10px] text-zinc-300">
              <span class="font-medium">{{ translateTerminalBadge(activeTerminalSpec.shortBadge) }}</span>
              <span v-if="activeTerminalSpec.hasWechatCapsule" class="inline-flex items-center px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[9px] tracking-widest">••• | ◉</span>
              <span v-else class="font-mono text-zinc-500">390 × 760</span>
            </div>
            <iframe :src="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')" :title="t('交互设计原型预览', 'Design prototype preview')" sandbox="allow-scripts" class="flex-1 w-full border-0 bg-white rounded-[22px]"></iframe>
          </div>
          <iframe v-else :src="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')" :title="t('交互设计原型预览', 'Design prototype preview')" sandbox="allow-scripts" class="w-full h-full min-h-[460px] border-0 bg-white rounded-xl shadow-2xl ff-img-outline"></iframe>
        </div>

        <div v-else-if="isDesignFigmaSvgFile && previewDesignProto && runDetail" class="flex-1 p-5 ff-dot-canvas overflow-auto">
          <img :src="api.designFigmaSvgUrl(runDetail.run.id, { rev: runDetail.designSpec?.generatedAt ?? '' })" :alt="t('Figma 分层矢量稿预览', 'Figma vector SVG preview')" loading="lazy" decoding="async" class="block min-w-[820px] w-full rounded-xl bg-zinc-200 ff-img-outline shadow-lg" />
        </div>

        <article v-else-if="fileContent && isMarkdownFile && previewMarkdown" class="max-w-3xl w-full mx-auto px-6 py-6 space-y-2 text-[13px] leading-relaxed">
          <template v-for="(blk, bIdx) in markdownBlocks" :key="bIdx">
            <h1 v-if="blk.kind === 'heading' && blk.level === 1" class="text-lg font-semibold tracking-tight mt-4 mb-2"><MdSpans :spans="blk.spans" /></h1>
            <h2 v-else-if="blk.kind === 'heading' && blk.level === 2" class="text-sm font-semibold mt-5 mb-1.5 pb-1.5 ff-hairline-b"><MdSpans :spans="blk.spans" /></h2>
            <h3 v-else-if="blk.kind === 'heading'" class="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)] mt-3 mb-1"><MdSpans :spans="blk.spans" small-code /></h3>
            <blockquote v-else-if="blk.kind === 'quote'" class="border-l-2 border-black/20 dark:border-white/25 pl-3.5 py-0.5 my-2 text-xs text-[var(--text-muted)]"><MdSpans :spans="blk.spans" small-code /></blockquote>
            <ul v-else-if="blk.kind === 'list'" class="list-disc pl-5 space-y-1 my-1.5 text-[var(--text-primary)]/90"><li v-for="(item, iIdx) in blk.items" :key="iIdx"><MdSpans :spans="item" small-code /></li></ul>
            <pre v-else-if="blk.kind === 'code'" class="rounded-xl p-3.5 bg-zinc-950 text-zinc-100 text-[11px] overflow-x-auto my-2.5 ff-img-outline"><code>{{ blk.code }}</code></pre>
            <p v-else class="text-[var(--text-primary)]/90 my-1.5"><MdSpans :spans="blk.spans" small-code /></p>
          </template>
        </article>

        <div v-else-if="fileContent" class="flex-1 min-h-0 overflow-auto scroller bg-[var(--bg-canvas)]/55 font-mono text-[12px] leading-[1.65] py-3">
          <table class="w-full border-collapse">
            <tbody>
              <tr v-for="ln in highlightedLines" :key="ln.no" class="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]">
                <td class="w-12 pr-3 pl-3 text-right select-none text-[11px] text-[var(--text-muted)]/50 tabular-nums align-top ff-hairline-r sticky left-0 bg-[var(--bg-canvas)]">{{ ln.no }}</td>
                <td class="pl-3.5 pr-4 align-top" :class="wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'"><span v-for="(tok, tIdx) in ln.tokens" :key="tIdx" :class="TOKEN_CLASS[tok.kind]">{{ tok.text }}</span><template v-if="ln.tokens.length === 0">&nbsp;</template></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else class="flex-1 grid place-items-center p-8 text-xs text-[var(--text-muted)]">{{ t('从左侧文件树选择文件以查看源码或预览（敏感凭据已自动脱敏）', 'Select a file from the tree to view source or preview (secrets redacted).') }}</div>
      </div>
      </template>
    </div>
  </div>
</template>
