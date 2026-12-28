import fs from 'node:fs';
import path from 'node:path';
import { getWorkingDiff } from './git.js';
import { redactSecrets } from './security.js';

export type ReviewFindingSeverity = 'critical' | 'high' | 'medium';
export type ReviewFindingCategory = 'security' | 'idempotency' | 'race_condition' | 'edge_case' | 'logic';
export interface CodeReviewFinding { severity: ReviewFindingSeverity; category: ReviewFindingCategory; file: string; title: string; detail: string; }
export interface CodeReviewReport { generatedAt: string; reviewer: string; approved: boolean; summary: string; findings: CodeReviewFinding[]; aiParseFailed?: boolean; }

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline', 'tests']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go', '.rs', '.swift', '.kt', '.dart', '.java']);
const BUILTIN_KIT_SKIP = new Set(['public/motion-kit.js', 'public/motion-kit.css', 'public/ui-kit.js', 'public/ui-kit.css', 'public/webgl-stage.js', 'public/globe-3d.js']);

function getUnreferencedProtoScripts(ws: string): Set<string> {
  const skipped = new Set<string>(), idx = path.join(ws, 'public/index.html');
  if (!fs.existsSync(idx)) return skipped;
  try {
    const html = fs.readFileSync(idx, 'utf8');
    for (const n of ['prototype-runtime.js', 'prototype-module.js']) {
      if (fs.existsSync(path.join(ws, 'public', n)) && !html.includes(n)) skipped.add(`public/${n}`);
    }
  } catch { /* ignore */ }
  return skipped;
}

function walkCodeFiles(ws: string): string[] {
  if (!fs.existsSync(ws)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(e.name)) continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && CODE_EXTS.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  walk(ws);
  return out;
}

