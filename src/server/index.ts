import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { getRequestListener } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { canManageUsers, canWriteProjects, TeamAuthService } from '../core/auth.js';
import { ForgeFlowDB } from '../core/db.js';
import { PipelineOrchestrator } from '../core/orchestrator.js';
import { createPostgresControlPlaneAdapter, type PostgresControlPlaneAdapter } from '../core/postgres-adapter.js';
import { LivePreviewManager } from '../core/preview-manager.js';
import { RunnerRegistry } from '../core/runners/registry.js';
import { isPathInsideRoot } from '../core/security.js';
import { resolveControlPlaneStorageConfig } from '../core/storage-port.js';
import type { FastAutoFixConfig, PipelineStreamEvent, ProjectRecord } from '../core/types.js';
import { ProductionWatchdog } from '../core/watchdog.js';
import { closePlaywrightBrowserPool } from '../core/web-browser-verifier.js';
import {
  ApiRateLimiter, checkPreviewIsolationAndCsrf, getClientIp, hardenControlPlaneServerSockets,
  HTML_CSP_HEADER, HttpError, isHttpsRequest, LoginRateLimiter, MAX_JSON_BODY_BYTES,
  MAX_SSE_CLIENT_BUFFER_BYTES, MIME_TYPES, resolveRepoRootDir, sanitizeServerErrorMessage,
  SECURITY_HEADERS, sendJson,
} from './http-helpers.js';
import { registerPublicAndAuthRoutes } from './routes/auth-routes.js';
import type { AppEnv, ServerRouteDeps } from './routes/context.js';
import { registerDesignRoutes } from './routes/design-routes.js';
import { registerOpsRoutes } from './routes/ops-routes.js';
import { registerProjectAndRunRoutes } from './routes/project-routes.js';
import { registerReleaseRoutes } from './routes/release-routes.js';

export interface ServerApp {
  server: http.Server;
  db: ForgeFlowDB;
  orchestrator: PipelineOrchestrator;
  watchdog: ProductionWatchdog;
  previewManager: LivePreviewManager;
  runners: RunnerRegistry;
  auth: TeamAuthService;
  gracefulShutdown: (signalName?: string) => Promise<void>;
}

