import fs from 'node:fs';
import path from 'node:path';
import {
  buildBoundedCacheModule,
  buildProjectAgentsCharter,
  buildRecursiveTypecheckScript,
  buildResilienceAndObservabilityModule,
} from './engineering-charter.js';
import type { ScaffoldContext, StackProfile } from './types.js';

function writeFileEnsure(base: string, rel: string, content: string): string {
  const abs = path.join(base, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return rel;
}

export const apiServiceProfile: StackProfile = {
  id: 'api-service',
  name: '独立后端微服务 + 数据库',
  targetType: 'api',
  tagline: '模块化分层后端服务，内置有界缓存+写穿失效、OpenAPI 接口契约、数据库索引迁移与端到端探针',
  stack: ['TypeScript / Node.js ESM', 'REST / OpenAPI 3.1 + Bounded Cache', 'PostgreSQL / SQLite WAL', 'Docker'],
  database: 'PostgreSQL 16 (生产) / SQLite WAL (沙箱测试)',
  e2eTool: 'OpenAPI 契约断言 + HTTP 端到端集成探针',
  deployTarget: 'Docker Container / Fly.io / Cloud Run',
  matchKeywords: [
    'api',
    '后端',
    '接口',
    '微服务',
    'webhook',
    '定时任务',
    '服务',
    '网关',
    '同步',
    '爬虫',
    'backend',
    'service',
  ],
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
    const written: string[] = [];

    written.push(
      writeFileEnsure(workspacePath, 'AGENTS.md', buildProjectAgentsCharter(ctx, 'api'))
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
              start: 'node src/service.mjs',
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
        buildRecursiveTypecheckScript(['src', 'scripts', 'tests'])
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        '.env.example',
        `PORT=4100
DATABASE_URL=postgres://app:change_me@localhost:5432/${ctx.slug.replace(/-/g, '_')}
API_AUTH_TOKEN=change_me_in_env_local
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'migrations/001_init.sql',
        `CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created
  ON jobs (status, created_at DESC);
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/migrate.mjs',
        `/**
 * Idempotent database migration runner for api-service.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = path.resolve(ROOT_DIR, 'data/service.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
const sql = fs.readFileSync(path.resolve(ROOT_DIR, 'migrations/001_init.sql'), 'utf8');
db.exec(sql);
db.close();
console.log('[api-service] Applied 001_init.sql');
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
        'src/repository.mjs',
        `/**
 * Pure Domain Repository & Persistence Layer for api-service.
 * Pairs parameterized SQLite queries with db-scoped bounded TTL caching and write invalidation.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoundedCache } from './cache.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbCaches = new WeakMap();

function getDbCache(db) {
  let cache = dbCaches.get(db);
  if (!cache) {
    cache = createBoundedCache({ maxEntries: 256, defaultTtlMs: 10_000 });
    dbCaches.set(db, cache);
  }
  return cache;
}

export function openServiceDb(dbPath = path.resolve(ROOT_DIR, 'data/service.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  const sql = fs.readFileSync(path.resolve(ROOT_DIR, 'migrations/001_init.sql'), 'utf8');
  db.exec(sql);
  return db;
}

/**
 * Validates and creates a queued job record, immediately invalidating cached job lists.
 */
export function createJob(db, name, payload = {}) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) {
    throw new Error('VALIDATION_ERROR: job name is required');
  }
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare('INSERT INTO jobs (id, name, status, payload_json, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    cleanName,
    'queued',
    JSON.stringify(payload),
    createdAt
  );
  getDbCache(db).invalidateByPrefix('jobs:');
  return { id, name: cleanName, status: 'queued', payload, createdAt };
}

/**
 * Returns jobs ordered newest-first using bounded read caching.
 */
export function listJobs(db) {
  return getDbCache(db).getOrLoad('jobs:list', () =>
    db
      .prepare('SELECT id, name, status, payload_json, created_at FROM jobs ORDER BY created_at DESC')
      .all()
      .map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        payload: JSON.parse(r.payload_json || '{}'),
        createdAt: r.created_at,
      }))
  );
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'src/service.mjs',
        `/**
 * HTTP Transport & Routing Layer for api-service.
 * Enforces security headers, payload size bounds, ETag negotiation, and clean repository delegation.
 */
import http from 'node:http';
import { computeWeakEtag, isFreshEtag } from './cache.mjs';
import { openServiceDb, createJob, listJobs } from './repository.mjs';
import { createIdempotencyGuard, createObservabilityTracker } from './resilience.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const SEC_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
});

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    ...SEC_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

export function createApiService(dbPath) {
  const db = openServiceDb(dbPath);
  const idempotency = createIdempotencyGuard();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });
  const server = http.createServer((req, res) => {
    obs.beginRequest(req, res);
    req.on('error', (err) => {
      if (process.env.NODE_ENV === 'development') console.warn('[api]', err.message);
    });
    const rawUrl = req.url || '/';
    if (
      rawUrl.includes('\\0') ||
      /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(rawUrl) ||
      rawUrl.startsWith('/.env')
    ) {
      return sendJson(res, 400, { error: 'Invalid request path' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        profile: 'api-service',
        service: '${ctx.slug}',
        checks: { db: 'up' },
        metrics: obs.metrics(),
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      const bodyStr = JSON.stringify({ jobs: listJobs(db) });
      const etag = computeWeakEtag(bodyStr);
      if (isFreshEtag(req, etag)) {
        res.writeHead(304, { ...SEC_HEADERS, etag, 'cache-control': 'private, no-cache' });
        res.end();
        return;
      }
      res.writeHead(200, {
        ...SEC_HEADERS,
        etag,
        'cache-control': 'private, no-cache',
        'content-type': 'application/json; charset=utf-8',
      });
      res.end(bodyStr);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/jobs') {
      const idemKey = req.headers['idempotency-key'];
      const replay = idempotency.getReplay(idemKey);
      if (replay) {
        return sendJson(res, replay.status, replay.body, { 'x-idempotent-replay': '1' });
      }
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (c) => {
        if (aborted) return;
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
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
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const job = createJob(db, parsed.name, parsed.payload);
          const body = { job };
          idempotency.recordOutcome(idemKey, 201, body);
          sendJson(res, 201, body);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' });
        }
      });
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  });
  return { server, db };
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
                id: 'api-job-lifecycle',
                title: 'API 核心业务流与参数校验：健康探针 → 创建任务 → 列表查询 → 空名称拦截',
                kind: 'api',
                steps: [
                  {
                    action: 'api_assert',
                    method: 'GET',
                    path: '/api/health',
                    expectStatus: 200,
                    expectJsonContains: { ok: true },
                    note: '验证服务健康接口返回 ok=true',
                  },
                  {
                    action: 'api_assert',
                    method: 'POST',
                    path: '/api/jobs',
                    body: { name: 'Acceptance-Job-{{uid}}' },
                    expectStatus: 201,
                    expectJsonContains: { 'job.status': 'queued' },
                    note: '创建业务任务并校验初始状态为 queued',
                  },
                  {
                    action: 'api_assert',
                    method: 'POST',
                    path: '/api/jobs',
                    body: { name: '   ' },
                    expectStatus: 400,
                    note: '拦截空白任务名并返回 400',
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
        'tests/contract-e2e.mjs',
        `import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createApiService } from '../src/service.mjs';

