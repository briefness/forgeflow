/**
 * Isomorphic Dynamic Aesthetic & Motion Taxonomy (`src/core/aesthetic-taxonomy.ts`).
 *
 * 100% browser- and Node-safe (zero `node:*` imports) so both the backend S2/S4 orchestrator
 * and the Vue 3 Web UI live Aesthetic Coach share the exact same style-family & 3-dial reasoning.
 */

export interface DesignDials {
  /** 1-3: Symmetric aligned grid | 4-7: Balanced split | 8-10: Asymmetric Bento & bold scale contrast */
  variance: number;
  /** 1-3: Instant 100ms feedback | 4-7: Functional FLIP/ViewTransition/Ticker | 8-10: Flagship 3D Stage + Marquee + Beam */
  motion: number;
  /** 1-3: Spacious luxury/editorial (88-112px) | 4-7: Rich balanced showcase (64px) | 8-10: Compact ops console (20-32px) */
  density: number;
}

export type LayoutPatternId =
  | 'asymmetric-split-stage'
  | 'bento-feature-matrix'
  | 'editorial-spread'
  | 'command-workbench'
  | 'dock-showcase-stage';

export type SurfaceMaterialId =
  | 'obsidian-glass'
  | 'alabaster-optical'
  | 'archival-paper'
  | 'tactile-clay'
  | 'ink-brutalist'
  | 'swiss-hairline';

export type WebglStagePresetId =
  | 'beams'
  | 'prism'
  | 'aurora'
  | 'mesh'
  | 'cosmos'
  | 'ribbon'
  | 'rings'
  | 'liquid'
  | 'vortex'
  | 'silk'
  | 'globe'
  | 'none';

export interface WebglStagePresetSpec {
  id: Exclude<WebglStagePresetId, 'none'>;
  name: string;
  inspiration: string;
  visualSignature: string;
  bestDomains: string;
}

export interface Motion3dLibraryEntry {
  id: string;
  name: string;
  githubRepo: string;
  category: 'micro-physics' | 'surface-fx' | 'shader-3d' | 'scroll-choreography';
  aestheticPrinciple: string;
  forgeflowPrimitives: readonly string[];
  physicsSpec: string;
  restraintRule: string;
}

export type IconLibraryId = 'lucide' | 'phosphor' | 'tabler' | 'heroicons' | 'simple-icons-iconify';

export interface IconAestheticEntry {
  id: IconLibraryId;
  name: string;
  githubRepo: string;
  strokeGeometry: string;
  bestDomains: string;
  fallbackRule: string;
}

export interface InteractionDesignEntry {
  id: string;
  name: string;
  githubRepo: string;
  category: 'command-nav' | 'feedback-recovery' | 'progressive-disclosure' | 'direct-manipulation' | 'accessibility';
  uxPrinciple: string;
  forgeflowPrimitives: readonly string[];
  antiPattern: string;
}

export interface LayoutPatternSpec {
  id: LayoutPatternId;
  name: string;
  exemplars: string;
  gridFormula: string;
  aboveTheFoldRule: string;
  responsiveCollapse: string;
}

export interface SurfaceMaterialSpec {
  id: SurfaceMaterialId;
  name: string;
  lightingPhysics: string;
  radiusMath: string;
  imageOutlineRule: string;
}

export interface EffectPrimitiveSpec {
  hook: string;
  category: 'layout' | 'surface' | 'motion' | '3d';
  purpose: string;
  restraintRule: string;
}

export const LAYOUT_PATTERNS: Record<LayoutPatternId, LayoutPatternSpec> = {
  'asymmetric-split-stage': {
    id: 'asymmetric-split-stage',
    name: '非对称双栏舞台 (Asymmetric Split Stage)',
    exemplars: 'OKX · Stripe · Linear · Vercel',
    gridFormula: 'Hero `grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.88fr); gap: clamp(24px, 4vw, 48px)` + 下接 `.ff-bento` 12 列非对称模块矩阵',
    aboveTheFoldRule: '桌面 1440×800 首屏内必须同时完整呈现主标题、主/次 CTA、核心信任指标条与右侧 3D/数据可视化主舞台',
    responsiveCollapse: '<= 960px 折叠为单列（主文案与 CTA 在上，舞台卡片在下，保留 16px 两侧呼吸边距）',
  },
  'bento-feature-matrix': {
    id: 'bento-feature-matrix',
    name: '非对称 Bento 特性矩阵 (Asymmetric Bento Matrix)',
    exemplars: 'Apple · Linear · Raycast · Magic UI',
    gridFormula: '`.ff-bento` 12 列网格：主视觉卡 `grid-column: span 7`（内嵌 SVG 架构/走势图），辅卡 `span 5`，下排 `span 4 × 3` 错落排布',
    aboveTheFoldRule: '杜绝三列等高纯文字空黑框；每张 Bento 卡片至少包含 1 个可交互控件或数据微图（SVG 曲线/状态灯/快捷键徽标）',
    responsiveCollapse: '<= 1024px 降为 2 列（主卡 span 2），<= 640px 降为 1 列并收紧间距至 16px',
  },
  'editorial-spread': {
    id: 'editorial-spread',
    name: '画册叙事版面 (Editorial Spread)',
    exemplars: 'Aesop · Monocle · Kinfolk · Pentagram',
    gridFormula: '正文严格限制 `max-width: 65ch`、行高 `1.65`，配 `1.35fr / 0.65fr` 不对称图文展板与 1px 暖色发丝线索引栏',
    aboveTheFoldRule: '克制留白（区块垂直间距 88–108px），衬线主标题配细腻无衬线元信息，禁止霓虹发光与堆砌卡片',
    responsiveCollapse: '<= 860px 折叠为杂志单栏流式阅读，保留清晰章节分隔线',
  },
  'command-workbench': {
    id: 'command-workbench',
    name: '高效命令工作台 (Command Workbench)',
    exemplars: 'Linear · Attio · Notion · Bloomberg Web',
    gridFormula: '顶部 56px 紧凑工具栏（搜索 + `[data-ff-tabs]` 滑块筛选 + 主操作）+ 4 列发丝线 KPI 指标带 + 主体列表/看板与右侧滑出详情抽屉',
    aboveTheFoldRule: '零冗余营销大 Hero；首屏 85% 面积直接服务真实数据操作与筛选，所有数字强制 `tabular-nums`',
    responsiveCollapse: '<= 900px 详情抽屉切换为全宽弹层，KPI 指标带折叠为 2×2 网格',
  },
  'dock-showcase-stage': {
    id: 'dock-showcase-stage',
    name: '聚焦画布与悬浮切换坞 (Dock Showcase Stage)',
    exemplars: 'Vercel · Arc · Framer · Duolingo',
    gridFormula: '居中张力主标题（`text-wrap: balance`）+ `[data-ff-tabs]` 悬浮场景切换坞 + 居中宽幅交互画布（`max-width: 1120px`）',
    aboveTheFoldRule: '首屏主标题 + 切换坞 + 画布上半区完整入镜，点击切换坞使用 `withViewTransition` / `animateFlipLayout` 丝滑过渡',
    responsiveCollapse: '<= 768px 切换坞横向可滚动并保持 44px 触控热区',
  },
};

