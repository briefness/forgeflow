import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { StackProfile } from './profiles/types.js';

export type CommandSlot = 'typecheck' | 'migrate' | 'test' | 'e2e' | 'build' | 'deploy' | 'healthcheck';
export type ProjectCustomCommands = Partial<Record<CommandSlot, string | null>>;
export interface BrownfieldBaseline {
  isBrownfield: boolean; baseCommitSha: string | null; detectedStack: string;
  detectedCommands: ProjectCustomCommands; recordedAt: string;
}

const BASELINE_FILE = '.pipeline/brownfield-baseline.json';
const SLOTS: readonly CommandSlot[] = ['typecheck', 'migrate', 'test', 'e2e', 'build', 'deploy', 'healthcheck'];
const MANIFESTS = ['package.json', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts'];

export function validateSandboxImage(raw?: string | null): string | null {
  const clean = raw?.trim() || '';
  if (!clean) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,127}$/.test(clean) || clean.includes('..')) {
    throw new Error('自定义沙箱镜像名称不合法（仅支持标准 Docker 镜像名，例如 python:3.12-slim、golang:1.23-alpine）');
  }
  return clean;
}

export function sanitizeCustomCommands(raw?: ProjectCustomCommands | null): ProjectCustomCommands | null {
  if (!raw || typeof raw !== 'object') return null;
  const cleaned: ProjectCustomCommands = {};
  let hasAny = false;
  for (const slot of SLOTS) {
    const val = raw[slot];
    if (val === undefined) continue;
    if (val === null) { cleaned[slot] = null; continue; }
    const str = String(val).trim();
    if (/[\r\n\0]/.test(str) || str.length > 400) throw new Error(`自定义命令 (${slot}) 不合法（禁止换行/空字节且长度 <= 400）`);
    if (str) { cleaned[slot] = str; hasAny = true; }
  }
  return hasAny ? cleaned : null;
}

export const hasExistingCodebase = (ws: string): boolean =>
  fs.existsSync(ws) && MANIFESTS.some((m) => fs.existsSync(path.join(ws, m)));

export function detectProjectCommands(ws: string): { stack: string; commands: ProjectCustomCommands } {
  if (!fs.existsSync(ws)) return { stack: 'unknown', commands: {} };
  const has = (f: string) => fs.existsSync(path.join(ws, f));

  if (has('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf8')) as {
        scripts?: Record<string, string>;
        workspaces?: string[] | { packages?: string[] };
      };
      const scripts = pkg.scripts ?? {};
      const pm = (has('bun.lockb') || has('bun.lock')) ? 'bun' : has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
      const run = (s: string) => (pm === 'yarn' ? `yarn ${s}` : `${pm} run ${s}`);
      const cmds: ProjectCustomCommands = {};
      const tc = scripts.typecheck ? 'typecheck' : scripts['type-check'] ? 'type-check' : scripts.lint ? 'lint' : '';
      if (tc) cmds.typecheck = run(tc);
      const mig = scripts.migrate ? 'migrate' : scripts['db:migrate'] ? 'db:migrate' : '';
      if (mig) cmds.migrate = run(mig);
      if (scripts.test && !scripts.test.includes('no test specified')) cmds.test = run('test');
      const e2e = scripts.e2e ? 'e2e' : scripts['test:e2e'] ? 'test:e2e' : '';
      if (e2e) cmds.e2e = run(e2e);
      if (scripts.build) cmds.build = run('build');
      if (scripts.deploy) cmds.deploy = run('deploy');
      if (scripts.healthcheck) cmds.healthcheck = run('healthcheck');

      const isMonorepo = has('pnpm-workspace.yaml') || has('turbo.json') || has('nx.json') || Boolean(pkg.workspaces);
      if (isMonorepo && (!cmds.typecheck || !cmds.test || !cmds.build)) {
        const subScripts = new Set<string>();
        let inspected = 0;
        for (const rootDir of ['apps', 'packages', 'services']) {
          const absRoot = path.join(ws, rootDir);
          if (!fs.existsSync(absRoot)) continue;
          for (const ent of fs.readdirSync(absRoot, { withFileTypes: true })) {
            if (!ent.isDirectory() || inspected >= 20) continue;
            const subPkgPath = path.join(absRoot, ent.name, 'package.json');
            if (!fs.existsSync(subPkgPath)) continue;
            inspected++;
            try {
              const subPkg = JSON.parse(fs.readFileSync(subPkgPath, 'utf8')) as { scripts?: Record<string, string> };
              for (const k of Object.keys(subPkg.scripts ?? {})) subScripts.add(k);
            } catch { /* ignore */ }
          }
        }
        const runWs = (s: string) =>
          pm === 'pnpm' ? `pnpm -r run ${s}`
            : pm === 'yarn' ? `yarn workspaces run ${s}`
              : pm === 'bun' ? `bun run --filter '*' ${s}`
                : `npm --workspaces --if-present run ${s}`;
        if (!cmds.typecheck) {
          const subTc = subScripts.has('typecheck') ? 'typecheck' : subScripts.has('type-check') ? 'type-check' : subScripts.has('lint') ? 'lint' : '';
          if (subTc) cmds.typecheck = runWs(subTc);
        }
        if (!cmds.test && subScripts.has('test')) cmds.test = runWs('test');
        if (!cmds.build && subScripts.has('build')) cmds.build = runWs('build');
      }
      return { stack: isMonorepo ? `node (${pm} monorepo)` : `node (${pm})`, commands: cmds };
    } catch { return { stack: 'node', commands: {} }; }
  }
  if (has('pyproject.toml') || has('requirements.txt')) return { stack: 'python', commands: { typecheck: 'python3 -m compileall -q .', test: 'pytest' } };
  if (has('go.mod')) return { stack: 'go', commands: { typecheck: 'go vet ./...', test: 'go test ./...', build: 'go build ./...' } };
  if (has('Cargo.toml')) return { stack: 'rust', commands: { typecheck: 'cargo check', test: 'cargo test', build: 'cargo build' } };
  if (has('pom.xml')) return { stack: 'java-maven', commands: { test: 'mvn -q test', build: 'mvn -q -DskipTests compile' } };
  if (has('build.gradle') || has('build.gradle.kts')) {
    const g = has('gradlew') ? './gradlew' : 'gradle';
    return { stack: 'java-gradle', commands: { test: `${g} test`, build: `${g} build -x test` } };
  }
  if (has('Makefile')) {
    try {
      const mk = fs.readFileSync(path.join(ws, 'Makefile'), 'utf8');
      const targets = new Set([...mk.matchAll(/^([a-zA-Z0-9_-]+)\s*:/gm)].map((m) => m[1]!));
      const cmds: ProjectCustomCommands = {};
      if (targets.has('typecheck')) cmds.typecheck = 'make typecheck';
      else if (targets.has('lint')) cmds.typecheck = 'make lint';
      if (targets.has('migrate')) cmds.migrate = 'make migrate';
      if (targets.has('test')) cmds.test = 'make test';
      if (targets.has('build')) cmds.build = 'make build';
      if (targets.has('healthcheck')) cmds.healthcheck = 'make healthcheck';
      if (Object.keys(cmds).length > 0) return { stack: 'makefile', commands: cmds };
    } catch { /* ignore */ }
  }
  return { stack: 'unknown', commands: {} };
}

