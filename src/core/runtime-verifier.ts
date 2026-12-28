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
import type { StackPreferences } from './profiles/framework-catalog.js';
import type { TerminalFormFactor } from './profiles/terminal-standards.js';
import { runFinancialLedgerPack, runRbacIdorPack } from './qa/domain-risk-packs.js';
import { runFullStackSecurityPack } from './qa/fullstack-security-pack.js';
import { auditSqliteQueryPlans } from './qa/sqlite-query-plan-audit.js';
import { evaluateRealEnvVerificationScores } from './qa/real-env-scoring.js';
import { runAdaptiveStressSuite, type ExtendedPerformanceMetrics } from './qa/stress-profiler.js';
import {
  runDesktopVerification,
  runMiniProgramVerification,
  runMobileAndHybridVerification,
  runWebExtendedVerification,
} from './qa/terminal-verifiers.js';
import { resolveVerificationPlan, type ResolvedVerificationPlan } from './qa/verification-plan.js';
import { isDockerAvailable, resolveDockerMountPath, type SandboxMode } from './sandbox.js';
import { buildSafeSubprocessEnv, redactSecrets } from './security.js';
import { runShadowTrafficReplay, runVisualBaselineDiff, type ShadowReplayReport, type VisualRegressionReport } from './shadow-replay.js';
import type { TargetType, VerificationPolicyConfig } from './types.js';
import { runVisualQa, type VisualQaReport } from './visual-qa.js';
import { runRealWebBrowserChecks } from './web-browser-verifier.js';

const execFileAsync = promisify(execFile);

export type VerificationDimension = 'ui_contract' | 'security_dast' | 'network_resilience' | 'performance_baseline';
export interface VerificationCheckItem { dimension: VerificationDimension; id: string; title: string; passed: boolean; durationMs: number; detail: string; }
export interface PerformanceMetrics { concurrency: number; totalRequests: number; errorRatePercent: number; p50Ms: number; p95Ms: number; maxMs: number; rps: number; }
export interface RuntimeVerificationReport {
  generatedAt: string; passed: boolean; overallScore: number;
  dimensions: { uiContract: { passed: boolean; score: number }; securityDast: { passed: boolean; score: number }; networkResilience: { passed: boolean; score: number }; performanceBaseline: { passed: boolean; score: number } };
  performance: ExtendedPerformanceMetrics | null; checks: VerificationCheckItem[]; scenarioResults: ScenarioExecutionResult[];
  visualQa: VisualQaReport | null; mutationTest?: MutationTestReport | null; shadowReplay?: ShadowReplayReport | null;
  visualDiff?: VisualRegressionReport | null; architectureDrift?: ArchitectureDriftReport | null;
  verificationPlan?: ResolvedVerificationPlan;
}
export interface RuntimeBootOptions { startCommand?: string | null; healthPath?: string | null; sandboxMode?: SandboxMode; dockerImage?: string | null; }
export interface BootedTargetApp {
  baseUrl: string; port: number; healthPath: string; collectionPath: string; isCustomCommand: boolean;
  writeProbePath?: string;
  entryRel?: string;
  childPid?: number;
  createPayload: (text: string) => Record<string, unknown>; close: () => Promise<void>;
  isAlive?: () => boolean;
  getCrashReport?: () => string | null;
}

export function collectReachableBackendGraph(workspacePath: string, entryRel: string): Array<{ rel: string; content: string }> {
  const rootAbs = path.resolve(workspacePath);
  const startAbs = path.resolve(workspacePath, entryRel);
  if (!startAbs.startsWith(rootAbs + path.sep) || !fs.existsSync(startAbs) || !fs.statSync(startAbs).isFile()) return [];
  const visited = new Set<string>();
  const queue: string[] = [startAbs];
  const out: Array<{ rel: string; content: string }> = [];
  const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]|require\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;
  while (queue.length > 0) {
    const abs = queue.shift()!;
    if (visited.has(abs)) continue;
    visited.add(abs);
    let content = '';
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    out.push({ rel: path.relative(workspacePath, abs).replace(/\\/g, '/'), content });
    const dir = path.dirname(abs);
    for (const m of content.matchAll(importRe)) {
      const spec = (m[1] ?? m[2] ?? '').trim();
      if (!spec) continue;
      for (const suffix of ['', '.mjs', '.js', '.cjs', '.ts', '/index.mjs', '/index.js', '/index.ts']) {
        const candAbs = path.resolve(dir, `${spec}${suffix}`);
        if (candAbs.startsWith(rootAbs + path.sep) && fs.existsSync(candAbs) && fs.statSync(candAbs).isFile()) {
          if (!visited.has(candAbs)) queue.push(candAbs);
          break;
        }
      }
    }
  }
  return out;
}

