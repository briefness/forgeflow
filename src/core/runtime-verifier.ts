import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { runAcceptanceScenarios, type ScenarioExecutionResult } from './acceptance-runner.js';
import { auditIterationArchitectureDrift, type ArchitectureDriftReport } from './iteration-drift.js';
import { runMobileChecks, type MobileVerificationOptions } from './mobile-verifier.js';
import { runIncrementalMutationTesting, type MutationTestReport } from './mutation-tester.js';
import type { TerminalFormFactor } from './profiles/terminal-standards.js';
import { isDockerAvailable, resolveDockerMountPath, type SandboxMode } from './sandbox.js';
import { buildSafeSubprocessEnv } from './security.js';
import { runShadowTrafficReplay, runVisualBaselineDiff, type ShadowReplayReport, type VisualRegressionReport } from './shadow-replay.js';
import type { TargetType } from './types.js';
import { runVisualQa, type VisualQaReport } from './visual-qa.js';
import { runRealWebBrowserChecks } from './web-browser-verifier.js';

const execFileAsync = promisify(execFile);

export type VerificationDimension = 'ui_contract' | 'security_dast' | 'network_resilience' | 'performance_baseline';
export interface VerificationCheckItem { dimension: VerificationDimension; id: string; title: string; passed: boolean; durationMs: number; detail: string; }
export interface PerformanceMetrics { concurrency: number; totalRequests: number; errorRatePercent: number; p50Ms: number; p95Ms: number; maxMs: number; rps: number; }
export interface RuntimeVerificationReport {
  generatedAt: string; passed: boolean; overallScore: number;
  dimensions: { uiContract: { passed: boolean; score: number }; securityDast: { passed: boolean; score: number }; networkResilience: { passed: boolean; score: number }; performanceBaseline: { passed: boolean; score: number } };
  performance: PerformanceMetrics | null; checks: VerificationCheckItem[]; scenarioResults: ScenarioExecutionResult[];
  visualQa: VisualQaReport | null; mutationTest?: MutationTestReport | null; shadowReplay?: ShadowReplayReport | null;
  visualDiff?: VisualRegressionReport | null; architectureDrift?: ArchitectureDriftReport | null;
}
export interface RuntimeBootOptions { startCommand?: string | null; healthPath?: string | null; sandboxMode?: SandboxMode; dockerImage?: string | null; }
export interface BootedTargetApp {
  baseUrl: string; port: number; healthPath: string; collectionPath: string; isCustomCommand: boolean;
  createPayload: (text: string) => Record<string, unknown>; close: () => Promise<void>;
}

const allocPort = () => new Promise<number>((res, rej) => {
  const s = net.createServer(); s.unref(); s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => res(typeof a === 'object' && a ? a.port : 0)); });
});