export const SURFACE_MATERIALS: Record<SurfaceMaterialId, SurfaceMaterialSpec> = {
  'obsidian-glass': {
    id: 'obsidian-glass',
    name: '黑曜石镜面玻璃 (Obsidian Specular Glass)',
    lightingPhysics: '深曜石底布 + 顶部 1px 镜面棱线 `inset 0 1px 0 rgba(255,255,255,0.09)` + 深层环境影 + 可选 `[data-ff-grid-bg]` 隐形点阵',
    radiusMath: '外卡 `18px` / 内控 `10px`（`R_outer = R_inner + padding` 同心圆角）',
    imageOutlineRule: '深色模式下图片与画布统一使用纯白低透明描边 `outline: 1px solid rgba(255,255,255,0.1)`',
  },
  'alabaster-optical': {
    id: 'alabaster-optical',
    name: '雪花石膏光学投影 (Alabaster Optical Shadow)',
    lightingPhysics: '纯净浅画布 `#f8fafc` + 多层透明光学阴影替代硬边框 + 局部深色高对比展示岛 + `[data-ff-aurora-bg]` 极淡极光',
    radiusMath: '外卡 `16px` / 内控 `10px`',
    imageOutlineRule: '浅色模式下统一纯黑低透明描边 `outline: 1px solid rgba(0,0,0,0.09)`，绝不混入脏灰边框',
  },
  'archival-paper': {
    id: 'archival-paper',
    name: '馆藏暖纸发丝线 (Archival Paper Hairline)',
    lightingPhysics: '暖宣纸 `#faf7f2` + 暖墨 `#1c1917` + 1px `#e3dcd0` 发丝线，克制零悬浮重阴影',
    radiusMath: '外卡 `8px` / 内控 `4px`（克制人文锐度）',
    imageOutlineRule: '图片外缘 `1px solid rgba(28,25,23,0.1)` 装裱感边框',
  },
  'tactile-clay': {
    id: 'tactile-clay',
    name: '温润触感立体表面 (Tactile Clay Surface)',
    lightingPhysics: '暖奶油底 `#fffcf7` + 底部微浮雕 `inset 0 -2px 0 rgba(0,0,0,0.05)` + 柔和抬升阴影 + `.ff-pressable` 按压回弹',
    radiusMath: '外卡 `20px` / 内控 `12px`',
    imageOutlineRule: '统一纯黑 `rgba(0,0,0,0.08)` 轻描边，圆角与父容器保持同心',
  },
  'ink-brutalist': {
    id: 'ink-brutalist',
    name: '墨线硬投影出版物 (Ink Brutalist Frame)',
    lightingPhysics: '暖白底 `#fffdf5` + 2px `#18181b` 实线墨框 + `4px 4px 0 #18181b` 硬位移阴影（悬停 `-2px,-2px` 实体按压）',
    radiusMath: '外卡 `6px` / 内控 `4px`',
    imageOutlineRule: '2px 纯墨实线框直接包裹图像，零模糊阴影',
  },
  'swiss-hairline': {
    id: 'swiss-hairline',
    name: '瑞士精密发丝网格 (Swiss Precision Hairline)',
    lightingPhysics: '中性低疲劳底布 + 1px 精密分割线网格 + 零装饰性发光阴影 + 100% `tabular-nums` 等宽数字对齐',
    radiusMath: '外卡 `6px` / 内控 `4px`',
    imageOutlineRule: '1px 发丝线齐边裁切，严禁多余装饰性阴影',
  },
};

export const EFFECT_PRIMITIVES: readonly EffectPrimitiveSpec[] = [
  {
    hook: '.ff-bento / .ff-bento-span-2',
    category: 'layout',
    purpose: '内置 12 列非对称响应式 Bento 网格（自动适配桌面/平板/移动端）',
    restraintRule: '每页用于核心特性矩阵，避免嵌套多层 Bento',
  },
  {
    hook: '.ff-glass / .ff-surface-hairline / .ff-pressable',
    category: 'surface',
    purpose: '光学镜面玻璃层、1px 瑞士发丝线表面与 `scale(0.96)` 实体按压反馈',
    restraintRule: '仅按当前风格家族材质选用其一，禁止在同一卡片混搭冲突风格',
  },
  {
    hook: '[data-ff-grid-bg] / [data-ff-aurora-bg]',
    category: 'surface',
    purpose: '纯 CSS 遮罩建筑点阵网格 / 极淡极光背景（零 JS/Canvas 性能开销）',
    restraintRule: '每页最多 1 处用于首屏或亮点区背景，严禁高饱和刺眼渐变',
  },
  {
    hook: '[data-ff-tabs]',
    category: 'motion',
    purpose: 'Vercel/Linear 级 GPU 滑动激活胶囊指示器（`translate3d + scaleX`，自动响应点击与窗口缩放）',
    restraintRule: '用于导航切换、行情周期（1H/24H/7D）与分类筛选条',
  },
  {
    hook: '[data-ff-scroll-progress] / [data-ff-parallax]',
    category: 'motion',
    purpose: '顶部 2px 滚动阅读进度细线与 ±24px 克制 GPU 视差深度',
    restraintRule: '视差仅用于长叙事/品牌展示页装饰层，管理后台禁用，reduced-motion 自动停用',
  },
  {
    hook: '[data-ff-shimmer] / [data-ff-text-reveal]',
    category: 'motion',
    purpose: '首屏徽标微金属流光扫掠与无跳动标题渐现（JS 异常时默认保底可见）',
    restraintRule: '仅用于首屏 1 处 Eyebrow 徽标与主标题，严禁全文闪烁',
  },
  {
    hook: '[data-ff-spotlight] / [data-ff-tilt] / [data-ff-beam] / [data-ff-magnetic]',
    category: 'motion',
    purpose: '零重绘光标聚光、3D 微倾、1.5px 激光边框与磁吸主按钮',
    restraintRule: '全页 beam <= 2 处、marquee <= 1 处；严禁施加在表单、表格或删除按钮上',
  },
  {
    hook: '[data-ff-blur-in] / [data-ff-glow-border] / [data-ff-stagger-group]',
    category: 'motion',
    purpose: 'React Bits / Linear 级焦外渐清入场（静态落位 filter:none）、1px 光标追随镜面描边光晕与自动 45ms 级联容器',
    restraintRule: 'blur-in 仅用于首屏标题/亮点卡片一次性入场；glow-border 全页 <= 6 张核心卡片；stagger-group 子项 <= 8 个',
  },
  {
    hook: '[data-ff-3d-stage] / [data-ff-3d-card]',
    category: '3d',
    purpose: '零 WebGL 开销的轻量 CSS 3D 空间深度：Linear 滚动展平透视产品窗（8.5°→0°）与 Apple/Stripe 分层金属光泽实体卡（[data-ff-3d-layer="1|2|3"]）',
    restraintRule: '锦上添花首选方式；严禁在表单、输入框、数据表格或危险按钮上使用 3D 倾斜',
  },
  {
    hook: 'canvas[data-ff-webgl] / canvas[data-ff-globe] (.ff-3d-ambient-bg / .ff-3d-card-accent)',
    category: '3d',
    purpose: '11 套 120fps 工作室级 WebGL 预设（beams 建筑体积光 | mesh Stripe Simplex 波浪 | liquid 液态水银 | prism 折射晶体 | rings 拉丝钛环 | ribbon 3D 点阵波浪 | silk 液态丝绸 | aurora 光学极光 | cosmos 真 3D 景深星云 | vortex 螺旋环面 | globe 真大洲 Cobe 地球仪），支持 ambient/accent/focal 三档融入模式',
    restraintRule: '锦上添花原则：单页最多 1 个 WebGL 画布，优先使用 .ff-3d-ambient-bg 背景光影或 .ff-3d-card-accent 卡片局部微舞台，严禁生硬堆砌独立 3D 方框与旋转激光边框 [data-ff-beam]',
  },
];

