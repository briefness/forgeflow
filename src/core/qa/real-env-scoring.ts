export type ScoreGrade = 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' | 'BLOCKED';

export type PerfFactorId =
  | 'cold-start'
  | 'concurrency-tail'
  | 'overload-recovery'
  | 'weaknet-offline-chaos'
  | 'memory-soak'
  | 'terminal-render-live';

export type PerfFactorStatus = 'excellent' | 'good' | 'warning' | 'critical';

export interface ScorableCheckItem {
  dimension: 'ui_contract' | 'security_dast' | 'network_resilience' | 'performance_baseline';
  id: string;
  title: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

export interface ScorablePerfMetrics {
  concurrency: number;
  totalRequests: number;
  errorRatePercent: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms?: number;
  maxMs: number;
  rps: number;
  tier?: string;
  hotKeyErrors?: number;
  rateLimited429Count?: number;
  recoveryMs?: number;
  rssGrowthKb?: number;
}

export interface PerfFactorBreakdown {
  id: PerfFactorId;
  label: string;
  weightPercent: number;
  score: number;
  status: PerfFactorStatus;
  metricSummary: string;
  note: string;
  active: boolean;
}

export interface ClientRenderTelemetry {
  ttfbMs: number | null;
  fcpMs: number | null;
  domInteractiveMs: number | null;
  domNodes: number | null;
  infiniteAnimations: number | null;
  bundleKb: number | null;
  mainPkgMb: number | null;
}

export interface RealEnvEvaluationInput {
  checks: ScorableCheckItem[];
  performance?: ScorablePerfMetrics | null;
  visualQa?: { score: number; passed: boolean; mode?: string; findings?: { category?: string; title?: string }[] } | null;
  visualDiff?: { maxDiffPercent: number; passed: boolean } | null;
  shadowReplay?: { passed: boolean; endpoints?: { prodLatencyMs: number; stagingLatencyMs: number; passed: boolean }[] } | null;
  scenarioResults?: { passed: boolean }[];
  watchdogStatus?: { state: string; lastLatencyMs: number | null; consecutiveFailures: number } | null;
  qualityScorecard?: {
    codeQualityScore: number;
    acCoveragePercent: number;
    blockers: { category?: string; rule?: string; file?: string; detail?: string }[];
  } | null;
  codeReviewReport?: {
    approved: boolean;
    findings: { severity: string; category: string; file?: string; title?: string; detail?: string }[];
  } | null;
}

export interface RealEnvEvaluationResult {
  overallScore: number;
  overallGrade: ScoreGrade;
  passed: boolean;
  verdictTitle: string;
  verdictSummary: string;
  security: {
    score: number;
    grade: ScoreGrade;
    passed: boolean;
    vetoTriggered: boolean;
    vetoReasons: string[];
    failedCheckCount: number;
  };
  performance: {
    score: number;
    grade: ScoreGrade;
    passed: boolean;
    baselineScore: number;
    resilienceScore: number;
    tailJitterRatio: number | null;
    coldStartMs: number | null;
    clientTelemetry: ClientRenderTelemetry;
    factors: PerfFactorBreakdown[];
    deductionNotes: string[];
  };
  experience: {
    score: number;
    grade: ScoreGrade;
    passed: boolean;
    uiContractScore: number;
  };
}

const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, Math.round(n)));

const lerp = (value: number, points: readonly [number, number][]): number => {
  if (points.length === 0) return 100;
  if (value <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]!;
    const [x1, y1] = points[i]!;
    if (value <= x1) {
      const t = (value - x0) / Math.max(1e-6, x1 - x0);
      return y0 + (y1 - y0) * t;
    }
  }
  return points[points.length - 1]![1];
};

const gradePerfOrExp = (score: number, passed: boolean): ScoreGrade => {
  if (!passed && score < 60) return 'D';
  if (score >= 95) return 'S';
  if (score >= 85) return 'A';
  if (score >= 72) return 'B';
  if (score >= 60) return 'C';
  return 'D';
};

