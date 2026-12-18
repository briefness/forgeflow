import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { runInSandbox, type SandboxMode } from './sandbox.js';

export interface MutantResult { id: string; file: string; operator: string; original: string; mutated: string; killed: boolean; durationMs: number; }
export interface MutationTestReport { generatedAt: string; totalMutants: number; killed: number; survived: number; scorePercent: number; passed: boolean; details: MutantResult[]; }

const RULES: { operator: string; regex: RegExp; mutate: (m: string) => string }[] = [
  { operator: 'BOUNDARY_FLIP', regex: /(\.length\s*)(>)(\s*\d+)/, mutate: (m) => m.replace('>', '<') },
  { operator: 'VALIDATION_BYPASS', regex: /if\s*\(\s*!([a-zA-Z0-9_]+)\s*\)/, mutate: () => 'if (false)' },
  { operator: 'EQUALITY_INVERT', regex: /([a-zA-Z0-9_.]+)\s*!==\s*([a-zA-Z0-9_.'"]+)/, mutate: (m) => m.replace('!==', '===') },
  { operator: 'ALLOWLIST_BYPASS', regex: /if\s*\(\s*![A-Z0-9_]+\.has\([^)]+\)\s*\)/, mutate: () => 'if (false)' },
  { operator: 'RETURN_BOOL_FLIP', regex: /\breturn\s+(true|false|True|False)\b/, mutate: (m) => m.replace(/true|false|True|False$/, (w) => ({ true: 'false', false: 'true', True: 'False', False: 'True' })[w] ?? w) },
  { operator: 'COMPARE_SIGN_FLIP', regex: /([a-zA-Z0-9_.]+)\s*(>=|<=)\s*(\d+)/, mutate: (m) => (m.includes('>=') ? m.replace('>=', '<') : m.replace('<=', '>')) },
];

const CANDIDATE_LOGIC = ['src/domain.mjs', 'src/repository.mjs', 'backend/src/store.mjs', 'src/domain.js', 'src/service.mjs'];
const EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.tsx', '.jsx', '.py', '.go']);
const SKIP_FILES = new Set(['public/motion-kit.js', 'public/ui-kit.js', 'public/webgl-stage.js', 'public/globe-3d.js', 'public/prototype-runtime.js', 'public/prototype-module.js']);

const isMutatable = (rel: string) => {
  const n = rel.replace(/\\/g, '/');
  return !SKIP_FILES.has(n) && !/^(?:\.pipeline|tests?|scripts)\/|(?:\.test|\.spec|_test|config)\.[a-z]+$/i.test(n) && EXTS.has(path.extname(n).toLowerCase());
};

function selectTargetFiles(ws: string, changed?: string[] | null): string[] {
  if (changed?.length) {
    const hits = changed.filter((r) => isMutatable(r) && fs.existsSync(path.join(ws, r)));
    if (hits.length) return hits.slice(0, 3);
  }
  const fe: string[] = [];
  for (const dir of ['public/domain', 'public/adapters', 'public/state']) {
    const abs = path.join(ws, dir);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) continue;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) if (e.isFile() && isMutatable(`${dir}/${e.name}`)) fe.push(`${dir}/${e.name}`);
  }
  fe.sort();
  let isStatic = false;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(ws, '.pipeline/stack.json'), 'utf8')) as Record<string, string>;
    isStatic = /static[-_ ]?mock|纯前端|无后端|无需后端|不要后端|mock\s*适配器|no[-_ ]?backend|none[-_ ]?mock/i.test([s.backendFramework, s.backend, s.databaseChoice, s.database].filter(Boolean).join(' '));
  } catch { /* ignore */ }
  if (!isStatic && fs.existsSync(path.join(ws, 'tests/acceptance.test.mjs'))) {
    const t = fs.readFileSync(path.join(ws, 'tests/acceptance.test.mjs'), 'utf8');
    isStatic = /domain\/[a-z0-9_-]+\.js|adapters\/[a-z0-9_-]+\.js|prototype-runtime\.js/i.test(t) && !/\/api\/items|src\/domain\.mjs/i.test(t);
  }
  if (isStatic) return fe.slice(0, 3);
  return [...new Set([...CANDIDATE_LOGIC.filter((r) => fs.existsSync(path.join(ws, r))), ...fe])].slice(0, 3);
}

export async function runIncrementalMutationTesting(
  workspacePath: string,
  testCommand: string,
  maxMutants = 4,
  options?: { changedFiles?: string[] | null; sandboxMode?: SandboxMode; dockerImage?: string | null }
): Promise<{ report: MutationTestReport; check: VerificationCheckItem }> {
  const tStart = performance.now(), details: MutantResult[] = [];
  for (const rel of selectTargetFiles(workspacePath, options?.changedFiles)) {
    if (details.length >= maxMutants) break;
    const abs = path.join(workspacePath, rel), orig = fs.readFileSync(abs, 'utf8');
    for (const rule of RULES) {
      if (details.length >= maxMutants) break;
      const m = rule.regex.exec(orig);
      if (!m || m.index === undefined) continue;
      const mutated = rule.mutate(m[0]);
      if (mutated === m[0]) continue;
      const t0 = performance.now();
      let killed = false;
      try {
        fs.writeFileSync(abs, orig.slice(0, m.index) + mutated + orig.slice(m.index + m[0].length), 'utf8');
        killed = !(await runInSandbox({ mode: options?.sandboxMode ?? 'host', dockerImage: options?.dockerImage ?? undefined, cwd: workspacePath, command: testCommand, env: {}, timeoutMs: 15_000 })).ok;
      } finally {
        fs.writeFileSync(abs, orig, 'utf8');
      }
      details.push({ id: `M${details.length + 1}`, file: rel, operator: rule.operator, original: m[0].slice(0, 80), mutated: mutated.slice(0, 80), killed, durationMs: Number((performance.now() - t0).toFixed(2)) });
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
