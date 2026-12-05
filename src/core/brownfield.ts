import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { StackProfile } from './profiles/types.js';

export type CommandSlot =
  | 'typecheck'
  | 'migrate'
  | 'test'
  | 'e2e'
  | 'build'
  | 'deploy'
  | 'healthcheck';

export type ProjectCustomCommands = Partial<Record<CommandSlot, string | null>>;

export interface BrownfieldBaseline {
  isBrownfield: boolean;
  baseCommitSha: string | null;
  detectedStack: string;
  detectedCommands: ProjectCustomCommands;
  recordedAt: string;
}

const BASELINE_FILE = '.pipeline/brownfield-baseline.json';
const COMMAND_SLOTS: readonly CommandSlot[] = [
  'typecheck',
  'migrate',
  'test',
  'e2e',
  'build',
  'deploy',
  'healthcheck',
];

const PROJECT_MANIFEST_FILES = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
];

export function validateSandboxImage(raw?: string | null): string | null {
  const clean = raw?.trim() || '';
  if (!clean) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,127}$/.test(clean) || clean.includes('..')) {
    throw new Error(
      '自定义沙箱镜像名称不合法（仅支持标准 Docker 镜像名，例如 python:3.12-slim、golang:1.23-alpine）'
    );
  }
  return clean;
}

export function sanitizeCustomCommands(
  raw?: ProjectCustomCommands | null
): ProjectCustomCommands | null {
  if (!raw || typeof raw !== 'object') return null;
  const cleaned: ProjectCustomCommands = {};
  let hasAny = false;
  for (const slot of COMMAND_SLOTS) {
    const val = raw[slot];
    if (val === undefined) continue;
    if (val === null) {
      cleaned[slot] = null;
      continue;
    }
    const str = String(val).trim();
    if (/[\r\n\0]/.test(str) || str.length > 400) {
      throw new Error(`自定义命令 (${slot}) 不合法（禁止换行/空字节且长度 <= 400）`);
    }
    if (str) {
      cleaned[slot] = str;
      hasAny = true;
    }
  }
  return hasAny ? cleaned : null;
}

export function hasExistingCodebase(workspacePath: string): boolean {
  if (!fs.existsSync(workspacePath)) return false;
  for (const manifest of PROJECT_MANIFEST_FILES) {
    if (fs.existsSync(path.join(workspacePath, manifest))) return true;
  }
  return false;
}

