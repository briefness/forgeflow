/**
 * Designer-Mindset Editorial Palette, Non-Generic Layout & Code Exemplar Registry (`src/core/design-exemplars.ts`).
 *
 * Distilled from Awwwards SOTD, Godly.website, Codrops, Lusion, Teenage Engineering, Monocle,
 * 21st.dev, Refero.design, and `make-interfaces-feel-better` optical engineering.
 *
 * Solves the 5 core aesthetic defects of conventional AI-generated UIs:
 *  1. Non-generic Layout Creativity (Swiss Blueprint + Crosshairs, Sticky Scrollytelling Split,
 *     Kinetic Zine Bento with 2-row vertical hero tiles, Industrial Instrument Deck).
 *  2. Editorial Color Stories (Carbon × Acid Volt, Obsidian × International Vermilion, Deep Emerald ×
 *     Brushed Champagne Gold, Raw Linen × Kiln Terracotta, Bone Paper × Klein Cobalt, Titanium × Amber) —
 *     breaking free from generic "dark navy + sky cyan" AI templates.
 *  3. Awwwards/Codrops Motion Choreography (GLSL Raymarched Liquid Metal, Torus-Knot Vortex, Caustic Silk,
 *     Split-Mask Kinetic Typography, Metallic Glare Tilt, Scroll-Synced Sticky Chapters).
 *  4. Strict Z-Index Layer Discipline (decorative canvas/grain strictly at z-index:-1, content at z-index:1).
 *  5. Zero Obvious Positioning/Padding Bugs (.ff-search-field, .ff-toolbar, concentric radii).
 */
import { resolveDynamicAestheticBlueprint, type WebglStagePresetId } from './aesthetic-taxonomy.js';

export interface DesignReferenceShowcase {
  id: string;
  name: string;
  source: string;
  signatureCraft: string;
}

export interface EditorialColorStory {
  id: string;
  name: string;
  inspiration: string;
  polarity: 'dark' | 'light';
  bg: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  primary: string;
  onPrimary: string;
  accent: string;
  text: string;
  muted: string;
  compatibleFamilies: readonly string[];
  recommendedShader: WebglStagePresetId;
}

export const DESIGN_INSPIRATION_BENCHMARKS: readonly DesignReferenceShowcase[] = [
  {
    id: 'apple-keynote-studio',
    name: 'Apple.com · Braun · Nothing — Studio Light, Scroll-Scrubbed Scale & Display Restraint',
    source: 'apple.com · nothing.tech · braun.de',
    signatureCraft:
      '纯净工作室瓷白 (`#fbfbfd`/`#f5f5f7`) 或纯黑 OLED (`#000`)、90-8-2 极度克制配色、大呼吸留白、随滚动缩放的焦点舞台 (`[data-ff-scroll-scale]`)、随滚动逐句点亮的宣言 (`[data-ff-text-scrub]`)、光圈幕布揭示 (`[data-ff-curtain]`) 与精密线稿自绘 (`[data-ff-svg-draw]`) — 绝不堆砌廉价霓虹边框与泛用 3D 球',
  },
  {
    id: 'linear-vercel-rauno',
    name: 'Linear · Vercel · Raycast · Rauno · Emil Kowalski — Monochrome Precision & Spring Craft',
    source: 'linear.app · vercel.com · rauno.me · emilkowal.ski',
    signatureCraft:
      '95% 中性灰阶 + 1px 发丝分割线 + 顶部微弱高光棱线、真实可操作产品视窗 (`.ff-window`)、macOS 邻近放大坞 (`[data-ff-dock]`)、FLIP 布局平滑重排 (`animateFlipLayout`) 与弹簧按压 (`scale(0.96)`)',
  },
  {
    id: 'aesop-pentagram-editorial',
    name: 'Aesop · Monocle · Pentagram · Stripe Press — Editorial Monograph & Bespoke Diagrams',
    source: 'aesop.com · pentagram.com · stripe.com · refero.design',
    signatureCraft:
      '馆藏暖纸/瑞士网格、非对称 65/35 杂志版式、吸顶章节叙事 (`[data-ff-scroll-story]`) 与贴合真实业务的定制 SVG/2D Canvas 动态数据可视化 (`[data-ff-svg-draw]`)',
  },
  {
    id: 'awwwards-lusion-spatial',
    name: 'Awwwards SOTD · Godly.website · Lusion · Codrops — Spatial 3D (ONLY when 3D/Creative Showcase)',
    source: 'awwwards.com · godly.website · lusion.co · tympanus.net/codrops',
    signatureCraft:
      '仅在明确需要 3D/空间艺术展示时启用单焦点 WebGL/GLSL (`data-ff-webgl`) + 遮罩动态排版 (`[data-ff-kinetic-text]`) + 金属反光倾斜 (`[data-ff-glare-card]`)',
  },
];

