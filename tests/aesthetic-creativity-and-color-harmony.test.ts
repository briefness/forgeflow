import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  selectHarmonious3dPreset,
  synthesizeDynamicAestheticDirection,
} from '../src/core/design/aesthetic-director.js';
import {
  auditRenderedPixelColorHarmony,
  creativityTierOf,
  evaluateTokenColorHarmony,
  hexToOklch,
  oklchToHex,
} from '../src/core/design/color-harmony.js';
import { prepareSandboxedPrototypeHtml } from '../src/core/design/prototype-sandbox.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import { buildCodropsMotionCss, buildCodropsMotionJs } from '../src/core/profiles/kits/motion-kit-codrops.js';
import { buildWebglStageJs } from '../src/core/profiles/kits/webgl-stage-template.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];
function makeTmpDir(prefix = 'ff-creativity-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSolidPng(filePath: string, width: number, height: number, rgb: [number, number, number]): void {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = rgb[0];
    png.data[i * 4 + 1] = rgb[1];
    png.data[i * 4 + 2] = rgb[2];
    png.data[i * 4 + 3] = 255;
  }
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('OKLCH color physics & rendered pixel saturation audit', () => {
  it('round-trips sRGB hex <-> OKLCH accurately', () => {
    for (const hex of ['#0f172a', '#f8fafc', '#2563eb', '#10b981']) {
      const ok = hexToOklch(hex)!;
      expect(ok).not.toBeNull();
      const back = oklchToHex(ok.l, ok.c, ok.h);
      const backOk = hexToOklch(back)!;
      expect(Math.abs(backOk.l - ok.l)).toBeLessThan(0.02);
      expect(Math.abs(backOk.c - ok.c)).toBeLessThan(0.02);
    }
  });

  it('catches low button contrast, muted contrast, and muddy dark/light neutrals', () => {
    const clean = evaluateTokenColorHarmony({
      bg: '#090a0d', surface: '#12141a', text: '#f1f5f9', textMuted: '#94a3b8',
      primary: '#2dd4bf', onPrimary: '#042f2e',
    });
    expect(clean).toEqual([]);

    const badBtn = evaluateTokenColorHarmony({
      bg: '#090a0d', surface: '#12141a', text: '#f1f5f9', textMuted: '#94a3b8',
      primary: '#e5ff54', onPrimary: '#ffffff',
    });
    expect(badBtn.some((v) => v.includes('[COLOR_CONTRAST_BUTTON]'))).toBe(true);

    const badMuted = evaluateTokenColorHarmony({
      bg: '#090a0d', surface: '#12141a', text: '#f1f5f9', textMuted: '#2a2d35',
    });
    expect(badMuted.some((v) => v.includes('[COLOR_CONTRAST_MUTED]'))).toBe(true);

    const muddyDark = evaluateTokenColorHarmony({
      bg: '#163d12', surface: '#1f4d18', text: '#f1f5f9',
    }, { creativity: 50 });
    expect(muddyDark.some((v) => v.includes('[COLOR_MUDDY_NEUTRAL]'))).toBe(true);
  });

  it('audits rendered PNG saturation according to designCreativity threshold', () => {
    const dir = makeTmpDir();
    const cleanPng = path.join(dir, 'clean.png');
    const vividPng = path.join(dir, 'vivid.png');
    writeSolidPng(cleanPng, 120, 80, [15, 18, 24]);

    // 32% saturated neon cyan pixels
    const png = new PNG({ width: 100, height: 100 });
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) {
        const idx = (y * 100 + x) * 4;
        const isVivid = y < 32;
        png.data[idx] = isVivid ? 0 : 12;
        png.data[idx + 1] = isVivid ? 240 : 14;
        png.data[idx + 2] = isVivid ? 255 : 18;
        png.data[idx + 3] = 255;
      }
    }
    fs.writeFileSync(vividPng, PNG.sync.write(png));

    expect(auditRenderedPixelColorHarmony(cleanPng, { creativity: 50 }).passed).toBe(true);
    expect(auditRenderedPixelColorHarmony(vividPng, { creativity: 50 }).passed).toBe(false);
    expect(auditRenderedPixelColorHarmony(vividPng, { creativity: 95 }).passed).toBe(true);
    expect(auditRenderedPixelColorHarmony(vividPng, { creativity: 20, hasReferenceImages: true }).passed).toBe(true);
    expect(creativityTierOf(20)).toBe('precision');
    expect(creativityTierOf(50)).toBe('balanced');
    expect(creativityTierOf(85)).toBe('avant-garde');
  });
});

