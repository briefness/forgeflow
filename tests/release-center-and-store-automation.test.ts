import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { executeDeployAdapter, executeWechatMiniProgramCi } from '../src/core/deploy-adapter.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { encodeQrDataUrl, encodeQrSvg } from '../src/core/qr-svg.js';
import {
  ensureReleaseArtifacts,
  getReleaseSecretPresence,
  loadReleaseConfig,
  prepareLocalRealDeviceTest,
  runReleasePreflight,
  saveCustomAppIcon,
  saveReleaseConfig,
  saveReleaseSecrets,
} from '../src/core/release-center.js';
import {
  buildSafeSubprocessEnv,
  loadProjectEnv,
  saveProjectSecret,
  scanWorkspaceSecurity,
} from '../src/core/security.js';
import { buildTerminalExportFiles } from '../src/core/terminal-exporter.js';
import type { ProjectRecord, RunRecord } from '../src/core/types.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];
function makeTmpDir(prefix = 'ff-rel-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.FORGEFLOW_MASTER_KEY;
  delete process.env.APPLE_ASC_PRIVATE_KEY;
  delete process.env.WECHAT_CI_PRIVATE_KEY;
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeProject(ws: string, overrides?: Partial<ProjectRecord>): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: 'proj-test-1',
    name: 'Pocket Wallet',
    slug: 'pocket-wallet',
    requirement: '开发一个支持扫码记账的移动端 App',
    requestedProfileId: 'mobile-expo',
    resolvedProfileId: 'mobile-expo',
    stackPreferences: null,
    workspacePath: ws,
    runnerId: 'builtin-sandbox',
    sandboxMode: 'host',
    sandboxImage: null,
    customCommands: null,
    designMode: 'auto',
    designCreativity: 50,
    webhookUrl: null,
    repoUrl: null,
    gitDeliveryMode: 'direct-push',
    canaryEnabled: false,
    freezeWindows: null,
    mobileTestTarget: 'auto',
    mobileDeviceEndpoint: null,
    mobileStrictRealDevice: false,
    verificationPolicy: null,
    deployTarget: 'local-sandbox',
    deployEndpoint: null,
    appStartCommand: null,
    appHealthPath: null,
    productionUrl: null,
    autoRollbackOnIncident: true,
    autoHotfixOnIncident: false,
    createdBy: 'test',
    maxRepairAttempts: 5,
    maxBudgetUsd: 5,
    requirePrdGate: false,
    requireGate1: true,
    requireTestGate: false,
    requireGate2: true,
    status: 'completed',
    latestRunId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeRun(projectId: string): RunRecord {
  const now = new Date().toISOString();
  return {
    id: 'run-test-1',
    projectId,
    iterationNo: 1,
    changeRequest: null,
    triggeredBy: 'test',
    status: 'completed',
    currentStage: 'S6_DEPLOY_VERIFY',
    maxRepairAttempts: 5,
    maxBudgetUsd: 5,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    durationMs: 0,
    releaseTag: 'release/v1-test01',
    errorMessage: null,
    startedAt: now,
    finishedAt: now,
  };
}

const SAMPLE_PEM = '-----BEGIN PRIVATE KEY-----\r\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEH\r\nBG0wawIBAQQgTESTKEYLINE2\r\n-----END PRIVATE KEY-----';
const SAMPLE_GOOGLE_JSON = JSON.stringify({
  type: 'service_account',
  client_email: 'play-deploy@demo.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvTEST\n-----END PRIVATE KEY-----\n',
});

describe('Security multiline PEM/JSON secret storage & isolation', () => {
  it('round-trips multiline PEM and JSON secrets cleanly without master key', () => {
    const ws = makeTmpDir();
    saveProjectSecret(ws, 'APPLE_ASC_PRIVATE_KEY', SAMPLE_PEM);
    saveProjectSecret(ws, 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON', SAMPLE_GOOGLE_JSON);
    const loaded = loadProjectEnv(ws);
    expect(loaded.APPLE_ASC_PRIVATE_KEY).toBe(SAMPLE_PEM);
    expect(JSON.parse(loaded.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON!).client_email).toBe('play-deploy@demo.iam.gserviceaccount.com');
  });

  it('round-trips multiline PEM cleanly with AES-256-GCM master key', () => {
    process.env.FORGEFLOW_MASTER_KEY = 'super-strong-test-master-key-2026';
    const ws = makeTmpDir();
    saveProjectSecret(ws, 'WECHAT_CI_PRIVATE_KEY', SAMPLE_PEM);
    const rawFile = fs.readFileSync(path.join(ws, '.env.local'), 'utf8');
    expect(rawFile).toContain('ENC[aes-256-gcm:');
    expect(rawFile).not.toContain('BEGIN PRIVATE KEY');
    expect(loadProjectEnv(ws).WECHAT_CI_PRIVATE_KEY).toBe(SAMPLE_PEM);
  });

  it('strips store credentials from buildSafeSubprocessEnv()', () => {
    process.env.APPLE_ASC_PRIVATE_KEY = 'secret-p8';
    process.env.WECHAT_CI_PRIVATE_KEY = 'secret-wx';
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = 'secret-gp';
    const env = buildSafeSubprocessEnv();
    expect(env.APPLE_ASC_PRIVATE_KEY).toBeUndefined();
    expect(env.WECHAT_CI_PRIVATE_KEY).toBeUndefined();
    expect(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON).toBeUndefined();
  });
});

describe('Zero-dependency SVG QR encoder', () => {
  it('encodes LAN Expo URLs as valid base64 SVG data URLs', () => {
    const svg = encodeQrSvg('exp://192.168.1.42:8081', { size: 220 });
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('<rect');
    expect(svg).toContain('<path');
    const url = encodeQrDataUrl('exp://192.168.1.42:8081', { size: 220 });
    expect(url.startsWith('data:image/svg+xml;base64,')).toBe(true);
    const decoded = Buffer.from(url.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
    expect(decoded).toContain('</svg>');
  });

  it('rejects payloads exceeding version 10 capacity', () => {
    expect(() => encodeQrSvg('x'.repeat(500))).toThrow(/QR_PAYLOAD_TOO_LONG/);
  });
});

describe('Mobile scaffold & Mini-Program exporter completeness', () => {
  it('mobile-expo scaffold emits Expo entry & Apple PrivacyInfo.xcprivacy without un-locked deps', () => {
    const ws = makeTmpDir();
    const files = mobileExpoProfile.scaffold(ws, {
      projectName: 'Pocket Wallet',
      slug: 'pocket-wallet',
      requirement: '开发记账 App',
    });
    expect(files).toContain('app/index.js');
    expect(files).toContain('app/tsconfig.json');
    expect(files).toContain('app/ios/PrivacyInfo.xcprivacy');
    const eas = JSON.parse(fs.readFileSync(path.join(ws, 'app/eas.json'), 'utf8'));
    expect(eas.submit?.production?.android?.track).toBe('internal');
    expect(scanWorkspaceSecurity(ws).findings.filter((f) => f.severity === 'high')).toEqual([]);
  });

  it('terminal-exporter emits complete multi-page Taro & uni-app mini-program bundles', () => {
    const taro = buildTerminalExportFiles({
      projectName: 'Coffee Club',
      slug: 'coffee-club',
      requirement: '做一个咖啡点单微信小程序',
      terminalFormFactor: 'miniprogram',
      frontendFramework: 'taro-miniprogram',
    });
    const taroPaths = new Set(taro.files.map((f) => f.path));
    for (const req of ['config/index.ts', 'babel.config.js', 'tsconfig.json', 'src/app.tsx', 'src/pages/explore/index.tsx', 'src/pages/profile/index.tsx', 'src/components/PrivacyAuthModal.tsx', 'src/services/wx-auth.ts']) {
      expect(taroPaths.has(req)).toBe(true);
    }
    const projCfg = JSON.parse(taro.files.find((f) => f.path === 'project.config.json')!.content);
    expect(projCfg.setting.uploadWithSourceMap).toBe(false);
    expect(projCfg.setting.urlCheck).toBe(true);

    const uni = buildTerminalExportFiles({
      projectName: 'Coffee Club',
      slug: 'coffee-club',
      requirement: '做一个咖啡点单微信小程序',
      terminalFormFactor: 'miniprogram',
      frontendFramework: 'uniapp-miniprogram',
    });
    const uniPaths = new Set(uni.files.map((f) => f.path));
    for (const req of ['vite.config.ts', 'src/manifest.json', 'src/App.vue', 'src/pages/explore/index.vue', 'src/pages/profile/index.vue']) {
      expect(uniPaths.has(req)).toBe(true);
    }
  });
});

describe('Release Center hydration, preflight, validation & fail-closed adapters', () => {
  it('hydrates mobile + miniprogram + auto-HTTPS Compose cleanly with zero high security findings', () => {
    const ws = makeTmpDir();
    const project = makeProject(ws, {
      requirement: '做一个记账 App 和微信小程序',
      deployTarget: 'ssh-docker',
      deployEndpoint: 'deploy@203.0.113.10:/srv/pocket-wallet',
      productionUrl: 'https://api.pocket.example.com',
    });

    const before = runReleasePreflight(ws, project, 'mobile-cross');
    expect(before.ready).toBe(false);
    expect(before.items.some((i) => i.id === 'mobile_pkg' && i.autoFixable)).toBe(true);

    saveReleaseConfig(ws, {
      cloud: { deployTarget: 'ssh-docker', deployEndpoint: 'deploy@203.0.113.10:/srv/pocket-wallet', productionDomain: 'https://api.pocket.example.com', autoHttpsCaddy: true },
      miniprogram: { appId: 'wx1234567890abcdef', version: '1.2.0', apiBaseUrl: 'https://api.pocket.example.com' },
    }, project);

    const { filesWritten } = ensureReleaseArtifacts(ws, project, 'mobile-cross');
    expect(filesWritten).toContain('app/assets/icon.png');
    expect(filesWritten).toContain('app/assets/splash.png');
    expect(filesWritten).toContain('app/ios/PrivacyInfo.xcprivacy');
    expect(filesWritten).toContain('miniprogram/project.config.json');
    expect(filesWritten).toContain('docker-compose.prod.yml');
    expect(filesWritten).toContain('Caddyfile');
    expect(filesWritten).toContain('STORE_SUBMISSION_CHECKLIST.md');

    const icon = PNG.sync.read(fs.readFileSync(path.join(ws, 'app/assets/icon.png')));
    expect(icon.width).toBe(1024);
    expect(icon.height).toBe(1024);

    const after = runReleasePreflight(ws, project, 'mobile-cross');
    expect(after.ready).toBe(true);
    expect(after.score).toBeGreaterThanOrEqual(80);

    const mpCfg = JSON.parse(fs.readFileSync(path.join(ws, 'miniprogram/project.config.json'), 'utf8'));
    expect(mpCfg.appid).toBe('wx1234567890abcdef');
    expect(mpCfg.setting.uploadWithSourceMap).toBe(false);
    expect(mpCfg.setting.urlCheck).toBe(true);

    const sec = scanWorkspaceSecurity(ws);
    expect(sec.findings.filter((f) => f.severity === 'high')).toEqual([]);
  });

  it('rejects touristappid, invalid URLs, invalid PEM, and invalid Google JSON', () => {
    const ws = makeTmpDir();
    const project = makeProject(ws);
    expect(() => saveReleaseConfig(ws, { miniprogram: { appId: 'touristappid' } }, project)).toThrow(/AppID/);
    expect(() => saveReleaseConfig(ws, { cloud: { productionDomain: 'ftp://bad.example.com' } }, project)).toThrow(/生产域名/);
    expect(() => saveReleaseSecrets(ws, { appleAscKey: 'not-a-pem' })).toThrow(/\.p8/);
    expect(() => saveReleaseSecrets(ws, { googlePlayJson: '{"hello":"world"}' })).toThrow(/client_email/);
    expect(() => saveReleaseSecrets(ws, { wechatPrivateKey: 'invalid-key' })).toThrow(/私钥/);
    saveReleaseSecrets(ws, { appleAscKey: SAMPLE_PEM, googlePlayJson: SAMPLE_GOOGLE_JSON });
    expect(getReleaseSecretPresence(ws).appleAscKey).toBe(true);
    expect(getReleaseSecretPresence(ws).googlePlayJson).toBe(true);
  });

  it('fails closed for wechat-miniprogram-ci and eas-build when credentials are missing', async () => {
    const ws = makeTmpDir();
    const project = makeProject(ws, { deployTarget: 'wechat-miniprogram-ci' });
    const wxRes = await executeWechatMiniProgramCi({ workspacePath: ws, project, mode: 'preview' });
    expect(wxRes.ok).toBe(false);
    expect(wxRes.detail).toContain('AppID');

    const easRes = await executeDeployAdapter({
      project: makeProject(ws, { deployTarget: 'eas-build' }),
      run: makeRun(project.id),
      environment: 'production',
    });
    expect(easRes.ok).toBe(false);
    expect(easRes.detail).toContain('EXPO_TOKEN');
  });

  it('prepares local real-device session with QR data URL', async () => {
    const ws = makeTmpDir();
    const project = makeProject(ws);
    const session = await prepareLocalRealDeviceTest(ws, project, { terminalFormFactor: 'mobile-cross' });
    expect(session.qrDataUrl?.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(session.expoUrl).toContain('exp://');
    expect(fs.existsSync(path.join(ws, 'app/package.json'))).toBe(true);
  });

  it('rejects non-PNG uploads in saveCustomAppIcon()', () => {
    const ws = makeTmpDir();
    const fake = `data:image/png;base64,${Buffer.from('not-a-png-file-at-all-1234567890').toString('base64')}`;
    expect(() => saveCustomAppIcon(ws, fake)).toThrow(/PNG/);
  });
});

describe('Release Center REST API routes & RBAC', () => {
  it('supports config save (no secret echo), hydrate, icon upload, real-device QR, and viewer 403', async () => {
    const root = makeTmpDir('ff-srv-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
      enforceTeamAuth: true,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const req = async (p: string, init?: RequestInit & { token?: string }) => {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'x-forgeflow-request': '1',
          ...(init?.token ? { authorization: `Bearer ${init.token}` } : {}),
        };
        const r = await fetch(`${base}${p}`, { ...init, headers });
        return { status: r.status, body: (await r.json()) as Record<string, any> };
      };

      const boot = await req('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'StrongPassword#2026' }),
      });
      expect(boot.status).toBe(201);
      const adminToken = boot.body.token as string;

      const viewerRes = await req('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ username: 'viewer1', displayName: 'Viewer', password: 'ViewerPassword#2026', role: 'viewer' }),
      });
      expect(viewerRes.status).toBe(201);
      const viewerLogin = await req('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'viewer1', password: 'ViewerPassword#2026' }),
      });
      const viewerToken = viewerLogin.body.token as string;

      const created = await req('/api/projects', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          name: 'Store Demo App',
          requirement: '做一个移动端记账 App',
          requestedProfileId: 'mobile-expo',
          runnerId: 'builtin-sandbox',
          autoStart: false,
        }),
      });
      expect(created.status).toBe(201);
      const projectId = created.body.project.id as string;

      // Viewer can read config but cannot mutate or hydrate.
      const vGet = await req(`/api/projects/${projectId}/release/config`, { token: viewerToken });
      expect(vGet.status).toBe(200);
      const vPut = await req(`/api/projects/${projectId}/release/config`, {
        method: 'PUT',
        token: viewerToken,
        body: JSON.stringify({ mobile: { version: '2.0.0' } }),
      });
      expect(vPut.status).toBe(403);
      const vHydrate = await req(`/api/projects/${projectId}/release/hydrate`, { method: 'POST', token: viewerToken });
      expect(vHydrate.status).toBe(403);

      // Admin saves config + secret, verifying secret is never echoed back.
      const putRes = await req(`/api/projects/${projectId}/release/config`, {
        method: 'PUT',
        token: adminToken,
        body: JSON.stringify({
          cloud: { deployTarget: 'ssh-docker', deployEndpoint: 'deploy@203.0.113.10:/srv/demo', productionDomain: 'https://api.demo.example.com' },
          mobile: { bundleId: 'com.demo.storedemo', version: '1.1.0' },
          secrets: { appleAscKey: SAMPLE_PEM, expoToken: 'expo_secret_token_value_123' },
        }),
      });
      expect(putRes.status).toBe(200);
      expect(putRes.body.secretsConfigured.appleAscKey).toBe(true);
      expect(putRes.body.secretsConfigured.expoToken).toBe(true);
      expect(JSON.stringify(putRes.body)).not.toContain('expo_secret_token_value_123');
      expect(JSON.stringify(putRes.body)).not.toContain('BEGIN PRIVATE KEY');

      // Hydrate + real-device session.
      const hy = await req(`/api/projects/${projectId}/release/hydrate`, { method: 'POST', token: adminToken });
      expect(hy.status).toBe(200);
      expect(hy.body.preflight.ready).toBe(true);

      const dev = await req(`/api/projects/${projectId}/release/real-device`, { method: 'POST', token: adminToken, body: JSON.stringify({}) });
      expect(dev.status).toBe(200);
      expect(String(dev.body.session.qrDataUrl)).toMatch(/^data:image\/svg\+xml;base64,/);

      // Icon upload rejects invalid payload and accepts valid PNG.
      const badIcon = await req(`/api/projects/${projectId}/release/icon`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ dataUrl: `data:image/png;base64,${Buffer.from('fake-bytes-1234567890123456').toString('base64')}` }),
      });
      expect(badIcon.status).toBe(400);

      const tinyPng = new PNG({ width: 16, height: 16 });
      const pngB64 = PNG.sync.write(tinyPng).toString('base64');
      const goodIcon = await req(`/api/projects/${projectId}/release/icon`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ dataUrl: `data:image/png;base64,${pngB64}` }),
      });
      expect(goodIcon.status).toBe(200);
      expect(goodIcon.body.state.config.mobile.hasCustomIcon).toBe(true);

      // Sanity check saved config still readable.
      const proj = app.db.getProject(projectId)!;
      expect(loadReleaseConfig(proj.workspacePath, proj).mobile.bundleId).toBe('com.demo.storedemo');
    } finally {
      await app.gracefulShutdown('TEST');
    }
  });
});
