import fs from 'node:fs';
import http, { type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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
import type { PipelineStreamEvent, ProjectRecord } from '../core/types.js';
import { ProductionWatchdog } from '../core/watchdog.js';
import {
  checkPreviewIsolationAndCsrf, HTML_CSP_HEADER, HttpError, LoginRateLimiter,
  MAX_JSON_BODY_BYTES, MAX_SSE_CLIENT_BUFFER_BYTES, MIME_TYPES, resolveRepoRootDir,
  SECURITY_HEADERS, sendJson,
} from './http-helpers.js';
import { registerPublicAndAuthRoutes } from './routes/auth-routes.js';
import type { AppEnv, ServerRouteDeps } from './routes/context.js';
import { registerDesignRoutes } from './routes/design-routes.js';
import { registerOpsRoutes } from './routes/ops-routes.js';
import { registerProjectAndRunRoutes } from './routes/project-routes.js';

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
}): ServerApp {
  const rootDir = resolveRepoRootDir();
  const dbPath = options?.dbPath ?? path.join(rootDir, 'data/forgeflow.sqlite');
  const workspacesRoot = options?.workspacesRoot ?? path.join(rootDir, 'data/workspaces');
  const staticDir = options?.staticDir ?? path.join(rootDir, 'dist/web');
  const enforceTeamAuth = options?.enforceTeamAuth ?? process.env.FORGEFLOW_AUTH_MODE === 'team';
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_JSON_BODY_BYTES;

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
  db.pruneExpiredSessions();
  orchestrator.recoverInterruptedRuns();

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
    for (const c of sseClients) {
      if (c.writableEnded || c.destroyed) sseClients.delete(c);
      else c.write(': ping\n\n');
    }
  }, 20_000);
  sseHeartbeat.unref();

  const app = new Hono<AppEnv>();
  const json = (c: Context<AppEnv>, body: unknown, status: ContentfulStatusCode = 200, extra?: Record<string, string>) => {
    for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, 'cache-control': 'no-store', ...extra })) c.header(k, v);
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
    runnersPayload: () => ({ configs: runners.listConfigurableSummaries(), runners: runners.listInfo(), detectedOllamaModels: runners.getDetectedOllamaModels() }),
  };

  app.use('/api/*', async (c, next) => {
    const blocked = checkPreviewIsolationAndCsrf(c.env.incoming, c.req.method, c.req.path);
    if (blocked) return json(c, { error: blocked }, 403);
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
  api.all('*', (c) => json(c, { error: `Unknown API route: ${c.req.method} ${c.req.path}` }, 404));
  app.route('/api', api);

  app.all('*', (c) => {
    if (fs.existsSync(staticDir)) {
      const rel = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
      const candidate = path.resolve(staticDir, rel);
      const target = isPathInsideRoot(staticDir, candidate) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
        ? candidate : path.join(staticDir, 'index.html');
      if (fs.existsSync(target)) {
        const ext = path.extname(target);
        const headers: Record<string, string> = { ...SECURITY_HEADERS, 'content-type': MIME_TYPES[ext] ?? 'application/octet-stream' };
        if (ext === '.html') headers['content-security-policy'] = HTML_CSP_HEADER;
        return new Response(new Uint8Array(fs.readFileSync(target)), { status: 200, headers });
      }
    }
    return json(c, {
      name: 'ForgeFlow Cloud & Team API Server',
      hint: 'Run `pnpm dev` for Vite UI at http://127.0.0.1:5178 or `pnpm build && pnpm start` to serve built UI.',
    });
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return json(c, { error: err.message }, err.status as ContentfulStatusCode);
    return json(c, { error: err instanceof Error ? err.message : 'Internal server error' }, 400);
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
      const previewMatch = pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
      if (previewMatch) {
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
        const blocked = checkPreviewIsolationAndCsrf(req, method, pathname);
        if (blocked) return sendJson(res, 403, { error: blocked });
        const actor = auth.authenticate(req);
        if (!actor) return sendJson(res, 401, { error: '未登录或会话已过期，请先登录团队账号' });
        if (pathname === '/api/events') {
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
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      sendJson(res, 400, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
  });

  server.on('close', () => {
    clearInterval(sseHeartbeat); watchdog.stop(); void previewManager.stopAll();
    orchestrator.off('stream', onStream);
    for (const c of sseClients) c.end();
    sseClients.clear();
  });

  const gracefulShutdown = async (signalName = 'SIGTERM'): Promise<void> => {
    watchdog.stop(); await previewManager.stopAll(); await orchestrator.shutdown(signalName);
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
  const port = Number(process.env.PORT ?? 4318);
  const app = createForgeFlowServer();
  app.server.listen(port, '0.0.0.0', () => console.log(`[forgeflow] Cloud & Team Server listening on http://0.0.0.0:${port}`));
  let shuttingDown = false;
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[forgeflow] Received ${sig}, draining runs and closing SQLite cleanly...`);
      void app.gracefulShutdown(sig).finally(() => process.exit(0));
    });
  }
}
