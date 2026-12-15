import type { ScaffoldContext } from './types.js';
import type { TargetType } from '../types.js';
import { resolveFrameworkPlan } from './framework-catalog.js';
import { buildPerLayerStandardsCharterBlock } from './terminal-standards.js';

export function buildProjectAgentsCharter(ctx: ScaffoldContext, targetType: TargetType): string {
  const frameworkPlan = resolveFrameworkPlan({
    requirement: ctx.requirement,
    targetType,
    preferences: ctx.stackPreferences,
  });
  const layoutGuide =
    targetType === 'web'
      ? [
          '- `src/domain.mjs` (or `src/domain/*.mjs`): Pure domain entities, optimal algorithms, validation rules, state-transition invariants, and atomic `runInTransaction` SQLite/SQL operations (zero HTTP `req`/`res` coupling).',
          '- `src/cache.mjs`: Multi-tier L1/L2 Cache Port (`createBoundedCache`) with LRU bound, TTL jitter (anti-avalanche), Singleflight coalescing (anti-stampede), negative caching (anti-penetration), prefix invalidation, and pluggable Redis L2 adapter.',
          '- `src/resilience.mjs`: Production reliability & observability primitives (`runInTransaction`, `createIdempotencyGuard`, `createCircuitBreaker`, `createOutboxBus` with retry + DLQ, `X-Request-Id` tracing, structured redacted logs, and `SIGTERM` graceful shutdown).',
          '- `src/http-utils.mjs`: Security headers (CSP/nosniff/DENY), sliding-window rate limiter, bounded streaming JSON reader, `ETag` (`304`) responder, and error-to-HTTP mapper.',
          '- `src/server.mjs`: Thin HTTP routing & composition root (`createAppServer`).',
          '- `public/api-client.js`: Extensible frontend transport adapter (`X-Request-Id`, `Idempotency-Key` on mutations, timeout & transient retry).',
          '- `public/state.js`: Explicit Frontend Finite State Machine / Store (`idle | loading | ready | empty | submitting | error`) with in-flight request deduplication.',
          '- `public/motion-kit.js`, `public/motion-kit.css`, `public/globe-3d.js`, `public/webgl-stage.js`: Built-in zero-dependency GPU Motion, WebGL 3D & Interactive UI Engine (`initMotionKit`, `animateSpring` Hooke spring physics, `animateFlipLayout` FLIP list morphing, `withViewTransition`, `mountWebglStage` GPU WebGL 3D prism/aurora-shader/cosmos stage with Canvas 2D fallback & off-screen 0% GPU pause, `mountInteractiveGlobe` 3D lattice globe, plus `[data-ff-spotlight]`, `[data-ff-tilt]`, `[data-ff-beam]`, `[data-ff-magnetic]`, `[data-ff-ticker]`, `[data-ff-reveal]`, `[data-ff-marquee]`). For dedicated complex 3D scene-graph requirements (e.g. GLTF/3D product configurators), bundle or serve local same-origin `three` / `ogl` + `.glb` assets under `public/` (never unpinned external CDNs), and ALWAYS enforce Domain Motion Restraint (`<= 1` 3D canvas per page, `<= 2` border beams, zero 3D/beams/marquees on dense admin/finance/medical tools, and NEVER put `data-ff-tilt`/`data-ff-magnetic` on `<form>`, `<input>`, `<table>`, or destructive buttons).',
          ...(frameworkPlan.usesBuiltinUiKit
            ? [
                '- `public/ui-kit.css`, `public/ui-kit.js`: Built-in zero-dependency Shadcn/Radix/Lucide/Sonner-style UI & Vector Icon Kit (`.ff-btn`, `.ff-card`, `.ff-badge`, `.ff-input`, `.ff-table-wrap`/`.ff-table`, `.ff-kpi`, `.ff-empty`, `<i data-ff-icon="..."></i>`, `ForgeFlowUI.toast`, `openOverlay`/`closeOverlay`, `[data-ff-accordion]`, XSS-safe `el()`). Read-only pre-installed asset — compose directly without overwriting.',
              ]
            : []),
          '- `public/components.js`, `public/app.js`, `public/styles.css`, `public/index.html`: Reusable XSS-safe DOM component primitives, view controller, design-token stylesheet, and semantic HTML shell.',
        ].join('\n')
      : targetType === 'mobile'
        ? [
            '- `app/src/api-client.ts`: Extensible mobile HTTP adapter (`X-Request-Id`, `Idempotency-Key` for offline-retry safety, `AbortSignal.timeout`).',
            '- `app/src/state.ts`: Explicit client finite state machine (`idle | loading | ready | empty | submitting | error`) with in-flight deduplication.',
            '- `app/src/components/*.tsx` & `app/App.tsx`: Reusable accessible React Native UI components (`minHeight >= 44`, `testID`, ARIA roles) and thin screen root.',
            '- `backend/src/cache.mjs` & `backend/src/resilience.mjs`: Bounded Singleflight/TTL-jitter cache, ACID transactions, idempotency guard, circuit breaker, outbox/DLQ, and `X-Request-Id` observability.',
            '- `backend/src/store.mjs` & `backend/src/api.mjs`: Pure domain persistence and thin REST transport (`createMobileApiServer`).',
          ].join('\n')
        : [
            '- `src/cache.mjs`: Bounded L1/L2 Cache Port (LRU + TTL jitter + Singleflight + negative cache + pluggable Redis adapter) and HTTP `ETag` (`304`) helpers.',
            '- `src/resilience.mjs`: ACID `runInTransaction`, `Idempotency-Key` guard, Circuit Breaker + Timeout Bulkhead, Transactional Outbox + DLQ event bus, `X-Request-Id` structured logging, and `SIGTERM` graceful shutdown.',
            '- `src/repository.mjs` (or `src/domain/*.mjs`): Pure domain logic, optimal data structures, and parameterized persistence.',
            '- `src/service.mjs`: Thin REST / OpenAPI transport layer (`createApiService`).',
          ].join('\n');

  return `# AGENTS.md — Principal Engineering Architecture, Security & Performance Charter (${ctx.projectName})

## 0. P0 FIRST-PRIORITY LAW: Performance & Security Above All Else (性能与安全第一要素 · 最高优先级铁律)
- **Performance and Security are the #1 non-negotiable priority** of this generated project. Whenever any visual effect, animation, third-party library, or feature convenience conflicts with performance or security, **performance and security ALWAYS win**.
- **Security Zero-Tolerance**: Zero XSS (\`innerHTML\`/\`v-html\`/inline \`onclick=\`), zero \`eval\`/\`new Function\`, 100% parameterized SQL, strict HTTP-header CSP (enforced ONLY via HTTP response headers in \`src/http-utils.mjs\`/\`src/server.mjs\` — NEVER write \`<meta http-equiv="Content-Security-Policy">\` with static nonces inside HTML!) & security headers, anti-SSRF / anti-path-traversal / anti-IDOR / rate limiting / body caps, zero hardcoded secrets, and loopback-only middleware binding.
- **Performance Zero-Compromise**: 120fps GPU-only animations (\`transform\`/\`opacity\`), zero layout thrashing in \`pointermove\`/\`scroll\`/\`RAF\`, \`DPR <= 2\` + off-screen 0% GPU pause on Canvas/WebGL, $O(1)$ \`Map\`/\`Set\` lookups (zero $O(n^2)$ hot loops or N+1 SQL), indexed/cursor queries, bounded caching + ETag/Gzip, and strict timeouts/backpressure.

All AI agents and contributors MUST uphold these eight production engineering standards to ensure optimal performance, defense-in-depth security, high concurrency, data consistency, fault tolerance, observability, and long-term extensibility:

## 1. Modular Ports & Adapters Extensibility & Zero God Files (模块化可扩展架构与拒绝大单文件)
- **File & function granularity**: Keep every file single-responsibility (**<= 300 lines** target; **> 350 lines** warning; **> 550 lines** hard blocker \`GOD_FILE_MONOLITH\`) and every function concise (**<= 60 lines** target; **> 110 lines** warning).
- **Hexagonal Ports & Adapters**: Decouple pure domain business rules from infrastructure adapters (HTTP/UI, SQLite/PostgreSQL, L1 Memory/L2 Redis cache, in-process Outbox/external MQ) so storage, middleware, or UI components can be extended or swapped without rewriting core business logic.
- **No Circular Dependencies & Explicit Contracts**: Keep dependency arrows unidirectional (\`UI / Routes -> Services / State -> Domain <- Adapters\`); every module exposes narrow, typed/JSDoc-documented exports with explicit error handling.

${frameworkPlan.charterBlock}

### Sandbox Runtime Baseline Layout
${layoutGuide}

## 2. Optimal Algorithms, Complexity & Data Structures (最优算法与数据结构)
- Choose optimal time/space complexity: use \`Map\` / \`Set\` for $O(1)$ lookups instead of $O(n^2)$ nested \`.find()\` / \`.includes()\` scans inside loops; use SQL composite indexes and **cursor/keyset pagination** instead of deep \`OFFSET\` full scans; stream large payloads rather than buffering unbounded arrays in memory; never execute N+1 SQL queries inside loops.

## 3. Pragmatic Third-Party Library Governance (合理借力成熟三方库，兼顾安全与性能)
- **Do not reinvent complex wheels**: For non-trivial capabilities (schema validation like \`zod\`/\`valibot\`, Redis/BullMQ/Kafka clients, virtualized tables, charting, cryptographic protocols), pragmatically adopt mature, actively maintained, tree-shakeable libraries when justified.
- **Strict supply-chain & performance vetting**: Never add heavy/deprecated/vulnerable packages (e.g. \`moment\`, \`request\`, wildcard \`*\` versions) for 5-line stdlib tasks; pin semver versions cleanly and wrap third-party SDKs behind thin local adapter modules.

## 4. Database, Redis & MQ Middleware Optimization (数据库、缓存与消息队列最优选型与治理)
- **Database (PostgreSQL / SQLite WAL)**: Enable \`busy_timeout\` + \`WAL\`, index foreign keys and filter/sort columns, parameterize 100% of SQL (\`?\`), and wrap multi-table mutations in \`runInTransaction(db, ...)\`.
- **Cache / Redis (\`CachePort\`)**: Prevent **Cache Stampede (防击穿)** via Singleflight promise coalescing (\`getOrLoadAsync\`), **Cache Avalanche (防雪崩)** via randomized TTL jitter, **Cache Penetration (防穿透)** via validation + short negative-cache TTLs, and **Stale Reads (防脏读)** via mandatory write-through \`invalidateByPrefix()\` on every mutation.
- **MQ / Async Messaging (\`OutboxBus\`)**: Decouple slow side effects and bursty workloads via the **Transactional Outbox** pattern (persist event in the same DB transaction, dispatch asynchronously with consumer idempotency deduplication, exponential backoff retry, and **Dead-Letter Queue (DLQ)** isolation for poison messages).

## 5. High Concurrency, Data Consistency & Fault Tolerance (高并发、强一致与高可用容错)
- **Idempotency & Optimistic Concurrency**: Support \`Idempotency-Key\` headers on state-mutating \`POST\`/\`PATCH\` endpoints (\`createIdempotencyGuard\`) and optimistic version checks on concurrent updates to prevent duplicate orders/writes under retries.
- **Circuit Breaker, Timeouts & Graceful Shutdown**: Wrap external HTTP/Redis/MQ calls in \`createCircuitBreaker\` + \`AbortSignal.timeout\`, degrade gracefully when non-critical cache/recommendations fail, and handle \`SIGTERM\`/\`SIGINT\` to drain in-flight requests and close DB/middleware connections cleanly.

## 6. Defense-in-Depth Security & Middleware Hardening (全链路与中间件安全)
- Enforce CSP, \`X-Content-Type-Options: nosniff\`, \`X-Frame-Options: DENY\`, sliding-window rate limiting, payload size caps, RBAC/ownership checks (anti-IDOR), and XSS-free DOM construction (never \`innerHTML\`/\`v-html\`).
- **Middleware isolation**: Bind Postgres, Redis, and MQ brokers to internal Docker networks or \`127.0.0.1\` loopback only (NEVER expose \`0.0.0.0:5432/6379/5672/9092\`), enforce env-injected credentials/TLS, and run containers with \`no-new-privileges\` and memory limits.

## 7. Full-Stack Observability (全链路可观测性)
- Propagate \`X-Request-Id\` across frontend requests, backend logs, and async outbox events; emit structured JSON logs with automatic secret/PII redaction; expose non-sensitive DB/cache/circuit readiness metrics on \`GET /api/health\`.

## 8. Explicit Frontend FSM, 120fps Compositor-Only Motion Performance & Intent JSDoc (前端状态机、极致渲染动效性能与高价值注释)
- Drive UI lifecycles (\`idle | loading | ready | empty | submitting | error\`) through a dedicated FSM store, build views from reusable accessible components, and document module boundaries & exported contracts with concise JSDoc (zero \`// TODO\` placeholders).
- **Extreme Frontend & Motion Performance Budget (Core Web Vitals: FCP/LCP, INP < 16ms, CLS = 0)**:
  - **100% GPU Compositor Animations**: Animate ONLY \`transform\` (\`translate3d\` / \`scale\` / \`rotate\`) and \`opacity\`. NEVER animate layout/paint properties (\`width\`, \`height\`, \`top\`, \`left\`, \`margin\`, \`padding\`, \`filter\`, or per-frame \`radial-gradient\`/\`conic-gradient\` background positions).
  - **Zero Layout Thrashing & Zero Timer Jank**: NEVER call \`getBoundingClientRect()\` / \`clientWidth\` / \`offsetTop\` on every \`pointermove\`/\`scroll\` or inside \`requestAnimationFrame\` (cache via \`ResizeObserver\` or \`pointerenter\`); NEVER use \`setInterval(..., 16)\` for animations; attach \`{ passive: true }\` to all \`scroll\`/\`touchmove\`/\`pointermove\` listeners.
  - **GPU VRAM & Off-Screen Zero-Drain**: Never apply static \`will-change\` broadly (promote only on \`:hover\`/\`:focus-visible\`); cap WebGL/Canvas DPR to \`Math.min(window.devicePixelRatio || 1, 2)\` (and auto-degrade on \`isLowPowerDevice()\`); pause every 3D/Canvas RAF loop via \`IntersectionObserver\` + \`visibilitychange\` when off-screen or backgrounded; defer heavy 3D boot via \`schedulePostPaint\` (\`requestIdleCallback\`) so LCP paints immediately; use \`loading="lazy" decoding="async"\` on below-the-fold media and \`content-visibility: auto\` on long below-the-fold sections.

${buildPerLayerStandardsCharterBlock({
  requirement: ctx.requirement,
  targetType,
  frontendFramework: frameworkPlan.frontend.id,
  isStaticMockOnly: frameworkPlan.isStaticMockOnly,
})}
`;
}

