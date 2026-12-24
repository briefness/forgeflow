/**
 * Zero-dependency Hardware Cryptography Runtime Generators (`src/core/profiles/hardware-crypto-template.ts`).
 * Emitted strictly for `elevated` and `financial_strict` projects only.
 */
import type { HardwareCryptoPolicy } from './hardware-crypto-policy.js';

export function buildHardwareCryptoServerModule(policy: HardwareCryptoPolicy): string {
  const requireKms = policy.requireHardwareKmsInProd ? 'true' : 'false';
  const requireAttest = policy.enableDeviceAttestation ? 'true' : 'false';
  const txStepUp = policy.enableTxStepUp ? 'true' : 'false';

  return `import crypto from 'node:crypto';

export const HARDWARE_CRYPTO_POLICY = Object.freeze({
  tier: ${JSON.stringify(policy.tier)}, requireHardwareKmsInProd: ${requireKms},
  enableTxStepUp: ${txStepUp}, enableDeviceAttestation: ${requireAttest},
  capabilities: Object.freeze(${JSON.stringify(policy.capabilities)}),
});

const DEV_KMS_FALLBACK = 'ff-local-dev-kms-kek-override-in-production';
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (str) => Buffer.from(String(str ?? ''), 'base64url');

/** Overwrites sensitive Buffer / TypedArray bytes in place. */
export function zeroizeBuffer(buf) {
  if (buf && typeof buf.fill === 'function') buf.fill(0);
}

function lruSet(map, key, val, maxEntries, onEvict) {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    const oldestVal = map.get(oldestKey);
    map.delete(oldestKey);
    if (onEvict) onEvict(oldestVal);
  }
  map.set(key, val);
}

function createLocalSoftwareKekAdapter(masterSecret) {
  const kek = crypto.createHash('sha256').update(String(masterSecret), 'utf8').digest();
  return {
    async wrapKey(rawDek) {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
      const ct = Buffer.concat([cipher.update(rawDek), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
    },
    async unwrapKey(wrappedB64) {
      const raw = fromB64u(wrappedB64);
      if (raw.length <= 28) throw new Error('KMS_UNWRAP_FAILED: truncated wrapped DEK');
      const decipher = crypto.createDecipheriv('aes-256-gcm', kek, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    },
    destroy() { zeroizeBuffer(kek); },
  };
}

/**
 * Pluggable KMS / HSM Envelope Encryption Provider ('local-dev' | 'aws-kms' | 'aliyun-kms' | 'vault-transit' | 'pkcs11-hsm').
 * Uses a bounded LRU DEK cache so hot paths run local CPU AES-NI / ARMv8 Crypto AES-256-GCM.
 */
export function createKmsEnvelopeProvider(options = {}) {
  const driver = String(options.driver ?? process.env.KMS_DRIVER ?? 'local-dev').trim().toLowerCase();
  const keyId = String(options.keyId ?? process.env.KMS_KEY_ID ?? 'primary-kek-v1').trim();
  const isProd = process.env.NODE_ENV === 'production';
  const requireHwInProd = Boolean(options.requireHardwareKmsInProd ?? HARDWARE_CRYPTO_POLICY.requireHardwareKmsInProd);
  if (isProd && driver === 'local-dev' && (requireHwInProd || process.env.ALLOW_SOFTWARE_KMS_IN_PROD !== 'true')) {
    throw new Error('HARDWARE_KMS_REQUIRED_IN_PROD: configure aws-kms / aliyun-kms / vault-transit / pkcs11-hsm in production');
  }
  if (driver !== 'local-dev' && !options.kmsAdapter) {
    throw new Error(\`KMS_ADAPTER_MISSING: driver "\${driver}" requires a real kmsAdapter implementation (wrapKey/unwrapKey)\`);
  }
  const adapter = options.kmsAdapter ?? createLocalSoftwareKekAdapter(options.localSecret ?? process.env.KMS_LOCAL_SECRET ?? DEV_KMS_FALLBACK);
  const dekTtlMs = Math.max(5_000, Number(options.dekTtlMs ?? 5 * 60_000) || 300_000);
  const maxEntries = Math.max(1, Number(options.maxCacheEntries ?? 64) || 64);
  const dekCache = new Map();
  let activeDek = null;
  const evictEntry = (entry) => { if (entry?.dek) zeroizeBuffer(entry.dek); };

  async function getActiveDek() {
    const now = Date.now();
    if (activeDek && activeDek.expiresAt > now) return activeDek;
    const rawDek = crypto.randomBytes(32), wrapped = await adapter.wrapKey(rawDek);
    const entry = { dek: Buffer.from(rawDek), wrapped, expiresAt: now + dekTtlMs };
    zeroizeBuffer(rawDek);
    activeDek = entry;
    lruSet(dekCache, wrapped, entry, maxEntries, evictEntry);
    return entry;
  }

  async function resolveDek(wrapped) {
    const now = Date.now(), cached = dekCache.get(wrapped);
    if (cached && cached.expiresAt > now) return cached.dek;
    if (cached) { dekCache.delete(wrapped); evictEntry(cached); }
    const unwrapped = Buffer.from(await adapter.unwrapKey(wrapped));
    if (unwrapped.length !== 32) { zeroizeBuffer(unwrapped); throw new Error('KMS_UNWRAP_FAILED: invalid DEK length'); }
    lruSet(dekCache, wrapped, { dek: unwrapped, wrapped, expiresAt: now + dekTtlMs }, maxEntries, evictEntry);
    return unwrapped;
  }

  async function encryptEnvelope(plaintext, aad = '') {
    const entry = await getActiveDek(), iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', entry.dek, iv);
    if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return \`kms:v1:\${driver}:\${keyId}:\${entry.wrapped}:\${b64u(iv)}:\${b64u(cipher.getAuthTag())}:\${b64u(ct)}\`;
  }

  async function decryptEnvelope(envelope, aad = '') {
    const parts = String(envelope ?? '').split(':');
    if (parts.length !== 8 || parts[0] !== 'kms' || parts[1] !== 'v1') throw new Error('KMS_DECRYPT_FAILED: invalid envelope format');
    const dek = await resolveDek(parts[4]), decipher = crypto.createDecipheriv('aes-256-gcm', dek, fromB64u(parts[5]));
    if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
    decipher.setAuthTag(fromB64u(parts[6]));
    return Buffer.concat([decipher.update(fromB64u(parts[7])), decipher.final()]).toString('utf8');
  }

  function destroy() {
    for (const entry of dekCache.values()) evictEntry(entry);
    dekCache.clear();
    activeDek = null;
    if (typeof adapter.destroy === 'function') adapter.destroy();
  }
  return { driver, keyId, encryptEnvelope, decryptEnvelope, destroy };
}

/** Zero-dependency WebAuthn / Passkey assertion verifier (real crypto.verify + anti-phishing + clone guard). */
export function createWebAuthnPasskeyGuard(options = {}) {
  const maxEntries = Math.max(16, Number(options.maxChallenges ?? 2048) || 2048);
  const ttlMs = Math.max(10_000, Number(options.challengeTtlMs ?? 120_000) || 120_000);
  const challenges = new Map();

  function issueChallenge({ userId, purpose = 'login', txPayloadHash = '' }) {
    const challengeId = crypto.randomUUID(), challenge = b64u(crypto.randomBytes(32));
    const rec = { userId: String(userId ?? ''), purpose: String(purpose), txPayloadHash: String(txPayloadHash ?? ''), challenge, expiresAt: Date.now() + ttlMs };
    lruSet(challenges, challengeId, rec, maxEntries);
    return { challengeId, challenge, purpose: rec.purpose, expiresAt: rec.expiresAt };
  }

  function verifyAssertion(input) {
    const rec = challenges.get(input?.challengeId);
    challenges.delete(input?.challengeId);
    if (!rec || rec.expiresAt < Date.now()) return { ok: false, reason: 'WEBAUTHN_CHALLENGE_EXPIRED_OR_REPLAYED' };
    const clientDataBuf = Buffer.isBuffer(input.clientDataJSON) ? input.clientDataJSON : fromB64u(input.clientDataJSON);
    let clientData;
    try { clientData = JSON.parse(clientDataBuf.toString('utf8')); } catch { return { ok: false, reason: 'WEBAUTHN_INVALID_CLIENT_DATA' }; }
    if (clientData.type !== 'webauthn.get') return { ok: false, reason: 'WEBAUTHN_INVALID_TYPE' };
    const gotChal = Buffer.from(String(clientData.challenge ?? ''), 'utf8'), expChal = Buffer.from(rec.challenge, 'utf8');
    if (gotChal.length !== expChal.length || !crypto.timingSafeEqual(gotChal, expChal)) return { ok: false, reason: 'WEBAUTHN_CHALLENGE_MISMATCH' };
    if (input.expectedOrigin && clientData.origin !== input.expectedOrigin) return { ok: false, reason: 'WEBAUTHN_ORIGIN_MISMATCH' };
    const requiredTxHash = input.expectedTxPayloadHash || rec.txPayloadHash;
    if (requiredTxHash && clientData.txPayloadHash !== requiredTxHash) return { ok: false, reason: 'WEBAUTHN_TX_HASH_MISMATCH' };
    const authDataBuf = Buffer.isBuffer(input.authenticatorData) ? input.authenticatorData : fromB64u(input.authenticatorData);
    if (authDataBuf.length < 37) return { ok: false, reason: 'WEBAUTHN_AUTHDATA_TRUNCATED' };
    const expectedRpHash = crypto.createHash('sha256').update(String(input.expectedRpId ?? ''), 'utf8').digest();
    if (!crypto.timingSafeEqual(authDataBuf.subarray(0, 32), expectedRpHash)) return { ok: false, reason: 'WEBAUTHN_RPID_MISMATCH' };
    const flags = authDataBuf[32];
    if ((flags & 0x01) === 0) return { ok: false, reason: 'WEBAUTHN_USER_NOT_PRESENT' };
    if ((input.requireUserVerification ?? true) && (flags & 0x04) === 0) return { ok: false, reason: 'WEBAUTHN_USER_NOT_VERIFIED' };
    const signCount = authDataBuf.readUInt32BE(33), prevCount = Number(input.expectedSignCount ?? 0);
    if ((signCount > 0 || prevCount > 0) && signCount <= prevCount) return { ok: false, reason: 'WEBAUTHN_CLONED_AUTHENTICATOR_SIGNCOUNT' };
    const signedData = Buffer.concat([authDataBuf, crypto.createHash('sha256').update(clientDataBuf).digest()]);
    const sigBuf = Buffer.isBuffer(input.signature) ? input.signature : fromB64u(input.signature);
    const keyObj = crypto.createPublicKey(input.publicKeyPem);
    const verified = keyObj.asymmetricKeyType === 'ed25519' ? crypto.verify(null, signedData, keyObj, sigBuf) : crypto.verify('sha256', signedData, keyObj, sigBuf);
    return verified ? { ok: true, userId: rec.userId, purpose: rec.purpose, nextSignCount: signCount } : { ok: false, reason: 'WEBAUTHN_SIGNATURE_INVALID' };
  }
  return { issueChallenge, verifyAssertion };
}

/** Computes RFC 7638 JWK thumbprint (base64url SHA-256). */
export function computeJwkThumbprint(jwk) {
  let canonical;
  if (jwk?.kty === 'EC') canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  else if (jwk?.kty === 'OKP') canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  else throw new Error('DPOP_UNSUPPORTED_JWK_KTY');
  return b64u(crypto.createHash('sha256').update(canonical, 'utf8').digest());
}

/** RFC 9449 DPoP sender-constrained proof verifier binding tokens to non-extractable device keys. */
export function createDpopVerifier(options = {}) {
  const maxAgeSec = Math.max(5, Number(options.maxAgeSec ?? 60) || 60);
  const maxEntries = Math.max(64, Number(options.maxJtiEntries ?? 4096) || 4096);
  const seenJtis = new Map();

  function verifyDpopProof({ proofJwt, method, url, expectedThumbprint }) {
    const parts = String(proofJwt ?? '').split('.');
    if (parts.length !== 3) return { ok: false, reason: 'DPOP_INVALID_JWT' };
    let header, payload;
    try {
      header = JSON.parse(fromB64u(parts[0]).toString('utf8'));
      payload = JSON.parse(fromB64u(parts[1]).toString('utf8'));
    } catch { return { ok: false, reason: 'DPOP_MALFORMED_JSON' }; }
    if (header.typ !== 'dpop+jwt') return { ok: false, reason: 'DPOP_INVALID_TYP' };
    if (header.alg !== 'ES256' && header.alg !== 'EdDSA') return { ok: false, reason: 'DPOP_UNSUPPORTED_ALG' };
    if (!header.jwk || header.jwk.d) return { ok: false, reason: 'DPOP_INVALID_PUBLIC_JWK' };
    let jkt, keyObj;
    try {
      jkt = computeJwkThumbprint(header.jwk);
      keyObj = crypto.createPublicKey({ key: header.jwk, format: 'jwk' });
    } catch { return { ok: false, reason: 'DPOP_JWK_IMPORT_FAILED' }; }
    if (expectedThumbprint) {
      const a = Buffer.from(jkt, 'utf8'), b = Buffer.from(String(expectedThumbprint), 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'DPOP_THUMBPRINT_MISMATCH' };
    }
    if (String(payload.htm ?? '').toUpperCase() !== String(method ?? '').toUpperCase()) return { ok: false, reason: 'DPOP_METHOD_MISMATCH' };
    const cleanUrl = (u) => String(u ?? '').split('#')[0].split('?')[0];
    if (cleanUrl(payload.htu) !== cleanUrl(url)) return { ok: false, reason: 'DPOP_URL_MISMATCH' };
    const nowSec = Math.floor(Date.now() / 1000), iat = Number(payload.iat);
    if (!Number.isFinite(iat) || Math.abs(nowSec - iat) > maxAgeSec) return { ok: false, reason: 'DPOP_IAT_OUT_OF_WINDOW' };
    const jti = String(payload.jti ?? '').trim();
    if (!jti || jti.length > 160) return { ok: false, reason: 'DPOP_MISSING_JTI' };
    const prevExp = seenJtis.get(jti);
    if (prevExp && prevExp > nowSec) return { ok: false, reason: 'DPOP_JTI_REPLAYED' };
    lruSet(seenJtis, jti, nowSec + maxAgeSec, maxEntries);
    const signingInput = Buffer.from(\`\${parts[0]}.\${parts[1]}\`, 'utf8'), sigBuf = fromB64u(parts[2]);
    const valid = header.alg === 'EdDSA'
      ? crypto.verify(null, signingInput, keyObj, sigBuf)
      : crypto.verify('sha256', signingInput, { key: keyObj, dsaEncoding: 'ieee-p1363' }, sigBuf);
    return valid ? { ok: true, jkt, jti } : { ok: false, reason: 'DPOP_SIGNATURE_INVALID' };
  }
  return { verifyDpopProof };
}

/** Verifies Apple App Attest / Android Play Integrity / TEE remote attestation headers (fail-closed in prod). */
export async function verifyDeviceAttestationPolicy(headers = {}, options = {}) {
  const required = Boolean(options.required ?? HARDWARE_CRYPTO_POLICY.enableDeviceAttestation);
  const isProd = process.env.NODE_ENV === 'production';
  const get = (k) => { const found = Object.entries(headers).find(([hk]) => hk.toLowerCase() === k); return found ? String(found[1] ?? '').trim() : ''; };
  const token = get('x-device-attestation'), platform = get('x-attestation-platform') || 'unknown';
  if (!token) return required && isProd ? { ok: false, platform, reason: 'DEVICE_ATTESTATION_REQUIRED' } : { ok: true, platform, skipped: true };
  if (typeof options.verifyToken !== 'function') return isProd ? { ok: false, platform, reason: 'DEVICE_ATTESTATION_VERIFIER_MISSING' } : { ok: true, platform, skipped: true };
  return (await options.verifyToken({ token, platform })) ? { ok: true, platform } : { ok: false, platform, reason: 'DEVICE_ATTESTATION_INVALID' };
}
${policy.tier === 'financial_strict' ? `
/** Financial velocity limit & maker-checker dual-approval guard (financial_strict tier only). */
export function createFinancialVelocityAndApprovalGuard(options = {}) {
  const maxSingleMinor = Math.max(1, Number(options.maxSingleMinor ?? 1_000_000));
  const dailyLimitMinor = Math.max(maxSingleMinor, Number(options.dailyLimitMinor ?? 5_000_000));
  const requireDualApprovalAboveMinor = Math.max(0, Number(options.requireDualApprovalAboveMinor ?? 500_000));
  const windowMs = 24 * 60 * 60 * 1000, maxAccounts = Math.max(64, Number(options.maxAccounts ?? 4096));
  const history = new Map();
  function evaluate({ accountId, amountMinor, requesterId, approverId = null, nowMs = Date.now() }) {
    const amt = Number(amountMinor);
    if (!Number.isSafeInteger(amt) || amt <= 0) return { ok: false, reason: 'INVALID_AMOUNT_MINOR' };
    if (amt > maxSingleMinor) return { ok: false, reason: 'SINGLE_TX_LIMIT_EXCEEDED' };
    const acct = String(accountId ?? '').trim();
    if (!acct) return { ok: false, reason: 'MISSING_ACCOUNT_ID' };
    const entries = (history.get(acct) || []).filter((e) => nowMs - e.ts < windowMs);
    const spent24h = entries.reduce((sum, e) => sum + e.amt, 0);
    if (spent24h + amt > dailyLimitMinor) return { ok: false, reason: 'DAILY_VELOCITY_LIMIT_EXCEEDED' };
    if (amt >= requireDualApprovalAboveMinor) {
      const reqUser = String(requesterId ?? '').trim(), appUser = String(approverId ?? '').trim();
      if (!appUser) return { ok: false, reason: 'MAKER_CHECKER_REQUIRED' };
      if (!reqUser || reqUser === appUser) return { ok: false, reason: 'SELF_APPROVAL_FORBIDDEN' };
    }
    entries.push({ ts: nowMs, amt });
    lruSet(history, acct, entries, maxAccounts);
    return { ok: true, spent24hMinor: spent24h + amt, remainingDailyMinor: dailyLimitMinor - (spent24h + amt) };
  }
  return { evaluate };
}
` : ''}`;
}

