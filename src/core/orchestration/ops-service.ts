import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { hasExistingCodebase, loadBrownfieldBaseline } from '../brownfield.js';
import { readDesignVariantArtifact } from '../design/variant-explorer.js';
import { executeDeployAdapter } from '../deploy-adapter.js';
import {
  capturePrototypeToFigmaScene,
  fetchFigmaSceneFromUrl,
  hasDesignPrototype,
  listDesignReferences,
  loadDesignSpec,
  normalizeDesignMode,
  prepareSandboxedPrototypeHtml,
  readDesignFigmaSvgRaw,
  readDesignMarkdown,
  readDesignPrototypeHtml,
  readDesignReferenceBuffer,
  readDesignTokensCss,
  renderFigmaSvgForDirection,
  renderFigmaTokensForWorkspace,
  renderPrototypeHtmlForDirection,
  saveImportedDesignAssets,
  selectDesignDirectionForWorkspace,
  type DesignSpec,
  type DesignUploadInput,
} from '../design-system.js';
import {
  commitAllAsync,
  createReleaseTagAsync,
  listReleaseTags,
  listReleaseTagsAsync,
  pushReleaseToRemoteAsync,
  rollbackToTagAsync,
} from '../git.js';
import { recordProjectLesson } from '../lessons-memory.js';
import { resolveFrameworkPlan } from '../profiles/framework-catalog.js';
import { buildSafeSubprocessEnv, isRealPathInsideRoot, redactSecrets } from '../security.js';
import { exportTerminalArchiveBuffer } from '../terminal-exporter.js';
import type { IncidentRecord, IncidentSeverity, IncidentSource, RunRecord } from '../types.js';
import { isAllowedScreenshotName, parseExternalIncidentPayload as normalizeIncidentPayload } from './incident-parser.js';
import type { OrchestratorHost } from './types.js';

const TAR_ARGS = ['-czf', '-', '--exclude=.git', '--exclude=node_modules', '--exclude=data', '--exclude=.env', '--exclude=.env.local', '.'];

export async function rollbackProjectOp(
  host: OrchestratorHost,
  projectId: string,
  options?: { targetTag?: string | null; reason?: string | null; incidentId?: string | null; actor?: string }
) {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  return host.queue.runProjectExclusive(projectId, async () => {
    const tags = await listReleaseTagsAsync(project.workspacePath);
    if (!tags.length) throw new Error('当前项目尚无任何可回滚的历史 Release Tag（需至少完成过一次 S6 发布）');
    const requested = options?.targetTag?.trim();
    const targetTag = requested ? (tags.includes(requested) ? requested : null) : (tags[1] ?? tags[0]!);
    if (!targetTag) throw new Error(`指定的 Release Tag 不存在：${requested}`);
    if (!(await rollbackToTagAsync(project.workspacePath, targetTag))) throw new Error(`执行 Git 回滚至 ${targetTag} 失败`);

    const actor = options?.actor?.trim() || 'human-operator';
    const reason = redactSecrets(options?.reason?.trim() || '生产异常紧急止损回滚');
    const commitSha = await commitAllAsync(project.workspacePath, `revert(ops): rollback to ${targetTag} — ${reason.slice(0, 64)}`);
    let pushed = false;
    if (project.repoUrl) {
      const refTag = `rollback/${Date.now()}`;
      await createReleaseTagAsync(project.workspacePath, refTag);
      pushed = (await pushReleaseToRemoteAsync(project.workspacePath, project.repoUrl, refTag)).pushed;
    }
    host.invalidateWorkspaceView(project.workspacePath);

    const latestRun = project.latestRunId ? host.db.getRun(project.latestRunId) : null;
    const deployRun: RunRecord = latestRun ?? {
      id: `rollback-${Date.now()}`, projectId, iterationNo: 0, changeRequest: reason, triggeredBy: actor,
      status: 'running', currentStage: 'S6_DEPLOY_VERIFY', maxRepairAttempts: project.maxRepairAttempts,
      maxBudgetUsd: project.maxBudgetUsd, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, durationMs: 0,
      releaseTag: targetTag, branchName: null, prUrl: null, errorMessage: null, startedAt: new Date().toISOString(), finishedAt: null,
    };
    const redeployRes = await executeDeployAdapter({ project, run: deployRun, environment: 'production', releaseTag: targetTag });
    if (options?.incidentId) host.db.updateIncident(options.incidentId, { status: 'rolled_back', rollbackTag: targetTag });
    if (latestRun) {
      host.recordAudit(latestRun, 'production_rollback_executed', 'S6_DEPLOY_VERIFY', actor, `已一键回滚生产代码至稳定版本 ${targetTag} 并触发重新部署（${redeployRes.ok ? '成功' : '降级/异常'}：${redeployRes.detail}；原因：${reason}）`, { targetTag, commitSha, pushed, redeployed: redeployRes.ok, deployDetail: redeployRes.detail, incidentId: options?.incidentId ?? null });
      void host.notify(latestRun, 'rollback_executed', `生产已止损回滚至 ${targetTag}`, `操作人：${actor}；部署同步：${redeployRes.detail}；原因：${reason}`);
    }
    host.emitStream('incident_updated', projectId, latestRun?.id ?? projectId, { action: 'rollback', targetTag, redeployed: redeployRes.ok, incidentId: options?.incidentId ?? null });
    return { rolledBackTo: targetTag, commitSha, pushed, redeployed: redeployRes.ok, deployDetail: redeployRes.detail };
  });
}

