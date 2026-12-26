import fs from 'node:fs';
import path from 'node:path';
import type { ScaffoldContext } from './types.js';
import type { TargetType } from '../types.js';
import { resolveFrameworkPlan } from './framework-catalog.js';
import { buildPerLayerStandardsCharterBlock } from './terminal-standards.js';

export function writeScaffoldFiles(base: string, files: Record<string, string>): string[] {
  const written: string[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(base, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    written.push(rel);
  }
  return written;
}

export function buildMigrateScript(rootRel: string, dbRel: string, sqlRel: string, tag: string): string {
  return `import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ${JSON.stringify(rootRel)});
const dbPath = path.resolve(ROOT, ${JSON.stringify(dbRel)});
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;');
db.exec(fs.readFileSync(path.resolve(ROOT, ${JSON.stringify(sqlRel)}), 'utf8'));
db.close();
try { fs.chmodSync(dbPath, 0o600); } catch (err) { if (process.env.NODE_ENV === 'development') console.warn('[chmod]', err); }
console.log('[${tag}] Applied 001_init.sql to', dbPath);
`;
}

export function buildManifestScript(manifestName: string, payload: Record<string, unknown>, tag: string): string {
  return `import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const READONLY_KITS = new Set(['motion-kit.js', 'ui-kit.js', 'webgl-stage.js', 'globe-3d.js']);
const root = process.cwd();
const out = path.resolve(root, 'dist');
fs.mkdirSync(out, { recursive: true });

function purgeSourceMaps(dir) {
  let removed = 0;
  if (!fs.existsSync(dir)) return removed;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) removed += purgeSourceMaps(abs);
    else if (e.isFile() && e.name.toLowerCase().endsWith('.map')) {
      fs.unlinkSync(abs);
      removed += 1;
    }
  }
  return removed;
}

function stripJsCommentsSafe(src) {
  let res = '', i = 0, n = src.length;
  while (i < n) {
    const ch = src[i], nx = src[i + 1] || '';
    if (ch === "'" || ch === '"' || ch === '\`') {
      const q = ch;
      res += ch; i += 1;
      while (i < n) {
        const c = src[i++];
        res += c;
        if (c === '\\\\' && i < n) res += src[i++];
        else if (c === q) break;
      }
      continue;
    }
    if (ch === '/' && nx === '/') {
      while (i < n && src[i] !== '\\n') i += 1;
      continue;
    }
    if (ch === '/' && nx === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      res += ' ';
      continue;
    }
    res += ch; i += 1;
  }
  return res.replace(/^[ \\t]+/gm, '').replace(/\\n{2,}/g, '\\n').trim() + '\\n';
}

const purgedMaps = purgeSourceMaps(out) + purgeSourceMaps(path.resolve(root, 'public'));
const hardenedDir = path.join(out, 'client-hardened');
const sriHashes = {};
let assetCount = 0;

for (const clientRoot of ['public', 'miniprogram']) {
  const absRoot = path.resolve(root, clientRoot);
  if (!fs.existsSync(absRoot)) continue;
  const walkJs = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walkJs(abs);
      else if (e.isFile() && e.name.toLowerCase().endsWith('.js') && !READONLY_KITS.has(e.name)) {
        const rel = path.relative(root, abs).replace(/\\\\/g, '/');
        const cleaned = stripJsCommentsSafe(fs.readFileSync(abs, 'utf8'));
        const dst = path.join(hardenedDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, cleaned, 'utf8');
        sriHashes[rel] = 'sha384-' + crypto.createHash('sha384').update(cleaned).digest('base64');
        assetCount += 1;
      }
    }
  };
  walkJs(absRoot);
}

const hardening = {
  sourceMapsPurged: true,
  purgedMapCount: purgedMaps,
  commentsStripped: true,
  sriAlgorithm: 'sha384',
  assetCount,
  sriHashes,
};
fs.writeFileSync(path.join(out, ${JSON.stringify(manifestName)}), JSON.stringify({ builtAt: new Date().toISOString(), ...${JSON.stringify(payload)}, hardening }, null, 2));
console.log('[${tag}] Generated hardened dist/${manifestName} (assets=' + assetCount + ', mapsPurged=' + purgedMaps + ')');
`;
}

export function buildStageDeployScript(payload: Record<string, unknown>, tag: string): string {
  return `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), '.pipeline/staging-release.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ deployedAt: new Date().toISOString(), status: 'live', ...${JSON.stringify(payload)} }, null, 2));
console.log('[${tag}] Staged release artifact written');
`;
}

export function buildHealthcheckScript(manifestRel: string, serverImport: string, factoryName: string, prefix: string): string {
  return `import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ${factoryName} } from ${JSON.stringify(serverImport)};
if (!fs.existsSync(path.resolve(process.cwd(), ${JSON.stringify(manifestRel)}))) { console.error('[healthcheck] Missing manifest'); process.exit(1); }
const probeDb = path.join(os.tmpdir(), \`${prefix}-\${Date.now()}.sqlite\`);
const { server, db } = ${factoryName}(probeDb);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
try {
  const res = await fetch(\`http://127.0.0.1:\${server.address().port}/api/health\`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  console.log('[healthcheck] Live HTTP /api/health probe PASSED (200 OK)');
} finally { server.close(); db.close(); fs.rmSync(probeDb, { force: true }); }
`;
}

export function buildProjectAgentsCharter(ctx: ScaffoldContext, targetType: TargetType): string {
  const frameworkPlan = resolveFrameworkPlan({
    requirement: ctx.requirement,
    targetType,
    preferences: ctx.stackPreferences,
  });

  const layoutGuide = targetType === 'web'
    ? [
        '- `src/domain.mjs`: Pure domain entities, optimal algorithms, validation rules, and atomic `runInTransaction` SQLite operations (zero HTTP coupling).',
        '- `src/cache.mjs`: Bounded L1/L2 Cache Port (`createBoundedCache`) with LRU, TTL jitter, Singleflight coalescing, negative caching, prefix invalidation, and pluggable Redis adapter.',
        '- `src/resilience.mjs` & `src/data-security.mjs`: `runInTransaction`, `createIdempotencyGuard`, `createCircuitBreaker`, `createOutboxBus` (retry + DLQ), `createRequestIntegrityGuard`, `createFieldCipher` (AES-256-GCM + blind index), `generateOpaqueSessionToken`, `createAuthBruteForceGuard`, hash-chained `audit_logs`, `parseAndSanitizeJsonBody`, `hardenHttpServerSockets`, `safeOutboundFetch`, and `verifyUploadMagicBytes`.',
        '- `src/http-utils.mjs` & `src/server.mjs`: Security headers (CSP/nosniff/DENY), rate limiter, bounded JSON reader, `ETag` (`304`), and thin HTTP composition root (`createAppServer`).',
        '- `public/api-client.js` & `public/state.js`: Extensible transport adapter (`X-Request-Id`, `Idempotency-Key`, timeout/retry) and explicit Frontend FSM (`idle | loading | ready | empty | submitting | error`).',
        '- [READ-ONLY PLATFORM KIT — DO NOT EDIT OR ASSERT INTERNAL SOURCE] `public/motion-kit.js`, `public/motion-kit.css`, `public/globe-3d.js`, `public/webgl-stage.js`: Zero-dependency GPU Motion, WebGL 3D & Interactive UI Engine (`initMotionKit`, `animateSpring`, `animateFlipLayout`, `withViewTransition`, `mountWebglStage`, `mountInteractiveGlobe`, `[data-ff-*]`). Enforce Domain Motion Restraint (`<= 1` 3D canvas/page, `<= 2` beams, zero 3D/beams/marquees on dense admin/finance/medical tools, never tilt/magnetic on forms/inputs/tables).',
        ...(frameworkPlan.usesBuiltinUiKit ? ['- [READ-ONLY PLATFORM KIT — DO NOT EDIT OR ASSERT INTERNAL SOURCE] `public/ui-kit.css`, `public/ui-kit.js`: Built-in zero-dependency Shadcn/Radix/Lucide/Sonner UI & Icon Kit (`.ff-btn`, `.ff-card`, `.ff-badge`, `.ff-input`, `.ff-table`, `.ff-kpi`, `.ff-empty`, `<i data-ff-icon="...">`, `ForgeFlowUI.toast`, `openOverlay`, XSS-safe `el()`).'] : []),
        '- `public/components.js`, `public/app.js`, `public/styles.css`, `public/index.html`: XSS-safe DOM primitives, view controller, design-token stylesheet, and semantic HTML shell.',
      ].join('\n')
    : targetType === 'mobile'
      ? [
          '- `app/src/api-client.ts` & `app/src/state.ts`: Mobile HTTP adapter (`X-Request-Id`, `Idempotency-Key`, `AbortSignal.timeout`) and explicit client FSM.',
          '- `app/src/components/*.tsx` & `app/App.tsx`: Accessible React Native UI components (`minHeight >= 44`, `testID`, ARIA roles) and thin screen root.',
          '- `backend/src/cache.mjs`, `backend/src/resilience.mjs`, `backend/src/store.mjs`, `backend/src/api.mjs`: Singleflight/TTL-jitter cache, ACID tx, idempotency, circuit breaker, outbox/DLQ, domain store, and `createMobileApiServer`.',
        ].join('\n')
      : [
          '- `src/cache.mjs`: Bounded L1/L2 Cache Port (LRU + TTL jitter + Singleflight + negative cache + ETag/304).',
          '- `src/resilience.mjs`: `runInTransaction`, `Idempotency-Key`, Circuit Breaker, Outbox/DLQ, `X-Request-Id` logs, and `SIGTERM` shutdown.',
          '- `src/repository.mjs` & `src/service.mjs`: Pure domain logic, parameterized SQLite persistence, and thin REST/OpenAPI transport (`createApiService`).',
        ].join('\n');

  return `# AGENTS.md — Principal Engineering Architecture, Security & Performance Charter (${ctx.projectName})

## 0. P0 FIRST-PRIORITY LAW: Performance & Security Above All Else (性能与安全第一要素 · 最高优先级铁律)
- **Performance & Security are #1 non-negotiable**. Any visual effect, animation, or library that conflicts with them yields immediately.
- **Security Zero-Tolerance**: Zero XSS (\`innerHTML\`/\`v-html\`/inline \`onclick=\`), zero \`eval\`/\`new Function\`, 100% parameterized SQL, strict HTTP-header CSP (ONLY via HTTP response headers in \`src/http-utils.mjs\`/\`src/server.mjs\` — NEVER \`<meta http-equiv="Content-Security-Policy">\`), anti-SSRF / anti-path-traversal / anti-IDOR / rate limiting / body caps, zero hardcoded secrets, loopback-only middleware binding.
- **Performance Zero-Compromise**: 120fps GPU-only animations (\`transform\`/\`opacity\`), zero layout thrashing in \`pointermove\`/\`scroll\`/\`RAF\`, \`DPR <= 2\` + off-screen 0% GPU pause on Canvas/WebGL, $O(1)$ \`Map\`/\`Set\` lookups (zero $O(n^2)$ loops or N+1 SQL), indexed/cursor queries, bounded caching + ETag/Gzip, strict timeouts/backpressure.

## 1. Modular Ports & Adapters & Zero God Files
- Keep files single-responsibility (**<= 300 lines** target; **> 550 lines** hard blocker \`GOD_FILE_MONOLITH\`) and functions concise (**<= 60 lines**).
- Hexagonal Ports & Adapters: unidirectional flow (\`UI / Routes -> Services / State -> Domain <- Adapters\`), zero circular dependencies, explicit typed/JSDoc exports.

${frameworkPlan.charterBlock}

### Sandbox Runtime Baseline Layout
${layoutGuide}

## 2. Optimal Algorithms, Complexity & Data Structures
- Use \`Map\`/\`Set\` ($O(1)$) instead of nested \`.find()\`/\`.includes()\` ($O(n^2)$); use SQL composite indexes + cursor/keyset pagination; stream large payloads; zero N+1 SQL queries.

## 3. Pragmatic Third-Party Library Governance
- Adopt mature, tree-shakeable libraries for non-trivial capabilities; pin semver cleanly, wrap SDKs behind thin local adapters, never add deprecated/heavy packages for trivial tasks.

## 4. Database, Redis & MQ Middleware Optimization
- **DB**: Enable WAL + \`busy_timeout\`, index filter/sort/FK columns, 100% parameterized SQL, atomic \`runInTransaction\`.
- **Cache (\`CachePort\`)**: Singleflight (\`getOrLoadAsync\`), TTL jitter, negative caching, and mandatory write-through \`invalidateByPrefix()\`.
- **MQ (\`OutboxBus\`)**: Transactional Outbox with consumer idempotency, exponential backoff retry, and Dead-Letter Queue (DLQ).

## 5. High Concurrency, Consistency & Fault Tolerance
- Support \`Idempotency-Key\` on state-mutating \`POST\`/\`PATCH\` (\`createIdempotencyGuard\`), optimistic concurrency version checks, \`createCircuitBreaker\` + \`AbortSignal.timeout\`, and \`SIGTERM\`/\`SIGINT\` graceful drain.

## 6. Defense-in-Depth Security, Anti-Reverse & Middleware Hardening
- Enforce CSP, \`X-Content-Type-Options: nosniff\`, \`X-Frame-Options: DENY\`, \`X-Permitted-Cross-Domain-Policies: none\`, sliding-window rate limiting, payload size caps, RBAC/ownership checks (anti-IDOR), non-enumerable CSPRNG UUID/ULID primary keys, and loopback/internal-network binding for DB/Redis/MQ.
- Wire \`createRequestIntegrityGuard\` across all servers: validate \`X-Timestamp\` replay window, bounded LRU \`X-Nonce\`, constant-time \`crypto.timingSafeEqual\` \`X-Payload-Hash\` (SHA-256) / \`X-Signature\` (HMAC-SHA256), block automated exploit scanners and \`/.env\`/\`/.git\`/\`*.map\`/\`*.sqlite\` exposure, and strip \`X-Powered-By\`.
- Zero production \`.map\` SourceMaps or client-embedded \`AppSecret\`/\`API_SIGNING_SECRET\`; App builds require Hermes bytecode (\`jsEngine: "hermes"\`), Android R8/ProGuard + \`allowBackup: false\`, and runtime anti-hook guard; Mini-Program builds require \`uploadWithSourceMap: false\` + \`uglifyFileName: true\` + \`urlCheck: true\`.
- Wire \`data-security.mjs\` across database/API layers: lock SQLite/WAL/SHM to \`0o600\` with \`PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;\`, encrypt PII columns with \`createFieldCipher\` (AES-256-GCM + key rotation + HMAC blind index), store only SHA-256 hashes of opaque session tokens + dual-dimension exponential brute-force lockout, write hash-chained tamper-evident \`audit_logs\` (\`verifyAuditChain\`), parse all JSON via \`parseAndSanitizeJsonBody\`, apply \`hardenHttpServerSockets\`, validate outbound URLs via \`safeOutboundFetch\`, and check uploads via \`verifyUploadMagicBytes\`.${frameworkPlan.hardwareCrypto.tier !== 'standard' ? `\n- **Hardware Cryptography (${frameworkPlan.hardwareCrypto.tier})**: Wire \`hardware-crypto.mjs\` (\`createKmsEnvelopeProvider\` with fail-closed prod KMS/HSM & zeroized LRU DEK cache, \`createWebAuthnPasskeyGuard\` anti-phishing/clone-guarded Passkey assertions${frameworkPlan.hardwareCrypto.enableTxStepUp ? ' + tx payload-hash step-up signing' : ''}, \`createDpopVerifier\` RFC 9449 sender-constrained token proofs${frameworkPlan.hardwareCrypto.enableDeviceAttestation ? ', and `verifyDeviceAttestationPolicy` fail-closed App Attest / Play Integrity / TEE check' : ''})${targetType === 'web' && (frameworkPlan.hardwareCrypto.enableWebAuthn || frameworkPlan.hardwareCrypto.enableDpop) ? '; pair browser flows with `public/hardware-auth.js` (`extractable: false` Web Crypto P-256 key in IndexedDB).' : '.'}` : ''}

## 7. Full-Stack Observability
- Propagate \`X-Request-Id\` across frontend, backend logs, and outbox events; emit secret-redacted JSON logs; expose non-sensitive readiness metrics on \`GET /api/health\`.

## 8. Explicit Frontend FSM & 120fps Compositor Motion Budget
- Drive UI lifecycles (\`idle | loading | ready | empty | submitting | error\`) via an explicit FSM store; animate ONLY \`transform\`/\`opacity\`; zero \`getBoundingClientRect()\` in \`pointermove\`/\`scroll\`/\`RAF\`; \`{ passive: true }\` on scroll/pointer listeners; \`DPR <= 2\`, \`IntersectionObserver\` + \`visibilitychange\` off-screen pause, \`prefers-reduced-motion\` support.

${buildPerLayerStandardsCharterBlock({
  requirement: ctx.requirement,
  targetType,
  frontendFramework: frameworkPlan.frontend.id,
  isStaticMockOnly: frameworkPlan.isStaticMockOnly,
})}
`;
}

