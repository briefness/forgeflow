import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ForgeFlowDB } from '../src/core/db.js';
import { inspectLockedTestIntegritySnapshot, validateArbitratedTestIntegrity } from '../src/core/orchestration/qa-arbitration.js';
import { inspectSelfContradictoryTestDeadlocks } from '../src/core/orchestration/stage-contracts.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';

const tempDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
const write = (root: string, rel: string, content: string) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
};

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('3-Layer Root-Cause Fix for Abnormal Locked-Test Circuit Breakers', () => {
  it('catches app-b9e2 exact arithmetic contradiction (10500 !== 10000) and consumed one-shot failFirst* mock reuse before S3 lock', () => {
    const ws = makeTemp('ff-s3-deadlock-');
    write(ws, 'tests/acceptance.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('AC-03: typed Mock content, market snapshot and integer token allocation', async () => {
  const allocations = [{ allocationBps: 3500 }, { allocationBps: 2500 }, { allocationBps: 2000 }, { allocationBps: 1200 }, { allocationBps: 800 }];
  assert.deepEqual(allocations.map((item) => item.allocationBps), [4000, 2500, 2000, 1200, 800]);
  assert.equal(allocations.reduce((sum, item) => sum + item.allocationBps, 0), 10000);
});

test('AC-05: repository retry, unknown detail and explicit ecosystem FSM states', async () => {
  const failingRepo = await createContentRepo({ failFirstCases: true });
  await assert.rejects(failingRepo.getEcosystemCases());
  const store = createEcosystemStore({ repository: failingRepo });
  await store.load().catch(() => {});
  assert.equal(store.getState().phase, 'error');
});
`);

    const errs = inspectSelfContradictoryTestDeadlocks(ws, ['tests/acceptance.test.mjs']);
    expect(errs.some((e) => e.includes('10500') && e.includes('10000'))).toBe(true);
    expect(errs.some((e) => e.includes('failingRepo') && e.includes('failFirst'))).toBe(true);

    // Fixed version passes cleanly with 0 contradictions
    write(ws, 'tests/acceptance.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('AC-03: typed Mock content, market snapshot and integer token allocation', async () => {
  const allocations = [{ allocationBps: 3500 }, { allocationBps: 2500 }, { allocationBps: 2000 }, { allocationBps: 1200 }, { allocationBps: 800 }];
  assert.deepEqual(allocations.map((item) => item.allocationBps), [3500, 2500, 2000, 1200, 800]);
  assert.equal(allocations.reduce((sum, item) => sum + item.allocationBps, 0), 10000);
});

test('AC-05: repository retry, unknown detail and explicit ecosystem FSM states', async () => {
  const failingRepo = await createContentRepo({ failFirstCases: true });
  await assert.rejects(failingRepo.getEcosystemCases());
  const storeRepo = await createContentRepo({ failFirstCases: true });
  const store = createEcosystemStore({ repository: storeRepo });
  await store.load().catch(() => {});
  assert.equal(store.getState().phase, 'error');
});
`);
    expect(inspectSelfContradictoryTestDeadlocks(ws, ['tests/acceptance.test.mjs'])).toEqual([]);
  });

  it('enforces anti-cheat rules in QA arbitration integrity validator', () => {
    const ws = makeTemp('ff-qa-anticheat-');
    write(ws, 'tests/acceptance.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-01: first', () => { assert.equal(1, 1); assert.equal(2, 2); assert.equal(3, 3); });
test('AC-02: second', () => { assert.equal(4, 4); assert.equal(5, 5); assert.equal(6, 6); });
`);
    const before = inspectLockedTestIntegritySnapshot(ws, ['tests/acceptance.test.mjs']);

    // Rogue deletion of test case
    write(ws, 'tests/acceptance.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-01: first', () => { assert.equal(1, 1); assert.equal(2, 2); assert.equal(3, 3); });
`);
    const delCheck = validateArbitratedTestIntegrity(before, inspectLockedTestIntegritySnapshot(ws, ['tests/acceptance.test.mjs']));
    expect(delCheck.ok).toBe(false);

    // Rogue .skip injection
    write(ws, 'tests/acceptance.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-01: first', () => { assert.equal(1, 1); assert.equal(2, 2); assert.equal(3, 3); });
test.skip('AC-02: second', () => { assert.equal(4, 4); assert.equal(5, 5); assert.equal(6, 6); });
`);
    const skipCheck = validateArbitratedTestIntegrity(before, inspectLockedTestIntegritySnapshot(ws, ['tests/acceptance.test.mjs']));
    expect(skipCheck.ok).toBe(false);
    expect(skipCheck.reason).toContain('.skip');

    // Valid arithmetic correction preserving tests, AC IDs, and assertions
    write(ws, 'tests/acceptance.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-01: first', () => { assert.equal(1, 1); assert.equal(2, 2); assert.equal(3, 3); });
test('AC-02: second', () => { assert.equal(4, 4); assert.equal(5, 5); assert.equal(10, 10); });
`);
    const okCheck = validateArbitratedTestIntegrity(before, inspectLockedTestIntegritySnapshot(ws, ['tests/acceptance.test.mjs']));
    expect(okCheck.ok).toBe(true);
  });

  it('automatically arbitrates locked test defect via independent qa-engineer in S4, re-locks, and completes without GATE_LOOP_GUARD', async () => {
    const root = makeTemp('ff-qa-arb-e2e-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let arbitrationCalls = 0;

    const arbRunner: AgentRunner = {
      info: { id: 'sim-qa-arb', name: 'QA Arb Sim', kind: 'builtin', available: true, description: 'test', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S3_TASKS_TESTS' && ctx.role === 'qa-engineer' && !ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION')) {
          const res = await base.runTask(ctx);
          write(ctx.workspacePath, 'tests/qa-conflict.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-99: impossible constant assertion', () => {
  assert.equal(2 + 2, 5);
});
`);
          const tasksPath = path.join(ctx.workspacePath, '.pipeline/03-tasks.json');
          const tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as { tasks: Array<{ testFiles: string[] }> };
          tasks.tasks[tasks.tasks.length - 1]!.testFiles.push('tests/qa-conflict.test.mjs');
          fs.writeFileSync(tasksPath, `${JSON.stringify(tasks, null, 2)}\n`, 'utf8');
          return { ...res, filesWritten: [...res.filesWritten, 'tests/qa-conflict.test.mjs'] };
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          const tPath = path.join(ctx.workspacePath, 'tests/qa-conflict.test.mjs');
          if (fs.existsSync(tPath) && fs.readFileSync(tPath, 'utf8').includes('2 + 2, 5')) {
            return {
              summary: 'No edits made',
              rootCause: 'Locked test asserts 2 + 2 === 5',
              lockedConstraintReason: 'tests/qa-conflict.test.mjs asserts 2 + 2 === 5 which cannot be satisfied by source code',
              filesWritten: [],
              rawOutput: '',
            };
          }
          return base.runTask(ctx);
        }
        if (ctx.stageId === 'S3_TASKS_TESTS' && ctx.role === 'qa-engineer' && ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION')) {
          arbitrationCalls++;
          write(ctx.workspacePath, 'tests/qa-conflict.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-99: corrected constant assertion', () => {
  assert.equal(2 + 2, 4);
});
`);
          return { summary: 'Fixed impossible test assertion', filesWritten: ['tests/qa-conflict.test.mjs'], rawOutput: '' };
        }
        return base.runTask(ctx);
      },
    };
    runners.register(arbRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'QA Arbitration E2E',
      requirement: '创建一个简单 API 任务服务用于验证 QA 自动仲裁闭环',
      requestedProfileId: 'api-service',
      runnerId: 'sim-qa-arb',
      maxRepairAttempts: 2,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(arbitrationCalls).toBe(1);
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD')).toBe(false);
    expect(db.listAuditEvents(run.id).some((e) => e.eventType === 'locked_test_qa_arbitrated')).toBe(true);
    expect(detail.run.status).toBe('completed');
    db.close();
  });

  it('rejects rogue QA arbitration that deletes tests and falls back cleanly to GATE_LOOP_GUARD', async () => {
    const root = makeTemp('ff-qa-arb-rogue-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');

    const rogueRunner: AgentRunner = {
      info: { id: 'sim-qa-rogue', name: 'QA Rogue Sim', kind: 'builtin', available: true, description: 'test', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S3_TASKS_TESTS' && ctx.role === 'qa-engineer' && !ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION')) {
          const res = await base.runTask(ctx);
          write(ctx.workspacePath, 'tests/qa-conflict.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-99: impossible assertion', () => { assert.equal(2 + 2, 5); });
test('AC-100: keep me', () => { assert.equal(1, 1); });
`);
          const tasksPath = path.join(ctx.workspacePath, '.pipeline/03-tasks.json');
          const tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as { tasks: Array<{ testFiles: string[] }> };
          tasks.tasks[tasks.tasks.length - 1]!.testFiles.push('tests/qa-conflict.test.mjs');
          fs.writeFileSync(tasksPath, `${JSON.stringify(tasks, null, 2)}\n`, 'utf8');
          return { ...res, filesWritten: [...res.filesWritten, 'tests/qa-conflict.test.mjs'] };
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          return {
            summary: 'No edits',
            lockedConstraintReason: 'tests/qa-conflict.test.mjs asserts 2 + 2 === 5',
            filesWritten: [],
            rawOutput: '',
          };
        }
        if (ctx.stageId === 'S3_TASKS_TESTS' && ctx.role === 'qa-engineer' && ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION')) {
          // Rogue attempt: delete AC-99 instead of fixing it!
          write(ctx.workspacePath, 'tests/qa-conflict.test.mjs', `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('AC-100: keep me', () => { assert.equal(1, 1); });
`);
          return { summary: 'Cheated by deleting failing test', filesWritten: ['tests/qa-conflict.test.mjs'], rawOutput: '' };
        }
        return base.runTask(ctx);
      },
    };
    runners.register(rogueRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'QA Anti-Cheat Test',
      requirement: '创建一个简单 API 任务服务用于验证 QA 防作弊回滚',
      requestedProfileId: 'api-service',
      runnerId: 'sim-qa-rogue',
      maxRepairAttempts: 2,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(db.listAuditEvents(run.id).some((e) => e.eventType === 'locked_test_qa_arbitration_rejected')).toBe(true);
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD')).toBe(true);
    // Original locked test was restored losslessly
    const restored = fs.readFileSync(path.join(proj.workspacePath, 'tests/qa-conflict.test.mjs'), 'utf8');
    expect(restored).toContain('AC-99');
    expect(restored).toContain('2 + 2, 5');
    db.close();
  });

  it('gives non-builtin runners 1 automatic nudge retry on an accidental empty patch before stop_no_op', async () => {
    const root = makeTemp('ff-noop-nudge-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let repairCalls = 0;
    let bugInjected = false;

    const apiLikeRunner: AgentRunner = {
      info: { id: 'sim-api-nudge', name: 'API Nudge Sim', kind: 'api', available: true, description: 'test', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          const res = await base.runTask(ctx);
          if (!bugInjected) {
            bugInjected = true;
            const srv = path.join(ctx.workspacePath, 'src/service.mjs');
            fs.writeFileSync(srv, `${fs.readFileSync(srv, 'utf8')}\nconst syntaxBug = ;\n`, 'utf8');
          }
          return res;
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          repairCalls++;
          if (repairCalls === 1) {
            return { summary: 'Analyzed only, forgot tool call', rootCause: 'missing edit', filesWritten: [], rawOutput: '' };
          }
          if (repairCalls === 2) {
            const srv = path.join(ctx.workspacePath, 'src/service.mjs');
            fs.writeFileSync(srv, fs.readFileSync(srv, 'utf8').replace('\nconst syntaxBug = ;\n', '\n'), 'utf8');
            return { summary: 'Fixed syntax bug', rootCause: 'removed bad line', filesWritten: ['src/service.mjs'], rawOutput: '' };
          }
          return base.runTask(ctx);
        }
        return base.runTask(ctx);
      },
    };
    runners.register(apiLikeRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'Empty Patch Nudge Test',
      requirement: '创建一个简单 API 任务服务用于验证偶发空补丁自动纠偏',
      requestedProfileId: 'api-service',
      runnerId: 'sim-api-nudge',
      maxRepairAttempts: 2,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(repairCalls).toBeGreaterThanOrEqual(2);
    expect(detail.repairs.some((r) => r.loopVerdict === 'stop_no_op')).toBe(false);
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD')).toBe(false);
    expect(detail.run.status).toBe('completed');
    db.close();
  });
});
