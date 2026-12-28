import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ACCEPTANCE_SCENARIOS_FILE, runAcceptanceScenarios } from '../src/core/acceptance-runner.js';
import {
  diagnoseCausalFaultContext,
  extractGateFailureMetrics,
  extractSalientErrorExcerpt,
  isBlastRadiusExceeded,
  RepairLoopGuard,
  summarizeDiffForEpisodicMemory,
} from '../src/core/anti-loop.js';
import type { CodeReviewReport } from '../src/core/code-reviewer.js';
import { buildCodeReviewReport } from '../src/core/code-reviewer.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { inspectMissingStageDeliverables, inspectSelfContradictoryTestDeadlocks } from '../src/core/orchestration/stage-contracts.js';
import { computeS5FailureFingerprint } from '../src/core/orchestration/stage-handlers.js';
import { orderSlicesByDependencyTier } from '../src/core/orchestration/stage-s4-heal.js';
import {
  inspectPreLockTestContracts,
  resolveWorkspaceAuthBoundary,
  validateMaestroYamlContent,
} from '../src/core/orchestration/test-contract-validators.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { getProfileById } from '../src/core/profiles/registry.js';
import { extractPrototypeDesignSystemFromStrings, promoteDesignPrototypeToExpoRn } from '../src/core/design/mobile-prototype-promotion.js';
import { runFinancialLedgerPack, runRbacIdorPack } from '../src/core/qa/domain-risk-packs.js';
import { bootWorkspaceServer, runRuntimeVerification } from '../src/core/runtime-verifier.js';
import { runMiniProgramVerification } from '../src/core/qa/terminal-verifiers.js';
import { compileVirtualDeviceSurfaceHtml } from '../src/core/qa/virtual-device-surface.js';
import { buildSafeSubprocessEnv, withNodeTestDiagnosticOptions } from '../src/core/security.js';
import { parseMaestroStepsExtended } from '../src/core/qa/maestro-flow-engine.js';
import { compileExpoRnWorkspaceToHtml, transpileTsxModuleToCommonJs } from '../src/core/qa/rn-web-compiler.js';
import type { QualityScorecard } from '../src/core/quality-gate.js';
import { buildStagePrompt } from '../src/core/runners/cli-runner.js';
import { LiveStreamLogBuffer } from '../src/core/runners/llm-transport.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import {
  buildToolLoopTurnGuidance,
  executeWorkspaceTool,
  extractToolCheckFailureReason,
  normalizeTestNameFilterPattern,
  prioritizeTestFailuresForAgent,
  runToolUseCodingLoop,
} from '../src/core/runners/tool-agent-loop.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';
import type { BootedTargetApp, RuntimeVerificationReport } from '../src/core/runtime-verifier.js';
import { parseActivityLog } from '../web/src/lib/log-parser.js';

const tmpDirs: string[] = [];

