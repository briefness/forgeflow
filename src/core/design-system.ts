import fs from 'node:fs';
import path from 'node:path';
import {
  ANTI_SLOP_RULES,
  inspectPrototypeStaticIntegrity,
  liftInlineStylesToClasses,
  type PrototypeStaticIntegrityReport,
} from './design/static-integrity.js';
import { buildInlineMotionKitBundleJs, buildMotionKitCss } from './profiles/motion-kit-template.js';
import { buildInlineUiKitBundleJs, buildUiKitCss } from './profiles/ui-kit-template.js';
import type { TargetType } from './types.js';

export { inspectPrototypeStaticIntegrity, liftInlineStylesToClasses, type PrototypeStaticIntegrityReport };

export type DesignMode = 'auto' | 'generate' | 'preserve-existing' | 'imported';
export type EffectiveDesignMode = 'generate' | 'preserve-existing' | 'imported' | 'none';
export type DesignReferenceKind = 'exact-mockup' | 'style-moodboard';
export type DesignArchetypeId =
  | 'obsidian-spatial' | 'atmospheric-fintech' | 'swiss-precision' | 'editorial-paper'
  | 'technical-noir' | 'organic-craft' | 'calm-utility' | 'neo-brutalist-studio';
export type AestheticElementScope = 'metrics' | 'content' | 'controls' | 'list' | 'navigation' | 'feedback' | 'hero';
export type AestheticElementId =
  | 'tabular-hairline-grid' | 'editorial-reading-rhythm' | 'tactile-press-controls' | 'staggered-list-reveal'
  | 'calm-shimmer-skeleton' | 'status-beacon-badges' | 'asymmetric-bento-focus' | 'offset-hard-frame';
export type MotionPresetId = 'crisp-snappy' | 'fluid-spring' | 'editorial-calm' | 'minimal-instant';
export type InteractionTopologyId =
  | 'scrollytelling-showcase' | 'kanban' | 'timeline' | 'catalog-gallery' | 'reader-split' | 'data-ledger';
export type MotionBudgetTier = 'showcase-3d' | 'functional-product' | 'precision-minimal';

export interface AestheticElement {
  id: AestheticElementId; name: string; scope: AestheticElementScope; scopeLabel: string; description: string; usageRule: string;
}
export interface InteractionTopologyMeta { id: InteractionTopologyId; name: string; description: string; }
export interface MotionProfile {
  id: MotionPresetId; name: string; durationFast: string; durationBase: string; durationSlow: string;
  easing: string; staggerMs: number; pressScale: string; rules: string[];
}
export interface MotionBudgetGuide { tier: MotionBudgetTier; label: string; directive: string; }
export interface DesignReferenceAsset {
  filename: string; label: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; bytes: number; uploadedAt: string;
}
export interface DesignTokens {
  primaryColor: string; onPrimaryColor?: string; accentColor: string; surfaceColor: string; backgroundColor: string;
  borderColor: string; textColor: string; mutedTextColor: string; borderRadius: string; innerBorderRadius?: string;
  shadowStyle: string; fontFamily: string; headingFontFamily: string; layoutGrammar: string; styleTone: string;
}
export interface DesignDirectionCandidate {
  id: DesignArchetypeId; name: string; tagline: string; rationale: string; tokens: DesignTokens; antiPatterns: string[];
}
export interface ExistingStyleProfile {
  uiLibraries: string[]; cssFrameworks: string[]; styleFiles: string[]; cssVariablesSample: string[];
  hasExistingDesignMd: boolean; existingDesignMdSnippet: string | null; summary: string;
}
export interface DesignPageSpec {
  route: string; name: string; purpose: string; keyComponents: string[]; states: ('ready' | 'empty' | 'loading' | 'error')[];
}
export interface DesignSpec {
  version: 2; mode: EffectiveDesignMode; requestedMode: DesignMode; referenceKind: DesignReferenceKind;
  isBrownfield: boolean; targetType: TargetType; generatedAt: string; summary: string;
  authoredBy?: 'ai-art-director' | 'deterministic-engine' | 'user-edited';
  customPrototypeImported?: boolean; customFigmaSvgImported?: boolean;
  designNotes: string | null; visualDna?: string | null;
  selectedDirectionId: DesignArchetypeId | null; topology: InteractionTopologyId;
  candidates: DesignDirectionCandidate[]; tokens: DesignTokens; aestheticElements: AestheticElement[];
  motionProfile: MotionProfile; antiSlopRules: string[]; pages: DesignPageSpec[];
  existingStyle: ExistingStyleProfile | null; references: DesignReferenceAsset[];
  prototypeFile: string | null; tokensCssFile: string | null; designMdFile: string | null;
  figmaSvgFile?: string | null; figmaTokensFile?: string | null;
}
export interface DesignUploadImageInput { name?: string; label?: string; dataUrl: string; }
export interface DesignUploadInput {
  designMode?: DesignMode; referenceKind?: DesignReferenceKind; designNotes?: string | null;
  designTokensJson?: string | null; prototypeHtml?: string | null; figmaSvg?: string | null;
  images?: DesignUploadImageInput[]; removeImageFilenames?: string[]; clearExistingImages?: boolean;
}
export interface AntiSlopFinding { file: string; rule: string; detail: string; }

export const DESIGN_SPEC_REL = '.pipeline/design-spec.json';
export const DESIGN_PROTOTYPE_REL = '.pipeline/design-prototype.html';
export const DESIGN_TOKENS_CSS_REL = '.pipeline/design-tokens.css';
export const DESIGN_FIGMA_SVG_REL = '.pipeline/design-figma.svg';
export const DESIGN_FIGMA_TOKENS_REL = '.pipeline/design-tokens.figma.json';
export const PIPELINE_DESIGN_MD_REL = '.pipeline/DESIGN.md';
export const ROOT_DESIGN_MD_REL = 'DESIGN.md';
export const DESIGN_REFS_DIR_REL = '.pipeline/design-refs';

const MAX_DESIGN_IMAGES = 4;
const MAX_DESIGN_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_DESIGN_TEXT_BYTES = 4 * 1024 * 1024;
const ALLOWED_REF_FILENAME_RE = /^ref-[a-zA-Z0-9_-]{1,48}\.(?:png|jpg|jpeg|webp)$/;

export const CORE_ANTI_SLOP_RULES: readonly string[] = [
  '严格遵循 60-30-10 配色法则（60% 中性画布、30% 结构表面、仅 10% 克制强调色），禁止默认蓝紫渐变（indigo/purple/pink gradient）与无意义霓虹发光阴影。',
  '禁止千篇一律的“居中大 Hero + 三列均分特性卡片 + 毛玻璃背景”AI 模板布局；按核心业务动线组合模块化美学原语。',
  '禁止用原始 Emoji 替代功能图标；所有数字、金额、统计指标必须使用 font-variant-numeric: tabular-nums。',
  '禁止假大空 AI 营销文案（如“一站式智能赋能”“Revolutionize your workflow”）与 Lorem ipsum / Test 1 占位数据，必须使用贴合当前领域的真实感业务文案。',
  '动效仅允许动画化 GPU 合成属性（transform / opacity / clip-path），禁止 transition: all 或过渡 width/height/top/left，且必须提供 @media (prefers-reduced-motion: reduce) 降级。',
  '所有前端颜色/圆角/字体/动效时长优先引用 .pipeline/design-tokens.css 中声明的 CSS 变量，保证原型与正式代码物理同源。',
];

const AESTHETIC_ELEMENTS_LIBRARY: Record<AestheticElementId, AestheticElement> = Object.fromEntries(
  (
    [
      ['tabular-hairline-grid', '瑞士 1px 发丝线数据网格', 'metrics', '指标 / 表格区', '用 1px 精密分割线替代厚重卡片嵌套，所有数值强制 tabular-nums 等宽对齐', '仅用于 KPI 指标条、财务/对账表格与统计面板'],
      ['editorial-reading-rhythm', '杂志编辑阅读韵律', 'content', '详情 / 文档区', '衬线标题配 1.65 行高正文与 65ch 最佳阅读宽度，突出段落呼吸感', '应用于文章详情、知识库正文、工单说明与长文本抽屉'],
      ['tactile-press-controls', '实体触感按压控件', 'controls', '按钮 / 表单区', '主按钮点击具备微妙按压缩放（scale 0.97）与清晰 :focus-visible 键盘焦点环', '应用于主提交按钮、筛选标签与表单输入'],
      ['staggered-list-reveal', '克制级联列表入场', 'list', '列表 / 卡片流', '首屏列表项以 30–45ms 级联淡入上移（仅 transform+opacity，单次不循环）', '仅用于数据初次加载与新建条目插入，总延迟 <= 300ms'],
      ['calm-shimmer-skeleton', '低对比静谧骨架屏', 'feedback', '加载 / 空态区', '与真实行高一致的低对比骨架占位，避免白屏闪烁与 CLS 布局跳动', '应用于异步列表、详情抽屉与图表加载态，reduced-motion 静态展示'],
      ['status-beacon-badges', '精密状态指示灯徽章', 'navigation', '状态 / 运维区', '等宽状态标签配 6px 语义状态点（运行中/告警/健康），一眼区分系统态', '应用于部署状态、工单流转、实时监控与设备在线态'],
      ['asymmetric-bento-focus', '非对称视觉焦点拼图', 'hero', '首屏 / 展示区', '打破均分三列，以 1.6:1 主次比例突出核心业务场景与行动召唤', '应用于消费端首页、门店展示或产品总览首屏'],
      ['offset-hard-frame', '新粗野偏移硬描边', 'controls', '重点操作 / 强调卡', '2px 高对比描边 + 3px 偏移硬阴影，hover 时微位移形成实体按键感', '仅点缀于核心行动卡或独立创意模块'],
    ] as const
  ).map(([id, name, scope, scopeLabel, description, usageRule]) => [id, { id, name, scope, scopeLabel, description, usageRule }])
) as Record<AestheticElementId, AestheticElement>;

const MOTION_PRESETS: Record<MotionPresetId, MotionProfile> = Object.fromEntries(
  (
    [
      ['crisp-snappy', '精密干脆动效 (Crisp Snappy)', '110ms', '160ms', '240ms', 'cubic-bezier(0.2, 0, 0, 1)', 30, '0.97', [
        '干脆无回弹，适合高频操作工具、金融表格与工程控制台',
        '仅过渡 transform / opacity / border-color，禁止 transition: all',
        '必须响应 prefers-reduced-motion: reduce 降级为 0ms 瞬时切换',
      ]],
      ['fluid-spring', '自然缓出微动效 (Fluid Spring)', '140ms', '220ms', '320ms', 'cubic-bezier(0.22, 1, 0.36, 1)', 40, '0.96', [
        '丝滑减速缓出，适合消费端、生活方式、社区与创意展示产品',
        '列表首屏级联入场总时长控制在 320ms 内，不阻塞用户点击',
        '必须响应 prefers-reduced-motion: reduce 关闭位移与级联动画',
      ]],
      ['editorial-calm', '静谧阅读动效 (Editorial Calm)', '140ms', '200ms', '280ms', 'cubic-bezier(0.25, 0.1, 0.25, 1)', 35, '0.98', [
        '以克制淡入和微距位移为主，绝不打断长文阅读与内容专注度',
        '抽屉/弹层开合使用 opacity + 6px translateY，避免大幅弹跳',
        '必须响应 prefers-reduced-motion: reduce 保持零位移',
      ]],
      ['minimal-instant', '极速低干扰动效 (Minimal Instant)', '80ms', '110ms', '160ms', 'cubic-bezier(0.2, 0, 0, 1)', 15, '0.98', [
        '极致低延迟响应，保留按压反馈与焦点过渡，取消装饰性入场动画',
        '适合专业高频录入、医疗/交易终端与低配设备',
      ]],
    ] as const
  ).map(([id, name, durationFast, durationBase, durationSlow, easing, staggerMs, pressScale, rules]) => [
    id, { id, name, durationFast, durationBase, durationSlow, easing, staggerMs, pressScale, rules: [...rules] },
  ])
) as Record<MotionPresetId, MotionProfile>;

type ArchetypeRow = [
  DesignArchetypeId, string, string, RegExp,
  [string, string, string, string, string, string, string, string, string, string, string, string, string],
  string[],
];

const ARCHETYPE_LIBRARY: Record<DesignArchetypeId, Omit<DesignDirectionCandidate, 'rationale'> & { keywords: RegExp }> =
  Object.fromEntries(
    (
      [
        ['obsidian-spatial', '黑曜石流体空间风 (Obsidian Spatial Flagship)', '深曜石玻璃层 · 1px 顶部高光棱线 · 电光青翡翠 · 3D 交互舞台与 Bento 矩阵',
          /虚拟币|加密|行情|链上|钱包|代币|web3|crypto|defi|nft|swap|dex|3d|炫酷|惊艳|动画效果|动效|元宇宙|空间|数字藏品|ai\s*官网|智能体官网/,
          ['#2dd4bf', '#38bdf8', '#101824', '#070b10', '#1e2c3d', '#f1f5f9', '#94a3b8', '16px', 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 18px 38px -12px rgba(0, 0, 0, 0.58)',
            'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif', 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
            '顶部实时跑马灯 + 左右非对称首屏（文案与信任指标 | 3D 交互舞台与面积图仪表卡）+ 非对称 Bento 特性矩阵 + 双仓交互控制台',
            'OKX / Linear / Raycast 级黑曜石空间流体美学'],
          ['禁止廉价蓝紫粉 AI 渐变', '禁止空洞无图表的纯文字大黑框', '禁止遮挡文字的刺眼大光斑']],
        ['atmospheric-fintech', '光谱现代商业品牌风 (Atmospheric Brand · Fintech)', '明净云白与深海岩灰对比岛 · 流体极光着色器 · 多层光学投影 · 高信誉商业叙事',
          /品牌官网|企业官网|商业官网|支付官网|跨境|金融科技|云服务官网|产品发布|fintech|payment|enterprise\s*landing|saas\s*landing|showcase/,
          ['#0284c7', '#0d9488', '#ffffff', '#f8fafc', '#e2e8f0', '#0f172a', '#475569', '16px', '0 1px 2px rgba(15, 23, 42, 0.04), 0 12px 28px -8px rgba(15, 23, 42, 0.08)',
            'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif', 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
            '高信誉非对称双栏首屏 + 合作伙伴背书带 + 非对称 Bento 解决方案网格 + 交互测算器',
            'Stripe / Mercury 级高信誉商业品牌美学'],
          ['禁止灰蒙蒙单层死板边框', '禁止三等分空洞口号卡片', '禁止低对比度按钮文字']],
        ['swiss-precision', '瑞士精密网格 (Swiss Precision)', '冷白画布 · 1px 硬边线 · 墨绿克制强调 · 零浮夸阴影',
          /财务|报销|对账|结算|账单|供应链|erp|库存|统计|报表|台账|accounting|billing|ledger|inventory|analytics/,
          ['#0f766e', '#b45309', '#ffffff', '#f4f4f2', '#d6d5cf', '#111312', '#525754', '4px', 'none',
            '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif',
            '高信息密度 1px 网格分割线布局，顶部紧凑工具栏 + 表格优先数据流 + 侧边详情面板',
            '瑞士国际主义实用主义（高对比等宽数值、1px 分割线、墨绿强调色）'],
          ['禁止大圆角气泡卡片', '禁止弥散彩色阴影', '禁止低对比浅灰正文']],
        ['editorial-paper', '暖纸杂志编辑风 (Editorial Paper)', '暖纸底色 · 衬线标题 · 陶土赤褐点缀 · 呼吸感留白',
          /内容|博客|文档|知识库|社区|论坛|阅读|写作|出版|笔记|播客|blog|wiki|docs|cms|editorial|community|journal/,
          ['#9a3412', '#1f4d3a', '#fffdf9', '#f8f5ef', '#e4ddd1', '#1c1917', '#665e55', '8px', '0 1px 2px rgba(28, 25, 23, 0.05)',
            '"Source Sans 3", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif', 'Georgia, "Noto Serif SC", "Songti SC", serif',
            '杂志编辑双栏非对称布局（左侧主叙事流 + 右侧精炼元数据索引），强调字重与留白节奏',
            '人文纸质出版物审美（暖纸底色、衬线标题、陶土棕主色）'],
          ['禁止冷色调蓝白后台风', '禁止密集红绿徽章堆砌', '禁止生硬居中对齐正文']],
        ['technical-noir', '深色工程精密风 (Technical Noir)', '深炭黑底 · 发丝线边框 · 翡翠绿状态点 · 命令行质感',
          /ai|agent|开发|运维|监控|日志|部署|工作流|cli|api|devops|cloud|infra|ide|security|observability|pipeline/,
          ['#10b981', '#38bdf8', '#12161c', '#0b0e13', '#232a35', '#edf2f7', '#8b96a8', '8px', '0 0 0 1px rgba(255,255,255,0.04)',
            'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
            '左侧极简指令导航 + 右侧高对比状态流与实时操作区，突出等宽标签与状态指示点',
            '精密工程仪器风（炭黑画布、发丝线边框、克制翡翠绿强调）'],
          ['禁止赛博朋克霓虹紫蓝光晕', '禁止高饱和渐变按钮', '禁止无层次纯黑死灰']],
        ['organic-craft', '有机暖调手作风 (Organic Craft)', '燕麦米白 · 橄榄深绿 · 焦糖暖橙 · 非对称画廊',
          /电商|商城|餐饮|咖啡|健身|运动|宠物|旅行|生活|预约|门店|健康|shop|store|food|fitness|pet|travel|lifestyle|booking/,
          ['#3f6212', '#c2410c', '#ffffff', '#f5f2eb', '#dfd8ca', '#201e1a', '#635d52', '16px', '0 2px 10px rgba(32, 30, 26, 0.06)',
            '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif', '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif',
            '非对称画廊与卡片节奏（突出主操作与生活场景氛围），拒绝冷冰冰的企业表格感',
            '自然有机品牌质感（燕麦米白 + 橄榄绿 + 焦糖橙）'],
          ['禁止冰冷科技蓝', '禁止密集表单堆叠', '禁止廉价促销大红弹窗']],
        ['calm-utility', '柔和结构效率风 (Calm Utility)', '暖灰画布 · 深岩蓝主色 · 清晰动线 · 零视觉噪音',
          /工单|客服|crm|协作|项目|任务|医疗|教育|课程|审批|hr|oa|ticket|support|task|education|medical|clinic/,
          ['#1e3a5f', '#0d9488', '#ffffff', '#f6f6f4', '#e2e2dd', '#18181b', '#52525b', '10px', '0 1px 3px rgba(24, 24, 27, 0.06)',
            '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif', '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
            '清晰主次双栏工作台（左侧高频录入/筛选 + 右侧状态流转清单），强调可达性与状态反馈',
            '低疲劳度专业效率工具（深岩蓝 + 暖灰底色）'],
          ['禁止高饱和亮蓝渐变', '禁止多重嵌套卡片', '禁止隐藏核心操作入口']],
        ['neo-brutalist-studio', '新粗野工作室风 (Neo-Brutalist Studio)', '米白画布 · 2px 墨黑硬框 · 偏移硬阴影 · 朱红强调',
          /创意|设计|活动|黑客松|投票|独立|作品集|音乐|艺术|游戏|studio|creative|event|portfolio|indie|music|art/,
          ['#be123c', '#1d4ed8', '#ffffff', '#fffdf5', '#18181b', '#18181b', '#44403c', '6px', '3px 3px 0 #18181b',
            '"Space Grotesk", -apple-system, BlinkMacSystemFont, sans-serif', '"Space Grotesk", -apple-system, BlinkMacSystemFont, sans-serif',
            '高辨识度粗边框模块拼贴，视觉焦点强烈，适合独立产品与年轻化创意场景',
            '鲜明独立设计工作室风格（米白底 + 2px 墨黑描边 + 偏移硬阴影）'],
          ['禁止模糊渐变阴影', '禁止毛玻璃效果', '禁止无对比浅灰边框']],
      ] as ArchetypeRow[]
    ).map(([id, name, tagline, keywords, t, antiPatterns]) => [
      id,
      {
        id, name, tagline, keywords, antiPatterns,
        tokens: {
          primaryColor: t[0], accentColor: t[1], surfaceColor: t[2], backgroundColor: t[3],
          borderColor: t[4], textColor: t[5], mutedTextColor: t[6], borderRadius: t[7],
          shadowStyle: t[8], fontFamily: t[9], headingFontFamily: t[10], layoutGrammar: t[11], styleTone: t[12],
        },
      },
    ])
  ) as Record<DesignArchetypeId, Omit<DesignDirectionCandidate, 'rationale'> & { keywords: RegExp }>;

