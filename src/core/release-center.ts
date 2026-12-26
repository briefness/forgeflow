/**
 * Full-Lifecycle Release, Local Real-Device Testing & Store Automation Center.
 * Manages non-sensitive `.pipeline/release-config.json`, encrypted `.env.local` store secrets,
 * on-demand engineering artifact hydration, preflight readiness checks, LAN/USB real-device
 * test sessions (with zero-dependency SVG QR codes), and safe production Caddy/Compose templates.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import {
  buildProductionCaddyfile,
  buildProductionComposeYaml,
  detectWorkspaceDeployTopology,
} from './deploy-topology.js';
import { extractApiRouteSnapshot, extractSchemaSnapshot } from './iteration-drift.js';
import { resolveAdbBinary } from './mobile-verifier.js';
import { resolveFrameworkPlan } from './profiles/framework-catalog.js';
import { buildExpoPackageLockJson } from './profiles/mobile-expo.js';
import type { TerminalFormFactor } from './profiles/terminal-standards.js';
import { encodeQrDataUrl } from './qr-svg.js';
import { isDockerAvailable } from './sandbox.js';
import {
  assertSafeWorkspaceRelativeWrite,
  deleteProjectSecret,
  listProjectSecretKeys,
  saveProjectSecret,
} from './security.js';
import { buildTerminalExportFiles } from './terminal-exporter.js';
import type { DeployTarget, ProjectRecord } from './types.js';

const execFileAsync = promisify(execFile);

const RELEASE_CONFIG_REL = '.pipeline/release-config.json';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const WECHAT_APPID_RE = /^wx[0-9a-f]{16}$/i;
const BUNDLE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z][a-zA-Z0-9_-]*)+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const DOMAIN_OR_URL_RE = /^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?(?:\/[^\s]*)?$/;

export const RELEASE_SECRET_KEYS = {
  expoToken: 'EXPO_TOKEN',
  appleAscKey: 'APPLE_ASC_PRIVATE_KEY',
  googlePlayJson: 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON',
  wechatPrivateKey: 'WECHAT_CI_PRIVATE_KEY',
  deployToken: 'DEPLOY_TOKEN',
  webhookSecret: 'WEBHOOK_SECRET',
} as const;

export type ReleaseSecretField = keyof typeof RELEASE_SECRET_KEYS;

export interface ReleaseSecretPresence {
  expoToken: boolean;
  appleAscKey: boolean;
  googlePlayJson: boolean;
  wechatPrivateKey: boolean;
  deployToken: boolean;
  webhookSecret: boolean;
}

export type ReleaseSecretPatch = Partial<Record<ReleaseSecretField, string | null>>;

export interface ReleaseConfig {
  cloud: {
    deployTarget: DeployTarget;
    deployEndpoint: string;
    productionDomain: string;
    autoHttpsCaddy: boolean;
    autoSyncApiBase: boolean;
  };
  mobile: {
    bundleId: string;
    version: string;
    easProjectId: string;
    apiBaseUrl: string;
    hasCustomIcon: boolean;
    appleKeyId: string;
    appleIssuerId: string;
    appleTeamId: string;
    appleAscAppId: string;
    googlePlayTrack: 'internal' | 'alpha' | 'beta' | 'production';
    autoSubmitIos: boolean;
    autoSubmitAndroid: boolean;
  };
  miniprogram: {
    appId: string;
    version: string;
    desc: string;
    apiBaseUrl: string;
    robot: number;
  };
}

export interface ReleaseConfigPatch {
  cloud?: Partial<ReleaseConfig['cloud']>;
  mobile?: Partial<ReleaseConfig['mobile']>;
  miniprogram?: Partial<ReleaseConfig['miniprogram']>;
}

export interface ReleasePreflightItem {
  id: string;
  group: 'common' | 'cloud' | 'mobile' | 'miniprogram';
  status: 'pass' | 'warn' | 'fail';
  title: string;
  detail: string;
  autoFixable?: boolean;
  fieldHint?: string;
}

export interface ReleasePreflightReport {
  ready: boolean;
  score: number;
  generatedAt: string;
  toolchain: {
    docker: boolean;
    ssh: boolean;
    eas: boolean;
    miniprogramCi: boolean;
    adb: boolean;
    wechatDevtoolsCli: boolean;
    lanIp: string | null;
  };
  items: ReleasePreflightItem[];
}

export interface LocalRealDeviceSession {
  terminalFormFactor: TerminalFormFactor;
  lanIp: string | null;
  apiBaseUrl: string;
  usbAdbConnected: boolean;
  usbAdbSummary: string;
  expoUrl: string | null;
  qrDataUrl: string | null;
  projectDir: string;
  quickCommands: string[];
  notes: string[];
  canWechatCiPreview: boolean;
}

export interface ReleaseActionResult {
  ok: boolean;
  channel: 'cloud' | 'mobile-eas' | 'wechat-preview' | 'wechat-upload';
  detail: string;
  deployedUrl?: string | null;
  qrDataUrl?: string | null;
  consoleUrl?: string | null;
  artifacts?: string[];
}

export interface ReleaseCenterState {
  config: ReleaseConfig;
  secretsConfigured: ReleaseSecretPresence;
  preflight: ReleasePreflightReport;
  terminalFormFactor: TerminalFormFactor;
  deployTarget: DeployTarget;
  deployEndpoint: string | null;
  productionUrl: string | null;
}

const readTextSafe = (abs: string, max = 32_000): string => {
  try { return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').slice(0, max) : ''; } catch { return ''; }
};

function commandExists(bin: string): boolean {
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(checker, [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }).trim();
    return out.length > 0;
  } catch { return false; }
}

export function detectWechatDevtoolsCli(): boolean {
  if (process.platform === 'darwin') {
    return fs.existsSync('/Applications/wechatwebdevtools.app/Contents/MacOS/cli');
  }
  return commandExists('wechatwebdevtools') || commandExists('cli.bat');
}

export function resolveMiniprogramCiBinary(workspacePath?: string): string | null {
  if (workspacePath) {
    const localBin = path.join(workspacePath, 'node_modules/.bin', process.platform === 'win32' ? 'miniprogram-ci.cmd' : 'miniprogram-ci');
    if (fs.existsSync(localBin)) return localBin;
  }
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(checker, ['miniprogram-ci'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch { /* unavailable */ }
  return null;
}

export function detectLanIpv4(): string | null {
  const ifaces = os.networkInterfaces();
  const candidates: string[] = [];
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      candidates.push(info.address);
    }
  }
  return candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.')) ?? candidates[0] ?? null;
}

