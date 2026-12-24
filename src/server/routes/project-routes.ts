import fs from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  listIconAestheticLibrary, listInteractionDesignLibrary, listMotion3dLibrary, listWebglStagePresets,
} from '../../core/aesthetic-taxonomy.js';
import { canManageUsers } from '../../core/auth.js';
import { listAllAestheticElements, listAllInteractionTopologies, listAllMotionPresets } from '../../core/design-system.js';
import { detectMobileToolchain } from '../../core/mobile-verifier.js';
import { captureAdbScreenPng, dispatchAdbTouchOrKey, getAdbMirrorStatus } from '../../core/qa/adb-screen-bridge.js';
import {
  ARCHITECTURE_PATTERNS, BACKEND_FRAMEWORKS, CSS_LIBRARIES, DATABASE_CHOICES, FRONTEND_FRAMEWORKS, UI_LIBRARIES,
} from '../../core/profiles/framework-catalog.js';
import { listProfiles } from '../../core/profiles/registry.js';
import { isDockerAvailable } from '../../core/sandbox.js';
import {
  DEPLOY_TARGETS, MOBILE_TEST_TARGETS, PIPELINE_STAGES,
  type CreateProjectInput, type GateAction, type UpdateProjectInput,
} from '../../core/types.js';
import { detectBrowserToolchain } from '../../core/web-browser-verifier.js';
import { readContextJson, SECURITY_HEADERS } from '../http-helpers.js';
import type { AppEnv, ServerRouteDeps } from './context.js';

const PRIVILEGED_GATES = new Set(['GATE_FREEZE_WINDOW', 'GATE_BUDGET_EXCEEDED', 'GATE_DESTRUCTIVE_SQL']);
const GateResolveSchema = z.object({ action: z.enum(['approve', 'changes_requested', 'reject']), note: z.string().optional() });

