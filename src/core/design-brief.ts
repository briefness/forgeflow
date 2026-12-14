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

export interface DesignFingerprint {
  workspaceName: string;
  polarity: 'dark' | 'light' | 'unknown';
  primaryHex: string | null;
  bgHex: string | null;
  accentHex: string | null;
  shaderPreset: string | null;
  layoutMotifs: string[];
}

export interface BespokeDesignBriefInput {
  projectName: string;
  requirement: string;
  workspacePath: string;
  designNotes?: string | null;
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
  layoutMotifs: string[];
} {
  let shaderPreset: string | null = null;
  const webglMatch = htmlHead.match(/data-ff-webgl=["']([a-z0-9-]+)["']/i);
  if (webglMatch?.[1]) {
    shaderPreset = webglMatch[1].toLowerCase();
  } else if (/data-ff-globe\b/i.test(htmlHead)) {
    shaderPreset = 'globe';
  }

  const motifs: string[] = [];
  if (/ff-blueprint-grid/i.test(htmlHead)) motifs.push('blueprint-grid');
  if (/data-ff-scroll-story|ff-scroll-story/i.test(htmlHead)) motifs.push('sticky-scroll-story');
  if (/ff-window\b/i.test(htmlHead)) motifs.push('product-window');
  if (/ff-hero-split/i.test(htmlHead)) motifs.push('split-hero');
  if (/ff-bento-row-2/i.test(htmlHead)) motifs.push('vertical-span-bento');
  if (/data-ff-marquee/i.test(htmlHead)) motifs.push('kinetic-marquee');

  return { shaderPreset, layoutMotifs: motifs };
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
    let layoutMotifs: string[] = [];
    const protoPath = path.join(item.dir, '.pipeline', 'design-prototype.html');
    if (fs.existsSync(protoPath)) {
      try {
        const htmlSlice = fs.readFileSync(protoPath, 'utf8').slice(0, 65536);
        const extracted = extractLayoutMotifsAndShader(htmlSlice);
        shaderPreset = extracted.shaderPreset;
        layoutMotifs = extracted.layoutMotifs;
      } catch {
        // ignore unreadable html
      }
    }

    const lum = parseHexLuminance(bgHex);
    const polarity: DesignFingerprint['polarity'] =
      lum === null ? 'unknown' : lum < 0.35 ? 'dark' : 'light';

    if (primaryHex || bgHex || shaderPreset || layoutMotifs.length > 0) {
      fingerprints.push({
        workspaceName: item.name,
        polarity,
        primaryHex,
        bgHex,
        accentHex,
        shaderPreset,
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
      if (fp.shaderPreset) bits.push(`3d=${fp.shaderPreset}`);
      if (fp.layoutMotifs.length > 0) bits.push(`layout=[${fp.layoutMotifs.slice(0, 3).join('+')}]`);
      return `${fp.workspaceName}(${bits.join(', ')})`;
    })
    .join('; ');

  return [
    `CROSS-PROJECT ANTI-REPETITION MEMORY (Recent projects already used: ${summary}):`,
    '  -> For THIS project, deliberately invent a FRESH color hue (and polarity if appropriate), a DISTINCT hero silhouette/section cadence, and a DIFFERENT visual centerpiece (different WebGL shader or custom domain SVG/Canvas interactive visual) so consecutive user projects NEVER feel like clones!',
  ].join('\n');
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

  // Pick a non-repeating 3D shader suggestion when motion dial calls for one
  const allShaders = ['liquid', 'vortex', 'silk', 'mesh', 'aurora', 'ribbon', 'rings', 'prism', 'cosmos', 'globe'];
  let recommendedShader: string =
    bp.recommendedWebglPreset === 'none'
      ? 'none'
      : /地球|globe|全球/i.test(`${domainContext}\n${input.designNotes ?? ''}`)
        ? 'globe'
        : bp.explicitMotionRequest && (bp.recommendedWebglPreset === 'prism' || bp.recommendedWebglPreset === 'globe')
          ? inspirationSeed.recommendedShader
          : bp.recommendedWebglPreset;
  if (recommendedShader !== 'none' && usedShaders.has(recommendedShader) && !/地球|globe/i.test(domainContext)) {
    const freshShader = allShaders.find((s) => !usedShaders.has(s) && s !== 'globe');
    if (freshShader) recommendedShader = freshShader;
  }

  const antiRepetitionBlock = formatAntiRepetitionDirective(recentFingerprints);
  const spacingScale =
    bp.dials.density <= 4
      ? 'Spacious Editorial (section 88–108px, card 28–34px)'
      : bp.dials.density >= 8
        ? 'High-Density Precision (section 24–36px, card 20–24px, 1px hairlines)'
        : 'Balanced Showcase (section 60–80px, card 22–28px)';

  const benchmarksInline = DESIGN_INSPIRATION_BENCHMARKS.map((b) => b.source).join(' · ');
  const interactionInline = bp.matchedInteractionPatterns.map((p) => p.name).join(' | ');

  const lines: string[] = [
    '\nYou are the Lead Creative Art Director & Motion Choreographer (Awwwards SOTD / Linear / Teenage Engineering / Pentagram caliber).',
    'Read `.pipeline/01-prd.md` first. Craft a **100% bespoke, domain-authentic, directly operable** visual identity & interactive prototype for THIS project (NEVER gate first paint behind an unrequested login wall).',
  ];

  if (input.referenceUrlBlock) {
    lines.push(`\n0. Live Reference URL Replica DNA (HIGHEST VISUAL PRIORITY):\n${input.referenceUrlBlock}`);
  }

  lines.push(
    '\n1. BESPOKE FIRST-PRINCIPLES ART DIRECTION & STRICT ENGINE OWNERSHIP (Customize Creativity, Delegate Risky Primitives):',
    '   - **Creative Freedom (100% Bespoke Per Project)**: Invent this product’s unique brand identity, custom color tokens, section rhythm, custom inline `<svg>` data charts/schematics, and domain-authentic interactive widgets.',
    '   - **Mandatory Engine Delegation (NEVER hand-roll fragile primitives from scratch!)**: (a) 3D/WebGL visuals MUST use `<canvas data-ff-webgl="...">` or `<canvas data-ff-globe>` — **NEVER write raw `gl.createShader`/`shaderSource` GLSL in inline scripts** (hard-blocked!); (b) Marquee strips MUST use `<div data-ff-marquee><div data-ff-marquee-track>...</div></div>` (NEVER hand-code nested fixed-width `.tick` wrappers); (c) Icons MUST use `<i data-ff-icon="..."></i>` (NEVER `innerHTML = "<svg..."`); (d) Scroll reveals MUST use `[data-ff-reveal]`/`[data-ff-stagger-group]`/`[data-ff-kinetic-text]`.',
    `   - Bespoke Color Story (Invented, not copied): Synthesize custom tokens (bg, surface, surface-2, border, primary, onPrimary, accent, text, muted; WCAG AA >= 4.5). Non-binding mood seed (freely adapt hues/polarity or invent fresher ones): ${inspirationSeed.name} (${inspirationSeed.polarity}; seed ${inspirationSeed.primary} / ${inspirationSeed.bg} / ${inspirationSeed.accent}). BANNED clichés: default AI dark-navy + sky-cyan (#38bdf8), indigo/purple (#6366f1/#8b5cf6) gradients, and blur-3xl blobs.`,
    `   - Bespoke Spatial Composition (${bp.family.shortName} · Benchmarks: ${benchmarksInline}): Remix modular spatial grammars — Blueprint Split (.ff-blueprint-grid + .ff-crosshair), Product Window Stage (.ff-window), Editorial Monograph, Vertical-Span Bento 2.0 (.ff-bento-row-2), Sticky Split Scrollytelling ([data-ff-scroll-story]), Counter-Scrolling Bands ([data-ff-marquee] + [data-ff-marquee-reverse]), or Precision Workbench. NEVER stamp out "centered H1 + 3/4 equal sparse text cards".`,
    '   - Signature Domain Centerpiece: Build an unmistakable interactive focal point native to this product (custom inline `<svg>` charts/schematics + an operable core widget on the first screen + at most ONE isolated 3D/WebGL stage when motion >= 5).',
    `   - Optical Craft (${bp.surfaceMaterial.name}): ${bp.surfaceMaterial.lightingPhysics} | Concentric Radii (${bp.surfaceMaterial.radiusMath}) | ${bp.surfaceMaterial.imageOutlineRule} | .ff-ambient-stage & optional .ff-grain-overlay (z-index:-1).`
  );

  if (antiRepetitionBlock) {
    lines.push(`   - ${antiRepetitionBlock}`);
  }

  lines.push(
    `\n2. CALIBRATED DIALS & PRE-INLINED PRIMITIVES (Variance=${bp.dials.variance}/10 | Motion=${bp.dials.motion}/10 | Density=${bp.dials.density}/10 -> ${spacingScale} | Budget: ${motionBudget.tier}):`,
    bp.explicitMotionRequest
      ? '   - EXPLICIT RICH MOTION ESCALATION: Compose cohesive 120fps choreography (>=320px 3D/Shader stage + [data-ff-kinetic-text]/[data-ff-blur-in] + [data-ff-glare-card]/[data-ff-glow-border] + [data-ff-stagger-group] + <=2 [data-ff-beam] + [data-ff-magnetic] + [data-ff-scroll-story] + [data-ff-tabs] + [data-ff-ticker]; NEVER tilt/magnetic on forms/inputs/tables).'
      : motionBudget.tier === 'precision-minimal'
        ? '   - Precision-Minimal Motion: ZERO 3D/WebGL, beams, tilt, marquee, or magnetic; ONLY 80–160ms functional state transitions, animateFlipLayout, and tabular-nums.'
        : '   - Calibrated Motion: Functional clarity first (animateFlipLayout, [data-ff-tabs], [data-ff-ticker], subtle [data-ff-glow-border]/[data-ff-spotlight]; <=2 [data-ff-beam]; NEVER tilt/magnetic on forms/inputs/tables).',
    recommendedShader === 'none'
      ? '   - 3D Stage: NONE for this calm/precision domain — rely on crisp typography, 1px hairlines, and 140ms micro-transitions.'
      : `   - 3D / GLSL Stage (SINGLE-OWNER LAW: max 1/page, height 300–420px inside .ff-3d-stage; NEVER call canvas.getContext("2d"|"webgl") on a canvas with data-ff-webgl|data-ff-globe!): suggested \`${recommendedShader === 'globe' ? '<canvas data-ff-globe ...>' : `<canvas data-ff-webgl="${recommendedShader}" ...>`}\` (9 GPU presets: liquid | vortex | silk | mesh | aurora | ribbon | rings | prism | cosmos, or data-ff-globe; match data-ff-primary & data-ff-accent to your bespoke palette).`,
    '   - Layout & Kinetic Hooks (pre-inlined in S2 & S4): .ff-blueprint-grid, .ff-crosshair, .ff-grain-overlay, .ff-micro-label, .ff-bento/.ff-bento-card/.ff-bento-row-2, .ff-window, .ff-search-field, .ff-toolbar/.ff-toolbar-group/.ff-select-compact, [data-ff-kinetic-text], [data-ff-blur-in], [data-ff-glare-card], [data-ff-glow-border], [data-ff-spotlight], [data-ff-scroll-story] ([data-ff-story-step]+[data-ff-story-panel]), [data-ff-marquee]/[data-ff-marquee-reverse], [data-ff-tabs], [data-ff-stagger-group], [data-ff-beam], [data-ff-magnetic], [data-ff-shimmer], [data-ff-ticker], [data-ff-scroll-progress].',
    input.usesBuiltinUiKit
      ? `   - UI, Interaction & 78-Icon Kit (${input.uiLibraryName} + ${input.cssLibraryShortName}): .ff-btn/.ff-btn-primary/.ff-btn-outline/.ff-btn-ghost, .ff-card, .ff-badge, .ff-input, .ff-table-wrap+.ff-table, .ff-kpi, .ff-kbd, .ff-icon-box, .ff-stack/.ff-row/.ff-between/.ff-grid-2/.ff-grid-3; vector icons \`<i data-ff-icon="shield-check"></i>\` (78+ icons + alias/MutationObserver auto-hydration — ZERO empty boxes or Emoji icons); UX hooks: [data-ff-cmdk], [data-ff-copy], [data-ff-accordion], [data-ff-modal-open]/[data-ff-drawer-open]/[data-ff-close], ForgeFlowUI.toast()/.el(). Patterns: ${interactionInline}.`
      : `   - UI & CSS Mode (${input.uiLibraryName} + ${input.cssLibraryName}): Built-in UI kit opted out — follow ${input.cssLibraryShortName} with crisp inline SVGs (ZERO empty icon boxes/Emoji icons), without referencing /ui-kit.css. Patterns: ${interactionInline}.`,
    '\n3. NON-NEGOTIABLE LAYER, VISUAL-INTEGRITY & P0 LAWS (Headless Chrome CDP auto-gates every item):',
    '   - NON-MASKING VISUAL EFFECTS LAW: 3D/WebGL/grain canvases MUST NEVER overlap H1, body text, buttons, or tables (decorative backdrops strictly z-index:-1 + pointer-events:none; content position:relative; z-index:1; flagship 3D isolated in .ff-3d-stage).',
    '   - ZERO-BOILERPLATE & FOUR VISUAL-INTEGRITY RED LINES: (1) NEVER put `mask-image` on `<body>`, `<main>`, or `<section>` (use `z-index:-1` pseudo-elements only); (2) NEVER write `i[data-ff-icon]::after` fallback boxes; (3) On button loading state, update `<span class="btn-label">.textContent` — NEVER assign saved `btn.innerHTML` to `btn.textContent`; (4) Use `[data-ff-ticker="99.98" data-ff-suffix="%"]` to preserve exact decimals.',
    '   - Typography & Geometry: H1 `clamp(2rem,3.6vw,3.25rem)` (NEVER >4rem; CJK `letter-spacing >= -0.02em`, `text-wrap: balance`, modern sans + `"PingFang SC","Noto Sans SC",sans-serif`), H2 `<= 2.1rem`, Body `15–16px` (`max-width: 65ch`). Hero H1+CTA+telemetry fit above the fold at `1280x800`. Define every CSS var in `:root` & prefer CSS classes over inline `style=""` (so S4 strict CSP matches S2 1:1); card padding `>= 20px`; section gap `>= 48px`; badge/chip pills above headings MUST use `display:inline-flex;margin-bottom:10px`; NEVER `position:absolute` action buttons over right-aligned card tags; SVG ring labels `<= 6` chars; frosted sticky nav (`z-index:50`); use `.ff-toolbar`+`.ff-search-field`+`.ff-select-compact`.',
    '   - 120fps Performance & CSP Security (P0): Animate GPU `transform`/`opacity` ONLY (no width/height/top/left/margin/filter or `transition: all`); `DPR <= 2`; off-screen `IntersectionObserver` pause; `will-change` on `:hover` only; for scroll reveals ALWAYS use built-in `[data-ff-reveal]`/`[data-ff-stagger-group]` (one-shot reveal ONLY — NEVER hand-roll `.stagger > * { opacity: 0 }` or `classList.toggle("in", isIntersecting)`). CSP Boundary: NEVER write `<meta http-equiv="Content-Security-Policy">` tags in HTML (HTTP server headers enforce CSP); write 100% operable mock JS with `addEventListener` (ZERO inline `onclick=`, ZERO `innerHTML` XSS, explicit `catch (err)`, ZERO prompt meta-copy in UI text).',
    '\n4. OUTPUT THREE FILES: `DESIGN.md` (bespoke metaphor, color story, layout rhythm, centerpiece), `.pipeline/design-tokens.css` (complete `:root` tokens), and `.pipeline/design-prototype.html` (self-contained operable HTML+CSS+JS demo with ready/empty/loading/error states and ZERO external CDN links).'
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
    dials: bp.dials,
  };
}
