import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REDACT_RULES: [RegExp, string][] = [
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})\b/g, '[REDACTED_API_KEY]'],
  [/\b(AIza[0-9A-Za-z\-_]{25,})\b/g, '[REDACTED_GOOGLE_KEY]'],
  [/\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,})\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/(Authorization:\s*Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, '$1[REDACTED_TOKEN]'],
  [/((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:)([^@\s/]+)(@)/gi, '$1[REDACTED_PASS]$3'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
];

export function redactSecrets(input: string): string {
  return REDACT_RULES.reduce((out, [re, rep]) => out.replace(re, rep), input);
}

export function redactObject<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactObject(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = /(secret|password|passwd|token|api[_-]?key|private[_-]?key|mnemonic|seed[_-]?phrase|cvv|cvc|pay[_-]?pwd|pay[_-]?password)/i.test(k) && typeof v === 'string' ? '[REDACTED]' : redactObject(v);
    }
    return out as T;
  }
  return value;
}

export interface SecurityFinding {
  file: string;
  rule: string;
  severity: 'high' | 'medium';
  detail: string;
}

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline']);
const SCANNED_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go', '.rs', '.java', '.rb', '.json', '.sql', '.yaml', '.yml']);
const HASH_COMMENT_EXTS = new Set(['.py', '.rb', '.yaml', '.yml']);
const REGEX_KEYWORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'yield', 'await', 'new']);

