import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitCommitSummary } from './types.js';
import {
  buildSafeSubprocessEnv,
  ensureWorkspaceGitignore,
  isStrictExternalUrlPolicy,
  redactSecrets,
  safeExternalFetch,
  validateExternalHttpUrl,
} from './security.js';

const execFileAsync = promisify(execFile);

// Disable repository-local hooks & fsmonitor so untrusted workspace .git/hooks or .git/config
// can NEVER execute code on the ForgeFlow host when committing, diffing, or checking out.
const SAFE_GIT_ARGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] as const;

function buildGitEnv(): NodeJS.ProcessEnv {
  return buildSafeSubprocessEnv({ GIT_TERMINAL_PROMPT: '0' });
}

function runGit(cwd: string, args: string[], timeoutMs = 30_000): string {
  return execFileSync('git', [...SAFE_GIT_ARGS, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: buildGitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function runGitAsync(cwd: string, args: string[], timeoutMs = 30_000): Promise<string> {
  const { stdout } = await execFileAsync('git', [...SAFE_GIT_ARGS, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: buildGitEnv(),
  });
  return stdout.trim();
}

export function validateRepoUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean) return '';
  if (clean.startsWith('-') || /[\r\n\0]/.test(clean)) {
    throw new Error('Git 仓库地址格式不合法');
  }
  if (/^file:\/\/\//i.test(clean)) {
    if (isStrictExternalUrlPolicy()) {
      throw new Error(
        'SECURITY_BLOCKED: 生产严格模式下禁止使用本地 file:/// 仓库协议（如需内网放行请设置 FORGEFLOW_ALLOW_PRIVATE_URLS=true）'
      );
    }
    return clean;
  }
  if (/^https?:\/\//i.test(clean)) {
    return validateExternalHttpUrl(clean, 'Git 仓库地址');
  }
  const allowedSsh =
    /^ssh:\/\/[^\s]+$/i.test(clean) || /^git@[\w.-]+:[\w./-]+(?:\.git)?$/i.test(clean);
  if (!allowedSsh) {
    throw new Error('Git 仓库地址仅支持 https://、ssh://、git@host:org/repo 或本地开发下的 file:/// 协议');
  }
  return clean;
}

export function cloneRepository(repoUrl: string, workspacePath: string): void {
  const safeUrl = validateRepoUrl(repoUrl);
  if (!safeUrl) return;
  if (fs.existsSync(path.join(workspacePath, '.git'))) {
    return;
  }
  fs.mkdirSync(path.dirname(workspacePath), { recursive: true });
  execFileSync('git', [...SAFE_GIT_ARGS, 'clone', '--depth', '20', '--', safeUrl, workspacePath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: buildGitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runGit(workspacePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
  runGit(workspacePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
  ensureWorkspaceGitignore(workspacePath);
}

export async function cloneRepositoryAsync(repoUrl: string, workspacePath: string): Promise<void> {
  const safeUrl = validateRepoUrl(repoUrl);
  if (!safeUrl) return;
  if (fs.existsSync(path.join(workspacePath, '.git'))) {
    return;
  }
  await fs.promises.mkdir(path.dirname(workspacePath), { recursive: true });
  await execFileAsync(
    'git',
    [...SAFE_GIT_ARGS, 'clone', '--depth', '20', '--', safeUrl, workspacePath],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: buildGitEnv(),
    }
  );
  await runGitAsync(workspacePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
  await runGitAsync(workspacePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
  ensureWorkspaceGitignore(workspacePath);
}

export function pushReleaseToRemote(
  workspacePath: string,
  repoUrl: string,
  tagName: string
): { pushed: boolean; detail: string } {
  try {
    const safeUrl = validateRepoUrl(repoUrl);
    if (!safeUrl) return { pushed: false, detail: '未配置远程仓库地址' };
    ensureGitRepo(workspacePath);
    const remotes = runGit(workspacePath, ['remote']).split('\n').filter(Boolean);
    if (remotes.includes('origin')) {
      runGit(workspacePath, ['remote', 'set-url', 'origin', safeUrl]);
    } else {
      runGit(workspacePath, ['remote', 'add', 'origin', safeUrl]);
    }
    const branch = runGit(workspacePath, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
    runGit(workspacePath, ['push', 'origin', `HEAD:${branch}`], 45_000);
    runGit(workspacePath, ['push', 'origin', tagName], 45_000);
    return { pushed: true, detail: `已推送分支 ${branch} 与 Release Tag ${tagName} 至远程仓库` };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    return { pushed: false, detail: `远程推送跳过或鉴权未配置：${msg.slice(0, 220)}` };
  }
}

export async function pushReleaseToRemoteAsync(
  workspacePath: string,
  repoUrl: string,
  tagName: string
): Promise<{ pushed: boolean; detail: string }> {
  try {
    const safeUrl = validateRepoUrl(repoUrl);
    if (!safeUrl) return { pushed: false, detail: '未配置远程仓库地址' };
    await ensureGitRepoAsync(workspacePath);
    const remotes = (await runGitAsync(workspacePath, ['remote'])).split('\n').filter(Boolean);
    if (remotes.includes('origin')) {
      await runGitAsync(workspacePath, ['remote', 'set-url', 'origin', safeUrl]);
    } else {
      await runGitAsync(workspacePath, ['remote', 'add', 'origin', safeUrl]);
    }
    const branch = (await runGitAsync(workspacePath, ['rev-parse', '--abbrev-ref', 'HEAD'])) || 'main';
    await runGitAsync(workspacePath, ['push', 'origin', `HEAD:${branch}`], 45_000);
    await runGitAsync(workspacePath, ['push', 'origin', tagName], 45_000);
    return { pushed: true, detail: `已推送分支 ${branch} 与 Release Tag ${tagName} 至远程仓库` };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    return { pushed: false, detail: `远程推送跳过或鉴权未配置：${msg.slice(0, 220)}` };
  }
}

export function ensureGitRepo(workspacePath: string): void {
  fs.mkdirSync(workspacePath, { recursive: true });
  ensureWorkspaceGitignore(workspacePath);
  const gitDir = path.join(workspacePath, '.git');
  if (!fs.existsSync(gitDir)) {
    runGit(workspacePath, ['init', '-b', 'main']);
    runGit(workspacePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
    runGit(workspacePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
  }
}

export async function ensureGitRepoAsync(workspacePath: string): Promise<void> {
  await fs.promises.mkdir(workspacePath, { recursive: true });
  ensureWorkspaceGitignore(workspacePath);
  const gitDir = path.join(workspacePath, '.git');
  if (!fs.existsSync(gitDir)) {
    await runGitAsync(workspacePath, ['init', '-b', 'main']);
    await runGitAsync(workspacePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
    await runGitAsync(workspacePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
  }
}

export function commitAll(workspacePath: string, message: string): string | null {
  ensureGitRepo(workspacePath);
  runGit(workspacePath, ['add', '-A']);
  const status = runGit(workspacePath, ['status', '--porcelain']);
  if (!status) {
    try {
      return runGit(workspacePath, ['rev-parse', 'HEAD']);
    } catch {
      return null;
    }
  }
  runGit(workspacePath, ['commit', '-m', message]);
  return runGit(workspacePath, ['rev-parse', 'HEAD']);
}

export async function commitAllAsync(workspacePath: string, message: string): Promise<string | null> {
  await ensureGitRepoAsync(workspacePath);
  await runGitAsync(workspacePath, ['add', '-A']);
  const status = await runGitAsync(workspacePath, ['status', '--porcelain']);
  if (!status) {
    try {
      return await runGitAsync(workspacePath, ['rev-parse', 'HEAD']);
    } catch {
      return null;
    }
  }
  await runGitAsync(workspacePath, ['commit', '-m', message]);
  return runGitAsync(workspacePath, ['rev-parse', 'HEAD']);
}

function formatUntrackedFilesAsUnifiedDiff(
  workspacePath: string,
  untrackedRelPaths: string[]
): string {
  const chunks: string[] = [];
  for (const rel of untrackedRelPaths) {
    const cleanRel = rel.trim().replace(/\\/g, '/');
    if (!cleanRel || cleanRel.startsWith('.pipeline/')) continue;
    const abs = path.join(workspacePath, cleanRel);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 256 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue;
      const lines = buf.toString('utf8').split('\n');
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
      }
      chunks.push(
        [
          `diff --git a/${cleanRel} b/${cleanRel}`,
          'new file mode 100644',
          '--- /dev/null',
          `+++ b/${cleanRel}`,
          `@@ -0,0 +1,${lines.length} @@`,
          ...lines.map((l) => `+${l}`),
        ].join('\n')
      );
    } catch {
      // Ignore transient unreadable untracked file
    }
  }
  return chunks.join('\n');
}

export function getWorkingDiff(workspacePath: string): string {
  try {
    ensureGitRepo(workspacePath);
    let diff = runGit(workspacePath, ['diff', '--no-color', '--', '.', ':(exclude).pipeline']);
    if (!diff) {
      diff = runGit(workspacePath, ['diff', '--cached', '--no-color', '--', '.', ':(exclude).pipeline']);
    }
    const untrackedRaw = runGit(workspacePath, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      '.',
      ':(exclude).pipeline',
    ]);
    const untrackedDiff = untrackedRaw
      ? formatUntrackedFilesAsUnifiedDiff(workspacePath, untrackedRaw.split('\n'))
      : '';
    return [diff, untrackedDiff].filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

export async function getWorkingDiffAsync(workspacePath: string): Promise<string> {
  try {
    await ensureGitRepoAsync(workspacePath);
    let diff = await runGitAsync(workspacePath, [
      'diff',
      '--no-color',
      '--',
      '.',
      ':(exclude).pipeline',
    ]);
    if (!diff) {
      diff = await runGitAsync(workspacePath, [
        'diff',
        '--cached',
        '--no-color',
        '--',
        '.',
        ':(exclude).pipeline',
      ]);
    }
    const untrackedRaw = await runGitAsync(workspacePath, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      '.',
      ':(exclude).pipeline',
    ]);
    const untrackedDiff = untrackedRaw
      ? formatUntrackedFilesAsUnifiedDiff(workspacePath, untrackedRaw.split('\n'))
      : '';
    return [diff, untrackedDiff].filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

export function restoreFilesFromHead(workspacePath: string, relativeFiles: string[]): void {
  if (relativeFiles.length === 0) return;
  try {
    ensureGitRepo(workspacePath);
    runGit(workspacePath, ['checkout', 'HEAD', '--', ...relativeFiles]);
    if (relativeFiles.includes('.')) {
      runGit(workspacePath, ['clean', '-fd', '--', '.', ':(exclude).pipeline']);
    }
  } catch {
    // Ignore if HEAD does not exist yet
  }
}

export async function restoreFilesFromHeadAsync(
  workspacePath: string,
  relativeFiles: string[]
): Promise<void> {
  if (relativeFiles.length === 0) return;
  try {
    await ensureGitRepoAsync(workspacePath);
    await runGitAsync(workspacePath, ['checkout', 'HEAD', '--', ...relativeFiles]);
    if (relativeFiles.includes('.')) {
      await runGitAsync(workspacePath, ['clean', '-fd', '--', '.', ':(exclude).pipeline']);
    }
  } catch {
    // Ignore if HEAD does not exist yet
  }
}

export function createReleaseTag(workspacePath: string, tagName: string): string | null {
  try {
    ensureGitRepo(workspacePath);
    runGit(workspacePath, ['tag', '-f', tagName]);
    return tagName;
  } catch {
    return null;
  }
}

export async function createReleaseTagAsync(
  workspacePath: string,
  tagName: string
): Promise<string | null> {
  try {
    await ensureGitRepoAsync(workspacePath);
    await runGitAsync(workspacePath, ['tag', '-f', tagName]);
    return tagName;
  } catch {
    return null;
  }
}

export function listReleaseTags(workspacePath: string): string[] {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) return [];
  try {
    const raw = runGit(workspacePath, ['tag', '--list', 'release/*', '--sort=-creatordate']);
    return raw ? raw.split('\n').filter(Boolean) : [];
  } catch {
    return [];
  }
}

export async function listReleaseTagsAsync(workspacePath: string): Promise<string[]> {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) return [];
  try {
    const raw = await runGitAsync(workspacePath, [
      'tag',
      '--list',
      'release/*',
      '--sort=-creatordate',
    ]);
    return raw ? raw.split('\n').filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function rollbackToTag(workspacePath: string, tagName: string): boolean {
  try {
    ensureGitRepo(workspacePath);
    runGit(workspacePath, ['checkout', tagName, '--', '.', ':(exclude).pipeline']);
    return true;
  } catch {
    return false;
  }
}

export async function rollbackToTagAsync(workspacePath: string, tagName: string): Promise<boolean> {
  try {
    await ensureGitRepoAsync(workspacePath);
    await runGitAsync(workspacePath, ['checkout', tagName, '--', '.', ':(exclude).pipeline']);
    return true;
  } catch {
    return false;
  }
}

export function getHeadCommitSha(workspacePath: string): string | null {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) return null;
  try {
    return runGit(workspacePath, ['rev-parse', 'HEAD']) || null;
  } catch {
    return null;
  }
}

export function getGitLog(workspacePath: string, limit = 30): GitCommitSummary[] {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) {
    return [];
  }
  try {
    const raw = runGit(workspacePath, [
      'log',
      `-n${limit}`,
      '--pretty=format:%H%x1f%h%x1f%s%x1f%aI%x1f%an',
    ]);
    if (!raw) return [];
    return raw.split('\n').map((line) => {
      const [sha = '', shortSha = '', message = '', date = '', author = ''] = line.split('\x1f');
      return { sha, shortSha, message, date, author };
    });
  } catch {
    return [];
  }
}

export function parseGitHubRepoSlug(repoUrl: string): { owner: string; repo: string } | null {
  const clean = repoUrl.trim();
  const httpsMatch = clean.match(/^https?:\/\/[^/]+\/([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (httpsMatch?.[1] && httpsMatch[2]) {
    return { owner: httpsMatch[1], repo: httpsMatch[2] };
  }
  const sshMatch = clean.match(/^git@[^:]+:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (sshMatch?.[1] && sshMatch[2]) {
    return { owner: sshMatch[1], repo: sshMatch[2] };
  }
  return null;
}

/**
 * Provisions an isolated git worktree on a dedicated branch (OpenHands / OpenCode pattern)
 * so concurrent iterations or urgent hotfixes never pollute the shared `main` checkout.
 */
export function createIsolatedWorktree(
  baseRepoPath: string,
  branchName: string,
  worktreePath: string
): { branchName: string; worktreePath: string } {
  ensureGitRepo(baseRepoPath);
  const safeBranch = branchName.replace(/[^a-zA-Z0-9/_-]/g, '-').slice(0, 80);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  if (fs.existsSync(worktreePath)) {
    removeIsolatedWorktree(baseRepoPath, worktreePath);
  }
  runGit(baseRepoPath, ['worktree', 'add', '-B', safeBranch, worktreePath, 'HEAD']);
  runGit(worktreePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
  runGit(worktreePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
  return { branchName: safeBranch, worktreePath };
}

export function removeIsolatedWorktree(baseRepoPath: string, worktreePath: string): void {
  try {
    runGit(baseRepoPath, ['worktree', 'remove', '--force', worktreePath]);
  } catch {
    fs.rmSync(worktreePath, { recursive: true, force: true });
    try {
      runGit(baseRepoPath, ['worktree', 'prune']);
    } catch {
      // ignore prune error
    }
  }
}

/**
 * Pushes the current HEAD to a dedicated feature/hotfix branch (respecting protected `main`)
 * and opens a GitHub Pull Request via the GitHub REST API when GITHUB_TOKEN is available.
 */
export async function pushBranchAndCreatePr(params: {
  workspacePath: string;
  repoUrl: string;
  branchName: string;
  baseBranch?: string;
  title: string;
  body: string;
  githubToken?: string | null;
  githubApiBaseUrl?: string;
}): Promise<{ pushed: boolean; prUrl: string | null; branchName: string; detail: string }> {
  const safeBranch = params.branchName.replace(/[^a-zA-Z0-9/_-]/g, '-').slice(0, 80);
  try {
    const safeUrl = validateRepoUrl(params.repoUrl);
    if (!safeUrl) {
      return { pushed: false, prUrl: null, branchName: safeBranch, detail: '未配置远程仓库地址' };
    }
    await ensureGitRepoAsync(params.workspacePath);
    const remotes = (await runGitAsync(params.workspacePath, ['remote'])).split('\n').filter(Boolean);
    if (remotes.includes('origin')) {
      await runGitAsync(params.workspacePath, ['remote', 'set-url', 'origin', safeUrl]);
    } else {
      await runGitAsync(params.workspacePath, ['remote', 'add', 'origin', safeUrl]);
    }
    await runGitAsync(
      params.workspacePath,
      ['push', '-u', 'origin', `HEAD:refs/heads/${safeBranch}`],
      45_000
    );

    const slug = parseGitHubRepoSlug(safeUrl);
    const token = params.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim() || '';
    const apiBase = (
      params.githubApiBaseUrl ||
      process.env.FORGEFLOW_GITHUB_API_URL ||
      'https://api.github.com'
    ).replace(/\/$/, '');

    if (slug && token) {
      const res = await safeExternalFetch(
        `${apiBase}/repos/${slug.owner}/${slug.repo}/pulls`,
        {
          method: 'POST',
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'user-agent': 'ForgeFlow-SDLC',
          },
          body: JSON.stringify({
            title: params.title.slice(0, 180),
            head: safeBranch,
            base: params.baseBranch || 'main',
            body: params.body.slice(0, 30_000),
          }),
          signal: AbortSignal.timeout(15_000),
        },
        'GitHub API URL'
      );
      if (res.ok) {
        const json = (await res.json()) as { html_url?: string };
        return {
          pushed: true,
          prUrl: json.html_url ?? null,
          branchName: safeBranch,
          detail: `已推送分支 ${safeBranch} 并自动创建 Pull Request${json.html_url ? ` (${json.html_url})` : ''}`,
        };
      }
      const errText = redactSecrets(await res.text()).slice(0, 180);
      return {
        pushed: true,
        prUrl: null,
        branchName: safeBranch,
        detail: `分支 ${safeBranch} 已推送，但创建 PR 返回 HTTP ${res.status}：${errText}`,
      };
    }

    return {
      pushed: true,
      prUrl: null,
      branchName: safeBranch,
      detail: `已推送隔离分支 ${safeBranch} 至远端（配置 GITHUB_TOKEN 后可自动在 GitHub 创建 PR）`,
    };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    return {
      pushed: false,
      prUrl: null,
      branchName: safeBranch,
      detail: `PR 分支推送跳过或鉴权未配置：${msg.slice(0, 220)}`,
    };
  }
}

export interface TestLockManifest {
  lockedAt: string;
  algorithm: 'sha256';
  files: Record<string, string>;
}

export function computeTestLock(workspacePath: string, relativeFiles: string[]): TestLockManifest {
  const files: Record<string, string> = {};
  for (const rel of relativeFiles) {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Locked test file missing: ${rel}`);
    }
    const content = fs.readFileSync(abs);
    files[rel] = crypto.createHash('sha256').update(content).digest('hex');
  }
  return {
    lockedAt: new Date().toISOString(),
    algorithm: 'sha256',
    files,
  };
}

export function verifyTestLock(
  workspacePath: string,
  manifest: TestLockManifest
): { valid: boolean; tamperedFiles: string[] } {
  const tamperedFiles: string[] = [];
  for (const [rel, expectedHash] of Object.entries(manifest.files)) {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) {
      tamperedFiles.push(`${rel} (deleted)`);
      continue;
    }
    const actualHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(abs))
      .digest('hex');
    if (actualHash !== expectedHash) {
      tamperedFiles.push(rel);
    }
  }
  return {
    valid: tamperedFiles.length === 0,
    tamperedFiles,
  };
}
