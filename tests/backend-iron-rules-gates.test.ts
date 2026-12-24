import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAdversarialReviewPrompt,
  isBlockingReviewFinding,
  runDeterministicAdversarialAudit,
} from '../src/core/code-reviewer.js';
import {
  detectOverEngineeredMiddleware,
  evaluateWorkspaceQuality,
} from '../src/core/quality-gate.js';
import { runRuntimeVerification } from '../src/core/runtime-verifier.js';

function makeTmpDir(prefix = 'ff-backend-iron-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Backend Day-1 Iron Rules, On-Demand Middleware & 5-Redline Gatekeeper', () => {
  it('flags err.stack leaks (blocking), unbounded SELECT without LIMIT, and Redis set() without TTL', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'src/server.ts'),
        [
          'export function handleErr(res: any, err: Error) {',
          '  console.error(err.stack);',
          '  return res.json({ error: err.stack });',
          '}',
          'export function listAll(db: any) {',
          '  return db.prepare("SELECT id, title FROM orders ORDER BY created_at DESC").all();',
          '}',
          'export function safeList(db: any) {',
          '  return db.prepare("SELECT id FROM orders LIMIT 50").all();',
          '}',
          'export function countAll(db: any) {',
          '  return db.prepare("SELECT COUNT(*) FROM orders").get();',
          '}',
          'export function badCache(redis: any, k: string, v: string) {',
          '  return redis.set(k, v);',
          '}',
          'export function goodCache(redis: any, k: string, v: string) {',
          '  return redis.set(k, v, "EX", 60);',
          '}',
        ].join('\n'),
        'utf8'
      );

      const findings = runDeterministicAdversarialAudit(ws);
      const stackLeak = findings.find((f) => f.title.includes('err.stack'));
      expect(stackLeak).toBeDefined();
      expect(isBlockingReviewFinding(stackLeak!)).toBe(true);
      expect(findings.some((f) => f.title.includes('LIMIT'))).toBe(true);
      expect(findings.some((f) => f.title.includes('Redis set()'))).toBe(true);

      // Clean version should trigger none of the 3 rules
      fs.writeFileSync(
        path.join(ws, 'src/server.ts'),
        [
          'export function handleErr(res: any, err: Error) {',
          '  console.error(err.stack);',
          '  return res.json({ error: "INTERNAL_ERROR" });',
          '}',
          'export function safeList(db: any) {',
          '  return db.prepare("SELECT id FROM orders LIMIT 50").all();',
          '}',
          'export function countAll(db: any) {',
          '  return db.prepare("SELECT COUNT(*) FROM orders").get();',
          '}',
          'export function goodCache(redis: any, k: string, v: string) {',
          '  return redis.set(k, v, "EX", 60);',
          '}',
        ].join('\n'),
        'utf8'
      );
      const clean = runDeterministicAdversarialAudit(ws);
      expect(clean.some((f) => f.title.includes('err.stack') || f.title.includes('LIMIT') || f.title.includes('Redis set()'))).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('flags half-baked MQ dependency without retry/backoff/DLQ and passes when DLQ/backoff is configured', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'mq-app', dependencies: { bullmq: '^5.0.0' } }), 'utf8');
      fs.writeFileSync(path.join(ws, 'src/worker.ts'), 'export function start() { return "running"; }\n', 'utf8');

      const bad = runDeterministicAdversarialAudit(ws);
      expect(bad.some((f) => f.file === 'package.json' && f.title.includes('DLQ'))).toBe(true);

      fs.writeFileSync(path.join(ws, 'src/worker.ts'), 'export const opts = { attempts: 3, backoff: { type: "exponential" }, deadLetterQueue: "jobs-dlq" };\n', 'utf8');
      const ok = runDeterministicAdversarialAudit(ws);
      expect(ok.some((f) => f.file === 'package.json' && f.title.includes('DLQ'))).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('buildAdversarialReviewPrompt includes BACKEND 5-REDLINE VETO for fullstack and omits it for static showcase', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\nOrder management backend API', 'utf8');
      fs.writeFileSync(path.join(ws, '.pipeline/02-spec.md'), '# Spec\nREST + SQLite', 'utf8');
      expect(buildAdversarialReviewPrompt(ws)).toContain('BACKEND 5-REDLINE VETO');

      fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\n纯前端静态页展示站', 'utf8');
      expect(buildAdversarialReviewPrompt(ws)).not.toContain('BACKEND 5-REDLINE VETO');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('detectOverEngineeredMiddleware blocks heavy MQ/ES without spec trigger and allows when triggered', () => {
    const ws = makeTmpDir();
    try {
      fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'crud', dependencies: { kafkajs: '^2.2.4', '@elastic/elasticsearch': '^8.12.0' } }), 'utf8');
      // Absent PRD/Spec -> zero false positive
      expect(detectOverEngineeredMiddleware(ws, false)).toEqual([]);

      fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# Simple Internal Todo App\nSmall team CRUD list.', 'utf8');
      const blocked = detectOverEngineeredMiddleware(ws, false);
      expect(blocked.filter((i) => i.severity === 'blocker' && i.rule === 'OVER_ENGINEERED_MIDDLEWARE')).toHaveLength(2);

      // With legitimate trigger -> allowed
      fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# High Concurrency Flash Sale\nNeeds kafka message queue and full-text search.', 'utf8');
      expect(detectOverEngineeredMiddleware(ws, false)).toEqual([]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('evaluateWorkspaceQuality warns on MISSING_GRACEFUL_SHUTDOWN and clears when SIGTERM is handled', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/service.mjs'), 'export const ok = true; // /api/health\n', 'utf8');
      const warnCard = evaluateWorkspaceQuality(ws, 'api');
      expect(warnCard.warnings.some((w) => w.rule === 'MISSING_GRACEFUL_SHUTDOWN')).toBe(true);

      fs.writeFileSync(path.join(ws, 'src/service.mjs'), 'export const ok = true; // /api/health\nprocess.once("SIGTERM", () => process.exit(0));\n', 'utf8');
      const okCard = evaluateWorkspaceQuality(ws, 'api');
      expect(okCard.warnings.some((w) => w.rule === 'MISSING_GRACEFUL_SHUTDOWN')).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('S5 runtime-verifier enforces OBS_REQUEST_ID_TRACE on /api/health', async () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'src/service.mjs'),
        `import http from 'node:http';
         export function createApiService() {
           const server = http.createServer((req, res) => {
             res.setHeader('x-content-type-options', 'nosniff');
             res.setHeader('x-request-id', 'trace-12345');
             res.setHeader('content-type', 'application/json');
             if (req.url === '/api/health') { res.writeHead(200); return res.end('{"ok":true}'); }
             res.writeHead(200); res.end('{"jobs":[]}');
           });
           return { server, db: { close() {} } };
         }
         process.once('SIGTERM', () => process.exit(0));`,
        'utf8'
      );
      const passRep = await runRuntimeVerification(ws, 'api');
      expect(passRep.checks.find((c) => c.id === 'OBS_REQUEST_ID_TRACE')?.passed).toBe(true);

      fs.writeFileSync(
        path.join(ws, 'src/service.mjs'),
        `import http from 'node:http';
         export function createApiService() {
           const server = http.createServer((req, res) => {
             res.setHeader('x-content-type-options', 'nosniff');
             res.setHeader('content-type', 'application/json');
             if (req.url === '/api/health') { res.writeHead(200); return res.end('{"ok":true}'); }
             res.writeHead(200); res.end('{"jobs":[]}');
           });
           return { server, db: { close() {} } };
         }
         process.once('SIGTERM', () => process.exit(0));`,
        'utf8'
      );
      const failRep = await runRuntimeVerification(ws, 'api');
      expect(failRep.checks.find((c) => c.id === 'OBS_REQUEST_ID_TRACE')?.passed).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }, 20_000);
});