function sanitizeBundleId(slug: string): string {
  const clean = slug.toLowerCase().replace(/[^a-z0-9]/g, '') || 'app';
  return `com.forgeflow.${/^[a-z]/.test(clean) ? clean : `a${clean}`}`;
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = hex.trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

function extractBrandColors(workspacePath: string): { primary: [number, number, number]; bg: [number, number, number] } {
  const css = readTextSafe(path.join(workspacePath, '.pipeline/design-tokens.css'));
  const pMatch = css.match(/--(?:ff-)?color-primary\s*:\s*(#[0-9a-fA-F]{6})/i)?.[1] ?? '#2563eb';
  const bMatch = css.match(/--(?:ff-)?color-bg\s*:\s*(#[0-9a-fA-F]{6})/i)?.[1] ?? '#0f172a';
  return { primary: parseHexRgb(pMatch, [37, 99, 235]), bg: parseHexRgb(bMatch, [15, 23, 42]) };
}

function renderDefaultPngIcon(size: number, primary: [number, number, number], bg: [number, number, number]): Buffer {
  const png = new PNG({ width: size, height: size, filterType: 0 });
  const center = size / 2;
  const ringOuter = size * 0.34;
  const ringInner = size * 0.20;
  const cornerR = size * 0.22;
  const pad = size * 0.08;
  for (let y = 0; y < size; y++) {
    const t = y / Math.max(1, size - 1);
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const inBox = x >= pad && x <= size - pad && y >= pad && y <= size - pad;
      let r = Math.round(bg[0] * (1 - t * 0.25));
      let g = Math.round(bg[1] * (1 - t * 0.25));
      let b = Math.round(bg[2] * (1 - t * 0.25));
      if (inBox) {
        const dxC = Math.max(0, Math.abs(x - center) - (size / 2 - pad - cornerR));
        const dyC = Math.max(0, Math.abs(y - center) - (size / 2 - pad - cornerR));
        if (dxC * dxC + dyC * dyC <= cornerR * cornerR) {
          const blend = 0.22 + (1 - t) * 0.65;
          r = Math.round(bg[0] * (1 - blend) + primary[0] * blend);
          g = Math.round(bg[1] * (1 - blend) + primary[1] * blend);
          b = Math.round(bg[2] * (1 - blend) + primary[2] * blend);
          const dist = Math.hypot(x - center, y - center);
          if (dist <= ringOuter && dist >= ringInner) { r = 255; g = 255; b = 255; }
          else if (dist < ringInner * 0.55) { r = 255; g = 255; b = 255; }
        }
      }
      png.data[idx] = Math.max(0, Math.min(255, r));
      png.data[idx + 1] = Math.max(0, Math.min(255, g));
      png.data[idx + 2] = Math.max(0, Math.min(255, b));
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png, { deflateLevel: 1 });
}

function renderDefaultPngSplash(width: number, height: number, primary: [number, number, number], bg: [number, number, number]): Buffer {
  const png = new PNG({ width, height, filterType: 0 });
  const cx = width / 2;
  const cy = height / 2;
  const outer = width * 0.14;
  const inner = width * 0.08;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= outer && dist >= inner) {
        png.data[idx] = primary[0]; png.data[idx + 1] = primary[1]; png.data[idx + 2] = primary[2];
      } else {
        png.data[idx] = bg[0]; png.data[idx + 1] = bg[1]; png.data[idx + 2] = bg[2];
      }
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png, { deflateLevel: 1 });
}

function buildDefaultConfig(workspacePath: string, project: ProjectRecord): ReleaseConfig {
  let detectedBundleId = sanitizeBundleId(project.slug);
  let detectedVersion = '1.0.0';
  let detectedAppApi = '';
  const appJsonRaw = readTextSafe(path.join(workspacePath, 'app/app.json'));
  if (appJsonRaw) {
    try {
      const parsed = JSON.parse(appJsonRaw) as { expo?: { version?: string; ios?: { bundleIdentifier?: string }; extra?: { apiBaseUrl?: string } } };
      if (parsed.expo?.ios?.bundleIdentifier && BUNDLE_ID_RE.test(parsed.expo.ios.bundleIdentifier)) detectedBundleId = parsed.expo.ios.bundleIdentifier;
      if (parsed.expo?.version && SEMVER_RE.test(parsed.expo.version)) detectedVersion = parsed.expo.version;
      if (parsed.expo?.extra?.apiBaseUrl) detectedAppApi = parsed.expo.extra.apiBaseUrl;
    } catch { /* ignore */ }
  }
  let detectedAppId = '';
  const mpCfgRaw = readTextSafe(path.join(workspacePath, 'miniprogram/project.config.json')) || readTextSafe(path.join(workspacePath, 'project.config.json'));
  if (mpCfgRaw) {
    try {
      const parsed = JSON.parse(mpCfgRaw) as { appid?: string };
      if (parsed.appid && WECHAT_APPID_RE.test(parsed.appid)) detectedAppId = parsed.appid;
    } catch { /* ignore */ }
  }
  const prodDomain = (project.productionUrl ?? '').trim();
  const safeApi = prodDomain || (detectedAppApi.startsWith('https://') ? detectedAppApi : '');
  return {
    cloud: {
      deployTarget: project.deployTarget ?? 'local-sandbox',
      deployEndpoint: project.deployEndpoint ?? '',
      productionDomain: prodDomain,
      autoHttpsCaddy: true,
      autoSyncApiBase: true,
    },
    mobile: {
      bundleId: detectedBundleId,
      version: detectedVersion,
      easProjectId: '',
      apiBaseUrl: safeApi,
      hasCustomIcon: false,
      appleKeyId: '',
      appleIssuerId: '',
      appleTeamId: '',
      appleAscAppId: '',
      googlePlayTrack: 'internal',
      autoSubmitIos: false,
      autoSubmitAndroid: false,
    },
    miniprogram: {
      appId: detectedAppId,
      version: detectedVersion,
      desc: `${project.name} 自动发布版本`,
      apiBaseUrl: safeApi,
      robot: 1,
    },
  };
}

export function getReleaseSecretPresence(workspacePath: string): ReleaseSecretPresence {
  const keys = new Set(listProjectSecretKeys(workspacePath));
  return {
    expoToken: keys.has(RELEASE_SECRET_KEYS.expoToken),
    appleAscKey: keys.has(RELEASE_SECRET_KEYS.appleAscKey),
    googlePlayJson: keys.has(RELEASE_SECRET_KEYS.googlePlayJson),
    wechatPrivateKey: keys.has(RELEASE_SECRET_KEYS.wechatPrivateKey),
    deployToken: keys.has(RELEASE_SECRET_KEYS.deployToken),
    webhookSecret: keys.has(RELEASE_SECRET_KEYS.webhookSecret),
  };
}

export function loadReleaseConfig(workspacePath: string, project: ProjectRecord): ReleaseConfig {
  const defaults = buildDefaultConfig(workspacePath, project);
  const raw = readTextSafe(path.join(workspacePath, RELEASE_CONFIG_REL));
  if (!raw) return defaults;
  try {
    const saved = JSON.parse(raw) as ReleaseConfigPatch;
    return {
      cloud: { ...defaults.cloud, ...(saved.cloud ?? {}) },
      mobile: { ...defaults.mobile, ...(saved.mobile ?? {}) },
      miniprogram: { ...defaults.miniprogram, ...(saved.miniprogram ?? {}) },
    };
  } catch {
    return defaults;
  }
}

function validateReleaseConfig(cfg: ReleaseConfig): ReleaseConfig {
  const cleanBundle = cfg.mobile.bundleId.trim();
  if (cleanBundle && !BUNDLE_ID_RE.test(cleanBundle)) {
    throw new Error('Bundle ID / 包名格式不合法（示例：com.yourorg.myapp）');
  }
  if (!SEMVER_RE.test(cfg.mobile.version.trim())) {
    throw new Error('App 版本号须为 SemVer 格式（示例：1.0.0）');
  }
  if (!SEMVER_RE.test(cfg.miniprogram.version.trim())) {
    throw new Error('小程序版本号须为 SemVer 格式（示例：1.0.0）');
  }
  const mpAppId = cfg.miniprogram.appId.trim();
  if (mpAppId && !WECHAT_APPID_RE.test(mpAppId)) {
    throw new Error('微信小程序 AppID 格式不合法（须为 wx 开头的 18 位字符，不可填写 touristappid）');
  }
  for (const [label, val] of [
    ['生产域名', cfg.cloud.productionDomain],
    ['App 生产 API 地址', cfg.mobile.apiBaseUrl],
    ['小程序 API 地址', cfg.miniprogram.apiBaseUrl],
  ] as const) {
    const t = val.trim();
    if (t && !DOMAIN_OR_URL_RE.test(t)) {
      throw new Error(`${label}格式不合法（须以 https:// 或 http:// 开头）`);
    }
  }
  const robot = Math.max(1, Math.min(30, Math.round(Number(cfg.miniprogram.robot) || 1)));
  return {
    cloud: {
      deployTarget: cfg.cloud.deployTarget,
      deployEndpoint: cfg.cloud.deployEndpoint.trim(),
      productionDomain: cfg.cloud.productionDomain.trim(),
      autoHttpsCaddy: Boolean(cfg.cloud.autoHttpsCaddy),
      autoSyncApiBase: Boolean(cfg.cloud.autoSyncApiBase),
    },
    mobile: {
      ...cfg.mobile,
      bundleId: cleanBundle,
      version: cfg.mobile.version.trim(),
      easProjectId: cfg.mobile.easProjectId.trim(),
      apiBaseUrl: cfg.mobile.apiBaseUrl.trim(),
      appleKeyId: cfg.mobile.appleKeyId.trim(),
      appleIssuerId: cfg.mobile.appleIssuerId.trim(),
      appleTeamId: cfg.mobile.appleTeamId.trim(),
      appleAscAppId: cfg.mobile.appleAscAppId.trim(),
    },
    miniprogram: {
      ...cfg.miniprogram,
      appId: mpAppId,
      version: cfg.miniprogram.version.trim(),
      desc: cfg.miniprogram.desc.trim().slice(0, 120) || '自动构建上传版本',
      apiBaseUrl: cfg.miniprogram.apiBaseUrl.trim(),
      robot,
    },
  };
}

export function saveReleaseConfig(workspacePath: string, patch: ReleaseConfigPatch, project: ProjectRecord): ReleaseConfig {
  const cur = loadReleaseConfig(workspacePath, project);
  const merged = validateReleaseConfig({
    cloud: { ...cur.cloud, ...(patch.cloud ?? {}) },
    mobile: { ...cur.mobile, ...(patch.mobile ?? {}) },
    miniprogram: { ...cur.miniprogram, ...(patch.miniprogram ?? {}) },
  });
  if (merged.cloud.autoSyncApiBase && merged.cloud.productionDomain.startsWith('https://')) {
    if (!patch.mobile?.apiBaseUrl && !merged.mobile.apiBaseUrl) merged.mobile.apiBaseUrl = merged.cloud.productionDomain;
    if (!patch.miniprogram?.apiBaseUrl && !merged.miniprogram.apiBaseUrl) merged.miniprogram.apiBaseUrl = merged.cloud.productionDomain;
  }
  const { absPath } = assertSafeWorkspaceRelativeWrite(workspacePath, RELEASE_CONFIG_REL);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

export function saveReleaseSecrets(workspacePath: string, patch: ReleaseSecretPatch): ReleaseSecretPresence {
  for (const [field, envKey] of Object.entries(RELEASE_SECRET_KEYS) as [ReleaseSecretField, string][]) {
    if (!(field in patch)) continue;
    const raw = patch[field];
    if (raw === null) {
      deleteProjectSecret(workspacePath, envKey);
      continue;
    }
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean) continue;
    if (field === 'appleAscKey' && !/-----BEGIN (?:EC )?PRIVATE KEY-----/.test(clean)) {
      throw new Error('Apple App Store Connect .p8 私钥格式无效（必须包含 BEGIN PRIVATE KEY）');
    }
    if (field === 'wechatPrivateKey' && !/-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(clean)) {
      throw new Error('微信小程序上传私钥格式无效（必须包含 BEGIN RSA PRIVATE KEY 或 BEGIN PRIVATE KEY）');
    }
    if (field === 'googlePlayJson') {
      let parsed: { client_email?: unknown; private_key?: unknown };
      try { parsed = JSON.parse(clean) as { client_email?: unknown; private_key?: unknown }; }
      catch { throw new Error('Google Play Service Account 凭据不是合法 JSON'); }
      if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') {
        throw new Error('Google Play Service Account JSON 缺少 client_email 或 private_key 字段');
      }
    }
    saveProjectSecret(workspacePath, envKey, clean);
  }
  return getReleaseSecretPresence(workspacePath);
}

export function saveCustomAppIcon(workspacePath: string, dataUrl: string): { written: string[] } {
  const m = dataUrl.trim().match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m?.[1]) throw new Error('仅支持上传 PNG 格式图标（data:image/png;base64）');
  const buf = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  if (buf.length < 24 || buf.length > MAX_ICON_BYTES) throw new Error('图标文件大小必须在 24B–2MB 之间');
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('图标文件头校验失败：不是有效的 PNG 图片');
  const written: string[] = [];
  for (const rel of ['app/assets/icon.png', 'app/assets/adaptive-icon.png']) {
    const { absPath } = assertSafeWorkspaceRelativeWrite(workspacePath, rel);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, buf);
    written.push(rel);
  }
  return { written };
}