export const CURATED_EDITORIAL_PALETTES: readonly EditorialColorStory[] = [
  {
    id: 'carbon-acid-volt',
    name: '碳黑曜石 × 酸性电光青柠 (Carbon & Acid Volt)',
    inspiration: 'Lusion · Raycast · Awwwards Neo-Noir',
    polarity: 'dark',
    bg: '#090a0b',
    surface: '#111316',
    surfaceElevated: '#181b20',
    border: 'rgba(244, 245, 240, 0.09)',
    primary: '#d4ff00',
    onPrimary: '#090a0b',
    accent: '#4ade80',
    text: '#f4f5f0',
    muted: '#93999f',
    compatibleFamilies: ['obsidian-web3-liquidity', 'linear-spatial-product', 'apple-cinematic-hardware'],
    recommendedShader: 'liquid',
  },
  {
    id: 'obsidian-vermilion',
    name: '火山黑曜 × 国际朱红橙 (Obsidian & International Vermilion)',
    inspiration: 'Teenage Engineering · Braun · Bold Fintech',
    polarity: 'dark',
    bg: '#0b0a09',
    surface: '#151311',
    surfaceElevated: '#1e1a17',
    border: 'rgba(247, 243, 237, 0.09)',
    primary: '#ff4d1c',
    onPrimary: '#0b0a09',
    accent: '#f5c26b',
    text: '#f7f3ed',
    muted: '#a49a90',
    compatibleFamilies: ['obsidian-web3-liquidity', 'apple-cinematic-hardware', 'neo-brutalist-creative'],
    recommendedShader: 'vortex',
  },
  {
    id: 'emerald-champagne',
    name: '深松石绿黑 × 拉丝香槟金 (Sovereign Forest & Brushed Gold)',
    inspiration: 'Bottega · Private Wealth · Sovereign Protocol',
    polarity: 'dark',
    bg: '#06110d',
    surface: '#0d1d17',
    surfaceElevated: '#142a21',
    border: 'rgba(230, 194, 122, 0.14)',
    primary: '#e6c27a',
    onPrimary: '#06110d',
    accent: '#34d399',
    text: '#f5f2ea',
    muted: '#90a69b',
    compatibleFamilies: ['obsidian-web3-liquidity', 'stripe-atmospheric-fintech', 'luxury-editorial-atelier'],
    recommendedShader: 'silk',
  },
  {
    id: 'slate-copper-atelier',
    name: '冷岩板灰 × 锻打红铜 (Architectural Slate & Forged Copper)',
    inspiration: 'Linear · Vercel · Precision Cloud Infrastructure',
    polarity: 'dark',
    bg: '#0c0e11',
    surface: '#14171d',
    surfaceElevated: '#1b2028',
    border: 'rgba(241, 245, 249, 0.09)',
    primary: '#e08e5a',
    onPrimary: '#0c0e11',
    accent: '#94d2bd',
    text: '#f1f5f9',
    muted: '#94a0b2',
    compatibleFamilies: ['linear-spatial-product', 'swiss-precision-terminal'],
    recommendedShader: 'ribbon',
  },
  {
    id: 'smoked-plum-coral',
    name: '烟熏黑梅 × 日落电光珊瑚 (Smoked Aubergine & Solar Coral)',
    inspiration: 'Godly Creative Studio · Music & Interactive Showcase',
    polarity: 'dark',
    bg: '#0d0a0f',
    surface: '#17121b',
    surfaceElevated: '#211927',
    border: 'rgba(250, 245, 242, 0.09)',
    primary: '#ff6b4a',
    onPrimary: '#0d0a0f',
    accent: '#ffd166',
    text: '#faf5f2',
    muted: '#aa9cb0',
    compatibleFamilies: ['playful-tactile-consumer', 'neo-brutalist-creative', 'linear-spatial-product'],
    recommendedShader: 'liquid',
  },
  {
    id: 'bone-klein-cobalt',
    name: '馆藏骨白纸 × 克莱因钴蓝 (Archival Bone & Klein Cobalt)',
    inspiration: 'Pentagram · Swiss Editorial · Stripe Press',
    polarity: 'light',
    bg: '#f4f2ec',
    surface: '#ffffff',
    surfaceElevated: '#ebe7de',
    border: 'rgba(17, 17, 20, 0.1)',
    primary: '#0038ff',
    onPrimary: '#ffffff',
    accent: '#0f766e',
    text: '#111114',
    muted: '#5c606a',
    compatibleFamilies: ['stripe-atmospheric-fintech', 'calm-saas-workbench', 'swiss-precision-terminal'],
    recommendedShader: 'mesh',
  },
  {
    id: 'raw-linen-terracotta',
    name: '生宣亚麻暖白 × 窑变赤陶红 (Raw Linen & Kiln Terracotta)',
    inspiration: 'Aesop · Monocle · Kinfolk Architecture',
    polarity: 'light',
    bg: '#f7f3ec',
    surface: '#ffffff',
    surfaceElevated: '#efe9df',
    border: 'rgba(35, 29, 25, 0.1)',
    primary: '#c84b31',
    onPrimary: '#ffffff',
    accent: '#2d5a43',
    text: '#231d19',
    muted: '#6c6158',
    compatibleFamilies: ['luxury-editorial-atelier', 'playful-tactile-consumer', 'calm-saas-workbench'],
    recommendedShader: 'aurora',
  },
  {
    id: 'titanium-precision-amber',
    name: '阳极氧化钛银 × 精密仪表琥珀 (Anodized Titanium & Instrument Amber)',
    inspiration: 'Teenage Engineering OP-1 · Apple Hardware · Nothing',
    polarity: 'light',
    bg: '#ecece8',
    surface: '#f8f8f5',
    surfaceElevated: '#e2e2dc',
    border: 'rgba(20, 21, 24, 0.11)',
    primary: '#ff5c00',
    onPrimary: '#ffffff',
    accent: '#141518',
    text: '#141518',
    muted: '#5f6269',
    compatibleFamilies: ['apple-cinematic-hardware', 'swiss-precision-terminal', 'neo-brutalist-creative'],
    recommendedShader: 'rings',
  },
  {
    id: 'apple-studio-porcelain',
    name: '苹果工作室瓷白 × 视网膜深墨 (Apple Studio Porcelain)',
    inspiration: 'Apple.com · Dieter Rams Braun · Studio Daylight',
    polarity: 'light',
    bg: '#fbfbfd',
    surface: '#f5f5f7',
    surfaceElevated: '#ffffff',
    border: 'rgba(29, 29, 31, 0.08)',
    primary: '#1d1d1f',
    onPrimary: '#ffffff',
    accent: '#0071e3',
    text: '#1d1d1f',
    muted: '#6e6e73',
    compatibleFamilies: ['apple-cinematic-hardware', 'playful-tactile-consumer', 'calm-saas-workbench', 'stripe-atmospheric-fintech'],
    recommendedShader: 'none',
  },
  {
    id: 'apple-studio-oled',
    name: '苹果暗房纯黑 OLED × 钛灰银光 (Apple Pro Studio OLED)',
    inspiration: 'Apple Pro Keynote · Leica · Monochrome Luxury',
    polarity: 'dark',
    bg: '#000000',
    surface: '#111113',
    surfaceElevated: '#1c1c1e',
    border: 'rgba(255, 255, 255, 0.1)',
    primary: '#f5f5f7',
    onPrimary: '#000000',
    accent: '#2997ff',
    text: '#f5f5f7',
    muted: '#86868b',
    compatibleFamilies: ['apple-cinematic-hardware', 'linear-spatial-product'],
    recommendedShader: 'none',
  },
  {
    id: 'linear-pure-graphite',
    name: '黑曜石墨极简单色 × 镜面发丝白 (Linear & Vercel Monochrome)',
    inspiration: 'Linear · Vercel · Raycast · Cursor',
    polarity: 'dark',
    bg: '#090a0d',
    surface: '#101217',
    surfaceElevated: '#171a22',
    border: 'rgba(255, 255, 255, 0.085)',
    primary: '#f3f5f9',
    onPrimary: '#090a0d',
    accent: '#5e6ad2',
    text: '#f3f5f9',
    muted: '#8e98aa',
    compatibleFamilies: ['linear-spatial-product', 'calm-saas-workbench', 'swiss-precision-terminal'],
    recommendedShader: 'none',
  },
];

function deterministicStringHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Selects a non-generic, high-editorial color story as an inspiration seed matched to domain cues
 * and style family, automatically rotating away from recently used primary hexes when provided.
 */
export function selectEditorialPalette(
  requirement: string,
  designNotes?: string | null,
  avoidPrimaryHexes?: readonly string[]
): EditorialColorStory {
  const combined = `${requirement}\n${designNotes ?? ''}`;
  const lower = combined.toLowerCase();
  const bp = resolveDynamicAestheticBlueprint(requirement, designNotes);

  if (/苹果暗|oled|pro\s*黑|dark\s*apple|leica/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[9]!;
  }
  if (/苹果|apple|cupertino|keynote|macbook|iphone|vision\s*pro|陶瓷白|工作室白/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[8]!;
  }
  if (/linear|vercel|raycast|cursor|黑白极简|单色极简|monochrome/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[10]!;
  }
  if (/黑金|香槟金|私行|奢华|主权|gold|champagne|forest|emerald/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[2]!;
  }
  if (/酸性|荧光绿|赛博|volt|acid|lime|neon\s*green/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[0]!;
  }
  if (/朱红|橙红|工业风|teenage|braun|vermilion|orange/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[1]!;
  }
  if (/暖纸|赤陶|杂志|画册|亚麻|terracotta|linen|aesop|monocle/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[6]!;
  }
  if (/克莱因蓝|瑞士|浅色|骨白|klein|cobalt|swiss\s*light/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[5]!;
  }
  if (/钛银|铝合金|硬件|仪表|titanium|nothing|hardware/.test(lower)) {
    return CURATED_EDITORIAL_PALETTES[7]!;
  }

  const avoidSet = new Set((avoidPrimaryHexes ?? []).map((h) => h.trim().toLowerCase()));
  const pool = CURATED_EDITORIAL_PALETTES.filter((p) => p.compatibleFamilies.includes(bp.family.id));
  const freshPool = pool.filter((p) => !avoidSet.has(p.primary.toLowerCase()));
  const globalFresh = CURATED_EDITORIAL_PALETTES.filter((p) => !avoidSet.has(p.primary.toLowerCase()));
  const candidates =
    freshPool.length > 0 ? freshPool : pool.length > 0 ? pool : globalFresh.length > 0 ? globalFresh : CURATED_EDITORIAL_PALETTES;
  const idx = deterministicStringHash(`${bp.family.id}:${requirement.slice(0, 64)}`) % candidates.length;
  return candidates[idx]!;
}

