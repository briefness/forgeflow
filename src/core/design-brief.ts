import fs from 'node:fs';
import path from 'node:path';
import { resolveDynamicAestheticBlueprint } from './aesthetic-taxonomy.js';
import { DESIGN_INSPIRATION_BENCHMARKS, selectEditorialPalette, type EditorialColorStory } from './design-exemplars.js';
import { deriveMotionBudgetGuide } from './design-system.js';
import { getTerminalProfileSpec, inferTerminalFormFactor, isMobileLikeTerminal, type TerminalFormFactor } from './profiles/terminal-standards.js';
import { getTerminalTypographySpec } from './profiles/terminal-typography.js';
import { deriveCreativityPaletteDirective, clampCreativity } from './design/color-harmony.js';
import { formatIdeationContractForPrompt, type IdeationCandidate } from './design/ideation-sampler.js';
import { selectDisplayFontForVoice } from './profiles/kits/display-fonts.js';
import { relativeLuminance, selectHarmonious3dPreset, synthesizeDynamicAestheticDirection, type SynthesizedAestheticDirection } from './design/aesthetic-director.js';
import { resolveEditorialRecipe, type EditorialRecipe } from './design/editorial-recipes.js';
import {
  resolveAestheticTraitSelection,
  writeFrozenDesignBrief,
  type AestheticTraitSelection,
  type FrozenDesignBrief,
} from './design/trait-pool.js';
import { formatUxFlowContractBlock, resolveUxFlowBlueprints, type UxFlowPattern } from './design/ux-flow-patterns.js';

export type ChoreographySignature = 'apple-keynote' | 'editorial-monograph' | 'linear-precision-craft' | 'tactile-spring-native' | 'bespoke-canvas-story' | 'spatial-webgl-sculpt';

export interface DesignFingerprint {
  workspaceName: string; polarity: 'dark' | 'light' | 'unknown'; primaryHex: string | null;
  bgHex: string | null; accentHex: string | null; shaderPreset: string | null;
  choreographySignature: ChoreographySignature | null; layoutMotifs: string[];
}

export interface BespokeDesignBriefInput {
  projectName: string; requirement: string; workspacePath: string; designNotes?: string | null;
  designCreativity?: number;
  ideationCandidate?: IdeationCandidate | null;
  tastePromptBlock?: string | null;
  inspirationAnchorBlock?: string | null;
  generatedAssetPaths?: string[];
  terminalFormFactor?: TerminalFormFactor; usesBuiltinUiKit: boolean; uiLibraryName: string;
  cssLibraryName: string; cssLibraryShortName: string; referenceUrlBlock?: string | null; visualCritique?: string | null;
}

export interface CompiledDesignBrief {
  promptBlock: string; inspirationSeed: EditorialColorStory; recentFingerprints: DesignFingerprint[];
  recommendedShader: string; choreographySignature: ChoreographySignature;
  dynamicDirection: SynthesizedAestheticDirection; editorialRecipe: EditorialRecipe;
  traitSelection: AestheticTraitSelection; frozenBrief: FrozenDesignBrief;
  uxFlows: readonly UxFlowPattern[]; dials: { variance: number; motion: number; density: number };
}

const MOTIF_PATTERNS: [RegExp, string][] = [
  [/ff-blueprint-grid/i, 'blueprint-grid'], [/data-ff-scroll-story|ff-scroll-story/i, 'sticky-scroll-story'],
  [/data-ff-scroll-scale/i, 'apple-scroll-scale'], [/data-ff-curtain/i, 'editorial-curtain'],
  [/data-ff-svg-draw/i, 'svg-line-draw'], [/data-ff-dock/i, 'macos-dock'], [/ff-window\b/i, 'product-window'],
  [/ff-hero-split/i, 'split-hero'], [/ff-bento-row-2/i, 'vertical-span-bento'], [/data-ff-marquee/i, 'kinetic-marquee'],
];