const factorStatus = (score: number): PerfFactorStatus =>
  score >= 95 ? 'excellent' : score >= 82 ? 'good' : score >= 65 ? 'warning' : 'critical';

const SEC_RULE_RE = /(?:SEC|XSS|SQL|CSP|CSRF|IDOR|SECRET|KEY|TLS|JWT|CORS|DOCKER|REDIS|FIN_|AUTH_)/i;
export const isSecurityBlocker = (category?: string, rule?: string): boolean =>
  category === 'security' || SEC_RULE_RE.test(String(rule ?? ''));

const numMatch = (text: string, re: RegExp): number | null => {
  const m = text.match(re);
  if (!m?.[1]) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
};

export function parseClientRenderTelemetry(checks: ScorableCheckItem[]): ClientRenderTelemetry {
  const perfBudget = checks.find((c) => c.id === 'WEB_FRONTEND_PERF_BUDGET')?.detail ?? '';
  const webBundle = checks.find((c) => c.id === 'WEB_BUNDLE_BUDGET')?.detail ?? '';
  const mpPkg = checks.find((c) => c.id === 'MP_PACKAGE_BUDGET_AND_CONFIG')?.detail ?? '';
  const mainMb = numMatch(mpPkg, /主包体积\s*([0-9.]+)\s*MB/i) ?? numMatch(mpPkg, /主包\s*([0-9.]+)\s*MB/i);
  return {
    ttfbMs: numMatch(perfBudget, /TTFB\s*=\s*([0-9.]+)\s*ms/i),
    fcpMs: numMatch(perfBudget, /FCP\s*=\s*([0-9.]+)\s*ms/i),
    domInteractiveMs: numMatch(perfBudget, /可交互\s*=\s*([0-9.]+)\s*ms/i),
    domNodes: numMatch(perfBudget, /DOM\s*=\s*([0-9]+)\s*节点/i),
    infiniteAnimations: numMatch(perfBudget, /循环动画\s*=\s*([0-9]+)/i),
    bundleKb: numMatch(webBundle, /总计\s*([0-9.]+)\s*KB/i),
    mainPkgMb: mainMb,
  };
}

function evaluateSecurity(input: RealEnvEvaluationInput): RealEnvEvaluationResult['security'] {
  const secChecks = input.checks.filter((c) => c.dimension === 'security_dast');
  const failedChecks = secChecks.filter((c) => !c.passed);
  const secBlockers = (input.qualityScorecard?.blockers ?? []).filter((b) => isSecurityBlocker(b.category, b.rule));
  const reviewFindings = (input.codeReviewReport?.findings ?? []).filter((f) => f.category === 'security');
  const highReviewSec = reviewFindings.filter((f) => f.severity === 'critical' || f.severity === 'high');
  const medReviewSec = reviewFindings.filter((f) => f.severity !== 'critical' && f.severity !== 'high');

  const vetoReasons: string[] = [
    ...failedChecks.map((c) => `[${c.id}] ${c.title}`),
    ...secBlockers.map((b) => `[${b.rule ?? 'SEC_BLOCKER'}] ${b.file ?? ''}`.trim()),
    ...highReviewSec.map((f) => `[${f.severity.toUpperCase()}] ${f.title ?? f.file ?? '安全审查拦截'}`),
  ];

  const vetoTriggered = vetoReasons.length > 0;
  if (vetoTriggered) {
    const raw = 45 - failedChecks.length * 10 - highReviewSec.length * 8 - secBlockers.length * 6;
    return {
      score: Math.max(0, Math.min(45, Math.round(raw))),
      grade: 'BLOCKED',
      passed: false,
      vetoTriggered: true,
      vetoReasons,
      failedCheckCount: failedChecks.length,
    };
  }

  const score = clamp(100 - medReviewSec.length * 4);
  const grade: ScoreGrade = score >= 96 ? 'S+' : score >= 88 ? 'A' : 'B';
  return {
    score,
    grade,
    passed: true,
    vetoTriggered: false,
    vetoReasons: [],
    failedCheckCount: 0,
  };
}

