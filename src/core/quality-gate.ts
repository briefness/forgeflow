import fs from 'node:fs';
import path from 'node:path';
import { inspectPrototypeStaticIntegrity, runAntiSlopAudit } from './design-system.js';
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

const LARGE_FILE_WARNING_LINES = 350;
const GOD_FILE_BLOCKER_LINES = 550;
const OVERSIZED_FUNCTION_WARNING_LINES = 130;

function findOversizedFunctions(
  content: string,
  maxLines = OVERSIZED_FUNCTION_WARNING_LINES
): { name: string; lines: number }[] {
  const lines = content.split('\n');
  const results: { name: string; lines: number }[] = [];
  const fnHeaderRe =
    /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/;

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i]?.match(fnHeaderRe);
    if (!match?.[1]) continue;
    const fnName = match[1];
    let depth = 0;
    let opened = false;
    let endLine = i;
    for (let j = i; j < lines.length; j += 1) {
      const cleanLine = (lines[j] ?? '')
        .replace(/\/\/.*$/, '')
        .replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
      for (const ch of cleanLine) {
        if (ch === '{') {
          depth += 1;
          opened = true;
        } else if (ch === '}') {
          depth -= 1;
        }
      }
      if (opened && depth <= 0) {
        endLine = j;
        break;
      }
    }
    const span = endLine - i + 1;
    if (opened && span > maxLines) {
      results.push({ name: fnName, lines: span });
    }
  }
  return results;
}

function findRunawayCssTypography(content: string): string | null {
  const declRe = /font-size\s*:\s*([^;}\n]+)/gi;
  let m: RegExpExecArray | null = declRe.exec(content);
  while (m) {
    const val = m[1]!.trim();
    for (const remMatch of val.matchAll(/(\d+(?:\.\d+)?)\s*rem\b/gi)) {
      const rem = Number(remMatch[1]);
      if (rem > 4.25) {
        return `font-size: ${val}（${rem}rem ≈ ${Math.round(rem * 16)}px 超出 Web 界面上限 4.25rem/68px，会导致标题撑爆首屏）`;
      }
    }
    for (const pxMatch of val.matchAll(/(\d+(?:\.\d+)?)\s*px\b/gi)) {
      const px = Number(pxMatch[1]);
      if (px > 68) {
        return `font-size: ${val}（${px}px 超出 Web 界面上限 68px，会导致排版比例失衡）`;
      }
    }
    for (const vwMatch of val.matchAll(/(\d+(?:\.\d+)?)\s*vw\b/gi)) {
      const vw = Number(vwMatch[1]);
      if (vw >= 7) {
        return `font-size: ${val}（${vw}vw 在桌面宽屏下超过 100px，流体字号请控制在 <= 4.5vw 且配合 <= 3.5rem 上限）`;
      }
    }
    m = declRe.exec(content);
  }
  return null;
}

