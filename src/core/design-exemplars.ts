import { resolveDynamicAestheticBlueprint, type WebglStagePresetId } from './aesthetic-taxonomy.js';

export interface DesignReferenceShowcase { id: string; name: string; source: string; signatureCraft: string; }
export interface EditorialColorStory {
  id: string; name: string; inspiration: string; polarity: 'dark' | 'light';
  bg: string; surface: string; surfaceElevated: string; border: string;
  primary: string; onPrimary: string; accent: string; text: string; muted: string;
  compatibleFamilies: readonly string[]; recommendedShader: WebglStagePresetId;
}
export interface CompositionExemplar {
  id: string; title: string; applicableFamilies: readonly string[];
  spatialLaws: readonly string[]; buildSkeleton: (palette: EditorialColorStory, shaderPreset: string) => string;
}

export const DESIGN_INSPIRATION_BENCHMARKS: readonly DesignReferenceShowcase[] = [
  { id: 'apple-keynote-studio', name: 'Apple.com · Braun · Nothing — Studio Light & Display Restraint', source: 'apple.com · nothing.tech · braun.de', signatureCraft: '工作室瓷白/纯黑 OLED、90-8-2 克制配色、[data-ff-scroll-scale]、[data-ff-text-scrub]、[data-ff-curtain] 与 [data-ff-svg-draw]' },
  { id: 'linear-vercel-rauno', name: 'Linear · Vercel · Raycast · Rauno · Emil Kowalski — Monochrome & Spring Craft', source: 'linear.app · vercel.com · rauno.me · emilkowal.ski', signatureCraft: '95% 中性灰阶 + 1px 发丝分割线、可操作产品视窗 (.ff-window)、[data-ff-dock]、animateFlipLayout 与弹簧按压' },
  { id: 'aesop-pentagram-editorial', name: 'Aesop · Monocle · Pentagram · Stripe Press — Editorial Monograph', source: 'aesop.com · pentagram.com · stripe.com · refero.design', signatureCraft: '馆藏暖纸/瑞士网格、非对称 65/35 版式、[data-ff-scroll-story] 与定制 SVG/2D Canvas 可视化' },
  { id: 'awwwards-lusion-spatial', name: 'Awwwards SOTD · Godly · Lusion · Codrops — Spatial 3D', source: 'awwwards.com · godly.website · lusion.co · tympanus.net/codrops', signatureCraft: '仅在明确需要 3D/空间展示时启用单焦点 WebGL (`data-ff-webgl`) + [data-ff-kinetic-text] + [data-ff-glare-card]' },
];

