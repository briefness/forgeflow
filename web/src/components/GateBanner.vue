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
import { api } from '../lib/api.js';

const props = defineProps<{
  gate: GateRecord;
  busy: boolean;
  previewBusy?: boolean;
  runId?: string | null;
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
const protoViewport = ref<'desktop' | 'mobile'>('desktop');
const activeDirectionId = ref<string | null>(props.designSpec?.selectedDirectionId ?? null);
const figmaCopyStatus = ref<'idle' | 'copying' | 'copied' | 'error'>('idle');
const figmaCopyHint = ref('');

watch(
  () => props.designSpec?.selectedDirectionId,
  (next) => {
    if (next) activeDirectionId.value = next;
  }
);

watch(note, (val) => {
  if (val.trim()) {
    noteValidationMsg.value = null;
  }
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
    figmaCopyHint.value = '已复制分层矢量画板！打开 Figma 直接按 ⌘V / Ctrl+V 即可粘贴为可编辑图层';
    setTimeout(() => {
      if (figmaCopyStatus.value === 'copied') figmaCopyStatus.value = 'idle';
    }, 4500);
  } catch (err) {
    figmaCopyStatus.value = 'error';
    figmaCopyHint.value =
      err instanceof Error ? `${err.message}，请直接点击右侧「导出 Figma (.svg)」拖入 Figma` : '复制失败，请直接下载 .svg 拖入 Figma';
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
  const clause = `请将此项纳入本次实现范围：${item}`;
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
  if (props.designSpec?.authoredBy === 'user-edited') {
    return '已编辑 / 再导入设计稿';
  }
  if (mode === 'generate') {
    return props.designSpec?.authoredBy === 'ai-art-director'
      ? 'AI 创意主创原创设计'
      : '专属设计原型';
  }
  if (mode === 'preserve-existing') return '旧项目保持原风格';
  if (mode === 'imported') {
    return props.designSpec?.referenceKind === 'style-moodboard'
      ? '已导入风格情绪板'
      : '已导入精确设计稿';
  }
  return '纯后端 API（无前端稿）';
}

function notePlaceholder(gateKey: string): string {
  if (gateKey === 'GATE_0_PRD') {
    return '例如：首期仅面向企业内部员工，暂不需要微信支付，请收敛需求边界并改用 Web 全栈 Profile。';
  }
  if (gateKey === 'GATE_1B_TESTS') {
    return '例如：请补充“库存不足时并发扣减返回 409”的锁定验收用例，再进入 S4 编码。';
  }
  if (gateKey === 'GATE_DESTRUCTIVE_SQL') {
    return '若拒绝删表，请填写：禁止 DROP TABLE，请改为新增归档状态字段的非破坏性兼容迁移。';
  }
  if (gateKey === 'GATE_LOOP_GUARD' || gateKey === 'GATE_CIRCUIT_BREAKER') {
    return '例如：锁定测试误校验了只读内置文件，请回退 S3 修正 tests/acceptance.test.mjs 并重新加锁；或给出具体根因修复指引。';
  }
  if (gateKey === 'GATE_2_RELEASE') {
    return '例如：预发功能正常，但首页列表空状态文案需优化后再上线。';
  }
  return '例如：视觉改成温暖纸质感极简风，主操作区使用看板拖拽；或在 items 表补充 priority 字段。';
}

function trigger(gateId: string, action: GateAction) {
  const trimmed = note.value.trim();
  if (action === 'changes_requested' && !trimmed) {
    noteValidationMsg.value =
      '请先填写希望调整的具体细节（或点击上方快捷标签），以便 AI 精准重塑当前阶段';
    noteInputRef.value?.focus();
    return;
  }
  noteValidationMsg.value = null;
  emit('resolve', gateId, action, trimmed);
  note.value = '';
}
</script>

<template>
  <section
    aria-label="人工审批卡点"
    class="rounded-2xl p-4 sm:p-5 ring-1 space-y-3"
    :class="
      isHighRiskGate
        ? 'bg-rose-500/10 ring-rose-500/40'
        : 'bg-amber-500/10 ring-amber-500/35'
    "
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="space-y-1">
        <div class="flex items-center gap-2">
          <span
            class="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold"
            :class="
              isHighRiskGate
                ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
            "
          >
            {{ isHighRiskGate ? '高危风险人工拦截' : '等待人工审阅' }} · {{ gate.gateKey }}
          </span>
          <span class="text-xs text-[var(--text-muted)] tabular-nums">
            触发阶段：{{ gate.stageId }}
          </span>
        </div>
        <h2 class="text-base font-semibold">{{ gate.title }}</h2>
        <p class="text-sm text-[var(--text-muted)]">{{ gate.description }}</p>
      </div>
    </div>

    <!-- UX-First Requirement Expansion & Anti-Bloat Scope Transparency Card (Gate 0 & Gate 1) -->
    <div
      v-if="
        (gate.gateKey === 'GATE_0_PRD' || gate.gateKey === 'GATE_1_SPEC') &&
        ((gateDigest?.uxCompletions?.length ?? 0) > 0 ||
          (gateDigest?.restrainedNonGoals?.length ?? 0) > 0)
      "
      class="rounded-2xl p-3.5 bg-[var(--surface)]/90 ring-1 ring-slate-500/20 space-y-2.5 text-xs"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span
            class="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          >
            {{ gateDigest?.isBriefRequirement ? '简略需求 · 已按用户体验智能补全' : '用户体验闭环与边界核对' }}
          </span>
          <span class="text-[var(--text-muted)]">
            自动补齐好产品必备体验闭环，同时克制未提及的重型门槛
          </span>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        <div
          v-if="gateDigest?.uxCompletions?.length"
          class="rounded-xl p-2.5 surface-subtle space-y-1.5"
        >
          <div class="font-semibold text-emerald-700 dark:text-emerald-300">
            ✓ 已为你自动补齐的体验细节
          </div>
          <ul class="space-y-1 text-[11px] text-[var(--text-muted)] leading-relaxed">
            <li v-for="(item, idx) in gateDigest.uxCompletions" :key="`ux-${idx}`" class="flex gap-1.5">
              <span class="text-emerald-600 dark:text-emerald-400 shrink-0">•</span>
              <span>{{ item }}</span>
            </li>
          </ul>
        </div>

        <div
          v-if="gateDigest?.restrainedNonGoals?.length"
          class="rounded-xl p-2.5 surface-subtle space-y-1.5"
        >
          <div class="font-semibold text-[var(--text-primary)]">
            ○ 默认保持轻量（未擅自加戏 · 需要可点右侧纳入）
          </div>
          <ul class="space-y-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
            <li
              v-for="(item, idx) in gateDigest.restrainedNonGoals"
              :key="`ng-${idx}`"
              class="flex items-start justify-between gap-2"
            >
              <span class="flex gap-1.5">
                <span class="shrink-0">–</span>
                <span>{{ item }}</span>
              </span>
              <button
                type="button"
                class="shrink-0 px-1.5 py-0.5 rounded bg-[var(--surface)] ring-1 ring-slate-500/20 text-[10px] text-blue-600 dark:text-blue-400 hover:bg-blue-500/10"
                @click="optInNonGoal(item)"
              >
                + 我需要这项
              </button>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <!-- Gate 0: PRD Scope & Stack Quick Digest -->
    <div
      v-if="gate.gateKey === 'GATE_0_PRD' && gateDigest?.prdExcerpt"
      class="rounded-2xl p-3.5 bg-[var(--surface)]/90 ring-1 ring-slate-500/20 space-y-1.5"
    >
      <div class="text-xs font-semibold">S1 产出的 PRD 需求边界速览（<code>.pipeline/01-prd.md</code>）：</div>
      <pre class="text-xs text-[var(--text-muted)] whitespace-pre-wrap break-words leading-relaxed max-h-44 overflow-y-auto scroller m-0">{{ gateDigest.prdExcerpt }}</pre>
    </div>

    <!-- Gate 1: Architecture + UI Design + Figma Direct Export -->
    <div
      v-if="showDesignPanel"
      class="rounded-2xl p-3.5 sm:p-4 bg-[var(--surface)]/90 ring-1 ring-slate-500/20 space-y-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <span
            class="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-300"
          >
            {{ designModeLabel(designSpec?.mode) }}
          </span>
          <span class="text-xs text-[var(--text-muted)]">
            {{ designSpec?.summary }}
          </span>
        </div>

        <div v-if="prototypeUrl" class="flex items-center gap-1.5">
          <button
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-medium"
            :class="protoViewport === 'desktop' ? 'bg-blue-600 text-white' : 'surface-subtle text-[var(--text-muted)]'"
            @click="protoViewport = 'desktop'"
          >
            Desktop
          </button>
          <button
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-medium"
            :class="protoViewport === 'mobile' ? 'bg-blue-600 text-white' : 'surface-subtle text-[var(--text-muted)]'"
            @click="protoViewport = 'mobile'"
          >
            Mobile
          </button>
          <a
            :href="prototypeUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="h-7 px-2.5 rounded-lg text-xs font-medium surface-subtle hover:bg-slate-500/15 inline-flex items-center"
          >
            新窗口预览 ↗
          </a>
        </div>
      </div>

      <!-- Design Round-Trip Bar: Export Anytime + Edit & Re-Import -->
      <div
        v-if="canExportFigma || prototypeDownloadUrl || (designRefs?.length ?? 0) > 0"
        class="rounded-xl px-3 py-2.5 surface-subtle flex flex-wrap items-center justify-between gap-2"
      >
        <div class="text-xs text-[var(--text-muted)]">
          <span class="font-semibold text-[var(--text-primary)]">设计稿导出与再导入：</span>
          支持随时导出 HTML / Figma 分层 SVG / Variables，外部精修后直接重新导入并立即预览
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 active:scale-[0.96] transition-[transform,background-color] duration-150"
            @click="emit('openDesignStudio', 'prototype')"
          >
            导入修改稿 / 在线调整
          </button>
          <button
            v-if="canExportFigma"
            type="button"
            :disabled="figmaCopyStatus === 'copying'"
            class="h-7 px-2.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 active:scale-[0.96] transition-[transform,background-color] duration-150"
            @click="copySvgForFigma"
          >
            {{
              figmaCopyStatus === 'copied'
                ? '✓ 已复制（切到 Figma 按 ⌘V）'
                : figmaCopyStatus === 'copying'
                  ? '生成中...'
                  : '复制至 Figma (⌘V 粘贴图层)'
            }}
          </button>
          <a
            v-if="figmaSvgDownloadUrl"
            :href="figmaSvgDownloadUrl"
            download
            class="h-7 px-2.5 rounded-lg text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 inline-flex items-center"
          >
            导出 Figma (.svg)
          </a>
          <a
            v-if="figmaTokensDownloadUrl"
            :href="figmaTokensDownloadUrl"
            download
            class="h-7 px-2.5 rounded-lg text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 inline-flex items-center"
          >
            导出 Variables (.json)
          </a>
          <a
            v-if="prototypeDownloadUrl"
            :href="prototypeDownloadUrl"
            download
            title="兼容 Figma html.to.design 插件直接导入完整交互原型"
            class="h-7 px-2.5 rounded-lg text-xs font-medium bg-[var(--surface)] ring-1 ring-slate-500/20 hover:bg-slate-500/10 inline-flex items-center"
          >
            下载 HTML 原型
          </a>
        </div>
        <div
          v-if="figmaCopyHint"
          class="w-full text-[11px]"
          :class="figmaCopyStatus === 'error' ? 'text-rose-600 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'"
        >
          {{ figmaCopyHint }}
        </div>
      </div>

      <div
        v-if="designSpec?.mode === 'preserve-existing' && designSpec.existingStyle"
        class="text-xs surface-subtle rounded-xl p-3 space-y-1"
      >
        <div class="font-medium">已识别的旧项目样式资产（编码阶段将严格沿用，不重新出设计稿）：</div>
        <div class="text-[var(--text-muted)] flex flex-wrap gap-x-4 gap-y-1">
          <span v-if="designSpec.existingStyle.cssFrameworks.length">
            样式框架：{{ designSpec.existingStyle.cssFrameworks.join(' / ') }}
          </span>
          <span v-if="designSpec.existingStyle.uiLibraries.length">
            UI 组件库：{{ designSpec.existingStyle.uiLibraries.join(' / ') }}
          </span>
          <span v-if="designSpec.existingStyle.styleFiles.length">
            样式文件：{{ designSpec.existingStyle.styleFiles.slice(0, 4).join(', ') }}
          </span>
        </div>
      </div>

      <div v-if="designRefs && designRefs.length > 0 && runId" class="space-y-1.5">
        <div class="text-xs font-medium text-[var(--text-muted)]">
          已导入设计稿参考图（{{ designRefs.length }} 张 · S5 视觉 QA 将自动对比还原度）：
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <a
            v-for="refImg in designRefs"
            :key="refImg.filename"
            :href="api.designRefUrl(runId, refImg.filename)"
            target="_blank"
            rel="noopener noreferrer"
            class="block rounded-xl overflow-hidden ff-img-outline bg-slate-900/5 hover:ring-2 hover:ring-blue-500/50 transition-[box-shadow] duration-150"
          >
            <img
              :src="api.designRefUrl(runId, refImg.filename)"
              :alt="refImg.label"
              loading="lazy"
              decoding="async"
              class="w-full h-24 object-cover"
            />
            <div class="px-2 py-1 text-[11px] truncate text-[var(--text-muted)]">
              {{ refImg.label }}
            </div>
          </a>
        </div>
      </div>

      <div v-if="prototypeUrl" class="flex justify-center bg-slate-950/5 dark:bg-black/25 rounded-xl p-2">
        <iframe
          :src="prototypeUrl"
          title="S2 交互式前端设计原型预览"
          sandbox="allow-scripts"
          class="rounded-lg bg-white ff-img-outline"
          :class="protoViewport === 'mobile' ? 'w-[390px] h-[440px]' : 'w-full h-[420px]'"
        ></iframe>
      </div>

      <!-- Inline PRD & Architecture Schema Quick Digest so reviewer doesn't need to leave Gate 1 -->
      <details
        v-if="gateDigest?.prdExcerpt || gateDigest?.archExcerpt"
        class="rounded-xl surface-subtle px-3 py-2 text-xs"
      >
        <summary class="cursor-pointer font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none">
          同屏核对 PRD 需求边界与系统架构 / 数据库表结构摘要（<code>01-prd.md</code> &amp; <code>02-spec.md</code>）
        </summary>
        <div class="pt-2.5 grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div v-if="gateDigest?.prdExcerpt" class="rounded-lg bg-[var(--surface)] p-2.5 ring-1 ring-slate-500/15">
            <div class="font-semibold mb-1">PRD 核心边界</div>
            <pre class="text-[11px] text-[var(--text-muted)] whitespace-pre-wrap break-words m-0 max-h-40 overflow-y-auto scroller">{{ gateDigest.prdExcerpt }}</pre>
          </div>
          <div v-if="gateDigest?.archExcerpt" class="rounded-lg bg-[var(--surface)] p-2.5 ring-1 ring-slate-500/15">
            <div class="font-semibold mb-1">架构契约与 DDL 表结构</div>
            <pre class="text-[11px] text-[var(--text-muted)] whitespace-pre-wrap break-words m-0 max-h-40 overflow-y-auto scroller">{{ gateDigest.archExcerpt }}</pre>
          </div>
        </div>
      </details>

      <details
        v-if="
          designSpec?.authoredBy !== 'ai-art-director' &&
          ((designSpec?.candidates && designSpec.candidates.length > 1) ||
            displayedAestheticElements.length ||
            designSpec?.motionProfile)
        "
        class="rounded-xl surface-subtle px-3 py-2 text-xs"
      >
        <summary class="cursor-pointer font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none">
          手动切换离线兜底方向 / 交互拓扑 / 动效参数（推荐直接在下方批注框用自然语言描述你的创意想法并打回重塑）
        </summary>
        <div class="pt-3 space-y-2.5">
          <div
            v-if="designSpec?.candidates && designSpec.candidates.length > 1"
            class="grid grid-cols-1 sm:grid-cols-3 gap-2"
          >
            <button
              v-for="cand in designSpec.candidates"
              :key="cand.id"
              type="button"
              :disabled="busy"
              class="text-left rounded-xl p-2.5 ring-1 transition-[transform,background-color,box-shadow] duration-150 active:scale-[0.96]"
              :class="
                (activeDirectionId ?? designSpec.selectedDirectionId) === cand.id
                  ? 'ring-blue-500 bg-blue-500/10'
                  : 'ring-slate-500/20 bg-[var(--surface)] hover:ring-slate-500/40'
              "
              @click="pickDirection(cand.id)"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-semibold truncate">{{ cand.name }}</span>
                <span class="flex items-center gap-1 shrink-0">
                  <span
                    class="w-3 h-3 rounded-full ring-1 ring-black/15"
                    :style="{ backgroundColor: cand.tokens.backgroundColor }"
                  ></span>
                  <span
                    class="w-3 h-3 rounded-full ring-1 ring-black/15"
                    :style="{ backgroundColor: cand.tokens.primaryColor }"
                  ></span>
                  <span
                    class="w-3 h-3 rounded-full ring-1 ring-black/15"
                    :style="{ backgroundColor: cand.tokens.accentColor }"
                  ></span>
                </span>
              </div>
              <div class="text-[11px] text-[var(--text-muted)] mt-1 line-clamp-2">
                {{ cand.tagline }}
              </div>
            </button>
          </div>

          <div v-if="availableTopologies?.length && designSpec?.mode === 'generate'" class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] text-[var(--text-muted)] mr-1">拓扑：</span>
            <button
              v-for="tp in availableTopologies"
              :key="tp.id"
              type="button"
              :disabled="busy"
              :title="tp.description"
              class="h-6 px-2.5 rounded-md text-[11px] font-medium transition-[background-color,color] duration-150"
              :class="
                designSpec?.topology === tp.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-[var(--surface)] text-[var(--text-muted)] ring-1 ring-slate-500/15 hover:text-[var(--text-primary)]'
              "
              @click="pickTopology(tp.id)"
            >
              {{ tp.name.split(' ')[0] }}
            </button>
          </div>

          <div v-if="availableMotionPresets?.length" class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] text-[var(--text-muted)] mr-1">动效：</span>
            <button
              v-for="mp in availableMotionPresets"
              :key="mp.id"
              type="button"
              :disabled="busy"
              class="h-6 px-2 rounded-md text-[11px] font-medium transition-[background-color,color] duration-150"
              :class="
                designSpec?.motionProfile?.id === mp.id
                  ? 'bg-emerald-600 text-white'
                  : 'bg-[var(--surface)] text-[var(--text-muted)] ring-1 ring-slate-500/15 hover:text-[var(--text-primary)]'
              "
              @click="pickMotionPreset(mp.id)"
            >
              {{ mp.name.split(' ')[0] }} ({{ mp.durationBase }})
            </button>
          </div>

          <div v-if="displayedAestheticElements.length" class="flex flex-wrap gap-1.5">
            <button
              v-for="el in displayedAestheticElements"
              :key="el.id"
              type="button"
              :disabled="busy"
              :title="`${el.description}（${el.usageRule}）`"
              class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] ring-1 transition-[transform,background-color,opacity] duration-150 active:scale-[0.96]"
              :class="
                activeElementIdSet.has(el.id)
                  ? 'bg-blue-500/15 ring-blue-500/50 text-[var(--text-primary)] font-medium'
                  : 'bg-[var(--surface)] ring-slate-500/15 text-[var(--text-muted)] opacity-65 hover:opacity-100'
              "
              @click="toggleAestheticElement(el.id)"
            >
              <span class="font-semibold text-blue-700 dark:text-blue-300">[{{ el.scopeLabel }}]</span>
              <span>{{ el.name }}</span>
            </button>
          </div>
        </div>
      </details>
    </div>

    <!-- Gate 1.5: S3 Task Slices & SHA-256 Locked Acceptance Tests Digest -->
    <div
      v-if="gate.gateKey === 'GATE_1B_TESTS' && gateDigest"
      class="rounded-2xl p-3.5 bg-[var(--surface)]/90 ring-1 ring-slate-500/20 space-y-2.5 text-xs"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-semibold">
          即将锁定的垂直任务切片（{{ gateDigest.taskSlices.length }} 个）与 SHA-256 防篡改测试文件（{{ gateDigest.lockedTestFiles.length }} 个）
        </span>
        <span class="text-[var(--text-muted)]">放行后 S4 编码严禁修改以下测试锁</span>
      </div>
      <div v-if="gateDigest.taskSlices.length" class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div
          v-for="sl in gateDigest.taskSlices"
          :key="sl.id"
          class="rounded-xl p-2.5 surface-subtle space-y-0.5"
        >
          <div class="font-semibold flex items-center justify-between gap-2">
            <span class="truncate">{{ sl.id }} · {{ sl.title }}</span>
            <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-500/15">{{ sl.scope }}</span>
          </div>
          <div class="text-[11px] text-[var(--text-muted)]">
            {{ sl.acCount }} 条验收标准 · 测试：<code>{{ sl.testFiles.join(', ') || '—' }}</code>
          </div>
        </div>
      </div>
      <div v-if="gateDigest.acceptanceScenarioTitles.length" class="text-[11px] text-[var(--text-muted)]">
        <span class="font-medium text-[var(--text-primary)]">业务验收剧本：</span>
        {{ gateDigest.acceptanceScenarioTitles.join(' · ') }}
      </div>
    </div>

    <!-- High-Risk Smart Gate: Destructive SQL Migration Intercepted Before DB Execution -->
    <div
      v-if="gate.gateKey === 'GATE_DESTRUCTIVE_SQL' && gateDigest?.destructiveSqlFindings?.length"
      class="rounded-2xl p-3.5 bg-[var(--surface)]/95 ring-1 ring-rose-500/35 space-y-2 text-xs"
    >
      <div class="font-semibold text-rose-700 dark:text-rose-300">
        已在执行 migrate 前自动拦截以下破坏性 SQL 语句（避免线上数据误删）：
      </div>
      <ul class="space-y-1.5">
        <li
          v-for="(item, idx) in gateDigest.destructiveSqlFindings"
          :key="`${item.file}-${idx}`"
          class="rounded-lg px-2.5 py-1.5 bg-rose-500/10 flex flex-wrap items-center gap-2"
        >
          <code class="font-semibold text-rose-700 dark:text-rose-300">[{{ item.rule }}] {{ item.file }}</code>
          <span class="text-[var(--text-muted)]">{{ item.detail }}</span>
        </li>
      </ul>
    </div>

    <!-- Gate 2: Pre-Release Decision Cockpit Summary + 1-Click Live Preview -->
    <div
      v-if="gate.gateKey === 'GATE_2_RELEASE' && gateDigest?.releaseSummary"
      class="rounded-2xl p-3.5 bg-[var(--surface)]/90 ring-1 ring-slate-500/20 space-y-2.5 text-xs"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-semibold">S5 预发验收决策摘要（同屏核验通过后再放行生产 S6）：</span>
        <div class="flex items-center gap-2">
          <a
            v-if="livePreview?.status === 'running' && livePreview.previewUrl"
            :href="livePreview.previewUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="h-7 px-2.5 rounded-lg font-semibold bg-emerald-600 text-white hover:bg-emerald-500 inline-flex items-center"
          >
            打开实时预发环境 ↗
          </a>
          <button
            v-else
            type="button"
            :disabled="previewBusy"
            class="h-7 px-2.5 rounded-lg font-semibold bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50"
            @click="emit('startPreview')"
          >
            {{ previewBusy ? '启动预发实例中...' : '一键启动实时预发试玩 ↗' }}
          </button>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div class="rounded-xl p-2.5 surface-subtle">
          <div class="text-[11px] text-[var(--text-muted)]">四维运行时验证</div>
          <div class="text-sm font-bold tabular-nums mt-0.5">
            {{ gateDigest.releaseSummary.verificationScore ?? '—' }} / 100
          </div>
        </div>
        <div class="rounded-xl p-2.5 surface-subtle">
          <div class="text-[11px] text-[var(--text-muted)]">质量门禁 / AC 覆盖</div>
          <div class="text-sm font-bold tabular-nums mt-0.5">
            {{ gateDigest.releaseSummary.qualityScore ?? '—' }}分 · {{ gateDigest.releaseSummary.acCoveragePercent ?? 0 }}%
          </div>
        </div>
        <div class="rounded-xl p-2.5 surface-subtle">
          <div class="text-[11px] text-[var(--text-muted)]">对抗式代码审查</div>
          <div
            class="text-sm font-bold mt-0.5"
            :class="
              gateDigest.releaseSummary.codeReviewApproved
                ? 'text-emerald-700 dark:text-emerald-300'
                : 'text-rose-700 dark:text-rose-300'
            "
          >
            {{ gateDigest.releaseSummary.codeReviewApproved ? '通过' : '发现风险' }}
            <span class="text-xs font-normal text-[var(--text-muted)]">
              ({{ gateDigest.releaseSummary.warningFindingsCount }} 项提示)
            </span>
          </div>
        </div>
        <div class="rounded-xl p-2.5 surface-subtle">
          <div class="text-[11px] text-[var(--text-muted)]">自愈修复轮次</div>
          <div class="text-sm font-bold tabular-nums mt-0.5">
            {{ gateDigest.releaseSummary.repairCount }} 轮
          </div>
        </div>
      </div>
    </div>

    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label :for="`gate-note-${gate.id}`" class="block text-xs font-medium text-[var(--text-muted)]">
          审阅批注（放行可选；打回修订时填写的意见将写入 <code>.pipeline/human-feedback.md</code> 并驱动当前阶段精准重塑）
        </label>
        <div v-if="gate.gateKey === 'GATE_1_SPEC'" class="flex flex-wrap items-center gap-1">
          <button
            type="button"
            class="px-2 py-0.5 rounded-md text-[11px] surface-subtle hover:bg-teal-500/15 hover:text-teal-800 dark:hover:text-teal-200 transition"
            @click="prefillFeedbackPrefix('[仅重塑 UI 视觉与交互原型] 请将均等卡片升级为非对称 Bento 矩阵（内嵌 SVG 面积走势图/深度条/架构微图），彻底消除空洞纯文字大框；')"
          >
            + 升级 Bento 图表密度（消空洞）
          </button>
          <button
            type="button"
            class="px-2 py-0.5 rounded-md text-[11px] surface-subtle hover:bg-teal-500/15 hover:text-teal-800 dark:hover:text-teal-200 transition"
            @click="prefillFeedbackPrefix('[仅重塑 UI 视觉与交互原型] 首屏请挂载显式 3D 飞线地球仪/WebGL 晶体舞台 + 1.5px 激光流光细边框主卡 + 顶部无缝实时跑马灯；')"
          >
            + 增强首屏 3D 舞台与流光动效
          </button>
          <button
            type="button"
            class="px-2 py-0.5 rounded-md text-[11px] surface-subtle hover:bg-teal-500/15 hover:text-teal-800 dark:hover:text-teal-200 transition"
            @click="prefillFeedbackPrefix('[仅重塑 UI 视觉与交互原型] 请参考对标网站 https://linear.app 的配色层次、同心圆角与精致呼吸留白；')"
          >
            + 贴对标网址提审美
          </button>
          <button
            type="button"
            class="px-2 py-0.5 rounded-md text-[11px] surface-subtle hover:bg-slate-500/15"
            @click="prefillFeedbackPrefix('[调整数据库 Schema 与接口契约]')"
          >
            + 调整表结构/接口
          </button>
        </div>
        <div
          v-else-if="
            (gate.gateKey === 'GATE_LOOP_GUARD' || gate.gateKey === 'GATE_CIRCUIT_BREAKER') &&
            gate.stageId === 'S4_BUILD_HEAL'
          "
          class="flex flex-wrap items-center gap-1"
        >
          <button
            type="button"
            class="px-2 py-0.5 rounded-md text-[11px] surface-subtle hover:bg-rose-500/15 hover:text-rose-800 dark:hover:text-rose-200 transition-[background-color,color] duration-150"
            @click="
              prefillFeedbackPrefix(
                '[回退 S3 修正锁定测试] 请检查并修正 tests/acceptance.test.mjs 中针对只读内置文件（如 motion-kit.js）或矛盾契约的错误断言，然后重新生成测试锁；'
              )
            "
          >
            + 回退 S3 修正锁定测试
          </button>
        </div>
      </div>
      <textarea
        :id="`gate-note-${gate.id}`"
        ref="noteInputRef"
        v-model="note"
        rows="2"
        :placeholder="notePlaceholder(gate.gateKey)"
        :aria-invalid="noteValidationMsg ? 'true' : 'false'"
        :aria-describedby="noteValidationMsg ? `gate-note-error-${gate.id}` : undefined"
        class="ff-input text-sm"
        :class="noteValidationMsg ? 'ring-2 ring-amber-500/70' : ''"
        @keydown.meta.enter.prevent="!busy ? trigger(gate.id, 'changes_requested') : undefined"
        @keydown.ctrl.enter.prevent="!busy ? trigger(gate.id, 'changes_requested') : undefined"
      ></textarea>
      <p
        v-if="noteValidationMsg"
        :id="`gate-note-error-${gate.id}`"
        class="text-xs font-medium text-amber-800 dark:text-amber-200"
      >
        {{ noteValidationMsg }}
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        :disabled="busy"
        class="h-10 px-4 rounded-xl text-sm font-semibold text-white disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color] duration-150"
        :class="isHighRiskGate ? 'bg-rose-600 hover:bg-rose-500' : 'bg-emerald-600 hover:bg-emerald-500'"
        @click="trigger(gate.id, 'approve')"
      >
        {{
          gate.gateKey === 'GATE_DESTRUCTIVE_SQL'
            ? '管理员授权放行此迁移'
            : gate.gateKey === 'GATE_LOOP_GUARD'
              ? '放宽限制并继续本阶段自愈'
              : gate.gateKey === 'GATE_CIRCUIT_BREAKER' || gate.gateKey === 'GATE_BUDGET_EXCEEDED'
                ? '授权继续本阶段自动修复'
                : '通过并继续下一阶段'
        }}
      </button>
      <button
        type="button"
        :disabled="busy"
        title="快捷键：在批注框内按 ⌘+Enter 或 Ctrl+Enter"
        class="h-10 px-4 rounded-xl text-sm font-semibold text-amber-900 dark:text-amber-200 bg-amber-500/25 hover:bg-amber-500/35 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color] duration-150"
        @click="trigger(gate.id, 'changes_requested')"
      >
        带批注打回重跑
        <span class="hidden sm:inline text-[11px] font-normal opacity-75 ml-0.5">⌘↵</span>
      </button>
      <button
        type="button"
        :disabled="busy"
        class="h-10 px-4 rounded-xl text-sm font-medium text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color] duration-150"
        @click="trigger(gate.id, 'reject')"
      >
        终止流水线
      </button>
    </div>
  </section>
</template>
