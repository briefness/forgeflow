<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  DesignMode,
  DesignReferenceAsset,
  DesignReferenceKind,
  DesignSpec,
  DesignUploadImageInput,
  DesignUploadInput,
} from '../../../src/core/design-system.js';
import type { ProjectRecord } from '../../../src/core/types.js';
import {
  inferTerminalFormFactor,
  isMobileLikeTerminal,
} from '../../../src/core/profiles/terminal-standards.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';

export type DesignStudioTab = 'prototype' | 'svg' | 'tokens' | 'refs';

const props = defineProps<{
  open: boolean;
  project: ProjectRecord | null;
  canWrite: boolean;
  hasBuiltRun?: boolean;
  initialTab?: DesignStudioTab;
}>();

const emit = defineEmits<{
  close: [];
  saved: [
    payload: {
      designMode: DesignMode;
      designSpec: DesignSpec;
      hasDesignPrototype: boolean;
      designRefs: DesignReferenceAsset[];
    },
  ];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);

const loading = ref(false);
const saving = ref(false);
const loadingSource = ref(false);
const dragActive = ref(false);
const activeTab = ref<DesignStudioTab>('prototype');
const showInlinePreview = ref(false);
const previewKind = ref<'prototype' | 'svg'>('prototype');
const defaultPreviewViewport = computed<'desktop' | 'mobile'>(() => {
  const p = props.project;
  if (!p) return 'desktop';
  const ff = inferTerminalFormFactor({
    requirement: p.requirement,
    targetType: p.resolvedProfileId === 'mobile-expo' || p.requestedProfileId === 'mobile-expo' ? 'mobile' : 'web',
    frontendFramework: p.stackPreferences?.frontendFramework,
  });
  return isMobileLikeTerminal(ff) ? 'mobile' : 'desktop';
});
const previewViewport = ref<'desktop' | 'mobile'>(defaultPreviewViewport.value);
watch(defaultPreviewViewport, (next) => {
  previewViewport.value = next;
});
const showDiscardConfirm = ref(false);
const discardBtnRef = ref<HTMLButtonElement | null>(null);
const justSavedAfterBuild = ref(false);

const serverDesignMode = ref<DesignMode>('auto');
const designSpec = ref<DesignSpec | null>(null);
const hasDesignPrototype = ref(false);
const hasFigmaSvg = ref(false);
const hasFigmaTokens = ref(false);
const hasDesignTokensCss = ref(false);
const existingRefs = ref<DesignReferenceAsset[]>([]);

const designMode = ref<DesignMode>('auto');
const referenceKind = ref<DesignReferenceKind>('exact-mockup');
const designNotes = ref('');
const initialNotes = ref('');
const initialReferenceKind = ref<DesignReferenceKind>('exact-mockup');

const prototypeHtml = ref('');
const prototypeFileName = ref<string | null>(null);
const prototypeDirty = ref(false);

const figmaSvg = ref('');
const figmaSvgFileName = ref<string | null>(null);
const figmaSvgDirty = ref(false);

const tokensText = ref('');
const tokensFileName = ref<string | null>(null);
const tokensDirty = ref(false);

const stagedImages = ref<DesignUploadImageInput[]>([]);
const removedRefFilenames = ref<string[]>([]);

const feedbackError = ref<string | null>(null);
const feedbackNotice = ref<string | null>(null);
const figmaCopyStatus = ref<'idle' | 'copying' | 'copied' | 'error'>('idle');

let cleanupDismiss: (() => void) | null = null;

const hasAnyExportable = computed(
  () =>
    hasDesignPrototype.value ||
    hasFigmaSvg.value ||
    hasFigmaTokens.value ||
    hasDesignTokensCss.value
);

const remainingExistingRefsCount = computed(
  () =>
    existingRefs.value.filter((r) => !removedRefFilenames.value.includes(r.filename)).length
);

const designModeBadge = computed(() => {
  const spec = designSpec.value;
  if (!spec) return '待初始化';
  if (spec.authoredBy === 'user-edited') return '已编辑 / 再导入';
  if (spec.mode === 'generate') {
    return spec.authoredBy === 'ai-art-director' ? 'AI 创意主创设计' : '专属交互原型';
  }
  if (spec.mode === 'imported') {
    return spec.referenceKind === 'style-moodboard' ? '已导入风格情绪板' : '已导入精确设计稿';
  }
  if (spec.mode === 'preserve-existing') return '旧项目保持原风格';
  return '纯后端 API';
});

const pendingChangeTags = computed(() => {
  const tags: string[] = [];
  if (prototypeDirty.value && prototypeHtml.value.trim()) {
    tags.push(`HTML 原型${prototypeFileName.value ? ` (${prototypeFileName.value})` : ''}`);
  }
  if (figmaSvgDirty.value && figmaSvg.value.trim()) {
    tags.push(`Figma 矢量稿${figmaSvgFileName.value ? ` (${figmaSvgFileName.value})` : ''}`);
  }
  if (tokensDirty.value && tokensText.value.trim()) {
    tags.push(`Design Tokens${tokensFileName.value ? ` (${tokensFileName.value})` : ''}`);
  }
  if (stagedImages.value.length > 0) {
    tags.push(`新增 ${stagedImages.value.length} 张参考图`);
  }
  if (removedRefFilenames.value.length > 0) {
    tags.push(`移除 ${removedRefFilenames.value.length} 张旧图`);
  }
  if (designNotes.value.trim() !== initialNotes.value.trim()) {
    tags.push('更新设计说明');
  }
  if (designMode.value !== serverDesignMode.value) {
    tags.push(`模式 → ${designMode.value}`);
  }
  if (referenceKind.value !== initialReferenceKind.value) {
    tags.push(
      referenceKind.value === 'style-moodboard' ? '用途 → 情绪板' : '用途 → 精确还原'
    );
  }
  return tags;
});