export interface CompositionExemplar {
  id: string;
  title: string;
  applicableFamilies: readonly string[];
  spatialLaws: readonly string[];
  buildSkeleton: (palette: EditorialColorStory, shaderPreset: string) => string;
}

const COMPOSITION_EXEMPLARS: readonly CompositionExemplar[] = [
  {
    id: 'swiss-blueprint-kinetic-poster',
    title: '瑞士建筑蓝图网格 + 十字准星刻度 + GLSL 液态雕塑 + 跨行 Bento 2.0 (Godly / Lusion / Teenage)',
    applicableFamilies: ['obsidian-web3-liquidity', 'apple-cinematic-hardware'],
    spatialLaws: [
      '打破常规“左文右卡 + 4等分方格”套路：首屏采用 **建筑蓝图坐标网格 (`.ff-blueprint-grid`) + 四个顶角 `+` 十字准星刻度 (`.ff-crosshair`) + 65/35 非对称巨幅视觉焦点**，上方配 10px 宽字距微排版坐标标尺 (`INDEX 01 · LAT 35.67° · LIVE`)，右侧独立 `.ff-3d-stage` 挂载 **GLSL 液态金属雕塑 (`data-ff-webgl="liquid"`) / 3D 漩涡 (`"vortex"`) / 立体经纬地球 (`data-ff-globe`)**，绝不把特效压在文字上！',
      'Bento 2.0 必须有高度错落节奏：采用 **1 张跨 2 行竖向旗舰交互卡 (`grid-column: span 5; grid-row: span 2`)** 搭配右侧上/下错落排列的实时 SVG 面积图卡与控制面板，卡片启用 `[data-ff-glare-card]` 金属反光微倾 + `[data-ff-glow-border]` 1px 光标追随描边。',
      '双轨反向动态跑马灯 + 吸顶叙事分镜：用 `[data-ff-marquee]` + `[data-ff-marquee-reverse]` 制造电影级空间流动感，中段使用 **`[data-ff-scroll-story]` 左侧吸顶舞台 × 右侧叙事章节** 打破单调上下平铺。',
      '零样式/层级硬伤铁律：(1) 全部背景肌理/胶片颗粒 (`.ff-grain-overlay`) 锁定 `z-index: -1; pointer-events: none`，正文区块锁定 `position: relative; z-index: 1`；(2) 搜索框必用 `.ff-search-field`，工具栏筛选+排序必用 `.ff-toolbar` + `.ff-select-compact` 保持单行齐平；(3) 严禁在 `<main>`/`<section>` 上写 `mask-image`；(4) 严禁写 `i[data-ff-icon]::after` 空方框。',
    ],
    buildSkeleton: (p, shader) => `<!-- Creative Composition Archetype: Swiss Blueprint + Liquid WebGL + Asymmetric Vertical-Span Bento + Scroll Story -->
<div data-ff-scroll-progress></div>
<div class="ff-grain-overlay" aria-hidden="true"></div>
<header class="ff-nav-frosted">
  <div class="ff-container ff-between" style="height:64px">
    <a class="ff-row" href="#top"><span class="ff-icon-box"><i data-ff-icon="layers"></i></span><strong>BRAND</strong><span class="ff-micro-label">v2.4 · LIVE</span></a>
    <nav class="ff-row" data-ff-tabs>
      <a href="#markets" class="is-active">实时深度</a><a href="#story">核心机制</a><a href="#console">直觉演算</a>
    </nav>
    <div class="ff-row">
      <button type="button" class="ff-btn ff-btn-sm ff-btn-ghost" data-ff-modal-open="cmdkModal"><i data-ff-icon="search"></i><span>命令</span><kbd class="ff-kbd">⌘K</kbd></button>
      <button type="button" class="ff-btn ff-btn-sm ff-btn-primary" data-ff-magnetic data-ff-modal-open="actionModal"><span class="btn-label">立即体验</span><i data-ff-icon="arrow-up-right"></i></button>
    </div>
  </div>
</header>

<main class="ff-ambient-stage ff-content-layer" data-ff-grid-bg>
  <!-- 1. Exposed Architectural Blueprint Hero (65/35 Tension + Corner Crosshairs + Isolated Liquid/3D Stage) -->
  <section class="ff-container" style="padding-top:36px">
    <div class="ff-blueprint-grid ff-crosshair" style="display:grid;grid-template-columns:minmax(0,1.22fr) minmax(0,0.78fr);gap:0">
      <div class="ff-stack" style="padding:clamp(28px,4vw,48px);--ff-gap:22px;border-right:1px solid var(--ff-color-border)">
        <div class="ff-between">
          <span class="ff-micro-label"><span class="ff-status-dot"></span> INDEX 01 / LIQUIDITY PROTOCOL</span>
          <span class="ff-badge ff-badge-primary" data-ff-shimmer><i data-ff-icon="sparkles"></i> 亚秒级结算</span>
        </div>
        <h1 data-ff-kinetic-text style="font-size:clamp(2.2rem,3.8vw,3.35rem);line-height:1.12;letter-spacing:-0.025em;text-wrap:balance">打破常规的高张力品牌主标题</h1>
        <p class="ff-muted" style="max-width:54ch;text-wrap:pretty">精准、克制且直击业务价值的导语。</p>
        <div class="ff-row">
          <button type="button" class="ff-btn ff-btn-primary" data-ff-magnetic data-ff-modal-open="actionModal"><i data-ff-icon="zap"></i><span class="btn-label">开启模拟演练</span></button>
          <button type="button" class="ff-btn ff-btn-outline" data-ff-drawer-open="detailDrawer"><i data-ff-icon="shield-check"></i><span>储备证明</span></button>
        </div>
        <div class="ff-grid-3" style="margin-top:auto;padding-top:18px;border-top:1px solid var(--ff-color-border)">
          <div><div class="ff-micro-label">24H VOLUME</div><div class="ff-kpi-value ff-tabular" data-ff-ticker="28.4" data-ff-prefix="$" data-ff-suffix="B">$28.4B</div></div>
          <div><div class="ff-micro-label">FINALITY</div><div class="ff-kpi-value ff-tabular" data-ff-ticker="0.42" data-ff-suffix="s">0.42s</div></div>
          <div><div class="ff-micro-label">UPTIME</div><div class="ff-kpi-value ff-tabular" data-ff-ticker="99.98" data-ff-suffix="%">99.98%</div></div>
        </div>
      </div>
      <!-- Isolated Seamless Studio 3D Stage (NEVER overlaps text, NEVER wrapped in spinning laser borders!) -->
      <div class="ff-3d-stage ff-3d-stage-seamless" style="display:flex;flex-direction:column;justify-content:space-between">
        <canvas ${shader === 'globe' ? 'data-ff-globe' : `data-ff-webgl="${shader}"`} data-ff-primary="${p.primary}" data-ff-accent="${p.accent}" style="width:100%;height:360px;display:block"></canvas>
        <div class="ff-3d-hud ff-between">
          <span class="ff-row"><span class="ff-status-dot"></span><strong class="ff-tabular">64,280 TPS</strong></span>
          <span class="ff-micro-label">STUDIO GPU · 120FPS</span>
        </div>
      </div>
    </div>
  </section>

  <!-- 2. Aligned Search & Filter Toolbar (.ff-toolbar + .ff-search-field prevents broken wrapping/overflow!) -->
  <section id="markets" class="ff-container">
    <div class="ff-toolbar">
      <div class="ff-search-field"><i data-ff-icon="search"></i><input id="searchInput" class="ff-input" type="search" placeholder="搜索资产、代码或标签..." /></div>
      <div class="ff-toolbar-group">
        <div class="ff-row" data-ff-tabs><button type="button" class="ff-btn ff-btn-sm ff-btn-ghost is-active" data-filter="all">全部</button><button type="button" class="ff-btn ff-btn-sm ff-btn-ghost" data-filter="up">涨幅</button><button type="button" class="ff-btn ff-btn-sm ff-btn-ghost" data-filter="watch">自选</button></div>
        <select id="sortSelect" class="ff-select ff-select-compact" aria-label="排序方式"><option value="cap">按市值</option><option value="change">按涨幅</option></select>
      </div>
    </div>
    <!-- Variable-height Bento 2.0 Mosaic (span-5 2-row tall vertical focal card + span-7 right deck) -->
    <div class="ff-bento" data-ff-stagger-group>
      <article class="ff-bento-card ff-bento-span-5 ff-bento-row-2" data-ff-glare-card data-ff-glow-border><!-- Tall interactive live orderbook / swap console --></article>
      <article class="ff-bento-card ff-bento-span-7" data-ff-glare-card data-ff-glow-border><!-- Live SVG area curve & telemetry --></article>
      <article class="ff-bento-card ff-bento-span-7" data-ff-spotlight data-ff-glow-border><!-- Rich filterable market rows --></article>
    </div>
  </section>

  <!-- 3. Sticky Split Scrollytelling Section (Left sticky visual morphs as right chapters scroll!) -->
  <section id="story" class="ff-container ff-scroll-story" data-ff-scroll-story>
    <div class="ff-story-sticky ff-window" data-ff-glow-border>
      <div class="ff-window-bar"><div class="ff-window-dots"><span></span><span></span><span></span></div><span class="ff-window-title">architecture / live-proof</span></div>
      <div class="ff-window-body">
        <div data-ff-story-panel="0" class="is-active"><!-- Chapter 01 SVG diagram --></div>
        <div data-ff-story-panel="1"><!-- Chapter 02 SVG diagram --></div>
        <div data-ff-story-panel="2"><!-- Chapter 03 SVG diagram --></div>
      </div>
    </div>
    <div class="ff-stack" style="--ff-gap:20px">
      <article class="ff-bento-card ff-story-step is-active" data-ff-story-step="0"><span class="ff-micro-label">01 / CUSTODY</span><h3>章节一标题</h3></article>
      <article class="ff-bento-card ff-story-step" data-ff-story-step="1"><span class="ff-micro-label">02 / ROUTING</span><h3>章节二标题</h3></article>
      <article class="ff-bento-card ff-story-step" data-ff-story-step="2"><span class="ff-micro-label">03 / AUDIT</span><h3>章节三标题</h3></article>
    </div>
  </section>
</main>`,
  },
  {
    id: 'kinetic-zine-window-stage',
    title: '电影级动态排版 + 悬浮产品视窗 (.ff-window) + 反向双跑马灯 + 吸顶叙事 (Linear / Raycast / Lusion)',
    applicableFamilies: ['linear-spatial-product', 'stripe-atmospheric-fintech', 'playful-tactile-consumer', 'neo-brutalist-creative'],
    spatialLaws: [
      '首屏用 `[data-ff-kinetic-text]` 遮罩升起式大字标题 + 顶部微排版坐标条 + 居中沉浸式 `.ff-window` 真实产品视窗（视窗内部集成独立 WebGL 雕塑/流体着色器与可操作面板），拒绝干瘪三卡片！',
      '中段组合 **双轨反向跑马灯 (`[data-ff-marquee]` + `[data-ff-marquee-reverse]`)** 与 **跨行竖卡 Bento 2.0 (`.ff-bento-row-2` + `[data-ff-glare-card]`)** 创造强烈视觉节奏变化。',
      '严格层级与对齐：`.ff-search-field` 包裹搜索图标，`.ff-toolbar` 保持筛选胶囊与排序下拉同一基线，严禁 `<main>`/`<section>` 挂 `mask-image`。',
    ],
    buildSkeleton: (p, shader) => `<!-- Creative Composition Archetype: Kinetic Typography + Product Window + Dual Counter-Marquee + Sticky Story -->
<div data-ff-scroll-progress></div>
<div class="ff-grain-overlay" aria-hidden="true"></div>
<main class="ff-ambient-stage ff-content-layer" data-ff-grid-bg>
  <section class="ff-container" style="padding-top:72px">
    <div style="text-align:center;max-width:780px;margin:0 auto 36px" class="ff-stack">
      <div class="ff-row" style="justify-content:center"><span class="ff-badge ff-badge-primary" data-ff-shimmer><i data-ff-icon="sparkles"></i> EDITION 2026</span></div>
      <h1 data-ff-kinetic-text style="font-size:clamp(2.25rem,4vw,3.4rem);line-height:1.12;letter-spacing:-0.025em;text-wrap:balance">极具视觉记忆点的产品主张</h1>
      <p class="ff-muted" style="max-width:56ch;margin:0 auto">直接把可交互产品能力与视觉奇观放进首屏视窗。</p>
      <div class="ff-row" style="justify-content:center">
        <button type="button" class="ff-btn ff-btn-primary" data-ff-magnetic><i data-ff-icon="rocket"></i><span class="btn-label">立即启动</span></button>
        <button type="button" class="ff-btn ff-btn-outline" data-ff-modal-open="cmdkModal"><i data-ff-icon="command"></i><span>快捷命令</span><kbd class="ff-kbd">⌘K</kbd></button>
      </div>
    </div>
    <div class="ff-window" data-ff-glow-border>
      <div class="ff-window-bar"><div class="ff-window-dots"><span></span><span></span><span></span></div><span class="ff-window-title">studio / live-canvas</span><span class="ff-micro-label">120FPS · GPU</span></div>
      <div class="ff-window-body ff-hero-split" style="padding:24px;align-items:stretch">
        <div class="ff-3d-stage ff-3d-stage-seamless" style="min-height:320px"><canvas data-ff-webgl="${shader === 'none' || shader === 'globe' ? 'liquid' : shader}" data-ff-primary="${p.primary}" data-ff-accent="${p.accent}" style="width:100%;height:320px;display:block"></canvas></div>
        <div class="ff-stack" style="justify-content:space-between"><!-- Live interactive controls + SVG chart + instant metrics --></div>
      </div>
    </div>
  </section>
</main>`,
  },
  {
    id: 'editorial-monograph-and-precision-deck',
    title: '高奢建筑画册 / 瑞士精密命令台构图 (Monocle / Aesop / Attio / Linear App)',
    applicableFamilies: ['luxury-editorial-atelier', 'calm-saas-workbench', 'swiss-precision-terminal'],
    spatialLaws: [
      '用**画册级排版反差与 1px 建筑发丝线网格 (`.ff-blueprint-grid`)** 代替花哨装饰：大比例留白、极细 10px 大写元信息标签 (`.ff-micro-label`)、同心圆角、纯黑/纯白 1px 图像描边与 `⌘K` 命令面板。',
      '工具栏必用 `.ff-toolbar` + `.ff-search-field` + `.ff-select-compact`，保证零错位、零断行、零溢出。',
    ],
    buildSkeleton: () => `<!-- Creative Composition Archetype: Editorial Monograph / Precision Command Deck -->
<header class="ff-nav-frosted">
  <div class="ff-container ff-between" style="height:56px">
    <div class="ff-row"><span class="ff-icon-box"><i data-ff-icon="layers"></i></span><strong>ATELIER</strong></div>
    <div class="ff-toolbar-group">
      <div class="ff-search-field" style="width:240px"><i data-ff-icon="search"></i><input id="searchInput" class="ff-input" type="search" placeholder="快速检索..." /></div>
      <button type="button" class="ff-btn ff-btn-sm ff-btn-primary" data-ff-modal-open="createModal"><i data-ff-icon="plus"></i><span class="btn-label">新建</span></button>
    </div>
  </div>
</header>`,
  },
];

