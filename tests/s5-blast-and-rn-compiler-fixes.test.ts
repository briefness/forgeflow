import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeAdaptiveBlastRadiusLimits,
  isBlastRadiusExceeded,
  measureDiffBlastRadius,
  RepairLoopGuard,
} from '../src/core/anti-loop.js';
import { buildRecursiveTypecheckScript } from '../src/core/profiles/engineering-charter.js';
import { buildStagePrompt, deriveUxExpansionForRequirement } from '../src/core/runners/cli-runner.js';
import { getProfileById } from '../src/core/profiles/registry.js';
import { execFileSync } from 'node:child_process';
import { runAcceptanceScenarios, validateAcceptanceScenariosContent } from '../src/core/acceptance-runner.js';
import { buildCodeReviewReport } from '../src/core/code-reviewer.js';
import { extractPrototypeDesignSystemFromStrings, promoteDesignPrototypeToExpoRn } from '../src/core/design/mobile-prototype-promotion.js';
import { runMobileChecks } from '../src/core/mobile-verifier.js';
import { selectTargetFiles } from '../src/core/mutation-tester.js';
import { inspectS4MobileClientReadiness } from '../src/core/orchestration/stage-s4-heal.js';
import { inspectPreLockTestContracts } from '../src/core/orchestration/test-contract-validators.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import { LivePreviewManager } from '../src/core/preview-manager.js';
import { runFullStackSecurityPack } from '../src/core/qa/fullstack-security-pack.js';
import { runMaestroFlowsWithTrace } from '../src/core/qa/maestro-flow-engine.js';
import { compileExpoRnWorkspaceToHtml, transpileTsxModuleToCommonJs } from '../src/core/qa/rn-web-compiler.js';
import { bootVirtualSurfaceFallbackServer } from '../src/core/qa/virtual-device-surface.js';
import { assertSafeWorkspaceRelativeWrite } from '../src/core/security.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';

const tmpDirs: string[] = [];

