import crypto from 'node:crypto';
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
  accessKey: string;
  expireTimer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEW_HTML_BYTES = 2 * 1024 * 1024;
const PREVIEW_SANDBOX_CSP = [
  'sandbox allow-scripts allow-forms',
  "default-src 'self' 'unsafe-inline' data: blob:",
  "script-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' http: https:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

const STRIPPED_UPSTREAM_HEADERS = new Set([
  'set-cookie',
  'content-security-policy',
  'cross-origin-resource-policy',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'x-frame-options',
]);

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

  hasValidPreviewAccessKey(runId: string, req: IncomingMessage): boolean {
    const entry = this.active.get(runId);
    if (!entry) return false;
    const provided = String(req.headers['x-ff-preview-key'] ?? '').trim();
    if (!provided || provided.length !== entry.accessKey.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(entry.accessKey));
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
    const accessKey = crypto.randomBytes(24).toString('hex');

    const expireTimer = setTimeout(() => {
      void this.stopPreview(params.runId);
    }, this.ttlMs);
    expireTimer.unref();

    this.active.set(params.runId, { info, app, accessKey, expireTimer });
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

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': 'null',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type, x-ff-preview-key',
        'max-age': '600',
      });
      res.end();
      return;
    }

    this.refreshExpiry(runId, entry);
    const prefix = `/preview/${encodeURIComponent(runId)}`;
    const upstreamPath = subPath.startsWith('/') ? subPath : `/${subPath}`;

    const forwardHeaders: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: `127.0.0.1:${entry.app.port}`,
    };
    // Never leak ForgeFlow platform session cookies, preview capability keys, or Bearer tokens upstream;
    // strip conditional cache headers because proxied HTML/JS/CSS bodies are rewritten dynamically,
    // and request identity encoding over 127.0.0.1 loopback so path rewriting never corrupts gzip/br streams.
    delete forwardHeaders.cookie;
    delete forwardHeaders.authorization;
    delete forwardHeaders['x-ff-preview-key'];
    delete forwardHeaders['if-none-match'];
    delete forwardHeaders['if-modified-since'];
    forwardHeaders['accept-encoding'] = 'identity';

    const upstreamReq = http.request(
      {
        hostname: '127.0.0.1',
        port: entry.app.port,
        method: req.method ?? 'GET',
        path: upstreamPath,
        headers: forwardHeaders,
      },
      (upstreamRes) => {
        const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
        const isHtml = contentType.includes('text/html');
        const isJs =
          contentType.includes('javascript') || contentType.includes('ecmascript');
        const isCss = contentType.includes('text/css');

        const statusCode = upstreamRes.statusCode ?? 200;
        const isBodylessStatus = statusCode === 204 || statusCode === 304 || req.method === 'HEAD';
        if (isBodylessStatus || (!isHtml && !isJs && !isCss)) {
          const outHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            const lower = k.toLowerCase();
            if (v !== undefined && !STRIPPED_UPSTREAM_HEADERS.has(lower)) {
              outHeaders[k] = v;
            }
          }
          outHeaders['x-content-type-options'] = 'nosniff';
          outHeaders['referrer-policy'] = 'same-origin';
          outHeaders['content-security-policy'] = PREVIEW_SANDBOX_CSP;
          // Sandboxed preview HTML runs in an opaque `origin: null` context; allow subresources & API fetches
          // from this preview route instead of letting upstream `CORP: same-site` / `same-origin` kill assets.
          outHeaders['cross-origin-resource-policy'] = 'cross-origin';
          outHeaders['access-control-allow-origin'] = req.headers.origin === 'null' ? 'null' : '*';
          res.writeHead(statusCode, outHeaders);
          if (isBodylessStatus) {
            upstreamRes.resume();
            res.end();
          } else {
            upstreamRes.pipe(res);
          }
          return;
        }

        const chunks: Buffer[] = [];
        let bufferedBytes = 0;
        let overflowed = false;
        upstreamRes.on('data', (c: Buffer) => {
          bufferedBytes += c.length;
          if (bufferedBytes > MAX_PREVIEW_HTML_BYTES) {
            overflowed = true;
            upstreamRes.destroy();
            if (!res.headersSent) {
              res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' });
            }
            res.end('预览页面资源体积超出 2 MiB 安全上限');
            return;
          }
          chunks.push(c);
        });
        upstreamRes.on('end', () => {
          if (overflowed) return;
          const rawText = Buffer.concat(chunks).toString('utf8');
          let bodyOut = rawText;

          if (isHtml) {
            // 1) In-memory storage shim prevents SecurityError when sandbox CSP (`origin: null`) blocks real localStorage/sessionStorage
            // 2) Runtime fetch shim rewrites root-relative fetch('/api/...') -> '/preview/:runId/api/...'
            //    and attaches the capability header x-ff-preview-key automatically.
            const previewRuntimeShim = `<script>(function(){try{window.localStorage&&window.localStorage.length}catch(_e){const mk=()=>{const m=new Map();return{get length(){return m.size},key(i){return Array.from(m.keys())[i]??null},getItem(k){const s=String(k);return m.has(s)?m.get(s):null},setItem(k,v){m.set(String(k),String(v))},removeItem(k){m.delete(String(k))},clear(){m.clear()}}};try{Object.defineProperty(window,'localStorage',{value:mk(),configurable:true})}catch(_e2){}try{Object.defineProperty(window,'sessionStorage',{value:mk(),configurable:true})}catch(_e3){}}const P=${JSON.stringify(prefix)},K=${JSON.stringify(entry.accessKey)},F=window.fetch;if(typeof F==='function'){window.fetch=function(i,init){let next=i;let u=typeof i==='string'?i:(i&&i.url)||'';if(typeof i==='string'&&u.startsWith('/')&&!u.startsWith('//')&&!u.startsWith(P+'/')&&u!==P){u=P+u;next=u;}if(u.startsWith(P+'/')||u===P){const h=new Headers(init&&init.headers);h.set('x-ff-preview-key',K);return F.call(this,next,Object.assign({},init,{headers:h}));}return F.call(this,next,init);};}})();</script>`;
            // Strip inline <meta http-equiv="Content-Security-Policy"> (authoritative sandbox CSP is sent via HTTP header)
            // and rewrite root-relative href/src/action/fetch paths so /app.js, /styles.css, and sub-assets load under /preview/:runId/
            const rewritten = rawText
              .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, '')
              .replace(/\b(href|src|action)=(["'])\/(?!\/)/gi, `$1=$2${prefix}/`)
              .replace(/fetch\((['"`])\/(?!\/)/g, `fetch($1${prefix}/`)
              .replace(/link\.href\s*=\s*(['"`])\/(?!\/)/g, `link.href = $1${prefix}/`);
            bodyOut = rewritten.includes('</head>')
              ? rewritten.replace('</head>', `${previewRuntimeShim}</head>`)
              : `${previewRuntimeShim}${rewritten}`;
          } else if (isJs) {
            // Rewrite root-relative ES module imports (`import ... from '/...'`, `import '/...'`, `import('/...')`) inside proxied JS modules
            bodyOut = rawText
              .replace(/(\bfrom\s*['"])\/(?!\/)/g, `$1${prefix}/`)
              .replace(/(\bimport\s+['"])\/(?!\/)/g, `$1${prefix}/`)
              .replace(/(\bimport\s*\(\s*['"])\/(?!\/)/g, `$1${prefix}/`);
          } else if (isCss) {
            bodyOut = rawText.replace(/url\(\s*(['"]?)\/(?!\/)/gi, `url($1${prefix}/`);
          }

          const outHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            const lower = k.toLowerCase();
            if (
              v !== undefined &&
              lower !== 'content-length' &&
              lower !== 'content-encoding' &&
              !STRIPPED_UPSTREAM_HEADERS.has(lower)
            ) {
              outHeaders[k] = v;
            }
          }
          outHeaders['x-content-type-options'] = 'nosniff';
          if (isHtml) {
            outHeaders['x-frame-options'] = 'SAMEORIGIN';
          } else {
            // Non-HTML subresources (CSS / ES module JS) fetched by opaque-origin sandboxed preview HTML
            // must explicitly permit cross-origin/null-origin loading so Chrome never blocks styles/scripts via CORP/CORS.
            outHeaders['cross-origin-resource-policy'] = 'cross-origin';
            outHeaders['access-control-allow-origin'] = req.headers.origin === 'null' ? 'null' : '*';
          }
          outHeaders['referrer-policy'] = 'same-origin';
          outHeaders['content-security-policy'] = PREVIEW_SANDBOX_CSP;
          if (isHtml && req.headers.origin === 'null') {
            outHeaders['access-control-allow-origin'] = 'null';
          }
          res.writeHead(upstreamRes.statusCode ?? 200, outHeaders);
          res.end(bodyOut);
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
