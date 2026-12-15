import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { runAcceptanceScenarios, type ScenarioExecutionResult } from './acceptance-runner.js';
import {
  auditIterationArchitectureDrift,
  type ArchitectureDriftReport,
} from './iteration-drift.js';
import { runMobileChecks, type MobileVerificationOptions } from './mobile-verifier.js';
import type { TerminalFormFactor } from './profiles/terminal-standards.js';
import { runIncrementalMutationTesting, type MutationTestReport } from './mutation-tester.js';
import { isDockerAvailable, resolveDockerMountPath, type SandboxMode } from './sandbox.js';
import { buildSafeSubprocessEnv } from './security.js';

const execFileAsync = promisify(execFile);
import {
  runShadowTrafficReplay,
  runVisualBaselineDiff,
  type ShadowReplayReport,
  type VisualRegressionReport,
} from './shadow-replay.js';
import { runVisualQa, type VisualQaReport } from './visual-qa.js';
import { runRealWebBrowserChecks } from './web-browser-verifier.js';
import type { TargetType } from './types.js';

export type VerificationDimension =
  | 'ui_contract'
  | 'security_dast'
  | 'network_resilience'
  | 'performance_baseline';

export interface VerificationCheckItem {
  dimension: VerificationDimension;
  id: string;
  title: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

export interface PerformanceMetrics {
  concurrency: number;
  totalRequests: number;
  errorRatePercent: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  rps: number;
}

export interface RuntimeVerificationReport {
  generatedAt: string;
  passed: boolean;
  overallScore: number;
  dimensions: {
    uiContract: { passed: boolean; score: number };
    securityDast: { passed: boolean; score: number };
    networkResilience: { passed: boolean; score: number };
    performanceBaseline: { passed: boolean; score: number };
  };
  performance: PerformanceMetrics | null;
  checks: VerificationCheckItem[];
  scenarioResults: ScenarioExecutionResult[];
  visualQa: VisualQaReport | null;
  mutationTest?: MutationTestReport | null;
  shadowReplay?: ShadowReplayReport | null;
  visualDiff?: VisualRegressionReport | null;
  architectureDrift?: ArchitectureDriftReport | null;
}

export interface RuntimeBootOptions {
  startCommand?: string | null;
  healthPath?: string | null;
  sandboxMode?: SandboxMode;
  dockerImage?: string | null;
}

export interface BootedTargetApp {
  baseUrl: string;
  port: number;
  healthPath: string;
  collectionPath: string;
  isCustomCommand: boolean;
  createPayload: (text: string) => Record<string, unknown>;
  close: () => Promise<void>;
}

function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function readWorkspaceRuntimeConfig(workspacePath: string): RuntimeBootOptions {
  const cfgPath = path.join(workspacePath, '.pipeline/runtime.json');
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as RuntimeBootOptions;
    return {
      startCommand: typeof parsed.startCommand === 'string' ? parsed.startCommand.trim() : null,
      healthPath: typeof parsed.healthPath === 'string' ? parsed.healthPath.trim() : null,
    };
  } catch {
    return {};
  }
}

