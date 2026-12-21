import {
  evaluateRealEnvVerificationScores,
  isSecurityBlocker,
  type ClientRenderTelemetry,
  type PerfFactorBreakdown,
  type ScoreGrade,
} from '../../../src/core/qa/real-env-scoring.js';
import type { VerificationCheckItem } from '../../../src/core/runtime-verifier.js';
import type { RunDetail } from '../../../src/core/types.js';
import { isEn, t } from '../i18n/index.js';
import { translatePerfFactorLabel } from '../i18n/meta-translations.js';
import { translatePerfDeductionNote, translatePerfFactorTelemetry } from '../i18n/catalog-translations.js';

export type QualityModuleKey = 'all' | 'security' | 'performance' | 'experience' | 'engineering';
export type ActionableTargetModule = Exclude<QualityModuleKey, 'all'>;

export interface ActionableAlertVm {
  id: string;
  severity: 'critical' | 'high' | 'medium';
  rule: string;
  title: string;
  detail: string;
  targetModule: ActionableTargetModule;
}

export interface CheckGroupVm {
  id: string;
  label: string;
  items: VerificationCheckItem[];
  passedCount: number;
  totalCount: number;
  durationMs: number;
  passed: boolean;
}

export interface SecurityModuleVm {
  score: number;
  grade: ScoreGrade;
  passed: boolean;
  vetoTriggered: boolean;
  vetoReasons: string[];
  passedCount: number;
  totalCount: number;
  durationMs: number;
  groups: CheckGroupVm[];
  reviewSecurityFindings: number;
  blockerSecurityCount: number;
  secretKeysCount: number;
}

export interface PerformanceModuleVm {
  score: number;
  grade: ScoreGrade;
  perfScore: number;
  resilienceScore: number;
  passed: boolean;
  passedCount: number;
  totalCount: number;
  durationMs: number;
  stressTier: string;
  stressReason: string;
  p95BudgetPercent: number;
  tailJitterRatio: number | null;
  coldStartMs: number | null;
  clientTelemetry: ClientRenderTelemetry;
  factors: PerfFactorBreakdown[];
  deductionNotes: string[];
  groups: CheckGroupVm[];
}

export interface ExperienceModuleVm {
  score: number;
  grade: ScoreGrade;
  uiContractScore: number;
  passed: boolean;
  passedCount: number;
  totalCount: number;
  durationMs: number;
  terminalLabel: string;
  scenarioPassed: number;
  scenarioTotal: number;
  visualQaScore: number | null;
  screenshotsCount: number;
  layoutAuditPassed: boolean | null;
  archDriftPassed: boolean | null;
  groups: CheckGroupVm[];
}

export interface QualityModuleBreakdown {
  overallScore: number;
  overallGrade: ScoreGrade;
  passed: boolean;
  verdictTitle: string;
  verdictSummary: string;
  totalChecks: number;
  totalPassedChecks: number;
  totalDurationMs: number;
  exceptions: ActionableAlertVm[];
  security: SecurityModuleVm;
  performance: PerformanceModuleVm;
  experience: ExperienceModuleVm;
}

const TERMINAL_LABELS: Record<string, { zh: string; en: string }> = {
  web: { zh: 'Web 响应式双端', en: 'Responsive Web' },
  miniprogram: { zh: '小程序端', en: 'Mini-Program' },
  'mobile-cross': { zh: '跨端移动 App', en: 'Cross-Platform App' },
  'hybrid-mobile': { zh: 'Hybrid 混合 App', en: 'Hybrid Mobile App' },
  'native-ios': { zh: '原生 iOS', en: 'Native iOS' },
  'native-android': { zh: '原生 Android', en: 'Native Android' },
  desktop: { zh: '桌面客户端', en: 'Desktop Client' },
  api: { zh: 'API 微服务', en: 'API Microservice' },
};

