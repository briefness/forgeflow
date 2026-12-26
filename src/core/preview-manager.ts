import crypto from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isMobileLikeTerminal, type TerminalFormFactor } from './profiles/terminal-standards.js';
import { bootVirtualSurfaceFallbackServer, compileVirtualDeviceSurfaceHtml, hasDedicatedMobileWebEntry } from './qa/virtual-device-surface.js';
import { buildVirtualDeviceTwinInitScript } from './qa/virtual-hardware-bus.js';
import { bootWorkspaceServer, type BootedTargetApp, type RuntimeBootOptions } from './runtime-verifier.js';
import { redactSecrets } from './security.js';
import type { TargetType } from './types.js';

export interface PreviewRuntimeError {
  id: string;
  kind: 'error' | 'unhandledrejection' | 'console.error';
  message: string;
  source?: string;
  line?: number;
  col?: number;
  stack?: string;
  timestamp: string;
}

export interface LivePreviewInfo {
  runId: string; active: boolean; previewUrl: string; port: number; startedAt: string; expiresAt: string;
  terminalFormFactor?: TerminalFormFactor;
  runtimeErrorCount?: number;
  recentErrors?: PreviewRuntimeError[];
}
interface PreviewEntry {
  info: LivePreviewInfo; app: BootedTargetApp; accessKey: string; expireTimer: ReturnType<typeof setTimeout>;
  workspacePath: string; terminalFormFactor: TerminalFormFactor; projectName?: string;
  runtimeErrors: PreviewRuntimeError[];
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEW_HTML_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_PROXY_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_ERROR_BODY_BYTES = 8 * 1024;
const MAX_PREVIEW_RUNTIME_ERRORS = 20;
const PREVIEW_UPSTREAM_TIMEOUT_MS = 30_000;
function normalizeOrigin(raw?: string): string | null {
  const candidate = (raw ?? '').trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function resolvePreviewPublicUrl(runId: string): string {
  const encoded = encodeURIComponent(runId);
  const separateOrigin = normalizeOrigin(process.env.FORGEFLOW_PREVIEW_ORIGIN);
  return separateOrigin ? `${separateOrigin}/preview/${encoded}/` : `/preview/${encoded}/`;
}

export function buildPreviewCsp(): string {
  const allowRaw = process.env.FORGEFLOW_PREVIEW_CONNECT_ALLOWLIST?.trim() || '';
  const extraOrigins: string[] = [];
  if (allowRaw) {
    for (const part of allowRaw.split(',')) {
      const origin = normalizeOrigin(part);
      if (origin) extraOrigins.push(origin);
    }
  }
  const connectSrc = extraOrigins.length ? `'self' ${[...new Set(extraOrigins)].join(' ')}` : "'self'";
  const appOrigin = normalizeOrigin(process.env.FORGEFLOW_APP_ORIGIN);
  const frameAncestors = appOrigin ? `'self' ${appOrigin}` : "'self'";
  return `sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; script-src 'self' 'unsafe-inline' blob:; worker-src 'self' blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src ${connectSrc}; object-src 'none'; base-uri 'none'; frame-ancestors ${frameAncestors}`;
}
const STRIPPED_HEADERS = new Set(['set-cookie', 'content-security-policy', 'cross-origin-resource-policy', 'cross-origin-opener-policy', 'cross-origin-embedder-policy', 'x-frame-options']);

export class LivePreviewManager {
  private readonly active = new Map<string, PreviewEntry>();
  private readonly explicitlyStopped = new Set<string>();
  private readonly ttlMs: number;
  constructor(options?: { ttlMs?: number }) { this.ttlMs = Math.max(5_000, options?.ttlMs ?? DEFAULT_TTL_MS); }

  getStatus(runId: string): LivePreviewInfo | null {
    const entry = this.active.get(runId);
    if (!entry) return null;
    return {
      ...entry.info,
      runtimeErrorCount: entry.runtimeErrors.length,
      recentErrors: entry.runtimeErrors.slice(-5),
    };
  }
  getRuntimeErrors(runId: string): PreviewRuntimeError[] {
    return [...(this.active.get(runId)?.runtimeErrors ?? [])];
  }
  clearRuntimeErrors(runId: string): boolean {
    const entry = this.active.get(runId);
    if (!entry) return false;
    entry.runtimeErrors = [];
    return true;
  }
  recordRuntimeError(runId: string, err: Omit<PreviewRuntimeError, 'id' | 'timestamp'>): PreviewRuntimeError | null {
    const entry = this.active.get(runId);
    if (!entry) return null;
    const kind: PreviewRuntimeError['kind'] = err.kind === 'unhandledrejection' || err.kind === 'console.error' ? err.kind : 'error';
    const message = redactSecrets(String(err.message ?? '').trim()).slice(0, 600);
    if (!message) return null;
    if (entry.runtimeErrors.some((e) => e.kind === kind && e.message === message)) return null;
    const rec: PreviewRuntimeError = {
      id: crypto.randomUUID(),
      kind,
      message,
      source: err.source ? redactSecrets(String(err.source)).slice(0, 240) : undefined,
      line: Number.isFinite(Number(err.line)) ? Number(err.line) : undefined,
      col: Number.isFinite(Number(err.col)) ? Number(err.col) : undefined,
      stack: err.stack ? redactSecrets(String(err.stack)).slice(0, 1200) : undefined,
      timestamp: new Date().toISOString(),
    };
    entry.runtimeErrors.push(rec);
    if (entry.runtimeErrors.length > MAX_PREVIEW_RUNTIME_ERRORS) entry.runtimeErrors.shift();
    return rec;
  }
  wasExplicitlyStopped(runId: string): boolean { return this.explicitlyStopped.has(runId); }

  hasValidPreviewAccessKey(runId: string, req: IncomingMessage): boolean {
    const entry = this.active.get(runId);
    const provided = String(req.headers['x-ff-preview-key'] ?? '').trim();
    if (!entry || !provided || provided.length !== entry.accessKey.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(entry.accessKey));
  }

  async startPreview(params: { runId: string; workspacePath: string; targetType: TargetType; terminalFormFactor?: TerminalFormFactor; projectName?: string; boot?: RuntimeBootOptions }): Promise<LivePreviewInfo> {
    const existing = this.active.get(params.runId);
    if (existing) { this.refreshExpiry(params.runId, existing); return existing.info; }
    const formFactor: TerminalFormFactor = params.terminalFormFactor ?? (params.targetType === 'mobile' ? 'mobile-cross' : params.targetType === 'api' ? 'api' : 'web');
    let app = await bootWorkspaceServer(params.workspacePath, params.targetType, params.boot);
    if (!app && isMobileLikeTerminal(formFactor)) {
      app = await bootVirtualSurfaceFallbackServer(params.workspacePath, { terminalFormFactor: formFactor, projectName: params.projectName });
    }
    if (!app) throw new Error('当前项目无法启动实时预览服务（未找到可运行入口或自定义启动命令未就绪）');
    const now = Date.now();
    const info: LivePreviewInfo = { runId: params.runId, active: true, previewUrl: resolvePreviewPublicUrl(params.runId), port: app.port, startedAt: new Date(now).toISOString(), expiresAt: new Date(now + this.ttlMs).toISOString(), terminalFormFactor: formFactor };
    const expireTimer = setTimeout(() => { void this.stopPreview(params.runId); }, this.ttlMs);
    expireTimer.unref();
    this.explicitlyStopped.delete(params.runId);
    this.active.set(params.runId, { info, app, accessKey: crypto.randomBytes(24).toString('hex'), expireTimer, workspacePath: params.workspacePath, terminalFormFactor: formFactor, projectName: params.projectName, runtimeErrors: [] });
    return info;
  }

  async stopPreview(runId: string): Promise<boolean> {
    const entry = this.active.get(runId);
    if (!entry) return false;
    clearTimeout(entry.expireTimer);
    this.active.delete(runId);
    this.explicitlyStopped.add(runId);
    if (this.explicitlyStopped.size > 512) {
      const oldest = this.explicitlyStopped.values().next().value;
      if (oldest !== undefined) this.explicitlyStopped.delete(oldest);
    }
    await entry.app.close().catch(() => {});
    return true;
  }

  async stopAll(): Promise<void> { await Promise.allSettled([...this.active.keys()].map((id) => this.stopPreview(id))); }

  proxyHttpRequest(runId: string, subPath: string, req: IncomingMessage, res: ServerResponse): void {
    const allowOrigin = req.headers.origin === 'null' ? 'null' : '*';
    if (req.method === 'OPTIONS') {
      const reqHeaders = String(req.headers['access-control-request-headers'] || '').trim();
      res.writeHead(204, {
        'access-control-allow-origin': req.headers.origin === 'null' ? 'null' : (req.headers.origin || '*'),
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': reqHeaders || 'content-type, authorization, x-ff-preview-key, x-ff-app-authorization, idempotency-key, x-request-id, accept',
        'access-control-max-age': '600',
        vary: 'Origin, Access-Control-Request-Headers',
      });
      res.end();
      return;
    }
    const entry = this.active.get(runId);
    if (!entry) {
      res.writeHead(404, {
        'content-type': 'text/plain; charset=utf-8',
        'access-control-allow-origin': allowOrigin,
      });
      res.end('实时预览环境未启动或已回收，请返回 ForgeFlow 控制台重新开启预览。');
      return;
    }

    this.refreshExpiry(runId, entry);
    const cleanSub = subPath.split('?')[0] || '/';
    if (req.method === 'POST' && cleanSub === '/__ff_report_error') {
      if (!this.hasValidPreviewAccessKey(runId, req)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': allowOrigin });
        res.end('Invalid preview access key');
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0, over = false;
      req.on('data', (c: Buffer) => {
        if (over) return;
        bytes += c.length;
        if (bytes > MAX_PREVIEW_ERROR_BODY_BYTES) {
          over = true;
          res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': allowOrigin });
          res.end('Payload too large');
          req.resume();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (over) return;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Partial<PreviewRuntimeError>;
          this.recordRuntimeError(runId, {
            kind: parsed.kind ?? 'error',
            message: String(parsed.message ?? ''),
            source: parsed.source,
            line: parsed.line,
            col: parsed.col,
            stack: parsed.stack,
          });
        } catch { /* ignore malformed probe report */ }
        res.writeHead(204, { 'access-control-allow-origin': allowOrigin });
        res.end();
      });
      return;
    }
    const declaredLen = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_PREVIEW_PROXY_BODY_BYTES) {
      res.writeHead(413, {
        'content-type': 'text/plain; charset=utf-8',
        'access-control-allow-origin': allowOrigin,
      });
      res.end('预览代理请求体超出 2 MiB 安全上限');
      return;
    }
    const prefix = `/preview/${encodeURIComponent(runId)}`;
    const fwd: http.OutgoingHttpHeaders = { ...req.headers, host: `127.0.0.1:${entry.app.port}`, 'accept-encoding': 'identity' };
    for (const k of ['cookie', 'authorization', 'x-ff-preview-key', 'if-none-match', 'if-modified-since']) delete fwd[k];
    const appAuth = req.headers['x-ff-app-authorization'];
    delete fwd['x-ff-app-authorization'];
    if (appAuth && this.hasValidPreviewAccessKey(runId, req)) {
      fwd.authorization = Array.isArray(appAuth) ? appAuth[0] : appAuth;
    }

    const previewCsp = buildPreviewCsp();
    const copyHeaders = (src: http.IncomingHttpHeaders, stripLength: boolean) => {
      const out: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(src)) {
        const l = k.toLowerCase();
        if (v !== undefined && !STRIPPED_HEADERS.has(l) && (!stripLength || (l !== 'content-length' && l !== 'content-encoding'))) out[k] = v;
      }
      out['x-content-type-options'] = 'nosniff';
      out['referrer-policy'] = 'same-origin';
      out['content-security-policy'] = previewCsp;
      return out;
    };

    const up = http.request({ hostname: '127.0.0.1', port: entry.app.port, method: req.method ?? 'GET', path: subPath.startsWith('/') ? subPath : `/${subPath}`, headers: fwd }, (uRes) => {
      const ct = String(uRes.headers['content-type'] ?? '').toLowerCase();
      const isHtml = ct.includes('text/html'), isJs = ct.includes('javascript') || ct.includes('ecmascript'), isCss = ct.includes('text/css');
      const code = uRes.statusCode ?? 200, bodyless = code === 204 || code === 304 || req.method === 'HEAD';
      const cleanPath = subPath.split('?')[0] || '/';
      const isRootHtmlReq = (req.method === 'GET' || !req.method) && (cleanPath === '/' || cleanPath === '/index.html');
      const isMobileEntry = isMobileLikeTerminal(entry.terminalFormFactor);
      const twinScriptTag = isMobileEntry
        ? `<script id="ff-virtual-device-twin">${buildVirtualDeviceTwinInitScript({ terminalFormFactor: entry.terminalFormFactor })}</script>`
        : '';
      const shim = `<script>(function(){try{window.localStorage&&window.localStorage.length}catch(_e){const mk=()=>{const m=new Map();return{get length(){return m.size},key(i){return Array.from(m.keys())[i]??null},getItem(k){const s=String(k);return m.has(s)?m.get(s):null},setItem(k,v){m.set(String(k),String(v))},removeItem(k){m.delete(String(k))},clear(){m.clear()}}};try{Object.defineProperty(window,'localStorage',{value:mk(),configurable:true})}catch(_e2){}try{Object.defineProperty(window,'sessionStorage',{value:mk(),configurable:true})}catch(_e3){}}const P=${JSON.stringify(prefix)},K=${JSON.stringify(entry.accessKey)},F=window.fetch;if(typeof F==='function'){let ec=0;const report=(kind,msg,src,ln,cl,stk)=>{if(ec>=15||!msg)return;ec++;try{F.call(window,P+'/__ff_report_error',{method:'POST',headers:{'content-type':'application/json','x-ff-preview-key':K},body:JSON.stringify({kind,message:String(msg).slice(0,500),source:src?String(src).slice(0,200):'',line:ln,col:cl,stack:stk?String(stk).slice(0,1000):''})}).catch(()=>{});}catch(_re){}};window.addEventListener('error',(ev)=>{report('error',ev.message||(ev.error&&ev.error.message),ev.filename,ev.lineno,ev.colno,ev.error&&ev.error.stack);});window.addEventListener('unhandledrejection',(ev)=>{const r=ev.reason;report('unhandledrejection',r&&(r.message||String(r)),'',0,0,r&&r.stack);});const ce=console.error;if(typeof ce==='function'){console.error=function(...args){try{report('console.error',args.map((a)=>a&&a.message?a.message:typeof a==='string'?a:'').filter(Boolean).join(' ').slice(0,500),'',0,0,'');}catch(_ce){}return ce.apply(this,args);};}window.fetch=function(i,init){const isUrlObj=typeof URL!=='undefined'&&i instanceof URL;let next=i,u=typeof i==='string'?i:isUrlObj?i.href:(i&&i.url)||'';if((typeof i==='string'||isUrlObj)&&/^https?:\\/\\//i.test(u)){try{const pu=new URL(u),loc=window.location;const sameHost=Boolean(loc&&pu.protocol===loc.protocol&&pu.host===loc.host);const localApi=(pu.hostname==='127.0.0.1'||pu.hostname==='localhost')&&(pu.pathname.startsWith('/api/')||pu.pathname.startsWith(P+'/'));if(sameHost||localApi){u=pu.pathname+pu.search;next=u;}}catch(_ue){}}if((typeof i==='string'||isUrlObj||typeof next==='string')&&u.startsWith('/')&&!u.startsWith('//')&&!u.startsWith(P+'/')&&u!==P){u=P+u;next=u;}if(u.startsWith(P+'/')||u===P){const h=new Headers(init&&init.headers);h.set('x-ff-preview-key',K);if(h.has('authorization')){h.set('x-ff-app-authorization',h.get('authorization'));h.delete('authorization');}return F.call(this,next,Object.assign({},init,{headers:h}));}return F.call(this,next,init);};}})();</script>${twinScriptTag}`;

      if (isMobileEntry && isRootHtmlReq && (code === 404 || (Boolean(entry.workspacePath) && !hasDedicatedMobileWebEntry(entry.workspacePath)))) {
        uRes.resume();
        let compiled = compileVirtualDeviceSurfaceHtml(entry.workspacePath, { terminalFormFactor: entry.terminalFormFactor, projectName: entry.projectName, injectTwinScript: false });
        compiled = compiled.includes('</head>') ? compiled.replace('</head>', `${shim}</head>`) : `${shim}${compiled}`;
        const out = copyHeaders({}, true);
        out['content-type'] = 'text/html; charset=utf-8';
        out['x-frame-options'] = 'SAMEORIGIN';
        if (req.headers.origin === 'null') out['access-control-allow-origin'] = 'null';
        res.writeHead(200, out);
        res.end(compiled);
        return;
      }

      if (bodyless || (!isHtml && !isJs && !isCss)) {
        const out = copyHeaders(uRes.headers, false);
        out['cross-origin-resource-policy'] = 'cross-origin';
        out['access-control-allow-origin'] = req.headers.origin === 'null' ? 'null' : '*';
        res.writeHead(code, out);
        if (bodyless) { uRes.resume(); res.end(); } else uRes.pipe(res);
        return;
      }

      const chunks: Buffer[] = [];
      let bytes = 0, overflow = false;
      uRes.on('data', (c: Buffer) => {
        if ((bytes += c.length) > MAX_PREVIEW_HTML_BYTES) {
          overflow = true; uRes.destroy();
          if (!res.headersSent) res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('预览页面资源体积超出 2 MiB 安全上限');
        } else chunks.push(c);
      });
      uRes.on('end', () => {
        if (overflow) return;
        let body = Buffer.concat(chunks).toString('utf8');
        if (isHtml) {
          const mobileFrameCss = isMobileEntry && !/id=["']ff-mobile-frame["']/i.test(body)
            ? '<style id="ff-mobile-frame">html,body{max-width:430px;margin-inline:auto;overflow-x:hidden;}</style>'
            : '';
          body = body
            .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, '')
            .replace(/\b(href|src|action)=(["'])\/(?!\/)/gi, `$1=$2${prefix}/`)
            .replace(/fetch\((['"`])\/(?!\/)/g, `fetch($1${prefix}/`)
            .replace(/link\.href\s*=\s*(['"`])\/(?!\/)/g, `link.href = $1${prefix}/`);
          const injected = body.includes('id="ff-virtual-device-twin"') ? shim.replace(twinScriptTag, '') : shim;
          body = body.includes('</head>') ? body.replace('</head>', `${injected}${mobileFrameCss}</head>`) : `${injected}${mobileFrameCss}${body}`;
        } else if (isJs) {
          body = body.replace(/(\bfrom\s*['"]|\bimport\s+['"]|\bimport\s*\(\s*['"])\/(?!\/)/g, `$1${prefix}/`);
        } else if (isCss) {
          body = body.replace(/url\(\s*(['"]?)\/(?!\/)/gi, `url($1${prefix}/`);
        }

        const out = copyHeaders(uRes.headers, true);
        if (isHtml) {
          out['x-frame-options'] = 'SAMEORIGIN';
          if (req.headers.origin === 'null') out['access-control-allow-origin'] = 'null';
        } else {
          out['cross-origin-resource-policy'] = 'cross-origin';
          out['access-control-allow-origin'] = req.headers.origin === 'null' ? 'null' : '*';
        }
        res.writeHead(code, out);
        res.end(body);
      });
    });

    let timedOut = false;
    up.setTimeout(PREVIEW_UPSTREAM_TIMEOUT_MS, () => {
      timedOut = true;
      up.destroy(new Error('PREVIEW_UPSTREAM_TIMEOUT'));
    });
    up.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(timedOut ? 504 : 502, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(timedOut ? '预览上游响应超时' : `预览服务转发失败：${err.message}`);
      }
    });

    let reqBytes = 0;
    let bodyOverflow = false;
    req.on('aborted', () => { if (!up.destroyed) up.destroy(); });
    req.on('data', (chunk: Buffer) => {
      if (bodyOverflow) return;
      reqBytes += chunk.length;
      if (reqBytes > MAX_PREVIEW_PROXY_BODY_BYTES) {
        bodyOverflow = true;
        up.destroy();
        if (!res.headersSent) {
          res.writeHead(413, {
            'content-type': 'text/plain; charset=utf-8',
            'access-control-allow-origin': allowOrigin,
          });
          res.end('预览代理请求体超出 2 MiB 安全上限');
        }
        req.resume();
        return;
      }
      if (!up.write(chunk)) req.pause();
    });
    up.on('drain', () => { if (!bodyOverflow) req.resume(); });
    req.on('end', () => { if (!bodyOverflow && !up.destroyed) up.end(); });
  }

  private refreshExpiry(runId: string, entry: PreviewEntry): void {
    clearTimeout(entry.expireTimer);
    entry.info.expiresAt = new Date(Date.now() + this.ttlMs).toISOString();
    entry.expireTimer = setTimeout(() => { void this.stopPreview(runId); }, this.ttlMs);
    entry.expireTimer.unref();
  }
}
