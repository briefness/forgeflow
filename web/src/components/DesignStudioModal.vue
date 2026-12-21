<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { DesignMode, DesignReferenceAsset, DesignReferenceKind, DesignSpec, DesignUploadImageInput, DesignUploadInput } from '../../../src/core/design-system.js';
import type { ProjectRecord } from '../../../src/core/types.js';
import { inferTerminalFormFactor, isMobileLikeTerminal } from '../../../src/core/profiles/terminal-standards.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';
import { formatLocaleDateTime, t } from '../i18n/index.js';

export type DesignStudioTab = 'prototype' | 'figma-bridge' | 'svg' | 'tokens' | 'refs';

const props = defineProps<{ open: boolean; project: ProjectRecord | null; canWrite: boolean; hasBuiltRun?: boolean; initialTab?: DesignStudioTab }>();
const emit = defineEmits<{ close: []; saved: [payload: { designMode: DesignMode; designSpec: DesignSpec; hasDesignPrototype: boolean; designRefs: DesignReferenceAsset[] }] }>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const discardBtnRef = ref<HTMLButtonElement | null>(null);
const loading = ref(false), saving = ref(false), loadingSource = ref(false), dragActive = ref(false);
const activeTab = ref<DesignStudioTab>('prototype'), showInlinePreview = ref(false), previewKind = ref<'prototype' | 'svg'>('prototype');
const showDiscardConfirm = ref(false), justSavedAfterBuild = ref(false);

const serverDesignMode = ref<DesignMode>('auto'), designMode = ref<DesignMode>('auto');
const designSpec = ref<DesignSpec | null>(null);
const hasDesignPrototype = ref(false), hasFigmaSvg = ref(false), hasFigmaTokens = ref(false), hasDesignTokensCss = ref(false);
const existingRefs = ref<DesignReferenceAsset[]>([]);
const referenceKind = ref<DesignReferenceKind>('exact-mockup'), initialReferenceKind = ref<DesignReferenceKind>('exact-mockup');
const designNotes = ref(''), initialNotes = ref('');
const prototypeHtml = ref(''), prototypeFileName = ref<string | null>(null), prototypeDirty = ref(false);
const figmaSceneJson = ref(''), figmaSceneFileName = ref<string | null>(null), figmaSceneDirty = ref(false);
const figmaShareUrl = ref(''), figmaAccessToken = ref(''), figmaUrlImporting = ref(false);
const figmaSceneCopyStatus = ref<'idle' | 'copying' | 'copied' | 'error'>('idle');
const figmaSvg = ref(''), figmaSvgFileName = ref<string | null>(null), figmaSvgDirty = ref(false);
const tokensText = ref(''), tokensFileName = ref<string | null>(null), tokensDirty = ref(false);
const stagedImages = ref<DesignUploadImageInput[]>([]), removedRefFilenames = ref<string[]>([]);
const feedbackError = ref<string | null>(null), feedbackNotice = ref<string | null>(null);
const figmaCopyStatus = ref<'idle' | 'copying' | 'copied' | 'error'>('idle');

const defaultPreviewViewport = computed<'desktop' | 'mobile'>(() => {
  const p = props.project;
  if (!p) return 'desktop';
  return isMobileLikeTerminal(inferTerminalFormFactor({
    requirement: p.requirement,
    targetType: p.resolvedProfileId === 'mobile-expo' || p.requestedProfileId === 'mobile-expo' ? 'mobile' : 'web',
    frontendFramework: p.stackPreferences?.frontendFramework,
  })) ? 'mobile' : 'desktop';
});
const previewViewport = ref<'desktop' | 'mobile'>(defaultPreviewViewport.value);
watch(defaultPreviewViewport, (v) => { previewViewport.value = v; });

let cleanupDismiss: (() => void) | null = null;
onMounted(() => { if (dialogRef.value) cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value); });
onBeforeUnmount(() => cleanupDismiss?.());

const hasAnyExportable = computed(() => hasDesignPrototype.value || hasFigmaSvg.value || hasFigmaTokens.value || hasDesignTokensCss.value);
const remainingExistingRefsCount = computed(() => existingRefs.value.filter((r) => !removedRefFilenames.value.includes(r.filename)).length);
const artifactRev = computed(() => designSpec.value?.generatedAt ?? '');

const designModeBadge = computed(() => {
  const s = designSpec.value;
  if (!s) return t('待初始化', 'Uninitialized');
  if (s.authoredBy === 'user-edited') return t('已编辑 / 再导入', 'Edited / Re-imported');
  if (s.mode === 'generate') return s.authoredBy === 'ai-art-director' ? t('AI 创意主创设计', 'AI Creative Design') : t('专属交互原型', 'Interactive Prototype');
  if (s.mode === 'imported') return s.referenceKind === 'style-moodboard' ? t('已导入风格情绪板', 'Imported Moodboard') : t('已导入精确设计稿', 'Imported Mockup');
  return s.mode === 'preserve-existing' ? t('旧项目保持原风格', 'Preserved Style') : t('纯后端 API', 'API Only');
});

const pendingChangeTags = computed(() => [
  prototypeDirty.value && prototypeHtml.value.trim() ? `${t('HTML 原型', 'HTML Prototype')}${prototypeFileName.value ? ` (${prototypeFileName.value})` : ''}` : '',
  figmaSceneDirty.value && figmaSceneJson.value.trim() ? `${t('Figma 1:1 场景包', 'Figma 1:1 Scene')}${figmaSceneFileName.value ? ` (${figmaSceneFileName.value})` : ''}` : '',
  figmaSvgDirty.value && figmaSvg.value.trim() ? `${t('Figma 矢量稿', 'Figma SVG')}${figmaSvgFileName.value ? ` (${figmaSvgFileName.value})` : ''}` : '',
  tokensDirty.value && tokensText.value.trim() ? `Design Tokens${tokensFileName.value ? ` (${tokensFileName.value})` : ''}` : '',
  stagedImages.value.length ? t(`新增 ${stagedImages.value.length} 张参考图`, `+${stagedImages.value.length} image(s)`) : '',
  removedRefFilenames.value.length ? t(`移除 ${removedRefFilenames.value.length} 张旧图`, `-${removedRefFilenames.value.length} image(s)`) : '',
  designNotes.value.trim() !== initialNotes.value.trim() ? t('更新设计说明', 'Updated notes') : '',
  designMode.value !== serverDesignMode.value ? `${t('模式', 'Mode')} → ${designMode.value}` : '',
  referenceKind.value !== initialReferenceKind.value ? (referenceKind.value === 'style-moodboard' ? t('用途 → 情绪板', 'Usage → Moodboard') : t('用途 → 精确还原', 'Usage → Exact')) : '',
].filter(Boolean));
const hasPendingChanges = computed(() => pendingChangeTags.value.length > 0);

