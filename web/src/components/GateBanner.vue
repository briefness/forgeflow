<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AestheticElement, DesignReferenceAsset, DesignSpec, InteractionTopologyMeta, MotionProfile } from '../../../src/core/design-system.js';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { GateAction, GateRecord, GateReviewDigest } from '../../../src/core/types.js';
import { getTerminalProfileSpec, isMobileLikeTerminal, type TerminalFormFactor } from '../../../src/core/profiles/terminal-standards.js';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';
import { translateGateCopy, translateTerminalBadge } from '../i18n/meta-translations.js';
import { translateAestheticElement, translateDesignCandidate, translateMotionPreset, translateTopology } from '../i18n/catalog-translations.js';

const props = defineProps<{
  gate: GateRecord; busy: boolean; previewBusy?: boolean; runId?: string | null;
  terminalFormFactor?: TerminalFormFactor; designSpec?: DesignSpec | null;
  hasDesignPrototype?: boolean; designRefs?: DesignReferenceAsset[];
  gateDigest?: GateReviewDigest | null; livePreview?: LivePreviewInfo | null;
  availableAestheticElements?: AestheticElement[]; availableMotionPresets?: MotionProfile[];
  availableTopologies?: InteractionTopologyMeta[];
}>();

const emit = defineEmits<{
  resolve: [gateId: string, action: GateAction, note: string];
  startPreview: [];
  openVirtualDevice: [];
  openReleaseCenter: [];
  openDesignStudio: [tab?: 'prototype' | 'svg' | 'tokens' | 'refs'];
  updateDesign: [payload: { directionId?: string; topology?: string; aestheticElementIds?: string[]; motionPresetId?: string }];
}>();

const quickFeedbackChips = computed(() => [
  [t('+ 苹果极简美学', '+ Minimalist Studio'), t('[仅重塑 UI 视觉与交互原型] 采用 Apple.com 工作室极简美学（90-8-2 纯净留白 + 随滚动缩放主舞台 [data-ff-scroll-scale] + 光圈幕布 [data-ff-curtain] + 精密线稿自绘 [data-ff-svg-draw]），去掉一切泛用 3D 球与花哨流光边框；', '[UI Prototype Only] Use Apple.com studio minimalism (90-8-2 restraint + [data-ff-scroll-scale] hero stage + [data-ff-curtain] + [data-ff-svg-draw]) without generic 3D globes or glowing borders;')],
  [t('+ 换业务主视觉', '+ Product Hero Visual'), t('[仅重塑 UI 视觉与交互原型] 请去掉泛用 WebGL 抽象 3D，改为贴合本业务的真实可操作产品视窗（.ff-window）与定制 SVG/2D 动态可视化；', '[UI Prototype Only] Replace generic abstract WebGL 3D with a realistic interactive product window (.ff-window) and tailored SVG/2D visualization;')],
  [t('+ 对标网址', '+ Reference URL'), t('[仅重塑 UI 视觉与交互原型] 请参考 https://linear.app 的单色克制层次、1px 发丝线与呼吸留白；', '[UI Prototype Only] Reference https://linear.app monochrome restraint, 1px hairlines, and balanced whitespace;')],
  [t('+ 调表结构', '+ Adjust Schema'), t('[调整数据库 Schema 与接口契约]', '[Adjust DB Schema & API Contract]')],
] as const);
const gateCopy = computed(() => translateGateCopy(props.gate));

const note = ref(''), noteInputRef = ref<HTMLTextAreaElement | null>(null);
const terminalSpec = computed(() => getTerminalProfileSpec(props.terminalFormFactor ?? 'web'));
const isMobileTerminal = computed(() => isMobileLikeTerminal(props.terminalFormFactor ?? 'web'));
const protoViewport = ref<'desktop' | 'mobile'>(isMobileTerminal.value ? 'mobile' : 'desktop');
watch(() => props.terminalFormFactor, (n) => { if (n) protoViewport.value = isMobileLikeTerminal(n) ? 'mobile' : 'desktop'; });

const activeDirectionId = ref<string | null>(props.designSpec?.selectedDirectionId ?? null);
watch(() => props.designSpec?.selectedDirectionId, (n) => { if (n) activeDirectionId.value = n; });

const figmaCopyStatus = ref<'idle' | 'copying' | 'copied' | 'error'>('idle'), figmaCopyHint = ref('');
const mobileStudioPane = ref<'review' | 'preview'>('review');
const splitLeftWidth = ref(396), draggingSplit = ref(false);
let splitStartX = 0, splitStartW = 396;

