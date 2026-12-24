import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPreviewCsp, LivePreviewManager } from '../src/core/preview-manager.js';
import { runDataTierSecurityPack } from '../src/core/qa/data-tier-security-pack.js';
import { runFinancialLedgerPack, runRbacIdorPack } from '../src/core/qa/domain-risk-packs.js';
import { runFullStackSecurityPack } from '../src/core/qa/fullstack-security-pack.js';
import { collectWorkspaceSqlDocs } from '../src/core/qa/sql-discovery.js';
import { runAdaptiveStressSuite } from '../src/core/qa/stress-profiler.js';
import { runDesktopVerification, runMiniProgramVerification, runMobileAndHybridVerification } from '../src/core/qa/terminal-verifiers.js';
import { resolveVerificationPlan } from '../src/core/qa/verification-plan.js';
import type { BootedTargetApp } from '../src/core/runtime-verifier.js';
import { decryptSecretValueAsync, encryptSecretValue, encryptSecretValueAsync } from '../src/core/security.js';
import { closePlaywrightBrowserPool, detectBrowserToolchain, withPlaywrightPage } from '../src/core/web-browser-verifier.js';
import { createForgeFlowServer } from '../src/server/index.js';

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

async function startTestServer(
  handler: http.RequestListener,
  opts?: { collectionPath?: string; healthPath?: string }
): Promise<BootedTargetApp> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    healthPath: opts?.healthPath ?? '/api/health',
    collectionPath: opts?.collectionPath ?? '/api/records',
    isCustomCommand: false,
    createPayload: (title) => ({ title }),
    isAlive: () => server.listening,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(async () => {
  await closePlaywrightBrowserPool();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('P0 Financial Security, Platform-Targeted Hardening & Core Performance', () => {
  it('discovers SQL migrations in backend/migrations/ across planner, financial, RBAC, and DB security packs', async () => {
    const ws = makeTemp('ff-p0-sql-');
    write(ws, 'backend/migrations/001_ledger.sql', `
      CREATE TABLE wallets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, balance REAL NOT NULL);
      CREATE TABLE ledger_entries (id TEXT PRIMARY KEY, wallet_id TEXT NOT NULL REFERENCES wallets(id), amount REAL NOT NULL);
    `);
    write(ws, 'backend/src/orders.mjs', `
      import { DatabaseSync } from 'node:sqlite';
      const routes = ['/api/v1/orders', '/api/v1/wallet/balance'];
      db.prepare('DELETE FROM wallets WHERE id = ?').run(id);
    `);
    const docs = collectWorkspaceSqlDocs(ws);
    expect(docs.map((d) => d.rel)).toContain('backend/migrations/001_ledger.sql');

    const plan = resolveVerificationPlan(ws, { targetType: 'mobile', requirement: '交易平台' });
    expect(plan.activePackIds).toContain('domain-financial-ledger');
    expect(plan.activePackIds).toContain('domain-rbac-idor');

    const finChecks = await runFinancialLedgerPack(ws, null);
    expect(finChecks.find((c) => c.id === 'FIN_MONETARY_PRECISION_AND_DB_CONSTRAINTS')?.passed).toBe(false);
    expect(finChecks.find((c) => c.id === 'FIN_DOUBLE_ENTRY_AND_DEADLOCK')?.passed).toBe(false);

    const rbacChecks = await runRbacIdorPack(ws, null);
    expect(rbacChecks.find((c) => c.id === 'AUTH_OWNERSHIP_AND_GUARD_AUDIT')?.passed).toBe(false);

    const fsChecks = await runFullStackSecurityPack(ws, null, { targetType: 'mobile', terminalFormFactor: 'mobile-cross' });
    expect(fsChecks.find((c) => c.id === 'SEC_DATABASE_HARDENING')?.passed).toBe(false);
  });

  it('eliminates financial false-greens and enforces idempotency conflict (409) + double-entry AB-BA transfer conservation', async () => {
    // Case 1: Missing contract & fallback generic route MUST FAIL (no false green)
    const noContractWs = makeTemp('ff-p0-fin-nocontract-');
    write(noContractWs, 'backend/migrations/001.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0));');
    write(noContractWs, 'backend/src/server.mjs', 'const route = "/api/records"; // idempotency-key');
    const genericApp = await startTestServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, id: crypto.randomUUID() }));
    });
    try {
      const checks = await runFinancialLedgerPack(noContractWs, genericApp);
      expect(checks.find((c) => c.id === 'FIN_NEGATIVE_AND_BOUNDARY_EXPLOIT_DAST')?.passed).toBe(false);
      expect(checks.find((c) => c.id === 'FIN_CONCURRENT_DOUBLE_SPEND')?.passed).toBe(false);
    } finally {
      await genericApp.close();
    }

    // Case 2: Same Idempotency-Key + different payload returning 200 MUST FAIL
    const badIdemWs = makeTemp('ff-p0-fin-idem-');
    write(badIdemWs, 'backend/migrations/001.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0));');
    write(badIdemWs, 'backend/src/server.mjs', 'const x = "idempotency-key";');
    write(badIdemWs, '.pipeline/financial-contract.json', JSON.stringify({
      setupEndpoint: '/api/v1/reset',
      balanceEndpoint: '/api/v1/wallet/balance',
      debitEndpoint: '/api/v1/orders',
      debitPayload: { amount_cents: 50 },
      amountField: 'amount_cents',
      balanceField: 'balance_cents',
    }));
    let bal = 100;
    const seen = new Map<string, { status: number; body: string }>();
    const badIdemApp = await startTestServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        const body = JSON.parse(raw) as { amount_cents?: number };
        const hdr = { 'content-type': 'application/json', 'cache-control': 'no-store' };
        if (req.url === '/api/v1/reset') { bal = 100; seen.clear(); res.writeHead(200, hdr); return res.end('{}'); }
        if (req.url === '/api/v1/wallet/balance') { res.writeHead(200, hdr); return res.end(JSON.stringify({ balance_cents: bal })); }
        if (req.url === '/api/v1/orders') {
          const key = String(req.headers['idempotency-key'] ?? '');
          if (seen.has(key)) { const hit = seen.get(key)!; res.writeHead(hit.status, hdr); return res.end(hit.body); }
          const amt = body.amount_cents;
          if (typeof amt !== 'number' || !Number.isSafeInteger(amt) || amt <= 0) {
            const out = JSON.stringify({ error: 'bad' }); seen.set(key, { status: 400, body: out });
            res.writeHead(400, hdr); return res.end(out);
          }
          if (bal < amt) {
            const out = JSON.stringify({ error: 'insufficient' }); seen.set(key, { status: 409, body: out });
            res.writeHead(409, hdr); return res.end(out);
          }
          bal -= amt;
          const out = JSON.stringify({ id: `ord-${crypto.randomUUID()}`, balance_cents: bal });
          seen.set(key, { status: 200, body: out });
          res.writeHead(200, hdr); return res.end(out);
        }
        res.writeHead(404, hdr); res.end('{}');
      });
    });
    try {
      const checks = await runFinancialLedgerPack(badIdemWs, badIdemApp);
      const idem = checks.find((c) => c.id === 'FIN_IDEMPOTENCY_KEY_REPLAY');
      expect(idem?.passed).toBe(false);
      expect(idem?.detail).toContain('幂等冲突');
    } finally {
      await badIdemApp.close();
    }

    // Case 3: Hardened double-entry transfer endpoint passes AB-BA concurrency with zero-sum conservation
    const xferWs = makeTemp('ff-p0-fin-xfer-');
    write(xferWs, 'backend/migrations/001.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0)); CREATE TABLE transfers (id TEXT PRIMARY KEY, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0));');
    write(xferWs, 'backend/src/ledger.mjs', 'const x = "idempotency-key"; // BEGIN IMMEDIATE');
    write(xferWs, '.pipeline/financial-contract.json', JSON.stringify({
      setupEndpoint: '/api/v1/reset',
      balanceEndpoint: '/api/v1/wallets/a',
      debitEndpoint: '/api/v1/orders',
      debitPayload: { amount_cents: 40 },
      amountField: 'amount_cents',
      balanceField: 'balance_cents',
      transferEndpoint: '/api/v1/transfers',
      transferPayloadAB: { from: 'a', to: 'b', amount_cents: 10 },
      transferPayloadBA: { from: 'b', to: 'a', amount_cents: 10 },
      balanceAEndpoint: '/api/v1/wallets/a',
      balanceBEndpoint: '/api/v1/wallets/b',
    }));
    const wallets: Record<string, number> = { a: 100, b: 100 };
    const idemMap = new Map<string, { status: number; body: string; hash: string }>();
    const xferApp = await startTestServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        const body = JSON.parse(raw) as { amount_cents?: unknown; from?: string; to?: string };
        const hdr = { 'content-type': 'application/json', 'cache-control': 'no-store' };
        if (req.url === '/api/v1/reset') { wallets.a = 100; wallets.b = 100; idemMap.clear(); res.writeHead(200, hdr); return res.end('{}'); }
        if (req.url === '/api/v1/wallets/a') { res.writeHead(200, hdr); return res.end(JSON.stringify({ balance_cents: wallets.a })); }
        if (req.url === '/api/v1/wallets/b') { res.writeHead(200, hdr); return res.end(JSON.stringify({ balance_cents: wallets.b })); }
        if (req.url === '/api/v1/orders') {
          const key = String(req.headers['idempotency-key'] ?? '');
          const hash = crypto.createHash('sha256').update(raw).digest('hex');
          const hit = idemMap.get(key);
          if (hit) {
            if (hit.hash !== hash) { res.writeHead(409, hdr); return res.end('{"code":"IDEMPOTENCY_CONFLICT"}'); }
            res.writeHead(hit.status, hdr); return res.end(hit.body);
          }
          const amt = body.amount_cents;
          if (typeof amt !== 'number' || !Number.isSafeInteger(amt) || amt <= 0) {
            const out = JSON.stringify({ error: 'invalid' }); idemMap.set(key, { status: 400, body: out, hash });
            res.writeHead(400, hdr); return res.end(out);
          }
          if (wallets.a! < amt) {
            const out = JSON.stringify({ error: 'insufficient' }); idemMap.set(key, { status: 409, body: out, hash });
            res.writeHead(409, hdr); return res.end(out);
          }
          wallets.a! -= amt;
          const out = JSON.stringify({ id: `ord-${crypto.randomUUID()}`, balance_cents: wallets.a });
          idemMap.set(key, { status: 200, body: out, hash });
          res.writeHead(200, hdr); return res.end(out);
        }
        if (req.url === '/api/v1/transfers') {
          const from = String(body.from || ''), to = String(body.to || ''), amt = Number(body.amount_cents);
          if (wallets[from]! < amt) { res.writeHead(409, hdr); return res.end('{"error":"insufficient"}'); }
          wallets[from]! -= amt; wallets[to]! += amt;
          res.writeHead(200, hdr); return res.end(JSON.stringify({ ok: true }));
        }
        res.writeHead(404, hdr); res.end('{}');
      });
    });
    try {
      const checks = await runFinancialLedgerPack(xferWs, xferApp);
      for (const c of checks) expect(c.passed, `${c.id}: ${c.detail}`).toBe(true);
    } finally {
      await xferApp.close();
    }
  });

  it('catches Read-IDOR (GET) and Write-IDOR (PATCH) on /api/v1/* endpoints', async () => {
    const ws = makeTemp('ff-p0-idor-');
    write(ws, 'backend/migrations/001.sql', 'CREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);');
    write(ws, 'backend/src/api.mjs', 'const routes = ["/api/v1/auth/register", "/api/v1/orders"];');
    let seq = 1;
    const rows = new Map<string, { id: string; owner: string }>();
    const app = await startTestServer((req, res) => {
      const auth = String(req.headers.authorization ?? '');
      if (req.url === '/api/v1/auth/register' && req.method === 'POST') {
        res.writeHead(201, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ token: `tok-${seq++}` }));
      }
      if (req.url === '/api/v1/orders' && req.method === 'POST') {
        const id = `ord-${seq++}`; rows.set(id, { id, owner: auth });
        res.writeHead(201, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id }));
      }
      const m = req.url?.match(/^\/api\/v1\/orders\/([^/]+)$/);
      if (m) {
        const row = rows.get(m[1]!);
        if (!row) { res.writeHead(404); return res.end(); }
        if (req.method === 'GET') {
          // Vulnerable: allows user B to read user A's order!
          res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(row));
        }
        if (row.owner !== auth) { res.writeHead(403); return res.end(); }
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}');
      }
      res.writeHead(401); res.end('{"error":"unauthorized"}');
    }, { collectionPath: '/api/v1/orders' });
    try {
      const checks = await runRbacIdorPack(ws, app);
      const idor = checks.find((c) => c.id === 'AUTH_LIVE_IDOR_AND_ANON_PROBE');
      expect(idor?.passed).toBe(false);
      expect(idor?.detail).toContain('Read-IDOR');
    } finally {
      await app.close();
    }
  });

  it('applies platform-targeted security checks without cross-platform bleed', async () => {
    // API service skips browser DOM/CSP & client anti-reverse checks cleanly
    const apiWs = makeTemp('ff-p0-api-');
    write(apiWs, 'src/server.mjs', 'export const ok = true;');
    const apiChecks = await runFullStackSecurityPack(apiWs, null, { targetType: 'api', terminalFormFactor: 'api' });
    expect(apiChecks.find((c) => c.id === 'SEC_FRONTEND_DEFENSE')?.detail).toContain('纯 API');
    expect(apiChecks.find((c) => c.id === 'SEC_CLIENT_ANTI_REVERSE')?.detail).toContain('纯 API');

    // MiniProgram catches plaintext wx.setStorageSync secret
    const mpWs = makeTemp('ff-p0-mp-');
    write(mpWs, 'src/pages/index/index.ts', "wx.setStorageSync('private_key', 'raw-key');");
    write(mpWs, 'project.config.json', JSON.stringify({ setting: { uploadWithSourceMap: false, urlCheck: true } }));
    const mpChecks = await runMiniProgramVerification(mpWs, null);
    expect(mpChecks.find((c) => c.id === 'MP_BRIDGE_AND_HTTPS_COMPLIANCE')?.passed).toBe(false);

    // Mobile catches plaintext AsyncStorage secret
    const mobWs = makeTemp('ff-p0-mob-');
    write(mobWs, 'app/auth.ts', "import AsyncStorage from '@react-native-async-storage/async-storage'; AsyncStorage.setItem('refresh_token', 'tok');");
    const mobPlan = resolveVerificationPlan(mobWs, { targetType: 'mobile', requirement: 'Expo mobile app' });
    const mobChecks = await runMobileAndHybridVerification(mobWs, null, { plan: mobPlan });
    expect(mobChecks.find((c) => c.id === 'MOBILE_SECURE_STORAGE_GUARD')?.passed).toBe(false);

    // Desktop catches 0.0.0.0 local listener
    const deskWs = makeTemp('ff-p0-desk-');
    write(deskWs, 'src-tauri/tauri.conf.json', JSON.stringify({ app: { security: { csp: "default-src 'self'" } } }));
    write(deskWs, 'src-tauri/src/main.rs', 'fn main() { let _ = std::net::TcpListener::bind("0.0.0.0:9000"); }');
    const deskChecks = await runDesktopVerification(deskWs, null);
    expect(deskChecks.find((c) => c.id === 'DESKTOP_SANDBOX_ANTI_RCE')?.passed).toBe(false);
    expect(deskChecks.find((c) => c.id === 'DESKTOP_SANDBOX_ANTI_RCE')?.detail).toContain('0.0.0.0');
  });

  it('catches unused dead data-security.mjs templates via live tamper probe', async () => {
    const ws = makeTemp('ff-p0-datasec-dead-');
    const { buildDataTierSecurityModule } = await import('../src/core/profiles/data-security-template.js');
    write(ws, 'src/data-security.mjs', buildDataTierSecurityModule());
    write(ws, 'src/server.mjs', 'export function start() {}'); // never imports data-security.mjs!
    const checks = await runDataTierSecurityPack(ws, null, { targetType: 'api' });
    expect(checks.find((c) => c.id === 'SEC_DATA_AT_REST_AND_AUDIT_CHAIN')?.passed).toBe(false);
  });

  it('hardens preview CSP connect-src, enforces FORGEFLOW_REQUIRE_MASTER_KEY fail-closed, secures /api/metrics & static ETag/br', async () => {
    // 1. Preview CSP defaults to connect-src 'self'
    const prevAllow = process.env.FORGEFLOW_PREVIEW_CONNECT_ALLOWLIST;
    delete process.env.FORGEFLOW_PREVIEW_CONNECT_ALLOWLIST;
    try {
      const csp = buildPreviewCsp();
      expect(csp).toContain("connect-src 'self';");
      expect(csp).not.toContain('http: https:');
    } finally {
      if (prevAllow !== undefined) process.env.FORGEFLOW_PREVIEW_CONNECT_ALLOWLIST = prevAllow;
    }

    // 2. Preview proxy rejects >2 MiB body
    const previewWs = makeTemp('ff-p0-preview-');
    write(previewWs, 'public/index.html', '<html><body>ok</body></html>');
    const mgr = new LivePreviewManager({ ttlMs: 10_000 });
    const fakeUpstream = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
    await new Promise<void>((r) => fakeUpstream.listen(0, '127.0.0.1', r));
    const upPort = (fakeUpstream.address() as { port: number }).port;
    (mgr as unknown as { active: Map<string, unknown> }).active.set('run-1', {
      info: { runId: 'run-1', active: true, previewUrl: '/preview/run-1/', port: upPort, startedAt: '', expiresAt: '' },
      app: { port: upPort, baseUrl: `http://127.0.0.1:${upPort}`, healthPath: '/api/health', collectionPath: '/api/items', createPayload: (t: string) => ({ title: t }), close: async () => {} },
      accessKey: 'k',
      expireTimer: setTimeout(() => {}, 10_000),
      workspacePath: previewWs,
      terminalFormFactor: 'web',
    });
    const proxySrv = http.createServer((req, res) => mgr.proxyHttpRequest('run-1', req.url || '/', req, res));
    await new Promise<void>((r) => proxySrv.listen(0, '127.0.0.1', r));
    const pPort = (proxySrv.address() as { port: number }).port;
    try {
      const bigRes = await fetch(`http://127.0.0.1:${pPort}/upload`, { method: 'POST', body: 'x'.repeat(2 * 1024 * 1024 + 1024) });
      expect(bigRes.status).toBe(413);
    } finally {
      await mgr.stopAll();
      await new Promise<void>((r) => proxySrv.close(() => r()));
      await new Promise<void>((r) => fakeUpstream.close(() => r()));
    }

    // 3. Master key fail-closed + async scrypt round-trip
    const prevMk = process.env.FORGEFLOW_MASTER_KEY;
    const prevReq = process.env.FORGEFLOW_REQUIRE_MASTER_KEY;
    try {
      delete process.env.FORGEFLOW_MASTER_KEY;
      process.env.FORGEFLOW_REQUIRE_MASTER_KEY = 'true';
      expect(() => encryptSecretValue('secret')).toThrow(/SECURITY_BLOCKED/);
      process.env.FORGEFLOW_MASTER_KEY = 'p0-test-master-key';
      const ct = await encryptSecretValueAsync('ultra-secret');
      expect(await decryptSecretValueAsync(ct)).toBe('ultra-secret');
    } finally {
      if (prevMk === undefined) delete process.env.FORGEFLOW_MASTER_KEY; else process.env.FORGEFLOW_MASTER_KEY = prevMk;
      if (prevReq === undefined) delete process.env.FORGEFLOW_REQUIRE_MASTER_KEY; else process.env.FORGEFLOW_REQUIRE_MASTER_KEY = prevReq;
    }

    // 4. Control-plane socket hardening, /api/metrics auth in team mode, static br/ETag/304/immutable
    const srvDir = makeTemp('ff-p0-srv-');
    const staticDir = path.join(srvDir, 'web');
    write(staticDir, 'index.html', `<html><body>${'x'.repeat(800)}</body></html>`);
    write(staticDir, 'assets/app.abcdef.js', `console.log("${'a'.repeat(1200)}");`);
    const app = createForgeFlowServer({
      dbPath: path.join(srvDir, 'ff.sqlite'),
      workspacesRoot: path.join(srvDir, 'ws'),
      staticDir,
      enforceTeamAuth: true,
    });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    const sPort = (app.server.address() as { port: number }).port;
    try {
      expect(app.server.headersTimeout).toBe(20_000);
      expect(app.server.requestTimeout).toBe(60_000);
      expect(app.server.maxHeadersCount).toBe(64);

      const mUnauth = await fetch(`http://127.0.0.1:${sPort}/api/metrics`);
      expect(mUnauth.status).toBe(401);

      const assetRes = await fetch(`http://127.0.0.1:${sPort}/assets/app.abcdef.js`, { headers: { 'accept-encoding': 'br' } });
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('cache-control')).toContain('immutable');
      expect(assetRes.headers.get('content-encoding')).toBe('br');
      const etag = assetRes.headers.get('etag');
      expect(etag).toBeTruthy();

      const asset304 = await fetch(`http://127.0.0.1:${sPort}/assets/app.abcdef.js`, { headers: { 'if-none-match': etag! } });
      expect(asset304.status).toBe(304);
    } finally {
      await app.gracefulShutdown('TEST');
    }
  });

  it('fixes stress-profiler effectiveReadTarget on 401 collection endpoints and reuses Playwright browser pool', async () => {
    const app = await startTestServer((req, res) => {
      if (req.url === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
      if (req.url === '/api/records') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"auth"}'); }
      res.writeHead(404); res.end();
    });
    try {
      const res = await runAdaptiveStressSuite(app, { tier: 'standard', isStaticMockOnly: false, p95LimitMs: 1000, childPid: app.childPid });
      expect(res.checks.every((c) => c.passed)).toBe(true);
    } finally {
      await app.close();
    }

    if (detectBrowserToolchain().available) {
      const u1 = await withPlaywrightPage({}, async (page) => {
        await page.setContent('<h1>one</h1>');
        return page.textContent('h1');
      });
      const u2 = await withPlaywrightPage({}, async (page) => {
        await page.setContent('<h1>two</h1>');
        return page.textContent('h1');
      });
      expect(u1).toBe('one');
      expect(u2).toBe('two');
    }
  });
});
