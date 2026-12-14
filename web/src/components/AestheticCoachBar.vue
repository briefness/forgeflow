<script setup lang="ts">
import { computed } from 'vue';
import { resolveDynamicAestheticBlueprint } from '../../../src/core/aesthetic-taxonomy.js';

const props = defineProps<{
  requirement: string;
  designNotes: string;
  imageCount: number;
}>();

const emit = defineEmits<{
  appendDesignNote: [snippet: string, focusNotes?: boolean];
  openImagePicker: [];
}>();

const STYLE_BOOST_CHIPS: readonly { label: string; snippet: string }[] = [
  {
    label: '+ 黑曜石 3D 舞台 + 面积图 (OKX/Phantom 风)',
    snippet:
      '采用黑曜石分层玻璃与 1px 顶部高光棱线（拒绝廉价紫蓝渐变），首屏挂载 3D 飞线地球仪 + 渐变面积走势仪表卡 + 顶部实时跑马灯，特性区采用内嵌 SVG 架构微图的非对称 Bento 矩阵。',
  },
  {
    label: '+ 暗色精密 Bento 矩阵 (Linear/Raycast 风)',
    snippet:
      '采用石墨暗色空间精密质感与同心圆角，首屏挂载 WebGL 3D 晶体棱镜与 1.5px 激光细边框预览舱，搭配鼠标聚光灯 Bento 网格与 FLIP 平滑筛选过渡。',
  },
  {
    label: '+ 明净极光商业品牌 (Stripe/Mercury 风)',
    snippet:
      '采用明净云白画布搭配深岩灰高对比舞台岛与多层自然光学阴影，首屏融入 GPU 流体极光着色器与实时费率/ROI 交互测算卡。',
  },
  {
    label: '+ 暖纸杂志高奢留白 (Aesop/Monocle 风)',
    snippet:
      '采用暖纸画布与香槟铜克制强调色，拉大章节呼吸留白（88px+），搭配人文编辑排版与柔和 340ms 渐隐过渡，禁用任何刺眼霓虹旋转光效。',
  },
];

const combinedText = computed(() => `${props.requirement}\n${props.designNotes}`.trim());

const liveBlueprint = computed(() =>
  resolveDynamicAestheticBlueprint(
    props.requirement || '现代 Web 应用',
    props.designNotes || null
  )
);

const signals = computed(() => {
  const txt = combinedText.value;
  return {
    hasRefUrl: /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i.test(txt),
    hasMoodboard: props.imageCount > 0,
    hasSurfaceOrLayout:
      /黑曜石|暖纸|极简|玻璃|毛玻璃|杂志|粗野|bento|非对称|画廊|双栏|高密度|留白|配色|#[0-9a-fA-F]{6}/i.test(
        txt
      ),
    hasMotionCue:
      /3d|地球仪|晶体|极光|webgl|跑马灯|流光|弹簧|聚光灯|动效|动画|视差|波浪|星云|陀螺|四极|flip|marquee|mesh|ribbon|rings|cosmos|blur-in|glow-border/i.test(
        txt
      ),
  };
});

const litSignalCount = computed(
  () =>
    Number(signals.value.hasRefUrl) +
    Number(signals.value.hasMoodboard) +
    Number(signals.value.hasSurfaceOrLayout) +
    Number(signals.value.hasMotionCue)
);
</script>

