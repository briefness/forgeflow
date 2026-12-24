import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitCommitSummary } from './types.js';
import {
  buildSafeSubprocessEnv, ensureWorkspaceGitignore, isStrictExternalUrlPolicy,
  redactSecrets, safeExternalFetch, validateExternalHttpUrl,
} from './security.js';

const execFileAsync = promisify(execFile);
const SAFE_GIT_ARGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] as const;
const gitEnv = () => buildSafeSubprocessEnv({ GIT_TERMINAL_PROMPT: '0' });
const runGit = (cwd: string, args: string[], timeout = 30_000) =>
  execFileSync('git', [...SAFE_GIT_ARGS, ...args], { cwd, encoding: 'utf8', timeout, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const runGitAsync = async (cwd: string, args: string[], timeout = 30_000) =>
  (await execFileAsync('git', [...SAFE_GIT_ARGS, ...args], { cwd, encoding: 'utf8', timeout, env: gitEnv() })).stdout.trim();

export function validateRepoUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean) return '';
  if (clean.startsWith('-') || /[\r\n\0]/.test(clean)) throw new Error('Git 仓库地址格式不合法');
  if (/^file:\/\/\//i.test(clean)) {
    if (isStrictExternalUrlPolicy()) throw new Error('SECURITY_BLOCKED: 生产严格模式下禁止使用本地 file:/// 仓库协议（如需内网放行请设置 FORGEFLOW_ALLOW_PRIVATE_URLS=true）');
    return clean;
  }
  if (/^https?:\/\//i.test(clean)) return validateExternalHttpUrl(clean, 'Git 仓库地址');
  if (!/^ssh:\/\/[^\s]+$/i.test(clean) && !/^git@[\w.-]+:[\w./-]+(?:\.git)?$/i.test(clean)) {
    throw new Error('Git 仓库地址仅支持 https://、ssh://、git@host:org/repo 或本地开发下的 file:/// 协议');
  }
  return clean;
}

export function ensureGitRepo(ws: string): void {
  fs.mkdirSync(ws, { recursive: true });
  ensureWorkspaceGitignore(ws);
  if (!fs.existsSync(path.join(ws, '.git'))) {
    runGit(ws, ['init', '-b', 'main']);
    runGit(ws, ['config', 'user.name', 'ForgeFlow Pipeline']);
    runGit(ws, ['config', 'user.email', 'pipeline@forgeflow.local']);
  }
}

export async function ensureGitRepoAsync(ws: string): Promise<void> {
  await fs.promises.mkdir(ws, { recursive: true });
  ensureWorkspaceGitignore(ws);
  if (!fs.existsSync(path.join(ws, '.git'))) {
    await runGitAsync(ws, ['init', '-b', 'main']);
    await runGitAsync(ws, ['config', 'user.name', 'ForgeFlow Pipeline']);
    await runGitAsync(ws, ['config', 'user.email', 'pipeline@forgeflow.local']);
  }
}

export function cloneRepository(repoUrl: string, ws: string): void {
  const safeUrl = validateRepoUrl(repoUrl);
  if (!safeUrl || fs.existsSync(path.join(ws, '.git'))) return;
  fs.mkdirSync(path.dirname(ws), { recursive: true });
  execFileSync('git', [...SAFE_GIT_ARGS, 'clone', '--depth', '20', '--', safeUrl, ws], { encoding: 'utf8', timeout: 60_000, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  runGit(ws, ['config', 'user.name', 'ForgeFlow Pipeline']);
  runGit(ws, ['config', 'user.email', 'pipeline@forgeflow.local']);
  ensureWorkspaceGitignore(ws);
}

export async function cloneRepositoryAsync(repoUrl: string, ws: string): Promise<void> {
  const safeUrl = validateRepoUrl(repoUrl);
  if (!safeUrl || fs.existsSync(path.join(ws, '.git'))) return;
  await fs.promises.mkdir(path.dirname(ws), { recursive: true });
  await execFileAsync('git', [...SAFE_GIT_ARGS, 'clone', '--depth', '20', '--', safeUrl, ws], { encoding: 'utf8', timeout: 60_000, env: gitEnv() });
  await runGitAsync(ws, ['config', 'user.name', 'ForgeFlow Pipeline']);
  await runGitAsync(ws, ['config', 'user.email', 'pipeline@forgeflow.local']);
  ensureWorkspaceGitignore(ws);
}

export function pushReleaseToRemote(ws: string, repoUrl: string, tagName: string): { pushed: boolean; detail: string } {
  try {
    const safeUrl = validateRepoUrl(repoUrl);
    if (!safeUrl) return { pushed: false, detail: '未配置远程仓库地址' };
    ensureGitRepo(ws);
    const remotes = runGit(ws, ['remote']).split('\n').filter(Boolean);
    runGit(ws, ['remote', remotes.includes('origin') ? 'set-url' : 'add', 'origin', safeUrl]);
    const branch = runGit(ws, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
    runGit(ws, ['push', 'origin', `HEAD:${branch}`], 45_000);
    runGit(ws, ['push', 'origin', tagName], 45_000);
    return { pushed: true, detail: `已推送分支 ${branch} 与 Release Tag ${tagName} 至远程仓库` };
  } catch (err) {
    return { pushed: false, detail: `远程推送跳过或鉴权未配置：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 220)}` };
  }
}

export async function pushReleaseToRemoteAsync(ws: string, repoUrl: string, tagName: string): Promise<{ pushed: boolean; detail: string }> {
  try {
    const safeUrl = validateRepoUrl(repoUrl);
    if (!safeUrl) return { pushed: false, detail: '未配置远程仓库地址' };
    await ensureGitRepoAsync(ws);
    const remotes = (await runGitAsync(ws, ['remote'])).split('\n').filter(Boolean);
    await runGitAsync(ws, ['remote', remotes.includes('origin') ? 'set-url' : 'add', 'origin', safeUrl]);
    const branch = (await runGitAsync(ws, ['rev-parse', '--abbrev-ref', 'HEAD'])) || 'main';
    await runGitAsync(ws, ['push', 'origin', `HEAD:${branch}`], 45_000);
    await runGitAsync(ws, ['push', 'origin', tagName], 45_000);
    return { pushed: true, detail: `已推送分支 ${branch} 与 Release Tag ${tagName} 至远程仓库` };
  } catch (err) {
    return { pushed: false, detail: `远程推送跳过或鉴权未配置：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 220)}` };
  }
}

export function commitAll(ws: string, message: string): string | null {
  ensureGitRepo(ws);
  runGit(ws, ['add', '-A']);
  if (!runGit(ws, ['status', '--porcelain'])) { try { return runGit(ws, ['rev-parse', 'HEAD']); } catch { return null; } }
  runGit(ws, ['commit', '-m', message]);
  return runGit(ws, ['rev-parse', 'HEAD']);
}

export async function commitAllAsync(ws: string, message: string): Promise<string | null> {
  await ensureGitRepoAsync(ws);
  await runGitAsync(ws, ['add', '-A']);
  if (!(await runGitAsync(ws, ['status', '--porcelain']))) { try { return await runGitAsync(ws, ['rev-parse', 'HEAD']); } catch { return null; } }
  await runGitAsync(ws, ['commit', '-m', message]);
  return runGitAsync(ws, ['rev-parse', 'HEAD']);
}

function formatUntrackedDiff(ws: string, relPaths: string[]): string {
  const chunks: string[] = [];
  for (const rawRel of relPaths) {
    const rel = rawRel.trim().replace(/\\/g, '/');
    if (!rel || rel.startsWith('.pipeline/')) continue;
    try {
      const abs = path.join(ws, rel), st = fs.statSync(abs);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue;
      const lines = buf.toString('utf8').split('\n');
      if (lines.at(-1) === '') lines.pop();
      chunks.push([`diff --git a/${rel} b/${rel}`, 'new file mode 100644', '--- /dev/null', `+++ b/${rel}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n'));
    } catch { /* ignore */ }
  }
  return chunks.join('\n');
}

export function getWorkingDiff(ws: string): string {
  try {
    ensureGitRepo(ws);
    const diff = runGit(ws, ['diff', '--no-color', '--', '.', ':(exclude).pipeline']) || runGit(ws, ['diff', '--cached', '--no-color', '--', '.', ':(exclude).pipeline']);
    const untracked = runGit(ws, ['ls-files', '--others', '--exclude-standard', '--', '.', ':(exclude).pipeline']);
    return [diff, untracked ? formatUntrackedDiff(ws, untracked.split('\n')) : ''].filter(Boolean).join('\n');
  } catch { return ''; }
}

export async function getWorkingDiffAsync(ws: string): Promise<string> {
  try {
    await ensureGitRepoAsync(ws);
    const diff = (await runGitAsync(ws, ['diff', '--no-color', '--', '.', ':(exclude).pipeline'])) || (await runGitAsync(ws, ['diff', '--cached', '--no-color', '--', '.', ':(exclude).pipeline']));
    const untracked = await runGitAsync(ws, ['ls-files', '--others', '--exclude-standard', '--', '.', ':(exclude).pipeline']);
    return [diff, untracked ? formatUntrackedDiff(ws, untracked.split('\n')) : ''].filter(Boolean).join('\n');
  } catch { return ''; }
}

export function restoreFilesFromHead(ws: string, files: string[]): void {
  if (!files.length) return;
  try { ensureGitRepo(ws); runGit(ws, ['checkout', 'HEAD', '--', ...files]); if (files.includes('.')) runGit(ws, ['clean', '-fd', '--', '.', ':(exclude).pipeline']); } catch { /* ignore */ }
}

export async function restoreFilesFromHeadAsync(ws: string, files: string[]): Promise<void> {
  if (!files.length) return;
  try { await ensureGitRepoAsync(ws); await runGitAsync(ws, ['checkout', 'HEAD', '--', ...files]); if (files.includes('.')) await runGitAsync(ws, ['clean', '-fd', '--', '.', ':(exclude).pipeline']); } catch { /* ignore */ }
}

export const createReleaseTag = (ws: string, tag: string): string | null => { try { ensureGitRepo(ws); runGit(ws, ['tag', '-f', tag]); return tag; } catch { return null; } };
export const createReleaseTagAsync = async (ws: string, tag: string): Promise<string | null> => { try { await ensureGitRepoAsync(ws); await runGitAsync(ws, ['tag', '-f', tag]); return tag; } catch { return null; } };
export const deleteReleaseTagAsync = async (ws: string, tag: string): Promise<boolean> => { try { if (!tag || tag.startsWith('-') || !fs.existsSync(path.join(ws, '.git'))) return false; await runGitAsync(ws, ['tag', '-d', tag]); return true; } catch { return false; } };
export const listReleaseTags = (ws: string): string[] => fs.existsSync(path.join(ws, '.git')) ? (() => { try { return runGit(ws, ['tag', '--list', 'release/*', '--sort=-creatordate']).split('\n').filter(Boolean); } catch { return []; } })() : [];
export const listReleaseTagsAsync = async (ws: string): Promise<string[]> => fs.existsSync(path.join(ws, '.git')) ? (await runGitAsync(ws, ['tag', '--list', 'release/*', '--sort=-creatordate']).catch(() => '')).split('\n').filter(Boolean) : [];
export const rollbackToTag = (ws: string, tag: string): boolean => { try { ensureGitRepo(ws); runGit(ws, ['checkout', tag, '--', '.', ':(exclude).pipeline']); return true; } catch { return false; } };
export const rollbackToTagAsync = async (ws: string, tag: string): Promise<boolean> => { try { await ensureGitRepoAsync(ws); await runGitAsync(ws, ['checkout', tag, '--', '.', ':(exclude).pipeline']); return true; } catch { return false; } };
export const getHeadCommitSha = (ws: string): string | null => fs.existsSync(path.join(ws, '.git')) ? (() => { try { return runGit(ws, ['rev-parse', 'HEAD']) || null; } catch { return null; } })() : null;

export function getGitLog(ws: string, limit = 30): GitCommitSummary[] {
  if (!fs.existsSync(path.join(ws, '.git'))) return [];
  try {
    const raw = runGit(ws, ['log', `-n${limit}`, '--pretty=format:%H%x1f%h%x1f%s%x1f%aI%x1f%an']);
    return raw ? raw.split('\n').map((l) => { const [sha = '', shortSha = '', message = '', date = '', author = ''] = l.split('\x1f'); return { sha, shortSha, message, date, author }; }) : [];
  } catch { return []; }
}

export function parseGitHubRepoSlug(repoUrl: string): { owner: string; repo: string } | null {
  const m = repoUrl.trim().match(/^(?:https?:\/\/[^/]+\/|git@[^:]+:)([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  return m?.[1] && m[2] ? { owner: m[1], repo: m[2] } : null;
}

export function createIsolatedWorktree(baseRepoPath: string, branchName: string, worktreePath: string): { branchName: string; worktreePath: string } {
  ensureGitRepo(baseRepoPath);
  const safeBranch = branchName.replace(/[^a-zA-Z0-9/_-]/g, '-').slice(0, 80);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  if (fs.existsSync(worktreePath)) removeIsolatedWorktree(baseRepoPath, worktreePath);
  runGit(baseRepoPath, ['worktree', 'add', '-B', safeBranch, worktreePath, 'HEAD']);
  runGit(worktreePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
  runGit(worktreePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
  return { branchName: safeBranch, worktreePath };
}

export function removeIsolatedWorktree(baseRepoPath: string, worktreePath: string): void {
  try { runGit(baseRepoPath, ['worktree', 'remove', '--force', worktreePath]); } catch {
    fs.rmSync(worktreePath, { recursive: true, force: true });
    try { runGit(baseRepoPath, ['worktree', 'prune']); } catch { /* ignore */ }
  }
}

export async function pushBranchAndCreatePr(p: {
  workspacePath: string; repoUrl: string; branchName: string; baseBranch?: string;
  title: string; body: string; githubToken?: string | null; githubApiBaseUrl?: string;
}): Promise<{ pushed: boolean; prUrl: string | null; branchName: string; detail: string }> {
  const safeBranch = p.branchName.replace(/[^a-zA-Z0-9/_-]/g, '-').slice(0, 80);
  try {
    const safeUrl = validateRepoUrl(p.repoUrl);
    if (!safeUrl) return { pushed: false, prUrl: null, branchName: safeBranch, detail: '未配置远程仓库地址' };
    await ensureGitRepoAsync(p.workspacePath);
    const remotes = (await runGitAsync(p.workspacePath, ['remote'])).split('\n').filter(Boolean);
    await runGitAsync(p.workspacePath, ['remote', remotes.includes('origin') ? 'set-url' : 'add', 'origin', safeUrl]);
    await runGitAsync(p.workspacePath, ['push', '-u', 'origin', `HEAD:refs/heads/${safeBranch}`], 45_000);

    const slug = parseGitHubRepoSlug(safeUrl);
    const token = p.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim() || '';
    const apiBase = (p.githubApiBaseUrl || process.env.FORGEFLOW_GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
    if (slug && token) {
      const res = await safeExternalFetch(`${apiBase}/repos/${slug.owner}/${slug.repo}/pulls`, {
        method: 'POST',
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'ForgeFlow-SDLC' },
        body: JSON.stringify({ title: p.title.slice(0, 180), head: safeBranch, base: p.baseBranch || 'main', body: p.body.slice(0, 30_000) }),
        signal: AbortSignal.timeout(15_000),
      }, 'GitHub API URL');
      if (res.ok) {
        const json = (await res.json()) as { html_url?: string };
        return { pushed: true, prUrl: json.html_url ?? null, branchName: safeBranch, detail: `已推送分支 ${safeBranch} 并自动创建 Pull Request${json.html_url ? ` (${json.html_url})` : ''}` };
      }
      return { pushed: true, prUrl: null, branchName: safeBranch, detail: `分支 ${safeBranch} 已推送，但创建 PR 返回 HTTP ${res.status}：${redactSecrets(await res.text()).slice(0, 180)}` };
    }
    return { pushed: true, prUrl: null, branchName: safeBranch, detail: `已推送隔离分支 ${safeBranch} 至远端（配置 GITHUB_TOKEN 后可自动在 GitHub 创建 PR）` };
  } catch (err) {
    return { pushed: false, prUrl: null, branchName: safeBranch, detail: `PR 分支推送跳过或鉴权未配置：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 220)}` };
  }
}

export interface TestLockManifest { lockedAt: string; algorithm: 'sha256'; files: Record<string, string>; }

export function computeTestLock(ws: string, relativeFiles: string[]): TestLockManifest {
  const files: Record<string, string> = {};
  const root = path.resolve(ws);
  for (const rawRel of relativeFiles) {
    if (typeof rawRel !== 'string') continue;
    const rel = rawRel.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel) continue;
    const abs = path.resolve(root, rel);
    if (abs === root || !abs.startsWith(root + path.sep)) throw new Error(`Invalid locked test file path: ${rel}`);
    if (!fs.existsSync(abs)) throw new Error(`Locked test file missing: ${rel}`);
    files[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  }
  return { lockedAt: new Date().toISOString(), algorithm: 'sha256', files };
}

export function verifyTestLock(ws: string, manifest: TestLockManifest): { valid: boolean; tamperedFiles: string[] } {
  const tampered: string[] = [];
  for (const [rel, expected] of Object.entries(manifest.files)) {
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) tampered.push(`${rel} (deleted)`);
    else if (crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') !== expected) tampered.push(rel);
  }
  return { valid: tampered.length === 0, tamperedFiles: tampered };
}