export const WEBGL_STAGE_PRESETS: readonly WebglStagePresetSpec[] = [
  {
    id: 'beams',
    name: '建筑级体积光束 (Architectural Volumetric Beams)',
    inspiration: 'Linear · Vercel · Raycast · Unicorn Studio',
    visualSignature: 'Simplex 噪声体积光柱 + 极细微漂浮光尘 + 顶部镜面光晕，极适合 data-ff-mode="ambient" 轻盈融于首屏或 CTA 背景',
    bestDomains: '现代 SaaS、AI 基础设施、开发者工具、旗舰品牌首屏与号召区氛围光影',
  },
  {
    id: 'prism',
    name: '光线步进折射晶体与轨道环 (Raymarched Refractive Crystal)',
    inspiration: 'Apple · Spline · MeshPhysicalMaterial Studio',
    visualSignature: '真实 SDF 光线步进多面体折射晶体 + 色散边光 + 精密倒角轨道环，支持拖拽惯性旋转与明暗双极自适应',
    bestDomains: '加密金库、零知识安全协议、高端数字资产、前沿科技品牌',
  },
  {
    id: 'aurora',
    name: '体积极光光学幕帘 (Volumetric Polar Silk Curtains)',
    inspiration: 'Apple Pro Display · OGL Atmospheric Shaders',
    visualSignature: '多层体积垂直极光丝绸幕帘 + fBM 域流动 + 光标风动视差 + 防色带颗粒抖动，明暗双极自然融于画布',
    bestDomains: '音频/音乐产品、沉浸式品牌发布、健康与创意叙事',
  },
  {
    id: 'mesh',
    name: '四极流体工作室渐变 (Stripe 4-Pole Studio Mesh)',
    inspiration: 'Stripe WebGL Gradient · Apple Sequoia Mesh',
    visualSignature: '域扭曲 4 极有机流体色彩场 + ACES 电影色调映射 + 自动贴合页面明暗底色，文字叠放清晰克制',
    bestDomains: '金融科技、企业支付、跨境结算、现代高信誉 B2B 官网',
  },
  {
    id: 'cosmos',
    name: '多层景深散景星云 (Volumetric Bokeh Constellation)',
    inspiration: 'Three.js · Linear Spatial Telemetry',
    visualSignature: '三层视差圆形柔光散景粒子 + 中心体积星云光晕 + 滚动与光标景深联动，浅色模式自动转为精密建筑星点',
    bestDomains: 'AI 智能体网络、分布式算力、空间计算、航天/科研产品',
  },
  {
    id: 'ribbon',
    name: '体积微光地形等高波浪 (Illuminated Topographic Ribbon)',
    inspiration: 'Linear · Vercel · Active Theory Wave Field',
    visualSignature: '3D 透视起伏地形场 + 抗锯齿发光等高线 + 水平扫描脉冲与远景雾化衰减，建筑感与克制科技感兼具',
    bestDomains: '开发者工具、AI 基础设施、云平台、编译器与实时流引擎',
  },
  {
    id: 'rings',
    name: '精工阳极氧化 3D 陀螺环 (Machined Anodized Gyroscope)',
    inspiration: 'Apple Watch Ultra · Braun · Teenage Engineering',
    visualSignature: '光线步进三轴倒角金属实体圆环 + 环境光遮蔽接触影 + 悬浮光学内核，明暗双极呈现拉丝钛铝/黑曜质感',
    bestDomains: '旗舰硬件、智能穿戴、新能源出行、声学/机器人与精密仪表',
  },
  {
    id: 'liquid',
    name: '工作室光棚液态琉璃雕塑 (Studio PBR Liquid Glass-Metal)',
    inspiration: 'Lusion · Apple Vision Pro · Awwwards SOTD',
    visualSignature: '42 步 SDF 光线步进液态融合雕塑 + 柔光箱 HDR 反射 + Schlick 菲涅尔 + 点击波纹与光标磁吸形变',
    bestDomains: '先锋数字品牌、AI 旗舰发布、空间计算与高端交互官网',
  },
  {
    id: 'vortex',
    name: '螺旋光学能量环面雕塑 (Raymarched Helical Optical Torus)',
    inspiration: 'Active Theory · Three.js Creative Demos',
    visualSignature: '光线步进三折螺旋扭转环面实体 + 流动光丝纹理 + 菲涅尔边光 + 阻尼惯性拖拽，克制而震撼',
    bestDomains: '流动性协议、高性能交易网络、先锋互动科技产品',
  },
  {
    id: 'silk',
    name: '各向异性拉丝金属丝绸 (Anisotropic Brushed Metallic Satin)',
    inspiration: 'Bottega · Private Wealth · Studio Satin Shader',
    visualSignature: '法线贴图实时光照流体丝绸褶皱 + 掠射高光与拉丝金属光泽，自动匹配香槟金/赤陶/黑曜等品牌色',
    bestDomains: '黑金私行金融、主权财富、高奢品牌、时尚科技与高端叙事',
  },
  {
    id: 'globe',
    name: '明暗自适应建筑级 3D 地球仪 (Polarity-Aware Cobe Globe)',
    inspiration: 'shuding/cobe · Stripe Global · Apple Maps',
    visualSignature: '真实大洲点阵分布 + 自动匹配浅色瓷白/深色黑曜质感 + 跨洲彗星飞线 + 拖拽惯性与事件联动脉冲',
    bestDomains: '全球交易所、跨境支付、CDN 边缘节点、全球物流与多区域云服务',
  },
];

export const MOTION_3D_LIBRARY: readonly Motion3dLibraryEntry[] = [
  {
    id: 'emil-motion-primitives',
    name: 'Motion Primitives & Emil Kowalski Tactile Physics',
    githubRepo: 'ibelick/motion-primitives · emilkowalski/sonner · emilkowalski/vaul',
    category: 'micro-physics',
    aestheticPrinciple: '克制而清脆的物理阻尼（Snappy 140–240ms，零橡胶弹跳），让交互拥有真实机械触感与可打断连续性',
    forgeflowPrimitives: ['SPRING_PRESETS.snappy', 'animateSpring()', '.ff-pressable', 'withViewTransition()'],
    physicsSpec: 'stiffness=380, damping=32, mass=1（快启缓停，无多余过冲）；按钮按压 scale(0.96)',
    restraintRule: '全站基础交互通用底座；严禁在数据表格或高频表单上使用 bouncy 弹性过冲',
  },
  {
    id: 'magic-ui-spotlight',
    name: 'Magic UI — Spotlight, Beam & Kinetic Bento',
    githubRepo: 'magicuidesign/magicui',
    category: 'surface-fx',
    aestheticPrinciple: '以高对比微光层次建立视觉焦点：1.5px 激光扫边、光标聚光灯与无缝行情/生态跑马灯',
    forgeflowPrimitives: ['[data-ff-beam]', '[data-ff-spotlight]', '[data-ff-marquee]', '[data-ff-shimmer]', '.ff-bento'],
    physicsSpec: 'pointermove 经单次 RAF 节流更新 CSS 变量，零 getBoundingClientRect 抖动',
    restraintRule: '全页 beam <= 2 处、marquee <= 1 处、shimmer <= 1 处；后台管理系统禁用',
  },
  {
    id: 'react-bits-text-bg',
    name: 'React Bits — Blur-In Typography & Specular Border Glow',
    githubRepo: 'DavidHDev/react-bits',
    category: 'surface-fx',
    aestheticPrinciple: '轻量零依赖的排版入场与镜面边缘响应：焦外渐清（静态零 filter）+ 1px 光标追随边缘微光 + 级联节奏',
    forgeflowPrimitives: ['[data-ff-blur-in]', '[data-ff-glow-border]', '[data-ff-stagger-group]', '[data-ff-text-reveal]'],
    physicsSpec: '380ms cubic-bezier(0.22,1,0.36,1) 一次性入场，落位后 filter:none 零常驻合成开销',
    restraintRule: 'blur-in 仅用于首屏主视觉/标题；stagger-group 单组最多级联 8 个子元素',
  },
  {
    id: 'aceternity-spatial-cards',
    name: 'Aceternity UI — Spatial Depth Cards & Sliding Docks',
    githubRepo: 'aceternity/ui',
    category: 'surface-fx',
    aestheticPrinciple: '克制的 ±4.5° 空间景深微倾与 GPU 滑动胶囊切换坞，营造实体陈列台层次',
    forgeflowPrimitives: ['[data-ff-tilt]', '[data-ff-tabs]', '[data-ff-magnetic]', '.ff-glass'],
    physicsSpec: 'translate3d + rotateX/Y（<=4.5deg）+ scaleX 胶囊滑块，输入聚焦时自动锁平防眩晕',
    restraintRule: '严禁对含表单输入或长表格的卡片施加 tilt；magnetic 仅限主 CTA（全页 <= 2 处）',
  },
  {
    id: 'ogl-stripe-shaders',
    name: 'OGL & Stripe WebGL Atmospheric Shaders',
    githubRepo: 'oframe/ogl · stripe.com/mesh-gradient',
    category: 'shader-3d',
    aestheticPrinciple: '纯片元着色器驱动的丝绸极光与四极有机渐变，以低饱和流动氛围衬托清晰排版而非抢夺正文焦点',
    forgeflowPrimitives: ['canvas[data-ff-webgl="mesh"]', 'canvas[data-ff-webgl="aurora"]', '[data-ff-aurora-bg]'],
    physicsSpec: 'GLSL ES 1.00 双倍频 fBM + 4极混合 + 抗色带微噪点，DPR <= 2，离屏 IntersectionObserver 0% GPU 休眠',
    restraintRule: '仅作 Hero 主舞台或高对比卡片衬底，确保叠加文字对比度 >= 4.5:1',
  },
  {
    id: 'cobe-orthographic-globe',
    name: 'Cobe — 5KB Orthographic Interactive 3D Globe',
    githubRepo: 'shuding/cobe',
    category: 'shader-3d',
    aestheticPrinciple: '轻量级 Fibonacci 点阵地球仪配菲涅尔大气边与跨洲飞线脉冲，直观表达全球网络与实时流动性',
    forgeflowPrimitives: ['canvas[data-ff-globe]', 'mountInteractiveGlobe()'],
    physicsSpec: '正交投影 + 惯性拖拽阻尼 + ResizeObserver 尺寸缓存 + 低功耗设备自动降点密度',
    restraintRule: '仅限全球交易、跨境支付、边缘云等具备地理/网络叙事的产品，单页最多 1 个',
  },
  {
    id: 'three-procedural-geometry',
    name: 'Three.js / R3F — Procedural Wireframe & Bokeh Geometry',
    githubRepo: 'mrdoob/three.js · pmndrs/react-three-fiber',
    category: 'shader-3d',
    aestheticPrinciple: '零外部重模型包依赖的程序化 3D 几何体：双晶多面体、波浪拓扑网格、陀螺仪光环与散景星云',
    forgeflowPrimitives: ['canvas[data-ff-webgl="prism"]', 'canvas[data-ff-webgl="ribbon"]', 'canvas[data-ff-webgl="rings"]', 'canvas[data-ff-webgl="cosmos"]'],
    physicsSpec: 'WebGL 1.0 顶点透视投影 + 深度雾化着色 + 光标视差阻尼，内置 Canvas2D 无缝降级',
    restraintRule: '严格遵守单渲染器法则（一个 canvas 绝不混用 WebGL 与自定义 2D 循环），单页最多 1 个 3D 舞台',
  },
  {
    id: 'gsap-lenis-choreography',
    name: 'GSAP ScrollTrigger & Lenis — Scroll & FLIP Choreography',
    githubRepo: 'greensock/GSAP · darkroomengineering/lenis',
    category: 'scroll-choreography',
    aestheticPrinciple: '叙事节奏与空间连续性：顶部阅读进度细线、±24px 限幅视差与列表筛选零跳变 FLIP 变形',
    forgeflowPrimitives: ['[data-ff-scroll-progress]', '[data-ff-parallax]', 'animateFlipLayout()', '[data-ff-ticker]'],
    physicsSpec: 'scroll 监听 passive:true + 单帧 RAF 合批，FLIP 限制 <= 48 项防主线程卡顿，reduced-motion 自动直达终态',
    restraintRule: '视差仅用于品牌叙事装饰层；列表筛选优先使用 FLIP 保证视觉锚点连续',
  },
];

