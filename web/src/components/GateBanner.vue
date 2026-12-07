<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  AestheticElement,
  DesignReferenceAsset,
  DesignSpec,
  InteractionTopologyMeta,
  MotionProfile,
} from '../../../src/core/design-system.js';
import type { GateAction, GateRecord } from '../../../src/core/types.js';
import { api } from '../lib/api.js';

const props = defineProps<{
  gate: GateRecord;
  busy: boolean;
  runId?: string | null;
  designSpec?: DesignSpec | null;
  hasDesignPrototype?: boolean;
  designRefs?: DesignReferenceAsset[];
  availableAestheticElements?: AestheticElement[];
  availableMotionPresets?: MotionProfile[];
  availableTopologies?: InteractionTopologyMeta[];
}>();

const emit = defineEmits<{
  resolve: [gateId: string, action: GateAction, note: string];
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
const protoViewport = ref<'desktop' | 'mobile'>('desktop');
const activeDirectionId = ref<string | null>(props.designSpec?.selectedDirectionId ?? null);

watch(
  () => props.designSpec?.selectedDirectionId,
  (next) => {
    if (next) activeDirectionId.value = next;
  }
);

const showDesignPanel = computed(
  () =>
    props.gate.gateKey === 'GATE_1_SPEC' &&
    Boolean(props.designSpec || props.hasDesignPrototype || (props.designRefs?.length ?? 0) > 0)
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

const activeElementIdSet = computed(
  () => new Set((props.designSpec?.aestheticElements ?? []).map((e) => e.id))
);

const displayedAestheticElements = computed(() =>
  props.availableAestheticElements?.length
    ? props.availableAestheticElements
    : (props.designSpec?.aestheticElements ?? [])
);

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

function trigger(gateId: string, action: GateAction) {
  emit('resolve', gateId, action, note.value.trim());
  note.value = '';
}
</script>

<template>
  <section
    aria-label="人工审批卡点"
    class="rounded-2xl p-4 sm:p-5 bg-amber-500/10 ring-1 ring-amber-500/35 space-y-3"
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="space-y-1">
        <div class="flex items-center gap-2">
          <span
            class="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold bg-amber-500/20 text-amber-700 dark:text-amber-300"
          >
            等待人工介入 · {{ gate.gateKey }}
          </span>
          <span class="text-xs text-[var(--text-muted)] tabular-nums">
            触发阶段：{{ gate.stageId }}
          </span>
        </div>
        <h2 class="text-base font-semibold">{{ gate.title }}</h2>
        <p class="text-sm text-[var(--text-muted)]">{{ gate.description }}</p>
      </div>
    </div>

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
            class="block rounded-xl overflow-hidden ring-1 ring-slate-500/20 bg-slate-900/5 hover:ring-blue-500/50 transition"
          >
            <img
              :src="api.designRefUrl(runId, refImg.filename)"
              :alt="refImg.label"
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
          class="rounded-lg border border-slate-500/20 bg-white transition-[width] duration-200"
          :class="protoViewport === 'mobile' ? 'w-[390px] h-[440px]' : 'w-full h-[420px]'"
        ></iframe>
      </div>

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
              class="text-left rounded-xl p-2.5 ring-1 transition active:scale-[0.98]"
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
              class="h-6 px-2.5 rounded-md text-[11px] font-medium transition"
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
              class="h-6 px-2 rounded-md text-[11px] font-medium transition"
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
              class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] ring-1 transition active:scale-[0.97]"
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

    <div class="space-y-2">
      <label :for="`gate-note-${gate.id}`" class="block text-xs font-medium text-[var(--text-muted)]">
        审阅批注（放行可选；打回修订时建议填写具体修改意见，将自动写入 .pipeline/human-feedback.md 并驱动 Agent 修订）
      </label>
      <textarea
        :id="`gate-note-${gate.id}`"
        v-model="note"
        rows="2"
        placeholder="例如：请在 items 表补充 priority 字段，并在验收标准中明确状态枚举值。"
        class="ff-input text-sm"
      ></textarea>
    </div>

    <div class="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        :disabled="busy"
        class="h-10 px-4 rounded-xl text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color] duration-150"
        @click="trigger(gate.id, 'approve')"
      >
        通过并继续下一阶段
      </button>
      <button
        type="button"
        :disabled="busy"
        class="h-10 px-4 rounded-xl text-sm font-semibold text-amber-900 dark:text-amber-200 bg-amber-500/25 hover:bg-amber-500/35 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color] duration-150"
        @click="trigger(gate.id, 'changes_requested')"
      >
        带批注打回重跑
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
