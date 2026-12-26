import fs from 'node:fs';
import path from 'node:path';
import { resolveDynamicAestheticBlueprint } from './aesthetic-taxonomy.js';
import { DESIGN_INSPIRATION_BENCHMARKS, selectEditorialPalette, type EditorialColorStory } from './design-exemplars.js';
import { deriveMotionBudgetGuide } from './design-system.js';
import { getTerminalProfileSpec, inferTerminalFormFactor, isMobileLikeTerminal, type TerminalFormFactor } from './profiles/terminal-standards.js';
import { getTerminalTypographySpec } from './profiles/terminal-typography.js';
import { deriveCreativityPaletteDirective, clampCreativity, hexToOklch, oklchToHex } from './design/color-harmony.js';
import { formatIdeationContractForPrompt, type IdeationCandidate } from './design/ideation-sampler.js';
import { selectDisplayFontForVoice } from './profiles/kits/display-fonts.js';
import { computeContrastRatio, hexToHueSaturation, hueDistanceDeg, relativeLuminance, selectHarmonious3dPreset, synthesizeDynamicAestheticDirection, type SynthesizedAestheticDirection } from './design/aesthetic-director.js';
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
    let briefPolarity: 'dark' | 'light' | null = null;
    const sp = path.join(item.dir, '.pipeline/design-spec.json'),
      tk = path.join(item.dir, '.pipeline/design-tokens.css'),
      bpJson = path.join(item.dir, '.pipeline/design-brief.json'),
      pr = path.join(item.dir, '.pipeline/design-prototype.html');
    if (fs.existsSync(tk)) try {
      const css = fs.readFileSync(tk, 'utf8').slice(0, 8192);
      primaryHex ??= css.match(/(?:--ff-(?:color-)?(?:primary|brand)|--brand|\baccent-color)\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
      bgHex ??= css.match(/(?:--ff-(?:color-)?(?:bg|canvas|porcelain)|--ff-surface-1|--bg)\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
      accentHex ??= css.match(/--ff-(?:color-)?accent\s*:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase() ?? null;
    } catch { /* ignore */ }
    if ((!primaryHex || !bgHex || !accentHex) && fs.existsSync(sp)) try {
      const s = JSON.parse(fs.readFileSync(sp, 'utf8')) as {
        tokens?: { primaryColor?: string; backgroundColor?: string; bgColor?: string; accentColor?: string };
      };
      primaryHex ??= s.tokens?.primaryColor?.toLowerCase() ?? null;
      bgHex ??= (s.tokens?.backgroundColor ?? s.tokens?.bgColor)?.toLowerCase() ?? null;
      accentHex ??= s.tokens?.accentColor?.toLowerCase() ?? null;
    } catch { /* ignore */ }
    if ((!primaryHex || !bgHex || !accentHex) && fs.existsSync(bpJson)) try {
      const b = JSON.parse(fs.readFileSync(bpJson, 'utf8')) as {
        polarity?: 'dark' | 'light';
        palette?: { primary?: string; bg?: string; accent?: string };
      };
      primaryHex ??= b.palette?.primary?.toLowerCase() ?? null;
      bgHex ??= b.palette?.bg?.toLowerCase() ?? null;
      accentHex ??= b.palette?.accent?.toLowerCase() ?? null;
      if (b.polarity === 'dark' || b.polarity === 'light') briefPolarity = b.polarity;
    } catch { /* ignore */ }
    let shaderPreset: string | null = null, choreographySignature: ChoreographySignature | null = null, layoutMotifs: string[] = [];
    if (fs.existsSync(pr)) try {
      const html = fs.readFileSync(pr, 'utf8').slice(0, 65536);
      shaderPreset = html.match(/data-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase() ?? (/data-ff-globe\b/i.test(html) ? 'globe' : null);
      choreographySignature = shaderPreset ? 'spatial-webgl-sculpt' : /data-ff-scroll-scale|data-ff-text-scrub/i.test(html) ? 'apple-keynote' : /data-ff-dock\b/i.test(html) ? 'tactile-spring-native' : /data-ff-curtain\b/i.test(html) ? 'editorial-monograph' : /data-ff-scroll-story|data-ff-svg-draw/i.test(html) ? 'bespoke-canvas-story' : /ff-window\b/i.test(html) ? 'linear-precision-craft' : null;
      layoutMotifs = MOTIF_PATTERNS.filter(([re]) => re.test(html)).map(([, tag]) => tag);
    } catch { /* ignore */ }
    const lum = relativeLuminance(bgHex);
    const resolvedPol: 'dark' | 'light' | 'unknown' = lum !== null ? (lum < 0.35 ? 'dark' : 'light') : (briefPolarity ?? 'unknown');
    if (primaryHex || bgHex || shaderPreset || choreographySignature || layoutMotifs.length || briefPolarity) {
      out.push({ workspaceName: item.name, polarity: resolvedPol, primaryHex, bgHex, accentHex, shaderPreset, choreographySignature, layoutMotifs });
    }
  }
  return out;
}

export function formatAntiRepetitionDirective(fps: readonly DesignFingerprint[]): string {
  if (!fps.length) return '';
  const summary = fps.map((fp) => `${fp.workspaceName}(${[fp.polarity !== 'unknown' && fp.polarity, fp.primaryHex && `p=${fp.primaryHex}`, fp.choreographySignature && `m=${fp.choreographySignature}`, fp.shaderPreset && `3d=${fp.shaderPreset}`, fp.layoutMotifs.length && `[${fp.layoutMotifs.slice(0, 3).join('+')}]`].filter(Boolean).join(',')})`).join('; ');
  return `CROSS-PROJECT ANTI-REPETITION MEMORY (${summary}): pick a FRESH palette, motion language, and centerpiece.`;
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

function decollidePaletteAgainstRecentHues(
  palette: { bg: string; primary: string; accent: string },
  polarity: 'dark' | 'light',
  recentSrgbHues: readonly number[],
  minSpreadDeg: number,
): { bg: string; primary: string; accent: string; rotated: boolean } {
  if (!recentSrgbHues.length) return { ...palette, rotated: false };
  const curHs = hexToHueSaturation(palette.primary);
  if (curHs && curHs.sat >= 0.12 && recentSrgbHues.every((h) => hueDistanceDeg(curHs.hue, h) >= minSpreadDeg)) {
    return { ...palette, rotated: false };
  }
  const baseOk = hexToOklch(palette.primary) ?? { l: polarity === 'light' ? 0.48 : 0.74, c: 0.14, h: 240 };
  const baseChroma = Math.max(0.12, Math.min(0.18, baseOk.c || 0.14));
  let bestHex = palette.primary;
  let bestOkHue = baseOk.h;
  let bestMinDist = -1;
  for (let step = 1; step <= 16; step++) {
    const candOkHue = (baseOk.h + step * 137.508) % 360;
    let l = polarity === 'light' ? 0.47 : 0.75;
    let candHex = oklchToHex(l, baseChroma, candOkHue);
    const btnText = polarity === 'light' ? '#ffffff' : '#090b10';
    for (let adjust = 0; adjust < 8; adjust++) {
      const ratio = computeContrastRatio(candHex, btnText) ?? 0;
      if (ratio >= 4.6) break;
      l = polarity === 'light' ? Math.max(0.32, l - 0.03) : Math.min(0.86, l + 0.03);
      candHex = oklchToHex(l, baseChroma, candOkHue);
    }
    const hs = hexToHueSaturation(candHex);
    if (!hs) continue;
    const minDist = Math.min(...recentSrgbHues.map((rh) => hueDistanceDeg(hs.hue, rh)));
    if (minDist > bestMinDist) {
      bestMinDist = minDist;
      bestHex = candHex;
      bestOkHue = candOkHue;
      if (minDist >= minSpreadDeg + 8) break;
    }
  }
  const accentOkHue = (bestOkHue + 46) % 360;
  const accentHex = oklchToHex(polarity === 'light' ? 0.48 : 0.77, Math.max(0.1, baseChroma * 0.88), accentOkHue);
  const bgHex = polarity === 'light' ? oklchToHex(0.976, 0.006, bestOkHue) : oklchToHex(0.148, 0.011, bestOkHue);
  return { bg: bgHex, primary: bestHex, accent: accentHex, rotated: true };
}

export function compileBespokeDesignBrief(input: BespokeDesignBriefInput): CompiledDesignBrief {
  const domain = `${input.projectName}\n${input.requirement}`;
  const bp = resolveDynamicAestheticBlueprint(domain, input.designNotes);
  const budget = deriveMotionBudgetGuide(domain);
  const recentFingerprints = collectRecentDesignFingerprints(input.workspacePath);
  const usedPrimary = recentFingerprints.map((f) => f.primaryHex).filter((x): x is string => Boolean(x));
  const usedShaders = new Set(recentFingerprints.map((f) => f.shaderPreset).filter((x): x is string => Boolean(x)));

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
  const inspirationSeed = selectEditorialPalette(domain, input.designNotes, usedPrimary, {
    preferredPolarity: dynamicDirection.preferredPolarity,
    creativity,
    workspaceSeed: input.workspacePath ? path.basename(input.workspacePath) : undefined,
  });
  const recentSrgbHues = usedPrimary
    .map((hex) => hexToHueSaturation(hex))
    .filter((hs): hs is { hue: number; sat: number } => Boolean(hs && hs.sat >= 0.12))
    .map((hs) => hs.hue);
  const candidateMatchesPolarity = input.ideationCandidate?.polarity === dynamicDirection.preferredPolarity;
  const rawPalette = candidateMatchesPolarity && input.ideationCandidate
    ? { bg: input.ideationCandidate.bgHex, primary: input.ideationCandidate.primaryHex, accent: input.ideationCandidate.accentHex }
    : { bg: inspirationSeed.bg, primary: inspirationSeed.primary, accent: inspirationSeed.accent };
  const minSpread = creativity >= 66 ? 62 : 42;
  const decollided = !dynamicDirection.constraints.explicitHex
    ? decollidePaletteAgainstRecentHues(rawPalette, dynamicDirection.preferredPolarity, recentSrgbHues, minSpread)
    : { ...rawPalette, rotated: false };
  const paletteObj = { bg: decollided.bg, primary: decollided.primary, accent: decollided.accent };
  const effectiveCandidate = input.ideationCandidate
    ? { ...input.ideationCandidate, polarity: dynamicDirection.preferredPolarity, bgHex: paletteObj.bg, primaryHex: paletteObj.primary, accentHex: paletteObj.accent }
    : null;
  const paletteSeedLabel = effectiveCandidate
    ? `${effectiveCandidate.title} (${decollided.rotated ? 'OKLCH De-Collided Bespoke Harmony' : 'Bespoke Ideation Harmony'})`
    : inspirationSeed.name;
  const paletteDirective = deriveCreativityPaletteDirective(creativity, dynamicDirection.preferredPolarity);
  const displayFontId = effectiveCandidate?.displayFontId ?? selectDisplayFontForVoice(dynamicDirection.typographyVoice, creativity, isMobile);
  const ideationLine = effectiveCandidate ? `   - ${formatIdeationContractForPrompt(effectiveCandidate, creativity)}` : `   - **Offline Display Font**: \`data-ff-display-font="${displayFontId}"\` on \`<html>\`.`;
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
    '\nYou are the Lead Creative Art Director & Motion Choreographer (Apple / Linear / Stripe / Aesop caliber).',
    'Read `.pipeline/01-prd.md` first. Build a **bespoke, high-taste, domain-authentic, directly operable** prototype (no unrequested login wall).',
    input.referenceUrlBlock ? `\n0. Live Reference URL Replica DNA (HIGHEST VISUAL PRIORITY):\n${input.referenceUrlBlock}` : '',
    `\n1. BESPOKE ART DIRECTION, TERMINAL (${terminalSpec.shortBadge}) & TASTE LAWS:`,
    `   - **TARGET TERMINAL**: ${terminalSpec.designFormContract}`,
    `   - **EDITORIAL LAYOUT**: \`.${editorialRecipe.cssClass}\` (${editorialRecipe.sourceBenchmarks}) — ${editorialRecipe.gridLaw.slice(0, 68)}.`,
    `   - ${traitSelection.promptBlock}`,
    uxFlowBlock ? `   - **UX FLOWS (REQUIRED)**:\n${uxFlowBlock}` : '',
    `   - ${dynamicDirection.promptBlock}`,
    ideationLine,
    tasteLine,
    inspLine,
    assetsLine,
    `   - **OKLCH Color Physics**: ${paletteDirective}`,
    `   - **Palette Seed** (\`${dynamicDirection.preferredPolarity}\`, AA>=4.5): ${paletteSeedLabel} (\`${paletteObj.primary}\`/\`${paletteObj.bg}\`/\`${paletteObj.accent}\` -> bind \`--ff-color-primary/bg/accent\`). BAN #38bdf8, #6366f1/#8b5cf6, blur-3xl.`,
    `   - **Mandatory Engine Delegation**: 3D \`<canvas data-ff-webgl>\`/\`<canvas data-ff-scene>\`/\`<canvas data-ff-globe>\` (NO raw shaders); 2D \`<canvas>\`(\`DPR<=2\`)/\`<svg data-ff-svg-draw>\`; Icons \`<i data-ff-icon>\`/inline \`<svg>\`; Reveals \`[data-ff-curtain]\`/\`[data-ff-reveal]\`. Refs: ${DESIGN_INSPIRATION_BENCHMARKS.map((b) => b.source).join('·')}.`,
    antiRep ? `   - ${antiRep}` : '',
    `\n2. CHOREOGRAPHY — ${choreoSpec.label} (V=${bp.dials.variance} M=${bp.dials.motion} D=${bp.dials.density} -> ${spacing}):`,
    `   - **Directive**: ${choreoSpec.directive}`,
    recommendedShader === 'none'
      ? dynamicDirection.spatial3dModality === 'css-3d-depth'
        ? '   - **ANTI-CLICHÉ 3D GUARD (CSS Depth)**: ZERO `<canvas data-ff-webgl>`/`data-ff-globe`. Optionally `[data-ff-3d-stage]`/`[data-ff-3d-card]`.'
        : '   - **ANTI-CLICHÉ 3D GUARD**: ZERO `<canvas data-ff-webgl>`/`data-ff-globe`. Use SVG/2D craft.'
      : `   - **3D (\`${h3d.modality}\`, max 1 WebGL, NO getContext()/[data-ff-beam])**: \`${recommendedShader === 'globe' ? '<canvas data-ff-globe>' : `<canvas data-ff-webgl="${recommendedShader}" data-ff-material="glass|titanium|ceramic|wireframe">`}\` (${h3d.shortlist.join('|')}). ${h3d.placementGuide}`,
    '   - **Primitives**: [data-ff-3d-stage], [data-ff-3d-card], .ff-3d-ambient-bg, .ff-3d-card-accent, .ff-3d-stage-seamless, [data-ff-scroll-scale], [data-ff-scroll-story], [data-ff-text-scrub], [data-ff-curtain], [data-ff-svg-draw], [data-ff-odometer], [data-ff-pill-tabs], [data-ff-spring-sheet], [data-ff-dock], [data-ff-kinetic-text], [data-ff-line-mask], [data-ff-hover-preview], [data-ff-tabs], [data-ff-stagger-group], [data-ff-ticker], [data-ff-scroll-progress], animateFlipLayout(), .ff-window, .ff-bento, .ff-pressable.',
    input.usesBuiltinUiKit
      ? `   - UI Kit (${input.uiLibraryName}+${input.cssLibraryShortName}): .ff-btn*, .ff-card, .ff-badge, .ff-input, .ff-table, .ff-kpi, .ff-kbd, .ff-icon-box, .ff-stack/.ff-row/.ff-grid-2/3; \`<i data-ff-icon>\`; [data-ff-cmdk], [data-ff-copy], [data-ff-modal-open]/[data-ff-drawer-open], ForgeFlowUI.toast(). Patterns: ${bp.matchedInteractionPatterns.map((p) => p.name).join(' | ')}.`
      : `   - UI (${input.uiLibraryName}+${input.cssLibraryName}): No built-in kit; use inline SVGs, no /ui-kit.css. Patterns: ${bp.matchedInteractionPatterns.map((p) => p.name).join(' | ')}.`,
    isMobile
      ? `\n3. MOBILE/${formFactor === 'miniprogram' ? 'MINI-PROGRAM' : 'APP'} SHELL LAWS (390×844):`
      : formFactor === 'desktop'
        ? '\n3. DESKTOP CLIENT SHELL LAWS (1024×680+):'
        : '\n3. LAYER, ANTI-CLIPPING & P0 LAWS (1280px + 390px):',
    '   - NON-MASKING & ZERO-BOILERPLATE: Canvases never overlap text/buttons; no `mask-image` on containers; no `i[data-ff-icon]::after` boxes; update `<span class="btn-label">.textContent`. No negative-offset badges over KPIs. `<div data-ff-scroll-progress>` `<= 2px`.',
    isMobile
      ? `   - MOBILE: \`max-width: 393px; min-height: 100dvh; margin: 0 auto;\` (12–16px pad)${formFactor === 'miniprogram' ? ', reserve 87×32px capsule (`padding-right: 104px`), 3-step path, ZERO WebGL/hover' : ', Safe Area, Haptics in S4 source, ZERO scroll parallax'}. H1 \`${typeSpec.auditBounds.h1MinPx}–${typeSpec.auditBounds.h1MaxPx}px\`, H2 \`<=${typeSpec.auditBounds.h2MaxPx}px\`, body \`${typeSpec.auditBounds.bodyMinPx}–${typeSpec.auditBounds.bodyMaxPx}px\`, input \`>=${typeSpec.auditBounds.inputMinPx}px\`. 1–2 col Bento, flush-bottom TabBar, \`[data-ff-spring-sheet]\`, \`>=44px\` targets, guest-browsable, \`100dvh\`, no external fonts.`
      : formFactor === 'desktop'
        ? `   - DESKTOP SHELL: Immersive titlebar + collapsible sidebar + multi-pane 1px hairline workspace (\`1024×680+\`, no overflow). H1 \`20–36px\`, body \`13.5px\`, \`tabular-nums\`. Keyboard-first: \`[data-ff-cmdk]\` (\`⌘K\`), \`.ff-kbd\`, context menu. \`<= 150ms\` CSS micro-interactions ONLY — ZERO Hero bloat, scroll parallax, or entrance anim. Set \`color-scheme\` & \`accent-color\` on \`:root\`.`
        : `   - GEOMETRY: \`--ff-font-sans/numeric\`, H1 \`${formFactor === 'web' && creativity >= 66 ? '28–96px' : `${typeSpec.auditBounds.h1MinPx}–${typeSpec.auditBounds.h1MaxPx}px`}\` (CJK \`ls>=-0.02em\`), H2 \`<=${typeSpec.auditBounds.h2MaxPx}px\`, body \`${typeSpec.auditBounds.bodyMinPx}–${typeSpec.auditBounds.bodyMaxPx}px\`, hero above 800px fold, card pad \`>=20px\`, gap \`>=48px\`, \`min-width:0\`, KPI \`nowrap\`, no external fonts.${formFactor === 'web' && creativity >= 66 ? ' Break SaaS template into 3–5 asymmetric acts with `var(--ff-font-display)` landmarks.' : ''} Set \`color-scheme\` & \`accent-color\` on \`:root\`; style controls via \`.ff-select\`/\`.ff-input\`. No \`.devbar\`.`,
    '   - 120fps & CSP (P0): `transform`/`opacity` ONLY (`DPR<=2`, IntersectionObserver pause). NO CSP meta, `onclick=`, or `innerHTML`.',
    '\n4. OUTPUT: `DESIGN.md` (`<=50` lines), `.pipeline/design-tokens.css` (`<=80` lines, `:root` CSS vars ONLY — NO component/layout CSS), `.pipeline/design-prototype.html` (`24–38 KB`, `~320–480` normal multi-line lines, ZERO 500-char minified lines; static screens/tabs/cards/sheets in declarative HTML inside `<body>`, lean `<=8 KB` `<script>`, self-contained, zero CDN; keep thinking concise and emit files directly).',
    input.visualCritique ? `\n5. VLM Critique to Fix:\n${input.visualCritique}` : '',
  ].filter(Boolean);

  return { promptBlock: lines.join('\n'), inspirationSeed, recentFingerprints, recommendedShader, choreographySignature, dynamicDirection, editorialRecipe, traitSelection, frozenBrief, uxFlows, dials: bp.dials };
}