const editorTabs = computed(() => [
  { id: 'prototype' as const, label: t('HTML 交互原型', 'HTML Prototype'), dirty: prototypeDirty.value && Boolean(prototypeHtml.value.trim()) },
  { id: 'figma-bridge' as const, label: t('Figma 1:1 双向桥接', 'Figma 1:1 Bridge'), dirty: figmaSceneDirty.value && Boolean(figmaSceneJson.value.trim()) },
  { id: 'svg' as const, label: t('Figma 分层稿 (.svg)', 'Figma Layers (.svg)'), dirty: figmaSvgDirty.value && Boolean(figmaSvg.value.trim()) },
  { id: 'tokens' as const, label: 'Variables / Tokens', dirty: tokensDirty.value && Boolean(tokensText.value.trim()) },
  { id: 'refs' as const, label: `${t('参考图与说明', 'References')} (${remainingExistingRefsCount.value + stagedImages.value.length})`, dirty: stagedImages.value.length > 0 || removedRefFilenames.value.length > 0 || designNotes.value.trim() !== initialNotes.value.trim() || designMode.value !== serverDesignMode.value },
]);

function applyServerState(res: { designMode: DesignMode; designSpec: DesignSpec | null; hasDesignPrototype: boolean; hasFigmaSvg: boolean; hasFigmaTokens: boolean; hasDesignTokensCss: boolean; designRefs: DesignReferenceAsset[] }) {
  serverDesignMode.value = designMode.value = res.designMode;
  designSpec.value = res.designSpec;
  hasDesignPrototype.value = res.hasDesignPrototype; hasFigmaSvg.value = res.hasFigmaSvg;
  hasFigmaTokens.value = res.hasFigmaTokens; hasDesignTokensCss.value = res.hasDesignTokensCss;
  existingRefs.value = res.designRefs;
  designNotes.value = initialNotes.value = res.designSpec?.designNotes ?? '';
  referenceKind.value = initialReferenceKind.value = res.designSpec?.referenceKind ?? 'exact-mockup';
}

function resetStagedFields() {
  prototypeHtml.value = figmaSceneJson.value = figmaSvg.value = tokensText.value = '';
  prototypeFileName.value = figmaSceneFileName.value = figmaSvgFileName.value = tokensFileName.value = feedbackError.value = feedbackNotice.value = null;
  prototypeDirty.value = figmaSceneDirty.value = figmaSvgDirty.value = tokensDirty.value = showDiscardConfirm.value = justSavedAfterBuild.value = false;
  stagedImages.value = []; removedRefFilenames.value = []; figmaCopyStatus.value = 'idle'; figmaSceneCopyStatus.value = 'idle';
}

watch(() => props.open, async (isOpen) => {
  const d = dialogRef.value;
  if (!d) return;
  if (isOpen && !d.open) {
    resetStagedFields(); showInlinePreview.value = false;
    activeTab.value = props.initialTab ?? 'prototype';
    previewKind.value = props.initialTab === 'svg' ? 'svg' : 'prototype';
    d.showModal();
    if (!props.project) return;
    loading.value = true;
    try { applyServerState(await api.getProjectDesign(props.project.id)); }
    catch (err) { feedbackError.value = err instanceof Error ? err.message : t('读取项目设计稿状态失败', 'Failed to load design state'); }
    finally { loading.value = false; }
  } else if (!isOpen && d.open) d.close();
});

function requestCloseDialog() {
  if (hasPendingChanges.value && !saving.value) { showDiscardConfirm.value = true; requestAnimationFrame(() => discardBtnRef.value?.focus()); return; }
  showDiscardConfirm.value = false; dialogRef.value?.close();
}
function forceDiscardAndClose() { showDiscardConfirm.value = false; resetStagedFields(); dialogRef.value?.close(); }
function handleCancel(e: Event) { if (hasPendingChanges.value && !saving.value) { e.preventDefault(); showDiscardConfirm.value = true; requestAnimationFrame(() => discardBtnRef.value?.focus()); } }
function handleDialogKeydown(e: KeyboardEvent) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (props.canWrite && hasPendingChanges.value && !saving.value) void handleSave(); } }
function handleClose() { showDiscardConfirm.value = false; if (dialogRef.value) dialogRef.value.returnValue = ''; emit('close'); }

async function handleCopySvgToFigma() {
  if (!props.project || figmaCopyStatus.value === 'copying') return;
  figmaCopyStatus.value = 'copying'; feedbackError.value = null;
  try {
    await navigator.clipboard.writeText(await api.fetchProjectDesignArtifactText(props.project.id, 'figma-svg', { capture: true }));
    figmaCopyStatus.value = 'copied';
    feedbackNotice.value = t('已实时渲染并复制 1:1 分层矢量稿！切到 Figma 按 ⌘V / Ctrl+V 即可粘贴真实页面图层', 'Rendered & copied 1:1 layered SVG! Paste into Figma with ⌘V / Ctrl+V.');
    setTimeout(() => { if (figmaCopyStatus.value === 'copied') figmaCopyStatus.value = 'idle'; }, 4500);
  } catch (err) { figmaCopyStatus.value = 'error'; feedbackError.value = err instanceof Error ? err.message : t('复制失败，请直接导出 .svg 或 .figma-scene.json', 'Copy failed — export .svg or .figma-scene.json directly.'); }
}

async function handleCopyFigmaSceneJson(includeMobile = false) {
  if (!props.project || figmaSceneCopyStatus.value === 'copying') return;
  figmaSceneCopyStatus.value = 'copying'; feedbackError.value = null;
  try {
    const text = await api.fetchProjectFigmaSceneText(props.project.id, { mobile: includeMobile });
    await navigator.clipboard.writeText(text);
    figmaSceneCopyStatus.value = 'copied';
    feedbackNotice.value = t('已复制 1:1 Figma 场景包 JSON！在 Figma 中打开「ForgeFlow 1:1 Bridge」插件粘贴即可 1:1 还原全部画板与 Variables', 'Copied 1:1 Figma scene JSON! Paste inside the ForgeFlow 1:1 Bridge plugin.');
    setTimeout(() => { if (figmaSceneCopyStatus.value === 'copied') figmaSceneCopyStatus.value = 'idle'; }, 4500);
  } catch (err) {
    figmaSceneCopyStatus.value = 'error';
    feedbackError.value = err instanceof Error ? err.message : t('捕获 1:1 Figma 场景包失败', 'Failed to capture 1:1 Figma scene bundle');
  }
}

