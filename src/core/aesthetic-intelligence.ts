/**
 * Dynamic Aesthetic & Motion Intelligence Engine (`src/core/aesthetic-intelligence.ts`).
 *
 * Synthesizes three industry-leading open-source design engineering paradigms:
 * 1. `nextlevelbuilder/ui-ux-pro-max` — Cross-domain vertical reasoning, Page Section Blueprints,
 *    and 3 Quantitative Design Dials (`variance`, `motion`, `density` on a 1–10 scale).
 * 2. `VoltAgent/awesome-design-md` & `brandmd` — Curated flagship website DNA profiles (Linear/Raycast,
 *    Stripe, OKX/Phantom Web3, Apple Hardware, Vercel/Supabase, Aesop/Monocle, Notion, Airbnb, Clay)
 *    plus an SSRF-safe Headless Chrome live reference URL computed-style DNA extractor.
 * 3. Emil Kowalski & Rauno Freiberg (`make-interfaces-feel-better`) — Micro-craft optical physics
 *    (concentric border radii `R_outer = R_inner + padding`, multi-layer optical shadows + 1px specular
 *    top hairlines, interruptible transitions, asymmetric exit<enter timing, and inline SVG card visuals).
 */
import net from 'node:net';
import {
  detectBrowserToolchain,
  launchIsolatedHeadlessChrome,
  MinimalCdpClient,
  waitForDebuggablePageTarget,
  withBrowserSlot,
} from './web-browser-verifier.js';

export interface DesignDials {
  /** 1-3: Symmetric aligned grid | 4-7: Balanced split | 8-10: Asymmetric Bento & bold scale contrast */
  variance: number;
  /** 1-3: Instant 100ms feedback | 4-7: Functional FLIP/ViewTransition/Ticker | 8-10: Flagship 3D Stage + Marquee + Beam */
  motion: number;
  /** 1-3: Spacious luxury/editorial (88-112px) | 4-7: Rich balanced showcase (64px) | 8-10: Compact ops console (20-32px) */
  density: number;
}

export interface WebsiteStyleFamily {
  id: string;
  name: string;
  exemplars: string;
  keywords: RegExp;
  defaultDials: DesignDials;
  surfacePhysics: string;
  sectionFlowBlueprint: string;
  cardVisualDensityRecipe: string;
  motionChoreographyRecipe: string;
}

export interface ExtractedUrlStyleDna {
  url: string;
  polarity: 'dark' | 'light';
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
  accentColor: string;
  headingFont: string;
  bodyFont: string;
  borderRadius: string;
  boxShadow: string;
}

const STYLE_FAMILIES: readonly WebsiteStyleFamily[] = [
  {
    id: 'obsidian-web3-liquidity',
    name: '黑曜石流体金融终端风 (Obsidian Web3 & Liquidity Flagship)',
    exemplars: 'OKX · Phantom · Uniswap · Raycast',
    keywords: /虚拟币|加密|行情|交易所|链上|钱包|代币|合约|web3|crypto|defi|nft|token|dex|swap|blockchain/i,
    defaultDials: { variance: 9, motion: 9, density: 6 },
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
    exemplars: 'Linear · Vercel · Resend · Supabase',
    keywords: /ai\s*官网|智能体|开发者|云平台|引擎|基础设施|编译器|工作流官网|agent|devtools|sdk|cloud|saas\s*landing|ai\s*product/i,
    defaultDials: { variance: 8, motion: 8, density: 6 },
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
    exemplars: 'Stripe · Mercury · Ramp · Brex',
    keywords: /支付官网|跨境|金融科技|企业服务官网|结算平台|银行|财资|fintech|payment|treasury|b2b\s*landing|enterprise\s*landing/i,
    defaultDials: { variance: 8, motion: 7, density: 6 },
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
    exemplars: 'Apple · Teenage Engineering · Nothing',
    keywords: /硬件|数码|耳机|穿戴|汽车|新能源|机器人|无人机|相机|手机|旗舰产品|hardware|device|ev|robotics|wearable/i,
    defaultDials: { variance: 9, motion: 8, density: 4 },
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
    exemplars: 'Aesop · Monocle · Kinfolk · Bottega',
    keywords: /奢侈|香氛|护肤|酒店|建筑|画廊|家居|茶|咖啡品牌|杂志|出版|美学|luxury|atelier|fashion|architecture|hospitality|editorial/i,
    defaultDials: { variance: 7, motion: 5, density: 3 },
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
    exemplars: 'Duolingo · Headspace · Arc · Linear Mobile',
    keywords: /教育|学习|儿童|宠物|社交|习惯|打卡|健身|健康生活|音乐|播客|美食|菜谱|edtech|pet|habit|social|wellness|fitness/i,
    defaultDials: { variance: 7, motion: 7, density: 5 },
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
    exemplars: 'Gumroad · Figma Config · Teenage Studio · Awwwards Indie',
    keywords: /创意工作室|独立游戏|黑客松|潮流|艺术展|音乐节|作品集|投票|活动官网|brutalist|indie|hackathon|festival|creative\s*agency/i,
    defaultDials: { variance: 9, motion: 7, density: 5 },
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
    exemplars: 'Attio · Notion · Height · Cal.com',
    keywords: /协作|项目管理|工单|客户管理|crm|看板|日程|预约|知识库|文档|笔记|客服|oa|hr|saas|workspace|kanban|booking/i,
    defaultDials: { variance: 5, motion: 5, density: 7 },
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
    exemplars: 'Bloomberg Web · Grafana · Datadog · Stripe Dashboard',
    keywords: /后台|管理系统|erp|财务|报销|对账|账单|报表|库存|审批|医疗|门诊|监控|运维|日志|告警|admin|backoffice|ledger|ops|billing/i,
    defaultDials: { variance: 2, motion: 2, density: 9 },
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
): { family: WebsiteStyleFamily; dials: DesignDials; promptBlock: string } {
  const combined = `${requirement}\n${designNotes ?? ''}`;
  const lower = combined.toLowerCase();

  const isExplicitShowcase =
    /官网|落地页|发布页|品牌页|展示站|纯前端|纯web|炫酷|惊艳|动画效果|动效|3d|landing|showcase|hero/i.test(lower);
  const isExplicitAdmin =
    /后台|管理系统|erp|报销|对账|审批流|门诊|挂号|运维台|admin|backoffice/i.test(lower) && !isExplicitShowcase;

  let matched: WebsiteStyleFamily = STYLE_FAMILIES[7]!; // default: calm-saas-workbench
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
      matched = STYLE_FAMILIES[1]!; // upgrade generic官网 to linear-spatial-product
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

  const promptBlock = [
    `Dynamic Aesthetic & Motion Intelligence Profile (Matched Family: ${matched.name} | Exemplars: ${matched.exemplars}):`,
    `- Computed Design Dials: Variance=${dials.variance}/10 | Motion=${dials.motion}/10 | Density=${dials.density}/10 -> ${spacingRule}`,
    `- Surface & Optical Craft Physics: ${matched.surfacePhysics} STRICTLY obey Concentric Border Radius math (R_outer = R_inner + padding), apply -webkit-font-smoothing: antialiased, text-wrap: balance on headings, tabular-nums on all metrics, and tactile active:scale(0.97) on buttons.`,
    `- Page Section Narrative Flow: ${matched.sectionFlowBlueprint}`,
    `- Anti-Empty-Card Visual Richness Recipe: ${matched.cardVisualDensityRecipe}`,
    `- Calibrated Motion & 3D Choreography: ${matched.motionChoreographyRecipe}`,
  ].join('\n');

  return { family: matched, dials, promptBlock };
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIPv4(h)) {
    const p = h.split('.').map(Number);
    return (
      p[0] === 10 ||
      p[0] === 127 ||
      p[0] === 0 ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1]! >= 16 && p[1]! <= 31) ||
      (p[0] === 192 && p[1] === 168)
    );
  }
  if (net.isIPv6(h)) {
    return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  }
  return false;
}

