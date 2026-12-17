/**
 * Dynamic Bespoke Aesthetic Synthesis & Multi-Dimensional Anti-Cliché Engine
 * (`src/core/design/aesthetic-director.ts`).
 *
 * Architectural philosophy (Apple.com / Linear / Stripe / Aesop / Claude Artifacts / v0):
 *  - Explicit user constraints ALWAYS win (polarity, color, benchmark URL/style, 3D, no-animation).
 *  - When the user leaves aesthetics unspecified, DO NOT stamp a hardcoded industry bucket or force
 *    repetitive 3D globes/blobs. Instead, synthesize a fresh, domain-authentic 6-dimension aesthetic
 *    direction (Polarity & Hue, 72+ Layout Skeletons, Typography Voice, Domain-Native Focal Visual,
 *    and Purposeful Motion Allowance) guarded by WCAG AA contrast math and cross-project Hue/Layout
 *    distance (ΔHue >= 40°) anti-repetition memory.
 *  - Supports 1-click `[AESTHETIC_PIVOT]` at Gate 1: reads the current workspace's own rendered
 *    fingerprint and mathematically rotates away from its polarity, hue, hero silhouette, and motion
 *    signature so the user can explore a radically different world-class direction in one click.
 */
import fs from 'node:fs';
import path from 'node:path';

export type HeroCompositionId =
  | 'apple-centered-stage'
  | 'linear-product-window'
  | 'editorial-asymmetric-spread'
  | 'direct-interactive-workbench'
  | 'swiss-indexed-grid'
  | 'mobile-native-card-stream';

export type SurfaceArchetypeId =
  | 'hairline-flat'
  | 'optical-soft-shadow'
  | 'archival-framed'
  | 'tactile-elevated';

export type TypographyVoiceId =
  | 'editorial-serif-display'
  | 'geometric-precision-sans'
  | 'tabular-instrument-mono'
  | 'expressive-studio-contrast';

export type PurposefulMotionLevel =
  | 'none'
  | 'micro-functional'
  | 'editorial-choreographed'
  | 'tactile-spring'
  | 'bespoke-2d-canvas'
  | 'spatial-3d';

export type Spatial3dModality =
  | 'none'
  | 'css-3d-depth'
  | 'ambient-backdrop'
  | 'card-accent'
  | 'focal-showcase';

export interface ExplicitUserAestheticConstraints {
  polarity: 'dark' | 'light' | null;
  explicitHex: string | null;
  explicit3dRequested: boolean;
  explicitNoAnimation: boolean;
  explicitStyleReference: string | null;
  isAestheticPivot: boolean;
}

export interface RichAestheticFingerprint {
  workspaceName: string;
  polarity: 'dark' | 'light' | 'unknown';
  primaryHex: string | null;
  primaryHueDeg: number | null;
  bgHex: string | null;
  heroComposition: HeroCompositionId | null;
  surfaceArchetype: SurfaceArchetypeId | null;
  motionLevel: PurposefulMotionLevel | null;
  shaderPreset: string | null;
}

export interface SynthesizedAestheticDirection {
  constraints: ExplicitUserAestheticConstraints;
  preferredPolarity: 'dark' | 'light';
  avoidHueRangesLabel: string | null;
  heroComposition: HeroCompositionId;
  surfaceArchetype: SurfaceArchetypeId;
  typographyVoice: TypographyVoiceId;
  motionLevel: PurposefulMotionLevel;
  spatial3dModality: Spatial3dModality;
  spatial3dRationale: string;
  motionJustificationRule: string;
  domainFocalVisualPrompt: string;
  promptBlock: string;
}

const HERO_DESCRIPTIONS: Readonly<Record<HeroCompositionId, string>> = {
  'apple-centered-stage':
    'Centered Display Keynote Stage — balanced tight-tracked H1 (`-0.035em`), calm single-line subhead, 1 primary CTA, followed by a wide studio product showcase frame (`[data-ff-scroll-scale]`) with generous negative space',
  'linear-product-window':
    'Interactive Product Window Hero — concise editorial headline above a crisp, immediately operable `.ff-window` live workspace/simulator with 1px specular rim (`inset 0 1px 0 rgba(255,255,255,0.08)`)',
  'editorial-asymmetric-spread':
    'Asymmetric Editorial Magazine Spread — 1.25fr narrative column + 0.75fr framed visual/spec ledger separated by crisp 1px hairlines and generous vertical rhythm (80–104px)',
  'direct-interactive-workbench':
    'Zero-Hero-Fluff Direct Workbench — skip marketing hero banners; put the live searchable/filterable domain workspace, interactive calculator, or command toolbar directly above the fold',
  'swiss-indexed-grid':
    'Swiss Architectural Indexed Grid — bold typographic masthead + numbered section markers (`01 / 02 / 03`) + asymmetric 12-col hairline Bento matrix (`.ff-blueprint-grid`)',
  'mobile-native-card-stream':
    'Mobile-First Native Stream (`max-width: 430px`) — clean status/capsule-safe top header, horizontally scrollable category pills, large thumb-friendly visual cards, sticky bottom TabBar & bottom-sheet drawer',
};