describe('Parametric 3D rotation & designCreativity direction', () => {
  it('rotates WebGL presets cleanly across sibling workspaces via usedShaders', () => {
    const first = selectHarmonious3dPreset({
      domainContext: 'AI developer cloud engine',
      polarity: 'dark',
      typographyVoice: 'geometric-precision-sans',
    });
    const second = selectHarmonious3dPreset({
      domainContext: 'AI developer cloud engine',
      polarity: 'dark',
      typographyVoice: 'geometric-precision-sans',
      usedShaders: new Set([first.preset]),
    });
    expect(second.preset).not.toBe(first.preset);
  });

  it('switches motionLevel and hue spread directive across creativity 20 / 50 / 90', () => {
    const ws = makeTmpDir();
    const low = synthesizeDynamicAestheticDirection({
      projectName: 'Studio Docs', requirement: '开发一个极简产品官网与文档站', workspacePath: ws,
      isMobileTerminal: false, motionBudgetTier: 'functional-product', designCreativity: 20,
    });
    const high = synthesizeDynamicAestheticDirection({
      projectName: 'Studio Docs', requirement: '开发一个极简产品官网与文档站', workspacePath: ws,
      isMobileTerminal: false, motionBudgetTier: 'functional-product', designCreativity: 90,
    });
    expect(low.motionLevel).toBe('micro-functional');
    expect(high.motionLevel).toBe('spatial-3d');
    expect(high.promptBlock).toContain('avant-garde');
    expect(high.promptBlock).toContain('polyhedron');
  });

  it('emits particles & polyhedron shaders with parametric uniforms and passes static validation', () => {
    const js = buildWebglStageJs();
    expect(js).toContain("preset === 'particles'");
    expect(js).toContain("preset === 'polyhedron'");
    expect(js).toContain('uMaterial');
    expect(js).toContain('uSpeed');
    expect(js).toContain('uDensity');
    expect(js).toContain('dataset.ffMaterial');

    const okHtml = `<!doctype html><html><head><style>:root{--ff-color-bg:#090a0d;--ff-color-text:#f8fafc}</style></head><body><canvas data-ff-webgl="polyhedron" data-ff-material="titanium" data-ff-speed="0.8" data-ff-density="1.2"></canvas></body></html>`;
    const rep = inspectPrototypeStaticIntegrity(okHtml);
    expect(rep.violations.filter((v) => v.includes('INVALID_WEBGL_PRESET'))).toEqual([]);
  });
});

describe('Compositor-thread motion primitives & sandbox auto-injection', () => {
  it('includes progressive scroll-timeline CSS, odometer, pill tabs, and spring sheets with zero innerHTML', () => {
    const css = buildCodropsMotionCss();
    expect(css).toContain('@supports (animation-timeline: view())');
    expect(css).toContain('[data-ff-scroll-explode]');
    expect(css).toContain('.ff-odo-strip');
    expect(css).toContain('[data-ff-pill-tabs]');
    expect(css).toContain('[data-ff-spring-sheet]');

    const js = buildCodropsMotionJs();
    expect(js).toContain('mountOdometerTickers');
    expect(js).toContain('mountPillTabs');
    expect(js).toContain('mountSpringSheets');
    expect(js).not.toMatch(/\.innerHTML\s*=/);

    const ws = makeTmpDir();
    const html = `<!doctype html><html><head></head><body><span data-ff-odometer="1280">1280</span></body></html>`;
    const bundled = prepareSandboxedPrototypeHtml(ws, html);
    expect(bundled).toContain('id="ff-motion-kit-css"');
    expect(bundled).toContain('id="ff-motion-kit-runtime"');
  });
});

