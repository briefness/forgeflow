import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareSandboxedPrototypeHtml } from '../src/core/design/prototype-sandbox.js';
import { OVERLAP_AND_CLIP_AUDIT_JS } from '../src/core/qa/dom-geometry-checks.js';
import { auditPrototypeToProductionParity } from '../src/core/qa/pixel-parity.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('UI Kit & Editorial Layout Fidelity (real Chromium)', () => {
  it('keeps editorial table full-width, preserves positioned search/select <i> icons, and renders single select chevron', async () => {
    const browser = detectBrowserToolchain(true);
    if (!browser.available || !browser.executablePath) return;

    const ws = makeTemp('ff-ui-fidelity-');
    const rawHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Fidelity Test</title>
  <style>
    :root {
      color-scheme: dark;
      --ff-color-bg: #0c0e0a;
      --ff-color-surface: #141812;
      --ff-color-surface-soft: #1a1f17;
      --ff-color-text: #f3f7ee;
      --ff-color-text-muted: #98a293;
      --ff-color-text-subtle: #6e7869;
      --ff-color-border: rgba(255, 255, 255, 0.12);
      --ff-color-primary: #d7ff3f;
      --ff-color-on-primary: #0b0e09;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 32px; background: var(--ff-color-bg); color: var(--ff-color-text); font-family: system-ui, sans-serif; }
    .market-shell { border: 1px solid var(--ff-color-border); border-radius: 20px; background: var(--ff-color-surface); overflow: hidden; }
    .market-toolbar { display: grid; grid-template-columns: minmax(230px, 1fr) auto auto auto; gap: 12px; align-items: center; padding: 18px; border-bottom: 1px solid var(--ff-color-border); }
    .search-wrap { position: relative; display: flex; align-items: center; min-width: 0; }
    .search-wrap i { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); color: var(--ff-color-text-subtle); pointer-events: none; width: 16px; height: 16px; }
    .ff-input, .ff-select { width: 100%; min-height: 44px; border: 1px solid var(--ff-color-border); border-radius: 13px; background: #141812; color: var(--ff-color-text); font-size: 14px; }
    .ff-input { padding: 10px 14px 10px 43px; }
    .select-wrap { position: relative; display: flex; align-items: center; min-width: 170px; }
    .select-wrap > i { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); color: var(--ff-color-text-subtle); pointer-events: none; width: 15px; height: 15px; }
    .ff-select { appearance: none; padding: 10px 36px 10px 13px; cursor: pointer; }
    .ff-tabs { display: inline-flex; align-items: center; gap: 2px; padding: 4px; border: 1px solid var(--ff-color-border); border-radius: 999px; background: #0c0e0a; }
    .ff-tab { min-height: 36px; padding: 7px 14px; border: 0; border-radius: 999px; background: transparent; color: var(--ff-color-text-muted); font-size: 12.5px; }
    .ff-tab[aria-selected="true"] { background: var(--ff-color-primary); color: var(--ff-color-on-primary); font-weight: 600; }
    .table-wrap { overflow-x: auto; }
    .ff-table { width: 100%; min-width: 960px; border-collapse: collapse; }
    .ff-table th, .ff-table td { padding: 12px 16px; border-bottom: 1px solid var(--ff-color-border); text-align: left; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
  </style>
</head>
<body>
  <div class="market-shell">
    <div class="market-toolbar">
      <label class="search-wrap">
        <span class="sr-only">搜索</span>
        <i data-ff-icon="search"></i>
        <input id="asset-search" class="ff-input" type="search" placeholder="搜索名称或符号" />
      </label>
      <div class="ff-tabs" data-ff-tabs role="tablist">
        <button class="ff-tab" type="button" role="tab" aria-selected="true">全部资产</button>
        <button class="ff-tab" type="button" role="tab" aria-selected="false">我的自选</button>
      </div>
      <label class="select-wrap" id="custom-select-wrap">
        <span class="sr-only">领域</span>
        <select class="ff-select" id="category-filter">
          <option value="all">全部领域</option>
          <option value="layer1">Layer 1</option>
        </select>
        <i data-ff-icon="chevron-down"></i>
      </label>
      <label class="select-wrap" id="plain-select-wrap">
        <span class="sr-only">排序</span>
        <select class="ff-select" id="sort-filter">
          <option value="rank">默认排序</option>
          <option value="price">按价格</option>
        </select>
      </label>
    </div>
    <div class="table-wrap" id="table-wrap">
      <table class="ff-table ff-editorial-index" id="market-table">
        <thead><tr><th>编号</th><th>资产</th><th>领域</th><th>年份</th><th>价格</th><th>24h</th><th>操作</th></tr></thead>
        <tbody>
          <tr><td>01</td><td>NOVA 星垣</td><td>生态应用</td><td>2025</td><td>$0.0842</td><td>+8.42%</td><td><button class="ff-btn ff-btn-ghost ff-btn-sm" type="button">提醒</button></td></tr>
          <tr><td>02</td><td>Bitcoin</td><td>价值网络</td><td>2009</td><td>$67420.18</td><td>+2.14%</td><td><button class="ff-btn ff-btn-ghost ff-btn-sm" type="button">提醒</button></td></tr>
        </tbody>
      </table>
    </div>
  </div>
</body>
</html>`;

    const prepared = prepareSandboxedPrototypeHtml(ws, rawHtml);
    const metrics = await withPlaywrightPage(
      { executablePath: browser.executablePath, viewport: { width: 1440, height: 900 } },
      async (page) => {
        await page.setContent(prepared, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(120);
        return page.evaluate((auditCode) => {
          const table = document.getElementById('market-table')!;
          const wrap = document.getElementById('table-wrap')!;
          const thead = table.querySelector('thead')!;
          const tbody = table.querySelector('tbody')!;
          const tr = table.getBoundingClientRect();
          const wr = wrap.getBoundingClientRect();
          const thr = thead.getBoundingClientRect();
          const tbr = tbody.getBoundingClientRect();

          const searchInput = document.getElementById('asset-search')!;
          const searchIcon = searchInput.parentElement!.querySelector('[data-ff-icon="search"]')!;
          const sir = searchInput.getBoundingClientRect();
          const icr = searchIcon.getBoundingClientRect();

          const customWrap = document.getElementById('custom-select-wrap')!;
          const customDisplay = customWrap.querySelector('.ff-select-display')!;
          const customCaret = customWrap.querySelector('[data-ff-icon="chevron-down"]')!;
          const cwr = customWrap.getBoundingClientRect();
          const cdr = customDisplay.getBoundingClientRect();
          const ccr = customCaret.getBoundingClientRect();

          const plainWrap = document.getElementById('plain-select-wrap')!;
          const plainDisplay = plainWrap.querySelector('.ff-select-display')!;
          const plainCarets = plainDisplay.querySelectorAll('.ff-select-caret');
          const pdr = plainDisplay.getBoundingClientRect();
          const pcr = plainCarets[0]?.getBoundingClientRect();

          // eslint-disable-next-line no-eval
          const auditIssues = eval(auditCode) as string[];

          return {
            tableDisplay: getComputedStyle(table).display,
            tableWidth: tr.width,
            wrapWidth: wr.width,
            theadWidth: thr.width,
            tbodyWidth: tbr.width,
            searchIconLeft: icr.left - sir.left,
            searchIconRight: icr.right - sir.left,
            customSelectTag: customCaret.tagName,
            customDisplayBgImage: getComputedStyle(customDisplay).backgroundImage,
            customKitCaretCount: customDisplay.querySelectorAll('.ff-select-caret').length,
            customWidthDelta: Math.abs(cdr.width - cwr.width),
            customCaretInsideLeft: ccr.left - cdr.left,
            customCaretInsideRight: cdr.right - ccr.right,
            plainKitCaretCount: plainCarets.length,
            plainCaretInsideRight: pcr ? pdr.right - pcr.right : -999,
            auditIssues,
          };
        }, OVERLAP_AND_CLIP_AUDIT_JS);
      }
    );

    expect(metrics.tableDisplay).toBe('table');
    expect(metrics.tableWidth).toBeGreaterThanOrEqual(metrics.wrapWidth - 2);
    expect(Math.abs(metrics.theadWidth - metrics.tbodyWidth)).toBeLessThanOrEqual(2);

    // Search icon MUST sit inside the left padding of the input
    expect(metrics.searchIconLeft).toBeGreaterThanOrEqual(6);
    expect(metrics.searchIconRight).toBeLessThanOrEqual(42);

    // Custom author chevron preserved as <i>, sits inside .ff-select-display, NO duplicate caret/bg chevron
    expect(metrics.customSelectTag).toBe('I');
    expect(metrics.customKitCaretCount).toBe(0);
    expect(metrics.customDisplayBgImage).toBe('none');
    expect(metrics.customWidthDelta).toBeLessThanOrEqual(2);
    expect(metrics.customCaretInsideLeft).toBeGreaterThan(0);
    expect(metrics.customCaretInsideRight).toBeGreaterThanOrEqual(4);

    // Plain select without author chevron renders exactly one .ff-select-caret even with shorthand background
    expect(metrics.plainKitCaretCount).toBe(1);
    expect(metrics.plainCaretInsideRight).toBeGreaterThanOrEqual(4);

    // Zero geometry audit issues
    expect(metrics.auditIssues).toEqual([]);
  });

  it('OVERLAP_AND_CLIP_AUDIT_JS catches broken flex table, displaced search icon, and orphaned select chevron', async () => {
    const browser = detectBrowserToolchain(true);
    if (!browser.available || !browser.executablePath) return;

    const brokenHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 24px; background: #0c0e0a; color: #f3f7ee; font-family: system-ui, sans-serif; }
    .search-wrap { display: flex; align-items: center; gap: 6px; width: 420px; }
    .search-wrap input { flex: 1; height: 40px; padding-left: 42px; }
    .select-wrap { display: flex; align-items: center; gap: 6px; width: 220px; margin-top: 12px; }
    .select-wrap select { width: 160px; height: 40px; }
    table { display: flex; width: 520px; margin-top: 20px; }
  </style>
</head>
<body>
  <label class="search-wrap">
    <svg width="16" height="16" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/></svg>
    <input type="search" placeholder="search" />
  </label>
  <label class="select-wrap">
    <select><option>All</option></select>
    <svg width="16" height="16" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
  </label>
  <div>
    <table>
      <thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead>
      <tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td></tr></tbody>
    </table>
  </div>
</body>
</html>`;

    const issues = await withPlaywrightPage(
      { executablePath: browser.executablePath, viewport: { width: 1280, height: 800 } },
      async (page) => {
        await page.setContent(brokenHtml, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(60);
        // eslint-disable-next-line no-eval
        return page.evaluate((code) => eval(code) as string[], OVERLAP_AND_CLIP_AUDIT_JS);
      }
    );

    const joined = issues.join(' | ');
    expect(joined).toContain('display:flex');
    expect(joined).toContain('输入框前置图标');
    expect(joined).toContain('右侧箭头图标溢出');
  });

  it('prevents .ff-3d-card-accent from clipping/masking content cards while preserving canvas wrapper styling', async () => {
    const browser = detectBrowserToolchain(true);
    if (!browser.available || !browser.executablePath) return;

    const ws = makeTemp('ff-3d-card-accent-');
    const rawHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    :root { color-scheme: dark; --ff-color-bg: #0c0e0a; --ff-color-surface: #141812; --ff-color-text: #f3f7ee; --ff-color-border: rgba(255,255,255,0.12); --ff-color-primary: #d7ff3f; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 32px; background: var(--ff-color-bg); color: var(--ff-color-text); font-family: system-ui, sans-serif; }
    [data-ff-3d-stage] { position: relative; min-height: 440px; display: grid; place-items: center; }
    .core-card { position: relative; width: 340px; padding: 24px; border-radius: 24px; border: 1px solid var(--ff-color-border); background: #171b14; }
    .core-price { margin-top: 16px; font-size: 36px; font-weight: 700; }
    .core-chart { height: 92px; margin: 14px 0; border: 1px dashed rgba(215,255,63,0.35); }
    .core-settlement { display: grid; gap: 8px; padding-top: 14px; border-top: 1px solid var(--ff-color-border); font-size: 12px; }
    .core-caption { display: block; margin-top: 10px; font-size: 11px; text-align: right; opacity: 0.7; }
    .accent-host { position: relative; width: 320px; height: 220px; margin-top: 40px; border: 1px solid var(--ff-color-border); border-radius: 16px; }
  </style>
</head>
<body>
  <div data-ff-3d-stage>
    <div class="core-card ff-3d-card-accent" id="content-card" data-ff-3d-card>
      <div>NOVA / USD</div>
      <div class="core-price">$0.0842</div>
      <div class="core-chart" id="hero-chart">chart slot</div>
      <div class="core-settlement" id="settlement">
        <div>最新演示区块 #8,421,906</div>
        <div>结算状态 FINALIZED · 0.42s</div>
        <div>网络费用 0.00002 NOVA</div>
      </div>
      <span class="core-caption">结算网络示意 · 数据仅作展示</span>
    </div>
  </div>
  <div class="accent-host">
    <div class="ff-3d-card-accent" id="real-canvas-accent">
      <canvas data-ff-webgl="beams" width="240" height="180"></canvas>
    </div>
  </div>
</body>
</html>`;

    const prepared = prepareSandboxedPrototypeHtml(ws, rawHtml);
    const res = await withPlaywrightPage(
      { executablePath: browser.executablePath, viewport: { width: 1440, height: 900 } },
      async (page) => {
        await page.setContent(prepared, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(100);
        return page.evaluate((auditCode) => {
          const card = document.getElementById('content-card')!;
          const settlement = document.getElementById('settlement')!;
          const accent = document.getElementById('real-canvas-accent')!;
          const cs = getComputedStyle(card);
          const as = getComputedStyle(accent);
          const cr = card.getBoundingClientRect();
          const sr = settlement.getBoundingClientRect();
          // eslint-disable-next-line no-eval
          const auditIssues = eval(auditCode) as string[];
          return {
            cardScrollH: card.scrollHeight,
            cardClientH: card.clientHeight,
            cardMask: cs.maskImage || 'none',
            cardWebkitMask: (cs as any).webkitMaskImage || 'none',
            cardPosition: cs.position,
            cardPointerEvents: cs.pointerEvents,
            settlementFits: sr.bottom <= cr.bottom + 1,
            accentPosition: as.position,
            accentHeight: as.height,
            accentPointerEvents: as.pointerEvents,
            accentHasMask: (as.maskImage && as.maskImage !== 'none') || ((as as any).webkitMaskImage && (as as any).webkitMaskImage !== 'none'),
            auditIssues,
          };
        }, OVERLAP_AND_CLIP_AUDIT_JS);
      }
    );

    expect(res.cardScrollH).toBeLessThanOrEqual(res.cardClientH + 2);
    expect(res.cardMask).toBe('none');
    expect(res.cardWebkitMask).toBe('none');
    expect(res.cardPosition).toBe('relative');
    expect(res.cardPointerEvents).not.toBe('none');
    expect(res.settlementFits).toBe(true);

    expect(res.accentPosition).toBe('absolute');
    expect(res.accentHeight).toBe('220px');
    expect(res.accentPointerEvents).toBe('none');
    expect(res.accentHasMask).toBe(true);
    expect(res.auditIssues).toEqual([]);
  });

  it('OVERLAP_AND_CLIP_AUDIT_JS catches vertical card self-clipping and content mask-image vignette', async () => {
    const browser = detectBrowserToolchain(true);
    if (!browser.available || !browser.executablePath) return;

    const brokenHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 24px; background: #0c0e0a; color: #f3f7ee; font-family: system-ui, sans-serif; }
    .core-card {
      width: 320px; height: 200px; padding: 24px; overflow: hidden;
      -webkit-mask-image: radial-gradient(ellipse 84% 84% at 62% 62%, #000 52%, transparent 100%);
      mask-image: radial-gradient(ellipse 84% 84% at 62% 62%, #000 52%, transparent 100%);
    }
    .core-settlement { margin-top: 120px; height: 120px; }
  </style>
</head>
<body>
  <div class="core-card" data-ff-3d-card>
    <div>NOVA / USD · 模拟资产详情卡片标题</div>
    <div class="core-settlement">最新演示区块 #8,421,906 · FINALIZED</div>
  </div>
</body>
</html>`;

    const issues = await withPlaywrightPage(
      { executablePath: browser.executablePath, viewport: { width: 1280, height: 800 } },
      async (page) => {
        await page.setContent(brokenHtml, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(60);
        // eslint-disable-next-line no-eval
        return page.evaluate((code) => eval(code) as string[], OVERLAP_AND_CLIP_AUDIT_JS);
      }
    );

    const joined = issues.join(' | ');
    expect(joined).toContain('垂直内容裁切溢出');
    expect(joined).toContain('mask-image 渐隐遮罩');
  });

  it('auditPrototypeToProductionParity flags hidden attribute added to visible prototype chart/visual container', () => {
    const ws = makeTemp('ff-hidden-visual-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-prototype.html'),
      '<!doctype html><html><body><main><h1>NOVA</h1><div class="core-chart" id="hero-chart"></div></main></body></html>',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'public/index.html'),
      '<!doctype html><html><body><main><h1>NOVA</h1><div class="core-chart" id="hero-chart" hidden></div></main></body></html>',
      'utf8'
    );

    const bad = auditPrototypeToProductionParity(ws, { forceCheck: true });
    expect(bad.some((f) => f.severity === 'critical' && f.title.includes('#hero-chart') && f.title.includes('hidden'))).toBe(true);

    fs.writeFileSync(
      path.join(ws, 'public/index.html'),
      '<!doctype html><html><body><main><h1>NOVA</h1><div class="core-chart" id="hero-chart"></div></main></body></html>',
      'utf8'
    );
    const fixed = auditPrototypeToProductionParity(ws, { forceCheck: true });
    expect(fixed.some((f) => f.title.includes('#hero-chart'))).toBe(false);
  });
});
