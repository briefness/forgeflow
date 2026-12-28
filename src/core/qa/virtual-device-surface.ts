import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import type { BootedTargetApp } from '../runtime-verifier.js';
import { compileExpoRnWorkspaceToHtml, hasExpoRnEntry } from './rn-web-compiler.js';
import { buildVirtualDeviceTwinInitScript } from './virtual-hardware-bus.js';
import { compileWxmlWorkspaceToHtml, hasNativeWxmlPages } from './wxml-compiler.js';

interface SurfaceMeta {
  projectName: string;
  isMiniProgram: boolean;
  primaryColor: string;
  bgColor: string;
  surfaceColor: string;
  textColor: string;
  mutedColor: string;
  apiCollectionRoute: string;
  tabs: string[];
  testIds: string[];
  buttonLabel: string;
  inputPlaceholder: string;
  wxssCss: string;
}

const readSafe = (p: string, max = 24_000) => {
  try { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').slice(0, max) : ''; } catch { return ''; }
};

export function hasDedicatedMobileWebEntry(workspacePath?: string | null): boolean {
  if (!workspacePath) return false;
  const pubHtml = path.join(workspacePath, 'public/index.html');
  if (!fs.existsSync(pubHtml)) return false;
  const html = readSafe(pubHtml, 16_000);
  if (/data-ff-terminal=["'](?:miniprogram|mobile)/i.test(html)) return true;
  const hasPureClient = fs.existsSync(path.join(workspacePath, 'app/App.tsx'))
    || fs.existsSync(path.join(workspacePath, 'project.config.json'))
    || fs.existsSync(path.join(workspacePath, 'src/pages.json'));
  return !hasPureClient;
}

function convertWxssRpxToCss(raw: string): string {
  return raw
    .replace(/(\d+(?:\.\d+)?)rpx/gi, 'calc($1 * min(100vw, 390px) / 750)')
    .replace(/<\/style/gi, '<\\/style')
    .slice(0, 6000);
}

function extractSurfaceMeta(ws: string, opts: { terminalFormFactor: TerminalFormFactor; projectName?: string }): SurfaceMeta {
  const isMiniProgram = opts.terminalFormFactor === 'miniprogram';
  const tokens = readSafe(path.join(ws, '.pipeline/design-tokens.css'));
  let specTokens: Record<string, string> = {};
  try {
    const rawSpec = readSafe(path.join(ws, '.pipeline/design-spec.json'));
    if (rawSpec) specTokens = (JSON.parse(rawSpec) as { tokens?: Record<string, string> }).tokens ?? {};
  } catch { /* ignore */ }

  const pickHex = (re: RegExp, fb: string) => {
    const m = tokens.match(re)?.[1]?.trim();
    return m && /^#[0-9a-fA-F]{3,8}$/.test(m) ? m : fb;
  };
  const primaryColor = pickHex(/--(?:ff-)?color-primary\s*:\s*([^;}\n]+)/i, specTokens.primaryColor ?? (isMiniProgram ? '#07c160' : '#2563eb'));
  const bgColor = pickHex(/--(?:ff-)?color-bg\s*:\s*([^;}\n]+)/i, specTokens.backgroundColor ?? '#0f172a');
  const surfaceColor = pickHex(/--(?:ff-)?color-surface\s*:\s*([^;}\n]+)/i, specTokens.surfaceColor ?? '#1e293b');
  const textColor = pickHex(/--(?:ff-)?color-text\s*:\s*([^;}\n]+)/i, specTokens.textColor ?? '#f8fafc');
  const mutedColor = pickHex(/--(?:ff-)?color-text-muted\s*:\s*([^;}\n]+)/i, specTokens.mutedTextColor ?? '#94a3b8');

  let projectName = opts.projectName?.trim() || path.basename(ws);
  let tabs = isMiniProgram ? ['首页', '发现', '我的'] : ['首页', '记录', '设置'];
  const appJson = readSafe(path.join(ws, 'app/app.json'));
  if (appJson) {
    try {
      const parsed = JSON.parse(appJson) as { expo?: { name?: string } };
      if (parsed.expo?.name) projectName = parsed.expo.name;
    } catch { /* ignore */ }
  }
  const pagesJson = readSafe(path.join(ws, 'src/pages.json')) || readSafe(path.join(ws, 'app.json'));
  if (pagesJson) {
    try {
      const cfg = JSON.parse(pagesJson) as { tabBar?: { list?: { text?: string }[] }; window?: { navigationBarTitleText?: string } };
      if (cfg.window?.navigationBarTitleText) projectName = cfg.window.navigationBarTitleText;
      const list = (cfg.tabBar?.list ?? []).map((t) => String(t.text ?? '').trim()).filter(Boolean).slice(0, 5);
      if (list.length >= 2) tabs = list;
    } catch { /* ignore */ }
  }

  const serverSrc = [
    readSafe(path.join(ws, 'backend/src/api.mjs')),
    readSafe(path.join(ws, 'src/server.mjs')),
    readSafe(path.join(ws, 'src/routes.mjs')),
  ].join('\n');
  const routeHit = serverSrc.match(/['"`](\/api\/(?!health\b)[a-zA-Z0-9_-]+)['"`]/)?.[1];
  const apiCollectionRoute = routeHit ?? (fs.existsSync(path.join(ws, 'backend/src/api.mjs')) ? '/api/records' : '/api/items');

  const appTsx = readSafe(path.join(ws, 'app/App.tsx'));
  const testIds = [...new Set([...appTsx.matchAll(/\btestID\s*=\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]!))];
  const placeholder = appTsx.match(/\bplaceholder\s*=\s*["'`]([^"'`]+)["'`]/)?.[1] ?? '输入新记录...';
  const btnLabel = appTsx.match(/<Text[^>]*>([^<{]{1,8})<\/Text>\s*<\/Pressable>/)?.[1]?.trim() || '添加';

  const wxssChunks: string[] = [];
  for (const rel of ['app.wxss', 'src/app.wxss', 'pages/index/index.wxss', 'src/pages/index/index.wxss']) {
    const raw = readSafe(path.join(ws, rel), 4000);
    if (raw) wxssChunks.push(convertWxssRpxToCss(raw));
  }

  return {
    projectName, isMiniProgram, primaryColor, bgColor, surfaceColor, textColor, mutedColor,
    apiCollectionRoute, tabs, testIds, buttonLabel: btnLabel, inputPlaceholder: placeholder,
    wxssCss: wxssChunks.join('\n'),
  };
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function compileVirtualDeviceSurfaceHtml(
  workspacePath: string,
  opts: { terminalFormFactor: TerminalFormFactor; projectName?: string; injectTwinScript?: boolean }
): string {
  const m = extractSurfaceMeta(workspacePath, opts);
  if (m.isMiniProgram && hasNativeWxmlPages(workspacePath)) {
    return compileWxmlWorkspaceToHtml(workspacePath, {
      projectName: m.projectName,
      apiCollectionRoute: m.apiCollectionRoute,
      tokens: {
        primaryColor: m.primaryColor, bgColor: m.bgColor, surfaceColor: m.surfaceColor,
        textColor: m.textColor, mutedColor: m.mutedColor,
      },
      injectTwinScript: opts.injectTwinScript,
    });
  }
  if (hasExpoRnEntry(workspacePath)) {
    return compileExpoRnWorkspaceToHtml(workspacePath, {
      projectName: m.projectName,
      injectTwinScript: opts.injectTwinScript,
      terminalFormFactor: opts.terminalFormFactor,
    });
  }
  const safeName = escAttr(m.projectName);
  const safePlaceholder = escAttr(m.inputPlaceholder);
  const safeBtn = escAttr(m.buttonLabel);
  const twinScript = opts.injectTwinScript === false
    ? ''
    : `<script id="ff-virtual-device-twin">${buildVirtualDeviceTwinInitScript({ terminalFormFactor: opts.terminalFormFactor })}</script>`;
  const tabsJson = JSON.stringify(m.tabs).replace(/</g, '\\u003c');
  const routeJson = JSON.stringify(m.apiCollectionRoute);
  const isMpJson = JSON.stringify(m.isMiniProgram);
  const padRight = m.isMiniProgram ? '104px' : '16px';
  const capsuleHtml = m.isMiniProgram
    ? '<div id="ff-wx-capsule" aria-label="微信胶囊按钮安全区">••• | ◉</div>'
    : '';

  return `<!doctype html>
<html lang="zh-CN" data-ff-terminal="${escAttr(opts.terminalFormFactor)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${safeName} · 虚拟真机</title>
  ${twinScript}
  <style>
    :root { --p: ${m.primaryColor}; --bg: ${m.bgColor}; --sf: ${m.surfaceColor}; --tx: ${m.textColor}; --mu: ${m.mutedColor}; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", sans-serif; font-size: 14px; line-height: 1.48; background: var(--bg); color: var(--tx); min-height: 100dvh; display: flex; flex-direction: column; max-width: 393px; margin-inline: auto; padding-bottom: 84px; }
    .vd-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; min-height: 48px; padding: 48px ${padRight} 10px 16px; background: color-mix(in srgb, var(--sf) 92%, transparent); backdrop-filter: blur(12px); border-bottom: 1px solid rgba(148,163,184,0.18); }
    .vd-title { font-size: 17px; font-weight: 700; margin: 0; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #ff-wx-capsule { position: fixed; top: 48px; right: 12px; width: 87px; height: 32px; border-radius: 999px; background: rgba(15,23,42,0.58); border: 1px solid rgba(255,255,255,0.22); color: #fff; font-size: 11px; letter-spacing: 2px; display: flex; align-items: center; justify-content: center; z-index: 30; pointer-events: none; }
    main { flex: 1; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
    .vd-err { display: none; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px; border-radius: 12px; background: rgba(153,27,27,0.92); color: #fee2e2; font-size: 12px; }
    .vd-err.show { display: flex; }
    .vd-row { display: flex; gap: 8px; align-items: center; }
    .vd-input { flex: 1; min-width: 0; min-height: 44px; padding: 0 12px; border-radius: 12px; border: 1px solid rgba(148,163,184,0.24); background: var(--sf); color: var(--tx); font-size: 14px; outline: none; }
    .vd-input:focus { border-color: var(--p); }
    .vd-btn { min-height: 44px; padding: 0 16px; border-radius: 12px; border: 0; background: var(--p); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: transform 120ms ease, opacity 120ms ease; }
    .vd-btn:active { transform: scale(0.97); }
    .vd-btn:disabled { opacity: 0.55; }
    .vd-retry { min-height: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.28); background: transparent; color: #fff; font-size: 12px; font-weight: 600; cursor: pointer; }
    .vd-list { display: flex; flex-direction: column; gap: 8px; }
    .vd-card { padding: 12px 14px; border-radius: 14px; background: var(--sf); border: 1px solid rgba(148,163,184,0.16); display: flex; flex-direction: column; gap: 4px; }
    .vd-card-t { font-size: 14.5px; font-weight: 600; }
    .vd-card-m { font-size: 12px; color: var(--mu); }
    .vd-empty { padding: 28px 16px; text-align: center; color: var(--mu); font-size: 13px; border-radius: 14px; border: 1px dashed rgba(148,163,184,0.26); }
    .vd-tabbar { position: fixed; left: 0; right: 0; bottom: 0; max-width: 393px; margin-inline: auto; display: flex; justify-content: space-around; align-items: center; padding: 8px 8px calc(12px + env(safe-area-inset-bottom, 0px)); background: color-mix(in srgb, var(--sf) 95%, transparent); backdrop-filter: blur(12px); border-top: 1px solid rgba(148,163,184,0.18); z-index: 25; }
    .vd-tab { min-height: 44px; flex: 1; border: 0; background: transparent; color: var(--mu); font-size: 12px; font-weight: 600; border-radius: 10px; cursor: pointer; }
    .vd-tab.active { color: var(--p); }
    ${m.wxssCss ? `/* compiled wxss */\n${m.wxssCss}` : ''}
  </style>
</head>
<body>
  <header class="vd-header"><h1 class="vd-title">${safeName}</h1></header>
  ${capsuleHtml}
  <main>
    <div id="error-banner" data-testid="error-banner" role="alert" class="vd-err">
      <span id="error-text">网络连接中断</span>
      <button id="retry-btn" data-testid="retry-btn" type="button" class="vd-retry">重试</button>
    </div>
    <form id="create-form" class="vd-row">
      <input id="record-input" data-testid="record-input" type="text" maxlength="120" placeholder="${safePlaceholder}" aria-label="${safePlaceholder}" class="vd-input" />
      <button id="submit-btn" data-testid="submit-btn" type="submit" class="vd-btn">${safeBtn}</button>
    </form>
    <div id="record-list" data-testid="record-list" class="vd-list"></div>
  </main>
  <nav id="vd-tabbar" class="vd-tabbar" aria-label="底部导航"></nav>
  <script>
  (function(){
    var ROUTE = ${routeJson}, IS_MP = ${isMpJson}, TABS = ${tabsJson};
    var listEl = document.getElementById('record-list');
    var inputEl = document.getElementById('record-input');
    var btnEl = document.getElementById('submit-btn');
    var errEl = document.getElementById('error-banner');
    var errTxt = document.getElementById('error-text');
    var retryEl = document.getElementById('retry-btn');
    var tabEl = document.getElementById('vd-tabbar');
    var items = [], submitting = false;

    TABS.forEach(function(lbl, idx){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'vd-tab' + (idx === 0 ? ' active' : '');
      b.textContent = lbl;
      b.addEventListener('click', function(){
        Array.prototype.forEach.call(tabEl.querySelectorAll('.vd-tab'), function(n){ n.classList.remove('active'); });
        b.classList.add('active');
        if (IS_MP && window.wx && window.wx.switchTab) window.wx.switchTab({ url: '/pages/tab-' + idx + '/index' });
      });
      tabEl.appendChild(b);
    });

    function showErr(msg){ errTxt.textContent = msg; errEl.classList.add('show'); }
    function clearErr(){ errEl.classList.remove('show'); }
    function render(){
      while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
      if (!items.length) {
        var em = document.createElement('div'); em.className = 'vd-empty'; em.textContent = '暂无数据，上方输入后提交即可体验真实交互';
        listEl.appendChild(em); return;
      }
      items.forEach(function(it){
        var c = document.createElement('div'); c.className = 'vd-card';
        var t = document.createElement('div'); t.className = 'vd-card-t'; t.textContent = String(it.title || it.name || it.id || '记录');
        var md = document.createElement('div'); md.className = 'vd-card-m'; md.textContent = String(it.status || 'synced');
        c.appendChild(t); c.appendChild(md); listEl.appendChild(c);
      });
    }
    function doReq(method, body, cb){
      if (IS_MP && window.wx && window.wx.request) {
        window.wx.request({ url: ROUTE, method: method, data: body, success: function(r){ if (r.statusCode >= 400) cb(new Error('HTTP ' + r.statusCode)); else cb(null, r.data); }, fail: function(e){ cb(new Error(e && e.errMsg || '网络异常')); } });
        return;
      }
      var init = { method: method, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000) };
      if (body !== undefined) init.body = JSON.stringify(body);
      fetch(ROUTE, init).then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function(d){ cb(null, d); }, function(e){ cb(e); });
    }
    function load(){
      doReq('GET', undefined, function(err, data){
        if (err) { showErr('弱网或离线：' + (err.message || '连接中断')); return; }
        clearErr();
        items = Array.isArray(data) ? data : (data && (data.records || data.items || data.jobs) || []);
        render();
      });
    }
    document.getElementById('create-form').addEventListener('submit', function(ev){
      ev.preventDefault();
      var title = (inputEl.value || '').trim();
      if (!title || submitting) return;
      submitting = true; btnEl.disabled = true;
      doReq('POST', { title: title }, function(err, data){
        submitting = false; btnEl.disabled = false;
        if (err) { showErr('提交失败（已开启防连点）：' + (err.message || '网络异常')); return; }
        clearErr(); inputEl.value = '';
        var rec = (data && (data.record || data.item)) || { title: title, status: 'synced' };
        items.unshift(rec); render();
        if (IS_MP && window.wx && window.wx.showToast) window.wx.showToast({ title: '创建成功' });
      });
    });
    retryEl.addEventListener('click', load);
    render(); load();
  })();
  </script>
</body>
</html>`;
}

export async function bootVirtualSurfaceFallbackServer(
  workspacePath: string,
  opts: { terminalFormFactor: TerminalFormFactor; projectName?: string; proxyApiBaseUrl?: string | null }
): Promise<BootedTargetApp> {
  const html = compileVirtualDeviceSurfaceHtml(workspacePath, { ...opts, injectTwinScript: true });
  const memoryRecords: { id: string; title: string; status: string }[] = [
    { id: 'vd-seed-1', title: `${opts.projectName ?? '示例项目'} · 虚拟真机示例记录`, status: 'ready' },
  ];
  const proxyOrigin = opts.proxyApiBaseUrl ? opts.proxyApiBaseUrl.replace(/\/$/, '') : null;

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    const pathname = new URL(rawUrl, 'http://127.0.0.1').pathname;
    if (pathname === '/api/health' && !proxyOrigin) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify({ ok: true, virtualDevice: true }));
      return;
    }
    if (pathname.startsWith('/api/')) {
      if (proxyOrigin) {
        try {
          const hopByHop = new Set(['host', 'connection', 'keep-alive', 'content-length', 'transfer-encoding', 'accept-encoding', 'upgrade']);
          const fwdHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) {
            const lk = k.toLowerCase();
            if (hopByHop.has(lk) || v === undefined) continue;
            fwdHeaders[lk] = Array.isArray(v) ? v.join(', ') : v;
          }
          const chunks: Buffer[] = [];
          for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
          const bodyBuf = Buffer.concat(chunks);
          const up = await fetch(`${proxyOrigin}${rawUrl}`, {
            method: req.method ?? 'GET',
            headers: fwdHeaders,
            body: req.method === 'GET' || req.method === 'HEAD' || bodyBuf.length === 0 ? undefined : bodyBuf,
            signal: AbortSignal.timeout(8000),
          });
          const outHeaders: Record<string, string> = { 'x-content-type-options': 'nosniff' };
          for (const hk of ['content-type', 'etag', 'cache-control', 'x-request-id', 'retry-after', 'location']) {
            const hv = up.headers.get(hk);
            if (hv !== null) outHeaders[hk] = hv;
          }
          if (up.status === 204 || up.status === 304 || req.method === 'HEAD') {
            res.writeHead(up.status, outHeaders);
            res.end();
            return;
          }
          const buf = Buffer.from(await up.arrayBuffer());
          res.writeHead(up.status, outHeaders);
          res.end(buf);
          return;
        } catch (err) {
          res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'proxy failed' }));
          return;
        }
      }
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
        let title = '新记录';
        try { title = String((JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { title?: string }).title ?? '').trim() || '新记录'; } catch { /* ignore */ }
        const rec = { id: `vd-${Date.now()}`, title, status: 'synced' };
        memoryRecords.unshift(rec);
        res.writeHead(201, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' });
        res.end(JSON.stringify({ record: rec }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify({ records: memoryRecords, items: memoryRecords }));
      return;
    }
    const buf = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self' 'unsafe-inline' data: blob:; script-src 'self' 'unsafe-inline' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self';",
      'content-length': String(buf.length),
    });
    res.end(buf);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    healthPath: '/api/health',
    collectionPath: '/api/records',
    isCustomCommand: false,
    createPayload: (t) => ({ title: t }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