type PaletteTuple = [string, string, string, 'dark' | 'light', string, string, string, string, string, string, string, string, string, string[], WebglStagePresetId];
const RAW_PALETTES: PaletteTuple[] = [
  ['carbon-acid-volt', '碳黑曜石 × 酸性电光青柠 (Carbon & Acid Volt)', 'Lusion · Raycast', 'dark', '#090a0b', '#111316', '#181b20', 'rgba(244, 245, 240, 0.09)', '#d4ff00', '#090a0b', '#4ade80', '#f4f5f0', '#93999f', ['obsidian-web3-liquidity', 'linear-spatial-product', 'apple-cinematic-hardware'], 'liquid'],
  ['obsidian-vermilion', '火山黑曜 × 国际朱红橙 (Obsidian & International Vermilion)', 'Teenage Engineering · Braun', 'dark', '#0b0a09', '#151311', '#1e1a17', 'rgba(247, 243, 237, 0.09)', '#ff4d1c', '#0b0a09', '#f5c26b', '#f7f3ed', '#a49a90', ['obsidian-web3-liquidity', 'apple-cinematic-hardware', 'neo-brutalist-creative'], 'vortex'],
  ['emerald-champagne', '深松石绿黑 × 拉丝香槟金 (Sovereign Forest & Brushed Gold)', 'Bottega · Private Wealth', 'dark', '#06110d', '#0d1d17', '#142a21', 'rgba(230, 194, 122, 0.14)', '#e6c27a', '#06110d', '#34d399', '#f5f2ea', '#90a69b', ['obsidian-web3-liquidity', 'stripe-atmospheric-fintech', 'luxury-editorial-atelier'], 'silk'],
  ['slate-copper-atelier', '冷岩板灰 × 锻打红铜 (Architectural Slate & Forged Copper)', 'Linear · Vercel', 'dark', '#0c0e11', '#14171d', '#1b2028', 'rgba(241, 245, 249, 0.09)', '#e08e5a', '#0c0e11', '#94d2bd', '#f1f5f9', '#94a0b2', ['linear-spatial-product', 'swiss-precision-terminal'], 'ribbon'],
  ['smoked-plum-coral', '烟熏黑梅 × 日落电光珊瑚 (Smoked Aubergine & Solar Coral)', 'Godly Creative Studio', 'dark', '#0d0a0f', '#17121b', '#211927', 'rgba(250, 245, 242, 0.09)', '#ff6b4a', '#0d0a0f', '#ffd166', '#faf5f2', '#aa9cb0', ['playful-tactile-consumer', 'neo-brutalist-creative', 'linear-spatial-product'], 'liquid'],
  ['bone-klein-cobalt', '馆藏骨白纸 × 克莱因钴蓝 (Archival Bone & Klein Cobalt)', 'Pentagram · Swiss Editorial', 'light', '#f4f2ec', '#ffffff', '#ebe7de', 'rgba(17, 17, 20, 0.1)', '#0038ff', '#ffffff', '#0f766e', '#111114', '#5c606a', ['stripe-atmospheric-fintech', 'calm-saas-workbench', 'swiss-precision-terminal'], 'mesh'],
  ['raw-linen-terracotta', '生宣亚麻暖白 × 窑变赤陶红 (Raw Linen & Kiln Terracotta)', 'Aesop · Monocle', 'light', '#f7f3ec', '#ffffff', '#efe9df', 'rgba(35, 29, 25, 0.1)', '#c84b31', '#ffffff', '#2d5a43', '#231d19', '#6c6158', ['luxury-editorial-atelier', 'playful-tactile-consumer', 'calm-saas-workbench'], 'aurora'],
  ['titanium-precision-amber', '阳极氧化钛银 × 精密仪表琥珀 (Anodized Titanium & Instrument Amber)', 'Teenage Engineering · Nothing', 'light', '#ecece8', '#f8f8f5', '#e2e2dc', 'rgba(20, 21, 24, 0.11)', '#ff5c00', '#ffffff', '#141518', '#141518', '#5f6269', ['apple-cinematic-hardware', 'swiss-precision-terminal', 'neo-brutalist-creative'], 'rings'],
  ['apple-studio-porcelain', '苹果工作室瓷白 × 视网膜深墨 (Apple Studio Porcelain)', 'Apple.com · Dieter Rams', 'light', '#fbfbfd', '#f5f5f7', '#ffffff', 'rgba(29, 29, 31, 0.08)', '#1d1d1f', '#ffffff', '#0071e3', '#1d1d1f', '#6e6e73', ['apple-cinematic-hardware', 'playful-tactile-consumer', 'calm-saas-workbench', 'stripe-atmospheric-fintech'], 'none'],
  ['apple-studio-oled', '苹果暗房纯黑 OLED × 钛灰银光 (Apple Pro Studio OLED)', 'Apple Pro Keynote · Leica', 'dark', '#000000', '#111113', '#1c1c1e', 'rgba(255, 255, 255, 0.1)', '#f5f5f7', '#000000', '#2997ff', '#f5f5f7', '#86868b', ['apple-cinematic-hardware', 'linear-spatial-product'], 'none'],
  ['linear-pure-graphite', '黑曜石墨极简单色 × 镜面发丝白 (Linear & Vercel Monochrome)', 'Linear · Vercel · Raycast', 'dark', '#090a0d', '#101217', '#171a22', 'rgba(255, 255, 255, 0.085)', '#f3f5f9', '#090a0d', '#5e6ad2', '#f3f5f9', '#8e98aa', ['linear-spatial-product', 'calm-saas-workbench', 'swiss-precision-terminal'], 'none'],
];

