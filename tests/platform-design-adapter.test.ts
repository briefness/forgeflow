import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileBespokeDesignBrief } from '../src/core/design-brief.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import {
  readFrozenDesignBrief,
  resolveAestheticTraitSelection,
  resolvePlatformAdapter,
} from '../src/core/design/trait-pool.js';
import { shouldGenerateBespokeImages } from '../src/core/design/visual-asset-generator.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

describe('Multi-platform design adapter (shared Brand DNA + 4 native skeletons)', () => {
  it('routes distinct native adapters and bans web-centric traits per platform', () => {
    const mp = resolvePlatformAdapter('miniprogram', '做一个时尚咖啡馆小程序');
    expect(mp.platform).toBe('miniprogram');
    expect(mp.allowWebgl3d).toBe(false);
    expect(mp.allowScrollParallax).toBe(false);
    expect(mp.allowHoverPatterns).toBe(false);
    expect(mp.allowMarketingHero).toBe(false);
    expect(mp.preferredDialogStyle).toBe('bottom-sheet');
    expect(mp.maxTransitionMs).toBe(200);
    expect(mp.minTouchTargetPx).toBe(44);

    const android = resolvePlatformAdapter('native-android', '做一个音乐 App');
    expect(android.platform).toBe('app');
    expect(android.minTouchTargetPx).toBe(48);
    expect(android.allowWebgl3d).toBe(false);
    expect(android.nativeSourceHint).toContain('Haptic');

    const desktop = resolvePlatformAdapter('desktop', '做一个笔记桌面客户端');
    expect(desktop.platform).toBe('desktop');
    expect(desktop.allowWebgl3d).toBe(false);
    expect(desktop.allowScrollParallax).toBe(false);
    expect(desktop.allowMarketingHero).toBe(false);
    expect(desktop.maxTransitionMs).toBe(150);
    expect(desktop.baseBodyPx).toBe('13.5px');
    expect(shouldGenerateBespokeImages('做一个咖啡品牌桌面客户端', 'desktop')).toBe(false);

    const web = resolvePlatformAdapter('web', '做一个设计工作室官网');
    expect(web.platform).toBe('web');
    expect(web.allowWebgl3d).toBe(true);
    expect(web.allowMarketingHero).toBe(true);

    // Trait pool merges platform bans before selection
    const mpTraits = resolveAestheticTraitSelection({
      requirement: '做一个时尚艺术画廊小程序',
      formFactor: 'miniprogram',
      creativity: 90,
    });
    const mpIds = mpTraits.activeTraits.map((t) => t.id);
    expect(mpIds).not.toContain('svg-micro-noise');
    expect(mpIds).not.toContain('editorial-asymmetry');
    expect(mpIds).not.toContain('tri-font-pairing');
    expect(mpTraits.activeTraits.length).toBe(2);

    const dtTraits = resolveAestheticTraitSelection({
      requirement: '做一个创意剪辑桌面客户端',
      formFactor: 'desktop',
      creativity: 85,
    });
    const dtIds = dtTraits.activeTraits.map((t) => t.id);
    expect(dtIds).not.toContain('svg-micro-noise');
    expect(dtIds).not.toContain('editorial-asymmetry');
    expect(dtIds).not.toContain('icon-demotion-glyphs');
  });

  it('writes brandDna + platformAdapter into frozen design-brief.json and blocks WebGL on miniapp crypto & desktop apps', () => {
    const wsDesktop = makeTempDir('ff-desktop-brief-');
    const desktopBrief = compileBespokeDesignBrief({
      projectName: 'Kanso Notes',
      requirement: '做一个支持快捷键和本地搜索的笔记桌面客户端',
      workspacePath: wsDesktop,
      terminalFormFactor: 'desktop',
      designCreativity: 85,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Tokens',
      cssLibraryShortName: 'Tokens',
    });
    expect(desktopBrief.editorialRecipe.id).toBe('precision-instrument-deck');
    expect(desktopBrief.recommendedShader).toBe('none');
    expect(desktopBrief.promptBlock).toContain('DESKTOP SHELL');
    expect(desktopBrief.promptBlock).toContain('data-ff-cmdk');
    expect(desktopBrief.promptBlock).toContain('<= 150ms');

    const frozenDesktop = readFrozenDesignBrief(wsDesktop);
    expect(frozenDesktop?.brandDna?.palette.bg).toBeTruthy();
    expect(frozenDesktop?.platformAdapter?.platform).toBe('desktop');
    expect(frozenDesktop?.motionBudget.maxHeavy3dCanvases).toBe(0);
    expect(frozenDesktop?.motionBudget.workbenchMicroMsMax).toBe(150);

    const wsMp = makeTempDir('ff-mp-crypto-brief-');
    const mpBrief = compileBespokeDesignBrief({
      projectName: 'PocketCoin',
      requirement: '做一个 Web3 虚拟币行情与自选微信小程序',
      workspacePath: wsMp,
      terminalFormFactor: 'miniprogram',
      designCreativity: 90,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Tokens',
      cssLibraryShortName: 'Tokens',
    });
    expect(mpBrief.recommendedShader).toBe('none');
    expect(mpBrief.dynamicDirection.motionLevel).toBe('micro-functional');
    expect(readFrozenDesignBrief(wsMp)?.platformAdapter?.platform).toBe('miniprogram');
  });

  it('catches platform-violating web choreography/3D/oversized H1 in static Gatekeeper while passing clean native shells', () => {
    const mpBad = `<!doctype html><html><body><canvas data-ff-webgl="beams"></canvas><section data-ff-scroll-scale><h1>Mini</h1></section></body></html>`;
    const mpRes = inspectPrototypeStaticIntegrity(mpBad, null, { formFactor: 'miniprogram', isMobile: true });
    expect(mpRes.violations.join('\n')).toContain('PLATFORM_MINIAPP_NO_3D');
    expect(mpRes.violations.join('\n')).toContain('PLATFORM_MINIAPP_NO_WEB_CHOREO');

    const appBad = `<!doctype html><html><body><canvas data-ff-webgl="prism"></canvas><div data-ff-hover-preview><h1>App</h1></div></body></html>`;
    const appRes = inspectPrototypeStaticIntegrity(appBad, null, { formFactor: 'mobile-cross', isMobile: true });
    expect(appRes.violations.join('\n')).toContain('PLATFORM_MOBILE_NO_HEAVY_WEBGL');
    expect(appRes.violations.join('\n')).toContain('PLATFORM_MOBILE_NO_WEB_CHOREO');

    const desktopBad = `<!doctype html><html><head><style>h1 { font-size: 54px; }</style></head><body><section data-ff-scroll-story><h1>Big Web Hero</h1></section></body></html>`;
    const desktopRes = inspectPrototypeStaticIntegrity(desktopBad, null, { formFactor: 'desktop', isMobile: false });
    expect(desktopRes.violations.join('\n')).toContain('PLATFORM_DESKTOP_NO_WEB_PARALLAX');
    expect(desktopRes.violations.join('\n')).toContain('PLATFORM_DESKTOP_OVERSIZED_H1');

    const desktopGood = `<!doctype html><html><head><style>
      :root { --ff-color-bg: #111318; --ff-color-surface: #171a21; --ff-color-text: #f3f4f6; --ff-color-text-muted: #9ca3af; --ff-color-primary: #3b82f6; --ff-color-on-primary: #ffffff; }
      body { font-size: 13.5px; } h1 { font-size: 22px; }
    </style></head><body><header><h1>Workspace</h1><button data-ff-cmdk>⌘K</button></header><main><table><tr><td>OK</td></tr></table></main></body></html>`;
    const goodRes = inspectPrototypeStaticIntegrity(desktopGood, null, { formFactor: 'desktop', isMobile: false });
    expect(goodRes.violations.join('\n')).not.toContain('PLATFORM_DESKTOP_');
  });
});