const hasPendingChanges = computed(() => pendingChangeTags.value.length > 0);

const artifactRev = computed(() => designSpec.value?.generatedAt ?? '');

function resetStagedFields() {
  prototypeHtml.value = '';
  prototypeFileName.value = null;
  prototypeDirty.value = false;
  figmaSvg.value = '';
  figmaSvgFileName.value = null;
  figmaSvgDirty.value = false;
  tokensText.value = '';
  tokensFileName.value = null;
  tokensDirty.value = false;
  stagedImages.value = [];
  removedRefFilenames.value = [];
  feedbackError.value = null;
  feedbackNotice.value = null;
  figmaCopyStatus.value = 'idle';
  showDiscardConfirm.value = false;
  justSavedAfterBuild.value = false;
}

async function loadProjectDesignState() {
  if (!props.project) return;
  loading.value = true;
  feedbackError.value = null;
  try {
    const res = await api.getProjectDesign(props.project.id);
    serverDesignMode.value = res.designMode;
    designMode.value = res.designMode;
    designSpec.value = res.designSpec;
    hasDesignPrototype.value = res.hasDesignPrototype;
    hasFigmaSvg.value = res.hasFigmaSvg;
    hasFigmaTokens.value = res.hasFigmaTokens;
    hasDesignTokensCss.value = res.hasDesignTokensCss;
    existingRefs.value = res.designRefs;
    const notes = res.designSpec?.designNotes ?? '';
    designNotes.value = notes;
    initialNotes.value = notes;
    const kind = res.designSpec?.referenceKind ?? 'exact-mockup';
    referenceKind.value = kind;
    initialReferenceKind.value = kind;
  } catch (err) {
    feedbackError.value = err instanceof Error ? err.message : '读取项目设计稿状态失败';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (dialogRef.value) {
    cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value);
  }
});

onBeforeUnmount(() => {
  cleanupDismiss?.();
});

watch(
  () => props.open,
  async (isOpen) => {
    const dialog = dialogRef.value;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      resetStagedFields();
      showInlinePreview.value = false;
      activeTab.value = props.initialTab ?? 'prototype';
      previewKind.value = props.initialTab === 'svg' ? 'svg' : 'prototype';
      dialog.showModal();
      await loadProjectDesignState();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }
);

function requestCloseDialog() {
  if (hasPendingChanges.value && !saving.value) {
    showDiscardConfirm.value = true;
    requestAnimationFrame(() => discardBtnRef.value?.focus());
    return;
  }
  showDiscardConfirm.value = false;
  dialogRef.value?.close();
}

function forceDiscardAndClose() {
  showDiscardConfirm.value = false;
  resetStagedFields();
  dialogRef.value?.close();
}

function handleCancel(event: Event) {
  if (hasPendingChanges.value && !saving.value) {
    event.preventDefault();
    showDiscardConfirm.value = true;
    requestAnimationFrame(() => discardBtnRef.value?.focus());
  }
}

function handleDialogKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (props.canWrite && hasPendingChanges.value && !saving.value) {
      void handleSave();
    }
  }
}

function handleClose() {
  showDiscardConfirm.value = false;
  if (dialogRef.value) {
    dialogRef.value.returnValue = '';
  }
  emit('close');
}

async function handleCopySvgToFigma() {
  if (!props.project || figmaCopyStatus.value === 'copying') return;
  figmaCopyStatus.value = 'copying';
  feedbackError.value = null;
  try {
    const svg = await api.fetchProjectDesignArtifactText(props.project.id, 'figma-svg');
    await navigator.clipboard.writeText(svg);
    figmaCopyStatus.value = 'copied';
    feedbackNotice.value =
      '已复制分层矢量画板！打开 Figma 按 ⌘V / Ctrl+V 编辑，改完后可 Copy as SVG 或导出 .svg 拖回下方重新导入';
    setTimeout(() => {
      if (figmaCopyStatus.value === 'copied') figmaCopyStatus.value = 'idle';
    }, 4500);
  } catch (err) {
    figmaCopyStatus.value = 'error';
    feedbackError.value =
      err instanceof Error ? err.message : '复制失败，请直接点击导出 .svg 文件拖入 Figma';
  }
}

