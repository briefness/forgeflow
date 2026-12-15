<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TerminalProfileSpec } from '../../../src/core/profiles/terminal-standards.js';
import type { RunDetail } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import type { MarkdownBlock } from '../lib/markdown.js';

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
  activeTerminalSpec: TerminalProfileSpec;
  markdownBlocks: MarkdownBlock[];
}>();

const emit = defineEmits<{
  selectFile: [filePath: string];
  'update:previewDesignProto': [value: boolean];
  'update:previewMarkdown': [value: boolean];
  copyFigma: [runId: string];
  openDesignStudio: [tab: 'prototype' | 'svg' | 'tokens'];
}>();

const fileFilter = ref('');
const collapsedDirs = ref<Set<string>>(new Set());
const copied = ref(false);

interface FileGroup {
  dir: string;
  files: Array<{ path: string; name: string; size: number; ext: string }>;
}

const groupedFiles = computed<FileGroup[]>(() => {
  const list = props.runDetail?.workspaceFiles ?? [];
  const q = fileFilter.value.trim().toLowerCase();
  const filtered = q ? list.filter((f) => f.path.toLowerCase().includes(q)) : list;
  const map = new Map<string, FileGroup['files']>();
  for (const f of filtered) {
    const slash = f.path.lastIndexOf('/');
    const dir = slash === -1 ? '/' : f.path.slice(0, slash);
    const name = slash === -1 ? f.path : f.path.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    const ext = dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
    const bucket = map.get(dir) ?? [];
    bucket.push({ path: f.path, name, size: f.size, ext });
    map.set(dir, bucket);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => {
      if (a === '.pipeline') return -1;
      if (b === '.pipeline') return 1;
      if (a === '/') return -1;
      if (b === '/') return 1;
      return a.localeCompare(b);
    })
    .map(([dir, files]) => ({
      dir,
      files: files.sort((a, b) => a.name.localeCompare(b.name)),
    }));
});

function toggleDir(dir: string) {
  const next = new Set(collapsedDirs.value);
  if (next.has(dir)) next.delete(dir);
  else next.add(dir);
  collapsedDirs.value = next;
}

function extDotClass(ext: string): string {
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'bg-blue-500';
    case 'js':
    case 'mjs':
    case 'jsx':
      return 'bg-amber-400';
    case 'vue':
    case 'html':
      return 'bg-emerald-500';
    case 'css':
    case 'scss':
      return 'bg-sky-400';
    case 'json':
    case 'yaml':
    case 'yml':
      return 'bg-orange-400';
    case 'sql':
      return 'bg-purple-400';
    case 'md':
      return 'bg-zinc-400';
    case 'svg':
      return 'bg-pink-400';
    default:
      return 'bg-zinc-500/60';
  }
}

async function copySource() {
  if (!props.fileContent) return;
  try {
    await navigator.clipboard.writeText(props.fileContent);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    // ignore clipboard errors in restricted contexts
  }
}

type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number' | 'tag';
interface CodeToken {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set([
  'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'async', 'await',
  'return', 'if', 'else', 'for', 'of', 'in', 'while', 'switch', 'case', 'break', 'continue',
  'try', 'catch', 'finally', 'throw', 'new', 'class', 'extends', 'interface', 'type', 'enum',
  'public', 'private', 'readonly', 'true', 'false', 'null', 'undefined', 'void', 'typeof',
  'SELECT', 'FROM', 'WHERE', 'CREATE', 'TABLE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'INDEX',
  'PRIMARY', 'KEY', 'NOT', 'NULL', 'DEFAULT', 'REFERENCES', 'FOREIGN', 'ALTER', 'ADD',
]);

function tokenizeLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let i = 0;
  const n = line.length;
  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  while (i < n) {
    const ch = line[i]!;
    const two = line.slice(i, i + 2);
    // Single-line comment
    if (two === '//' || two === '--' || (ch === '#' && (i === 0 || /\s/.test(line[i - 1] ?? '')))) {
      push('comment', line.slice(i));
      break;
    }
    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < n && line[j] !== ch) {
        if (line[j] === '\\') j += 2;
        else j += 1;
      }
      j = Math.min(n, j + 1);
      push('string', line.slice(i, j));
      i = j;
      continue;
    }
    // HTML / Vue / SVG tags
    if (ch === '<' && /^<\/?[A-Za-z][\w:-]*/.test(line.slice(i))) {
      const m = line.slice(i).match(/^<\/?[A-Za-z][\w:-]*/);
      if (m) {
        push('tag', m[0]);
        i += m[0].length;
        continue;
      }
    }
    // Numbers
    if (/\d/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line[i - 1] ?? ''))) {
      const m = line.slice(i).match(/^(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)/);
      if (m) {
        push('number', m[0]);
        i += m[0].length;
        continue;
      }
    }
    // Identifiers & keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const m = line.slice(i).match(/^[A-Za-z_$][\w$-]*/);
      if (m) {
        const word = m[0];
        push(KEYWORDS.has(word) ? 'keyword' : 'plain', word);
        i += word.length;
        continue;
      }
    }
    push('plain', ch);
    i += 1;
  }
  return tokens;
}

