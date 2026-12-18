import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getRequestListener, type HttpBindings } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import {
  canManageUsers, canWriteProjects, extractRequestToken, TeamAuthService,
  type AuthenticatedActor, type UserRole,
} from '../core/auth.js';
import { handleChatOpsWebhook } from '../core/chatops.js';
import {
  listIconAestheticLibrary, listInteractionDesignLibrary, listMotion3dLibrary, listWebglStagePresets,
} from '../core/aesthetic-taxonomy.js';
import {
  listAllAestheticElements, listAllInteractionTopologies, listAllMotionPresets, type DesignUploadInput,
} from '../core/design-system.js';
import { ForgeFlowDB } from '../core/db.js';
import { listReleaseTagsAsync } from '../core/git.js';
import { deleteProjectLesson, listProjectLessons, recordProjectLesson, type LessonCategory } from '../core/lessons-memory.js';
import { detectMobileToolchain } from '../core/mobile-verifier.js';
import { PipelineOrchestrator } from '../core/orchestrator.js';
import { LivePreviewManager } from '../core/preview-manager.js';
import { deleteFeatureFlag, listFeatureFlags, upsertFeatureFlag } from '../core/release-policy.js';
import { bootWorkspaceServer } from '../core/runtime-verifier.js';
import { runShadowTrafficReplay } from '../core/shadow-replay.js';
import { ProductionWatchdog } from '../core/watchdog.js';
import { getProfileById, listProfiles, recommendProfile } from '../core/profiles/registry.js';
import {
  BACKEND_FRAMEWORKS, CSS_LIBRARIES, DATABASE_CHOICES, FRONTEND_FRAMEWORKS, UI_LIBRARIES,
} from '../core/profiles/framework-catalog.js';
import { RunnerRegistry } from '../core/runners/registry.js';
import { isDockerAvailable } from '../core/sandbox.js';
import {
  deleteProjectSecret, isPathInsideRoot, listProjectSecretKeys, saveProjectSecret, validateLlmBaseUrl,
} from '../core/security.js';
import {
  DEPLOY_TARGETS, MOBILE_TEST_TARGETS, PIPELINE_STAGES,
  type CreateProjectInput, type GateAction, type PipelineStreamEvent, type ProjectRecord, type UpdateProjectInput,
} from '../core/types.js';
import { detectBrowserToolchain } from '../core/web-browser-verifier.js';
import { formatPrometheusMetrics, incrementMetric } from '../core/telemetry.js';
import { createPostgresControlPlaneAdapter, type PostgresControlPlaneAdapter } from '../core/postgres-adapter.js';
import { resolveControlPlaneStorageConfig } from '../core/storage-port.js';
import {
  buildSessionCookie, cacheableResponse, checkPreviewIsolationAndCsrf, getClientIp, HTML_CSP_HEADER,
  HttpError, LOGIN_MAX_ATTEMPTS, LOGIN_MAX_IP_ATTEMPTS, LoginRateLimiter, MAX_JSON_BODY_BYTES,
  MAX_SSE_CLIENT_BUFFER_BYTES, MIME_TYPES, readContextJson, resolveRepoRootDir,
  sanitizeDownloadFilename, SECURITY_HEADERS, sendJson,
} from './http-helpers.js';

type AppEnv = {
  Bindings: HttpBindings;
  Variables: { actor: AuthenticatedActor; actorTag: string };
};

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

const DESIGN_ARTIFACT_KINDS = new Set(['prototype', 'figma-svg', 'figma-tokens', 'tokens-css', 'design-md']);
const PRIVILEGED_GATES = new Set(['GATE_FREEZE_WINDOW', 'GATE_BUDGET_EXCEEDED', 'GATE_DESTRUCTIVE_SQL']);
const GateResolveSchema = z.object({ action: z.enum(['approve', 'changes_requested', 'reject']), note: z.string().optional() });
const LessonCategorySchema = z.enum(['incident', 'gate_feedback', 'repair_pattern', 'manual']).catch('manual');
const RoleSchema = z.enum(['admin', 'developer', 'viewer']).catch('developer');

