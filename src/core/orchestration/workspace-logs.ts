import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getGitLog, getHeadCommitSha, listReleaseTags } from '../git.js';
import { redactSecrets } from '../security.js';
import type { LiveLogEntry, RunRecord, StageId, WorkspaceFileEntry } from '../types.js';
import { isAllowedScreenshotName } from './incident-parser.js';

const IGNORED_TREE_DIRS = new Set(['.git', 'node_modules', 'dist', 'data']);
const IGNORED_TREE_FILES = new Set(['.DS_Store', 'Thumbs.db', '.eslintcache', '.test-output.txt', '.env', '.env.local']);
const IGNORED_BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico',
  '.sqlite', '.sqlite-wal', '.sqlite-shm', '.db',
  '.woff', '.woff2', '.ttf', '.eot',
  '.zip', '.tar', '.gz',
]);
const IGNORED_PIPELINE_FILES = new Set(['run-log.jsonl', 's4-progress.json', 'test-lock.json']);
const IGNORED_PIPELINE_SUFFIXES = ['-lock.json', '-trace.json', '-baseline.json'];

function isHiddenWorkspaceTreeEntry(relPosix: string, name: string): boolean {
  if (IGNORED_TREE_FILES.has(name)) return true;
  if (IGNORED_BINARY_EXTS.has(path.extname(name).toLowerCase())) return true;
  if (relPosix === '.pipeline/logs' || relPosix.startsWith('.pipeline/logs/')) return true;
  if (relPosix.startsWith('.pipeline/')) {
    const base = path.posix.basename(relPosix);
    if (IGNORED_PIPELINE_FILES.has(base)) return true;
    if (IGNORED_PIPELINE_SUFFIXES.some((suf) => base.endsWith(suf))) return true;
  }
  return false;
}
const MAX_LIVE_LOG_RUN_BUCKETS = 32;
const WORKSPACE_VIEW_CACHE_TTL_MS = 1500;

export interface CachedWorkspaceView {
  headSha: string | null;
  cachedAt: number;
  workspaceFiles: WorkspaceFileEntry[];
  gitCommits: ReturnType<typeof getGitLog>;
  releaseTags: string[];
}

export class WorkspaceLogStore {
  private readonly liveLogs = new Map<string, LiveLogEntry[]>();
  private readonly logWriteChains = new Map<string, Promise<void>>();
  private readonly workspaceViewCache = new Map<string, CachedWorkspaceView>();

  invalidateWorkspaceView(ws: string): void {
    this.workspaceViewCache.delete(path.resolve(ws));
  }

  getCachedWorkspaceView(ws: string): CachedWorkspaceView {
    const key = path.resolve(ws), now = Date.now(), existing = this.workspaceViewCache.get(key);
    if (existing && now - existing.cachedAt < WORKSPACE_VIEW_CACHE_TTL_MS) return existing;
    const headSha = getHeadCommitSha(ws);
    if (existing && headSha && existing.headSha === headSha && now - existing.cachedAt < 10_000) return existing;
    const sameHead = Boolean(existing && headSha && existing.headSha === headSha);
    const fresh: CachedWorkspaceView = {
      headSha, cachedAt: now, workspaceFiles: this.listWorkspaceFiles(ws),
      gitCommits: sameHead ? existing!.gitCommits : getGitLog(ws),
      releaseTags: sameHead ? existing!.releaseTags : listReleaseTags(ws),
    };
    this.workspaceViewCache.set(key, fresh);
    return fresh;
  }

  deleteRunLogs(runId: string): void {
    this.liveLogs.delete(runId);
  }

  pruneLiveLogsMemory(isActive: (runId: string) => boolean): void {
    while (this.liveLogs.size > MAX_LIVE_LOG_RUN_BUCKETS) {
      const victim = [...this.liveLogs.keys()].find((id) => !isActive(id));
      if (!victim) break;
      this.liveLogs.delete(victim);
    }
  }

  getRunLogFilePath(ws: string, runId: string): string {
    return path.join(ws, '.pipeline/logs', `${path.basename(runId).replace(/[^a-zA-Z0-9_-]/g, '')}.jsonl`);
  }

  private appendCoalescedEntry(bucket: LiveLogEntry[], entry: LiveLogEntry, maxEntries = 800): void {
    const prev = bucket.at(-1);
    const startsNewRound = /^\s*▶\s*任务目标：/.test(entry.text);
    if (
      prev
      && prev.stageId === entry.stageId
      && prev.source === entry.source
      && prev.stream === entry.stream
      && !(startsNewRound && /▶\s*任务目标：/.test(prev.text))
      && prev.text.length + entry.text.length <= 16_000
    ) {
      prev.text += entry.text;
    } else {
      bucket.push({ ...entry });
      if (bucket.length > maxEntries) bucket.splice(0, bucket.length - maxEntries);
    }
  }

  private ensureHydratedBucket(runId: string, workspacePath?: string | null): LiveLogEntry[] {
    const existing = this.liveLogs.get(runId);
    if (existing) return existing;
    const hydrated = workspacePath ? this.readPersistedLogs(workspacePath, runId, 800) : [];
    this.liveLogs.set(runId, hydrated);
    return hydrated;
  }

