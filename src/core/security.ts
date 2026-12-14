import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const REDACT_PATTERNS: { name: string; regex: RegExp; replacement: string }[] = [
  {
    name: 'OpenAI/Anthropic Key',
    regex: /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    name: 'Google API Key',
    regex: /\b(AIza[0-9A-Za-z\-_]{25,})\b/g,
    replacement: '[REDACTED_GOOGLE_KEY]',
  },
  {
    name: 'GitHub Token',
    regex: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,})\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    name: 'Bearer Token',
    regex: /(Authorization:\s*Bearer\s+)[A-Za-z0-9._\-]{12,}/gi,
    replacement: '$1[REDACTED_TOKEN]',
  },
  {
    name: 'DB Connection Password',
    regex: /((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:)([^@\s/]+)(@)/gi,
    replacement: '$1[REDACTED_PASS]$3',
  },
  {
    name: 'PEM Private Key',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const rule of REDACT_PATTERNS) {
    out = out.replace(rule.regex, rule.replacement);
  }
  return out;
}

export function redactObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (/(secret|password|token|api[_-]?key)/i.test(k) && typeof v === 'string') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObject(v);
      }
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

const CODE_SECURITY_RULES: {
  rule: string;
  severity: 'high' | 'medium';
  scanMode: 'raw' | 'code_only';
  regex: RegExp;
  detail: string;
}[] = [
  {
    rule: 'HARDCODED_SECRET_KEY',
    severity: 'high',
    scanMode: 'raw',
    regex: /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z\-_]{30,}|ghp_[A-Za-z0-9]{30,})\b/,
    detail: '检测到疑似硬编码的第三方 API 密钥，请改用环境变量注入',
  },
  {
    rule: 'HARDCODED_PRIVATE_KEY',
    severity: 'high',
    scanMode: 'raw',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    detail: '检测到私钥 PEM 内容直接写入源码仓库',
  },
  {
    rule: 'UNSAFE_EVAL',
    severity: 'high',
    scanMode: 'code_only',
    regex: /\b(?:eval|new\s+Function)\s*\(/,
    detail: '检测到动态代码执行 (eval / new Function)，存在代码注入风险',
  },
];

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'new',
]);

/**
 * Strips comments, string literals, template text, and JS/TS regex literals from source code
 * so code-execution security checks (like `UNSAFE_EVAL`) NEVER false-positive on test assertions
 * such as `assert.ok(!/\beval\s*\(/.test(src), '禁止 eval()')` or comments.
 */