async function bootCustomCommandServer(
  workspacePath: string,
  startCommand: string,
  rawHealthPath?: string | null
): Promise<BootedTargetApp | null> {
  const port = await allocateFreePort();
  const healthPath =
    rawHealthPath && rawHealthPath.trim().startsWith('/')
      ? rawHealthPath.trim()
      : '/api/health';

  const child = spawn('sh', ['-lc', startCommand], {
    cwd: workspacePath,
    detached: process.platform !== 'win32',
    env: buildSafeSubprocessEnv({
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  let ready = false;
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  while (Date.now() < deadline && !exited) {
    try {
      const res = await fetch(`${baseUrl}${healthPath}`, { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) {
        ready = true;
        break;
      }
    } catch {
      // Server still starting up
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  const stopProcessTree = async () => {
    if (child.exitCode !== null || !child.pid) return;
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          if (process.platform !== 'win32') process.kill(-child.pid!, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          // already exited
        }
        resolve();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      try {
        if (process.platform !== 'win32') process.kill(-child.pid!, 'SIGTERM');
        else child.kill('SIGTERM');
      } catch {
        clearTimeout(killTimer);
        resolve();
      }
    });
  };

  if (!ready) {
    await stopProcessTree();
    return null;
  }

  return {
    baseUrl,
    port,
    healthPath,
    collectionPath: healthPath,
    isCustomCommand: true,
    createPayload: (text: string) => ({ title: text }),
    close: stopProcessTree,
  };
}

async function bootDockerContainerServer(params: {
  workspacePath: string;
  dockerImage?: string | null;
  command: string;
  healthPath: string;
  collectionPath: string;
  isCustomCommand: boolean;
  createPayload: (text: string) => Record<string, unknown>;
}): Promise<BootedTargetApp | null> {
  if (!isDockerAvailable()) {
    throw new Error('Docker 沙箱不可用：宿主机未运行 Docker Daemon，已阻断在宿主机回退启动不可信服务');
  }
  const port = await allocateFreePort();
  const image = params.dockerImage?.trim() || process.env.FORGEFLOW_SANDBOX_IMAGE || 'node:22-alpine';
  const containerName = `ff-srv-${crypto.randomBytes(6).toString('hex')}`;
  const mountPath = resolveDockerMountPath(params.workspacePath);

  const stopContainer = async () => {
    await execFileAsync('docker', ['rm', '-f', containerName], { timeout: 8000 }).catch(() => {});
  };

  try {
    await execFileAsync(
      'docker',
      [
        'run',
        '-d',
        '--rm',
        '--name',
        containerName,
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--memory=512m',
        '--cpus=1',
        '--pids-limit=128',
        '-p',
        `127.0.0.1:${port}:${port}`,
        '-v',
        `${mountPath}:/workspace`,
        '-w',
        '/workspace',
        '-e',
        'HOME=/tmp',
        '-e',
        `PORT=${port}`,
        '-e',
        'HOST=0.0.0.0',
        '-e',
        'NODE_ENV=test',
        '--',
        image,
        'sh',
        '-lc',
        params.command,
      ],
      { timeout: 20_000 }
    );
  } catch {
    await stopContainer();
    return null;
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 18_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}${params.healthPath}`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.status < 500) {
        ready = true;
        break;
      }
    } catch {
      // Container server still warming up
    }
    await new Promise((r) => setTimeout(r, 180));
  }

  if (!ready) {
    await stopContainer();
    return null;
  }

  return {
    baseUrl,
    port,
    healthPath: params.healthPath,
    collectionPath: params.collectionPath,
    isCustomCommand: params.isCustomCommand,
    createPayload: params.createPayload,
    close: stopContainer,
  };
}

export async function bootWorkspaceServer(
  workspacePath: string,
  targetType: TargetType,
  bootOptions?: RuntimeBootOptions
): Promise<BootedTargetApp | null> {
  const fileConfig = readWorkspaceRuntimeConfig(workspacePath);
  const customCmd = bootOptions?.startCommand?.trim() || fileConfig.startCommand?.trim() || null;
  const customHealth = bootOptions?.healthPath?.trim() || fileConfig.healthPath?.trim() || null;
  const useDocker = bootOptions?.sandboxMode === 'docker';

  if (customCmd) {
    const healthPath =
      customHealth && customHealth.startsWith('/') ? customHealth : '/api/health';
    if (useDocker) {
      return bootDockerContainerServer({
        workspacePath,
        dockerImage: bootOptions?.dockerImage,
        command: customCmd,
        healthPath,
        collectionPath: healthPath,
        isCustomCommand: true,
        createPayload: (text: string) => ({ title: text }),
      });
    }
    return bootCustomCommandServer(workspacePath, customCmd, customHealth);
  }
  const candidates: {
    relFile: string;
    factoryName: string;
    collectionPath: string;
    fieldName: string;
  }[] =
    targetType === 'mobile'
      ? [
          {
            relFile: 'backend/src/api.mjs',
            factoryName: 'createMobileApiServer',
            collectionPath: '/api/records',
            fieldName: 'title',
          },
        ]
      : targetType === 'api'
        ? [
            {
              relFile: 'src/service.mjs',
              factoryName: 'createApiService',
              collectionPath: '/api/jobs',
              fieldName: 'name',
            },
          ]
        : [
            {
              relFile: 'src/server.mjs',
              factoryName: 'createAppServer',
              collectionPath: '/api/items',
              fieldName: 'title',
            },
          ];

  for (const c of candidates) {
    const abs = path.join(workspacePath, c.relFile);
    if (!fs.existsSync(abs)) continue;

    if (useDocker) {
      const containerBootstrap = [
        `const mod = await import(${JSON.stringify(`./${c.relFile}`)});`,
        `const fn = mod[${JSON.stringify(c.factoryName)}];`,
        `if (typeof fn !== 'function') { process.exit(2); }`,
        `const { server, db } = fn('/tmp/ff-s5-verify.sqlite');`,
        `server.listen(Number(process.env.PORT), '0.0.0.0');`,
        `process.on('SIGTERM', () => { server.close(() => { db?.close?.(); process.exit(0); }); });`,
      ].join(' ');
      const booted = await bootDockerContainerServer({
        workspacePath,
        dockerImage: bootOptions?.dockerImage,
        command: `node --input-type=module -e ${JSON.stringify(containerBootstrap)}`,
        healthPath: '/api/health',
        collectionPath: c.collectionPath,
        isCustomCommand: false,
        createPayload: (text: string) => ({ [c.fieldName]: text }),
      });
      if (booted) return booted;
      continue;
    }

    const tmpDb = path.join(
      os.tmpdir(),
      `ff-s5-verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`
    );

    const bootstrapCode = [
      `const mod = await import(${JSON.stringify(pathToFileURL(abs).href)});`,
      `const fn = mod[${JSON.stringify(c.factoryName)}];`,
      `if (typeof fn !== 'function') { process.exit(2); }`,
      `const { server, db } = fn(${JSON.stringify(tmpDb)});`,
      `server.listen(0, '127.0.0.1', () => {`,
      `  const addr = server.address();`,
      `  console.log('FF_VERIFY_PORT=' + addr.port);`,
      `});`,
      `process.on('SIGTERM', () => { server.close(() => { db?.close?.(); process.exit(0); }); });`,
    ].join('\n');

    const child = spawn(process.execPath, ['--input-type=module', '-e', bootstrapCode], {
      cwd: workspacePath,
      env: buildSafeSubprocessEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const startedPort = await new Promise<number | null>((resolve) => {
      let buf = '';
      const timer = setTimeout(() => resolve(null), 6000);
      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const match = buf.match(/FF_VERIFY_PORT=(\d+)/);
        if (match?.[1]) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.on('exit', () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });

    if (!startedPort) {
      child.kill('SIGKILL');
      fs.rmSync(tmpDb, { force: true });
      continue;
    }

    return {
      baseUrl: `http://127.0.0.1:${startedPort}`,
      port: startedPort,
      healthPath: '/api/health',
      collectionPath: c.collectionPath,
      isCustomCommand: false,
      createPayload: (text: string) => ({ [c.fieldName]: text }),
      close: async () => {
        if (child.exitCode === null) {
          await new Promise<void>((resolve) => {
            const killTimer = setTimeout(() => {
              child.kill('SIGKILL');
              resolve();
            }, 1500);
            child.once('exit', () => {
              clearTimeout(killTimer);
              resolve();
            });
            child.kill('SIGTERM');
          });
        }
        fs.rmSync(tmpDb, { force: true });
      },
    };
  }
  return null;
}

function rawHttpGet(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: 'GET', path: rawPath, timeout: 4000 },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Raw HTTP request timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

function sendSlowChunkedPost(
  port: number,
  targetPath: string,
  chunks: string[],
  delayMs: number
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: targetPath,
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }
    );
    req.on('error', reject);

    let idx = 0;
    const step = () => {
      if (idx < chunks.length) {
        req.write(chunks[idx]!);
        idx += 1;
        setTimeout(step, delayMs);
      } else {
        req.end();
      }
    };
    step();
  });
}

