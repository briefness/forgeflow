import crypto from 'node:crypto';
import type { Hono } from 'hono';
import { z } from 'zod';
import { canWriteProjects, extractRequestToken, type UserRole } from '../../core/auth.js';
import type { FastAutoFixConfig } from '../../core/types.js';
import { handleChatOpsWebhook } from '../../core/chatops.js';
import { validateLlmBaseUrl } from '../../core/security.js';
import { resolveControlPlaneStorageConfig } from '../../core/storage-port.js';
import { formatPrometheusMetrics, incrementMetric } from '../../core/telemetry.js';
import {
  buildSessionCookie, getClientIp, LOGIN_MAX_ATTEMPTS, LOGIN_MAX_IP_ATTEMPTS,
  readContextJson, SECURITY_HEADERS,
} from '../http-helpers.js';
import type { AppEnv, ServerRouteDeps } from './context.js';

const FAST_AUTOFIX_KEY = 'fast_autofix_config';
const RoleSchema = z.enum(['admin', 'developer', 'viewer']).catch('developer');
const safeTimingEq = (a: string, b: string) =>
  Boolean(b) && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function registerPublicAndAuthRoutes(app: Hono<AppEnv>, api: Hono<AppEnv>, deps: ServerRouteDeps): void {
  const { db, auth, runners, orchestrator, loginLimiter, maxBodyBytes, getPgAdapter, json, needAdmin, runnersPayload } = deps;

  app.get('/api/health', async (c) => {
    incrementMetric('forgeflow_http_health_requests_total');
    const storage = resolveControlPlaneStorageConfig();
    const pg = getPgAdapter();
    const storageReadiness = pg ? await pg.checkReadiness() : undefined;
    return json(c, {
      ok: true, service: 'forgeflow', storageDriver: storage.driver,
      ...(storageReadiness ? { storageReadiness } : {}),
      authMode: auth.isTeamAuthActive() ? 'team' : 'local',
      queue: orchestrator.getQueueStatus(),
    });
  });

  app.get('/api/metrics', (c) => {
    if (auth.isTeamAuthActive()) {
      const metricsToken = process.env.FORGEFLOW_METRICS_TOKEN?.trim() || '';
      const provided = String(c.req.header('x-metrics-token') ?? '').trim()
        || String(c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
      const hasToken = Boolean(metricsToken) && safeTimingEq(provided, metricsToken);
      const actor = hasToken ? null : auth.authenticate(c.env.incoming);
      if (!hasToken && !actor) {
        return json(c, { error: '未授权访问监控指标：请先登录或提供有效的 FORGEFLOW_METRICS_TOKEN' }, 401);
      }
    }
    return new Response(formatPrometheusMetrics(), {
      status: 200,
      headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
    });
  });

  app.get('/api/auth/me', (c) => json(c, {
    teamAuthActive: auth.isTeamAuthActive(),
    hasUsers: db.countUsers() > 0,
    requiresBootstrapToken: Boolean(process.env.FORGEFLOW_BOOTSTRAP_TOKEN?.trim()),
    user: auth.authenticate(c.env.incoming),
  }));

  app.post('/api/auth/bootstrap', async (c) => {
    const ip = getClientIp(c.env.incoming);
    const bootKey = `${ip}::bootstrap`;
    loginLimiter.check(bootKey, 20);
    if (db.countUsers() > 0) {
      loginLimiter.recordFailure(bootKey);
      return json(c, { error: '团队管理员已初始化，请使用管理员账号登录添加成员' }, 403);
    }
    const body = await readContextJson<{ username?: string; displayName?: string; password?: string; bootstrapToken?: string }>(c, maxBodyBytes);
    const expected = process.env.FORGEFLOW_BOOTSTRAP_TOKEN?.trim() || '';
    if (expected) {
      const provided = String(c.req.header('x-bootstrap-token') ?? c.req.header('x-forgeflow-bootstrap-token') ?? body.bootstrapToken ?? '').trim();
      if (!safeTimingEq(provided, expected)) {
        loginLimiter.recordFailure(bootKey);
        return json(c, { error: 'BOOTSTRAP_TOKEN_INVALID: 请提供正确的初始管理员引导密钥 (FORGEFLOW_BOOTSTRAP_TOKEN)' }, 403);
      }
    }
    loginLimiter.reset(bootKey);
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

  // ---- Protected Runner Settings, API Tokens & Team Users ----
  api.get('/settings/runners', (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可查看或配置全局模型凭据');
    return json(c, runnersPayload());
  });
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

  const readFastAutoFix = (): FastAutoFixConfig => {
    const saved = db.getAppSetting<Partial<FastAutoFixConfig>>(FAST_AUTOFIX_KEY);
    return {
      enabled: Boolean(saved?.enabled),
      runnerId: typeof saved?.runnerId === 'string' && saved.runnerId.trim() ? saved.runnerId.trim() : null,
      model: typeof saved?.model === 'string' && saved.model.trim() ? saved.model.trim().slice(0, 120) : null,
    };
  };
  api.get('/settings/fast-autofix', (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可查看 Fast AutoFix 通道配置');
    return json(c, { fastAutoFix: readFastAutoFix() });
  });
  api.put('/settings/fast-autofix', async (c) => {
    needAdmin(c, '权限不足：仅 admin 管理员可修改 Fast AutoFix 通道配置');
    const body = await readContextJson<Partial<FastAutoFixConfig>>(c, maxBodyBytes);
    const runnerId = typeof body.runnerId === 'string' && body.runnerId.trim() ? body.runnerId.trim() : null;
    if (runnerId && !runners.listInfo().some((r) => r.id === runnerId)) {
      return json(c, { error: `未知的 Runner: ${runnerId}` }, 400);
    }
    const next: FastAutoFixConfig = {
      enabled: Boolean(body.enabled),
      runnerId,
      model: typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 120) : null,
    };
    db.setAppSetting(FAST_AUTOFIX_KEY, next);
    return json(c, { ...runnersPayload(), fastAutoFix: next });
  });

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
}
