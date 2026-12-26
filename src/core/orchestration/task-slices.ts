import fs from 'node:fs';
import path from 'node:path';
import type { TaskSlice } from '../types.js';
import { readJsonFileSafe } from './types.js';

const VALID_SCOPES = new Set<TaskSlice['scope']>([
  'database',
  'backend',
  'frontend',
  'mobile',
  'integration',
]);

function normalizeRelativePath(ws: string, raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || path.isAbsolute(clean)) return null;
  const root = path.resolve(ws);
  const abs = path.resolve(root, clean);
  if (abs === root || !abs.startsWith(root + path.sep)) return null;
  return path.relative(root, abs).replace(/\\/g, '/');
}

function toStringList(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

function inferScope(raw: Record<string, unknown>): TaskSlice['scope'] {
  const explicit = typeof raw.scope === 'string' ? raw.scope.trim().toLowerCase() : '';
  if (VALID_SCOPES.has(explicit as TaskSlice['scope'])) return explicit as TaskSlice['scope'];
  const files = [...toStringList(raw.files), ...toStringList(raw.targetFiles), ...toStringList(raw.target_files)];
  if (files.some((f) => /^migrations\/|\.sql$/i.test(f))) return 'database';
  if (files.some((f) => /^(?:mobile|ios|android|flutter|expo)\//i.test(f))) return 'mobile';
  if (files.length > 0 && files.every((f) => /^(?:public|web|frontend)\//i.test(f))) return 'frontend';
  if (files.length > 0 && files.every((f) => /^(?:src|backend|server|api)\//i.test(f))) return 'backend';
  return 'integration';
}

export function discoverWorkspaceTestFiles(ws: string): string[] {
  const found = new Set<string>();
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
      } else if (entry.isFile()) {
        const rel = path.relative(ws, abs).replace(/\\/g, '/');
        if (
          /^tests\/.*\.(?:test|spec)\.(?:m?js|cjs|ts|tsx|py|go)$/i.test(rel) ||
          /^tests\/acceptance\/.*\.(?:m?js|cjs|ts)$/i.test(rel)
        ) {
          found.add(rel);
        }
      }
    }
  };
  walk(path.join(ws, 'tests'), 0);
  return [...found].sort();
}

function extractTestFilesFromCommand(ws: string, cmd: unknown): string[] {
  if (typeof cmd !== 'string' || !cmd.trim()) return [];
  const matches = cmd.match(/(?:\.\/)?tests\/[A-Za-z0-9._/-]+\.(?:m?js|cjs|ts|tsx|py|go)/g) ?? [];
  return [...new Set(matches.map((m) => normalizeRelativePath(ws, m)).filter((v): v is string => Boolean(v)))];
}

export function normalizeTaskSlices(raw: unknown, ws: string): TaskSlice[] {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.tasks)
      ? obj.tasks
      : Array.isArray(obj?.slices)
        ? obj.slices
        : [];

  const discoveredTests = discoverWorkspaceTestFiles(ws);
  const topLevelTests = [
    ...toStringList(obj?.testFiles),
    ...toStringList(obj?.test_files),
    ...extractTestFilesFromCommand(ws, obj?.testCommand ?? obj?.test_command),
  ]
    .map((f) => normalizeRelativePath(ws, f))
    .filter((v): v is string => Boolean(v));
  const fallbackTests = [...new Set([...topLevelTests, ...discoveredTests])];

  const normalized: TaskSlice[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `SLICE-${i + 1}`;
    const title =
      (typeof rec.title === 'string' && rec.title.trim()) ||
      (typeof rec.name === 'string' && rec.name.trim()) ||
      id;
    const description =
      (typeof rec.description === 'string' && rec.description.trim()) ||
      (typeof rec.summary === 'string' && rec.summary.trim()) ||
      title;
    const acceptanceCriteria = [
      ...new Set([
        ...toStringList(rec.acceptanceCriteria),
        ...toStringList(rec.acceptance_criteria),
        ...toStringList(rec.ac),
        ...toStringList(rec.criteria),
      ]),
    ];
    const explicitTests = [
      ...toStringList(rec.testFiles),
      ...toStringList(rec.test_files),
      ...extractTestFilesFromCommand(ws, rec.testCommand ?? rec.test_command),
    ]
      .map((f) => normalizeRelativePath(ws, f))
      .filter((v): v is string => Boolean(v));
    const testFiles = [...new Set(explicitTests.length > 0 ? explicitTests : fallbackTests)];

    const scope = inferScope(rec);
    const rawTargetFiles = [
      ...toStringList(rec.files),
      ...toStringList(rec.targetFiles),
      ...toStringList(rec.target_files),
    ];
    const hasProductionTargetFile = rawTargetFiles.some(
      (f) => !/^(?:\.\/)?(?:tests?|__tests__|\.maestro|\.pipeline)\//i.test(f.trim()),
    );
    const isRedundantQaOnlySlice =
      normalized.length > 0 &&
      scope === 'integration' &&
      !hasProductionTargetFile &&
      (/^(?:质量门禁|QA\s*(?:门禁|验收|测试)|契约测试与验收|锁定测试与验收|测试与验收门禁)\s*[:：—-]/i.test(title) ||
        /由\s*QA\s*(?:维护|编写|负责)\s*(?:`?tests\/|`?\.maestro\/|`?\.pipeline\/acceptance-scenarios\.json)/i.test(description));

    if (isRedundantQaOnlySlice) {
      const prev = normalized[normalized.length - 1]!;
      prev.acceptanceCriteria = [...new Set([...prev.acceptanceCriteria, ...acceptanceCriteria])];
      prev.testFiles = [...new Set([...prev.testFiles, ...testFiles])];
      continue;
    }

    normalized.push({
      id,
      title,
      scope,
      description,
      acceptanceCriteria,
      testFiles,
    });
  }
  return normalized;
}

export function loadNormalizedTaskSlices(ws: string): TaskSlice[] {
  const parsed = readJsonFileSafe<unknown>(ws, '.pipeline/03-tasks.json');
  if (!parsed) throw new Error('Missing .pipeline/03-tasks.json from S3_TASKS_TESTS');
  const tasks = normalizeTaskSlices(parsed, ws);
  if (!tasks.length) throw new Error('.pipeline/03-tasks.json contains no task slices');
  return tasks;
}

export function loadNormalizedTaskSlicesOptional(ws: string): TaskSlice[] {
  const parsed = readJsonFileSafe<unknown>(ws, '.pipeline/03-tasks.json');
  return parsed ? normalizeTaskSlices(parsed, ws) : [];
}