function resolveTerminalFormFactor(project: ProjectRecord): TerminalFormFactor {
  const pid = project.resolvedProfileId ?? project.requestedProfileId;
  const targetType = pid === 'mobile-expo' ? 'mobile' : pid === 'api-service' ? 'api' : 'web';
  return resolveFrameworkPlan({ requirement: project.requirement, targetType, preferences: project.stackPreferences ?? null }).terminalFormFactor;
}

const isMobileFamily = (ff: TerminalFormFactor) => ff === 'mobile-cross' || ff === 'native-ios' || ff === 'native-android' || ff === 'hybrid-mobile';

function writeIfSafe(ws: string, rel: string, content: string | Buffer, written: string[]): void {
  const { absPath } = assertSafeWorkspaceRelativeWrite(ws, rel);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  if (typeof content === 'string') fs.writeFileSync(absPath, content, 'utf8');
  else fs.writeFileSync(absPath, content);
  written.push(rel);
}

function buildPrivacyInfoXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSPrivacyTracking</key>
  <false/>
  <key>NSPrivacyTrackingDomains</key>
  <array/>
  <key>NSPrivacyCollectedDataTypes</key>
  <array/>
  <key>NSPrivacyAccessedAPITypes</key>
  <array>
    <dict>
      <key>NSPrivacyAccessedAPIType</key>
      <string>NSPrivacyAccessedAPICategoryUserDefaults</string>
      <key>NSPrivacyAccessedAPITypeReasons</key>
      <array><string>CA92.1</string></array>
    </dict>
    <dict>
      <key>NSPrivacyAccessedAPIType</key>
      <string>NSPrivacyAccessedAPICategoryFileTimestamp</string>
      <key>NSPrivacyAccessedAPITypeReasons</key>
      <array><string>C617.1</string></array>
    </dict>
  </array>