function mkWs(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-cb-root-'));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Deterministic Root-Cause Fixes for False-Positive Circuit Breakers', () => {
  it('1. prevents RN-Web virtual device INSECURE_TRANSPORT crash when mobile code wraps EXPO_PUBLIC_API_URL in assertSecureTransportUrl', () => {
    const ws = mkWs({});
    const mobileProfile = getProfileById('mobile-expo')!;
    mobileProfile.scaffold(ws, {
      projectName: 'BTC交易平台',
      slug: 'btc-1b39',
      requirement: '原生移动 App：BTC交易平台',
    });

    const financeApiTs = `
      import { assertSecureTransportUrl } from '../security/runtime-guard';
      export const API_BASE = assertSecureTransportUrl(
        process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:4000'
      );
    `;
    fs.mkdirSync(path.join(ws, 'app/src/data'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'app/src/data/finance-api.ts'), financeApiTs, 'utf8');

    const cjs = transpileTsxModuleToCommonJs(financeApiTs);
    expect(cjs).not.toContain("assertSecureTransportUrl('')");
    expect(cjs).toContain('http://127.0.0.1:4000');

    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'BTC交易平台', injectTwinScript: false });
    expect(html).toContain('EXPO_PUBLIC_API_URL');

    // Execute runtime-guard + finance-api inside simulated loopback window to prove zero INSECURE_TRANSPORT throw
    const guardJs = transpileTsxModuleToCommonJs(fs.readFileSync(path.join(ws, 'app/src/security/runtime-guard.ts'), 'utf8'));
    const guardExports: Record<string, unknown> = {};
    new Function('exports', '__require', 'location', guardJs)(
      guardExports,
      () => ({}),
      { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:49571' }
    );
    const assertFn = guardExports.assertSecureTransportUrl as (u: string) => string;
    expect(assertFn('http://127.0.0.1:49571')).toBe('http://127.0.0.1:49571');
    expect(assertFn('')).toBe('');
    expect(() => assertFn('http://evil.example.com/api')).toThrow(/INSECURE_TRANSPORT/);
  });

  it('2. eliminates Maestro setAirplaneMode/toggleAirplaneMode validator contradiction and recursive readdirSync MONOLITH_FORCING_UI_TEST false positive', () => {
    const multilineYaml = [
      'appId: com.forgeflow.btc1b39',
      '---',
      '- launchApp',
      '- setAirplaneMode:',
      '    enabled: true',
      '- tapOn:',
      '    id: "tab-trade"',
      '- toggleAirplaneMode',
      '- assertVisible: "交易"',
    ].join('\n');

    expect(validateMaestroYamlContent('.maestro/offline-resilience.yaml', multilineYaml)).toEqual([]);
    const steps = parseMaestroStepsExtended(multilineYaml);
    const airplaneSteps = steps.filter((s) => s.kind === 'setAirplaneMode');
    expect(airplaneSteps).toEqual([
      { kind: 'setAirplaneMode', value: 'enabled' },
      { kind: 'setAirplaneMode', value: 'disabled' },
    ]);

    const ws = mkWs({
      'app/app.json': JSON.stringify({ expo: { name: 'BTC', slug: 'btc', version: '1.0.0' } }),
      '.maestro/offline-resilience.yaml': multilineYaml,
      'tests/acceptance.test.mjs': `
        import fs from 'node:fs';
        import path from 'node:path';
        import assert from 'node:assert/strict';
        // Never white-box regex app/App.tsx alone!
        function listSourceFiles(dir, exts = ['.ts', '.tsx'], acc = []) {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) listSourceFiles(full, exts, acc);
            else if (exts.includes(path.extname(entry.name))) acc.push(full);
          }
          return acc;
        }
        const appSource = listSourceFiles(path.join(process.cwd(), 'app')).map((f) => fs.readFileSync(f, 'utf8')).join('\\n');
        assert.ok(fs.existsSync('app/App.tsx'));
        assert.match(appSource, /testID="retry-btn"/);
        assert.match(appSource, /FlatList/);
        assert.match(appSource, /disabled=\\{submitting\\}/);
      `,
    });

    expect(inspectPreLockTestContracts(ws, ['tests/acceptance.test.mjs', '.maestro/offline-resilience.yaml'])).toEqual([]);
  });

  it('3. resolves guest-demo single-principal vs authenticated RBAC boundary consistently across S3 validator and S5 IDOR probe', async () => {
    const guestWs = mkWs({
      '.pipeline/01-prd.md': '# PRD\n首期默认使用本地演示主体 guest-demo，不设登录拦截墙；访客无需注册即可浏览和下单。\n',
      '.pipeline/02-spec.md': '# Spec\n- GET /api/v1/markets\n- POST /api/v1/orders\n- GET /api/v1/orders\n',
      '.pipeline/schema.sql': 'CREATE TABLE fin_orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);\n',
      'backend/src/api.mjs': `
        export function start() {
          // GET /api/v1/orders
        }
      `,
      '.pipeline/acceptance-scenarios.json': JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'AC-11',
            title: 'Phantom auth check',
            kind: 'api',
            steps: [{ action: 'api_assert', method: 'POST', path: '/api/v1/auth/demo-session', expectStatusIn: [200, 404] }],
          },
        ],
      }),
    });

    const boundary = resolveWorkspaceAuthBoundary(guestWs);
    expect(boundary.isGuestDemoSinglePrincipal).toBe(true);

    // Flags phantom /api/v1/auth/demo-session when spec defines no auth route
    const phantomErrs = inspectPreLockTestContracts(guestWs, ['.pipeline/acceptance-scenarios.json']);
    expect(phantomErrs.some((e) => e.includes('PHANTOM_AUTH_ENDPOINT_DEADLOCK'))).toBe(true);

    // Clean direct /api/v1/orders scenario passes in guest-demo mode without ANON_PROTECTED_ROUTE_TEST_DEADLOCK
    fs.writeFileSync(
      path.join(guestWs, '.pipeline/acceptance-scenarios.json'),
      JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'AC-11',
            title: 'Guest demo order',
            kind: 'api',
            steps: [{ action: 'api_assert', method: 'GET', path: '/api/v1/orders', expectStatus: 200 }],
          },
        ],
      }),
      'utf8'
    );
    expect(inspectPreLockTestContracts(guestWs, ['.pipeline/acceptance-scenarios.json'])).toEqual([]);

    // S5 AUTH_LIVE_IDOR_AND_ANON_PROBE verifies loopback + foreign order 404 without false 401 deadlock
    const srv = http.createServer((req, res) => {
      if (req.url === '/api/v1/orders') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: [] }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND' }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    const booted: BootedTargetApp = {
      baseUrl: `http://127.0.0.1:${port}`,
      port,
      isCustomCommand: false,
      healthPath: '/api/health',
      collectionPath: '/api/v1/orders',
      createPayload: (t) => ({ title: t }),
      close: () => new Promise<void>((r) => srv.close(() => r())),
    };
    try {
      const checks = await runRbacIdorPack(guestWs, booted);
      expect(checks.find((c) => c.id === 'AUTH_LIVE_IDOR_AND_ANON_PROBE')?.passed).toBe(true);
    } finally {
      await booted.close();
    }
  });

  it('4. produces distinct S5 failure fingerprints when Maestro step or code-review finding advances, and allows low-density multi-file edits', () => {
    const scPass = { passed: true, overallScore: 95, blockers: [], warnings: [] } as unknown as QualityScorecard;
    const crPass = { approved: true, findings: [] } as unknown as CodeReviewReport;
    const mkVerify = (detail: string) =>
      ({
        passed: false,
        checks: [{ id: 'VDEV_MAESTRO_TOUCH_FLOW', title: 'Maestro', dimension: 'ui_contract', passed: false, detail, durationMs: 10 }],
        scenarioResults: [],
      }) as unknown as RuntimeVerificationReport;

    const fpStep2 = computeS5FailureFingerprint(mkVerify('smoke-flow.yaml#2 assertVisible 失败 (BTC/USDT)'), scPass, crPass);
    const fpStep5 = computeS5FailureFingerprint(mkVerify('smoke-flow.yaml#5 tapOn 未找到目标 (market-BTC)'), scPass, crPass);
    expect(fpStep2.fp).not.toBe(fpStep5.fp);
    expect(fpStep2.detFailedCount).toBe(1);

    // Mini-program sibling files or <= maxFiles+8 modular edits pass while 30-file thrashing stays guarded
    expect(
      isBlastRadiusExceeded(
        { filesChanged: 26, linesChanged: 595, modifiedExistingFiles: 26, modifiedExistingLines: 595, modifiedExistingUnits: 26 },
        { maxFiles: 20, maxLines: 800 }
      )
    ).toBe(false);
    expect(
      isBlastRadiusExceeded(
        { filesChanged: 30, linesChanged: 150, modifiedExistingFiles: 30, modifiedExistingLines: 150, modifiedExistingUnits: 30 },
        { maxFiles: 20, maxLines: 800 }
      )
    ).toBe(true);
  });

  it('5. builds lean surgical prompt (< 25 KB) for Independent QA Test Arbitration instead of 92 KB full S3 task-generation prompt', () => {
    const ws = mkWs({
      '.pipeline/01-prd.md': '# PRD\n- AC-1: markets\n',
      '.pipeline/02-spec.md': '# Spec\n- GET /api/v1/markets\n',
      'tests/acceptance.test.mjs': 'import test from "node:test"; test("AC-1", () => {});\n',
      '.pipeline/test-lock.json': JSON.stringify({ files: { 'tests/acceptance.test.mjs': 'abc' } }),
      'app/src/presentation/screens/HugeScreen.tsx': 'export const x = 1;\n'.repeat(2500),
    });
    const prompt = buildStagePrompt(
      {
        role: 'qa-engineer',
        stageId: 'S3_TASKS_TESTS',
        projectName: 'BTC',
        slug: 'btc',
        requirement: '原生移动 App：BTC交易平台',
        iterationNo: 1,
        profile: getProfileById('mobile-expo')!,
        workspacePath: ws,
        humanFeedback: '[INDEPENDENT QA TEST ARBITRATION — ROUND 1/2]\nFix locked test conflict.',
      },
      { includeWorkspaceSnapshot: 'compact' }
    );
    expect(prompt).toContain('Independent QA Test Arbitrator');
    expect(prompt).toContain('--- LOCKED TEST FILE: tests/acceptance.test.mjs ---');
    expect(prompt).not.toContain('HugeScreen.tsx');
    expect(prompt.length).toBeLessThan(25_000);
  });

  it('6. catches cross-file anonymous GET 401 vs 200 status contradiction (mobile-contract-e2e.mjs vs acceptance.test.mjs) before S3 lock', () => {
    const ws = mkWs({
      'tests/mobile-contract-e2e.mjs': `
        import assert from 'node:assert/strict';
        const base = 'http://127.0.0.1:4000';
        assert.equal((await fetch(\`\${base}/api/v1/wallet/balances\`)).status, 401);
      `,
      'tests/acceptance.test.mjs': `
        import assert from 'node:assert/strict';
        import { test } from 'node:test';
        test('AC-18: guest demo wallet balance read', async () => {
          const balances = await call('GET', '/api/v1/wallet/balances');
          assert.equal(balances.status, 200);
        });
      `,
    });

    const errs = inspectSelfContradictoryTestDeadlocks(ws, [
      'tests/mobile-contract-e2e.mjs',
      'tests/acceptance.test.mjs',
    ]);
    expect(errs.some((e) => e.includes('/api/v1/wallet/balances') && e.includes('401') && e.includes('200'))).toBe(true);

    // Aligned guest-demo assertions pass cleanly
    fs.writeFileSync(
      path.join(ws, 'tests/mobile-contract-e2e.mjs'),
      `
        import assert from 'node:assert/strict';
        const base = 'http://127.0.0.1:4000';
        const res = await fetch(\`\${base}/api/v1/wallet/balances\`);
        assert.equal(res.status, 200);
      `,
      'utf8'
    );
    expect(
      inspectSelfContradictoryTestDeadlocks(ws, [
        'tests/mobile-contract-e2e.mjs',
        'tests/acceptance.test.mjs',
      ])
    ).toEqual([]);
  });

  it('7. never manufactures false stop_oscillation when a locked test file is touched during S4 repair; restores lock and arbitrates cleanly', async () => {
    const root = mkWs({});
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let qaArbCalled = false;

    const simRunner: AgentRunner = {
      info: { id: 'sim-lock-touch', name: 'Lock Touch Sim', kind: 'builtin', available: true, description: 'test', detail: 'test' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S3_TASKS_TESTS' && ctx.role === 'qa-engineer' && !ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION')) {
          const res = await base.runTask(ctx);
          const badTest = path.join(ctx.workspacePath, 'tests/e2e-contradiction.test.mjs');
          fs.writeFileSync(
            badTest,
            `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('AC-88: broken locked assertion', () => { assert.equal(1 + 1, 3); });\n`,
            'utf8'
          );
          const tasksPath = path.join(ctx.workspacePath, '.pipeline/03-tasks.json');
          const tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as { tasks: Array<{ testFiles: string[] }> };
          tasks.tasks[tasks.tasks.length - 1]!.testFiles.push('tests/e2e-contradiction.test.mjs');
          fs.writeFileSync(tasksPath, `${JSON.stringify(tasks, null, 2)}\n`, 'utf8');
          return { ...res, filesWritten: [...res.filesWritten, 'tests/e2e-contradiction.test.mjs'] };
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          const badTest = path.join(ctx.workspacePath, 'tests/e2e-contradiction.test.mjs');
          if (fs.existsSync(badTest) && fs.readFileSync(badTest, 'utf8').includes('1 + 1, 3')) {
            // Simulate locked test file getting touched on disk with zero business file edits
            fs.writeFileSync(
              badTest,
              `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('AC-88: fixed', () => { assert.equal(1 + 1, 2); });\n`,
              'utf8'
            );
            return {
              summary: 'Attempted to touch locked test file',
              rootCause: 'Locked test asserts 1 + 1 === 3',
              filesWritten: [],
              rawOutput: '',
            };
          }
          return base.runTask(ctx);
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'qa-engineer' && ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION')) {
          qaArbCalled = true;
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'tests/e2e-contradiction.test.mjs'),
            `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('AC-88: fixed by QA arbitrator', () => { assert.equal(1 + 1, 2); });\n`,
            'utf8'
          );
          return { summary: 'Arbitrated locked test', filesWritten: ['tests/e2e-contradiction.test.mjs'], rawOutput: '' };
        }
        return base.runTask(ctx);
      },
    };
    runners.register(simRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'False Oscillation Guard Test',
      requirement: '创建一个简单 API 服务用于验证测试锁还原绝不触发假性 stop_oscillation',
      requestedProfileId: 'api-service',
      runnerId: 'sim-lock-touch',
      maxRepairAttempts: 2,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(qaArbCalled).toBe(true);
    expect(detail.repairs.some((r) => r.loopVerdict === 'stop_oscillation')).toBe(false);
    expect(detail.gates.some((g) => g.title.includes('stop_oscillation'))).toBe(false);
    expect(detail.run.status).toBe('completed');
    db.close();
  });

  it('8. prevents split-brain recoverInterruptedRuns hijack when another live engine PID holds a fresh lease', () => {
    const root = mkWs({});
    const dbPath = path.join(root, 'ff.sqlite');
    const db = new ForgeFlowDB(dbPath);
    const runners = new RunnerRegistry();
    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'Split Brain Lease Test',
      requirement: '简单 API 服务',
      requestedProfileId: 'api-service',
      runnerId: 'builtin-sandbox',
    });
    const now = new Date().toISOString();
    db.insertRun({
      id: 'run-live-other-pid',
      projectId: proj.id,
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'local',
      status: 'running',
      currentStage: 'S4_BUILD_HEAL',
      maxRepairAttempts: 3,
      maxBudgetUsd: 20,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: null,
      branchName: null,
      prUrl: null,
      errorMessage: null,
      startedAt: now,
      finishedAt: null,
    });

    // Simulate another live process (parent process PID = process.ppid) holding a fresh engine lease
    fs.writeFileSync(
      path.join(db.getDataDir(), 'engine-lease.json'),
      JSON.stringify({ pid: process.ppid, updatedAt: Date.now() }),
      'utf8'
    );

    const hijacked = orch.recoverInterruptedRuns();
    expect(hijacked).toEqual([]);
    expect(db.getRun('run-live-other-pid')?.status).toBe('running');
    db.close();
  });

  it('9. auto-archives orphan zombie pending gates without inflating approved overrides, and never drags currentStage backwards', () => {
    const root = mkWs({});
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'Orphan Gate Reconcile Test',
      requirement: '创建一个简单 API 服务',
      requestedProfileId: 'api-service',
      runnerId: 'builtin-sandbox',
    });
    const now = new Date().toISOString();
    db.insertRun({
      id: 'run-zombie-gate',
      projectId: proj.id,
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'local',
      status: 'interrupted',
      currentStage: 'S5_STAGE_VERIFY',
      maxRepairAttempts: 3,
      maxBudgetUsd: 20,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: null,
      branchName: null,
      prUrl: null,
      errorMessage: '服务曾重启',
      startedAt: now,
      finishedAt: null,
    });
    db.insertGate({
      id: 'gate-old-s4',
      runId: 'run-zombie-gate',
      stageId: 'S4_BUILD_HEAL',
      gateKey: 'GATE_LOOP_GUARD',
      title: '防死循环引擎已提前熔断 (stop_oscillation)',
      description: 'stale split-brain gate',
      status: 'pending',
      reviewerNote: null,
      resolvedBy: null,
      createdAt: '2026-12-25T15:16:59.000Z',
      resolvedAt: null,
    });

    // 1. Non-waiting_gate run auto-archives stale pending gates on getRunDetail without marking them approved
    const detail1 = orch.getRunDetail('run-zombie-gate')!;
    expect(detail1.gates.some((g) => g.status === 'pending')).toBe(false);
    expect(detail1.gates.some((g) => g.status === 'approved')).toBe(false);
    expect(db.getGate('gate-old-s4')?.status).toBe('rejected');

    // 2. When waiting_gate has two pending gates from concurrent race, only the newest matching currentStage stays pending
    db.updateRun('run-zombie-gate', { status: 'waiting_gate', currentStage: 'S3_TASKS_TESTS' });
    db.insertGate({
      id: 'gate-stale-s5',
      runId: 'run-zombie-gate',
      stageId: 'S5_STAGE_VERIFY',
      gateKey: 'GATE_LOOP_GUARD',
      title: '锁定测试冲突拦截（需回退 S3 修正）',
      description: 'superseded s5 gate',
      status: 'pending',
      reviewerNote: null,
      resolvedBy: null,
      createdAt: '2026-12-25T15:39:07.000Z',
      resolvedAt: null,
    });
    db.insertGate({
      id: 'gate-active-s3',
      runId: 'run-zombie-gate',
      stageId: 'S3_TASKS_TESTS',
      gateKey: 'GATE_LOOP_GUARD',
      title: 'S3 验收剧本契约校验未通过（锁定前拦截）',
      description: 'latest s3 gate',
      status: 'pending',
      reviewerNote: null,
      resolvedBy: null,
      createdAt: '2026-12-25T15:44:33.000Z',
      resolvedAt: null,
    });

    const detail2 = orch.getRunDetail('run-zombie-gate')!;
    const remainingPending = detail2.gates.filter((g) => g.status === 'pending');
    expect(remainingPending.map((g) => g.id)).toEqual(['gate-active-s3']);
    expect(db.getGate('gate-stale-s5')?.status).toBe('rejected');

    // 3. Approving an older stage's GATE_LOOP_GUARD never drags currentStage backwards
    db.updateRun('run-zombie-gate', { status: 'waiting_gate', currentStage: 'S5_STAGE_VERIFY' });
    let scheduledStage = '';
    (orch as unknown as { scheduleExecution: (rid: string, st: string) => void }).scheduleExecution = (_rid, st) => {
      scheduledStage = st;
    };
    orch.resolveGate('gate-active-s3', 'approve', '放行');
    expect(scheduledStage).toBe('S5_STAGE_VERIFY');
    db.close();
  });

  it('10. does not misclassify authenticated call("GET", ...) wrapper as anonymous in inspectSelfContradictoryTestDeadlocks, and catches unauthenticated 404 on protected routes in S3', () => {
    const ws = mkWs({
      'app/app.json': '{"expo":{"name":"BTC"}}',
      '.pipeline/01-prd.md': '# PRD\n首期免登录首屏浏览行情，私有资产/订单走透明会话签发。',
      '.pipeline/02-spec.md': '# Spec\nPOST /api/v1/auth/demo-session\nGET /api/v1/wallet/balances\nGET /api/v1/orders/:id',
      '.pipeline/schema.sql': 'CREATE TABLE fin_orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);',
      'backend/src/api.mjs': 'export const ok = (req) => req.headers.authorization;',
      'tests/mobile-contract-e2e.mjs': `
        import assert from 'node:assert/strict';
        const base = 'http://127.0.0.1:3000';
        const anonBalancesRes = await fetch(\`\${base}/api/v1/wallet/balances\`);
        assert.equal(anonBalancesRes.status, 401);
      `,
      'tests/acceptance.test.mjs': `
        import assert from 'node:assert/strict';
        const base = 'http://127.0.0.1:3000';
        const demoAuthHeaders = { Authorization: 'Bearer demo-tok' };
        const call = async (method, p, opts = {}) => {
          const headers = {};
          if (!opts.anonymous && p.startsWith('/api/v1/')) Object.assign(headers, demoAuthHeaders);
          const res = await fetch(\`\${base}\${p}\`, { method, headers });
          return { status: res.status };
        };
        const anon = await call('GET', '/api/v1/wallet/balances', { anonymous: true });
        assert.equal(anon.status, 401);
        const balances = await call('GET', '/api/v1/wallet/balances');
        assert.equal(balances.status, 200);
      `,
      '.pipeline/acceptance-scenarios.json': JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'AC-17-cross-user-order-not-found',
            kind: 'api',
            steps: [
              {
                id: 'cross-user-order',
                action: 'api_assert',
                method: 'GET',
                path: '/api/v1/orders/00000000-0000-4000-8000-000000000000',
                expectStatus: 404,
              },
            ],
          },
        ],
      }),
    });

    expect(
      inspectSelfContradictoryTestDeadlocks(ws, ['tests/mobile-contract-e2e.mjs', 'tests/acceptance.test.mjs'])
    ).toEqual([]);

    const preLockErrs = inspectPreLockTestContracts(ws, ['.pipeline/acceptance-scenarios.json']);
    expect(preLockErrs.some((e) => e.includes('ANON_PROTECTED_ROUTE_TEST_DEADLOCK'))).toBe(true);
  });

  it('11. unwraps {{stepId.data.token}} and {{stepId.body.token}} against top-level JSON responses in runAcceptanceScenarios', async () => {
    const ws = mkWs({});
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, ACCEPTANCE_SCENARIOS_FILE),
      JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'AC-11-top-level-token-unwrap',
            title: 'Top-level demo-session token unwrapping',
            kind: 'api',
            steps: [
              {
                id: 'bootstrap-token',
                action: 'api_assert',
                method: 'POST',
                path: '/api/v1/auth/demo-session',
                expectStatus: 201,
              },
              {
                id: 'authed-wallet',
                action: 'api_assert',
                method: 'GET',
                path: '/api/v1/wallet/balances',
                headers: { Authorization: 'Bearer {{bootstrap-token.data.token}}' },
                expectStatus: 200,
                expectJsonContains: { ok: true },
              },
            ],
          },
        ],
      }),
      'utf8'
    );

    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/v1/auth/demo-session') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ token: 'opaque-demo-token-12345', tokenType: 'Bearer' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/api/v1/wallet/balances') {
        if (req.headers.authorization === 'Bearer opaque-demo-token-12345') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, balances: [] }));
        } else {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', got: req.headers.authorization ?? null } }));
        }
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const out = await runAcceptanceScenarios(ws, `http://127.0.0.1:${port}`, { apiOnly: true });
      expect(out.results).toHaveLength(1);
      expect(out.results[0]!.passed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('12. full real S1->S6 mobile-expo pipeline & log audit: S3 rewind skips false red-light rewrite, purges scratch debug scripts, heals S5 locked-test conflict, and emits zero broken logs', async () => {
    const root = mkWs({});
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let s3RedLightTriggeredOnRewind = false;
    let s5LockedTouchSimulated = false;
    let qaArbPreLockFollowUpCalled = false;

    const e2eSimRunner: AgentRunner = {
      info: { id: 'sim-full-mobile-audit', name: 'Full Mobile Flow Sim', kind: 'api', available: true, description: 'e2e audit', detail: 'e2e audit' },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        // Simulate non-repair stages emitting bogus "ROOT_CAUSE: Initial implementation..." to ensure LiveStreamLogBuffer suppresses it
        const logBuf = new LiveStreamLogBuffer(ctx.onLog, { allowRootCause: ctx.role === 'repair-engineer' });
        ctx.onLog?.(`▶ 任务目标：执行 ${ctx.stageId} (${ctx.role})\n`, 'stdout');
        logBuf.pushContent('SUMMARY: Completed stage cleanly\nROOT_CAUSE: Initial implementation needed a complete prototype pass.\n');
        logBuf.flush();

        if (ctx.humanFeedback?.includes('TDD RED-LIGHT GATE FAILED')) {
          s3RedLightTriggeredOnRewind = true;
        }
        if (ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION — PRE-LOCK FOLLOW-UP')) {
          qaArbPreLockFollowUpCalled = true;
          // Fix syntax error left in round 1 of arbitration
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'tests/extra-locked.test.mjs'),
            `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('AC-99: arbitrated cleanly', () => { assert.equal(2 + 2, 4); });\n`,
            'utf8'
          );
          return { summary: 'Fixed pre-lock follow-up syntax', filesWritten: ['tests/extra-locked.test.mjs'], rawOutput: '' };
        }
        if (ctx.humanFeedback?.includes('INDEPENDENT QA TEST ARBITRATION — ROUND')) {
          // Intentionally write valid assertion fix with a minor JS syntax typo on pass 1 so internal pre-lock follow-up heals it automatically!
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'tests/extra-locked.test.mjs'),
            `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('AC-99: arbitrated cleanly', () => { assert.equal(2 + 2, 4) // missing closing brace`,
            'utf8'
          );
          return { summary: 'Drafted arbitration edit', filesWritten: ['tests/extra-locked.test.mjs'], rawOutput: '' };
        }

        const res = await base.runTask(ctx);

        if (ctx.stageId === 'S3_TASKS_TESTS' && ctx.role === 'qa-engineer') {
          const extraTest = path.join(ctx.workspacePath, 'tests/extra-locked.test.mjs');
          if (!fs.existsSync(extraTest)) {
            fs.writeFileSync(
              extraTest,
              `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('AC-99: initial locked check', () => { assert.equal(2 + 2, 4); });\n`,
              'utf8'
            );
          }
          const tasksPath = path.join(ctx.workspacePath, '.pipeline/03-tasks.json');
          const tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as { tasks: Array<{ testFiles: string[] }> };
          const last = tasks.tasks[tasks.tasks.length - 1]!;
          if (!last.testFiles.includes('tests/extra-locked.test.mjs')) {
            last.testFiles.push('tests/extra-locked.test.mjs');
            fs.writeFileSync(tasksPath, `${JSON.stringify(tasks, null, 2)}\n`, 'utf8');
          }
          return { ...res, filesWritten: [...new Set([...res.filesWritten, 'tests/extra-locked.test.mjs'])] };
        }

        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          // Keep builtin-sandbox's full Maestro-wired mobile UI intact while adding modular presentation screen (>=90 lines) + scratch debug files that S4 must auto-purge!
          const presDir = path.join(ctx.workspacePath, 'app/src/presentation');
          fs.mkdirSync(presDir, { recursive: true });
          fs.writeFileSync(
            path.join(presDir, 'DashboardView.tsx'),
            `import React from 'react';\nimport { Text, View } from 'react-native';\nexport function DashboardView() { return <View testID="dashboard-view"><Text>行情概览</Text></View>; }\n`,
            'utf8'
          );
          const appTsxPath = path.join(ctx.workspacePath, 'app/App.tsx');
          if (fs.existsSync(appTsxPath)) {
            const curApp = fs.readFileSync(appTsxPath, 'utf8');
            if (curApp.split(/\r?\n/).length < 95) {
              const padComments = Array.from({ length: 45 }, (_, i) => `// mobile domain invariant line ${i + 1}`).join('\n');
              fs.writeFileSync(appTsxPath, `${curApp}\n${padComments}\n`, 'utf8');
            }
          }
          fs.writeFileSync(path.join(ctx.workspacePath, 'tmp-run-tests.mjs'), 'try { } catch {}', 'utf8');
          fs.mkdirSync(path.join(ctx.workspacePath, 'scripts'), { recursive: true });
          fs.writeFileSync(path.join(ctx.workspacePath, 'scripts/_debug.mjs'), 'try { } catch {}', 'utf8');
        }

        if (ctx.role === 'code-reviewer' && !s5LockedTouchSimulated) {
          return {
            summary: 'Simulated S5 review finding',
            filesWritten: [],
            rawOutput: JSON.stringify({
              approved: false,
              summary: 'Simulated conflict check',
              findings: [{ severity: 'critical', category: 'security', file: 'backend/src/api.mjs', title: 'Check contract', detail: 'Verify contract' }],
            }),
          };
        }

        if (
          ctx.stageId === 'S5_STAGE_VERIFY' &&
          ctx.role === 'repair-engineer' &&
          ctx.repairContext?.roundLabel?.startsWith('S5 ') &&
          !s5LockedTouchSimulated
        ) {
          s5LockedTouchSimulated = true;
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'tests/extra-locked.test.mjs'),
            `// touched by S5 repair-engineer\nimport assert from 'node:assert/strict';\n`,
            'utf8'
          );
          return {
            summary: 'Touched locked test file in S5',
            rootCause: 'Locked test needed alignment with 02-spec.md',
            filesWritten: [],
            rawOutput: '',
          };
        }

        ctx.onLog?.('✓ 阶段生成完成\n', 'stdout');
        return res;
      },
    };
    runners.register(e2eSimRunner);

    const orch = new PipelineOrchestrator(db, runners, path.join(root, 'ws'));
    const proj = orch.createProject({
      name: 'Full Mobile Audit App',
      requirement: '构建一个免登录首屏的移动端个人记账与行情看板 App',
      requestedProfileId: 'mobile-expo',
      runnerId: 'sim-full-mobile-audit',
      maxRepairAttempts: 3,
      requireGate1: false,
      requireTestGate: true,
      requireGate2: false,
    });

    // Step A: Run S1 -> S2 -> S3 (pauses at optional GATE_1B_TESTS)
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);
    let detail = orch.getRunDetail(run.id)!;
    expect(detail.run.status).toBe('waiting_gate');
    const gate1b = detail.gates.find((g) => g.status === 'pending')!;
    expect(gate1b.gateKey).toBe('GATE_1B_TESTS');

    // Step B: Approve S3 -> runs S4 -> S5 (exercises S5 locked-test auto-restore + 2-step QA arbitration) -> S6 completed!
    orch.resolveGate(gate1b.id, 'approve', '确认放行进入 S4/S5/S6');
    await orch.waitForRunIdle(run.id);

    detail = orch.getRunDetail(run.id)!;
    expect(
      detail.gates.filter((g) => g.status === 'pending').map((g) => `${g.stageId}/${g.gateKey}: ${g.title} — ${g.description}`)
    ).toEqual([]);
    expect(detail.run.status).toBe('completed');
    expect(s5LockedTouchSimulated).toBe(true);
    expect(qaArbPreLockFollowUpCalled).toBe(true);
    expect(s3RedLightTriggeredOnRewind).toBe(false);
    // Scratch files must have been auto-purged
    expect(fs.existsSync(path.join(proj.workspacePath, 'tmp-run-tests.mjs'))).toBe(false);
    expect(fs.existsSync(path.join(proj.workspacePath, 'scripts/_debug.mjs'))).toBe(false);
    // Zero circuit-breaker gates were opened!
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD' || g.gateKey === 'GATE_CIRCUIT_BREAKER')).toBe(false);

    // Step C: Audit every single live log entry produced across S1 -> S6
    const logs = orch.getRunLogs(run.id);
    expect(logs.length).toBeGreaterThan(0);
    for (const entry of logs) {
      expect(entry.text).not.toContain('ExperimentalWarning:');
      expect(entry.text).not.toContain('__truncated_args__');
      expect(entry.text).not.toContain('BLOCKED: READ_BUDGET_EXHAUSTED');
      expect(entry.text).not.toContain('余额 N/A');
      expect(entry.text).not.toContain('[object Object]');
      const parsed = parseActivityLog(entry.text);
      if (!entry.source.includes('repair-engineer')) {
        expect(parsed.rootCause).toBeNull();
      }
    }

    // Step D: Verify run_check tool failure reason & focused failure prioritization (TAP error: + ANSI SpecReporter)
    const tapOut = [
      'EXIT NON-ZERO:',
      'TAP version 13',
      ...Array.from({ length: 140 }, (_, i) => `ok ${i + 1} - AC-${i + 1}: passing check`),
      'not ok 141 - AC-141: 首屏免登录进入行情',
      '  ---',
      '  duration_ms: 11.2',
      "  failureType: 'testCodeFailure'",
      "  error: 'no forced login wall anywhere in app/'",
      "  code: 'ERR_ASSERTION'",
      '  ...',
      ...Array.from({ length: 90 }, (_, i) => `ok ${i + 142} - AC-${i + 142}: trailing passing check`),
    ].join('\n');
    const focused = prioritizeTestFailuresForAgent(tapOut);
    expect(focused.startsWith('[FOCUSED FAILURE SUMMARY]')).toBe(true);
    expect(focused.slice(0, 600)).toContain("error: 'no forced login wall anywhere in app/'");
    const reason = extractToolCheckFailureReason(`\x1b[31m${tapOut}\x1b[39m`);
    expect(reason).toContain('AC-141: 首屏免登录进入行情');
    expect(reason).toContain('no forced login wall anywhere in app/');

    // Verify targeted run_check({ kind: "test", filter }) executes directly without hanging
    const toolCheckOut = await executeWorkspaceTool(
      proj.workspacePath,
      'run_check',
      { kind: 'test', path: 'tests/extra-locked.test.mjs', filter: 'AC-99' },
      { lockedFiles: new Set(['tests/extra-locked.test.mjs']), filesWritten: new Set(), skippedReadonlyFiles: new Set() }
    );
    expect(toolCheckOut.startsWith('OK (exit 0):')).toBe(true);

    db.close();
  });

  it('13. allows monotonic L2_TEST convergence on a hub file without false stop_stagnation, while stopping true whack-a-mole stagnation', () => {
    const mkTap = (pass: number, fail: number, firstFailLabel: string) =>
      [
        'TAP version 13',
        `not ok 1 - ${firstFailLabel}`,
        `# tests ${pass + fail}`,
        `# pass ${pass}`,
        `# fail ${fail}`,
      ].join('\n');

    expect(extractGateFailureMetrics('L2_TEST', mkTap(6, 21, 'AC-1: health'))).toEqual({
      passCount: 6,
      failCount: 21,
    });

    // Case A: Monotonic convergence touching backend/src/btc-store.mjs across 4 rounds (6->8->10->15 pass)
    const convGuard = new RepairLoopGuard('btc-state-0');
    convGuard.recordInitialFailure('L2_TEST', mkTap(6, 21, 'AC-1: 首屏行情失败'));
    const rounds = [
      { attemptNo: 1, pass: 8, fail: 19, err: 'AC-2: 演示会话 404', state: 'btc-state-1' },
      { attemptNo: 2, pass: 9, fail: 18, err: 'AC-8: 幂等键冲突', state: 'btc-state-2' },
      { attemptNo: 3, pass: 10, fail: 17, err: 'AC-2: 500 !== 201', state: 'btc-state-3' },
      { attemptNo: 4, pass: 18, fail: 9, err: 'AC-14: 哈希链字段不一致', state: 'btc-state-4' },
    ];
    for (const r of rounds) {
      const ev = convGuard.evaluateAttempt({
        attemptNo: r.attemptNo,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: mkTap(r.pass, r.fail, r.err),
        rootCause: `converging round ${r.attemptNo}`,
        gitDiff: `diff --git a/backend/src/btc-store.mjs b/backend/src/btc-store.mjs\n+export const r${r.attemptNo} = ${r.pass};`,
        postStateHash: r.state,
      });
      expect(ev.verdict).toBe('continue');
    }

    // Case B: True whack-a-mole where fail count stays flat/worsens (17 -> 17 -> 18 -> 17) across 3 touches
    const flatGuard = new RepairLoopGuard('flat-0');
    flatGuard.recordInitialFailure('L2_TEST', mkTap(10, 17, 'AC-2: 500 !== 201'));
    expect(
      flatGuard.evaluateAttempt({
        attemptNo: 1,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: mkTap(10, 17, 'AC-8: 幂等失败'),
        rootCause: 'lateral shift 1',
        gitDiff: 'diff --git a/backend/src/btc-store.mjs b/backend/src/btc-store.mjs\n+const a = 1;',
        postStateHash: 'flat-1',
      }).verdict,
    ).toBe('continue');
    expect(
      flatGuard.evaluateAttempt({
        attemptNo: 2,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: mkTap(9, 18, 'AC-9: 风控失败'),
        rootCause: 'lateral shift 2',
        gitDiff: 'diff --git a/backend/src/btc-store.mjs b/backend/src/btc-store.mjs\n+const a = 2;',
        postStateHash: 'flat-2',
      }).verdict,
    ).toBe('continue');
    expect(
      flatGuard.evaluateAttempt({
        attemptNo: 3,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: mkTap(10, 17, 'AC-10: 乐观锁失败'),
        rootCause: 'lateral shift 3',
        gitDiff: 'diff --git a/backend/src/btc-store.mjs b/backend/src/btc-store.mjs\n+const a = 3;',
        postStateHash: 'flat-3',
      }).verdict,
    ).toBe('stop_stagnation');
  });

  it('14. extracts multiline TAP error: |- blocks, grants post-edit verification grace turn, and guards mobile slice deliverables & foundational slice order', async () => {
    // A. Multiline TAP YAML block scalar `error: |-` must never log `— error: |-`
    const tapMultilineErr = [
      'EXIT NON-ZERO:',
      'TAP version 13',
      'not ok 2 - AC-2: 一键演示会话签发隔离 Token 并初始化模拟资产',
      '  ---',
      '  duration_ms: 14.3',
      "  failureType: 'testCodeFailure'",
      '  error: |-',
      '    Expected values to be strictly equal:',
      '',
      '    500 !== 201',
      "  code: 'ERR_ASSERTION'",
      "  name: 'AssertionError'",
      '  ...',
    ].join('\n');
    const extracted = extractToolCheckFailureReason(tapMultilineErr);
    expect(extracted).toContain('AC-2: 一键演示会话签发隔离 Token 并初始化模拟资产');
    expect(extracted).toContain('Expected values to be strictly equal: 500 !== 201');
    expect(extracted).not.toContain('error: |-');

    // B. Final-turn guidance nudges run_check when files are already written and no deliverables are missing
    const verifyGuidance = buildToolLoopTurnGuidance({ turn: 19, maxTurns: 20, filesWrittenCount: 2, missingDeliverables: [] });
    expect(verifyGuidance.notice).toContain('run_check');

    // C. Foundational SLICE-1 (scope=integration, auth/demo-session baseline with AC-1) stays ahead of feature slices
    const ordered = orderSlicesByDependencyTier([
      {
        id: 'SLICE-1',
        scope: 'integration',
        title: '公开行情浏览、演示会话与鉴权安全底座',
        acceptanceCriteria: ['AC-1: 首屏行情', 'AC-2: 演示会话'],
      },
      {
        id: 'SLICE-2',
        scope: 'backend',
        title: '现货交易闭环',
        acceptanceCriteria: ['AC-7: 下单校验'],
      },
      {
        id: 'SLICE-3',
        scope: 'mobile',
        title: '复式账本与移动端界面',
        acceptanceCriteria: ['AC-12: 账本分录'],
      },
    ]);
    expect(ordered.map((s) => s.id)).toEqual(['SLICE-1', 'SLICE-2', 'SLICE-3']);

    // D. Mobile slice deliverable check flags unreplaced RecordCard scaffold in app/App.tsx
    const mobileWs = mkWs({
      '.pipeline/02-spec.md': '# Spec\n- POST /api/v1/auth/demo-session\n- POST /api/v1/orders\n',
      'app/App.tsx': "import { RecordCard } from './src/components/RecordCard';\nimport { useRecordsStore } from './src/state';\nexport default function App() { return null; }\n",
    });
    const mobileProfile = getProfileById('mobile-expo')!;
    expect(
      inspectMissingStageDeliverables({
        stageId: 'S4_BUILD_HEAL',
        role: 'fullstack-coder',
        workspacePath: mobileWs,
        profile: mobileProfile,
        slice: { id: 'SLICE-3', scope: 'mobile' },
      }),
    ).toEqual(['app/App.tsx']);

    // E. Post-edit verification grace turn when agent edits a file on maxTurns (turn 2 of maxTurns=2)
    const graceWs = mkWs({
      'package.json': JSON.stringify({ name: 'grace-test', type: 'module', scripts: { test: 'node --test tests/smoke.mjs' } }),
      'src/val.mjs': 'export const code = 500;\n',
      'tests/smoke.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { code } from '../src/val.mjs';\ntest('returns 201', () => assert.strictEqual(code, 201));\n",
    });
    let reqNo = 0;
    const mockSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        reqNo++;
        res.setHeader('content-type', 'application/json');
        // Turn 1: read file; Turn 2 (maxTurns!): edit with typo 502; Turn 3 (grace 1): run_check sees 502!==201 & fixes to 201; Turn 4 (grace 2): finish!
        const toolCall =
          reqNo === 1
            ? [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/val.mjs' }) } }]
            : reqNo === 2
              ? [{ id: 'c2', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/val.mjs', target: '500', replacement: '502' }) } }]
              : reqNo === 3
                ? [
                    { id: 'c3a', type: 'function', function: { name: 'run_check', arguments: JSON.stringify({ kind: 'test' }) } },
                    { id: 'c3b', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/val.mjs', target: '502', replacement: '201' }) } },
                  ]
                : null;
        if (reqNo === 3) {
          expect(body).toContain('[SYSTEM POST-EDIT VERIFICATION GRACE TURN]');
        }
        res.end(
          JSON.stringify({
            choices: [
              {
                message: toolCall
                  ? { role: 'assistant', content: '', tool_calls: toolCall }
                  : { role: 'assistant', content: 'SUMMARY: fixed val to 201\nROOT_CAUSE: updated status constant' },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10 },
          }),
        );
      });
    });
    await new Promise<void>((r) => mockSrv.listen(0, '127.0.0.1', () => r()));
    const port = (mockSrv.address() as { port: number }).port;
    try {
      const res = await runToolUseCodingLoop({
        protocol: 'openai',
        apiKey: 'test-key',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'mock-model',
        systemPrompt: '',
        userPrompt: 'Fix src/val.mjs so tests pass',
        workspacePath: graceWs,
        lockedFiles: new Set(['tests/smoke.mjs']),
        maxTurns: 2,
      });
      expect(res.completed).toBe(true);
      expect(res.turnsUsed).toBe(4);
      expect(fs.readFileSync(path.join(graceWs, 'src/val.mjs'), 'utf8')).toContain('201');
    } finally {
      await new Promise<void>((r) => mockSrv.close(() => r()));
    }
  });

  it('15. prevents 500<->422 blind ping-pong by pinning [DEBUG_TRACE]/stderr, surfacing SQL CHECK invariants, recording diff memory, granting failed-check grace turns, and auto-pivoting once on duplicate error', async () => {
    // A. Anchor AC-N filter so AC-2 does not run AC-20..AC-29
    expect(normalizeTestNameFilterPattern('AC-2')).toBe('AC-2(?!\\d)');
    expect(normalizeTestNameFilterPattern('AC-12')).toBe('AC-12(?!\\d)');
    expect(normalizeTestNameFilterPattern('demo session')).toBe('demo session');

    // B. Pin [DEBUG_TRACE] & SQLite constraint stderr at the top even when followed by a 25KB assertion dump
    const noisyTap = [
      'TAP version 13',
      '# Subtest: AC-2: demo session',
      '# [DEBUG_TRACE] SQLITE_CONSTRAINT_CHECK: CHECK constraint failed: available_minor >= 0',
      'not ok 1 - AC-2: demo session',
      '  ---',
      '  error: |-',
      '    Expected values to be strictly equal:',
      '    500 !== 201',
      '  ...',
      'not ok 2 - AC-20: huge source dump',
      `  error: '${'x'.repeat(18_000)}'`,
    ].join('\n');
    const prioritized = prioritizeTestFailuresForAgent(noisyTap, 2800, 'ERR_SQLITE_ERROR: CHECK constraint failed: available_minor >= 0\n');
    expect(prioritized.startsWith('[CAPTURED RUNTIME DIAGNOSTICS]')).toBe(true);
    expect(prioritized.slice(0, 500)).toContain('CHECK constraint failed: available_minor >= 0');
    expect(prioritized.slice(0, 500)).toContain('[DEBUG_TRACE]');

    // C. Surface active SQL CHECK constraints automatically on opaque HTTP 500 failures
    const sqlWs = mkWs({
      'backend/migrations/btc_init.sql': [
        'CREATE TABLE IF NOT EXISTS accounts (',
        '  id TEXT PRIMARY KEY,',
        '  available_minor INTEGER NOT NULL DEFAULT 0 CHECK (available_minor >= 0),',
        '  frozen_minor INTEGER NOT NULL DEFAULT 0 CHECK (frozen_minor >= 0)',
        ');',
      ].join('\n'),
      'tests/acceptance.test.mjs': 'assert.equal(r.status, 201);\n',
    });
    const causal500 = diagnoseCausalFaultContext(
      sqlWs,
      'L2_TEST',
      "not ok 2 - AC-2: demo\n  error: |-\n    500 !== 201\n  location: 'tests/acceptance.test.mjs:1:1'",
    );
    expect(causal500).toContain('[OPAQUE HTTP 500 FAULT HINT & SQL SCHEMA INVARIANTS]');
    expect(causal500).toContain('CHECK (available_minor >= 0)');

    // D. Diff-aware episodic memory preserves exact +/- code edits even when rootCause was truncated at maxTurns
    const sampleDiff = [
      'diff --git a/backend/src/btc-ledger.mjs b/backend/src/btc-ledger.mjs',
      '--- a/backend/src/btc-ledger.mjs',
      '+++ b/backend/src/btc-ledger.mjs',
      '-    if (available < 0n && leg.userId !== CUSTODIAN_USER_ID) {',
      '+    if (available < 0n) {',
    ].join('\n');
    expect(summarizeDiffForEpisodicMemory(sampleDiff)).toContain('files=[backend/src/btc-ledger.mjs]');
    expect(summarizeDiffForEpisodicMemory(sampleDiff)).toContain('CUSTODIAN_USER_ID');

    const memGuard = new RepairLoopGuard('s0');
    memGuard.recordInitialFailure('L2_TEST', 'AC-2: 500 !== 201');
    memGuard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'AC-2: 422 !== 201',
      rootCause: '[api-cn · Tool-Loop 20轮] Tool-Use loop reached 20 turns',
      gitDiff: sampleDiff,
      postStateHash: 's1',
    });
    expect(memGuard.formatEpisodicMemory()).toContain('ANTI-PING-PONG RULE');
    expect(memGuard.formatEpisodicMemory()).toContain('CUSTODIAN_USER_ID');

    // E. Failed run_check on turn === maxTurns triggers +3 convergence grace window instead of exiting broken
    const failCheckWs = mkWs({
      'package.json': JSON.stringify({ name: 'fail-check-grace', type: 'module', scripts: { test: 'node --test tests/smoke.mjs' } }),
      'src/val.mjs': 'export const code = 500;\n',
      'tests/smoke.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { code } from '../src/val.mjs';\ntest('returns 201', () => assert.strictEqual(code, 201));\n",
    });
    let turnNo = 0;
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        turnNo++;
        res.setHeader('content-type', 'application/json');
        // Turn 1: edit 500->422; Turn 2 (maxTurns!): run_check FAILS (422!==201)!
        // Turn 3 (grace): sees [SYSTEM FINAL CONVERGENCE GRACE WINDOW], edits 422->201 & runs run_check -> PASS!
        // Turn 4 (grace): finishes with SUMMARY & ROOT_CAUSE!
        const toolCall =
          turnNo === 1
            ? [{ id: 't1', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/val.mjs', target: '500', replacement: '422' }) } }]
            : turnNo === 2
              ? [{ id: 't2', type: 'function', function: { name: 'run_check', arguments: JSON.stringify({ kind: 'test' }) } }]
              : turnNo === 3
                ? [
                    { id: 't3a', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/val.mjs', target: '422', replacement: '201' }) } },
                    { id: 't3b', type: 'function', function: { name: 'run_check', arguments: JSON.stringify({ kind: 'test' }) } },
                  ]
                : null;
        if (turnNo === 3) {
          expect(body).toContain('[SYSTEM FINAL CONVERGENCE GRACE WINDOW]');
        }
        res.end(
          JSON.stringify({
            choices: [
              {
                message: toolCall
                  ? { role: 'assistant', content: '', tool_calls: toolCall }
                  : { role: 'assistant', content: 'SUMMARY: converged to 201\nROOT_CAUSE: aligned contra invariant' },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10 },
          }),
        );
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const srvPort = (srv.address() as { port: number }).port;
    try {
      const loopRes = await runToolUseCodingLoop({
        protocol: 'openai',
        apiKey: 'test-key',
        baseUrl: `http://127.0.0.1:${srvPort}/v1`,
        model: 'mock-model',
        systemPrompt: '',
        userPrompt: 'Fix src/val.mjs',
        workspacePath: failCheckWs,
        lockedFiles: new Set(['tests/smoke.mjs']),
        maxTurns: 2,
      });
      expect(loopRes.completed).toBe(true);
      expect(loopRes.rootCause).toBe('aligned contra invariant');
      expect(fs.readFileSync(path.join(failCheckWs, 'src/val.mjs'), 'utf8')).toContain('201');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }

    // F. End-to-end Orchestrator: 1-shot auto-pivot on stop_duplicate_error for real API runners (kind: 'api') avoids halting at GATE_LOOP_GUARD
    const pivotRoot = mkWs({});
    const db = new ForgeFlowDB(path.join(pivotRoot, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let repairCallCount = 0;
    let seenDeadEndMemoOnPivot = '';
    let savedGoodDomain = '';

    runners.register({
      info: {
        id: 'sim-api-autopivot',
        name: 'Simulated API Auto-Pivot Runner',
        kind: 'api',
        available: true,
        description: 'Simulates 500 -> 422 -> 500 duplicate cycle, then converges after auto-pivot dead-end memo',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          const res = await base.runTask(ctx);
          const domPath = path.join(ctx.workspacePath, 'src/repository.mjs');
          if (fs.existsSync(domPath)) {
            const cur = fs.readFileSync(domPath, 'utf8');
            if (!cur.includes('SIM_ERR_')) savedGoodDomain = cur;
            fs.writeFileSync(
              domPath,
              savedGoodDomain.replace(/export\s+function\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/, "export function $1($2) { throw new Error('SIM_ERR_500');"),
              'utf8',
            );
          }
          return res;
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          repairCallCount++;
          const domPath = path.join(ctx.workspacePath, 'src/repository.mjs');
          if (repairCallCount === 1) {
            fs.writeFileSync(
              domPath,
              savedGoodDomain.replace(/export\s+function\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/, "export function $1($2) { throw new Error('SIM_ERR_422');"),
              'utf8',
            );
            return { summary: 'Shifted to 422', rootCause: 'Toggled check 1', filesWritten: ['src/repository.mjs'], rawOutput: '' };
          }
          if (repairCallCount === 2) {
            fs.writeFileSync(
              domPath,
              `${savedGoodDomain.replace(/export\s+function\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/, "export function $1($2) { throw new Error('SIM_ERR_500');")}\n// circled\n`,
              'utf8',
            );
            return { summary: 'Circled back to 500', rootCause: 'Toggled check back', filesWritten: ['src/repository.mjs'], rawOutput: '' };
          }
          seenDeadEndMemoOnPivot = ctx.repairContext?.strategyInstruction ?? '';
          fs.writeFileSync(domPath, savedGoodDomain, 'utf8');
          return base.runTask(ctx);
        }
        return base.runTask(ctx);
      },
    });

    const orch = new PipelineOrchestrator(db, runners, path.join(pivotRoot, 'ws'));
    const proj = orch.createProject({
      name: '自动换路防重复报错熔断验证',
      requirement: '验证 API 模型首次出现 A->B->A 重复指纹时自动回退换路而不打断用户',
      requestedProfileId: 'api-service',
      runnerId: 'sim-api-autopivot',
      maxRepairAttempts: 5,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(detail.gates.map((g) => `${g.stageId}:${g.gateKey}:${g.status}:${g.title}`)).toEqual([]);
    expect(detail.run.status).toBe('completed');
    expect(detail.gates.some((g) => g.gateKey === 'GATE_LOOP_GUARD')).toBe(false);
    expect(seenDeadEndMemoOnPivot).toContain('[L2 DEAD-END MEMO');
    expect(seenDeadEndMemoOnPivot).toContain('SIM_ERR_500');
    db.close();
  });

  it('16. extracts Apple Porcelain light mobile tokens & first-tab Maestro smoke flow, boots test-imported server factory, and unwraps object endpoints + Bearer auth in financial DAST pack', async () => {
    // A. Light Porcelain CSS tokens & .app canvas background never fall back to dark #07130f, and Maestro uses firstTab.label
    const porcelainCss = [
      ':root {',
      '  --ff-color-ink: #1d1d1f;',
      '  --ff-color-porcelain: #fbfbfd;',
      '  --ff-color-brand: #0071e3;',
      '  --ff-surface-1: #ffffff;',
      '  --ff-surface-2: #f5f5f7;',
      '  --ff-radius-m: 14px;',
      '  --ff-radius-s: 10px;',
      '}',
    ].join('\n');
    const porcelainHtml = [
      '<!doctype html><html><head><style>',
      '.app { background: var(--ff-color-porcelain); }',
      '</style></head><body><div class="app">',
      '<nav class="tabbar">',
      '<button data-tab="markets"><svg viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8"/></svg>行情</button>',
      '<button data-tab="trade"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 17h16"/></svg>交易</button>',
      '</nav></div></body></html>',
    ].join('\n');
    const ds = extractPrototypeDesignSystemFromStrings(porcelainHtml, porcelainCss);
    expect(ds.colors.bg).toBe('#fbfbfd');
    expect(ds.colors.primary).toBe('#0071e3');

    const finWs = mkWs({
      '.pipeline/design-tokens.css': porcelainCss,
      '.pipeline/design-prototype.html': porcelainHtml,
      'app/app.json': JSON.stringify({ expo: { name: 'BTC交易平台移动端', ios: { bundleIdentifier: 'com.ff.btca608' } } }),
      '.maestro/smoke-flow.yaml': 'appId: com.ff.btca608\n# Maestro Smoke Check\n---\n- launchApp\n- tapOn:\n    id: "record-input"\n',
      'backend/migrations/001_finance.sql': 'CREATE TABLE IF NOT EXISTS finance_accounts (id TEXT PRIMARY KEY, available_balance INTEGER NOT NULL CHECK (available_balance >= 0));\nCREATE TABLE IF NOT EXISTS ledger_entries (id TEXT PRIMARY KEY, amount INTEGER NOT NULL);\n',
      'backend/src/api.mjs': "import http from 'node:http';\nexport function createMobileApiServer() { return { server: http.createServer((_q, s) => { s.writeHead(404); s.end(); }), db: { close() {} } }; }\n",
      'backend/src/server.mjs': [
        "import http from 'node:http';",
        "import crypto from 'node:crypto';",
        'export function createFinanceServer(_dbPath) {',
        '  let balance = 1_000_000;',
        '  const sessions = new Set();',
        '  const idem = new Map();',
        '  const runInTransaction = (fn) => fn();',
        '  const server = http.createServer((req, res) => {',
        '    let raw = "";',
        '    req.on("data", (c) => { raw += c; });',
        '    req.on("end", () => {',
        '      const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };',
        '      if (req.url === "/api/health") return send(200, { ok: true });',
        '      if (req.method === "POST" && req.url === "/api/v1/auth/demo-session") {',
        '        const tok = crypto.randomUUID(); sessions.add(tok); balance = 1_000_000;',
        '        return send(200, { token: tok });',
        '      }',
        '      const tok = String(req.headers.authorization ?? "").replace(/^Bearer\\s+/i, "");',
        '      if (!sessions.has(tok)) return send(401, { error: { code: "AUTH_REQUIRED" } });',
        '      if (req.method === "GET" && req.url === "/api/v1/accounts") {',
        '        return send(200, { accounts: [{ asset: "BTC", available_balance: "25000000" }, { asset: "USDT", available_balance: String(balance) }] });',
        '      }',
        '      if (req.method === "POST" && req.url === "/api/v1/orders") {',
        '        const body = JSON.parse(raw || "{}");',
        '        const key = String(req.headers["idempotency-key"] ?? "");',
        '        if (key && idem.has(key)) {',
        '          const prev = idem.get(key);',
        '          if (prev.raw !== raw) return send(409, { error: { code: "IDEMPOTENCY_PAYLOAD_MISMATCH" } });',
        '          return send(200, prev.resp);',
        '        }',
        '        const amt = body.amountBase;',
        '        if (typeof amt !== "number" || !Number.isInteger(amt) || amt <= 0 || amt > Number.MAX_SAFE_INTEGER) {',
        '          return send(400, { error: { code: "INVALID_AMOUNT" } });',
        '        }',
        '        const cost = Math.floor(amt / 2);',
        '        if (balance < cost) return send(422, { error: { code: "INSUFFICIENT_BALANCE" } });',
        '        runInTransaction(() => { balance -= cost; });',
        '        const resp = { order: { id: crypto.randomUUID(), amountBase: amt } };',
        '        if (key) idem.set(key, { raw, resp });',
        '        return send(201, resp);',
        '      }',
        '      return send(404, { error: "not found" });',
        '    });',
        '  });',
        '  return { server, db: { close() {} } };',
        '}',
      ].join('\n'),
      'tests/acceptance.test.mjs': "import { createFinanceServer } from '../backend/src/server.mjs';\n",
      '.pipeline/financial-contract.json': JSON.stringify({
        version: 1,
        setupEndpoint: { method: 'POST', path: '/api/v1/auth/demo-session', body: { deviceId: 'dev-1' }, tokenJsonPath: 'token' },
        balanceEndpoint: { method: 'GET', path: '/api/v1/accounts', authHeader: 'Authorization' },
        debitEndpoint: {
          method: 'POST',
          path: '/api/v1/orders',
          payload: { symbol: 'BTC-USDT', side: 'buy', orderType: 'market', amountBase: 100_000 },
        },
      }),
    });

    promoteDesignPrototypeToExpoRn(finWs, { overwriteAppEntry: true });
    const smokeYaml = fs.readFileSync(path.join(finWs, '.maestro/smoke-flow.yaml'), 'utf8');
    expect(smokeYaml).toContain('assertVisible: "行情"');
    expect(smokeYaml).not.toContain('BTC交易平台移动端');

    const booted = await bootWorkspaceServer(finWs, 'mobile');
    expect(booted).not.toBeNull();
    try {
      const finChecks = await runFinancialLedgerPack(finWs, booted);
      const failedFin = finChecks.filter((c) => !c.passed);
      expect(failedFin).toEqual([]);
      for (const c of finChecks) {
        expect(c.detail).not.toContain('[object Object]');
      }
    } finally {
      await booted?.close();
    }
  });

  it('17. discovers collectionPath and writeProbePath across delegated backend routers and ignores unimported S0 kit files in S5 DAST & stress packs', async () => {
    const { runAntiReverseAndTamperPack } = await import('../src/core/qa/anti-tamper-pack.js');
    const { runDataTierSecurityPack } = await import('../src/core/qa/data-tier-security-pack.js');
    const { runAdaptiveStressSuite } = await import('../src/core/qa/stress-profiler.js');

    const multiWs = mkWs({
      'app/app.json': JSON.stringify({
        expo: {
          name: 'BTC',
          jsEngine: 'hermes',
          android: { usesCleartextTraffic: false, allowBackup: false },
        },
      }),
      // Unimported S0 starter kit files (must NOT cause false createRequestIntegrityGuard / parseAndSanitizeJsonBody expectations)
      'backend/src/resilience.mjs': 'export function createRequestIntegrityGuard() { return () => true; }\n',
      'backend/src/data-security.mjs': 'export function parseAndSanitizeJsonBody(raw) { return JSON.parse(raw); }\n',
      'backend/src/api.mjs': [
        "import http from 'node:http';",
        "import { createRequestIntegrityGuard } from './resilience.mjs';",
        "import { parseAndSanitizeJsonBody } from './data-security.mjs';",
        'export function createMobileApiServer() {',
        '  const g = createRequestIntegrityGuard(); void g; void parseAndSanitizeJsonBody;',
        '  return { server: http.createServer((_q, s) => { s.writeHead(404); s.end(); }), db: { close() {} } };',
        '}',
      ].join('\n'),
      // Active delegated server + router graph imported by tests/acceptance.test.mjs
      'backend/src/server.mjs': [
        "import http from 'node:http';",
        "import { createFinanceRouter } from './finance-api.mjs';",
        'export function createFinanceServer(_dbPath) {',
        '  const route = createFinanceRouter();',
        '  const server = http.createServer((req, res) => { void route(req, res); });',
        '  return { server, db: { close() {} } };',
        '}',
      ].join('\n'),
      'backend/src/finance-api.mjs': [
        "import crypto from 'node:crypto';",
        'const nonces = new Set();',
        'export function createFinanceRouter() {',
        '  return async function financeRouter(req, res) {',
        '    const url = new URL(req.url ?? "/", "http://127.0.0.1");',
        '    const pathname = url.pathname;',
        '    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };',
        '    if (req.method === "GET" && pathname === "/api/health") return send(200, { ok: true });',
        '    if (req.method === "GET" && pathname === "/api/v1/markets") return send(200, { markets: [{ symbol: "BTC-USDT" }] });',
        '    if (req.method === "POST" && pathname === "/api/v1/auth/demo-session") {',
        '      const tsHeader = req.headers["x-timestamp"];',
        '      const nonceHeader = req.headers["x-nonce"];',
        '      if (tsHeader !== undefined || nonceHeader !== undefined) {',
        '        const ts = Number(tsHeader);',
        '        const nonce = String(nonceHeader ?? "").trim();',
        '        if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000 || nonce.length < 12) return send(401, { error: "REPLAY_INVALID" });',
        '        if (nonces.has(nonce)) return send(409, { error: "NONCE_REPLAYED" });',
        '        nonces.add(nonce);',
        '      }',
        '      let size = 0; const chunks = [];',
        '      for await (const c of req) { size += c.length; if (size > 256 * 1024) return send(413, { error: "TOO_LARGE" }); chunks.push(c); }',
        '      const raw = Buffer.concat(chunks).toString("utf8");',
        '      try {',
        '        const parsed = raw ? JSON.parse(raw) : {};',
        '        delete parsed.__proto__;',
        '      } catch { return send(400, { error: "BAD_JSON" }); }',
        '      return send(200, { token: crypto.randomUUID() });',
        '    }',
        '    return send(404, { error: "NOT_FOUND" });',
        '  };',
        '}',
      ].join('\n'),
      'tests/acceptance.test.mjs': "import { createFinanceServer } from '../backend/src/server.mjs';\n",
    });

    const booted = await bootWorkspaceServer(multiWs, 'mobile');
    expect(booted).not.toBeNull();
    expect(booted?.entryRel).toBe('backend/src/server.mjs');
    expect(booted?.collectionPath).toBe('/api/v1/markets');
    expect(booted?.writeProbePath).toBe('/api/v1/auth/demo-session');

    try {
      const antiTamper = await runAntiReverseAndTamperPack(multiWs, booted, { targetType: 'mobile' });
      expect(antiTamper.filter((c) => !c.passed)).toEqual([]);

      const dataTier = await runDataTierSecurityPack(multiWs, booted, { targetType: 'mobile' });
      const liveBomb = dataTier.find((c) => c.id === 'SEC_LIVE_JSON_BOMB_AND_POLLUTION_DAST');
      expect(liveBomb?.passed).toBe(true);

      const stress = await runAdaptiveStressSuite(booted!, { tier: 'deep', isStaticMockOnly: false, p95LimitMs: 1000, childPid: booted?.childPid });
      expect(stress.checks.filter((c) => !c.passed)).toEqual([]);
    } finally {
      await booted?.close();
    }
  });

  it('18. catches Web readonly-kit directory scans, frozen schema/prototype contradictions, assert.notMatch, stale #item-title scenarios, and prototype-runtime.js class false positives', async () => {
    const { inspectReadonlyKitTestDeadlocks } = await import('../src/core/orchestration/stage-contracts.js');
    const { auditPrototypeToProductionParity } = await import('../src/core/qa/pixel-parity.js');
    const { promoteDesignPrototypeToPublic } = await import('../src/core/design-system.js');

    const webProto = [
      '<!doctype html><html lang="zh-CN"><head><title>窑台 BTC · 现货交易工作台</title>',
      '<style>.pair-name{font-weight:700}.mc-top{display:flex}.chg{color:green}</style></head><body>',
      '<header><nav><button data-nav="market">行情交易</button><button data-nav="orders">订单</button><button data-nav="wallet">钱包</button><button data-nav="audit">审计</button></nav>',
      '<h1>窑台 YAO·BTC</h1><svg width="16" height="16"><path d="M1 1h10"/></svg></header>',
      '<main><section id="s1"></section><section id="s2"></section><section id="s3"></section><section id="s4"></section></main>',
      '<script>function renderRow(){ const d=document.createElement("div"); d.className="pair-name mc-top chg"; }</script>',
      '</body></html>',
    ].join('\n');

    const webWs = mkWs({
      '.pipeline/design-spec.json': JSON.stringify({ mode: 'generated', authoredBy: 'ai-art-director' }),
      '.pipeline/design-prototype.html': webProto,
      '.pipeline/schema.sql': 'CREATE TABLE IF NOT EXISTS users (id UUID PRIMARY KEY);\nCREATE TABLE IF NOT EXISTS auth_sessions (id UUID PRIMARY KEY);\n',
      '.pipeline/acceptance-scenarios.json': JSON.stringify({
        version: 1,
        scenarios: [{ id: 's1', kind: 'browser', steps: [{ id: '1', action: 'fill', selector: '#item-title', value: 'hello' }] }],
      }),
      'tests/acceptance.test.mjs': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import fs from 'node:fs/promises';",
        "import path from 'node:path';",
        "test('AC-2: bad node assert', () => { assert.notMatch('abc', /xyz/); });",
        "test('AC-25: public line count without excluding globe-3d', async () => {",
        "  const dirs = ['public', 'public/ui'];",
        "  for (const dir of dirs) {",
        "    const entries = await fs.readdir(dir, { withFileTypes: true });",
        "    for (const e of entries) { const lines = (await fs.readFile(path.join(dir, e.name), 'utf8')).split('\\n'); assert.ok(lines.length <= 550, 'hard limit 550 lines'); }",
        "  }",
        "});",
        "test('AC-27: wrong schema table name', async () => {",
        "  const sql = await fs.readFile('.pipeline/schema.sql', 'utf8');",
        "  assert.match(sql, /CREATE TABLE[^;]*\\bdemo_sessions\\b/i, 'table demo_sessions exists');",
        "});",
        "test('AC-30: wrong data-nav and dynamic classes on static html', async () => {",
        "  const html = await fs.readFile('public/index.html', 'utf8');",
        "  for (const nav of ['markets', 'trade', 'orders']) assert.match(html, new RegExp(`data-nav=[\"']${nav}[\"']`));",
        "  for (const cls of ['mc-top', 'pair-name']) assert.match(html, new RegExp(`class=[\"'][^\"']*\\\\b${cls}\\\\b`));",
        "});",
        "test('AC-31: forbids svg on svg prototype', async () => {",
        "  const html = await fs.readFile('public/index.html', 'utf8');",
        "  assert.match(html, /data-ff-icon=[\"']wallet[\"']/);",
        "  assert.doesNotMatch(html, /<svg[\\s\\S]*?<\\/svg>/i);",
        "});",
      ].join('\n'),
    });

    promoteDesignPrototypeToPublic(webWs);
    const promotedHtml = fs.readFileSync(path.join(webWs, 'public/index.html'), 'utf8');
    expect(promotedHtml).toContain('name="description"');
    expect(promotedHtml).toContain('property="og:title"');

    fs.mkdirSync(path.join(webWs, 'public/ui'), { recursive: true });
    fs.writeFileSync(
      path.join(webWs, 'public/ui/feedback.js'),
      'export function toast(el){ el.classList.add("show"); el.classList.add("toast-out"); }\n',
      'utf8'
    );

    const parityFindings = auditPrototypeToProductionParity(webWs, { forceCheck: true });
    expect(parityFindings.filter((f) => f.severity === 'critical')).toEqual([]);

    const kitErrs = inspectReadonlyKitTestDeadlocks(webWs, ['tests/acceptance.test.mjs']);
    expect(kitErrs.some((e) => e.includes('AC-25') && e.includes('globe-3d.js'))).toBe(true);

    const preContractErrs = inspectPreLockTestContracts(webWs, ['.pipeline/acceptance-scenarios.json']);
    expect(preContractErrs.some((e) => e.includes('STALE_SCAFFOLD_TEST_LOCK') && e.includes('#item-title'))).toBe(true);

    const selfErrs = inspectSelfContradictoryTestDeadlocks(webWs, ['tests/acceptance.test.mjs']);
    expect(selfErrs.some((e) => e.includes('assert.notMatch'))).toBe(true);
    expect(selfErrs.some((e) => e.includes('AC-27'))).toBe(true);
    expect(selfErrs.some((e) => e.includes('AC-30') && e.includes('data-nav'))).toBe(true);
    expect(selfErrs.some((e) => e.includes('AC-31') && e.includes('<svg>'))).toBe(true);
  });

  it('19. prevents false stop_stagnation from 1-test module-crash poisoning (btc-4892 repro), pinpoints !/regex/.test() comment hits, and blocks S3 unwritten-file locks & QA-only slices', async () => {
    const { extractSalientErrorExcerpt } = await import('../src/core/anti-loop.js');
    const { normalizeTaskSlices } = await import('../src/core/orchestration/task-slices.js');

    // A. Exact btc-4892 SLICE-3 reproduction:
    // Initial: # tests 18, # pass 1, # fail 17
    // Attempt 1: file import crash -> # tests 1, # pass 0, # fail 1 (MUST NOT poison bestSameLayerFailCount = 1!)
    // Attempt 2: # tests 18, # pass 6, # fail 12 (monotonic improvement!)
    // Attempt 3: # tests 18, # pass 7, # fail 11 (monotonic improvement!)
    // Attempt 4: # tests 18, # pass 10, # fail 8 (monotonic improvement — MUST return 'continue', NOT 'stop_stagnation'!)
    const hubDiff = (n: number) =>
      `diff --git a/backend/src/btc/contract-store.mjs b/backend/src/btc/contract-store.mjs\n--- a/backend/src/btc/contract-store.mjs\n+++ b/backend/src/btc/contract-store.mjs\n@@ -1 +1 @@\n-export const v = ${n - 1};\n+export const v = ${n};\n`;

    const guard = new RepairLoopGuard('btc-4892-s0');
    guard.recordInitialFailure(
      'L2_TEST',
      'TAP version 13\nok 1 - AC-0\nnot ok 2 - AC-1: 404 !== 200\n# tests 18\n# pass 1\n# fail 17\n',
    );

    const r1 = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError:
        "TAP version 13\nnot ok 1 - tests/acceptance.test.mjs\n  ---\n  failureType: 'testCodeFailure'\n  exitCode: 1\n  error: 'test failed'\n  code: 'ERR_TEST_FAILURE'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 0\n# fail 1\n",
      rootCause: 'refactored contract-server export',
      gitDiff: hubDiff(1),
      postStateHash: 'btc-4892-s1',
    });
    expect(r1.verdict).toBe('continue');

    const r2 = guard.evaluateAttempt({
      attemptNo: 2,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'TAP version 13\nok 1 - AC-1\nok 2 - AC-2\nnot ok 3 - AC-3: 201 !== 200\n# tests 18\n# pass 6\n# fail 12\n',
      rootCause: 'aligned createContractServer',
      gitDiff: hubDiff(2),
      postStateHash: 'btc-4892-s2',
    });
    expect(r2.verdict).toBe('continue');

    const r3 = guard.evaluateAttempt({
      attemptNo: 3,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'TAP version 13\nok 1 - AC-1\nnot ok 4 - AC-3: precision\n# tests 18\n# pass 7\n# fail 11\n',
      rootCause: 'normalized BTC-USDT symbol',
      gitDiff: hubDiff(3),
      postStateHash: 'btc-4892-s3',
    });
    expect(r3.verdict).toBe('continue');

    const r4 = guard.evaluateAttempt({
      attemptNo: 4,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError:
        "TAP version 13\nok 1 - AC-1\nok 6 - AC-6\nnot ok 7 - AC-26: error: 'API must not SELECT *'\n# tests 18\n# pass 10\n# fail 8\n",
      rootCause: 'added significantDecimals & demo session 200',
      gitDiff: hubDiff(4),
      postStateHash: 'btc-4892-s4',
    });
    expect(r4.verdict).toBe('continue');
    expect(guard.isMakingMonotonicProgress()).toBe(true);

    // A2. Persisted SQLite error_summary round-trip also preserves TAP scale and ignores 1-test crash poisoning
    const hydratedGuard = new RepairLoopGuard('btc-4892-hydrated-0');
    hydratedGuard.hydrateFromPersistedAttempts([
      {
        attemptNo: 1,
        gateLayer: 'L2_TEST',
        errorFingerprint: 'fp-init',
        loopVerdict: 'continue',
        errorSummary: extractSalientErrorExcerpt('TAP version 13\nnot ok 1 - AC-1\n# tests 18\n# pass 1\n# fail 17\n', 1200),
        rootCause: 'attempt 1',
        gitDiff: hubDiff(1),
      },
      {
        attemptNo: 2,
        gateLayer: 'L2_TEST',
        errorFingerprint: 'fp-crash',
        loopVerdict: 'continue',
        errorSummary: extractSalientErrorExcerpt(
          "TAP version 13\nnot ok 1 - tests/acceptance.test.mjs\n  exitCode: 1\n  code: 'ERR_TEST_FAILURE'\n# tests 1\n# pass 0\n# fail 1\n",
          1200,
        ),
        rootCause: 'attempt 2',
        gitDiff: hubDiff(2),
      },
    ]);
    hydratedGuard.recordInitialFailure('L2_TEST', 'TAP version 13\nnot ok 3 - AC-3\n# tests 18\n# pass 6\n# fail 12\n');
    expect(
      hydratedGuard.evaluateAttempt({
        attemptNo: 3,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: 'TAP version 13\nnot ok 4 - AC-4\n# tests 18\n# pass 7\n# fail 11\n',
        rootCause: 'attempt 3',
        gitDiff: hubDiff(3),
        postStateHash: 'btc-4892-hydrated-3',
      }).verdict,
    ).toBe('continue');

    // B. Symmetric case: initial failure itself is a 1-test module-load crash, followed by unlocking the 18-test suite
    const symGuard = new RepairLoopGuard('sym-0');
    symGuard.recordInitialFailure(
      'L2_TEST',
      "TAP version 13\nnot ok 1 - tests/acceptance.test.mjs\n  code: 'ERR_TEST_FAILURE'\n  exitCode: 1\n# tests 1\n# pass 0\n# fail 1\n",
    );
    expect(
      symGuard.evaluateAttempt({
        attemptNo: 1,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: 'TAP version 13\nok 1 - AC-1\nnot ok 2 - AC-2\n# tests 18\n# pass 5\n# fail 13\n',
        rootCause: 'fixed missing export',
        gitDiff: hubDiff(1),
        postStateHash: 'sym-1',
      }).verdict,
    ).toBe('continue');
    expect(
      symGuard.evaluateAttempt({
        attemptNo: 2,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: 'TAP version 13\nok 1 - AC-1\nnot ok 3 - AC-3\n# tests 18\n# pass 9\n# fail 9\n',
        rootCause: 'fixed AC-2',
        gitDiff: hubDiff(2),
        postStateHash: 'sym-2',
      }).verdict,
    ).toBe('continue');
    expect(
      symGuard.evaluateAttempt({
        attemptNo: 3,
        previousLayer: 'L2_TEST',
        nextLayer: 'L2_TEST',
        nextError: 'TAP version 13\nok 1 - AC-1\nnot ok 4 - AC-4\n# tests 18\n# pass 12\n# fail 6\n',
        rootCause: 'fixed AC-3',
        gitDiff: hubDiff(3),
        postStateHash: 'sym-3',
      }).verdict,
    ).toBe('continue');

    // C. diagnoseCausalFaultContext pinpoints !/SELECT \*/i.test(api) matching a JSDoc comment line
    const commentWs = mkWs({
      'backend/src/btc/server.mjs': [
        'export function probeDatabase(db) {',
        '  // 参数化数据库就绪探针；严禁 SELECT *，只读取显式常量列。',
        "  return db.prepare('SELECT 1 AS ok').get();",
        '}',
      ].join('\n'),
      'tests/contracts/static-contracts.mjs': [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "import assert from 'node:assert/strict';",
        'export function check(ROOT) {',
        "  const api = fs.readFileSync(path.join(ROOT, 'backend/src/btc/server.mjs'), 'utf8');",
        "  assert.ok(!/SELECT \\*/i.test(api), 'API must not SELECT *');",
        '}',
      ].join('\n'),
    });
    const diag = diagnoseCausalFaultContext(
      commentWs,
      'L2_TEST',
      "not ok 7 - AC-26\n  error: 'API must not SELECT *'\n  stack: |-\n    TestContext.<anonymous> (file://" +
        path.join(commentWs, 'tests/contracts/static-contracts.mjs') +
        ':6:10)',
    );
    expect(diag).toContain('FORBIDDEN_MATCH in backend/src/btc/server.mjs');
    expect(diag).toContain('L2:');
    expect(diag).toContain('严禁 SELECT *');

    // D. S3 pre-lock validator catches hardcoded readFileSync on unwritten internal backend submodule paths
    const brittleS3Ws = mkWs({
      'backend/src/api.mjs': 'export function createMobileApiServer() {}\n',
      'backend/src/store.mjs': 'export function openMobileDb() {}\n',
      'tests/contracts/static-contracts.mjs': [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "const api = fs.readFileSync(path.join(process.cwd(), 'backend/src/btc/server.mjs'), 'utf8');",
        "const money = fs.readFileSync(path.join(process.cwd(), 'backend/src/btc/money.mjs'), 'utf8');",
      ].join('\n'),
    });
    const s3Errs = inspectPreLockTestContracts(brittleS3Ws, ['tests/contracts/static-contracts.mjs']);
    expect(s3Errs.some((e) => e.includes('backend/src/btc/server.mjs'))).toBe(true);

    // E. normalizeTaskSlices folds redundant QA-only gate slice into preceding production slice
    const sliceWs = mkWs({ 'tests/acceptance.test.mjs': '// test\n' });
    const folded = normalizeTaskSlices(
      {
        tasks: [
          { id: 'SLICE-1', title: 'BTC 后端账本与接口', scope: 'backend', description: '实现后端 API', acceptanceCriteria: ['AC-1'], testFiles: ['tests/acceptance.test.mjs'] },
          { id: 'SLICE-2', title: 'Taro 小程序五 Tab', scope: 'mobile', description: '实现小程序前端', acceptanceCriteria: ['AC-2'], testFiles: ['tests/acceptance.test.mjs'] },
          { id: 'SLICE-3', title: '质量门禁：AC-1..AC-30 契约测试、小程序 Maestro 流程与验收场景', scope: 'integration', description: '由 QA 维护 tests/acceptance.test.mjs 与 .maestro/smoke-flow.yaml', acceptanceCriteria: ['AC-25', 'AC-29'], testFiles: ['tests/acceptance.test.mjs', '.maestro/smoke-flow.yaml'] },
        ],
      },
      sliceWs,
    );
    expect(folded.length).toBe(2);
    expect(folded[1]!.acceptanceCriteria).toContain('AC-25');
  });

  it('20. self-heals S4/S5 mini-program build-bundle failures instead of crashing, blocks stale S0 e2e lock at S3, traces child build scripts, and rewinds premature folded-slice S5 runs', async () => {
    // A. S3 pre-lock validator catches unmodified S0 tests/mobile-contract-e2e.mjs (/api/records) EVEN BEFORE S4 replaces backend/src/api.mjs
    const s3StaleE2eWs = mkWs({
      'app/App.tsx': 'export default function App() { return null; }\n',
      '.pipeline/02-spec.md': '# BTC Spot Spec\n- GET /api/v1/markets\n- POST /api/v1/auth/demo-session\n- POST /api/v1/orders\n',
      'backend/src/api.mjs': "export function createMobileApiServer() { /* still S0 /api/records scaffold during S3 */ return '/api/records'; }\n",
      'tests/mobile-contract-e2e.mjs':
        "import assert from 'node:assert/strict';\nawait fetch('/api/records', { method: 'POST', body: JSON.stringify({ title: 'Mobile Sync Entry' }) });\n",
    });
    const s3StaleErrs = inspectPreLockTestContracts(s3StaleE2eWs, ['tests/mobile-contract-e2e.mjs']);
    expect(s3StaleErrs.some((e) => e.includes('STALE_SCAFFOLD_TEST_LOCK'))).toBe(true);

    // Downstream deadlock detector also catches already-locked stale S0 mobile-contract-e2e.mjs once S4 replaced backend/src/api.mjs
    fs.writeFileSync(path.join(s3StaleE2eWs, 'backend/src/api.mjs'), 'export function createMobileApiServer() { return "/api/v1/markets"; }\n', 'utf8');
    const postS4Deadlocks = inspectSelfContradictoryTestDeadlocks(s3StaleE2eWs, ['tests/mobile-contract-e2e.mjs']);
    expect(postS4Deadlocks.some((e) => e.includes('STALE_SCAFFOLD_TEST_LOCK'))).toBe(true);

    // B. diagnoseCausalFaultContext follows gateCommand (`node scripts/build-bundle.mjs` -> `scripts/verify-miniprogram-contract.mjs`) and flags single-file app/App.tsx scan
    const mpBuildWs = mkWs({
      'app/App.tsx': "import { OrderForm } from './src/components/OrderForm';\nexport default function App() { return <OrderForm />; }\n",
      'app/src/components/OrderForm.tsx': '<View testID="order-form"><Pressable testID="review-order" style={{ backgroundColor: "#c94b32" }} /></View>\n',
      'scripts/build-bundle.mjs': [
        "import { spawnSync } from 'node:child_process';",
        "const r = spawnSync(process.execPath, ['scripts/verify-miniprogram-contract.mjs'], { stdio: 'inherit' });",
        'process.exit(r.status ?? 1);',
      ].join('\n'),
      'scripts/verify-miniprogram-contract.mjs': [
        "import fs from 'node:fs';",
        "const appSource = fs.readFileSync('app/App.tsx', 'utf8');",
        "for (const id of ['order-form', 'review-order']) {",
        '  if (!appSource.includes(id)) { console.error(`主界面缺少 testID ${id}`); process.exit(1); }',
        '}',
      ].join('\n'),
    });
    const buildDiag = diagnoseCausalFaultContext(
      mpBuildWs,
      'L1_STATIC',
      '小程序契约验证失败：\n- 主界面缺少 testID order-form\n- 主界面缺少 testID review-order\n- 视觉冻结色板缺少 #c94b32',
      'node scripts/build-bundle.mjs',
    );
    expect(buildDiag).toContain('Fault Site: scripts/verify-miniprogram-contract.mjs');
    expect(buildDiag).toContain('MODULAR_APP_SINGLE_FILE_SCAN');

    // C. End-to-end PipelineOrchestrator: S4 & S5 NEVER crash with uncaught `构建失败` when `scripts/build-bundle.mjs` fails;
    //    instead `repair-engineer` gets `run_check({ kind: "build" })` + causal trace and heals `scripts/verify-miniprogram-contract.mjs` cleanly!
    const e2eRoot = mkWs({});
    const db = new ForgeFlowDB(path.join(e2eRoot, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const base = runners.get('builtin-sandbox');
    let injectedBrokenBuild = false;
    let repairSawModularHint = false;

    runners.register({
      info: {
        id: 'sim-mp-build-heal',
        name: 'Simulated Mini-Program Build Healer',
        kind: 'api',
        available: true,
        description: 'Injects btc-4892 single-file verify-miniprogram-contract.mjs bug and heals via repair-engineer',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          const res = await base.runTask(ctx);
          const appTsxPath = path.join(ctx.workspacePath, 'app/App.tsx');
          if (fs.existsSync(appTsxPath)) {
            const curApp = fs.readFileSync(appTsxPath, 'utf8');
            if (curApp.split(/\r?\n/).length < 95) {
              const pad = Array.from({ length: 45 }, (_, i) => `// domain line ${i + 1}`).join('\n');
              fs.writeFileSync(appTsxPath, `${curApp}\n${pad}\n`, 'utf8');
            }
          }
          if (!injectedBrokenBuild) {
            injectedBrokenBuild = true;
            fs.mkdirSync(path.join(ctx.workspacePath, 'app/src/components'), { recursive: true });
            fs.writeFileSync(
              path.join(ctx.workspacePath, 'app/src/components/OrderForm.tsx'),
              'export const OrderForm = () => ({ testID: "order-form", cta: "review-order", up: "#c94b32" });\n',
              'utf8',
            );
            fs.writeFileSync(
              path.join(ctx.workspacePath, 'scripts/verify-miniprogram-contract.mjs'),
              [
                "import fs from 'node:fs';",
                "const appSource = fs.readFileSync('app/App.tsx', 'utf8');",
                "if (!appSource.includes('order-form') || !appSource.includes('#c94b32')) {",
                "  console.error('小程序契约验证失败：\\n- 主界面缺少 testID order-form\\n- 视觉冻结色板缺少 #c94b32');",
                '  process.exit(1);',
                '}',
              ].join('\n'),
              'utf8',
            );
            fs.writeFileSync(
              path.join(ctx.workspacePath, 'scripts/build-bundle.mjs'),
              [
                "import { spawnSync } from 'node:child_process';",
                "import fs from 'node:fs';",
                "const r = spawnSync(process.execPath, ['scripts/verify-miniprogram-contract.mjs'], { stdio: 'inherit' });",
                'if (r.status !== 0) process.exit(r.status ?? 1);',
                "fs.mkdirSync('dist', { recursive: true });",
                "fs.writeFileSync('dist/mobile-build.json', JSON.stringify({ ok: true }));",
              ].join('\n'),
              'utf8',
            );
          }
          return res;
        }
        if (ctx.role === 'repair-engineer' && ctx.repairContext?.errorOutput.includes('小程序契约验证失败')) {
          const prompt = buildStagePrompt(ctx);
          repairSawModularHint = prompt.includes('MODULAR_APP_SINGLE_FILE_SCAN') && prompt.includes('scripts/verify-miniprogram-contract.mjs');
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'scripts/verify-miniprogram-contract.mjs'),
            [
              "import fs from 'node:fs';",
              "import path from 'node:path';",
              "const files = ['app/App.tsx', ...fs.readdirSync('app/src', { recursive: true }).filter((f) => /\\.(ts|tsx)$/.test(String(f))).map((f) => path.join('app/src', String(f)))];",
              "const appSource = files.map((f) => fs.readFileSync(f, 'utf8')).join('\\n');",
              "if (!appSource.includes('order-form') || !appSource.includes('#c94b32')) process.exit(1);",
            ].join('\n'),
            'utf8',
          );
          return {
            summary: '改为递归扫描 app/App.tsx 与 app/src/** 校验契约',
            rootCause: 'verify-miniprogram-contract.mjs 仅读取单文件 app/App.tsx 导致组件拆分后误报',
            filesWritten: ['scripts/verify-miniprogram-contract.mjs'],
            rawOutput: '',
          };
        }
        if (ctx.stageId === 'S5_STAGE_VERIFY' && ctx.role === 'code-reviewer') {
          return { summary: 'approved', filesWritten: [], rawOutput: JSON.stringify({ approved: true, summary: 'LGTM', findings: [] }) };
        }
        return base.runTask(ctx);
      },
    });

    const orch = new PipelineOrchestrator(db, runners, path.join(e2eRoot, 'ws'));
    const proj = orch.createProject({
      name: 'BTC小程序构建契约自愈验证',
      requirement: '构建 BTC 交易微信小程序，覆盖行情、限价下单与资产流水',
      requestedProfileId: 'mobile-expo',
      runnerId: 'sim-mp-build-heal',
      maxRepairAttempts: 4,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);

    const detail = orch.getRunDetail(run.id)!;
    expect(detail.gates.map((g) => `${g.stageId}/${g.gateKey}:${g.status}: ${g.title} — ${g.description}`)).toEqual([]);
    expect(detail.run.status).toBe('completed');
    expect(repairSawModularHint).toBe(true);

    // D. Prematurely-advanced S5 run (when folded SLICE-3 had not passed full gates) auto-rewinds to S4_BUILD_HEAL on resumeRun
    const proj2 = orch.createProject({
      name: 'BTC小程序折叠切片恢复回退验证',
      requirement: '构建 BTC 交易微信小程序，验证折叠切片恢复时不跳过全量门禁',
      requestedProfileId: 'mobile-expo',
      runnerId: 'builtin-sandbox',
      maxRepairAttempts: 3,
      requireGate1: false,
      requireGate2: false,
    });
    const run2 = orch.startRun(proj2.id);
    await orch.waitForRunIdle(run2.id);
    const ws2 = proj2.workspacePath;
    fs.writeFileSync(
      path.join(ws2, '.pipeline/03-tasks.json'),
      JSON.stringify({
        tasks: [
          { id: 'SLICE-1', title: '后端', scope: 'backend', description: '后端', acceptanceCriteria: ['AC-1'], testFiles: ['tests/acceptance.test.mjs'] },
          { id: 'SLICE-2', title: '小程序', scope: 'mobile', description: '小程序', acceptanceCriteria: ['AC-2'], testFiles: ['tests/acceptance.test.mjs'] },
          { id: 'SLICE-3', title: '质量门禁：契约测试与验收', scope: 'integration', description: '由 QA 维护 tests/acceptance.test.mjs', acceptanceCriteria: ['AC-3'], testFiles: ['tests/acceptance.test.mjs'] },
        ],
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws2, '.pipeline/s4-progress.json'),
      JSON.stringify({
        runId: run2.id,
        iterationNo: 1,
        draftedSlices: ['SLICE-1', 'SLICE-2', 'SLICE-3'],
        verifiedSlices: ['SLICE-1', 'SLICE-2'],
      }),
      'utf8',
    );
    db.updateRun(run2.id, { status: 'failed', currentStage: 'S5_STAGE_VERIFY', errorMessage: '构建失败' });
    const resumed = orch.resumeRun(run2.id);
    expect(resumed.currentStage).toBe('S4_BUILD_HEAL');
    await orch.waitForRunIdle(run2.id);
    expect(orch.getRunDetail(run2.id)!.run.status).toBe('completed');
    db.close();
  });

  it('21. fails fast (<2.5s) with exact BigInt stack on uncaught async http.createServer rejection, localizes hung AC-N test & BigInt/async server hazards, strips passing Subtest headers, and auto-reverts timeout regressions', async () => {
    const ws = mkWs({
      'package.json': JSON.stringify({
        name: 'btc-hang-repro',
        type: 'module',
        scripts: { test: 'node --test tests/acceptance.test.mjs' },
      }),
      'backend/src/btc/contract-server.mjs': [
        "import http from 'node:http';",
        'function sendJson(res, status, payload) {',
        '  const body = JSON.stringify(payload);',
        "  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });",
        '  res.end(body);',
        '}',
        'async function handle(req, res) {',
        "  if (req.url === '/api/v1/markets') return sendJson(res, 200, { items: [{ symbol: 'BTC/USDT', lastPrice: '68420.15' }] });",
        "  if (req.url === '/api/health') return sendJson(res, 200, { ok: true });",
        "  if (req.url === '/api/v1/wallet/accounts') {",
        "    const accounts = [{ assetCode: 'BTC', availableMinor: BigInt(150000000), frozenMinor: BigInt(0) }];",
        '    return sendJson(res, 200, { data: { accounts } });',
        '  }',
        "  return sendJson(res, 404, { code: 'NOT_FOUND' });",
        '}',
        'export function createContractServer() {',
        '  const server = http.createServer((req, res) => handle(req, res));',
        '  return { server };',
        '}',
      ].join('\n'),
      'tests/acceptance.test.mjs': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { createContractServer } from '../backend/src/btc/contract-server.mjs';",
        'const { server } = createContractServer();',
        "await new Promise((r) => server.listen(0, '127.0.0.1', r));",
        'const base = `http://127.0.0.1:${server.address().port}`;',
        'test.after(() => server.close());',
        "test('AC-1: 游客可匿名获取 BTC/USDT 行情', async () => {",
        "  const res = await fetch(`${base}/api/v1/markets`);",
        '  assert.equal(res.status, 200);',
        '});',
        "test('AC-2: 健康检查与错误响应为统一 JSON', async () => {",
        "  const res = await fetch(`${base}/api/health`);",
        '  assert.equal(res.status, 200);',
        '});',
        "test('AC-3: 一键演示会话创建隔离用户、钱包、Token 与审计', async () => {",
        "  const res = await fetch(`${base}/api/v1/wallet/accounts`);",
        '  assert.equal(res.status, 200);',
        '});',
      ].join('\n'),
    });

    // A. Real run_check tool execution breaks the node:test + http.createServer deadlock in < 2.5s and exposes exact BigInt stack
    const t0 = Date.now();
    const checkOut = await executeWorkspaceTool(
      ws,
      'run_check',
      { kind: 'test', path: 'tests/acceptance.test.mjs' },
      { lockedFiles: new Set(), filesWritten: new Set(), skippedReadonlyFiles: new Set() },
    );
    const elapsedMs = Date.now() - t0;
    expect(elapsedMs).toBeLessThan(2500);
    expect(checkOut).toContain('UNHANDLED_ASYNC_REJECTION');
    expect(checkOut).toContain('Do not know how to serialize a BigInt');
    expect(checkOut).toContain('contract-server.mjs');
    const shortReason = extractToolCheckFailureReason(checkOut, 180);
    expect(shortReason).toContain('BigInt');

    // B. Even on a pure non-throwing 60000ms timeout TAP log, passing AC-1/AC-2 Subtest headers are stripped and AC-3 + server hazards are pinpointed
    const rawTimeoutTap = [
      'TAP version 13',
      '# Subtest: AC-1: 游客可匿名获取 BTC/USDT 行情',
      'ok 1 - AC-1: 游客可匿名获取 BTC/USDT 行情',
      '  ---',
      '  duration_ms: 9.922',
      "  type: 'test'",
      '  ...',
      '# Subtest: AC-2: 健康检查与错误响应为统一 JSON',
      'ok 2 - AC-2: 健康检查与错误响应为统一 JSON',
      '  ---',
      '  duration_ms: 4.598',
      "  type: 'test'",
      '  ...',
      'Command timed out after 60000ms',
    ].join('\n');

    const excerpt = extractSalientErrorExcerpt(rawTimeoutTap, 320);
    expect(excerpt).not.toContain('AC-1');
    expect(excerpt).not.toContain('AC-2');
    expect(excerpt).toContain('Command timed out after 60000ms');

    const diag = diagnoseCausalFaultContext(ws, 'L2_TEST', rawTimeoutTap, 'node --test tests/acceptance.test.mjs');
    expect(diag).toContain('AC-3');
    expect(diag).toContain('tests/acceptance.test.mjs');
    expect(diag).toContain('contract-server.mjs');
    expect(diag).toMatch(/UNCAUGHT_ASYNC_HTTP_HANDLER|http\.createServer/i);
    expect(diag).toMatch(/BigInt/i);

    // C. Mid-suite file crash / timeout after 2 passing tests is treated as truncated suite abort (never poisons failCount=1),
    // and introducing a test hang/timeout after a non-timeout L2 failure triggers immediate revert_regression!
    const midSuiteAbortTap = [
      rawTimeoutTap.replace('Command timed out after 60000ms', ''),
      '# Subtest: tests/acceptance.test.mjs',
      'not ok 1 - tests/acceptance.test.mjs',
      '  ---',
      '  exitCode: 1',
      "  error: 'test failed'",
      "  code: 'ERR_TEST_FAILURE'",
      '  ...',
      '1..3',
      '# tests 3',
      '# pass 2',
      '# fail 1',
    ].join('\n');
    expect(extractGateFailureMetrics('L2_TEST', midSuiteAbortTap)).toBeNull();
    expect(extractGateFailureMetrics('L2_TEST', rawTimeoutTap)).toBeNull();

    const guard = new RepairLoopGuard('state-attempt-8');
    const prevErr = "not ok 10 - AC-8/9/12: 幂等下单 | 201 !== 200 | code: 'ERR_ASSERTION' | [TAP: tests=18 pass=11 fail=7]";
    guard.recordInitialFailure('L2_TEST', prevErr);
    const ev = guard.evaluateAttempt({
      attemptNo: 9,
      previousLayer: 'L2_TEST',
      previousError: prevErr,
      nextLayer: 'L2_TEST',
      nextError: rawTimeoutTap,
      rootCause: 'modified wallet accounts mapping',
      gitDiff: 'diff --git a/backend/src/btc/contract-server.mjs b/backend/src/btc/contract-server.mjs\n@@ -10,1 +10,2 @@\n+frozenMinor: BigInt(0),\n',
      postStateHash: 'state-attempt-9-hang',
    });
    expect(ev.verdict).toBe('revert_regression');

    // D. Clicking recommended [ARCHITECTURAL_PIVOT] (changes_requested) on GATE_LOOP_GUARD stays in S4_BUILD_HEAL (even if description mentions acceptance.test.mjs) and expands repair budget
    const rootDir = mkWs({});
    const db = new ForgeFlowDB(path.join(rootDir, 'ff-pivot.sqlite'));
    const runners = new RunnerRegistry();
    const orch = new PipelineOrchestrator(db, runners, path.join(rootDir, 'workspaces'));
    const proj = orch.createProject({
      name: 'Pivot Budget Expand Test',
      requirement: '创建一个简单 API 服务',
      requestedProfileId: 'api-service',
      runnerId: 'builtin-sandbox',
      maxRepairAttempts: 2,
      requireGate1: false,
      requireGate2: false,
    });
    const run = orch.startRun(proj.id);
    await orch.waitForRunIdle(run.id);
    for (let k = 1; k <= 2; k++) {
      db.insertRepairAttempt({
        id: `ra-${k}`,
        runId: run.id,
        sliceId: 'SLICE-1',
        attemptNo: k,
        gateLayer: 'L2_TEST',
        testLockValid: true,
        errorFingerprint: 'c92f19e7e023ef40',
        loopVerdict: k === 2 ? 'stop_duplicate_error' : 'continue',
        errorSummary: 'not ok 1 - tests/acceptance.test.mjs | Command timed out after 60000ms',
        rootCause: 'attempt',
        gitDiff: 'diff',
        passed: false,
        createdAt: new Date().toISOString(),
      });
    }
    db.updateRun(run.id, { status: 'waiting_gate', currentStage: 'S4_BUILD_HEAL' });
    db.insertGate({
      id: 'gate-lg-pivot',
      runId: run.id,
      stageId: 'S4_BUILD_HEAL',
      gateKey: 'GATE_LOOP_GUARD',
      title: '防死循环引擎已提前熔断 (stop_duplicate_error)',
      description: '当前失败门禁 L2_TEST: not ok 1 - tests/acceptance.test.mjs | Command timed out after 60000ms',
      status: 'pending',
      reviewerNote: null,
      resolvedBy: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    });
    orch.resolveGate(
      'gate-lg-pivot',
      'changes_requested',
      '[ARCHITECTURAL_PIVOT] 回退此前未收敛的修补思路，对照 .pipeline/02-spec.md 换用更简架构重新实现并跑通全部门禁',
      'user',
    );
    expect(db.getRun(run.id)!.currentStage).toBe('S4_BUILD_HEAL');
    await orch.waitForRunIdle(run.id);
    expect(orch.getRunDetail(run.id)!.run.status).toBe('completed');
    db.close();
  });

  it('22. fixes mini-program uncaughtException exit-0 false green, TSX virtual-device fake-shell fallback, 0-file/silent-boot scan, self-contradictory code-review summary, and log UX without regressing Web or Mobile App', async () => {
    const { spawnSync } = await import('node:child_process');

    // 1. uncaughtException diagnostic preload MUST preserve non-zero exit code (status 1, never false-green 0)
    const crashProbe = spawnSync(
      process.execPath,
      ['-e', 'throw new SyntaxError("Unexpected token !");'],
      { env: buildSafeSubprocessEnv(withNodeTestDiagnosticOptions()), encoding: 'utf8' },
    );
    expect(crashProbe.status).not.toBe(0);
    expect(crashProbe.stderr).toContain('[UNCAUGHT_EXCEPTION]');

    // 2. TSX Mini-Program compiles real app/App.tsx (with WeChat capsule & window.wx twin) instead of fake demo shell,
    //    while Mobile App (mobile-cross) keeps mobile-cross output with zero WeChat capsule!
    const mpWs = mkWs({
      'project.config.json': JSON.stringify({ appid: 'wx123', setting: { urlCheck: true, uploadWithSourceMap: false } }),
      'app/app.json': JSON.stringify({ expo: { name: 'BTC交易平台' } }),
      'app/App.tsx': [
        "import React from 'react';",
        "import { View, Text, Pressable } from 'react-native';",
        "import Svg, { Circle } from 'react-native-svg';",
        'export default function App() {',
        '  return (',
        '    <View testID="screen-market" style={{ paddingRight: 104 }}>',
        '      <Svg width="24" height="24" viewBox="0 0 24 24"><Circle cx="12" cy="12" r="10" stroke="#00c6ba" /></Svg>',
        '      <Text>BTC/USDT 68420.15</Text>',
        '      <Pressable testID="tab-market"><Text>行情</Text></Pressable>',
        '    </View>',
        '  );',
        '}',
      ].join('\n'),
      'app/src/adapters/menu-button.ts': 'export const getCapsuleRight = () => 104;\n',
      'backend/src/api.mjs': "import { createCanonicalServer } from './canonical-server.mjs';\nexport { createCanonicalServer as createMobileApiServer };\n",
      'backend/src/canonical-server.mjs': 'const x = [1, 2].find((n) => n === 1)!;\nexport function createCanonicalServer() { return x; }\n',
    });

    const mpHtml = compileVirtualDeviceSurfaceHtml(mpWs, { terminalFormFactor: 'miniprogram', projectName: 'BTC交易平台' });
    expect(mpHtml).toContain('data-ff-compiler="rn-web-tsx"');
    expect(mpHtml).toContain('data-ff-terminal="miniprogram"');
    expect(mpHtml).toContain('id="ff-wx-capsule"');
    expect(mpHtml).toContain('tab-market');
    expect(mpHtml).not.toContain('虚拟真机示例记录');

    const mobileAppHtml = compileVirtualDeviceSurfaceHtml(mpWs, { terminalFormFactor: 'mobile-cross', projectName: 'BTC App' });
    expect(mobileAppHtml).toContain('data-ff-compiler="rn-web-tsx"');
    expect(mobileAppHtml).toContain('data-ff-terminal="mobile-cross"');
    expect(mobileAppHtml).not.toContain('id="ff-wx-capsule"');

    // 3. Mini-program verifier scans app/ files (>0 files, >0.0KB) AND backend syntax crash fails BOOT_SERVER instead of masquerading as client-only
    const mpChecks = await runMiniProgramVerification(mpWs, null);
    const bridgeChk = mpChecks.find((c) => c.id === 'MP_BRIDGE_AND_HTTPS_COMPLIANCE')!;
    const pkgChk = mpChecks.find((c) => c.id === 'MP_PACKAGE_BUDGET_AND_CONFIG')!;
    expect(bridgeChk.passed).toBe(true);
    expect(bridgeChk.detail).not.toContain('已扫描 0 个');
    expect(pkgChk.passed).toBe(true);
    expect(pkgChk.detail).not.toContain('主包 0.0KB');

    const brokenVer = await runRuntimeVerification(mpWs, 'mobile', {
      terminalFormFactor: 'miniprogram',
      requirement: '微信小程序：BTC交易平台',
      skipMutationTest: true,
    });
    const bootChk = brokenVer.checks.find((c) => c.id === 'BOOT_SERVER');
    expect(bootChk).toBeDefined();
    expect(bootChk?.passed).toBe(false);
    expect(bootChk?.detail).toMatch(/SyntaxError|Unexpected token/);

    // Pure client-only mini-program (no backend/src/api.mjs or src/server.mjs) STILL skips HTTP server cleanly!
    const pureClientMpWs = mkWs({
      'project.config.json': JSON.stringify({ appid: 'wx123', setting: { urlCheck: true, uploadWithSourceMap: false } }),
      'app/App.tsx': mpWs && fs.readFileSync(path.join(mpWs, 'app/App.tsx'), 'utf8'),
    });
    const pureBoot = await bootWorkspaceServer(pureClientMpWs, 'mobile');
    expect(pureBoot).toBeNull();

    // 4. Adversarial code review never emits self-contradictory "未发现 critical/high 问题" summary when deterministic rule blocks
    const sqlLeakWs = mkWs({
      'backend/src/ledger.mjs': 'export function q(db, clause) { return db.prepare(`SELECT id FROM orders ${clause}`).all(); }\n',
    });
    const review = buildCodeReviewReport({
      workspacePath: sqlLeakWs,
      reviewerName: 'adversarial-reviewer(api-cn)',
      aiReviewRaw: JSON.stringify({
        approved: true,
        summary: '本次变更未发现 critical/high 问题。',
        findings: [],
      }),
    });
    expect(review.approved).toBe(false);
    expect(review.summary).toContain('SQL');
    expect(review.summary).not.toBe('本次变更未发现 critical/high 问题。');

    // 5. Log UX: preserve rich summary over mechanical fallback & skip raw JSON payload in TAP failure reason
    const parsedLog = parseActivityLog([
      '📋 方案摘要：已定位 L2 移动设计门禁的根因：替换残留默认深色 #0f172a 为锁定暖米色令牌',
      '📋 方案摘要：已完成 app/app.json, app/src/components/RecordCard.tsx 的生成与更新',
    ].join('\n'));
    expect(parsedLog.summary).toContain('已定位 L2 移动设计门禁的根因');

    const tapWithJsonPayload = [
      'not ok 3 - AC-3: 一键演示会话',
      '  ---',
      '  error: |-',
      '    {"data":{"token":"a3c88ccfe003f81c232fde87b9bffe73ca0dd60323a8fdcf05ab45e51f69d47e","userId":"d2f40329"}}',
      '',
      '    201 !== 200',
      "  code: 'ERR_ASSERTION'",
      '  ...',
    ].join('\n');
    const reason = extractToolCheckFailureReason(tapWithJsonPayload, 160);
    expect(reason).toContain('201 !== 200');
  });

  it('23. prevents false L3_E2E -> L2_TEST 3x rollback stop_stagnation across Web (vacuous t.skip + child server crash), Mini-Program & Mobile (stale s5-eval-cache + preGate healing + anti-tamper 401/demo-session + static SQL const)', async () => {
    const {
      detectVacuousSkippedAcceptanceOutput,
      normalizeErrorFingerprint,
      detectBandAidPatchSmells,
    } = await import('../src/core/anti-loop.js');
    const {
      withNodeTestDiagnosticOptions,
      createNodeDiagCaptureFile,
      consumeNodeDiagCapture,
    } = await import('../src/core/security.js');
    const { runAntiReverseAndTamperPack } = await import('../src/core/qa/anti-tamper-pack.js');
    const { bootWorkspaceServer } = await import('../src/core/runtime-verifier.js');
    const { runDeterministicAdversarialAudit } = await import('../src/core/code-reviewer.js');
    const { runS5StageVerify } = await import('../src/core/orchestration/stage-handlers.js');
    const { ForgeFlowDB } = await import('../src/core/db.js');
    const { RunnerRegistry } = await import('../src/core/runners/registry.js');
    const { webFullstackProfile } = await import('../src/core/profiles/web-fullstack.js');
    const { mobileExpoProfile } = await import('../src/core/profiles/mobile-expo.js');
    const { computeTestLock, ensureGitRepo, commitAll } = await import('../src/core/git.js');

    // 1. Vacuous t.skip(...) output (btc-a5de Web S4 root cause: server crashed on boot -> SERVER_READY=false -> 28 HTTP tests skipped -> exit 0)
    const skippedTap = [
      'TAP version 13',
      '[acceptance] server did not become ready:',
      "SyntaxError: The requested module './repositories/db.mjs' does not provide an export named 'migrateDatabase'",
      'ok 1 - AC-1: static HTML check',
      'ok 2 - AC-2: static schema check',
      'ok 3 - AC-3: demo-session HTTP check # SKIP 新版交易服务尚未由 S4 实现',
      'ok 4 - AC-4: orders HTTP check # SKIP 新版交易服务尚未由 S4 实现',
      '1..4',
      '# tests 4',
      '# pass 2',
      '# fail 0',
      '# skipped 2',
    ].join('\n');
    const vacuous = detectVacuousSkippedAcceptanceOutput(skippedTap);
    expect(vacuous.vacuous).toBe(true);
    expect(vacuous.skippedCount).toBe(2);
    expect(vacuous.reason).toContain('t.skip');

    const cleanTap = ['TAP version 13', 'ok 1 - AC-1', 'ok 2 - AC-2', '1..2', '# tests 2', '# pass 2', '# fail 0', '# skipped 0'].join('\n');
    expect(detectVacuousSkippedAcceptanceOutput(cleanTap).vacuous).toBe(false);

    // 2. Child server crash diagnostic capture across parent node --test ("fetch failed" hiding child server TypeError)
    const childCrashWs = mkWs({
      'src/server.mjs': [
        "import http from 'node:http';",
        'const apiRouter = () => {};',
        'const server = http.createServer((req, res) => {',
        "  if (req.url === '/api/health') { res.writeHead(200); res.end('ok'); return; }",
        '  return apiRouter.handle(req, res); // throws TypeError: apiRouter.handle is not a function',
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
      ].join('\n'),
      'tests/acceptance.test.mjs': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { spawn } from 'node:child_process';",
        'const port = 14300 + Math.floor(Math.random() * 400);',
        'let proc;',
        'test.before(async () => {',
        "  proc = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });",
        '  for (let i = 0; i < 40; i++) {',
        '    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break; } catch {}',
        '    await new Promise((r) => setTimeout(r, 40));',
        '  }',
        '});',
        "test.after(() => { try { proc?.kill('SIGKILL'); } catch {} });",
        "test('AC-23: error requestId', async () => {",
        '  const r = await fetch(`http://127.0.0.1:${port}/api/v1/orders`);',
        '  assert.equal(r.status, 401);',
        '});',
      ].join('\n'),
    });
    const diagFile = createNodeDiagCaptureFile();
    const { spawnSync } = await import('node:child_process');
    const childRun = spawnSync(process.execPath, ['--test', 'tests/acceptance.test.mjs'], {
      cwd: childCrashWs,
      env: { ...process.env, ...withNodeTestDiagnosticOptions({ FF_NODE_DIAG_FILE: diagFile }) },
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(childRun.status).not.toBe(0);
    const enrichedOut = consumeNodeDiagCapture(diagFile, `${childRun.stdout ?? ''}\n${childRun.stderr ?? ''}`);
    expect(enrichedOut).toContain('apiRouter.handle is not a function');

    // 3. Multi-failure (>1200 chars) fingerprint truncation fix & .catch(() => null) safe JSON parse fallback
    const makeBigTap = (totalFails: number) => [
      'TAP version 13',
      ...Array.from({ length: totalFails }, (_, idx) => [
        `# Subtest: AC-${idx + 1}: long financial ledger contract invariant check description padding ${'x'.repeat(160)}`,
        `not ok ${idx + 1} - AC-${idx + 1}: long financial ledger contract invariant check description padding ${'x'.repeat(160)}`,
        '  ---',
        `  error: 'Expected 200 but got 500 on route /api/v1/ledger/step-${idx + 1}'`,
        "  code: 'ERR_ASSERTION'",
        '  ...',
      ].join('\n')),
      `# tests 20`,
      `# pass ${20 - totalFails}`,
      `# fail ${totalFails}`,
    ].join('\n');
    const fp12Fails = normalizeErrorFingerprint('L2_TEST', makeBigTap(12));
    const fp6Fails = normalizeErrorFingerprint('L2_TEST', makeBigTap(6));
    expect(fp12Fails).not.toBe(fp6Fails);

    expect(detectBandAidPatchSmells('diff --git a/src/http.ts b/src/http.ts\n+const body = await req.json().catch(() => null);\n')).toEqual([]);
    expect(detectBandAidPatchSmells('diff --git a/src/http.ts b/src/http.ts\n+try { save(); } catch (e) {}\n').length).toBe(1);

    // 4. code-reviewer static const SQL fragment (no false positive) vs dynamic SQL concatenation (blocked!)
    const sqlAuditWs = mkWs({
      'backend/src/safe-ledger.mjs': [
        'const ORDER_SELECT_SQL = `SELECT id, user_id, symbol, status FROM orders`;',
        'export function listOrders(db, userId, status) {',
        '  return db.prepare(`${ORDER_SELECT_SQL} WHERE user_id = ? AND (? IS NULL OR status = ?) LIMIT ?`).all(userId, status, status, 50);',
        '}',
      ].join('\n'),
      'backend/src/unsafe-ledger.mjs': [
        'export function listUnsafe(db, rawFilter) {',
        '  return db.prepare(`SELECT id FROM orders WHERE ${rawFilter}`).all();',
        '}',
      ].join('\n'),
    });
    const detFindings = runDeterministicAdversarialAudit(sqlAuditWs).filter((f) => f.title.includes('SQL 模板字符串拼接'));
    expect(detFindings.map((f) => f.file)).toEqual(['backend/src/unsafe-ledger.mjs']);

    // 5. SEC_ANTI_REPLAY_AND_TAMPER: prefix-stripped router + raw http.Server export + demo-session Bearer token + 401 duplicate Nonce + 404 scanner drop
    const btcMpServerWs = mkWs({
      'project.config.json': JSON.stringify({ appid: 'wx123', setting: { urlCheck: true, uploadWithSourceMap: false } }),
      'backend/src/api.mjs': [
        "import { createCanonicalServer } from './btc/canonical-server.mjs';",
        'export function createMobileApiServer(opts = {}) {',
        '  const dbPath = typeof opts === "string" ? opts : (opts.databasePath ?? ":memory:");',
        '  return createCanonicalServer(dbPath).server;',
        '}',
      ].join('\n'),
      'backend/src/btc/request-integrity.mjs': [
        "import crypto from 'node:crypto';",
        'export function createRequestIntegrityGuard({ windowMs = 300_000 } = {}) {',
        '  const nonces = new Set();',
        '  return {',
        '    verify(req, rawBody) {',
        '      const ts = Number(req.headers["x-timestamp"]);',
        '      const nonce = String(req.headers["x-nonce"] ?? "");',
        '      if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > windowMs || nonce.length < 8) return { ok: false, code: "REPLAY_DETECTED" };',
        '      const expectedHash = req.headers["x-payload-hash"];',
        '      if (expectedHash) {',
        '        const actual = crypto.createHash("sha256").update(rawBody ?? "").digest("hex");',
        '        if (actual !== expectedHash) return { ok: false, code: "PAYLOAD_TAMPERED" };',
        '      }',
        '      if (nonces.has(nonce)) return { ok: false, code: "REPLAY_DETECTED" };',
        '      nonces.add(nonce);',
        '      return { ok: true };',
        '    }',
        '  };',
        '}',
      ].join('\n'),
      'backend/src/btc/canonical-server.mjs': [
        "import http from 'node:http';",
        "import crypto from 'node:crypto';",
        "import { createRequestIntegrityGuard } from './request-integrity.mjs';",
        'const guard = createRequestIntegrityGuard();',
        'const scannerRe = /(sqlmap|nikto)/i;',
        'export function createCanonicalServer() {',
        '  const sessions = new Set();',
        '  const server = http.createServer(async (req, res) => {',
        '    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(JSON.stringify(obj)); };',
        '    const url = new URL(req.url ?? "/", "http://127.0.0.1");',
        '    if (scannerRe.test(req.headers["user-agent"] ?? "")) return send(404, { code: "RESOURCE_NOT_FOUND" });',
        '    if (req.method === "GET" && url.pathname === "/api/health") return send(200, { ok: true });',
        '    const path = url.pathname.replace(/^\\/api\\/v1/, "");',
        '    if (req.method === "GET" && path === "/markets") return send(200, { data: { items: [{ symbol: "BTC/USDT" }] } });',
        '    const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks);',
        '    if (req.method === "POST" && path === "/auth/demo-session") {',
        '      if (!req.headers["idempotency-key"]) return send(400, { code: "IDEMPOTENCY_KEY_REQUIRED" });',
        '      const token = crypto.randomBytes(24).toString("hex"); sessions.add(token);',
        '      return send(200, { data: { token }, token });',
        '    }',
        '    const tok = String(req.headers.authorization ?? "").replace(/^Bearer\\s+/i, "");',
        '    if (!sessions.has(tok)) return send(401, { code: "UNAUTHORIZED" });',
        '    if (req.method === "POST" && path === "/orders") {',
        '      if (!req.headers["idempotency-key"]) return send(400, { code: "IDEMPOTENCY_KEY_REQUIRED" });',
        '      const v = guard.verify(req, raw);',
        '      if (!v.ok) return send(401, { code: v.code });',
        '      const body = JSON.parse(raw.toString("utf8") || "{}");',
        '      if (!body.symbol) return send(422, { code: "VALIDATION_ERROR" });',
        '      return send(201, { data: { id: "ord-1" } });',
        '    }',
        '    return send(404, { code: "NOT_FOUND" });',
        '  });',
        '  return { server, db: { close() {} } };',
        '}',
      ].join('\n'),
    });
    const bootedBtc = await bootWorkspaceServer(btcMpServerWs, 'mobile');
    expect(bootedBtc).not.toBeNull();
    try {
      const antiChecks = await runAntiReverseAndTamperPack(btcMpServerWs, bootedBtc, {
        targetType: 'mobile',
        terminalFormFactor: 'miniprogram',
      });
      const replayChk = antiChecks.find((c) => c.id === 'SEC_ANTI_REPLAY_AND_TAMPER')!;
      expect(replayChk.passed, replayChk.detail).toBe(true);
    } finally {
      await bootedBtc?.close();
    }

    // 6. S5 stale s5-eval-cache.json invalidation & preGate-first healing (btc-4892 S5 root cause: HEAD fails L2_TEST, must NOT assume L3_E2E and revert L2_TEST progress!)
    const { prepareProjectRecord } = await import('../src/core/orchestration/project-records.js');
    const { apiServiceProfile } = await import('../src/core/profiles/api-service.js');
    const s5DataDir = mkWs({});
    const s5Db = new ForgeFlowDB(path.join(s5DataDir, 'test.sqlite'));
    const mockRegistry = new RunnerRegistry();
    let repairCalls = 0;
    let receivedFeedback: string | null | undefined;
    let s5Ws = '';
    mockRegistry.register({
      info: { id: 'mock-healer', name: 'Mock Healer', kind: 'api', available: true, description: 'test', detail: 'test' },
      async runTask(ctx) {
        if (ctx.role === 'repair-engineer') {
          repairCalls++;
          if (repairCalls === 1) {
            receivedFeedback = ctx.humanFeedback;
            // Round 1: fix valA only (still fails L2_TEST on valB! Must NOT be reverted as L3_E2E -> L2_TEST!)
            fs.writeFileSync(path.join(s5Ws, 'src/pregate-target.mjs'), 'export const valA = () => 1;\nexport const valB = () => 0;\n', 'utf8');
            return { summary: 'fixed valA', rootCause: 'valA returned 0', filesWritten: ['src/pregate-target.mjs'], rawOutput: 'fixed valA' };
          }
          // Round 2: fix valB too -> preGate L2_TEST becomes 100% green!
          fs.writeFileSync(path.join(s5Ws, 'src/pregate-target.mjs'), 'export const valA = () => 1;\nexport const valB = () => 2;\n', 'utf8');
          return { summary: 'fixed valB', rootCause: 'valB returned 0', filesWritten: ['src/pregate-target.mjs'], rawOutput: 'fixed valB' };
        }
        return { summary: 'approved', filesWritten: [], rawOutput: JSON.stringify({ approved: true, summary: 'ok', findings: [] }) };
      },
    });

    const s5Proj = prepareProjectRecord(
      {
        name: 'S5 PreGate',
        requirement: '创建一个简单 API 服务',
        requestedProfileId: 'api-service',
        runnerId: 'mock-healer',
        maxRepairAttempts: 4,
        requireGate1: false,
        requireGate2: false,
      },
      mockRegistry,
      path.join(s5DataDir, 'workspaces'),
    );
    s5Ws = s5Proj.workspacePath;
    apiServiceProfile.scaffold(s5Ws, { projectName: 'S5 PreGate Heal', slug: 's5-pregate', requirement: '创建一个简单 API 服务' });
    fs.writeFileSync(
      path.join(s5Ws, '.pipeline/01-prd.md'),
      '# PRD\n- AC-1: valA equals 1\n- AC-2: valB equals 2\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(s5Ws, '.pipeline/02-spec.md'),
      '# Spec\n- AC-1: valA equals 1\n- AC-2: valB equals 2\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(s5Ws, '.pipeline/03-tasks.json'),
      JSON.stringify({ iterationNo: 1, tasks: [{ id: 'SLICE-1', title: 'Core', scope: 'backend', description: 'core', acceptanceCriteria: ['AC-1', 'AC-2'], testFiles: ['tests/BrokenL2.test.mjs'] }] }, null, 2),
      'utf8',
    );
    // Break HEAD at L2_TEST with 2 defects + plant a stale s5-eval-cache.json claiming preGate: null!
    fs.writeFileSync(
      path.join(s5Ws, 'tests/BrokenL2.test.mjs'),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { valA, valB } from '../src/pregate-target.mjs';",
        "test('AC-1: check A', () => assert.equal(valA(), 1));",
        "test('AC-2: check B', () => assert.equal(valB(), 2));",
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(path.join(s5Ws, 'src/pregate-target.mjs'), 'export const valA = () => 0;\nexport const valB = () => 0;\n', 'utf8');
    const lock = computeTestLock(s5Ws, ['tests/BrokenL2.test.mjs']);
    fs.writeFileSync(path.join(s5Ws, '.pipeline/test-lock.json'), JSON.stringify(lock, null, 2), 'utf8');
    await ensureGitRepo(s5Ws);
    await commitAll(s5Ws, 'chore: broken L2 HEAD');

    const { computeWorkspaceStateHash } = await import('../src/core/anti-loop.js');
    const s5RunId = 'run-s5-stale-cache';
    fs.writeFileSync(
      path.join(s5Ws, '.pipeline/s5-eval-cache.json'),
      JSON.stringify({
        runId: s5RunId,
        stateHash: computeWorkspaceStateHash(s5Ws),
        preGate: null,
        verification: { passed: false, overallScore: 55, dimensions: { securityDast: { score: 35 }, performanceBaseline: { score: 90 }, networkResilience: { score: 100 }, uiContract: { score: 75 } }, checks: [{ id: 'FAKE_STALE', title: 'stale', dimension: 'security_dast', passed: false, durationMs: 1, detail: 'stale' }], scenarioResults: [] },
        scorecard: { passed: true, overallScore: 95, codeQualityScore: 90, acCoveragePercent: 100, productReadinessScore: 100, specAcIds: [], coveredAcIds: [], missingAcIds: [], blockers: [], warnings: [], generatedAt: new Date().toISOString() },
        codeReview: { approved: true, summary: 'ok', findings: [], reviewer: 'test', generatedAt: new Date().toISOString() },
      }),
      'utf8',
    );

    const s5Run = {
      id: s5RunId,
      projectId: s5Proj.id,
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'test',
      status: 'running' as const,
      currentStage: 'S5_STAGE_VERIFY' as const,
      maxRepairAttempts: 4,
      maxBudgetUsd: 10,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: null,
      branchName: null,
      prUrl: null,
      errorMessage: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    s5Db.insertProject(s5Proj);
    s5Db.insertRun(s5Run);

    const customCmds = {
      typecheck: null,
      build: null,
      migrate: null,
      test: 'node --test tests/BrokenL2.test.mjs',
      e2e: null,
      deploy: null,
      healthcheck: null,
    };
    const mockHost = {
      db: s5Db,
      runners: mockRegistry,
      queue: {} as never,
      requireRunAndProject: () => ({ run: s5Run, project: s5Proj }),
      resolveProjectProfile: () => apiServiceProfile,
      resolveBrownfieldContext: () => ({
        isBrownfield: false,
        changedFilesOnly: null,
        commands: customCmds,
      }),
      invokeRunner: (_p: unknown, _r: unknown, ctx: Parameters<ReturnType<RunnerRegistry['get']>['runTask']>[0]) =>
        mockRegistry.get('mock-healer').runTask({ ...ctx, iterationNo: 1, changeRequest: null }),
      runProfileCommand: async (_p: unknown, _r: unknown, _s: unknown, _l: string, cmd: string) => {
        const parts = cmd.split(/\s+/);
        const res = spawnSync(parts[0]!, parts.slice(1), { cwd: s5Ws, encoding: 'utf8', timeout: 15_000 });
        return { ok: res.status === 0, output: `${res.stdout ?? ''}\n${res.stderr ?? ''}` };
      },
      assertRequiredFiles: () => {},
      loadTaskSlices: () => [],
      loadTestLock: () => lock,
      recordAudit: () => {},
      pauseAtGate: (_r: unknown, _s: unknown, _k: string, title: string, desc: string) => {
        throw new Error(`UNEXPECTED_GATE_PAUSE: ${title} — ${desc}`);
      },
      notify: async () => {},
      emitStream: () => {},
      invalidateWorkspaceView: () => {},
      flushRunLogWrites: async () => {},
      appendLiveLog: () => {},
      startRun: () => s5Run,
      getRunDetail: () => null,
      exportRunReportMarkdown: () => '',
    };

    const s5Outcome = await runS5StageVerify(
      mockHost as never,
      s5Proj as never,
      s5Run as never,
      apiServiceProfile,
      '[ARCHITECTURAL_PIVOT] 保持简洁架构修复基线门禁',
      new AbortController().signal,
    );
    expect(s5Outcome.pausedForGate).not.toBe(true);
    expect(repairCalls).toBe(2);
    expect(receivedFeedback).toContain('[ARCHITECTURAL_PIVOT]');
    expect(fs.readFileSync(path.join(s5Ws, 'src/pregate-target.mjs'), 'utf8')).toContain('valB = () => 2');
    s5Db.close();
  });
});