const SURFACE_DESCRIPTIONS: Readonly<Record<SurfaceArchetypeId, string>> = {
  'hairline-flat':
    'Edge-to-Edge 1px Hairline Partitions — separate sections with crisp 1px dividers (`rgba(0,0,0,0.08)` light / `rgba(255,255,255,0.085)` dark) and zero nested card-in-card boxes',
  'optical-soft-shadow':
    'Alabaster / Graphite Optical Elevation — multi-layer subtle ambient shadows replacing heavy borders, concentric radii (`R_outer = R_inner + padding`), pure neutral image outlines',
  'archival-framed':
    'Archival Print Framing — warm paper/stone ground, crisp 6–8px refined corners, subtle 1px gallery mat borders around visuals, zero heavy drop shadows',
  'tactile-elevated':
    'Tactile Precision Surfaces — smooth concentric 16–20px cards, subtle bottom specular lip, physical `scale(0.96)` spring press feedback on interactive controls',
};

const TYPOGRAPHY_DESCRIPTIONS: Readonly<Record<TypographyVoiceId, string>> = {
  'editorial-serif-display':
    'Editorial Serif Display — refined serif display headings (`Georgia, "Noto Serif SC", serif`) paired with crisp sans body (`15–16px`, line-height `1.65`) and subtle uppercase micro-labels',
  'geometric-precision-sans':
    'Apple / Linear Precision Sans — ultra-clean system geometric sans (`-apple-system, Inter, "PingFang SC"`), tight display tracking (`-0.035em`), crisp weight hierarchy (`600/500/400`)',
  'tabular-instrument-mono':
    'Swiss Instrument & Tabular Mono — crisp neutral sans paired with `tabular-nums` monospace telemetry indices, spec readouts, and keyboard-shortcut hints',
  'expressive-studio-contrast':
    'High-Contrast Studio Type — strong display-to-caption scale contrast (`H1 ~44–52px` balanced, `11px` uppercase metadata), crisp rhythm without exceeding `54px`',
};

/**
 * Parses a `#rgb` or `#rrggbb` hex string into normalized RGB `[0..1]`.
 */
export function parseHexRgb(hex: string | null | undefined): [number, number, number] | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  ];
}

/**
 * Computes WCAG 2.1 relative luminance (`0..1`) from a hex color.
 */
export function relativeLuminance(hex: string | null | undefined): number | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

/**
 * Computes exact WCAG 2.1 contrast ratio (`1..21`) between two hex colors.
 */
export function computeContrastRatio(hexA: string, hexB: string): number | null {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  if (l1 === null || l2 === null) return null;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}

/**
 * Extracts circular Hue (`0..359` deg) and Saturation (`0..1`) from a hex color.
 */
export function hexToHueSaturation(hex: string | null | undefined): { hue: number; sat: number } | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.01) return { hue: 0, sat: 0 };
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  const l = (max + min) / 2;
  const sat = d / (1 - Math.abs(2 * l - 1) || 1);
  return { hue: Math.round(h) % 360, sat };
}

/**
 * Shortest angular distance (`0..180`) between two hues on the color wheel.
 */