const CODE_RULES: { rule: string; severity: 'high' | 'medium'; mode: 'raw' | 'code_only'; regex: RegExp; detail: string }[] = [
  { rule: 'HARDCODED_SECRET_KEY', severity: 'high', mode: 'raw', regex: /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z\-_]{30,}|ghp_[A-Za-z0-9]{30,})\b/, detail: '检测到疑似硬编码的第三方 API 密钥，请改用环境变量注入' },
  { rule: 'HARDCODED_PRIVATE_KEY', severity: 'high', mode: 'raw', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, detail: '检测到私钥 PEM 内容直接写入源码仓库' },
  { rule: 'UNSAFE_EVAL', severity: 'high', mode: 'code_only', regex: /\b(?:eval|new\s+Function)\s*\(/, detail: '检测到动态代码执行 (eval / new Function)，存在代码注入风险' },
  { rule: 'TLS_VERIFY_DISABLED', severity: 'high', mode: 'raw', regex: /(?:NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]0['"]|\brejectUnauthorized\s*:\s*false\b)/, detail: '检测到禁用 TLS 证书校验（中间人攻击 MITM 高危风险）' },
  { rule: 'JWT_ALG_NONE', severity: 'high', mode: 'raw', regex: /\balgorithms\s*:\s*\[\s*['"]none['"]/i, detail: '检测到 JWT 允许 none 无签名算法，存在任意伪造身份高危漏洞' },
  { rule: 'SENSITIVE_STORAGE_LEAK', severity: 'high', mode: 'raw', regex: /\b(?:localStorage|sessionStorage)\.setItem\s*\(\s*['"][^'"]*(?:private[_-]?key|mnemonic|seed[_-]?phrase|cvv|pay[_-]?password|card[_-]?number)[^'"]*['"]/i, detail: '严禁将私钥、助记词、CVV 或支付密码明文写入浏览器 localStorage / sessionStorage' },
  { rule: 'WEAK_PASSWORD_HASH', severity: 'high', mode: 'raw', regex: /\bcreateHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)[\s\S]{0,80}(?:password|passwd|payPassword|pay_password)/i, detail: '检测到使用弱哈希算法 (MD5/SHA1) 处理密码，请改用 scrypt / argon2 / bcrypt' },
];

const MIDDLEWARE_PORT_RE = /(?:^|[\s"'\[,])(?:(?:0\.0\.0\.0|\[::\]):)?(?:5432|3306|6379|27017|5672|9092):(?:5432|3306|6379|27017|5672|9092)\b/;
const COMPOSE_FILE_RE = /^(?:docker-compose(?:\.[a-z0-9_-]+)?|compose)\.ya?ml$/i;

const CLIENT_DIR_RE = /^(?:public|app|miniprogram|pages|web)\//i;
const BACKEND_SSRF_SINK_RE = /\bfetch\s*\(\s*(?:req\.(?:body|query|params)|body|query|params)\.[A-Za-z0-9_$]+\s*[,)]/;
const CLIENT_MAP_RE = /\.(?:js|mjs|ts|tsx|css)\.map$/i;
const CLIENT_EMBEDDED_SECRET_RE = /(?:["']?(?:app_?secret|api_?signing_?secret|hmac_?secret|jwt_?secret)["']?\s*[:=]\s*["'])(?!change_me|your_|example|placeholder)([A-Za-z0-9_\-+/=]{12,})["']/i;

function scanContextualSecurity(rel: string, fileName: string, content: string, findings: SecurityFinding[]): void {
  const relPosix = rel.replace(/\\/g, '/');
  if (
    !CLIENT_DIR_RE.test(relPosix) &&
    BACKEND_SSRF_SINK_RE.test(content) &&
    !/(?:safeOutboundFetch|validateExternalHttpUrl)/.test(content)
  ) {
    findings.push({ file: rel, rule: 'UNVALIDATED_OUTBOUND_SSRF', severity: 'high', detail: '后端直接用未校验的请求参数发起 fetch() 出站请求（高危 SSRF，可能打穿 169.254.169.254 内网元数据），请改用 safeOutboundFetch()' });
  }
  if (CLIENT_DIR_RE.test(relPosix) && CLIENT_EMBEDDED_SECRET_RE.test(content)) {
    findings.push({ file: rel, rule: 'CLIENT_EMBEDDED_SERVER_SECRET', severity: 'high', detail: '客户端目录严禁硬编码 AppSecret / 签名密钥 / JWT Secret（反编译或解包可秒提取）' });
  }
  if (fileName === 'project.config.json') {
    try {
      const cfg = JSON.parse(content) as { setting?: { uploadWithSourceMap?: boolean; urlCheck?: boolean } };
      if (cfg.setting?.uploadWithSourceMap === true || cfg.setting?.urlCheck === false) {
        findings.push({ file: rel, rule: 'MINIPROGRAM_REVERSE_EXPOSURE', severity: 'high', detail: '小程序配置存在解包/抓包暴露风险：必须设置 uploadWithSourceMap: false 且 urlCheck: true' });
      }
    } catch { /* ignore invalid JSON */ }
  }
  if (relPosix === 'app/app.json') {
    try {
      const cfg = JSON.parse(content) as {
        expo?: {
          jsEngine?: string;
          android?: { allowBackup?: boolean; usesCleartextTraffic?: boolean };
          ios?: { infoPlist?: { NSAppTransportSecurity?: { NSAllowsArbitraryLoads?: boolean } } };
        };
      };
      const expo = cfg.expo;
      if (
        expo?.android?.allowBackup === true ||
        expo?.android?.usesCleartextTraffic === true ||
        expo?.ios?.infoPlist?.NSAppTransportSecurity?.NSAllowsArbitraryLoads === true ||
        expo?.jsEngine === 'jsc'
      ) {
        findings.push({ file: rel, rule: 'MOBILE_BINARY_EXPOSURE', severity: 'high', detail: '移动端发布配置存在逆向/备份/明文抓包风险：须启用 Hermes 字节码、禁用 allowBackup 与明文 HTTP' });
      }
    } catch { /* ignore invalid JSON */ }
  }
  const hasWildcardOrigin = /(?:['"]access-control-allow-origin['"]\s*[,:]\s*['"]\*['"]|\borigin\s*:\s*['"]\*['"])/i.test(content);
  const hasCredentialsTrue = /(?:['"]access-control-allow-credentials['"]\s*[,:]\s*['"]?true['"]?|\bcredentials\s*:\s*true\b)/i.test(content);
  if (hasWildcardOrigin && hasCredentialsTrue) {
    findings.push({ file: rel, rule: 'CORS_WILDCARD_CREDENTIALS', severity: 'high', detail: '高危 CORS 配置：同时开启通配符 Origin (*) 与 Credentials=true，可能导致跨域凭据劫持' });
  }
  if (COMPOSE_FILE_RE.test(fileName)) {
    if (/\bprivileged\s*:\s*true\b/i.test(content) || /\/var\/run\/docker\.sock/i.test(content) || /\bnetwork_mode\s*:\s*['"]?host['"]?/i.test(content)) {
      findings.push({ file: rel, rule: 'DOCKER_PRIVILEGED_OR_SOCKET', severity: 'high', detail: '容器逃逸高危风险：docker-compose 启用了 privileged、host 网络或挂载了宿主机 docker.sock' });
    }
    const exposedPorts = content.split('\n').filter((line) => !line.trimStart().startsWith('#') && !line.includes('127.0.0.1:') && !line.includes('localhost:') && MIDDLEWARE_PORT_RE.test(line));
    if (exposedPorts.length > 0) {
      findings.push({ file: rel, rule: 'MIDDLEWARE_EXPOSED_OR_NO_AUTH', severity: 'high', detail: '中间件端口裸露风险：数据库/Redis/MQ 端口未限定绑定 127.0.0.1 或内网隔离' });
    }
    if (/^\s*redis\s*:/m.test(content) && !/(?:--requirepass|REDIS_PASSWORD)/i.test(content)) {
      findings.push({ file: rel, rule: 'MIDDLEWARE_EXPOSED_OR_NO_AUTH', severity: 'high', detail: 'Redis 中间件未配置密码认证（缺少 --requirepass / REDIS_PASSWORD），存在未授权访问与 RCE 风险' });
    }
  }
  if (/^Dockerfile(?:\.[a-z0-9_-]+)?$/i.test(fileName)) {
    const activeLines = content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const userLines = activeLines.filter((l) => /^USER\s+/i.test(l));
    const lastUser = userLines.at(-1);
    if (lastUser && /^USER\s+(?:root|0)(?:\s|$|:)/i.test(lastUser)) {
      findings.push({ file: rel, rule: 'DOCKER_RUN_AS_ROOT', severity: 'high', detail: 'Dockerfile 最终运行阶段以 root 用户执行，违反最小权限原则' });
    }
    if (activeLines.some((l) => /^COPY\s+.*\.env(?:\s|$)/i.test(l) && !/\.env\.example/i.test(l))) {
      findings.push({ file: rel, rule: 'DOCKER_COPY_ENV_SECRET', severity: 'high', detail: 'Dockerfile 疑似将本地 .env 密钥文件打包进镜像层' });
    }
  }
}

export function stripCommentsStringsAndRegex(source: string, ext = '.js'): string {
  const isHash = HASH_COMMENT_EXTS.has(ext);
  const out: string[] = [];
  const n = source.length;
  let i = 0, lastSig = '', lastWord = '';
  const pushBlank = (c: string) => out.push(c === '\n' ? '\n' : ' ');
  const canStartRegex = () => !isHash && (!lastSig || '([{:;,=!?&|+-*~%^<>'.includes(lastSig) || REGEX_KEYWORDS.has(lastWord));

  while (i < n) {
    const ch = source[i]!, next = source[i + 1] ?? '';
    if ((isHash && ch === '#') || (!isHash && ch === '/' && next === '/')) {
      while (i < n && source[i] !== '\n') { out.push(' '); i++; }
      continue;
    }
    if (!isHash && ch === '/' && next === '*') {
      out.push(' ', ' '); i += 2;
      while (i < n) {
        if (source[i] === '*' && source[i + 1] === '/') { out.push(' ', ' '); i += 2; break; }
        pushBlank(source[i++]!);
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch; out.push(' '); i++;
      while (i < n) {
        const c = source[i++]!;
        if (c === '\\') { out.push(' '); if (i < n) pushBlank(source[i++]!); continue; }
        pushBlank(c);
        if (c === q) break;
      }
      lastSig = '"'; lastWord = ''; continue;
    }
    if (ch === '`') {
      out.push(' '); i++;
      while (i < n) {
        const c = source[i++]!;
        if (c === '\\') { out.push(' '); if (i < n) pushBlank(source[i++]!); continue; }
        if (c === '`') { out.push(' '); break; }
        if (c === '$' && source[i] === '{') {
          out.push(' ', ' '); i++;
          let depth = 1; const start = i;
          while (i < n && depth > 0) {
            if (source[i] === '{') depth++; else if (source[i] === '}') depth--;
            if (depth > 0) i++;
          }
          out.push(stripCommentsStringsAndRegex(source.slice(start, i), ext));
          if (source[i] === '}') { out.push(' '); i++; }
          continue;
        }
        pushBlank(c);
      }
      lastSig = '`'; lastWord = ''; continue;
    }
    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex()) {
      out.push(' '); i++;
      let inClass = false;
      while (i < n) {
        const c = source[i++]!;
        if (c === '\n') { out.push('\n'); break; }
        if (c === '\\') { out.push(' '); if (i < n) pushBlank(source[i++]!); continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          out.push(' ');
          while (i < n && /[a-z]/i.test(source[i]!)) { out.push(' '); i++; }
          break;
        }
        out.push(' ');
      }
      lastSig = '/'; lastWord = ''; continue;
    }
    out.push(ch);
    if (/[A-Za-z0-9_$]/.test(ch)) {
      lastWord = i > 0 && /[A-Za-z0-9_$]/.test(source[i - 1]!) ? lastWord + ch : ch;
      lastSig = ch;
    } else if (!/\s/.test(ch)) {
      lastSig = ch; lastWord = '';
    }
    i++;
  }
  return out.join('');
}

export function scanWorkspaceSecurity(
  workspacePath: string,
  options?: { changedFilesOnly?: string[] | null }
): { passed: boolean; findings: SecurityFinding[] } {
  const findings: SecurityFinding[] = [];
  if (!fs.existsSync(workspacePath)) return { passed: true, findings };
  const changedSet = options?.changedFilesOnly != null ? new Set(options.changedFilesOnly) : null;

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(workspacePath, abs);
      if (entry.isDirectory()) { walk(abs); continue; }
      if (entry.name === '.env') {
        if (!changedSet || changedSet.has(rel)) {
          findings.push({ file: rel, rule: 'DOTENV_IN_WORKSPACE', severity: 'high', detail: '检测到明文 .env 文件，请改用 .env.local（已 gitignore）并提供 .env.example 模板' });
        }
        continue;
      }
      if (entry.name === '.env.local' || entry.name === '.env.example') continue;
      if (changedSet && !changedSet.has(rel)) continue;
      const relPosix = rel.replace(/\\/g, '/');
      if (CLIENT_DIR_RE.test(relPosix) && CLIENT_MAP_RE.test(entry.name)) {
        findings.push({ file: rel, rule: 'EXPOSED_CLIENT_SOURCEMAP', severity: 'high', detail: '检测到客户端目录暴露生产 SourceMap (.map)，会导致源代码被直接 1:1 还原，请立即移除' });
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      const isDockerfile = /^Dockerfile(?:\.[a-z0-9_-]+)?$/i.test(entry.name);
      if ((!SCANNED_EXTS.has(ext) && !isDockerfile) || fs.statSync(abs).size > 512 * 1024) continue;
      const content = fs.readFileSync(abs, 'utf8');
      if (!isDockerfile) {
        let codeOnly: string | null = null;
        for (const rule of CODE_RULES) {
          const text = rule.mode === 'code_only' ? (codeOnly ??= stripCommentsStringsAndRegex(content, ext)) : content;
          if (rule.regex.test(text)) findings.push({ file: rel, rule: rule.rule, severity: rule.severity, detail: rule.detail });
        }
      }
      scanContextualSecurity(rel, entry.name, content, findings);
    }
  };
  walk(workspacePath);
  return { passed: !findings.some((f) => f.severity === 'high'), findings };
}

export function ensureWorkspaceGitignore(workspacePath: string): void {
  const p = path.join(workspacePath, '.gitignore');
  const existing = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const lines = new Set(existing.split('\n').map((l) => l.trim()).filter(Boolean));
  let changed = !fs.existsSync(p);
  for (const item of ['node_modules/', 'dist/', 'data/', '.env', '.env.local', '*.sqlite', '*.log']) {
    if (!lines.has(item)) { lines.add(item); changed = true; }
  }
  if (changed) fs.writeFileSync(p, `${[...lines].join('\n')}\n`, 'utf8');
}

const ENC_PREFIX = 'ENC[aes-256-gcm:';
const MAX_SCRYPT_CACHE = 128;
const scryptKeyCache = new Map<string, Buffer>();

function scryptCacheKey(raw: string, salt: Buffer): string {
  return crypto.createHash('sha256').update(raw, 'utf8').update(':').update(salt).digest('hex');
}

function getCachedScryptKey(cacheKey: string): Buffer | null {
  const hit = scryptKeyCache.get(cacheKey);
  if (!hit) return null;
  scryptKeyCache.delete(cacheKey);
  scryptKeyCache.set(cacheKey, hit);
  return hit;
}

function setCachedScryptKey(cacheKey: string, key: Buffer): Buffer {
  if (scryptKeyCache.size >= MAX_SCRYPT_CACHE) {
    const oldest = scryptKeyCache.keys().next().value;
    if (oldest !== undefined) scryptKeyCache.delete(oldest);
  }
  scryptKeyCache.set(cacheKey, key);
  return key;
}

function deriveScryptKey(raw: string, salt: Buffer): Buffer {
  const ck = scryptCacheKey(raw, salt);
  return getCachedScryptKey(ck) ?? setCachedScryptKey(ck, crypto.scryptSync(raw, salt, 32, { N: 16384, r: 8, p: 1 }));
}

async function deriveScryptKeyAsync(raw: string, salt: Buffer): Promise<Buffer> {
  const ck = scryptCacheKey(raw, salt);
  const hit = getCachedScryptKey(ck);
  if (hit) return hit;
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(raw, salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return setCachedScryptKey(ck, derived);
}

function resolveMasterKeyForEncrypt(): string | null {
  const raw = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (raw) return raw;
  if (
    process.env.FORGEFLOW_REQUIRE_MASTER_KEY === 'true'
    || (process.env.NODE_ENV === 'production' && process.env.FORGEFLOW_AUTH_MODE === 'team')
  ) {
    throw new Error('SECURITY_BLOCKED: 生产/团队模式下必须设置 FORGEFLOW_MASTER_KEY 才能加密存储密钥，禁止明文落盘');
  }
  return null;
}

export function encryptSecretValue(plaintext: string): string {
  const raw = resolveMasterKeyForEncrypt();
  if (!raw) return plaintext;
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveScryptKey(raw, salt), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${ENC_PREFIX}v2:${salt.toString('base64')}:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}]`;
}

export async function encryptSecretValueAsync(plaintext: string): Promise<string> {
  const raw = resolveMasterKeyForEncrypt();
  if (!raw) return plaintext;
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = await deriveScryptKeyAsync(raw, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${ENC_PREFIX}v2:${salt.toString('base64')}:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}]`;
}

export function decryptSecretValue(stored: string): string {
  if (!stored.startsWith(ENC_PREFIX) || !stored.endsWith(']')) return stored;
  const raw = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (!raw) throw new Error('检测到已加密的项目密钥，请设置环境变量 FORGEFLOW_MASTER_KEY 后重试');
  const parts = stored.slice(ENC_PREFIX.length, -1).split(':');
  const isV2 = parts.length === 5 && parts[0] === 'v2';
  if (!isV2 && parts.length !== 3) throw new Error('加密密钥格式损坏');
  const key = isV2 ? deriveScryptKey(raw, Buffer.from(parts[1]!, 'base64')) : crypto.createHash('sha256').update(raw, 'utf8').digest();
  const [ivB64, tagB64, ctB64] = isV2 ? parts.slice(2) : parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64!, 'base64')), decipher.final()]).toString('utf8');
}

export async function decryptSecretValueAsync(stored: string): Promise<string> {
  if (!stored.startsWith(ENC_PREFIX) || !stored.endsWith(']')) return stored;
  const raw = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (!raw) throw new Error('检测到已加密的项目密钥，请设置环境变量 FORGEFLOW_MASTER_KEY 后重试');
  const parts = stored.slice(ENC_PREFIX.length, -1).split(':');
  const isV2 = parts.length === 5 && parts[0] === 'v2';
  if (!isV2 && parts.length !== 3) throw new Error('加密密钥格式损坏');
  const key = isV2
    ? await deriveScryptKeyAsync(raw, Buffer.from(parts[1]!, 'base64'))
    : crypto.createHash('sha256').update(raw, 'utf8').digest();
  const [ivB64, tagB64, ctB64] = isV2 ? parts.slice(2) : parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64!, 'base64')), decipher.final()]).toString('utf8');
}

function parseEnvFile(filePath: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!fs.existsSync(filePath)) return map;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    const eq = line.indexOf('=');
    if (!line || line.startsWith('#') || eq <= 0) continue;
    let v = line.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
      const inner = v.slice(1, -1);
      let decoded = '';
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i]!;
        if (ch === '\\' && i + 1 < inner.length) {
          const next = inner[++i]!;
          if (next === 'n') decoded += '\n';
          else if (next === 'r') decoded += '\r';
          else if (next === '"') decoded += '"';
          else if (next === '\\') decoded += '\\';
          else decoded += `\\${next}`;
        } else {
          decoded += ch;
        }
      }
      v = decoded;
    } else if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
      v = v.slice(1, -1);
    }
    map.set(line.slice(0, eq).trim(), v);
  }
  return map;
}