const INTERACTION_TOPOLOGIES: Record<InteractionTopologyId, InteractionTopologyMeta & { keywords: RegExp }> = {
  'scrollytelling-showcase': { id: 'scrollytelling-showcase', name: '叙事品牌官网 (Narrative Showcase)', description: 'Apple 式大留白张力排版 + 动态交互视觉舞台 + 滚动渐进揭示 + 非对称 Bento 特性矩阵（无后台 CRUD 感）', keywords: /官网|品牌|落地页|宣传|产品发布|产品主页|个人主页|展示站|门户首页|landing|showcase|official|marketing|apple/ },
  kanban: { id: 'kanban', name: '多泳道状态看板 (Kanban Board)', description: '按状态分列流转（待处理 / 进行中 / 已完成），点击卡片可推进状态或滑出详情', keywords: /工单|看板|任务|项目|招聘|需求|bug|缺陷|审批|流转|协作|kanban|ticket|issue|board|sprint|crm/ },
  timeline: { id: 'timeline', name: '时间轴与预约流 (Chrono Timeline)', description: '按时间/节点纵向串联日程、预约槽位、物流轨迹或审计历史', keywords: /预约|日程|排班|门诊|挂号|物流|快递|行程|旅行|活动|审计|历史|播客|timeline|schedule|booking|calendar|track/ },
  'catalog-gallery': { id: 'catalog-gallery', name: '胶囊筛选 + 视觉画廊 (Curated Gallery)', description: '顶部分类筛选胶囊（带平滑过渡）+ 多列特色卡片网格，突出商品或作品质感', keywords: /电商|商城|餐饮|咖啡|菜单|课程|宠物|门店|作品集|房源|租赁|运动|健身|shop|store|catalog|gallery|menu|portfolio|course/ },
  'reader-split': { id: 'reader-split', name: '目录树 + 沉浸阅读台 (Reader Workbench)', description: '左侧章节大纲树 + 右侧 65ch 最佳行宽沉浸阅读与撰稿区', keywords: /知识库|文档|博客|文章|笔记|写作|研报|百科|阅读|手册|wiki|docs|blog|note|reader|editorial|journal/ },
  'data-ledger': { id: 'data-ledger', name: '即时检索 + 精密台账 (Precision Ledger)', description: '带快捷键 (/) 检索过滤工具栏 + 等宽对齐高密度数据台账', keywords: /金融|财务|账单|结算|支付|交易|库存|erp|统计|报表|监控|运维|日志|finance|billing|ledger|table|inventory|metrics|ops/ },
};

export const listAllAestheticElements = (): AestheticElement[] => Object.values(AESTHETIC_ELEMENTS_LIBRARY);
export const listAllMotionPresets = (): MotionProfile[] => Object.values(MOTION_PRESETS);
export const listAllInteractionTopologies = (): InteractionTopologyMeta[] =>
  Object.values(INTERACTION_TOPOLOGIES).map(({ id, name, description }) => ({ id, name, description }));

export function selectAestheticElements(requirement: string, archetypeId: DesignArchetypeId): AestheticElement[] {
  const lower = requirement.toLowerCase();
  const picked = new Set<AestheticElementId>(['tactile-press-controls', 'calm-shimmer-skeleton']);
  if (/金融|财务|统计|报表|数据|账单|看板|表格|dashboard|metric|analytics|billing/.test(lower) || archetypeId === 'swiss-precision') picked.add('tabular-hairline-grid');
  if (/文章|博客|文档|知识库|详情|评论|社区|阅读|工单|wiki|docs|blog|content|editorial/.test(lower) || archetypeId === 'editorial-paper') picked.add('editorial-reading-rhythm');
  if (/监控|运维|状态|部署|实时|审批|流程|工单|ai|agent|pipeline|status|ops/.test(lower) || archetypeId === 'technical-noir') picked.add('status-beacon-badges');
  if (/电商|商城|餐饮|展示|首屏|预约|活动|作品|shop|store|landing|showcase|lifestyle/.test(lower) || archetypeId === 'organic-craft') picked.add('asymmetric-bento-focus');
  if (archetypeId === 'neo-brutalist-studio') picked.add('offset-hard-frame');
  picked.add('staggered-list-reveal');
  return [...picked].slice(0, 5).map((id) => AESTHETIC_ELEMENTS_LIBRARY[id]);
}

export function deriveMotionBudgetGuide(requirement: string): MotionBudgetGuide {
  const lower = requirement.toLowerCase();
  const isNoAnim = /不要动画|无动画|静态|极速|no\s*animation/.test(lower);
  const hasMotionAsk = !isNoAnim && /动画|动效|特效|炫酷|惊艳|粒子|流体|沉浸|3d|webgl|微交互|视差|流光|animation|motion\s*effects|interactive\s*3d|particles|shaders/.test(lower);

  if (isNoAnim || (/后台|管理系统|erp|财务|账单|报表|审批|医疗|挂号|库存|表单|录入|运维|日志|pos|admin|backoffice|billing|accounting|medical/.test(lower) && !hasMotionAsk && !/官网|落地页|landing|showcase|展厅/.test(lower))) {
    return {
      tier: 'precision-minimal',
      label: 'Tier C · 高密度专业克制档 (Precision Minimal)',
      directive: 'Motion Restraint Budget [precision-minimal]: High-density operational/data tool — ZERO decorative 3D/WebGL canvases, ZERO [data-ff-beam], ZERO [data-ff-tilt], ZERO [data-ff-marquee], ZERO [data-ff-magnetic]. Use ONLY crisp functional transitions (80–160ms, animateFlipLayout, tabular-nums).',
    };
  }
  if (hasMotionAsk || /官网|落地页|发布页|品牌|虚拟币|加密|web3|crypto|defi|nft|元宇宙|空间|数字藏品|创意|工作室|展厅|硬件|游戏|苹果|apple|landing|hero|showcase|portfolio|studio/.test(lower)) {
    const is3d = /3d|webgl|粒子|地球|globe|shader|流体雕塑|元宇宙|数字藏品|空间计算|虚拟币|web3|crypto|defi|nft|blockchain/.test(lower);
    const isMarket = /虚拟币|加密|行情|交易|web3|crypto|defi|token|dex|swap|股票|期货/.test(lower);
    if (is3d) {
      return {
        tier: 'showcase-3d',
        label: hasMotionAsk ? 'Tier A+ · 定制空间动效旗舰档 (Bespoke Spatial & Motion)' : 'Tier A · 品牌旗舰视觉动效档 (Flagship Visual Craft)',
        directive: isMarket
          ? 'Motion & Visual Craft [showcase-3d — Market/Spatial]: Treat 3D as subtle icing (`.ff-3d-ambient-bg` beams OR corner `.ff-3d-card-accent` Cobe globe OR `[data-ff-3d-stage]`) paired with tabular-nums KPIs ([data-ff-ticker]), [data-ff-svg-draw], [data-ff-tabs], animateFlipLayout. NEVER wrap 3D in [data-ff-beam] or tilt forms/tables.'
          : 'Motion & Visual Craft [showcase-3d — Spatial/Creative]: Integrate ONE intentional 3D touch (`.ff-3d-ambient-bg`, `.ff-3d-card-accent`, or `.ff-3d-stage-seamless`) paired with [data-ff-3d-stage], [data-ff-scroll-scale], [data-ff-curtain], [data-ff-kinetic-text], [data-ff-svg-draw], and animateFlipLayout. AVOID unrequested marquees and spinning neon borders.',
      };
    }
    return {
      tier: 'showcase-3d',
      label: hasMotionAsk ? 'Tier A+ · Apple / Editorial 丰富编排动效档 (Rich Apple & Editorial Choreography)' : 'Tier A · Apple / Editorial 编排美学档 (Apple & Editorial Choreography)',
      directive: `Motion & Aesthetic Craft [Apple / Linear / Editorial Choreography — ZERO Generic 3D Blobs]: Ban recycled abstract WebGL blobs, spinning wireframe globes, and gaudy [data-ff-beam]. Build a DOMAIN-AUTHENTIC centerpiece with [data-ff-scroll-scale], [data-ff-text-scrub], [data-ff-curtain], [data-ff-svg-draw], [data-ff-tabs], animateFlipLayout, and SPRING_PRESETS.apple (90-8-2 restraint).${hasMotionAsk ? ' USER EXPLICITLY REQUESTED ANIMATIONS/EFFECTS — enrich with cohesive 120fps choreography!' : ''}`,
    };
  }
  return {
    tier: 'functional-product',
    label: 'Tier B · 功能优先体验档 (Functional Product)',
    directive: 'Motion Restraint Budget [functional-product]: Prioritize functional clarity (animateFlipLayout, withViewTransition, [data-ff-ticker], subtle [data-ff-spotlight]/[data-ff-glow-border]). Do NOT inject unrequested 3D globes; <= 1 [data-ff-beam] max; NEVER tilt/magnetic on forms, inputs, tables, or destructive buttons.',
  };
}

export function selectMotionProfile(requirement: string, archetypeId: DesignArchetypeId): MotionProfile {
  const lower = requirement.toLowerCase();
  if (/高频|交易|医疗|挂号|pos|极速|trading|terminal/.test(lower)) return MOTION_PRESETS['minimal-instant'];
  if (archetypeId === 'editorial-paper' || /阅读|文档|博客|知识库|wiki|docs/.test(lower)) return MOTION_PRESETS['editorial-calm'];
  if (['organic-craft', 'neo-brutalist-studio', 'obsidian-spatial', 'atmospheric-fintech'].includes(archetypeId)) return MOTION_PRESETS['fluid-spring'];
  return MOTION_PRESETS['crisp-snappy'];
}

export const normalizeDesignMode = (raw?: string | null): DesignMode =>
  raw === 'generate' || raw === 'preserve-existing' || raw === 'imported' ? raw : 'auto';
export const normalizeDesignReferenceKind = (raw?: string | null): DesignReferenceKind =>
  raw === 'style-moodboard' ? 'style-moodboard' : 'exact-mockup';
export const isAllowedDesignRefFilename = (filename: string): boolean => ALLOWED_REF_FILENAME_RE.test(filename);

export function detectImageMimeFromBuffer(buf: Buffer): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { mimeType: 'image/png', ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mimeType: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mimeType: 'image/webp', ext: 'webp' };
  return null;
}

const readFileIfExists = (abs: string): string | null => (fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);

export function loadDesignSpec(workspacePath: string): DesignSpec | null {
  try {
    const raw = readFileIfExists(path.join(workspacePath, DESIGN_SPEC_REL));
    return raw ? (JSON.parse(raw) as DesignSpec) : null;
  } catch { return null; }
}
export function hasDesignPrototype(workspacePath: string): boolean {
  const abs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  try { return fs.existsSync(abs) && fs.statSync(abs).size > 0; } catch { return false; }
}
export const readDesignPrototypeHtml = (ws: string): string | null => readFileIfExists(path.join(ws, DESIGN_PROTOTYPE_REL));
export const readDesignTokensCss = (ws: string): string | null => readFileIfExists(path.join(ws, DESIGN_TOKENS_CSS_REL));
export const readDesignFigmaSvgRaw = (ws: string): string | null => readFileIfExists(path.join(ws, DESIGN_FIGMA_SVG_REL));
export const readDesignMarkdown = (ws: string): string | null =>
  readFileIfExists(path.join(ws, PIPELINE_DESIGN_MD_REL)) ?? readFileIfExists(path.join(ws, ROOT_DESIGN_MD_REL));

export function listDesignReferences(workspacePath: string): DesignReferenceAsset[] {
  const labelMap = new Map((loadDesignSpec(workspacePath)?.references ?? []).map((r) => [r.filename, r]));
  const refsDir = path.join(workspacePath, DESIGN_REFS_DIR_REL);
  if (!fs.existsSync(refsDir)) return [];
  const results: DesignReferenceAsset[] = [];
  for (const entry of fs.readdirSync(refsDir).sort()) {
    if (!isAllowedDesignRefFilename(entry)) continue;
    const abs = path.join(refsDir, entry);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_DESIGN_IMAGE_BYTES) continue;
      const detected = detectImageMimeFromBuffer(fs.readFileSync(abs));
      if (!detected) continue;
      const meta = labelMap.get(entry);
      results.push({
        filename: entry,
        label: meta?.label || entry.replace(/\.[a-z]+$/i, ''),
        mimeType: detected.mimeType,
        bytes: stat.size,
        uploadedAt: meta?.uploadedAt || stat.mtime.toISOString(),
      });
    } catch { /* ignore unreadable */ }
  }
  return results;
}

export function readDesignReferenceBuffer(workspacePath: string, filename: string): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null {
  if (!isAllowedDesignRefFilename(filename)) throw new Error('非法设计稿文件名');
  const abs = path.join(workspacePath, DESIGN_REFS_DIR_REL, filename);
  if (!fs.existsSync(abs)) return null;
  const buf = fs.readFileSync(abs);
  const detected = detectImageMimeFromBuffer(buf);
  if (!detected) throw new Error('设计稿图片格式损坏或不受支持');
  return { buffer: buf, mimeType: detected.mimeType };
}

function normalizeDeclarativeCanvasAttrs(html: string): string {
  return html.replace(/<canvas\b([^>]*)>/gi, (full, attrs: string) =>
    /\bdata-(?:ff-)?(?:webgl|globe)\b/i.test(attrs)
      ? `<canvas${attrs
          .replace(/\bdata-webgl(?=\s*=|\s|$)/gi, 'data-ff-webgl')
          .replace(/\bdata-globe(?=\s*=|\s|$)/gi, 'data-ff-globe')
          .replace(/\bdata-primary(?=\s*=)/gi, 'data-ff-primary')
          .replace(/\bdata-accent(?=\s*=)/gi, 'data-ff-accent')}>`
      : full
  );
}

