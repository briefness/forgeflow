import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileBespokeDesignBrief } from '../src/core/design-brief.js';
import { auditCssColorDiscipline, evaluateTokenColorHarmony } from '../src/core/design/color-harmony.js';
import type { IdeationCandidate } from '../src/core/design/ideation-sampler.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import {
  AESTHETIC_TRAITS,
  DESIGN_BRIEF_JSON_REL,
  readFrozenDesignBrief,
  resolveAestheticTraitSelection,
  writeFrozenDesignBrief,
} from '../src/core/design/trait-pool.js';
import { buildColorAlignedImagePrompt, shouldGenerateBespokeImages } from '../src/core/design/visual-asset-generator.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeCandidate(overrides: Partial<IdeationCandidate> = {}): IdeationCandidate {
  return {
    id: 'c1',
    title: 'Archival Linen Studio',
    typicalityProb: 0.14,
    physicalMetaphor: 'Unbleached linen folio with warm brass registration ticks',
    polarity: 'light',
    primaryHueDeg: 28,
    primaryHex: '#9a3412',
    bgHex: '#f6f3ee',
    accentHex: '#b45309',
    heroComposition: 'editorial-asymmetric-spread',
    surfaceArchetype: 'archival-framed',
    typographyVoice: 'editorial-serif-display',
    displayFontId: 'instrument-serif',
    signatureArtifact: {
      name: 'Flavor Compass',
      interactionModel: 'Drag polar axis to filter single-origin roasts',
      renderer: 'svg-craft',
    },
    rationale: 'Domain-authentic editorial craft.',
    ...overrides,
  };
}