function writeEnvFile(filePath: string, map: Map<string, string>): void {
  const lines = ['# Managed by ForgeFlow (gitignored — never committed)'];
  for (const [k, v] of [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const escaped = v
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n');
    lines.push(`${k}="${escaped}"`);
  }
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, { mode: 0o600 });
}

export function saveProjectSecret(workspacePath: string, key: string, value: string): string[] {
  const cleanKey = key.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(cleanKey)) {
    throw new Error('环境变量名不合法：仅支持大写字母、数字与下划线，且须以字母开头');
  }
  fs.mkdirSync(workspacePath, { recursive: true });
  ensureWorkspaceGitignore(workspacePath);
  const envPath = path.join(workspacePath, '.env.local');
  const map = parseEnvFile(envPath);
  map.set(cleanKey, encryptSecretValue(value));
  writeEnvFile(envPath, map);
  return [...map.keys()].sort();
}

export function deleteProjectSecret(workspacePath: string, key: string): string[] {
  const envPath = path.join(workspacePath, '.env.local');
  const map = parseEnvFile(envPath);
  map.delete(key.trim().toUpperCase());
  writeEnvFile(envPath, map);
  return [...map.keys()].sort();
}

export const listProjectSecretKeys = (workspacePath: string): string[] =>
  [...parseEnvFile(path.join(workspacePath, '.env.local')).keys()].sort();

