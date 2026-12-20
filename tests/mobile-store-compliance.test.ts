import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareSandboxedPrototypeHtml } from '../src/core/design/prototype-sandbox.js';
import {
  allowsMandatoryLoginGate,
  runAppStoreAndPrivacyComplianceChecks,
  runMiniProgramPlatformBaselineChecks,
} from '../src/core/qa/mobile-store-compliance.js';
import { auditInteractiveDesignPrototype } from '../src/core/visual-qa.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';

const tmpDirs: string[] = [];

function mkWorkspace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-mp-compliance-'));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Mini-Program & Mobile App Store Compliance Rules', () => {
  it('flags deprecated Mini-Program APIs, unguarded navigateTo stack, onLaunch authorize, pre-checked privacy and bare 100vh', async () => {
    const ws = mkWorkspace({
      'src/app.ts': `
        App({
          onLaunch() {
            wx.authorize({ scope: 'scope.userLocation' });
          }
        });
      `,
      'src/pages/index/index.wxml': `
        <view>
          <button open-type="getUserInfo">获取信息</button>
          <checkbox name="privacyPolicy" checked="true">同意隐私协议</checkbox>
        </view>
      `,
      'src/pages/index/index.wxss': `
        .page { min-height: 100vh; }
      `,
      'src/pages/index/index.ts': `
        export function nav() {
          wx.getUserProfile({ desc: '用于资料展示' });
          wx.navigateTo({ url: '/pages/a/a' });
          wx.navigateTo({ url: '/pages/b/b' });
          wx.navigateTo({ url: '/pages/c/c' });
        }
      `,
    });
    const clientFiles = [
      'src/app.ts',
      'src/pages/index/index.wxml',
      'src/pages/index/index.wxss',
      'src/pages/index/index.ts',
    ].map((r) => path.join(ws, r));

    const checks = await runMiniProgramPlatformBaselineChecks(ws, clientFiles, '社区商城微信小程序');
    const hostCheck = checks.find((c) => c.id === 'MP_HOST_API_AND_STACK_RULES');
    const privacyCheck = checks.find((c) => c.id === 'MP_PRIVACY_AND_AUTH_COMPLIANCE');

    expect(hostCheck?.passed).toBe(false);
    expect(hostCheck?.detail).toContain('getUserInfo');
    expect(hostCheck?.detail).toContain('getUserProfile');
    expect(hostCheck?.detail).toContain('10 层页面栈');
    expect(hostCheck?.detail).toContain('100vh');

    expect(privacyCheck?.passed).toBe(false);
    expect(privacyCheck?.detail).toContain('onLaunch');
    expect(privacyCheck?.detail).toContain('默认勾选');
  });

  it('passes compliant Mini-Program with getCurrentPages guard, unchecked privacy and 100dvh', async () => {
    const ws = mkWorkspace({
      'src/app.ts': `App({ onLaunch() { console.log('ready'); } });`,
      'src/pages/index/index.wxml': `
        <view>
          <button open-type="chooseAvatar">选择头像</button>
          <checkbox name="privacyPolicy" checked="{{false}}">同意隐私协议</checkbox>
        </view>
      `,
      'src/pages/index/index.wxss': `.page { min-height: 100vh; min-height: 100dvh; }`,
      'src/pages/index/index.ts': `
        export function safeGo(url: string) {
          if (getCurrentPages().length >= 10) return wx.redirectTo({ url });
          return wx.navigateTo({ url });
        }
        export function goAll() {
          wx.navigateTo({ url: '/a' });
          wx.navigateTo({ url: '/b' });
          wx.navigateTo({ url: '/c' });
        }
      `,
    });
    const clientFiles = [
      'src/app.ts',
      'src/pages/index/index.wxml',
      'src/pages/index/index.wxss',
      'src/pages/index/index.ts',
    ].map((r) => path.join(ws, r));

    const checks = await runMiniProgramPlatformBaselineChecks(ws, clientFiles, '健康打卡微信小程序');
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  it('enforces App Store 5.1.1 login wall, MIIT unchecked privacy and conditional account deletion', async () => {
    expect(allowsMandatoryLoginGate('企业内部员工内网审批管理后台 App')).toBe(true);
    expect(allowsMandatoryLoginGate('消费级旅行记账 App')).toBe(false);

    // Non-compliant consumer app with login wall, pre-checked privacy, and registration without deletion
    const badWs = mkWorkspace({
      'app/App.tsx': `
        import { useState } from 'react';
        export default function App() {
          const [token] = useState(null);
          const [privacyAgreed, setPrivacyAgreed] = useState(true);
          if (!token) { return <LoginScreen />; }
          return <button onPress={() => fetch('/api/auth/register', { method: 'POST' })}>立即注册</button>;
        }
      `,
      'src/index.css': `.shell { min-height: 100vh; }`,
    });
    const badChecks = await runAppStoreAndPrivacyComplianceChecks(badWs, {
      frontendFramework: 'expo-rn',
      requirement: '消费级旅行记账 App',
    });
    const badPrivacy = badChecks.find((c) => c.id === 'MOBILE_STORE_REVIEW_AND_PRIVACY');
    const badVp = badChecks.find((c) => c.id === 'MOBILE_VIEWPORT_AND_TOUCH_UX');
    expect(badPrivacy?.passed).toBe(false);
    expect(badPrivacy?.detail).toContain('强制拦截至登录页');
    expect(badPrivacy?.detail).toContain('useState(true)');
    expect(badPrivacy?.detail).toContain('注销账号');
    expect(badVp?.passed).toBe(false);
    expect(badChecks.find((c) => c.id === 'MOBILE_IOS_PERMISSION_PLIST_SYNC')).toBeUndefined();

    // Enterprise internal app exempts login wall; utility app without signup needs no deletion entry
    const internalWs = mkWorkspace({
      'app/App.tsx': `
        import { useState } from 'react';
        export default function App() {
          const [token] = useState(null);
          const [privacyAgreed] = useState(false);
          if (!token) { return <LoginScreen />; }
          return <div>{String(privacyAgreed)}</div>;
        }
      `,
      'src/index.css': `.shell { min-height: 100dvh; }`,
    });
    const internalChecks = await runAppStoreAndPrivacyComplianceChecks(internalWs, {
      frontendFramework: 'expo-rn',
      requirement: '企业内部员工内网审批管理后台 App',
    });
    expect(internalChecks.every((c) => c.passed)).toBe(true);
    expect(internalChecks.find((c) => c.id === 'MOBILE_IOS_PERMISSION_PLIST_SYNC')).toBeUndefined();
  });

  it('checks iOS NS*UsageDescription plist keys strictly on-demand when hardware APIs are invoked', async () => {
    const missingWs = mkWorkspace({
      'app/app.json': JSON.stringify({ expo: { ios: { infoPlist: {} } } }),
      'app/App.tsx': `
        import * as Location from 'expo-location';
        export function getLoc() {
          return Location.getCurrentPositionAsync({});
        }
      `,
    });
    const missingChecks = await runAppStoreAndPrivacyComplianceChecks(missingWs, {
      frontendFramework: 'expo-rn',
      requirement: '户外跑步定位 App',
    });
    const missingPlist = missingChecks.find((c) => c.id === 'MOBILE_IOS_PERMISSION_PLIST_SYNC');
    expect(missingPlist).toBeDefined();
    expect(missingPlist?.passed).toBe(false);
    expect(missingPlist?.detail).toContain('NSLocationWhenInUseUsageDescription');

    const okWs = mkWorkspace({
      'app/app.json': JSON.stringify({
        expo: {
          ios: {
            infoPlist: {
              NSLocationWhenInUseUsageDescription: '用于在跑步时记录您的运动轨迹与距离',
              NSCameraUsageDescription: '用于扫描二维码或上传运动照片',
            },
          },
        },
      }),
      'app/App.tsx': `
        import * as Location from 'expo-location';
        export function getLoc() {
          return Location.requestForegroundPermissionsAsync();
        }
      `,
      'src/camera.tsx': `
        import { CameraView } from 'expo-camera';
        export const Cam = () => <CameraView />;
      `,
    });
    const okChecks = await runAppStoreAndPrivacyComplianceChecks(okWs, {
      frontendFramework: 'expo-rn',
      requirement: '户外跑步定位 App',
    });
    const okPlist = okChecks.find((c) => c.id === 'MOBILE_IOS_PERMISSION_PLIST_SYNC');
    expect(okPlist).toBeDefined();
    expect(okPlist?.passed).toBe(true);
  });

  it('auto-heals mobile 100vh -> 100dvh and injects touch UX CSS in prototype sandbox', () => {
    const ws = mkWorkspace({
      '.pipeline/stack.json': JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }),
    });
    const html = `<!doctype html><html data-ff-terminal="mobile-cross"><head><style>.wrap{min-height:100vh;}</style></head><body><main class="wrap"><button>Start</button></main></body></html>`;
    const out = prepareSandboxedPrototypeHtml(ws, html);
    expect(out).toContain('min-height:100dvh;');
    expect(out).not.toContain('min-height:100vh;');
    expect(out).toContain('-webkit-tap-highlight-color: transparent');
    expect(out).toContain('user-select: none');
  });

  it.skipIf(!detectBrowserToolchain().available)(
    'detects first-paint forced password login wall and pre-checked privacy checkbox in Chrome S2 mobile prototype audit',
    async () => {
      const ws = mkWorkspace({
        '.pipeline/stack.json': JSON.stringify({ targetType: 'mobile', frontendFramework: 'expo-rn' }),
        '.pipeline/design-prototype.html': `<!doctype html>
<html lang="zh-CN" data-ff-terminal="mobile-cross">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Login Gate Test</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; background: #0f1115; color: #f4f6fb; font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 430px; min-height: 100dvh; margin: 0 auto; padding: 24px; }
    h1 { font-size: 20px; margin: 0 0 12px; }
    input[type="password"] { width: 100%; min-height: 44px; font-size: 16px; }
    label { display: flex; gap: 8px; align-items: center; font-size: 14px; margin-top: 12px; }
  </style>
</head>
<body>
  <main>
    <h1>账户登录</h1>
    <input type="password" placeholder="请输入密码" aria-label="密码" />
    <label><input type="checkbox" name="privacy" checked />我已阅读并同意隐私协议</label>
  </main>
</body>
</html>`,
      });

      const audit = await auditInteractiveDesignPrototype(ws, {
        terminalFormFactor: 'mobile-cross',
        requirement: '消费级音乐社区 App',
      });
      const allIssues = audit.layoutViolations.join('\n');
      expect(allIssues).toContain('强制密码登录墙');
      expect(allIssues).toContain('默认处于已勾选状态');
    }
  );
});
