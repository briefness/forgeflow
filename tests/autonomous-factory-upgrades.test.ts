import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { detectBandAidPatchSmells, RepairLoopGuard } from '../src/core/anti-loop.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { buildGateReviewDigest, buildSmartEscalationOptions } from '../src/core/orchestration/gate-digest.js';
import { isFastAutoFixEligible } from '../src/core/orchestration/stage-s4-heal.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import type { FastAutoFixConfig } from '../src/core/types.js';
import { registerPublicAndAuthRoutes } from '../src/server/routes/auth-routes.js';
import type { AppEnv, ServerRouteDeps } from '../src/server/routes/context.js';

function makeTmpDir(prefix = 'ff-factory-up-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Autonomous Software Factory Upgrades', () => {
  it('Pillar 5: detectBandAidPatchSmells rejects @ts-expect-error, prod as any, and .skip() in tests', () => {
    const diff = [
      'diff --git a/src/service.ts b/src/service.ts',
      '+++ b/src/service.ts',
      '+// @ts-expect-error bypass mismatch',
      '+const value = payload as any;',
      'diff --git a/tests/app.test.ts b/tests/app.test.ts',
      '+++ b/tests/app.test.ts',
      '+const mock = raw as any;',
      '+test.skip("flaky check", () => {});',
    ].join('\n');

    const smells = detectBandAidPatchSmells(diff);
    expect(smells.some((s) => s.includes('@ts-expect-error'))).toBe(true);
    expect(smells.some((s) => s.includes('src/service.ts') && s.includes('as any'))).toBe(true);
    expect(smells.some((s) => s.includes('tests/app.test.ts') && s.includes('as any'))).toBe(false);
    expect(smells.some((s) => s.includes('tests/app.test.ts') && s.includes('.skip/.only'))).toBe(true);

    const cleanDiff = [
      'diff --git a/src/math.ts b/src/math.ts',
      '+++ b/src/math.ts',
      '+export function add(a: number, b: number): number { return a + b; }',
    ].join('\n');
    expect(detectBandAidPatchSmells(cleanDiff)).toEqual([]);
  });

  it('Pillar 5: evaluateWorkspaceQuality blocks @ts-expect-error and eslint-disable in production code', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/a.ts'), '// @ts-expect-error hide bug\nexport const x = 1;\n', 'utf8');
      fs.writeFileSync(path.join(ws, 'src/b.ts'), '/* eslint-disable no-console */\nexport const y = 2;\n', 'utf8');

      const card = evaluateWorkspaceQuality(ws, 'api');
      const rules = card.blockers.filter((b) => b.rule === 'NO_TS_SUPPRESSION').map((b) => b.file);
      expect(rules).toContain('src/a.ts');
      expect(rules).toContain('src/b.ts');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('Pillar 2: RepairLoopGuard.buildDeadEndMemo formats falsified attempts and returns empty when clean', () => {
    const guard = new RepairLoopGuard('init-hash');
    expect(guard.buildDeadEndMemo()).toBe('');

    guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'AssertionError: Expected 10 to equal 20',
      rootCause: 'Adjusted rounding branch',
      gitDiff: 'diff --git a/src/calc.ts b/src/calc.ts\n+++ b/src/calc.ts\n+const x = 1;',
      postStateHash: 'hash-1',
    });
    const memo = guard.buildDeadEndMemo();
    expect(memo).toContain('[L2 DEAD-END MEMO — FALSIFIED APPROACHES, DO NOT REPEAT]');
    expect(memo).toContain('#1 [L2_TEST');
    expect(memo).toContain('Adjusted rounding branch');
    expect(memo).toContain('reset to the clean slice baseline');
  });

  it('Pillar 1: isFastAutoFixEligible routes only deterministic static/light security fixes', () => {
    expect(isFastAutoFixEligible('L1_STATIC', 'error TS2304: Cannot find name foo')).toBe(true);
    expect(isFastAutoFixEligible('L1_STATIC', '[RESIDUAL_DEBUG_TRACE] src/a.ts:3')).toBe(true);
    expect(isFastAutoFixEligible('L1_STATIC', 'GOD_FILE_MONOLITH: file exceeds 800 lines')).toBe(false);
    expect(isFastAutoFixEligible('L1_SECURITY', 'MISSING_SECURITY_HEADER: X-Content-Type-Options')).toBe(true);
    expect(isFastAutoFixEligible('L1_SECURITY', 'SQL injection detected in query builder')).toBe(false);
    expect(isFastAutoFixEligible('L2_TEST', 'AssertionError: balance mismatch')).toBe(false);
    expect(isFastAutoFixEligible('L3_E2E', 'Playwright timeout waiting for selector')).toBe(false);
  });

  it('Pillar 3: buildSmartEscalationOptions produces tailored A/B/C options per gate type', () => {
    const locked = buildSmartEscalationOptions({
      gateKey: 'GATE_LOOP_GUARD',
      stageId: 'S5_STAGE_VERIFY',
      title: '锁定验收剧本存在格式/占位符缺陷（需回退 S3 修正）',
      description: 'ACCEPTANCE_SCENARIO_SCHEMA_ERROR',
    });
    expect(locked.length).toBeGreaterThanOrEqual(2);
    expect(locked[0]?.recommended).toBe(true);
    expect(locked[0]?.note).toContain('[REWIND_S3]');

    const general = buildSmartEscalationOptions({
      gateKey: 'GATE_CIRCUIT_BREAKER',
      stageId: 'S4_BUILD_HEAL',
      title: '自动修复熔断',
      description: '达到最大轮次上限',
    });
    expect(general[0]?.recommended).toBe(true);
    expect(general[0]?.note).toContain('[ARCHITECTURAL_PIVOT]');

    const budget = buildSmartEscalationOptions({
      gateKey: 'GATE_BUDGET_EXCEEDED',
      stageId: 'S4_BUILD_HEAL',
      title: '成本预算熔断',
      description: '$1.20 / $1.00',
    });
    expect(budget).toHaveLength(2);
    expect(budget.some((o) => o.action === 'approve')).toBe(true);
    expect(budget.some((o) => o.action === 'reject')).toBe(true);

    const sql = buildSmartEscalationOptions({
      gateKey: 'GATE_DESTRUCTIVE_SQL',
      stageId: 'S4_BUILD_HEAL',
      title: '破坏性 SQL 迁移',
      description: 'DROP TABLE users',
    });
    expect(sql[0]?.action).toBe('changes_requested');
    expect(sql[1]?.action).toBe('approve');

    expect(buildSmartEscalationOptions({
      gateKey: 'GATE_1_SPEC',
      stageId: 'S2_ARCH_DB',
      title: '设计评审',
      description: '确认设计稿',
    })).toEqual([]);
  });

  it('Pillar 4: buildGateReviewDigest populates deliveryPack and escalationOptions', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
      fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\nDemo app', 'utf8');
      fs.writeFileSync(path.join(ws, '.pipeline/web-desktop-screenshot.png'), 'png', 'utf8');

      const digest = buildGateReviewDigest(
        ws,
        'Build a demo app',
        'web',
        {
          generatedAt: new Date().toISOString(),
          passed: true,
          overallScore: 94,
          dimensions: {
            uiContract: { passed: true, score: 95 },
            securityDast: { passed: true, score: 96 },
            networkResilience: { passed: true, score: 92 },
            performanceBaseline: { passed: true, score: 93 },
          },
          performance: null,
          checks: [{ dimension: 'ui_contract', id: 'C1', title: 'Header check', passed: false, durationMs: 12, detail: 'minor' }],
          scenarioResults: [],
          visualQa: null,
        },
        {
          generatedAt: new Date().toISOString(),
          passed: true,
          overallScore: 92,
          codeQualityScore: 90,
          acCoveragePercent: 50,
          productReadinessScore: 95,
          specAcIds: ['AC-1', 'AC-2'],
          coveredAcIds: ['AC-1'],
          missingAcIds: ['AC-2'],
          blockers: [],
          warnings: [{ severity: 'warning', category: 'code_quality', file: 'src/app.ts', rule: 'STYLE', detail: 'Long function' }],
        },
        {
          generatedAt: new Date().toISOString(),
          approved: true,
          reviewer: 'mock',
          summary: 'Looks good',
          findings: [],
        },
        1,
        {
          pendingGate: {
            gateKey: 'GATE_CIRCUIT_BREAKER',
            stageId: 'S4_BUILD_HEAL',
            title: '自动修复熔断',
            description: 'reached cap',
          },
          workspaceFiles: ['src/app.ts', 'src/server.ts', '.pipeline/01-prd.md', 'node_modules/x/index.js'],
        }
      );

      expect(digest?.escalationOptions?.length).toBeGreaterThanOrEqual(2);
      const pack = digest?.releaseSummary?.deliveryPack;
      expect(pack).toBeDefined();
      expect(pack?.acItems).toEqual([{ id: 'AC-1', covered: true }, { id: 'AC-2', covered: false }]);
      expect(pack?.dimensions).toHaveLength(4);
      expect(pack?.changedFilesCount).toBe(2);
      expect(pack?.screenshots).toEqual(['web-desktop-screenshot.png']);
      expect(pack?.riskNotes.length).toBe(2);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('Pillar 1 API: PUT /api/settings/fast-autofix persists to app_kv_settings and surfaces in GET /api/settings/runners', async () => {
    const tmp = makeTmpDir();
    const db = new ForgeFlowDB(path.join(tmp, 'forgeflow.db'));
    try {
      const app = new Hono<AppEnv>();
      const api = new Hono<AppEnv>();
      const runnersList = [{ id: 'api-deepseek', name: 'DeepSeek', kind: 'api' as const, available: true, description: '', detail: '' }];
      const readFaf = (): FastAutoFixConfig => {
        const s = db.getAppSetting<Partial<FastAutoFixConfig>>('fast_autofix_config');
        return { enabled: Boolean(s?.enabled), runnerId: s?.runnerId ?? null, model: s?.model ?? null };
      };
      const deps = {
        db,
        auth: { isTeamAuthActive: () => false, authenticate: () => null } as unknown as ServerRouteDeps['auth'],
        runners: {
          listInfo: () => runnersList,
          listConfigurableSummaries: () => [],
          getDetectedOllamaModels: () => [],
          isConfigurableRunner: () => true,
        } as unknown as ServerRouteDeps['runners'],
        orchestrator: { getQueueStatus: () => ({ running: 0, queued: 0, maxConcurrent: 2 }) } as unknown as ServerRouteDeps['orchestrator'],
        watchdog: {} as ServerRouteDeps['watchdog'],
        previewManager: {} as ServerRouteDeps['previewManager'],
        loginLimiter: {} as ServerRouteDeps['loginLimiter'],
        maxBodyBytes: 64 * 1024,
        getPgAdapter: () => null,
        json: (c, body, status = 200, extra) => c.json(body, status, extra),
        needWrite: () => {},
        needAdmin: () => {},
        needProject: () => { throw new Error('unused'); },
        slugForRun: () => 'demo',
        runnersPayload: () => ({ configs: [], runners: runnersList, detectedOllamaModels: [], fastAutoFix: readFaf() }),
      } satisfies ServerRouteDeps;
      registerPublicAndAuthRoutes(app, api, deps);
      app.route('/api', api);

      const putRes = await app.request('/api/settings/fast-autofix', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, runnerId: 'api-deepseek', model: 'deepseek-chat' }),
      });
      expect(putRes.status).toBe(200);
      const putJson = (await putRes.json()) as { fastAutoFix: FastAutoFixConfig };
      expect(putJson.fastAutoFix).toEqual({ enabled: true, runnerId: 'api-deepseek', model: 'deepseek-chat' });

      const getRes = await app.request('/api/settings/runners');
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as { fastAutoFix: FastAutoFixConfig };
      expect(getJson.fastAutoFix).toEqual({ enabled: true, runnerId: 'api-deepseek', model: 'deepseek-chat' });

      const badRes = await app.request('/api/settings/fast-autofix', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, runnerId: 'non-existent-runner' }),
      });
      expect(badRes.status).toBe(400);
    } finally {
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
