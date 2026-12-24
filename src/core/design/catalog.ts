import type { TargetType } from '../types.js';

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
  figmaSceneJson?: string | null;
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

export const MAX_DESIGN_IMAGES = 4;
export const MAX_DESIGN_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_DESIGN_TEXT_BYTES = 4 * 1024 * 1024;
export const ALLOWED_REF_FILENAME_RE = /^ref-[a-zA-Z0-9_-]{1,48}\.(?:png|jpg|jpeg|webp)$/;

export const CORE_ANTI_SLOP_RULES: readonly string[] = [
  '严格遵循 60-30-10 配色法则（60% 中性画布、30% 结构表面、仅 10% 克制强调色），禁止默认蓝紫渐变（indigo/purple/pink gradient）与无意义霓虹发光阴影。',
  '禁止千篇一律的“居中大 Hero + 三列均分特性卡片 + 毛玻璃背景”AI 模板布局；按核心业务动线组合模块化美学原语。',
  '禁止用原始 Emoji 替代功能图标；所有数字、金额、统计指标必须使用 font-variant-numeric: tabular-nums。',
  '禁止假大空 AI 营销文案（如“一站式智能赋能”“Revolutionize your workflow”）与 Lorem ipsum / Test 1 占位数据，必须使用贴合当前领域的真实感业务文案。',
  '动效仅允许动画化 GPU 合成属性（transform / opacity / clip-path），禁止 transition: all 或过渡 width/height/top/left，且必须提供 @media (prefers-reduced-motion: reduce) 降级。',
  '所有前端颜色/圆角/字体/动效时长优先引用 .pipeline/design-tokens.css 中声明的 CSS 变量，保证原型与正式代码物理同源。',
];

export const AESTHETIC_ELEMENTS_LIBRARY: Record<AestheticElementId, AestheticElement> = Object.fromEntries(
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

export const MOTION_PRESETS: Record<MotionPresetId, MotionProfile> = Object.fromEntries(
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

export const INTERACTION_TOPOLOGIES: Record<InteractionTopologyId, InteractionTopologyMeta & { keywords: RegExp }> = {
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

export const normalizeDesignMode = (raw?: string | null): DesignMode =>
  raw === 'generate' || raw === 'preserve-existing' || raw === 'imported' ? raw : 'auto';
export const normalizeDesignReferenceKind = (raw?: string | null): DesignReferenceKind =>
  raw === 'style-moodboard' ? 'style-moodboard' : 'exact-mockup';
export const isAllowedDesignRefFilename = (filename: string): boolean => ALLOWED_REF_FILENAME_RE.test(filename);

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const escapeXml = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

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

export function detectInteractionTopology(requirement: string): InteractionTopologyId {
  const lower = requirement.toLowerCase();
  const order: InteractionTopologyId[] = ['scrollytelling-showcase', 'timeline', 'catalog-gallery', 'reader-split', 'kanban', 'data-ledger'];
  return order.find((id) => INTERACTION_TOPOLOGIES[id].keywords.test(lower)) ?? 'kanban';
}

export function hexToRgb(hex: string): [number, number, number] | null {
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

export function relativeLuminance(hex: string): number {
  const [r, g, b] = (hexToRgb(hex) ?? [0, 0, 0]).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function computeContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex), l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function computeConcentricInnerRadius(outerRadius: string): string {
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

export function buildDefaultPages(projectName: string, targetType: TargetType): DesignPageSpec[] {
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

export function buildDomainSampleRecords(requirement: string): { title: string; tag: string; meta: string }[] {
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