export function stripSandboxedPrototypeInjections(rawHtml: string): string {
  return rawHtml
    .replace(/<style\b[^>]*\bid=["']ff-(?:design-tokens-fallback|brand-token-aliases|design-tokens-inline|motion-kit-css|ui-kit-css)["'][^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<script\b[^>]*\bid=["']ff-(?:sandbox-storage-shim|motion-kit-runtime|ui-kit-runtime)["'][^>]*>[\s\S]*?<\/script>\s*/gi, '')
    .replace(/<!--\s*external stylesheet link omitted under sandbox CSP\s*-->\s*/gi, '');
}

export function promoteDesignPrototypeToPublic(workspacePath: string): { promoted: boolean; filesWritten: string[] } {
  const rawProto = readDesignPrototypeHtml(workspacePath);
  if (!rawProto?.trim()) return { promoted: false, filesWritten: [] };

  let html = surgicallyHealAgentPrototype(normalizeDeclarativeCanvasAttrs(stripSandboxedPrototypeInjections(rawProto))).html;
  const styleBlocks: string[] = [];
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>\s*/gi, (_m, css: string) => {
    if (css.trim()) styleBlocks.push(css.trim());
    return '';
  });
  html = html.replace(/<link\b[^>]*href=["'](?:\.\/|\/)?(?:\.pipeline\/)?design-tokens\.css["'][^>]*>\s*/gi, '');

  const classicScriptBlocks: string[] = [];
  const moduleScriptBlocks: string[] = [];
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>\s*/gi, (full, attrs: string, body: string) => {
    if (/\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(attrs) || /\bsrc\s*=\s*["'][^"']+["']/i.test(attrs)) return full;
    const trimmed = body.trim();
    if (!trimmed) return '';
    (/\btype\s*=\s*["']module["']/i.test(attrs) ? moduleScriptBlocks : classicScriptBlocks).push(trimmed);
    return '';
  });

  const lifted = liftInlineStylesToClasses(html);
  html = lifted.html
    .replace(/<base\b[^>]*>\s*/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi, '');
  if (lifted.liftedCss) styleBlocks.push(lifted.liftedCss);

  const hasUiKit = fs.existsSync(path.join(workspacePath, 'public/ui-kit.css')) ||
    /\bdata-ff-(?:icon|accordion|modal-open|drawer-open|close)\b|\bff-(?:btn|card|badge|input|select|table|kpi|empty|kbd|drawer-backdrop|modal-backdrop|toast)\b|ForgeFlowUI/.test(html);

  const headLinks = [
    ...(hasUiKit && !/href=["']\/ui-kit\.css["']/i.test(html) ? ['  <link rel="stylesheet" href="/ui-kit.css">'] : []),
    ...(!/href=["']\/motion-kit\.css["']/i.test(html) ? ['  <link rel="stylesheet" href="/motion-kit.css">'] : []),
    ...(!/href=["']\/styles\.css["']/i.test(html) ? ['  <link rel="stylesheet" href="/styles.css">'] : []),
  ];
  if (headLinks.length) {
    const blk = `${headLinks.join('\n')}\n`;
    html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${blk}</head>`) : /<head(?:\s[^>]*)?>/i.test(html) ? html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${blk}`) : `${blk}${html}`;
  }

  const bodyScripts = [
    ...(hasUiKit && !/src=["']\/ui-kit\.js["']/i.test(html) ? ['  <script type="module" src="/ui-kit.js"></script>'] : []),
    ...(!/src=["']\/motion-kit\.js["']/i.test(html) ? ['  <script type="module" src="/motion-kit.js"></script>'] : []),
    ...(!/src=["']\/app\.js["']/i.test(html) ? ['  <script type="module" src="/app.js"></script>'] : []),
    ...(classicScriptBlocks.length && !/src=["']\/prototype-runtime\.js["']/i.test(html) ? ['  <script defer src="/prototype-runtime.js"></script>'] : []),
    ...(moduleScriptBlocks.length && !/src=["']\/prototype-module\.js["']/i.test(html) ? ['  <script type="module" src="/prototype-module.js"></script>'] : []),
  ];
  if (bodyScripts.length) {
    const blk = `${bodyScripts.join('\n')}\n`;
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${blk}</body>`) : `${html}\n${blk}`;
  }

  const publicDir = path.join(workspacePath, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const filesWritten: string[] = [];
  const writePub = (name: string, content: string) => {
    fs.writeFileSync(path.join(publicDir, name), content, 'utf8');
    filesWritten.push(`public/${name}`);
  };

  writePub('index.html', `${html.trim()}\n`);

  const tokensCss = (readDesignTokensCss(workspacePath) ?? '').trim();
  const cssParts = [
    ...(tokensCss ? [`/* Embedded single-source design tokens (.pipeline/design-tokens.css) */\n${tokensCss}`] : []),
    ...(styleBlocks.length ? [`/* Promoted 1:1 from approved .pipeline/design-prototype.html */\n${styleBlocks.join('\n\n')}`] : []),
  ];
  const mergedCss = (cssParts.length ? `${cssParts.join('\n\n')}\n` : '/* Promoted from approved .pipeline/design-prototype.html */\n')
    .replace(/(^|[\n}])\s*\[data-ff-reveal\]\s*(\{[^}]*opacity\s*:\s*0(?:\.0+)?[^}]*\})/gi, '$1html.ff-motion-ready [data-ff-reveal]:not(.is-revealed):not(.in):not(.is-visible)$2')
    .replace(/\[data-ff-reveal\]:not\(\.in\)(?!:not\(\.is-revealed\))/gi, '[data-ff-reveal]:not(.in):not(.is-revealed)');
  writePub('styles.css', mergedCss);

  writePub('app.js', `import * as MotionKit from './motion-kit.js';
import { mountWebglStage } from './webgl-stage.js';
import { mountInteractiveGlobe } from './globe-3d.js';

if (typeof window !== 'undefined' && !window.ForgeFlowMotion) {
  window.ForgeFlowMotion = { ...MotionKit, mountWebglStage, mountInteractiveGlobe };
}
const bootMotion = () => MotionKit.initMotionKit(document);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootMotion, { once: true });
else bootMotion();
`);

  const fixEmptyCatch = (src: string) =>
    src.replace(/\bcatch\s*(?:\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\))?\s*\{\s*\}/g, (_m, v?: string) => `catch (${v || '_err'}) { console.warn('[prototype]', ${v || '_err'}); }`);

  if (classicScriptBlocks.length) {
    writePub('prototype-runtime.js', `/* Extracted from approved .pipeline/design-prototype.html (CSP compliant) */\n${classicScriptBlocks.map((b) => `(function(){\n${fixEmptyCatch(b)}\n})();`).join('\n\n')}\n`);
  }
  if (moduleScriptBlocks.length) {
    writePub('prototype-module.js', `/* Extracted ESM scripts from approved .pipeline/design-prototype.html */\n${moduleScriptBlocks.map(fixEmptyCatch).join('\n\n')}\n`);
  }
  return { promoted: true, filesWritten };
}

function parseCssCustomPropMap(cssText: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of cssText.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;\n}]+)/g)) {
    if (m[1] && m[2]?.trim()) map[m[1].toLowerCase()] = m[2].trim();
  }
  return map;
}

function extractEditedCssVarsFromPrototypeHtml(rawHtml: string, existingTokensCss?: string | null): string | null {
  const baseline = existingTokensCss ? parseCssCustomPropMap(existingTokensCss) : {};
  const inlineVars: Record<string, string> = {};
  const authorVars: Record<string, string> = {};
  for (const m of rawHtml.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi)) {
    if (/\bid=["'](?:ff-design-tokens-fallback|ff-motion-kit-css)["']/i.test(m[1] ?? '')) continue;
    Object.assign(/\bid=["']ff-design-tokens-inline["']/i.test(m[1] ?? '') ? inlineVars : authorVars, parseCssCustomPropMap(m[2] ?? ''));
  }
  const resolved: string[] = [];
  for (const key of new Set([...Object.keys(inlineVars), ...Object.keys(authorVars)])) {
    const prev = baseline[key], a = authorVars[key], i = inlineVars[key];
    const chosen = a && prev && a !== prev ? a : i && prev && i !== prev ? i : (a ?? i);
    if (chosen) resolved.push(`  ${key}: ${chosen};`);
  }
  return resolved.length ? `:root {\n${resolved.join('\n')}\n}` : null;
}

export function sanitizeImportedFigmaSvg(rawSvg: string): string {
  const trimmed = rawSvg.trim();
  if (!trimmed) throw new Error('导入的 Figma SVG 内容为空');
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_DESIGN_TEXT_BYTES) throw new Error('导入的 Figma SVG 体积超过 4MB 上限');
  const lower = trimmed.toLowerCase();
  const openIdx = lower.indexOf('<svg'), closeIdx = lower.lastIndexOf('</svg>');
  if (openIdx === -1 || closeIdx === -1 || closeIdx <= openIdx) throw new Error('仅支持有效的 SVG 矢量文件（须包含完整的 <svg>…</svg> 标签）');
  return `${trimmed
    .replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:iframe|object|embed|script|foreignObject)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/url\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, 'none')}\n`;
}

const SANDBOX_STORAGE_SHIM_SCRIPT = `<script id="ff-sandbox-storage-shim">(function(){function mk(){var m=Object.create(null);return{get length(){return Object.keys(m).length},key:function(i){return Object.keys(m)[i]||null},getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[String(k)]=String(v)},removeItem:function(k){delete m[String(k)]},clear:function(){m=Object.create(null)}}}try{localStorage.setItem('__ff_sbx__','1');localStorage.removeItem('__ff_sbx__')}catch(_){var l=mk(),s=mk();try{Object.defineProperty(window,'localStorage',{configurable:true,get:function(){return l}})}catch(_2){}try{Object.defineProperty(window,'sessionStorage',{configurable:true,get:function(){return s}})}catch(_3){}}})();</script>`;

const BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS = `:root { --ff-space-section: clamp(56px, 7vw, 88px); --ff-space-card: 24px; --ff-radius: 14px; --ff-radius-inner: 8px; --ff-duration-fast: 140ms; --ff-duration-base: 220ms; --ff-duration-slow: 420ms; --ff-ease: cubic-bezier(0.22, 1, 0.36, 1); --ff-press-scale: 0.97; }`;

function buildBrandTokenAliasCss(tokensCss: string, baseHtml: string): string {
  const combined = `${tokensCss}\n${baseHtml}`;
  const aliasSpecs: [string, RegExp[]][] = [
    ['--ff-color-bg', [/--[a-z0-9-]+-color-bg\s*:\s*([^;}\n]+)/i, /--color-bg\s*:\s*([^;}\n]+)/i, /--bg\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-surface', [/--[a-z0-9-]+-color-surface\s*:\s*([^;}\n]+)/i, /--color-surface\s*:\s*([^;}\n]+)/i, /--surface\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-text', [/--[a-z0-9-]+-color-text\s*:\s*([^;}\n]+)/i, /--color-text\s*:\s*([^;}\n]+)/i, /--text\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-text-muted', [/--[a-z0-9-]+-color-text-muted\s*:\s*([^;}\n]+)/i, /--[a-z0-9-]+-color-muted\s*:\s*([^;}\n]+)/i]],
    ['--ff-color-primary', [/--[a-z0-9-]+-color-primary\s*:\s*([^;}\n]+)/i, /--color-primary\s*:\s*([^;}\n]+)/i, /--primary\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-on-primary', [/--[a-z0-9-]+-color-on-primary\s*:\s*([^;}\n]+)/i, /--[a-z0-9-]+-color-text-inverse\s*:\s*([^;}\n]+)/i]],
    ['--ff-color-accent', [/--[a-z0-9-]+-color-accent\s*:\s*([^;}\n]+)/i, /--color-accent\s*:\s*([^;}\n]+)/i]],
    ['--ff-color-border', [/--[a-z0-9-]+-color-border\s*:\s*([^;}\n]+)/i, /--[a-z0-9-]+-color-hairline\s*:\s*([^;}\n]+)/i]],
  ];
  const aliases: string[] = [];
  for (const [target, patterns] of aliasSpecs) {
    if (new RegExp(`${target}\\s*:`, 'i').test(combined)) continue;
    for (const re of patterns) {
      const m = combined.match(re);
      if (m?.[1]) { aliases.push(`${target}: ${m[1].trim()};`); break; }
    }
  }
  return aliases.length ? `\n<style id="ff-brand-token-aliases">\n@layer ff-kit {\n  :root { ${aliases.join(' ')} }\n}\n</style>` : '';
}

export function prepareSandboxedPrototypeHtml(workspacePath: string, rawHtml: string, options?: { includeStorageShim?: boolean }): string {
  const baseHtml = surgicallyHealAgentPrototype(normalizeDeclarativeCanvasAttrs(stripSandboxedPrototypeInjections(rawHtml))).html;
  const tokensCss = (readDesignTokensCss(workspacePath) ?? '').replace(/<\/style/gi, '<\\/style');
  const usesMotionKit = /\bdata-ff-(?:webgl|globe|3d-stage|3d-card|3d-layer|spotlight|tilt|beam|magnetic|ticker|reveal|marquee|marquee-reverse|tabs|shimmer|text-reveal|blur-in|glow-border|stagger-group|kinetic-text|glare-card|scroll-story|story-step|story-panel|scroll-progress|parallax|grid-bg|aurora-bg|scroll-scale|scroll-media|curtain|text-scrub|svg-draw|dock|dock-item)\b|\bff-(?:bento|bento-card|bento-row-2|ambient-stage|hero-split|3d-stage|3d-stage-seamless|3d-ambient-bg|3d-card-accent|3d-hud|bg-canvas|divider-glow|grain-overlay|blueprint-grid|crosshair|micro-label|content-layer|scroll-story|story-sticky|story-step|glass|surface-hairline|pressable|tabular|img-outline)\b|ForgeFlowMotion/.test(baseHtml);
  const usesUiKit = /\bdata-(?:ff-(?:icon|accordion|modal-open|drawer-open|close|cmdk|copy)|icon)\b|\bff-(?:btn|card|badge|input|select|select-compact|search-field|toolbar|toolbar-group|table|kpi|empty|kbd|drawer-backdrop|modal-backdrop|toast|cmdk|stack|row|between|grid-2|grid-3|container|nav-frosted|icon-box|status-dot|window)\b|\bicon-btn\b|ForgeFlowUI/.test(baseHtml);

  const kitCss = [
    tokensCss ? `<style id="ff-design-tokens-inline">\n${tokensCss}\n</style>` : '',
    buildBrandTokenAliasCss(tokensCss, baseHtml),
    usesUiKit ? `\n<style id="ff-ui-kit-css">\n${buildUiKitCss().replace(/<\/style/gi, '<\\/style')}\n</style>` : '',
    usesMotionKit ? `\n<style id="ff-motion-kit-css">\n${buildMotionKitCss().replace(/<\/style/gi, '<\\/style')}\n</style>` : '',
  ].join('');
  const fallbackBlock = `<style id="ff-design-tokens-fallback">\n@layer ff-kit;\n@layer ff-kit {\n${BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS}\n}\n</style>`;
  const headStart = [fallbackBlock, options?.includeStorageShim === false ? '' : SANDBOX_STORAGE_SHIM_SCRIPT, kitCss].filter(Boolean).join('\n');

  const lifted = liftInlineStylesToClasses(
    baseHtml
      .replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, '<!-- external stylesheet link omitted under sandbox CSP -->')
      .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi, '<!-- prototype meta CSP omitted; sandbox HTTP header is authoritative -->')
  );
  let cleanedHtml = lifted.html;
  if (lifted.liftedCss) {
    const tag = `\n<style id="ff-lifted-inline-styles">\n${lifted.liftedCss.replace(/<\/style/gi, '<\\/style')}\n</style>`;
    cleanedHtml = /<\/head>/i.test(cleanedHtml) ? cleanedHtml.replace(/<\/head>/i, `${tag}\n</head>`) : `${cleanedHtml}${tag}`;
  }

  let outputHtml = /<head(?:\s[^>]*)?>/i.test(cleanedHtml)
    ? cleanedHtml.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${headStart}`)
    : /<html(?:\s[^>]*)?>/i.test(cleanedHtml)
      ? cleanedHtml.replace(/<html(?:\s[^>]*)?>/i, (m) => `${m}\n<head>${headStart}</head>`)
      : `${headStart}\n${cleanedHtml}`;

  const runtimeScripts = [
    ...(usesUiKit ? [`<script id="ff-ui-kit-runtime">\n${buildInlineUiKitBundleJs().replace(/<\/script/gi, '<\\/script')}\n</script>`] : []),
    ...(usesMotionKit ? [`<script id="ff-motion-kit-runtime">\n${buildInlineMotionKitBundleJs().replace(/<\/script/gi, '<\\/script')}\n</script>`] : []),
  ];
  if (runtimeScripts.length) {
    const blk = runtimeScripts.join('\n');
    const bodyMatch = outputHtml.match(/<body\b[^>]*>/i);
    const bodyStart = bodyMatch?.index !== undefined ? bodyMatch.index + bodyMatch[0].length : -1;
    const firstScriptRel = bodyStart >= 0 ? outputHtml.slice(bodyStart).search(/<script\b/i) : -1;
    if (bodyStart >= 0 && firstScriptRel >= 0) {
      outputHtml = `${outputHtml.slice(0, bodyStart + firstScriptRel)}${blk}\n${outputHtml.slice(bodyStart + firstScriptRel)}`;
    } else if (/<\/body>/i.test(outputHtml)) {
      outputHtml = outputHtml.replace(/<\/body>/i, `${blk}\n</body>`);
    } else {
      outputHtml = `${outputHtml}\n${blk}`;
    }
  }
  return outputHtml;
}

export function detectInteractionTopology(requirement: string): InteractionTopologyId {
  const lower = requirement.toLowerCase();
  const order: InteractionTopologyId[] = ['scrollytelling-showcase', 'timeline', 'catalog-gallery', 'reader-split', 'kanban', 'data-ledger'];
  return order.find((id) => INTERACTION_TOPOLOGIES[id].keywords.test(lower)) ?? 'kanban';
}

function hexToRgb(hex: string): [number, number, number] | null {
  const c = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(c)) return [parseInt(c[0]! + c[0]!, 16), parseInt(c[1]! + c[1]!, 16), parseInt(c[2]! + c[2]!, 16)];
  if (/^[0-9a-fA-F]{6}$/.test(c)) return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
  return null;
}

const rgbToHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hslToHex(h: number, s: number, l: number): string {
  const hn = ((h % 360) + 360) % 360, sn = Math.max(0, Math.min(100, s)) / 100, ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn, x = c * (1 - Math.abs(((hn / 60) % 2) - 1)), m = ln - c / 2;
  const [r1, g1, b1] = hn < 60 ? [c, x, 0] : hn < 120 ? [x, c, 0] : hn < 180 ? [0, c, x] : hn < 240 ? [0, x, c] : hn < 300 ? [x, 0, c] : [c, 0, x];
  return rgbToHex((r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = (hexToRgb(hex) ?? [0, 0, 0]).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function computeContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex), l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function computeConcentricInnerRadius(outerRadius: string): string {
  const m = outerRadius.match(/^(\d{1,2})px$/);
  if (!m) return '6px';
  const outer = Number(m[1]);
  return `${Math.max(outer <= 6 ? 2 : 4, outer - (outer <= 6 ? 2 : 4))}px`;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  return h >>> 0;
}

const SEMANTIC_BRAND_PALETTES: readonly [RegExp, string, string][] = [
  [/咖啡|烘焙|茶|巧克力|木作|coffee|cafe|roast|tea|bakery/, '#5c3a21', '#b45309'],
  [/海洋|航海|潜水|海鲜|水务|旅游|航空|ocean|marine|travel|flight/, '#0e4d64', '#c2410c'],
  [/医疗|诊所|心理|药|护理|牙科|康复|clinic|medical|health|care|dental/, '#1b5e5a', '#2563eb'],
  [/森林|植物|园艺|环保|露营|户外|农业|forest|eco|outdoor|camp|farm/, '#23533a', '#a16207'],
  [/红酒|律所|拍卖|珠宝|剧院|博物馆|艺术|wine|legal|luxury|museum|gallery/, '#6b1d2f', '#92400e'],
  [/光伏|能源|电力|工业|制造|物流|重工|solar|energy|industrial|logistics/, '#9a4b08', '#0f766e'],
];

export function synthesizeBespokeTokens(base: DesignTokens, seedText: string, contextText: string, isDark = false): DesignTokens {
  let primary = base.primaryColor;
  let accent = base.accentColor;
  const explicitHex = contextText.match(/#([0-9a-fA-F]{6})\b/);
  if (explicitHex) {
    primary = `#${explicitHex[1]!.toLowerCase()}`;
  } else {
    const sem = SEMANTIC_BRAND_PALETTES.find(([re]) => re.test(contextText.toLowerCase()));
    if (sem && !isDark) {
      [, primary, accent] = sem;
    } else {
      const rgb = hexToRgb(base.primaryColor);
      if (rgb) {
        const seed = hashSeed(seedText);
        const [h0, s0, l0] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
        let h = (((h0 + ((seed % 37) - 18)) % 360) + 360) % 360;
        if (h >= 252 && h <= 296) h = h < 274 ? 236 : 318;
        const s = Math.max(28, Math.min(76, s0 + (((seed >> 6) % 13) - 6)));
        const l = isDark ? Math.max(46, Math.min(62, l0 + (((seed >> 12) % 9) - 4))) : Math.max(22, Math.min(36, l0 + (((seed >> 12) % 9) - 4)));
        primary = hslToHex(h, s, l);
      }
    }
  }

  let onPrimary = isDark ? '#0b0e13' : '#ffffff';
  if (computeContrastRatio(onPrimary, primary) < 4.5) {
    const alt = onPrimary === '#ffffff' ? '#0f172a' : '#ffffff';
    if (computeContrastRatio(alt, primary) >= 4.5) {
      onPrimary = alt;
    } else {
      let [h, s, l] = rgbToHsl(...(hexToRgb(primary) ?? [30, 58, 95]));
      while (l > 16 && computeContrastRatio('#ffffff', hslToHex(h, s, l)) < 4.5) l -= 3;
      primary = hslToHex(h, s, l);
      onPrimary = '#ffffff';
    }
  }
  return { ...base, primaryColor: primary, onPrimaryColor: onPrimary, accentColor: accent, innerBorderRadius: computeConcentricInnerRadius(base.borderRadius) };
}

const CONTRAST_PAIRS: Record<DesignArchetypeId, [DesignArchetypeId, DesignArchetypeId]> = {
  'obsidian-spatial': ['atmospheric-fintech', 'technical-noir'],
  'atmospheric-fintech': ['obsidian-spatial', 'swiss-precision'],
  'swiss-precision': ['technical-noir', 'calm-utility'],
  'editorial-paper': ['organic-craft', 'swiss-precision'],
  'technical-noir': ['obsidian-spatial', 'swiss-precision'],
  'organic-craft': ['editorial-paper', 'neo-brutalist-studio'],
  'calm-utility': ['atmospheric-fintech', 'swiss-precision'],
  'neo-brutalist-studio': ['obsidian-spatial', 'editorial-paper'],
};

export function selectDesignCandidates(requirement: string, projectName = ''): DesignDirectionCandidate[] {
  const lower = `${projectName} ${requirement}`.toLowerCase();
  const isShowcase = /官网|落地页|发布页|品牌|展示|炫酷|惊艳|动画|动效|3d|landing|showcase|hero/.test(lower);
  const scored = Object.values(ARCHETYPE_LIBRARY).map((arch) => {
    const hits = lower.match(new RegExp(arch.keywords.source, 'gi'))?.length ?? 0;
    const bonus = isShowcase ? (arch.id === 'obsidian-spatial' || arch.id === 'atmospheric-fintech' ? 8 : arch.id === 'swiss-precision' ? -6 : 0) : 0;
    return { arch, score: hits * 12 + bonus };
  }).sort((a, b) => b.score - a.score);

  const primary = scored[0]!.score > 0 ? scored[0]!.arch : ARCHETYPE_LIBRARY['calm-utility'];
  const [alt1, alt2] = CONTRAST_PAIRS[primary.id];
  return [primary, ARCHETYPE_LIBRARY[alt1], ARCHETYPE_LIBRARY[alt2]].map((arch, idx) => {
    const tokens = synthesizeBespokeTokens(arch.tokens, `${projectName}:${requirement}:${arch.id}`, requirement, arch.id === 'technical-noir' || arch.id === 'obsidian-spatial');
    return {
      id: arch.id, name: arch.name, tagline: arch.tagline, tokens, antiPatterns: [...arch.antiPatterns],
      rationale: idx === 0 ? `最贴合当前业务领域的推荐视觉方向：${tokens.styleTone}` : `差异化备选方向 ${idx}：${tokens.styleTone}`,
    };
  });
}

export function scanExistingProjectStyle(workspacePath: string): ExistingStyleProfile {
  const uiLibraries: string[] = [];
  const cssFrameworks: string[] = [];
  const styleFiles: string[] = [];
  const cssVariables = new Set<string>();
  const rootDesignMd = readFileIfExists(path.join(workspacePath, ROOT_DESIGN_MD_REL))?.trim() || null;

  try {
    const pkgRaw = readFileIfExists(path.join(workspacePath, 'package.json'));
    if (pkgRaw) {
      const pkg = JSON.parse(pkgRaw) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      for (const [k, label] of [
        ['antd', 'Ant Design'], ['@mui/material', 'Material UI'], ['@chakra-ui/react', 'Chakra UI'],
        ['@radix-ui/react-dialog', 'Radix UI / shadcn'], ['element-plus', 'Element Plus'], ['naive-ui', 'Naive UI'],
        ['ant-design-vue', 'Ant Design Vue'], ['vuetify', 'Vuetify'], ['primevue', 'PrimeVue'],
        ['@headlessui/vue', 'Headless UI'], ['@headlessui/react', 'Headless UI'], ['lucide-vue-next', 'Lucide Icons'],
        ['lucide-react', 'Lucide Icons'], ['nativewind', 'NativeWind'], ['react-native-paper', 'React Native Paper'],
      ] as const) {
        if (deps[k] && !uiLibraries.includes(label)) uiLibraries.push(label);
      }
      if (deps.tailwindcss || deps['@tailwindcss/vite'] || deps['@tailwindcss/postcss']) cssFrameworks.push('Tailwind CSS');
      if (deps.sass || deps['node-sass']) cssFrameworks.push('Sass/SCSS');
      if (deps.less) cssFrameworks.push('Less');
      if (deps['styled-components'] || deps['@emotion/react']) cssFrameworks.push('CSS-in-JS');
    }
  } catch { /* ignore */ }

  for (const cfg of ['tailwind.config.js', 'tailwind.config.ts', 'tailwind.config.mjs', 'tailwind.config.cjs']) {
    if (fs.existsSync(path.join(workspacePath, cfg))) {
      styleFiles.push(cfg);
      if (!cssFrameworks.includes('Tailwind CSS')) cssFrameworks.push('Tailwind CSS');
    }
  }

  const ignored = new Set(['node_modules', '.git', 'dist', 'build', '.pipeline']);
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || styleFiles.length >= 16 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (ignored.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (/\.(?:css|scss|less)$/i.test(e.name)) {
        styleFiles.push(path.relative(workspacePath, abs));
        try {
          for (const m of fs.readFileSync(abs, 'utf8').slice(0, 12_000).matchAll(/(--[a-zA-Z0-9_-]{2,40})\s*:\s*([^;\n]{1,48})/g)) {
            if (cssVariables.size < 16) cssVariables.add(`${m[1]}: ${m[2]!.trim()}`);
          }
        } catch { /* ignore */ }
      }
    }
  };
  for (const d of ['src', 'web/src', 'app', 'styles', 'client/src', 'frontend/src']) walk(path.join(workspacePath, d), 0);

  const parts = [
    ...(rootDesignMd ? ['已检测到仓库既有 DESIGN.md 规范'] : []),
    ...(cssFrameworks.length ? [`样式方案：${cssFrameworks.join(' / ')}`] : []),
    ...(uiLibraries.length ? [`已有组件库：${uiLibraries.join(' / ')}`] : []),
    ...(styleFiles.length ? [`样式文件：${styleFiles.slice(0, 4).join(', ')}`] : []),
    ...(cssVariables.size ? [`已提取 ${cssVariables.size} 个主题 CSS 变量`] : []),
  ];
  return {
    uiLibraries, cssFrameworks, styleFiles: styleFiles.slice(0, 12), cssVariablesSample: [...cssVariables],
    hasExistingDesignMd: Boolean(rootDesignMd), existingDesignMdSnippet: rootDesignMd ? rootDesignMd.slice(0, 1200) : null,
    summary: parts.length
      ? `存量项目保持现有视觉风格（${parts.join('；')}），严禁推翻既有设计系统或引入冲突的新 UI 库。`
      : '存量项目保持现有视觉与布局风格，不生成新设计稿，新增页面/组件需与现有页面保持一致。',
  };
}

export function resolveEffectiveDesignMode(params: {
  requestedMode: DesignMode; isBrownfield: boolean; targetType: TargetType; hasImportedRefs: boolean; hasImportedNotes: boolean;
}): EffectiveDesignMode {
  const { requestedMode, isBrownfield, targetType, hasImportedRefs, hasImportedNotes } = params;
  if (requestedMode === 'imported' || hasImportedRefs) return 'imported';
  if (requestedMode === 'preserve-existing') return 'preserve-existing';
  if (requestedMode === 'generate') return targetType === 'api' ? 'none' : 'generate';
  if (isBrownfield) return hasImportedNotes ? 'imported' : 'preserve-existing';
  return targetType === 'api' ? 'none' : 'generate';
}

export function mergeCustomTokens(base: DesignTokens, rawInput?: string | null): DesignTokens {
  const raw = rawInput?.trim();
  if (!raw) return base;
  const ov: Partial<DesignTokens> = {};

  if (!raw.startsWith('{') && /--[a-zA-Z0-9_-]+\s*:/.test(raw)) {
    const cssMap: Record<string, string> = {};
    for (const m of raw.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/--([a-zA-Z0-9_-]+)\s*:\s*([^;}]+)/g)) {
      const v = m[2]!.replace(/\s+/g, ' ').trim().replace(/,\s*$/, '');
      if (v) cssMap[m[1]!.toLowerCase()] = v;
    }
    const pick = (...keys: string[]) => {
      for (const k of keys) if (cssMap[k] || cssMap[`ff-${k}`]) return cssMap[k] || cssMap[`ff-${k}`];
      for (const k of keys) {
        const hit = Object.entries(cssMap).find(([ck]) => !(k === 'primary' && ck.endsWith('-on-primary')) && ck.endsWith(`-${k}`));
        if (hit) return hit[1];
      }
      return undefined;
    };
    ov.primaryColor = pick('color-primary', 'primary', 'brand');
    ov.onPrimaryColor = pick('color-on-primary', 'on-primary');
    ov.accentColor = pick('color-accent', 'accent', 'secondary');
    ov.backgroundColor = pick('color-bg', 'bg', 'background', 'canvas');
    ov.surfaceColor = pick('color-surface', 'surface', 'card');
    ov.borderColor = pick('color-border', 'border');
    ov.textColor = pick('color-text', 'text', 'foreground');
    ov.mutedTextColor = pick('color-text-muted', 'text-muted', 'muted', 'muted-foreground');
    ov.borderRadius = pick('radius', 'border-radius');
    ov.innerBorderRadius = pick('radius-inner', 'inner-radius');
    ov.shadowStyle = pick('shadow', 'shadow-card');
    ov.fontFamily = pick('font-body', 'font-sans');
    ov.headingFontFamily = pick('font-heading');
  } else {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const flat: Record<string, string> = {};
        const walk = (obj: Record<string, unknown>, prefix: string) => {
          for (const [k, v] of Object.entries(obj)) {
            if (k.startsWith('$')) continue;
            const pk = prefix ? `${prefix}.${k}`.toLowerCase() : k.toLowerCase();
            const leaf = typeof v === 'string' ? v.trim()
              : v && typeof v === 'object' ? (typeof (v as Record<string, unknown>).$value === 'string' ? ((v as Record<string, unknown>).$value as string).trim() : typeof (v as Record<string, unknown>).value === 'string' ? ((v as Record<string, unknown>).value as string).trim() : '')
              : '';
            if (leaf && leaf.length <= 160) flat[pk] = leaf;
            else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, pk);
          }
        };
        walk(parsed, '');
        const find = (...pats: string[]) => {
          for (const p of pats) if (flat[p.toLowerCase()]) return flat[p.toLowerCase()];
          for (const p of pats) { const h = Object.entries(flat).find(([k]) => k.endsWith(`.${p.toLowerCase()}`)); if (h) return h[1]; }
          return undefined;
        };
        ov.primaryColor = find('primaryColor', 'color.primary', 'primary', 'brand');
        ov.onPrimaryColor = find('onPrimaryColor', 'color.onPrimary', 'onPrimary');
        ov.accentColor = find('accentColor', 'color.accent', 'accent', 'secondary');
        ov.surfaceColor = find('surfaceColor', 'color.surface', 'surface', 'card');
        ov.backgroundColor = find('backgroundColor', 'color.background', 'color.bg', 'background', 'bg');
        ov.borderColor = find('borderColor', 'color.border', 'border');
        ov.textColor = find('textColor', 'color.text', 'text', 'foreground');
        ov.mutedTextColor = find('mutedTextColor', 'color.textMuted', 'color.muted', 'textMuted', 'muted');
        ov.borderRadius = find('borderRadius', 'radius.outer', 'radius.base', 'radius.md', 'radius');
        ov.innerBorderRadius = find('innerBorderRadius', 'radius.inner');
        ov.shadowStyle = find('shadowStyle', 'shadow.base', 'shadow');
        ov.fontFamily = find('fontFamily', 'font.body', 'typography.body');
        ov.headingFontFamily = find('headingFontFamily', 'font.heading', 'typography.heading');
        ov.layoutGrammar = find('layoutGrammar');
        ov.styleTone = find('styleTone');
      }
    } catch { return base; }
  }

  const merged: DesignTokens = {
    primaryColor: ov.primaryColor || base.primaryColor,
    onPrimaryColor: ov.onPrimaryColor || base.onPrimaryColor,
    accentColor: ov.accentColor || base.accentColor,
    surfaceColor: ov.surfaceColor || base.surfaceColor,
    backgroundColor: ov.backgroundColor || base.backgroundColor,
    borderColor: ov.borderColor || base.borderColor,
    textColor: ov.textColor || base.textColor,
    mutedTextColor: ov.mutedTextColor || base.mutedTextColor,
    borderRadius: ov.borderRadius || base.borderRadius,
    innerBorderRadius: ov.innerBorderRadius || computeConcentricInnerRadius(ov.borderRadius || base.borderRadius),
    shadowStyle: ov.shadowStyle || base.shadowStyle,
    fontFamily: ov.fontFamily || base.fontFamily,
    headingFontFamily: ov.headingFontFamily || base.headingFontFamily,
    layoutGrammar: ov.layoutGrammar || base.layoutGrammar,
    styleTone: ov.styleTone || base.styleTone,
  };
  if (!ov.onPrimaryColor && hexToRgb(merged.primaryColor)) {
    merged.onPrimaryColor = computeContrastRatio('#ffffff', merged.primaryColor) >= 4.5 ? '#ffffff' : '#0f172a';
  }
  return merged;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const escapeXml = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function buildDefaultPages(projectName: string, targetType: TargetType): DesignPageSpec[] {
  return targetType === 'mobile'
    ? [
        { route: '/(tabs)/index', name: `${projectName} 主列表页`, purpose: '核心记录列表、快速新增入口与下拉刷新同步状态', keyComponents: ['SafeAreaView', 'SearchBar', 'RecordCardList', 'PrimaryFAB', 'OfflineBanner'], states: ['ready', 'empty', 'loading', 'error'] },
        { route: '/create', name: '新建 / 编辑表单页', purpose: '强参数校验表单提交（必填与长度边界提示）', keyComponents: ['FormInput', 'ValidationErrorBanner', 'SubmitButton'], states: ['ready', 'loading', 'error'] },
      ]
    : [
        { route: '/', name: `${projectName} 主工作台`, purpose: '总览关键指标、核心业务列表与快速创建交互', keyComponents: ['TopHeader', 'MetricStrip', 'QuickCreateForm', 'DataListTable', 'StatusBadge'], states: ['ready', 'empty', 'loading', 'error'] },
        { route: '/items/:id', name: '详情与状态流转抽屉', purpose: '查看完整字段、修改状态与操作审计留痕', keyComponents: ['DetailDrawer', 'StatusTransitionBar', 'AuditTimeline'], states: ['ready', 'loading', 'error'] },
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

export function buildDesignTokensCss(tokens: DesignTokens, directionName: string, motion?: MotionProfile): string {
  const m = motion ?? MOTION_PRESETS['crisp-snappy'];
  const onPrimary = tokens.onPrimaryColor ?? (hexToRgb(tokens.primaryColor) && computeContrastRatio('#ffffff', tokens.primaryColor) >= 4.5 ? '#ffffff' : '#0f172a');
  const innerRadius = tokens.innerBorderRadius ?? computeConcentricInnerRadius(tokens.borderRadius);
  return `/* Auto-generated by ForgeFlow Design System (${directionName} · ${m.name}) */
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
  :root { --ff-duration-fast: 0ms; --ff-duration-base: 0ms; --ff-duration-slow: 0ms; --ff-stagger-ms: 0ms; --ff-press-scale: 1; }
}
`;
}

export function buildDesignMarkdown(spec: DesignSpec, projectName: string): string {
  const activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0];
  const lines = [
    `# DESIGN.md — ${projectName}`, '',
    '> 此文件是项目的前端视觉与交互契约（Design Contract）。所有 AI Coding Agent 与工程师在编写或修改 UI 前必须遵守此规范。', '',
    '## 1. 设计模式与方向',
    `- **生效模式**: \`${spec.mode}\`（${spec.summary}）`,
  ];
  if (spec.mode === 'imported') {
    lines.push(`- **参考图用途**: \`${spec.referenceKind}\`（${spec.referenceKind === 'style-moodboard' ? '风格情绪板：提取配色、字体与留白密度，布局按新需求重构' : '精确设计稿：严格对齐参考图的布局层级、组件结构与配色'}）`);
    if (spec.references.length) lines.push(`- **参考图清单**: ${spec.references.map((r) => `\`${r.filename}\` (${r.label})`).join(', ')}`);
  } else if (spec.mode === 'preserve-existing' && spec.existingStyle) {
    lines.push(`- **既有样式框架**: ${spec.existingStyle.cssFrameworks.join(', ') || '沿用现有样式'}`, `- **既有组件库**: ${spec.existingStyle.uiLibraries.join(', ') || '沿用现有组件'}`, '- **核心铁律**: 严禁推翻存量项目视觉风格、严禁引入冲突的新 UI 组件库。');
  } else if (activeDir) {
    const topo = INTERACTION_TOPOLOGIES[spec.topology ?? 'kanban'];
    lines.push(`- **选定美学方向**: **${activeDir.name}** — ${activeDir.tagline}`, `- **业务交互拓扑**: **${topo.name}**（\`${topo.id}\` — ${topo.description}）`, `- **布局语法**: ${spec.tokens.layoutGrammar}`, `- **风格基调**: ${spec.tokens.styleTone}`);
  }
  if (spec.customPrototypeImported) lines.push('- **用户自定义交互原型**: `.pipeline/design-prototype.html`（S4 前端实现必须严格以此为准）');
  if (spec.customFigmaSvgImported) lines.push('- **用户自定义 Figma 矢量稿**: `.pipeline/design-figma.svg`（请严格参考其版式与组件结构）');
  if (spec.designNotes) lines.push('', '## 2. 项目补充设计说明', spec.designNotes);
  if (spec.visualDna) lines.push('', '## 2.5 多模态 VLM 提取的参考图视觉 DNA', spec.visualDna);

  lines.push(
    '', '## 3. Design Tokens（物理同源于 `.pipeline/design-tokens.css`）',
    `- \`--ff-color-primary\`: \`${spec.tokens.primaryColor}\``, `- \`--ff-color-accent\`: \`${spec.tokens.accentColor}\``,
    `- \`--ff-color-bg\`: \`${spec.tokens.backgroundColor}\``, `- \`--ff-color-surface\`: \`${spec.tokens.surfaceColor}\``,
    `- \`--ff-color-border\`: \`${spec.tokens.borderColor}\``, `- \`--ff-color-text\`: \`${spec.tokens.textColor}\``,
    `- \`--ff-color-text-muted\`: \`${spec.tokens.mutedTextColor}\``, `- \`--ff-radius\`: \`${spec.tokens.borderRadius}\``,
    `- \`--ff-shadow\`: \`${spec.tokens.shadowStyle}\``, `- \`--ff-font-heading\`: \`${spec.tokens.headingFontFamily}\``,
    `- \`--ff-font-body\`: \`${spec.tokens.fontFamily}\``, '',
    '## 4. 反 AI 味铁律（Anti-Slop Guardrails）',
    ...spec.antiSlopRules.map((r) => `- ${r}`),
    ...(activeDir?.antiPatterns.map((p) => `- [方向禁用] ${p}`) ?? []),
  );
  if (spec.aestheticElements?.length) {
    lines.push('', '## 5. 按模块组合的美学原语', ...spec.aestheticElements.map((el) => `- **[${el.scopeLabel}] ${el.name}** (\`${el.id}\`): ${el.description}。适用边界：${el.usageRule}`));
  }
  if (spec.motionProfile) {
    lines.push('', `## 6. 动效与微交互规范（${spec.motionProfile.name}）`,
      `- **时长阶梯**: fast=\`${spec.motionProfile.durationFast}\` / base=\`${spec.motionProfile.durationBase}\` / slow=\`${spec.motionProfile.durationSlow}\``,
      `- **缓动曲线**: \`${spec.motionProfile.easing}\` · **列表级联步进**: \`${spec.motionProfile.staggerMs}ms\` · **按钮按压缩放**: \`${spec.motionProfile.pressScale}\``,
      ...spec.motionProfile.rules.map((r) => `- ${r}`));
  }
  if (spec.pages.length) {
    lines.push('', '## 7. 页面信息架构与四态要求', ...spec.pages.map((p) => `- **${p.name}** (\`${p.route}\`): ${p.purpose} — 必须覆盖状态：${p.states.join(' / ')}`));
  }
  return `${lines.join('\n')}\n`;
}

function deriveCleanHeroSubtitle(projectName: string, requirement: string): string {
  const cleaned = requirement.replace(/(?:就一个页面即可|不要后端服务|无需后端|无后端|纯\s*web\s*页面即可|纯前端|数据可以\s*mock|主要是官网的风格|但注意性能问题)[，,。；;\s]*/gi, '').trim();
  if (cleaned.length >= 14 && cleaned.length <= 96 && !/mock|后端|单页/i.test(cleaned)) return escapeHtml(cleaned);
  const lower = `${projectName}\n${requirement}`.toLowerCase();
  if (/虚拟币|加密|行情|链上|web3|crypto|defi|swap/.test(lower)) return escapeHtml(`${projectName} · 毫秒级链上流动性聚合、透明储备证明与低滑点多链资产交互终端`);
  if (/支付|跨境|金融|结算|fintech|payment/.test(lower)) return escapeHtml(`${projectName} · 面向全球企业的实时多币种清结算、透明费率演算与合规风控引擎`);
  if (/ai|智能体|开发者|云|agent|devtools/.test(lower)) return escapeHtml(`${projectName} · 低延迟智能编排、全链路可观测遥测与开箱即用的生产级工程底座`);
  return escapeHtml(`${projectName} · 首屏即达核心业务价值，支持实时检索、状态流转与平滑交互反馈`);
}

export function buildInteractivePrototypeHtml(params: {
  projectName: string; requirement: string; spec: DesignSpec;
  directionOverride?: DesignDirectionCandidate | null; topologyOverride?: InteractionTopologyId | null;
}): string {
  const { projectName, requirement, spec, directionOverride, topologyOverride } = params;
  const activeDir = directionOverride ?? spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;
  const tokens = directionOverride?.tokens ?? spec.tokens ?? activeDir?.tokens;
  const archetypeId = activeDir?.id ?? 'calm-utility';
  const topology: InteractionTopologyId = topologyOverride ?? spec.topology ?? detectInteractionTopology(requirement);
  const topoMeta = INTERACTION_TOPOLOGIES[topology];

  const safeHex = (v: string | undefined, fb: string) => (v && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fb);
  const safeCssColor = (v: string | undefined, fb: string) => (v && /^(?:#[0-9a-fA-F]{3,8}|rgba?\([^;{}<>]+\)|hsla?\([^;{}<>]+\)|color-mix\([^;{}<>]+\))$/.test(v.trim()) ? v.trim() : fb);
  const primary = safeHex(tokens.primaryColor, '#1e3a5f');
  const onPrimary = safeHex(tokens.onPrimaryColor, computeContrastRatio('#ffffff', primary) >= 4.5 ? '#ffffff' : '#0f172a');
  const accent = safeHex(tokens.accentColor, '#0d9488');
  const bg = safeHex(tokens.backgroundColor, '#f6f6f4');
  const isDark = archetypeId === 'technical-noir' || archetypeId === 'obsidian-spatial' || (hexToRgb(bg) ? relativeLuminance(bg) < 0.25 : false);
  const surface = safeCssColor(tokens.surfaceColor, isDark ? '#0f141e' : '#ffffff');
  const border = safeCssColor(tokens.borderColor, isDark ? 'rgba(255, 255, 255, 0.1)' : '#e2e2dd');
  const text = safeHex(tokens.textColor, isDark ? '#f4f8ff' : '#18181b');
  const muted = safeHex(tokens.mutedTextColor, isDark ? '#9aa7bd' : '#52525b');
  const radius = /^\d{1,2}px$/.test(tokens.borderRadius) ? tokens.borderRadius : '12px';
  const innerRadius = tokens.innerBorderRadius && /^\d{1,2}px$/.test(tokens.innerBorderRadius) ? tokens.innerBorderRadius : computeConcentricInnerRadius(radius);
  const bw = archetypeId === 'neo-brutalist-studio' ? '2px' : '1px';
  const elSet = new Set((spec.aestheticElements ?? []).map((e) => e.id));
  const useHairline = archetypeId === 'swiss-precision' || elSet.has('tabular-hairline-grid');
  const useEditorial = archetypeId === 'editorial-paper' || elSet.has('editorial-reading-rhythm');
  const useBeacons = archetypeId === 'technical-noir' || elSet.has('status-beacon-badges');
  const useBento = archetypeId === 'organic-craft' || elSet.has('asymmetric-bento-focus');
  const useOffset = archetypeId === 'neo-brutalist-studio' || elSet.has('offset-hard-frame');
  const cardRim = isDark ? 'box-shadow:inset 0 1px 0 rgba(255,255,255,0.06),var(--ff-shadow);' : 'box-shadow:var(--ff-shadow);';

  const safeName = escapeHtml(projectName);
  const safeReq = deriveCleanHeroSubtitle(projectName, requirement);
  const safeDirName = escapeHtml(activeDir?.name ?? '定制设计方向');
  const safeTopoName = escapeHtml(topoMeta.name);
  const safeTone = escapeHtml(tokens.styleTone);
  const domainText = `${projectName}\n${requirement}`;
  const sampleRecordsJson = JSON.stringify(buildDomainSampleRecords(domainText).map((r, i) => ({
    ...r, lane: i === 0 ? 'todo' : i === 1 ? 'doing' : 'done', slot: i === 0 ? '09:30' : i === 1 ? '14:00' : '16:30',
  }))).replace(/</g, '\\u003c');

  const filterBar = `<div class="toolbar"><div class="filter-pills" role="tablist" aria-label="状态筛选"><button type="button" class="pill active" data-lane="all">全部</button><button type="button" class="pill" data-lane="todo">待处理</button><button type="button" class="pill" data-lane="doing">进行中</button><button type="button" class="pill" data-lane="done">已完成</button></div><input id="search-input" class="search-box" type="search" placeholder="按 / 检索条目..." aria-label="检索业务条目" /></div>`;
  const createCard = `<section class="card"><h3 class="section-title">快速录入</h3><p class="meta-note">${safeReq}</p><form id="proto-form"><label class="form-label" for="title-input">业务标题（1–120 字符）</label><input id="title-input" class="input" placeholder="输入真实业务记录标题..." maxlength="120" /><button type="submit" class="btn-primary">提交记录</button></form></section>`;
  const isCrypto = /虚拟币|加密|行情|链上|全球|跨境|web3|crypto|defi|globe/i.test(domainText);

  const showcaseHtml = `<section class="ff-hero-split"${isCrypto ? '' : ' style="position:relative;isolation:isolate;overflow:hidden"'}>
    ${isCrypto ? '' : `<div class="ff-3d-ambient-bg" aria-hidden="true"><canvas data-ff-webgl="beams" data-ff-mode="ambient" data-ff-intensity="0.78" data-ff-primary="${primary}" data-ff-accent="${accent}" style="width:100%;height:100%;display:block"></canvas></div>`}
    <div class="ff-stack ff-content-layer" style="--ff-gap:16px">
      <div class="showcase-eyebrow"><i data-ff-icon="sparkles"></i> ${safeDirName}</div>
      <h1 class="showcase-headline" style="margin:0;text-align:left">${safeName}</h1>
      <p class="showcase-sub" style="margin:0;text-align:left">${safeReq}</p>
      <div class="lens-switcher" data-ff-tabs role="tablist" aria-label="交互视角切换" style="width:max-content;margin:4px 0">
        <button type="button" class="pill active" data-lens="0" data-ff-stage-trigger>${isCrypto ? '全球节点' : '核心能力'}</button>
        <button type="button" class="pill" data-lens="1" data-ff-stage-trigger>${isCrypto ? '安全架构' : '架构设计'}</button>
        <button type="button" class="pill" data-lens="2" data-ff-stage-trigger>${isCrypto ? '实时遥测' : '性能指标'}</button>
      </div>
      <div id="lens-caption" class="meta-note">点击上方维度切换视角 · 点击下方条目打开详情抽屉</div>
    </div>
    ${isCrypto
      ? `<div id="kinetic-stage" class="ff-3d-stage-seamless"><canvas data-ff-globe data-ff-primary="${primary}" data-ff-accent="${accent}" style="width:100%;height:320px;display:block"></canvas></div>`
      : `<div id="kinetic-stage" class="ff-content-layer" data-ff-3d-stage><div class="card" style="margin:0"><div class="ff-between" style="margin-bottom:12px"><span class="ff-micro-label"><span class="ff-status-dot"></span> LIVE WORKSPACE</span><span class="ff-micro-label ff-tabular">${primary}</span></div><svg width="100%" height="148" viewBox="0 0 320 148" aria-hidden="true" data-ff-svg-draw><path d="M8 124 C56 116, 82 88, 128 92 C174 96, 206 44, 254 52 C282 56, 300 28, 314 22" fill="none" stroke="var(--ff-color-primary)" stroke-width="2.4" stroke-linecap="round"/><path d="M8 134 C68 128, 118 112, 164 114 C210 116, 256 78, 314 66" fill="none" stroke="var(--ff-color-accent)" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.65"/></svg></div></div>`}
  </section>
  <section class="card" style="margin-top:18px" data-ff-spotlight data-ff-glow-border>
    <div class="ff-between" style="margin-bottom:10px"><h3 class="section-title" style="margin:0"><i data-ff-icon="chart"></i> 核心动态列表（点击任意条目滑出详情抽屉）</h3>${filterBar}</div>
    <div id="state-container"></div>
  </section>
  <form id="proto-form" style="display:none"><input id="title-input" /></form>`;

  const metricsHtml = useBento
    ? `<section class="bento-hero"><div class="bento-spot"><div class="kpi-label">${safeTopoName}</div><h2 class="bento-title">${safeName}</h2><p class="meta-note" style="margin-top:6px">${safeReq}</p></div><div class="bento-side"><div class="kpi-label">实时记录数</div><div class="kpi-val" id="kpi-total" style="font-size:34px">3</div><div class="meta-note" style="margin-top:6px">专属色签 ${primary} · 按 / 检索</div></div></section>`
    : `<section class="metrics"><div class="metric-cell"><div class="kpi-label">业务记录</div><div class="kpi-val" id="kpi-total">3</div></div><div class="metric-cell"><div class="kpi-label">项目专属色签</div><div class="kpi-val kpi-mono">${primary} · ${accent}</div></div><div class="metric-cell"><div class="kpi-label">交互拓扑</div><div class="kpi-val kpi-mono">${safeTopoName}</div></div></section>`;

  const mainBodyHtml = topology === 'scrollytelling-showcase' ? showcaseHtml
    : archetypeId === 'technical-noir'
      ? `<div class="noir-frame"><aside class="cmd-rail"><div class="rail-head"><span class="beacon"></span><span>LIVE · ${escapeHtml(topology.toUpperCase())}</span></div><div class="rail-nav"><div class="rail-item active">主工作台</div><div class="rail-item">实时流</div><div class="rail-item">审计规则</div></div><div class="rail-kbd">按 / 快速检索 · Esc 关抽屉</div></aside><div class="noir-main">${metricsHtml}${filterBar}<main class="layout ${topology === 'kanban' || topology === 'catalog-gallery' ? 'stack-layout' : ''}">${createCard}<section class="card"><h3 class="section-title">${safeTopoName}（点击条目滑出详情抽屉）</h3><div id="state-container"></div></section></main></div></div>`
      : archetypeId === 'editorial-paper' || topology === 'reader-split'
        ? `<header class="masthead"><div class="masthead-kicker">${safeDirName} · ${safeTopoName}</div><h1 class="masthead-title">${safeName}</h1><p class="masthead-deck">${safeReq}</p></header>${filterBar}<main class="layout editorial-layout"><section class="card reading-col"><h3 class="section-title">${safeTopoName}（点击条目展开阅读抽屉）</h3><div id="state-container"></div></section>${createCard}</main>`
        : `${metricsHtml}${filterBar}<main class="layout ${topology === 'kanban' || topology === 'catalog-gallery' ? 'stack-layout' : ''}">${createCard}<section class="card"><h3 class="section-title">${safeTopoName}（点击条目滑出详情抽屉）</h3><div id="state-container"></div></section></main>`;

  const pagesHtml = spec.pages.map((p) => `<div class="page-chip"><div class="page-route">${escapeHtml(p.route)}</div><div class="page-name">${escapeHtml(p.name)}</div><div class="page-desc">${escapeHtml(p.purpose)}</div></div>`).join('');
  const cleanFont = (f: string) => f.replace(/[<>]/g, '').replace(/,\s*$/, '') || 'Inter, system-ui, sans-serif';

  return `<!doctype html>
<html lang="zh-CN" data-topology="${escapeHtml(topology)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — ${safeDirName}</title>
  <style>
    :root {
      --ff-color-primary:${primary};--ff-color-on-primary:${onPrimary};--ff-color-accent:${accent};--ff-color-bg:${bg};
      --ff-color-surface:${surface};--ff-color-border:${border};--ff-color-text:${text};--ff-color-text-muted:${muted};
      --ff-radius:${radius};--ff-radius-inner:${innerRadius};--ff-space-section:clamp(56px,7vw,88px);--ff-space-card:20px;
      --ff-shadow:${tokens.shadowStyle.replace(/[<>]/g, '')};--ff-shadow-card:${tokens.shadowStyle.replace(/[<>]/g, '')};
      --ff-font-body:${cleanFont(tokens.fontFamily)};--ff-font-sans:${cleanFont(tokens.fontFamily)};--ff-font-heading:${cleanFont(tokens.headingFontFamily)};
      --ff-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
      --ff-duration-fast:${spec.motionProfile?.durationFast ?? '120ms'};--ff-duration-base:${spec.motionProfile?.durationBase ?? '180ms'};
      --ff-duration-slow:${spec.motionProfile?.durationSlow ?? '260ms'};--ff-ease:${spec.motionProfile?.easing ?? 'cubic-bezier(0.2,0,0,1)'};
      --ff-stagger-ms:${spec.motionProfile?.staggerMs ?? 35}ms;--ff-press-scale:${spec.motionProfile?.pressScale ?? '0.97'};
    }
    @keyframes ff-fade-up{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
    @keyframes ff-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; } }
    *{box-sizing:border-box}
    body{margin:0;font-family:var(--ff-font-body);background-color:var(--ff-color-bg);color:var(--ff-color-text);line-height:${useEditorial ? '1.65' : '1.55'};-webkit-font-smoothing:antialiased}
    h1,h2,h3,.brand-title{font-family:var(--ff-font-heading);letter-spacing:-0.02em}
    .shell{max-width:1100px;width:100%;margin:0 auto;padding:18px}
    .topbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:var(--ff-color-surface);border:${bw} solid var(--ff-color-border);border-radius:var(--ff-radius);${cardRim}margin-bottom:14px}
    .brand{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
    .swatch{width:11px;height:11px;border-radius:${useHairline ? '2px' : '999px'};background:var(--ff-color-primary);flex-shrink:0}
    .brand-title{font-weight:700;font-size:16px}
    .dir-pill{font-size:11px;padding:2px 8px;border-radius:var(--ff-radius-inner);border:1px solid var(--ff-color-border);color:var(--ff-color-text-muted);font-family:var(--ff-font-mono)}
    .state-bar,.filter-pills{display:flex;flex-wrap:wrap;gap:6px}
    .state-btn,.pill{border:${bw} solid var(--ff-color-border);background:transparent;color:var(--ff-color-text-muted);padding:5px 10px;border-radius:var(--ff-radius-inner);font-size:12px;cursor:pointer;font-weight:600;transition:transform var(--ff-duration-fast) var(--ff-ease),background-color var(--ff-duration-fast) var(--ff-ease),color var(--ff-duration-fast) var(--ff-ease)}
    .state-btn:active,.pill:active{transform:scale(var(--ff-press-scale))}
    .state-btn:focus-visible,.pill:focus-visible,.btn-primary:focus-visible,.input:focus-visible,.search-box:focus-visible{outline:2px solid var(--ff-color-primary);outline-offset:2px}
    .state-btn.active,.pill.active{background:var(--ff-color-primary);color:var(--ff-color-on-primary);border-color:var(--ff-color-primary)}
    .toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
    .search-box{min-width:200px;padding:6px 11px;border-radius:var(--ff-radius-inner);border:${bw} solid var(--ff-color-border);background:var(--ff-color-surface);color:var(--ff-color-text);font-size:12px;outline:none}
    .noir-frame{display:grid;grid-template-columns:168px 1fr;gap:14px}
    .cmd-rail,.card,.bento-spot,.bento-side,.page-chip{background:var(--ff-color-surface);border:${bw} solid var(--ff-color-border);border-radius:var(--ff-radius);${cardRim}padding:16px}
    .cmd-rail{display:flex;flex-direction:column;justify-content:space-between;gap:12px;padding:14px}
    .rail-head{display:flex;align-items:center;gap:8px;font-family:var(--ff-font-mono);font-size:11px;color:var(--ff-color-primary);font-weight:700}
    .beacon{width:7px;height:7px;border-radius:999px;background:var(--ff-color-primary)}
    .rail-nav{display:flex;flex-direction:column;gap:4px}.rail-item{padding:7px 10px;border-radius:var(--ff-radius-inner);font-size:12px;color:var(--ff-color-text-muted)}.rail-item.active{background:rgba(16,185,129,.14);color:var(--ff-color-text);font-weight:600}
    .rail-kbd{font-family:var(--ff-font-mono);font-size:10px;color:var(--ff-color-text-muted);border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);padding:5px 8px;text-align:center}
    .masthead{padding:16px 4px 18px;border-bottom:1px solid var(--ff-color-border);margin-bottom:14px}.masthead-kicker,.showcase-eyebrow{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--ff-color-primary);font-weight:700}.masthead-title{font-size:30px;margin:6px 0 8px;line-height:1.15}.masthead-deck{font-size:14px;color:var(--ff-color-text-muted);max-width:65ch;margin:0}
    .bento-hero{display:grid;grid-template-columns:1.65fr 1fr;gap:12px;margin-bottom:14px}.bento-title{margin:6px 0 0;font-size:22px}
    .showcase-headline{font-size:clamp(2rem,4.5vw,3.1rem);line-height:1.08;letter-spacing:-0.03em;max-width:18ch}.showcase-sub{font-size:15px;color:var(--ff-color-text-muted);max-width:56ch}
    .lens-switcher{display:inline-flex;gap:6px;padding:4px;border-radius:999px;border:1px solid var(--ff-color-border);background:var(--ff-color-surface)}.lens-switcher .pill{border:0;border-radius:999px;padding:6px 14px}
    .metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:${useHairline ? '0' : '12px'};margin-bottom:14px;${useHairline ? 'border:1px solid var(--ff-color-border);background:var(--ff-color-surface);' : ''}}
    .metric-cell{background:var(--ff-color-surface);border:${useHairline ? '0' : `${bw} solid var(--ff-color-border)`};${useHairline ? 'border-right:1px solid var(--ff-color-border);' : `border-radius:var(--ff-radius);${cardRim}`}padding:13px 15px}.metric-cell:last-child{border-right:0}
    .kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--ff-color-text-muted)}.kpi-val{font-size:22px;font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums}.kpi-mono{font-size:13px;padding-top:6px;font-family:var(--ff-font-mono)}
    .layout{display:grid;grid-template-columns:1fr 1.85fr;gap:14px}.stack-layout{grid-template-columns:1fr}.editorial-layout{grid-template-columns:1.7fr 1fr}
    .section-title{margin:0 0 6px;font-size:15px;font-weight:700}.meta-note{font-size:12px;color:var(--ff-color-text-muted);margin:0}.form-label{display:block;font-size:12px;font-weight:600;margin:12px 0 6px;color:var(--ff-color-text-muted)}
    .input{width:100%;padding:9px 12px;border-radius:var(--ff-radius-inner);border:${bw} solid var(--ff-color-border);font-size:14px;outline:none;margin-bottom:10px;background:var(--ff-color-bg);color:var(--ff-color-text)}.input:focus{border-color:var(--ff-color-primary)}
    .btn-primary{width:100%;padding:10px 14px;border:${bw} solid var(--ff-color-primary);border-radius:var(--ff-radius-inner);background:var(--ff-color-primary);color:var(--ff-color-on-primary);font-weight:600;font-size:14px;cursor:pointer;${useOffset ? 'box-shadow:3px 3px 0 #18181b;' : ''}transition:transform var(--ff-duration-fast) var(--ff-ease),opacity var(--ff-duration-fast) var(--ff-ease)}
    .btn-primary:hover{opacity:.94}.btn-primary:active{transform:${useOffset ? 'translate(2px,2px)' : 'scale(var(--ff-press-scale))'}}
    .list{display:flex;flex-direction:column;gap:8px;margin-top:12px}.kanban-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}
    .kanban-col{border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);padding:10px;background:var(--ff-color-bg)}.kanban-head{font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ff-color-text-muted);margin-bottom:8px;display:flex;justify-content:space-between}
    .gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;margin-top:12px}
    .timeline-list{position:relative;padding-left:20px;border-left:2px solid var(--ff-color-border);display:flex;flex-direction:column;gap:10px;margin-top:12px}
    .timeline-node{position:relative}.timeline-node::before{content:'';position:absolute;left:-25px;top:14px;width:8px;height:8px;border-radius:999px;background:var(--ff-color-primary);border:2px solid var(--ff-color-surface)}
    .ledger-table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}.ledger-table th{text-align:left;font-size:11px;text-transform:uppercase;color:var(--ff-color-text-muted);padding:8px 10px;border-bottom:1px solid var(--ff-color-border)}.ledger-table td{padding:10px;border-bottom:1px solid var(--ff-color-border);font-variant-numeric:tabular-nums}.ledger-row{cursor:pointer}.ledger-row:hover{background:var(--ff-color-bg)}
    .item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border-radius:var(--ff-radius-inner);cursor:pointer;border:1px solid var(--ff-color-border);background:var(--ff-color-surface);animation:ff-fade-up var(--ff-duration-base) var(--ff-ease) both;transition:transform var(--ff-duration-fast) var(--ff-ease),border-color var(--ff-duration-fast) var(--ff-ease)}
    .item:hover{border-color:var(--ff-color-primary);transform:translateY(-1px)}.item-title{font-size:14px;font-weight:600}.item-meta{font-size:12px;color:var(--ff-color-text-muted);font-variant-numeric:tabular-nums;margin-top:2px}
    .badge{display:inline-flex;align-items:center;gap:6px;font-size:11px;padding:2px 9px;border-radius:var(--ff-radius-inner);border:1px solid var(--ff-color-border);color:var(--ff-color-accent);font-weight:600;white-space:nowrap}.badge-dot{width:6px;height:6px;border-radius:999px;background:var(--ff-color-accent)}
    .banner-err{padding:12px;border-radius:var(--ff-radius-inner);background:${isDark ? 'rgba(220,38,38,.16)' : '#fef2f2'};color:${isDark ? '#fca5a5' : '#991b1b'};border:1px solid ${isDark ? 'rgba(248,113,113,.4)' : '#fecaca'};font-size:13px}
    .empty-box{padding:28px 16px;text-align:center;color:var(--ff-color-text-muted);border:1px dashed var(--ff-color-border);border-radius:var(--ff-radius-inner);font-size:13px}
    .skeleton{height:52px;border-radius:var(--ff-radius-inner);background:linear-gradient(90deg,${isDark ? 'rgba(255,255,255,.04) 25%,rgba(255,255,255,.1) 50%,rgba(255,255,255,.04) 75%' : 'rgba(24,24,27,.05) 25%,rgba(24,24,27,.11) 50%,rgba(24,24,27,.05) 75%'});background-size:200% 100%;animation:ff-shimmer 1.4s linear infinite}
    .pages-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:14px}.page-chip{padding:12px}.page-route{font-family:var(--ff-font-mono);font-size:11px;color:var(--ff-color-primary)}.page-name{font-weight:600;font-size:13px;margin-top:2px}.page-desc{font-size:12px;color:var(--ff-color-text-muted);margin-top:4px}
    .drawer-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.36);opacity:0;pointer-events:none;transition:opacity var(--ff-duration-base) var(--ff-ease)}.drawer-backdrop.open{opacity:1;pointer-events:auto}
    .drawer{position:fixed;top:12px;right:12px;bottom:12px;width:min(360px,calc(100vw - 24px));background:var(--ff-color-surface);border:${bw} solid var(--ff-color-border);border-radius:var(--ff-radius);box-shadow:0 18px 40px rgba(0,0,0,.18);padding:18px;transform:translateX(110%);transition:transform var(--ff-duration-slow) var(--ff-ease);display:flex;flex-direction:column;gap:12px}.drawer-backdrop.open .drawer{transform:translateX(0)}
    .drawer-close{align-self:flex-end;border:1px solid var(--ff-color-border);background:transparent;color:var(--ff-color-text-muted);border-radius:var(--ff-radius-inner);padding:4px 10px;cursor:pointer;font-size:12px}
    .toast{position:fixed;bottom:16px;right:16px;padding:9px 14px;background:var(--ff-color-primary);color:var(--ff-color-on-primary);border-radius:var(--ff-radius-inner);font-size:12px;font-weight:600;opacity:0;transform:translateY(10px);pointer-events:none;transition:opacity var(--ff-duration-base) var(--ff-ease),transform var(--ff-duration-base) var(--ff-ease)}.toast.show{opacity:1;transform:translateY(0)}
    @media(max-width:760px){.layout,.editorial-layout,.noir-frame,.bento-hero,.metrics,.kanban-grid{grid-template-columns:1fr}.shell{padding:12px}.search-box{min-width:0;width:100%}}
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div>
        <div class="brand"><span class="swatch"></span><span class="brand-title">${safeName}</span><span class="dir-pill">${safeDirName}</span><span class="dir-pill">${safeTopoName}</span></div>
        <p class="meta-note" style="margin-top:4px">${safeTone}</p>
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
      <div class="kpi-label">详情抽屉</div>
      <h3 id="drawer-title" class="section-title" style="font-size:18px"></h3>
      <p id="drawer-meta" class="meta-note"></p>
      <div id="drawer-badge"></div>
      <button id="drawer-advance" type="button" class="btn-primary" style="margin-top:6px">推进流转状态 →</button>
      <p class="meta-note" style="margin-top:6px;line-height:1.65">同心圆角（外 ${radius} / 内 ${innerRadius}）与 WCAG AA 对比度已物理锁定至 design-tokens.css。</p>
    </aside>
  </div>
  <div id="proto-toast" class="toast" role="status" aria-live="polite"></div>
  <script>
    const items=${sampleRecordsJson},topology=${JSON.stringify(topology)},showBeaconDot=${useBeacons ? 'true' : 'false'};
    let currentState='ready',filterLane='all',searchQuery='',activeItem=null,toastTimer=null;
    const $=id=>document.getElementById(id),container=$('state-container'),totalEl=$('kpi-total'),backdrop=$('drawer-backdrop'),searchInput=$('search-input');
    const mk=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e};
    const mkBadge=tag=>{const s=mk('span','badge');if(showBeaconDot)s.appendChild(mk('span','badge-dot'));s.appendChild(document.createTextNode(tag));return s};
    const notify=msg=>{const t=$('proto-toast');t.textContent=msg;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),2000)};
    const openDrawer=it=>{activeItem=it;$('drawer-title').textContent=it.title;$('drawer-meta').textContent=it.meta+' · 时段 '+(it.slot||'即时');const b=$('drawer-badge');b.replaceChildren(mkBadge(it.tag));backdrop.classList.add('open');backdrop.setAttribute('aria-hidden','false')};
    const closeDrawer=()=>{backdrop.classList.remove('open');backdrop.setAttribute('aria-hidden','true')};
    const mkCard=(it,idx,col)=>{const d=mk('div','item');d.dataset.idx=String(idx);if(col){d.style.flexDirection='column';d.style.alignItems='flex-start'}const left=mk('div');left.append(mk('div','item-title',it.title),mk('div','item-meta',it.meta));if(col)d.append(mkBadge(it.tag),left);else d.append(left,mkBadge(it.tag));d.addEventListener('click',()=>openDrawer(it));return d};
    function render(){
      if(totalEl)totalEl.textContent=String(items.length);
      if(currentState==='loading'){const l=mk('div','list');l.append(mk('div','skeleton'),mk('div','skeleton'),mk('div','skeleton'));container.replaceChildren(l);return}
      if(currentState==='error'){container.replaceChildren(mk('div','banner-err','服务连接超时（模拟报错态），输入内容已保留，请点击正常态恢复。'));return}
      const vis=items.map((it,idx)=>({it,idx})).filter(r=>(filterLane==='all'||r.it.lane===filterLane)&&(!searchQuery||r.it.title.toLowerCase().includes(searchQuery)));
      if(currentState==='empty'||!vis.length){container.replaceChildren(mk('div','empty-box','当前筛选条件下暂无记录，可在表单区录入新业务数据。'));return}
      if(topology==='kanban'){
        const g=mk('div','kanban-grid');
        [['todo','待处理'],['doing','进行中'],['done','已完成']].forEach(([k,lbl])=>{
          const col=mk('div','kanban-col'),rows=vis.filter(r=>r.it.lane===k),h=mk('div','kanban-head'),l=mk('div','list');
          h.append(mk('span','',lbl),mk('span','',String(rows.length)));l.style.marginTop='0';
          if(rows.length)rows.forEach(r=>l.appendChild(mkCard(r.it,r.idx,false)));else l.appendChild(mk('div','meta-note','空泳道'));
          col.append(h,l);g.appendChild(col);
        });
        container.replaceChildren(g);
      }else if(topology==='timeline'){
        const tl=mk('div','timeline-list');
        vis.forEach(r=>{const n=mk('div','timeline-node'),t=mk('div','meta-note',r.it.slot||'10:00');t.style.marginBottom='4px';n.append(t,mkCard(r.it,r.idx,false));tl.appendChild(n)});
        container.replaceChildren(tl);
      }else if(topology==='catalog-gallery'){
        const g=mk('div','gallery-grid');vis.forEach(r=>g.appendChild(mkCard(r.it,r.idx,true)));container.replaceChildren(g);
      }else if(topology==='data-ledger'){
        const tbl=mk('table','ledger-table'),th=mk('thead'),tr=mk('tr'),tb=mk('tbody');
        ['业务标题','指标 / 金额','状态'].forEach(c=>tr.appendChild(mk('th','',c)));th.appendChild(tr);
        vis.forEach(r=>{const row=mk('tr','ledger-row'),c1=mk('td','',r.it.title),c2=mk('td','',r.it.meta),c3=mk('td');c1.style.fontWeight='600';c3.appendChild(mkBadge(r.it.tag));row.append(c1,c2,c3);row.addEventListener('click',()=>openDrawer(r.it));tb.appendChild(row)});
        tbl.append(th,tb);container.replaceChildren(tbl);
      }else{
        const l=mk('div','list');vis.forEach(r=>l.appendChild(mkCard(r.it,r.idx,false)));container.replaceChildren(l);
      }
    }
    $('drawer-close').addEventListener('click',closeDrawer);
    $('drawer-advance').addEventListener('click',()=>{if(!activeItem)return;activeItem.lane=activeItem.lane==='todo'?'doing':'done';activeItem.tag=activeItem.lane==='doing'?'进行中':'已完成';openDrawer(activeItem);render();notify('状态已推进为：'+activeItem.tag)});
    backdrop.addEventListener('click',e=>{if(e.target===backdrop)closeDrawer()});
    document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();if(e.key==='/'&&document.activeElement!==searchInput&&document.activeElement?.tagName!=='INPUT'){e.preventDefault();searchInput?.focus()}});
    searchInput?.addEventListener('input',()=>{searchQuery=(searchInput.value||'').trim().toLowerCase();render()});
    document.querySelectorAll('.pill[data-lane]').forEach(p=>p.addEventListener('click',()=>{filterLane=p.getAttribute('data-lane')||'all';document.querySelectorAll('.pill[data-lane]').forEach(b=>b.classList.remove('active'));p.classList.add('active');render()}));
    document.querySelectorAll('.state-btn').forEach(b=>b.addEventListener('click',()=>{currentState=b.getAttribute('data-state')||'ready';document.querySelectorAll('.state-btn').forEach(x=>x.classList.remove('active'));b.classList.add('active');render()}));
    $('proto-form').addEventListener('submit',e=>{e.preventDefault();const inp=$('title-input'),v=(inp.value||'').trim();if(!v)return;items.unshift({title:v,tag:'新建',meta:'刚刚录入',lane:'todo',slot:'刚刚'});inp.value='';currentState='ready';filterLane='all';document.querySelectorAll('.state-btn').forEach(b=>b.classList.toggle('active',b.getAttribute('data-state')==='ready'));document.querySelectorAll('.pill[data-lane]').forEach(b=>b.classList.toggle('active',b.getAttribute('data-lane')==='all'));render();notify('已录入新业务记录')});
    const lensTexts=['克制留白与大字重视觉锚点，让核心价值第一眼直达用户','精密几何比例与同心圆角细节，遵循 60fps GPU 合成物理曲线','全状态无障碍反馈与响应式视口自适应，兼顾叙事美感与真实交互'];
    document.querySelectorAll('[data-lens]').forEach(b=>b.addEventListener('click',()=>{const i=Number(b.getAttribute('data-lens')||'0');document.querySelectorAll('[data-lens]').forEach(x=>x.classList.remove('active'));b.classList.add('active');const c=$('lens-caption');if(c)c.textContent=lensTexts[i]||lensTexts[0]}));
    render();
  </script>