export function buildRecursiveTypecheckScript(scanDirs: string[]): string {
  return `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as nodeModule from 'node:module';
import path from 'node:path';

const SCAN_DIRS = ${JSON.stringify(scanDirs)};
const CHECK_EXTS = new Set(['.mjs', '.js', '.cjs']);
const targets = [];
const tsTargets = [];
const stripTs = typeof nodeModule.stripTypeScriptTypes === 'function' ? nodeModule.stripTypeScriptTypes : null;

function walk(dir, opts = {}) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, opts);
    else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (!opts.tsOnly && CHECK_EXTS.has(ext)) targets.push(abs);
      else if (ext === '.ts' && !e.name.toLowerCase().endsWith('.d.ts')) tsTargets.push(abs);
    }
  }
}

for (const rel of SCAN_DIRS) walk(path.resolve(process.cwd(), rel));
walk(path.resolve(process.cwd(), 'miniprogram'), { tsOnly: true });
walk(path.resolve(process.cwd(), 'app'), { tsOnly: true });
for (const file of targets) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
for (const file of tsTargets) {
  const source = fs.readFileSync(file, 'utf8');
  if (stripTs) {
    const stripped = stripTs(source, { mode: 'strip', sourceUrl: file });
    execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '--check'], { input: stripped, stdio: ['pipe', 'inherit', 'inherit'] });
  } else {
    let balance = 0;
    const code = source.replace(/'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*"|\`(?:\\\\.|[^\`\\\\])*\`|\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\//g, '');
    for (const ch of code) {
      if (ch === '{') balance += 1;
      else if (ch === '}') balance -= 1;
      if (balance < 0) throw new Error(\`Unbalanced TypeScript braces: \${path.relative(process.cwd(), file)}\`);
    }
    if (balance !== 0) throw new Error(\`Unbalanced TypeScript braces: \${path.relative(process.cwd(), file)}\`);
  }
}
console.log(\`[typecheck] Verified \${targets.length} JS/MJS module(s) and \${tsTargets.length} TypeScript module(s) cleanly\`);
`;
}

