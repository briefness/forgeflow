import fs from 'node:fs';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import { formatTerminalTypographyDirective } from '../profiles/terminal-typography.js';

export type HeroCompositionId = 'apple-centered-stage' | 'linear-product-window' | 'editorial-asymmetric-spread' | 'direct-interactive-workbench' | 'swiss-indexed-grid' | 'mobile-native-card-stream';
export type SurfaceArchetypeId = 'hairline-flat' | 'optical-soft-shadow' | 'archival-framed' | 'tactile-elevated';
export type TypographyVoiceId = 'editorial-serif-display' | 'geometric-precision-sans' | 'tabular-instrument-mono' | 'expressive-studio-contrast';
export type PurposefulMotionLevel = 'none' | 'micro-functional' | 'editorial-choreographed' | 'tactile-spring' | 'bespoke-2d-canvas' | 'spatial-3d';
export type Spatial3dModality = 'none' | 'css-3d-depth' | 'ambient-backdrop' | 'card-accent' | 'focal-showcase';
export type CreativityExplorationBand = 'precision' | 'balanced' | 'art-director' | 'unbounded';
export function resolveCreativityBand(creativity: number): CreativityExplorationBand {
  const c = Number.isFinite(Number(creativity)) ? Math.max(0, Math.min(100, Math.round(Number(creativity)))) : 50;
  if (c <= 35) return 'precision';
  if (c <= 65) return 'balanced';
  if (c <= 84) return 'art-director';
  return 'unbounded';
}
export type WebglHarmonyPresetId = 'beams' | 'liquid' | 'prism' | 'rings' | 'ribbon' | 'mesh' | 'aurora' | 'silk' | 'vortex' | 'cosmos' | 'globe' | 'caustics' | 'iridescent' | 'contour' | 'halftone' | 'particles' | 'polyhedron' | 'constellation-globe' | 'orbital-sculpture' | 'terrain-lattice' | 'kinetic-swarm';

export interface ExplicitUserAestheticConstraints {
  polarity: 'dark' | 'light' | null; explicitHex: string | null; explicit3dRequested: boolean;
  explicitNoAnimation: boolean; explicitStyleReference: string | null; isAestheticPivot: boolean;
}
export interface RichAestheticFingerprint {
  workspaceName: string; polarity: 'dark' | 'light' | 'unknown'; primaryHex: string | null;
  primaryHueDeg: number | null; bgHex: string | null; heroComposition: HeroCompositionId | null;
  surfaceArchetype: SurfaceArchetypeId | null; motionLevel: PurposefulMotionLevel | null; shaderPreset: string | null;
}
export interface Harmonious3dSelection {
  preset: WebglHarmonyPresetId; shortlist: ReadonlyArray<WebglHarmonyPresetId>; framing: 'seamless' | 'studio-framed';
  modality: Exclude<Spatial3dModality, 'none' | 'css-3d-depth'>; placementGuide: string; rationale: string;
}
export interface SynthesizedAestheticDirection {
  constraints: ExplicitUserAestheticConstraints; preferredPolarity: 'dark' | 'light'; avoidHueRangesLabel: string | null;
  heroComposition: HeroCompositionId; surfaceArchetype: SurfaceArchetypeId; typographyVoice: TypographyVoiceId;
  motionLevel: PurposefulMotionLevel; spatial3dModality: Spatial3dModality; spatial3dRationale: string;
  motionJustificationRule: string; domainFocalVisualPrompt: string; promptBlock: string;
}

const HERO_DESC: Record<HeroCompositionId, string> = {
  'apple-centered-stage': 'Centered Display Keynote Stage — balanced tight-tracked H1 (`-0.035em`), calm subhead, 1 primary CTA, wide studio product stage (`[data-ff-scroll-scale]`)',
  'linear-product-window': 'Interactive Product Window Hero — concise headline above operable `.ff-window` live workspace with 1px specular rim',
  'editorial-asymmetric-spread': 'Asymmetric Editorial Magazine Spread — 1.25fr narrative + 0.75fr framed visual/spec ledger with 1px hairlines',
  'direct-interactive-workbench': 'Zero-Hero-Fluff Direct Workbench — live searchable/filterable domain workspace directly above the fold',
  'swiss-indexed-grid': 'Swiss Architectural Indexed Grid — bold masthead + numbered markers (`01 / 02 / 03`) + 12-col `.ff-blueprint-grid`',
  'mobile-native-card-stream': 'Mobile Native Stream (`<=393px`) — clean header, pills, cards, fixed bottom TabBar (or flex-col `min-height:100dvh` + `main{flex:1}` + `margin-top:auto`)',
};
const SURFACE_DESC: Record<SurfaceArchetypeId, string> = {
  'hairline-flat': 'Edge-to-Edge 1px Hairline Partitions — crisp 1px dividers, zero nested card-in-card boxes',
  'optical-soft-shadow': 'Alabaster / Graphite Optical Elevation — multi-layer ambient shadows, concentric radii',
  'archival-framed': 'Archival Print Framing — warm paper/stone ground, crisp 6–8px corners, 1px gallery mat borders',
  'tactile-elevated': 'Tactile Precision Surfaces — concentric 16–20px cards, subtle specular lip, `scale(0.96)` spring press',
};
const TYPE_DESC: Record<TypographyVoiceId, string> = {
  'editorial-serif-display': 'Editorial Serif Display (`Georgia, "Noto Serif SC", serif`) + crisp sans body (`15–16px`)',
  'geometric-precision-sans': 'Apple / Linear Precision Sans (`-apple-system, Inter, "PingFang SC"`), tight `-0.035em` display tracking',
  'tabular-instrument-mono': 'Swiss Instrument & Tabular Mono — neutral sans paired with `tabular-nums` monospace readouts',
  'expressive-studio-contrast': 'High-Contrast Studio Type — strong display-to-caption scale (`H1 ~44–52px`, `11px` uppercase metadata)',
};

