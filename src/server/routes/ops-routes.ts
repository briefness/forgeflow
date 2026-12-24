import type { Hono } from 'hono';
import { z } from 'zod';
import { listReleaseTagsAsync } from '../../core/git.js';
import { deleteProjectLesson, listProjectLessons, recordProjectLesson, type LessonCategory } from '../../core/lessons-memory.js';
import { getProfileById, recommendProfile } from '../../core/profiles/registry.js';
import { deleteFeatureFlag, listFeatureFlags, upsertFeatureFlag } from '../../core/release-policy.js';
import { bootWorkspaceServer } from '../../core/runtime-verifier.js';
import { deleteProjectSecret, listProjectSecretKeys, saveProjectSecret } from '../../core/security.js';
import { runShadowTrafficReplay } from '../../core/shadow-replay.js';
import { readContextJson } from '../http-helpers.js';
import type { AppEnv, ServerRouteDeps } from './context.js';

const LessonCategorySchema = z.enum(['incident', 'gate_feedback', 'repair_pattern', 'manual']).catch('manual');

export function registerOpsRoutes(api: Hono<AppEnv>, deps: ServerRouteDeps): void {
  const { db, orchestrator, watchdog, maxBodyBytes, json, needWrite, needProject } = deps;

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
    return json(c, {
      flags: upsertFeatureFlag(project.workspacePath, {
        key: body.key ?? '', enabled: Boolean(body.enabled), rolloutPercent: body.rolloutPercent,
        description: body.description, actor: c.get('actorTag'),
      }),
    });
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
}
