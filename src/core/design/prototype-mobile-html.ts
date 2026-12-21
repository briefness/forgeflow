import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import { getTerminalTypographySpec } from '../profiles/terminal-typography.js';
import {
  buildDomainSampleRecords,
  computeConcentricInnerRadius,
  computeContrastRatio,
  escapeHtml,
  hexToRgb,
  relativeLuminance,
  type DesignDirectionCandidate,
  type DesignSpec,
} from './catalog.js';

export function buildMobileInteractivePrototypeHtml(params: {
  projectName: string;
  requirement: string;
  spec: DesignSpec;
  formFactor: TerminalFormFactor;
  directionOverride?: DesignDirectionCandidate | null;
}): string {
  const { projectName, requirement, spec, formFactor, directionOverride } = params;
  const activeDir = directionOverride ?? spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;
  const tokens = directionOverride?.tokens ?? spec.tokens ?? activeDir?.tokens;
  const isMiniProgram = formFactor === 'miniprogram';
  const typeSpec = getTerminalTypographySpec(formFactor);
  const appTitlePx = isMiniProgram ? '17px' : '19px';

  const safeHex = (v: string | undefined, fb: string) => (v && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fb);
  const safeCssColor = (v: string | undefined, fb: string) => (v && /^(?:#[0-9a-fA-F]{3,8}|rgba?\([^;{}<>]+\)|hsla?\([^;{}<>]+\)|color-mix\([^;{}<>]+\))$/.test(v.trim()) ? v.trim() : fb);
  const primary = safeHex(tokens?.primaryColor, isMiniProgram ? '#07c160' : '#2563eb');
  const onPrimary = safeHex(tokens?.onPrimaryColor, computeContrastRatio('#ffffff', primary) >= 4.5 ? '#ffffff' : '#0f172a');
  const accent = safeHex(tokens?.accentColor, '#0d9488');
  const bg = safeHex(tokens?.backgroundColor, '#0f1115');
  const isDark = hexToRgb(bg) ? relativeLuminance(bg) < 0.3 : true;
  const surface = safeCssColor(tokens?.surfaceColor, isDark ? '#181b22' : '#ffffff');
  const border = safeCssColor(tokens?.borderColor, isDark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.1)');
  const text = safeHex(tokens?.textColor, isDark ? '#f4f6fb' : '#111827');
  const muted = safeHex(tokens?.mutedTextColor, isDark ? '#9aa4b5' : '#64748b');
  const radius = tokens?.borderRadius && /^\d{1,2}px$/.test(tokens.borderRadius) ? tokens.borderRadius : '16px';
  const innerRadius = tokens?.innerBorderRadius && /^\d{1,2}px$/.test(tokens.innerBorderRadius) ? tokens.innerBorderRadius : computeConcentricInnerRadius(radius);

  const safeName = escapeHtml(projectName);
  const shortDesc = escapeHtml(requirement.replace(/\s+/g, ' ').trim().slice(0, 58) || `${projectName} 移动端核心交互演示`);
  const records = buildDomainSampleRecords(`${projectName}\n${requirement}`);
  const recordsJson = JSON.stringify(records.map((r, i) => ({
    ...r,
    status: i === 0 ? '活跃' : i === 1 ? '待确认' : '已完成',
  }))).replace(/</g, '\\u003c');
  const tabs = isMiniProgram ? ['首页', '动态', '新建', '我的'] : ['概览', '列表', '新建', '我的'];
  const tabsJson = JSON.stringify(tabs).replace(/</g, '\\u003c');
  const navPadRight = isMiniProgram ? '104px' : '16px';
  const capsuleHtml = isMiniProgram
    ? '<div class="mp-capsule" aria-label="微信胶囊按钮区">••• | ◉</div>'
    : '';

  return `<!doctype html>
<html lang="zh-CN" data-ff-terminal="${escapeHtml(formFactor)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${safeName} — ${isMiniProgram ? '小程序' : '移动端 App'} 交互原型</title>
  <style>
    :root {
      color-scheme: ${isDark ? 'dark' : 'light'};
      --p: ${primary}; --on-p: ${onPrimary}; --ac: ${accent};
      --bg: ${bg}; --sf: ${surface}; --bd: ${border};
      --tx: ${text}; --mu: ${muted}; --r: ${radius}; --ri: ${innerRadius};
      --ff-font-scale: 1;
      --ff-font-sans: ${typeSpec.fonts.sans};
      --ff-font-heading: ${typeSpec.fonts.heading};
      --ff-font-numeric: ${typeSpec.fonts.numeric};
      --ff-text-h1: ${typeSpec.scale.h1};
      --ff-text-h2: ${typeSpec.scale.h2};
      --ff-text-body: ${typeSpec.scale.body};
      --ff-text-input: ${typeSpec.scale.input};
    }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: .01ms !important; animation-duration: .01ms !important; } }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; background: ${isDark ? '#090a0d' : '#eceef2'}; font-family: var(--ff-font-sans); font-size: var(--ff-text-body); line-height: ${typeSpec.lineHeightBody}; color: var(--tx); -webkit-font-smoothing: antialiased; }
    .phone-shell { width: 100%; max-width: 393px; min-height: 100dvh; margin: 0 auto; background: var(--bg); position: relative; display: flex; flex-direction: column; padding-bottom: 84px; box-shadow: 0 24px 60px rgba(0,0,0,0.28); overflow-x: hidden; }
    .chip, .tab-btn, .btn-primary, .status-bar { -webkit-user-select: none; user-select: none; }
    .status-bar { height: 44px; padding: 0 18px; display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 700; letter-spacing: 0.01em; position: sticky; top: 0; z-index: 30; background: color-mix(in srgb, var(--bg) 92%, transparent); backdrop-filter: blur(12px); }
    .app-nav { position: sticky; top: 44px; z-index: 25; min-height: 44px; padding: 4px ${navPadRight} 10px 16px; display: flex; align-items: center; justify-content: space-between; background: color-mix(in srgb, var(--bg) 92%, transparent); backdrop-filter: blur(12px); border-bottom: 1px solid var(--bd); }
    .app-title { margin: 0; font-family: var(--ff-font-heading); font-size: ${appTitlePx}; font-weight: 700; letter-spacing: ${typeSpec.trackingHeading}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    ${isMiniProgram ? `.mp-capsule { position: fixed; top: 48px; right: max(12px, calc(50% - 196.5px + 12px)); width: 87px; height: 32px; border-radius: 999px; background: ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.08)'}; border: 1px solid var(--bd); display: flex; align-items: center; justify-content: center; font-size: 10px; letter-spacing: 2px; color: var(--tx); z-index: 40; pointer-events: none; }` : ''}
    .screen { flex: 1; padding: 12px 14px; display: none; flex-direction: column; gap: 12px; }
    .screen.active { display: flex; }
    .hero-card { background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r); padding: 14px; display: flex; flex-direction: column; gap: 8px; }
    .hero-kicker { font-size: 11px; font-weight: 700; color: var(--p); letter-spacing: 0.04em; }
    .hero-desc { margin: 0; font-size: 13px; color: var(--mu); line-height: 1.5; }
    .kpi-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .kpi { background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r); padding: 12px; }
    .kpi-l { font-size: 11px; color: var(--mu); }
    .kpi-v { font-family: var(--ff-font-numeric); font-size: 20px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .search { width: 100%; min-height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--bd); background: var(--sf); color: var(--tx); font-family: var(--ff-font-sans); font-size: 16px; outline: none; }
    .search:focus { border-color: var(--p); }
    .chips { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 2px; }
    .chip { min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--bd); background: transparent; color: var(--mu); font-size: 12px; font-weight: 600; white-space: nowrap; cursor: pointer; transition: transform 120ms ease, opacity 120ms ease; }
    .chip.active { background: var(--p); color: var(--on-p); border-color: var(--p); }
    .chip:active, .row-card:active, .btn-primary:active, .tab-btn:active { transform: scale(0.97); }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .row-card { width: 100%; text-align: left; background: var(--sf); border: 1px solid var(--bd); border-radius: var(--r); padding: 12px 14px; color: var(--tx); cursor: pointer; display: flex; flex-direction: column; gap: 6px; min-height: 44px; transition: transform 120ms ease; }
    .row-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .row-title { font-size: 14.5px; font-weight: 600; }
    .row-tag { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--p) 16%, transparent); color: var(--p); font-weight: 600; white-space: nowrap; }
    .row-meta { font-size: 12px; color: var(--mu); }
    .btn-primary { min-height: 44px; width: 100%; border: 0; border-radius: 12px; background: var(--p); color: var(--on-p); font-size: 14.5px; font-weight: 700; cursor: pointer; transition: transform 120ms ease, opacity 120ms ease; }
    .field-label { font-size: 12px; font-weight: 600; color: var(--mu); margin-bottom: 6px; display: block; }
    .tabbar { position: fixed; left: 0; right: 0; bottom: 0; max-width: 393px; margin: 0 auto; z-index: 35; background: color-mix(in srgb, var(--sf) 94%, transparent); backdrop-filter: blur(14px); border-top: 1px solid var(--bd); padding: 6px 8px calc(18px + env(safe-area-inset-bottom, 0px)); display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
    .tab-btn { min-height: 44px; border: 0; background: transparent; color: var(--mu); font-size: 12px; font-weight: 600; border-radius: 10px; cursor: pointer; transition: transform 120ms ease; }
    .tab-btn.active { color: var(--p); background: color-mix(in srgb, var(--p) 10%, transparent); }
    .home-ind { position: fixed; bottom: 6px; left: 50%; transform: translateX(-50%); width: 124px; height: 4px; border-radius: 999px; background: color-mix(in srgb, var(--tx) 26%, transparent); z-index: 40; pointer-events: none; }
    .sheet-mask { position: fixed; inset: 0; background: rgba(0,0,0,0.48); z-index: 50; display: none; align-items: flex-end; justify-content: center; }
    .sheet-mask.open { display: flex; }
    .sheet { width: 100%; max-width: 393px; background: var(--sf); border-radius: 20px 20px 0 0; border-top: 1px solid var(--bd); padding: 14px 16px 26px; display: flex; flex-direction: column; gap: 12px; transform: translateY(0); transition: transform 220ms cubic-bezier(0.22,1,0.36,1); }
    .sheet-grip { width: 38px; height: 4px; border-radius: 999px; background: var(--bd); margin: 0 auto 4px; }
    .sheet-title { margin: 0; font-size: 16px; font-weight: 700; }
    .sheet-desc { margin: 0; font-size: 13px; color: var(--mu); line-height: 1.55; }
  </style>
</head>
<body>
  <div class="phone-shell">
    <div class="status-bar"><span>09:41</span><span>5G · 92%</span></div>
    <header class="app-nav"><h1 class="app-title">${safeName}</h1></header>
    ${capsuleHtml}

    <section id="tab-0" class="screen active" aria-label="首页">
      <div class="hero-card">
        <span class="hero-kicker">${isMiniProgram ? 'WECHAT MINI-PROGRAM' : 'MOBILE APP'} · 390×844</span>
        <p class="hero-desc">${shortDesc}</p>
      </div>
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi-l">核心记录</div><div class="kpi-v" id="kpi-count">0</div></div>
        <div class="kpi"><div class="kpi-l">终端模式</div><div class="kpi-v" style="font-size:16px;padding-top:6px">${isMiniProgram ? '小程序原生' : '移动端 App'}</div></div>
      </div>
      <input id="search-input" type="search" class="search" placeholder="检索业务条目..." aria-label="检索业务条目" />
      <div class="chips" role="tablist" aria-label="分类筛选">
        <button type="button" class="chip active" data-filter="all">全部</button>
        <button type="button" class="chip" data-filter="活跃">活跃</button>
        <button type="button" class="chip" data-filter="待确认">待确认</button>
        <button type="button" class="chip" data-filter="已完成">已完成</button>
      </div>
      <div id="home-list" class="list"></div>
    </section>

    <section id="tab-1" class="screen" aria-label="动态列表">
      <div id="feed-list" class="list"></div>
    </section>

    <section id="tab-2" class="screen" aria-label="新建条目">
      <form id="create-form" class="hero-card">
        <label class="field-label" for="draft-title">条目标题</label>
        <input id="draft-title" class="search" maxlength="80" placeholder="输入新的移动端记录..." />
        <button type="submit" class="btn-primary">立即提交</button>
      </form>
    </section>

    <section id="tab-3" class="screen" aria-label="我的">
      <div class="hero-card">
        <div class="row-title">${safeName}</div>
        <p class="hero-desc">${isMiniProgram ? '已预留右上角 87×32px 微信胶囊安全区与底部 TabBar 手势避让。' : '已启用 Safe Area 安全区、>=44pt 触控热区与底部抽屉交互规范。'}</p>
      </div>
    </section>

    <nav id="tabbar" class="tabbar" aria-label="底部导航"></nav>
    <div class="home-ind" aria-hidden="true"></div>
  </div>

  <div id="sheet-mask" class="sheet-mask" role="dialog" aria-modal="true" aria-label="条目详情抽屉">
    <div class="sheet">
      <div class="sheet-grip" aria-hidden="true"></div>
      <h2 id="sheet-title" class="sheet-title">详情</h2>
      <p id="sheet-desc" class="sheet-desc"></p>
      <button id="sheet-close" type="button" class="btn-primary">关闭详情</button>
    </div>
  </div>

  <script>
  (function(){
    var TABS = ${tabsJson}, items = ${recordsJson}, activeTab = 0, filter = 'all';
    var tabbar = document.getElementById('tabbar');
    var homeList = document.getElementById('home-list');
    var feedList = document.getElementById('feed-list');
    var kpiCount = document.getElementById('kpi-count');
    var searchIn = document.getElementById('search-input');
    var mask = document.getElementById('sheet-mask');

    function openSheet(item){
      document.getElementById('sheet-title').textContent = item.title;
      document.getElementById('sheet-desc').textContent = (item.tag || '核心') + ' · ' + (item.meta || item.status || '已同步') + ' — 点击底部按钮返回列表视图。';
      mask.classList.add('open');
    }
    document.getElementById('sheet-close').addEventListener('click', function(){ mask.classList.remove('open'); });
    mask.addEventListener('click', function(e){ if (e.target === mask) mask.classList.remove('open'); });

    function makeCard(item){
      var b = document.createElement('button'); b.type = 'button'; b.className = 'row-card';
      var top = document.createElement('div'); top.className = 'row-top';
      var t = document.createElement('span'); t.className = 'row-title'; t.textContent = item.title;
      var tag = document.createElement('span'); tag.className = 'row-tag'; tag.textContent = item.tag || item.status || '记录';
      var m = document.createElement('div'); m.className = 'row-meta'; m.textContent = item.meta || item.status || '';
      top.appendChild(t); top.appendChild(tag); b.appendChild(top); b.appendChild(m);
      b.addEventListener('click', function(){ openSheet(item); });
      return b;
    }

    function render(){
      var q = (searchIn.value || '').trim().toLowerCase();
      var vis = items.filter(function(it){
        return (filter === 'all' || it.status === filter) && (!q || (it.title + ' ' + (it.meta || '')).toLowerCase().indexOf(q) !== -1);
      });
      kpiCount.textContent = String(items.length);
      while (homeList.firstChild) homeList.removeChild(homeList.firstChild);
      while (feedList.firstChild) feedList.removeChild(feedList.firstChild);
      vis.forEach(function(it){ homeList.appendChild(makeCard(it)); });
      items.forEach(function(it){ feedList.appendChild(makeCard(it)); });
    }

    TABS.forEach(function(lbl, idx){
      var b = document.createElement('button'); b.type = 'button'; b.className = 'tab-btn' + (idx === 0 ? ' active' : ''); b.textContent = lbl;
      b.addEventListener('click', function(){
        activeTab = idx;
        for (var i = 0; i < 4; i++) {
          var s = document.getElementById('tab-' + i);
          if (s) s.classList.toggle('active', i === activeTab);
        }
        Array.prototype.forEach.call(tabbar.querySelectorAll('.tab-btn'), function(el, j){ el.classList.toggle('active', j === activeTab); });
      });
      tabbar.appendChild(b);
    });

    Array.prototype.forEach.call(document.querySelectorAll('.chip'), function(ch){
      ch.addEventListener('click', function(){
        filter = ch.getAttribute('data-filter') || 'all';
        Array.prototype.forEach.call(document.querySelectorAll('.chip'), function(el){ el.classList.toggle('active', el === ch); });
        render();
      });
    });

    searchIn.addEventListener('input', render);
    document.getElementById('create-form').addEventListener('submit', function(e){
      e.preventDefault();
      var inp = document.getElementById('draft-title');
      var v = (inp.value || '').trim();
      if (!v) return;
      items.unshift({ title: v, tag: '新建', status: '活跃', meta: '刚刚添加 · 移动端实时状态' });
      inp.value = ''; render();
      tabbar.querySelectorAll('.tab-btn')[0].click();
    });
    render();
  })();
  </script>
</body>
</html>`;
}
