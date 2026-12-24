import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCHITECTURE_PATTERNS,
  BACKEND_FRAMEWORKS,
  CSS_LIBRARIES,
  DATABASE_CHOICES,
  FRONTEND_FRAMEWORKS,
  UI_LIBRARIES,
  resolveFrameworkPlan,
} from '../src/core/profiles/framework-catalog.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Security & Performance First Stack & Architecture Selector', () => {
  it('defaults desktop apps to Tauri v2 (Rust, S/S) and warns when Electron is explicitly chosen', () => {
    const defaultDesktop = resolveFrameworkPlan({
      requirement: '跨平台桌面效率工具客户端',
      targetType: 'desktop',
    });
    expect(defaultDesktop.frontend.id).toBe('tauri-desktop');
    expect(defaultDesktop.frontend.securityTier).toBe('S');
    expect(defaultDesktop.frontend.performanceTier).toBe('S');
    expect(defaultDesktop.advisories).toEqual([]);

    const electronDesktop = resolveFrameworkPlan({
      requirement: '用 Electron 构建桌面端工作台',
      targetType: 'desktop',
    });
    expect(electronDesktop.frontend.id).toBe('electron-desktop');
    const adv = electronDesktop.advisories.find((a) => a.code === 'ELECTRON_HEAVY_FOOTPRINT');
    expect(adv).toBeDefined();
    expect(adv?.recommendedPatch?.frontendFramework).toBe('tauri-desktop');

    const upgraded = resolveFrameworkPlan({
      requirement: '用 Electron 构建桌面端工作台',
      targetType: 'desktop',
      preferences: adv?.recommendedPatch,
    });
    expect(upgraded.frontend.id).toBe('tauri-desktop');
    expect(upgraded.securityScore).toBeGreaterThan(electronDesktop.securityScore);
    expect(upgraded.performanceScore).toBeGreaterThan(electronDesktop.performanceScore);
  });

  it('auto-upgrades financial trading, matching engine, and privacy domains to S-tier architectures & data layers', () => {
    const tradingApp = resolveFrameworkPlan({
      requirement: '虚拟币交易平台 App',
      targetType: 'mobile',
    });
    expect(tradingApp.backend.id).toBe('go-gin');
    expect(tradingApp.database.id).toBe('postgresql');
    expect(tradingApp.architecture.id).toBe('financial-zero-trust-ledger');
    expect(tradingApp.promptBlock).toContain('financial-zero-trust-ledger'.length > 0 ? tradingApp.architecture.name : '');
    expect(tradingApp.charterBlock).toContain('复式记账');

    const matchingEngine = resolveFrameworkPlan({
      requirement: '高并发股票撮合引擎',
      targetType: 'api',
    });
    expect(matchingEngine.backend.id).toBe('rust-axum');
    expect(matchingEngine.database.id).toBe('postgresql');
    expect(matchingEngine.architecture.id).toBe('financial-zero-trust-ledger');
    expect(matchingEngine.securityScore).toBeGreaterThanOrEqual(94);
    expect(matchingEngine.performanceScore).toBeGreaterThanOrEqual(94);

    const paymentApi = resolveFrameworkPlan({
      requirement: '金融支付清算 API',
      targetType: 'api',
    });
    expect(paymentApi.backend.id).toBe('go-gin');
    expect(paymentApi.database.id).toBe('postgresql');
    expect(paymentApi.architecture.id).toBe('financial-zero-trust-ledger');

    const privacyApp = resolveFrameworkPlan({
      requirement: '医疗病历隐私合规管理系统',
      targetType: 'web',
    });
    expect(privacyApp.architecture.id).toBe('privacy-hardened-rbac');
    expect(privacyApp.backend.id).toBe('hono-ts');
  });

  it('selects Astro Islands (zero-JS S/S) for docs/blog sites without explicit frontend keyword', () => {
    const docsPlan = resolveFrameworkPlan({
      requirement: '个人技术博客文档站，注重加载速度',
      targetType: 'web',
    });
    expect(docsPlan.frontend.id).toBe('astro-islands');
    expect(docsPlan.frontend.securityTier).toBe('S');
    expect(docsPlan.frontend.performanceTier).toBe('S');
  });

  it('emits actionable advisories for weaker/riskier overrides and improves scores when patch is applied', () => {
    const hybridFinance = resolveFrameworkPlan({
      requirement: '金融钱包交易 App',
      targetType: 'mobile',
      preferences: { frontendFramework: 'capacitor-hybrid', backendFramework: 'express-ts', database: 'sqlite' },
    });
    const codes = hybridFinance.advisories.map((a) => a.code);
    expect(codes).toContain('HYBRID_WEBVIEW_FINANCE_RISK');
    expect(codes).toContain('EXPRESS_WEAK_DEFAULTS');
    expect(codes).toContain('SQLITE_HIGH_CONCURRENCY_LIMIT');

    const patched = resolveFrameworkPlan({
      requirement: '金融钱包交易 App',
      targetType: 'mobile',
      preferences: { frontendFramework: 'flutter-mobile', backendFramework: 'go-gin', database: 'postgresql' },
    });
    expect(patched.advisories).toEqual([]);
    expect(patched.securityScore).toBeGreaterThan(hybridFinance.securityScore);
    expect(patched.performanceScore).toBeGreaterThan(hybridFinance.performanceScore);

    const mockFinance = resolveFrameworkPlan({
      requirement: '交易所清算账本平台，纯前端不要后端',
      targetType: 'web',
    });
    expect(mockFinance.advisories.some((a) => a.code === 'STATIC_MOCK_FINANCE_LIMIT')).toBe(true);
  });

  it('provides valid S/A/B tier metadata on every catalog entry and exposes architecturePatterns on /api/meta', async () => {
    const validTiers = new Set(['S', 'A', 'B']);
    for (const item of [
      ...FRONTEND_FRAMEWORKS,
      ...BACKEND_FRAMEWORKS,
      ...DATABASE_CHOICES,
      ...UI_LIBRARIES,
      ...CSS_LIBRARIES,
    ]) {
      expect(validTiers.has(item.securityTier)).toBe(true);
      expect(validTiers.has(item.performanceTier)).toBe(true);
      expect(item.securityNote.length).toBeGreaterThan(4);
      expect(item.performanceNote.length).toBeGreaterThan(4);
    }

    const tmp = makeTemp('ff-meta-tiers-');
    const srv = createForgeFlowServer({
      dbPath: path.join(tmp, 'db.sqlite'),
      workspacesRoot: path.join(tmp, 'ws'),
    });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = srv.server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      const body = await new Promise<string>((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/api/meta`, (res) => {
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { buf += c; });
          res.on('end', () => resolve(buf));
        }).on('error', reject);
      });
      const meta = JSON.parse(body) as {
        frameworkCatalog: {
          architecturePatterns: { id: string }[];
          backend: { id: string; securityTier: string; performanceTier: string }[];
        };
      };
      expect(meta.frameworkCatalog.architecturePatterns.length).toBe(ARCHITECTURE_PATTERNS.length);
      const rust = meta.frameworkCatalog.backend.find((b) => b.id === 'rust-axum');
      expect(rust?.securityTier).toBe('S');
      expect(rust?.performanceTier).toBe('S');
    } finally {
      await srv.gracefulShutdown('TEST');
    }
  });
});
