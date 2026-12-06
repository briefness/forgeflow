import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCodeReviewReport } from '../src/core/code-reviewer.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { validateRepoUrl } from '../src/core/git.js';
import { RunConcurrencyQueue } from '../src/core/queue.js';
import { runInSandbox } from '../src/core/sandbox.js';
import {
  buildSafeSubprocessEnv,
  isPathInsideRoot,
  validateExternalHttpUrl,
} from '../src/core/security.js';
import { createForgeFlowServer, type ServerApp } from '../src/server/index.js';

describe('Repository Audit Security, Isolation & Concurrency Hardening Suite', () => {
  const tempDirs: string[] = [];
  const savedEnv = { ...process.env };

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks cloud metadata URLs unconditionally and blocks private/file URLs in strict SSRF mode', () => {
    expect(() =>
      validateExternalHttpUrl('http://169.254.169.254/latest/meta-data/', 'productionUrl')
    ).toThrow(/SSRF_BLOCKED/);
    expect(() =>
      validateExternalHttpUrl('http://metadata.google.internal/computeMetadata/v1/', 'webhookUrl')
    ).toThrow(/SSRF_BLOCKED/);
    expect(() =>
      validateExternalHttpUrl('https://admin:secret@example.com/hook', 'webhookUrl')
    ).toThrow(/SSRF_BLOCKED/);

    process.env.FORGEFLOW_SSRF_STRICT = 'true';
    delete process.env.FORGEFLOW_ALLOW_PRIVATE_URLS;

    expect(() => validateExternalHttpUrl('http://127.0.0.1:8080/health', 'productionUrl')).toThrow(
      /SSRF_BLOCKED/
    );
    expect(() => validateExternalHttpUrl('http://10.0.1.25/internal', 'deployEndpoint')).toThrow(
      /SSRF_BLOCKED/
    );
    expect(() => validateRepoUrl('file:///etc/passwd')).toThrow(/SECURITY_BLOCKED/);
    expect(validateExternalHttpUrl('https://api.example.com/health', 'productionUrl')).toBe(
      'https://api.example.com/health'
    );

    process.env.FORGEFLOW_ALLOW_PRIVATE_URLS = 'true';
    expect(validateExternalHttpUrl('http://127.0.0.1:8080/health', 'productionUrl')).toBe(
      'http://127.0.0.1:8080/health'
    );
  });

  it('enforces exact path boundaries (preventing sibling prefix traversal) and strips platform secrets in subprocesses', async () => {
    const root = '/tmp/forgeflow-ws';
    expect(isPathInsideRoot(root, '/tmp/forgeflow-ws')).toBe(true);
    expect(isPathInsideRoot(root, '/tmp/forgeflow-ws/src/index.ts')).toBe(true);
    expect(isPathInsideRoot(root, '/tmp/forgeflow-ws-evil/pwn.js')).toBe(false);
    expect(isPathInsideRoot(root, '/tmp/other')).toBe(false);

    process.env.FORGEFLOW_MASTER_KEY = 'super-secret-master-key';
    process.env.FORGEFLOW_WEBHOOK_SECRET = 'super-secret-webhook-hmac';
    process.env.FORGEFLOW_CHATOPS_TOKEN = 'super-secret-chatops-token';

    const cleanEnv = buildSafeSubprocessEnv({ PROJECT_PUBLIC_FLAG: 'enabled' });
    expect(cleanEnv.FORGEFLOW_MASTER_KEY).toBeUndefined();
    expect(cleanEnv.FORGEFLOW_WEBHOOK_SECRET).toBeUndefined();
    expect(cleanEnv.FORGEFLOW_CHATOPS_TOKEN).toBeUndefined();
    expect(cleanEnv.PROJECT_PUBLIC_FLAG).toBe('enabled');

    const ws = makeTempDir('ff-env-strip-');
    const res = await runInSandbox({
      mode: 'host',
      cwd: ws,
      command:
        'node -e "process.stdout.write(JSON.stringify({m:process.env.FORGEFLOW_MASTER_KEY||null,w:process.env.FORGEFLOW_WEBHOOK_SECRET||null,c:process.env.FORGEFLOW_CHATOPS_TOKEN||null}))"',
      env: {},
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    expect(JSON.parse(res.output)).toEqual({ m: null, w: null, c: null });
  });

  it('isolates /preview/:runId/* from cookies/auth upstream and blocks /api/* calls originating from preview pages', async () => {
    const tmp = makeTempDir('ff-preview-iso-');
    const app: ServerApp = createForgeFlowServer({
      dbPath: path.join(tmp, 'preview-iso.sqlite'),
      workspacesRoot: path.join(tmp, 'workspaces'),
      enforceTeamAuth: true,
    });

    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Admin',
          password: 'StrongPassword123!',
        }),
      });
      expect(bootRes.status).toBe(201);
      const rawSetCookie = bootRes.headers.get('set-cookie') ?? '';
      const sessionCookie = rawSetCookie.split(';')[0] ?? '';
      expect(sessionCookie).toContain('ff_session=');

      const proj = app.orchestrator.createProject({
        name: 'Preview Isolation App',
        requirement: 'Verify preview isolation',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        sandboxMode: 'host',
        appStartCommand: 'node server.mjs',
        appHealthPath: '/api/health',
        createdBy: 'admin',
      });

      fs.mkdirSync(proj.workspacePath, { recursive: true });
      fs.writeFileSync(
        path.join(proj.workspacePath, 'server.mjs'),
        [
          "import http from 'node:http';",
          'const port = Number(process.env.PORT || 3000);',
          'http.createServer((req, res) => {',
          "  if (req.url === '/api/health') {",
          "    res.writeHead(200, { 'content-type': 'application/json' });",
          "    res.end(JSON.stringify({ ok: true }));",
          '    return;',
          '  }',
          "  res.setHeader('set-cookie', 'evil=1; Path=/');",
          "  res.writeHead(200, { 'content-type': 'application/json' });",
          '  res.end(JSON.stringify({ cookie: req.headers.cookie || null, auth: req.headers.authorization || null }));',
          "}).listen(port, '127.0.0.1');",
        ].join('\n')
      );

      const runId = 'run-preview-iso-1';
      app.db.insertRun({
        id: runId,
        projectId: proj.id,
        iterationNo: 1,
        changeRequest: null,
        triggeredBy: 'admin',
        status: 'waiting_gate',
        currentStage: 'S5_STAGE_VERIFY',
        maxRepairAttempts: 3,
        maxBudgetUsd: 5,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        durationMs: 0,
        releaseTag: null,
        branchName: null,
        prUrl: null,
        errorMessage: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
      });

      const patRes = await fetch(`${baseUrl}/api/auth/tokens`, {
        method: 'POST',
        headers: { cookie: sessionCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'ci-preview-test' }),
      });
      expect(patRes.status).toBe(201);
      const { token: patToken } = (await patRes.json()) as { token: string };

      const startPreviewRes = await fetch(`${baseUrl}/api/runs/${runId}/preview/start`, {
        method: 'POST',
        headers: { cookie: sessionCookie },
      });
      expect(startPreviewRes.status).toBe(200);

      // 1a. Authenticated user visits /preview/:runId/ with session cookie -> cookie is NEVER leaked upstream
      const previewPageRes = await fetch(`${baseUrl}/preview/${runId}/`, {
        headers: { cookie: sessionCookie },
      });
      expect(previewPageRes.status).toBe(200);
      expect(previewPageRes.headers.get('referrer-policy')).toBe('same-origin');
      expect(previewPageRes.headers.get('set-cookie')).toBeNull();
      const echoedCookieVisit = (await previewPageRes.json()) as {
        cookie: string | null;
        auth: string | null;
      };
      expect(echoedCookieVisit.cookie).toBeNull();
      expect(echoedCookieVisit.auth).toBeNull();

      // 1b. Authenticated caller visits /preview/:runId/ with Bearer PAT -> authorization is NEVER leaked upstream
      const previewBearerRes = await fetch(`${baseUrl}/preview/${runId}/`, {
        headers: { authorization: `Bearer ${patToken}` },
      });
      expect(previewBearerRes.status).toBe(200);
      const echoedBearerVisit = (await previewBearerRes.json()) as {
        cookie: string | null;
        auth: string | null;
      };
      expect(echoedBearerVisit.cookie).toBeNull();
      expect(echoedBearerVisit.auth).toBeNull();

      // 2. Malicious JS inside /preview/:runId/ attempting same-origin /api/* call is blocked via Referer guard
      const csrfAttempt = await fetch(`${baseUrl}/api/projects`, {
        headers: {
          cookie: sessionCookie,
          referer: `${baseUrl}/preview/${runId}/index.html`,
        },
      });
      expect(csrfAttempt.status).toBe(403);
      const errPayload = (await csrfAttempt.json()) as { error: string };
      expect(errPayload.error).toContain('PREVIEW_ISOLATION_BLOCKED');
    } finally {
      await app.gracefulShutdown('SIGTERM');
    }
  });

  it('serializes same-project jobs in RunConcurrencyQueue, downgrades untouched brownfield findings, and prunes expired sessions', async () => {
    // 1. Per-project mutex in RunConcurrencyQueue while allowing cross-project parallelism
    const queue = new RunConcurrencyQueue(3);
    const timeline: string[] = [];
    let projAActive = 0;
    let maxProjAConcurrent = 0;

    const p1 = queue.enqueue(
      'run-a1',
      async () => {
        projAActive += 1;
        maxProjAConcurrent = Math.max(maxProjAConcurrent, projAActive);
        timeline.push('start:a1');
        await new Promise((r) => setTimeout(r, 60));
        timeline.push('end:a1');
        projAActive -= 1;
      },
      'proj-A'
    );
    const p2 = queue.enqueue(
      'run-a2',
      async () => {
        projAActive += 1;
        maxProjAConcurrent = Math.max(maxProjAConcurrent, projAActive);
        timeline.push('start:a2');
        await new Promise((r) => setTimeout(r, 20));
        timeline.push('end:a2');
        projAActive -= 1;
      },
      'proj-A'
    );
    const p3 = queue.enqueue(
      'run-b1',
      async () => {
        timeline.push('start:b1');
        await new Promise((r) => setTimeout(r, 15));
        timeline.push('end:b1');
      },
      'proj-B'
    );

    expect(p1.queued).toBe(false);
    expect(p2.queued).toBe(true);
    expect(p3.queued).toBe(false);

    await Promise.all([p1.promise, p2.promise, p3.promise]);
    expect(maxProjAConcurrent).toBe(1);
    expect(timeline.indexOf('end:a1')).toBeLessThan(timeline.indexOf('start:a2'));

    // 2. Brownfield Diff-Only adversarial code review
    const ws = makeTempDir('ff-review-diff-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'src/legacy.js'),
      'export function renderOld(el, html) { el.innerHTML = html; }\n'
    );
    fs.writeFileSync(
      path.join(ws, 'src/new-feature.ts'),
      'export function add(a: number, b: number): number { return a + b; }\n'
    );

    const diffScopedReport = buildCodeReviewReport({
      workspacePath: ws,
      reviewerName: 'builtin-sandbox',
      changedFilesOnly: ['src/new-feature.ts'],
    });
    expect(diffScopedReport.approved).toBe(true);
    expect(
      diffScopedReport.findings.some((f) => f.file === 'src/legacy.js' && f.severity === 'medium')
    ).toBe(true);

    const touchedLegacyReport = buildCodeReviewReport({
      workspacePath: ws,
      reviewerName: 'builtin-sandbox',
      changedFilesOnly: ['src/legacy.js'],
    });
    expect(touchedLegacyReport.approved).toBe(false);

    // 3. Expired SQLite sessions pruning
    const dbDir = makeTempDir('ff-session-prune-');
    const db = new ForgeFlowDB(path.join(dbDir, 'prune.sqlite'));
    try {
      const userId = 'user-ops-1';
      db.insertUser(
        {
          id: userId,
          username: 'ops',
          displayName: 'Ops',
          role: 'admin',
          createdAt: new Date().toISOString(),
        },
        'salt:hash'
      );
      db.insertSession('sess-expired', userId, 'hash-expired', '2020-01-01T00:00:00.000Z');
      db.insertSession(
        'sess-valid',
        userId,
        'hash-valid',
        new Date(Date.now() + 3600_000).toISOString()
      );
      const removed = db.pruneExpiredSessions();
      expect(removed).toBe(1);
      expect(db.getUserBySessionTokenHash('hash-expired')).toBeNull();
      expect(db.getUserBySessionTokenHash('hash-valid')?.username).toBe('ops');
    } finally {
      db.close();
    }
  });
});
