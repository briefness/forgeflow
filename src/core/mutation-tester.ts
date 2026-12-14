import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { runInSandbox, type SandboxMode } from './sandbox.js';

export interface MutantResult {
  id: string;
  file: string;
  operator: string;
  original: string;
  mutated: string;
  killed: boolean;
  durationMs: number;
}

export interface MutationTestReport {
  generatedAt: string;
  totalMutants: number;
  killed: number;
  survived: number;
  scorePercent: number;
  passed: boolean;
  details: MutantResult[];
}

interface MutationRule {
  operator: string;
  regex: RegExp;
  mutate: (match: string) => string;
}

const MUTATION_RULES: MutationRule[] = [
  {
    operator: 'BOUNDARY_FLIP',
    regex: /(\.length\s*)(>)(\s*\d+)/,
    mutate: (m) => m.replace('>', '<'),
  },
  {
    operator: 'VALIDATION_BYPASS',
    regex: /if\s*\(\s*!([a-zA-Z0-9_]+)\s*\)/,
    mutate: () => 'if (false)',
  },
  {
    operator: 'EQUALITY_INVERT',
    regex: /([a-zA-Z0-9_.]+)\s*!==\s*([a-zA-Z0-9_.'"]+)/,
    mutate: (m) => m.replace('!==', '==='),
  },
  {
    operator: 'ALLOWLIST_BYPASS',
    regex: /if\s*\(\s*![A-Z0-9_]+\.has\([^)]+\)\s*\)/,
    mutate: () => 'if (false)',
  },
  {
    operator: 'RETURN_BOOL_FLIP',
    regex: /\breturn\s+(true|false|True|False)\b/,
    mutate: (m) =>
      m.endsWith('true')
        ? m.replace('true', 'false')
        : m.endsWith('false')
          ? m.replace('false', 'true')
          : m.endsWith('True')
            ? m.replace('True', 'False')
            : m.replace('False', 'True'),
  },
  {
    operator: 'COMPARE_SIGN_FLIP',
    regex: /([a-zA-Z0-9_.]+)\s*(>=|<=)\s*(\d+)/,
    mutate: (m) => (m.includes('>=') ? m.replace('>=', '<') : m.replace('<=', '>')),
  },
];

const CANDIDATE_LOGIC_FILES = [
  'src/domain.mjs',
  'src/repository.mjs',
  'backend/src/store.mjs',
  'src/domain.js',
  'src/service.mjs',
];

const MUTATABLE_SOURCE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.tsx', '.jsx', '.py', '.go']);
const READONLY_OR_PROTOTYPE_SKIP = new Set([
  'public/motion-kit.js',
  'public/ui-kit.js',
  'public/webgl-stage.js',
  'public/globe-3d.js',
  'public/prototype-runtime.js',
  'public/prototype-module.js',
]);

function isMutatableSourcePath(rel: string): boolean {
  const normalized = rel.replace(/\\/g, '/');
  if (
    READONLY_OR_PROTOTYPE_SKIP.has(normalized) ||
    normalized.startsWith('.pipeline/') ||
    normalized.startsWith('tests/') ||
    normalized.startsWith('test/') ||
    normalized.startsWith('scripts/') ||
    /(?:\.test|\.spec|_test)\.[a-z]+$/i.test(normalized) ||
    /(?:config|vite\.config|vitest\.config)\.[a-z]+$/i.test(normalized)
  ) {
    return false;
  }
  return MUTATABLE_SOURCE_EXTS.has(path.extname(normalized).toLowerCase());
}

function collectFrontendDomainFiles(workspacePath: string): string[] {
  const results: string[] = [];
  for (const dirRel of ['public/domain', 'public/adapters', 'public/state']) {
    const absDir = path.join(workspacePath, dirRel);
    if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) continue;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const rel = `${dirRel}/${entry.name}`;
      if (isMutatableSourcePath(rel)) results.push(rel);
    }
  }
  return results.sort();
}

function isStaticMockStack(workspacePath: string): boolean {
  const staticMockRe =
    /static[-_ ]?mock|纯前端|无后端|无需后端|不要后端|mock\s*适配器|no[-_ ]?backend|none[-_ ]?mock/i;
  const stackPath = path.join(workspacePath, '.pipeline/stack.json');
  if (fs.existsSync(stackPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stackPath, 'utf8')) as {
        backendFramework?: string;
        backend?: string;
        databaseChoice?: string;
        database?: string;
      };
      const combined = [
        parsed.backendFramework,
        parsed.backend,
        parsed.databaseChoice,
        parsed.database,
      ]
        .filter(Boolean)
        .join(' ');
      if (staticMockRe.test(combined)) {
        return true;
      }
    } catch {
      // ignore malformed stack.json
    }
  }
  const acceptPath = path.join(workspacePath, 'tests/acceptance.test.mjs');
  if (fs.existsSync(acceptPath)) {
    try {
      const testSrc = fs.readFileSync(acceptPath, 'utf8');
      if (
        /domain\/[a-z0-9_-]+\.js|adapters\/[a-z0-9_-]+\.js|prototype-runtime\.js/i.test(testSrc) &&
        !/\/api\/items|src\/domain\.mjs/i.test(testSrc)
      ) {
        return true;
      }
    } catch {
      // ignore unreadable test file
    }
  }
  return false;
}