const MOTION_3D_LIBRARY_MAP = new Map<string, Motion3dLibraryEntry>(
  MOTION_3D_LIBRARY.map((item) => [item.id, item])
);

export const ICON_AESTHETIC_LIBRARY: readonly IconAestheticEntry[] = [
  {
    id: 'lucide',
    name: 'Lucide Icons（24×24 精密均一线性图标）',
    githubRepo: 'lucide-icons/lucide',
    strokeGeometry: '24×24 网格、1.75–2px 统一线宽、round 端点/拐角，与 shadcn/ui & Linear 视觉零割裂',
    bestDomains: '现代 SaaS、Web3 金融终端、AI 产品官网、开发者控制台',
    fallbackRule: '优先使用内置 `<i data-ff-icon="<name>"></i>`（内置 78+ Lucide 比例矢量图标 + 语义别名自动兜底，绝不留空框或 Emoji）',
  },
  {
    id: 'phosphor',
    name: 'Phosphor Icons（6 档字重人文/双色图标）',
    githubRepo: 'phosphor-icons/core',
    strokeGeometry: 'Thin / Light / Regular / Bold / Fill / Duotone 六级视觉字重，精准匹配衬线/高奢或消费级温暖排版',
    bestDomains: '高奢人文画册、消费级学习/健康应用、创意品牌与内容出版',
    fallbackRule: '高奢/画册页使用细线 `stroke-width: 1.4` 精致图标；消费级应用配合微圆润色底胶囊承载图标',
  },
  {
    id: 'tabler',
    name: 'Tabler Icons（6,500+ 全业务覆盖仪表盘图标）',
    githubRepo: 'tabler/tabler-icons',
    strokeGeometry: '24×24 网格、2px 精密几何轮廓，覆盖财务/运维/物流/医疗等长尾专业语义',
    bestDomains: '高密度 ERP / FinOps / 运维监控 / 医疗与企业级中后台',
    fallbackRule: '禁止在密集表格操作列塞入过大图标（统一 15–16px），并配 `aria-label` 或 tooltip 清晰可读',
  },
  {
    id: 'heroicons',
    name: 'Heroicons（Tailwind Labs 商业信任图标）',
    githubRepo: 'tailwindlabs/heroicons',
    strokeGeometry: '24px Outline（主导航/卡片）+ 20px Solid（按钮/状态徽章）双尺寸光学补偿',
    bestDomains: 'Stripe / Mercury 风格金融科技、企业支付与 B2B 官网',
    fallbackRule: '状态提示与主 CTA 使用清晰对比图标，绝不与正文混用杂乱的多色贴纸图',
  },
  {
    id: 'simple-icons-iconify',
    name: 'Simple Icons + Iconify（品牌徽标与 20 万+ 聚合引擎）',
    githubRepo: 'simple-icons/simple-icons · iconify/iconify',
    strokeGeometry: '精准品牌单色矢量徽标（GitHub / Wallet / Payment / Cloud）+ 按需 Tree-Shake',
    bestDomains: '生态集成墙、登录/支付渠道徽标、跨框架多图标体系项目',
    fallbackRule: '品牌或资产徽标若无外部图片资源，必须用高精致 SVG 几何徽标或带首字母的语义色彩徽章（严禁破损 `<img>` 或空白占位框）',
  },
];

export const INTERACTION_DESIGN_LIBRARY: readonly InteractionDesignEntry[] = [
  {
    id: 'linear-cmdk-keyboard',
    name: 'Linear CMDK 快捷命令面板与键盘优先交互',
    githubRepo: 'pacocoursey/cmdk',
    category: 'command-nav',
    uxPrinciple: '高频用户通过 `⌘K` / `Ctrl+K`、`/` 搜索聚焦、`↑/↓/Enter/Esc` 零鼠标完成检索与跳转，成倍提升操作效率',
    forgeflowPrimitives: ['[data-ff-cmdk]', '.ff-kbd', 'ForgeFlowUI.openOverlay()'],
    antiPattern: '禁止把核心高频动作藏在 3 层折叠菜单里，禁止弹窗不支持 Esc 关闭或丢失焦点归位',
  },
  {
    id: 'sonner-optimistic-undo',
    name: 'Sonner 乐观更新与可撤销微反馈',
    githubRepo: 'emilkowalski/sonner',
    category: 'feedback-recovery',
    uxPrinciple: '非破坏性变更先立即反馈（<50ms 乐观更新）再由底部堆叠 Toast 提供 5s「撤销」后悔药，取代生硬的 `window.confirm` 弹窗',
    forgeflowPrimitives: ['ForgeFlowUI.toast(msg, { type, actionLabel, onAction })', '[data-ff-copy]'],
    antiPattern: '禁止点击操作后无任何反馈，禁止用原生 `alert()`/`confirm()` 打断用户心流',
  },
  {
    id: 'vaul-progressive-disclosure',
    name: 'Vaul 渐进式披露抽屉与手风琴',
    githubRepo: 'emilkowalski/vaul · radix-ui/primitives',
    category: 'progressive-disclosure',
    uxPrinciple: '首屏只暴露 20% 最高频核心决策，次级详情/配置/审计日志通过右侧滑出抽屉或平滑手风琴按需展开，保持画布呼吸感',
    forgeflowPrimitives: ['[data-ff-drawer-open]', '[data-ff-modal-open]', '[data-ff-accordion]', '[data-ff-close]'],
    antiPattern: '禁止把 20 个表单字段与长说明一次性堆满首屏，禁止手风琴点击无状态切换',
  },
  {
    id: 'stripe-direct-manipulation',
    name: 'Stripe / OKX 实时直觉操纵与即时反馈',
    githubRepo: 'stripe.com · raycast.com',
    category: 'direct-manipulation',
    uxPrinciple: '提供 25%/50%/MAX 快捷胶囊、滑动条与实时费率/收益联动演算，输入即出结果，一键复制伴随图标 `copy -> check` 形态确认',
    forgeflowPrimitives: ['[data-ff-tabs]', '[data-ff-copy]', '[data-ff-ticker]', 'animateSpring()'],
    antiPattern: '禁止让用户手填一长串数字再点提交才看到计算结果，禁止假按钮点了没反应',
  },
  {
    id: 'radix-accessible-continuity',
    name: 'Radix / Reka UI 无障碍状态机与连续性',
    githubRepo: 'radix-ui/primitives · unovue/reka-ui',
    category: 'accessibility',
    uxPrinciple: '完整的 `idle / loading / ready / empty / error` 视觉状态闭环：空态带引导行动按钮、错误态带一键重试、焦点环 `:focus-visible` 清晰且筛选切换用 FLIP 保持视觉锚点',
    forgeflowPrimitives: ['.ff-empty', 'animateFlipLayout()', 'withViewTransition()', 'aria-expanded/aria-selected'],
    antiPattern: '禁止筛选无结果时渲染一片死白，禁止列表重排时生硬闪跳丢失阅读位置',
  },
];

const ICON_AESTHETIC_MAP = new Map<IconLibraryId, IconAestheticEntry>(
  ICON_AESTHETIC_LIBRARY.map((item) => [item.id, item])
);
const INTERACTION_DESIGN_MAP = new Map<string, InteractionDesignEntry>(
  INTERACTION_DESIGN_LIBRARY.map((item) => [item.id, item])
);

export function listMotion3dLibrary(): readonly Motion3dLibraryEntry[] {
  return MOTION_3D_LIBRARY;
}

export function listWebglStagePresets(): readonly WebglStagePresetSpec[] {
  return WEBGL_STAGE_PRESETS;
}

export function listIconAestheticLibrary(): readonly IconAestheticEntry[] {
  return ICON_AESTHETIC_LIBRARY;
}

