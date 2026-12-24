import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function computeProdDepsSha256(packageJson) {
  const deps = packageJson && typeof packageJson.dependencies === 'object' && packageJson.dependencies !== null
    ? packageJson.dependencies
    : {};
  const sorted = Object.keys(deps).sort().map((k) => [k, String(deps[k])]);
  return crypto.createHash('sha256').update(JSON.stringify(sorted), 'utf8').digest('hex');
}

export function buildCanonicalSigningPayload(manifest) {
  return [
    'forgeflow-update-v1',
    String(manifest.version ?? ''),
    String(manifest.minShellVersion ?? ''),
    String(manifest.prodDepsSha256 ?? ''),
    String(manifest.sha256 ?? ''),
    String(manifest.sizeBytes ?? ''),
    String(manifest.downloadUrl ?? ''),
  ].join('\n');
}

export function generateEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const rawPub = spkiDer.subarray(spkiDer.length - 32);
  const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    publicKeyBase64: rawPub.toString('base64'),
    privateKeyPem: pkcs8Pem,
    privateKeyBase64: Buffer.from(pkcs8Pem, 'utf8').toString('base64'),
  };
}

function loadPrivateKey(rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) throw new Error('Missing Ed25519 private key');
  const pem = trimmed.includes('BEGIN PRIVATE KEY')
    ? trimmed
    : Buffer.from(trimmed, 'base64').toString('utf8');
  return crypto.createPrivateKey({ key: pem, format: 'pem' });
}

function loadPublicKeyFromRawBase64(pubBase64) {
  const raw = Buffer.from(String(pubBase64 ?? '').trim(), 'base64');
  if (raw.length !== 32) {
    throw new Error(`Invalid Ed25519 public key length: expected 32 bytes, got ${raw.length}`);
  }
  // ASN.1 SPKI prefix for Ed25519 (RFC 8410)
  const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
  return crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, raw]),
    format: 'der',
    type: 'spki',
  });
}

export function signUpdatePayload(manifest, privateKeyInput) {
  const key = loadPrivateKey(privateKeyInput);
  const payload = Buffer.from(buildCanonicalSigningPayload(manifest), 'utf8');
  return crypto.sign(null, payload, key).toString('base64');
}