/**
 * Selects a bespoke, non-generic Editorial Color Story + Creative Composition Exemplar
 * and formats a Designer-Mindset Art Direction block for S2 Creative Director & S4 prompts.
 */
export function buildCreativeExemplarPromptBlock(
  requirement: string,
  designNotes?: string | null,
  avoidPrimaryHexes?: readonly string[]
): string {
  const bp = resolveDynamicAestheticBlueprint(requirement, designNotes);
  const palette = selectEditorialPalette(requirement, designNotes, avoidPrimaryHexes);
  const exemplar =
    COMPOSITION_EXEMPLARS.find((ex) => ex.applicableFamilies.includes(bp.family.id)) ??
    COMPOSITION_EXEMPLARS[0]!;

  // If user asked for a specific shader (e.g. globe/cosmos/rings), honor it; otherwise prefer the palette's flagship shader (`liquid`/`vortex`/`silk`)!
  const shaderChoice =
    bp.recommendedWebglPreset === 'none'
      ? 'none'
      : /地球|globe|全球/i.test(`${requirement}\n${designNotes ?? ''}`)
        ? 'globe'
        : bp.explicitMotionRequest && (bp.recommendedWebglPreset === 'prism' || bp.recommendedWebglPreset === 'globe')
          ? palette.recommendedShader
          : bp.recommendedWebglPreset !== 'prism'
            ? bp.recommendedWebglPreset
            : palette.recommendedShader;

  const benchmarkSummary = DESIGN_INSPIRATION_BENCHMARKS.map(
    (b) => `  * ${b.name} (${b.source}): ${b.signatureCraft}`
  ).join('\n');
  const lawsSummary = exemplar.spatialLaws.map((law, i) => `  ${i + 1}) ${law}`).join('\n');

  return [
    '=== DESIGNER MINDSET & AWWWARDS / GODLY / CODROPS ART DIRECTION ===',
    'Think like an Awwwards Site-of-the-Day Art Director — invent a bespoke visual identity for THIS specific project. NEVER copy a fixed template or default to generic "dark navy + sky cyan (#38bdf8/#2dd4bf)"!',
    '\n1. Bespoke Editorial Color Story (NON-BINDING INSPIRATION SEED — customize hues/contrast freely for this brand, or invent a fresher bespoke palette with WCAG AA >= 4.5 contrast):',
    `  * Mood Seed: ${palette.name} (Inspiration: ${palette.inspiration} | Polarity: ${palette.polarity})`,
    `  * Starting Seed Tokens: --ff-color-bg: ${palette.bg}; --ff-color-surface: ${palette.surface}; --ff-color-surface-2: ${palette.surfaceElevated}; --ff-color-border: ${palette.border}; --ff-color-primary: ${palette.primary}; --ff-color-on-primary: ${palette.onPrimary}; --ff-color-accent: ${palette.accent}; --ff-color-text: ${palette.text}; --ff-color-text-muted: ${palette.muted};`,
    `  * Optional 3D / GLSL Centerpiece: ${shaderChoice === 'none' ? 'NONE (editorial/precision domain)' : shaderChoice === 'globe' ? 'canvas[data-ff-globe] (upgraded 3D graticule + comet flight arcs)' : `canvas[data-ff-webgl="${shaderChoice}"] (choose freely from 9 GPU shaders: liquid | vortex | silk | mesh | aurora | ribbon | rings | prism | cosmos, or craft a bespoke interactive SVG/Canvas centerpiece)`}`,
    '\n2. Curated GitHub & Design-Site Visual Benchmarks (21st.dev · Awwwards · Godly · Codrops · Refero · Make-Interfaces-Feel-Better):',
    benchmarkSummary,
    `\n3. Composable Spatial Pattern Reference [${exemplar.title}] (REMIX freely — never clone verbatim across projects!):`,
    lawsSummary,
    '\n4. Composable High-Craft Structural Blueprint (primitive syntax reference — invent your own section rhythm, custom SVG schematics, and authentic domain UI):',
    '```html',
    exemplar.buildSkeleton(palette, shaderChoice),
    '```',
  ].join('\n');
}
