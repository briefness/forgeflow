/**
 * Cross-Disciplinary Editorial Layout & Typography Recipes (`src/core/design/editorial-recipes.ts`).
 * Isomorphic (browser- and Node-safe, zero `node:*` imports).
 * Distilled from SSENSE, Kinfolk, It's Nice That, Minimal Gallery, and Fonts In Use into real CSS classes.
 */

export type EditorialRecipeId =
  | 'ssense-monochrome-gallery'
  | 'kinfolk-archival-editorial'
  | 'its-nice-that-zine-grid'
  | 'minimal-gallery-index'
  | 'fonts-in-use-typographic-poster'
  | 'precision-instrument-deck';

export interface EditorialRecipe {
  id: EditorialRecipeId;
  name: string;
  shortName: string;
  sourceBenchmarks: string;
  cssClass: string;
  gridLaw: string;
  typographyScaleRule: string;
  antiTemplateRule: string;
  recommendedPrimitives: readonly string[];
  cssTokens: Readonly<Record<string, string>>;
}

export const EDITORIAL_RECIPES: readonly EditorialRecipe[] = [
  {
    id: 'ssense-monochrome-gallery',
    name: '极冷白无边框画廊 (SSENSE Monochrome Gallery)',
    shortName: 'SSENSE 单色画廊',
    sourceBenchmarks: 'SSENSE · Jil Sander · Minimal Gallery',
    cssClass: 'ff-editorial-ssense',
    gridLaw: '1px 发丝线精密画廊网格（允许 1px 顶部高光边与克制接触阴影），左右 1fr/3fr 规格索引栏 + 4 列齐边陈列',
    typographyScaleRule: '中英混排紧字距无衬线，11px 大写等宽索引编号与 13px 克制正文形成画廊级秩序',
    antiTemplateRule: '禁用浮夸彩色按钮渐变与多余装饰图标；以同极性 4 阶表面层级、留白与齐边线建立高级感',
    recommendedPrimitives: ['[data-ff-hover-preview]', '[data-ff-line-mask]', '[data-ff-tabs]'],
    cssTokens: {
      '--ff-editorial-gap': '0px',
      '--ff-editorial-measure': '64ch',
      '--ff-editorial-h1-size': 'clamp(2rem, 3.2vw, 2.85rem)',
      '--ff-editorial-tracking': '-0.03em',
    },
  },
  {
    id: 'kinfolk-archival-editorial',
    name: '人文杂志不对称展板 (Kinfolk Archival Editorial)',
    shortName: 'Kinfolk 画册排版',
    sourceBenchmarks: 'Kinfolk · Aesop · Monocle',
    cssClass: 'ff-editorial-kinfolk',
    gridLaw: '62/38 不对称图文展板，章节垂直呼吸间距 >= 88px，正文严格限制 62ch 最佳阅读宽度',
    typographyScaleRule: '衬线展示标题（Georgia / Noto Serif SC）配 1.72 行高无衬线正文与 11px 大写元信息',
    antiTemplateRule: '禁用霓虹发光、密集仪表卡片墙与浮夸 3D 球；让克制纸感留白与摄影比例说话',
    recommendedPrimitives: ['[data-ff-curtain]', '[data-ff-chapter-stage]', '[data-ff-line-mask]'],
    cssTokens: {
      '--ff-editorial-gap': 'clamp(36px, 5vw, 72px)',
      '--ff-editorial-measure': '60ch',
      '--ff-editorial-h1-size': 'clamp(2.15rem, 3.8vw, 3.25rem)',
      '--ff-editorial-tracking': '-0.02em',
    },
  },
  {
    id: 'its-nice-that-zine-grid',
    name: '印刷破格创意刊物网格 (It\'s Nice That Zine Grid)',
    shortName: 'Zine 破格刊物',
    sourceBenchmarks: 'It\'s Nice That · Cargo · Are.na',
    cssClass: 'ff-editorial-zine',
    gridLaw: '12 列破格刊物排布（5/7、4/4/4 与 8/4 交替节奏），配编号色块锚点与 1px 墨线分隔',
    typographyScaleRule: '高反差展示标题与紧凑双栏导语，序号统一 tabular-nums 等宽对齐',
    antiTemplateRule: '禁用三列等高纯文字黑框与廉价蓝紫渐变；每行必须有明确主次比例变化',
    recommendedPrimitives: ['[data-ff-card-stack]', '[data-ff-hover-preview]', '[data-ff-line-mask]'],
    cssTokens: {
      '--ff-editorial-gap': 'clamp(16px, 2.2vw, 28px)',
      '--ff-editorial-measure': '68ch',
      '--ff-editorial-h1-size': 'clamp(2.25rem, 4vw, 3.4rem)',
      '--ff-editorial-tracking': '-0.035em',
    },
  },
  {
    id: 'minimal-gallery-index',
    name: '极简目录索引画册 (Minimal Gallery Index)',
    shortName: 'Minimal 目录索引',
    sourceBenchmarks: 'Minimal Gallery · SiteInspire · Recent',
    cssClass: 'ff-editorial-index',
    gridLaw: '顶部精炼筛选栏 + 单列发丝线索引列表（编号/标题/领域/年份），悬停跟手微缩预览卡并辅以同极性光学层级',
    typographyScaleRule: '极简中性 sans 体系，正文与索引统一基线对齐，数值强制 tabular-nums',
    antiTemplateRule: '禁用厚重嵌套边框卡片、异极性黑白硬切区块与满屏徽章堆砌；把视觉焦点留给单行微交互与预览图',
    recommendedPrimitives: ['[data-ff-hover-preview]', '[data-ff-tabs]', '[data-ff-state-svg]'],
    cssTokens: {
      '--ff-editorial-gap': 'clamp(18px, 2vw, 28px)',
      '--ff-editorial-measure': '66ch',
      '--ff-editorial-h1-size': 'clamp(2rem, 3.4vw, 3rem)',
      '--ff-editorial-tracking': '-0.03em',
    },
  },
  {
    id: 'fonts-in-use-typographic-poster',
    name: '字体排印强反差海报 (Fonts In Use Poster)',
    shortName: 'Fonts 排印海报',
    sourceBenchmarks: 'Fonts In Use · Pentagram · Swiss Poster',
    cssClass: 'ff-editorial-poster',
    gridLaw: '强字阶反差主标区（H1:Body >= 3.2:1）+ 2 列对齐注释索引 + 通栏 1px 章节分割线',
    typographyScaleRule: '英文采用紧追踪几何标题，中文保留 -0.015em 安全字距防字面粘连，行高 1.08–1.16',
    antiTemplateRule: '禁用失控 >=70px 巨型爆框标题与无对齐居中长段落；标题必须 `text-wrap: balance`',
    recommendedPrimitives: ['[data-ff-line-mask]', '[data-ff-chapter-stage]', '[data-ff-curtain]'],
    cssTokens: {
      '--ff-editorial-gap': 'clamp(24px, 3vw, 44px)',
      '--ff-editorial-measure': '58ch',
      '--ff-editorial-h1-size': 'clamp(2.4rem, 4.1vw, 3.6rem)',
      '--ff-editorial-tracking': '-0.035em',
    },
  },
  {
    id: 'precision-instrument-deck',
    name: '精密仪器工作台网格 (Precision Instrument Deck)',
    shortName: '精密仪器网格',
    sourceBenchmarks: 'Linear · Attio · Braun · Bloomberg Web',
    cssClass: 'ff-editorial-deck',
    gridLaw: '紧凑 1px 发丝线工具台 + 4 列 KPI 指标带 + 主从详情抽屉，首屏 85% 面积直达业务操作',
    typographyScaleRule: '高可读系统无衬线 + `tabular-nums` 等宽数值，移动端输入框严格 >= 16px',
    antiTemplateRule: '禁用营销大 Hero、浮夸 3D 背景球与杂志式过度留白；优先保障扫读效率与操作确定性',
    recommendedPrimitives: ['[data-ff-tabs]', '[data-ff-state-svg]', 'animateFlipLayout()'],
    cssTokens: {
      '--ff-editorial-gap': 'clamp(12px, 1.5vw, 20px)',
      '--ff-editorial-measure': '72ch',
      '--ff-editorial-h1-size': 'clamp(1.5rem, 2.2vw, 2rem)',
      '--ff-editorial-tracking': '-0.025em',
    },
  },
];