const safeTimingEq = (a: string, b: string) =>
  Boolean(b) && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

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
  const needWrite = (c: Context<AppEnv>, msg: string) => {
    if (!canWriteProjects(c.get('actor').role)) throw new HttpError(403, msg);
  };
  const needAdmin = (c: Context<AppEnv>, msg: string) => {
    if (!canManageUsers(c.get('actor').role)) throw new HttpError(403, msg);
  };
  const needProject = (id: string): ProjectRecord => {
    const p = db.getProject(id);
    if (!p) throw new HttpError(404, 'Project not found');
    return p;
  };
  const runnersPayload = () => ({
    configs: runners.listConfigurableSummaries(),
    runners: runners.listInfo(),
    detectedOllamaModels: runners.getDetectedOllamaModels(),
  });
  const slugForRun = (runId: string) => {
    const run = db.getRun(runId);
    return (run ? db.getProject(run.projectId)?.slug : null) || runId.slice(0, 8);
  };

  app.use('/api/*', async (c, next) => {
    const blocked = checkPreviewIsolationAndCsrf(c.env.incoming, c.req.method, c.req.path);
    if (blocked) return json(c, { error: blocked }, 403);
    await next();
  });

  // ---- Public Health, Metrics, Auth & ChatOps ----
  app.get('/api/health', async (c) => {
    incrementMetric('forgeflow_http_health_requests_total');
    const storage = resolveControlPlaneStorageConfig();
    const storageReadiness = pgAdapter ? await pgAdapter.checkReadiness() : undefined;
    return json(c, {
      ok: true, service: 'forgeflow', storageDriver: storage.driver,
      ...(storageReadiness ? { storageReadiness } : {}),
      authMode: auth.isTeamAuthActive() ? 'team' : 'local',
      queue: orchestrator.getQueueStatus(),
    });
  });

  app.get('/api/metrics', () => new Response(formatPrometheusMetrics(), {
    status: 200,
    headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
  }));

  app.get('/api/auth/me', (c) => json(c, {
    teamAuthActive: auth.isTeamAuthActive(),
    hasUsers: db.countUsers() > 0,
    requiresBootstrapToken: Boolean(process.env.FORGEFLOW_BOOTSTRAP_TOKEN?.trim()),
    user: auth.authenticate(c.env.incoming),
  }));

  app.post('/api/auth/bootstrap', async (c) => {
    if (db.countUsers() > 0) return json(c, { error: '团队管理员已初始化，请使用管理员账号登录添加成员' }, 403);
    const body = await readContextJson<{ username?: string; displayName?: string; password?: string; bootstrapToken?: string }>(c, maxBodyBytes);
    const expected = process.env.FORGEFLOW_BOOTSTRAP_TOKEN?.trim() || '';
    if (expected) {
      const provided = String(c.req.header('x-bootstrap-token') ?? c.req.header('x-forgeflow-bootstrap-token') ?? body.bootstrapToken ?? '').trim();
      if (!safeTimingEq(provided, expected)) {
        return json(c, { error: 'BOOTSTRAP_TOKEN_INVALID: 请提供正确的初始管理员引导密钥 (FORGEFLOW_BOOTSTRAP_TOKEN)' }, 403);
      }
    }
    const user = await auth.registerUserAsync({
      username: body.username ?? 'admin', displayName: body.displayName ?? '团队管理员',
      password: body.password ?? '', role: 'admin',
    });
    const { token } = await auth.loginAsync(user.username, body.password ?? '');
    return json(c, { user, token }, 201, { 'set-cookie': buildSessionCookie(c.env.incoming, token, 604800) });
  });

  app.post('/api/auth/login', async (c) => {
    const body = await readContextJson<{ username?: string; password?: string }>(c, maxBodyBytes);
    const ip = getClientIp(c.env.incoming);
    const ipKey = `${ip}::*`, rateKey = `${ip}::${(body.username ?? '').trim().toLowerCase()}`;
    loginLimiter.check(ipKey, LOGIN_MAX_IP_ATTEMPTS);
    loginLimiter.check(rateKey, LOGIN_MAX_ATTEMPTS);
    try {
      const { user, token } = await auth.loginAsync(body.username ?? '', body.password ?? '');
      loginLimiter.reset(rateKey);
      return json(c, { user, token }, 200, { 'set-cookie': buildSessionCookie(c.env.incoming, token, 604800) });
    } catch (err) {
      loginLimiter.recordFailure(ipKey);
      loginLimiter.recordFailure(rateKey);
      throw err;
    }
  });

  app.post('/api/auth/logout', (c) => {
    auth.logout(extractRequestToken(c.env.incoming));
    return json(c, { ok: true }, 200, {
      'set-cookie': buildSessionCookie(c.env.incoming, '', 0),
      'clear-site-data': '"cookies", "storage"',
    });
  });

  app.post('/api/chatops/webhook', async (c) => {
    const body = await readContextJson<Record<string, unknown>>(c, maxBodyBytes);
    if (body.type === 'url_verification' && typeof body.challenge === 'string') return json(c, { challenge: body.challenge });
    const expected = process.env.FORGEFLOW_CHATOPS_TOKEN?.trim() || '';
    const candidate = String(c.req.header('x-chatops-token') ?? '').trim() || extractRequestToken(c.env.incoming) || '';
    if (!safeTimingEq(candidate, expected)) {
      if (expected) return json(c, { error: 'ChatOps Webhook 鉴权失败（无效或缺失 x-chatops-token）' }, 401);
      if (auth.isTeamAuthActive()) {
        const actor = auth.authenticate(c.env.incoming);
        if (!actor) return json(c, { error: '未登录或未配置 FORGEFLOW_CHATOPS_TOKEN' }, 401);
        if (!canWriteProjects(actor.role)) return json(c, { error: '权限不足：viewer 角色不可执行 ChatOps 指令' }, 403);
      }
    }
    const result = await handleChatOpsWebhook(body, db, orchestrator);
    return json(c, result, result.ok ? 200 : 400);
  });

  // ---- Protected API Boundary ----
  const api = new Hono<AppEnv>();
  api.use('*', async (c, next) => {
    const actor = auth.authenticate(c.env.incoming);
    if (!actor) return json(c, { error: '未登录或会话已过期，请先登录团队账号' }, 401);
    c.set('actor', actor);
    c.set('actorTag', `${actor.username} (${actor.role})`);
    await next();
  });

  api.get('/meta', (c) => json(c, {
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
      frontend: FRONTEND_FRAMEWORKS.map(({ id, name, shortName, tagline, bestFor, moduleLayout }) => ({ id, name, shortName, tagline, bestFor, moduleLayout })),
      backend: BACKEND_FRAMEWORKS.map(({ id, name, shortName, tagline, bestFor, moduleLayout }) => ({ id, name, shortName, tagline, bestFor, moduleLayout })),
      database: DATABASE_CHOICES.map(({ id, name, shortName, tagline }) => ({ id, name, shortName, tagline })),
      uiLibraries: UI_LIBRARIES.map(({ id, name, shortName, tagline, bestFor, usesBuiltinUiKit }) => ({ id, name, shortName, tagline, bestFor, usesBuiltinUiKit })),
      cssLibraries: CSS_LIBRARIES.map(({ id, name, shortName, githubRepo, tagline, bestFor, requiresBuild }) => ({ id, name, shortName, githubRepo, tagline, bestFor, requiresBuild })),
    },
    queue: orchestrator.getQueueStatus(),
    teamAuthActive: auth.isTeamAuthActive(),
    currentUser: c.get('actor'),
  }));

  // ---- Runner Settings ----
  api.get('/settings/runners', (c) => { needAdmin(c, '权限不足：仅 admin 管理员可查看或配置全局模型凭据'); return json(c, runnersPayload()); });
  api.put('/settings/runners', async (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可修改全局模型凭据');
    const body = await readContextJson<{ runnerId?: string; apiKey?: string | null; clearApiKey?: boolean; baseUrl?: string | null; model?: string | null; enabled?: boolean }>(c, maxBodyBytes);
    const runnerId = String(body.runnerId ?? '').trim();
    if (!runnerId || !runners.isConfigurableRunner(runnerId)) return json(c, { error: `不支持在线配置的 Runner: ${runnerId}` }, 400);
    const saved = db.upsertRunnerConfig({
      runnerId, apiKey: body.apiKey, clearApiKey: Boolean(body.clearApiKey), enabled: body.enabled,
      baseUrl: body.baseUrl !== undefined ? (body.baseUrl?.trim() ? validateLlmBaseUrl(body.baseUrl) : null) : undefined,
      model: body.model !== undefined ? (body.model?.trim() ? body.model.trim().slice(0, 120) : null) : undefined,
    });
    if (runnerId === 'api-ollama') await runners.refreshOllamaStatus(saved.baseUrl);
    return json(c, runnersPayload());
  });
  api.delete('/settings/runners/:runnerId', (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可重置全局模型凭据');
    db.deleteRunnerConfig(c.req.param('runnerId'));
    return json(c, runnersPayload());
  });
  api.post('/settings/runners/ollama-probe', async (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可探测模型节点');
    const body = await readContextJson<{ baseUrl?: string | null }>(c, maxBodyBytes);
    const probe = await runners.refreshOllamaStatus(body.baseUrl?.trim() ? validateLlmBaseUrl(body.baseUrl) : null);
    return json(c, { probe, ...runnersPayload() });
  });
  api.post('/settings/runners/test', async (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可测试模型连通性');
    const body = await readContextJson<{ runnerId?: string; apiKey?: string | null; baseUrl?: string | null; model?: string | null }>(c, maxBodyBytes);
    const runnerId = String(body.runnerId ?? '').trim();
    if (!runnerId || !runners.isConfigurableRunner(runnerId)) return json(c, { error: `不支持在线连通性测试的 Runner: ${runnerId}` }, 400);
    const result = await runners.testApiRunnerConnection(runnerId, {
      apiKey: body.apiKey, model: body.model,
      baseUrl: body.baseUrl?.trim() ? validateLlmBaseUrl(body.baseUrl) : null,
    });
    return json(c, { result });
  });

  // ---- API Tokens & Team Users ----
  api.get('/auth/tokens', (c) => json(c, { tokens: auth.listApiTokens(c.get('actor').id) }));
  api.post('/auth/tokens', async (c) => {
    const body = await readContextJson<{ name?: string }>(c, maxBodyBytes);
    return json(c, auth.createApiToken(c.get('actor').id, body.name ?? ''), 201);
  });
  api.delete('/auth/tokens/:tokenId', (c) => {
    const revoked = auth.revokeApiToken(c.req.param('tokenId'), c.get('actor').id);
    return json(c, { revoked }, revoked ? 200 : 404);
  });

  api.get('/users', (c) => json(c, { users: db.listUsers() }));
  api.post('/users', async (c) => {
    needAdmin(c, '权限不足：仅 admin 角色可添加团队成员');
    const body = await readContextJson<{ username?: string; displayName?: string; password?: string; role?: UserRole }>(c, maxBodyBytes);
    const user = await auth.registerUserAsync({
      username: body.username ?? '', displayName: body.displayName ?? '',
      password: body.password ?? '', role: RoleSchema.parse(body.role),
    });
    return json(c, { user }, 201);
  });
  api.patch('/users/:userId', async (c) => {
    needAdmin(c, '权限不足：仅 admin 角色可修改成员权限或重置密码');
    const body = await readContextJson<{ role?: UserRole; password?: string }>(c, maxBodyBytes);
    return json(c, { user: await auth.updateUserAsync(c.req.param('userId'), body) });
  });
  api.delete('/users/:userId', (c) => {
    needAdmin(c, '权限不足：仅 admin 角色可移除团队成员');
    const deleted = auth.deleteUser(c.req.param('userId'), c.get('actor').id);
    return json(c, { deleted }, deleted ? 200 : 404);
  });

  // ---- Projects ----
  api.get('/projects', (c) => json(c, { projects: db.listProjects() }));
  api.post('/projects', async (c) => {
    needWrite(c, '权限不足：viewer 角色仅支持只读审阅');
    const body = await readContextJson<CreateProjectInput & { autoStart?: boolean }>(c, maxBodyBytes);
    const project = await orchestrator.createProjectAsync({ ...body, createdBy: c.get('actorTag') });
    const run = body.autoStart !== false ? orchestrator.startRun(project.id, { triggeredBy: c.get('actorTag') }) : null;
    return json(c, { project: db.getProject(project.id), run }, 201);
  });
  api.get('/projects/:projectId', (c) => {
    const project = needProject(c.req.param('projectId'));
    return json(c, { project, runs: db.listRunsForProject(project.id) });
  });
  api.patch('/projects/:projectId', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可修改项目配置');
    const body = await readContextJson<UpdateProjectInput>(c, maxBodyBytes);
    return json(c, { project: orchestrator.updateProjectSettings(c.req.param('projectId'), body, c.get('actorTag')) });
  });
  api.delete('/projects/:projectId', (c) => {
    needWrite(c, '权限不足：viewer 角色不可删除项目');
    const deleted = orchestrator.deleteProject(c.req.param('projectId'), c.get('actorTag'));
    return json(c, { deleted }, deleted ? 200 : 404);
  });

  // ---- Project Design, Secrets, Lessons, Flags, Shadow Replay & Day-2 Ops ----
  api.get('/projects/:projectId/design', (c) => { needProject(c.req.param('projectId')); return json(c, orchestrator.getProjectDesign(c.req.param('projectId'))); });
  api.post('/projects/:projectId/design', async (c) => {
    needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可上传或修改设计稿');
    const body = await readContextJson<DesignUploadInput>(c, Math.max(maxBodyBytes, 16 * 1024 * 1024));
    return json(c, orchestrator.updateProjectDesign(c.req.param('projectId'), body, c.get('actorTag')));
  });
  api.get('/projects/:projectId/design/artifacts/:kind', (c) => {
    const kind = c.req.param('kind');
    if (!DESIGN_ARTIFACT_KINDS.has(kind)) return json(c, { error: `Unknown API route: GET ${c.req.path}` }, 404);
    const wantDownload = c.req.query('download') === '1';
    const artifact = orchestrator.readProjectDesignArtifact(
      c.req.param('projectId'),
      kind as 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md',
      { raw: c.req.query('raw') === '1', rawDownload: wantDownload }
    );
    const headers: Record<string, string> = { 'content-type': artifact.contentType };
    if (kind === 'prototype') {
      headers['x-frame-options'] = 'SAMEORIGIN';
      headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";
    } else if (kind === 'figma-svg') {
      headers['x-frame-options'] = 'SAMEORIGIN';
      headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'";
    }
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(artifact.filename)}"`;
    return cacheableResponse(c, Buffer.from(artifact.content, 'utf8'), headers);
  });
  api.get('/projects/:projectId/design-refs/:filename', (c) => {
    const ref = orchestrator.readProjectDesignReference(c.req.param('projectId'), c.req.param('filename'));
    return cacheableResponse(c, ref.buffer, { 'content-type': ref.mimeType });
  });

  api.get('/projects/:projectId/secrets', (c) => json(c, { keys: listProjectSecretKeys(needProject(c.req.param('projectId')).workspacePath) }));
  api.post('/projects/:projectId/secrets', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可修改项目密钥');
    const body = await readContextJson<{ key?: string; value?: string }>(c, maxBodyBytes);
    if (!body.key || typeof body.value !== 'string') return json(c, { error: '请提供合法的 key 与 value' }, 400);
    return json(c, { keys: saveProjectSecret(project.workspacePath, body.key, body.value) });
  });
  api.delete('/projects/:projectId/secrets/:key', (c) => {
    needWrite(c, '权限不足：viewer 角色不可删除项目密钥');
    return json(c, { keys: deleteProjectSecret(needProject(c.req.param('projectId')).workspacePath, c.req.param('key')) });
  });

  api.get('/projects/:projectId/lessons', (c) => json(c, { lessons: listProjectLessons(needProject(c.req.param('projectId')).workspacePath) }));
  api.post('/projects/:projectId/lessons', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可写入免疫记忆库');
    const body = await readContextJson<{ category?: LessonCategory; title?: string; rule?: string }>(c, maxBodyBytes);
    const lesson = recordProjectLesson(project.workspacePath, {
      category: LessonCategorySchema.parse(body.category), title: body.title ?? '', rule: body.rule ?? '', source: c.get('actorTag'),
    });
    return json(c, { lesson, lessons: listProjectLessons(project.workspacePath) }, 201);
  });
  api.delete('/projects/:projectId/lessons/:lessonId', (c) => {
    needWrite(c, '权限不足：viewer 角色不可删除免疫记忆');
    const project = needProject(c.req.param('projectId'));
    const deleted = deleteProjectLesson(project.workspacePath, c.req.param('lessonId'));
    return json(c, { deleted, lessons: listProjectLessons(project.workspacePath) }, deleted ? 200 : 404);
  });

  api.get('/projects/:projectId/flags', (c) => json(c, { flags: listFeatureFlags(needProject(c.req.param('projectId')).workspacePath) }));
  api.post('/projects/:projectId/flags', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可修改特性开关');
    const body = await readContextJson<{ key?: string; enabled?: boolean; rolloutPercent?: number; description?: string }>(c, maxBodyBytes);
    return json(c, { flags: upsertFeatureFlag(project.workspacePath, { key: body.key ?? '', enabled: Boolean(body.enabled), rolloutPercent: body.rolloutPercent, description: body.description, actor: c.get('actorTag') }) });
  });
  api.delete('/projects/:projectId/flags/:key', (c) => {
    needWrite(c, '权限不足：viewer 角色不可删除特性开关');
    return json(c, { flags: deleteFeatureFlag(needProject(c.req.param('projectId')).workspacePath, c.req.param('key')) });
  });

  api.post('/projects/:projectId/shadow-replay', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可触发影子流量回放');
    const project = needProject(c.req.param('projectId'));
    const body = await readContextJson<{ productionUrl?: string; stagingBaseUrl?: string; paths?: string[] }>(c, maxBodyBytes);
    const prodUrl = body.productionUrl?.trim() || project.productionUrl;
    if (!prodUrl) return json(c, { error: '请先配置项目 productionUrl 或在请求中传入 productionUrl' }, 400);
    if (body.stagingBaseUrl?.trim()) {
      return json(c, await runShadowTrafficReplay({ productionUrl: prodUrl, stagingBaseUrl: body.stagingBaseUrl.trim(), paths: body.paths }));
    }
    const profile = (project.resolvedProfileId ? getProfileById(project.resolvedProfileId) : null) ??
      recommendProfile(project.requirement, project.requestedProfileId).profile;
    const booted = await bootWorkspaceServer(project.workspacePath, profile.targetType, {
      startCommand: project.appStartCommand, healthPath: project.appHealthPath, sandboxMode: project.sandboxMode, dockerImage: project.sandboxImage,
    });
    if (!booted) return json(c, { error: '当前项目工作区无法启动临时预发实例进行影子回放' }, 400);
    try {
      return json(c, await runShadowTrafficReplay({
        productionUrl: prodUrl, stagingBaseUrl: booted.baseUrl,
        paths: body.paths ?? [...new Set([booted.healthPath, booted.collectionPath])],
      }));
    } finally {
      await booted.close();
    }
  });

  api.get('/projects/:projectId/incidents', async (c) => {
    const project = needProject(c.req.param('projectId'));
    return json(c, {
      incidents: db.listIncidentsForProject(project.id),
      releaseTags: await listReleaseTagsAsync(project.workspacePath),
      watchdogStatus: watchdog.getStatus(project.id),
    });
  });
  api.post('/projects/:projectId/incidents', async (c) => {
    needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可上报线上事故');
    const body = await readContextJson<Record<string, unknown>>(c, maxBodyBytes);
    return json(c, await orchestrator.reportIncident(c.req.param('projectId'), { ...body, reportedBy: String(body.reportedBy ?? c.get('actorTag')) }), 201);
  });
  api.post('/projects/:projectId/rollback', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可执行生产回滚');
    const body = await readContextJson<{ targetTag?: string; reason?: string; incidentId?: string }>(c, maxBodyBytes);
    return json(c, await orchestrator.rollbackProject(c.req.param('projectId'), { ...body, actor: c.get('actorTag') }));
  });
  api.post('/projects/:projectId/probe', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可触发线上探测');
    return json(c, { watchdogStatus: await watchdog.probeProjectNow(c.req.param('projectId')) });
  });
  api.post('/incidents/:incidentId/hotfix', (c) => {
    needWrite(c, '权限不足：viewer 角色不可发起 AI 热修');
    return json(c, orchestrator.startHotfixForIncident(c.req.param('incidentId'), c.get('actorTag')), 201);
  });
  api.post('/incidents/:incidentId/resolve', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可关闭事故');
    const body = await readContextJson<{ note?: string }>(c, maxBodyBytes);
    return json(c, { incident: orchestrator.resolveIncident(c.req.param('incidentId'), body.note, c.get('actorTag')) });
  });

  // ---- Runs, Preview Controls, Artifacts & Gates ----
  api.post('/projects/:projectId/runs', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可发起运行');
    const body = await readContextJson<{ changeRequest?: string }>(c, maxBodyBytes);
    return json(c, { run: orchestrator.startRun(c.req.param('projectId'), { changeRequest: body.changeRequest, triggeredBy: c.get('actorTag') }) }, 201);
  });

  api.get('/runs/:runId/preview/status', (c) => json(c, { preview: previewManager.getStatus(c.req.param('runId')) }));
  api.post('/runs/:runId/preview/start', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可启动临时预览环境');
    return json(c, { preview: await orchestrator.startPreviewForRun(c.req.param('runId')) });
  });
  api.post('/runs/:runId/preview/stop', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可停止临时预览环境');
    return json(c, { stopped: await orchestrator.stopPreviewForRun(c.req.param('runId')) });
  });

  api.get('/runs/:runId', (c) => {
    const detail = orchestrator.getRunDetail(c.req.param('runId'));
    return detail ? json(c, detail) : json(c, { error: 'Run not found' }, 404);
  });
  api.get('/runs/:runId/logs', (c) =>
    db.getRun(c.req.param('runId')) ? json(c, { logs: orchestrator.getRunLogs(c.req.param('runId')) }) : json(c, { error: 'Run not found' }, 404)
  );
  api.get('/runs/:runId/logs/download', (c) => {
    const runId = c.req.param('runId');
    return new Response(orchestrator.exportRunLogsText(runId), {
      headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="forgeflow-run-${runId.slice(0, 8)}.log"` },
    });
  });
  api.post('/runs/:runId/resume', (c) => {
    needWrite(c, '权限不足：viewer 角色不可断点续跑');
    return json(c, { run: orchestrator.resumeRun(c.req.param('runId'), c.get('actorTag')) });
  });
  api.post('/runs/:runId/cancel', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可中止运行');
    const body = await readContextJson<{ reason?: string }>(c, maxBodyBytes);
    return json(c, { run: orchestrator.cancelRun(c.req.param('runId'), body.reason, c.get('actorTag')) });
  });
  api.get('/runs/:runId/file', (c) => {
    const relPath = c.req.query('path') ?? '';
    if (!relPath) return json(c, { error: 'Missing query parameter: path' }, 400);
    return json(c, { path: relPath, content: orchestrator.readWorkspaceFile(c.req.param('runId'), relPath) });
  });
  api.get('/runs/:runId/artifacts/:filename', (c) => {
    const filename = c.req.param('filename');
    return json(c, { filename, content: orchestrator.readArtifact(c.req.param('runId'), filename) });
  });
  api.get('/runs/:runId/screenshots/:filename', (c) => {
    const png = orchestrator.readScreenshotBuffer(c.req.param('runId'), c.req.param('filename'));
    return new Response(new Uint8Array(png), {
      headers: { ...SECURITY_HEADERS, 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': String(png.length) },
    });
  });
  api.get('/runs/:runId/design-prototype', (c) => {
    const runId = c.req.param('runId'), wantDownload = c.req.query('download') === '1';
    const html = orchestrator.readDesignPrototypeHtmlForRun(runId, c.req.query('direction') ?? null, c.req.query('topology') ?? null, { rawDownload: wantDownload });
    const headers: Record<string, string> = {
      'x-frame-options': 'SAMEORIGIN',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
      'content-type': 'text/html; charset=utf-8',
    };
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slugForRun(runId)}-prototype.html`)}"`;
    return cacheableResponse(c, Buffer.from(html, 'utf8'), headers);
  });
  api.get('/runs/:runId/design-figma.svg', (c) => {
    const runId = c.req.param('runId'), wantDownload = c.req.query('download') === '1';
    const svg = orchestrator.readDesignFigmaSvgForRun(runId, c.req.query('direction') ?? null, c.req.query('topology') ?? null);
    const headers: Record<string, string> = {
      'x-frame-options': 'SAMEORIGIN',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'",
      'content-type': 'image/svg+xml; charset=utf-8',
    };
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slugForRun(runId)}-figma.svg`)}"`;
    return cacheableResponse(c, Buffer.from(svg, 'utf8'), headers);
  });
  api.get('/runs/:runId/design-tokens.figma.json', (c) => {
    const runId = c.req.param('runId'), wantDownload = c.req.query('download') === '1';
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slugForRun(runId)}-figma-tokens.json`)}"`;
    return cacheableResponse(c, Buffer.from(orchestrator.readDesignFigmaTokensForRun(runId), 'utf8'), headers);
  });
  api.post('/runs/:runId/design-direction', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可切换设计方向');
    const body = await readContextJson<{ directionId?: string; topology?: string; aestheticElementIds?: string[]; motionPresetId?: string }>(c, maxBodyBytes);
    const opts = {
      directionId: body.directionId?.trim() || undefined,
      topology: body.topology?.trim() || undefined,
      aestheticElementIds: Array.isArray(body.aestheticElementIds) ? body.aestheticElementIds : undefined,
      motionPresetId: body.motionPresetId?.trim() || undefined,
    };
    if (!opts.directionId && !opts.topology && !opts.aestheticElementIds && !opts.motionPresetId) {
      return json(c, { error: 'Missing directionId, topology, aestheticElementIds, or motionPresetId' }, 400);
    }
    return json(c, { designSpec: orchestrator.selectDesignDirectionForRun(c.req.param('runId'), opts, c.get('actorTag')) });
  });
  api.get('/runs/:runId/design-refs/:filename', (c) => {
    const ref = orchestrator.readDesignReferenceForRun(c.req.param('runId'), c.req.param('filename'));
    return new Response(new Uint8Array(ref.buffer), {
      headers: { ...SECURITY_HEADERS, 'content-type': ref.mimeType, 'cache-control': 'no-store', 'content-length': String(ref.buffer.length) },
    });
  });
  api.get('/runs/:runId/export', (c) => {
    const runId = c.req.param('runId');
    return new Response(orchestrator.exportRunReportMarkdown(runId), {
      headers: { ...SECURITY_HEADERS, 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="forgeflow-audit-${runId.slice(0, 8)}.md"` },
    });
  });

  api.post('/gates/:gateId/resolve', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可审批卡点');
    const gateId = c.req.param('gateId');
    const parsed = GateResolveSchema.safeParse(await readContextJson(c, maxBodyBytes));
    if (!parsed.success) return json(c, { error: 'Invalid gate action' }, 400);
    const targetGate = db.getGate(gateId);
    if (targetGate && parsed.data.action === 'approve' && PRIVILEGED_GATES.has(targetGate.gateKey) && !canManageUsers(c.get('actor').role)) {
      return json(c, { error: '权限不足：发布冻结窗破窗、超预算熔断与破坏性 SQL 删表放行仅限 admin 管理员审批' }, 403);
    }
    return json(c, { gate: orchestrator.resolveGate(gateId, parsed.data.action as GateAction, parsed.data.note, c.get('actorTag')) });
  });

  api.all('*', (c) => json(c, { error: `Unknown API route: ${c.req.method} ${c.req.path}` }, 404));
  app.route('/api', api);

  // ---- Static Web UI & Fallback ----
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

  // Thin Node HTTP wrapper for raw URL traversal guard, SSE backpressure, tar archive streaming & preview reverse proxy
  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    if (rawUrl.includes('\0') || /(?:^|[/\\])\.\.(?:[/\\]|$)|%2e%2e/i.test(rawUrl)) {
      return sendJson(res, 400, { error: 'PATH_TRAVERSAL_BLOCKED: 非法请求路径' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const pathname = url.pathname;

    try {
      const previewMatch = pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
      if (previewMatch) {
        const runId = decodeURIComponent(previewMatch[1]!);
        if (auth.isTeamAuthActive() && method !== 'OPTIONS' && !auth.authenticate(req) && !previewManager.hasValidPreviewAccessKey(runId, req)) {
          return sendJson(res, 401, { error: '请先登录团队账号后再访问实时预览环境' });
        }
        if (!previewMatch[2]) {
          res.writeHead(302, { location: `/preview/${encodeURIComponent(runId)}/` });
          res.end();
          return;
        }
        return previewManager.proxyHttpRequest(runId, `${previewMatch[2]}${url.search}`, req, res);
      }

      if (method === 'GET' && (pathname === '/api/events' || /^\/api\/runs\/[^/]+\/(?:download|export-terminal)$/.test(pathname))) {
        const blocked = checkPreviewIsolationAndCsrf(req, method, pathname);
        if (blocked) return sendJson(res, 403, { error: blocked });
        const actor = auth.authenticate(req);
        if (!actor) return sendJson(res, 401, { error: '未登录或会话已过期，请先登录团队账号' });
        if (pathname === '/api/events') {
          res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
          res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, actor: `${actor.username} (${actor.role})` })}\n\n`);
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
    clearInterval(sseHeartbeat);
    watchdog.stop();
    void previewManager.stopAll();
    orchestrator.off('stream', onStream);
    for (const c of sseClients) c.end();
    sseClients.clear();
  });

  const gracefulShutdown = async (signalName = 'SIGTERM'): Promise<void> => {
    watchdog.stop();
    await previewManager.stopAll();
    await orchestrator.shutdown(signalName);
    await new Promise<void>((resolve) => {
      if (!server.listening) return resolve();
      const t = setTimeout(resolve, 5000);
      t.unref();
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