export async function reportIncidentOp(
  host: OrchestratorHost,
  projectId: string,
  rawInput: Record<string, unknown> & { title?: string; errorDetail?: string; source?: IncidentSource; severity?: IncidentSeverity; reportedBy?: string; autoRollback?: boolean; autoHotfix?: boolean }
) {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const norm = normalizeIncidentPayload(rawInput);
  const tags = listReleaseTags(project.workspacePath);
  const incident: IncidentRecord = {
    id: crypto.randomUUID(), projectId, releaseTag: tags[0] ?? null, source: norm.source, severity: norm.severity,
    title: redactSecrets(norm.title).slice(0, 180), errorDetail: redactSecrets(norm.errorDetail).slice(0, 4000),
    status: 'open', rollbackTag: null, hotfixRunId: null, reportedBy: norm.reportedBy, createdAt: new Date().toISOString(), resolvedAt: null,
  };
  host.db.insertIncident(incident);
  try {
    recordProjectLesson(project.workspacePath, {
      category: 'incident',
      title: `线上事故：${incident.title}`,
      rule: `严防复发（来源 ${incident.source}/${incident.severity}）：${incident.errorDetail.slice(0, 260)}`,
      source: incident.reportedBy,
    });
  } catch { /* non-fatal */ }

  const latestRun = project.latestRunId ? host.db.getRun(project.latestRunId) : null;
  if (latestRun) {
    host.recordAudit(latestRun, 'incident_reported', 'S6_DEPLOY_VERIFY', incident.reportedBy, `[${incident.severity.toUpperCase()} · ${incident.source}] 收到线上事故：${incident.title}`, { incidentId: incident.id, releaseTag: incident.releaseTag });
    void host.notify(latestRun, 'incident_opened', `线上事故告警 (${incident.severity.toUpperCase()})：${incident.title}`, incident.errorDetail.slice(0, 320));
  }

  let rollbackTag: string | null = null;
  const shouldRollback = rawInput.autoRollback !== undefined ? Boolean(rawInput.autoRollback) : (incident.severity === 'critical' && project.autoRollbackOnIncident);
  if (shouldRollback && tags.length) {
    try {
      rollbackTag = (await rollbackProjectOp(host, projectId, { targetTag: tags[1] ?? tags[0], reason: `事故 ${incident.id.slice(0, 8)} 自动止损：${incident.title}`, incidentId: incident.id, actor: 'incident-guard' })).rolledBackTo;
    } catch { /* non-fatal */ }
  }
  const shouldHotfix = rawInput.autoHotfix !== undefined ? Boolean(rawInput.autoHotfix) : project.autoHotfixOnIncident;
  const hotfixRun = shouldHotfix ? startHotfixForIncidentOp(host, incident.id, 'auto-hotfix').run : null;
  const freshIncident = host.db.getIncident(incident.id)!;
  host.emitStream('incident_updated', projectId, latestRun?.id ?? projectId, { incident: freshIncident });
  return { incident: freshIncident, rollbackTag, hotfixRun };
}

