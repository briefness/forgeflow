import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildSafeSubprocessEnv, redactSecrets } from './security.js';

export type SandboxMode = 'host' | 'docker';
export interface SandboxExecOptions {
  mode: SandboxMode; cwd: string; command: string; env: Record<string, string>;
  timeoutMs?: number; signal?: AbortSignal; dockerImage?: string;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

let cachedDocker: { value: boolean; checkedAt: number } | null = null;
let refreshing = false;

export function isDockerAvailable(forceRefresh = false): boolean {
  const now = Date.now();
  if (!forceRefresh && cachedDocker) {
    if (now - cachedDocker.checkedAt >= 30_000 && !refreshing) {
      refreshing = true;
      execFile('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 2500 }, (err) => {
        cachedDocker = { value: !err, checkedAt: Date.now() };
        refreshing = false;
      });
    }
    return cachedDocker.value;
  }
  let ready = false;
  try { execFileSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500 }); ready = true; } catch { ready = false; }
  cachedDocker = { value: ready, checkedAt: now };
  return ready;
}

export function resolveDockerMountPath(workspacePath: string, env: NodeJS.ProcessEnv = process.env): string {
  const resolved = path.resolve(workspacePath);
  const pairs: Array<[string | undefined, string]> = [
    [env.FORGEFLOW_HOST_WORKSPACES_ROOT?.trim(), env.FORGEFLOW_CONTAINER_WORKSPACES_ROOT?.trim() || '/app/data/workspaces'],
    [env.FORGEFLOW_HOST_DATA_DIR?.trim(), env.FORGEFLOW_CONTAINER_DATA_DIR?.trim() || '/app/data'],
  ];
  for (const [hostRoot, containerRoot] of pairs) {
    if (!hostRoot) continue;
    const norm = path.resolve(containerRoot);
    if (resolved === norm || resolved.startsWith(`${norm}${path.sep}`)) return path.resolve(hostRoot, path.relative(norm, resolved));
  }
  return resolved;
}

export interface ToolchainPreflightResult {
  ok: boolean;
  missing: Array<{ tool: string; reason: string; installHint: string }>;
}

const cachedToolBin = new Map<string, { exists: boolean; checkedAt: number }>();

function hasHostBinary(bin: string): boolean {
  const now = Date.now();
  const prev = cachedToolBin.get(bin);
  if (prev && now - prev.checkedAt < 60_000) return prev.exists;
  let exists = false;
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore', timeout: 2000 });
    exists = true;
  } catch {
    exists = false;
  }
  cachedToolBin.set(bin, { exists, checkedAt: now });
  return exists;
}

export function resolveDefaultSandboxImage(workspacePath: string, backendFramework?: string | null): string {
  const has = (f: string) => fs.existsSync(workspacePath) && fs.existsSync(path.join(workspacePath, f));
  if (backendFramework === 'rust-axum' || has('Cargo.toml')) return 'rust:1.85-alpine';
  if (backendFramework === 'go-gin' || has('go.mod')) return 'golang:1.23-alpine';
  if (backendFramework === 'python-fastapi' || has('pyproject.toml') || has('requirements.txt')) return 'python:3.12-slim';
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) return 'eclipse-temurin:21-jdk-alpine';
  return process.env.FORGEFLOW_SANDBOX_IMAGE ?? 'node:22-alpine';
}

export function checkStackToolchainPreflight(params: {
  workspacePath: string;
  sandboxMode: SandboxMode;
  backendFramework?: string | null;
  frontendFramework?: string | null;
  database?: string | null;
}): ToolchainPreflightResult {
  const missing: ToolchainPreflightResult['missing'] = [];
  if (params.sandboxMode === 'docker') {
    if (!isDockerAvailable()) {
      missing.push({
        tool: 'docker',
        reason: '当前已启用 Docker 隔离沙箱，但宿主机 Docker Daemon 未启动',
        installHint: '请启动 Docker Desktop / dockerd，或将项目沙箱模式切换为 host',
      });
    }
    return { ok: missing.length === 0, missing };
  }

  const required: Array<{ bin: string; match: boolean; reason: string; installHint: string }> = [
    { bin: 'cargo', match: params.backendFramework === 'rust-axum' || params.frontendFramework === 'tauri-desktop', reason: 'Rust / Tauri 编译与测试需要 cargo 工具链', installHint: '安装 Rustup: https://rustup.rs' },
    { bin: 'go', match: params.backendFramework === 'go-gin', reason: 'Go Gin 后端编译与测试需要 go 工具链', installHint: '安装 Go 1.23+: https://go.dev/dl/' },
    { bin: 'python3', match: params.backendFramework === 'python-fastapi', reason: 'Python FastAPI 运行与测试需要 python3 环境', installHint: '安装 Python 3.12+: https://www.python.org/downloads/' },
    { bin: 'flutter', match: params.frontendFramework === 'flutter-mobile', reason: 'Flutter 构建与真机验收需要 flutter SDK', installHint: '安装 Flutter SDK: https://docs.flutter.dev' },
  ];
  for (const item of required) {
    if (item.match && !hasHostBinary(item.bin)) {
      missing.push({ tool: item.bin, reason: item.reason, installHint: item.installHint });
    }
  }
  return { ok: missing.length === 0, missing };
}

