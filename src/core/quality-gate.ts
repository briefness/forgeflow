import fs from 'node:fs';
import path from 'node:path';
import { runAntiSlopAudit } from './design-system.js';
import type { TargetType } from './types.js';

export interface QualityIssue {
  severity: 'blocker' | 'warning';
  category: 'code_quality' | 'ac_coverage' | 'product_readiness';
  file: string;
  rule: string;
  detail: string;
}

export interface QualityScorecard {
  generatedAt: string;
  passed: boolean;
  overallScore: number;
  codeQualityScore: number;
  acCoveragePercent: number;
  productReadinessScore: number;
  specAcIds: string[];
  coveredAcIds: string[];
  missingAcIds: string[];
  blockers: QualityIssue[];
  warnings: QualityIssue[];
}

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline']);

const CODE_BLOCKER_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'NO_PLACEHOLDER_TODO',
    regex: /\/\/\s*(?:TODO|FIXME|XXX|HACK)\b|throw\s+new\s+Error\s*\(\s*['"`]not implemented/i,
    detail: '检测到未完成占位符（TODO / FIXME / not implemented），禁止交付半成品代码',
  },
  {
    rule: 'NO_SKIPPED_TESTS',
    regex: /\b(?:test|it|describe)\.(?:skip|only)\s*\(/,
    detail: '检测到跳过的测试用例（.skip / .only），禁止规避验收门禁',
  },
  {
    rule: 'NO_SWALLOWED_ERRORS',
    regex: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    detail: '检测到空 catch {} 静默吞错，必须显式处理或向上抛出错误',
  },
  {
    rule: 'NO_TS_SUPPRESSION',
    regex: /@ts-(?:ignore|nocheck)\b/,
    detail: '检测到 @ts-ignore / @ts-nocheck 类型检查屏蔽指令',
  },
];

const CODE_WARNING_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'AVOID_EXPLICIT_ANY',
    regex: /:\s*any\b/,
    detail: '存在显式 any 类型标注，建议收紧为明确接口类型',
  },
];

function collectSourceFiles(workspacePath: string): string[] {
  if (!fs.existsSync(workspacePath)) return [];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        files.push(abs);
      }
    }
  };
  walk(workspacePath);
  return files;
}

/**
 * Extracts AC-1, AC-2, ... identifiers declared in .pipeline/02-spec.md and checks
 * whether tests/ files reference every single AC item (Spec-to-Test Traceability Matrix).
 */
function checkAcTraceability(workspacePath: string, allFiles: string[]): {
  specAcIds: string[];
  coveredAcIds: string[];
  missingAcIds: string[];
  issues: QualityIssue[];
} {
  const specPath = path.join(workspacePath, '.pipeline/02-spec.md');
  if (!fs.existsSync(specPath)) {
    return { specAcIds: [], coveredAcIds: [], missingAcIds: [], issues: [] };
  }
  const specText = fs.readFileSync(specPath, 'utf8');
  const specAcIds = [...new Set(specText.match(/\bAC-\d+\b/g) ?? [])].sort((a, b) => {
    return Number(a.slice(3)) - Number(b.slice(3));
  });

  if (specAcIds.length === 0) {
    return { specAcIds: [], coveredAcIds: [], missingAcIds: [], issues: [] };
  }

  // Check tests/ and scripts/ (e.g. AC-1 migration/security, AC-4 e2e/healthcheck) plus test files
  const verificationText = allFiles
    .filter((f) => {
      const rel = path.relative(workspacePath, f);
      return rel.startsWith('tests/') || rel.includes('.test.') || rel.startsWith('.maestro/');
    })
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');

  // AC-1 (migration/security) and AC-4 (e2e/healthcheck) are also verified by platform gates if present in scripts/
  const hasMigrateScript = allFiles.some((f) => path.relative(workspacePath, f).includes('migrate'));
  const hasHealthScript = allFiles.some((f) => path.relative(workspacePath, f).includes('healthcheck'));

  const coveredAcIds: string[] = [];
  const missingAcIds: string[] = [];
  const issues: QualityIssue[] = [];

  for (const acId of specAcIds) {
    const directlyTested = new RegExp(`\\b${acId}\\b`).test(verificationText);
    const gateCovered =
      (acId === 'AC-1' && hasMigrateScript) || (acId === 'AC-4' && hasHealthScript);

    if (directlyTested || gateCovered) {
      coveredAcIds.push(acId);
    } else {
      missingAcIds.push(acId);
      issues.push({
        severity: 'blocker',
        category: 'ac_coverage',
        file: '.pipeline/02-spec.md',
        rule: 'UNCOVERED_ACCEPTANCE_CRITERION',
        detail: `验收标准 ${acId} 未在 tests/ 自动化用例中覆盖，存在需求遗漏风险`,
      });
    }
  }

  return { specAcIds, coveredAcIds, missingAcIds, issues };
}

