<script setup lang="ts">
import { computed } from 'vue';
import { resolveDynamicAestheticBlueprint } from '../../../src/core/aesthetic-taxonomy.js';
import { resolveEditorialRecipe } from '../../../src/core/design/editorial-recipes.js';
import { resolveUxFlowBlueprints } from '../../../src/core/design/ux-flow-patterns.js';
import { t } from '../i18n/index.js';
import {
  translateEditorialRecipe,
  translateIconStyle,
  translateInteractionPattern,
  translateStyleFamily,
  translateUxFlow,
} from '../i18n/catalog-translations.js';

const props = defineProps<{ requirement: string; designNotes: string; imageCount: number }>();
const emit = defineEmits<{ appendDesignNote: [snippet: string, focusNotes?: boolean]; openImagePicker: [] }>();

const styleBoostChips = computed(() => [
  {
    label: t('+ 黑曜石 3D 舞台 + 面积图 (OKX/Phantom 风)', '+ Obsidian 3D Stage + Area Chart (OKX/Phantom)'),
    snippet: t('采用黑曜石分层玻璃与 1px 顶部高光棱线（拒绝廉价紫蓝渐变），首屏挂载 3D 飞线地球仪 + 渐变面积走势仪表卡 + 顶部实时跑马灯，特性区采用内嵌 SVG 架构微图的非对称 Bento 矩阵。', 'Use obsidian layered glass with 1px top highlights (no cheap purple-blue gradients), a 3D arc globe + gradient area chart card + live marquee, and an asymmetric Bento grid with inline SVG micro-diagrams.'),
  },
  {
    label: t('+ 暗色精密 Bento 矩阵 (Linear/Raycast 风)', '+ Dark Precision Bento (Linear/Raycast)'),
    snippet: t('采用石墨暗色空间精密质感与同心圆角，首屏挂载 WebGL 3D 晶体棱镜与 1.5px 激光细边框预览舱，搭配鼠标聚光灯 Bento 网格与 FLIP 平滑筛选过渡。', 'Use graphite dark spatial precision with concentric radii, a WebGL 3D crystal prism with 1.5px hairline preview frame, spotlight Bento cards, and smooth FLIP filter transitions.'),
  },
  {
    label: t('+ 明净极光商业品牌 (Stripe/Mercury 风)', '+ Crisp Light Aurora (Stripe/Mercury)'),
    snippet: t('采用明净云白画布搭配深岩灰高对比舞台岛与多层自然光学阴影，首屏融入 GPU 流体极光着色器与实时费率/ROI 交互测算卡。', 'Use a crisp cloud-white canvas with high-contrast slate stage islands, optical shadows, a subtle GPU aurora shader, and an interactive ROI calculator.'),
  },
  {
    label: t('+ 暖纸杂志高奢留白 (Aesop/Monocle 风)', '+ Warm Paper Editorial (Aesop/Monocle)'),
    snippet: t('采用暖纸画布与香槟铜克制强调色，拉大章节呼吸留白（88px+），搭配人文编辑排版与柔和 340ms 渐隐过渡，禁用任何刺眼霓虹旋转光效。', 'Use warm paper canvas with muted champagne-copper accents, generous 88px+ vertical rhythm, editorial typography, and soft 340ms transitions — zero neon glow.'),
  },
  {
    label: t('+ SSENSE 单色画廊 + 悬停预览', '+ SSENSE Gallery + Hover Preview'),
    snippet: t('采用 .ff-editorial-ssense 极冷白 1px 发丝线无阴影画廊网格，配合 [data-ff-line-mask] 逐行裁切标题入场与 [data-ff-hover-preview] 索引跟手微缩预览卡。', 'Use .ff-editorial-ssense cold-white 1px hairline borderless gallery with [data-ff-line-mask] reveals and [data-ff-hover-preview] cursor preview cards.'),
  },
  {
    label: t('+ 焦散 / 等高线 + 章节舞台', '+ Caustics / Contour + Chapter Stage'),
    snippet: t('背景使用纯数学 WebGL 着色器（caustics 水波焦散或 contour 精密等高线），搭配 [data-ff-chapter-stage] 滚动章节同步右侧主视觉与 [data-ff-state-svg] 状态机微动效。', 'Use pure-math WebGL caustics or topographic contour backdrop paired with [data-ff-chapter-stage] scroll sync and [data-ff-state-svg] state micro-motion.'),
  },
]);