export function verifyUpdateManifest(manifest, tarballPath, publicKeyBase64) {
  const errors = [];
  if (!manifest || manifest.schemaVersion !== 1) {
    errors.push('Unsupported or missing schemaVersion (expected 1)');
  }
  for (const field of ['version', 'minShellVersion', 'prodDepsSha256', 'downloadUrl', 'sha256', 'signature']) {
    if (typeof manifest?.[field] !== 'string' || !manifest[field].trim()) {
      errors.push(`Missing or invalid field: ${field}`);
    }
  }
  if (typeof manifest?.sizeBytes !== 'number' || !Number.isFinite(manifest.sizeBytes) || manifest.sizeBytes <= 0) {
    errors.push('Missing or invalid field: sizeBytes');
  }
  if (errors.length > 0) return { ok: false, errors };

  if (!fs.existsSync(tarballPath)) {
    return { ok: false, errors: [`Tarball not found: ${tarballPath}`] };
  }
  const buf = fs.readFileSync(tarballPath);
  const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
  if (actualSha !== manifest.sha256.toLowerCase()) {
    errors.push(`SHA-256 mismatch: expected ${manifest.sha256}, got ${actualSha}`);
  }
  if (buf.length !== manifest.sizeBytes) {
    errors.push(`Size mismatch: expected ${manifest.sizeBytes}, got ${buf.length}`);
  }

  try {
    const pubKey = loadPublicKeyFromRawBase64(publicKeyBase64);
    const payload = Buffer.from(buildCanonicalSigningPayload(manifest), 'utf8');
    const sig = Buffer.from(manifest.signature, 'base64');
    if (sig.length !== 64 || !crypto.verify(null, payload, pubKey, sig)) {
      errors.push('Invalid Ed25519 signature');
    }
  } catch (err) {
    errors.push(`Signature verification failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { ok: errors.length === 0, errors };
}

function parseFlags(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = 'true';
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function runCli() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (cmd === 'keygen') {
    const pair = generateEd25519Keypair();
    console.log('# ForgeFlow macOS Remote Update Ed25519 Keypair');
    console.log('# Put BOTH values into GitHub Repository -> Settings -> Secrets and variables -> Actions');
    console.log('# NEVER commit FORGEFLOW_UPDATE_SIGNING_KEY into git!');
    console.log('');
    console.log(`FORGEFLOW_UPDATE_PUBKEY=${pair.publicKeyBase64}`);
    console.log('');
    console.log(`FORGEFLOW_UPDATE_SIGNING_KEY=${pair.privateKeyBase64}`);
    return;
  }

  if (cmd === 'package') {
    const version = String(flags.version ?? '').trim();
    const minShellVersion = String(flags['min-shell'] ?? version).trim();
    const downloadUrl = String(flags['download-url'] ?? '').trim();
    const shellDownloadUrl = String(flags['shell-url'] ?? '').trim();
    const releaseNotes = String(flags.notes ?? '').trim();
    const repoRoot = path.resolve(flags['repo-root'] ?? process.cwd());
    const outDir = path.resolve(flags['out-dir'] ?? path.join(repoRoot, 'dist/macos'));
    const privateKeyEnvName = String(flags['private-key-env'] ?? 'FORGEFLOW_UPDATE_SIGNING_KEY').trim();
    const privateKey = process.env[privateKeyEnvName] ?? '';

    if (!version || !minShellVersion || !downloadUrl) {
      throw new Error('Usage: package --version <v> --min-shell <v> --download-url <url> [--shell-url <url>] [--notes <text>] [--out-dir <dir>] [--repo-root <dir>]');
    }
    if (!privateKey.trim()) {
      throw new Error(`Missing signing private key in environment variable: ${privateKeyEnvName}`);
    }

    const pkgPath = path.join(repoRoot, 'package.json');
    const serverDir = path.join(repoRoot, 'dist/server');
    const webDir = path.join(repoRoot, 'dist/web');
    if (!fs.existsSync(path.join(serverDir, 'server/index.js'))) {
      throw new Error(`Missing built server entry: ${path.join(serverDir, 'server/index.js')}`);
    }
    if (!fs.existsSync(path.join(webDir, 'index.html'))) {
      throw new Error(`Missing built web entry: ${path.join(webDir, 'index.html')}`);
    }

    const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const prodDepsSha256 = computeProdDepsSha256(pkgJson);

    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-engine-pkg-'));
    try {
      fs.mkdirSync(path.join(stageDir, 'dist'), { recursive: true });
      fs.cpSync(serverDir, path.join(stageDir, 'dist/server'), { recursive: true });
      fs.cpSync(webDir, path.join(stageDir, 'dist/web'), { recursive: true });
      fs.copyFileSync(pkgPath, path.join(stageDir, 'package.json'));

      fs.mkdirSync(outDir, { recursive: true });
      const tarballName = `forgeflow-engine-v${version}.tar.gz`;
      const tarballPath = path.join(outDir, tarballName);
      if (fs.existsSync(tarballPath)) fs.unlinkSync(tarballPath);

      execFileSync('tar', ['-czf', tarballPath, '-C', stageDir, 'dist', 'package.json'], {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      });

      const tarBuf = fs.readFileSync(tarballPath);
      const sha256 = crypto.createHash('sha256').update(tarBuf).digest('hex');
      const manifest = {
        schemaVersion: 1,
        version,
        minShellVersion,
        prodDepsSha256,
        publishedAt: new Date().toISOString(),
        releaseNotes,
        downloadUrl,
        ...(shellDownloadUrl ? { shellDownloadUrl } : {}),
        sha256,
        sizeBytes: tarBuf.length,
        signature: '',
      };
      manifest.signature = signUpdatePayload(manifest, privateKey);

      const manifestPath = path.join(outDir, 'update-manifest.json');
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      console.log(`[desktop-update] Packaged ${tarballPath} (${tarBuf.length} bytes)`);
      console.log(`[desktop-update] Signed manifest -> ${manifestPath}`);
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    return;
  }

  if (cmd === 'verify') {
    const manifestPath = String(flags.manifest ?? '').trim();
    const tarballPath = String(flags.tarball ?? '').trim();
    const pubkey = String(flags.pubkey ?? process.env.FORGEFLOW_UPDATE_PUBKEY ?? '').trim();
    if (!manifestPath || !tarballPath || !pubkey) {
      throw new Error('Usage: verify --manifest <path> --tarball <path> --pubkey <base64>');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const res = verifyUpdateManifest(manifest, tarballPath, pubkey);
    if (!res.ok) {
      console.error('[desktop-update] VERIFICATION FAILED:');
      for (const e of res.errors) console.error(`  - ${e}`);
      process.exit(1);
    }
    console.log(`[desktop-update] VERIFIED OK: v${manifest.version} (sha256=${manifest.sha256.slice(0, 12)}...)`);
    return;
  }

  console.error('Usage: node scripts/desktop-update-sign.mjs <keygen|package|verify> [flags]');
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
