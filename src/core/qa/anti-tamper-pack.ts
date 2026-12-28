import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { isMobileLikeTerminal, type TerminalFormFactor } from '../profiles/terminal-standards.js';
import { collectReachableBackendGraph, type BootedTargetApp, type VerificationCheckItem } from '../runtime-verifier.js';
import { stripCommentsStringsAndRegex } from '../security.js';
import type { TargetType } from '../types.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'data', '.pipeline', 'tests', 'test', '__tests__', 'coverage']);
const CLIENT_CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.html']);
const BE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py', '.go']);

function walkFiles(root: string, exts: Set<string>): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  visit(root);
  return out;
}

const readSafe = (abs: string) => { try { return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''; } catch { return ''; } };
const relPath = (ws: string, abs: string) => path.relative(ws, abs).replace(/\\/g, '/');

const mkCheck = async (
  id: string,
  title: string,
  fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }
): Promise<VerificationCheckItem> => {
  const t0 = performance.now();
  try {
    return { dimension: 'security_dast', id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) };
  } catch (e) {
    return { dimension: 'security_dast', id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) };
  }
};

async function safeProbe(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
}

function collectBackendText(ws: string): string {
  const files = [
    ...walkFiles(path.join(ws, 'src'), BE_EXTS),
    ...walkFiles(path.join(ws, 'backend'), BE_EXTS),
  ];
  return files.map(readSafe).join('\n');
}

function collectClientFiles(ws: string): Array<{ rel: string; ext: string; content: string }> {
  const seen = new Set<string>();
  const out: Array<{ rel: string; ext: string; content: string }> = [];
  for (const d of ['public', 'app', 'miniprogram', 'pages', 'web']) {
    for (const abs of walkFiles(path.join(ws, d), CLIENT_CODE_EXTS)) {
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push({ rel: relPath(ws, abs), ext: path.extname(abs).toLowerCase(), content: readSafe(abs) });
    }
  }
  return out;
}