export function loadProjectEnv(workspacePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of parseEnvFile(path.join(workspacePath, '.env.local'))) out[k] = decryptSecretValue(v);
  return out;
}

export function isPathInsideRoot(rootDir: string, targetPath: string): boolean {
  const root = path.resolve(rootDir), target = path.resolve(targetPath);
  return target === root || target.startsWith(`${root}${path.sep}`);
}

export function isRealPathInsideRoot(rootDir: string, targetPath: string): boolean {
  if (!isPathInsideRoot(rootDir, targetPath)) return false;
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return true;
  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const inRoot = (p: string) => p === realRoot || p.startsWith(`${realRoot}${path.sep}`);
    if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink() && !inRoot(fs.realpathSync(targetPath))) {
      return false;
    }
    let probe = path.resolve(targetPath);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    return inRoot(fs.realpathSync(probe));
  } catch {
    return false;
  }
}

export function assertSafeWorkspaceRelativeWrite(
  workspacePath: string,
  rawRelPath: string,
  lockedFiles: Iterable<string> = []
): { normalized: string; absPath: string } {
  const wsPosix = path.resolve(workspacePath).replace(/\\/g, '/').replace(/\/+$/, '');
  const wsNoSlash = wsPosix.replace(/^\/+/, '');
  let cleanedRaw = rawRelPath.trim();
  const candidatePosix = cleanedRaw.replace(/\\/g, '/');
  if (candidatePosix.startsWith(`${wsPosix}/`)) cleanedRaw = candidatePosix.slice(wsPosix.length + 1);
  else if (wsNoSlash && candidatePosix.startsWith(`${wsNoSlash}/`)) cleanedRaw = candidatePosix.slice(wsNoSlash.length + 1);
  const normalized = path.normalize(cleanedRaw).replace(/^(\.\.[/\\])+/, '');
  const posixRel = normalized.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!posixRel || posixRel === '.' || posixRel.split('/').includes('.git')) {
    throw new Error(`SECURITY_BLOCKED: 禁止直接写入受保护的 .git 元数据目录 (${rawRelPath})`);
  }
  const lower = posixRel.toLowerCase();
  for (const locked of lockedFiles) {
    const clean = path.normalize(locked).replace(/\\/g, '/').replace(/^\.\//, '');
    if (clean === posixRel || clean.toLowerCase() === lower) {
      throw new Error(`SECURITY_VIOLATION: Agent attempted to modify locked test file ${posixRel}`);
    }
  }
  const absPath = path.resolve(workspacePath, normalized);
  if (!isRealPathInsideRoot(workspacePath, absPath)) throw new Error(`PATH_TRAVERSAL_BLOCKED: ${rawRelPath}`);
  return { normalized: posixRel, absPath };
}

