import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { runInSandbox, type SandboxMode } from './sandbox.js';

export interface MutantResult { id: string; file: string; operator: string; original: string; mutated: string; killed: boolean; durationMs: number; }
export interface MutationTestReport { generatedAt: string; totalMutants: number; killed: number; survived: number; scorePercent: number; passed: boolean; details: MutantResult[]; }

const RULES: { operator: string; regex: RegExp; mutate: (m: string) => string }[] = [
  { operator: 'BOUNDARY_FLIP', regex: /(\.length\s*)(>)(\s*\d+)/g, mutate: (m) => m.replace('>', '<') },
  { operator: 'VALIDATION_BYPASS', regex: /if\s*\(\s*!([a-zA-Z0-9_]+)\s*\)/g, mutate: () => 'if (false)' },
  { operator: 'EQUALITY_INVERT', regex: /([a-zA-Z0-9_.]+)\s*!==\s*('[^'\n]*'|"[^"\n]*"|[a-zA-Z0-9_.]+)/g, mutate: (m) => m.replace('!==', '===') },
  { operator: 'ALLOWLIST_BYPASS', regex: /if\s*\(\s*![A-Z0-9_]+\.has\([^)]+\)\s*\)/g, mutate: () => 'if (false)' },
  { operator: 'RETURN_BOOL_FLIP', regex: /\breturn\s+(true|false|True|False)\b/g, mutate: (m) => m.replace(/true|false|True|False$/, (w) => ({ true: 'false', false: 'true', True: 'False', False: 'True' })[w] ?? w) },
  { operator: 'COMPARE_SIGN_FLIP', regex: /([a-zA-Z0-9_.]+)\s*(>=|<=)\s*(\d+)/g, mutate: (m) => (m.includes('>=') ? m.replace('>=', '<') : m.replace('<=', '>')) },
];