export function stripCommentsStringsAndRegex(source: string, ext = '.js'): string {
  const isHashCommentLang = ext === '.py' || ext === '.rb' || ext === '.yaml' || ext === '.yml';
  const out: string[] = [];
  const n = source.length;
  let i = 0;
  let lastSigChar = '';
  let lastWord = '';

  const canStartRegex = (): boolean => {
    if (isHashCommentLang) return false;
    if (!lastSigChar) return true;
    if ('([{:;,=!?&|+-*~%^<>'.includes(lastSigChar)) return true;
    return REGEX_PRECEDING_KEYWORDS.has(lastWord);
  };

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : '';

    // Hash line comment for Python / Ruby / YAML
    if (isHashCommentLang && ch === '#') {
      while (i < n && source[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }

    // Single-line // comment
    if (!isHashCommentLang && ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }

    // Multi-line /* ... */ comment
    if (!isHashCommentLang && ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < n) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out.push(' ', ' ');
          i += 2;
          break;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i += 1;
      }
      continue;
    }

    // Single / double quoted string literals ('...', "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(' ');
      i += 1;
      while (i < n) {
        const c = source[i]!;
        if (c === '\\') {
          out.push(' ');
          i += 1;
          if (i < n) {
            out.push(source[i] === '\n' ? '\n' : ' ');
            i += 1;
          }
          continue;
        }
        if (c === quote) {
          out.push(' ');
          i += 1;
          break;
        }
        out.push(c === '\n' ? '\n' : ' ');
        i += 1;
      }
      lastSigChar = '"';
      lastWord = '';
      continue;
    }

    // Template literals (`...`) — strip static text but preserve `${ ... }` executable expressions!
    if (ch === '`') {
      out.push(' ');
      i += 1;
      while (i < n) {
        const c = source[i]!;
        if (c === '\\') {
          out.push(' ');
          i += 1;
          if (i < n) {
            out.push(source[i] === '\n' ? '\n' : ' ');
            i += 1;
          }
          continue;
        }
        if (c === '`') {
          out.push(' ');
          i += 1;
          break;
        }
        if (c === '$' && source[i + 1] === '{') {
          out.push(' ', ' ');
          i += 2;
          let depth = 1;
          const exprStart = i;
          while (i < n && depth > 0) {
            const ec = source[i]!;
            if (ec === '{') depth += 1;
            else if (ec === '}') depth -= 1;
            if (depth > 0) i += 1;
          }
          const inner = source.slice(exprStart, i);
          out.push(stripCommentsStringsAndRegex(inner, ext));
          if (i < n && source[i] === '}') {
            out.push(' ');
            i += 1;
          }
          continue;
        }
        out.push(c === '\n' ? '\n' : ' ');
        i += 1;
      }
      lastSigChar = '`';
      lastWord = '';
      continue;
    }

    // JS/TS regex literal (/pattern/flags)
    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex()) {
      out.push(' ');
      i += 1;
      let inCharClass = false;
      while (i < n) {
        const c = source[i]!;
        if (c === '\n') {
          out.push('\n');
          i += 1;
          break;
        }
        if (c === '\\') {
          out.push(' ');
          i += 1;
          if (i < n) {
            out.push(source[i] === '\n' ? '\n' : ' ');
            i += 1;
          }
          continue;
        }
        if (c === '[') inCharClass = true;
        else if (c === ']') inCharClass = false;
        else if (c === '/' && !inCharClass) {
          out.push(' ');
          i += 1;
          while (i < n && /[a-z]/i.test(source[i]!)) {
            out.push(' ');
            i += 1;
          }
          break;
        }
        out.push(' ');
        i += 1;
      }
      lastSigChar = '/';
      lastWord = '';
      continue;
    }

    out.push(ch);
    if (/[A-Za-z0-9_$]/.test(ch)) {
      if (i > 0 && /[A-Za-z0-9_$]/.test(source[i - 1]!)) {
        lastWord += ch;
      } else {
        lastWord = ch;
      }
      lastSigChar = ch;
    } else if (!/\s/.test(ch)) {
      lastSigChar = ch;
      lastWord = '';
    }
    i += 1;
  }

  return out.join('');
}

export function scanWorkspaceSecurity(
  workspacePath: string,
  options?: { changedFilesOnly?: string[] | null }
): {
  passed: boolean;
  findings: SecurityFinding[];
} {
  const findings: SecurityFinding[] = [];
  if (!fs.existsSync(workspacePath)) {
    return { passed: true, findings };
  }
  const changedSet =
    options?.changedFilesOnly !== undefined && options?.changedFilesOnly !== null
      ? new Set(options.changedFilesOnly)
      : null;

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(workspacePath, abs);

      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }

      // Skip gitignored .env.local, flag committed plain .env containing real values
      if (entry.name === '.env') {
        if (changedSet === null || changedSet.has(rel)) {
          findings.push({
            file: rel,
            rule: 'DOTENV_IN_WORKSPACE',
            severity: 'high',
            detail: '检测到明文 .env 文件，请改用 .env.local（已 gitignore）并提供 .env.example 模板',
          });
        }
        continue;
      }
      if (entry.name === '.env.local' || entry.name === '.env.example') {
        continue;
      }

      if (changedSet !== null && !changedSet.has(rel)) {
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (
        ![
          '.ts',
          '.tsx',
          '.js',
          '.mjs',
          '.cjs',
          '.vue',
          '.py',
          '.go',
          '.rs',
          '.java',
          '.rb',
          '.json',
          '.sql',
          '.yaml',
          '.yml',
        ].includes(ext)
      ) {
        continue;
      }

      const stat = fs.statSync(abs);
      if (stat.size > 512 * 1024) continue;

      const content = fs.readFileSync(abs, 'utf8');
      let codeOnlyContent: string | null = null;
      for (const rule of CODE_SECURITY_RULES) {
        const targetText =
          rule.scanMode === 'code_only'
            ? (codeOnlyContent ?? (codeOnlyContent = stripCommentsStringsAndRegex(content, ext)))
            : content;
        if (rule.regex.test(targetText)) {
          findings.push({
            file: rel,
            rule: rule.rule,
            severity: rule.severity,
            detail: rule.detail,
          });
        }
      }
    }
  };

  walk(workspacePath);
  const hasHigh = findings.some((f) => f.severity === 'high');
  return { passed: !hasHigh, findings };
}