const liveBlueprint = computed(() => resolveDynamicAestheticBlueprint(props.requirement || 'Modern Web App', props.designNotes || null));
const liveEditorial = computed(() => resolveEditorialRecipe(props.requirement || 'Modern Web App', props.designNotes || null));
const liveFlows = computed(() => resolveUxFlowBlueprints(props.requirement || 'Modern Web App'));

const signals = computed(() => {
  const txt = `${props.requirement}\n${props.designNotes}`.trim();
  return {
    hasRefUrl: /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i.test(txt),
    hasMoodboard: props.imageCount > 0,
    hasSurfaceOrLayout: /黑曜石|暖纸|极简|玻璃|毛玻璃|杂志|粗野|bento|非对称|画廊|双栏|高密度|留白|配色|obsidian|warm\s*paper|minimal|glass|frosted|editorial|brutalist|asymmetric|gallery|split|high-density|whitespace|palette|#[0-9a-fA-F]{6}/i.test(txt),
    hasMotionCue: /3d|地球仪|晶体|极光|webgl|跑马灯|流光|弹簧|聚光灯|动效|动画|视差|波浪|星云|陀螺|四极|flip|marquee|mesh|ribbon|rings|cosmos|blur-in|glow-border|globe|aurora|motion|parallax|spring/i.test(txt),
  };
});

const litSignalCount = computed(() => Number(signals.value.hasRefUrl) + Number(signals.value.hasMoodboard) + Number(signals.value.hasSurfaceOrLayout) + Number(signals.value.hasMotionCue));
const sigClass = (on: boolean) => on ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/30' : 'bg-slate-500/8 text-[var(--text-muted)]';
</script>

