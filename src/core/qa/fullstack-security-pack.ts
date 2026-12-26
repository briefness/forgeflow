import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import type { BootedTargetApp, VerificationCheckItem } from '../runtime-verifier.js';
import type { TargetType } from '../types.js';
import { runAntiReverseAndTamperPack } from './anti-tamper-pack.js';
import { runAstSecurityAudit, runSupplyChainScaAudit } from './ast-and-sca-audit.js';
import { runDataTierSecurityPack } from './data-tier-security-pack.js';
import { collectWorkspaceSqlText } from './sql-discovery.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'data', '.pipeline', 'tests', 'test', '__tests__', 'coverage']);
const FE_EXTS = new Set(['.html', '.vue', '.tsx', '.jsx', '.js', '.mjs', '.cjs', '.ts']);
const BE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py', '.go']);
const SENSITIVE_KEY_RE = /^(?:password_?hash|private_?key|mnemonic|seed_?phrase|pay_?password|cvv|cvc)$/i;
const STACK_LEAK_RE = /(?:\bat\s+[\w$.<>]+\s+\((?:\/|[A-Za-z]:\\|file:\/\/|node:internal)[^)]+:\d+:\d+\)|Traceback \(most recent call last\):)/;
const WEAK_RAND_CRED_RE = /\b(?:token|secret|otp|nonce|session(?:_?id)?|api_?key|tx_?id|order_?id|idempotency|salt|signature|auth_?code)\b[^\n;]{0,60}Math\.random\s*\(|Math\.random\s*\(\)[^\n;]{0,40}\b(?:token|secret|otp|nonce|session|api_?key|tx_?id|order_?id|salt)\b/i;

function walkFiles(root: string, exts: Set<string>, extraSkip = new Set<string>()): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name) || extraSkip.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  visit(root);
  return out;
}

const readSafe = (abs: string) => { try { return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''; } catch { return ''; } };
const relPath = (ws: string, abs: string) => path.relative(ws, abs).replace(/\\/g, '/');

const mkCheck = async (
  id: string, title: string,
  fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }
): Promise<VerificationCheckItem> => {
  const t0 = performance.now();
  try { return { dimension: 'security_dast', id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) }; }
  catch (e) { return { dimension: 'security_dast', id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) }; }
};