export function ensureWorkspaceGitignore(workspacePath: string): void {
  const gitignorePath = path.join(workspacePath, '.gitignore');
  const required = ['node_modules/', 'dist/', 'data/', '.env', '.env.local', '*.sqlite', '*.log'];
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const lines = new Set(existing.split('\n').map((l) => l.trim()).filter(Boolean));
  let changed = !fs.existsSync(gitignorePath);
  for (const item of required) {
    if (!lines.has(item)) {
      lines.add(item);
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(gitignorePath, `${[...lines].join('\n')}\n`, 'utf8');
  }
}

const ENC_PREFIX = 'ENC[aes-256-gcm:';
const ENC_V2_TAG = 'v2';

function getLegacyMasterKeyBuffer(): Buffer | null {
  const raw = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function deriveScryptMasterKey(rawMasterKey: string, salt: Buffer): Buffer {
  return crypto.scryptSync(rawMasterKey, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function encryptSecretValue(plaintext: string): string {
  const rawMaster = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (!rawMaster) return plaintext;
  const salt = crypto.randomBytes(16);
  const key = deriveScryptMasterKey(rawMaster, salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${ENC_V2_TAG}:${salt.toString('base64')}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}]`;
}

export function decryptSecretValue(stored: string): string {
  if (!stored.startsWith(ENC_PREFIX) || !stored.endsWith(']')) {
    return stored;
  }
  const rawMaster = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (!rawMaster) {
    throw new Error('检测到已加密的项目密钥，请设置环境变量 FORGEFLOW_MASTER_KEY 后重试');
  }
  const inner = stored.slice(ENC_PREFIX.length, -1);
  const parts = inner.split(':');
  if (parts.length === 5 && parts[0] === ENC_V2_TAG) {
    const salt = Buffer.from(parts[1]!, 'base64');
    const iv = Buffer.from(parts[2]!, 'base64');
    const tag = Buffer.from(parts[3]!, 'base64');
    const ciphertext = Buffer.from(parts[4]!, 'base64');
    const key = deriveScryptMasterKey(rawMaster, salt);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
  if (parts.length !== 3) {
    throw new Error('加密密钥格式损坏');
  }
  const key = getLegacyMasterKeyBuffer()!;
  const iv = Buffer.from(parts[0]!, 'base64');
  const tag = Buffer.from(parts[1]!, 'base64');
  const ciphertext = Buffer.from(parts[2]!, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function saveProjectSecret(workspacePath: string, key: string, value: string): string[] {
  const cleanKey = key.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(cleanKey)) {
    throw new Error('环境变量名不合法：仅支持大写字母、数字与下划线，且须以字母开头');
  }
  fs.mkdirSync(workspacePath, { recursive: true });
  ensureWorkspaceGitignore(workspacePath);

  const envPath = path.join(workspacePath, '.env.local');
  const current = parseEnvFile(envPath);
  current.set(cleanKey, encryptSecretValue(value));
  writeEnvFile(envPath, current);
  return [...current.keys()].sort();
}

export function deleteProjectSecret(workspacePath: string, key: string): string[] {
  const envPath = path.join(workspacePath, '.env.local');
  const current = parseEnvFile(envPath);
  current.delete(key.trim().toUpperCase());
  writeEnvFile(envPath, current);
  return [...current.keys()].sort();
}

export function listProjectSecretKeys(workspacePath: string): string[] {
  const envPath = path.join(workspacePath, '.env.local');
  return [...parseEnvFile(envPath).keys()].sort();
}

export function loadProjectEnv(workspacePath: string): Record<string, string> {
  const envPath = path.join(workspacePath, '.env.local');
  const out: Record<string, string> = {};
  for (const [k, v] of parseEnvFile(envPath).entries()) {
    out[k] = decryptSecretValue(v);
  }
  return out;
}

function parseEnvFile(filePath: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!fs.existsSync(filePath)) return map;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map.set(k, v);
  }
  return map;
}

function writeEnvFile(filePath: string, map: Map<string, string>): void {
  const lines = ['# Managed by ForgeFlow (gitignored — never committed)'];
  for (const [k, v] of [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const escaped = v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
    lines.push(`${k}="${escaped}"`);
  }
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, { mode: 0o600 });
}

// ---- Path Boundary, Symlink Guard, Subprocess Secret Isolation & SSRF Guards ----

export function isPathInsideRoot(rootDir: string, targetPath: string): boolean {
  const root = path.resolve(rootDir);
  const target = path.resolve(targetPath);
  return target === root || target.startsWith(`${root}${path.sep}`);
}

/**
 * Verifies both lexical path containment AND realpath containment (preventing symlink escapes
 * out of a workspace directory into host/container filesystems).
 */
export function isRealPathInsideRoot(rootDir: string, targetPath: string): boolean {
  if (!isPathInsideRoot(rootDir, targetPath)) return false;
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return true;

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    return false;
  }

  let probe = path.resolve(targetPath);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  try {
    if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) {
      const linkReal = fs.realpathSync(targetPath);
      if (linkReal !== realRoot && !linkReal.startsWith(`${realRoot}${path.sep}`)) {
        return false;
      }
    }
    const realProbe = fs.realpathSync(probe);
    return realProbe === realRoot || realProbe.startsWith(`${realRoot}${path.sep}`);
  } catch {
    return false;
  }
}

export function assertSafeWorkspaceRelativeWrite(
  workspacePath: string,
  rawRelPath: string,
  lockedFiles: Iterable<string> = []
): { normalized: string; absPath: string } {
  const normalized = path.normalize(rawRelPath).replace(/^(\.\.[/\\])+/, '');
  const posixRel = normalized.replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    !posixRel ||
    posixRel === '.' ||
    posixRel === '.git' ||
    posixRel.startsWith('.git/') ||
    posixRel.split('/').includes('.git')
  ) {
    throw new Error(`SECURITY_BLOCKED: 禁止直接写入受保护的 .git 元数据目录 (${rawRelPath})`);
  }

  const lowerPosix = posixRel.toLowerCase();
  for (const locked of lockedFiles) {
    const cleanLocked = path.normalize(locked).replace(/\\/g, '/').replace(/^\.\//, '');
    if (cleanLocked === posixRel || cleanLocked.toLowerCase() === lowerPosix) {
      throw new Error(`SECURITY_VIOLATION: Agent attempted to modify locked test file ${posixRel}`);
    }
  }

  const absPath = path.resolve(workspacePath, normalized);
  if (!isRealPathInsideRoot(workspacePath, absPath)) {
    throw new Error(`PATH_TRAVERSAL_BLOCKED: ${rawRelPath}`);
  }
  return { normalized: posixRel, absPath };
}

const PLATFORM_PRIVATE_ENV_KEYS = new Set([
  'FORGEFLOW_MASTER_KEY',
  'FORGEFLOW_BOOTSTRAP_TOKEN',
  'FORGEFLOW_WEBHOOK_SECRET',
  'FORGEFLOW_DEPLOY_WEBHOOK_SECRET',
  'FORGEFLOW_DEPLOY_WEBHOOK_TOKEN',
  'FORGEFLOW_DEPLOY_TOKEN',
  'FORGEFLOW_CHATOPS_TOKEN',
  'FORGEFLOW_CLOUD_DEVICE_FARM_TOKEN',
  'FORGEFLOW_DEVICE_FARM_TOKEN',
  'FORGEFLOW_VISUAL_QA_API_KEY',
]);

const HOST_CREDENTIAL_ENV_KEYS = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GITHUB_TOKEN',
  'EXPO_TOKEN',
]);

/**
 * Builds a subprocess environment stripped of ForgeFlow's own platform master keys
 * and signing secrets so untrusted project code cannot exfiltrate them.
 */
export function buildSafeSubprocessEnv(
  extra?: Record<string, string>,
  options?: { includeHostCredentials?: boolean }
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  const allowHostCreds = Boolean(options?.includeHostCredentials);
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || PLATFORM_PRIVATE_ENV_KEYS.has(k)) continue;
    if (!allowHostCreds && HOST_CREDENTIAL_ENV_KEYS.has(k)) continue;
    clean[k] = v;
  }
  if (extra) {
    Object.assign(clean, extra);
  }
  return clean;
}

export function isStrictExternalUrlPolicy(): boolean {
  if (process.env.FORGEFLOW_ALLOW_PRIVATE_URLS === 'true') return false;
  return (
    process.env.NODE_ENV === 'production' || process.env.FORGEFLOW_SSRF_STRICT === 'true'
  );
}

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
]);

function extractEmbeddedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  if (!lower.startsWith('::ffff:')) return lower;
  const rest = lower.slice(7);
  if (rest.includes('.')) return rest;
  const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hexMatch) return null;
  const hi = parseInt(hexMatch[1]!, 16);
  const lo = parseInt(hexMatch[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isCloudMetadataIp(ip: string): boolean {
  const raw = ip.toLowerCase();
  if (raw === 'fd00:ec2::254') return true;
  const v4 = extractEmbeddedIpv4(raw);
  if (!v4) return false;
  if (v4 === '0.0.0.0' || v4 === '100.100.100.200') {
    return true;
  }
  if (v4.startsWith('169.254.')) return true;
  return false;
}

function isPrivateOrLoopbackIp(ip: string): boolean {
  const raw = ip.toLowerCase();
  if (raw === '::1' || raw === '::') return true;
  if (raw.startsWith('fc') || raw.startsWith('fd') || raw.startsWith('fe80:') || raw.startsWith('100:')) {
    return true;
  }

  const v4 = extractEmbeddedIpv4(raw);
  if (!v4) return false;
  const parts = v4.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

export function validateExternalHttpUrl(rawUrl: string, label = 'URL'): string {
  const clean = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`${label} 格式不合法，必须以 http:// 或 https:// 开头`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} 仅支持 http:// 或 https:// 协议`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`SSRF_BLOCKED: ${label} 禁止在 URL 中内嵌账号密码凭据`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.has(host) || isCloudMetadataIp(host)) {
    throw new Error(`SSRF_BLOCKED: ${label} 命中云厂商元数据受保护地址 (${host})`);
  }

  if (isStrictExternalUrlPolicy()) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      (net.isIP(host) !== 0 && isPrivateOrLoopbackIp(host))
    ) {
      throw new Error(
        `SSRF_BLOCKED: 生产严格模式下禁止将 ${label} 指向内网或回环地址 (${host})；内网私有部署如需放行请设置 FORGEFLOW_ALLOW_PRIVATE_URLS=true`
      );
    }
  }
  return clean;
}