const CHOREOGRAPHY: Record<ChoreographySignature, { label: string; directive: string }> = {
  'apple-keynote': { label: 'Apple Keynote Studio (Scroll-Scrubbed Scale & Display Restraint)', directive: 'Pure porcelain/OLED canvas with 90-8-2 restraint, [data-ff-scroll-scale], [data-ff-text-scrub], [data-ff-curtain], [data-ff-svg-draw], animateFlipLayout. ZERO generic WebGL blobs, ZERO [data-ff-beam], ZERO marquees!' },
  'editorial-monograph': { label: 'Aesop / Pentagram Editorial Monograph (Curtain Unveils & Archival Calm)', directive: 'Warm archival paper or Swiss grid, 1px hairline dividers, [data-ff-curtain], [data-ff-kinetic-text], [data-ff-parallax], [data-ff-svg-draw]. ZERO 3D canvases, ZERO tilt, ZERO beams!' },
  'linear-precision-craft': { label: 'Linear / Vercel / Raycast Monochrome Craft (Product Window & Spring Micro-Physics)', directive: '95% monochrome graphite/porcelain + 1px hairlines + live operable `.ff-window` workspace, [data-ff-tabs], animateFlipLayout, [data-ff-svg-draw]. ZERO spinning globes or gaudy neon!' },
  'tactile-spring-native': { label: 'Family.co / Rauno / Emil Kowalski Tactile Spring (Dock Wave & Native Fluidity)', directive: 'Concentric radii, `scale(0.96)` spring press (`SPRING_PRESETS.apple`), [data-ff-dock] or bottom tabbar + bottom-sheet drawer, [data-ff-tabs], animateFlipLayout, [data-ff-ticker]. ZERO WebGL!' },
  'bespoke-canvas-story': { label: 'Stripe / Interactive Visual Essay (Bespoke Domain 2D Canvas & Sticky Scrollytelling)', directive: '100% DOMAIN-NATIVE 2D `<canvas>` (DPR<=2, IntersectionObserver pause) or `[data-ff-svg-draw]` diagram + `[data-ff-scroll-story]` + `animateFlipLayout`. ZERO recycled 3D blobs!' },
  'spatial-webgl-sculpt': { label: 'Stripe / Linear / Paper Shaders Spatial Craft (Icing-on-the-Cake 3D)', directive: 'Subtle elevation (锦上添花): prefer `.ff-3d-ambient-bg` (`data-ff-mode="ambient"`) or `.ff-3d-card-accent` (`data-ff-mode="accent"`), reserving `.ff-3d-stage-seamless` ONLY for genuine 3D hero subjects. BAN `[data-ff-beam]`.' },
};

