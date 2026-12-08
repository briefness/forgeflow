import type { ScaffoldContext } from './types.js';
import type { TargetType } from '../types.js';

export function buildProjectAgentsCharter(ctx: ScaffoldContext, targetType: TargetType): string {
  const layoutGuide =
    targetType === 'web'
      ? [
          '- `src/domain.mjs` (or `src/domain/*.mjs`): Pure business entities, validation rules, state-transition invariants, and SQLite/SQL queries (zero HTTP `req`/`res` coupling).',
          '- `src/cache.mjs`: Bounded TTL + LRU in-memory read cache with prefix-based write invalidation and HTTP `ETag` (`304 Not Modified`) helpers.',
          '- `src/http-utils.mjs`: Security headers, sliding-window rate guard, bounded JSON body reader, static asset responder, and domain-error-to-HTTP mapper.',
          '- `src/server.mjs`: Thin HTTP routing & composition root (`createAppServer`) delegating to domain modules and serving modular frontend assets.',
          '- `public/state.js`: Explicit Frontend Finite State Machine / Store (`idle | loading | ready | empty | submitting | error`) with in-flight request deduplication.',
          '- `public/components.js`: Reusable, XSS-safe pure DOM UI component primitives (`createElement` / `textContent` / `replaceChildren` — NEVER `innerHTML`).',
          '- `public/app.js` & `public/styles.css` & `public/index.html`: View controller, CSS token stylesheet, and semantic HTML shell.',
        ].join('\n')
      : targetType === 'mobile'
        ? [
            '- `app/src/state.ts`: Explicit client state machine & async sync store (`idle | loading | ready | empty | submitting | offline_error`) with request deduplication and `AbortSignal.timeout`.',
            '- `app/src/components/*.tsx`: Reusable accessible React Native UI components (`minHeight >= 44`, explicit `accessibilityRole` / `accessibilityLabel` / `testID`).',
            '- `app/App.tsx`: Thin screen composition root wiring `state.ts` and reusable components inside `SafeAreaView`.',
            '- `backend/src/cache.mjs`: Bounded TTL + LRU query cache with write-through prefix invalidation and `ETag` helpers.',
            '- `backend/src/store.mjs`: Pure domain validation, persistence, and cache invalidation.',
            '- `backend/src/api.mjs`: Thin REST transport layer (`createMobileApiServer`) with security headers and payload limits.',
          ].join('\n')
        : [
            '- `src/cache.mjs`: Bounded TTL + LRU query cache with deterministic write invalidation and HTTP `ETag` (`304 Not Modified`) support.',
            '- `src/repository.mjs` (or `src/domain/*.mjs`): Pure domain entities, validation invariants, and parameterized persistence.',
            '- `src/http-utils.mjs`: Security headers, rate limiting, bounded JSON parser, and structured error envelopes.',
            '- `src/service.mjs`: Thin REST / OpenAPI routing layer (`createApiService`).',
          ].join('\n');

  return `# AGENTS.md — Engineering Architecture & Craft Charter (${ctx.projectName})

All AI agents and contributors working in this repository MUST uphold the following six production engineering standards so the codebase remains modular, performant, secure, and easy to iterate or refactor:

## 1. Modular Responsibility Split & Zero God Files (拒绝庞大单文件)
- **Target module size**: Keep every file focused on a single responsibility (**<= 300 lines** target; **> 350 lines** triggers a quality warning; **> 550 lines** is a **hard quality-gate blocker**).
- **Split proactively**: As features grow, extract new domain modules, route handlers, state slices, and UI components instead of appending everything to a single file.
${layoutGuide}

## 2. Pure Domain Abstraction & Function Decomposition (业务逻辑与函数合理抽象)
- Keep domain business rules, invariants, and state transitions pure and framework-agnostic so they can be unit-tested directly without booting HTTP or UI layers.
- Keep individual functions concise (**<= 60 lines** target; **> 110 lines** triggers an oversized-function warning), single-purpose, and named after business intent.

## 3. Explicit State Machine & Shared Component Primitives (状态机与公共组件库)
- Model UI and domain lifecycles as explicit finite state machines (\`idle -> loading -> ready | empty | error\`, \`submitting -> ready | error\`) rather than scattered boolean flags or ad-hoc globals.
- Extract shared visual primitives (badges, cards, dialogs, empty states, feedback banners, form fields) into reusable component modules.

## 4. Bounded Caching & Deterministic Invalidation (合理使用缓存与精准失效)
- Use bounded TTL + max-entry LRU caches (\`createBoundedCache\`) for read-heavy queries — **never** use unbounded module-scope \`Map\`/\`Object\` caches that leak memory.
- **Mandatory invalidation**: Every write/mutation (\`POST\` / \`PUT\` / \`PATCH\` / \`DELETE\`) MUST invalidate affected cache keys/prefixes immediately to prevent stale reads.
- Serve static assets and cacheable GET payloads with \`ETag\` (\`304 Not Modified\`) and explicit \`Cache-Control\` headers; deduplicate concurrent client GET requests.

## 5. Judicious Modern Native Standards (合理使用现代原生技术，拒绝冗余依赖)
- Prefer native Node 22 & modern Web Platform APIs first: \`node:sqlite\` (\`PRAGMA busy_timeout\` + \`WAL\` + SQL indexes on filter/sort keys), \`AbortSignal.timeout\`, \`crypto.randomUUID\`, \`structuredClone\`, \`Intl\`, semantic HTML5 (\`<main>\`, \`<dialog>\`, \`popover\`), and modern CSS (\`:root\` design tokens, \`clamp()\`, \`:focus-visible\`, \`tabular-nums\`, \`@media (prefers-reduced-motion: reduce)\`, GPU-only \`transform\`/\`opacity\`).
- Never introduce heavy third-party packages for trivial helpers, and never ship unstable experimental APIs without graceful fallback.

## 6. Intent-Driven Documentation & Security Hygiene (高价值注释与安全红线)
- Add a concise module-header docblock explaining each file's responsibility boundary, plus JSDoc on exported contracts, state transitions, and non-obvious business invariants. Never leave \`// TODO\` placeholders or noisy line-by-line narration.
- Parameterize 100% of SQL queries (\`?\`), construct DOM safely without \`innerHTML\`/\`v-html\`, enforce payload size & timeout bounds, and never hardcode secrets.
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
 * Bounded TTL + LRU in-memory cache and HTTP ETag negotiation helpers.
 * Prevents unbounded memory growth while accelerating read-heavy endpoints,
 * paired with prefix-based write invalidation so mutations never leave stale reads.
 */
import crypto from 'node:crypto';

/**
 * Creates a size-bounded, TTL-expiring LRU cache instance.
 * @param {{ maxEntries?: number, defaultTtlMs?: number }} [options]
 */
export function createBoundedCache(options = {}) {
  const maxEntries = Math.max(8, Number(options.maxEntries ?? 256));
  const defaultTtlMs = Math.max(100, Number(options.defaultTtlMs ?? 15_000));
  /** @type {Map<string, { value: unknown, expiresAt: number }>} */
  const store = new Map();
  let hits = 0;
  let misses = 0;

  function get(key) {
    const entry = store.get(key);
    if (!entry) {
      misses += 1;
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      store.delete(key);
      misses += 1;
      return undefined;
    }
    // Refresh recency order for LRU eviction
    store.delete(key);
    store.set(key, entry);
    hits += 1;
    return structuredClone(entry.value);
  }

  function set(key, value, ttlMs = defaultTtlMs) {
    if (store.has(key)) {
      store.delete(key);
    } else if (store.size >= maxEntries) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) store.delete(oldestKey);
    }
    store.set(key, {
      value: structuredClone(value),
      expiresAt: Date.now() + Math.max(50, ttlMs),
    });
    return value;
  }

  function getOrLoad(key, loader, ttlMs = defaultTtlMs) {
    const cached = get(key);
    if (cached !== undefined) return cached;
    const fresh = loader();
    set(key, fresh, ttlMs);
    return fresh;
  }

  function invalidateByPrefix(prefix) {
    let removed = 0;
    for (const key of [...store.keys()]) {
      if (key.startsWith(prefix)) {
        store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  function clear() {
    store.clear();
  }

  function stats() {
    return { size: store.size, maxEntries, hits, misses };
  }

  return { get, set, getOrLoad, invalidateByPrefix, clear, stats };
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