const PLATFORM_PRIVATE_ENV_KEYS = new Set([
  'FORGEFLOW_MASTER_KEY', 'FORGEFLOW_BOOTSTRAP_TOKEN', 'FORGEFLOW_WEBHOOK_SECRET',
  'FORGEFLOW_DEPLOY_WEBHOOK_SECRET', 'FORGEFLOW_DEPLOY_WEBHOOK_TOKEN', 'FORGEFLOW_DEPLOY_TOKEN',
  'FORGEFLOW_CHATOPS_TOKEN', 'FORGEFLOW_CLOUD_DEVICE_FARM_TOKEN', 'FORGEFLOW_DEVICE_FARM_TOKEN',
  'FORGEFLOW_VISUAL_QA_API_KEY',
]);
const HOST_CREDENTIAL_ENV_KEYS = new Set([
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GITHUB_TOKEN', 'EXPO_TOKEN',
  'APPLE_ASC_PRIVATE_KEY', 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON', 'WECHAT_CI_PRIVATE_KEY',
  'DEPLOY_TOKEN', 'WEBHOOK_SECRET',
]);

const NODE_TEST_ASYNC_DIAG_PRELOAD = [
  'import __ffFs from "node:fs";',
  'const __ffPending=new Map();',
  'const __ffEmit=(tag,msg)=>{',
  'const line=`\\n[${tag}] ${msg}\\n`;',
  'process.stderr.write(line);',
  'const df=process.env.FF_NODE_DIAG_FILE;',
  'if(df){try{let sz=0;try{sz=__ffFs.statSync(df).size;}catch{}if(sz<16384){__ffFs.appendFileSync(df,`[${tag}] ${msg}\\n`,"utf8");}}catch{}}',
  '};',
  'process.prependListener("rejectionHandled",(p)=>{const t=__ffPending.get(p);if(t){clearTimeout(t);__ffPending.delete(p);}});',
  'process.prependListener("unhandledRejection",(reason,p)=>{',
  'const msg=reason instanceof Error?(reason.stack||`${reason.name}: ${reason.message}`):String(reason);',
  'const t=setTimeout(()=>{__ffPending.delete(p);__ffEmit("UNHANDLED_ASYNC_REJECTION",msg);process.exitCode=1;setTimeout(()=>process.exit(1),120).unref();},40);',
  't.unref();__ffPending.set(p,t);',
  '});',
  'process.prependListener("uncaughtException",(err)=>{',
  'const msg=err instanceof Error?(err.stack||`${err.name}: ${err.message}`):String(err);',
  '__ffEmit("UNCAUGHT_EXCEPTION",msg);',
  'process.exitCode=1;',
  'if(process.listenerCount("uncaughtException")<=1){process.exit(1);}',
  '});',
].join('');