export function startHotfixForIncidentOp(host: OrchestratorHost, incidentId: string, actor = 'human-operator'): { incident: IncidentRecord; run: RunRecord } {
  const incident = host.db.getIncident(incidentId);
  if (!incident) throw new Error(`Incident not found: ${incidentId}`);
  const project = host.db.getProject(incident.projectId);
  if (!project) throw new Error(`Project not found: ${incident.projectId}`);
  const doc = path.join(project.workspacePath, '.pipeline/incident-hotfix.md');
  fs.mkdirSync(path.dirname(doc), { recursive: true });
  fs.writeFileSync(doc, [
    `# 线上事故热修上下文 (Incident ${incident.id.slice(0, 8)})`,
    `- **严重级别**: ${incident.severity} · **来源**: ${incident.source} · **受影响版本**: ${incident.releaseTag ?? 'unknown'} · **已回滚至**: ${incident.rollbackTag ?? '未回滚'}`,
    `- **故障标题**: ${incident.title}`, '', '## 报错堆栈与现象', incident.errorDetail, '',
    '## 热修强约束',
    '1. S3 阶段必须补充复现本次线上事故的自动化回归用例并写入 SHA-256 锁定测试。',
    '2. S4 阶段从根因修复，禁止临时打补丁或削弱验收测试。',
    '3. 须通过 S5 四维验证（UI 契约 / DAST 安全 / 弱网韧性 / 并发压测）后方可重新放行。',
  ].join('\n') + '\n', 'utf8');

  const run = host.startRun(project.id, {
    changeRequest: `[HOTFIX Incident ${incident.id.slice(0, 8)}] 修复线上故障「${incident.title}」：${incident.errorDetail.slice(0, 400)}。要求补充复现回归测试并锁定，确保彻底根治不再复发。`,
    triggeredBy: actor,
  });
  const updated = host.db.updateIncident(incident.id, { status: 'hotfix_running', hotfixRunId: run.id })!;
  host.recordAudit(run, 'hotfix_started', 'S1_PRD_STACK', actor, `已针对线上事故「${incident.title}」发起 AI 热修流水线 v${run.iterationNo}`, { incidentId: incident.id, hotfixRunId: run.id });
  void host.notify(run, 'hotfix_started', `已启动线上事故 AI 热修 (v${run.iterationNo})`, `事故：${incident.title}；已注入报错上下文与回归测试锁要求`);
  host.emitStream('incident_updated', project.id, run.id, { incident: updated });
  return { incident: updated, run };
}

export function resolveIncidentOp(host: OrchestratorHost, incidentId: string, note?: string, actor = 'human-operator'): IncidentRecord {
  const incident = host.db.getIncident(incidentId);
  if (!incident) throw new Error(`Incident not found: ${incidentId}`);
  const updated = host.db.updateIncident(incidentId, { status: 'resolved', resolvedAt: new Date().toISOString() })!;
  const project = host.db.getProject(incident.projectId);
  const latestRun = project?.latestRunId ? host.db.getRun(project.latestRunId) : null;
  if (latestRun) host.recordAudit(latestRun, 'incident_resolved', 'S6_DEPLOY_VERIFY', actor, `线上事故「${incident.title}」已闭环解决${note ? `（说明：${note}）` : ''}`, { incidentId });
  host.emitStream('incident_updated', incident.projectId, latestRun?.id ?? incident.projectId, { incident: updated });
  return updated;
}