export function createForgeFlowServer(options?: {
  dbPath?: string;
  workspacesRoot?: string;
  staticDir?: string;
  enforceTeamAuth?: boolean;
  maxConcurrency?: number;
  maxBodyBytes?: number;
  desktopToken?: string | null;
}): ServerApp {
  const rootDir = resolveRepoRootDir();
  const dataDir = process.env.FORGEFLOW_DATA_DIR?.trim() ? path.resolve(process.env.FORGEFLOW_DATA_DIR.trim()) : null;
  const dbPath = options?.dbPath ?? (dataDir ? path.join(dataDir, 'forgeflow.sqlite') : path.join(rootDir, 'data/forgeflow.sqlite'));
  const workspacesRoot = options?.workspacesRoot ?? (dataDir ? path.join(dataDir, 'workspaces') : path.join(rootDir, 'data/workspaces'));
  const staticDir = options?.staticDir ?? path.join(rootDir, 'dist/web');
  const enforceTeamAuth = options?.enforceTeamAuth ?? process.env.FORGEFLOW_AUTH_MODE === 'team';
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_JSON_BODY_BYTES;
  const desktopToken = (options?.desktopToken !== undefined ? options.desktopToken : process.env.FORGEFLOW_DESKTOP_TOKEN)?.trim() || null;

  const DESKTOP_COOKIE_NAME = 'ff_desktop_token';
  const safeTokenEquals = (provided: string | null | undefined, expected: string): boolean => {
    if (!provided) return false;
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const readCookieValue = (cookieHeader: string | undefined, name: string): string | null => {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
    }
    return null;
  };
  const isDesktopTokenAuthorized = (req: http.IncomingMessage): boolean => {
    if (!desktopToken) return true;
    const hdr = req.headers['x-desktop-token'];
    const headerVal = Array.isArray(hdr) ? hdr[0] : hdr;
    if (safeTokenEquals(headerVal?.trim(), desktopToken)) return true;
    const cookieVal = readCookieValue(req.headers.cookie, DESKTOP_COOKIE_NAME);
    return safeTokenEquals(cookieVal, desktopToken);
  };

  const db = new ForgeFlowDB(dbPath);
  const auth = new TeamAuthService(db, enforceTeamAuth);
  const runners = new RunnerRegistry({
    getRuntimeConfig: (id) => db.getRunnerConfig(id),
    autoProbeOllama: process.env.VITEST !== 'true',
  });
  const orchestrator = new PipelineOrchestrator(db, runners, workspacesRoot, { maxConcurrency: options?.maxConcurrency });
  const watchdog = new ProductionWatchdog(db, orchestrator);
  const previewManager = new LivePreviewManager();
  let pgAdapter: PostgresControlPlaneAdapter | null = null;
  if (resolveControlPlaneStorageConfig().driver === 'postgresql') {
    void createPostgresControlPlaneAdapter().then(async (a) => { pgAdapter = a; await a.bootstrapSchema().catch(() => {}); });
  }
  orchestrator.setWatchdogStatusProvider((id) => watchdog.getStatus(id));
  orchestrator.setPreviewManager(previewManager);
  watchdog.start();
  const loginLimiter = new LoginRateLimiter();
  const apiLimiter = new ApiRateLimiter();
  const apiRateLimitMax = Math.max(60, Number(process.env.FORGEFLOW_API_RATE_LIMIT_MAX ?? 600) || 600);
  const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt']);
  interface StaticCacheEntry {
    mtimeMs: number;
    size: number;
    rawBuf: Buffer;
    gzipBuf: Buffer | null;
    brBuf: Buffer | null;
    etag: string;
  }
  const staticCache = new Map<string, StaticCacheEntry>();
  const getStaticEntry = async (absPath: string, ext: string): Promise<StaticCacheEntry | null> => {
    const st = await fs.promises.stat(absPath).catch(() => null);
    if (!st || !st.isFile()) return null;
    const hit = staticCache.get(absPath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      staticCache.delete(absPath);
      staticCache.set(absPath, hit);
      return hit;
    }
    const rawBuf = await fs.promises.readFile(absPath);
    const etag = `W/"${crypto.createHash('sha1').update(rawBuf).digest('base64url')}"`;
    const shouldCompress = rawBuf.length >= 512 && COMPRESSIBLE_EXT.has(ext);
    const brBuf = shouldCompress ? zlib.brotliCompressSync(rawBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : null;
    const gzipBuf = shouldCompress ? zlib.gzipSync(rawBuf, { level: 6 }) : null;
    if (staticCache.size >= 128) {
      const oldest = staticCache.keys().next().value;
      if (oldest !== undefined) staticCache.delete(oldest);
    }
    const entry: StaticCacheEntry = { mtimeMs: st.mtimeMs, size: st.size, rawBuf, gzipBuf, brBuf, etag };
    staticCache.set(absPath, entry);
    return entry;
  };
  db.pruneExpiredSessions();
  db.pruneOldAuditEvents();
  orchestrator.recoverInterruptedRuns();

  const enableLease = process.env.VITEST !== 'true';
  const leasePath = path.join(db.getDataDir(), 'engine-lease.json');
  const writeEngineLease = () => {
    if (!enableLease) return;
    try {
      fs.writeFileSync(leasePath, JSON.stringify({ pid: process.pid, updatedAt: Date.now() }), 'utf8');
    } catch { /* ignore */ }
  };
  const clearEngineLease = () => {
    if (!enableLease) return;
    try {
      if (!fs.existsSync(leasePath)) return;
      const cur = JSON.parse(fs.readFileSync(leasePath, 'utf8')) as { pid?: number };
      if (cur?.pid === process.pid) fs.unlinkSync(leasePath);
    } catch { /* ignore */ }
  };
  writeEngineLease();
  const leaseTimer = enableLease ? setInterval(writeEngineLease, 5_000) : null;
  leaseTimer?.unref();

  const sseClients = new Set<ServerResponse>();
  const onStream = (event: PipelineStreamEvent) => {
    const payload = `event: pipeline\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) { sseClients.delete(client); continue; }
      if (client.writableLength > MAX_SSE_CLIENT_BUFFER_BYTES) {
        if (event.type === 'log_chunk') continue;
        if (client.writableLength > MAX_SSE_CLIENT_BUFFER_BYTES * 4) { client.destroy(); sseClients.delete(client); continue; }
      }
      client.write(payload);
    }
  };
  orchestrator.on('stream', onStream);

  let ticks = 0;
  const sseHeartbeat = setInterval(() => {
    if (++ticks % 30 === 0) db.pruneExpiredSessions();
    if (ticks % 180 === 0) db.pruneOldAuditEvents();
    for (const c of sseClients) {
      if (c.writableEnded || c.destroyed) sseClients.delete(c);
      else c.write(': ping\n\n');
    }
  }, 20_000);
  sseHeartbeat.unref();

  const app = new Hono<AppEnv>();
  const json = (c: Context<AppEnv>, body: unknown, status: ContentfulStatusCode = 200, extra?: Record<string, string>) => {
    const hsts = isHttpsRequest(c.env.incoming) ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {};
    for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...hsts, 'cache-control': 'no-store', ...extra })) c.header(k, v);
    return c.json(body, status);
  };

  const deps: ServerRouteDeps = {
    db, auth, runners, orchestrator, watchdog, previewManager, loginLimiter, maxBodyBytes,
    getPgAdapter: () => pgAdapter,
    json,
    needWrite: (c, msg) => { if (!canWriteProjects(c.get('actor').role)) throw new HttpError(403, msg); },
    needAdmin: (c, msg) => { if (!canManageUsers(c.get('actor').role)) throw new HttpError(403, msg); },
    needProject: (id): ProjectRecord => { const p = db.getProject(id); if (!p) throw new HttpError(404, 'Project not found'); return p; },
    slugForRun: (runId) => { const run = db.getRun(runId); return (run ? db.getProject(run.projectId)?.slug : null) || runId.slice(0, 8); },
    runnersPayload: () => {
      const saved = db.getAppSetting<Partial<FastAutoFixConfig>>('fast_autofix_config');
      const fastAutoFix: FastAutoFixConfig = {
        enabled: Boolean(saved?.enabled),
        runnerId: typeof saved?.runnerId === 'string' && saved.runnerId.trim() ? saved.runnerId.trim() : null,
        model: typeof saved?.model === 'string' && saved.model.trim() ? saved.model.trim().slice(0, 120) : null,
      };
      return { configs: runners.listConfigurableSummaries(), runners: runners.listInfo(), detectedOllamaModels: runners.getDetectedOllamaModels(), fastAutoFix };
    },
  };

  app.use('/api/*', async (c, next) => {
    if (desktopToken && c.req.path !== '/api/health' && !isDesktopTokenAuthorized(c.env.incoming)) {
      return json(c, { error: '桌面端本地会话凭证无效' }, 401);
    }
    const blocked = checkPreviewIsolationAndCsrf(c.env.incoming, c.req.method, c.req.path);
    if (blocked) return json(c, { error: blocked }, 403);
    if (c.req.path !== '/api/health' && c.req.path !== '/api/events') {
      const ip = getClientIp(c.env.incoming);
      const rl = apiLimiter.checkAndHit(ip, apiRateLimitMax, 60_000);
      if (!rl.allowed) {
        return json(c, { error: '请求过于频繁，请稍后重试' }, 429, { 'retry-after': String(rl.retryAfterSec) });
      }
    }
    await next();
  });

  const api = new Hono<AppEnv>();
  api.use('*', async (c, next) => {
    const actor = auth.authenticate(c.env.incoming);
    if (!actor) return json(c, { error: '未登录或会话已过期，请先登录团队账号' }, 401);
    c.set('actor', actor);
    c.set('actorTag', `${actor.username} (${actor.role})`);
    await next();
  });

  registerPublicAndAuthRoutes(app, api, deps);
  registerProjectAndRunRoutes(api, deps);
  registerDesignRoutes(api, deps);
  registerOpsRoutes(api, deps);
  registerReleaseRoutes(api, deps);
  api.all('*', (c) => json(c, { error: `Unknown API route: ${c.req.method} ${c.req.path}` }, 404));
  app.route('/api', api);

  app.all('*', async (c) => {
    if (fs.existsSync(staticDir)) {
      const rel = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
      const candidate = path.resolve(staticDir, rel);
      const candidateIsFile = isPathInsideRoot(staticDir, candidate)
        && Boolean(await fs.promises.stat(candidate).then((s) => s.isFile()).catch(() => false));
      const target = candidateIsFile ? candidate : path.join(staticDir, 'index.html');
      const ext = path.extname(target).toLowerCase();
      const entry = await getStaticEntry(target, ext);
      if (entry) {
        const hsts: Record<string, string> = isHttpsRequest(c.env.incoming) ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {};
        const isHashedAsset = candidateIsFile && c.req.path.startsWith('/assets/');
        const cacheControl = isHashedAsset ? 'public, max-age=31536000, immutable' : ext === '.html' ? 'no-cache' : 'public, max-age=3600';
        const headers: Record<string, string> = {
          ...SECURITY_HEADERS,
          ...hsts,
          'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
          etag: entry.etag,
          'cache-control': cacheControl,
          vary: 'Accept-Encoding',
        };
        if (ext === '.html') headers['content-security-policy'] = HTML_CSP_HEADER;
        const inm = c.req.header('if-none-match')?.trim();
        if (inm && (inm === entry.etag || inm === entry.etag.replace(/^W\//, ''))) {
          return new Response(null, { status: 304, headers });
        }
        const acceptEnc = String(c.req.header('accept-encoding') ?? '').toLowerCase();
        if (entry.brBuf && /\bbr\b/.test(acceptEnc)) {
          headers['content-encoding'] = 'br';
          headers['content-length'] = String(entry.brBuf.length);
          return new Response(new Uint8Array(entry.brBuf), { status: 200, headers });
        }
        if (entry.gzipBuf && /\bgzip\b/.test(acceptEnc)) {
          headers['content-encoding'] = 'gzip';
          headers['content-length'] = String(entry.gzipBuf.length);
          return new Response(new Uint8Array(entry.gzipBuf), { status: 200, headers });
        }
        headers['content-length'] = String(entry.rawBuf.length);
        return new Response(new Uint8Array(entry.rawBuf), { status: 200, headers });
      }
    }
    return json(c, {
      name: 'ForgeFlow Cloud & Team API Server',
      hint: 'Run `pnpm dev` for Vite UI at http://127.0.0.1:5178 or `pnpm build && pnpm start` to serve built UI.',
    });
  });

  const classifyErrorStatus = (err: unknown): ContentfulStatusCode => {
    const msg = err instanceof Error ? err.message : '';
    if (/^(?:NOT_FOUND|Project not found|Run not found|File not found|成员不存在)/i.test(msg)) return 404;
    if (
      err instanceof TypeError
      || err instanceof ReferenceError
      || err instanceof RangeError
      || err instanceof URIError
      || err instanceof EvalError
    ) return 500;
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && /^(?:E(?:NOENT|ACCES|PERM|MFILE|NFILE|NOSPC|ISDIR|NOTDIR|CONN|PIPE|ADDR|TIMEDOUT)|SQLITE_|ERR_)/i.test(code)) {
      return 500;
    }
    return 400;
  };

  app.onError((err, c) => {
    if (err instanceof HttpError) return json(c, { error: sanitizeServerErrorMessage(err) }, err.status as ContentfulStatusCode);
    const status = classifyErrorStatus(err);
    return json(c, { error: sanitizeServerErrorMessage(err) }, status);
  });

  const honoListener = getRequestListener(app.fetch);
  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    if (rawUrl.includes('\0') || /(?:^|[/\\])\.\.(?:[/\\]|$)|%2e%2e/i.test(rawUrl)) {
      return sendJson(res, 400, { error: 'PATH_TRAVERSAL_BLOCKED: 非法请求路径' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const method = req.method ?? 'GET', pathname = url.pathname;
    try {
      if (desktopToken && method === 'GET' && pathname === '/desktop-auth') {
        const provided = url.searchParams.get('token');
        if (!safeTokenEquals(provided, desktopToken)) {
          return sendJson(res, 403, { error: 'Invalid desktop auth token' });
        }
        const nextParam = url.searchParams.get('next') ?? '/';
        const safeNext = nextParam.startsWith('/') && !nextParam.startsWith('//') ? nextParam : '/';
        res.writeHead(302, {
          ...SECURITY_HEADERS,
          'cache-control': 'no-store',
          'set-cookie': `${DESKTOP_COOKIE_NAME}=${encodeURIComponent(desktopToken)}; HttpOnly; SameSite=Strict; Path=/`,
          location: safeNext,
        });
        res.end();
        return;
      }

      const previewMatch = pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
      if (previewMatch) {
        if (desktopToken && method !== 'OPTIONS' && !isDesktopTokenAuthorized(req)) {
          return sendJson(res, 401, { error: '桌面端本地会话凭证无效' });
        }
        const runId = decodeURIComponent(previewMatch[1]!);
        const actor = auth.isTeamAuthActive() && method !== 'OPTIONS' ? auth.authenticate(req) : null;
        if (auth.isTeamAuthActive() && method !== 'OPTIONS' && !actor && !previewManager.hasValidPreviewAccessKey(runId, req)) {
          return sendJson(res, 401, { error: '请先登录团队账号后再访问实时预览环境' });
        }
        if (!previewMatch[2]) {
          res.writeHead(302, { location: `/preview/${encodeURIComponent(runId)}/` });
          res.end();
          return;
        }
        const subPath = `${previewMatch[2]}${url.search}`;
        const isHtmlNav = String(req.headers.accept ?? '').includes('text/html') || req.headers['sec-fetch-mode'] === 'navigate';
        const canBootPreview = !auth.isTeamAuthActive() || (actor !== null && actor.role !== 'viewer');
        if (
          method === 'GET'
          && (previewMatch[2] === '/' || previewMatch[2] === '/index.html')
          && isHtmlNav
          && canBootPreview
          && !previewManager.getStatus(runId)
          && !previewManager.wasExplicitlyStopped(runId)
        ) {
          try { await orchestrator.startPreviewForRun(runId); } catch { /* fall through to 404 */ }
        }
        return previewManager.proxyHttpRequest(runId, subPath, req, res);
      }

      if (method === 'GET' && (pathname === '/api/events' || /^\/api\/runs\/[^/]+\/(?:download|export-terminal)$/.test(pathname))) {
        if (desktopToken && !isDesktopTokenAuthorized(req)) {
          return sendJson(res, 401, { error: '桌面端本地会话凭证无效' });
        }
        const blocked = checkPreviewIsolationAndCsrf(req, method, pathname);
        if (blocked) return sendJson(res, 403, { error: blocked });
        const actor = auth.authenticate(req);
        if (!actor) return sendJson(res, 401, { error: '未登录或会话已过期，请先登录团队账号' });
        if (pathname === '/api/events') {
          req.setTimeout(0);
          res.setTimeout(0);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          req.socket?.setNoDelay?.(true);
          res.flushHeaders?.();
          res.write(`retry: 2000\nevent: connected\ndata: ${JSON.stringify({ ok: true, actor: `${actor.username} (${actor.role})` })}\n\n`);
          sseClients.add(res);
          const cleanup = () => { sseClients.delete(res); };
          req.on('close', cleanup); req.on('error', cleanup); res.on('error', cleanup);
          return;
        }
        const m = pathname.match(/^\/api\/runs\/([^/]+)\/(download|export-terminal)$/)!;
        const runId = decodeURIComponent(m[1]!);
        if (m[2] === 'download') await orchestrator.streamWorkspaceArchive(runId, res, SECURITY_HEADERS);
        else await orchestrator.streamTerminalExportArchive(runId, res, SECURITY_HEADERS);
        return;
      }

      await honoListener(req, res);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: sanitizeServerErrorMessage(err) });
      sendJson(res, classifyErrorStatus(err), { error: sanitizeServerErrorMessage(err) });
    }
  });
  hardenControlPlaneServerSockets(server);

  server.on('close', () => {
    clearInterval(sseHeartbeat); if (leaseTimer) clearInterval(leaseTimer); clearEngineLease();
    watchdog.stop(); void previewManager.stopAll(); void closePlaywrightBrowserPool();
    orchestrator.off('stream', onStream);
    for (const c of sseClients) c.end();
    sseClients.clear();
  });

  const gracefulShutdown = async (signalName = 'SIGTERM'): Promise<void> => {
    if (leaseTimer) clearInterval(leaseTimer);
    clearEngineLease();
    watchdog.stop(); await previewManager.stopAll(); await closePlaywrightBrowserPool(); await orchestrator.shutdown(signalName);
    await new Promise<void>((resolve) => {
      if (!server.listening) return resolve();
      const t = setTimeout(resolve, 5000); t.unref();
      server.close(() => { clearTimeout(t); resolve(); });
    });
    await pgAdapter?.close().catch(() => {});
    try { db.close(); } catch { /* ignore double close */ }
  };

  return { server, db, orchestrator, watchdog, previewManager, runners, auth, gracefulShutdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rawPort = process.env.PORT?.trim();
  const port = rawPort !== undefined && rawPort !== '' ? Number(rawPort) : 4318;
  const host = process.env.FORGEFLOW_HOST?.trim() || '0.0.0.0';
  const app = createForgeFlowServer();
  app.server.listen(Number.isFinite(port) ? port : 4318, host, () => {
    const addr = app.server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`[forgeflow] Cloud & Team Server listening on http://${host}:${actualPort}`);
    console.log(`[forgeflow] READY ${JSON.stringify({ host, port: actualPort })}`);
  });
  let shuttingDown = false;
  const triggerShutdown = (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[forgeflow] Received ${sig}, draining runs and closing SQLite cleanly...`);
    void app.gracefulShutdown(sig).finally(() => process.exit(0));
  };
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => triggerShutdown(sig));
  }
  const parentPid = Number(process.env.FORGEFLOW_PARENT_PID ?? 0);
  if (Number.isInteger(parentPid) && parentPid > 1) {
    const parentWatch = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        clearInterval(parentWatch);
        triggerShutdown('PARENT_EXIT');
      }
    }, 2_500);
    parentWatch.unref();
  }
}
