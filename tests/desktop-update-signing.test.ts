import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCanonicalSigningPayload,
  computeProdDepsSha256,
  generateEd25519Keypair,
  verifyUpdateManifest,
  // @ts-expect-error ESM helper script without .d.ts
} from '../scripts/desktop-update-sign.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('macOS Desktop Remote Update Signing (Route B)', () => {
  it('computes stable prodDepsSha256 independent of dependency key order', () => {
    const a = computeProdDepsSha256({ dependencies: { zod: '^4.6.7', hono: '^5.0.3' } });
    const b = computeProdDepsSha256({ dependencies: { hono: '^5.0.3', zod: '^4.6.7' } });
    const c = computeProdDepsSha256({ dependencies: { hono: '^5.0.4', zod: '^4.6.7' } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('packages, signs, verifies, and rejects tampered tarballs or manifest fields', () => {
    const repoDir = makeTempDir('ff-upd-repo-');
    const outDir = makeTempDir('ff-upd-out-');
    fs.mkdirSync(path.join(repoDir, 'dist/server/server'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'dist/web'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'dist/server/server/index.js'), 'console.log("ok");\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'dist/web/index.html'), '<!doctype html><html></html>\n', 'utf8');
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'forgeflow', version: '1.0.1', dependencies: { hono: '^5.0.3' } }),
      'utf8',
    );

    const pair = generateEd25519Keypair();
    const scriptPath = path.resolve('scripts/desktop-update-sign.mjs');
    execFileSync(
      process.execPath,
      [
        scriptPath,
        'package',
        '--version', '1.0.1',
        '--min-shell', '1.0.0',
        '--download-url', 'https://github.com/briefness/forgeflow/releases/download/v1.0.1/forgeflow-engine-v1.0.1.tar.gz',
        '--shell-url', 'https://github.com/briefness/forgeflow/releases/download/v1.0.1/ForgeFlow-v1.0.1-macos-arm64.zip',
        '--notes', 'hot update test',
        '--repo-root', repoDir,
        '--out-dir', outDir,
      ],
      {
        env: { ...process.env, FORGEFLOW_UPDATE_SIGNING_KEY: pair.privateKeyBase64 },
      },
    );

    const manifestPath = path.join(outDir, 'update-manifest.json');
    const tarballPath = path.join(outDir, 'forgeflow-engine-v1.0.1.tar.gz');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    expect(verifyUpdateManifest(manifest, tarballPath, pair.publicKeyBase64)).toEqual({ ok: true, errors: [] });

    // CLI verify exits 0
    execFileSync(process.execPath, [
      scriptPath, 'verify', '--manifest', manifestPath, '--tarball', tarballPath, '--pubkey', pair.publicKeyBase64,
    ]);

    // Tampering any signed field must fail
    for (const [k, v] of [
      ['version', '1.0.2'],
      ['minShellVersion', '0.9.0'],
      ['prodDepsSha256', '0'.repeat(64)],
      ['downloadUrl', 'https://evil.example/payload.tar.gz'],
    ] as const) {
      const tampered = { ...manifest, [k]: v };
      expect(verifyUpdateManifest(tampered, tarballPath, pair.publicKeyBase64).ok).toBe(false);
    }

    // Wrong public key must fail
    const otherPair = generateEd25519Keypair();
    expect(verifyUpdateManifest(manifest, tarballPath, otherPair.publicKeyBase64).ok).toBe(false);

    // Tampering tarball bytes must fail
    const badTar = path.join(outDir, 'tampered.tar.gz');
    const buf = fs.readFileSync(tarballPath);
    buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 0xff;
    fs.writeFileSync(badTar, buf);
    expect(verifyUpdateManifest(manifest, badTar, pair.publicKeyBase64).ok).toBe(false);

    // Cross-runtime Apple CryptoKit Ed25519 verification on macOS
    if (process.platform === 'darwin') {
      const payloadB64 = Buffer.from(buildCanonicalSigningPayload(manifest), 'utf8').toString('base64');
      const swiftCode = `
import CryptoKit
import Foundation
let rawPub = Data(base64Encoded: "${pair.publicKeyBase64}")!
let sig = Data(base64Encoded: "${manifest.signature}")!
let payload = Data(base64Encoded: "${payloadB64}")!
let pub = try Curve25519.Signing.PublicKey(rawRepresentation: rawPub)
precondition(pub.isValidSignature(sig, for: payload), "CryptoKit verification failed")
print("CRYPTOKIT_ED25519_OK")
`;
      const out = execFileSync('swift', ['-e', swiftCode], { encoding: 'utf8' });
      expect(out).toContain('CRYPTOKIT_ED25519_OK');
    }
  });
});