function selectTargetFiles(workspacePath: string, changedFiles?: string[] | null): string[] {
  const found: string[] = [];
  if (Array.isArray(changedFiles) && changedFiles.length > 0) {
    for (const rel of changedFiles) {
      if (isMutatableSourcePath(rel) && fs.existsSync(path.join(workspacePath, rel))) {
        found.push(rel);
      }
    }
    if (found.length > 0) return found.slice(0, 3);
  }
  // On static-mock / frontend-domain projects, NEVER mutate the unused stock backend scaffold (`src/domain.mjs`).
  const frontendLogic = collectFrontendDomainFiles(workspacePath);
  if (isStaticMockStack(workspacePath)) {
    return frontendLogic.slice(0, 3);
  }
  for (const rel of CANDIDATE_LOGIC_FILES) {
    if (fs.existsSync(path.join(workspacePath, rel))) {
      found.push(rel);
    }
  }
  if (frontendLogic.length > 0) {
    for (const rel of frontendLogic) {
      if (!found.includes(rel)) found.push(rel);
    }
  }
  return found.slice(0, 3);
}

/**
 * Stryker-inspired incremental Mutation Testing (zero external dependencies):
 * injects small deterministic single-site logic mutants into changed (or core domain) source files,
 * re-runs the test command, and restores original bytes atomically in `finally`.
 * If a mutant survives (tests still pass despite broken logic), exposes watery tests.
 */
export async function runIncrementalMutationTesting(
  workspacePath: string,
  testCommand: string,
  maxMutants = 4,
  options?: {
    changedFiles?: string[] | null;
    sandboxMode?: SandboxMode;
    dockerImage?: string | null;
  }
): Promise<{ report: MutationTestReport; check: VerificationCheckItem }> {
  const tStart = performance.now();
  const targetFiles = selectTargetFiles(workspacePath, options?.changedFiles);
  const details: MutantResult[] = [];
  const mode: SandboxMode = options?.sandboxMode ?? 'host';

  for (const rel of targetFiles) {
    if (details.length >= maxMutants) break;
    const abs = path.join(workspacePath, rel);
    const originalContent = fs.readFileSync(abs, 'utf8');

    for (const rule of MUTATION_RULES) {
      if (details.length >= maxMutants) break;
      const match = rule.regex.exec(originalContent);
      if (!match || match.index === undefined) continue;

      const originalSnippet = match[0];
      const mutatedSnippet = rule.mutate(originalSnippet);
      if (mutatedSnippet === originalSnippet) continue;

      const mutatedContent =
        originalContent.slice(0, match.index) +
        mutatedSnippet +
        originalContent.slice(match.index + originalSnippet.length);

      const tMut = performance.now();
      let killed = false;
      try {
        fs.writeFileSync(abs, mutatedContent, 'utf8');
        const execRes = await runInSandbox({
          mode,
          dockerImage: options?.dockerImage ?? undefined,
          cwd: workspacePath,
          command: testCommand,
          env: {},
          timeoutMs: 15_000,
        });
        // If test exited 0 despite injected defect -> mutant SURVIVED; otherwise -> KILLED!
        killed = !execRes.ok;
      } finally {
        // Always restore exact original file bytes
        fs.writeFileSync(abs, originalContent, 'utf8');
      }

      details.push({
        id: `M${details.length + 1}`,
        file: rel,
        operator: rule.operator,
        original: originalSnippet.slice(0, 80),
        mutated: mutatedSnippet.slice(0, 80),
        killed,
        durationMs: Number((performance.now() - tMut).toFixed(2)),
      });
    }
  }

  const totalMutants = details.length;
  const killed = details.filter((d) => d.killed).length;
  const survived = totalMutants - killed;
  const scorePercent = totalMutants === 0 ? 100 : Math.round((killed / totalMutants) * 100);
  const passed = totalMutants === 0 || scorePercent >= 50;

  const report: MutationTestReport = {
    generatedAt: new Date().toISOString(),
    totalMutants,
    killed,
    survived,
    scorePercent,
    passed,
    details,
  };

  const survivedDesc = details
    .filter((d) => !d.killed)
    .map((d) => `${d.file}[${d.operator}: ${d.original}]`)
    .join(', ');

  const check: VerificationCheckItem = {
    dimension: 'ui_contract',
    id: 'MUTATION_TEST_EFFECTIVENESS',
    title: '增量变异测试（防止 AI 写水测试）',
    passed,
    durationMs: Number((performance.now() - tStart).toFixed(2)),
    detail:
      totalMutants === 0
        ? '未检测到可变异的领域逻辑算子（已跳过）'
        : passed
          ? `注入 ${totalMutants} 个代码变异体，测试成功击杀 ${killed} 个（变异得分 ${scorePercent}%），证明锁定测试具备真实断言效力`
          : `变异得分仅 ${scorePercent}%（${survived}/${totalMutants} 个变异体逃逸未被测试捕获：${survivedDesc}），需补强业务断言`,
  };

  return { report, check };
}
