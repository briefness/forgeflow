/**
 * Unified Bespoke Art-Direction Brief Compiler & Cross-Project Anti-Repetition Engine (`src/core/design-brief.ts`).
 *
 * Architectural role:
 *  - Replaces the previous 4 overlapping/conflicting S2 prompt sources (`aesthetic-taxonomy`, `design-exemplars`,
 *    `deriveMotionBudgetGuide`, and duplicated `cli-runner` prose) with ONE cohesive, contradiction-free brief.
 *  - Treats ForgeFlow's design/motion/UI/icon kits as **composable primitives + optical principles**, NEVER fixed
 *    cookie-cutter page templates or mandatory hardcoded palettes.
 *  - Scans sibling workspaces' `.pipeline/design-spec.json` & `.pipeline/design-prototype.html` to extract recent
 *    visual fingerprints (polarity, primary hex, shader preset, layout motifs) and emits an automatic
 *    Anti-Repetition Directive so consecutive projects NEVER look like clones.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveDynamicAestheticBlueprint } from './aesthetic-taxonomy.js';
import {
  DESIGN_INSPIRATION_BENCHMARKS,
  selectEditorialPalette,
  type EditorialColorStory,
} from './design-exemplars.js';
import { deriveMotionBudgetGuide } from './design-system.js';
import {
  getTerminalProfileSpec,
  inferTerminalFormFactor,
  isMobileLikeTerminal,
  type TerminalFormFactor,
} from './profiles/terminal-standards.js';

export type ChoreographySignature =
  | 'apple-keynote'
  | 'editorial-monograph'
  | 'linear-precision-craft'
  | 'tactile-spring-native'
  | 'bespoke-canvas-story'
  | 'spatial-webgl-sculpt';

export interface DesignFingerprint {
  workspaceName: string;
  polarity: 'dark' | 'light' | 'unknown';
  primaryHex: string | null;
  bgHex: string | null;
  accentHex: string | null;
  shaderPreset: string | null;
  choreographySignature: ChoreographySignature | null;
  layoutMotifs: string[];
}

export interface BespokeDesignBriefInput {
  projectName: string;
  requirement: string;
  workspacePath: string;
  designNotes?: string | null;
  terminalFormFactor?: TerminalFormFactor;
  usesBuiltinUiKit: boolean;
  uiLibraryName: string;
  cssLibraryName: string;
  cssLibraryShortName: string;
  referenceUrlBlock?: string | null;
  visualCritique?: string | null;
}

export interface CompiledDesignBrief {
  promptBlock: string;
  inspirationSeed: EditorialColorStory;
  recentFingerprints: DesignFingerprint[];
  recommendedShader: string;
  choreographySignature: ChoreographySignature;
  dials: { variance: number; motion: number; density: number };
}

function parseHexLuminance(hex: string | null | undefined): number | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function readTokenHexFromCss(cssText: string, varName: string): string | null {
  const re = new RegExp(`${varName}\\s*:\\s*(#[0-9a-f]{3,6})`, 'i');
  const m = cssText.match(re);
  return m?.[1]?.toLowerCase() ?? null;
}

function extractLayoutMotifsAndShader(htmlHead: string): {
  shaderPreset: string | null;
  choreographySignature: ChoreographySignature | null;
  layoutMotifs: string[];
} {
  let shaderPreset: string | null = null;
  const webglMatch = htmlHead.match(/data-ff-webgl=["']([a-z0-9-]+)["']/i);
  if (webglMatch?.[1]) {
    shaderPreset = webglMatch[1].toLowerCase();
  } else if (/data-ff-globe\b/i.test(htmlHead)) {
    shaderPreset = 'globe';
  }

  let choreographySignature: ChoreographySignature | null = null;
  if (shaderPreset) choreographySignature = 'spatial-webgl-sculpt';
  else if (/data-ff-scroll-scale|data-ff-text-scrub/i.test(htmlHead)) choreographySignature = 'apple-keynote';
  else if (/data-ff-dock\b/i.test(htmlHead)) choreographySignature = 'tactile-spring-native';
  else if (/data-ff-curtain\b/i.test(htmlHead)) choreographySignature = 'editorial-monograph';
  else if (/data-ff-scroll-story|data-ff-svg-draw/i.test(htmlHead)) choreographySignature = 'bespoke-canvas-story';
  else if (/ff-window\b/i.test(htmlHead)) choreographySignature = 'linear-precision-craft';

  const motifs: string[] = [];
  if (/ff-blueprint-grid/i.test(htmlHead)) motifs.push('blueprint-grid');
  if (/data-ff-scroll-story|ff-scroll-story/i.test(htmlHead)) motifs.push('sticky-scroll-story');
  if (/data-ff-scroll-scale/i.test(htmlHead)) motifs.push('apple-scroll-scale');
  if (/data-ff-curtain/i.test(htmlHead)) motifs.push('editorial-curtain');
  if (/data-ff-svg-draw/i.test(htmlHead)) motifs.push('svg-line-draw');
  if (/data-ff-dock/i.test(htmlHead)) motifs.push('macos-dock');
  if (/ff-window\b/i.test(htmlHead)) motifs.push('product-window');
  if (/ff-hero-split/i.test(htmlHead)) motifs.push('split-hero');
  if (/ff-bento-row-2/i.test(htmlHead)) motifs.push('vertical-span-bento');
  if (/data-ff-marquee/i.test(htmlHead)) motifs.push('kinetic-marquee');

  return { shaderPreset, choreographySignature, layoutMotifs: motifs };
}

/**
 * Scans up to `maxSiblings` recently modified sibling workspaces under the same root directory
 * to capture their visual fingerprints (polarity, primary hex, shader, layout motifs).
 * Never throws on unreadable or missing directories.
 */