function hasAdequateIntentComments(content: string): boolean {
  if (/\/\*\*[\s\S]*?\*\//.test(content)) return true;
  const commentLines = content
    .split('\n')
    .filter((l) => /^\s*\/\/\s*\S+/.test(l)).length;
  return commentLines >= 2;
}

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
 * whether executable tests/ files, .pipeline/acceptance-scenarios.json, or S3 task-to-test
 * bindings (.pipeline/03-tasks.json pointing to active non-skipped tests) cover every AC item.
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

  const testFiles = allFiles.filter((f) => {
    const rel = path.relative(workspacePath, f).replace(/\\/g, '/');
    return rel.startsWith('tests/') || rel.includes('.test.') || rel.startsWith('.maestro/');
  });
  const scenariosPath = path.join(workspacePath, '.pipeline/acceptance-scenarios.json');
  const scenariosText = fs.existsSync(scenariosPath) ? fs.readFileSync(scenariosPath, 'utf8') : '';
  const verificationText = [...testFiles.map((f) => fs.readFileSync(f, 'utf8')), scenariosText].join('\n');

  // Check S3 task-to-test traceability bindings (.pipeline/03-tasks.json) against real non-skipped test suites
  const taskMappedAcIds = new Set<string>();
  const tasksJsonPath = path.join(workspacePath, '.pipeline/03-tasks.json');
  if (fs.existsSync(tasksJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(tasksJsonPath, 'utf8')) as {
        tasks?: { acceptanceCriteria?: string[]; testFiles?: string[] }[];
      };
      for (const task of parsed.tasks ?? []) {
        const boundTestFiles = (task.testFiles ?? []).filter((rel) => {
          const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
          if (!cleanRel) return false;
          const abs = path.resolve(workspacePath, cleanRel);
          if (!abs.startsWith(path.resolve(workspacePath) + path.sep) || !fs.existsSync(abs)) {
            return false;
          }
          const src = fs.readFileSync(abs, 'utf8');
          const hasExecutableCase = /\b(?:test|it)\s*\(/.test(src);
          const hasSkipOrOnly = /\b(?:test|it|describe)\.(?:skip|only)\s*\(/.test(src);
          return hasExecutableCase && !hasSkipOrOnly;
        });
        if (boundTestFiles.length > 0) {
          for (const line of task.acceptanceCriteria ?? []) {
            for (const match of String(line).match(/\bAC-\d+\b/gi) ?? []) {
              taskMappedAcIds.add(match.toUpperCase());
            }
          }
        }
      }
    } catch {
      // Ignore malformed tasks JSON here
    }
  }

  // AC-1 (migration/security) and AC-4 (e2e/healthcheck) are also verified by platform gates if present in scripts/
  const hasMigrateScript = allFiles.some((f) => path.relative(workspacePath, f).includes('migrate'));
  const hasHealthScript = allFiles.some((f) => path.relative(workspacePath, f).includes('healthcheck'));

  const coveredAcIds: string[] = [];
  const missingAcIds: string[] = [];
  const issues: QualityIssue[] = [];

  for (const acId of specAcIds) {
    const directlyTested =
      new RegExp(`\\b${acId}\\b`, 'i').test(verificationText) || taskMappedAcIds.has(acId.toUpperCase());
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
        detail: `验收标准 ${acId} 未在 tests/ 自动化用例或验收剧本中覆盖，存在需求遗漏风险`,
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
    const backendFiles = allFiles.filter((f) => {
      const rel = path.relative(workspacePath, f).replace(/\\/g, '/');
      return rel.startsWith('src/') && /\.(?:mjs|js|cjs|ts|tsx)$/.test(rel);
    });
    const uiCandidateFiles = allFiles.filter((f) => {
      const rel = path.relative(workspacePath, f).replace(/\\/g, '/');
      return (
        (rel.startsWith('public/') || rel.startsWith('src/') || rel.startsWith('web/')) &&
        /\.(?:html|vue|tsx|jsx|mjs|js|ts)$/.test(rel)
      );
    });

    if (backendFiles.length > 0) {
      const combinedBackend = backendFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      if (!combinedBackend.includes('/api/health')) {
        issues.push({
          severity: 'blocker',
          category: 'product_readiness',
          file: 'src/server.mjs',
          rule: 'MISSING_HEALTH_ENDPOINT',
          detail: 'Web 服务缺少 /api/health 健康探针接口',
        });
      }
    }

    if (uiCandidateFiles.length > 0) {
      const combinedUi = uiCandidateFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      if (!/<main[\s>]/i.test(combinedUi) || !/<h1[\s>]/i.test(combinedUi)) {
        issues.push({
          severity: 'warning',
          category: 'product_readiness',
          file: 'public/index.html',
          rule: 'SEMANTIC_HTML_CHECK',
          detail: '页面 HTML 建议包含语义化 <main> 与 <h1> 结构以保障基础无障碍体验',
        });
      }
    }

    const serverFile = path.join(workspacePath, 'src/server.mjs');
    if (fs.existsSync(serverFile)) {
      const serverContent = fs.readFileSync(serverFile, 'utf8');
      const serverLines = serverContent.split('\n').length;
      const hasModularPublicAssets = [...relSet].some((r) => {
        const posix = r.replace(/\\/g, '/');
        return posix.startsWith('public/') && /\.(?:js|mjs|css)$/.test(posix);
      });
      if (
        serverLines > 260 &&
        !hasModularPublicAssets &&
        serverContent.includes('<style>') &&
        serverContent.includes('<script')
      ) {
        issues.push({
          severity: 'warning',
          category: 'code_quality',
          file: 'src/server.mjs',
          rule: 'INLINE_MONOLITH_UI',
          detail: '服务端路由文件内联了大量 HTML/CSS/JS，建议将样式、前端状态机与公共组件拆分至 public/ 独立模块',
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

  // Pre-collect workspace-wide defined CSS custom properties (--var:) & JS setProperty('--var', ...)
  const definedCssVars = new Set<string>();
  if (targetType === 'web') {
    const tokensFile = path.join(workspacePath, '.pipeline/design-tokens.css');
    if (fs.existsSync(tokensFile)) {
      const tk = fs.readFileSync(tokensFile, 'utf8');
      for (const m of tk.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
        if (m[1]) definedCssVars.add(m[1]);
      }
    }
    for (const abs of allFiles) {
      const ext = path.extname(abs).toLowerCase();
      if (!['.css', '.scss', '.html', '.vue', '.js', '.mjs', '.ts', '.tsx'].includes(ext)) continue;
      const src = fs.readFileSync(abs, 'utf8');
      for (const m of src.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
        if (m[1]) definedCssVars.add(m[1]);
      }
      for (const m of src.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) {
        if (m[1]) definedCssVars.add(m[1]);
      }
    }
  }

  for (const abs of allFiles) {
    const ext = path.extname(abs).toLowerCase();
    const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    const isUntouchedLegacy = changedSet !== null && !changedSet.has(rel);

    if (
      targetType === 'web' &&
      !isUntouchedLegacy &&
      ['.css', '.scss', '.html', '.vue'].includes(ext)
    ) {
      const styleContent = fs.readFileSync(abs, 'utf8');
      const badTypo = findRunawayCssTypography(styleContent);
      if (badTypo) {
        if (isBrownfield) {
          warnings.push({
            severity: 'warning',
            category: 'code_quality',
            file: rel,
            rule: 'LEGACY_RUNAWAY_DISPLAY_TYPOGRAPHY',
            detail: `[存量仓库提示] ${badTypo}`,
          });
        } else {
          blockers.push({
            severity: 'blocker',
            category: 'code_quality',
            file: rel,
            rule: 'RUNAWAY_DISPLAY_TYPOGRAPHY',
            detail: `检测到失控超大字号 ${badTypo}；请收敛 H1 至 clamp(2rem, 3.6vw, 3.25rem)、H2 至 clamp(1.4rem, 2.4vw, 2.1rem)`,
          });
        }
      }

      if (!isBrownfield) {
        // Undefined fallback-less CSS custom property check (prevents silent 0px padding/margin collapse)
        const missingVars: string[] = [];
        for (const um of styleContent.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g)) {
          const varName = um[1];
          const sep = um[2];
          if (varName && sep === ')' && !definedCssVars.has(varName) && !missingVars.includes(varName)) {
            missingVars.push(varName);
          }
        }
        if (missingVars.length > 0) {
          blockers.push({
            severity: 'blocker',
            category: 'code_quality',
            file: rel,
            rule: 'UNDEFINED_CSS_VARIABLE',
            detail: `使用了全仓未定义且无回退值的 CSS 变量 (${missingVars.slice(0, 5).join(', ')})，会导致卡片内边距或区块间距坍缩为 0px`,
          });
        }

        // Malformed fused HTML tags (<svgwidth=) and inline <script> syntax errors in .html
        if (ext === '.html') {
          const htmlIntegrity = inspectPrototypeStaticIntegrity(styleContent, ':root {}');
          for (const v of htmlIntegrity.violations) {
            if (v.startsWith('HTML 标签与属性缺少空格粘连')) {
              blockers.push({
                severity: 'blocker',
                category: 'code_quality',
                file: rel,
                rule: 'MALFORMED_HTML_TAG',
                detail: v,
              });
            } else if (v.startsWith('内联 <script> 存在 JavaScript 语法错误')) {
              blockers.push({
                severity: 'blocker',
                category: 'code_quality',
                file: rel,
                rule: 'INLINE_SCRIPT_SYNTAX_ERROR',
                detail: v,
              });
            }
          }
        }
      }
    }

    if (!['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go'].includes(ext)) continue;
    const isBuiltinReadonlyKit =
      rel === 'public/motion-kit.js' ||
      rel === 'public/ui-kit.js' ||
      rel === 'public/webgl-stage.js' ||
      rel === 'public/globe-3d.js';
    const isTestOrScript =
      rel.startsWith('tests/') ||
      rel.startsWith('test/') ||
      rel.startsWith('scripts/') ||
      rel.includes('.test.') ||
      rel.includes('.spec.');
    const content = fs.readFileSync(abs, 'utf8');
    const lineCount = content.split('\n').length;

    if (!isTestOrScript && !isUntouchedLegacy && !isBuiltinReadonlyKit) {
      if (lineCount > GOD_FILE_BLOCKER_LINES) {
        blockers.push({
          severity: 'blocker',
          category: 'code_quality',
          file: rel,
          rule: 'GOD_FILE_MONOLITH',
          detail: `严禁交付超过 ${GOD_FILE_BLOCKER_LINES} 行的庞大单文件（当前 ${lineCount} 行），必须按职责拆分为独立模块（领域逻辑 / 路由 / 缓存 / 状态机 / 公共组件）`,
        });
      } else if (lineCount > LARGE_FILE_WARNING_LINES) {
        warnings.push({
          severity: 'warning',
          category: 'code_quality',
          file: rel,
          rule: 'LARGE_MODULE',
          detail: `单文件共 ${lineCount} 行（>${LARGE_FILE_WARNING_LINES} 行），建议拆分为职责更单一的子模块`,
        });
      }

      for (const fn of findOversizedFunctions(content)) {
        warnings.push({
          severity: 'warning',
          category: 'code_quality',
          file: rel,
          rule: 'OVERSIZED_FUNCTION',
          detail: `函数 ${fn.name}() 长达 ${fn.lines} 行（>${OVERSIZED_FUNCTION_WARNING_LINES} 行），建议提炼高内聚的纯业务子函数`,
        });
      }

      if (lineCount > 140 && !hasAdequateIntentComments(content)) {
        warnings.push({
          severity: 'warning',
          category: 'code_quality',
          file: rel,
          rule: 'MISSING_INTENT_COMMENTS',
          detail: `核心模块（${lineCount} 行）缺少模块职责头或 JSDoc 契约注释，建议补充高价值意图说明以利后续重构迭代`,
        });
      }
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
