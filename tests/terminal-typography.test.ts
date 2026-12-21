import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileBespokeDesignBrief } from '../src/core/design-brief.js';
import { type DesignSpec } from '../src/core/design/catalog.js';
import { ensureDesignArtifactsForS2 } from '../src/core/design/workflow.js';
import { buildDesignMarkdown, buildDesignTokensCss, buildFigmaVariablesJson } from '../src/core/design/figma-export.js';
import { buildEditorialRecipeCss } from '../src/core/design/editorial-recipes.js';
import { buildMobileInteractivePrototypeHtml } from '../src/core/design/prototype-mobile-html.js';
import { extractPrototypeDesignSystemFromStrings } from '../src/core/design/mobile-prototype-promotion.js';
import { MOBILE_PROTOTYPE_TOKEN_FALLBACK_CSS, prepareSandboxedPrototypeHtml } from '../src/core/design/prototype-sandbox.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import { compileExpoRnWorkspaceToHtml } from '../src/core/qa/rn-web-compiler.js';
import { compileWxmlWorkspaceToHtml } from '../src/core/qa/wxml-compiler.js';
import {
  getTerminalTypographySpec,
  resolveTerminalFontTokens,
} from '../src/core/profiles/terminal-typography.js';
import { auditInteractiveDesignPrototype } from '../src/core/visual-qa.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';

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

