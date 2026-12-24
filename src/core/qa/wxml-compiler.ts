import fs from 'node:fs';
import path from 'node:path';
import { buildVirtualDeviceTwinInitScript } from './virtual-hardware-bus.js';

export interface SurfacePalette {
  primaryColor: string;
  bgColor: string;
  surfaceColor: string;
  textColor: string;
  mutedColor: string;
}

export interface WxmlAstNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<WxmlAstNode | { text: string }>;
}

interface CompiledWxmlPage {
  route: string;
  wxml: WxmlAstNode[];
  wxss: string;
  initialData: Record<string, unknown>;
  handlers: Record<string, { setData?: Record<string, string>; toggleKey?: string; incKey?: string; pushList?: { listKey: string; inputKey: string } }>;
}

const VOID_TAGS = new Set(['input', 'image', 'br', 'hr', 'meta', 'link', 'img']);
const readSafe = (p: string, max = 32_000) => {
  try { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').slice(0, max) : ''; } catch { return ''; }
};

export function hasNativeWxmlPages(workspacePath: string): boolean {
  for (const base of ['pages', 'src/pages']) {
    const dir = path.join(workspacePath, base);
    if (!fs.existsSync(dir)) continue;
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const abs = path.join(cur, e.name);
        if (e.isDirectory()) stack.push(abs);
        else if (e.isFile() && e.name.toLowerCase().endsWith('.wxml')) return true;
      }
    }
  }
  return false;
}

function parseTagAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
  for (const m of raw.matchAll(re)) {
    const k = m[1]!;
    attrs[k] = m[2] ?? m[3] ?? m[4] ?? 'true';
  }
  return attrs;
}

export function parseWxmlNodes(source: string): WxmlAstNode[] {
  const clean = source.replace(/<!--[\s\S]*?-->/g, '');
  const root: WxmlAstNode = { tag: '__root__', attrs: {}, children: [] };
  const stack: WxmlAstNode[] = [root];
  const tokenRe = /<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^"'<>]+|\s*"[^"]*"|\s*'[^']*')*?)\s*(\/?)>|([^<]+)/g;
  for (const m of clean.matchAll(tokenRe)) {
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tag === closeTag) { stack.length = i; break; }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const node: WxmlAstNode = { tag, attrs: parseTagAttrs(m[3] ?? ''), children: [] };
      stack[stack.length - 1]!.children.push(node);
      if (!m[4] && !VOID_TAGS.has(tag)) stack.push(node);
    } else if (m[5]) {
      const t = m[5].replace(/\s+/g, ' ');
      if (t.trim()) stack[stack.length - 1]!.children.push({ text: t });
    }
  }
  return root.children.filter((c): c is WxmlAstNode => 'tag' in c);
}

function parseLooseObjectLiteral(raw: string): Record<string, unknown> {
  const jsonish = raw
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
    .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_m, s: string) => JSON.stringify(s.replace(/\\'/g, "'")))
    .replace(/,\s*([}\]])/g, '$1');
  try {
    const val = JSON.parse(jsonish);
    return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
  } catch { return {}; }
}

function extractBalancedBlock(src: string, openIdx: number, openCh = '{', closeCh = '}'): string {
  let depth = 0, quote: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]!;
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === openCh) depth++;
    else if (ch === closeCh && --depth === 0) return src.slice(openIdx, i + 1);
  }
  return '';
}

