import fs from 'node:fs';
import path from 'node:path';
import { getWorkingDiff } from './git.js';
import { redactSecrets } from './security.js';

export type ReviewFindingSeverity = 'critical' | 'high' | 'medium';
export type ReviewFindingCategory =
  | 'security'
  | 'idempotency'
  | 'race_condition'
  | 'edge_case'
  | 'logic';

export interface CodeReviewFinding {
  severity: ReviewFindingSeverity;
  category: ReviewFindingCategory;
  file: string;
  title: string;
  detail: string;
}

export interface CodeReviewReport {
  generatedAt: string;
  reviewer: string;
  approved: boolean;
  summary: string;
  findings: CodeReviewFinding[];
}

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline', 'tests']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go']);

/**
 * Deterministic adversarial static audit targeting deep production logic & security bugs
 * that conventional smoke/unit tests frequently miss (SQL interpolation, shell injection,
 * DOM XSS sinks, unbounded deletes).
 */
export function runDeterministicAdversarialAudit(
  workspacePath: string,
  options?: { changedFilesOnly?: string[] | null }
): CodeReviewFinding[] {
  const findings: CodeReviewFinding[] = [];
  if (!fs.existsSync(workspacePath)) return findings;
  const changedSet =
    options?.changedFilesOnly !== undefined && options?.changedFilesOnly !== null
      ? new Set(options.changedFilesOnly)
      : null;

  const pushFinding = (rel: string, finding: CodeReviewFinding) => {
    const isUntouchedLegacy = changedSet !== null && !changedSet.has(rel);
    if (isUntouchedLegacy) {
      findings.push({
        ...finding,
        severity: 'medium',
        detail: `[存量未改动文件 · 不阻断] ${finding.detail}`,
      });
    } else {
      findings.push(finding);
    }
  };

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!entry.isFile() || !CODE_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      const rel = path.relative(workspacePath, abs);
      const content = fs.readFileSync(abs, 'utf8');

      // 1. SQL template interpolation inside db.exec / db.prepare / query
      if (
        /\b(?:prepare|exec|query)\s*\(\s*`[^`]*\$\{[^}]+\}[^`]*`/.test(content) &&
        /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER)\b/i.test(content)
      ) {
        pushFinding(rel, {
          severity: 'critical',
          category: 'security',
          file: rel,
          title: '检测到 SQL 模板字符串拼接风险',
          detail: 'db.prepare/exec/query 中存在 `${...}` 动态拼接，可能导致 SQL 注入，必须改用参数占位符 `?`。',
        });
      }

      // 2. Shell command string interpolation via exec / execSync
      if (/\b(?:exec|execSync)\s*\(\s*`[^`]*\$\{[^}]+\}[^`]*`/.test(content)) {
        pushFinding(rel, {
          severity: 'critical',
          category: 'security',
          file: rel,
          title: '检测到命令注入风险（exec 模板拼接）',
          detail: 'exec/execSync 中直接拼接变量存在 OS 命令注入风险，请改用 execFile/spawn 参数数组。',
        });
      }

      // 3. Dangerous DOM XSS sinks
      if (/\.(?:innerHTML|outerHTML)\s*=|dangerouslySetInnerHTML|v-html\s*=/.test(content)) {
        pushFinding(rel, {
          severity: 'critical',
          category: 'security',
          file: rel,
          title: '检测到 DOM XSS 高危注入点',
          detail: '发现 innerHTML / outerHTML / dangerouslySetInnerHTML / v-html，请改用 textContent / replaceChildren 或 AST 渲染。',
        });
      }

      // 4. Unbounded DELETE without WHERE inside runtime SQL
      if (/['"`]\s*DELETE\s+FROM\s+[a-zA-Z0-9_]+\s*;?\s*['"`]/i.test(content)) {
        pushFinding(rel, {
          severity: 'critical',
          category: 'logic',
          file: rel,
          title: '检测到无 WHERE 条件全表 DELETE 语句',
          detail: '业务代码中出现无条件 DELETE FROM，极易引发线上清库事故。',
        });
      }

      // 5. Missing timeout on external fetch in backend services (advisory)
      if (
        (changedSet === null || changedSet.has(rel)) &&
        /\bfetch\s*\(/.test(content) &&
        !content.includes('AbortSignal.timeout') &&
        !content.includes('AbortController') &&
        !rel.startsWith('scripts/')
      ) {
        findings.push({
          severity: 'medium',
          category: 'edge_case',
          file: rel,
          title: '外部 fetch 请求缺少超时控制',
          detail: '建议为 fetch 增加 AbortSignal.timeout(...)，防止下游挂起拖死当前进程。',
        });
      }
    }
  };
  walk(workspacePath);

  return findings;
}

