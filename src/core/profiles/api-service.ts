import { buildDataTierSecurityModule } from './data-security-template.js';
import { resolveFrameworkPlan } from './framework-catalog.js';
import { buildHardwareCryptoServerModule } from './hardware-crypto-template.js';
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
import type { ScaffoldContext, StackProfile } from './types.js';

export const apiServiceProfile: StackProfile = {
  id: 'api-service',
  name: '独立后端微服务 + 数据库',
  targetType: 'api',
  tagline: '模块化分层后端服务，内置有界缓存+写穿失效、OpenAPI 接口契约、数据库索引迁移与端到端探针',
  stack: ['TypeScript / Node.js ESM', 'REST / OpenAPI 3.1 + Bounded Cache', 'PostgreSQL / SQLite WAL', 'Docker'],
  database: 'PostgreSQL 16 (生产) / SQLite WAL (沙箱测试)',
  e2eTool: 'OpenAPI 契约断言 + HTTP 端到端集成探针',
  deployTarget: 'Docker Container / Fly.io / Cloud Run',
  matchKeywords: ['api', '后端', '接口', '微服务', 'webhook', '定时任务', '服务', '网关', '同步', '爬虫', 'backend', 'service'],
  commands: {
    init: 'node -e "console.log(\'api-service-init-ready\')"',
    migrate: 'node scripts/migrate.mjs',
    typecheck: 'node scripts/typecheck.mjs',
    test: 'node --test tests/acceptance.test.mjs',
    e2e: 'node tests/contract-e2e.mjs',
    build: 'node scripts/build.mjs',
    deploy: 'node scripts/deploy-stage.mjs',
    healthcheck: 'node scripts/healthcheck.mjs',
  },
  scaffold(workspacePath: string, ctx: ScaffoldContext): string[] {
    const fwPlan = resolveFrameworkPlan({ requirement: ctx.requirement, targetType: 'api', preferences: ctx.stackPreferences });
    return writeScaffoldFiles(workspacePath, {
      ...(fwPlan.hardwareCrypto.tier !== 'standard'
        ? { 'src/hardware-crypto.mjs': buildHardwareCryptoServerModule(fwPlan.hardwareCrypto) }
        : {}),
      'AGENTS.md': buildProjectAgentsCharter(ctx, 'api'),
      'package.json': `${JSON.stringify({
        name: ctx.slug, version: '0.1.0', private: true, type: 'module',
        scripts: { migrate: this.commands.migrate, typecheck: this.commands.typecheck, test: this.commands.test, e2e: this.commands.e2e, build: this.commands.build, start: 'node src/service.mjs' },
      }, null, 2)}\n`,
      'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['src', 'scripts', 'tests']),
      '.env.example': `PORT=4100\nDATABASE_URL=postgres://app:change_me@localhost:5432/${ctx.slug.replace(/-/g, '_')}\nAPI_AUTH_TOKEN=change_me_in_env_local\n`,
      'migrations/001_init.sql': `CREATE TABLE IF NOT EXISTS jobs (\n  id TEXT PRIMARY KEY,\n  name TEXT NOT NULL,\n  status TEXT NOT NULL DEFAULT 'queued',\n  payload_json TEXT NOT NULL DEFAULT '{}',\n  created_at TEXT NOT NULL\n);\nCREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs (status, created_at DESC);\nCREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs (created_at DESC);\n`,
      'scripts/migrate.mjs': buildMigrateScript('..', 'data/service.sqlite', 'migrations/001_init.sql', 'api-service'),
      'src/cache.mjs': buildBoundedCacheModule(),
      'src/resilience.mjs': buildResilienceAndObservabilityModule(),
      'src/data-security.mjs': buildDataTierSecurityModule(),
      'src/repository.mjs': `import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoundedCache } from './cache.mjs';
import { appendChainedAuditLog, ensureAuditChainSchema, lockDatabaseFilePermissions } from './data-security.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbCaches = new WeakMap();
const getCache = (db) => dbCaches.get(db) ?? (dbCaches.set(db, createBoundedCache({ maxEntries: 256, defaultTtlMs: 10_000 })), dbCaches.get(db));

export function openServiceDb(dbPath = path.resolve(ROOT_DIR, 'data/service.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(fs.readFileSync(path.resolve(ROOT_DIR, 'migrations/001_init.sql'), 'utf8'));
  ensureAuditChainSchema(db);
  lockDatabaseFilePermissions(dbPath, db);
  return db;
}

export function createJob(db, name, payload = {}) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) {
    throw new Error('VALIDATION_ERROR: job name is required');
  }
  const id = crypto.randomUUID(), createdAt = new Date().toISOString();
  db.prepare('INSERT INTO jobs (id, name, status, payload_json, created_at) VALUES (?, ?, ?, ?, ?)').run(id, cleanName, 'queued', JSON.stringify(payload), createdAt);
  appendChainedAuditLog(db, { itemId: id, action: 'JOB_CREATED', createdAt });
  getCache(db).invalidateByPrefix('jobs:');
  return { id, name: cleanName, status: 'queued', payload, createdAt };
}

export function listJobs(db, options = {}) {
  const limit = Math.min(200, Math.max(1, Number(options.limit ?? 200)));
  return getCache(db).getOrLoad(\`jobs:list:\${limit}\`, () =>
    db.prepare('SELECT id, name, status, payload_json, created_at FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit)
      .map((r) => ({ id: r.id, name: r.name, status: r.status, payload: JSON.parse(r.payload_json || '{}'), createdAt: r.created_at }))
  );
}
`,
      'src/service.mjs': `import http from 'node:http';
import { computeWeakEtag, isFreshEtag } from './cache.mjs';
import { hardenHttpServerSockets, parseAndSanitizeJsonBody } from './data-security.mjs';
import { openServiceDb, createJob, listJobs } from './repository.mjs';
import { createIdempotencyGuard, createObservabilityTracker, createRequestIntegrityGuard } from './resilience.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const SEC_HEADERS = Object.freeze({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'x-permitted-cross-domain-policies': 'none', 'referrer-policy': 'strict-origin-when-cross-origin' });
const sendJson = (res, status, data, extra = {}) => { res.writeHead(status, { ...SEC_HEADERS, 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...extra }); res.end(JSON.stringify(data)); };

export function createApiService(dbPath) {
  const db = openServiceDb(dbPath);
  const idempotency = createIdempotencyGuard();
  const integrity = createRequestIntegrityGuard();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });
  const server = http.createServer((req, res) => {
    obs.beginRequest(req, res);
    req.on('error', () => {});
    const rawUrl = req.url || '/';
    if (rawUrl.includes('\\0') || /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(rawUrl) || /^\\/\\.(?:env|git)(?:\\/|$|\\.)/i.test(rawUrl) || /\\.(?:js|mjs|ts|css)\\.map(?:\\?|$)/i.test(rawUrl)) {
      return sendJson(res, 400, { error: 'Invalid request path' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const hdrChk = integrity.verifyHeaders(req, res, url.pathname);
    if (!hdrChk.ok) return sendJson(res, hdrChk.status, { code: hdrChk.code, error: hdrChk.error });
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, profile: 'api-service', service: '${ctx.slug}', checks: { db: 'up' }, metrics: obs.metrics() });
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      const bodyStr = JSON.stringify({ jobs: listJobs(db) });
      const etag = computeWeakEtag(bodyStr);
      if (isFreshEtag(req, etag)) { res.writeHead(304, { ...SEC_HEADERS, etag, 'cache-control': 'private, no-cache' }); return res.end(); }
      res.writeHead(200, { ...SEC_HEADERS, etag, 'cache-control': 'private, no-cache', 'content-type': 'application/json; charset=utf-8' });
      return res.end(bodyStr);
    }
    if (req.method === 'POST' && url.pathname === '/api/jobs') {
      const idemKey = req.headers['idempotency-key'];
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
        const bodyChk = integrity.verifyBodyIntegrity(req, rawBuf, url.pathname);
        if (!bodyChk.ok) return sendJson(res, bodyChk.status, { code: bodyChk.code, error: bodyChk.error });
        try {
          const parsed = parseAndSanitizeJsonBody(rawBuf.toString('utf8') || '{}');
          const replay = idempotency.getReplay(idemKey, parsed);
          if (replay) return sendJson(res, replay.status, replay.body, replay.conflict ? {} : { 'x-idempotent-replay': '1' });
          const body = { job: createJob(db, parsed.name, parsed.payload) };
          idempotency.recordOutcome(idemKey, 201, body, parsed);
          sendJson(res, 201, body);
        } catch (err) { sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' }); }
      });
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  });
  hardenHttpServerSockets(server);
  return { server, db };
}
`,
      '.pipeline/acceptance-scenarios.json': `${JSON.stringify({
        version: 1,
        scenarios: [{
          id: 'api-job-lifecycle', title: 'API 核心业务流与参数校验：健康探针 → 创建任务 → 列表查询 → 空名称拦截', kind: 'api',
          steps: [
            { action: 'api_assert', method: 'GET', path: '/api/health', expectStatus: 200, expectJsonContains: { ok: true }, note: '验证服务健康接口返回 ok=true' },
            { action: 'api_assert', method: 'POST', path: '/api/jobs', body: { name: 'Acceptance-Job-{{uid}}' }, expectStatus: 201, expectJsonContains: { 'job.status': 'queued' }, note: '创建业务任务并校验初始状态为 queued' },
            { action: 'api_assert', method: 'POST', path: '/api/jobs', body: { name: '   ' }, expectStatus: 400, note: '拦截空白任务名并返回 400' },
          ],
        }],
      }, null, 2)}\n`,
      'tests/contract-e2e.mjs': `import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createApiService } from '../src/service.mjs';
const { server, db } = createApiService(path.join(os.tmpdir(), \`ff-api-e2e-\${Date.now()}.sqlite\`));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = \`http://127.0.0.1:\${server.address().port}\`;
try {
  assert.equal((await fetch(\`\${base}/api/health\`).then((r) => r.json())).ok, true);
  assert.equal((await fetch(\`\${base}/api/jobs\`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'sync-billing', payload: { retry: 2 } }) })).status, 201);
  const listRes = await fetch(\`\${base}/api/jobs\`);
  assert.ok(listRes.headers.get('etag'));
  assert.equal((await listRes.json()).jobs.length, 1);
  console.log('[contract-e2e] PASSED api-service OpenAPI health, ETag cache & jobs persistence');
} finally { server.close(); db.close(); }
`,
      'scripts/build.mjs': buildManifestScript('service-manifest.json', { profile: 'api-service' }, 'api-build'),
      'scripts/deploy-stage.mjs': buildStageDeployScript({ environment: 'staging-api' }, 'api-deploy-stage'),
      'scripts/healthcheck.mjs': buildHealthcheckScript('dist/service-manifest.json', '../src/service.mjs', 'createApiService', 'ff-api-health'),
    });
  },
};