export const CURATED_EDITORIAL_PALETTES: readonly EditorialColorStory[] = RAW_PALETTES.map(
  ([id, name, inspiration, polarity, bg, surface, surfaceElevated, border, primary, onPrimary, accent, text, muted, compatibleFamilies, recommendedShader]) =>
    ({ id, name, inspiration, polarity, bg, surface, surfaceElevated, border, primary, onPrimary, accent, text, muted, compatibleFamilies, recommendedShader })
);

const PALETTE_RULES: [RegExp, number][] = [
  [/苹果暗|oled|pro\s*黑|dark\s*apple|leica/, 9],
  [/苹果|apple|cupertino|keynote|macbook|iphone|vision\s*pro|陶瓷白|工作室白/, 8],
  [/linear|vercel|raycast|cursor|黑白极简|单色极简|monochrome/, 10],
  [/黑金|香槟金|私行|奢华|主权|gold|champagne|forest|emerald/, 2],
  [/酸性|荧光绿|赛博|volt|acid|lime|neon\s*green/, 0],
  [/朱红|橙红|工业风|teenage|braun|vermilion|orange/, 1],
  [/暖纸|赤陶|杂志|画册|亚麻|terracotta|linen|aesop|monocle/, 6],
  [/克莱因蓝|瑞士|浅色|骨白|klein|cobalt|swiss\s*light/, 5],
  [/钛银|铝合金|硬件|仪表|titanium|nothing|hardware/, 7],
];

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return Math.abs(h); };

export function selectEditorialPalette(
  requirement: string,
  designNotes?: string | null,
  avoidPrimaryHexes?: readonly string[],
  opts?: { preferredPolarity?: 'dark' | 'light'; creativity?: number; workspaceSeed?: string },
): EditorialColorStory {
  const lower = `${requirement}\n${designNotes ?? ''}`.toLowerCase();
  const explicit = PALETTE_RULES.find(([re]) => re.test(lower));
  if (explicit) return CURATED_EDITORIAL_PALETTES[explicit[1]]!;
  const bp = resolveDynamicAestheticBlueprint(requirement, designNotes);
  const avoid = new Set((avoidPrimaryHexes ?? []).map((h) => h.trim().toLowerCase()));
  const matchPol = (list: readonly EditorialColorStory[]) => {
    if (!opts?.preferredPolarity) return list;
    const sub = list.filter((p) => p.polarity === opts.preferredPolarity);
    return sub.length > 0 ? sub : list;
  };
  const pool = matchPol(CURATED_EDITORIAL_PALETTES.filter((p) => p.compatibleFamilies.includes(bp.family.id)));
  const fresh = pool.filter((p) => !avoid.has(p.primary.toLowerCase()));
  const globalPolFresh = matchPol(CURATED_EDITORIAL_PALETTES).filter((p) => !avoid.has(p.primary.toLowerCase()));
  const cands = fresh.length ? fresh : globalPolFresh.length ? globalPolFresh : pool.length ? pool : matchPol(CURATED_EDITORIAL_PALETTES);
  const extraParts = [
    opts?.preferredPolarity ?? '',
    opts?.creativity !== undefined && opts.creativity !== 50 ? `c${opts.creativity}` : '',
    opts?.workspaceSeed ?? '',
  ].filter(Boolean);
  const hashInput = extraParts.length > 0
    ? `${bp.family.id}:${requirement.slice(0, 64)}:${extraParts.join(':')}`
    : `${bp.family.id}:${requirement.slice(0, 64)}`;
  return cands[hash(hashInput) % cands.length]!;
}

