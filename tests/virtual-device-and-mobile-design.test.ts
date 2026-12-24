import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDesignArtifactsForS2 } from '../src/core/design/workflow.js';
import { buildFigmaExportSvg } from '../src/core/design/figma-export.js';
import { compileVirtualDeviceSurfaceHtml } from '../src/core/qa/virtual-device-surface.js';
import { calibrateMobileCpuThrottleFactor, runVirtualDeviceVerification } from '../src/core/qa/virtual-device-runner.js';
import { resolveVerificationPlan } from '../src/core/qa/verification-plan.js';
import { detectUsedHardwareCapabilities } from '../src/core/qa/virtual-hardware-bus.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Built-In Virtual Real-Device Twin, Hardware Bus & Mobile-First Design', () => {
  it('calibrates mobile CPU throttle rate cleanly within [1, 5.5]', () => {
    const cal = calibrateMobileCpuThrottleFactor();
    expect(cal.hostOpsPerMs).toBeGreaterThan(0);
    expect(cal.throttleRate).toBeGreaterThanOrEqual(1);
    expect(cal.throttleRate).toBeLessThanOrEqual(5.5);
  });

  it('detects on-demand hardware capabilities without false positives', () => {
    const wsClean = makeTmp('ff-hw-clean-');
    fs.mkdirSync(path.join(wsClean, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wsClean, 'src/index.ts'), 'export const hello = "world";\n');
    const clean = detectUsedHardwareCapabilities(wsClean, '纯展示型品牌官网');
    expect(clean.anyHardware).toBe(false);

    const wsRich = makeTmp('ff-hw-rich-');
    fs.mkdirSync(path.join(wsRich, 'app/src'), { recursive: true });
    fs.writeFileSync(
      path.join(wsRich, 'app/src/device.ts'),
      'import * as Location from "expo-location";\nwx.openBluetoothAdapter({});\nwx.scanCode({});\nwx.startSoterAuthentication({});\nwx.onAccelerometerChange(() => {});\n'
    );
    const rich = detectUsedHardwareCapabilities(wsRich, '支持蓝牙硬件连接、GPS 定位、扫码与指纹解锁');
    expect(rich.geolocation).toBe(true);
    expect(rich.bluetooth).toBe(true);
    expect(rich.cameraMedia).toBe(true);
    expect(rich.biometrics).toBe(true);
    expect(rich.sensors).toBe(true);
    expect(rich.anyHardware).toBe(true);
  });

  it('generates mobile-first S2 design prototypes & mobile-only Figma artboards for App and Mini-Program', () => {
    const wsMp = makeTmp('ff-design-mp-');
    const mpRes = ensureDesignArtifactsForS2({
      workspacePath: wsMp,
      projectName: '山海手冲咖啡',
      requirement: '做一个极简手冲精品咖啡微信小程序，支持按产区筛选豆单、购物车加减与门店自提',
      requestedMode: 'generate',
      isBrownfield: false,
      targetType: 'mobile',
    });
    const mpHtml = fs.readFileSync(path.join(wsMp, '.pipeline/design-prototype.html'), 'utf8');
    expect(mpHtml).toContain('data-ff-terminal="miniprogram"');
    expect(mpHtml).toContain('mp-capsule');
    expect(mpHtml).toContain('max-width: 393px');
    expect(mpHtml).toContain('tabbar');

    const mpSvg = buildFigmaExportSvg({
      projectName: '山海手冲咖啡',
      requirement: '微信小程序点单',
      spec: mpRes.spec,
      prototypeHtml: mpHtml,
    });
    expect(mpSvg).toContain('Artboard_2_Mobile_Home_390x844');
    expect(mpSvg).toContain('Artboard_3_Mobile_Detail_Sheet_390x844');
    expect(mpSvg).toContain('••• | ◉');
    expect(mpSvg).not.toContain('Frame_Desktop_1440');

    const wsApp = makeTmp('ff-design-app-');
    const appRes = ensureDesignArtifactsForS2({
      workspacePath: wsApp,
      projectName: '星轨钱包App',
      requirement: '做一个跨端 Expo React Native 移动端 App',
      requestedMode: 'generate',
      isBrownfield: false,
      targetType: 'mobile',
    });
    const appHtml = fs.readFileSync(path.join(wsApp, '.pipeline/design-prototype.html'), 'utf8');
    expect(appHtml).toContain('max-width: 393px');
    expect(appHtml).not.toContain('mp-capsule');
    const appSvg = buildFigmaExportSvg({
      projectName: '星轨钱包App',
      requirement: '移动端 App',
      spec: appRes.spec,
      prototypeHtml: appHtml,
    });
    expect(appSvg).toContain('Artboard_2_Mobile_Home_390x844');
    expect(appSvg).not.toContain('Frame_Desktop_1440');
  });

  it('compiles CSP-safe virtual device surfaces for Mini-Program WXML/WXSS and Expo RN workspaces', () => {
    const ws = makeTmp('ff-surface-mp-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src/pages.json'), JSON.stringify({
      window: { navigationBarTitleText: '精品咖啡小程序' },
      pages: [{ path: 'pages/index/index' }],
      tabBar: { list: [{ pagePath: 'pages/index/index', text: '点单' }, { pagePath: 'pages/order/index', text: '订单' }] },
    }));
    fs.writeFileSync(path.join(ws, 'src/app.wxss'), '.card { padding: 24rpx; }');
    const html = compileVirtualDeviceSurfaceHtml(ws, { terminalFormFactor: 'miniprogram', projectName: '咖啡' });
    expect(html).toContain('精品咖啡小程序');
    expect(html).toContain('ff-wx-capsule');
    expect(html).toContain('calc(24 * min(100vw, 390px) / 750)');
    expect(html).toContain('wx.request');
    expect(html).not.toContain('innerHTML');
  });

  it('runs headless virtual real-device twin verification with Maestro touch flow, soft keyboard, and hardware bus', async () => {
    if (!detectBrowserToolchain(true).available) return;
    const ws = makeTmp('ff-vdev-run-');
    fs.mkdirSync(path.join(ws, 'app/src'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.maestro'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'app/app.json'), JSON.stringify({
      expo: { name: 'TwinTestApp', slug: 'twintest', version: '1.0.0', platforms: ['ios', 'android'], ios: { bundleIdentifier: 'com.ff.twin' }, android: { package: 'com.ff.twin' } },
    }));
    fs.writeFileSync(path.join(ws, 'app/src/hw.ts'), 'export const hw = () => { wx.openBluetoothAdapter({}); wx.scanCode({}); wx.startSoterAuthentication({}); };\n');
    fs.writeFileSync(path.join(ws, 'app/App.tsx'), `
      import React, { useState } from 'react';
      import { SafeAreaView, View, Text, TextInput, Pressable, FlatList } from 'react-native';
      import * as Location from 'expo-location';
      export default function App() {
        const [draft, setDraft] = useState('');
        const [items, setItems] = useState([]);
        const add = () => { if (draft.trim()) { setItems([{ id: String(Date.now()), title: draft.trim() }, ...items]); setDraft(''); } };
        return (
          <SafeAreaView>
            <View>
              <TextInput testID="record-input" value={draft} onChangeText={setDraft} placeholder="输入..." />
              <Pressable testID="submit-btn" onPress={add}><Text>提交</Text></Pressable>
              <FlatList testID="record-list" data={items} renderItem={({ item }) => <Text>{item.title}</Text>} />
            </View>
          </SafeAreaView>
        );
      }
    `);
    fs.writeFileSync(path.join(ws, '.maestro/smoke.yaml'), [
      'appId: com.ff.twin',
      '---',
      '- launchApp',
      '- tapOn:',
      '    id: "record-input"',
      '- inputText: "Virtual Device Item"',
      '- tapOn:',
      '    id: "submit-btn"',
      '- assertVisible: "Virtual Device Item"',
      '- setAirplaneMode: enabled',
      '- assertVisible:',
      '    id: "record-input"',
    ].join('\n'));

    const plan = resolveVerificationPlan(ws, { targetType: 'mobile', terminalFormFactor: 'mobile-cross', requirement: '移动端 App 蓝牙定位扫码生物识别' });
    const checks = await runVirtualDeviceVerification(ws, null, { plan, projectName: 'TwinTestApp' });
    const byId = new Map(checks.map((c) => [c.id, c]));

    expect(byId.get('VDEV_CPU_CALIBRATED_FLUIDITY')?.passed).toBe(true);
    expect(byId.get('VDEV_MAESTRO_TOUCH_FLOW')?.passed).toBe(true);
    expect(byId.get('VDEV_SOFT_KEYBOARD_AVOIDANCE')?.passed).toBe(true);
    expect(byId.get('VDEV_LIFECYCLE_AND_OFFLINE_RECOVERY')?.passed).toBe(true);
    expect(byId.get('VDEV_WEBKIT_AND_HOST_QUOTA')?.passed).toBe(true);
    expect(byId.get('VDEV_HW_GEOLOCATION')?.passed).toBe(true);
    expect(byId.get('VDEV_HW_BLUETOOTH_BLE')?.passed).toBe(true);
    expect(byId.get('VDEV_HW_WEBAUTHN_BIOMETRICS')?.passed).toBe(true);
    expect(byId.get('VDEV_HW_CAMERA_SENSORS_PERMISSIONS')?.passed).toBe(true);
    expect(fs.existsSync(path.join(ws, '.pipeline/mobile-device-screenshot.png'))).toBe(true);
  }, 45_000);
});