export function collectRecentDesignFingerprints(
  currentWorkspacePath: string,
  maxSiblings = 5
): DesignFingerprint[] {
  if (!currentWorkspacePath) return [];
  const parentDir = path.dirname(currentWorkspacePath);
  const currentName = path.basename(currentWorkspacePath);
  if (!parentDir || !fs.existsSync(parentDir)) return [];

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates: Array<{ name: string; dir: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === currentName || entry.name.startsWith('.')) continue;
    const dir = path.join(parentDir, entry.name);
    const specPath = path.join(dir, '.pipeline', 'design-spec.json');
    const protoPath = path.join(dir, '.pipeline', 'design-prototype.html');
    let mtimeMs = 0;
    try {
      if (fs.existsSync(protoPath)) {
        mtimeMs = fs.statSync(protoPath).mtimeMs;
      } else if (fs.existsSync(specPath)) {
        mtimeMs = fs.statSync(specPath).mtimeMs;
      }
    } catch {
      continue;
    }
    if (mtimeMs > 0) {
      candidates.push({ name: entry.name, dir, mtimeMs });
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const fingerprints: DesignFingerprint[] = [];

  for (const item of candidates.slice(0, maxSiblings)) {
    let primaryHex: string | null = null;
    let bgHex: string | null = null;
    let accentHex: string | null = null;

    const specPath = path.join(item.dir, '.pipeline', 'design-spec.json');
    if (fs.existsSync(specPath)) {
      try {
        const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as {
          tokens?: { primaryColor?: string; bgColor?: string; accentColor?: string };
        };
        primaryHex = spec.tokens?.primaryColor?.toLowerCase() ?? null;
        bgHex = spec.tokens?.bgColor?.toLowerCase() ?? null;
        accentHex = spec.tokens?.accentColor?.toLowerCase() ?? null;
      } catch {
        // ignore malformed sibling spec
      }
    }

    const tokensCssPath = path.join(item.dir, '.pipeline', 'design-tokens.css');
    if ((!primaryHex || !bgHex) && fs.existsSync(tokensCssPath)) {
      try {
        const css = fs.readFileSync(tokensCssPath, 'utf8').slice(0, 8192);
        primaryHex = primaryHex ?? readTokenHexFromCss(css, '--ff-color-primary');
        bgHex = bgHex ?? readTokenHexFromCss(css, '--ff-color-bg');
        accentHex = accentHex ?? readTokenHexFromCss(css, '--ff-color-accent');
      } catch {
        // ignore unreadable css
      }
    }

    let shaderPreset: string | null = null;
    let choreographySignature: ChoreographySignature | null = null;
    let layoutMotifs: string[] = [];
    const protoPath = path.join(item.dir, '.pipeline', 'design-prototype.html');
    if (fs.existsSync(protoPath)) {
      try {
        const htmlSlice = fs.readFileSync(protoPath, 'utf8').slice(0, 65536);
        const extracted = extractLayoutMotifsAndShader(htmlSlice);
        shaderPreset = extracted.shaderPreset;
        choreographySignature = extracted.choreographySignature;
        layoutMotifs = extracted.layoutMotifs;
      } catch {
        // ignore unreadable html
      }
    }

    const lum = parseHexLuminance(bgHex);
    const polarity: DesignFingerprint['polarity'] =
      lum === null ? 'unknown' : lum < 0.35 ? 'dark' : 'light';

    if (primaryHex || bgHex || shaderPreset || choreographySignature || layoutMotifs.length > 0) {
      fingerprints.push({
        workspaceName: item.name,
        polarity,
        primaryHex,
        bgHex,
        accentHex,
        shaderPreset,
        choreographySignature,
        layoutMotifs,
      });
    }
  }

  return fingerprints;
}

export function formatAntiRepetitionDirective(fingerprints: readonly DesignFingerprint[]): string {
  if (fingerprints.length === 0) return '';
  const summary = fingerprints
    .map((fp) => {
      const bits: string[] = [];
      if (fp.polarity !== 'unknown') bits.push(fp.polarity);
      if (fp.primaryHex) bits.push(`primary=${fp.primaryHex}`);
      if (fp.choreographySignature) bits.push(`motion=${fp.choreographySignature}`);
      if (fp.shaderPreset) bits.push(`3d=${fp.shaderPreset}`);
      if (fp.layoutMotifs.length > 0) bits.push(`layout=[${fp.layoutMotifs.slice(0, 3).join('+')}]`);
      return `${fp.workspaceName}(${bits.join(', ')})`;
    })
    .join('; ');

  return [
    `CROSS-PROJECT ANTI-REPETITION MEMORY (Recent projects already used: ${summary}):`,
    '  -> For THIS project, deliberately choose a FRESH polarity/color story, a DISTINCT motion choreography language (do NOT reuse the same 3D shader or layout cadence!), and a domain-unique interactive centerpiece so consecutive user projects NEVER look or move like clones!',
  ].join('\n');
}

const CHOREOGRAPHY_RECIPES: Readonly<Record<ChoreographySignature, { label: string; directive: string }>> = {
  'apple-keynote': {
    label: 'Apple Keynote Studio (Scroll-Scrubbed Scale & Display Restraint)',
    directive:
      'Use Apple.com studio craft: pure porcelain/OLED canvas with 90-8-2 color restraint, generous vertical breathing space, [data-ff-scroll-scale] expanding focal product stage (+ optional [data-ff-scroll-media] counter-zoom), [data-ff-text-scrub] scroll-illuminated manifesto, [data-ff-curtain] aperture image/card unveils, [data-ff-svg-draw] precision schematic/chart strokes, and interactive finish/spec switchers with animateFlipLayout. STRICTLY ZERO generic WebGL 3D blobs, ZERO neon [data-ff-beam] laser borders, ZERO ticker marquees!',
  },
  'editorial-monograph': {
    label: 'Aesop / Pentagram Editorial Monograph (Curtain Unveils & Archival Calm)',
    directive:
      'Use editorial magazine craft: warm archival paper or crisp Swiss grid, 1px hairline dividers instead of nested cards, [data-ff-curtain] smooth clip-path unveils, [data-ff-kinetic-text] serene line-mask rises, gentle [data-ff-parallax], and [data-ff-svg-draw] bespoke botanical/architectural line illustrations. STRICTLY ZERO 3D canvases, ZERO tilt, ZERO neon beams, ZERO marquees!',
  },
  'linear-precision-craft': {
    label: 'Linear / Vercel / Raycast Monochrome Craft (Product Window & Spring Micro-Physics)',
    directive:
      'Use Linear/Vercel/Raycast craft: 95% pure monochrome graphite or porcelain + 1px hairline partitions + subtle 1px top specular highlight (`inset 0 1px 0 rgba(255,255,255,0.08)`), centerpiece live interactive `.ff-window` product workspace (real filtering, keyboard ⌘K feel, live detail drawer), [data-ff-tabs] spring indicator, animateFlipLayout, and [data-ff-svg-draw] live workflow/architecture diagram. STRICTLY ZERO spinning 3D globes, ZERO ticker marquees, ZERO gaudy neon!',
  },
  'tactile-spring-native': {
    label: 'Family.co / Rauno / Emil Kowalski Tactile Spring (Dock Wave & Native Fluidity)',
    directive:
      'Use Family.co/Emil Kowalski/iOS native tactile craft: warm alabaster or clean OLED, concentric radii, tactile `scale(0.96)` spring press (`SPRING_PRESETS.apple`), [data-ff-dock] proximity magnification dock (on desktop/tablet) or crisp bottom tabbar + bottom-sheet drawer (on mobile/mini-program), fluid [data-ff-tabs] morphing pills, animateFlipLayout expandable cards, and smooth [data-ff-ticker] counters. STRICTLY ZERO WebGL shaders or spinning laser borders!',
  },
  'bespoke-canvas-story': {
    label: 'Stripe / Interactive Visual Essay (Bespoke Domain 2D Canvas & Sticky Scrollytelling)',
    directive:
      'Build a 100% DOMAIN-NATIVE interactive visualization — write a clean, lightweight custom 2D `<canvas>` animation (DPR <= 2, off-screen IntersectionObserver pause) OR animated `[data-ff-svg-draw]` diagram tailored specifically to THIS business (e.g., live payment bezier pulses, coffee extraction curve, audio spectrum, route map, or live telemetry wave), paired with `[data-ff-scroll-story]` sticky chapter narration and `animateFlipLayout`. Do NOT recycle generic abstract WebGL blobs!',
  },
  'spatial-webgl-sculpt': {
    label: 'Awwwards / Codrops Spatial WebGL (Explicit 3D Showcase)',
    directive:
      'Mount ONE intentional 3D centerpiece (`<canvas data-ff-webgl="...">` or `<canvas data-ff-globe>` inside a 300–420px `.ff-3d-stage` with brand `data-ff-primary`/`data-ff-accent`), paired with `[data-ff-kinetic-text]`, `[data-ff-curtain]`, `[data-ff-scroll-story]`, and `[data-ff-glare-card]`. Keep colors restrained (90-8-2) and avoid spamming marquees or spinning laser borders unless the domain truly requires a live market ticker.',
  },
};

function selectChoreographySignature(params: {
  domainContext: string;
  designNotes?: string | null;
  familyId: string;
  isMobileTerminal: boolean;
  motionBudgetTier: string;
  recentFingerprints: readonly DesignFingerprint[];
}): ChoreographySignature {
  const combined = `${params.domainContext}\n${params.designNotes ?? ''}`;
  const lower = combined.toLowerCase();

  // Explicit 3D / WebGL / Web3 spatial ask -> spatial-webgl-sculpt
  const hasExplicit3dAsk =
    /3d|webgl|粒子|地球|globe|shader|流体雕塑|元宇宙|空间计算|虚拟币|web3|crypto|defi|nft|blockchain/i.test(lower);
  if (hasExplicit3dAsk) return 'spatial-webgl-sculpt';

  // Mobile / Mini-Program prioritizes native tactile spring ergonomics first
  if (params.isMobileTerminal) {
    return 'tactile-spring-native';
  }
  // Explicit Apple / Keynote / Hardware ask -> apple-keynote
  if (/苹果|apple|keynote|cupertino|硬件|数码|耳机|汽车|新能源|相机|手机|发布页|hardware|device|wearable/i.test(lower)) {
    return 'apple-keynote';
  }
  // Explicit Editorial / Luxury / Cafe / Architecture / Gallery ask -> editorial-monograph
  if (/杂志|画册|美学|香氛|咖啡|茶|酒店|建筑|画廊|家居|出版|editorial|aesop|monocle|atelier|luxury/i.test(lower)) {
    return 'editorial-monograph';
  }
  if (params.familyId === 'playful-tactile-consumer') {
    return 'tactile-spring-native';
  }
  // Explicit Linear / Vercel / Devtools / Workbench -> linear-precision-craft
  if (
    params.familyId === 'linear-spatial-product' ||
    params.familyId === 'calm-saas-workbench' ||
    params.familyId === 'swiss-precision-terminal' ||
    params.motionBudgetTier === 'precision-minimal' ||
    /linear|vercel|raycast|cursor|极简|工作台|saas|看板|工具/i.test(lower)
  ) {
    return 'linear-precision-craft';
  }

  // Rotate cleanly among the non-3D world-class signatures so consecutive projects never feel cloned
  const non3dPool: ChoreographySignature[] = [
    'apple-keynote',
    'linear-precision-craft',
    'bespoke-canvas-story',
    'editorial-monograph',
    'tactile-spring-native',
  ];
  const recentlyUsed = new Set(
    params.recentFingerprints
      .slice(0, 3)
      .map((fp) => fp.choreographySignature)
      .filter((s): s is ChoreographySignature => Boolean(s))
  );
  const fresh = non3dPool.find((sig) => !recentlyUsed.has(sig));
  return fresh ?? 'apple-keynote';
}

/**
 * Compiles ONE unified, contradiction-free, concise Art-Direction Brief for S2 `creative-director`.
 * Empowers bespoke per-project synthesis using ForgeFlow's primitives rather than fixed templates.
 */
export function compileBespokeDesignBrief(input: BespokeDesignBriefInput): CompiledDesignBrief {
  const domainContext = `${input.projectName}\n${input.requirement}`;
  const bp = resolveDynamicAestheticBlueprint(domainContext, input.designNotes);
  const motionBudget = deriveMotionBudgetGuide(domainContext);
  const recentFingerprints = collectRecentDesignFingerprints(input.workspacePath);
  const usedPrimaryHexes = recentFingerprints
    .map((fp) => fp.primaryHex)
    .filter((hex): hex is string => Boolean(hex));
  const usedShaders = new Set(
    recentFingerprints.map((fp) => fp.shaderPreset).filter((s): s is string => Boolean(s))
  );

  const inspirationSeed = selectEditorialPalette(domainContext, input.designNotes, usedPrimaryHexes);

  const terminalFormFactor =
    input.terminalFormFactor ??
    inferTerminalFormFactor({
      requirement: input.requirement,
    });
  const terminalSpec = getTerminalProfileSpec(terminalFormFactor);
  const isMobileTerminal = isMobileLikeTerminal(terminalFormFactor);

  const choreographySignature = selectChoreographySignature({
    domainContext,
    designNotes: input.designNotes,
    familyId: bp.family.id,
    isMobileTerminal,
    motionBudgetTier: motionBudget.tier,
    recentFingerprints,
  });
  const choreographySpec = CHOREOGRAPHY_RECIPES[choreographySignature];

  // Only suggest a WebGL shader when choreography actually calls for spatial 3D; otherwise 'none' to cure repetitive 3D!
  const allShaders = ['liquid', 'vortex', 'silk', 'mesh', 'aurora', 'ribbon', 'rings', 'prism', 'cosmos', 'globe'];
  let recommendedShader: string =
    choreographySignature !== 'spatial-webgl-sculpt' || bp.recommendedWebglPreset === 'none'
      ? 'none'
      : /地球|globe|全球/i.test(`${domainContext}\n${input.designNotes ?? ''}`)
        ? 'globe'
        : bp.explicitMotionRequest && (bp.recommendedWebglPreset === 'prism' || bp.recommendedWebglPreset === 'globe')
          ? inspirationSeed.recommendedShader === 'none'
            ? 'liquid'
            : inspirationSeed.recommendedShader
          : bp.recommendedWebglPreset;
  if (recommendedShader !== 'none' && usedShaders.has(recommendedShader) && !/地球|globe/i.test(domainContext)) {
    const freshShader = allShaders.find((s) => !usedShaders.has(s) && s !== 'globe');
    if (freshShader) recommendedShader = freshShader;
  }

  const antiRepetitionBlock = formatAntiRepetitionDirective(recentFingerprints);
  const spacingScale =
    bp.dials.density <= 4
      ? 'Spacious Apple/Editorial (section 88–112px, card 28–36px, calm negative space)'
      : bp.dials.density >= 8
        ? 'High-Density Precision (section 24–36px, card 20–24px, 1px hairlines)'
        : 'Balanced Studio Showcase (section 64–84px, card 24–30px)';

  const benchmarksInline = DESIGN_INSPIRATION_BENCHMARKS.map((b) => b.source).join(' · ');
  const interactionInline = bp.matchedInteractionPatterns.map((p) => p.name).join(' | ');

  const lines: string[] = [
    '\nYou are the Principal Design Director & Motion Choreographer (Apple.com / Linear / Stripe / Aesop / Pentagram caliber).',
    'Read `.pipeline/01-prd.md` first. Craft a **100% bespoke, high-taste, domain-authentic, directly operable** visual identity & interactive prototype for THIS project (NEVER gate first paint behind an unrequested login wall).',
  ];

  if (input.referenceUrlBlock) {
    lines.push(`\n0. Live Reference URL Replica DNA (HIGHEST VISUAL PRIORITY):\n${input.referenceUrlBlock}`);
  }

  lines.push(
    `\n1. BESPOKE ART DIRECTION, TERMINAL (${terminalSpec.shortBadge}) & ANTI-CLICHÉ TASTE LAWS:`,
    `   - **TARGET TERMINAL**: ${terminalSpec.designFormContract}`,
    '   - **90-8-2 Aesthetic Restraint (Apple / Linear / Pentagram Law)**: Keep 90% of the canvas calm neutral surface, 8% razor-sharp typography & 1px hairlines (NO 4-layer card-in-card box nesting!), and 2% ONE intentional brand accent. Eliminate competing rainbow buttons, generic dark-navy+sky-cyan (#38bdf8), indigo/purple (#6366f1/#8b5cf6) gradients, blur-3xl blobs, and AI cliché templates.',
    `   - **Bespoke Palette Seed (WCAG AA >= 4.5)**: Invent cohesive custom tokens (bg/surface/border/primary/onPrimary/accent/text/muted). Suggested mood seed: ${inspirationSeed.name} (${inspirationSeed.polarity}; primary=${inspirationSeed.primary}, bg=${inspirationSeed.bg}, accent=${inspirationSeed.accent}).`,
    isMobileTerminal
      ? `   - **Mobile/Mini-Program Spatial Grammar (${terminalSpec.shortBadge})**: Centered \`max-width: 430px\` native phone shell, clean 1–2 col layout, sticky bottom TabBar + bottom-sheet drawers, >=44px tap targets; NEVER desktop sidebars or wide hero splits!`
      : `   - **Spatial Grammar (${bp.family.shortName} · ${benchmarksInline})**: Choose ONE coherent composition — Apple Scroll-Scrubbed Studio Stage, Linear Product Window (.ff-window), Editorial Monograph with 1px hairlines, Asymmetric Bento 2.0 (.ff-bento-row-2), or Sticky Scrollytelling ([data-ff-scroll-story]). NEVER stamp "centered H1 + 3 identical grey cards".`,
    `   - **Domain-Authentic Focal Centerpiece (${bp.surfaceMaterial.name})**: Build a visual centerpiece native to THIS product (interactive product/colorway configurator, bespoke animated \`[data-ff-svg-draw]\` diagram/illustration, live \`.ff-window\` simulator, or custom domain 2D \`<canvas>\`). ${bp.surfaceMaterial.lightingPhysics} | ${bp.surfaceMaterial.radiusMath} | ${bp.surfaceMaterial.imageOutlineRule}.`,
    '   - **Mandatory Engine Delegation**: (a) If (and ONLY if) using 3D/WebGL, delegate to `<canvas data-ff-webgl="...">` or `<canvas data-ff-globe>` (NEVER raw `gl.createShader`/`shaderSource` GLSL!); (b) For domain-specific 2D animations (charts, waves, coffee/audio/route visuals), you MAY write clean 2D `<canvas>` (`ctx = canvas.getContext("2d")`, DPR<=2, IntersectionObserver pause) or animated `<svg data-ff-svg-draw>`; (c) Icons MUST use `<i data-ff-icon="..."></i>` or crisp inline `<svg>` (NEVER `innerHTML="<svg..."`); (d) Reveals MUST use `[data-ff-curtain]` / `[data-ff-reveal]` / `[data-ff-stagger-group]` / `[data-ff-kinetic-text]`.'
  );

  if (antiRepetitionBlock) {
    lines.push(`   - ${antiRepetitionBlock}`);
  }

  lines.push(
    `\n2. CHOREOGRAPHY SIGNATURE — ${choreographySpec.label} (Variance=${bp.dials.variance}/10 | Motion=${bp.dials.motion}/10 | Density=${bp.dials.density}/10 -> ${spacingScale}):`,
    `   - **Signature Choreography Directive**: ${choreographySpec.directive}`,
    recommendedShader === 'none'
      ? '   - **ANTI-CLICHÉ 3D GUARD**: ZERO `<canvas data-ff-webgl>` or `<canvas data-ff-globe>` for this project! Rely on Apple/Editorial/Linear choreography (`[data-ff-scroll-scale]`, `[data-ff-text-scrub]`, `[data-ff-curtain]`, `[data-ff-svg-draw]`, `[data-ff-dock]`, `animateFlipLayout`, `SPRING_PRESETS.apple`) + bespoke domain SVG/2D visual craft so this design feels genuinely original and high-taste.'
      : `   - **3D Stage (SINGLE-OWNER: max 1/page, 300–420px inside .ff-3d-stage; NEVER call canvas.getContext() on [data-ff-webgl]/[data-ff-globe]!)**: suggested \`${recommendedShader === 'globe' ? '<canvas data-ff-globe ...>' : `<canvas data-ff-webgl="${recommendedShader}" ...>`}\` (presets: liquid|vortex|silk|mesh|aurora|ribbon|rings|prism|cosmos, or globe; pass brand data-ff-primary & data-ff-accent).`,
    '   - **Pre-Inlined Motion Primitives**: [data-ff-scroll-scale] (+ [data-ff-scroll-media]), [data-ff-text-scrub], [data-ff-curtain], [data-ff-svg-draw], [data-ff-dock] (+ [data-ff-dock-item]), [data-ff-scroll-story], [data-ff-kinetic-text], [data-ff-blur-in], [data-ff-tabs], [data-ff-stagger-group], [data-ff-ticker], [data-ff-scroll-progress], [data-ff-parallax], animateFlipLayout(), SPRING_PRESETS.apple, .ff-window, .ff-bento/.ff-bento-row-2, .ff-blueprint-grid, .ff-grain-overlay, .ff-pressable.',
    input.usesBuiltinUiKit
      ? `   - UI & 78-Icon Kit (${input.uiLibraryName} + ${input.cssLibraryShortName}): .ff-btn/.ff-btn-primary/.ff-btn-outline/.ff-btn-ghost, .ff-card, .ff-badge, .ff-input, .ff-table-wrap+.ff-table, .ff-kpi, .ff-kbd, .ff-icon-box, .ff-stack/.ff-row/.ff-between/.ff-grid-2/.ff-grid-3; icons \`<i data-ff-icon="shield-check"></i>\` (ZERO empty boxes/Emoji); [data-ff-cmdk], [data-ff-copy], [data-ff-accordion], [data-ff-modal-open]/[data-ff-drawer-open]/[data-ff-close], ForgeFlowUI.toast()/.el(). Patterns: ${interactionInline}.`
      : `   - UI & CSS Mode (${input.uiLibraryName} + ${input.cssLibraryName}): Built-in UI kit opted out — follow ${input.cssLibraryShortName} with crisp inline SVGs (ZERO empty icon boxes/Emoji), without referencing /ui-kit.css. Patterns: ${interactionInline}.`,
    '\n3. NON-NEGOTIABLE LAYER, ANTI-CLIPPING & P0 LAWS (Desktop 1280px + Mobile 390px CDP auto-gated):',
    '   - NON-MASKING & ZERO-BOILERPLATE RED LINES: (1) Canvases NEVER overlap H1/text/buttons (backdrops z-index:-1 + pointer-events:none; 3D in .ff-3d-stage); (2) NEVER `mask-image` on `<body>`/`<main>`/`<section>`; (3) NEVER `i[data-ff-icon]::after` fallback boxes; (4) On loading buttons update `<span class="btn-label">.textContent` (never `btn.textContent = btn.innerHTML`); (5) `[data-ff-ticker="99.98" data-ff-suffix="%"]` preserves decimals.',
    '   - ANTI-CLIPPING & GEOMETRY (Claude Artifacts / v0 Standard): H1 `<= 3.25rem` (`text-wrap: balance`, CJK `letter-spacing >= -0.02em`), H2 `<= 2.1rem`, Body `15–16px`, hero above 800px fold, card padding `>= 20px`, section gap `>= 48px`. NEVER use raw `vw` font sizes inside narrow cards (use bounded `rem`/`cqi`); ALWAYS set `min-width: 0` on flex/grid text columns, `flex-wrap: wrap` on multi-element card headers (Balance + Donut Ring), `white-space: nowrap` on currency/KPI numbers, `display: block` on stacked ring-center lines, `display:inline-flex;margin-bottom:10px` on badges above headings, and NEVER `position:absolute` buttons over right-aligned tags. Use CSS classes (not inline `style=""`). NEVER render a top debug state-switcher bar ("正常 / 骨架加载 / 空态 / 离线错误") — trigger empty/loading states via real controls (search/refresh).',
    '   - 120fps & CSP Security (P0): GPU `transform`/`opacity` ONLY (`DPR <= 2`, off-screen `IntersectionObserver` pause, one-shot `[data-ff-reveal]`/`[data-ff-stagger-group]`). CSP lives ONLY in HTTP headers — NEVER write `<meta http-equiv="Content-Security-Policy">` in HTML; 100% operable JS via `addEventListener` (ZERO `onclick=`, ZERO `innerHTML`, explicit `catch (err)`, ZERO internal prompt copy).',
    '\n4. OUTPUT THREE FILES: `DESIGN.md`, `.pipeline/design-tokens.css` (complete `:root` tokens), and `.pipeline/design-prototype.html` (self-contained operable HTML+CSS+JS demo with ZERO external CDN links).'
  );

  if (input.visualCritique) {
    lines.push(
      `\n5. VLM Art-Director Screenshot Critique on Your Previous Draft (MUST fix & elevate):\n${input.visualCritique}`
    );
  }

  return {
    promptBlock: lines.join('\n'),
    inspirationSeed,
    recentFingerprints,
    recommendedShader,
    choreographySignature,
    dials: bp.dials,
  };
}