</dict>
</plist>
`;
}

function buildWebCiReleaseWorkflow(project: ProjectRecord): string {
  return `name: CI & Controlled Release (${project.slug})

on:
  pull_request:
  push:
    tags:
      - 'release/*'
      - 'v*'

permissions:
  contents: read

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Install dependencies (if lockfile present)
        run: |
          if [ -f pnpm-lock.yaml ]; then corepack enable && pnpm install --frozen-lockfile;
          elif [ -f package-lock.json ]; then npm ci;
          else echo "Zero-dependency workspace"; fi
      - name: Static destructive SQL audit
        run: |
          if [ -d migrations ]; then
            if grep -RniE 'DROP[[:space:]]+TABLE|DROP[[:space:]]+COLUMN|TRUNCATE[[:space:]]+TABLE' migrations/*.sql; then
              echo "::error::Destructive SQL detected — require manual approval before release."; exit 1;
            fi
          fi
      - name: Typecheck, test & build
        run: |
          npm run typecheck --if-present
          npm test --if-present
          npm run build --if-present

  deploy_production:
    if: startsWith(github.ref, 'refs/tags/')
    needs: verify
    runs-on: ubuntu-latest
    environment: production
    steps:
      - name: Trigger deterministic CD webhook (no prod secrets exposed to AI)
        env:
          DEPLOY_WEBHOOK_URL: \${{ secrets.DEPLOY_WEBHOOK_URL }}
          DEPLOY_TOKEN: \${{ secrets.DEPLOY_TOKEN }}
          HEALTHCHECK_URL: \${{ secrets.HEALTHCHECK_URL }}
        run: |
          if [ -z "$DEPLOY_WEBHOOK_URL" ]; then
            echo "Set DEPLOY_WEBHOOK_URL secret in CI to enable automated rollout (or bind Aliyun Flow / Tencent CODING)."
            exit 0
          fi
          curl -fsSL -X POST "$DEPLOY_WEBHOOK_URL" -H "Authorization: Bearer $DEPLOY_TOKEN" -H "content-type: application/json" -d '{"ref":"'\${{ github.ref_name }}'"}'
          if [ -n "$HEALTHCHECK_URL" ]; then curl -fsSL "$HEALTHCHECK_URL"; fi
`;
}

function buildDesktopReleaseWorkflow(project: ProjectRecord, isElectron: boolean): string {
  const buildStep = isElectron
    ? `      - name: Build & package Electron app
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          CSC_LINK: \${{ secrets.APPLE_CERTIFICATE }}
          CSC_KEY_PASSWORD: \${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          APPLE_ID: \${{ secrets.APPLE_ID }}
          APPLE_APP_SPECIFIC_PASSWORD: \${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: \${{ secrets.APPLE_TEAM_ID }}
        run: npx electron-builder --publish always`
    : `      - name: Build, notarize & publish Tauri v2 (generates latest.json updater manifest)
        uses: tauri-apps/tauri-action@v0
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          APPLE_CERTIFICATE: \${{ secrets.APPLE_CERTIFICATE }}
          APPLE_CERTIFICATE_PASSWORD: \${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          APPLE_ID: \${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: \${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: \${{ secrets.APPLE_TEAM_ID }}
        with:
          tagName: \${{ github.ref_name }}
          releaseName: '${project.name} \${{ github.ref_name }}'
          includeUpdaterJson: true`;
  return `name: Desktop Release Matrix (${project.slug})

on:
  push:
    tags:
      - 'release/*'
      - 'v*'

permissions:
  contents: write

jobs:
  publish-desktop:
    strategy:
      fail-fast: false
      matrix:
        platform: [macos-latest, windows-latest, ubuntu-22.04]
    runs-on: \${{ matrix.platform }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
${buildStep}
`;
}

function buildSubmissionChecklistMd(project: ProjectRecord, ff: TerminalFormFactor, cfg: ReleaseConfig, secrets: ReleaseSecretPresence): string {
  const mark = (ok: boolean) => (ok ? '[x]' : '[ ]');
  const topology = detectWorkspaceDeployTopology(project.workspacePath, project);
  const topoLabel = topology.mode === 'split-frontend-backend'
    ? `双容器分流（前端 \`${topology.frontendDir}/\` → \`${topology.frontendPort}\` + 后端 \`${topology.backendDir}/\` → \`${topology.backendPort}\`，Caddy \`/api/*\` 分流）`
    : `单容器一体化（\`app:${topology.backendPort}\`）`;
  const dbLabel = topology.database.engine === 'none'
    ? '无独立数据库'
    : topology.database.engine === 'sqlite'
      ? 'SQLite（`app_data:/app/data` 持久化卷）'
      : topology.database.externalDatabaseUrlConfigured
        ? `${topology.database.engine.toUpperCase()}（外部云 RDS/CDB \`.env DATABASE_URL\`）`
        : `${topology.database.engine.toUpperCase()}（同机内网容器 \`db\` + \`db_data\` 持久化卷，零公网暴露）`;
  return `# ${project.name} — 发布与上架自检清单

- 项目终端形态：\`${ff}\`
- 自动探测部署拓扑：${topoLabel}
- 数据库部署策略：${dbLabel}${topology.database.migrateCommand ? ` · 迁移命令 \`${topology.database.migrateCommand}\`` : ''}
- 当前版本：App \`${cfg.mobile.version}\` / 小程序 \`${cfg.miniprogram.version}\`
- 线上生产域名：${cfg.cloud.productionDomain || '待配置（部署云端后端后自动回填）'}

## 一、本地真机直测（零开发者账号）
- ${mark(fs.existsSync(path.join(project.workspacePath, 'app/package.json')))} App 工程依赖与入口（\`app/package.json\` + \`app/index.js\`）
- ${mark(fs.existsSync(path.join(project.workspacePath, 'miniprogram/project.config.json')))} 微信小程序完整可编译工程（\`miniprogram/\`）
- Android 优先使用 USB \`adb reverse\` 转发本地后端端口；iOS 使用 Expo Go 扫码直连局域网调试端口。

## 二、云端后端部署（HTTPS）
- ${mark(Boolean(cfg.cloud.productionDomain.startsWith('https://')))} 正式 HTTPS API 域名已配置
- ${mark(fs.existsSync(path.join(project.workspacePath, 'Caddyfile')))} 自动 HTTPS 反向代理模板（\`Caddyfile\` + \`docker-compose.prod.yml\`）

## 三、iOS / Android 应用商店自动上架
- ${mark(fs.existsSync(path.join(project.workspacePath, 'app/assets/icon.png')))} 1024×1024 App 图标与启动屏资源
- ${mark(fs.existsSync(path.join(project.workspacePath, 'app/ios/PrivacyInfo.xcprivacy')))} Apple \`PrivacyInfo.xcprivacy\` 隐私清单
- ${mark(secrets.expoToken)} \`EXPO_TOKEN\` 已加密保存
- ${mark(secrets.appleAscKey && Boolean(cfg.mobile.appleKeyId && cfg.mobile.appleIssuerId))} Apple App Store Connect API Key 已就绪
- ${mark(secrets.googlePlayJson)} Google Play Service Account JSON 已就绪
- 外部人工前置：Apple Developer / Google Play 账号、Sign in with Apple（若有三方登录）、Apple IAP（若有虚拟数字商品）、商店截图与审核演示账号。

## 四、微信小程序真机预览与发版
- ${mark(WECHAT_APPID_RE.test(cfg.miniprogram.appId))} 正式微信小程序 AppID（非 \`touristappid\`）
- ${mark(secrets.wechatPrivateKey)} 微信代码上传私钥已加密保存（记得在微信公众平台配置本机 IP 白名单）
- ${mark(fs.existsSync(path.join(project.workspacePath, 'miniprogram/src/components/PrivacyAuthModal.tsx')))} 微信官方隐私保护授权弹窗组件
- 外部人工前置：小程序主体认证与 ICP 备案、在微信公众平台后台添加合法 \`request\` HTTPS 域名、上传体验版后由管理员确认最终“提交审核”。

## 五、确定性 CI/CD 与国内云零停机发布顺序
- ${mark(fs.existsSync(path.join(project.workspacePath, '.github/workflows/ci-release.yml')))} 确定性 CI/CD 发布工作流（\`.github/workflows/ci-release.yml\`，零生产密钥给 AI）
- **不可颠倒 5 步发布顺序**：① RDS/数据库快照备份 → ② 独立 Job 执行向后兼容 Migration（先扩后缩）→ ③ 新实例 \`/api/health\` 返回 \`200 OK\` → ④ 灰度 10% 流量与冒烟验证 → ⑤ 切 100% 流量，旧实例 \`SIGTERM\` 优雅排空退出。
- **国内云推荐**：优先绑定 **阿里云云效 Flow**（OSS+CDN / FC \`s.yaml\` / SAE / 云助手）或 **腾讯云 CODING**（COS+EdgeOne / 云托管 / TKE / TAT），在云内网完成构建与推送以规避跨境超时。
`;
}

export function ensureReleaseArtifacts(
  workspacePath: string,
  project: ProjectRecord,
  terminalFormFactor?: TerminalFormFactor,
  overrideConfig?: ReleaseConfig
): { filesWritten: string[]; config: ReleaseConfig } {
  const ff = terminalFormFactor ?? resolveTerminalFormFactor(project);
  const cfg = overrideConfig ?? loadReleaseConfig(workspacePath, project);
  const secrets = getReleaseSecretPresence(workspacePath);
  const written: string[] = [];
  const { primary, bg } = extractBrandColors(workspacePath);

  const shouldHydrateMobile = isMobileFamily(ff) || fs.existsSync(path.join(workspacePath, 'app'));
  if (shouldHydrateMobile) {
    if (!fs.existsSync(path.join(workspacePath, 'app/package.json'))) {
      writeIfSafe(workspacePath, 'app/package.json', `${JSON.stringify({
        name: `${project.slug}-app`, version: cfg.mobile.version, private: true, main: 'index.js',
        scripts: { start: 'expo start', android: 'expo start --android', ios: 'expo start --ios', 'build:android': 'eas build --platform android --profile production', 'build:ios': 'eas build --platform ios --profile production' },
        dependencies: { expo: '~52.0.0', 'expo-constants': '~17.0.0', 'expo-secure-store': '~14.0.0', 'expo-status-bar': '~2.0.0', react: '18.3.1', 'react-native': '0.76.5' },
        devDependencies: { '@babel/core': '^7.25.2', '@types/react': '~18.3.12', typescript: '^5.6.3' },
      }, null, 2)}\n`, written);
    }
    if (
      !fs.existsSync(path.join(workspacePath, 'app/package-lock.json')) &&
      !fs.existsSync(path.join(workspacePath, 'app/pnpm-lock.yaml')) &&
      !fs.existsSync(path.join(workspacePath, 'app/yarn.lock'))
    ) {
      try {
        const parsedPkg = JSON.parse(fs.readFileSync(path.join(workspacePath, 'app/package.json'), 'utf8')) as {
          name?: string;
          version?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        writeIfSafe(workspacePath, 'app/package-lock.json', buildExpoPackageLockJson({
          name: parsedPkg.name || `${project.slug}-app`,
          version: parsedPkg.version || cfg.mobile.version,
          dependencies: parsedPkg.dependencies,
          devDependencies: parsedPkg.devDependencies,
        }), written);
      } catch { /* keep invalid user package.json untouched for SCA to report */ }
    }
    if (!fs.existsSync(path.join(workspacePath, 'app/index.js'))) {
      writeIfSafe(workspacePath, 'app/index.js', `import { registerRootComponent } from 'expo';\nimport App from './App';\nregisterRootComponent(App);\n`, written);
    }
    if (!fs.existsSync(path.join(workspacePath, 'app/tsconfig.json'))) {
      writeIfSafe(workspacePath, 'app/tsconfig.json', `${JSON.stringify({ extends: 'expo/tsconfig.base', compilerOptions: { strict: true } }, null, 2)}\n`, written);
    }
    if (!fs.existsSync(path.join(workspacePath, 'app/ios/PrivacyInfo.xcprivacy'))) {
      writeIfSafe(workspacePath, 'app/ios/PrivacyInfo.xcprivacy', buildPrivacyInfoXml(), written);
    }
    if (!fs.existsSync(path.join(workspacePath, 'app/assets/icon.png')) || !fs.existsSync(path.join(workspacePath, 'app/assets/adaptive-icon.png'))) {
      const iconBuf = renderDefaultPngIcon(1024, primary, bg);
      if (!fs.existsSync(path.join(workspacePath, 'app/assets/icon.png'))) writeIfSafe(workspacePath, 'app/assets/icon.png', iconBuf, written);
      if (!fs.existsSync(path.join(workspacePath, 'app/assets/adaptive-icon.png'))) writeIfSafe(workspacePath, 'app/assets/adaptive-icon.png', iconBuf, written);
    }
    if (!fs.existsSync(path.join(workspacePath, 'app/assets/splash.png'))) {
      writeIfSafe(workspacePath, 'app/assets/splash.png', renderDefaultPngSplash(1284, 2778, primary, bg), written);
    }
    const appJsonPath = path.join(workspacePath, 'app/app.json');
    let appCfg: { expo: Record<string, unknown> } = { expo: {} };
    if (fs.existsSync(appJsonPath)) {
      try {
        const p = JSON.parse(fs.readFileSync(appJsonPath, 'utf8')) as { expo?: Record<string, unknown> };
        if (p.expo && typeof p.expo === 'object') appCfg = { expo: { ...p.expo } };
      } catch { /* fallback */ }
    }
    const prevIos = (appCfg.expo.ios ?? {}) as Record<string, unknown>;
    const prevAndroid = (appCfg.expo.android ?? {}) as Record<string, unknown>;
    const prevExtra = (appCfg.expo.extra ?? {}) as Record<string, unknown>;
    const apiBase = cfg.mobile.apiBaseUrl || (cfg.cloud.productionDomain.startsWith('https://') ? cfg.cloud.productionDomain : String(prevExtra.apiBaseUrl ?? 'http://127.0.0.1:4000'));
    appCfg.expo = {
      name: project.name, slug: project.slug, version: cfg.mobile.version, orientation: 'portrait', platforms: ['ios', 'android'],
      ...appCfg.expo,
      jsEngine: 'hermes',
      icon: './assets/icon.png',
      splash: { image: './assets/splash.png', resizeMode: 'contain', backgroundColor: '#0f172a' },
      ios: {
        ...prevIos,
        bundleIdentifier: cfg.mobile.bundleId || sanitizeBundleId(project.slug),
        jsEngine: 'hermes',
        privacyManifests: { NSPrivacyTracking: false, NSPrivacyTrackingDomains: [], NSPrivacyCollectedDataTypes: [], NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] }] },
        infoPlist: { ...((prevIos.infoPlist ?? {}) as Record<string, unknown>), NSAppTransportSecurity: { NSAllowsArbitraryLoads: false } },
      },
      android: {
        ...prevAndroid,
        package: cfg.mobile.bundleId || sanitizeBundleId(project.slug),
        usesCleartextTraffic: false, allowBackup: false, jsEngine: 'hermes',
        adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#0f172a' },
      },
      extra: {
        ...prevExtra,
        apiBaseUrl: apiBase,
        ...(cfg.mobile.easProjectId ? { eas: { projectId: cfg.mobile.easProjectId } } : {}),
      },
    };
    writeIfSafe(workspacePath, 'app/app.json', `${JSON.stringify(appCfg, null, 2)}\n`, written);

    const iosSubmit: Record<string, string> = {};
    if (cfg.mobile.appleTeamId) iosSubmit.appleTeamId = cfg.mobile.appleTeamId;
    if (cfg.mobile.appleAscAppId) iosSubmit.ascAppId = cfg.mobile.appleAscAppId;
    if (cfg.mobile.appleKeyId) iosSubmit.ascApiKeyId = cfg.mobile.appleKeyId;
    if (cfg.mobile.appleIssuerId) iosSubmit.ascApiKeyIssuerId = cfg.mobile.appleIssuerId;
    writeIfSafe(workspacePath, 'app/eas.json', `${JSON.stringify({
      cli: { version: '>= 13.0.0' },
      build: {
        preview: { distribution: 'internal', env: { EXPO_PUBLIC_API_URL: apiBase } },
        production: { autoIncrement: true, android: { buildType: 'app-bundle' }, env: { EXPO_PUBLIC_API_URL: apiBase } },
      },
      submit: {
        production: {
          ios: iosSubmit,
          android: { track: cfg.mobile.googlePlayTrack, releaseStatus: cfg.mobile.googlePlayTrack === 'production' ? 'draft' : 'completed' },
        },
      },
    }, null, 2)}\n`, written);
  }

  const shouldHydrateMp = ff === 'miniprogram' || WECHAT_APPID_RE.test(cfg.miniprogram.appId);
  if (shouldHydrateMp) {
    const fwPlan = resolveFrameworkPlan({ requirement: project.requirement, targetType: 'mobile', preferences: project.stackPreferences ?? null });
    const mpFramework = fwPlan.frontend.id === 'uniapp-miniprogram' ? 'uniapp-miniprogram' : 'taro-miniprogram';
    const bundle = buildTerminalExportFiles({
      projectName: project.name,
      slug: project.slug,
      requirement: project.requirement,
      terminalFormFactor: 'miniprogram',
      frontendFramework: mpFramework,
      schemaSql: readTextSafe(path.join(workspacePath, '.pipeline/schema.sql')) || undefined,
      specMd: readTextSafe(path.join(workspacePath, '.pipeline/02-spec.md')) || undefined,
      tokensCss: readTextSafe(path.join(workspacePath, '.pipeline/design-tokens.css')) || undefined,
      tables: extractSchemaSnapshot(workspacePath),
      apiRoutes: extractApiRouteSnapshot(workspacePath),
    });
    const effAppId = WECHAT_APPID_RE.test(cfg.miniprogram.appId) ? cfg.miniprogram.appId : 'touristappid';
    const effApi = cfg.miniprogram.apiBaseUrl || (cfg.cloud.productionDomain.startsWith('https://') ? cfg.cloud.productionDomain : '');
    for (const file of bundle.files) {
      let content = file.content;
      if (file.path === 'project.config.json') {
        try {
          const p = JSON.parse(content) as Record<string, unknown> & { setting?: Record<string, unknown> };
          p.appid = effAppId;
          p.setting = { ...(p.setting ?? {}), urlCheck: true, uploadWithSourceMap: false, minified: true };
          content = `${JSON.stringify(p, null, 2)}\n`;
        } catch { /* ignore */ }
      } else if (file.path === 'src/manifest.json') {
        try {
          const p = JSON.parse(content) as Record<string, unknown> & { 'mp-weixin'?: { appid?: string; setting?: Record<string, unknown> } };
          p['mp-weixin'] = { ...(p['mp-weixin'] ?? {}), appid: effAppId, setting: { ...(p['mp-weixin']?.setting ?? {}), urlCheck: true, minified: true } };
          content = `${JSON.stringify(p, null, 2)}\n`;
        } catch { /* ignore */ }
      } else if (effApi && (file.path === 'src/adapters/wx-request.ts' || file.path === 'src/services/request.ts')) {
        content = content.replace('https://api.example.com', effApi);
      }
      writeIfSafe(workspacePath, `miniprogram/${file.path}`, content, written);
    }
  }

  if (cfg.cloud.deployTarget === 'ssh-docker' && cfg.cloud.autoHttpsCaddy && cfg.cloud.productionDomain) {
    let host = 'app.example.com';
    try { host = new URL(cfg.cloud.productionDomain).hostname; } catch { /* ignore */ }
    const topology = detectWorkspaceDeployTopology(workspacePath, project);
    writeIfSafe(workspacePath, 'Caddyfile', buildProductionCaddyfile(host, topology), written);
    writeIfSafe(workspacePath, 'docker-compose.prod.yml', buildProductionComposeYaml(topology, project.slug), written);
  }

  if (!fs.existsSync(path.join(workspacePath, '.github/workflows/ci-release.yml'))) {
    writeIfSafe(workspacePath, '.github/workflows/ci-release.yml', buildWebCiReleaseWorkflow(project), written);
  }
  const shouldHydrateDesktop = ff === 'desktop' || fs.existsSync(path.join(workspacePath, 'src-tauri'));
  if (shouldHydrateDesktop && !fs.existsSync(path.join(workspacePath, '.github/workflows/desktop-release.yml'))) {
    const deskPlan = resolveFrameworkPlan({ requirement: project.requirement, targetType: 'desktop', preferences: project.stackPreferences ?? null });
    writeIfSafe(workspacePath, '.github/workflows/desktop-release.yml', buildDesktopReleaseWorkflow(project, deskPlan.frontend.id === 'electron-desktop'), written);
  }

  writeIfSafe(workspacePath, 'STORE_SUBMISSION_CHECKLIST.md', buildSubmissionChecklistMd(project, ff, cfg, secrets), written);
  return { filesWritten: written, config: cfg };
}

