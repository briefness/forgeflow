/**
 * Hardened HTTP Server Primitives, Security Headers & Rate Limiter (`src/server/http-helpers.ts`).
 * Extracted from `src/server/index.ts` for modular maintainability and direct unit testability.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MiB
export const LOGIN_WINDOW_MS = 5 * 60_000;
export const LOGIN_MAX_ATTEMPTS = 10;
export const LOGIN_MAX_IP_ATTEMPTS = 30;
export const MAX_SSE_CLIENT_BUFFER_BYTES = 512 * 1024;

export class LoginRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  private prune(now: number): void {
    if (this.buckets.size <= 500) return;
    for (const [k, list] of this.buckets.entries()) {
      const fresh = list.filter((ts) => now - ts < LOGIN_WINDOW_MS);
      if (fresh.length === 0) this.buckets.delete(k);
      else this.buckets.set(k, fresh);
    }
    while (this.buckets.size > 4000) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  check(key: string, maxAttempts = LOGIN_MAX_ATTEMPTS): void {
    const now = Date.now();
    this.prune(now);
    const recent = (this.buckets.get(key) ?? []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
    if (recent.length >= maxAttempts) {
      throw new HttpError(429, '登录尝试过于频繁，请 5 分钟后再试');
    }
    if (recent.length > 0) this.buckets.set(key, recent);
    else this.buckets.delete(key);
  }

  recordFailure(key: string): void {
    const now = Date.now();
    this.prune(now);
    const recent = (this.buckets.get(key) ?? []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
    recent.push(now);
    this.buckets.set(key, recent);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=()',
  'cross-origin-opener-policy': 'same-origin-allow-popups',
  'cross-origin-resource-policy': 'same-origin',
};

export const HTML_CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

export function sanitizeDownloadFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'download';
}

export function sendCacheableBuffer(
  req: IncomingMessage,
  res: ServerResponse,
  buf: Buffer,
  headers: Record<string, string>
): void {
  const etag = `"${crypto.createHash('sha1').update(buf).digest('base64url')}"`;
  const finalHeaders: Record<string, string> = {
    ...headers,
    etag,
    'cache-control': headers['cache-control'] ?? 'private, no-cache',
  };
  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
    res.writeHead(304, finalHeaders);
    res.end();
    return;
  }
  finalHeaders['content-length'] = String(buf.length);
  res.writeHead(200, finalHeaders);
  res.end(buf);
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(JSON.stringify(body));
}

export function buildSessionCookie(req: IncomingMessage, value: string, maxAgeSeconds: number): string {
  const trustProxy = process.env.FORGEFLOW_TRUST_PROXY === 'true';
  const isHttps =
    process.env.FORGEFLOW_COOKIE_SECURE === 'true' ||
    (trustProxy && String(req.headers['x-forwarded-proto'] ?? '').toLowerCase() === 'https');
  const securePart = isHttps ? '; Secure' : '';
  return `ff_session=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${securePart}`;
}

export function getClientIp(req: IncomingMessage): string {
  if (process.env.FORGEFLOW_TRUST_PROXY === 'true') {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0]!.trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export async function readJsonBody<T>(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024)} KB）`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, '请求体不是合法的 JSON 格式');
  }
}

export function resolveRepoRootDir(): string {
  if (process.env.FORGEFLOW_ROOT_DIR?.trim()) {
    return path.resolve(process.env.FORGEFLOW_ROOT_DIR.trim());
  }
  const twoUp = path.resolve(import.meta.dirname, '../..');
  if (fs.existsSync(path.join(twoUp, 'package.json'))) {
    return twoUp;
  }
  return path.resolve(import.meta.dirname, '../../..');
}
