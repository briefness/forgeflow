import fs from 'node:fs';
import path from 'node:path';
import {
  buildBoundedCacheModule,
  buildProjectAgentsCharter,
  buildRecursiveTypecheckScript,
  buildResilienceAndObservabilityModule,
} from './engineering-charter.js';
import {
  buildGlobe3dJs,
  buildMotionKitCss,
  buildMotionKitJs,
  buildWebglStageJs,
} from './motion-kit-template.js';
import { resolveFrameworkPlan } from './framework-catalog.js';
import { buildUiKitCss, buildUiKitJs } from './ui-kit-template.js';
import type { ScaffoldContext, StackProfile } from './types.js';

function writeFileEnsure(base: string, rel: string, content: string): string {
  const abs = path.join(base, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return rel;
}

export const webFullstackProfile: StackProfile = {
  id: 'web-fullstack',
  name: 'Web 全栈 + 数据库',
  targetType: 'web',
  tagline: '模块化分层 Web 全栈应用，内置有界缓存+ETag、前端有限状态机、无 XSS 组件原语、数据库索引迁移与 Playwright E2E',
  stack: ['TypeScript / ESM', 'Node.js HTTP + Bounded Cache', 'Modular Frontend FSM + Components', 'PostgreSQL / SQLite'],
  database: 'PostgreSQL 16 (生产) / SQLite WAL (本地沙箱)',
  e2eTool: 'Playwright (无头浏览器 + 控制台/5xx 断言 + 截图)',
  deployTarget: 'Docker Compose / Cloud Container',
  matchKeywords: [
    '网站',
    'web',
    '官网',
    '后台',
    '管理',
    'saas',
    '看板',
    '商城',
    '博客',
    '门户',
    'dashboard',
    'crm',
    'erp',
    '系统',
  ],
  commands: {
    init: 'node -e "console.log(\'init-ready\')"',
    migrate: 'node scripts/migrate.mjs',
    typecheck: 'node scripts/typecheck.mjs',
    test: 'node --test tests/acceptance.test.mjs',
    e2e: 'node tests/e2e-smoke.mjs',
    build: 'node scripts/build.mjs',
    deploy: 'node scripts/deploy-stage.mjs',
    healthcheck: 'node scripts/healthcheck.mjs',
  },
  scaffold(workspacePath: string, ctx: ScaffoldContext): string[] {
    const written: string[] = [];

    written.push(
      writeFileEnsure(workspacePath, 'AGENTS.md', buildProjectAgentsCharter(ctx, 'web'))
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'package.json',
        JSON.stringify(
          {
            name: ctx.slug,
            version: '0.1.0',
            private: true,
            type: 'module',
            scripts: {
              migrate: this.commands.migrate,
              typecheck: this.commands.typecheck,
              test: this.commands.test,
              e2e: this.commands.e2e,
              build: this.commands.build,
              start: 'node src/server.mjs',
            },
          },
          null,
          2
        ) + '\n'
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/typecheck.mjs',
        buildRecursiveTypecheckScript(['src', 'public', 'scripts', 'tests'])
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'docker-compose.yml',
        `services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    security_opt:
      - no-new-privileges:true
    mem_limit: 512m
    pids_limit: 128
    environment:
      POSTGRES_DB: ${ctx.slug.replace(/-/g, '_')}
      POSTGRES_USER: \${POSTGRES_USER:-app}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-app_local_dev_only}
    ports:
      - "127.0.0.1:5432:5432"
    networks:
      - backend_net
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $\${POSTGRES_USER:-app}"]
      interval: 5s
      timeout: 5s
      retries: 5
  redis:
    image: redis:7-alpine
    profiles: ["middleware"]
    restart: unless-stopped
    security_opt:
      - no-new-privileges:true
    mem_limit: 256m
    pids_limit: 64
    command: ["redis-server", "--save", "", "--appendonly", "no", "--maxmemory", "128mb", "--maxmemory-policy", "allkeys-lru", "--requirepass", "\${REDIS_PASSWORD:-redis_local_dev_only}"]
    networks:
      - backend_net
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "\${REDIS_PASSWORD:-redis_local_dev_only}", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5
  app:
    build: .
    restart: unless-stopped
    security_opt:
      - no-new-privileges:true
    mem_limit: 512m
    pids_limit: 128
    environment:
      PORT: 3000
      DATABASE_URL: postgres://\${POSTGRES_USER:-app}:\${POSTGRES_PASSWORD:-app_local_dev_only}@db:5432/${ctx.slug.replace(/-/g, '_')}
      REDIS_URL: redis://:\${REDIS_PASSWORD:-redis_local_dev_only}@redis:6379/0
    ports:
      - "127.0.0.1:3000:3000"
    networks:
      - backend_net
    depends_on:
      db:
        condition: service_healthy
networks:
  backend_net:
    driver: bridge
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'migrations/001_init.sql',
        `-- Initial indexed database schema generated for ${ctx.projectName}
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_status_created
  ON items (status, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_item_created
  ON audit_logs (item_id, created_at DESC);
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/migrate.mjs',
        `/**
 * Idempotent database migration runner (enables SQLite busy_timeout + WAL concurrency).
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = path.resolve(ROOT_DIR, 'data/app.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
const sql = fs.readFileSync(path.resolve(ROOT_DIR, 'migrations/001_init.sql'), 'utf8');
db.exec(sql);
db.close();
console.log('[migrate] Applied 001_init.sql to', dbPath);
`
      )
    );

    written.push(writeFileEnsure(workspacePath, 'src/cache.mjs', buildBoundedCacheModule()));
    written.push(
      writeFileEnsure(workspacePath, 'src/resilience.mjs', buildResilienceAndObservabilityModule())
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'src/http-utils.mjs',
        `/**
 * HTTP transport utilities: defense-in-depth security headers, sliding-window rate guard,
 * bounded streaming JSON body reader, mtime-validated RAM + Gzip ETag/304 static asset responder, and error mapper.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { computeWeakEtag, isFreshEtag } from './cache.mjs';

export const MAX_BODY_BYTES = 256 * 1024;
const STATIC_RAM_SLOTS = new Map();
const COMPRESSIBLE_MIME_RE = /^(?:text\\/|application\\/(?:javascript|json|manifest\\+json)|image\\/svg\\+xml|model\\/gltf\\+json)/i;

export const SEC_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'",
});

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function hasSuspiciousPath(rawUrl) {
  return (
    rawUrl.includes('\\0') ||
    /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(rawUrl) ||
    rawUrl.startsWith('/.env')
  );
}

export function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    ...SEC_HEADERS,
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function acceptsGzip(req) {
  const enc = req.headers['accept-encoding'];
  return typeof enc === 'string' && /\\bgzip\\b/i.test(enc);
}

function getCachedFileRecord(absPath, contentType) {
  const st = fs.statSync(absPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  const hit = STATIC_RAM_SLOTS.get(absPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const rawBuf = fs.readFileSync(absPath);
  const etag = computeWeakEtag(rawBuf);
  const gzipBuf =
    rawBuf.length >= 512 && COMPRESSIBLE_MIME_RE.test(contentType)
      ? zlib.gzipSync(rawBuf, { level: 6 })
      : null;
  if (STATIC_RAM_SLOTS.size >= 128) {
    const oldest = STATIC_RAM_SLOTS.keys().next().value;
    if (oldest) STATIC_RAM_SLOTS.delete(oldest);
  }
  const entry = { mtimeMs: st.mtimeMs, size: st.size, rawBuf, utf8: null, gzipBuf, etag };
  STATIC_RAM_SLOTS.set(absPath, entry);
  return entry;
}

export function readCachedUtf8(absPath) {
  const entry = getCachedFileRecord(absPath, 'text/plain');
  if (!entry) return null;
  if (entry.utf8 === null) entry.utf8 = entry.rawBuf.toString('utf8');
  return entry.utf8;
}

/**
 * Serves static disk assets from mtime-validated RAM cache with pre-compressed Gzip + ETag 304.
 */
export function sendCachedFile(
  req,
  res,
  absPath,
  contentType,
  cacheControl = 'public, max-age=0, must-revalidate'
) {
  const entry = getCachedFileRecord(absPath, contentType);
  if (!entry) return false;
  if (isFreshEtag(req, entry.etag)) {
    res.writeHead(304, { ...SEC_HEADERS, etag: entry.etag, 'cache-control': cacheControl, vary: 'Accept-Encoding' });
    res.end();
    return true;
  }
  const useGzip = Boolean(entry.gzipBuf && acceptsGzip(req));
  const headers = {
    ...SEC_HEADERS,
    etag: entry.etag,
    vary: 'Accept-Encoding',
    'cache-control': cacheControl,
    'content-type': contentType,
  };
  if (useGzip) headers['content-encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(useGzip ? entry.gzipBuf : entry.rawBuf);
  return true;
}

/**
 * Serves cacheable text/static payloads with weak ETag negotiation (304 Not Modified) and on-the-fly Gzip.
 */
export function sendCacheableText(
  req,
  res,
  contentType,
  body,
  cacheControl = 'public, max-age=0, must-revalidate'
) {
  const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const etag = computeWeakEtag(rawBuf);
  if (isFreshEtag(req, etag)) {
    res.writeHead(304, { ...SEC_HEADERS, etag, 'cache-control': cacheControl, vary: 'Accept-Encoding' });
    res.end();
    return;
  }
  const canGzip = rawBuf.length >= 512 && COMPRESSIBLE_MIME_RE.test(contentType) && acceptsGzip(req);
  const outBuf = canGzip ? zlib.gzipSync(rawBuf, { level: 6 }) : rawBuf;
  const headers = {
    ...SEC_HEADERS,
    etag,
    vary: 'Accept-Encoding',
    'cache-control': cacheControl,
    'content-type': contentType,
  };
  if (canGzip) headers['content-encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(outBuf);
}

/**
 * Reads and parses a bounded JSON request body, aborting early with 413 on oversized payloads.
 */
export function readJsonBody(req, res, onParsed) {
  const chunks = [];
  let total = 0;
  let aborted = false;

  req.on('data', (chunk) => {
    if (aborted) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { error: 'Payload too large' });
      req.destroy();
      return;
    }
    chunks.push(buf);
  });

  req.on('end', () => {
    if (aborted || res.writableEnded) return;
    try {
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = JSON.parse(raw || '{}');
      onParsed(parsed);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : 'Malformed JSON body' });
    }
  });
}

export function mapDomainErrorStatus(err) {
  const message = err instanceof Error ? err.message : 'Bad request';
  const status = message.startsWith('NOT_FOUND') ? 404 : 400;
  return { status, message };
}

/**
 * Lightweight bounded sliding-window rate guard per client IP.
 */
export function createRateLimiter({ windowMs = 60_000, maxRequests = 400 } = {}) {
  const buckets = new Map();
  return function allowRequest(clientKey) {
    const now = Date.now();
    const key = clientKey || '127.0.0.1';
    const entry = buckets.get(key);
    if (!entry || now > entry.resetAt) {
      if (buckets.size > 1024) buckets.clear();
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= maxRequests;
  };
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'src/domain.mjs',
        `/**
 * Pure Domain & Persistence Layer.
 * Encapsulates entity invariants, explicit status state-machine rules, parameterized SQLite access,
 * and db-scoped bounded read caching with deterministic write-through invalidation.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoundedCache } from './cache.mjs';
import { createOutboxBus, runInTransaction } from './resilience.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_STATUSES = new Set(['active', 'in_progress', 'completed']);
const dbCaches = new WeakMap();
export const domainEvents = createOutboxBus();

function getDbCache(db) {
  let cache = dbCaches.get(db);
  if (!cache) {
    cache = createBoundedCache({ maxEntries: 256, defaultTtlMs: 10_000 });
    dbCaches.set(db, cache);
  }
  return cache;
}

function hydrateItemRow(row) {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    payload: JSON.parse(row.payload_json || '{}'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Opens an isolated SQLite database connection with WAL concurrency and applies baseline DDL.
 */
export function openAppDb(dbPath = path.resolve(ROOT_DIR, 'data/app.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  const sql = fs.readFileSync(path.resolve(ROOT_DIR, 'migrations/001_init.sql'), 'utf8');
  db.exec(sql);
  return db;
}

/**
 * Validates and persists a new domain item along with its immutable audit trail entry,
 * invalidating cached item collections immediately.
 */
export function createItem(db, title, payload = {}) {
  const cleanTitle = String(title ?? '').trim();
  if (!cleanTitle) {
    throw new Error('VALIDATION_ERROR: title is required');
  }
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  runInTransaction(db, () => {
    db.prepare(
      'INSERT INTO items (id, title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, cleanTitle, 'active', JSON.stringify(payload), now, now);
    db.prepare('INSERT INTO audit_logs (id, item_id, action, created_at) VALUES (?, ?, ?, ?)').run(
      crypto.randomUUID(),
      id,
      'ITEM_CREATED',
      now
    );
  });
  getDbCache(db).invalidateByPrefix('items:');
  const created = { id, title: cleanTitle, status: 'active', payload, createdAt: now, updatedAt: now };
  domainEvents.publish('item.created', created);
  return created;
}

/**
 * Lists domain items ordered newest-first using keyset cursor pagination (O(log N) index seek, zero deep OFFSET scan)
 * and bounded TTL read caching.
 */
export function listItems(db, options = {}) {
  const limit = Math.min(200, Math.max(1, Number(options.limit ?? 100)));
  const cursor = typeof options.cursor === 'string' && options.cursor ? options.cursor : '';
  const cacheKey = \`items:list:\${limit}:\${cursor}\`;
  return getDbCache(db).getOrLoad(cacheKey, () => {
    const rows = cursor
      ? db
          .prepare(
            'SELECT id, title, status, payload_json, created_at, updated_at FROM items WHERE created_at < ? ORDER BY created_at DESC LIMIT ?'
          )
          .all(cursor, limit)
      : db
          .prepare(
            'SELECT id, title, status, payload_json, created_at, updated_at FROM items ORDER BY created_at DESC LIMIT ?'
          )
          .all(limit);
    return rows.map(hydrateItemRow);
  });
}

/**
 * Retrieves a single domain item by ID with per-entity read caching.
 */
export function getItem(db, id) {
  const cleanId = String(id ?? '');
  return getDbCache(db).getOrLoad(\`items:byId:\${cleanId}\`, () => {
    const row = db
      .prepare(
        'SELECT id, title, status, payload_json, created_at, updated_at FROM items WHERE id = ?'
      )
      .get(cleanId);
    return row ? hydrateItemRow(row) : null;
  });
}

/**
 * Transitions an item's lifecycle status within ALLOWED_STATUSES and invalidates stale caches.
 */
export function updateItemStatus(db, id, status) {
  const nextStatus = String(status ?? '').trim();
  if (!ALLOWED_STATUSES.has(nextStatus)) {
    throw new Error('VALIDATION_ERROR: invalid status transition');
  }
  const existing = getItem(db, id);
  if (!existing) {
    throw new Error('NOT_FOUND: item does not exist');
  }
  const now = new Date().toISOString();
  runInTransaction(db, () => {
    db.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?').run(
      nextStatus,
      now,
      existing.id
    );
    db.prepare('INSERT INTO audit_logs (id, item_id, action, created_at) VALUES (?, ?, ?, ?)').run(
      crypto.randomUUID(),
      existing.id,
      \`STATUS_\${nextStatus.toUpperCase()}\`,
      now
    );
  });
  getDbCache(db).invalidateByPrefix('items:');
  const updated = { ...existing, status: nextStatus, updatedAt: now };
  domainEvents.publish('item.status_changed', updated);
  return updated;
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'public/styles.css',
        `/* Modular Layout & Component Stylesheet (consumes --ff-* CSS custom properties) */
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  font-family: var(--ff-font-body);
  background: var(--ff-color-bg);
  color: var(--ff-color-text);
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
main {
  max-width: 760px;
  margin: 28px auto;
  padding: 22px;
  background: var(--ff-color-surface);
  border: 1px solid var(--ff-color-border);
  border-radius: var(--ff-radius);
  box-shadow: var(--ff-shadow);
}
h1 {
  font-family: var(--ff-font-heading);
  letter-spacing: -0.02em;
  margin: 0 0 14px;
  font-size: clamp(1.25rem, 2vw, 1.5rem);
}
form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
  margin: 14px 0 18px;
}
label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ff-color-text-muted);
  display: block;
  width: 100%;
}
input {
  flex: 1;
  min-width: 200px;
  padding: 9px 12px;
  border: 1px solid var(--ff-color-border);
  border-radius: var(--ff-radius-inner);
  background: var(--ff-color-bg);
  color: var(--ff-color-text);
  font-size: 14px;
}
button {
  padding: 9px 16px;
  border: 1px solid var(--ff-color-primary);
  border-radius: var(--ff-radius-inner);
  background: var(--ff-color-primary);
  color: var(--ff-color-on-primary);
  font-weight: 600;
  font-size: 14px;
  cursor: pointer;
  transition:
    transform var(--ff-duration-fast) var(--ff-ease),
    opacity var(--ff-duration-fast) var(--ff-ease);
}
button:active {
  transform: scale(var(--ff-press-scale));
}
button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
input:focus-visible,
button:focus-visible,
a:focus-visible {
  outline: 2px solid var(--ff-color-primary);
  outline-offset: 2px;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  border: 1px solid var(--ff-color-border);
  border-radius: var(--ff-radius-inner);
  background: var(--ff-color-bg);
  transition: border-color var(--ff-duration-fast) var(--ff-ease);
}
li:hover {
  border-color: var(--ff-color-primary);
}
.item-link,
#back-link {
  color: var(--ff-color-text);
  font-weight: 600;
  text-decoration: none;
}
.item-link:hover,
#back-link:hover {
  color: var(--ff-color-primary);
  text-decoration: underline;
}
.item-status,
#detail-status {
  font-size: 12px;
  color: var(--ff-color-accent);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
#net-status,
#detail-feedback {
  font-size: 13px;
  color: var(--ff-color-accent);
  min-height: 18px;
  margin-bottom: 6px;
}
.empty-hint {
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: var(--ff-color-text-muted);
  border: 1px dashed var(--ff-color-border);
  border-radius: var(--ff-radius-inner);
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
  }
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'public/api-client.js',
        `/**
 * Extensible Frontend HTTP Transport Adapter.
 * Propagates X-Request-Id trace headers, attaches Idempotency-Key on state-mutating requests,
 * and enforces AbortSignal.timeout bounds cleanly decoupled from UI components.
 */

function nextTraceId() {
  return typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : \`req-\${Date.now()}-\${Math.random().toString(36).slice(2, 10)}\`;
}

export async function requestApiJson(path, { method = 'GET', body, idempotencyKey, timeoutMs = 8000 } = {}) {
  const headers = { 'x-request-id': nextTraceId() };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (method !== 'GET' && method !== 'HEAD') {
    headers['idempotency-key'] = idempotencyKey || nextTraceId();
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || \`请求失败 (\${res.status})\`);
  }
  return data;
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'public/state.js',
        `/**
 * Frontend Finite State Machine & Async Data Store.
 * Models view phases explicitly (idle | loading | ready | empty | submitting | error)
 * with in-flight GET request deduplication and extensible api-client transport.
 */
import { requestApiJson } from './api-client.js';

const VALID_PHASES = new Set(['idle', 'loading', 'ready', 'empty', 'submitting', 'error']);

export function createAppStore(initial = {}) {
  let state = {
    phase: 'idle',
    items: [],
    message: '',
    ...initial,
  };
  const listeners = new Set();
  let inflightItemsPromise = null;

  function notify() {
    const snapshot = structuredClone(state);
    for (const fn of listeners) fn(snapshot);
  }

  function transition(nextPhase, patch = {}) {
    if (!VALID_PHASES.has(nextPhase)) {
      throw new Error(\`Invalid UI state transition: \${nextPhase}\`);
    }
    state = { ...state, ...patch, phase: nextPhase };
    notify();
  }

  async function fetchItems({ force = false } = {}) {
    if (inflightItemsPromise && !force) return inflightItemsPromise;
    transition('loading', { message: '' });

    inflightItemsPromise = (async () => {
      try {
        const data = await requestApiJson('/api/items');
        const items = Array.isArray(data.items) ? data.items : [];
        transition(items.length > 0 ? 'ready' : 'empty', { items, message: '' });
        return items;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '网络异常';
        transition('error', { message: msg });
        throw err;
      } finally {
        inflightItemsPromise = null;
      }
    })();

    return inflightItemsPromise;
  }

  async function createNewItem(rawTitle) {
    if (state.phase === 'submitting') return null;
    transition('submitting', { message: '' });
    try {
      const data = await requestApiJson('/api/items', {
        method: 'POST',
        body: { title: rawTitle },
      });
      await fetchItems({ force: true });
      return data.item;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络异常';
      transition('error', { message: msg });
      return null;
    }
  }

  async function markItemCompleted(itemId) {
    if (state.phase === 'submitting') return null;
    transition('submitting', { message: '' });
    try {
      const data = await requestApiJson(\`/api/items/\${encodeURIComponent(itemId)}/status\`, {
        method: 'PATCH',
        body: { status: 'completed' },
      });
      transition('ready', { message: '状态已更新' });
      return data.item;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络异常';
      transition('error', { message: msg });
      return null;
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    listener(structuredClone(state));
    return () => listeners.delete(listener);
  }

  return {
    subscribe,
    transition,
    fetchItems,
    createNewItem,
    markItemCompleted,
    getState: () => structuredClone(state),
  };
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'public/components.js',
        `/**
 * Reusable Pure DOM Component Primitives.
 * Uses document.createElement + textContent + replaceChildren exclusively to guarantee zero DOM XSS.
 */

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'textContent') node.textContent = String(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}

export function createStatusBadge(statusText) {
  return el('span', {
    className: 'item-status',
    textContent: \` [\${statusText}]\`,
  });
}

export function createItemRow(item) {
  const link = el('a', {
    className: 'item-link',
    href: \`/items/\${encodeURIComponent(item.id)}\`,
    textContent: item.title,
  });
  return el('li', { 'data-flip-key': item.id }, [link, createStatusBadge(item.status)]);
}

export function createEmptyStateNode(text = '暂无记录，可在上方输入标题创建第一条记录') {
  return el('li', { className: 'empty-hint', textContent: text });
}
`
      )
    );

    const fwPlan = resolveFrameworkPlan({
      requirement: ctx.requirement,
      targetType: 'web',
      preferences: ctx.stackPreferences,
    });
    written.push(writeFileEnsure(workspacePath, 'public/motion-kit.css', buildMotionKitCss()));
    written.push(writeFileEnsure(workspacePath, 'public/motion-kit.js', buildMotionKitJs()));
    written.push(writeFileEnsure(workspacePath, 'public/globe-3d.js', buildGlobe3dJs()));
    written.push(writeFileEnsure(workspacePath, 'public/webgl-stage.js', buildWebglStageJs()));
    if (fwPlan.usesBuiltinUiKit) {
      written.push(writeFileEnsure(workspacePath, 'public/ui-kit.css', buildUiKitCss()));
      written.push(writeFileEnsure(workspacePath, 'public/ui-kit.js', buildUiKitJs()));
    }

    written.push(
      writeFileEnsure(
        workspacePath,
        'public/app.js',
        `/**
 * Client Application Controller.
 * Connects the finite state machine (state.js) to pure DOM components (components.js)
 * and GPU-accelerated FLIP/spotlight/magnetic motion primitives (motion-kit.js).
 */
import { createAppStore } from './state.js';
import { createEmptyStateNode, createItemRow } from './components.js';
import { animateFlipLayout, initMotionKit } from './motion-kit.js';

const store = createAppStore();

function mountCollectionView() {
  const form = document.getElementById('item-form');
  const input = document.getElementById('item-title');
  const btn = document.getElementById('submit-btn');
  const statusEl = document.getElementById('net-status');
  const listEl = document.getElementById('item-list');
  if (!form || !input || !btn || !statusEl || !listEl) return;

  store.subscribe((snap) => {
    btn.disabled = snap.phase === 'submitting';
    if (snap.message) {
      statusEl.textContent = snap.message;
    } else if (snap.phase === 'ready' || snap.phase === 'empty') {
      statusEl.textContent = '';
    }
    if (snap.phase === 'ready') {
      animateFlipLayout(listEl, () => {
        listEl.replaceChildren(...snap.items.map(createItemRow));
      });
    } else if (snap.phase === 'empty') {
      listEl.replaceChildren(createEmptyStateNode());
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const created = await store.createNewItem(input.value);
    if (created) {
      input.value = '';
    }
  });

  window.addEventListener('offline', () => {
    store.transition('error', { message: '网络连接已断开' });
  });
  window.addEventListener('online', () => {
    store.fetchItems({ force: true }).catch(() => {});
  });

  store.fetchItems().catch(() => {});
}

function mountDetailView() {
  const btn = document.getElementById('btn-complete');
  const statusEl = document.getElementById('detail-status');
  const feedbackEl = document.getElementById('detail-feedback');
  if (!btn || !statusEl || !feedbackEl) return;

  store.subscribe((snap) => {
    btn.disabled = snap.phase === 'submitting';
    if (snap.message) {
      feedbackEl.textContent = snap.message;
    }
  });

  btn.addEventListener('click', async () => {
    const itemId = btn.dataset.itemId;
    if (!itemId) return;
    const updated = await store.markItemCompleted(itemId);
    if (updated) {
      statusEl.textContent = updated.status;
    }
  });
}

initMotionKit();
mountCollectionView();
mountDetailView();
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'public/index.html',
        `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{APP_TITLE}}</title>
  <link rel="stylesheet" href="/styles.css">
  <link rel="stylesheet" href="/motion-kit.css">
</head>
<body>
  <main>
    <h1>{{APP_TITLE}}</h1>
    <div id="net-status" role="status" aria-live="polite"></div>
    <form id="item-form" action="/api/items" method="POST">
      <label for="item-title">标题</label>
      <input id="item-title" name="title" type="text" required maxlength="120" placeholder="输入记录标题" />
      <button id="submit-btn" type="submit">创建记录</button>
    </form>
    <ul id="item-list"></ul>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'src/server.mjs',
        `/**
 * HTTP Routing & Application Composition Root.
 * Keeps transport routing thin by delegating business invariants/caching to domain.mjs,
 * HTTP security & ETag helpers to http-utils.mjs, and UI state/rendering to public/*.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAppDb, createItem, listItems, getItem, updateItemStatus, domainEvents } from './domain.mjs';
import {
  SEC_HEADERS,
  createRateLimiter,
  escapeHtml,
  hasSuspiciousPath,
  mapDomainErrorStatus,
  readCachedUtf8,
  readJsonBody,
  sendCacheableText,
  sendCachedFile,
  sendJson,
} from './http-utils.mjs';
import { createIdempotencyGuard, createObservabilityTracker } from './resilience.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const STATIC_ASSETS = Object.freeze({
  '/api-client.js': { file: 'api-client.js', type: 'text/javascript; charset=utf-8' },
  '/state.js': { file: 'state.js', type: 'text/javascript; charset=utf-8' },
  '/components.js': { file: 'components.js', type: 'text/javascript; charset=utf-8' },
  '/motion-kit.js': { file: 'motion-kit.js', type: 'text/javascript; charset=utf-8' },
  '/ui-kit.js': { file: 'ui-kit.js', type: 'text/javascript; charset=utf-8' },
  '/globe-3d.js': { file: 'globe-3d.js', type: 'text/javascript; charset=utf-8' },
  '/webgl-stage.js': { file: 'webgl-stage.js', type: 'text/javascript; charset=utf-8' },
  '/motion-kit.css': { file: 'motion-kit.css', type: 'text/css; charset=utf-8' },
  '/ui-kit.css': { file: 'ui-kit.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
});

const PUBLIC_MIME_MAP = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
});

function resolveSafePublicAsset(pathname) {
  if (!pathname || pathname === '/' || pathname.endsWith('.html')) return null;
  const ext = path.extname(pathname).toLowerCase();
  const mime = Object.hasOwn(PUBLIC_MIME_MAP, ext) ? PUBLIC_MIME_MAP[ext] : null;
  if (!mime) return null;
  const candidate = path.resolve(PUBLIC_DIR, \`.\${pathname}\`);
  if (!candidate.startsWith(\`\${PUBLIC_DIR}\${path.sep}\`)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  return { absPath: candidate, type: mime };
}

function loadMergedStylesheet() {
  const tokenPath = path.resolve(ROOT_DIR, '.pipeline/design-tokens.css');
  const tokensCss =
    readCachedUtf8(tokenPath) ??
    \`:root {
  --ff-color-primary: #1e3a5f;
  --ff-color-on-primary: #ffffff;
  --ff-color-accent: #0d9488;
  --ff-color-bg: #f6f6f4;
  --ff-color-surface: #ffffff;
  --ff-color-border: #e2e2dd;
  --ff-color-text: #18181b;
  --ff-color-text-muted: #52525b;
  --ff-radius: 10px;
  --ff-radius-inner: 6px;
  --ff-space-section: clamp(56px, 7vw, 88px);
  --ff-space-card: 24px;
  --ff-shadow: 0 1px 3px rgba(24,24,27,0.06);
  --ff-shadow-card: 0 1px 3px rgba(24,24,27,0.06);
  --ff-font-body: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
  --ff-font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
  --ff-font-heading: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --ff-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --ff-duration-fast: 120ms;
  --ff-duration-base: 180ms;
  --ff-ease: cubic-bezier(0.2, 0, 0, 1);
  --ff-press-scale: 0.97;
}\`;
  const baseCss = readCachedUtf8(path.join(PUBLIC_DIR, 'styles.css')) ?? '';
  return \`\${tokensCss}\\n\${baseCss}\`;
}

function renderDetailHtml(safeTitle, item) {
  return \`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>\${escapeHtml(item.title)} - \${safeTitle}</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main>
    <a id="back-link" href="/">返回列表</a>
    <h1 id="detail-title">\${escapeHtml(item.title)}</h1>
    <p>状态：<span id="detail-status">\${escapeHtml(item.status)}</span></p>
    <div id="detail-feedback" role="status" aria-live="polite"></div>
    <button id="btn-complete" type="button" data-item-id="\${escapeHtml(item.id)}">标记完成</button>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>\`;
}

function tryServePublicAsset(req, res, pathname) {
  if (req.method !== 'GET') return false;
  if (pathname === '/favicon.ico') {
    res.writeHead(204, SEC_HEADERS);
    res.end();
    return true;
  }
  if (pathname === '/styles.css') {
    sendCacheableText(req, res, 'text/css; charset=utf-8', loadMergedStylesheet());
    return true;
  }
  if (Object.hasOwn(STATIC_ASSETS, pathname)) {
    const asset = STATIC_ASSETS[pathname];
    const absAsset = path.join(PUBLIC_DIR, asset.file);
    if (!sendCachedFile(req, res, absAsset, asset.type)) {
      sendJson(res, 404, { error: 'Asset not found' });
    }
    return true;
  }
  if (!pathname.startsWith('/api/')) {
    const subAsset = resolveSafePublicAsset(pathname);
    if (subAsset && sendCachedFile(req, res, subAsset.absPath, subAsset.type)) {
      return true;
    }
  }
  return false;
}

export function createAppServer(dbPath) {
  const db = openAppDb(dbPath);
  const safeTitle = escapeHtml(${JSON.stringify(ctx.projectName)});
  const allowWriteRequest = createRateLimiter({ windowMs: 60_000, maxRequests: 400 });
  const idempotency = createIdempotencyGuard();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });

  const server = http.createServer((req, res) => {
    const { isShuttingDown } = obs.beginRequest(req, res);
    req.on('error', (err) => {
      if (process.env.NODE_ENV === 'development') console.warn('[http]', err.message);
    });
    if (isShuttingDown) {
      return sendJson(res, 503, { error: 'Service is draining for graceful shutdown' });
    }
    const rawUrl = req.url || '/';
    if (hasSuspiciousPath(rawUrl)) {
      return sendJson(res, 400, { error: 'Invalid request path' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');

    if (tryServePublicAsset(req, res, url.pathname)) return;

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        service: '${ctx.slug}',
        checks: { db: 'up', outboxDlq: domainEvents.stats().dlqCount },
        metrics: obs.metrics(),
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/items') {
      const limit = url.searchParams.get('limit') ?? undefined;
      const cursor = url.searchParams.get('cursor') ?? undefined;
      return sendJson(res, 200, { items: listItems(db, { limit, cursor }) });
    }

    const itemGetMatch = url.pathname.match(/^\\/api\\/items\\/([^/]+)$/);
    if (req.method === 'GET' && itemGetMatch) {
      const found = getItem(db, decodeURIComponent(itemGetMatch[1]));
      if (!found) return sendJson(res, 404, { error: 'Item not found' });
      return sendJson(res, 200, { item: found });
    }

    const itemStatusMatch = url.pathname.match(/^\\/api\\/items\\/([^/]+)\\/status$/);
    if (req.method === 'PATCH' && itemStatusMatch) {
      if (!allowWriteRequest(req.socket.remoteAddress)) {
        return sendJson(res, 429, { error: 'Too many write requests' });
      }
      return readJsonBody(req, res, (parsed) => {
        try {
          const updated = updateItemStatus(db, decodeURIComponent(itemStatusMatch[1]), parsed.status);
          sendJson(res, 200, { item: updated });
        } catch (err) {
          const { status, message } = mapDomainErrorStatus(err);
          sendJson(res, status, { error: message });
        }
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/items') {
      if (!allowWriteRequest(req.socket.remoteAddress)) {
        return sendJson(res, 429, { error: 'Too many write requests' });
      }
      const idemKey = req.headers['idempotency-key'];
      const replay = idempotency.getReplay(idemKey);
      if (replay) {
        return sendJson(res, replay.status, replay.body, { 'x-idempotent-replay': '1' });
      }
      return readJsonBody(req, res, (parsed) => {
        try {
          const item = createItem(db, parsed.title, parsed.payload);
          const body = { item };
          idempotency.recordOutcome(idemKey, 201, body);
          sendJson(res, 201, body);
        } catch (err) {
          const { status, message } = mapDomainErrorStatus(err);
          sendJson(res, status, { error: message });
        }
      });
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const tpl = readCachedUtf8(path.join(PUBLIC_DIR, 'index.html')) ?? '';
      const html = tpl.replaceAll('{{APP_TITLE}}', safeTitle);
      return sendCacheableText(req, res, 'text/html; charset=utf-8', html, 'no-cache');
    }

    const detailPageMatch = url.pathname.match(/^\\/items\\/([^/]+)$/);
    if (req.method === 'GET' && detailPageMatch) {
      const found = getItem(db, decodeURIComponent(detailPageMatch[1]));
      if (!found) {
        res.writeHead(404, { ...SEC_HEADERS, 'content-type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html lang="zh-CN"><body><main><h1>记录不存在</h1><a id="back-link" href="/">返回列表</a></main></body></html>'
        );
        return;
      }
      return sendCacheableText(
        req,
        res,
        'text/html; charset=utf-8',
        renderDetailHtml(safeTitle, found),
        'no-cache'
      );
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return { server, db };
}

if (import.meta.url === \`file://\${process.argv[1]}\`) {
  const port = Number(process.env.PORT || 3000);
  const { server, db } = createAppServer();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });
  obs.registerGracefulShutdown(server, db);
  server.listen(port, '127.0.0.1', () => {
    obs.logStructured('info', 'HTTP server listening', { port });
  });
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        '.pipeline/acceptance-scenarios.json',
        JSON.stringify(
          {
            version: 1,
            scenarios: [
              {
                id: 'web-business-journey',
                title: '端到端交互旅程：创建 → 路由跳转详情 → 点击状态流转 → 刷新持久化 → 返回列表',
                kind: 'browser',
                steps: [
                  { action: 'goto', path: '/', note: '打开应用首页' },
                  { action: 'fill', selector: '#item-title', value: '业务验收工单-{{uid}}', note: '填写新业务记录标题' },
                  { action: 'click', selector: '#submit-btn', note: '点击提交创建记录' },
                  { action: 'wait_for', selector: '#item-list', text: '业务验收工单-{{uid}}', note: '验证新记录渲染在列表' },
                  { action: 'click', selector: '#item-list a.item-link', note: '点击记录链接跳转详情页' },
                  { action: 'assert_url', includes: '/items/', note: '断言浏览器路由跳转到 /items/:id' },
                  { action: 'assert_text', selector: '#detail-title', text: '业务验收工单-{{uid}}', note: '断言详情页标题一致' },
                  { action: 'assert_text', selector: '#detail-status', text: 'active', note: '断言初始业务状态为 active' },
                  { action: 'click', selector: 'role=button[name="标记完成"]', note: '通过语义角色定位点击「标记完成」触发业务状态流转' },
                  { action: 'assert_text', selector: '#detail-status', text: 'completed', note: '断言状态流转为 completed' },
                  { action: 'screenshot', name: 'business-detail-completed', note: '留存状态流转完成截图' },
                  { action: 'reload', note: '强制刷新页面验证 SQLite 持久化' },
                  { action: 'assert_text', selector: '#detail-status', text: 'completed', note: '刷新后状态仍为 completed' },
                  { action: 'click', selector: 'role=link[name="返回列表"]', note: '通过语义角色定位点击返回列表链接' },
                  { action: 'assert_text', selector: '#item-list', text: 'completed', note: '返回列表后状态同步展示为 completed' },
                ],
              },
              {
                id: 'web-business-rules-api',
                title: '核心业务规则与边界约束：状态流转、非法状态拦截、空标题校验与 404 处理',
                kind: 'api',
                steps: [
                  {
                    action: 'api_assert',
                    method: 'POST',
                    path: '/api/items',
                    body: { title: '接口规则测试-{{uid}}' },
                    expectStatus: 201,
                    expectJsonContains: { 'item.status': 'active' },
                    saveJsonPath: { from: 'item.id', as: 'orderId' },
                    note: '创建业务记录并提取 ID',
                  },
                  {
                    action: 'api_assert',
                    method: 'PATCH',
                    path: '/api/items/{{orderId}}/status',
                    body: { status: 'completed' },
                    expectStatus: 200,
                    expectJsonContains: { 'item.status': 'completed' },
                    note: '合法状态流转 active -> completed',
                  },
                  {
                    action: 'api_assert',
                    method: 'GET',
                    path: '/api/items/{{orderId}}',
                    expectStatus: 200,
                    expectJsonContains: { 'item.status': 'completed' },
                    note: '回查持久化后的最新状态',
                  },
                  {
                    action: 'api_assert',
                    method: 'PATCH',
                    path: '/api/items/{{orderId}}/status',
                    body: { status: 'invalid_state' },
                    expectStatus: 400,
                    note: '拦截非法业务状态流转 (400)',
                  },
                  {
                    action: 'api_assert',
                    method: 'POST',
                    path: '/api/items',
                    body: { title: '   ' },
                    expectStatus: 400,
                    note: '拦截空白标题提交 (400)',
                  },
                  {
                    action: 'api_assert',
                    method: 'GET',
                    path: '/api/items/non-existent-record',
                    expectStatus: 404,
                    note: '不存在的资源返回 404',
                  },
                ],
              },
            ],
          },
          null,
          2
        ) + '\n'
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'tests/e2e-smoke.mjs',
        `import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';

const tmpDb = path.join(os.tmpdir(), \`ff-e2e-\${Date.now()}.sqlite\`);
const { server, db } = createAppServer(tmpDb);

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = \`http://127.0.0.1:\${port}\`;

try {
  const health = await fetch(\`\${base}/api/health\`).then((r) => r.json());
  assert.equal(health.ok, true);

  // Verify static asset ETag + 304 conditional cache negotiation
  const cssRes = await fetch(\`\${base}/styles.css\`);
  assert.equal(cssRes.status, 200);
  const etag = cssRes.headers.get('etag');
  assert.ok(etag);
  const cachedRes = await fetch(\`\${base}/styles.css\`, { headers: { 'if-none-match': etag } });
  assert.equal(cachedRes.status, 304);

  const createRes = await fetch(\`\${base}/api/items\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Smoke Item' }),
  });
  assert.equal(createRes.status, 201);

  const list = await fetch(\`\${base}/api/items\`).then((r) => r.json());
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].title, 'Smoke Item');
  console.log('[e2e-smoke] PASSED health + ETag 304 cache + create + list flow');
} finally {
  server.close();
  db.close();
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/build.mjs',
        `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), 'dist');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, 'build-manifest.json'),
  JSON.stringify({ builtAt: new Date().toISOString(), profile: 'web-fullstack' }, null, 2)
);
console.log('[build] Generated dist/build-manifest.json');
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/deploy-stage.mjs',
        `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), '.pipeline/staging-release.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(
  out,
  JSON.stringify(
    { environment: 'staging', deployedAt: new Date().toISOString(), url: 'http://127.0.0.1:3000', status: 'live' },
    null,
    2
  )
);
console.log('[deploy-stage] Staged release artifact written');
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/healthcheck.mjs',
        `import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';

const manifest = path.resolve(process.cwd(), 'dist/build-manifest.json');
if (!fs.existsSync(manifest)) {
  console.error('[healthcheck] Missing build manifest');
  process.exit(1);
}

const probeDb = path.join(os.tmpdir(), \`ff-health-\${Date.now()}.sqlite\`);
const { server, db } = createAppServer(probeDb);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
try {
  const res = await fetch(\`http://127.0.0.1:\${port}/api/health\`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  console.log('[healthcheck] Live HTTP /api/health probe PASSED (200 OK)');
} finally {
  server.close();
  db.close();
  fs.rmSync(probeDb, { force: true });
}
`
      )
    );

    return written;
  },
};
