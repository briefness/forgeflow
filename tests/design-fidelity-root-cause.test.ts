import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractApprovedPrototypeContract, promoteDesignPrototypeToPublic } from '../src/core/design/prototype-sandbox.js';
import { OVERLAP_AND_CLIP_AUDIT_JS } from '../src/core/qa/dom-geometry-checks.js';
import { auditPrototypeToProductionParity } from '../src/core/qa/pixel-parity.js';
import {
  buildProductionLockAuditJs,
  CAPTURE_PROTOTYPE_DOM_LOCK_JS,
  WAIT_FOR_ASYNC_UI_SETTLE_JS,
  type PrototypeDomLock,
} from '../src/core/qa/prototype-dom-lock.js';
import { compileExpoRnWorkspaceToHtml } from '../src/core/qa/rn-web-compiler.js';
import { buildStagePrompt, buildWorkspaceContextSnapshot } from '../src/core/runners/cli-runner.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function buildRealisticMarketPrototypeHtml(padStyleBytes = 0): string {
  const fillerCss = padStyleBytes > 0
    ? `/* pad */\n${Array.from({ length: Math.ceil(padStyleBytes / 64) }, (_, i) => `.pad-rule-${i} { color: inherit; display: block; margin: 0; }`).join('\n')}`
    : '';
  const iconDict = Array.from({ length: 40 }, (_, i) => `  'icon-${i}': ['M4 4h16v16H4z', 'M2 12h20', 'M12 2v20'],`).join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>NOVA Markets Prototype</title>
  <style>
    :root { --ff-color-bg: #080a09; --ff-color-surface: #101511; --ff-color-text: #f3f6f1; --ff-color-text-muted: #a4b0a6; --ff-color-border: #28322a; --ff-color-positive: #b8ef8a; --ff-color-negative: #ff9d9d; }
    * { box-sizing: border-box; }
    body { margin: 0; background: #080a09; color: #f3f6f1; font-family: sans-serif; }
    .container { width: 1120px; margin: 0 auto; }
    .market-toolbar { display: flex; align-items: center; gap: 12px; padding: 16px; }
    .search-box { flex: 1; max-width: 360px; }
    .search-box input { width: 100%; height: 42px; }
    .filter-group { display: inline-flex; gap: 3px; padding: 3px; border: 1px solid #28322a; border-radius: 11px; background: #0c100d; }
    .filter-group button { min-height: 34px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: #a4b0a6; }
    .filter-group button[aria-pressed="true"] { color: #f3f6f1; background: rgba(255,255,255,.08); }
    .market-feedback { min-height: 280px; display: grid; place-items: center; padding: 36px 20px; }
    .form-message { min-height: 22px; }
    table { width: 100%; border-collapse: collapse; }
    td { padding: 14px 16px; border-bottom: 1px solid #28322a; }
    .asset-id { display: flex; align-items: center; gap: 11px; }
    .asset-icon { width: 35px; height: 35px; display: grid; place-items: center; border-radius: 10px; border: 1px solid #28322a; font-size: 11px; }
    .asset-copy strong { display: block; font-size: 14px; font-weight: 700; color: #f3f6f1; }
    .asset-copy span { display: block; font-size: 12px; color: #a4b0a6; }
    .sparkline { width: 94px; height: 32px; color: #a4b0a6; }
    .sparkline.positive { color: #b8ef8a; }
    .sparkline.negative { color: #ff9d9d; }
    .table-watch { min-height: 34px; padding: 0 10px; }
    ${fillerCss}
  </style>
</head>
<body>
  <main>
    <section id="markets">
      <div class="container">
        <h1>NOVA Markets</h1>
        <div class="market-toolbar">
          <div class="search-box"><input id="market-search" placeholder="搜索资产" /></div>
          <div class="filter-group" role="group" aria-label="筛选">
            <button type="button" data-market-filter="all" aria-pressed="true">全部资产</button>
            <button type="button" data-market-filter="favorites" aria-pressed="false">我的自选</button>
          </div>
          <button id="reload-markets" type="button">刷新</button>
        </div>
        <div id="market-feedback" class="market-feedback" role="status"></div>
        <div id="market-table-wrap" hidden>
          <table>
            <thead><tr><th>资产</th><th>价格</th><th>趋势</th><th>自选</th></tr></thead>
            <tbody id="market-body"></tbody>
          </table>
        </div>
        <p id="form-message" class="form-message"></p>
      </div>
    </section>
  </main>
  <script>
    const ICON_PATHS = {
${iconDict}
    };
    function h(tag, cls, text) {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text !== undefined) el.textContent = text;
      return el;
    }
    function changeTone(bps) { return bps > 0 ? 'positive' : bps < 0 ? 'negative' : 'flat'; }
    function createSparkline(asset) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 94 32');
      svg.setAttribute('class', 'sparkline ' + changeTone(asset.bps));
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      p.setAttribute('points', asset.bps >= 0 ? '0,26 45,18 94,6' : '0,6 45,18 94,26');
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '2');
      svg.append(p);
      return svg;
    }
    function createAssetRow(asset) {
      const row = h('tr');
      const assetCell = h('td', 'asset-cell');
      const assetId = h('div', 'asset-id');
      const icon = h('span', 'asset-icon', asset.symbol.slice(0, 3));
      const copy = h('div', 'asset-copy');
      copy.append(h('strong', null, asset.symbol), h('span', null, asset.name));
      assetId.append(icon, copy);
      assetCell.append(assetId);
      const priceCell = h('td', null, asset.price);
      const sparkCell = h('td', null);
      sparkCell.append(createSparkline(asset));
      const actCell = h('td', null);
      actCell.append(h('button', 'table-watch', '关注'));
      row.append(assetCell, priceCell, sparkCell, actCell);
      return row;
    }
    const marketFeedback = document.getElementById('market-feedback');
    const marketTableWrap = document.getElementById('market-table-wrap');
    const marketBody = document.getElementById('market-body');
    marketFeedback.hidden = true;
    marketTableWrap.hidden = false;
    [
      { symbol: 'NOVA', name: 'Nova Protocol', price: '$42.80', bps: 1240 },
      { symbol: 'ETH', name: 'Ethereum', price: '$3,521.80', bps: -136 },
    ].forEach((a) => marketBody.append(createAssetRow(a)));
  </script>
</body>
</html>`;
}

describe('Systemic S2->S5 Design Fidelity Root-Cause Fixes', () => {
  it('preserves dynamic <script> DOM builders inside 68KB prototype context and injects contract for web & mobile', () => {
    const ws = makeTmp('ff-fidelity-ctx-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    const hugeProto = buildRealisticMarketPrototypeHtml(64_000);
    expect(hugeProto.length).toBeGreaterThan(64_000);
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), hugeProto, 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/design-tokens.css'), ':root { --ff-color-bg: #080a09; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/02-spec.md'), 'spec', 'utf8');

    const snapshot = buildWorkspaceContextSnapshot(ws, 120_000, { stageId: 'S4_BUILD_HEAL', role: 'fullstack-coder' });
    expect(snapshot).toContain('createAssetRow');
    expect(snapshot).toContain('createSparkline');
    expect(snapshot).toContain('marketFeedback.hidden = true');
    expect(snapshot).toContain('SVG path literals omitted');

    const contract = extractApprovedPrototypeContract(hugeProto, { terminalFormFactor: 'web' });
    expect(contract).toContain('TOOLBAR & SEGMENTED PILL PARITY');
    expect(contract).toContain('DYNAMIC DOM CLASS & POLARITY LOCK');
    expect(contract).toContain('`.asset-id`');
    expect(contract).toContain('`.asset-icon`');
    expect(contract).toContain('`.sparkline`');
    expect(contract).toContain('`.positive`');
    expect(contract).toContain('`.negative`');
    expect(contract).toContain('`#market-feedback`');

    const mobilePrompt = buildStagePrompt({
      role: 'fullstack-coder',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'CoinApp',
      slug: 'coin-app',
      requirement: '移动端 Expo React Native 虚拟币行情与自选 App',
      profile: mobileExpoProfile,
      workspacePath: ws,
      iterationNo: 1,
    } as Parameters<typeof buildStagePrompt>[0], { includeWorkspaceSnapshot: false });
    expect(mobilePrompt).toContain('Approved Mobile Visual Shell Freeze');
    expect(mobilePrompt).toContain('REACT NATIVE 1:1 PROTOTYPE FIDELITY CONTRACT');
  });

  it('auto-emits :empty { display: none; } only for tall (>=64px) feedback/empty placeholders on promotion', () => {
    const ws = makeTmp('ff-fidelity-css-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), buildRealisticMarketPrototypeHtml(0), 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/design-tokens.css'), ':root { --ff-color-bg: #080a09; }\n', 'utf8');

    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.promoted).toBe(true);
    const styles = fs.readFileSync(path.join(ws, 'public/styles.css'), 'utf8');
    expect(styles).toContain('.market-feedback:empty { display: none; }');
    expect(styles).not.toContain('.form-message:empty');
  });

  it('deterministically catches class-drift, monochrome sparklines, and broken segmented pills with zero VLM key', () => {
    const ws = makeTmp('ff-fidelity-parity-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'public/ui'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), buildRealisticMarketPrototypeHtml(0), 'utf8');
    fs.writeFileSync(path.join(ws, 'public/index.html'), '<!doctype html><html><body><main><section id="markets"><h1>NOVA</h1></section></main></body></html>', 'utf8');
    fs.writeFileSync(path.join(ws, 'public/styles.css'), `
      .filter-group { border: 0; padding: 0; background: transparent; }
      .filter-group button { border: 1px solid #28322a; height: 44px; }
      .asset-id { display: flex; } .asset-icon { width: 35px; } .asset-copy strong { display: block; }
      .sparkline.positive { color: #b8ef8a; } .sparkline.negative { color: #ff9d9d; }
    `, 'utf8');
    fs.writeFileSync(path.join(ws, 'public/ui/market-section.js'), `
      function h(t, c) { const e = document.createElement(t); e.className = c; return e; }
      function sparkline(points) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        p.setAttribute('stroke', 'currentColor');
        svg.append(p);
        return svg;
      }
      export function row() {
        const wrap = h('div', 'asset-identity');
        const copy = h('span', 'asset-name-wrap');
        wrap.append(copy);
        return wrap;
      }
    `, 'utf8');

    const findings = auditPrototypeToProductionParity(ws, { forceCheck: true });
    const titles = findings.map((f) => f.title).join('\n');
    expect(findings.every((f) => f.severity === 'critical')).toBe(true);
    expect(titles).toContain('动态组件类名偏离设计稿');
    expect(titles).toContain('.asset-identity');
    expect(titles).toContain('Sparkline');
    expect(titles).toContain('分段胶囊切换组 (.filter-group)');
  });

  it('catches empty 280px void, jammed inline text, block-stacked badge, monochrome sparklines & broken pill via real Chrome', async () => {
    if (!detectBrowserToolchain(true).available) return;
    const protoHtml = buildRealisticMarketPrototypeHtml(0);
    const driftedHtml = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><style>
  body { margin: 0; background: #080a09; color: #f3f6f1; font-family: sans-serif; }
  .market-toolbar { display: flex; align-items: center; gap: 12px; padding: 16px; }
  .filter-group { display: inline-flex; gap: 6px; padding: 0; border: 0; background: transparent; }
  .filter-group button { height: 44px; padding: 0 12px; border: 1px solid #28322a; background: transparent; color: #f3f6f1; }
  .market-feedback { min-height: 280px; display: grid; padding: 36px 20px; }
  td { padding: 14px 16px; width: 280px; }
  .asset-identity { display: block; }
  .asset-monogram { display: grid; place-items: center; width: 32px; height: 32px; }
  .asset-name-wrap strong { font-weight: 700; color: #f3f6f1; font-size: 14px; }
  .asset-name-wrap span { font-weight: 400; color: #a4b0a6; font-size: 13px; }
  .market-sparkline { width: 112px; height: 36px; color: #a4b0a6; }
</style></head>
<body><main><section id="markets">
  <div class="market-toolbar">
    <input id="market-search" style="height:44px;width:240px;" />
    <div class="filter-group" role="group">
      <button type="button">全部资产 6</button>
      <button type="button">我的自选 0</button>
    </div>
  </div>
  <div id="market-feedback" class="market-feedback" role="status"></div>
  <table><tbody id="market-body">
    <tr>
      <td><div class="asset-identity"><span class="asset-monogram">N</span><span class="asset-name-wrap"><strong>NOVA</strong><span>Nova Protocol</span></span></div></td>
      <td><svg class="market-sparkline" viewBox="0 0 100 32"><polyline points="0,24 100,8" fill="none" stroke="currentColor" stroke-width="2"/></svg></td>
    </tr>
    <tr>
      <td><div class="asset-identity"><span class="asset-monogram">E</span><span class="asset-name-wrap"><strong>ETH</strong><span>Ethereum</span></span></div></td>
      <td><svg class="market-sparkline" viewBox="0 0 100 32"><polyline points="0,8 100,24" fill="none" stroke="currentColor" stroke-width="2"/></svg></td>
    </tr>
  </tbody></table>
</section></main></body></html>`;

    await withPlaywrightPage({ viewport: { width: 1280, height: 840 } }, async (page) => {
      await page.setContent(protoHtml, { waitUntil: 'load' });
      await page.evaluate(WAIT_FOR_ASYNC_UI_SETTLE_JS);
      const cleanGeo = await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS) as string[];
      expect(cleanGeo).toEqual([]);
      const lock = await page.evaluate(CAPTURE_PROTOTYPE_DOM_LOCK_JS) as PrototypeDomLock;
      expect(lock.readyHiddenIds).toContain('market-feedback');
      expect(lock.segmentedGroups[0]?.outerHasBorderOrBg).toBe(true);
      expect(lock.segmentedGroups[0]?.innerButtonsBorderless).toBe(true);
      expect(lock.collections[0]?.hasMediaBadgeSideBySide).toBe(true);
      expect(lock.collections[0]?.hasStackedTitleSubtitle).toBe(true);
      expect(lock.collections[0]?.sparklineDistinctColors).toBe(2);

      const cleanLockIssues = await page.evaluate(buildProductionLockAuditJs(lock)) as string[];
      expect(cleanLockIssues).toEqual([]);

      await page.setContent(driftedHtml, { waitUntil: 'load' });
      const driftedGeo = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS) as string[]).join('\n');
      expect(driftedGeo).toContain('空白占位容器');
      expect(driftedGeo).toContain('紧贴粘连无间距');
      expect(driftedGeo).toContain('display:block');

      const driftedLock = (await page.evaluate(buildProductionLockAuditJs(lock)) as string[]).join('\n');
      expect(driftedLock).toContain('#market-feedback');
      expect(driftedLock).toContain('分段切换控件 (.filter-group)');
      expect(driftedLock).toContain('横向并排布局');
      expect(driftedLock).toContain('上下双行层级');
      expect(driftedLock).toContain('涨跌语义着色');
    });
  }, 30_000);

  it('compiles Expo RN-Web react-native-svg colored sparklines and ScrollView contentContainerStyle', async () => {
    if (!detectBrowserToolchain(true).available) return;
    const ws = makeTmp('ff-rn-svg-');
    fs.mkdirSync(path.join(ws, 'app'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'app/App.tsx'), `
      import React from 'react';
      import { SafeAreaView, ScrollView, Text } from 'react-native';
      import Svg, { Polyline } from 'react-native-svg';
      export default function App() {
        return (
          <SafeAreaView>
            <ScrollView testID="scroll-root" contentContainerStyle={{ padding: 20, gap: 12 }}>
              <Text>NOVA</Text>
              <Svg width={94} height={32} viewBox="0 0 94 32">
                <Polyline points="0,26 45,18 94,6" fill="none" stroke="#b8ef8a" strokeWidth="2" />
              </Svg>
            </ScrollView>
          </SafeAreaView>
        );
      }
    `, 'utf8');
    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'SvgTest', injectTwinScript: false });
    await withPlaywrightPage({ viewport: { width: 390, height: 844 } }, async (page) => {
      await page.setContent(html, { waitUntil: 'load' });
      const info = await page.evaluate(`(() => {
        const poly = document.querySelector('svg polyline');
        const sc = document.getElementById('scroll-root');
        const inner = sc && sc.firstElementChild ? sc.firstElementChild : sc;
        return {
          hasPoly: Boolean(poly),
          stroke: poly ? poly.getAttribute('stroke') : '',
          strokeWidth: poly ? poly.getAttribute('stroke-width') : '',
          pad: inner ? getComputedStyle(inner).paddingTop : '',
        };
      })()`) as { hasPoly: boolean; stroke: string; strokeWidth: string; pad: string };
      expect(info.hasPoly).toBe(true);
      expect(info.stroke).toBe('#b8ef8a');
      expect(info.strokeWidth).toBe('2');
      expect(info.pad).toBe('20px');
    });
  }, 30_000);
});
