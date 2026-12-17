<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  AestheticElement,
  DesignReferenceAsset,
  DesignSpec,
  InteractionTopologyMeta,
  MotionProfile,
} from '../../../src/core/design-system.js';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { GateAction, GateRecord, GateReviewDigest } from '../../../src/core/types.js';
import {
  getTerminalProfileSpec,
  isMobileLikeTerminal,
  type TerminalFormFactor,
} from '../../../src/core/profiles/terminal-standards.js';
import { api } from '../lib/api.js';

const props = defineProps<{
  gate: GateRecord;
  busy: boolean;
  previewBusy?: boolean;
  runId?: string | null;
  terminalFormFactor?: TerminalFormFactor;
  designSpec?: DesignSpec | null;
  hasDesignPrototype?: boolean;
  designRefs?: DesignReferenceAsset[];
  gateDigest?: GateReviewDigest | null;
  livePreview?: LivePreviewInfo | null;
  availableAestheticElements?: AestheticElement[];
  availableMotionPresets?: MotionProfile[];
  availableTopologies?: InteractionTopologyMeta[];
}>();

const emit = defineEmits<{
  resolve: [gateId: string, action: GateAction, note: string];
  startPreview: [];
  openDesignStudio: [tab?: 'prototype' | 'svg' | 'tokens' | 'refs'];
  updateDesign: [
    payload: {
      directionId?: string;
      topology?: string;
      aestheticElementIds?: string[];
      motionPresetId?: string;
    },
  ];
}>();

const note = ref('');
const noteInputRef = ref<HTMLTextAreaElement | null>(null);
const noteValidationMsg = ref<string | null>(null);
const terminalSpec = computed(() =>
  getTerminalProfileSpec(props.terminalFormFactor ?? 'web')
);
const protoViewport = ref<'desktop' | 'mobile'>(
  isMobileLikeTerminal(props.terminalFormFactor ?? 'web') ? 'mobile' : 'desktop'
);
watch(
  () => props.terminalFormFactor,
  (next) => {
    if (next) {
      protoViewport.value = isMobileLikeTerminal(next) ? 'mobile' : 'desktop';
    }
  }
);
const activeDirectionId = ref<string | null>(props.designSpec?.selectedDirectionId ?? null);
const figmaCopyStatus = ref<'idle' | 'copying' | 'copied' | 'error'>('idle');
const figmaCopyHint = ref('');
const mobileStudioPane = ref<'review' | 'preview'>('review');
const splitLeftWidth = ref(396);
const draggingSplit = ref(false);
let splitStartX = 0;
let splitStartW = 396;

function startSplitResize(e: PointerEvent) {
  draggingSplit.value = true;
  splitStartX = e.clientX;
  splitStartW = splitLeftWidth.value;
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
}

function moveSplitResize(e: PointerEvent) {
  if (!draggingSplit.value) return;
  const next = splitStartW + (e.clientX - splitStartX);
  splitLeftWidth.value = Math.max(320, Math.min(560, Math.round(next)));
}