export const NODE_TEST_DIAG_IMPORT_FLAG = `--import=data:text/javascript;base64,${Buffer.from(NODE_TEST_ASYNC_DIAG_PRELOAD, 'utf8').toString('base64')}`;

export function createNodeDiagCaptureFile(): string {
  return path.join(os.tmpdir(), `ff-node-diag-${crypto.randomUUID()}.log`);
}

export function consumeNodeDiagCapture(diagFile: string | null | undefined, existingOutput: string): string {
  if (!diagFile) return existingOutput;
  let captured = '';
  try {
    if (fs.existsSync(diagFile)) {
      captured = redactSecrets(fs.readFileSync(diagFile, 'utf8')).trim();
    }
  } catch { /* ignore */ } finally {
    try { fs.rmSync(diagFile, { force: true }); } catch { /* ignore */ }
  }
  if (!captured) return existingOutput;
  const firstDiagLine = captured.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const coreSnippet = firstDiagLine.replace(/^\[(?:UNCAUGHT_EXCEPTION|UNHANDLED_ASYNC_REJECTION)\]\s*/, '').slice(0, 80);
  if (coreSnippet && existingOutput.includes(coreSnippet)) return existingOutput;
  return `${existingOutput.trimEnd()}\n[CHILD_PROCESS_CRASH_DIAGNOSTIC]\n${captured.slice(0, 2400)}\n`;
}

