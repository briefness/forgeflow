import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  buildInlineMotionKitBundleJs,
  buildMotionKitCss,
} from './profiles/motion-kit-template.js';
import {
  buildInlineUiKitBundleJs,
  buildUiKitCss,
} from './profiles/ui-kit-template.js';
import type { TargetType } from './types.js';

export type DesignMode = 'auto' | 'generate' | 'preserve-existing' | 'imported';

export type EffectiveDesignMode = 'generate' | 'preserve-existing' | 'imported' | 'none';

export type DesignReferenceKind = 'exact-mockup' | 'style-moodboard';

export type DesignArchetypeId =
  | 'obsidian-spatial'
  | 'atmospheric-fintech'
  | 'swiss-precision'
  | 'editorial-paper'
  | 'technical-noir'
  | 'organic-craft'
  | 'calm-utility'
  | 'neo-brutalist-studio';

export type AestheticElementScope =
  | 'metrics'
  | 'content'
  | 'controls'
  | 'list'
  | 'navigation'
  | 'feedback'
  | 'hero';

export type AestheticElementId =
  | 'tabular-hairline-grid'
  | 'editorial-reading-rhythm'
  | 'tactile-press-controls'
  | 'staggered-list-reveal'
  | 'calm-shimmer-skeleton'
  | 'status-beacon-badges'
  | 'asymmetric-bento-focus'
  | 'offset-hard-frame';

export interface AestheticElement {
  id: AestheticElementId;
  name: string;
  scope: AestheticElementScope;
  scopeLabel: string;
  description: string;
  usageRule: string;
}

export type MotionPresetId = 'crisp-snappy' | 'fluid-spring' | 'editorial-calm' | 'minimal-instant';

export type InteractionTopologyId =
  | 'scrollytelling-showcase'
  | 'kanban'
  | 'timeline'
  | 'catalog-gallery'
  | 'reader-split'
  | 'data-ledger';

export interface InteractionTopologyMeta {
  id: InteractionTopologyId;
  name: string;
  description: string;
}

export interface MotionProfile {
  id: MotionPresetId;
  name: string;
  durationFast: string;
  durationBase: string;
  durationSlow: string;
  easing: string;
  staggerMs: number;
  pressScale: string;
  rules: string[];
}

export interface DesignReferenceAsset {
  filename: string;
  label: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  bytes: number;
  uploadedAt: string;
}

export interface DesignTokens {
  primaryColor: string;
  onPrimaryColor?: string;
  accentColor: string;
  surfaceColor: string;
  backgroundColor: string;
  borderColor: string;
  textColor: string;
  mutedTextColor: string;
  borderRadius: string;
  innerBorderRadius?: string;
  shadowStyle: string;
  fontFamily: string;
  headingFontFamily: string;
  layoutGrammar: string;
  styleTone: string;
}

export interface DesignDirectionCandidate {
  id: DesignArchetypeId;
  name: string;
  tagline: string;
  rationale: string;
  tokens: DesignTokens;
  antiPatterns: string[];
}

export interface ExistingStyleProfile {
  uiLibraries: string[];
  cssFrameworks: string[];
  styleFiles: string[];
  cssVariablesSample: string[];
  hasExistingDesignMd: boolean;
  existingDesignMdSnippet: string | null;
  summary: string;
}

export interface DesignPageSpec {
  route: string;
  name: string;
  purpose: string;
  keyComponents: string[];
  states: ('ready' | 'empty' | 'loading' | 'error')[];
}

export interface DesignSpec {
  version: 2;
  mode: EffectiveDesignMode;
  requestedMode: DesignMode;
  referenceKind: DesignReferenceKind;
  isBrownfield: boolean;
  targetType: TargetType;
  generatedAt: string;
  summary: string;
  authoredBy?: 'ai-art-director' | 'deterministic-engine' | 'user-edited';
  customPrototypeImported?: boolean;
  customFigmaSvgImported?: boolean;
  designNotes: string | null;
  visualDna?: string | null;
  selectedDirectionId: DesignArchetypeId | null;
  topology: InteractionTopologyId;
  candidates: DesignDirectionCandidate[];
  tokens: DesignTokens;
  aestheticElements: AestheticElement[];
  motionProfile: MotionProfile;
  antiSlopRules: string[];
  pages: DesignPageSpec[];
  existingStyle: ExistingStyleProfile | null;
  references: DesignReferenceAsset[];
  prototypeFile: string | null;
  tokensCssFile: string | null;
  designMdFile: string | null;
  figmaSvgFile?: string | null;
  figmaTokensFile?: string | null;
}

export interface DesignUploadImageInput {
  name?: string;
  label?: string;
  dataUrl: string;
}

export interface DesignUploadInput {
  designMode?: DesignMode;
  referenceKind?: DesignReferenceKind;
  designNotes?: string | null;
  designTokensJson?: string | null;
  prototypeHtml?: string | null;
  figmaSvg?: string | null;
  images?: DesignUploadImageInput[];
  removeImageFilenames?: string[];
  clearExistingImages?: boolean;
}

export interface AntiSlopFinding {
  file: string;
  rule: string;
  detail: string;
}

export const DESIGN_SPEC_REL = '.pipeline/design-spec.json';
export const DESIGN_PROTOTYPE_REL = '.pipeline/design-prototype.html';
export const DESIGN_TOKENS_CSS_REL = '.pipeline/design-tokens.css';
export const DESIGN_FIGMA_SVG_REL = '.pipeline/design-figma.svg';
export const DESIGN_FIGMA_TOKENS_REL = '.pipeline/design-tokens.figma.json';
export const PIPELINE_DESIGN_MD_REL = '.pipeline/DESIGN.md';
export const ROOT_DESIGN_MD_REL = 'DESIGN.md';
export const DESIGN_REFS_DIR_REL = '.pipeline/design-refs';

const MAX_DESIGN_IMAGES = 4;
const MAX_DESIGN_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MiB per image
const MAX_DESIGN_TEXT_BYTES = 4 * 1024 * 1024; // 4 MiB for imported HTML / SVG
const ALLOWED_REF_FILENAME_RE = /^ref-[a-zA-Z0-9_-]{1,48}\.(?:png|jpg|jpeg|webp)$/;

export const CORE_ANTI_SLOP_RULES: readonly string[] = [
  '严格遵循 60-30-10 配色法则（60% 中性画布、30% 结构表面、仅 10% 克制强调色），禁止默认蓝紫渐变（indigo/purple/pink gradient）与无意义霓虹发光阴影。',
  '禁止千篇一律的“居中大 Hero + 三列均分特性卡片 + 毛玻璃背景”AI 模板布局；按核心业务动线组合模块化美学原语。',
  '禁止用原始 Emoji 替代功能图标；所有数字、金额、统计指标必须使用 font-variant-numeric: tabular-nums。',
  '禁止假大空 AI 营销文案（如“一站式智能赋能”“Revolutionize your workflow”）与 Lorem ipsum / Test 1 占位数据，必须使用贴合当前领域的真实感业务文案。',
  '动效仅允许动画化 GPU 合成属性（transform / opacity / clip-path），禁止 transition: all 或过渡 width/height/top/left，且必须提供 @media (prefers-reduced-motion: reduce) 降级。',
  '所有前端颜色/圆角/字体/动效时长优先引用 .pipeline/design-tokens.css 中声明的 CSS 变量，保证原型与正式代码物理同源。',
];

const AESTHETIC_ELEMENTS_LIBRARY: Record<AestheticElementId, AestheticElement> = {
  'tabular-hairline-grid': {
    id: 'tabular-hairline-grid',
    name: '瑞士 1px 发丝线数据网格',
    scope: 'metrics',
    scopeLabel: '指标 / 表格区',
    description: '用 1px 精密分割线替代厚重卡片嵌套，所有数值强制 tabular-nums 等宽对齐',
    usageRule: '仅用于 KPI 指标条、财务/对账表格与统计面板，不强制套用到正文阅读区',
  },
  'editorial-reading-rhythm': {
    id: 'editorial-reading-rhythm',
    name: '杂志编辑阅读韵律',
    scope: 'content',
    scopeLabel: '详情 / 文档区',
    description: '衬线标题配 1.65 行高正文与 65ch 最佳阅读宽度，突出段落呼吸感',
    usageRule: '应用于文章详情、知识库正文、工单说明与长文本抽屉，提升可读性',
  },
  'tactile-press-controls': {
    id: 'tactile-press-controls',
    name: '实体触感按压控件',
    scope: 'controls',
    scopeLabel: '按钮 / 表单区',
    description: '主按钮点击具备微妙按压缩放（scale 0.97）与清晰 :focus-visible 键盘焦点环',
    usageRule: '应用于主提交按钮、筛选标签与表单输入，避免生硬无反馈的静态按钮',
  },
  'staggered-list-reveal': {
    id: 'staggered-list-reveal',
    name: '克制级联列表入场',
    scope: 'list',
    scopeLabel: '列表 / 卡片流',
    description: '首屏列表项以 30–45ms 级联淡入上移（仅 transform+opacity，单次不循环）',
    usageRule: '仅用于数据初次加载与新建条目插入，严禁滚动时反复抖动或超 300ms 延迟',
  },
  'calm-shimmer-skeleton': {
    id: 'calm-shimmer-skeleton',
    name: '低对比静谧骨架屏',
    scope: 'feedback',
    scopeLabel: '加载 / 空态区',
    description: '与真实行高一致的低对比骨架占位，避免白屏闪烁与 CLS 布局跳动',
    usageRule: '应用于异步列表、详情抽屉与图表加载态，在 prefers-reduced-motion 下静态展示',
  },
  'status-beacon-badges': {
    id: 'status-beacon-badges',
    name: '精密状态指示灯徽章',
    scope: 'navigation',
    scopeLabel: '状态 / 运维区',
    description: '等宽状态标签配 6px 语义状态点（运行中/告警/健康），一眼区分系统态',
    usageRule: '应用于部署状态、工单流转、实时监控与设备在线态，不滥用于普通装饰文本',
  },
  'asymmetric-bento-focus': {
    id: 'asymmetric-bento-focus',
    name: '非对称视觉焦点拼图',
    scope: 'hero',
    scopeLabel: '首屏 / 展示区',
    description: '打破均分三列，以 1.6:1 主次比例突出核心业务场景与行动召唤',
    usageRule: '应用于消费端首页、门店展示或产品总览首屏，避免传统居中大 Hero 模板',
  },
  'offset-hard-frame': {
    id: 'offset-hard-frame',
    name: '新粗野偏移硬描边',
    scope: 'controls',
    scopeLabel: '重点操作 / 强调卡',
    description: '2px 高对比描边 + 3px 偏移硬阴影，hover 时微位移形成实体按键感',
    usageRule: '仅点缀于核心行动卡或独立创意模块，避免全站过度拥挤',
  },
};

const MOTION_PRESETS: Record<MotionPresetId, MotionProfile> = {
  'crisp-snappy': {
    id: 'crisp-snappy',
    name: '精密干脆动效 (Crisp Snappy)',
    durationFast: '110ms',
    durationBase: '160ms',
    durationSlow: '240ms',
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
    staggerMs: 30,
    pressScale: '0.97',
    rules: [
      '干脆无回弹，适合高频操作工具、金融表格与工程控制台',
      '仅过渡 transform / opacity / border-color，禁止 transition: all',
      '必须响应 prefers-reduced-motion: reduce 降级为 0ms 瞬时切换',
    ],
  },
  'fluid-spring': {
    id: 'fluid-spring',
    name: '自然缓出微动效 (Fluid Spring)',
    durationFast: '140ms',
    durationBase: '220ms',
    durationSlow: '320ms',
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    staggerMs: 40,
    pressScale: '0.96',
    rules: [
      '丝滑减速缓出，适合消费端、生活方式、社区与创意展示产品',
      '列表首屏级联入场总时长控制在 320ms 内，不阻塞用户点击',
      '必须响应 prefers-reduced-motion: reduce 关闭位移与级联动画',
    ],
  },
  'editorial-calm': {
    id: 'editorial-calm',
    name: '静谧阅读动效 (Editorial Calm)',
    durationFast: '140ms',
    durationBase: '200ms',
    durationSlow: '280ms',
    easing: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
    staggerMs: 35,
    pressScale: '0.98',
    rules: [
      '以克制淡入和微距位移为主，绝不打断长文阅读与内容专注度',
      '抽屉/弹层开合使用 opacity + 6px translateY，避免大幅弹跳',
      '必须响应 prefers-reduced-motion: reduce 保持零位移',
    ],
  },
  'minimal-instant': {
    id: 'minimal-instant',
    name: '极速低干扰动效 (Minimal Instant)',
    durationFast: '80ms',
    durationBase: '110ms',
    durationSlow: '160ms',
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
    staggerMs: 15,
    pressScale: '0.98',
    rules: [
      '极致低延迟响应，保留按压反馈与焦点过渡，取消装饰性入场动画',
      '适合专业高频录入、医疗/交易终端与低配设备',
    ],
  },
};

/**
 * Composes 3–5 modular Aesthetic Elements tailored to the requirement's distinct functional modules
 * (a single project intentionally combines complementary elements per zone rather than forcing one monolithic look).
 */
export function selectAestheticElements(
  requirement: string,
  archetypeId: DesignArchetypeId
): AestheticElement[] {
  const lower = requirement.toLowerCase();
  const picked = new Set<AestheticElementId>([
    'tactile-press-controls',
    'calm-shimmer-skeleton',
  ]);

  if (/金融|财务|统计|报表|数据|账单|看板|表格|dashboard|metric|analytics|billing/.test(lower) || archetypeId === 'swiss-precision') {
    picked.add('tabular-hairline-grid');
  }
  if (/文章|博客|文档|知识库|详情|评论|社区|阅读|工单|wiki|docs|blog|content|editorial/.test(lower) || archetypeId === 'editorial-paper') {
    picked.add('editorial-reading-rhythm');
  }
  if (/监控|运维|状态|部署|实时|审批|流程|工单|ai|agent|pipeline|status|ops/.test(lower) || archetypeId === 'technical-noir') {
    picked.add('status-beacon-badges');
  }
  if (/电商|商城|餐饮|展示|首屏|预约|活动|作品|shop|store|landing|showcase|lifestyle/.test(lower) || archetypeId === 'organic-craft') {
    picked.add('asymmetric-bento-focus');
  }
  if (archetypeId === 'neo-brutalist-studio') {
    picked.add('offset-hard-frame');
  }
  picked.add('staggered-list-reveal');

  return [...picked].slice(0, 5).map((id) => AESTHETIC_ELEMENTS_LIBRARY[id]);
}

export function listAllAestheticElements(): AestheticElement[] {
  return Object.values(AESTHETIC_ELEMENTS_LIBRARY);
}

export function listAllMotionPresets(): MotionProfile[] {
  return Object.values(MOTION_PRESETS);
}

export type MotionBudgetTier = 'showcase-3d' | 'functional-product' | 'precision-minimal';

export interface MotionBudgetGuide {
  tier: MotionBudgetTier;
  label: string;
  directive: string;
}

/**
 * Classifies a product requirement into a strict 3-tier Motion & 3D Restraint Budget
 * so 3D/WebGL and interactive primitives enhance UX rather than turning data/admin UIs into noisy "Christmas trees".
 */
export function deriveMotionBudgetGuide(requirement: string): MotionBudgetGuide {
  const lower = requirement.toLowerCase();
  const isExplicitNoAnim = /不要动画|无动画|静态|极速|no\s*animation/.test(lower);
  const hasExplicitMotionAsk =
    !isExplicitNoAnim &&
    /动画|动效|特效|炫酷|惊艳|粒子|流体|沉浸|3d|webgl|微交互|视差|流光|animation|motion\s*effects|interactive\s*3d|particles|shaders/.test(
      lower
    );
  if (
    isExplicitNoAnim ||
    (/后台|管理系统|erp|财务|账单|报表|审批|医疗|挂号|库存|表单|录入|运维|日志|pos|admin|backoffice|billing|accounting|medical/.test(
      lower
    ) &&
      !hasExplicitMotionAsk &&
      !/官网|落地页|landing|showcase|展厅/.test(lower))
  ) {
    return {
      tier: 'precision-minimal',
      label: 'Tier C · 高密度专业克制档 (Precision Minimal)',
      directive:
        'Motion Restraint Budget [precision-minimal]: This is a high-density operational/data/form tool — ZERO decorative 3D/WebGL canvases, ZERO [data-ff-beam] spinning borders, ZERO [data-ff-tilt] 3D cards, ZERO [data-ff-marquee], and ZERO [data-ff-magnetic] buttons. Use ONLY crisp functional transitions (80–160ms state feedback, animateFlipLayout for list updates, tabular-nums for metrics).',
    };
  }
  if (
    hasExplicitMotionAsk ||
    /官网|落地页|发布页|品牌|虚拟币|加密|web3|crypto|defi|nft|元宇宙|空间|数字藏品|创意|工作室|展厅|硬件|游戏|landing|hero|showcase|portfolio|studio/.test(
      lower
    )
  ) {
    const escalationNote = hasExplicitMotionAsk
      ? ' USER EXPLICITLY REQUESTED ANIMATIONS/EFFECTS — proactively enrich the draft with cohesive multi-zone 120fps choreography: Hero 3D/Shader centerpiece + [data-ff-blur-in] headline + [data-ff-shimmer] eyebrow + [data-ff-glow-border]/[data-ff-spotlight]/[data-ff-tilt]/[data-ff-stagger-group] Bento cards + [data-ff-tabs] sliding pill + [data-ff-scroll-progress] reading bar + SPRING_PRESETS.snappy micro-feedback!'
      : '';
    return {
      tier: 'showcase-3d',
      label: hasExplicitMotionAsk
        ? 'Tier A+ · 丰富动效与 3D 旗舰舞台档 (Rich Showcase FX)'
        : 'Tier A · 品牌首屏 3D 旗舰舞台档 (Showcase 3D)',
      directive:
        `Motion & Visual Richness Directive [showcase-3d — FLAGSHIP SHOWCASE]: The user expects a visually breathtaking flagship brand/product showcase (Linear/Stripe/OKX/Raycast caliber — NEVER deliver sparse empty boxes or faint 0.03-opacity background dust!): (1) Mount ONE bold, clearly visible Hero 3D centerpiece (\`mountInteractiveGlobe(canvas)\` with live flight arcs OR \`mountWebglStage(canvas, { preset: "prism" | "aurora" | "mesh" | "cosmos" | "ribbon" | "rings" })\` inside a dedicated >=300px Hero visual stage — DO NOT hide it behind \`z-index:-1; opacity:0.03\`!); (2) Include a live seamless \`[data-ff-marquee]\` ticker strip, \`<= 2\` razor-sharp \`[data-ff-beam]\` 1.5px laser-border hero/console panels, \`[data-ff-glow-border]\` + \`[data-ff-spotlight]\` + \`[data-ff-tilt]\` on Bento/market cards, \`[data-ff-blur-in]\` + \`[data-ff-stagger-group]\` reveals, \`[data-ff-magnetic]\` on the single primary Hero CTA, \`animateFlipLayout\` on every filter/sort grid update, and \`[data-ff-ticker="NUMERIC_VALUE"]\` (always pass explicit numeric target!) on KPI counters; (3) High Visual & Content Density: build an Asymmetric Bento Grid (\`grid-column: span 2\` flagship card + \`span 1\` cards) where EVERY feature card embeds a bespoke inline SVG mini-chart/diagram/depth-meter (NEVER empty tall cards with just 1 sentence!), pair the Hero card with a gradient-filled \`<svg>\` area chart + live bid/ask depth bars + 3-4 inline Hero KPIs, seed 6-8 rich items, and place disclaimers ONLY once in the footer (NEVER put [data-ff-tilt]/[data-ff-magnetic] on \`<form>\`, \`<input>\`, \`<table>\`, or destructive buttons).${escalationNote}`,
    };
  }
  return {
    tier: 'functional-product',
    label: 'Tier B · 功能优先体验档 (Functional Product)',
    directive:
      'Motion Restraint Budget [functional-product]: Interactive product workspace — prioritize functional clarity (animateFlipLayout for list filter/sort/insert, withViewTransition for tab/view switches, [data-ff-ticker] for KPIs, subtle [data-ff-spotlight] / [data-ff-glow-border] hover feedback). Do NOT inject unrequested 3D globes/WebGL shaders unless directly visualizing real spatial/network data; <= 1 [data-ff-beam] max, and NEVER put [data-ff-tilt]/[data-ff-magnetic] on <form>, <input>, <table>, or destructive buttons.',
  };
}

export function selectMotionProfile(
  requirement: string,
  archetypeId: DesignArchetypeId
): MotionProfile {
  const lower = requirement.toLowerCase();
  if (/高频|交易|医疗|挂号|pos|极速|trading|terminal/.test(lower)) {
    return MOTION_PRESETS['minimal-instant'];
  }
  if (archetypeId === 'editorial-paper' || /阅读|文档|博客|知识库|wiki|docs/.test(lower)) {
    return MOTION_PRESETS['editorial-calm'];
  }
  if (
    archetypeId === 'organic-craft' ||
    archetypeId === 'neo-brutalist-studio' ||
    archetypeId === 'obsidian-spatial' ||
    archetypeId === 'atmospheric-fintech'
  ) {
    return MOTION_PRESETS['fluid-spring'];
  }
  return MOTION_PRESETS['crisp-snappy'];
}

const ARCHETYPE_LIBRARY: Record<
  DesignArchetypeId,
  Omit<DesignDirectionCandidate, 'rationale'> & { keywords: RegExp }
> = {
  'obsidian-spatial': {
    id: 'obsidian-spatial',
    name: '黑曜石流体空间风 (Obsidian Spatial Flagship)',
    tagline: '深曜石玻璃层 · 1px 顶部高光棱线 · 电光青翡翠 · 3D 交互舞台与 Bento 矩阵',
    keywords: /虚拟币|加密|行情|链上|钱包|代币|web3|crypto|defi|nft|swap|dex|3d|炫酷|惊艳|动画效果|动效|元宇宙|空间|数字藏品|ai\s*官网|智能体官网/,
    tokens: {
      primaryColor: '#2dd4bf',
      accentColor: '#38bdf8',
      surfaceColor: '#101824',
      backgroundColor: '#070b10',
      borderColor: '#1e2c3d',
      textColor: '#f1f5f9',
      mutedTextColor: '#94a3b8',
      borderRadius: '16px',
      shadowStyle: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 18px 38px -12px rgba(0, 0, 0, 0.58)',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif',
      headingFontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
      layoutGrammar: '顶部实时跑马灯 + 左右非对称首屏（文案与信任指标 | 3D 交互舞台与面积图仪表卡）+ 非对称 Bento 特性矩阵（内嵌 SVG 架构/深度图）+ 双仓交互控制台',
      styleTone: 'OKX / Linear / Raycast 级黑曜石空间流体美学（深色分层玻璃、1px 镜面高光顶边、电光青与天蓝克制点缀、高密度可视化卡片）',
    },
    antiPatterns: ['禁止廉价蓝紫粉 AI 渐变', '禁止空洞无图表的纯文字大黑框', '禁止遮挡文字的刺眼大光斑'],
  },
  'atmospheric-fintech': {
    id: 'atmospheric-fintech',
    name: '光谱现代商业品牌风 (Atmospheric Brand · Fintech)',
    tagline: '明净云白与深海岩灰对比岛 · 流体极光着色器 · 多层光学投影 · 高信誉商业叙事',
    keywords: /品牌官网|企业官网|商业官网|支付官网|跨境|金融科技|云服务官网|产品发布|fintech|payment|enterprise\s*landing|saas\s*landing|showcase/,
    tokens: {
      primaryColor: '#0284c7',
      accentColor: '#0d9488',
      surfaceColor: '#ffffff',
      backgroundColor: '#f8fafc',
      borderColor: '#e2e8f0',
      textColor: '#0f172a',
      mutedTextColor: '#475569',
      borderRadius: '16px',
      shadowStyle: '0 1px 2px rgba(15, 23, 42, 0.04), 0 12px 28px -8px rgba(15, 23, 42, 0.08)',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif',
      headingFontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
      layoutGrammar: '高信誉非对称双栏首屏（核心价值与 ROI 指标 + 悬浮多层结算/预览卡）+ 合作伙伴背书带 + 非对称 Bento 解决方案网格 + 交互测算器',
      styleTone: 'Stripe / Mercury 级高信誉商业品牌美学（明净日光画布搭配深岩灰对比舞台、多层自然光学阴影、精准数据可视化）',
    },
    antiPatterns: ['禁止灰蒙蒙单层死板边框', '禁止三等分空洞口号卡片', '禁止低对比度按钮文字'],
  },
  'swiss-precision': {
    id: 'swiss-precision',
    name: '瑞士精密网格 (Swiss Precision)',
    tagline: '冷白画布 · 1px 硬边线 · 墨绿克制强调 · 零浮夸阴影',
    keywords: /财务|报销|对账|结算|账单|供应链|erp|库存|统计|报表|台账|accounting|billing|ledger|inventory|analytics/,
    tokens: {
      primaryColor: '#0f766e',
      accentColor: '#b45309',
      surfaceColor: '#ffffff',
      backgroundColor: '#f4f4f2',
      borderColor: '#d6d5cf',
      textColor: '#111312',
      mutedTextColor: '#525754',
      borderRadius: '4px',
      shadowStyle: 'none',
      fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      headingFontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif',
      layoutGrammar: '高信息密度 1px 网格分割线布局，顶部紧凑工具栏 + 表格优先数据流 + 侧边详情面板',
      styleTone: '瑞士国际主义实用主义（高对比等宽数值、硬朗 1px 分割线、极度克制的墨绿强调色）',
    },
    antiPatterns: ['禁止大圆角气泡卡片', '禁止弥散彩色阴影', '禁止低对比浅灰正文'],
  },
  'editorial-paper': {
    id: 'editorial-paper',
    name: '暖纸杂志编辑风 (Editorial Paper)',
    tagline: '暖纸底色 · 衬线标题 · 陶土赤褐点缀 · 呼吸感留白',
    keywords: /内容|博客|文档|知识库|社区|论坛|阅读|写作|出版|笔记|播客|blog|wiki|docs|cms|editorial|community|journal/,
    tokens: {
      primaryColor: '#9a3412',
      accentColor: '#1f4d3a',
      surfaceColor: '#fffdf9',
      backgroundColor: '#f8f5ef',
      borderColor: '#e4ddd1',
      textColor: '#1c1917',
      mutedTextColor: '#665e55',
      borderRadius: '8px',
      shadowStyle: '0 1px 2px rgba(28, 25, 23, 0.05)',
      fontFamily: '"Source Sans 3", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
      headingFontFamily: 'Georgia, "Noto Serif SC", "Songti SC", serif',
      layoutGrammar: '杂志编辑双栏非对称布局（左侧主叙事流 + 右侧精炼元数据索引），强调字重与留白节奏',
      styleTone: '人文纸质出版物审美（暖纸底色、衬线标题配无衬线正文、克制的陶土棕主色）',
    },
    antiPatterns: ['禁止冷色调蓝白后台风', '禁止密集红绿徽章堆砌', '禁止生硬居中对齐正文'],
  },
  'technical-noir': {
    id: 'technical-noir',
    name: '深色工程精密风 (Technical Noir)',
    tagline: '深炭黑底 · 发丝线边框 · 翡翠绿状态点 · 命令行质感',
    keywords: /ai|agent|开发|运维|监控|日志|部署|工作流|cli|api|devops|cloud|infra|ide|security|observability|pipeline/,
    tokens: {
      primaryColor: '#10b981',
      accentColor: '#38bdf8',
      surfaceColor: '#12161c',
      backgroundColor: '#0b0e13',
      borderColor: '#232a35',
      textColor: '#edf2f7',
      mutedTextColor: '#8b96a8',
      borderRadius: '8px',
      shadowStyle: '0 0 0 1px rgba(255,255,255,0.04)',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      headingFontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
      layoutGrammar: '左侧极简指令导航 + 右侧高对比状态流与实时操作区，突出等宽标签与状态指示点',
      styleTone: '精密工程仪器风（炭黑画布、极细发丝线边框、克制翡翠绿强调，零紫蓝霓虹光晕）',
    },
    antiPatterns: ['禁止赛博朋克霓虹紫蓝光晕', '禁止高饱和渐变按钮', '禁止无层次纯黑死灰'],
  },
  'organic-craft': {
    id: 'organic-craft',
    name: '有机暖调手作风 (Organic Craft)',
    tagline: '燕麦米白 · 橄榄深绿 · 焦糖暖橙 · 非对称画廊',
    keywords: /电商|商城|餐饮|咖啡|健身|运动|宠物|旅行|生活|预约|门店|健康|shop|store|food|fitness|pet|travel|lifestyle|booking/,
    tokens: {
      primaryColor: '#3f6212',
      accentColor: '#c2410c',
      surfaceColor: '#ffffff',
      backgroundColor: '#f5f2eb',
      borderColor: '#dfd8ca',
      textColor: '#201e1a',
      mutedTextColor: '#635d52',
      borderRadius: '16px',
      shadowStyle: '0 2px 10px rgba(32, 30, 26, 0.06)',
      fontFamily: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
      headingFontFamily: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif',
      layoutGrammar: '非对称画廊与卡片节奏（突出主操作与生活场景氛围），拒绝冷冰冰的企业表格感',
      styleTone: '自然有机品牌质感（燕麦米白画布 + 橄榄绿主色 + 焦糖橙辅助，温暖克制）',
    },
    antiPatterns: ['禁止冰冷科技蓝', '禁止密集表单堆叠', '禁止廉价促销大红弹窗'],
  },
  'calm-utility': {
    id: 'calm-utility',
    name: '柔和结构效率风 (Calm Utility)',
    tagline: '暖灰画布 · 深岩蓝主色 · 清晰动线 · 零视觉噪音',
    keywords: /工单|客服|crm|协作|项目|任务|医疗|教育|课程|审批|hr|oa|ticket|support|task|education|medical|clinic/,
    tokens: {
      primaryColor: '#1e3a5f',
      accentColor: '#0d9488',
      surfaceColor: '#ffffff',
      backgroundColor: '#f6f6f4',
      borderColor: '#e2e2dd',
      textColor: '#18181b',
      mutedTextColor: '#52525b',
      borderRadius: '10px',
      shadowStyle: '0 1px 3px rgba(24, 24, 27, 0.06)',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif',
      headingFontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
      layoutGrammar: '清晰主次双栏工作台（左侧高频录入/筛选 + 右侧状态流转清单），强调可达性与状态反馈',
      styleTone: '低疲劳度专业效率工具（深岩蓝替代烂大街亮蓝、暖灰底色降低眼疲劳）',
    },
    antiPatterns: ['禁止高饱和亮蓝渐变', '禁止多重嵌套卡片', '禁止隐藏核心操作入口'],
  },
  'neo-brutalist-studio': {
    id: 'neo-brutalist-studio',
    name: '新粗野工作室风 (Neo-Brutalist Studio)',
    tagline: '米白画布 · 2px 墨黑硬框 · 偏移硬阴影 · 朱红强调',
    keywords: /创意|设计|活动|黑客松|投票|独立|作品集|音乐|艺术|游戏|studio|creative|event|portfolio|indie|music|art/,
    tokens: {
      primaryColor: '#be123c',
      accentColor: '#1d4ed8',
      surfaceColor: '#ffffff',
      backgroundColor: '#fffdf5',
      borderColor: '#18181b',
      textColor: '#18181b',
      mutedTextColor: '#44403c',
      borderRadius: '6px',
      shadowStyle: '3px 3px 0 #18181b',
      fontFamily: '"Space Grotesk", -apple-system, BlinkMacSystemFont, sans-serif',
      headingFontFamily: '"Space Grotesk", -apple-system, BlinkMacSystemFont, sans-serif',
      layoutGrammar: '高辨识度粗边框模块拼贴，视觉焦点强烈，适合独立产品与年轻化创意场景',
      styleTone: '鲜明独立设计工作室风格（米白底 + 2px 墨黑描边 + 偏移硬阴影 + 朱红点缀）',
    },
    antiPatterns: ['禁止模糊渐变阴影', '禁止毛玻璃效果', '禁止无对比浅灰边框'],
  },
};

