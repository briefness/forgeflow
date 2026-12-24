import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createForgeFlowServer } from '../src/server/index.js';
import { validateDeployEndpoint } from '../src/core/deploy-adapter.js';
import { ProductionWatchdog } from '../src/core/watchdog.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Day-2 Production Operations: Watchdog, Instant Rollback, Sentry/Alertmanager Intake & AI Auto-Hotfix', () => {
  it('detects post-release outage via Watchdog, auto-rolls back to previous stable Release Tag, runs AI Hotfix and auto-resolves incident', async () => {
    // Simulated live production service that initially returns 200 OK, then starts failing with 500
    let prodHealthy = true;
    const prodServer = http.createServer((_req, res) => {
      if (prodHealthy) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":"DB pool exhausted after v2 traffic spike"}');
      }
    });
    await new Promise<void>((resolve) => prodServer.listen(0, '127.0.0.1', resolve));
    const prodPort = (prodServer.address() as { port: number }).port;
    const prodUrl = `http://127.0.0.1:${prodPort}/api/health`;

    const root = makeTempDir('ff-day2-ops-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ops.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const apiPort = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${apiPort}`;

    try {
      // 1. Ship v1 release (stable baseline)
      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '生产止损演示系统',
          requirement: '带数据库的工单管理网站，支持上线后健康哨兵、秒级回滚与 AI 热修',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          productionUrl: prodUrl,
          autoRollbackOnIncident: true,
          autoHotfixOnIncident: false,
          requireGate1: false,
          requireGate2: false,
        }),
      }).then((r) => r.json())) as {
        project: { id: string; workspacePath: string };
        run: { id: string };
      };
      await app.orchestrator.waitForRunIdle(created.run.id);
      const v1Detail = app.orchestrator.getRunDetail(created.run.id)!;
      expect(v1Detail.run.status, v1Detail.run.errorMessage ?? '').toBe('completed');
      const v1Tag = v1Detail.run.releaseTag!;
      expect(v1Tag).toMatch(/^release\/v1-/);

      // Ship v2 iteration so we have 2 historical Release Tags (v1 stable + v2 latest)
      const runV2 = (await fetch(`${base}/api/projects/${created.project.id}/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ changeRequest: 'v2 新增功能' }),
      }).then((r) => r.json())) as { run: { id: string } };
      await app.orchestrator.waitForRunIdle(runV2.run.id);
      const v2Detail = app.orchestrator.getRunDetail(runV2.run.id)!;
      expect(v2Detail.releaseTags.length).toBeGreaterThanOrEqual(2);

      // 2. Watchdog probes healthy production -> state = 'healthy'
      const healthyProbe = (await fetch(`${base}/api/projects/${created.project.id}/probe`, {
        method: 'POST',
      }).then((r) => r.json())) as { watchdogStatus: { state: string; consecutiveFailures: number } };
      expect(healthyProbe.watchdogStatus.state).toBe('healthy');
      expect(healthyProbe.watchdogStatus.consecutiveFailures).toBe(0);

      // 3. Simulate post-release outage (HTTP 500) -> 3 consecutive failures trigger Watchdog Incident + Auto-Rollback!
      prodHealthy = false;
      const customWatchdog = new ProductionWatchdog(app.db, app.orchestrator, {
        failureThreshold: 3,
      });
      await customWatchdog.probeProjectNow(created.project.id);
      await customWatchdog.probeProjectNow(created.project.id);
      const thirdStatus = await customWatchdog.probeProjectNow(created.project.id);
      expect(thirdStatus.state).toBe('failing');
      expect(thirdStatus.consecutiveFailures).toBe(3);

      const incidentsRes = (await fetch(`${base}/api/projects/${created.project.id}/incidents`).then(
        (r) => r.json()
      )) as {
        incidents: { id: string; source: string; status: string; rollbackTag: string | null }[];
        releaseTags: string[];
      };
      expect(incidentsRes.incidents.length).toBe(1);
      const watchdogInc = incidentsRes.incidents[0]!;
      expect(watchdogInc.source).toBe('watchdog');
      expect(watchdogInc.status).toBe('rolled_back');
      expect(watchdogInc.rollbackTag).toBe(v1Tag);

      // Storm suppression: a 4th consecutive probe failure does NOT create duplicate incidents
      await customWatchdog.probeProjectNow(created.project.id);
      expect(app.db.listIncidentsForProject(created.project.id).length).toBe(1);

      // 4. Launch 1-click AI Hotfix for the incident -> verifies incident context doc & auto-resolves upon S6 completion!
      const hotfixRes = (await fetch(`${base}/api/incidents/${watchdogInc.id}/hotfix`, {
        method: 'POST',
      }).then((r) => r.json())) as {
        incident: { status: string; hotfixRunId: string };
        run: { id: string; iterationNo: number };
      };
      expect(hotfixRes.incident.status).toBe('hotfix_running');
      expect(fs.existsSync(path.join(created.project.workspacePath, '.pipeline/incident-hotfix.md'))).toBe(
        true
      );

      await app.orchestrator.waitForRunIdle(hotfixRes.run.id);

      const finalDetail = app.orchestrator.getRunDetail(hotfixRes.run.id)!;
      expect(finalDetail.run.status).toBe('completed');
      const resolvedInc = finalDetail.incidents.find((i) => i.id === watchdogInc.id)!;
      expect(resolvedInc.status).toBe('resolved');
      expect(resolvedInc.resolvedAt).not.toBeNull();

      // 5. Verify Sentry & Prometheus Alertmanager external webhook normalization + manual instant rollback API
      const sentryRes = (await fetch(`${base}/api/projects/${created.project.id}/incidents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          data: {
            issue: {
              level: 'error',
              title: 'TypeError: Cannot read properties of undefined (reading items)',
              culprit: 'src/server.mjs in handleCreate',
            },
          },
        }),
      }).then((r) => r.json())) as { incident: { id: string; source: string; severity: string } };
      expect(sentryRes.incident.source).toBe('sentry');
      expect(sentryRes.incident.severity).toBe('high');

      const promRes = (await fetch(`${base}/api/projects/${created.project.id}/incidents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          alerts: [
            {
              labels: { alertname: 'High5xxRate', severity: 'critical' },
              annotations: {
                summary: 'HTTP 5xx error rate > 5% for 2m',
                description: 'Endpoint POST /api/items returning 500',
              },
            },
          ],
          autoRollback: false,
        }),
      }).then((r) => r.json())) as { incident: { id: string; source: string; title: string } };
      expect(promRes.incident.source).toBe('alertmanager');
      expect(promRes.incident.title).toContain('HTTP 5xx');

      // Manual 1-click rollback to explicit v1Tag
      const manualRb = (await fetch(`${base}/api/projects/${created.project.id}/rollback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetTag: v1Tag,
          reason: '值班人员手工回滚演练',
          incidentId: promRes.incident.id,
        }),
      }).then((r) => r.json())) as { rolledBackTo: string };
      expect(manualRb.rolledBackTo).toBe(v1Tag);

      // Exported Markdown audit report includes Day-2 incident & rollback history
      const reportMd = app.orchestrator.exportRunReportMarkdown(hotfixRes.run.id);
      expect(reportMd).toContain('线上运维、历史版本与事故闭环记录');
      expect(reportMd).toContain('HTTP 5xx');
    } finally {
      prodServer.close();
      app.server.close();
      app.db.close();
    }
  });

  it('executes real Chrome CDP browser verification (screenshots + offline UI) and triggers webhook-cd deployment adapter with auto productionUrl backfill', async () => {
    // 1. Validate deploy endpoint security guards
    expect(validateDeployEndpoint('webhook-cd', 'https://cd.example.com/deploy')).toBe(
      'https://cd.example.com/deploy'
    );
    expect(validateDeployEndpoint('ssh-docker', 'deploy@203.0.113.10:/srv/app')).toBe(
      'deploy@203.0.113.10:/srv/app'
    );
    expect(() => validateDeployEndpoint('ssh-docker', 'deploy@host:/srv;rm -rf /')).toThrow();
    expect(() => validateDeployEndpoint('webhook-cd', 'ftp://bad.example.com')).toThrow();

    // 2. Spin up mock Cloud CD Webhook server
    const cdPayloads: { env: string; auth: string | undefined; tag: string | null }[] = [];
    let cdPort = 0;
    const cdServer = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, status: 'ok' }));
        return;
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw) as { environment?: string; releaseTag?: string | null };
        cdPayloads.push({
          env: String(body.environment ?? ''),
          auth: req.headers.authorization,
          tag: body.releaseTag ?? null,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            deployedUrl: `http://127.0.0.1:${cdPort}/api/health`,
            message: 'Deployed via Cloud CD',
          })
        );
      });
    });
    await new Promise<void>((resolve) => cdServer.listen(0, '127.0.0.1', resolve));
    cdPort = (cdServer.address() as { port: number }).port;

    const root = makeTempDir('ff-cdp-deploy-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'cd.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const apiPort = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${apiPort}`;

    try {
      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '真浏览器与云部署项目',
          requirement: '通过真实 Chrome CDP 截图验收并推送到云端 CD Webhook 的全栈网站',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          deployTarget: 'webhook-cd',
          deployEndpoint: `http://127.0.0.1:${cdPort}/deploy`,
          requireGate1: false,
          requireGate2: false,
          autoStart: false,
        }),
      }).then((r) => r.json())) as { project: { id: string; workspacePath: string } };

      // Inject DEPLOY_TOKEN into isolated .env.local before starting run
      await fetch(`${base}/api/projects/${created.project.id}/secrets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'DEPLOY_TOKEN', value: 'cd_tok_live_987654' }),
      });

      const started = (await fetch(`${base}/api/projects/${created.project.id}/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }).then((r) => r.json())) as { run: { id: string } };

      await app.orchestrator.waitForRunIdle(started.run.id);

      const detail = app.orchestrator.getRunDetail(started.run.id)!;
      expect(detail.run.status).toBe('completed');

      // Verify both staging and production webhook-cd deployments fired with Bearer token & auto-backfilled productionUrl!
      expect(cdPayloads.some((p) => p.env === 'staging' && p.auth === 'Bearer cd_tok_live_987654')).toBe(true);
      expect(
        cdPayloads.some(
          (p) => p.env === 'production' && p.auth === 'Bearer cd_tok_live_987654' && Boolean(p.tag)
        )
      ).toBe(true);
      expect(detail.project.productionUrl).toBe(`http://127.0.0.1:${cdPort}/api/health`);

      // Verify real Chrome CDP check executed (and if Chrome is installed locally, verify real PNG screenshots served over HTTP!)
      const browserCheck = detail.verificationReport!.checks.find((c) => c.id === 'WEB_REAL_BROWSER_E2E');
      expect(browserCheck?.passed).toBe(true);

      const chromeReady = detectBrowserToolchain(true).available;
      if (chromeReady) {
        expect(detail.screenshots).toContain('web-desktop-screenshot.png');
        expect(detail.screenshots).toContain('web-mobile-screenshot.png');
        expect(
          detail.verificationReport!.checks.find((c) => c.id === 'WEB_BROWSER_OFFLINE_UI')?.passed
        ).toBe(true);

        const pngRes = await fetch(
          `${base}/api/runs/${started.run.id}/screenshots/web-desktop-screenshot.png`
        );
        expect(pngRes.status).toBe(200);
        expect(pngRes.headers.get('content-type')).toBe('image/png');
        const pngBytes = Buffer.from(await pngRes.arrayBuffer());
        // Valid PNG magic header: 89 50 4E 47
        expect(pngBytes.subarray(0, 4).toString('hex')).toBe('89504e47');
      }
    } finally {
      cdServer.close();
      app.server.close();
      app.db.close();
    }
  });
});