export function withNodeTestDiagnosticOptions(
  extra?: Record<string, string>,
  inheritedNodeOptions = process.env.NODE_OPTIONS ?? '',
): Record<string, string> {
  const merged = { ...(extra ?? {}) };
  const base = (merged.NODE_OPTIONS ?? inheritedNodeOptions).trim();
  merged.NODE_OPTIONS = base.includes(NODE_TEST_DIAG_IMPORT_FLAG)
    ? base
    : [base, NODE_TEST_DIAG_IMPORT_FLAG].filter(Boolean).join(' ');
  return merged;
}

export function buildSafeSubprocessEnv(
  extra?: Record<string, string>,
  options?: { includeHostCredentials?: boolean }
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { NODE_NO_WARNINGS: '1' };
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || PLATFORM_PRIVATE_ENV_KEYS.has(k)) continue;
    if (!options?.includeHostCredentials && HOST_CREDENTIAL_ENV_KEYS.has(k)) continue;
    clean[k] = v;
  }
  if (!extra || !('NODE_NO_WARNINGS' in extra)) clean.NODE_NO_WARNINGS = '1';
  return extra ? Object.assign(clean, extra) : clean;
}

export const isStrictExternalUrlPolicy = () =>
  process.env.FORGEFLOW_ALLOW_PRIVATE_URLS !== 'true' &&
  (process.env.NODE_ENV === 'production' || process.env.FORGEFLOW_SSRF_STRICT === 'true');