async function loadCurrentSource(kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css') {
  if (!props.project || loadingSource.value) return;
  loadingSource.value = true;
  feedbackError.value = null;
  try {
    const text = await api.fetchProjectDesignArtifactText(props.project.id, kind, {
      raw: kind === 'prototype',
    });
    if (kind === 'prototype') {
      prototypeHtml.value = text;
      prototypeFileName.value = 'design-prototype.html (当前线上稿)';
      prototypeDirty.value = true;
      activeTab.value = 'prototype';
      feedbackNotice.value = '已载入当前 HTML 原型源码，可直接修改后点击「导入并立即生效」';
    } else if (kind === 'figma-svg') {
      figmaSvg.value = text;
      figmaSvgFileName.value = 'design-figma.svg (当前线上稿)';
      figmaSvgDirty.value = true;
      activeTab.value = 'svg';
      feedbackNotice.value = '已载入当前 Figma 分层 SVG，可直接修改后重新导入';
    } else {
      tokensText.value = text;
      tokensFileName.value =
        kind === 'figma-tokens'
          ? 'design-tokens.figma.json (当前线上稿)'
          : 'design-tokens.css (当前线上稿)';
      tokensDirty.value = true;
      activeTab.value = 'tokens';
      feedbackNotice.value = '已载入当前 Design Tokens，可直接微调配色/圆角/字体后保存生效';
    }
  } catch (err) {
    feedbackError.value = err instanceof Error ? err.message : '当前项目尚未生成该设计稿产物';
  } finally {
    loadingSource.value = false;
  }
}

async function pasteFromClipboard(target: 'prototype' | 'svg' | 'tokens') {
  feedbackError.value = null;
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text) {
      feedbackError.value = '剪贴板内容为空';
      return;
    }
    if (target === 'prototype') {
      prototypeHtml.value = text;
      prototypeFileName.value = '剪贴板粘贴';
      prototypeDirty.value = true;
      feedbackNotice.value = '已从剪贴板载入 HTML 原型内容';
    } else if (target === 'svg') {
      if (!/<svg\b[\s\S]*<\/svg>/i.test(text)) {
        feedbackError.value = '剪贴板中未检测到有效的 <svg>…</svg> 代码（在 Figma 中请右键 Copy/Paste as → Copy as SVG）';
        return;
      }
      figmaSvg.value = text;
      figmaSvgFileName.value = 'Figma 剪贴板 SVG';
      figmaSvgDirty.value = true;
      feedbackNotice.value = '已从剪贴板载入 Figma SVG 矢量稿，点击下方按钮即可生效';
    } else {
      tokensText.value = text;
      tokensFileName.value = '剪贴板粘贴';
      tokensDirty.value = true;
      feedbackNotice.value = '已从剪贴板载入 Design Tokens';
    }
  } catch {
    feedbackError.value = '浏览器未授予剪贴板读取权限，请直接在下方文本框按 ⌘V / Ctrl+V 粘贴';
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`读取文件 ${file.name} 失败`));
    reader.readAsDataURL(file);
  });
}

async function ingestFiles(files: FileList | File[]) {
  feedbackError.value = null;
  feedbackNotice.value = null;
  const list = Array.from(files);
  if (list.length === 0) return;

  const importedKinds: string[] = [];
  for (const file of list) {
    const lower = file.name.toLowerCase();
    const isImage =
      ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      /\.(?:png|jpe?g|webp)$/.test(lower);
    const isHtml = file.type === 'text/html' || /\.(?:html|htm)$/.test(lower);
    const isSvg = file.type === 'image/svg+xml' || lower.endsWith('.svg');
    const isTokens =
      file.type === 'application/json' ||
      file.type === 'text/css' ||
      /\.(?:json|css)$/.test(lower);

    if (file.size > 4 * 1024 * 1024) {
      feedbackError.value = `文件 ${file.name} 超过 4MB 单文件上限`;
      continue;
    }

    if (isHtml) {
      const text = await file.text();
      if (!/<[a-z][\s\S]*>/i.test(text)) {
        feedbackError.value = `文件 ${file.name} 不是有效的 HTML 设计原型`;
        continue;
      }
      prototypeHtml.value = text;
      prototypeFileName.value = file.name;
      prototypeDirty.value = true;
      activeTab.value = 'prototype';
      importedKinds.push(`HTML 原型 (${file.name})`);
    } else if (isSvg) {
      const text = await file.text();
      if (!/<svg\b[\s\S]*<\/svg>/i.test(text)) {
        feedbackError.value = `文件 ${file.name} 不是有效的 SVG 矢量文件`;
        continue;
      }
      figmaSvg.value = text;
      figmaSvgFileName.value = file.name;
      figmaSvgDirty.value = true;
      activeTab.value = 'svg';
      importedKinds.push(`Figma SVG (${file.name})`);
    } else if (isTokens) {
      const text = await file.text();
      if (lower.endsWith('.json')) {
        try {
          JSON.parse(text);
        } catch {
          feedbackError.value = `文件 ${file.name} 不是合法的 JSON 格式`;
          continue;
        }
      }
      tokensText.value = text;
      tokensFileName.value = file.name;
      tokensDirty.value = true;
      activeTab.value = 'tokens';
      importedKinds.push(`Design Tokens (${file.name})`);
    } else if (isImage) {
      if (remainingExistingRefsCount.value + stagedImages.value.length >= 4) {
        feedbackError.value = '最多同时保留 4 张参考图，请先在「参考图与规范说明」中移除旧图后再添加';
        activeTab.value = 'refs';
        continue;
      }
      const dataUrl = await readFileAsDataUrl(file);
      stagedImages.value.push({
        name: file.name,
        label: file.name.replace(/\.[a-z0-9]+$/i, ''),
        dataUrl,
      });
      activeTab.value = 'refs';
      importedKinds.push(`参考图 (${file.name})`);
    } else {
      feedbackError.value = `暂不支持 ${file.name}，支持导入 .html / .svg / .json / .css / PNG / JPG / WebP`;
    }
  }

  if (importedKinds.length > 0) {
    feedbackNotice.value = `已识别待导入文件：${importedKinds.join('、')}，确认后点击「导入并立即生效」`;
  }
}