function evaluatePerformance(input: RealEnvEvaluationInput): RealEnvEvaluationResult['performance'] {
  const perfChecks = input.checks.filter((c) => c.dimension === 'performance_baseline');
  const resChecks = input.checks.filter((c) => c.dimension === 'network_resilience');
  const p = input.performance ?? null;
  const telemetry = parseClientRenderTelemetry(input.checks);
  const deductionNotes: string[] = [];

  const coldStartChk = perfChecks.find((c) => c.id === 'PERF_COLD_START_BOOT');
  const coldStartMs = coldStartChk ? Math.round(coldStartChk.durationMs) : null;

  // 1. Cold start & TTFB (10%)
  const coldActive = coldStartMs !== null || telemetry.ttfbMs !== null;
  let coldScore = 100;
  if (coldStartMs !== null) {
    const bootScore = lerp(coldStartMs, [[1800, 100], [3500, 90], [6000, 75], [9500, 58], [12000, 42]]);
    coldScore = Math.min(coldScore, bootScore);
    if (bootScore < 95) deductionNotes.push(`冷启动偏慢 (${coldStartMs}ms)`);
  }
  if (telemetry.ttfbMs !== null) {
    const ttfbScore = lerp(telemetry.ttfbMs, [[200, 100], [500, 90], [900, 76], [1500, 58], [2500, 40]]);
    coldScore = Math.min(coldScore, ttfbScore);
    if (ttfbScore < 95) deductionNotes.push(`首字节 TTFB 偏高 (${telemetry.ttfbMs}ms)`);
  }
  if (coldStartChk && !coldStartChk.passed) coldScore = Math.min(coldScore, 40);
  coldScore = clamp(coldScore);

  // 2. Real concurrency, tail latency & hot-key contention (28%)
  const tailJitterRatio = p && p.p99Ms !== undefined ? Number((p.p99Ms / Math.max(5, p.p50Ms)).toFixed(1)) : null;
  const concActive = Boolean(p);
  let concScore = 100;
  if (p) {
    concScore = lerp(p.p95Ms, [[60, 100], [180, 95], [350, 88], [600, 77], [850, 66], [1000, 56], [1500, 38]]);
    if (p.p95Ms > 180) deductionNotes.push(`并发 P95 延迟较高 (${p.p95Ms}ms)`);
    if (p.p99Ms !== undefined && p.p99Ms > 80 && tailJitterRatio !== null && tailJitterRatio > 6) {
      const jitterPenalty = Math.min(18, (tailJitterRatio - 6) * 2.2);
      concScore -= jitterPenalty;
      deductionNotes.push(`尾延迟抖动显著 (P99/P50 = ${tailJitterRatio}×)`);
    }
    if ((p.hotKeyErrors ?? 0) > 0) {
      concScore -= Math.min(35, (p.hotKeyErrors ?? 0) * 8);
      deductionNotes.push(`热点 Key 争用错误 ${p.hotKeyErrors} 次`);
    }
    if (p.rps > 0 && p.rps < 25) {
      concScore -= Math.min(12, (25 - p.rps) * 0.5);
      deductionNotes.push(`吞吐量偏低 (${p.rps} req/s)`);
    }
  }
  const stressFailed = perfChecks.filter((c) => !c.passed && c.id !== 'PERF_COLD_START_BOOT' && c.id !== 'PERF_MEMORY_LEAK_SLOPE' && !c.id.includes('BUNDLE') && !c.id.includes('FRONTEND_PERF') && !c.id.includes('PACKAGE_BUDGET'));
  if (stressFailed.length) concScore = Math.min(concScore, 48);
  concScore = clamp(concScore);

  // 3. Overload backpressure & recovery speed (14%)
  const overloadActive = Boolean(p && (p.recoveryMs !== undefined || p.errorRatePercent > 0 || (p.rateLimited429Count ?? 0) > 0));
  let overloadScore = 100;
  if (p) {
    if (p.errorRatePercent > 0) {
      const errPenalty = Math.min(55, p.errorRatePercent * 12);
      overloadScore -= errPenalty;
      deductionNotes.push(`压测错误率 ${p.errorRatePercent}%`);
    }
    if (p.recoveryMs !== undefined) {
      const recScore = lerp(p.recoveryMs, [[200, 100], [500, 92], [1000, 78], [1500, 62], [2500, 40]]);
      overloadScore = Math.min(overloadScore, recScore);
      if (recScore < 95) deductionNotes.push(`过载后恢复偏慢 (${p.recoveryMs}ms)`);
    }
    const rampChk = perfChecks.find((c) => c.id === 'PERF_STEPPED_RAMP_AND_BACKPRESSURE');
    if (rampChk && !rampChk.passed) overloadScore = Math.min(overloadScore, 45);
  }
  overloadScore = clamp(overloadScore);

  // 4. Weak-net, offline & chaos resilience (22%)
  const resActive = resChecks.length > 0;
  const resFailed = resChecks.filter((c) => !c.passed);
  let resFactorScore = resChecks.length ? (resChecks.length - resFailed.length) / resChecks.length * 100 : 100;
  const weakNetRttChk = resChecks.find((c) => c.id === 'WEB_BROWSER_WEAK_NET_RTT');
  if (weakNetRttChk && weakNetRttChk.passed && weakNetRttChk.durationMs > 2800) {
    resFactorScore -= Math.min(14, (weakNetRttChk.durationMs - 2800) / 300);
    deductionNotes.push(`弱网高延迟下交互响应偏慢 (${Math.round(weakNetRttChk.durationMs)}ms)`);
  }
  if (resFailed.length > 0) {
    resFactorScore = Math.min(resFactorScore, Math.max(0, 52 - (resFailed.length - 1) * 14));
    deductionNotes.push(`弱网/离线/混沌韧性 ${resFailed.length} 项未通过`);
  }
  resFactorScore = clamp(resFactorScore);

  // 5. OS process memory & soak stability (12%)
  const memChk = perfChecks.find((c) => c.id === 'PERF_MEMORY_LEAK_SLOPE');
  const memActive = Boolean((p && p.rssGrowthKb !== undefined) || memChk);
  let memScore = 100;
  if (p && p.rssGrowthKb !== undefined) {
    const rssMb = Math.max(0, p.rssGrowthKb) / 1024;
    memScore = lerp(rssMb, [[12, 100], [28, 88], [48, 72], [64, 58], [96, 38]]);
    if (rssMb > 12) deductionNotes.push(`RSS 内存增长明显 (+${rssMb.toFixed(1)}MB)`);
  }
  if (memChk && !memChk.passed) memScore = Math.min(memScore, 42);
  memScore = clamp(memScore);

  // 6. Terminal real render, 120fps compositor & live prod/shadow calibration (14%)
  const renderChecks = perfChecks.filter((c) => /WEB_FRONTEND_PERF_BUDGET|WEB_BUNDLE_BUDGET|MP_PACKAGE_BUDGET_AND_CONFIG|VDEV_CPU_CALIBRATED_FLUIDITY/.test(c.id));
  const hasWatchdog = Boolean(input.watchdogStatus && input.watchdogStatus.lastLatencyMs !== null);
  const hasShadow = Boolean(input.shadowReplay);
  const termActive = renderChecks.length > 0 || hasWatchdog || hasShadow;
  let termScore = 100;
  if (telemetry.fcpMs !== null && telemetry.fcpMs > 0) {
    const fcpScore = lerp(telemetry.fcpMs, [[600, 100], [1200, 92], [1800, 80], [2400, 68], [3000, 56], [4000, 38]]);
    termScore = Math.min(termScore, fcpScore);
    if (fcpScore < 95) deductionNotes.push(`首屏渲染 FCP 偏慢 (${telemetry.fcpMs}ms)`);
  }
  if (telemetry.domNodes !== null && telemetry.domNodes > 1200) {
    const domPenalty = Math.min(20, (telemetry.domNodes - 1200) / 100);
    termScore -= domPenalty;
    deductionNotes.push(`DOM 节点偏多 (${telemetry.domNodes})`);
  }
  if (telemetry.bundleKb !== null && telemetry.bundleKb > 1024) {
    const bPenalty = Math.min(18, (telemetry.bundleKb - 1024) / 128);
    termScore -= bPenalty;
    deductionNotes.push(`静态包体偏大 (${(telemetry.bundleKb / 1024).toFixed(2)}MB)`);
  }
  if (renderChecks.some((c) => !c.passed)) termScore = Math.min(termScore, 50);
  if (hasWatchdog && input.watchdogStatus) {
    const lat = input.watchdogStatus.lastLatencyMs ?? 0;
    if (input.watchdogStatus.state === 'failing' || input.watchdogStatus.consecutiveFailures > 0) {
      termScore = Math.min(termScore, 45);
      deductionNotes.push(`线上哨兵告警 (连续失败 ${input.watchdogStatus.consecutiveFailures})`);
    } else if (lat > 600) {
      termScore -= Math.min(16, (lat - 600) / 80);
      deductionNotes.push(`线上探针延迟偏高 (${lat}ms)`);
    }
  }
  if (hasShadow && input.shadowReplay && !input.shadowReplay.passed) {
    termScore = Math.min(termScore, 60);
    deductionNotes.push('影子流量回放存在退化差异');
  }
  termScore = clamp(termScore);

  const factors: PerfFactorBreakdown[] = [
    {
      id: 'cold-start',
      label: '冷启动与首字节就绪',
      weightPercent: 10,
      score: coldScore,
      status: factorStatus(coldScore),
      metricSummary: [
        coldStartMs !== null ? `冷启 ${coldStartMs}ms` : null,
        telemetry.ttfbMs !== null ? `TTFB ${telemetry.ttfbMs}ms` : null,
      ].filter(Boolean).join(' · ') || '未采样',
      note: coldScore >= 95 ? '服务启动与首字节响应极快' : coldScore >= 82 ? '冷启动表现正常，偶发抖动可接受' : '冷启动或 TTFB 偏高，建议排查同步初始化耗时',
      active: coldActive,
    },
    {
      id: 'concurrency-tail',
      label: '并发吞吐与尾延迟抖动',
      weightPercent: 28,
      score: concScore,
      status: factorStatus(concScore),
      metricSummary: p ? `P95 ${p.p95Ms}ms · ${p.rps} req/s${p.p99Ms !== undefined ? ` · P99 ${p.p99Ms}ms` : ''}` : '无 HTTP 压测',
      note: concScore >= 95 ? '高并发下响应极稳且无热点锁争用' : concScore >= 82 ? '满足线上 SLA，存在轻微尾延迟波动' : '高并发延迟偏高或存在尾延迟尖峰/热点报错',
      active: concActive,
    },
    {
      id: 'overload-recovery',
      label: '过载回压与雪崩自愈',
      weightPercent: 14,
      score: overloadScore,
      status: factorStatus(overloadScore),
      metricSummary: p ? `错率 ${p.errorRatePercent}% · 429 ${p.rateLimited429Count ?? 0} · 恢复 ${p.recoveryMs ?? '—'}ms` : '未触发阶梯加压',
      note: overloadScore >= 95 ? '突发峰值零错误且毫秒级恢复' : overloadScore >= 82 ? '具备基础回压恢复能力' : '过载后恢复较慢或产生非预期错误率',
      active: overloadActive,
    },
    {
      id: 'weaknet-offline-chaos',
      label: '弱网 · 离线 · 混沌自愈',
      weightPercent: 22,
      score: resFactorScore,
      status: factorStatus(resFactorScore),
      metricSummary: resChecks.length ? `${resChecks.length - resFailed.length}/${resChecks.length} 韧性项通过` : '无弱网探针',
      note: resFactorScore >= 95 ? 'Slow-3G 分片、断网防锁死、混沌断连与幂等全通过' : resFactorScore >= 82 ? '基本耐受弱网抖动，响应略有延迟' : '弱网/离线/混沌场景存在失败或交互卡死风险',
      active: resActive,
    },
    {
      id: 'memory-soak',
      label: '进程内存驻留与长稳',
      weightPercent: 12,
      score: memScore,
      status: factorStatus(memScore),
      metricSummary: p?.rssGrowthKb !== undefined
        ? (p.rssGrowthKb <= 0 ? 'RSS 稳定 (无增长)' : `RSS +${(p.rssGrowthKb / 1024).toFixed(1)} MB`)
        : '内存曲线通过',
      note: memScore >= 95 ? '压测前后常驻内存稳定，无泄漏斜率' : memScore >= 82 ? '内存小幅增长，处于 V8/GC 合理波动区' : '压测后内存显著抬升，建议排查未释放缓冲或闭包缓存',
      active: memActive,
    },
    {
      id: 'terminal-render-live',
      label: '多端渲染 · GPU 合成 · 线上校准',
      weightPercent: 14,
      score: termScore,
      status: factorStatus(termScore),
      metricSummary: [
        telemetry.fcpMs !== null ? `FCP ${telemetry.fcpMs}ms` : null,
        telemetry.domNodes !== null ? `DOM ${telemetry.domNodes}` : null,
        telemetry.bundleKb !== null ? `包体 ${telemetry.bundleKb.toFixed(0)}KB` : null,
        telemetry.mainPkgMb !== null ? `主包 ${telemetry.mainPkgMb}MB` : null,
        hasWatchdog ? `线上 ${input.watchdogStatus!.lastLatencyMs}ms` : null,
      ].filter(Boolean).join(' · ') || '已过基础预算',
      note: termScore >= 95 ? '首屏绘制、DOM/包体预算、合成动效与线上探针俱佳' : termScore >= 82 ? '渲染与线上状态达标，仍有精简空间' : '首屏/包体/线上探针存在亚健康信号',
      active: termActive,
    },
  ];

  const activeFactors = factors.filter((f) => f.active);
  const weightSum = activeFactors.reduce((acc, f) => acc + f.weightPercent, 0);
  const weightedRaw = weightSum > 0
    ? activeFactors.reduce((acc, f) => acc + f.score * f.weightPercent, 0) / weightSum
    : 100;

  const perfPassed = perfChecks.every((c) => c.passed) && resChecks.every((c) => c.passed);
  const score = perfPassed ? clamp(weightedRaw) : Math.min(58, clamp(weightedRaw));

  const baselineFactors = activeFactors.filter((f) => f.id !== 'weaknet-offline-chaos');
  const baseW = baselineFactors.reduce((acc, f) => acc + f.weightPercent, 0);
  const baseRaw = baseW > 0
    ? baselineFactors.reduce((acc, f) => acc + f.score * f.weightPercent, 0) / baseW
    : 100;
  const baselineScore = perfChecks.every((c) => c.passed) ? clamp(baseRaw) : Math.min(58, clamp(baseRaw));

  return {
    score,
    grade: gradePerfOrExp(score, perfPassed),
    passed: perfPassed,
    baselineScore,
    resilienceScore: resFactorScore,
    tailJitterRatio,
    coldStartMs,
    clientTelemetry: telemetry,
    factors,
    deductionNotes,
  };
}