function detectNodePackageManager(workspacePath: string): 'pnpm' | 'yarn' | 'npm' {
  if (fs.existsSync(path.join(workspacePath, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(workspacePath, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

function runScriptCmd(pm: 'pnpm' | 'yarn' | 'npm', scriptName: string): string {
  if (pm === 'pnpm') return `pnpm run ${scriptName}`;
  if (pm === 'yarn') return `yarn ${scriptName}`;
  return `npm run ${scriptName}`;
}

/**
 * Automatically detects build/test/typecheck/e2e/migrate commands from an existing repository
 * across Node.js/TypeScript, Python, Go, Rust, and Java (Maven/Gradle) stacks.
 */
export function detectProjectCommands(workspacePath: string): {
  stack: string;
  commands: ProjectCustomCommands;
} {
  if (!fs.existsSync(workspacePath)) {
    return { stack: 'unknown', commands: {} };
  }

  // 1. Node.js / TypeScript
  const pkgPath = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      const pm = detectNodePackageManager(workspacePath);
      const commands: ProjectCustomCommands = {};

      if (scripts.typecheck) commands.typecheck = runScriptCmd(pm, 'typecheck');
      else if (scripts['type-check']) commands.typecheck = runScriptCmd(pm, 'type-check');
      else if (scripts.lint) commands.typecheck = runScriptCmd(pm, 'lint');

      if (scripts.migrate) commands.migrate = runScriptCmd(pm, 'migrate');
      else if (scripts['db:migrate']) commands.migrate = runScriptCmd(pm, 'db:migrate');

      if (scripts.test && !scripts.test.includes('no test specified')) {
        commands.test = runScriptCmd(pm, 'test');
      }

      if (scripts.e2e) commands.e2e = runScriptCmd(pm, 'e2e');
      else if (scripts['test:e2e']) commands.e2e = runScriptCmd(pm, 'test:e2e');

      if (scripts.build) commands.build = runScriptCmd(pm, 'build');
      if (scripts.deploy) commands.deploy = runScriptCmd(pm, 'deploy');
      if (scripts.healthcheck) commands.healthcheck = runScriptCmd(pm, 'healthcheck');

      return { stack: `node (${pm})`, commands };
    } catch {
      return { stack: 'node', commands: {} };
    }
  }

  // 2. Python
  if (
    fs.existsSync(path.join(workspacePath, 'pyproject.toml')) ||
    fs.existsSync(path.join(workspacePath, 'requirements.txt'))
  ) {
    return {
      stack: 'python',
      commands: {
        typecheck: 'python3 -m compileall -q .',
        test: 'pytest',
      },
    };
  }

  // 3. Go
  if (fs.existsSync(path.join(workspacePath, 'go.mod'))) {
    return {
      stack: 'go',
      commands: {
        typecheck: 'go vet ./...',
        test: 'go test ./...',
        build: 'go build ./...',
      },
    };
  }

  // 4. Rust
  if (fs.existsSync(path.join(workspacePath, 'Cargo.toml'))) {
    return {
      stack: 'rust',
      commands: {
        typecheck: 'cargo check',
        test: 'cargo test',
        build: 'cargo build',
      },
    };
  }

  // 5. Java (Maven / Gradle)
  if (fs.existsSync(path.join(workspacePath, 'pom.xml'))) {
    return {
      stack: 'java-maven',
      commands: {
        test: 'mvn -q test',
        build: 'mvn -q -DskipTests compile',
      },
    };
  }
  if (
    fs.existsSync(path.join(workspacePath, 'build.gradle')) ||
    fs.existsSync(path.join(workspacePath, 'build.gradle.kts'))
  ) {
    const gradleBin = fs.existsSync(path.join(workspacePath, 'gradlew')) ? './gradlew' : 'gradle';
    return {
      stack: 'java-gradle',
      commands: {
        test: `${gradleBin} test`,
        build: `${gradleBin} build -x test`,
      },
    };
  }

  return { stack: 'unknown', commands: {} };
}

function getHeadShaSafe(workspacePath: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workspacePath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function loadBrownfieldBaseline(workspacePath: string): BrownfieldBaseline | null {
  const filePath = path.join(workspacePath, BASELINE_FILE);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as BrownfieldBaseline;
  } catch {
    return null;
  }
}

/**
 * Records the initial commit SHA & auto-detected stack commands of an imported legacy repository
 * before ForgeFlow makes any edits, enabling accurate Diff-Only quality/security/mutation gates.
 */
export function captureBrownfieldBaseline(workspacePath: string): BrownfieldBaseline {
  const existing = loadBrownfieldBaseline(workspacePath);
  if (existing) return existing;

  const isBrownfield = hasExistingCodebase(workspacePath);
  const detected = detectProjectCommands(workspacePath);
  const baseline: BrownfieldBaseline = {
    isBrownfield,
    baseCommitSha: getHeadShaSafe(workspacePath),
    detectedStack: detected.stack,
    detectedCommands: detected.commands,
    recordedAt: new Date().toISOString(),
  };

  if (fs.existsSync(workspacePath)) {
    fs.mkdirSync(path.join(workspacePath, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(workspacePath, BASELINE_FILE),
      `${JSON.stringify(baseline, null, 2)}\n`,
      'utf8'
    );
  }
  return baseline;
}

/**
 * Computes the set of workspace-relative file paths modified or added since `baseCommitSha`
 * (including uncommitted working-tree edits and untracked files, excluding `.pipeline/`).
 */
export function getChangedFilesSinceBase(
  workspacePath: string,
  baseCommitSha: string | null
): string[] {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) return [];
  const changed = new Set<string>();
  const addLines = (out: string) => {
    for (const raw of out.split(/\r?\n/)) {
      const rel = raw.trim();
      if (!rel || rel.startsWith('.pipeline/') || rel === '.pipeline') continue;
      if (fs.existsSync(path.join(workspacePath, rel))) {
        changed.add(rel);
      }
    }
  };

  if (baseCommitSha) {
    try {
      addLines(
        execFileSync('git', ['diff', '--name-only', `${baseCommitSha}..HEAD`], {
          cwd: workspacePath,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
      );
    } catch {
      // Base SHA might not be reachable in shallow clone; continue with working tree diff
    }
  }

  try {
    addLines(
      execFileSync('git', ['diff', '--name-only', 'HEAD'], {
        cwd: workspacePath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    );
  } catch {
    // ignore if no HEAD yet
  }

  try {
    addLines(
      execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
        cwd: workspacePath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    );
  } catch {
    // ignore
  }

  return [...changed].sort();
}

/**
 * Resolves effective execution commands for a project:
 * 1. Explicit project-level `customCommands[slot]` (using `"skip"` to disable an optional gate)
 * 2. For brownfield legacy repos: auto-detected repo commands (omitting optional ForgeFlow starter scripts that don't exist)
 * 3. For greenfield ForgeFlow projects: built-in `profile.commands[slot]`
 */
export function resolveEffectiveCommands(params: {
  workspacePath: string;
  profile: StackProfile;
  customCommands?: ProjectCustomCommands | null;
  isBrownfield: boolean;
}): Record<CommandSlot, string | null> {
  const detected = params.isBrownfield ? detectProjectCommands(params.workspacePath).commands : {};
  const overrides = params.customCommands ?? {};
  const result = {} as Record<CommandSlot, string | null>;

  for (const slot of COMMAND_SLOTS) {
    const explicit = overrides[slot];
    if (explicit !== undefined && explicit !== null && explicit.trim() !== '') {
      result[slot] = explicit.trim().toLowerCase() === 'skip' ? null : explicit.trim();
      continue;
    }
    if (params.isBrownfield) {
      result[slot] = detected[slot] ?? null;
    } else {
      result[slot] = params.profile.commands[slot];
    }
  }
  return result;
}