const SEC_FRONTEND_IDS = new Set([
  'SEC_FRONTEND_DEFENSE',
  'DAST_XSS_ESCAPING',
  'DAST_STATIC_REFLECTED_XSS',
  'MP_BRIDGE_AND_HTTPS_COMPLIANCE',
  'MP_PRIVACY_AND_AUTH_COMPLIANCE',
  'MOBILE_STORE_REVIEW_AND_PRIVACY',
  'MOBILE_IOS_PERMISSION_PLIST_SYNC',
  'HYBRID_JSBRIDGE_SECURITY',
  'IOS_NATIVE_SECURITY_AND_CONCURRENCY',
  'ANDROID_NATIVE_SECURITY_AND_COMPOSE',
  'FLUTTER_ARCHITECTURE_AND_SECURITY',
  'DESKTOP_SANDBOX_ANTI_RCE',
  'MOBILE_SECURITY_HYGIENE',
  'VDEV_HW_WEBAUTHN_BIOMETRICS',
]);
const SEC_BACKEND_IDS = new Set([
  'SEC_BACKEND_CRYPTO_AND_ERRORS',
  'DAST_SECURITY_HEADERS',
  'DAST_PATH_TRAVERSAL',
  'DAST_MALFORMED_OVERSIZED',
  'DAST_SKIPPED_NO_SERVER',
]);
const SEC_DB_IDS = new Set(['SEC_DATABASE_HARDENING', 'DAST_SQL_INJECTION']);
const EXP_VISUAL_IDS = new Set([
  'UI_ENTRY_CONTRACT',
  'WEB_LAYOUT_TYPOGRAPHY_AUDIT',
  'WEB_REAL_BROWSER_E2E',
  'WEB_A11Y_KEYBOARD_FOCUS',
  'WEB_SAFARI_WEBKIT_COMPAT',
  'WEB_PUBLIC_SEO_CONTRACT',
  'MP_HOST_API_ISOLATION',
  'MP_CAPSULE_AND_SAFEAREA',
  'MP_HOST_API_AND_STACK_RULES',
  'MOBILE_A11Y_SAFEAREA',
  'MOBILE_VIEWPORT_AND_TOUCH_UX',
  'HYBRID_WEBVIEW_CONTAINER_UX',
  'VISUAL_QA_INSPECTION',
  'VISUAL_BASELINE_DIFF',
  'VDEV_MAESTRO_TOUCH_FLOW',
  'VDEV_MULTI_DEVICE_AND_TEXT_SCALE',
  'VDEV_SOFT_KEYBOARD_AVOIDANCE',
  'VDEV_WEBKIT_AND_HOST_QUOTA',
  'VDEV_HW_GEOLOCATION',
  'VDEV_HW_BLUETOOTH_BLE',
  'VDEV_HW_CAMERA_SENSORS_PERMISSIONS',
]);

const sumMs = (items: VerificationCheckItem[]) =>
  Number(items.reduce((acc, c) => acc + (Number(c.durationMs) || 0), 0).toFixed(1));

const toGroup = (id: string, label: string, items: VerificationCheckItem[]): CheckGroupVm => {
  const sorted = [...items].sort((a, b) => Number(a.passed) - Number(b.passed));
  const passedCount = sorted.filter((c) => c.passed).length;
  return {
    id,
    label,
    items: sorted,
    passedCount,
    totalCount: sorted.length,
    durationMs: sumMs(sorted),
    passed: passedCount === sorted.length,
  };
};