const METADATA_HOSTS = new Set(['169.254.169.254', '100.100.100.200', 'metadata.google.internal', 'metadata', 'fd00:ec2::254']);

function extractIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  if (!lower.startsWith('::ffff:')) return lower;
  const rest = lower.slice(7);
  if (rest.includes('.')) return rest;
  const m = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!m) return null;
  const hi = parseInt(m[1]!, 16), lo = parseInt(m[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isCloudMetadataIp(ip: string): boolean {
  if (ip.toLowerCase() === 'fd00:ec2::254') return true;
  const v4 = extractIpv4(ip);
  return Boolean(v4 && (v4 === '0.0.0.0' || v4 === '100.100.100.200' || v4.startsWith('169.254.')));
}

function isPrivateOrLoopbackIp(ip: string): boolean {
  const raw = ip.toLowerCase();
  if (raw === '::1' || raw === '::' || /^(?:fc|fd|fe80:|100:)/.test(raw)) return true;
  const parts = extractIpv4(raw)?.split('.').map(Number);
  if (!parts || parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
}

export function validateExternalHttpUrl(rawUrl: string, label = 'URL'): string {
  const clean = rawUrl.trim();
  let parsed: URL;
  try { parsed = new URL(clean); } catch { throw new Error(`${label} 格式不合法，必须以 http:// 或 https:// 开头`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`${label} 仅支持 http:// 或 https:// 协议`);
  if (parsed.username || parsed.password) throw new Error(`SSRF_BLOCKED: ${label} 禁止在 URL 中内嵌账号密码凭据`);
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.has(host) || isCloudMetadataIp(host)) {
    throw new Error(`SSRF_BLOCKED: ${label} 命中云厂商元数据受保护地址 (${host})`);
  }
  if (isStrictExternalUrlPolicy() && (host === 'localhost' || /\.(localhost|local|internal)$/.test(host) || (net.isIP(host) !== 0 && isPrivateOrLoopbackIp(host)))) {
    throw new Error(`SSRF_BLOCKED: 生产严格模式下禁止将 ${label} 指向内网或回环地址 (${host})；内网私有部署如需放行请设置 FORGEFLOW_ALLOW_PRIVATE_URLS=true`);
  }
  return clean;
}

export async function assertSafeResolvedUrl(rawUrl: string, label = 'URL'): Promise<string> {
  const clean = validateExternalHttpUrl(rawUrl, label);
  const host = new URL(clean).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host) !== 0) return clean;
  let records: { address: string }[];
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    if (isStrictExternalUrlPolicy()) throw new Error(`SSRF_DNS_FAILED: 无法解析外部域名 ${host}`);
    return clean;
  }
  for (const { address } of records) {
    if (isCloudMetadataIp(address)) throw new Error(`SSRF_BLOCKED: 域名 ${host} 解析到了云厂商元数据受保护 IP (${address})`);
    if (isStrictExternalUrlPolicy() && isPrivateOrLoopbackIp(address)) {
      throw new Error(`SSRF_BLOCKED: 域名 ${host} 解析到了受保护的内网/回环 IP (${address})`);
    }
  }
  return clean;
}

export async function safeExternalFetch(rawUrl: string, init?: RequestInit, label = 'URL'): Promise<Response> {
  return fetch(await assertSafeResolvedUrl(rawUrl, label), { ...init, redirect: 'error' });
}

export function validateLlmBaseUrl(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/\/+$/, '');
  if (!clean || /[\r\n\0]/.test(clean) || clean.length > 320) throw new Error('LLM Base URL 格式不合法');
  let parsed: URL;
  try { parsed = new URL(clean); } catch { throw new Error('LLM Base URL 必须是合法的 http:// 或 https:// 地址'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('LLM Base URL 仅支持 http:// 或 https:// 协议');
  if (parsed.username || parsed.password) throw new Error('LLM Base URL 禁止内嵌用户名或密码，请通过 API Key 字段单独填写');
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '0.0.0.0' || METADATA_HOSTS.has(host) || (net.isIP(host) !== 0 && isCloudMetadataIp(host))) {
    throw new Error(`SSRF_BLOCKED: 禁止将 LLM Base URL 指向受保护的云元数据或非法地址 (${host})`);
  }
  return clean;
}
