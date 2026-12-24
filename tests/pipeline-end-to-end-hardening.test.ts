import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectProjectCommands } from '../src/core/brownfield.js';
import { buildCodeReviewReport } from '../src/core/code-reviewer.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { executeDeployAdapter, verifyDeployedUrlHealth } from '../src/core/deploy-adapter.js';
import { commitAll, createReleaseTag, deleteReleaseTagAsync, ensureGitRepo, listReleaseTags } from '../src/core/git.js';
import { scanDestructiveMigrations } from '../src/core/migration-guard.js';
import { inspectPreLockTestContracts, inspectStageContractQuality } from '../src/core/orchestration/stage-contracts.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import { checkStackToolchainPreflight, resolveDefaultSandboxImage, runInSandbox } from '../src/core/sandbox.js';
import { buildTerminalExportFiles } from '../src/core/terminal-exporter.js';
import type { ProjectRecord, RunRecord } from '../src/core/types.js';
import { ProductionWatchdog } from '../src/core/watchdog.js';

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.FORGEFLOW_ALLOW_PRIVATE_URLS;
  delete process.env.FORGEFLOW_ALLOW_DEPLOY_DOWNGRADE;
  delete process.env.EXPO_TOKEN;
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function baseProject(ws: string, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: 'p-test',
    name: 'Hardening Test',
    slug: 'hardening-test',
    requirement: 'test app',
    requestedProfileId: 'web-fullstack',
    resolvedProfileId: 'web-fullstack',
    runnerId: 'builtin-sandbox',
    sandboxMode: 'host',
    sandboxImage: null,
    designMode: 'auto',
    designCreativity: 50,
    workspacePath: ws,
    repoUrl: null,
    gitDeliveryMode: 'direct-push',
    requirePrdGate: false,
    requireGate1: false,
    requireTestGate: false,
    requireGate2: false,
    maxRepairAttempts: 2,
    maxBudgetUsd: 5,
    customCommands: null,
    webhookUrl: null,
    canaryEnabled: false,
    freezeWindows: null,
    mobileTestTarget: 'auto',
    mobileDeviceEndpoint: null,
    mobileStrictRealDevice: false,
    deployTarget: 'local-sandbox',
    deployEndpoint: null,
    appStartCommand: null,
    appHealthPath: null,
    productionUrl: null,
    autoRollbackOnIncident: false,
    autoHotfixOnIncident: false,
    status: 'running',
    latestRunId: 'r-test',
    createdBy: 'test',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function baseRun(projectId = 'p-test'): RunRecord {
  return {
    id: 'r-test',
    projectId,
    iterationNo: 1,
    changeRequest: null,
    triggeredBy: 'test',
    status: 'running',
    currentStage: 'S6_DEPLOY_VERIFY',
    maxRepairAttempts: 2,
    maxBudgetUsd: 5,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    durationMs: 0,
    releaseTag: 'release/v1-test',
    branchName: null,
    prUrl: null,
    errorMessage: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
}

describe('Pipeline End-to-End Hardening (P0/P1/P2)', () => {
  it('enforces structured S1/S2 contracts including AC IDs, security section, API/DDL, and financial ledger terms', () => {
    const ws = makeTmp('ff-contract-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\n没有验收编号的模糊需求说明。\n');
    const s1Bad = inspectStageContractQuality({
      stageId: 'S1_PRD_STACK',
      workspacePath: ws,
      requirement: '金融交易与钱包结算系统',
      targetType: 'web',
    });
    expect(s1Bad.length).toBeGreaterThan(0);

    fs.writeFileSync(path.join(ws, '.pipeline/02-spec.md'), '# Spec\n仅有几句泛泛描述。\n');
    const s2Bad = inspectStageContractQuality({
      stageId: 'S2_ARCH_DB',
      workspacePath: ws,
      requirement: '金融交易与钱包结算系统',
      targetType: 'web',
    });
    expect(s2Bad.some((i) => i.includes('AC-1'))).toBe(true);
    expect(s2Bad.some((i) => i.includes('安全'))).toBe(true);
    expect(s2Bad.some((i) => i.includes('API') || i.includes('DDL'))).toBe(true);
    expect(s2Bad.some((i) => i.includes('financial-zero-trust-ledger'))).toBe(true);

    fs.writeFileSync(
      path.join(ws, '.pipeline/02-spec.md'),
      '# Spec\n- AC-1: GET /api/health\n## API & Schema\nCREATE TABLE ledger_entries (id TEXT);\n## Security\nParameterized SQL, Idempotency-Key, double-entry ledger, ACID transaction, audit trail.\n'
    );
    const s2Good = inspectStageContractQuality({
      stageId: 'S2_ARCH_DB',
      workspacePath: ws,
      requirement: '金融交易与钱包结算系统',
      targetType: 'web',
    });
    expect(s2Good).toEqual([]);
  });

  it('validates Maestro YAML, TypeScript, Go, and Rust test files before S3 test lock', () => {
    const badWs = makeTmp('ff-prelock-bad-');
    fs.mkdirSync(path.join(badWs, '.maestro'), { recursive: true });
    fs.mkdirSync(path.join(badWs, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(badWs, '.maestro/bad.yaml'), 'appId: com.demo.app\n---\n- bogusCommand: "unclosed\n');
    fs.writeFileSync(path.join(badWs, 'tests/bad.test.ts'), 'export const x: number = (((;\n');
    fs.writeFileSync(path.join(badWs, 'tests/bad_test.go'), 'package main\nfunc helper() { if true { \n');
    fs.writeFileSync(path.join(badWs, 'tests/bad_test.rs'), 'fn helper() { let a = 1; }\n');

    const bad = inspectPreLockTestContracts(badWs, [
      '.maestro/bad.yaml',
      'tests/bad.test.ts',
      'tests/bad_test.go',
      'tests/bad_test.rs',
    ]);
    expect(bad.some((e) => e.includes('bogusCommand'))).toBe(true);
    expect(bad.some((e) => e.includes('未闭合引号'))).toBe(true);
    expect(bad.some((e) => e.includes('tests/bad.test.ts'))).toBe(true);
    expect(bad.some((e) => e.includes('tests/bad_test.go'))).toBe(true);
    expect(bad.some((e) => e.includes('tests/bad_test.rs'))).toBe(true);

    const goodWs = makeTmp('ff-prelock-good-');
    fs.mkdirSync(path.join(goodWs, '.maestro'), { recursive: true });
    fs.mkdirSync(path.join(goodWs, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(goodWs, '.maestro/good.yaml'), 'appId: com.demo.app\n---\n- launchApp\n- assertVisible: "Home"\n');
    fs.writeFileSync(path.join(goodWs, 'tests/good.test.ts'), 'export const x: number = 42;\n');
    fs.writeFileSync(path.join(goodWs, 'tests/good_test.go'), 'package main\nfunc TestHealth(t *testing.T) {}\n');
    fs.writeFileSync(path.join(goodWs, 'tests/good_test.rs'), '#[test]\nfn test_ok() { assert_eq!(1, 1); }\n');

    const good = inspectPreLockTestContracts(goodWs, [
      '.maestro/good.yaml',
      'tests/good.test.ts',
      'tests/good_test.go',
      'tests/good_test.rs',
    ]);
    expect(good).toEqual([]);
  });

  it('closes quality-gate AC loopholes, allows static-mock sites without SQL, and scans .rs/.kt/.swift', () => {
    // 1. Empty AC in 02-spec.md must NOT get 100%
    const emptyAcWs = makeTmp('ff-empty-ac-');
    fs.mkdirSync(path.join(emptyAcWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(emptyAcWs, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(emptyAcWs, '.pipeline/02-spec.md'), '# Spec without AC ids\n');
    fs.writeFileSync(path.join(emptyAcWs, 'migrations/001.sql'), 'CREATE TABLE t (id TEXT);\n');
    const emptyScore = evaluateWorkspaceQuality(emptyAcWs, 'web');
    expect(emptyScore.acCoveragePercent).toBe(0);
    expect(emptyScore.passed).toBe(false);
    expect(emptyScore.blockers.some((b) => b.rule === 'MISSING_ACCEPTANCE_CRITERIA')).toBe(true);

    // 2. Filenames migrate.mjs / healthcheck.mjs must NOT bypass AC-1 / AC-4
    const bypassWs = makeTmp('ff-ac-bypass-');
    fs.mkdirSync(path.join(bypassWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(bypassWs, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(bypassWs, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(bypassWs, '.pipeline/02-spec.md'), '- AC-1: db init\n- AC-4: health probe\n');
    fs.writeFileSync(path.join(bypassWs, 'scripts/migrate.mjs'), '// migrate\n');
    fs.writeFileSync(path.join(bypassWs, 'scripts/healthcheck.mjs'), '// healthcheck\n');
    fs.writeFileSync(path.join(bypassWs, 'migrations/001.sql'), 'CREATE TABLE t (id TEXT);\n');
    const bypassScore = evaluateWorkspaceQuality(bypassWs, 'web');
    expect(bypassScore.missingAcIds).toEqual(['AC-1', 'AC-4']);

    // 3. Static-mock web showcase does NOT fail MISSING_DB_MIGRATION or MISSING_HEALTH_ENDPOINT
    const staticWs = makeTmp('ff-static-');
    fs.mkdirSync(path.join(staticWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(staticWs, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(staticWs, '.pipeline/stack.json'), JSON.stringify({ backendFramework: 'static-mock', databaseChoice: 'none' }));
    fs.writeFileSync(path.join(staticWs, '.pipeline/02-spec.md'), '- AC-1: hero renders\n');
    fs.writeFileSync(path.join(staticWs, 'tests/ui.test.mjs'), 'test("AC-1: hero", () => {});\n');
    const staticScore = evaluateWorkspaceQuality(staticWs, 'web');
    expect(staticScore.blockers.some((b) => b.rule === 'MISSING_DB_MIGRATION')).toBe(false);
    expect(staticScore.blockers.some((b) => b.rule === 'MISSING_HEALTH_ENDPOINT')).toBe(false);

    // 4. Scans .rs files for TODO/placeholder blockers
    fs.writeFileSync(path.join(staticWs, 'main.rs'), '// TODO: implement auth\nfn main() {}\n');
    const rustScore = evaluateWorkspaceQuality(staticWs, 'web');
    expect(rustScore.blockers.some((b) => b.file === 'main.rs' && b.rule === 'NO_PLACEHOLDER_TODO')).toBe(true);
  });

  it('hardens migration-guard against inline bypass, UNBOUNDED_UPDATE, DROP DATABASE, ALTER COLUMN, and JS/Python scripts', () => {
    const ws = makeTmp('ff-mig-guard-');
    fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'migrations/001.sql'),
      '-- forgeflow:allow-destructive\nDROP DATABASE prod;\nALTER TABLE accounts ALTER COLUMN balance TYPE INT;\nUPDATE accounts SET balance = 0;\n'
    );
    fs.writeFileSync(
      path.join(ws, 'migrations/002_script.mjs'),
      "export async function up(db) { await db.exec('UPDATE users SET role = \"admin\"'); }\n"
    );
    fs.writeFileSync(
      path.join(ws, 'migrations/003_alembic.py'),
      'def upgrade():\n    op.drop_table("ledger")\n'
    );

    const res = scanDestructiveMigrations(ws);
    expect(res.passed).toBe(false);
    const rules = new Set(res.findings.map((f) => `${f.file}:${f.rule}`));
    expect(rules.has('migrations/001.sql:DROP_DATABASE_OR_SCHEMA')).toBe(true);
    expect(rules.has('migrations/001.sql:DESTRUCTIVE_COLUMN_ALTER')).toBe(true);
    expect(rules.has('migrations/001.sql:UNBOUNDED_UPDATE')).toBe(true);
    expect(rules.has('migrations/002_script.mjs:UNBOUNDED_UPDATE')).toBe(true);
    expect(rules.has('migrations/003_alembic.py:DROP_TABLE')).toBe(true);
  });

  it('allows formally verified lossless SQLite atomic table/index rebuilds and comments while blocking every unsafe variant', () => {
    const safeWs = makeTmp('ff-mig-safe-rebuild-');
    fs.mkdirSync(path.join(safeWs, 'migrations'), { recursive: true });
    fs.writeFileSync(
      path.join(safeWs, 'migrations/003_reset_ledger_zero_delta.sql'),
      `-- Comment mentioning DROP TABLE should never trigger false positive
BEGIN IMMEDIATE;
CREATE TABLE ledger_entries_v3 (id TEXT PRIMARY KEY, entry_type TEXT NOT NULL);
INSERT INTO ledger_entries_v3 (id, entry_type)
SELECT id, entry_type FROM ledger_entries;
DROP TABLE ledger_entries;
ALTER TABLE ledger_entries_v3 RENAME TO ledger_entries;
DROP INDEX ledger_cursor_idx;
CREATE INDEX ledger_cursor_idx ON ledger_entries(id);
COMMIT;
`
    );
    expect(scanDestructiveMigrations(safeWs)).toEqual({ passed: true, findings: [] });

    const unsafeCases: Array<[string, string]> = [
      ['no-tx', 'CREATE TABLE tmp (id TEXT); INSERT INTO tmp SELECT id FROM ledger_entries; DROP TABLE ledger_entries; ALTER TABLE tmp RENAME TO ledger_entries;'],
      ['where-filter', 'BEGIN IMMEDIATE; CREATE TABLE tmp (id TEXT); INSERT INTO tmp SELECT id FROM ledger_entries WHERE 1=0; DROP TABLE ledger_entries; ALTER TABLE tmp RENAME TO ledger_entries; COMMIT;'],
      ['limit-filter', 'BEGIN IMMEDIATE; CREATE TABLE tmp (id TEXT); INSERT INTO tmp SELECT id FROM ledger_entries LIMIT 10; DROP TABLE ledger_entries; ALTER TABLE tmp RENAME TO ledger_entries; COMMIT;'],
      ['extra-drop', 'BEGIN IMMEDIATE; CREATE TABLE tmp (id TEXT); INSERT INTO tmp SELECT id FROM ledger_entries; DROP TABLE ledger_entries; DROP TABLE audit_logs; ALTER TABLE tmp RENAME TO ledger_entries; COMMIT;'],
      ['wrong-rename', 'BEGIN IMMEDIATE; CREATE TABLE tmp (id TEXT); INSERT INTO tmp SELECT id FROM ledger_entries; DROP TABLE ledger_entries; ALTER TABLE tmp RENAME TO other_table; COMMIT;'],
    ];
    for (const [name, sql] of unsafeCases) {
      const ws = makeTmp(`ff-mig-unsafe-${name}-`);
      fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'migrations/001.sql'), sql);
      const out = scanDestructiveMigrations(ws);
      expect(out.passed, `expected ${name} to be blocked`).toBe(false);
      expect(out.findings.some((f) => f.rule === 'DROP_TABLE'), `expected ${name} DROP_TABLE`).toBe(true);
    }
  });

  it('blocks unparseable AI review JSON and audits Rust/Go/Python/Swift security flaws', () => {
    const ws = makeTmp('ff-review-');
    fs.writeFileSync(path.join(ws, 'api.rs'), 'fn q(id: &str) { let s = format!("SELECT * FROM users WHERE id = {}", id); unsafe { } }\n');
    fs.writeFileSync(path.join(ws, 'svc.go'), 'func q(id string) { s := fmt.Sprintf("DELETE FROM users WHERE id=%s", id); _ = s }\n');
    fs.writeFileSync(path.join(ws, 'app.py'), 'import subprocess\nsubprocess.run(cmd, shell=True)\ncur.execute(f"SELECT * FROM t WHERE id={x}")\n');
    fs.writeFileSync(path.join(ws, 'Auth.swift'), 'UserDefaults.standard.set(accessToken, forKey: "user_token")\n');

    const detReport = buildCodeReviewReport({ workspacePath: ws, reviewerName: 'det', aiReviewRaw: '' });
    expect(detReport.aiParseFailed).toBe(false);
    expect(detReport.approved).toBe(false);
    expect(detReport.findings.some((f) => f.file === 'api.rs' && f.title.includes('SQL'))).toBe(true);
    expect(detReport.findings.some((f) => f.file === 'api.rs' && f.title.includes('unsafe'))).toBe(true);
    expect(detReport.findings.some((f) => f.file === 'svc.go' && f.title.includes('SQL'))).toBe(true);
    expect(detReport.findings.some((f) => f.file === 'app.py' && f.title.includes('shell=True'))).toBe(true);
    expect(detReport.findings.some((f) => f.file === 'Auth.swift' && f.title.includes('明文'))).toBe(true);

    // Clean workspace with malformed non-empty AI JSON must NOT silently pass
    const cleanWs = makeTmp('ff-review-clean-');
    fs.writeFileSync(path.join(cleanWs, 'ok.mjs'), 'export const ok = true;\n');
    const badJson = buildCodeReviewReport({ workspacePath: cleanWs, reviewerName: 'ai', aiReviewRaw: 'Sorry I cannot produce JSON right now.' });
    expect(badJson.aiParseFailed).toBe(true);
    expect(badJson.approved).toBe(false);
  });

  it('reports honest failures for missing Docker/EXPO_TOKEN, verifies deployed URL health, and deletes failed release tags', async () => {
    const ws = makeTmp('ff-deploy-');
    const dockerFail = await executeDeployAdapter({
      project: baseProject(ws, { deployTarget: 'docker-local' }),
      run: baseRun(),
      environment: 'production',
    });
    expect(dockerFail.ok).toBe(false);

    const easFail = await executeDeployAdapter({
      project: baseProject(ws, { deployTarget: 'eas-build' }),
      run: baseRun(),
      environment: 'production',
    });
    expect(easFail.ok).toBe(false);

    ensureGitRepo(ws);
    fs.writeFileSync(path.join(ws, 'a.txt'), 'v1');
    commitAll(ws, 'init');
    createReleaseTag(ws, 'release/v1-bad');
    expect(listReleaseTags(ws)).toContain('release/v1-bad');
    expect(await deleteReleaseTagAsync(ws, 'release/v1-bad')).toBe(true);
    expect(listReleaseTags(ws)).not.toContain('release/v1-bad');

    process.env.FORGEFLOW_ALLOW_PRIVATE_URLS = 'true';
    const srv = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, status: 'ok' }));
      } else if (req.url === '/bad-json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, status: 'degraded' }));
      } else {
        res.writeHead(500);
        res.end('boom');
      }
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    try {
      expect((await verifyDeployedUrlHealth(`http://127.0.0.1:${port}/ok`, { retries: 0 })).ok).toBe(true);
      expect((await verifyDeployedUrlHealth(`http://127.0.0.1:${port}/bad-json`, { retries: 0 })).ok).toBe(false);
      expect((await verifyDeployedUrlHealth(`http://127.0.0.1:${port}/err`, { retries: 0 })).ok).toBe(false);
    } finally {
      srv.close();
    }
  });

  it('maps multi-language sandbox images, runs preflight checks, and kills child process groups on timeout', async () => {
    const ws = makeTmp('ff-sandbox-');
    expect(resolveDefaultSandboxImage(ws, 'rust-axum')).toBe('rust:1.85-alpine');
    expect(resolveDefaultSandboxImage(ws, 'go-gin')).toBe('golang:1.23-alpine');
    expect(resolveDefaultSandboxImage(ws, 'python-fastapi')).toBe('python:3.12-slim');
    fs.writeFileSync(path.join(ws, 'go.mod'), 'module example.com/app\n');
    expect(resolveDefaultSandboxImage(ws)).toBe('golang:1.23-alpine');

    const preflight = checkStackToolchainPreflight({ workspacePath: ws, sandboxMode: 'host', backendFramework: 'rust-axum' });
    expect(typeof preflight.ok).toBe('boolean');

    const res = await runInSandbox({
      mode: 'host',
      cwd: ws,
      command: 'node -e "setTimeout(() => {}, 15000)" & wait',
      env: {},
      timeoutMs: 300,
    });
    expect(res.ok).toBe(false);
    expect(res.output).toContain('timed out');
  });

  it('exports compilable Tauri Rust crate files (Cargo.toml, build.rs, src/main.rs)', () => {
    const bundle = buildTerminalExportFiles({
      projectName: 'Vault Desk',
      slug: 'vault-desk',
      requirement: 'Desktop trading vault',
      terminalFormFactor: 'desktop',
      frontendFramework: 'tauri-desktop',
    });
    const map = new Map(bundle.files.map((f) => [f.path, f.content]));
    expect(map.get('src-tauri/Cargo.toml')).toContain('tauri =');
    expect(map.get('src-tauri/build.rs')).toContain('tauri_build::build()');
    expect(map.get('src-tauri/src/main.rs')).toContain('tauri::Builder::default()');
    expect(map.get('src-tauri/src/main.rs')).toContain('app_health');
  });

  it('handles watchdog redirects, JSON health contract checks, and disk persistence across restarts', async () => {
    process.env.FORGEFLOW_ALLOW_PRIVATE_URLS = 'true';
    let mode: 'redirect' | 'bad-json' = 'redirect';
    const srv = http.createServer((req, res) => {
      if (mode === 'redirect' && req.url === '/') {
        res.writeHead(302, { location: '/health' });
        res.end();
      } else if (req.url === '/health' && mode === 'redirect') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, status: 'unhealthy' }));
      }
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    const root = makeTmp('ff-wd-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const orch = new PipelineOrchestrator(db, new RunnerRegistry(), path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'WD Test',
      requirement: 'health monitor app',
      requestedProfileId: 'web-fullstack',
      runnerId: 'builtin-sandbox',
      productionUrl: `http://127.0.0.1:${port}/`,
      autoRollbackOnIncident: false,
      autoHotfixOnIncident: false,
    });
    fs.mkdirSync(proj.workspacePath, { recursive: true });
    try {
      const wd1 = new ProductionWatchdog(db, orch, { failureThreshold: 3 });
      const s1 = await wd1.probeProjectNow(proj.id);
      expect(s1.state).toBe('healthy');
      expect(s1.lastStatusCode).toBe(200);

      mode = 'bad-json';
      const s2 = await wd1.probeProjectNow(proj.id);
      expect(s2.state).toBe('degraded');
      expect(s2.consecutiveFailures).toBe(1);
      expect(s2.lastError).toContain('健康契约异常');

      // New instance simulates server restart and hydrates consecutiveFailures from disk
      const wd2 = new ProductionWatchdog(db, orch, { failureThreshold: 3 });
      expect(wd2.getStatus(proj.id)?.consecutiveFailures).toBe(1);
    } finally {
      db.close();
      srv.close();
    }
  });

  it('detects Bun lockfile, pnpm monorepo subpackages, and Makefile fallback in brownfield repos', () => {
    const bunWs = makeTmp('ff-bun-');
    fs.writeFileSync(path.join(bunWs, 'package.json'), JSON.stringify({ scripts: { test: 'bun test', build: 'bun build' } }));
    fs.writeFileSync(path.join(bunWs, 'bun.lockb'), '');
    expect(detectProjectCommands(bunWs)).toEqual({
      stack: 'node (bun)',
      commands: { test: 'bun run test', build: 'bun run build' },
    });

    const monoWs = makeTmp('ff-mono-');
    fs.writeFileSync(path.join(monoWs, 'package.json'), JSON.stringify({ private: true, scripts: {} }));
    fs.writeFileSync(path.join(monoWs, 'pnpm-lock.yaml'), '');
    fs.writeFileSync(path.join(monoWs, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    fs.mkdirSync(path.join(monoWs, 'apps/web'), { recursive: true });
    fs.writeFileSync(path.join(monoWs, 'apps/web/package.json'), JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'vitest', build: 'vite build' } }));
    expect(detectProjectCommands(monoWs)).toEqual({
      stack: 'node (pnpm monorepo)',
      commands: {
        typecheck: 'pnpm -r run typecheck',
        test: 'pnpm -r run test',
        build: 'pnpm -r run build',
      },
    });

    const mkWs = makeTmp('ff-mk-');
    fs.writeFileSync(path.join(mkWs, 'Makefile'), 'test:\n\techo ok\nbuild:\n\techo build\nlint:\n\techo lint\n');
    expect(detectProjectCommands(mkWs)).toEqual({
      stack: 'makefile',
      commands: { typecheck: 'make lint', test: 'make test', build: 'make build' },
    });
  });
});