function startSplitResize(e: PointerEvent) { draggingSplit.value = true; splitStartX = e.clientX; splitStartW = splitLeftWidth.value; (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId); }
function moveSplitResize(e: PointerEvent) { if (draggingSplit.value) splitLeftWidth.value = Math.max(320, Math.min(560, Math.round(splitStartW + (e.clientX - splitStartX)))); }
function endSplitResize(e: PointerEvent) { if (draggingSplit.value) { draggingSplit.value = false; (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId); } }

const isHighRiskGate = computed(() => ['GATE_DESTRUCTIVE_SQL', 'GATE_CIRCUIT_BREAKER', 'GATE_LOOP_GUARD', 'GATE_BUDGET_EXCEEDED', 'GATE_FREEZE_WINDOW'].includes(props.gate.gateKey));
const showDesignPanel = computed(() => props.gate.gateKey === 'GATE_1_SPEC' && Boolean(props.designSpec || props.hasDesignPrototype || props.designRefs?.length));
const canExportFigma = computed(() => Boolean(props.runId && props.designSpec && (props.designSpec.mode === 'generate' || props.designSpec.mode === 'imported')));
const rev = computed(() => props.designSpec?.generatedAt ?? '');
const prototypeUrl = computed(() => props.runId && props.hasDesignPrototype ? api.designPrototypeUrl(props.runId, activeDirectionId.value, rev.value) : null);
const prototypeDownloadUrl = computed(() => props.runId && props.hasDesignPrototype ? api.designPrototypeUrl(props.runId, activeDirectionId.value, rev.value, true) : null);
const figmaSvgDownloadUrl = computed(() => props.runId && canExportFigma.value ? api.designFigmaSvgUrl(props.runId, { directionId: activeDirectionId.value, rev: rev.value, download: true }) : null);
const isSplitDesignStudio = computed(() => Boolean(showDesignPanel.value && prototypeUrl.value));
const activeElementIdSet = computed(() => new Set((props.designSpec?.aestheticElements ?? []).map((e) => e.id)));
const displayedAestheticElements = computed(() => props.availableAestheticElements?.length ? props.availableAestheticElements : (props.designSpec?.aestheticElements ?? []));

async function copySvgForFigma() {
  if (!props.runId || figmaCopyStatus.value === 'copying') return;
  figmaCopyStatus.value = 'copying'; figmaCopyHint.value = '';
  try {
    await navigator.clipboard.writeText(await api.fetchDesignFigmaSvgText(props.runId, activeDirectionId.value));
    figmaCopyStatus.value = 'copied'; figmaCopyHint.value = t('已复制分层矢量画板，打开 Figma 按 ⌘V 粘贴', 'Copied layered vector SVG — press ⌘V in Figma to paste');
    setTimeout(() => { if (figmaCopyStatus.value === 'copied') figmaCopyStatus.value = 'idle'; }, 4000);
  } catch (err) { figmaCopyStatus.value = 'error'; figmaCopyHint.value = err instanceof Error ? err.message : t('复制失败，请直接下载 .svg', 'Copy failed — download the .svg directly'); }
}

function prefillFeedbackPrefix(prefix: string) {
  const cur = note.value.trim();
  if (!cur.startsWith(prefix)) note.value = cur ? `${prefix} ${cur}` : `${prefix} `;
  noteInputRef.value?.focus();
}
function optInNonGoal(item: string) {
  const cur = note.value.trim();
  const addition = t(`请纳入本次实现：${item}`, `Please include in scope: ${item}`);
  if (!cur.includes(item)) note.value = cur ? `${cur}; ${addition}` : addition;
  noteInputRef.value?.focus();
}
function toggleAestheticElement(id: string) {
  const next = new Set(activeElementIdSet.value);
  if (next.has(id)) { if (next.size <= 1) return; next.delete(id); } else next.add(id);
  emit('updateDesign', { aestheticElementIds: [...next] });
}
const designModeLabel = (mode?: DesignSpec['mode']) =>
  props.designSpec?.authoredBy === 'user-edited' ? t('已精修设计稿', 'User-Edited Design')
    : mode === 'generate' ? (props.designSpec?.authoredBy === 'ai-art-director' ? t('AI 原创设计', 'AI Original Design') : t('专属交互原型', 'Interactive Prototype'))
      : mode === 'preserve-existing' ? t('沿用原项目风格', 'Preserve Existing Style')
        : mode === 'imported' ? (props.designSpec?.referenceKind === 'style-moodboard' ? t('风格情绪板', 'Style Moodboard') : t('精确设计稿', 'Exact Mockup')) : t('纯后端 API', 'Backend API Only');
