import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { apiServiceProfile } from '../src/core/profiles/api-service.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import { runFullStackSecurityPack } from '../src/core/qa/fullstack-security-pack.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import { bootWorkspaceServer } from '../src/core/runtime-verifier.js';
import { scanWorkspaceSecurity } from '../src/core/security.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('6-Layer Non-Cloud Data-Tier Ultimate Security Hardening', () => {
  it('enforces AES-256-GCM field encryption/rotation/blind index, SHA-256 tokens, brute-force lockout, hash-chained audit ledger, SSRF guard & magic bytes', () => {
    const ws = makeTemp('ff-data-sec-unit-');
    webFullstackProfile.scaffold(ws, {
      projectName: 'Data Sec Vault',
      slug: 'data-sec-vault',
      requirement: '金融级数据安全测试',
    });

    const probeScript = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createFieldCipher, generateOpaqueSessionToken, verifyOpaqueTokenHash,
  createAuthBruteForceGuard, isPrivateOrMetadataIp, safeOutboundFetch,
  verifyUploadMagicBytes, verifyAuditChain,
} from './src/data-security.mjs';
import { openAppDb, createItem, updateItemStatus } from './src/domain.mjs';
import { createAppServer } from './src/server.mjs';

const ws = process.cwd();

// 1. Field Cipher: AES-256-GCM + AAD + key rotation + blind index + prod guard
const c1 = createFieldCipher({ activeKid: 'k1', keyring: { k1: 'secret-one' } });
const enc = c1.encryptField('13800138000', 'user:u1');
assert.ok(enc.startsWith('enc:v1:k1:'));
assert.equal(c1.decryptField(enc, 'user:u1'), '13800138000');
assert.throws(() => c1.decryptField(enc, 'user:u2'), /FIELD_DECRYPT_FAILED/);

const c2 = createFieldCipher({ activeKid: 'k2', keyring: { k1: 'secret-one', k2: 'secret-two' } });
const rotated = c2.rotateField(enc, 'user:u1');
assert.ok(rotated.startsWith('enc:v1:k2:'));
assert.equal(c2.decryptField(rotated, 'user:u1'), '13800138000');
assert.equal(c1.computeBlindIndex('  Alice@Example.com ', 'email'), c1.computeBlindIndex('alice@example.com', 'email'));

const prevEnv = process.env.NODE_ENV;
const prevDek = process.env.DATA_ENCRYPTION_KEY;
process.env.NODE_ENV = 'production';
delete process.env.DATA_ENCRYPTION_KEY;
try {
  assert.throws(() => createFieldCipher(), /MISSING_DATA_ENCRYPTION_KEY/);
} finally {
  if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
  if (prevDek !== undefined) process.env.DATA_ENCRYPTION_KEY = prevDek;
}

// 2. Opaque token SHA-256 hashing & exponential brute-force lockout
const tok = generateOpaqueSessionToken();
assert.notEqual(tok.tokenHash, tok.rawToken);
assert.equal(verifyOpaqueTokenHash(tok.rawToken, tok.tokenHash), true);
assert.equal(verifyOpaqueTokenHash('wrong-token', tok.tokenHash), false);

const bf = createAuthBruteForceGuard({ maxFailures: 3, baseLockMs: 2000, maxLockMs: 10_000 });
assert.equal(bf.checkAllowed('alice', '1.2.3.4').allowed, true);
bf.recordFailure('alice', '1.2.3.4');
bf.recordFailure('alice', '1.2.3.4');
bf.recordFailure('alice', '1.2.3.4');
assert.equal(bf.checkAllowed('alice', '9.9.9.9').allowed, false);
assert.equal(bf.checkAllowed('bob', '1.2.3.4').allowed, false);
bf.recordSuccess('alice');
assert.equal(bf.checkAllowed('alice', '9.9.9.9').allowed, true);

// 3. Hash-chained audit ledger tamper & deletion detection + 0600 DB permissions
const dbPath = path.join(ws, 'data/vault.sqlite');
const db = openAppDb(dbPath);
if (process.platform !== 'win32') {
  assert.equal(fs.statSync(dbPath).mode & 0o077, 0);
}
const i1 = createItem(db, 'Item 1');
updateItemStatus(db, i1.id, 'in_progress');
createItem(db, 'Item 2');
assert.deepEqual(verifyAuditChain(db), { valid: true, checked: 3, brokenAtSeq: null });

db.exec("UPDATE audit_logs SET action = 'FORGED' WHERE seq = 2");
const tampered = verifyAuditChain(db);
assert.equal(tampered.valid, false);
assert.equal(tampered.brokenAtSeq, 2);
db.close();

const dbPath2 = path.join(ws, 'data/gap.sqlite');
const db2 = openAppDb(dbPath2);
const j1 = createItem(db2, 'G1');
updateItemStatus(db2, j1.id, 'completed');
createItem(db2, 'G2');
db2.exec('DELETE FROM audit_logs WHERE seq = 2');
const gapped = verifyAuditChain(db2);
assert.equal(gapped.valid, false);
assert.equal(gapped.brokenAtSeq, 3);
db2.close();

// 4. Slowloris HTTP socket hardening verified on live server object
const srv = createAppServer(path.join(ws, 'data/srv.sqlite'));
assert.equal(srv.server.keepAliveTimeout, 5_000);
assert.equal(srv.server.headersTimeout, 15_000);
assert.equal(srv.server.requestTimeout, 30_000);
assert.equal(srv.server.maxHeadersCount, 64);
srv.server.close();
srv.db.close();

// 5. Outbound SSRF blocking & Upload Magic-Bytes validation
for (const blocked of ['http://169.254.169.254/latest/meta-data/', 'https://127.0.0.1/admin', 'https://10.0.0.1/secret', 'https://[::1]/', 'https://[::ffff:169.254.169.254]/']) {
  await assert.rejects(() => safeOutboundFetch(blocked, {}, { allowHttp: true }), /SSRF_BLOCKED/);
}
assert.equal(isPrivateOrMetadataIp('169.254.169.254'), true);
assert.equal(isPrivateOrMetadataIp('8.8.8.8'), false);

const realPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
assert.equal(verifyUploadMagicBytes(realPng, 'image/png').ok, true);
const polyglot = Buffer.concat([realPng, Buffer.from('<script>alert(1)</script>')]);
assert.deepEqual(verifyUploadMagicBytes(polyglot, 'image/png'), { ok: false, reason: 'POLYGLOT_SCRIPT_DETECTED' });
assert.deepEqual(verifyUploadMagicBytes(Buffer.from('<?php system($_GET[0]); ?>'), 'image/png'), { ok: false, reason: 'MAGIC_BYTES_MISMATCH' });
console.log('ALL_DATA_SECURITY_ASSERTIONS_PASSED');
`;
    const out = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', probeScript], {
      cwd: ws,
      encoding: 'utf8',
    });
    expect(out).toContain('ALL_DATA_SECURITY_ASSERTIONS_PASSED');
  });

  it('passes all 9 live security checks and 0 quality-gate code blockers on all 3 built-in scaffolds, and flags unvalidated SSRF', async () => {
    const cases = [
      { profile: webFullstackProfile, targetType: 'web' as const },
      { profile: mobileExpoProfile, targetType: 'mobile' as const },
      { profile: apiServiceProfile, targetType: 'api' as const },
    ];
    for (const { profile, targetType } of cases) {
      const ws = makeTemp(`ff-data-sec-live-${profile.id}-`);
      profile.scaffold(ws, { projectName: `Vault ${profile.id}`, slug: `vault-${profile.id}`, requirement: '全量数据端安全验证' });

      const qual = evaluateWorkspaceQuality(ws, targetType);
      const codeBlockers = qual.blockers.filter((b) => b.category === 'code_quality');
      expect(codeBlockers, `${profile.id} code quality blockers: ${JSON.stringify(codeBlockers)}`).toEqual([]);

      const app = await bootWorkspaceServer(ws, targetType);
      expect(app).not.toBeNull();
      try {
        const checks = await runFullStackSecurityPack(ws, app, { targetType });
        expect(checks.length).toBe(11);
        for (const c of checks) {
          expect(c.passed, `${profile.id} failed ${c.id}: ${c.detail}`).toBe(true);
        }
      } finally {
        await app?.close();
      }
    }

    const ssrfWs = makeTemp('ff-ssrf-bad-');
    fs.mkdirSync(path.join(ssrfWs, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ssrfWs, 'src/proxy.mjs'), 'export async function handle(req) { return fetch(req.body.targetUrl); }\n', 'utf8');
    const scan = scanWorkspaceSecurity(ssrfWs);
    expect(scan.passed).toBe(false);
    expect(scan.findings.some((f) => f.rule === 'UNVALIDATED_OUTBOUND_SSRF')).toBe(true);
  });
});