const highlightedLines = computed(() => {
  if (!props.fileContent) return [];
  const rawLines = props.fileContent.split('\n');
  const shouldHighlight = rawLines.length <= 1500;
  return rawLines.map((line, idx) => ({
    no: idx + 1,
    tokens: shouldHighlight ? tokenizeLine(line) : [{ kind: 'plain' as TokenKind, text: line }],
  }));
});

function tokenClass(kind: TokenKind): string {
  switch (kind) {
    case 'comment':
      return 'text-zinc-400 dark:text-zinc-500 italic';
    case 'string':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'keyword':
      return 'text-purple-700 dark:text-purple-400 font-medium';
    case 'number':
      return 'text-amber-700 dark:text-amber-300';
    case 'tag':
      return 'text-blue-700 dark:text-sky-400';
    default:
      return '';
  }
}
</script>

<template>
  <div class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden bg-[var(--bg-surface)]">
    <!-- Left Collapsible Folder Tree -->
    <aside class="w-full lg:w-[252px] xl:w-[272px] shrink-0 max-h-56 lg:max-h-none lg:h-full ff-hairline-b lg:border-b-0 lg:ff-hairline-r flex flex-col overflow-hidden bg-[var(--bg-surface)]">
      <div class="shrink-0 p-2 ff-hairline-b">
        <input
          v-model="fileFilter"
          type="search"
          aria-label="筛选工作区文件"
          placeholder="筛选文件…"
          class="ff-input !h-7 !py-0 !px-2.5 !text-[11px]"
        />
      </div>

      <div v-if="groupedFiles.length === 0" class="p-4 text-xs text-[var(--text-muted)] text-center">
        {{ (runDetail?.workspaceFiles.length ?? 0) === 0 ? '暂无生成文件' : '无匹配文件' }}
      </div>

      <div v-else class="flex-1 min-h-0 overflow-y-auto scroller p-1.5 space-y-1">
        <div v-for="group in groupedFiles" :key="group.dir" class="space-y-0.5">
          <button
            type="button"
            class="w-full px-2 py-1 rounded-md text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] flex items-center justify-between gap-1.5 transition-colors"
            @click="toggleDir(group.dir)"
          >
            <span class="inline-flex items-center gap-1.5 truncate font-mono">
              <span class="text-[9px] opacity-65 transition-transform" :class="collapsedDirs.has(group.dir) ? '-rotate-90' : ''">▾</span>
              <span class="truncate">{{ group.dir === '/' ? '根目录' : group.dir }}</span>
            </span>
            <span class="text-[10px] tabular-nums opacity-60 shrink-0">{{ group.files.length }}</span>
          </button>

          <ul v-if="!collapsedDirs.has(group.dir)" class="space-y-0.5 pl-2">
            <li v-for="f in group.files" :key="f.path">
              <button
                type="button"
                class="w-full text-left px-2 py-1.5 rounded-md text-xs font-mono flex items-center justify-between gap-2 transition-colors"
                :class="
                  selectedFilePath === f.path
                    ? 'bg-black/[0.07] dark:bg-white/[0.09] text-[var(--text-primary)] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                "
                @click="emit('selectFile', f.path)"
              >
                <span class="inline-flex items-center gap-2 min-w-0">
                  <span class="h-1.5 w-1.5 rounded-full shrink-0" :class="extDotClass(f.ext)"></span>
                  <span class="truncate" :title="f.path">{{ f.name }}</span>
                </span>
                <span class="text-[10px] opacity-60 shrink-0 tabular-nums">
                  {{ (f.size / 1024).toFixed(1) }}K
                </span>
              </button>
            </li>
          </ul>
        </div>
      </div>
    </aside>

    <!-- Right Code / Preview Pane -->
    <div class="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
      <!-- Slim File Header Toolbar -->
      <div
        v-if="selectedFilePath"
        class="shrink-0 h-10 px-3 sm:px-4 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2"
      >
        <span class="font-mono text-xs text-[var(--text-muted)] truncate min-w-0" :title="selectedFilePath">
          {{ selectedFilePath }}
        </span>

        <div class="flex items-center gap-1 shrink-0">
          <!-- Prototype Preview / Source Switch -->
          <template v-if="isDesignPrototypeFile && runDetail">
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] mr-1">
              <button
                type="button"
                class="h-6 px-2 rounded-md text-[11px] font-medium ff-press"
                :class="previewDesignProto ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'"
                @click="emit('update:previewDesignProto', true)"
              >
                预览
              </button>
              <button
                type="button"
                class="h-6 px-2 rounded-md text-[11px] font-medium ff-press"
                :class="!previewDesignProto ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'"
                @click="emit('update:previewDesignProto', false)"
              >
                源码
              </button>
            </div>
            <button type="button" class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost" @click="emit('copyFigma', runDetail.run.id)">
              Figma ⌘V
            </button>
            <button v-if="canWrite" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('openDesignStudio', 'prototype')">
              调整
            </button>
            <a
              :href="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost"
            >
              ↗
            </a>
          </template>

          <!-- Figma SVG Switch -->
          <template v-else-if="isDesignFigmaSvgFile && runDetail">
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] mr-1">
              <button
                type="button"
                class="h-6 px-2 rounded-md text-[11px] font-medium ff-press"
                :class="previewDesignProto ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'"
                @click="emit('update:previewDesignProto', true)"
              >
                画板
              </button>
              <button
                type="button"
                class="h-6 px-2 rounded-md text-[11px] font-medium ff-press"
                :class="!previewDesignProto ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'"
                @click="emit('update:previewDesignProto', false)"
              >
                SVG
              </button>
            </div>
            <button type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('copyFigma', runDetail.run.id)">
              复制至 Figma
            </button>
            <button v-if="canWrite" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('openDesignStudio', 'svg')">
              调整
            </button>
          </template>

          <!-- Design Tokens Actions -->
          <template v-else-if="isDesignTokensFile && projectId">
            <button v-if="canWrite" type="button" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="emit('openDesignStudio', 'tokens')">
              编辑 Tokens
            </button>
            <a
              :href="
                api.projectDesignArtifactUrl(
                  projectId,
                  selectedFilePath === '.pipeline/design-tokens.css' ? 'tokens-css' : 'figma-tokens',
                  { rev: runDetail?.designSpec?.generatedAt ?? '', download: true }
                )
              "
              download
              class="inline-flex items-center h-7 px-2 rounded-md text-[11px] ff-btn-ghost"
            >
              下载
            </a>
          </template>

          <!-- Markdown Preview / Source Switch -->
          <template v-else-if="isMarkdownFile">
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] mr-1">
              <button
                type="button"
                class="h-6 px-2 rounded-md text-[11px] font-medium ff-press"
                :class="previewMarkdown ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'"
                @click="emit('update:previewMarkdown', true)"
              >
                阅读
              </button>
              <button
                type="button"
                class="h-6 px-2 rounded-md text-[11px] font-medium ff-press"
                :class="!previewMarkdown ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'"
                @click="emit('update:previewMarkdown', false)"
              >
                原文
              </button>
            </div>
          </template>

          <!-- 1-Click Copy Source -->
          <button
            v-if="fileContent && !((isDesignPrototypeFile || isDesignFigmaSvgFile) && previewDesignProto)"
            type="button"
            class="h-7 px-2.5 rounded-md text-[11px] font-medium ff-btn-ghost"
            @click="copySource"
          >
            {{ copied ? '✓ 已复制' : '复制' }}
          </button>
        </div>
      </div>

      <!-- Content Viewport -->
      <div class="flex-1 min-h-0 overflow-auto scroller flex flex-col">
        <div v-if="fileLoading" class="p-6 text-xs text-[var(--text-muted)]">加载文件内容中…</div>

        <!-- Prototype Preview -->
        <div
          v-else-if="isDesignPrototypeFile && previewDesignProto && runDetail"
          class="flex-1 min-h-[420px] w-full p-4 ff-dot-canvas flex items-center justify-center"
        >
          <div
            v-if="isMobileTerminalPreview"
            class="w-full max-w-[390px] h-full max-h-[760px] min-h-[520px] flex flex-col rounded-[28px] overflow-hidden shadow-2xl ring-1 ring-black/15 dark:ring-white/15 bg-zinc-950 p-1.5"
          >
            <div class="shrink-0 flex items-center justify-between px-3.5 py-1.5 text-[10px] text-zinc-300">
              <span class="font-medium">{{ activeTerminalSpec.shortBadge }}</span>
              <span v-if="activeTerminalSpec.hasWechatCapsule" class="inline-flex items-center px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[9px] tracking-widest">
                ••• | ◉
              </span>
              <span v-else class="font-mono text-zinc-500">390 × 760</span>
            </div>
            <iframe
              :src="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
              title="交互设计原型预览"
              sandbox="allow-scripts"
              class="flex-1 w-full border-0 bg-white rounded-[22px]"
            ></iframe>
          </div>
          <iframe
            v-else
            :src="api.designPrototypeUrl(runDetail.run.id, null, runDetail.designSpec?.generatedAt ?? '')"
            title="交互设计原型预览"
            sandbox="allow-scripts"
            class="w-full h-full min-h-[460px] border-0 bg-white rounded-xl shadow-2xl ff-img-outline"
          ></iframe>
        </div>

        <!-- Figma SVG Preview -->
        <div
          v-else-if="isDesignFigmaSvgFile && previewDesignProto && runDetail"
          class="flex-1 p-5 ff-dot-canvas overflow-auto"
        >
          <img
            :src="api.designFigmaSvgUrl(runDetail.run.id, { rev: runDetail.designSpec?.generatedAt ?? '' })"
            alt="Figma 分层矢量稿预览"
            loading="lazy"
            decoding="async"
            class="block min-w-[820px] w-full rounded-xl bg-zinc-200 ff-img-outline shadow-lg"
          />
        </div>

        <!-- Markdown Editorial Reader -->
        <article
          v-else-if="fileContent && isMarkdownFile && previewMarkdown"
          class="max-w-3xl w-full mx-auto px-6 py-6 space-y-2 text-[13px] leading-relaxed"
        >
          <template v-for="(blk, bIdx) in markdownBlocks" :key="bIdx">
            <h1 v-if="blk.kind === 'heading' && blk.level === 1" class="text-lg font-semibold tracking-tight mt-4 mb-2">
              <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] text-xs">{{ sp.value }}</code>
                <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                <template v-else>{{ sp.value }}</template>
              </template>
            </h1>
            <h2 v-else-if="blk.kind === 'heading' && blk.level === 2" class="text-sm font-semibold mt-5 mb-1.5 pb-1.5 ff-hairline-b">
              <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] text-xs">{{ sp.value }}</code>
                <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                <template v-else>{{ sp.value }}</template>
              </template>
            </h2>
            <h3 v-else-if="blk.kind === 'heading'" class="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)] mt-3 mb-1">
              <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] text-[11px]">{{ sp.value }}</code>
                <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                <template v-else>{{ sp.value }}</template>
              </template>
            </h3>
            <blockquote v-else-if="blk.kind === 'quote'" class="border-l-2 border-black/20 dark:border-white/25 pl-3.5 py-0.5 my-2 text-xs text-[var(--text-muted)]">
              <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] text-[11px]">{{ sp.value }}</code>
                <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                <template v-else>{{ sp.value }}</template>
              </template>
            </blockquote>
            <ul v-else-if="blk.kind === 'list'" class="list-disc pl-5 space-y-1 my-1.5 text-[var(--text-primary)]/90">
              <li v-for="(item, iIdx) in blk.items" :key="iIdx">
                <template v-for="(sp, sIdx) in item" :key="sIdx">
                  <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] text-[11px]">{{ sp.value }}</code>
                  <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                  <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                  <template v-else>{{ sp.value }}</template>
                </template>
              </li>
            </ul>
            <pre v-else-if="blk.kind === 'code'" class="rounded-xl p-3.5 bg-zinc-950 text-zinc-100 text-[11px] overflow-x-auto my-2.5 ff-img-outline"><code>{{ blk.code }}</code></pre>
            <p v-else class="text-[var(--text-primary)]/90 my-1.5">
              <template v-for="(sp, sIdx) in blk.spans" :key="sIdx">
                <code v-if="sp.kind === 'code'" class="px-1 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] text-[11px]">{{ sp.value }}</code>
                <strong v-else-if="sp.kind === 'strong'">{{ sp.value }}</strong>
                <em v-else-if="sp.kind === 'em'">{{ sp.value }}</em>
                <template v-else>{{ sp.value }}</template>
              </template>
            </p>
          </template>
        </article>

        <!-- Zero-XSS Token Syntax-Highlighted Line-Numbered Code Viewer -->
        <div
          v-else-if="fileContent"
          class="flex-1 min-h-0 overflow-auto scroller bg-[var(--bg-canvas)]/55 font-mono text-[12px] leading-[1.65] py-3"
        >
          <table class="w-full border-collapse">
            <tbody>
              <tr
                v-for="ln in highlightedLines"
                :key="ln.no"
                class="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
              >
                <td class="w-12 pr-3 pl-3 text-right select-none text-[11px] text-[var(--text-muted)]/50 tabular-nums align-top">
                  {{ ln.no }}
                </td>
                <td class="pr-4 whitespace-pre-wrap break-words align-top">
                  <template v-for="(tok, tIdx) in ln.tokens" :key="tIdx">
                    <span :class="tokenClass(tok.kind)">{{ tok.text }}</span>
                  </template>
                  <template v-if="ln.tokens.length === 0">&nbsp;</template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else class="flex-1 grid place-items-center p-8 text-xs text-[var(--text-muted)]">
          从左侧文件树选择文件以查看源码或预览（敏感凭据已自动脱敏）
        </div>
      </div>
    </div>
  </div>
</template>
