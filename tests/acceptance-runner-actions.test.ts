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
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';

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
});