const CLASSIC_LOGIC_FILES = ['src/domain.mjs', 'src/repository.mjs', 'src/domain.js', 'src/service.mjs'];
const FALLBACK_SCAFFOLD_FILES = ['backend/src/api.mjs', 'backend/src/store.mjs'];
const BACKEND_DOMAIN_DIRS = [
  'src/domain', 'src/services', 'src/repositories', 'src/routes',
  'backend/src/domain', 'backend/src/services', 'backend/src/repositories', 'backend/src/routes',
];
const FRONTEND_DOMAIN_DIRS = [
  'public/domain', 'public/state', 'public/adapters',
  'app/src/domain', 'miniprogram/domain', 'miniprogram/services',
];
const PLUMBING_FILE_RE = /^(?:cache|resilience|seed|data-security|hardware-crypto|server|logger|config|env|db|ids|errors|constants|types)\.[a-z]+$/i;
const SCAFFOLD_ENTRYPOINT_BASENAME_RE = /^(?:api|store|server|app|index|main)\.[a-z]+$/i;
const EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.tsx', '.jsx', '.py', '.go']);
const SKIP_FILES = new Set([
  'public/motion-kit.js', 'public/ui-kit.js', 'public/webgl-stage.js',
  'public/globe-3d.js', 'public/prototype-runtime.js', 'public/prototype-module.js',
]);
const INFRA_LINE_RE = /(?::memory:|dbPath|mkdirSync|existsSync|umask|chmodSync|\bPRAGMA\b|\bWeakSet\b|\bWeakMap\b|calibratedConnections|process\.env|process\.platform|\btypeof\s+|\bconsole\.|\blogger\.|\bif\s*\(\s*!(?:cache|cached|entry|hit|calibrated))/i;
const INFRA_BODY_RE = /^\s*(?:fs\.mkdirSync|mkdirSync|process\.umask|originalExec|db\.exec\(\s*['"`]\s*PRAGMA|console\.)/;
const REL_IMPORT_RE = /(?:(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\))/g;

const isMutatable = (rel: string) => {
  const n = rel.replace(/\\/g, '/');
  return !SKIP_FILES.has(n) && !/^(?:\.pipeline|tests?|scripts)\/|(?:\.test|\.spec|_test|config)\.[a-z]+$/i.test(n) && EXTS.has(path.extname(n).toLowerCase());
};

function resolveRelativeModule(wsRoot: string, fromAbs: string, spec: string): string | null {
  const base = path.resolve(path.dirname(fromAbs), spec);
  const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.ts`, `${base}.cjs`, path.join(base, 'index.mjs'), path.join(base, 'index.js')];
  for (const cand of candidates) {
    if (!cand.startsWith(wsRoot + path.sep)) continue;
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    } catch { /* ignore */ }
  }
  return null;
}

function collectTestReachableFiles(ws: string): Set<string> {
  const wsRoot = path.resolve(ws);
  const reachable = new Set<string>();
  const visited = new Set<string>();
  const queue: Array<{ abs: string; depth: number }> = [];

  const testDir = path.join(wsRoot, 'tests');
  if (fs.existsSync(testDir)) {
    try {
      for (const e of fs.readdirSync(testDir, { withFileTypes: true })) {
        if (e.isFile() && /\.test\.(?:mjs|js|cjs)$/i.test(e.name)) {
          queue.push({ abs: path.join(testDir, e.name), depth: 0 });
        }
      }
    } catch { /* ignore */ }
  }
  const accAbs = path.join(wsRoot, 'tests/acceptance.test.mjs');
  if (fs.existsSync(accAbs) && !queue.some((q) => q.abs === accAbs)) queue.push({ abs: accAbs, depth: 0 });

  while (queue.length && visited.size < 80) {
    const cur = queue.shift()!;
    if (visited.has(cur.abs) || cur.depth > 6) continue;
    visited.add(cur.abs);
    let src: string;
    try { src = fs.readFileSync(cur.abs, 'utf8'); } catch { continue; }
    for (const m of src.matchAll(REL_IMPORT_RE)) {
      const spec = m[1] ?? m[2];
      if (!spec) continue;
      const resolved = resolveRelativeModule(wsRoot, cur.abs, spec);
      if (!resolved) continue;
      const rel = path.relative(wsRoot, resolved).replace(/\\/g, '/');
      if (isMutatable(rel)) reachable.add(rel);
      if (!visited.has(resolved)) queue.push({ abs: resolved, depth: cur.depth + 1 });
    }
  }
  return reachable;
}

function isEquivalentOrInfraMatch(orig: string, index: number, matchLen: number): boolean {
  const lineStart = orig.lastIndexOf('\n', index - 1) + 1;
  const rawLineEnd = orig.indexOf('\n', index + matchLen);
  const lineEnd = rawLineEnd === -1 ? orig.length : rawLineEnd;
  const line = orig.slice(lineStart, lineEnd);
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return true;
  if (/^(?:import\s+|export\s+(?:default\s+)?(?:\*|{)[^;]*\bfrom\s+)/.test(trimmed)) return true;
  if (INFRA_LINE_RE.test(line)) return true;
  if (trimmed.includes('{') && rawLineEnd !== -1) {
    const nextEnd = orig.indexOf('\n', rawLineEnd + 1);
    const nextLine = orig.slice(rawLineEnd + 1, nextEnd === -1 ? orig.length : nextEnd);
    if (INFRA_BODY_RE.test(nextLine)) return true;
  }
  return false;
}

function walkDomainFiles(ws: string, dirs: readonly string[], maxDepth = 2): string[] {
  const found: string[] = [];
  const walk = (relDir: string, depth: number) => {
    const abs = path.join(ws, relDir);
    if (depth > maxDepth || !fs.existsSync(abs)) return;
    let stat: fs.Stats;
    try { stat = fs.statSync(abs); } catch { return; }
    if (!stat.isDirectory()) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = `${relDir}/${e.name}`;
      if (e.isDirectory()) walk(rel, depth + 1);
      else if (e.isFile() && !PLUMBING_FILE_RE.test(e.name) && isMutatable(rel)) found.push(rel);
    }
  };
  for (const dir of dirs) walk(dir, 0);
  return found.sort();
}

function walkTopLevelBackendDomainFiles(ws: string): string[] {
  const classicSet = new Set(CLASSIC_LOGIC_FILES);
  const fallbackSet = new Set(FALLBACK_SCAFFOLD_FILES);
  const found: string[] = [];
  for (const relDir of ['src', 'backend/src']) {
    const absDir = path.join(ws, relDir);
    if (!fs.existsSync(absDir)) continue;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || e.name.startsWith('.')) continue;
      if (PLUMBING_FILE_RE.test(e.name) || SCAFFOLD_ENTRYPOINT_BASENAME_RE.test(e.name)) continue;
      const rel = `${relDir}/${e.name}`;
      if (classicSet.has(rel) || fallbackSet.has(rel) || !isMutatable(rel)) continue;
      found.push(rel);
    }
  }
  return found.sort();
}

export function selectTargetFiles(ws: string, changed?: string[] | null): string[] {
  const reachable = collectTestReachableFiles(ws);
  const preferReachable = (list: string[]): string[] => {
    if (!reachable.size) return list;
    const hit = list.filter((f) => reachable.has(f));
    return hit.length ? hit : list;
  };

  if (changed?.length) {
    const hits = changed.filter((r) => isMutatable(r) && fs.existsSync(path.join(ws, r)));
    if (hits.length) return preferReachable(hits).slice(0, 3);
  }

  const backendModular = [...new Set([...walkDomainFiles(ws, BACKEND_DOMAIN_DIRS, 2), ...walkTopLevelBackendDomainFiles(ws)])];
  const classic = CLASSIC_LOGIC_FILES.filter((r) => fs.existsSync(path.join(ws, r)));
  const fe = walkDomainFiles(ws, FRONTEND_DOMAIN_DIRS, 2);

  let isStatic = false;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(ws, '.pipeline/stack.json'), 'utf8')) as Record<string, string>;
    isStatic = /static[-_ ]?mock|纯前端|无后端|无需后端|不要后端|mock\s*适配器|no[-_ ]?backend|none[-_ ]?mock/i.test([s.backendFramework, s.backend, s.databaseChoice, s.database].filter(Boolean).join(' '));
  } catch { /* ignore */ }
  if (!isStatic && backendModular.length === 0 && classic.length === 0 && fs.existsSync(path.join(ws, 'tests/acceptance.test.mjs'))) {
    const t = fs.readFileSync(path.join(ws, 'tests/acceptance.test.mjs'), 'utf8');
    const refsBackend = /src\/(?:server|domain|services|repositories|routes)\/|backend\/src\/|createAppServer|createMobileApiServer/i.test(t);
    isStatic = /domain\/[a-z0-9_-]+\.js|adapters\/[a-z0-9_-]+\.js|prototype-runtime\.js/i.test(t) && !refsBackend;
  }
  if (isStatic) return preferReachable(fe).slice(0, 3);

  const backendAll = [...new Set([...backendModular, ...classic])];
  if (reachable.size > 0) {
    const reachableBackend = backendAll.filter((f) => reachable.has(f));
    if (reachableBackend.length) return reachableBackend.slice(0, 3);
  }
  if (backendModular.length) return backendModular.slice(0, 3);
  if (classic.length) return classic.slice(0, 3);
  if (fe.length && reachable.size > 0) {
    const reachableFe = fe.filter((f) => reachable.has(f));
    if (reachableFe.length) return reachableFe.slice(0, 3);
  }
  return FALLBACK_SCAFFOLD_FILES.filter((r) => fs.existsSync(path.join(ws, r))).slice(0, 3);
}

export async function runIncrementalMutationTesting(
  workspacePath: string,
  testCommand: string,
  maxMutants = 4,
  options?: { changedFiles?: string[] | null; sandboxMode?: SandboxMode; dockerImage?: string | null }
): Promise<{ report: MutationTestReport; check: VerificationCheckItem }> {
  const tStart = performance.now(), details: MutantResult[] = [];
  const targets = selectTargetFiles(workspacePath, options?.changedFiles);
  const perFileCap = targets.length > 1 ? Math.max(2, Math.ceil(maxMutants / targets.length)) : maxMutants;

  for (const rel of targets) {
    if (details.length >= maxMutants) break;
    const abs = path.join(workspacePath, rel), orig = fs.readFileSync(abs, 'utf8');
    let fileMutants = 0;
    for (const rule of RULES) {
      if (details.length >= maxMutants || fileMutants >= perFileCap) break;
      const re = new RegExp(rule.regex.source, rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`);
      let chosen: { index: number; original: string; mutated: string } | null = null;
      let m: RegExpExecArray | null;
      while ((m = re.exec(orig)) !== null) {
        if (m.index === undefined) continue;
        if (isEquivalentOrInfraMatch(orig, m.index, m[0].length)) continue;
        const mutated = rule.mutate(m[0]);
        if (mutated !== m[0]) {
          chosen = { index: m.index, original: m[0], mutated };
          break;
        }
      }
      if (!chosen) continue;
      const t0 = performance.now();
      let killed = false;
      try {
        fs.writeFileSync(abs, orig.slice(0, chosen.index) + chosen.mutated + orig.slice(chosen.index + chosen.original.length), 'utf8');
        killed = !(await runInSandbox({ mode: options?.sandboxMode ?? 'host', dockerImage: options?.dockerImage ?? undefined, cwd: workspacePath, command: testCommand, env: {}, timeoutMs: 15_000 })).ok;
      } finally {
        fs.writeFileSync(abs, orig, 'utf8');
      }
      fileMutants++;
      details.push({ id: `M${details.length + 1}`, file: rel, operator: rule.operator, original: chosen.original.slice(0, 80), mutated: chosen.mutated.slice(0, 80), killed, durationMs: Number((performance.now() - t0).toFixed(2)) });
    }
  }
  const totalMutants = details.length, killed = details.filter((d) => d.killed).length, survived = totalMutants - killed;
  const scorePercent = totalMutants ? Math.round((killed / totalMutants) * 100) : 100;
  const passed = !totalMutants || scorePercent >= 50;
  return {
    report: { generatedAt: new Date().toISOString(), totalMutants, killed, survived, scorePercent, passed, details },
    check: {
      dimension: 'ui_contract', id: 'MUTATION_TEST_EFFECTIVENESS', title: '增量变异测试（防止 AI 写水测试）',
      passed, durationMs: Number((performance.now() - tStart).toFixed(2)),
      detail: !totalMutants ? '未检测到可变异的领域逻辑算子（已跳过）'
        : passed ? `注入 ${totalMutants} 个代码变异体，测试成功击杀 ${killed} 个（变异得分 ${scorePercent}%），证明锁定测试具备真实断言效力`
          : `变异得分仅 ${scorePercent}%（${survived}/${totalMutants} 个变异体逃逸：${details.filter((d) => !d.killed).map((d) => `${d.file}[${d.operator}: ${d.original}]`).join(', ')}）`,
    },
  };
}