export function buildQualityModuleBreakdown(runDetail: RunDetail): QualityModuleBreakdown {
  const report = runDetail.verificationReport;
  const checks = report?.checks ?? [];

  const evalRes = evaluateRealEnvVerificationScores({
    checks,
    performance: report?.performance ?? null,
    visualQa: report?.visualQa ?? null,
    visualDiff: report?.visualDiff ?? null,
    shadowReplay: report?.shadowReplay ?? null,
    scenarioResults: report?.scenarioResults ?? [],
    watchdogStatus: runDetail.watchdogStatus ?? null,
    qualityScorecard: runDetail.qualityScorecard ?? null,
    codeReviewReport: runDetail.codeReviewReport ?? null,
  });

  // ---- ① Security Module ----
  const secChecks = checks.filter((c) => c.dimension === 'security_dast');
  const secFe: VerificationCheckItem[] = [];
  const secBe: VerificationCheckItem[] = [];
  const secMw: VerificationCheckItem[] = [];
  const secDb: VerificationCheckItem[] = [];
  const secDomain: VerificationCheckItem[] = [];

  for (const c of secChecks) {
    if (SEC_FRONTEND_IDS.has(c.id)) secFe.push(c);
    else if (SEC_BACKEND_IDS.has(c.id)) secBe.push(c);
    else if (c.id === 'SEC_MIDDLEWARE_INFRA') secMw.push(c);
    else if (SEC_DB_IDS.has(c.id)) secDb.push(c);
    else secDomain.push(c);
  }
  const secGroups = [
    toGroup('sec-frontend', t('前端与终端安全', 'Frontend & Client Security'), secFe),
    toGroup('sec-backend', t('后端与密码学安全', 'Backend & Cryptography'), secBe),
    toGroup('sec-middleware', t('中间件与容器隔离', 'Middleware & Sandbox Isolation'), secMw),
    toGroup('sec-database', t('数据库与注入防护', 'Database & Injection Defense'), secDb),
    toGroup('sec-domain', t('金融资金与权限专项', 'Financial & Access Control'), secDomain),
  ].filter((g) => g.totalCount > 0);

  const reviewSecurityFindings = (runDetail.codeReviewReport?.findings ?? []).filter((f) => f.category === 'security').length;
  const blockerSecurityCount = (runDetail.qualityScorecard?.blockers ?? []).filter((b) => isSecurityBlocker(b.category, b.rule)).length;

  const security: SecurityModuleVm = {
    score: evalRes.security.score,
    grade: evalRes.security.grade,
    passed: evalRes.security.passed,
    vetoTriggered: evalRes.security.vetoTriggered,
    vetoReasons: evalRes.security.vetoReasons,
    passedCount: secChecks.filter((c) => c.passed).length,
    totalCount: secChecks.length,
    durationMs: sumMs(secChecks),
    groups: secGroups,
    reviewSecurityFindings,
    blockerSecurityCount,
    secretKeysCount: runDetail.secretKeys?.length ?? 0,
  };

  // ---- ② Performance & Resilience Module ----
  const perfChecks = checks.filter((c) => c.dimension === 'performance_baseline');
  const resChecks = checks.filter((c) => c.dimension === 'network_resilience');
  const perfAll = [...perfChecks, ...resChecks];
  const perfStress = perfChecks.filter((c) => c.id.startsWith('PERF_'));
  const perfBudget = perfChecks.filter((c) => !c.id.startsWith('PERF_'));

  const perfGroups = [
    toGroup('perf-stress', t('冷启动、分级并发压测与过载回压', 'Cold Start, Stress & Backpressure'), perfStress),
    toGroup('perf-budget', t('前端渲染、FCP 与包体积硬预算', 'Rendering, FCP & Bundle Budgets'), perfBudget),
    toGroup('perf-resilience', t('弱网高延迟、断网离线与混沌故障韧性', 'Weak Network, Offline & Chaos Resilience'), resChecks),
  ].filter((g) => g.totalCount > 0);

  const p95Ms = report?.performance?.p95Ms ?? 0;
  const localizedFactors = evalRes.performance.factors.map((f) =>
    translatePerfFactorTelemetry(f, translatePerfFactorLabel(f.id, f.label)),
  );
  const localizedDeductionNotes = evalRes.performance.deductionNotes.map(translatePerfDeductionNote);
  const performance: PerformanceModuleVm = {
    score: evalRes.performance.score,
    grade: evalRes.performance.grade,
    perfScore: evalRes.performance.baselineScore,
    resilienceScore: evalRes.performance.resilienceScore,
    passed: evalRes.performance.passed,
    passedCount: perfAll.filter((c) => c.passed).length,
    totalCount: perfAll.length,
    durationMs: sumMs(perfAll),
    stressTier: (report?.performance?.tier ?? report?.verificationPlan?.stressTier ?? 'fast').toUpperCase(),
    stressReason: isEn.value
      ? t('默认轻快基线压测', 'Adaptive baseline stress tier')
      : (report?.verificationPlan?.stressReason ?? '默认轻快基线压测'),
    p95BudgetPercent: Math.max(0, Math.min(100, Math.round((p95Ms / 1000) * 100))),
    tailJitterRatio: evalRes.performance.tailJitterRatio,
    coldStartMs: evalRes.performance.coldStartMs,
    clientTelemetry: evalRes.performance.clientTelemetry,
    factors: localizedFactors,
    deductionNotes: localizedDeductionNotes,
    groups: perfGroups,
  };

  // ---- ③ Experience & Multi-Terminal Module ----
  const expChecks = checks.filter((c) => c.dimension === 'ui_contract');
  const expVisual: VerificationCheckItem[] = [];
  const expHost: VerificationCheckItem[] = [];
  const expFlow: VerificationCheckItem[] = [];

  for (const c of expChecks) {
    if (EXP_VISUAL_IDS.has(c.id)) expVisual.push(c);
    else if (/^(?:MP_|HYBRID_|DESKTOP_|MOBILE_|BOOT_SERVER)/.test(c.id)) expHost.push(c);
    else expFlow.push(c);
  }
  const expGroups = [
    toGroup('exp-visual', t('1:1 视觉还原、排版几何与无障碍', '1:1 Visual Fidelity, Layout & A11y'), expVisual),
    toGroup('exp-host', t('多终端宿主专属适配契约', 'Host Terminal Adaptation'), expHost),
    toGroup('exp-flow', t('端到端业务剧本与架构演进契约', 'E2E Scenarios & Architecture'), expFlow),
  ].filter((g) => g.totalCount > 0);

  const scenarios = report?.scenarioResults ?? [];
  const layoutChk = expChecks.find((c) => c.id === 'WEB_LAYOUT_TYPOGRAPHY_AUDIT');
  const ffKey = report?.verificationPlan?.terminalFormFactor ?? 'web';
  const termEntry = TERMINAL_LABELS[ffKey];

  const experience: ExperienceModuleVm = {
    score: evalRes.experience.score,
    grade: evalRes.experience.grade,
    uiContractScore: evalRes.experience.uiContractScore,
    passed: evalRes.experience.passed,
    passedCount: expChecks.filter((c) => c.passed).length,
    totalCount: expChecks.length,
    durationMs: sumMs(expChecks),
    terminalLabel: termEntry ? t(termEntry.zh, termEntry.en) : ffKey,
    scenarioPassed: scenarios.filter((s) => s.passed).length,
    scenarioTotal: scenarios.length,
    visualQaScore: report?.visualQa ? report.visualQa.score : null,
    screenshotsCount: runDetail.screenshots?.length ?? 0,
    layoutAuditPassed: layoutChk ? layoutChk.passed : null,
    archDriftPassed: report?.architectureDrift ? report.architectureDrift.passed : null,
    groups: expGroups,
  };

  // ---- Exception-First Actionable Alerts ----
  const exceptions: ActionableAlertVm[] = [];
  for (const c of checks.filter((item) => !item.passed)) {
    const targetModule: ActionableTargetModule =
      c.dimension === 'security_dast'
        ? 'security'
        : c.dimension === 'performance_baseline' || c.dimension === 'network_resilience'
          ? 'performance'
          : 'experience';
    exceptions.push({
      id: `chk-${c.id}`,
      severity: c.dimension === 'security_dast' ? 'critical' : 'high',
      rule: c.id,
      title: c.title,
      detail: c.detail,
      targetModule,
    });
  }
  for (const [idx, b] of (runDetail.qualityScorecard?.blockers ?? []).entries()) {
    exceptions.push({
      id: `blk-${idx}-${b.rule}`,
      severity: isSecurityBlocker(b.category, b.rule) ? 'critical' : 'high',
      rule: b.rule,
      title: b.file,
      detail: b.detail,
      targetModule: isSecurityBlocker(b.category, b.rule) ? 'security' : 'engineering',
    });
  }
  for (const [idx, f] of (runDetail.codeReviewReport?.findings ?? []).entries()) {
    if (f.severity !== 'critical' && f.severity !== 'high') continue;
    exceptions.push({
      id: `rev-${idx}-${f.file}`,
      severity: f.severity === 'critical' ? 'critical' : 'high',
      rule: `${f.severity.toUpperCase()} · ${f.category}`,
      title: f.title,
      detail: `${f.file} — ${f.detail}`,
      targetModule: f.category === 'security' ? 'security' : 'engineering',
    });
  }
  for (const sc of scenarios.filter((s) => !s.passed)) {
    exceptions.push({
      id: `scn-${sc.id}`,
      severity: 'high',
      rule: `SCENARIO`,
      title: sc.title,
      detail: sc.forensics
        ? t(`Step #${sc.forensics.failedStepIndex} 执行失败（点击定位查看前后对比截图与抓包）`, `Step #${sc.forensics.failedStepIndex} failed (inspect before/after captures)`)
        : t('业务剧本验收未通过', 'Scenario verification failed'),
      targetModule: 'experience',
    });
  }

  let verdictTitle = evalRes.verdictTitle;
  let verdictSummary = evalRes.verdictSummary;
  if (isEn.value) {
    if (evalRes.security.vetoTriggered) {
      verdictTitle = 'Security Red-Line Veto — Release Blocked';
      verdictSummary = `${evalRes.security.vetoReasons.length} critical/blocking security issue(s) detected. Release is blocked until resolved.`;
    } else if (!evalRes.passed) {
      const fails = checks.filter((c) => !c.passed).length;
      verdictTitle = 'Verification Failed — Release Held';
      verdictSummary = `Security clear · Real-env Perf ${evalRes.performance.score} · ${fails > 0 ? `${fails} check(s) failed` : 'quality blocker or scenario requires attention'}.`;
    } else {
      verdictTitle = 'Ready for Production Release';
      const perfPart = report?.performance
        ? `P95 ${report.performance.p95Ms}ms (${report.performance.rps} rps)`
        : 'Render & static budgets passed';
      verdictSummary = `Security 0 vulnerabilities · ${perfPart} · Weak-network & offline passed · Experience ${evalRes.experience.score}`;
    }
  }

  return {
    overallScore: evalRes.overallScore,
    overallGrade: evalRes.overallGrade,
    passed: evalRes.passed,
    verdictTitle,
    verdictSummary,
    totalChecks: checks.length,
    totalPassedChecks: checks.filter((c) => c.passed).length,
    totalDurationMs: sumMs(checks),
    exceptions,
    security,
    performance,
    experience,
  };
}