describe('Aesthetic Control System (Trait Pool, Frozen Brief, Color/Motion/Scrim/Copy Gates)', () => {
  it('enforces 2-3 trait quota and mutual-exclusion matrix across trust tiers and usage modes', () => {
    const scenarios = [
      { requirement: '做一个银行企业网银清算台', creativity: 50, surfaceArchetype: 'hairline-flat' },
      { requirement: '做一个医疗门诊预约管理系统', creativity: 80, surfaceArchetype: 'optical-soft-shadow' },
      { requirement: '做一个时尚买手店品牌官网', creativity: 85, surfaceArchetype: 'hairline-flat', heroComposition: 'swiss-indexed-grid' },
      { requirement: '做一个内部 ERP 审批后台表格', creativity: 90, surfaceArchetype: 'tactile-elevated' },
      { requirement: '做一个独立咖啡馆宣传落地页', creativity: 75, surfaceArchetype: 'archival-framed' },
    ];

    const byId = new Map(AESTHETIC_TRAITS.map((t) => [t.id, t]));
    for (const sc of scenarios) {
      const sel = resolveAestheticTraitSelection(sc);
      expect(sel.activeTraits.length).toBeGreaterThanOrEqual(2);
      expect(sel.activeTraits.length).toBeLessThanOrEqual(3);
      const ids = new Set(sel.activeTraits.map((t) => t.id));
      for (const trait of sel.activeTraits) {
        for (const ex of trait.excludes) {
          expect(ids.has(ex)).toBe(false);
        }
        expect(sel.bannedTraitIds).not.toContain(trait.id);
      }
      if (ids.has('architectural-crosshairs')) {
        expect(ids.has('ambient-tinted-shadow')).toBe(false);
      }
      // Validate mutual exclusion consistency
      for (const id of ids) {
        const spec = byId.get(id)!;
        for (const other of ids) {
          if (other !== id) expect(spec.excludes).not.toContain(other);
        }
      }
    }

    const fin = resolveAestheticTraitSelection({ requirement: '做一个金融对账工作台', creativity: 95 });
    expect(fin.trustTier).toBe('high-trust');
    expect(fin.usageMode).toBe('workbench');
    expect(fin.bannedTraitIds).toContain('editorial-asymmetry');
    expect(fin.bannedTraitIds).toContain('svg-micro-noise');
    expect(fin.bannedTraitIds).toContain('icon-demotion-glyphs');

    const fashion = resolveAestheticTraitSelection({ requirement: '做一个时尚画廊官网', creativity: 88, surfaceArchetype: 'hairline-flat', heroComposition: 'swiss-indexed-grid' });
    expect(fashion.trustTier).toBe('expressive');
    expect(fashion.usageMode).toBe('showcase');
    expect(fashion.activeTraits.length).toBe(3);
  });

  it('writes and reads frozen .pipeline/design-brief.json from compileBespokeDesignBrief', () => {
    const ws = makeTempDir('ff-frozen-brief-');
    const compiled = compileBespokeDesignBrief({
      projectName: 'Kanso Roasters',
      requirement: '做一个精品手冲咖啡品牌官网',
      workspacePath: ws,
      designCreativity: 78,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Tokens',
      cssLibraryShortName: 'Tokens',
    });

    expect(fs.existsSync(path.join(ws, DESIGN_BRIEF_JSON_REL))).toBe(true);
    const loaded = readFrozenDesignBrief(ws);
    expect(loaded).not.toBeNull();
    expect(loaded!.version).toBe(1);
    expect(loaded!.activeTraitIds).toEqual(compiled.frozenBrief.activeTraitIds);
    expect(loaded!.motionBudget.maxHeavy3dCanvases).toBe(1);
    expect(compiled.promptBlock).toContain('ATOMIC TRAIT QUOTA');
    expect(compiled.promptBlock).toContain('ZONE DEMOTION');
    expect(compiled.promptBlock).toContain('3-Second Rule');

    // Manual round-trip
    writeFrozenDesignBrief(ws, { ...loaded!, projectName: 'Updated' });
    expect(readFrozenDesignBrief(ws)?.projectName).toBe('Updated');
  });

  it('catches dead black, flat pure white, multi-hue gradients, multi-accent chaos, and token bypass', () => {
    expect(evaluateTokenColorHarmony({ bg: '#000000', text: '#e5e7eb' }).join('\n')).toContain('COLOR_DEAD_BLACK_CANVAS');
    expect(evaluateTokenColorHarmony({ bg: '#ffffff', surface: '#ffffff', text: '#111827' }).join('\n')).toContain('COLOR_FLAT_PURE_WHITE');

    const badGrad = '.hero { background: linear-gradient(120deg, #ef4444, #22c55e); }';
    expect(auditCssColorDiscipline(badGrad).join('\n')).toContain('COLOR_CHEAP_MULTI_HUE_GRADIENT');

    const goodGrad = '.hero { background: linear-gradient(120deg, #1d4ed8, #2563eb); }';
    expect(auditCssColorDiscipline(goodGrad).join('\n')).not.toContain('COLOR_CHEAP_MULTI_HUE_GRADIENT');

    const chaosCss = `
      .a { color: #e11d48; }
      .b { color: #d97706; }
      .c { color: #16a34a; }
      .d { color: #2563eb; }
      .e { color: #9333ea; }
    `;
    expect(auditCssColorDiscipline(chaosCss).join('\n')).toContain('COLOR_MULTI_ACCENT_CHAOS');

    const bypassCss = Array.from({ length: 11 }, (_, i) => {
      const hexes = ['#e11d48', '#db2777', '#c026d3', '#9333ea', '#7c3aed', '#4f46e5', '#2563eb', '#0284c7', '#0d9488', '#16a34a', '#ca8a04'];
      return `.c${i} { color: ${hexes[i]}; }`;
    }).join('\n');
    expect(auditCssColorDiscipline(bypassCss).join('\n')).toContain('COLOR_TOKEN_BYPASS');
  });

  it('enforces quantitative motion budget gates without false-flagging spinners or subtle reveals', () => {
    const badMotionHtml = `<!doctype html><html><head><style>
      .blob-a { animation: pulseA 2s infinite; }
      .blob-b { animation: pulseB 2s infinite; }
      .blob-c { animation: pulseC 2s infinite; }
      .blob-d { animation: pulseD 2s infinite; }
      @keyframes heroFlyIn { from { transform: translateY(80px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
    </style></head><body>
      <canvas data-ff-webgl="beams"></canvas>
      <canvas data-ff-webgl="prism"></canvas>
      <table data-ff-reveal><tr><td>Row</td></tr></table>
    </body></html>`;
    const badReport = inspectPrototypeStaticIntegrity(badMotionHtml);
    const joined = badReport.violations.join('\n');
    expect(joined).toContain('MOTION_MULTI_HEAVY_3D');
    expect(joined).toContain('MOTION_EXCESSIVE_INFINITE_LOOPS');
    expect(joined).toContain('MOTION_OVERSIZED_DISPLACEMENT');
    expect(joined).toContain('MOTION_WORKBENCH_ENTRANCE');

    const goodMotionHtml = `<!doctype html><html><head><style>
      :root { --ff-color-bg: #111318; --ff-color-surface: #171a21; --ff-color-text: #f3f4f6; --ff-color-text-muted: #9ca3af; --ff-color-primary: #3b82f6; --ff-color-on-primary: #ffffff; }
      .spinner { animation: spin 1s linear infinite; }
      .loading-dot { animation: dotPulse 1.2s ease infinite; }
      .hero-card { animation: cardRise 320ms cubic-bezier(0.22,1,0.36,1) both; }
      @keyframes cardRise { from { transform: translateY(16px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
      @media (prefers-reduced-motion: reduce) { .hero-card { animation: none; } }
    </style></head><body>
      <canvas data-ff-webgl="beams"></canvas>
      <table><tr><td>Clean</td></tr></table>
    </body></html>`;
    const goodReport = inspectPrototypeStaticIntegrity(goodMotionHtml);
    expect(goodReport.violations.join('\n')).not.toContain('MOTION_');
  });

  it('injects directional negative space into image prompts, excludes workbenches, and gates text-over-image without scrim', () => {
    expect(shouldGenerateBespokeImages('做一个财务对账仪表盘', 'web')).toBe(false);
    expect(shouldGenerateBespokeImages('做一个精品手冲咖啡品牌官网', 'web')).toBe(true);

    const promptLeft = buildColorAlignedImagePrompt({
      projectName: 'Kanso',
      requirement: 'Hand-drip coffee studio',
      candidate: makeCandidate({ heroComposition: 'editorial-asymmetric-spread' }),
    });
    expect(promptLeft).toContain('70% clean unobstructed negative space on the left');
    expect(promptLeft).toContain('NO neon cyber glow');

    const promptTop = buildColorAlignedImagePrompt({
      projectName: 'Kanso',
      requirement: 'Hand-drip coffee studio',
      candidate: makeCandidate({ heroComposition: 'apple-centered-stage' }),
    });
    expect(promptTop).toContain('upper-center');

    const noScrimHtml = `<!doctype html><html><head><style>body{margin:0;}</style></head><body><section><h1>Hero</h1><img src=".pipeline/design-assets/hero-visual-1.png" alt="hero"></section></body></html>`;
    expect(inspectPrototypeStaticIntegrity(noScrimHtml).violations.join('\n')).toContain('ASSET_TEXT_OVER_IMAGE_NO_SCRIM');

    const withScrimHtml = `<!doctype html><html><head><style>.scrim{background:linear-gradient(to top, rgba(0,0,0,0.65), transparent);}</style></head><body><section><div class="scrim"><h1>Hero</h1></div><img src=".pipeline/design-assets/hero-visual-1.png" alt="hero"></section></body></html>`;
    expect(inspectPrototypeStaticIntegrity(withScrimHtml).violations.join('\n')).not.toContain('ASSET_TEXT_OVER_IMAGE_NO_SCRIM');
  });

  it('catches Chinese AI clichés and placeholder copy in visible markup only (not inside scripts)', () => {
    const badCopyHtml = `<!doctype html><html><head></head><body><h1>赋能千行百业，开启全新时代</h1><p>示例数据 1</p><p>foo@bar.com</p></body></html>`;
    expect(inspectPrototypeStaticIntegrity(badCopyHtml).violations.join('\n')).toContain('SLOP_GENERIC_AI_COPY');

    const scriptOnlyHtml = `<!doctype html><html><head></head><body><h1>Real Product Title</h1><script>const dummy = "foo@bar.com";</script></body></html>`;
    expect(inspectPrototypeStaticIntegrity(scriptOnlyHtml).violations.join('\n')).not.toContain('SLOP_GENERIC_AI_COPY');
  });
});
