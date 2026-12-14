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
 * Returns promoted S2 prototype scripts (`public/prototype-runtime.js`, `public/prototype-module.js`)
 * that are NO LONGER referenced by `public/index.html` (superseded by S4 modular `public/app.js`)
 * so static security audits never fail on dead unreferenced prototype leftovers.
 */
function getUnreferencedPrototypeScripts(workspacePath: string): Set<string> {
  const skipped = new Set<string>();
  const indexPath = path.join(workspacePath, 'public/index.html');
  if (!fs.existsSync(indexPath)) return skipped;
  try {
    const html = fs.readFileSync(indexPath, 'utf8');
    for (const name of ['prototype-runtime.js', 'prototype-module.js']) {
      const rel = `public/${name}`;
      if (fs.existsSync(path.join(workspacePath, rel)) && !html.includes(name)) {
        skipped.add(rel);
      }
    }
  } catch {
    // ignore unreadable index.html
  }
  return skipped;
}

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
  const unreferencedProtoScripts = getUnreferencedPrototypeScripts(workspacePath);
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
      const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
      if (unreferencedProtoScripts.has(rel)) continue;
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

      // 6. Unbounded in-memory cache Map without eviction or write invalidation
      if (
        (changedSet === null || changedSet.has(rel)) &&
        /\bconst\s+\w*cache\w*\s*=\s*new\s+Map\s*\(/i.test(content) &&
        !content.includes('.delete(') &&
        !content.includes('.clear(')
      ) {
        findings.push({
          severity: 'medium',
          category: 'logic',
          file: rel,
          title: '内存缓存 Map 缺少容量上限淘汰与写操作失效清理',
          detail: '无界 Map 缓存会导致长期运行内存泄漏且写后读到脏数据，请改用 createBoundedCache 并在写接口调用 invalidateByPrefix。',
        });
      }

      // 7. Potential N+1 synchronous SQLite query inside loop body
      if (
        (changedSet === null || changedSet.has(rel)) &&
        /\b(?:for\s*\([^)]*\)\s*\{|\.map\s*\([^)]*=>\s*\{)[^}]{0,240}\bdb\.prepare\s*\(/s.test(content)
      ) {
        findings.push({
          severity: 'high',
          category: 'logic',
          file: rel,
          title: '循环体内直接编译执行 SQL（疑似 N+1 查询瓶颈）',
          detail: '在循环中重复执行 db.prepare(...) 会显著放大延迟，建议循环外预编译 Statement + 事务批处理，或改用单条 JOIN / WHERE IN 查询。',
        });
      }

      // 8. Algorithmic O(N^2) nested linear array lookup (.find / .findIndex inside .map / .filter / .forEach)
      if (
        (changedSet === null || changedSet.has(rel)) &&
        /\.(?:map|filter|forEach)\s*\(\s*(?:async\s*)?(?:[A-Za-z0-9_$]+|\([^()]*\))\s*=>\s*\{?[^}]{0,220}\b[A-Za-z0-9_$]+\.(?:find|findIndex)\s*\(/s.test(
          content
        )
      ) {
        findings.push({
          severity: 'medium',
          category: 'logic',
          file: rel,
          title: '检测到疑似 O(N²) 嵌套数组线性扫描 (.map/.filter 内嵌 .find)',
          detail: '数据量增长时易引发 CPU 尖峰与事件循环阻塞，建议预先构建 Map / Set 索引以实现 O(1) 复杂度查找。',
        });
      }

      // 9. Multiple sequential SQL mutations without an explicit ACID transaction wrapper
      if (changedSet === null || changedSet.has(rel)) {
        const writeMatches = content.match(
          /\bdb\.prepare\s*\(\s*['"`]\s*(?:INSERT|UPDATE|DELETE)\b/gi
        );
        const hasTxBoundary =
          /\b(?:runInTransaction|SAVEPOINT|BEGIN\s+(?:IMMEDIATE|TRANSACTION)|\.transaction\s*\()/i.test(
            content
          );
        if ((writeMatches?.length ?? 0) >= 2 && !hasTxBoundary) {
          findings.push({
            severity: 'medium',
            category: 'idempotency',
            file: rel,
            title: '多表/多步写操作缺少显式 ACID 事务包裹',
            detail: '同一模块存在多条 INSERT/UPDATE/DELETE 语句但未使用 runInTransaction / BEGIN 事务，中途失败可能导致数据与缓存不一致。',
          });
        }
      }

      // 10. Animation & UI Frame-Budget Killers: high-frequency setInterval (<50ms) or uncapped WebGL Retina DPR
      if (changedSet === null || changedSet.has(rel)) {
        if (
          /\bsetInterval\s*\(\s*(?:[A-Za-z_$][\w$.]*|(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*(?:\{[^{}]*\}|[^,()]+)|function\s*\([^()]*\)\s*\{[^{}]*\})\s*,\s*(?:[1-4]\d|[1-9])\s*\)/.test(
            content
          )
        ) {
          findings.push({
            severity: 'medium',
            category: 'logic',
            file: rel,
            title: '检测到使用高频 setInterval (<50ms) 驱动帧循环',
            detail: '高频 setInterval 无法对齐屏幕垂直同步且在后台标签页持续耗电掉帧，动画必须改用 requestAnimationFrame 或 Web Animations API 并配合 IntersectionObserver 离屏暂停。',
          });
        }
        if (/\.setPixelRatio\s*\(\s*window\.devicePixelRatio\s*\)/.test(content)) {
          findings.push({
            severity: 'medium',
            category: 'logic',
            file: rel,
            title: 'WebGL / Three.js 渲染器未限制高分屏 devicePixelRatio 上限',
            detail: '在 3x/4x Retina 屏幕上裸设 window.devicePixelRatio 会放大 9~16 倍片元着色负载导致严重发热掉帧，请统一限制为 Math.min(window.devicePixelRatio || 1, 2)。',
          });
        }
      }
    }
  };
  walk(workspacePath);

  // 10. Middleware public network exposure check on docker-compose.yml (DB / Redis / MQ ports)
  for (const composeRel of ['docker-compose.yml', 'docker-compose.yaml']) {
    const composeAbs = path.join(workspacePath, composeRel);
    if (!fs.existsSync(composeAbs)) continue;
    if (changedSet !== null && !changedSet.has(composeRel)) continue;
    const composeText = fs.readFileSync(composeAbs, 'utf8');
    if (
      /['"]?(?:0\.0\.0\.0:)?(?:5432|3306|6379|5672|9092|27017):(?:5432|3306|6379|5672|9092|27017)['"]?/.test(
        composeText
      ) &&
      !/127\.0\.0\.1:(?:5432|3306|6379|5672|9092|27017):/.test(composeText)
    ) {
      findings.push({
        severity: 'high',
        category: 'security',
        file: composeRel,
        title: '数据库/Redis/MQ 中间件端口直接暴露于宿主机全网卡 (0.0.0.0)',
        detail: '存储与消息中间件严禁裸露在公网接口，请仅接入内部 bridge 网络或显式绑定 127.0.0.1:PORT:PORT。',
      });
    }
  }

  // 11. Third-party dependency supply-chain, bloat & wildcard pin governance on package.json
  const pkgAbs = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgAbs) && (changedSet === null || changedSet.has('package.json'))) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      const deprecatedHeavy = ['moment', 'request', 'request-promise', 'node-uuid'];
      const hitDeprecated = deprecatedHeavy.filter((d) => Object.hasOwn(allDeps, d));
      if (hitDeprecated.length > 0) {
        findings.push({
          severity: 'medium',
          category: 'security',
          file: 'package.json',
          title: `检测到已弃用或高体积历史第三方依赖 (${hitDeprecated.join(', ')})`,
          detail: '请替换为现代轻量安全替代方案或原生标准库（例如使用 Intl/date-fns 替代 moment，原生 fetch 替代 request，crypto.randomUUID 替代 node-uuid）。',
        });
      }
      const wildcardDeps = Object.entries(allDeps)
        .filter(([, ver]) => ver.trim() === '*' || ver.trim() === 'latest')
        .map(([name]) => name);
      if (wildcardDeps.length > 0) {
        findings.push({
          severity: 'high',
          category: 'security',
          file: 'package.json',
          title: `第三方依赖使用了不安全的通配符版本 (${wildcardDeps.join(', ')})`,
          detail: '禁止使用 * 或 latest 浮动版本以防供应链投毒与破坏性升级，请锁定明确的 SemVer 版本范围。',
        });
      }
    } catch {
      // ignore malformed package.json here (caught by build/typecheck gates)
    }
  }

  return findings;
}

const BUILTIN_KIT_REVIEW_SKIP = new Set([
  'public/motion-kit.js',
  'public/motion-kit.css',
  'public/ui-kit.js',
  'public/ui-kit.css',
  'public/webgl-stage.js',
  'public/globe-3d.js',
]);

function buildCommittedImplementationSnapshot(workspacePath: string, maxChars = 24_000): string {
  if (!fs.existsSync(workspacePath)) return '';
  const discovered: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name).toLowerCase())) {
        discovered.push(abs);
      }
    }
  };
  walk(workspacePath);

  const unreferencedProtoScripts = getUnreferencedPrototypeScripts(workspacePath);
  const allFiles = discovered
    .map((abs) => ({
      abs,
      rel: path.relative(workspacePath, abs).replace(/\\/g, '/'),
    }))
    .filter(
      ({ rel }) =>
        !rel.startsWith('tests/') &&
        !rel.includes('.test.') &&
        !rel.includes('.spec.') &&
        !BUILTIN_KIT_REVIEW_SKIP.has(rel) &&
        !unreferencedProtoScripts.has(rel)
    )
    .sort((a, b) => {
      const rank = (r: string) =>
        /^(?:src|backend|server|app|lib)\//.test(r)
          ? 0
          : r.startsWith('migrations/')
            ? 1
            : r === 'public/index.html'
              ? 2
              : r.startsWith('public/')
                ? 3
                : 4;
      return rank(a.rel) - rank(b.rel) || a.rel.localeCompare(b.rel);
    });

  // Also include public/index.html and migrations/*.sql if present (since collectCodeFiles only picks code extensions)
  const extraCandidates: { abs: string; rel: string }[] = [];
  const indexHtml = path.join(workspacePath, 'public/index.html');
  if (fs.existsSync(indexHtml)) {
    extraCandidates.push({ abs: indexHtml, rel: 'public/index.html' });
  }
  const migDir = path.join(workspacePath, 'migrations');
  if (fs.existsSync(migDir)) {
    for (const entry of fs.readdirSync(migDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.sql')) {
        extraCandidates.push({
          abs: path.join(migDir, entry.name),
          rel: `migrations/${entry.name}`,
        });
      }
    }
  }
  const pkgJson = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgJson)) {
    extraCandidates.push({ abs: pkgJson, rel: 'package.json' });
  }

  const seen = new Set<string>();
  const ordered = [...extraCandidates, ...allFiles].filter((item) => {
    if (seen.has(item.rel)) return false;
    seen.add(item.rel);
    return true;
  });

  const blocks: string[] = [];
  let budget = maxChars;
  for (const { abs, rel } of ordered) {
    if (budget <= 300) break;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 96 * 1024) continue;
      const raw = redactSecrets(fs.readFileSync(abs, 'utf8'));
      const clipped = raw.length > 8000 ? `${raw.slice(0, 8000)}\n/* ...truncated... */` : raw;
      const block = `--- FILE: ${rel} ---\n${clipped}`;
      if (block.length > budget && blocks.length > 0) continue;
      blocks.push(block.slice(0, budget));
      budget -= block.length + 2;
    } catch {
      // Ignore unreadable file
    }
  }
  return blocks.join('\n\n');
}

