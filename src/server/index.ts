import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  canManageUsers,
  canWriteProjects,
  extractRequestToken,
  TeamAuthService,
  type UserRole,
} from '../core/auth.js';
import { handleChatOpsWebhook } from '../core/chatops.js';
import {
  listIconAestheticLibrary,
  listInteractionDesignLibrary,
  listMotion3dLibrary,
  listWebglStagePresets,
} from '../core/aesthetic-taxonomy.js';
import {
  listAllAestheticElements,
  listAllInteractionTopologies,
  listAllMotionPresets,
  type DesignUploadInput,
} from '../core/design-system.js';
import { ForgeFlowDB } from '../core/db.js';
import { listReleaseTagsAsync } from '../core/git.js';
import {
  deleteProjectLesson,
  listProjectLessons,
  recordProjectLesson,
  type LessonCategory,
} from '../core/lessons-memory.js';
import { detectMobileToolchain } from '../core/mobile-verifier.js';
import { PipelineOrchestrator } from '../core/orchestrator.js';
import { LivePreviewManager } from '../core/preview-manager.js';
import {
  deleteFeatureFlag,
  listFeatureFlags,
  upsertFeatureFlag,
} from '../core/release-policy.js';
import { bootWorkspaceServer } from '../core/runtime-verifier.js';
import { runShadowTrafficReplay } from '../core/shadow-replay.js';
import { ProductionWatchdog } from '../core/watchdog.js';
import { getProfileById, listProfiles, recommendProfile } from '../core/profiles/registry.js';
import {
  BACKEND_FRAMEWORKS,
  CSS_LIBRARIES,
  DATABASE_CHOICES,
  FRONTEND_FRAMEWORKS,
  UI_LIBRARIES,
} from '../core/profiles/framework-catalog.js';
import { RunnerRegistry } from '../core/runners/registry.js';
import { isDockerAvailable } from '../core/sandbox.js';
import {
  deleteProjectSecret,
  isPathInsideRoot,
  listProjectSecretKeys,
  saveProjectSecret,
  validateLlmBaseUrl,
} from '../core/security.js';
import {
  DEPLOY_TARGETS,
  MOBILE_TEST_TARGETS,
  PIPELINE_STAGES,
  type CreateProjectInput,
  type GateAction,
  type PipelineStreamEvent,
  type UpdateProjectInput,
} from '../core/types.js';
import { detectBrowserToolchain } from '../core/web-browser-verifier.js';
import { formatPrometheusMetrics, incrementMetric } from '../core/telemetry.js';
import {
  createPostgresControlPlaneAdapter,
  type PostgresControlPlaneAdapter,
} from '../core/postgres-adapter.js';
import { resolveControlPlaneStorageConfig } from '../core/storage-port.js';
import {
  buildSessionCookie,
  getClientIp,
  HTML_CSP_HEADER,
  HttpError,
  LOGIN_MAX_ATTEMPTS,
  LOGIN_MAX_IP_ATTEMPTS,
  LoginRateLimiter,
  MAX_JSON_BODY_BYTES,
  MAX_SSE_CLIENT_BUFFER_BYTES,
  MIME_TYPES,
  readJsonBody,
  resolveRepoRootDir,
  sanitizeDownloadFilename,
  SECURITY_HEADERS,
  sendCacheableBuffer,
  sendJson,
} from './http-helpers.js';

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
  const enforceTeamAuth =
    options?.enforceTeamAuth ?? process.env.FORGEFLOW_AUTH_MODE === 'team';
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_JSON_BODY_BYTES;

  const db = new ForgeFlowDB(dbPath);
  const auth = new TeamAuthService(db, enforceTeamAuth);
  const runners = new RunnerRegistry({
    getRuntimeConfig: (runnerId) => db.getRunnerConfig(runnerId),
    autoProbeOllama: process.env.VITEST !== 'true',
  });
  const orchestrator = new PipelineOrchestrator(db, runners, workspacesRoot, {
    maxConcurrency: options?.maxConcurrency,
  });
  const watchdog = new ProductionWatchdog(db, orchestrator);
  const previewManager = new LivePreviewManager();
  let pgAdapter: PostgresControlPlaneAdapter | null = null;
  if (resolveControlPlaneStorageConfig().driver === 'postgresql') {
    void createPostgresControlPlaneAdapter().then(async (adapter) => {
      pgAdapter = adapter;
      await adapter.bootstrapSchema().catch(() => {});
    });
  }
  orchestrator.setWatchdogStatusProvider((projectId) => watchdog.getStatus(projectId));
  orchestrator.setPreviewManager(previewManager);
  watchdog.start();
  const loginLimiter = new LoginRateLimiter();
  db.pruneExpiredSessions();
  orchestrator.recoverInterruptedRuns();

  const sseClients = new Set<ServerResponse>();
  const onStream = (event: PipelineStreamEvent) => {
    const payload = `event: pipeline\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      // Drop high-volume log chunks for slow consumers experiencing TCP socket backpressure
      if (client.writableLength > MAX_SSE_CLIENT_BUFFER_BYTES) {
        if (event.type === 'log_chunk') continue;
        if (client.writableLength > MAX_SSE_CLIENT_BUFFER_BYTES * 4) {
          client.destroy();
          sseClients.delete(client);
          continue;
        }
      }
      client.write(payload);
    }
  };
  orchestrator.on('stream', onStream);

  let heartbeatTicks = 0;
  const sseHeartbeat = setInterval(() => {
    heartbeatTicks += 1;
    if (heartbeatTicks % 30 === 0) {
      db.pruneExpiredSessions();
    }
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      client.write(': ping\n\n');
    }
  }, 20_000);
  sseHeartbeat.unref();

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    if (rawUrl.includes('\0') || /(?:^|[/\\])\.\.(?:[/\\]|$)|%2e%2e/i.test(rawUrl)) {
      return sendJson(res, 400, { error: 'PATH_TRAVERSAL_BLOCKED: 非法请求路径' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const pathname = url.pathname;

    try {
      // Prevent sandboxed/same-origin preview pages (/preview/:runId/*) and cross-site pages from invoking ForgeFlow platform APIs
      if (pathname.startsWith('/api/')) {
        const originHeader = String(req.headers.origin ?? '').trim();
        if (originHeader.toLowerCase() === 'null') {
          return sendJson(res, 403, {
            error: 'PREVIEW_ISOLATION_BLOCKED: 实时预览沙箱禁止调用 ForgeFlow 平台管理 API',
          });
        }
        const referer = String(req.headers.referer ?? '').trim();
        if (referer) {
          try {
            const refPath = new URL(referer, 'http://127.0.0.1').pathname;
            if (refPath.startsWith('/preview/')) {
              return sendJson(res, 403, {
                error: 'PREVIEW_ISOLATION_BLOCKED: 实时预览沙箱禁止调用 ForgeFlow 平台管理 API',
              });
            }
          } catch {
            // ignore malformed referer
          }
        }

        // Browser Fetch Metadata & Origin CSRF defense on state-mutating endpoints (excluding external signed webhooks)
        if (
          method !== 'GET' &&
          method !== 'HEAD' &&
          method !== 'OPTIONS' &&
          pathname !== '/api/chatops/webhook'
        ) {
          const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
          if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
            return sendJson(res, 403, {
              error: 'CSRF_BLOCKED: 拒绝跨站状态修改请求',
            });
          }
          if (originHeader) {
            let originHost = '';
            let originHostname = '';
            try {
              const parsedOrigin = new URL(originHeader);
              originHost = parsedOrigin.host.toLowerCase();
              originHostname = parsedOrigin.hostname.toLowerCase();
            } catch {
              originHost = '__invalid__';
            }
            const forwardedHost =
              process.env.FORGEFLOW_TRUST_PROXY === 'true'
                ? String(req.headers['x-forwarded-host'] ?? '')
                    .split(',')[0]
                    ?.trim()
                    .toLowerCase() || ''
                : '';
            const expectedHost =
              forwardedHost || String(req.headers.host ?? '').trim().toLowerCase();
            const expectedHostname = expectedHost.split(':')[0] ?? '';
            const isLocalLoopback = (h: string) =>
              h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
            const remoteAddr = req.socket.remoteAddress ?? '';
            const isLoopbackSocket =
              remoteAddr === '127.0.0.1' ||
              remoteAddr === '::1' ||
              remoteAddr === '::ffff:127.0.0.1';
            const isTrustedLocalDevProxy =
              isLoopbackSocket &&
              req.headers['x-forgeflow-request'] === '1' &&
              isLocalLoopback(originHostname) &&
              isLocalLoopback(expectedHostname);

            if (expectedHost && originHost !== expectedHost && !isTrustedLocalDevProxy) {
              return sendJson(res, 403, {
                error: 'CSRF_BLOCKED: Origin 与当前服务 Host 不匹配',
              });
            }
          }
        }
      }

      // ---- Public Health, Metrics & Auth Endpoints ----
      if (method === 'GET' && pathname === '/api/health') {
        incrementMetric('forgeflow_http_health_requests_total');
        const storage = resolveControlPlaneStorageConfig();
        const storageReadiness = pgAdapter ? await pgAdapter.checkReadiness() : undefined;
        return sendJson(res, 200, {
          ok: true,
          service: 'forgeflow',
          storageDriver: storage.driver,
          ...(storageReadiness ? { storageReadiness } : {}),
          authMode: auth.isTeamAuthActive() ? 'team' : 'local',
          queue: orchestrator.getQueueStatus(),
        });
      }

      if (method === 'GET' && pathname === '/api/metrics') {
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'content-type': 'text/plain; version=0.0.4; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(formatPrometheusMetrics());
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const actor = auth.authenticate(req);
        return sendJson(res, 200, {
          teamAuthActive: auth.isTeamAuthActive(),
          hasUsers: db.countUsers() > 0,
          requiresBootstrapToken: Boolean(process.env.FORGEFLOW_BOOTSTRAP_TOKEN?.trim()),
          user: actor,
        });
      }

      // First-time Team Admin bootstrap (only allowed when 0 users exist)
      if (method === 'POST' && pathname === '/api/auth/bootstrap') {
        if (db.countUsers() > 0) {
          return sendJson(res, 403, { error: '团队管理员已初始化，请使用管理员账号登录添加成员' });
        }
        const body = await readJsonBody<{
          username?: string;
          displayName?: string;
          password?: string;
          bootstrapToken?: string;
        }>(req, maxBodyBytes);
        const expectedBootstrapToken = process.env.FORGEFLOW_BOOTSTRAP_TOKEN?.trim() || '';
        if (expectedBootstrapToken) {
          const providedToken = String(
            req.headers['x-bootstrap-token'] ??
              req.headers['x-forgeflow-bootstrap-token'] ??
              body.bootstrapToken ??
              ''
          ).trim();
          const matched =
            providedToken.length === expectedBootstrapToken.length &&
            crypto.timingSafeEqual(
              Buffer.from(providedToken),
              Buffer.from(expectedBootstrapToken)
            );
          if (!matched) {
            return sendJson(res, 403, {
              error: 'BOOTSTRAP_TOKEN_INVALID: 请提供正确的初始管理员引导密钥 (FORGEFLOW_BOOTSTRAP_TOKEN)',
            });
          }
        }
        const user = await auth.registerUserAsync({
          username: body.username ?? 'admin',
          displayName: body.displayName ?? '团队管理员',
          password: body.password ?? '',
          role: 'admin',
        });
        const { token } = await auth.loginAsync(user.username, body.password ?? '');
        return sendJson(
          res,
          201,
          { user, token },
          { 'set-cookie': buildSessionCookie(req, token, 604800) }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody<{ username?: string; password?: string }>(req, maxBodyBytes);
        const clientIp = getClientIp(req);
        const ipRateKey = `${clientIp}::*`;
        const rateKey = `${clientIp}::${(body.username ?? '').trim().toLowerCase()}`;
        loginLimiter.check(ipRateKey, LOGIN_MAX_IP_ATTEMPTS);
        loginLimiter.check(rateKey, LOGIN_MAX_ATTEMPTS);
        try {
          const { user, token } = await auth.loginAsync(body.username ?? '', body.password ?? '');
          loginLimiter.reset(rateKey);
          return sendJson(
            res,
            200,
            { user, token },
            { 'set-cookie': buildSessionCookie(req, token, 604800) }
          );
        } catch (err) {
          loginLimiter.recordFailure(ipRateKey);
          loginLimiter.recordFailure(rateKey);
          throw err;
        }
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        auth.logout(extractRequestToken(req));
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'set-cookie': buildSessionCookie(req, '', 0),
            'clear-site-data': '"cookies", "storage"',
          }
        );
      }

      // ---- Inbound ChatOps Command Gateway (Feishu Bot / Slack / Generic Webhook) ----
      if (method === 'POST' && pathname === '/api/chatops/webhook') {
        const body = await readJsonBody<Record<string, unknown>>(req, maxBodyBytes);
        if (body.type === 'url_verification' && typeof body.challenge === 'string') {
          return sendJson(res, 200, { challenge: body.challenge });
        }

        const expectedToken = process.env.FORGEFLOW_CHATOPS_TOKEN?.trim() || '';
        const providedHeader = String(req.headers['x-chatops-token'] ?? '').trim();
        const providedBearer = extractRequestToken(req) ?? '';
        const candidate = providedHeader || providedBearer;
        const tokenMatched =
          Boolean(expectedToken) &&
          candidate.length === expectedToken.length &&
          crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expectedToken));

        if (!tokenMatched) {
          if (expectedToken) {
            return sendJson(res, 401, { error: 'ChatOps Webhook 鉴权失败（无效或缺失 x-chatops-token）' });
          }
          if (auth.isTeamAuthActive()) {
            const actor = auth.authenticate(req);
            if (!actor) {
              return sendJson(res, 401, { error: '未登录或未配置 FORGEFLOW_CHATOPS_TOKEN' });
            }
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可执行 ChatOps 指令' });
            }
          }
        }

        const result = await handleChatOpsWebhook(body, db, orchestrator);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      // ---- Protected API Boundary ----
      if (pathname.startsWith('/api/')) {
        const actor = auth.authenticate(req);
        if (!actor) {
          return sendJson(res, 401, { error: '未登录或会话已过期，请先登录团队账号' });
        }
        const actorTag = `${actor.username} (${actor.role})`;

        // ---- SSE Live Stream ----
        if (method === 'GET' && pathname === '/api/events') {
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, actor: actorTag })}\n\n`);
          sseClients.add(res);
          const cleanupClient = () => {
            sseClients.delete(res);
          };
          req.on('close', cleanupClient);
          req.on('error', cleanupClient);
          res.on('error', cleanupClient);
          return;
        }

        // ---- System Metadata ----
        if (method === 'GET' && pathname === '/api/meta') {
          return sendJson(res, 200, {
            stages: PIPELINE_STAGES,
            profiles: listProfiles(),
            runners: runners.listInfo(),
            dockerAvailable: isDockerAvailable(),
            browserToolchain: detectBrowserToolchain(),
            mobileToolchain: detectMobileToolchain(),
            mobileTestTargets: MOBILE_TEST_TARGETS,
            deployTargets: DEPLOY_TARGETS,
            designCatalog: {
              aestheticElements: listAllAestheticElements(),
              motionPresets: listAllMotionPresets(),
              topologies: listAllInteractionTopologies(),
              motion3dLibrary: listMotion3dLibrary(),
              webglPresets: listWebglStagePresets(),
              iconLibraries: listIconAestheticLibrary(),
              interactionPatterns: listInteractionDesignLibrary(),
            },
            frameworkCatalog: {
              frontend: FRONTEND_FRAMEWORKS.map(({ id, name, shortName, tagline, bestFor, moduleLayout }) => ({
                id,
                name,
                shortName,
                tagline,
                bestFor,
                moduleLayout,
              })),
              backend: BACKEND_FRAMEWORKS.map(({ id, name, shortName, tagline, bestFor, moduleLayout }) => ({
                id,
                name,
                shortName,
                tagline,
                bestFor,
                moduleLayout,
              })),
              database: DATABASE_CHOICES.map(({ id, name, shortName, tagline }) => ({
                id,
                name,
                shortName,
                tagline,
              })),
              uiLibraries: UI_LIBRARIES.map(({ id, name, shortName, tagline, bestFor, usesBuiltinUiKit }) => ({
                id,
                name,
                shortName,
                tagline,
                bestFor,
                usesBuiltinUiKit,
              })),
              cssLibraries: CSS_LIBRARIES.map(({ id, name, shortName, githubRepo, tagline, bestFor, requiresBuild }) => ({
                id,
                name,
                shortName,
                githubRepo,
                tagline,
                bestFor,
                requiresBuild,
              })),
            },
            queue: orchestrator.getQueueStatus(),
            teamAuthActive: auth.isTeamAuthActive(),
            currentUser: actor,
          });
        }

        // ---- Live Runtime LLM & Local Ollama Configuration (No Restart Needed) ----
        if (pathname === '/api/settings/runners') {
          if (method === 'GET') {
            if (!canManageUsers(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：仅 admin 管理员可查看或配置全局模型凭据' });
            }
            return sendJson(res, 200, {
              configs: runners.listConfigurableSummaries(),
              runners: runners.listInfo(),
              detectedOllamaModels: runners.getDetectedOllamaModels(),
            });
          }
          if (method === 'PUT') {
            if (!canManageUsers(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：仅 admin 管理员可修改全局模型凭据' });
            }
            const body = await readJsonBody<{
              runnerId?: string;
              apiKey?: string | null;
              clearApiKey?: boolean;
              baseUrl?: string | null;
              model?: string | null;
              enabled?: boolean;
            }>(req, maxBodyBytes);
            const runnerId = String(body.runnerId ?? '').trim();
            if (!runnerId || !runners.isConfigurableRunner(runnerId)) {
              return sendJson(res, 400, { error: `不支持在线配置的 Runner: ${runnerId}` });
            }
            const cleanBaseUrl =
              body.baseUrl !== undefined
                ? body.baseUrl && body.baseUrl.trim()
                  ? validateLlmBaseUrl(body.baseUrl)
                  : null
                : undefined;
            const cleanModel =
              body.model !== undefined
                ? body.model && body.model.trim()
                  ? body.model.trim().slice(0, 120)
                  : null
                : undefined;
            const saved = db.upsertRunnerConfig({
              runnerId,
              apiKey: body.apiKey,
              clearApiKey: Boolean(body.clearApiKey),
              baseUrl: cleanBaseUrl,
              model: cleanModel,
              enabled: body.enabled,
            });
            if (runnerId === 'api-ollama') {
              await runners.refreshOllamaStatus(saved.baseUrl);
            }
            return sendJson(res, 200, {
              configs: runners.listConfigurableSummaries(),
              runners: runners.listInfo(),
              detectedOllamaModels: runners.getDetectedOllamaModels(),
            });
          }
        }

        const deleteRunnerCfgMatch = pathname.match(/^\/api\/settings\/runners\/([^/]+)$/);
        if (deleteRunnerCfgMatch && method === 'DELETE') {
          if (!canManageUsers(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：仅 admin 管理员可重置全局模型凭据' });
          }
          const runnerId = decodeURIComponent(deleteRunnerCfgMatch[1]!);
          db.deleteRunnerConfig(runnerId);
          return sendJson(res, 200, {
            configs: runners.listConfigurableSummaries(),
            runners: runners.listInfo(),
            detectedOllamaModels: runners.getDetectedOllamaModels(),
          });
        }

        if (pathname === '/api/settings/runners/ollama-probe' && method === 'POST') {
          if (!canManageUsers(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：仅 admin 管理员可探测模型节点' });
          }
          const body = await readJsonBody<{ baseUrl?: string | null }>(req, maxBodyBytes);
          const cleanBaseUrl =
            body.baseUrl && body.baseUrl.trim() ? validateLlmBaseUrl(body.baseUrl) : null;
          const probe = await runners.refreshOllamaStatus(cleanBaseUrl);
          return sendJson(res, 200, {
            probe,
            configs: runners.listConfigurableSummaries(),
            runners: runners.listInfo(),
            detectedOllamaModels: runners.getDetectedOllamaModels(),
          });
        }

        if (pathname === '/api/settings/runners/test' && method === 'POST') {
          if (!canManageUsers(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：仅 admin 管理员可测试模型连通性' });
          }
          const body = await readJsonBody<{
            runnerId?: string;
            apiKey?: string | null;
            baseUrl?: string | null;
            model?: string | null;
          }>(req, maxBodyBytes);
          const runnerId = String(body.runnerId ?? '').trim();
          if (!runnerId || !runners.isConfigurableRunner(runnerId)) {
            return sendJson(res, 400, { error: `不支持在线连通性测试的 Runner: ${runnerId}` });
          }
          const cleanBaseUrl =
            body.baseUrl && body.baseUrl.trim() ? validateLlmBaseUrl(body.baseUrl) : null;
          const result = await runners.testApiRunnerConnection(runnerId, {
            apiKey: body.apiKey,
            baseUrl: cleanBaseUrl,
            model: body.model,
          });
          return sendJson(res, 200, { result });
        }

        // ---- Personal API Tokens ----
        if (pathname === '/api/auth/tokens') {
          if (method === 'GET') {
            return sendJson(res, 200, { tokens: auth.listApiTokens(actor.id) });
          }
          if (method === 'POST') {
            const body = await readJsonBody<{ name?: string }>(req, maxBodyBytes);
            const created = auth.createApiToken(actor.id, body.name ?? '');
            return sendJson(res, 201, created);
          }
        }

        const deleteTokenMatch = pathname.match(/^\/api\/auth\/tokens\/([^/]+)$/);
        if (deleteTokenMatch && method === 'DELETE') {
          const tokenId = decodeURIComponent(deleteTokenMatch[1]!);
          const revoked = auth.revokeApiToken(tokenId, actor.id);
          return sendJson(res, revoked ? 200 : 404, { revoked });
        }

        // ---- Team User Management (Admin only for write) ----
        if (pathname === '/api/users') {
          if (method === 'GET') {
            return sendJson(res, 200, { users: db.listUsers() });
          }
          if (method === 'POST') {
            if (!canManageUsers(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：仅 admin 角色可添加团队成员' });
            }
            const body = await readJsonBody<{
              username?: string;
              displayName?: string;
              password?: string;
              role?: UserRole;
            }>(req, maxBodyBytes);
            const role: UserRole =
              body.role && ['admin', 'developer', 'viewer'].includes(body.role)
                ? body.role
                : 'developer';
            const user = await auth.registerUserAsync({
              username: body.username ?? '',
              displayName: body.displayName ?? '',
              password: body.password ?? '',
              role,
            });
            return sendJson(res, 201, { user });
          }
        }

        const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
        if (userMatch) {
          const targetUserId = decodeURIComponent(userMatch[1]!);
          if (method === 'PATCH') {
            if (!canManageUsers(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：仅 admin 角色可修改成员权限或重置密码' });
            }
            const body = await readJsonBody<{ role?: UserRole; password?: string }>(req, maxBodyBytes);
            const user = await auth.updateUserAsync(targetUserId, body);
            return sendJson(res, 200, { user });
          }
          if (method === 'DELETE') {
            if (!canManageUsers(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：仅 admin 角色可移除团队成员' });
            }
            const deleted = auth.deleteUser(targetUserId, actor.id);
            return sendJson(res, deleted ? 200 : 404, { deleted });
          }
        }

        // ---- Projects ----
        if (method === 'GET' && pathname === '/api/projects') {
          return sendJson(res, 200, { projects: db.listProjects() });
        }

        if (method === 'POST' && pathname === '/api/projects') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色仅支持只读审阅' });
          }
          const body = await readJsonBody<CreateProjectInput & { autoStart?: boolean }>(
            req,
            maxBodyBytes
          );
          const project = await orchestrator.createProjectAsync({ ...body, createdBy: actorTag });
          const run =
            body.autoStart !== false
              ? orchestrator.startRun(project.id, { triggeredBy: actorTag })
              : null;
          return sendJson(res, 201, { project: db.getProject(project.id), run });
        }

        const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
        if (projectMatch) {
          const projectId = decodeURIComponent(projectMatch[1]!);
          if (method === 'GET') {
            const project = db.getProject(projectId);
            if (!project) return sendJson(res, 404, { error: 'Project not found' });
            const runs = db.listRunsForProject(projectId);
            return sendJson(res, 200, { project, runs });
          }
          if (method === 'PATCH') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可修改项目配置' });
            }
            const body = await readJsonBody<UpdateProjectInput>(req, maxBodyBytes);
            const project = orchestrator.updateProjectSettings(projectId, body, actorTag);
            return sendJson(res, 200, { project });
          }
          if (method === 'DELETE') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可删除项目' });
            }
            const deleted = orchestrator.deleteProject(projectId, actorTag);
            return sendJson(res, deleted ? 200 : 404, { deleted });
          }
        }

        // ---- Project Design Spec & Mockup Import ----
        const designMatch = pathname.match(/^\/api\/projects\/([^/]+)\/design$/);
        if (designMatch) {
          const projectId = decodeURIComponent(designMatch[1]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          if (method === 'GET') {
            return sendJson(res, 200, orchestrator.getProjectDesign(projectId));
          }
          if (method === 'POST') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可上传或修改设计稿' });
            }
            const designMaxBytes = Math.max(maxBodyBytes, 16 * 1024 * 1024);
            const body = await readJsonBody<DesignUploadInput>(req, designMaxBytes);
            const updated = orchestrator.updateProjectDesign(projectId, body, actorTag);
            return sendJson(res, 200, updated);
          }
        }

        const projectDesignArtifactMatch = pathname.match(
          /^\/api\/projects\/([^/]+)\/design\/artifacts\/(prototype|figma-svg|figma-tokens|tokens-css|design-md)$/
        );
        if (projectDesignArtifactMatch && method === 'GET') {
          const projectId = decodeURIComponent(projectDesignArtifactMatch[1]!);
          const kind = projectDesignArtifactMatch[2] as
            | 'prototype'
            | 'figma-svg'
            | 'figma-tokens'
            | 'tokens-css'
            | 'design-md';
          const wantDownload = url.searchParams.get('download') === '1';
          const wantRaw = url.searchParams.get('raw') === '1';
          const artifact = orchestrator.readProjectDesignArtifact(projectId, kind, {
            raw: wantRaw,
            rawDownload: wantDownload,
          });
          const buf = Buffer.from(artifact.content, 'utf8');
          const headers: Record<string, string> = {
            ...SECURITY_HEADERS,
            'content-type': artifact.contentType,
          };
          if (kind === 'prototype') {
            headers['x-frame-options'] = 'SAMEORIGIN';
            headers['content-security-policy'] =
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";
          } else if (kind === 'figma-svg') {
            headers['x-frame-options'] = 'SAMEORIGIN';
            headers['content-security-policy'] =
              "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'";
          }
          if (wantDownload) {
            headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(artifact.filename)}"`;
          }
          sendCacheableBuffer(req, res, buf, headers);
          return;
        }

        const projectDesignRefMatch = pathname.match(
          /^\/api\/projects\/([^/]+)\/design-refs\/([^/]+)$/
        );
        if (projectDesignRefMatch && method === 'GET') {
          const projectId = decodeURIComponent(projectDesignRefMatch[1]!);
          const filename = decodeURIComponent(projectDesignRefMatch[2]!);
          const ref = orchestrator.readProjectDesignReference(projectId, filename);
          sendCacheableBuffer(req, res, ref.buffer, {
            ...SECURITY_HEADERS,
            'content-type': ref.mimeType,
          });
          return;
        }

        // ---- Project Secrets (.env.local) ----
        const secretsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/secrets$/);
        if (secretsMatch) {
          const projectId = decodeURIComponent(secretsMatch[1]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          if (method === 'GET') {
            return sendJson(res, 200, { keys: listProjectSecretKeys(project.workspacePath) });
          }
          if (method === 'POST') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可修改项目密钥' });
            }
            const body = await readJsonBody<{ key?: string; value?: string }>(req, maxBodyBytes);
            if (!body.key || typeof body.value !== 'string') {
              return sendJson(res, 400, { error: '请提供合法的 key 与 value' });
            }
            const keys = saveProjectSecret(project.workspacePath, body.key, body.value);
            return sendJson(res, 200, { keys });
          }
        }

        const deleteSecretMatch = pathname.match(/^\/api\/projects\/([^/]+)\/secrets\/([^/]+)$/);
        if (deleteSecretMatch && method === 'DELETE') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可删除项目密钥' });
          }
          const projectId = decodeURIComponent(deleteSecretMatch[1]!);
          const key = decodeURIComponent(deleteSecretMatch[2]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          const keys = deleteProjectSecret(project.workspacePath, key);
          return sendJson(res, 200, { keys });
        }

        // ---- Cross-Iteration Lessons-Learned Immunity Memory ----
        const lessonsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/lessons$/);
        if (lessonsMatch) {
          const projectId = decodeURIComponent(lessonsMatch[1]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          if (method === 'GET') {
            return sendJson(res, 200, { lessons: listProjectLessons(project.workspacePath) });
          }
          if (method === 'POST') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可写入免疫记忆库' });
            }
            const body = await readJsonBody<{
              category?: LessonCategory;
              title?: string;
              rule?: string;
            }>(req, maxBodyBytes);
            const category: LessonCategory =
              body.category && ['incident', 'gate_feedback', 'repair_pattern', 'manual'].includes(body.category)
                ? body.category
                : 'manual';
            const lesson = recordProjectLesson(project.workspacePath, {
              category,
              title: body.title ?? '',
              rule: body.rule ?? '',
              source: actorTag,
            });
            return sendJson(res, 201, {
              lesson,
              lessons: listProjectLessons(project.workspacePath),
            });
          }
        }

        const deleteLessonMatch = pathname.match(/^\/api\/projects\/([^/]+)\/lessons\/([^/]+)$/);
        if (deleteLessonMatch && method === 'DELETE') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可删除免疫记忆' });
          }
          const projectId = decodeURIComponent(deleteLessonMatch[1]!);
          const lessonId = decodeURIComponent(deleteLessonMatch[2]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          const deleted = deleteProjectLesson(project.workspacePath, lessonId);
          return sendJson(res, deleted ? 200 : 404, {
            deleted,
            lessons: listProjectLessons(project.workspacePath),
          });
        }

        // ---- OpenFeature-Style Project Feature Flags (instant kill-switch) ----
        const flagsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/flags$/);
        if (flagsMatch) {
          const projectId = decodeURIComponent(flagsMatch[1]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          if (method === 'GET') {
            return sendJson(res, 200, { flags: listFeatureFlags(project.workspacePath) });
          }
          if (method === 'POST') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可修改特性开关' });
            }
            const body = await readJsonBody<{
              key?: string;
              enabled?: boolean;
              rolloutPercent?: number;
              description?: string;
            }>(req, maxBodyBytes);
            const flags = upsertFeatureFlag(project.workspacePath, {
              key: body.key ?? '',
              enabled: Boolean(body.enabled),
              rolloutPercent: body.rolloutPercent,
              description: body.description,
              actor: actorTag,
            });
            return sendJson(res, 200, { flags });
          }
        }

        const deleteFlagMatch = pathname.match(/^\/api\/projects\/([^/]+)\/flags\/([^/]+)$/);
        if (deleteFlagMatch && method === 'DELETE') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可删除特性开关' });
          }
          const projectId = decodeURIComponent(deleteFlagMatch[1]!);
          const key = decodeURIComponent(deleteFlagMatch[2]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          const flags = deleteFeatureFlag(project.workspacePath, key);
          return sendJson(res, 200, { flags });
        }

        // ---- On-Demand GoReplay-Style Shadow Traffic Replay ----
        const shadowReplayMatch = pathname.match(/^\/api\/projects\/([^/]+)\/shadow-replay$/);
        if (shadowReplayMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可触发影子流量回放' });
          }
          const projectId = decodeURIComponent(shadowReplayMatch[1]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          const body = await readJsonBody<{
            productionUrl?: string;
            stagingBaseUrl?: string;
            paths?: string[];
          }>(req, maxBodyBytes);
          const prodUrl = body.productionUrl?.trim() || project.productionUrl;
          if (!prodUrl) {
            return sendJson(res, 400, { error: '请先配置项目 productionUrl 或在请求中传入 productionUrl' });
          }
          if (body.stagingBaseUrl?.trim()) {
            const result = await runShadowTrafficReplay({
              productionUrl: prodUrl,
              stagingBaseUrl: body.stagingBaseUrl.trim(),
              paths: body.paths,
            });
            return sendJson(res, 200, result);
          }
          const profile = project.resolvedProfileId
            ? (getProfileById(project.resolvedProfileId) ??
              recommendProfile(project.requirement, project.requestedProfileId).profile)
            : recommendProfile(project.requirement, project.requestedProfileId).profile;
          const booted = await bootWorkspaceServer(project.workspacePath, profile.targetType, {
            startCommand: project.appStartCommand,
            healthPath: project.appHealthPath,
            sandboxMode: project.sandboxMode,
            dockerImage: project.sandboxImage,
          });
          if (!booted) {
            return sendJson(res, 400, { error: '当前项目工作区无法启动临时预发实例进行影子回放' });
          }
          try {
            const result = await runShadowTrafficReplay({
              productionUrl: prodUrl,
              stagingBaseUrl: booted.baseUrl,
              paths: body.paths ?? [...new Set([booted.healthPath, booted.collectionPath])],
            });
            return sendJson(res, 200, result);
          } finally {
            await booted.close();
          }
        }

        // ---- Day-2 Production Operations: Incidents, Instant Rollback, Watchdog Probe, Auto-Hotfix ----
        const incidentsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/incidents$/);
        if (incidentsMatch) {
          const projectId = decodeURIComponent(incidentsMatch[1]!);
          const project = db.getProject(projectId);
          if (!project) return sendJson(res, 404, { error: 'Project not found' });
          if (method === 'GET') {
            return sendJson(res, 200, {
              incidents: db.listIncidentsForProject(projectId),
              releaseTags: await listReleaseTagsAsync(project.workspacePath),
              watchdogStatus: watchdog.getStatus(projectId),
            });
          }
          if (method === 'POST') {
            if (!canWriteProjects(actor.role)) {
              return sendJson(res, 403, { error: '权限不足：viewer 角色不可上报线上事故' });
            }
            const body = await readJsonBody<Record<string, unknown>>(req, maxBodyBytes);
            const result = await orchestrator.reportIncident(projectId, {
              ...body,
              reportedBy: String(body.reportedBy ?? actorTag),
            });
            return sendJson(res, 201, result);
          }
        }

        const rollbackMatch = pathname.match(/^\/api\/projects\/([^/]+)\/rollback$/);
        if (rollbackMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可执行生产回滚' });
          }
          const projectId = decodeURIComponent(rollbackMatch[1]!);
          const body = await readJsonBody<{
            targetTag?: string;
            reason?: string;
            incidentId?: string;
          }>(req, maxBodyBytes);
          const result = await orchestrator.rollbackProject(projectId, {
            targetTag: body.targetTag,
            reason: body.reason,
            incidentId: body.incidentId,
            actor: actorTag,
          });
          return sendJson(res, 200, result);
        }

        const probeMatch = pathname.match(/^\/api\/projects\/([^/]+)\/probe$/);
        if (probeMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可触发线上探测' });
          }
          const projectId = decodeURIComponent(probeMatch[1]!);
          const status = await watchdog.probeProjectNow(projectId);
          return sendJson(res, 200, { watchdogStatus: status });
        }

        const hotfixMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/hotfix$/);
        if (hotfixMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可发起 AI 热修' });
          }
          const incidentId = decodeURIComponent(hotfixMatch[1]!);
          const result = orchestrator.startHotfixForIncident(incidentId, actorTag);
          return sendJson(res, 201, result);
        }

        const resolveIncidentMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/resolve$/);
        if (resolveIncidentMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可关闭事故' });
          }
          const incidentId = decodeURIComponent(resolveIncidentMatch[1]!);
          const body = await readJsonBody<{ note?: string }>(req, maxBodyBytes);
          const incident = orchestrator.resolveIncident(incidentId, body.note, actorTag);
          return sendJson(res, 200, { incident });
        }

        // ---- Start Run / Incremental Iteration ----
        const startRunMatch = pathname.match(/^\/api\/projects\/([^/]+)\/runs$/);
        if (startRunMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可发起运行' });
          }
          const projectId = decodeURIComponent(startRunMatch[1]!);
          const body = await readJsonBody<{ changeRequest?: string }>(req, maxBodyBytes);
          const run = orchestrator.startRun(projectId, {
            changeRequest: body.changeRequest,
            triggeredBy: actorTag,
          });
          return sendJson(res, 201, { run });
        }

        // ---- Ephemeral Live Preview Controls (Gate 2 Click-Through) ----
        const previewStatusMatch = pathname.match(/^\/api\/runs\/([^/]+)\/preview\/status$/);
        if (previewStatusMatch && method === 'GET') {
          const runId = decodeURIComponent(previewStatusMatch[1]!);
          return sendJson(res, 200, { preview: previewManager.getStatus(runId) });
        }

        const previewStartMatch = pathname.match(/^\/api\/runs\/([^/]+)\/preview\/start$/);
        if (previewStartMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可启动临时预览环境' });
          }
          const runId = decodeURIComponent(previewStartMatch[1]!);
          const preview = await orchestrator.startPreviewForRun(runId);
          return sendJson(res, 200, { preview });
        }

        const previewStopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/preview\/stop$/);
        if (previewStopMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可停止临时预览环境' });
          }
          const runId = decodeURIComponent(previewStopMatch[1]!);
          const stopped = await orchestrator.stopPreviewForRun(runId);
          return sendJson(res, 200, { stopped });
        }

        // ---- Runs ----
        const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
        if (runMatch && method === 'GET') {
          const runId = decodeURIComponent(runMatch[1]!);
          const detail = orchestrator.getRunDetail(runId);
          if (!detail) return sendJson(res, 404, { error: 'Run not found' });
          return sendJson(res, 200, detail);
        }

        const logsDownloadMatch = pathname.match(/^\/api\/runs\/([^/]+)\/logs\/download$/);
        if (logsDownloadMatch && method === 'GET') {
          const runId = decodeURIComponent(logsDownloadMatch[1]!);
          const logText = orchestrator.exportRunLogsText(runId);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'text/plain; charset=utf-8',
            'content-disposition': `attachment; filename="forgeflow-run-${runId.slice(0, 8)}.log"`,
          });
          res.end(logText);
          return;
        }

        const logsMatch = pathname.match(/^\/api\/runs\/([^/]+)\/logs$/);
        if (logsMatch && method === 'GET') {
          const runId = decodeURIComponent(logsMatch[1]!);
          const run = db.getRun(runId);
          if (!run) return sendJson(res, 404, { error: 'Run not found' });
          return sendJson(res, 200, { logs: orchestrator.getRunLogs(runId) });
        }

        const resumeMatch = pathname.match(/^\/api\/runs\/([^/]+)\/resume$/);
        if (resumeMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可断点续跑' });
          }
          const runId = decodeURIComponent(resumeMatch[1]!);
          const run = orchestrator.resumeRun(runId, actorTag);
          return sendJson(res, 200, { run });
        }

        const cancelMatch = pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
        if (cancelMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可中止运行' });
          }
          const runId = decodeURIComponent(cancelMatch[1]!);
          const body = await readJsonBody<{ reason?: string }>(req, maxBodyBytes);
          const run = orchestrator.cancelRun(runId, body.reason, actorTag);
          return sendJson(res, 200, { run });
        }

        const fileMatch = pathname.match(/^\/api\/runs\/([^/]+)\/file$/);
        if (fileMatch && method === 'GET') {
          const runId = decodeURIComponent(fileMatch[1]!);
          const relPath = url.searchParams.get('path') ?? '';
          if (!relPath) return sendJson(res, 400, { error: 'Missing query parameter: path' });
          const content = orchestrator.readWorkspaceFile(runId, relPath);
          return sendJson(res, 200, { path: relPath, content });
        }

        const artifactMatch = pathname.match(/^\/api\/runs\/([^/]+)\/artifacts\/([^/]+)$/);
        if (artifactMatch && method === 'GET') {
          const runId = decodeURIComponent(artifactMatch[1]!);
          const filename = decodeURIComponent(artifactMatch[2]!);
          const content = orchestrator.readArtifact(runId, filename);
          return sendJson(res, 200, { filename, content });
        }

        const screenshotMatch = pathname.match(/^\/api\/runs\/([^/]+)\/screenshots\/([^/]+)$/);
        if (screenshotMatch && method === 'GET') {
          const runId = decodeURIComponent(screenshotMatch[1]!);
          const filename = decodeURIComponent(screenshotMatch[2]!);
          const png = orchestrator.readScreenshotBuffer(runId, filename);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'image/png',
            'cache-control': 'no-store',
            'content-length': String(png.length),
          });
          res.end(png);
          return;
        }

        const designProtoMatch = pathname.match(/^\/api\/runs\/([^/]+)\/design-prototype$/);
        if (designProtoMatch && method === 'GET') {
          const runId = decodeURIComponent(designProtoMatch[1]!);
          const directionId = url.searchParams.get('direction');
          const topology = url.searchParams.get('topology');
          const wantDownload = url.searchParams.get('download') === '1';
          const html = orchestrator.readDesignPrototypeHtmlForRun(runId, directionId, topology, {
            rawDownload: wantDownload,
          });
          const buf = Buffer.from(html, 'utf8');
          const runRec = db.getRun(runId);
          const slug = (runRec ? db.getProject(runRec.projectId)?.slug : null) || runId.slice(0, 8);
          const headers: Record<string, string> = {
            ...SECURITY_HEADERS,
            'x-frame-options': 'SAMEORIGIN',
            'content-security-policy':
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
            'content-type': 'text/html; charset=utf-8',
          };
          if (wantDownload) {
            headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slug}-prototype.html`)}"`;
          }
          sendCacheableBuffer(req, res, buf, headers);
          return;
        }

        const designFigmaSvgMatch = pathname.match(/^\/api\/runs\/([^/]+)\/design-figma\.svg$/);
        if (designFigmaSvgMatch && method === 'GET') {
          const runId = decodeURIComponent(designFigmaSvgMatch[1]!);
          const directionId = url.searchParams.get('direction');
          const topology = url.searchParams.get('topology');
          const wantDownload = url.searchParams.get('download') === '1';
          const svg = orchestrator.readDesignFigmaSvgForRun(runId, directionId, topology);
          const buf = Buffer.from(svg, 'utf8');
          const runRec = db.getRun(runId);
          const slug = (runRec ? db.getProject(runRec.projectId)?.slug : null) || runId.slice(0, 8);
          const headers: Record<string, string> = {
            ...SECURITY_HEADERS,
            'x-frame-options': 'SAMEORIGIN',
            'content-security-policy':
              "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'",
            'content-type': 'image/svg+xml; charset=utf-8',
          };
          if (wantDownload) {
            headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slug}-figma.svg`)}"`;
          }
          sendCacheableBuffer(req, res, buf, headers);
          return;
        }

        const designFigmaTokensMatch = pathname.match(
          /^\/api\/runs\/([^/]+)\/design-tokens\.figma\.json$/
        );
        if (designFigmaTokensMatch && method === 'GET') {
          const runId = decodeURIComponent(designFigmaTokensMatch[1]!);
          const wantDownload = url.searchParams.get('download') === '1';
          const json = orchestrator.readDesignFigmaTokensForRun(runId);
          const buf = Buffer.from(json, 'utf8');
          const runRec = db.getRun(runId);
          const slug = (runRec ? db.getProject(runRec.projectId)?.slug : null) || runId.slice(0, 8);
          const headers: Record<string, string> = {
            ...SECURITY_HEADERS,
            'content-type': 'application/json; charset=utf-8',
          };
          if (wantDownload) {
            headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slug}-figma-tokens.json`)}"`;
          }
          sendCacheableBuffer(req, res, buf, headers);
          return;
        }

        const designDirectionMatch = pathname.match(/^\/api\/runs\/([^/]+)\/design-direction$/);
        if (designDirectionMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可切换设计方向' });
          }
          const runId = decodeURIComponent(designDirectionMatch[1]!);
          const body = await readJsonBody<{
            directionId?: string;
            topology?: string;
            aestheticElementIds?: string[];
            motionPresetId?: string;
          }>(req, maxBodyBytes);
          const directionId = body.directionId?.trim() || undefined;
          const topology = body.topology?.trim() || undefined;
          const aestheticElementIds = Array.isArray(body.aestheticElementIds)
            ? body.aestheticElementIds
            : undefined;
          const motionPresetId = body.motionPresetId?.trim() || undefined;
          if (!directionId && !topology && !aestheticElementIds && !motionPresetId) {
            return sendJson(res, 400, {
              error: 'Missing directionId, topology, aestheticElementIds, or motionPresetId',
            });
          }
          const designSpec = orchestrator.selectDesignDirectionForRun(
            runId,
            { directionId, topology, aestheticElementIds, motionPresetId },
            actorTag
          );
          return sendJson(res, 200, { designSpec });
        }

        const designRefMatch = pathname.match(/^\/api\/runs\/([^/]+)\/design-refs\/([^/]+)$/);
        if (designRefMatch && method === 'GET') {
          const runId = decodeURIComponent(designRefMatch[1]!);
          const filename = decodeURIComponent(designRefMatch[2]!);
          const ref = orchestrator.readDesignReferenceForRun(runId, filename);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': ref.mimeType,
            'cache-control': 'no-store',
            'content-length': String(ref.buffer.length),
          });
          res.end(ref.buffer);
          return;
        }

        const exportMatch = pathname.match(/^\/api\/runs\/([^/]+)\/export$/);
        if (exportMatch && method === 'GET') {
          const runId = decodeURIComponent(exportMatch[1]!);
          const markdown = orchestrator.exportRunReportMarkdown(runId);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'text/markdown; charset=utf-8',
            'content-disposition': `attachment; filename="forgeflow-audit-${runId.slice(0, 8)}.md"`,
          });
          res.end(markdown);
          return;
        }

        const downloadMatch = pathname.match(/^\/api\/runs\/([^/]+)\/download$/);
        if (downloadMatch && method === 'GET') {
          const runId = decodeURIComponent(downloadMatch[1]!);
          await orchestrator.streamWorkspaceArchive(runId, res, SECURITY_HEADERS);
          return;
        }

        const terminalExportMatch = pathname.match(/^\/api\/runs\/([^/]+)\/export-terminal$/);
        if (terminalExportMatch && method === 'GET') {
          const runId = decodeURIComponent(terminalExportMatch[1]!);
          await orchestrator.streamTerminalExportArchive(runId, res, SECURITY_HEADERS);
          return;
        }

        // ---- Human Approval Gates ----
        const gateMatch = pathname.match(/^\/api\/gates\/([^/]+)\/resolve$/);
        if (gateMatch && method === 'POST') {
          if (!canWriteProjects(actor.role)) {
            return sendJson(res, 403, { error: '权限不足：viewer 角色不可审批卡点' });
          }
          const gateId = decodeURIComponent(gateMatch[1]!);
          const body = await readJsonBody<{ action?: GateAction; note?: string }>(
            req,
            maxBodyBytes
          );
          if (!body.action || !['approve', 'changes_requested', 'reject'].includes(body.action)) {
            return sendJson(res, 400, { error: 'Invalid gate action' });
          }
          const targetGate = db.getGate(gateId);
          if (
            targetGate &&
            body.action === 'approve' &&
            (targetGate.gateKey === 'GATE_FREEZE_WINDOW' ||
              targetGate.gateKey === 'GATE_BUDGET_EXCEEDED' ||
              targetGate.gateKey === 'GATE_DESTRUCTIVE_SQL') &&
            !canManageUsers(actor.role)
          ) {
            return sendJson(res, 403, {
              error:
                '权限不足：发布冻结窗破窗、超预算熔断与破坏性 SQL 删表放行仅限 admin 管理员审批',
            });
          }
          const gate = orchestrator.resolveGate(gateId, body.action, body.note, actorTag);
          return sendJson(res, 200, { gate });
        }

        return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
      }

      // ---- Ephemeral Live Preview Reverse Proxy (/preview/:runId/*) ----
      const previewProxyMatch = pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
      if (previewProxyMatch) {
        const runId = decodeURIComponent(previewProxyMatch[1]!);
        if (
          auth.isTeamAuthActive() &&
          req.method !== 'OPTIONS' &&
          !auth.authenticate(req) &&
          !previewManager.hasValidPreviewAccessKey(runId, req)
        ) {
          return sendJson(res, 401, { error: '请先登录团队账号后再访问实时预览环境' });
        }
        const subPath = previewProxyMatch[2];
        if (!subPath) {
          res.writeHead(302, { location: `/preview/${encodeURIComponent(runId)}/` });
          res.end();
          return;
        }
        previewManager.proxyHttpRequest(runId, `${subPath}${url.search}`, req, res);
        return;
      }

      // ---- Static Web UI in production ----
      if (fs.existsSync(staticDir)) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const candidate = path.resolve(staticDir, rel);
        const targetFile =
          isPathInsideRoot(staticDir, candidate) &&
          fs.existsSync(candidate) &&
          fs.statSync(candidate).isFile()
            ? candidate
            : path.join(staticDir, 'index.html');
        if (fs.existsSync(targetFile)) {
          const ext = path.extname(targetFile);
          const headers: Record<string, string> = {
            ...SECURITY_HEADERS,
            'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
          };
          if (ext === '.html') {
            headers['content-security-policy'] = HTML_CSP_HEADER;
          }
          res.writeHead(200, headers);
          fs.createReadStream(targetFile).pipe(res);
          return;
        }
      }

      sendJson(res, 200, {
        name: 'ForgeFlow Cloud & Team API Server',
        hint: 'Run `pnpm dev` for Vite UI at http://127.0.0.1:5178 or `pnpm build && pnpm start` to serve built UI.',
      });
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message });
      }
      const msg = err instanceof Error ? err.message : 'Internal server error';
      sendJson(res, 400, { error: msg });
    }
  });

  server.on('close', () => {
    clearInterval(sseHeartbeat);
    watchdog.stop();
    void previewManager.stopAll();
    orchestrator.off('stream', onStream);
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
  });

  const gracefulShutdown = async (signalName = 'SIGTERM'): Promise<void> => {
    watchdog.stop();
    await previewManager.stopAll();
    await orchestrator.shutdown(signalName);
    await new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      const forceTimer = setTimeout(resolve, 5000);
      forceTimer.unref();
      server.close(() => {
        clearTimeout(forceTimer);
        resolve();
      });
    });
    try {
      await pgAdapter?.close();
    } catch {
      // ignore pg close errors
    }
    try {
      db.close();
    } catch {
      // ignore double close
    }
  };

  return { server, db, orchestrator, watchdog, previewManager, runners, auth, gracefulShutdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 4318);
  const app = createForgeFlowServer();
  app.server.listen(port, '0.0.0.0', () => {
    console.log(`[forgeflow] Cloud & Team Server listening on http://0.0.0.0:${port}`);
  });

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
