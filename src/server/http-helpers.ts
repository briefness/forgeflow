import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Context } from 'hono';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export const MAX_JSON_BODY_BYTES = 1024 * 1024;
export const LOGIN_WINDOW_MS = 5 * 60_000;
export const LOGIN_MAX_ATTEMPTS = 10;
export const LOGIN_MAX_IP_ATTEMPTS = 30;
export const MAX_SSE_CLIENT_BUFFER_BYTES = 512 * 1024;

export class LoginRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  private prune(now: number): void {
    if (this.buckets.size <= 500) return;
    for (const [k, list] of this.buckets) {
      const fresh = list.filter((ts) => now - ts < LOGIN_WINDOW_MS);
      if (fresh.length) this.buckets.set(k, fresh);
      else this.buckets.delete(k);
    }
    while (this.buckets.size > 4000) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }

  check(key: string, maxAttempts = LOGIN_MAX_ATTEMPTS): void {
    const now = Date.now();
    this.prune(now);
    const recent = (this.buckets.get(key) ?? []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
    if (recent.length >= maxAttempts) throw new HttpError(429, '登录尝试过于频繁，请 5 分钟后再试');
    if (recent.length) this.buckets.set(key, recent);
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

export class ApiRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  private prune(now: number, windowMs: number): void {
    if (this.buckets.size <= 1000) return;
    for (const [k, list] of this.buckets) {
      const fresh = list.filter((ts) => now - ts < windowMs);
      if (fresh.length) this.buckets.set(k, fresh);
      else this.buckets.delete(k);
    }
    while (this.buckets.size > 4000) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }

  checkAndHit(key: string, maxRequests: number, windowMs = 60_000): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    this.prune(now, windowMs);
    const recent = (this.buckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      this.buckets.set(key, recent);
      return { allowed: false, retryAfterSec };
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return { allowed: true, retryAfterSec: 0 };
  }
}

export function isHttpsRequest(req: IncomingMessage): boolean {
  return (
    process.env.FORGEFLOW_COOKIE_SECURE === 'true' ||
    (process.env.FORGEFLOW_TRUST_PROXY === 'true' && String(req.headers['x-forwarded-proto'] ?? '').toLowerCase() === 'https')
  );
}

export function hardenControlPlaneServerSockets(server: http.Server): http.Server {
  server.keepAliveTimeout = 10_000;
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
  server.maxHeadersCount = 64;
  server.maxRequestsPerSocket = 2000;
  if (server.listenerCount('clientError') === 0) {
    server.on('clientError', (_err, socket) => {
      if (socket && socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      else socket?.destroy();
    });
  }
  return server;
}

export function sanitizeServerErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Internal server error');
  const firstLine = raw.split(/\r?\n\s+at\s+/)[0] ?? 'Internal server error';
  if (process.env.NODE_ENV === 'production') {
    return firstLine
      .replace(/(?:\/Users\/|\/home\/|\/var\/|\/opt\/|\/app\/|file:\/\/\/)[^\s:)"']+/g, '[path]')
      .replace(/[A-Za-z]:\\[^\s:)"']+/g, '[path]');
  }
  return firstLine;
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
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'", "object-src 'none'",
  "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
].join('; ');

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export const sanitizeDownloadFilename = (name: string): string =>
  name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'download';

export function sendJson(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}

export function cacheableResponse(c: Context, buf: Buffer, headers: Record<string, string>): Response {
  const etag = `"${crypto.createHash('sha1').update(buf).digest('base64url')}"`;
  const finalHeaders: Record<string, string> = {
    ...SECURITY_HEADERS,
    ...headers,
    etag,
    'cache-control': headers['cache-control'] ?? 'private, no-cache',
  };
  if (c.req.header('if-none-match')?.trim() === etag) {
    return new Response(null, { status: 304, headers: finalHeaders });
  }
  finalHeaders['content-length'] = String(buf.length);
  return new Response(new Uint8Array(buf), { status: 200, headers: finalHeaders });
}

export function buildSessionCookie(req: IncomingMessage, value: string, maxAgeSeconds: number): string {
  return `ff_session=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${isHttpsRequest(req) ? '; Secure' : ''}`;
}

export function getClientIp(req: IncomingMessage): string {
  if (process.env.FORGEFLOW_TRUST_PROXY === 'true') {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0]!.trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export async function readJsonBody<T>(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if ((total += buf.length) > maxBytes) {
      throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024)} KB）`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try { return JSON.parse(raw) as T; } catch { throw new HttpError(400, '请求体不是合法的 JSON 格式'); }
}

export async function readContextJson<T>(c: Context, maxBytes = MAX_JSON_BODY_BYTES): Promise<T> {
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > maxBytes) throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024)} KB）`);
  const stream = c.req.raw.body;
  if (!stream) return {} as T;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((total += value.byteLength) > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024)} KB）`);
    }
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try { return JSON.parse(raw) as T; } catch { throw new HttpError(400, '请求体不是合法的 JSON 格式'); }
}

export function resolveRepoRootDir(): string {
  if (process.env.FORGEFLOW_ROOT_DIR?.trim()) return path.resolve(process.env.FORGEFLOW_ROOT_DIR.trim());
  const twoUp = path.resolve(import.meta.dirname, '../..');
  return fs.existsSync(path.join(twoUp, 'package.json')) ? twoUp : path.resolve(import.meta.dirname, '../../..');
}

export function checkPreviewIsolationAndCsrf(req: IncomingMessage, method: string, pathname: string): string | null {
  const originHeader = String(req.headers.origin ?? '').trim();
  if (originHeader.toLowerCase() === 'null') {
    return 'PREVIEW_ISOLATION_BLOCKED: 实时预览沙箱禁止调用 ForgeFlow 平台管理 API';
  }
  const referer = String(req.headers.referer ?? '').trim();
  if (referer) {
    try {
      if (new URL(referer, 'http://127.0.0.1').pathname.startsWith('/preview/')) {
        return 'PREVIEW_ISOLATION_BLOCKED: 实时预览沙箱禁止调用 ForgeFlow 平台管理 API';
      }
    } catch { /* ignore malformed referer */ }
  }
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || pathname === '/api/chatops/webhook') {
    return null;
  }
  const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return 'CSRF_BLOCKED: 拒绝跨站状态修改请求';
  }
  if (!originHeader) return null;
  let originHost = '__invalid__', originHostname = '';
  try {
    const parsed = new URL(originHeader);
    originHost = parsed.host.toLowerCase();
    originHostname = parsed.hostname.toLowerCase();
  } catch { /* keep __invalid__ */ }
  const fwdHost = process.env.FORGEFLOW_TRUST_PROXY === 'true'
    ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim().toLowerCase() || ''
    : '';
  const expectedHost = fwdHost || String(req.headers.host ?? '').trim().toLowerCase();
  const isLoop = (h: string) => h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
  const remote = req.socket.remoteAddress ?? '';
  const isLocalProxy =
    (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1') &&
    req.headers['x-forgeflow-request'] === '1' &&
    isLoop(originHostname) && isLoop(expectedHost.split(':')[0] ?? '');
  if (expectedHost && originHost !== expectedHost && !isLocalProxy) {
    return 'CSRF_BLOCKED: Origin 与当前服务 Host 不匹配';
  }
  return null;
}