function findSensitiveJsonKey(val: unknown, depth = 0): string | null {
  if (depth > 6 || !val || typeof val !== 'object') return null;
  if (Array.isArray(val)) {
    for (const item of val.slice(0, 20)) {
      const hit = findSensitiveJsonKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) return k;
    const nested = findSensitiveJsonKey(v, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function collectBackendFiles(ws: string): { rel: string; content: string }[] {
  const files = [
    ...walkFiles(path.join(ws, 'src'), BE_EXTS, new Set(['dist'])),
    ...walkFiles(path.join(ws, 'backend'), BE_EXTS, new Set(['dist'])),
  ];
  return files.map((abs) => ({ rel: relPath(ws, abs), content: readSafe(abs) }));
}

function collectFrontendFiles(ws: string): { rel: string; content: string }[] {
  const roots = ['public', 'web', 'app', 'src'].map((d) => path.join(ws, d));
  const seen = new Set<string>();
  const out: { rel: string; content: string }[] = [];
  for (const root of roots) {
    for (const abs of walkFiles(root, FE_EXTS, new Set(['dist']))) {
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push({ rel: relPath(ws, abs), content: readSafe(abs) });
    }
  }
  return out;
}

function hasUnsafeTargetBlank(content: string): boolean {
  for (const m of content.matchAll(/<a\b[^>]*\btarget\s*=\s*["']_blank["'][^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["'][^"']*(?:noopener|noreferrer)[^"']*["']/i.test(tag)) return true;
  }
  return false;
}

function hasCorsWildcardWithCreds(content: string): boolean {
  const wild = /(?:['"]access-control-allow-origin['"]\s*[,:]\s*['"]\*['"]|\borigin\s*:\s*['"]\*['"])/i.test(content);
  const creds = /(?:['"]access-control-allow-credentials['"]\s*[,:]\s*['"]?true['"]?|\bcredentials\s*:\s*true\b)/i.test(content);
  return wild && creds;
}

export async function runFullStackSecurityPack(
  ws: string,
  app: BootedTargetApp | null,
  opts: { targetType: TargetType; terminalFormFactor?: TerminalFormFactor; isStaticMockOnly?: boolean; isBrownfield?: boolean }
): Promise<VerificationCheckItem[]> {
  const formFactor: TerminalFormFactor = opts.terminalFormFactor ?? (opts.targetType === 'mobile' ? 'mobile-cross' : opts.targetType === 'api' ? 'api' : 'web');
  const feFiles = collectFrontendFiles(ws);
  const beFiles = collectBackendFiles(ws);
  const beAll = beFiles.map((f) => f.content).join('\n');
  const checks: VerificationCheckItem[] = [];

  // 1. Frontend Defense Layer (strictly platform-targeted)
  checks.push(await mkCheck('SEC_FRONTEND_DEFENSE', '前端安全防线（CSP / 防点击劫持 / 防 Tabnabbing / 零敏感存储）', async () => {
    if (formFactor === 'api') {
      return { passed: true, detail: '纯 API 服务，跳过浏览器前端安全项' };
    }
    const isBrowserForm = formFactor === 'web' || formFactor === 'desktop';
    const issues: string[] = [];
    for (const f of feFiles) {
      if (formFactor !== 'miniprogram' && hasUnsafeTargetBlank(f.content)) {
        issues.push(`${f.rel}: 存在 target="_blank" 未配置 rel="noopener noreferrer"（Tabnabbing 钓鱼风险）`);
      }
      if (/\b(?:localStorage|sessionStorage)\.setItem\s*\(\s*['"][^'"]*(?:private[_-]?key|mnemonic|seed[_-]?phrase|cvv|pay[_-]?password|card[_-]?number)[^'"]*['"]/i.test(f.content)) {
        issues.push(`${f.rel}: 禁止将私钥/助记词/CVV/支付密码写入 localStorage 或 sessionStorage`);
      }
      if (isBrowserForm && /\blocation\.(?:href|replace|assign)\s*(?:=|\()\s*(?:new\s+URLSearchParams|req\.query|params\.get)/i.test(f.content) && !/startsWith\s*\(\s*['"]\/['"]\s*\)/.test(f.content)) {
        issues.push(`${f.rel}: 存在未校验同源路径的开放重定向 (Open Redirect)`);
      }
    }
    for (const dir of ['public', 'dist']) {
      for (const mapAbs of walkFiles(path.join(ws, dir), new Set(['.map']))) {
        const body = readSafe(mapAbs);
        if (/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,})/.test(body)) {
          issues.push(`${relPath(ws, mapAbs)}: 生产 SourceMap 泄露私钥或 API 密钥`);
        }
      }
    }
    if (app && isBrowserForm) {
      const res = await fetch(`${app.baseUrl}/`, { signal: AbortSignal.timeout(5000) });
      const xfo = (res.headers.get('x-frame-options') ?? '').toUpperCase();
      const csp = res.headers.get('content-security-policy') ?? '';
      if (!['DENY', 'SAMEORIGIN'].includes(xfo) && !/frame-ancestors/i.test(csp)) {
        issues.push('Web 首页缺少防点击劫持头（X-Frame-Options: DENY/SAMEORIGIN 或 CSP frame-ancestors）');
      }
      if (csp && (/'unsafe-eval'/i.test(csp) || /script-src\s+[^;]*\*/i.test(csp))) {
        issues.push(`CSP 策略存在高危宽松配置 (${csp.slice(0, 120)})`);
      }
    }
    const label = formFactor === 'miniprogram'
      ? '小程序前端敏感存储与 SourceMap 密钥防泄露校验通过（已按端跳过 Web-only HTTP CSP/Tabnabbing）'
      : '前端 CSP/防点击劫持/防 Tabnabbing/防开放重定向与零敏感存储校验通过';
    return issues.length ? { passed: false, detail: issues.slice(0, 5).join('；') } : { passed: true, detail: label };
  }));

  // 2. Backend & Cryptography Layer
  checks.push(await mkCheck('SEC_BACKEND_CRYPTO_AND_ERRORS', '后端与密码学安全（CSPRNG / CORS 越权 / 原型污染 / 防堆栈泄露）', async () => {
    const issues: string[] = [];
    for (const f of beFiles) {
      if (WEAK_RAND_CRED_RE.test(f.content)) {
        issues.push(`${f.rel}: 检测到使用弱随机源 Math.random() 生成安全凭据/交易号，请改用 crypto.randomUUID()/randomBytes()`);
      }
      if (hasCorsWildcardWithCreds(f.content)) {
        issues.push(`${f.rel}: 严禁同时配置 CORS Origin=* 与 Credentials=true`);
      }
      if (/\b(?:exec|execSync)\s*\(\s*`[^`]*\$\{\s*(?:req\.|body\.|query\.|params\.)|\b(?:exec|execSync)\s*\([^)]*\+\s*(?:req\.|body\.|query\.|params\.)/i.test(f.content)) {
        issues.push(`${f.rel}: 检测到用户输入直接拼接到 Shell 命令执行（高危 RCE 命令注入）`);
      }
      if (/Object\.assign\s*\(\s*Object\.prototype\b/.test(f.content)) {
        issues.push(`${f.rel}: 检测到直接写入 Object.prototype，存在原型链污染风险`);
      }
    }
    if (app) {
      const probeFetch = async (url: string, init: RequestInit, label: string): Promise<Response> => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const headers = attempt === 1
              ? { ...(init.headers as Record<string, string> | undefined), connection: 'close' }
              : init.headers;
            return await fetch(url, { ...init, headers, signal: AbortSignal.timeout(5000) });
          } catch (err) {
            const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
            const retryable = /timeout|abort|reset|socket|econnreset|closed/i.test(msg);
            if (attempt === 0 && retryable) continue;
            throw new Error(`${label} 请求超时或连接中断 (${url})`);
          }
        }
        throw new Error(`${label} 请求超时或连接中断 (${url})`);
      };
      const evilOrigin = 'https://evil.attacker.invalid';
      const corsRes = await probeFetch(`${app.baseUrl}${app.healthPath}`, { headers: { Origin: evilOrigin } }, 'CORS 安全头探测');
      await corsRes.text().catch(() => '');
      const acao = corsRes.headers.get('access-control-allow-origin') ?? '';
      const acac = (corsRes.headers.get('access-control-allow-credentials') ?? '').toLowerCase();
      if (acac === 'true' && (acao === '*' || acao === evilOrigin)) {
        issues.push(`高危 CORS 越权反射：响应同时返回 ACAO=${acao} 与 ACAC=true`);
      }
      if (!corsRes.headers.get('referrer-policy')) {
        issues.push('缺少 Referrer-Policy 安全响应头');
      }
      const probe404 = await probeFetch(`${app.baseUrl}/api/__ff_nonexistent_probe__`, {}, '异常路由堆栈泄露探测');
      const body404 = await probe404.text();
      if (STACK_LEAK_RE.test(body404)) issues.push('异常路由响应体泄露了服务端调用堆栈信息');
      if (!opts.isStaticMockOnly) {
        const postProbePath = app.writeProbePath ?? app.collectionPath;
        const badRes = await probeFetch(`${app.baseUrl}${postProbePath}`, {
          method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: '{"__proto__":{"polluted":true}',
        }, '畸形 JSON 原型污染探测');
        const badBody = await badRes.text();
        if (STACK_LEAK_RE.test(badBody)) issues.push('畸形 JSON 错误响应泄露了服务端调用堆栈或内部路径');
        const colRes = await probeFetch(`${app.baseUrl}${app.collectionPath}`, {}, '业务接口缓存头探测');
        await colRes.text().catch(() => '');
        const cc = (colRes.headers.get('cache-control') ?? '').toLowerCase();
        if (cc.includes('public') && cc.includes('max-age=')) {
          issues.push(`业务 API (${app.collectionPath}) 违规设置 Cache-Control: ${cc}，存在敏感数据被共享代理缓存风险`);
        }
      }
    }
    return issues.length ? { passed: false, detail: issues.slice(0, 5).join('；') } : { passed: true, detail: '后端 CSPRNG、CORS 隔离、防原型链/命令注入、Referrer-Policy 与堆栈零泄露均达标' };
  }));

  // 3. Middleware & Infrastructure Layer
  checks.push(await mkCheck('SEC_MIDDLEWARE_INFRA', '中间件与容器基础设施安全（非 Root / Loopback 隔离 / Redis 认证 / 限流包体上限）', () => {
    const issues: string[] = [];
    for (const name of fs.readdirSync(ws).filter((n) => /^Dockerfile(?:\.[a-z0-9_-]+)?$/i.test(n))) {
      const lines = readSafe(path.join(ws, name)).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
      const lastUser = lines.filter((l) => /^USER\s+/i.test(l)).at(-1);
      if (lastUser && /^USER\s+(?:root|0)(?:\s|$|:)/i.test(lastUser)) issues.push(`${name}: 最终运行阶段禁止以 root 用户启动容器`);
      if (lines.some((l) => /^COPY\s+.*\.env(?:\s|$)/i.test(l) && !/\.env\.example/i.test(l))) issues.push(`${name}: 禁止将本地 .env 文件打入镜像层`);
    }
    const portRe = /(?:^|[\s"'\[,])(?:(?:0\.0\.0\.0|\[::\]):)?(?:5432|3306|6379|27017|5672|9092):(?:5432|3306|6379|27017|5672|9092)\b/;
    for (const name of fs.readdirSync(ws).filter((n) => /^(?:docker-compose(?:\.[a-z0-9_-]+)?|compose)\.ya?ml$/i.test(n))) {
      const c = readSafe(path.join(ws, name));
      if (/\bprivileged\s*:\s*true\b/i.test(c) || /\/var\/run\/docker\.sock/i.test(c) || /\bnetwork_mode\s*:\s*['"]?host['"]?/i.test(c)) {
        issues.push(`${name}: 存在高危特权容器、host 网络或 docker.sock 挂载`);
      }
      if (c.split('\n').some((l) => !l.trimStart().startsWith('#') && !l.includes('127.0.0.1:') && !l.includes('localhost:') && portRe.test(l))) {
        issues.push(`${name}: 数据库/Redis/MQ 端口未限定绑定 127.0.0.1（严禁裸露 0.0.0.0）`);
      }
      if (/^\s*redis\s*:/m.test(c) && !/(?:--requirepass|REDIS_PASSWORD)/i.test(c)) {
        issues.push(`${name}: Redis 服务缺少密码认证配置（--requirepass / REDIS_PASSWORD）`);
      }
    }
    if (!opts.isStaticMockOnly && !opts.isBrownfield && beFiles.length > 0 && app && !app.isCustomCommand) {
      if (!/(?:MAX_BODY_BYTES|content-length|limit\s*:|MaxBytesReader|body[_-]?limit)/i.test(beAll)) {
        issues.push('后端未检测到请求体大小上限守卫（MAX_BODY_BYTES / limit），存在大包 DoS 风险');
      }
    }
    return issues.length ? { passed: false, detail: issues.slice(0, 5).join('；') } : { passed: true, detail: '容器最小权限、中间件 Loopback 绑定/鉴权与请求体防 DoS 边界均达标' };
  }));

  // 4. Database Layer Hardening
  checks.push(await mkCheck('SEC_DATABASE_HARDENING', '数据库安全加固（100% 参数化 SQL / 外键与 WAL / 敏感列零裸奔）', async () => {
    const issues: string[] = [];
    for (const f of beFiles) {
      if (/(?:prepare|query|exec|execute|run|all|get)\s*\(\s*`[^`]*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/i.test(f.content)
        || /`\s*(?:SELECT|INSERT|UPDATE|DELETE)\s+[^`]*\$\{/i.test(f.content)
        || /['"](?:SELECT|INSERT|UPDATE|DELETE)\s+[^'"]*['"]\s*\+\s*(?:req\.|params\.|query\.|body\.)/i.test(f.content)) {
        issues.push(`${f.rel}: 检测到字符串拼接 SQL 语句，存在高危 SQL 注入漏洞`);
      }
      if (/\bSELECT\s+\*\s+FROM\s+users?\b/i.test(f.content) && /res\.(?:json|end)|sendJson/.test(f.content)) {
        issues.push(`${f.rel}: 检测到对用户表执行 SELECT * 并可能序列化返回敏感列（如 password_hash），请显式投影字段`);
      }
    }
    const usesSqlite = /(?:node:sqlite|better-sqlite3|sqlite3)/i.test(beAll);
    if (usesSqlite && !opts.isBrownfield) {
      if (!/journal_mode\s*=\s*WAL/i.test(beAll) || !/busy_timeout/i.test(beAll)) {
        issues.push('SQLite 未完整启用 journal_mode=WAL 与 busy_timeout 并发安全参数');
      }
      const sqlDocs = collectWorkspaceSqlText(ws);
      if (/\bREFERENCES\b/i.test(sqlDocs) && !/foreign_keys\s*=\s*ON/i.test(beAll)) {
        issues.push('SQL Schema 声明了外键约束 (REFERENCES)，但 SQLite 未开启 PRAGMA foreign_keys = ON');
      }
    }
    if (app && !opts.isStaticMockOnly) {
      const colJson = await fetch(`${app.baseUrl}${app.collectionPath}`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => null);
      const leakedKey = findSensitiveJsonKey(colJson);
      if (leakedKey) issues.push(`高危敏感列泄露：接口 ${app.collectionPath} 返回 JSON 中包含 "${leakedKey}" 字段`);
    }
    return issues.length ? { passed: false, detail: issues.slice(0, 5).join('；') } : { passed: true, detail: '数据库 100% 参数化 SQL、WAL/外键约束与零敏感凭据列返回校验通过' };
  }));

  checks.push(...(await runAntiReverseAndTamperPack(ws, app, opts)));
  checks.push(...(await runDataTierSecurityPack(ws, app, opts)));
  checks.push(runAstSecurityAudit(ws));
  checks.push(runSupplyChainScaAudit(ws, { isBrownfield: opts.isBrownfield }));

  return checks;
}