export function buildRecursiveTypecheckScript(scanDirs: string[]): string {
  return `/**
 * Recursive syntax & module verification script.
 * Validates every JavaScript/ESM module across ${scanDirs.join(', ')} so newly split modules
 * are automatically verified without manual file-list maintenance.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SCAN_DIRS = ${JSON.stringify(scanDirs)};
const CHECK_EXTS = new Set(['.mjs', '.js', '.cjs']);
const root = process.cwd();
const targets = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs);
    } else if (entry.isFile() && CHECK_EXTS.has(path.extname(entry.name).toLowerCase())) {
      targets.push(abs);
    }
  }
}

for (const rel of SCAN_DIRS) {
  walk(path.resolve(root, rel));
}

for (const file of targets) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(\`[typecheck] Verified \${targets.length} module(s) cleanly\`);
`;
}

export function buildBoundedCacheModule(): string {
  return `/**
 * Multi-Tier L1/L2 Cache Port & HTTP ETag Negotiation Module.
 * Built-in protections against production cache failure modes:
 *  - Bounded LRU eviction (prevents OOM memory leaks)
 *  - Randomized TTL jitter (prevents Cache Avalanche / 缓存雪崩)
 *  - Singleflight in-flight promise coalescing (prevents Cache Stampede / 缓存击穿)
 *  - Short-TTL negative caching for null/missing lookups (prevents Cache Penetration / 缓存穿透)
 *  - Prefix-based write-through invalidation + optional L2 Redis adapter hook (extensible CachePort)
 */
import crypto from 'node:crypto';

const NEGATIVE_SENTINEL = Symbol('CACHE_NEGATIVE_NULL');

function computeJitteredTtl(baseTtlMs, jitterRatio) {
  if (jitterRatio === 0) return Math.max(50, baseTtlMs);
  const spread = (Math.random() * 2 - 1) * jitterRatio;
  return Math.max(50, Math.round(baseTtlMs * (1 + spread)));
}

/**
 * Creates a size-bounded, TTL-jittered LRU cache with Singleflight and optional L2 Redis adapter.
 */
export function createBoundedCache(options = {}) {
  const maxEntries = Math.max(8, Number(options.maxEntries ?? 256));
  const defaultTtlMs = Math.max(100, Number(options.defaultTtlMs ?? 15_000));
  const negativeTtlMs = Math.max(50, Number(options.negativeTtlMs ?? 1500));
  const jitterRatio = Math.min(0.3, Math.max(0, Number(options.jitterRatio ?? 0.1)));
  const l2 = options.l2Adapter ?? null;
  const store = new Map();
  const inflight = new Map();
  let hits = 0;
  let misses = 0;
  let coalesced = 0;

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
    else if (store.size >= maxEntries) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) store.delete(oldestKey);
    }
    const isNullish = value === null;
    const effectiveTtl = computeJitteredTtl(isNullish ? Math.min(ttlMs, negativeTtlMs) : ttlMs, jitterRatio);
    store.set(key, {
      value: isNullish ? NEGATIVE_SENTINEL : structuredClone(value),
      expiresAt: Date.now() + effectiveTtl,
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
    if (inflight.has(key)) {
      coalesced += 1;
      return inflight.get(key);
    }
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
    for (const key of [...store.keys()]) {
      if (key.startsWith(prefix)) {
        store.delete(key);
        removed += 1;
      }
    }
    if (l2?.delByPrefix) {
      void l2.delByPrefix(prefix).catch((err) => {
        if (process.env.NODE_ENV === 'development') console.warn('[cache:l2]', err);
      });
    }
    return removed;
  }

  return {
    get,
    set,
    getOrLoad,
    getOrLoadAsync,
    invalidateByPrefix,
    clear: () => {
      store.clear();
      inflight.clear();
    },
    stats: () => ({ size: store.size, maxEntries, hits, misses, coalesced }),
  };
}

/**
 * Computes a weak HTTP ETag for string or Buffer payloads.
 * @param {string | Buffer} payload
 */
export function computeWeakEtag(payload) {
  const hash = crypto.createHash('sha1').update(payload).digest('base64url').slice(0, 20);
  return \`W/"\${hash}"\`;
}

/**
 * Checks whether the incoming request If-None-Match header matches the current ETag.
 * @param {import('node:http').IncomingMessage} req
 * @param {string} etag
 */
export function isFreshEtag(req, etag) {
  const header = req.headers['if-none-match'];
  if (!header) return false;
  return String(header)
    .split(',')
    .map((part) => part.trim())
    .includes(etag);
}
`;
}

