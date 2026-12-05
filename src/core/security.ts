import crypto from 'node:crypto';
import fs from 'node:fs';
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
  regex: RegExp;
  detail: string;
}[] = [
  {
    rule: 'HARDCODED_SECRET_KEY',
    severity: 'high',
    regex: /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z\-_]{30,}|ghp_[A-Za-z0-9]{30,})\b/,
    detail: '检测到疑似硬编码的第三方 API 密钥，请改用环境变量注入',
  },
  {
    rule: 'HARDCODED_PRIVATE_KEY',
    severity: 'high',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    detail: '检测到私钥 PEM 内容直接写入源码仓库',
  },
  {
    rule: 'UNSAFE_EVAL',
    severity: 'high',
    regex: /\b(?:eval|new\s+Function)\s*\(/,
    detail: '检测到动态代码执行 (eval / new Function)，存在代码注入风险',
  },
];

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
      for (const rule of CODE_SECURITY_RULES) {
        if (rule.regex.test(content)) {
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

function getMasterKeyBuffer(): Buffer | null {
  const raw = process.env.FORGEFLOW_MASTER_KEY?.trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptSecretValue(plaintext: string): string {
  const key = getMasterKeyBuffer();
  if (!key) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}]`;
}

export function decryptSecretValue(stored: string): string {
  if (!stored.startsWith(ENC_PREFIX) || !stored.endsWith(']')) {
    return stored;
  }
  const key = getMasterKeyBuffer();
  if (!key) {
    throw new Error('检测到已加密的项目密钥，请设置环境变量 FORGEFLOW_MASTER_KEY 后重试');
  }
  const inner = stored.slice(ENC_PREFIX.length, -1);
  const parts = inner.split(':');
  if (parts.length !== 3) {
    throw new Error('加密密钥格式损坏');
  }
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
