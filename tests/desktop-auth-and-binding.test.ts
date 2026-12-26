import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];
function makeTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.FORGEFLOW_DATA_DIR;
  delete process.env.FORGEFLOW_DESKTOP_TOKEN;
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('macOS Desktop Auth Token & Data Dir Isolation', () => {
  it('enforces X-Desktop-Token / HttpOnly cookie when desktopToken is configured and isolates FORGEFLOW_DATA_DIR', async () => {
    const dataDir = makeTemp('ff-desktop-data-');
    process.env.FORGEFLOW_DATA_DIR = dataDir;
    const token = 'a'.repeat(64);
    const srv = createForgeFlowServer({ desktopToken: token, enforceTeamAuth: false });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      expect(fs.existsSync(path.join(dataDir, 'forgeflow.sqlite'))).toBe(true);

      // 1. /api/health remains accessible for readiness probes
      const healthRes = await fetch(`${base}/api/health`);
      expect(healthRes.status).toBe(200);

      // 2. Unauthenticated API, SSE, and preview calls are blocked with 401
      expect((await fetch(`${base}/api/projects`)).status).toBe(401);
      expect((await fetch(`${base}/api/events`)).status).toBe(401);
      expect((await fetch(`${base}/preview/fake-run/`)).status).toBe(401);

      // 3. Invalid token header is rejected
      expect((await fetch(`${base}/api/projects`, { headers: { 'x-desktop-token': 'wrong' } })).status).toBe(401);

      // 4. Valid X-Desktop-Token header succeeds
      const okHdr = await fetch(`${base}/api/projects`, { headers: { 'x-desktop-token': token } });
      expect(okHdr.status).toBe(200);

      // 5. /desktop-auth rejects bad token (403) and sets HttpOnly SameSite=Strict cookie on valid token (302)
      expect((await fetch(`${base}/desktop-auth?token=bad`, { redirect: 'manual' })).status).toBe(403);

      const authRes = await fetch(`${base}/desktop-auth?token=${token}&next=/`, { redirect: 'manual' });
      expect(authRes.status).toBe(302);
      const setCookie = authRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('ff_desktop_token=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');

      const cookiePair = setCookie.split(';')[0]!;
      const okCookie = await fetch(`${base}/api/projects`, { headers: { cookie: cookiePair } });
      expect(okCookie.status).toBe(200);

      // Open redirect prevention on `next`
      const redirRes = await fetch(`${base}/desktop-auth?token=${token}&next=//evil.example`, { redirect: 'manual' });
      expect(redirRes.headers.get('location')).toBe('/');

      // 6. Dynamic Island Quick Capture POST /api/projects without runnerId auto-resolves default runner
      const quickRes = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'x-desktop-token': token, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '手冲咖啡小程序',
          requirement: '微信小程序：做一个极简手冲咖啡点单系统',
          requestedProfileId: 'auto',
          autoStart: false,
        }),
      });
      expect(quickRes.status).toBe(201);
      const quickJson = (await quickRes.json()) as { project: { id: string; runnerId: string } };
      expect(quickJson.project.runnerId.length).toBeGreaterThan(0);

      // Explicit invalid runnerId is still rejected cleanly
      const badRunnerRes = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'x-desktop-token': token, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad Runner Test',
          requirement: 'Test explicit invalid runner',
          requestedProfileId: 'web-fullstack',
          runnerId: 'nonexistent-runner-xyz',
          autoStart: false,
        }),
      });
      expect(badRunnerRes.status).toBe(400);
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });
});
