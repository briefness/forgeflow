import crypto from 'node:crypto';
import type { Hono } from 'hono';
import { z } from 'zod';
import { executeDeployAdapter, executeWechatMiniProgramCi } from '../../core/deploy-adapter.js';
import { resolveFrameworkPlan } from '../../core/profiles/framework-catalog.js';
import {
  ensureReleaseArtifacts,
  getReleaseSecretPresence,
  loadReleaseConfig,
  prepareLocalRealDeviceTest,
  runReleasePreflight,
  saveCustomAppIcon,
  saveReleaseConfig,
  saveReleaseSecrets,
  type ReleaseActionResult,
  type ReleaseCenterState,
  type ReleaseSecretPatch,
} from '../../core/release-center.js';
import type { DeployTarget, ProjectRecord, RunRecord } from '../../core/types.js';
import { readContextJson } from '../http-helpers.js';
import type { AppEnv, ServerRouteDeps } from './context.js';

const DeployTargetSchema = z.enum([
  'local-sandbox',
  'docker-local',
  'webhook-cd',
  'ssh-docker',
  'eas-build',
  'wechat-miniprogram-ci',
]);

const ReleaseConfigBodySchema = z.object({
  cloud: z.object({
    deployTarget: DeployTargetSchema.optional(),
    deployEndpoint: z.string().max(400).optional(),
    productionDomain: z.string().max(400).optional(),
    autoHttpsCaddy: z.boolean().optional(),
    autoSyncApiBase: z.boolean().optional(),
  }).optional(),
  mobile: z.object({
    bundleId: z.string().max(180).optional(),
    version: z.string().max(40).optional(),
    easProjectId: z.string().max(120).optional(),
    apiBaseUrl: z.string().max(400).optional(),
    appleKeyId: z.string().max(64).optional(),
    appleIssuerId: z.string().max(80).optional(),
    appleTeamId: z.string().max(64).optional(),
    appleAscAppId: z.string().max(64).optional(),
    googlePlayTrack: z.enum(['internal', 'alpha', 'beta', 'production']).optional(),
    autoSubmitIos: z.boolean().optional(),
    autoSubmitAndroid: z.boolean().optional(),
  }).optional(),
  miniprogram: z.object({
    appId: z.string().max(64).optional(),
    version: z.string().max(40).optional(),
    desc: z.string().max(160).optional(),
    apiBaseUrl: z.string().max(400).optional(),
    robot: z.number().int().min(1).max(30).optional(),
  }).optional(),
  secrets: z.object({
    expoToken: z.string().max(512).nullable().optional(),
    appleAscKey: z.string().max(16_384).nullable().optional(),
    googlePlayJson: z.string().max(32_768).nullable().optional(),
    wechatPrivateKey: z.string().max(32_768).nullable().optional(),
    deployToken: z.string().max(1024).nullable().optional(),
    webhookSecret: z.string().max(1024).nullable().optional(),
  }).optional(),
});

const ExecuteReleaseSchema = z.object({
  channel: z.enum(['cloud', 'mobile-eas', 'wechat-preview', 'wechat-upload']),
  environment: z.enum(['staging', 'production']).optional(),
  version: z.string().max(40).optional(),
  desc: z.string().max(160).optional(),
});

function inferTerminalFormFactor(project: ProjectRecord) {
  const pid = project.resolvedProfileId ?? project.requestedProfileId;
  const targetType = pid === 'mobile-expo' ? 'mobile' : pid === 'api-service' ? 'api' : 'web';
  return resolveFrameworkPlan({
    requirement: project.requirement,
    targetType,
    preferences: project.stackPreferences ?? null,
  }).terminalFormFactor;
}

function buildState(project: ProjectRecord): ReleaseCenterState {
  const ff = inferTerminalFormFactor(project);
  return {
    config: loadReleaseConfig(project.workspacePath, project),
    secretsConfigured: getReleaseSecretPresence(project.workspacePath),
    preflight: runReleasePreflight(project.workspacePath, project, ff),
    terminalFormFactor: ff,
    deployTarget: project.deployTarget,
    deployEndpoint: project.deployEndpoint,
    productionUrl: project.productionUrl,
  };
}