</body>
</html>
`;
}

function truncateSvgText(raw: string, maxUnits = 34): string {
  let units = 0, out = '';
  for (const ch of raw.replace(/\s+/g, ' ').trim()) {
    units += ch.charCodeAt(0) > 255 ? 1.85 : 1;
    if (units > maxUnits) return `${out}…`;
    out += ch;
  }
  return out;
}

function parseCubicBezierArray(easing: string): [number, number, number, number] {
  const m = easing.match(/cubic-bezier\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*\)/i);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : [0.2, 0, 0, 1];
}

function extractPrototypeCopyForFigma(html: string | null | undefined, projectName: string, requirement: string) {
  const fallbackRecords = buildDomainSampleRecords(requirement);
  if (!html || html.length < 60) {
    return { headline: projectName, subheadline: requirement.slice(0, 140), ctaLabel: '新建记录', navItems: ['总览工作台', '业务流转', '审计留痕'], records: fallbackRecords };
  }
  const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/\s+/g, ' ').trim();
  const h1 = plain(html.match(/<h1[^>]*>([\s\S]{1,220}?)<\/h1>/i)?.[1] ?? '');
  const h2s = [...html.matchAll(/<h[23][^>]*>([\s\S]{1,180}?)<\/h[23]>/gi)].map((m) => plain(m[1] ?? '')).filter((t) => t.length >= 2 && t.length <= 80);
  const ps = [...html.matchAll(/<p[^>]*>([\s\S]{1,280}?)<\/p>/gi)].map((m) => plain(m[1] ?? '')).filter((t) => t.length >= 6);
  const btns = [...html.matchAll(/<button[^>]*>([\s\S]{1,90}?)<\/button>/gi)].map((m) => plain(m[1] ?? '')).filter((t) => t.length >= 2 && t.length <= 24 && !/^(?:全部|Ready|Empty|Loading|Error|关闭|✕|×)$/i.test(t));
  return {
    headline: h1 || h2s[0] || projectName,
    subheadline: ps[0] || requirement.slice(0, 140),
    ctaLabel: btns.find((b) => /提交|创建|新建|预约|开始|探索|体验|保存|发布|立即/i.test(b)) ?? btns[0] ?? '立即操作',
    navItems: btns.length >= 2 ? btns.slice(0, 4) : ['主工作台', '核心视图', '状态流转'],
    records: h2s.length >= 3 ? h2s.slice(0, 3).map((title, i) => ({ title, tag: fallbackRecords[i]?.tag ?? 'ACTIVE', meta: fallbackRecords[i]?.meta ?? `#0${i + 1}` })) : fallbackRecords,
  };
}