const RECIPE_MAP = new Map<EditorialRecipeId, EditorialRecipe>(EDITORIAL_RECIPES.map((r) => [r.id, r]));

export function resolveEditorialRecipe(
  requirement: string,
  designNotes?: string | null,
  formFactor?: string,
): EditorialRecipe {
  const ff = (formFactor ?? '').toLowerCase();
  if (ff === 'desktop' || ff === 'miniprogram' || ff === 'mobile-cross' || ff === 'native-ios' || ff === 'native-android' || ff === 'hybrid-mobile') {
    return RECIPE_MAP.get('precision-instrument-deck')!;
  }
  const text = `${requirement}\n${designNotes ?? ''}`.toLowerCase();
  if (/后台|管理系统|erp|财务|对账|账单|报表|审批|监控|运维|日志|告警|库存|门诊|挂号|admin|backoffice|ledger|ops|billing/i.test(text)
    && !/官网|落地页|画册|杂志|品牌|landing|showcase|editorial|ssense|kinfolk/i.test(text)) {
    return RECIPE_MAP.get('precision-instrument-deck')!;
  }
  if (/ssense|时尚|服饰|穿搭|买手店|珠宝|高定|潮牌|包袋|monochrome\s*gallery|fashion|apparel|boutique|lookbook/i.test(text)) {
    return RECIPE_MAP.get('ssense-monochrome-gallery')!;
  }
  if (/kinfolk|aesop|monocle|酒店|民宿|建筑|家居|香氛|护肤|咖啡|茶|烘焙|画廊|博物馆|陶瓷|花艺|architecture|hospitality|atelier|skincare/i.test(text)) {
    return RECIPE_MAP.get('kinfolk-archival-editorial')!;
  }
  if (/its\s*nice\s*that|it's\s*nice\s*that|zine|独立刊物|艺术展|创意工作室|音乐节|摄影集|潮玩|黑客松|creative\s*studio|festival|indie/i.test(text)) {
    return RECIPE_MAP.get('its-nice-that-zine-grid')!;
  }
  if (/fonts\s*in\s*use|字体|排印|出版|书店|宣言|大会|峰会|typography|type\s*specimen|publishing|conference|manifesto/i.test(text)) {
    return RECIPE_MAP.get('fonts-in-use-typographic-poster')!;
  }
  if (/minimal\s*gallery|目录|索引|精选|灵感库|档案|作品集|案例库|directory|catalog|archive|index|portfolio/i.test(text)) {
    return RECIPE_MAP.get('minimal-gallery-index')!;
  }
  if (/官网|落地页|发布页|品牌|展示|landing|showcase|official/i.test(text)) {
    return RECIPE_MAP.get('minimal-gallery-index')!;
  }
  return RECIPE_MAP.get('precision-instrument-deck')!;
}