export function buildBrowserHardwareAuthModule(): string {
  return `/**
 * Browser Non-Extractable Device Key (Web Crypto + IndexedDB) & Passkey / DPoP Client.
 * Private keys are generated with extractable: false so JS/XSS cannot export raw key material.
 */
const DB_NAME = 'ff_hardware_auth_v1';
const STORE_NAME = 'keys';
const KEY_ID = 'device-dpop-p256';
let memoryPair = null;

function b64urlEncode(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
}

function openKeyDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function loadStoredPair() {
  const db = await openKeyDb();
  if (!db) return memoryPair;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function saveStoredPair(pair) {
  memoryPair = pair;
  const db = await openKeyDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(pair, KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

/** Returns a persistent non-extractable ECDSA P-256 CryptoKeyPair + public JWK. */
export async function getOrCreateDeviceKeyPair() {
  const existing = await loadStoredPair();
  if (existing?.privateKey && existing?.publicJwk) return existing;
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const record = { privateKey: pair.privateKey, publicKey: pair.publicKey, publicJwk };
  await saveStoredPair(record);
  return record;
}

/** Computes RFC 7638 thumbprint matching the server DPoP verifier. */
export async function computeJwkThumbprint(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return b64urlEncode(digest);
}

/** Builds a fresh signed RFC 9449 DPoP proof JWT bound to this browser's non-extractable key. */
export async function createDpopProof(method, url) {
  const { privateKey, publicJwk } = await getOrCreateDeviceKeyPair();
  const enc = new TextEncoder();
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y } })));
  const cleanUrl = String(url).split('#')[0].split('?')[0];
  const payload = b64urlEncode(enc.encode(JSON.stringify({
    jti: crypto.randomUUID(),
    htm: String(method).toUpperCase(),
    htu: cleanUrl,
    iat: Math.floor(Date.now() / 1000),
  })));
  const signingInput = \`\${header}.\${payload}\`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(signingInput));
  return \`\${signingInput}.\${b64urlEncode(sig)}\`;
}

export const isPasskeySupported = () =>
  typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined' && Boolean(navigator?.credentials?.get);

/** Requests a hardware-backed Passkey / WebAuthn assertion (Touch ID / Windows Hello / Security Key). */
export async function signPasskeyChallenge(publicKeyRequestOptions) {
  if (!isPasskeySupported()) throw new Error('PASSKEY_UNSUPPORTED_BROWSER');
  return navigator.credentials.get({ publicKey: publicKeyRequestOptions });
}
`;
}