export function buildFigmaVariablesJson(spec: DesignSpec, projectName: string): string {
  const activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0];
  const t = spec.tokens;
  const m = spec.motionProfile ?? MOTION_PRESETS['crisp-snappy'];
  const onPrimary = t.onPrimaryColor ?? (hexToRgb(t.primaryColor) && computeContrastRatio('#ffffff', t.primaryColor) >= 4.5 ? '#ffffff' : '#0f172a');
  const innerRadius = t.innerBorderRadius ?? computeConcentricInnerRadius(t.borderRadius);
  const cTok = (val: string, desc: string, scopes: string[]) => ({ $type: 'color', $value: val, $description: desc, $extensions: { 'com.figma': { scopes } } });
  const rTok = (val: string, desc: string) => ({ $type: 'dimension', $value: val, $description: desc, $extensions: { 'com.figma': { scopes: ['CORNER_RADIUS'] } } });
  return `${JSON.stringify({
    $schema: 'https://tr.designtokens.org/format/',
    $metadata: {
      generator: 'ForgeFlow Design System', projectName, mode: spec.mode, directionId: spec.selectedDirectionId,
      directionName: activeDir?.name ?? 'Custom Bespoke Direction', topology: spec.topology, generatedAt: spec.generatedAt,
      figmaImportGuide: '可直接导入 Figma Variables / Tokens Studio for Figma；配合 design-figma.svg 拖入 Figma 画布即可获得完整分层矢量画板。',
    },
    color: {
      primary: cTok(t.primaryColor, 'Brand / Primary interactive action color (10% accent budget)', ['ALL_FILLS', 'STROKE_COLOR']),
      onPrimary: cTok(onPrimary, 'Accessible foreground text/icon on primary fill (WCAG AA >= 4.5:1)', ['TEXT_FILL', 'SHAPE_FILL']),
      accent: cTok(t.accentColor, 'Secondary semantic highlight / status beacon color', ['ALL_FILLS', 'STROKE_COLOR']),
      background: cTok(t.backgroundColor, 'Primary page canvas background (60% neutral budget)', ['FRAME_FILL', 'SHAPE_FILL']),
      surface: cTok(t.surfaceColor, 'Elevated card / panel / drawer surface (30% structural budget)', ['FRAME_FILL', 'SHAPE_FILL']),
      border: cTok(t.borderColor, 'Hairline structural divider & container stroke', ['STROKE_COLOR']),
      text: cTok(t.textColor, 'Primary reading & heading text color', ['TEXT_FILL']),
      textMuted: cTok(t.mutedTextColor, 'Secondary metadata, caption & helper text color', ['TEXT_FILL']),
    },
    radius: { outer: rTok(t.borderRadius, 'Outer card / modal corner radius (--ff-radius)'), inner: rTok(innerRadius, 'Concentric inner control radius (--ff-radius-inner)') },
    typography: {
      heading: { $type: 'fontFamily', $value: t.headingFontFamily, $description: 'Display & section heading font stack (--ff-font-heading)' },
      body: { $type: 'fontFamily', $value: t.fontFamily, $description: 'Body UI & tabular data font stack (--ff-font-body)' },
    },
    motion: {
      durationFast: { $type: 'duration', $value: m.durationFast, $description: 'Micro-interaction hover / press duration' },
      durationBase: { $type: 'duration', $value: m.durationBase, $description: 'Standard surface / drawer transition duration' },
      durationSlow: { $type: 'duration', $value: m.durationSlow, $description: 'Focal stage / layout choreography duration' },
      easing: { $type: 'cubicBezier', $value: parseCubicBezierArray(m.easing), $description: `${m.name} (${m.easing})` },
    },
  }, null, 2)}\n`;
}