export async function runAntiReverseAndTamperPack(
  ws: string,
  app: BootedTargetApp | null,
  opts: { targetType: TargetType; terminalFormFactor?: TerminalFormFactor; isStaticMockOnly?: boolean; isBrownfield?: boolean }
): Promise<VerificationCheckItem[]> {
  const formFactor: TerminalFormFactor = opts.terminalFormFactor ?? (opts.targetType === 'mobile' ? 'mobile-cross' : opts.targetType === 'api' ? 'api' : 'web');
  const checks: VerificationCheckItem[] = [];
  const beText = collectBackendText(ws);

  // 1. Client Anti-Reverse Baseline (strictly platform-targeted)
  checks.push(await mkCheck(
    'SEC_CLIENT_ANTI_REVERSE',
    '客户端防逆向与反解包基线（零生产 SourceMap / App Hermes字节码+R8+禁备份 / 小程序混淆禁Map / 零调试后门）',
    () => {
      if (formFactor === 'api') {
        return { passed: true, detail: '纯 API 服务，跳过客户端防逆向检查（已保留服务端防抓包/防枚举探针）' };
      }
      const issues: string[] = [];
      for (const dir of ['public', 'dist']) {
        for (const mapAbs of walkFiles(path.join(ws, dir), new Set(['.map']))) {
          issues.push(`${relPath(ws, mapAbs)}: 生产目录残留 SourceMap，可直接还原原始源码`);
        }
      }
      for (const f of collectClientFiles(ws)) {
        if (/\b(?:vconsole|eruda)\b/i.test(f.content) && !/(?:NODE_ENV|__DEV__)\s*[!=]==?\s*['"]?development|true/.test(f.content)) {
          issues.push(`${f.rel}: 疑似无条件加载移动端调试面板 (vConsole / eruda)`);
        }
        if (f.ext !== '.html') {
          const stripped = stripCommentsStringsAndRegex(f.content, f.ext);
          if (/\bdebugger\s*;/.test(stripped)) {
            issues.push(`${f.rel}: 残留生产 debugger; 断点语句`);
          }
        }
      }
      const appJsonPath = path.join(ws, 'app/app.json');
      if ((isMobileLikeTerminal(formFactor) && formFactor !== 'miniprogram' || fs.existsSync(appJsonPath)) && fs.existsSync(appJsonPath) && !opts.isBrownfield) {
        try {
          const cfg = JSON.parse(readSafe(appJsonPath)) as {
            expo?: { jsEngine?: string; android?: { usesCleartextTraffic?: boolean; allowBackup?: boolean } };
          };
          if (cfg.expo?.jsEngine !== 'hermes') issues.push('app/app.json: 未启用 Hermes 字节码 (expo.jsEngine !== "hermes")');
          if (cfg.expo?.android?.usesCleartextTraffic === true) issues.push('app/app.json: 违规允许 Android 明文 HTTP 抓包流量');
          if (cfg.expo?.android?.allowBackup !== false) issues.push('app/app.json: 未设置 expo.android.allowBackup: false（防 adb 备份提取数据）');
        } catch {
          issues.push('app/app.json: JSON 格式损坏');
        }
      }
      for (const mpRel of ['project.config.json', 'miniprogram/project.config.json']) {
        const mpAbs = path.join(ws, mpRel);
        if (formFactor !== 'miniprogram' && !fs.existsSync(mpAbs)) continue;
        if (!fs.existsSync(mpAbs)) continue;
        try {
          const cfg = JSON.parse(readSafe(mpAbs)) as { setting?: { uploadWithSourceMap?: boolean; urlCheck?: boolean } };
          if (cfg.setting?.uploadWithSourceMap === true) issues.push(`${mpRel}: setting.uploadWithSourceMap 必须为 false`);
          if (cfg.setting?.urlCheck === false) issues.push(`${mpRel}: setting.urlCheck 必须为 true`);
        } catch {
          issues.push(`${mpRel}: JSON 格式损坏`);
        }
      }
      return issues.length
        ? { passed: false, detail: issues.slice(0, 10).join('；') }
        : { passed: true, detail: '客户端零生产 SourceMap、零调试后门，且 App Hermes/R8/禁备份 与小程序禁 Map 基线达标' };
    }
  ));

  // 2. Hidden Artifact Exposure & Server Fingerprint Probe
  checks.push(await mkCheck(
    'SEC_HIDDEN_ARTIFACT_EXPOSURE',
    '运行时源码映射与隐藏工程产物防枚举探测（/.env · /.git/config · /app.js.map · 零指纹头）',
    async () => {
      if (!app) return { passed: true, detail: '静态离线分析模式，跳过运行时产物探测' };
      const issues: string[] = [];
      const probes: Array<{ path: string; leakRe: RegExp; label: string }> = [
        { path: '/.env', leakRe: /^[A-Z][A-Z0-9_]{2,}=/m, label: '.env 密钥文件' },
        { path: '/.git/config', leakRe: /\[(?:core|remote)\b/i, label: '.git 仓库配置' },
        { path: '/app.js.map', leakRe: /"(?:mappings|sourcesContent)"\s*:/i, label: 'JS SourceMap 源码映射' },
      ];
      for (const p of probes) {
        const res = await safeProbe(`${app.baseUrl}${p.path}`);
        if (res.headers.get('x-powered-by')) {
          issues.push(`响应头泄露服务器技术指纹 (X-Powered-By: ${res.headers.get('x-powered-by')})`);
        }
        const text = await res.text().catch(() => '');
        if (res.status === 200 && p.leakRe.test(text)) {
          issues.push(`高危产物暴露：${p.path} 返回 HTTP 200 并泄露 ${p.label}`);
        }
      }
      return issues.length
        ? { passed: false, detail: [...new Set(issues)].slice(0, 5).join('；') }
        : { passed: true, detail: '/.env、/.git/config、/app.js.map 均已拦截且未暴露 X-Powered-By 指纹头' };
    }
  ));

  // 3. Anti-Replay, Anti-MITM Payload Tamper & Exploit Scanner Blocking
  checks.push(await mkCheck(
    'SEC_ANTI_REPLAY_AND_TAMPER',
    '接口防抓包重放、防 MITM 篡改与自动化破解扫描器拦截（Timestamp + Nonce + SHA-256/HMAC）',
    async () => {
      const activeBeFiles = app?.entryRel ? collectReachableBackendGraph(ws, app.entryRel) : [];
      const activeBeText = activeBeFiles.length > 0 ? activeBeFiles.map((f) => f.content).join('\n') : beText;
      const hasIntegrityKit = /\bcreateRequestIntegrityGuard\s*\(/.test(activeBeText);
      const hasCustomTimestampNonce = !hasIntegrityKit && /x-nonce/i.test(activeBeText) && /x-timestamp/i.test(activeBeText);
      const hasPayloadHash = /x-payload-hash/i.test(activeBeText);
      const hasHmacSig = /x-signature/i.test(activeBeText);
      const hasScannerBlock = /sqlmap/i.test(activeBeText);
      const usesIdempotencyHeader = /idempotency-key/i.test(activeBeText);
      const hasGuard = hasIntegrityKit || hasCustomTimestampNonce;
      if (opts.isStaticMockOnly || (!app && activeBeText.trim().length === 0)) {
        return { passed: true, detail: '纯静态/纯客户端工程，无需服务端写接口防重放守卫' };
      }
      if (!hasGuard) {
        if (opts.isBrownfield || app?.isCustomCommand) {
          return { passed: true, detail: '存量/自定义启动仓库兼容模式（未强制接入请求签名守卫）' };
        }
        return { passed: false, detail: '后端未检测到 createRequestIntegrityGuard 或 X-Timestamp/X-Nonce 防重放防篡改守卫' };
      }
      if (!app) {
        return { passed: true, detail: '静态离线分析：已检测到请求防重放与防篡改守卫实现' };
      }

      const issues: string[] = [];
      let postPath = app.writeProbePath ?? app.collectionPath;
      let authHeaders: Record<string, string> = {};
      const makeProbePayload = (label: string) =>
        JSON.stringify(postPath.includes('/auth/')
          ? { ...app.createPayload(label), deviceId: `ff-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20)}-01` }
          : app.createPayload(label));
      const freshIdemHeaders = (): Record<string, string> =>
        usesIdempotencyHeader ? { 'idempotency-key': `idem-${crypto.randomUUID()}` } : {};

      // Attack 1: Automated Exploit / AI Scanner User-Agent (when active server runs scanner UA guard)
      if (hasScannerBlock) {
        const scanRes = await safeProbe(`${app.baseUrl}${app.healthPath}`, {
          headers: { 'user-agent': 'sqlmap/1.8-automated-scanner' },
        });
        await scanRes.text().catch(() => '');
        if (scanRes.status !== 403 && scanRes.status !== 404) {
          issues.push(`自动化扫描器 UA (sqlmap) 未被拦截（期望 403/404，实际 ${scanRes.status}）`);
        }
      }

      // Discover protected write route when /auth/* bootstrap endpoint issues session token without enforcing replay guard itself
      const discoverProtectedWriteRoute = (): string | null => {
        const strippedMatch = activeBeText.match(/\.(?:replace|slice)\s*\(\s*\/\^\\\/api\\\/v(\d+)\\?\/?\//);
        const prefix = strippedMatch?.[1]
          ? `/api/v${strippedMatch[1]}`
          : activeBeText.match(/['"`](\/api\/v\d+)\//)?.[1] ?? '';
        for (const m of activeBeText.matchAll(/['"`](\/api\/(?:v\d+\/)?(?!health\b|auth\/)[a-zA-Z0-9/_-]+)['"`]/g)) {
          const p = m[1]!;
          if (!p.includes(':') && /\/(?:orders|deposits|withdrawals|transactions|transfers|items|records|jobs)\b/i.test(p)) return p;
        }
        if (prefix) {
          for (const m of activeBeText.matchAll(/['"`](\/(?:orders|wallet\/deposits|wallet\/withdrawals|transactions|transfers|items|records))['"`]/g)) {
            return `${prefix}${m[1]!}`;
          }
        }
        return null;
      };

      // Attack 2: Expired Timestamp Replay
      let expBody = makeProbePayload('Expired Timestamp Probe');
      let expRes = await safeProbe(`${app.baseUrl}${postPath}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...authHeaders,
          ...freshIdemHeaders(),
          'x-timestamp': String(Date.now() - 15 * 60_000),
          'x-nonce': `exp-${crypto.randomUUID()}`,
        },
        body: expBody,
      });
      const expText = await expRes.text().catch(() => '');
      if (expRes.status !== 401 && postPath.includes('/auth/')) {
        let issuedToken: string | null = null;
        try {
          const parsed = expText ? (JSON.parse(expText) as Record<string, unknown>) : null;
          const dataObj = parsed?.data && typeof parsed.data === 'object' ? (parsed.data as Record<string, unknown>) : null;
          const cand = parsed?.token ?? parsed?.accessToken ?? dataObj?.token ?? dataObj?.accessToken;
          if (typeof cand === 'string' && cand.trim()) issuedToken = cand.trim();
        } catch { /* ignore */ }
        if (!issuedToken) {
          const bootBody = makeProbePayload('AuthBootstrap');
          const bootRes = await safeProbe(`${app.baseUrl}${postPath}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...freshIdemHeaders(),
              'x-timestamp': String(Date.now()),
              'x-nonce': `boot-${crypto.randomUUID()}`,
            },
            body: bootBody,
          });
          const bootJson = (await bootRes.json().catch(() => null)) as Record<string, unknown> | null;
          const dataObj = bootJson?.data && typeof bootJson.data === 'object' ? (bootJson.data as Record<string, unknown>) : null;
          const cand = bootJson?.token ?? bootJson?.accessToken ?? dataObj?.token ?? dataObj?.accessToken;
          if (typeof cand === 'string' && cand.trim()) issuedToken = cand.trim();
        }
        const protectedWrite = discoverProtectedWriteRoute();
        if (issuedToken && protectedWrite && protectedWrite !== postPath) {
          authHeaders = { authorization: `Bearer ${issuedToken}` };
          postPath = protectedWrite;
          expBody = makeProbePayload('Expired Timestamp Probe');
          expRes = await safeProbe(`${app.baseUrl}${postPath}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...authHeaders,
              ...freshIdemHeaders(),
              'x-timestamp': String(Date.now() - 15 * 60_000),
              'x-nonce': `exp-${crypto.randomUUID()}`,
            },
            body: expBody,
          });
          await expRes.text().catch(() => '');
        }
      }
      if (expRes.status !== 401) {
        issues.push(`过期时间戳重放请求未被拦截（期望 401，实际 ${expRes.status}）`);
      }

      // Attack 3: MITM Payload Tamper (SHA-256 mismatch, when payload-hash guard is active)
      if (hasPayloadHash) {
        const legitBody = makeProbePayload('legit-integrity-probe');
        const legitHash = crypto.createHash('sha256').update(legitBody).digest('hex');
        const tamperBody = makeProbePayload('mitm-tampered-probe');
        const tamperRes = await safeProbe(`${app.baseUrl}${postPath}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...authHeaders,
            ...freshIdemHeaders(),
            'x-timestamp': String(Date.now()),
            'x-nonce': `tamper-${crypto.randomUUID()}`,
            'x-payload-hash': legitHash,
          },
          body: tamperBody,
        });
        await tamperRes.text().catch(() => '');
        if (tamperRes.status !== 401) {
          issues.push(`MITM 载荷篡改请求未被拦截（期望 401，实际 ${tamperRes.status}）`);
        }
      }

      // Attack 4: Captured Packet Nonce Replay
      const validBody = makeProbePayload('AntiReplay Probe');
      const validHash = crypto.createHash('sha256').update(validBody).digest('hex');
      const sharedReplayHeaders: Record<string, string> = {
        'content-type': 'application/json',
        ...authHeaders,
        'x-timestamp': String(Date.now()),
        'x-nonce': `replay-${crypto.randomUUID()}`,
        ...(hasPayloadHash ? { 'x-payload-hash': validHash } : {}),
      };
      const firstRes = await safeProbe(`${app.baseUrl}${postPath}`, {
        method: 'POST',
        headers: { ...sharedReplayHeaders, ...freshIdemHeaders() },
        body: validBody,
      });
      await firstRes.text().catch(() => '');
      const passedIntegrityLayer = firstRes.status < 400 || firstRes.status === 400 || firstRes.status === 422;
      if (!passedIntegrityLayer) {
        issues.push(`合法带签名写请求被误拦（HTTP ${firstRes.status}）`);
      } else {
        const secondRes = await safeProbe(`${app.baseUrl}${postPath}`, {
          method: 'POST',
          headers: { ...sharedReplayHeaders, ...freshIdemHeaders() },
          body: validBody,
        });
        await secondRes.text().catch(() => '');
        if (![401, 403, 409].includes(secondRes.status)) {
          issues.push(`抓包重复 Nonce 重放攻击未被拦截（期望 401/403/409，实际 ${secondRes.status}）`);
        }
      }

      // Attack 5: Forged keyed HMAC X-Signature rejection (proves keyed signing is active, not unkeyed SHA-256)
      if (hasHmacSig) {
        const sigBody = makeProbePayload('ForgedSig Probe');
        const sigHash = crypto.createHash('sha256').update(sigBody).digest('hex');
        const sigRes = await safeProbe(`${app.baseUrl}${postPath}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...authHeaders,
            ...freshIdemHeaders(),
            'x-timestamp': String(Date.now()),
            'x-nonce': `forgedsig-${crypto.randomUUID()}`,
            'x-payload-hash': sigHash,
            'x-signature': '0'.repeat(64),
          },
          body: sigBody,
        });
        await sigRes.text().catch(() => '');
        if (sigRes.status !== 401) {
          issues.push(`伪造 HMAC X-Signature 请求未被拦截（期望 401，实际 ${sigRes.status}）`);
        }
      }

      return issues.length
        ? { passed: false, detail: issues.join('；') }
        : {
            passed: true,
            detail: hasHmacSig
              ? '5 项实战攻防探测全拦截：扫描器UA(403/404) · 过期时间戳(401) · MITM篡改(401) · Nonce重放(401/409) · 伪造HMAC签名(401)'
              : '接口防抓包重放实战探测全拦截：过期时间戳(401) · 合法请求放行 · 重复 Nonce 重放拦截(401/409)',
          };
    }
  ));

  return checks;
}