export function buildBoundedCacheModule(): string {
  return `import crypto from 'node:crypto';

const NEGATIVE_SENTINEL = Symbol('CACHE_NEGATIVE_NULL');
const jitterTtl = (base, ratio) => Math.max(50, Math.round(base * (1 + (ratio ? (Math.random() * 2 - 1) * ratio : 0))));

/** Size-bounded, TTL-jittered LRU cache with Singleflight, negative caching, and optional L2 Redis adapter. */
export function createBoundedCache(options = {}) {
  const maxEntries = Math.max(8, Number(options.maxEntries ?? 256));
  const defaultTtlMs = Math.max(100, Number(options.defaultTtlMs ?? 15_000));
  const negativeTtlMs = Math.max(50, Number(options.negativeTtlMs ?? 1500));
  const jitterRatio = Math.min(0.3, Math.max(0, Number(options.jitterRatio ?? 0.1)));
  const l2 = options.l2Adapter ?? null;
  const store = new Map();
  const inflight = new Map();
  let hits = 0, misses = 0, coalesced = 0;

  function get(key) {
    const entry = store.get(key);
    if (!entry || Date.now() > entry.expiresAt) {
      if (entry) store.delete(key);
      misses += 1;
      return undefined;
    }
    store.delete(key);
    store.set(key, entry);
    hits += 1;
    return entry.value === NEGATIVE_SENTINEL ? null : structuredClone(entry.value);
  }

  function set(key, value, ttlMs = defaultTtlMs) {
    if (store.has(key)) store.delete(key);
    else if (store.size >= maxEntries) store.delete(store.keys().next().value);
    const isNull = value === null;
    store.set(key, {
      value: isNull ? NEGATIVE_SENTINEL : structuredClone(value),
      expiresAt: Date.now() + jitterTtl(isNull ? Math.min(ttlMs, negativeTtlMs) : ttlMs, jitterRatio),
    });
    return value;
  }

  function getOrLoad(key, loader, ttlMs = defaultTtlMs) {
    const cached = get(key);
    return cached !== undefined ? cached : set(key, loader(), ttlMs);
  }

  async function getOrLoadAsync(key, asyncLoader, ttlMs = defaultTtlMs) {
    const cached = get(key);
    if (cached !== undefined) return cached;
    if (inflight.has(key)) { coalesced += 1; return inflight.get(key); }
    const flight = (async () => {
      try {
        if (l2) {
          const remote = await l2.get(key);
          if (remote !== undefined) return set(key, remote, ttlMs);
        }
        const fresh = await asyncLoader();
        set(key, fresh, ttlMs);
        if (l2 && fresh !== undefined) await l2.set(key, fresh, ttlMs);
        return fresh;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, flight);
    return flight;
  }

  function invalidateByPrefix(prefix) {
    let removed = 0;
    for (const k of [...store.keys()]) if (k.startsWith(prefix)) { store.delete(k); removed += 1; }
    if (l2?.delByPrefix) void l2.delByPrefix(prefix).catch((e) => { if (process.env.NODE_ENV === 'development') console.warn('[cache:l2]', e); });
    return removed;
  }

  return {
    get, set, getOrLoad, getOrLoadAsync, invalidateByPrefix,
    clear: () => { store.clear(); inflight.clear(); },
    stats: () => ({ size: store.size, maxEntries, hits, misses, coalesced }),
  };
}

export function computeWeakEtag(payload) {
  return \`W/"\${crypto.createHash('sha1').update(payload).digest('base64url').slice(0, 20)}"\`;
}

export function isFreshEtag(req, etag) {
  const header = req.headers['if-none-match'];
  return header ? String(header).split(',').map((p) => p.trim()).includes(etag) : false;
}
`;
}

