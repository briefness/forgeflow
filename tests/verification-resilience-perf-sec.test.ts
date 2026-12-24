import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { runMobileChecks, validateMobileDeviceEndpoint } from '../src/core/mobile-verifier.js';
import { runRuntimeVerification } from '../src/core/runtime-verifier.js';
import { createForgeFlowServer } from '../src/server/index.js';
import { parseMarkdownBlocks } from '../web/src/lib/markdown.js';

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

function rawRequest(
  port: number,
  method: string,
  rawPath: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: rawPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body })
      );
    });
    req.on('error', reject);
    req.end();
  });
}

describe('Platform & Pipeline 4D Verification: Security DAST, Weak-Network/Offline, Performance & AST Safety', () => {
  it('enforces HTTP security headers, CSP, Clear-Site-Data, path traversal defense, SQLi immunity, and XSS-free Markdown AST', async () => {
    const root = makeTempDir('ff-sec-suite-');
    const staticDir = path.join(root, 'static');
    fs.mkdirSync(staticDir, { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    const app = createForgeFlowServer({
      dbPath: path.join(root, 'sec.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
      staticDir,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. HTML CSP & Companion Security Headers
      const homeRes = await fetch(`${base}/`);
      expect(homeRes.status).toBe(200);
      expect(homeRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(homeRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(homeRes.headers.get('x-frame-options')).toBe('DENY');
      expect(homeRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(homeRes.headers.get('cross-origin-resource-policy')).toBe('same-origin');

      // 2. Logout sets Clear-Site-Data
      const logoutRes = await fetch(`${base}/api/auth/logout`, { method: 'POST' });
      expect(logoutRes.headers.get('clear-site-data')).toContain('"cookies"');

      // 3. Raw URL Path Traversal & Null-Byte Injection blocked
      const trav1 = await rawRequest(port, 'GET', '/%2e%2e/%2e%2e/package.json');
      expect(trav1.status).toBe(400);
      const trav2 = await rawRequest(port, 'GET', '/../../etc/passwd');
      expect(trav2.status).toBe(400);

      // 4. Malformed JSON returns 400 cleanly without crashing
      const badJson = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"name": "unclosed',
      });
      expect(badJson.status).toBe(400);

      // 5. SQL Injection payload in project fields is stored safely via parameterized SQLite queries
      const sqliName = "Proj'); DROP TABLE projects; --";
      const created = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: sqliName,
          requirement: '测试 SQL 注入防护与安全头校验的网站项目',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          autoStart: false,
        }),
      });
      expect(created.status).toBe(201);
      const listAfter = (await fetch(`${base}/api/projects`).then((r) => r.json())) as {
        projects: { name: string }[];
      };
      expect(listAfter.projects[0]?.name).toBe(sqliName);

      // 6. Markdown AST parser treats raw HTML/XSS tags as inert plain text spans
      const blocks = parseMarkdownBlocks('# Title\n<script>alert("xss")</script>\n- **Safe** `<img onerror=1>`');
      expect(blocks[1]?.kind).toBe('paragraph');
      if (blocks[1]?.kind === 'paragraph') {
        expect(blocks[1].spans[0]?.value).toBe('<script>alert("xss")</script>');
      }
    } finally {
      app.server.close();
      app.db.close();
    }
  });

  it('survives Slow-3G chunked requests, mid-upload client disconnect, SSE drop/reconnect, and 40-way concurrency burst', async () => {
    const root = makeTempDir('ff-net-perf-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'net.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Open SSE connection and abruptly destroy socket to simulate sudden network loss
      await new Promise<void>((resolve) => {
        const sseReq = http.get(`${base}/api/events`, (res) => {
          res.once('data', () => {
            res.destroy();
            setTimeout(resolve, 25);
          });
        });
        sseReq.on('error', () => resolve());
      });

      // 2. Abrupt mid-upload POST disconnect (user loses Wi-Fi mid-submission)
      await new Promise<void>((resolve) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/projects',
          headers: { 'content-type': 'application/json' },
        });
        req.on('error', () => resolve());
        req.write('{"name":"HalfSent');
        setTimeout(() => {
          req.destroy();
          setTimeout(resolve, 25);
        }, 15);
      });

      // 3. Slow-3G chunked drip request reassembles cleanly and broadcasts without crashing on dead SSE socket
      const payload = JSON.stringify({
        name: '弱网慢分片项目',
        requirement: '模拟 Slow-3G 分片延迟传输仍能完整创建并运行的网站',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        requireGate1: false,
        requireGate2: false,
      });
      const slowStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            method: 'POST',
            path: '/api/projects',
            headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          }
        );
        req.on('error', reject);
        const parts = [payload.slice(0, 18), payload.slice(18, 60), payload.slice(60)];
        let i = 0;
        const next = () => {
          if (i < parts.length) {
            req.write(parts[i]!);
            i += 1;
            setTimeout(next, 20);
          } else {
            req.end();
          }
        };
        next();
      });
      expect(slowStatus).toBe(201);

      // 4. 40-way concurrent burst performance baseline on ForgeFlow API (after 1 warm-up call)
      await fetch(`${base}/api/meta`);
      const concurrency = 40;
      const latencies: number[] = [];
      let errors = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async (_, i) => {
          const t0 = performance.now();
          const endpoint = i % 3 === 0 ? '/api/health' : i % 3 === 1 ? '/api/meta' : '/api/projects';
          const res = await fetch(`${base}${endpoint}`);
          if (res.status !== 200) errors += 1;
          latencies.push(performance.now() - t0);
        })
      );
      const sorted = latencies.toSorted((a, b) => a - b);
      const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1]!;
      expect(errors).toBe(0);
      expect(p95).toBeLessThan(400);

      // Wait for background run from step 3 to finish cleanly before closing DB
      const projectsList = app.db.listProjects();
      for (const p of projectsList) {
        if (p.latestRunId) await app.orchestrator.waitForRunIdle(p.latestRunId);
      }
    } finally {
      app.server.close();
      app.db.close();
    }
  });

  it('executes S5 4-dimensional runtime verification on generated apps and catches vulnerable servers', async () => {
    const root = makeTempDir('ff-s5-4d-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 's5.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
    });

    try {
      const proj = app.orchestrator.createProject({
        name: '四维验证全栈系统',
        requirement: '生成带交互表单、防 XSS、防 SQLi 与高并发基线的工单网站',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        requireGate1: false,
        requireGate2: false,
      });
      const run = app.orchestrator.startRun(proj.id);
      await app.orchestrator.waitForRunIdle(run.id);

      const detail = app.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('completed');
      expect(detail.verificationReport).not.toBeNull();
      expect(detail.verificationReport!.passed).toBe(true);
      expect(detail.verificationReport!.overallScore).toBeGreaterThanOrEqual(95);
      expect(detail.verificationReport!.dimensions.uiContract.passed).toBe(true);
      expect(detail.verificationReport!.dimensions.uiContract.score).toBe(100);
      expect(detail.verificationReport!.dimensions.securityDast.passed).toBe(true);
      expect(detail.verificationReport!.dimensions.securityDast.score).toBe(100);
      expect(detail.verificationReport!.dimensions.securityDast.passed).toBe(true);
      expect(detail.verificationReport!.dimensions.networkResilience.passed).toBe(true);
      expect(detail.verificationReport!.dimensions.performanceBaseline.passed).toBe(true);
      expect(detail.verificationReport!.performance!.errorRatePercent).toBe(0);

      const reportMd = app.orchestrator.exportRunReportMarkdown(run.id);
      expect(reportMd).toContain('四维运行时验证报告');

      // Negative test: verify S5 runtime-verifier catches an insecure server with stored XSS & missing nosniff
      const vulnDir = makeTempDir('ff-vuln-app-');
      fs.mkdirSync(path.join(vulnDir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(vulnDir, 'src/server.mjs'),
        `import http from 'node:http';
export function createAppServer() {
  const items = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (req.method === 'POST' && req.url === '/api/items') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const parsed = JSON.parse(b);
        items.push(parsed.title);
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    if (req.url === '/api/items') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ items }));
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<main><h1>Bad</h1><form><button>Go</button></form>' + items.join('') + '</main>');
  });
  return { server };
}
`
      );

      const vulnReport = await runRuntimeVerification(vulnDir, 'web');
      expect(vulnReport.passed).toBe(false);
      expect(vulnReport.dimensions.securityDast.passed).toBe(false);
      expect(
        vulnReport.checks.find((c) => c.id === 'DAST_XSS_ESCAPING')?.passed
      ).toBe(false);
      expect(
        vulnReport.checks.find((c) => c.id === 'DAST_SECURITY_HEADERS')?.passed
      ).toBe(false);
    } finally {
      app.server.close();
      app.db.close();
    }
  });

  it('verifies mobile-expo apps across Store config, Maestro<->testID sync, SafeArea/A11y, offline resilience & security, and catches broken mobile apps', async () => {
    const root = makeTempDir('ff-mobile-4d-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'mob.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
    });

    try {
      const proj = app.orchestrator.createProject({
        name: '移动打卡助手 App',
        requirement: '做一个支持 iOS 和 Android 手机端离线打卡与云端同步的移动 App',
        requestedProfileId: 'mobile-expo',
        runnerId: 'builtin-sandbox',
        requireGate1: false,
        requireGate2: false,
      });
      const run = app.orchestrator.startRun(proj.id);
      await app.orchestrator.waitForRunIdle(run.id);

      const detail = app.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('completed');
      expect(detail.verificationReport).not.toBeNull();
      expect(detail.verificationReport!.passed).toBe(true);
      expect(detail.verificationReport!.overallScore).toBeGreaterThanOrEqual(95);
      expect(detail.verificationReport!.dimensions.uiContract.score).toBe(100);
      expect(detail.verificationReport!.dimensions.securityDast.score).toBe(100);
      expect(
        detail.verificationReport!.checks.some((c) => c.id === 'MOBILE_MAESTRO_TESTID_SYNC' && c.passed)
      ).toBe(true);
      expect(
        detail.verificationReport!.checks.some((c) => c.id === 'MOBILE_OFFLINE_RESILIENCE' && c.passed)
      ).toBe(true);
      expect(
        detail.verificationReport!.checks.some((c) => c.id === 'MOBILE_SECURITY_HYGIENE' && c.passed)
      ).toBe(true);
      expect(fs.existsSync(path.join(proj.workspacePath, '.maestro/offline-resilience.yaml'))).toBe(true);

      // Negative test: verify mobile verifier catches broken testID, missing SafeArea/A11y, no timeout/disabled, and AsyncStorage token leak
      const badMob = makeTempDir('ff-bad-mobile-');
      fs.mkdirSync(path.join(badMob, 'app'), { recursive: true });
      fs.mkdirSync(path.join(badMob, '.maestro'), { recursive: true });
      fs.writeFileSync(
        path.join(badMob, 'app/app.json'),
        JSON.stringify({ expo: { name: 'BadApp', slug: 'bad-app', version: '1.0.0', platforms: ['ios'] } })
      );
      fs.writeFileSync(
        path.join(badMob, 'app/App.tsx'),
        `import React from 'react';
import { View, Pressable, Text } from 'react-native';
export default function App() {
  AsyncStorage.setItem('auth_token', 'raw_jwt_123');
  fetch('https://api.example.com/data');
  return <View><Pressable onPress={() => {}}><Text>Go</Text></Pressable></View>;
}
`
      );
      fs.writeFileSync(
        path.join(badMob, '.maestro/smoke-flow.yaml'),
        `appId: com.forgeflow.badapp\n---\n- launchApp\n- tapOn:\n    id: "ghost-btn"\n- assertVisible: "Go"\n`
      );

      const badChecks = await runMobileChecks(badMob);
      expect(badChecks.find((c) => c.id === 'MOBILE_APP_CONFIG')?.passed).toBe(false);
      expect(badChecks.find((c) => c.id === 'MOBILE_MAESTRO_TESTID_SYNC')?.passed).toBe(false);
      expect(badChecks.find((c) => c.id === 'MOBILE_A11Y_SAFEAREA')?.passed).toBe(false);
      expect(badChecks.find((c) => c.id === 'MOBILE_OFFLINE_RESILIENCE')?.passed).toBe(false);
      expect(badChecks.find((c) => c.id === 'MOBILE_SECURITY_HYGIENE')?.passed).toBe(false);
    } finally {
      app.server.close();
      app.db.close();
    }
  });

  it('supports selectable real-device providers (Appium Farm / Cloud Farm / Remote ADB / Auto) with default fallback and strict real-device gate', async () => {
    // 1. Endpoint validation blocks shell injection & invalid host formats
    expect(validateMobileDeviceEndpoint('remote-adb', '192.168.1.50:5555')).toBe('192.168.1.50:5555');
    expect(validateMobileDeviceEndpoint('appium-farm', 'http://127.0.0.1:4723')).toBe('http://127.0.0.1:4723');
    expect(() => validateMobileDeviceEndpoint('remote-adb', '192.168.1.50:5555;rm -rf /')).toThrow();
    expect(() => validateMobileDeviceEndpoint('cloud-farm', 'ftp://invalid.host')).toThrow();

    // 2. Spin up mock Appium Device Farm & Cloud Device Farm servers
    let seenCloudAuth = '';
    let seenFlowCount = 0;
    let cloudShouldFail = false;

    const farmServer = http.createServer((req, res) => {
      if (req.url === '/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ value: { ready: true } }));
      }
      if (req.url === '/device-farm/api/device') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify([{ udid: 'pixel-9-real', name: 'Pixel 9 Pro', offline: false }]));
      }
      if (req.method === 'POST' && req.url === '/runs') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ passed: true, device: 'Pixel 9 Pro', summary: '2/2 flows passed' }));
      }
      if (req.method === 'POST' && req.url === '/cloud/v1/runs') {
        seenCloudAuth = String(req.headers.authorization ?? '');
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const body = JSON.parse(raw) as { flows?: unknown[] };
          seenFlowCount = body.flows?.length ?? 0;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify(
              cloudShouldFail
                ? { passed: false, status: 'failed', summary: 'Offline retry banner missing on iPhone 16' }
                : { passed: true, status: 'passed', device: 'iPhone 16 Pro (Cloud)', reportUrl: 'https://cloud.test/r/1' }
            )
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => farmServer.listen(0, '127.0.0.1', resolve));
    const farmPort = (farmServer.address() as { port: number }).port;
    const farmBase = `http://127.0.0.1:${farmPort}`;

    const root = makeTempDir('ff-mob-providers-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'mp.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
    });

    try {
      // Create mobile project configured with Appium Device Farm
      const proj = app.orchestrator.createProject({
        name: '多真机池适配 App',
        requirement: '支持 Appium Device Farm 与公有云真机测试的移动 App',
        requestedProfileId: 'mobile-expo',
        runnerId: 'builtin-sandbox',
        mobileTestTarget: 'appium-farm',
        mobileDeviceEndpoint: farmBase,
        mobileStrictRealDevice: true,
        requireGate1: false,
        requireGate2: false,
      });
      const run = app.orchestrator.startRun(proj.id);
      await app.orchestrator.waitForRunIdle(run.id);

      const detail = app.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('completed');
      const execCheck = detail.verificationReport!.checks.find((c) => c.id === 'MOBILE_DEVICE_EXECUTION');
      expect(execCheck?.passed).toBe(true);
      expect(execCheck?.detail).toContain('Pixel 9 Pro');

      // Test Cloud Farm adapter with isolated .env.local token
      fs.writeFileSync(
        path.join(proj.workspacePath, '.env.local'),
        'CLOUD_DEVICE_FARM_TOKEN="cf_tok_secret_xyz"\n',
        'utf8'
      );
      const cloudPass = await runMobileChecks(proj.workspacePath, {
        target: 'cloud-farm',
        endpoint: `${farmBase}/cloud/v1/runs`,
        strictRealDevice: true,
      });
      const cloudCheck = cloudPass.find((c) => c.id === 'MOBILE_DEVICE_EXECUTION');
      expect(cloudCheck?.passed).toBe(true);
      expect(seenCloudAuth).toBe('Bearer cf_tok_secret_xyz');
      expect(seenFlowCount).toBe(2);

      // Real cloud device failure MUST fail gate even when strictRealDevice is false
      cloudShouldFail = true;
      const cloudFail = await runMobileChecks(proj.workspacePath, {
        target: 'cloud-farm',
        endpoint: `${farmBase}/cloud/v1/runs`,
        strictRealDevice: false,
      });
      expect(cloudFail.find((c) => c.id === 'MOBILE_DEVICE_EXECUTION')?.passed).toBe(false);

      // Unreachable farm: default (strictRealDevice=false) falls back gracefully; strictRealDevice=true blocks release!
      const fallbackRes = await runMobileChecks(proj.workspacePath, {
        target: 'appium-farm',
        endpoint: 'http://127.0.0.1:1',
        strictRealDevice: false,
      });
      expect(fallbackRes.find((c) => c.id === 'MOBILE_DEVICE_EXECUTION')?.passed).toBe(true);
      expect(fallbackRes.find((c) => c.id === 'MOBILE_DEVICE_EXECUTION')?.detail).toContain('自动启用默认云端契约兜底');

      const strictFailRes = await runMobileChecks(proj.workspacePath, {
        target: 'appium-farm',
        endpoint: 'http://127.0.0.1:1',
        strictRealDevice: true,
      });
      expect(strictFailRes.find((c) => c.id === 'MOBILE_DEVICE_EXECUTION')?.passed).toBe(false);

      // Project settings update persists new mobile target cleanly
      const updated = app.orchestrator.updateProjectSettings(proj.id, {
        mobileTestTarget: 'redroid-docker',
        mobileDeviceEndpoint: 'redroid:5555',
        mobileStrictRealDevice: false,
      });
      expect(updated.mobileTestTarget).toBe('redroid-docker');
      expect(updated.mobileDeviceEndpoint).toBe('redroid:5555');
      expect(updated.mobileStrictRealDevice).toBe(false);
    } finally {
      farmServer.close();
      app.server.close();
      app.db.close();
    }
  });
});