/**
 * Builds an isolated, read-only adversarial code-review prompt containing ONLY
 * the spec contract and the implementation diff / committed source snapshot
 * (zero shared reasoning bias with the coder).
 */
export function buildAdversarialReviewPrompt(workspacePath: string): string {
  const prdPath = path.join(workspacePath, '.pipeline/01-prd.md');
  const prdText = fs.existsSync(prdPath)
    ? redactSecrets(fs.readFileSync(prdPath, 'utf8')).slice(0, 2500)
    : '';
  const specPath = path.join(workspacePath, '.pipeline/02-spec.md');
  const spec = fs.existsSync(specPath)
    ? redactSecrets(fs.readFileSync(specPath, 'utf8')).slice(0, 6000)
    : '(no spec file)';
  const stackPath = path.join(workspacePath, '.pipeline/stack.json');
  let stackStaticMock = false;
  if (fs.existsSync(stackPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stackPath, 'utf8')) as {
        backendFramework?: string;
        backend?: string;
        databaseChoice?: string;
      };
      const stackHint = [parsed.backendFramework, parsed.backend, parsed.databaseChoice]
        .filter(Boolean)
        .join(' ');
      stackStaticMock = /static[-_ ]?mock|纯前端|无后端|无需后端|不要后端|mock\s*适配器|no[-_ ]?backend/i.test(
        stackHint
      );
    } catch {
      // ignore malformed stack.json
    }
  }
  const isStaticMockShowcase =
    stackStaticMock ||
    /不要后端|无后端|无需后端|纯web|纯页面|纯前端|数据可以mock|mock数据|静态页|static\s*only|no\s*backend|ui\s*only/i.test(
      `${prdText}\n${spec}`
    );
  const workingDiff = redactSecrets(getWorkingDiff(workspacePath)).slice(0, 18_000);
  const committedSnapshot = workingDiff
    ? ''
    : buildCommittedImplementationSnapshot(workspacePath, 24_000);
  const codePayload = workingDiff
    ? `\n--- WORKING DIFF ---\n${workingDiff}`
    : `\n--- COMMITTED IMPLEMENTATION SNAPSHOT (clean working tree) ---\n${committedSnapshot || '(no implementation files found)'}`;

  if (isStaticMockShowcase) {
    return [
      'You are an independent, adversarial Senior Frontend & Security Code Reviewer auditing a STATIC / MOCK-DATA WEB SHOWCASE project (no backend DB/MQ required by user PRD).',
      'P0 FIRST-PRIORITY MANDATE: Performance and Security are the #1 non-negotiable priority — any concrete security flaw (XSS/eval/secrets/CSP break) or severe performance defect (layout thrashing, runaway timers/GPU leaks, O(N^2) jank) MUST be flagged as critical and block approval.',
      'Audit the implementation across these relevant dimensions (do NOT fail or demand SQLite tables, Outbox/MQ, or backend Idempotency-Key pipelines when the PRD specifies a static/mock frontend):',
      '1. Frontend Security & CSP Safety: DOM XSS (unsafe innerHTML with unescaped input), eval/new Function, hardcoded secrets, and CSP compliance.',
      '2. Design Prototype Fidelity & UI Completeness: verify the page preserves the approved design layout/sections/controls cleanly and has no broken reveal rules (`[data-ff-reveal]` permanently stuck at `opacity: 0`).',
      '3. Interactive State & Mock Data Integrity: verify timers/intervals, drawers, filters, forms, and mock mutations actually update visible UI state without uncaught exceptions or memory leaks.',
      '4. 120fps Performance & Modularity: flag O(N^2) hot loops, layout thrashing inside RAF/pointermove, or monolithic >550-line God files.',
      'Respond ONLY with valid JSON: { "approved": boolean, "summary": "string", "findings": [{ "severity": "critical"|"high"|"medium", "category": "security"|"idempotency"|"race_condition"|"edge_case"|"logic", "file": "path", "title": "string", "detail": "string" }] }.',
      'Mark approved=false ONLY if there is at least one concrete critical issue in the frontend/static app.',
      `\n--- PRD EXCERPT (.pipeline/01-prd.md) ---\n${prdText || '(none)'}`,
      `\n--- SPEC (.pipeline/02-spec.md) ---\n${spec}`,
      codePayload,
    ].join('\n');
  }

  return [
    'You are an independent, adversarial Senior Principal Architecture, Distributed Systems, Security & Performance Code Reviewer.',
    'P0 FIRST-PRIORITY MANDATE: Performance and Security are ALWAYS the #1 non-negotiable priority of every generated project — any concrete security vulnerability or severe performance bottleneck MUST be flagged as critical and block approval.',
    'You did NOT write this code. Audit the implementation across eight production engineering dimensions:',
    '1. Security & Middleware Hardening: SQL/command injection, DOM XSS (innerHTML/v-html), IDOR, SSRF, rate-limiting, payload bounds, and internal-only network isolation/auth for DB/Redis/MQ.',
    '2. Optimal Algorithms & Complexity: flag O(N^2) nested linear lookups (use Map/Set O(1)), N+1 SQL in loops, deep OFFSET pagination (prefer cursor/keyset), and unbounded memory buffering.',
    '3. Pragmatic Third-Party Dependencies: verify mature vetted libraries are used cleanly via adapter interfaces where appropriate, while flagging deprecated, bloated, vulnerable, or wildcard-pinned packages.',
    '4. Modular Ports & Adapters Extensibility: flag monolithic God files (>550 lines critical/high) or tight coupling that prevents swapping DB/Redis/MQ/UI implementations cleanly.',
    '5. Data Consistency & Idempotency: verify multi-step DB writes use ACID transactions (runInTransaction), mutations honor Idempotency-Key / optimistic concurrency, and DB + Cache/MQ updates avoid dual-write anomalies (Transactional Outbox / write-through invalidation).',
    '6. Caching Discipline (DB + Redis/Memory): verify bounded LRU + randomized TTL jitter (anti-avalanche) + Singleflight coalescing (anti-stampede) + negative caching (anti-penetration) + mandatory write invalidation.',
    '7. High Availability, Fault Tolerance & MQ Reliability: verify circuit breakers, timeouts, consumer idempotency, retry backoff + Dead-Letter Queue (DLQ), and SIGTERM graceful shutdown.',
    '8. Full-Stack Observability & Frontend FSM: verify X-Request-Id tracing, secret-redacted structured logs, deep /api/health checks, explicit UI state machines, and reusable accessible components.',
    'Respond ONLY with valid JSON: { "approved": boolean, "summary": "string", "findings": [{ "severity": "critical"|"high"|"medium", "category": "security"|"idempotency"|"race_condition"|"edge_case"|"logic", "file": "path", "title": "string", "detail": "string" }] }.',
    'Mark approved=false ONLY if there is at least one concrete critical issue.',
    `\n--- SPEC (.pipeline/02-spec.md) ---\n${spec}`,
    codePayload,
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
