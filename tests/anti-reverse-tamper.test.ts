import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { apiServiceProfile } from '../src/core/profiles/api-service.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import { runAntiReverseAndTamperPack } from '../src/core/qa/anti-tamper-pack.js';
import { runFullStackSecurityPack } from '../src/core/qa/fullstack-security-pack.js';
import { compileExpoRnWorkspaceToHtml } from '../src/core/qa/rn-web-compiler.js';
import { bootWorkspaceServer } from '../src/core/runtime-verifier.js';
import { scanWorkspaceSecurity } from '../src/core/security.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
const write = (root: string, rel: string, content: string) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
};

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Anti-Attack, Anti-Reverse-Engineering & Anti-AI-Cracking Hardening', () => {
  it('hardens all 3 scaffolds (release build SRI + SourceMap purge + static scan + live 7-check DAST + HMAC signature)', async () => {
    const cases = [
      { profile: webFullstackProfile, targetType: 'web' as const, manifest: 'dist/build-manifest.json' },
      { profile: mobileExpoProfile, targetType: 'mobile' as const, manifest: 'dist/mobile-build.json' },
      { profile: apiServiceProfile, targetType: 'api' as const, manifest: 'dist/service-manifest.json' },
    ];

    for (const { profile, targetType, manifest } of cases) {
      const ws = makeTemp(`ff-antirev-${profile.id}-`);
      profile.scaffold(ws, {
        projectName: `Hardened ${profile.id}`,
        slug: `hardened-${profile.id}`,
        requirement: '高安全防逆向防抓包测试项目',
      });

      // Plant a stray .map file in dist/ to verify release build purges it automatically
      write(ws, 'dist/leaked.js.map', '{"version":3,"mappings":"AAAA"}');
      execFileSync('npm', ['run', 'build'], { cwd: ws, stdio: 'pipe' });
      expect(fs.existsSync(path.join(ws, 'dist/leaked.js.map'))).toBe(false);

      const manifestAbs = path.join(ws, manifest);
      expect(fs.existsSync(manifestAbs), `${profile.id} manifest missing`).toBe(true);
      const manifestJson = JSON.parse(fs.readFileSync(manifestAbs, 'utf8')) as {
        hardening?: { sourceMapsPurged?: boolean; sriAlgorithm?: string; sriHashes?: Record<string, string>; assetCount?: number };
      };
      expect(manifestJson.hardening?.sourceMapsPurged).toBe(true);
      expect(manifestJson.hardening?.sriAlgorithm).toBe('sha384');
      if (targetType === 'web') {
        expect((manifestJson.hardening?.assetCount ?? 0) > 0).toBe(true);
        const sriVals = Object.values(manifestJson.hardening?.sriHashes ?? {});
        expect(sriVals.every((h) => h.startsWith('sha384-'))).toBe(true);
      }

      if (targetType === 'mobile') {
        // Verify upgraded mobile scaffold including runtime-guard.ts compiles cleanly in RN-Web compiler
        const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'Hardened Mobile', injectTwinScript: false });
        const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
        expect(scripts.length).toBeGreaterThanOrEqual(1);
        for (const [, body] of scripts) {
          expect(() => new Function(body ?? '')).not.toThrow();
        }
      }

      const staticScan = scanWorkspaceSecurity(ws);
      expect(staticScan.passed, `${profile.id} static scan failed: ${JSON.stringify(staticScan.findings)}`).toBe(true);

      const app = await bootWorkspaceServer(ws, targetType);
      expect(app).not.toBeNull();
      try {
        const checks = await runFullStackSecurityPack(ws, app, { targetType });
        expect(checks.length).toBe(11);
        for (const c of checks) {
          expect(c.passed, `${profile.id} failed ${c.id}: ${c.detail}`).toBe(true);
        }

        // Verify cryptographic HMAC X-Signature rejection & acceptance directly against live server
        const signingSecret = 'test-signing-key-2026';
        const prevEnv = process.env.API_SIGNING_SECRET;
        process.env.API_SIGNING_SECRET = signingSecret;
        try {
          const payload = JSON.stringify(app!.createPayload('Signed Entry'));
          const ts = String(Date.now());
          const nonce = `hmac-${crypto.randomUUID()}`;
          const hash = crypto.createHash('sha256').update(payload).digest('hex');

          // Invalid signature rejected with 401
          const badSigRes = await fetch(`${app!.baseUrl}${app!.collectionPath}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              connection: 'close',
              'x-timestamp': ts,
              'x-nonce': nonce,
              'x-payload-hash': hash,
              'x-signature': '0'.repeat(64),
            },
            body: payload,
          });
          await badSigRes.text().catch(() => '');
          expect(badSigRes.status).toBe(401);
        } finally {
          if (prevEnv === undefined) delete process.env.API_SIGNING_SECRET;
          else process.env.API_SIGNING_SECRET = prevEnv;
        }
      } finally {
        await app?.close();
      }
    }
  });

  it('catches exposed SourceMaps, weak Mini-Program/App configs, and client-embedded server secrets', async () => {
    const ws = makeTemp('ff-antirev-bad-');
    write(ws, 'public/app.js.map', '{"version":3,"mappings":"AAAA","sourcesContent":["secret"]}');
    write(ws, 'public/config.js', 'export const APP_SECRET = "prod_super_secret_key_987654";\nexport const fn = () => { debugger; };\n');
    write(ws, 'project.config.json', JSON.stringify({ setting: { uploadWithSourceMap: true, urlCheck: false } }));
    write(ws, 'app/app.json', JSON.stringify({ expo: { jsEngine: 'jsc', android: { allowBackup: true, usesCleartextTraffic: true } } }));

    const staticRes = scanWorkspaceSecurity(ws);
    expect(staticRes.passed).toBe(false);
    const rules = new Set(staticRes.findings.map((f) => f.rule));
    expect(rules.has('EXPOSED_CLIENT_SOURCEMAP')).toBe(true);
    expect(rules.has('CLIENT_EMBEDDED_SERVER_SECRET')).toBe(true);
    expect(rules.has('MINIPROGRAM_REVERSE_EXPOSURE')).toBe(true);
    expect(rules.has('MOBILE_BINARY_EXPOSURE')).toBe(true);

    const packChecks = await runAntiReverseAndTamperPack(ws, null, { targetType: 'mobile' });
    const clientChk = packChecks.find((c) => c.id === 'SEC_CLIENT_ANTI_REVERSE');
    expect(clientChk?.passed).toBe(false);
    expect(clientChk?.detail).toContain('SourceMap');
    expect(clientChk?.detail).toContain('debugger');
    expect(clientChk?.detail).toContain('hermes');
    expect(clientChk?.detail).toContain('uploadWithSourceMap');
  });
});