export function listInteractionDesignLibrary(): readonly InteractionDesignEntry[] {
  return INTERACTION_DESIGN_LIBRARY;
}

export interface WebsiteStyleFamily {
  id: string;
  name: string;
  shortName: string;
  exemplars: string;
  keywords: RegExp;
  defaultDials: DesignDials;
  layoutPatternId: LayoutPatternId;
  surfaceMaterialId: SurfaceMaterialId;
  recommendedWebglPreset: WebglStagePresetId;
  recommendedIconStyleId: IconLibraryId;
  interactionPatternIds: readonly string[];
  motionLibraryIds: readonly string[];
  recommendedEffects: readonly string[];
  surfacePhysics: string;
  sectionFlowBlueprint: string;
  cardVisualDensityRecipe: string;
  motionChoreographyRecipe: string;
}

export const STYLE_FAMILIES: readonly WebsiteStyleFamily[] = [
  {
    id: 'obsidian-web3-liquidity',
    name: '黑曜石流体金融终端风 (Obsidian Web3 & Liquidity Flagship)',
    shortName: '黑曜石流体金融风',
    exemplars: 'OKX · Phantom · Uniswap · Raycast',
    keywords: /虚拟币|加密|行情|交易所|链上|钱包|代币|合约|web3|crypto|defi|nft|token|dex|swap|blockchain/i,
    defaultDials: { variance: 9, motion: 9, density: 6 },
    layoutPatternId: 'asymmetric-split-stage',
    surfaceMaterialId: 'obsidian-glass',
    recommendedWebglPreset: 'globe',
    recommendedIconStyleId: 'lucide',
    interactionPatternIds: ['stripe-direct-manipulation', 'sonner-optimistic-undo', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    motionLibraryIds: ['cobe-orthographic-globe', 'three-procedural-geometry', 'magic-ui-spotlight', 'react-bits-text-bg', 'emil-motion-primitives'],
    recommendedEffects: ['[data-ff-grid-bg]', '[data-ff-marquee]', '[data-ff-tabs]', '[data-ff-beam]', '[data-ff-glow-border]', '[data-ff-spotlight]', '[data-ff-blur-in]', 'canvas[data-ff-globe]', '.ff-bento', '.ff-pressable'],
    surfacePhysics:
      'Deep obsidian layered surfaces with 1px top-edge specular glass highlight (box-shadow: inset 0 1px 0 rgba(255,255,255,0.09), 0 20px 40px -14px rgba(0,0,0,0.6)), concentric radii (outer 18px / inner 10px), high-contrast bespoke primary/accent hue invented for the brand (avoid repetitive default sky-cyan!), and semantic up/down tabular-nums.',
    sectionFlowBlueprint:
      'Top Live Quote Marquee ([data-ff-marquee]) -> Asymmetric 1.1fr/0.9fr Split Hero (Left: Eyebrow + Balanced H1 + Dual CTAs + 3 Inline Trust KPIs; Right: Visible 3D Globe/Prism Stage + Multi-Layer Instrument Card with Gradient SVG Area Chart & Bid/Ask Depth Bars) -> Searchable Market Matrix (6-8 Rich Asset Cards with Area Sparklines & 24h Range Bars) -> Dual-Card Pay ⇄ Receive Swap Console (25%/50%/MAX pills + live rate & fee breakdown) -> Asymmetric Bento Architecture Advantage Grid (span-2 vault/latency SVG schematic + span-1 cards) -> 4-Column Tabular KPI Archive ([data-ff-ticker]) -> Single Clean Disclaimer Footer.',
    cardVisualDensityRecipe:
      'Every market card MUST include symbol badge, price, 24h % pill, 24h low-high progress bar, and a <linearGradient>-filled SVG area sparkline; every Bento feature card MUST include an inline SVG schematic (multi-sig custody layers, ms-latency comparison bars, or liquidity routing nodes).',
    motionChoreographyRecipe:
      'Mount mountInteractiveGlobe(canvas) (with pulsing flight arcs) OR mountWebglStage(canvas, { preset: "prism" }) in a visible >=300px Hero stage; [data-ff-marquee] live top ticker; [data-ff-beam] 1.5px laser rim on Hero instrument card & Swap console; [data-ff-spotlight][data-ff-tilt] on Bento/market cards; [data-ff-magnetic] on primary Hero CTA; animateFlipLayout() on market search/filter; gentle 2.8s simulated live quote micro-pulse.',
  },
  {
    id: 'linear-spatial-product',
    name: '精密暗色空间产品风 (Linear / Vercel / Resend Spatial Craft)',
    shortName: '暗色精密空间产品风',
    exemplars: 'Linear · Vercel · Resend · Supabase',
    keywords: /ai\s*官网|智能体|开发者|云平台|引擎|基础设施|编译器|工作流官网|agent|devtools|sdk|cloud|saas\s*landing|ai\s*product/i,
    defaultDials: { variance: 8, motion: 8, density: 6 },
    layoutPatternId: 'bento-feature-matrix',
    surfaceMaterialId: 'obsidian-glass',
    recommendedWebglPreset: 'ribbon',
    recommendedIconStyleId: 'lucide',
    interactionPatternIds: ['linear-cmdk-keyboard', 'stripe-direct-manipulation', 'sonner-optimistic-undo', 'radix-accessible-continuity'],
    motionLibraryIds: ['three-procedural-geometry', 'react-bits-text-bg', 'magic-ui-spotlight', 'emil-motion-primitives'],
    recommendedEffects: ['[data-ff-grid-bg]', '[data-ff-shimmer]', '[data-ff-blur-in]', '[data-ff-glow-border]', '[data-ff-tabs]', '[data-ff-beam]', '[data-ff-spotlight]', 'canvas[data-ff-webgl="ribbon"]', '.ff-bento', '.ff-glass'],
    surfacePhysics:
      'Architectural dark graphite surface elevation with 1px translucent hairline borders (rgba(255,255,255,0.08)) + top inner sheen (inset 0 1px 0 rgba(255,255,255,0.08)), concentric radii (outer 16px / inner 10px), crisp high-contrast headlines, muted secondary typography, and a bespoke brand-specific accent hue.',
    sectionFlowBlueprint:
      'Sticky Minimal Glass Nav -> Split or Centered Stage Hero (Headline + Command/Action Bar + Visible 3D WebGL Prism/Cosmos Stage or Interactive Product Preview Frame with [data-ff-beam]) -> Ecosystem/Telemetry Marquee -> Asymmetric 3-Column Bento Grid (span-2 Interactive Workflow Diagram + span-1 Latency/Security Cards) -> Live Interactive Sandbox Section -> Tabular Benchmark Metrics -> Crisp Technical Footer.',
    cardVisualDensityRecipe:
      'Embed interactive keyboard-shortcut kbd badges, live status-beacon pills, mini terminal trace snippets, and SVG pipeline/latency graphs inside Bento cards — zero text-only tall empty boxes.',
    motionChoreographyRecipe:
      'Mount mountWebglStage(canvas, { preset: "prism" | "cosmos" }) in Hero; [data-ff-beam] on flagship preview frame; [data-ff-spotlight] cursor light across Bento grid; animateFlipLayout + withViewTransition on interactive tabs/filters; [data-ff-ticker] on benchmark metrics.',
  },
  {
    id: 'stripe-atmospheric-fintech',
    name: '高信誉流体商业品牌风 (Stripe / Mercury Trust & Aurora)',
    shortName: '流体极光高信誉商业风',
    exemplars: 'Stripe · Mercury · Ramp · Brex',
    keywords: /支付官网|跨境|金融科技|企业服务官网|结算平台|银行|财资|fintech|payment|treasury|b2b\s*landing|enterprise\s*landing/i,
    defaultDials: { variance: 8, motion: 7, density: 6 },
    layoutPatternId: 'asymmetric-split-stage',
    surfaceMaterialId: 'alabaster-optical',
    recommendedWebglPreset: 'mesh',
    recommendedIconStyleId: 'heroicons',
    interactionPatternIds: ['stripe-direct-manipulation', 'vaul-progressive-disclosure', 'sonner-optimistic-undo', 'radix-accessible-continuity'],
    motionLibraryIds: ['ogl-stripe-shaders', 'magic-ui-spotlight', 'emil-motion-primitives', 'gsap-lenis-choreography'],
    recommendedEffects: ['[data-ff-aurora-bg]', '[data-ff-scroll-progress]', '[data-ff-tabs]', '[data-ff-spotlight]', '[data-ff-glow-border]', '[data-ff-ticker]', 'canvas[data-ff-webgl="mesh"]', '.ff-bento'],
    surfacePhysics:
      'Crisp daylight alabaster (#f8fafc) paired with high-contrast deep slate-navy (#0f172a) showcase island, multi-layer optical shadows (0 1px 2px rgba(15,23,42,0.04), 0 12px 28px -8px rgba(15,23,42,0.08)), concentric radii (16px outer / 10px inner), authoritative cobalt-teal (#0284c7) & emerald (#0d9488).',
    sectionFlowBlueprint:
      'Clean Trust Nav -> Split Hero (Value Prop + ROI Metrics | GPU Aurora Shader Backdrop + Floating Multi-Currency Settlement Card) -> Enterprise Proof Strip -> Asymmetric Bento Capability Suite (span-2 Live Fee/FX Calculator + span-1 Compliance/API Cards) -> Interactive Cost/ROI Simulator -> Tabular SLA Metrics -> Footer.',
    cardVisualDensityRecipe:
      'Include real-time FX/fee breakdown rows, SVG cashflow area curves, compliance status check-pills, and mini API payload cards.',
    motionChoreographyRecipe:
      'Mount mountWebglStage(canvas, { preset: "aurora" }) behind Hero card; [data-ff-spotlight] on Bento cards; [data-ff-ticker] on volume/SLA metrics; animateFlipLayout on scenario toggles.',
  },
  {
    id: 'apple-cinematic-hardware',
    name: '工业极简旗舰硬件风 (Apple / Teenage Engineering Showcase)',
    shortName: '工业极简旗舰硬件风',
    exemplars: 'Apple · Teenage Engineering · Nothing',
    keywords: /硬件|数码|耳机|穿戴|汽车|新能源|机器人|无人机|相机|手机|旗舰产品|hardware|device|ev|robotics|wearable/i,
    defaultDials: { variance: 9, motion: 8, density: 4 },
    layoutPatternId: 'dock-showcase-stage',
    surfaceMaterialId: 'obsidian-glass',
    recommendedWebglPreset: 'rings',
    recommendedIconStyleId: 'lucide',
    interactionPatternIds: ['stripe-direct-manipulation', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    motionLibraryIds: ['three-procedural-geometry', 'gsap-lenis-choreography', 'react-bits-text-bg', 'emil-motion-primitives'],
    recommendedEffects: ['[data-ff-scroll-progress]', '[data-ff-parallax]', '[data-ff-blur-in]', '[data-ff-tabs]', '[data-ff-ticker]', 'canvas[data-ff-webgl="rings"]', '.ff-bento'],
    surfacePhysics:
      'Machined anodized aluminum (#f5f5f7) or studio OLED (#0a0a0c), wide-tracked mono spec labels, 24px outer Bento cards with 14px inner modules, zero clutter, razor-sharp typographic contrast.',
    sectionFlowBlueprint:
      'Minimal Product Bar -> Dramatic Stage Hero (Product Title + 3D Interactive Prism/Model Stage + Key Spec Trio) -> Apple-Style Asymmetric Bento Spec Matrix (6-8 cells mixing huge numeric specs, SVG acoustic/thermal curves, and material closeups) -> Interactive Configurator / Comparison Matrix -> Tech Specs Ledger -> Footer.',
    cardVisualDensityRecipe:
      'Mix oversized tabular spec callouts (e.g. "0.4ms", "48dB") with SVG frequency/battery curves and tactile finish swatches.',
    motionChoreographyRecipe:
      'Hero 3D stage (mountWebglStage or local Three.js); [data-ff-reveal] staggered Bento cells; withViewTransition on finish/edition switcher; [data-ff-ticker] on engineering specs.',
  },
  {
    id: 'luxury-editorial-atelier',
    name: '高奢人文画册风 (Aesop / Monocle / Aman Editorial)',
    shortName: '高奢人文杂志画册风',
    exemplars: 'Aesop · Monocle · Kinfolk · Bottega',
    keywords: /奢侈|香氛|护肤|酒店|建筑|画廊|家居|茶|咖啡品牌|杂志|出版|美学|luxury|atelier|fashion|architecture|hospitality|editorial/i,
    defaultDials: { variance: 7, motion: 5, density: 3 },
    layoutPatternId: 'editorial-spread',
    surfaceMaterialId: 'archival-paper',
    recommendedWebglPreset: 'none',
    recommendedIconStyleId: 'phosphor',
    interactionPatternIds: ['vaul-progressive-disclosure', 'radix-accessible-continuity', 'sonner-optimistic-undo'],
    motionLibraryIds: ['emil-motion-primitives', 'gsap-lenis-choreography', 'react-bits-text-bg'],
    recommendedEffects: ['[data-ff-scroll-progress]', '[data-ff-text-reveal]', '[data-ff-reveal]', '[data-ff-stagger-group]', '[data-ff-tabs]', '.ff-surface-hairline', '.ff-pressable'],
    surfacePhysics:
      'Warm archival paper (#faf7f2) & soft stone (#f1ece3), warm ink (#1c1917), champagne bronze (#8c6d46) & deep forest (#1f4d3a), subtle 1px warm hairlines (#e3dcd0), restrained 6px-8px radii, generous 88-112px vertical rhythm.',
    sectionFlowBlueprint:
      'Editorial Masthead -> Asymmetric Editorial Split Hero (Serif Headline + Narrative Lead | Framed Botanical/Architectural Visual Card) -> Curated Collection Gallery (Filter Pills + Asymmetric Aspect Cards) -> Craftsmanship Story & Ingredient/Material Spec Ledger -> Reservation / Tasting / Inquiry Drawer -> Colophon Footer.',
    cardVisualDensityRecipe:
      'Pair tactile metadata tags (origin, notes, dimensions, year), hairline spec dividers, and framed vector/monogram motifs.',
    motionChoreographyRecipe:
      'Calm 360ms cubic-bezier(0.22, 1, 0.36, 1) [data-ff-reveal]; animateFlipLayout on collection filter; withViewTransition on detail drawer — ZERO neon beams or spinning 3D gimmicks.',
  },
  {
    id: 'playful-tactile-consumer',
    name: '灵动触感消费级应用风 (Clay & Tactile Consumer)',
    shortName: '灵动触感消费应用风',
    exemplars: 'Duolingo · Headspace · Arc · Linear Mobile',
    keywords: /教育|学习|儿童|宠物|社交|习惯|打卡|健身|健康生活|音乐|播客|美食|菜谱|edtech|pet|habit|social|wellness|fitness/i,
    defaultDials: { variance: 7, motion: 7, density: 5 },
    layoutPatternId: 'dock-showcase-stage',
    surfaceMaterialId: 'tactile-clay',
    recommendedWebglPreset: 'aurora',
    recommendedIconStyleId: 'phosphor',
    interactionPatternIds: ['sonner-optimistic-undo', 'stripe-direct-manipulation', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    motionLibraryIds: ['emil-motion-primitives', 'aceternity-spatial-cards', 'ogl-stripe-shaders', 'react-bits-text-bg'],
    recommendedEffects: ['[data-ff-tabs]', '[data-ff-ticker]', '[data-ff-stagger-group]', '[data-ff-reveal]', 'canvas[data-ff-webgl="aurora"]', '.ff-bento', '.ff-pressable'],
    surfacePhysics:
      'Warm cream canvas (#fffcf7), crisp white cards (#ffffff) with tactile dual shadows (inset 0 -2px 0 rgba(0,0,0,0.04), 0 6px 18px rgba(24,24,27,0.06)), concentric 20px outer / 12px inner radii, energetic coral/emerald/amber accents with >=4.5:1 text contrast.',
    sectionFlowBlueprint:
      'Friendly Pill Nav -> Interactive Try-It-First Hero (Progress Streak + Instant Action Card) -> Category Filter Pills + Tactile Card Grid -> Progress/Achievement Bento Strip (SVG Ring Charts & Streak Bars) -> Detail Modal -> Footer.',
    cardVisualDensityRecipe:
      'Embed SVG circular progress rings, streak flame/badge counters, category pills, and completion micro-meters.',
    motionChoreographyRecipe:
      'Spring physics animateSpring on progress rings; animateFlipLayout on category filter; tactile active:scale(0.97) press controls; [data-ff-ticker] on streak counters.',
  },
  {
    id: 'neo-brutalist-creative',
    name: '先锋独立设计工作室风 (Neo-Brutalist Creative Studio)',
    shortName: '先锋新粗野工作室风',
    exemplars: 'Gumroad · Figma Config · Teenage Studio · Awwwards Indie',
    keywords: /创意工作室|独立游戏|黑客松|潮流|艺术展|音乐节|作品集|投票|活动官网|brutalist|indie|hackathon|festival|creative\s*agency/i,
    defaultDials: { variance: 9, motion: 7, density: 5 },
    layoutPatternId: 'bento-feature-matrix',
    surfaceMaterialId: 'ink-brutalist',
    recommendedWebglPreset: 'none',
    recommendedIconStyleId: 'simple-icons-iconify',
    interactionPatternIds: ['sonner-optimistic-undo', 'stripe-direct-manipulation', 'radix-accessible-continuity'],
    motionLibraryIds: ['magic-ui-spotlight', 'emil-motion-primitives'],
    recommendedEffects: ['[data-ff-marquee]', '[data-ff-tabs]', '[data-ff-magnetic]', '.ff-bento', '.ff-pressable'],
    surfacePhysics:
      'Warm off-white (#fffdf5), bold 2px ink borders (#18181b), hard offset shadows (4px 4px 0 #18181b), crisp 6px radii, high-impact crimson (#be123c) / cobalt (#1d4ed8) / acid-lime accents.',
    sectionFlowBlueprint:
      'Bold Sticker Header -> Kinetic Marquee Tape ([data-ff-marquee]) -> Asymmetric Poster Grid Hero -> Filterable Showcase Matrix -> Interactive Schedule/Ticket/Vote Console -> Bold Colophon.',
    cardVisualDensityRecipe:
      'Numbered index stamps, bold tag pills, hard-framed SVG geometric badges, and interactive vote/ticket counters.',
    motionChoreographyRecipe:
      '[data-ff-marquee] kinetic ticker tape; snappy 160ms translate(-2px,-2px) shadow-shift hover; animateFlipLayout on tag filtering; [data-ff-magnetic] on primary sticker CTA.',
  },
  {
    id: 'calm-saas-workbench',
    name: '现代高效 SaaS 工作台风 (Notion / Linear / Attio Workbench)',
    shortName: '现代高效 SaaS 工作台风',
    exemplars: 'Attio · Notion · Height · Cal.com',
    keywords: /协作|项目管理|工单|客户管理|crm|看板|日程|预约|知识库|文档|笔记|客服|oa|hr|saas|workspace|kanban|booking/i,
    defaultDials: { variance: 5, motion: 5, density: 7 },
    layoutPatternId: 'command-workbench',
    surfaceMaterialId: 'alabaster-optical',
    recommendedWebglPreset: 'none',
    recommendedIconStyleId: 'lucide',
    interactionPatternIds: ['linear-cmdk-keyboard', 'sonner-optimistic-undo', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    motionLibraryIds: ['emil-motion-primitives', 'aceternity-spatial-cards'],
    recommendedEffects: ['[data-ff-tabs]', '[data-ff-ticker]', '.ff-surface-hairline', '.ff-pressable', '.ff-tabular'],
    surfacePhysics:
      'Low-fatigue warm neutral canvas (#f6f6f4), pure white surface (#ffffff), crisp 1px border (#e4e4df), concentric 12px outer / 8px inner radii, deep slate-blue (#1e3a5f) & teal (#0d9488) semantic accents.',
    sectionFlowBlueprint:
      'Compact Top Action Bar (Search + Filter Pills + Primary Create Action) -> 3-4 KPI Summary Strip -> Primary Interactive Workbench (Kanban / Timeline / Master-Detail Split) -> Slide-Over Detail & Audit Drawer.',
    cardVisualDensityRecipe:
      'Status beacon pills, priority tags, relative timestamps, assignee/category chips, and inline quick-status transition buttons.',
    motionChoreographyRecipe:
      'Functional motion first: animateFlipLayout on status/filter transitions; withViewTransition on view/tab switches; [data-ff-ticker] on summary counters — ZERO gratuitous 3D globes.',
  },
  {
    id: 'swiss-precision-terminal',
    name: '高密度专业数据与运维终端风 (Swiss ERP / FinOps / Medical Console)',
    shortName: '高密度瑞士数据终端风',
    exemplars: 'Bloomberg Web · Grafana · Datadog · Stripe Dashboard',
    keywords: /后台|管理系统|erp|财务|报销|对账|账单|报表|库存|审批|医疗|门诊|监控|运维|日志|告警|admin|backoffice|ledger|ops|billing/i,
    defaultDials: { variance: 2, motion: 2, density: 9 },
    layoutPatternId: 'command-workbench',
    surfaceMaterialId: 'swiss-hairline',
    recommendedWebglPreset: 'none',
    recommendedIconStyleId: 'tabler',
    interactionPatternIds: ['linear-cmdk-keyboard', 'sonner-optimistic-undo', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    motionLibraryIds: ['emil-motion-primitives'],
    recommendedEffects: ['[data-ff-tabs]', '.ff-surface-hairline', '.ff-tabular', '.ff-pressable'],
    surfacePhysics:
      'High-contrast neutral surface (#f4f4f2 / #ffffff or #0b0e13 / #12161c for DevOps), razor-sharp 1px grid hairlines, compact 6px outer / 4px inner radii, zero decorative shadows, 100% tabular-nums numeric alignment.',
    sectionFlowBlueprint:
      'Compact Command Toolbar (Instant Search + Multi-Facet Filters + Export/Create) -> 4-Cell Hairline KPI Ledger -> High-Density Tabular/Card Stream with Inline Status Actions -> Precision Detail Inspector.',
    cardVisualDensityRecipe:
      'Dense key-value telemetry cells, status indicator dots, inline mini spark-bars, and audit trail timestamps.',
    motionChoreographyRecipe:
      'Strict 80-140ms instant feedback, animateFlipLayout (<=48 rows), ZERO decorative 3D canvases, ZERO spinning border beams, ZERO marquees, ZERO magnetic/tilt gimmicks.',
  },
];

function clampDial(n: number): number {
  return Math.max(1, Math.min(10, Math.round(n)));
}

function resolveRecommendedWebglPreset(
  lower: string,
  familyPreset: WebglStagePresetId,
  motionDial: number
): WebglStagePresetId {
  if (motionDial <= 3) return 'none';
  if (/光束|体积光|光柱|beams|light\s*beam|volumetric\s*light/i.test(lower)) return 'beams';
  if (/液态|金属|水银|流体球|liquid|metaball|chrome/i.test(lower)) return 'liquid';
  if (/漩涡|涡流|粒子流|环面|vortex|torus/i.test(lower)) return 'vortex';
  if (/焦散|绸缎|丝绸波|silk|caustic/i.test(lower)) return 'silk';
  if (/地球|全球网络|跨境节点|航线|globe/i.test(lower)) return 'globe';
  if (/四极|流体渐变|mesh\s*gradient|stripe\s*gradient/i.test(lower)) return 'mesh';
  if (/极光|丝绸|aurora/i.test(lower)) return 'aurora';
  if (/星云|星空|散景|银河|cosmos|galaxy/i.test(lower)) return 'cosmos';
  if (/波浪|拓扑|地形|丝带|ribbon|wave\s*grid|topograph/i.test(lower)) return 'ribbon';
  if (/陀螺|雷达|光环|仪表环|rings|radar|gyro/i.test(lower)) return 'rings';
  if (/晶体|棱镜|多面体|prism|crystal/i.test(lower)) return 'prism';
  return familyPreset;
}

/**
 * Dynamically matches the requirement to the closest curated Website Style Family
 * and computes fine-grained `variance`, `motion`, and `density` Design Dials (1–10).
 */
export function resolveDynamicAestheticBlueprint(
  requirement: string,
  designNotes?: string | null
): {
  family: WebsiteStyleFamily;
  dials: DesignDials;
  explicitMotionRequest: boolean;
  layoutPattern: LayoutPatternSpec;
  surfaceMaterial: SurfaceMaterialSpec;
  recommendedWebglPreset: WebglStagePresetId;
  recommendedIconStyle: IconAestheticEntry;
  matchedInteractionPatterns: readonly InteractionDesignEntry[];
  matchedMotionLibraries: readonly Motion3dLibraryEntry[];
  recommendedEffects: readonly string[];
  promptBlock: string;
} {
  const combined = `${requirement}\n${designNotes ?? ''}`;
  const lower = combined.toLowerCase();

  const isExplicitNoAnim = /不要动画|无动画|静态|极速|no\s*animation/i.test(lower);
  const explicitMotionRequest =
    !isExplicitNoAnim &&
    /动画|动效|特效|炫酷|惊艳|粒子|流体|沉浸|3d|webgl|微交互|视差|流光|animation|motion\s*effects|interactive\s*3d|particles|shaders/i.test(
      lower
    );

  const isExplicitShowcase =
    explicitMotionRequest ||
    /官网|落地页|发布页|品牌页|展示站|纯前端|纯web|landing|showcase|hero/i.test(lower);
  const isExplicitAdmin =
    /后台|管理系统|erp|报销|对账|审批流|门诊|挂号|运维台|admin|backoffice/i.test(lower) && !isExplicitShowcase;

  let matched: WebsiteStyleFamily = STYLE_FAMILIES[7]!;
  if (isExplicitAdmin) {
    matched = STYLE_FAMILIES[8]!;
  } else {
    for (const fam of STYLE_FAMILIES) {
      if (fam.keywords.test(lower)) {
        matched = fam;
        break;
      }
    }
    if (isExplicitShowcase && matched.id === 'calm-saas-workbench') {
      matched = STYLE_FAMILIES[1]!;
    }
  }

  let { variance, motion, density } = matched.defaultDials;
  if (explicitMotionRequest) {
    motion = Math.max(motion, 9);
    variance = Math.max(variance, 8);
  }
  if (/极简|留白|克制|安静|呼吸感|minimal|calm|clean|editorial/i.test(lower)) {
    density = Math.min(density, 4);
    if (!explicitMotionRequest) {
      motion = Math.min(motion, 6);
    }
  }
  if (/高密度|紧凑|专业终端|大屏|数据密集|dense|compact|terminal/i.test(lower)) {
    density = Math.max(density, 8);
  }
  if (isExplicitNoAnim) {
    motion = 2;
  }

  const dials: DesignDials = {
    variance: clampDial(variance),
    motion: clampDial(motion),
    density: clampDial(density),
  };

  const spacingRule =
    dials.density <= 4
      ? 'Spacious Editorial Scale (section padding 88–108px, card padding 28–34px, generous whitespace)'
      : dials.density >= 8
        ? 'High-Density Precision Scale (section padding 20–32px, card/cell padding 12–16px, 1px hairline dividers)'
        : 'Rich Balanced Showcase Scale (section padding 64–80px, card padding 22–26px, zero empty dead zones)';

  const layoutPattern = LAYOUT_PATTERNS[matched.layoutPatternId];
  const surfaceMaterial = SURFACE_MATERIALS[matched.surfaceMaterialId];
  const basePreset: WebglStagePresetId =
    explicitMotionRequest && matched.recommendedWebglPreset === 'none'
      ? 'beams'
      : matched.recommendedWebglPreset;
  const recommendedWebglPreset = resolveRecommendedWebglPreset(lower, basePreset, dials.motion);
  const recommendedIconStyle = ICON_AESTHETIC_MAP.get(matched.recommendedIconStyleId) ?? ICON_AESTHETIC_LIBRARY[0]!;
  const matchedInteractionPatterns = matched.interactionPatternIds
    .map((id) => INTERACTION_DESIGN_MAP.get(id))
    .filter((entry): entry is InteractionDesignEntry => Boolean(entry));
  const matchedMotionLibraries = matched.motionLibraryIds
    .map((id) => MOTION_3D_LIBRARY_MAP.get(id))
    .filter((entry): entry is Motion3dLibraryEntry => Boolean(entry))
    .filter((entry) => (dials.motion <= 3 ? entry.category !== 'shader-3d' : true));

  const baseEffects =
    dials.motion <= 3
      ? matched.recommendedEffects.filter(
          (e) => !/webgl|globe|parallax|beam|marquee|shimmer|magnetic|tilt|blur-in|glow-border/.test(e)
        )
      : matched.recommendedEffects;
  const richEffectsBoost = explicitMotionRequest
    ? [
        '[data-ff-3d-stage]',
        '[data-ff-scroll-scale]',
        '[data-ff-curtain]',
        '[data-ff-blur-in]',
        '[data-ff-glow-border]',
        '[data-ff-spotlight]',
        '[data-ff-stagger-group]',
        '[data-ff-tabs]',
        '[data-ff-ticker]',
        '[data-ff-scroll-progress]',
      ]
    : [];
  const recommendedEffects = Array.from(new Set([...baseEffects, ...richEffectsBoost]));

  const webglStageGuide =
    recommendedWebglPreset === 'none'
      ? 'NONE (Calm/Precision Domain — keep 0 WebGL canvases; optionally use zero-WebGL `[data-ff-3d-stage]` perspective window or crisp 140ms micro-transitions).'
      : recommendedWebglPreset === 'globe'
        ? '`canvas[data-ff-globe]` (WebGL Cobe 3D globe with real world continents & arcs — prefer `.ff-3d-card-accent` corner Bento accent or `.ff-3d-stage-seamless`; single-renderer law)'
        : `\`canvas[data-ff-webgl="${recommendedWebglPreset}"]\` (Built-in 120fps studio WebGL preset "${recommendedWebglPreset}"; available presets: beams | mesh | liquid | prism | rings | ribbon | silk | aurora | cosmos | vortex; integrate organically via .ff-3d-ambient-bg [data-ff-mode="ambient"], .ff-3d-card-accent [data-ff-mode="accent"], or .ff-3d-stage-seamless; single-renderer law)`;

  const motionLibrarySummary = matchedMotionLibraries
    .map((lib) => `${lib.name} (${lib.githubRepo} -> ${lib.forgeflowPrimitives.slice(0, 3).join(', ')})`)
    .join(' | ');
  const interactionSummary = matchedInteractionPatterns
    .map((p) => `${p.name} (${p.githubRepo}: ${p.uxPrinciple})`)
    .join(' | ');

  const promptLines = [
    `Dynamic Aesthetic, Interaction & Motion Intelligence Profile (Matched Family: ${matched.name} | Exemplars: ${matched.exemplars}):`,
    `- Computed Design Dials: Variance=${dials.variance}/10 | Motion=${dials.motion}/10 | Density=${dials.density}/10 -> ${spacingRule}`,
    `- Layout Architecture [${layoutPattern.name}]: ${layoutPattern.gridFormula} | Above-the-Fold: ${layoutPattern.aboveTheFoldRule} | Responsive: ${layoutPattern.responsiveCollapse}`,
    `- Optical Surface Material [${surfaceMaterial.name}]: ${surfaceMaterial.lightingPhysics} | Radii: ${surfaceMaterial.radiusMath} | Image Outlines: ${surfaceMaterial.imageOutlineRule}`,
    `- Surface & Optical Craft Physics: ${matched.surfacePhysics} STRICTLY obey Concentric Border Radius math (R_outer = R_inner + padding), apply -webkit-font-smoothing: antialiased, text-wrap: balance on headings, tabular-nums on all metrics, and tactile active:scale(0.96) on buttons.`,
    `- Icon Aesthetic System [${recommendedIconStyle.name} · ${recommendedIconStyle.githubRepo}]: ${recommendedIconStyle.strokeGeometry}. ZERO-EMPTY-ICON LAW: ${recommendedIconStyle.fallbackRule} — NEVER render empty icon boxes, broken <img> placeholders, jagged hand-drawn SVG scribbles, or raw Emoji as UI icons.`,
    `- Flagship Interaction Design Architecture (UX Multiplier): ${interactionSummary}`,
    `- Curated Open-Source Motion & 3D Aesthetic References: ${motionLibrarySummary || 'Emil Kowalski Snappy Physics (140ms ease-out, zero overshoot)'}`,
    `- Recommended Hero 3D / Shader Stage: ${webglStageGuide}`,
    `- Pre-Built Motion & Layout Primitives to Compose: ${recommendedEffects.join(', ')} (all GPU-composited in /motion-kit.css & /motion-kit.js with automatic prefers-reduced-motion fallback).`,
    `- Page Section Narrative Flow: ${matched.sectionFlowBlueprint}`,
    `- Anti-Empty-Card Visual Richness Recipe: ${matched.cardVisualDensityRecipe}`,
    `- Calibrated Motion & 3D Choreography: ${matched.motionChoreographyRecipe}`,
  ];

  if (explicitMotionRequest) {
    promptLines.push(
      `- EXPLICIT RICH ANIMATION & FX ESCALATION (User asked for rich motion — elevate with taste, NEVER gimmick soup!): (1) Use subtle spatial craft where earned (${webglStageGuide}; prefer whisper-quiet \`.ff-3d-ambient-bg\` [data-ff-mode="ambient"], corner \`.ff-3d-card-accent\`, or zero-WebGL \`[data-ff-3d-stage]\` scroll-flattening product window over rigid standalone 3D boxes), (2) [data-ff-scroll-scale] / [data-ff-curtain] / [data-ff-blur-in] restrained headline & visual unveils, (3) selective [data-ff-glow-border] + [data-ff-spotlight] + [data-ff-stagger-group] cascade on key cards, (4) [data-ff-tabs] GPU sliding pill + [data-ff-ticker] KPI counters + [data-ff-scroll-progress] + animateFlipLayout() & SPRING_PRESETS.apple tactile feedback — NEVER stack [data-ff-beam] laser borders onto 3D canvases or spam tilt/shimmer everywhere.`
    );
  }

  return {
    family: matched,
    dials,
    explicitMotionRequest,
    layoutPattern,
    surfaceMaterial,
    recommendedWebglPreset,
    recommendedIconStyle,
    matchedInteractionPatterns,
    matchedMotionLibraries,
    recommendedEffects,
    promptBlock: promptLines.join('\n'),
  };
}