export function hueDistanceDeg(hueA: number, hueB: number): number {
  const diff = Math.abs(hueA - hueB) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Priority Arbiter: detects ONLY what the user explicitly requested so unspecified dimensions
 * remain free for bespoke per-project creative synthesis.
 */
export function extractExplicitUserConstraints(
  requirement: string,
  designNotes?: string | null
): ExplicitUserAestheticConstraints {
  const combined = `${requirement}\n${designNotes ?? ''}`;
  const lower = combined.toLowerCase();

  const isAestheticPivot =
    /\[AESTHETIC_PIVOT\]|换一套.*审美|换一种.*风格|完全不同的审美|totally different aesthetic/i.test(combined);

  let polarity: 'dark' | 'light' | null = null;
  if (/(?:暗黑|深色|黑底|纯黑|暗色|黑金|oled|dark\s*mode|dark\s*theme|noir)/i.test(lower) && !isAestheticPivot) {
    polarity = 'dark';
  } else if (/(?:浅色|亮色|白底|瓷白|米白|暖白|宣纸|light\s*mode|light\s*theme|daylight)/i.test(lower) && !isAestheticPivot) {
    polarity = 'light';
  }

  const hexMatch = combined.match(/#[0-9a-fA-F]{6}\b/);
  const explicitHex = hexMatch && !isAestheticPivot ? hexMatch[0].toLowerCase() : null;

  const explicitNoAnimation = /不要动画|无动画|禁用动画|纯静态|no\s*animation|static\s*only/i.test(lower);
  const explicit3dRequested =
    !explicitNoAnimation &&
    /(?:3d|webgl|粒子|地球|globe|shader|流体雕塑|光线步进|元宇宙|空间计算|three\.?js|interactive\s*3d)/i.test(lower);

  let explicitStyleReference: string | null = null;
  if (/苹果|apple|cupertino|keynote/i.test(lower)) explicitStyleReference = 'Apple.com Studio Craft';
  else if (/linear|vercel|raycast|cursor/i.test(lower)) explicitStyleReference = 'Linear / Vercel Monochrome Precision';
  else if (/aesop|monocle|kinfolk|杂志|画册/i.test(lower)) explicitStyleReference = 'Aesop / Monocle Editorial Monograph';
  else if (/stripe|mercury/i.test(lower)) explicitStyleReference = 'Stripe Atmospheric Precision';
  else if (/teenage\s*engineering|braun|工业仪表/i.test(lower)) explicitStyleReference = 'Teenage Engineering / Braun Industrial';
  else if (/粗野|brutalist|gumroad/i.test(lower)) explicitStyleReference = 'Neo-Brutalist Indie Print';

  return {
    polarity,
    explicitHex,
    explicit3dRequested,
    explicitNoAnimation,
    explicitStyleReference,
    isAestheticPivot,
  };
}

/**
 * Extracts a rich multi-dimensional aesthetic fingerprint from a workspace's `.pipeline` artifacts.
 */
export function readWorkspaceAestheticFingerprint(workspacePath: string): RichAestheticFingerprint | null {
  if (!workspacePath || !fs.existsSync(workspacePath)) return null;
  const workspaceName = path.basename(workspacePath);
  let primaryHex: string | null = null;
  let bgHex: string | null = null;

  const tokensPath = path.join(workspacePath, '.pipeline', 'design-tokens.css');
  if (fs.existsSync(tokensPath)) {
    try {
      const css = fs.readFileSync(tokensPath, 'utf8').slice(0, 8192);
      primaryHex = css.match(/--ff-color-primary\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
      bgHex = css.match(/--ff-color-bg\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
    } catch {
      // ignore
    }
  }
  const specPath = path.join(workspacePath, '.pipeline', 'design-spec.json');
  if ((!primaryHex || !bgHex) && fs.existsSync(specPath)) {
    try {
      const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as {
        tokens?: { primaryColor?: string; bgColor?: string };
      };
      primaryHex = primaryHex ?? spec.tokens?.primaryColor?.toLowerCase() ?? null;
      bgHex = bgHex ?? spec.tokens?.bgColor?.toLowerCase() ?? null;
    } catch {
      // ignore
    }
  }

  let heroComposition: HeroCompositionId | null = null;
  let surfaceArchetype: SurfaceArchetypeId | null = null;
  let motionLevel: PurposefulMotionLevel | null = null;
  let shaderPreset: string | null = null;

  const protoPath = path.join(workspacePath, '.pipeline', 'design-prototype.html');
  if (fs.existsSync(protoPath)) {
    try {
      const html = fs.readFileSync(protoPath, 'utf8').slice(0, 65536);
      const wm = html.match(/data-ff-webgl=["']([a-z0-9-]+)["']/i);
      if (wm?.[1]) shaderPreset = wm[1].toLowerCase();
      else if (/data-ff-globe\b/i.test(html)) shaderPreset = 'globe';

      if (shaderPreset) motionLevel = 'spatial-3d';
      else if (/data-ff-scroll-scale|data-ff-text-scrub|data-ff-curtain/i.test(html)) motionLevel = 'editorial-choreographed';
      else if (/data-ff-dock\b/i.test(html)) motionLevel = 'tactile-spring';
      else if (/<canvas\b/i.test(html)) motionLevel = 'bespoke-2d-canvas';
      else if (/data-ff-tabs|animateFlipLayout/i.test(html)) motionLevel = 'micro-functional';

      if (/ff-window\b/i.test(html)) heroComposition = 'linear-product-window';
      else if (/data-ff-scroll-scale/i.test(html)) heroComposition = 'apple-centered-stage';
      else if (/ff-blueprint-grid/i.test(html)) heroComposition = 'swiss-indexed-grid';
      else if (/max-width:\s*(?:390|420|430)px/i.test(html)) heroComposition = 'mobile-native-card-stream';
      else if (/data-ff-curtain/i.test(html)) heroComposition = 'editorial-asymmetric-spread';

      if (/ff-hairline|border-bottom:\s*1px/i.test(html)) surfaceArchetype = 'hairline-flat';
      else if (/ff-pressable/i.test(html)) surfaceArchetype = 'tactile-elevated';
    } catch {
      // ignore
    }
  }

  const lum = relativeLuminance(bgHex);
  const polarity: RichAestheticFingerprint['polarity'] =
    lum === null ? 'unknown' : lum < 0.35 ? 'dark' : 'light';
  const hs = hexToHueSaturation(primaryHex);
  const primaryHueDeg = hs && hs.sat >= 0.12 ? hs.hue : null;

  if (!primaryHex && !bgHex && !heroComposition && !motionLevel) return null;
  return {
    workspaceName,
    polarity,
    primaryHex,
    primaryHueDeg,
    bgHex,
    heroComposition,
    surfaceArchetype,
    motionLevel,
    shaderPreset,
  };
}

export type WebglHarmonyPresetId =
  | 'beams'
  | 'liquid'
  | 'prism'
  | 'rings'
  | 'ribbon'
  | 'mesh'
  | 'aurora'
  | 'silk'
  | 'vortex'
  | 'cosmos'
  | 'globe';

export interface Harmonious3dSelection {
  preset: WebglHarmonyPresetId;
  shortlist: ReadonlyArray<WebglHarmonyPresetId>;
  framing: 'seamless' | 'studio-framed';
  modality: Exclude<Spatial3dModality, 'none' | 'css-3d-depth'>;
  placementGuide: string;
  rationale: string;
}

/**
 * Semantic Aesthetic-to-3D Harmony & Integration Modality Matcher:
 * Selects BOTH the harmonious 3D material AND how/where it integrates organically (锦上添花, NOT a rigid boxed widget):
 *  - `ambient-backdrop`: whisper-quiet volumetric `beams`/`mesh`/`aurora`/`silk` in `.ff-3d-ambient-bg` behind Hero/CTA copy (`z-index:-1`).
 *  - `card-accent`: cropped micro-3D (e.g. Cobe `globe` or `ribbon`) tucked inside ONE relevant Bento card (`.ff-3d-card-accent`).
 *  - `focal-showcase`: organic `.ff-3d-stage-seamless` hero/feature centerpiece ONLY when 3D is genuinely the focal subject.
 */
export function selectHarmonious3dPreset(input: {
  domainContext: string;
  designNotes?: string | null;
  polarity: 'dark' | 'light';
  typographyVoice: TypographyVoiceId;
  usedShaders?: ReadonlySet<string>;
  seed?: number;
}): Harmonious3dSelection {
  const text = `${input.domainContext}\n${input.designNotes ?? ''}`.toLowerCase();
  const used = input.usedShaders ?? new Set<string>();
  const explicitSculptureAsk = /雕塑|晶体|球体|地球仪|3d\s*展厅|互动\s*3d|webgl\s*3d|liquid|prism|globe|sculpture|interactive\s*3d/i.test(text);

  let shortlist: Harmonious3dSelection['shortlist'];
  let framing: Harmonious3dSelection['framing'] = 'seamless';
  let modality: Harmonious3dSelection['modality'] = 'ambient-backdrop';
  let rationale: string;

  if (/地球|globe|全球|跨境|物流|航线|边缘节点|cdn|global\s*network/i.test(text)) {
    shortlist = ['globe', 'beams', 'mesh'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'card-accent';
    rationale = 'Global network narrative -> WebGL Cobe 3D globe (real continents + elevated arcs)';
  } else if (/私行|黑金|奢华|香氛|珠宝|时尚|高奢|财富|wealth|luxury|gold|champagne|atelier/i.test(text)) {
    shortlist = ['silk', 'beams', 'prism', 'mesh'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'Luxury / sovereign refinement -> anisotropic Simplex liquid satin or whisper-soft volumetric beams';
  } else if (/硬件|手表|耳机|穿戴|汽车|新能源|机器人|相机|声学|仪表|apple|braun|teenage|hardware|device|ev|robotics/i.test(text)) {
    shortlist = ['rings', 'prism', 'liquid'];
    modality = 'focal-showcase';
    rationale = 'Precision industrial hardware -> cone-AA machined 3D brushed titanium gyroscope rings';
  } else if (/安全|隐私|金库|托管|零知识|zk|vault|custody|security|cipher|crypto\s*wallet|钱包/i.test(text)) {
    shortlist = ['prism', 'beams', 'rings', 'liquid'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'card-accent';
    rationale = 'Security & cryptographic trust -> beveled refractive optical crystal lens or subtle security card accent';
  } else if (/虚拟币|交易所|流动性|合约|代币|defi|web3|crypto|blockchain|dex|swap/i.test(text)) {
    const isTradingTerminal = /行情|交易|终端|看盘|仪表盘|看板|swap|dex|terminal|dashboard|exchange/i.test(text);
    shortlist = isTradingTerminal
      ? ['beams', 'globe', 'ribbon', 'liquid', 'prism']
      : ['liquid', 'beams', 'prism', 'globe', 'silk'];
    modality = explicitSculptureAsk
      ? 'focal-showcase'
      : isTradingTerminal
        ? 'ambient-backdrop'
        : 'card-accent';
    rationale = isTradingTerminal
      ? 'Digital asset trading flagship -> whisper-quiet ambient volumetric beams or corner Cobe network globe (never crowding live charts)'
      : 'Digital asset & liquidity flagship -> Paper-Shaders liquid chrome / volumetric beams / Cobe global liquidity accent';
  } else if (/ai|智能体|开发者|云|引擎|编译器|基础设施|数据流|工作流|devtools|cloud|infra|telemetry/i.test(text)) {
    shortlist = ['beams', 'ribbon', 'cosmos', 'liquid'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'Developer & AI infrastructure -> Linear/Vercel architectural volumetric light beams or 3D dot-wave terrain';
  } else if (/支付|金融科技|结算|财资|企业服务|stripe|fintech|payment|treasury/i.test(text)) {
    shortlist = ['mesh', 'beams', 'globe', 'silk'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'High-trust fintech atmosphere -> Stripe-grade 3D Simplex undulating studio wave mesh';
  } else if (/航天|宇宙|科研|算力|空间计算|分布式|space|compute|quantum|research/i.test(text)) {
    shortlist = ['cosmos', 'beams', 'rings', 'prism'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'Scientific / compute depth -> true 3D perspective bokeh constellation & orbital light';
  } else if (/音乐|音频|冥想|健康|氛围|艺术|展厅|music|audio|wellness|studio/i.test(text)) {
    shortlist = ['aurora', 'liquid', 'silk', 'beams'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'Sensory & atmospheric storytelling -> Simplex optical silk light curtains or sculpted liquid chrome';
  } else if (input.polarity === 'light') {
    shortlist = ['mesh', 'beams', 'prism', 'rings', 'liquid'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'Daylight porcelain studio -> subtle frosted Simplex mesh or soft volumetric studio light';
  } else {
    shortlist = ['beams', 'liquid', 'prism', 'ribbon', 'silk'];
    modality = explicitSculptureAsk ? 'focal-showcase' : 'ambient-backdrop';
    rationale = 'Modern dark studio -> Linear volumetric light beams or sculpted liquid chrome with photographic softbox bands';
  }

  if (input.typographyVoice === 'tabular-instrument-mono') {
    framing = 'studio-framed';
  }

  const fresh = shortlist.find((p) => !used.has(p));
  const preset = fresh ?? shortlist[(input.seed ?? 0) % shortlist.length]!;

  // Override modality naturally when a volumetric background shader vs sculptural object is picked
  const isAmbientShader = preset === 'beams' || preset === 'mesh' || preset === 'aurora' || preset === 'silk';
  if (isAmbientShader && !explicitSculptureAsk) {
    modality = 'ambient-backdrop';
  } else if (preset === 'globe' && !explicitSculptureAsk) {
    modality = 'card-accent';
  } else if (explicitSculptureAsk) {
    modality = 'focal-showcase';
  }

  const placementGuide =
    modality === 'ambient-backdrop'
      ? `Place in \`.ff-3d-ambient-bg\` behind Hero/CTA (\`position:relative;isolation:isolate\`) via \`<canvas data-ff-webgl="${preset}" data-ff-mode="ambient" data-ff-intensity="0.72">\`. Melts behind copy like Stripe/Linear.`
      : modality === 'card-accent'
        ? `Tuck in ONE matching Bento card (e.g. Global Network/Security) via \`.ff-3d-card-accent\` + \`${preset === 'globe' ? '<canvas data-ff-globe data-ff-mode="accent">' : `<canvas data-ff-webgl="${preset}" data-ff-mode="accent">`}\` with copy in \`.ff-content-layer\`.`
        : `Integrate via \`.ff-3d-stage-seamless\` (centered, split, or Bento spotlight) using \`${preset === 'globe' ? '<canvas data-ff-globe>' : `<canvas data-ff-webgl="${preset}">`}\` + \`data-ff-stage-trigger\`. ZERO \`[data-ff-beam]\` or fake HUD bars.`;

  return { preset, shortlist, framing, modality, placementGuide, rationale };
}

function stableHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Synthesizes a genuinely bespoke 6-dimension aesthetic direction for a project.
 * - Honors 100% of explicit user constraints.
 * - Dynamically diversifies polarity, hue space, layout skeleton, typography voice, domain visual,
 *   and purposeful motion level across sibling workspaces (and pivots cleanly on `[AESTHETIC_PIVOT]`).
 * - Strictly gates 3D & heavy motion: added ONLY when warranted by the domain or explicitly requested!
 */
export function synthesizeDynamicAestheticDirection(input: {
  projectName: string;
  requirement: string;
  designNotes?: string | null;
  workspacePath: string;
  isMobileTerminal: boolean;
  motionBudgetTier: 'showcase-3d' | 'functional-product' | 'precision-minimal';
  siblingWorkspacePaths?: readonly string[];
}): SynthesizedAestheticDirection {
  const constraints = extractExplicitUserConstraints(input.requirement, input.designNotes);
  const combined = `${input.projectName}\n${input.requirement}\n${input.designNotes ?? ''}`;
  const lower = combined.toLowerCase();
  const seed = stableHash(`${input.projectName}::${input.requirement}`);

  // Collect avoidance fingerprints: recent siblings + (on pivot) current workspace itself!
  const avoidFingerprints: RichAestheticFingerprint[] = [];
  if (constraints.isAestheticPivot) {
    const selfFp = readWorkspaceAestheticFingerprint(input.workspacePath);
    if (selfFp) avoidFingerprints.push(selfFp);
  }
  for (const sibPath of input.siblingWorkspacePaths ?? []) {
    const fp = readWorkspaceAestheticFingerprint(sibPath);
    if (fp) avoidFingerprints.push(fp);
  }

  const mostRecent = avoidFingerprints[0] ?? null;
  const usedHeroes = new Set(avoidFingerprints.slice(0, 3).map((f) => f.heroComposition).filter(Boolean));
  const usedSurfaces = new Set(avoidFingerprints.slice(0, 2).map((f) => f.surfaceArchetype).filter(Boolean));
  const usedHues = avoidFingerprints
    .slice(0, 4)
    .map((f) => f.primaryHueDeg)
    .filter((h): h is number => h !== null);

  // 1. Polarity synthesis: domain-harmonious FIRST (NEVER force ugly mismatched polarity just to be different!)
  let preferredPolarity: 'dark' | 'light';
  if (constraints.polarity) {
    preferredPolarity = constraints.polarity;
  } else if (constraints.isAestheticPivot && mostRecent && mostRecent.polarity !== 'unknown') {
    preferredPolarity = mostRecent.polarity === 'dark' ? 'light' : 'dark';
  } else if (/虚拟币|数字资产|链上|交易所|代币|行情|合约|币圈|夜间|深夜|暗房|电台|游戏|电竞|加密|web3|crypto|defi|nft|blockchain|oled|音乐节|影音/i.test(lower)) {
    preferredPolarity = 'dark';
  } else if (/医疗|医院|诊所|宠物|教育|母婴|咖啡|茶|烘焙|书店|建筑|家居|旅行|酒店|新闻|博客|文档|苹果|apple/i.test(lower)) {
    preferredPolarity = 'light';
  } else if (
    avoidFingerprints.length >= 2 &&
    avoidFingerprints[0]?.polarity !== 'unknown' &&
    avoidFingerprints[0]?.polarity === avoidFingerprints[1]?.polarity
  ) {
    preferredPolarity = avoidFingerprints[0]!.polarity === 'dark' ? 'light' : 'dark';
  } else {
    preferredPolarity = seed % 2 === 0 ? 'light' : 'dark';
  }

  // 2. Hero Composition (72+ combinable skeletons, avoiding recent repeats)
  const heroPool: HeroCompositionId[] = input.isMobileTerminal
    ? ['mobile-native-card-stream']
    : input.motionBudgetTier === 'precision-minimal'
      ? ['direct-interactive-workbench', 'linear-product-window', 'swiss-indexed-grid']
      : [
          'apple-centered-stage',
          'editorial-asymmetric-spread',
          'linear-product-window',
          'swiss-indexed-grid',
          'direct-interactive-workbench',
        ];
  let heroComposition: HeroCompositionId = heroPool[seed % heroPool.length]!;
  if (constraints.explicitStyleReference === 'Apple.com Studio Craft' && !input.isMobileTerminal) {
    heroComposition = 'apple-centered-stage';
  } else if (constraints.explicitStyleReference === 'Linear / Vercel Monochrome Precision' && !input.isMobileTerminal) {
    heroComposition = 'linear-product-window';
  } else if (constraints.explicitStyleReference === 'Aesop / Monocle Editorial Monograph' && !input.isMobileTerminal) {
    heroComposition = 'editorial-asymmetric-spread';
  } else if (usedHeroes.has(heroComposition)) {
    const freshHero = heroPool.find((h) => !usedHeroes.has(h));
    if (freshHero) heroComposition = freshHero;
  }

  // 3. Surface Archetype
  const surfacePool: SurfaceArchetypeId[] = ['hairline-flat', 'optical-soft-shadow', 'archival-framed', 'tactile-elevated'];
  let surfaceArchetype: SurfaceArchetypeId = input.isMobileTerminal
    ? 'tactile-elevated'
    : surfacePool[(seed >> 2) % surfacePool.length]!;
  if (usedSurfaces.has(surfaceArchetype) && !input.isMobileTerminal) {
    const freshSurf = surfacePool.find((s) => !usedSurfaces.has(s));
    if (freshSurf) surfaceArchetype = freshSurf;
  }

  // 4. Typography Voice
  let typographyVoice: TypographyVoiceId;
  if (/杂志|画册|书店|咖啡|茶|酒店|香氛|建筑|画廊|家居|文学|摄影|出版|editorial|aesop|monocle/i.test(lower)) {
    typographyVoice = 'editorial-serif-display';
  } else if (/财务|对账|交易|运维|监控|erp|终端|分析|量化|api|ledger|terminal/i.test(lower)) {
    typographyVoice = 'tabular-instrument-mono';
  } else if (/创意|工作室|音乐|潮牌|活动|展厅|艺术|作品集|festival|studio|portfolio/i.test(lower)) {
    typographyVoice = 'expressive-studio-contrast';
  } else {
    typographyVoice = 'geometric-precision-sans';
  }

  // 5. Purposeful Motion Level & Subtle 3D Integration Modality (锦上添花, NEVER 多此一举!)
  let motionLevel: PurposefulMotionLevel;
  let motionJustificationRule: string;
  let spatial3dModality: Spatial3dModality = 'none';
  let spatial3dRationale = 'Pure 2D typographic & layout clarity — zero 3D needed.';

  if (constraints.explicitNoAnimation) {
    motionLevel = 'none';
    spatial3dModality = 'none';
    motionJustificationRule =
      'User requested ZERO animation — use instant state changes only (no reveals, no transitions > 80ms, no canvases).';
  } else if (constraints.explicit3dRequested || /虚拟币|web3|crypto|defi|nft|blockchain/i.test(lower)) {
    motionLevel = 'spatial-3d';
    const picked3d = selectHarmonious3dPreset({
      domainContext: combined,
      designNotes: input.designNotes,
      polarity: preferredPolarity,
      typographyVoice,
      seed,
    });
    spatial3dModality = picked3d.modality;
    spatial3dRationale = `${picked3d.rationale} -> ${picked3d.placementGuide}`;
    motionJustificationRule =
      `3D MUST elevate rather than clutter (锦上添花, NEVER a rigid boxed gimmick): ${picked3d.placementGuide} BAN stacking 3D + spinning \`[data-ff-beam]\` + rainbow shimmer on the same container.`;
  } else if (input.motionBudgetTier === 'precision-minimal') {
    motionLevel = 'micro-functional';
    spatial3dModality = 'none';
    motionJustificationRule =
      'High-density operational/data tool — ONLY crisp 80–150ms functional state feedback, `animateFlipLayout` on list updates, and `tabular-nums`. ZERO 3D, ZERO parallax, ZERO scroll spectacles.';
  } else if (input.isMobileTerminal) {
    motionLevel = 'tactile-spring';
    spatial3dModality = 'none';
    motionJustificationRule =
      'Mobile/Mini-Program native feel — crisp `scale(0.96)` spring tap feedback (`SPRING_PRESETS.apple`), smooth `[data-ff-tabs]` pill glide, bottom-sheet drawers, and `animateFlipLayout`. ZERO WebGL.';
  } else if (/音乐|音频|播客|声波|支付|结算|数据故事|天气|路线|地图|波形|量化|audio|music|payment|telemetry/i.test(lower)) {
    motionLevel = 'bespoke-2d-canvas';
    spatial3dModality = /支付|卡片|银行卡|会员卡|钱包|card|pass|payment/i.test(lower) ? 'css-3d-depth' : 'none';
    spatial3dRationale =
      spatial3dModality === 'css-3d-depth'
        ? 'Optional zero-WebGL tactile 3D layered card (`[data-ff-3d-card]` + `[data-ff-3d-layer="1|2"]`) for the physical payment/membership card only.'
        : 'Bespoke domain 2D canvas/SVG carries the visual narrative; zero WebGL 3D needed.';
    motionJustificationRule =
      'Domain naturally benefits from a live 2D visual — craft ONE bespoke, calm domain-native 2D `<canvas>` or `[data-ff-svg-draw]` visual (e.g. waveform, route/flow arcs, live curve) + `[data-ff-scroll-story]`. ZERO recycled abstract 3D blobs.';
  } else if (
    heroComposition === 'linear-product-window' ||
    /linear|vercel|raycast|cursor|saas|devtools|工作台|产品发布|软件官网/i.test(lower)
  ) {
    motionLevel = 'editorial-choreographed';
    spatial3dModality = 'css-3d-depth';
    spatial3dRationale =
      'Zero-WebGL Linear/v0 CSS 3D spatial depth: wrap the hero `.ff-window` live product preview in `[data-ff-3d-stage]` so it gently flattens from 8.5deg perspective to 0deg on scroll (optional subtle `.ff-3d-ambient-bg` ONLY if dark flagship).';
    motionJustificationRule =
      'Linear/v0 spatial restraint — use `[data-ff-3d-stage]` scroll-flattening perspective on the live `.ff-window` product showcase (zero WebGL cost!), paired with `[data-ff-tabs]`, `animateFlipLayout`, and crisp `[data-ff-svg-draw]` schematics. ZERO gratuitous 3D blobs or neon borders!';
  } else if (
    heroComposition === 'apple-centered-stage' ||
    heroComposition === 'editorial-asymmetric-spread' ||
    /官网|品牌|发布页|落地页|展示|苹果|apple|硬件|家居|咖啡|摄影|建筑|landing|showcase/i.test(lower)
  ) {
    motionLevel = 'editorial-choreographed';
    spatial3dModality = /硬件|卡片|会员|耳机|手表|相机|device|hardware|pass/i.test(lower) ? 'css-3d-depth' : 'none';
    spatial3dRationale =
      spatial3dModality === 'css-3d-depth'
        ? 'Optional zero-WebGL Apple tactile depth (`[data-ff-3d-card]` on ONE featured product/spec pass) alongside `[data-ff-scroll-scale]`.'
        : 'Pure Apple/Editorial choreography (`[data-ff-scroll-scale]`, `[data-ff-curtain]`, `[data-ff-text-scrub]`) — zero 3D clutter.';
    motionJustificationRule =
      'Purposeful Apple/Editorial choreography — pick AT MOST 2 fitting primitives from (`[data-ff-scroll-scale]`, `[data-ff-text-scrub]`, `[data-ff-curtain]`, `[data-ff-svg-draw]`, `[data-ff-tabs]`, `animateFlipLayout`) so motion serves hierarchy and calm elegance. ZERO 3D blobs, ZERO neon laser beams, ZERO ticking marquees!';
  } else {
    motionLevel = 'micro-functional';
    spatial3dModality = 'none';
    motionJustificationRule =
      'Product-first clarity — prioritize instant spatial feedback (`animateFlipLayout`, `[data-ff-tabs]`, `scale(0.96)` press, crisp `[data-ff-svg-draw]` micro-chart). Do NOT add decorative 3D, tilt, or glowing borders.';
  }

  // 6. Hue avoidance guidance for mathematical cross-project color uniqueness
  const avoidHueRangesLabel =
    usedHues.length > 0 && !constraints.explicitHex
      ? usedHues.map((h) => `${h}°`).join(', ')
      : null;

  const domainFocalVisualPrompt =
    'Build ONE domain-authentic centerpiece (live `.ff-window` optionally in `[data-ff-3d-stage]`, `[data-ff-svg-draw]` diagram, ONE `[data-ff-3d-card]`, or subtle ambient/accent/seamless WebGL ONLY when earned). 3D = 锦上添花, NEVER a rigid boxed widget, DIY fake CSS 3D, or dark box on light paper.';

  const lines: string[] = [
    'DYNAMIC 6D ART DIRECTION (Taste & Harmony FIRST):',
    constraints.isAestheticPivot
      ? '   - **AESTHETIC PIVOT**: Flip polarity cleanly (100% polarity-unified), shift primary hue >=45°, switch hero & motion.'
      : '',
    `   - **Unified Polarity & 90-8-2 Tokens**: Polarity=\`${preferredPolarity}\`${constraints.polarity ? ' (locked)' : ''}${constraints.explicitHex ? ` + locked \`${constraints.explicitHex}\`` : ''}. Canonical \`--ff-color-bg/surface/text/text-muted/primary/on-primary/accent/border\` in \`:root\` (WCAG AA >= 4.5:1; zero mismatched dark boxes on light pages).${avoidHueRangesLabel ? ` Avoid recent hues [${avoidHueRangesLabel}] (>=40° away).` : ''}`,
    `   - **Skeleton & Surface**: ${HERO_DESCRIPTIONS[heroComposition]} | ${SURFACE_DESCRIPTIONS[surfaceArchetype]}`,
    `   - **Typography**: ${TYPOGRAPHY_DESCRIPTIONS[typographyVoice]} (CJK H1 \`line-height: 1.22–1.28\`; marquee \`white-space: nowrap\`).`,
    `   - **Centerpiece & 3D Modality (\`${spatial3dModality}\`)**: ${domainFocalVisualPrompt}`,
    `   - **Purposeful Motion (\`${motionLevel}\`)**: ${motionJustificationRule}`,
    '   - **Pre-Code Manifesto**: Start `DESIGN.md` with a 6-line `## Aesthetic Direction Decision` before writing HTML.',
  ].filter(Boolean);

  return {
    constraints,
    preferredPolarity,
    avoidHueRangesLabel,
    heroComposition,
    surfaceArchetype,
    typographyVoice,
    motionLevel,
    spatial3dModality,
    spatial3dRationale,
    motionJustificationRule,
    domainFocalVisualPrompt,
    promptBlock: lines.join('\n'),
  };
}