async function handleFileInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) {
    await ingestFiles(input.files);
  }
  input.value = '';
}

async function handleDrop(event: DragEvent) {
  dragActive.value = false;
  if (!props.canWrite) return;
  const files = event.dataTransfer?.files;
  if (files?.length) {
    await ingestFiles(files);
  }
}

function toggleRemoveExistingRef(filename: string) {
  if (removedRefFilenames.value.includes(filename)) {
    removedRefFilenames.value = removedRefFilenames.value.filter((f) => f !== filename);
  } else {
    removedRefFilenames.value = [...removedRefFilenames.value, filename];
  }
}

function removeStagedImage(index: number) {
  stagedImages.value.splice(index, 1);
}

function clearStagedPrototype() {
  prototypeHtml.value = '';
  prototypeFileName.value = null;
  prototypeDirty.value = false;
}

function clearStagedSvg() {
  figmaSvg.value = '';
  figmaSvgFileName.value = null;
  figmaSvgDirty.value = false;
}

function clearStagedTokens() {
  tokensText.value = '';
  tokensFileName.value = null;
  tokensDirty.value = false;
}

async function handleSave() {
  if (!props.project || !props.canWrite || saving.value || !hasPendingChanges.value) return;
  feedbackError.value = null;
  feedbackNotice.value = null;

  const payload: DesignUploadInput = {};
  if (designMode.value !== serverDesignMode.value) {
    payload.designMode = designMode.value;
  }
  if (referenceKind.value !== initialReferenceKind.value) {
    payload.referenceKind = referenceKind.value;
  }
  if (designNotes.value.trim() !== initialNotes.value.trim()) {
    payload.designNotes = designNotes.value.trim() || null;
  }
  if (prototypeDirty.value && prototypeHtml.value.trim()) {
    payload.prototypeHtml = prototypeHtml.value;
  }
  if (figmaSvgDirty.value && figmaSvg.value.trim()) {
    payload.figmaSvg = figmaSvg.value;
  }
  if (tokensDirty.value && tokensText.value.trim()) {
    const rawTokens = tokensText.value.trim();
    if (rawTokens.startsWith('{')) {
      try {
        JSON.parse(rawTokens);
      } catch {
        feedbackError.value = 'Design Tokens JSON 语法有误，请检查后重试';
        activeTab.value = 'tokens';
        return;
      }
    }
    payload.designTokensJson = rawTokens;
  }
  if (removedRefFilenames.value.length > 0) {
    payload.removeImageFilenames = [...removedRefFilenames.value];
  }
  if (stagedImages.value.length > 0) {
    payload.images = [...stagedImages.value];
  }

  saving.value = true;
  try {
    const updated = await api.updateProjectDesign(props.project.id, payload);
    serverDesignMode.value = updated.designMode;
    designMode.value = updated.designMode;
    designSpec.value = updated.designSpec;
    hasDesignPrototype.value = updated.hasDesignPrototype;
    hasFigmaSvg.value = updated.hasFigmaSvg;
    hasFigmaTokens.value = updated.hasFigmaTokens;
    hasDesignTokensCss.value = updated.hasDesignTokensCss;
    existingRefs.value = updated.designRefs;
    const notes = updated.designSpec.designNotes ?? '';
    designNotes.value = notes;
    initialNotes.value = notes;
    referenceKind.value = updated.designSpec.referenceKind;
    initialReferenceKind.value = updated.designSpec.referenceKind;
    resetStagedFields();
    justSavedAfterBuild.value = Boolean(props.hasBuiltRun);
    feedbackNotice.value = updated.designSpec.summary;
    emit('saved', {
      designMode: updated.designMode,
      designSpec: updated.designSpec,
      hasDesignPrototype: updated.hasDesignPrototype,
      designRefs: updated.designRefs,
    });
  } catch (err) {
    feedbackError.value = err instanceof Error ? err.message : '导入设计稿失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <dialog
    ref="dialogRef"
    class="ff-modal ff-modal-wide"
    :closedby="hasPendingChanges ? 'none' : 'any'"
    aria-labelledby="design-studio-title"
    @cancel="handleCancel"
    @close="handleClose"
    @keydown="handleDialogKeydown"
  >
    <div class="flex items-start justify-between gap-3 px-6 pt-5 pb-4 ff-hairline-b">
      <div class="min-w-0 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <h1 id="design-studio-title" class="text-lg font-semibold tracking-tight">
            设计稿工作台 · 随时导出 / 编辑 / 再导入
          </h1>
          <span
            class="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
          >
            {{ designModeBadge }}
          </span>
        </div>
        <p class="text-xs text-[var(--text-muted)]">
          {{ project?.name }} · 随时导出 HTML 原型 / Figma 分层 SVG / Variables JSON，外部精修后直接拖回或粘贴即可无缝覆盖生效（支持 ⌘S 快捷保存）
        </p>
      </div>
      <button
        type="button"
        aria-label="关闭设计稿工作台"
        class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10 active:scale-[0.96] transition-[transform,background-color] duration-150"
        @click="requestCloseDialog"
      >
        ✕
      </button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-4">
      <div v-if="loading" class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]">
        正在读取当前项目设计稿资产...
      </div>

      <template v-else-if="project">
        <!-- Section 1: Export Anytime Strip -->
        <section class="rounded-2xl p-4 surface-subtle space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-semibold">1. 随时导出当前设计稿</div>
            <span v-if="designSpec?.generatedAt" class="text-[11px] text-[var(--text-muted)] tabular-nums">
              最近同步：{{ new Date(designSpec.generatedAt).toLocaleString() }}
            </span>
          </div>

          <div v-if="hasAnyExportable" class="flex flex-wrap items-center gap-2">
            <button
              v-if="hasDesignPrototype || hasFigmaSvg"
              type="button"
              class="h-8 px-3 rounded-xl text-xs font-semibold active:scale-[0.96] transition-[transform,background-color,color] duration-150"
              :class="
                showInlinePreview
                  ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900'
                  : 'bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10'
              "
              @click="
                showInlinePreview = !showInlinePreview;
                if (showInlinePreview && !hasDesignPrototype && hasFigmaSvg) previewKind = 'svg';
              "
            >
              {{ showInlinePreview ? '收起内嵌预览' : '展开实时预览' }}
            </button>
            <a
              v-if="hasDesignPrototype"
              :href="api.projectDesignArtifactUrl(project.id, 'prototype', { rev: artifactRev })"
              target="_blank"
              rel="noopener noreferrer"
              class="h-8 px-3 rounded-lg text-xs font-medium ff-btn-primary inline-flex items-center"
            >
              新窗口预览 ↗
            </a>
            <a
              v-if="hasDesignPrototype"
              :href="api.projectDesignArtifactUrl(project.id, 'prototype', { rev: artifactRev, download: true })"
              download
              class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 active:scale-[0.96] transition-[transform,background-color] duration-150 inline-flex items-center"
            >
              下载 HTML 原型 (.html)
            </a>
            <button
              v-if="hasFigmaSvg"
              type="button"
              :disabled="figmaCopyStatus === 'copying'"
              class="h-8 px-3 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press"
              @click="handleCopySvgToFigma"
            >
              {{
                figmaCopyStatus === 'copied'
                  ? '✓ 已复制（切到 Figma 按 ⌘V）'
                  : figmaCopyStatus === 'copying'
                    ? '生成中...'
                    : '复制至 Figma (⌘V)'
              }}
            </button>
            <a
              v-if="hasFigmaSvg"
              :href="api.projectDesignArtifactUrl(project.id, 'figma-svg', { rev: artifactRev, download: true })"
              download
              class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 active:scale-[0.96] transition-[transform,background-color] duration-150 inline-flex items-center"
            >
              导出 Figma (.svg)
            </a>
            <a
              v-if="hasFigmaTokens"
              :href="api.projectDesignArtifactUrl(project.id, 'figma-tokens', { rev: artifactRev, download: true })"
              download
              class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 active:scale-[0.96] transition-[transform,background-color] duration-150 inline-flex items-center"
            >
              导出 Variables (.json)
            </a>
            <a
              v-if="hasDesignTokensCss"
              :href="api.projectDesignArtifactUrl(project.id, 'tokens-css', { rev: artifactRev, download: true })"
              download
              class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 active:scale-[0.96] transition-[transform,background-color] duration-150 inline-flex items-center"
            >
              导出 Tokens (.css)
            </a>
          </div>
          <p v-else class="text-xs text-[var(--text-muted)]">
            当前项目尚未生成设计稿产物；你现在就可以直接在下方导入自己的设计稿，或在 S2 生成后随时导出精修再导入。
          </p>

          <!-- Collapsible Live Preview of Current Saved Design Draft -->
          <div
            v-if="showInlinePreview && (hasDesignPrototype || hasFigmaSvg)"
            class="rounded-xl p-2.5 bg-[var(--surface)] ring-1 ring-slate-500/15 space-y-2"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <button
                  v-if="hasDesignPrototype"
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium transition-[background-color,color] duration-150"
                  :class="previewKind === 'prototype' ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'"
                  @click="previewKind = 'prototype'"
                >
                  交互原型预览
                </button>
                <button
                  v-if="hasFigmaSvg"
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium transition-[background-color,color] duration-150"
                  :class="previewKind === 'svg' ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'"
                  @click="previewKind = 'svg'"
                >
                  Figma 矢量画板
                </button>
              </div>
              <div v-if="previewKind === 'prototype' && hasDesignPrototype" class="flex items-center gap-1">
                <button
                  type="button"
                  class="h-7 px-2 rounded-lg text-[11px] font-medium transition-[background-color,color] duration-150"
                  :class="previewViewport === 'desktop' ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'"
                  @click="previewViewport = 'desktop'"
                >
                  Desktop
                </button>
                <button
                  type="button"
                  class="h-7 px-2 rounded-lg text-[11px] font-medium transition-[background-color,color] duration-150"
                  :class="previewViewport === 'mobile' ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'"
                  @click="previewViewport = 'mobile'"
                >
                  Mobile
                </button>
              </div>
            </div>
            <div
              v-if="previewKind === 'prototype' && hasDesignPrototype"
              class="flex justify-center bg-slate-950/5 dark:bg-black/25 rounded-lg p-2"
            >
              <iframe
                :src="api.projectDesignArtifactUrl(project.id, 'prototype', { rev: artifactRev })"
                title="当前保存的交互设计原型预览"
                sandbox="allow-scripts"
                class="rounded-lg bg-white ff-img-outline"
                :class="previewViewport === 'mobile' ? 'w-[390px] h-[360px]' : 'w-full h-[360px]'"
              ></iframe>
            </div>
            <div v-else-if="hasFigmaSvg" class="overflow-x-auto rounded-lg bg-slate-950/5 dark:bg-black/25 p-2">
              <img
                :src="api.projectDesignArtifactUrl(project.id, 'figma-svg', { rev: artifactRev })"
                alt="当前 Figma 分层矢量画板预览"
                loading="lazy"
                decoding="async"
                class="min-w-[760px] w-full rounded-lg bg-slate-200 ff-img-outline"
              />
            </div>
          </div>

          <div
            v-if="designSpec?.tokens"
            class="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[var(--text-muted)]"
          >
            <span>当前色板与圆角：</span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--surface)] ring-1 ring-slate-500/15 font-mono">
              <span class="w-2.5 h-2.5 rounded-full ring-1 ring-black/15" :style="{ backgroundColor: designSpec.tokens.primaryColor }"></span>
              Primary {{ designSpec.tokens.primaryColor }}
            </span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--surface)] ring-1 ring-slate-500/15 font-mono">
              <span class="w-2.5 h-2.5 rounded-full ring-1 ring-black/15" :style="{ backgroundColor: designSpec.tokens.accentColor }"></span>
              Accent {{ designSpec.tokens.accentColor }}
            </span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--surface)] ring-1 ring-slate-500/15 font-mono">
              <span class="w-2.5 h-2.5 rounded-full ring-1 ring-black/15" :style="{ backgroundColor: designSpec.tokens.backgroundColor }"></span>
              BG {{ designSpec.tokens.backgroundColor }}
            </span>
            <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--surface)] ring-1 ring-slate-500/15 font-mono">
              Radius {{ designSpec.tokens.borderRadius }}
            </span>
          </div>
        </section>

        <!-- Feedback Banners -->
        <div
          v-if="feedbackError"
          role="alert"
          class="rounded-xl px-3.5 py-2.5 text-xs bg-rose-500/12 text-rose-700 dark:text-rose-300 ring-1 ring-rose-500/30"
        >
          {{ feedbackError }}
        </div>
        <div
          v-if="feedbackNotice"
          role="status"
          aria-live="polite"
          class="rounded-xl px-3.5 py-2.5 text-xs bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/30 space-y-1"
        >
          <div>{{ feedbackNotice }}</div>
          <div v-if="justSavedAfterBuild" class="text-[11px] opacity-90">
            提示：预览与导出已即时更新；如需将本次设计稿改动同步至已构建的正式应用代码，关闭工作台后点击「+ 迭代变更」或重新运行即可。
          </div>
        </div>

        <!-- Section 2: Edit & Re-Import -->
        <section v-if="canWrite" class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-semibold">2. 拖入 / 选择文件或在线调整后重新导入</div>
            <span class="text-[11px] text-[var(--text-muted)]">
              支持同时拖入 .html / .svg / .json / .css / PNG / JPG / WebP（单文件 ≤ 4MB）
            </span>
          </div>

          <!-- Unified Multi-Format Dropzone -->
          <div
            role="button"
            tabindex="0"
            aria-label="拖入或选择本地设计稿文件"
            class="rounded-2xl border-2 border-dashed p-4 text-center transition-[border-color,background-color] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            :class="
              dragActive
                ? 'border-blue-500 bg-blue-500/10'
                : 'border-slate-500/25 hover:border-blue-500/50 surface-subtle'
            "
            @dragover.prevent="dragActive = true"
            @dragleave.prevent="dragActive = false"
            @drop.prevent="handleDrop"
            @click="fileInputRef?.click()"
            @keydown.enter.prevent="fileInputRef?.click()"
            @keydown.space.prevent="fileInputRef?.click()"
          >
            <input
              ref="fileInputRef"
              type="file"
              accept=".html,.htm,.svg,.json,.css,image/png,image/jpeg,image/webp"
              multiple
              class="sr-only"
              @change="handleFileInputChange"
            />
            <div class="text-xs font-semibold">
              将修改后的设计稿拖到此处，或点击选择本地文件
            </div>
            <div class="text-[11px] text-[var(--text-muted)] mt-1">
              自动识别：交互原型 (.html) · Figma 分层稿 (.svg) · Variables / CSS Tokens (.json / .css) · 视觉参考图 (PNG/JPG/WebP)
            </div>
          </div>

          <!-- Editor Tabs -->
          <div class="flex flex-wrap items-center gap-1.5 ff-hairline-b pb-2.5">
            <button
              v-for="tab in [
                { id: 'prototype', label: 'HTML 交互原型', dirty: prototypeDirty && Boolean(prototypeHtml.trim()) },
                { id: 'svg', label: 'Figma 分层稿 (.svg)', dirty: figmaSvgDirty && Boolean(figmaSvg.trim()) },
                { id: 'tokens', label: 'Variables / Tokens', dirty: tokensDirty && Boolean(tokensText.trim()) },
                {
                  id: 'refs',
                  label: `参考图与说明 (${remainingExistingRefsCount + stagedImages.length})`,
                  dirty:
                    stagedImages.length > 0 ||
                    removedRefFilenames.length > 0 ||
                    designNotes.trim() !== initialNotes.trim() ||
                    designMode !== serverDesignMode,
                },
              ]"
              :key="tab.id"
              type="button"
              class="h-8 px-3 rounded-xl text-xs font-medium tabular-nums inline-flex items-center gap-1.5 active:scale-[0.96] transition-[transform,background-color,color] duration-150"
              :class="
                activeTab === tab.id
                  ? 'ff-btn-primary'
                  : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              "
              @click="activeTab = tab.id as DesignStudioTab"
            >
              <span>{{ tab.label }}</span>
              <span
                v-if="tab.dirty"
                class="h-1.5 w-1.5 rounded-full"
                :class="activeTab === tab.id ? 'bg-amber-300' : 'bg-blue-500'"
                aria-label="有待导入改动"
              ></span>
            </button>
          </div>

          <!-- Tab: HTML Prototype -->
          <div v-if="activeTab === 'prototype'" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-[11px] text-[var(--text-muted)]">
                {{
                  prototypeFileName
                    ? `待导入来源：${prototypeFileName}`
                    : '可拖入导出的 .html 原型文件，或直接载入当前线上原型在线编辑'
                }}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  v-if="hasDesignPrototype"
                  type="button"
                  :disabled="loadingSource"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="loadCurrentSource('prototype')"
                >
                  {{ loadingSource ? '载入中...' : '载入当前原型源码' }}
                </button>
                <button
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="pasteFromClipboard('prototype')"
                >
                  粘贴剪贴板 HTML
                </button>
                <button
                  v-if="prototypeDirty"
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10"
                  @click="clearStagedPrototype"
                >
                  撤销待导入
                </button>
              </div>
            </div>
            <textarea
              v-model="prototypeHtml"
              rows="8"
              spellcheck="false"
              placeholder="在此粘贴或编辑修改后的 HTML 交互原型源码（<!doctype html>...），保存后将自动去重注入脚本并同步更新预览与 CSS 变量"
              class="ff-input text-xs font-mono leading-relaxed resize-y"
              @input="prototypeDirty = prototypeHtml.trim().length > 0"
            ></textarea>
          </div>

          <!-- Tab: Figma SVG -->
          <div v-else-if="activeTab === 'svg'" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-[11px] text-[var(--text-muted)]">
                {{
                  figmaSvgFileName
                    ? `待导入来源：${figmaSvgFileName}`
                    : '在 Figma 修改画板后，可右键 Copy as SVG 粘贴到此处，或导出 .svg 拖入上方'
                }}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  v-if="hasFigmaSvg"
                  type="button"
                  :disabled="loadingSource"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="loadCurrentSource('figma-svg')"
                >
                  {{ loadingSource ? '载入中...' : '载入当前 Figma SVG' }}
                </button>
                <button
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="pasteFromClipboard('svg')"
                >
                  从 Figma 剪贴板粘贴
                </button>
                <button
                  v-if="figmaSvgDirty"
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10"
                  @click="clearStagedSvg"
                >
                  撤销待导入
                </button>
              </div>
            </div>
            <textarea
              v-model="figmaSvg"
              rows="8"
              spellcheck="false"
              placeholder="粘贴从 Figma 导出的 <svg xmlns=&quot;http://www.w3.org/2000/svg&quot; ...>…</svg> 代码（自动安全清洗脚本标签，保留全部矢量分组与文字）"
              class="ff-input text-xs font-mono leading-relaxed resize-y"
              @input="figmaSvgDirty = figmaSvg.trim().length > 0"
            ></textarea>
          </div>

          <!-- Tab: Design Tokens / Figma Variables -->
          <div v-else-if="activeTab === 'tokens'" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-[11px] text-[var(--text-muted)]">
                {{
                  tokensFileName
                    ? `待导入来源：${tokensFileName}`
                    : '支持 W3C DTCG Figma Variables (.json)、扁平 JSON 或 :root CSS 变量，保存后实时更新原型与 DESIGN.md'
                }}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  v-if="hasFigmaTokens"
                  type="button"
                  :disabled="loadingSource"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="loadCurrentSource('figma-tokens')"
                >
                  载入当前 Variables (.json)
                </button>
                <button
                  v-if="hasDesignTokensCss"
                  type="button"
                  :disabled="loadingSource"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="loadCurrentSource('tokens-css')"
                >
                  载入当前 Tokens (.css)
                </button>
                <button
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15"
                  @click="pasteFromClipboard('tokens')"
                >
                  粘贴剪贴板
                </button>
                <button
                  v-if="tokensDirty"
                  type="button"
                  class="h-7 px-2.5 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10"
                  @click="clearStagedTokens"
                >
                  撤销待导入
                </button>
              </div>
            </div>
            <textarea
              v-model="tokensText"
              rows="8"
              spellcheck="false"
              placeholder='例如：{ "color": { "primary": { "$value": "#0f766e" } }, "radius": { "outer": { "$value": "12px" } } } 或 :root { --ff-color-primary: #0f766e; }'
              class="ff-input text-xs font-mono leading-relaxed resize-y"
              @input="tokensDirty = tokensText.trim().length > 0"
            ></textarea>
          </div>

          <!-- Tab: Reference Images & Design Notes -->
          <div v-else class="space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="studio-design-mode" class="block text-xs font-medium mb-1">UI 设计策略</label>
                <select id="studio-design-mode" v-model="designMode" class="ff-input text-xs">
                  <option value="auto">智能自动（新项目出原型 / 旧项目保原风）</option>
                  <option value="generate">生成并维护交互原型</option>
                  <option value="imported">严格对齐导入的设计稿基线</option>
                  <option value="preserve-existing">旧项目保持现有风格</option>
                </select>
              </div>
              <div>
                <label for="studio-ref-kind" class="block text-xs font-medium mb-1">参考图用途</label>
                <select id="studio-ref-kind" v-model="referenceKind" class="ff-input text-xs">
                  <option value="exact-mockup">精确设计稿（按图还原布局、层级与配色）</option>
                  <option value="style-moodboard">风格情绪板（仅提取配色、字距与留白气质）</option>
                </select>
              </div>
            </div>

            <div v-if="existingRefs.length > 0" class="space-y-1.5">
              <div class="text-[11px] font-medium text-[var(--text-muted)]">
                当前已保存的参考图（{{ remainingExistingRefsCount }}/{{ existingRefs.length }} 张保留）：
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div
                  v-for="refImg in existingRefs"
                  :key="refImg.filename"
                  class="rounded-xl overflow-hidden transition-[opacity] duration-150 ff-img-outline"
                  :class="
                    removedRefFilenames.includes(refImg.filename)
                      ? 'ring-2 ring-rose-500/50 opacity-50'
                      : ''
                  "
                >
                  <img
                    :src="api.projectDesignRefUrl(project.id, refImg.filename)"
                    :alt="refImg.label"
                    loading="lazy"
                    decoding="async"
                    class="w-full h-20 object-cover bg-slate-900/5"
                  />
                  <div class="px-2 py-1 flex items-center justify-between gap-1 text-[11px] surface-subtle">
                    <span class="truncate">{{ refImg.label }}</span>
                    <button
                      type="button"
                      class="shrink-0 font-medium"
                      :class="
                        removedRefFilenames.includes(refImg.filename)
                          ? 'text-blue-600 dark:text-blue-300'
                          : 'text-rose-600 dark:text-rose-300'
                      "
                      @click="toggleRemoveExistingRef(refImg.filename)"
                    >
                      {{ removedRefFilenames.includes(refImg.filename) ? '撤销' : '移除' }}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="stagedImages.length > 0" class="space-y-1.5">
              <div class="text-[11px] font-medium text-blue-600 dark:text-blue-300">
                待新增导入的参考图（{{ stagedImages.length }} 张）：
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div
                  v-for="(img, idx) in stagedImages"
                  :key="`${img.name}-${idx}`"
                  class="relative rounded-xl overflow-hidden ring-1 ring-blue-500/40"
                >
                  <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-20 object-cover" />
                  <button
                    type="button"
                    aria-label="移除待导入参考图"
                    class="absolute top-1 right-1 h-5 w-5 rounded-full bg-slate-900/80 text-white text-[10px] flex items-center justify-center"
                    @click="removeStagedImage(idx)"
                  >
                    ✕
                  </button>
                  <div class="px-2 py-1 text-[11px] truncate surface-subtle">
                    {{ img.label || img.name }}
                  </div>
                </div>
              </div>
            </div>

            <div>
              <label for="studio-design-notes" class="block text-xs font-medium mb-1">
                设计规范 / 风格补充说明（支持贴 https:// 参考站链接）
              </label>
              <textarea
                id="studio-design-notes"
                v-model="designNotes"
                rows="3"
                placeholder="例如：采用新导入的 Figma 首页稿布局，保留顶部命令栏与右侧抽屉详情，主按钮使用 #0F766E"
                class="ff-input text-xs resize-y"
              ></textarea>
            </div>
          </div>
        </section>

        <div v-else class="surface-subtle rounded-2xl p-4 text-xs text-[var(--text-muted)]">
          当前账号为只读（viewer）角色，可随时预览和导出设计稿；如需编辑与重新导入，请切换到 developer 或 admin 角色。
        </div>
      </template>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 px-6 py-4 ff-hairline-t">
      <div class="text-xs text-[var(--text-muted)] min-w-0 flex-1">
        <template v-if="showDiscardConfirm">
          <span id="design-studio-discard-msg" class="font-medium text-amber-700 dark:text-amber-300">
            有未保存的设计稿改动，确定放弃并关闭吗？
          </span>
        </template>
        <template v-else-if="canWrite && hasPendingChanges">
          <span class="font-medium text-blue-600 dark:text-blue-300">待应用变更：</span>
          <span>{{ pendingChangeTags.join(' · ') }}</span>
        </template>
        <template v-else-if="canWrite">
          导出精修后拖回上方区域，或点「载入当前源码」直接调整
        </template>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button
          v-if="showDiscardConfirm"
          ref="discardBtnRef"
          type="button"
          aria-describedby="design-studio-discard-msg"
          class="h-10 px-4 rounded-xl text-sm font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 active:scale-[0.96] transition-[transform,background-color] duration-150"
          @click="forceDiscardAndClose"
        >
          放弃改动
        </button>
        <button
          type="button"
          class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:bg-slate-500/15 active:scale-[0.96] transition-[transform,background-color] duration-150"
          @click="showDiscardConfirm ? (showDiscardConfirm = false) : requestCloseDialog()"
        >
          {{ showDiscardConfirm ? '继续编辑' : '关闭' }}
        </button>
        <button
          v-if="canWrite"
          type="button"
          :disabled="saving || !hasPendingChanges"
          class="h-10 px-5 rounded-xl text-sm font-medium ff-btn-primary disabled:opacity-50"
          @click="handleSave"
        >
          {{ saving ? '导入生效中...' : '导入并立即生效' }}
        </button>
      </div>
    </div>
  </dialog>
</template>