<template>
  <section
    aria-label="高审美设计增强助手"
    class="rounded-2xl p-3.5 surface-subtle ring-1 ring-slate-500/15 space-y-2.5 text-xs"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="font-semibold text-[var(--text-primary)]">AI 审美与动效实时路由</span>
        <span
          class="px-2 py-0.5 rounded-md font-medium bg-teal-500/15 text-teal-800 dark:text-teal-300"
        >
          {{ liveBlueprint.family.shortName }} · 对标 {{ liveBlueprint.family.exemplars }}
        </span>
      </div>
      <div class="flex items-center gap-1.5 text-[11px] tabular-nums text-[var(--text-muted)]">
        <span class="px-1.5 py-0.5 rounded bg-slate-500/10">
          版式张力 {{ liveBlueprint.dials.variance }}/10
        </span>
        <span class="px-1.5 py-0.5 rounded bg-slate-500/10">
          动效强度 {{ liveBlueprint.dials.motion }}/10
        </span>
        <span class="px-1.5 py-0.5 rounded bg-slate-500/10">
          信息密度 {{ liveBlueprint.dials.density }}/10
        </span>
      </div>
    </div>

    <p class="text-[11px] leading-relaxed text-[var(--text-muted)]">
      怎样让生成的页面一眼惊艳、不空洞？点亮下方任意
      <strong class="text-[var(--text-primary)]">1–2 项高审美线索</strong>（当前已点亮
      <span class="tabular-nums font-semibold text-teal-700 dark:text-teal-300"
        >{{ litSignalCount }}/4</span
      >）：① 贴 1 个欣赏的<strong>对标网址</strong>（自动抓取真站配色与圆角 DNA）；②
      传 1 张<strong>参考截图</strong>做情绪板；③ 指定<strong>材质与 Bento 图表密度</strong>；④
      点选<strong>3D/交互主视觉</strong>。
    </p>

    <!-- 4 Live Signal Indicators -->
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
      <button
        type="button"
        class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-left transition active:scale-[0.97]"
        :class="
          signals.hasRefUrl
            ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/30'
            : 'bg-slate-500/8 text-[var(--text-muted)] hover:bg-slate-500/15'
        "
        @click="emit('appendDesignNote', '参考对标网站视觉风格与层次：https://linear.app', true)"
      >
        <span aria-hidden="true">{{ signals.hasRefUrl ? '●' : '○' }}</span>
        <span class="truncate">{{ signals.hasRefUrl ? '已含对标网址 DNA' : '+ 贴对标参考网址' }}</span>
      </button>

      <button
        type="button"
        class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-left transition active:scale-[0.97]"
        :class="
          signals.hasMoodboard
            ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/30'
            : 'bg-slate-500/8 text-[var(--text-muted)] hover:bg-slate-500/15'
        "
        @click="emit('openImagePicker')"
      >
        <span aria-hidden="true">{{ signals.hasMoodboard ? '●' : '○' }}</span>
        <span class="truncate">{{
          signals.hasMoodboard ? `已传 ${imageCount} 张参考图` : '+ 上传情绪板截图'
        }}</span>
      </button>

      <div
        class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg"
        :class="
          signals.hasSurfaceOrLayout
            ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/30'
            : 'bg-slate-500/8 text-[var(--text-muted)]'
        "
      >
        <span aria-hidden="true">{{ signals.hasSurfaceOrLayout ? '●' : '○' }}</span>
        <span class="truncate">材质与 Bento 密度</span>
      </div>

      <div
        class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg"
        :class="
          signals.hasMotionCue
            ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/30'
            : 'bg-slate-500/8 text-[var(--text-muted)]'
        "
      >
        <span aria-hidden="true">{{ signals.hasMotionCue ? '●' : '○' }}</span>
        <span class="truncate">签名 3D / 动效主菜</span>
      </div>
    </div>

    <!-- Matched Motion, Icon & Interaction Aesthetic DNA Strip -->
    <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
      <span class="font-medium text-[var(--text-primary)]">底层交互/图标/3D 基因：</span>
      <span
        class="px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-800 dark:text-sky-300 font-mono"
      >
        3D={{ liveBlueprint.recommendedWebglPreset }}
      </span>
      <span
        v-if="liveBlueprint.explicitMotionRequest"
        class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium"
      >
        丰富动效增强
      </span>
      <span
        class="px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-800 dark:text-amber-300"
        :title="`${liveBlueprint.recommendedIconStyle.name} (${liveBlueprint.recommendedIconStyle.githubRepo})`"
      >
        Icon={{ liveBlueprint.recommendedIconStyle.id }}
      </span>
      <span
        v-for="ux in liveBlueprint.matchedInteractionPatterns.slice(0, 2)"
        :key="ux.id"
        class="px-1.5 py-0.5 rounded bg-slate-500/10 truncate max-w-[190px]"
        :title="`${ux.name} (${ux.githubRepo})`"
      >
        {{ ux.name.split(' ')[0] }}
      </span>
      <span
        v-for="lib in liveBlueprint.matchedMotionLibraries.slice(0, 2)"
        :key="lib.id"
        class="px-1.5 py-0.5 rounded bg-slate-500/10 truncate max-w-[180px]"
        :title="`${lib.name} (${lib.githubRepo})`"
      >
        {{ lib.name.split('—')[0]?.trim() }}
      </span>
    </div>

    <!-- 1-Click Style & Motion Recipe Chips -->
    <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
      <span class="text-[11px] text-[var(--text-muted)]">一键注入审美配方：</span>
      <button
        v-for="chip in STYLE_BOOST_CHIPS"
        :key="chip.label"
        type="button"
        class="h-6 px-2 rounded-md text-[11px] font-medium bg-slate-500/10 hover:bg-teal-500/15 hover:text-teal-800 dark:hover:text-teal-200 active:scale-[0.96] transition-[transform,background-color,color] duration-150"
        @click="emit('appendDesignNote', chip.snippet, false)"
      >
        {{ chip.label }}
      </button>
    </div>
  </section>
</template>