export function findFirstPublicHttpsReferenceUrl(text: string): string | null {
  const matches = text.match(/https:\/\/[a-zA-Z0-9.-]+(?:\.[a-zA-Z]{2,})(?:\/[^\s"'<>)]*)?/g);
  if (!matches) return null;
  for (const raw of matches) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && !isBlockedPrivateHost(u.hostname) && !/github\.com\/.*\.git$/i.test(u.href)) {
        return u.href;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

/**
 * `brandmd` / `awesome-design-md`-style Live Website Style DNA Extractor.
 * Visits a public HTTPS reference URL in isolated Headless Chrome (4.5s timeout, SSRF-guarded)
 * and extracts real computed surface/accent palette, font families, border radius, and shadow tokens.
 */
export async function extractLiveWebsiteStyleDna(rawUrl: string): Promise<ExtractedUrlStyleDna | null> {
  if (process.env.FORGEFLOW_DISABLE_URL_STYLE_EXTRACT === 'true') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || isBlockedPrivateHost(parsed.hostname)) return null;
  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) return null;
  const exe = browser.executablePath;

  return withBrowserSlot(async () => {
    let chrome: { port: number; close: () => Promise<void> } | null = null;
    let cdp: MinimalCdpClient | null = null;
    try {
      chrome = await launchIsolatedHeadlessChrome(exe);
      const wsUrl = await waitForDebuggablePageTarget(chrome.port, 5000);
      cdp = await MinimalCdpClient.connect(wsUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Page.navigate', { url: parsed.href });
      await new Promise((r) => setTimeout(r, 1800));

      return await cdp.evaluate<ExtractedUrlStyleDna | null>(`(() => {
        const b = document.body;
        if (!b) return null;
        const bs = getComputedStyle(b);
        const h1 = document.querySelector('h1, h2');
        const hs = h1 ? getComputedStyle(h1) : bs;
        const btn = document.querySelector('a[class*="btn"], button, a[href]');
        const bts = btn ? getComputedStyle(btn) : bs;
        const card = document.querySelector('article, section div[class*="card"], main > section > div');
        const cs = card ? getComputedStyle(card) : bs;
        const m = (bs.backgroundColor || '').match(/\\d+/g);
        const lum = m ? (Number(m[0]) * 299 + Number(m[1]) * 587 + Number(m[2]) * 114) / 1000 : 255;
        return {
          url: location.href,
          polarity: lum < 110 ? 'dark' : 'light',
          backgroundColor: bs.backgroundColor || '#0b0e13',
          surfaceColor: cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : bs.backgroundColor,
          textColor: hs.color || bs.color || '#f8fafc',
          accentColor: bts.backgroundColor && bts.backgroundColor !== 'rgba(0, 0, 0, 0)' ? bts.backgroundColor : bts.color,
          headingFont: (hs.fontFamily || '').slice(0, 120),
          bodyFont: (bs.fontFamily || '').slice(0, 120),
          borderRadius: cs.borderRadius && cs.borderRadius !== '0px' ? cs.borderRadius : (bts.borderRadius || '12px'),
          boxShadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 140) : 'none',
        };
      })()`);
    } catch {
      return null;
    } finally {
      cdp?.close();
      if (chrome) await chrome.close();
    }
  });
}
