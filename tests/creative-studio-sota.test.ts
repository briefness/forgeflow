import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { ForgeFlowDB } from '../src/core/db.js';
import {
  buildEmbeddedDisplayFontCss,
  clearDisplayFontCache,
  DISPLAY_FONT_CATALOG,
  selectDisplayFontForVoice,
} from '../src/core/profiles/kits/display-fonts.js';
import {
  extractTasteRulesFromGateFeedback,
  formatTasteProfileForPrompt,
  getImageGenSettingsSummary,
  loadTasteProfile,
  pickCrossDomainInspiration,
  saveImageGenSettings,
  saveTasteProfile,
} from '../src/core/design/taste-and-inspiration.js';
import {
  buildDeterministicQdCandidates,
  runVerbalizedIdeationPrepass,
  sampleCandidatesByCreativity,
  sanitizeLlmCandidates,
} from '../src/core/design/ideation-sampler.js';
import { buildStagePrompt } from '../src/core/runners/cli-runner.js';
import { compileBespokeDesignBrief } from '../src/core/design-brief.js';
import { SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS } from '../src/core/qa/dom-geometry-checks.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import {
  generateDesignConceptVariants,
  loadDesignVariantsManifest,
  readDesignVariantArtifact,
  selectDesignVariant,
} from '../src/core/design/variant-explorer.js';
import {
  extractRegionPatchContext,
  parseSurgicalPatchDirective,
} from '../src/core/design/surgical-patch.js';
import {
  generateLocalDesignAssets,
  inlineLocalDesignAssets,
  readDesignAssetBuffer,
  shouldGenerateBespokeImages,
} from '../src/core/design/visual-asset-generator.js';
import {
  prepareSandboxedPrototypeHtml,
  stripSandboxedPrototypeInjections,
} from '../src/core/design/prototype-sandbox.js';
import { captureInteractiveStateAudit } from '../src/core/qa/interactive-state-qa.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import { surgicallyHealAgentPrototype } from '../src/core/design/prototype-sandbox.js';
import { selectHarmonious3dPreset, synthesizeDynamicAestheticDirection } from '../src/core/design/aesthetic-director.js';
import { buildWebglStageJs } from '../src/core/profiles/kits/webgl-stage-template.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function makeTinyPngBuffer(r = 30, g = 40, b = 50): Buffer {
  const png = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe('SOTA Creative Studio — 8 Pillars End-to-End Verification', () => {
  it('Pillar 1: bundles 4 genuine OFL WOFF2 fonts (<=60KB) and embeds offline data URI CSS only when requested', () => {
    clearDisplayFontCache();
    for (const id of ['instrument-serif', 'space-grotesk', 'syne', 'jetbrains-mono'] as const) {
      const meta = DISPLAY_FONT_CATALOG[id];
      const abs = path.resolve(process.cwd(), 'assets/fonts', meta.file!);
      expect(fs.existsSync(abs)).toBe(true);
      const buf = fs.readFileSync(abs);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
      expect(buf.length).toBeLessThanOrEqual(60 * 1024);

      const css = buildEmbeddedDisplayFontCss(id);
      expect(css).toContain('data:font/woff2;base64,');
      expect(css).toContain(`font-family: "${meta.familyName}"`);
    }
    expect(selectDisplayFontForVoice('editorial-serif-display', 50, false)).toBe('instrument-serif');
    expect(selectDisplayFontForVoice('expressive-studio-contrast', 85, false)).toBe('syne');
    expect(selectDisplayFontForVoice('geometric-precision-sans', 50, true)).toBe('system');

    const ws = makeTemp('ff-font-ws-');
    const htmlWithFont = '<!doctype html><html data-ff-display-font="instrument-serif"><head></head><body><h1>Hello</h1></body></html>';
    const sandboxed = prepareSandboxedPrototypeHtml(ws, htmlWithFont);
    expect(sandboxed).toContain('id="ff-display-font-css"');
    expect(sandboxed).toContain('data:font/woff2;base64,');
    expect(stripSandboxedPrototypeInjections(sandboxed)).not.toContain('id="ff-display-font-css"');

    const htmlPlain = '<!doctype html><html><head></head><body><h1>Plain</h1></body></html>';
    expect(prepareSandboxedPrototypeHtml(ws, htmlPlain)).not.toContain('id="ff-display-font-css"');
  });

  it('Pillar 2: persists personal Taste Profile (TASTE.md), extracts feedback rules, picks cross-domain inspirations, and encrypts image-gen key', async () => {
    const dataDir = makeTemp('ff-taste-data-');
    const dbPath = path.join(dataDir, 'forgeflow.sqlite');
    const db = new ForgeFlowDB(dbPath);
    try {
      const extracted = extractTasteRulesFromGateFeedback(
        '[AESTHETIC_CREATIVITY:80] 不要霓虹紫发光；喜欢温暖棉纸留白与衬线标题；太挤了',
        'changes_requested'
      );
      expect(extracted.dislikes.some((r) => r.text.includes('霓虹紫'))).toBe(true);
      expect(extracted.likes.some((r) => r.text.includes('棉纸'))).toBe(true);

      const saved = saveTasteProfile(db, { likes: extracted.likes, dislikes: extracted.dislikes, customMarkdown: '极简克制优先' }, dataDir);
      expect(fs.existsSync(path.join(dataDir, 'TASTE.md'))).toBe(true);
      const md = fs.readFileSync(path.join(dataDir, 'TASTE.md'), 'utf8');
      expect(md).toContain('温暖棉纸');
      expect(md).toContain('极简克制优先');
      expect(formatTasteProfileForPrompt(loadTasteProfile(db, dataDir))).toContain('TASTE.md:');
      expect(saved.likes.length).toBeGreaterThan(0);

      db.insertDesignInspiration({
        id: 'insp-1',
        name: 'Swiss Watch Atlas',
        sourceUrl: 'https://example.com',
        category: 'editorial',
        tags: ['watch', 'print'],
        dna: { polarity: 'light', backgroundColor: '#f6f3ee', accentColor: '#1f2937', heroLayout: 'split-2col' },
        crossDomainNote: 'Borrow hairline grid cadence',
      });
      const picked = pickCrossDomainInspiration(db.listDesignInspirations(), '做一个量化交易终端', 85);
      expect(picked?.id).toBe('insp-1');

      const summary = saveImageGenSettings(db, {
        enabled: true,
        provider: 'openai',
        apiKey: 'sk-super-secret-test-key-123456',
      });
      expect(summary.hasApiKey).toBe(true);
      expect(summary.maskedKeyHint).toBe('sk-s…3456');
      expect(JSON.stringify(summary)).not.toContain('super-secret');
      expect(getImageGenSettingsSummary(db).hasApiKey).toBe(true);
    } finally {
      db.close();
    }

    const app = createForgeFlowServer({ dbPath: path.join(dataDir, 'http.sqlite'), workspacesRoot: makeTemp('ff-taste-ws-'), enforceTeamAuth: false });
    await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
    const addr = app.server.address() as { port: number };
    try {
      const putTaste = await fetch(`http://127.0.0.1:${addr.port}/api/design-studio/taste`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ likes: [{ id: 'm1', text: '克制留白', category: 'layout', source: 'manual', createdAt: new Date().toISOString() }], dislikes: [], customMarkdown: 'HTTP taste note' }),
      });
      expect(putTaste.status).toBe(200);
      const getImg = await fetch(`http://127.0.0.1:${addr.port}/api/design-studio/image-gen`);
      expect(getImg.status).toBe(200);
      const imgJson = await getImg.json() as { settings: { hasApiKey: boolean } };
      expect(imgJson.settings.hasApiKey).toBe(false);
    } finally {
      await app.gracefulShutdown('test');
    }
  });

  it('Pillar 3: Verbalized Sampling selects high-prob disciplined concepts at low creativity and orthogonal long-tail concepts at high creativity', async () => {
    const ws = makeTemp('ff-ideation-ws-');
    const qd = buildDeterministicQdCandidates({ projectName: 'NovaDEX', requirement: '做一个链上永续合约交易平台', isMobile: false, creativity: 50 });
    expect(qd.length).toBe(5);
    const low = sampleCandidatesByCreativity(qd, 20, [], 1);
    const high = sampleCandidatesByCreativity(qd, 85, [], 3);
    expect(low[0]!.typicalityProb).toBeGreaterThanOrEqual(0.4);
    expect(high.length).toBe(3);
    expect(high[0]!.typicalityProb).toBeLessThanOrEqual(0.18);
    expect(new Set(high.map((c) => c.heroComposition)).size).toBeGreaterThanOrEqual(2);

    const out = await runVerbalizedIdeationPrepass({
      projectName: 'Kōhī Lab',
      requirement: '做一个精品咖啡订阅官网',
      workspacePath: ws,
      formFactor: 'web',
      isMobile: false,
      creativity: 82,
      count: 3,
      callJsonLlm: async () => JSON.stringify({
        candidates: [
          { title: 'Safe White', typicalityProb: 0.45, physicalMetaphor: 'Clean glass', polarity: 'light', primaryHueDeg: 25, primaryHex: '#6b3f2a', bgHex: '#faf8f5', accentHex: '#b45309', heroComposition: 'linear-product-window', surfaceArchetype: 'hairline-flat', typographyVoice: 'geometric-precision-sans', displayFontId: 'space-grotesk', signatureArtifact: { name: 'Roast Picker', interactionModel: 'Filter', renderer: 'dom-interactive' }, rationale: 'Safe' },
          { title: 'Nocturne Roaster', typicalityProb: 0.25, physicalMetaphor: 'Espresso darkroom', polarity: 'dark', primaryHueDeg: 35, primaryHex: '#d97706', bgHex: '#12100e', accentHex: '#f59e0b', heroComposition: 'apple-centered-stage', surfaceArchetype: 'optical-soft-shadow', typographyVoice: 'editorial-serif-display', displayFontId: 'instrument-serif', signatureArtifact: { name: 'Curve', interactionModel: 'Drag', renderer: '2d-canvas' }, rationale: 'Mid' },
          { title: 'Archival Zine', typicalityProb: 0.12, physicalMetaphor: 'Japanese paper monograph', polarity: 'light', primaryHueDeg: 140, primaryHex: '#1f5e3b', bgHex: '#f7f5f0', accentHex: '#9a3412', heroComposition: 'editorial-asymmetric-spread', surfaceArchetype: 'archival-framed', typographyVoice: 'editorial-serif-display', displayFontId: 'instrument-serif', signatureArtifact: { name: 'Flavor Compass', interactionModel: 'Drag axis', renderer: 'svg-craft' }, rationale: 'Long tail' },
          { title: 'Brass Instrument', typicalityProb: 0.10, physicalMetaphor: 'Espresso pressure gauge', polarity: 'dark', primaryHueDeg: 210, primaryHex: '#60a5fa', bgHex: '#0f141b', accentHex: '#fbbf24', heroComposition: 'swiss-indexed-grid', surfaceArchetype: 'hairline-flat', typographyVoice: 'tabular-instrument-mono', displayFontId: 'jetbrains-mono', signatureArtifact: { name: 'Extraction Timer', interactionModel: 'Scrub', renderer: '2d-canvas' }, rationale: 'Long tail' },
          { title: 'Ceramic Poster', typicalityProb: 0.08, physicalMetaphor: 'Porcelain sculpture', polarity: 'light', primaryHueDeg: 310, primaryHex: '#7e22ce', bgHex: '#faf7fb', accentHex: '#0f766e', heroComposition: 'direct-interactive-workbench', surfaceArchetype: 'tactile-elevated', typographyVoice: 'expressive-studio-contrast', displayFontId: 'syne', signatureArtifact: { name: 'Vessel 3D', interactionModel: 'Orbit', renderer: 'webgl-3d', webglPreset: 'polyhedron' }, rationale: 'Wild tail' },
        ],
      }),
    });
    expect(out.session.source).toBe('llm-verbalized-sampling');
    expect(out.selectedCandidates.length).toBe(3);
    expect(fs.existsSync(path.join(ws, '.pipeline/design-ideation.json'))).toBe(true);
  });

  it('Pillar 4: generates 3 concept variants with manifest, real headless Chrome PNG thumbnails, and variant selection', async () => {
    const ws = makeTemp('ff-variants-ws-');
    const qd = buildDeterministicQdCandidates({ projectName: 'Atelier Lumière', requirement: '做一个建筑设计事务所官网', isMobile: false, creativity: 85 });
    const picked = sampleCandidatesByCreativity(qd, 85, [], 3);
    const manifest = await generateDesignConceptVariants({
      workspacePath: ws,
      projectName: 'Atelier Lumière',
      requirement: '做一个建筑设计事务所官网',
      formFactor: 'web',
      creativity: 85,
      candidates: picked,
    });
    expect(manifest.variants.length).toBe(3);
    expect(loadDesignVariantsManifest(ws)?.variants.length).toBe(3);
    expect(selectDesignVariant(ws, 'v2')?.id).toBe('v2');
    expect(readDesignVariantArtifact(ws, '../etc/passwd', 'html')).toBeNull();
    expect(readDesignVariantArtifact(ws, 'v1', 'html')?.toString('utf8')).toContain('Atelier Lumière');

    const browser = detectBrowserToolchain();
    if (browser.available) {
      expect(manifest.variants.every((v) => v.screenshotFile !== null)).toBe(true);
      const png = readDesignVariantArtifact(ws, 'v1', 'png');
      expect(png?.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    }
  });

  it('Pillar 5: parses surgical patch directives, extracts locked region context, and injects/strips inspector script', () => {
    const dir = parseSurgicalPatchDirective('[SURGICAL_PATCH:#pricing] Make pricing cards slightly airier');
    expect(dir).toEqual({ selector: '#pricing', instruction: 'Make pricing cards slightly airier' });
    expect(parseSurgicalPatchDirective('[SURGICAL_PATCH:<script>] hack')).toBeNull();

    const html = '<!doctype html><html><head></head><body><header id="nav">Nav</header><section id="pricing"><h2>Pricing</h2></section></body></html>';
    const ctx = extractRegionPatchContext(html, '#pricing', 'Increase padding');
    expect(ctx.matched).toBe(true);
    expect(ctx.promptDirective).toContain('BYTE-IDENTICAL');

    const ws = makeTemp('ff-inspect-ws-');
    const injected = prepareSandboxedPrototypeHtml(ws, html, { inspectorMode: true });
    expect(injected).toContain('id="ff-region-inspector"');
    expect(injected).toContain('ff-region-selected');
    expect(stripSandboxedPrototypeInjections(injected)).not.toContain('id="ff-region-inspector"');
  });

  it('Pillar 6: gates bespoke image generation by domain, skips gracefully when unconfigured, writes verified PNGs, and inlines offline data URIs', async () => {
    expect(shouldGenerateBespokeImages('做一个精品手冲咖啡品牌官网', 'web')).toBe(true);
    expect(shouldGenerateBespokeImages('做一个内部财务后台管理系统 ERP', 'web')).toBe(false);

    const dataDir = makeTemp('ff-img-data-');
    const ws = makeTemp('ff-img-ws-');
    const db = new ForgeFlowDB(path.join(dataDir, 'forgeflow.sqlite'));
    const cand = buildDeterministicQdCandidates({ projectName: 'Mori', requirement: '咖啡官网', isMobile: false, creativity: 50 })[0]!;
    try {
      const skipped = await generateLocalDesignAssets({ db, workspacePath: ws, projectName: 'Mori', requirement: '咖啡官网', candidate: cand });
      expect(skipped.generated).toEqual([]);
      expect(skipped.skippedReason).toBe('disabled');

      saveImageGenSettings(db, { enabled: true, provider: 'openai', apiKey: 'sk-test-1234567890' });
      const tinyB64 = makeTinyPngBuffer(180, 120, 80).toString('base64');
      const generated = await generateLocalDesignAssets({
        db,
        workspacePath: ws,
        projectName: 'Mori',
        requirement: '咖啡官网',
        candidate: cand,
        fetchImpl: (async () => new Response(JSON.stringify({ data: [{ b64_json: tinyB64 }] }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
      });
      expect(generated.generated).toEqual(['.pipeline/design-assets/hero-visual-1.png']);
      expect(readDesignAssetBuffer(ws, 'hero-visual-1.png')).not.toBeNull();
      expect(readDesignAssetBuffer(ws, '../secret.png')).toBeNull();

      const inlined = inlineLocalDesignAssets(ws, '<img src=".pipeline/design-assets/hero-visual-1.png" alt="hero">');
      expect(inlined).toContain('src="data:image/png;base64,');
    } finally {
      db.close();
    }
  });

  it('Pillar 7: Interactive multi-state QA clicks tabs/overlays, captures state screenshot, and catches post-interaction overflow', async () => {
    const browser = detectBrowserToolchain();
    if (!browser.available || !browser.executablePath) return;

    const ws = makeTemp('ff-state-qa-');
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;font-family:sans-serif;}
      .panel{padding:20px;}
      .overflow{width:2400px;height:40px;background:#ef4444;}
    </style></head><body>
      <button role="tab" aria-selected="true" id="t1">Tab 1</button>
      <button role="tab" aria-selected="false" id="t2">Tab 2</button>
      <div id="p" class="panel">Default content</div>
      <script>
        document.getElementById('t2').addEventListener('click', function(){
          this.setAttribute('aria-selected','true');
          document.getElementById('p').className = 'panel overflow';
          document.getElementById('p').textContent = 'Tab 2 wide content';
        });
      </script>
    </body></html>`;

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const addr = server.address() as { port: number };
    try {
      const audit = await withPlaywrightPage({ executablePath: browser.executablePath, viewport: { width: 800, height: 600 } }, async (page) => {
        await page.goto(`http://127.0.0.1:${addr.port}/`, { waitUntil: 'load' });
        return captureInteractiveStateAudit(page, ws, { captureScreenshot: true });
      });
      expect(audit.stateTransitionsVerified).toBeGreaterThanOrEqual(1);
      expect(audit.stateShotPath).toContain('design-prototype-state-1.png');
      expect(fs.existsSync(audit.stateShotPath!)).toBe(true);
      expect(audit.stateViolations.some((v) => v.includes('横向溢出'))).toBe(true);
    } finally {
      server.close();
    }
  });

  it('Regression Guards (b048b777): WebGL preset whitelist sync, OKLCH parser, full-bleed 3D backdrop, ideation override, and high-creativity display scale', () => {
    const stageJs = buildWebglStageJs();
    const shaderFiles = [
      'src/core/profiles/kits/webgl-shaders-sdf.ts',
      'src/core/profiles/kits/webgl-shaders-fields.ts',
      'src/core/profiles/kits/webgl-shaders-extended.ts',
    ];
    const definedPresets = new Set<string>();
    for (const rel of shaderFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      for (const m of src.matchAll(/preset === '([a-z0-9-]+)'/g)) definedPresets.add(m[1]!);
    }
    expect(definedPresets.size).toBeGreaterThanOrEqual(15);
    const whitelistBlock = stageJs.match(/const VALID_WEBGL_PRESETS = new Set\(\[([\s\S]*?)\]\);/)?.[1] ?? '';
    for (const p of definedPresets) {
      expect(whitelistBlock, `Missing preset '${p}' in VALID_WEBGL_PRESETS`).toContain(`'${p}'`);
    }

    // Verify OKLCH color parsing inside generated WebGL runtime yields bright acid-lime RGB (not default cyan fallback)
    const parseMatch = stageJs.match(/(function oklchToSrgbArray[\s\S]*?\nfunction rgbLuminance)/);
    expect(parseMatch).toBeTruthy();
    const fn = new Function(`${parseMatch![1]!.replace(/function rgbLuminance$/, '')}; return parseCssColorRgb;`)() as (raw: string, fb: number[]) => number[];
    const lime = fn('oklch(0.94 0.205 110)', [0, 0, 1]);
    expect(lime[0]!).toBeGreaterThan(0.75);
    expect(lime[1]!).toBeGreaterThan(0.85);
    expect(lime[2]!).toBeLessThan(0.35);

    // Explicit full-bleed background 3D request maps to ambient-backdrop full-bleed Hero
    const bg3d = selectHarmonious3dPreset({
      domainContext: '虚拟币官网，大背景可以适当使用3d效果',
      polarity: 'dark',
      typographyVoice: 'geometric-precision-sans',
    });
    expect(bg3d.modality).toBe('ambient-backdrop');
    expect(bg3d.placementGuide).toContain('FULL-BLEED');

    // ideationOverride aligns polarity & heroComposition without conflicting with domain defaults
    const dir = synthesizeDynamicAestheticDirection({
      projectName: 'CryptoZine',
      requirement: '虚拟币官网',
      workspacePath: makeTemp('ff-override-ws-'),
      isMobileTerminal: false,
      motionBudgetTier: 'showcase-3d',
      designCreativity: 85,
      ideationOverride: { polarity: 'light', heroComposition: 'editorial-asymmetric-spread', surfaceArchetype: 'archival-framed', typographyVoice: 'editorial-serif-display' },
    });
    expect(dir.preferredPolarity).toBe('light');
    expect(dir.heroComposition).toBe('editorial-asymmetric-spread');

    // High creativity on desktop web unlocks 72–96px display headlines; balanced/mobile still enforce ceiling
    const bigHeadline = '<!doctype html><html><head><style>h1{font-size:84px;}</style></head><body><h1>AURION</h1></body></html>';
    expect(inspectPrototypeStaticIntegrity(bigHeadline, null, { designCreativity: 85, isMobile: false }).violations.some((v) => v.includes('SLOP_OVERSIZED_BILLBOARD_FONT'))).toBe(false);
    expect(inspectPrototypeStaticIntegrity(bigHeadline, null, { designCreativity: 50, isMobile: false }).violations.some((v) => v.includes('SLOP_OVERSIZED_BILLBOARD_FONT'))).toBe(true);
    expect(inspectPrototypeStaticIntegrity(bigHeadline, null, { designCreativity: 85, isMobile: true }).violations.some((v) => v.includes('SLOP_OVERSIZED_BILLBOARD_FONT'))).toBe(true);
    expect(surgicallyHealAgentPrototype(bigHeadline, { designCreativity: 85, isMobile: false }).html).toContain('font-size:84px');
    expect(surgicallyHealAgentPrototype(bigHeadline, { designCreativity: 50, isMobile: false }).html).not.toContain('font-size:84px');
  });

  it('Regression Guards (app-0b36 re-run): fresh S2 excludes old prototype, desktop ideation bans mobile hero & mid-word clip, watermark excluded, background ambient-grid not flagged, explicit 3D backdrop preserved', async () => {
    // 1. Fresh S2 redesign / [SELECT_VARIANT:v2] excludes old prototype; surgical patch & visualCritique include it
    const ws = makeTemp('ff-fresh-s2-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), `<!doctype html><html><body><h1>OLD_TEMPLATE_MARKER</h1><main>${'<p>Existing section content for surgical patch verification.</p>'.repeat(16)}</main></body></html>`, 'utf8');
    const baseCtx = {
      role: 'creative-director' as const,
      stageId: 'S2_ARCH_DB' as const,
      projectName: 'AURION',
      slug: 'aurion',
      requirement: '虚拟币官网，大背景可以适当使用3d效果',
      iterationNo: 1,
      profile: webFullstackProfile,
      workspacePath: ws,
      designCreativity: 85,
    };
    const freshPrompt = buildStagePrompt({ ...baseCtx, humanFeedback: '[SELECT_VARIANT:v2]' }, { includeWorkspaceSnapshot: true });
    expect(freshPrompt).not.toContain('OLD_TEMPLATE_MARKER');
    const patchPrompt = buildStagePrompt({ ...baseCtx, visualCritique: 'SURGICAL REGION PATCH MODE — TARGET SELECTOR: `#hero` adjust spacing' }, { includeWorkspaceSnapshot: true });
    expect(patchPrompt).toContain('OLD_TEMPLATE_MARKER');
    const polishPrompt = buildStagePrompt({ ...baseCtx, visualCritique: 'Fix padding' }, { includeWorkspaceSnapshot: true });
    expect(polishPrompt).toContain('OLD_TEMPLATE_MARKER');

    // 2. Desktop sanitizeLlmCandidates bans mobile-native-card-stream and trims cleanly at word boundary
    const fb = buildDeterministicQdCandidates({ projectName: 'AURION', requirement: '虚拟币官网', isMobile: false, creativity: 85 });
    const longDesc = 'A night-shift trading floor fused with analog broadcast hardware: illuminated meters, toggle switches, and crisp amber status lamps for active liquidity operators.';
    const sanitized = sanitizeLlmCandidates(JSON.stringify({
      candidates: [
        { title: 'Mint Arcade', typicalityProb: 0.12, heroComposition: 'mobile-native-card-stream', physicalMetaphor: longDesc, rationale: longDesc, polarity: 'light', primaryHex: '#2563eb', bgHex: '#f4f1e8', accentHex: '#eab308', typographyVoice: 'expressive-studio-contrast', displayFontId: 'syne', signatureArtifact: { name: 'Dispenser', interactionModel: 'Pull lever', renderer: 'dom-interactive' } },
        { title: 'Switchboard', typicalityProb: 0.18, heroComposition: 'direct-interactive-workbench', physicalMetaphor: 'Console', rationale: 'Bold', polarity: 'dark', primaryHex: '#fbbf24', bgHex: '#0b0e14', accentHex: '#38bdf8', typographyVoice: 'tabular-instrument-mono', displayFontId: 'jetbrains-mono', signatureArtifact: { name: 'Scope', interactionModel: 'Scrub', renderer: '2d-canvas' } },
        { title: 'Ledger', typicalityProb: 0.30, heroComposition: 'editorial-asymmetric-spread', physicalMetaphor: 'Paper', rationale: 'Calm', polarity: 'light', primaryHex: '#163d34', bgHex: '#f7f5f0', accentHex: '#c75b39', typographyVoice: 'editorial-serif-display', displayFontId: 'instrument-serif', signatureArtifact: { name: 'Stamp', interactionModel: 'Hover', renderer: 'svg-craft' } },
      ],
    }), fb, false);
    expect(sanitized).not.toBeNull();
    expect(sanitized![0]!.heroComposition).not.toBe('mobile-native-card-stream');
    expect(sanitized![0]!.physicalMetaphor.endsWith('switche')).toBe(false);

    // 3. Decorative watermarks (.footer-wordmark / ::after) are excluded from SLOP_OVERSIZED_BILLBOARD_FONT
    const wmHtml = '<!doctype html><html><head><style>.footer-wordmark{font-size:140px;}.panel::after{font-size:160px;}h1{font-size:48px;}</style></head><body><h1>OK</h1><div class="footer-wordmark">AUR</div></body></html>';
    expect(inspectPrototypeStaticIntegrity(wmHtml, null, { designCreativity: 85, isMobile: false }).violations.some((v) => v.includes('SLOP_OVERSIZED_BILLBOARD_FONT'))).toBe(false);
    expect(surgicallyHealAgentPrototype(wmHtml, { designCreativity: 85, isMobile: false }).html).toContain('font-size:140px');

    // 4. Explicit full-bleed 3D backdrop survives even when ideationCandidate uses dom-interactive artifact
    const brief = compileBespokeDesignBrief({
      projectName: 'AURION',
      requirement: '虚拟币官网，大背景可以适当使用3d效果',
      workspacePath: ws,
      designCreativity: 85,
      ideationCandidate: sanitized![0]!,
      usesBuiltinUiKit: true,
      uiLibraryName: 'Kit',
      cssLibraryName: 'CSS',
      cssLibraryShortName: 'CSS',
    });
    expect(brief.recommendedShader).not.toBe('none');

    // 5. Real Headless Chrome: z-index:0 pointer-events:none ambient-grid behind z-index:50 sticky header is NOT flagged
    const browser = detectBrowserToolchain();
    if (browser.available && browser.executablePath) {
      const html = `<!doctype html><html><head><style>
        body{margin:0;min-height:1400px;background:#f4f1e8;}
        header{position:sticky;top:0;z-index:50;height:64px;background:rgba(244,241,232,0.9);display:flex;align-items:center;padding:0 24px;}
        .ambient-grid{position:absolute;inset:0 0 800px;z-index:0;pointer-events:none;opacity:0.32;background-image:linear-gradient(rgba(0,0,0,0.08) 1px,transparent 1px);}
      </style></head><body><header><a href="#top">AURION</a></header><div class="ambient-grid"></div><main>Body</main></body></html>`;
      const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); });
      await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
      const addr = server.address() as { port: number };
      try {
        const issues = await withPlaywrightPage({ executablePath: browser.executablePath, viewport: { width: 1280, height: 800 } }, async (page) => {
          await page.goto(`http://127.0.0.1:${addr.port}/`, { waitUntil: 'load' });
          return page.evaluate(SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS) as Promise<string[]>;
        });
        expect(issues.some((m) => m.includes('ambient-grid'))).toBe(false);
      } finally {
        server.close();
      }
    }
  });
});