export function collectRecentDesignFingerprints(currentWorkspacePath: string, maxSiblings = 5): DesignFingerprint[] {
  if (!currentWorkspacePath) return [];
  const parentDir = path.dirname(currentWorkspacePath), curName = path.basename(currentWorkspacePath);
  if (!parentDir || !fs.existsSync(parentDir)) return [];
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(parentDir, { withFileTypes: true }); } catch { return []; }

  const cands = entries
    .filter((e) => e.isDirectory() && e.name !== curName && !e.name.startsWith('.'))
    .map((e) => {
      const dir = path.join(parentDir, e.name), p1 = path.join(dir, '.pipeline/design-prototype.html'), p2 = path.join(dir, '.pipeline/design-spec.json');
      try { const mt = fs.existsSync(p1) ? fs.statSync(p1).mtimeMs : fs.existsSync(p2) ? fs.statSync(p2).mtimeMs : 0; return { name: e.name, dir, mt }; } catch { return { name: e.name, dir, mt: 0 }; }
    })
    .filter((c) => c.mt > 0).sort((a, b) => b.mt - a.mt).slice(0, maxSiblings);

  const out: DesignFingerprint[] = [];
  for (const item of cands) {
    let primaryHex: string | null = null, bgHex: string | null = null, accentHex: string | null = null;
    const sp = path.join(item.dir, '.pipeline/design-spec.json'), tk = path.join(item.dir, '.pipeline/design-tokens.css'), pr = path.join(item.dir, '.pipeline/design-prototype.html');
    if (fs.existsSync(sp)) try { const s = JSON.parse(fs.readFileSync(sp, 'utf8')) as { tokens?: { primaryColor?: string; bgColor?: string; accentColor?: string } }; primaryHex = s.tokens?.primaryColor?.toLowerCase() ?? null; bgHex = s.tokens?.bgColor?.toLowerCase() ?? null; accentHex = s.tokens?.accentColor?.toLowerCase() ?? null; } catch { /* ignore */ }
    if ((!primaryHex || !bgHex) && fs.existsSync(tk)) try { const css = fs.readFileSync(tk, 'utf8').slice(0, 8192); primaryHex ??= css.match(/--ff-color-primary\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null; bgHex ??= css.match(/--ff-color-bg\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null; accentHex ??= css.match(/--ff-color-accent\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null; } catch { /* ignore */ }
    let shaderPreset: string | null = null, choreographySignature: ChoreographySignature | null = null, layoutMotifs: string[] = [];
    if (fs.existsSync(pr)) try {
      const html = fs.readFileSync(pr, 'utf8').slice(0, 65536);
      shaderPreset = html.match(/data-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase() ?? (/data-ff-globe\b/i.test(html) ? 'globe' : null);
      choreographySignature = shaderPreset ? 'spatial-webgl-sculpt' : /data-ff-scroll-scale|data-ff-text-scrub/i.test(html) ? 'apple-keynote' : /data-ff-dock\b/i.test(html) ? 'tactile-spring-native' : /data-ff-curtain\b/i.test(html) ? 'editorial-monograph' : /data-ff-scroll-story|data-ff-svg-draw/i.test(html) ? 'bespoke-canvas-story' : /ff-window\b/i.test(html) ? 'linear-precision-craft' : null;
      layoutMotifs = MOTIF_PATTERNS.filter(([re]) => re.test(html)).map(([, tag]) => tag);
    } catch { /* ignore */ }
    const lum = relativeLuminance(bgHex);
    if (primaryHex || bgHex || shaderPreset || choreographySignature || layoutMotifs.length) {
      out.push({ workspaceName: item.name, polarity: lum === null ? 'unknown' : lum < 0.35 ? 'dark' : 'light', primaryHex, bgHex, accentHex, shaderPreset, choreographySignature, layoutMotifs });
    }
  }
  return out;
}

export function formatAntiRepetitionDirective(fps: readonly DesignFingerprint[]): string {
  if (!fps.length) return '';
  const summary = fps.map((fp) => `${fp.workspaceName}(${[fp.polarity !== 'unknown' && fp.polarity, fp.primaryHex && `primary=${fp.primaryHex}`, fp.choreographySignature && `motion=${fp.choreographySignature}`, fp.shaderPreset && `3d=${fp.shaderPreset}`, fp.layoutMotifs.length && `layout=[${fp.layoutMotifs.slice(0, 3).join('+')}]`].filter(Boolean).join(', ')})`).join('; ');
  return `CROSS-PROJECT ANTI-REPETITION MEMORY (Recent projects already used: ${summary}):\n  -> For THIS project, deliberately choose a FRESH polarity/color story, a DISTINCT motion choreography language, and a domain-unique centerpiece!`;
}

function selectChoreography(domain: string, notes: string | null | undefined, familyId: string, isMobile: boolean, tier: string, fps: readonly DesignFingerprint[]): ChoreographySignature {
  const lower = `${domain}\n${notes ?? ''}`.toLowerCase();
  if (/3d|webgl|粒子|地球|globe|shader|流体雕塑|元宇宙|空间计算|虚拟币|web3|crypto|defi|nft|blockchain/i.test(lower)) return 'spatial-webgl-sculpt';
  if (isMobile || familyId === 'playful-tactile-consumer') return 'tactile-spring-native';
  if (/苹果|apple|keynote|cupertino|硬件|数码|耳机|汽车|新能源|相机|手机|发布页|hardware|device|wearable/i.test(lower)) return 'apple-keynote';
  if (/杂志|画册|美学|香氛|咖啡|茶|酒店|建筑|画廊|家居|出版|editorial|aesop|monocle|atelier|luxury/i.test(lower)) return 'editorial-monograph';
  if (familyId === 'linear-spatial-product' || familyId === 'calm-saas-workbench' || familyId === 'swiss-precision-terminal' || tier === 'precision-minimal' || /linear|vercel|raycast|cursor|极简|工作台|saas|看板|工具/i.test(lower)) return 'linear-precision-craft';
  const used = new Set(fps.slice(0, 3).map((f) => f.choreographySignature).filter(Boolean));
  return (['apple-keynote', 'linear-precision-craft', 'bespoke-canvas-story', 'editorial-monograph', 'tactile-spring-native'] as ChoreographySignature[]).find((s) => !used.has(s)) ?? 'apple-keynote';
}

export function compileBespokeDesignBrief(input: BespokeDesignBriefInput): CompiledDesignBrief {
  const domain = `${input.projectName}\n${input.requirement}`;
  const bp = resolveDynamicAestheticBlueprint(domain, input.designNotes);
  const budget = deriveMotionBudgetGuide(domain);
  const recentFingerprints = collectRecentDesignFingerprints(input.workspacePath);
  const usedPrimary = recentFingerprints.map((f) => f.primaryHex).filter((x): x is string => Boolean(x));
  const usedShaders = new Set(recentFingerprints.map((f) => f.shaderPreset).filter((x): x is string => Boolean(x)));
  const inspirationSeed = selectEditorialPalette(domain, input.designNotes, usedPrimary);

  const formFactor = input.terminalFormFactor ?? inferTerminalFormFactor({ requirement: input.requirement });
  const terminalSpec = getTerminalProfileSpec(formFactor), isMobile = isMobileLikeTerminal(formFactor);
  const typeSpec = getTerminalTypographySpec(formFactor);
  const parentDir = input.workspacePath ? path.dirname(input.workspacePath) : '';
  const creativity = clampCreativity(input.designCreativity);
  const dynamicDirection = synthesizeDynamicAestheticDirection({
    projectName: input.projectName, requirement: input.requirement, designNotes: input.designNotes,
    workspacePath: input.workspacePath, isMobileTerminal: isMobile, terminalFormFactor: formFactor, motionBudgetTier: budget.tier,
    designCreativity: creativity,
    ideationOverride: input.ideationCandidate ? {
      polarity: input.ideationCandidate.polarity,
      heroComposition: input.ideationCandidate.heroComposition,
      surfaceArchetype: input.ideationCandidate.surfaceArchetype,
      typographyVoice: input.ideationCandidate.typographyVoice,
      webglPreset: input.ideationCandidate.signatureArtifact.webglPreset,
    } : null,
    siblingWorkspacePaths: recentFingerprints.map((f) => (parentDir ? path.join(parentDir, f.workspaceName) : '')).filter(Boolean),
  });
  const paletteDirective = deriveCreativityPaletteDirective(creativity, dynamicDirection.preferredPolarity);
  const displayFontId = input.ideationCandidate?.displayFontId ?? selectDisplayFontForVoice(dynamicDirection.typographyVoice, creativity, isMobile);
  const ideationLine = input.ideationCandidate ? `   - ${formatIdeationContractForPrompt(input.ideationCandidate, creativity)}` : `   - **Offline Display Font**: \`data-ff-display-font="${displayFontId}"\` on \`<html>\`.`;
  const tasteLine = input.tastePromptBlock ? `   - **${input.tastePromptBlock}**` : '';
  const inspLine = input.inspirationAnchorBlock ? `   - **${input.inspirationAnchorBlock}**` : '';
  const assetsLine = input.generatedAssetPaths?.length ? `   - **Local Studio Assets**: Embed ${input.generatedAssetPaths.map((p) => `\`${p}\``).join(', ')} via \`<img src="${input.generatedAssetPaths[0]}" ...>\` (inlined offline by sandbox).` : '';

  const editorialRecipe = resolveEditorialRecipe(input.requirement, input.designNotes, formFactor);
  const traitSelection = resolveAestheticTraitSelection({
    requirement: input.requirement,
    designNotes: input.designNotes,
    formFactor,
    creativity,
    surfaceArchetype: dynamicDirection.surfaceArchetype,
    heroComposition: dynamicDirection.heroComposition,
  });
  const platformAdapter = traitSelection.platformAdapter;
  const choreographySignature = selectChoreography(domain, input.designNotes, bp.family.id, isMobile, budget.tier, recentFingerprints);
  const choreoSpec = CHOREOGRAPHY[choreographySignature];
  const h3d = selectHarmonious3dPreset({ domainContext: domain, designNotes: input.designNotes, polarity: dynamicDirection.preferredPolarity, typographyVoice: dynamicDirection.typographyVoice, usedShaders });
  const explicitBackdrop3d = /(?:大背景|全屏背景|背景.*3d|3d.*背景|ambient\s*3d|full.?bleed\s*3d|background\s*3d)/i.test(domain);
  const recommendedShader = !platformAdapter.allowWebgl3d
    ? 'none'
    : (choreographySignature !== 'spatial-webgl-sculpt' || bp.recommendedWebglPreset === 'none') && dynamicDirection.motionLevel !== 'spatial-3d' && !explicitBackdrop3d
      ? 'none'
      : (explicitBackdrop3d && !isMobile && dynamicDirection.motionLevel !== 'none')
        ? h3d.preset
        : (input.ideationCandidate?.signatureArtifact.renderer === 'webgl-3d' && input.ideationCandidate.signatureArtifact.webglPreset
            ? input.ideationCandidate.signatureArtifact.webglPreset
            : h3d.preset);
  const paletteObj = {
    bg: input.ideationCandidate?.bgHex ?? inspirationSeed.bg,
    primary: input.ideationCandidate?.primaryHex ?? inspirationSeed.primary,
    accent: input.ideationCandidate?.accentHex ?? inspirationSeed.accent,
  };
  const frozenBrief: FrozenDesignBrief = {
    version: 1,
    frozenAt: new Date().toISOString(),
    projectName: input.projectName,
    formFactor,
    creativity,
    trustTier: traitSelection.trustTier,
    usageMode: traitSelection.usageMode,
    polarity: dynamicDirection.preferredPolarity,
    palette: paletteObj,
    editorialRecipeId: editorialRecipe.id,
    choreographySignature,
    recommendedShader,
    activeTraitIds: traitSelection.activeTraits.map((tr) => tr.id),
    bannedTraitIds: traitSelection.bannedTraitIds,
    zoneDemotion: traitSelection.zoneDemotion,
    firstScreenRule: traitSelection.firstScreenRule,
    motionBudget: {
      maxHeavy3dCanvases: platformAdapter.maxHeavy3dCanvases,
      maxInfiniteLoops: Math.min(platformAdapter.maxInfiniteLoops, traitSelection.usageMode === 'workbench' ? 1 : 3),
      maxEntranceDisplacementPx: platformAdapter.platform === 'desktop' ? 0 : 24,
      workbenchMicroMsMax: platformAdapter.maxTransitionMs,
    },
    generatedAssetPaths: input.generatedAssetPaths ?? [],
    brandDna: {
      polarity: dynamicDirection.preferredPolarity,
      palette: paletteObj,
      editorialRecipeId: editorialRecipe.id,
      activeTraitIds: traitSelection.activeTraits.map((tr) => tr.id),
      firstScreenRule: traitSelection.firstScreenRule,
    },
    platformAdapter,
  };
  if (input.workspacePath && fs.existsSync(input.workspacePath)) {
    try {
      writeFrozenDesignBrief(input.workspacePath, frozenBrief);
    } catch { /* non-fatal on read-only workspace */ }
  }
  const uxFlows = resolveUxFlowBlueprints(input.requirement, formFactor);
  const uxFlowBlock = formatUxFlowContractBlock(uxFlows);
  const antiRep = formatAntiRepetitionDirective(recentFingerprints);
  const spacing = bp.dials.density <= 4 ? 'Spacious Apple/Editorial (section 88–112px, card 28–36px)' : bp.dials.density >= 8 ? 'High-Density Precision (section 24–36px, card 20–24px)' : 'Balanced Studio Showcase (section 64–84px, card 24–30px)';

  const lines = [
    '\nYou are the Lead Creative Art Director & Motion Choreographer (Apple.com / Linear / Stripe / Aesop / Pentagram caliber).',
    'Read `.pipeline/01-prd.md` first. Craft a **100% bespoke, high-taste, domain-authentic, directly operable** visual identity & interactive prototype (NEVER gate first paint behind an unrequested login wall).',
    input.referenceUrlBlock ? `\n0. Live Reference URL Replica DNA (HIGHEST VISUAL PRIORITY):\n${input.referenceUrlBlock}` : '',
    `\n1. BESPOKE ART DIRECTION, TERMINAL (${terminalSpec.shortBadge}) & ANTI-CLICHÉ TASTE LAWS:`,
    `   - **TARGET TERMINAL**: ${terminalSpec.designFormContract}`,
    `   - **EDITORIAL LAYOUT**: \`.${editorialRecipe.cssClass}\` (${editorialRecipe.sourceBenchmarks}) — ${editorialRecipe.gridLaw.slice(0, 68)}.`,
    `   - ${traitSelection.promptBlock}`,
    uxFlowBlock ? `   - **UX FLOWS (REQUIRED)**:\n${uxFlowBlock}` : '',
    `   - ${dynamicDirection.promptBlock}`,
    ideationLine,
    tasteLine,
    inspLine,
    assetsLine,
    `   - **OKLCH Generative Color Physics**: ${paletteDirective}`,
    `   - **Optional Palette Seed** (non-binding, polarity=\`${dynamicDirection.preferredPolarity}\`, WCAG AA >= 4.5): ${inspirationSeed.name} (${inspirationSeed.polarity}; primary=${inspirationSeed.primary}, bg=${inspirationSeed.bg}, accent=${inspirationSeed.accent}). BAN dark-navy+sky-cyan (#38bdf8), indigo/purple (#6366f1/#8b5cf6) gradients, and blur-3xl blobs.`,
    `   - **Mandatory Engine Delegation**: (a) 3D via \`<canvas data-ff-webgl="...">\`, \`<canvas data-ff-scene='{"base":"orbital-sculpture",...}'>\`, or \`<canvas data-ff-globe>\` (NO raw \`createShader\`/\`shaderSource\`); (b) 2D via \`<canvas>\` (\`DPR<=2\`) or \`<svg data-ff-svg-draw>\`; (c) Icons via \`<i data-ff-icon="...">\`/inline \`<svg>\`; (d) Reveals via \`[data-ff-curtain]\`/\`[data-ff-reveal]\`. Refs: ${DESIGN_INSPIRATION_BENCHMARKS.map((b) => b.source).join(' · ')}.`,
    antiRep ? `   - ${antiRep}` : '',
    `\n2. CHOREOGRAPHY SIGNATURE — ${choreoSpec.label} (Variance=${bp.dials.variance}/10 | Motion=${bp.dials.motion}/10 | Density=${bp.dials.density}/10 -> ${spacing}):`,
    `   - **Directive**: ${choreoSpec.directive}`,
    recommendedShader === 'none'
      ? dynamicDirection.spatial3dModality === 'css-3d-depth'
        ? '   - **ANTI-CLICHÉ 3D GUARD (CSS Depth Only)**: ZERO `<canvas data-ff-webgl>`/`<canvas data-ff-globe>`. Optionally use `[data-ff-3d-stage]` on `.ff-window` or `[data-ff-3d-card]`.'
        : '   - **ANTI-CLICHÉ 3D GUARD**: ZERO `<canvas data-ff-webgl>`/`<canvas data-ff-globe>`. Use Apple/Editorial/Linear choreography + domain SVG/2D craft.'
      : `   - **Purposeful 3D (\`${h3d.modality}\`, max 1 WebGL/page, NEVER getContext()/[data-ff-beam]!)**: \`${recommendedShader === 'globe' ? '<canvas data-ff-globe>' : `<canvas data-ff-webgl="${recommendedShader}" data-ff-material="glass|titanium|ceramic|wireframe" data-ff-speed="1" data-ff-density="1">`}\` (options: ${h3d.shortlist.join('|')}). ${h3d.placementGuide}`,
    '   - **Motion & Spatial Primitives**: [data-ff-3d-stage], [data-ff-3d-card], .ff-3d-ambient-bg, .ff-3d-card-accent, .ff-3d-stage-seamless, [data-ff-scroll-scale], [data-ff-scroll-explode], [data-ff-scroll-reveal], [data-ff-text-scrub], [data-ff-curtain], [data-ff-svg-draw], [data-ff-odometer], [data-ff-pill-tabs], [data-ff-spring-sheet], [data-ff-dock], [data-ff-scroll-story], [data-ff-kinetic-text], [data-ff-blur-in], [data-ff-line-mask], [data-ff-hover-preview], [data-ff-card-stack], [data-ff-chapter-stage], [data-ff-state-svg], [data-ff-tabs], [data-ff-stagger-group], [data-ff-ticker], [data-ff-scroll-progress], animateFlipLayout(), SPRING_PRESETS.apple, .ff-window, .ff-bento, .ff-blueprint-grid, .ff-pressable.',
    input.usesBuiltinUiKit
      ? `   - UI & 78-Icon Kit (${input.uiLibraryName} + ${input.cssLibraryShortName}): .ff-btn/.ff-btn-primary/.ff-btn-outline/.ff-btn-ghost, .ff-card, .ff-badge, .ff-input, .ff-table-wrap+.ff-table, .ff-kpi, .ff-kbd, .ff-icon-box, .ff-stack/.ff-row/.ff-between/.ff-grid-2/.ff-grid-3; icons \`<i data-ff-icon="shield-check"></i>\`; [data-ff-cmdk], [data-ff-copy], [data-ff-accordion], [data-ff-modal-open]/[data-ff-drawer-open]/[data-ff-close], ForgeFlowUI.toast()/.el(). Patterns: ${bp.matchedInteractionPatterns.map((p) => p.name).join(' | ')}.`
      : `   - UI & CSS Mode (${input.uiLibraryName} + ${input.cssLibraryName}): Built-in UI kit opted out — follow ${input.cssLibraryShortName} with crisp inline SVGs, without referencing /ui-kit.css. Patterns: ${bp.matchedInteractionPatterns.map((p) => p.name).join(' | ')}.`,
    isMobile
      ? `\n3. NON-NEGOTIABLE MOBILE / ${formFactor === 'miniprogram' ? 'MINI-PROGRAM' : 'APP'} SHELL LAWS (390×844 TOUCH CDP AUTO-GATED):`
      : formFactor === 'desktop'
        ? '\n3. NON-NEGOTIABLE NATIVE DESKTOP CLIENT SHELL LAWS (1024×680 – WIDESCREEN, LINEAR / RAYCAST CALIBER):'
        : '\n3. NON-NEGOTIABLE LAYER, ANTI-CLIPPING & P0 LAWS (Desktop 1280px + Mobile 390px CDP auto-gated):',
    '   - NON-MASKING & ZERO-BOILERPLATE: Canvases never overlap H1/text/buttons; no `mask-image` on `<body>`/`<main>`/`<section>`; no `i[data-ff-icon]::after` boxes; update `<span class="btn-label">.textContent` on loading buttons.',
    '   - ANTI-CLIPPING: No negative-offset absolute badges over text/KPIs. Use `[data-ff-3d-stage]` on HTML containers. Keep `<div data-ff-scroll-progress aria-hidden="true"></div>` `<= 2px` tall.',
    isMobile
      ? `   - MOBILE SHELL: Centered \`max-width: 393px; min-height: 100dvh; margin: 0 auto;\` (12–16px gutter/card padding)${formFactor === 'miniprogram' ? ', reserve 87×32px WeChat capsule (\`padding-right: 104px\` nav clearance), 3-step short task path, ZERO WebGL/3D, ZERO hover-only effects' : ', Safe Area clearance (no fake OS status bar/Island/home bar), Haptics in native S4 source (`expo-haptics` / `.sensoryFeedback` / `HapticFeedback.lightImpact()`), ZERO web scroll parallax'}. Use \`--ff-font-sans/numeric\` & \`--ff-text-*\` tokens: H1 \`${typeSpec.auditBounds.h1MinPx}–${typeSpec.auditBounds.h1MaxPx}px\`, H2 \`<= ${typeSpec.auditBounds.h2MaxPx}px\`, body \`${typeSpec.auditBounds.bodyMinPx}–${typeSpec.auditBounds.bodyMaxPx}px\`, input \`>= ${typeSpec.auditBounds.inputMinPx}px\`${typeSpec.auditBounds.inputMinPx >= 16 ? ' (no iOS zoom)' : ''}. 1–2 col Bento, flush-bottom TabBar (\`position: fixed; bottom: 0\` or flex column \`margin-top: auto\`, never floating mid-screen), \`[data-ff-spring-sheet]\` drawers, \`>= 44px\` touch targets. Guest-browsable first screen, privacy checkbox unchecked, account deletion if auth exists, \`100dvh\` (never \`100vh\`), \`-webkit-tap-highlight-color: transparent\`, \`user-select: none\` on controls. Zero external fonts; never desktop navbar/sidebar/Hero.`
      : formFactor === 'desktop'
        ? `   - DESKTOP SHELL (NATIVE PRECISION, ZERO WRAPPED-WEB FEEL): Immersive titlebar + collapsible sidebar + multi-pane 1px hairline workspace scaling smoothly from \`1024×680\` to widescreen without horizontal overflow. Dense precision typography: H1 \`20–36px\`, body \`13.5px\`, \`tabular-nums\`. Keyboard-first UX: include \`[data-ff-cmdk]\` (\`⌘K\` Command Palette), \`.ff-kbd\` shortcut badges, and right-click/popover context menu. \`<= 150ms\` instant CSS micro-interactions ONLY — ZERO marketing Hero bloat, ZERO scroll parallax (\`[data-ff-scroll-scale/story/curtain]\`), ZERO entrance displacement animations. ALWAYS declare matching \`color-scheme: dark|light\` and \`accent-color: var(--ff-color-primary)\` on \`:root\`.`
        : `   - GEOMETRY & NATIVE CONTROL THEME PARITY: Consume semantic typography tokens (\`--ff-font-sans\`, \`--ff-font-numeric\`, \`--ff-text-h1/h2/body/input/caption\`), keep H1 within \`${formFactor === 'web' && creativity >= 66 ? '28–96px' : `${typeSpec.auditBounds.h1MinPx}–${typeSpec.auditBounds.h1MaxPx}px`}\` (\`text-wrap: balance\`, CJK \`letter-spacing >= -0.02em\`), H2 \`<= ${typeSpec.auditBounds.h2MaxPx}px\`, Body \`${typeSpec.auditBounds.bodyMinPx}–${typeSpec.auditBounds.bodyMaxPx}px\`, hero above 800px fold, card padding \`>= 20px\`, section gap \`>= 48px\`, \`min-width: 0\` on flex/grid text, \`white-space: nowrap\` on KPIs, ZERO external Google Fonts / \`@import\` font URLs.${formFactor === 'web' && creativity >= 66 ? ' AVANT-GARDE STRUCTURE: Break the 9-section SaaS checklist into 3–5 dramatic acts (full-bleed stage + centerpiece + asymmetric rhythm); apply `var(--ff-font-display)` on oversized English landmark words/numerals paired with CJK H1.' : ''} ALWAYS declare matching \`color-scheme: dark|light\` and \`accent-color: var(--ff-color-primary)\` on \`:root\`, and style \`<select>\` / \`<option>\` / \`<input>\` with surface/text tokens (using \`.ff-select\` / \`.ff-input\`). NEVER render a top debug state-switcher bar (\`.devbar\`).`,
    '   - 120fps & CSP Security (P0): GPU `transform`/`opacity` ONLY (`DPR <= 2`, IntersectionObserver pause). NEVER `<meta http-equiv="Content-Security-Policy">`; ZERO `onclick=`, ZERO `innerHTML`, explicit `catch (err)`.',
    '\n4. OUTPUT THREE FILES: `DESIGN.md` (concise `<= 120` lines), `.pipeline/design-tokens.css` (complete `:root` tokens), and `.pipeline/design-prototype.html` (crisp, self-contained operable HTML+CSS+JS demo, target `~450–850` lines with zero redundant boilerplate or external CDN links so it completes in a single pass without truncation).',
    input.visualCritique ? `\n5. VLM Art-Director Screenshot Critique on Your Previous Draft (MUST fix & elevate):\n${input.visualCritique}` : '',
  ].filter(Boolean);

  return { promptBlock: lines.join('\n'), inspirationSeed, recentFingerprints, recommendedShader, choreographySignature, dynamicDirection, editorialRecipe, traitSelection, frozenBrief, uxFlows, dials: bp.dials };
}