export function createWorkspaceArchiveOp(host: OrchestratorHost, runId: string): { filename: string; buffer: Buffer } {
  const { run, project } = host.requireRunAndProject(runId);
  if (!fs.existsSync(project.workspacePath)) throw new Error('Workspace directory does not exist yet');
  const buffer = execFileSync('tar', TAR_ARGS, { cwd: project.workspacePath, env: buildSafeSubprocessEnv(), maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return { filename: `${project.slug}-v${run.iterationNo}.tar.gz`, buffer };
}

export async function streamWorkspaceArchiveOp(host: OrchestratorHost, runId: string, res: ServerResponse, securityHeaders: Record<string, string>): Promise<void> {
  const { run, project } = host.requireRunAndProject(runId);
  if (!fs.existsSync(project.workspacePath)) throw new Error('Workspace directory does not exist yet');
  const filename = `${project.slug}-v${run.iterationNo}.tar.gz`;
  await new Promise<void>((resolve, reject) => {
    const tar = spawn('tar', TAR_ARGS, { cwd: project.workspacePath, env: buildSafeSubprocessEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    tar.stderr?.on('data', (c: Buffer) => { if (stderr.length < 2048) stderr += c.toString('utf8'); });
    res.writeHead(200, { ...securityHeaders, 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${filename}"` });
    tar.stdout?.pipe(res);
    res.on('close', () => { if (tar.exitCode === null) tar.kill('SIGTERM'); });
    tar.on('error', (err) => { if (!res.headersSent) reject(err); else { res.destroy(); resolve(); } });
    tar.on('close', (code) => { if (code !== 0 && !res.headersSent) reject(new Error(`tar archive failed (${code}): ${stderr.trim()}`)); else resolve(); });
  });
}

export async function streamTerminalExportArchiveOp(host: OrchestratorHost, runId: string, res: ServerResponse, securityHeaders: Record<string, string>): Promise<void> {
  const { project } = host.requireRunAndProject(runId);
  const fwPlan = resolveFrameworkPlan({ requirement: project.requirement, targetType: host.resolveProjectProfile(project).targetType, preferences: project.stackPreferences });
  const exported = await exportTerminalArchiveBuffer(project.workspacePath, {
    projectName: project.name, slug: project.slug, requirement: project.requirement,
    terminalFormFactor: fwPlan.terminalFormFactor, frontendFramework: fwPlan.frontend.id,
  });
  res.writeHead(200, { ...securityHeaders, 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${exported.filename}"`, 'content-length': String(exported.buffer.length) });
  res.end(exported.buffer);
}

export function getProjectDesignOp(host: OrchestratorHost, projectId: string) {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const spec = loadDesignSpec(project.workspacePath);
  const canFigma = Boolean(spec && (spec.mode === 'generate' || spec.mode === 'imported'));
  return {
    designMode: project.designMode, designSpec: spec, hasDesignPrototype: hasDesignPrototype(project.workspacePath),
    hasFigmaSvg: Boolean(readDesignFigmaSvgRaw(project.workspacePath) || canFigma), hasFigmaTokens: canFigma,
    hasDesignTokensCss: Boolean(readDesignTokensCss(project.workspacePath)), designRefs: listDesignReferences(project.workspacePath),
  };
}

export function updateProjectDesignOp(host: OrchestratorHost, projectId: string, input: DesignUploadInput, actor = 'human-operator') {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const nextMode = input.designMode !== undefined ? normalizeDesignMode(input.designMode) : project.designMode;
  if (input.designMode !== undefined && nextMode !== project.designMode) host.db.updateProjectSettings(projectId, { designMode: nextMode });
  const baseline = loadBrownfieldBaseline(project.workspacePath);
  const isBrownfield = baseline ? baseline.isBrownfield : Boolean(project.repoUrl || hasExistingCodebase(project.workspacePath));
  const spec = saveImportedDesignAssets(project.workspacePath, input, {
    projectName: project.name, requirement: project.requirement, isBrownfield,
    targetType: host.resolveProjectProfile(project).targetType, requestedMode: nextMode,
  });
  host.invalidateWorkspaceView(project.workspacePath);
  const latestRun = project.latestRunId ? host.db.getRun(project.latestRunId) : null;
  if (latestRun) {
    host.recordAudit(latestRun, 'design_assets_updated', latestRun.currentStage, actor, spec.summary, {
      mode: spec.mode, refCount: spec.references.length, hasPrototype: Boolean(spec.prototypeFile),
      customPrototypeImported: Boolean(spec.customPrototypeImported), customFigmaSvgImported: Boolean(spec.customFigmaSvgImported),
    });
  }
  const canFigma = spec.mode === 'generate' || spec.mode === 'imported';
  return {
    designMode: nextMode, designSpec: spec, hasDesignPrototype: hasDesignPrototype(project.workspacePath),
    hasFigmaSvg: Boolean(readDesignFigmaSvgRaw(project.workspacePath) || canFigma), hasFigmaTokens: canFigma,
    hasDesignTokensCss: Boolean(readDesignTokensCss(project.workspacePath)), designRefs: spec.references,
  };
}

export async function captureProjectFigmaSceneOp(
  host: OrchestratorHost,
  projectId: string,
  options?: { force?: boolean; includeMobile?: boolean }
): Promise<{ json: string; svg: string; filename: string; fromCache: boolean }> {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const slug = project.slug || projectId.slice(0, 8);
  const captured = await capturePrototypeToFigmaScene(project.workspacePath, project.name, options);
  if (!captured) throw new Error('当前项目尚无交互原型或未检测到无头 Chrome，无法执行 1:1 渲染捕获');
  return {
    json: JSON.stringify(captured.bundle),
    svg: captured.svg,
    filename: `forgeflow-${slug}.figma-scene.json`,
    fromCache: captured.fromCache,
  };
}

export async function importFigmaUrlToProjectOp(
  host: OrchestratorHost,
  projectId: string,
  params: { figmaUrl: string; accessToken: string },
  actor = 'human-operator'
) {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const bundle = await fetchFigmaSceneFromUrl({
    figmaUrl: params.figmaUrl,
    accessToken: params.accessToken,
    projectName: project.name,
  });
  return updateProjectDesignOp(
    host,
    projectId,
    {
      figmaSceneJson: JSON.stringify(bundle),
      designMode: 'imported',
      referenceKind: 'exact-mockup',
    },
    actor
  );
}

export function readProjectDesignArtifactOp(
  host: OrchestratorHost,
  projectId: string,
  kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md',
  options?: { raw?: boolean; rawDownload?: boolean }
) {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const ws = project.workspacePath, slug = project.slug || projectId.slice(0, 8);
  if (kind === 'prototype') {
    const rawHtml = readDesignPrototypeHtml(ws);
    if (!rawHtml) throw new Error('Design prototype not found');
    return { content: options?.raw ? rawHtml : prepareSandboxedPrototypeHtml(ws, rawHtml, { includeStorageShim: !options?.rawDownload }), contentType: 'text/html; charset=utf-8', filename: `forgeflow-${slug}-prototype.html` };
  }
  if (kind === 'figma-svg') {
    const svg = readDesignFigmaSvgRaw(ws) ?? renderFigmaSvgForDirection({ workspacePath: ws, projectName: project.name, requirement: project.requirement });
    if (!svg) throw new Error('Figma SVG design export not found');
    return { content: svg, contentType: 'image/svg+xml; charset=utf-8', filename: `forgeflow-${slug}-figma.svg` };
  }
  if (kind === 'figma-tokens') {
    const json = renderFigmaTokensForWorkspace(ws, project.name);
    if (!json) throw new Error('Figma Variables JSON not found');
    return { content: json, contentType: 'application/json; charset=utf-8', filename: `forgeflow-${slug}-figma-tokens.json` };
  }
  if (kind === 'tokens-css') {
    const css = readDesignTokensCss(ws);
    if (!css) throw new Error('Design tokens CSS not found');
    return { content: css, contentType: 'text/css; charset=utf-8', filename: `forgeflow-${slug}-design-tokens.css` };
  }
  const md = readDesignMarkdown(ws);
  if (!md) throw new Error('DESIGN.md not found');
  return { content: md, contentType: 'text/markdown; charset=utf-8', filename: `forgeflow-${slug}-DESIGN.md` };
}

export function readProjectDesignReferenceOp(host: OrchestratorHost, projectId: string, filename: string) {
  const project = host.db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const safeName = path.basename(filename);
  const ref = readDesignReferenceBuffer(project.workspacePath, safeName);
  if (!ref) throw new Error(`Design reference not found: ${safeName}`);
  return ref;
}

export function readDesignPrototypeHtmlForRunOp(
  host: OrchestratorHost,
  runId: string,
  directionId?: string | null,
  topology?: string | null,
  options?: { rawDownload?: boolean; hostedInDeviceFrame?: boolean; inspectorMode?: boolean; variantId?: string | null }
): string {
  const { project } = host.requireRunAndProject(runId);
  const variantHtml = options?.variantId ? readDesignVariantArtifact(project.workspacePath, options.variantId, 'html')?.toString('utf8') ?? null : null;
  const html = variantHtml
    ? variantHtml
    : (directionId || topology)
      ? renderPrototypeHtmlForDirection({ workspacePath: project.workspacePath, projectName: project.name, requirement: project.requirement, directionId, topology })
      : readDesignPrototypeHtml(project.workspacePath);
  if (!html) throw new Error('Design prototype not found');
  return prepareSandboxedPrototypeHtml(project.workspacePath, html, {
    includeStorageShim: !options?.rawDownload,
    hostedInDeviceFrame: !options?.rawDownload && Boolean(options?.hostedInDeviceFrame),
    inspectorMode: !options?.rawDownload && Boolean(options?.inspectorMode),
  });
}

export function readDesignFigmaSvgForRunOp(host: OrchestratorHost, runId: string, directionId?: string | null, topology?: string | null): string {
  const { project } = host.requireRunAndProject(runId);
  const svg = renderFigmaSvgForDirection({ workspacePath: project.workspacePath, projectName: project.name, requirement: project.requirement, directionId, topology });
  if (!svg) throw new Error('Figma SVG design export not available for this run');
  return svg;
}

export function readDesignFigmaTokensForRunOp(host: OrchestratorHost, runId: string): string {
  const { project } = host.requireRunAndProject(runId);
  const json = renderFigmaTokensForWorkspace(project.workspacePath, project.name);
  if (!json) throw new Error('Figma Variables JSON export not available for this run');
  return json;
}

export function selectDesignDirectionForRunOp(
  host: OrchestratorHost,
  runId: string,
  options: { directionId?: string | null; topology?: string | null; aestheticElementIds?: string[] | null; motionPresetId?: string | null },
  actor = 'human-operator'
): DesignSpec {
  const { run, project } = host.requireRunAndProject(runId);
  const updated = selectDesignDirectionForWorkspace({ workspacePath: project.workspacePath, projectName: project.name, requirement: project.requirement, ...options });
  host.invalidateWorkspaceView(project.workspacePath);
  host.recordAudit(run, 'design_direction_selected', run.currentStage, actor, updated.summary, {
    directionId: updated.selectedDirectionId, topology: updated.topology,
    aestheticElements: updated.aestheticElements.map((e) => e.id), motionPresetId: updated.motionProfile.id,
  });
  return updated;
}

export function readDesignReferenceForRunOp(host: OrchestratorHost, runId: string, filename: string) {
  const { project } = host.requireRunAndProject(runId);
  const safeName = path.basename(filename);
  const ref = readDesignReferenceBuffer(project.workspacePath, safeName);
  if (!ref) throw new Error(`Design reference not found: ${safeName}`);
  return ref;
}

export function readScreenshotBufferOp(host: OrchestratorHost, runId: string, filename: string): Buffer {
  const safeName = path.basename(filename);
  if (!isAllowedScreenshotName(safeName)) throw new Error(`Unsupported screenshot artifact: ${safeName}`);
  const { project } = host.requireRunAndProject(runId);
  const abs = path.join(project.workspacePath, '.pipeline', safeName);
  if (!fs.existsSync(abs)) throw new Error(`Screenshot not found: ${safeName}`);
  return fs.readFileSync(abs);
}

export function readWorkspaceFileOp(host: OrchestratorHost, runId: string, relativePath: string): string {
  const { project } = host.requireRunAndProject(runId);
  const normalized = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, '');
  if (path.basename(normalized).startsWith('.env') && path.basename(normalized) !== '.env.example') {
    throw new Error('SECURITY_BLOCKED: 不允许通过文件接口读取敏感 .env 文件');
  }
  const root = path.resolve(project.workspacePath), target = path.resolve(root, normalized);
  if (!isRealPathInsideRoot(root, target) || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink() || !fs.statSync(target).isFile()) {
    throw new Error(`File not found: ${normalized}`);
  }
  return redactSecrets(fs.readFileSync(target, 'utf8'));
}
