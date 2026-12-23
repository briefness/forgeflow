import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import type { DesignUploadInput } from '../../core/design-system.js';
import { cacheableResponse, readContextJson, sanitizeDownloadFilename, SECURITY_HEADERS } from '../http-helpers.js';
import type { AppEnv, ServerRouteDeps } from './context.js';

const DESIGN_ARTIFACT_KINDS = new Set(['prototype', 'figma-svg', 'figma-tokens', 'tokens-css', 'design-md']);
const PROTO_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'";

export function registerDesignRoutes(api: Hono<AppEnv>, deps: ServerRouteDeps): void {
  const { orchestrator, maxBodyBytes, json, needWrite, needProject, slugForRun } = deps;

  api.get('/projects/:projectId/design', (c) => {
    needProject(c.req.param('projectId'));
    return json(c, orchestrator.getProjectDesign(c.req.param('projectId')));
  });
  api.post('/projects/:projectId/design', async (c) => {
    needProject(c.req.param('projectId'));
    needWrite(c, '权限不足：viewer 角色不可上传或修改设计稿');
    const body = await readContextJson<DesignUploadInput>(c, Math.max(maxBodyBytes, 16 * 1024 * 1024));
    return json(c, orchestrator.updateProjectDesign(c.req.param('projectId'), body, c.get('actorTag')));
  });
  api.get('/figma-plugin/download', () => {
    const pluginDir = path.resolve(process.cwd(), 'figma-plugin');
    if (!fs.existsSync(path.join(pluginDir, 'manifest.json'))) {
      return new Response(JSON.stringify({ error: 'ForgeFlow Figma Bridge plugin directory not found' }), { status: 404, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json' } });
    }
    const tarBuf = execFileSync('tar', ['-czf', '-', '-C', path.dirname(pluginDir), 'figma-plugin'], { maxBuffer: 4 * 1024 * 1024 });
    return new Response(new Uint8Array(tarBuf), {
      headers: {
        ...SECURITY_HEADERS,
        'content-type': 'application/gzip',
        'content-disposition': 'attachment; filename="forgeflow-figma-plugin.tar.gz"',
        'cache-control': 'no-store',
      },
    });
  });

  api.get('/projects/:projectId/design/figma-scene', async (c) => {
    const projectId = c.req.param('projectId');
    needProject(projectId);
    const wantDownload = c.req.query('download') === '1';
    const captured = await orchestrator.captureProjectFigmaScene(projectId, {
      force: c.req.query('force') === '1',
      includeMobile: c.req.query('mobile') === '1',
    });
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(captured.filename)}"`;
    return cacheableResponse(c, Buffer.from(captured.json, 'utf8'), headers);
  });

  api.post('/projects/:projectId/design/figma-import-url', async (c) => {
    const projectId = c.req.param('projectId');
    needProject(projectId);
    needWrite(c, '权限不足：viewer 角色不可导入 Figma 设计稿');
    const body = await readContextJson<{ figmaUrl?: string; accessToken?: string }>(c, maxBodyBytes);
    const result = await orchestrator.importFigmaUrlToProject(
      projectId,
      { figmaUrl: String(body.figmaUrl ?? ''), accessToken: String(body.accessToken ?? '') },
      c.get('actorTag')
    );
    return json(c, result);
  });

  api.get('/projects/:projectId/design/artifacts/:kind', async (c) => {
    const kind = c.req.param('kind');
    if (!DESIGN_ARTIFACT_KINDS.has(kind)) return json(c, { error: `Unknown API route: GET ${c.req.path}` }, 404);
    const projectId = c.req.param('projectId');
    const wantDownload = c.req.query('download') === '1';
    if (kind === 'figma-svg' && c.req.query('capture') === '1') {
      try {
        const cap = await orchestrator.captureProjectFigmaScene(projectId, { includeMobile: c.req.query('mobile') === '1' });
        const headers: Record<string, string> = { 'content-type': 'image/svg+xml; charset=utf-8', 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': SVG_CSP };
        if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(cap.filename.replace(/\.figma-scene\.json$/, '-1to1.svg'))}"`;
        return cacheableResponse(c, Buffer.from(cap.svg, 'utf8'), headers);
      } catch { /* fall back to stored/template svg */ }
    }
    const artifact = orchestrator.readProjectDesignArtifact(
      projectId,
      kind as 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md',
      { raw: c.req.query('raw') === '1', rawDownload: wantDownload }
    );
    const headers: Record<string, string> = { 'content-type': artifact.contentType };
    if (kind === 'prototype') { headers['x-frame-options'] = 'SAMEORIGIN'; headers['content-security-policy'] = PROTO_CSP; }
    else if (kind === 'figma-svg') { headers['x-frame-options'] = 'SAMEORIGIN'; headers['content-security-policy'] = SVG_CSP; }
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(artifact.filename)}"`;
    return cacheableResponse(c, Buffer.from(artifact.content, 'utf8'), headers);
  });
  api.get('/projects/:projectId/design-refs/:filename', (c) => {
    const ref = orchestrator.readProjectDesignReference(c.req.param('projectId'), c.req.param('filename'));
    return cacheableResponse(c, ref.buffer, { 'content-type': ref.mimeType });
  });

  api.get('/runs/:runId/design-prototype', (c) => {
    const runId = c.req.param('runId'), wantDownload = c.req.query('download') === '1';
    const hostedInDeviceFrame = !wantDownload && c.req.query('deviceFrame') === '1';
    const html = orchestrator.readDesignPrototypeHtmlForRun(runId, c.req.query('direction') ?? null, c.req.query('topology') ?? null, { rawDownload: wantDownload, hostedInDeviceFrame });
    const headers: Record<string, string> = { 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': PROTO_CSP, 'content-type': 'text/html; charset=utf-8' };
    if (wantDownload) headers['content-disposition'] = `attachment; filename="${sanitizeDownloadFilename(`forgeflow-${slugForRun(runId)}-prototype.html`)}"`;
    return cacheableResponse(c, Buffer.from(html, 'utf8'), headers);
  });
  api.get('/runs/:runId/design-figma.svg', (c) => {
    const runId = c.req.param('runId'), wantDownload = c.req.query('download') === '1';
    const svg = orchestrator.readDesignFigmaSvgForRun(runId, c.req.query('direction') ?? null, c.req.query('topology') ?? null);
    const headers: Record<string, string> = { 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': SVG_CSP, 'content-type': 'image/svg+xml; charset=utf-8' };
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
}
