import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  prepareSandboxedPrototypeHtml,
  stripSandboxedPrototypeInjections,
} from '../src/core/design/prototype-sandbox.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import { OVERLAP_AND_CLIP_AUDIT_JS } from '../src/core/qa/dom-geometry-checks.js';
import { auditInteractiveDesignPrototype } from '../src/core/visual-qa.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];
function makeTmpDir(prefix = 'ff-tabbar-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const FLOATING_STICKY_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #090a0b; color: #f8fafc; font-family: system-ui, sans-serif; }
  .ff-shell { max-width: 393px; min-height: 100dvh; margin: 0 auto; background: #0c0f0c; }
  .status-wrap { height: 44px; display: flex; align-items: center; padding: 0 16px; }
  .dynamic-island { width: 92px; height: 24px; border-radius: 99px; background: #000; }
  main { padding: 16px; }
  .tabbar { position: sticky; bottom: 0; display: grid; grid-template-columns: repeat(4, 1fr); height: 64px; background: #10130f; border-top: 1px solid #222; }
  .tab { border: 0; background: transparent; color: #cbd5e1; height: 48px; }
  .home-indicator { position: absolute; bottom: 6px; left: 50%; transform: translateX(-50%); width: 120px; height: 4px; background: #fff; }
</style>
</head>
<body data-ff-terminal="mobile-cross">
  <div class="ff-shell">
    <header class="status-wrap"><span>09:41</span><div class="dynamic-island"></div></header>
    <main><h1>活动与账本</h1><p>只有少量内容</p></main>
    <nav class="tabbar" role="tablist">
      <button class="tab" role="tab">钱包</button>
      <button class="tab" role="tab">市场</button>
      <button class="tab" role="tab">活动</button>
      <button class="tab" role="tab">我的</button>
      <div class="home-indicator"></div>
    </nav>
  </div>
</body>
</html>`;

const FLEX_PINNED_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #090a0b; color: #f8fafc; font-family: system-ui, sans-serif; }
  .ff-shell { display: flex; flex-direction: column; max-width: 393px; min-height: 100dvh; margin: 0 auto; background: #0c0f0c; }
  main { flex: 1 0 auto; padding: 16px; }
  .tabbar { position: sticky; bottom: 0; margin-top: auto; display: grid; grid-template-columns: repeat(4, 1fr); height: 64px; background: #10130f; border-top: 1px solid #222; }
  .tab { border: 0; background: transparent; color: #cbd5e1; height: 48px; }
</style>
</head>
<body data-ff-terminal="mobile-cross">
  <div class="ff-shell">
    <main><h1>活动与账本</h1><p>短内容测试</p></main>
    <nav class="tabbar" role="tablist">
      <button class="tab" role="tab">钱包</button>
      <button class="tab" role="tab">市场</button>
      <button class="tab" role="tab">活动</button>
      <button class="tab" role="tab">我的</button>
    </nav>
  </div>
</body>
</html>`;

const FIXED_PINNED_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #090a0b; color: #f8fafc; font-family: system-ui, sans-serif; }
  .phone-shell { max-width: 393px; min-height: 100dvh; margin: 0 auto; padding-bottom: 84px; background: #0c0f0c; }
  main { padding: 16px; }
  .tabbar { position: fixed; left: 0; right: 0; bottom: 0; max-width: 393px; margin: 0 auto; display: grid; grid-template-columns: repeat(4, 1fr); height: 64px; background: #10130f; border-top: 1px solid #222; }
  .tab { border: 0; background: transparent; color: #cbd5e1; height: 48px; }
</style>
</head>
<body data-ff-terminal="miniprogram">
  <div class="phone-shell">
    <main><h1>小程序首页</h1><p>短内容测试</p></main>
    <nav class="tabbar" role="tablist">
      <button class="tab" role="tab">首页</button>
      <button class="tab" role="tab">发现</button>
      <button class="tab" role="tab">消息</button>
      <button class="tab" role="tab">我的</button>
    </nav>
  </div>
</body>
</html>`;

describe('Mobile & Mini-Program Bottom TabBar anchoring & virtual device chrome deduplication', () => {
  it('flags bare position:sticky; bottom:0 TabBar statically and accepts flex-column / fixed patterns', () => {
    const bad = inspectPrototypeStaticIntegrity(FLOATING_STICKY_HTML);
    expect(bad.violations.some((v) => v.includes('[MOBILE_FLOATING_TABBAR]'))).toBe(true);

    const flexOk = inspectPrototypeStaticIntegrity(FLEX_PINNED_HTML);
    expect(flexOk.violations.some((v) => v.includes('[MOBILE_FLOATING_TABBAR]'))).toBe(false);

    const fixedOk = inspectPrototypeStaticIntegrity(FIXED_PINNED_HTML);
    expect(fixedOk.violations.some((v) => v.includes('[MOBILE_FLOATING_TABBAR]'))).toBe(false);
  });

  it('injects mobile layout guard & device chrome dedup in sandbox and strips both cleanly', () => {
    const ws = makeTmpDir();
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/stack.json'), JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }));

    const hosted = prepareSandboxedPrototypeHtml(ws, FLOATING_STICKY_HTML, { hostedInDeviceFrame: true });
    expect(hosted).toContain('id="ff-mobile-layout-guards"');
    expect(hosted).toContain('id="ff-device-frame-dedup"');

    const standalone = prepareSandboxedPrototypeHtml(ws, FLOATING_STICKY_HTML, { hostedInDeviceFrame: false });
    expect(standalone).toContain('id="ff-mobile-layout-guards"');
    expect(standalone).not.toContain('id="ff-device-frame-dedup"');

    const stripped = stripSandboxedPrototypeInjections(hosted);
    expect(stripped).not.toContain('ff-mobile-layout-guards');
    expect(stripped).not.toContain('ff-device-frame-dedup');
  });

  it('detects floating TabBar via Playwright geometry check and verifies sandbox/flex/fixed fixes anchor flush to bottom', async () => {
    const ws = makeTmpDir();
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/stack.json'), JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }));

    const tc = detectBrowserToolchain(true);
    expect(tc.available && tc.executablePath).toBeTruthy();
    const browser = await chromium.launch({ headless: true, executablePath: tc.executablePath! });
    try {
      const page = await browser.newPage({ viewport: { width: 393, height: 779 } });

      // 1. Raw broken sticky HTML fails geometry check
      await page.setContent(FLOATING_STICKY_HTML);
      const rawIssues = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[];
      expect(rawIssues.some((i) => i.includes('TabBar') && i.includes('悬空'))).toBe(true);

      // 2. Sandbox auto-healed HTML passes flush to bottom (even inside deviceFrame mode)
      const healed = prepareSandboxedPrototypeHtml(ws, FLOATING_STICKY_HTML, { hostedInDeviceFrame: true });
      await page.setContent(healed);
      const healedIssues = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[];
      expect(healedIssues.filter((i) => i.includes('TabBar'))).toEqual([]);
      const tabBottom = await page.evaluate(() => document.querySelector('.tabbar')!.getBoundingClientRect().bottom);
      expect(tabBottom).toBeGreaterThanOrEqual(773);
      const islandDisplay = await page.evaluate(() => getComputedStyle(document.querySelector('.dynamic-island')!).display);
      expect(islandDisplay).toBe('none');

      // 3. Flex-column and fixed patterns both pass flush to bottom
      await page.setContent(FLEX_PINNED_HTML);
      expect(((await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[]).filter((i) => i.includes('TabBar'))).toEqual([]);

      await page.setContent(FIXED_PINNED_HTML);
      expect(((await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[]).filter((i) => i.includes('TabBar'))).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('serves device-frame deduplicated prototype only for ?deviceFrame=1 and not for ?download=1', async () => {
    const root = makeTmpDir('ff-srv-tab-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const proj = await app.orchestrator.createProjectAsync({
        name: 'TabBar Demo',
        requirement: '做一个移动端记账 App',
        requestedProfileId: 'mobile-expo',
        runnerId: 'builtin-sandbox',
        createdBy: 'test',
      });
      const run = app.orchestrator.startRun(proj.id, { triggeredBy: 'test' });
      const pipeDir = path.join(proj.workspacePath, '.pipeline');
      fs.mkdirSync(pipeDir, { recursive: true });
      fs.writeFileSync(path.join(pipeDir, 'stack.json'), JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }));
      fs.writeFileSync(path.join(pipeDir, 'design-prototype.html'), FLOATING_STICKY_HTML, 'utf8');

      const framed = await fetch(`${base}/api/runs/${run.id}/design-prototype?deviceFrame=1`);
      expect(framed.status).toBe(200);
      const framedHtml = await framed.text();
      expect(framedHtml).toContain('ff-device-frame-dedup');
      expect(framedHtml).toContain('ff-mobile-layout-guards');

      const dl = await fetch(`${base}/api/runs/${run.id}/design-prototype?download=1&deviceFrame=1`);
      expect(dl.status).toBe(200);
      const dlHtml = await dl.text();
      expect(dlHtml).not.toContain('ff-device-frame-dedup');
      expect(dlHtml).toContain('ff-mobile-layout-guards');
    } finally {
      await app.gracefulShutdown('TEST');
    }
  });

  it('auto-aliases polarity-safe cream-white text and --ff-on-accent tokens in sandboxed prototypes', async () => {
    const ws = makeTmpDir('ff-contrast-alias-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/stack.json'), JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }));
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-tokens.css'),
      `:root {
        --ff-color-bg: #f6f2ea;
        --ff-color-ink: #1a1815;
        --ff-color-primary: #3b46c8;
        --ff-color-on-primary: #ffffff;
      }`,
      'utf8',
    );
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  body { margin: 0; background: var(--ff-color-bg); color: var(--ff-color-ink); }
  .grad-buy { background: linear-gradient(180deg, #4a55e0, #343fc0); color: var(--ff-on-accent); padding: 12px 20px; border: 0; }
</style></head>
<body data-ff-terminal="mobile-cross">
  <button class="ff-btn" id="creamBtn">普通按钮</button>
  <button class="grad-buy" id="buyBtn">买入 BUY</button>
</body></html>`;
    const prepared = prepareSandboxedPrototypeHtml(ws, html, { hostedInDeviceFrame: true });
    expect(prepared).toContain('--ff-color-text: #1a1815;');
    expect(prepared).toContain('--ff-on-accent: var(--ff-color-on-primary, #ffffff);');

    const tc = detectBrowserToolchain(true);
    expect(tc.available && tc.executablePath).toBeTruthy();
    const browser = await chromium.launch({ headless: true, executablePath: tc.executablePath! });
    try {
      const page = await browser.newPage({ viewport: { width: 393, height: 844 } });
      await page.setContent(prepared);
      const ratios = await page.evaluate(() => {
        const parse = (s: string) => {
          const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
        };
        const lum = (rgb: number[]) => {
          const c = rgb.map((v) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
        };
        const ratio = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        const creamBtn = document.getElementById('creamBtn')!;
        const buyBtn = document.getElementById('buyBtn')!;
        return {
          cream: ratio(parse(getComputedStyle(creamBtn).color), parse(getComputedStyle(creamBtn).backgroundColor)),
          buy: ratio(parse(getComputedStyle(buyBtn).color), [65, 74, 208]),
        };
      });
      expect(ratios.cream).toBeGreaterThanOrEqual(4.5);
      expect(ratios.buy).toBeGreaterThanOrEqual(4.5);
    } finally {
      await browser.close();
    }
  });

  it('catches cream-white + white text and dark-gradient + black text in headless prototype audit', async () => {
    const ws = makeTmpDir('ff-contrast-audit-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-prototype.html'),
      `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  body { margin: 0; background: #f6f3eb; font-family: system-ui, sans-serif; padding: 20px; }
  .bad-btn { background: linear-gradient(180deg, #4a55e0, #343fc0); color: #0d1220; border: 0; padding: 12px 20px; border-radius: 10px; font-size: 15px; font-weight: 700; }
  .bad-cream { color: #ffffff; font-size: 18px; margin-top: 20px; }
</style></head>
<body>
  <button class="bad-btn">买入 BUY</button>
  <h2 class="bad-cream">米白底白字标题</h2>
</body></html>`,
      'utf8',
    );
    const audit = await auditInteractiveDesignPrototype(ws, { terminalFormFactor: 'web' });
    expect(audit.layoutViolations.some((v) => v.includes('买入 BUY') && v.includes('对比度'))).toBe(true);
    expect(audit.layoutViolations.some((v) => v.includes('米白底白字标题') && v.includes('对比度'))).toBe(true);
  });

  it('catches and auto-heals mobile closed bottom-sheet overflow leaking below TabBar at 393px', async () => {
    const leakHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #eef1f6; color: #0d1220; font-family: system-ui, sans-serif; }
  .ff-shell { width: 100%; max-width: 393px; min-height: 100dvh; position: relative; overflow: visible; display: flex; flex-direction: column; background: #eef1f6; }
  @media (min-width: 430px) { .ff-shell { height: 844px; overflow: hidden; } }
  .ff-scroll { flex: 1; overflow-y: auto; padding: 16px; }
  .ff-tabbar { position: relative; z-index: 40; flex: none; height: 64px; display: grid; grid-template-columns: repeat(4, 1fr); background: #fff; border-top: 1px solid #d5dbe6; }
  .ff-tab { border: 0; background: transparent; color: #3a4256; height: 48px; }
  .ff-sheet { position: absolute; left: 0; right: 0; bottom: 0; z-index: 61; height: 320px; background: #fff; transform: translateY(102%); }
</style></head>
<body data-ff-terminal="mobile-cross">
  <div class="ff-shell">
    <main class="ff-scroll"><h1>晶链 Ex</h1><p>行情列表</p></main>
    <nav class="ff-tabbar" role="tablist">
      <button class="ff-tab" role="tab">行情</button>
      <button class="ff-tab" role="tab">交易</button>
      <button class="ff-tab" role="tab">订单</button>
      <button class="ff-tab" role="tab">资产</button>
    </nav>
    <div class="ff-sheet" id="cancelSheet" role="dialog" data-ff-spring-sheet><h3>撤单确认</h3></div>
  </div>
</body></html>`;

    const staticCheck = inspectPrototypeStaticIntegrity(leakHtml, null, { isMobile: true, formFactor: 'mobile-cross' });
    expect(staticCheck.violations.some((v) => v.includes('MOBILE_SHELL_OVERFLOW_LEAK'))).toBe(true);

    const ws = makeTmpDir('ff-sheet-leak-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/stack.json'), JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }));

    const tc = detectBrowserToolchain(true);
    expect(tc.available && tc.executablePath).toBeTruthy();
    const browser = await chromium.launch({ headless: true, executablePath: tc.executablePath! });
    try {
      const page = await browser.newPage({ viewport: { width: 393, height: 844 } });

      // Raw HTML fails below-TabBar leak check
      await page.setContent(leakHtml);
      const rawIssues = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[];
      expect(rawIssues.some((i) => i.includes('TabBar') && i.includes('外溢'))).toBe(true);

      // Sandboxed device-frame HTML locks shell height + overflow:hidden and eliminates leak completely
      const healed = prepareSandboxedPrototypeHtml(ws, leakHtml, { hostedInDeviceFrame: true });
      await page.setContent(healed);
      const healedIssues = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[];
      expect(healedIssues.filter((i) => i.includes('TabBar') || i.includes('外溢'))).toEqual([]);
      const scrollH = await page.evaluate(() => document.documentElement.scrollHeight);
      expect(scrollH).toBeLessThanOrEqual(844);
    } finally {
      await browser.close();
    }
  });
});
