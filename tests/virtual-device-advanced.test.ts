import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { getAdbMirrorStatus, sanitizeAdbSerial } from '../src/core/qa/adb-screen-bridge.js';
import { parseMaestroStepsExtended } from '../src/core/qa/maestro-flow-engine.js';
import { compileExpoRnWorkspaceToHtml } from '../src/core/qa/rn-web-compiler.js';
import { resolveVerificationPlan } from '../src/core/qa/verification-plan.js';
import { runVirtualDeviceVerification } from '../src/core/qa/virtual-device-runner.js';
import { bootVirtualSurfaceFallbackServer } from '../src/core/qa/virtual-device-surface.js';
import { compileWxmlWorkspaceToHtml } from '../src/core/qa/wxml-compiler.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';

const tmpDirs: string[] = [];
const makeTmp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Advanced Virtual Real-Device Upgrade (WXML Dual-Thread, RN-Web TSX, Inspector, Gestures, ADB)', () => {
  it('compiles native WXML/WXSS with dual-thread setData Worker isolation and safe mustache expressions', async () => {
    const ws = makeTmp('ff-wxml-');
    fs.mkdirSync(path.join(ws, 'pages/index'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'app.json'), JSON.stringify({
      pages: ['pages/index/index'],
      tabBar: { list: [{ pagePath: 'pages/index/index', text: '豆单' }, { pagePath: 'pages/order/index', text: '订单' }] },
    }));
    fs.writeFileSync(path.join(ws, 'pages/index/index.wxss'), '.bean { padding: 24rpx; }');
    fs.writeFileSync(path.join(ws, 'pages/index/index.wxml'), `
      <view class="box">
        <text id="cnt">已选 {{count}} 杯</text>
        <button id="add-btn" bindtap="onAdd">加一杯</button>
        <view wx:for="{{beans}}" wx:key="id" class="bean">
          <text>{{item.name}}</text>
        </view>
        <view wx:if="{{showHint}}" id="hint"><text>免配送费</text></view>
      </view>
    `);
    fs.writeFileSync(path.join(ws, 'pages/index/index.js'), `
      Page({
        data: { count: 1, showHint: true, beans: [{ id: 1, name: '埃塞耶加雪菲' }, { id: 2, name: '哥伦比亚瑰夏' }] },
        onAdd() { this.setData({ count: this.data.count + 1 }); }
      });
    `);

    const html = compileWxmlWorkspaceToHtml(ws, {
      projectName: '山海手冲咖啡',
      apiCollectionRoute: '/api/items',
      tokens: { primaryColor: '#07c160', bgColor: '#0f172a', surfaceColor: '#1e293b', textColor: '#f8fafc', mutedColor: '#94a3b8' },
    });
    expect(html).toContain('data-ff-compiler="wxml-dual-thread"');
    expect(html).toContain('calc(24 * min(100vw, 390px) / 750)');
    expect(html).not.toContain('innerHTML');
    expect(html).not.toContain('new Function');

    if (!detectBrowserToolchain(true).available) return;
    await withPlaywrightPage({ viewport: { width: 390, height: 844 }, isMobile: true }, async (page) => {
      await page.setContent(html, { waitUntil: 'load' });
      await page.waitForTimeout(120);
      const bodyText = await page.evaluate(`document.body.innerText`) as string;
      expect(bodyText).toContain('埃塞耶加雪菲');
      expect(bodyText).toContain('哥伦比亚瑰夏');
      expect(bodyText).toContain('已选 1 杯');
      expect(bodyText).toContain('免配送费');

      // Tap button -> updates via dual-thread setData Worker/channel
      await page.locator('#add-btn').click();
      await page.waitForTimeout(120);
      expect(await page.locator('#cnt').innerText()).toContain('已选 2 杯');

      // Non-serializable function value & >256KB setData trap detection
      const traps = await page.evaluate(`(async () => {
        window.__ffSetData({ badFn: function(){} });
        window.__ffSetData({ huge: 'x'.repeat(270000) });
        await new Promise((r) => setTimeout(r, 120));
        return window.__ffDeviceTwin.quotaViolations;
      })()`) as string[];
      expect(traps.some((t) => /non-serializable/i.test(t))).toBe(true);
      expect(traps.some((t) => /256KB/i.test(t))).toBe(true);
    });
  }, 30_000);

  it('compiles exact mobileExpoProfile scaffold TSX into runnable React-Native-Web DOM with live API CRUD', async () => {
    const ws = makeTmp('ff-rnweb-');
    mobileExpoProfile.scaffold(ws, { projectName: '星轨记账App', slug: 'orbit-rn', requirement: '移动端记账 App' });
    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: '星轨记账App' });
    expect(html).toContain('data-ff-compiler="rn-web-tsx"');
    expect(html).not.toContain('innerHTML');

    if (!detectBrowserToolchain(true).available) return;
    const srv = await bootVirtualSurfaceFallbackServer(ws, { terminalFormFactor: 'mobile-cross', projectName: '星轨记账App' });
    try {
      await withPlaywrightPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true }, async (page) => {
        await page.goto(`${srv.baseUrl}/`, { waitUntil: 'load', timeout: 12_000 });
        await page.waitForTimeout(180);
        expect(await page.evaluate(`document.body.innerText`)).toContain('星轨记账App');
        expect(await page.locator('[data-testid="record-input"]').isVisible()).toBe(true);
        await page.locator('[data-testid="record-input"]').fill('RN 真源码编译验证条目');
        await page.locator('[data-testid="submit-btn"]').click();
        await page.waitForTimeout(250);
        expect(await page.evaluate(`document.body.innerText`)).toContain('RN 真源码编译验证条目');
        const netLen = await page.evaluate(`(window.__ffDeviceTwin?.networkLogs || []).length`) as number;
        expect(netLen).toBeGreaterThanOrEqual(2);
      });
    } finally {
      await srv.close();
    }
  }, 30_000);

  it('parses and runs expanded Maestro gestures (swipe, scrollUntilVisible, longPress, back) and records visual trace', async () => {
    const yaml = [
      'appId: com.ff.test',
      '---',
      '- launchApp',
      '- tapOn:',
      '    id: "record-input"',
      '- inputText: "Gesture Item"',
      '- longPressOn:',
      '    id: "submit-btn"',
      '- swipe:',
      '    direction: UP',
      '- scrollUntilVisible:',
      '    id: "record-list"',
      '- back',
      '- setAirplaneMode: enabled',
    ].join('\n');
    const parsed = parseMaestroStepsExtended(yaml);
    expect(parsed.map((s) => s.kind)).toEqual(['launchApp', 'tapOn', 'inputText', 'longPress', 'swipe', 'scrollUntilVisible', 'back', 'setAirplaneMode']);

    if (!detectBrowserToolchain(true).available) return;
    const ws = makeTmp('ff-trace-');
    mobileExpoProfile.scaffold(ws, { projectName: 'TraceApp', slug: 'trace-app', requirement: '移动端测试' });
    fs.writeFileSync(path.join(ws, '.maestro/gestures.yaml'), yaml);
    const plan = resolveVerificationPlan(ws, { targetType: 'mobile', terminalFormFactor: 'mobile-cross', requirement: '移动端测试' });
    const checks = await runVirtualDeviceVerification(ws, null, { plan, projectName: 'TraceApp' });
    const byId = new Map(checks.map((c) => [c.id, c]));
    expect(byId.get('VDEV_MULTI_DEVICE_AND_TEXT_SCALE')?.passed).toBe(true);
    expect(byId.get('VDEV_MAESTRO_TOUCH_FLOW')?.passed).toBe(true);

    const tracePath = path.join(ws, '.pipeline/virtual-device-trace.json');
    expect(fs.existsSync(tracePath)).toBe(true);
    const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8')) as { steps: Array<{ action: string; xRatio: number; yRatio: number }> };
    expect(trace.steps.some((s) => s.action === 'swipe')).toBe(true);
    expect(trace.steps.some((s) => s.action === 'longPress')).toBe(true);
    expect(trace.steps.some((s) => s.action === 'back')).toBe(true);
    expect(trace.steps.every((s) => s.xRatio >= 0 && s.xRatio <= 1 && s.yRatio >= 0 && s.yRatio <= 1)).toBe(true);
  }, 45_000);

  it('sanitizes ADB serials against flag/command injection and reports safe offline status', () => {
    expect(sanitizeAdbSerial('-s evil')).toBeNull();
    expect(sanitizeAdbSerial('192.168.1.50:5555; rm -rf /')).toBeNull();
    expect(sanitizeAdbSerial('redroid:5555')).toBe('redroid:5555');
    expect(sanitizeAdbSerial('emulator-5554')).toBe('emulator-5554');
    const st = getAdbMirrorStatus('-s evil');
    expect(typeof st.available).toBe('boolean');
    expect(st.summary.length).toBeGreaterThan(0);
  });
});
