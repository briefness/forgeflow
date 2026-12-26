import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ForgeFlowDB } from '../src/core/db.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { resolveVerificationPlan } from '../src/core/qa/verification-plan.js';
import {
  runDesktopVerification,
  runMiniProgramVerification,
  runMobileAndHybridVerification,
} from '../src/core/qa/terminal-verifiers.js';
import { runFinancialLedgerPack, runRbacIdorPack } from '../src/core/qa/domain-risk-packs.js';
import { runAdaptiveStressSuite } from '../src/core/qa/stress-profiler.js';
import { runRuntimeVerification, type BootedTargetApp } from '../src/core/runtime-verifier.js';
import { DeterministicRunner } from '../src/core/runners/deterministic-runner.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
const write = (root: string, rel: string, content: string) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
};

async function startTestHttpServer(handler: http.RequestListener, opts?: { collectionPath?: string; healthPath?: string }): Promise<BootedTargetApp> {
  const srv = http.createServer(handler);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    healthPath: opts?.healthPath ?? '/api/health',
    collectionPath: opts?.collectionPath ?? '/api/items',
    isCustomCommand: false,
    childPid: process.pid,
    createPayload: (title) => ({ title }),
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Adaptive Multi-Terminal, Domain-Risk & Tiered Stress Verification', () => {
  it('routes verification packs selectively by terminal, architecture, domain risk, and persisted overrides', () => {
    // 1. Static showcase marketing site -> Web + SEO + fast stress, NO financial/RBAC overhead
    const staticWs = makeTemp('ff-plan-static-');
    write(staticWs, '.pipeline/stack.json', JSON.stringify({ targetType: 'web', frontendFramework: 'vanilla-esm', backendFramework: 'static-mock' }));
    const staticPlan = resolveVerificationPlan(staticWs, {
      targetType: 'web',
      requirement: '虚拟币官网，纯前端 mock，无真实资金服务',
    });
    expect(staticPlan.isStaticMockOnly).toBe(true);
    expect(staticPlan.activePackIds).toContain('terminal-web');
    expect(staticPlan.activePackIds).toContain('domain-public-seo');
    expect(staticPlan.activePackIds).not.toContain('domain-financial-ledger');
    expect(staticPlan.activePackIds).not.toContain('domain-rbac-idor');
    expect(staticPlan.activePackIds).not.toContain('terminal-miniprogram');
    expect(staticPlan.stressTier).toBe('fast');

    // 2. Real payment & ledger backend -> activates financial pack + auto-upgrades stress tier to standard
    const finWs = makeTemp('ff-plan-fin-');
    write(finWs, 'migrations/001.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, balance_cents INTEGER NOT NULL);');
    write(finWs, 'src/server.mjs', "if (req.method === 'POST' && url.pathname === '/api/withdraw') {}");
    const finPlan = resolveVerificationPlan(finWs, { targetType: 'api', requirement: '钱包余额与支付结算清结算服务' });
    expect(finPlan.activePackIds).toContain('terminal-api');
    expect(finPlan.activePackIds).toContain('domain-financial-ledger');
    expect(finPlan.activePackIds).toContain('domain-rbac-idor');
    expect(finPlan.stressTier).toBe('standard');

    // 3. DB persistence of verificationPolicy overrides
    const db = new ForgeFlowDB(path.join(makeTemp('ff-plan-db-'), 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const orch = new PipelineOrchestrator(db, runners, makeTemp('ff-plan-ws-'));
    const proj = orch.createProject({
      name: '策略持久化测试',
      requirement: '企业内部管理台',
      requestedProfileId: 'web-fullstack',
      runnerId: 'builtin-sandbox',
      verificationPolicy: { stressTier: 'deep', forceEnablePacks: ['domain-financial-ledger'] },
    });
    expect(proj.verificationPolicy?.stressTier).toBe('deep');
    expect(proj.verificationPolicy?.forceEnablePacks).toEqual(['domain-financial-ledger']);
    const updated = orch.updateProjectSettings(proj.id, { verificationPolicy: { stressTier: 'standard', forceSkipPacks: ['domain-public-seo'] } });
    expect(updated.verificationPolicy?.stressTier).toBe('standard');
    expect(updated.verificationPolicy?.forceSkipPacks).toEqual(['domain-public-seo']);
    db.close();
  });

  it('validates Mini-Program, Hybrid Capacitor, Native iOS/Android/Flutter, and Desktop Electron/Tauri packs', async () => {
    // Mini-program bad vs good
    const mpBad = makeTemp('ff-mp-bad-');
    write(mpBad, 'src/pages/index/index.tsx', "window.localStorage.setItem('a','1'); this.setData({ ...this.data }); const u = 'http://evil-api.test/x';");
    const mpBadRes = await runMiniProgramVerification(mpBad, null);
    expect(mpBadRes.find((c) => c.id === 'MP_HOST_API_ISOLATION')?.passed).toBe(false);
    expect(mpBadRes.find((c) => c.id === 'MP_BRIDGE_AND_HTTPS_COMPLIANCE')?.passed).toBe(false);
    expect(mpBadRes.find((c) => c.id === 'MP_CAPSULE_AND_SAFEAREA')?.passed).toBe(false);

    const mpGood = makeTemp('ff-mp-good-');
    write(mpGood, 'src/app.config.ts', "export default { pages: ['pages/index/index'], subPackages: [{ root: 'subpackages/detail', pages: ['index'] }] };");
    write(mpGood, 'src/pages/index/index.tsx', "const m = Taro.getMenuButtonBoundingClientRect(); const api = 'https://api.example.com/v1';");
    const mpGoodRes = await runMiniProgramVerification(mpGood, null);
    expect(mpGoodRes.every((c) => c.passed)).toBe(true);

    // Hybrid Capacitor bad vs good
    const hyBad = makeTemp('ff-hy-bad-');
    write(hyBad, 'capacitor.config.ts', "export default { server: { allowNavigation: ['*'] } };");
    write(hyBad, 'src/bridge.ts', "window.addEventListener('message', (e) => handle(e.data));");
    const hyPlan = resolveVerificationPlan(hyBad, { targetType: 'mobile', requirement: 'Capacitor 混合开发 App' });
    const hyBadRes = await runMobileAndHybridVerification(hyBad, null, { plan: hyPlan });
    expect(hyBadRes.find((c) => c.id === 'HYBRID_JSBRIDGE_SECURITY')?.passed).toBe(false);
    expect(hyBadRes.find((c) => c.id === 'HYBRID_WEBVIEW_CONTAINER_UX')?.passed).toBe(false);

    const hyGood = makeTemp('ff-hy-good-');
    write(hyGood, 'capacitor.config.ts', "export default { server: { allowNavigation: ['api.example.com'] } };");
    write(hyGood, 'index.html', '<meta name="viewport" content="width=device-width, viewport-fit=cover">');
    write(hyGood, 'src/bridge.ts', "window.addEventListener('message', (e) => { if (e.origin !== 'https://app.example.com') return; handle(e.data); });");
    const hyGoodRes = await runMobileAndHybridVerification(hyGood, null, { plan: hyPlan });
    expect(hyGoodRes.every((c) => c.passed)).toBe(true);

    // Native iOS / Android / Flutter
    const iosBad = makeTemp('ff-ios-bad-');
    write(iosBad, 'Sources/Auth.swift', 'UserDefaults.standard.set(token, forKey: "auth_token")');
    const iosPlan = resolveVerificationPlan(iosBad, { targetType: 'mobile', requirement: '原生 iOS SwiftUI 应用' });
    expect((await runMobileAndHybridVerification(iosBad, null, { plan: iosPlan })).every((c) => c.passed)).toBe(false);

    const androidBad = makeTemp('ff-and-bad-');
    write(androidBad, 'app/src/main/AndroidManifest.xml', '<application android:usesCleartextTraffic="true" />');
    const androidPlan = resolveVerificationPlan(androidBad, { targetType: 'mobile', requirement: '原生 Android Jetpack Compose 应用' });
    expect((await runMobileAndHybridVerification(androidBad, null, { plan: androidPlan })).every((c) => c.passed)).toBe(false);

    const flBad = makeTemp('ff-fl-bad-');
    write(flBad, 'pubspec.yaml', 'name: demo');
    write(flBad, 'lib/main.dart', "final p = await SharedPreferences.getInstance(); p.setString('jwt_token', t);");
    const flPlan = resolveVerificationPlan(flBad, { targetType: 'mobile', requirement: 'Flutter 跨端应用' });
    expect((await runMobileAndHybridVerification(flBad, null, { plan: flPlan })).every((c) => c.passed)).toBe(false);

    // Desktop Electron & Tauri bad vs good
    const elBad = makeTemp('ff-el-bad-');
    write(elBad, 'electron/main.ts', 'new BrowserWindow({ webPreferences: { nodeIntegration: true, contextIsolation: false } }); shell.openExternal(u);');
    expect((await runDesktopVerification(elBad, null)).find((c) => c.id === 'DESKTOP_SANDBOX_ANTI_RCE')?.passed).toBe(false);

    const tauriBad = makeTemp('ff-tauri-bad-');
    write(tauriBad, 'src-tauri/tauri.conf.json', JSON.stringify({ app: { security: { csp: null } } }));
    write(tauriBad, 'src-tauri/capabilities/default.json', JSON.stringify({ permissions: ['shell:allow-execute'] }));
    expect((await runDesktopVerification(tauriBad, null)).find((c) => c.id === 'DESKTOP_SANDBOX_ANTI_RCE')?.passed).toBe(false);

    const elGood = makeTemp('ff-el-good-');
    write(elGood, 'electron/main.ts', "new BrowserWindow({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } }); app.on('before-quit', () => {});");
    expect((await runDesktopVerification(elGood, null)).every((c) => c.passed)).toBe(true);
  });

  it('catches float money, overdraft race, duplicate charge, and non-immutable ledger; passes hardened wallet + standard stress tier', async () => {
    // Vulnerable wallet server
    let vulnBalance = 100;
    const vulnWs = makeTemp('ff-fin-vuln-');
    write(vulnWs, 'migrations/001.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance REAL NOT NULL);');
    write(vulnWs, 'src/server.mjs', "DELETE FROM ledger_entries WHERE id = ?; UPDATE wallets SET balance = ?;");
    write(vulnWs, '.pipeline/financial-contract.json', JSON.stringify({
      debitEndpoint: '/api/debit', debitPayload: { amount_cents: 80 }, balanceEndpoint: '/api/balance', balanceField: 'balance',
    }));
    const vulnApp = await startTestHttpServer(async (req, res) => {
      if (req.url === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
      if (req.url === '/api/balance') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ balance: vulnBalance })); return; }
      if (req.url === '/api/debit' && req.method === 'POST') {
        const snapshot = vulnBalance;
        await new Promise((r) => setTimeout(r, 10)); // race window!
        if (snapshot >= 80) vulnBalance -= 80;
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ balance: vulnBalance })); return;
      }
      res.writeHead(404); res.end();
    });
    try {
      const checks = await runFinancialLedgerPack(vulnWs, vulnApp);
      expect(checks.find((c) => c.id === 'FIN_MONETARY_PRECISION_AND_DB_CONSTRAINTS')?.passed).toBe(false);
      expect(checks.find((c) => c.id === 'FIN_LEDGER_IMMUTABILITY_AND_ACID')?.passed).toBe(false);
      expect(checks.find((c) => c.id === 'FIN_CONCURRENT_DOUBLE_SPEND')?.passed).toBe(false);
      expect(checks.find((c) => c.id === 'FIN_IDEMPOTENCY_KEY_REPLAY')?.passed).toBe(false);
    } finally { await vulnApp.close(); }

    // Hardened wallet server
    let safeBalance = 100;
    const seenKeys = new Map<string, { status: number; body: string; hash: string }>();
    const safeWs = makeTemp('ff-fin-safe-');
    write(safeWs, 'migrations/001.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0)); CREATE TABLE ledger_entries (id TEXT PRIMARY KEY, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0));');
    write(safeWs, 'src/server.mjs', 'function debit(idemKey) { runInTransaction(() => { /* idempotency-key dedup */ }); }');
    write(safeWs, '.pipeline/financial-contract.json', JSON.stringify({
      debitEndpoint: '/api/debit', debitPayload: { amount_cents: 80 }, balanceEndpoint: '/api/balance', balanceField: 'balance_cents', amountField: 'amount_cents',
    }));
    const safeHeaders = { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
    const safeApp = await startTestHttpServer((req, res) => {
      if (req.url === '/api/health') { res.writeHead(200, safeHeaders); res.end('{"ok":true}'); return; }
      if (req.url === '/api/balance' || req.url === '/api/items') { res.writeHead(200, safeHeaders); res.end(JSON.stringify({ balance_cents: safeBalance })); return; }
      if (req.url === '/api/debit' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          const rawStr = rawBuf.toString('utf8') || '{}';
          const parsed = JSON.parse(rawStr) as { amount_cents?: unknown };
          const key = String(req.headers['idempotency-key'] ?? '');
          if (key && seenKeys.has(key)) {
            const c = seenKeys.get(key)!;
            if (c.hash !== rawStr) {
              res.writeHead(409, safeHeaders); res.end(JSON.stringify({ error: 'IDEMPOTENCY_CONFLICT' })); return;
            }
            res.writeHead(c.status, safeHeaders); res.end(c.body); return;
          }
          const amt = parsed.amount_cents;
          if (typeof amt !== 'number' || !Number.isSafeInteger(amt) || amt <= 0) {
            const body = JSON.stringify({ error: 'INVALID_AMOUNT' });
            if (key) seenKeys.set(key, { status: 400, body, hash: rawStr });
            res.writeHead(400, safeHeaders); res.end(body); return;
          }
          if (safeBalance < amt) {
            const body = JSON.stringify({ error: 'INSUFFICIENT_FUNDS', balance_cents: safeBalance });
            if (key) seenKeys.set(key, { status: 409, body, hash: rawStr });
            res.writeHead(409, safeHeaders); res.end(body); return;
          }
          safeBalance -= amt;
          const body = JSON.stringify({ balance_cents: safeBalance });
          if (key) seenKeys.set(key, { status: 200, body, hash: rawStr });
          res.writeHead(200, safeHeaders); res.end(body);
        });
        return;
      }
      res.writeHead(404, safeHeaders); res.end('{}');
    });
    try {
      const checks = await runFinancialLedgerPack(safeWs, safeApp);
      expect(checks.every((c) => c.passed)).toBe(true);
      const stress = await runAdaptiveStressSuite(safeApp, { tier: 'standard', isStaticMockOnly: false, p95LimitMs: 1000, childPid: safeApp.childPid });
      expect(stress.checks.map((c) => c.id)).toEqual([
        'PERF_CONCURRENT_BURST', 'PERF_HOT_KEY_CONTENTION', 'PERF_STEPPED_RAMP_AND_BACKPRESSURE', 'PERF_MEMORY_LEAK_SLOPE', 'PERF_MIXED_RW_AND_EVENT_LOOP_LAG',
      ]);
      expect(stress.checks.every((c) => c.passed)).toBe(true);
    } finally { await safeApp.close(); }
  });

  it('catches anonymous & cross-user A/B IDOR vulnerabilities and passes properly scoped servers', async () => {
    const mkRbacServer = async (enforceOwnership: boolean) => {
      const notes = new Map<string, { id: string; owner: string }>();
      let seq = 1;
      const app = await startTestHttpServer((req, res) => {
        const auth = String(req.headers.authorization ?? '');
        if (req.url === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
        if (req.url === '/api/private') {
          if (enforceOwnership && !auth) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"unauthorized"}'); return; }
          res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"secret":"ok"}'); return;
        }
        if (req.url === '/api/auth/register' && req.method === 'POST') {
          const tok = `tok-${seq++}`;
          res.writeHead(201, { 'content-type': 'application/json' }); res.end(JSON.stringify({ token: tok })); return;
        }
        if (req.url === '/api/items' && req.method === 'POST') {
          const id = `n-${seq++}`; notes.set(id, { id, owner: auth });
          res.writeHead(201, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id })); return;
        }
        const del = req.url?.match(/^\/api\/items\/([^/]+)$/);
        if (del && (req.method === 'GET' || req.method === 'PATCH' || req.method === 'DELETE')) {
          const row = notes.get(del[1]!);
          if (!row) { res.writeHead(404); res.end(); return; }
          if (enforceOwnership && row.owner !== auth) { res.writeHead(403); res.end(); return; }
          if (req.method === 'DELETE') notes.delete(del[1]!);
          res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(row)); return;
        }
        res.writeHead(404); res.end();
      });
      return app;
    };

    const vulnWs = makeTemp('ff-idor-vuln-');
    write(vulnWs, 'migrations/001.sql', 'CREATE TABLE notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, body TEXT);');
    write(vulnWs, 'src/server.mjs', "const p = '/api/private'; db.prepare('DELETE FROM notes WHERE id = ?').run(id);");
    const vulnApp = await mkRbacServer(false);
    try {
      const checks = await runRbacIdorPack(vulnWs, vulnApp);
      expect(checks.find((c) => c.id === 'AUTH_OWNERSHIP_AND_GUARD_AUDIT')?.passed).toBe(false);
      expect(checks.find((c) => c.id === 'AUTH_LIVE_IDOR_AND_ANON_PROBE')?.passed).toBe(false);
    } finally { await vulnApp.close(); }

    const safeWs = makeTemp('ff-idor-safe-');
    write(safeWs, 'migrations/001.sql', 'CREATE TABLE notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, body TEXT);');
    write(safeWs, 'src/server.mjs', "const p = '/api/private'; db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(id, req.user_id);");
    const safeApp = await mkRbacServer(true);
    try {
      const checks = await runRbacIdorPack(safeWs, safeApp);
      expect(checks.every((c) => c.passed)).toBe(true);
    } finally { await safeApp.close(); }
  });

  it('streams security-first live logs and stops S5 post-verification repair immediately on non-converging duplicate failures', async () => {
    // 1. Verify Security-First log ordering on runRuntimeVerification
    const logLines: string[] = [];
    const ws = makeTemp('ff-log-order-');
    const runner = new DeterministicRunner();
    const { apiServiceProfile } = await import('../src/core/profiles/api-service.js');
    apiServiceProfile.scaffold(ws, { projectName: 'Order Demo', slug: 'order-demo', requirement: 'API service' });
    await runner.runTask({ role: 'product-analyst', stageId: 'S1_PRD_STACK', projectName: 'Order Demo', slug: 'order-demo', requirement: 'API service', iterationNo: 1, profile: apiServiceProfile, workspacePath: ws });
    await runner.runTask({ role: 'solution-architect', stageId: 'S2_ARCH_DB', projectName: 'Order Demo', slug: 'order-demo', requirement: 'API service', iterationNo: 1, profile: apiServiceProfile, workspacePath: ws });
    const report = await runRuntimeVerification(ws, 'api', {
      requirement: 'API service',
      skipMutationTest: true,
      onLog: (line) => logLines.push(line),
    });
    expect(report.verificationPlan?.activePackIds).toContain('terminal-api');
    const secIdx = logLines.findIndex((l) => l.includes('[1/3 安全第一要务]'));
    const perfIdx = logLines.findIndex((l) => l.includes('[2/3 性能与韧性压测]'));
    const uxIdx = logLines.findIndex((l) => l.includes('[3/3 用户体验与终端契约]'));
    expect(secIdx).toBeGreaterThanOrEqual(0);
    expect(perfIdx).toBeGreaterThan(secIdx);
    expect(uxIdx).toBeGreaterThan(perfIdx);

    // 2. Verify S5 anti-loop circuit breaker stops immediately on duplicate canonical S5 failure (no endless loop!)
    const root = makeTemp('ff-s5-antiloop-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let injected = false;
    let s5RepairCount = 0;

    const stubbornRunner: AgentRunner = {
      info: { id: 'sim-s5-stubborn', name: 'S5 Stubborn Sim', kind: 'builtin', available: true, description: 'Leaves DAST bug unfixed with dummy comment', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        const res = await base.runTask(ctx);
        const svcPath = path.join(ctx.workspacePath, 'src/service.mjs');
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer' && !injected && fs.existsSync(svcPath)) {
          injected = true;
          fs.writeFileSync(svcPath, fs.readFileSync(svcPath, 'utf8').replace("'x-content-type-options': 'nosniff',", "'x-bad': 'missing',"), 'utf8');
        } else if (ctx.stageId === 'S5_STAGE_VERIFY' && ctx.role === 'repair-engineer' && ctx.repairContext?.gateLayer === 'L3_E2E') {
          s5RepairCount++;
          fs.appendFileSync(svcPath, `\n// ineffective s5 attempt ${s5RepairCount}\n`, 'utf8');
          return { summary: 'Added comment only', rootCause: 'Ignored header bug', filesWritten: ['src/service.mjs'], rawOutput: '' };
        }
        return res;
      },
    };
    runners.register(stubbornRunner);
    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'S5 防死循环熔断测试',
      requirement: '构建 API 服务验证 S5 连续相同失败自动熔断',
      requestedProfileId: 'api-service',
      runnerId: 'sim-s5-stubborn',
      maxRepairAttempts: 5,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(s5RepairCount).toBe(1);
    expect(detail.run.status).toBe('waiting_gate');
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD' && g.stageId === 'S5_STAGE_VERIFY')).toBe(true);
    db.close();
  });

  it('does not falsely activate domain-financial-ledger for brand websites disclaiming trading/payment with read-only price_usd_cents', () => {
    const brandWs = makeTemp('ff-crypto-brand-');
    write(brandWs, '.pipeline/01-prd.md', [
      '# 虚拟币官网 PRD',
      '首期不建设交易所、撮合、钱包托管、代币销售、支付结算或真实行情链路。',
      '页面中出现的价格仅为示例数据，不提供入金、交易、托管或保本收益服务。',
    ].join('\n'));
    write(brandWs, '.pipeline/02-spec.md', '本站是品牌官网与生态体验申请演示，不提供真实交易、撮合、入金、支付、托管。');
    write(brandWs, 'migrations/001_market.sql', `
      CREATE TABLE market_assets (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        price_usd_cents INTEGER NOT NULL CHECK (price_usd_cents >= 0),
        market_cap_usd_cents INTEGER NOT NULL CHECK (market_cap_usd_cents >= 0)
      );
    `);
    write(brandWs, 'src/server.mjs', 'const route = "/api/experience-requests"; // POST');

    const brandPlan = resolveVerificationPlan(brandWs, {
      targetType: 'web',
      requirement: '主要是官网的风格，炫酷的动画效果，大背景可以适当使用3d效果',
    });
    expect(brandPlan.activePackIds).not.toContain('domain-financial-ledger');

    // Genuine ledger/payment service MUST still activate domain-financial-ledger
    const realFinWs = makeTemp('ff-crypto-real-');
    write(realFinWs, 'migrations/001_ledger.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0));');
    write(realFinWs, 'src/server.mjs', 'const route = "/api/v1/transfers"; // POST');
    const realPlan = resolveVerificationPlan(realFinWs, {
      targetType: 'api',
      requirement: '钱包余额与支付结算清结算服务',
    });
    expect(realPlan.activePackIds).toContain('domain-financial-ledger');
  });

  it('ignores build/runtime artifacts in blast radius and avoids false RBAC-IDOR activation from CORS/redaction headers', async () => {
    const { measureDiffBlastRadius } = await import('../src/core/anti-loop.js');
    const artifactDiff = [
      'diff --git a/dist/bundle.js b/dist/bundle.js\n@@ -1 +1 @@\n-old\n+new',
      'diff --git a/coverage/lcov.info b/coverage/lcov.info\n@@ -1 +1 @@\n-a\n+b',
      'diff --git a/data/app.sqlite-wal b/data/app.sqlite-wal\n@@ -1 +1 @@\n-x\n+y',
      'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n@@ -1 +1 @@\n-1\n+2',
      'diff --git a/src/real-fix.mjs b/src/real-fix.mjs\n@@ -1 +1 @@\n-bug\n+fix',
    ].join('\n');
    const blast = measureDiffBlastRadius(artifactDiff);
    expect(blast.filesChanged).toBe(1);
    expect(blast.linesChanged).toBe(2);

    const publicWs = makeTemp('ff-no-rbac-');
    write(publicWs, '.pipeline/01-prd.md', '免登录展示官网，首期不做多租户与角色权限管理。');
    write(publicWs, 'src/http-utils.mjs', `
      const REDACT_KEYS = ['authorization', 'cookie'];
      const cors = { 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
      // POST /api/experience-requests
    `);
    const publicPlan = resolveVerificationPlan(publicWs, {
      targetType: 'web',
      terminalFormFactor: 'web',
      requirement: '公开品牌官网与体验申请演示',
    });
    expect(publicPlan.activePackIds).not.toContain('domain-rbac-idor');

    const authWs = makeTemp('ff-real-rbac-');
    write(authWs, 'src/server.mjs', `
      app.get('/api/v1/profile', (req) => { const auth = req.headers.authorization; return auth; });
    `);
    const authPlan = resolveVerificationPlan(authWs, {
      targetType: 'api',
      requirement: '用户资料接口',
    });
    expect(authPlan.activePackIds).toContain('domain-rbac-idor');
  });
});