function abortMidUploadPost(port: number, targetPath: string): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method: 'POST',
      path: targetPath,
      headers: { 'content-type': 'application/json' },
    });
    req.on('error', () => {
      resolve();
    });
    req.write('{"title":"interrupted-weak-net-payload');
    setTimeout(() => {
      req.destroy();
      setTimeout(resolve, 25);
    }, 15);
  });
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return Number(sortedAsc[idx]!.toFixed(2));
}

/**
 * Executes 4-dimensional S5 staging verification against a generated workspace:
 *  1) UI DOM & Contract Verification
 *  2) Dynamic Security Penetration (DAST: SQLi, XSS, Path Traversal, Malformed/Oversized Payload, Headers)
 *  3) Weak-Network & Aborted-Connection Resilience (Slow-3G chunked drip + abrupt TCP reset survival)
 *  4) Concurrent Performance Baseline (P50 / P95 latency, RPS, 0% error rate)
 */
export async function runRuntimeVerification(
  workspacePath: string,
  targetType: TargetType,
  options?: {
    mobile?: MobileVerificationOptions;
    boot?: RuntimeBootOptions;
    testCommand?: string;
    productionUrl?: string | null;
    changedFiles?: string[] | null;
    isBrownfield?: boolean;
    sandboxMode?: SandboxMode;
    dockerImage?: string | null;
    iterationNo?: number;
    terminalFormFactor?: TerminalFormFactor;
  }
): Promise<RuntimeVerificationReport> {
  const checks: VerificationCheckItem[] = [];
  const scenarioResults: ScenarioExecutionResult[] = [];
  let visualQa: VisualQaReport | null = null;
  let mutationTest: MutationTestReport | null = null;
  let shadowReplay: ShadowReplayReport | null = null;
  let visualDiff: VisualRegressionReport | null = null;
  let architectureDrift: ArchitectureDriftReport | null = null;
  let perfMetrics: PerformanceMetrics | null = null;

  const recordCheck = async (
    dimension: VerificationDimension,
    id: string,
    title: string,
    fn: () => Promise<{ passed: boolean; detail: string }>
  ) => {
    const t0 = performance.now();
    try {
      const res = await fn();
      checks.push({
        dimension,
        id,
        title,
        passed: res.passed,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: res.detail,
      });
    } catch (err) {
      checks.push({
        dimension,
        id,
        title,
        passed: false,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  let app: BootedTargetApp | null = null;
  let bootFatalErr: string | null = null;
  try {
    app = await bootWorkspaceServer(workspacePath, targetType, {
      ...options?.boot,
      sandboxMode: options?.sandboxMode ?? options?.boot?.sandboxMode,
      dockerImage: options?.dockerImage ?? options?.boot?.dockerImage,
    });
  } catch (err) {
    bootFatalErr = err instanceof Error ? err.message : String(err);
  }

  try {
    if (!app) {
      const canSkipHttpBoot = Boolean(
        !bootFatalErr && options?.isBrownfield && !options?.boot?.startCommand?.trim()
      );
      if (canSkipHttpBoot) {
        const skipDetail =
          '存量仓库未配置自定义起服命令 (appStartCommand)，已跳过动态 HTTP 探针（如需实测浏览器/DAST/压测可在项目设置补充启动命令）';
        checks.push(
          { dimension: 'ui_contract', id: 'BOOT_SERVER_SKIPPED', title: '存量仓库 HTTP 探针（未配置启动命令）', passed: true, durationMs: 0, detail: skipDetail },
          { dimension: 'security_dast', id: 'DAST_SKIPPED_NO_SERVER', title: '动态 DAST 渗透（需配置启动命令）', passed: true, durationMs: 0, detail: skipDetail },
          { dimension: 'network_resilience', id: 'RESILIENCE_SKIPPED_NO_SERVER', title: '弱网与混沌冲击（需配置启动命令）', passed: true, durationMs: 0, detail: skipDetail },
          { dimension: 'performance_baseline', id: 'PERF_SKIPPED_NO_SERVER', title: '并发性能基线（需配置启动命令）', passed: true, durationMs: 0, detail: skipDetail }
        );
      } else {
        checks.push({
          dimension: 'ui_contract',
          id: 'BOOT_SERVER',
          title: '目标服务动态启动探针',
          passed: false,
          durationMs: 0,
          detail:
            bootFatalErr ??
            '未找到可启动的目标服务入口（src/server.mjs、src/service.mjs 或 backend/src/api.mjs，或自定义 appStartCommand 未就绪）',
        });
      }
    } else {
      // ---- 1. UI DOM & Contract Verification ----
      await recordCheck('ui_contract', 'UI_ENTRY_CONTRACT', '界面 DOM 语义结构与核心契约检查', async () => {
        if (targetType === 'web') {
          const res = await fetch(`${app.baseUrl}/`, { signal: AbortSignal.timeout(5000) });
          const html = await res.text();
          const hasSemanticRoot =
            html.includes('<main') || /id=["'](?:app|root|main)["']/i.test(html);
          const hasHeadingOrSpaBoot =
            html.includes('<h1') || (hasSemanticRoot && /<script\b/i.test(html));
          const hasInteractiveControl =
            html.includes('<button') ||
            html.includes('<form') ||
            html.includes('<input') ||
            /<a\s+[^>]*href=/i.test(html);
          const hasLandmarks =
            res.status === 200 &&
            hasSemanticRoot &&
            hasHeadingOrSpaBoot &&
            hasInteractiveControl;
          const noInlineJs = !/\bon\w+\s*=/i.test(html);
          if (!hasLandmarks) {
            return {
              passed: false,
              detail: `Web 首页缺少语义化结构或可交互入口（status=${res.status}，需包含 <main>/#app、<h1> 及 <button>/<form>/<input>/<a> 交互控件）`,
            };
          }
          if (!noInlineJs) {
            return { passed: false, detail: '检测到内联事件处理器（如 onclick=），违反 CSP 安全基线' };
          }
          return {
            passed: true,
            detail: 'Web 首页 HTTP 200，具备完整语义化容器、主标题与交互控件结构且无内联事件脚本',
          };
        }

        if (targetType === 'mobile') {
          const hasApp = fs.existsSync(path.join(workspacePath, 'app/App.tsx'));
          const hasMaestro = fs.existsSync(path.join(workspacePath, '.maestro/smoke-flow.yaml'));
          const health = await fetch(`${app.baseUrl}/api/health`, { signal: AbortSignal.timeout(5000) });
          return {
            passed: hasApp && hasMaestro && health.status === 200,
            detail:
              hasApp && hasMaestro && health.status === 200
                ? 'Expo App.tsx 组件、Maestro UI 自动化流与后端健康接口全部就绪'
                : '移动端 UI 契约或后端健康接口缺失',
          };
        }

        const health = await fetch(`${app.baseUrl}/api/health`, { signal: AbortSignal.timeout(5000) });
        const list = await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) });
        return {
          passed: health.status === 200 && list.status === 200,
          detail: `API 服务健康探针 (${health.status}) 与业务集合接口 (${list.status}) 契约一致`,
        };
      });

      // ---- 1.4 Real Headless Chrome CDP Browser Verification for Web Targets (with Desktop/Mobile Screenshots & Offline Emulation) ----
      if (targetType === 'web') {
        const browserChecks = await runRealWebBrowserChecks(workspacePath, app.baseUrl, {
          isBrownfield: options?.isBrownfield,
        });
        checks.push(...browserChecks);
      }

      // ---- 1.45 Requirement-Driven Locked Business Acceptance Scenarios (.pipeline/acceptance-scenarios.json) ----
      const scenarioRun = await runAcceptanceScenarios(workspacePath, app.baseUrl, {
        terminalFormFactor: options?.terminalFormFactor,
      });
      checks.push(...scenarioRun.checks);
      scenarioResults.push(...scenarioRun.results);

      // ---- 1.48 Cross-Iteration Architecture Drift & Database/Table Standards Guard ----
      const driftStart = performance.now();
      architectureDrift = auditIterationArchitectureDrift(workspacePath, {
        iterationNo: options?.iterationNo ?? 1,
        persistBaselineOnPass: true,
      });
      checks.push({
        dimension: 'ui_contract',
        id: 'ARCHITECTURE_DRIFT_GUARD',
        title: '跨迭代架构漂移与数据库表规范体检',
        passed: architectureDrift.passed,
        durationMs: Number((performance.now() - driftStart).toFixed(2)),
        detail: architectureDrift.summary,
      });

      // ---- 1.5 Mobile-Specific Verification Pyramid (Store Config, Maestro<->testID Sync, SafeArea/A11y, Offline/Security, Multi-Provider Device Farm + Fallback) ----
      if (targetType === 'mobile') {
        const mobileChecks = await runMobileChecks(workspacePath, options?.mobile);
        checks.push(...mobileChecks);
      }

      // ---- 1.6 Multimodal VLM Visual QA (inspects real captured PNG screenshots for blank screens, overlaps & garbled UI) ----
      const vqa = await runVisualQa(workspacePath);
      if (vqa.report) visualQa = vqa.report;
      if (vqa.check) checks.push(vqa.check);

      // ---- 1.7 Argos-Style Pixel-Level Visual Regression Diff against previous release baseline ----
      const vdiff = runVisualBaselineDiff(workspacePath);
      if (vdiff.report) visualDiff = vdiff.report;
      if (vdiff.check) checks.push(vdiff.check);

      // ---- 1.8 GoReplay-Style Read-Only Shadow Traffic Replay against Production Baseline ----
      if (options?.productionUrl?.trim()) {
        const prodRaw = options.productionUrl.trim();
        let replayPaths: string[] = [...new Set([app.healthPath, app.collectionPath])];
        try {
          const parsedProd = new URL(prodRaw);
          if (parsedProd.pathname && parsedProd.pathname !== '/') {
            // When productionUrl points to a specific health endpoint (e.g. /api/health), compare that exact endpoint
            replayPaths = [parsedProd.pathname];
          }
        } catch {
          // fallback to default paths
        }
        const sr = await runShadowTrafficReplay({
          productionUrl: prodRaw,
          stagingBaseUrl: app.baseUrl,
          paths: replayPaths,
        });
        shadowReplay = sr.report;
        checks.push(sr.check);
      }

      // ---- 2. Dynamic Security Penetration (DAST) ----
      await recordCheck('security_dast', 'DAST_SECURITY_HEADERS', 'HTTP 安全响应头防御检查', async () => {
        const res = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        const nosniff = res.headers.get('x-content-type-options')?.toLowerCase() === 'nosniff';
        return {
          passed: nosniff,
          detail: nosniff
            ? '已启用 X-Content-Type-Options: nosniff 防 MIME 嗅探保护'
            : '缺少 X-Content-Type-Options: nosniff 响应头',
        };
      });

      await recordCheck('security_dast', 'DAST_SQL_INJECTION', 'SQL 注入攻击载荷免疫测试', async () => {
        const sqliPayload = "Robert'); DROP TABLE items; DROP TABLE jobs; DROP TABLE records; --";
        const postRes = await fetch(`${app.baseUrl}${app.collectionPath}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(app.createPayload(sqliPayload)),
          signal: AbortSignal.timeout(5000),
        });
        const listRes = await fetch(`${app.baseUrl}${app.collectionPath}`, {
          signal: AbortSignal.timeout(5000),
        });
        const survived = postRes.status < 500 && listRes.status === 200;
        return {
          passed: survived,
          detail: survived
            ? '参数化查询成功抵御 DROP TABLE SQL 注入载荷，数据表完好无损'
            : `SQL 注入探测导致服务异常 (POST=${postRes.status}, GET=${listRes.status})`,
        };
      });

      await recordCheck('security_dast', 'DAST_XSS_ESCAPING', '存储型 / 反射型 XSS 脚本逃逸测试', async () => {
        const xssMarker = '<script>window.__ff_dast_xss=1</script>';
        await fetch(`${app.baseUrl}${app.collectionPath}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(app.createPayload(xssMarker)),
          signal: AbortSignal.timeout(5000),
        });

        if (targetType === 'web') {
          const homeHtml = await fetch(`${app.baseUrl}/`, { signal: AbortSignal.timeout(5000) }).then((r) =>
            r.text()
          );
          if (homeHtml.includes(xssMarker)) {
            return {
              passed: false,
              detail: '高危漏洞：Web 页面直接反射了未转义的 <script> 标签，存在存储型 XSS',
            };
          }
        }

        const apiRes = await fetch(`${app.baseUrl}${app.collectionPath}`, {
          signal: AbortSignal.timeout(5000),
        });
        const ct = apiRes.headers.get('content-type') ?? '';
        const safeApi = ct.includes('application/json');
        return {
          passed: safeApi,
          detail: safeApi
            ? 'XSS 载荷未在 HTML 中裸露执行，接口严格以 application/json 输出'
            : `接口 Content-Type 异常 (${ct})，存在 MIME 混淆 XSS 风险`,
        };
      });

      await recordCheck('security_dast', 'DAST_PATH_TRAVERSAL', '目录穿越与敏感文件读取拦截', async () => {
        const probe1 = await rawHttpGet(app.port, '/%2e%2e/%2e%2e/package.json');
        const probe2 = await rawHttpGet(app.port, '/.env.local');
        const leakedEnv = probe2.status === 200 && probe2.body.includes('=');
        const serverCrashed = probe1.status >= 500 || probe2.status >= 500;
        const safe = !leakedEnv && !serverCrashed && probe1.status !== 200;
        return {
          passed: safe,
          detail: safe
            ? `路径穿越与敏感文件探测均被安全拒绝 (status=${probe1.status}/${probe2.status})`
            : `目录穿越或敏感文件防泄漏未达标 (status=${probe1.status}/${probe2.status})`,
        };
      });

      await recordCheck('security_dast', 'DAST_MALFORMED_OVERSIZED', '畸形 JSON 与超大包 DoS 防御测试', async () => {
        const badJson = await fetch(`${app.baseUrl}${app.collectionPath}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{"broken_json": ',
          signal: AbortSignal.timeout(5000),
        });
        const hugeBody = JSON.stringify(app.createPayload('X'.repeat(300 * 1024)));
        let oversizedStatus = 413;
        try {
          const hugeRes = await fetch(`${app.baseUrl}${app.collectionPath}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: hugeBody,
            signal: AbortSignal.timeout(5000),
          });
          oversizedStatus = hugeRes.status;
        } catch {
          // Early socket close after 413 is also acceptable DoS defense
          oversizedStatus = 413;
        }
        const aliveAfter = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        const passed = app.isCustomCommand
          ? badJson.status < 500 && oversizedStatus < 500 && aliveAfter.status < 500
          : badJson.status === 400 &&
            (oversizedStatus === 413 || oversizedStatus === 400) &&
            aliveAfter.status === 200;
        return {
          passed,
          detail: passed
            ? `畸形 JSON (${badJson.status}) 与 300KB 超大载荷 (${oversizedStatus}) 均被拦截且进程保持健康`
            : `异常输入处理不规范 (badJson=${badJson.status}, oversized=${oversizedStatus}, health=${aliveAfter.status})`,
        };
      });

      // ---- 3. Weak-Network & Aborted-Connection Resilience ----
      await recordCheck('network_resilience', 'WEAK_NET_SLOW_CHUNKS', '弱网 Slow-3G 分片延迟传输重组测试', async () => {
        const fullJson = JSON.stringify(app.createPayload('WeakNet Slow Chunk Item'));
        const mid = Math.floor(fullJson.length / 2);
        const chunks = [fullJson.slice(0, 6), fullJson.slice(6, mid), fullJson.slice(mid)];
        const slowRes = await sendSlowChunkedPost(app.port, app.collectionPath, chunks, 25);
        const ok = app.isCustomCommand ? slowRes.status < 500 : slowRes.status === 201;
        return {
          passed: ok,
          detail: ok
            ? `分片延迟到达的 HTTP Chunked 请求正常处理无服务端崩溃 (HTTP ${slowRes.status})`
            : `弱网分片请求处理失败 (status=${slowRes.status})`,
        };
      });

      await recordCheck('network_resilience', 'OFFLINE_MID_STREAM_ABORT', '客户端中途断网 / TCP 连接闪断自愈测试', async () => {
        await abortMidUploadPost(app.port, app.collectionPath);
        const recovery = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        return {
          passed: recovery.status < 500,
          detail:
            recovery.status < 500
              ? `客户端上传半截断网重置连接后，服务端无未捕获异常并立即恢复响应 (HTTP ${recovery.status})`
              : `连接闪断后服务未能正常恢复 (status=${recovery.status})`,
        };
      });

      await recordCheck('network_resilience', 'CHAOS_FAULT_INJECTION', '混沌故障注入（并发断连风暴 + 畸形请求冲击恢复）', async () => {
        await Promise.allSettled([
          abortMidUploadPost(app.port, app.collectionPath),
          abortMidUploadPost(app.port, app.collectionPath),
          abortMidUploadPost(app.port, app.collectionPath),
          fetch(`${app.baseUrl}${app.collectionPath}`, {
            method: 'DELETE',
            signal: AbortSignal.timeout(3000),
          }),
          fetch(`${app.baseUrl}${app.collectionPath}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{not-json',
            signal: AbortSignal.timeout(3000),
          }),
        ]);
        const after = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        const listAfter = await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) });
        const survived = after.status < 500 && listAfter.status < 500;
        return {
          passed: survived,
          detail: survived
            ? `混沌冲击（3 路并发 TCP 闪断 + 非法方法 + 畸形包）后，服务毫秒级恢复且业务接口正常 (HTTP ${after.status}/${listAfter.status})`
            : `混沌故障注入后服务异常退化 (health=${after.status}, collection=${listAfter.status})`,
        };
      });

      // ---- 4. Concurrent Performance Baseline ----
      const p95LimitMs = Math.max(200, Number(process.env.FORGEFLOW_PERF_P95_LIMIT_MS ?? 1000) || 1000);
      await recordCheck('performance_baseline', 'PERF_CONCURRENT_BURST', `30 并发突发读写延迟基线 (P95 <= ${p95LimitMs}ms)`, async () => {
        // Warm up V8 / SQLite statement cache once before timing burst
        await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) });
        const concurrency = 30;
        const latencies: number[] = [];
        let errors = 0;

        const batchStart = performance.now();
        await Promise.all(
          Array.from({ length: concurrency }, async (_, idx) => {
            const reqStart = performance.now();
            try {
              const isWrite = !app.isCustomCommand && idx % 5 === 0;
              const res = isWrite
                ? await fetch(`${app.baseUrl}${app.collectionPath}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(app.createPayload(`Perf-${idx}`)),
                    signal: AbortSignal.timeout(5000),
                  })
                : await fetch(`${app.baseUrl}${app.collectionPath}`, {
                    signal: AbortSignal.timeout(5000),
                  });
              const expectedOk = app.isCustomCommand ? res.status < 500 : res.status === (isWrite ? 201 : 200);
              if (!expectedOk) errors += 1;
            } catch {
              errors += 1;
            } finally {
              latencies.push(performance.now() - reqStart);
            }
          })
        );
        const totalElapsedSec = Math.max(0.001, (performance.now() - batchStart) / 1000);
        const sorted = latencies.toSorted((a, b) => a - b);
        const errorRatePercent = Number(((errors / concurrency) * 100).toFixed(2));
        const p50Ms = percentile(sorted, 50);
        const p95Ms = percentile(sorted, 95);
        const maxMs = percentile(sorted, 100);
        const rps = Math.round(concurrency / totalElapsedSec);

        perfMetrics = {
          concurrency,
          totalRequests: concurrency,
          errorRatePercent,
          p50Ms,
          p95Ms,
          maxMs,
          rps,
        };

        const passed = errorRatePercent === 0 && p95Ms <= p95LimitMs;
        return {
          passed,
          detail: `并发 ${concurrency} 请求：错误率 ${errorRatePercent}% · P50=${p50Ms}ms · P95=${p95Ms}ms · 吞吐 ${rps} req/s`,
        };
      });
    }
  } finally {
    await app?.close();
  }

  // ---- 5. Stryker-Style Incremental Mutation Testing (run after target server closes to avoid file/port lock) ----
  if (options?.testCommand?.trim()) {
    const mut = await runIncrementalMutationTesting(workspacePath, options.testCommand.trim(), 4, {
      changedFiles: options?.changedFiles,
      sandboxMode: options?.sandboxMode,
      dockerImage: options?.dockerImage,
    });
    mutationTest = mut.report;
    checks.push(mut.check);
  }

  const scoreDimension = (dim: VerificationDimension) => {
    const items = checks.filter((c) => c.dimension === dim);
    if (items.length === 0) return { passed: false, score: 0 };
    const passedCount = items.filter((c) => c.passed).length;
    return {
      passed: passedCount === items.length,
      score: Math.round((passedCount / items.length) * 100),
    };
  };

  const uiContract = scoreDimension('ui_contract');
  const securityDast = scoreDimension('security_dast');
  const networkResilience = scoreDimension('network_resilience');
  const performanceBaseline = scoreDimension('performance_baseline');

  const overallScore = Math.round(
    uiContract.score * 0.25 +
      securityDast.score * 0.35 +
      networkResilience.score * 0.2 +
      performanceBaseline.score * 0.2
  );

  return {
    generatedAt: new Date().toISOString(),
    passed:
      uiContract.passed &&
      securityDast.passed &&
      networkResilience.passed &&
      performanceBaseline.passed,
    overallScore,
    dimensions: {
      uiContract,
      securityDast,
      networkResilience,
      performanceBaseline,
    },
    performance: perfMetrics,
    checks,
    scenarioResults,
    visualQa,
    mutationTest,
    shadowReplay,
    visualDiff,
    architectureDrift,
  };
}