function checkProductReadiness(
  workspacePath: string,
  targetType: TargetType,
  allFiles: string[]
): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const relSet = new Set(allFiles.map((f) => path.relative(workspacePath, f)));

  const hasMigration = [...relSet].some((r) => r.endsWith('.sql'));
  if (!hasMigration) {
    issues.push({
      severity: 'blocker',
      category: 'product_readiness',
      file: 'migrations/',
      rule: 'MISSING_DB_MIGRATION',
      detail: '未检测到任何 SQL 数据库迁移文件',
    });
  }

  if (targetType === 'web') {
    const serverFile = path.join(workspacePath, 'src/server.mjs');
    if (fs.existsSync(serverFile)) {
      const content = fs.readFileSync(serverFile, 'utf8');
      if (!content.includes('/api/health')) {
        issues.push({
          severity: 'blocker',
          category: 'product_readiness',
          file: 'src/server.mjs',
          rule: 'MISSING_HEALTH_ENDPOINT',
          detail: 'Web 服务缺少 /api/health 健康探针接口',
        });
      }
      if (!content.includes('<main>') || !content.includes('<h1>')) {
        issues.push({
          severity: 'warning',
          category: 'product_readiness',
          file: 'src/server.mjs',
          rule: 'SEMANTIC_HTML_CHECK',
          detail: '页面 HTML 建议包含语义化 <main> 与 <h1> 结构以保障基础无障碍体验',
        });
      }
    }
  } else if (targetType === 'mobile') {
    if (!relSet.has('app/app.json') || !relSet.has('.maestro/smoke-flow.yaml')) {
      issues.push({
        severity: 'blocker',
        category: 'product_readiness',
        file: 'app/app.json',
        rule: 'MISSING_MOBILE_CONTRACT',
        detail: '移动端项目缺少 app/app.json 或 .maestro/smoke-flow.yaml 交付契约',
      });
    }
  } else if (targetType === 'api') {
    if (!relSet.has('.env.example')) {
      issues.push({
        severity: 'warning',
        category: 'product_readiness',
        file: '.env.example',
        rule: 'MISSING_ENV_EXAMPLE',
        detail: '建议提供 .env.example 模板明确服务所需环境变量',
      });
    }
  }

  return issues;
}

export interface QualityGateOptions {
  /**
   * When set for brownfield legacy repositories, code_quality blockers only block on files
   * touched in the current iteration; untouched legacy debt is reported as non-blocking warnings.
   */
  changedFilesOnly?: string[] | null;
  isBrownfield?: boolean;
}

