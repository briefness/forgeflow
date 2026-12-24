<script setup lang="ts">
import type { DesignVariantEntry, DesignVariantsManifest } from '../../../src/core/design/variant-explorer.js';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';

function variantScoreTooltip(v: DesignVariantEntry): string {
  const modeLabel = v.source === 'concept-fallback'
    ? t('概念板初选（上限 75）', 'Concept Board (Cap 75)')
    : t('定制变体实测', 'Bespoke Verified');
  const b = v.scoreBreakdown;
  if (!b) {
    return `${modeLabel} · ${t('综合', 'Score')} ${v.compositeScore}`;
  }
  const lines = [
    modeLabel,
    `${t('配色规范', 'Color & Contrast')}: ${b.colorAndContrast}`,
    `${t('布局工程', 'Layout & Craft')}: ${b.layoutAndCraft}`,
    `${t('方向差异', 'Novelty')}: ${b.structuralNovelty}`,
  ];
  if (b.modeCapApplied !== null) {
    lines.push(`${t('模式封顶', 'Mode Cap')}: ${b.modeCapApplied}`);
  }
  if (b.penalties.length > 0) {
    lines.push(`${t('扣分项', 'Penalties')}: ${b.penalties.join(' / ')}`);
  }
  return lines.join('\n');
}

const props = defineProps<{
  runId: string;
  manifest: DesignVariantsManifest;
  previewVariantId: string | null;
  busy?: boolean;
}>();

const emit = defineEmits<{
  preview: [variantId: string | null];
  select: [variantId: string];
}>();
</script>

<template>
  <div class="shrink-0 px-3 sm:px-4 py-2.5 ff-hairline-b bg-[var(--bg-surface)]/95 space-y-2">
    <div class="flex items-center justify-between gap-2 text-[11px]">
      <div class="flex items-center gap-1.5 min-w-0">
        <span class="font-semibold text-[var(--text-primary)]">{{ t('3 个正交长尾概念方向', '3 Orthogonal Concept Directions') }}</span>
        <span class="text-[var(--text-muted)] hidden sm:inline">{{ t('点卡片预览，点选定扩写全站', 'Click card to preview, adopt to polish full site') }}</span>
      </div>
      <button v-if="previewVariantId" type="button" class="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline shrink-0" @click="emit('preview', null)">
        {{ t('返回当前主稿', 'Back to main draft') }}
      </button>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
      <div
        v-for="v in manifest.variants"
        :key="v.id"
        role="button"
        tabindex="0"
        class="rounded-xl p-2 cursor-pointer transition-colors text-left flex flex-col gap-1.5 border"
        :class="previewVariantId === v.id
          ? 'border-amber-500/80 bg-amber-500/[0.08]'
          : v.selected
            ? 'border-[var(--text-primary)]/40 bg-black/[0.03] dark:bg-white/[0.04]'
            : 'border-[var(--hairline)] hover:bg-black/[0.025] dark:hover:bg-white/[0.03]'"
        @click="emit('preview', v.id)"
        @keydown.enter.prevent="emit('preview', v.id)"
      >
        <div class="relative rounded-lg overflow-hidden aspect-[16/9] bg-zinc-900/10 dark:bg-white/5 ff-img-outline">
          <img
            v-if="v.screenshotFile"
            :src="api.designVariantThumbUrl(runId, v.id, manifest.generatedAt)"
            :alt="v.title"
            loading="lazy"
            class="w-full h-full object-cover object-top"
          />
          <div v-else class="w-full h-full flex items-center justify-center gap-1.5 p-2" :style="{ backgroundColor: v.bgHex }">
            <span class="w-4 h-4 rounded-full" :style="{ backgroundColor: v.primaryHex }"></span>
            <span class="w-3 h-3 rounded-full" :style="{ backgroundColor: v.accentHex }"></span>
          </div>
          <span class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-white text-[9px] font-mono tabular-nums">
            {{ v.label }} · p={{ v.typicalityProb.toFixed(2) }}
          </span>
          <span v-if="v.typicalityProb <= 0.18" class="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-amber-500 text-zinc-950 text-[9px] font-semibold">
            {{ t('长尾创意', 'Long-Tail') }}
          </span>
        </div>

        <div class="min-w-0 space-y-0.5">
          <div class="flex items-center justify-between gap-1.5">
            <span class="text-[11px] font-semibold truncate">{{ v.title }}</span>
            <span
              class="text-[9px] font-mono tabular-nums text-[var(--text-muted)] shrink-0 px-1 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]"
              :title="variantScoreTooltip(v)"
            >{{ v.source === 'concept-fallback' ? t('初选', 'Pre') : t('实测', 'Score') }} {{ v.compositeScore }}</span>
          </div>
          <div class="text-[10px] text-[var(--text-muted)] truncate">{{ v.physicalMetaphor }}</div>
          <div class="flex items-center justify-between gap-1.5 pt-1">
            <span class="flex items-center gap-1 shrink-0">
              <span v-for="hex in [v.bgHex, v.primaryHex, v.accentHex]" :key="hex" class="w-2.5 h-2.5 rounded-full ff-img-outline" :style="{ backgroundColor: hex }"></span>
            </span>
            <button
              type="button"
              :disabled="busy"
              class="h-6 px-2 rounded-md text-[10px] font-medium ff-btn-primary disabled:opacity-50 shrink-0"
              @click.stop="emit('select', v.id)"
            >
              {{ t('以此精修全站', 'Adopt & Polish') }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