function mkWorkspace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-s5-fixes-'));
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
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('S5 Blast-Radius, RN-Web Compiler, Code Review & Keep-Alive Fixes', () => {
  it('compiles real Expo RN TS/TSX constructs (as Tab[], generics, parameter properties, JSX spread) with zero SyntaxError', () => {
    const samples: Record<string, string> = {
      'app/App.tsx': `
        import React, { useState } from 'react';
        import { SafeAreaView, Pressable, Text, View } from 'react-native';
        type Tab = 'markets' | 'orders' | 'assets';
        export default function App() {
          const [tab, setTab] = useState<Tab>('markets');
          return (
            <SafeAreaView>
              <View>{(['markets', 'orders', 'assets'] as Tab[]).map((item) => (
                <Pressable key={item} onPress={() => setTab(item)}><Text>{item}</Text></Pressable>
              ))}</View>
            </SafeAreaView>
          );
        }
      `,
      'app/src/adapters/idempotency.ts': `
        const keys = new Map<string, string>();
        export function retainedKey(intent: string, create: () => string): string {
          const existing = keys.get(intent);
          if (existing) return existing;
          const next = create();
          keys.set(intent, next);
          return next;
        }
      `,
      'app/src/api-client.ts': `
        const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:3900';
        export class ApiFailure extends Error {
          constructor(public status: number, message: string, public code = 'ERROR', public fields?: Record<string, string>) {
            super(message);
          }
        }
        export class ApiClient {
          token: string | null = null;
          private async request<T>(p: string, init: RequestInit = {}): Promise<T> {
            const res = await fetch(\`\${BASE}\${p}\`, init);
            return (await res.json()) as T;
          }
          async markets(): Promise<unknown> { return this.request<unknown>('/api/markets'); }
        }
        export const apiClient = new ApiClient();
      `,
      'app/src/adapters/network-status.ts': `
        export interface NetworkPort { isOnline(): Promise<boolean>; }
        export const networkStatus: NetworkPort = { isOnline: async () => true };
      `,
      'app/src/components/AppText.tsx': `
        import React from 'react';
        import { Text } from 'react-native';
        export function AppText(props: { children?: string; style?: object }) {
          return <Text {...props} style={[{ color: '#eef4ef' }, props.style]} />;
        }
      `,
      'app/src/components/GenericRow.tsx': `
        import React from 'react';
        import { Text } from 'react-native';
        export const identity = <T,>(x: T): T => x;
        export function Row<T extends { label: string }>({ item }: { item: T }) {
          return <Text>{identity(item).label}</Text>;
        }
      `,
    };

    for (const [rel, src] of Object.entries(samples)) {
      const cjs = transpileTsxModuleToCommonJs(src);
      expect(() => new Function('exports', '__require', '__h', '__frag', cjs), `Syntax error in ${rel}:\n${cjs}`).not.toThrow();
    }

    const ws = mkWorkspace(samples);
    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'Crypto Mobile Test', injectTwinScript: false });
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThanOrEqual(1);
    for (const [, body] of scripts) {
      expect(() => new Function(body ?? '')).not.toThrow();
    }
  });

  it('matches dynamic template testIDs in Maestro sync and skips stale scaffold flows when bespoke flows exist', async () => {
    const ws = mkWorkspace({
      'app/app.json': JSON.stringify({
        expo: {
          name: 'Crypto Demo',
          slug: 'crypto-demo',
          version: '1.0.0',
          platforms: ['ios', 'android'],
          ios: { bundleIdentifier: 'com.forgeflow.cryptodemo' },
          android: { package: 'com.forgeflow.cryptodemo' },
        },
      }),
      'app/eas.json': JSON.stringify({ build: { preview: {}, production: {} } }),
      'app/App.tsx': `
        import React from 'react';
        import { SafeAreaView, Pressable, Text } from 'react-native';
        export function MarketRow({ symbol }: { symbol: string }) {
          return <Pressable testID={\`market-\${symbol}\`} accessibilityRole="button"><Text>{symbol}</Text></Pressable>;
        }
        export default function App() {
          return <SafeAreaView><MarketRow symbol="BTC" /></SafeAreaView>;
        }
      `,
      '.maestro/smoke-flow.yaml': `appId: com.forgeflow.cryptodemo\n---\n- launchApp\n- tapOn:\n    id: "market-BTC"\n- assertVisible: "BTC"\n`,
      '.maestro/offline-resilience.yaml': `appId: com.forgeflow.cryptodemo\n---\n- launchApp\n- setAirplaneMode: enabled\n- tapOn:\n    id: "record-input"\n- inputText: "Offline Resilience Entry"\n- tapOn:\n    id: "submit-btn"\n- assertVisible:\n    id: "error-banner"\n`,
    });

    const checks = await runMobileChecks(ws, { target: 'contract-only' });
    const maestroCheck = checks.find((c) => c.id === 'MOBILE_MAESTRO_TESTID_SYNC');
    expect(maestroCheck?.passed).toBe(true);
    expect(maestroCheck?.detail).toContain('动态 testID');
  });

  it('approves 0-Critical non-security advisory AI reviews while still blocking critical and high security findings', () => {
    const ws = mkWorkspace({ 'src/app.mjs': 'export const ok = true;\n' });

    const advisory = buildCodeReviewReport({
      workspacePath: ws,
      reviewerName: 'adversarial-reviewer',
      aiReviewRaw: JSON.stringify({
        approved: false,
        summary: 'Advisories only',
        findings: [
          { severity: 'high', category: 'logic', file: 'package.json', title: 'External deps omitted', detail: 'Sandbox offline' },
          { severity: 'medium', category: 'edge_case', file: 'src/app.mjs', title: 'Consider retry', detail: 'Optional' },
        ],
      }),
    });
    expect(advisory.approved).toBe(true);
    expect(advisory.summary).toContain('放行');

    const secBlocked = buildCodeReviewReport({
      workspacePath: ws,
      reviewerName: 'adversarial-reviewer',
      aiReviewRaw: JSON.stringify({
        approved: true,
        summary: 'Looks fine',
        findings: [
          { severity: 'high', category: 'security', file: 'src/app.mjs', title: 'IDOR bypass', detail: 'Missing owner check' },
        ],
      }),
    });
    expect(secBlocked.approved).toBe(false);
  });

  it('uses adaptive modular blast-radius limits and strips echoed workspace-root prefixes safely', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 60; i++) files[`src/mod-${i}.ts`] = `export const v${i} = ${i};\n`;
    const ws = mkWorkspace(files);

    const limits = computeAdaptiveBlastRadiusLimits(ws);
    expect(limits.maxFilesPerRepair).toBe(18);
    expect(limits.maxLinesPerRepair).toBe(800);

    // 19 files / 602 lines (~31.7 lines/file) passes on modular workspace
    expect(isBlastRadiusExceeded({ filesChanged: 19, linesChanged: 602 }, { maxFiles: limits.maxFilesPerRepair, maxLines: limits.maxLinesPerRepair })).toBe(false);
    // 980 lines still blocked
    expect(isBlastRadiusExceeded({ filesChanged: 19, linesChanged: 980 }, { maxFiles: limits.maxFilesPerRepair, maxLines: limits.maxLinesPerRepair })).toBe(true);

    // Small synthetic limit still strictly enforced (no regression for unit tests)
    const guard = new RepairLoopGuard('init', { maxFilesPerRepair: 2, maxLinesPerRepair: 20 });
    const diff30 = ['diff --git a/src/a.ts b/src/a.ts', ...Array.from({ length: 30 }, (_, i) => `+const x${i}=${i};`)].join('\n');
    expect(guard.evaluateAttempt({
      attemptNo: 1, previousLayer: 'L2_TEST', nextLayer: null, nextError: null, rootCause: 'big', gitDiff: diff30, postStateHash: 'h1',
    }).verdict).toBe('stop_blast_radius');

    // Echoed workspace prefix stripped cleanly, while external paths stay blocked
    const resolved = assertSafeWorkspaceRelativeWrite(ws, `${ws}/src/mod-0.ts`);
    expect(resolved.normalized).toBe('src/mod-0.ts');
    const noLeadingSlash = assertSafeWorkspaceRelativeWrite(ws, `${ws.replace(/^\/+/, '')}/src/mod-1.ts`);
    expect(noLeadingSlash.normalized).toBe('src/mod-1.ts');
    expect(() => assertSafeWorkspaceRelativeWrite(ws, '/etc/passwd')).toThrow(/PATH_TRAVERSAL_BLOCKED/);
  });

  it('prevents keep-alive timeout in SEC_BACKEND_CRYPTO_AND_ERRORS after a 300KB 413 early return', async () => {
    const ws = mkWorkspace({ 'backend/src/server.mjs': 'export const ok = true;\n' });
    const server = http.createServer((req, res) => {
      const headers = {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
      };
      if (req.url === '/api/health') {
        res.writeHead(200, headers);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/records') {
        let total = 0;
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > 32_768 && !res.writableEnded) {
            res.writeHead(413, headers);
            res.end(JSON.stringify({ error: 'Payload too large' }));
            req.destroy();
          }
        });
        req.on('end', () => {
          if (!res.writableEnded) {
            res.writeHead(400, headers);
            res.end(JSON.stringify({ error: 'Invalid JSON' }));
          }
        });
        return;
      }
      if (req.url === '/api/records') {
        res.writeHead(200, headers);
        res.end(JSON.stringify({ records: [] }));
        return;
      }
      res.writeHead(404, headers);
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
      // Simulate DAST_MALFORMED_OVERSIZED with connection: close
      const huge = await fetch(`${baseUrl}/api/records`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify({ title: 'X'.repeat(300 * 1024) }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (huge) await huge.text().catch(() => '');

      const checks = await runFullStackSecurityPack(
        ws,
        {
          baseUrl,
          port: addr.port,
          healthPath: '/api/health',
          collectionPath: '/api/records',
          isCustomCommand: false,
          createPayload: (t) => ({ title: t }),
          close: async () => {},
        },
        { targetType: 'mobile', isStaticMockOnly: false }
      );
      const secBackend = checks.find((c) => c.id === 'SEC_BACKEND_CRYPTO_AND_ERRORS');
      expect(secBackend?.passed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.skipIf(!detectBrowserToolchain().available)(
    'prioritizes interactive TabBar controls over disclaimer text in Maestro and isolates per-component Fiber hooks across Expo RN screen switches',
    async () => {
      const ws = mkWorkspace({
        'app/App.tsx': `
          import React, { useEffect, useState } from 'react';
          import { Pressable, Text, TextInput, View } from 'react-native';
          import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
          import * as SecureStore from 'expo-secure-store';

          type Tab = 'markets' | 'orders' | 'assets';
          interface OrderRec { id: string; side: 'buy' | 'sell'; }

          const MarketRow = React.memo(function MarketRow({ symbol, onPress }: { symbol: string; onPress: () => void }) {
            return <Pressable testID={\`market-\${symbol}\`} accessibilityRole="button" onPress={onPress}><Text>{symbol}/USDT</Text></Pressable>;
          });

          function MarketsScreen({ onSelect }: { onSelect: (sym: string) => void }) {
            const [search, setSearch] = useState('');
            const [query, setQuery] = useState('');
            const list = ['BTC', 'ETH'].filter((s) => s.toLowerCase().includes(query.toLowerCase()));
            return (
              <View>
                <Text>行情</Text>
                <TextInput testID="market-search" value={search} onChangeText={(v) => { setSearch(v); setQuery(v.trim()); }} placeholder="搜索 BTC" />
                {list.map((s) => <MarketRow key={s} symbol={s} onPress={() => onSelect(s)} />)}
              </View>
            );
          }

          function TradeDetailScreen({ symbol, onDone }: { symbol: string; onDone: (o: OrderRec) => void }) {
            const [side, setSide] = useState<'buy' | 'sell'>('buy');
            const [result, setResult] = useState<OrderRec | null>(null);
            return (
              <View>
                <Text>参考价 {symbol}</Text>
                <Pressable accessibilityRole="button" onPress={() => setSide('buy')}><Text>买入</Text></Pressable>
                <Pressable accessibilityRole="button" onPress={() => setSide('sell')}><Text>卖出</Text></Pressable>
                <Pressable accessibilityRole="button" onPress={() => {
                  const rec: OrderRec = { id: 'ORD-' + side.toUpperCase(), side };
                  setResult(rec);
                  void SecureStore.setItemAsync('last_order', rec.id);
                }}><Text>{side === 'buy' ? '确认买入' : '确认卖出'}</Text></Pressable>
                {result ? (
                  <View>
                    <Text>订单编号 {result.id}</Text>
                    <Pressable accessibilityRole="button" onPress={() => onDone(result)}><Text>查看订单</Text></Pressable>
                  </View>
                ) : null}
              </View>
            );
          }

          function AssetsScreen() {
            return (
              <View>
                <Text>总权益 1000.00</Text>
                <Text>风险说明：本平台仅提供模拟行情与模拟交易，不构成投资建议。</Text>
              </View>
            );
          }

          function OrdersScreen({ orders }: { orders: OrderRec[] }) {
            const [persisted, setPersisted] = useState('');
            useEffect(() => {
              void SecureStore.getItemAsync('last_order').then((v) => { if (v) setPersisted(v); });
            }, []);
            return (
              <View>
                <Text>已成交 {orders.length}</Text>
                {persisted ? <Text>订单编号 {persisted}</Text> : null}
              </View>
            );
          }

          export default function App() {
            const [tab, setTab] = useState<Tab>('markets');
            const [selected, setSelected] = useState<string | null>(null);
            const [orders, setOrders] = useState<OrderRec[]>([]);
            return (
              <SafeAreaProvider>
                <SafeAreaView>
                  {selected ? (
                    <TradeDetailScreen symbol={selected} onDone={(o) => { setOrders((prev) => [o, ...prev]); setSelected(null); setTab('orders'); }} />
                  ) : tab === 'markets' ? (
                    <MarketsScreen onSelect={setSelected} />
                  ) : tab === 'orders' ? (
                    <OrdersScreen orders={orders} />
                  ) : (
                    <AssetsScreen />
                  )}
                  <View style={{ flexDirection: 'row' }}>
                    {(['markets', 'orders', 'assets'] as Tab[]).map((item) => {
                      const label = item === 'markets' ? '行情' : item === 'orders' ? '订单' : '资产';
                      return (
                        <Pressable key={item} accessibilityRole="tab" accessibilityLabel={label} onPress={() => { setTab(item); setSelected(null); }}>
                          <Text>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </SafeAreaView>
              </SafeAreaProvider>
            );
          }
        `,
        '.maestro/smoke-flow.yaml': [
          'appId: com.forgeflow.testcrypto',
          '---',
          '- launchApp',
          '- assertVisible: "行情"',
          '- tapOn:',
          '    id: "market-search"',
          '- inputText: "BTC"',
          '- tapOn:',
          '    id: "market-BTC"',
          '- assertVisible: "参考价"',
          '- tapOn: "买入"',
          '- tapOn: "确认买入"',
          '- assertVisible: "订单编号"',
          '- tapOn: "查看订单"',
          '- assertVisible: "已成交"',
          '- tapOn: "资产"',
          '- assertVisible: "风险说明"',
          '- tapOn: "行情"',
          '- tapOn:',
          '    id: "market-BTC"',
          '- tapOn: "卖出"',
          '- tapOn: "确认卖出"',
          '- assertVisible: "订单编号"',
          '- launchApp:',
          '    restart: true',
          '- tapOn: "订单"',
          '- assertVisible: "订单编号"',
        ].join('\n'),
      });

      const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'Crypto Fiber E2E' });
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      try {
        const res = await withPlaywrightPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true }, async (page, context) => {
          return runMaestroFlowsWithTrace(page, context, ws, baseUrl, { width: 393, height: 852 });
        });
        expect(res.passed, res.detail).toBe(true);
        const riskStep = res.steps.find((s) => s.action === 'assertVisible' && s.label.includes('风险说明'));
        const marketTabStep = res.steps.find((s, i) => i >= 10 && s.action === 'tapOn' && s.label.includes('行情'));
        expect(riskStep?.passed).toBe(true);
        expect(marketTabStep?.passed).toBe(true);
        expect(marketTabStep!.yRatio).toBeGreaterThan(riskStep!.yRatio);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );

  it('forwards Authorization, Idempotency-Key and X-Request-Id cleanly through virtual-device proxy and guards LivePreviewManager app auth', async () => {
    const ws = mkWorkspace({ 'app/App.tsx': 'export default function App() { return null; }' });
    const receivedHeaders: Array<Record<string, string | string[] | undefined>> = [];
    const upstream = http.createServer((req, res) => {
      receivedHeaders.push({ ...req.headers });
      if (req.url === '/api/empty') {
        res.writeHead(204, { 'x-request-id': 'req-204', 'etag': '"e-204"' });
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/orders') {
        res.writeHead(201, {
          'content-type': 'application/json',
          'etag': '"ord-1"',
          'x-request-id': String(req.headers['x-request-id'] ?? ''),
        });
        res.end(JSON.stringify({ auth: req.headers.authorization ?? null, idem: req.headers['idempotency-key'] ?? null }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upPort = (upstream.address() as { port: number }).port;
    const vdApp = await bootVirtualSurfaceFallbackServer(ws, {
      terminalFormFactor: 'mobile-cross',
      projectName: 'Proxy Test',
      proxyApiBaseUrl: `http://127.0.0.1:${upPort}`,
    });

    const preview = new LivePreviewManager();
    const accessKey = 'valid-preview-key-1234567890';
    (preview as unknown as { active: Map<string, unknown> }).active.set('run-auth', {
      info: { runId: 'run-auth', active: true, previewUrl: '/preview/run-auth/', port: upPort, startedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), terminalFormFactor: 'mobile-cross' },
      app: { baseUrl: `http://127.0.0.1:${upPort}`, port: upPort, healthPath: '/api/health', collectionPath: '/api/orders', isCustomCommand: false, createPayload: () => ({}), close: async () => {} },
      accessKey,
      expireTimer: setTimeout(() => {}, 60_000).unref(),
      workspacePath: ws,
      terminalFormFactor: 'mobile-cross',
    });
    const previewSrv = http.createServer((req, res) => {
      preview.proxyHttpRequest('run-auth', (req.url || '/').replace(/^\/preview\/run-auth/, '') || '/', req, res);
    });
    await new Promise<void>((resolve) => previewSrv.listen(0, '127.0.0.1', resolve));
    const pmPort = (previewSrv.address() as { port: number }).port;

    try {
      const postRes = await fetch(`${vdApp.baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer app-demo-tok',
          'idempotency-key': 'idem-xyz',
          'x-request-id': 'req-abc',
        },
        body: JSON.stringify({ amount: '10' }),
      });
      expect(postRes.status).toBe(201);
      expect(postRes.headers.get('etag')).toBe('"ord-1"');
      expect(postRes.headers.get('x-request-id')).toBe('req-abc');
      expect(await postRes.json()).toEqual({ auth: 'Bearer app-demo-tok', idem: 'idem-xyz' });

      const noContentRes = await fetch(`${vdApp.baseUrl}/api/empty`);
      expect(noContentRes.status).toBe(204);
      expect(noContentRes.headers.get('etag')).toBe('"e-204"');

      // LivePreviewManager strips external caller Authorization when no valid x-ff-preview-key is present
      const stripped = await fetch(`http://127.0.0.1:${pmPort}/preview/run-auth/api/me`, {
        headers: { authorization: 'Bearer platform-pat-secret', 'x-ff-app-authorization': 'Bearer spoofed' },
      }).then((r) => r.json()) as { auth: string | null };
      expect(stripped.auth).toBeNull();

      // LivePreviewManager forwards x-ff-app-authorization when valid x-ff-preview-key is present
      const forwarded = await fetch(`http://127.0.0.1:${pmPort}/preview/run-auth/api/me`, {
        headers: {
          authorization: 'Bearer platform-pat-secret',
          'x-ff-preview-key': accessKey,
          'x-ff-app-authorization': 'Bearer app-session-tok',
        },
      }).then((r) => r.json()) as { auth: string | null };
      expect(forwarded.auth).toBe('Bearer app-session-tok');
    } finally {
      await vdApp.close();
      await new Promise<void>((resolve) => previewSrv.close(() => resolve()));
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it.skipIf(!detectBrowserToolchain().available)(
    'runs Keyboard/Animated/AppState/Clipboard and unknown RN/Expo exports safely and emits Maestro StepForensics on failure',
    async () => {
      const ws = mkWorkspace({
        'app/App.tsx': `
          import React, { useEffect, useState } from 'react';
          import { Animated, AppState, Keyboard, SafeAreaView, Text, View, SomeFutureComponent, someFutureApi } from 'react-native';
          import * as Clipboard from 'expo-clipboard';
          import { FutureWidget, doFutureThing } from 'expo-some-future-pkg';

          export default function App() {
            const [status, setStatus] = useState('pending');
            useEffect(() => {
              Keyboard.dismiss();
              const v = new Animated.Value(0);
              Animated.timing(v, { toValue: 1, duration: 100 }).start();
              const sub = AppState.addEventListener('change', () => {});
              void Clipboard.setStringAsync('ok');
              void someFutureApi();
              void doFutureThing();
              void fetch('/api/fail-check').catch(() => {});
              setStatus('runtime-ok');
              return () => { sub.remove(); };
            }, []);
            return (
              <SafeAreaView>
                <View>
                  <Text>{status}</Text>
                  <SomeFutureComponent />
                  <FutureWidget />
                </View>
              </SafeAreaView>
            );
          }
        `,
        '.maestro/forensics.yaml': [
          'appId: com.forgeflow.forensics',
          '---',
          '- launchApp',
          '- assertVisible: "runtime-ok"',
          '- assertVisible: "NEVER_EXISTS_TEXT"',
        ].join('\n'),
      });

      const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'Crash-Proof RN Test' });
      const server = http.createServer((req, res) => {
        if (req.url === '/api/fail-check') {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      try {
        const res = await withPlaywrightPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true }, async (page, context) => {
          return runMaestroFlowsWithTrace(page, context, ws, baseUrl, { width: 393, height: 852 });
        });
        expect(res.passed).toBe(false);
        expect(res.detail).toContain('forensics.yaml#3');
        expect(res.detail).toContain('[StepForensics:');
        expect(res.detail).toContain('/api/fail-check->401');
        expect(res.detail).toContain('runtime-ok');
        expect(res.detail).not.toContain('runtimeErr=');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );

  it('excludes .pipeline telemetry, collapses Mini-Program 4-file quartets, separates new vs existing blast radius, locks repair-engineer scope, and checks TS via stripTypeScriptTypes', () => {
    const makeFileDiff = (rel: string, lines: number, isNew: boolean) => {
      const header = isNew
        ? [`diff --git a/${rel} b/${rel}`, 'new file mode 100644', '--- /dev/null', `+++ b/${rel}`, `@@ -0,0 +1,${lines} @@`]
        : [`diff --git a/${rel} b/${rel}`, `--- a/${rel}`, `+++ b/${rel}`, `@@ -1,${lines} +1,${lines} @@`];
      const body = Array.from({ length: lines }, (_, i) => `+const v${i} = ${i};`);
      return [...header, ...body].join('\n');
    };

    // 1. .pipeline/** excluded + 2 existing files (20 lines) + 85 brand-new Mini-Program files (20 x 4 quartets + 5 ts = 575 lines)
    const chunks: string[] = [
      makeFileDiff('.pipeline/run-log.jsonl', 300, false),
      makeFileDiff('.pipeline/logs/run-1.jsonl', 200, false),
      makeFileDiff('miniprogram/adapters/wechat-cache.ts', 12, false),
      makeFileDiff('package.json', 8, false),
    ];
    for (let i = 0; i < 20; i++) {
      for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
        chunks.push(makeFileDiff(`miniprogram/components/cmp-${i}/index.${ext}`, 7, true));
      }
    }
    for (let i = 0; i < 5; i++) {
      chunks.push(makeFileDiff(`miniprogram/services/svc-${i}.ts`, 3, true));
    }
    const mpDiff = chunks.join('\n');
    const mpBlast = measureDiffBlastRadius(mpDiff);
    expect(mpBlast.filesChanged).toBe(87);
    expect(mpBlast.modifiedExistingFiles).toBe(2);
    expect(mpBlast.createdNewFiles).toBe(85);
    expect(mpBlast.createdNewUnits).toBe(25);
    expect(mpBlast.linesChanged).toBe(595);
    expect(isBlastRadiusExceeded(mpBlast, { maxFiles: 20, maxLines: 800 })).toBe(false);

    const guard = new RepairLoopGuard('init-mp', { maxFilesPerRepair: 20, maxLinesPerRepair: 800 });
    expect(guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L1_STATIC',
      nextLayer: null,
      nextError: null,
      rootCause: 'Scaffolded missing miniprogram components',
      gitDiff: mpDiff,
      postStateHash: 'post-mp',
    }).verdict).toBe('continue');

    // 2. Updating 12 existing Mini-Program components (48 sibling files, 420 lines <= 800) collapses to 12 logical units
    const existingMpChunks: string[] = [];
    for (let i = 0; i < 12; i++) {
      existingMpChunks.push(makeFileDiff(`miniprogram/components/card-${i}/index.ts`, 15, false));
      existingMpChunks.push(makeFileDiff(`miniprogram/components/card-${i}/index.wxml`, 10, false));
      existingMpChunks.push(makeFileDiff(`miniprogram/components/card-${i}/index.wxss`, 8, false));
      existingMpChunks.push(makeFileDiff(`miniprogram/components/card-${i}/index.json`, 2, false));
    }
    const existingMpBlast = measureDiffBlastRadius(existingMpChunks.join('\n'));
    expect(existingMpBlast.filesChanged).toBe(48);
    expect(existingMpBlast.modifiedExistingUnits).toBe(12);
    expect(existingMpBlast.linesChanged).toBe(420);
    expect(isBlastRadiusExceeded(existingMpBlast, { maxFiles: 20, maxLines: 800 })).toBe(false);

    // 3. Destructive existing-file thrashing (30 distinct existing .ts files) STILL trips stop_blast_radius
    const thrashDiff = Array.from({ length: 30 }, (_, i) => makeFileDiff(`src/mod-${i}.ts`, 5, false)).join('\n');
    const thrashBlast = measureDiffBlastRadius(thrashDiff);
    expect(thrashBlast.modifiedExistingUnits).toBe(30);
    expect(isBlastRadiusExceeded(thrashBlast, { maxFiles: 20, maxLines: 800 })).toBe(true);
    expect(guard.evaluateAttempt({
      attemptNo: 2,
      previousLayer: 'L1_STATIC',
      nextLayer: 'L2_TEST',
      nextError: 'still failing',
      rootCause: 'Rewrote 30 unrelated modules',
      gitDiff: thrashDiff,
      postStateHash: 'post-thrash',
    }).verdict).toBe('stop_blast_radius');

    // 4. buildStagePrompt for repair-engineer includes ACTIVE SLICE CONTEXT & STRICT SURGICAL REPAIR SCOPE
    const ws = mkWorkspace({ 'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['src']) });
    const prompt = buildStagePrompt({
      role: 'repair-engineer',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'MiniDemo',
      slug: 'mini-demo',
      requirement: '移动端和微信小程序行情交易平台',
      profile: getProfileById('mobile-expo')!,
      workspacePath: ws,
      iterationNo: 2,
      slice: {
        id: 'SLICE-1',
        title: '精确交易领域与后端接口',
        scope: 'backend',
        description: 'Backend API slice',
        acceptanceCriteria: ['AC-1'],
        testFiles: ['tests/acceptance.test.mjs'],
      },
      repairContext: {
        attemptNo: 1,
        gateLayer: 'L1_STATIC',
        errorFingerprint: 'abc123',
        errorOutput: 'typecheck failed',
        lockedTestFiles: ['tests/acceptance.test.mjs'],
      },
    });
    expect(prompt).toContain('ACTIVE SLICE CONTEXT: SLICE-1 (backend)');
    expect(prompt).toContain('STRICT SURGICAL REPAIR SCOPE');

    // 5. buildRecursiveTypecheckScript accepts parameter named `namespace` and rejects invalid TS syntax
    const goodTsWs = mkWorkspace({
      'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['src']),
      'miniprogram/adapters/cache.ts': 'export function privateKey(namespace: string, kind: string): string { return `${namespace}:${kind}`; }\n',
    });
    expect(() => execFileSync(process.execPath, ['scripts/typecheck.mjs'], { cwd: goodTsWs, stdio: 'pipe' })).not.toThrow();

    const badTsWs = mkWorkspace({
      'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['src']),
      'miniprogram/adapters/broken.ts': 'export function broken(x: string): string { return (((; }\n',
    });
    expect(() => execFileSync(process.execPath, ['scripts/typecheck.mjs'], { cwd: badTsWs, stdio: 'pipe' })).toThrow();

    // 5b. buildRecursiveTypecheckScript also checks app/**/*.ts so mobile-expo catches SyntaxErrors in L1_STATIC
    const badMobileAppTsWs = mkWorkspace({
      'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['backend/src']),
      'app/src/data/api-client.ts': 'export const bad = raw.a ?? raw.b === null || raw.b === undefined;\n',
    });
    expect(() => execFileSync(process.execPath, ['scripts/typecheck.mjs'], { cwd: badMobileAppTsWs, stdio: 'pipe' })).toThrow();
  });

  it('compiles TS class fields, optional constructor params, and React class ErrorBoundaries cleanly in RN-Web compiler and isolates broken orphan modules', () => {
    const classTsx = `
      import React, { Component, type ErrorInfo, type ReactNode } from 'react';
      import { Text, View } from 'react-native';
      import Svg, { Path } from 'react-native-svg';

      export class ApiError extends Error {
        status: number;
        code: string;
        requestId?: string;
        fieldErrors?: { field: string; message: string }[];
        constructor(status: number, code: string, message: string, requestId?: string, fieldErrors?: { field: string; message: string }[]) {
          super(message);
          this.status = status;
          this.code = code;
          this.requestId = requestId;
          this.fieldErrors = fieldErrors;
        }
      }

      class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
        state = { hasError: false };
        static getDerivedStateFromError() { return { hasError: true }; }
        componentDidCatch(_e: Error, _info: ErrorInfo) {}
        render() { return this.state.hasError ? <Text>Error</Text> : this.props.children; }
      }

      export default function App() {
        return (
          <ErrorBoundary>
            <View>
              <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M3 17l5-6" /></Svg>
              <Text>BTC交易平台</Text>
            </View>
          </ErrorBoundary>
        );
      }
    `;
    const cjs = transpileTsxModuleToCommonJs(classTsx);
    expect(() => new Function('exports', '__require', '__h', '__frag', cjs)).not.toThrow();

    // Even if an unimported orphan file in app/src/ has invalid JS operator precedence, the compiled HTML bundle parses cleanly
    const ws = mkWorkspace({
      'app/App.tsx': classTsx,
      'app/src/data/orphan-broken.ts': 'export const x = a ?? b === null || b === undefined ? null : 1;\n',
    });
    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'BTC交易平台', injectTwinScript: false });
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] ?? '');
    expect(scripts.length).toBeGreaterThanOrEqual(1);
    for (const s of scripts) {
      expect(() => new Function(s)).not.toThrow();
    }
  });

  it('extracts inline <svg> tab icons, strips hidden tab badges, maps warm-ink tokens, and aligns Maestro scaffold flows to promoted tabs', () => {
    const tokensCss = `:root {
      --ff-color-bg: #f4efe6;
      --ff-surface-1: #fbf8f2;
      --ff-surface-2: #f1ebe0;
      --ff-ink-1: #211d18;
      --ff-ink-2: #57503f;
      --ff-ink-3: #8a8172;
      --ff-color-primary: #c84b31;
      --ff-color-fav: #d99a2b;
      --ff-up: #c84b31;
      --ff-down: #2d5a43;
      --ff-r-card: 16px;
      --ff-r-control: 12px;
      --ff-color-badge-btc-1: #e89b3c;
    }`;
    const protoHtml = `<!doctype html><html><body>
      <svg class="brandmark" viewBox="0 0 40 40"><rect x="1" y="1" width="38" height="38" rx="12"/></svg>
      <nav class="tabbar">
        <button class="tab" data-tab="markets"><svg viewBox="0 0 24 24"><path d="M3 17l5-6"/></svg>行情</button>
        <button class="tab" data-tab="orders"><svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18"/></svg>订单<span class="tab-dot" hidden>1</span></button>
      </nav>
    </body></html>`;

    const ds = extractPrototypeDesignSystemFromStrings(protoHtml, tokensCss, 'mobile-cross');
    expect(ds.colors.text).toBe('#211d18');
    expect(ds.colors.textMuted).toBe('#57503f');
    expect(ds.colors.accent).toBe('#d99a2b');
    expect(ds.colors.positive).toBe('#c84b31');
    expect(ds.colors.negative).toBe('#2d5a43');
    expect(ds.radius.card).toBe(16);
    expect(ds.coinColors.BTC).toBe('#e89b3c');
    expect(ds.tabs).toEqual([
      { id: 'markets', label: '行情', iconId: 'tab-markets' },
      { id: 'orders', label: '订单', iconId: 'tab-orders' },
    ]);
    expect(ds.symbols.map((s) => s.id)).toEqual(expect.arrayContaining(['tab-markets', 'tab-orders', 'brandmark']));

    const ws = mkWorkspace({});
    getProfileById('mobile-expo')!.scaffold(ws, {
      projectName: 'BTC交易平台',
      slug: 'btc-demo',
      requirement: '移动端 BTC 交易平台',
      stackPreferences: null,
    });
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/design-tokens.css'), tokensCss, 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), protoHtml, 'utf8');

    const promoted = promoteDesignPrototypeToExpoRn(ws, { overwriteAppEntry: true });
    expect(promoted.promoted).toBe(true);
    expect(promoted.symbolCount).toBeGreaterThanOrEqual(3);
    const smoke = fs.readFileSync(path.join(ws, '.maestro/smoke-flow.yaml'), 'utf8');
    const offline = fs.readFileSync(path.join(ws, '.maestro/offline-resilience.yaml'), 'utf8');
    expect(smoke).toContain('id: "tab-orders"');
    expect(smoke).not.toContain('record-input');
    expect(offline).toContain('id: "tab-orders"');
    expect(offline).not.toContain('record-input');

    // Scaffolded runtime-guard supports intent-scoped Idempotency-Key across retries
    const guardSrc = fs.readFileSync(path.join(ws, 'app/src/security/runtime-guard.ts'), 'utf8');
    expect(guardSrc).toContain('export function createIdempotencyKey()');
    expect(guardSrc).toContain('buildMutationSecurityHeaders(idempotencyKey?: string)');
  });

  it('blocks PlaceholderScreen tabs, stale scaffold locks, monolith-forcing App.tsx regexes, and anonymous protected-route scenario deadlocks', async () => {
    const ws = mkWorkspace({
      'app/app.json': JSON.stringify({
        expo: {
          name: 'BTC交易平台',
          slug: 'btc-app',
          version: '1.0.0',
          platforms: ['ios', 'android'],
          ios: { bundleIdentifier: 'com.forgeflow.btcapp' },
          android: { package: 'com.forgeflow.btcapp' },
        },
      }),
      'app/eas.json': JSON.stringify({ build: { preview: {}, production: {} } }),
      '.pipeline/02-spec.md': '# Spec\n- AC-1: GET /api/v1/markets\n- AC-2: POST /api/v1/orders\n',
      '.pipeline/schema.sql': 'CREATE TABLE fin_orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);\n',
      '.pipeline/design-prototype.html': '<html><body><nav class="tabbar"><button data-tab="markets">行情</button><button data-tab="orders">订单</button></nav></body></html>',
      'app/App.tsx': [
        "import React from 'react';",
        "import { View, Text } from 'react-native';",
        "import { RecordCard } from './src/components/RecordCard';",
        'function PlaceholderScreen({ title }: { title: string }) { return <View><Text>{title}</Text></View>; }',
        ...Array.from({ length: 100 }, (_, i) => `// line ${i}`),
        'export default function App() { return <PlaceholderScreen title="订单" />; }',
      ].join('\n'),
      '.maestro/smoke-flow.yaml': 'appId: com.forgeflow.btcapp\n---\n- launchApp\n- tapOn:\n    id: "record-input"\n- inputText: "Maestro Smoke Check"\n',
      '.pipeline/acceptance-scenarios.json': JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'anon-order',
            title: 'Orders',
            kind: 'api',
            steps: [{ action: 'api_assert', method: 'POST', path: '/api/v1/orders', expectStatus: 201, expectJsonContains: { requestId: true } }],
          },
        ],
      }),
      'tests/acceptance.test.mjs': `
        import fs from 'node:fs';
        import assert from 'node:assert/strict';
        const app = fs.readFileSync('app/App.tsx', 'utf8');
        assert.match(app, /testID="retry-btn"/);
        assert.match(app, /FlatList/);
        assert.match(app, /error-banner/);
      `,
    });

    const qual = evaluateWorkspaceQuality(ws, 'mobile');
    expect(qual.blockers.some((b) => b.rule === 'NO_PLACEHOLDER_SCREEN')).toBe(true);

    const s4Issues = await inspectS4MobileClientReadiness(ws);
    expect(s4Issues.some((e) => e.includes('NO_PLACEHOLDER_SCREEN'))).toBe(true);

    const preLockErrs = inspectPreLockTestContracts(ws, [
      '.maestro/smoke-flow.yaml',
      '.pipeline/acceptance-scenarios.json',
      'tests/acceptance.test.mjs',
    ]);
    expect(preLockErrs.some((e) => e.includes('STALE_SCAFFOLD_TEST_LOCK'))).toBe(true);
    expect(preLockErrs.some((e) => e.includes('ANON_PROTECTED_ROUTE_TEST_DEADLOCK'))).toBe(true);
    expect(preLockErrs.some((e) => e.includes('MONOLITH_FORCING_UI_TEST'))).toBe(true);

    const scenErrs = validateAcceptanceScenariosContent(fs.readFileSync(path.join(ws, '.pipeline/acceptance-scenarios.json'), 'utf8'));
    expect(scenErrs.some((e) => e.includes('requestId') && e.includes('布尔值 true'))).toBe(true);

    // Financial/trading UX expansion requires public first-screen browsing + Bearer auth on private routes
    const ux = deriveUxExpansionForRequirement('移动端 BTC 交易平台', 'mobile');
    expect(ux.restrainedNonGoals.some((g) => g.includes('Bearer Token') && g.includes('401'))).toBe(true);
  });

  it('supports recursive array-contains subset matching in expectJsonContains and selects top-level backend domain modules for mutation testing', async () => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.startsWith('/api/v1/markets')) {
        res.end(JSON.stringify({
          items: [
            { symbol: 'BTC-USDT', baseAsset: 'BTC', quoteAsset: 'USDT', lastPrice: '67250.00', positive: true },
            { symbol: 'SOL-USDT', baseAsset: 'SOL', quoteAsset: 'USDT', lastPrice: '172.84', positive: false },
          ],
        }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    try {
      const ws = mkWorkspace({
        '.pipeline/acceptance-scenarios.json': JSON.stringify({
          version: 1,
          scenarios: [
            {
              id: 'markets-subset',
              title: 'Array subset check',
              kind: 'api',
              steps: [
                {
                  action: 'api_assert',
                  method: 'GET',
                  path: '/api/v1/markets',
                  expectStatus: 200,
                  expectJsonContains: { items: [{ symbol: 'BTC-USDT', positive: true }] },
                },
              ],
            },
          ],
        }),
        'backend/src/api.mjs': "import { listOrders } from './financial-domain.mjs'; export function createMobileApiServer() { return listOrders; }\n",
        'backend/src/store.mjs': 'export function listRecords() { return []; }\n',
        'backend/src/financial-domain.mjs': 'export function listOrders(limit) { if (!limit) return []; return [limit]; }\n',
        'tests/acceptance.test.mjs': "import { createMobileApiServer } from '../backend/src/api.mjs'; createMobileApiServer();\n",
      });
      const res = await runAcceptanceScenarios(ws, `http://127.0.0.1:${port}`);
      expect(res.results[0]?.passed).toBe(true);
      expect(selectTargetFiles(ws)).toEqual(['backend/src/financial-domain.mjs']);
    } finally {
      srv.close();
    }
  });
});