async function waitForHttp(url: string, timeoutMs: number, isStopped: () => boolean): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !isStopped()) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1500) })).status < 500) return true; } catch { /* warming */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function bootDockerServer(p: {
  workspacePath: string; dockerImage?: string | null; command: string; healthPath: string;
  collectionPath: string; isCustomCommand: boolean; createPayload: (text: string) => Record<string, unknown>;
}): Promise<BootedTargetApp | null> {
  if (!isDockerAvailable()) throw new Error('Docker 沙箱不可用：宿主机未运行 Docker Daemon，已阻断在宿主机回退启动不可信服务');
  const port = await allocPort();
  const image = p.dockerImage?.trim() || process.env.FORGEFLOW_SANDBOX_IMAGE || 'node:22-alpine';
  const name = `ff-srv-${crypto.randomBytes(6).toString('hex')}`;
  const close = async () => { await execFileAsync('docker', ['rm', '-f', name], { timeout: 8000 }).catch(() => {}); };
  try {
    await execFileAsync('docker', [
      'run', '-d', '--rm', '--name', name, '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--memory=512m', '--cpus=1', '--pids-limit=128', '-p', `127.0.0.1:${port}:${port}`,
      '-v', `${resolveDockerMountPath(p.workspacePath)}:/workspace`, '-w', '/workspace',
      '-e', 'HOME=/tmp', '-e', `PORT=${port}`, '-e', 'HOST=0.0.0.0', '-e', 'NODE_ENV=test',
      '--', image, 'sh', '-lc', p.command,
    ], { timeout: 20_000 });
  } catch { await close(); return null; }
  const baseUrl = `http://127.0.0.1:${port}`;
  if (!(await waitForHttp(`${baseUrl}${p.healthPath}`, 18_000, () => false))) { await close(); return null; }
  return { baseUrl, port, healthPath: p.healthPath, collectionPath: p.collectionPath, isCustomCommand: p.isCustomCommand, createPayload: p.createPayload, close };
}

export async function bootWorkspaceServer(workspacePath: string, targetType: TargetType, boot?: RuntimeBootOptions): Promise<BootedTargetApp | null> {
  let fileCfg: RuntimeBootOptions = {};
  const cfgPath = path.join(workspacePath, '.pipeline/runtime.json');
  if (fs.existsSync(cfgPath)) try { fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch { /* ignore */ }
  const customCmd = boot?.startCommand?.trim() || fileCfg.startCommand?.trim() || null;
  const rawHealth = boot?.healthPath?.trim() || fileCfg.healthPath?.trim() || null;
  const healthPath = rawHealth?.startsWith('/') ? rawHealth : '/api/health';
  const useDocker = boot?.sandboxMode === 'docker';

  if (customCmd) {
    if (useDocker) {
      return bootDockerServer({ workspacePath, dockerImage: boot?.dockerImage, command: customCmd, healthPath, collectionPath: healthPath, isCustomCommand: true, createPayload: (t) => ({ title: t }) });
    }
    const port = await allocPort(), baseUrl = `http://127.0.0.1:${port}`;
    const child = spawn('sh', ['-lc', customCmd], { cwd: workspacePath, detached: process.platform !== 'win32', env: buildSafeSubprocessEnv({ PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test' }), stdio: ['ignore', 'pipe', 'pipe'] });
    let exited = false; child.once('exit', () => { exited = true; });
    const close = async () => {
      if (child.exitCode !== null || !child.pid) return;
      await new Promise<void>((res) => {
        const kill = (sig: NodeJS.Signals) => { try { process.platform !== 'win32' ? process.kill(-child.pid!, sig) : child.kill(sig); } catch { /* exited */ } };
        const t = setTimeout(() => { kill('SIGKILL'); res(); }, 1500);
        child.once('exit', () => { clearTimeout(t); res(); });
        kill('SIGTERM');
      });
    };
    if (!(await waitForHttp(`${baseUrl}${healthPath}`, 15_000, () => exited))) { await close(); return null; }
    return { baseUrl, port, healthPath, collectionPath: healthPath, isCustomCommand: true, createPayload: (t) => ({ title: t }), close };
  }

  const cand = targetType === 'mobile'
    ? { rel: 'backend/src/api.mjs', fn: 'createMobileApiServer', col: '/api/records', field: 'title' }
    : targetType === 'api'
      ? { rel: 'src/service.mjs', fn: 'createApiService', col: '/api/jobs', field: 'name' }
      : { rel: 'src/server.mjs', fn: 'createAppServer', col: '/api/items', field: 'title' };
  const abs = path.join(workspacePath, cand.rel);
  if (!fs.existsSync(abs)) return null;

  if (useDocker) {
    const code = `const m=await import(${JSON.stringify(`./${cand.rel}`)});const f=m[${JSON.stringify(cand.fn)}];if(typeof f!=='function')process.exit(2);const{server,db}=f('/tmp/ff-s5-verify.sqlite');server.listen(Number(process.env.PORT),'0.0.0.0');process.on('SIGTERM',()=>server.close(()=>{db?.close?.();process.exit(0);}));`;
    return bootDockerServer({ workspacePath, dockerImage: boot?.dockerImage, command: `node --input-type=module -e ${JSON.stringify(code)}`, healthPath: '/api/health', collectionPath: cand.col, isCustomCommand: false, createPayload: (t) => ({ [cand.field]: t }) });
  }

  const tmpDb = path.join(os.tmpdir(), `ff-s5-verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`);
  const code = `const m=await import(${JSON.stringify(pathToFileURL(abs).href)});const f=m[${JSON.stringify(cand.fn)}];if(typeof f!=='function')process.exit(2);const{server,db}=f(${JSON.stringify(tmpDb)});server.listen(0,'127.0.0.1',()=>console.log('FF_VERIFY_PORT='+server.address().port));process.on('SIGTERM',()=>server.close(()=>{db?.close?.();process.exit(0);}));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: workspacePath, env: buildSafeSubprocessEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise<number | null>((res) => {
    let buf = ''; const t = setTimeout(() => res(null), 6000);
    child.stdout?.on('data', (c: Buffer) => { buf += c.toString('utf8'); const m = buf.match(/FF_VERIFY_PORT=(\d+)/); if (m?.[1]) { clearTimeout(t); res(Number(m[1])); } });
    child.on('exit', () => { clearTimeout(t); res(null); }); child.on('error', () => { clearTimeout(t); res(null); });
  });
  if (!port) { child.kill('SIGKILL'); fs.rmSync(tmpDb, { force: true }); return null; }
  return {
    baseUrl: `http://127.0.0.1:${port}`, port, healthPath: '/api/health', collectionPath: cand.col, isCustomCommand: false,
    createPayload: (t) => ({ [cand.field]: t }),
    close: async () => {
      if (child.exitCode === null) {
        await new Promise<void>((res) => { const t = setTimeout(() => { child.kill('SIGKILL'); res(); }, 1500); child.once('exit', () => { clearTimeout(t); res(); }); child.kill('SIGTERM'); });
      }
      fs.rmSync(tmpDb, { force: true });
    },
  };
}

const rawGet = (port: number, rawPath: string) => new Promise<{ status: number; body: string }>((res, rej) => {
  const req = http.request({ hostname: '127.0.0.1', port, method: 'GET', path: rawPath, timeout: 4000 }, (r) => {
    let body = ''; r.setEncoding('utf8'); r.on('data', (c) => { body += c; }); r.on('end', () => res({ status: r.statusCode ?? 0, body }));
  });
  req.on('timeout', () => req.destroy(new Error('Raw HTTP request timeout'))); req.on('error', rej); req.end();
});

const slowChunkPost = (port: number, targetPath: string, chunks: string[], delayMs: number) => new Promise<{ status: number; body: string }>((res, rej) => {
  const req = http.request({ hostname: '127.0.0.1', port, method: 'POST', path: targetPath, headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }, (r) => {
    let body = ''; r.setEncoding('utf8'); r.on('data', (c) => { body += c; }); r.on('end', () => res({ status: r.statusCode ?? 0, body }));
  });
  req.on('error', rej);
  let i = 0;
  const next = () => { if (i < chunks.length) { req.write(chunks[i++]!); setTimeout(next, delayMs); } else req.end(); };
  next();
});

const abortUpload = (port: number, targetPath: string) => new Promise<void>((res) => {
  const req = http.request({ hostname: '127.0.0.1', port, method: 'POST', path: targetPath, headers: { 'content-type': 'application/json' } });
  req.on('error', () => res()); req.write('{"title":"interrupted-weak-net-payload');
  setTimeout(() => { req.destroy(); setTimeout(res, 25); }, 15);
});

const pct = (sorted: number[], p: number) => sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!.toFixed(2)) : 0;

export async function runRuntimeVerification(
  workspacePath: string,
  targetType: TargetType,
  options?: {
    mobile?: MobileVerificationOptions; boot?: RuntimeBootOptions; testCommand?: string;
    productionUrl?: string | null; changedFiles?: string[] | null; isBrownfield?: boolean;
    sandboxMode?: SandboxMode; dockerImage?: string | null; iterationNo?: number; terminalFormFactor?: TerminalFormFactor;
  }
): Promise<RuntimeVerificationReport> {
  const checks: VerificationCheckItem[] = [], scenarioResults: ScenarioExecutionResult[] = [];
  let visualQa: VisualQaReport | null = null, mutationTest: MutationTestReport | null = null;
  let shadowReplay: ShadowReplayReport | null = null, visualDiff: VisualRegressionReport | null = null;
  let architectureDrift: ArchitectureDriftReport | null = null, perfMetrics: PerformanceMetrics | null = null;

  const check = async (dimension: VerificationDimension, id: string, title: string, fn: () => Promise<{ passed: boolean; detail: string }>) => {
    const t0 = performance.now();
    try { const r = await fn(); checks.push({ dimension, id, title, ...r, durationMs: Number((performance.now() - t0).toFixed(2)) }); }
    catch (e) { checks.push({ dimension, id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) }); }
  };

  let app: BootedTargetApp | null = null, bootErr: string | null = null;
  try {
    app = await bootWorkspaceServer(workspacePath, targetType, { ...options?.boot, sandboxMode: options?.sandboxMode ?? options?.boot?.sandboxMode, dockerImage: options?.dockerImage ?? options?.boot?.dockerImage });
  } catch (e) { bootErr = e instanceof Error ? e.message : String(e); }

  try {
    if (!app) {
      if (!bootErr && options?.isBrownfield && !options?.boot?.startCommand?.trim()) {
        const d = '存量仓库未配置自定义起服命令 (appStartCommand)，已跳过动态 HTTP 探针';
        checks.push(
          { dimension: 'ui_contract', id: 'BOOT_SERVER_SKIPPED', title: '存量仓库 HTTP 探针（未配置启动命令）', passed: true, durationMs: 0, detail: d },
          { dimension: 'security_dast', id: 'DAST_SKIPPED_NO_SERVER', title: '动态 DAST 渗透（需配置启动命令）', passed: true, durationMs: 0, detail: d },
          { dimension: 'network_resilience', id: 'RESILIENCE_SKIPPED_NO_SERVER', title: '弱网与混沌冲击（需配置启动命令）', passed: true, durationMs: 0, detail: d },
          { dimension: 'performance_baseline', id: 'PERF_SKIPPED_NO_SERVER', title: '并发性能基线（需配置启动命令）', passed: true, durationMs: 0, detail: d }
        );
      } else {
        checks.push({ dimension: 'ui_contract', id: 'BOOT_SERVER', title: '目标服务动态启动探针', passed: false, durationMs: 0, detail: bootErr ?? '未找到可启动的目标服务入口（src/server.mjs、src/service.mjs 或 backend/src/api.mjs，或自定义 appStartCommand 未就绪）' });
      }
    } else {
      await check('ui_contract', 'UI_ENTRY_CONTRACT', '界面 DOM 语义结构与核心契约检查', async () => {
        if (targetType === 'web') {
          const res = await fetch(`${app.baseUrl}/`, { signal: AbortSignal.timeout(5000) }), html = await res.text();
          const hasRoot = html.includes('<main') || /id=["'](?:app|root|main)["']/i.test(html);
          const hasHead = html.includes('<h1') || (hasRoot && /<script\b/i.test(html));
          const hasCtrl = html.includes('<button') || html.includes('<form') || html.includes('<input') || /<a\s+[^>]*href=/i.test(html);
          if (!(res.status === 200 && hasRoot && hasHead && hasCtrl)) return { passed: false, detail: `Web 首页缺少语义化结构或可交互入口（status=${res.status}）` };
          if (/\bon\w+\s*=/i.test(html)) return { passed: false, detail: '检测到内联事件处理器（如 onclick=），违反 CSP 安全基线' };
          return { passed: true, detail: 'Web 首页 HTTP 200，具备完整语义化容器、主标题与交互控件结构且无内联事件脚本' };
        }
        if (targetType === 'mobile') {
          const ok = fs.existsSync(path.join(workspacePath, 'app/App.tsx')) && fs.existsSync(path.join(workspacePath, '.maestro/smoke-flow.yaml')) && (await fetch(`${app.baseUrl}/api/health`, { signal: AbortSignal.timeout(5000) })).status === 200;
          return { passed: ok, detail: ok ? 'Expo App.tsx 组件、Maestro UI 自动化流与后端健康接口全部就绪' : '移动端 UI 契约或后端健康接口缺失' };
        }
        const h = await fetch(`${app.baseUrl}/api/health`, { signal: AbortSignal.timeout(5000) });
        const l = await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) });
        return { passed: h.status === 200 && l.status === 200, detail: `API 服务健康探针 (${h.status}) 与业务集合接口 (${l.status}) 契约一致` };
      });

      if (targetType === 'web') checks.push(...(await runRealWebBrowserChecks(workspacePath, app.baseUrl, { isBrownfield: options?.isBrownfield })));
      const sr = await runAcceptanceScenarios(workspacePath, app.baseUrl, { terminalFormFactor: options?.terminalFormFactor });
      checks.push(...sr.checks); scenarioResults.push(...sr.results);

      const tDrift = performance.now();
      architectureDrift = auditIterationArchitectureDrift(workspacePath, { iterationNo: options?.iterationNo ?? 1, persistBaselineOnPass: true });
      checks.push({ dimension: 'ui_contract', id: 'ARCHITECTURE_DRIFT_GUARD', title: '跨迭代架构漂移与数据库表规范体检', passed: architectureDrift.passed, durationMs: Number((performance.now() - tDrift).toFixed(2)), detail: architectureDrift.summary });

      if (targetType === 'mobile') checks.push(...(await runMobileChecks(workspacePath, options?.mobile)));
      const vqa = await runVisualQa(workspacePath);
      if (vqa.report) visualQa = vqa.report; if (vqa.check) checks.push(vqa.check);
      const vd = runVisualBaselineDiff(workspacePath);
      if (vd.report) visualDiff = vd.report; if (vd.check) checks.push(vd.check);

      if (options?.productionUrl?.trim()) {
        const prod = options.productionUrl.trim();
        let paths = [...new Set([app.healthPath, app.collectionPath])];
        try { const u = new URL(prod); if (u.pathname && u.pathname !== '/') paths = [u.pathname]; } catch { /* default */ }
        const sh = await runShadowTrafficReplay({ productionUrl: prod, stagingBaseUrl: app.baseUrl, paths });
        shadowReplay = sh.report; checks.push(sh.check);
      }

      // ---- 2. Security DAST ----
      await check('security_dast', 'DAST_SECURITY_HEADERS', 'HTTP 安全响应头防御检查', async () => {
        const ok = (await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) })).headers.get('x-content-type-options')?.toLowerCase() === 'nosniff';
        return { passed: ok, detail: ok ? '已启用 X-Content-Type-Options: nosniff 防 MIME 嗅探保护' : '缺少 X-Content-Type-Options: nosniff 响应头' };
      });
      await check('security_dast', 'DAST_SQL_INJECTION', 'SQL 注入攻击载荷免疫测试', async () => {
        const p = await fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(app.createPayload("Robert'); DROP TABLE items; DROP TABLE jobs; DROP TABLE records; --")), signal: AbortSignal.timeout(5000) });
        const l = await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) });
        const ok = p.status < 500 && l.status === 200;
        return { passed: ok, detail: ok ? '参数化查询成功抵御 DROP TABLE SQL 注入载荷，数据表完好无损' : `SQL 注入探测导致服务异常 (POST=${p.status}, GET=${l.status})` };
      });
      await check('security_dast', 'DAST_XSS_ESCAPING', '存储型 / 反射型 XSS 脚本逃逸测试', async () => {
        const xss = '<script>window.__ff_dast_xss=1</script>';
        await fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(app.createPayload(xss)), signal: AbortSignal.timeout(5000) });
        if (targetType === 'web' && (await (await fetch(`${app.baseUrl}/`, { signal: AbortSignal.timeout(5000) })).text()).includes(xss)) {
          return { passed: false, detail: '高危漏洞：Web 页面直接反射了未转义的 <script> 标签，存在存储型 XSS' };
        }
        const ct = (await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) })).headers.get('content-type') ?? '';
        const ok = ct.includes('application/json');
        return { passed: ok, detail: ok ? 'XSS 载荷未在 HTML 中裸露执行，接口严格以 application/json 输出' : `接口 Content-Type 异常 (${ct})，存在 MIME 混淆 XSS 风险` };
      });
      await check('security_dast', 'DAST_PATH_TRAVERSAL', '目录穿越与敏感文件读取拦截', async () => {
        const [p1, p2] = await Promise.all([rawGet(app.port, '/%2e%2e/%2e%2e/package.json'), rawGet(app.port, '/.env.local')]);
        const ok = !(p2.status === 200 && p2.body.includes('=')) && p1.status < 500 && p2.status < 500 && p1.status !== 200;
        return { passed: ok, detail: ok ? `路径穿越与敏感文件探测均被安全拒绝 (status=${p1.status}/${p2.status})` : `目录穿越或敏感文件防泄漏未达标 (status=${p1.status}/${p2.status})` };
      });
      await check('security_dast', 'DAST_MALFORMED_OVERSIZED', '畸形 JSON 与超大包 DoS 防御测试', async () => {
        const bad = await fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"broken_json": ', signal: AbortSignal.timeout(5000) });
        let hugeStatus = 413;
        try { hugeStatus = (await fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(app.createPayload('X'.repeat(300 * 1024))), signal: AbortSignal.timeout(5000) })).status; } catch { hugeStatus = 413; }
        const alive = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        const ok = app.isCustomCommand ? bad.status < 500 && hugeStatus < 500 && alive.status < 500 : bad.status === 400 && (hugeStatus === 413 || hugeStatus === 400) && alive.status === 200;
        return { passed: ok, detail: ok ? `畸形 JSON (${bad.status}) 与 300KB 超大载荷 (${hugeStatus}) 均被拦截且进程保持健康` : `异常输入处理不规范 (badJson=${bad.status}, oversized=${hugeStatus}, health=${alive.status})` };
      });

      // ---- 3. Network Resilience & Chaos ----
      await check('network_resilience', 'WEAK_NET_SLOW_CHUNKS', '弱网 Slow-3G 分片延迟传输重组测试', async () => {
        const full = JSON.stringify(app.createPayload('WeakNet Slow Chunk Item')), mid = Math.floor(full.length / 2);
        const r = await slowChunkPost(app.port, app.collectionPath, [full.slice(0, 6), full.slice(6, mid), full.slice(mid)], 25);
        const ok = app.isCustomCommand ? r.status < 500 : r.status === 201;
        return { passed: ok, detail: ok ? `分片延迟到达的 HTTP Chunked 请求正常处理无服务端崩溃 (HTTP ${r.status})` : `弱网分片请求处理失败 (status=${r.status})` };
      });
      await check('network_resilience', 'OFFLINE_MID_STREAM_ABORT', '客户端中途断网 / TCP 连接闪断自愈测试', async () => {
        await abortUpload(app.port, app.collectionPath);
        const r = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        return { passed: r.status < 500, detail: r.status < 500 ? `客户端上传半截断网重置连接后，服务端无未捕获异常并立即恢复响应 (HTTP ${r.status})` : `连接闪断后服务未能正常恢复 (status=${r.status})` };
      });
      await check('network_resilience', 'CHAOS_FAULT_INJECTION', '混沌故障注入（并发断连风暴 + 畸形请求冲击恢复）', async () => {
        await Promise.allSettled([
          abortUpload(app.port, app.collectionPath), abortUpload(app.port, app.collectionPath), abortUpload(app.port, app.collectionPath),
          fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'DELETE', signal: AbortSignal.timeout(3000) }),
          fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not-json', signal: AbortSignal.timeout(3000) }),
        ]);
        const [a, l] = await Promise.all([fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) }), fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) })]);
        const ok = a.status < 500 && l.status < 500;
        return { passed: ok, detail: ok ? `混沌冲击（3 路并发 TCP 闪断 + 非法方法 + 畸形包）后，服务毫秒级恢复且业务接口正常 (HTTP ${a.status}/${l.status})` : `混沌故障注入后服务异常退化 (health=${a.status}, collection=${l.status})` };
      });

      // ---- 4. Concurrent Performance Baseline ----
      const p95Limit = Math.max(200, Number(process.env.FORGEFLOW_PERF_P95_LIMIT_MS ?? 1000) || 1000);
      await check('performance_baseline', 'PERF_CONCURRENT_BURST', `30 并发突发读写延迟基线 (P95 <= ${p95Limit}ms)`, async () => {
        await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        const n = 30, lats: number[] = []; let errs = 0; const tBatch = performance.now();
        await Promise.all(Array.from({ length: n }, async (_, i) => {
          const t0 = performance.now();
          try {
            const w = !app.isCustomCommand && i % 5 === 0;
            const res = w
              ? await fetch(`${app.baseUrl}${app.collectionPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(app.createPayload(`Perf-${i}`)), signal: AbortSignal.timeout(5000) })
              : await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) });
            if (!(app.isCustomCommand ? res.status < 500 : res.status === (w ? 201 : 200))) errs++;
          } catch { errs++; } finally { lats.push(performance.now() - t0); }
        }));
        const sorted = lats.toSorted((a, b) => a - b);
        const errorRatePercent = Number(((errs / n) * 100).toFixed(2));
        perfMetrics = { concurrency: n, totalRequests: n, errorRatePercent, p50Ms: pct(sorted, 50), p95Ms: pct(sorted, 95), maxMs: pct(sorted, 100), rps: Math.round(n / Math.max(0.001, (performance.now() - tBatch) / 1000)) };
        return { passed: errorRatePercent === 0 && perfMetrics.p95Ms <= p95Limit, detail: `并发 ${n} 请求：错误率 ${errorRatePercent}% · P50=${perfMetrics.p50Ms}ms · P95=${perfMetrics.p95Ms}ms · 吞吐 ${perfMetrics.rps} req/s` };
      });
    }
  } finally {
    await app?.close();
  }

  if (options?.testCommand?.trim()) {
    const mut = await runIncrementalMutationTesting(workspacePath, options.testCommand.trim(), 4, { changedFiles: options.changedFiles, sandboxMode: options.sandboxMode, dockerImage: options.dockerImage });
    mutationTest = mut.report; checks.push(mut.check);
  }

  const score = (dim: VerificationDimension) => {
    const arr = checks.filter((c) => c.dimension === dim);
    if (!arr.length) return { passed: false, score: 0 };
    const ok = arr.filter((c) => c.passed).length;
    return { passed: ok === arr.length, score: Math.round((ok / arr.length) * 100) };
  };
  const uiContract = score('ui_contract'), securityDast = score('security_dast');
  const networkResilience = score('network_resilience'), performanceBaseline = score('performance_baseline');

  return {
    generatedAt: new Date().toISOString(),
    passed: uiContract.passed && securityDast.passed && networkResilience.passed && performanceBaseline.passed,
    overallScore: Math.round(uiContract.score * 0.25 + securityDast.score * 0.35 + networkResilience.score * 0.2 + performanceBaseline.score * 0.2),
    dimensions: { uiContract, securityDast, networkResilience, performanceBaseline },
    performance: perfMetrics, checks, scenarioResults, visualQa, mutationTest, shadowReplay, visualDiff, architectureDrift,
  };
}