export async function assertSafeResolvedUrl(rawUrl: string, label = 'URL'): Promise<string> {
  const clean = validateExternalHttpUrl(rawUrl, label);
  const parsed = new URL(clean);
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (net.isIP(host) !== 0) {
    return clean;
  }

  let records: { address: string }[];
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    if (isStrictExternalUrlPolicy()) {
      throw new Error(`SSRF_DNS_FAILED: 无法解析外部域名 ${host}`);
    }
    return clean;
  }

  for (const rec of records) {
    if (isCloudMetadataIp(rec.address)) {
      throw new Error(
        `SSRF_BLOCKED: 域名 ${host} 解析到了云厂商元数据受保护 IP (${rec.address})`
      );
    }
    if (isStrictExternalUrlPolicy() && isPrivateOrLoopbackIp(rec.address)) {
      throw new Error(
        `SSRF_BLOCKED: 域名 ${host} 解析到了受保护的内网/回环 IP (${rec.address})`
      );
    }
  }
  return clean;
}

/**
 * Executes an outbound HTTP request after SSRF validation with HTTP redirects disabled (`redirect: 'error'`)
 * so external servers cannot bounce requests to cloud metadata or internal services via 301/302/307.
 */
export async function safeExternalFetch(
  rawUrl: string,
  init?: RequestInit,
  label = 'URL'
): Promise<Response> {
  const safeUrl = await assertSafeResolvedUrl(rawUrl, label);
  return fetch(safeUrl, {
    ...init,
    redirect: 'error',
  });
}

/**
 * Validates a custom LLM API / Ollama / vLLM Base URL configured via Web UI or env.
 * Blocks cloud metadata endpoints (169.254.169.254 / metadata.google.internal) and embedded credentials,
 * while permitting public HTTPS LLM providers and local Ollama/vLLM loopback endpoints.
 */
export function validateLlmBaseUrl(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/\/+$/, '');
  if (!clean || /[\r\n\0]/.test(clean) || clean.length > 320) {
    throw new Error('LLM Base URL 格式不合法');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('LLM Base URL 必须是合法的 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('LLM Base URL 仅支持 http:// 或 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('LLM Base URL 禁止内嵌用户名或密码，请通过 API Key 字段单独填写');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    (net.isIP(host) !== 0 && isCloudMetadataIp(host))
  ) {
    throw new Error(`SSRF_BLOCKED: 禁止将 LLM Base URL 指向受保护的云元数据或非法地址 (${host})`);
  }
  return clean;
}