describe('designCreativity persistence via DB & REST API', () => {
  it('defaults to 50, persists updates, and clamps out-of-range values to [0, 100]', async () => {
    const root = makeTmpDir('ff-srv-cre-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const c1 = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ name: 'Default App', requirement: '做一个极简任务管理工具', requestedProfileId: 'web-fullstack', runnerId: 'builtin-sandbox', autoStart: false }),
      }).then((r) => r.json() as Promise<{ project: { id: string; designCreativity: number } }>);
      expect(c1.project.designCreativity).toBe(50);

      const c2 = await fetch(`${base}/api/projects/${c1.project.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ designCreativity: 135 }),
      }).then((r) => r.json() as Promise<{ project: { designCreativity: number } }>);
      expect(c2.project.designCreativity).toBe(100);

      const c3 = await fetch(`${base}/api/projects/${c1.project.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ designCreativity: -12 }),
      }).then((r) => r.json() as Promise<{ project: { designCreativity: number } }>);
      expect(c3.project.designCreativity).toBe(0);
    } finally {
      await app.gracefulShutdown('TEST');
    }
  });
});

describe('Deep root-cause fixes for repetitive Linen-Terracotta style & adjustable 0-100 creativity', () => {
  it('1. routes BTC/交易平台 out of calm-saas-workbench, detects backgroundColor & CSS aliases for polarity alternation, propagates ideation colors without Palette Seed contradiction, and differentiates 0-100 creativity on mobile/miniprogram', async () => {
    const { resolveDynamicAestheticBlueprint } = await import('../src/core/aesthetic-taxonomy.js');
    const { collectRecentDesignFingerprints, compileBespokeDesignBrief } = await import('../src/core/design-brief.js');
    const { hueDistanceDeg, hexToHueSaturation } = await import('../src/core/design/aesthetic-director.js');
    const {
      loadIdeationSession,
      runVerbalizedIdeationPrepass,
      sampleCandidatesByCreativity,
    } = await import('../src/core/design/ideation-sampler.js');

    // A. Taxonomy: "BTC交易平台" / "微信小程序：BTC交易平台" must match obsidian-web3-liquidity, NOT calm-saas-workbench
    expect(resolveDynamicAestheticBlueprint('微信小程序：BTC交易平台').family.id).toBe('obsidian-web3-liquidity');
    expect(resolveDynamicAestheticBlueprint('BTC交易平台web端').family.id).toBe('obsidian-web3-liquidity');

    // B. Cross-project fingerprint reader must parse `tokens.backgroundColor` and `--ff-canvas` / `--ff-brand` / `--ff-color-porcelain` so polarity is 'light', NEVER 'unknown'
    const wsRoot = makeTmpDir('ff-btc-siblings-');
    const ws1 = path.join(wsRoot, 'btc-a608');
    const ws2 = path.join(wsRoot, 'btc-web-5e89');
    const ws3 = path.join(wsRoot, 'btc-4892');
    for (const d of [ws1, ws2, ws3]) fs.mkdirSync(path.join(d, '.pipeline'), { recursive: true });

    fs.writeFileSync(
      path.join(ws1, '.pipeline/design-spec.json'),
      JSON.stringify({ tokens: { primaryColor: '#0071e3', backgroundColor: '#f6f6f4', accentColor: '#0d9488' } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws1, '.pipeline/design-tokens.css'),
      ':root { --ff-color-porcelain: #fbfbfd; --ff-color-brand: #0071e3; }\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws2, '.pipeline/design-spec.json'),
      JSON.stringify({ tokens: { primaryColor: '#c84b31', backgroundColor: '#f6f6f4', accentColor: '#0d9488' } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws2, '.pipeline/design-tokens.css'),
      ':root { --ff-canvas: #f5f2ec; --ff-brand: #c8643c; }\n',
      'utf8',
    );

    const recentFps = collectRecentDesignFingerprints(ws3);
    expect(recentFps.length).toBe(2);
    expect(recentFps.every((fp) => fp.polarity === 'light' && fp.bgHex !== null)).toBe(true);

    // C. Creativity sampling & polarity alternation on exact btc-4892 candidates:
    //    After 2 consecutive light projects, creativity=50 MUST NOT pick a 3rd light candidate (v2) when v1/v3 dark candidates are available!
    const btcCandidates = [
      { id: 'v1', title: '深空金融终端', typicalityProb: 0.34, physicalMetaphor: '高对比暗色机构屏幕', polarity: 'dark' as const, primaryHueDeg: 214, primaryHex: '#4c8dff', bgHex: '#070b12', accentHex: '#35d399', heroComposition: 'mobile-native-card-stream' as const, surfaceArchetype: 'tactile-elevated' as const, typographyVoice: 'geometric-precision-sans' as const, displayFontId: 'space-grotesk' as const, signatureArtifact: { name: '波动棱镜', interactionModel: '拖动缩放', renderer: '2d-canvas' as const }, rationale: '主流暗色' },
      { id: 'v2', title: '日光资产舞台', typicalityProb: 0.28, physicalMetaphor: '明亮磨砂玻璃展台', polarity: 'light' as const, primaryHueDeg: 222, primaryHex: '#2456f6', bgHex: '#f5f7fb', accentHex: '#f7931a', heroComposition: 'mobile-native-card-stream' as const, surfaceArchetype: 'tactile-elevated' as const, typographyVoice: 'geometric-precision-sans' as const, displayFontId: 'space-grotesk' as const, signatureArtifact: { name: '光晕币环', interactionModel: '滑动切换', renderer: 'svg-craft' as const }, rationale: '浅色舞台' },
      { id: 'v3', title: '流动盘口晶格', typicalityProb: 0.16, physicalMetaphor: '透明流体深度地形', polarity: 'dark' as const, primaryHueDeg: 168, primaryHex: '#37e2b5', bgHex: '#06100f', accentHex: '#ffb454', heroComposition: 'mobile-native-card-stream' as const, surfaceArchetype: 'tactile-elevated' as const, typographyVoice: 'geometric-precision-sans' as const, displayFontId: 'jetbrains-mono' as const, signatureArtifact: { name: '深度切片', interactionModel: '横向扫描', renderer: '2d-canvas' as const }, rationale: '长尾暗色' },
      { id: 'v4', title: '银版编辑行情', typicalityProb: 0.12, physicalMetaphor: '财经周刊银色版面', polarity: 'light' as const, primaryHueDeg: 38, primaryHex: '#9a6718', bgHex: '#f3f0e8', accentHex: '#1e4d45', heroComposition: 'mobile-native-card-stream' as const, surfaceArchetype: 'tactile-elevated' as const, typographyVoice: 'tabular-instrument-mono' as const, displayFontId: 'instrument-serif' as const, signatureArtifact: { name: '轨道星图', interactionModel: '拖动时间轴', renderer: 'svg-craft' as const }, rationale: '财经编辑' },
      { id: 'v5', title: '模块索引交易台', typicalityProb: 0.10, physicalMetaphor: '瑞士国际主义索引墙', polarity: 'dark' as const, primaryHueDeg: 280, primaryHex: '#a78bfa', bgHex: '#0a0a0d', accentHex: '#d8ff4a', heroComposition: 'mobile-native-card-stream' as const, surfaceArchetype: 'tactile-elevated' as const, typographyVoice: 'tabular-instrument-mono' as const, displayFontId: 'jetbrains-mono' as const, signatureArtifact: { name: '仓位索引器', interactionModel: '切换视图', renderer: 'svg-craft' as const }, rationale: '先锋长尾' },
    ];
    const pickedBalancedAfterTwoLights = sampleCandidatesByCreativity(btcCandidates, 50, recentFps, 1);
    expect(pickedBalancedAfterTwoLights[0]!.polarity).toBe('dark');

    // Persisted ideation session keeps candidates[0] aligned with primaryCandidate so checkpoint resume never reverts to an unselected item
    const prepass = await runVerbalizedIdeationPrepass({
      projectName: 'BTC交易平台',
      requirement: '微信小程序：BTC交易平台',
      workspacePath: ws3,
      formFactor: 'miniprogram',
      isMobile: true,
      creativity: 92,
      recentFingerprints: recentFps,
      count: 3,
      callJsonLlm: async () => JSON.stringify({ candidates: btcCandidates }),
    });
    expect(prepass.primaryCandidate.typicalityProb).toBeLessThanOrEqual(0.16);
    expect(loadIdeationSession(ws3)?.candidates[0]?.title).toBe(prepass.primaryCandidate.title);

    // D. Ideation palette propagation & OKLCH hue de-collision:
    //    Even if a light candidate proposes a blue (#2456f6, ~222°) or terracotta (#c8643c, ~14°) colliding with ws1 (#0071e3) & ws2 (#c84b31),
    //    compileBespokeDesignBrief de-collides the primary hue (>= 38° away from recent hues), propagates the actual palette into BOTH IDEATION and Palette Seed,
    //    and never leaks raw-linen-terracotta (#c84b31) or contradicts Avoid [...]!
    const brief = compileBespokeDesignBrief({
      projectName: 'BTC交易平台',
      requirement: '微信小程序：BTC交易平台',
      workspacePath: ws3,
      designCreativity: 60,
      ideationCandidate: btcCandidates[1]!, // v2 light (#2456f6, colliding with ws1 #0071e3!)
      terminalFormFactor: 'miniprogram',
      usesBuiltinUiKit: false,
      uiLibraryName: 'Taro',
      cssLibraryName: 'WXSS',
      cssLibraryShortName: 'WXSS',
    });
    const finalHue = hexToHueSaturation(brief.frozenBrief.palette.primary)?.hue ?? 0;
    const ws1Hue = hexToHueSaturation('#0071e3')!.hue;
    const ws2Hue = hexToHueSaturation('#c8643c')!.hue;
    expect(hueDistanceDeg(finalHue, ws1Hue)).toBeGreaterThanOrEqual(38);
    expect(hueDistanceDeg(finalHue, ws2Hue)).toBeGreaterThanOrEqual(38);
    expect(brief.promptBlock).toContain(brief.frozenBrief.palette.primary);
    expect(brief.promptBlock).not.toContain('Raw Linen & Kiln Terracotta');

    // E. Adjustable creativity (20 vs 50 vs 85 vs 98) produces genuinely distinct directives on miniprogram & mobile-cross
    const mp20 = synthesizeDynamicAestheticDirection({
      projectName: 'BTC小程序', requirement: '微信小程序：BTC交易平台', workspacePath: ws3,
      isMobileTerminal: true, terminalFormFactor: 'miniprogram', motionBudgetTier: 'functional-product', designCreativity: 20,
    });
    const mp50 = synthesizeDynamicAestheticDirection({
      projectName: 'BTC小程序', requirement: '微信小程序：BTC交易平台', workspacePath: ws3,
      isMobileTerminal: true, terminalFormFactor: 'miniprogram', motionBudgetTier: 'functional-product', designCreativity: 50,
    });
    const mp95 = synthesizeDynamicAestheticDirection({
      projectName: 'BTC小程序', requirement: '微信小程序：BTC交易平台', workspacePath: ws3,
      isMobileTerminal: true, terminalFormFactor: 'miniprogram', motionBudgetTier: 'functional-product', designCreativity: 95,
    });
    expect(mp20.promptBlock).not.toBe(mp50.promptBlock);
    expect(mp50.promptBlock).not.toBe(mp95.promptBlock);
    expect(mp95.promptBlock).toMatch(/avant-garde|unbounded/i);
  });
});
