import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GitCommitSummary } from './types.js';
import { ensureWorkspaceGitignore, redactSecrets } from './security.js';

function runGit(cwd: string, args: string[], timeoutMs = 30_000): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function validateRepoUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean) return '';
  if (clean.startsWith('-') || /[\r\n\0]/.test(clean)) {
    throw new Error('Git 仓库地址格式不合法');
  }
  const allowed =
    /^https?:\/\/[^\s]+$/i.test(clean) ||
    /^ssh:\/\/[^\s]+$/i.test(clean) ||
    /^git@[\w.-]+:[\w./-]+(?:\.git)?$/i.test(clean) ||
    /^file:\/\/\/[^\s]+$/i.test(clean);
  if (!allowed) {
    throw new Error('Git 仓库地址仅支持 https://、ssh://、git@host:org/repo 或本地 file:/// 协议');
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
  execFileSync('git', ['clone', '--depth', '20', '--', safeUrl, workspacePath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runGit(workspacePath, ['config', 'user.name', 'ForgeFlow Pipeline']);
  runGit(workspacePath, ['config', 'user.email', 'pipeline@forgeflow.local']);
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

export function getWorkingDiff(workspacePath: string): string {
  try {
    ensureGitRepo(workspacePath);
    const diff = runGit(workspacePath, ['diff', '--no-color', '--', '.', ':(exclude).pipeline']);
    if (diff) return diff;
    return runGit(workspacePath, ['diff', '--cached', '--no-color', '--', '.', ':(exclude).pipeline']);
  } catch {
    return '';
  }
}

export function restoreFilesFromHead(workspacePath: string, relativeFiles: string[]): void {
  if (relativeFiles.length === 0) return;
  try {
    ensureGitRepo(workspacePath);
    runGit(workspacePath, ['checkout', 'HEAD', '--', ...relativeFiles]);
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

export function listReleaseTags(workspacePath: string): string[] {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) return [];
  try {
    const raw = runGit(workspacePath, ['tag', '--list', 'release/*', '--sort=-creatordate']);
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
