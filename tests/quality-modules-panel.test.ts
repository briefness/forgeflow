import { describe, expect, it } from 'vitest';
import type { VerificationCheckItem } from '../src/core/runtime-verifier.js';
import type { RunDetail } from '../src/core/types.js';
import { buildQualityModuleBreakdown } from '../web/src/lib/quality-modules.js';

const mkCheck = (
  dimension: VerificationCheckItem['dimension'],
  id: string,
  title: string,
  passed = true,
  durationMs = 12,
  detail = `${id} detail`
): VerificationCheckItem => ({ dimension, id, title, passed, durationMs, detail });

describe('buildQualityModuleBreakdown & real-env standalone scoring', () => {
  it('partitions every S5 check with zero loss, sorts failures first, and enforces Security One-Vote Veto', () => {
    const checks: VerificationCheckItem[] = [
      mkCheck('security_dast', 'SEC_FRONTEND_DEFENSE', '前端安全防线', true, 10),
      mkCheck('security_dast', 'SEC_BACKEND_CRYPTO_AND_ERRORS', '后端密码学', true, 15),
      mkCheck('security_dast', 'SEC_MIDDLEWARE_INFRA', '中间件与容器', true, 8),
      mkCheck('security_dast', 'SEC_DATABASE_HARDENING', '数据库安全', true, 9),
      mkCheck('security_dast', 'FIN_NEGATIVE_AND_BOUNDARY_EXPLOIT_DAST', '负数盗币拦截', false, 22),
      mkCheck('security_dast', 'AUTH_LIVE_IDOR_AND_ANON_PROBE', 'IDOR 探测', true, 18),
      mkCheck('performance_baseline', 'PERF_COLD_START_BOOT', '冷启动就绪', true, 320),
      mkCheck('performance_baseline', 'PERF_CONCURRENT_BURST', '30 并发突发压测', true, 40),
      mkCheck('performance_baseline', 'PERF_HOT_KEY_CONTENTION', '热点 Key 争用', true, 30),
      mkCheck('performance_baseline', 'WEB_FRONTEND_PERF_BUDGET', '前端 FCP 预算', true, 25, 'TTFB=22ms, 可交互=110ms, FCP=180ms, DOM=140 节点, 循环动画=0'),
      mkCheck('network_resilience', 'WEAK_NET_SLOW_CHUNKS', '弱网分片', true, 60),
      mkCheck('network_resilience', 'WEB_BROWSER_WEAK_NET_RTT', '浏览器弱网高延迟', true, 240),
      mkCheck('network_resilience', 'CHAOS_FAULT_INJECTION', '混沌断连', true, 50),
      mkCheck('network_resilience', 'FIN_IDEMPOTENCY_KEY_REPLAY', '幂等防重', true, 16),
      mkCheck('ui_contract', 'UI_ENTRY_CONTRACT', 'DOM 语义契约', true, 5),
      mkCheck('ui_contract', 'WEB_LAYOUT_TYPOGRAPHY_AUDIT', '排版几何验收', true, 28),
      mkCheck('ui_contract', 'MP_CAPSULE_AND_SAFEAREA', '小程序胶囊避让', true, 14),
      mkCheck('ui_contract', 'SCENARIO_CHECKOUT', '结算剧本', true, 90),
      mkCheck('ui_contract', 'ARCHITECTURE_DRIFT_GUARD', '架构漂移体检', true, 6),
    ];

    const detail = {
      secretKeys: ['OPENAI_API_KEY', 'DATABASE_URL'],
      screenshots: ['web-desktop-screenshot.png', 'web-mobile-screenshot.png'],
      qualityScorecard: {
        codeQualityScore: 95,
        acCoveragePercent: 100,
        blockers: [{ category: 'security', rule: 'TLS_VERIFY_DISABLED', file: 'src/a.js', detail: 'bad' }],
        warnings: [],
      },
      codeReviewReport: {
        approved: false,
        reviewer: 'audit',
        summary: 'found 1 sec issue',
        findings: [{ severity: 'high', category: 'security', file: 'src/a.js', title: 'SQLi', detail: 'concat' }],
      },
      verificationReport: {
        generatedAt: '2026-12-19T12:00:00Z',
        passed: false,
        overallScore: 86,
        dimensions: {
          securityDast: { passed: false, score: 83 },
          performanceBaseline: { passed: true, score: 100 },
          networkResilience: { passed: true, score: 100 },
          uiContract: { passed: true, score: 100 },
        },
        performance: {
          concurrency: 30, totalRequests: 120, errorRatePercent: 0, p50Ms: 12, p95Ms: 240, p99Ms: 310,
          maxMs: 420, rps: 185, tier: 'standard', recoveryMs: 90, rssGrowthKb: 0, hotKeyErrors: 0, rateLimited429Count: 0,
        },
        checks,
        scenarioResults: [
          { id: 's1', title: 'S1', kind: 'browser', passed: true, durationMs: 100, steps: [] },
          { id: 's2', title: 'S2', kind: 'api', passed: false, durationMs: 50, steps: [] },
        ],
        visualQa: { score: 94, passed: true, mode: 'vlm', provider: 'mock', summary: 'ok', screenshotsInspected: [], findings: [], generatedAt: '' },
        architectureDrift: { passed: true, summary: 'ok', currentTableCount: 2, currentRouteCount: 5, findings: [] },
        verificationPlan: {
          terminalFormFactor: 'web',
          stressTier: 'standard',
          stressReason: '检测到 API 与持久化需求',
          packs: [],
          activePackIds: [],
          isStaticMockOnly: false,
          frontendFramework: 'vanilla-esm',
        },
      },
    } as unknown as RunDetail;

    const bm = buildQualityModuleBreakdown(detail);
    const totalGrouped =
      bm.security.groups.reduce((n, g) => n + g.items.length, 0)
      + bm.performance.groups.reduce((n, g) => n + g.items.length, 0)
      + bm.experience.groups.reduce((n, g) => n + g.items.length, 0);
    expect(totalGrouped).toBe(checks.length);

    // Security one-vote veto
    expect(bm.security.vetoTriggered).toBe(true);
    expect(bm.security.grade).toBe('BLOCKED');
    expect(bm.security.passed).toBe(false);
    expect(bm.security.score).toBeLessThanOrEqual(45);
    expect(bm.overallGrade).toBe('BLOCKED');
    expect(bm.overallScore).toBeLessThanOrEqual(55);
    expect(bm.passed).toBe(false);

    // Failed checks sort first inside their group
    const domainGroup = bm.security.groups.find((g) => g.id === 'sec-domain')!;
    expect(domainGroup.items[0]!.passed).toBe(false);
    expect(domainGroup.items[0]!.id).toBe('FIN_NEGATIVE_AND_BOUNDARY_EXPLOIT_DAST');

    // Exceptions tray catches security check, blocker, review finding, and failed scenario
    expect(bm.exceptions.length).toBe(4);
    expect(bm.performance.coldStartMs).toBe(320);
    expect(bm.performance.clientTelemetry.ttfbMs).toBe(22);
    expect(bm.performance.clientTelemetry.fcpMs).toBe(180);
    expect(bm.performance.groups.map((g) => g.id)).toEqual(['perf-stress', 'perf-budget', 'perf-resilience']);
    expect(bm.experience.terminalLabel).toBe('Web 响应式双端');
    expect(bm.experience.groups.map((g) => g.id)).toEqual(['exp-visual', 'exp-host', 'exp-flow']);
  });

  it('distinguishes fast healthy real environments from sluggish borderline ones and penalizes weak-net failures', () => {
    const baseChecks: VerificationCheckItem[] = [
      mkCheck('security_dast', 'SEC_FRONTEND_DEFENSE', '前端安全', true, 10),
      mkCheck('performance_baseline', 'PERF_COLD_START_BOOT', '冷启动', true, 380),
      mkCheck('performance_baseline', 'PERF_CONCURRENT_BURST', '并发压测', true, 40),
      mkCheck('performance_baseline', 'PERF_MEMORY_LEAK_SLOPE', '内存斜率', true, 20),
      mkCheck('performance_baseline', 'WEB_FRONTEND_PERF_BUDGET', '前端预算', true, 25, 'TTFB=30ms, 可交互=120ms, FCP=180ms, DOM=180 节点, 循环动画=0'),
      mkCheck('network_resilience', 'WEAK_NET_SLOW_CHUNKS', '弱网分片', true, 60),
      mkCheck('network_resilience', 'WEB_BROWSER_WEAK_NET_RTT', '弱网高延迟', true, 220),
      mkCheck('network_resilience', 'WEB_BROWSER_OFFLINE_UI', '离线防锁死', true, 80),
      mkCheck('ui_contract', 'UI_ENTRY_CONTRACT', 'DOM 契约', true, 5),
    ];

    const fastRun = {
      secretKeys: [],
      screenshots: [],
      verificationReport: {
        generatedAt: '2026-12-19T12:00:00Z',
        passed: true,
        overallScore: 100,
        dimensions: {
          securityDast: { passed: true, score: 100 },
          performanceBaseline: { passed: true, score: 100 },
          networkResilience: { passed: true, score: 100 },
          uiContract: { passed: true, score: 100 },
        },
        performance: {
          concurrency: 30, totalRequests: 120, errorRatePercent: 0, p50Ms: 4, p95Ms: 18, p99Ms: 26,
          maxMs: 42, rps: 820, tier: 'standard', recoveryMs: 60, rssGrowthKb: 2048, hotKeyErrors: 0, rateLimited429Count: 0,
        },
        checks: baseChecks,
        scenarioResults: [],
        visualQa: null,
      },
    } as unknown as RunDetail;

    const fastBm = buildQualityModuleBreakdown(fastRun);
    expect(fastBm.security.score).toBe(100);
    expect(fastBm.performance.score).toBe(100);
    expect(fastBm.overallScore).toBe(100);
    expect(fastBm.performance.deductionNotes).toEqual([]);

    const sluggishChecks = baseChecks.map((c) =>
      c.id === 'WEB_FRONTEND_PERF_BUDGET'
        ? { ...c, detail: 'TTFB=650ms, 可交互=1900ms, FCP=2400ms, DOM=1650 节点, 循环动画=2' }
        : c
    );
    const sluggishRun = {
      ...fastRun,
      verificationReport: {
        ...fastRun.verificationReport!,
        performance: {
          concurrency: 30, totalRequests: 120, errorRatePercent: 0, p50Ms: 45, p95Ms: 860, p99Ms: 980,
          maxMs: 1320, rps: 38, tier: 'standard', recoveryMs: 1350, rssGrowthKb: 48 * 1024, hotKeyErrors: 0, rateLimited429Count: 0,
        },
        checks: sluggishChecks,
      },
    } as unknown as RunDetail;

    const sluggishBm = buildQualityModuleBreakdown(sluggishRun);
    expect(sluggishBm.performance.passed).toBe(true);
    expect(sluggishBm.performance.score).toBeGreaterThanOrEqual(58);
    expect(sluggishBm.performance.score).toBeLessThanOrEqual(80);
    expect(sluggishBm.performance.factors.filter((f) => f.active).length).toBe(6);
    expect(sluggishBm.performance.deductionNotes.length).toBeGreaterThanOrEqual(3);

    const weakNetFailRun = {
      ...fastRun,
      verificationReport: {
        ...fastRun.verificationReport!,
        checks: baseChecks.map((c) => (c.id === 'WEB_BROWSER_OFFLINE_UI' ? { ...c, passed: false } : c)),
      },
    } as unknown as RunDetail;
    const weakNetBm = buildQualityModuleBreakdown(weakNetFailRun);
    expect(weakNetBm.performance.passed).toBe(false);
    expect(weakNetBm.performance.score).toBeLessThanOrEqual(58);
    expect(weakNetBm.performance.factors.find((f) => f.id === 'weaknet-offline-chaos')!.status).toBe('critical');
    expect(weakNetBm.exceptions.some((e) => e.rule === 'WEB_BROWSER_OFFLINE_UI')).toBe(true);
  });

  it('handles missing verificationReport gracefully without throwing', () => {
    const empty = { secretKeys: [], screenshots: [] } as unknown as RunDetail;
    const bm = buildQualityModuleBreakdown(empty);
    expect(bm.security.totalCount).toBe(0);
    expect(bm.performance.totalCount).toBe(0);
    expect(bm.experience.totalCount).toBe(0);
    expect(bm.exceptions).toEqual([]);
  });
});
