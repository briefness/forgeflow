/**
 * Self-contained, zero-dependency Data-Tier Ultimate Security module generator.
 * Emits `data-security.mjs` covering:
 *  1) DB file 0600 permissions + SQLite secure_delete / trusted_schema=OFF
 *  2) Field-level AES-256-GCM encryption + key rotation + HMAC blind index
 *  3) Opaque session token SHA-256 hashing + dual-dimension exponential brute-force lockout
 *  4) Tamper-evident SHA-256 hash-chained audit ledger
 *  5) Deep JSON bomb / key-count / null-byte / prototype-pollution sanitizer
 *  6) Slowloris socket timeouts + outbound anti-SSRF fetch + upload magic-bytes validator
 */
export function buildDataTierSecurityModule(): string {
  return `import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const POISON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEV_FALLBACK_KEY = 'ff-local-dev-only-override-in-production-env';
const MAGIC_SIGNATURES = Object.freeze({
  'image/png': (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  'image/jpeg': (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b.length >= 6 && (b.subarray(0, 6).toString('ascii') === 'GIF87a' || b.subarray(0, 6).toString('ascii') === 'GIF89a'),
  'image/webp': (b) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP',
  'application/pdf': (b) => b.length >= 5 && b.subarray(0, 5).toString('ascii') === '%PDF-',
});
const POLYGLOT_RE = /<(?:script|iframe|svg)\\b|<\\?php|<!doctype\\s+html/i;

function safeChmod(target, mode) {
  try {
    if (fs.existsSync(target)) fs.chmodSync(target, mode);
  } catch (err) {
    if (process.env.NODE_ENV === 'development') console.warn('[data-security:chmod]', err);
  }
}

/** Hardens SQLite runtime pragmas and locks DB/WAL/SHM file permissions to owner-only (0600). */
export function lockDatabaseFilePermissions(dbPath, db) {
  if (db?.exec) {
    db.exec('PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;');
  }
  if (!dbPath || dbPath === ':memory:') return;
  const dir = path.dirname(dbPath);
  if (path.basename(dir) === 'data') safeChmod(dir, 0o700);
  for (const candidate of [dbPath, \`\${dbPath}-wal\`, \`\${dbPath}-shm\`]) safeChmod(candidate, 0o600);
}

const deriveKey32 = (raw) =>
  Buffer.isBuffer(raw) && raw.length === 32 ? raw : crypto.createHash('sha256').update(String(raw), 'utf8').digest();

/** Creates an AES-256-GCM field cipher with multi-version key rotation and HMAC blind indexing. */
export function createFieldCipher(options = {}) {
  const isProd = process.env.NODE_ENV === 'production';
  const rawRing = options.keyring && typeof options.keyring === 'object' ? options.keyring : null;
  const envMaster = options.masterSecret ?? process.env.DATA_ENCRYPTION_KEY ?? '';
  if (isProd && !rawRing && !String(envMaster).trim()) {
    throw new Error('MISSING_DATA_ENCRYPTION_KEY: DATA_ENCRYPTION_KEY or keyring is required in production');
  }
  const activeKid = String(options.activeKid ?? (rawRing ? Object.keys(rawRing)[0] : 'k1') ?? 'k1');
  const keyMap = new Map();
  if (rawRing) {
    for (const [kid, secret] of Object.entries(rawRing)) keyMap.set(kid, deriveKey32(secret));
  } else {
    keyMap.set(activeKid, deriveKey32(String(envMaster).trim() || DEV_FALLBACK_KEY));
  }
  const activeKey = keyMap.get(activeKid);
  if (!activeKey) throw new Error(\`UNKNOWN_ACTIVE_KID: \${activeKid}\`);
  const blindKey = deriveKey32(options.blindIndexSecret ?? \`blind:\${activeKey.toString('hex')}\`);

  function encryptField(plaintext, aad = '') {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', activeKey, iv);
    if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return \`enc:v1:\${activeKid}:\${iv.toString('base64url')}:\${cipher.getAuthTag().toString('base64url')}:\${ct.toString('base64url')}\`;
  }

  function decryptField(envelope, aad = '') {
    const parts = String(envelope ?? '').split(':');
    if (parts.length !== 6 || parts[0] !== 'enc' || parts[1] !== 'v1') throw new Error('FIELD_DECRYPT_FAILED: invalid envelope');
    const key = keyMap.get(parts[2]);
    if (!key) throw new Error(\`FIELD_DECRYPT_FAILED: unknown kid \${parts[2]}\`);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[3], 'base64url'));
      if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
      decipher.setAuthTag(Buffer.from(parts[4], 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(parts[5], 'base64url')), decipher.final()]).toString('utf8');
    } catch (err) {
      throw new Error(\`FIELD_DECRYPT_FAILED: \${err instanceof Error ? err.message : 'tag mismatch'}\`);
    }
  }

  const rotateField = (envelope, aad = '') => encryptField(decryptField(envelope, aad), aad);
  const computeBlindIndex = (value, domain = 'default') =>
    crypto.createHmac('sha256', blindKey).update(\`\${domain}:\${String(value ?? '').trim().toLowerCase()}\`).digest('hex').slice(0, 32);

  return { encryptField, decryptField, rotateField, computeBlindIndex, activeKid };
}

/** Computes a SHA-256 hex digest for storing opaque session tokens safely at rest. */
export const hashOpaqueToken = (rawToken) => crypto.createHash('sha256').update(String(rawToken ?? ''), 'utf8').digest('hex');

/** Generates a CSPRNG opaque token pair: return rawToken to client, persist only tokenHash in DB. */
export function generateOpaqueSessionToken() {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: hashOpaqueToken(rawToken) };
}

/** Constant-time verification of a raw session token against its persisted SHA-256 hash. */
export function verifyOpaqueTokenHash(rawToken, storedHash) {
  const a = Buffer.from(hashOpaqueToken(rawToken), 'utf8');
  const b = Buffer.from(String(storedHash ?? '').trim().toLowerCase(), 'utf8');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/** Dual-dimension (account + IP) bounded exponential brute-force lockout guard. */
export function createAuthBruteForceGuard({ maxFailures = 5, baseLockMs = 30_000, maxLockMs = 15 * 60_000, maxEntries = 4096 } = {}) {
  const accounts = new Map();
  const ips = new Map();
  const norm = (v) => String(v ?? '').trim().toLowerCase().slice(0, 160);
  const touch = (map, key, val) => {
    if (map.has(key)) map.delete(key);
    else if (map.size >= maxEntries) map.delete(map.keys().next().value);
    map.set(key, val);
  };
  const bump = (map, rawKey, now) => {
    const key = norm(rawKey);
    if (!key) return;
    const prev = map.get(key) ?? { count: 0, lockedUntil: 0 };
    const count = prev.count + 1;
    const lockMs = count >= maxFailures ? Math.min(maxLockMs, baseLockMs * 2 ** (count - maxFailures)) : 0;
    touch(map, key, { count, lockedUntil: lockMs > 0 ? now + lockMs : 0 });
  };
  function checkAllowed(accountKey, ipKey) {
    const now = Date.now();
    const until = Math.max(accounts.get(norm(accountKey))?.lockedUntil ?? 0, ips.get(norm(ipKey))?.lockedUntil ?? 0);
    return until > now ? { allowed: false, retryAfterSec: Math.ceil((until - now) / 1000) } : { allowed: true, retryAfterSec: 0 };
  }
  function recordFailure(accountKey, ipKey) {
    const now = Date.now();
    bump(accounts, accountKey, now);
    bump(ips, ipKey, now);
  }
  const recordSuccess = (accountKey) => { accounts.delete(norm(accountKey)); };
  return { checkAllowed, recordFailure, recordSuccess };
}

const computeAuditEntryHash = (r) =>
  crypto.createHash('sha256').update(\`\${r.seq}|\${r.prevHash}|\${r.id}|\${r.itemId ?? ''}|\${r.actor}|\${r.action}|\${r.createdAt}\`).digest('hex');

/** Ensures the tamper-evident hash-chained audit_logs table and index exist. */
export function ensureAuditChainSchema(db) {
  db.exec(\`CREATE TABLE IF NOT EXISTS audit_logs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    item_id TEXT,
    actor TEXT NOT NULL DEFAULT 'system',
    action TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    entry_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_logs_item_created ON audit_logs (item_id, created_at DESC);\`);
}

/** Appends a SHA-256 hash-chained audit entry linked to the previous sequence row. */
export function appendChainedAuditLog(db, { id = crypto.randomUUID(), itemId = null, actor = 'system', action, createdAt = new Date().toISOString() }) {
  const last = db.prepare('SELECT seq, entry_hash FROM audit_logs ORDER BY seq DESC LIMIT 1').get();
  const seq = Number(last?.seq ?? 0) + 1;
  const prevHash = last?.entry_hash ?? 'GENESIS';
  const entryHash = computeAuditEntryHash({ seq, prevHash, id, itemId, actor, action, createdAt });
  db.prepare('INSERT INTO audit_logs (seq, id, item_id, actor, action, prev_hash, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(seq, id, itemId, actor, action, prevHash, entryHash, createdAt);
  return { seq, prevHash, entryHash };
}

/** Verifies audit ledger cryptographic hash-chain integrity against row modification or deletion. */
export function verifyAuditChain(db, { limit = 0 } = {}) {
  let prevSeq = null;
  let prevHash = 'GENESIS';
  let checked = 0;
  let cursorSeq = 0;
  const pageSize = limit > 0 ? Math.min(limit, 500) : 500;
  const tailStmt = limit > 0
    ? db.prepare('SELECT seq, id, item_id, actor, action, prev_hash, entry_hash, created_at FROM (SELECT seq, id, item_id, actor, action, prev_hash, entry_hash, created_at FROM audit_logs ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC')
    : null;
  const pageStmt = tailStmt
    ? null
    : db.prepare('SELECT seq, id, item_id, actor, action, prev_hash, entry_hash, created_at FROM audit_logs WHERE seq > ? ORDER BY seq ASC LIMIT ?');
  const tailRows = tailStmt ? tailStmt.all(limit) : null;
  for (;;) {
    const rows = tailRows ?? pageStmt.all(cursorSeq, pageSize);
    if (!rows.length) break;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const seq = Number(r.seq);
      cursorSeq = seq;
      checked++;
      if (checked === 1 && limit <= 0 && (seq !== 1 || r.prev_hash !== 'GENESIS')) {
        return { valid: false, checked, brokenAtSeq: seq, reason: 'GENESIS_BROKEN' };
      }
      if (prevSeq !== null && (seq !== prevSeq + 1 || r.prev_hash !== prevHash)) {
        return { valid: false, checked, brokenAtSeq: seq, reason: seq !== prevSeq + 1 ? 'CHAIN_GAP_DETECTED' : 'PREV_HASH_MISMATCH' };
      }
      if (checked === 1 && seq === 1 && r.prev_hash !== 'GENESIS') {
        return { valid: false, checked: 1, brokenAtSeq: seq, reason: 'GENESIS_BROKEN' };
      }
      const expected = computeAuditEntryHash({ seq, prevHash: r.prev_hash, id: r.id, itemId: r.item_id, actor: r.actor, action: r.action, createdAt: r.created_at });
      if (r.entry_hash !== expected) return { valid: false, checked, brokenAtSeq: seq, reason: 'ENTRY_HASH_MISMATCH' };
      prevSeq = seq; prevHash = r.entry_hash;
    }
    if (tailRows || rows.length < pageSize) break;
  }
  return { valid: true, checked, brokenAtSeq: null };
}

function assertSafeJsonRawText(rawText, maxDepth) {
  let depth = 0, inStr = false;
  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (ch === '\\0') throw new Error('INVALID_CONTROL_CHAR: null byte rejected');
    if (inStr) {
      if (ch === '\\\\') i += 1;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') { if (++depth > maxDepth) throw new Error(\`JSON_DEPTH_EXCEEDED: nesting depth exceeds \${maxDepth}\`); }
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
  }
}

/** Parses JSON while enforcing nesting depth, total key count, null-byte rejection, and prototype-pollution stripping. */
export function parseAndSanitizeJsonBody(rawText, { maxDepth = 16, maxKeys = 512 } = {}) {
  const text = String(rawText ?? '');
  assertSafeJsonRawText(text, maxDepth);
  const parsed = JSON.parse(text || '{}');
  let keyCount = 0;
  const clean = (val) => {
    if (typeof val === 'string') {
      if (val.includes('\\0')) throw new Error('INVALID_CONTROL_CHAR: null byte rejected');
      return val;
    }
    if (Array.isArray(val)) return val.map(clean);
    if (!val || typeof val !== 'object') return val;
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k.includes('\\0')) throw new Error('INVALID_CONTROL_CHAR: null byte key rejected');
      if (POISON_KEYS.has(k)) continue;
      if (++keyCount > maxKeys) throw new Error(\`JSON_KEYS_EXCEEDED: object keys exceed \${maxKeys}\`);
      out[k] = clean(v);
    }
    return out;
  };
  return clean(parsed);
}

/** Applies Slowloris / slow-POST socket timeouts, header limits, and safe clientError(err, socket) fallback. */
export function hardenHttpServerSockets(server, { keepAliveTimeoutMs = 5_000, headersTimeoutMs = 15_000, requestTimeoutMs = 30_000, maxHeadersCount = 64, maxRequestsPerSocket = 1000 } = {}) {
  server.keepAliveTimeout = keepAliveTimeoutMs;
  server.headersTimeout = headersTimeoutMs;
  server.requestTimeout = requestTimeoutMs;
  server.maxHeadersCount = maxHeadersCount;
  server.maxRequestsPerSocket = maxRequestsPerSocket;
  if (typeof server.listenerCount === 'function' && server.listenerCount('clientError') === 0) {
    server.on('clientError', (_err, socket) => {
      if (socket && typeof socket.end === 'function' && socket.writable) {
        socket.end('HTTP/1.1 400 Bad Request\\r\\nConnection: close\\r\\n\\r\\n');
      } else if (socket && typeof socket.destroy === 'function') {
        socket.destroy();
      }
    });
  }
  return server;
}

/** Returns true if an IPv4/IPv6 literal targets loopback, private RFC1918, link-local, or cloud metadata ranges. */
export function isPrivateOrMetadataIp(rawIp) {
  const ip = String(rawIp ?? '').trim().toLowerCase().replace(/^\\[|\\]$/g, '');
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (net.isIPv4(tail)) return isPrivateOrMetadataIp(tail);
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16), lo = parseInt(hexMatch[2], 16);
      return isPrivateOrMetadataIp(\`\${(hi >> 8) & 255}.\${hi & 255}.\${(lo >> 8) & 255}.\${lo & 255}\`);
    }
    return true;
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  return ip === '::' || ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb');
}

/** Outbound HTTP fetch guard blocking private/metadata IPs, DNS rebinding, and unsafe redirects. */
export async function safeOutboundFetch(rawUrl, init = {}, { allowHttp = false, allowedHosts = null, timeoutMs = 6000 } = {}) {
  const url = new URL(String(rawUrl));
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) throw new Error('SSRF_BLOCKED: disallowed URL protocol');
  if (url.username || url.password) throw new Error('SSRF_BLOCKED: embedded credentials forbidden');
  const host = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, '');
  if (allowedHosts && !allowedHosts.includes(host)) throw new Error(\`SSRF_BLOCKED: host not in allowlist (\${host})\`);
  if (host === 'localhost' || host.endsWith('.local') || (net.isIP(host) && isPrivateOrMetadataIp(host))) {
    throw new Error(\`SSRF_BLOCKED: private or metadata target forbidden (\${host})\`);
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((r) => isPrivateOrMetadataIp(r.address))) {
    throw new Error(\`SSRF_BLOCKED: resolved address targets private/metadata network (\${host})\`);
  }
  return fetch(url.toString(), { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
}

/** Validates uploaded file magic bytes against declared MIME type and rejects HTML/PHP/script polyglots. */
export function verifyUploadMagicBytes(buffer, declaredMime) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const mime = String(declaredMime ?? '').trim().toLowerCase().split(';')[0];
  const matcher = MAGIC_SIGNATURES[mime];
  if (!matcher) return { ok: false, reason: \`UNSUPPORTED_MIME:\${mime || 'empty'}\` };
  if (!matcher(buf)) return { ok: false, reason: 'MAGIC_BYTES_MISMATCH' };
  const head = buf.subarray(0, 4096).toString('latin1');
  if (POLYGLOT_RE.test(head)) return { ok: false, reason: 'POLYGLOT_SCRIPT_DETECTED' };
  return { ok: true, mime };
}
`;
}