const EXEMPLARS: readonly CompositionExemplar[] = [
  {
    id: 'swiss-blueprint-kinetic-poster',
    title: '瑞士建筑蓝图网格 + 十字准星刻度 + GLSL 液态雕塑 + 跨行 Bento 2.0 (Godly / Lusion / Teenage)',
    applicableFamilies: ['obsidian-web3-liquidity', 'apple-cinematic-hardware'],
    spatialLaws: [
      '采用 `.ff-blueprint-grid` + `.ff-crosshair` + 65/35 非对称构图，右侧 `.ff-3d-stage-seamless` 挂载单焦点 WebGL/Globe，绝不压盖文字。',
      'Bento 2.0 采用跨 2 行旗舰卡 (`.ff-bento-row-2`) + `[data-ff-glare-card]` + `[data-ff-glow-border]`，搭配 `[data-ff-scroll-story]` 吸顶叙事。',
      '层级铁律：`.ff-grain-overlay` 锁 `z-index:-1`，搜索用 `.ff-search-field`，工具栏用 `.ff-toolbar`，严禁 `<main>`/`<section>` 挂 `mask-image`。',
    ],
    buildSkeleton: (p, shader) => `<div data-ff-scroll-progress></div>
<header class="ff-nav-frosted"><div class="ff-container ff-between" style="height:64px"><strong>BRAND</strong><nav class="ff-row" data-ff-tabs><a href="#markets" class="is-active">实时深度</a><a href="#story">核心机制</a></nav><button type="button" class="ff-btn ff-btn-sm ff-btn-primary" data-ff-modal-open="actionModal"><span class="btn-label">立即体验</span></button></div></header>
<main class="ff-ambient-stage ff-content-layer" data-ff-grid-bg>
  <section class="ff-container"><div class="ff-blueprint-grid ff-crosshair"><div class="ff-stack"><h1 data-ff-kinetic-text>品牌主标题</h1><p class="ff-muted">精准导语。</p><div class="ff-kpi-value ff-tabular" data-ff-ticker="28.4" data-ff-prefix="$" data-ff-suffix="B">$28.4B</div></div><div class="ff-3d-stage ff-3d-stage-seamless"><canvas ${shader === 'globe' ? 'data-ff-globe' : `data-ff-webgl="${shader}"`} data-ff-primary="${p.primary}" data-ff-accent="${p.accent}"></canvas></div></div></section>
  <section id="markets" class="ff-container"><div class="ff-toolbar"><div class="ff-search-field"><i data-ff-icon="search"></i><input id="searchInput" class="ff-input" type="search" placeholder="搜索..." /></div></div><div class="ff-bento" data-ff-stagger-group><article class="ff-bento-card ff-bento-span-5 ff-bento-row-2" data-ff-glare-card></article><article class="ff-bento-card ff-bento-span-7" data-ff-spotlight></article></div></section>
</main>`,
  },
  {
    id: 'kinetic-zine-window-stage',
    title: '电影级动态排版 + 悬浮产品视窗 (.ff-window) + 吸顶叙事 (Linear / Raycast / Lusion)',
    applicableFamilies: ['linear-spatial-product', 'stripe-atmospheric-fintech', 'playful-tactile-consumer', 'neo-brutalist-creative'],
    spatialLaws: [
      '首屏用 `[data-ff-kinetic-text]` + 居中沉浸式 `.ff-window` 可操作产品视窗。',
      '工具栏必用 `.ff-toolbar` + `.ff-search-field` + `.ff-select-compact`，严禁 `<main>`/`<section>` 挂 `mask-image`。',
    ],
    buildSkeleton: (p, shader) => `<main class="ff-ambient-stage ff-content-layer" data-ff-grid-bg><section class="ff-container"><h1 data-ff-kinetic-text>产品主张</h1><div class="ff-window" data-ff-glow-border><div class="ff-window-bar"><div class="ff-window-dots"><span></span><span></span><span></span></div><span class="ff-window-title">studio / live-canvas</span></div><div class="ff-window-body ff-hero-split"><div class="ff-3d-stage ff-3d-stage-seamless"><canvas data-ff-webgl="${shader === 'none' || shader === 'globe' ? 'liquid' : shader}" data-ff-primary="${p.primary}" data-ff-accent="${p.accent}"></canvas></div></div></div></section></main>`,
  },
  {
    id: 'editorial-monograph-and-precision-deck',
    title: '高奢建筑画册 / 瑞士精密命令台构图 (Monocle / Aesop / Attio / Linear App)',
    applicableFamilies: ['luxury-editorial-atelier', 'calm-saas-workbench', 'swiss-precision-terminal'],
    spatialLaws: ['1px 建筑发丝线网格 (`.ff-blueprint-grid`)、大比例留白、`.ff-micro-label` 与 `⌘K` 命令面板。', '工具栏必用 `.ff-toolbar` + `.ff-search-field` + `.ff-select-compact`。'],
    buildSkeleton: () => `<header class="ff-nav-frosted"><div class="ff-container ff-between" style="height:56px"><strong>ATELIER</strong><div class="ff-toolbar-group"><div class="ff-search-field"><i data-ff-icon="search"></i><input id="searchInput" class="ff-input" type="search" placeholder="快速检索..." /></div><button type="button" class="ff-btn ff-btn-sm ff-btn-primary" data-ff-modal-open="createModal"><span class="btn-label">新建</span></button></div></div></header>`,
  },
];