export function normalizeDesignMode(raw?: string | null): DesignMode {
  if (raw === 'generate' || raw === 'preserve-existing' || raw === 'imported') {
    return raw;
  }
  return 'auto';
}

export function normalizeDesignReferenceKind(raw?: string | null): DesignReferenceKind {
  return raw === 'style-moodboard' ? 'style-moodboard' : 'exact-mockup';
}

export function isAllowedDesignRefFilename(filename: string): boolean {
  return ALLOWED_REF_FILENAME_RE.test(filename);
}

export function detectImageMimeFromBuffer(
  buf: Buffer
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  return null;
}

export function listDesignReferences(workspacePath: string): DesignReferenceAsset[] {
  const existingSpec = loadDesignSpec(workspacePath);
  const labelMap = new Map<string, { label: string; uploadedAt: string }>();
  for (const r of existingSpec?.references ?? []) {
    labelMap.set(r.filename, { label: r.label, uploadedAt: r.uploadedAt });
  }

  const refsDir = path.join(workspacePath, DESIGN_REFS_DIR_REL);
  if (!fs.existsSync(refsDir)) return [];

  const results: DesignReferenceAsset[] = [];
  for (const entry of fs.readdirSync(refsDir).sort()) {
    if (!isAllowedDesignRefFilename(entry)) continue;
    const abs = path.join(refsDir, entry);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_DESIGN_IMAGE_BYTES) continue;
      const buf = fs.readFileSync(abs);
      const detected = detectImageMimeFromBuffer(buf);
      if (!detected) continue;
      const meta = labelMap.get(entry);
      results.push({
        filename: entry,
        label: meta?.label || entry.replace(/\.[a-z]+$/i, ''),
        mimeType: detected.mimeType,
        bytes: stat.size,
        uploadedAt: meta?.uploadedAt || stat.mtime.toISOString(),
      });
    } catch {
      // ignore unreadable entry
    }
  }
  return results;
}

export function loadDesignSpec(workspacePath: string): DesignSpec | null {
  const abs = path.join(workspacePath, DESIGN_SPEC_REL);
  if (!fs.existsSync(abs)) return null;
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as DesignSpec;
  } catch {
    return null;
  }
}

export function hasDesignPrototype(workspacePath: string): boolean {
  const abs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(abs)) return false;
  try {
    return fs.statSync(abs).size > 0;
  } catch {
    return false;
  }
}

