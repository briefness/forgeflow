import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ForgeFlowDB } from '../src/core/db.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import { runRuntimeVerification } from '../src/core/runtime-verifier.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Company Production Readiness: Business Acceptance Scenarios, Custom App Boot & Persistent Raw Logs', () => {
  it('locks .pipeline/acceptance-scenarios.json, executes real click/navigation/reload/business-rule scenarios, and persists raw logs across server restarts', async () => {
    const root = makeTempDir('ff-biz-accept-');
    const dbPath = path.join(root, 'ff.sqlite');
    const wsRoot = path.join(root, 'workspaces');

    const app = createForgeFlowServer({ dbPath, workspacesRoot: wsRoot });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    let runId = '';
    let workspacePath = '';

    try {
      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '企业工单业务验收系统',
          requirement: '支持工单创建、详情页跳转、状态流转与持久化校验的管理网站',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          requireGate1: false,
          requireGate2: false,
        }),
      }).then((r) => r.json())) as {
        project: { id: string; workspacePath: string };
        run: { id: string };
      };

      runId = created.run.id;
      workspacePath = created.project.workspacePath;
      await app.orchestrator.waitForRunIdle(runId);

      const detail = app.orchestrator.getRunDetail(runId)!;
      expect(detail.run.status, detail.run.errorMessage ?? '').toBe('completed');

      // 1. Verify .pipeline/acceptance-scenarios.json is SHA-256 locked against AI tampering
      const lockManifest = JSON.parse(
        fs.readFileSync(path.join(workspacePath, '.pipeline/test-lock.json'), 'utf8')
      ) as { files: Record<string, string> };
      expect(lockManifest.files['.pipeline/acceptance-scenarios.json']).toMatch(/^[a-f0-9]{64}$/);

      // 2. Verify both browser click/navigation/reload journey and API business-rule scenario ran and passed
      const scenarios = detail.verificationReport?.scenarioResults ?? [];
      expect(scenarios.length).toBeGreaterThanOrEqual(2);
      const browserScenario = scenarios.find((s) => s.id === 'web-business-journey');
      const apiScenario = scenarios.find((s) => s.id === 'web-business-rules-api');
      expect(browserScenario?.passed).toBe(true);
      expect(apiScenario?.passed).toBe(true);
      expect(apiScenario?.steps.length).toBe(6);

      if (detectBrowserToolchain(true).available) {
        expect(browserScenario?.steps.length).toBe(15);
        expect(detail.screenshots).toContain('scenario-business-detail-completed.png');
        const shotRes = await fetch(
          `${base}/api/runs/${runId}/screenshots/scenario-business-detail-completed.png`
        );
        expect(shotRes.status).toBe(200);
        const bytes = Buffer.from(await shotRes.arrayBuffer());
        expect(bytes.subarray(0, 4).toString('hex')).toBe('89504e47');
      }

      // 3. Verify Markdown export includes step-by-step scenario trace
      const exportMd = await fetch(`${base}/api/runs/${runId}/export`).then((r) => r.text());
      expect(exportMd).toContain('业务验收剧本逐步留痕');
      expect(exportMd).toContain('assert_url');

      // 4. Verify raw log download endpoint returns persisted stdout/stderr
      const dlRes = await fetch(`${base}/api/runs/${runId}/logs/download`);
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('content-disposition')).toContain('.log');
      const dlText = await dlRes.text();
      expect(dlText.length).toBeGreaterThan(20);
    } finally {
      app.server.close();
      app.db.close();
    }

    // 5. Simulate full server restart (fresh empty in-memory liveLogs Map) -> logs still loaded from disk!
    const db2 = new ForgeFlowDB(dbPath);
    const orch2 = new PipelineOrchestrator(db2, new RunnerRegistry(), wsRoot);
    const persistedLogs = orch2.getRunLogs(runId);
    expect(persistedLogs.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(workspacePath, '.pipeline/logs', `${runId}.jsonl`))).toBe(true);
    db2.close();
  });

  it('boots arbitrary company repositories via custom appStartCommand/healthPath and captures network/URL/screenshot forensics on business failure', async () => {
    const customWs = makeTempDir('ff-custom-company-repo-');
    fs.mkdirSync(path.join(customWs, '.pipeline'), { recursive: true });

    // Arbitrary non-template company app with custom /healthz, multi-page /checkout route, and a broken /api/pay-fail endpoint
    fs.writeFileSync(
      path.join(customWs, 'custom-server.mjs'),
      `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
const headers = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin', 'content-type': 'text/html; charset=utf-8' };
const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  if (rawUrl.includes('..') || /%2e%2e/i.test(rawUrl) || rawUrl.startsWith('/.env')) {
    res.writeHead(400, { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin' });
    return res.end('Bad path');
  }
  const url = new URL(rawUrl, 'http://127.0.0.1');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin', 'cache-control': 'no-store', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (url.pathname === '/api/pay-ok' && req.method === 'POST') {
    res.writeHead(200, { 'x-content-type-options': 'nosniff', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ paid: true, orderStatus: 'paid' }));
  }
  if (url.pathname === '/api/pay-fail' && req.method === 'POST') {
    res.writeHead(500, { 'x-content-type-options': 'nosniff', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'PAYMENT_GATEWAY_DOWN' }));
  }
  if (url.pathname === '/checkout') {
    res.writeHead(200, headers);
    return res.end(\`<!doctype html><html><body><main>
      <h1>订单结算页</h1>
      <div id="pay-result" role="status"></div>
      <button id="btn-pay-ok" type="button">立即支付</button>
      <button id="btn-pay-fail" type="button">触发失败支付</button>
      <script type="module">
        document.getElementById('btn-pay-ok').addEventListener('click', async () => {
          const r = await fetch('/api/pay-ok', { method: 'POST' });
          const d = await r.json();
          if (d.paid) document.getElementById('pay-result').textContent = '支付成功:' + d.orderStatus;
        });
        document.getElementById('btn-pay-fail').addEventListener('click', async () => {
          await fetch('/api/pay-fail', { method: 'POST' });
          document.getElementById('pay-result').textContent = '已触发失败请求';
        });
      </script>
    </main></body></html>\`);
  }
  res.writeHead(200, headers);
  res.end(\`<!doctype html><html><body><main>
    <h1>企业商城首页</h1>
    <div id="net-status" role="status"></div>
    <form id="f"><input type="text" /><button type="submit">搜</button></form>
    <a id="go-checkout" href="/checkout">去结算</a>
    <ul id="list"></ul>
    <script type="module">
      const f = document.getElementById('f');
      const inp = f.querySelector('input');
      const btn = f.querySelector('button');
      const st = document.getElementById('net-status');
      const ul = document.getElementById('list');
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          await fetch('/healthz');
          const li = document.createElement('li');
          li.textContent = inp.value;
          ul.appendChild(li);
        } catch {
          st.textContent = '网络已断开';
        } finally {
          btn.disabled = false;
        }
      });
    </script>
  </main></body></html>\`);
});
server.listen(port, '127.0.0.1');
`
    );

    // 1. Passing custom multi-page checkout journey
    fs.writeFileSync(
      path.join(customWs, '.pipeline/acceptance-scenarios.json'),
      JSON.stringify(
        {
          version: 1,
          scenarios: [
            {
              id: 'checkout-happy',
              title: '自定义企业仓库多页跳转与支付业务闭环',
              kind: 'browser',
              steps: [
                { action: 'goto', path: '/' },
                { action: 'click', selector: '#go-checkout' },
                { action: 'assert_url', includes: '/checkout' },
                { action: 'click', selector: '#btn-pay-ok' },
                { action: 'assert_text', selector: '#pay-result', text: '支付成功:paid' },
              ],
            },
          ],
        },
        null,
        2
      )
    );

    const passReport = await runRuntimeVerification(customWs, 'web', {
      boot: { startCommand: 'node custom-server.mjs', healthPath: '/healthz' },
    });
    expect(passReport.passed).toBe(true);
    expect(passReport.scenarioResults[0]?.passed).toBe(true);

    // 2. Failing scenario: unexpected HTTP 500 API call during UI click -> caught by CDP Network listener + failure screenshot!
    if (detectBrowserToolchain(true).available) {
      fs.writeFileSync(
        path.join(customWs, '.pipeline/acceptance-scenarios.json'),
        JSON.stringify(
          {
            version: 1,
            scenarios: [
              {
                id: 'checkout-api-500',
                title: '点击触发后端 500 异常被 CDP 网络拦截并取证',
                kind: 'browser',
                steps: [
                  { action: 'goto', path: '/checkout' },
                  { action: 'click', selector: '#btn-pay-fail' },
                  { action: 'assert_text', selector: '#pay-result', text: '已触发失败请求' },
                ],
              },
            ],
          },
          null,
          2
        )
      );

      const failReport = await runRuntimeVerification(customWs, 'web', {
        boot: { startCommand: 'node custom-server.mjs', healthPath: '/healthz' },
      });
      expect(failReport.passed).toBe(false);
      const failedScenario = failReport.scenarioResults[0]!;
      expect(failedScenario.passed).toBe(false);
      expect(failedScenario.forensics?.failedNetworkRequests.some((r) => r.status === 500)).toBe(true);
      expect(failedScenario.forensics?.currentUrl).toContain('/checkout');
      expect(failedScenario.forensics?.failureScreenshot).toBe('failure-checkout-api-500.png');
      expect(
        fs.existsSync(path.join(customWs, '.pipeline/failure-checkout-api-500.png'))
      ).toBe(true);
    }
  });
});