function killProcessTree(child: ChildProcess, sig: NodeJS.Signals): void {
  try {
    if (process.platform !== 'win32' && child.pid) {
      process.kill(-child.pid, sig);
      return;
    }
  } catch { /* fall through to direct kill */ }
  try { child.kill(sig); } catch { /* ignore already exited */ }
}

function runSpawned(p: {
  bin: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number;
  signal?: AbortSignal; onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    if (p.signal?.aborted) return resolve({ ok: false, output: 'RUN_CANCELLED' });
    const child = spawn(p.bin, p.args, { cwd: p.cwd, env: p.env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const MAX = 512 * 1024;
    let captured = '', settled = false, timedOut = false;

    const BENIGN_STDERR_LINE_RE = /^(?:\(node:\d+\)\s*ExperimentalWarning:\s*SQLite is an experimental feature|\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)|npm warn Unknown env config\b)/i;
    const append = (buf: Buffer, stream: 'stdout' | 'stderr') => {
      const text = redactSecrets(buf.toString('utf8'));
      if (captured.length < MAX) captured += text.slice(0, MAX - captured.length);
      if (!text) return;
      if (stream === 'stderr') {
        const cleaned = text.split(/\r?\n/).filter((l) => !BENIGN_STDERR_LINE_RE.test(l.trim())).join('\n');
        if (!cleaned.trim()) return;
        p.onLog?.(cleaned.endsWith('\n') ? cleaned : `${cleaned}\n`, stream);
        return;
      }
      p.onLog?.(text, stream);
    };
    child.stdout?.on('data', (c: Buffer) => append(c, 'stdout'));
    child.stderr?.on('data', (c: Buffer) => append(c, 'stderr'));

    const finish = (ok: boolean, extra?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      p.signal?.removeEventListener('abort', onAbort);
      resolve({ ok, output: redactSecrets([captured.trim(), extra].filter(Boolean).join('\n').trim()) });
    };
    const onAbort = () => { killProcessTree(child, 'SIGTERM'); finish(false, 'RUN_CANCELLED'); };
    p.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; killProcessTree(child, 'SIGKILL'); finish(false, `Command timed out after ${p.timeoutMs}ms`); }, p.timeoutMs);
    child.on('error', (err) => finish(false, err.message));
    child.on('close', (code) => { if (!timedOut) finish(code === 0, code === 0 ? undefined : `Exited with code ${code ?? 'unknown'}`); });
  });
}

export function buildHardenedDockerRunArgs(opts: {
  cwd: string; command: string; image: string; env: Record<string, string>; allowNetwork?: boolean;
}): string[] {
  const envArgs = Object.entries(opts.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return [
    'run', '--rm', ...(opts.allowNetwork ? [] : ['--network=none']),
    '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=128m',
    '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
    '--memory=512m', '--cpus=1', '--pids-limit=128',
    '-v', `${resolveDockerMountPath(opts.cwd)}:/workspace`, '-w', '/workspace',
    '-e', 'HOME=/tmp', ...envArgs, '--', opts.image, 'sh', '-lc', opts.command,
  ];
}

export async function runInSandbox(opts: SandboxExecOptions): Promise<{ ok: boolean; output: string; modeUsed: SandboxMode }> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  if (opts.mode === 'docker') {
    if (!isDockerAvailable()) {
      return { ok: false, output: 'Docker 沙箱不可用：宿主机未运行 Docker Daemon，无法在容器隔离模式下执行命令。', modeUsed: 'docker' };
    }
    const image = opts.dockerImage ?? resolveDefaultSandboxImage(opts.cwd);
    const args = buildHardenedDockerRunArgs({ cwd: opts.cwd, command: opts.command, image, env: opts.env, allowNetwork: process.env.FORGEFLOW_DOCKER_ALLOW_NETWORK === 'true' });
    return { ...(await runSpawned({ bin: 'docker', args, timeoutMs, signal: opts.signal, onLog: opts.onLog })), modeUsed: 'docker' };
  }
  return { ...(await runSpawned({ bin: 'sh', args: ['-lc', opts.command], cwd: opts.cwd, env: buildSafeSubprocessEnv(opts.env), timeoutMs, signal: opts.signal, onLog: opts.onLog })), modeUsed: 'host' };
}
