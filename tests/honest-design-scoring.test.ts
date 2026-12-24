import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { inspectRenderedPngVisualStats } from '../src/core/design/color-harmony.js';
import type { IdeationCandidate } from '../src/core/design/ideation-sampler.js';
import { scoreDesignVariant } from '../src/core/design/variant-explorer.js';
import { captureAndCritiqueDesignPrototype } from '../src/core/visual-qa.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSolidPng(filePath: string, r: number, g: number, b: number): void {
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

function writeMultiTonePng(filePath: string): void {
  const png = new PNG({ width: 80, height: 80 });
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 80; x++) {
      const idx = (y * 80 + x) * 4;
      const band = Math.floor((x + y) / 20) % 4;
      if (band === 0) {
        png.data[idx] = 16; png.data[idx + 1] = 20; png.data[idx + 2] = 28;
      } else if (band === 1) {
        png.data[idx] = 44; png.data[idx + 1] = 140; png.data[idx + 2] = 190;
      } else if (band === 2) {
        png.data[idx] = 218; png.data[idx + 1] = 224; png.data[idx + 2] = 232;
      } else {
        png.data[idx] = 190; png.data[idx + 1] = 108; png.data[idx + 2] = 64;
      }
      png.data[idx + 3] = 255;
    }
  }
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

function makeCandidate(overrides: Partial<IdeationCandidate> = {}): IdeationCandidate {
  return {
    id: 'c1',
    title: 'Precision Optical Deck',
    typicalityProb: 0.08,
    physicalMetaphor: 'Anodized titanium telemetry console with hairline dial ticks',
    polarity: 'dark',
    primaryHueDeg: 195,
    primaryHex: '#38bdf8',
    bgHex: '#0f1217',
    accentHex: '#a78bfa',
    heroComposition: 'editorial-asymmetric-spread',
    surfaceArchetype: 'hairline-flat',
    typographyVoice: 'geometric-precision-sans',
    displayFontId: 'space-grotesk',
    customSpatialConcept: 'Offset asymmetric split stage with floating depth bezel and radial meter',
    signatureArtifact: {
      name: 'Orbital Resonance Sculpture',
      interactionModel: 'Pointer tilt refracts primary specular bands and toggles telemetry layers',
      renderer: 'webgl-3d',
      webglPreset: 'orbital-sculpture',
    },
    rationale: 'Clean domain-fit metaphor.',
    ...overrides,
  };
}

const CLEAN_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Test</title></head>
<body>
  <header class="top-nav"><nav class="brand-row"><a href="#a">One</a><a href="#b">Two</a></nav></header>
  <main class="hero-stage">
    <section class="copy-col"><h1>Precision Console</h1><p>Interactive telemetry workspace.</p><button class="cta">Start</button></section>
    <section class="visual-col"><canvas data-ff-webgl="orbital-sculpture"></canvas></section>
  </main>
</body></html>`;

const DIVERGENT_SIBLING_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Other</title></head>
<body>
  <aside class="rail-dock"><ul class="index-list"><li class="row-item">01</li></ul></aside>
  <article class="poster-grid"><div class="spec-sheet"><h2>Ledger</h2></div><svg viewBox="0 0 100 100"></svg></article>
</body></html>`;