  readPersistedLogs(ws: string, runId: string, maxMergedEntries = 800): LiveLogEntry[] {
    const logPath = this.getRunLogFilePath(ws, runId);
    if (!fs.existsSync(logPath)) return [];
    try {
      const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
      const merged: LiveLogEntry[] = [];
      for (const l of lines) {
        try { this.appendCoalescedEntry(merged, JSON.parse(l) as LiveLogEntry, maxMergedEntries); } catch { /* skip */ }
      }
      return merged;
    } catch { return []; }
  }

  getRunLogs(runId: string, workspacePath: string | null): LiveLogEntry[] {
    if (this.liveLogs.has(runId)) return [...this.liveLogs.get(runId)!];
    return workspacePath ? [...this.ensureHydratedBucket(runId, workspacePath)] : [];
  }

  exportRunLogsText(runId: string, workspacePath: string): string {
    const persisted = this.readPersistedLogs(workspacePath, runId);
    const entries = persisted.length ? persisted : (this.liveLogs.get(runId) ?? []);
    if (!entries.length) return `# ForgeFlow Run Log (${runId}) — 暂无原始终端日志输出\n`;
    const merged: LiveLogEntry[] = [];
    for (const item of entries) {
      const prev = merged.at(-1);
      if (prev && prev.stageId === item.stageId && prev.source === item.source && prev.stream === item.stream) prev.text += item.text;
      else merged.push({ ...item });
    }
    return `${merged.map((e) => `=== [${e.timestamp}] [${e.stageId}] [${e.source}:${e.stream}] ===\n${e.text.replace(/\r?\n$/, '')}\n`).join('\n')}\n`;
  }

  enqueueAsyncFileAppend(runId: string, filePath: string, line: string, maxBytes = 2 * 1024 * 1024): void {
    const prev = this.logWriteChains.get(runId) ?? Promise.resolve();
    this.logWriteChains.set(runId, prev.then(async () => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      try { if ((await fs.promises.stat(filePath)).size >= maxBytes) return; } catch { /* new file */ }
      await fs.promises.appendFile(filePath, line, 'utf8');
    }).catch(() => {}));
  }

  async flushRunLogWrites(runId: string): Promise<void> {
    while (true) {
      const pending = this.logWriteChains.get(runId);
      if (!pending) return;
      await pending.catch(() => {});
      if (this.logWriteChains.get(runId) === pending) { this.logWriteChains.delete(runId); return; }
    }
  }

  appendLiveLog(
    run: RunRecord,
    stageId: StageId,
    source: string,
    stream: 'stdout' | 'stderr',
    rawText: string,
    workspacePath?: string
  ): LiveLogEntry | null {
    const stripped = redactSecrets(rawText)
      .replace(/^\(node:\d+\)\s*ExperimentalWarning:[^\r\n]*\r?\n?/gm, '')
      .replace(/^\(Use `node --trace-warnings[^\r\n]*\r?\n?/gm, '');
    if (!stripped.trim() && rawText.includes('ExperimentalWarning:')) return null;
    const text = stripped || redactSecrets(rawText);
    if (!text) return null;
    const entry: LiveLogEntry = {
      id: crypto.randomUUID(), runId: run.id, stageId, source, stream,
      text: text.slice(0, 4000), timestamp: new Date().toISOString(),
    };
    const bucket = this.ensureHydratedBucket(run.id, workspacePath);
    this.appendCoalescedEntry(bucket, entry, 800);
    if (workspacePath && fs.existsSync(workspacePath)) {
      this.enqueueAsyncFileAppend(run.id, this.getRunLogFilePath(workspacePath, run.id), `${JSON.stringify(entry)}\n`, 8 * 1024 * 1024);
    }
    return entry;
  }

  listScreenshots(ws: string): string[] {
    const dir = path.join(ws, '.pipeline');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => isAllowedScreenshotName(n)).sort((a, b) => a.localeCompare(b)) : [];
  }

  listPipelineArtifacts(ws: string) {
    const dir = path.join(ws, '.pipeline');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => !n.startsWith('.')).map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, updatedAt: st.mtime.toISOString() };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  listWorkspaceFiles(ws: string): WorkspaceFileEntry[] {
    if (!fs.existsSync(ws)) return [];
    const results: WorkspaceFileEntry[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (IGNORED_TREE_DIRS.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        const rel = path.relative(ws, abs).replace(/\\/g, '/');
        if (e.isDirectory()) {
          if (rel === '.pipeline/logs') continue;
          walk(abs);
        } else if (e.isFile()) {
          if (isHiddenWorkspaceTreeEntry(rel, e.name)) continue;
          results.push({ path: rel, size: fs.statSync(abs).size, category: rel.startsWith('.pipeline/') ? 'pipeline' : 'source' });
        }
      }
    };
    walk(ws);
    return results.sort((a, b) => (a.category !== b.category ? (a.category === 'pipeline' ? -1 : 1) : a.path.localeCompare(b.path)));
  }
}
