import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  bootWorkspaceServer,
  type BootedTargetApp,
  type RuntimeBootOptions,
} from './runtime-verifier.js';
import type { TargetType } from './types.js';

export interface LivePreviewInfo {
  runId: string;
  active: boolean;
  previewUrl: string;
  port: number;
  startedAt: string;
  expiresAt: string;
}

interface PreviewEntry {
  info: LivePreviewInfo;
  app: BootedTargetApp;
  expireTimer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;

/**
 * Vercel-Preview / Uffizzi inspired Ephemeral Live Preview Manager:
 * boots the candidate app on an isolated ephemeral port so Gate 2 approvers can
 * click through the real running UI via `/preview/:runId/` before approving release,
 * then automatically tears down the process on approval, rejection, TTL expiry, or shutdown.
 */
export class LivePreviewManager {
  private readonly active = new Map<string, PreviewEntry>();
  private readonly ttlMs: number;

  constructor(options?: { ttlMs?: number }) {
    this.ttlMs = Math.max(5_000, options?.ttlMs ?? DEFAULT_TTL_MS);
  }

  getStatus(runId: string): LivePreviewInfo | null {
    return this.active.get(runId)?.info ?? null;
  }

  async startPreview(params: {
    runId: string;
    workspacePath: string;
    targetType: TargetType;
    boot?: RuntimeBootOptions;
  }): Promise<LivePreviewInfo> {
    const existing = this.active.get(params.runId);
    if (existing) {
      this.refreshExpiry(params.runId, existing);
      return existing.info;
    }

    const app = await bootWorkspaceServer(params.workspacePath, params.targetType, params.boot);
    if (!app) {
      throw new Error('当前项目无法启动实时预览服务（未找到可运行入口或自定义启动命令未就绪）');
    }

    const now = Date.now();
    const info: LivePreviewInfo = {
      runId: params.runId,
      active: true,
      previewUrl: `/preview/${encodeURIComponent(params.runId)}/`,
      port: app.port,
      startedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
    };

    const expireTimer = setTimeout(() => {
      void this.stopPreview(params.runId);
    }, this.ttlMs);
    expireTimer.unref();

    this.active.set(params.runId, { info, app, expireTimer });
    return info;
  }

  async stopPreview(runId: string): Promise<boolean> {
    const entry = this.active.get(runId);
    if (!entry) return false;
    clearTimeout(entry.expireTimer);
    this.active.delete(runId);
    await entry.app.close().catch(() => {});
    return true;
  }

  async stopAll(): Promise<void> {
    const ids = [...this.active.keys()];
    await Promise.allSettled(ids.map((id) => this.stopPreview(id)));
  }

  proxyHttpRequest(runId: string, subPath: string, req: IncomingMessage, res: ServerResponse): void {
    const entry = this.active.get(runId);
    if (!entry) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('实时预览环境未启动或已回收，请返回 ForgeFlow 控制台重新开启预览。');
      return;
    }

    this.refreshExpiry(runId, entry);
    const prefix = `/preview/${encodeURIComponent(runId)}`;
    const upstreamPath = subPath.startsWith('/') ? subPath : `/${subPath}`;

    const forwardHeaders: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: `127.0.0.1:${entry.app.port}`,
    };
    // Never leak ForgeFlow platform session cookies or Bearer tokens to untrusted preview processes
    delete forwardHeaders.cookie;
    delete forwardHeaders.authorization;

    const upstreamReq = http.request(
      {
        hostname: '127.0.0.1',
        port: entry.app.port,
        method: req.method ?? 'GET',
        path: upstreamPath,
        headers: forwardHeaders,
      },
      (upstreamRes) => {
        const contentType = String(upstreamRes.headers['content-type'] ?? '');
        const isHtml = contentType.includes('text/html');

        if (!isHtml) {
          const outHeaders: Record<string, string | string[]> = {
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'same-origin',
          };
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v !== undefined && k.toLowerCase() !== 'set-cookie') outHeaders[k] = v;
          }
          res.writeHead(upstreamRes.statusCode ?? 200, outHeaders);
          upstreamRes.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        upstreamRes.on('data', (c: Buffer) => chunks.push(c));
        upstreamRes.on('end', () => {
          // Rewrite root-relative paths inside HTML/inline module script so navigation & fetch stay under /preview/:runId
          const html = Buffer.concat(chunks)
            .toString('utf8')
            .replace(/(href|action)="\/(?!\/)/g, `$1="${prefix}/`)
            .replace(/fetch\('\/(?!\/)/g, `fetch('${prefix}/`)
            .replace(/fetch\("\/(?!\/)/g, `fetch("${prefix}/`)
            .replace(/link\.href\s*=\s*'\/(?!\/)/g, `link.href = '${prefix}/`);

          const outHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            const lower = k.toLowerCase();
            if (v !== undefined && lower !== 'content-length' && lower !== 'set-cookie') {
              outHeaders[k] = v;
            }
          }
          outHeaders['x-content-type-options'] = 'nosniff';
          outHeaders['x-frame-options'] = 'SAMEORIGIN';
          outHeaders['referrer-policy'] = 'same-origin';
          res.writeHead(upstreamRes.statusCode ?? 200, outHeaders);
          res.end(html);
        });
      }
    );

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      }
      res.end(`预览服务转发失败：${err.message}`);
    });

    req.pipe(upstreamReq);
  }

  private refreshExpiry(runId: string, entry: PreviewEntry): void {
    clearTimeout(entry.expireTimer);
    entry.info.expiresAt = new Date(Date.now() + this.ttlMs).toISOString();
    entry.expireTimer = setTimeout(() => {
      void this.stopPreview(runId);
    }, this.ttlMs);
    entry.expireTimer.unref();
  }
}
