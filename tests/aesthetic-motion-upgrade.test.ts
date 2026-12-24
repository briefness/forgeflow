import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { compileBespokeDesignBrief } from '../src/core/design-brief.js';
import { EDITORIAL_RECIPES, resolveEditorialRecipe } from '../src/core/design/editorial-recipes.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import { UX_FLOW_PATTERNS, resolveUxFlowBlueprints } from '../src/core/design/ux-flow-patterns.js';
import {
  buildInlineMotionKitBundleJs,
  buildMotionKitCss,
  buildMotionKitJs,
  buildWebglStageJs,
} from '../src/core/profiles/motion-kit-template.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';

function stripEsmForVm(src: string): string {
  return src
    .replace(/^\s*import\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?function\b|const\b)/gm, '');
}

describe('cross-disciplinary aesthetic, UX-flow, Codrops motion & Shadertoy upgrade', () => {
  it('compiles motion-kit, inline bundle, and extended WebGL stage JS cleanly with zero XSS sinks', () => {
    for (const [label, src] of [
      ['motion-kit.js', stripEsmForVm(buildMotionKitJs())],
      ['inline-motion-bundle.js', buildInlineMotionKitBundleJs()],
      ['webgl-stage.js', stripEsmForVm(buildWebglStageJs())],
    ] as const) {
      expect(() => new vm.Script(src, { filename: label }), `${label} syntax`).not.toThrow();
      expect(src, `${label} innerHTML`).not.toMatch(/\.innerHTML\s*[+]?=/);
      expect(src, `${label} eval`).not.toMatch(/\beval\s*\(/);
      expect(src, `${label} new Function`).not.toMatch(/\bnew\s+Function\s*\(/);
    }

    const inline = buildInlineMotionKitBundleJs();
    for (const fn of [
      'mountLineMaskReveals',
      'mountHoverPreview',
      'mountCardStack',
      'mountChapterStage',
      'mountStateSvgMachines',
      'mountCodropsPrimitives',
    ]) {
      expect(inline).toContain(fn);
    }
  });

  it('ships executable editorial layout CSS, Codrops primitives CSS, and reduced-motion overrides', () => {
    const css = buildMotionKitCss();
    for (const r of EDITORIAL_RECIPES) {
      expect(css, `missing .${r.cssClass}`).toContain(`.${r.cssClass}`);
    }
    for (const sel of [
      '[data-ff-line-mask]',
      '.ff-hover-preview-card',
      '[data-ff-card-stack]',
      '[data-ff-chapter-stage]',
      '[data-ff-state-svg]',
    ]) {
      expect(css, `missing ${sel}`).toContain(sel);
    }
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('.ff-lm-inner');
  });

  it('ships all 4 Shadertoy-caliber pure-math GLSL presets with polarity, ACES, and dithering', () => {
    const gl = buildWebglStageJs();
    for (const preset of ['caustics', 'iridescent', 'contour', 'halftone']) {
      expect(gl).toContain(`preset === '${preset}'`);
    }
    expect(gl).toContain('acesToneMap');
    expect(gl).toContain('ditherGrain');
    expect(gl).toContain('modeAlphaScale()');
  });

  it('routes cross-disciplinary editorial recipes and Mobbin/Pageflows UX flows deterministically', () => {
    expect(resolveEditorialRecipe('极简时尚买手店 lookbook 官网').id).toBe('ssense-monochrome-gallery');
    expect(resolveEditorialRecipe('精品建筑酒店官网与画册').id).toBe('kinfolk-archival-editorial');
    expect(resolveEditorialRecipe('独立创意工作室 zine 刊物站').id).toBe('its-nice-that-zine-grid');
    expect(resolveEditorialRecipe('字体排印大会官网 typography').id).toBe('fonts-in-use-typographic-poster');
    expect(resolveEditorialRecipe('精选灵感目录网站').id).toBe('minimal-gallery-index');
    expect(resolveEditorialRecipe('企业 ERP 财务报销后台').id).toBe('precision-instrument-deck');
    expect(resolveEditorialRecipe('时尚穿搭精品店', null, 'miniprogram').id).toBe('precision-instrument-deck');

    const mobileFlows = resolveUxFlowBlueprints('手冲咖啡点单搜索下单小程序', 'miniprogram');
    expect(mobileFlows.every((f) => f.terminalScope !== 'web')).toBe(true);
    expect(mobileFlows.some((f) => f.id === 'mobile-search-filter-skeleton-empty')).toBe(true);
    expect(UX_FLOW_PATTERNS.length).toBeGreaterThanOrEqual(10);

    const brief = compileBespokeDesignBrief({
      projectName: 'Kuro Archive',
      requirement: '极简时尚买手店 lookbook 官网',
      workspacePath: '',
      usesBuiltinUiKit: true,
      uiLibraryName: 'Built-in UI Kit',
      cssLibraryName: 'Open Props',
      cssLibraryShortName: 'Open Props',
    });
    expect(brief.editorialRecipe.id).toBe('ssense-monochrome-gallery');
    expect(brief.promptBlock).toContain('.ff-editorial-ssense');
    expect(brief.promptBlock).toContain('[data-ff-line-mask]');
    expect(brief.promptBlock).toContain('UX FLOWS (REQUIRED)');
  });

  it('enforces static integrity guards against external motion CDNs, invalid WebGL presets, and scroll layout thrashing', () => {
    const cdnHtml = '<!doctype html><html><head></head><body><main><h1>Hi</h1><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script></main></body></html>';
    const cdnRes = inspectPrototypeStaticIntegrity(cdnHtml);
    expect(cdnRes.violations.some((v) => v.includes('OFFLINE_EXTERNAL_MOTION_CDN'))).toBe(true);

    const badPresetHtml = '<!doctype html><html><head></head><body><main><h1>Hi</h1><canvas data-ff-webgl="unicorn-blob"></canvas></main></body></html>';
    const badPresetRes = inspectPrototypeStaticIntegrity(badPresetHtml);
    expect(badPresetRes.hasFatalSyntaxOrTagError).toBe(true);
    expect(badPresetRes.violations.some((v) => v.includes('INVALID_WEBGL_PRESET'))).toBe(true);

    const thrashHtml = `<!doctype html><html><head></head><body><main><h1>Hi</h1><script>window.addEventListener('scroll', () => { const r = document.body.getBoundingClientRect(); console.log(r.top); });</script></main></body></html>`;
    const thrashRes = inspectPrototypeStaticIntegrity(thrashHtml);
    expect(thrashRes.violations.some((v) => v.includes('PERF_SCROLL_LAYOUT_THRASH'))).toBe(true);

    const cleanHtml = '<!doctype html><html><head></head><body><main class="ff-editorial-ssense"><h1 data-ff-line-mask>Archive</h1><canvas data-ff-webgl="caustics"></canvas></main></body></html>';
    const cleanRes = inspectPrototypeStaticIntegrity(cleanHtml);
    expect(cleanRes.valid).toBe(true);
  });

  it('aligns [data-ff-tabs] .ff-tab-indicator corners cleanly and never renders a ghost box behind author pills', async () => {
    const css = buildMotionKitCss();
    const inline = buildInlineMotionKitBundleJs();
    expect(css).toContain('box-sizing: border-box');
    expect(inline).not.toContain('scale(${(tr.width / br.width)');
    expect(inline).toContain('bar.clientLeft');
    expect(inline).toContain('hasVisibleBg');
    expect(inline).toContain('ts.borderRadius');

    if (!detectBrowserToolchain(true).available) return;
    await withPlaywrightPage({ viewport: { width: 1024, height: 600 } }, async (page) => {
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>
        ${css}
        body { background: #10110d; color: #fff; padding: 40px; font-family: system-ui, sans-serif; }
        .pill-bar { display: inline-flex; padding: 4px; border: 1px solid rgba(255,255,255,0.2); border-radius: 999px; gap: 2px; }
        .pill-bar button { border: 0; border-radius: 999px; padding: 8px 18px; background: transparent; color: #aaa; font-size: 14px; }
        #author-bar button[aria-selected="true"] { background: #d7ff3f; color: #0a0b08; font-weight: 700; }
      </style></head><body>
        <div id="author-bar" class="pill-bar" data-ff-tabs role="tablist">
          <span class="tab-pill" aria-hidden="true"></span>
          <button type="button" role="tab" aria-selected="true">全部资产</button>
          <button type="button" role="tab" aria-selected="false">我的自选</button>
        </div>
        <div id="opaque-bar" class="pill-bar" data-ff-tabs role="tablist">
          <button type="button" role="tab" aria-selected="true" style="background:#d7ff3f;color:#0a0b08;">全部资产</button>
          <button type="button" role="tab" aria-selected="false">我的自选</button>
        </div>
        <div id="transparent-bar" class="pill-bar" data-ff-tabs role="tablist">
          <button type="button" role="tab" aria-selected="true">全部资产</button>
          <button type="button" role="tab" aria-selected="false">我的自选</button>
        </div>
        <script>${inline}</script>
      </body></html>`;
      await page.setContent(html, { waitUntil: 'load' });
      await page.waitForTimeout(300);

      const metrics = await page.evaluate(() => {
        const authorHasGhost = Boolean(document.querySelector('#author-bar > .ff-tab-indicator'));
        const opaqueInd = document.querySelector('#opaque-bar > .ff-tab-indicator') as HTMLElement | null;
        const opaqueOpacity = opaqueInd ? getComputedStyle(opaqueInd).opacity : '0';

        const tBar = document.getElementById('transparent-bar')!;
        const tBtn = tBar.querySelector('button[aria-selected="true"]')!;
        const tInd = tBar.querySelector('.ff-tab-indicator') as HTMLElement;
        const br = tBtn.getBoundingClientRect();
        const ir = tInd.getBoundingClientRect();
        const irRadius = getComputedStyle(tInd).borderRadius;
        return {
          authorHasGhost,
          opaqueOpacity,
          irRadius,
          dx: Math.abs(ir.left - br.left),
          dy: Math.abs(ir.top - br.top),
          dw: Math.abs(ir.width - br.width),
          dh: Math.abs(ir.height - br.height),
        };
      });

      expect(metrics.authorHasGhost).toBe(false);
      expect(Number(metrics.opaqueOpacity)).toBe(0);
      expect(metrics.irRadius).toBe('999px');
      expect(metrics.dx).toBeLessThanOrEqual(0.5);
      expect(metrics.dy).toBeLessThanOrEqual(0.5);
      expect(metrics.dw).toBeLessThanOrEqual(1);
      expect(metrics.dh).toBeLessThanOrEqual(1);
    });
  }, 30_000);
});
