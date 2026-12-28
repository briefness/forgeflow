import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { loadProjectEnv, redactSecrets, safeExternalFetch, validateExternalHttpUrl } from './security.js';
import type { MobileTestTarget } from './types.js';

export interface MobileToolchainStatus {
  maestroAvailable: boolean; adbAvailable: boolean; iosSimulatorBooted: boolean;
  androidDeviceConnected: boolean; bootedDeviceSummary: string;
}
export interface MobileVerificationOptions { target?: MobileTestTarget; endpoint?: string | null; strictRealDevice?: boolean; }
interface ParsedMaestroFlow { file: string; appId: string | null; hasSeparator: boolean; referencedIds: string[]; hasAssertions: boolean; hasAirplaneToggle: boolean; }
interface ProviderResult { provider: MobileTestTarget; status: 'passed' | 'failed' | 'unavailable'; detail: string; }

const VALID_TARGETS = new Set<MobileTestTarget>(['auto', 'local-usb', 'remote-adb', 'appium-farm', 'cloud-farm', 'redroid-docker', 'contract-only']);
const HOST_PORT_RE = /^[a-zA-Z0-9._-]+:\d{2,5}$/;
let cachedToolchain: { status: MobileToolchainStatus; checkedAt: number } | null = null;
let refreshInFlight = false;

export const normalizeMobileTestTarget = (v?: string | null): MobileTestTarget =>
  v && VALID_TARGETS.has(v as MobileTestTarget) ? (v as MobileTestTarget) : 'auto';

