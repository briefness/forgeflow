/**
 * Isomorphic Dynamic Aesthetic & Motion Taxonomy (`src/core/aesthetic-taxonomy.ts`).
 * Browser- and Node-safe (zero `node:*` imports) shared by S2/S4 orchestrator and Vue Web UI.
 */

export interface DesignDials {
  variance: number;
  motion: number;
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
  | 'beams' | 'prism' | 'aurora' | 'mesh' | 'cosmos' | 'ribbon' | 'rings' | 'liquid' | 'vortex' | 'silk' | 'globe'
  | 'caustics' | 'iridescent' | 'contour' | 'halftone' | 'none';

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

const mkLayout = (
  id: LayoutPatternId, name: string, exemplars: string, gridFormula: string, aboveTheFoldRule: string, responsiveCollapse: string
): [LayoutPatternId, LayoutPatternSpec] => [id, { id, name, exemplars, gridFormula, aboveTheFoldRule, responsiveCollapse }];

export const LAYOUT_PATTERNS: Record<LayoutPatternId, LayoutPatternSpec> = Object.fromEntries([
  mkLayout('asymmetric-split-stage', '非对称双栏舞台 (Asymmetric Split Stage)', 'OKX · Stripe · Linear · Vercel',
    'Hero `grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.88fr); gap: clamp(24px, 4vw, 48px)` + 下接 `.ff-bento` 12 列非对称模块矩阵',
    '桌面 1440×800 首屏内必须同时完整呈现主标题、主/次 CTA、核心信任指标条与右侧 3D/数据可视化主舞台',
    '<= 960px 折叠为单列（主文案与 CTA 在上，舞台卡片在下，保留 16px 两侧呼吸边距）'),
  mkLayout('bento-feature-matrix', '非对称 Bento 特性矩阵 (Asymmetric Bento Matrix)', 'Apple · Linear · Raycast · Magic UI',
    '`.ff-bento` 12 列网格：主视觉卡 `grid-column: span 7`（内嵌 SVG 架构/走势图），辅卡 `span 5`，下排 `span 4 × 3` 错落排布',
    '杜绝三列等高纯文字空黑框；每张 Bento 卡片至少包含 1 个可交互控件或数据微图（SVG 曲线/状态灯/快捷键徽标）',
    '<= 1024px 降为 2 列（主卡 span 2），<= 640px 降为 1 列并收紧间距至 16px'),
  mkLayout('editorial-spread', '画册叙事版面 (Editorial Spread)', 'Aesop · Monocle · Kinfolk · Pentagram',
    '正文严格限制 `max-width: 65ch`、行高 `1.65`，配 `1.35fr / 0.65fr` 不对称图文展板与 1px 暖色发丝线索引栏',
    '克制留白（区块垂直间距 88–108px），衬线主标题配细腻无衬线元信息，禁止霓虹发光与堆砌卡片',
    '<= 860px 折叠为杂志单栏流式阅读，保留清晰章节分隔线'),
  mkLayout('command-workbench', '高效命令工作台 (Command Workbench)', 'Linear · Attio · Notion · Bloomberg Web',
    '顶部 56px 紧凑工具栏（搜索 + `[data-ff-tabs]` 滑块筛选 + 主操作）+ 4 列发丝线 KPI 指标带 + 主体列表/看板与右侧滑出详情抽屉',
    '零冗余营销大 Hero；首屏 85% 面积直接服务真实数据操作与筛选，所有数字强制 `tabular-nums`',
    '<= 900px 详情抽屉切换为全宽弹层，KPI 指标带折叠为 2×2 网格'),
  mkLayout('dock-showcase-stage', '聚焦画布与悬浮切换坞 (Dock Showcase Stage)', 'Vercel · Arc · Framer · Duolingo',
    '居中张力主标题（`text-wrap: balance`）+ `[data-ff-tabs]` 悬浮场景切换坞 + 居中宽幅交互画布（`max-width: 1120px`）',
    '首屏主标题 + 切换坞 + 画布上半区完整入镜，点击切换坞使用 `withViewTransition` / `animateFlipLayout` 丝滑过渡',
    '<= 768px 切换坞横向可滚动并保持 44px 触控热区'),
]) as Record<LayoutPatternId, LayoutPatternSpec>;

const mkMaterial = (
  id: SurfaceMaterialId, name: string, lightingPhysics: string, radiusMath: string, imageOutlineRule: string
): [SurfaceMaterialId, SurfaceMaterialSpec] => [id, { id, name, lightingPhysics, radiusMath, imageOutlineRule }];

export const SURFACE_MATERIALS: Record<SurfaceMaterialId, SurfaceMaterialSpec> = Object.fromEntries([
  mkMaterial('obsidian-glass', '黑曜石镜面玻璃 (Obsidian Specular Glass)',
    '深曜石底布 + 顶部 1px 镜面棱线 `inset 0 1px 0 rgba(255,255,255,0.09)` + 深层环境影 + 可选 `[data-ff-grid-bg]` 隐形点阵',
    '外卡 `18px` / 内控 `10px`（`R_outer = R_inner + padding` 同心圆角）',
    '深色模式下图片与画布统一使用纯白低透明描边 `outline: 1px solid rgba(255,255,255,0.1)`'),
  mkMaterial('alabaster-optical', '雪花石膏光学投影 (Alabaster Optical Shadow)',
    '纯净浅画布 `#f8fafc` + 多层透明光学阴影替代硬边框 + 局部深色高对比展示岛 + `[data-ff-aurora-bg]` 极淡极光',
    '外卡 `16px` / 内控 `10px`',
    '浅色模式下统一纯黑低透明描边 `outline: 1px solid rgba(0,0,0,0.09)`，绝不混入脏灰边框'),
  mkMaterial('archival-paper', '馆藏暖纸发丝线 (Archival Paper Hairline)',
    '暖宣纸 `#faf7f2` + 暖墨 `#1c1917` + 1px `#e3dcd0` 发丝线，克制零悬浮重阴影',
    '外卡 `8px` / 内控 `4px`（克制人文锐度）',
    '图片外缘 `1px solid rgba(28,25,23,0.1)` 装裱感边框'),
  mkMaterial('tactile-clay', '温润触感立体表面 (Tactile Clay Surface)',
    '暖奶油底 `#fffcf7` + 底部微浮雕 `inset 0 -2px 0 rgba(0,0,0,0.05)` + 柔和抬升阴影 + `.ff-pressable` 按压回弹',
    '外卡 `20px` / 内控 `12px`',
    '统一纯黑 `rgba(0,0,0,0.08)` 轻描边，圆角与父容器保持同心'),
  mkMaterial('ink-brutalist', '墨线硬投影出版物 (Ink Brutalist Frame)',
    '暖白底 `#fffdf5` + 2px `#18181b` 实线墨框 + `4px 4px 0 #18181b` 硬位移阴影（悬停 `-2px,-2px` 实体按压）',
    '外卡 `6px` / 内控 `4px`',
    '2px 纯墨实线框直接包裹图像，零模糊阴影'),
  mkMaterial('swiss-hairline', '瑞士精密发丝网格 (Swiss Precision Hairline)',
    '中性低疲劳底布 + 1px 精密分割线网格 + 零装饰性发光阴影 + 100% `tabular-nums` 等宽数字对齐',
    '外卡 `6px` / 内控 `4px`',
    '1px 发丝线齐边裁切，严禁多余装饰性阴影'),
]) as Record<SurfaceMaterialId, SurfaceMaterialSpec>;

export const EFFECT_PRIMITIVES: readonly EffectPrimitiveSpec[] = (
  [
    ['.ff-bento / .ff-bento-span-2', 'layout', '内置 12 列非对称响应式 Bento 网格（自动适配桌面/平板/移动端）', '每页用于核心特性矩阵，避免嵌套多层 Bento'],
    ['.ff-glass / .ff-surface-hairline / .ff-pressable', 'surface', '光学镜面玻璃层、1px 瑞士发丝线表面与 `scale(0.96)` 实体按压反馈', '仅按当前风格家族材质选用其一，禁止在同一卡片混搭冲突风格'],
    ['[data-ff-grid-bg] / [data-ff-aurora-bg]', 'surface', '纯 CSS 遮罩建筑点阵网格 / 极淡极光背景（零 JS/Canvas 性能开销）', '每页最多 1 处用于首屏或亮点区背景，严禁高饱和刺眼渐变'],
    ['[data-ff-tabs]', 'motion', 'Vercel/Linear 级 GPU 滑动激活胶囊指示器（`translate3d + scaleX`，自动响应点击与窗口缩放）', '用于导航切换、行情周期（1H/24H/7D）与分类筛选条'],
    ['[data-ff-scroll-progress] / [data-ff-parallax]', 'motion', '顶部 2px 滚动阅读进度细线与 ±24px 克制 GPU 视差深度', '视差仅用于长叙事/品牌展示页装饰层，管理后台禁用，reduced-motion 自动停用'],
    ['[data-ff-shimmer] / [data-ff-text-reveal]', 'motion', '首屏徽标微金属流光扫掠与无跳动标题渐现（JS 异常时默认保底可见）', '仅用于首屏 1 处 Eyebrow 徽标与主标题，严禁全文闪烁'],
    ['[data-ff-spotlight] / [data-ff-tilt] / [data-ff-beam] / [data-ff-magnetic]', 'motion', '零重绘光标聚光、3D 微倾、1.5px 激光边框与磁吸主按钮', '全页 beam <= 2 处、marquee <= 1 处；严禁施加在表单、表格或删除按钮上'],
    ['[data-ff-blur-in] / [data-ff-glow-border] / [data-ff-stagger-group]', 'motion', 'React Bits / Linear 级焦外渐清入场（静态落位 filter:none）、1px 光标追随镜面描边光晕与自动 45ms 级联容器', 'blur-in 仅用于首屏标题/亮点卡片一次性入场；glow-border 全页 <= 6 张核心卡片；stagger-group 子项 <= 8 个'],
    ['[data-ff-3d-stage] / [data-ff-3d-card]', '3d', '零 WebGL 开销的轻量 CSS 3D 空间深度：Linear 滚动展平透视产品窗（8.5°→0°）与 Apple/Stripe 分层金属光泽实体卡（[data-ff-3d-layer="1|2|3"]）', '锦上添花首选方式；严禁在表单、输入框、数据表格或危险按钮上使用 3D 倾斜'],
    ['canvas[data-ff-webgl] / canvas[data-ff-globe] (.ff-3d-ambient-bg / .ff-3d-card-accent)', '3d', '11 套 120fps 工作室级 WebGL 预设（beams|mesh|liquid|prism|rings|ribbon|silk|aurora|cosmos|vortex|globe），支持 ambient/accent/focal 三档融入模式', '单页最多 1 个 WebGL 画布，优先 .ff-3d-ambient-bg 背景光影或 .ff-3d-card-accent 卡片微舞台，严禁生硬堆砌独立 3D 方框与旋转激光边框 [data-ff-beam]'],
  ] as const
).map(([hook, category, purpose, restraintRule]) => ({ hook, category, purpose, restraintRule }));

export const WEBGL_STAGE_PRESETS: readonly WebglStagePresetSpec[] = (
  [
    ['beams', '建筑级体积光束 (Architectural Volumetric Beams)', 'Linear · Vercel · Raycast · Unicorn Studio', 'Simplex 噪声体积光柱 + 极细微漂浮光尘 + 顶部镜面光晕，极适合 data-ff-mode="ambient" 轻盈融于首屏或 CTA 背景', '现代 SaaS、AI 基础设施、开发者工具、旗舰品牌首屏与号召区氛围光影'],
    ['prism', '光线步进折射晶体与轨道环 (Raymarched Refractive Crystal)', 'Apple · Spline · MeshPhysicalMaterial Studio', '真实 SDF 光线步进多面体折射晶体 + 色散边光 + 精密倒角轨道环，支持拖拽惯性旋转与明暗双极自适应', '加密金库、零知识安全协议、高端数字资产、前沿科技品牌'],
    ['aurora', '体积极光光学幕帘 (Volumetric Polar Silk Curtains)', 'Apple Pro Display · OGL Atmospheric Shaders', '多层体积垂直极光丝绸幕帘 + fBM 域流动 + 光标风动视差 + 防色带颗粒抖动，明暗双极自然融于画布', '音频/音乐产品、沉浸式品牌发布、健康与创意叙事'],
    ['mesh', '四极流体工作室渐变 (Stripe 4-Pole Studio Mesh)', 'Stripe WebGL Gradient · Apple Sequoia Mesh', '域扭曲 4 极有机流体色彩场 + ACES 电影色调映射 + 自动贴合页面明暗底色，文字叠放清晰克制', '金融科技、企业支付、跨境结算、现代高信誉 B2B 官网'],
    ['cosmos', '多层景深散景星云 (Volumetric Bokeh Constellation)', 'Three.js · Linear Spatial Telemetry', '三层视差圆形柔光散景粒子 + 中心体积星云光晕 + 滚动与光标景深联动，浅色模式自动转为精密建筑星点', 'AI 智能体网络、分布式算力、空间计算、航天/科研产品'],
    ['ribbon', '体积微光地形等高波浪 (Illuminated Topographic Ribbon)', 'Linear · Vercel · Active Theory Wave Field', '3D 透视起伏地形场 + 抗锯齿发光等高线 + 水平扫描脉冲与远景雾化衰减，建筑感与克制科技感兼具', '开发者工具、AI 基础设施、云平台、编译器与实时流引擎'],
    ['rings', '精工阳极氧化 3D 陀螺环 (Machined Anodized Gyroscope)', 'Apple Watch Ultra · Braun · Teenage Engineering', '光线步进三轴倒角金属实体圆环 + 环境光遮蔽接触影 + 悬浮光学内核，明暗双极呈现拉丝钛铝/黑曜质感', '旗舰硬件、智能穿戴、新能源出行、声学/机器人与精密仪表'],
    ['liquid', '工作室光棚液态琉璃雕塑 (Studio PBR Liquid Glass-Metal)', 'Lusion · Apple Vision Pro · Awwwards SOTD', '42 步 SDF 光线步进液态融合雕塑 + 柔光箱 HDR 反射 + Schlick 菲涅尔 + 点击波纹与光标磁吸形变', '先锋数字品牌、AI 旗舰发布、空间计算与高端交互官网'],
    ['vortex', '螺旋光学能量环面雕塑 (Raymarched Helical Optical Torus)', 'Active Theory · Three.js Creative Demos', '光线步进三折螺旋扭转环面实体 + 流动光丝纹理 + 菲涅尔边光 + 阻尼惯性拖拽，克制而震撼', '流动性协议、高性能交易网络、先锋互动科技产品'],
    ['silk', '各向异性拉丝金属丝绸 (Anisotropic Brushed Metallic Satin)', 'Bottega · Private Wealth · Studio Satin Shader', '法线贴图实时光照流体丝绸褶皱 + 掠射高光与拉丝金属光泽，自动匹配香槟金/赤陶/黑曜等品牌色', '黑金私行金融、主权财富、高奢品牌、时尚科技与高端叙事'],
    ['globe', '明暗自适应建筑级 3D 地球仪 (Polarity-Aware Cobe Globe)', 'shuding/cobe · Stripe Global · Apple Maps', '真实大洲点阵分布 + 自动匹配浅色瓷白/深色黑曜质感 + 跨洲彗星飞线 + 拖拽惯性与事件联动脉冲', '全球交易所、跨境支付、CDN 边缘节点、全球物流与多区域云服务'],
    ['caustics', '双相光学水波焦散 (Optical Water Caustics)', 'Shadertoy Pure-Math Refraction Field', '纯数学双相干涉焦散波纹 + 柔和色温过渡 + ACES 色调映射与离屏 GPU 休眠', '精品酒店、文旅空间、建筑美学、香氛水疗与创意品牌背景'],
    ['iridescent', '薄膜干涉虹彩光泽 (Thin-Film Iridescent Sheen)', 'Shadertoy Cosine Spectral Interference', '薄膜干涉余弦光谱流动 + 钛银/珍珠母贝双极质感 + 光标微偏转', '音频产品、先锋科技、创意工作室与数字艺术发布页'],
    ['contour', '瑞士精密地形等高线 (Swiss Topographic Contours)', 'Shadertoy Architectural Isoline Field', '抗锯齿主/次等高线 + 柔和光标形变 + 精密制图学线条美学', '地理/户外/工业设计、数据研究平台与工程基础设施'],
    ['halftone', '动态印刷半调网点 (Dynamic Print Halftone Wave)', 'Shadertoy Editorial Dot-Matrix Wave', '波浪驱动半调网点矩阵 + 独立印刷感颗粒抖动，明暗双极克制百搭', '独立出版、Zine 刊物、设计工作室、新粗野与艺术展页面'],
  ] as const
).map(([id, name, inspiration, visualSignature, bestDomains]) => ({ id, name, inspiration, visualSignature, bestDomains }));

export const MOTION_3D_LIBRARY: readonly Motion3dLibraryEntry[] = (
  [
    ['emil-motion-primitives', 'Motion Primitives & Emil Kowalski Tactile Physics', 'ibelick/motion-primitives · emilkowalski/sonner · emilkowalski/vaul', 'micro-physics',
      '克制而清脆的物理阻尼（Snappy 140–240ms，零橡胶弹跳），让交互拥有真实机械触感与可打断连续性',
      ['SPRING_PRESETS.snappy', 'animateSpring()', '.ff-pressable', 'withViewTransition()'],
      'stiffness=380, damping=32, mass=1（快启缓停，无多余过冲）；按钮按压 scale(0.96)',
      '全站基础交互通用底座；严禁在数据表格或高频表单上使用 bouncy 弹性过冲'],
    ['magic-ui-spotlight', 'Magic UI — Spotlight, Beam & Kinetic Bento', 'magicuidesign/magicui', 'surface-fx',
      '以高对比微光层次建立视觉焦点：1.5px 激光扫边、光标聚光灯与无缝行情/生态跑马灯',
      ['[data-ff-beam]', '[data-ff-spotlight]', '[data-ff-marquee]', '[data-ff-shimmer]', '.ff-bento'],
      'pointermove 经单次 RAF 节流更新 CSS 变量，零 getBoundingClientRect 抖动',
      '全页 beam <= 2 处、marquee <= 1 处、shimmer <= 1 处；后台管理系统禁用'],
    ['react-bits-text-bg', 'React Bits — Blur-In Typography & Specular Border Glow', 'DavidHDev/react-bits', 'surface-fx',
      '轻量零依赖的排版入场与镜面边缘响应：焦外渐清（静态零 filter）+ 1px 光标追随边缘微光 + 级联节奏',
      ['[data-ff-blur-in]', '[data-ff-glow-border]', '[data-ff-stagger-group]', '[data-ff-text-reveal]'],
      '380ms cubic-bezier(0.22,1,0.36,1) 一次性入场，落位后 filter:none 零常驻合成开销',
      'blur-in 仅用于首屏主视觉/标题；stagger-group 单组最多级联 8 个子元素'],
    ['aceternity-spatial-cards', 'Aceternity UI — Spatial Depth Cards & Sliding Docks', 'aceternity/ui', 'surface-fx',
      '克制的 ±4.5° 空间景深微倾与 GPU 滑动胶囊切换坞，营造实体陈列台层次',
      ['[data-ff-tilt]', '[data-ff-tabs]', '[data-ff-magnetic]', '.ff-glass'],
      'translate3d + rotateX/Y（<=4.5deg）+ scaleX 胶囊滑块，输入聚焦时自动锁平防眩晕',
      '严禁对含表单输入或长表格的卡片施加 tilt；magnetic 仅限主 CTA（全页 <= 2 处）'],
    ['ogl-stripe-shaders', 'OGL & Stripe WebGL Atmospheric Shaders', 'oframe/ogl · stripe.com/mesh-gradient', 'shader-3d',
      '纯片元着色器驱动的丝绸极光与四极有机渐变，以低饱和流动氛围衬托清晰排版而非抢夺正文焦点',
      ['canvas[data-ff-webgl="mesh"]', 'canvas[data-ff-webgl="aurora"]', '[data-ff-aurora-bg]'],
      'GLSL ES 1.00 双倍频 fBM + 4极混合 + 抗色带微噪点，DPR <= 2，离屏 IntersectionObserver 0% GPU 休眠',
      '仅作 Hero 主舞台或高对比卡片衬底，确保叠加文字对比度 >= 4.5:1'],
    ['cobe-orthographic-globe', 'Cobe — 5KB Orthographic Interactive 3D Globe', 'shuding/cobe', 'shader-3d',
      '轻量级 Fibonacci 点阵地球仪配菲涅尔大气边与跨洲飞线脉冲，直观表达全球网络与实时流动性',
      ['canvas[data-ff-globe]', 'mountInteractiveGlobe()'],
      '正交投影 + 惯性拖拽阻尼 + ResizeObserver 尺寸缓存 + 低功耗设备自动降点密度',
      '仅限全球交易、跨境支付、边缘云等具备地理/网络叙事的产品，单页最多 1 个'],
    ['three-procedural-geometry', 'Three.js / R3F — Procedural Wireframe & Bokeh Geometry', 'mrdoob/three.js · pmndrs/react-three-fiber', 'shader-3d',
      '零外部重模型包依赖的程序化 3D 几何体：双晶多面体、波浪拓扑网格、陀螺仪光环与散景星云',
      ['canvas[data-ff-webgl="prism"]', 'canvas[data-ff-webgl="ribbon"]', 'canvas[data-ff-webgl="rings"]', 'canvas[data-ff-webgl="cosmos"]'],
      'WebGL 1.0 顶点透视投影 + 深度雾化着色 + 光标视差阻尼，内置 Canvas2D 无缝降级',
      '严格遵守单渲染器法则（一个 canvas 绝不混用 WebGL 与自定义 2D 循环），单页最多 1 个 3D 舞台'],
    ['gsap-lenis-choreography', 'GSAP ScrollTrigger & Lenis — Scroll & FLIP Choreography', 'greensock/GSAP · darkroomengineering/lenis', 'scroll-choreography',
      '叙事节奏与空间连续性：顶部阅读进度细线、±24px 限幅视差与列表筛选零跳变 FLIP 变形',
      ['[data-ff-scroll-progress]', '[data-ff-parallax]', 'animateFlipLayout()', '[data-ff-ticker]'],
      'scroll 监听 passive:true + 单帧 RAF 合批，FLIP 限制 <= 48 项防主线程卡顿，reduced-motion 自动直达终态',
      '视差仅用于品牌叙事装饰层；列表筛选优先使用 FLIP 保证视觉锚点连续'],
  ] as const
).map(([id, name, githubRepo, category, aestheticPrinciple, forgeflowPrimitives, physicsSpec, restraintRule]) => ({
  id, name, githubRepo, category, aestheticPrinciple, forgeflowPrimitives, physicsSpec, restraintRule,
}));

export const ICON_AESTHETIC_LIBRARY: readonly IconAestheticEntry[] = (
  [
    ['lucide', 'Lucide Icons（24×24 精密均一线性图标）', 'lucide-icons/lucide', '24×24 网格、1.75–2px 统一线宽、round 端点/拐角，与 shadcn/ui & Linear 视觉零割裂', '现代 SaaS、Web3 金融终端、AI 产品官网、开发者控制台', '优先使用内置 `<i data-ff-icon="<name>"></i>`（内置 78+ Lucide 比例矢量图标 + 语义别名自动兜底，绝不留空框或 Emoji）'],
    ['phosphor', 'Phosphor Icons（6 档字重人文/双色图标）', 'phosphor-icons/core', 'Thin / Light / Regular / Bold / Fill / Duotone 六级视觉字重，精准匹配衬线/高奢或消费级温暖排版', '高奢人文画册、消费级学习/健康应用、创意品牌与内容出版', '高奢/画册页使用细线 `stroke-width: 1.4` 精致图标；消费级应用配合微圆润色底胶囊承载图标'],
    ['tabler', 'Tabler Icons（6,500+ 全业务覆盖仪表盘图标）', 'tabler/tabler-icons', '24×24 网格、2px 精密几何轮廓，覆盖财务/运维/物流/医疗等长尾专业语义', '高密度 ERP / FinOps / 运维监控 / 医疗与企业级中后台', '禁止在密集表格操作列塞入过大图标（统一 15–16px），并配 `aria-label` 或 tooltip 清晰可读'],
    ['heroicons', 'Heroicons（Tailwind Labs 商业信任图标）', 'tailwindlabs/heroicons', '24px Outline（主导航/卡片）+ 20px Solid（按钮/状态徽章）双尺寸光学补偿', 'Stripe / Mercury 风格金融科技、企业支付与 B2B 官网', '状态提示与主 CTA 使用清晰对比图标，绝不与正文混用杂乱的多色贴纸图'],
    ['simple-icons-iconify', 'Simple Icons + Iconify（品牌徽标与 20 万+ 聚合引擎）', 'simple-icons/simple-icons · iconify/iconify', '精准品牌单色矢量徽标（GitHub / Wallet / Payment / Cloud）+ 按需 Tree-Shake', '生态集成墙、登录/支付渠道徽标、跨框架多图标体系项目', '品牌或资产徽标若无外部图片资源，必须用高精致 SVG 几何徽标或带首字母的语义色彩徽章（严禁破损 `<img>` 或空白占位框）'],
  ] as const
).map(([id, name, githubRepo, strokeGeometry, bestDomains, fallbackRule]) => ({
  id, name, githubRepo, strokeGeometry, bestDomains, fallbackRule,
}));

export const INTERACTION_DESIGN_LIBRARY: readonly InteractionDesignEntry[] = (
  [
    ['linear-cmdk-keyboard', 'Linear CMDK 快捷命令面板与键盘优先交互', 'pacocoursey/cmdk', 'command-nav',
      '高频用户通过 `⌘K` / `Ctrl+K`、`/` 搜索聚焦、`↑/↓/Enter/Esc` 零鼠标完成检索与跳转，成倍提升操作效率',
      ['[data-ff-cmdk]', '.ff-kbd', 'ForgeFlowUI.openOverlay()'],
      '禁止把核心高频动作藏在 3 层折叠菜单里，禁止弹窗不支持 Esc 关闭或丢失焦点归位'],
    ['sonner-optimistic-undo', 'Sonner 乐观更新与可撤销微反馈', 'emilkowalski/sonner', 'feedback-recovery',
      '非破坏性变更先立即反馈（<50ms 乐观更新）再由底部堆叠 Toast 提供 5s「撤销」后悔药，取代生硬的 `window.confirm` 弹窗',
      ['ForgeFlowUI.toast(msg, { type, actionLabel, onAction })', '[data-ff-copy]'],
      '禁止点击操作后无任何反馈，禁止用原生 `alert()`/`confirm()` 打断用户心流'],
    ['vaul-progressive-disclosure', 'Vaul 渐进式披露抽屉与手风琴', 'emilkowalski/vaul · radix-ui/primitives', 'progressive-disclosure',
      '首屏只暴露 20% 最高频核心决策，次级详情/配置/审计日志通过右侧滑出抽屉或平滑手风琴按需展开，保持画布呼吸感',
      ['[data-ff-drawer-open]', '[data-ff-modal-open]', '[data-ff-accordion]', '[data-ff-close]'],
      '禁止把 20 个表单字段与长说明一次性堆满首屏，禁止手风琴点击无状态切换'],
    ['stripe-direct-manipulation', 'Stripe / OKX 实时直觉操纵与即时反馈', 'stripe.com · raycast.com', 'direct-manipulation',
      '提供 25%/50%/MAX 快捷胶囊、滑动条与实时费率/收益联动演算，输入即出结果，一键复制伴随图标 `copy -> check` 形态确认',
      ['[data-ff-tabs]', '[data-ff-copy]', '[data-ff-ticker]', 'animateSpring()'],
      '禁止让用户手填一长串数字再点提交才看到计算结果，禁止假按钮点了没反应'],
    ['radix-accessible-continuity', 'Radix / Reka UI 无障碍状态机与连续性', 'radix-ui/primitives · unovue/reka-ui', 'accessibility',
      '完整的 `idle / loading / ready / empty / error` 视觉状态闭环：空态带引导行动按钮、错误态带一键重试、焦点环 `:focus-visible` 清晰且筛选切换用 FLIP 保持视觉锚点',
      ['.ff-empty', 'animateFlipLayout()', 'withViewTransition()', 'aria-expanded/aria-selected'],
      '禁止筛选无结果时渲染一片死白，禁止列表重排时生硬闪跳丢失阅读位置'],
  ] as const
).map(([id, name, githubRepo, category, uxPrinciple, forgeflowPrimitives, antiPattern]) => ({
  id, name, githubRepo, category, uxPrinciple, forgeflowPrimitives, antiPattern,
}));

const MOTION_3D_MAP = new Map(MOTION_3D_LIBRARY.map((i) => [i.id, i]));
const ICON_MAP = new Map(ICON_AESTHETIC_LIBRARY.map((i) => [i.id, i]));
const INTERACTION_MAP = new Map(INTERACTION_DESIGN_LIBRARY.map((i) => [i.id, i]));

export const listMotion3dLibrary = (): readonly Motion3dLibraryEntry[] => MOTION_3D_LIBRARY;
export const listWebglStagePresets = (): readonly WebglStagePresetSpec[] => WEBGL_STAGE_PRESETS;
export const listIconAestheticLibrary = (): readonly IconAestheticEntry[] => ICON_AESTHETIC_LIBRARY;
export const listInteractionDesignLibrary = (): readonly InteractionDesignEntry[] => INTERACTION_DESIGN_LIBRARY;

type FamilyRow = [
  string, string, string, string, RegExp, [number, number, number],
  LayoutPatternId, SurfaceMaterialId, WebglStagePresetId, IconLibraryId,
  readonly string[], readonly string[], readonly string[],
  string, string, string, string,
];

const FAMILY_ROWS: readonly FamilyRow[] = [
  ['obsidian-web3-liquidity', '黑曜石流体金融终端风 (Obsidian Web3 & Liquidity Flagship)', '黑曜石流体金融风', 'OKX · Phantom · Uniswap · Raycast',
    /虚拟币|加密|行情|交易所|交易平台|比特币|以太坊|(?<![a-z0-9])(?:btc|eth|usdt)(?![a-z0-9])|现货|盘口|撮合|k\s*线|量化交易|链上|钱包|代币|合约|web3|crypto|defi|nft|token|dex|swap|blockchain/i, [9, 9, 6],
    'asymmetric-split-stage', 'obsidian-glass', 'globe', 'lucide',
    ['stripe-direct-manipulation', 'sonner-optimistic-undo', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    ['cobe-orthographic-globe', 'three-procedural-geometry', 'magic-ui-spotlight', 'react-bits-text-bg', 'emil-motion-primitives'],
    ['[data-ff-grid-bg]', '[data-ff-marquee]', '[data-ff-tabs]', '[data-ff-beam]', '[data-ff-glow-border]', '[data-ff-spotlight]', '[data-ff-blur-in]', 'canvas[data-ff-globe]', '.ff-bento', '.ff-pressable'],
    'Deep obsidian layered surfaces with 1px top-edge specular glass highlight (box-shadow: inset 0 1px 0 rgba(255,255,255,0.09), 0 20px 40px -14px rgba(0,0,0,0.6)), concentric radii (outer 18px / inner 10px), high-contrast bespoke primary/accent hue, and semantic up/down tabular-nums.',
    'Top Live Quote Marquee ([data-ff-marquee]) -> Asymmetric 1.1fr/0.9fr Split Hero (Headline + Dual CTAs + Trust KPIs | 3D Globe/Prism + Instrument Card with SVG Area Chart & Depth Bars) -> Searchable Market Matrix -> Dual-Card Pay⇄Receive Swap Console -> Asymmetric Bento Architecture Grid -> 4-Column Tabular KPI Archive ([data-ff-ticker]) -> Single Disclaimer Footer.',
    'Every market card includes symbol badge, price, 24h % pill, 24h low-high bar, and <linearGradient> SVG area sparkline; every Bento card includes an inline SVG schematic.',
    'Mount mountInteractiveGlobe(canvas) OR mountWebglStage(canvas, { preset: "prism" }) in visible >=300px Hero stage; [data-ff-marquee] top ticker; [data-ff-beam] on Hero card & Swap console; [data-ff-spotlight][data-ff-tilt] on Bento/market cards; [data-ff-magnetic] on primary CTA; animateFlipLayout() on filter.'],
  ['linear-spatial-product', '精密暗色空间产品风 (Linear / Vercel / Resend Spatial Craft)', '暗色精密空间产品风', 'Linear · Vercel · Resend · Supabase',
    /ai\s*官网|智能体|开发者|云平台|引擎|基础设施|编译器|工作流官网|agent|devtools|sdk|cloud|saas\s*landing|ai\s*product/i, [8, 8, 6],
    'bento-feature-matrix', 'obsidian-glass', 'ribbon', 'lucide',
    ['linear-cmdk-keyboard', 'stripe-direct-manipulation', 'sonner-optimistic-undo', 'radix-accessible-continuity'],
    ['three-procedural-geometry', 'react-bits-text-bg', 'magic-ui-spotlight', 'emil-motion-primitives'],
    ['[data-ff-grid-bg]', '[data-ff-shimmer]', '[data-ff-blur-in]', '[data-ff-glow-border]', '[data-ff-tabs]', '[data-ff-beam]', '[data-ff-spotlight]', 'canvas[data-ff-webgl="ribbon"]', '.ff-bento', '.ff-glass'],
    'Architectural dark graphite surface elevation with 1px translucent hairline borders (rgba(255,255,255,0.08)) + top inner sheen, concentric radii (16px / 10px), crisp high-contrast headlines, and a bespoke brand accent hue.',
    'Sticky Minimal Glass Nav -> Split/Centered Stage Hero (Headline + Action Bar + 3D WebGL Stage or Product Preview Frame with [data-ff-beam]) -> Ecosystem Marquee -> Asymmetric 3-Column Bento Grid -> Interactive Sandbox -> Benchmark Metrics -> Technical Footer.',
    'Embed kbd shortcut badges, live status beacons, mini terminal trace snippets, and SVG pipeline/latency graphs inside Bento cards — zero text-only empty boxes.',
    'Mount mountWebglStage(canvas, { preset: "prism" | "cosmos" }) in Hero; [data-ff-beam] on flagship preview frame; [data-ff-spotlight] across Bento grid; animateFlipLayout + withViewTransition on tabs; [data-ff-ticker] on metrics.'],
  ['stripe-atmospheric-fintech', '高信誉流体商业品牌风 (Stripe / Mercury Trust & Aurora)', '流体极光高信誉商业风', 'Stripe · Mercury · Ramp · Brex',
    /支付官网|跨境|金融科技|企业服务官网|结算平台|银行|财资|fintech|payment|treasury|b2b\s*landing|enterprise\s*landing/i, [8, 7, 6],
    'asymmetric-split-stage', 'alabaster-optical', 'mesh', 'heroicons',
    ['stripe-direct-manipulation', 'vaul-progressive-disclosure', 'sonner-optimistic-undo', 'radix-accessible-continuity'],
    ['ogl-stripe-shaders', 'magic-ui-spotlight', 'emil-motion-primitives', 'gsap-lenis-choreography'],
    ['[data-ff-aurora-bg]', '[data-ff-scroll-progress]', '[data-ff-tabs]', '[data-ff-spotlight]', '[data-ff-glow-border]', '[data-ff-ticker]', 'canvas[data-ff-webgl="mesh"]', '.ff-bento'],
    'Crisp daylight alabaster (#f8fafc) paired with deep slate-navy (#0f172a) showcase island, multi-layer optical shadows, concentric radii (16px / 10px), cobalt-teal (#0284c7) & emerald (#0d9488).',
    'Clean Trust Nav -> Split Hero (Value Prop + ROI Metrics | GPU Aurora Shader + Floating Multi-Currency Settlement Card) -> Enterprise Proof Strip -> Asymmetric Bento Suite (Live FX Calculator + Compliance/API Cards) -> Interactive ROI Simulator -> Tabular SLA Metrics -> Footer.',
    'Include real-time FX/fee breakdown rows, SVG cashflow area curves, compliance check-pills, and mini API payload cards.',
    'Mount mountWebglStage(canvas, { preset: "aurora" }) behind Hero card; [data-ff-spotlight] on Bento cards; [data-ff-ticker] on volume/SLA metrics; animateFlipLayout on scenario toggles.'],
  ['apple-cinematic-hardware', '工业极简旗舰硬件风 (Apple / Teenage Engineering Showcase)', '工业极简旗舰硬件风', 'Apple · Teenage Engineering · Nothing',
    /硬件|数码|耳机|穿戴|汽车|新能源|机器人|无人机|相机|手机|旗舰产品|hardware|device|ev|robotics|wearable/i, [9, 8, 4],
    'dock-showcase-stage', 'obsidian-glass', 'rings', 'lucide',
    ['stripe-direct-manipulation', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    ['three-procedural-geometry', 'gsap-lenis-choreography', 'react-bits-text-bg', 'emil-motion-primitives'],
    ['[data-ff-scroll-progress]', '[data-ff-parallax]', '[data-ff-blur-in]', '[data-ff-tabs]', '[data-ff-ticker]', 'canvas[data-ff-webgl="rings"]', '.ff-bento'],
    'Machined anodized aluminum (#f5f5f7) or studio OLED (#0a0a0c), wide-tracked mono spec labels, 24px outer Bento cards with 14px inner modules, razor-sharp typographic contrast.',
    'Minimal Product Bar -> Dramatic Stage Hero (Title + 3D Stage + Key Spec Trio) -> Apple-Style Asymmetric Bento Spec Matrix -> Interactive Configurator / Comparison -> Tech Specs Ledger -> Footer.',
    'Mix oversized tabular spec callouts ("0.4ms", "48dB") with SVG frequency/battery curves and tactile finish swatches.',
    'Hero 3D stage (mountWebglStage or local Three.js); [data-ff-reveal] staggered Bento cells; withViewTransition on edition switcher; [data-ff-ticker] on specs.'],
  ['luxury-editorial-atelier', '高奢人文画册风 (Aesop / Monocle / Aman Editorial)', '高奢人文杂志画册风', 'Aesop · Monocle · Kinfolk · Bottega',
    /奢侈|香氛|护肤|酒店|建筑|画廊|家居|茶|咖啡品牌|杂志|出版|美学|luxury|atelier|fashion|architecture|hospitality|editorial/i, [7, 5, 3],
    'editorial-spread', 'archival-paper', 'none', 'phosphor',
    ['vaul-progressive-disclosure', 'radix-accessible-continuity', 'sonner-optimistic-undo'],
    ['emil-motion-primitives', 'gsap-lenis-choreography', 'react-bits-text-bg'],
    ['[data-ff-scroll-progress]', '[data-ff-text-reveal]', '[data-ff-reveal]', '[data-ff-stagger-group]', '[data-ff-tabs]', '.ff-surface-hairline', '.ff-pressable'],
    'Warm archival paper (#faf7f2) & soft stone (#f1ece3), warm ink (#1c1917), champagne bronze (#8c6d46) & deep forest (#1f4d3a), 1px warm hairlines (#e3dcd0), 6–8px radii, 88–112px rhythm.',
    'Editorial Masthead -> Asymmetric Split Hero (Serif Headline + Narrative | Framed Visual Card) -> Curated Collection Gallery -> Craftsmanship Story & Spec Ledger -> Inquiry Drawer -> Colophon Footer.',
    'Pair tactile metadata tags (origin, notes, dimensions, year), hairline dividers, and framed vector/monogram motifs.',
    'Calm 360ms cubic-bezier(0.22, 1, 0.36, 1) [data-ff-reveal]; animateFlipLayout on collection filter; withViewTransition on detail drawer — ZERO neon beams or spinning 3D gimmicks.'],
  ['playful-tactile-consumer', '灵动触感消费级应用风 (Clay & Tactile Consumer)', '灵动触感消费应用风', 'Duolingo · Headspace · Arc · Linear Mobile',
    /教育|学习|儿童|宠物|社交|习惯|打卡|健身|健康生活|音乐|播客|美食|菜谱|edtech|pet|habit|social|wellness|fitness/i, [7, 7, 5],
    'dock-showcase-stage', 'tactile-clay', 'aurora', 'phosphor',
    ['sonner-optimistic-undo', 'stripe-direct-manipulation', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    ['emil-motion-primitives', 'aceternity-spatial-cards', 'ogl-stripe-shaders', 'react-bits-text-bg'],
    ['[data-ff-tabs]', '[data-ff-ticker]', '[data-ff-stagger-group]', '[data-ff-reveal]', 'canvas[data-ff-webgl="aurora"]', '.ff-bento', '.ff-pressable'],
    'Warm cream canvas (#fffcf7), crisp white cards with tactile dual shadows, concentric 20px / 12px radii, energetic coral/emerald/amber accents with >=4.5:1 text contrast.',
    'Friendly Pill Nav -> Interactive Try-It-First Hero -> Category Filter Pills + Tactile Card Grid -> Progress/Achievement Bento Strip (SVG Ring Charts & Streak Bars) -> Detail Modal -> Footer.',
    'Embed SVG circular progress rings, streak counters, category pills, and completion micro-meters.',
    'Spring physics animateSpring on progress rings; animateFlipLayout on filter; tactile active:scale(0.97) press; [data-ff-ticker] on streak counters.'],
  ['neo-brutalist-creative', '先锋独立设计工作室风 (Neo-Brutalist Creative Studio)', '先锋新粗野工作室风', 'Gumroad · Figma Config · Teenage Studio · Awwwards Indie',
    /创意工作室|独立游戏|黑客松|潮流|艺术展|音乐节|作品集|投票|活动官网|brutalist|indie|hackathon|festival|creative\s*agency/i, [9, 7, 5],
    'bento-feature-matrix', 'ink-brutalist', 'none', 'simple-icons-iconify',
    ['sonner-optimistic-undo', 'stripe-direct-manipulation', 'radix-accessible-continuity'],
    ['magic-ui-spotlight', 'emil-motion-primitives'],
    ['[data-ff-marquee]', '[data-ff-tabs]', '[data-ff-magnetic]', '.ff-bento', '.ff-pressable'],
    'Warm off-white (#fffdf5), bold 2px ink borders (#18181b), hard offset shadows (4px 4px 0 #18181b), 6px radii, high-impact crimson/cobalt/acid-lime accents.',
    'Bold Sticker Header -> Kinetic Marquee Tape ([data-ff-marquee]) -> Asymmetric Poster Hero -> Filterable Showcase Matrix -> Interactive Schedule/Vote Console -> Bold Colophon.',
    'Numbered index stamps, bold tag pills, hard-framed SVG geometric badges, and interactive vote/ticket counters.',
    '[data-ff-marquee] kinetic ticker tape; snappy 160ms translate(-2px,-2px) hover; animateFlipLayout on tag filter; [data-ff-magnetic] on primary CTA.'],
  ['calm-saas-workbench', '现代高效 SaaS 工作台风 (Notion / Linear / Attio Workbench)', '现代高效 SaaS 工作台风', 'Attio · Notion · Height · Cal.com',
    /协作|项目管理|工单|客户管理|crm|看板|日程|预约|知识库|文档|笔记|客服|oa|hr|saas|workspace|kanban|booking/i, [5, 5, 7],
    'command-workbench', 'alabaster-optical', 'none', 'lucide',
    ['linear-cmdk-keyboard', 'sonner-optimistic-undo', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    ['emil-motion-primitives', 'aceternity-spatial-cards'],
    ['[data-ff-tabs]', '[data-ff-ticker]', '.ff-surface-hairline', '.ff-pressable', '.ff-tabular'],
    'Low-fatigue warm neutral canvas (#f6f6f4), pure white surface (#ffffff), crisp 1px border (#e4e4df), concentric 12px / 8px radii, deep slate-blue (#1e3a5f) & teal (#0d9488).',
    'Compact Top Action Bar (Search + Filter Pills + Primary Create) -> 3-4 KPI Summary Strip -> Primary Interactive Workbench (Kanban/Master-Detail) -> Slide-Over Detail & Audit Drawer.',
    'Status beacon pills, priority tags, relative timestamps, assignee chips, and inline quick-status actions.',
    'Functional motion first: animateFlipLayout on status/filter transitions; withViewTransition on view switches; [data-ff-ticker] on counters — ZERO gratuitous 3D globes.'],
  ['swiss-precision-terminal', '高密度专业数据与运维终端风 (Swiss ERP / FinOps / Medical Console)', '高密度瑞士数据终端风', 'Bloomberg Web · Grafana · Datadog · Stripe Dashboard',
    /后台|管理系统|erp|财务|报销|对账|账单|报表|库存|审批|医疗|门诊|监控|运维|日志|告警|admin|backoffice|ledger|ops|billing/i, [2, 2, 9],
    'command-workbench', 'swiss-hairline', 'none', 'tabler',
    ['linear-cmdk-keyboard', 'sonner-optimistic-undo', 'vaul-progressive-disclosure', 'radix-accessible-continuity'],
    ['emil-motion-primitives'],
    ['[data-ff-tabs]', '.ff-surface-hairline', '.ff-tabular', '.ff-pressable'],
    'High-contrast neutral surface (#f4f4f2 / #ffffff or #0b0e13 / #12161c), 1px grid hairlines, compact 6px / 4px radii, zero decorative shadows, 100% tabular-nums.',
    'Compact Command Toolbar -> 4-Cell Hairline KPI Ledger -> High-Density Tabular/Card Stream with Inline Actions -> Precision Detail Inspector.',
    'Dense key-value telemetry cells, status dots, inline mini spark-bars, and audit timestamps.',
    'Strict 80-140ms instant feedback, animateFlipLayout (<=48 rows), ZERO decorative 3D canvases, ZERO spinning beams, ZERO marquees, ZERO magnetic/tilt gimmicks.'],
];

export const STYLE_FAMILIES: readonly WebsiteStyleFamily[] = FAMILY_ROWS.map(
  ([id, name, shortName, exemplars, keywords, [variance, motion, density], layoutPatternId, surfaceMaterialId, recommendedWebglPreset, recommendedIconStyleId, interactionPatternIds, motionLibraryIds, recommendedEffects, surfacePhysics, sectionFlowBlueprint, cardVisualDensityRecipe, motionChoreographyRecipe]) => ({
    id, name, shortName, exemplars, keywords, defaultDials: { variance, motion, density },
    layoutPatternId, surfaceMaterialId, recommendedWebglPreset, recommendedIconStyleId,
    interactionPatternIds, motionLibraryIds, recommendedEffects,
    surfacePhysics, sectionFlowBlueprint, cardVisualDensityRecipe, motionChoreographyRecipe,
  })
);

const clampDial = (n: number): number => Math.max(1, Math.min(10, Math.round(n)));

const WEBGL_KEYWORD_RULES: readonly [RegExp, Exclude<WebglStagePresetId, 'none'>][] = [
  [/光束|体积光|光柱|beams|light\s*beam|volumetric\s*light/i, 'beams'],
  [/液态|金属|水银|流体球|liquid|metaball|chrome/i, 'liquid'],
  [/漩涡|涡流|粒子流|环面|vortex|torus/i, 'vortex'],
  [/焦散|水波|波光|折射纹|caustic/i, 'caustics'],
  [/虹彩|珍珠母|薄膜干涉|iridescent|pearl/i, 'iridescent'],
  [/等高线|地图纹|地形线|contour|topographic\s*line/i, 'contour'],
  [/半调|印刷网点|网点波|halftone|dot[- ]?matrix\s*print/i, 'halftone'],
  [/焦散|绸缎|丝绸波|silk|caustic/i, 'silk'],
  [/地球|全球网络|跨境节点|航线|globe/i, 'globe'],
  [/四极|流体渐变|mesh\s*gradient|stripe\s*gradient/i, 'mesh'],
  [/极光|丝绸|aurora/i, 'aurora'],
  [/星云|星空|散景|银河|cosmos|galaxy/i, 'cosmos'],
  [/波浪|拓扑|地形|丝带|ribbon|wave\s*grid|topograph/i, 'ribbon'],
  [/陀螺|雷达|光环|仪表环|rings|radar|gyro/i, 'rings'],
  [/晶体|棱镜|多面体|prism|crystal/i, 'prism'],
];

function resolveRecommendedWebglPreset(lower: string, familyPreset: WebglStagePresetId, motionDial: number): WebglStagePresetId {
  if (motionDial <= 3) return 'none';
  return WEBGL_KEYWORD_RULES.find(([re]) => re.test(lower))?.[1] ?? familyPreset;
}

export function resolveDynamicAestheticBlueprint(requirement: string, designNotes?: string | null) {
  const lower = `${requirement}\n${designNotes ?? ''}`.toLowerCase();
  const isExplicitNoAnim = /不要动画|无动画|静态|极速|no\s*animation/i.test(lower);
  const explicitMotionRequest = !isExplicitNoAnim &&
    /动画|动效|特效|炫酷|惊艳|粒子|流体|沉浸|3d|webgl|微交互|视差|流光|animation|motion\s*effects|interactive\s*3d|particles|shaders/i.test(lower);
  const isExplicitShowcase = explicitMotionRequest || /官网|落地页|发布页|品牌页|展示站|纯前端|纯web|landing|showcase|hero/i.test(lower);
  const isExplicitAdmin = /后台|管理系统|erp|报销|对账|审批流|门诊|挂号|运维台|admin|backoffice/i.test(lower) && !isExplicitShowcase;

  let matched: WebsiteStyleFamily = isExplicitAdmin
    ? STYLE_FAMILIES[8]!
    : (STYLE_FAMILIES.find((f) => f.keywords.test(lower)) ?? STYLE_FAMILIES[7]!);
  if (!isExplicitAdmin && isExplicitShowcase && matched.id === 'calm-saas-workbench') matched = STYLE_FAMILIES[1]!;

  let { variance, motion, density } = matched.defaultDials;
  if (explicitMotionRequest) { motion = Math.max(motion, 9); variance = Math.max(variance, 8); }
  if (/极简|留白|克制|安静|呼吸感|minimal|calm|clean|editorial/i.test(lower)) {
    density = Math.min(density, 4);
    if (!explicitMotionRequest) motion = Math.min(motion, 6);
  }
  if (/高密度|紧凑|专业终端|大屏|数据密集|dense|compact|terminal/i.test(lower)) density = Math.max(density, 8);
  if (isExplicitNoAnim) motion = 2;

  const dials: DesignDials = { variance: clampDial(variance), motion: clampDial(motion), density: clampDial(density) };
  const spacingRule = dials.density <= 4
    ? 'Spacious Editorial Scale (section padding 88–108px, card padding 28–34px, generous whitespace)'
    : dials.density >= 8
      ? 'High-Density Precision Scale (section padding 20–32px, card/cell padding 12–16px, 1px hairline dividers)'
      : 'Rich Balanced Showcase Scale (section padding 64–80px, card padding 22–26px, zero empty dead zones)';

  const layoutPattern = LAYOUT_PATTERNS[matched.layoutPatternId];
  const surfaceMaterial = SURFACE_MATERIALS[matched.surfaceMaterialId];
  const basePreset: WebglStagePresetId = explicitMotionRequest && matched.recommendedWebglPreset === 'none' ? 'beams' : matched.recommendedWebglPreset;
  const recommendedWebglPreset = resolveRecommendedWebglPreset(lower, basePreset, dials.motion);
  const recommendedIconStyle = ICON_MAP.get(matched.recommendedIconStyleId) ?? ICON_AESTHETIC_LIBRARY[0]!;
  const matchedInteractionPatterns = matched.interactionPatternIds.map((id) => INTERACTION_MAP.get(id)).filter((e): e is InteractionDesignEntry => Boolean(e));
  const matchedMotionLibraries = matched.motionLibraryIds
    .map((id) => MOTION_3D_MAP.get(id))
    .filter((e): e is Motion3dLibraryEntry => Boolean(e) && (dials.motion > 3 || e!.category !== 'shader-3d'));

  const baseEffects = dials.motion <= 3
    ? matched.recommendedEffects.filter((e) => !/webgl|globe|parallax|beam|marquee|shimmer|magnetic|tilt|blur-in|glow-border/.test(e))
    : matched.recommendedEffects;
  const recommendedEffects = Array.from(new Set([
    ...baseEffects,
    ...(explicitMotionRequest ? ['[data-ff-3d-stage]', '[data-ff-scroll-scale]', '[data-ff-curtain]', '[data-ff-blur-in]', '[data-ff-glow-border]', '[data-ff-spotlight]', '[data-ff-stagger-group]', '[data-ff-tabs]', '[data-ff-ticker]', '[data-ff-scroll-progress]'] : []),
  ]));

  const webglStageGuide = recommendedWebglPreset === 'none'
    ? 'NONE (Calm/Precision Domain — keep 0 WebGL canvases; optionally use zero-WebGL `[data-ff-3d-stage]` perspective window or crisp 140ms micro-transitions).'
    : recommendedWebglPreset === 'globe'
      ? '`canvas[data-ff-globe]` (WebGL Cobe 3D globe with real world continents & arcs — prefer `.ff-3d-card-accent` corner Bento accent or `.ff-3d-stage-seamless`; single-renderer law)'
      : `\`canvas[data-ff-webgl="${recommendedWebglPreset}"]\` (Built-in 120fps studio WebGL preset "${recommendedWebglPreset}"; available presets: beams | mesh | liquid | prism | rings | ribbon | silk | aurora | cosmos | vortex; integrate organically via .ff-3d-ambient-bg [data-ff-mode="ambient"], .ff-3d-card-accent [data-ff-mode="accent"], or .ff-3d-stage-seamless; single-renderer law)`;

  const motionLibrarySummary = matchedMotionLibraries.map((l) => `${l.name} (${l.githubRepo} -> ${l.forgeflowPrimitives.slice(0, 3).join(', ')})`).join(' | ');
  const interactionSummary = matchedInteractionPatterns.map((p) => `${p.name} (${p.githubRepo}: ${p.uxPrinciple})`).join(' | ');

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
    ...(explicitMotionRequest ? [
      `- EXPLICIT RICH ANIMATION & FX ESCALATION (elevate with taste, NEVER gimmick soup!): (1) Use subtle spatial craft where earned (${webglStageGuide}; prefer .ff-3d-ambient-bg [data-ff-mode="ambient"], .ff-3d-card-accent, or zero-WebGL [data-ff-3d-stage]), (2) [data-ff-scroll-scale]/[data-ff-curtain]/[data-ff-blur-in] headline & visual unveils, (3) selective [data-ff-glow-border]+[data-ff-spotlight]+[data-ff-stagger-group], (4) [data-ff-tabs]+[data-ff-ticker]+[data-ff-scroll-progress]+animateFlipLayout() & SPRING_PRESETS.apple — NEVER stack [data-ff-beam] onto 3D canvases.`,
    ] : []),
  ];

  return {
    family: matched, dials, explicitMotionRequest, layoutPattern, surfaceMaterial,
    recommendedWebglPreset, recommendedIconStyle, matchedInteractionPatterns,
    matchedMotionLibraries, recommendedEffects, promptBlock: promptLines.join('\n'),
  };
}