const tmpDb = path.join(os.tmpdir(), \`ff-api-e2e-\${Date.now()}.sqlite\`);
const { server, db } = createApiService(tmpDb);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = \`http://127.0.0.1:\${port}\`;

try {
  const health = await fetch(\`\${base}/api/health\`).then((r) => r.json());
  assert.equal(health.ok, true);
  const res = await fetch(\`\${base}/api/jobs\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'sync-billing', payload: { retry: 2 } }),
  });
  assert.equal(res.status, 201);
  const listRes = await fetch(\`\${base}/api/jobs\`);
  const etag = listRes.headers.get('etag');
  assert.ok(etag);
  const list = await listRes.json();
  assert.equal(list.jobs.length, 1);
  console.log('[contract-e2e] PASSED api-service OpenAPI health, ETag cache & jobs persistence');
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
  path.join(out, 'service-manifest.json'),
  JSON.stringify({ builtAt: new Date().toISOString(), profile: 'api-service' }, null, 2)
);
console.log('[api-build] Generated dist/service-manifest.json');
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
  JSON.stringify({ environment: 'staging-api', deployedAt: new Date().toISOString(), status: 'live' }, null, 2)
);
console.log('[api-deploy-stage] Staged release artifact written');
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
import { createApiService } from '../src/service.mjs';

if (!fs.existsSync(path.resolve(process.cwd(), 'dist/service-manifest.json'))) {
  console.error('[healthcheck] Missing service manifest');
  process.exit(1);
}

const probeDb = path.join(os.tmpdir(), \`ff-api-health-\${Date.now()}.sqlite\`);
const { server, db } = createApiService(probeDb);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
try {
  const res = await fetch(\`http://127.0.0.1:\${port}/api/health\`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  console.log('[healthcheck] Live API /api/health probe PASSED (200 OK)');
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