async function handleImportFromFigmaUrl() {
  if (!props.project || !props.canWrite || figmaUrlImporting.value) return;
  if (!figmaShareUrl.value.trim() || !figmaAccessToken.value.trim()) {
    feedbackError.value = t('请同时填写 Figma 设计稿链接与 Personal Access Token', 'Enter both the Figma file URL and Personal Access Token');
    return;
  }
  figmaUrlImporting.value = true; feedbackError.value = feedbackNotice.value = null;
  try {
    const updated = await api.importFigmaUrl(props.project.id, { figmaUrl: figmaShareUrl.value.trim(), accessToken: figmaAccessToken.value.trim() });
    applyServerState(updated);
    justSavedAfterBuild.value = Boolean(props.hasBuiltRun);
    feedbackNotice.value = updated.designSpec.summary;
    emit('saved', { designMode: updated.designMode, designSpec: updated.designSpec, hasDesignPrototype: updated.hasDesignPrototype, designRefs: updated.designRefs });
  } catch (err) {
    feedbackError.value = err instanceof Error ? err.message : t('从 Figma 链接拉取 1:1 设计稿失败', 'Failed to import from Figma URL');
  } finally {
    figmaUrlImporting.value = false;
  }
}

async function loadCurrentSource(kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css') {
  if (!props.project || loadingSource.value) return;
  loadingSource.value = true; feedbackError.value = null;
  try {
    const text = await api.fetchProjectDesignArtifactText(props.project.id, kind, { raw: kind === 'prototype' });
    if (kind === 'prototype') { prototypeHtml.value = text; prototypeFileName.value = t('design-prototype.html (当前线上稿)', 'design-prototype.html (Current)'); prototypeDirty.value = true; activeTab.value = 'prototype'; feedbackNotice.value = t('已载入当前 HTML 原型源码，可直接修改后点击「导入并立即生效」', 'Loaded current HTML prototype — edit and click Apply Changes.'); }
    else if (kind === 'figma-svg') { figmaSvg.value = text; figmaSvgFileName.value = t('design-figma.svg (当前线上稿)', 'design-figma.svg (Current)'); figmaSvgDirty.value = true; activeTab.value = 'svg'; feedbackNotice.value = t('已载入当前 Figma 分层 SVG，可直接修改后重新导入', 'Loaded current Figma SVG — edit and click Apply Changes.'); }
    else { tokensText.value = text; tokensFileName.value = kind === 'figma-tokens' ? t('design-tokens.figma.json (当前线上稿)', 'design-tokens.figma.json (Current)') : t('design-tokens.css (当前线上稿)', 'design-tokens.css (Current)'); tokensDirty.value = true; activeTab.value = 'tokens'; feedbackNotice.value = t('已载入当前 Design Tokens，可直接微调配色/圆角/字体后保存生效', 'Loaded current Design Tokens — edit and click Apply Changes.'); }
  } catch (err) { feedbackError.value = err instanceof Error ? err.message : t('当前项目尚未生成该设计稿产物', 'This artifact has not been generated yet'); }
  finally { loadingSource.value = false; }
}

async function pasteFromClipboard(target: 'prototype' | 'svg' | 'tokens') {
  feedbackError.value = null;
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text) { feedbackError.value = t('剪贴板内容为空', 'Clipboard is empty'); return; }
    if (target === 'svg' && !/<svg\b[\s\S]*<\/svg>/i.test(text)) { feedbackError.value = t('剪贴板中未检测到有效的 <svg>…</svg> 代码（在 Figma 中请右键 Copy/Paste as → Copy as SVG）', 'No valid <svg>…</svg> detected in clipboard.'); return; }
    if (target === 'prototype') { prototypeHtml.value = text; prototypeFileName.value = t('剪贴板粘贴', 'Clipboard'); prototypeDirty.value = true; feedbackNotice.value = t('已从剪贴板载入 HTML 原型内容', 'Loaded HTML prototype from clipboard'); }
    else if (target === 'svg') { figmaSvg.value = text; figmaSvgFileName.value = t('Figma 剪贴板 SVG', 'Figma Clipboard SVG'); figmaSvgDirty.value = true; feedbackNotice.value = t('已从剪贴板载入 Figma SVG 矢量稿，点击下方按钮即可生效', 'Loaded Figma SVG from clipboard'); }
    else { tokensText.value = text; tokensFileName.value = t('剪贴板粘贴', 'Clipboard'); tokensDirty.value = true; feedbackNotice.value = t('已从剪贴板载入 Design Tokens', 'Loaded Design Tokens from clipboard'); }
  } catch { feedbackError.value = t('浏览器未授予剪贴板读取权限，请直接在下方文本框按 ⌘V / Ctrl+V 粘贴', 'Clipboard permission denied — paste directly with ⌘V / Ctrl+V.'); }
}

const readAsDataUrl = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader(); r.onload = () => res(String(r.result ?? '')); r.onerror = () => rej(new Error(t(`读取文件 ${file.name} 失败`, `Failed to read ${file.name}`))); r.readAsDataURL(file);
});

