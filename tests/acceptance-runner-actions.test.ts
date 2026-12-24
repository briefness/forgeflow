import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_SCENARIOS_FILE,
  runAcceptanceScenarios,
  validateAcceptanceScenariosFile,
} from '../src/core/acceptance-runner.js';
import { inspectSelfContradictoryTestDeadlocks } from '../src/core/orchestration/stage-contracts.js';
import { compileExpoRnWorkspaceToHtml } from '../src/core/qa/rn-web-compiler.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function makeTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeScenarios(ws: string, payload: unknown): void {
  const abs = path.join(ws, ACCEPTANCE_SCENARIOS_FILE);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2), 'utf8');
}

function startServer(handler: http.RequestListener): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(`http://127.0.0.1:${addr.port}`);
      else reject(new Error('No ephemeral port'));
    });
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('acceptance-runner rawBody, browser actions & S3 schema validation', () => {
  it('sends rawBody and string body verbatim over HTTP with {{uid}} interpolation (no empty or double-stringified JSON)', async () => {
    const receivedRaw: string[] = [];
    const baseUrl = await startServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/items') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          receivedRaw.push(raw);
          let parsed: Record<string, unknown> = {};
          try { parsed = JSON.parse(raw) as Record<string, unknown>; } catch { /* leave empty */ }
          if (typeof parsed.title !== 'string' || !parsed.title.trim()) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'VALIDATION_ERROR: title is required' }));
            return;
          }
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ item: { status: 'active', title: parsed.title } }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ws = makeTemp('ff-acc-rawbody-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'raw-proto-and-string-body',
          title: 'rawBody 与 string body 原样发送',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              method: 'POST',
              path: '/api/items',
              rawBody: '{"__proto__":{"admin":true},"title":"Safe-{{uid}}"}',
              expectStatus: 201,
              expectJsonContains: { 'item.status': 'active' },
            },
            {
              action: 'api_assert',
              method: 'POST',
              path: '/api/items',
              body: '{"title":"Direct-{{uid}}"}',
              expectStatus: 201,
              expectJsonContains: { 'item.status': 'active' },
            },
          ],
        },
      ],
    });

    const { checks, results } = await runAcceptanceScenarios(ws, baseUrl);
    expect(checks).toHaveLength(1);
    expect(results[0]?.passed).toBe(true);
    expect(receivedRaw).toHaveLength(2);
    expect(receivedRaw[0]).toContain('"__proto__":{"admin":true}');
    expect(receivedRaw[0]).toMatch(/"title":"Safe-[a-z0-9]+"/);
    expect(receivedRaw[0]).not.toContain('{{uid}}');
    expect(receivedRaw[1]).toMatch(/^\{"title":"Direct-[a-z0-9]+"\}/);
  });

  it('executes set_viewport, click, press(Escape), and fails explicitly on unknown actions in Chromium', async () => {
    const browser = detectBrowserToolchain(true);
    if (!browser.available || !browser.executablePath) return;

    const baseUrl = await startServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    [data-menu-toggle] { display: none; }
    #mobile-menu { display: none; }
    #mobile-menu.open { display: block; }
    @media (max-width: 640px) {
      [data-menu-toggle] { display: inline-flex; }
    }
  </style>
</head>
<body>
  <button type="button" data-menu-toggle>菜单</button>
  <nav id="mobile-menu"><a href="#markets">演示行情</a></nav>
  <script>
    const btn = document.querySelector('[data-menu-toggle]');
    const menu = document.getElementById('mobile-menu');
    btn.addEventListener('click', () => menu.classList.add('open'));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.classList.remove('open'); });
  </script>
