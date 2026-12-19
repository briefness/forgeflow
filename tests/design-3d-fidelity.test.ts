import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractApprovedPrototypeContract } from '../src/core/design/prototype-sandbox.js';
import { runS2ArchDesign } from '../src/core/orchestration/stage-handlers.js';
import type { ProjectRecord, RunRecord } from '../src/core/types.js';
import { buildMotionKitCss, buildMotionKitJs } from '../src/core/profiles/motion-kit-template.js';
import { buildInlineUiKitBundleJs, buildUiKitJs } from '../src/core/profiles/ui-kit-template.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import { OVERLAP_AND_CLIP_AUDIT_JS } from '../src/core/qa/dom-geometry-checks.js';
import { auditPrototypeToProductionParity } from '../src/core/qa/pixel-parity.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
const write = (root: string, rel: string, content: string) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
};

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Design Prototype to Production 1:1 & 3D Fidelity Fixes', () => {
  it('ui-kit replaces empty <i> icon placeholders cleanly and intercepts programmatic select.value updates', () => {
    const uiJs = buildUiKitJs();
    expect(uiJs).toContain('host.replaceWith(svg)');
    expect(uiJs).toContain('icon-(12|14|16|18|20|24|28|32)');
    expect(uiJs).toContain("for (const prop of ['value', 'selectedIndex'])");
    expect(uiJs).toContain('set(v) { desc.set.call(this, v); syncLabel(); }');

    const bundle = buildInlineUiKitBundleJs();
    expect(bundle).toContain('syncNativeTheme,');
    expect(bundle).toContain('mountThemedSelects,');
  });

  it('motion-kit protects multi-child 3D stages, prevents transparent glare boxes, and syncs --tilt-x/--tilt-y/--spot-x', () => {
    const mCss = buildMotionKitCss();
    expect(mCss).not.toContain('[data-ff-3d-stage] > :first-child {');
    expect(mCss).toContain('[data-ff-3d-stage]:not(.ff-3d-stage-seamless) > :only-child:not(canvas)');
    expect(mCss).toContain('.ff-3d-stage-seamless canvas {');
    expect(mCss).toContain('[data-ff-svg-draw][data-ff-draw-len]');
    expect(mCss).toContain('html.motion-ready [data-ff-reveal]');

    const mJs = buildMotionKitJs();
    expect(mJs).toContain("document.documentElement.classList.add('motion-ready')");
    expect(mJs).toContain("card.style.setProperty('--tilt-x', rx)");
    expect(mJs).toContain("card.style.setProperty('--spot-x'");
    expect(mJs).toContain("bar.style.transform = `scaleX(");
    expect(mJs).toContain("card.style.setProperty('--ff-c3d-glare', isTransparentRig ? '0' : '0.85')");
    expect(mJs).toContain("const shapes = typeof el.getTotalLength === 'function'");
  });

  it('extractApprovedPrototypeContract locks CSS-3D vs WebGL mode and desktop .nav-toggle hiding', () => {
    const css3dProto = `
      <style>.nav-toggle { display: none; }</style>
      <div class="orbit-visual ff-3d-stage-seamless" data-ff-3d-stage><div class="orbit-scene" style="transform-style:preserve-3d"></div></div>
    `;
    const c1 = extractApprovedPrototypeContract(css3dProto);
    expect(c1).toContain('mode=PURE_CSS_3D_ZERO_CANVAS');
    expect(c1).toContain('Do NOT introduce `webgl-stage.js`');
    expect(c1).toContain('RESPONSIVE NAV LOCK');

    const webglProto = `<canvas data-ff-webgl="prism"></canvas>`;
    const c2 = extractApprovedPrototypeContract(webglProto);
    expect(c2).toContain('mode=DECLARATIVE_WEBGL_OR_GLOBE');
    expect(c2).toContain('webglPreset=prism');
  });

  it('pixel-parity catches unauthorized WebGL overlay on CSS 3D stage, isolation:isolate, and desktop .nav-toggle leak', () => {
    const ws = makeTemp('ff-parity-3d-');
    write(ws, '.pipeline/design-prototype.html', `
      <style>.nav-toggle { display: none; }</style>
      <header><nav><a href="#a">A</a><a href="#b">B</a><a href="#c">C</a><a href="#d">D</a></nav></header>
      <section><h1>Orbit</h1><div class="orbit-stage" data-ff-3d-stage></div></section>
    `);
    write(ws, 'public/index.html', `
      <header><nav><a href="#a">A</a><a href="#b">B</a><a href="#c">C</a><a href="#d">D</a></nav></header>
      <section><h1>Orbit</h1><div class="orbit-stage" data-ff-3d-stage></div></section>
    `);
    write(ws, 'public/styles.css', '.nav-toggle { display: inline-flex; }\n@media (max-width: 820px) { .nav-toggle { display: inline-flex; } }');
    write(ws, 'public/orbit-enhancements.css', '.orbit-stage { isolation: isolate; }');
    write(ws, 'public/app.js', "import('./webgl-stage.js').then((m) => m.mountWebglStage(cv, { preset: 'ambient' }));");

    const findings = auditPrototypeToProductionParity(ws, { forceCheck: true });
    const titles = findings.map((f) => f.title).join(' | ');
    expect(titles).toContain('擅自叠加了未授权的 WebGL/Globe Canvas 遮罩');
    expect(titles).toContain('isolation: isolate');
    expect(titles).toContain('.nav-toggle');

    // Clean check: fixing all 3 resolves findings completely
    write(ws, 'public/styles.css', '.nav-toggle { display: none; }\n@media (max-width: 820px) { .nav-toggle { display: inline-flex; } }');
    write(ws, 'public/orbit-enhancements.css', '.ff-input { min-height: 48px; }');
    write(ws, 'public/app.js', "import('./ui/orbit-3d-stage.js').then((m) => m.mountOrbit3dStage(stage));");
    expect(auditPrototypeToProductionParity(ws, { forceCheck: true })).toEqual([]);
  });

  it('dom-geometry-checks includes canvas occlusion, desktop hamburger leak, and toolbar alignment checks', () => {
    expect(OVERLAP_AND_CLIP_AUDIT_JS).toContain('preserve-3d');
    expect(OVERLAP_AND_CLIP_AUDIT_JS).toContain('移动端汉堡按钮 (.nav-toggle) 仍同时可见');
    expect(OVERLAP_AND_CLIP_AUDIT_JS).toContain('工具栏输入框标签发生异常断行膨胀');
    expect(OVERLAP_AND_CLIP_AUDIT_JS).toContain('水平工具栏同行控件垂直未对齐');
  });

  it('runs creative-director BEFORE solution-architect during S2_ARCH_DB', async () => {
    const ws = makeTemp('ff-s2-order-');
    const callOrder: string[] = [];
    const proj = {
      id: 'proj-order-1', name: 'Order Test', slug: 'order-test', requirement: '做一个现代官网',
      profileId: 'web-fullstack', runnerId: 'mock-api', workspacePath: ws, designMode: 'generate',
    } as unknown as ProjectRecord;
    const run = {
      id: 'run-order-1', projectId: proj.id, iterationNo: 1, maxRepairAttempts: 2, maxBudgetUsd: 5,
    } as unknown as RunRecord;
    const host = {
      runners: { get: () => ({ info: { kind: 'api' } }) },
      resolveBrownfieldContext: () => ({ isBrownfield: false }),
      recordAudit: () => {},
      appendLiveLog: () => {},
      assertRequiredFiles: () => {},
      invokeRunner: async (_p: unknown, _r: unknown, ctx: { role: string }) => {
        callOrder.push(ctx.role);
        if (ctx.role === 'creative-director') {
          write(ws, '.pipeline/design-prototype.html', '<!doctype html><html><body><h1>Orbit</h1><main>'.padEnd(1000, ' ') + '</main></body></html>');
        }
        if (ctx.role === 'solution-architect') {
          // Verify prototype already exists on disk when architect runs!
          expect(fs.existsSync(path.join(ws, '.pipeline/design-prototype.html'))).toBe(true);
          write(ws, '.pipeline/02-spec.md', '# Spec\nAligned with prototype.');
        }
        return { summary: `${ctx.role} done`, filesWritten: [], rawOutput: '' };
      },
    } as unknown as Parameters<typeof runS2ArchDesign>[0];

    await runS2ArchDesign(host, proj, run, webFullstackProfile, null, new AbortController().signal);
    expect(callOrder.indexOf('creative-director')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('solution-architect')).toBeGreaterThan(callOrder.indexOf('creative-director'));
  });
});