/**
 * Builds an isolated, read-only adversarial code-review prompt containing ONLY
 * the spec contract and the code diff (zero shared reasoning bias with the coder).
 */
export function buildAdversarialReviewPrompt(workspacePath: string): string {
  const specPath = path.join(workspacePath, '.pipeline/02-spec.md');
  const spec = fs.existsSync(specPath)
    ? redactSecrets(fs.readFileSync(specPath, 'utf8')).slice(0, 6000)
    : '(no spec file)';
  const diff = redactSecrets(getWorkingDiff(workspacePath)).slice(0, 14_000);

  return [
    'You are an independent, adversarial Senior Security & Reliability Code Reviewer.',
    'You did NOT write this code. Your sole job is to find production bugs, security holes (IDOR, injection, XSS), missing idempotency locks, race conditions, and edge-case crashes.',
    'Respond ONLY with valid JSON: { "approved": boolean, "summary": "string", "findings": [{ "severity": "critical"|"high"|"medium", "category": "security"|"idempotency"|"race_condition"|"edge_case"|"logic", "file": "path", "title": "string", "detail": "string" }] }.',
    'Mark approved=false ONLY if there is at least one concrete critical issue.',
    `\n--- SPEC (.pipeline/02-spec.md) ---\n${spec}`,
    `\n--- WORKING DIFF ---\n${diff || '(clean working tree — review workspace files directly)'}`,
  ].join('\n');
}

export function parseAdversarialReviewJson(raw: string): {
  approved: boolean;
  summary: string;
  findings: CodeReviewFinding[];
} | null {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  type RawReviewPayload = {
    approved?: boolean;
    summary?: string;
    findings?: Partial<CodeReviewFinding>[];
  };
  let parsed: RawReviewPayload | null = null;
  try {
    parsed = JSON.parse(cleaned) as RawReviewPayload;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1)) as RawReviewPayload;
      } catch {
        return null;
      }
    }
  }
  if (!parsed || !Array.isArray(parsed.findings)) return null;

  const validSev = new Set<ReviewFindingSeverity>(['critical', 'high', 'medium']);
  const validCat = new Set<ReviewFindingCategory>([
    'security',
    'idempotency',
    'race_condition',
    'edge_case',
    'logic',
  ]);
  const findings: CodeReviewFinding[] = parsed.findings
    .filter((f) => Boolean(f && typeof f.title === 'string' && typeof f.detail === 'string'))
    .map((f) => ({
      severity: validSev.has(f.severity as ReviewFindingSeverity)
        ? (f.severity as ReviewFindingSeverity)
        : 'medium',
      category: validCat.has(f.category as ReviewFindingCategory)
        ? (f.category as ReviewFindingCategory)
        : 'logic',
      file: String(f.file ?? 'workspace'),
      title: String(f.title),
      detail: String(f.detail),
    }));

  return {
    approved: parsed.approved !== false && !findings.some((f) => f.severity === 'critical'),
    summary: String(parsed.summary ?? ''),
    findings,
  };
}

export function buildCodeReviewReport(params: {
  workspacePath: string;
  reviewerName: string;
  aiReviewRaw?: string | null;
  changedFilesOnly?: string[] | null;
}): CodeReviewReport {
  const deterministic = runDeterministicAdversarialAudit(params.workspacePath, {
    changedFilesOnly: params.changedFilesOnly,
  });
  const aiParsed = params.aiReviewRaw ? parseAdversarialReviewJson(params.aiReviewRaw) : null;
  const findings = [...deterministic, ...(aiParsed?.findings ?? [])];
  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const approved = criticalCount === 0 && (aiParsed ? aiParsed.approved : true);

  return {
    generatedAt: new Date().toISOString(),
    reviewer: params.reviewerName,
    approved,
    summary:
      aiParsed?.summary ||
      (approved
        ? `独立对抗式代码审查通过（0 项 Critical 阻断问题，${findings.length} 项提示建议）`
        : `独立对抗式代码审查拦截到 ${criticalCount} 项 Critical 高危问题，需回流修复`),
    findings,
  };
}
