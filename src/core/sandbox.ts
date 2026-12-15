import { execFile, execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { buildSafeSubprocessEnv, redactSecrets } from './security.js';

export type SandboxMode = 'host' | 'docker';

const DOCKER_CHECK_TTL_MS = 30_000;
let cachedDockerReady: { value: boolean; checkedAt: number } | null = null;
let dockerRefreshInFlight = false;

function refreshDockerAsync(): void {
  if (dockerRefreshInFlight) return;
  dockerRefreshInFlight = true;
  execFile(
    'docker',
    ['info', '--format', '{{.ServerVersion}}'],
    { timeout: 2500 },
    (err) => {
      cachedDockerReady = { value: !err, checkedAt: Date.now() };
      dockerRefreshInFlight = false;
    }
  );
}

export function isDockerAvailable(forceRefresh = false): boolean {
  const now = Date.now();
  if (!forceRefresh && cachedDockerReady) {
    if (now - cachedDockerReady.checkedAt >= DOCKER_CHECK_TTL_MS) {
      refreshDockerAsync();
    }
    return cachedDockerReady.value;
  }
  let ready = false;
  try {
    execFileSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2500,
    });
    ready = true;
  } catch {
    ready = false;
  }
  cachedDockerReady = { value: ready, checkedAt: now };
  return ready;
}

/**
 * Translates a container-local workspace path to the corresponding host path
 * when ForgeFlow itself runs inside Docker and launches sibling sandbox containers
 * via /var/run/docker.sock.
 */
export function resolveDockerMountPath(
  workspacePath: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const resolvedWorkspace = path.resolve(workspacePath);
  const hostWsRoot = env.FORGEFLOW_HOST_WORKSPACES_ROOT?.trim();
  const containerWsRoot = env.FORGEFLOW_CONTAINER_WORKSPACES_ROOT?.trim() || '/app/data/workspaces';
  if (hostWsRoot) {
    const normalizedContainer = path.resolve(containerWsRoot);
    if (
      resolvedWorkspace === normalizedContainer ||
      resolvedWorkspace.startsWith(`${normalizedContainer}${path.sep}`)
    ) {
      const rel = path.relative(normalizedContainer, resolvedWorkspace);
      return path.resolve(hostWsRoot, rel);
    }
  }

  const hostDataDir = env.FORGEFLOW_HOST_DATA_DIR?.trim();
  const containerDataDir = env.FORGEFLOW_CONTAINER_DATA_DIR?.trim() || '/app/data';
  if (hostDataDir) {
    const normalizedContainer = path.resolve(containerDataDir);
    if (
      resolvedWorkspace === normalizedContainer ||
      resolvedWorkspace.startsWith(`${normalizedContainer}${path.sep}`)
    ) {
      const rel = path.relative(normalizedContainer, resolvedWorkspace);
      return path.resolve(hostDataDir, rel);
    }
  }

  return resolvedWorkspace;
}

export interface SandboxExecOptions {
  mode: SandboxMode;
  cwd: string;
  command: string;
  env: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  dockerImage?: string;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

function runSpawnedCommand(params: {
  bin: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    if (params.signal?.aborted) {
      resolve({ ok: false, output: 'RUN_CANCELLED' });
      return;
    }

    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const MAX_CAPTURE = 512 * 1024;
    let captured = '';
    let settled = false;
    let timedOut = false;

    const appendChunk = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      const text = redactSecrets(chunk.toString('utf8'));
      if (captured.length < MAX_CAPTURE) {
        captured += text.slice(0, MAX_CAPTURE - captured.length);
      }
      if (text) {
        params.onLog?.(text, stream);
      }
    };

    child.stdout?.on('data', (c: Buffer) => appendChunk(c, 'stdout'));
    child.stderr?.on('data', (c: Buffer) => appendChunk(c, 'stderr'));

    const finish = (ok: boolean, extra?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      const output = redactSecrets([captured.trim(), extra].filter(Boolean).join('\n').trim());
      resolve({ ok, output });
    };

    const onAbort = () => {
      child.kill('SIGTERM');
      finish(false, 'RUN_CANCELLED');
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      finish(false, `Command timed out after ${params.timeoutMs}ms`);
    }, params.timeoutMs);

    child.on('error', (err) => {
      finish(false, err.message);
    });

    child.on('close', (code) => {
      if (timedOut) return;
      finish(code === 0, code === 0 ? undefined : `Exited with code ${code ?? 'unknown'}`);
    });
  });
}

export function buildHardenedDockerRunArgs(opts: {
  cwd: string;
  command: string;
  image: string;
  env: Record<string, string>;
  allowNetwork?: boolean;
}): string[] {
  const envArgs: string[] = [];
  for (const [k, v] of Object.entries(opts.env)) {
    envArgs.push('-e', `${k}=${v}`);
  }
  return [
    'run',
    '--rm',
    ...(opts.allowNetwork ? [] : ['--network=none']),
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=128m',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--memory=512m',
    '--cpus=1',
    '--pids-limit=128',
    '-v',
    `${resolveDockerMountPath(opts.cwd)}:/workspace`,
    '-w',
    '/workspace',
    '-e',
    'HOME=/tmp',
    ...envArgs,
    '--',
    opts.image,
    'sh',
    '-lc',
    opts.command,
  ];
}

export async function runInSandbox(
  opts: SandboxExecOptions
): Promise<{ ok: boolean; output: string; modeUsed: SandboxMode }> {
  const timeoutMs = opts.timeoutMs ?? 60_000;

  if (opts.mode === 'docker') {
    if (!isDockerAvailable()) {
      return {
        ok: false,
        output: 'Docker 沙箱不可用：宿主机未运行 Docker Daemon，无法在容器隔离模式下执行命令。',
        modeUsed: 'docker',
      };
    }

    const image = opts.dockerImage ?? process.env.FORGEFLOW_SANDBOX_IMAGE ?? 'node:22-alpine';
    const args = buildHardenedDockerRunArgs({
      cwd: opts.cwd,
      command: opts.command,
      image,
      env: opts.env,
      allowNetwork: process.env.FORGEFLOW_DOCKER_ALLOW_NETWORK === 'true',
    });

    const res = await runSpawnedCommand({
      bin: 'docker',
      args,
      timeoutMs,
      signal: opts.signal,
      onLog: opts.onLog,
    });
    return { ...res, modeUsed: 'docker' };
  }

  const res = await runSpawnedCommand({
    bin: 'sh',
    args: ['-lc', opts.command],
    cwd: opts.cwd,
    env: buildSafeSubprocessEnv(opts.env),
    timeoutMs,
    signal: opts.signal,
    onLog: opts.onLog,
  });
  return { ...res, modeUsed: 'host' };
}