export function buildResilienceAndObservabilityModule(): string {
  return `/**
 * Production Backend Resilience, Consistency, Async Messaging & Observability Primitives:
 *  - runInTransaction(): Atomic SQLite ACID transaction boundary (BEGIN IMMEDIATE / COMMIT / ROLLBACK)
 *  - createIdempotencyGuard(): Bounded Idempotency-Key deduplication for safe mutation retries
 *  - createCircuitBreaker(): Half-open/open/closed fault-tolerance guard with timeout bulkhead
 *  - createOutboxBus(): Extensible Event Bus / MQ Port with exponential-backoff retry & Dead-Letter Queue (DLQ)
 *  - createObservabilityTracker(): X-Request-Id correlation, secret-redacted structured JSON logs, metrics & SIGTERM drain
 */
import crypto from 'node:crypto';

const SENSITIVE_KEY_RE = /(?:password|secret|token|api[_-]?key|authorization|cookie)/i;

/**
 * Executes a synchronous callback atomically inside a SQLite IMMEDIATE transaction,
 * supporting nested savepoints cleanly so multi-table writes + outbox inserts never partially commit.
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {() => T} work
 * @returns {T}
 */
export function runInTransaction(db, work) {
  db.exec('SAVEPOINT ff_tx_sp');
  try {
    const result = work();
    db.exec('RELEASE SAVEPOINT ff_tx_sp');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT ff_tx_sp');
      db.exec('RELEASE SAVEPOINT ff_tx_sp');
    } catch (rbErr) {
      if (process.env.NODE_ENV === 'development') console.warn('[tx:rollback]', rbErr);
    }
    throw err;
  }
}

/**
 * Bounded Idempotency-Key store preventing duplicate side effects when clients retry POST/PATCH mutations.
 */
export function createIdempotencyGuard({ maxEntries = 512, ttlMs = 10 * 60_000 } = {}) {
  /** @type {Map<string, { status: number, body: unknown, expiresAt: number }>} */
  const records = new Map();

  function getReplay(rawKey) {
    const key = typeof rawKey === 'string' ? rawKey.trim().slice(0, 128) : '';
    if (!key) return null;
    const entry = records.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      records.delete(key);
      return null;
    }
    return { status: entry.status, body: structuredClone(entry.body) };
  }

  function recordOutcome(rawKey, status, body) {
    const key = typeof rawKey === 'string' ? rawKey.trim().slice(0, 128) : '';
    if (!key) return;
    if (records.size >= maxEntries && !records.has(key)) {
      const oldest = records.keys().next().value;
      if (oldest !== undefined) records.delete(oldest);
    }
    records.set(key, {
      status,
      body: structuredClone(body),
      expiresAt: Date.now() + ttlMs,
    });
  }

  return { getReplay, recordOutcome };
}

/**
 * Circuit Breaker + Timeout Bulkhead protecting external HTTP, Redis, or MQ calls from cascading stalls.
 */
export function createCircuitBreaker({
  name = 'downstream',
  failureThreshold = 5,
  resetTimeoutMs = 15_000,
  timeoutMs = 4_000,
} = {}) {
  let state = 'CLOSED';
  let failures = 0;
  let nextAttemptAt = 0;

  async function execute(operation, fallback) {
    const now = Date.now();
    if (state === 'OPEN') {
      if (now < nextAttemptAt) {
        if (fallback) return fallback(new Error(\`CIRCUIT_OPEN:\${name}\`));
        throw new Error(\`SERVICE_UNAVAILABLE: circuit \${name} is OPEN\`);
      }
      state = 'HALF_OPEN';
    }

    try {
      const result = await Promise.race([
        operation(),
        new Promise((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error(\`DOWNSTREAM_TIMEOUT:\${name} exceeded \${timeoutMs}ms\`)),
            timeoutMs
          );
          timer.unref?.();
        }),
      ]);
      failures = 0;
      state = 'CLOSED';
      return result;
    } catch (err) {
      failures += 1;
      if (failures >= failureThreshold || state === 'HALF_OPEN') {
        state = 'OPEN';
        nextAttemptAt = Date.now() + resetTimeoutMs;
      }
      if (fallback) return fallback(err);
      throw err;
    }
  }

  return {
    execute,
    getState: () => ({ name, state, failures }),
  };
}

/**
 * Extensible Async Event Bus / MQ Port with consumer idempotency deduplication,
 * exponential-backoff retry, and Dead-Letter Queue (DLQ) poison-message isolation.
 * Pluggable with external brokers (BullMQ / Redis Streams / RabbitMQ / Kafka) via brokerAdapter.
 */
export function createOutboxBus({ maxRetries = 2, baseDelayMs = 40, brokerAdapter = null } = {}) {
  /** @type {Map<string, Set<(event: { id: string, topic: string, payload: unknown }) => Promise<void> | void>>} */
  const handlers = new Map();
  const processedEventIds = new Set();
  const deadLetterQueue = [];

  function subscribe(topic, handler) {
    const set = handlers.get(topic) ?? new Set();
    set.add(handler);
    handlers.set(topic, set);
    return () => set.delete(handler);
  }

  async function dispatchLocal(event) {
    if (processedEventIds.has(event.id)) return;
    if (processedEventIds.size > 2048) processedEventIds.clear();
    processedEventIds.add(event.id);

    const subscribers = [...(handlers.get(event.topic) ?? [])];
    for (const handler of subscribers) {
      let attempt = 0;
      while (attempt <= maxRetries) {
        try {
          await handler(event);
          break;
        } catch (err) {
          attempt += 1;
          if (attempt > maxRetries) {
            if (deadLetterQueue.length >= 128) deadLetterQueue.shift();
            deadLetterQueue.push({
              event,
              failedAt: new Date().toISOString(),
              error: err instanceof Error ? err.message : String(err),
            });
            break;
          }
          await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** (attempt - 1)));
        }
      }
    }
  }

  function publish(topic, payload, eventId = crypto.randomUUID()) {
    const event = { id: eventId, topic, payload: structuredClone(payload) };
    if (brokerAdapter?.publish) {
      void brokerAdapter.publish(event).catch((err) => {
        if (deadLetterQueue.length >= 128) deadLetterQueue.shift();
        deadLetterQueue.push({
          event,
          failedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } else {
      queueMicrotask(() => {
        void dispatchLocal(event);
      });
    }
    return event.id;
  }

  return {
    subscribe,
    publish,
    dispatchLocal,
    stats: () => ({ dlqCount: deadLetterQueue.length, topics: [...handlers.keys()] }),
    getDeadLetters: () => structuredClone(deadLetterQueue),
  };
}

function redactMeta(meta) {
  if (!meta || typeof meta !== 'object') return {};
  const clean = {};
  for (const [k, v] of Object.entries(meta)) {
    clean[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : v;
  }
  return clean;
}

/**
 * Tracks X-Request-Id correlation, structured JSON logs, latency/error counters, and SIGTERM graceful drain.
 */
export function createObservabilityTracker({ serviceName = 'app-service' } = {}) {
  let totalRequests = 0;
  let errorResponses = 0;
  let activeRequests = 0;
  let shuttingDown = false;

  function beginRequest(req, res) {
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && /^[A-Za-z0-9._-]{4,64}$/.test(incomingId)
        ? incomingId
        : crypto.randomUUID();
    res.setHeader('x-request-id', requestId);

    totalRequests += 1;
    activeRequests += 1;
    const startNs = process.hrtime.bigint();
    let settled = false;

    const finalize = () => {
      if (settled) return;
      settled = true;
      activeRequests = Math.max(0, activeRequests - 1);
      if (res.statusCode >= 500) {
        errorResponses += 1;
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
        console.error(
          JSON.stringify({
            level: 'error',
            service: serviceName,
            requestId,
            method: req.method,
            path: req.url,
            status: res.statusCode,
            durationMs: Number(durationMs.toFixed(2)),
          })
        );
      }
    };

    res.once('finish', finalize);
    res.once('close', finalize);
    return { requestId, isShuttingDown: shuttingDown };
  }

  function logStructured(level, msg, meta = {}) {
    const payload = {
      ts: new Date().toISOString(),
      level,
      service: serviceName,
      msg,
      ...redactMeta(meta),
    };
    if (level === 'error') console.error(JSON.stringify(payload));
    else console.log(JSON.stringify(payload));
  }

  function registerGracefulShutdown(server, db, timeoutMs = 8_000) {
    const shutdown = (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logStructured('info', 'Graceful shutdown initiated', { signal, activeRequests });
      const forceTimer = setTimeout(() => process.exit(0), timeoutMs);
      forceTimer.unref?.();
      server.close(() => {
        try {
          db?.close?.();
        } catch (closeErr) {
          logStructured('warn', 'DB close warning during shutdown', {
            error: closeErr instanceof Error ? closeErr.message : String(closeErr),
          });
        }
        process.exit(0);
      });
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
  }

  function metrics() {
    return { totalRequests, errorResponses, activeRequests, shuttingDown };
  }

  return { beginRequest, logStructured, registerGracefulShutdown, metrics };
}
`;
}
