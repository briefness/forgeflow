import { buildDataTierSecurityModule } from './data-security-template.js';
import { buildBrowserHardwareAuthModule, buildHardwareCryptoServerModule } from './hardware-crypto-template.js';
import {
  buildBoundedCacheModule,
  buildHealthcheckScript,
  buildManifestScript,
  buildMigrateScript,
  buildProjectAgentsCharter,
  buildRecursiveTypecheckScript,
  buildResilienceAndObservabilityModule,
  buildStageDeployScript,
  writeScaffoldFiles,
} from './engineering-charter.js';
import { resolveFrameworkPlan } from './framework-catalog.js';
import { buildGlobe3dJs, buildMotionKitCss, buildMotionKitJs, buildWebglStageJs } from './motion-kit-template.js';
import type { ScaffoldContext, StackProfile } from './types.js';
import { buildUiKitCss, buildUiKitJs } from './ui-kit-template.js';

export const webFullstackProfile: StackProfile = {
  id: 'web-fullstack',
  name: 'Web 全栈 + 数据库',
  targetType: 'web',
  tagline: '模块化分层 Web 全栈应用，内置有界缓存+ETag、前端有限状态机、无 XSS 组件原语、数据库索引迁移与 Playwright E2E',
  stack: ['TypeScript / ESM', 'Node.js HTTP + Bounded Cache', 'Modular Frontend FSM + Components', 'PostgreSQL / SQLite'],
  database: 'PostgreSQL 16 (生产) / SQLite WAL (本地沙箱)',
  e2eTool: 'Playwright (无头浏览器 + 控制台/5xx 断言 + 截图)',
  deployTarget: 'Docker Compose / Cloud Container',
  matchKeywords: ['网站', 'web', '官网', '后台', '管理', 'saas', '看板', '商城', '博客', '门户', 'dashboard', 'crm', 'erp', '系统'],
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
    const dbName = ctx.slug.replace(/-/g, '_');
    const fwPlan = resolveFrameworkPlan({ requirement: ctx.requirement, targetType: 'web', preferences: ctx.stackPreferences });

    return writeScaffoldFiles(workspacePath, {
      'AGENTS.md': buildProjectAgentsCharter(ctx, 'web'),
      'package.json': `${JSON.stringify({
        name: ctx.slug, version: '0.1.0', private: true, type: 'module',
        scripts: { migrate: this.commands.migrate, typecheck: this.commands.typecheck, test: this.commands.test, e2e: this.commands.e2e, build: this.commands.build, start: 'node src/server.mjs' },
      }, null, 2)}\n`,
      'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['src', 'public', 'scripts', 'tests']),
      'docker-compose.yml': `services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    security_opt: [no-new-privileges:true]
    mem_limit: 512m
    pids_limit: 128
    environment:
      POSTGRES_DB: ${dbName}
      POSTGRES_USER: \${POSTGRES_USER:-app}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-app_local_dev_only}
    ports: ["127.0.0.1:5432:5432"]
    networks: [backend_net]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $\${POSTGRES_USER:-app}"]
      interval: 5s
      timeout: 5s
      retries: 5
  redis:
    image: redis:7-alpine
    profiles: ["middleware"]
    restart: unless-stopped
    security_opt: [no-new-privileges:true]
    mem_limit: 256m
    pids_limit: 64
    command: ["redis-server", "--save", "", "--appendonly", "no", "--maxmemory", "128mb", "--maxmemory-policy", "allkeys-lru", "--requirepass", "\${REDIS_PASSWORD:-redis_local_dev_only}"]
    networks: [backend_net]
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "\${REDIS_PASSWORD:-redis_local_dev_only}", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5
  app:
    build: .
    restart: unless-stopped
    security_opt: [no-new-privileges:true]
    mem_limit: 512m
    pids_limit: 128
    environment:
      PORT: 3000
      DATABASE_URL: postgres://\${POSTGRES_USER:-app}:\${POSTGRES_PASSWORD:-app_local_dev_only}@db:5432/${dbName}
      REDIS_URL: redis://:\${REDIS_PASSWORD:-redis_local_dev_only}@redis:6379/0
    ports: ["127.0.0.1:3000:3000"]
    networks: [backend_net]
    depends_on:
      db: { condition: service_healthy }
networks:
  backend_net: { driver: bridge }
`,
      'migrations/001_init.sql': `-- Initial indexed schema for ${ctx.projectName}
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_status_created ON items (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_created_at ON items (created_at DESC);
CREATE TABLE IF NOT EXISTS audit_logs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  item_id TEXT,
  actor TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_item_created ON audit_logs (item_id, created_at DESC);
`,
      'scripts/migrate.mjs': buildMigrateScript('..', 'data/app.sqlite', 'migrations/001_init.sql', 'migrate'),
      'src/cache.mjs': buildBoundedCacheModule(),
      'src/resilience.mjs': buildResilienceAndObservabilityModule(),
      'src/data-security.mjs': buildDataTierSecurityModule(),
      ...(fwPlan.hardwareCrypto.tier !== 'standard'
        ? { 'src/hardware-crypto.mjs': buildHardwareCryptoServerModule(fwPlan.hardwareCrypto) }
        : {}),
      ...(fwPlan.hardwareCrypto.tier !== 'standard' && (fwPlan.hardwareCrypto.enableWebAuthn || fwPlan.hardwareCrypto.enableDpop)
        ? { 'public/hardware-auth.js': buildBrowserHardwareAuthModule() }
        : {}),
      'src/http-utils.mjs': `import fs from 'node:fs';
import zlib from 'node:zlib';
import { computeWeakEtag, isFreshEtag } from './cache.mjs';
import { parseAndSanitizeJsonBody } from './data-security.mjs';

export const MAX_BODY_BYTES = 256 * 1024;
const STATIC_RAM = new Map();
const COMPRESSIBLE = /^(?:text\\/|application\\/(?:javascript|json|manifest\\+json)|image\\/svg\\+xml|model\\/gltf\\+json)/i;
export const SEC_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-permitted-cross-domain-policies': 'none',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'",
});

export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const hasSuspiciousPath = (u) => u.includes('\\0') || /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(u) || /^\\/\\.(?:env|git)(?:\\/|$|\\.)/i.test(u) || /\\.(?:js|mjs|ts|css)\\.map(?:\\?|$)/i.test(u) || /\\.sqlite(?:-wal|-shm)?(?:\\?|$)/i.test(u);
export const sendJson = (res, status, data, extra = {}) => {
  res.writeHead(status, { ...SEC_HEADERS, 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...extra });
  res.end(JSON.stringify(data));
};
const acceptsGzip = (req) => typeof req.headers['accept-encoding'] === 'string' && /\\bgzip\\b/i.test(req.headers['accept-encoding']);

function getCachedFile(absPath, contentType) {
  const st = fs.statSync(absPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  const hit = STATIC_RAM.get(absPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const rawBuf = fs.readFileSync(absPath);
  const etag = computeWeakEtag(rawBuf);
  const gzipBuf = rawBuf.length >= 512 && COMPRESSIBLE.test(contentType) ? zlib.gzipSync(rawBuf, { level: 6 }) : null;
  if (STATIC_RAM.size >= 128) STATIC_RAM.delete(STATIC_RAM.keys().next().value);
  const entry = { mtimeMs: st.mtimeMs, size: st.size, rawBuf, utf8: null, gzipBuf, etag };
  STATIC_RAM.set(absPath, entry);
  return entry;
}

export function readCachedUtf8(absPath) {
  const e = getCachedFile(absPath, 'text/plain');
  if (!e) return null;
  return (e.utf8 ??= e.rawBuf.toString('utf8'));
}

export function sendCachedFile(req, res, absPath, contentType, cacheControl = 'public, max-age=0, must-revalidate') {
  const e = getCachedFile(absPath, contentType);
  if (!e) return false;
  if (isFreshEtag(req, e.etag)) { res.writeHead(304, { ...SEC_HEADERS, etag: e.etag, 'cache-control': cacheControl, vary: 'Accept-Encoding' }); res.end(); return true; }
  const gz = Boolean(e.gzipBuf && acceptsGzip(req));
  res.writeHead(200, { ...SEC_HEADERS, etag: e.etag, vary: 'Accept-Encoding', 'cache-control': cacheControl, 'content-type': contentType, ...(gz ? { 'content-encoding': 'gzip' } : {}) });
  res.end(gz ? e.gzipBuf : e.rawBuf);
  return true;
}

export function sendCacheableText(req, res, contentType, body, cacheControl = 'public, max-age=0, must-revalidate') {
  const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const etag = computeWeakEtag(rawBuf);
  if (isFreshEtag(req, etag)) { res.writeHead(304, { ...SEC_HEADERS, etag, 'cache-control': cacheControl, vary: 'Accept-Encoding' }); return res.end(); }
  const gz = rawBuf.length >= 512 && COMPRESSIBLE.test(contentType) && acceptsGzip(req);
  res.writeHead(200, { ...SEC_HEADERS, etag, vary: 'Accept-Encoding', 'cache-control': cacheControl, 'content-type': contentType, ...(gz ? { 'content-encoding': 'gzip' } : {}) });
  res.end(gz ? zlib.gzipSync(rawBuf, { level: 6 }) : rawBuf);
}

export function readJsonBody(req, res, onParsed, integrityGuard = null, pathname = '') {
  const chunks = []; let total = 0, aborted = false;
  req.on('data', (c) => {
    if (aborted) return;
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    if ((total += b.length) > MAX_BODY_BYTES) { aborted = true; sendJson(res, 413, { error: 'Payload too large' }); req.destroy(); return; }
    chunks.push(b);
  });
  req.on('end', () => {
    if (aborted || res.writableEnded) return;
    const rawBuf = Buffer.concat(chunks);
    if (integrityGuard) {
      const chk = integrityGuard.verifyBodyIntegrity(req, rawBuf, pathname);
      if (!chk.ok) return sendJson(res, chk.status, { code: chk.code, error: chk.error });
    }
    try { onParsed(parseAndSanitizeJsonBody(rawBuf.toString('utf8') || '{}')); }
    catch (err) { sendJson(res, 400, { error: err instanceof Error ? err.message : 'Malformed JSON body' }); }
  });
}

export const mapDomainErrorStatus = (err) => {
  const message = err instanceof Error ? err.message : 'Bad request';
  return { status: message.startsWith('NOT_FOUND') ? 404 : 400, message };
};

export function createRateLimiter({ windowMs = 60_000, maxRequests = 400 } = {}) {
  const buckets = new Map();
  return (clientKey) => {
    const now = Date.now(), key = clientKey || '127.0.0.1', e = buckets.get(key);
    if (!e || now > e.resetAt) { if (buckets.size > 1024) buckets.clear(); buckets.set(key, { count: 1, resetAt: now + windowMs }); return true; }
    return ++e.count <= maxRequests;
  };
}
`,
      'src/domain.mjs': `import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoundedCache } from './cache.mjs';
import { appendChainedAuditLog, ensureAuditChainSchema, lockDatabaseFilePermissions, verifyAuditChain } from './data-security.mjs';
import { createOutboxBus, runInTransaction } from './resilience.mjs';
export { verifyAuditChain };

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_STATUSES = new Set(['active', 'in_progress', 'completed']);
const dbCaches = new WeakMap();
export const domainEvents = createOutboxBus();
const getCache = (db) => dbCaches.get(db) ?? (dbCaches.set(db, createBoundedCache({ maxEntries: 256, defaultTtlMs: 10_000 })), dbCaches.get(db));
const hydrate = (r) => ({ id: r.id, title: r.title, status: r.status, payload: JSON.parse(r.payload_json || '{}'), createdAt: r.created_at, updatedAt: r.updated_at });

export function openAppDb(dbPath = path.resolve(ROOT_DIR, 'data/app.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(fs.readFileSync(path.resolve(ROOT_DIR, 'migrations/001_init.sql'), 'utf8'));
  ensureAuditChainSchema(db);
  lockDatabaseFilePermissions(dbPath, db);
  return db;
}

export function createItem(db, title, payload = {}) {
  const cleanTitle = String(title ?? '').trim();
  if (!cleanTitle) {
    throw new Error('VALIDATION_ERROR: title is required');
  }
  const now = new Date().toISOString(), id = crypto.randomUUID();
  runInTransaction(db, () => {
    db.prepare('INSERT INTO items (id, title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, cleanTitle, 'active', JSON.stringify(payload), now, now);
    appendChainedAuditLog(db, { itemId: id, action: 'ITEM_CREATED', createdAt: now });
  });
  getCache(db).invalidateByPrefix('items:');
  const created = { id, title: cleanTitle, status: 'active', payload, createdAt: now, updatedAt: now };
  domainEvents.publish('item.created', created);
  return created;
}

export function listItems(db, options = {}) {
  const limit = Math.min(200, Math.max(1, Number(options.limit ?? 100)));
  const cursor = typeof options.cursor === 'string' && options.cursor ? options.cursor : '';
  return getCache(db).getOrLoad(\`items:list:\${limit}:\${cursor}\`, () => (cursor
    ? db.prepare('SELECT id, title, status, payload_json, created_at, updated_at FROM items WHERE created_at < ? ORDER BY created_at DESC LIMIT ?').all(cursor, limit)
    : db.prepare('SELECT id, title, status, payload_json, created_at, updated_at FROM items ORDER BY created_at DESC LIMIT ?').all(limit)
  ).map(hydrate));
}

export function getItem(db, id) {
  const cleanId = String(id ?? '');
  return getCache(db).getOrLoad(\`items:byId:\${cleanId}\`, () => {
    const row = db.prepare('SELECT id, title, status, payload_json, created_at, updated_at FROM items WHERE id = ?').get(cleanId);
    return row ? hydrate(row) : null;
  });
}

export function updateItemStatus(db, id, status) {
  const nextStatus = String(status ?? '').trim();
  if (!ALLOWED_STATUSES.has(nextStatus)) throw new Error('VALIDATION_ERROR: invalid status transition');
  const existing = getItem(db, id);
  if (!existing) throw new Error('NOT_FOUND: item does not exist');
  const now = new Date().toISOString();
  runInTransaction(db, () => {
    db.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, now, existing.id);
    appendChainedAuditLog(db, { itemId: existing.id, action: \`STATUS_\${nextStatus.toUpperCase()}\`, createdAt: now });
  });
  getCache(db).invalidateByPrefix('items:');
  const updated = { ...existing, status: nextStatus, updatedAt: now };
  domainEvents.publish('item.status_changed', updated);
  return updated;
}
`,
      'public/styles.css': `*{box-sizing:border-box}body{margin:0;font-family:var(--ff-font-body);background:var(--ff-color-bg);color:var(--ff-color-text);line-height:1.55;-webkit-font-smoothing:antialiased}main{max-width:760px;margin:28px auto;padding:22px;background:var(--ff-color-surface);border:1px solid var(--ff-color-border);border-radius:var(--ff-radius);box-shadow:var(--ff-shadow)}h1{font-family:var(--ff-font-heading);letter-spacing:-0.02em;margin:0 0 14px;font-size:clamp(1.25rem,2vw,1.5rem)}form{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin:14px 0 18px}label{font-size:12px;font-weight:600;color:var(--ff-color-text-muted);display:block;width:100%}input{flex:1;min-width:200px;padding:9px 12px;border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);background:var(--ff-color-bg);color:var(--ff-color-text);font-size:14px}button{padding:9px 16px;border:1px solid var(--ff-color-primary);border-radius:var(--ff-radius-inner);background:var(--ff-color-primary);color:var(--ff-color-on-primary);font-weight:600;font-size:14px;cursor:pointer;transition:transform var(--ff-duration-fast) var(--ff-ease),opacity var(--ff-duration-fast) var(--ff-ease)}button:active{transform:scale(var(--ff-press-scale))}button:disabled{opacity:.55;cursor:not-allowed}input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--ff-color-primary);outline-offset:2px}ul{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px}li{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);background:var(--ff-color-bg);transition:border-color var(--ff-duration-fast) var(--ff-ease)}li:hover{border-color:var(--ff-color-primary)}.item-link,#back-link{color:var(--ff-color-text);font-weight:600;text-decoration:none}.item-link:hover,#back-link:hover{color:var(--ff-color-primary);text-decoration:underline}.item-status,#detail-status{font-size:12px;color:var(--ff-color-accent);font-weight:600;font-variant-numeric:tabular-nums}#net-status,#detail-feedback{font-size:13px;color:var(--ff-color-accent);min-height:18px;margin-bottom:6px}.empty-hint{padding:16px;text-align:center;font-size:13px;color:var(--ff-color-text-muted);border:1px dashed var(--ff-color-border);border-radius:var(--ff-radius-inner)}@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:.01ms!important}}\n`,
      'public/api-client.js': `let fallbackSeq = 0;
const nextTraceId = () => {
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  if (typeof crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  fallbackSeq += 1;
  return \`req-\${Date.now().toString(36)}-\${fallbackSeq.toString(36).padStart(6, '0')}\`;
};
async function sha256Hex(text) {
  try {
    if (!globalThis.crypto?.subtle) return '';
    const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}
export async function requestApiJson(path, { method = 'GET', body, idempotencyKey, timeoutMs = 8000 } = {}) {
  const upperMethod = method.toUpperCase();
  const isMutating = upperMethod !== 'GET' && upperMethod !== 'HEAD';
  const rawBody = body !== undefined ? JSON.stringify(body) : undefined;
  const headers = { 'x-request-id': nextTraceId() };
  if (rawBody !== undefined) headers['content-type'] = 'application/json';
  if (isMutating) {
    headers['idempotency-key'] = idempotencyKey || nextTraceId();
    headers['x-timestamp'] = String(Date.now());
    headers['x-nonce'] = nextTraceId();
    const digest = await sha256Hex(rawBody ?? '');
    if (digest) headers['x-payload-hash'] = digest;
  }
  const res = await fetch(path, { method: upperMethod, headers, body: rawBody, signal: AbortSignal.timeout(timeoutMs) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || \`请求失败 (\${res.status})\`);
  return data;
}
`,
      'public/state.js': `import { requestApiJson } from './api-client.js';
const VALID_PHASES = new Set(['idle', 'loading', 'ready', 'empty', 'submitting', 'error']);

export function createAppStore(initial = {}) {
  let state = { phase: 'idle', items: [], message: '', ...initial };
  const listeners = new Set();
  let inflight = null;
  const notify = () => { const snap = structuredClone(state); for (const fn of listeners) fn(snap); };
  function transition(nextPhase, patch = {}) {
    if (!VALID_PHASES.has(nextPhase)) throw new Error(\`Invalid UI state transition: \${nextPhase}\`);
    state = { ...state, ...patch, phase: nextPhase }; notify();
  }
  async function fetchItems({ force = false } = {}) {
    if (inflight && !force) return inflight;
    transition('loading', { message: '' });
    inflight = (async () => {
      try {
        const data = await requestApiJson('/api/items');
        const items = Array.isArray(data.items) ? data.items : [];
        transition(items.length > 0 ? 'ready' : 'empty', { items, message: '' });
        return items;
      } catch (err) { transition('error', { message: err instanceof Error ? err.message : '网络异常' }); throw err; }
      finally { inflight = null; }
    })();
    return inflight;
  }
  async function createNewItem(rawTitle) {
    if (state.phase === 'submitting') return null;
    transition('submitting', { message: '' });
    try { const data = await requestApiJson('/api/items', { method: 'POST', body: { title: rawTitle } }); await fetchItems({ force: true }); return data.item; }
    catch (err) { transition('error', { message: err instanceof Error ? err.message : '网络异常' }); return null; }
  }
  async function markItemCompleted(itemId) {
    if (state.phase === 'submitting') return null;
    transition('submitting', { message: '' });
    try { const data = await requestApiJson(\`/api/items/\${encodeURIComponent(itemId)}/status\`, { method: 'PATCH', body: { status: 'completed' } }); transition('ready', { message: '状态已更新' }); return data.item; }
    catch (err) { transition('error', { message: err instanceof Error ? err.message : '网络异常' }); return null; }
  }
  return { subscribe: (fn) => { listeners.add(fn); fn(structuredClone(state)); return () => listeners.delete(fn); }, transition, fetchItems, createNewItem, markItemCompleted, getState: () => structuredClone(state) };
}
`,
      'public/components.js': `export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'textContent') node.textContent = String(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}
export const createStatusBadge = (s) => el('span', { className: 'item-status', textContent: \` [\${s}]\` });
export const createItemRow = (item) => el('li', { 'data-flip-key': item.id }, [el('a', { className: 'item-link', href: \`/items/\${encodeURIComponent(item.id)}\`, textContent: item.title }), createStatusBadge(item.status)]);
export const createEmptyStateNode = (text = '暂无记录，可在上方输入标题创建第一条记录') => el('li', { className: 'empty-hint', textContent: text });
`,
      'public/motion-kit.css': buildMotionKitCss(),
      'public/motion-kit.js': buildMotionKitJs(),
      'public/globe-3d.js': buildGlobe3dJs(),
      'public/webgl-stage.js': buildWebglStageJs(),
      ...(fwPlan.usesBuiltinUiKit ? { 'public/ui-kit.css': buildUiKitCss(), 'public/ui-kit.js': buildUiKitJs() } : {}),
      'public/app.js': `import { createAppStore } from './state.js';
import { createEmptyStateNode, createItemRow } from './components.js';
import { animateFlipLayout, initMotionKit } from './motion-kit.js';

const store = createAppStore();
const $ = (id) => document.getElementById(id);

function mountCollectionView() {
  const form = $('item-form'), input = $('item-title'), btn = $('submit-btn'), statusEl = $('net-status'), listEl = $('item-list');
  if (!form || !input || !btn || !statusEl || !listEl) return;
  store.subscribe((snap) => {
    btn.disabled = snap.phase === 'submitting';
    if (snap.message) statusEl.textContent = snap.message;
    else if (snap.phase === 'ready' || snap.phase === 'empty') statusEl.textContent = '';
    if (snap.phase === 'ready') animateFlipLayout(listEl, () => listEl.replaceChildren(...snap.items.map(createItemRow)));
    else if (snap.phase === 'empty') listEl.replaceChildren(createEmptyStateNode());
  });
  form.addEventListener('submit', async (e) => { e.preventDefault(); if (await store.createNewItem(input.value)) input.value = ''; });
  window.addEventListener('offline', () => store.transition('error', { message: '网络连接已断开' }));
  window.addEventListener('online', () => { store.fetchItems({ force: true }).catch(() => {}); });
  store.fetchItems().catch(() => {});
}

function mountDetailView() {
  const btn = $('btn-complete'), statusEl = $('detail-status'), feedbackEl = $('detail-feedback');
  if (!btn || !statusEl || !feedbackEl) return;
  store.subscribe((snap) => { btn.disabled = snap.phase === 'submitting'; if (snap.message) feedbackEl.textContent = snap.message; });
  btn.addEventListener('click', async () => { const u = btn.dataset.itemId ? await store.markItemCompleted(btn.dataset.itemId) : null; if (u) statusEl.textContent = u.status; });
}

initMotionKit();
mountCollectionView();
mountDetailView();
`,
      'public/index.html': `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="{{APP_TITLE}} — Web Application">
  <title>{{APP_TITLE}}</title>
  <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/motion-kit.css">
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
`,
      'src/server.mjs': `import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hardenHttpServerSockets } from './data-security.mjs';
import { openAppDb, createItem, listItems, getItem, updateItemStatus, domainEvents, verifyAuditChain } from './domain.mjs';
import { SEC_HEADERS, createRateLimiter, escapeHtml, hasSuspiciousPath, mapDomainErrorStatus, readCachedUtf8, readJsonBody, sendCacheableText, sendCachedFile, sendJson } from './http-utils.mjs';
import { createIdempotencyGuard, createObservabilityTracker, createRequestIntegrityGuard } from './resilience.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const STATIC_ASSETS = Object.freeze({
  '/api-client.js': ['api-client.js', 'text/javascript; charset=utf-8'],
  '/state.js': ['state.js', 'text/javascript; charset=utf-8'],
  '/components.js': ['components.js', 'text/javascript; charset=utf-8'],
  '/motion-kit.js': ['motion-kit.js', 'text/javascript; charset=utf-8'],
  '/ui-kit.js': ['ui-kit.js', 'text/javascript; charset=utf-8'],
  '/globe-3d.js': ['globe-3d.js', 'text/javascript; charset=utf-8'],
  '/webgl-stage.js': ['webgl-stage.js', 'text/javascript; charset=utf-8'],
  '/motion-kit.css': ['motion-kit.css', 'text/css; charset=utf-8'],
  '/ui-kit.css': ['ui-kit.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
});
const PUBLIC_MIME = Object.freeze({ '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' });
const FALLBACK_TOKENS = ':root{--ff-color-primary:#1e3a5f;--ff-color-on-primary:#fff;--ff-color-accent:#0d9488;--ff-color-bg:#f6f6f4;--ff-color-surface:#fff;--ff-color-border:#e2e2dd;--ff-color-text:#18181b;--ff-color-text-muted:#52525b;--ff-radius:10px;--ff-radius-inner:6px;--ff-space-section:clamp(56px,7vw,88px);--ff-space-card:24px;--ff-shadow:0 1px 3px rgba(24,24,27,.06);--ff-shadow-card:0 1px 3px rgba(24,24,27,.06);--ff-font-body:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;--ff-font-sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;--ff-font-heading:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;--ff-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--ff-duration-fast:120ms;--ff-duration-base:180ms;--ff-ease:cubic-bezier(.2,0,0,1);--ff-press-scale:.97}';

function tryServePublic(req, res, pathname) {
  if (req.method !== 'GET') return false;
  if (pathname === '/favicon.ico') { res.writeHead(204, SEC_HEADERS); res.end(); return true; }
  if (pathname === '/styles.css') {
    const css = \`\${readCachedUtf8(path.resolve(ROOT_DIR, '.pipeline/design-tokens.css')) ?? FALLBACK_TOKENS}\\n\${readCachedUtf8(path.join(PUBLIC_DIR, 'styles.css')) ?? ''}\`;
    sendCacheableText(req, res, 'text/css; charset=utf-8', css);
    return true;
  }
  if (Object.hasOwn(STATIC_ASSETS, pathname)) {
    const [file, type] = STATIC_ASSETS[pathname];
    if (!sendCachedFile(req, res, path.join(PUBLIC_DIR, file), type)) sendJson(res, 404, { error: 'Asset not found' });
    return true;
  }
  if (!pathname.startsWith('/api/') && pathname !== '/' && !pathname.endsWith('.html')) {
    const mime = PUBLIC_MIME[path.extname(pathname).toLowerCase()];
    const abs = mime ? path.resolve(PUBLIC_DIR, \`.\${pathname}\`) : null;
    if (abs && abs.startsWith(PUBLIC_DIR + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile() && sendCachedFile(req, res, abs, mime)) return true;
  }
  return false;
}

export function createAppServer(dbPath) {
  const db = openAppDb(dbPath);
  const safeTitle = escapeHtml(${JSON.stringify(ctx.projectName)});
  const allowWrite = createRateLimiter({ windowMs: 60_000, maxRequests: 400 });
  const idempotency = createIdempotencyGuard();
  const integrity = createRequestIntegrityGuard();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });

  const server = http.createServer((req, res) => {
    const { isShuttingDown } = obs.beginRequest(req, res);
    req.on('error', () => {});
    if (isShuttingDown) return sendJson(res, 503, { error: 'Service is draining for graceful shutdown' });
    const rawUrl = req.url || '/';
    if (hasSuspiciousPath(rawUrl)) return sendJson(res, 400, { error: 'Invalid request path' });
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const hdrChk = integrity.verifyHeaders(req, res, url.pathname);
    if (!hdrChk.ok) return sendJson(res, hdrChk.status, { code: hdrChk.code, error: hdrChk.error });
    if (req.method === 'GET' && url.pathname === '/robots.txt') {
      return sendCacheableText(req, res, 'text/plain; charset=utf-8', 'User-agent: *\\nDisallow: /api/\\nDisallow: /.pipeline/\\n', 'public, max-age=3600');
    }
    if (tryServePublic(req, res, url.pathname)) return;

    if (req.method === 'GET' && url.pathname === '/api/health') {
      const chain = verifyAuditChain(db, { limit: 64 });
      return sendJson(res, 200, { ok: true, service: '${ctx.slug}', checks: { db: 'up', auditChain: chain.valid ? 'intact' : 'tampered', outboxDlq: domainEvents.stats().dlqCount }, metrics: obs.metrics() });
    }
    if (req.method === 'GET' && url.pathname === '/api/items') {
      return sendJson(res, 200, { items: listItems(db, { limit: url.searchParams.get('limit') ?? undefined, cursor: url.searchParams.get('cursor') ?? undefined }) });
    }
    const itemMatch = url.pathname.match(/^\\/api\\/items\\/([^/]+)$/);
    if (req.method === 'GET' && itemMatch) {
      const found = getItem(db, decodeURIComponent(itemMatch[1]));
      return found ? sendJson(res, 200, { item: found }) : sendJson(res, 404, { error: 'Item not found' });
    }
    const statusMatch = url.pathname.match(/^\\/api\\/items\\/([^/]+)\\/status$/);
    if (req.method === 'PATCH' && statusMatch) {
      if (!allowWrite(req.socket.remoteAddress)) return sendJson(res, 429, { error: 'Too many write requests' });
      return readJsonBody(req, res, (p) => {
        try { sendJson(res, 200, { item: updateItemStatus(db, decodeURIComponent(statusMatch[1]), p.status) }); }
        catch (err) { const e = mapDomainErrorStatus(err); sendJson(res, e.status, { error: e.message }); }
      }, integrity, url.pathname);
    }
    if (req.method === 'POST' && url.pathname === '/api/items') {
      if (!allowWrite(req.socket.remoteAddress)) return sendJson(res, 429, { error: 'Too many write requests' });
      const idemKey = req.headers['idempotency-key'];
      return readJsonBody(req, res, (p) => {
        const replay = idempotency.getReplay(idemKey, p);
        if (replay) return sendJson(res, replay.status, replay.body, replay.conflict ? {} : { 'x-idempotent-replay': '1' });
        try { const body = { item: createItem(db, p.title, p.payload) }; idempotency.recordOutcome(idemKey, 201, body, p); sendJson(res, 201, body); }
        catch (err) { const e = mapDomainErrorStatus(err); sendJson(res, e.status, { error: e.message }); }
      }, integrity, url.pathname);
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const html = (readCachedUtf8(path.join(PUBLIC_DIR, 'index.html')) ?? '').replaceAll('{{APP_TITLE}}', safeTitle);
      return sendCacheableText(req, res, 'text/html; charset=utf-8', html, 'no-cache');
    }
    const detailMatch = url.pathname.match(/^\\/items\\/([^/]+)$/);
    if (req.method === 'GET' && detailMatch) {
      const found = getItem(db, decodeURIComponent(detailMatch[1]));
      if (!found) {
        res.writeHead(404, { ...SEC_HEADERS, 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><html lang="zh-CN"><body><main><h1>记录不存在</h1><a id="back-link" href="/">返回列表</a></main></body></html>');
      }
      return sendCacheableText(req, res, 'text/html; charset=utf-8', \`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>\${escapeHtml(found.title)} - \${safeTitle}</title><link rel="stylesheet" href="/styles.css"></head><body><main><a id="back-link" href="/">返回列表</a><h1 id="detail-title">\${escapeHtml(found.title)}</h1><p>状态：<span id="detail-status">\${escapeHtml(found.status)}</span></p><div id="detail-feedback" role="status" aria-live="polite"></div><button id="btn-complete" type="button" data-item-id="\${escapeHtml(found.id)}">标记完成</button></main><script type="module" src="/app.js"></script></body></html>\`, 'no-cache');
    }
    sendJson(res, 404, { error: 'Not found' });
  });
  hardenHttpServerSockets(server);
  return { server, db };
}

if (import.meta.url === \`file://\${process.argv[1]}\`) {
  const port = Number(process.env.PORT || 3000);
  const { server, db } = createAppServer();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });
  obs.registerGracefulShutdown(server, db);
  server.listen(port, '127.0.0.1', () => obs.logStructured('info', 'HTTP server listening', { port }));
}
`,
      '.pipeline/acceptance-scenarios.json': `${JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'web-business-journey', title: '端到端交互旅程：创建 → 路由跳转详情 → 点击状态流转 → 刷新持久化 → 返回列表', kind: 'browser',
            steps: [
              { action: 'goto', path: '/', note: '打开应用首页' },
              { action: 'fill', selector: '#item-title', value: '业务验收工单-{{uid}}', note: '填写新业务记录标题' },
              { action: 'click', selector: '#submit-btn', note: '点击提交创建记录' },
              { action: 'wait_for', selector: '#item-list', text: '业务验收工单-{{uid}}', note: '验证新记录渲染在列表' },
              { action: 'click', selector: '#item-list a.item-link', note: '点击记录链接跳转详情页' },
              { action: 'assert_url', includes: '/items/', note: '断言浏览器路由跳转到 /items/:id' },
              { action: 'assert_text', selector: '#detail-title', text: '业务验收工单-{{uid}}', note: '断言详情页标题一致' },
              { action: 'assert_text', selector: '#detail-status', text: 'active', note: '断言初始业务状态为 active' },
              { action: 'click', selector: 'role=button[name="标记完成"]', note: '点击「标记完成」触发业务状态流转' },
              { action: 'assert_text', selector: '#detail-status', text: 'completed', note: '断言状态流转为 completed' },
              { action: 'screenshot', name: 'business-detail-completed', note: '留存状态流转完成截图' },
              { action: 'reload', note: '强制刷新页面验证 SQLite 持久化' },
              { action: 'assert_text', selector: '#detail-status', text: 'completed', note: '刷新后状态仍为 completed' },
              { action: 'click', selector: 'role=link[name="返回列表"]', note: '点击返回列表链接' },
              { action: 'assert_text', selector: '#item-list', text: 'completed', note: '返回列表后状态同步展示为 completed' },
            ],
          },
          {
            id: 'web-business-rules-api', title: '核心业务规则与边界约束：状态流转、非法状态拦截、空标题校验与 404 处理', kind: 'api',
            steps: [
              { action: 'api_assert', method: 'POST', path: '/api/items', body: { title: '接口规则测试-{{uid}}' }, expectStatus: 201, expectJsonContains: { 'item.status': 'active' }, saveJsonPath: { from: 'item.id', as: 'orderId' }, note: '创建业务记录并提取 ID' },
              { action: 'api_assert', method: 'PATCH', path: '/api/items/{{orderId}}/status', body: { status: 'completed' }, expectStatus: 200, expectJsonContains: { 'item.status': 'completed' }, note: '合法状态流转 active -> completed' },
              { action: 'api_assert', method: 'GET', path: '/api/items/{{orderId}}', expectStatus: 200, expectJsonContains: { 'item.status': 'completed' }, note: '回查持久化后的最新状态' },
              { action: 'api_assert', method: 'PATCH', path: '/api/items/{{orderId}}/status', body: { status: 'invalid_state' }, expectStatus: 400, note: '拦截非法业务状态流转 (400)' },
              { action: 'api_assert', method: 'POST', path: '/api/items', body: { title: '   ' }, expectStatus: 400, note: '拦截空白标题提交 (400)' },
              { action: 'api_assert', method: 'GET', path: '/api/items/non-existent-record', expectStatus: 404, note: '不存在的资源返回 404' },
            ],
          },
        ],
      }, null, 2)}\n`,
      'tests/e2e-smoke.mjs': `import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';
const { server, db } = createAppServer(path.join(os.tmpdir(), \`ff-e2e-\${Date.now()}.sqlite\`));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = \`http://127.0.0.1:\${server.address().port}\`;
try {
  assert.equal((await fetch(\`\${base}/api/health\`).then((r) => r.json())).ok, true);
  const cssRes = await fetch(\`\${base}/styles.css\`);
  assert.equal(cssRes.status, 200);
  const etag = cssRes.headers.get('etag');
  assert.ok(etag);
  assert.equal((await fetch(\`\${base}/styles.css\`, { headers: { 'if-none-match': etag } })).status, 304);
  assert.equal((await fetch(\`\${base}/api/items\`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Smoke Item' }) })).status, 201);
  const list = await fetch(\`\${base}/api/items\`).then((r) => r.json());
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].title, 'Smoke Item');
  console.log('[e2e-smoke] PASSED health + ETag 304 cache + create + list flow');
} finally { server.close(); db.close(); }
`,
      'scripts/build.mjs': buildManifestScript('build-manifest.json', { profile: 'web-fullstack' }, 'build'),
      'scripts/deploy-stage.mjs': buildStageDeployScript({ environment: 'staging', url: 'http://127.0.0.1:3000' }, 'deploy-stage'),
      'scripts/healthcheck.mjs': buildHealthcheckScript('dist/build-manifest.json', '../src/server.mjs', 'createAppServer', 'ff-health'),
    });
  },
};