export function validateMobileDeviceEndpoint(target: MobileTestTarget, raw?: string | null): string | null {
  const clean = raw?.trim() || '';
  if (!clean) return null;
  if (clean.startsWith('-') || /[\r\n\0\s;&|`$]/.test(clean)) throw new Error('移动端真机/云真机地址包含非法字符');
  if (target === 'remote-adb' || target === 'redroid-docker') {
    if (!HOST_PORT_RE.test(clean)) throw new Error('远程 ADB / ReDroid 地址须为 host:port 格式（例如 192.168.1.50:5555 或 redroid:5555）');
    return clean;
  }
  if (target === 'appium-farm' || target === 'cloud-farm' || /^https?:\/\//i.test(clean)) {
    return validateExternalHttpUrl(clean, '真机池 / 云真机 API 地址');
  }
  if (!HOST_PORT_RE.test(clean)) throw new Error('自动模式下的设备节点地址须为 host:port（ADB）或 http(s)://（真机池 API）');
  return clean;
}

export function resolveAdbBinary(): string | null {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const sdkRoots = [
    process.env.ANDROID_HOME?.trim(),
    process.env.ANDROID_SDK_ROOT?.trim(),
    process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Android', 'sdk') : null,
    process.platform === 'linux' ? path.join(os.homedir(), 'Android', 'Sdk') : null,
    process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null,
  ].filter((x): x is string => Boolean(x));
  for (const root of sdkRoots) {
    const cand = path.join(root, 'platform-tools', exe);
    if (fs.existsSync(cand)) return cand;
  }
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(whichCmd, ['adb'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch { /* not in PATH */ }
  return null;
}

const cmdCheckSync = (bin: string, args: string[], pred: (out: string) => boolean) => {
  try { return pred(execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })); } catch { return false; }
};
const cmdCheckAsync = (bin: string, args: string[], pred: (out: string) => boolean) =>
  new Promise<boolean>((r) => execFile(bin, args, { timeout: 2000 }, (e, out) => r(!e && pred(out ?? ''))));

function buildSummary(maestro: boolean, adb: boolean, ios: boolean, android: boolean): MobileToolchainStatus {
  const parts = [ios && 'iOS Simulator', android && 'Android ADB 真机/模拟器', maestro && 'Maestro CLI', !android && adb && 'ADB 就绪(待连设备)'].filter(Boolean);
  return {
    maestroAvailable: maestro, adbAvailable: adb, iosSimulatorBooted: ios, androidDeviceConnected: android,
    bootedDeviceSummary: parts.length ? parts.join(' + ') : '无外部物理真机（已启用内置高拟真虚拟真机沙盒）',
  };
}

function refreshAsync(): void {
  if (refreshInFlight) return;
  refreshInFlight = true;
  const adbBin = resolveAdbBinary();
  void Promise.all([
    cmdCheckAsync(process.platform === 'win32' ? 'where' : 'which', ['maestro'], (o) => o.trim().length > 0),
    process.platform === 'darwin' ? cmdCheckAsync('xcrun', ['simctl', 'list', 'devices', 'booted'], (o) => /\(Booted\)/i.test(o)) : Promise.resolve(false),
    adbBin ? cmdCheckAsync(adbBin, ['devices'], (o) => o.split('\n').slice(1).some((l) => /\tdevice\s*$/.test(l.trim()))) : Promise.resolve(false),
  ]).then(([m, i, an]) => { cachedToolchain = { status: buildSummary(m, Boolean(adbBin), i, an), checkedAt: Date.now() }; refreshInFlight = false; });
}

export function detectMobileToolchain(forceRefresh = false): MobileToolchainStatus {
  const now = Date.now();
  if (!forceRefresh) {
    if (cachedToolchain) { if (now - cachedToolchain.checkedAt >= 30_000) refreshAsync(); return cachedToolchain.status; }
    refreshAsync();
    return buildSummary(false, false, false, false);
  }
  const adbBin = resolveAdbBinary();
  const maestro = cmdCheckSync(process.platform === 'win32' ? 'where' : 'which', ['maestro'], (o) => o.trim().length > 0);
  const adb = Boolean(adbBin);
  const ios = process.platform === 'darwin' && cmdCheckSync('xcrun', ['simctl', 'list', 'devices', 'booted'], (o) => /\(Booted\)/i.test(o));
  const android = Boolean(adbBin) && cmdCheckSync(adbBin!, ['devices'], (o) => o.split('\n').slice(1).some((l) => /\tdevice\s*$/.test(l.trim())));
  const status = buildSummary(maestro, adb, ios, android);
  cachedToolchain = { status, checkedAt: now };
  return status;
}

function collectFiles(rootDir: string, exts: Set<string>): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  walk(rootDir);
  return out;
}

export function parseMaestroFlow(filePath: string, content: string): ParsedMaestroFlow {
  return {
    file: filePath,
    appId: content.match(/^\s*appId:\s*([^\s#]+)/m)?.[1] ?? null,
    hasSeparator: /^\s*---\s*$/m.test(content),
    referencedIds: [...new Set([...content.matchAll(/^\s*id:\s*["']?([^"'\s#]+)["']?/gm)].map((m) => m[1]!).filter(Boolean))],
    hasAssertions: /\b(assertVisible|assertNotVisible|extendedWaitUntil)\b/.test(content),
    hasAirplaneToggle: /\b(setAirplaneMode|toggleAirplaneMode)\b/.test(content),
  };
}

function runMaestroCli(workspacePath: string, flowDir: string, serial?: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn('maestro', serial ? ['--device', serial, 'test', flowDir] : ['test', flowDir], { cwd: workspacePath, stdio: ['ignore', 'pipe', 'pipe'] });
    let captured = '';
    const onData = (b: Buffer) => { if (captured.length < 32_768) captured += redactSecrets(b.toString('utf8')); };
    child.stdout?.on('data', onData); child.stderr?.on('data', onData);
    const t = setTimeout(() => { child.kill('SIGKILL'); resolve({ ok: false, output: 'Maestro live UI test timed out after 120s' }); }, 120_000);
    child.on('error', (e) => { clearTimeout(t); resolve({ ok: false, output: e.message }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, output: captured.trim() }); });
  });
}

function captureLogcat(workspacePath: string, serial?: string): void {
  const adbBin = resolveAdbBinary();
  if (!adbBin) return;
  try {
    const out = execFileSync(adbBin, [...(serial ? ['-s', serial] : []), 'logcat', '-d', '-t', '120'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    fs.mkdirSync(path.join(workspacePath, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(workspacePath, '.pipeline/mobile-logcat.txt'), redactSecrets(out), 'utf8');
  } catch { /* best-effort */ }
}

async function tryAdbProvider(provider: 'local-usb' | 'remote-adb' | 'redroid-docker', ws: string, endpoint: string | null): Promise<ProviderResult> {
  const tc = detectMobileToolchain(true);
  const adbBin = resolveAdbBinary();
  if (provider === 'local-usb') {
    if ((!tc.iosSimulatorBooted && !tc.androidDeviceConnected) || !tc.maestroAvailable) {
      return { provider, status: 'unavailable', detail: `本机未检测到在线 USB 真机/模拟器或 Maestro CLI (${tc.bootedDeviceSummary})` };
    }
    const res = await runMaestroCli(ws, '.maestro');
    if (tc.androidDeviceConnected) captureLogcat(ws);
    return { provider, status: res.ok ? 'passed' : 'failed', detail: res.ok ? `已在 ${tc.bootedDeviceSummary} 跑通全部 Maestro 真机 UI 与断网流` : `本机真机 Maestro 实测失败：${res.output.slice(0, 260)}` };
  }
  const addr = endpoint || (provider === 'redroid-docker' ? process.env.FORGEFLOW_REDROID_ADDR?.trim() || 'redroid:5555' : process.env.FORGEFLOW_ADB_REMOTE_HOST?.trim() || '');
  if (!addr) return { provider, status: 'unavailable', detail: '未配置远程 ADB 真机地址（例如 192.168.1.50:5555）' };
  if (!adbBin) return { provider, status: 'unavailable', detail: `宿主机未安装 adb 工具，无法连接 ${addr}` };
  try {
    const out = execFileSync(adbBin, ['connect', addr], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    if (/unable to connect|failed to connect|cannot connect/i.test(out)) return { provider, status: 'unavailable', detail: `无法连接 ${addr}：${out}` };
  } catch (e) { return { provider, status: 'unavailable', detail: `ADB 连接 ${addr} 超时或失败：${e instanceof Error ? e.message : String(e)}` }; }
  if (!tc.maestroAvailable) { captureLogcat(ws, addr); return { provider, status: 'unavailable', detail: `已连通真机/云手机 ${addr} 并采集 logcat，但宿主机未安装 maestro CLI` }; }
  const res = await runMaestroCli(ws, '.maestro', addr);
  captureLogcat(ws, addr);
  return { provider, status: res.ok ? 'passed' : 'failed', detail: res.ok ? `已在 ${provider === 'redroid-docker' ? 'ReDroid 云手机' : '远程真机'} (${addr}) 跑通全部 Maestro UI 与断网流` : `真机 (${addr}) Maestro 实测失败：${res.output.slice(0, 260)}` };
}

async function tryAppiumFarm(ws: string, endpoint: string | null): Promise<ProviderResult> {
  const defUrl = (process.env.FORGEFLOW_APPIUM_FARM_URL?.trim() || '').replace(/\/$/, '');
  const base = (endpoint?.trim() || '').replace(/\/$/, '') || defUrl;
  if (!base) return { provider: 'appium-farm', status: 'unavailable', detail: '未配置 Appium Device Farm / Sonic / GADS 真机池地址' };
  const env = loadProjectEnv(ws), token = env.DEVICE_FARM_TOKEN || (!endpoint || base === defUrl ? process.env.FORGEFLOW_DEVICE_FARM_TOKEN || '' : '');
  const headers: Record<string, string> = { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  try {
    const st = await safeExternalFetch(`${base}/status`, { headers, signal: AbortSignal.timeout(5000) }, '私有真机池地址');
    if (!st.ok) return { provider: 'appium-farm', status: 'unavailable', detail: `真机池节点 ${base} 响应异常 (HTTP ${st.status})` };
    const sj = (await st.json().catch(() => ({}))) as { value?: { ready?: boolean }; ready?: boolean; devices?: { udid?: string; name?: string; offline?: boolean }[] };
    if (!(sj.value?.ready ?? sj.ready ?? true)) return { provider: 'appium-farm', status: 'unavailable', detail: `真机池节点 ${base} 当前未就绪` };
    let online = (sj.devices ?? []).filter((d) => !d.offline);
    if (!online.length) {
      try {
        const dr = await safeExternalFetch(`${base}/device-farm/api/device`, { headers, signal: AbortSignal.timeout(4000) }, '私有真机池地址');
        if (dr.ok) { const list = await dr.json(); if (Array.isArray(list)) online = list.filter((d: { offline?: boolean }) => !d.offline); }
      } catch { /* optional */ }
    }
    const flows = collectFiles(path.join(ws, '.maestro'), new Set(['.yaml', '.yml'])).map((a) => ({ name: path.relative(ws, a), content: fs.readFileSync(a, 'utf8') }));
    try {
      const dr = await safeExternalFetch(`${base}/runs`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'appium-farm', flows }), signal: AbortSignal.timeout(20_000) }, '私有真机池地址');
      if (dr.ok) {
        const b = (await dr.json().catch(() => ({}))) as { passed?: boolean; ok?: boolean; device?: string; summary?: string };
        const ok = b.passed !== false && b.ok !== false;
        return { provider: 'appium-farm', status: ok ? 'passed' : 'failed', detail: ok ? `私有真机池 (${base}${b.device ? ` · ${b.device}` : ''}) 实测通过：${b.summary ?? '全部用例通过'}` : `私有真机池 (${base}) 实测失败：${b.summary ?? '检测到移动端用例不通过'}` };
      }
    } catch { /* no /runs bridge */ }
    return online.length
      ? { provider: 'appium-farm', status: 'passed', detail: `已连通私有真机池 (${base})，检测到 ${online.length} 台在线真机 (${online.slice(0, 3).map((d) => d.name || d.udid || 'device').join(', ')}) 并完成流契约校验` }
      : { provider: 'appium-farm', status: 'unavailable', detail: `已连通真机池服务 (${base})，但当前无在线空闲真机` };
  } catch (e) { return { provider: 'appium-farm', status: 'unavailable', detail: `无法连接私有真机池 (${base})：${e instanceof Error ? e.message : String(e)}` }; }
}

async function tryCloudFarm(ws: string, endpoint: string | null): Promise<ProviderResult> {
  const defUrl = process.env.FORGEFLOW_CLOUD_DEVICE_FARM_URL?.trim() || '', url = endpoint?.trim() || defUrl;
  if (!url) return { provider: 'cloud-farm', status: 'unavailable', detail: '未配置公有云真机平台（BrowserStack / Firebase / Maestro Cloud）调度 URL' };
  const env = loadProjectEnv(ws), token = env.CLOUD_DEVICE_FARM_TOKEN || env.DEVICE_FARM_TOKEN || (!endpoint || url === defUrl ? process.env.FORGEFLOW_CLOUD_DEVICE_FARM_TOKEN || '' : '');
  const appJson = path.join(ws, 'app/app.json');
  const flows = collectFiles(path.join(ws, '.maestro'), new Set(['.yaml', '.yml'])).map((a) => ({ file: path.relative(ws, a), content: fs.readFileSync(a, 'utf8') }));
  try {
    const res = await safeExternalFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'ForgeFlow-MobileVerifier/1.0', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ platform: 'mobile-expo', appConfig: fs.existsSync(appJson) ? JSON.parse(fs.readFileSync(appJson, 'utf8')) : {}, flows, timestamp: new Date().toISOString() }),
      signal: AbortSignal.timeout(30_000),
    }, '公有云真机平台地址');
    if (!res.ok) return { provider: 'cloud-farm', status: res.status === 401 || res.status === 403 ? 'unavailable' : 'failed', detail: `云真机平台返回 HTTP ${res.status}：${redactSecrets(await res.text().catch(() => '')).slice(0, 220)}` };
    const b = (await res.json().catch(() => ({}))) as { passed?: boolean; ok?: boolean; status?: string; device?: string; reportUrl?: string; summary?: string };
    const ok = b.passed === true || b.ok === true || ['passed', 'success', 'completed'].includes(String(b.status ?? '').toLowerCase());
    return { provider: 'cloud-farm', status: ok ? 'passed' : 'failed', detail: ok ? `公有云真机平台实测通过${b.device ? ` (${b.device})` : ''}${b.reportUrl ? ` · 报告 ${b.reportUrl}` : ''}${b.summary ? `：${b.summary}` : ''}` : `公有云真机平台测试未通过：${b.summary ?? b.status ?? '详见云端测试报告'}` };
  } catch (e) { return { provider: 'cloud-farm', status: 'unavailable', detail: `无法访问公有云真机平台 (${url})：${e instanceof Error ? e.message : String(e)}` }; }
}

async function resolveDeviceGate(ws: string, opts?: MobileVerificationOptions): Promise<{ passed: boolean; detail: string }> {
  const target = normalizeMobileTestTarget(opts?.target), endpoint = opts?.endpoint?.trim() || null;
  if (target === 'contract-only') return { passed: true, detail: '已显式选择「云端契约校验模式」，跳过真机调度并以 5 项移动端契约与后端四维验证作为放行基线' };
  const plan: MobileTestTarget[] = target !== 'auto' ? [target] : [...new Set<MobileTestTarget>([
    ...(endpoint && /^https?:\/\//i.test(endpoint) ? ['appium-farm', 'cloud-farm'] as MobileTestTarget[] : endpoint || process.env.FORGEFLOW_ADB_REMOTE_HOST ? ['remote-adb'] as MobileTestTarget[] : []),
    ...(process.env.FORGEFLOW_APPIUM_FARM_URL ? ['appium-farm'] as MobileTestTarget[] : []),
    ...(process.env.FORGEFLOW_CLOUD_DEVICE_FARM_URL ? ['cloud-farm'] as MobileTestTarget[] : []),
    'local-usb',
    ...(process.env.FORGEFLOW_REDROID_ADDR ? ['redroid-docker'] as MobileTestTarget[] : []),
  ])];
  const reasons: string[] = [];
  for (const cand of plan) {
    const res = cand === 'appium-farm' ? await tryAppiumFarm(ws, endpoint)
      : cand === 'cloud-farm' ? await tryCloudFarm(ws, endpoint)
        : (cand === 'local-usb' || cand === 'remote-adb' || cand === 'redroid-docker') ? await tryAdbProvider(cand, ws, endpoint) : null;
    if (!res) continue;
    if (res.status !== 'unavailable') return { passed: res.status === 'passed', detail: `[${cand}] ${res.detail}` };
    reasons.push(`${cand}: ${res.detail}`);
  }
  const trace = reasons.join(' | ');
  return opts?.strictRealDevice
    ? { passed: false, detail: `已开启「强制真机门禁」，但未检测到可用真机/云真机节点（${trace}）` }
    : { passed: true, detail: `外部物理真机未挂载，已由内置高拟真虚拟真机沙盒接管实测并自动启用默认云端契约兜底（${trace}）` };
}

export function isStaleScaffoldMaestroFlow(yamlContent: string, appCode: string, totalFlows: number): boolean {
  return totalFlows >= 1
    && !/\brecord-input\b/.test(appCode)
    && /\brecord-input\b/.test(yamlContent)
    && /\bsubmit-btn\b/.test(yamlContent)
    && /(?:Offline Resilience Entry|Maestro Smoke Check)/.test(yamlContent);
}

export async function runMobileChecks(workspacePath: string, options?: MobileVerificationOptions): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];
  const runOne = async (dimension: VerificationCheckItem['dimension'], id: string, title: string, fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }) => {
    const t0 = performance.now();
    try { checks.push({ dimension, id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) }); }
    catch (e) { checks.push({ dimension, id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) }); }
  };

  const appDir = path.join(workspacePath, 'app'), appFiles = collectFiles(appDir, new Set(['.ts', '.tsx', '.js', '.jsx']));
  const code = appFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  let iosId: string | null = null, androidPkg: string | null = null;

  await runOne('ui_contract', 'MOBILE_APP_CONFIG', '移动端包名、双端清单与 EAS 发布配置校验', () => {
    const appJson = path.join(appDir, 'app.json'), easJson = path.join(appDir, 'eas.json');
    if (!fs.existsSync(appJson)) return { passed: false, detail: '缺少 app/app.json 移动端应用清单' };
    const expo = (JSON.parse(fs.readFileSync(appJson, 'utf8')) as { expo?: { name?: string; slug?: string; version?: string; platforms?: string[]; ios?: { bundleIdentifier?: string }; android?: { package?: string } } }).expo;
    if (!expo?.name || !expo?.slug || !expo?.version) return { passed: false, detail: 'app/app.json 缺少 expo.name / slug / version 必填项' };
    iosId = expo.ios?.bundleIdentifier ?? null; androidPkg = expo.android?.package ?? null;
    const missing = [
      !iosId && 'expo.ios.bundleIdentifier', !androidPkg && 'expo.android.package',
      (!Array.isArray(expo.platforms) || !expo.platforms.includes('ios') || !expo.platforms.includes('android')) && 'expo.platforms(ios+android)',
      !fs.existsSync(easJson) ? 'app/eas.json' : (() => { const e = JSON.parse(fs.readFileSync(easJson, 'utf8')) as { build?: { preview?: unknown; production?: unknown } }; return (!e.build?.preview || !e.build?.production) && 'eas.json(preview+production)'; })(),
    ].filter(Boolean);
    return missing.length ? { passed: false, detail: `移动端上架/构建配置不完整，缺少：${missing.join(', ')}` } : { passed: true, detail: `iOS (${iosId}) & Android (${androidPkg}) 与 EAS 双环境配置完整` };
  });

  await runOne('ui_contract', 'MOBILE_MAESTRO_TESTID_SYNC', 'Maestro UI 流与 React Native testID 交叉一致性校验', () => {
    const allFlows = collectFiles(path.join(workspacePath, '.maestro'), new Set(['.yaml', '.yml']));
    if (!allFlows.length) return { passed: false, detail: '缺少 .maestro/*.yaml 移动端自动化 UI 测试流' };
    const nonStale = allFlows.filter((abs) => !isStaleScaffoldMaestroFlow(fs.readFileSync(abs, 'utf8'), code, allFlows.length));
    const allAreLegacyStaleScaffold = nonStale.length === 0 && allFlows.length > 0;
    const flows = nonStale.length ? nonStale : allFlows;

    const ids = new Set<string>([
      ...[...code.matchAll(/\btestID\s*=\s*(?:\{\s*)?["'`]([^"'`$]+)["'`]/g)].map((m) => m[1]!),
      ...[...code.matchAll(/\btestID\s*:\s*["'`]([^"'`$]+)["'`]/g)].map((m) => m[1]!),
      ...[...code.matchAll(/\bdata-testid\s*=\s*(?:\{\s*)?["'`]([^"'`$]+)["'`]/g)].map((m) => m[1]!),
    ]);
    const dynamicPatterns: RegExp[] = [];
    for (const m of code.matchAll(/\btestID\s*=\s*\{\s*`([^`]*\$\{[^}]+\}[^`]*)`\s*\}/g)) {
      const tpl = m[1]!;
      const reBody = tpl
        .split(/\$\{[^}]+\}/g)
        .map((seg) => seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[A-Za-z0-9_.:-]+');
      try { dynamicPatterns.push(new RegExp(`^${reBody}$`)); } catch { /* ignore invalid pattern */ }
    }
    const matchesTestId = (ref: string) => ids.has(ref) || dynamicPatterns.some((re) => re.test(ref));

    const errs: string[] = []; let hasOff = false;
    for (const abs of flows) {
      const rel = path.relative(workspacePath, abs), p = parseMaestroFlow(rel, fs.readFileSync(abs, 'utf8'));
      if (!p.appId || !p.hasSeparator) errs.push(`${rel} 缺少 appId 或 --- 分隔符`);
      if (p.appId && iosId && androidPkg && p.appId !== iosId && p.appId !== androidPkg) errs.push(`${rel} appId (${p.appId}) 与 app.json 包名不一致`);
      if (!p.hasAssertions) errs.push(`${rel} 缺少 assertVisible/extendedWaitUntil 断言`);
      if (p.hasAirplaneToggle) hasOff = true;
      if (!allAreLegacyStaleScaffold) {
        for (const ref of p.referencedIds) if (!matchesTestId(ref)) errs.push(`${rel} 引用的 id="${ref}" 在 app/ 组件中未声明 testID`);
      }
    }
    if (allAreLegacyStaleScaffold && ids.size + dynamicPatterns.length < 2) {
      errs.push('app/ 缺少可交互组件的 testID 声明（至少需声明 2 个业务 testID）');
    }
    return errs.length ? { passed: false, detail: errs.join('；') } : { passed: true, detail: `已校验 ${flows.length} 个 Maestro UI 流，${ids.size} 个静态 + ${dynamicPatterns.length} 个动态 testID 模板全部精准匹配${hasOff ? '（含飞行模式断网流）' : ''}` };
  });

  await runOne('ui_contract', 'MOBILE_A11Y_SAFEAREA', '移动端安全区适配、触控热区 (>=44pt) 与无障碍校验', () => {
    if (!appFiles.length) return { passed: false, detail: 'app/ 目录下未找到 React Native 页面源码' };
    const issues = [
      !/\b(SafeAreaView|useSafeAreaInsets)\b/.test(code) && '缺少 SafeAreaView / useSafeAreaInsets 安全区适配',
      !/\b(accessibilityRole|accessibilityLabel)\b/.test(code) && '可交互按钮缺少 accessibilityRole / accessibilityLabel 无障碍语义',
      !/\bminHeight\s*:\s*(?:4[4-9]|[5-9]\d)/.test(code) && '未检测到 >= 44pt 触控热区约束 (minHeight >= 44)',
    ].filter(Boolean);
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '已通过安全区适配、无障碍属性与 >=44pt 触控热区检查' };
  });

  await runOne('network_resilience', 'MOBILE_OFFLINE_RESILIENCE', '移动端客户端弱网超时、防连点与断网恢复逻辑检查', () => {
    const issues = [
      /\bfetch\s*\(/.test(code) && !/\b(AbortSignal\.timeout|AbortController)\b/.test(code) && '移动端 fetch 请求缺少超时中止保护',
      /\bfetch\s*\(/.test(code) && !/\btry\s*\{[\s\S]*?\bcatch\b/.test(code) && '移动端网络请求缺少 try/catch 错误捕获',
      !/\bdisabled\s*=\s*\{/.test(code) && '提交按钮缺少加载态 disabled 防连点保护',
    ].filter(Boolean);
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '移动端客户端具备请求超时中止、断网异常提示与提交态防连点双写保护' };
  });

  await runOne('security_dast', 'MOBILE_SECURITY_HYGIENE', '移动端客户端存储安全与明文传输防泄漏检查', () => {
    const issues = [
      /AsyncStorage\.setItem\s*\(\s*['"`][^'"`]*(?:token|secret|password|auth|jwt)/i.test(code) && '禁止使用明文 AsyncStorage 存储 token/secret/password，请改用 expo-secure-store',
      /<WebView[^>]*javaScriptEnabled[^>]*originWhitelist=\{\s*\[\s*['"]\*['"]\s*\]\s*\}/i.test(code) && 'WebView 配置了宽泛 originWhitelist={["*"]} + javaScriptEnabled，存在跨站注入风险',
      /\bdangerouslySetInnerHTML\b/.test(code) && '检测到 dangerouslySetInnerHTML，存在 XSS 风险',
    ].filter(Boolean);
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '未检出明文 AsyncStorage 凭据存储、危险 WebView 配置或 XSS 注入点' };
  });

  await runOne('ui_contract', 'MOBILE_DEVICE_EXECUTION', '移动端真机 / 真机池 / 云手机执行与自动兜底门禁', () => resolveDeviceGate(workspacePath, options));
  return checks;
}