export function runReleasePreflight(workspacePath: string, project: ProjectRecord, terminalFormFactor?: TerminalFormFactor): ReleasePreflightReport {
  const ff = terminalFormFactor ?? resolveTerminalFormFactor(project);
  const cfg = loadReleaseConfig(workspacePath, project);
  const secrets = getReleaseSecretPresence(workspacePath);
  const adbBin = resolveAdbBinary();
  const toolchain = {
    docker: isDockerAvailable(),
    ssh: commandExists('ssh'),
    eas: commandExists('eas'),
    miniprogramCi: Boolean(resolveMiniprogramCiBinary(workspacePath)),
    adb: Boolean(adbBin),
    wechatDevtoolsCli: detectWechatDevtoolsCli(),
    lanIp: detectLanIpv4(),
  };

  const items: ReleasePreflightItem[] = [];
  const push = (it: ReleasePreflightItem) => items.push(it);

  // Common / Cloud checks
  if (cfg.cloud.deployTarget === 'local-sandbox') {
    push({ id: 'cloud_target', group: 'cloud', status: 'warn', title: '云端部署渠道尚未绑定正式服务器', detail: '当前为本地沙箱模式；上架 App/小程序前建议配置 SSH + 自动 HTTPS 或云端 CD Webhook。', fieldHint: 'cloud.deployTarget' });
  } else if (cfg.cloud.deployTarget === 'ssh-docker') {
    push({ id: 'cloud_ssh', group: 'cloud', status: cfg.cloud.deployEndpoint ? 'pass' : 'fail', title: 'SSH 服务器目标', detail: cfg.cloud.deployEndpoint || '请填写 user@host:/srv/app 格式的云服务器目标。', fieldHint: 'cloud.deployEndpoint' });
    push({ id: 'cloud_https', group: 'cloud', status: cfg.cloud.productionDomain.startsWith('https://') ? 'pass' : 'warn', title: '自动 HTTPS 域名', detail: cfg.cloud.productionDomain.startsWith('https://') ? cfg.cloud.productionDomain : '配置正式 https:// 域名后可一键生成 Caddy 自动签发 SSL 配置。', autoFixable: Boolean(cfg.cloud.productionDomain), fieldHint: 'cloud.productionDomain' });
    push({ id: 'cloud_ssh_key_advisory', group: 'cloud', status: 'warn', title: '免 SSH 私钥安全建议', detail: '生产环境建议优先使用 Webhook CD / 阿里云云效 Flow / 腾讯云 CODING / 容器托管，避免长期托管 SSH 私钥。' });
  } else if (cfg.cloud.deployTarget === 'webhook-cd') {
    push({ id: 'cloud_webhook', group: 'cloud', status: cfg.cloud.deployEndpoint.startsWith('https://') ? 'pass' : 'fail', title: '云端 CD Webhook 地址', detail: cfg.cloud.deployEndpoint || '请填写阿里云云效 Flow / 腾讯云 CODING / Vercel / GitHub Actions 部署 Webhook URL。', fieldHint: 'cloud.deployEndpoint' });
  } else if (cfg.cloud.deployTarget === 'docker-local') {
    push({ id: 'cloud_docker', group: 'cloud', status: toolchain.docker ? 'pass' : 'fail', title: '宿主机 Docker Daemon', detail: toolchain.docker ? 'Docker 已就绪' : '宿主机未启动 Docker Daemon' });
  }

  // Mobile checks
  if (isMobileFamily(ff) || fs.existsSync(path.join(workspacePath, 'app'))) {
    const hasPkg = fs.existsSync(path.join(workspacePath, 'app/package.json'));
    const hasIcon = fs.existsSync(path.join(workspacePath, 'app/assets/icon.png')) && fs.existsSync(path.join(workspacePath, 'app/assets/splash.png'));
    const hasPrivacy = fs.existsSync(path.join(workspacePath, 'app/ios/PrivacyInfo.xcprivacy'));
    push({ id: 'mobile_pkg', group: 'mobile', status: hasPkg ? 'pass' : 'fail', title: 'Expo 可构建工程件 (package.json / index.js)', detail: hasPkg ? 'app/package.json 已就绪' : '缺少 app/package.json，点击「一键补齐工程件」自动生成。', autoFixable: !hasPkg });
    push({ id: 'mobile_icon', group: 'mobile', status: hasIcon ? 'pass' : 'fail', title: '1024×1024 应用图标与启动屏', detail: hasIcon ? (cfg.mobile.hasCustomIcon ? '已使用自定义图标' : '已生成品牌默认图标与启动屏') : '缺少 icon.png / splash.png，点击「一键补齐工程件」自动生成。', autoFixable: !hasIcon });
    push({ id: 'mobile_privacy', group: 'mobile', status: hasPrivacy ? 'pass' : 'fail', title: 'Apple 强制隐私清单 (PrivacyInfo.xcprivacy)', detail: hasPrivacy ? 'app/ios/PrivacyInfo.xcprivacy 已就绪' : '缺失会导致 App Store 审核被拒，点击「一键补齐工程件」自动生成。', autoFixable: !hasPrivacy });
    const prodApi = cfg.mobile.apiBaseUrl;
    const isLocalApi = !prodApi || /127\.0\.0\.1|localhost/.test(prodApi);
    push({ id: 'mobile_api', group: 'mobile', status: !isLocalApi && prodApi.startsWith('https://') ? 'pass' : 'warn', title: 'App 正式 HTTPS API 地址', detail: !isLocalApi && prodApi.startsWith('https://') ? prodApi : '尚未填写正式 HTTPS 域名（本地真机测试不受影响，商店打包前必须配置）。', fieldHint: 'mobile.apiBaseUrl' });
    push({ id: 'mobile_expo_token', group: 'mobile', status: secrets.expoToken ? 'pass' : 'warn', title: 'EAS 云端构建凭据 (EXPO_TOKEN)', detail: secrets.expoToken ? '已加密保存' : '未配置时无法自动提交 EAS 云端 .ipa/.aab 打包。', fieldHint: 'secrets.expoToken' });
    push({ id: 'mobile_store_keys', group: 'mobile', status: (secrets.appleAscKey || secrets.googlePlayJson) ? 'pass' : 'warn', title: '商店自动提审凭据 (App Store / Google Play)', detail: `iOS: ${secrets.appleAscKey ? '已配置' : '未配置'} · Android: ${secrets.googlePlayJson ? '已配置' : '未配置'}`, fieldHint: 'secrets.appleAscKey' });
  }

  // MiniProgram checks
  if (ff === 'miniprogram' || WECHAT_APPID_RE.test(cfg.miniprogram.appId)) {
    const hasMpDir = fs.existsSync(path.join(workspacePath, 'miniprogram/project.config.json'));
    const hasMultiTab = fs.existsSync(path.join(workspacePath, 'miniprogram/src/pages/explore/index.tsx')) || fs.existsSync(path.join(workspacePath, 'miniprogram/src/pages/explore/index.vue'));
    push({ id: 'mp_project', group: 'miniprogram', status: hasMpDir && hasMultiTab ? 'pass' : 'fail', title: '微信小程序多页可编译工程 (miniprogram/)', detail: hasMpDir && hasMultiTab ? '已包含完整构建配置、3 个独立 Tab 页面与隐私弹窗组件' : '尚未物化完整多页小程序工程，点击「一键补齐工程件」自动生成。', autoFixable: !(hasMpDir && hasMultiTab) });
    push({ id: 'mp_appid', group: 'miniprogram', status: WECHAT_APPID_RE.test(cfg.miniprogram.appId) ? 'pass' : 'warn', title: '微信小程序正式 AppID', detail: WECHAT_APPID_RE.test(cfg.miniprogram.appId) ? cfg.miniprogram.appId : '游客号 touristappid 仅能模拟器预览；真机扫码/上传体验版需填写 wx 开头的 AppID。', fieldHint: 'miniprogram.appId' });
    push({ id: 'mp_key', group: 'miniprogram', status: secrets.wechatPrivateKey ? 'pass' : 'warn', title: '微信代码上传私钥 (miniprogram-ci)', detail: secrets.wechatPrivateKey ? '已加密保存' : '配置后可一键生成微信真机预览二维码并自动上传体验版。', fieldHint: 'secrets.wechatPrivateKey' });
    const mpApiOk = cfg.miniprogram.apiBaseUrl.startsWith('https://') && !/127\.0\.0\.1|localhost/.test(cfg.miniprogram.apiBaseUrl);
    push({ id: 'mp_api', group: 'miniprogram', status: mpApiOk ? 'pass' : 'warn', title: '小程序合法 HTTPS 请求域名', detail: mpApiOk ? cfg.miniprogram.apiBaseUrl : '生产上传前需配置已在微信公众平台加白名单的 HTTPS 域名。', fieldHint: 'miniprogram.apiBaseUrl' });
  }

  const ciFileRel = ff === 'desktop' ? '.github/workflows/desktop-release.yml' : '.github/workflows/ci-release.yml';
  const hasCiWorkflow = fs.existsSync(path.join(workspacePath, ciFileRel));
  push({ id: 'common_ci_workflow', group: 'common', status: hasCiWorkflow ? 'pass' : 'warn', title: '确定性 CI/CD 发布工作流模板', detail: hasCiWorkflow ? `${ciFileRel} 已就绪（零生产密钥给 AI）` : `点击「一键补齐工程件」自动生成 ${ciFileRel}。`, autoFixable: !hasCiWorkflow });
  push({ id: 'common_checklist', group: 'common', status: fs.existsSync(path.join(workspacePath, 'STORE_SUBMISSION_CHECKLIST.md')) ? 'pass' : 'warn', title: '项目专属上架自检清单', detail: fs.existsSync(path.join(workspacePath, 'STORE_SUBMISSION_CHECKLIST.md')) ? 'STORE_SUBMISSION_CHECKLIST.md 已生成' : '点击「一键补齐工程件」自动生成。', autoFixable: !fs.existsSync(path.join(workspacePath, 'STORE_SUBMISSION_CHECKLIST.md')) });

  const passWeight = items.reduce((acc, it) => acc + (it.status === 'pass' ? 1 : it.status === 'warn' ? 0.5 : 0), 0);
  const score = items.length ? Math.round((passWeight / items.length) * 100) : 100;
  const ready = !items.some((it) => it.status === 'fail');
  return { ready, score, generatedAt: new Date().toISOString(), toolchain, items };
}

