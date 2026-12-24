import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAcceptanceScenarios } from '../src/core/acceptance-runner.js';
import { runAdaptiveStressSuite } from '../src/core/qa/stress-profiler.js';
import { runRuntimeVerification, type BootedTargetApp } from '../src/core/runtime-verifier.js';
import { detectBrowserToolchain, runRealWebBrowserChecks } from '../src/core/web-browser-verifier.js';

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startServer(handler: http.RequestListener): Promise<{ server: http.Server; port: number; baseUrl: string }> {
  const server = http.createServer(handler);
  activeServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

afterEach(async () => {
  while (activeServers.length) {
    const s = activeServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('S5 verifier false-positive & crash-forensics root-cause fixes', () => {
  it('supports expectStatusIn on api_assert steps so valid 404 traversal rejections pass', async () => {
    const ws = makeTempDir('ff-s5-status-in-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/acceptance-scenarios.json'),
      JSON.stringify({
        version: 1,
        scenarios: [{
          id: 'api-sec-bounds',
          title: 'Encoded path traversal rejected',
          kind: 'api',
          steps: [{
            action: 'api_assert',
            method: 'GET',
            path: '/%2e%2e/src/server.mjs',
            expectStatusIn: [400, 404],
          }],
        }],
      }),
      'utf8'
    );
    const { baseUrl } = await startServer((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'NOT_FOUND' }));
    });
    const res = await runAcceptanceScenarios(ws, baseUrl);
    expect(res.checks).toHaveLength(1);
    expect(res.checks[0]!.passed).toBe(true);
  });

  it('does not count HTTP 401/403 auth enforcement as weak-net, DAST, or stress errors', async () => {
    const ws = makeTempDir('ff-s5-auth-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'src/service.mjs'),
      `
import http from 'node:http';
export function createApiService() {
  const server = http.createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/health') { res.writeHead(200); return res.end(JSON.stringify({ status: 'ok' })); }
    if (req.url?.includes('%2e%2e') || req.url === '/.env.local') { res.writeHead(404); return res.end('{}'); }
    if (req.method === 'POST' && req.url === '/api/jobs') {
      req.resume();
      req.on('end', () => { res.writeHead(401); res.end(JSON.stringify({ error: 'AUTH_REQUIRED' })); });
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ jobs: [] }));
  });
  return { server, db: { close() {} } };
}
`,
      'utf8'
    );

    const report = await runRuntimeVerification(ws, 'api', { skipMutationTest: true });
    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get('WEAK_NET_SLOW_CHUNKS')?.passed).toBe(true);
    expect(byId.get('DAST_MALFORMED_OVERSIZED')?.passed).toBe(true);
    expect(byId.get('DAST_SQL_INJECTION')?.passed).toBe(true);
    expect(byId.get('PERF_CONCURRENT_BURST')?.passed).toBe(true);
    expect(byId.get('PERF_HOT_KEY_CONTENTION')?.passed).toBe(true);
    expect(report.performance?.errorRatePercent).toBe(0);
  });

  it('captures child server stderr crash stack on clientError(socket, err) and reboots before stress waves', async () => {
    const ws = makeTempDir('ff-s5-crash-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    // Reproduce the exact app-9132 swapped clientError(socket, err) crash bug
    fs.writeFileSync(
      path.join(ws, 'src/service.mjs'),
      `
import http from 'node:http';
export function createApiService() {
  const server = http.createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/health') { res.writeHead(200); return res.end(JSON.stringify({ status: 'ok' })); }
    if (req.method === 'POST') {
      req.resume();
      req.on('end', () => { res.writeHead(201); res.end(JSON.stringify({ id: '1' })); });
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ jobs: [] }));
  });
  server.on('clientError', (socket, _err) => {
    socket.on('error', () => {});
  });
  return { server, db: { close() {} } };
}
`,
      'utf8'
    );

    const report = await runRuntimeVerification(ws, 'api', { skipMutationTest: true });
    const byId = new Map(report.checks.map((c) => [c.id, c]));
    const abortCheck = byId.get('OFFLINE_MID_STREAM_ABORT');
    expect(abortCheck?.passed).toBe(false);
    expect(abortCheck?.detail).toContain('服务端进程崩溃堆栈');
    expect(abortCheck?.detail).toContain('socket.on is not a function');

    // Verifier rebooted a clean server instead of cascading fake SQLITE_BUSY/100% errors
    const hotKey = byId.get('PERF_HOT_KEY_CONTENTION');
    expect(hotKey?.detail).not.toContain('SQLITE_BUSY');
  });

  it('probes protected read endpoints cleanly inside runAdaptiveStressSuite', async () => {
    const { baseUrl, port } = await startServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/health') { res.writeHead(200); return res.end('{"status":"ok"}'); }
      res.writeHead(401);
      res.end('{"error":"UNAUTHORIZED"}');
    });
    const fakeApp: BootedTargetApp = {
      baseUrl, port, healthPath: '/api/health', collectionPath: '/api/items',
      isCustomCommand: false, createPayload: (t) => ({ title: t }), close: async () => {},
    };
    const res = await runAdaptiveStressSuite(fakeApp, { tier: 'fast', isStaticMockOnly: false, p95LimitMs: 1000 });
    expect(res.checks.every((c) => c.passed)).toBe(true);
    expect(res.metrics.errorRatePercent).toBe(0);
  });

  it('ignores 10.5px eyebrow/kicker micro labels when auditing body paragraph readability, while catching true tiny body copy', async () => {
    if (!detectBrowserToolchain(true).available) return;
    const { baseUrl: goodUrl } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; font-size: 15px; background: #ffffff; color: #111827; font-family: system-ui, sans-serif; }
        .eyebrow { font-size: 10.5px; letter-spacing: 0.14em; }
        p.body-copy { font-size: 15px; line-height: 1.6; max-width: 60ch; }
      </style></head><body><main>
        <section>
          <p class="eyebrow">EXPERIENCE RESERVATION</p>
          <h1>文化探索数字馆</h1>
          <p class="body-copy">这是一段用于验证排版字号审计的正文内容，确保装饰性的 10.5px 小眉标不会被误判为不可读正文。</p>
          <button type="button">立即浏览</button>
        </section>
      </main></body></html>`);
    });
    const goodChecks = await runRealWebBrowserChecks(makeTempDir('ff-s5-type-ok-'), goodUrl);
    const goodAudit = goodChecks.find((c) => c.id === 'WEB_LAYOUT_TYPOGRAPHY_AUDIT');
    expect(goodAudit?.passed).toBe(true);

    const { baseUrl: badUrl } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; font-size: 10px; background: #ffffff; color: #111827; font-family: system-ui, sans-serif; }
        p.body-copy { font-size: 10px; line-height: 1.5; max-width: 60ch; }
      </style></head><body><main>
        <section>
          <h1>文化探索数字馆</h1>
          <p class="body-copy">这是一段真实字号过小、用户根本无法正常阅读的正文说明段落，排版审计必须继续精准拦截。</p>
          <button type="button">立即浏览</button>
        </section>
      </main></body></html>`);
    });
    const badChecks = await runRealWebBrowserChecks(makeTempDir('ff-s5-type-bad-'), badUrl);
    const badAudit = badChecks.find((c) => c.id === 'WEB_LAYOUT_TYPOGRAPHY_AUDIT');
    expect(badAudit?.passed).toBe(false);
    expect(badAudit?.detail).toContain('正文字号可读性异常');
  }, 45_000);
});