function evaluateExperience(input: RealEnvEvaluationInput): RealEnvEvaluationResult['experience'] {
  const uiChecks = input.checks.filter((c) => c.dimension === 'ui_contract');
  const uiFailed = uiChecks.filter((c) => !c.passed);
  const uiContractScore = uiChecks.length ? clamp(((uiChecks.length - uiFailed.length) / uiChecks.length) * 100) : 100;

  const parts: { score: number; weight: number }[] = [{ score: uiContractScore, weight: 0.4 }];
  if (input.visualQa) {
    const hasRealVisualFinding = (input.visualQa.findings ?? []).some(
      (f) => f.category && f.category !== 'visual_polish'
    );
    if (input.visualQa.mode !== 'deterministic_fallback' || !input.visualQa.passed || hasRealVisualFinding) {
      parts.push({ score: clamp(input.visualQa.score), weight: 0.25 });
    }
  }
  if (input.scenarioResults?.length) {
    const ok = input.scenarioResults.filter((s) => s.passed).length;
    parts.push({ score: clamp((ok / input.scenarioResults.length) * 100), weight: 0.15 });
  }
  if (input.qualityScorecard) {
    const eng = clamp(input.qualityScorecard.codeQualityScore * 0.5 + input.qualityScorecard.acCoveragePercent * 0.5);
    parts.push({ score: eng, weight: 0.2 });
  }
  const wSum = parts.reduce((acc, p) => acc + p.weight, 0);
  const raw = wSum > 0 ? parts.reduce((acc, p) => acc + p.score * p.weight, 0) / wSum : 100;
  const passed = uiFailed.length === 0
    && (!input.visualQa || input.visualQa.passed)
    && (!input.scenarioResults?.length || input.scenarioResults.every((s) => s.passed));
  const score = passed ? clamp(raw) : Math.min(72, clamp(raw));
  return {
    score,
    grade: gradePerfOrExp(score, passed),
    passed,
    uiContractScore,
  };
}