describe('Honest design scoring (zero inflated concept scores)', () => {
  it('strictly caps concept-fallback scores even with extreme typicalityProb=0.01 and 0% saturation', () => {
    const c = makeCandidate({ typicalityProb: 0.01 });
    const sibling = makeCandidate({
      id: 'c2',
      polarity: 'light',
      primaryHueDeg: 25,
      bgHex: '#f8f7f4',
      primaryHex: '#9a3412',
      heroComposition: 'apple-centered-stage',
      displayFontId: 'instrument-serif',
      signatureArtifact: {
        name: 'Flavor Compass',
        interactionModel: 'Drag polar dial to filter blends',
        renderer: 'svg-craft',
      },
    });
    const res = scoreDesignVariant({
      candidate: c,
      siblings: [sibling],
      html: CLEAN_HTML,
      source: 'concept-fallback',
      creativity: 90,
      isMobile: false,
      browserVerified: true,
      pixelAudit: { passed: true, saturatedRatio: 0, maxAllowedRatio: 0.35, sampledPixels: 8000, violation: null },
      pngStats: { dominantBucketRatio: 0.7, lumaStdDev: 38, sampledPixels: 8000 },
      domMetrics: {
        hasHorizontalOverflow: false,
        h1ToBodyRatio: 2.6,
        interactiveCount: 3,
        centerpieceAreaRatio: 0.22,
        textClippingCount: 0,
        visibleTextLen: 120,
      },
    });
    expect(res.tasteScore).toBeLessThanOrEqual(76);
    expect(res.noveltyScore).toBeLessThanOrEqual(74);
    expect(res.compositeScore).toBeLessThanOrEqual(75);
    expect(res.scoreBreakdown.mode).toBe('concept-board');
    expect(res.scoreBreakdown.modeCapApplied).not.toBeNull();
  });

  it('resists novelty self-grading: near-duplicate siblings with low typicalityProb score much lower than orthogonal siblings', () => {
    const base = makeCandidate({ typicalityProb: 0.02 });
    const cloneSibling = makeCandidate({
      id: 'c-clone',
      typicalityProb: 0.02,
      primaryHueDeg: 202,
    });
    const orthogonalSibling = makeCandidate({
      id: 'c-orth',
      polarity: 'light',
      primaryHueDeg: 28,
      heroComposition: 'swiss-indexed-grid',
      displayFontId: 'jetbrains-mono',
      signatureArtifact: {
        name: 'Depth Ribbon Chart',
        interactionModel: 'Hover crosshair to inspect order liquidity',
        renderer: '2d-canvas',
      },
    });
    const cloneScored = scoreDesignVariant({
      candidate: base,
      siblings: [cloneSibling],
      html: CLEAN_HTML,
      source: 'concept-fallback',
      creativity: 85,
      isMobile: false,
      browserVerified: true,
    });
    const orthScored = scoreDesignVariant({
      candidate: base,
      siblings: [orthogonalSibling],
      html: CLEAN_HTML,
      source: 'concept-fallback',
      creativity: 85,
      isMobile: false,
      browserVerified: true,
    });
    expect(orthScored.noveltyScore - cloneScored.noveltyScore).toBeGreaterThanOrEqual(15);
  });

  it('applies sharp penalties for overflow, flat hierarchy, collapsed centerpiece, low contrast, muddy neutral, and blank PNG', () => {
    const badCand = makeCandidate({
      bgHex: '#1d4d58', // muddy dark neutral (high chroma)
      primaryHex: '#0a0d12', // dark-on-dark button contrast failure
    });
    const badScored = scoreDesignVariant({
      candidate: badCand,
      siblings: [],
      html: CLEAN_HTML,
      source: 'llm-bespoke',
      creativity: 50,
      isMobile: false,
      browserVerified: true,
      pixelAudit: { passed: true, saturatedRatio: 0.0, maxAllowedRatio: 0.25, sampledPixels: 8000, violation: null },
      pngStats: { dominantBucketRatio: 0.98, lumaStdDev: 2, sampledPixels: 8000 },
      domMetrics: {
        hasHorizontalOverflow: true,
        h1ToBodyRatio: 1.1,
        interactiveCount: 0,
        centerpieceAreaRatio: 0.0,
        textClippingCount: 2,
        visibleTextLen: 12,
      },
    });
    expect(badScored.tasteScore).toBeLessThan(40);
    expect(badScored.scoreBreakdown.penalties).toContain('存在横向溢出');
    expect(badScored.scoreBreakdown.penalties).toContain('标题字号层级过平');
    expect(badScored.scoreBreakdown.penalties).toContain('首屏主视觉区域缺失或塌陷');
    expect(badScored.scoreBreakdown.penalties).toContain('渲染画面近乎纯色/白屏');
  });

  it('rewards verified clean llm-bespoke over both concept-fallback and defective bespoke, while capping at <=94', () => {
    const cand = makeCandidate();
    const orth = makeCandidate({
      id: 'c2',
      polarity: 'light',
      primaryHueDeg: 40,
      heroComposition: 'apple-centered-stage',
      displayFontId: 'instrument-serif',
      signatureArtifact: {
        name: 'Interactive Grid',
        interactionModel: 'Click tiles to expand metrics and inspect breakdown',
        renderer: 'svg-craft',
      },
    });
    const sharedMetrics = {
      pixelAudit: { passed: true, saturatedRatio: 0.06, maxAllowedRatio: 0.35, sampledPixels: 8000, violation: null },
      pngStats: { dominantBucketRatio: 0.68, lumaStdDev: 42, sampledPixels: 8000 },
      domMetrics: {
        hasHorizontalOverflow: false,
        h1ToBodyRatio: 2.8,
        interactiveCount: 4,
        centerpieceAreaRatio: 0.24,
        textClippingCount: 0,
        visibleTextLen: 180,
      },
    };
    const bespoke = scoreDesignVariant({
      candidate: cand,
      siblings: [orth],
      html: CLEAN_HTML,
      siblingHtmls: [DIVERGENT_SIBLING_HTML],
      source: 'llm-bespoke',
      creativity: 85,
      isMobile: false,
      browserVerified: true,
      ...sharedMetrics,
    });
    const fallback = scoreDesignVariant({
      candidate: cand,
      siblings: [orth],
      html: CLEAN_HTML,
      source: 'concept-fallback',
      creativity: 85,
      isMobile: false,
      browserVerified: true,
      ...sharedMetrics,
    });
    expect(bespoke.compositeScore).toBeGreaterThan(fallback.compositeScore);
    expect(bespoke.tasteScore).toBeLessThanOrEqual(94);
    expect(bespoke.noveltyScore).toBeLessThanOrEqual(94);
  });

  it('detects solid blank PNG vs multi-tone PNG with inspectRenderedPngVisualStats', () => {
    const dir = makeTempDir('ff-png-stats-');
    const solidPath = path.join(dir, 'solid.png');
    const multiPath = path.join(dir, 'multi.png');
    writeSolidPng(solidPath, 248, 248, 248);
    writeMultiTonePng(multiPath);

    const solid = inspectRenderedPngVisualStats(solidPath);
    const multi = inspectRenderedPngVisualStats(multiPath);
    expect(solid).not.toBeNull();
    expect(multi).not.toBeNull();
    expect(solid!.dominantBucketRatio).toBeGreaterThan(0.95);
    expect(solid!.lumaStdDev).toBe(0);
    expect(multi!.lumaStdDev).toBeGreaterThan(20);
  });

  it('returns scoringMode=deterministic and caps aestheticScore<=82 when no VLM is configured', async () => {
    const ws = makeTempDir('ff-det-critique-');
    const pipeDir = path.join(ws, '.pipeline');
    fs.mkdirSync(pipeDir, { recursive: true });
    fs.writeFileSync(
      path.join(pipeDir, 'design-prototype.html'),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Demo</title><style>
        :root { --ff-color-bg: #f7f8fa; --ff-color-surface: #ffffff; --ff-color-text: #111318; --ff-color-text-muted: #525866; --ff-color-primary: #2563eb; --ff-color-on-primary: #ffffff; --ff-color-border: rgba(17,19,24,0.12); }
        body { margin:0; font-family: system-ui, sans-serif; background:var(--ff-color-bg); color:var(--ff-color-text); padding:32px; }
        h1 { font-size:36px; margin:0 0 12px; }
        button { padding:10px 18px; border:0; border-radius:8px; background:var(--ff-color-primary); color:var(--ff-color-on-primary); cursor:pointer; }
      </style></head><body><h1>Clean Product Prototype</h1><p>Structured content and readable contrast.</p><button id="act">Inspect</button><div id="out" style="margin-top:16px;">Ready</div></body></html>`,
      'utf8'
    );
    const savedKeys = {
      vqa: process.env.FORGEFLOW_VISUAL_QA,
      vqaKey: process.env.FORGEFLOW_VISUAL_QA_API_KEY,
      vqaBase: process.env.FORGEFLOW_VISUAL_QA_BASE_URL,
      oai: process.env.OPENAI_API_KEY,
      ant: process.env.ANTHROPIC_API_KEY,
      gem: process.env.GEMINI_API_KEY,
    };
    delete process.env.FORGEFLOW_VISUAL_QA;
    delete process.env.FORGEFLOW_VISUAL_QA_API_KEY;
    delete process.env.FORGEFLOW_VISUAL_QA_BASE_URL;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const res = await captureAndCritiqueDesignPrototype(ws, '做一个干净简洁的产品工具展示页', { terminalFormFactor: 'web', designCreativity: 50 });
      if (res) {
        expect(res.scoringMode).toBe('deterministic');
        expect(res.aestheticScore).toBeLessThanOrEqual(82);
        if (res.screenshotCaptured && (res.deterministicViolations?.length ?? 0) === 0) {
          expect(res.critiqueSummary).toContain('非主观美学评分');
        }
      }
    } finally {
      for (const [k, v] of Object.entries(savedKeys)) {
        const envName = k === 'vqa' ? 'FORGEFLOW_VISUAL_QA'
          : k === 'vqaKey' ? 'FORGEFLOW_VISUAL_QA_API_KEY'
          : k === 'vqaBase' ? 'FORGEFLOW_VISUAL_QA_BASE_URL'
          : k === 'oai' ? 'OPENAI_API_KEY'
          : k === 'ant' ? 'ANTHROPIC_API_KEY'
          : 'GEMINI_API_KEY';
        if (v === undefined) delete process.env[envName];
        else process.env[envName] = v;
      }
    }
  });
});