export function readDesignPrototypeHtml(workspacePath: string): string | null {
  const abs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

export function readDesignTokensCss(workspacePath: string): string | null {
  const abs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

export function readDesignFigmaSvgRaw(workspacePath: string): string | null {
  const abs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

export function readDesignMarkdown(workspacePath: string): string | null {
  const pipelineAbs = path.join(workspacePath, PIPELINE_DESIGN_MD_REL);
  if (fs.existsSync(pipelineAbs)) return fs.readFileSync(pipelineAbs, 'utf8');
  const rootAbs = path.join(workspacePath, ROOT_DESIGN_MD_REL);
  if (fs.existsSync(rootAbs)) return fs.readFileSync(rootAbs, 'utf8');
  return null;
}

/**
 * Promotes the approved S2 `.pipeline/design-prototype.html` directly into `public/index.html`,
 * `public/styles.css`, `public/app.js`, and (when inline scripts exist) `public/prototype-runtime.js`
 * so S3 tests and S4 production implementation start from a 1:1 visual replica of the approved design
 * draft instead of a generic placeholder template. Output is 100% compliant with `script-src 'self'` CSP.
 */
/**
 * Canonicalizes legacy shorthand canvas stage attributes (`data-webgl` -> `data-ff-webgl`,
 * `data-globe` -> `data-ff-globe`, plus `data-primary`/`data-accent` on those stages) so S2
 * sandboxed previews and S4/S5 production builds ALWAYS resolve the exact same 3D renderer.
 */
function normalizeDeclarativeCanvasAttrs(html: string): string {
  return html.replace(/<canvas\b([^>]*)>/gi, (full, attrs: string) => {
    if (!/\bdata-(?:ff-)?(?:webgl|globe)\b/i.test(attrs)) return full;
    const normalized = attrs
      .replace(/\bdata-webgl(?=\s*=|\s|$)/gi, 'data-ff-webgl')
      .replace(/\bdata-globe(?=\s*=|\s|$)/gi, 'data-ff-globe')
      .replace(/\bdata-primary(?=\s*=)/gi, 'data-ff-primary')
      .replace(/\bdata-accent(?=\s*=)/gi, 'data-ff-accent');
    return `<canvas${normalized}>`;
  });
}

/**
 * Lifts static inline `style="..."` attributes on HTML elements into deterministic `.ff-p-sN`
 * CSS classes so BOTH S2 sandboxed previews and S4 strict-CSP (`style-src 'self'`) production
 * apps render 100% identical padding, widths, and colors with zero Dev/Prod CSP drift.
 */
function liftInlineStylesToClasses(html: string): { html: string; liftedCss: string } {
  const liftedStyleMap = new Map<string, string>();
  const liftedStyleRules: string[] = [];
  const nextHtml = html.replace(
    /<([a-z][a-z0-9-]*)(\b[^>]*?)\s+style=(["'])([^"']+)\3([^>]*)>/gi,
    (full, tag: string, before: string, _q: string, rawCss: string, after: string) => {
      if (/^(?:svg|path|circle|rect|line|polygon|linearGradient|stop)$/i.test(tag)) return full;
      const decl = rawCss.trim().replace(/;+\s*$/, '');
      if (!decl) return `<${tag}${before}${after}>`;
      let cls = liftedStyleMap.get(decl);
      if (!cls) {
        cls = `ff-p-s${liftedStyleMap.size + 1}`;
        liftedStyleMap.set(decl, cls);
        liftedStyleRules.push(`.${cls} { ${decl}; }`);
      }
      const combinedAttrs = `${before}${after}`;
      if (/\bclass\s*=\s*(["'])([^"']*)\1/i.test(combinedAttrs)) {
        const patched = combinedAttrs.replace(
          /\bclass\s*=\s*(["'])([^"']*)\1/i,
          (_cm, cq: string, existing: string) => `class=${cq}${existing} ${cls}${cq}`
        );
        return `<${tag}${patched}>`;
      }
      return `<${tag}${combinedAttrs} class="${cls}">`;
    }
  );
  const liftedCss =
    liftedStyleRules.length > 0
      ? `/* Auto-lifted inline styles for S2/S4 strict-CSP style-src 'self' parity */\n${liftedStyleRules.join('\n')}`
      : '';
  return { html: nextHtml, liftedCss };
}

export function promoteDesignPrototypeToPublic(workspacePath: string): {
  promoted: boolean;
  filesWritten: string[];
} {
  const rawProto = readDesignPrototypeHtml(workspacePath);
  if (!rawProto || !rawProto.trim()) {
    return { promoted: false, filesWritten: [] };
  }

  let html = surgicallyHealAgentPrototype(
    normalizeDeclarativeCanvasAttrs(stripSandboxedPrototypeInjections(rawProto))
  ).html;
  const styleBlocks: string[] = [];
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>\s*/gi, (_m, cssBody: string) => {
    const trimmed = cssBody.trim();
    if (trimmed) styleBlocks.push(trimmed);
    return '';
  });

  // Remove relative `./design-tokens.css` link because `src/server.mjs` merges `.pipeline/design-tokens.css` into `/styles.css`
  html = html.replace(
    /<link\b[^>]*href=["'](?:\.\/|\/)?(?:\.pipeline\/)?design-tokens\.css["'][^>]*>\s*/gi,
    ''
  );

  const classicScriptBlocks: string[] = [];
  const moduleScriptBlocks: string[] = [];
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>\s*/gi, (full, attrs: string, body: string) => {
    const isDataScript = /\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(
      attrs
    );
    const hasSrc = /\bsrc\s*=\s*["'][^"']+["']/i.test(attrs);
    if (isDataScript || hasSrc) return full;
    const trimmed = body.trim();
    if (!trimmed) return '';
    if (/\btype\s*=\s*["']module["']/i.test(attrs)) {
      moduleScriptBlocks.push(trimmed);
    } else {
      classicScriptBlocks.push(trimmed);
    }
    return '';
  });

  // Lift static inline `style="..."` attributes via shared S2/S4 parity helper
  const lifted = liftInlineStylesToClasses(html);
  html = lifted.html;
  if (lifted.liftedCss) {
    styleBlocks.push(lifted.liftedCss);
  }

  // Neutralize any <base> tag or author-written <meta http-equiv="Content-Security-Policy"> tag
  // (HTTP response headers are the authoritative CSP boundary; hardcoded static nonces like
  // `'nonce-prototype-script'` silently block /ui-kit.css, /motion-kit.js, and S2 inline styles!)
  html = html
    .replace(/<base\b[^>]*>\s*/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi, '');

  const hasUiKitFiles =
    fs.existsSync(path.join(workspacePath, 'public/ui-kit.css')) ||
    /\bdata-ff-(?:icon|accordion|modal-open|drawer-open|close)\b|\bff-(?:btn|card|badge|input|select|table|kpi|empty|kbd|drawer-backdrop|modal-backdrop|toast)\b|ForgeFlowUI/.test(
      html
    );
  const headLinks: string[] = [];
  // Kit base layers MUST load BEFORE author /styles.css so bespoke author overrides win the cascade!
  if (hasUiKitFiles && !/href=["']\/ui-kit\.css["']/i.test(html)) {
    headLinks.push('  <link rel="stylesheet" href="/ui-kit.css">');
  }
  if (!/href=["']\/motion-kit\.css["']/i.test(html)) {
    headLinks.push('  <link rel="stylesheet" href="/motion-kit.css">');
  }
  if (!/href=["']\/styles\.css["']/i.test(html)) {
    headLinks.push('  <link rel="stylesheet" href="/styles.css">');
  }
  if (headLinks.length > 0) {
    const linkBlock = `${headLinks.join('\n')}\n`;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${linkBlock}</head>`);
    } else if (/<head(?:\s[^>]*)?>/i.test(html)) {
      html = html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${linkBlock}`);
    } else {
      html = `${linkBlock}${html}`;
    }
  }

  const bodyScripts: string[] = [];
  if (hasUiKitFiles && !/src=["']\/ui-kit\.js["']/i.test(html)) {
    bodyScripts.push('  <script type="module" src="/ui-kit.js"></script>');
  }
  if (!/src=["']\/motion-kit\.js["']/i.test(html)) {
    bodyScripts.push('  <script type="module" src="/motion-kit.js"></script>');
  }
  if (!/src=["']\/app\.js["']/i.test(html)) {
    bodyScripts.push('  <script type="module" src="/app.js"></script>');
  }
  if (classicScriptBlocks.length > 0 && !/src=["']\/prototype-runtime\.js["']/i.test(html)) {
    bodyScripts.push('  <script defer src="/prototype-runtime.js"></script>');
  }
  if (moduleScriptBlocks.length > 0 && !/src=["']\/prototype-module\.js["']/i.test(html)) {
    bodyScripts.push('  <script type="module" src="/prototype-module.js"></script>');
  }
  if (bodyScripts.length > 0) {
    const scriptTagBlock = `${bodyScripts.join('\n')}\n`;
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${scriptTagBlock}</body>`);
    } else {
      html = `${html}\n${scriptTagBlock}`;
    }
  }

  const publicDir = path.join(workspacePath, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const filesWritten: string[] = [];

  fs.writeFileSync(path.join(publicDir, 'index.html'), `${html.trim()}\n`, 'utf8');
  filesWritten.push('public/index.html');

  const tokensCssPath = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const designTokensCss = fs.existsSync(tokensCssPath)
    ? fs.readFileSync(tokensCssPath, 'utf8').trim()
    : '';
  const cssParts: string[] = [];
  if (designTokensCss) {
    cssParts.push(`/* Embedded single-source design tokens (.pipeline/design-tokens.css) */\n${designTokensCss}`);
  }
  if (styleBlocks.length > 0) {
    cssParts.push(`/* Promoted 1:1 from approved .pipeline/design-prototype.html */\n${styleBlocks.join('\n\n')}`);
  }
  const rawMergedCss =
    cssParts.length > 0
      ? `${cssParts.join('\n\n')}\n`
      : '/* Promoted from approved .pipeline/design-prototype.html */\n';
  // Guard bare static `[data-ff-reveal]{opacity:0...}` and `html.js-anim [data-ff-reveal]:not(.in)`
  // rules promoted from prototypes so elements never stay permanently invisible when MotionKit toggles `.is-revealed` / `.in`
  const mergedCss = rawMergedCss
    .replace(
      /(^|[\n}])\s*\[data-ff-reveal\]\s*(\{[^}]*opacity\s*:\s*0(?:\.0+)?[^}]*\})/gi,
      '$1html.ff-motion-ready [data-ff-reveal]:not(.is-revealed):not(.in):not(.is-visible)$2'
    )
    .replace(
      /\[data-ff-reveal\]:not\(\.in\)(?!:not\(\.is-revealed\))/gi,
      '[data-ff-reveal]:not(.in):not(.is-revealed)'
    );
  fs.writeFileSync(path.join(publicDir, 'styles.css'), mergedCss, 'utf8');
  filesWritten.push('public/styles.css');

  const bootAppJs = `/**
 * Production UI Entrypoint — seeded 1:1 from approved .pipeline/design-prototype.html.
 * Mounts the built-in 120fps Motion Kit & WebGL 3D engine; extend or wire live API calls here
 * while strictly preserving the approved DOM structure and visual design tokens.
 */
import * as MotionKit from './motion-kit.js';
import { mountWebglStage } from './webgl-stage.js';
import { mountInteractiveGlobe } from './globe-3d.js';

if (typeof window !== 'undefined' && !window.ForgeFlowMotion) {
  window.ForgeFlowMotion = { ...MotionKit, mountWebglStage, mountInteractiveGlobe };
}

function bootMotion() {
  MotionKit.initMotionKit(document);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootMotion, { once: true });
} else {
  bootMotion();
}
`;
  fs.writeFileSync(path.join(publicDir, 'app.js'), bootAppJs, 'utf8');
  filesWritten.push('public/app.js');

  const normalizeSwallowedCatches = (src: string) =>
    src.replace(
      /\bcatch\s*(?:\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\))?\s*\{\s*\}/g,
      (_m, errVar?: string) => {
        const name = errVar || '_err';
        return `catch (${name}) { console.warn('[prototype]', ${name}); }`;
      }
    );

  if (classicScriptBlocks.length > 0) {
    const runtimeJs = `/* Extracted from approved .pipeline/design-prototype.html (CSP script-src 'self' compliant) */\n${classicScriptBlocks
      .map((blk) => `(function(){\n${normalizeSwallowedCatches(blk)}\n})();`)
      .join('\n\n')}\n`;
    fs.writeFileSync(path.join(publicDir, 'prototype-runtime.js'), runtimeJs, 'utf8');
    filesWritten.push('public/prototype-runtime.js');
  }

  if (moduleScriptBlocks.length > 0) {
    const moduleJs = `/* Extracted ESM module scripts from approved .pipeline/design-prototype.html */\n${moduleScriptBlocks
      .map((blk) => normalizeSwallowedCatches(blk))
      .join('\n\n')}\n`;
    fs.writeFileSync(path.join(publicDir, 'prototype-module.js'), moduleJs, 'utf8');
    filesWritten.push('public/prototype-module.js');
  }

  return { promoted: true, filesWritten };
}

/**
 * Strips ForgeFlow's preview-time injected style/script wrappers so exporting a prototype HTML,
 * editing it locally, and re-importing it back is 100% idempotent with zero duplicated blocks.
 */
export function stripSandboxedPrototypeInjections(rawHtml: string): string {
  return rawHtml
    .replace(/<style\b[^>]*\bid=["']ff-design-tokens-fallback["'][^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<style\b[^>]*\bid=["']ff-design-tokens-inline["'][^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<style\b[^>]*\bid=["']ff-motion-kit-css["'][^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<style\b[^>]*\bid=["']ff-ui-kit-css["'][^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<script\b[^>]*\bid=["']ff-sandbox-storage-shim["'][^>]*>[\s\S]*?<\/script>\s*/gi, '')
    .replace(/<script\b[^>]*\bid=["']ff-motion-kit-runtime["'][^>]*>[\s\S]*?<\/script>\s*/gi, '')
    .replace(/<script\b[^>]*\bid=["']ff-ui-kit-runtime["'][^>]*>[\s\S]*?<\/script>\s*/gi, '')
    .replace(/<!--\s*external stylesheet link omitted under sandbox CSP\s*-->\s*/gi, '');
}

function parseCssCustomPropMap(cssText: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of cssText.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;\n}]+)/g)) {
    const key = m[1]?.toLowerCase();
    const val = m[2]?.trim();
    if (key && val) map[key] = val;
  }
  return map;
}

/**
 * Extracts `:root` CSS variables edited inside an imported prototype HTML document.
 * Checks both the prototype's own `<style>` blocks and any exported `#ff-design-tokens-inline`
 * block, preferring whichever block changed compared to the workspace's previous `design-tokens.css`.
 */
function extractEditedCssVarsFromPrototypeHtml(
  rawHtml: string,
  existingTokensCss?: string | null
): string | null {
  const baseline = existingTokensCss ? parseCssCustomPropMap(existingTokensCss) : {};
  const inlineVars: Record<string, string> = {};
  const authorVars: Record<string, string> = {};

  for (const m of rawHtml.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    if (/\bid=["'](?:ff-design-tokens-fallback|ff-motion-kit-css)["']/i.test(attrs)) continue;
    const extracted = parseCssCustomPropMap(body);
    if (/\bid=["']ff-design-tokens-inline["']/i.test(attrs)) {
      Object.assign(inlineVars, extracted);
    } else {
      Object.assign(authorVars, extracted);
    }
  }

  const allKeys = new Set([...Object.keys(inlineVars), ...Object.keys(authorVars)]);
  if (allKeys.size === 0) return null;

  const resolved: string[] = [];
  for (const key of allKeys) {
    const prev = baseline[key];
    const fromAuthor = authorVars[key];
    const fromInline = inlineVars[key];
    let chosen: string | undefined;
    if (fromAuthor && prev && fromAuthor !== prev) {
      chosen = fromAuthor;
    } else if (fromInline && prev && fromInline !== prev) {
      chosen = fromInline;
    } else {
      chosen = fromAuthor ?? fromInline;
    }
    if (chosen) {
      resolved.push(`  ${key}: ${chosen};`);
    }
  }

  return resolved.length > 0 ? `:root {\n${resolved.join('\n')}\n}` : null;
}

/**
 * Validates and sanitizes a user-imported Figma / vector SVG artboard, stripping script tags
 * and inline event handlers / `javascript:` URLs while preserving vector groups, fills & text.
 */
export function sanitizeImportedFigmaSvg(rawSvg: string): string {
  const trimmed = rawSvg.trim();
  if (!trimmed) {
    throw new Error('导入的 Figma SVG 内容为空');
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_DESIGN_TEXT_BYTES) {
    throw new Error('导入的 Figma SVG 体积超过 4MB 上限');
  }
  const lower = trimmed.toLowerCase();
  const openIdx = lower.indexOf('<svg');
  const closeIdx = lower.lastIndexOf('</svg>');
  if (openIdx === -1 || closeIdx === -1 || closeIdx <= openIdx) {
    throw new Error('仅支持有效的 SVG 矢量文件（须包含完整的 <svg>…</svg> 标签）');
  }
  const sanitized = trimmed
    .replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:iframe|object|embed|script|foreignObject)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /(?:href|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
      ''
    )
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/url\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, 'none');
  return `${sanitized}\n`;
}

const SANDBOX_STORAGE_SHIM_SCRIPT = `<script id="ff-sandbox-storage-shim">
(function(){
  function makeMemStorage(){
    var m = Object.create(null);
    return {
      get length(){ return Object.keys(m).length; },
      key: function(i){ return Object.keys(m)[i] || null; },
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function(k, v){ m[String(k)] = String(v); },
      removeItem: function(k){ delete m[String(k)]; },
      clear: function(){ m = Object.create(null); }
    };
  }
  try {
    window.localStorage.setItem('__ff_sbx__', '1');
    window.localStorage.removeItem('__ff_sbx__');
  } catch (_e) {
    var ls = makeMemStorage(), ss = makeMemStorage();
    try { Object.defineProperty(window, 'localStorage', { configurable: true, get: function(){ return ls; } }); } catch (_e2) {}
    try { Object.defineProperty(window, 'sessionStorage', { configurable: true, get: function(){ return ss; } }); } catch (_e3) {}
  }
})();
</script>`;

const BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS = `:root {
  --ff-space-section: clamp(56px, 7vw, 88px);
  --ff-space-card: 24px;
  --ff-radius: 14px;
  --ff-radius-inner: 8px;
  --ff-duration-fast: 140ms;
  --ff-duration-base: 220ms;
  --ff-duration-slow: 420ms;
  --ff-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --ff-press-scale: 0.97;
}`;

/**
 * Enriches a standalone S2 prototype HTML document for strict CSP (`default-src 'none'`) and
 * opaque-origin `<iframe sandbox="allow-scripts">` previewing:
 *  1) Prepends baseline spacing/motion fallbacks + `.pipeline/design-tokens.css` inside `<head>`
 *     so `--ff-space-card` / `--ff-space-section` / brand tokens never collapse to `0px`.
 *  2) Strips external `<link rel="stylesheet">` tags that `default-src 'none'` would block.
 *  3) Injects an in-memory `localStorage` / `sessionStorage` fallback shim so mock transactions,
 *     cart/wallet persistence, and reset actions never throw `SecurityError` in sandboxed iframes.
 */
export function prepareSandboxedPrototypeHtml(
  workspacePath: string,
  rawHtml: string,
  options?: { includeStorageShim?: boolean }
): string {
  const baseHtml = surgicallyHealAgentPrototype(
    normalizeDeclarativeCanvasAttrs(stripSandboxedPrototypeInjections(rawHtml))
  ).html;
  const tokensAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const tokensCss =
    fs.existsSync(tokensAbs) && fs.statSync(tokensAbs).isFile()
      ? fs.readFileSync(tokensAbs, 'utf8').replace(/<\/style/gi, '<\\/style')
      : '';
  const usesMotionKit =
    /\bdata-ff-(?:webgl|globe|spotlight|tilt|beam|magnetic|ticker|reveal|marquee|marquee-reverse|tabs|shimmer|text-reveal|blur-in|glow-border|stagger-group|kinetic-text|glare-card|scroll-story|story-step|story-panel|scroll-progress|parallax|grid-bg|aurora-bg)\b|\bff-(?:bento|bento-card|bento-row-2|ambient-stage|hero-split|3d-stage|3d-hud|bg-canvas|divider-glow|grain-overlay|blueprint-grid|crosshair|micro-label|content-layer|scroll-story|story-sticky|story-step|glass|surface-hairline|pressable|tabular|img-outline)\b|ForgeFlowMotion/.test(
      baseHtml
    );
  const usesUiKit =
    /\bdata-(?:ff-(?:icon|accordion|modal-open|drawer-open|close|cmdk|copy)|icon)\b|\bff-(?:btn|card|badge|input|select|select-compact|search-field|toolbar|toolbar-group|table|kpi|empty|kbd|drawer-backdrop|modal-backdrop|toast|cmdk|stack|row|between|grid-2|grid-3|container|nav-frosted|icon-box|status-dot|window)\b|\bicon-btn\b|ForgeFlowUI/.test(
      baseHtml
    );
  const motionKitCssBlock = usesMotionKit
    ? `\n<style id="ff-motion-kit-css">\n${buildMotionKitCss().replace(/<\/style/gi, '<\\/style')}\n</style>`
    : '';
  const uiKitCssBlock = usesUiKit
    ? `\n<style id="ff-ui-kit-css">\n${buildUiKitCss().replace(/<\/style/gi, '<\\/style')}\n</style>`
    : '';
  const fallbackBlock = `<style id="ff-design-tokens-fallback">\n${BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS}\n</style>`;
  const headStartInject =
    options?.includeStorageShim === false
      ? fallbackBlock
      : `${fallbackBlock}\n${SANDBOX_STORAGE_SHIM_SCRIPT}`;
  const tokensBlock = tokensCss
    ? `<style id="ff-design-tokens-inline">\n${tokensCss}\n</style>${uiKitCssBlock}${motionKitCssBlock}`
    : `${uiKitCssBlock}${motionKitCssBlock}`;
  // CRITICAL CASCADE ORDER: Inject base tokens + ui-kit + motion-kit AT THE START OF <head> (BEFORE
  // the author's <style>) so bespoke author styles (.ff-nav-frosted fixed header, custom button gradients,
  // container widths) naturally win the CSS cascade instead of being clobbered by base kit defaults!
  const fullHeadStartBlock = tokensBlock ? `${headStartInject}\n${tokensBlock}` : headStartInject;

  const liftedForSandbox = liftInlineStylesToClasses(
    baseHtml
      .replace(
        /<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi,
        '<!-- external stylesheet link omitted under sandbox CSP -->'
      )
      .replace(
        /<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi,
        '<!-- prototype meta CSP omitted; sandbox HTTP header is authoritative -->'
      )
  );
  const liftedSandboxStyleTag = liftedForSandbox.liftedCss
    ? `\n<style id="ff-lifted-inline-styles">\n${liftedForSandbox.liftedCss.replace(/<\/style/gi, '<\\/style')}\n</style>`
    : '';
  let cleanedHtml = liftedForSandbox.html;
  if (liftedSandboxStyleTag) {
    cleanedHtml = /<\/head>/i.test(cleanedHtml)
      ? cleanedHtml.replace(/<\/head>/i, `${liftedSandboxStyleTag}\n</head>`)
      : `${cleanedHtml}${liftedSandboxStyleTag}`;
  }

  let outputHtml: string;
  if (/<head(?:\s[^>]*)?>/i.test(cleanedHtml)) {
    outputHtml = cleanedHtml.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${fullHeadStartBlock}`);
  } else if (/<html(?:\s[^>]*)?>/i.test(cleanedHtml)) {
    outputHtml = cleanedHtml.replace(
      /<html(?:\s[^>]*)?>/i,
      (m) => `${m}\n<head>${fullHeadStartBlock}</head>`
    );
  } else {
    outputHtml = `${fullHeadStartBlock}\n${cleanedHtml}`;
  }

  const runtimeInjections: string[] = [];
  if (usesUiKit) {
    const safeUiBundle = buildInlineUiKitBundleJs().replace(/<\/script/gi, '<\\/script');
    runtimeInjections.push(`<script id="ff-ui-kit-runtime">\n${safeUiBundle}\n</script>`);
  }
  if (usesMotionKit) {
    const safeMotionBundle = buildInlineMotionKitBundleJs().replace(/<\/script/gi, '<\\/script');
    runtimeInjections.push(`<script id="ff-motion-kit-runtime">\n${safeMotionBundle}\n</script>`);
  }
  if (runtimeInjections.length > 0) {
    const runtimeBlock = runtimeInjections.join('\n');
    // Inject built-in runtimes BEFORE the first inline <script> inside <body> so window.ForgeFlowMotion,
    // window.ForgeFlowUI, and declarative <canvas data-ff-webgl|globe> mount in the EXACT same order as S4 production!
    const bodyMatch = outputHtml.match(/<body\b[^>]*>/i);
    const bodyStartIdx = bodyMatch && bodyMatch.index !== undefined ? bodyMatch.index + bodyMatch[0].length : -1;
    const firstBodyScriptRelIdx =
      bodyStartIdx >= 0 ? outputHtml.slice(bodyStartIdx).search(/<script\b/i) : -1;
    if (bodyStartIdx >= 0 && firstBodyScriptRelIdx >= 0) {
      const insertAt = bodyStartIdx + firstBodyScriptRelIdx;
      outputHtml = `${outputHtml.slice(0, insertAt)}${runtimeBlock}\n${outputHtml.slice(insertAt)}`;
    } else if (/<\/body>/i.test(outputHtml)) {
      outputHtml = outputHtml.replace(/<\/body>/i, `${runtimeBlock}\n</body>`);
    } else {
      outputHtml = `${outputHtml}\n${runtimeBlock}`;
    }
  }

  return outputHtml;
}

export interface PrototypeStaticIntegrityReport {
  valid: boolean;
  hasFatalSyntaxOrTagError: boolean;
  violations: string[];
}

const FUSED_HTML_TAG_RE =
  /<(svg|div|span|button|input|img|path|circle|rect|g|section|article|header|footer|main|nav|aside|form|label|table|ul|ol|li|a|p|h[1-6])(width|height|viewBox|fill|stroke|class|id|style|href|src|type|role|tabindex|aria-[a-z-]+|data-[a-z-]+)\s*=/gi;

/**
 * Pure-Node (<1ms) structural integrity verifier for HTML prototypes and UI templates:
 *  1) Compiles every inline `<script>` block with `node:vm` to catch `SyntaxError` typos
 *     (which otherwise kill 100% of event listeners, tickers, modals, and scroll handlers).
 *  2) Detects fused HTML tag names missing whitespace (e.g. `<svgwidth="19"` rendering blank icon boxes).
 *  3) Verifies every fallback-less `var(--token)` is defined in `<style>`, `:root`, inline styles,
 *     `.pipeline/design-tokens.css`, or JS `setProperty('--token', ...)`.
 *  4) Runs `ANTI_SLOP_RULES` (including engineering prompt meta-copy leakage).
 */
export function inspectPrototypeStaticIntegrity(
  html: string,
  extraTokensCss?: string | null
): PrototypeStaticIntegrityReport {
  const violations: string[] = [];
  let hasFatalSyntaxOrTagError = false;

  // 0. Truncated HTML / unclosed <script> or <style> detection (catches LLM max_tokens mid-file cutoff!)
  const openScriptCount = (html.match(/<script\b[^>]*>/gi) ?? []).length;
  const closeScriptCount = (html.match(/<\/script\s*>/gi) ?? []).length;
  if (openScriptCount > closeScriptCount) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 内联 <script> 标签未闭合（共 ${openScriptCount} 个起始标签但仅 ${closeScriptCount} 个闭合标签，疑似模型输出被 max_tokens 截断，会导致整页动态列表与交互全部空白失效）`
    );
  }
  const openStyleCount = (html.match(/<style\b[^>]*>/gi) ?? []).length;
  const closeStyleCount = (html.match(/<\/style\s*>/gi) ?? []).length;
  if (openStyleCount > closeStyleCount) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 内联 <style> 标签未闭合（${openStyleCount} 开 / ${closeStyleCount} 闭，疑似输出被截断）`
    );
  }
  if (/(?:<!doctype\s+html|<html\b|<body\b)/i.test(html) && !/<\/(?:body|html)\s*>/i.test(html)) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      'HTML 文档尾部缺少 </body> 或 </html> 闭合标签（疑似输出被截断，无法安全渲染）'
    );
  }

  // 1. Fused HTML tag attribute check (e.g. <svgwidth="19")
  FUSED_HTML_TAG_RE.lastIndex = 0;
  const fusedMatches: string[] = [];
  let fm: RegExpExecArray | null = FUSED_HTML_TAG_RE.exec(html);
  while (fm && fusedMatches.length < 4) {
    const snippet = `<${fm[1]}${fm[2]}=` ;
    if (!fusedMatches.includes(snippet)) fusedMatches.push(snippet);
    fm = FUSED_HTML_TAG_RE.exec(html);
  }
  if (fusedMatches.length > 0) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 标签与属性缺少空格粘连 (${fusedMatches.join(', ')})，会导致浏览器识别为未知标签、SVG 图标渲染为空白方框`
    );
  }

  // 1b. Unclosed attribute quote inside HTML opening tags (e.g. `<div class="kpi-mini>`)
  const markupWithoutScriptsAndStyles = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const unclosedTagHits: string[] = [];
  const openTagRe = /<[a-z][a-z0-9-]*\s+[^>]*>/gi;
  let tm: RegExpExecArray | null = openTagRe.exec(markupWithoutScriptsAndStyles);
  while (tm && unclosedTagHits.length < 3) {
    const tagText = tm[0]!;
    const stripped = tagText
      .replace(/=\s*"[^"]*"/g, '=')
      .replace(/=\s*'[^']*'/g, '=');
    if (/=\s*["']/.test(stripped)) {
      unclosedTagHits.push(tagText.slice(0, 64));
    }
    tm = openTagRe.exec(markupWithoutScriptsAndStyles);
  }
  if (unclosedTagHits.length > 0) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 标签属性引号未闭合 (${unclosedTagHits.join(' ; ')})，会吞噬后续 DOM 节点导致卡片样式错乱`
    );
  }

  // 1c. Empty icon / broken empty <img> placeholder check (Zero-Empty-Icon Law)
  if (/<[a-z0-9-]+\b[^>]*\bdata-ff-icon\s*=\s*(?:""|''|\s*>)/i.test(markupWithoutScriptsAndStyles)) {
    violations.push(
      '存在空的 data-ff-icon="" 图标占位，必须填写有效内置矢量图标名（如 shield-check / sparkles / coins / chart / zap 等 78+ 图标）'
    );
  }
  if (/<img\b[^>]*\bsrc\s*=\s*(?:""|''|"#"|'#')/i.test(markupWithoutScriptsAndStyles)) {
    violations.push(
      '存在空 src 的 <img> 破损图片占位，请改用内置 <i data-ff-icon="..."> 矢量图标或合法 data:image/svg+xml 图形'
    );
  }

  // 2. Inline <script> JS syntax compilation & DOM-ID function shadowing check via node:vm
  const htmlIds = new Set<string>();
  const idAttrRe = /\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/gi;
  let idm: RegExpExecArray | null = idAttrRe.exec(markupWithoutScriptsAndStyles);
  while (idm) {
    if (idm[1]) htmlIds.add(idm[1]);
    idm = idAttrRe.exec(markupWithoutScriptsAndStyles);
  }
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm: RegExpExecArray | null = scriptRe.exec(html);
  let scriptIdx = 0;
  while (sm) {
    scriptIdx += 1;
    const attrs = sm[1] ?? '';
    const code = sm[2] ?? '';
    const isJsonOrImportMap = /\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(
      attrs
    );
    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);
    if (!isJsonOrImportMap && code.trim().length > 0) {
      // Strip top-level ESM import/export keywords lightly when syntax-checking module blocks via vm.Script
      const syntaxProbe = isModule
        ? code
            .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '')
            .replace(/^\s*import\s+['"][^'"]+['"]\s*;?/gm, '')
            .replace(/^\s*export\s+default\s+/gm, '')
            .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class|\{)/gm, '')
        : code;
      try {
        new vm.Script(syntaxProbe, { filename: `prototype-inline-script-${scriptIdx}.js` });
      } catch (err) {
        hasFatalSyntaxOrTagError = true;
        const msg = err instanceof Error ? err.message : String(err);
        const stackFirst = err instanceof Error ? (err.stack ?? '').split('\n').slice(0, 3).join(' ').trim() : msg;
        violations.push(
          `内联 <script> 存在 JavaScript 语法错误，导致页面全部点击/弹窗/折叠交互失效 (${stackFirst.slice(0, 220)})`
        );
      }
      // Catch dual-renderer canvas collision: a <canvas id="X" data-(ff-)webgl|globe> ALSO grabbing
      // getContext('2d'|'webgl'|'webgl2') in inline script (causes S2 vs S4 shader hijacking & drift!)
      const stageCanvasRe = /<canvas\b([^>]*\bdata-(?:ff-)?(?:webgl|globe)\b[^>]*)>/gi;
      let scm: RegExpExecArray | null = stageCanvasRe.exec(markupWithoutScriptsAndStyles);
      while (scm) {
        const idMatch = scm[1]?.match(/\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/i);
        const canvasId = idMatch?.[1];
        if (
          canvasId &&
          new RegExp(`['"#]${canvasId}['"]`).test(code) &&
          /\.getContext\s*\(\s*['"](?:2d|webgl|webgl2|experimental-webgl)['"]/.test(code)
        ) {
          hasFatalSyntaxOrTagError = true;
          violations.push(
            `3D 画布 #${canvasId} 同时声明了 data-ff-webgl/data-ff-globe 且内联脚本又调用了 getContext()，双渲染器争抢同一画布会导致 S2 与 S4 动效完全不一致（请只使用内置 data-ff-webgl，或移除 data-ff-webgl 仅保留自研画布）`
          );
        }
        scm = stageCanvasRe.exec(markupWithoutScriptsAndStyles);
      }
      // Ban blind hand-coded raw GLSL WebGL shaders in prototypes (models writing raw GLSL blind produce
      // broken flat artifacts like solid yellow donuts; MUST use ForgeFlow's verified data-ff-webgl presets!)
      if (/\b(?:createShader|shaderSource)\s*\(/.test(code)) {
        hasFatalSyntaxOrTagError = true;
        violations.push(
          '禁止在内联脚本中盲写原生 GLSL/WebGL 着色器 (gl.createShader/shaderSource)，极易出现渲染瑕疵与性能失控；请直接使用已验证的内置 GPU 舞台 `<canvas data-ff-webgl="liquid|vortex|silk|mesh|aurora|ribbon|rings|prism|cosmos" data-ff-primary="..." data-ff-accent="...">` 或 `<canvas data-ff-globe>`'
        );
      }
      // Enforce P0 XSS hygiene in S2 prototype scripts too (prevents innerHTML XSS & S2->S4 rewrite drift)
      if (/\.innerHTML\s*[+]?=/.test(code)) {
        violations.push(
          '设计稿内联脚本中使用了 `.innerHTML =` 拼接 HTML/SVG（违反 P0 安全底线且导致 S4 重写漂移）；请改用 `document.createElement` / `ForgeFlowUI.el()` 与内置 `<i data-ff-icon="..."></i>`'
        );
      }
      const fnDeclRe = /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
      let fnm: RegExpExecArray | null = fnDeclRe.exec(code);
      while (fnm) {
        const fnName = fnm[1]!;
        if (htmlIds.has(fnName) && new RegExp(`\\b${fnName}\\s*\\.\\s*addEventListener\\s*\\(`).test(code)) {
          hasFatalSyntaxOrTagError = true;
          violations.push(
            `内联 <script> 中函数名 "${fnName}()" 与 HTML id="${fnName}" 重名并直接调用了 ${fnName}.addEventListener(...)，会导致运行时 TypeError 崩溃；请改用 document.getElementById('${fnName}')`
          );
        }
        fnm = fnDeclRe.exec(code);
      }
    }
    sm = scriptRe.exec(html);
  }

  // 3. Undefined fallback-less CSS custom property check
  const combinedCss = [
    extraTokensCss ?? '',
    ...Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)).map((m) => m[1] ?? ''),
    ...Array.from(html.matchAll(/\bstyle\s*=\s*["']([^"']+)["']/gi)).map((m) => m[1] ?? ''),
  ].join('\n');
  const definedVars = new Set<string>();
  for (const dm of combinedCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    if (dm[1]) definedVars.add(dm[1]);
  }
  for (const jm of html.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) {
    if (jm[1]) definedVars.add(jm[1]);
  }
  const missingVars: string[] = [];
  for (const um of combinedCss.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g)) {
    const varName = um[1];
    const sep = um[2];
    // Only flag fallback-less `var(--foo)` whose `--foo` is never defined anywhere
    if (varName && sep === ')' && !definedVars.has(varName) && !missingVars.includes(varName)) {
      missingVars.push(varName);
    }
  }
  if (missingVars.length > 0) {
    violations.push(
      `使用了未定义且无回退值的 CSS 变量 (${missingVars.slice(0, 6).join(', ')})，会导致卡片 padding 或区块间距坍缩为 0px`
    );
  }

  // 4. Anti-Slop & Prompt Meta-Copy Leakage rules
  for (const rule of ANTI_SLOP_RULES) {
    if (rule.regex.test(html)) {
      violations.push(`[${rule.rule}] ${rule.detail}`);
    }
  }

  return {
    valid: violations.length === 0,
    hasFatalSyntaxOrTagError,
    violations,
  };
}

export function readDesignReferenceBuffer(
  workspacePath: string,
  filename: string
): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null {
  if (!isAllowedDesignRefFilename(filename)) {
    throw new Error('非法设计稿文件名');
  }
  const abs = path.join(workspacePath, DESIGN_REFS_DIR_REL, filename);
  if (!fs.existsSync(abs)) return null;
  const buf = fs.readFileSync(abs);
  const detected = detectImageMimeFromBuffer(buf);
  if (!detected) {
    throw new Error('设计稿图片格式损坏或不受支持');
  }
  return { buffer: buf, mimeType: detected.mimeType };
}

const INTERACTION_TOPOLOGIES: Record<InteractionTopologyId, InteractionTopologyMeta & { keywords: RegExp }> = {
  'scrollytelling-showcase': {
    id: 'scrollytelling-showcase',
    name: '叙事品牌官网 (Narrative Showcase)',
    description: 'Apple 式大留白张力排版 + 动态交互视觉舞台 + 滚动渐进揭示 + 非对称 Bento 特性矩阵（无后台 CRUD 感）',
    keywords: /官网|品牌|落地页|宣传|产品发布|产品主页|个人主页|展示站|门户首页|landing|showcase|official|marketing|apple/,
  },
  kanban: {
    id: 'kanban',
    name: '多泳道状态看板 (Kanban Board)',
    description: '按状态分列流转（待处理 / 进行中 / 已完成），点击卡片可推进状态或滑出详情',
    keywords: /工单|看板|任务|项目|招聘|需求|bug|缺陷|审批|流转|协作|kanban|ticket|issue|board|sprint|crm/,
  },
  timeline: {
    id: 'timeline',
    name: '时间轴与预约流 (Chrono Timeline)',
    description: '按时间/节点纵向串联日程、预约槽位、物流轨迹或审计历史',
    keywords: /预约|日程|排班|门诊|挂号|物流|快递|行程|旅行|活动|审计|历史|播客|timeline|schedule|booking|calendar|track/,
  },
  'catalog-gallery': {
    id: 'catalog-gallery',
    name: '胶囊筛选 + 视觉画廊 (Curated Gallery)',
    description: '顶部分类筛选胶囊（带平滑过渡）+ 多列特色卡片网格，突出商品或作品质感',
    keywords: /电商|商城|餐饮|咖啡|菜单|课程|宠物|门店|作品集|房源|租赁|运动|健身|shop|store|catalog|gallery|menu|portfolio|course/,
  },
  'reader-split': {
    id: 'reader-split',
    name: '目录树 + 沉浸阅读台 (Reader Workbench)',
    description: '左侧章节大纲树 + 右侧 65ch 最佳行宽沉浸阅读与撰稿区',
    keywords: /知识库|文档|博客|文章|笔记|写作|研报|百科|阅读|手册|wiki|docs|blog|note|reader|editorial|journal/,
  },
  'data-ledger': {
    id: 'data-ledger',
    name: '即时检索 + 精密台账 (Precision Ledger)',
    description: '带快捷键 (/) 检索过滤工具栏 + 等宽对齐高密度数据台账',
    keywords: /金融|财务|账单|结算|支付|交易|库存|erp|统计|报表|监控|运维|日志|finance|billing|ledger|table|inventory|metrics|ops/,
  },
};

export function listAllInteractionTopologies(): InteractionTopologyMeta[] {
  return Object.values(INTERACTION_TOPOLOGIES).map(({ id, name, description }) => ({
    id,
    name,
    description,
  }));
}

export function detectInteractionTopology(requirement: string): InteractionTopologyId {
  const lower = requirement.toLowerCase();
  const priorityOrder: InteractionTopologyId[] = [
    'scrollytelling-showcase',
    'timeline',
    'catalog-gallery',
    'reader-split',
    'kanban',
    'data-ledger',
  ];
  for (const id of priorityOrder) {
    if (INTERACTION_TOPOLOGIES[id].keywords.test(lower)) {
      return id;
    }
  }
  return 'kanban';
}

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0]! + clean[0]!, 16),
      parseInt(clean[1]! + clean[1]!, 16),
      parseInt(clean[2]! + clean[2]!, 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hslToHex(h: number, s: number, l: number): string {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return rgbToHex((r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255);
}

function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex) ?? [0, 0, 0];
  const chan = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * chan[0]! + 0.7152 * chan[1]! + 0.0722 * chan[2]!;
}

export function computeContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function computeConcentricInnerRadius(outerRadius: string): string {
  const m = outerRadius.match(/^(\d{1,2})px$/);
  if (!m) return '6px';
  const outer = Number(m[1]);
  if (outer <= 6) return `${Math.max(2, outer - 2)}px`;
  return `${Math.max(4, outer - 4)}px`;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const SEMANTIC_BRAND_PALETTES: { regex: RegExp; primary: string; accent: string }[] = [
  { regex: /咖啡|烘焙|茶|巧克力|木作|coffee|cafe|roast|tea|bakery/, primary: '#5c3a21', accent: '#b45309' },
  { regex: /海洋|航海|潜水|海鲜|水务|旅游|航空|ocean|marine|travel|flight/, primary: '#0e4d64', accent: '#c2410c' },
  { regex: /医疗|诊所|心理|药|护理|牙科|康复|clinic|medical|health|care|dental/, primary: '#1b5e5a', accent: '#2563eb' },
  { regex: /森林|植物|园艺|环保|露营|户外|农业|forest|eco|outdoor|camp|farm/, primary: '#23533a', accent: '#a16207' },
  { regex: /红酒|律所|拍卖|珠宝|剧院|博物馆|艺术|wine|legal|luxury|museum|gallery/, primary: '#6b1d2f', accent: '#92400e' },
  { regex: /光伏|能源|电力|工业|制造|物流|重工|solar|energy|industrial|logistics/, primary: '#9a4b08', accent: '#0f766e' },
];

/**
 * Synthesizes a bespoke, WCAG-AA-compliant color signature for a specific project so two projects
 * sharing the same archetype still receive distinct, domain-authentic palettes without ever drifting
 * into the banned neon indigo/purple AI-slop zone (hue 252°–296°).
 */
export function synthesizeBespokeTokens(
  base: DesignTokens,
  seedText: string,
  contextText: string,
  isDark = false
): DesignTokens {
  let primary = base.primaryColor;
  let accent = base.accentColor;

  // 1. Honor explicit hex color mentioned in requirement / designNotes / humanFeedback
  const explicitHex = contextText.match(/#([0-9a-fA-F]{6})\b/);
  if (explicitHex) {
    primary = `#${explicitHex[1]!.toLowerCase()}`;
  } else {
    const matchedSemantic = SEMANTIC_BRAND_PALETTES.find((p) => p.regex.test(contextText.toLowerCase()));
    if (matchedSemantic && !isDark) {
      primary = matchedSemantic.primary;
      accent = matchedSemantic.accent;
    } else {
      const rgb = hexToRgb(base.primaryColor);
      if (rgb) {
        const seed = hashSeed(seedText);
        const [h0, s0, l0] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
        const hueDelta = ((seed % 37) - 18); // -18° .. +18° bespoke shift
        let h = ((h0 + hueDelta) % 360 + 360) % 360;
        // Physically avoid the cliché AI-slop neon indigo/purple band (252°..296°)
        if (h >= 252 && h <= 296) {
          h = h < 274 ? 236 : 318;
        }
        const s = Math.max(28, Math.min(76, s0 + (((seed >> 6) % 13) - 6)));
        const l = isDark
          ? Math.max(46, Math.min(62, l0 + (((seed >> 12) % 9) - 4)))
          : Math.max(22, Math.min(36, l0 + (((seed >> 12) % 9) - 4)));
        primary = hslToHex(h, s, l);
      }
    }
  }

  // 2. Enforce WCAG AA (>= 4.5:1) contrast for button foreground (--ff-color-on-primary)
  let onPrimary = isDark ? '#0b0e13' : '#ffffff';
  if (computeContrastRatio(onPrimary, primary) < 4.5) {
    const alt = onPrimary === '#ffffff' ? '#0f172a' : '#ffffff';
    if (computeContrastRatio(alt, primary) >= 4.5) {
      onPrimary = alt;
    } else {
      // Darken or lighten primary until contrast with #ffffff or #0b0e13 >= 4.5
      const rgb = hexToRgb(primary) ?? [30, 58, 95];
      let [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
      while (l > 16 && computeContrastRatio('#ffffff', hslToHex(h, s, l)) < 4.5) {
        l -= 3;
      }
      primary = hslToHex(h, s, l);
      onPrimary = '#ffffff';
    }
  }

  return {
    ...base,
    primaryColor: primary,
    onPrimaryColor: onPrimary,
    accentColor: accent,
    innerBorderRadius: computeConcentricInnerRadius(base.borderRadius),
  };
}

/**
 * Selects 3 visually distinct, domain-appropriate aesthetic directions (Diverge → Converge)
 * with bespoke per-project color synthesis so no two projects share a cookie-cutter palette.
 */
export function selectDesignCandidates(
  requirement: string,
  projectName = ''
): DesignDirectionCandidate[] {
  const lower = `${projectName} ${requirement}`.toLowerCase();
  const isShowcase = /官网|落地页|发布页|品牌|展示|炫酷|惊艳|动画|动效|3d|landing|showcase|hero/.test(lower);
  const all = Object.values(ARCHETYPE_LIBRARY);
  const scored = all.map((arch) => {
    const globalRe = new RegExp(arch.keywords.source, 'gi');
    const hits = lower.match(globalRe)?.length ?? 0;
    let score = hits * 12;
    if (isShowcase && (arch.id === 'obsidian-spatial' || arch.id === 'atmospheric-fintech')) {
      score += 8;
    }
    if (isShowcase && arch.id === 'swiss-precision') {
      score -= 6;
    }
    return { arch, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const primary = scored[0]!.score > 0 ? scored[0]!.arch : ARCHETYPE_LIBRARY['calm-utility'];

  const contrastMap: Record<DesignArchetypeId, [DesignArchetypeId, DesignArchetypeId]> = {
    'obsidian-spatial': ['atmospheric-fintech', 'technical-noir'],
    'atmospheric-fintech': ['obsidian-spatial', 'swiss-precision'],
    'swiss-precision': ['technical-noir', 'calm-utility'],
    'editorial-paper': ['organic-craft', 'swiss-precision'],
    'technical-noir': ['obsidian-spatial', 'swiss-precision'],
    'organic-craft': ['editorial-paper', 'neo-brutalist-studio'],
    'calm-utility': ['atmospheric-fintech', 'swiss-precision'],
    'neo-brutalist-studio': ['obsidian-spatial', 'editorial-paper'],
  };

  const [alt1Id, alt2Id] = contrastMap[primary.id];
  const picks = [primary, ARCHETYPE_LIBRARY[alt1Id], ARCHETYPE_LIBRARY[alt2Id]];

  return picks.map((arch, idx) => {
    const bespokeTokens = synthesizeBespokeTokens(
      arch.tokens,
      `${projectName}:${requirement}:${arch.id}`,
      requirement,
      arch.id === 'technical-noir' || arch.id === 'obsidian-spatial'
    );
    return {
      id: arch.id,
      name: arch.name,
      tagline: arch.tagline,
      rationale:
        idx === 0
          ? `最贴合当前业务领域的推荐视觉方向：${bespokeTokens.styleTone}`
          : `差异化备选方向 ${idx}：${bespokeTokens.styleTone}`,
      tokens: bespokeTokens,
      antiPatterns: [...arch.antiPatterns],
    };
  });
}

/**
 * Scans an existing (brownfield) repository for its UI component libraries, CSS framework,
 * theme stylesheets, CSS custom properties, and any existing root `DESIGN.md`.
 */
export function scanExistingProjectStyle(workspacePath: string): ExistingStyleProfile {
  const uiLibraries: string[] = [];
  const cssFrameworks: string[] = [];
  const styleFiles: string[] = [];
  const cssVariables = new Set<string>();

  const rootDesignMdPath = path.join(workspacePath, ROOT_DESIGN_MD_REL);
  let hasExistingDesignMd = false;
  let existingDesignMdSnippet: string | null = null;
  if (fs.existsSync(rootDesignMdPath)) {
    try {
      const content = fs.readFileSync(rootDesignMdPath, 'utf8').trim();
      if (content.length > 0) {
        hasExistingDesignMd = true;
        existingDesignMdSnippet = content.slice(0, 1200);
      }
    } catch {
      // ignore
    }
  }

  const pkgPath = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      const uiCandidates: [string, string][] = [
        ['antd', 'Ant Design'],
        ['@mui/material', 'Material UI'],
        ['@chakra-ui/react', 'Chakra UI'],
        ['@radix-ui/react-dialog', 'Radix UI / shadcn'],
        ['element-plus', 'Element Plus'],
        ['naive-ui', 'Naive UI'],
        ['ant-design-vue', 'Ant Design Vue'],
        ['vuetify', 'Vuetify'],
        ['primevue', 'PrimeVue'],
        ['@headlessui/vue', 'Headless UI'],
        ['@headlessui/react', 'Headless UI'],
        ['lucide-vue-next', 'Lucide Icons'],
        ['lucide-react', 'Lucide Icons'],
        ['nativewind', 'NativeWind'],
        ['react-native-paper', 'React Native Paper'],
      ];
      for (const [pkgName, label] of uiCandidates) {
        if (deps[pkgName] && !uiLibraries.includes(label)) {
          uiLibraries.push(label);
        }
      }
      if (deps.tailwindcss || deps['@tailwindcss/vite'] || deps['@tailwindcss/postcss']) {
        cssFrameworks.push('Tailwind CSS');
      }
      if (deps.sass || deps['node-sass']) cssFrameworks.push('Sass/SCSS');
      if (deps.less) cssFrameworks.push('Less');
      if (deps['styled-components'] || deps['@emotion/react']) cssFrameworks.push('CSS-in-JS');
    } catch {
      // ignore malformed package.json
    }
  }

  for (const cfg of ['tailwind.config.js', 'tailwind.config.ts', 'tailwind.config.mjs', 'tailwind.config.cjs']) {
    if (fs.existsSync(path.join(workspacePath, cfg))) {
      styleFiles.push(cfg);
      if (!cssFrameworks.includes('Tailwind CSS')) cssFrameworks.push('Tailwind CSS');
    }
  }

  const scanDirs = ['src', 'web/src', 'app', 'styles', 'client/src', 'frontend/src'];
  const ignored = new Set(['node_modules', '.git', 'dist', 'build', '.pipeline']);

  const walkStyles = (dir: string, depth: number) => {
    if (depth > 3 || styleFiles.length >= 16 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ignored.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkStyles(abs, depth + 1);
      } else if (/\.(?:css|scss|less)$/i.test(entry.name)) {
        const rel = path.relative(workspacePath, abs);
        styleFiles.push(rel);
        try {
          const content = fs.readFileSync(abs, 'utf8').slice(0, 12_000);
          const matches = content.matchAll(/(--[a-zA-Z0-9_-]{2,40})\s*:\s*([^;\n]{1,48})/g);
          for (const m of matches) {
            if (cssVariables.size < 16) {
              cssVariables.add(`${m[1]}: ${m[2]!.trim()}`);
            }
          }
        } catch {
          // ignore
        }
      }
    }
  };

  for (const relDir of scanDirs) {
    walkStyles(path.join(workspacePath, relDir), 0);
  }

  const parts: string[] = [];
  if (hasExistingDesignMd) parts.push('已检测到仓库既有 DESIGN.md 规范');
  if (cssFrameworks.length > 0) parts.push(`样式方案：${cssFrameworks.join(' / ')}`);
  if (uiLibraries.length > 0) parts.push(`已有组件库：${uiLibraries.join(' / ')}`);
  if (styleFiles.length > 0) parts.push(`样式文件：${styleFiles.slice(0, 4).join(', ')}`);
  if (cssVariables.size > 0) parts.push(`已提取 ${cssVariables.size} 个主题 CSS 变量`);

  const summary =
    parts.length > 0
      ? `存量项目保持现有视觉风格（${parts.join('；')}），严禁推翻既有设计系统或引入冲突的新 UI 库。`
      : '存量项目保持现有视觉与布局风格，不生成新设计稿，新增页面/组件需与现有页面保持一致。';

  return {
    uiLibraries,
    cssFrameworks,
    styleFiles: styleFiles.slice(0, 12),
    cssVariablesSample: [...cssVariables],
    hasExistingDesignMd,
    existingDesignMdSnippet,
    summary,
  };
}

export function resolveEffectiveDesignMode(params: {
  requestedMode: DesignMode;
  isBrownfield: boolean;
  targetType: TargetType;
  hasImportedRefs: boolean;
  hasImportedNotes: boolean;
}): EffectiveDesignMode {
  const { requestedMode, isBrownfield, targetType, hasImportedRefs, hasImportedNotes } = params;

  if (requestedMode === 'imported' || hasImportedRefs) {
    return 'imported';
  }
  if (requestedMode === 'preserve-existing') {
    return 'preserve-existing';
  }
  if (requestedMode === 'generate') {
    return targetType === 'api' ? 'none' : 'generate';
  }

  if (isBrownfield) {
    return hasImportedNotes ? 'imported' : 'preserve-existing';
  }
  if (targetType === 'api') {
    return 'none';
  }
  return 'generate';
}

function extractW3cTokenValue(node: unknown): string | null {
  if (typeof node === 'string' && node.trim()) return node.trim();
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.$value === 'string' && obj.$value.trim()) return obj.$value.trim();
    if (typeof obj.value === 'string' && obj.value.trim()) return obj.value.trim();
  }
  return null;
}

/**
 * Supports 3 real-world token import formats:
 *  1) Flat ForgeFlow JSON: `{ "primaryColor": "#0f766e", "borderRadius": "8px" }`
 *  2) W3C / Figma Variables / Tokens Studio nested JSON: `{ "color": { "primary": { "$value": "#0f766e" } } }`
 *  3) Pasted `:root` CSS Custom Properties: `:root { --primary: #0f766e; --bg: #faf8f5; --radius: 8px; }`
 */
export function mergeCustomTokens(base: DesignTokens, rawInput?: string | null): DesignTokens {
  const raw = rawInput?.trim();
  if (!raw) return base;

  const overrides: Partial<DesignTokens> = {};

  // Case A: CSS Custom Properties block (`--primary: #...;`) — supports multiline font-family/box-shadow values cleanly
  if (!raw.startsWith('{') && /--[a-zA-Z0-9_-]+\s*:/.test(raw)) {
    const cssMap: Record<string, string> = {};
    const strippedComments = raw.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of strippedComments.matchAll(/--([a-zA-Z0-9_-]+)\s*:\s*([^;}]+)/g)) {
      const cleanedVal = m[2]!
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/,\s*$/, '');
      if (cleanedVal) {
        cssMap[m[1]!.toLowerCase()] = cleanedVal;
      }
    }
    const pickCss = (...keys: string[]) => {
      for (const k of keys) {
        if (cssMap[k]) return cssMap[k];
        if (cssMap[`ff-${k}`]) return cssMap[`ff-${k}`];
      }
      for (const k of keys) {
        for (const [ck, cv] of Object.entries(cssMap)) {
          if (k === 'primary' && ck.endsWith('-on-primary')) continue;
          if (ck.endsWith(`-${k}`)) return cv;
        }
      }
      return undefined;
    };
    overrides.primaryColor = pickCss('color-primary', 'primary', 'brand');
    overrides.onPrimaryColor = pickCss('color-on-primary', 'on-primary');
    overrides.accentColor = pickCss('color-accent', 'accent', 'secondary');
    overrides.backgroundColor = pickCss('color-bg', 'bg', 'background', 'canvas');
    overrides.surfaceColor = pickCss('color-surface', 'surface', 'card');
    overrides.borderColor = pickCss('color-border', 'border');
    overrides.textColor = pickCss('color-text', 'text', 'foreground');
    overrides.mutedTextColor = pickCss('color-text-muted', 'text-muted', 'muted', 'muted-foreground');
    overrides.borderRadius = pickCss('radius', 'border-radius');
    overrides.innerBorderRadius = pickCss('radius-inner', 'inner-radius');
    overrides.shadowStyle = pickCss('shadow', 'shadow-card');
    overrides.fontFamily = pickCss('font-body', 'font-sans');
    overrides.headingFontFamily = pickCss('font-heading');
  } else {
    // Case B: Flat JSON or W3C Design Tokens (`$value` / `value`)
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const flat: Record<string, string> = {};
        const walk = (obj: Record<string, unknown>, prefix: string) => {
          for (const [k, v] of Object.entries(obj)) {
            if (k.startsWith('$')) continue;
            const pathKey = prefix ? `${prefix}.${k}`.toLowerCase() : k.toLowerCase();
            const leaf = extractW3cTokenValue(v);
            if (leaf && leaf.length <= 160) {
              flat[pathKey] = leaf;
            } else if (v && typeof v === 'object' && !Array.isArray(v)) {
              walk(v as Record<string, unknown>, pathKey);
            }
          }
        };
        walk(parsed, '');

        const findToken = (...patterns: string[]): string | undefined => {
          for (const pat of patterns) {
            if (flat[pat.toLowerCase()]) return flat[pat.toLowerCase()];
          }
          for (const pat of patterns) {
            const hit = Object.entries(flat).find(([k]) => k.endsWith(`.${pat.toLowerCase()}`));
            if (hit) return hit[1];
          }
          return undefined;
        };

        overrides.primaryColor = findToken('primaryColor', 'color.primary', 'primary', 'brand');
        overrides.onPrimaryColor = findToken('onPrimaryColor', 'color.onPrimary', 'onPrimary');
        overrides.accentColor = findToken('accentColor', 'color.accent', 'accent', 'secondary');
        overrides.surfaceColor = findToken('surfaceColor', 'color.surface', 'surface', 'card');
        overrides.backgroundColor = findToken('backgroundColor', 'color.background', 'color.bg', 'background', 'bg');
        overrides.borderColor = findToken('borderColor', 'color.border', 'border');
        overrides.textColor = findToken('textColor', 'color.text', 'text', 'foreground');
        overrides.mutedTextColor = findToken('mutedTextColor', 'color.textMuted', 'color.muted', 'textMuted', 'muted');
        overrides.borderRadius = findToken('borderRadius', 'radius.outer', 'radius.base', 'radius.md', 'radius');
        overrides.innerBorderRadius = findToken('innerBorderRadius', 'radius.inner');
        overrides.shadowStyle = findToken('shadowStyle', 'shadow.base', 'shadow');
        overrides.fontFamily = findToken('fontFamily', 'font.body', 'typography.body');
        overrides.headingFontFamily = findToken('headingFontFamily', 'font.heading', 'typography.heading');
        overrides.layoutGrammar = findToken('layoutGrammar');
        overrides.styleTone = findToken('styleTone');
      }
    } catch {
      return base;
    }
  }

  const merged: DesignTokens = {
    primaryColor: overrides.primaryColor || base.primaryColor,
    onPrimaryColor: overrides.onPrimaryColor || base.onPrimaryColor,
    accentColor: overrides.accentColor || base.accentColor,
    surfaceColor: overrides.surfaceColor || base.surfaceColor,
    backgroundColor: overrides.backgroundColor || base.backgroundColor,
    borderColor: overrides.borderColor || base.borderColor,
    textColor: overrides.textColor || base.textColor,
    mutedTextColor: overrides.mutedTextColor || base.mutedTextColor,
    borderRadius: overrides.borderRadius || base.borderRadius,
    innerBorderRadius:
      overrides.innerBorderRadius || computeConcentricInnerRadius(overrides.borderRadius || base.borderRadius),
    shadowStyle: overrides.shadowStyle || base.shadowStyle,
    fontFamily: overrides.fontFamily || base.fontFamily,
    headingFontFamily: overrides.headingFontFamily || base.headingFontFamily,
    layoutGrammar: overrides.layoutGrammar || base.layoutGrammar,
    styleTone: overrides.styleTone || base.styleTone,
  };

  if (!overrides.onPrimaryColor && hexToRgb(merged.primaryColor)) {
    merged.onPrimaryColor =
      computeContrastRatio('#ffffff', merged.primaryColor) >= 4.5 ? '#ffffff' : '#0f172a';
  }
  return merged;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildDefaultPages(projectName: string, targetType: TargetType): DesignPageSpec[] {
  if (targetType === 'mobile') {
    return [
      {
        route: '/(tabs)/index',
        name: `${projectName} 主列表页`,
        purpose: '核心记录列表、快速新增入口与下拉刷新同步状态',
        keyComponents: ['SafeAreaView', 'SearchBar', 'RecordCardList', 'PrimaryFAB', 'OfflineBanner'],
        states: ['ready', 'empty', 'loading', 'error'],
      },
      {
        route: '/create',
        name: '新建 / 编辑表单页',
        purpose: '强参数校验表单提交（必填与长度边界提示）',
        keyComponents: ['FormInput', 'ValidationErrorBanner', 'SubmitButton'],
        states: ['ready', 'loading', 'error'],
      },
    ];
  }
  return [
    {
      route: '/',
      name: `${projectName} 主工作台`,
      purpose: '总览关键指标、核心业务列表与快速创建交互',
      keyComponents: ['TopHeader', 'MetricStrip', 'QuickCreateForm', 'DataListTable', 'StatusBadge'],
      states: ['ready', 'empty', 'loading', 'error'],
    },
    {
      route: '/items/:id',
      name: '详情与状态流转抽屉',
      purpose: '查看完整字段、修改状态与操作审计留痕',
      keyComponents: ['DetailDrawer', 'StatusTransitionBar', 'AuditTimeline'],
      states: ['ready', 'loading', 'error'],
    },
  ];
}

function buildDomainSampleRecords(requirement: string): { title: string; tag: string; meta: string }[] {
  const lower = requirement.toLowerCase();
  if (/虚拟币|加密|行情|链上|钱包|代币|交易所|web3|crypto|defi|nft|swap|dex|btc/.test(lower)) {
    return [
      { title: 'BTC / USDT · 比特币现货与链上流动性池', tag: '+2.84%', meta: '$68,420.15 · 市值 $1.35T' },
      { title: 'ETH / USDT · 以太坊主网与 L2 跨链结算', tag: '+1.92%', meta: '$3,720.66 · 市值 $447B' },
      { title: 'SOL / USDT · 高吞吐并行执行公链生态', tag: '+5.31%', meta: '$168.42 · 65k TPS' },
      { title: 'LINK / USDT · 去中心化预言机与 CCIP 网络', tag: '+3.15%', meta: '$17.09 · 市值 $10B' },
    ];
  }
  if (/金融|财务|支付|结算|账单|finance|billing/.test(lower)) {
    return [
      { title: '华东区 Q4 渠道分润对账单 #INV-2026-041', tag: '待核销', meta: '¥48,200.00' },
      { title: '跨境供应商 USD 结算批次 #PAY-8812', tag: '已入账', meta: '$12,450.00' },
      { title: 'SaaS 企业年付合同开票申请 #TAX-309', tag: '审核中', meta: '¥19,800.00' },
    ];
  }
  if (/内容|博客|文档|知识库|社区|wiki|docs|editorial/.test(lower)) {
    return [
      { title: '设计系统演进：为什么我们放弃了默认紫蓝渐变', tag: '已发布', meta: '阅读 6 分钟' },
      { title: 'SQLite WAL 模式在单机高并发场景的压测笔记', tag: '草稿', meta: '修订 v3' },
      { title: '2026 前端无障碍表单校验清单（原生 HTML 优先）', tag: '已发布', meta: '精选专栏' },
    ];
  }
  if (/电商|商城|餐饮|咖啡|健身|宠物|预约|shop|food|pet|fitness/.test(lower)) {
    return [
      { title: '埃塞俄比亚耶加雪菲 · 水洗浅烘 250g 拼配', tag: '在售', meta: '库存 34' },
      { title: '周末手冲体验课预约（周六 14:00 场次）', tag: '余 3 位', meta: '门店 A' },
      { title: '会员季卡续费与积分兑换核销单', tag: '已完成', meta: '核销 128' },
    ];
  }
  if (/ai|agent|运维|监控|日志|部署|devops|pipeline/.test(lower)) {
    return [
      { title: 'prod-ap-east-1 网关 P95 延迟基线巡检', tag: 'healthy', meta: '18.4ms' },
      { title: 'release/v1.4.2 金丝雀 10% 灰度观测窗口', tag: 'canary', meta: '0.00% err' },
      { title: 'staging-db-migration 幂等校验与锁表检查', tag: 'passed', meta: '412ms' },
    ];
  }
  return [
    { title: '客户工单 #TK-1042：企业 SSO 回调域名白名单配置', tag: '处理中', meta: 'P1 · 2h' },
    { title: '季度需求评审 #RQ-218：导出 CSV 与权限分级', tag: '待验收', meta: 'P2 · 今日' },
    { title: '权限审计记录 #AU-891：只读成员访问隔离验证', tag: '已闭环', meta: '已完成' },
  ];
}

export function buildDesignTokensCss(
  tokens: DesignTokens,
  directionName: string,
  motion?: MotionProfile
): string {
  const m = motion ?? MOTION_PRESETS['crisp-snappy'];
  const onPrimary =
    tokens.onPrimaryColor ??
    (hexToRgb(tokens.primaryColor) && computeContrastRatio('#ffffff', tokens.primaryColor) >= 4.5
      ? '#ffffff'
      : '#0f172a');
  const innerRadius = tokens.innerBorderRadius ?? computeConcentricInnerRadius(tokens.borderRadius);
  return `/* Auto-generated by ForgeFlow Design System (${directionName} · ${m.name}) */
/* Single source of truth shared between S2 interactive prototype and S4 production UI */
:root {
  --ff-color-primary: ${tokens.primaryColor};
  --ff-color-on-primary: ${onPrimary};
  --ff-color-accent: ${tokens.accentColor};
  --ff-color-bg: ${tokens.backgroundColor};
  --ff-color-surface: ${tokens.surfaceColor};
  --ff-color-border: ${tokens.borderColor};
  --ff-color-text: ${tokens.textColor};
  --ff-color-text-muted: ${tokens.mutedTextColor};
  --ff-radius: ${tokens.borderRadius};
  --ff-radius-inner: ${innerRadius};
  --ff-space-section: clamp(56px, 7vw, 88px);
  --ff-space-card: 24px;
  --ff-shadow: ${tokens.shadowStyle};
  --ff-shadow-card: ${tokens.shadowStyle};
  --ff-font-body: ${tokens.fontFamily};
  --ff-font-sans: ${tokens.fontFamily};
  --ff-font-heading: ${tokens.headingFontFamily};
  --ff-font-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace;
  --ff-duration-fast: ${m.durationFast};
  --ff-duration-base: ${m.durationBase};
  --ff-duration-slow: ${m.durationSlow};
  --ff-ease: ${m.easing};
  --ff-stagger-ms: ${m.staggerMs}ms;
  --ff-press-scale: ${m.pressScale};
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --ff-duration-fast: 0ms;
    --ff-duration-base: 0ms;
    --ff-duration-slow: 0ms;
    --ff-stagger-ms: 0ms;
    --ff-press-scale: 1;
  }
}
`;
}

export function buildDesignMarkdown(spec: DesignSpec, projectName: string): string {
  const activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0];
  const lines: string[] = [
    `# DESIGN.md — ${projectName}`,
    '',
    `> 此文件是项目的前端视觉与交互契约（Design Contract）。所有 AI Coding Agent 与工程师在编写或修改 UI 前必须遵守此规范。`,
    '',
    '## 1. 设计模式与方向',
    `- **生效模式**: \`${spec.mode}\`（${spec.summary}）`,
  ];

  if (spec.mode === 'imported') {
    lines.push(
      `- **参考图用途**: \`${spec.referenceKind}\`（${
        spec.referenceKind === 'style-moodboard'
          ? '风格情绪板：提取参考图配色、字体气质、边框与留白密度，布局按新项目需求重构'
          : '精确设计稿：严格对齐参考图的布局层级、组件结构与配色'
      }）`
    );
    if (spec.references.length > 0) {
      lines.push(`- **参考图清单**: ${spec.references.map((r) => `\`${r.filename}\` (${r.label})`).join(', ')}`);
    }
  } else if (spec.mode === 'preserve-existing' && spec.existingStyle) {
    lines.push(
      `- **既有样式框架**: ${spec.existingStyle.cssFrameworks.join(', ') || '沿用现有样式'}`,
      `- **既有组件库**: ${spec.existingStyle.uiLibraries.join(', ') || '沿用现有组件'}`,
      `- **核心铁律**: 严禁推翻存量项目视觉风格、严禁引入冲突的新 UI 组件库。`
    );
  } else if (activeDir) {
    const topoMeta = INTERACTION_TOPOLOGIES[spec.topology ?? 'kanban'];
    lines.push(
      `- **选定美学方向**: **${activeDir.name}** — ${activeDir.tagline}`,
      `- **业务交互拓扑**: **${topoMeta.name}**（\`${topoMeta.id}\` — ${topoMeta.description}）`,
      `- **布局语法**: ${spec.tokens.layoutGrammar}`,
      `- **风格基调**: ${spec.tokens.styleTone}`
    );
  }

  if (spec.customPrototypeImported) {
    lines.push(
      `- **用户自定义交互原型**: \`.pipeline/design-prototype.html\`（用户编辑并重新导入的最新设计稿，S4 前端实现必须严格以该原型的布局层级、文案与交互状态为准）`
    );
  }
  if (spec.customFigmaSvgImported) {
    lines.push(
      `- **用户自定义 Figma 矢量稿**: \`.pipeline/design-figma.svg\`（用户从 Figma 编辑后重新导入的矢量分层画板，请严格参考其版式与组件结构）`
    );
  }

  if (spec.designNotes) {
    lines.push('', '## 2. 项目补充设计说明', spec.designNotes);
  }

  if (spec.visualDna) {
    lines.push('', '## 2.5 多模态 VLM 提取的参考图视觉 DNA', spec.visualDna);
  }

  lines.push(
    '',
    '## 3. Design Tokens（物理同源于 `.pipeline/design-tokens.css`）',
    `- \`--ff-color-primary\`: \`${spec.tokens.primaryColor}\``,
    `- \`--ff-color-accent\`: \`${spec.tokens.accentColor}\``,
    `- \`--ff-color-bg\`: \`${spec.tokens.backgroundColor}\``,
    `- \`--ff-color-surface\`: \`${spec.tokens.surfaceColor}\``,
    `- \`--ff-color-border\`: \`${spec.tokens.borderColor}\``,
    `- \`--ff-color-text\`: \`${spec.tokens.textColor}\``,
    `- \`--ff-color-text-muted\`: \`${spec.tokens.mutedTextColor}\``,
    `- \`--ff-radius\`: \`${spec.tokens.borderRadius}\``,
    `- \`--ff-shadow\`: \`${spec.tokens.shadowStyle}\``,
    `- \`--ff-font-heading\`: \`${spec.tokens.headingFontFamily}\``,
    `- \`--ff-font-body\`: \`${spec.tokens.fontFamily}\``,
    '',
    '## 4. 反 AI 味铁律（Anti-Slop Guardrails）',
    ...spec.antiSlopRules.map((r) => `- ${r}`)
  );

  if (activeDir?.antiPatterns.length) {
    lines.push(...activeDir.antiPatterns.map((p) => `- [方向禁用] ${p}`));
  }

  if (spec.aestheticElements?.length) {
    lines.push(
      '',
      '## 5. 按模块组合的美学原语（允许不同区域混搭不同美学元素）',
      ...spec.aestheticElements.map(
        (el) => `- **[${el.scopeLabel}] ${el.name}** (\`${el.id}\`): ${el.description}。适用边界：${el.usageRule}`
      )
    );
  }

  if (spec.motionProfile) {
    lines.push(
      '',
      `## 6. 动效与微交互规范（${spec.motionProfile.name}）`,
      `- **时长阶梯**: fast=\`${spec.motionProfile.durationFast}\` / base=\`${spec.motionProfile.durationBase}\` / slow=\`${spec.motionProfile.durationSlow}\``,
      `- **缓动曲线**: \`${spec.motionProfile.easing}\` · **列表级联步进**: \`${spec.motionProfile.staggerMs}ms\` · **按钮按压缩放**: \`${spec.motionProfile.pressScale}\``,
      ...spec.motionProfile.rules.map((r) => `- ${r}`)
    );
  }

  if (spec.pages.length > 0) {
    lines.push('', '## 7. 页面信息架构与四态要求');
    for (const p of spec.pages) {
      lines.push(
        `- **${p.name}** (\`${p.route}\`): ${p.purpose} — 必须覆盖状态：${p.states.join(' / ')}`
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function deriveCleanHeroSubtitle(projectName: string, requirement: string): string {
  const cleaned = requirement
    .replace(
      /(?:就一个页面即可|不要后端服务|无需后端|无后端|纯\s*web\s*页面即可|纯前端|数据可以\s*mock|主要是官网的风格|但注意性能问题)[，,。；;\s]*/gi,
      ''
    )
    .trim();
  if (cleaned.length >= 14 && cleaned.length <= 96 && !/mock|后端|单页/i.test(cleaned)) {
    return escapeHtml(cleaned);
  }
  const lower = `${projectName}\n${requirement}`.toLowerCase();
  if (/虚拟币|加密|行情|链上|web3|crypto|defi|swap/.test(lower)) {
    return escapeHtml(`${projectName} · 毫秒级链上流动性聚合、透明储备证明与低滑点多链资产交互终端`);
  }
  if (/支付|跨境|金融|结算|fintech|payment/.test(lower)) {
    return escapeHtml(`${projectName} · 面向全球企业的实时多币种清结算、透明费率演算与合规风控引擎`);
  }
  if (/ai|智能体|开发者|云|agent|devtools/.test(lower)) {
    return escapeHtml(`${projectName} · 低延迟智能编排、全链路可观测遥测与开箱即用的生产级工程底座`);
  }
  return escapeHtml(`${projectName} · 首屏即达核心业务价值，支持实时检索、状态流转与平滑交互反馈`);
}

export function buildInteractivePrototypeHtml(params: {
  projectName: string;
  requirement: string;
  spec: DesignSpec;
  directionOverride?: DesignDirectionCandidate | null;
  topologyOverride?: InteractionTopologyId | null;
}): string {
  const { projectName, requirement, spec, directionOverride, topologyOverride } = params;
  const activeDir =
    directionOverride ??
    spec.candidates.find((c) => c.id === spec.selectedDirectionId) ??
    spec.candidates[0] ??
    null;
  const tokens = directionOverride?.tokens ?? spec.tokens ?? activeDir?.tokens;
  const archetypeId = activeDir?.id ?? 'calm-utility';
  const topology: InteractionTopologyId =
    topologyOverride ?? spec.topology ?? detectInteractionTopology(requirement);
  const topoMeta = INTERACTION_TOPOLOGIES[topology];

  const safeName = escapeHtml(projectName);
  const safeReq = deriveCleanHeroSubtitle(projectName, requirement);
  const safeDirName = escapeHtml(activeDir?.name ?? '定制设计方向');
  const safeTopoName = escapeHtml(topoMeta.name);
  const safeTone = escapeHtml(tokens.styleTone);
  const safeHex = (val: string | undefined, fallback: string) =>
    val && /^#[0-9a-fA-F]{3,8}$/.test(val) ? val : fallback;
  const safeCssColor = (val: string | undefined, fallback: string) =>
    val && /^(?:#[0-9a-fA-F]{3,8}|rgba?\([^;{}<>]+\)|hsla?\([^;{}<>]+\)|color-mix\([^;{}<>]+\))$/.test(val.trim())
      ? val.trim()
      : fallback;

  const primary = safeHex(tokens.primaryColor, '#1e3a5f');
  const onPrimary = safeHex(
    tokens.onPrimaryColor,
    computeContrastRatio('#ffffff', primary) >= 4.5 ? '#ffffff' : '#0f172a'
  );
  const accent = safeHex(tokens.accentColor, '#0d9488');
  const bg = safeHex(tokens.backgroundColor, '#f6f6f4');
  const isDark =
    archetypeId === 'technical-noir' ||
    archetypeId === 'obsidian-spatial' ||
    (hexToRgb(bg) ? relativeLuminance(bg) < 0.25 : false);
  const surface = safeCssColor(tokens.surfaceColor, isDark ? '#0f141e' : '#ffffff');
  const border = safeCssColor(
    tokens.borderColor,
    isDark ? 'rgba(255, 255, 255, 0.1)' : '#e2e2dd'
  );
  const text = safeHex(tokens.textColor, isDark ? '#f4f8ff' : '#18181b');
  const muted = safeHex(tokens.mutedTextColor, isDark ? '#9aa7bd' : '#52525b');
  const radius = /^\d{1,2}px$/.test(tokens.borderRadius) ? tokens.borderRadius : '12px';
  const innerRadius =
    tokens.innerBorderRadius && /^\d{1,2}px$/.test(tokens.innerBorderRadius)
      ? tokens.innerBorderRadius
      : computeConcentricInnerRadius(radius);
  const borderWidth = archetypeId === 'neo-brutalist-studio' ? '2px' : '1px';
  const activeElementSet = new Set((spec.aestheticElements ?? []).map((e) => e.id));
  const useHairlineGrid =
    archetypeId === 'swiss-precision' || activeElementSet.has('tabular-hairline-grid');
  const useEditorialRhythm =
    archetypeId === 'editorial-paper' || activeElementSet.has('editorial-reading-rhythm');
  const useStatusBeacons =
    archetypeId === 'technical-noir' || activeElementSet.has('status-beacon-badges');
  const useBentoFocus =
    archetypeId === 'organic-craft' || activeElementSet.has('asymmetric-bento-focus');
  const useOffsetFrame =
    archetypeId === 'neo-brutalist-studio' || activeElementSet.has('offset-hard-frame');

  // Subtle surface texture craft (pure CSS gradients, zero external requests, strict CSP safe)
  const canvasTextureCss =
    archetypeId === 'swiss-precision'
      ? 'background-image: radial-gradient(rgba(17,19,18,0.08) 1px, transparent 1px); background-size: 24px 24px;'
      : archetypeId === 'editorial-paper' || archetypeId === 'organic-craft'
        ? 'background-image: radial-gradient(rgba(28,25,23,0.03) 1px, transparent 0); background-size: 14px 14px;'
        : '';
  const cardRimCss = isDark ? 'box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), var(--ff-shadow);' : 'box-shadow: var(--ff-shadow);';

  const combinedDomainText = `${projectName}\n${requirement}`;
  const sampleRecords = buildDomainSampleRecords(combinedDomainText).map((r, i) => ({
    ...r,
    lane: i === 0 ? 'todo' : i === 1 ? 'doing' : 'done',
    slot: i === 0 ? '09:30' : i === 1 ? '14:00' : '16:30',
  }));
  const sampleRecordsJson = JSON.stringify(sampleRecords).replace(/</g, '\\u003c');

  const pagesHtml = spec.pages
    .map(
      (p) => `
      <div class="page-chip">
        <div class="page-route">${escapeHtml(p.route)}</div>
        <div class="page-name">${escapeHtml(p.name)}</div>
        <div class="page-desc">${escapeHtml(p.purpose)}</div>
      </div>`
    )
    .join('');

  const filterBarHtml = `<div class="toolbar">
      <div class="filter-pills" role="tablist" aria-label="状态筛选">
        <button type="button" class="pill active" data-lane="all">全部</button>
        <button type="button" class="pill" data-lane="todo">待处理</button>
        <button type="button" class="pill" data-lane="doing">进行中</button>
        <button type="button" class="pill" data-lane="done">已完成</button>
      </div>
      <input id="search-input" class="search-box" type="search" placeholder="按 / 检索条目..." aria-label="检索业务条目" />
    </div>`;

  const createCardHtml = `<section class="card">
      <h3 class="section-title">快速录入</h3>
      <p class="meta-note">${safeReq}</p>
      <form id="proto-form">
        <label class="form-label" for="title-input">业务标题（1–120 字符）</label>
        <input id="title-input" class="input" placeholder="输入真实业务记录标题..." maxlength="120" />
        <button type="submit" class="btn-primary">提交记录</button>
      </form>
    </section>`;

  const isCryptoOrGlobal = /虚拟币|加密|行情|链上|全球|跨境|web3|crypto|defi|globe/i.test(combinedDomainText);
  const stageCanvasTag = isCryptoOrGlobal
    ? `<canvas data-ff-globe data-ff-primary="${primary}" data-ff-accent="${accent}" style="width:100%;height:300px;display:block"></canvas>`
    : `<canvas data-ff-webgl="prism" data-ff-primary="${primary}" data-ff-accent="${accent}" style="width:100%;height:300px;display:block"></canvas>`;

  const showcaseStageHtml = `<section class="ff-hero-split">
      <div class="ff-stack" style="--ff-gap:16px">
        <div class="showcase-eyebrow"><i data-ff-icon="sparkles"></i> ${safeDirName}</div>
        <h1 class="showcase-headline" style="margin:0;text-align:left">${safeName}</h1>
        <p class="showcase-sub" style="margin:0;text-align:left">${safeReq}</p>
        <div class="lens-switcher" data-ff-tabs role="tablist" aria-label="交互视角切换" style="width:max-content;margin:4px 0">
          <button type="button" class="pill active" data-lens="0">核心资产</button>
          <button type="button" class="pill" data-lens="1">安全架构</button>
          <button type="button" class="pill" data-lens="2">实时遥测</button>
        </div>
        <div id="lens-caption" class="meta-note">移动光标交互体验实时 3D 视差舞台 · 点击下方条目打开详情抽屉</div>
      </div>
      <div id="kinetic-stage" class="ff-3d-stage" data-ff-beam data-ff-glow-border>
        ${stageCanvasTag}
        <div class="ff-3d-hud ff-between">
          <span class="ff-row"><span class="ff-status-dot"></span><strong class="ff-tabular">99.98% 实时在线</strong></span>
          <svg width="104" height="26" viewBox="0 0 104 26" aria-hidden="true"><path d="M2 21 L18 17 L36 19 L54 10 L72 12 L88 5 L102 7" fill="none" stroke="var(--ff-color-primary)" stroke-width="1.8"/></svg>
        </div>
      </div>
    </section>
    <section class="card" style="margin-top:18px;" data-ff-spotlight data-ff-glow-border>
      <div class="ff-between" style="margin-bottom:10px">
        <h3 class="section-title" style="margin:0"><i data-ff-icon="chart"></i> 核心动态列表（点击任意条目滑出详情抽屉）</h3>
        ${filterBarHtml}
      </div>
      <div id="state-container"></div>
    </section>
    <form id="proto-form" style="display:none"><input id="title-input" /></form>`;

  const mainBodyHtml =
    topology === 'scrollytelling-showcase'
      ? showcaseStageHtml
      : archetypeId === 'technical-noir'
      ? `<div class="noir-frame">
      <aside class="cmd-rail">
        <div class="rail-head"><span class="beacon"></span><span>LIVE · ${escapeHtml(topology.toUpperCase())}</span></div>
        <div class="rail-nav">
          <div class="rail-item active">主工作台</div>
          <div class="rail-item">实时流</div>
          <div class="rail-item">审计规则</div>
        </div>
        <div class="rail-kbd">按 / 快速检索 · Esc 关抽屉</div>
      </aside>
      <div class="noir-main">
        <section class="metrics">
          <div class="metric-cell"><div class="kpi-label">业务记录</div><div class="kpi-val" id="kpi-total">3</div></div>
          <div class="metric-cell"><div class="kpi-label">项目专属色板</div><div class="kpi-val kpi-mono">${primary} · ${accent}</div></div>
          <div class="metric-cell"><div class="kpi-label">交互拓扑</div><div class="kpi-val kpi-mono">${escapeHtml(topology)}</div></div>
        </section>
        ${filterBarHtml}
        <main class="layout ${topology === 'kanban' || topology === 'catalog-gallery' ? 'stack-layout' : ''}">
          ${createCardHtml}
          <section class="card">
            <h3 class="section-title">${safeTopoName}（点击条目滑出详情抽屉）</h3>
            <div id="state-container"></div>
          </section>
        </main>
      </div>
    </div>`
      : archetypeId === 'editorial-paper' || topology === 'reader-split'
        ? `<header class="masthead">
      <div class="masthead-kicker">${safeDirName} · ${safeTopoName}</div>
      <h1 class="masthead-title">${safeName}</h1>
      <p class="masthead-deck">${safeReq}</p>
    </header>
    ${filterBarHtml}
    <main class="layout editorial-layout">
      <section class="card reading-col">
        <h3 class="section-title">${safeTopoName}（点击条目展开阅读抽屉）</h3>
        <div id="state-container"></div>
      </section>
      ${createCardHtml}
    </main>`
        : `${
            useBentoFocus
              ? `<section class="bento-hero">
      <div class="bento-spot">
        <div class="kpi-label">${safeTopoName}</div>
        <h2 class="bento-title">${safeName}</h2>
        <p class="meta-note" style="margin-top:6px;">${safeReq}</p>
      </div>
      <div class="bento-side">
        <div class="kpi-label">实时记录数</div>
        <div class="kpi-val" id="kpi-total" style="font-size:34px;">3</div>
        <div class="meta-note" style="margin-top:6px;">专属色签 ${primary} · 按 / 检索</div>
      </div>
    </section>`
              : `<section class="metrics">
      <div class="metric-cell"><div class="kpi-label">业务记录</div><div class="kpi-val" id="kpi-total">3</div></div>
      <div class="metric-cell"><div class="kpi-label">项目专属色签</div><div class="kpi-val kpi-mono">${primary} · ${accent}</div></div>
      <div class="metric-cell"><div class="kpi-label">交互拓扑</div><div class="kpi-val kpi-mono">${safeTopoName}</div></div>
    </section>`
          }
    ${filterBarHtml}
    <main class="layout ${topology === 'kanban' || topology === 'catalog-gallery' ? 'stack-layout' : ''}">
      ${createCardHtml}
      <section class="card">
        <h3 class="section-title">${safeTopoName}（点击条目滑出详情抽屉）</h3>
        <div id="state-container"></div>
      </section>
    </main>`;

  return `<!doctype html>
<html lang="zh-CN" data-topology="${escapeHtml(topology)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — ${safeDirName}</title>
  <style>
    :root {
      --ff-color-primary: ${primary};
      --ff-color-on-primary: ${onPrimary};
      --ff-color-accent: ${accent};
      --ff-color-bg: ${bg};
      --ff-color-surface: ${surface};
      --ff-color-border: ${border};
      --ff-color-text: ${text};
      --ff-color-text-muted: ${muted};
      --ff-radius: ${radius};
      --ff-radius-inner: ${innerRadius};
      --ff-space-section: clamp(56px, 7vw, 88px);
      --ff-space-card: 20px;
      --ff-shadow: ${tokens.shadowStyle.replace(/[<>]/g, '')};
      --ff-shadow-card: ${tokens.shadowStyle.replace(/[<>]/g, '')};
      --ff-font-body: ${tokens.fontFamily.replace(/[<>]/g, '').replace(/,\s*$/, '') || 'Inter, system-ui, sans-serif'};
      --ff-font-sans: ${tokens.fontFamily.replace(/[<>]/g, '').replace(/,\s*$/, '') || 'Inter, system-ui, sans-serif'};
      --ff-font-heading: ${tokens.headingFontFamily.replace(/[<>]/g, '').replace(/,\s*$/, '') || 'Inter, system-ui, sans-serif'};
      --ff-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --ff-duration-fast: ${spec.motionProfile?.durationFast ?? '120ms'};
      --ff-duration-base: ${spec.motionProfile?.durationBase ?? '180ms'};
      --ff-duration-slow: ${spec.motionProfile?.durationSlow ?? '260ms'};
      --ff-ease: ${spec.motionProfile?.easing ?? 'cubic-bezier(0.2, 0, 0, 1)'};
      --ff-stagger-ms: ${spec.motionProfile?.staggerMs ?? 35}ms;
      --ff-press-scale: ${spec.motionProfile?.pressScale ?? '0.97'};
    }
    @keyframes ff-fade-up {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes ff-shimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        transition-duration: 0.01ms !important;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--ff-font-body);
      background-color: var(--ff-color-bg);
      ${canvasTextureCss}
      color: var(--ff-color-text);
      line-height: ${useEditorialRhythm ? '1.65' : '1.55'};
      -webkit-font-smoothing: antialiased;
    }
    h1, h2, h3, .brand-title { font-family: var(--ff-font-heading); letter-spacing: -0.02em; }
    .shell { max-width: 1100px; margin: 0 auto; padding: 18px; }
    .topbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; padding: 12px 16px; background: var(--ff-color-surface);
      border: ${borderWidth} solid var(--ff-color-border); border-radius: var(--ff-radius);
      ${cardRimCss} margin-bottom: 14px;
    }
    .brand { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .swatch {
      width: 11px; height: 11px; border-radius: ${useHairlineGrid ? '2px' : '999px'};
      background: var(--ff-color-primary); flex-shrink: 0;
    }
    .brand-title { font-weight: 700; font-size: 16px; }
    .dir-pill {
      font-size: 11px; padding: 2px 8px; border-radius: var(--ff-radius-inner);
      border: 1px solid var(--ff-color-border); color: var(--ff-color-text-muted);
      font-family: ui-monospace, SFMono-Regular, monospace;
    }
    .state-bar { display: flex; flex-wrap: wrap; gap: 6px; }
    .state-btn, .pill {
      border: ${borderWidth} solid var(--ff-color-border); background: transparent;
      color: var(--ff-color-text-muted); padding: 5px 10px; border-radius: var(--ff-radius-inner);
      font-size: 12px; cursor: pointer; font-weight: 600;
      transition: transform var(--ff-duration-fast) var(--ff-ease), background-color var(--ff-duration-fast) var(--ff-ease), color var(--ff-duration-fast) var(--ff-ease);
    }
    .state-btn:active, .pill:active { transform: scale(var(--ff-press-scale)); }
    .state-btn:focus-visible, .pill:focus-visible, .btn-primary:focus-visible, .input:focus-visible, .search-box:focus-visible {
      outline: 2px solid var(--ff-color-primary); outline-offset: 2px;
    }
    .state-btn.active, .pill.active {
      background: var(--ff-color-primary); color: var(--ff-color-on-primary);
      border-color: var(--ff-color-primary);
    }
    .toolbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 10px; margin-bottom: 14px;
    }
    .filter-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .search-box {
      min-width: 200px; padding: 6px 11px; border-radius: var(--ff-radius-inner);
      border: ${borderWidth} solid var(--ff-color-border); background: var(--ff-color-surface);
      color: var(--ff-color-text); font-size: 12px; outline: none;
    }
    .noir-frame { display: grid; grid-template-columns: 168px 1fr; gap: 14px; }
    @media (max-width: 720px) { .noir-frame { grid-template-columns: 1fr; } }
    .cmd-rail {
      background: var(--ff-color-surface); border: 1px solid var(--ff-color-border);
      border-radius: var(--ff-radius); padding: 14px; display: flex; flex-direction: column; justify-content: space-between; gap: 12px;
    }
    .rail-head { display: flex; align-items: center; gap: 8px; font-family: ui-monospace, monospace; font-size: 11px; color: var(--ff-color-primary); font-weight: 700; }
    .beacon { width: 7px; height: 7px; border-radius: 999px; background: var(--ff-color-primary); box-shadow: 0 0 0 3px rgba(16,185,129,0.2); }
    .rail-nav { display: flex; flex-direction: column; gap: 4px; }
    .rail-item { padding: 7px 10px; border-radius: var(--ff-radius-inner); font-size: 12px; color: var(--ff-color-text-muted); }
    .rail-item.active { background: rgba(16,185,129,0.14); color: var(--ff-color-text); font-weight: 600; }
    .rail-kbd { font-family: ui-monospace, monospace; font-size: 10px; color: var(--ff-color-text-muted); border: 1px solid var(--ff-color-border); border-radius: var(--ff-radius-inner); padding: 5px 8px; text-align: center; }
    .masthead { padding: 16px 4px 18px; border-bottom: 1px solid var(--ff-color-border); margin-bottom: 14px; }
    .masthead-kicker { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ff-color-primary); font-weight: 700; }
    .masthead-title { font-size: 30px; margin: 6px 0 8px; line-height: 1.15; }
    .masthead-deck { font-size: 14px; color: var(--ff-color-text-muted); max-width: 65ch; margin: 0; }
    .bento-hero { display: grid; grid-template-columns: 1.65fr 1fr; gap: 12px; margin-bottom: 14px; }
    @media (max-width: 640px) { .bento-hero { grid-template-columns: 1fr; } }
    .bento-spot, .bento-side {
      background: var(--ff-color-surface); border: ${borderWidth} solid var(--ff-color-border);
      border-radius: var(--ff-radius); ${cardRimCss} padding: 18px;
    }
    .bento-title { margin: 6px 0 0; font-size: 22px; }
    .showcase-hero { text-align: center; padding: 36px 16px 24px; }
    .showcase-eyebrow { font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--ff-color-primary); }
    .showcase-headline { font-size: clamp(2rem, 5vw, 3.4rem); line-height: 1.08; letter-spacing: -0.035em; margin: 10px auto 12px; max-width: 18ch; }
    .showcase-sub { font-size: 15px; color: var(--ff-color-text-muted); max-width: 56ch; margin: 0 auto 20px; }
    .lens-switcher { display: inline-flex; gap: 6px; padding: 4px; border-radius: 999px; border: 1px solid var(--ff-color-border); background: var(--ff-color-surface); margin-bottom: 18px; }
    .lens-switcher .pill { border: 0; border-radius: 999px; padding: 6px 14px; }
    .kinetic-stage {
      position: relative; max-width: 720px; margin: 0 auto; padding: 22px;
      border-radius: var(--ff-radius); border: ${borderWidth} solid var(--ff-color-border);
      background: radial-gradient(280px circle at var(--spot-x, 50%) var(--spot-y, 50%), rgba(128,128,128,0.11), transparent 70%), var(--ff-color-surface);
      ${cardRimCss} overflow: hidden;
    }
    #k-ring-mid, #k-core, #k-ring-outer { transition: transform var(--ff-duration-slow) var(--ff-ease); transform-origin: 280px 100px; }
    .metrics {
      display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: ${useHairlineGrid ? '0' : '12px'};
      margin-bottom: 14px;
      ${useHairlineGrid ? `border: 1px solid var(--ff-color-border); background: var(--ff-color-surface);` : ''}
    }
    @media (max-width: 640px) { .metrics { grid-template-columns: 1fr; } }
    .metric-cell {
      background: var(--ff-color-surface);
      border: ${useHairlineGrid ? '0' : `${borderWidth} solid var(--ff-color-border)`};
      ${useHairlineGrid ? `border-right: 1px solid var(--ff-color-border);` : `border-radius: var(--ff-radius); ${cardRimCss}`}
      padding: 13px 15px;
    }
    .metric-cell:last-child { border-right: 0; }
    .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ff-color-text-muted); }
    .kpi-val { font-size: 22px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .kpi-mono { font-size: 13px; padding-top: 6px; font-family: ui-monospace, monospace; }
    .layout { display: grid; grid-template-columns: 1fr 1.85fr; gap: 14px; }
    .stack-layout { grid-template-columns: 1fr; }
    .editorial-layout { grid-template-columns: 1.7fr 1fr; }
    @media (max-width: 760px) { .layout, .editorial-layout { grid-template-columns: 1fr; } }
    .card {
      background: var(--ff-color-surface); border: ${borderWidth} solid var(--ff-color-border);
      border-radius: var(--ff-radius); ${cardRimCss} padding: 16px;
    }
    .reading-col .item-title { font-family: var(--ff-font-heading); font-size: 15px; }
    .section-title { margin: 0 0 6px; font-size: 15px; font-weight: 700; }
    .meta-note { font-size: 12px; color: var(--ff-color-text-muted); margin: 0; }
    .form-label { display: block; font-size: 12px; font-weight: 600; margin: 12px 0 6px; color: var(--ff-color-text-muted); }
    .input {
      width: 100%; padding: 9px 12px; border-radius: var(--ff-radius-inner);
      border: ${borderWidth} solid var(--ff-color-border); font-size: 14px;
      outline: none; margin-bottom: 10px; background: var(--ff-color-bg); color: var(--ff-color-text);
    }
    .input:focus { border-color: var(--ff-color-primary); }
    .btn-primary {
      width: 100%; padding: 10px 14px; border: ${borderWidth} solid var(--ff-color-primary);
      border-radius: var(--ff-radius-inner); background: var(--ff-color-primary);
      color: var(--ff-color-on-primary); font-weight: 600; font-size: 14px; cursor: pointer;
      ${useOffsetFrame ? 'box-shadow: 3px 3px 0 #18181b;' : ''}
      transition: transform var(--ff-duration-fast) var(--ff-ease), opacity var(--ff-duration-fast) var(--ff-ease);
    }
    .btn-primary:hover { opacity: 0.94; ${useOffsetFrame ? 'transform: translate(-1px, -1px);' : ''} }
    .btn-primary:active { transform: ${useOffsetFrame ? 'translate(2px, 2px)' : 'scale(var(--ff-press-scale))'}; }
    .list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
    .kanban-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 12px; }
    @media (max-width: 720px) { .kanban-grid { grid-template-columns: 1fr; } }
    .kanban-col { border: 1px solid var(--ff-color-border); border-radius: var(--ff-radius-inner); padding: 10px; background: var(--ff-color-bg); }
    .kanban-head { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ff-color-text-muted); margin-bottom: 8px; display: flex; justify-content: space-between; }
    .gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; margin-top: 12px; }
    .timeline-list { position: relative; padding-left: 20px; border-left: 2px solid var(--ff-color-border); display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
    .timeline-node { position: relative; }
    .timeline-node::before { content: ''; position: absolute; left: -25px; top: 14px; width: 8px; height: 8px; border-radius: 999px; background: var(--ff-color-primary); border: 2px solid var(--ff-color-surface); }
    .ledger-table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    .ledger-table th { text-align: left; font-size: 11px; text-transform: uppercase; color: var(--ff-color-text-muted); padding: 8px 10px; border-bottom: 1px solid var(--ff-color-border); }
    .ledger-table td { padding: 10px; border-bottom: 1px solid var(--ff-color-border); font-variant-numeric: tabular-nums; }
    .ledger-row { cursor: pointer; transition: background-color var(--ff-duration-fast) var(--ff-ease); }
    .ledger-row:hover { background: var(--ff-color-bg); }
    .item {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 12px 14px; border-radius: var(--ff-radius-inner); cursor: pointer;
      border: 1px solid var(--ff-color-border); background: var(--ff-color-surface);
      animation: ff-fade-up var(--ff-duration-base) var(--ff-ease) both;
      transition: transform var(--ff-duration-fast) var(--ff-ease), border-color var(--ff-duration-fast) var(--ff-ease);
    }
    .item:hover { border-color: var(--ff-color-primary); transform: translateY(-1px); }
    .item-title { font-size: 14px; font-weight: 600; }
    .item-meta { font-size: 12px; color: var(--ff-color-text-muted); font-variant-numeric: tabular-nums; margin-top: 2px; }
    .badge {
      display: inline-flex; align-items: center; gap: 6px;
      font-size: 11px; padding: 2px 9px; border-radius: var(--ff-radius-inner);
      border: 1px solid var(--ff-color-border); color: var(--ff-color-accent);
      font-weight: 600; white-space: nowrap;
    }
    .badge-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--ff-color-accent); }
    .banner-err {
      padding: 12px; border-radius: var(--ff-radius-inner);
      background: ${isDark ? 'rgba(220,38,38,0.16)' : '#fef2f2'};
      color: ${isDark ? '#fca5a5' : '#991b1b'};
      border: 1px solid ${isDark ? 'rgba(248,113,113,0.4)' : '#fecaca'}; font-size: 13px;
    }
    .empty-box {
      padding: 28px 16px; text-align: center; color: var(--ff-color-text-muted);
      border: 1px dashed var(--ff-color-border); border-radius: var(--ff-radius-inner); font-size: 13px;
    }
    .skeleton {
      height: 52px; border-radius: var(--ff-radius-inner);
      background: linear-gradient(90deg, ${isDark ? 'rgba(255,255,255,0.04) 25%, rgba(255,255,255,0.1) 50%, rgba(255,255,255,0.04) 75%' : 'rgba(24,24,27,0.05) 25%, rgba(24,24,27,0.11) 50%, rgba(24,24,27,0.05) 75%'});
      background-size: 200% 100%;
      animation: ff-shimmer 1.4s linear infinite;
    }
    .pages-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 14px; }
    .page-chip {
      background: var(--ff-color-surface); border: ${borderWidth} solid var(--ff-color-border);
      border-radius: var(--ff-radius); padding: 12px;
    }
    .page-route { font-family: ui-monospace, monospace; font-size: 11px; color: var(--ff-color-primary); }
    .page-name { font-weight: 600; font-size: 13px; margin-top: 2px; }
    .page-desc { font-size: 12px; color: var(--ff-color-text-muted); margin-top: 4px; }
    .drawer-backdrop {
      position: fixed; inset: 0; background: rgba(15, 23, 42, 0.36);
      opacity: 0; pointer-events: none;
      transition: opacity var(--ff-duration-base) var(--ff-ease);
    }
    .drawer-backdrop.open { opacity: 1; pointer-events: auto; }
    .drawer {
      position: fixed; top: 12px; right: 12px; bottom: 12px; width: min(360px, calc(100vw - 24px));
      background: var(--ff-color-surface); border: ${borderWidth} solid var(--ff-color-border);
      border-radius: var(--ff-radius); box-shadow: 0 18px 40px rgba(0,0,0,0.18);
      padding: 18px; transform: translateX(110%);
      transition: transform var(--ff-duration-slow) var(--ff-ease);
      display: flex; flex-direction: column; gap: 12px;
    }
    .drawer-backdrop.open .drawer { transform: translateX(0); }
    .drawer-close {
      align-self: flex-end; border: 1px solid var(--ff-color-border); background: transparent;
      color: var(--ff-color-text-muted); border-radius: var(--ff-radius-inner); padding: 4px 10px; cursor: pointer; font-size: 12px;
    }
    .toast {
      position: fixed; bottom: 16px; right: 16px; padding: 9px 14px;
      background: var(--ff-color-primary); color: var(--ff-color-on-primary);
      border-radius: var(--ff-radius-inner); font-size: 12px; font-weight: 600;
      opacity: 0; transform: translateY(10px); pointer-events: none;
      transition: opacity var(--ff-duration-base) var(--ff-ease), transform var(--ff-duration-base) var(--ff-ease);
    }
    .toast.show { opacity: 1; transform: translateY(0); }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div>
        <div class="brand">
          <span class="swatch"></span>
          <span class="brand-title">${safeName}</span>
          <span class="dir-pill">${safeDirName}</span>
          <span class="dir-pill">${safeTopoName}</span>
        </div>
        <p class="meta-note" style="margin-top:4px;">${safeTone}</p>
      </div>
      <div class="state-bar" role="group" aria-label="原型状态预览">
        <button class="state-btn active" data-state="ready">正常态</button>
        <button class="state-btn" data-state="empty">空态</button>
        <button class="state-btn" data-state="loading">加载态</button>
        <button class="state-btn" data-state="error">报错态</button>
      </div>
    </header>

    ${mainBodyHtml}

    <section class="pages-row">${pagesHtml}</section>
  </div>

  <div id="drawer-backdrop" class="drawer-backdrop" aria-hidden="true">
    <aside class="drawer" role="dialog" aria-label="条目详情抽屉">
      <button id="drawer-close" class="drawer-close" type="button">关闭 (Esc) ✕</button>
      <div class="kpi-label">详情抽屉（平滑滑入微动效）</div>
      <h3 id="drawer-title" class="section-title" style="font-size:18px;"></h3>
      <p id="drawer-meta" class="meta-note"></p>
      <div id="drawer-badge"></div>
      <button id="drawer-advance" type="button" class="btn-primary" style="margin-top:6px;">推进流转状态 →</button>
      <p class="meta-note" style="margin-top:6px;line-height:1.65;">
        同心圆角（外 ${radius} / 内 ${innerRadius}）与 WCAG AA 对比度已物理锁定至 design-tokens.css。
      </p>
    </aside>
  </div>

  <div id="proto-toast" class="toast" role="status" aria-live="polite"></div>

  <script>
    const items = ${sampleRecordsJson};
    const topology = ${JSON.stringify(topology)};
    const showBeaconDot = ${useStatusBeacons ? 'true' : 'false'};
    let currentState = 'ready';
    let filterLane = 'all';
    let searchQuery = '';
    let activeItemRef = null;
    let toastTimer = null;

    const container = document.getElementById('state-container');
    const totalEl = document.getElementById('kpi-total');
    const backdrop = document.getElementById('drawer-backdrop');
    const drawerTitle = document.getElementById('drawer-title');
    const drawerMeta = document.getElementById('drawer-meta');
    const drawerBadge = document.getElementById('drawer-badge');
    const toastEl = document.getElementById('proto-toast');
    const searchInput = document.getElementById('search-input');

    function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

    function notify(msg) {
      toastEl.textContent = msg;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2000);
    }

    function openDrawer(it) {
      activeItemRef = it;
      drawerTitle.textContent = it.title;
      drawerMeta.textContent = it.meta + ' · 时段 ' + (it.slot || '即时');
      drawerBadge.innerHTML = '<span class="badge">' + (showBeaconDot ? '<span class="badge-dot"></span>' : '') + esc(it.tag) + '</span>';
      backdrop.classList.add('open');
      backdrop.setAttribute('aria-hidden', 'false');
    }

    function closeDrawer() {
      backdrop.classList.remove('open');
      backdrop.setAttribute('aria-hidden', 'true');
    }

    document.getElementById('drawer-close').addEventListener('click', closeDrawer);
    document.getElementById('drawer-advance').addEventListener('click', function () {
      if (!activeItemRef) return;
      activeItemRef.lane = activeItemRef.lane === 'todo' ? 'doing' : 'done';
      activeItemRef.tag = activeItemRef.lane === 'doing' ? '进行中' : '已完成';
      openDrawer(activeItemRef);
      render();
      notify('状态已推进为：' + activeItemRef.tag);
    });
    backdrop.addEventListener('click', function (e) { if (e.target === backdrop) closeDrawer(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeDrawer();
      if (e.key === '/' && document.activeElement !== searchInput && document.activeElement.tagName !== 'INPUT') {
        e.preventDefault();
        if (searchInput) searchInput.focus();
      }
    });

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        searchQuery = (searchInput.value || '').trim().toLowerCase();
        render();
      });
    }

    document.querySelectorAll('.pill').forEach(function (p) {
      p.addEventListener('click', function () {
        filterLane = p.getAttribute('data-lane') || 'all';
        document.querySelectorAll('.pill').forEach(function (b) { b.classList.remove('active'); });
        p.classList.add('active');
        render();
      });
    });

    function renderCardHtml(it, idx) {
      return '<div class="item" data-idx="' + idx + '" style="animation-delay:calc(var(--ff-stagger-ms) * ' + idx + ')"><div><div class="item-title">' + esc(it.title) + '</div><div class="item-meta">' + esc(it.meta) + '</div></div><span class="badge">' + (showBeaconDot ? '<span class="badge-dot"></span>' : '') + esc(it.tag) + '</span></div>';
    }

    function bindItemClicks() {
      container.querySelectorAll('[data-idx]').forEach(function (el) {
        el.addEventListener('click', function () {
          const i = Number(el.getAttribute('data-idx'));
          if (items[i]) openDrawer(items[i]);
        });
      });
    }

    function render() {
      if (totalEl) totalEl.textContent = String(items.length);
      if (currentState === 'loading') {
        container.innerHTML = '<div class="list"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';
        return;
      }
      if (currentState === 'error') {
        container.innerHTML = '<div class="banner-err">服务连接超时（模拟报错态），输入内容已保留，请点击正常态恢复。</div>';
        return;
      }
      const visible = items
        .map(function (it, idx) { return { it: it, idx: idx }; })
        .filter(function (row) {
          if (filterLane !== 'all' && row.it.lane !== filterLane) return false;
          if (searchQuery && row.it.title.toLowerCase().indexOf(searchQuery) === -1) return false;
          return true;
        });

      if (currentState === 'empty' || visible.length === 0) {
        container.innerHTML = '<div class="empty-box"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin:0 auto 8px;display:block;opacity:0.55"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9h10M7 13h6"/></svg><div>当前筛选条件下暂无记录，可在表单区录入新业务数据。</div></div>';
        return;
      }

      if (topology === 'kanban') {
        const lanes = [
          { key: 'todo', label: '待处理' },
          { key: 'doing', label: '进行中' },
          { key: 'done', label: '已完成' }
        ];
        container.innerHTML = '<div class="kanban-grid">' + lanes.map(function (ln) {
          const colRows = visible.filter(function (r) { return r.it.lane === ln.key; });
          return '<div class="kanban-col"><div class="kanban-head"><span>' + ln.label + '</span><span>' + colRows.length + '</span></div><div class="list" style="margin-top:0">' + (colRows.map(function (r) { return renderCardHtml(r.it, r.idx); }).join('') || '<div class="meta-note">空泳道</div>') + '</div></div>';
        }).join('') + '</div>';
      } else if (topology === 'timeline') {
        container.innerHTML = '<div class="timeline-list">' + visible.map(function (r) {
          return '<div class="timeline-node"><div class="meta-note" style="font-family:ui-monospace,monospace;margin-bottom:4px;">' + esc(r.it.slot || '10:00') + '</div>' + renderCardHtml(r.it, r.idx) + '</div>';
        }).join('') + '</div>';
      } else if (topology === 'catalog-gallery') {
        container.innerHTML = '<div class="gallery-grid">' + visible.map(function (r) {
          return '<div class="item" data-idx="' + r.idx + '" style="flex-direction:column;align-items:flex-start;animation-delay:calc(var(--ff-stagger-ms) * ' + r.idx + ')"><span class="badge">' + esc(r.it.tag) + '</span><div class="item-title" style="margin-top:6px;">' + esc(r.it.title) + '</div><div class="item-meta">' + esc(r.it.meta) + '</div></div>';
        }).join('') + '</div>';
      } else if (topology === 'data-ledger') {
        container.innerHTML = '<table class="ledger-table"><thead><tr><th>业务标题</th><th>指标 / 金额</th><th>状态</th></tr></thead><tbody>' + visible.map(function (r) {
          return '<tr class="ledger-row" data-idx="' + r.idx + '"><td style="font-weight:600">' + esc(r.it.title) + '</td><td>' + esc(r.it.meta) + '</td><td><span class="badge">' + (showBeaconDot ? '<span class="badge-dot"></span>' : '') + esc(r.it.tag) + '</span></td></tr>';
        }).join('') + '</tbody></table>';
      } else {
        container.innerHTML = '<div class="list">' + visible.map(function (r) { return renderCardHtml(r.it, r.idx); }).join('') + '</div>';
      }
      bindItemClicks();
    }

    document.querySelectorAll('.state-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        currentState = btn.getAttribute('data-state') || 'ready';
        document.querySelectorAll('.state-btn').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        render();
      });
    });

    document.getElementById('proto-form').addEventListener('submit', function (e) {
      e.preventDefault();
      const input = document.getElementById('title-input');
      const val = (input.value || '').trim();
      if (!val) return;
      items.unshift({ title: val, tag: '新建', meta: '刚刚录入', lane: 'todo', slot: '刚刚' });
      input.value = '';
      currentState = 'ready';
      filterLane = 'all';
      document.querySelectorAll('.state-btn').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-state') === 'ready');
      });
      document.querySelectorAll('.pill').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-lane') === 'all');
      });
      render();
      notify('已录入新业务记录');
    });

    const kStage = document.getElementById('kinetic-stage');
    if (kStage) {
      kStage.addEventListener('pointermove', function (e) {
        const rect = kStage.getBoundingClientRect();
        kStage.style.setProperty('--spot-x', (e.clientX - rect.left) + 'px');
        kStage.style.setProperty('--spot-y', (e.clientY - rect.top) + 'px');
      });
      const lensTexts = [
        '克制留白与大字重视觉锚点，让核心价值第一眼直达用户',
        '精密几何比例与同心圆角细节，遵循 60fps GPU 合成物理曲线',
        '全状态无障碍反馈与响应式视口自适应，兼顾叙事美感与真实交互'
      ];
      document.querySelectorAll('[data-lens]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const idx = Number(btn.getAttribute('data-lens') || '0');
          document.querySelectorAll('[data-lens]').forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          const mid = document.getElementById('k-ring-mid');
          const core = document.getElementById('k-core');
          const cap = document.getElementById('lens-caption');
          if (mid) mid.style.transform = 'rotate(' + (idx * 65) + 'deg) scale(' + (1 + idx * 0.12) + ')';
          if (core) core.style.transform = 'scale(' + (1 + idx * 0.22) + ')';
          if (cap) cap.textContent = lensTexts[idx] || lensTexts[0];
        });
      });
    }

    render();
  </script>
</body>
</html>
`;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateSvgText(raw: string, maxUnits = 34): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  let units = 0;
  let out = '';
  for (const ch of clean) {
    units += ch.charCodeAt(0) > 255 ? 1.85 : 1;
    if (units > maxUnits) {
      return `${out}…`;
    }
    out += ch;
  }
  return out;
}

function parseCubicBezierArray(easing: string): [number, number, number, number] {
  const m = easing.match(
    /cubic-bezier\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*\)/i
  );
  if (!m) return [0.2, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

function decodeHtmlEntitiesPlain(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPrototypeCopyForFigma(
  html: string | null | undefined,
  projectName: string,
  requirement: string
): {
  headline: string;
  subheadline: string;
  ctaLabel: string;
  navItems: string[];
  records: { title: string; tag: string; meta: string }[];
} {
  const fallbackRecords = buildDomainSampleRecords(requirement);
  if (!html || html.length < 60) {
    return {
      headline: projectName,
      subheadline: requirement.slice(0, 140),
      ctaLabel: '新建记录',
      navItems: ['总览工作台', '业务流转', '审计留痕'],
      records: fallbackRecords,
    };
  }

  const h1Match = html.match(/<h1[^>]*>([\s\S]{1,220}?)<\/h1>/i);
  const h2Matches = [...html.matchAll(/<h[23][^>]*>([\s\S]{1,180}?)<\/h[23]>/gi)]
    .map((m) => decodeHtmlEntitiesPlain(m[1] ?? ''))
    .filter((t) => t.length >= 2 && t.length <= 80);
  const pMatches = [...html.matchAll(/<p[^>]*>([\s\S]{1,280}?)<\/p>/gi)]
    .map((m) => decodeHtmlEntitiesPlain(m[1] ?? ''))
    .filter((t) => t.length >= 6);
  const btnMatches = [...html.matchAll(/<button[^>]*>([\s\S]{1,90}?)<\/button>/gi)]
    .map((m) => decodeHtmlEntitiesPlain(m[1] ?? ''))
    .filter(
      (t) =>
        t.length >= 2 &&
        t.length <= 24 &&
        !/^(?:全部|Ready|Empty|Loading|Error|关闭|✕|×)$/i.test(t)
    );

  const headline = decodeHtmlEntitiesPlain(h1Match?.[1] ?? '') || h2Matches[0] || projectName;
  const subheadline = pMatches[0] || requirement.slice(0, 140);
  const ctaLabel =
    btnMatches.find((b) => /提交|创建|新建|预约|开始|探索|体验|保存|发布|立即/i.test(b)) ??
    btnMatches[0] ??
    '立即操作';
  const navItems = btnMatches.slice(0, 4);
  const extractedRecords =
    h2Matches.length >= 3
      ? h2Matches.slice(0, 3).map((title, idx) => ({
          title,
          tag: fallbackRecords[idx]?.tag ?? 'ACTIVE',
          meta: fallbackRecords[idx]?.meta ?? `#0${idx + 1}`,
        }))
      : fallbackRecords;

  return {
    headline,
    subheadline,
    ctaLabel,
    navItems: navItems.length >= 2 ? navItems : ['主工作台', '核心视图', '状态流转'],
    records: extractedRecords,
  };
}

/**
 * Generates a W3C Design Tokens Community Group (DTCG) JSON file compatible with
 * Figma native Variables import, Tokens Studio for Figma, and ForgeFlow token round-tripping.
 */
export function buildFigmaVariablesJson(spec: DesignSpec, projectName: string): string {
  const activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0];
  const tokens = spec.tokens;
  const motion = spec.motionProfile ?? MOTION_PRESETS['crisp-snappy'];
  const onPrimary =
    tokens.onPrimaryColor ??
    (hexToRgb(tokens.primaryColor) && computeContrastRatio('#ffffff', tokens.primaryColor) >= 4.5
      ? '#ffffff'
      : '#0f172a');
  const innerRadius = tokens.innerBorderRadius ?? computeConcentricInnerRadius(tokens.borderRadius);

  const payload = {
    $schema: 'https://tr.designtokens.org/format/',
    $metadata: {
      generator: 'ForgeFlow Design System',
      projectName,
      mode: spec.mode,
      directionId: spec.selectedDirectionId,
      directionName: activeDir?.name ?? 'Custom Bespoke Direction',
      topology: spec.topology,
      generatedAt: spec.generatedAt,
      figmaImportGuide:
        '可直接导入 Figma Variables / Tokens Studio for Figma；配合 design-figma.svg 拖入或复制粘贴到 Figma 画布即可获得完整分层矢量画板。',
    },
    color: {
      primary: {
        $type: 'color',
        $value: tokens.primaryColor,
        $description: 'Brand / Primary interactive action color (10% accent budget)',
        $extensions: { 'com.figma': { scopes: ['ALL_FILLS', 'STROKE_COLOR'] } },
      },
      onPrimary: {
        $type: 'color',
        $value: onPrimary,
        $description: 'Accessible foreground text/icon on primary fill (WCAG AA >= 4.5:1)',
        $extensions: { 'com.figma': { scopes: ['TEXT_FILL', 'SHAPE_FILL'] } },
      },
      accent: {
        $type: 'color',
        $value: tokens.accentColor,
        $description: 'Secondary semantic highlight / status beacon color',
        $extensions: { 'com.figma': { scopes: ['ALL_FILLS', 'STROKE_COLOR'] } },
      },
      background: {
        $type: 'color',
        $value: tokens.backgroundColor,
        $description: 'Primary page canvas background (60% neutral budget)',
        $extensions: { 'com.figma': { scopes: ['FRAME_FILL', 'SHAPE_FILL'] } },
      },
      surface: {
        $type: 'color',
        $value: tokens.surfaceColor,
        $description: 'Elevated card / panel / drawer surface (30% structural budget)',
        $extensions: { 'com.figma': { scopes: ['FRAME_FILL', 'SHAPE_FILL'] } },
      },
      border: {
        $type: 'color',
        $value: tokens.borderColor,
        $description: 'Hairline structural divider & container stroke',
        $extensions: { 'com.figma': { scopes: ['STROKE_COLOR'] } },
      },
      text: {
        $type: 'color',
        $value: tokens.textColor,
        $description: 'Primary reading & heading text color',
        $extensions: { 'com.figma': { scopes: ['TEXT_FILL'] } },
      },
      textMuted: {
        $type: 'color',
        $value: tokens.mutedTextColor,
        $description: 'Secondary metadata, caption & helper text color',
        $extensions: { 'com.figma': { scopes: ['TEXT_FILL'] } },
      },
    },
    radius: {
      outer: {
        $type: 'dimension',
        $value: tokens.borderRadius,
        $description: 'Outer card / modal / container corner radius (--ff-radius)',
        $extensions: { 'com.figma': { scopes: ['CORNER_RADIUS'] } },
      },
      inner: {
        $type: 'dimension',
        $value: innerRadius,
        $description: 'Concentric inner control / button / input corner radius (--ff-radius-inner)',
        $extensions: { 'com.figma': { scopes: ['CORNER_RADIUS'] } },
      },
    },
    typography: {
      heading: {
        $type: 'fontFamily',
        $value: tokens.headingFontFamily,
        $description: 'Display & section heading font stack (--ff-font-heading)',
      },
      body: {
        $type: 'fontFamily',
        $value: tokens.fontFamily,
        $description: 'Body UI & tabular data font stack (--ff-font-body)',
      },
    },
    motion: {
      durationFast: {
        $type: 'duration',
        $value: motion.durationFast,
        $description: 'Micro-interaction hover / press transition duration',
      },
      durationBase: {
        $type: 'duration',
        $value: motion.durationBase,
        $description: 'Standard surface / drawer / list item transition duration',
      },
      durationSlow: {
        $type: 'duration',
        $value: motion.durationSlow,
        $description: 'Focal stage / layout choreography transition duration',
      },
      easing: {
        $type: 'cubicBezier',
        $value: parseCubicBezierArray(motion.easing),
        $description: `${motion.name} (${motion.easing})`,
      },
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * Builds a pure vector, multi-artboard Figma-native SVG file (`.svg`) containing:
 *   1. `Artboard_1_Design_System_Tokens` (Color swatches, WCAG ratios, Concentric Radii, Typography, Page IA)
 *   2. `Artboard_2_Desktop_1440x900` (Topology-faithful Desktop wireframe/hi-fi artboard with editable text & groups)
 *   3. `Artboard_3_Mobile_390x844` (Responsive Mobile viewport artboard)
 *
 * Uses zero `<foreignObject>` so dragging/dropping or pasting (`Cmd/Ctrl+V`) into Figma converts every
 * `<g id="...">`, `<rect>`, `<text>`, `<circle>`, and `<line>` into native editable Figma Frames, Shapes, and Text layers.
 */
export function buildFigmaExportSvg(params: {
  projectName: string;
  requirement: string;
  spec: DesignSpec;
  prototypeHtml?: string | null;
  directionOverride?: DesignDirectionCandidate | null;
  topologyOverride?: InteractionTopologyId | null;
}): string {
  const { projectName, requirement, spec, prototypeHtml, directionOverride, topologyOverride } = params;
  const activeDir =
    directionOverride ??
    spec.candidates.find((c) => c.id === spec.selectedDirectionId) ??
    spec.candidates[0] ??
    null;
  const tokens = directionOverride?.tokens ?? spec.tokens ?? activeDir?.tokens;
  const topology: InteractionTopologyId =
    topologyOverride ?? spec.topology ?? detectInteractionTopology(requirement);
  const topoMeta = INTERACTION_TOPOLOGIES[topology];

  const safeHex = (val: string | undefined, fallback: string) =>
    val && /^#[0-9a-fA-F]{3,8}$/.test(val) ? val : fallback;

  const primary = safeHex(tokens.primaryColor, '#1e3a5f');
  const onPrimary = safeHex(
    tokens.onPrimaryColor,
    computeContrastRatio('#ffffff', primary) >= 4.5 ? '#ffffff' : '#0f172a'
  );
  const accent = safeHex(tokens.accentColor, '#0d9488');
  const bg = safeHex(tokens.backgroundColor, '#f6f6f4');
  const surface = safeHex(tokens.surfaceColor, '#ffffff');
  const border = safeHex(tokens.borderColor, '#e2e2dd');
  const text = safeHex(tokens.textColor, '#18181b');
  const muted = safeHex(tokens.mutedTextColor, '#52525b');
  const outerR = Math.min(28, Math.max(0, Number.parseInt(tokens.borderRadius, 10) || 10));
  const innerR = Math.min(
    22,
    Math.max(
      0,
      Number.parseInt(tokens.innerBorderRadius ?? computeConcentricInnerRadius(`${outerR}px`), 10) || 6
    )
  );
  const fontHeading = escapeXml(tokens.headingFontFamily.replace(/"/g, "'"));
  const fontBody = escapeXml(tokens.fontFamily.replace(/"/g, "'"));
  const fontMono = 'ui-monospace, SFMono-Regular, Menlo, monospace';
  const isNoir = (activeDir?.id ?? spec.selectedDirectionId) === 'technical-noir';

  const copy = extractPrototypeCopyForFigma(prototypeHtml, projectName, requirement);
  const safeProj = escapeXml(truncateSvgText(projectName, 26));
  const safeHeadline = escapeXml(truncateSvgText(copy.headline, 28));
  const safeSub = escapeXml(truncateSvgText(copy.subheadline, 58));
  const safeSubShort = escapeXml(truncateSvgText(copy.subheadline, 28));
  const safeCta = escapeXml(truncateSvgText(copy.ctaLabel, 12));
  const safeDir = escapeXml(
    truncateSvgText(
      spec.authoredBy === 'ai-art-director'
        ? 'AI Art Director Bespoke'
        : (activeDir?.name ?? 'Custom Direction'),
      26
    )
  );
  const safeTopo = escapeXml(truncateSvgText(topoMeta.name, 22));
  const primaryContrast = computeContrastRatio(onPrimary, primary).toFixed(1);
  const textContrast = computeContrastRatio(text, surface).toFixed(1);

  const swatches = [
    { id: 'Primary', label: '--ff-color-primary', hex: primary, note: `AA ${primaryContrast}:1` },
    { id: 'OnPrimary', label: '--ff-color-on-primary', hex: onPrimary, note: 'On Primary' },
    { id: 'Accent', label: '--ff-color-accent', hex: accent, note: '10% Accent' },
    { id: 'Background', label: '--ff-color-bg', hex: bg, note: '60% Canvas' },
    { id: 'Surface', label: '--ff-color-surface', hex: surface, note: '30% Surface' },
    { id: 'Border', label: '--ff-color-border', hex: border, note: '1px Hairline' },
    { id: 'Text', label: '--ff-color-text', hex: text, note: `AA ${textContrast}:1` },
    { id: 'TextMuted', label: '--ff-color-text-muted', hex: muted, note: 'Metadata' },
  ];

  const swatchesSvg = swatches
    .map((sw, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const sx = 68 + col * 228;
      const sy = 216 + row * 94;
      return `      <g id="Token_Color_${sw.id}">
        <rect x="${sx}" y="${sy}" width="212" height="80" rx="${innerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
        <rect x="${sx + 12}" y="${sy + 14}" width="52" height="52" rx="${Math.max(4, innerR - 2)}" fill="${sw.hex}" stroke="${border}" stroke-width="1" />
        <text x="${sx + 76}" y="${sy + 32}" fill="${text}" font-family="${fontMono}" font-size="11" font-weight="600">${escapeXml(sw.label)}</text>
        <text x="${sx + 76}" y="${sy + 50}" fill="${text}" font-family="${fontMono}" font-size="12" font-weight="700">${escapeXml(sw.hex.toUpperCase())}</text>
        <text x="${sx + 76}" y="${sy + 66}" fill="${muted}" font-family="${fontBody}" font-size="10">${escapeXml(sw.note)}</text>
      </g>`;
    })
    .join('\n');

  const pagesSvg = (spec.pages.length > 0 ? spec.pages : buildDefaultPages(projectName, spec.targetType))
    .slice(0, 3)
    .map((p, idx) => {
      const py = 782 + idx * 62;
      return `      <g id="IA_Page_${idx + 1}">
        <rect x="68" y="${py}" width="444" height="52" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
        <text x="84" y="${py + 22}" fill="${primary}" font-family="${fontMono}" font-size="11" font-weight="700">${escapeXml(truncateSvgText(p.route, 18))}</text>
        <text x="196" y="${py + 22}" fill="${text}" font-family="${fontHeading}" font-size="12" font-weight="700">${escapeXml(truncateSvgText(p.name, 20))}</text>
        <text x="84" y="${py + 40}" fill="${muted}" font-family="${fontBody}" font-size="11">${escapeXml(truncateSvgText(p.purpose, 36))}</text>
      </g>`;
    })
    .join('\n');

  // Desktop Artboard origin: x=580, y=72, width=1440, height=900
  const dx = 580;
  const dy = 72;
  const contentX = isNoir ? dx + 228 : dx + 48;
  const contentW = isNoir ? 1164 : 1344;

  const noirRailSvg = isNoir
    ? `      <g id="Desktop_Command_Rail">
        <rect x="${dx + 32}" y="${dy + 96}" width="176" height="768" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
        <circle cx="${dx + 54}" cy="${dy + 124}" r="5" fill="${primary}" />
        <text x="${dx + 68}" y="${dy + 128}" fill="${primary}" font-family="${fontMono}" font-size="11" font-weight="700">LIVE · ${escapeXml(topology.toUpperCase().slice(0, 12))}</text>
        <rect x="${dx + 46}" y="${dy + 150}" width="148" height="34" rx="${innerR}" fill="${primary}" fill-opacity="0.16" />
        <text x="${dx + 60}" y="${dy + 171}" fill="${text}" font-family="${fontBody}" font-size="12" font-weight="600">${escapeXml(truncateSvgText(copy.navItems[0] ?? '主工作台', 12))}</text>
        <text x="${dx + 60}" y="${dy + 212}" fill="${muted}" font-family="${fontBody}" font-size="12">${escapeXml(truncateSvgText(copy.navItems[1] ?? '实时流', 12))}</text>
        <text x="${dx + 60}" y="${dy + 248}" fill="${muted}" font-family="${fontBody}" font-size="12">${escapeXml(truncateSvgText(copy.navItems[2] ?? '审计规则', 12))}</text>
      </g>`
    : '';

  const kpiStripSvg = `      <g id="Desktop_KPI_Metrics">
        ${[
          { label: '核心业务条目', val: String(copy.records.length), sub: '实时同步' },
          { label: '主色 / 强调色', val: `${primary.toUpperCase()}`, sub: `Accent ${accent.toUpperCase()}` },
          { label: '交互拓扑契约', val: safeTopo, sub: `${outerR}px / ${innerR}px 同心圆角` },
        ]
          .map((m, idx) => {
            const cellW = Math.floor((contentW - 32) / 3);
            const mx = contentX + idx * (cellW + 16);
            return `<g id="KPI_Card_${idx + 1}">
          <rect x="${mx}" y="${dy + 96}" width="${cellW}" height="96" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <text x="${mx + 20}" y="${dy + 124}" fill="${muted}" font-family="${fontMono}" font-size="11" font-weight="600">${escapeXml(m.label)}</text>
          <text x="${mx + 20}" y="${dy + 156}" fill="${text}" font-family="${fontHeading}" font-size="22" font-weight="700">${m.val}</text>
          <text x="${mx + 20}" y="${dy + 178}" fill="${muted}" font-family="${fontBody}" font-size="11">${escapeXml(m.sub)}</text>
        </g>`;
          })
          .join('\n        ')}
      </g>`;

  let desktopStageSvg = '';
  if (topology === 'scrollytelling-showcase') {
    const colW = Math.floor((contentW - 32) / 3);
    desktopStageSvg = `      <g id="Desktop_Showcase_Hero">
        <text x="${dx + 720}" y="${dy + 138}" text-anchor="middle" fill="${primary}" font-family="${fontMono}" font-size="12" font-weight="700">${safeDir} · NARRATIVE STAGE</text>
        <text x="${dx + 720}" y="${dy + 190}" text-anchor="middle" fill="${text}" font-family="${fontHeading}" font-size="42" font-weight="700">${safeHeadline}</text>
        <text x="${dx + 720}" y="${dy + 226}" text-anchor="middle" fill="${muted}" font-family="${fontBody}" font-size="15">${safeSub}</text>
        <g id="Showcase_Focal_Stage">
          <rect x="${dx + 280}" y="${dy + 256}" width="880" height="296" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <line x1="${dx + 380}" y1="${dy + 404}" x2="${dx + 1060}" y2="${dy + 404}" stroke="${border}" stroke-width="1" stroke-dasharray="6 6" />
          <circle cx="${dx + 720}" cy="${dy + 404}" r="108" fill="none" stroke="${border}" stroke-width="1.5" />
          <circle cx="${dx + 720}" cy="${dy + 404}" r="68" fill="none" stroke="${primary}" stroke-width="2.5" stroke-dasharray="220 48" />
          <circle cx="${dx + 720}" cy="${dy + 404}" r="22" fill="${primary}" />
          <rect x="${dx + 644}" y="${dy + 498}" width="152" height="36" rx="18" fill="${primary}" />
          <text x="${dx + 720}" y="${dy + 521}" text-anchor="middle" fill="${onPrimary}" font-family="${fontBody}" font-size="13" font-weight="700">${safeCta}</text>
        </g>
        <g id="Showcase_Story_Chapters">
          ${copy.records
            .slice(0, 3)
            .map((rec, idx) => {
              const cx = contentX + idx * (colW + 16);
              return `<g id="Story_Chapter_${idx + 1}">
            <rect x="${cx}" y="${dy + 584}" width="${colW}" height="260" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
            <rect x="${cx + 22}" y="${dy + 608}" width="72" height="24" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
            <text x="${cx + 58}" y="${dy + 624}" text-anchor="middle" fill="${accent}" font-family="${fontMono}" font-size="11" font-weight="700">${escapeXml(truncateSvgText(rec.tag, 10))}</text>
            <text x="${cx + 22}" y="${dy + 668}" fill="${text}" font-family="${fontHeading}" font-size="17" font-weight="700">${escapeXml(truncateSvgText(rec.title, 22))}</text>
            <text x="${cx + 22}" y="${dy + 700}" fill="${muted}" font-family="${fontBody}" font-size="12">模块焦点叙事与渐进交互展示章节 0${idx + 1}</text>
            <line x1="${cx + 22}" y1="${dy + 796}" x2="${cx + colW - 22}" y2="${dy + 796}" stroke="${border}" stroke-width="1" />
            <text x="${cx + 22}" y="${dy + 822}" fill="${muted}" font-family="${fontMono}" font-size="12">${escapeXml(truncateSvgText(rec.meta, 16))}</text>
          </g>`;
            })
            .join('\n          ')}
        </g>
      </g>`;
  } else if (topology === 'kanban') {
    const laneW = Math.floor((contentW - 32) / 3);
    const lanes = [
      { id: 'Todo', title: 'TODO · 待处理', rec: copy.records[0] },
      { id: 'Doing', title: 'IN PROGRESS · 进行中', rec: copy.records[1] ?? copy.records[0] },
      { id: 'Done', title: 'DONE · 已完成', rec: copy.records[2] ?? copy.records[0] },
    ];
    desktopStageSvg = `${kpiStripSvg}
      <g id="Desktop_Kanban_Board">
        ${lanes
          .map((lane, idx) => {
            const lx = contentX + idx * (laneW + 16);
            const rec = lane.rec!;
            return `<g id="Kanban_Lane_${lane.id}">
          <rect x="${lx}" y="${dy + 216}" width="${laneW}" height="648" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <text x="${lx + 20}" y="${dy + 248}" fill="${muted}" font-family="${fontMono}" font-size="12" font-weight="700">${lane.title}</text>
          <g id="Kanban_Card_${idx + 1}">
            <rect x="${lx + 16}" y="${dy + 268}" width="${laneW - 32}" height="136" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
            <text x="${lx + 32}" y="${dy + 300}" fill="${text}" font-family="${fontHeading}" font-size="15" font-weight="700">${escapeXml(truncateSvgText(rec.title, 22))}</text>
            <text x="${lx + 32}" y="${dy + 328}" fill="${muted}" font-family="${fontBody}" font-size="12">${safeSubShort}</text>
            <rect x="${lx + 32}" y="${dy + 362}" width="84" height="24" rx="${Math.max(4, innerR - 2)}" fill="${surface}" stroke="${border}" stroke-width="1" />
            <text x="${lx + 74}" y="${dy + 378}" text-anchor="middle" fill="${accent}" font-family="${fontMono}" font-size="11" font-weight="600">${escapeXml(truncateSvgText(rec.tag, 10))}</text>
            <text x="${lx + laneW - 36}" y="${dy + 378}" text-anchor="end" fill="${muted}" font-family="${fontMono}" font-size="12">${escapeXml(truncateSvgText(rec.meta, 12))}</text>
          </g>
        </g>`;
          })
          .join('\n        ')}
      </g>`;
  } else if (topology === 'reader-split') {
    const listW = Math.floor(contentW * 0.38);
    const detailW = contentW - listW - 20;
    const detailX = contentX + listW + 20;
    desktopStageSvg = `${kpiStripSvg}
      <g id="Desktop_Reader_Split">
        <g id="Reader_Master_List">
          <rect x="${contentX}" y="${dy + 216}" width="${listW}" height="648" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <text x="${contentX + 20}" y="${dy + 250}" fill="${text}" font-family="${fontHeading}" font-size="16" font-weight="700">目录流 (${copy.records.length})</text>
          ${copy.records
            .slice(0, 3)
            .map((rec, idx) => {
              const iy = dy + 272 + idx * 106;
              const activeStroke = idx === 0 ? primary : border;
              return `<g id="Reader_List_Item_${idx + 1}">
            <rect x="${contentX + 16}" y="${iy}" width="${listW - 32}" height="92" rx="${innerR}" fill="${bg}" stroke="${activeStroke}" stroke-width="${idx === 0 ? '1.5' : '1'}" />
            <text x="${contentX + 30}" y="${iy + 34}" fill="${text}" font-family="${fontHeading}" font-size="14" font-weight="700">${escapeXml(truncateSvgText(rec.title, 22))}</text>
            <text x="${contentX + 30}" y="${iy + 64}" fill="${muted}" font-family="${fontMono}" font-size="11">${escapeXml(truncateSvgText(rec.tag, 10))} · ${escapeXml(truncateSvgText(rec.meta, 12))}</text>
          </g>`;
            })
            .join('\n          ')}
        </g>
        <g id="Reader_Detail_Pane">
          <rect x="${detailX}" y="${dy + 216}" width="${detailW}" height="648" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <text x="${detailX + 36}" y="${dy + 264}" fill="${primary}" font-family="${fontMono}" font-size="11" font-weight="700">EDITORIAL READING VIEW · 65CH</text>
          <text x="${detailX + 36}" y="${dy + 306}" fill="${text}" font-family="${fontHeading}" font-size="26" font-weight="700">${escapeXml(truncateSvgText(copy.records[0]?.title ?? copy.headline, 30))}</text>
          <text x="${detailX + 36}" y="${dy + 344}" fill="${muted}" font-family="${fontBody}" font-size="14">${safeSub}</text>
          <line x1="${detailX + 36}" y1="${dy + 372}" x2="${detailX + detailW - 36}" y2="${dy + 372}" stroke="${border}" stroke-width="1" />
          <rect x="${detailX + 36}" y="${dy + 402}" width="${detailW - 120}" height="12" rx="4" fill="${border}" />
          <rect x="${detailX + 36}" y="${dy + 430}" width="${detailW - 80}" height="12" rx="4" fill="${border}" />
          <rect x="${detailX + 36}" y="${dy + 458}" width="${detailW - 180}" height="12" rx="4" fill="${border}" />
        </g>
      </g>`;
  } else {
    const formW = Math.floor(contentW * 0.33);
    const listW = contentW - formW - 20;
    const listX = contentX + formW + 20;
    desktopStageSvg = `${kpiStripSvg}
      <g id="Desktop_Workspace_Split">
        <g id="Desktop_Quick_Form_Card">
          <rect x="${contentX}" y="${dy + 216}" width="${formW}" height="648" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <text x="${contentX + 24}" y="${dy + 254}" fill="${text}" font-family="${fontHeading}" font-size="17" font-weight="700">快速录入</text>
          <text x="${contentX + 24}" y="${dy + 280}" fill="${muted}" font-family="${fontBody}" font-size="12">${safeSubShort}</text>
          <text x="${contentX + 24}" y="${dy + 324}" fill="${muted}" font-family="${fontBody}" font-size="12" font-weight="600">业务标题</text>
          <rect x="${contentX + 24}" y="${dy + 336}" width="${formW - 48}" height="42" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
          <text x="${contentX + 38}" y="${dy + 362}" fill="${muted}" font-family="${fontBody}" font-size="12">输入真实业务条目名称…</text>
          <rect x="${contentX + 24}" y="${dy + 400}" width="${formW - 48}" height="44" rx="${innerR}" fill="${primary}" />
          <text x="${contentX + Math.floor(formW / 2)}" y="${dy + 427}" text-anchor="middle" fill="${onPrimary}" font-family="${fontBody}" font-size="14" font-weight="700">${safeCta}</text>
        </g>
        <g id="Desktop_Primary_Data_Stage">
          <rect x="${listX}" y="${dy + 216}" width="${listW}" height="648" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
          <text x="${listX + 24}" y="${dy + 254}" fill="${text}" font-family="${fontHeading}" font-size="17" font-weight="700">${safeTopo}</text>
          <rect x="${listX + listW - 224}" y="${dy + 232}" width="200" height="32" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
          <text x="${listX + listW - 210}" y="${dy + 252}" fill="${muted}" font-family="${fontBody}" font-size="11">按 / 检索条目…</text>
          ${copy.records
            .slice(0, 3)
            .map((rec, idx) => {
              const ry = dy + 288 + idx * 114;
              return `<g id="Stage_Record_Row_${idx + 1}">
            <rect x="${listX + 24}" y="${ry}" width="${listW - 48}" height="96" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
            ${
              topology === 'timeline'
                ? `<circle cx="${listX + 46}" cy="${ry + 48}" r="6" fill="${primary}" />`
                : ''
            }
            <text x="${listX + (topology === 'timeline' ? 64 : 44)}" y="${ry + 40}" fill="${text}" font-family="${fontHeading}" font-size="15" font-weight="700">${escapeXml(truncateSvgText(rec.title, 34))}</text>
            <text x="${listX + (topology === 'timeline' ? 64 : 44)}" y="${ry + 68}" fill="${muted}" font-family="${fontMono}" font-size="12">${escapeXml(truncateSvgText(rec.meta, 20))}</text>
            <rect x="${listX + listW - 140}" y="${ry + 34}" width="92" height="28" rx="${Math.max(4, innerR - 2)}" fill="${surface}" stroke="${border}" stroke-width="1" />
            <text x="${listX + listW - 94}" y="${ry + 52}" text-anchor="middle" fill="${accent}" font-family="${fontMono}" font-size="11" font-weight="700">${escapeXml(truncateSvgText(rec.tag, 10))}</text>
          </g>`;
            })
            .join('\n          ')}
        </g>
      </g>`;
  }

  // Mobile Artboard origin: x=2060, y=72, width=390, height=844
  const mx = 2060;
  const my = 72;
  const mobileCardsSvg = copy.records
    .slice(0, 3)
    .map((rec, idx) => {
      const cy = my + 282 + idx * 134;
      return `      <g id="Mobile_Card_${idx + 1}">
        <rect x="${mx + 20}" y="${cy}" width="350" height="118" rx="${innerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
        <text x="${mx + 36}" y="${cy + 36}" fill="${text}" font-family="${fontHeading}" font-size="14" font-weight="700">${escapeXml(truncateSvgText(rec.title, 21))}</text>
        <text x="${mx + 36}" y="${cy + 62}" fill="${muted}" font-family="${fontMono}" font-size="12">${escapeXml(truncateSvgText(rec.meta, 18))}</text>
        <rect x="${mx + 36}" y="${cy + 78}" width="84" height="24" rx="${Math.max(4, innerR - 2)}" fill="${bg}" stroke="${border}" stroke-width="1" />
        <text x="${mx + 78}" y="${cy + 94}" text-anchor="middle" fill="${accent}" font-family="${fontMono}" font-size="11" font-weight="700">${escapeXml(truncateSvgText(rec.tag, 10))}</text>
      </g>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="2500" height="1040" viewBox="0 0 2500 1040">
  <title>${safeProj} — ForgeFlow Figma Editable Artboards</title>
  <desc>Drag and drop or Cmd/Ctrl+V directly into Figma. Every group, shape, and text node is a native editable Figma layer.</desc>

  <!-- Figma Canvas Backdrop -->
  <rect id="Figma_Canvas_Backdrop" x="0" y="0" width="2500" height="1040" fill="#e5e7eb" />

  <!-- ===================================================================== -->
  <!-- ARTBOARD 1: DESIGN SYSTEM, COLOR TOKENS & INFORMATION ARCHITECTURE    -->
  <!-- ===================================================================== -->
  <g id="Artboard_1_Design_System_Tokens">
    <text x="40" y="52" fill="#374151" font-family="${fontMono}" font-size="13" font-weight="700">01 / DESIGN SYSTEM &amp; VARIABLES (500 × 900)</text>
    <rect id="Frame_Design_Tokens" x="40" y="72" width="500" height="900" rx="16" fill="${surface}" stroke="#cbd5e1" stroke-width="1" />

    <g id="Tokens_Header">
      <circle cx="76" cy="112" r="8" fill="${primary}" />
      <text x="94" y="118" fill="${text}" font-family="${fontHeading}" font-size="20" font-weight="700">${safeProj}</text>
      <text x="68" y="148" fill="${muted}" font-family="${fontBody}" font-size="12">方向：${safeDir} · 拓扑：${safeTopo}</text>
      <text x="68" y="170" fill="${muted}" font-family="${fontMono}" font-size="11">60-30-10 Color Budget · Concentric Radii ${outerR}px / ${innerR}px</text>
      <line x1="68" y1="192" x2="512" y2="192" stroke="${border}" stroke-width="1" />
    </g>

    <g id="Tokens_Color_Palette">
${swatchesSvg}
    </g>

    <g id="Tokens_Typography_And_Radius">
      <rect x="68" y="602" width="444" height="148" rx="${outerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
      <text x="86" y="630" fill="${muted}" font-family="${fontMono}" font-size="11" font-weight="700">TYPOGRAPHY &amp; CONCENTRIC RADIUS SPECIMEN</text>
      <text x="86" y="662" fill="${text}" font-family="${fontHeading}" font-size="20" font-weight="700">Aa 标题排版 ${safeProj}</text>
      <text x="86" y="688" fill="${muted}" font-family="${fontBody}" font-size="12">正文与等宽数值 0123456789 · ¥48,200.00 (tabular-nums)</text>
      <text x="86" y="716" fill="${muted}" font-family="${fontMono}" font-size="11">Motion: ${escapeXml(spec.motionProfile?.durationBase ?? '180ms')} · ${escapeXml(spec.motionProfile?.easing ?? 'cubic-bezier(0.2, 0, 0, 1)')}</text>
      <rect x="420" y="640" width="72" height="72" rx="${outerR}" fill="${surface}" stroke="${primary}" stroke-width="1.5" />
      <rect x="432" y="652" width="48" height="48" rx="${innerR}" fill="${primary}" fill-opacity="0.15" stroke="${primary}" stroke-width="1" />
    </g>

    <g id="Tokens_Page_Architecture">
      <text x="68" y="770" fill="${muted}" font-family="${fontMono}" font-size="11" font-weight="700">PAGE ARCHITECTURE &amp; 4-STATE COVERAGE</text>
${pagesSvg}
    </g>
  </g>

  <!-- ===================================================================== -->
  <!-- ARTBOARD 2: DESKTOP MAIN WORKSPACE (1440 × 900)                       -->
  <!-- ===================================================================== -->
  <g id="Artboard_2_Desktop_1440x900">
    <text x="${dx}" y="52" fill="#374151" font-family="${fontMono}" font-size="13" font-weight="700">02 / DESKTOP — 1440 × 900 (${safeTopo})</text>
    <rect id="Frame_Desktop_1440" x="${dx}" y="${dy}" width="1440" height="900" fill="${bg}" stroke="#cbd5e1" stroke-width="1" />

    <g id="Desktop_Topbar">
      <rect x="${dx + 32}" y="${dy + 20}" width="1376" height="56" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
      <circle cx="${dx + 58}" cy="${dy + 48}" r="7" fill="${primary}" />
      <text x="${dx + 76}" y="${dy + 54}" fill="${text}" font-family="${fontHeading}" font-size="16" font-weight="700">${safeHeadline}</text>
      <rect x="${dx + 360}" y="${dy + 35}" width="190" height="26" rx="${innerR}" fill="${bg}" stroke="${border}" stroke-width="1" />
      <text x="${dx + 455}" y="${dy + 52}" text-anchor="middle" fill="${muted}" font-family="${fontMono}" font-size="11">${safeTopo}</text>
      <g id="Desktop_State_Pills">
        <rect x="${dx + 1052}" y="${dy + 34}" width="68" height="28" rx="${innerR}" fill="${primary}" />
        <text x="${dx + 1086}" y="${dy + 52}" text-anchor="middle" fill="${onPrimary}" font-family="${fontBody}" font-size="11" font-weight="700">Ready</text>
        <rect x="${dx + 1128}" y="${dy + 34}" width="68" height="28" rx="${innerR}" fill="none" stroke="${border}" stroke-width="1" />
        <text x="${dx + 1162}" y="${dy + 52}" text-anchor="middle" fill="${muted}" font-family="${fontBody}" font-size="11">Empty</text>
        <rect x="${dx + 1204}" y="${dy + 34}" width="74" height="28" rx="${innerR}" fill="none" stroke="${border}" stroke-width="1" />
        <text x="${dx + 1241}" y="${dy + 52}" text-anchor="middle" fill="${muted}" font-family="${fontBody}" font-size="11">Loading</text>
        <rect x="${dx + 1286}" y="${dy + 34}" width="98" height="28" rx="${innerR}" fill="${primary}" fill-opacity="0.14" />
        <text x="${dx + 1335}" y="${dy + 52}" text-anchor="middle" fill="${primary}" font-family="${fontBody}" font-size="11" font-weight="700">${safeCta}</text>
      </g>
    </g>

${noirRailSvg}
${desktopStageSvg}
  </g>

  <!-- ===================================================================== -->
  <!-- ARTBOARD 3: MOBILE RESPONSIVE VIEWPORT (390 × 844)                    -->
  <!-- ===================================================================== -->
  <g id="Artboard_3_Mobile_390x844">
    <text x="${mx}" y="52" fill="#374151" font-family="${fontMono}" font-size="13" font-weight="700">03 / MOBILE — 390 × 844</text>
    <rect id="Frame_Mobile_390" x="${mx}" y="${my}" width="390" height="844" rx="32" fill="${bg}" stroke="#cbd5e1" stroke-width="1.5" />

    <g id="Mobile_Status_Bar">
      <text x="${mx + 30}" y="${my + 30}" fill="${text}" font-family="${fontMono}" font-size="12" font-weight="700">9:41</text>
      <rect x="${mx + 145}" y="${my + 14}" width="100" height="22" rx="11" fill="${text}" fill-opacity="0.12" />
      <rect x="${mx + 336}" y="${my + 19}" width="24" height="12" rx="3" fill="none" stroke="${text}" stroke-width="1.2" />
      <rect x="${mx + 339}" y="${my + 22}" width="16" height="6" rx="1.5" fill="${text}" />
    </g>

    <g id="Mobile_Header">
      <rect x="${mx + 20}" y="${my + 52}" width="350" height="54" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
      <circle cx="${mx + 42}" cy="${my + 79}" r="6" fill="${primary}" />
      <text x="${mx + 58}" y="${my + 84}" fill="${text}" font-family="${fontHeading}" font-size="15" font-weight="700">${escapeXml(truncateSvgText(copy.headline, 18))}</text>
    </g>

    <g id="Mobile_Summary_Card">
      <rect x="${mx + 20}" y="${my + 122}" width="350" height="104" rx="${outerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
      <text x="${mx + 38}" y="${my + 150}" fill="${primary}" font-family="${fontMono}" font-size="11" font-weight="700">${safeTopo}</text>
      <text x="${mx + 38}" y="${my + 178}" fill="${text}" font-family="${fontHeading}" font-size="20" font-weight="700">${copy.records.length} 条核心业务视图</text>
      <text x="${mx + 38}" y="${my + 204}" fill="${muted}" font-family="${fontBody}" font-size="12">${safeSubShort}</text>
    </g>

    <g id="Mobile_Filter_Bar">
      <rect x="${mx + 20}" y="${my + 240}" width="76" height="28" rx="${innerR}" fill="${primary}" />
      <text x="${mx + 58}" y="${my + 258}" text-anchor="middle" fill="${onPrimary}" font-family="${fontBody}" font-size="11" font-weight="700">全部</text>
      <rect x="${mx + 104}" y="${my + 240}" width="84" height="28" rx="${innerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
      <text x="${mx + 146}" y="${my + 258}" text-anchor="middle" fill="${muted}" font-family="${fontBody}" font-size="11">进行中</text>
      <rect x="${mx + 196}" y="${my + 240}" width="174" height="28" rx="${innerR}" fill="${surface}" stroke="${border}" stroke-width="1" />
      <text x="${mx + 210}" y="${my + 258}" fill="${muted}" font-family="${fontBody}" font-size="11">检索…</text>
    </g>

    <g id="Mobile_Record_List">
${mobileCardsSvg}
    </g>

    <g id="Mobile_Bottom_CTA">
      <rect x="${mx + 20}" y="${my + 772}" width="350" height="48" rx="${innerR}" fill="${primary}" />
      <text x="${mx + 195}" y="${my + 801}" text-anchor="middle" fill="${onPrimary}" font-family="${fontBody}" font-size="14" font-weight="700">${safeCta}</text>
    </g>
  </g>
</svg>
`;
}

function writeDesignContractFiles(
  workspacePath: string,
  spec: DesignSpec,
  projectName: string,
  options?: { preserveExistingFiles?: boolean; preserveCustomFigmaSvg?: boolean; requirement?: string }
): {
  tokensCssFile: string | null;
  designMdFile: string | null;
  figmaSvgFile: string | null;
  figmaTokensFile: string | null;
  filesWritten: string[];
} {
  const filesWritten: string[] = [];
  if (spec.mode === 'none') {
    return {
      tokensCssFile: null,
      designMdFile: null,
      figmaSvgFile: null,
      figmaTokensFile: null,
      filesWritten,
    };
  }

  const preserve = Boolean(options?.preserveExistingFiles);
  const preserveSvg = Boolean(options?.preserveCustomFigmaSvg ?? spec.customFigmaSvgImported);
  const activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0];
  let tokensCssFile: string | null = null;
  let designMdFile: string | null = null;
  let figmaSvgFile: string | null = null;
  let figmaTokensFile: string | null = null;

  const rootMdAbs = path.join(workspacePath, ROOT_DESIGN_MD_REL);
  const pipelineMdAbs = path.join(workspacePath, PIPELINE_DESIGN_MD_REL);
  const hasAgentRootMd = preserve && !spec.isBrownfield && fs.existsSync(rootMdAbs) && fs.statSync(rootMdAbs).size > 40;

  const designMd = hasAgentRootMd
    ? fs.readFileSync(rootMdAbs, 'utf8')
    : buildDesignMarkdown(spec, projectName);

  fs.mkdirSync(path.dirname(pipelineMdAbs), { recursive: true });
  fs.writeFileSync(pipelineMdAbs, designMd, 'utf8');
  designMdFile = PIPELINE_DESIGN_MD_REL;
  filesWritten.push(PIPELINE_DESIGN_MD_REL);

  if (!spec.isBrownfield) {
    if (!hasAgentRootMd) {
      fs.writeFileSync(rootMdAbs, designMd, 'utf8');
      filesWritten.push(ROOT_DESIGN_MD_REL);
    }

    const cssAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
    const hasAgentTokensCss = preserve && fs.existsSync(cssAbs) && fs.statSync(cssAbs).size > 20;
    if (!hasAgentTokensCss) {
      fs.writeFileSync(
        cssAbs,
        buildDesignTokensCss(spec.tokens, activeDir?.name ?? 'Custom', spec.motionProfile),
        'utf8'
      );
      filesWritten.push(DESIGN_TOKENS_CSS_REL);
    }
    tokensCssFile = DESIGN_TOKENS_CSS_REL;
  }

  // Always emit W3C DTCG Figma Variables JSON & editable multi-artboard Figma SVG for generate / imported UI specs
  if (spec.mode === 'generate' || spec.mode === 'imported') {
    const figmaTokensAbs = path.join(workspacePath, DESIGN_FIGMA_TOKENS_REL);
    fs.writeFileSync(figmaTokensAbs, buildFigmaVariablesJson(spec, projectName), 'utf8');
    figmaTokensFile = DESIGN_FIGMA_TOKENS_REL;
    filesWritten.push(DESIGN_FIGMA_TOKENS_REL);

    const figmaSvgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
    const hasCustomSvg = preserveSvg && fs.existsSync(figmaSvgAbs) && fs.statSync(figmaSvgAbs).size > 20;
    if (!hasCustomSvg) {
      const protoHtml = readDesignPrototypeHtml(workspacePath);
      fs.writeFileSync(
        figmaSvgAbs,
        buildFigmaExportSvg({
          projectName,
          requirement: options?.requirement ?? spec.designNotes ?? spec.summary,
          spec,
          prototypeHtml: protoHtml,
        }),
        'utf8'
      );
      filesWritten.push(DESIGN_FIGMA_SVG_REL);
    }
    figmaSvgFile = DESIGN_FIGMA_SVG_REL;
  }

  return { tokensCssFile, designMdFile, figmaSvgFile, figmaTokensFile, filesWritten };
}

/**
 * Validates and persists user-imported / re-imported design assets:
 *  - Reference images (PNG/JPEG/WebP, with optional individual removal or clear-all)
 *  - Edited interactive HTML prototype (`.pipeline/design-prototype.html`)
 *  - Edited Figma layered vector SVG (`.pipeline/design-figma.svg`)
 *  - Design Tokens / Figma Variables JSON or `:root` CSS
 *  - Design notes & mode
 */
export function saveImportedDesignAssets(
  workspacePath: string,
  input: DesignUploadInput,
  context: {
    projectName: string;
    requirement: string;
    isBrownfield: boolean;
    targetType: TargetType;
    requestedMode: DesignMode;
  }
): DesignSpec {
  const refsDir = path.join(workspacePath, DESIGN_REFS_DIR_REL);
  fs.mkdirSync(refsDir, { recursive: true });

  if (input.clearExistingImages) {
    for (const f of fs.readdirSync(refsDir)) {
      if (isAllowedDesignRefFilename(f)) {
        fs.rmSync(path.join(refsDir, f), { force: true });
      }
    }
  } else if (Array.isArray(input.removeImageFilenames) && input.removeImageFilenames.length > 0) {
    for (const rawName of input.removeImageFilenames) {
      const safeName = path.basename(String(rawName ?? '').trim());
      if (isAllowedDesignRefFilename(safeName)) {
        fs.rmSync(path.join(refsDir, safeName), { force: true });
      }
    }
  }

  const existingRefs = listDesignReferences(workspacePath);
  const newImages = input.images ?? [];
  if (newImages.length > 0 && existingRefs.length + newImages.length > MAX_DESIGN_IMAGES) {
    throw new Error(`最多支持导入 ${MAX_DESIGN_IMAGES} 张设计稿参考图（当前已有 ${existingRefs.length} 张）`);
  }

  const savedRefs: DesignReferenceAsset[] = [...existingRefs];
  const now = new Date().toISOString();

  for (let i = 0; i < newImages.length; i += 1) {
    const img = newImages[i]!;
    const rawDataUrl = String(img.dataUrl ?? '').trim();
    const b64Match = rawDataUrl.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
    const b64Payload = b64Match ? b64Match[1]!.replace(/\s+/g, '') : rawDataUrl.replace(/\s+/g, '');
    if (!b64Payload || b64Payload.length > MAX_DESIGN_IMAGE_BYTES * 1.4) {
      throw new Error('设计稿图片体积超过单张 4MB 上限或编码格式非法');
    }
    const buf = Buffer.from(b64Payload, 'base64');
    if (buf.length === 0 || buf.length > MAX_DESIGN_IMAGE_BYTES) {
      throw new Error('设计稿图片大小须在 1B ~ 4MB 之间');
    }
    const detected = detectImageMimeFromBuffer(buf);
    if (!detected) {
      throw new Error('仅支持有效的 PNG / JPEG / WebP 设计稿图片（文件头校验未通过）');
    }

    const baseSlug =
      (img.name || img.label || `screen-${savedRefs.length + 1}`)
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || `screen-${savedRefs.length + 1}`;
    const usedNames = new Set(savedRefs.map((r) => r.filename));
    let seq = savedRefs.length + 1;
    let filename = `ref-${seq}-${baseSlug}.${detected.ext}`;
    while (usedNames.has(filename)) {
      seq += 1;
      filename = `ref-${seq}-${baseSlug}.${detected.ext}`;
    }
    if (!isAllowedDesignRefFilename(filename)) {
      throw new Error('生成的设计稿文件名不合法');
    }

    fs.writeFileSync(path.join(refsDir, filename), buf);
    savedRefs.push({
      filename,
      label: (img.label || img.name || `设计稿 ${savedRefs.length + 1}`).trim().slice(0, 60),
      mimeType: detected.mimeType,
      bytes: buf.length,
      uploadedAt: now,
    });
  }

  const existingSpec = loadDesignSpec(workspacePath);
  const existingTokensCss = readDesignTokensCss(workspacePath);

  // Optional user-edited interactive HTML prototype re-import
  let importedPrototypeHtml = false;
  let extractedProtoTokensCss: string | null = null;
  if (typeof input.prototypeHtml === 'string' && input.prototypeHtml.trim().length > 0) {
    const rawProto = input.prototypeHtml.trim();
    if (Buffer.byteLength(rawProto, 'utf8') > MAX_DESIGN_TEXT_BYTES) {
      throw new Error('导入的 HTML 交互原型体积超过 4MB 上限');
    }
    if (!/<[a-z][\s\S]*>/i.test(rawProto)) {
      throw new Error('导入的交互原型不是有效的 HTML 文档');
    }
    extractedProtoTokensCss = extractEditedCssVarsFromPrototypeHtml(rawProto, existingTokensCss);
    const cleanedProto = `${stripSandboxedPrototypeInjections(rawProto).trim()}\n`;
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, cleanedProto, 'utf8');
    importedPrototypeHtml = true;
  }

  // Optional user-edited Figma layered vector SVG re-import
  let importedFigmaSvg = false;
  if (typeof input.figmaSvg === 'string' && input.figmaSvg.trim().length > 0) {
    const cleanSvg = sanitizeImportedFigmaSvg(input.figmaSvg);
    const svgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
    fs.mkdirSync(path.dirname(svgAbs), { recursive: true });
    fs.writeFileSync(svgAbs, cleanSvg, 'utf8');
    importedFigmaSvg = true;
  }

  const designNotes =
    input.designNotes !== undefined
      ? input.designNotes?.trim().slice(0, 8000) || null
      : existingSpec?.designNotes ?? null;
  const referenceKind =
    input.referenceKind !== undefined
      ? normalizeDesignReferenceKind(input.referenceKind)
      : existingSpec?.referenceKind ?? 'exact-mockup';

  const hasCustomTokensInput = Boolean(input.designTokensJson && input.designTokensJson.trim().length > 0);
  const requestedMode = input.designMode ?? context.requestedMode;
  const effectiveMode = resolveEffectiveDesignMode({
    requestedMode,
    isBrownfield: context.isBrownfield,
    targetType: context.targetType,
    hasImportedRefs: savedRefs.length > 0,
    hasImportedNotes: Boolean(
      designNotes || importedPrototypeHtml || importedFigmaSvg || hasCustomTokensInput
    ),
  });

  const candidates =
    existingSpec?.candidates?.length
      ? existingSpec.candidates
      : selectDesignCandidates(context.requirement, context.projectName);
  const selectedDirectionId = existingSpec?.selectedDirectionId ?? candidates[0]!.id;
  const topology = existingSpec?.topology ?? detectInteractionTopology(context.requirement);
  const baseTokens = existingSpec?.tokens ?? candidates[0]!.tokens;
  let tokens = extractedProtoTokensCss ? mergeCustomTokens(baseTokens, extractedProtoTokensCss) : baseTokens;
  if (hasCustomTokensInput) {
    tokens = mergeCustomTokens(tokens, input.designTokensJson);
  }
  const existingStyle = context.isBrownfield ? scanExistingProjectStyle(workspacePath) : null;

  const customPrototypeImported = importedPrototypeHtml || Boolean(existingSpec?.customPrototypeImported);
  const customFigmaSvgImported = importedFigmaSvg || Boolean(existingSpec?.customFigmaSvgImported);
  const hasUserEdit = importedPrototypeHtml || importedFigmaSvg || hasCustomTokensInput;

  const importedParts: string[] = [];
  if (importedPrototypeHtml || (customPrototypeImported && hasDesignPrototype(workspacePath))) {
    importedParts.push('自定义 HTML 原型');
  }
  if (importedFigmaSvg || customFigmaSvgImported) {
    importedParts.push('Figma 矢量稿 (.svg)');
  }
  if (hasCustomTokensInput) {
    importedParts.push(`Design Tokens (${tokens.primaryColor})`);
  }
  if (savedRefs.length > 0) {
    importedParts.push(`${savedRefs.length} 张参考图`);
  }
  if (designNotes) {
    importedParts.push('设计规范说明');
  }

  const refKindLabel = referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  const summary =
    hasUserEdit
      ? `已重新导入并同步最新设计稿（${importedParts.join(' + ')}），预览、导出与后续编码/视觉 QA 已即时对齐。`
      : effectiveMode === 'imported'
        ? `已导入${refKindLabel}基线（${importedParts.join(' + ') || '自定义规范'}），S4 编码与 S5 视觉 QA 将按此基线对齐。`
        : effectiveMode === 'preserve-existing'
          ? existingStyle?.summary || '存量项目保持现有风格，不生成新设计稿。'
          : effectiveMode === 'none'
            ? '纯后端 API 项目，无需前端视觉设计稿。'
            : '新项目将在 S2 自动生成 3 套差异化美学方向与可交互 HTML 设计原型。';

  const spec: DesignSpec = {
    version: 2,
    mode: effectiveMode,
    requestedMode,
    referenceKind,
    isBrownfield: context.isBrownfield,
    targetType: context.targetType,
    generatedAt: now,
    summary,
    authoredBy: hasUserEdit ? 'user-edited' : existingSpec?.authoredBy,
    customPrototypeImported,
    customFigmaSvgImported,
    designNotes,
    visualDna: existingSpec?.visualDna ?? null,
    selectedDirectionId: effectiveMode === 'none' ? null : selectedDirectionId,
    topology,
    candidates: effectiveMode === 'generate' ? candidates : [],
    tokens,
    aestheticElements:
      effectiveMode === 'none'
        ? []
        : existingSpec?.aestheticElements?.length
          ? existingSpec.aestheticElements
          : selectAestheticElements(context.requirement, selectedDirectionId),
    motionProfile:
      existingSpec?.motionProfile ?? selectMotionProfile(context.requirement, selectedDirectionId),
    antiSlopRules: [...CORE_ANTI_SLOP_RULES],
    pages: existingSpec?.pages ?? buildDefaultPages(context.projectName, context.targetType),
    existingStyle,
    references: savedRefs,
    prototypeFile: hasDesignPrototype(workspacePath) ? DESIGN_PROTOTYPE_REL : null,
    tokensCssFile: null,
    designMdFile: null,
  };

  const contract = writeDesignContractFiles(workspacePath, spec, context.projectName, {
    requirement: context.requirement,
    preserveCustomFigmaSvg: customFigmaSvgImported,
  });
  spec.tokensCssFile = contract.tokensCssFile;
  spec.designMdFile = contract.designMdFile;
  spec.figmaSvgFile = contract.figmaSvgFile;
  spec.figmaTokensFile = contract.figmaTokensFile;

  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

/**
 * Ensures `.pipeline/design-spec.json`, `.pipeline/DESIGN.md`, `.pipeline/design-tokens.css`,
 * and (for greenfield UI projects without imported mockups) `.pipeline/design-prototype.html`
 * exist after S2.
 */
export function ensureDesignArtifactsForS2(params: {
  workspacePath: string;
  projectName: string;
  requirement: string;
  requestedMode: DesignMode;
  isBrownfield: boolean;
  targetType: TargetType;
  humanFeedback?: string | null;
  forceRefreshPrototype?: boolean;
  preserveAgentAuthored?: boolean;
}): { spec: DesignSpec; filesWritten: string[]; healedSlopPrototype?: boolean } {
  const {
    workspacePath,
    projectName,
    requirement,
    requestedMode,
    isBrownfield,
    targetType,
    humanFeedback,
    forceRefreshPrototype,
    preserveAgentAuthored,
  } = params;
  const existingSpec = loadDesignSpec(workspacePath);
  const refs = listDesignReferences(workspacePath);
  const designNotes = existingSpec?.designNotes ?? null;
  const referenceKind = existingSpec?.referenceKind ?? 'exact-mockup';
  const combinedContext = [requirement, designNotes ?? '', humanFeedback ?? '']
    .filter(Boolean)
    .join('\n');

  const effectiveMode = resolveEffectiveDesignMode({
    requestedMode,
    isBrownfield,
    targetType,
    hasImportedRefs: refs.length > 0,
    hasImportedNotes: Boolean(designNotes),
  });

  const existingStyle =
    effectiveMode === 'preserve-existing' || isBrownfield
      ? scanExistingProjectStyle(workspacePath)
      : null;

  const candidates =
    effectiveMode === 'generate'
      ? existingSpec?.candidates?.length && !humanFeedback
        ? existingSpec.candidates
        : selectDesignCandidates(combinedContext, projectName)
      : [];

  const selectedDirectionId: DesignArchetypeId | null =
    effectiveMode === 'generate'
      ? existingSpec?.selectedDirectionId &&
        candidates.some((c) => c.id === existingSpec.selectedDirectionId)
        ? existingSpec.selectedDirectionId
        : candidates[0]!.id
      : null;

  const topology: InteractionTopologyId =
    humanFeedback && INTERACTION_TOPOLOGIES[detectInteractionTopology(humanFeedback)].keywords.test(humanFeedback.toLowerCase())
      ? detectInteractionTopology(humanFeedback)
      : (existingSpec?.topology ?? detectInteractionTopology(combinedContext));

  const activeCandidate = candidates.find((c) => c.id === selectedDirectionId) ?? candidates[0] ?? null;
  let tokens =
    activeCandidate?.tokens ??
    existingSpec?.tokens ??
    selectDesignCandidates(combinedContext, projectName)[0]!.tokens;

  if (humanFeedback?.trim()) {
    tokens = synthesizeBespokeTokens(
      tokens,
      `${projectName}:${combinedContext}`,
      humanFeedback,
      selectedDirectionId === 'technical-noir'
    );
  }

  // If a real AI Art Director authored .pipeline/design-tokens.css, sync its bespoke CSS variables into spec.tokens!
  const agentCssAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const hasAgentAuthoredCss =
    Boolean(preserveAgentAuthored) && fs.existsSync(agentCssAbs) && fs.statSync(agentCssAbs).size > 20;
  if (hasAgentAuthoredCss) {
    tokens = mergeCustomTokens(tokens, fs.readFileSync(agentCssAbs, 'utf8'));
  }

  const pages = existingSpec?.pages ?? buildDefaultPages(projectName, targetType);
  const filesWritten: string[] = [];

  let prototypeFile: string | null = hasDesignPrototype(workspacePath) ? DESIGN_PROTOTYPE_REL : null;
  let healedSlopPrototype = false;

  const refKindLabel = referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  const topoName = INTERACTION_TOPOLOGIES[topology].name;
  const summary =
    effectiveMode === 'imported'
      ? `采用已导入${refKindLabel}（${refs.length} 张参考图${designNotes ? ' + 设计说明' : ''}），S4 与 S5 视觉 QA 将按此对齐`
      : effectiveMode === 'preserve-existing'
        ? existingStyle?.summary || '存量旧项目保持现有风格，不生成新设计稿'
        : effectiveMode === 'generate'
          ? `已生成专属反 AI 味视觉方案（方向：${activeCandidate?.name ?? '定制方向'} · 拓扑：${topoName} · 专属主色 ${tokens.primaryColor}）`
          : '纯后端 API 服务，跳过前端设计稿生成';

  const spec: DesignSpec = {
    version: 2,
    mode: effectiveMode,
    requestedMode,
    referenceKind,
    isBrownfield,
    targetType,
    generatedAt: new Date().toISOString(),
    summary,
    designNotes,
    visualDna: existingSpec?.visualDna ?? null,
    selectedDirectionId,
    topology,
    candidates,
    tokens,
    aestheticElements:
      effectiveMode === 'none'
        ? []
        : existingSpec?.aestheticElements?.length
          ? existingSpec.aestheticElements
          : selectAestheticElements(combinedContext, selectedDirectionId ?? 'calm-utility'),
    motionProfile:
      existingSpec?.motionProfile ??
      selectMotionProfile(combinedContext, selectedDirectionId ?? 'calm-utility'),
    antiSlopRules: [...CORE_ANTI_SLOP_RULES],
    pages: effectiveMode === 'none' ? [] : pages,
    existingStyle,
    references: refs,
    prototypeFile: null,
    tokensCssFile: null,
    designMdFile: null,
  };

  const preserveUserPrototype =
    Boolean(existingSpec?.customPrototypeImported) &&
    Boolean(prototypeFile) &&
    !forceRefreshPrototype &&
    !humanFeedback?.trim();
  const preserveUserFigmaSvg =
    Boolean(existingSpec?.customFigmaSvgImported) &&
    !forceRefreshPrototype &&
    !humanFeedback?.trim();

  if (preserveUserPrototype && existingSpec?.tokens) {
    tokens = existingSpec.tokens;
  }

  let agentAuthoredCleanProto = false;
  if (effectiveMode === 'generate') {
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    let existingProtoHasSlop = false;
    if (!preserveUserPrototype && prototypeFile && fs.existsSync(protoAbs)) {
      let existingHtml = fs.readFileSync(protoAbs, 'utf8');
      const existingTokensCss = fs.existsSync(agentCssAbs)
        ? fs.readFileSync(agentCssAbs, 'utf8')
        : BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS;
      const staticCheck = inspectPrototypeStaticIntegrity(existingHtml, existingTokensCss);
      const isSubstantialAiDraft =
        Boolean(preserveAgentAuthored) &&
        !staticCheck.hasFatalSyntaxOrTagError &&
        existingHtml.trim().length >= 900;

      if (isSubstantialAiDraft) {
        // Surgically heal minor CSS/copy slips IN PLACE — NEVER wipe out the AI Art Director's bespoke design!
        const surgical = surgicallyHealAgentPrototype(existingHtml);
        if (surgical.healedRules.length > 0) {
          existingHtml = surgical.html;
          fs.writeFileSync(protoAbs, existingHtml, 'utf8');
          healedSlopPrototype = true;
          filesWritten.push(DESIGN_PROTOTYPE_REL);
        }
        agentAuthoredCleanProto = true;
      } else {
        existingProtoHasSlop =
          staticCheck.hasFatalSyntaxOrTagError ||
          ANTI_SLOP_RULES.some((r) => r.regex.test(existingHtml));
        if (existingProtoHasSlop) {
          healedSlopPrototype = true;
        } else if (preserveAgentAuthored) {
          agentAuthoredCleanProto = true;
        }
      }
    }

    if (
      !preserveUserPrototype &&
      !agentAuthoredCleanProto &&
      (!prototypeFile || Boolean(forceRefreshPrototype) || Boolean(humanFeedback?.trim()) || existingProtoHasSlop)
    ) {
      const html = buildInteractivePrototypeHtml({ projectName, requirement, spec });
      fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
      fs.writeFileSync(protoAbs, html, 'utf8');
      prototypeFile = DESIGN_PROTOTYPE_REL;
      filesWritten.push(DESIGN_PROTOTYPE_REL);
    }
  } else if (effectiveMode === 'preserve-existing' || effectiveMode === 'none') {
    prototypeFile = null;
  }

  spec.authoredBy = preserveUserPrototype || preserveUserFigmaSvg
    ? 'user-edited'
    : agentAuthoredCleanProto
      ? 'ai-art-director'
      : 'deterministic-engine';
  spec.customPrototypeImported = preserveUserPrototype;
  spec.customFigmaSvgImported = preserveUserFigmaSvg;
  if (preserveUserPrototype || preserveUserFigmaSvg) {
    spec.summary = `采用用户编辑并重新导入的设计稿（主色 ${spec.tokens.primaryColor} · S4 编码与 S5 视觉 QA 将严格对齐）`;
  } else if (agentAuthoredCleanProto) {
    spec.summary = `已由 AI 创意主创从零构思专属视觉隐喻与交互原型（主色 ${spec.tokens.primaryColor} · 已通过 Anti-Slop 审美校验）`;
  }
  spec.prototypeFile = prototypeFile;
  const contract = writeDesignContractFiles(workspacePath, spec, projectName, {
    preserveExistingFiles: agentAuthoredCleanProto || hasAgentAuthoredCss,
    preserveCustomFigmaSvg: preserveUserFigmaSvg,
    requirement,
  });
  spec.tokensCssFile = contract.tokensCssFile;
  spec.designMdFile = contract.designMdFile;
  spec.figmaSvgFile = contract.figmaSvgFile;
  spec.figmaTokensFile = contract.figmaTokensFile;
  filesWritten.push(...contract.filesWritten);

  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  filesWritten.push(DESIGN_SPEC_REL);

  return { spec, filesWritten: [...new Set(filesWritten)], healedSlopPrototype };
}

/**
 * Surgically heals non-fatal CSS/copy Anti-Slop violations IN PLACE inside an AI Art Director's
 * bespoke HTML prototype (e.g. rewriting `transition: all` to GPU `transform, opacity`, stripping
 * leaked meta-prompt phrases, fixing trailing font commas) so a rich 30KB bespoke design is NEVER
 * wiped out and replaced by a generic fallback wireframe over a minor CSS slip.
 */
export function surgicallyHealAgentPrototype(rawHtml: string): {
  html: string;
  healedRules: string[];
} {
  let html = rawHtml;
  const healedRules: string[] = [];

  const applyHeal = (rule: string, next: string) => {
    if (next !== html) {
      html = next;
      if (!healedRules.includes(rule)) healedRules.push(rule);
    }
  };

  // 1. Fix trailing font-family / CSS value comma before semicolon (`,;` -> `;`)
  applyHeal('CSS_TRAILING_COMMA', html.replace(/,\s*;/g, ';'));

  // 2. Rewrite `transition: all` / `transition-all` to 120fps GPU compositor properties
  applyHeal(
    'SLOP_TRANSITION_ALL',
    html
      .replace(
        /\btransition\s*:\s*all\b[^;}\n]*/gi,
        'transition: transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1))'
      )
      .replace(/\btransition-all\b/g, 'transition-transform')
  );

  // 3. Rewrite `will-change: all` to `will-change: transform, opacity`
  applyHeal(
    'PERF_WILL_CHANGE_ABUSE',
    html
      .replace(/\bwill-change\s*:\s*all\b/gi, 'will-change: transform, opacity')
      .replace(/(\*\s*\{[^}]*?)\bwill-change\s*:[^;}\n]+;?/gi, '$1')
  );

  // 4. Rewrite non-composited CSS `transition:` properties (width/height/top/left/margin/padding/filter) to GPU transform/opacity
  applyHeal(
    'PERF_NON_COMPOSITED_ANIMATION',
    html.replace(/\btransition\s*:\s*([^;}\n]+)/gi, (full, list: string) => {
      if (!/\b(?:width|height|top|left|right|bottom|margin|padding|filter)\s+\d/i.test(list)) {
        return full;
      }
      const cleanedParts = list
        .split(',')
        .map((part) =>
          part.replace(
            /\b(?:width|height|top|left|right|bottom|margin|padding|filter)(?=\s+\d)/gi,
            'transform'
          )
        );
      return `transition: ${cleanedParts.join(',')}`;
    })
  );

  // 5. Clamp oversized >=70px / >=5rem / >=7vw billboard font-size declarations
  applyHeal(
    'SLOP_OVERSIZED_BILLBOARD_FONT',
    html.replace(
      /font-size\s*:\s*([^;}\n]*(?<![.\d])(?:(?:[5-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:[7-9]\d|\d{3,})(?:\.\d+)?\s*px\b|(?:[7-9]|\d{2,})(?:\.\d+)?\s*vw\b)[^;}\n]*)/gi,
      'font-size: clamp(2rem, 3.6vw, 3.25rem)'
    )
  );

  // 6. Strip leaked internal PRD / prompt-engineering meta-phrases from user-facing copy
  applyHeal(
    'SLOP_PROMPT_META_LEAKAGE',
    html
      .replace(/不是三张空泛概念卡[，,。；;\s]*/g, '')
      .replace(/骨架屏、异常重试和空态(?:全部可直接体验)?/g, '全状态实时反馈')
      .replace(/异常重试和空态全部可直接体验/g, '全状态实时交互')
      .replace(/领域真实币种/g, '主流核心资产')
      .replace(/支持\s*Tab\s*聚焦、?\s*Enter\s*展开/g, '支持快捷键盘交互')
  );

  // 7. Replace generic AI placeholder phrases if slipped in
  applyHeal(
    'SLOP_GENERIC_AI_COPY',
    html
      .replace(/\bLorem ipsum(?:\s+dolor\s+sit\s+amet[^<"]*)?/gi, '高并发低延迟架构与全链路可验证数据闭环')
      .replace(/一站式智能赋能|颠覆传统工作流/g, '毫秒级响应与可验证安全底座')
  );

  // 8. Prevent container-level mask-image blackout & ungated i[data-ff-icon]::after hollow boxes
  applyHeal(
    'LAYOUT_CONTAINER_MASK_BLACKOUT',
    html.replace(/([^{}]+)\{([^{}]*?(?:-webkit-)?mask-image\s*:[^;{}]+;[^{}]*)\}/gi, (full, rawSel: string, body: string) => {
      const sel = rawSel.trim();
      // Keep mask-image ONLY on ::before / ::after pseudo-elements, shimmer/icon/glow utility rules
      if (/::(?:before|after)|shimmer|glow-border|beam/i.test(sel)) {
        return full;
      }
      return `${rawSel}{${body.replace(/(?:-webkit-)?mask-image\s*:[^;{}]+;?/gi, '')}}`;
    })
  );
  applyHeal(
    'ICON_PSEUDO_FALLBACK_BOX',
    html.replace(
      /([^{}]*data-(?:ff-)?icon[^{}]*?)::(before|after)\s*\{([^{}]*)\}/gi,
      (_full, selPrefix: string, pseudo: string, body: string) => {
        if (/:empty/i.test(selPrefix)) return _full;
        return `${selPrefix.trim()}:empty::${pseudo} {${body}}`;
      }
    )
  );

  // 9. Fix destructive IntersectionObserver `classList.toggle('in', e.isIntersecting)` that re-hides scrolled sections
  //    back to opacity:0 when tall Bento grids leave the threshold (expression-safe for arrow functions `e => ...`),
  //    and auto-bind orphan `.stagger` containers.
  applyHeal(
    'REVEAL_TOGGLE_REHIDE_BUG',
    html.replace(
      /([A-Za-z_$][\w$.]*)\.classList\.toggle\(\s*(['"])(in|is-revealed|is-visible|visible|revealed)\2\s*,\s*([A-Za-z_$][\w$.]*\.isIntersecting)\s*\)/g,
      '($4 && $1.classList.add($2$3$2))'
    )
  );
  applyHeal(
    'ORPHAN_STAGGER_CONTAINER',
    html.replace(
      /<([a-z][a-z0-9-]*)(\b[^>]*\bclass\s*=\s*["'][^"']*\bstagger\b[^"']*["'][^>]*)>/gi,
      (full, tag: string, attrs: string) => {
        if (/\bdata-ff-stagger-group\b/i.test(attrs)) return full;
        return `<${tag}${attrs} data-ff-stagger-group>`;
      }
    )
  );

  return { html, healedRules };
}
/**
 * Renders the interactive HTML prototype for a specific candidate direction (live preview in Gate 1)
 * without mutating workspace files, or falls back to the saved `.pipeline/design-prototype.html`.
 */
export function renderPrototypeHtmlForDirection(params: {
  workspacePath: string;
  projectName: string;
  requirement: string;
  directionId?: string | null;
  topology?: string | null;
}): string | null {
  const { workspacePath, projectName, requirement, directionId, topology } = params;
  const spec = loadDesignSpec(workspacePath);
  const validTopo =
    topology && topology in INTERACTION_TOPOLOGIES ? (topology as InteractionTopologyId) : null;
  const isDifferentDirection = Boolean(directionId && spec && directionId !== spec.selectedDirectionId);
  const isDifferentTopo = Boolean(validTopo && spec && validTopo !== spec.topology);
  if (spec && (isDifferentDirection || isDifferentTopo)) {
    const match = directionId ? spec.candidates.find((c) => c.id === directionId) ?? null : null;
    if (match || validTopo) {
      return buildInteractivePrototypeHtml({
        projectName,
        requirement,
        spec,
        directionOverride: match,
        topologyOverride: validTopo,
      });
    }
  }
  return readDesignPrototypeHtml(workspacePath);
}

/**
 * Renders the editable multi-artboard Figma SVG for a workspace (optionally overriding direction/topology),
 * or falls back to `.pipeline/design-figma.svg` if already generated.
 */
export function renderFigmaSvgForDirection(params: {
  workspacePath: string;
  projectName: string;
  requirement: string;
  directionId?: string | null;
  topology?: string | null;
}): string | null {
  const { workspacePath, projectName, requirement, directionId, topology } = params;
  const spec = loadDesignSpec(workspacePath);
  if (!spec || spec.mode === 'none') return null;
  const validTopo =
    topology && topology in INTERACTION_TOPOLOGIES ? (topology as InteractionTopologyId) : null;
  const isDifferentDirection = Boolean(directionId && directionId !== spec.selectedDirectionId);
  const isDifferentTopo = Boolean(validTopo && validTopo !== spec.topology);
  if (isDifferentDirection || isDifferentTopo) {
    const match = directionId ? spec.candidates.find((c) => c.id === directionId) ?? null : null;
    if (match || validTopo) {
      return buildFigmaExportSvg({
        projectName,
        requirement,
        spec,
        prototypeHtml: readDesignPrototypeHtml(workspacePath),
        directionOverride: match,
        topologyOverride: validTopo,
      });
    }
  }
  const savedAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
  if (fs.existsSync(savedAbs)) {
    return fs.readFileSync(savedAbs, 'utf8');
  }
  return buildFigmaExportSvg({
    projectName,
    requirement,
    spec,
    prototypeHtml: readDesignPrototypeHtml(workspacePath),
  });
}

/**
 * Renders or reads the W3C DTCG Figma Variables JSON for a workspace.
 */
export function renderFigmaTokensForWorkspace(
  workspacePath: string,
  projectName: string
): string | null {
  const spec = loadDesignSpec(workspacePath);
  if (!spec || spec.mode === 'none') return null;
  const savedAbs = path.join(workspacePath, DESIGN_FIGMA_TOKENS_REL);
  if (fs.existsSync(savedAbs)) {
    return fs.readFileSync(savedAbs, 'utf8');
  }
  return buildFigmaVariablesJson(spec, projectName);
}

/**
 * Locks a user-selected aesthetic direction, interaction topology, modular aesthetic element mix,
 * and/or motion preset in Gate 1, regenerating `.pipeline/design-prototype.html`,
 * `.pipeline/design-tokens.css`, `DESIGN.md`, and `.pipeline/design-spec.json`.
 */
export function selectDesignDirectionForWorkspace(params: {
  workspacePath: string;
  projectName: string;
  requirement: string;
  directionId?: string | null;
  topology?: string | null;
  aestheticElementIds?: string[] | null;
  motionPresetId?: string | null;
}): DesignSpec {
  const {
    workspacePath,
    projectName,
    requirement,
    directionId,
    topology,
    aestheticElementIds,
    motionPresetId,
  } = params;
  const spec = loadDesignSpec(workspacePath);
  if (!spec) {
    throw new Error('当前项目尚未生成设计规范');
  }

  let activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;

  if (directionId) {
    const chosen = spec.candidates.find((c) => c.id === directionId);
    if (!chosen) {
      throw new Error(`未知的设计方向：${directionId}`);
    }
    activeDir = chosen;
    spec.selectedDirectionId = chosen.id;
    spec.tokens = { ...chosen.tokens };
    if (!aestheticElementIds) {
      spec.aestheticElements = selectAestheticElements(requirement, chosen.id);
    }
    if (!motionPresetId) {
      spec.motionProfile = selectMotionProfile(requirement, chosen.id);
    }
  }

  if (topology) {
    if (!(topology in INTERACTION_TOPOLOGIES)) {
      throw new Error(`未知的交互拓扑：${topology}`);
    }
    spec.topology = topology as InteractionTopologyId;
  }

  if (Array.isArray(aestheticElementIds)) {
    const valid = aestheticElementIds
      .filter((id): id is AestheticElementId => id in AESTHETIC_ELEMENTS_LIBRARY)
      .slice(0, 6);
    spec.aestheticElements = valid.map((id) => AESTHETIC_ELEMENTS_LIBRARY[id]);
  }

  if (motionPresetId) {
    if (!(motionPresetId in MOTION_PRESETS)) {
      throw new Error(`未知的动效节奏：${motionPresetId}`);
    }
    spec.motionProfile = MOTION_PRESETS[motionPresetId as MotionPresetId];
  }

  const topoName = INTERACTION_TOPOLOGIES[spec.topology ?? 'kanban'].name;
  spec.generatedAt = new Date().toISOString();
  spec.authoredBy = 'deterministic-engine';
  spec.customPrototypeImported = false;
  spec.customFigmaSvgImported = false;
  spec.summary = activeDir
    ? `已锁定「${activeDir.name}」· ${topoName} + ${spec.aestheticElements.length} 个模块化原语 + ${spec.motionProfile.name}`
    : `已更新拓扑（${topoName}）、原语（${spec.aestheticElements.length} 个）与动效（${spec.motionProfile.name}）`;

  if (spec.mode === 'generate' || hasDesignPrototype(workspacePath)) {
    const html = buildInteractivePrototypeHtml({
      projectName,
      requirement,
      spec,
      directionOverride: activeDir,
    });
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, html, 'utf8');
    spec.prototypeFile = DESIGN_PROTOTYPE_REL;
  }

  const contract = writeDesignContractFiles(workspacePath, spec, projectName, {
    requirement,
    preserveCustomFigmaSvg: false,
  });
  spec.tokensCssFile = contract.tokensCssFile;
  spec.designMdFile = contract.designMdFile;
  spec.figmaSvgFile = contract.figmaSvgFile;
  spec.figmaTokensFile = contract.figmaTokensFile;

  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

export function attachVisualDnaToDesignSpec(
  workspacePath: string,
  projectName: string,
  visualDna: string
): DesignSpec | null {
  const spec = loadDesignSpec(workspacePath);
  if (!spec) return null;
  const clean = visualDna.trim().slice(0, 4000);
  if (!clean) return spec;
  spec.visualDna = clean;
  spec.generatedAt = new Date().toISOString();
  const contract = writeDesignContractFiles(workspacePath, spec, projectName);
  spec.tokensCssFile = contract.tokensCssFile;
  spec.designMdFile = contract.designMdFile;
  spec.figmaSvgFile = contract.figmaSvgFile;
  spec.figmaTokensFile = contract.figmaTokensFile;
  fs.writeFileSync(path.join(workspacePath, DESIGN_SPEC_REL), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

const FRONTEND_EXTS = new Set(['.vue', '.tsx', '.jsx', '.html', '.css', '.scss']);
const AUDIT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'data', '.pipeline']);

const ANTI_SLOP_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'SLOP_PURPLE_BLUE_GRADIENT',
    regex:
      /(?:from-(?:indigo|purple|violet|blue)-[4567]00[\s\S]{0,60}to-(?:purple|violet|pink|fuchsia|indigo)-[4567]00)|(?:linear-gradient\([^)]*(?:#6366f1|#8b5cf6|#a855f7)[^)]*(?:#8b5cf6|#a855f7|#ec4899|#3b82f6))/i,
    detail: '检测到高频 AI 味蓝紫/紫粉渐变，建议改用 DESIGN.md 约定的克制 60-30-10 配色方案',
  },
  {
    rule: 'SLOP_GENERIC_AI_COPY',
    regex:
      /\b(?:Lorem ipsum|Revolutionize your workflow|Seamless AI-powered|Supercharge your productivity)\b|一站式智能赋能|颠覆传统工作流/i,
    detail: '检测到典型 AI 味空泛营销文案或 Lorem ipsum 占位文本，请替换为贴合业务的真实微文案',
  },
  {
    rule: 'SLOP_PROMPT_META_LEAKAGE',
    regex:
      /不是三张空泛概念卡|骨架屏、异常重试和空态|异常重试和空态全部可直接体验|领域真实币种|支持\s*Tab\s*聚焦、?\s*Enter\s*展开/,
    detail: '检测到将内部 PRD/提示词工程术语（如“骨架屏/异常重试和空态/不是三张空泛概念卡/支持Tab聚焦Enter展开”）直接暴露为面向终端用户的界面文案，请改为真实自然的产品业务表达',
  },
  {
    rule: 'SLOP_EMOJI_UI_ICONS',
    regex: /(?:🚀|✨|🔥|💡|🎯|⚡){2,}|<button[^>]*>\s*(?:🚀|✨|🔥|💡|🎯)/,
    detail: '检测到按钮或界面中堆砌原始 Emoji 当图标，建议改用规范 SVG 图标或简洁文字',
  },
  {
    rule: 'SLOP_TRANSITION_ALL',
    regex: /\btransition\s*:\s*all\b|\btransition-all\b/i,
    detail: '检测到 transition: all / transition-all，动效请明确限定 GPU 合成属性（transform / opacity）并遵循 design-tokens.css 动效时长',
  },
  {
    rule: 'SLOP_FLOATING_GLOW_BLOBS',
    regex: /\bblur-3xl\b[\s\S]{0,120}\b(?:rounded-full|opacity-(?:20|30|40))\b/i,
    detail: '检测到典型 AI Landing Page 彩色悬浮发光球（blur-3xl + rounded-full），请改用克制网格/纸纹表面肌理',
  },
  {
    rule: 'SLOP_NAKED_OUTLINE_NONE',
    regex: /\boutline-none\b(?![^\n>]{0,120}\bfocus(?:-visible)?:(?:ring|outline|border))/,
    detail: '检测到移除焦点轮廓（outline-none）却未提供 focus-visible 替代高亮，破坏键盘无障碍体验',
  },
  {
    rule: 'SLOP_OVERSIZED_BILLBOARD_FONT',
    regex:
      /font-size\s*:[^;}\n]*(?<![.\d])(?:(?:[5-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:[7-9]\d|\d{3,})(?:\.\d+)?\s*px\b|(?:[7-9]|\d{2,})(?:\.\d+)?\s*vw\b)/i,
    detail: '检测到失控巨型字号（>=5rem / >=70px / >=7vw），会撑爆首屏视口并造成中文单字孤行；H1 请控制在 clamp(2rem, 3.6vw, 3.25rem) 以内',
  },
  {
    rule: 'SLOP_HOSTILE_CONTROL_MOTION',
    regex:
      /<(?:form|table|thead|tbody|tr|input|textarea|select)\b[^>]*\bdata-ff-(?:tilt|magnetic)\b|<button\b[^>]*\bdata-ff-magnetic\b[^>]*>[^<]*(?:删除|移除|清空|注销|取消|delete|remove|destroy|cancel)/i,
    detail: '检测到在表单/表格/输入框或危险删除/取消按钮上滥用 3D 倾斜（data-ff-tilt）或磁吸（data-ff-magnetic），严重干扰输入与点击精度',
  },
  {
    rule: 'PERF_NON_COMPOSITED_ANIMATION',
    regex:
      /\btransition\s*:[^;}\n]*(?:^|[,:\s])(?:width|height|top|left|right|bottom|margin|padding|filter)\s+\d|@keyframes\s+[\w-]+\s*\{(?:\s*(?:from|to|\d+%)\s*\{[^{}]*\b(?:width|height|top|left|right|bottom|margin|padding)\s*:|[^{}]*\b(?:width|height|top|left|right|bottom|margin|padding)\s*:)/im,
    detail: '检测到 CSS 动画/过渡直接驱动非 GPU 合成属性（width/height/top/left/margin/padding/filter），会引发主线程高频重排重绘掉帧；请一律改用 transform (translate3d/scale) 与 opacity',
  },
  {
    rule: 'PERF_WILL_CHANGE_ABUSE',
    regex: /\bwill-change\s*:\s*all\b|\*\s*\{[^}]*\bwill-change\s*:/i,
    detail: '检测到滥用 will-change: all 或全局通配符 will-change，会导致浏览器合成层显存暴涨卡顿；请仅在 :hover/:focus-visible 按需激活 transform/opacity',
  },
];

function countRegexMatches(source: string, pattern: RegExp): number {
  const matches = source.match(pattern);
  return matches ? matches.length : 0;
}

/**
 * Deterministic zero-cost Anti-Slop static audit on frontend UI files.
 * Respects `onlyFiles` for brownfield diff-only enforcement and skips pure API / legacy untouched files.
 */
export function runAntiSlopAudit(
  workspacePath: string,
  options?: { onlyFiles?: string[] }
): AntiSlopFinding[] {
  if (!fs.existsSync(workspacePath)) return [];
  const files: string[] = [];

  if (options?.onlyFiles) {
    for (const rel of options.onlyFiles) {
      const abs = path.join(workspacePath, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile() && FRONTEND_EXTS.has(path.extname(abs).toLowerCase())) {
        files.push(abs);
      }
    }
  } else {
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (AUDIT_IGNORED_DIRS.has(entry.name)) continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else if (entry.isFile() && FRONTEND_EXTS.has(path.extname(entry.name).toLowerCase())) {
          files.push(abs);
        }
      }
    };
    walk(workspacePath);
  }

  const findings: AntiSlopFinding[] = [];
  for (const abs of files) {
    let content: string;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const rel = path.relative(workspacePath, abs);
    for (const rule of ANTI_SLOP_RULES) {
      if (rule.regex.test(content)) {
        findings.push({ file: rel, rule: rule.rule, detail: rule.detail });
      }
    }
    const ext = path.extname(abs).toLowerCase();
    if (ext !== '.css' && ext !== '.scss') {
      const beamCount = countRegexMatches(content, /\bdata-ff-beam\b/g);
      const marqueeCount = countRegexMatches(content, /\bdata-ff-marquee\b/g);
      if (beamCount > 3 || marqueeCount > 2) {
        findings.push({
          file: rel,
          rule: 'SLOP_EXCESSIVE_MOTION_OVERLOAD',
          detail: `检测到“圣诞树式”动效堆砌（data-ff-beam=${beamCount} 处 / data-ff-marquee=${marqueeCount} 处）；单页流光边框请控制在 <= 2 处、跑马灯 <= 1 处，保持视觉焦点克制`,
        });
      }
    }
    const staticWillChangeCount = countRegexMatches(content, /\bwill-change\s*:\s*(?!auto\b)/gi);
    if (staticWillChangeCount > 6) {
      findings.push({
        file: rel,
        rule: 'PERF_WILL_CHANGE_OVERALLOCATION',
        detail: `单文件存在 ${staticWillChangeCount} 处 will-change 图层提升声明（>6 处），易耗尽移动端/轻薄本 GPU 合成显存，请仅在交互态按需提升`,
      });
    }
  }
  return findings;
}