export function evaluateRealEnvVerificationScores(input: RealEnvEvaluationInput): RealEnvEvaluationResult {
  const security = evaluateSecurity(input);
  const performance = evaluatePerformance(input);
  const experience = evaluateExperience(input);

  const weighted = security.score * 0.4 + performance.score * 0.35 + experience.score * 0.25;
  const passed = security.passed && performance.passed && experience.passed
    && (!input.qualityScorecard || input.qualityScorecard.blockers.length === 0)
    && (!input.codeReviewReport || input.codeReviewReport.approved);

  const overallScore = security.vetoTriggered
    ? Math.min(55, clamp(weighted))
    : passed
      ? clamp(weighted)
      : Math.min(74, clamp(weighted));

  const overallGrade: ScoreGrade = security.vetoTriggered
    ? 'BLOCKED'
    : overallScore >= 95
      ? 'S+'
      : overallScore >= 86
        ? 'A'
        : overallScore >= 72
          ? 'B'
          : overallScore >= 60
            ? 'C'
            : 'D';

  let verdictTitle = '达到上线放行标准';
  let verdictSummary = '';
  if (security.vetoTriggered) {
    verdictTitle = '安全红线触发一票否决，已拦截放行';
    verdictSummary = `发现 ${security.vetoReasons.length} 项安全高危/阻断问题（${security.vetoReasons.slice(0, 2).join('；')}），修复前禁止发布。`;
  } else if (!passed) {
    const fails = input.checks.filter((c) => !c.passed).length;
    verdictTitle = '存在未通过验收项，暂缓放行';
    verdictSummary = `安全防线零漏洞 · 真实性能 ${performance.score} 分 · ${fails > 0 ? `共有 ${fails} 项检查未通过` : '存在质量阻塞项或待确认剧本'}。`;
  } else {
    const perfPart = input.performance
      ? `并发 P95 ${input.performance.p95Ms}ms (${input.performance.rps} rps)`
      : '渲染与静态预算通过';
    const notePart = performance.deductionNotes.length ? ` · 提示：${performance.deductionNotes[0]}` : '';
    verdictSummary = `全栈安全 0 漏洞 · ${perfPart} · 弱网与离线韧性通过 · 体验 ${experience.score} 分${notePart}`;
  }

  return {
    overallScore,
    overallGrade,
    passed,
    verdictTitle,
    verdictSummary,
    security,
    performance,
    experience,
  };
}