export function loadBrownfieldBaseline(ws: string): BrownfieldBaseline | null {
  const p = path.join(ws, BASELINE_FILE);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) as BrownfieldBaseline; } catch { return null; }
}

export function captureBrownfieldBaseline(ws: string): BrownfieldBaseline {
  const existing = loadBrownfieldBaseline(ws);
  if (existing) return existing;
  const detected = detectProjectCommands(ws);
  let sha: string | null = null;
  try { sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ws, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* ignore */ }
  const baseline: BrownfieldBaseline = {
    isBrownfield: hasExistingCodebase(ws), baseCommitSha: sha,
    detectedStack: detected.stack, detectedCommands: detected.commands, recordedAt: new Date().toISOString(),
  };
  if (fs.existsSync(ws)) {
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, BASELINE_FILE), `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  }
  return baseline;
}

export function getChangedFilesSinceBase(ws: string, baseCommitSha: string | null): string[] {
  if (!fs.existsSync(path.join(ws, '.git'))) return [];
  const changed = new Set<string>();
  const run = (args: string[]) => {
    try {
      const out = execFileSync('git', args, { cwd: ws, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const raw of out.split(/\r?\n/)) {
        const rel = raw.trim();
        if (rel && !rel.startsWith('.pipeline/') && rel !== '.pipeline' && fs.existsSync(path.join(ws, rel))) changed.add(rel);
      }
    } catch { /* ignore */ }
  };
  if (baseCommitSha) run(['diff', '--name-only', `${baseCommitSha}..HEAD`]);
  run(['diff', '--name-only', 'HEAD']);
  run(['ls-files', '--others', '--exclude-standard']);
  return [...changed].sort();
}

export function resolveEffectiveCommands(params: {
  workspacePath: string; profile: StackProfile; customCommands?: ProjectCustomCommands | null; isBrownfield: boolean;
}): Record<CommandSlot, string | null> {
  const detected = params.isBrownfield ? detectProjectCommands(params.workspacePath).commands : {};
  const overrides = params.customCommands ?? {};
  const result = {} as Record<CommandSlot, string | null>;
  for (const slot of SLOTS) {
    const exp = overrides[slot]?.trim();
    result[slot] = exp ? (exp.toLowerCase() === 'skip' ? null : exp) : (params.isBrownfield ? (detected[slot] ?? null) : params.profile.commands[slot]);
  }
  return result;
}
