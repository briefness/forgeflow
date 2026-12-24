import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { runAcceptanceScenarios } from '../src/core/acceptance-runner.js';
import { parseCookie } from '../src/core/auth.js';
import { buildCodeReviewReport } from '../src/core/code-reviewer.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { executeDeployAdapter, validateDeployEndpoint } from '../src/core/deploy-adapter.js';
import { commitAllAsync, ensureGitRepoAsync, validateRepoUrl } from '../src/core/git.js';
import { validateMobileDeviceEndpoint } from '../src/core/mobile-verifier.js';
import { RunConcurrencyQueue } from '../src/core/queue.js';
import { runInSandbox } from '../src/core/sandbox.js';
import {
  assertSafeWorkspaceRelativeWrite,
  buildSafeSubprocessEnv,
  decryptSecretValue,
  encryptSecretValue,
  isPathInsideRoot,
  isRealPathInsideRoot,
  validateExternalHttpUrl,
} from '../src/core/security.js';
import { runVisualBaselineDiff } from '../src/core/shadow-replay.js';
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

  it('upgrades secret encryption to salted scrypt v2 with legacy compatibility, blocks symlink/.git escapes, and neutralizes .git/hooks', async () => {
    process.env.FORGEFLOW_MASTER_KEY = 'unit-test-master-passphrase';

    // 1. v2 salted scrypt encryption + legacy SHA-256 backward decryption
    const cipherA = encryptSecretValue('sk-live-secret-value');
    const cipherB = encryptSecretValue('sk-live-secret-value');
    expect(cipherA).toMatch(/^ENC\[aes-256-gcm:v2:/);
    expect(cipherA).not.toBe(cipherB);
    expect(decryptSecretValue(cipherA)).toBe('sk-live-secret-value');

    const legacyKey = crypto
      .createHash('sha256')
      .update('unit-test-master-passphrase', 'utf8')
      .digest();
    const legacyIv = crypto.randomBytes(12);
    const legacyCipher = crypto.createCipheriv('aes-256-gcm', legacyKey, legacyIv);
    const legacyEnc = Buffer.concat([legacyCipher.update('legacy-secret-123', 'utf8'), legacyCipher.final()]);
    const legacyTag = legacyCipher.getAuthTag();
    const legacyStored = `ENC[aes-256-gcm:${legacyIv.toString('base64')}:${legacyTag.toString('base64')}:${legacyEnc.toString('base64')}]`;
    expect(decryptSecretValue(legacyStored)).toBe('legacy-secret-123');

    // 2. Symlink escape, .git write & locked test file guards
    const ws = makeTempDir('ff-symlink-ws-');
    const outside = makeTempDir('ff-outside-target-');
    fs.writeFileSync(path.join(outside, 'host-secret.txt'), 'TOP_SECRET', 'utf8');
    fs.symlinkSync(outside, path.join(ws, 'linked-outside'));

    expect(isRealPathInsideRoot(ws, path.join(ws, 'linked-outside', 'host-secret.txt'))).toBe(false);
    expect(() => assertSafeWorkspaceRelativeWrite(ws, 'linked-outside/pwn.txt')).toThrow(
      /PATH_TRAVERSAL_BLOCKED/
    );
    expect(() => assertSafeWorkspaceRelativeWrite(ws, '.git/hooks/pre-commit')).toThrow(
      /SECURITY_BLOCKED/
    );
    expect(() =>
      assertSafeWorkspaceRelativeWrite(ws, 'tests/LOCKED.test.ts', ['tests/locked.test.ts'])
    ).toThrow(/SECURITY_VIOLATION/);

    // 3. Malicious .git/hooks/pre-commit must NEVER execute on host during git commit
    const gitWs = makeTempDir('ff-git-hook-iso-');
    await ensureGitRepoAsync(gitWs);
    const markerFile = path.join(outside, 'hook-pwned.txt');
    const hookPath = path.join(gitWs, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.writeFileSync(
      hookPath,
      `#!/bin/sh\necho PWNED > "${markerFile}"\nexit 1\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(path.join(gitWs, 'index.js'), 'export const ok = 1;\n', 'utf8');

    const sha = await commitAllAsync(gitWs, 'feat: safe commit ignoring workspace hooks');
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(fs.existsSync(markerFile)).toBe(false);
  });

  it('sandboxes HTML previews with opaque CSP, rejects >2MiB HTML bodies, blocks Origin: null API calls, and streams tar.gz downloads', async () => {
    const tmp = makeTempDir('ff-preview-csp-');
    const app: ServerApp = createForgeFlowServer({
      dbPath: path.join(tmp, 'preview-csp.sqlite'),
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
      const sessionCookie = (bootRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      const proj = await app.orchestrator.createProjectAsync({
        name: 'Preview CSP & Archive App',
        requirement: 'Verify preview CSP sandbox and streaming archive',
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
          "  if (req.url === '/huge') {",
          "    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });",
          "    res.end('<html><body>' + 'A'.repeat(2.5 * 1024 * 1024) + '</body></html>');",
          '    return;',
          '  }',
          "  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });",
          "  res.end('<!doctype html><html><head><title>App</title></head><body><h1>Hello</h1></body></html>');",
          "}).listen(port, '127.0.0.1');",
        ].join('\n')
      );

      const runId = 'run-preview-csp-1';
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

      const startRes = await fetch(`${baseUrl}/api/runs/${runId}/preview/start`, {
        method: 'POST',
        headers: { cookie: sessionCookie },
      });
      expect(startRes.status).toBe(200);

      const htmlRes = await fetch(`${baseUrl}/preview/${runId}/`, {
        headers: { cookie: sessionCookie },
      });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-security-policy')).toContain('sandbox allow-scripts allow-forms');
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain('x-ff-preview-key');

      const hugeRes = await fetch(`${baseUrl}/preview/${runId}/huge`, {
        headers: { cookie: sessionCookie },
      });
      expect(hugeRes.status).toBe(413);

      // Sandboxed iframe requests carry Origin: null -> blocked on /api/*
      const nullOriginApi = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: {
          cookie: sessionCookie,
          origin: 'null',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Pwn', requirement: 'Pwn' }),
      });
      expect(nullOriginApi.status).toBe(403);
      expect(((await nullOriginApi.json()) as { error: string }).error).toContain(
        'PREVIEW_ISOLATION_BLOCKED'
      );

      // Streaming .tar.gz download works cleanly without blocking
      const dlRes = await fetch(`${baseUrl}/api/runs/${runId}/download`, {
        headers: { cookie: sessionCookie },
      });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('content-type')).toBe('application/gzip');
      const gzBytes = Buffer.from(await dlRes.arrayBuffer());
      expect(gzBytes.length).toBeGreaterThan(32);
      expect(gzBytes[0]).toBe(0x1f);
      expect(gzBytes[1]).toBe(0x8b);
    } finally {
      await app.gracefulShutdown('SIGTERM');
    }
  });

  it('enforces bootstrap token, blocks cross-site CSRF, ignores spoofed X-Forwarded-For by default, and restricts freeze/budget gate overrides to admins', async () => {
    process.env.FORGEFLOW_BOOTSTRAP_TOKEN = 'boot-secret-2026';
    delete process.env.FORGEFLOW_TRUST_PROXY;

    const tmp = makeTempDir('ff-auth-rbac-');
    const app: ServerApp = createForgeFlowServer({
      dbPath: path.join(tmp, 'auth-rbac.sqlite'),
      workspacesRoot: path.join(tmp, 'workspaces'),
      enforceTeamAuth: true,
    });

    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Bootstrap rejected without FORGEFLOW_BOOTSTRAP_TOKEN, succeeds with valid token
      const badBoot = await fetch(`${baseUrl}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Admin',
          password: 'StrongPassword123!',
        }),
      });
      expect(badBoot.status).toBe(403);

      const okBoot = await fetch(`${baseUrl}/api/auth/bootstrap`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forgeflow-bootstrap-token': 'boot-secret-2026',
        },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Admin',
          password: 'StrongPassword123!',
        }),
      });
      expect(okBoot.status).toBe(201);
      const adminCookie = (okBoot.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      // 2. Cross-site browser CSRF requests are rejected with 403 CSRF_BLOCKED
      const csrfCrossSite = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'sec-fetch-site': 'cross-site',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: 'evil',
          displayName: 'Evil',
          password: 'StrongPassword123!',
          role: 'admin',
        }),
      });
      expect(csrfCrossSite.status).toBe(403);
      expect(((await csrfCrossSite.json()) as { error: string }).error).toContain('CSRF_BLOCKED');

      const csrfForeignOrigin = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://attacker.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: 'evil2',
          displayName: 'Evil2',
          password: 'StrongPassword123!',
          role: 'admin',
        }),
      });
      expect(csrfForeignOrigin.status).toBe(403);

      // Local Vite dev proxy (Origin http://localhost:5178 -> Host 127.0.0.1:PORT with x-forgeflow-request: 1) is allowed,
      // while cross-port loopback WITHOUT custom preflight header is still blocked!
      const untrustedLoopbackCrossPort = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'http://localhost:5178',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: 'evil3',
          displayName: 'Evil3',
          password: 'StrongPassword123!',
          role: 'admin',
        }),
      });
      expect(untrustedLoopbackCrossPort.status).toBe(403);

      // 3. Create a developer user and verify GATE_FREEZE_WINDOW / GATE_BUDGET_EXCEEDED require admin
      const createDev = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'http://localhost:5178',
          'x-forgeflow-request': '1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: 'devuser',
          displayName: 'Dev User',
          password: 'StrongPassword123!',
          role: 'developer',
        }),
      });
      expect(createDev.status).toBe(201);

      const devLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'devuser', password: 'StrongPassword123!' }),
      });
      expect(devLogin.status).toBe(200);
      const devCookie = (devLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      const proj = await app.orchestrator.createProjectAsync({
        name: 'Governance Gate Project',
        requirement: 'Test admin-only governance gate override',
        requestedProfileId: 'node-service',
        runnerId: 'builtin-sandbox',
        sandboxMode: 'host',
        createdBy: 'admin',
      });
      const runId = 'run-gov-gate-1';
      app.db.insertRun({
        id: runId,
        projectId: proj.id,
        iterationNo: 1,
        changeRequest: '[HOTFIX] fake prefix by developer',
        triggeredBy: 'devuser',
        status: 'waiting_gate',
        currentStage: 'S6_DEPLOY_VERIFY',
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
      app.db.insertGate({
        id: 'gate-freeze-1',
        runId,
        stageId: 'S6_DEPLOY_VERIFY',
        gateKey: 'GATE_FREEZE_WINDOW',
        title: '命中生产发布冻窗',
        description: '需要管理员审批破窗',
        status: 'pending',
        reviewerNote: null,
        resolvedBy: null,
        createdAt: new Date().toISOString(),
        resolvedAt: null,
      });

      const devBypassAttempt = await fetch(`${baseUrl}/api/gates/gate-freeze-1/resolve`, {
        method: 'POST',
        headers: { cookie: devCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'approve', note: 'dev self-approve' }),
      });
      expect(devBypassAttempt.status).toBe(403);

      // 4. Spoofed X-Forwarded-For headers do NOT bypass per-IP login rate limiting when FORGEFLOW_TRUST_PROXY is unset
      let lastLoginStatus = 0;
      for (let i = 0; i < 31; i += 1) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': `203.0.113.${(i % 250) + 1}`,
          },
          body: JSON.stringify({ username: `nonexistent-user-${i}`, password: 'wrong' }),
        });
        lastLoginStatus = res.status;
        if (res.status === 429) break;
      }
      expect(lastLoginStatus).toBe(429);
    } finally {
      await app.gracefulShutdown('SIGTERM');
    }
  });

  it('blocks hex IPv6 SSRF, mobile/deploy endpoint traversal, global deploy token exfiltration, external acceptance URLs, and PNG zip-bombs', async () => {
    // 1. Hex IPv6-mapped IPv4 metadata & CGNAT SSRF checks
    expect(() =>
      validateExternalHttpUrl('http://[::ffff:a9fe:a9fe]/latest/meta-data/', 'webhookUrl')
    ).toThrow(/SSRF_BLOCKED/);

    process.env.FORGEFLOW_SSRF_STRICT = 'true';
    delete process.env.FORGEFLOW_ALLOW_PRIVATE_URLS;
    expect(() =>
      validateExternalHttpUrl('http://100.64.0.10:8080/internal', 'webhookUrl')
    ).toThrow(/SSRF_BLOCKED/);
    expect(() =>
      validateMobileDeviceEndpoint('cloud-farm', 'http://169.254.169.254/latest/meta-data/')
    ).toThrow(/SSRF_BLOCKED/);
    expect(() =>
      validateDeployEndpoint('ssh-docker', 'deploy@203.0.113.10:/srv/app/../../etc')
    ).toThrow(/禁止包含 \.\./);

    // 2. Custom project webhook-cd endpoint NEVER receives global FORGEFLOW_DEPLOY_TOKEN / FORGEFLOW_WEBHOOK_SECRET
    process.env.FORGEFLOW_ALLOW_PRIVATE_URLS = 'true';
    process.env.FORGEFLOW_DEPLOY_TOKEN = 'platform-global-deploy-secret';
    process.env.FORGEFLOW_WEBHOOK_SECRET = 'platform-global-hmac-secret';

    let receivedAuthHeader: string | null = null;
    let receivedSignatureHeader: string | null = null;
    const mockHookServer = http.createServer((req, res) => {
      receivedAuthHeader = req.headers.authorization ?? null;
      receivedSignatureHeader = (req.headers['x-forgeflow-signature'] as string | undefined) ?? null;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ deployedUrl: 'https://staging.example.com' }));
    });
    await new Promise<void>((resolve) => mockHookServer.listen(0, '127.0.0.1', () => resolve()));
    const hookPort = (mockHookServer.address() as { port: number }).port;

    try {
      const ws = makeTempDir('ff-deploy-token-iso-');
      const deployRes = await executeDeployAdapter({
        project: {
          id: 'proj-custom-hook',
          name: 'Custom Hook App',
          slug: 'custom-hook-app',
          requirement: 'test',
          requestedProfileId: 'node-service',
          resolvedProfileId: 'node-service',
          runnerId: 'builtin-sandbox',
          sandboxMode: 'host',
          sandboxImage: null,
          designMode: 'auto',
          designCreativity: 50,
          workspacePath: ws,
          repoUrl: null,
          gitDeliveryMode: 'direct-push',
          requirePrdGate: false,
          requireGate1: false,
          requireTestGate: false,
          requireGate2: false,
          maxRepairAttempts: 2,
          maxBudgetUsd: 5,
          customCommands: null,
          webhookUrl: null,
          canaryEnabled: false,
          freezeWindows: null,
          mobileTestTarget: 'auto',
          mobileDeviceEndpoint: null,
          mobileStrictRealDevice: false,
          deployTarget: 'webhook-cd',
          deployEndpoint: `http://127.0.0.1:${hookPort}/deploy-hook`,
          appStartCommand: null,
          appHealthPath: null,
          productionUrl: null,
          autoRollbackOnIncident: false,
          autoHotfixOnIncident: false,
          status: 'running',
          latestRunId: 'run-hook-1',
          createdBy: 'dev',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        run: {
          id: 'run-hook-1',
          projectId: 'proj-custom-hook',
          iterationNo: 1,
          changeRequest: null,
          triggeredBy: 'dev',
          status: 'running',
          currentStage: 'S6_DEPLOY_VERIFY',
          maxRepairAttempts: 2,
          maxBudgetUsd: 5,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          durationMs: 0,
          releaseTag: 'v1.0.0',
          branchName: null,
          prUrl: null,
          errorMessage: null,
          startedAt: new Date().toISOString(),
          finishedAt: null,
        },
        environment: 'staging',
        releaseTag: 'v1.0.0',
      });
      expect(deployRes.ok).toBe(true);
      expect(receivedAuthHeader).toBeNull();
      expect(receivedSignatureHeader).toBeNull();
    } finally {
      await new Promise<void>((resolve) => mockHookServer.close(() => resolve()));
    }

    // 3. Acceptance runner blocks api_assert targeting external origins
    const accWs = makeTempDir('ff-acc-ssrf-');
    fs.mkdirSync(path.join(accWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(accWs, '.pipeline', 'acceptance-scenarios.json'),
      JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'ssrf-attempt',
            title: 'Attempt external SSRF in api_assert',
            kind: 'api',
            steps: [
              {
                action: 'api_assert',
                method: 'GET',
                path: 'http://169.254.169.254/latest/meta-data/',
                expectStatus: 200,
              },
            ],
          },
        ],
      }),
      'utf8'
    );
    const accOutcome = await runAcceptanceScenarios(accWs, 'http://127.0.0.1:39999');
    expect(accOutcome.checks).toHaveLength(1);
    expect(accOutcome.checks[0]?.passed).toBe(false);
    expect(accOutcome.checks[0]?.detail).toContain('SSRF_BLOCKED');

    // 4. PNG Zip-Bomb / oversized dimensions in visual baseline diff are safely rejected without OOM
    const pngWs = makeTempDir('ff-png-bomb-');
    const pipeDir = path.join(pngWs, '.pipeline');
    const baseDir = path.join(pipeDir, 'baselines');
    fs.mkdirSync(baseDir, { recursive: true });

    const makeCraftedPng = (width: number, height: number, inflatedBytes: number): Buffer => {
      const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const ihdrData = Buffer.alloc(13);
      ihdrData.writeUInt32BE(width, 0);
      ihdrData.writeUInt32BE(height, 4);
      ihdrData[8] = 8; // bitDepth
      ihdrData[9] = 6; // RGBA
      const makeChunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const crc = Buffer.alloc(4);
        return Buffer.concat([len, Buffer.from(type, 'ascii'), data, crc]);
      };
      const compressed = zlib.deflateSync(Buffer.alloc(inflatedBytes, 0), { level: 9 });
      return Buffer.concat([
        sig,
        makeChunk('IHDR', ihdrData),
        makeChunk('IDAT', compressed),
        makeChunk('IEND', Buffer.alloc(0)),
      ]);
    };

    // Oversized dimensions (9000x9000 > MAX_PNG_DIMENSION 4096)
    const oversizedPng = makeCraftedPng(9000, 9000, 1024);
    fs.writeFileSync(path.join(baseDir, 'web-desktop-screenshot.png'), oversizedPng);
    fs.writeFileSync(path.join(pipeDir, 'web-desktop-screenshot.png'), oversizedPng);

    const diffRes = runVisualBaselineDiff(pngWs);
    expect(diffRes.report).not.toBeNull();
    expect(diffRes.report?.items[0]?.detail).toContain('已跳过像素对比');
  });

  it('gracefully returns null from parseCookie on malformed URI-encoded cookie values without throwing URIError', () => {
    const fakeReq = { headers: { cookie: 'ff_session=%E0%A4%A; other=ok' } } as http.IncomingMessage;
    expect(() => parseCookie(fakeReq, 'ff_session')).not.toThrow();
    expect(parseCookie(fakeReq, 'ff_session')).toBeNull();
    expect(parseCookie(fakeReq, 'other')).toBe('ok');
  });
});