export function buildCreativeExemplarPromptBlock(requirement: string, designNotes?: string | null, avoidPrimaryHexes?: readonly string[]): string {
  const bp = resolveDynamicAestheticBlueprint(requirement, designNotes);
  const palette = selectEditorialPalette(requirement, designNotes, avoidPrimaryHexes);
  const ex = EXEMPLARS.find((e) => e.applicableFamilies.includes(bp.family.id)) ?? EXEMPLARS[0]!;
  const shader = bp.recommendedWebglPreset === 'none' ? 'none'
    : /地球|globe|全球/i.test(`${requirement}\n${designNotes ?? ''}`) ? 'globe'
      : bp.explicitMotionRequest && (bp.recommendedWebglPreset === 'prism' || bp.recommendedWebglPreset === 'globe') ? palette.recommendedShader
        : bp.recommendedWebglPreset !== 'prism' ? bp.recommendedWebglPreset : palette.recommendedShader;

  return [
    '=== DESIGNER MINDSET & AWWWARDS / GODLY / 21ST.DEV / CODROPS ART DIRECTION ===',
    `1. Bespoke Editorial Color Story Seed: ${palette.name} (${palette.inspiration} | ${palette.polarity}) — --ff-color-bg: ${palette.bg}; --ff-color-surface: ${palette.surface}; --ff-color-surface-2: ${palette.surfaceElevated}; --ff-color-border: ${palette.border}; --ff-color-primary: ${palette.primary}; --ff-color-on-primary: ${palette.onPrimary}; --ff-color-accent: ${palette.accent}; --ff-color-text: ${palette.text}; --ff-color-text-muted: ${palette.muted};`,
    `   Optional 3D Centerpiece: ${shader === 'none' ? 'NONE' : shader === 'globe' ? 'canvas[data-ff-globe]' : `canvas[data-ff-webgl="${shader}"]`}`,
    '2. Visual Benchmarks (21st.dev · Awwwards · Godly.website):',
    ...DESIGN_INSPIRATION_BENCHMARKS.map((b) => `  * ${b.name} (${b.source}): ${b.signatureCraft}`),
    `3. Composable Spatial Pattern [${ex.title}]:`,
    ...ex.spatialLaws.map((l, i) => `  ${i + 1}) ${l}`),
    '4. Structural Primitive Reference:\n```html\n' + ex.buildSkeleton(palette, shader) + '\n```',
  ].join('\n');
}