export function registerProjectAndRunRoutes(api: Hono<AppEnv>, deps: ServerRouteDeps): void {
  const { db, auth, runners, orchestrator, previewManager, maxBodyBytes, json, needWrite, needProject } = deps;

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
      frontend: FRONTEND_FRAMEWORKS.map(({ id, name, shortName, tagline, bestFor, moduleLayout, securityTier, performanceTier, securityNote, performanceNote, caution }) => ({ id, name, shortName, tagline, bestFor, moduleLayout, securityTier, performanceTier, securityNote, performanceNote, ...(caution ? { caution } : {}) })),
      backend: BACKEND_FRAMEWORKS.map(({ id, name, shortName, tagline, bestFor, moduleLayout, securityTier, performanceTier, securityNote, performanceNote, caution }) => ({ id, name, shortName, tagline, bestFor, moduleLayout, securityTier, performanceTier, securityNote, performanceNote, ...(caution ? { caution } : {}) })),
      database: DATABASE_CHOICES.map(({ id, name, shortName, tagline, securityTier, performanceTier, securityNote, performanceNote }) => ({ id, name, shortName, tagline, securityTier, performanceTier, securityNote, performanceNote })),
      uiLibraries: UI_LIBRARIES.map(({ id, name, shortName, tagline, bestFor, usesBuiltinUiKit, securityTier, performanceTier, securityNote, performanceNote }) => ({ id, name, shortName, tagline, bestFor, usesBuiltinUiKit, securityTier, performanceTier, securityNote, performanceNote })),
      cssLibraries: CSS_LIBRARIES.map(({ id, name, shortName, githubRepo, tagline, bestFor, requiresBuild, securityTier, performanceTier, securityNote, performanceNote }) => ({ id, name, shortName, githubRepo, tagline, bestFor, requiresBuild, securityTier, performanceTier, securityNote, performanceNote })),
      architecturePatterns: ARCHITECTURE_PATTERNS.map(({ id, name, shortName, tagline, securityTier, performanceTier, coreInvariants }) => ({ id, name, shortName, tagline, securityTier, performanceTier, coreInvariants })),
    },
    queue: orchestrator.getQueueStatus(),
    teamAuthActive: auth.isTeamAuthActive(),
    currentUser: c.get('actor'),
  }));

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

  api.post('/projects/:projectId/runs', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可发起运行');
    const body = await readContextJson<{ changeRequest?: string }>(c, maxBodyBytes);
    return json(c, { run: orchestrator.startRun(c.req.param('projectId'), { changeRequest: body.changeRequest, triggeredBy: c.get('actorTag') }) }, 201);
  });

  api.get('/runs/:runId/preview/status', (c) => json(c, { preview: previewManager.getStatus(c.req.param('runId')) }));
  api.get('/runs/:runId/preview/errors', (c) => json(c, { errors: previewManager.getRuntimeErrors(c.req.param('runId')) }));
  api.post('/runs/:runId/preview/errors/clear', (c) => {
    needWrite(c, '权限不足：viewer 角色不可清空预览报错记录');
    return json(c, { cleared: previewManager.clearRuntimeErrors(c.req.param('runId')) });
  });
  api.post('/runs/:runId/preview/start', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可启动临时预览环境');
    return json(c, { preview: await orchestrator.startPreviewForRun(c.req.param('runId')) });
  });
  api.post('/runs/:runId/preview/stop', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可停止临时预览环境');
    return json(c, { stopped: await orchestrator.stopPreviewForRun(c.req.param('runId')) });
  });

  api.get('/runs/:runId/virtual-device/trace', (c) => {
    const run = db.getRun(c.req.param('runId'));
    const project = run ? db.getProject(run.projectId) : null;
    if (!run || !project) return json(c, { error: 'Run not found' }, 404);
    const tracePath = path.join(project.workspacePath, '.pipeline/virtual-device-trace.json');
    if (!fs.existsSync(tracePath)) return json(c, { steps: [] });
    try { return json(c, JSON.parse(fs.readFileSync(tracePath, 'utf8'))); } catch { return json(c, { steps: [] }); }
  });
  api.get('/runs/:runId/virtual-device/adb-status', (c) => {
    const run = db.getRun(c.req.param('runId'));
    const project = run ? db.getProject(run.projectId) : null;
    if (!run || !project) return json(c, { error: 'Run not found' }, 404);
    return json(c, getAdbMirrorStatus(project.mobileDeviceEndpoint));
  });
  api.get('/runs/:runId/virtual-device/adb-frame', async (c) => {
    const run = db.getRun(c.req.param('runId'));
    const project = run ? db.getProject(run.projectId) : null;
    if (!run || !project) return json(c, { error: 'Run not found' }, 404);
    const png = await captureAdbScreenPng(project.mobileDeviceEndpoint);
    if (!png) return json(c, { error: '无可用在线 Android 真机画面' }, 404);
    return new Response(new Uint8Array(png), { headers: { ...SECURITY_HEADERS, 'content-type': 'image/png', 'cache-control': 'no-store' } });
  });
  const AdbInputSchema = z.object({
    kind: z.enum(['tap', 'swipe', 'longPress', 'back', 'home']),
    xRatio: z.number().min(0).max(1).optional(),
    yRatio: z.number().min(0).max(1).optional(),
    endXRatio: z.number().min(0).max(1).optional(),
    endYRatio: z.number().min(0).max(1).optional(),
  });
  api.post('/runs/:runId/virtual-device/adb-input', async (c) => {
    needWrite(c, '权限不足：viewer 角色不可操作远程真机');
    const run = db.getRun(c.req.param('runId'));
    const project = run ? db.getProject(run.projectId) : null;
    if (!run || !project) return json(c, { error: 'Run not found' }, 404);
    const parsed = AdbInputSchema.safeParse(await readContextJson(c, maxBodyBytes));
    if (!parsed.success) return json(c, { error: '无效的触控指令参数' }, 400);
    const st = getAdbMirrorStatus(project.mobileDeviceEndpoint);
    return json(c, await dispatchAdbTouchOrKey({ ...parsed.data, serial: st.serial, width: st.width, height: st.height }));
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
}