describe('Three-Layer Multi-Terminal Semantic Typography System', () => {
  it('resolves distinct host font stacks, units, and 750rpx mapping per terminal without leaking Web-only fonts', () => {
    const webOnlyTokens = {
      fontFamily: '"Plus Jakarta Sans", sans-serif',
      headingFontFamily: 'Georgia, "Noto Serif SC", serif',
    };

    const webFonts = resolveTerminalFontTokens(webOnlyTokens, 'web');
    expect(webFonts.headingFontFamily).toContain('Georgia');

    for (const ff of ['miniprogram', 'native-ios', 'native-android', 'mobile-cross', 'desktop'] as const) {
      const resolved = resolveTerminalFontTokens(webOnlyTokens, ff);
      expect(resolved.fontFamily).not.toContain('Plus Jakarta Sans');
      expect(resolved.headingFontFamily).not.toContain('Georgia');
      expect(resolved.numericFontFamily.length).toBeGreaterThan(0);
    }

    const mpSpec = getTerminalTypographySpec('miniprogram');
    expect(mpSpec.nativeUnit).toBe('rpx');
    expect(mpSpec.fonts.sans).toContain('-apple-system-font');
    expect(mpSpec.fonts.numeric).toContain('DIN Alternate');
    expect(mpSpec.rpxScale?.h1).toBe('36rpx');
    expect(mpSpec.rpxScale?.body).toBe('28rpx');
    expect(mpSpec.auditBounds.inputMinPx).toBe(16);

    const iosSpec = getTerminalTypographySpec('native-ios');
    expect(iosSpec.nativeUnit).toBe('pt');
    expect(iosSpec.fonts.sans).toContain('SF Pro Text');
    expect(iosSpec.auditBounds.inputMinPx).toBe(16);

    const androidSpec = getTerminalTypographySpec('native-android');
    expect(androidSpec.nativeUnit).toBe('sp');
    expect(androidSpec.fonts.sans).toContain('Roboto');
    expect(androidSpec.fonts.sans).toContain('Noto Sans CJK SC');

    const deskSpec = getTerminalTypographySpec('desktop');
    expect(deskSpec.fonts.sans).toContain('Segoe UI Variable Text');

    const tmpSpecWs = makeTmp('ff-type-spec-');
    const baseRes = ensureDesignArtifactsForS2({
      workspacePath: tmpSpecWs,
      projectName: '咖啡点单小程序',
      requirement: '微信小程序 咖啡点单',
      targetType: 'mobile',
      isBrownfield: false,
      requestedMode: 'generate',
    });
    const spec: DesignSpec = {
      ...baseRes.spec,
      tokens: {
        ...baseRes.spec.tokens,
        ...webOnlyTokens,
      },
    };

    const mpCss = buildDesignTokensCss(spec.tokens, 'Coffee', spec.motionProfile, 'miniprogram');
    expect(mpCss).toContain('--ff-font-scale: 1;');
    expect(mpCss).toContain('--ff-font-numeric:');
    expect(mpCss).toContain('--ff-text-h1:');
    expect(mpCss).toContain('--ff-text-input: 16px;');
    expect(mpCss).not.toContain('Plus Jakarta Sans');
    expect(mpCss).not.toContain('Georgia');

    const mpMd = buildDesignMarkdown(spec, '咖啡点单小程序', 'miniprogram');
    expect(mpMd).toContain('750rpx 映射');
    expect(mpMd).toContain('36rpx');

    const figmaJson = JSON.parse(buildFigmaVariablesJson(spec, '咖啡点单小程序', 'miniprogram')) as {
      typography: { terminal: { $value: string }; nativeUnit: { $value: string }; rpxScale?: { nav: string }; scale: { input: { $value: string } } };
    };
    expect(figmaJson.typography.terminal.$value).toBe('miniprogram');
    expect(figmaJson.typography.nativeUnit.$value).toBe('rpx');
    expect(figmaJson.typography.rpxScale?.nav).toBe('34rpx');
    expect(figmaJson.typography.scale.input.$value).toBe('16px');
  });

  it('prevents Web billboard 44-52px typography directives from leaking into mobile/mini-program/desktop briefs', () => {
    const ws = makeTmp('ff-type-brief-');
    for (const ff of ['miniprogram', 'native-ios', 'native-android', 'desktop'] as const) {
      const brief = compileBespokeDesignBrief({
        projectName: '艺术咖啡杂志',
        requirement: '艺术杂志画册与精品咖啡体验',
        workspacePath: ws,
        terminalFormFactor: ff,
        usesBuiltinUiKit: true,
        uiLibraryName: 'ForgeFlow UI',
        cssLibraryName: 'Native CSS',
        cssLibraryShortName: 'CSS',
      });
      expect(brief.promptBlock).toContain(`Typography (${ff})`);
      expect(brief.promptBlock).not.toContain('H1 ~44–52px');
      expect(brief.promptBlock).not.toContain('Editorial Serif Display (`Georgia');
      expect(brief.promptBlock).toContain('ZERO external @font-face or Google Fonts CDN');
      if (ff === 'miniprogram') expect(brief.promptBlock).toContain('750rpx');
      if (ff === 'native-ios') expect(brief.promptBlock).toContain('prevents iOS WebKit auto-zoom');
    }
  });

  it('flags external Google Fonts CDN @import in static integrity check', () => {
    const badHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap'); body{font-family:Inter,sans-serif;}</style></head><body><h1>Test</h1></body></html>`;
    const report = inspectPrototypeStaticIntegrity(badHtml);
    expect(report.violations.some((v) => v.includes('OFFLINE_EXTERNAL_WEBFONT_CDN'))).toBe(true);
  });

  it('gates oversized mobile H1 and <16px iOS inputs in real Chrome S2 audit, while passing generated mobile prototypes', async () => {
    if (!detectBrowserToolchain(true).available) return;
    const ws = makeTmp('ff-type-qa-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });

    // 1. Oversized 44px H1 inside miniprogram shell must fail S2
    const oversizedMp = `<!doctype html><html lang="zh-CN" data-ff-terminal="miniprogram"><head><meta charset="utf-8"><style>
      :root { --ff-color-bg: #ffffff; --ff-color-text: #111827; }
      body { margin: 0; font-family: -apple-system-font, "PingFang SC", sans-serif; }
      h1 { font-size: 44px; margin: 20px; }
    </style></head><body><h1>超大标题</h1></body></html>`;
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), oversizedMp, 'utf8');
    const mpAudit = await auditInteractiveDesignPrototype(ws, { terminalFormFactor: 'miniprogram', requirement: '微信小程序 订单助手' });
    expect(mpAudit.layoutViolations.some((v) => v.includes('终端字号失配') && v.includes('miniprogram'))).toBe(true);

    // 2. Small 13px <input> inside native-ios shell must fail iOS WebKit zoom guard
    // Note: without the sandbox fallback max(16px, 1em) hiding the author error? Wait — sandbox fallback is in @layer ff-kit, author rule wins!
    const smallInputIos = `<!doctype html><html lang="zh-CN" data-ff-terminal="native-ios"><head><meta charset="utf-8"><style>
      :root { --ff-color-bg: #ffffff; --ff-color-text: #111827; }
      body { margin: 0; font-family: -apple-system, "SF Pro Text", "PingFang SC", sans-serif; }
      h1 { font-size: 22px; margin: 20px; }
      input { font-size: 13px; width: 260px; height: 44px; margin: 20px; }
    </style></head><body><h1>钱包</h1><input type="text" placeholder="搜索" /></body></html>`;
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), smallInputIos, 'utf8');
    const iosAudit = await auditInteractiveDesignPrototype(ws, { terminalFormFactor: 'native-ios', requirement: '原生 iOS 钱包' });
    expect(iosAudit.layoutViolations.some((v) => v.includes('iOS 真机 WebKit'))).toBe(true);

    // 3. Generated mobile prototypes for both miniprogram and native-ios pass cleanly
    const mpSpec = ensureDesignArtifactsForS2({
      workspacePath: makeTmp('ff-type-mp-spec-'),
      projectName: '咖啡点单',
      requirement: '微信小程序 咖啡点单',
      targetType: 'mobile',
      isBrownfield: false,
      requestedMode: 'generate',
    }).spec;
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), buildMobileInteractivePrototypeHtml({
      projectName: '咖啡点单',
      requirement: '微信小程序 咖啡点单',
      spec: mpSpec,
      formFactor: 'miniprogram',
    }), 'utf8');
    const mpPass = await auditInteractiveDesignPrototype(ws, { terminalFormFactor: 'miniprogram', requirement: '微信小程序 咖啡点单' });
    expect(mpPass.layoutViolations).toEqual([]);

    const iosSpec = ensureDesignArtifactsForS2({
      workspacePath: makeTmp('ff-type-ios-spec-'),
      projectName: '星轨钱包',
      requirement: '原生 iOS 钱包 App',
      targetType: 'mobile',
      isBrownfield: false,
      requestedMode: 'generate',
    }).spec;
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), buildMobileInteractivePrototypeHtml({
      projectName: '星轨钱包',
      requirement: '原生 iOS 钱包 App',
      spec: iosSpec,
      formFactor: 'native-ios',
    }), 'utf8');
    const iosPass = await auditInteractiveDesignPrototype(ws, { terminalFormFactor: 'native-ios', requirement: '原生 iOS 钱包 App' });
    expect(iosPass.layoutViolations).toEqual([]);
  }, 45_000);

  it('enforces compact domestic mobile/miniprogram density across sandbox fallbacks, token clamping, compilers, and editorial recipes', () => {
    // 1. Tightened terminal specs & audit bounds
    expect(getTerminalTypographySpec('miniprogram').auditBounds.h1MaxPx).toBeLessThanOrEqual(24);
    expect(getTerminalTypographySpec('miniprogram').auditBounds.bodyMaxPx).toBeLessThanOrEqual(15.5);
    expect(getTerminalTypographySpec('native-ios').auditBounds.h1MaxPx).toBeLessThanOrEqual(26);
    expect(getTerminalTypographySpec('native-android').auditBounds.h1MaxPx).toBeLessThanOrEqual(26);
    expect(getTerminalTypographySpec('mobile-cross').scale.body).toContain('14px');

    // 2. Sandbox mobile fallback uses compact spacing (not Web 24px/clamp(56px,7vw,88px)) and mobile font healing
    const ws = makeTmp('ff-mobile-compact-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    const rawMobileHtml = '<!doctype html><html lang="zh-CN" data-ff-terminal="miniprogram"><head><meta charset="utf-8"><style>h1{font-size:80px;}</style></head><body><h1>标题</h1></body></html>';
    const sandboxed = prepareSandboxedPrototypeHtml(ws, rawMobileHtml);
    expect(sandboxed).toContain(MOBILE_PROTOTYPE_TOKEN_FALLBACK_CSS);
    expect(sandboxed).not.toContain('clamp(56px, 7vw, 88px)');
    expect(sandboxed).toContain('font-size: var(--ff-text-h1, 20px)');
    expect(sandboxed).toContain('body { font-size: var(--ff-text-body);');

    // 3. Token promotion clamps oversized display/h1/card radius values for mobile & miniprogram
    const bloatedCss = ':root { --ff-text-display: 34px; --ff-text-h1: 30px; --ff-text-h2: 24px; --ff-text-body: 17px; --ff-radius: 28px; --ff-radius-inner: 18px; }';
    const mpDs = extractPrototypeDesignSystemFromStrings('<html data-ff-terminal="miniprogram"></html>', bloatedCss, 'miniprogram');
    expect(mpDs.fontSize.display).toBeLessThanOrEqual(24);
    expect(mpDs.fontSize.h1).toBeLessThanOrEqual(22);
    expect(mpDs.fontSize.h2).toBeLessThanOrEqual(18);
    expect(mpDs.fontSize.body).toBeLessThanOrEqual(15);
    expect(mpDs.radius.card).toBeLessThanOrEqual(18);
    expect(mpDs.radius.control).toBeLessThanOrEqual(14);

    // 4. WXML & RN-Web compilers default to 14px base font and cap rpx with min(100vw, 390px)
    const wxWs = makeTmp('ff-wx-rpx-');
    fs.mkdirSync(path.join(wxWs, 'pages/index'), { recursive: true });
    fs.writeFileSync(path.join(wxWs, 'app.wxss'), '.card { padding: 28rpx; font-size: 28rpx; }\n', 'utf8');
    fs.writeFileSync(path.join(wxWs, 'pages/index/index.wxml'), '<view class="card"><text>Hi</text></view>\n', 'utf8');
    fs.writeFileSync(path.join(wxWs, 'pages/index/index.js'), 'Page({ data: {} });\n', 'utf8');
    const wxHtml = compileWxmlWorkspaceToHtml(wxWs, {
      apiCollectionRoute: '/api/items',
      tokens: { primaryColor: '#07c160', bgColor: '#ffffff', surfaceColor: '#f5f5f5', textColor: '#111827', mutedColor: '#6b7280' },
      injectTwinScript: false,
    });
    expect(wxHtml).toContain('font-size: 14px;');
    expect(wxHtml).toContain('min(100vw, 390px) / 750');
    expect(wxHtml).toContain('max-width: 393px');

    const rnWs = makeTmp('ff-rn-base-');
    fs.mkdirSync(path.join(rnWs, 'app'), { recursive: true });
    fs.writeFileSync(path.join(rnWs, 'app/App.tsx'), "import React from 'react'; import { View, Text } from 'react-native'; export default function App() { return <View><Text>Hi</Text></View>; }\n", 'utf8');
    const rnHtml = compileExpoRnWorkspaceToHtml(rnWs, { injectTwinScript: false });
    expect(rnHtml).toContain('font-size: 14px;');
    expect(rnHtml).toContain('max-width: 393px');

    // 5. Editorial recipes de-escalate under <=480px and mobile terminal attributes
    const edCss = buildEditorialRecipeCss();
    expect(edCss).toContain('@media (max-width: 480px)');
    expect(edCss).toContain('[data-ff-terminal="miniprogram"]');
    expect(edCss).toContain('--ff-editorial-h1-size: var(--ff-text-h1, 20px)');
  });
});