function endSplitResize(e: PointerEvent) {
  if (!draggingSplit.value) return;
  draggingSplit.value = false;
  (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
}

watch(
  () => props.designSpec?.selectedDirectionId,
  (next) => {
    if (next) activeDirectionId.value = next;
  }
);

watch(note, (val) => {
  if (val.trim()) noteValidationMsg.value = null;
});

watch(
  () => props.gate.id,
  () => {
    noteValidationMsg.value = null;
  }
);

const isHighRiskGate = computed(
  () =>
    props.gate.gateKey === 'GATE_DESTRUCTIVE_SQL' ||
    props.gate.gateKey === 'GATE_CIRCUIT_BREAKER' ||
    props.gate.gateKey === 'GATE_LOOP_GUARD' ||
    props.gate.gateKey === 'GATE_BUDGET_EXCEEDED' ||
    props.gate.gateKey === 'GATE_FREEZE_WINDOW'
);

const showDesignPanel = computed(
  () =>
    props.gate.gateKey === 'GATE_1_SPEC' &&
    Boolean(props.designSpec || props.hasDesignPrototype || (props.designRefs?.length ?? 0) > 0)
);

const canExportFigma = computed(
  () =>
    Boolean(
      props.runId &&
        props.designSpec &&
        (props.designSpec.mode === 'generate' || props.designSpec.mode === 'imported')
    )
);

const prototypeUrl = computed(() =>
  props.runId && props.hasDesignPrototype
    ? api.designPrototypeUrl(
        props.runId,
        activeDirectionId.value,
        props.designSpec?.generatedAt ?? ''
      )
    : null
);

const isSplitDesignStudio = computed(() => Boolean(showDesignPanel.value && prototypeUrl.value));

const prototypeDownloadUrl = computed(() =>
  props.runId && props.hasDesignPrototype
    ? api.designPrototypeUrl(
        props.runId,
        activeDirectionId.value,
        props.designSpec?.generatedAt ?? '',
        true
      )
    : null
);

const figmaSvgDownloadUrl = computed(() =>
  props.runId && canExportFigma.value
    ? api.designFigmaSvgUrl(props.runId, {
        directionId: activeDirectionId.value,
        rev: props.designSpec?.generatedAt ?? '',
        download: true,
      })
    : null
);

const figmaTokensDownloadUrl = computed(() =>
  props.runId && canExportFigma.value ? api.designFigmaTokensUrl(props.runId, true) : null
);

const activeElementIdSet = computed(
  () => new Set((props.designSpec?.aestheticElements ?? []).map((e) => e.id))
);

const displayedAestheticElements = computed(() =>
  props.availableAestheticElements?.length
    ? props.availableAestheticElements
    : (props.designSpec?.aestheticElements ?? [])
);

async function copySvgForFigma() {
  if (!props.runId || figmaCopyStatus.value === 'copying') return;
  figmaCopyStatus.value = 'copying';
  figmaCopyHint.value = '';
  try {
    const svg = await api.fetchDesignFigmaSvgText(props.runId, activeDirectionId.value);
    await navigator.clipboard.writeText(svg);
    figmaCopyStatus.value = 'copied';
    figmaCopyHint.value = '已复制分层矢量画板，打开 Figma 按 ⌘V 粘贴';
    setTimeout(() => {
      if (figmaCopyStatus.value === 'copied') figmaCopyStatus.value = 'idle';
    }, 4000);
  } catch (err) {
    figmaCopyStatus.value = 'error';
    figmaCopyHint.value = err instanceof Error ? err.message : '复制失败，请直接下载 .svg';
  }
}

function prefillFeedbackPrefix(prefix: string) {
  noteValidationMsg.value = null;
  const cur = note.value.trim();
  if (!cur.startsWith(prefix)) {
    note.value = cur ? `${prefix} ${cur}` : `${prefix} `;
  }
  noteInputRef.value?.focus();
}

function optInNonGoal(item: string) {
  noteValidationMsg.value = null;
  const clause = `请纳入本次实现：${item}`;
  const cur = note.value.trim();
  if (!cur.includes(item)) {
    note.value = cur ? `${cur}；${clause}` : clause;
  }
  noteInputRef.value?.focus();
}

function pickDirection(directionId: string) {
  activeDirectionId.value = directionId;
  emit('updateDesign', { directionId });
}

function toggleAestheticElement(id: string) {
  const next = new Set(activeElementIdSet.value);
  if (next.has(id)) {
    if (next.size <= 1) return;
    next.delete(id);
  } else {
    next.add(id);
  }
  emit('updateDesign', { aestheticElementIds: [...next] });
}

function pickMotionPreset(motionPresetId: string) {
  emit('updateDesign', { motionPresetId });
}

function pickTopology(topology: string) {
  emit('updateDesign', { topology });
}

function designModeLabel(mode?: DesignSpec['mode']): string {
  if (props.designSpec?.authoredBy === 'user-edited') return '已精修设计稿';
  if (mode === 'generate') {
    return props.designSpec?.authoredBy === 'ai-art-director' ? 'AI 原创设计' : '专属交互原型';
  }
  if (mode === 'preserve-existing') return '沿用原项目风格';
  if (mode === 'imported') {
    return props.designSpec?.referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  }
  return '纯后端 API';
}

function approveButtonLabel(gateKey: string): string {
  if (gateKey === 'GATE_DESTRUCTIVE_SQL') return '授权放行迁移';
  if (gateKey === 'GATE_LOOP_GUARD') return '放宽并继续自愈';
  if (gateKey === 'GATE_CIRCUIT_BREAKER' || gateKey === 'GATE_BUDGET_EXCEEDED') return '继续自动修复';
  return '通过并继续';
}

function notePlaceholder(gateKey: string): string {
  if (gateKey === 'GATE_0_PRD') return '输入需求范围调整意见，按 ⌘↵ 打回重塑…';
  if (gateKey === 'GATE_1B_TESTS') return '输入补充验收用例或切片调整意见…';
  if (gateKey === 'GATE_DESTRUCTIVE_SQL') return '拒绝删表时请说明非破坏性兼容方案…';
  if (gateKey === 'GATE_LOOP_GUARD' || gateKey === 'GATE_CIRCUIT_BREAKER') {
    return '输入根因修复指引，或点上方快捷标签回退 S3 修正测试锁…';
  }
  if (gateKey === 'GATE_2_RELEASE') return '预发验收发现问题？填写修订说明后打回…';
  return '输入视觉/交互/表结构修改意见，按 ⌘↵ 立即重塑…';
}

function triggerAestheticPivot(gateId: string) {
  if (props.busy) return;
  const pivotInstruction =
    '[AESTHETIC_PIVOT] 请彻底换一套截然不同的世界级审美方向（主动翻转明暗极性或将品牌主色色相错开 ≥45°，更换首屏版式骨架与克制合理的动效编排，保持完整业务功能与 90-8-2 极简高级感）。';
  const merged = note.value.trim() ? `${pivotInstruction} 补充要求：${note.value.trim()}` : pivotInstruction;
  noteValidationMsg.value = null;
  emit('resolve', gateId, 'changes_requested', merged);
  note.value = '';
}

function trigger(gateId: string, action: GateAction) {
  const trimmed = note.value.trim();
  noteValidationMsg.value = null;
  emit('resolve', gateId, action, trimmed);
  note.value = '';
}
</script>

<template>
  <!-- MODE A: Full-Height Split Studio (Resizable Desktop Split + Instant Mobile Toggle) -->
  <section
    v-if="isSplitDesignStudio"
    aria-label="设计稿分屏审阅工作室"
    class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden"
  >
    <!-- Mobile Only Instant Segmented Switch: Review vs Live Preview -->
    <div class="lg:hidden shrink-0 px-3 py-2 ff-hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-2">
      <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] w-full">
        <button
          type="button"
          class="flex-1 h-7 rounded-md text-xs font-medium ff-press"
          :class="
            mobileStudioPane === 'review'
              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
              : 'text-[var(--text-muted)]'
          "
          @click="mobileStudioPane = 'review'"
        >
          审阅与拍板
        </button>
        <button
          type="button"
          class="flex-1 h-7 rounded-md text-xs font-medium ff-press"
          :class="
            mobileStudioPane === 'preview'
              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
              : 'text-[var(--text-muted)]'
          "
          @click="mobileStudioPane = 'preview'"
        >
          实时设计稿预览
        </button>
      </div>
    </div>

    <!-- Left Rail: Flat Hairline Review Brief + Sticky Bottom Decision Dock -->
    <div
      class="w-full shrink-0 h-full bg-[var(--bg-surface)] flex-col min-h-0 lg:w-[var(--ff-split-w)]"
      :class="mobileStudioPane === 'review' ? 'flex flex-1 lg:flex-none' : 'hidden lg:flex'"
      :style="{ '--ff-split-w': `${splitLeftWidth}px` }"
    >
      <!-- Scrollable Review Narrative (Zero Card-in-Card Nesting) -->
      <div class="flex-1 min-h-0 overflow-y-auto scroller divide-y divide-[var(--hairline)]">
        <!-- Gate Header -->
        <div class="px-5 py-4 space-y-1.5">
          <div class="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span class="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span>
            <span class="font-medium text-[var(--text-primary)]/80">等待拍板</span>
            <span class="opacity-40">·</span>
            <span class="font-mono">{{ gate.gateKey }}</span>
          </div>
          <h2 class="text-[15px] font-semibold tracking-tight leading-snug">
            {{ gate.title }}
          </h2>
          <p class="m-0 text-xs text-[var(--text-muted)] leading-relaxed">
            {{ gate.description }}
          </p>
        </div>

        <!-- UX Completions & Restrained Scope (Clean Flat Lists) -->
        <div
          v-if="(gateDigest?.uxCompletions?.length ?? 0) > 0 || (gateDigest?.restrainedNonGoals?.length ?? 0) > 0"
          class="px-5 py-3.5 space-y-3 text-xs"
        >
          <div v-if="gateDigest?.uxCompletions?.length" class="space-y-1.5">
            <div class="text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1.5">
              <span class="text-emerald-600 dark:text-emerald-400">✓</span>
              <span>已自动补齐体验闭环</span>
            </div>
            <ul class="space-y-1 text-[11px] text-[var(--text-muted)] leading-relaxed pl-3.5">
              <li v-for="(item, idx) in gateDigest.uxCompletions" :key="`ux-${idx}`" class="list-disc">
                {{ item }}
              </li>
            </ul>
          </div>

          <div v-if="gateDigest?.restrainedNonGoals?.length" class="space-y-1.5">
            <div class="text-[11px] font-medium text-[var(--text-muted)]">
              默认克制未加戏（需要可点右侧纳入）
            </div>
            <ul class="space-y-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
              <li
                v-for="(item, idx) in gateDigest.restrainedNonGoals"
                :key="`ng-${idx}`"
                class="flex items-start justify-between gap-2"
              >
                <span class="leading-snug">– {{ item }}</span>
                <button
                  type="button"
                  class="shrink-0 text-[10px] font-medium text-[var(--text-primary)] hover:underline underline-offset-2"
                  @click="optInNonGoal(item)"
                >
                  + 纳入
                </button>
              </li>
            </ul>
          </div>
        </div>

        <!-- Design Direction Summary & Reference Strip -->
        <div class="px-5 py-3.5 space-y-2.5 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-medium text-[var(--text-primary)]">
              {{ designModeLabel(designSpec?.mode) }}
            </span>
            <button
              type="button"
              class="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline"
              @click="emit('openDesignStudio', 'prototype')"
            >
              导入修改稿…
            </button>
          </div>
          <p v-if="designSpec?.summary" class="m-0 text-[11px] text-[var(--text-muted)] leading-relaxed">
            {{ designSpec.summary }}
          </p>

          <div v-if="designRefs && designRefs.length > 0 && runId" class="grid grid-cols-4 gap-1.5 pt-1">
            <a
              v-for="refImg in designRefs"
              :key="refImg.filename"
              :href="api.designRefUrl(runId, refImg.filename)"
              target="_blank"
              rel="noopener noreferrer"
              class="block rounded-lg overflow-hidden ff-img-outline hover:opacity-90 transition-opacity"
            >
              <img
                :src="api.designRefUrl(runId, refImg.filename)"
                :alt="refImg.label"
                loading="lazy"
                class="w-full h-12 object-cover"
              />
            </a>
          </div>
        </div>

        <!-- Collapsible PRD & DB Schema Digest -->
        <details v-if="gateDigest?.prdExcerpt || gateDigest?.archExcerpt" class="px-5 py-3 text-xs group">
          <summary class="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none flex items-center justify-between">
            <span>核对 PRD 边界与数据库表结构</span>
            <span class="text-[10px] opacity-60 group-open:rotate-180 transition-transform">▾</span>
          </summary>
          <div class="pt-2.5 space-y-2.5">
            <div v-if="gateDigest?.prdExcerpt" class="space-y-1">
              <div class="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">01-prd.md</div>
              <pre class="text-[11px] text-[var(--text-muted)] whitespace-pre-wrap break-words m-0 max-h-36 overflow-y-auto scroller bg-black/[0.025] dark:bg-white/[0.03] rounded-lg p-2.5">{{ gateDigest.prdExcerpt }}</pre>
            </div>
            <div v-if="gateDigest?.archExcerpt" class="space-y-1">
              <div class="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">02-spec.md · DDL</div>
              <pre class="text-[11px] text-[var(--text-muted)] whitespace-pre-wrap break-words m-0 max-h-36 overflow-y-auto scroller bg-black/[0.025] dark:bg-white/[0.03] rounded-lg p-2.5">{{ gateDigest.archExcerpt }}</pre>
            </div>
          </div>
        </details>

        <!-- Collapsible Manual Direction / Topology / Motion Controls (Offline Fallback) -->
        <details
          v-if="
            designSpec?.authoredBy !== 'ai-art-director' &&
            ((designSpec?.candidates && designSpec.candidates.length > 1) ||
              displayedAestheticElements.length ||
              designSpec?.motionProfile)
          "
          class="px-5 py-3 text-xs group"
        >
          <summary class="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none flex items-center justify-between">
            <span>手动微调配色方向 / 拓扑 / 动效</span>
            <span class="text-[10px] opacity-60 group-open:rotate-180 transition-transform">▾</span>
          </summary>
          <div class="pt-3 space-y-3">
            <div v-if="designSpec?.candidates && designSpec.candidates.length > 1" class="space-y-1.5">
              <button
                v-for="cand in designSpec.candidates"
                :key="cand.id"
                type="button"
                :disabled="busy"
                class="w-full text-left rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 ff-press"
                :class="
                  (activeDirectionId ?? designSpec.selectedDirectionId) === cand.id
                    ? 'bg-black/[0.06] dark:bg-white/[0.08] font-medium'
                    : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                "
                @click="pickDirection(cand.id)"
              >
                <span class="text-[11px] truncate">{{ cand.name }}</span>
                <span class="flex items-center gap-1 shrink-0">
                  <span class="w-2.5 h-2.5 rounded-full ff-img-outline" :style="{ backgroundColor: cand.tokens.backgroundColor }"></span>
                  <span class="w-2.5 h-2.5 rounded-full ff-img-outline" :style="{ backgroundColor: cand.tokens.primaryColor }"></span>
                  <span class="w-2.5 h-2.5 rounded-full ff-img-outline" :style="{ backgroundColor: cand.tokens.accentColor }"></span>
                </span>
              </button>
            </div>

            <div v-if="availableTopologies?.length && designSpec?.mode === 'generate'" class="flex flex-wrap gap-1">
              <button
                v-for="tp in availableTopologies"
                :key="tp.id"
                type="button"
                :disabled="busy"
                class="h-6 px-2 rounded-md text-[10px] font-medium ff-press"
                :class="
                  designSpec?.topology === tp.id
                    ? 'ff-btn-primary'
                    : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)]'
                "
                @click="pickTopology(tp.id)"
              >
                {{ tp.name.split(' ')[0] }}
              </button>
            </div>

            <div v-if="availableMotionPresets?.length" class="flex flex-wrap gap-1">
              <button
                v-for="mp in availableMotionPresets"
                :key="mp.id"
                type="button"
                :disabled="busy"
                class="h-6 px-2 rounded-md text-[10px] font-medium ff-press"
                :class="
                  designSpec?.motionProfile?.id === mp.id
                    ? 'ff-btn-primary'
                    : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)]'
                "
                @click="pickMotionPreset(mp.id)"
              >
                {{ mp.name.split(' ')[0] }}
              </button>
            </div>

            <div v-if="displayedAestheticElements.length" class="flex flex-wrap gap-1">
              <button
                v-for="el in displayedAestheticElements"
                :key="el.id"
                type="button"
                :disabled="busy"
                class="px-2 py-0.5 rounded-md text-[10px] ff-press"
                :class="
                  activeElementIdSet.has(el.id)
                    ? 'bg-black/[0.08] dark:bg-white/[0.12] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-muted)] opacity-60 hover:opacity-100'
                "
                @click="toggleAestheticElement(el.id)"
              >
                {{ el.name }}
              </button>
            </div>
          </div>
        </details>
      </div>

      <!-- Sticky Bottom Decision Dock (Always Accessible Without Scrolling!) -->
      <div class="shrink-0 px-4 py-3 ff-hairline-t bg-[var(--bg-surface)] space-y-2.5">
        <div class="flex flex-wrap items-center gap-1">
          <button
            type="button"
            class="h-6 px-2 rounded-md text-[10px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press"
            @click="prefillFeedbackPrefix('[仅重塑 UI 视觉与交互原型] 采用 Apple.com 工作室极简美学（90-8-2 纯净留白 + 随滚动缩放主舞台 [data-ff-scroll-scale] + 光圈幕布 [data-ff-curtain] + 精密线稿自绘 [data-ff-svg-draw]），去掉一切泛用 3D 球与花哨流光边框；')"
          >
            + 苹果极简美学
          </button>
          <button
            type="button"
            class="h-6 px-2 rounded-md text-[10px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press"
            @click="prefillFeedbackPrefix('[仅重塑 UI 视觉与交互原型] 请去掉泛用 WebGL 抽象 3D，改为贴合本业务的真实可操作产品视窗（.ff-window）与定制 SVG/2D 动态可视化；')"
          >
            + 换业务主视觉
          </button>
          <button
            type="button"
            class="h-6 px-2 rounded-md text-[10px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press"
            @click="prefillFeedbackPrefix('[仅重塑 UI 视觉与交互原型] 请参考 https://linear.app 的单色克制层次、1px 发丝线与呼吸留白；')"
          >
            + 对标网址
          </button>
          <button
            type="button"
            class="h-6 px-2 rounded-md text-[10px] font-medium bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press"
            @click="prefillFeedbackPrefix('[调整数据库 Schema 与接口契约]')"
          >
            + 调表结构
          </button>
        </div>

        <label :for="`gate-note-${gate.id}`" class="visually-hidden">审阅修改批注</label>
        <textarea
          :id="`gate-note-${gate.id}`"
          ref="noteInputRef"
          v-model="note"
          rows="2"
          :placeholder="notePlaceholder(gate.gateKey)"
          class="ff-input !py-2 !px-3 text-xs resize-none"
          @keydown.meta.enter.prevent="!busy ? trigger(gate.id, 'changes_requested') : undefined"
          @keydown.ctrl.enter.prevent="!busy ? trigger(gate.id, 'changes_requested') : undefined"
        ></textarea>

        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 flex-1">
            <button
              type="button"
              :disabled="busy"
              class="flex-1 h-9 px-3 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50"
              @click="trigger(gate.id, 'approve')"
            >
              {{ approveButtonLabel(gate.gateKey) }}
            </button>
            <button
              type="button"
              :disabled="busy"
              title="自动避开当前色相、极性与版式骨架，一键重塑一套截然不同的世界级审美方向"
              class="h-9 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-50 ff-press shrink-0"
              @click="triggerAestheticPivot(gate.id)"
            >
              换一套审美
            </button>
            <button
              type="button"
              :disabled="busy"
              title="快捷键 ⌘↵ / Ctrl↵"
              class="h-9 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-50 ff-press shrink-0"
              @click="trigger(gate.id, 'changes_requested')"
            >
              {{ note.trim() ? '按批注重塑' : '打回重塑' }}
              <span class="hidden sm:inline opacity-60 ml-0.5">⌘↵</span>
            </button>
          </div>
          <button
            type="button"
            :disabled="busy"
            class="h-9 px-2 rounded-lg text-xs font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 ff-press shrink-0"
            @click="trigger(gate.id, 'reject')"
          >
            终止
          </button>
        </div>
      </div>
    </div>

    <!-- Draggable Split-Pane Resize Handle (Desktop lg+) -->
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整左右分屏宽度"
      tabindex="0"
      class="hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-hairline-l ff-hairline-r transition-colors select-none group"
      :class="draggingSplit ? 'bg-black/[0.09] dark:bg-white/[0.12]' : ''"
      @pointerdown="startSplitResize"
      @pointermove="moveSplitResize"
      @pointerup="endSplitResize"
      @pointercancel="endSplitResize"
      @dblclick="splitLeftWidth = 396"
    >
      <span class="h-8 w-[2px] rounded-full bg-black/15 dark:bg-white/20 group-hover:bg-black/35 dark:group-hover:bg-white/40 transition-colors"></span>
    </div>

    <!-- Right Full-Height Live Prototype Canvas -->
    <div
      class="flex-1 min-h-0 flex-col ff-dot-canvas overflow-hidden"
      :class="mobileStudioPane === 'preview' ? 'flex' : 'hidden lg:flex'"
    >
      <!-- Slim Canvas Toolbar -->
      <div class="shrink-0 h-10 px-3 sm:px-4 ff-hairline-b bg-[var(--bg-surface)]/85 backdrop-blur-md flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
            <button
              type="button"
              class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-press"
              :class="
                protoViewport === 'desktop'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              "
              @click="protoViewport = 'desktop'"
            >
              Desktop
            </button>
            <button
              type="button"
              class="h-6 px-2.5 rounded-md text-[11px] font-medium ff-press"
              :class="
                protoViewport === 'mobile'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              "
              @click="protoViewport = 'mobile'"
            >
              Mobile
            </button>
          </div>
          <span class="hidden sm:inline text-[11px] font-mono text-[var(--text-muted)] truncate">
            {{ protoViewport === 'mobile' ? terminalSpec.shortBadge : 'Desktop 1280px' }}
          </span>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <button
            v-if="canExportFigma"
            type="button"
            :disabled="figmaCopyStatus === 'copying'"
            class="h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost"
            @click="copySvgForFigma"
          >
            {{ figmaCopyStatus === 'copied' ? '✓ 已复制' : '复制至 Figma' }}
          </button>
          <a
            v-if="figmaSvgDownloadUrl"
            :href="figmaSvgDownloadUrl"
            download
            class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost"
          >
            .svg
          </a>
          <a
            v-if="prototypeDownloadUrl"
            :href="prototypeDownloadUrl"
            download
            class="hidden sm:inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost"
          >
            .html
          </a>
          <a
            v-if="prototypeUrl"
            :href="prototypeUrl"
            target="_blank"
            rel="noopener noreferrer"
            title="新窗口打开交互原型"
            class="inline-flex items-center h-7 px-2 rounded-md text-[11px] font-medium ff-btn-ghost"
          >
            新窗口 ↗
          </a>
        </div>
      </div>

      <div
        v-if="figmaCopyHint"
        class="shrink-0 px-4 py-1 text-[11px] ff-hairline-b bg-[var(--bg-surface)]"
        :class="figmaCopyStatus === 'error' ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'"
      >
        {{ figmaCopyHint }}
      </div>

      <!-- Centered Interactive Prototype Stage (100% Full Height Visibility!) -->
      <div class="flex-1 min-h-0 p-3 sm:p-5 flex items-center justify-center overflow-auto scroller">
        <div
          v-if="protoViewport === 'mobile'"
          class="w-full max-w-[390px] h-full max-h-[760px] min-h-[500px] flex flex-col rounded-[28px] overflow-hidden shadow-2xl ring-1 ring-black/15 dark:ring-white/15 bg-zinc-950 p-1.5"
        >
          <div class="shrink-0 flex items-center justify-between px-3.5 py-1.5 text-[10px] text-zinc-300">
            <span class="font-medium">{{ terminalSpec.shortBadge }}</span>
            <span
              v-if="terminalSpec.hasWechatCapsule"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[9px] tracking-widest"
              title="微信小程序胶囊安全区"
            >
              ••• | ◉
            </span>
            <span v-else class="font-mono text-zinc-500">390 × 760</span>
          </div>
          <iframe
            :src="prototypeUrl!"
            title="S2 交互式移动端设计原型"
            sandbox="allow-scripts"
            class="flex-1 w-full border-0 bg-white rounded-[22px] overflow-hidden"
            :class="draggingSplit ? 'pointer-events-none' : ''"
          ></iframe>
        </div>

        <iframe
          v-else
          :src="prototypeUrl!"
          title="S2 交互式桌面端设计原型"
          sandbox="allow-scripts"
          class="w-full h-full min-h-[480px] border-0 bg-white rounded-xl shadow-2xl ff-img-outline"
          :class="draggingSplit ? 'pointer-events-none' : ''"
        ></iframe>
      </div>
    </div>
  </section>

  <!-- MODE B: Clean Flat Editorial Layout (PRD / Locked Tests / Release / High-Risk Gates) -->
  <section
    v-else
    aria-label="人工审批卡点"
    class="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-surface)]"
  >
    <div class="flex-1 min-h-0 overflow-y-auto scroller">
      <div class="max-w-3xl mx-auto w-full px-5 py-6 space-y-6">
        <!-- Header -->
        <div class="space-y-1.5 pb-4 ff-hairline-b">
          <div class="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span
              class="h-1.5 w-1.5 rounded-full shrink-0"
              :class="isHighRiskGate ? 'bg-rose-500 animate-pulse' : 'bg-amber-500 animate-pulse'"
            ></span>
            <span class="font-medium" :class="isHighRiskGate ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--text-primary)]'">
              {{ isHighRiskGate ? '高危风险拦截' : '等待人工确认' }}
            </span>
            <span class="opacity-40">·</span>
            <span class="font-mono">{{ gate.gateKey }}</span>
            <span class="opacity-40">·</span>
            <span class="font-mono">{{ gate.stageId }}</span>
          </div>
          <h2 class="text-lg font-semibold tracking-tight">{{ gate.title }}</h2>
          <p class="m-0 text-sm text-[var(--text-muted)] leading-relaxed">{{ gate.description }}</p>
        </div>

        <!-- Gate 0: PRD Excerpt -->
        <div v-if="gate.gateKey === 'GATE_0_PRD' && gateDigest?.prdExcerpt" class="space-y-2">
          <div class="text-xs font-medium text-[var(--text-muted)]">PRD 需求边界（<code>.pipeline/01-prd.md</code>）</div>
          <pre class="text-xs text-[var(--text-primary)]/85 whitespace-pre-wrap break-words leading-relaxed max-h-60 overflow-y-auto scroller rounded-xl p-4 bg-black/[0.025] dark:bg-white/[0.03] m-0">{{ gateDigest.prdExcerpt }}</pre>
        </div>

        <!-- Gate 1.5: S3 Locked Slices -->
        <div v-if="gate.gateKey === 'GATE_1B_TESTS' && gateDigest" class="space-y-3 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium">
              垂直切片（{{ gateDigest.taskSlices.length }}）与 SHA-256 锁定测试（{{ gateDigest.lockedTestFiles.length }}）
            </span>
            <span class="text-[var(--text-muted)]">放行后 S4 严禁篡改</span>
          </div>
          <div v-if="gateDigest.taskSlices.length" class="divide-y divide-[var(--hairline)] rounded-xl surface-subtle overflow-hidden">
            <div v-for="sl in gateDigest.taskSlices" :key="sl.id" class="px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="font-medium truncate">{{ sl.id }} · {{ sl.title }}</div>
                <div class="text-[11px] text-[var(--text-muted)]">{{ sl.acCount }} 条 AC · <code>{{ sl.testFiles.join(', ') || '—' }}</code></div>
              </div>
              <span class="font-mono text-[10px] text-[var(--text-muted)] shrink-0">{{ sl.scope }}</span>
            </div>
          </div>
        </div>

        <!-- Destructive SQL Findings -->
        <div v-if="gate.gateKey === 'GATE_DESTRUCTIVE_SQL' && gateDigest?.destructiveSqlFindings?.length" class="space-y-2 text-xs">
          <div class="font-medium text-rose-600 dark:text-rose-400">拦截的破坏性 SQL 迁移语句</div>
          <ul class="space-y-1.5">
            <li
              v-for="(item, idx) in gateDigest.destructiveSqlFindings"
              :key="`${item.file}-${idx}`"
              class="rounded-lg px-3 py-2 bg-rose-500/[0.08] flex flex-wrap items-center gap-2"
            >
              <code class="font-semibold text-rose-600 dark:text-rose-400">[{{ item.rule }}] {{ item.file }}</code>
              <span class="text-[var(--text-muted)]">{{ item.detail }}</span>
            </li>
          </ul>
        </div>

        <!-- Gate 2: Release Decision Metrics -->
        <div v-if="gate.gateKey === 'GATE_2_RELEASE' && gateDigest?.releaseSummary" class="space-y-3 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium">S5 预发验收摘要</span>
            <a
              v-if="livePreview?.status === 'running' && livePreview.previewUrl"
              :href="livePreview.previewUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="h-7 px-3 rounded-md font-medium ff-btn-primary inline-flex items-center"
            >
              打开实时预发 ↗
            </a>
            <button
              v-else
              type="button"
              :disabled="previewBusy"
              class="h-7 px-3 rounded-md font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press"
              @click="emit('startPreview')"
            >
              {{ previewBusy ? '启动中…' : '启动预发试玩' }}
            </button>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
            <div class="rounded-xl p-3 surface-subtle">
              <div class="text-[11px] text-[var(--text-muted)]">运行时验证</div>
              <div class="text-base font-semibold mt-0.5">{{ gateDigest.releaseSummary.verificationScore ?? '—' }}/100</div>
            </div>
            <div class="rounded-xl p-3 surface-subtle">
              <div class="text-[11px] text-[var(--text-muted)]">质量 / AC</div>
              <div class="text-base font-semibold mt-0.5">{{ gateDigest.releaseSummary.qualityScore ?? '—' }} · {{ gateDigest.releaseSummary.acCoveragePercent ?? 0 }}%</div>
            </div>
            <div class="rounded-xl p-3 surface-subtle">
              <div class="text-[11px] text-[var(--text-muted)]">代码审查</div>
              <div class="text-base font-semibold mt-0.5" :class="gateDigest.releaseSummary.codeReviewApproved ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'">
                {{ gateDigest.releaseSummary.codeReviewApproved ? '通过' : '发现风险' }}
              </div>
            </div>
            <div class="rounded-xl p-3 surface-subtle">
              <div class="text-[11px] text-[var(--text-muted)]">自愈修复</div>
              <div class="text-base font-semibold mt-0.5">{{ gateDigest.releaseSummary.repairCount }} 轮</div>
            </div>
          </div>
        </div>

        <!-- Existing Style Summary (Brownfield Preserve Mode without Prototype) -->
        <div v-if="designSpec?.mode === 'preserve-existing' && designSpec.existingStyle" class="text-xs rounded-xl p-3.5 surface-subtle space-y-1">
          <div class="font-medium">已识别旧项目原样式资产（将严格沿用）</div>
          <div class="text-[var(--text-muted)] flex flex-wrap gap-x-4 gap-y-1">
            <span v-if="designSpec.existingStyle.cssFrameworks.length">样式：{{ designSpec.existingStyle.cssFrameworks.join(' / ') }}</span>
            <span v-if="designSpec.existingStyle.uiLibraries.length">组件库：{{ designSpec.existingStyle.uiLibraries.join(' / ') }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Sticky Bottom Decision Dock -->
    <div class="shrink-0 ff-hairline-t bg-[var(--bg-surface)]">
      <div class="max-w-3xl mx-auto w-full px-5 py-3.5 space-y-2.5">
        <div
          v-if="(gate.gateKey === 'GATE_LOOP_GUARD' || gate.gateKey === 'GATE_CIRCUIT_BREAKER') && gate.stageId === 'S4_BUILD_HEAL'"
          class="flex items-center gap-1.5"
        >
          <button
            type="button"
            class="h-6 px-2.5 rounded-md text-[11px] font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ff-press"
            @click="prefillFeedbackPrefix('[回退 S3 修正锁定测试] 请修正 tests/acceptance.test.mjs 中的错误断言并重新加锁；')"
          >
            + 回退 S3 修正锁定测试
          </button>
        </div>

        <label :for="`gate-note-${gate.id}`" class="visually-hidden">审阅批注</label>
        <textarea
          :id="`gate-note-${gate.id}`"
          ref="noteInputRef"
          v-model="note"
          rows="2"
          :placeholder="notePlaceholder(gate.gateKey)"
          class="ff-input !py-2 !px-3 text-xs resize-none"
          @keydown.meta.enter.prevent="!busy ? trigger(gate.id, 'changes_requested') : undefined"
          @keydown.ctrl.enter.prevent="!busy ? trigger(gate.id, 'changes_requested') : undefined"
        ></textarea>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <button
              type="button"
              :disabled="busy"
              class="h-9 px-4 rounded-lg text-xs font-medium disabled:opacity-50 ff-press"
              :class="isHighRiskGate ? 'bg-rose-600 hover:bg-rose-500 text-white' : 'ff-btn-primary'"
              @click="trigger(gate.id, 'approve')"
            >
              {{ approveButtonLabel(gate.gateKey) }}
            </button>
            <button
              type="button"
              :disabled="busy"
              class="h-9 px-3.5 rounded-lg text-xs font-medium surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-50 ff-press"
              @click="trigger(gate.id, 'changes_requested')"
            >
              {{ note.trim() ? '带批注打回' : '打回重跑' }}
              <span class="hidden sm:inline opacity-60 ml-0.5">⌘↵</span>
            </button>
          </div>
          <button
            type="button"
            :disabled="busy"
            class="h-9 px-2.5 rounded-lg text-xs font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 ff-press"
            @click="trigger(gate.id, 'reject')"
          >
            终止流水线
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