const approveButtonLabel = (k: string) =>
  k === 'GATE_DESTRUCTIVE_SQL' ? t('授权放行迁移', 'Authorize Migration')
    : k === 'GATE_LOOP_GUARD' ? t('放宽并继续自愈', 'Relax & Continue Healing')
      : (k === 'GATE_CIRCUIT_BREAKER' || k === 'GATE_BUDGET_EXCEEDED') ? t('继续自动修复', 'Continue Repair')
        : t('通过并继续', 'Approve & Continue');
const notePlaceholder = (k: string) =>
  k === 'GATE_0_PRD' ? t('输入需求范围调整意见，按 ⌘↵ 打回重塑…', 'Enter scope revisions, press ⌘↵ to regenerate…')
    : k === 'GATE_1B_TESTS' ? t('输入补充验收用例或切片调整意见…', 'Enter test or slice feedback…')
      : k === 'GATE_DESTRUCTIVE_SQL' ? t('拒绝删表时请说明非破坏性兼容方案…', 'Describe a non-destructive migration plan if rejecting…')
        : (k === 'GATE_LOOP_GUARD' || k === 'GATE_CIRCUIT_BREAKER') ? t('输入根因修复指引，或点上方快捷标签回退 S3 修正测试锁…', 'Enter root-cause guidance or roll back to update locked tests…')
          : k === 'GATE_2_RELEASE' ? t('预发验收发现问题？填写修订说明后打回…', 'Found staging issues? Add revision notes to send back…')
            : t('输入视觉/交互/表结构修改意见，按 ⌘↵ 立即重塑…', 'Enter visual, UX, or schema revisions — press ⌘↵ to regenerate…');

function triggerAestheticPivot(gateId: string) {
  if (props.busy) return;
  const base = '[AESTHETIC_PIVOT] 请彻底换一套截然不同的世界级审美方向（主动翻转明暗极性或将品牌主色色相错开 ≥45°，更换首屏版式骨架与克制合理的动效编排，保持完整业务功能与 90-8-2 极简高级感）。';
  emit('resolve', gateId, 'changes_requested', note.value.trim() ? `${base} 补充要求：${note.value.trim()}` : base);
  note.value = '';
}
function trigger(gateId: string, action: GateAction) { emit('resolve', gateId, action, note.value.trim()); note.value = ''; }
</script>