export function buildEditorialRecipeCss(): string {
  return `/* ForgeFlow Cross-Disciplinary Editorial Layout & Typography Recipes */
@layer ff-kit {
  table:is(.ff-editorial-ssense, .ff-editorial-kinfolk, .ff-editorial-zine, .ff-editorial-index, .ff-editorial-poster, .ff-editorial-deck) {
    display: table; width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums;
  }

  .ff-editorial-ssense:not(table):not(thead):not(tbody):not(tr) {
    --ff-editorial-gap: 0px; --ff-editorial-measure: 64ch;
    --ff-editorial-h1-size: clamp(2rem, 3.2vw, 2.85rem); --ff-editorial-tracking: -0.03em;
    display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 3fr);
    border-top: 1px solid var(--ff-color-border, #e5e5e5);
  }
  .ff-editorial-ssense:not(table):not(thead):not(tbody):not(tr) > * { min-width: 0; border-bottom: 1px solid var(--ff-color-border, #e5e5e5); padding: clamp(16px, 2vw, 28px); }
  .ff-editorial-ssense h1 { font-size: var(--ff-editorial-h1-size); letter-spacing: var(--ff-editorial-tracking); text-wrap: balance; line-height: 1.1; }

  .ff-editorial-kinfolk:not(table):not(thead):not(tbody):not(tr) {
    --ff-editorial-gap: clamp(36px, 5vw, 72px); --ff-editorial-measure: 60ch;
    --ff-editorial-h1-size: clamp(2.15rem, 3.8vw, 3.25rem); --ff-editorial-tracking: -0.02em;
    display: grid; grid-template-columns: minmax(0, 1.24fr) minmax(0, 0.76fr);
    gap: var(--ff-editorial-gap); align-items: start;
  }
  .ff-editorial-kinfolk p { max-width: var(--ff-editorial-measure); line-height: 1.72; }
  .ff-editorial-kinfolk h1 { font-size: var(--ff-editorial-h1-size); letter-spacing: var(--ff-editorial-tracking); text-wrap: balance; line-height: 1.14; }

  .ff-editorial-zine:not(table):not(thead):not(tbody):not(tr) {
    --ff-editorial-gap: clamp(16px, 2.2vw, 28px); --ff-editorial-measure: 68ch;
    --ff-editorial-h1-size: clamp(2.25rem, 4vw, 3.4rem); --ff-editorial-tracking: -0.035em;
    display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: var(--ff-editorial-gap);
  }
  .ff-editorial-zine:not(table):not(thead):not(tbody):not(tr) > .ff-zine-lead { grid-column: span 7; min-width: 0; }
  .ff-editorial-zine:not(table):not(thead):not(tbody):not(tr) > .ff-zine-side { grid-column: span 5; min-width: 0; border-left: 1px solid var(--ff-color-border, #e2e8f0); padding-left: clamp(16px, 2vw, 24px); }

  .ff-editorial-index:not(table):not(thead):not(tbody):not(tr) {
    --ff-editorial-gap: clamp(18px, 2vw, 28px); --ff-editorial-measure: 66ch;
    --ff-editorial-h1-size: clamp(2rem, 3.4vw, 3rem); --ff-editorial-tracking: -0.03em;
    display: flex; flex-direction: column; border-top: 1px solid var(--ff-color-border, #e2e8f0);
  }
  .ff-editorial-index:not(table):not(thead):not(tbody):not(tr) > .ff-index-row {
    display: grid; grid-template-columns: minmax(48px, 0.35fr) minmax(0, 2fr) minmax(0, 1fr) auto;
    align-items: baseline; gap: 16px; padding: 16px 8px;
    border-bottom: 1px solid var(--ff-color-border, #e2e8f0);
    font-variant-numeric: tabular-nums;
    transition: opacity 180ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), transform 180ms var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  }
  .ff-editorial-index:not(table):not(thead):not(tbody):not(tr) > .ff-index-row:hover { transform: translate3d(4px, 0, 0); }

  .ff-editorial-poster:not(table):not(thead):not(tbody):not(tr) {
    --ff-editorial-gap: clamp(24px, 3vw, 44px); --ff-editorial-measure: 58ch;
    --ff-editorial-h1-size: clamp(2.4rem, 4.1vw, 3.6rem); --ff-editorial-tracking: -0.035em;
    display: flex; flex-direction: column; gap: var(--ff-editorial-gap);
  }
  .ff-editorial-poster h1 { font-size: var(--ff-editorial-h1-size); letter-spacing: var(--ff-editorial-tracking); line-height: 1.08; text-wrap: balance; }
  .ff-editorial-poster:not(table):not(thead):not(tbody):not(tr) > .ff-poster-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; border-top: 1px solid var(--ff-color-border, #e2e8f0); padding-top: 18px; font-variant-numeric: tabular-nums; }

  .ff-editorial-deck:not(table):not(thead):not(tbody):not(tr) {
    --ff-editorial-gap: clamp(12px, 1.5vw, 20px); --ff-editorial-measure: 72ch;
    --ff-editorial-h1-size: clamp(1.5rem, 2.2vw, 2rem); --ff-editorial-tracking: -0.025em;
    display: flex; flex-direction: column; gap: var(--ff-editorial-gap); font-variant-numeric: tabular-nums;
  }

  @media (max-width: 900px) {
    .ff-editorial-ssense:not(table):not(thead):not(tbody):not(tr),
    .ff-editorial-kinfolk:not(table):not(thead):not(tbody):not(tr),
    .ff-editorial-poster:not(table):not(thead):not(tbody):not(tr) > .ff-poster-meta { grid-template-columns: minmax(0, 1fr); }
    .ff-editorial-zine:not(table):not(thead):not(tbody):not(tr) > .ff-zine-lead,
    .ff-editorial-zine:not(table):not(thead):not(tbody):not(tr) > .ff-zine-side { grid-column: span 12; border-left: 0; padding-left: 0; }
    .ff-editorial-index:not(table):not(thead):not(tbody):not(tr) > .ff-index-row { grid-template-columns: minmax(36px, auto) minmax(0, 1fr) auto; }
    .ff-editorial-index:not(table):not(thead):not(tbody):not(tr) > .ff-index-row > :nth-child(3) { display: none; }
  }

  @media (max-width: 480px) {
    .ff-editorial-ssense, .ff-editorial-kinfolk, .ff-editorial-zine, .ff-editorial-index, .ff-editorial-poster, .ff-editorial-deck {
      --ff-editorial-h1-size: var(--ff-text-h1, 20px);
      --ff-editorial-gap: 14px;
    }
    .ff-editorial-ssense > * { padding: 14px; }
    .ff-editorial-index > .ff-index-row { gap: 10px; padding: 12px 6px; }
  }

  :is([data-ff-terminal^="mobile"], [data-ff-terminal="miniprogram"], [data-ff-terminal^="native-"]) :is(.ff-editorial-ssense, .ff-editorial-kinfolk, .ff-editorial-zine, .ff-editorial-index, .ff-editorial-poster, .ff-editorial-deck) {
    --ff-editorial-h1-size: var(--ff-text-h1, 20px);
    --ff-editorial-gap: 14px;
  }
}
`;
}
