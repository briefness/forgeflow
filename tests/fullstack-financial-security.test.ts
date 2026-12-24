import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { apiServiceProfile } from '../src/core/profiles/api-service.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import { runFinancialLedgerPack } from '../src/core/qa/financial-security-pack.js';
import { runFullStackSecurityPack } from '../src/core/qa/fullstack-security-pack.js';
import { bootWorkspaceServer, type BootedTargetApp } from '../src/core/runtime-verifier.js';
import { redactObject, scanWorkspaceSecurity } from '../src/core/security.js';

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

async function startTestServer(handler: http.RequestListener, opts?: { collectionPath?: string; healthPath?: string }): Promise<BootedTargetApp> {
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
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Full-Stack 4-Layer & Bank-Grade Financial Security', () => {
  it('redacts financial sensitive keys (mnemonic, privateKey, cvv, payPassword)', () => {
    const out = redactObject({
      private_key: '0xabc',
      mnemonic: 'word1 word2',
      cvv: '123',
      payPassword: 'secret',
      safe: 'visible',
    });
    expect(out.private_key).toBe('[REDACTED]');
    expect(out.mnemonic).toBe('[REDACTED]');
    expect(out.cvv).toBe('[REDACTED]');
    expect(out.payPassword).toBe('[REDACTED]');
    expect(out.safe).toBe('visible');
  });

  it('passes zero-false-positive static + live 4-layer security checks on all 3 built-in scaffolds', async () => {
    const profiles = [
      { profile: webFullstackProfile, targetType: 'web' as const },
      { profile: apiServiceProfile, targetType: 'api' as const },
      { profile: mobileExpoProfile, targetType: 'mobile' as const },
    ];
    for (const { profile, targetType } of profiles) {
      const ws = makeTemp(`ff-sec-scaffold-${profile.id}-`);
      profile.scaffold(ws, {
        projectName: `Sec ${profile.id}`,
        slug: `sec-${profile.id}`,
        requirement: '测试脚手架全栈四层安全零误报',
      });
      const staticRes = scanWorkspaceSecurity(ws);
      expect(staticRes.passed, `${profile.id} static scan findings: ${JSON.stringify(staticRes.findings)}`).toBe(true);

      const app = await bootWorkspaceServer(ws, targetType);
      expect(app, `${profile.id} should boot`).not.toBeNull();
      try {
        const checks = await runFullStackSecurityPack(ws, app, { targetType });
        for (const c of checks) {
          expect(c.passed, `${profile.id} failed ${c.id}: ${c.detail}`).toBe(true);
        }
      } finally {
        await app?.close();
      }
    }
  });

  it('detects vulnerabilities across all 4 layers (frontend, backend, middleware, database)', async () => {
    const ws = makeTemp('ff-sec-vuln4-');
    write(ws, 'public/index.html', '<!doctype html><html><body><a href="https://evil.test" target="_blank">go</a></body></html>');
    write(ws, 'public/wallet.js', "localStorage.setItem('wallet_mnemonic', 'abandon abandon');");
    write(ws, 'src/server.mjs', `
      import crypto from 'node:crypto';
      const MAX_BODY_BYTES = 1024;
      const hashPwd = (password) => crypto.createHash('md5').update(password).digest('hex');
      const token = Math.random().toString(36).slice(2);
      const sql = (id) => \`SELECT * FROM users WHERE id = \${id}\`;
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Credentials': 'true' };
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      export { hashPwd, token, sql, cors, MAX_BODY_BYTES };
    `);
    write(ws, 'Dockerfile', 'FROM node:22-alpine\nCOPY .env /app/.env\nUSER root\nCMD ["node", "src/server.mjs"]\n');
    write(ws, 'docker-compose.yml', `services:\n  redis:\n    image: redis:7-alpine\n    privileged: true\n    ports: ["0.0.0.0:6379:6379"]\n`);

    const staticScan = scanWorkspaceSecurity(ws);
    expect(staticScan.passed).toBe(false);
    const rules = new Set(staticScan.findings.map((f) => f.rule));
    expect(rules.has('TLS_VERIFY_DISABLED')).toBe(true);
    expect(rules.has('SENSITIVE_STORAGE_LEAK')).toBe(true);
    expect(rules.has('WEAK_PASSWORD_HASH')).toBe(true);
    expect(rules.has('CORS_WILDCARD_CREDENTIALS')).toBe(true);
    expect(rules.has('DOCKER_PRIVILEGED_OR_SOCKET')).toBe(true);
    expect(rules.has('MIDDLEWARE_EXPOSED_OR_NO_AUTH')).toBe(true);
    expect(rules.has('DOCKER_RUN_AS_ROOT')).toBe(true);
    expect(rules.has('DOCKER_COPY_ENV_SECRET')).toBe(true);

    const app = await startTestServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/api/items') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' });
        res.end(JSON.stringify({ items: [{ id: '1', password_hash: 'md5hash' }] }));
        return;
      }
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Error: boom\n    at handleRequest (/Users/dev/app/src/server.mjs:42:11)');
    });
    try {
      const checks = await runFullStackSecurityPack(ws, app, { targetType: 'web' });
      const byId = new Map(checks.map((c) => [c.id, c]));
      expect(byId.get('SEC_FRONTEND_DEFENSE')?.passed).toBe(false);
      expect(byId.get('SEC_BACKEND_CRYPTO_AND_ERRORS')?.passed).toBe(false);
      expect(byId.get('SEC_MIDDLEWARE_INFRA')?.passed).toBe(false);
      expect(byId.get('SEC_DATABASE_HARDENING')?.passed).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('catches negative-amount minting, forged webhook, missing CHECK constraint, and missing no-store header', async () => {
    const ws = makeTemp('ff-fin-vuln-');
    write(ws, 'migrations/001_wallet.sql', 'CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL);');
    write(ws, 'src/wallet.mjs', `
      export const routes = ['/api/wallet/debit', '/api/pay/webhook'];
      export function update(db, amt) { db.prepare('UPDATE wallets SET balance_cents = balance_cents - ?').run(amt); }
    `);
    write(ws, '.pipeline/financial-contract.json', JSON.stringify({
      setupEndpoint: '/api/wallet/reset',
      balanceEndpoint: '/api/wallet/balance',
      debitEndpoint: '/api/wallet/debit',
      webhookEndpoint: '/api/pay/webhook',
      debitPayload: { amount_cents: 80 },
      amountField: 'amount_cents',
      balanceField: 'balance_cents',
    }));

    let balanceCents = 100;
    const app = await startTestServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (req.url === '/api/wallet/reset') { balanceCents = 100; res.writeHead(200); return res.end('{}'); }
        if (req.url === '/api/wallet/balance') {
          res.writeHead(200, { 'content-type': 'application/json' }); // missing no-store!
          return res.end(JSON.stringify({ balance_cents: balanceCents }));
        }
        if (req.url === '/api/wallet/debit') {
          // Vulnerable: allows negative amount -> balanceCents -= (-100) mints +100!
          balanceCents -= Number(body.amount_cents);
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ balance_cents: balanceCents }));
        }
        if (req.url === '/api/pay/webhook') {
          res.writeHead(200, { 'content-type': 'application/json' }); // unsigned webhook accepted!
          return res.end(JSON.stringify({ credited: true }));
        }
        res.writeHead(404); res.end('{}');
      });
    }, { collectionPath: '/api/wallet/balance' });

    try {
      const checks = await runFinancialLedgerPack(ws, app);
      const byId = new Map(checks.map((c) => [c.id, c]));
      expect(byId.get('FIN_MONETARY_PRECISION_AND_DB_CONSTRAINTS')?.passed).toBe(false);
      expect(byId.get('FIN_NEGATIVE_AND_BOUNDARY_EXPLOIT_DAST')?.passed).toBe(false);
      expect(byId.get('FIN_WEBHOOK_FORGERY_AND_STATE_MACHINE')?.passed).toBe(false);
      expect(byId.get('FIN_SENSITIVE_DATA_AND_CACHE_GUARD')?.passed).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('passes all 7 bank-grade financial security rules on a hardened ledger service', async () => {
    const ws = makeTemp('ff-fin-hardened-');
    write(ws, 'migrations/001_wallet.sql', `
      CREATE TABLE wallets (id TEXT PRIMARY KEY, balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0));
      CREATE TABLE ledger_entries (id TEXT PRIMARY KEY, wallet_id TEXT NOT NULL REFERENCES wallets(id), amount_cents INTEGER NOT NULL CHECK (amount_cents > 0));
    `);
    write(ws, 'src/wallet.mjs', `
      import crypto from 'node:crypto';
      const MAX_BODY_BYTES = 65536;
      export function debit(db, amt) {
        db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
        db.exec('BEGIN IMMEDIATE');
        db.prepare('UPDATE wallets SET balance_cents = balance_cents - ? WHERE id = ? AND balance_cents >= ?').run(amt, 'main', amt);
        db.exec('COMMIT');
      }
      export function verifyWebhook(raw, sig, secret) {
        const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
        return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
      }
      export const routes = ['/api/wallet/debit', '/api/pay/webhook', 'Idempotency-Key', 'x-timestamp', 'x-nonce', MAX_BODY_BYTES];
    `);
    write(ws, '.pipeline/financial-contract.json', JSON.stringify({
      setupEndpoint: '/api/wallet/reset',
      balanceEndpoint: '/api/wallet/balance',
      debitEndpoint: '/api/wallet/debit',
      webhookEndpoint: '/api/pay/webhook',
      debitPayload: { amount_cents: 40 },
      amountField: 'amount_cents',
      balanceField: 'balance_cents',
    }));

    const secHeaders = {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'strict-origin-when-cross-origin',
    };
    const webhookSecret = crypto.randomBytes(16).toString('hex');
    let balanceCents = 100;
    const idem = new Map<string, { status: number; body: string; hash: string }>();
    const seenNonces = new Set<string>();

    const app = await startTestServer((req, res) => {
      if (/sqlmap/i.test(String(req.headers['user-agent'] ?? ''))) {
        res.writeHead(403, secHeaders); return res.end(JSON.stringify({ error: 'Scanner blocked' }));
      }
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBuf = Buffer.concat(chunks);
        const raw = rawBuf.toString('utf8');
        if (req.method === 'POST' && (req.headers['x-timestamp'] || req.headers['x-nonce'] || req.headers['x-payload-hash'] || req.headers['x-signature'])) {
          const ts = Number(req.headers['x-timestamp'] ?? 0);
          const nonce = String(req.headers['x-nonce'] ?? '');
          if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 300_000 || !nonce) {
            res.writeHead(401, secHeaders); return res.end(JSON.stringify({ error: 'Expired timestamp' }));
          }
          if (seenNonces.has(nonce)) {
            res.writeHead(409, secHeaders); return res.end(JSON.stringify({ error: 'Replayed nonce' }));
          }
          const bodyHash = crypto.createHash('sha256').update(rawBuf).digest('hex');
          const ph = String(req.headers['x-payload-hash'] ?? '');
          if (ph && ph !== bodyHash) {
            res.writeHead(401, secHeaders); return res.end(JSON.stringify({ error: 'Payload tampered' }));
          }
          if (req.headers['x-signature']) {
            const expectedSig = crypto.createHmac('sha256', webhookSecret).update(`${ts}.${nonce}.POST.${req.url}.${bodyHash}`).digest('hex');
            const providedSig = String(req.headers['x-signature']);
            if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(providedSig), Buffer.from(expectedSig))) {
              res.writeHead(401, secHeaders); return res.end(JSON.stringify({ error: 'Invalid signature' }));
            }
          }
          seenNonces.add(nonce);
        }
        let body: Record<string, unknown> = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch {
          res.writeHead(400, secHeaders); return res.end(JSON.stringify({ error: 'Invalid JSON' }));
        }
        if (req.url === '/api/health') { res.writeHead(200, secHeaders); return res.end(JSON.stringify({ ok: true })); }
        if (req.url === '/api/wallet/reset') { balanceCents = 100; idem.clear(); res.writeHead(200, secHeaders); return res.end('{}'); }
        if (req.url === '/api/wallet/balance') { res.writeHead(200, secHeaders); return res.end(JSON.stringify({ balance_cents: balanceCents })); }
        if (req.url === '/api/wallet/debit') {
          const key = String(req.headers['idempotency-key'] ?? '');
          if (!key) { res.writeHead(400, secHeaders); return res.end(JSON.stringify({ error: 'Missing Idempotency-Key' })); }
          const payloadHash = crypto.createHash('sha256').update(rawBuf).digest('hex');
          const cached = idem.get(key);
          if (cached) {
            if (cached.hash !== payloadHash) {
              res.writeHead(409, secHeaders); return res.end(JSON.stringify({ error: 'Idempotency conflict' }));
            }
            res.writeHead(cached.status, secHeaders); return res.end(cached.body);
          }
          const amt = body.amount_cents;
          if (typeof amt !== 'number' || !Number.isSafeInteger(amt) || amt <= 0) {
            const resp = JSON.stringify({ error: 'Invalid amount_cents' });
            idem.set(key, { status: 400, body: resp, hash: payloadHash });
            res.writeHead(400, secHeaders); return res.end(resp);
          }
          if (balanceCents < amt) {
            const resp = JSON.stringify({ error: 'Insufficient balance' });
            idem.set(key, { status: 409, body: resp, hash: payloadHash });
            res.writeHead(409, secHeaders); return res.end(resp);
          }
          balanceCents -= amt;
          const resp = JSON.stringify({ ok: true, balance_cents: balanceCents });
          idem.set(key, { status: 200, body: resp, hash: payloadHash });
          res.writeHead(200, secHeaders); return res.end(resp);
        }
        if (req.url === '/api/pay/webhook') {
          const sig = String(req.headers['x-webhook-signature'] ?? '');
          const ts = Number(req.headers['x-webhook-timestamp'] ?? 0);
          if (!sig || !Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
            res.writeHead(401, secHeaders); return res.end(JSON.stringify({ error: 'Invalid or stale webhook' }));
          }
          const expected = crypto.createHmac('sha256', webhookSecret).update(raw).digest('hex');
          const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
          res.writeHead(ok ? 200 : 401, secHeaders); return res.end(JSON.stringify({ ok }));
        }
        res.writeHead(404, secHeaders); res.end(JSON.stringify({ error: 'Not found' }));
      });
    }, { collectionPath: '/api/wallet/balance' });

    try {
      const finChecks = await runFinancialLedgerPack(ws, app);
      for (const c of finChecks) {
        expect(c.passed, `Hardened ledger failed ${c.id}: ${c.detail}`).toBe(true);
      }
      const fsChecks = await runFullStackSecurityPack(ws, app, { targetType: 'api' });
      for (const c of fsChecks) {
        expect(c.passed, `Hardened ledger failed ${c.id}: ${c.detail}`).toBe(true);
      }
    } finally {
      await app.close();
    }
  });
});
