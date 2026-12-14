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
    hook: 'canvas[data-ff-webgl] / canvas[data-ff-globe]',
    category: '3d',
    purpose: '内置 120fps WebGL 流体晶体/极光/星云舞台与 3D 飞线地球仪（自动 DPR<=2 与离屏暂停）',
    restraintRule: '仅高动效展示页首屏使用 1 处；后台/表格/画册页严禁强行挂载 3D',
  },
];

export interface WebsiteStyleFamily {
  id: string;
  name: string;
  shortName: string;
  exemplars: string;
  keywords: RegExp;
  defaultDials: DesignDials;
  layoutPatternId: LayoutPatternId;
  surfaceMaterialId: SurfaceMaterialId;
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
    recommendedEffects: ['[data-ff-grid-bg]', '[data-ff-marquee]', '[data-ff-tabs]', '[data-ff-beam]', '[data-ff-spotlight]', 'canvas[data-ff-globe]', '.ff-bento', '.ff-pressable'],
    surfacePhysics:
      'Deep obsidian canvas (#070b10 -> #0f1722 -> #162131), 1px top-edge specular glass highlight (box-shadow: inset 0 1px 0 rgba(255,255,255,0.09), 0 20px 40px -14px rgba(0,0,0,0.6)), concentric radii (outer 18px / inner 10px), crisp cyan-emerald (#2dd4bf) & sky (#38bdf8) accents, semantic up (#22c55e) / down (#ef4444) tabular-nums.',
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
    recommendedEffects: ['[data-ff-grid-bg]', '[data-ff-shimmer]', '[data-ff-tabs]', '[data-ff-beam]', '[data-ff-spotlight]', 'canvas[data-ff-webgl="prism"]', '.ff-bento', '.ff-glass'],
    surfacePhysics:
      'Graphite-charcoal elevation (#090b10 -> #11151e -> #181e2a), 1px hairline border rgba(255,255,255,0.08) + top inner sheen inset 0 1px 0 rgba(255,255,255,0.08), concentric radii (outer 16px / inner 10px), ice-white headlines with muted slate-400 body and emerald/cyan precision accents.',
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
    recommendedEffects: ['[data-ff-aurora-bg]', '[data-ff-scroll-progress]', '[data-ff-tabs]', '[data-ff-spotlight]', '[data-ff-ticker]', 'canvas[data-ff-webgl="aurora"]', '.ff-bento'],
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
    recommendedEffects: ['[data-ff-scroll-progress]', '[data-ff-parallax]', '[data-ff-text-reveal]', '[data-ff-tabs]', '[data-ff-ticker]', 'canvas[data-ff-webgl="prism"]', '.ff-bento'],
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
    recommendedEffects: ['[data-ff-scroll-progress]', '[data-ff-text-reveal]', '[data-ff-reveal]', '[data-ff-tabs]', '.ff-surface-hairline', '.ff-pressable'],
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
    recommendedEffects: ['[data-ff-tabs]', '[data-ff-ticker]', '[data-ff-reveal]', '.ff-bento', '.ff-pressable'],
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
  layoutPattern: LayoutPatternSpec;
  surfaceMaterial: SurfaceMaterialSpec;
  recommendedEffects: readonly string[];
  promptBlock: string;
} {
  const combined = `${requirement}\n${designNotes ?? ''}`;
  const lower = combined.toLowerCase();

  const isExplicitShowcase =
    /官网|落地页|发布页|品牌页|展示站|纯前端|纯web|炫酷|惊艳|动画效果|动效|3d|landing|showcase|hero/i.test(lower);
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
  if (/炫酷|惊艳|3d|粒子|流体|沉浸|动效|动画|interactive|immersive|webgl/i.test(lower)) {
    motion = Math.max(motion, 9);
    variance = Math.max(variance, 8);
  }
  if (/极简|留白|克制|安静|呼吸感|minimal|calm|clean|editorial/i.test(lower)) {
    density = Math.min(density, 4);
    motion = Math.min(motion, 6);
  }
  if (/高密度|紧凑|专业终端|大屏|数据密集|dense|compact|terminal/i.test(lower)) {
    density = Math.max(density, 8);
  }
  if (/不要动画|无动画|静态|极速|no\s*animation/i.test(lower)) {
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
  const recommendedEffects =
    dials.motion <= 3
      ? matched.recommendedEffects.filter(
          (e) => !/webgl|globe|parallax|beam|marquee|shimmer|magnetic|tilt/.test(e)
        )
      : matched.recommendedEffects;

  const promptBlock = [
    `Dynamic Aesthetic & Motion Intelligence Profile (Matched Family: ${matched.name} | Exemplars: ${matched.exemplars}):`,
    `- Computed Design Dials: Variance=${dials.variance}/10 | Motion=${dials.motion}/10 | Density=${dials.density}/10 -> ${spacingRule}`,
    `- Layout Architecture [${layoutPattern.name}]: ${layoutPattern.gridFormula} | Above-the-Fold: ${layoutPattern.aboveTheFoldRule} | Responsive: ${layoutPattern.responsiveCollapse}`,
    `- Optical Surface Material [${surfaceMaterial.name}]: ${surfaceMaterial.lightingPhysics} | Radii: ${surfaceMaterial.radiusMath} | Image Outlines: ${surfaceMaterial.imageOutlineRule}`,
    `- Surface & Optical Craft Physics: ${matched.surfacePhysics} STRICTLY obey Concentric Border Radius math (R_outer = R_inner + padding), apply -webkit-font-smoothing: antialiased, text-wrap: balance on headings, tabular-nums on all metrics, and tactile active:scale(0.96) on buttons.`,
    `- Pre-Built Motion & Layout Primitives to Compose: ${recommendedEffects.join(', ')} (all GPU-composited in /motion-kit.css & /motion-kit.js with automatic prefers-reduced-motion fallback).`,
    `- Page Section Narrative Flow: ${matched.sectionFlowBlueprint}`,
    `- Anti-Empty-Card Visual Richness Recipe: ${matched.cardVisualDensityRecipe}`,
    `- Calibrated Motion & 3D Choreography: ${matched.motionChoreographyRecipe}`,
  ].join('\n');

  return {
    family: matched,
    dials,
    layoutPattern,
    surfaceMaterial,
    recommendedEffects,
    promptBlock,
  };
}