async function ingestFiles(files: FileList | File[]) {
  feedbackError.value = feedbackNotice.value = null;
  const imported: string[] = [];
  for (const file of Array.from(files)) {
    const lower = file.name.toLowerCase();
    if (file.size > 4 * 1024 * 1024) { feedbackError.value = t(`文件 ${file.name} 超过 4MB 单文件上限`, `${file.name} exceeds 4MB limit`); continue; }
    if (file.type === 'text/html' || /\.(?:html|htm)$/.test(lower)) {
      const text = await file.text();
      if (!/<[a-z][\s\S]*>/i.test(text)) { feedbackError.value = t(`文件 ${file.name} 不是有效的 HTML 设计原型`, `${file.name} is not a valid HTML prototype`); continue; }
      prototypeHtml.value = text; prototypeFileName.value = file.name; prototypeDirty.value = true; activeTab.value = 'prototype'; imported.push(`${t('HTML 原型', 'HTML Prototype')} (${file.name})`);
    } else if (file.type === 'image/svg+xml' || lower.endsWith('.svg')) {
      const text = await file.text();
      if (!/<svg\b[\s\S]*<\/svg>/i.test(text)) { feedbackError.value = t(`文件 ${file.name} 不是有效的 SVG 矢量文件`, `${file.name} is not a valid SVG file`); continue; }
      figmaSvg.value = text; figmaSvgFileName.value = file.name; figmaSvgDirty.value = true; activeTab.value = 'svg'; imported.push(`Figma SVG (${file.name})`);
    } else if (file.type === 'application/json' || file.type === 'text/css' || /\.(?:json|css)$/.test(lower)) {
      const text = await file.text();
      if (lower.endsWith('.json')) {
        let parsedJson: Record<string, unknown> | null = null;
        try { parsedJson = JSON.parse(text) as Record<string, unknown>; } catch { feedbackError.value = t(`文件 ${file.name} 不是合法的 JSON 格式`, `${file.name} is not valid JSON`); continue; }
        if (parsedJson && (parsedJson.generator === 'forgeflow-figma-bridge' || Array.isArray(parsedJson.artboards))) {
          figmaSceneJson.value = text; figmaSceneFileName.value = file.name; figmaSceneDirty.value = true; activeTab.value = 'figma-bridge';
          imported.push(`${t('Figma 1:1 场景包', 'Figma 1:1 Scene')} (${file.name})`);
          continue;
        }
      }
      tokensText.value = text; tokensFileName.value = file.name; tokensDirty.value = true; activeTab.value = 'tokens'; imported.push(`Design Tokens (${file.name})`);
    } else if (['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || /\.(?:png|jpe?g|webp)$/.test(lower)) {
      if (remainingExistingRefsCount.value + stagedImages.value.length >= 4) { feedbackError.value = t('最多同时保留 4 张参考图，请先移除旧图后再添加', 'Maximum 4 reference images allowed'); activeTab.value = 'refs'; continue; }
      stagedImages.value.push({ name: file.name, label: file.name.replace(/\.[a-z0-9]+$/i, ''), dataUrl: await readAsDataUrl(file) });
      activeTab.value = 'refs'; imported.push(`${t('参考图', 'Image')} (${file.name})`);
    } else { feedbackError.value = t(`暂不支持 ${file.name}，支持导入 .html / .svg / .json / .css / PNG / JPG / WebP`, `Unsupported file ${file.name}. Use .html, .svg, .json, .css, PNG, JPG, or WebP.`); }
  }
  if (imported.length) feedbackNotice.value = t(`已识别待导入文件：${imported.join('、')}，确认后点击「导入并立即生效」`, `Ready to import: ${imported.join(', ')}. Click Apply Changes.`);
}

async function handleFileInputChange(e: Event) { const inp = e.target as HTMLInputElement; if (inp.files?.length) await ingestFiles(inp.files); inp.value = ''; }
async function handleDrop(e: DragEvent) { dragActive.value = false; if (props.canWrite && e.dataTransfer?.files?.length) await ingestFiles(e.dataTransfer.files); }
function toggleRemoveExistingRef(fn: string) { removedRefFilenames.value = removedRefFilenames.value.includes(fn) ? removedRefFilenames.value.filter((f) => f !== fn) : [...removedRefFilenames.value, fn]; }

async function handleSave() {
  if (!props.project || !props.canWrite || saving.value || !hasPendingChanges.value) return;
  feedbackError.value = feedbackNotice.value = null;
  const payload: DesignUploadInput = {};
  if (designMode.value !== serverDesignMode.value) payload.designMode = designMode.value;
  if (referenceKind.value !== initialReferenceKind.value) payload.referenceKind = referenceKind.value;
  if (designNotes.value.trim() !== initialNotes.value.trim()) payload.designNotes = designNotes.value.trim() || null;
  if (prototypeDirty.value && prototypeHtml.value.trim()) payload.prototypeHtml = prototypeHtml.value;
  if (figmaSceneDirty.value && figmaSceneJson.value.trim()) {
    try { JSON.parse(figmaSceneJson.value.trim()); } catch { feedbackError.value = t('Figma 1:1 场景包 JSON 语法有误，请检查后重试', 'Invalid Figma scene JSON syntax'); activeTab.value = 'figma-bridge'; return; }
    payload.figmaSceneJson = figmaSceneJson.value.trim();
  }
  if (figmaSvgDirty.value && figmaSvg.value.trim()) payload.figmaSvg = figmaSvg.value;
  if (tokensDirty.value && tokensText.value.trim()) {
    const raw = tokensText.value.trim();
    if (raw.startsWith('{')) { try { JSON.parse(raw); } catch { feedbackError.value = t('Design Tokens JSON 语法有误，请检查后重试', 'Invalid Design Tokens JSON syntax'); activeTab.value = 'tokens'; return; } }
    payload.designTokensJson = raw;
  }
  if (removedRefFilenames.value.length) payload.removeImageFilenames = [...removedRefFilenames.value];
  if (stagedImages.value.length) payload.images = [...stagedImages.value];

  saving.value = true;
  try {
    const updated = await api.updateProjectDesign(props.project.id, payload);
    applyServerState(updated); resetStagedFields();
    justSavedAfterBuild.value = Boolean(props.hasBuiltRun);
    feedbackNotice.value = updated.designSpec.summary;
    emit('saved', { designMode: updated.designMode, designSpec: updated.designSpec, hasDesignPrototype: updated.hasDesignPrototype, designRefs: updated.designRefs });
  } catch (err) { feedbackError.value = err instanceof Error ? err.message : t('导入设计稿失败', 'Failed to apply design changes'); }
  finally { saving.value = false; }
}
</script>

<template>
  <dialog ref="dialogRef" class="ff-modal ff-modal-wide" :closedby="hasPendingChanges ? 'none' : 'any'" aria-labelledby="design-studio-title" @cancel="handleCancel" @close="handleClose" @keydown="handleDialogKeydown">
    <div class="flex items-start justify-between gap-3 px-6 pt-5 pb-4 ff-hairline-b">
      <div class="min-w-0 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <h1 id="design-studio-title" class="text-lg font-semibold tracking-tight">{{ t('设计稿工作台 · 随时导出 / 编辑 / 再导入', 'Design Studio · Export / Edit / Re-import') }}</h1>
          <span class="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">{{ designModeBadge }}</span>
        </div>
        <p class="text-xs text-[var(--text-muted)]">{{ project?.name }} · {{ t('随时导出 HTML 原型 / Figma 分层 SVG / Variables JSON，外部精修后直接拖回或粘贴即可无缝覆盖生效（支持 ⌘S 快捷保存）', 'Export HTML prototype, Figma SVG layers, or Variables JSON — edit externally and drop/paste back anytime (⌘S to save).') }}</p>
      </div>
      <button type="button" :aria-label="t('关闭设计稿工作台', 'Close Design Studio')" class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10 ff-press" @click="requestCloseDialog">✕</button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-4">
      <div v-if="loading" class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]">{{ t('正在读取当前项目设计稿资产...', 'Loading design assets...') }}</div>
      <template v-else-if="project">
        <section class="rounded-2xl p-4 surface-subtle space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-semibold">{{ t('1. 随时导出当前设计稿', '1. Export Current Design') }}</div>
            <span v-if="designSpec?.generatedAt" class="text-[11px] text-[var(--text-muted)] tabular-nums">{{ t('最近同步：', 'Synced: ') }}{{ formatLocaleDateTime(designSpec.generatedAt) }}</span>
          </div>
          <div v-if="hasAnyExportable" class="flex flex-wrap items-center gap-2">
            <button v-if="hasDesignPrototype || hasFigmaSvg" type="button" class="h-8 px-3 rounded-xl text-xs font-semibold ff-press" :class="showInlinePreview ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900' : 'bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10'" @click="showInlinePreview = !showInlinePreview; if (showInlinePreview && !hasDesignPrototype && hasFigmaSvg) previewKind = 'svg'">{{ showInlinePreview ? t('收起内嵌预览', 'Hide Preview') : t('展开实时预览', 'Live Preview') }}</button>
            <a v-if="hasDesignPrototype && defaultPreviewViewport !== 'mobile'" :href="api.projectDesignArtifactUrl(project.id, 'prototype', { rev: artifactRev })" target="_blank" rel="noopener noreferrer" class="h-8 px-3 rounded-lg text-xs font-medium ff-btn-primary inline-flex items-center">{{ t('新窗口预览 ↗', 'Open Preview ↗') }}</a>
            <a v-if="hasDesignPrototype" :href="api.projectDesignArtifactUrl(project.id, 'prototype', { rev: artifactRev, download: true })" download class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 ff-press inline-flex items-center">{{ t('下载 HTML 原型 (.html)', 'Download HTML (.html)') }}</a>
            <button v-if="hasDesignPrototype || hasFigmaSvg" type="button" :disabled="figmaCopyStatus === 'copying'" class="h-8 px-3 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press" @click="handleCopySvgToFigma">{{ figmaCopyStatus === 'copied' ? t('✓ 已复制 1:1（去 Figma 按 ⌘V）', '✓ Copied 1:1 (⌘V in Figma)') : figmaCopyStatus === 'copying' ? t('1:1 渲染捕获中...', 'Capturing 1:1...') : t('复制 1:1 到 Figma (⌘V)', 'Copy 1:1 to Figma (⌘V)') }}</button>
            <a v-if="hasDesignPrototype" :href="api.projectFigmaSceneUrl(project.id, { download: true, mobile: true, rev: artifactRev })" download class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 ff-press inline-flex items-center">{{ t('导出 1:1 场景包 (.json)', 'Export Scene (.json)') }}</a>
            <a :href="api.figmaPluginDownloadUrl()" download class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-indigo-500/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/10 ff-press inline-flex items-center">{{ t('下载 Figma 1:1 插件', 'Figma 1:1 Plugin') }}</a>
            <a v-if="hasFigmaSvg" :href="api.projectDesignArtifactUrl(project.id, 'figma-svg', { rev: artifactRev, download: true, capture: true })" download class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 ff-press inline-flex items-center">{{ t('导出 1:1 SVG', 'Export SVG') }}</a>
            <a v-if="hasFigmaTokens" :href="api.projectDesignArtifactUrl(project.id, 'figma-tokens', { rev: artifactRev, download: true })" download class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 ff-press inline-flex items-center">{{ t('导出 Variables (.json)', 'Variables (.json)') }}</a>
            <a v-if="hasDesignTokensCss" :href="api.projectDesignArtifactUrl(project.id, 'tokens-css', { rev: artifactRev, download: true })" download class="h-8 px-3 rounded-xl text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 ff-press inline-flex items-center">{{ t('导出 Tokens (.css)', 'Tokens (.css)') }}</a>
          </div>
          <p v-else class="text-xs text-[var(--text-muted)]">{{ t('当前项目尚未生成设计稿产物；你现在就可以直接在下方导入自己的设计稿，或在 S2 生成后随时导出精修再导入。', 'No design artifacts yet. Import your own files below, or wait for Stage S2 to generate them.') }}</p>

          <div v-if="showInlinePreview && (hasDesignPrototype || hasFigmaSvg)" class="rounded-xl p-2.5 bg-[var(--surface)] ring-1 ring-slate-500/15 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <button v-if="hasDesignPrototype" type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium" :class="previewKind === 'prototype' ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'" @click="previewKind = 'prototype'">{{ t('交互原型预览', 'Prototype Preview') }}</button>
                <button v-if="hasFigmaSvg" type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium" :class="previewKind === 'svg' ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'" @click="previewKind = 'svg'">{{ t('Figma 矢量画板', 'Figma Vector SVG') }}</button>
              </div>
              <div v-if="previewKind === 'prototype' && hasDesignPrototype && defaultPreviewViewport !== 'mobile'" class="flex items-center gap-1">
                <button v-for="vp in (['desktop', 'mobile'] as const)" :key="vp" type="button" class="h-7 px-2 rounded-lg text-[11px] font-medium" :class="previewViewport === vp ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)]'" @click="previewViewport = vp">{{ vp === 'desktop' ? 'Desktop' : 'Mobile' }}</button>
              </div>
              <span v-else-if="previewKind === 'prototype' && hasDesignPrototype" class="text-[11px] font-mono text-[var(--text-muted)]">{{ t('移动端 390px 预览', 'Mobile 390px Preview') }}</span>
            </div>
            <div v-if="previewKind === 'prototype' && hasDesignPrototype" class="flex justify-center bg-slate-950/5 dark:bg-black/25 rounded-lg p-2">
              <iframe :src="api.projectDesignArtifactUrl(project.id, 'prototype', { rev: artifactRev })" :title="t('当前保存的交互设计原型预览', 'Saved prototype preview')" sandbox="allow-scripts" class="rounded-lg bg-white ff-img-outline" :class="previewViewport === 'mobile' ? 'w-[390px] h-[360px]' : 'w-full h-[360px]'"></iframe>
            </div>
            <div v-else-if="hasFigmaSvg" class="overflow-x-auto rounded-lg bg-slate-950/5 dark:bg-black/25 p-2">
              <img :src="api.projectDesignArtifactUrl(project.id, 'figma-svg', { rev: artifactRev })" :alt="t('当前 Figma 分层矢量画板预览', 'Figma SVG preview')" loading="lazy" decoding="async" class="min-w-[760px] w-full rounded-lg bg-slate-200 ff-img-outline" />
            </div>
          </div>

          <div v-if="designSpec?.tokens" class="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[var(--text-muted)]">
            <span>{{ t('当前色板与圆角：', 'Active Tokens:') }}</span>
            <span v-for="sw in [['Primary', designSpec.tokens.primaryColor], ['Accent', designSpec.tokens.accentColor], ['BG', designSpec.tokens.backgroundColor]]" :key="sw[0]" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--surface)] ring-1 ring-slate-500/15 font-mono">
              <span class="w-2.5 h-2.5 rounded-full ring-1 ring-black/15" :style="{ backgroundColor: sw[1] }"></span>{{ sw[0] }} {{ sw[1] }}
            </span>
            <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--surface)] ring-1 ring-slate-500/15 font-mono">Radius {{ designSpec.tokens.borderRadius }}</span>
          </div>
        </section>

        <div v-if="feedbackError" role="alert" class="rounded-xl px-3.5 py-2.5 text-xs bg-rose-500/12 text-rose-700 dark:text-rose-300 ring-1 ring-rose-500/30">{{ feedbackError }}</div>
        <div v-if="feedbackNotice" role="status" aria-live="polite" class="rounded-xl px-3.5 py-2.5 text-xs bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/30 space-y-1">
          <div>{{ feedbackNotice }}</div>
          <div v-if="justSavedAfterBuild" class="text-[11px] opacity-90">{{ t('提示：预览与导出已即时更新；如需将本次设计稿改动同步至已构建的正式应用代码，关闭工作台后点击「+ 迭代变更」或重新运行即可。', 'Preview and exports updated. To sync into built app code, click "+ Iterate" or re-run.') }}</div>
        </div>

        <section v-if="canWrite" class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-semibold">{{ t('2. 拖入 / 选择文件或在线调整后重新导入', '2. Drop Files or Edit & Re-import') }}</div>
            <span class="text-[11px] text-[var(--text-muted)]">{{ t('支持同时拖入 .html / .svg / .json / .css / PNG / JPG / WebP（单文件 ≤ 4MB）', 'Supports .html / .svg / .json / .css / PNG / JPG / WebP (≤4MB each)') }}</span>
          </div>
          <div role="button" tabindex="0" :aria-label="t('拖入或选择本地设计稿文件', 'Drop or choose design files')" class="rounded-2xl border-2 border-dashed p-4 text-center transition-[border-color,background-color] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]" :class="dragActive ? 'border-blue-500 bg-blue-500/10' : 'border-slate-500/25 hover:border-blue-500/50 surface-subtle'" @dragover.prevent="dragActive = true" @dragleave.prevent="dragActive = false" @drop.prevent="handleDrop" @click="fileInputRef?.click()" @keydown.enter.prevent="fileInputRef?.click()" @keydown.space.prevent="fileInputRef?.click()">
            <input ref="fileInputRef" type="file" accept=".html,.htm,.svg,.json,.css,image/png,image/jpeg,image/webp" multiple class="sr-only" @change="handleFileInputChange" />
            <div class="text-xs font-semibold">{{ t('将修改后的设计稿拖到此处，或点击选择本地文件', 'Drop updated design files here, or click to browse') }}</div>
            <div class="text-[11px] text-[var(--text-muted)] mt-1">{{ t('自动识别：交互原型 (.html) · Figma 分层稿 (.svg) · Variables / CSS Tokens (.json / .css) · 视觉参考图 (PNG/JPG/WebP)', 'Auto-detects .html prototype, .svg Figma layers, .json/.css tokens, and reference images.') }}</div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5 ff-hairline-b pb-2.5">
            <button v-for="tab in editorTabs" :key="tab.id" type="button" class="h-8 px-3 rounded-xl text-xs font-medium tabular-nums inline-flex items-center gap-1.5 ff-press" :class="activeTab === tab.id ? 'ff-btn-primary' : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="activeTab = tab.id">
              <span>{{ tab.label }}</span>
              <span v-if="tab.dirty" class="h-1.5 w-1.5 rounded-full" :class="activeTab === tab.id ? 'bg-amber-300' : 'bg-blue-500'" :aria-label="t('有待导入改动', 'Unsaved changes')"></span>
            </button>
          </div>

          <div v-if="activeTab === 'prototype'" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-[11px] text-[var(--text-muted)]">{{ prototypeFileName ? `${t('待导入来源：', 'Source: ')}${prototypeFileName}` : t('可拖入导出的 .html 原型文件，或直接载入当前线上原型在线编辑', 'Drop an edited .html file or load the active prototype below.') }}</div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button v-if="hasDesignPrototype" type="button" :disabled="loadingSource" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="loadCurrentSource('prototype')">{{ loadingSource ? t('载入中...', 'Loading...') : t('载入当前原型源码', 'Load Current') }}</button>
                <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="pasteFromClipboard('prototype')">{{ t('粘贴剪贴板 HTML', 'Paste HTML') }}</button>
                <button v-if="prototypeDirty" type="button" class="h-7 px-2.5 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10" @click="prototypeHtml = ''; prototypeFileName = null; prototypeDirty = false">{{ t('撤销待导入', 'Discard') }}</button>
              </div>
            </div>
            <textarea v-model="prototypeHtml" rows="8" spellcheck="false" :placeholder="t('在此粘贴或编辑修改后的 HTML 交互原型源码（<!doctype html>...），保存后将自动去重注入脚本并同步更新预览与 CSS 变量', 'Paste or edit HTML prototype source (<!doctype html>...). Preview and tokens sync automatically on save.')" class="ff-input text-xs font-mono leading-relaxed resize-y" @input="prototypeDirty = prototypeHtml.trim().length > 0"></textarea>
          </div>

          <div v-else-if="activeTab === 'figma-bridge'" class="space-y-3">
            <div class="rounded-xl p-3 surface-subtle space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="text-xs font-semibold">{{ t('ForgeFlow → Figma（1:1 真实渲染导出）', 'ForgeFlow → Figma (1:1 Export)') }}</div>
                <a :href="api.figmaPluginDownloadUrl()" download class="h-7 px-2.5 rounded-lg text-[11px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 inline-flex items-center">{{ t('下载插件 (.tar.gz)', 'Download Plugin (.tar.gz)') }}</a>
              </div>
              <p class="text-[11px] text-[var(--text-muted)] leading-relaxed">
                {{ t('在 Figma Desktop 中点击 Plugins → Development → Import plugin from manifest… 导入解压后的 figma-plugin/manifest.json（免费版可用），再将下方 1:1 场景包粘贴到插件中。', 'In Figma Desktop, go to Plugins → Development → Import plugin from manifest… using figma-plugin/manifest.json, then paste the 1:1 scene JSON below.') }}
              </p>
              <div v-if="hasDesignPrototype" class="flex flex-wrap items-center gap-2 pt-0.5">
                <button type="button" :disabled="figmaSceneCopyStatus === 'copying'" class="h-7 px-3 rounded-lg text-[11px] font-medium ff-btn-primary" @click="handleCopyFigmaSceneJson(false)">{{ figmaSceneCopyStatus === 'copied' ? t('✓ 已复制 1:1 场景 JSON', '✓ Scene JSON Copied') : figmaSceneCopyStatus === 'copying' ? t('Headless Chrome 1:1 捕获中...', 'Capturing 1:1 scene...') : t('复制 1:1 场景 JSON（给 Figma 插件）', 'Copy 1:1 Scene JSON') }}</button>
                <a :href="api.projectFigmaSceneUrl(project.id, { download: true, mobile: true, rev: artifactRev })" download class="h-7 px-2.5 rounded-lg text-[11px] font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 inline-flex items-center">{{ t('下载 Desktop+Mobile 场景包 (.json)', 'Download Desktop+Mobile (.json)') }}</a>
              </div>
            </div>

            <div class="rounded-xl p-3 surface-subtle space-y-2">
              <div class="text-xs font-semibold">{{ t('方式 A：从 Figma 链接 + Token 直连 1:1 导入', 'Option A: Import via Figma URL + Token') }}</div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input v-model="figmaShareUrl" type="url" placeholder="https://www.figma.com/design/<fileKey>/...?node-id=1-2" class="ff-input text-xs font-mono" />
                <input v-model="figmaAccessToken" type="password" placeholder="Figma Personal Access Token (figd_...)" class="ff-input text-xs font-mono" />
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--text-muted)]">{{ t('仅连接官方 api.figma.com，自动编译为 1:1 HTML 原型 + CSS Tokens + 参考图', 'Connects only to official api.figma.com and compiles to HTML + CSS tokens.') }}</span>
                <button type="button" :disabled="figmaUrlImporting || !figmaShareUrl.trim() || !figmaAccessToken.trim()" class="h-7 px-3 rounded-lg text-[11px] font-medium ff-btn-primary disabled:opacity-50" @click="handleImportFromFigmaUrl">{{ figmaUrlImporting ? t('拉取并编译中...', 'Importing...') : t('拉取并 1:1 导入项目', 'Import 1:1') }}</button>
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="text-xs font-semibold">{{ t('方式 B：粘贴或拖入 Figma 插件导出的 .figma-scene.json', 'Option B: Paste .figma-scene.json from Plugin') }}</div>
                <button v-if="figmaSceneDirty" type="button" class="h-6 px-2 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10" @click="figmaSceneJson = ''; figmaSceneFileName = null; figmaSceneDirty = false">{{ t('撤销待导入', 'Discard') }}</button>
              </div>
              <textarea v-model="figmaSceneJson" rows="6" spellcheck="false" placeholder='{"version":1,"generator":"forgeflow-figma-bridge","artboards":[...]}' class="ff-input text-xs font-mono leading-relaxed resize-y" @input="figmaSceneDirty = figmaSceneJson.trim().length > 0"></textarea>
            </div>
          </div>

          <div v-else-if="activeTab === 'svg'" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-[11px] text-[var(--text-muted)]">{{ figmaSvgFileName ? `${t('待导入来源：', 'Source: ')}${figmaSvgFileName}` : t('在 Figma 修改画板后，可右键 Copy as SVG 粘贴到此处，或导出 .svg 拖入上方', 'Copy as SVG in Figma and paste below, or drop an .svg file above.') }}</div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button v-if="hasFigmaSvg" type="button" :disabled="loadingSource" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="loadCurrentSource('figma-svg')">{{ loadingSource ? t('载入中...', 'Loading...') : t('载入当前 Figma SVG', 'Load Current') }}</button>
                <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="pasteFromClipboard('svg')">{{ t('从 Figma 剪贴板粘贴', 'Paste SVG') }}</button>
                <button v-if="figmaSvgDirty" type="button" class="h-7 px-2.5 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10" @click="figmaSvg = ''; figmaSvgFileName = null; figmaSvgDirty = false">{{ t('撤销待导入', 'Discard') }}</button>
              </div>
            </div>
            <textarea v-model="figmaSvg" rows="8" spellcheck="false" :placeholder="t('粘贴从 Figma 导出的 <svg>…</svg> 代码（自动安全清洗脚本标签，保留全部矢量分组与文字）', 'Paste exported <svg>…</svg> markup (script tags stripped automatically).')" class="ff-input text-xs font-mono leading-relaxed resize-y" @input="figmaSvgDirty = figmaSvg.trim().length > 0"></textarea>
          </div>

          <div v-else-if="activeTab === 'tokens'" class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-[11px] text-[var(--text-muted)]">{{ tokensFileName ? `${t('待导入来源：', 'Source: ')}${tokensFileName}` : t('支持 W3C DTCG Figma Variables (.json)、扁平 JSON 或 :root CSS 变量，保存后实时更新原型与 DESIGN.md', 'Supports W3C DTCG Figma Variables (.json), flat JSON, or :root CSS variables.') }}</div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button v-if="hasFigmaTokens" type="button" :disabled="loadingSource" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="loadCurrentSource('figma-tokens')">{{ t('载入当前 Variables (.json)', 'Load Variables (.json)') }}</button>
                <button v-if="hasDesignTokensCss" type="button" :disabled="loadingSource" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="loadCurrentSource('tokens-css')">{{ t('载入当前 Tokens (.css)', 'Load Tokens (.css)') }}</button>
                <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-slate-500/15" @click="pasteFromClipboard('tokens')">{{ t('粘贴剪贴板', 'Paste') }}</button>
                <button v-if="tokensDirty" type="button" class="h-7 px-2.5 rounded-lg text-[11px] text-rose-600 dark:text-rose-300 hover:bg-rose-500/10" @click="tokensText = ''; tokensFileName = null; tokensDirty = false">{{ t('撤销待导入', 'Discard') }}</button>
              </div>
            </div>
            <textarea v-model="tokensText" rows="8" spellcheck="false" placeholder='{ "color": { "primary": { "$value": "#0f766e" } } } or :root { --ff-color-primary: #0f766e; }' class="ff-input text-xs font-mono leading-relaxed resize-y" @input="tokensDirty = tokensText.trim().length > 0"></textarea>
          </div>

          <div v-else class="space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="studio-design-mode" class="block text-xs font-medium mb-1">{{ t('UI 设计策略', 'Design Mode') }}</label>
                <select id="studio-design-mode" v-model="designMode" class="ff-input text-xs">
                  <option value="auto">{{ t('智能自动（新项目出原型 / 旧项目保原风）', 'Auto (Prototype / Preserve)') }}</option>
                  <option value="generate">{{ t('生成并维护交互原型', 'Generate Interactive Prototype') }}</option>
                  <option value="imported">{{ t('严格对齐导入的设计稿基线', 'Use Imported Baseline') }}</option>
                  <option value="preserve-existing">{{ t('旧项目保持现有风格', 'Preserve Existing Style') }}</option>
                </select>
              </div>
              <div>
                <label for="studio-ref-kind" class="block text-xs font-medium mb-1">{{ t('参考图用途', 'Reference Usage') }}</label>
                <select id="studio-ref-kind" v-model="referenceKind" class="ff-input text-xs">
                  <option value="exact-mockup">{{ t('精确设计稿（按图还原布局、层级与配色）', 'Exact Mockup') }}</option>
                  <option value="style-moodboard">{{ t('风格情绪板（仅提取配色、字距与留白气质）', 'Style Moodboard') }}</option>
                </select>
              </div>
            </div>

            <div v-if="existingRefs.length" class="space-y-1.5">
              <div class="text-[11px] font-medium text-[var(--text-muted)]">{{ t(`当前已保存的参考图（${remainingExistingRefsCount}/${existingRefs.length} 张保留）：`, `Saved References (${remainingExistingRefsCount}/${existingRefs.length} kept):`) }}</div>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div v-for="refImg in existingRefs" :key="refImg.filename" class="rounded-xl overflow-hidden transition-[opacity] duration-150 ff-img-outline" :class="removedRefFilenames.includes(refImg.filename) ? 'ring-2 ring-rose-500/50 opacity-50' : ''">
                  <img :src="api.projectDesignRefUrl(project.id, refImg.filename)" :alt="refImg.label" loading="lazy" decoding="async" class="w-full h-20 object-cover bg-slate-900/5" />
                  <div class="px-2 py-1 flex items-center justify-between gap-1 text-[11px] surface-subtle">
                    <span class="truncate">{{ refImg.label }}</span>
                    <button type="button" class="shrink-0 font-medium" :class="removedRefFilenames.includes(refImg.filename) ? 'text-blue-600 dark:text-blue-300' : 'text-rose-600 dark:text-rose-300'" @click="toggleRemoveExistingRef(refImg.filename)">{{ removedRefFilenames.includes(refImg.filename) ? t('撤销', 'Undo') : t('移除', 'Remove') }}</button>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="stagedImages.length" class="space-y-1.5">
              <div class="text-[11px] font-medium text-blue-600 dark:text-blue-300">{{ t(`待新增导入的参考图（${stagedImages.length} 张）：`, `Staged Images (${stagedImages.length}):`) }}</div>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div v-for="(img, idx) in stagedImages" :key="`${img.name}-${idx}`" class="relative rounded-xl overflow-hidden ring-1 ring-blue-500/40">
                  <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-20 object-cover" />
                  <button type="button" :aria-label="t('移除待导入参考图', 'Remove staged image')" class="absolute top-1 right-1 h-5 w-5 rounded-full bg-slate-900/80 text-white text-[10px] flex items-center justify-center" @click="stagedImages.splice(idx, 1)">✕</button>
                  <div class="px-2 py-1 text-[11px] truncate surface-subtle">{{ img.label || img.name }}</div>
                </div>
              </div>
            </div>

            <div>
              <label for="studio-design-notes" class="block text-xs font-medium mb-1">{{ t('设计规范 / 风格补充说明（支持贴 https:// 参考站链接）', 'Design Notes / Reference URL') }}</label>
              <textarea id="studio-design-notes" v-model="designNotes" rows="3" :placeholder="t('例如：采用新导入的 Figma 首页稿布局，保留顶部命令栏与右侧抽屉详情，主按钮使用 #0F766E', 'e.g. Match imported Figma hero layout with #0F766E primary button')" class="ff-input text-xs resize-y"></textarea>
            </div>
          </div>
        </section>

        <div v-else class="surface-subtle rounded-2xl p-4 text-xs text-[var(--text-muted)]">{{ t('当前账号为只读（viewer）角色，可随时预览和导出设计稿；如需编辑与重新导入，请切换到 developer 或 admin 角色。', 'Read-only viewer role — switch to developer or admin to edit and re-import.') }}</div>
      </template>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 px-6 py-4 ff-hairline-t">
      <div class="text-xs text-[var(--text-muted)] min-w-0 flex-1">
        <span v-if="showDiscardConfirm" id="design-studio-discard-msg" class="font-medium text-amber-700 dark:text-amber-300">{{ t('有未保存的设计稿改动，确定放弃并关闭吗？', 'Discard unsaved design changes and close?') }}</span>
        <template v-else-if="canWrite && hasPendingChanges"><span class="font-medium text-blue-600 dark:text-blue-300">{{ t('待应用变更：', 'Pending: ') }}</span><span>{{ pendingChangeTags.join(' · ') }}</span></template>
        <template v-else-if="canWrite">{{ t('导出精修后拖回上方区域，或点「载入当前源码」直接调整', 'Drop edited files above, or click Load Current to edit inline.') }}</template>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button v-if="showDiscardConfirm" ref="discardBtnRef" type="button" aria-describedby="design-studio-discard-msg" class="h-10 px-4 rounded-xl text-sm font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 ff-press" @click="forceDiscardAndClose">{{ t('放弃改动', 'Discard') }}</button>
        <button type="button" class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:bg-slate-500/15 ff-press" @click="showDiscardConfirm ? (showDiscardConfirm = false) : requestCloseDialog()">{{ showDiscardConfirm ? t('继续编辑', 'Keep Editing') : t('关闭', 'Close') }}</button>
        <button v-if="canWrite" type="button" :disabled="saving || !hasPendingChanges" class="h-10 px-5 rounded-xl text-sm font-medium ff-btn-primary disabled:opacity-50" @click="handleSave">{{ saving ? t('导入生效中...', 'Applying...') : t('导入并立即生效', 'Apply Changes') }}</button>
      </div>
    </div>
  </dialog>
</template>