export function runDeterministicAdversarialAudit(workspacePath: string, options?: { changedFilesOnly?: string[] | null }): CodeReviewFinding[] {
  const findings: CodeReviewFinding[] = [];
  if (!fs.existsSync(workspacePath)) return findings;
  const skippedProto = getUnreferencedProtoScripts(workspacePath);
  const changed = options?.changedFilesOnly != null ? new Set(options.changedFilesOnly) : null;
  const push = (rel: string, f: CodeReviewFinding) => {
    findings.push(changed && !changed.has(rel) ? { ...f, severity: 'medium', detail: `[存量未改动文件 · 不阻断] ${f.detail}` } : f);
  };

  let allBackendCode = '';
  for (const abs of walkCodeFiles(workspacePath)) {
    const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    if (skippedProto.has(rel)) continue;
    const c = fs.readFileSync(abs, 'utf8'), touched = !changed || changed.has(rel);
    if (!rel.startsWith('public/') && !rel.startsWith('web/') && !rel.startsWith('frontend/')) {
      allBackendCode += `\n${c}`;
    }

    if (/\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER)\b/i.test(c)) {
      const staticSqlConsts = new Set<string>();
      for (const cm of c.matchAll(/\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:'([^'\\]|\\.)*'|"([^"\\]|\\.)*"|`(?:[^`\\$]|\\.|(\$(?!\{)))*`)\s*;/g)) {
        if (cm[1]) staticSqlConsts.add(cm[1]);
      }
      let hasDynamicSqlTpl = false;
      for (const qm of c.matchAll(/\b(?:prepare|exec|query)\s*\(\s*`((?:[^`\\]|\\.)*)`/g)) {
        const tplBody = qm[1] ?? '';
        const slots = [...tplBody.matchAll(/\$\{([^}]+)\}/g)].map((m) => (m[1] ?? '').trim());
        if (slots.length === 0) continue;
        if (!/\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|WHERE|FROM|SET|VALUES|ORDER\s+BY|LIMIT)\b/i.test(tplBody) && !slots.some((s) => staticSqlConsts.has(s))) {
          continue;
        }
        const allStaticConsts = slots.every((expr) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(expr) && staticSqlConsts.has(expr));
        if (!allStaticConsts) {
          hasDynamicSqlTpl = true;
          break;
        }
      }
      if (hasDynamicSqlTpl) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 SQL 模板字符串拼接风险', detail: 'db.prepare/exec/query 中存在 `${...}` 动态拼接，必须改用参数占位符 `?`。' });
      }
    }
    if (/\b(?:exec|execSync)\s*\(\s*`[^`]*\$\{[^}]+\}[^`]*`/.test(c)) {
      push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到命令注入风险（exec 模板拼接）', detail: 'exec/execSync 直接拼接变量存在命令注入风险，请改用 execFile/spawn 参数数组。' });
    }
    if (/\.(?:innerHTML|outerHTML)\s*=|dangerouslySetInnerHTML|v-html\s*=/.test(c)) {
      push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 DOM XSS 高危注入点', detail: '发现 innerHTML / outerHTML / dangerouslySetInnerHTML / v-html，请改用 textContent / replaceChildren。' });
    }
    if (/['"`]\s*DELETE\s+FROM\s+[a-zA-Z0-9_]+\s*;?\s*['"`]/i.test(c)) {
      push(rel, { severity: 'critical', category: 'logic', file: rel, title: '检测到无 WHERE 条件全表 DELETE 语句', detail: '业务代码中出现无条件 DELETE FROM，极易引发线上清库事故。' });
    }
    const ext = path.extname(rel).toLowerCase();
    if (ext === '.rs') {
      if (/format!\s*\([^)]*(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Rust SQL 字符串格式化拼接风险', detail: '禁止用 format! 拼接 SQL 查询，请改用 sqlx::query / bind 参数化绑定。' });
      }
      if (/Command::new\s*\(\s*"(?:sh|bash)"\s*\)[\s\S]{0,160}format!/.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Rust Shell 命令注入风险', detail: '禁止将 format! 拼入 sh/bash -c 执行，请直接传递参数数组给 Command::new().arg(...)。' });
      }
      if (/\bunsafe\s*\{/.test(c)) {
        push(rel, { severity: 'high', category: 'security', file: rel, title: '检测到 Rust unsafe 代码块', detail: '请确认 unsafe 内存安全不变式并附带 // SAFETY: 注释说明。' });
      }
    } else if (ext === '.go') {
      if (/fmt\.Sprintf\s*\([^)]*(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Go SQL 字符串拼接风险', detail: '禁止用 fmt.Sprintf 拼接 SQL 语句，请改用占位符（$1 / ?）参数化查询。' });
      }
      if (/exec\.Command\s*\(\s*"(?:sh|bash)"\s*,\s*"-c"/.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Go Shell 命令注入风险', detail: '禁止通过 sh/bash -c 调用外部命令，请直接传递程序与参数列表。' });
      }
    } else if (ext === '.py') {
      if (/(?:execute|executemany)\s*\(\s*(?:f['"][^'"]*(?:SELECT|INSERT|UPDATE|DELETE)\b|['"][^'"]*(?:SELECT|INSERT|UPDATE|DELETE)\b[^'"]*['"]\s*\.format\s*\()/i.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Python SQL 字符串插值拼接风险', detail: '请改用游标参数化绑定（如 execute(sql, params)），严禁 f-string 或 .format() 拼 SQL。' });
      }
      if (/subprocess\.[a-zA-Z_]+\([^)]*shell\s*=\s*True/.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Python subprocess shell=True 命令注入风险', detail: '请移除 shell=True 并使用参数列表调用子进程。' });
      }
      if (/\b(?:eval|exec|pickle\.loads)\s*\(/.test(c)) {
        push(rel, { severity: 'critical', category: 'security', file: rel, title: '检测到 Python 高危动态执行或反序列化调用', detail: '禁止使用 eval / exec / pickle.loads 处理不可信输入。' });
      }
    } else if (ext === '.swift' || ext === '.kt' || ext === '.dart') {
      const sensitiveKeyRe = /(?:token|secret|password|private[-_]?key|mnemonic)/i;
      for (const m of c.matchAll(/(?:UserDefaults(?:\.standard)?\.(?:set|setValue)|SharedPreferences[\s\S]{0,80}\.putString)\s*\(([^\n;]{0,180})/g)) {
        if (sensitiveKeyRe.test(m[1] ?? '')) {
          push(rel, { severity: 'high', category: 'security', file: rel, title: '检测到明文持久化存储敏感凭据', detail: '敏感密钥/Token 禁止存入 UserDefaults 或 SharedPreferences，请改用 iOS Keychain / Android Keystore / flutter_secure_storage。' });
          break;
        }
      }
    }
    if (!touched) continue;

    if (/\bfetch\s*\(/.test(c) && !c.includes('AbortSignal.timeout') && !c.includes('AbortController') && !rel.startsWith('scripts/')) {
      findings.push({ severity: 'medium', category: 'edge_case', file: rel, title: '外部 fetch 请求缺少超时控制', detail: '建议为 fetch 增加 AbortSignal.timeout(...)。' });
    }
    if (/\bconst\s+\w*cache\w*\s*=\s*new\s+Map\s*\(/i.test(c) && !c.includes('.delete(') && !c.includes('.clear(')) {
      findings.push({ severity: 'medium', category: 'logic', file: rel, title: '内存缓存 Map 缺少容量上限淘汰与写操作失效清理', detail: '无界 Map 缓存会导致内存泄漏，请改用 createBoundedCache。' });
    }
    if (/\b(?:for\s*\([^)]*\)\s*\{|\.map\s*\([^)]*=>\s*\{)[^}]{0,240}\bdb\.prepare\s*\(/s.test(c)) {
      findings.push({ severity: 'high', category: 'logic', file: rel, title: '循环体内直接编译执行 SQL（疑似 N+1 查询瓶颈）', detail: '建议循环外预编译 Statement + 事务批处理或单条 JOIN / WHERE IN。' });
    }
    if (/\.(?:map|filter|forEach)\s*\(\s*(?:async\s*)?(?:[A-Za-z0-9_$]+|\([^()]*\))\s*=>\s*\{?[^}]{0,220}\b[A-Za-z0-9_$]+\.(?:find|findIndex)\s*\(/s.test(c)) {
      findings.push({ severity: 'medium', category: 'logic', file: rel, title: '检测到疑似 O(N²) 嵌套数组线性扫描 (.map/.filter 内嵌 .find)', detail: '建议预先构建 Map / Set 索引实现 O(1) 查找。' });
    }
    if ((c.match(/\bdb\.prepare\s*\(\s*['"`]\s*(?:INSERT|UPDATE|DELETE)\b/gi)?.length ?? 0) >= 2 && !/\b(?:runInTransaction|SAVEPOINT|BEGIN\s+(?:IMMEDIATE|TRANSACTION)|\.transaction\s*\()/i.test(c)) {
      findings.push({ severity: 'medium', category: 'idempotency', file: rel, title: '多表/多步写操作缺少显式 ACID 事务包裹', detail: '同一模块存在多条写语句但未使用事务包裹。' });
    }
    if (/(?:sendJson|res\.json|res\.send|res\.end|c\.json)\s*\([^)\n]{0,180}\b(?:err|error|e)\.stack\b/.test(c)) {
      findings.push({ severity: 'high', category: 'security', file: rel, title: 'HTTP 响应直接透传内部异常堆栈 (err.stack)', detail: '禁止将内部错误堆栈或数据库原生报错透传给前端，请记录至服务端结构化日志并返回脱敏业务错误码。' });
    }
    for (const sm of c.matchAll(/\b(?:prepare|query|execute)\s*\(\s*['"`]\s*SELECT\s+(?!COUNT\s*\(|SUM\s*\(|AVG\s*\(|MIN\s*\(|MAX\s*\()[^'"`\n;]{1,140}\bFROM\s+[a-zA-Z0-9_"`]+(?:\s+ORDER\s+BY\s+[^'"`\n;]{1,80})?\s*;?\s*['"`]/gi)) {
      const sql = sm[0];
      if (!/\bWHERE\b/i.test(sql) && !/\bLIMIT\b/i.test(sql)) {
        findings.push({ severity: 'medium', category: 'logic', file: rel, title: '列表 SQL 查询缺少 LIMIT 分页上限', detail: '检测到无 WHERE 且无 LIMIT 的全表 SELECT 查询，请强制分页并限制单页最大条数以防大表 OOM。' });
        break;
      }
    }
    if (/\b(?:redis|redisClient|cacheClient)\s*\.\s*set\s*\(\s*[^,\n()]+\s*,\s*[^,\n()]+\s*\)/.test(c)) {
      findings.push({ severity: 'high', category: 'logic', file: rel, title: 'Redis set() 未配置过期时间 (EX/PX/TTL)', detail: '引入 Redis 写入缓存必须显式设置合理 TTL（如 EX/PX 参数或 setEx），防止内存无限膨胀打爆实例。' });
    }
    if (/\bsynchronize\s*:\s*true\b|\.sync\s*\(\s*\{[^}\n]{0,80}\b(?:force|alter)\s*:\s*true\b|prisma\s+db\s+push\s+--force-reset\b/i.test(c)) {
      findings.push({ severity: 'high', category: 'security', file: rel, title: '生产代码开启了高危 ORM 自动同步改表 (synchronize: true / sync force)', detail: '严禁在生产环境开启 ORM 自动改表，请关闭 synchronize 并改用版本化 SQL Migration 脚本配合破坏性审查。' });
    }
    if (/\bsetInterval\s*\(\s*(?:[A-Za-z_$][\w$.]*|(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*(?:\{[^{}]*\}|[^,()]+)|function\s*\([^()]*\)\s*\{[^{}]*\})\s*,\s*(?:[1-4]\d|[1-9])\s*\)/.test(c)) {
      findings.push({ severity: 'medium', category: 'logic', file: rel, title: '检测到使用高频 setInterval (<50ms) 驱动帧循环', detail: '动画必须改用 requestAnimationFrame 并配合 IntersectionObserver 离屏暂停。' });
    }
    if (/\.setPixelRatio\s*\(\s*window\.devicePixelRatio\s*\)/.test(c)) {
      findings.push({ severity: 'medium', category: 'logic', file: rel, title: 'WebGL / Three.js 渲染器未限制高分屏 devicePixelRatio 上限', detail: '请统一限制为 Math.min(window.devicePixelRatio || 1, 2)。' });
    }
  }

  for (const rel of ['docker-compose.yml', 'docker-compose.yaml']) {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs) || (changed && !changed.has(rel))) continue;
    const t = fs.readFileSync(abs, 'utf8');
    if (/['"]?(?:0\.0\.0\.0:)?(?:5432|3306|6379|5672|9092|27017):(?:5432|3306|6379|5672|9092|27017)['"]?/.test(t) && !/127\.0\.0\.1:(?:5432|3306|6379|5672|9092|27017):/.test(t)) {
      findings.push({ severity: 'high', category: 'security', file: rel, title: '数据库/Redis/MQ 中间件端口直接暴露于宿主机全网卡 (0.0.0.0)', detail: '请仅接入内部 bridge 网络或显式绑定 127.0.0.1:PORT:PORT。' });
    }
  }

  const pkgAbs = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgAbs) && (!changed || changed.has('package.json'))) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      const depr = ['moment', 'request', 'request-promise', 'node-uuid'].filter((d) => Object.hasOwn(all, d));
      if (depr.length) findings.push({ severity: 'medium', category: 'security', file: 'package.json', title: `检测到已弃用或高体积历史第三方依赖 (${depr.join(', ')})`, detail: '请替换为现代轻量安全替代方案或原生标准库。' });
      const wild = Object.entries(all).filter(([, v]) => v.trim() === '*' || v.trim() === 'latest').map(([k]) => k);
      if (wild.length) findings.push({ severity: 'high', category: 'security', file: 'package.json', title: `第三方依赖使用了不安全的通配符版本 (${wild.join(', ')})`, detail: '禁止使用 * 或 latest 浮动版本，请锁定明确的 SemVer 版本范围。' });
      const mqDeps = ['amqplib', 'kafkajs', 'bullmq', '@aws-sdk/client-sqs'].filter((d) => Object.hasOwn(pkg.dependencies ?? {}, d));
      if (mqDeps.length > 0 && !/\b(?:dlq|dead[-_]?letter|deadLetter|x-dead-letter|backoff|attempts|maxRetries)\b/i.test(allBackendCode)) {
        findings.push({ severity: 'high', category: 'idempotency', file: 'package.json', title: `引入消息队列 (${mqDeps.join(', ')}) 但缺少重试退避或死信队列 (DLQ) 处理`, detail: 'MQ 消费端必须具备天然幂等、重试退避 (backoff/attempts) 与死信队列 (DLQ) 兜底，严禁半吊子接入。' });
      }
    } catch { /* ignore */ }
  }
  return findings;
}

function buildCommittedSnapshot(ws: string, maxChars = 24_000): string {
  const skippedProto = getUnreferencedProtoScripts(ws);
  const isCriticalFile = (r: string) => /(?:^|\/)(?:auth|ledger|payment|wallet|trade|order|security|migration|main\.rs|main\.go|main\.py)/i.test(r);
  const isCoreEntry = (r: string) => /(?:^|\/)(?:server|service|api|domain|repository|store|routes|auth)\.(?:mjs|js|ts|go|rs|py)$/.test(r);
  const rank = (r: string) => (isCriticalFile(r) ? -2 : isCoreEntry(r) ? -1 : /^(?:src|backend|server|app|lib)\//.test(r) ? 0 : r.startsWith('migrations/') ? 1 : r === 'public/index.html' ? 2 : r.startsWith('public/') ? 3 : 4);
  const extras: { abs: string; rel: string }[] = [];
  for (const r of ['public/index.html', 'package.json']) if (fs.existsSync(path.join(ws, r))) extras.push({ abs: path.join(ws, r), rel: r });
  const migDir = path.join(ws, 'migrations');
  if (fs.existsSync(migDir)) for (const e of fs.readdirSync(migDir, { withFileTypes: true })) if (e.isFile() && e.name.endsWith('.sql')) extras.push({ abs: path.join(migDir, e.name), rel: `migrations/${e.name}` });

  const code = walkCodeFiles(ws)
    .map((abs) => ({ abs, rel: path.relative(ws, abs).replace(/\\/g, '/') }))
    .filter(({ rel }) => !rel.startsWith('tests/') && !/\.(?:test|spec)\./.test(rel) && !BUILTIN_KIT_SKIP.has(rel) && !skippedProto.has(rel))
    .sort((a, b) => rank(a.rel) - rank(b.rel) || a.rel.localeCompare(b.rel));

  const seen = new Set<string>(), blocks: string[] = [], omitted: string[] = [];
  let budget = maxChars;
  for (const { abs, rel } of [...extras, ...code]) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (budget <= 300) {
      omitted.push(rel);
      continue;
    }
    try {
      if (fs.statSync(abs).size > 96 * 1024) {
        omitted.push(`${rel} (>96KB)`);
        continue;
      }
      const raw = redactSecrets(fs.readFileSync(abs, 'utf8'));
      const block = `--- FILE: ${rel} ---\n${raw.length > 8000 ? `${raw.slice(0, 8000)}\n/* ...truncated... */` : raw}`;
      if (block.length > budget && blocks.length) {
        omitted.push(rel);
        continue;
      }
      blocks.push(block.slice(0, budget));
      budget -= block.length + 2;
    } catch { /* ignore */ }
  }
  if (omitted.length > 0) {
    blocks.push(`--- OMITTED FILES DUE TO BUDGET (${omitted.length}) ---\n${omitted.slice(0, 40).join('\n')}`);
  }
  return blocks.join('\n\n');
}

export function isBlockingReviewFinding(f: CodeReviewFinding): boolean {
  return f.severity === 'critical' || (f.severity === 'high' && f.category === 'security');
}

export function buildAdversarialReviewPrompt(workspacePath: string): string {
  const read = (rel: string, max: number) => (fs.existsSync(path.join(workspacePath, rel)) ? redactSecrets(fs.readFileSync(path.join(workspacePath, rel), 'utf8')).slice(0, max) : '');
  const prd = read('.pipeline/01-prd.md', 2500), spec = read('.pipeline/02-spec.md', 6000) || '(no spec file)';
  const designTokens = read('.pipeline/design-tokens.css', 2500);
  const tokensSection = designTokens
    ? `\n--- APPROVED DESIGN TOKENS (.pipeline/design-tokens.css — latest visual palette truth; supersedes any older color hexes in 02-spec.md) ---\n${designTokens}`
    : '';
  let staticStack = false;
  try {
    const s = JSON.parse(read('.pipeline/stack.json', 2000)) as { backendFramework?: string; backend?: string; databaseChoice?: string };
    staticStack = /static[-_ ]?mock|纯前端|无后端|无需后端|不要后端|mock\s*适配器|no[-_ ]?backend/i.test([s.backendFramework, s.backend, s.databaseChoice].filter(Boolean).join(' '));
  } catch { /* ignore */ }
  const isStatic = staticStack || /不要后端|无后端|无需后端|纯web|纯页面|纯前端|数据可以mock|mock数据|静态页|static\s*only|no\s*backend|ui\s*only/i.test(`${prd}\n${spec}`);
  const diff = redactSecrets(getWorkingDiff(workspacePath)).slice(0, 18_000);
  const payload = diff ? `\n--- WORKING DIFF ---\n${diff}` : `\n--- COMMITTED IMPLEMENTATION SNAPSHOT (clean working tree) ---\n${buildCommittedSnapshot(workspacePath, 40_000) || '(no implementation files found)'}`;

  const schema = 'Respond ONLY with valid JSON: { "approved": boolean, "summary": "string (简体中文)", "findings": [{ "severity": "critical"|"high"|"medium", "category": "security"|"idempotency"|"race_condition"|"edge_case"|"logic", "file": "path", "title": "string (简体中文)", "detail": "string (简体中文)" }] }. Write "summary", "title", and "detail" in concise Simplified Chinese.';
  const sandboxRule = 'FORGEFLOW OFFLINE SANDBOX RULE: Workspaces execute inside an offline zero-external-npm-install verification runtime (Node built-in http/sqlite + built-in TSX/WXML virtual device compiler). NEVER flag package.json for omitting external react/react-native/expo/taro npm dependencies, and NEVER flag process.env.EXPO_PUBLIC_API_URL ?? \'http://127.0.0.1:...\' local loopback defaults.';
  const approvalRule = 'APPROVAL & SEVERITY RULE: Reserve severity="critical" strictly for exploitable security flaws, money/ledger corruption, auth/IDOR bypass, deterministic runtime crashes, or broken spec contracts. You MUST set "approved": true whenever there are 0 "critical" findings and 0 "high" security findings (keep medium/non-security suggestions advisory).';
  return isStatic
    ? ['You are an independent, adversarial Senior Frontend & Security Code Reviewer auditing a STATIC / MOCK-DATA WEB SHOWCASE project (do NOT fail or demand SQLite tables/MQ/Idempotency-Key).',
      'P0 MANDATE: Performance and Security are #1 — flag DOM XSS, eval, secrets, CSP breaks, stuck opacity:0 reveals, broken mock state, O(N^2) loops, layout thrashing, or >550L God files.',
      sandboxRule, approvalRule,
      schema, `\n--- PRD EXCERPT (.pipeline/01-prd.md) ---\n${prd || '(none)'}`, `\n--- SPEC (.pipeline/02-spec.md) ---\n${spec}`, tokensSection, payload].filter(Boolean).join('\n')
    : ['You are an independent, adversarial Senior Principal Architecture, Security & Performance Code Reviewer.',
      'P0 MANDATE: Performance and Security are #1 — audit SQL/cmd injection, DOM XSS, IDOR, SSRF, O(N^2)/N+1 queries, ACID transactions, bounded LRU+TTL+Singleflight caching, timeouts/circuit breakers, modular >550L limits, and observability.',
      'BACKEND 5-REDLINE VETO: (1) Missing Day-1 basics (IDOR/auth bypass, external calls without timeout, N+1 queries, unbounded list queries, err.stack leaks, non-transactional/non-idempotent core writes); (2) Over-engineering (Kafka/MQ/ES/sharding without scale trigger); (3) Half-baked middleware (Redis without TTL, MQ without idempotency/DLQ); (4) Unobservable code (swallowed errors, missing request_id/structured error logs); (5) Non-evolvable single-node in-memory state (in-memory sessions/primary records blocking horizontal scaling).',
      sandboxRule, approvalRule,
      schema, `\n--- SPEC (.pipeline/02-spec.md) ---\n${spec}`, tokensSection, payload].filter(Boolean).join('\n');
}

export function parseAdversarialReviewJson(raw: string): { approved: boolean; summary: string; findings: CodeReviewFinding[] } | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let parsed: { approved?: boolean; summary?: string; findings?: Partial<CodeReviewFinding>[] } | null = null;
  try { parsed = JSON.parse(cleaned); } catch {
    const s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}');
    if (s >= 0 && e > s) try { parsed = JSON.parse(cleaned.slice(s, e + 1)); } catch { return null; }
  }
  if (!parsed || !Array.isArray(parsed.findings)) return null;
  const sevs = new Set<ReviewFindingSeverity>(['critical', 'high', 'medium']);
  const cats = new Set<ReviewFindingCategory>(['security', 'idempotency', 'race_condition', 'edge_case', 'logic']);
  const findings: CodeReviewFinding[] = parsed.findings
    .filter((f) => typeof f?.title === 'string' && typeof f?.detail === 'string')
    .map((f) => ({
      severity: sevs.has(f.severity as ReviewFindingSeverity) ? (f.severity as ReviewFindingSeverity) : 'medium',
      category: cats.has(f.category as ReviewFindingCategory) ? (f.category as ReviewFindingCategory) : 'logic',
      file: String(f.file ?? 'workspace'), title: String(f.title), detail: String(f.detail),
    }));
  return { approved: parsed.approved !== false && !findings.some((f) => f.severity === 'critical'), summary: String(parsed.summary ?? ''), findings };
}

export function buildCodeReviewReport(params: { workspacePath: string; reviewerName: string; aiReviewRaw?: string | null; changedFilesOnly?: string[] | null }): CodeReviewReport {
  const det = runDeterministicAdversarialAudit(params.workspacePath, { changedFilesOnly: params.changedFilesOnly });
  const hasAiOutput = typeof params.aiReviewRaw === 'string' && params.aiReviewRaw.trim().length > 0;
  const ai = hasAiOutput ? parseAdversarialReviewJson(params.aiReviewRaw!) : null;
  const aiParseFailed = hasAiOutput && ai === null;
  const findings: CodeReviewFinding[] = [...det, ...(ai?.findings ?? [])];
  if (aiParseFailed) {
    findings.push({
      severity: 'high',
      category: 'security',
      file: '.pipeline/code-review.json',
      title: '独立对抗式 AI 代码审查输出非合法 JSON（解析失败）',
      detail: 'AI 审查器未能输出可解析的结构化 JSON 审查报告，已阻断静默放行，请重试或人工复核。',
    });
  }
  const blockingFindings = findings.filter(isBlockingReviewFinding);
  const blockingCount = blockingFindings.length;
  const approved = blockingCount === 0;
  const blockingDigest = blockingFindings
    .slice(0, 3)
    .map((f) => `[${f.category}] ${f.file}: ${f.title}`)
    .join('；');
  const summary = aiParseFailed
    ? '独立对抗式 AI 代码审查输出解析失败，已阻断静默放行'
    : approved
      ? (ai && ai.approved === false
        ? `独立对抗式代码审查放行（0 项阻断级安全/崩溃高危问题，保留 ${findings.length} 项非阻断优化建议）`
        : ai?.summary || `独立对抗式代码审查通过（0 项阻断级问题，${findings.length} 项提示建议）`)
      : (ai && ai.approved === false && ai.summary
        ? ai.summary
        : `独立对抗式代码审查拦截 ${blockingCount} 项高危问题：${blockingDigest}`);
  return {
    generatedAt: new Date().toISOString(),
    reviewer: params.reviewerName,
    approved,
    summary,
    findings,
    aiParseFailed,
  };
}