function resolveSyntheticRun(project: ProjectRecord, latestRun: RunRecord | null): RunRecord {
  if (latestRun) return latestRun;
  const now = new Date().toISOString();
  return {
    id: `manual-${Date.now().toString(36)}`,
    projectId: project.id,
    iterationNo: 1,
    changeRequest: null,
    triggeredBy: 'manual-release-center',
    status: 'completed',
    currentStage: 'S6_DEPLOY_VERIFY',
    maxRepairAttempts: project.maxRepairAttempts,
    maxBudgetUsd: project.maxBudgetUsd,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    durationMs: 0,
    releaseTag: null,
    errorMessage: null,
    startedAt: now,
    finishedAt: now,
  };
}

export function registerReleaseRoutes(api: Hono<AppEnv>, deps: ServerRouteDeps): void {
  const { db, orchestrator, maxBodyBytes, json, needWrite, needProject } = deps;

  api.get('/projects/:projectId/release/config', (c) => {
    const project = needProject(c.req.param('projectId'));
    return json(c, buildState(project));
  });

  api.put('/projects/:projectId/release/config', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可修改发布与上架配置');
    const raw = await readContextJson<unknown>(c, Math.max(maxBodyBytes, 512 * 1024));
    const parsed = ReleaseConfigBodySchema.safeParse(raw);
    if (!parsed.success) return json(c, { error: `发布配置格式不合法：${parsed.error.issues[0]?.message ?? 'invalid payload'}` }, 400);

    const body = parsed.data;
    if (body.secrets) {
      saveReleaseSecrets(project.workspacePath, body.secrets as ReleaseSecretPatch);
    }
    const saved = saveReleaseConfig(project.workspacePath, {
      cloud: body.cloud,
      mobile: body.mobile,
      miniprogram: body.miniprogram,
    }, project);

    // Keep ProjectRecord deploy fields synchronized when cloud section is edited.
    const projPatch: Record<string, unknown> = {};
    if (body.cloud?.deployTarget) projPatch.deployTarget = body.cloud.deployTarget;
    if (body.cloud?.deployEndpoint !== undefined) projPatch.deployEndpoint = body.cloud.deployEndpoint.trim() || null;
    if (body.cloud?.productionDomain !== undefined) projPatch.productionUrl = body.cloud.productionDomain.trim() || null;
    let updatedProject = project;
    if (Object.keys(projPatch).length > 0) {
      updatedProject = orchestrator.updateProjectSettings(project.id, projPatch, c.get('actorTag'));
    }

    ensureReleaseArtifacts(updatedProject.workspacePath, updatedProject, inferTerminalFormFactor(updatedProject), saved);
    return json(c, buildState(updatedProject));
  });

  api.post('/projects/:projectId/release/icon', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可上传应用图标');
    const body = await readContextJson<{ dataUrl?: string }>(c, 3 * 1024 * 1024);
    if (typeof body.dataUrl !== 'string' || !body.dataUrl.trim()) {
      return json(c, { error: '请提供 PNG 图标 dataUrl' }, 400);
    }
    const { written } = saveCustomAppIcon(project.workspacePath, body.dataUrl);
    saveReleaseConfig(project.workspacePath, { mobile: { hasCustomIcon: true } }, project);
    return json(c, { written, state: buildState(project) });
  });

  api.post('/projects/:projectId/release/hydrate', (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可补齐发布工程件');
    const ff = inferTerminalFormFactor(project);
    const { filesWritten } = ensureReleaseArtifacts(project.workspacePath, project, ff);
    return json(c, { filesWritten, preflight: runReleasePreflight(project.workspacePath, project, ff) });
  });

  api.post('/projects/:projectId/release/preflight', (c) => {
    const project = needProject(c.req.param('projectId'));
    const ff = inferTerminalFormFactor(project);
    return json(c, { preflight: runReleasePreflight(project.workspacePath, project, ff) });
  });

  api.post('/projects/:projectId/release/real-device', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可启动本地真机直测会话');
    const body = await readContextJson<{ previewPort?: number }>(c, maxBodyBytes).catch(() => ({} as { previewPort?: number }));
    const ff = inferTerminalFormFactor(project);
    const session = await prepareLocalRealDeviceTest(project.workspacePath, project, {
      terminalFormFactor: ff,
      previewPort: body.previewPort,
    });
    return json(c, { session });
  });

  api.post('/projects/:projectId/release/execute', async (c) => {
    const project = needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可触发发布或上架操作');
    const parsed = ExecuteReleaseSchema.safeParse(await readContextJson(c, maxBodyBytes));
    if (!parsed.success) return json(c, { error: '无效的发布渠道或参数' }, 400);
    const { channel, environment = 'production', version, desc } = parsed.data;
    const runs = db.listRunsForProject(project.id);
    const run = resolveSyntheticRun(project, runs[0] ?? null);

    let result: ReleaseActionResult;
    if (channel === 'wechat-preview' || channel === 'wechat-upload') {
      const exec = await executeWechatMiniProgramCi({
        workspacePath: project.workspacePath,
        project,
        mode: channel === 'wechat-preview' ? 'preview' : 'upload',
        version,
        desc,
      });
      result = {
        ok: exec.ok,
        channel,
        detail: exec.detail,
        qrDataUrl: exec.qrDataUrl ?? null,
        consoleUrl: exec.consoleUrl ?? null,
        artifacts: exec.artifacts,
      };
    } else if (channel === 'mobile-eas') {
      const easProj: ProjectRecord = { ...project, deployTarget: 'eas-build' as DeployTarget };
      const exec = await executeDeployAdapter({ project: easProj, run, environment, releaseTag: run.releaseTag });
      result = {
        ok: exec.ok,
        channel,
        detail: exec.detail,
        consoleUrl: exec.consoleUrl ?? null,
        artifacts: exec.artifacts,
      };
    } else {
      const cfg = loadReleaseConfig(project.workspacePath, project);
      const target = cfg.cloud.deployTarget;
      const cloudProj: ProjectRecord = {
        ...project,
        deployTarget: target,
        deployEndpoint: cfg.cloud.deployEndpoint || project.deployEndpoint,
        productionUrl: cfg.cloud.productionDomain || project.productionUrl,
      };
      ensureReleaseArtifacts(project.workspacePath, cloudProj, inferTerminalFormFactor(cloudProj), cfg);
      const exec = await executeDeployAdapter({ project: cloudProj, run, environment, releaseTag: run.releaseTag });
      if (exec.ok && exec.deployedUrl?.startsWith('https://') && cfg.cloud.autoSyncApiBase) {
        saveReleaseConfig(project.workspacePath, {
          cloud: { productionDomain: exec.deployedUrl },
          mobile: { apiBaseUrl: exec.deployedUrl },
          miniprogram: { apiBaseUrl: exec.deployedUrl },
        }, cloudProj);
        if (!project.productionUrl) orchestrator.updateProjectSettings(project.id, { productionUrl: exec.deployedUrl }, c.get('actorTag'));
      }
      result = {
        ok: exec.ok,
        channel,
        detail: exec.detail,
        deployedUrl: exec.deployedUrl,
        artifacts: exec.artifacts,
      };
    }

    if (runs[0]) {
      db.insertAuditEvent({
        id: crypto.randomUUID(),
        runId: runs[0].id,
        projectId: project.id,
        eventType: result.ok ? 'release_center_action_ok' : 'release_center_action_failed',
        stageId: 'S6_DEPLOY_VERIFY',
        actor: c.get('actorTag'),
        message: result.detail,
        payload: { channel, environment, deployedUrl: result.deployedUrl ?? null },
        createdAt: new Date().toISOString(),
      });
    }
    return json(c, { result, state: buildState(db.getProject(project.id) ?? project) });
  });
}