export function buildFigmaExportSvg(params: {
  projectName: string; requirement: string; spec: DesignSpec; prototypeHtml?: string | null;
  directionOverride?: DesignDirectionCandidate | null; topologyOverride?: InteractionTopologyId | null;
}): string {
  const { projectName, requirement, spec, prototypeHtml, directionOverride, topologyOverride } = params;
  const activeDir = directionOverride ?? spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;
  const tokens = directionOverride?.tokens ?? spec.tokens ?? activeDir?.tokens;
  const topology: InteractionTopologyId = topologyOverride ?? spec.topology ?? detectInteractionTopology(requirement);
  const topoMeta = INTERACTION_TOPOLOGIES[topology];
  const hex = (v: string | undefined, fb: string) => (v && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fb);
  const primary = hex(tokens.primaryColor, '#1e3a5f');
  const onPrimary = hex(tokens.onPrimaryColor, computeContrastRatio('#ffffff', primary) >= 4.5 ? '#ffffff' : '#0f172a');
  const accent = hex(tokens.accentColor, '#0d9488'), bg = hex(tokens.backgroundColor, '#f6f6f4');
  const surface = hex(tokens.surfaceColor, '#ffffff'), border = hex(tokens.borderColor, '#e2e2dd');
  const text = hex(tokens.textColor, '#18181b'), muted = hex(tokens.mutedTextColor, '#52525b');
  const outerR = Math.min(28, Math.max(0, Number.parseInt(tokens.borderRadius, 10) || 10));
  const innerR = Math.min(22, Math.max(0, Number.parseInt(tokens.innerBorderRadius ?? computeConcentricInnerRadius(`${outerR}px`), 10) || 6));
  const fH = escapeXml(tokens.headingFontFamily.replace(/"/g, "'")), fB = escapeXml(tokens.fontFamily.replace(/"/g, "'")), fM = 'ui-monospace, SFMono-Regular, Menlo, monospace';
  const copy = extractPrototypeCopyForFigma(prototypeHtml, projectName, requirement);
  const T = (s: string, n: number) => escapeXml(truncateSvgText(s, n));
  const rect = (x: number, y: number, w: number, h: number, fill: string, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`;
  const txt = (x: number, y: number, fill: string, font: string, size: number, body: string, extra = '') => `<text x="${x}" y="${y}" fill="${fill}" font-family="${font}" font-size="${size}" ${extra}>${body}</text>`;

  const swatches = [
    ['Primary', '--ff-color-primary', primary, `AA ${computeContrastRatio(onPrimary, primary).toFixed(1)}:1`],
    ['OnPrimary', '--ff-color-on-primary', onPrimary, 'On Primary'],
    ['Accent', '--ff-color-accent', accent, '10% Accent'],
    ['Background', '--ff-color-bg', bg, '60% Canvas'],
    ['Surface', '--ff-color-surface', surface, '30% Surface'],
    ['Border', '--ff-color-border', border, '1px Hairline'],
    ['Text', '--ff-color-text', text, `AA ${computeContrastRatio(text, surface).toFixed(1)}:1`],
    ['TextMuted', '--ff-color-text-muted', muted, 'Metadata'],
  ].map(([id, lbl, hx, note], i) => {
    const sx = 68 + (i % 2) * 228, sy = 216 + Math.floor(i / 2) * 94;
    return `<g id="Token_Color_${id}">${rect(sx, sy, 212, 80, surface, `rx="${innerR}" stroke="${border}"`)}${rect(sx + 12, sy + 14, 52, 52, hx!, `rx="${Math.max(4, innerR - 2)}" stroke="${border}"`)}${txt(sx + 76, sy + 32, text, fM, 11, escapeXml(lbl!), 'font-weight="600"')}${txt(sx + 76, sy + 50, text, fM, 12, escapeXml(hx!.toUpperCase()), 'font-weight="700"')}${txt(sx + 76, sy + 66, muted, fB, 10, escapeXml(note!))}</g>`;
  }).join('\n');

  const pagesSvg = (spec.pages.length ? spec.pages : buildDefaultPages(projectName, spec.targetType)).slice(0, 3).map((p, i) => {
    const py = 782 + i * 62;
    return `<g id="IA_Page_${i + 1}">${rect(68, py, 444, 52, bg, `rx="${innerR}" stroke="${border}"`)}${txt(84, py + 22, primary, fM, 11, T(p.route, 18), 'font-weight="700"')}${txt(196, py + 22, text, fH, 12, T(p.name, 20), 'font-weight="700"')}${txt(84, py + 40, muted, fB, 11, T(p.purpose, 36))}</g>`;
  }).join('\n');

  const dx = 580, dy = 72, isNoir = (activeDir?.id ?? spec.selectedDirectionId) === 'technical-noir';
  const cx = isNoir ? dx + 228 : dx + 48, cw = isNoir ? 1164 : 1344;
  const safeTopo = T(topoMeta.name, 22), safeCta = T(copy.ctaLabel, 12), safeHead = T(copy.headline, 28), safeSub = T(copy.subheadline, 58);

  const kpiSvg = `<g id="Desktop_KPI_Metrics">${[
    ['核心业务条目', String(copy.records.length), '实时同步'],
    ['主色 / 强调色', primary.toUpperCase(), `Accent ${accent.toUpperCase()}`],
    ['交互拓扑契约', safeTopo, `${outerR}px / ${innerR}px 同心圆角`],
  ].map(([lbl, val, sub], i) => {
    const w = Math.floor((cw - 32) / 3), x = cx + i * (w + 16);
    return `<g id="KPI_Card_${i + 1}">${rect(x, dy + 96, w, 96, surface, `rx="${outerR}" stroke="${border}"`)}${txt(x + 20, dy + 124, muted, fM, 11, escapeXml(lbl!), 'font-weight="600"')}${txt(x + 20, dy + 156, text, fH, 22, val!, 'font-weight="700"')}${txt(x + 20, dy + 178, muted, fB, 11, escapeXml(sub!))}</g>`;
  }).join('')}</g>`;

  const desktopStage = topology === 'scrollytelling-showcase'
    ? `<g id="Desktop_Showcase_Hero">${txt(dx + 720, dy + 138, primary, fM, 12, `${T(activeDir?.name ?? 'Custom', 24)} · NARRATIVE STAGE`, 'text-anchor="middle" font-weight="700"')}${txt(dx + 720, dy + 190, text, fH, 42, safeHead, 'text-anchor="middle" font-weight="700"')}${txt(dx + 720, dy + 226, muted, fB, 15, safeSub, 'text-anchor="middle"')}<g id="Showcase_Focal_Stage">${rect(dx + 280, dy + 256, 880, 296, surface, `rx="${outerR}" stroke="${border}"`)}<circle cx="${dx + 720}" cy="${dy + 404}" r="108" fill="none" stroke="${border}" stroke-width="1.5"/><circle cx="${dx + 720}" cy="${dy + 404}" r="68" fill="none" stroke="${primary}" stroke-width="2.5" stroke-dasharray="220 48"/><circle cx="${dx + 720}" cy="${dy + 404}" r="22" fill="${primary}"/>${rect(dx + 644, dy + 498, 152, 36, primary, 'rx="18"')}${txt(dx + 720, dy + 521, onPrimary, fB, 13, safeCta, 'text-anchor="middle" font-weight="700"')}</g><g id="Showcase_Story_Chapters">${copy.records.slice(0, 3).map((rec, i) => {
        const w = Math.floor((cw - 32) / 3), x = cx + i * (w + 16);
        return `<g id="Story_Chapter_${i + 1}">${rect(x, dy + 584, w, 260, surface, `rx="${outerR}" stroke="${border}"`)}${rect(x + 22, dy + 608, 72, 24, bg, `rx="${innerR}" stroke="${border}"`)}${txt(x + 58, dy + 624, accent, fM, 11, T(rec.tag, 10), 'text-anchor="middle" font-weight="700"')}${txt(x + 22, dy + 668, text, fH, 17, T(rec.title, 22), 'font-weight="700"')}${txt(x + 22, dy + 822, muted, fM, 12, T(rec.meta, 16))}</g>`;
      }).join('')}</g></g>`
    : topology === 'kanban'
      ? `${kpiSvg}<g id="Desktop_Kanban_Board">${[['Todo', 'TODO · 待处理', copy.records[0]], ['Doing', 'IN PROGRESS · 进行中', copy.records[1] ?? copy.records[0]], ['Done', 'DONE · 已完成', copy.records[2] ?? copy.records[0]]].map(([id, ttl, rec], i) => {
          const w = Math.floor((cw - 32) / 3), lx = cx + i * (w + 16), r = rec as { title: string; tag: string; meta: string };
          return `<g id="Kanban_Lane_${id}">${rect(lx, dy + 216, w, 648, surface, `rx="${outerR}" stroke="${border}"`)}${txt(lx + 20, dy + 248, muted, fM, 12, ttl as string, 'font-weight="700"')}<g id="Kanban_Card_${i + 1}">${rect(lx + 16, dy + 268, w - 32, 136, bg, `rx="${innerR}" stroke="${border}"`)}${txt(lx + 32, dy + 300, text, fH, 15, T(r.title, 22), 'font-weight="700"')}${txt(lx + 32, dy + 378, accent, fM, 11, T(r.tag, 10), 'font-weight="600"')}${txt(lx + w - 36, dy + 378, muted, fM, 12, T(r.meta, 12), 'text-anchor="end"')}</g></g>`;
        }).join('')}</g>`
      : `${kpiSvg}<g id="Desktop_Workspace_Split"><g id="Desktop_Quick_Form_Card">${rect(cx, dy + 216, Math.floor(cw * 0.33), 648, surface, `rx="${outerR}" stroke="${border}"`)}${txt(cx + 24, dy + 254, text, fH, 17, topology === 'reader-split' ? `目录流 (${copy.records.length})` : '快速录入', 'font-weight="700"')}${rect(cx + 24, dy + 336, Math.floor(cw * 0.33) - 48, 42, bg, `rx="${innerR}" stroke="${border}"`)}${rect(cx + 24, dy + 400, Math.floor(cw * 0.33) - 48, 44, primary, `rx="${innerR}"`)}${txt(cx + Math.floor(cw * 0.165), dy + 427, onPrimary, fB, 14, safeCta, 'text-anchor="middle" font-weight="700"')}</g><g id="Desktop_Primary_Data_Stage">${(() => {
          const lx = cx + Math.floor(cw * 0.33) + 20, lw = cw - Math.floor(cw * 0.33) - 20;
          return `${rect(lx, dy + 216, lw, 648, surface, `rx="${outerR}" stroke="${border}"`)}${txt(lx + 24, dy + 254, text, fH, 17, safeTopo, 'font-weight="700"')}${copy.records.slice(0, 3).map((r, i) => {
            const ry = dy + 288 + i * 114;
            return `<g id="Stage_Record_Row_${i + 1}">${rect(lx + 24, ry, lw - 48, 96, bg, `rx="${innerR}" stroke="${border}"`)}${txt(lx + 44, ry + 40, text, fH, 15, T(r.title, 34), 'font-weight="700"')}${txt(lx + 44, ry + 68, muted, fM, 12, T(r.meta, 20))}${txt(lx + lw - 94, ry + 52, accent, fM, 11, T(r.tag, 10), 'text-anchor="middle" font-weight="700"')}</g>`;
          }).join('')}`;
        })()}</g></g>`;

  const mx = 2060, my = 72;
  const mobileCards = copy.records.slice(0, 3).map((r, i) => {
    const cy = my + 282 + i * 134;
    return `<g id="Mobile_Card_${i + 1}">${rect(mx + 20, cy, 350, 118, surface, `rx="${innerR}" stroke="${border}"`)}${txt(mx + 36, cy + 36, text, fH, 14, T(r.title, 21), 'font-weight="700"')}${txt(mx + 36, cy + 62, muted, fM, 12, T(r.meta, 18))}${rect(mx + 36, cy + 78, 84, 24, bg, `rx="${Math.max(4, innerR - 2)}" stroke="${border}"`)}${txt(mx + 78, cy + 94, accent, fM, 11, T(r.tag, 10), 'text-anchor="middle" font-weight="700"')}</g>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="2500" height="1040" viewBox="0 0 2500 1040">
  <title>${T(projectName, 26)} — ForgeFlow Figma Editable Artboards</title>
  ${rect(0, 0, 2500, 1040, '#e5e7eb', 'id="Figma_Canvas_Backdrop"')}
  <g id="Artboard_1_Design_System_Tokens">
    ${txt(40, 52, '#374151', fM, 13, '01 / DESIGN SYSTEM &amp; VARIABLES (500 × 900)', 'font-weight="700"')}
    ${rect(40, 72, 500, 900, surface, 'id="Frame_Design_Tokens" rx="16" stroke="#cbd5e1"')}
    <g id="Tokens_Header"><circle cx="76" cy="112" r="8" fill="${primary}"/>${txt(94, 118, text, fH, 20, T(projectName, 26), 'font-weight="700"')}${txt(68, 148, muted, fB, 12, `方向：${T(spec.authoredBy === 'ai-art-director' ? 'AI Art Director Bespoke' : (activeDir?.name ?? 'Custom'), 26)} · 拓扑：${safeTopo}`)}${txt(68, 170, muted, fM, 11, `60-30-10 Color Budget · Concentric Radii ${outerR}px / ${innerR}px`)}<line x1="68" y1="192" x2="512" y2="192" stroke="${border}"/></g>
    <g id="Tokens_Color_Palette">${swatches}</g>
    <g id="Tokens_Typography_And_Radius">${rect(68, 602, 444, 148, bg, `rx="${outerR}" stroke="${border}"`)}${txt(86, 630, muted, fM, 11, 'TYPOGRAPHY &amp; CONCENTRIC RADIUS SPECIMEN', 'font-weight="700"')}${txt(86, 662, text, fH, 20, `Aa 标题排版 ${T(projectName, 20)}`, 'font-weight="700"')}${txt(86, 688, muted, fB, 12, '正文与等宽数值 0123456789 · ¥48,200.00 (tabular-nums)')}${rect(420, 640, 72, 72, surface, `rx="${outerR}" stroke="${primary}" stroke-width="1.5"`)}${rect(432, 652, 48, 48, primary, `rx="${innerR}" fill-opacity="0.15" stroke="${primary}"`)}</g>
    <g id="Tokens_Page_Architecture">${txt(68, 770, muted, fM, 11, 'PAGE ARCHITECTURE &amp; 4-STATE COVERAGE', 'font-weight="700"')}${pagesSvg}</g>
  </g>
  <g id="Artboard_2_Desktop_1440x900">
    ${txt(dx, 52, '#374151', fM, 13, `02 / DESKTOP — 1440 × 900 (${safeTopo})`, 'font-weight="700"')}
    ${rect(dx, dy, 1440, 900, bg, 'id="Frame_Desktop_1440" stroke="#cbd5e1"')}
    <g id="Desktop_Topbar">${rect(dx + 32, dy + 20, 1376, 56, surface, `rx="${outerR}" stroke="${border}"`)}<circle cx="${dx + 58}" cy="${dy + 48}" r="7" fill="${primary}"/>${txt(dx + 76, dy + 54, text, fH, 16, safeHead, 'font-weight="700"')}${rect(dx + 1286, dy + 34, 98, 28, primary, `rx="${innerR}" fill-opacity="0.14"`)}${txt(dx + 1335, dy + 52, primary, fB, 11, safeCta, 'text-anchor="middle" font-weight="700"')}</g>
    ${desktopStage}
  </g>
  <g id="Artboard_3_Mobile_390x844">
    ${txt(mx, 52, '#374151', fM, 13, '03 / MOBILE — 390 × 844', 'font-weight="700"')}
    ${rect(mx, my, 390, 844, bg, 'id="Frame_Mobile_390" rx="32" stroke="#cbd5e1" stroke-width="1.5"')}
    <g id="Mobile_Header">${rect(mx + 20, my + 52, 350, 54, surface, `rx="${outerR}" stroke="${border}"`)}<circle cx="${mx + 42}" cy="${my + 79}" r="6" fill="${primary}"/>${txt(mx + 58, my + 84, text, fH, 15, T(copy.headline, 18), 'font-weight="700"')}</g>
    <g id="Mobile_Summary_Card">${rect(mx + 20, my + 122, 350, 104, surface, `rx="${outerR}" stroke="${border}"`)}${txt(mx + 38, my + 150, primary, fM, 11, safeTopo, 'font-weight="700"')}${txt(mx + 38, my + 178, text, fH, 20, `${copy.records.length} 条核心业务视图`, 'font-weight="700"')}${txt(mx + 38, my + 204, muted, fB, 12, T(copy.subheadline, 28))}</g>
    <g id="Mobile_Record_List">${mobileCards}</g>
    <g id="Mobile_Bottom_CTA">${rect(mx + 20, my + 772, 350, 48, primary, `rx="${innerR}"`)}${txt(mx + 195, my + 801, onPrimary, fB, 14, safeCta, 'text-anchor="middle" font-weight="700"')}</g>
  </g>
</svg>
`;
}

function writeDesignContractFiles(
  workspacePath: string, spec: DesignSpec, projectName: string,
  options?: { preserveExistingFiles?: boolean; preserveCustomFigmaSvg?: boolean; requirement?: string }
) {
  const filesWritten: string[] = [];
  if (spec.mode === 'none') return { tokensCssFile: null, designMdFile: null, figmaSvgFile: null, figmaTokensFile: null, filesWritten };
  const preserve = Boolean(options?.preserveExistingFiles);
  const preserveSvg = Boolean(options?.preserveCustomFigmaSvg ?? spec.customFigmaSvgImported);
  const activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0];
  let tokensCssFile: string | null = null, figmaSvgFile: string | null = null, figmaTokensFile: string | null = null;

  const rootMdAbs = path.join(workspacePath, ROOT_DESIGN_MD_REL);
  const pipelineMdAbs = path.join(workspacePath, PIPELINE_DESIGN_MD_REL);
  const hasAgentRootMd = preserve && !spec.isBrownfield && fs.existsSync(rootMdAbs) && fs.statSync(rootMdAbs).size > 40;
  const designMd = hasAgentRootMd ? fs.readFileSync(rootMdAbs, 'utf8') : buildDesignMarkdown(spec, projectName);

  fs.mkdirSync(path.dirname(pipelineMdAbs), { recursive: true });
  fs.writeFileSync(pipelineMdAbs, designMd, 'utf8');
  filesWritten.push(PIPELINE_DESIGN_MD_REL);

  if (!spec.isBrownfield) {
    if (!hasAgentRootMd) { fs.writeFileSync(rootMdAbs, designMd, 'utf8'); filesWritten.push(ROOT_DESIGN_MD_REL); }
    const cssAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
    if (!(preserve && fs.existsSync(cssAbs) && fs.statSync(cssAbs).size > 20)) {
      fs.writeFileSync(cssAbs, buildDesignTokensCss(spec.tokens, activeDir?.name ?? 'Custom', spec.motionProfile), 'utf8');
      filesWritten.push(DESIGN_TOKENS_CSS_REL);
    }
    tokensCssFile = DESIGN_TOKENS_CSS_REL;
  }

  if (spec.mode === 'generate' || spec.mode === 'imported') {
    fs.writeFileSync(path.join(workspacePath, DESIGN_FIGMA_TOKENS_REL), buildFigmaVariablesJson(spec, projectName), 'utf8');
    figmaTokensFile = DESIGN_FIGMA_TOKENS_REL;
    filesWritten.push(DESIGN_FIGMA_TOKENS_REL);
    const svgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
    if (!(preserveSvg && fs.existsSync(svgAbs) && fs.statSync(svgAbs).size > 20)) {
      fs.writeFileSync(svgAbs, buildFigmaExportSvg({
        projectName, requirement: options?.requirement ?? spec.designNotes ?? spec.summary, spec, prototypeHtml: readDesignPrototypeHtml(workspacePath),
      }), 'utf8');
      filesWritten.push(DESIGN_FIGMA_SVG_REL);
    }
    figmaSvgFile = DESIGN_FIGMA_SVG_REL;
  }
  return { tokensCssFile, designMdFile: PIPELINE_DESIGN_MD_REL, figmaSvgFile, figmaTokensFile, filesWritten };
}

export function saveImportedDesignAssets(
  workspacePath: string, input: DesignUploadInput,
  context: { projectName: string; requirement: string; isBrownfield: boolean; targetType: TargetType; requestedMode: DesignMode }
): DesignSpec {
  const refsDir = path.join(workspacePath, DESIGN_REFS_DIR_REL);
  fs.mkdirSync(refsDir, { recursive: true });

  if (input.clearExistingImages) {
    for (const f of fs.readdirSync(refsDir)) if (isAllowedDesignRefFilename(f)) fs.rmSync(path.join(refsDir, f), { force: true });
  } else if (input.removeImageFilenames?.length) {
    for (const rawName of input.removeImageFilenames) {
      const safe = path.basename(String(rawName ?? '').trim());
      if (isAllowedDesignRefFilename(safe)) fs.rmSync(path.join(refsDir, safe), { force: true });
    }
  }

  const existingRefs = listDesignReferences(workspacePath);
  const newImages = input.images ?? [];
  if (newImages.length && existingRefs.length + newImages.length > MAX_DESIGN_IMAGES) {
    throw new Error(`最多支持导入 ${MAX_DESIGN_IMAGES} 张设计稿参考图（当前已有 ${existingRefs.length} 张）`);
  }

  const savedRefs = [...existingRefs];
  const now = new Date().toISOString();
  for (const img of newImages) {
    const raw = String(img.dataUrl ?? '').trim();
    const b64 = (raw.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i)?.[1] ?? raw).replace(/\s+/g, '');
    if (!b64 || b64.length > MAX_DESIGN_IMAGE_BYTES * 1.4) throw new Error('设计稿图片体积超过单张 4MB 上限或编码格式非法');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.length > MAX_DESIGN_IMAGE_BYTES) throw new Error('设计稿图片大小须在 1B ~ 4MB 之间');
    const detected = detectImageMimeFromBuffer(buf);
    if (!detected) throw new Error('仅支持有效的 PNG / JPEG / WebP 设计稿图片（文件头校验未通过）');

    const slug = (img.name || img.label || `screen-${savedRefs.length + 1}`).toLowerCase().replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || `screen-${savedRefs.length + 1}`;
    const used = new Set(savedRefs.map((r) => r.filename));
    let seq = savedRefs.length + 1, filename = `ref-${seq}-${slug}.${detected.ext}`;
    while (used.has(filename)) filename = `ref-${++seq}-${slug}.${detected.ext}`;
    if (!isAllowedDesignRefFilename(filename)) throw new Error('生成的设计稿文件名不合法');
    fs.writeFileSync(path.join(refsDir, filename), buf);
    savedRefs.push({ filename, label: (img.label || img.name || `设计稿 ${savedRefs.length + 1}`).trim().slice(0, 60), mimeType: detected.mimeType, bytes: buf.length, uploadedAt: now });
  }

  const existingSpec = loadDesignSpec(workspacePath);
  const existingTokensCss = readDesignTokensCss(workspacePath);
  let importedPrototypeHtml = false, extractedProtoTokensCss: string | null = null;
  if (input.prototypeHtml?.trim()) {
    const rawProto = input.prototypeHtml.trim();
    if (Buffer.byteLength(rawProto, 'utf8') > MAX_DESIGN_TEXT_BYTES) throw new Error('导入的 HTML 交互原型体积超过 4MB 上限');
    if (!/<[a-z][\s\S]*>/i.test(rawProto)) throw new Error('导入的交互原型不是有效的 HTML 文档');
    extractedProtoTokensCss = extractEditedCssVarsFromPrototypeHtml(rawProto, existingTokensCss);
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, `${stripSandboxedPrototypeInjections(rawProto).trim()}\n`, 'utf8');
    importedPrototypeHtml = true;
  }

  let importedFigmaSvg = false;
  if (input.figmaSvg?.trim()) {
    const svgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
    fs.mkdirSync(path.dirname(svgAbs), { recursive: true });
    fs.writeFileSync(svgAbs, sanitizeImportedFigmaSvg(input.figmaSvg), 'utf8');
    importedFigmaSvg = true;
  }

  const designNotes = input.designNotes !== undefined ? input.designNotes?.trim().slice(0, 8000) || null : existingSpec?.designNotes ?? null;
  const referenceKind = input.referenceKind !== undefined ? normalizeDesignReferenceKind(input.referenceKind) : existingSpec?.referenceKind ?? 'exact-mockup';
  const hasCustomTokens = Boolean(input.designTokensJson?.trim());
  const requestedMode = input.designMode ?? context.requestedMode;
  const effectiveMode = resolveEffectiveDesignMode({
    requestedMode, isBrownfield: context.isBrownfield, targetType: context.targetType,
    hasImportedRefs: savedRefs.length > 0, hasImportedNotes: Boolean(designNotes || importedPrototypeHtml || importedFigmaSvg || hasCustomTokens),
  });

  const candidates = existingSpec?.candidates?.length ? existingSpec.candidates : selectDesignCandidates(context.requirement, context.projectName);
  const selectedDirectionId = existingSpec?.selectedDirectionId ?? candidates[0]!.id;
  const topology = existingSpec?.topology ?? detectInteractionTopology(context.requirement);
  let tokens = extractedProtoTokensCss ? mergeCustomTokens(existingSpec?.tokens ?? candidates[0]!.tokens, extractedProtoTokensCss) : (existingSpec?.tokens ?? candidates[0]!.tokens);
  if (hasCustomTokens) tokens = mergeCustomTokens(tokens, input.designTokensJson);
  const existingStyle = context.isBrownfield ? scanExistingProjectStyle(workspacePath) : null;
  const customPrototypeImported = importedPrototypeHtml || Boolean(existingSpec?.customPrototypeImported);
  const customFigmaSvgImported = importedFigmaSvg || Boolean(existingSpec?.customFigmaSvgImported);
  const hasUserEdit = importedPrototypeHtml || importedFigmaSvg || hasCustomTokens;

  const importedParts = [
    ...(importedPrototypeHtml || (customPrototypeImported && hasDesignPrototype(workspacePath)) ? ['自定义 HTML 原型'] : []),
    ...(importedFigmaSvg || customFigmaSvgImported ? ['Figma 矢量稿 (.svg)'] : []),
    ...(hasCustomTokens ? [`Design Tokens (${tokens.primaryColor})`] : []),
    ...(savedRefs.length ? [`${savedRefs.length} 张参考图`] : []),
    ...(designNotes ? ['设计规范说明'] : []),
  ];
  const refLabel = referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  const summary = hasUserEdit
    ? `已重新导入并同步最新设计稿（${importedParts.join(' + ')}），预览、导出与后续编码/视觉 QA 已即时对齐。`
    : effectiveMode === 'imported' ? `已导入${refLabel}基线（${importedParts.join(' + ') || '自定义规范'}），S4 编码与 S5 视觉 QA 将按此基线对齐。`
    : effectiveMode === 'preserve-existing' ? (existingStyle?.summary || '存量项目保持现有风格，不生成新设计稿。')
    : effectiveMode === 'none' ? '纯后端 API 项目，无需前端视觉设计稿。'
    : '新项目将在 S2 自动生成 3 套差异化美学方向与可交互 HTML 设计原型。';

  const spec: DesignSpec = {
    version: 2, mode: effectiveMode, requestedMode, referenceKind, isBrownfield: context.isBrownfield, targetType: context.targetType,
    generatedAt: now, summary, authoredBy: hasUserEdit ? 'user-edited' : existingSpec?.authoredBy,
    customPrototypeImported, customFigmaSvgImported, designNotes, visualDna: existingSpec?.visualDna ?? null,
    selectedDirectionId: effectiveMode === 'none' ? null : selectedDirectionId, topology,
    candidates: effectiveMode === 'generate' ? candidates : [], tokens,
    aestheticElements: effectiveMode === 'none' ? [] : (existingSpec?.aestheticElements?.length ? existingSpec.aestheticElements : selectAestheticElements(context.requirement, selectedDirectionId)),
    motionProfile: existingSpec?.motionProfile ?? selectMotionProfile(context.requirement, selectedDirectionId),
    antiSlopRules: [...CORE_ANTI_SLOP_RULES], pages: existingSpec?.pages ?? buildDefaultPages(context.projectName, context.targetType),
    existingStyle, references: savedRefs, prototypeFile: hasDesignPrototype(workspacePath) ? DESIGN_PROTOTYPE_REL : null,
    tokensCssFile: null, designMdFile: null,
  };
  const contract = writeDesignContractFiles(workspacePath, spec, context.projectName, { requirement: context.requirement, preserveCustomFigmaSvg: customFigmaSvgImported });
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

export function ensureDesignArtifactsForS2(params: {
  workspacePath: string; projectName: string; requirement: string; requestedMode: DesignMode; isBrownfield: boolean;
  targetType: TargetType; humanFeedback?: string | null; forceRefreshPrototype?: boolean; preserveAgentAuthored?: boolean;
}): { spec: DesignSpec; filesWritten: string[]; healedSlopPrototype?: boolean } {
  const { workspacePath, projectName, requirement, requestedMode, isBrownfield, targetType, humanFeedback, forceRefreshPrototype, preserveAgentAuthored } = params;
  const existingSpec = loadDesignSpec(workspacePath);
  const refs = listDesignReferences(workspacePath);
  const designNotes = existingSpec?.designNotes ?? null;
  const referenceKind = existingSpec?.referenceKind ?? 'exact-mockup';
  const combined = [requirement, designNotes ?? '', humanFeedback ?? ''].filter(Boolean).join('\n');
  const effectiveMode = resolveEffectiveDesignMode({ requestedMode, isBrownfield, targetType, hasImportedRefs: refs.length > 0, hasImportedNotes: Boolean(designNotes) });
  const existingStyle = effectiveMode === 'preserve-existing' || isBrownfield ? scanExistingProjectStyle(workspacePath) : null;
  const candidates = effectiveMode === 'generate' ? (existingSpec?.candidates?.length && !humanFeedback ? existingSpec.candidates : selectDesignCandidates(combined, projectName)) : [];
  const selectedDirectionId: DesignArchetypeId | null = effectiveMode === 'generate'
    ? (existingSpec?.selectedDirectionId && candidates.some((c) => c.id === existingSpec.selectedDirectionId) ? existingSpec.selectedDirectionId : candidates[0]!.id)
    : null;
  const topology: InteractionTopologyId = humanFeedback && INTERACTION_TOPOLOGIES[detectInteractionTopology(humanFeedback)].keywords.test(humanFeedback.toLowerCase())
    ? detectInteractionTopology(humanFeedback)
    : (existingSpec?.topology ?? detectInteractionTopology(combined));

  const activeCandidate = candidates.find((c) => c.id === selectedDirectionId) ?? candidates[0] ?? null;
  let tokens = activeCandidate?.tokens ?? existingSpec?.tokens ?? selectDesignCandidates(combined, projectName)[0]!.tokens;
  if (humanFeedback?.trim()) tokens = synthesizeBespokeTokens(tokens, `${projectName}:${combined}`, humanFeedback, selectedDirectionId === 'technical-noir');
  const agentCssAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const hasAgentCss = Boolean(preserveAgentAuthored) && fs.existsSync(agentCssAbs) && fs.statSync(agentCssAbs).size > 20;
  if (hasAgentCss) tokens = mergeCustomTokens(tokens, fs.readFileSync(agentCssAbs, 'utf8'));

  const filesWritten: string[] = [];
  let prototypeFile: string | null = hasDesignPrototype(workspacePath) ? DESIGN_PROTOTYPE_REL : null;
  let healedSlopPrototype = false;
  const preserveUserProto = Boolean(existingSpec?.customPrototypeImported) && Boolean(prototypeFile) && !forceRefreshPrototype && !humanFeedback?.trim();
  const preserveUserSvg = Boolean(existingSpec?.customFigmaSvgImported) && !forceRefreshPrototype && !humanFeedback?.trim();
  if (preserveUserProto && existingSpec?.tokens) tokens = existingSpec.tokens;

  const refLabel = referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  const spec: DesignSpec = {
    version: 2, mode: effectiveMode, requestedMode, referenceKind, isBrownfield, targetType,
    generatedAt: new Date().toISOString(),
    summary: effectiveMode === 'imported' ? `采用已导入${refLabel}（${refs.length} 张参考图${designNotes ? ' + 设计说明' : ''}），S4 与 S5 视觉 QA 将按此对齐`
      : effectiveMode === 'preserve-existing' ? (existingStyle?.summary || '存量旧项目保持现有风格，不生成新设计稿')
      : effectiveMode === 'generate' ? `已生成专属反 AI 味视觉方案（方向：${activeCandidate?.name ?? '定制方向'} · 拓扑：${INTERACTION_TOPOLOGIES[topology].name} · 专属主色 ${tokens.primaryColor}）`
      : '纯后端 API 服务，跳过前端设计稿生成',
    designNotes, visualDna: existingSpec?.visualDna ?? null, selectedDirectionId, topology, candidates, tokens,
    aestheticElements: effectiveMode === 'none' ? [] : (existingSpec?.aestheticElements?.length ? existingSpec.aestheticElements : selectAestheticElements(combined, selectedDirectionId ?? 'calm-utility')),
    motionProfile: existingSpec?.motionProfile ?? selectMotionProfile(combined, selectedDirectionId ?? 'calm-utility'),
    antiSlopRules: [...CORE_ANTI_SLOP_RULES], pages: effectiveMode === 'none' ? [] : (existingSpec?.pages ?? buildDefaultPages(projectName, targetType)),
    existingStyle, references: refs, prototypeFile: null, tokensCssFile: null, designMdFile: null,
  };

  let agentAuthoredCleanProto = false;
  if (effectiveMode === 'generate') {
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    let existingHasSlop = false;
    if (!preserveUserProto && prototypeFile && fs.existsSync(protoAbs)) {
      let existingHtml = fs.readFileSync(protoAbs, 'utf8');
      const staticCheck = inspectPrototypeStaticIntegrity(existingHtml, fs.existsSync(agentCssAbs) ? fs.readFileSync(agentCssAbs, 'utf8') : BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS);
      if (preserveAgentAuthored && !staticCheck.hasFatalSyntaxOrTagError && existingHtml.trim().length >= 900) {
        const surgical = surgicallyHealAgentPrototype(existingHtml);
        if (surgical.healedRules.length) { fs.writeFileSync(protoAbs, surgical.html, 'utf8'); healedSlopPrototype = true; filesWritten.push(DESIGN_PROTOTYPE_REL); }
        agentAuthoredCleanProto = true;
      } else {
        existingHasSlop = staticCheck.hasFatalSyntaxOrTagError || ANTI_SLOP_RULES.some((r) => r.regex.test(existingHtml));
        if (existingHasSlop) healedSlopPrototype = true;
        else if (preserveAgentAuthored) agentAuthoredCleanProto = true;
      }
    }
    if (!preserveUserProto && !agentAuthoredCleanProto && (!prototypeFile || forceRefreshPrototype || humanFeedback?.trim() || existingHasSlop)) {
      fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
      fs.writeFileSync(protoAbs, buildInteractivePrototypeHtml({ projectName, requirement, spec }), 'utf8');
      prototypeFile = DESIGN_PROTOTYPE_REL;
      filesWritten.push(DESIGN_PROTOTYPE_REL);
    }
  } else if (effectiveMode === 'preserve-existing' || effectiveMode === 'none') {
    prototypeFile = null;
  }

  spec.authoredBy = preserveUserProto || preserveUserSvg ? 'user-edited' : agentAuthoredCleanProto ? 'ai-art-director' : 'deterministic-engine';
  spec.customPrototypeImported = preserveUserProto;
  spec.customFigmaSvgImported = preserveUserSvg;
  if (preserveUserProto || preserveUserSvg) spec.summary = `采用用户编辑并重新导入的设计稿（主色 ${spec.tokens.primaryColor} · S4 编码与 S5 视觉 QA 将严格对齐）`;
  else if (agentAuthoredCleanProto) spec.summary = `已由 AI 创意主创从零构思专属视觉隐喻与交互原型（主色 ${spec.tokens.primaryColor} · 已通过 Anti-Slop 审美校验）`;
  spec.prototypeFile = prototypeFile;

  const contract = writeDesignContractFiles(workspacePath, spec, projectName, { preserveExistingFiles: agentAuthoredCleanProto || hasAgentCss, preserveCustomFigmaSvg: preserveUserSvg, requirement });
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  filesWritten.push(...contract.filesWritten);

  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  filesWritten.push(DESIGN_SPEC_REL);
  return { spec, filesWritten: [...new Set(filesWritten)], healedSlopPrototype };
}

export function surgicallyHealAgentPrototype(rawHtml: string): { html: string; healedRules: string[] } {
  let html = rawHtml;
  const healedRules: string[] = [];
  const heal = (rule: string, next: string) => {
    if (next !== html) { html = next; if (!healedRules.includes(rule)) healedRules.push(rule); }
  };

  heal('CSS_TRAILING_COMMA', html.replace(/,\s*;/g, ';'));
  heal('SLOP_TRANSITION_ALL', html
    .replace(/\btransition\s*:\s*all\b[^;}\n]*/gi, 'transition: transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1))')
    .replace(/\btransition-all\b/g, 'transition-transform'));
  heal('PERF_WILL_CHANGE_ABUSE', html.replace(/\bwill-change\s*:\s*all\b/gi, 'will-change: transform, opacity').replace(/(\*\s*\{[^}]*?)\bwill-change\s*:[^;}\n]+;?/gi, '$1'));
  heal('PERF_NON_COMPOSITED_ANIMATION', html.replace(/\btransition\s*:\s*([^;}\n]+)/gi, (full, list: string) =>
    /\b(?:width|height|top|left|right|bottom|margin|padding|filter)\s+\d/i.test(list)
      ? `transition: ${list.split(',').map((p) => p.replace(/\b(?:width|height|top|left|right|bottom|margin|padding|filter)(?=\s+\d)/gi, 'transform')).join(',')}`
      : full));
  heal('SLOP_OVERSIZED_BILLBOARD_FONT', html.replace(/font-size\s*:\s*([^;}\n]*(?<![.\d])(?:(?:[5-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:[7-9]\d|\d{3,})(?:\.\d+)?\s*px\b|(?:[7-9]|\d{2,})(?:\.\d+)?\s*vw\b)[^;}\n]*)/gi, 'font-size: clamp(2rem, 3.6vw, 3.25rem)'));
  heal('SLOP_PROMPT_META_LEAKAGE', html
    .replace(/不是三张空泛概念卡[，,。；;\s]*/g, '')
    .replace(/骨架屏、异常重试和空态(?:全部可直接体验)?/g, '全状态实时反馈')
    .replace(/异常重试和空态全部可直接体验/g, '全状态实时交互')
    .replace(/领域真实币种/g, '主流核心资产')
    .replace(/支持\s*Tab\s*聚焦、?\s*Enter\s*展开/g, '支持快捷键盘交互'));
  heal('SLOP_GENERIC_AI_COPY', html
    .replace(/\bLorem ipsum(?:\s+dolor\s+sit\s+amet[^<"]*)?/gi, '高并发低延迟架构与全链路可验证数据闭环')
    .replace(/一站式智能赋能|颠覆传统工作流/g, '毫秒级响应与可验证安全底座'));
  heal('LAYOUT_CONTAINER_MASK_BLACKOUT', html.replace(/([^{}]+)\{([^{}]*?(?:-webkit-)?mask-image\s*:[^;{}]+;[^{}]*)\}/gi, (full, rawSel: string, body: string) =>
    /::(?:before|after)|shimmer|glow-border|beam/i.test(rawSel.trim()) ? full : `${rawSel}{${body.replace(/(?:-webkit-)?mask-image\s*:[^;{}]+;?/gi, '')}}`));
  heal('ICON_PSEUDO_FALLBACK_BOX', html.replace(/([^{}]*data-(?:ff-)?icon[^{}]*?)::(before|after)\s*\{([^{}]*)\}/gi, (full, pre: string, pseudo: string, body: string) =>
    /:empty/i.test(pre) ? full : `${pre.trim()}:empty::${pseudo} {${body}}`));
  heal('REVEAL_TOGGLE_REHIDE_BUG', html.replace(/([A-Za-z_$][\w$.]*)\.classList\.toggle\(\s*(['"])(in|is-revealed|is-visible|visible|revealed)\2\s*,\s*([A-Za-z_$][\w$.]*\.isIntersecting)\s*\)/g, '($4 && $1.classList.add($2$3$2))'));
  heal('ORPHAN_STAGGER_CONTAINER', html.replace(/<([a-z][a-z0-9-]*)(\b[^>]*\bclass\s*=\s*["'][^"']*\bstagger\b[^"']*["'][^>]*)>/gi, (full, tag: string, attrs: string) =>
    /\bdata-ff-stagger-group\b/i.test(attrs) ? full : `<${tag}${attrs} data-ff-stagger-group>`));
  return { html, healedRules };
}

export function renderPrototypeHtmlForDirection(params: { workspacePath: string; projectName: string; requirement: string; directionId?: string | null; topology?: string | null }): string | null {
  const { workspacePath, projectName, requirement, directionId, topology } = params;
  const spec = loadDesignSpec(workspacePath);
  const validTopo = topology && topology in INTERACTION_TOPOLOGIES ? (topology as InteractionTopologyId) : null;
  if (spec && ((directionId && directionId !== spec.selectedDirectionId) || (validTopo && validTopo !== spec.topology))) {
    const match = directionId ? spec.candidates.find((c) => c.id === directionId) ?? null : null;
    if (match || validTopo) return buildInteractivePrototypeHtml({ projectName, requirement, spec, directionOverride: match, topologyOverride: validTopo });
  }
  return readDesignPrototypeHtml(workspacePath);
}

export function renderFigmaSvgForDirection(params: { workspacePath: string; projectName: string; requirement: string; directionId?: string | null; topology?: string | null }): string | null {
  const { workspacePath, projectName, requirement, directionId, topology } = params;
  const spec = loadDesignSpec(workspacePath);
  if (!spec || spec.mode === 'none') return null;
  const validTopo = topology && topology in INTERACTION_TOPOLOGIES ? (topology as InteractionTopologyId) : null;
  if ((directionId && directionId !== spec.selectedDirectionId) || (validTopo && validTopo !== spec.topology)) {
    const match = directionId ? spec.candidates.find((c) => c.id === directionId) ?? null : null;
    if (match || validTopo) return buildFigmaExportSvg({ projectName, requirement, spec, prototypeHtml: readDesignPrototypeHtml(workspacePath), directionOverride: match, topologyOverride: validTopo });
  }
  return readDesignFigmaSvgRaw(workspacePath) ?? buildFigmaExportSvg({ projectName, requirement, spec, prototypeHtml: readDesignPrototypeHtml(workspacePath) });
}

export function renderFigmaTokensForWorkspace(workspacePath: string, projectName: string): string | null {
  const spec = loadDesignSpec(workspacePath);
  if (!spec || spec.mode === 'none') return null;
  return readFileIfExists(path.join(workspacePath, DESIGN_FIGMA_TOKENS_REL)) ?? buildFigmaVariablesJson(spec, projectName);
}

export function selectDesignDirectionForWorkspace(params: {
  workspacePath: string; projectName: string; requirement: string; directionId?: string | null;
  topology?: string | null; aestheticElementIds?: string[] | null; motionPresetId?: string | null;
}): DesignSpec {
  const { workspacePath, projectName, requirement, directionId, topology, aestheticElementIds, motionPresetId } = params;
  const spec = loadDesignSpec(workspacePath);
  if (!spec) throw new Error('当前项目尚未生成设计规范');
  let activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;

  if (directionId) {
    const chosen = spec.candidates.find((c) => c.id === directionId);
    if (!chosen) throw new Error(`未知的设计方向：${directionId}`);
    activeDir = chosen;
    spec.selectedDirectionId = chosen.id;
    spec.tokens = { ...chosen.tokens };
    if (!aestheticElementIds) spec.aestheticElements = selectAestheticElements(requirement, chosen.id);
    if (!motionPresetId) spec.motionProfile = selectMotionProfile(requirement, chosen.id);
  }
  if (topology) {
    if (!(topology in INTERACTION_TOPOLOGIES)) throw new Error(`未知的交互拓扑：${topology}`);
    spec.topology = topology as InteractionTopologyId;
  }
  if (Array.isArray(aestheticElementIds)) {
    spec.aestheticElements = aestheticElementIds.filter((id): id is AestheticElementId => id in AESTHETIC_ELEMENTS_LIBRARY).slice(0, 6).map((id) => AESTHETIC_ELEMENTS_LIBRARY[id]);
  }
  if (motionPresetId) {
    if (!(motionPresetId in MOTION_PRESETS)) throw new Error(`未知的动效节奏：${motionPresetId}`);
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
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, buildInteractivePrototypeHtml({ projectName, requirement, spec, directionOverride: activeDir }), 'utf8');
    spec.prototypeFile = DESIGN_PROTOTYPE_REL;
  }
  const contract = writeDesignContractFiles(workspacePath, spec, projectName, { requirement, preserveCustomFigmaSvg: false });
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  fs.writeFileSync(path.join(workspacePath, DESIGN_SPEC_REL), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

export function attachVisualDnaToDesignSpec(workspacePath: string, projectName: string, visualDna: string): DesignSpec | null {
  const spec = loadDesignSpec(workspacePath);
  if (!spec) return null;
  const clean = visualDna.trim().slice(0, 4000);
  if (!clean) return spec;
  spec.visualDna = clean;
  spec.generatedAt = new Date().toISOString();
  const contract = writeDesignContractFiles(workspacePath, spec, projectName);
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  fs.writeFileSync(path.join(workspacePath, DESIGN_SPEC_REL), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

const FRONTEND_EXTS = new Set(['.vue', '.tsx', '.jsx', '.html', '.css', '.scss']);
const AUDIT_IGNORED = new Set(['.git', 'node_modules', 'dist', 'build', 'data', '.pipeline']);

export function runAntiSlopAudit(workspacePath: string, options?: { onlyFiles?: string[] }): AntiSlopFinding[] {
  if (!fs.existsSync(workspacePath)) return [];
  const files: string[] = [];
  if (options?.onlyFiles) {
    for (const rel of options.onlyFiles) {
      const abs = path.join(workspacePath, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile() && FRONTEND_EXTS.has(path.extname(abs).toLowerCase())) files.push(abs);
    }
  } else {
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (AUDIT_IGNORED.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else if (e.isFile() && FRONTEND_EXTS.has(path.extname(e.name).toLowerCase())) files.push(abs);
      }
    };
    walk(workspacePath);
  }

  const findings: AntiSlopFinding[] = [];
  for (const abs of files) {
    let content: string;
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const rel = path.relative(workspacePath, abs);
    for (const r of ANTI_SLOP_RULES) if (r.regex.test(content)) findings.push({ file: rel, rule: r.rule, detail: r.detail });
    const ext = path.extname(abs).toLowerCase();
    if (ext !== '.css' && ext !== '.scss') {
      const beams = content.match(/\bdata-ff-beam\b/g)?.length ?? 0;
      const marquees = content.match(/\bdata-ff-marquee\b/g)?.length ?? 0;
      if (beams > 3 || marquees > 2) {
        findings.push({ file: rel, rule: 'SLOP_EXCESSIVE_MOTION_OVERLOAD', detail: `检测到“圣诞树式”动效堆砌（data-ff-beam=${beams} 处 / data-ff-marquee=${marquees} 处）；单页流光边框 <= 2 处、跑马灯 <= 1 处` });
      }
    }
    const wc = content.match(/\bwill-change\s*:\s*(?!auto\b)/gi)?.length ?? 0;
    if (wc > 6) findings.push({ file: rel, rule: 'PERF_WILL_CHANGE_OVERALLOCATION', detail: `单文件存在 ${wc} 处 will-change 图层提升声明（>6 处），易耗尽 GPU 显存，请仅在交互态按需提升` });
  }
  return findings;
}
