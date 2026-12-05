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

  it('blocks destructive SQL DDL in migrations unless explicitly annotated', () => {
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
    const allowed = scanDestructiveMigrations(dir);
    expect(allowed.passed).toBe(true);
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
});
