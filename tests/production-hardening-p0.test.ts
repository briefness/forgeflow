import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ForgeFlowDB } from '../src/core/db.js';
import { fetchWithRetry } from '../src/core/runners/api-runner.js';
import { DeterministicRunner } from '../src/core/runners/deterministic-runner.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';
import { loadProjectEnv, saveProjectSecret } from '../src/core/security.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.FORGEFLOW_MASTER_KEY;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Company Production P0/P1 Hardening: Rollback Redeploy, S5->S4 Self-Heal, Graceful Shutdown, LLM Retry & Secret Encryption', () => {
  it('triggers real production Deploy Adapter redeploy when rolling back to a historical Release Tag', async () => {
    const root = makeTempDir('ff-rb-redeploy-');
    const receivedDeploys: { environment?: string; releaseTag?: string }[] = [];

    const cdServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          environment?: string;
          releaseTag?: string;
        };
        receivedDeploys.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, deploymentUrl: 'https://prod.company.example/api/health' }));
      });
    });
    await new Promise<void>((resolve) => cdServer.listen(0, '127.0.0.1', resolve));
    const cdPort = (cdServer.address() as { port: number }).port;

    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '回滚联动重部署系统',
          requirement: '验证回滚历史 Release Tag 后自动联动 webhook-cd 把线上切回稳定版本',
          requestedProfileId: 'api-service',
          runnerId: 'builtin-sandbox',
          deployTarget: 'webhook-cd',
          deployEndpoint: `http://127.0.0.1:${cdPort}/deploy`,
          requireGate1: false,
          requireGate2: false,
        }),
      }).then((r) => r.json())) as { project: { id: string }; run: { id: string } };
      await app.orchestrator.waitForRunIdle(created.run.id);
      const v1Tag = app.orchestrator.getRunDetail(created.run.id)!.run.releaseTag!;

      const runV2 = (await fetch(`${base}/api/projects/${created.project.id}/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ changeRequest: 'v2 迭代版本' }),
      }).then((r) => r.json())) as { run: { id: string } };
      await app.orchestrator.waitForRunIdle(runV2.run.id);

      const deploysBeforeRollback = receivedDeploys.length;

      const rbRes = (await fetch(`${base}/api/projects/${created.project.id}/rollback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetTag: v1Tag, reason: 'v2 线上异常紧急切回 v1' }),
      }).then((r) => r.json())) as {
        rolledBackTo: string;
        redeployed: boolean;
        deployDetail: string;
      };

      expect(rbRes.rolledBackTo).toBe(v1Tag);
      expect(rbRes.redeployed).toBe(true);
      expect(receivedDeploys.length).toBe(deploysBeforeRollback + 1);
      const lastDeploy = receivedDeploys[receivedDeploys.length - 1]!;
      expect(lastDeploy.environment).toBe('production');
      expect(lastDeploy.releaseTag).toBe(v1Tag);
    } finally {
      app.server.close();
      app.db.close();
      cdServer.close();
    }
  });

  it('automatically feeds S5 DAST/scenario failure forensics back to S4 repair-engineer, verifies no regression, and passes S5', async () => {
    const root = makeTempDir('ff-s5-heal-');
    const baseRunner = new DeterministicRunner();
    let injectedS5Bug = false;
    let s5RepairCalled = false;

    const s5HealingRunner: AgentRunner = {
      info: {
        id: 's5-heal-test-runner',
        name: 'S5 Self-Heal Test Runner',
        kind: 'builtin',
        available: true,
        description: 'Injects an S5-only DAST bug and repairs it when S5 feeds forensics back',
        detail: 'Built-in S5 feedback self-heal test runner',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        const res = await baseRunner.runTask(ctx);
        const svcPath = path.join(ctx.workspacePath, 'src/service.mjs');
        // After S4 succeeds on L1/L2/L3, inject a subtle security header regression caught ONLY in S5 DAST!
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer' && !injectedS5Bug && fs.existsSync(svcPath)) {
          injectedS5Bug = true;
          const broken = fs
            .readFileSync(svcPath, 'utf8')
            .replace("'x-content-type-options': 'nosniff',", "'x-custom-tag': 'missing-nosniff',");
          fs.writeFileSync(svcPath, broken, 'utf8');
        } else if (
          ctx.stageId === 'S5_STAGE_VERIFY' &&
          ctx.role === 'repair-engineer' &&
          ctx.repairContext?.gateLayer === 'L3_E2E' &&
          ctx.repairContext.errorOutput.includes('DAST_SECURITY_HEADERS')
        ) {
          s5RepairCalled = true;
          const fixed = fs
            .readFileSync(svcPath, 'utf8')
            .replace("'x-custom-tag': 'missing-nosniff',", "'x-content-type-options': 'nosniff',");
          fs.writeFileSync(svcPath, fixed, 'utf8');
          return {
            summary: 'ROOT_CAUSE: 补回 X-Content-Type-Options: nosniff 安全响应头以通过 S5 DAST 门禁',
            rootCause: 'S5 DAST 检测到缺少 nosniff 响应头，已在 src/service.mjs 根因补齐',
            filesWritten: ['src/service.mjs'],
            rawOutput: 'Restored nosniff security header',
          };
        }
        return res;
      },
    };

    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
    });
    app.runners.register(s5HealingRunner);

    try {
      const proj = app.orchestrator.createProject({
        name: 'S5 自动回流自愈测试',
        requirement: '构建后端 API 服务，并在 S5 DAST 失败时自动回流 S4 修复重验',
        requestedProfileId: 'api-service',
        runnerId: 's5-heal-test-runner',
        requireGate1: false,
        requireGate2: false,
      });
      const run = app.orchestrator.startRun(proj.id);
      await app.orchestrator.waitForRunIdle(run.id);

      const detail = app.orchestrator.getRunDetail(run.id)!;
      expect(s5RepairCalled).toBe(true);
      expect(detail.run.status, detail.run.errorMessage ?? '').toBe('completed');
      expect(detail.verificationReport?.passed).toBe(true);
      const s5Repair = detail.repairs.find((r) => r.sliceId === 'S5_VERIFY');
      expect(s5Repair).toBeDefined();
      expect(s5Repair?.passed).toBe(true);
      expect(s5Repair?.testLockValid).toBe(true);
    } finally {
      app.server.close();
      app.db.close();
    }
  });

  it('drains active runs to interrupted state and closes HTTP + SQLite cleanly on gracefulShutdown()', async () => {
    const root = makeTempDir('ff-shutdown-');
    const dbPath = path.join(root, 'ff.sqlite');
    const app = createForgeFlowServer({
      dbPath,
      workspacesRoot: path.join(root, 'workspaces'),
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));

    const proj = app.orchestrator.createProject({
      name: '优雅停机断点保存测试',
      requirement: '验证收到 SIGTERM 时保存运行中断点并关闭服务',
      requestedProfileId: 'api-service',
      runnerId: 'builtin-sandbox',
    });
    app.db.insertRun({
      id: 'run-in-flight-shutdown',
      projectId: proj.id,
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'ops',
      status: 'running',
      currentStage: 'S4_BUILD_HEAL',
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

    await app.gracefulShutdown('SIGTERM');
    expect(app.server.listening).toBe(false);

    // Re-open DB from disk to verify WAL flushed & run was persisted as interrupted
    const db2 = new ForgeFlowDB(dbPath);
    const saved = db2.getRun('run-in-flight-shutdown');
    expect(saved?.status).toBe('interrupted');
    expect(saved?.errorMessage).toContain('SIGTERM');
    db2.close();
  });

  it('retries LLM HTTP 429/503 with exponential backoff and encrypts project secrets at rest via AES-256-GCM', async () => {
    // 1. Test fetchWithRetry against flaky 429 -> 503 -> 200 upstream LLM mock
    let hits = 0;
    const flakyLlm = http.createServer((_req, res) => {
      hits += 1;
      if (hits === 1) {
        res.writeHead(429, { 'retry-after': '0' });
        return res.end('rate limited');
      }
      if (hits === 2) {
        res.writeHead(503);
        return res.end('upstream overloaded');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, attempt: hits }));
    });
    await new Promise<void>((resolve) => flakyLlm.listen(0, '127.0.0.1', resolve));
    const llmPort = (flakyLlm.address() as { port: number }).port;

    const retryLogs: string[] = [];
    try {
      const res = await fetchWithRetry(
        `http://127.0.0.1:${llmPort}/chat/completions`,
        { method: 'POST', body: '{}' },
        {
          maxRetries: 3,
          baseDelayMs: 20,
          timeoutMs: 5000,
          label: 'openai-test',
          onLog: (chunk) => retryLogs.push(chunk),
        }
      );
      expect(res.status).toBe(200);
      expect(hits).toBe(3);
      expect(retryLogs.length).toBe(2);
    } finally {
      flakyLlm.close();
    }

    // 2. Test AES-256-GCM secret encryption at rest when FORGEFLOW_MASTER_KEY is set
    const ws = makeTempDir('ff-secret-enc-');
    process.env.FORGEFLOW_MASTER_KEY = 'company-prod-master-key-2026-super-secret';
    saveProjectSecret(ws, 'DEPLOY_TOKEN', 'super_sensitive_prod_token_999');

    const rawFile = fs.readFileSync(path.join(ws, '.env.local'), 'utf8');
    expect(rawFile).toContain('ENC[aes-256-gcm:');
    expect(rawFile).not.toContain('super_sensitive_prod_token_999');

    const decrypted = loadProjectEnv(ws);
    expect(decrypted.DEPLOY_TOKEN).toBe('super_sensitive_prod_token_999');

    // Missing master key must refuse silently returning ciphertext
    delete process.env.FORGEFLOW_MASTER_KEY;
    expect(() => loadProjectEnv(ws)).toThrow(/FORGEFLOW_MASTER_KEY/);
  });
});