<template>
  <section :aria-label="t('高审美设计增强助手', 'Aesthetic Design Coach')" class="rounded-2xl p-3.5 surface-subtle ring-1 ring-slate-500/15 space-y-2.5 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="font-semibold text-[var(--text-primary)]">{{ t('AI 审美与动效实时路由', 'Live Aesthetic & Motion Routing') }}</span>
        <span class="px-2 py-0.5 rounded-md font-medium bg-teal-500/15 text-teal-800 dark:text-teal-300">{{ translateStyleFamily(liveBlueprint.family).shortName }} · {{ t('对标', 'ref') }} {{ liveBlueprint.family.exemplars }}</span>
      </div>
      <div class="flex items-center gap-1.5 text-[11px] tabular-nums text-[var(--text-muted)]">
        <span class="px-1.5 py-0.5 rounded bg-slate-500/10">{{ t('版式张力', 'Variance') }} {{ liveBlueprint.dials.variance }}/10</span>
        <span class="px-1.5 py-0.5 rounded bg-slate-500/10">{{ t('动效强度', 'Motion') }} {{ liveBlueprint.dials.motion }}/10</span>
        <span class="px-1.5 py-0.5 rounded bg-slate-500/10">{{ t('信息密度', 'Density') }} {{ liveBlueprint.dials.density }}/10</span>
      </div>
    </div>

    <p class="text-[11px] leading-relaxed text-[var(--text-muted)]">
      {{ t('点亮任意 1–2 项高审美线索（当前 ', 'Light up 1–2 aesthetic cues (active ') }}<span class="tabular-nums font-semibold text-teal-700 dark:text-teal-300">{{ litSignalCount }}/4</span>{{ t('）：① 对标网址 DNA ② 参考截图情绪板 ③ 材质与 Bento 密度 ④ 3D / 交互主视觉。', '): 1) Reference URL DNA, 2) Moodboard image, 3) Surface & Bento density, 4) Signature 3D / motion cue.') }}
    </p>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
      <button type="button" class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-left ff-press hover:bg-slate-500/15" :class="sigClass(signals.hasRefUrl)" @click="emit('appendDesignNote', t('参考对标网站视觉风格与层次：https://linear.app', 'Reference visual hierarchy & aesthetic DNA: https://linear.app'), true)">
        <span aria-hidden="true">{{ signals.hasRefUrl ? '●' : '○' }}</span>
        <span class="truncate">{{ signals.hasRefUrl ? t('已含对标网址 DNA', 'Ref URL attached') : t('+ 贴对标参考网址', '+ Reference URL') }}</span>
      </button>
      <button type="button" class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-left ff-press hover:bg-slate-500/15" :class="sigClass(signals.hasMoodboard)" @click="emit('openImagePicker')">
        <span aria-hidden="true">{{ signals.hasMoodboard ? '●' : '○' }}</span>
        <span class="truncate">{{ signals.hasMoodboard ? t(`已传 ${imageCount} 张参考图`, `${imageCount} image(s) added`) : t('+ 上传情绪板截图', '+ Moodboard Image') }}</span>
      </button>
      <div class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg" :class="sigClass(signals.hasSurfaceOrLayout)"><span aria-hidden="true">{{ signals.hasSurfaceOrLayout ? '●' : '○' }}</span><span class="truncate">{{ t('材质与 Bento 密度', 'Surface & Bento') }}</span></div>
      <div class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg" :class="sigClass(signals.hasMotionCue)"><span aria-hidden="true">{{ signals.hasMotionCue ? '●' : '○' }}</span><span class="truncate">{{ t('签名 3D / 动效主菜', '3D & Motion Cue') }}</span></div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
      <span class="font-medium text-[var(--text-primary)]">{{ t('底层交互/图标/3D 基因：', 'UX / Icon / 3D DNA:') }}</span>
      <span class="px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-800 dark:text-sky-300 font-mono">3D={{ liveBlueprint.recommendedWebglPreset }}</span>
      <span class="px-1.5 py-0.5 rounded bg-teal-500/12 text-teal-800 dark:text-teal-300" :title="translateEditorialRecipe(liveEditorial).name">Layout={{ translateEditorialRecipe(liveEditorial).shortName }}</span>
      <span v-if="liveFlows[0]" class="px-1.5 py-0.5 rounded bg-indigo-500/12 text-indigo-800 dark:text-indigo-300" :title="translateUxFlow(liveFlows[0]).name">Flow={{ translateUxFlow(liveFlows[0]).shortName }}</span>
      <span v-if="liveBlueprint.explicitMotionRequest" class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium">{{ t('丰富动效增强', 'Rich Motion') }}</span>
      <span class="px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-800 dark:text-amber-300" :title="`${translateIconStyle(liveBlueprint.recommendedIconStyle).name} (${liveBlueprint.recommendedIconStyle.githubRepo})`">Icon={{ liveBlueprint.recommendedIconStyle.id }}</span>
      <span v-for="ux in liveBlueprint.matchedInteractionPatterns.slice(0, 2)" :key="ux.id" class="px-1.5 py-0.5 rounded bg-slate-500/10 truncate max-w-[190px]" :title="`${translateInteractionPattern(ux).name} (${ux.githubRepo})`">{{ translateInteractionPattern(ux).shortLabel }}</span>
      <span v-for="lib in liveBlueprint.matchedMotionLibraries.slice(0, 2)" :key="lib.id" class="px-1.5 py-0.5 rounded bg-slate-500/10 truncate max-w-[180px]" :title="`${lib.name} (${lib.githubRepo})`">{{ lib.name.split('—')[0]?.trim() }}</span>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
      <span class="text-[11px] text-[var(--text-muted)]">{{ t('一键注入审美配方：', 'Style presets:') }}</span>
      <button v-for="chip in styleBoostChips" :key="chip.label" type="button" class="h-6 px-2 rounded-md text-[11px] font-medium bg-slate-500/10 hover:bg-teal-500/15 hover:text-teal-800 dark:hover:text-teal-200 ff-press" @click="emit('appendDesignNote', chip.snippet, false)">{{ chip.label }}</button>
    </div>
  </section>
</template>