export async function prepareLocalRealDeviceTest(
  workspacePath: string,
  project: ProjectRecord,
  opts?: { terminalFormFactor?: TerminalFormFactor; previewPort?: number }
): Promise<LocalRealDeviceSession> {
  const ff = opts?.terminalFormFactor ?? resolveTerminalFormFactor(project);
  const { config } = ensureReleaseArtifacts(workspacePath, project, ff);
  const lanIp = detectLanIpv4();
  const port = opts?.previewPort && opts.previewPort > 0 ? opts.previewPort : 4000;
  const apiBaseUrl = lanIp ? `http://${lanIp}:${port}` : `http://127.0.0.1:${port}`;

  let usbAdbConnected = false;
  let usbAdbSummary = '未检测到 USB Android 真机（可直接使用 Wi-Fi 扫码）';
  const adbBin = resolveAdbBinary();
  if (adbBin) {
    try {
      const out = await execFileAsync(adbBin, ['devices'], { timeout: 2500 });
      const serial = out.stdout.split(/\r?\n/).slice(1).map((l) => l.trim()).find((l) => /\tdevice\s*$/.test(l))?.split('\t')[0]?.trim();
      if (serial) {
        usbAdbConnected = true;
        await execFileAsync(adbBin, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`], { timeout: 2500 }).catch(() => {});
        usbAdbSummary = `已连接 USB 真机 ${serial} 并自动完成端口转发 (adb reverse tcp:${port})`;
      }
    } catch { /* ignore */ }
  }

  const secrets = getReleaseSecretPresence(workspacePath);
  if (ff === 'miniprogram') {
    const mpDir = path.join(workspacePath, 'miniprogram');
    const canWechatCiPreview = WECHAT_APPID_RE.test(config.miniprogram.appId) && secrets.wechatPrivateKey && Boolean(resolveMiniprogramCiBinary(workspacePath));
    return {
      terminalFormFactor: ff,
      lanIp,
      apiBaseUrl,
      usbAdbConnected,
      usbAdbSummary,
      expoUrl: null,
      qrDataUrl: encodeQrDataUrl(apiBaseUrl, { size: 220 }),
      projectDir: mpDir,
      quickCommands: [
        `cd "${mpDir}" && npm install`,
        `npm run build:weapp`,
      ],
      notes: [
        '在微信开发者工具中导入上述 miniprogram/ 目录，并勾选「不校验合法域名、TLS 版本及 HTTPS 证书」。',
        '填写免费测试号或个人小程序 AppID 即可弹出微信真机预览二维码；配置 Uploading 私钥后可在本面板一键出码。',
      ],
      canWechatCiPreview,
    };
  }

  const expoUrl = lanIp ? `exp://${lanIp}:8081` : 'exp://127.0.0.1:8081';
  const appDir = path.join(workspacePath, 'app');
  return {
    terminalFormFactor: ff,
    lanIp,
    apiBaseUrl,
    usbAdbConnected,
    usbAdbSummary,
    expoUrl,
    qrDataUrl: encodeQrDataUrl(expoUrl, { size: 220 }),
    projectDir: appDir,
    quickCommands: [
      `cd "${appDir}" && npm install`,
      `EXPO_PUBLIC_API_URL=${apiBaseUrl} npx expo start --lan`,
    ],
    notes: [
      '手机安装免费 Expo Go，连接同一 Wi-Fi 后扫上方二维码即可在真机实时联调。',
      usbAdbConnected
        ? '已自动为 USB Android 真机配置 adb reverse，亦可直接使用 http://127.0.0.1:4000。'
        : '如需测蓝牙/安全芯片/自定义原生插件，可执行 npx expo run:android 或 Xcode 免费个人签名真机调试。',
    ],
    canWechatCiPreview: false,
  };
}