<template>
  <section v-if="isSplitDesignStudio" :aria-label="t('设计稿分屏审阅工作室', 'Design review split studio')" class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
    <div class="lg:hidden shrink-0 px-3 py-2 ff-hairline-b bg-[var(--bg-surface)] flex items-center">
      <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] w-full">
        <button v-for="p in [['review', t('审阅与拍板', 'Review')], ['preview', t('实时设计稿预览', 'Live Preview')]] as const" :key="p[0]" type="button" class="flex-1 h-7 rounded-md text-xs font-medium ff-press" :class="mobileStudioPane === p[0] ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="mobileStudioPane = p[0]">{{ p[1] }}</button>
      </div>
    </div>

    <div class="w-full shrink-0 h-full bg-[var(--bg-surface)] flex-col min-h-0 lg:w-[var(--ff-split-w)]" :class="mobileStudioPane === 'review' ? 'flex flex-1 lg:flex-none' : 'hidden lg:flex'" :style="{ '--ff-split-w': `${splitLeftWidth}px` }">
      <div class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
        <div class="px-5 py-4 space-y-1.5">
          <div class="flex items-center gap-2 text-[11px] text-[var(--text-muted)]"><span class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span><span class="font-medium text-[var(--text-primary)]/80">{{ t('等待拍板', 'Awaiting Approval') }}</span><span class="opacity-40">·</span><span class="font-mono">{{ gate.gateKey }}</span></div>
          <h2 class="text-[15px] font-semibold tracking-tight leading-snug">{{ gateCopy.title }}</h2>
          <p class="m-0 text-xs text-[var(--text-muted)] leading-relaxed">{{ gateCopy.description }}</p>
        </div>

        <div v-if="gateDigest?.uxCompletions?.length || gateDigest?.restrainedNonGoals?.length" class="px-5 py-3.5 space-y-3 text-xs">
          <div v-if="gateDigest?.uxCompletions?.length" class="space-y-1.5">
            <div class="text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1.5"><span class="text-emerald-600 dark:text-emerald-400">✓</span><span>{{ t('已自动补齐体验闭环', 'UX Loops Auto-Completed') }}</span></div>
            <ul class="space-y-1 text-[11px] text-[var(--text-muted)] leading-relaxed pl-3.5"><li v-for="(item, idx) in gateDigest.uxCompletions" :key="`ux-${idx}`" class="list-disc">{{ item }}</li></ul>
          </div>
          <div v-if="gateDigest?.restrainedNonGoals?.length" class="space-y-1.5">
            <div class="text-[11px] font-medium text-[var(--text-muted)]">{{ t('默认克制未加戏（需要可点右侧纳入）', 'Kept Out of Scope (click to include)') }}</div>
            <ul class="space-y-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
              <li v-for="(item, idx) in gateDigest.restrainedNonGoals" :key="`ng-${idx}`" class="flex items-start justify-between gap-2">
                <span class="leading-snug">– {{ item }}</span>
                <button type="button" class="shrink-0 text-[10px] font-medium text-[var(--text-primary)] hover:underline underline-offset-2" @click="optInNonGoal(item)">{{ t('+ 纳入', '+ Include') }}</button>
              </li>
            </ul>
          </div>
        </div>

        <div class="px-5 py-3.5 space-y-2.5 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-medium text-[var(--text-primary)]">{{ designModeLabel(designSpec?.mode) }}</span>
            <button type="button" class="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline" @click="emit('openDesignStudio', 'prototype')">{{ t('导入修改稿…', 'Import / Edit…') }}</button>
          </div>
          <p v-if="designSpec?.summary" class="m-0 text-[11px] text-[var(--text-muted)] leading-relaxed">{{ designSpec.summary }}</p>
          <div v-if="designRefs?.length && runId" class="grid grid-cols-4 gap-1.5 pt-1">
            <a v-for="refImg in designRefs" :key="refImg.filename" :href="api.designRefUrl(runId, refImg.filename)" target="_blank" rel="noopener noreferrer" class="block rounded-lg overflow-hidden ff-img-outline hover:opacity-90 transition-opacity">
              <img :src="api.designRefUrl(runId, refImg.filename)" :alt="refImg.label" loading="lazy" class="w-full h-12 object-cover" />
            </a>
          </div>
        </div>

        <details v-if="gateDigest?.prdExcerpt || gateDigest?.archExcerpt" class="px-5 py-3 text-xs group">
          <summary class="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none flex items-center justify-between"><span>{{ t('核对 PRD 边界与数据库表结构', 'Inspect PRD Scope & Schema DDL') }}</span><span class="text-[10px] opacity-60 group-open:rotate-180 transition-transform">▾</span></summary>
          <div class="pt-2.5 space-y-2.5">
            <div v-if="gateDigest?.prdExcerpt" class="space-y-1"><div class="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">01-prd.md</div><pre class="text-[11px] text-[var(--text-muted)] whitespace-pre-wrap break-words m-0 max-h-36 overflow-y-auto scroller bg-black/[0.025] dark:bg-white/[0.03] rounded-lg p-2.5">{{ gateDigest.prdExcerpt }}</pre></div>
            <div v-if="gateDigest?.archExcerpt" class="space-y-1"><div class="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">02-spec.md · DDL</div><pre class="text-[11px] text-[var(--text-muted)] whitespace-pre-wrap break-words m-0 max-h-36 overflow-y-auto scroller bg-black/[0.025] dark:bg-white/[0.03] rounded-lg p-2.5">{{ gateDigest.archExcerpt }}</pre></div>
          </div>
        </details>

        <details v-if="designSpec?.authoredBy !== 'ai-art-director' && ((designSpec?.candidates?.length ?? 0) > 1 || displayedAestheticElements.length || designSpec?.motionProfile)" class="px-5 py-3 text-xs group">
          <summary class="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none flex items-center justify-between"><span>{{ t('手动微调配色方向 / 拓扑 / 动效', 'Tune Palette / Topology / Motion') }}</span><span class="text-[10px] opacity-60 group-open:rotate-180 transition-transform">▾</span></summary>
          <div class="pt-3 space-y-3">
            <div v-if="(designSpec?.candidates?.length ?? 0) > 1" class="space-y-1.5">
              <button v-for="cand in designSpec!.candidates" :key="cand.id" type="button" :disabled="busy" class="w-full text-left rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 ff-press" :class="(activeDirectionId ?? designSpec!.selectedDirectionId) === cand.id ? 'bg-black/[0.06] dark:bg-white/[0.08] font-medium' : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'" @click="activeDirectionId = cand.id; emit('updateDesign', { directionId: cand.id })">
                <span class="text-[11px] truncate">{{ translateDesignCandidate(cand).name }}</span>
                <span class="flex items-center gap-1 shrink-0"><span v-for="c in [cand.tokens.backgroundColor, cand.tokens.primaryColor, cand.tokens.accentColor]" :key="c" class="w-2.5 h-2.5 rounded-full ff-img-outline" :style="{ backgroundColor: c }"></span></span>
              </button>
            </div>
            <div v-if="availableTopologies?.length && designSpec?.mode === 'generate'" class="flex flex-wrap gap-1">
              <button v-for="tp in availableTopologies" :key="tp.id" type="button" :disabled="busy" class="h-6 px-2 rounded-md text-[10px] font-medium ff-press" :class="designSpec?.topology === tp.id ? 'ff-btn-primary' : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)]'" @click="emit('updateDesign', { topology: tp.id })">{{ translateTopology(tp).shortLabel }}</button>
            </div>
            <div v-if="availableMotionPresets?.length" class="flex flex-wrap gap-1">
              <button v-for="mp in availableMotionPresets" :key="mp.id" type="button" :disabled="busy" class="h-6 px-2 rounded-md text-[10px] font-medium ff-press" :class="designSpec?.motionProfile?.id === mp.id ? 'ff-btn-primary' : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)]'" @click="emit('updateDesign', { motionPresetId: mp.id })">{{ translateMotionPreset(mp).shortLabel }}</button>
            </div>
            <div v-if="displayedAestheticElements.length" class="flex flex-wrap gap-1">
              <button v-for="el in displayedAestheticElements" :key="el.id" type="button" :disabled="busy" class="px-2 py-0.5 rounded-md text-[10px] ff-press" :class="activeElementIdSet.has(el.id) ? 'bg-black/[0.08] dark:bg-white/[0.12] text-[var(--text-primary)] font-medium' : 'text-[var(--text-muted)] opacity-60 hover:opacity-100'" @click="toggleAestheticElement(el.id)">{{ translateAestheticElement(el).name }}</button>
            </div>
          </div>
        </details>
      </div>

      <div class="shrink-0 px-4 py-3 ff-hairline-t bg-[var(--bg-surface)] space-y-2.5">
        <div class="flex flex-wrap items-center gap-1">
          <button v-for="chip in quickFeedbackChips" :key="chip[0]" type="button" class="h-6 px-2 rounded-md text-[10px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press" @click="prefillFeedbackPrefix(chip[1])">{{ chip[0] }}</button>
        </div>
        <label :for="`gate-note-${gate.id}`" class="visually-hidden">{{ t('审阅修改批注', 'Review notes') }}</label>
        <textarea :id="`gate-note-${gate.id}`" ref="noteInputRef" v-model="note" rows="2" :placeholder="notePlaceholder(gate.gateKey)" class="ff-input !py-2 !px-3 text-xs resize-none" @keydown.meta.enter.prevent="!busy && trigger(gate.id, 'changes_requested')" @keydown.ctrl.enter.prevent="!busy && trigger(gate.id, 'changes_requested')"></textarea>
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 flex-1">
            <button type="button" :disabled="busy" class="flex-1 h-9 px-3 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="trigger(gate.id, 'approve')">{{ approveButtonLabel(gate.gateKey) }}</button>
            <button type="button" :disabled="busy" :title="t('自动避开当前色相、极性与版式骨架，一键重塑一套截然不同的世界级审美方向', 'Pivot to a completely different color polarity, layout skeleton, and aesthetic direction')" class="h-9 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-50 ff-press shrink-0" @click="triggerAestheticPivot(gate.id)">{{ t('换一套审美', 'Pivot Style') }}</button>
            <button type="button" :disabled="busy" :title="t('快捷键 ⌘↵ / Ctrl↵', 'Shortcut ⌘↵ / Ctrl↵')" class="h-9 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-50 ff-press shrink-0" @click="trigger(gate.id, 'changes_requested')">{{ note.trim() ? t('按批注重塑', 'Revise') : t('打回重塑', 'Regenerate') }}<span class="hidden sm:inline opacity-60 ml-0.5">⌘↵</span></button>
          </div>
          <button type="button" :disabled="busy" class="h-9 px-2 rounded-lg text-xs font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 ff-press shrink-0" @click="trigger(gate.id, 'reject')">{{ t('终止', 'Abort') }}</button>
        </div>
      </div>
    </div>

    <div role="separator" aria-orientation="vertical" :aria-label="t('拖动调整左右分屏宽度', 'Resize split panes')" tabindex="0" class="hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-hairline-l ff-hairline-r transition-colors select-none group" :class="draggingSplit ? 'bg-black/[0.09] dark:bg-white/[0.12]' : ''" @pointerdown="startSplitResize" @pointermove="moveSplitResize" @pointerup="endSplitResize" @pointercancel="endSplitResize" @dblclick="splitLeftWidth = 396">
      <span class="h-8 w-[2px] rounded-full bg-black/15 dark:bg-white/20 group-hover:bg-black/35 dark:group-hover:bg-white/40 transition-colors"></span>
    </div>

    <div class="flex-1 min-h-0 flex-col ff-dot-canvas overflow-hidden" :class="mobileStudioPane === 'preview' ? 'flex' : 'hidden lg:flex'">
      <div class="shrink-0 h-10 px-3 sm:px-4 ff-hairline-b bg-[var(--bg-surface)]/85 backdrop-blur-md flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <div v-if="!isMobileTerminal" class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
            <button v-for="vp in (['desktop', 'mobile'] as const)" :key="vp" type="button" class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-press" :class="protoViewport === vp ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="protoViewport = vp">{{ vp === 'desktop' ? 'Desktop' : 'Mobile' }}</button>
          </div>
          <span v-else class="inline-flex items-center h-6 px-2.5 rounded-md text-[11px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">{{ t('虚拟真机预览', 'Virtual Device') }}</span>
          <span class="hidden sm:inline text-[11px] font-mono text-[var(--text-muted)] truncate">{{ protoViewport === 'mobile' ? translateTerminalBadge(terminalSpec.shortBadge) : 'Desktop 1280px' }}</span>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button v-if="canExportFigma" type="button" :disabled="figmaCopyStatus === 'copying'" class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost" @click="copySvgForFigma">{{ figmaCopyStatus === 'copied' ? t('✓ 已复制', '✓ Copied') : t('复制至 Figma', 'Copy to Figma') }}</button>
          <a v-if="figmaSvgDownloadUrl" :href="figmaSvgDownloadUrl" download class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost">.svg</a>
          <a v-if="prototypeDownloadUrl" :href="prototypeDownloadUrl" download class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost">.html</a>
          <a v-if="prototypeUrl && !isMobileTerminal" :href="prototypeUrl" target="_blank" rel="noopener noreferrer" :title="t('新窗口打开交互原型', 'Open prototype in new tab')" class="inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost">{{ t('新窗口 ↗', 'Open ↗') }}</a>
        </div>
      </div>
      <div v-if="figmaCopyHint" class="shrink-0 px-4 py-1 text-[11px] ff-hairline-b bg-[var(--bg-surface)]" :class="figmaCopyStatus === 'error' ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'">{{ figmaCopyHint }}</div>
      <div class="flex-1 min-h-0 p-3 sm:p-5 flex items-center justify-center overflow-auto scroller">
        <div v-if="protoViewport === 'mobile'" class="w-full max-w-[390px] h-full max-h-[760px] min-h-[500px] flex flex-col rounded-[28px] overflow-hidden shadow-2xl ring-1 ring-black/15 dark:ring-white/15 bg-zinc-950 p-1.5">
          <div class="shrink-0 flex items-center justify-between px-3.5 py-1.5 text-[10px] text-zinc-300">
            <span class="font-medium">{{ translateTerminalBadge(terminalSpec.shortBadge) }}</span>
            <span v-if="terminalSpec.hasWechatCapsule" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[9px] tracking-widest" :title="t('微信小程序胶囊安全区', 'WeChat capsule safe area')">••• | ◉</span>
            <span v-else class="font-mono text-zinc-500">390 × 760</span>
          </div>
          <iframe :src="prototypeUrl!" :title="t('S2 交互式移动端设计原型', 'S2 mobile prototype')" sandbox="allow-scripts" class="flex-1 w-full border-0 bg-white rounded-[22px] overflow-hidden" :class="draggingSplit ? 'pointer-events-none' : ''"></iframe>
        </div>
        <iframe v-else :src="prototypeUrl!" :title="t('S2 交互式桌面端设计原型', 'S2 desktop prototype')" sandbox="allow-scripts" class="w-full h-full min-h-[480px] border-0 bg-white rounded-xl shadow-2xl ff-img-outline" :class="draggingSplit ? 'pointer-events-none' : ''"></iframe>
      </div>
    </div>
  </section>

  <section v-else :aria-label="t('人工审批卡点', 'Human approval gate')" class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]">
    <div class="flex-1 min-h-0 overflow-y-auto scroller">
      <div class="max-w-3xl mx-auto w-full px-5 py-6 space-y-6">
        <div class="space-y-1.5 pb-4 ff-hairline-b">
          <div class="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span class="h-1.5 w-1.5 rounded-full shrink-0 animate-pulse" :class="isHighRiskGate ? 'bg-rose-500' : 'bg-amber-500'"></span>
            <span class="font-medium" :class="isHighRiskGate ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--text-primary)]'">{{ isHighRiskGate ? t('高危风险拦截', 'High-Risk Intercept') : t('等待人工确认', 'Approval Required') }}</span>
            <span class="opacity-40">·</span><span class="font-mono">{{ gate.gateKey }}</span><span class="opacity-40">·</span><span class="font-mono">{{ gate.stageId }}</span>
          </div>
          <h2 class="text-lg font-semibold tracking-tight">{{ gateCopy.title }}</h2>
          <p class="m-0 text-sm text-[var(--text-muted)] leading-relaxed">{{ gateCopy.description }}</p>
        </div>

        <div v-if="gate.gateKey === 'GATE_0_PRD' && gateDigest?.prdExcerpt" class="space-y-2">
          <div class="text-xs font-medium text-[var(--text-muted)]">{{ t('PRD 需求边界', 'PRD Scope') }} (<code>.pipeline/01-prd.md</code>)</div>
          <pre class="text-xs text-[var(--text-primary)]/85 whitespace-pre-wrap break-words leading-relaxed max-h-60 overflow-y-auto scroller rounded-xl p-4 bg-black/[0.025] dark:bg-white/[0.03] m-0">{{ gateDigest.prdExcerpt }}</pre>
        </div>

        <div v-if="gate.gateKey === 'GATE_1B_TESTS' && gateDigest" class="space-y-3 text-xs">
          <div class="flex items-center justify-between gap-2"><span class="font-medium">{{ t(`垂直切片（${gateDigest.taskSlices.length}）与 SHA-256 锁定测试（${gateDigest.lockedTestFiles.length}）`, `Vertical Slices (${gateDigest.taskSlices.length}) & SHA-256 Locked Tests (${gateDigest.lockedTestFiles.length})`) }}</span><span class="text-[var(--text-muted)]">{{ t('放行后 S4 严禁篡改', 'Immutable during S4') }}</span></div>
          <div v-if="gateDigest.taskSlices.length" class="divide-y divide-[var(--hairline)] rounded-xl surface-subtle overflow-hidden">
            <div v-for="sl in gateDigest.taskSlices" :key="sl.id" class="px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div class="min-w-0"><div class="font-medium truncate">{{ sl.id }} · {{ sl.title }}</div><div class="text-[11px] text-[var(--text-muted)]">{{ sl.acCount }} AC · <code>{{ sl.testFiles.join(', ') || '—' }}</code></div></div>
              <span class="font-mono text-[10px] text-[var(--text-muted)] shrink-0">{{ sl.scope }}</span>
            </div>
          </div>
        </div>

        <div v-if="gate.gateKey === 'GATE_DESTRUCTIVE_SQL' && gateDigest?.destructiveSqlFindings?.length" class="space-y-2 text-xs">
          <div class="font-medium text-rose-600 dark:text-rose-400">{{ t('拦截的破坏性 SQL 迁移语句', 'Intercepted Destructive SQL Migrations') }}</div>
          <ul class="space-y-1.5">
            <li v-for="(item, idx) in gateDigest.destructiveSqlFindings" :key="`${item.file}-${idx}`" class="rounded-lg px-3 py-2 bg-rose-500/[0.08] flex flex-wrap items-center gap-2">
              <code class="font-semibold text-rose-600 dark:text-rose-400">[{{ item.rule }}] {{ item.file }}</code><span class="text-[var(--text-muted)]">{{ item.detail }}</span>
            </li>
          </ul>
        </div>

        <div v-if="gate.gateKey === 'GATE_2_RELEASE' && gateDigest?.releaseSummary" class="space-y-3 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium">{{ t('S5 预发验收摘要', 'S5 Staging Verification Summary') }}</span>
            <div class="flex items-center gap-1.5">
              <button type="button" class="h-7 px-2.5 rounded-md font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press" @click="emit('openReleaseCenter')">{{ t('发布与上架配置', 'Release Center') }}</button>
              <button v-if="isMobileTerminal" type="button" :disabled="previewBusy" class="h-7 px-3 rounded-md font-medium ff-btn-primary inline-flex items-center disabled:opacity-50" @click="emit('openVirtualDevice')">{{ previewBusy ? t('启动虚拟真机中…', 'Booting device…') : t('打开虚拟真机', 'Open Virtual Device') }}</button>
              <a v-else-if="livePreview?.active && livePreview.previewUrl" :href="livePreview.previewUrl" target="_blank" rel="noopener noreferrer" class="h-7 px-3 rounded-md font-medium ff-btn-primary inline-flex items-center">{{ t('打开实时预发 ↗', 'Open Staging ↗') }}</a>
              <button v-else type="button" :disabled="previewBusy" class="h-7 px-3 rounded-md font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press" @click="emit('startPreview')">{{ previewBusy ? t('启动中…', 'Starting…') : t('启动预发试玩', 'Launch Staging Preview') }}</button>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
            <div class="rounded-xl p-3 surface-subtle"><div class="text-[11px] text-[var(--text-muted)]">{{ t('运行时验证', 'Runtime Verify') }}</div><div class="text-base font-semibold mt-0.5">{{ gateDigest.releaseSummary.verificationScore ?? '—' }}/100</div></div>
            <div class="rounded-xl p-3 surface-subtle"><div class="text-[11px] text-[var(--text-muted)]">{{ t('质量 / AC', 'Quality / AC') }}</div><div class="text-base font-semibold mt-0.5">{{ gateDigest.releaseSummary.qualityScore ?? '—' }} · {{ gateDigest.releaseSummary.acCoveragePercent ?? 0 }}%</div></div>
            <div class="rounded-xl p-3 surface-subtle"><div class="text-[11px] text-[var(--text-muted)]">{{ t('代码审查', 'Code Review') }}</div><div class="text-base font-semibold mt-0.5" :class="gateDigest.releaseSummary.codeReviewApproved ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'">{{ gateDigest.releaseSummary.codeReviewApproved ? t('通过', 'Approved') : t('发现风险', 'Flagged') }}</div></div>
            <div class="rounded-xl p-3 surface-subtle"><div class="text-[11px] text-[var(--text-muted)]">{{ t('自愈修复', 'Self-Heals') }}</div><div class="text-base font-semibold mt-0.5">{{ gateDigest.releaseSummary.repairCount }} {{ t('轮', 'rounds') }}</div></div>
          </div>
        </div>

        <div v-if="designSpec?.mode === 'preserve-existing' && designSpec.existingStyle" class="text-xs rounded-xl p-3.5 surface-subtle space-y-1">
          <div class="font-medium">{{ t('已识别旧项目原样式资产（将严格沿用）', 'Preserved Existing Style Assets') }}</div>
          <div class="text-[var(--text-muted)] flex flex-wrap gap-x-4 gap-y-1">
            <span v-if="designSpec.existingStyle.cssFrameworks.length">CSS: {{ designSpec.existingStyle.cssFrameworks.join(' / ') }}</span>
            <span v-if="designSpec.existingStyle.uiLibraries.length">UI: {{ designSpec.existingStyle.uiLibraries.join(' / ') }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="shrink-0 ff-hairline-t bg-[var(--bg-surface)]">
      <div class="max-w-3xl mx-auto w-full px-5 py-3.5 space-y-2.5">
        <div v-if="(gate.gateKey === 'GATE_LOOP_GUARD' || gate.gateKey === 'GATE_CIRCUIT_BREAKER') && (gate.stageId === 'S4_BUILD_HEAL' || gate.stageId === 'S5_STAGE_VERIFY')" class="flex items-center gap-1.5">
          <button type="button" class="h-6 px-2.5 rounded-md text-[11px] font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press" @click="prefillFeedbackPrefix(t('[回退 S3 修正锁定测试] 请修正 tests/acceptance.test.mjs 中的错误断言并重新加锁；', '[REWIND_S3] Fix inaccurate assertions in tests/acceptance.test.mjs and re-lock SHA-256;'))">{{ t('+ 回退 S3 修正锁定测试', '+ Roll back to S3 & fix locked test') }}</button>
        </div>
        <label :for="`gate-note-${gate.id}`" class="visually-hidden">{{ t('审阅批注', 'Review note') }}</label>
        <textarea :id="`gate-note-${gate.id}`" ref="noteInputRef" v-model="note" rows="2" :placeholder="notePlaceholder(gate.gateKey)" class="ff-input !py-2 !px-3 text-xs resize-none" @keydown.meta.enter.prevent="!busy && trigger(gate.id, 'changes_requested')" @keydown.ctrl.enter.prevent="!busy && trigger(gate.id, 'changes_requested')"></textarea>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <button type="button" :disabled="busy" class="h-9 px-4 rounded-lg text-xs font-medium disabled:opacity-50 ff-press" :class="isHighRiskGate ? 'bg-rose-600 hover:bg-rose-500 text-white' : 'ff-btn-primary'" @click="trigger(gate.id, 'approve')">{{ approveButtonLabel(gate.gateKey) }}</button>
            <button type="button" :disabled="busy" class="h-9 px-3.5 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-50 ff-press" @click="trigger(gate.id, 'changes_requested')">{{ note.trim() ? t('带批注打回', 'Request Changes') : t('打回重跑', 'Re-run Stage') }}<span class="hidden sm:inline opacity-60 ml-0.5">⌘↵</span></button>
          </div>
          <button type="button" :disabled="busy" class="h-9 px-2.5 rounded-lg text-xs font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 ff-press" @click="trigger(gate.id, 'reject')">{{ t('终止流水线', 'Abort Pipeline') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>
