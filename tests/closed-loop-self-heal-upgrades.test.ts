import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkVacuousTestAssertions } from '../src/core/orchestration/stage-handlers.js';
import { isSilentLogicAssertionFailure } from '../src/core/orchestration/stage-s4-heal.js';
import { evaluateWorkspaceQuality, findResidualDebugTraces } from '../src/core/quality-gate.js';
import { LivePreviewManager } from '../src/core/preview-manager.js';
import { runRealWebBrowserChecks } from '../src/core/web-browser-verifier.js';

function makeTmpDir(prefix = 'ff-loop-up-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Closed-Loop Self-Heal Upgrades (S3 Red-Light, S4 DEBUG_TRACE, S5 Black-Box QA, Preview Error Probe)', () => {
  it('S3: detects empty and tautological assertions while allowing real contract assertions', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'tests/empty.test.mjs'), 'import test from "node:test"; test("noop", () => {});', 'utf8');
      fs.writeFileSync(path.join(ws, 'tests/tautology.test.mjs'), 'import test from "node:test"; import assert from "node:assert/strict"; test("fake", () => { assert.ok(true); });', 'utf8');
      fs.writeFileSync(path.join(ws, 'tests/real.test.mjs'), 'import test from "node:test"; import assert from "node:assert/strict"; test("ac1", () => { assert.strictEqual(1 + 1, 2); });', 'utf8');

      const errs = checkVacuousTestAssertions(ws, ['tests/empty.test.mjs', 'tests/tautology.test.mjs', 'tests/real.test.mjs']);
      expect(errs.some((e) => e.includes('empty.test.mjs') && e.includes('VACUOUS_TEST_ERROR'))).toBe(true);
      expect(errs.some((e) => e.includes('tautology.test.mjs') && e.includes('VACUOUS_TEST_ERROR'))).toBe(true);
      expect(errs.some((e) => e.includes('real.test.mjs'))).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('S4: identifies silent logic assertion failures and blocks residual [DEBUG_TRACE] in src/', () => {
    expect(isSilentLogicAssertionFailure('L2_TEST', 'AssertionError: Expected 10000 === 10500')).toBe(true);
    expect(isSilentLogicAssertionFailure('L2_TEST', 'SyntaxError: Unexpected token')).toBe(false);
    expect(isSilentLogicAssertionFailure('L0_TYPECHECK', 'TS2322: Type string not assignable')).toBe(false);

    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/service.mjs'), 'export function calc(x) {\n  console.log("[DEBUG_TRACE]", x);\n  return x * 2;\n}\n', 'utf8');
      fs.writeFileSync(path.join(ws, 'tests/service.test.mjs'), 'console.log("[DEBUG_TRACE] allowed in tests");\n', 'utf8');

      const traces = findResidualDebugTraces(ws);
      expect(traces).toEqual([{ file: 'src/service.mjs', line: 2 }]);

      const card = evaluateWorkspaceQuality(ws, 'api');
      expect(card.blockers.some((b) => b.rule === 'RESIDUAL_DEBUG_TRACE' && b.file === 'src/service.mjs')).toBe(true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('Preview: injects runtime error probe, enforces preview key on POST /__ff_report_error, dedupes & clears', async () => {
    const ws = makeTmpDir();
    const pm = new LivePreviewManager({ ttlMs: 30_000 });
    let proxyServer: http.Server | null = null;
    try {
      fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'public/index.html'), '<!doctype html><html><head><title>Probe</title></head><body><main><h1>OK</h1></main></body></html>', 'utf8');
      fs.writeFileSync(
        path.join(ws, 'src.mjs'),
        `import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
         const s = http.createServer((req, res) => { res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); res.end(fs.readFileSync(path.join(process.cwd(),'public/index.html'))); });
         s.listen(Number(process.env.PORT || 0), '127.0.0.1');`,
        'utf8'
      );
      const info = await pm.startPreview({ runId: 'run-probe-1', workspacePath: ws, targetType: 'web', boot: { startCommand: 'node src.mjs', healthPath: '/' } });
      expect(info.runtimeErrorCount ?? 0).toBe(0);

      proxyServer = http.createServer((req, res) => {
        const u = req.url || '/';
        const sub = u.replace(/^\/preview\/run-probe-1/, '') || '/';
        pm.proxyHttpRequest('run-probe-1', sub, req, res);
      });
      await new Promise<void>((r) => proxyServer!.listen(0, '127.0.0.1', () => r()));
      const pAddr = proxyServer.address();
      const port = typeof pAddr === 'object' && pAddr ? pAddr.port : 0;

      const htmlRes = await fetch(`http://127.0.0.1:${port}/preview/run-probe-1/`);
      const html = await htmlRes.text();
      expect(html).toContain('/__ff_report_error');
      const key = html.match(/K="([a-f0-9]+)"/)?.[1] ?? '';
      expect(key.length).toBeGreaterThanOrEqual(32);

      // Missing/bad key must be rejected with 403
      const bad = await fetch(`http://127.0.0.1:${port}/preview/run-probe-1/__ff_report_error`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ff-preview-key': 'wrong' },
        body: JSON.stringify({ kind: 'error', message: 'boom' }),
      });
      expect(bad.status).toBe(403);

      // Valid key records & deduplicates error
      for (let i = 0; i < 2; i++) {
        const ok = await fetch(`http://127.0.0.1:${port}/preview/run-probe-1/__ff_report_error`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-ff-preview-key': key },
          body: JSON.stringify({ kind: 'unhandledrejection', message: 'Cannot read x', source: 'app.js', line: 42 }),
        });
        expect(ok.status).toBe(204);
      }
      const status = pm.getStatus('run-probe-1');
      expect(status?.runtimeErrorCount).toBe(1);
      expect(status?.recentErrors?.[0]?.message).toBe('Cannot read x');
      expect(pm.clearRuntimeErrors('run-probe-1')).toBe(true);
      expect(pm.getStatus('run-probe-1')?.runtimeErrorCount).toBe(0);
    } finally {
      proxyServer?.close();
      await pm.stopAll();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('S5: emits WEB_BLACKBOX_BOUNDARY_QA during real headless Chrome verification', async () => {
    const ws = makeTmpDir();
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/api/health')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
        body { margin:0; padding:24px; font-family:system-ui; overflow-x:hidden; }
        input, button { font-size:15px; padding:8px 12px; }
      </style></head><body><main>
        <h1>Boundary QA Demo</h1>
        <form id="f"><input type="text" required placeholder="输入"><button type="submit">提交</button></form>
        <div id="out"></div>
        <script>
          document.getElementById('f').addEventListener('submit', (e) => {
            e.preventDefault();
            document.getElementById('out').textContent = e.target.querySelector('input').value;
          });
        </script>
      </main></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const checks = await runRealWebBrowserChecks(ws, `http://127.0.0.1:${port}`);
      const bb = checks.find((c) => c.id === 'WEB_BLACKBOX_BOUNDARY_QA');
      expect(bb).toBeDefined();
      expect(bb?.passed).toBe(true);
      expect(bb?.detail).toContain('empty-submit');
      expect(bb?.detail).toContain('2000-char-input');
      expect(bb?.detail).toContain('rapid-double-click');
    } finally {
      server.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