function extractPageMeta(jsSource: string): { initialData: Record<string, unknown>; handlers: CompiledWxmlPage['handlers'] } {
  const dataHit = jsSource.match(/\bdata\s*:\s*\{/);
  const initialData = dataHit?.index !== undefined ? parseLooseObjectLiteral(extractBalancedBlock(jsSource, dataHit.index + dataHit[0].length - 1)) : {};
  const handlers: CompiledWxmlPage['handlers'] = {};
  const fnRe = /\b([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)?\s*\)\s*\{/g;
  for (const m of jsSource.matchAll(fnRe)) {
    const name = m[1]!;
    if (/^(?:if|for|while|switch|catch|function|onLoad|onShow|onReady|onHide|onUnload)$/.test(name)) continue;
    const body = extractBalancedBlock(jsSource, (m.index ?? 0) + m[0].length - 1);
    if (!body) continue;
    const spec: CompiledWxmlPage['handlers'][string] = {};
    const sd = body.match(/this\.setData\s*\(\s*\{/);
    if (sd?.index !== undefined) {
      const objRaw = extractBalancedBlock(body, sd.index + sd[0].length - 1);
      const kv: Record<string, string> = {};
      for (const km of objRaw.matchAll(/([A-Za-z_$][\w$.]*)\s*:\s*([^,\n}]+)/g)) {
        const key = km[1]!, val = km[2]!.trim();
        const inc = val.match(/^this\.data\.([A-Za-z_$][\w$]*)\s*\+\s*1$/);
        const tog = val.match(/^!this\.data\.([A-Za-z_$][\w$]*)$/);
        if (inc?.[1]) spec.incKey = inc[1];
        else if (tog?.[1]) spec.toggleKey = tog[1];
        else kv[key] = val;
      }
      if (Object.keys(kv).length) spec.setData = kv;
    }
    const pushM = body.match(/this\.data\.([A-Za-z_$][\w$]*)\.(?:push|unshift|concat)\(/);
    if (pushM?.[1]) {
      const strKey = Object.keys(initialData).find((k) => typeof initialData[k] === 'string' && /input|draft|text|title|query/i.test(k)) ?? 'input';
      spec.pushList = { listKey: pushM[1], inputKey: strKey };
    }
    if (Object.keys(spec).length) handlers[name] = spec;
  }
  return { initialData, handlers };
}

function discoverWxmlPages(ws: string): { routes: string[]; tabs: { text: string; pagePath: string }[] } {
  const tabs: { text: string; pagePath: string }[] = [];
  const routes: string[] = [];
  for (const cfgRel of ['app.json', 'src/pages.json']) {
    const raw = readSafe(path.join(ws, cfgRel));
    if (!raw) continue;
    try {
      const cfg = JSON.parse(raw) as { pages?: Array<string | { path?: string }>; tabBar?: { list?: { text?: string; pagePath?: string }[] } };
      for (const p of cfg.pages ?? []) {
        const r = typeof p === 'string' ? p : p.path;
        if (r) routes.push(r.replace(/^\/+/, ''));
      }
      for (const t of (cfg.tabBar?.list ?? []).slice(0, 5)) {
        if (t.pagePath) tabs.push({ text: t.text ?? t.pagePath.split('/').at(-1) ?? '页', pagePath: t.pagePath.replace(/^\/+/, '') });
      }
    } catch { /* ignore */ }
  }
  if (!routes.length) {
    for (const rootRel of ['pages', 'src/pages']) {
      const dir = path.join(ws, rootRel);
      if (!fs.existsSync(dir)) continue;
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const abs = path.join(d, e.name);
          if (e.isDirectory()) walk(abs);
          else if (e.isFile() && e.name.endsWith('.wxml')) routes.push(path.relative(ws, abs).replace(/\\/g, '/').replace(/\.wxml$/i, ''));
        }
      };
      walk(dir);
    }
  }
  return { routes: [...new Set(routes)], tabs };
}

const convertRpx = (css: string) => css.replace(/(\d+(?:\.\d+)?)rpx/gi, 'calc($1 * min(100vw, 390px) / 750)').replace(/<\/style/gi, '<\\/style');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function compileWxmlWorkspaceToHtml(
  workspacePath: string,
  opts: { projectName?: string; apiCollectionRoute: string; tokens: SurfacePalette; injectTwinScript?: boolean }
): string {
  const { routes, tabs } = discoverWxmlPages(workspacePath);
  const globalWxss = convertRpx(readSafe(path.join(workspacePath, 'app.wxss')) || readSafe(path.join(workspacePath, 'src/app.wxss')));
  const pages: CompiledWxmlPage[] = [];
  for (const route of routes.slice(0, 12)) {
    const base = [path.join(workspacePath, route), path.join(workspacePath, 'src', route)].find((p) => fs.existsSync(`${p}.wxml`)) ?? path.join(workspacePath, route);
    const wxmlRaw = readSafe(`${base}.wxml`);
    if (!wxmlRaw) continue;
    const jsRaw = readSafe(`${base}.ts`) || readSafe(`${base}.js`);
    const meta = extractPageMeta(jsRaw);
    pages.push({ route, wxml: parseWxmlNodes(wxmlRaw), wxss: convertRpx(readSafe(`${base}.wxss`)), initialData: meta.initialData, handlers: meta.handlers });
  }
  const twinScript = opts.injectTwinScript === false ? '' : `<script id="ff-virtual-device-twin">${buildVirtualDeviceTwinInitScript({ terminalFormFactor: 'miniprogram' })}</script>`;
  const pagesJson = JSON.stringify(pages).replace(/</g, '\\u003c');
  const tabsJson = JSON.stringify(tabs).replace(/</g, '\\u003c');
  const title = escAttr(opts.projectName?.trim() || path.basename(workspacePath));
  const { primaryColor, bgColor, surfaceColor, textColor, mutedColor } = opts.tokens;

  return `<!doctype html>
<html lang="zh-CN" data-ff-terminal="miniprogram" data-ff-compiler="wxml-dual-thread">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${title} · WXML 双线程虚拟真机</title>
  ${twinScript}
  <style>
    :root { --p: ${primaryColor}; --bg: ${bgColor}; --sf: ${surfaceColor}; --tx: ${textColor}; --mu: ${mutedColor}; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; font-size: 14px; line-height: 1.48; background: var(--bg); color: var(--tx); min-height: 100dvh; max-width: 393px; margin-inline: auto; padding-bottom: 80px; }
    .wx-nav { position: sticky; top: 0; z-index: 20; padding: 48px 104px 10px 16px; background: color-mix(in srgb, var(--sf) 92%, transparent); backdrop-filter: blur(12px); border-bottom: 1px solid rgba(148,163,184,0.18); font-size: 17px; font-weight: 700; }
    #ff-wx-capsule { position: fixed; top: 48px; right: 12px; width: 87px; height: 32px; border-radius: 999px; background: rgba(15,23,42,0.58); border: 1px solid rgba(255,255,255,0.22); color: #fff; font-size: 11px; letter-spacing: 2px; display: flex; align-items: center; justify-content: center; z-index: 30; pointer-events: none; }
    wx-view, wx-scroll-view, wx-swiper-item { display: block; }
    wx-text { display: inline; }
    wx-button { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 16px; border-radius: 10px; border: 0; background: var(--p); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
    wx-input, wx-textarea { display: block; width: 100%; min-height: 44px; padding: 8px 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,0.24); background: var(--sf); color: var(--tx); font-size: 14px; }
    #wx-root { padding: 12px 14px; }
    .wx-tabbar { position: fixed; left: 0; right: 0; bottom: 0; max-width: 393px; margin-inline: auto; display: flex; background: color-mix(in srgb, var(--sf) 95%, transparent); border-top: 1px solid rgba(148,163,184,0.18); padding: 6px 8px calc(12px + env(safe-area-inset-bottom, 0px)); z-index: 25; }
    .wx-tab { flex: 1; min-height: 44px; border: 0; background: transparent; color: var(--mu); font-size: 12px; font-weight: 600; cursor: pointer; }
    .wx-tab.active { color: var(--p); }
    ${globalWxss}
    ${pages.map((p) => p.wxss).filter(Boolean).join('\n')}
  </style>
</head>
<body>
  <header class="wx-nav"><h1 style="margin:0;font-size:17px">${title}</h1></header>
  <div id="ff-wx-capsule" aria-label="微信胶囊按钮安全区">••• | ◉</div>
  <main id="wx-root"></main>
  <nav id="wx-tabbar" class="wx-tabbar" aria-label="底部导航" style="display:none"></nav>
  <script>
  (function(){
    var PAGES = ${pagesJson}, TABS = ${tabsJson};
    var byRoute = Object.create(null); PAGES.forEach(function(p){ byRoute[p.route] = p; });
    var curRoute = (PAGES[0] && PAGES[0].route) || 'pages/index/index';
    var stateByRoute = Object.create(null);
    var root = document.getElementById('wx-root');
    var tabEl = document.getElementById('wx-tabbar');

    // Safe expression evaluator (zero dynamic code evaluation)
    function lookup(scope, pathStr){
      var parts = String(pathStr || '').trim().split(/\\.|\\[|\\]/).filter(Boolean);
      var cur = scope;
      for (var i = 0; i < parts.length; i++) {
        if (cur == null) return undefined;
        cur = cur[parts[i]];
      }
      return cur;
    }
    function evalExpr(expr, scope){
      expr = String(expr || '').trim();
      if (!expr) return '';
      if (expr === 'true') return true;
      if (expr === 'false') return false;
      if (expr === 'null') return null;
      if (/^-?\\d+(?:\\.\\d+)?$/.test(expr)) return Number(expr);
      if ((expr[0] === "'" && expr[expr.length - 1] === "'") || (expr[0] === '"' && expr[expr.length - 1] === '"')) return expr.slice(1, -1);
      var qIdx = expr.indexOf('?');
      if (qIdx > 0) {
        var cIdx = expr.indexOf(':', qIdx + 1);
        if (cIdx > qIdx) return evalExpr(expr.slice(0, qIdx), scope) ? evalExpr(expr.slice(qIdx + 1, cIdx), scope) : evalExpr(expr.slice(cIdx + 1), scope);
      }
      if (expr.indexOf('||') >= 0) { var op = expr.split('||'); for (var a = 0; a < op.length; a++) { var va = evalExpr(op[a], scope); if (va) return va; } return false; }
      if (expr.indexOf('&&') >= 0) { var ap = expr.split('&&'); var vr; for (var b = 0; b < ap.length; b++) { vr = evalExpr(ap[b], scope); if (!vr) return vr; } return vr; }
      var cmp = expr.match(/^(.+?)(===|!==|==|!=|>=|<=|>|<)(.+)$/);
      if (cmp) {
        var l = evalExpr(cmp[1], scope), r = evalExpr(cmp[3], scope), o = cmp[2];
        return o === '===' ? l === r : o === '!==' ? l !== r : o === '==' ? l == r : o === '!=' ? l != r : o === '>=' ? l >= r : o === '<=' ? l <= r : o === '>' ? l > r : l < r;
      }
      if (expr[0] === '!') return !evalExpr(expr.slice(1), scope);
      var addM = expr.match(/^(.+?)\\s*([+-])\\s*(.+)$/);
      if (addM && !/^[+-]/.test(expr)) { var lv = evalExpr(addM[1], scope), rv = evalExpr(addM[3], scope); return addM[2] === '+' ? (typeof lv === 'string' || typeof rv === 'string' ? String(lv ?? '') + String(rv ?? '') : Number(lv) + Number(rv)) : Number(lv) - Number(rv); }
      return lookup(scope, expr);
    }
    function interp(str, scope){
      return String(str || '').replace(/\\{\\{([\\s\\S]*?)\\}\\}/g, function(_m, e){ var v = evalExpr(e, scope); return v == null ? '' : String(v); });
    }

    // Dual-thread Logic Worker (Blob WebWorker w/ MessageChannel fallback)
    var logicPost = null;
    function onPatchFromLogic(msg){
      if (!msg || !msg.route) return;
      var twin = window.__ffDeviceTwin;
      if (msg.violation && twin) {
        twin.quotaViolations.push(msg.violation);
        if (window.__ffInspectorEmit) window.__ffInspectorEmit('console', { level: 'trap', text: msg.violation });
        return;
      }
      var s = stateByRoute[msg.route] || Object.assign({}, (byRoute[msg.route] || {}).initialData || {});
      Object.assign(s, msg.patch || {});
      stateByRoute[msg.route] = s;
      if (twin && msg.bytes) {
        twin.setDataMaxBytes = Math.max(twin.setDataMaxBytes || 0, msg.bytes);
        if (window.__ffInspectorEmit) window.__ffInspectorEmit('storage', { pageStack: twin.pageStack, setDataMaxBytes: twin.setDataMaxBytes });
      }
      if (msg.route === curRoute) render();
    }
    try {
      var wSrc = "self.onmessage=function(e){var d=e.data||{};try{var raw=JSON.stringify(d.patch||{});if(/\\\"__ff_fn__\\\"/.test(raw)){self.postMessage({route:d.route,violation:'setData non-serializable function value dropped'});return;}if(raw.length>262144){self.postMessage({route:d.route,violation:'setData exceeded 256KB dual-thread limit ('+raw.length+' bytes)'});return;}self.postMessage({route:d.route,patch:JSON.parse(raw),bytes:raw.length});}catch(err){self.postMessage({route:d.route,violation:String(err)});}};";
      var worker = new Worker(URL.createObjectURL(new Blob([wSrc], { type: 'text/javascript' })));
      worker.onmessage = function(ev){ onPatchFromLogic(ev.data); };
      logicPost = function(route, patch){
        var hasFn = Object.keys(patch || {}).some(function(k){ return typeof patch[k] === 'function'; });
        if (hasFn) { worker.postMessage({ route: route, patch: { __ff_fn__: true } }); return; }
        worker.postMessage({ route: route, patch: patch });
      };
    } catch (_e) {
      logicPost = function(route, patch){
        var hasFn = Object.keys(patch || {}).some(function(k){ return typeof patch[k] === 'function'; });
        if (hasFn) { onPatchFromLogic({ route: route, violation: 'setData non-serializable function value dropped' }); return; }
        var raw = JSON.stringify(patch || {});
        if (raw.length > 262144) { onPatchFromLogic({ route: route, violation: 'setData exceeded 256KB dual-thread limit (' + raw.length + ' bytes)' }); return; }
        Promise.resolve().then(function(){ onPatchFromLogic({ route: route, patch: JSON.parse(raw), bytes: raw.length }); });
      };
    }
    window.__ffSetData = function(patch, route){ logicPost(route || curRoute, patch); };

    function invokeHandler(page, name, ds, evVal){
      var spec = page.handlers && page.handlers[name];
      var s = stateByRoute[page.route] || {};
      var patch = {};
      if (spec) {
        if (spec.incKey) patch[spec.incKey] = Number(s[spec.incKey] || 0) + 1;
        if (spec.toggleKey) patch[spec.toggleKey] = !s[spec.toggleKey];
        if (spec.setData) Object.keys(spec.setData).forEach(function(k){
          var raw = spec.setData[k];
          patch[k] = raw === 'e.detail.value' ? evVal : evalExpr(raw, Object.assign({}, s, ds));
        });
        if (spec.pushList) {
          var v = String(s[spec.pushList.inputKey] || '').trim();
          if (v) { var list = Array.isArray(s[spec.pushList.listKey]) ? s[spec.pushList.listKey].slice() : []; list.unshift({ id: Date.now(), title: v, name: v }); patch[spec.pushList.listKey] = list; patch[spec.pushList.inputKey] = ''; }
        }
      } else if (evVal !== undefined) {
        patch[name] = evVal;
      }
      if (Object.keys(patch).length) window.__ffSetData(patch, page.route);
    }

    function renderNode(node, scope, page, parent){
      if ('text' in node) { parent.appendChild(document.createTextNode(interp(node.text, scope))); return; }
      var a = node.attrs || {};
      if ('wx:for' in a) {
        var arr = evalExpr(a['wx:for'].replace(/^\\{\\{|\\}\\}$/g, ''), scope);
        if (!Array.isArray(arr)) return;
        var itemKey = a['wx:for-item'] || 'item', idxKey = a['wx:for-index'] || 'index';
        arr.forEach(function(it, idx){
          var nextScope = Object.assign({}, scope); nextScope[itemKey] = it; nextScope[idxKey] = idx;
          var cloneAttrs = Object.assign({}, a); delete cloneAttrs['wx:for'];
          renderNode({ tag: node.tag, attrs: cloneAttrs, children: node.children }, nextScope, page, parent);
        });
        return;
      }
      if ('wx:if' in a && !evalExpr(a['wx:if'].replace(/^\\{\\{|\\}\\}$/g, ''), scope)) return;
      if (node.tag === 'block') { node.children.forEach(function(ch){ renderNode(ch, scope, page, parent); }); return; }
      var elTag = node.tag === 'button' ? 'wx-button' : node.tag === 'input' ? 'input' : node.tag === 'textarea' ? 'textarea' : node.tag === 'image' ? 'img' : ('wx-' + node.tag);
      var el = document.createElement(elTag);
      var ds = {};
      Object.keys(a).forEach(function(k){
        var v = interp(a[k], scope);
        if (k === 'class') el.className = v;
        else if (k === 'style') el.setAttribute('style', v);
        else if (k === 'id' || k === 'placeholder' || k === 'src' || k === 'value') el.setAttribute(k, v);
        else if (k === 'data-testid') el.setAttribute('data-testid', v);
        else if (k.indexOf('data-') === 0) ds[k.slice(5)] = v;
        else if (k === 'bindtap' || k === 'bind:tap' || k === 'catchtap') el.addEventListener('click', function(ev){ if (k === 'catchtap') ev.stopPropagation(); invokeHandler(page, v, ds); });
        else if (k === 'bindinput' || k === 'bind:input') el.addEventListener('input', function(ev){ invokeHandler(page, v, ds, ev.target.value); });
      });
      if (elTag === 'wx-button') el.setAttribute('role', 'button');
      node.children.forEach(function(ch){ renderNode(ch, scope, page, el); });
      parent.appendChild(el);
    }

    function render(){
      var page = byRoute[curRoute];
      while (root.firstChild) root.removeChild(root.firstChild);
      if (!page) return;
      var scope = stateByRoute[curRoute] || Object.assign({}, page.initialData || {});
      stateByRoute[curRoute] = scope;
      page.wxml.forEach(function(n){ renderNode(n, scope, page, root); });
    }

    if (TABS.length >= 2) {
      tabEl.style.display = 'flex';
      TABS.forEach(function(t, idx){
        var b = document.createElement('button'); b.type = 'button'; b.className = 'wx-tab' + (idx === 0 ? ' active' : ''); b.textContent = t.text;
        b.addEventListener('click', function(){
          curRoute = t.pagePath;
          Array.prototype.forEach.call(tabEl.querySelectorAll('.wx-tab'), function(n){ n.classList.remove('active'); });
          b.classList.add('active');
          if (window.wx && window.wx.switchTab) window.wx.switchTab({ url: '/' + curRoute });
          render();
        });
        tabEl.appendChild(b);
      });
    }
    window.addEventListener('ff:wx-route', function(e){
      var u = String((e.detail && e.detail.url) || '').replace(/^\\/+/, '').split('?')[0];
      if (u && byRoute[u]) { curRoute = u; render(); }
    });
    render();
  })();
  </script>
</body>
</html>`;
}
