import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectProjectCommands,
  getChangedFilesSinceBase,
  resolveEffectiveCommands,
  validateSandboxImage,
} from '../src/core/brownfield.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { runIncrementalMutationTesting } from '../src/core/mutation-tester.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import { scanWorkspaceSecurity } from '../src/core/security.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Brownfield Legacy Repository Support (Auto-Detect Commands, Diff-Only Gates, Git-Diff Mutation, Sandbox Image)', () => {
  it('1. Auto-detects native commands across Node (pnpm/npm), Python, Go, Rust, and Java + supports overrides and sandboxImage validation', () => {
    const nodeWs = makeTempDir('ff-bf-node-');
    fs.writeFileSync(path.join(nodeWs, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    fs.writeFileSync(
      path.join(nodeWs, 'package.json'),
      JSON.stringify({
        name: 'legacy-portal',
        scripts: {
          typecheck: 'tsc --noEmit',
          test: 'vitest run',
          build: 'vite build',
          'db:migrate': 'prisma migrate deploy',
        },
      })
    );
    const nodeDet = detectProjectCommands(nodeWs);
    expect(nodeDet.stack).toBe('node (pnpm)');
    expect(nodeDet.commands).toEqual({
      typecheck: 'pnpm run typecheck',
      migrate: 'pnpm run db:migrate',
      test: 'pnpm run test',
      build: 'pnpm run build',
    });

    // Explicit override + "skip" disables optional command
    const resolved = resolveEffectiveCommands({
      workspacePath: nodeWs,
      profile: webFullstackProfile,
      isBrownfield: true,
      customCommands: { test: 'pnpm test:unit', typecheck: 'skip' },
    });
    expect(resolved.test).toBe('pnpm test:unit');
    expect(resolved.typecheck).toBeNull();
    expect(resolved.build).toBe('pnpm run build');
    expect(resolved.e2e).toBeNull();

    // Python
    const pyWs = makeTempDir('ff-bf-py-');
    fs.writeFileSync(path.join(pyWs, 'pyproject.toml'), '[project]\nname = "billing"\n');
    expect(detectProjectCommands(pyWs)).toEqual({
      stack: 'python',
      commands: { typecheck: 'python3 -m compileall -q .', test: 'pytest' },
    });

    // Go
    const goWs = makeTempDir('ff-bf-go-');
    fs.writeFileSync(path.join(goWs, 'go.mod'), 'module example.com/orders\n');
    expect(detectProjectCommands(goWs)).toEqual({
      stack: 'go',
      commands: { typecheck: 'go vet ./...', test: 'go test ./...', build: 'go build ./...' },
    });

    // Rust & Java
    const rsWs = makeTempDir('ff-bf-rs-');
    fs.writeFileSync(path.join(rsWs, 'Cargo.toml'), '[package]\nname = "engine"\n');
    expect(detectProjectCommands(rsWs).commands.test).toBe('cargo test');

    const javaWs = makeTempDir('ff-bf-java-');
    fs.writeFileSync(path.join(javaWs, 'pom.xml'), '<project></project>');
    expect(detectProjectCommands(javaWs).commands.test).toBe('mvn -q test');

    // Sandbox image validation
    expect(validateSandboxImage('python:3.12-slim')).toBe('python:3.12-slim');
    expect(validateSandboxImage('ghcr.io/company/go-ci:1.23')).toBe('ghcr.io/company/go-ci:1.23');
    expect(() => validateSandboxImage('node:22; rm -rf /')).toThrow(/不合法/);
  });

  it('2. Diff-Only Quality & Security Gates ignore untouched legacy debt while strictly blocking newly introduced defects + Git-Diff Mutation targets arbitrary legacy paths', async () => {
    const ws = makeTempDir('ff-bf-diff-');
    fs.mkdirSync(path.join(ws, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

    // Pre-existing dirty legacy file with TODO, @ts-ignore, empty catch, and eval()
    fs.writeFileSync(
      path.join(ws, 'lib/ancient-debt.mjs'),
      [
        '// TODO: rewrite ancient module someday',
        '// @ts-ignore legacy shim',
        'export function oldRun(x) { try { return eval(x); } catch {} }',
        '',
      ].join('\n')
    );

    // Real business logic file in a non-standard directory (`lib/pricing.mjs`, NOT `src/domain.mjs`)
    const pricingFile = path.join(ws, 'lib/pricing.mjs');
    fs.writeFileSync(
      pricingFile,
      [
        'export function calcDiscount(amount, isVip) {',
        '  if (!amount) throw new Error("INVALID_AMOUNT");',
        '  if (amount >= 100 && isVip) return true;',
        '  return false;',
        '}',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(ws, 'tests/pricing.test.mjs'),
      [
        'import assert from "node:assert/strict";',
        'import { calcDiscount } from "../lib/pricing.mjs";',
        'assert.throws(() => calcDiscount(0, true));',
        'assert.equal(calcDiscount(120, true), true);',
        'assert.equal(calcDiscount(50, true), false);',
        '',
      ].join('\n')
    );

    git(ws, ['init', '-b', 'main']);
    git(ws, ['config', 'user.email', 'legacy@company.test']);
    git(ws, ['config', 'user.name', 'Legacy Dev']);
    git(ws, ['add', '.']);
    git(ws, ['commit', '-m', 'chore: legacy repo baseline']);
    const baseSha = git(ws, ['rev-parse', 'HEAD']);

    // Modify ONLY `lib/pricing.mjs` cleanly
    const updatedPricing = [
      'export function calcDiscount(amount, isVip) {',
      '  if (!amount) throw new Error("INVALID_AMOUNT");',
      '  if (amount >= 100 && isVip) return true;',
      '  return false;',
      '}',
      '// clean comment added in iteration',
      '',
    ].join('\n');
    fs.writeFileSync(pricingFile, updatedPricing);

    const changed = getChangedFilesSinceBase(ws, baseSha);
    expect(changed).toEqual(['lib/pricing.mjs']);

    // Diff-Only Security & Quality PASS despite untouched `lib/ancient-debt.mjs`!
    const secClean = scanWorkspaceSecurity(ws, { changedFilesOnly: changed });
    expect(secClean.passed).toBe(true);

    const qualClean = evaluateWorkspaceQuality(ws, 'web', {
      changedFilesOnly: changed,
      isBrownfield: true,
    });
    expect(qualClean.passed).toBe(true);
    expect(qualClean.blockers).toHaveLength(0);
    expect(qualClean.warnings.some((w) => w.rule.startsWith('LEGACY_') && w.file === 'lib/ancient-debt.mjs')).toBe(
      true
    );

    // Git-Diff Mutation Testing automatically targets modified `lib/pricing.mjs` and kills mutants!
    const mut = await runIncrementalMutationTesting(ws, 'node tests/pricing.test.mjs', 4, {
      changedFiles: changed,
    });
    expect(mut.report.totalMutants).toBeGreaterThanOrEqual(2);
    expect(mut.report.details.every((d) => d.file === 'lib/pricing.mjs')).toBe(true);
    expect(mut.report.passed).toBe(true);
    expect(fs.readFileSync(pricingFile, 'utf8')).toBe(updatedPricing);

    // Now if AI introduces a NEW `// TODO` or hardcoded secret into the modified file -> STRICTLY BLOCKED!
    fs.writeFileSync(pricingFile, `${updatedPricing}// TODO: finish later\n`);
    const qualBad = evaluateWorkspaceQuality(ws, 'web', {
      changedFilesOnly: changed,
      isBrownfield: true,
    });
    expect(qualBad.passed).toBe(false);
    expect(qualBad.blockers.some((b) => b.file === 'lib/pricing.mjs' && b.rule === 'NO_PLACEHOLDER_TODO')).toBe(
      true
    );
  });

  it('3. Full S1-S6 Pipeline completes end-to-end on a dirty imported legacy Git repo using native scripts & Diff-Only gates', async () => {
    const root = makeTempDir('ff-bf-e2e-');
    const bareRepo = path.join(root, 'legacy-origin.git');
    const seedDir = path.join(root, 'seed');

    fs.mkdirSync(bareRepo, { recursive: true });
    git(bareRepo, ['init', '--bare', '-b', 'main']);

    fs.mkdirSync(path.join(seedDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(seedDir, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(seedDir, 'package.json'),
      JSON.stringify(
        {
          name: 'company-legacy-service',
          type: 'module',
          scripts: {
            test: 'node tests/calc.test.mjs',
            build: 'node -e "console.log(\'legacy build ok\')"',
          },
        },
        null,
        2
      )
    );
    // Untouched legacy debt file (would fail greenfield full-repo gates!)
    fs.writeFileSync(
      path.join(seedDir, 'lib/old-helper.mjs'),
      '// TODO: legacy debt\nexport function unused() { try { return eval("1"); } catch {} }\n'
    );
    fs.writeFileSync(
      path.join(seedDir, 'lib/calc.mjs'),
      'export function addTax(price) {\n  if (!price) throw new Error("bad");\n  return Math.round(price * 1.1);\n}\n'
    );
    fs.writeFileSync(
      path.join(seedDir, 'tests/calc.test.mjs'),
      'import assert from "node:assert/strict";\nimport { addTax } from "../lib/calc.mjs";\nassert.throws(() => addTax(0));\nassert.equal(addTax(100), 110);\n'
    );

    git(seedDir, ['init', '-b', 'main']);
    git(seedDir, ['config', 'user.email', 'team@company.test']);
    git(seedDir, ['config', 'user.name', 'Company Team']);
    git(seedDir, ['add', '.']);
    git(seedDir, ['commit', '-m', 'init legacy repo']);
    git(seedDir, ['remote', 'add', 'origin', bareRepo]);
    git(seedDir, ['push', '-u', 'origin', 'main']);

    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const orch = new PipelineOrchestrator(db, new RunnerRegistry(), path.join(root, 'ws'));

    const project = orch.createProject({
      name: 'Company Legacy Service',
      requirement: '在存量旧仓库中完成增量需求验证与上线发布',
      requestedProfileId: 'api-service',
      runnerId: 'builtin-sandbox',
      repoUrl: `file://${bareRepo}`,
      sandboxImage: 'node:22-alpine',
      requireGate1: false,
      requireGate2: false,
    });
    expect(project.sandboxImage).toBe('node:22-alpine');

    const run = orch.startRun(project.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(detail.run.status, detail.run.errorMessage ?? '').toBe('completed');
    expect(detail.run.releaseTag).toMatch(/^release\/v1-/);
    // Did NOT scaffold greenfield starter files into the legacy repo
    expect(fs.existsSync(path.join(project.workspacePath, 'src/repository.mjs'))).toBe(false);
    // Recorded brownfield detection audit & ran native legacy test/build commands
    expect(detail.events.some((e) => e.eventType === 'brownfield_detected')).toBe(true);
    expect(
      detail.events.some(
        (e) => e.eventType === 'command_passed' && e.message.includes('npm run test')
      )
    ).toBe(true);
    expect(
      detail.qualityScorecard?.warnings.some((w) => w.file === 'lib/old-helper.mjs' && w.rule.startsWith('LEGACY_'))
    ).toBe(true);

    await orch.shutdown();
    db.close();
  }, 45_000);
});