function discoverBackendProbeRoutes(combinedCode: string, defaultCol: string): { collectionPath: string; writeProbePath: string } {
  if (combinedCode.includes(defaultCol)) {
    return { collectionPath: defaultCol, writeProbePath: defaultCol };
  }
  const strippedPrefixMatch = combinedCode.match(/\.(?:replace|slice)\s*\(\s*\/\^\\\/api\\\/v(\d+)\\?\/?\//);
  const apiPrefix = strippedPrefixMatch?.[1]
    ? `/api/v${strippedPrefixMatch[1]}`
    : /['"`]\/api\/v(\d+)\//.test(combinedCode)
      ? `/api/v${combinedCode.match(/['"`]\/api\/v(\d+)\//)?.[1] ?? '1'}`
      : '';
  const normalizeCandidateRoute = (raw: string): string | null => {
    if (raw.startsWith('/api/')) return raw;
    if (apiPrefix && raw.startsWith('/')) return `${apiPrefix}${raw}`;
    return null;
  };
  const getCandidates: string[] = [];
  for (const re of [
    /req\.method\s*===\s*['"]GET['"][^\n]{0,110}['"`](\/api\/(?:v\d+\/)?(?!health\b|auth\b)[a-zA-Z0-9/_-]+)['"`]/g,
    /['"`](\/api\/(?:v\d+\/)?(?!health\b|auth\b)[a-zA-Z0-9/_-]+)['"`][^\n]{0,110}req\.method\s*===\s*['"]GET['"]/g,
    ...(apiPrefix
      ? [
          /req\.method\s*===\s*['"]GET['"][^\n]{0,110}(?:path|authPath|subPath|route)\s*===\s*['"`](\/(?!health\b|auth\b)[a-zA-Z0-9/_-]+)['"`]/g,
        ]
      : []),
  ]) {
    for (const m of combinedCode.matchAll(re)) {
      const p = normalizeCandidateRoute(m[1]!);
      if (p && !p.includes(':') && !/\/(?:verify|logout|callback)\b/i.test(p) && !getCandidates.includes(p)) {
        getCandidates.push(p);
      }
    }
  }
  if (getCandidates.length === 0) {
    for (const m of combinedCode.matchAll(/['"`](\/api\/(?:v\d+\/)?(?!health\b|auth\b)[a-zA-Z0-9_-]+)['"`]/g)) {
      const p = m[1]!;
      if (!getCandidates.includes(p)) getCandidates.push(p);
    }
  }
  const publicCollectionRe = /\/(?:markets|items|products|posts|tasks|records|jobs|feeds|catalog|tickers|pairs|quotes)\b/i;
  const collectionPath = getCandidates.find((p) => publicCollectionRe.test(p)) ?? getCandidates[0] ?? defaultCol;

  const postCandidates: string[] = [];
  for (const re of [
    /req\.method\s*===\s*['"]POST['"][^\n]{0,110}['"`](\/api\/(?:v\d+\/)?(?!health\b)[a-zA-Z0-9/_-]+)['"`]/g,
    /['"`](\/api\/(?:v\d+\/)?(?!health\b)[a-zA-Z0-9/_-]+)['"`][^\n]{0,110}req\.method\s*===\s*['"]POST['"]/g,
    ...(apiPrefix
      ? [
          /req\.method\s*===\s*['"]POST['"][^\n]{0,110}(?:path|authPath|subPath|route)\s*===\s*['"`](\/(?!health\b)[a-zA-Z0-9/_-]+)['"`]/g,
        ]
      : []),
  ]) {
    for (const m of combinedCode.matchAll(re)) {
      const p = normalizeCandidateRoute(m[1]!);
      if (p && !p.includes(':') && !postCandidates.includes(p)) postCandidates.push(p);
    }
  }
  const publicWriteRe = /\/(?:demo-sessions?|guest-sessions?|sessions?|login|bootstrap)\b/i;
  const writeProbePath = postCandidates.find((p) => publicWriteRe.test(p))
    ?? postCandidates.find((p) => p === collectionPath)
    ?? postCandidates[0]
    ?? collectionPath;

  return { collectionPath, writeProbePath };
}

function attachProcessCrashTracker(child: ReturnType<typeof spawn>) {
  let stderrBuf = '';
  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderrBuf = `${stderrBuf}${chunk.toString()}`.slice(-2400);
  });
  child.once('exit', (code, sig) => {
    exited = true;
    exitCode = code;
    exitSignal = sig;
  });
  const isAlive = () => !exited && child.exitCode === null;
  const getCrashReport = (): string | null => {
    const trimmed = redactSecrets(stderrBuf).replace(/\s+/g, ' ').trim();
    const hasErr = /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|Unhandled|ERR_[A-Z0-9_]+|SQLITE_[A-Z_]+|Error:)/.test(trimmed);
    if (!isAlive()) {
      const snippet = trimmed ? trimmed.slice(0, 600) : '无 stderr 输出';
      return `进程已异常退出 (code=${exitCode}, signal=${exitSignal ?? 'none'}): ${snippet}`;
    }
    return hasErr ? trimmed.slice(0, 600) : null;
  };
  return { isAlive, getCrashReport };
}

export function formatRuntimeFetchFailure(err: unknown, app?: BootedTargetApp | null): string {
  const baseMsg = err instanceof Error ? err.message : String(err);
  const crash = app?.getCrashReport?.();
  if (crash) return `${baseMsg} | 服务端进程崩溃堆栈：${crash}`;
  if (app?.isAlive && !app.isAlive()) return `${baseMsg} | 服务端进程已意外退出`;
  return baseMsg;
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
  collectionPath: string; writeProbePath?: string; entryRel?: string; isCustomCommand: boolean; createPayload: (text: string) => Record<string, unknown>;
}): Promise<BootedTargetApp | null> {
  if (!isDockerAvailable()) throw new Error('Docker 沙箱不可用：宿主机未运行 Docker Daemon，已阻断在宿主机回退启动不可信服务');
  const port = await allocPort();
  const image = p.dockerImage?.trim() || process.env.FORGEFLOW_SANDBOX_IMAGE || 'node:22-alpine';
  const name = `ff-srv-${crypto.randomBytes(6).toString('hex')}`;
  const close = async () => { await execFileAsync('docker', ['rm', '-f', name], { timeout: 8000 }).catch(() => {}); };
  try {
    await execFileAsync('docker', [
      'run', '-d', '--rm', '--name', name, '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=128m',
      '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--memory=512m', '--cpus=1', '--pids-limit=128', '-p', `127.0.0.1:${port}:${port}`,
      '-v', `${resolveDockerMountPath(p.workspacePath)}:/workspace`, '-w', '/workspace',
      '-e', 'HOME=/tmp', '-e', `PORT=${port}`, '-e', 'HOST=0.0.0.0', '-e', 'NODE_ENV=test',
      '--', image, 'sh', '-lc', p.command,
    ], { timeout: 20_000 });
  } catch { await close(); return null; }
  const baseUrl = `http://127.0.0.1:${port}`;
  if (!(await waitForHttp(`${baseUrl}${p.healthPath}`, 18_000, () => false))) { await close(); return null; }
  return { baseUrl, port, healthPath: p.healthPath, collectionPath: p.collectionPath, writeProbePath: p.writeProbePath ?? p.collectionPath, entryRel: p.entryRel, isCustomCommand: p.isCustomCommand, createPayload: p.createPayload, close };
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
    const tracker = attachProcessCrashTracker(child);
    const close = async () => {
      if (child.exitCode === null && child.pid) {
        await new Promise<void>((res) => {
          const kill = (sig: NodeJS.Signals) => { try { process.platform !== 'win32' ? process.kill(-child.pid!, sig) : child.kill(sig); } catch { /* exited */ } };
          const t = setTimeout(() => { kill('SIGKILL'); res(); }, 1500);
          child.once('exit', () => { clearTimeout(t); res(); });
          kill('SIGTERM');
        });
      }
    };
    if (!(await waitForHttp(`${baseUrl}${healthPath}`, 15_000, () => !tracker.isAlive()))) { await close(); return null; }
    return { baseUrl, port, healthPath, collectionPath: healthPath, isCustomCommand: true, childPid: child.pid, createPayload: (t) => ({ title: t }), close, isAlive: tracker.isAlive, getCrashReport: tracker.getCrashReport };
  }

  const cand = targetType === 'mobile'
    ? { rel: 'backend/src/api.mjs', fn: 'createMobileApiServer', col: '/api/records', field: 'title' }
    : targetType === 'api'
      ? { rel: 'src/service.mjs', fn: 'createApiService', col: '/api/jobs', field: 'name' }
      : { rel: 'src/server.mjs', fn: 'createAppServer', col: '/api/items', field: 'title' };
  const rootAbs = path.resolve(workspacePath);
  for (const testRel of ['tests/acceptance.test.mjs', 'tests/mobile-contract-e2e.mjs']) {
    const testAbs = path.join(workspacePath, testRel);
    if (!fs.existsSync(testAbs)) continue;
    try {
      const testSrc = fs.readFileSync(testAbs, 'utf8');
      let matchedFactory: { rel: string; fn: string } | null = null;
      for (const im of testSrc.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+\.m?js)['"]/g)) {
        const candAbs = path.resolve(path.dirname(testAbs), im[2]!);
        if (!candAbs.startsWith(rootAbs + path.sep) || !fs.existsSync(candAbs) || !fs.statSync(candAbs).isFile()) continue;
        const candRel = path.relative(workspacePath, candAbs).replace(/\\/g, '/');
        if (candRel.startsWith('tests/')) continue;
        const candCode = fs.readFileSync(candAbs, 'utf8');
        const syms = im[1]!
          .split(',')
          .map((s) => s.trim().split(/\s+as\s+/i)[0]?.trim() ?? '')
          .filter((s) => /^create[A-Za-z0-9_]*(?:Server|Api|App|Service)$/i.test(s));
        for (const sym of syms) {
          if (!new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s+${sym}\\s*\\(`).test(candCode)) continue;
          if (!matchedFactory || matchedFactory.fn === 'createMobileApiServer') {
            matchedFactory = { rel: candRel, fn: sym };
          }
        }
      }
      if (matchedFactory) {
        cand.rel = matchedFactory.rel;
        cand.fn = matchedFactory.fn;
        break;
      }
    } catch { /* keep default candidate */ }
  }
  const abs = path.join(workspacePath, cand.rel);
  if (!fs.existsSync(abs)) return null;
  let writeProbePath = cand.col;
  try {
    const graphFiles = collectReachableBackendGraph(workspacePath, cand.rel);
    const combinedCode = graphFiles.length > 0 ? graphFiles.map((f) => f.content).join('\n') : fs.readFileSync(abs, 'utf8');
    const discoveredRoutes = discoverBackendProbeRoutes(combinedCode, cand.col);
    cand.col = discoveredRoutes.collectionPath;
    writeProbePath = discoveredRoutes.writeProbePath;
  } catch { /* keep fallback */ }

  if (useDocker) {
    const code = `const m=await import(${JSON.stringify(`./${cand.rel}`)});const f=m[${JSON.stringify(cand.fn)}];if(typeof f!=='function')process.exit(2);const out=f('/tmp/ff-s5-verify.sqlite');const server=typeof out?.listen==='function'?out:out?.server;const db=out?.db;server.listen(Number(process.env.PORT),'0.0.0.0');process.on('SIGTERM',()=>server.close(()=>{db?.close?.();process.exit(0);}));`;
    return bootDockerServer({ workspacePath, dockerImage: boot?.dockerImage, command: `node --input-type=module -e ${JSON.stringify(code)}`, healthPath: '/api/health', collectionPath: cand.col, writeProbePath, entryRel: cand.rel, isCustomCommand: false, createPayload: (t) => ({ [cand.field]: t }) });
  }

  const tmpDb = path.join(os.tmpdir(), `ff-s5-verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`);
  const code = `const m=await import(${JSON.stringify(pathToFileURL(abs).href)});const f=m[${JSON.stringify(cand.fn)}];if(typeof f!=='function')process.exit(2);const out=f(${JSON.stringify(tmpDb)});const server=typeof out?.listen==='function'?out:out?.server;const db=out?.db;server.listen(0,'127.0.0.1',()=>console.log('FF_VERIFY_PORT='+server.address().port));process.on('SIGTERM',()=>server.close(()=>{db?.close?.();process.exit(0);}));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: workspacePath, env: buildSafeSubprocessEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const tracker = attachProcessCrashTracker(child);
  const port = await new Promise<number | null>((res) => {
    let buf = ''; const t = setTimeout(() => res(null), 6000);
    child.stdout?.on('data', (c: Buffer) => { buf += c.toString('utf8'); const m = buf.match(/FF_VERIFY_PORT=(\d+)/); if (m?.[1]) { clearTimeout(t); res(Number(m[1])); } });
    child.on('exit', () => { clearTimeout(t); res(null); }); child.on('error', () => { clearTimeout(t); res(null); });
  });
  if (!port) {
    const exitCode = child.exitCode;
    const crashReport = (tracker.getCrashReport() ?? '').trim();
    child.kill('SIGKILL');
    fs.rmSync(tmpDb, { force: true });
    if (exitCode !== 2 && (crashReport || (exitCode !== null && exitCode !== 0))) {
      const detail = crashReport
        ? crashReport.split(/\r?\n/).slice(0, 5).join(' | ').slice(0, 360)
        : `Exited with code ${exitCode}`;
      throw new Error(`目标后端服务 (${cand.rel}) 启动崩溃：${detail}`);
    }
    return null;
  }
  return {
    baseUrl: `http://127.0.0.1:${port}`, port, healthPath: '/api/health', collectionPath: cand.col, writeProbePath, entryRel: cand.rel, isCustomCommand: false, childPid: child.pid,
    createPayload: (t) => ({ [cand.field]: t }),
    isAlive: tracker.isAlive,
    getCrashReport: tracker.getCrashReport,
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
    sandboxMode?: SandboxMode; dockerImage?: string | null; iterationNo?: number;
    terminalFormFactor?: TerminalFormFactor; requirement?: string;
    stackPreferences?: StackPreferences | null; verificationPolicy?: VerificationPolicyConfig | null;
    skipMutationTest?: boolean;
    onLog?: (line: string, stream?: 'stdout' | 'stderr') => void;
  }
): Promise<RuntimeVerificationReport> {
  const plan = resolveVerificationPlan(workspacePath, {
    targetType, terminalFormFactor: options?.terminalFormFactor, requirement: options?.requirement,
    stackPreferences: options?.stackPreferences, verificationPolicy: options?.verificationPolicy,
  });
  const emit = (line: string, stream: 'stdout' | 'stderr' = 'stdout') => options?.onLog?.(line, stream);
  const dimTag = (d: VerificationDimension) => (d === 'security_dast' ? '安全' : d === 'performance_baseline' ? '性能' : d === 'network_resilience' ? '韧性' : '体验');
  const checks: VerificationCheckItem[] = [], scenarioResults: ScenarioExecutionResult[] = [];
  const pushCheck = (item: VerificationCheckItem) => {
    checks.push(item);
    emit(`${item.passed ? '✓' : '✕'} [${dimTag(item.dimension)}] ${item.title} (${item.durationMs}ms) — ${item.detail.slice(0, 180)}`, item.passed ? 'stdout' : 'stderr');
  };
  const pushChecks = (items: VerificationCheckItem[]) => { for (const c of items) pushCheck(c); };

  const activeLabels = plan.packs.filter((p) => p.active).map((p) => p.label).join('、');
  const skippedLabels = plan.packs.filter((p) => !p.active).map((p) => p.label).join('、');
  emit(`↳ 自适应验收路由：端形态 ${plan.terminalFormFactor} · 压测档位 ${plan.stressTier.toUpperCase()}（${plan.stressReason}）`);
  emit(`↳ 本次启用：${activeLabels}${skippedLabels ? ` ｜ 按需跳过：${skippedLabels}` : ''}`);

  let visualQa: VisualQaReport | null = null, mutationTest: MutationTestReport | null = null;
  let shadowReplay: ShadowReplayReport | null = null, visualDiff: VisualRegressionReport | null = null;
  let architectureDrift: ArchitectureDriftReport | null = null, perfMetrics: ExtendedPerformanceMetrics | null = null;

  let app: BootedTargetApp | null = null, bootErr: string | null = null;
  const check = async (dimension: VerificationDimension, id: string, title: string, fn: () => Promise<{ passed: boolean; detail: string }>) => {
    const t0 = performance.now();
    try { pushCheck({ dimension, id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) }); }
    catch (e) { pushCheck({ dimension, id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: formatRuntimeFetchFailure(e, app) }); }
  };

  const tBoot = performance.now();
  try {
    app = await bootWorkspaceServer(workspacePath, targetType, { ...options?.boot, sandboxMode: options?.sandboxMode ?? options?.boot?.sandboxMode, dockerImage: options?.dockerImage ?? options?.boot?.dockerImage });
  } catch (e) { bootErr = e instanceof Error ? e.message : String(e); }
  const bootMs = Number((performance.now() - tBoot).toFixed(2));

  const isClientOnlyPack = !app && !bootErr && (
    plan.activePackIds.includes('terminal-miniprogram')
    || plan.activePackIds.includes('terminal-desktop')
    || plan.activePackIds.includes('terminal-hybrid-app')
    || ['ios-swiftui', 'android-compose', 'flutter-mobile'].includes(plan.frontendFramework)
  ) && !options?.boot?.startCommand?.trim();

  try {
    if (!app) {
      if (!bootErr && (options?.isBrownfield || isClientOnlyPack) && !options?.boot?.startCommand?.trim()) {
        const d = isClientOnlyPack ? '纯客户端工程无内置 HTTP 入口，已执行对应终端静态/安全/体积专项验收' : '存量仓库未配置自定义起服命令 (appStartCommand)，已跳过动态 HTTP 探针';
        emit(`↳ ${d}`);
        if (plan.activePackIds.includes('terminal-miniprogram')) pushChecks(await runMiniProgramVerification(workspacePath, null, { plan }));
        else if (plan.activePackIds.includes('terminal-desktop')) pushChecks(await runDesktopVerification(workspacePath, null));
        else if (plan.activePackIds.includes('terminal-mobile-app') || plan.activePackIds.includes('terminal-hybrid-app')) {
          pushChecks(await runMobileAndHybridVerification(workspacePath, null, { plan, mobile: options?.mobile }));
        } else {
          pushCheck({ dimension: 'ui_contract', id: 'BOOT_SERVER_SKIPPED', title: '存量仓库 HTTP 探针（未配置启动命令）', passed: true, durationMs: 0, detail: d });
        }
        emit('↳ 执行全栈四层静态安全基线（前端 · 后端与密码学 · 中间件容器 · 数据库）');
        pushChecks(await runFullStackSecurityPack(workspacePath, null, { targetType, terminalFormFactor: plan.terminalFormFactor, isStaticMockOnly: plan.isStaticMockOnly, isBrownfield: options?.isBrownfield }));
        if (plan.activePackIds.includes('domain-financial-ledger')) pushChecks(await runFinancialLedgerPack(workspacePath, null));
        if (plan.activePackIds.includes('domain-rbac-idor')) pushChecks(await runRbacIdorPack(workspacePath, null));
        if (!checks.some((c) => c.dimension === 'security_dast')) pushCheck({ dimension: 'security_dast', id: 'DAST_SKIPPED_NO_SERVER', title: '动态 DAST 渗透（无运行中 HTTP 服务）', passed: true, durationMs: 0, detail: d });
        if (!checks.some((c) => c.dimension === 'network_resilience')) pushCheck({ dimension: 'network_resilience', id: 'RESILIENCE_SKIPPED_NO_SERVER', title: '弱网与混沌冲击（无运行中 HTTP 服务）', passed: true, durationMs: 0, detail: d });
        if (!checks.some((c) => c.dimension === 'performance_baseline')) pushCheck({ dimension: 'performance_baseline', id: 'PERF_SKIPPED_NO_SERVER', title: '并发性能基线（无运行中 HTTP 服务）', passed: true, durationMs: 0, detail: d });
      } else {
        pushCheck({ dimension: 'ui_contract', id: 'BOOT_SERVER', title: '目标服务动态启动探针', passed: false, durationMs: 0, detail: bootErr ?? '未找到可启动的目标服务入口（src/server.mjs、src/service.mjs 或 backend/src/api.mjs，或自定义 appStartCommand 未就绪）' });
      }
    } else {
      // ---- [1/3] SECURITY FIRST (P0 Non-Negotiable · Weight 40%) ----
      emit('── [1/3 安全第一要务] 启动动态渗透 (DAST) 与领域/终端安全红线验收 ──');
      await check('security_dast', 'DAST_SECURITY_HEADERS', 'HTTP 安全响应头防御检查', async () => {
        const ok = (await fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) })).headers.get('x-content-type-options')?.toLowerCase() === 'nosniff';
        return { passed: ok, detail: ok ? '已启用 X-Content-Type-Options: nosniff 防 MIME 嗅探保护' : '缺少 X-Content-Type-Options: nosniff 响应头' };
      });
      if (!plan.isStaticMockOnly && !app!.isCustomCommand && !options?.isBrownfield) {
        await check('network_resilience', 'OBS_REQUEST_ID_TRACE', '全链路 TraceID (X-Request-Id) 响应头核验', async () => {
          const r = await fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) });
          const rid = (r.headers.get('x-request-id') || r.headers.get('x-trace-id') || r.headers.get('x-correlation-id') || '').trim();
          const ok = rid.length >= 4;
          return {
            passed: ok,
            detail: ok
              ? `健康探针已携带全链路追踪头 X-Request-Id (${rid.slice(0, 32)})`
              : '后端健康探针响应缺少 X-Request-Id / X-Trace-Id 追踪头，无法串联全链路日志排查故障',
          };
        });
      }
      await check('security_dast', 'DAST_PATH_TRAVERSAL', '目录穿越与敏感文件读取拦截', async () => {
        const [p1, p2] = await Promise.all([rawGet(app!.port, '/%2e%2e/%2e%2e/package.json'), rawGet(app!.port, '/.env.local')]);
        const ok = !(p2.status === 200 && p2.body.includes('=')) && p1.status < 500 && p2.status < 500 && p1.status !== 200;
        return { passed: ok, detail: ok ? `路径穿越与敏感文件探测均被安全拒绝 (status=${p1.status}/${p2.status})` : `目录穿越或敏感文件防泄漏未达标 (status=${p1.status}/${p2.status})` };
      });
      if (!plan.isStaticMockOnly) {
        await check('security_dast', 'DAST_SQL_INJECTION', 'SQL 注入攻击载荷免疫测试', async () => {
          const writePath = app!.writeProbePath ?? app!.collectionPath;
          const p = await fetch(`${app!.baseUrl}${writePath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(app!.createPayload("Robert'); DROP TABLE items; DROP TABLE jobs; DROP TABLE records; --")), signal: AbortSignal.timeout(5000) });
          const l = await fetch(`${app!.baseUrl}${app!.collectionPath}`, { signal: AbortSignal.timeout(5000) });
          const healthOk = l.status === 200 || (await fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) })).status === 200;
          const ok = p.status < 500 && (l.status === 200 || l.status === 401 || l.status === 403) && healthOk;
          return { passed: ok, detail: ok ? '参数化查询成功抵御 DROP TABLE SQL 注入载荷，数据表完好无损' : `SQL 注入探测导致服务异常 (POST=${p.status}, GET=${l.status})` };
        });
        await check('security_dast', 'DAST_XSS_ESCAPING', '存储型 / 反射型 XSS 脚本逃逸测试', async () => {
          const xss = '<script>window.__ff_dast_xss=1</script>';
          const writePath = app!.writeProbePath ?? app!.collectionPath;
          await fetch(`${app!.baseUrl}${writePath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(app!.createPayload(xss)), signal: AbortSignal.timeout(5000) });
          if (targetType === 'web' && (await (await fetch(`${app!.baseUrl}/`, { signal: AbortSignal.timeout(5000) })).text()).includes(xss)) {
            return { passed: false, detail: '高危漏洞：Web 页面直接反射了未转义的 <script> 标签，存在存储型 XSS' };
          }
          const ct = (await fetch(`${app!.baseUrl}${app!.collectionPath}`, { signal: AbortSignal.timeout(5000) })).headers.get('content-type') ?? '';
          const ok = ct.includes('application/json');
          return { passed: ok, detail: ok ? 'XSS 载荷未在 HTML 中裸露执行，接口严格以 application/json 输出' : `接口 Content-Type 异常 (${ct})，存在 MIME 混淆 XSS 风险` };
        });
        await check('security_dast', 'DAST_MALFORMED_OVERSIZED', '畸形 JSON 与超大包 DoS 防御测试', async () => {
          const writePath = app!.writeProbePath ?? app!.collectionPath;
          const bad = await fetch(`${app!.baseUrl}${writePath}`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: '{"broken_json": ', signal: AbortSignal.timeout(5000) });
          await bad.text().catch(() => '');
          let hugeStatus = 413;
          try {
            const hugeRes = await fetch(`${app!.baseUrl}${writePath}`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(app!.createPayload('X'.repeat(1536 * 1024))), signal: AbortSignal.timeout(5000) });
            hugeStatus = hugeRes.status;
            await hugeRes.text().catch(() => '');
          } catch { hugeStatus = 413; }
          const alive = await fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) });
          await alive.text().catch(() => '');
          const ok = app!.isCustomCommand
            ? bad.status < 500 && hugeStatus < 500 && alive.status < 500
            : [400, 401, 403].includes(bad.status) && [400, 401, 403, 413].includes(hugeStatus) && alive.status === 200;
          return { passed: ok, detail: ok ? `畸形 JSON (${bad.status}) 与 1.5MB 超大载荷 (${hugeStatus}) 均被拦截且进程保持健康` : `异常输入处理不规范 (badJson=${bad.status}, oversized=${hugeStatus}, health=${alive.status})` };
        });
      } else {
        await check('security_dast', 'DAST_STATIC_REFLECTED_XSS', '静态站点反射型 XSS 探测', async () => {
          const xss = '<script>window.__ff_dast_xss=1</script>';
          const body = await (await fetch(`${app!.baseUrl}/?q=${encodeURIComponent(xss)}`, { signal: AbortSignal.timeout(5000) })).text();
          return body.includes(xss)
            ? { passed: false, detail: '高危漏洞：静态响应反射了未转义的 <script> 标签' }
            : { passed: true, detail: '反射型 XSS 探测安全（未回显可执行脚本）' };
        });
      }

      emit('↳ 执行全栈四层纵深安全基线（前端防篡改 · 后端密码学与防堆栈泄露 · 中间件容器隔离 · 数据库完整性）');
      pushChecks(await runFullStackSecurityPack(workspacePath, app, { targetType, terminalFormFactor: plan.terminalFormFactor, isStaticMockOnly: plan.isStaticMockOnly, isBrownfield: options?.isBrownfield }));

      if (plan.activePackIds.includes('domain-financial-ledger')) {
        emit('↳ 执行金融级核心资金攻防专项（零浮点与DB约束 · 负数盗币/NaN/篡改价格拦截 · 20路防双花试算平衡 · 幂等防重 · 伪造回调拦截 · no-store防缓存）');
        pushChecks(await runFinancialLedgerPack(workspacePath, app));
      }
      if (plan.activePackIds.includes('domain-rbac-idor')) {
        emit('↳ 执行高风险业务专项包：多角色鉴权与防越权 IDOR');
        pushChecks(await runRbacIdorPack(workspacePath, app));
      }

      // ---- [2/3] PERFORMANCE, STRESS & RESILIENCE (Weight 40%) ----
      emit(`── [2/3 性能与韧性压测] 启动 ${plan.stressTier.toUpperCase()} 档位并发压测与弱网断连测试 ──`);
      if (!plan.isStaticMockOnly) {
        const rebootIfCrashed = async (afterCheck: string) => {
          if (app?.isAlive && !app.isAlive()) {
            emit(`⚠ ${afterCheck} 导致目标进程崩溃，正在重启干净实例以避免后续检查产生死端口级联误报`, 'stderr');
            await app.close().catch(() => {});
            const restarted = await bootWorkspaceServer(workspacePath, targetType, { ...options?.boot, sandboxMode: options?.sandboxMode ?? options?.boot?.sandboxMode, dockerImage: options?.dockerImage ?? options?.boot?.dockerImage }).catch(() => null);
            if (restarted) app = restarted;
          }
        };
        await check('network_resilience', 'WEAK_NET_SLOW_CHUNKS', '弱网 Slow-3G 分片延迟传输重组测试', async () => {
          const writePath = app!.writeProbePath ?? app!.collectionPath;
          const full = JSON.stringify(app!.createPayload('WeakNet Slow Chunk Item')), mid = Math.floor(full.length / 2);
          const r = await slowChunkPost(app!.port, writePath, [full.slice(0, 6), full.slice(6, mid), full.slice(mid)], 25);
          const alive = await fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) });
          const ok = app!.isCustomCommand
            ? r.status < 500 && alive.status < 500
            : r.status < 500 && [200, 201, 204, 400, 401, 403, 422, 429].includes(r.status) && alive.status === 200;
          return { passed: ok, detail: ok ? `分片延迟到达的 HTTP Chunked 请求正常重组并安全处理 (HTTP ${r.status}，零崩溃)` : `弱网分片请求处理失败 (status=${r.status}, health=${alive.status})` };
        });
        await rebootIfCrashed('WEAK_NET_SLOW_CHUNKS');
        await check('network_resilience', 'OFFLINE_MID_STREAM_ABORT', '客户端中途断网 / TCP 连接闪断自愈测试', async () => {
          await abortUpload(app!.port, app!.writeProbePath ?? app!.collectionPath);
          const r = await fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) });
          return { passed: r.status < 500, detail: r.status < 500 ? `客户端上传半截断网重置连接后，服务端无未捕获异常并立即恢复响应 (HTTP ${r.status})` : `连接闪断后服务未能正常恢复 (status=${r.status})` };
        });
        await rebootIfCrashed('OFFLINE_MID_STREAM_ABORT');
        await check('network_resilience', 'CHAOS_FAULT_INJECTION', '混沌故障注入（并发断连风暴 + 畸形请求冲击恢复）', async () => {
          const writePath = app!.writeProbePath ?? app!.collectionPath;
          await Promise.allSettled([
            abortUpload(app!.port, writePath), abortUpload(app!.port, writePath), abortUpload(app!.port, writePath),
            fetch(`${app!.baseUrl}${app!.collectionPath}`, { method: 'DELETE', signal: AbortSignal.timeout(3000) }),
            fetch(`${app!.baseUrl}${writePath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not-json', signal: AbortSignal.timeout(3000) }),
          ]);
          const [a, l] = await Promise.all([fetch(`${app!.baseUrl}${app!.healthPath}`, { signal: AbortSignal.timeout(5000) }), fetch(`${app!.baseUrl}${app!.collectionPath}`, { signal: AbortSignal.timeout(5000) })]);
          const ok = a.status < 500 && l.status < 500;
          return { passed: ok, detail: ok ? `混沌冲击后服务毫秒级恢复且业务接口正常 (HTTP ${a.status}/${l.status})` : `混沌故障注入后服务异常退化 (health=${a.status}, collection=${l.status})` };
        });
        await rebootIfCrashed('CHAOS_FAULT_INJECTION');
      } else {
        await check('network_resilience', 'STATIC_ABORT_RECOVERY', '静态服务并发连接中断恢复测试', async () => {
          await Promise.allSettled([rawGet(app!.port, '/').catch(() => {}), rawGet(app!.port, '/styles.css').catch(() => {})]);
          const r = await fetch(`${app!.baseUrl}/`, { signal: AbortSignal.timeout(5000) });
          return { passed: r.status < 500, detail: `并发中断冲击后静态页面响应正常 (HTTP ${r.status})` };
        });
      }

      const isCiEnv = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
      pushCheck({
        dimension: 'performance_baseline',
        id: 'PERF_COLD_START_BOOT',
        title: '服务冷启动与健康探针首字节就绪耗时',
        passed: bootMs <= (isCiEnv ? 20_000 : 12_000),
        durationMs: bootMs,
        detail: `服务进程冷启动至健康探针 HTTP 200 就绪耗时 ${bootMs}ms`,
      });
      const defaultP95Limit = isCiEnv ? 2500 : 1000;
      const p95Limit = Math.max(200, Number(process.env.FORGEFLOW_PERF_P95_LIMIT_MS ?? defaultP95Limit) || defaultP95Limit);
      const stressRes = await runAdaptiveStressSuite(app, { tier: plan.stressTier, isStaticMockOnly: plan.isStaticMockOnly, p95LimitMs: p95Limit, childPid: app.childPid });
      perfMetrics = stressRes.metrics;
      pushChecks(stressRes.checks);
      if (!plan.isStaticMockOnly && !options?.isBrownfield) {
        pushCheck(auditSqliteQueryPlans(workspacePath));
      }

      // ---- [3/3] USER EXPERIENCE & TERMINAL CONTRACT (Weight 20%) ----
      emit('── [3/3 用户体验与终端契约] 启动目标端专属验收与真实交互校验 ──');
      // Reboot a clean sandbox DB before UI/screenshot acceptance so DAST/Stress payloads never pollute user screenshots or cause artificial overflow
      if (!app.isCustomCommand && !plan.isStaticMockOnly && !plan.activePackIds.includes('terminal-api')) {
        await app.close().catch(() => {});
        const cleanApp = await bootWorkspaceServer(workspacePath, targetType, { ...options?.boot, sandboxMode: options?.sandboxMode ?? options?.boot?.sandboxMode, dockerImage: options?.dockerImage ?? options?.boot?.dockerImage }).catch(() => null);
        if (cleanApp) app = cleanApp;
      }
      await check('ui_contract', 'UI_ENTRY_CONTRACT', '界面 DOM 语义结构与核心契约检查', async () => {
        if (targetType === 'web' || plan.activePackIds.includes('terminal-web') || plan.activePackIds.includes('terminal-desktop')) {
          const res = await fetch(`${app!.baseUrl}/`, { signal: AbortSignal.timeout(5000) }), html = await res.text();
          const hasRoot = html.includes('<main') || /id=["'](?:app|root|main)["']/i.test(html);
          const hasHead = html.includes('<h1') || (hasRoot && /<script\b/i.test(html));
          const hasCtrl = html.includes('<button') || html.includes('<form') || html.includes('<input') || /<a\s+[^>]*href=/i.test(html);
          if (!(res.status === 200 && hasRoot && hasHead && hasCtrl)) return { passed: false, detail: `Web 首页缺少语义化结构或可交互入口（status=${res.status}）` };
          if (/\bon\w+\s*=/i.test(html)) return { passed: false, detail: '检测到内联事件处理器（如 onclick=），违反 CSP 安全基线' };
          return { passed: true, detail: 'Web 首页 HTTP 200，具备完整语义化容器、主标题与交互控件结构且无内联事件脚本' };
        }
        if (targetType === 'mobile') {
          const ok = fs.existsSync(path.join(workspacePath, 'app/App.tsx')) && fs.existsSync(path.join(workspacePath, '.maestro/smoke-flow.yaml')) && (await fetch(`${app!.baseUrl}/api/health`, { signal: AbortSignal.timeout(5000) })).status === 200;
          return { passed: ok, detail: ok ? 'Expo App.tsx 组件、Maestro UI 自动化流与后端健康接口全部就绪' : '移动端 UI 契约或后端健康接口缺失' };
        }
        const h = await fetch(`${app!.baseUrl}/api/health`, { signal: AbortSignal.timeout(5000) });
        const l = await fetch(`${app!.baseUrl}${app!.collectionPath}`, { signal: AbortSignal.timeout(5000) });
        return { passed: h.status === 200 && l.status === 200, detail: `API 服务健康探针 (${h.status}) 与业务集合接口 (${l.status}) 契约一致` };
      });

      if (plan.activePackIds.includes('terminal-web')) {
        pushChecks(await runRealWebBrowserChecks(workspacePath, app.baseUrl, { isBrownfield: options?.isBrownfield }));
        pushChecks(await runWebExtendedVerification(workspacePath, app.baseUrl, plan));
      } else if (plan.activePackIds.includes('terminal-miniprogram')) {
        pushChecks(await runMiniProgramVerification(workspacePath, app.baseUrl, { plan }));
      } else if (plan.activePackIds.includes('terminal-desktop')) {
        pushChecks(await runDesktopVerification(workspacePath, app.baseUrl));
        pushChecks(await runRealWebBrowserChecks(workspacePath, app.baseUrl, { isBrownfield: options?.isBrownfield }));
      } else if (plan.activePackIds.includes('terminal-mobile-app') || plan.activePackIds.includes('terminal-hybrid-app')) {
        pushChecks(await runMobileAndHybridVerification(workspacePath, app.baseUrl, { plan, mobile: options?.mobile }));
      }

      if (!plan.activePackIds.includes('terminal-api')) {
        const isPureMobileOrMp = !plan.activePackIds.includes('terminal-web') && !plan.activePackIds.includes('terminal-desktop') && (plan.activePackIds.includes('terminal-mobile-app') || plan.activePackIds.includes('terminal-miniprogram'));
        const sr = await runAcceptanceScenarios(workspacePath, app.baseUrl, { terminalFormFactor: plan.terminalFormFactor, apiOnly: isPureMobileOrMp });
        pushChecks(sr.checks); scenarioResults.push(...sr.results);
      }

      const tDrift = performance.now();
      architectureDrift = auditIterationArchitectureDrift(workspacePath, { iterationNo: options?.iterationNo ?? 1, persistBaselineOnPass: true });
      pushCheck({ dimension: 'ui_contract', id: 'ARCHITECTURE_DRIFT_GUARD', title: '跨迭代架构漂移与数据库表规范体检', passed: architectureDrift.passed, durationMs: Number((performance.now() - tDrift).toFixed(2)), detail: architectureDrift.summary });

      if (!plan.activePackIds.includes('terminal-api')) {
        const vqa = await runVisualQa(workspacePath);
        if (vqa.report) visualQa = vqa.report; if (vqa.check) pushCheck(vqa.check);
        const vd = runVisualBaselineDiff(workspacePath);
        if (vd.report) visualDiff = vd.report; if (vd.check) pushCheck(vd.check);
      }

      if (options?.productionUrl?.trim()) {
        const prod = options.productionUrl.trim();
        let paths = [...new Set([app.healthPath, app.collectionPath])];
        try { const u = new URL(prod); if (u.pathname && u.pathname !== '/') paths = [u.pathname]; } catch { /* default */ }
        const sh = await runShadowTrafficReplay({ productionUrl: prod, stagingBaseUrl: app.baseUrl, paths });
        shadowReplay = sh.report; pushCheck(sh.check);
      }
    }
  } finally {
    await app?.close();
  }

  if (options?.testCommand?.trim() && !options?.skipMutationTest) {
    const mut = await runIncrementalMutationTesting(workspacePath, options.testCommand.trim(), 4, { changedFiles: options.changedFiles, sandboxMode: options.sandboxMode, dockerImage: options.dockerImage });
    mutationTest = mut.report; pushCheck(mut.check);
  }

  const evalRes = evaluateRealEnvVerificationScores({
    checks,
    performance: perfMetrics,
    visualQa,
    visualDiff,
    shadowReplay,
    scenarioResults,
  });
  const securityDast = { passed: evalRes.security.passed, score: evalRes.security.score };
  const performanceBaseline = {
    passed: checks.filter((c) => c.dimension === 'performance_baseline').every((c) => c.passed),
    score: evalRes.performance.baselineScore,
  };
  const networkResilience = {
    passed: checks.filter((c) => c.dimension === 'network_resilience').every((c) => c.passed),
    score: evalRes.performance.resilienceScore,
  };
  const uiContract = { passed: evalRes.experience.passed, score: evalRes.experience.uiContractScore };

  return {
    generatedAt: new Date().toISOString(),
    passed: evalRes.passed,
    overallScore: evalRes.overallScore,
    dimensions: { uiContract, securityDast, networkResilience, performanceBaseline },
    performance: perfMetrics, checks, scenarioResults, visualQa, mutationTest, shadowReplay, visualDiff, architectureDrift,
    verificationPlan: plan,
  };
}
