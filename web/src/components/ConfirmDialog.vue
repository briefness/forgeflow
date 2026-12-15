<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue';

const props = defineProps<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}>();

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

const confirmBtnRef = ref<HTMLButtonElement | null>(null);

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      await nextTick();
      confirmBtnRef.value?.focus();
    }
  }
);

function onKeydown(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('cancel');
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Transition name="ff-toast">
    <div
      v-if="open"
      role="alertdialog"
      aria-modal="true"
      :aria-label="title"
      class="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
      @click.self="emit('cancel')"
    >
      <div class="w-full max-w-sm rounded-2xl surface-card overflow-hidden shadow-2xl">
        <div class="px-5 pt-5 pb-4 space-y-1.5">
          <h2 class="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
            {{ title }}
          </h2>
          <p class="m-0 text-xs text-[var(--text-muted)] leading-relaxed">
            {{ message }}
          </p>
        </div>
        <div class="px-4 py-3 ff-hairline-t bg-[var(--bg-elevated)]/45 flex items-center justify-end gap-2">
          <button
            type="button"
            class="h-8 px-3 rounded-lg text-xs font-medium ff-btn-ghost"
            @click="emit('cancel')"
          >
            {{ cancelLabel ?? '取消' }}
          </button>
          <button
            ref="confirmBtnRef"
            type="button"
            class="h-8 px-3.5 rounded-lg text-xs font-medium ff-press"
            :class="
              danger
                ? 'bg-rose-600 hover:bg-rose-500 text-white'
                : 'ff-btn-primary'
            "
            @click="emit('confirm')"
          >
            {{ confirmLabel ?? '确认' }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
