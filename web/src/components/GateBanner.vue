<script setup lang="ts">
import { ref } from 'vue';
import type { GateAction, GateRecord } from '../../../src/core/types.js';

defineProps<{
  gate: GateRecord;
  busy: boolean;
}>();

const emit = defineEmits<{
  resolve: [gateId: string, action: GateAction, note: string];
}>();

const note = ref('');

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
