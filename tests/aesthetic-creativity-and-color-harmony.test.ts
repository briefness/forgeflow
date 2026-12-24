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