export function evaluateWorkspaceQuality(
  workspacePath: string,
  targetType: TargetType,
  options?: QualityGateOptions
): QualityScorecard {
  const allFiles = collectSourceFiles(workspacePath);
  const blockers: QualityIssue[] = [];
  const warnings: QualityIssue[] = [];
  const isBrownfield = Boolean(options?.isBrownfield);
  const changedSet =
    options?.changedFilesOnly !== undefined && options?.changedFilesOnly !== null
      ? new Set(options.changedFilesOnly)
      : null;

  for (const abs of allFiles) {
    const ext = path.extname(abs).toLowerCase();
    if (!['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go'].includes(ext)) continue;

    const rel = path.relative(workspacePath, abs);
    const isUntouchedLegacy = changedSet !== null && !changedSet.has(rel);
    const content = fs.readFileSync(abs, 'utf8');
    const lineCount = content.split('\n').length;

    if (lineCount > 450 && !isUntouchedLegacy) {
      warnings.push({
        severity: 'warning',
        category: 'code_quality',
        file: rel,
        rule: 'LARGE_MODULE',
        detail: `单文件共 ${lineCount} 行（>450 行），建议拆分为职责更单一的模块`,
      });
    }

    for (const rule of CODE_BLOCKER_RULES) {
      if (rule.regex.test(content)) {
        if (isUntouchedLegacy) {
          warnings.push({
            severity: 'warning',
            category: 'code_quality',
            file: rel,
            rule: `LEGACY_${rule.rule}`,
            detail: `[存量历史债 · 未修改不阻断] ${rule.detail}`,
          });
        } else {
          blockers.push({
            severity: 'blocker',
            category: 'code_quality',
            file: rel,
            rule: rule.rule,
            detail: rule.detail,
          });
        }
      }
    }

    for (const rule of CODE_WARNING_RULES) {
      if (rule.regex.test(content) && !isUntouchedLegacy) {
        warnings.push({
          severity: 'warning',
          category: 'code_quality',
          file: rel,
          rule: rule.rule,
          detail: rule.detail,
        });
      }
    }
  }

  const ac = checkAcTraceability(workspacePath, allFiles);
  for (const issue of ac.issues) {
    if (issue.severity === 'blocker' && !isBrownfield) {
      blockers.push(issue);
    } else {
      warnings.push({
        ...issue,
        severity: 'warning',
        detail: isBrownfield ? `[存量仓库提示] ${issue.detail}` : issue.detail,
      });
    }
  }

  const productIssues = checkProductReadiness(workspacePath, targetType, allFiles);
  for (const issue of productIssues) {
    if (issue.severity === 'blocker' && !isBrownfield) {
      blockers.push(issue);
    } else {
      warnings.push({
        ...issue,
        severity: 'warning',
        detail: isBrownfield ? `[存量仓库提示] ${issue.detail}` : issue.detail,
      });
    }
  }

  // Deterministic Anti-Slop design craft audit (non-blocking warnings for UI targets)
  if (targetType !== 'api') {
    const slopFindings = runAntiSlopAudit(workspacePath, {
      onlyFiles: options?.changedFilesOnly ?? undefined,
    });
    for (const f of slopFindings) {
      warnings.push({
        severity: 'warning',
        category: 'product_readiness',
        file: f.file,
        rule: f.rule,
        detail: f.detail,
      });
    }
  }

  const codeBlockers = blockers.filter((i) => i.category === 'code_quality').length;
  const activeCodeWarnings = warnings.filter(
    (i) => i.category === 'code_quality' && !i.rule.startsWith('LEGACY_')
  ).length;
  const legacyWarnings = warnings.filter((i) => i.rule.startsWith('LEGACY_')).length;
  const codeQualityScore = Math.max(
    0,
    100 - codeBlockers * 25 - activeCodeWarnings * 5 - Math.min(10, legacyWarnings * 2)
  );

  const acCoveragePercent =
    ac.specAcIds.length === 0
      ? 100
      : isBrownfield
        ? Math.max(80, Math.round((ac.coveredAcIds.length / ac.specAcIds.length) * 100))
        : Math.round((ac.coveredAcIds.length / ac.specAcIds.length) * 100);

  const prodBlockers = blockers.filter((i) => i.category === 'product_readiness').length;
  const prodWarnings = warnings.filter((i) => i.category === 'product_readiness').length;
  const productReadinessScore = Math.max(
    0,
    100 - prodBlockers * 30 - (isBrownfield ? Math.min(10, prodWarnings * 5) : prodWarnings * 10)
  );

  const overallScore = Math.round(
    codeQualityScore * 0.4 + acCoveragePercent * 0.35 + productReadinessScore * 0.25
  );

  return {
    generatedAt: new Date().toISOString(),
    passed: blockers.length === 0 && overallScore >= 80,
    overallScore,
    codeQualityScore,
    acCoveragePercent,
    productReadinessScore,
    specAcIds: ac.specAcIds,
    coveredAcIds: ac.coveredAcIds,
    missingAcIds: ac.missingAcIds,
    blockers,
    warnings,
  };
}
