import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ForgeFlowDB } from '../src/core/db.js';
import { scanDestructiveMigrations } from '../src/core/migration-guard.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Anti-Loop Engine & Cloud/Team Unattended Controls', () => {
  it('stops immediately on no-op repair patch (stop_no_op) without wasting remaining attempts', async () => {
    const root = makeTempDir('ff-noop-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');

    const noopRunner: AgentRunner = {
      info: {
        id: 'sim-noop',
        name: 'No-Op Repair Sim',
        kind: 'builtin',
        available: true,
        description: 'Outputs commentary without modifying source files',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          return { summary: 'Thought about fixing it', rootCause: 'No code written', filesWritten: [], rawOutput: '' };
        }
        return base.runTask(ctx);
      },
    };
    runners.register(noopRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '空补丁防死循环测试',
      requirement: '测试空补丁立即熔断机制的网站项目',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-noop',
      maxRepairAttempts: 5,
      requireGate1: false,
      requireGate2: false,
    });

    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    // Stopped on attempt #1 instead of burning all 5 attempts!
    expect(detail.repairs.length).toBe(1);
    expect(detail.repairs[0]!.loopVerdict).toBe('stop_no_op');
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD')).toBe(true);
    db.close();
  });

  it('stops immediately on duplicate error fingerprint (stop_duplicate_error)', async () => {
    const root = makeTempDir('ff-duperr-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');

    const uselessPatchRunner: AgentRunner = {
      info: {
        id: 'sim-duperr',
        name: 'Duplicate Error Sim',
        kind: 'builtin',
        available: true,
        description: 'Changes comments without fixing the actual failing assertion',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          const file = path.join(ctx.workspacePath, 'src/domain.mjs');
          fs.appendFileSync(file, `\n// useless attempt ${ctx.repairContext?.attemptNo}\n`, 'utf8');
          return { summary: 'Added comment', rootCause: 'Comment tweak', filesWritten: ['src/domain.mjs'], rawOutput: '' };
        }
        return base.runTask(ctx);
      },
    };
    runners.register(uselessPatchRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '同错指纹防死循环测试',
      requirement: '测试相同错误指纹重复出现即熔断的网站系统',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-duperr',
      maxRepairAttempts: 5,
      requireGate1: false,
      requireGate2: false,
    });

    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(detail.repairs.length).toBe(1);
    expect(detail.repairs[0]!.loopVerdict).toBe('stop_duplicate_error');
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD')).toBe(true);
    db.close();
  });

  it('detects A -> B -> A state oscillation (stop_oscillation) via workspace state hashing', async () => {
    const { RepairLoopGuard } = await import('../src/core/anti-loop.js');
    const guard = new RepairLoopGuard('state_A');
    guard.recordInitialFailure('L2_TEST', 'Error Alpha');

    // Attempt 1 moves workspace to state_B with a different error Beta (allowed to continue)
    const r1 = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'Error Beta',
      rootCause: 'Fix Alpha',
      gitDiff: '+ fix alpha',
      postStateHash: 'state_B',
    });
    expect(r1.verdict).toBe('continue');

    // Attempt 2 reverts back to state_A (oscillation!) -> immediately stopped!
    const r2 = guard.evaluateAttempt({
      attemptNo: 2,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'Error Gamma',
      rootCause: 'Fix Beta by undoing Alpha',
      gitDiff: '- fix alpha',
      postStateHash: 'state_A',
    });
    expect(r2.verdict).toBe('stop_oscillation');
  });

  it('rejects runaway patch bloat via blast-radius guard (stop_blast_radius) and enforces code & product quality scorecard', async () => {
    const { RepairLoopGuard } = await import('../src/core/anti-loop.js');
    const { evaluateWorkspaceQuality } = await import('../src/core/quality-gate.js');

    const guard = new RepairLoopGuard('init_state', { maxFilesPerRepair: 2, maxLinesPerRepair: 20 });
    const hugeDiff = [
      'diff --git a/src/a.ts b/src/a.ts',
      ...Array.from({ length: 30 }, (_, i) => `+ const line${i} = ${i};`),
    ].join('\n');
    const res = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: null,
      nextError: null,
      rootCause: 'Rewrote entire file',
      gitDiff: hugeDiff,
      postStateHash: 'bloated_state',
    });
    expect(res.verdict).toBe('stop_blast_radius');

    // Quality gate catches TODO placeholder, empty catch {}, test.skip, and uncovered AC-99
    const badDir = makeTempDir('ff-bad-quality-');
    fs.mkdirSync(path.join(badDir, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(badDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(badDir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(badDir, '.pipeline/02-spec.md'), '- **AC-1**: init\n- **AC-99**: export csv\n');
    fs.writeFileSync(
      path.join(badDir, 'src/domain.mjs'),
      '// TODO: implement later\ntry { foo(); } catch (e) {}\n'
    );
    fs.writeFileSync(path.join(badDir, 'tests/acceptance.test.mjs'), 'test.skip("AC-1", () => {});\n');

    const badScore = evaluateWorkspaceQuality(badDir, 'web');
    expect(badScore.passed).toBe(false);
    expect(badScore.missingAcIds).toContain('AC-99');
    expect(badScore.blockers.some((b) => b.rule === 'NO_PLACEHOLDER_TODO')).toBe(true);
    expect(badScore.blockers.some((b) => b.rule === 'NO_SWALLOWED_ERRORS')).toBe(true);
    expect(badScore.blockers.some((b) => b.rule === 'NO_SKIPPED_TESTS')).toBe(true);
  });

  it('reverts syntax regression (revert_regression), injects episodic memory, and lets next attempt succeed', async () => {
    const root = makeTempDir('ff-regress-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let seenEpisodicMemory = '';

    const regressThenFixRunner: AgentRunner = {
      info: {
        id: 'sim-regress',
        name: 'Regress Then Fix Sim',
        kind: 'builtin',
        available: true,
        description: 'Breaks syntax on attempt 1, then fixes cleanly on attempt 2 using episodic memory',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          if (ctx.repairContext?.attemptNo === 1) {
            const file = path.join(ctx.workspacePath, 'src/domain.mjs');
            fs.appendFileSync(file, '\nconst broken_syntax = (((;\n', 'utf8');
            return { summary: 'Introduced syntax error', rootCause: 'Bad edit', filesWritten: ['src/domain.mjs'], rawOutput: '' };
          }
          seenEpisodicMemory = ctx.repairContext?.previousAttemptsDigest ?? '';
          return base.runTask(ctx);
        }
        return base.runTask(ctx);
      },
    };
    runners.register(regressThenFixRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '倒退回滚与记忆注入测试',
      requirement: '测试门禁倒退自动回滚并注入失败记忆后修复成功的网站',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-regress',
      maxRepairAttempts: 4,
      requireGate1: false,
      requireGate2: false,
    });

    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(detail.run.status).toBe('completed');
    expect(detail.repairs.length).toBe(2);
    expect(detail.repairs[0]!.loopVerdict).toBe('revert_regression');
    expect(detail.repairs[1]!.passed).toBe(true);
    expect(seenEpisodicMemory).toContain('PREVIOUS REPAIR ATTEMPTS');
    expect(seenEpisodicMemory).toContain('Bad edit');
    db.close();
  });

  it('trips stop_stagnation after 3 consecutive revert_regression/revert_band_aid attempts and resets on continue', async () => {
    const { RepairLoopGuard } = await import('../src/core/anti-loop.js');
    const guard = new RepairLoopGuard('s0');
    const initFp = guard.recordInitialFailure('L3_E2E', 'Initial E2E failure');

    // Attempt 1: regression revert (does not clobber lastErrorFingerprint)
    const r1 = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L3_E2E',
      nextLayer: 'L2_TEST',
      nextError: 'Temporary regression 1',
      rootCause: 'Bad patch 1',
      gitDiff: '+ const a = 1;',
      postStateHash: 's1',
    });
    expect(r1.verdict).toBe('revert_regression');

    // Attempt 2: band-aid revert (streak = 2)
    const r2 = guard.evaluateAttempt({
      attemptNo: 2,
      previousLayer: 'L3_E2E',
      nextLayer: 'L3_E2E',
      nextError: 'Still failing',
      rootCause: 'Band-aid try',
      gitDiff: '+ // @ts-ignore\n+ const b = 2;',
      postStateHash: 's2',
    });
    expect(r2.verdict).toBe('revert_band_aid');

    // Attempt 3: another regression revert -> trips stop_stagnation (streak = 3)
    const r3 = guard.evaluateAttempt({
      attemptNo: 3,
      previousLayer: 'L3_E2E',
      nextLayer: 'L2_TEST',
      nextError: 'Temporary regression 2',
      rootCause: 'Bad patch 3',
      gitDiff: '+ const c = 3;',
      postStateHash: 's3',
    });
    expect(r3.verdict).toBe('stop_stagnation');

    // Verify a forward 'continue' resets the streak so 2 more reverts don't trip it
    const g2 = new RepairLoopGuard('r0');
    g2.recordInitialFailure('L3_E2E', 'Start failure');
    expect(g2.evaluateAttempt({
      attemptNo: 1, previousLayer: 'L3_E2E', nextLayer: 'L2_TEST', nextError: 'Reg 1',
      rootCause: 'p1', gitDiff: '+ x = 1;', postStateHash: 'r1',
    }).verdict).toBe('revert_regression');
    expect(g2.evaluateAttempt({
      attemptNo: 2, previousLayer: 'L3_E2E', nextLayer: 'L2_TEST', nextError: 'Reg 2',
      rootCause: 'p2', gitDiff: '+ x = 2;', postStateHash: 'r2',
    }).verdict).toBe('revert_regression');
    // Forward progress to a different L3 error resets consecutiveRevertStreak
    const cont = g2.evaluateAttempt({
      attemptNo: 3, previousLayer: 'L3_E2E', nextLayer: 'L3_E2E', nextError: 'Brand new E2E error',
      rootCause: 'p3', gitDiff: '+ x = 3;', postStateHash: 'r3',
    });
    expect(cont.verdict).toBe('continue');
    expect(cont.errorFingerprint).not.toBe(initFp);
    // Subsequent single regression reverts cleanly (not immediately stopped)
    expect(g2.evaluateAttempt({
      attemptNo: 4, previousLayer: 'L3_E2E', nextLayer: 'L2_TEST', nextError: 'Reg 3',
      rootCause: 'p4', gitDiff: '+ x = 4;', postStateHash: 'r4',
    }).verdict).toBe('revert_regression');

    // Hydrated trailing reverts also trip stop_stagnation on the next revert
    const g3 = new RepairLoopGuard('h0');
    g3.hydrateFromPersistedAttempts([
      { attemptNo: 1, gateLayer: 'L3_E2E', errorFingerprint: 'fp1', errorSummary: 'rev1', rootCause: 'c1', loopVerdict: 'revert_band_aid' },
      { attemptNo: 2, gateLayer: 'L3_E2E', errorFingerprint: 'fp1', errorSummary: 'rev2', rootCause: 'c2', loopVerdict: 'revert_regression' },
    ]);
    expect(g3.evaluateAttempt({
      attemptNo: 3, previousLayer: 'L3_E2E', nextLayer: 'L2_TEST', nextError: 'Reg hydrated',
      rootCause: 'c3', gitDiff: '+ y = 1;', postStateHash: 'h1',
    }).verdict).toBe('stop_stagnation');
  });

  it('blocks destructive SQL DDL in migrations and rejects inline AI comment bypass by default', () => {
    const dir = makeTempDir('ff-sql-');
    fs.mkdirSync(path.join(dir, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'migrations/002_drop.sql'), 'DROP TABLE items;\n', 'utf8');
    const bad = scanDestructiveMigrations(dir);
    expect(bad.passed).toBe(false);
    expect(bad.findings[0]!.rule).toBe('DROP_TABLE');

    fs.writeFileSync(
      path.join(dir, 'migrations/002_drop.sql'),
      '-- forgeflow:allow-destructive\nDROP TABLE legacy_tmp;\n',
      'utf8'
    );
    // Inline comments must NOT silently bypass GATE_DESTRUCTIVE_SQL
    const stillBlocked = scanDestructiveMigrations(dir);
    expect(stillBlocked.passed).toBe(false);
    expect(stillBlocked.findings[0]!.rule).toBe('DROP_TABLE');

    const legacyAllowed = scanDestructiveMigrations(dir, { allowLegacyCommentBypass: true });
    expect(legacyAllowed.passed).toBe(true);
  });

  it('delivers unattended Webhook alerts on completion and enforces Team Multi-User RBAC', async () => {
    const receivedWebhooks: { body: Record<string, unknown>; sig: string | undefined }[] = [];
    const webhookServer = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        receivedWebhooks.push({
          body: JSON.parse(raw) as Record<string, unknown>,
          sig: req.headers['x-forgeflow-signature'] as string | undefined,
        });
        res.writeHead(200);
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
    const whPort = (webhookServer.address() as { port: number }).port;
    process.env.FORGEFLOW_WEBHOOK_SECRET = 'test_hmac_secret';

    const root = makeTempDir('ff-team-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'team.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
      enforceTeamAuth: true,
      maxConcurrency: 1,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const apiPort = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${apiPort}`;

    try {
      // Unauthenticated request must be rejected with 401
      const unauth = await fetch(`${base}/api/projects`);
      expect(unauth.status).toBe(401);

      // Bootstrap first Team Admin
      const adminBoot = (await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Alice Admin', password: 'Password123!' }),
      }).then((r) => r.json())) as { token: string };
      expect(adminBoot.token).toMatch(/^ff_tok_/);

      // Admin creates developer & viewer accounts
      await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminBoot.token}` },
        body: JSON.stringify({ username: 'dev1', displayName: 'Bob Dev', password: 'Password123!', role: 'developer' }),
      });
      await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminBoot.token}` },
        body: JSON.stringify({ username: 'auditor', displayName: 'Carol Viewer', password: 'Password123!', role: 'viewer' }),
      });

      const viewerLogin = (await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'auditor', password: 'Password123!' }),
      }).then((r) => r.json())) as { token: string };

      const devLogin = (await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'dev1', password: 'Password123!' }),
      }).then((r) => r.json())) as { token: string };

      // Viewer cannot create projects (403 Forbidden)
      const forbidden = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${viewerLogin.token}` },
        body: JSON.stringify({
          name: 'Viewer Denied',
          requirement: '尝试越权创建的网站项目',
          requestedProfileId: 'auto',
          runnerId: 'builtin-sandbox',
        }),
      });
      expect(forbidden.status).toBe(403);

      // Developer creates unattended project with Webhook
      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${devLogin.token}` },
        body: JSON.stringify({
          name: '云端无人值守服务',
          requirement: '通过开发者账号发起的无人值守全栈数据库网站',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          webhookUrl: `http://127.0.0.1:${whPort}/hook`,
          requireGate1: false,
          requireGate2: false,
        }),
      }).then((r) => r.json())) as { project: { createdBy: string }; run: { id: string; triggeredBy: string } };

      expect(created.project.createdBy).toBe('dev1 (developer)');
      expect(created.run.triggeredBy).toBe('dev1 (developer)');

      await app.orchestrator.waitForRunIdle(created.run.id);
      // Give async webhook delivery a tick
      await new Promise((r) => setTimeout(r, 150));

      expect(receivedWebhooks.length).toBeGreaterThanOrEqual(1);
      expect(receivedWebhooks[0]!.body.event).toBe('run_completed');
      expect(receivedWebhooks[0]!.sig).toMatch(/^sha256=/);

      // Viewer CAN read run detail & export report
      const readRes = await fetch(`${base}/api/runs/${created.run.id}`, {
        headers: { authorization: `Bearer ${viewerLogin.token}` },
      });
      expect(readRes.status).toBe(200);
    } finally {
      delete process.env.FORGEFLOW_WEBHOOK_SECRET;
      webhookServer.close();
      app.server.close();
      app.db.close();
    }
  });

  it('defers shared acceptance tests across multi-slice S4, allows 463-line 1-file repairs, and resumes cleanly after GATE_LOOP_GUARD approval', async () => {
    const root = makeTempDir('ff-multislice-loopguard-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    const coderCalls: string[] = [];

    const multiSliceRunner: AgentRunner = {
      info: {
        id: 'sim-multislice-loop',
        name: 'Multi-Slice & LoopGuard Resume Sim',
        kind: 'builtin',
        available: true,
        description: 'Tests multi-slice S4 deferral, 463-line 1-file fix, and GATE_LOOP_GUARD checkpoint resume',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S3_TASKS_TESTS') {
          const res = await base.runTask(ctx);
          const acFile = path.join(ctx.workspacePath, 'tests/acceptance.test.mjs');
          const acOrig = fs.readFileSync(acFile, 'utf8');
          fs.writeFileSync(
            acFile,
            `import { getMarketTick } from '../src/market-feed.mjs';\n${acOrig}\ntest('AC-4: TASK-02 market feed export works', () => { assert.equal(getMarketTick().symbol, 'BTCUSDT'); });\n`,
            'utf8'
          );
          const tasks = [
            {
              id: 'TASK-01',
              title: '基础行情核心模块',
              scope: 'backend',
              description: '实现基础存储与核心行情结构',
              acceptanceCriteria: ['AC-1', 'AC-2'],
              testFiles: ['tests/acceptance.test.mjs'],
            },
            {
              id: 'TASK-02',
              title: '实时盘口聚合输出',
              scope: 'backend',
              description: '导出 getMarketTick 供全量验收测试调用',
              acceptanceCriteria: ['AC-3', 'AC-4'],
              testFiles: ['tests/acceptance.test.mjs'],
            },
          ];
          fs.writeFileSync(
            path.join(ctx.workspacePath, '.pipeline/03-tasks.json'),
            `${JSON.stringify({ iterationNo: ctx.iterationNo, tasks }, null, 2)}\n`,
            'utf8'
          );
          return res;
        }

        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          coderCalls.push(ctx.slice?.id ?? 'UNKNOWN');
          if (ctx.slice?.id === 'TASK-01') {
            const res = await base.runTask(ctx);
            const brokenLines = [
              '/** Core market helpers for TASK-01. */',
              ...Array.from({ length: 118 }, (_, i) => `export const coreMetric${i} = ${i};`),
              'export const truncatedCall = (',
            ];
            fs.writeFileSync(
              path.join(ctx.workspacePath, 'src/market-core.mjs'),
              `${brokenLines.join('\n')}\n`,
              'utf8'
            );
            return { ...res, filesWritten: [...res.filesWritten, 'src/market-core.mjs'] };
          }

          const brokenFeedLines = [
            '/** Real-time market feed module for TASK-02. */',
            ...Array.from({ length: 448 }, (_, i) => `const feedSlot${i} = ${i};`),
            'export function getMarketTick( {',
          ];
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'src/market-feed.mjs'),
            `${brokenFeedLines.join('\n')}\n`,
            'utf8'
          );
          return {
            summary: 'Drafted TASK-02 market-feed.mjs',
            filesWritten: ['src/market-feed.mjs'],
            rawOutput: '',
          };
        }

        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          if (ctx.slice?.id === 'TASK-01') {
            // 120 deleted + 343 added = 463 diff lines in 1 file (must pass <= 800 limit cleanly!)
            const fixedCoreLines = [
              '/** Core market helpers for TASK-01 (healed full-file replacement). */',
              ...Array.from({ length: 341 }, (_, i) => `export const healedCoreMetric${i} = ${i};`),
              'export function readCoreStatus() { return "ready"; }',
            ];
            fs.writeFileSync(
              path.join(ctx.workspacePath, 'src/market-core.mjs'),
              `${fixedCoreLines.join('\n')}\n`,
              'utf8'
            );
            return {
              summary: 'ROOT_CAUSE: Completed truncated src/market-core.mjs module cleanly',
              rootCause: 'Completed truncated src/market-core.mjs module cleanly',
              filesWritten: ['src/market-core.mjs'],
              rawOutput: 'ROOT_CAUSE: Completed truncated src/market-core.mjs module cleanly',
            };
          }

          if (ctx.repairContext?.gateLayer === 'L2_TEST') {
            // Post-approval L2_TEST repair: patch domain.mjs AND rewrite 460 lines (~900 diff lines > 800 default, <= 2400 approved limit!)
            const basePatch = await base.runTask(ctx);
            const expandedFeedLines = [
              '/** Real-time market feed module for TASK-02 (post-approval expanded v2). */',
              ...Array.from({ length: 455 }, (_, i) => `const approvedFeedSlot${i} = ${i};`),
              '/** Returns latest ticker snapshot for BTCUSDT. */',
              'export function getMarketTick() {',
              "  return { symbol: 'BTCUSDT', price: 96500 + approvedFeedSlot0 };",
              '}',
            ];
            fs.writeFileSync(
              path.join(ctx.workspacePath, 'src/market-feed.mjs'),
              `${expandedFeedLines.join('\n')}\n`,
              'utf8'
            );
            return {
              ...basePatch,
              filesWritten: [...basePatch.filesWritten, 'src/market-feed.mjs'],
            };
          }

          // TASK-02 L1_STATIC: 450 deleted + 440 added = 890 diff lines (> 800 default limit -> triggers GATE_LOOP_GUARD once,
          // while advancing L1_STATIC -> L2_TEST so checkpoint is preserved!)
          const fixedFeedLines = [
            '/** Real-time market feed module for TASK-02 (complete verified implementation). */',
            ...Array.from({ length: 435 }, (_, i) => `const verifiedFeedSlot${i} = ${i};`),
            '/** Returns latest ticker snapshot for BTCUSDT. */',
            'export function getMarketTick() {',
            "  return { symbol: 'BTCUSDT', price: 96500 + verifiedFeedSlot0 };",
            '}',
          ];
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'src/market-feed.mjs'),
            `${fixedFeedLines.join('\n')}\n`,
            'utf8'
          );
          return {
            summary: 'ROOT_CAUSE: Fixed syntax and exported getMarketTick in src/market-feed.mjs',
            rootCause: 'Fixed syntax and exported getMarketTick in src/market-feed.mjs',
            filesWritten: ['src/market-feed.mjs'],
            rawOutput: 'ROOT_CAUSE: Fixed syntax and exported getMarketTick in src/market-feed.mjs',
          };
        }

        return base.runTask(ctx);
      },
    };
    runners.register(multiSliceRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '多切片行情官网验证',
      requirement: '包含行情看板与记录管理的全栈虚拟币官网',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-multislice-loop',
      maxRepairAttempts: 3,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    // 1. TASK-01 passed its 463-line 1-file repair without false stop_blast_radius and deferred acceptance-test to TASK-02;
    //    TASK-02's 890-line repair paused at GATE_LOOP_GUARD while preserving forward progress!
    const detailAtGate = orch.getRunDetail(run.id)!;
    expect(detailAtGate.run.status).toBe('waiting_gate');
    expect(coderCalls).toEqual(['TASK-01', 'TASK-02']);
    const pendingGate = detailAtGate.gates.find(
      (g) => g.gateKey === 'GATE_LOOP_GUARD' && g.status === 'pending'
    );
    expect(pendingGate).toBeDefined();
    expect(pendingGate!.description).toContain('已保留该推进基线');

    // 2. Approving GATE_LOOP_GUARD resumes from .pipeline/s4-progress.json WITHOUT re-running fullstack-coder!
    orch.resolveGate(pendingGate!.id, 'approve');
    await orch.waitForRunIdle(run.id);

    const finalDetail = orch.getRunDetail(run.id)!;
    expect(
      finalDetail.gates.filter((g) => g.status === 'pending').map((g) => `${g.gateKey}: ${g.description}`).join(' | ')
    ).toBe('');
    expect(finalDetail.run.status).toBe('completed');
    expect(coderCalls).toEqual(['TASK-01', 'TASK-02']);
    db.close();
  });

  it('enforces causal fault localization, reverts band-aid patches, stops whack-a-mole file thrashing, coalesces 8 micro-slices to 3, and preserves attempt counts across resume', async () => {
    const {
      RepairLoopGuard,
      diagnoseCausalFaultContext,
    } = await import('../src/core/anti-loop.js');
    const { parseStructuredJson } = await import('../src/core/runners/api-runner.js');

    // 1. Causal Fault Localization pinpoints exact file:line, import/export contract mismatches & AC specs
    const diagWs = makeTempDir('ff-causal-diag-');
    fs.mkdirSync(path.join(diagWs, 'src'), { recursive: true });
    fs.mkdirSync(path.join(diagWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(diagWs, 'src/market.mjs'),
      'export function seedMarket() {}\nexport const queryTickers = () => [];\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(diagWs, 'src/server.mjs'),
      "import http from 'node:http';\nimport { seedMarket, getOrderBook } from './market.mjs';\nexport function boot() { return getOrderBook(); }\n",
      'utf8'
    );
    fs.writeFileSync(
      path.join(diagWs, '.pipeline/02-spec.md'),
      '- **AC-4**: Order book depth endpoint must return top 20 bids and asks.\n',
      'utf8'
    );

    const causal = diagnoseCausalFaultContext(
      diagWs,
      'L2_TEST',
      `SyntaxError: The requested module './market.mjs' does not provide an export named 'getOrderBook'\n  at file://${diagWs}/src/server.mjs:2:22\n  Failed requirement AC-4`
    );
    expect(causal).toContain('Fault Site: src/server.mjs:2');
    expect(causal).toContain('>>    2 | import { seedMarket, getOrderBook }');
    expect(causal).toContain('CONTRACT_MISMATCH: src/server.mjs imports { getOrderBook } from src/market.mjs');
    expect(causal).toContain('exports: [ seedMarket, queryTickers ]');
    expect(causal).toContain('**AC-4**: Order book depth endpoint');

    // 2. Orphaned merge conflict markers inside <<<FILE>>> blocks are rejected before touching disk
    expect(() =>
      parseStructuredJson(
        [
          'SUMMARY: Bad merge block',
          '<<<FILE: src/server.mjs>>>',
          'const a = 1;',
          '=======',
          'const a = 2;',
          '>>>>>>> REPLACE',
          '<<<END_FILE>>>',
        ].join('\n')
      )
    ).toThrow(/CORRUPTED_CONFLICT_MARKERS/);

    // 3. Anti-Band-Aid guard rejects @ts-ignore / empty catch {} / backend setTimeout sleep hacks even when nextLayer === null!
    const bandAidGuard = new RepairLoopGuard('state-0');
    bandAidGuard.recordInitialFailure('L2_TEST', 'Error: order validation failed');
    const bandAidEval = bandAidGuard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: null,
      nextError: null,
      rootCause: 'Swallowed exception to make test green',
      gitDiff: [
        'diff --git a/src/orders.mjs b/src/orders.mjs',
        '+  try { validateOrder(o); } catch (e) {}',
      ].join('\n'),
      postStateHash: 'state-bandaid',
    });
    expect(bandAidEval.verdict).toBe('revert_band_aid');
    expect(bandAidGuard.formatEpisodicMemory()).toContain('BAND_AID_REJECTED');

    // 4. Lateral whack-a-mole stagnation guard stops 3 consecutive same-layer symptom shifts on the same file
    const thrashGuard = new RepairLoopGuard('thrash-0');
    thrashGuard.recordInitialFailure('L2_TEST', 'AC-1 failed: expected 200 got 500');
    const t1 = thrashGuard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'AC-2 failed: balance mismatch',
      rootCause: 'tweaked orders 1',
      gitDiff: 'diff --git a/src/orders.mjs b/src/orders.mjs\n+const x = 1;',
      postStateHash: 'thrash-1',
    });
    expect(t1.verdict).toBe('continue');
    const t2 = thrashGuard.evaluateAttempt({
      attemptNo: 2,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'AC-3 failed: status mismatch',
      rootCause: 'tweaked orders 2',
      gitDiff: 'diff --git a/src/orders.mjs b/src/orders.mjs\n+const x = 2;',
      postStateHash: 'thrash-2',
    });
    expect(t2.verdict).toBe('continue');
    const t3 = thrashGuard.evaluateAttempt({
      attemptNo: 3,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'AC-4 failed: fee mismatch',
      rootCause: 'tweaked orders 3',
      gitDiff: 'diff --git a/src/orders.mjs b/src/orders.mjs\n+const x = 3;',
      postStateHash: 'thrash-3',
    });
    expect(t3.verdict).toBe('stop_stagnation');

    // 5. End-to-end Orchestrator: coalesces 8 micro-slices -> 3 milestones & preserves attempt counter across network-crash resume
    const root = makeTempDir('ff-coalesce-resume-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    const seenCoderSlices: string[] = [];
    let simulatedTransientDrop = false;

    runners.register({
      info: {
        id: 'sim-8slice-bounded',
        name: '8-Slice Coalesce & Bounded Resume Sim',
        kind: 'builtin',
        available: true,
        description: 'Verifies micro-slice coalescing, band-aid auto-revert, and persistent attempt counter across resume',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S3_TASKS_TESTS') {
          const res = await base.runTask(ctx);
          const eightMicroSlices = Array.from({ length: 8 }, (_, idx) => ({
            id: `TASK-0${idx + 1}`,
            title: `微切片模块 #${idx + 1}`,
            scope: 'backend',
            description: `子功能 ${idx + 1}`,
            acceptanceCriteria: ['AC-1', 'AC-2', 'AC-3'],
            testFiles: ['tests/acceptance.test.mjs'],
          }));
          fs.writeFileSync(
            path.join(ctx.workspacePath, '.pipeline/03-tasks.json'),
            `${JSON.stringify({ iterationNo: ctx.iterationNo, tasks: eightMicroSlices }, null, 2)}\n`,
            'utf8'
          );
          return res;
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          seenCoderSlices.push(ctx.slice?.id ?? 'UNKNOWN');
          return base.runTask(ctx);
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          if (ctx.repairContext?.attemptNo === 1) {
            // Attempt 1 tries a forbidden empty-catch band-aid -> orchestrator must auto-revert it!
            const domPath = path.join(ctx.workspacePath, 'src/domain.mjs');
            fs.appendFileSync(domPath, '\ntry { JSON.parse("{}"); } catch (e) {}\n', 'utf8');
            return {
              summary: 'Added empty catch band-aid',
              rootCause: 'Tried swallowing error',
              filesWritten: ['src/domain.mjs'],
              rawOutput: '',
            };
          }
          if (ctx.repairContext?.attemptNo === 2 && !simulatedTransientDrop) {
            // Simulate a network interruption mid-run before attempt 2 completes
            simulatedTransientDrop = true;
            throw new Error('fetch failed');
          }
          // On resume, attemptNo MUST continue at 2 (NOT reset to 1!) and episodic memory must contain BAND_AID_REJECTED!
          expect(ctx.repairContext?.attemptNo).toBe(2);
          expect(ctx.repairContext?.previousAttemptsDigest ?? '').toContain('BAND_AID_REJECTED');
          return base.runTask(ctx);
        }
        return base.runTask(ctx);
      },
    });

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '八切片收敛与防无限修复验证',
      requirement: '包含行情与交易闭环的模块化网站',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-8slice-bounded',
      maxRepairAttempts: 3,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    // Failed once on simulated transient 'fetch failed' after coalescing 8 slices -> 3 milestones and reverting Attempt #1's band-aid
    const interruptedDetail = orch.getRunDetail(run.id)!;
    expect(interruptedDetail.run.status).toBe('failed');
    expect(seenCoderSlices).toHaveLength(3);
    expect(interruptedDetail.repairs).toHaveLength(1);
    expect(interruptedDetail.repairs[0]!.loopVerdict).toBe('revert_band_aid');

    // Resume continues directly at Attempt #2 with full episodic memory and finishes cleanly!
    orch.resumeRun(run.id);
    await orch.waitForRunIdle(run.id);

    const doneDetail = orch.getRunDetail(run.id)!;
    expect(doneDetail.run.errorMessage).toBeNull();
    expect(doneDetail.run.status).toBe('completed');
    expect(seenCoderSlices).toHaveLength(3);
    expect(doneDetail.repairs).toHaveLength(2);
    expect(doneDetail.repairs[1]!.attemptNo).toBe(2);
    expect(doneDetail.repairs[1]!.passed).toBe(true);
    db.close();
  });

  it('hashes only failing TAP blocks (zero false-positive stop_duplicate_error) and auto-traces failing test regex targets', async () => {
    const {
      diagnoseCausalFaultContext,
      extractFocusedFailureLog,
      normalizeErrorFingerprint,
      RepairLoopGuard,
    } = await import('../src/core/anti-loop.js');
    const { validateFileWriteIntegrity } = await import('../src/core/runners/api-runner.js');

    // 1. Long passing AC-1 TAP header (>1000 chars) must NEVER mask progress from (AC-2 + AC-5 failing) -> (only AC-5 failing)
    const longPassingPrefix = [
      'TAP version 13',
      '# (node:46770) ExperimentalWarning: SQLite is an experimental feature',
      ...Array.from(
        { length: 12 },
        (_, i) =>
          `    # Subtest: AC-1: cold-start wallet dashboard check #${i + 1}\n    ok ${i + 1} - AC-1: cold-start wallet dashboard check #${i + 1}\n      ---\n      duration_ms: 0.42\n      type: 'test'\n      ...`
      ),
      'ok 1 - AC-1: cold-start wallet dashboard',
    ].join('\n');
    expect(longPassingPrefix.length).toBeGreaterThan(1000);

    const failAc2AndAc5 = [
      longPassingPrefix,
      '    # Subtest: AC-2: repositories use cursor predicates and no deep OFFSET pagination',
      '    not ok 2 - AC-2: repositories use cursor predicates and no deep OFFSET pagination',
      '      ---',
      "      location: '/tmp/ws/tests/acceptance.test.mjs:61:3'",
      "      error: 'The input was expected to not match the regular expression /\\\\bOFFSET\\\\b/i'",
      '      ...',
      '    # Subtest: AC-5: SQL statements do not interpolate untrusted values',
      '    not ok 3 - AC-5: SQL statements do not interpolate untrusted values',
      '      ---',
      "      location: '/tmp/ws/tests/acceptance.test.mjs:139:3'",
      "      error: 'backend/src/store.mjs has interpolated SQL'",
      '      ...',
    ].join('\n');

    const failOnlyAc5 = [
      longPassingPrefix,
      '    ok 2 - AC-2: repositories use cursor predicates and no deep OFFSET pagination',
      '    # Subtest: AC-5: SQL statements do not interpolate untrusted values',
      '    not ok 3 - AC-5: SQL statements do not interpolate untrusted values',
      '      ---',
      "      location: '/tmp/ws/tests/acceptance.test.mjs:139:3'",
      "      error: 'backend/src/store.mjs has interpolated SQL'",
      '      ...',
    ].join('\n');

    const focusedBefore = extractFocusedFailureLog(failAc2AndAc5);
    const focusedAfter = extractFocusedFailureLog(failOnlyAc5);
    expect(focusedBefore).toContain('not ok 2 - AC-2');
    expect(focusedBefore).toContain('not ok 3 - AC-5');
    expect(focusedBefore).not.toContain('ok 1 - AC-1');
    expect(focusedAfter).not.toContain('not ok 2 - AC-2');
    expect(focusedAfter).toContain('not ok 3 - AC-5');

    const fpBefore = normalizeErrorFingerprint('L2_TEST', failAc2AndAc5);
    const fpAfter = normalizeErrorFingerprint('L2_TEST', failOnlyAc5);
    expect(fpBefore).not.toBe(fpAfter);

    const guard = new RepairLoopGuard('state_0');
    guard.recordInitialFailure('L2_TEST', failAc2AndAc5);
    const verdict = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: failOnlyAc5,
      rootCause: 'Removed OFFSET word from repository doc comment',
      gitDiff: 'diff --git a/backend/src/repositories/transactions.mjs b/backend/src/repositories/transactions.mjs\n- * no OFFSET\n+ * cursor only',
      postStateHash: 'state_1',
    });
    expect(verdict.verdict).toBe('continue');

    // 2. Claude-style deterministic fault tracing automatically inspects read('...') targets inside failing tests
    const ws = makeTempDir('ff-causal-regex-');
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'backend/src/repositories'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'backend/src/repositories/transactions.mjs'),
      '/**\n * Keyset pagination only.\n * There are no OFFSET scans here.\n */\nexport function listTx() { return []; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'tests/acceptance.test.mjs'),
      `import assert from 'node:assert/strict';\nimport fs from 'node:fs';\nconst read = (p) => fs.readFileSync(p, 'utf8');\ntest('AC-2: no deep OFFSET', () => {\n  const source = read('backend/src/repositories/transactions.mjs');\n  assert.doesNotMatch(source, /\\bOFFSET\\b/i);\n});\n`,
      'utf8'
    );
    const trace = diagnoseCausalFaultContext(
      ws,
      'L2_TEST',
      `not ok 2 - AC-2: no deep OFFSET\n  ---\n  location: '${ws}/tests/acceptance.test.mjs:4:1'\n  ...`
    );
    expect(trace).toContain('FORBIDDEN_MATCH in backend/src/repositories/transactions.mjs');
    expect(trace).toContain('L3: * There are no OFFSET scans here.');

    // 3. Anti-truncation guard blocks destructive module wipes (e.g. 120-line store.mjs -> 8-line stub)
    const bigStore = [
      'export function openMobileDb() { return {}; }',
      'export function createRecord() { return {}; }',
      'export function listRecords() { return []; }',
      ...Array.from({ length: 45 }, (_, i) => `const line${i} = ${i};`),
    ].join('\n');
    fs.writeFileSync(path.join(ws, 'backend/src/store.mjs'), bigStore, 'utf8');
    const truncErr = validateFileWriteIntegrity(
      ws,
      'backend/src/store.mjs',
      'export function openMobileDb() { return {}; }\n'
    );
    expect(truncErr).toContain('TRUNCATED_MODULE_OVERWRITE');
    expect(truncErr).toContain('createRecord');
  });

  it('propagates secondary project settings to paused run and auto-unblocks GATE_BUDGET_EXCEEDED without re-running completed stage', async () => {
    const root = makeTempDir('ff-live-budget-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    const stageCalls: Record<string, number> = {};

    runners.register({
      info: { id: 'sim-budget', name: 'Budget Sim', kind: 'builtin', available: true, description: 'Reports cost per stage', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        stageCalls[ctx.stageId] = (stageCalls[ctx.stageId] ?? 0) + 1;
        const res = await base.runTask(ctx);
        const cost = ctx.stageId === 'S3_TASKS_TESTS' ? 5.2854 : 0.4;
        return { ...res, usage: { inputTokens: 1000, outputTokens: 500, estimatedCostUsd: cost } };
      },
    });

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '二次配置预算热生效测试',
      requirement: '测试预算熔断后二次上调预算立即生效的网站系统',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-budget',
      maxRepairAttempts: 3,
      maxBudgetUsd: 5,
      requireGate1: false,
      requireGate2: false,
    });

    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const paused = orch.getRunDetail(run.id)!;
    expect(paused.run.status).toBe('waiting_gate');
    expect(paused.stages.find((s) => s.stageId === 'S3_TASKS_TESTS')?.status).toBe('completed');
    expect(stageCalls.S3_TASKS_TESTS).toBe(1);
    const budgetGate = paused.gates.find((g) => g.gateKey === 'GATE_BUDGET_EXCEEDED' && g.status === 'pending');
    expect(budgetGate).toBeDefined();

    orch.updateProjectSettings(proj.id, { maxBudgetUsd: 30, maxRepairAttempts: 6 });
    await orch.waitForRunIdle(run.id);

    const finished = orch.getRunDetail(run.id)!;
    expect(finished.run.maxBudgetUsd).toBe(30);
    expect(finished.run.maxRepairAttempts).toBe(6);
    expect(finished.gates.find((g) => g.id === budgetGate!.id)?.status).toBe('approved');
    expect(stageCalls.S3_TASKS_TESTS).toBe(1);
    expect(finished.run.status).toBe('completed');
    db.close();
  });

  it('grants budget headroom on manual GATE_BUDGET_EXCEEDED approval and advances past completed stage without re-tripping', async () => {
    const root = makeTempDir('ff-manual-budget-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    const stageCalls: Record<string, number> = {};

    runners.register({
      info: { id: 'sim-budget-manual', name: 'Manual Budget Sim', kind: 'builtin', available: true, description: 'Reports cost per stage', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        stageCalls[ctx.stageId] = (stageCalls[ctx.stageId] ?? 0) + 1;
        const res = await base.runTask(ctx);
        const cost = ctx.stageId === 'S3_TASKS_TESTS' ? 5.2854 : 0.35;
        return { ...res, usage: { inputTokens: 1000, outputTokens: 500, estimatedCostUsd: cost } };
      },
    });

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '手动放行预算熔断测试',
      requirement: '测试手动放行预算熔断后自动扩容且不重复执行已完成阶段',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-budget-manual',
      maxRepairAttempts: 3,
      maxBudgetUsd: 5,
      requireGate1: false,
      requireGate2: false,
    });

    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const paused = orch.getRunDetail(run.id)!;
    const budgetGate = paused.gates.find((g) => g.gateKey === 'GATE_BUDGET_EXCEEDED' && g.status === 'pending')!;
    expect(budgetGate).toBeDefined();
    expect(stageCalls.S3_TASKS_TESTS).toBe(1);

    orch.resolveGate(budgetGate.id, 'approve', '临时放行继续');
    await orch.waitForRunIdle(run.id);

    const finished = orch.getRunDetail(run.id)!;
    expect(finished.run.maxBudgetUsd).toBeGreaterThan(5.2854);
    expect(stageCalls.S3_TASKS_TESTS).toBe(1);
    expect(finished.gates.filter((g) => g.gateKey === 'GATE_BUDGET_EXCEEDED')).toHaveLength(1);
    expect(finished.run.status).toBe('completed');
    db.close();
  });

  it('reconciles already-desynced run budget/repair limits on getRunDetail and recoverInterruptedRuns', async () => {
    const root = makeTempDir('ff-desync-budget-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    const stageCalls: Record<string, number> = {};

    runners.register({
      info: { id: 'sim-desync', name: 'Desync Sim', kind: 'builtin', available: true, description: 'Tracks stage calls', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        stageCalls[ctx.stageId] = (stageCalls[ctx.stageId] ?? 0) + 1;
        const res = await base.runTask(ctx);
        const cost = ctx.stageId === 'S3_TASKS_TESTS' ? 5.2854 : 0.2;
        return { ...res, usage: { inputTokens: 800, outputTokens: 400, estimatedCostUsd: cost } };
      },
    });

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: '存量预算失配对账测试',
      requirement: '测试项目配置已为30但运行记录仍停留在5时的自动对账与放行',
      requestedProfileId: 'web-fullstack',
      runnerId: 'sim-desync',
      maxRepairAttempts: 3,
      maxBudgetUsd: 5,
      requireGate1: false,
      requireGate2: false,
    });

    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    // Simulate historical desync: projects table updated directly while runs table stayed at $5 / 3
    db.updateProjectSettings(proj.id, { maxBudgetUsd: 30, maxRepairAttempts: 5 });
    expect(db.getRun(run.id)!.maxBudgetUsd).toBe(5);

    const detailBefore = orch.getRunDetail(run.id)!;
    expect(detailBefore.run.maxBudgetUsd).toBe(30);
    expect(detailBefore.run.maxRepairAttempts).toBe(5);

    // Also verify startup reconciliation handles stale rows
    db.updateRun(run.id, { maxBudgetUsd: 5, maxRepairAttempts: 2 });
    orch.recoverInterruptedRuns();
    expect(db.getRun(run.id)!.maxBudgetUsd).toBe(30);
    expect(db.getRun(run.id)!.maxRepairAttempts).toBe(5);

    const budgetGate = detailBefore.gates.find((g) => g.gateKey === 'GATE_BUDGET_EXCEEDED' && g.status === 'pending')!;
    orch.resolveGate(budgetGate.id, 'approve', '放行');
    await orch.waitForRunIdle(run.id);

    const finished = orch.getRunDetail(run.id)!;
    expect(stageCalls.S3_TASKS_TESTS).toBe(1);
    expect(finished.run.status).toBe('completed');
    db.close();
  });
});
