import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { apiServiceProfile } from '../src/core/profiles/api-service.js';
import { resolveFrameworkPlan } from '../src/core/profiles/framework-catalog.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import { buildTerminalExportFiles } from '../src/core/terminal-exporter.js';

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.NODE_ENV;
  delete process.env.ALLOW_SOFTWARE_KMS_IN_PROD;
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Scenario-Gated Hardware Cryptography', () => {
  it('stays completely off (zero bloat) for static showcases and ordinary apps', () => {
    const blogPlan = resolveFrameworkPlan({ requirement: '个人技术博客与文档站，纯前端展示', targetType: 'web' });
    expect(blogPlan.hardwareCrypto.tier).toBe('standard');
    expect(blogPlan.hardwareCrypto.capabilities).toEqual([]);
    expect(blogPlan.promptBlock).not.toContain('Hardware Cryptography Tier');

    const todoPlan = resolveFrameworkPlan({ requirement: '简单的团队任务清单看板应用', targetType: 'web' });
    expect(todoPlan.hardwareCrypto.tier).toBe('standard');

    const ws = makeTmp('ff-hw-std-');
    webFullstackProfile.scaffold(ws, { projectName: 'Todo', slug: 'todo', requirement: '简单的团队任务清单应用' });
    expect(fs.existsSync(path.join(ws, 'src/hardware-crypto.mjs'))).toBe(false);
    expect(fs.existsSync(path.join(ws, 'public/hardware-auth.js'))).toBe(false);
    expect(fs.readFileSync(path.join(ws, 'AGENTS.md'), 'utf8')).not.toContain('Hardware Cryptography');

    const iosStd = buildTerminalExportFiles({
      projectName: 'Notes', slug: 'notes', requirement: '简单的个人记事本',
      terminalFormFactor: 'native-ios', frontendFramework: 'ios-swiftui',
    });
    expect(iosStd.files.some((f) => f.path.includes('SecureEnclaveVault'))).toBe(false);

    const tauriStd = buildTerminalExportFiles({
      projectName: 'Markdown', slug: 'md-desk', requirement: '轻量 Markdown 编辑器',
      terminalFormFactor: 'desktop', frontendFramework: 'tauri-desktop',
    });
    expect(tauriStd.files.some((f) => f.path.includes('keystore.rs'))).toBe(false);
  });

  it('activates elevated tier for privacy/medical/RBAC/Passkey apps across web, mobile, and API', () => {
    const medPlan = resolveFrameworkPlan({ requirement: '医疗病历管理与多租户 RBAC 后台', targetType: 'web' });
    expect(medPlan.hardwareCrypto.tier).toBe('elevated');
    expect(medPlan.hardwareCrypto.requireHardwareKmsInProd).toBe(false);
    expect(medPlan.hardwareCrypto.enableWebAuthn).toBe(true);
    expect(medPlan.hardwareCrypto.enableDpop).toBe(true);
    expect(medPlan.hardwareCrypto.enableTxStepUp).toBe(false);

    const webWs = makeTmp('ff-hw-elev-web-');
    webFullstackProfile.scaffold(webWs, { projectName: 'MedHub', slug: 'medhub', requirement: '医疗病历管理后台' });
    expect(fs.existsSync(path.join(webWs, 'src/hardware-crypto.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(webWs, 'public/hardware-auth.js'))).toBe(true);
    expect(fs.readFileSync(path.join(webWs, 'public/hardware-auth.js'), 'utf8')).toContain('false');

    const apiWs = makeTmp('ff-hw-elev-api-');
    apiServiceProfile.scaffold(apiWs, { projectName: 'IAM', slug: 'iam', requirement: '单点登录 SSO 与 Passkey 身份服务' });
    expect(fs.existsSync(path.join(apiWs, 'src/hardware-crypto.mjs'))).toBe(true);

    const mobWs = makeTmp('ff-hw-elev-mob-');
    mobileExpoProfile.scaffold(mobWs, { projectName: 'Clinic', slug: 'clinic', requirement: '医疗患者隐私档案 App' });
    expect(fs.existsSync(path.join(mobWs, 'backend/src/hardware-crypto.mjs'))).toBe(true);
  });

  it('activates financial_strict tier with terminal-native hardware vaults for trading/wallet/payment apps', () => {
    const finPlan = resolveFrameworkPlan({ requirement: '数字资产交易平台与资金钱包结算系统', targetType: 'web' });
    expect(finPlan.hardwareCrypto.tier).toBe('financial_strict');
    expect(finPlan.hardwareCrypto.requireHardwareKmsInProd).toBe(true);
    expect(finPlan.hardwareCrypto.enableTxStepUp).toBe(true);
    expect(finPlan.promptBlock).toContain('Hardware Cryptography Tier: financial_strict');

    const iosFin = buildTerminalExportFiles({
      projectName: 'Vault iOS', slug: 'vault-ios', requirement: '数字货币钱包与交易 App',
      terminalFormFactor: 'native-ios', frontendFramework: 'ios-swiftui',
    });
    expect(iosFin.files.find((f) => f.path === 'Sources/Data/SecureEnclaveVault.swift')?.content).toContain('kSecAttrTokenIDSecureEnclave');

    const androidFin = buildTerminalExportFiles({
      projectName: 'Vault Android', slug: 'vault-android', requirement: '数字货币钱包与支付 App',
      terminalFormFactor: 'native-android', frontendFramework: 'android-compose',
    });
    expect(androidFin.files.find((f) => f.path.endsWith('/HardwareKeystore.kt'))?.content).toContain('setIsStrongBoxBacked(true)');

    const tauriFin = buildTerminalExportFiles({
      projectName: 'Vault Desk', slug: 'vault-desk', requirement: '桌面交易平台与硬件密钥托管',
      terminalFormFactor: 'desktop', frontendFramework: 'tauri-desktop',
    });
    expect(tauriFin.files.find((f) => f.path === 'src-tauri/src/keystore.rs')?.content).toContain('apple-keychain-secure-enclave');
    expect(tauriFin.files.find((f) => f.path === 'src-tauri/src/main.rs')?.content).toContain('mod keystore;');

    const mpFin = buildTerminalExportFiles({
      projectName: 'Pay MP', slug: 'pay-mp', requirement: '支付结算微信小程序',
      terminalFormFactor: 'miniprogram', frontendFramework: 'taro-miniprogram',
    });
    expect(mpFin.files.find((f) => f.path === 'src/adapters/soter-auth.ts')?.content).toContain('startSoterAuthentication');
  });

  it('executes generated KMS envelope, WebAuthn Passkey verifier, DPoP verifier, and device attestation with real crypto', async () => {
    const ws = makeTmp('ff-hw-runtime-');
    webFullstackProfile.scaffold(ws, {
      projectName: 'FinCore',
      slug: 'fincore',
      requirement: '金融交易平台与资金清算系统',
    });
    const modPath = path.join(ws, 'src/hardware-crypto.mjs');
    const modUrl = pathToFileURL(modPath).href;
    const runnerScript = `
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as mod from ${JSON.stringify(modUrl)};

assert.equal(mod.HARDWARE_CRYPTO_POLICY.tier, 'financial_strict');
assert.equal(mod.HARDWARE_CRYPTO_POLICY.requireHardwareKmsInProd, true);

// 1. KMS Envelope round-trip, AAD tamper rejection, destroy, and production fail-closed
const kms = mod.createKmsEnvelopeProvider({ localSecret: 'unit-test-kek-secret' });
const env = await kms.encryptEnvelope('1234567890123456', 'user:u1');
assert.ok(env.startsWith('kms:v1:local-dev:'));
assert.equal(await kms.decryptEnvelope(env, 'user:u1'), '1234567890123456');
await assert.rejects(() => kms.decryptEnvelope(env, 'user:u2'));
kms.destroy();

process.env.NODE_ENV = 'production';
assert.throws(() => mod.createKmsEnvelopeProvider(), /HARDWARE_KMS_REQUIRED_IN_PROD/);
const attFail = await mod.verifyDeviceAttestationPolicy({}, { required: true });
assert.equal(attFail.ok, false);
assert.equal(attFail.reason, 'DEVICE_ATTESTATION_REQUIRED');
const attOk = await mod.verifyDeviceAttestationPolicy(
  { 'x-device-attestation': 'tok-123', 'x-attestation-platform': 'apple-app-attest' },
  { required: true, verifyToken: async ({ token }) => token === 'tok-123' }
);
assert.equal(attOk.ok, true);
delete process.env.NODE_ENV;

// 2. WebAuthn / Passkey real ECDSA P-256 verification + anti-replay / anti-phishing / clone guard / tx hash binding
const guard = mod.createWebAuthnPasskeyGuard();
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const buildAssertion = (chal, opts = {}) => {
  const clientData = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge: chal,
    origin: opts.origin ?? 'https://trade.example.com',
    ...(opts.txPayloadHash !== undefined ? { txPayloadHash: opts.txPayloadHash } : {}),
  }));
  const rpHash = crypto.createHash('sha256').update(opts.rpId ?? 'trade.example.com').digest();
  const authData = Buffer.alloc(37);
  rpHash.copy(authData, 0);
  authData[32] = opts.flags ?? 0x05;
  authData.writeUInt32BE(opts.signCount ?? 2, 33);
  const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]);
  const sig = crypto.sign('sha256', signed, privateKey);
  return {
    clientDataJSON: clientData.toString('base64url'),
    authenticatorData: authData.toString('base64url'),
    signature: sig.toString('base64url'),
    publicKeyPem: pubPem,
    expectedOrigin: 'https://trade.example.com',
    expectedRpId: 'trade.example.com',
  };
};

const c1 = guard.issueChallenge({ userId: 'u1', purpose: 'withdraw', txPayloadHash: 'tx-abc' });
const okAssert = guard.verifyAssertion({
  challengeId: c1.challengeId,
  ...buildAssertion(c1.challenge, { txPayloadHash: 'tx-abc', signCount: 5 }),
  expectedSignCount: 4,
  expectedTxPayloadHash: 'tx-abc',
});
assert.equal(okAssert.ok, true);
assert.equal(okAssert.nextSignCount, 5);
assert.equal(guard.verifyAssertion({ challengeId: c1.challengeId, ...buildAssertion(c1.challenge, { txPayloadHash: 'tx-abc', signCount: 6 }) }).reason, 'WEBAUTHN_CHALLENGE_EXPIRED_OR_REPLAYED');
const c2 = guard.issueChallenge({ userId: 'u1' });
assert.equal(guard.verifyAssertion({ challengeId: c2.challengeId, ...buildAssertion(c2.challenge, { origin: 'https://evil.example.com' }) }).reason, 'WEBAUTHN_ORIGIN_MISMATCH');
const c3 = guard.issueChallenge({ userId: 'u1' });
assert.equal(guard.verifyAssertion({ challengeId: c3.challengeId, ...buildAssertion(c3.challenge, { signCount: 3 }), expectedSignCount: 5 }).reason, 'WEBAUTHN_CLONED_AUTHENTICATOR_SIGNCOUNT');
const c4 = guard.issueChallenge({ userId: 'u1' });
assert.equal(guard.verifyAssertion({ challengeId: c4.challengeId, ...buildAssertion(c4.challenge, { flags: 0x01 }) }).reason, 'WEBAUTHN_USER_NOT_VERIFIED');
const c5 = guard.issueChallenge({ userId: 'u1', txPayloadHash: 'tx-real' });
assert.equal(guard.verifyAssertion({ challengeId: c5.challengeId, ...buildAssertion(c5.challenge, { txPayloadHash: 'tx-tampered' }) }).reason, 'WEBAUTHN_TX_HASH_MISMATCH');

// 3. RFC 9449 DPoP proof verification (ES256 ieee-p1363) + replay / url / thumbprint checks
const dpop = mod.createDpopVerifier();
const dpopPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pubJwk = dpopPair.publicKey.export({ format: 'jwk' });
const jkt = mod.computeJwkThumbprint(pubJwk);
const makeDpop = (overrides = {}) => {
  const h = Buffer.from(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: pubJwk.kty, crv: pubJwk.crv, x: pubJwk.x, y: pubJwk.y } })).toString('base64url');
  const p = Buffer.from(JSON.stringify({
    jti: crypto.randomUUID(),
    htm: 'POST',
    htu: 'https://trade.example.com/api/orders',
    iat: Math.floor(Date.now() / 1000),
    ...overrides,
  })).toString('base64url');
  const sig = crypto.sign('sha256', Buffer.from(h + '.' + p), { key: dpopPair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return h + '.' + p + '.' + sig;
};

const goodProof = makeDpop({ jti: 'jti-once-1' });
assert.equal(dpop.verifyDpopProof({ proofJwt: goodProof, method: 'POST', url: 'https://trade.example.com/api/orders', expectedThumbprint: jkt }).ok, true);
assert.equal(dpop.verifyDpopProof({ proofJwt: goodProof, method: 'POST', url: 'https://trade.example.com/api/orders', expectedThumbprint: jkt }).reason, 'DPOP_JTI_REPLAYED');
assert.equal(dpop.verifyDpopProof({ proofJwt: makeDpop(), method: 'GET', url: 'https://trade.example.com/api/orders', expectedThumbprint: jkt }).reason, 'DPOP_METHOD_MISMATCH');
assert.equal(dpop.verifyDpopProof({ proofJwt: makeDpop(), method: 'POST', url: 'https://trade.example.com/api/orders', expectedThumbprint: 'wrong-jkt' }).reason, 'DPOP_THUMBPRINT_MISMATCH');
console.log('ALL_HW_CRYPTO_OK');
`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', runnerScript], { encoding: 'utf8' });
    expect(out.trim()).toBe('ALL_HW_CRYPTO_OK');
  });
});