export function parseHexRgb(hex: string | null | undefined): [number, number, number] | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.replace(/./g, '$&$&') : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [parseInt(full.slice(0, 2), 16) / 255, parseInt(full.slice(2, 4), 16) / 255, parseInt(full.slice(4, 6), 16) / 255];
}

export function relativeLuminance(hex: string | null | undefined): number | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function computeContrastRatio(hexA: string, hexB: string): number | null {
  const l1 = relativeLuminance(hexA), l2 = relativeLuminance(hexB);
  return l1 === null || l2 === null ? null : Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
}

export function hexToHueSaturation(hex: string | null | undefined): { hue: number; sat: number } | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb, max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.01) return { hue: 0, sat: 0 };
  const h = (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  return { hue: Math.round(h) % 360, sat: d / (1 - Math.abs(max + min - 1) || 1) };
}

export const hueDistanceDeg = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export function extractExplicitUserConstraints(requirement: string, designNotes?: string | null): ExplicitUserAestheticConstraints {
  const combined = `${requirement}\n${designNotes ?? ''}`, lower = combined.toLowerCase();
  const isAestheticPivot = /\[AESTHETIC_PIVOT\]|换一套.*审美|换一种.*风格|完全不同的审美|totally different aesthetic/i.test(combined);
  const polarity = isAestheticPivot ? null
    : /(?:暗黑|深色|黑底|纯黑|暗色|黑金|oled|dark\s*mode|dark\s*theme|noir)/i.test(lower) ? 'dark'
      : /(?:浅色|亮色|白底|瓷白|米白|暖白|宣纸|light\s*mode|light\s*theme|daylight)/i.test(lower) ? 'light' : null;
  const explicitHex = isAestheticPivot ? null : combined.match(/#[0-9a-fA-F]{6}\b/)?.[0].toLowerCase() ?? null;
  const explicitNoAnimation = /不要动画|无动画|禁用动画|纯静态|no\s*animation|static\s*only/i.test(lower);
  const explicit3dRequested = !explicitNoAnimation && /(?:3d|webgl|粒子|地球|globe|shader|流体雕塑|光线步进|元宇宙|空间计算|three\.?js|interactive\s*3d)/i.test(lower);
  const styleRefs: [RegExp, string][] = [
    [/苹果|apple|cupertino|keynote/i, 'Apple.com Studio Craft'],
    [/linear|vercel|raycast|cursor/i, 'Linear / Vercel Monochrome Precision'],
    [/aesop|monocle|kinfolk|杂志|画册/i, 'Aesop / Monocle Editorial Monograph'],
    [/stripe|mercury/i, 'Stripe Atmospheric Precision'],
    [/teenage\s*engineering|braun|工业仪表/i, 'Teenage Engineering / Braun Industrial'],
    [/粗野|brutalist|gumroad/i, 'Neo-Brutalist Indie Print'],
  ];
  return { polarity, explicitHex, explicit3dRequested, explicitNoAnimation, explicitStyleReference: styleRefs.find(([re]) => re.test(lower))?.[1] ?? null, isAestheticPivot };
}

export function readWorkspaceAestheticFingerprint(workspacePath: string): RichAestheticFingerprint | null {
  if (!workspacePath || !fs.existsSync(workspacePath)) return null;
  let primaryHex: string | null = null, bgHex: string | null = null, briefPolarity: 'dark' | 'light' | null = null;
  const tk = path.join(workspacePath, '.pipeline', 'design-tokens.css');
  if (fs.existsSync(tk)) {
    try {
      const css = fs.readFileSync(tk, 'utf8').slice(0, 8192);
      primaryHex = css.match(/(?:--ff-(?:color-)?(?:primary|brand)|--brand|\baccent-color)\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
      bgHex = css.match(/(?:--ff-(?:color-)?(?:bg|canvas|porcelain)|--ff-surface-1|--bg)\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
    } catch { /* ignore */ }
  }
  const sp = path.join(workspacePath, '.pipeline', 'design-spec.json');
  if ((!primaryHex || !bgHex) && fs.existsSync(sp)) {
    try {
      const spec = JSON.parse(fs.readFileSync(sp, 'utf8')) as {
        tokens?: { primaryColor?: string; backgroundColor?: string; bgColor?: string };
      };
      primaryHex ??= spec.tokens?.primaryColor?.toLowerCase() ?? null;
      bgHex ??= (spec.tokens?.backgroundColor ?? spec.tokens?.bgColor)?.toLowerCase() ?? null;
    } catch { /* ignore */ }
  }
  const bpFile = path.join(workspacePath, '.pipeline', 'design-brief.json');
  if ((!primaryHex || !bgHex) && fs.existsSync(bpFile)) {
    try {
      const b = JSON.parse(fs.readFileSync(bpFile, 'utf8')) as {
        polarity?: 'dark' | 'light';
        palette?: { primary?: string; bg?: string };
      };
      primaryHex ??= b.palette?.primary?.toLowerCase() ?? null;
      bgHex ??= b.palette?.bg?.toLowerCase() ?? null;
      if (b.polarity === 'dark' || b.polarity === 'light') briefPolarity = b.polarity;
    } catch { /* ignore */ }
  }
  let heroComposition: HeroCompositionId | null = null, surfaceArchetype: SurfaceArchetypeId | null = null;
  let motionLevel: PurposefulMotionLevel | null = null, shaderPreset: string | null = null;
  const proto = path.join(workspacePath, '.pipeline', 'design-prototype.html');
  if (fs.existsSync(proto)) {
    try {
      const html = fs.readFileSync(proto, 'utf8').slice(0, 65536);
      shaderPreset = html.match(/data-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase() ?? (/data-ff-globe\b/i.test(html) ? 'globe' : null);
      motionLevel = shaderPreset ? 'spatial-3d' : /data-ff-scroll-scale|data-ff-text-scrub|data-ff-curtain/i.test(html) ? 'editorial-choreographed' : /data-ff-dock\b/i.test(html) ? 'tactile-spring' : /<canvas\b/i.test(html) ? 'bespoke-2d-canvas' : /data-ff-tabs|animateFlipLayout/i.test(html) ? 'micro-functional' : null;
      heroComposition = /ff-window\b/i.test(html) ? 'linear-product-window' : /data-ff-scroll-scale/i.test(html) ? 'apple-centered-stage' : /ff-blueprint-grid/i.test(html) ? 'swiss-indexed-grid' : /max-width:\s*(?:390|420|430)px/i.test(html) ? 'mobile-native-card-stream' : /data-ff-curtain/i.test(html) ? 'editorial-asymmetric-spread' : null;
      surfaceArchetype = /ff-hairline|border-bottom:\s*1px/i.test(html) ? 'hairline-flat' : /ff-pressable/i.test(html) ? 'tactile-elevated' : null;
    } catch { /* ignore */ }
  }
  const lum = relativeLuminance(bgHex), hs = hexToHueSaturation(primaryHex);
  if (!primaryHex && !bgHex && !heroComposition && !motionLevel && !briefPolarity) return null;
  const resolvedPol: 'dark' | 'light' | 'unknown' = lum !== null ? (lum < 0.35 ? 'dark' : 'light') : (briefPolarity ?? 'unknown');
  return { workspaceName: path.basename(workspacePath), polarity: resolvedPol, primaryHex, primaryHueDeg: hs && hs.sat >= 0.12 ? hs.hue : null, bgHex, heroComposition, surfaceArchetype, motionLevel, shaderPreset };
}

const THREE_D_RULES: [RegExp, WebglHarmonyPresetId[], Exclude<Spatial3dModality, 'none' | 'css-3d-depth'>, string][] = [
  [/地球|globe|全球|跨境|物流|航线|边缘节点|cdn|global\s*network/i, ['globe', 'constellation-globe', 'particles', 'mesh'], 'card-accent', 'Global network narrative -> WebGL Cobe 3D globe or constellation-globe'],
  [/私行|黑金|奢华|香氛|珠宝|时尚|高奢|财富|wealth|luxury|gold|champagne|atelier/i, ['silk', 'orbital-sculpture', 'polyhedron', 'prism', 'mesh'], 'ambient-backdrop', 'Luxury refinement -> Simplex liquid satin or orbital sculpture'],
  [/硬件|手表|耳机|穿戴|汽车|新能源|机器人|相机|声学|仪表|apple|braun|teenage|hardware|device|ev|robotics/i, ['rings', 'prism', 'orbital-sculpture', 'polyhedron', 'liquid'], 'focal-showcase', 'Precision hardware -> machined titanium rings or orbital sculpture'],
  [/安全|隐私|金库|托管|零知识|zk|vault|custody|security|cipher|crypto\s*wallet|钱包/i, ['prism', 'orbital-sculpture', 'polyhedron', 'rings', 'liquid'], 'card-accent', 'Security & custody -> beveled refractive crystal lens / orbital sculpture'],
  [/虚拟币|交易所|交易平台|比特币|以太坊|(?<![a-z0-9])(?:btc|eth|usdt)(?![a-z0-9])|现货|盘口|撮合|流动性|合约|代币|defi|web3|crypto|blockchain|dex|swap/i, ['particles', 'kinetic-swarm', 'constellation-globe', 'polyhedron', 'liquid', 'prism'], 'focal-showcase', 'Digital asset flagship -> kinetic swarm / constellation globe / polyhedron'],
  [/ai|智能体|开发者|云|引擎|编译器|基础设施|数据流|工作流|devtools|cloud|infra|telemetry/i, ['beams', 'terrain-lattice', 'particles', 'ribbon', 'polyhedron', 'cosmos'], 'ambient-backdrop', 'Developer & AI infra -> volumetric beams / terrain lattice / particle network'],
  [/支付|金融科技|结算|财资|企业服务|stripe|fintech|payment|treasury/i, ['mesh', 'constellation-globe', 'particles', 'globe', 'silk'], 'ambient-backdrop', 'Fintech atmosphere -> Stripe-grade 3D wave mesh or constellation globe'],
  [/航天|宇宙|科研|算力|空间计算|分布式|space|compute|quantum|research/i, ['cosmos', 'kinetic-swarm', 'particles', 'polyhedron', 'rings'], 'focal-showcase', 'Scientific / compute depth -> 3D bokeh constellation / kinetic swarm'],
  [/音乐|音频|冥想|健康|氛围|艺术|展厅|music|audio|wellness|studio/i, ['aurora', 'kinetic-swarm', 'iridescent', 'polyhedron', 'liquid', 'silk'], 'ambient-backdrop', 'Sensory storytelling -> iridescent thin-film sheen or kinetic swarm'],
  [/水疗|酒店|泳池|海洋|温泉|茶饮|spa|hotel|hospitality|water|ocean/i, ['caustics', 'silk', 'aurora'], 'ambient-backdrop', 'Architectural water & hospitality -> pure-math optical caustics'],
  [/户外|徒步|地理|气象|能源|勘探|outdoor|geo|weather|climate|contour/i, ['contour', 'terrain-lattice', 'ribbon', 'particles'], 'ambient-backdrop', 'Geo / outdoor / engineering -> topographic contour / 3D terrain lattice'],
  [/出版|印刷|杂志|刊物|新粗野|zine|print|editorial|brutalist|poster/i, ['halftone', 'contour', 'mesh'], 'ambient-backdrop', 'Print editorial & zine -> dynamic halftone dot-matrix wave'],
];

export function selectHarmonious3dPreset(input: {
  domainContext: string; designNotes?: string | null; polarity: 'dark' | 'light';
  typographyVoice: TypographyVoiceId; usedShaders?: ReadonlySet<string>; seed?: number;
}): Harmonious3dSelection {
  const text = `${input.domainContext}\n${input.designNotes ?? ''}`.toLowerCase();
  const explicitBackdrop3d = /(?:大背景|全屏背景|背景.*3d|3d.*背景|ambient\s*3d|full.?bleed\s*3d|background\s*3d)/i.test(text);
  const explicitSculpt = !explicitBackdrop3d && /雕塑|晶体|球体|地球仪|3d\s*展厅|互动\s*3d|webgl\s*3d|liquid|prism|globe|sculpture|interactive\s*3d/i.test(text);
  const hit = THREE_D_RULES.find(([re]) => re.test(text));
  const shortlist: WebglHarmonyPresetId[] = hit ? hit[1] : input.polarity === 'light' ? ['mesh', 'beams', 'prism', 'rings', 'liquid'] : ['beams', 'liquid', 'prism', 'ribbon', 'silk'];
  const rationale = hit ? hit[3] : input.polarity === 'light' ? 'Daylight porcelain studio -> frosted Simplex mesh' : 'Modern dark studio -> volumetric light beams or liquid chrome';
  const preset = shortlist.find((p) => !input.usedShaders?.has(p)) ?? shortlist[(input.seed ?? 0) % shortlist.length]!;
  const isAmbient = preset === 'beams' || preset === 'mesh' || preset === 'aurora' || preset === 'silk' || preset === 'caustics' || preset === 'iridescent' || preset === 'contour' || preset === 'halftone';
  const modality: Harmonious3dSelection['modality'] = explicitBackdrop3d ? 'ambient-backdrop' : explicitSculpt ? 'focal-showcase' : isAmbient ? 'ambient-backdrop' : preset === 'globe' ? 'card-accent' : (hit?.[2] ?? 'ambient-backdrop');
  const placementGuide = modality === 'ambient-backdrop'
    ? explicitBackdrop3d
      ? `Place FULL-BLEED behind Hero via \`.ff-3d-ambient-bg\` (\`position: absolute; inset: 0;\`) + \`<canvas data-ff-webgl="${preset}" data-ff-mode="ambient" data-ff-intensity="0.88">\`.`
      : `Place in \`.ff-3d-ambient-bg\` behind Hero/CTA via \`<canvas data-ff-webgl="${preset}" data-ff-mode="ambient" data-ff-intensity="0.72">\`.`
    : modality === 'card-accent'
      ? `Tuck in ONE matching Bento card via \`.ff-3d-card-accent\` + \`${preset === 'globe' ? '<canvas data-ff-globe data-ff-mode="accent">' : `<canvas data-ff-webgl="${preset}" data-ff-mode="accent">`}\`.`
      : `Integrate via \`.ff-3d-stage-seamless\` using \`${preset === 'globe' ? '<canvas data-ff-globe>' : `<canvas data-ff-webgl="${preset}">`}\` + \`data-ff-stage-trigger\`. ZERO \`[data-ff-beam]\`.`;
  return { preset, shortlist, framing: input.typographyVoice === 'tabular-instrument-mono' ? 'studio-framed' : 'seamless', modality, placementGuide, rationale };
}

const stableHash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return Math.abs(h); };

export function synthesizeDynamicAestheticDirection(input: {
  projectName: string; requirement: string; designNotes?: string | null; workspacePath: string;
  isMobileTerminal: boolean; terminalFormFactor?: TerminalFormFactor; motionBudgetTier: 'showcase-3d' | 'functional-product' | 'precision-minimal';
  designCreativity?: number;
  ideationOverride?: { polarity?: 'dark' | 'light'; heroComposition?: HeroCompositionId; surfaceArchetype?: SurfaceArchetypeId; typographyVoice?: TypographyVoiceId; webglPreset?: WebglHarmonyPresetId } | null;
  siblingWorkspacePaths?: readonly string[];
}): SynthesizedAestheticDirection {
  const formFactor: TerminalFormFactor = input.terminalFormFactor ?? (input.isMobileTerminal ? 'mobile-cross' : 'web');
  const constraints = extractExplicitUserConstraints(input.requirement, input.designNotes);
  const combined = `${input.projectName}\n${input.requirement}\n${input.designNotes ?? ''}`, lower = combined.toLowerCase();
  const seed = stableHash(`${input.projectName}::${input.requirement}`);
  const avoidFps = [
    ...(constraints.isAestheticPivot ? [readWorkspaceAestheticFingerprint(input.workspacePath)] : []),
    ...(input.siblingWorkspacePaths ?? []).map(readWorkspaceAestheticFingerprint),
  ].filter((x): x is RichAestheticFingerprint => Boolean(x));

  const consecutivePriorPolarity =
    avoidFps.length >= 2 && avoidFps[0]!.polarity !== 'unknown' && avoidFps[0]!.polarity === avoidFps[1]!.polarity
      ? avoidFps[0]!.polarity
      : null;
  const preferredPolarity: 'dark' | 'light' = constraints.polarity
    ?? (constraints.isAestheticPivot && avoidFps[0] && avoidFps[0].polarity !== 'unknown'
      ? (avoidFps[0].polarity === 'dark' ? 'light' : 'dark')
      : input.ideationOverride?.polarity
        ?? (consecutivePriorPolarity
          ? (consecutivePriorPolarity === 'dark' ? 'light' : 'dark')
          : /虚拟币|数字资产|链上|交易所|交易平台|比特币|以太坊|(?<![a-z0-9])(?:btc|eth|usdt)(?![a-z0-9])|现货|盘口|撮合|代币|行情|合约|币圈|夜间|深夜|暗房|电台|游戏|电竞|加密|web3|crypto|defi|nft|blockchain|oled|音乐节|影音/i.test(lower)
            ? (avoidFps[0]?.polarity === 'dark' && (input.designCreativity ?? 50) >= 66 ? 'light' : 'dark')
            : /医疗|医院|诊所|宠物|教育|母婴|咖啡|茶|烘焙|书店|建筑|家居|旅行|酒店|新闻|博客|文档|苹果|apple/i.test(lower)
              ? (avoidFps[0]?.polarity === 'light' && (input.designCreativity ?? 50) >= 66 ? 'dark' : 'light')
              : avoidFps[0] && avoidFps[0].polarity !== 'unknown'
                ? (avoidFps[0].polarity === 'dark' ? 'light' : 'dark')
                : seed % 2 === 0 ? 'light' : 'dark'));

  const usedShaders = new Set(avoidFps.map((f) => f.shaderPreset).filter((s): s is string => Boolean(s)));
  const creativity = Number.isFinite(Number(input.designCreativity)) ? Math.max(0, Math.min(100, Math.round(Number(input.designCreativity)))) : 50;
  const creativityTier = creativity <= 30 ? 'precision' : creativity <= 65 ? 'balanced' : 'avant-garde';
  const creativityBand = resolveCreativityBand(creativity);
  const minHueSpread = creativityTier === 'avant-garde' ? 60 : 40;
  const usedHeroes = new Set(avoidFps.slice(0, 3).map((f) => f.heroComposition).filter(Boolean));
  const usedSurfaces = new Set(avoidFps.slice(0, 2).map((f) => f.surfaceArchetype).filter(Boolean));
  const usedHues = avoidFps.slice(0, 4).map((f) => f.primaryHueDeg).filter((h): h is number => h !== null);

  const isDesktop = formFactor === 'desktop';
  const isMiniProgram = formFactor === 'miniprogram';
  const explicitDesktopCad3d = isDesktop && /cad|3d\s*建模|3d\s*编辑器|3d\s*渲染器|mesh\s*viewer/i.test(lower);
  const explicitMobile3dViewer = input.isMobileTerminal && !isMiniProgram && /3d\s*查看器|3d\s*模型预览|\bar\b|webgl\s*viewer/i.test(lower);

  const heroPool: HeroCompositionId[] = input.isMobileTerminal ? ['mobile-native-card-stream']
    : isDesktop ? ['direct-interactive-workbench', 'linear-product-window']
      : input.motionBudgetTier === 'precision-minimal' ? ['direct-interactive-workbench', 'linear-product-window', 'swiss-indexed-grid']
        : ['apple-centered-stage', 'editorial-asymmetric-spread', 'linear-product-window', 'swiss-indexed-grid', 'direct-interactive-workbench'];
  let heroComposition = heroPool[seed % heroPool.length]!;
  if (!input.isMobileTerminal && !isDesktop) {
    if (constraints.explicitStyleReference === 'Apple.com Studio Craft') heroComposition = 'apple-centered-stage';
    else if (constraints.explicitStyleReference === 'Linear / Vercel Monochrome Precision') heroComposition = 'linear-product-window';
    else if (constraints.explicitStyleReference === 'Aesop / Monocle Editorial Monograph') heroComposition = 'editorial-asymmetric-spread';
    else if (input.ideationOverride?.heroComposition) heroComposition = input.ideationOverride.heroComposition;
    else if (usedHeroes.has(heroComposition)) heroComposition = heroPool.find((h) => !usedHeroes.has(h)) ?? heroComposition;
  } else if (isDesktop && input.ideationOverride?.heroComposition && heroPool.includes(input.ideationOverride.heroComposition)) {
    heroComposition = input.ideationOverride.heroComposition;
  }

  const surfPool: SurfaceArchetypeId[] = ['hairline-flat', 'optical-soft-shadow', 'archival-framed', 'tactile-elevated'];
  let surfaceArchetype: SurfaceArchetypeId = input.isMobileTerminal ? 'tactile-elevated' : (input.ideationOverride?.surfaceArchetype ?? surfPool[(seed >> 2) % surfPool.length]!);
  if (!input.isMobileTerminal && !input.ideationOverride?.surfaceArchetype && usedSurfaces.has(surfaceArchetype)) surfaceArchetype = surfPool.find((s) => !usedSurfaces.has(s)) ?? surfaceArchetype;

  let typographyVoice: TypographyVoiceId = input.ideationOverride?.typographyVoice
    ?? (/杂志|画册|书店|咖啡|茶|酒店|香氛|建筑|画廊|家居|文学|摄影|出版|editorial|aesop|monocle/i.test(lower) ? 'editorial-serif-display'
      : /财务|对账|交易|运维|监控|erp|终端|分析|量化|api|ledger|terminal/i.test(lower) ? 'tabular-instrument-mono'
        : /创意|工作室|音乐|潮牌|活动|展厅|艺术|作品集|festival|studio|portfolio/i.test(lower) ? 'expressive-studio-contrast' : 'geometric-precision-sans');
  if (formFactor !== 'web' && formFactor !== 'api' && (typographyVoice === 'editorial-serif-display' || typographyVoice === 'expressive-studio-contrast')) {
    typographyVoice = /财务|对账|交易|运维|监控|erp|终端|分析|量化|api|ledger|terminal/i.test(lower) ? 'tabular-instrument-mono' : 'geometric-precision-sans';
  }

  let motionLevel: PurposefulMotionLevel = 'micro-functional', spatial3dModality: Spatial3dModality = 'none';
  let spatial3dRationale = 'Pure 2D typographic & layout clarity — zero 3D needed.';
  let motionJustificationRule = 'Product-first clarity — prioritize `animateFlipLayout`, `[data-ff-tabs]`, `scale(0.96)` press. ZERO decorative 3D.';

  if (constraints.explicitNoAnimation) {
    motionLevel = 'none'; motionJustificationRule = 'User requested ZERO animation — instant state changes only.';
  } else if (isMiniProgram) {
    motionLevel = 'micro-functional';
    spatial3dModality = 'none';
    motionJustificationRule = 'Mini-program ultra-light budget — ONLY <=200ms CSS transform/opacity feedback, skeleton loading, and native bottom-sheet transitions. ZERO WebGL, ZERO scroll parallax, ZERO hover-only effects.';
  } else if (isDesktop && !explicitDesktopCad3d) {
    motionLevel = 'micro-functional';
    spatial3dModality = 'none';
    motionJustificationRule = 'Native desktop zero-latency feel (Linear/Raycast) — ONLY <=150ms crisp state transitions, instant tab/view switches, ⌘K command palette. ZERO marketing entrance animations, ZERO scroll parallax, ZERO WebGL 3D.';
  } else if (input.isMobileTerminal && !explicitMobile3dViewer) {
    motionLevel = 'tactile-spring';
    spatial3dModality = 'none';
    motionJustificationRule = 'Mobile native feel — `scale(0.96)` spring press, `[data-ff-tabs]` pill glide, `[data-ff-spring-sheet]` bottom-sheet drawers, Haptics in native S4 source. ZERO heavy WebGL, ZERO web scroll parallax.';
  } else if (constraints.explicit3dRequested || explicitDesktopCad3d || explicitMobile3dViewer || (formFactor === 'web' && (/虚拟币|交易平台|比特币|(?<![a-z0-9])(?:btc|eth|usdt)(?![a-z0-9])|web3|crypto|defi|nft|blockchain/i.test(lower) || (creativityTier === 'avant-garde' && input.motionBudgetTier !== 'precision-minimal')))) {
    const p3d = selectHarmonious3dPreset({ domainContext: combined, designNotes: input.designNotes, polarity: preferredPolarity, typographyVoice, usedShaders, seed });
    motionLevel = 'spatial-3d'; spatial3dModality = p3d.modality;
    spatial3dRationale = `${p3d.rationale} -> ${p3d.placementGuide}`;
    motionJustificationRule = `3D MUST elevate rather than clutter: ${p3d.placementGuide} Tune \`data-ff-material="glass|titanium|ceramic|wireframe"\`, \`data-ff-speed\`, \`data-ff-density\` freely. BAN stacking 3D + \`[data-ff-beam]\`.`;
  } else if (creativityTier === 'precision' || input.motionBudgetTier === 'precision-minimal') {
    motionLevel = 'micro-functional'; motionJustificationRule = 'High-density precision tool — ONLY 80–150ms feedback, `[data-ff-odometer]`, `[data-ff-pill-tabs]`, `animateFlipLayout`, `tabular-nums`. ZERO WebGL 3D.';
  } else if (/音乐|音频|播客|声波|支付|结算|数据故事|天气|路线|地图|波形|量化|audio|music|payment|telemetry/i.test(lower)) {
    motionLevel = 'bespoke-2d-canvas'; spatial3dModality = /支付|卡片|银行卡|会员卡|钱包|card|pass|payment/i.test(lower) ? 'css-3d-depth' : 'none';
    spatial3dRationale = spatial3dModality === 'css-3d-depth' ? 'Zero-WebGL tactile 3D layered card (`[data-ff-3d-card]`) for physical card only.' : 'Bespoke domain 2D canvas/SVG carries narrative; zero WebGL.';
    motionJustificationRule = 'Craft ONE bespoke domain 2D `<canvas>` or `[data-ff-svg-draw]` visual + `[data-ff-scroll-story]`. ZERO recycled 3D blobs.';
  } else if (heroComposition === 'linear-product-window' || /linear|vercel|raycast|cursor|saas|devtools|工作台|产品发布|软件官网/i.test(lower)) {
    motionLevel = 'editorial-choreographed'; spatial3dModality = 'css-3d-depth';
    spatial3dRationale = 'Zero-WebGL Linear/v0 CSS 3D spatial depth: wrap `.ff-window` in `[data-ff-3d-stage]` scroll-flattening perspective.';
    motionJustificationRule = 'Linear/v0 restraint — `[data-ff-3d-stage]` on `.ff-window`, `[data-ff-tabs]`, `animateFlipLayout`, `[data-ff-svg-draw]`. ZERO 3D blobs.';
  } else if (heroComposition === 'apple-centered-stage' || heroComposition === 'editorial-asymmetric-spread' || /官网|品牌|发布页|落地页|展示|苹果|apple|硬件|家居|咖啡|摄影|建筑|landing|showcase/i.test(lower)) {
    motionLevel = 'editorial-choreographed'; spatial3dModality = /硬件|卡片|会员|耳机|手表|相机|device|hardware|pass/i.test(lower) ? 'css-3d-depth' : 'none';
    spatial3dRationale = spatial3dModality === 'css-3d-depth' ? 'Optional `[data-ff-3d-card]` on ONE featured hardware/spec pass.' : 'Pure Apple/Editorial choreography — zero 3D clutter.';
    motionJustificationRule = 'Pick AT MOST 2 primitives from (`[data-ff-scroll-scale]`, `[data-ff-text-scrub]`, `[data-ff-curtain]`, `[data-ff-svg-draw]`, `[data-ff-tabs]`, `animateFlipLayout`). ZERO 3D blobs.';
  }

  const avoidHueRangesLabel = usedHues.length && !constraints.explicitHex ? usedHues.map((h) => `${h}°`).join(', ') : null;
  const domainFocalVisualPrompt = 'Build ONE domain-authentic centerpiece (live `.ff-window` in `[data-ff-3d-stage]`, `[data-ff-svg-draw]`, ONE `[data-ff-3d-card]`, or subtle WebGL ONLY when earned). 3D = 锦上添花, NEVER a rigid boxed widget.';
  const nonWebCreativityDirective =
    creativityBand === 'unbounded'
      ? 'UNBOUNDED Avant-Garde Native Stage (85-100): maximum visual distinctiveness within native ergonomics — realize the customSpatialConcept metaphor via dramatic dark/light theatrical contrast, bold 360° OKLCH color architecture, expressive tabular hero numerals (up to 30-32px), asymmetric Bento focal rhythm, and a bespoke interactive 2D Canvas / radial kinetic SVG instrument stage (keep >=44px touch targets & zero heavy WebGL/scroll parallax).'
      : creativityTier === 'avant-garde'
        ? 'Avant-Garde Native Craft (66-84): bold editorial contrast & signature OKLCH color blocking, asymmetric Bento card rhythm (span-2 focal + 1+1), prominent hero readouts (up to 28-30px), and a bespoke interactive 2D Canvas / multi-layer SVG domain centerpiece (zero heavy WebGL/web parallax).'
        : creativityTier === 'precision'
          ? 'Precision Instrument Discipline (0-30): high-density monochrome/duotone clarity (C<=0.012), razor-sharp 1px hairline cards & compact tabular readouts, instant <=150ms feedback, zero decorative illustration or 3D.'
          : 'Balanced Native Flagship (31-65): original 90-8-2 OKLCH palette harmony, crisp 4-tier tactile surfaces, and 1 domain-authentic interactive 2D/SVG centerpiece — keep platform-native skeleton & zero web parallax/heavy WebGL.';

  const promptBlock = [
    'DYNAMIC 6D ART DIRECTION (Taste & Harmony FIRST):',
    constraints.isAestheticPivot ? '   - **AESTHETIC PIVOT**: Flip polarity cleanly, shift primary hue >=45°, switch hero & motion.' : '',
    `   - **Unified Polarity & 4-Tier Surface Ramp**: Polarity=\`${preferredPolarity}\`${constraints.polarity ? ' (locked)' : ''}${constraints.explicitHex ? ` + \`${constraints.explicitHex}\`` : ''}. Canonical \`--ff-color-*\` + 4-tier same-polarity surfaces (\`--ff-surface-1/2/elevated\`, \`--ff-rim-light\`; contrast>=4.5, muted>=3.0); NO unrequested dark/light slab splits.${avoidHueRangesLabel ? ` Avoid [${avoidHueRangesLabel}] (>=${minHueSpread}°).` : ''}`,
    `   - **Creativity (\`${creativity}/100 · ${creativityTier}/${creativityBand}\`)**: ${formFactor !== 'web' ? nonWebCreativityDirective : creativityBand === 'unbounded' ? 'UNBOUNDED (free spatial layout + `data-ff-scene` true-3D/`polyhedron`/`orbital-sculpture`/`kinetic-swarm`; LOCK polarity & contrast).' : creativityTier === 'avant-garde' ? 'Bold in-domain metaphor; asymmetric rhythm, `polyhedron`/`particles`/`[data-ff-scroll-explode]`.' : creativityTier === 'precision' ? 'Monochrome, tabular clarity, fast feedback.' : '90-8-2 restraint, 1 centerpiece, living UI.'}`,
    `   - **Skeleton & Surface**: ${HERO_DESC[heroComposition]} | ${SURFACE_DESC[surfaceArchetype]}`,
    `   - **Typography (${formFactor})**: ${formatTerminalTypographyDirective(formFactor, TYPE_DESC[typographyVoice])}`,
    `   - **Centerpiece & 3D Modality (\`${spatial3dModality}\`)**: ${domainFocalVisualPrompt}`,
    `   - **Purposeful Motion (\`${motionLevel}\`)**: ${motionJustificationRule}`,
    '   - **Pre-Code Manifesto**: Start `DESIGN.md` with a 6-line `## Aesthetic Direction Decision` before writing HTML.',
  ].filter(Boolean).join('\n');

  return { constraints, preferredPolarity, avoidHueRangesLabel, heroComposition, surfaceArchetype, typographyVoice, motionLevel, spatial3dModality, spatial3dRationale, motionJustificationRule, domainFocalVisualPrompt, promptBlock };
}