</body>
</html>`);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ws = makeTemp('ff-acc-browser-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'responsive-shell',
          title: '桌面切移动视口并按 Escape 关闭菜单',
          kind: 'browser',
          steps: [
            { action: 'goto', path: '/' },
            { action: 'set_viewport', width: 375, height: 812 },
            { action: 'click', selector: '[data-menu-toggle]' },
            { action: 'assert_text', selector: '#mobile-menu', text: '演示行情' },
            { action: 'press', key: 'Escape' },
            { action: 'assert_hidden', selector: '#mobile-menu' },
          ],
        },
        {
          id: 'unknown-action-fails',
          title: '未知动作必须显式报错',
          kind: 'browser',
          steps: [
            { action: 'goto', path: '/' },
            { action: 'nonexistent_action' },
          ],
        },
      ],
    });

    const { results } = await runAcceptanceScenarios(ws, baseUrl);
    const responsive = results.find((r) => r.id === 'responsive-shell');
    const unknown = results.find((r) => r.id === 'unknown-action-fails');
    expect(responsive?.passed).toBe(true);
    expect(unknown?.passed).toBe(false);
    expect(unknown?.steps.find((s) => !s.passed)?.error).toContain('不支持的验收剧本动作');
  });

  it('validateAcceptanceScenariosFile & inspectSelfContradictoryTestDeadlocks catch invalid schemas and accept valid ones', () => {
    const badWs = makeTemp('ff-acc-schema-bad-');
    writeScenarios(
      badWs,
      `{
        "version": 1,
        "scenarios": [
          {
            "id": "proto-trap",
            "kind": "api",
            "steps": [
              { "action": "api_assert", "method": "POST", "path": "/api/items", "body": { "__proto__": { "admin": true }, "title": "x" }, "expectStatus": 201 }
            ]
          },
          {
            "id": "bad-viewport",
            "kind": "browser",
            "steps": [
              { "action": "set_viewport", "width": 0, "height": 812 },
              { "action": "magic_unknown" }
            ]
          }
        ]
      }`
    );

    const errs = inspectSelfContradictoryTestDeadlocks(badWs, []);
    const joined = errs.join('\n');
    expect(joined).toContain('__proto__');
    expect(joined).toContain('set_viewport 需要正数 width 和 height');
    expect(joined).toContain('不支持的动作 "magic_unknown"');

    const goodWs = makeTemp('ff-acc-schema-good-');
    writeScenarios(goodWs, {
      version: 1,
      scenarios: [
        {
          id: 'valid-api',
          title: 'ok',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              method: 'POST',
              path: '/api/items',
              rawBody: '{"__proto__":{"admin":true},"title":"safe-{{uid}}"}',
              expectStatus: 201,
            },
          ],
        },
        {
          id: 'valid-browser',
          title: 'ok',
          kind: 'browser',
          steps: [
            { action: 'goto', path: '/' },
            { action: 'set_viewport', width: 375, height: 812 },
            { action: 'press', key: 'Escape' },
          ],
        },
      ],
    });
    expect(validateAcceptanceScenariosFile(goodWs)).toEqual([]);
  });

  it('normalizes nested request/expect + query + {{runId}} + absent headers + bodyMustNotContain without crashing', async () => {
    const baseUrl = await startServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname === '/api/health') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'DENY',
        });
        res.end(JSON.stringify({ ok: true, requestId: req.headers['x-request-id'] ?? '' }));
        return;
      }
      if (u.pathname === '/api/v1/markets') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, q: u.searchParams.get('q'), limit: u.searchParams.get('limit') }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ws = makeTemp('ff-acc-nested-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'nested-health-and-query',
          title: '嵌套 request/expect 格式兼容',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              request: {
                method: 'GET',
                path: '/api/health',
                headers: { 'X-Request-Id': 'req-{{runId}}' },
              },
              expect: {
                status: 200,
                headers: {
                  'x-content-type-options': 'nosniff',
                  'x-frame-options': 'DENY',
                  'x-powered-by': null,
                },
                bodyMustNotContain: ['/backend/', 'SQLITE_ERROR'],
              },
            },
            {
              action: 'api_assert',
              request: {
                method: 'GET',
                path: '/api/v1/markets',
                query: { q: '比特币', limit: '20' },
              },
              expect: {
                statusIn: [200],
                jsonContains: { ok: true, q: '比特币', limit: '20' },
              },
            },
          ],
        },
      ],
    });

    expect(validateAcceptanceScenariosFile(ws)).toEqual([]);
    const { results } = await runAcceptanceScenarios(ws, baseUrl);
    expect(results[0]?.passed).toBe(true);
  });

  it('never throws uncaught TypeError on malformed steps and honors apiOnly + testID/text shorthands', async () => {
    const baseUrl = await startServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>
        <button data-testid="open-btn" onclick="document.getElementById('msg').textContent='已打开'">打开弹窗</button>
        <div id="msg"></div>
      </body></html>`);
    });

    const ws = makeTemp('ff-acc-malformed-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'malformed-api-step',
          title: '缺失 path/method 不得抛 TypeError',
          kind: 'api',
          steps: [{ action: 'api_assert' }],
        },
        {
          id: 'mobile-browser-skip',
          title: 'apiOnly 时跳过纯移动端浏览器剧本',
          kind: 'browser',
          steps: [
            { action: 'goto', path: '/' },
            { action: 'click', testID: 'open-btn' },
            { action: 'assert_text', text: '已打开' },
          ],
        },
      ],
    });

    // 1. With apiOnly=true: malformed api returns clean failed step (never throws), browser skipped
    const apiOnlyRes = await runAcceptanceScenarios(ws, baseUrl, { apiOnly: true });
    expect(apiOnlyRes.results).toHaveLength(1);
    expect(apiOnlyRes.results[0]?.passed).toBe(false);
    expect(apiOnlyRes.results[0]?.steps[0]?.error).toContain('api_assert 缺少有效的 method 或 path');

    // 2. With apiOnly=false: testID shorthand works cleanly in Chromium
    const browser = detectBrowserToolchain(true);
    if (browser.available && browser.executablePath) {
      const fullRes = await runAcceptanceScenarios(ws, baseUrl, { apiOnly: false });
      const b = fullRes.results.find((r) => r.id === 'mobile-browser-skip');
      expect(b?.passed).toBe(true);
    }
  });

  it('RN-Web shim provides React 18 hooks (useSyncExternalStore, useId, useReducer, useTransition) in Chromium', async () => {
    const browser = detectBrowserToolchain(true);
    if (!browser.available || !browser.executablePath) return;

    const ws = makeTemp('ff-rn-hooks-');
    const appDir = path.join(ws, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'App.tsx'),
      `import React, { useSyncExternalStore, useId, useReducer, useTransition } from 'react';
import { View, Text, Pressable } from 'react-native';

let count = 42;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const getSnapshot = () => count;
function inc() { count += 1; listeners.forEach((cb) => cb()); }

export default function App() {
  const val = useSyncExternalStore(subscribe, getSnapshot);
  const id = useId();
  const [step, dispatch] = useReducer((s: number, a: number) => s + a, 1);
  const [pending, startTransition] = useTransition();
  return (
    <View testID="hooks-root">
      <Text testID="store-val">{String(val)}</Text>
      <Text testID="hook-id">{id}</Text>
      <Text testID="reducer-val">{String(step)}</Text>
      <Text testID="pending-val">{pending ? 'busy' : 'idle'}</Text>
      <Pressable testID="inc-btn" onPress={() => startTransition(() => { inc(); dispatch(1); })}>
        <Text>增加</Text>
      </Pressable>
    </View>
  );
}
`,
      'utf8'
    );

    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'HooksCheck', injectTwinScript: false });
    const out = await withPlaywrightPage(
      { executablePath: browser.executablePath, viewport: { width: 393, height: 852 } },
      async (page) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.setContent(html, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(80);
        const before = await page.evaluate(() => ({
          storeVal: document.querySelector('[data-testid="store-val"]')?.textContent ?? '',
          hookId: document.querySelector('[data-testid="hook-id"]')?.textContent ?? '',
          reducerVal: document.querySelector('[data-testid="reducer-val"]')?.textContent ?? '',
          pendingVal: document.querySelector('[data-testid="pending-val"]')?.textContent ?? '',
        }));
        await page.getByTestId('inc-btn').click();
        await page.waitForTimeout(80);
        const after = await page.evaluate(() => ({
          storeVal: document.querySelector('[data-testid="store-val"]')?.textContent ?? '',
          reducerVal: document.querySelector('[data-testid="reducer-val"]')?.textContent ?? '',
        }));
        return { before, after, errors };
      }
    );

    expect(out.errors).toEqual([]);
    expect(out.before.storeVal).toBe('42');
    expect(out.before.hookId.startsWith('ff-rn-')).toBe(true);
    expect(out.before.reducerVal).toBe('1');
    expect(out.before.pendingVal).toBe('idle');
    expect(out.after.storeVal).toBe('43');
    expect(out.after.reducerVal).toBe('2');
  });

  it('supports repeat + uniqueIdempotencyKeyPerAttempt + containsStatus, rawBodyGenerator, step-id chaining with scalar preservation, and expect.json wildcard contains', async () => {
    let hitCount = 0;
    let seenVersionType = '';
    let seenOversizedBytes = 0;
    const seenKeys = new Set<string>();
    const baseUrl = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const idem = String(req.headers['idempotency-key'] ?? '');
        if (req.method === 'POST' && req.url === '/api/v1/orders') {
          if (idem.length < 16 || idem.length > 128) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ code: 'VALIDATION_ERROR', message: 'Idempotency-Key 必须为 16–128 个字符' }));
            return;
          }
          if (Buffer.byteLength(raw, 'utf8') > 16384) {
            seenOversizedBytes = Buffer.byteLength(raw, 'utf8');
            res.writeHead(413, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ code: 'PAYLOAD_TOO_LARGE' }));
            return;
          }
          const body = JSON.parse(raw || '{}') as { type?: string };
          if (body.type === 'limit') {
            res.writeHead(201, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ data: { id: 'ord-42', version: 1, status: 'open' } }));
            return;
          }
          seenKeys.add(idem);
          hitCount++;
          if (hitCount >= 4) {
            res.writeHead(429, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ code: 'RATE_LIMITED' }));
            return;
          }
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ code: 'VALIDATION_ERROR' }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/portfolio') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: { frozenUsdt: '670.00000000', balances: [{ asset: 'BTC' }, { asset: 'USDT' }] } }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/orders/ord-42/cancel') {
          const parsed = JSON.parse(raw || '{}') as { version?: unknown };
          seenVersionType = typeof parsed.version;
          if (parsed.version !== 1) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ code: 'VALIDATION_ERROR', message: 'version 必须为正整数' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: { status: 'cancelled' } }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    const ws = makeTemp('ff-acc-dsl-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'limit-cancel-chain',
          title: 'step id 链式取值与数字类型保留',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              id: 'limit-create',
              request: {
                method: 'POST',
                path: '/api/v1/orders',
                headers: { 'Idempotency-Key': 'scenario-limit-create-{{runId}}' },
                body: { type: 'limit' },
              },
              expect: { statusIn: [200, 201], jsonPath: '$.data.status', equals: 'open' },
            },
            {
              action: 'api_assert',
              request: { method: 'GET', path: '/api/v1/portfolio' },
              expect: {
                status: 200,
                json: [
                  { path: '$.data.frozenUsdt', equals: '670.00000000' },
                  { path: '$.data.balances[*].asset', contains: 'USDT' },
                ],
              },
            },
            {
              action: 'api_assert',
              request: {
                method: 'POST',
                path: '/api/v1/orders/{{limit-create.data.id}}/cancel',
                headers: { 'Idempotency-Key': 'scenario-limit-cancel-{{runId}}' },
                body: { version: '{{limit-create.data.version}}' },
              },
              expect: { status: 200, jsonPath: '$.data.status', equals: 'cancelled' },
            },
          ],
        },
        {
          id: 'body-limit-and-rate-limit',
          title: '超大请求体与限流重试验证',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              request: {
                method: 'POST',
                path: '/api/v1/orders',
                headers: { 'Idempotency-Key': 'scenario-oversized-{{runId}}' },
                rawBodyGenerator: { jsonPaddingBytes: 18000 },
              },
              expect: { status: 413, code: 'PAYLOAD_TOO_LARGE' },
            },
            {
              action: 'api_assert',
              repeat: 6,
              request: {
                method: 'POST',
                path: '/api/v1/orders',
                body: {},
                uniqueIdempotencyKeyPerAttempt: true,
              },
              expect: { containsStatus: 429, code: 'RATE_LIMITED' },
            },
          ],
        },
      ],
    });

    expect(validateAcceptanceScenariosFile(ws)).toEqual([]);
    const { results } = await runAcceptanceScenarios(ws, baseUrl);
    expect(results.every((r) => r.passed)).toBe(true);
    expect(seenVersionType).toBe('number');
    expect(seenOversizedBytes).toBeGreaterThanOrEqual(18000);
    expect(seenKeys.size).toBe(4);
  });

  it('rejects unresolved placeholders, replay DSL, and missing status matchers during S3 validation', () => {
    const ws = makeTemp('ff-acc-strict-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'bad-dsl',
          title: '非法占位符与未知 DSL',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              request: { method: 'POST', path: '/api/v1/orders/{{missing-step.data.id}}/cancel' },
              expect: { code: 'VALIDATION_ERROR' },
              replay: { sameRequestAndKey: true },
            },
          ],
        },
      ],
    });
    const errs = validateAcceptanceScenariosFile(ws).join('\n');
    expect(errs).toContain('未定义的模板变量 "{{missing-step.data.id}}"');
    expect(errs).toContain('replay');
    expect(errs).toContain('必须显式声明状态码断言');
  });

  it('deep-equals arrays in assertSubset (empty [] === [] and matching elements), resolves step summary placeholders, and allows benign expect annotations with a status matcher', async () => {
    const baseUrl = await startServer((req, res) => {
      if (req.url === '/api/v1/markets?q=empty') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [], items: ['a', 'b'] }));
        return;
      }
      if (req.url === '/api/v1/markets?q=nonempty') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [1] }));
        return;
      }
      if (req.url === '/api/v1/orders' && req.method === 'POST') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'ord-42' } }));
        return;
      }
      if (req.url === '/api/v1/orders/ord-42/cancel' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { status: 'cancelled' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const ws = makeTemp('ff-acc-arr-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'array-deep-eq-pass',
          title: '数组深比较通过且允许无害注释字段',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              request: { method: 'GET', path: '/api/v1/markets?q=empty' },
              expect: { status: 200, jsonPath: '$.data', equals: [], uniqueIds: true, noDuplicates: true },
            },
            {
              action: 'api_assert',
              request: { method: 'GET', path: '/api/v1/markets?q=empty' },
              expect: { status: 200, jsonContains: { items: ['a', 'b'] } },
            },
          ],
        },
        {
          id: 'array-deep-eq-fail',
          title: '数组内容不一致仍必须失败',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              request: { method: 'GET', path: '/api/v1/markets?q=nonempty' },
              expect: { status: 200, jsonPath: '$.data', equals: [] },
            },
          ],
        },
        {
          id: 'resolved-summary',
          title: '步骤摘要应显示解析后的真实 ID',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              id: 'create-step',
              request: { method: 'POST', path: '/api/v1/orders' },
              expect: { status: 201 },
            },
            {
              action: 'api_assert',
              request: { method: 'POST', path: '/api/v1/orders/{{create-step.data.id}}/cancel' },
              expect: { status: 200 },
            },
          ],
        },
      ],
    });

    expect(validateAcceptanceScenariosFile(ws)).toEqual([]);
    const { results } = await runAcceptanceScenarios(ws, baseUrl);
    expect(results.find((r) => r.id === 'array-deep-eq-pass')?.passed).toBe(true);
    expect(results.find((r) => r.id === 'array-deep-eq-fail')?.passed).toBe(false);
    const resolvedSummary = results.find((r) => r.id === 'resolved-summary')?.steps[1]?.summary ?? '';
    expect(resolvedSummary).toContain('/api/v1/orders/ord-42/cancel');
    expect(resolvedSummary).not.toContain('{{create-step.data.id}}');
  });

  it('chains API variables across sequential scenarios and infers mobile viewport & scenario-level path in headless Chrome', async () => {
    const baseUrl = await startServer((req, res) => {
      if (req.url === '/api/v1/orders' && req.method === 'POST') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'ord-cross-99', symbol: 'BTC/USDT' } }));
        return;
      }
      if (req.url === '/api/v1/orders/ord-cross-99/cancel' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'ord-cross-99', status: 'canceled' } }));
        return;
      }
      if (req.url === '/api/v1/orders/ord-cross-99' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'ord-cross-99', status: 'canceled' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        #menuBtn { display: none; }
        @media (max-width: 640px) { #menuBtn { display: inline-block; } }
      </style></head><body>
        <main data-testid="market-screen"><h1>Markets</h1><button id="menuBtn" type="button">Menu</button><p id="out"></p></main>
        <script>document.getElementById('menuBtn').addEventListener('click', () => { document.getElementById('out').textContent = 'opened'; });</script>
      </body></html>`);
    });

    const ws = makeTemp('ff-acc-cross-');
    writeScenarios(ws, {
      version: 1,
      scenarios: [
        {
          id: 'create-order-replay',
          title: '创建订单并导出响应与变量',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              id: 'create-order-replay',
              method: 'POST',
              path: '/api/v1/orders',
              expectStatus: 201,
              saveJsonPath: { from: 'data.id', as: 'orderId' },
            },
          ],
        },
        {
          id: 'cancel-created-order',
          title: '跨剧本引用前置步骤 ID 取消订单',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              id: 'cancel-created-order',
              method: 'POST',
              path: '/api/v1/orders/{{create-order-replay.data.id}}/cancel',
              expectStatus: 200,
              expectJsonContains: { data: { status: 'canceled' } },
            },
          ],
        },
        {
          id: 'fetch-by-saved-var',
          title: '跨剧本引用 saveJsonPath.as 变量查询订单',
          kind: 'api',
          steps: [
            {
              action: 'api_assert',
              method: 'GET',
              path: '/api/v1/orders/{{orderId}}',
              expectStatus: 200,
            },
          ],
        },
        {
          id: 'web-responsive-navigation-journey',
          title: '移动端导航可达',
          kind: 'browser',
          steps: [
            { action: 'goto', path: '/', note: '在 375px 移动视口打开首页' },
            { action: 'click', selector: '#menuBtn', note: '打开移动导航' },
            { action: 'assert_text', selector: '#out', text: 'opened' },
          ],
        },
        {
          id: 'scenario-level-path',
          title: '支持剧本级 path 自动跳转',
          kind: 'browser',
          path: '/',
          steps: [
            { action: 'wait_for', selector: 'testid=market-screen' },
          ],
        },
      ],
    });

    expect(validateAcceptanceScenariosFile(ws)).toEqual([]);
    const { results } = await runAcceptanceScenarios(ws, baseUrl);
    expect(results.find((r) => r.id === 'create-order-replay')?.passed).toBe(true);
    expect(results.find((r) => r.id === 'cancel-created-order')?.passed).toBe(true);
    expect(results.find((r) => r.id === 'fetch-by-saved-var')?.passed).toBe(true);
    if (detectBrowserToolchain(true).available) {
      const mobileRes = results.find((r) => r.id === 'web-responsive-navigation-journey');
      expect(mobileRes?.passed).toBe(true);
      expect(mobileRes?.viewportLabel).toBe('375×812 Mobile');
      expect(results.find((r) => r.id === 'scenario-level-path')?.passed).toBe(true);
    }

    // Forward/missing cross-scenario reference must still fail schema validation
    const badWs = makeTemp('ff-acc-cross-bad-');
    writeScenarios(badWs, {
      version: 1,
      scenarios: [
        {
          id: 'use-missing-first',
          title: '未定义前置变量仍拦截',
          kind: 'api',
          steps: [
            { action: 'api_assert', method: 'GET', path: '/api/v1/orders/{{missing-step.data.id}}', expectStatus: 200 },
          ],
        },
      ],
    });
    expect(validateAcceptanceScenariosFile(badWs).join('\n')).toContain('未定义的模板变量 "{{missing-step.data.id}}"');
  });
});