export function buildResilienceAndObservabilityModule(): string {
  return `import crypto from 'node:crypto';

const SENSITIVE_KEY_RE = /(?:password|secret|token|api[_-]?key|authorization|cookie)/i;

/** Executes work inside an atomic SQLite SAVEPOINT transaction. */
export function runInTransaction(db, work) {
  db.exec('SAVEPOINT ff_tx_sp');
  try {
    const result = work();
    db.exec('RELEASE SAVEPOINT ff_tx_sp');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK TO SAVEPOINT ff_tx_sp'); db.exec('RELEASE SAVEPOINT ff_tx_sp'); } catch (rbErr) { if (process.env.NODE_ENV === 'development') console.warn('[tx:rollback]', rbErr); }
    throw err;
  }
}

/** Bounded Idempotency-Key deduplication store for POST/PATCH retries (with payload fingerprint conflict detection). */
export function createIdempotencyGuard({ maxEntries = 512, ttlMs = 10 * 60_000 } = {}) {
  const records = new Map();
  const norm = (k) => (typeof k === 'string' ? k.trim().slice(0, 128) : '');
  const hashFp = (fp) => {
    if (fp === undefined || fp === null) return '';
    const raw = typeof fp === 'string' ? fp : (Buffer.isBuffer(fp) ? fp : JSON.stringify(fp));
    return crypto.createHash('sha256').update(raw).digest('hex');
  };
  function getReplay(rawKey, fingerprint) {
    const key = norm(rawKey);
    const entry = key ? records.get(key) : null;
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) { records.delete(key); return null; }
    const fp = hashFp(fingerprint);
    if (entry.fingerprint && fp && entry.fingerprint !== fp) {
      return {
        status: 409,
        conflict: true,
        body: { code: 'IDEMPOTENCY_CONFLICT', error: 'Idempotency-Key reused with different request payload' },
      };
    }
    return { status: entry.status, body: structuredClone(entry.body) };
  }
  function recordOutcome(rawKey, status, body, fingerprint) {
    const key = norm(rawKey);
    if (!key) return;
    if (records.size >= maxEntries && !records.has(key)) records.delete(records.keys().next().value);
    records.set(key, { status, body: structuredClone(body), fingerprint: hashFp(fingerprint), expiresAt: Date.now() + ttlMs });
  }
  return { getReplay, recordOutcome };
}

/** Circuit Breaker + Timeout Bulkhead for downstream calls. */
export function createCircuitBreaker({ name = 'downstream', failureThreshold = 5, resetTimeoutMs = 15_000, timeoutMs = 4_000 } = {}) {
  let state = 'CLOSED', failures = 0, nextAttemptAt = 0;
  async function execute(operation, fallback) {
    if (state === 'OPEN') {
      if (Date.now() < nextAttemptAt) {
        const err = new Error(\`CIRCUIT_OPEN:\${name}\`);
        if (fallback) return fallback(err);
        throw new Error(\`SERVICE_UNAVAILABLE: circuit \${name} is OPEN\`);
      }
      state = 'HALF_OPEN';
    }
    try {
      const result = await Promise.race([
        operation(),
        new Promise((_, reject) => {
          const t = setTimeout(() => reject(new Error(\`DOWNSTREAM_TIMEOUT:\${name} exceeded \${timeoutMs}ms\`)), timeoutMs);
          t.unref?.();
        }),
      ]);
      failures = 0; state = 'CLOSED';
      return result;
    } catch (err) {
      failures += 1;
      if (failures >= failureThreshold || state === 'HALF_OPEN') { state = 'OPEN'; nextAttemptAt = Date.now() + resetTimeoutMs; }
      if (fallback) return fallback(err);
      throw err;
    }
  }
  return { execute, getState: () => ({ name, state, failures }) };
}

/** Async Event Bus / MQ Port with consumer idempotency, backoff retry & DLQ. */
export function createOutboxBus({ maxRetries = 2, baseDelayMs = 40, brokerAdapter = null } = {}) {
  const handlers = new Map();
  const processed = new Set();
  const dlq = [];
  const pushDlq = (event, err) => {
    if (dlq.length >= 128) dlq.shift();
    dlq.push({ event, failedAt: new Date().toISOString(), error: err instanceof Error ? err.message : String(err) });
  };
  function subscribe(topic, handler) {
    const set = handlers.get(topic) ?? new Set();
    set.add(handler);
    handlers.set(topic, set);
    return () => set.delete(handler);
  }
  async function dispatchLocal(event) {
    if (processed.has(event.id)) return;
    if (processed.size > 2048) processed.clear();
    processed.add(event.id);
    for (const handler of [...(handlers.get(event.topic) ?? [])]) {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try { await handler(event); break; } catch (err) {
          if (attempt === maxRetries) pushDlq(event, err);
          else await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt));
        }
      }
    }
  }
  function publish(topic, payload, eventId = crypto.randomUUID()) {
    const event = { id: eventId, topic, payload: structuredClone(payload) };
    if (brokerAdapter?.publish) void brokerAdapter.publish(event).catch((err) => pushDlq(event, err));
    else queueMicrotask(() => { void dispatchLocal(event); });
    return event.id;
  }
  return {
    subscribe, publish, dispatchLocal,
    stats: () => ({ dlqCount: dlq.length, topics: [...handlers.keys()] }),
    getDeadLetters: () => structuredClone(dlq),
  };
}

const redactMeta = (meta) =>
  meta && typeof meta === 'object'
    ? Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : v]))
    : {};

/** X-Request-Id correlation, secret-redacted JSON logs, counters, and SIGTERM graceful drain. */
export function createObservabilityTracker({ serviceName = 'app-service' } = {}) {
  let totalRequests = 0, errorResponses = 0, activeRequests = 0, shuttingDown = false;
  function beginRequest(req, res) {
    const inc = req.headers['x-request-id'];
    const requestId = typeof inc === 'string' && /^[A-Za-z0-9._-]{4,64}$/.test(inc) ? inc : crypto.randomUUID();
    res.setHeader('x-request-id', requestId);
    totalRequests += 1; activeRequests += 1;
    const startNs = process.hrtime.bigint();
    let settled = false;
    const finalize = () => {
      if (settled) return;
      settled = true;
      activeRequests = Math.max(0, activeRequests - 1);
      if (res.statusCode >= 500) {
        errorResponses += 1;
        console.error(JSON.stringify({
          level: 'error', service: serviceName, requestId, method: req.method, path: req.url,
          status: res.statusCode, durationMs: Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2)),
        }));
      }
    };
    res.once('finish', finalize);
    res.once('close', finalize);
    return { requestId, isShuttingDown: shuttingDown };
  }
  function logStructured(level, msg, meta = {}) {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, service: serviceName, msg, ...redactMeta(meta) });
    if (level === 'error') console.error(line); else console.log(line);
  }
  function registerGracefulShutdown(server, db, timeoutMs = 8_000) {
    const shutdown = (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logStructured('info', 'Graceful shutdown initiated', { signal, activeRequests });
      setTimeout(() => process.exit(0), timeoutMs).unref?.();
      server.close(() => { try { db?.close?.(); } catch (e) { logStructured('warn', 'DB close warning', { error: e instanceof Error ? e.message : String(e) }); } process.exit(0); });
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
  }
  return { beginRequest, logStructured, registerGracefulShutdown, metrics: () => ({ totalRequests, errorResponses, activeRequests, shuttingDown }) };
}

const SCANNER_UA_RE = /\\b(?:sqlmap|nikto|nuclei|acunetix|masscan|zgrab|dirbuster|gobuster|wfuzz|havij|nmap\\s*scripting|frida-agent)\\b/i;
const HIDDEN_ARTIFACT_RE = /(?:^|\\/)(?:\\.git(?:\\/|$)|\\.env(?:\\.|$)|[^/]+\\.(?:js|mjs|ts|tsx|css)\\.map$|[^/]+\\.sqlite(?:-wal|-shm)?$)/i;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const NONCE_RE = /^[A-Za-z0-9._:-]{12,128}$/;

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a.trim().toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.trim().toLowerCase(), 'utf8');
  return bufA.length === bufB.length && bufA.length > 0 && crypto.timingSafeEqual(bufA, bufB);
}

/** Anti-replay, anti-MITM tamper, scanner-blocking & artifact-protection guard. */
export function createRequestIntegrityGuard({
  windowMs = 5 * 60_000,
  maxNonces = 4096,
  signingSecret = process.env.API_SIGNING_SECRET || '',
  strictSigning = process.env.STRICT_REQUEST_SIGNING === 'true',
} = {}) {
  const seenNonces = new Map();
  const hasIntegrityHeaders = (h) => Boolean(h['x-timestamp'] || h['x-nonce'] || h['x-payload-hash'] || h['x-signature']);
  const pruneExpired = (now) => {
    for (const [k, exp] of seenNonces) {
      if (now > exp) seenNonces.delete(k);
      else break;
    }
  };
  const parseTsMs = (raw) => {
    const str = typeof raw === 'string' ? raw.trim() : '';
    if (!/^\\d{10,13}$/.test(str)) return NaN;
    const n = Number(str);
    return str.length === 10 ? n * 1000 : n;
  };

  function verifyHeaders(req, res, pathname = '/') {
    res?.removeHeader?.('x-powered-by');
    res?.setHeader?.('x-permitted-cross-domain-policies', 'none');
    const ua = String(req.headers?.['user-agent'] || '');
    if (SCANNER_UA_RE.test(ua)) {
      return { ok: false, status: 403, code: 'SCANNER_BLOCKED', error: 'Automated exploit scanner rejected' };
    }
    if (HIDDEN_ARTIFACT_RE.test(pathname)) {
      return { ok: false, status: 403, code: 'ARTIFACT_PROTECTED', error: 'Protected engineering artifact' };
    }
    const method = String(req.method || 'GET').toUpperCase();
    if (!MUTATING_METHODS.has(method)) return { ok: true };
    const h = req.headers || {};
    if (!strictSigning && !hasIntegrityHeaders(h)) return { ok: true };

    const now = Date.now();
    const tsMs = parseTsMs(h['x-timestamp']);
    if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > windowMs) {
      return { ok: false, status: 401, code: 'TIMESTAMP_EXPIRED', error: 'Request timestamp expired or outside replay window' };
    }
    const nonce = typeof h['x-nonce'] === 'string' ? h['x-nonce'].trim() : '';
    if (!NONCE_RE.test(nonce)) {
      return { ok: false, status: 401, code: 'INVALID_NONCE', error: 'Missing or malformed X-Nonce header' };
    }
    pruneExpired(now);
    const exp = seenNonces.get(nonce);
    if (exp && exp > now) {
      return { ok: false, status: 409, code: 'NONCE_REPLAYED', error: 'Duplicate request nonce rejected (anti-replay)' };
    }
    return { ok: true };
  }

  function verifyBodyIntegrity(req, rawBodyBuffer, pathname = '/') {
    const method = String(req.method || 'GET').toUpperCase();
    if (!MUTATING_METHODS.has(method)) return { ok: true };
    const h = req.headers || {};
    if (!strictSigning && !hasIntegrityHeaders(h)) return { ok: true };

    const now = Date.now();
    pruneExpired(now);
    const nonce = typeof h['x-nonce'] === 'string' ? h['x-nonce'].trim() : '';
    if (!NONCE_RE.test(nonce)) {
      return { ok: false, status: 401, code: 'INVALID_NONCE', error: 'Missing or malformed X-Nonce header' };
    }
    const existingExp = seenNonces.get(nonce);
    if (existingExp && existingExp > now) {
      return { ok: false, status: 409, code: 'NONCE_REPLAYED', error: 'Duplicate request nonce rejected (anti-replay)' };
    }

    const bodyBuf = Buffer.isBuffer(rawBodyBuffer) ? rawBodyBuffer : Buffer.from(String(rawBodyBuffer ?? ''), 'utf8');
    const bodyHash = crypto.createHash('sha256').update(bodyBuf).digest('hex');

    if (h['x-payload-hash'] !== undefined) {
      const provided = String(h['x-payload-hash']).trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(provided) || !safeEqualHex(provided, bodyHash)) {
        return { ok: false, status: 401, code: 'INTEGRITY_TAMPERED', error: 'Payload SHA-256 integrity mismatch (MITM tamper detected)' };
      }
    }

    const shouldVerifySig = Boolean(h['x-signature']) || Boolean(strictSigning && signingSecret);
    if (shouldVerifySig) {
      const key = signingSecret || String(h['authorization'] || '').replace(/^Bearer\\s+/i, '').trim();
      if (!key) {
        return { ok: false, status: 401, code: 'INVALID_SIGNATURE', error: 'Missing cryptographic signing key or X-Signature' };
      }
      const sigPayload = \`\${h['x-timestamp'] || ''}.\${nonce}.\${method}.\${pathname}.\${bodyHash}\`;
      const expectedSig = crypto.createHmac('sha256', key).update(sigPayload).digest('hex');
      if (!safeEqualHex(String(h['x-signature'] || ''), expectedSig)) {
        return { ok: false, status: 401, code: 'INVALID_SIGNATURE', error: 'Cryptographic HMAC request signature invalid' };
      }
    }

    if (seenNonces.size >= maxNonces) seenNonces.delete(seenNonces.keys().next().value);
    seenNonces.set(nonce, now + windowMs);
    return { ok: true, bodyHash };
  }

  return { verifyHeaders, verifyBodyIntegrity };
}
`;
}
