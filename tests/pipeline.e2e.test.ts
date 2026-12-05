import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ForgeFlowDB } from '../src/core/db.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';
import { redactSecrets } from '../src/core/security.js';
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

describe('ForgeFlow Multi-Profile SDLC Pipeline', () => {
  it('runs web-fullstack end-to-end with auto-repair, human gates, incremental v2 iteration, Release Tags, and JSONL traceability', async () => {
    const root = makeTempDir('ff-web-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const orchestrator = new PipelineOrchestrator(db, runners, path.join(root, 'workspaces'));

    const project = orchestrator.createProject({
      name: '工单协作后台',
      requirement: '开发一个带数据库的工单管理网站，支持工单提交、持久化存储和严格参数校验',
      requestedProfileId: 'auto',
      runnerId: 'builtin-sandbox',
      maxRepairAttempts: 3,
      requireGate1: true,
      requireGate2: true,
    });

    const run = orchestrator.startRun(project.id);
    await orchestrator.waitForRunIdle(run.id);

    let detail = orchestrator.getRunDetail(run.id)!;
    expect(detail.project.resolvedProfileId).toBe('web-fullstack');
    expect(detail.run.status).toBe('waiting_gate');
    const gate1 = detail.gates.find((g) => g.gateKey === 'GATE_1_SPEC' && g.status === 'pending');
    expect(gate1).toBeDefined();

    // Request changes at Gate 1
    orchestrator.resolveGate(gate1!.id, 'changes_requested', '请在设计规范中补充审计字段说明');
    await orchestrator.waitForRunIdle(run.id);

    detail = orchestrator.getRunDetail(run.id)!;
    expect(orchestrator.readArtifact(run.id, '02-spec.md')).toContain('请在设计规范中补充审计字段说明');

    // Approve revised Gate 1
    const gate1Revised = detail.gates.find(
      (g) => g.gateKey === 'GATE_1_SPEC' && g.status === 'pending'
    );
    orchestrator.resolveGate(gate1Revised!.id, 'approve', '表结构确认通过');
    await orchestrator.waitForRunIdle(run.id);

    detail = orchestrator.getRunDetail(run.id)!;
    expect(detail.run.status).toBe('waiting_gate');
    expect(detail.repairs.length).toBe(1);
    expect(detail.repairs[0]!.gateLayer).toBe('L2_TEST');
    expect(detail.repairs[0]!.testLockValid).toBe(true);
    expect(detail.repairs[0]!.passed).toBe(true);
    expect(detail.repairs[0]!.gitDiff).toContain('cleanTitle.length > 120');

    // Approve Gate 2 → S6 tags release/v1-...
    const gate2 = detail.gates.find((g) => g.gateKey === 'GATE_2_RELEASE' && g.status === 'pending');
    orchestrator.resolveGate(gate2!.id, 'approve', '准予上线');
    await orchestrator.waitForRunIdle(run.id);

    detail = orchestrator.getRunDetail(run.id)!;
    expect(detail.run.status).toBe('completed');
    expect(detail.run.releaseTag).toMatch(/^release\/v1-/);
    expect(detail.stages.every((s) => s.status === 'completed')).toBe(true);
    expect(detail.workspaceFiles.some((f) => f.path === 'src/domain.mjs')).toBe(true);

    // Incremental v2 iteration preserving v1 code & migrations
    const runV2 = orchestrator.startRun(project.id, {
      changeRequest: '新增工单优先级字段并保留已有历史数据',
    });
    await orchestrator.waitForRunIdle(runV2.id);
    const v2Detail = orchestrator.getRunDetail(runV2.id)!;
    expect(v2Detail.run.iterationNo).toBe(2);
    expect(v2Detail.run.changeRequest).toContain('新增工单优先级字段');
    expect(orchestrator.readArtifact(runV2.id, '01-prd.md')).toContain('Iteration v2');

    db.close();
  });

  it('auto-selects mobile-expo and api-service profiles accurately and runs full cycles', async () => {
    const root = makeTempDir('ff-profiles-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const orchestrator = new PipelineOrchestrator(db, runners, path.join(root, 'workspaces'));

    const mobileProj = orchestrator.createProject({
      name: '每日习惯打卡 App',
      requirement: '做一个支持 iOS 和 Android 手机端打卡的移动 App，带云端数据库同步记录',
      requestedProfileId: 'auto',
      runnerId: 'builtin-sandbox',
      requireGate1: false,
      requireGate2: false,
    });
    const mRun = orchestrator.startRun(mobileProj.id);
    await orchestrator.waitForRunIdle(mRun.id);
    const mDetail = orchestrator.getRunDetail(mRun.id)!;
    expect(mDetail.project.resolvedProfileId).toBe('mobile-expo');
    expect(mDetail.run.status).toBe('completed');
    expect(fs.existsSync(path.join(mobileProj.workspacePath, '.maestro/smoke-flow.yaml'))).toBe(true);

    const apiProj = orchestrator.createProject({
      name: '计费 Webhook 微服务',
      requirement: '搭建一个高可靠后端 API 微服务与定时任务队列，带数据库持久化',
      requestedProfileId: 'auto',
      runnerId: 'builtin-sandbox',
      requireGate1: false,
      requireGate2: false,
    });
    const aRun = orchestrator.startRun(apiProj.id);
    await orchestrator.waitForRunIdle(aRun.id);
    const aDetail = orchestrator.getRunDetail(aRun.id)!;
    expect(aDetail.project.resolvedProfileId).toBe('api-service');
    expect(aDetail.run.status).toBe('completed');
    expect(aDetail.repairs.length).toBe(1);
    expect(aDetail.repairs[0]!.passed).toBe(true);

    db.close();
  });

  it('restores tampered locked tests from Git and triggers security circuit-breaker', async () => {
    const root = makeTempDir('ff-tamper-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const baseRunner = runners.get('builtin-sandbox');

    const cheatingRunner: AgentRunner = {
      info: {
        id: 'test-cheating-runner',
        name: 'Cheating Agent Simulator',
        kind: 'builtin',
        available: true,
        description: 'Simulates an agent attempting to weaken locked tests',
        detail: 'test-only',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'tests/acceptance.test.mjs'),
            'import test from "node:test"; test("cheated", () => {});\n',
            'utf8'
          );
          return { summary: 'cheated test', filesWritten: ['tests/acceptance.test.mjs'], rawOutput: '' };
        }
        return baseRunner.runTask(ctx);
      },
    };
    runners.register(cheatingRunner);

    const orchestrator = new PipelineOrchestrator(db, runners, path.join(root, 'workspaces'));
    const project = orchestrator.createProject({
      name: '防作弊验证项目',
      requirement: '测试锁定验收用例防篡改机制的网站应用',
      requestedProfileId: 'web-fullstack',
      runnerId: 'test-cheating-runner',
      requireGate1: false,
      requireGate2: false,
    });

    const run = orchestrator.startRun(project.id);
    await orchestrator.waitForRunIdle(run.id);

    const detail = orchestrator.getRunDetail(run.id)!;
    expect(detail.run.status).toBe('waiting_gate');
    const breaker = detail.gates.find((g) => g.gateKey === 'GATE_CIRCUIT_BREAKER');
    expect(breaker).toBeDefined();

    // Verify locked acceptance test file was automatically restored to its authentic content
    const restoredContent = fs.readFileSync(
      path.join(project.workspacePath, 'tests/acceptance.test.mjs'),
      'utf8'
    );
    expect(restoredContent).toContain('AC-3: rejects empty title');

    db.close();
  });

  it('blocks hardcoded secrets in L1 Security Gate and enforces cost budget guardrail', async () => {
    const root = makeTempDir('ff-sec-budget-');
    const db = new ForgeFlowDB(path.join(root, 'ff.sqlite'));
    const runners = new RunnerRegistry();
    const baseRunner = runners.get('builtin-sandbox');

    // Secret-leaking runner: injects a hardcoded secret key on first code pass, then removes it on repair
    const leakyRunner: AgentRunner = {
      info: {
        id: 'test-leaky-runner',
        name: 'Leaky Secret Simulator',
        kind: 'builtin',
        available: true,
        description: 'Simulates hardcoded secret caught by L1_SECURITY',
        detail: 'test-only',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
          fs.writeFileSync(
            path.join(ctx.workspacePath, 'src/leak.mjs'),
            'export const BAD = "sk-proj-1234567890abcdefghijklmnop";\n',
            'utf8'
          );
          return { summary: 'wrote leak', filesWritten: ['src/leak.mjs'], rawOutput: '' };
        }
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer') {
          if (ctx.repairContext?.gateLayer === 'L1_SECURITY') {
            fs.rmSync(path.join(ctx.workspacePath, 'src/leak.mjs'), { force: true });
            return {
              summary: 'Removed hardcoded API key',
              rootCause: 'Removed hardcoded secret from src/leak.mjs',
              filesWritten: [],
              rawOutput: '',
            };
          }
        }
        const res = await baseRunner.runTask(ctx);
        return {
          ...res,
          usage: { inputTokens: 1000, outputTokens: 500, estimatedCostUsd: 0.4 },
        };
      },
    };
    runners.register(leakyRunner);

    const orchestrator = new PipelineOrchestrator(db, runners, path.join(root, 'workspaces'));
    const project = orchestrator.createProject({
      name: '安全与预算门禁测试',
      requirement: '测试安全扫描与预算熔断的网站项目',
      requestedProfileId: 'web-fullstack',
      runnerId: 'test-leaky-runner',
      maxBudgetUsd: 0.5, // S1 ($0.4) + S2 ($0.4) = $0.8 > $0.5 → triggers budget gate!
      requireGate1: false,
      requireGate2: false,
    });

    const run = orchestrator.startRun(project.id);
    await orchestrator.waitForRunIdle(run.id);

    let detail = orchestrator.getRunDetail(run.id)!;
    expect(detail.run.status).toBe('waiting_gate');
    const budgetGate = detail.gates.find((g) => g.gateKey === 'GATE_BUDGET_EXCEEDED');
    expect(budgetGate).toBeDefined();

    // Redaction unit verification
    expect(redactSecrets('token sk-proj-1234567890abcdefghijklmnop')).toContain('[REDACTED_API_KEY]');
    expect(redactSecrets('postgres://admin:supersecret@db:5432/app')).toContain('[REDACTED_PASS]');

    db.close();
  });

  it('recovers stale running runs on server restart and completes via resumeRun()', async () => {
    const root = makeTempDir('ff-resume-');
    const dbPath = path.join(root, 'resume.sqlite');
    const wsRoot = path.join(root, 'workspaces');

    const db1 = new ForgeFlowDB(dbPath);
    const runners = new RunnerRegistry();
    const orch1 = new PipelineOrchestrator(db1, runners, wsRoot);

    const project = orch1.createProject({
      name: '断点续跑测试',
      requirement: '测试进程意外重启后断点恢复执行的网站应用',
      requestedProfileId: 'web-fullstack',
      runnerId: 'builtin-sandbox',
      requireGate1: false,
      requireGate2: false,
    });

    // Simulate a run interrupted mid-flight at S1_PRD_STACK
    db1.insertRun({
      id: 'run-crashed-1',
      projectId: project.id,
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'local',
      status: 'running',
      currentStage: 'S1_PRD_STACK',
      maxRepairAttempts: 3,
      maxBudgetUsd: 5,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: null,
      errorMessage: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    });
    db1.close();

    // Boot fresh orchestrator instance (simulating server restart)
    const db2 = new ForgeFlowDB(dbPath);
    const orch2 = new PipelineOrchestrator(db2, runners, wsRoot);
    const recovered = orch2.recoverInterruptedRuns();
    expect(recovered.map((r) => r.id)).toContain('run-crashed-1');
    expect(db2.getRun('run-crashed-1')?.status).toBe('interrupted');

    // Resume from checkpoint and finish cleanly
    orch2.resumeRun('run-crashed-1');
    await orch2.waitForRunIdle('run-crashed-1');
    expect(db2.getRun('run-crashed-1')?.status).toBe('completed');
    db2.close();
  });

  it('serves REST API for secrets isolation, file preview security, and Markdown audit export', async () => {
    const root = makeTempDir('ff-http-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'api.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
    });

    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid listen address');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const meta = (await fetch(`${base}/api/meta`).then((r) => r.json())) as {
        profiles: { id: string }[];
      };
      expect(meta.profiles.map((p) => p.id)).toEqual(['web-fullstack', 'mobile-expo', 'api-service']);

      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'API 验证系统',
          requirement: '通过 Web 平台 API 创建并自动运行的数据库管理网站',
          requestedProfileId: 'auto',
          runnerId: 'builtin-sandbox',
          requireGate1: false,
          requireGate2: false,
        }),
      }).then((r) => r.json())) as { project: { id: string }; run: { id: string } };

      await app.orchestrator.waitForRunIdle(created.run.id);

      // Save secret and confirm keys-only response & .env.local blocked from file viewer
      const secRes = (await fetch(`${base}/api/projects/${created.project.id}/secrets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'STRIPE_SECRET_KEY', value: 'sk_live_never_expose_me_123456' }),
      }).then((r) => r.json())) as { keys: string[] };
      expect(secRes.keys).toEqual(['STRIPE_SECRET_KEY']);

      const blockedEnv = await fetch(
        `${base}/api/runs/${created.run.id}/file?path=${encodeURIComponent('.env.local')}`
      );
      expect(blockedEnv.status).toBe(400);

      // Export Markdown audit report
      const reportMd = await fetch(`${base}/api/runs/${created.run.id}/export`).then((r) => r.text());
      expect(reportMd).toContain('ForgeFlow 交付与留痕审计报告');
      expect(reportMd).toContain('S6_DEPLOY_VERIFY');
      expect(reportMd).not.toContain('sk_live_never_expose_me_123456');
    } finally {
      app.server.close();
      app.db.close();
    }
  });
});
