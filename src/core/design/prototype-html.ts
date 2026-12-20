import { inferTerminalFormFactor, isMobileLikeTerminal } from '../profiles/terminal-standards.js';
import { buildMobileInteractivePrototypeHtml } from './prototype-mobile-html.js';
import {
  buildDomainSampleRecords,
  computeConcentricInnerRadius,
  computeContrastRatio,
  detectInteractionTopology,
  escapeHtml,
  hexToRgb,
  INTERACTION_TOPOLOGIES,
  relativeLuminance,
  type DesignDirectionCandidate,
  type DesignSpec,
  type InteractionTopologyId,
} from './catalog.js';

function deriveCleanHeroSubtitle(projectName: string, requirement: string): string {
  const cleaned = requirement.replace(/(?:就一个页面即可|不要后端服务|无需后端|无后端|纯\s*web\s*页面即可|纯前端|数据可以\s*mock|主要是官网的风格|但注意性能问题)[，,。；;\s]*/gi, '').trim();
  if (cleaned.length >= 14 && cleaned.length <= 96 && !/mock|后端|单页/i.test(cleaned)) return escapeHtml(cleaned);
  const lower = `${projectName}\n${requirement}`.toLowerCase();
  if (/虚拟币|加密|行情|链上|web3|crypto|defi|swap/.test(lower)) return escapeHtml(`${projectName} · 毫秒级链上流动性聚合、透明储备证明与低滑点多链资产交互终端`);
  if (/支付|跨境|金融|结算|fintech|payment/.test(lower)) return escapeHtml(`${projectName} · 面向全球企业的实时多币种清结算、透明费率演算与合规风控引擎`);
  if (/ai|智能体|开发者|云|agent|devtools/.test(lower)) return escapeHtml(`${projectName} · 低延迟智能编排、全链路可观测遥测与开箱即用的生产级工程底座`);
  return escapeHtml(`${projectName} · 首屏即达核心业务价值，支持实时检索、状态流转与平滑交互反馈`);
}

export function buildInteractivePrototypeHtml(params: {
  projectName: string; requirement: string; spec: DesignSpec;
  directionOverride?: DesignDirectionCandidate | null; topologyOverride?: InteractionTopologyId | null;
}): string {
  const { projectName, requirement, spec, directionOverride, topologyOverride } = params;
  const formFactor = inferTerminalFormFactor({ requirement, targetType: spec.targetType });
  if (isMobileLikeTerminal(formFactor)) {
    return buildMobileInteractivePrototypeHtml({ projectName, requirement, spec, formFactor, directionOverride });
  }
  const activeDir = directionOverride ?? spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;
  const tokens = directionOverride?.tokens ?? spec.tokens ?? activeDir?.tokens;
  const archetypeId = activeDir?.id ?? 'calm-utility';
  const topology: InteractionTopologyId = topologyOverride ?? spec.topology ?? detectInteractionTopology(requirement);
  const topoMeta = INTERACTION_TOPOLOGIES[topology];

  const safeHex = (v: string | undefined, fb: string) => (v && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fb);
  const safeCssColor = (v: string | undefined, fb: string) => (v && /^(?:#[0-9a-fA-F]{3,8}|rgba?\([^;{}<>]+\)|hsla?\([^;{}<>]+\)|color-mix\([^;{}<>]+\))$/.test(v.trim()) ? v.trim() : fb);
  const primary = safeHex(tokens.primaryColor, '#1e3a5f');
  const onPrimary = safeHex(tokens.onPrimaryColor, computeContrastRatio('#ffffff', primary) >= 4.5 ? '#ffffff' : '#0f172a');
  const accent = safeHex(tokens.accentColor, '#0d9488');
  const bg = safeHex(tokens.backgroundColor, '#f6f6f4');
  const isDark = archetypeId === 'technical-noir' || archetypeId === 'obsidian-spatial' || (hexToRgb(bg) ? relativeLuminance(bg) < 0.25 : false);
  const surface = safeCssColor(tokens.surfaceColor, isDark ? '#0f141e' : '#ffffff');
  const border = safeCssColor(tokens.borderColor, isDark ? 'rgba(255, 255, 255, 0.1)' : '#e2e2dd');
  const text = safeHex(tokens.textColor, isDark ? '#f4f8ff' : '#18181b');
  const muted = safeHex(tokens.mutedTextColor, isDark ? '#9aa7bd' : '#52525b');
  const radius = /^\d{1,2}px$/.test(tokens.borderRadius) ? tokens.borderRadius : '12px';
  const innerRadius = tokens.innerBorderRadius && /^\d{1,2}px$/.test(tokens.innerBorderRadius) ? tokens.innerBorderRadius : computeConcentricInnerRadius(radius);
  const bw = archetypeId === 'neo-brutalist-studio' ? '2px' : '1px';
  const elSet = new Set((spec.aestheticElements ?? []).map((e) => e.id));
  const useHairline = archetypeId === 'swiss-precision' || elSet.has('tabular-hairline-grid');
  const useEditorial = archetypeId === 'editorial-paper' || elSet.has('editorial-reading-rhythm');
  const useBeacons = archetypeId === 'technical-noir' || elSet.has('status-beacon-badges');
  const useBento = archetypeId === 'organic-craft' || elSet.has('asymmetric-bento-focus');
  const useOffset = archetypeId === 'neo-brutalist-studio' || elSet.has('offset-hard-frame');
  const cardRim = isDark ? 'box-shadow:inset 0 1px 0 rgba(255,255,255,0.06),var(--ff-shadow);' : 'box-shadow:var(--ff-shadow);';

  const safeName = escapeHtml(projectName);
  const safeReq = deriveCleanHeroSubtitle(projectName, requirement);
  const safeDirName = escapeHtml(activeDir?.name ?? '定制设计方向');
  const safeTopoName = escapeHtml(topoMeta.name);
  const safeTone = escapeHtml(tokens.styleTone);
  const domainText = `${projectName}\n${requirement}`;
  const sampleRecordsJson = JSON.stringify(buildDomainSampleRecords(domainText).map((r, i) => ({
    ...r, lane: i === 0 ? 'todo' : i === 1 ? 'doing' : 'done', slot: i === 0 ? '09:30' : i === 1 ? '14:00' : '16:30',
  }))).replace(/</g, '\\u003c');

  const filterBar = `<div class="toolbar"><div class="filter-pills" role="tablist" aria-label="状态筛选"><button type="button" class="pill active" data-lane="all">全部</button><button type="button" class="pill" data-lane="todo">待处理</button><button type="button" class="pill" data-lane="doing">进行中</button><button type="button" class="pill" data-lane="done">已完成</button></div><input id="search-input" class="search-box" type="search" placeholder="按 / 检索条目..." aria-label="检索业务条目" /></div>`;
  const createCard = `<section class="card"><h3 class="section-title">快速录入</h3><p class="meta-note">${safeReq}</p><form id="proto-form"><label class="form-label" for="title-input">业务标题（1–120 字符）</label><input id="title-input" class="input" placeholder="输入真实业务记录标题..." maxlength="120" /><button type="submit" class="btn-primary">提交记录</button></form></section>`;
  const isCrypto = /虚拟币|加密|行情|链上|全球|跨境|web3|crypto|defi|globe/i.test(domainText);

  const showcaseHtml = `<section class="ff-hero-split"${isCrypto ? '' : ' style="position:relative;isolation:isolate;overflow:hidden"'}>
    ${isCrypto ? '' : `<div class="ff-3d-ambient-bg" aria-hidden="true"><canvas data-ff-webgl="beams" data-ff-mode="ambient" data-ff-intensity="0.78" data-ff-primary="${primary}" data-ff-accent="${accent}" style="width:100%;height:100%;display:block"></canvas></div>`}
    <div class="ff-stack ff-content-layer" style="--ff-gap:16px">
      <div class="showcase-eyebrow"><i data-ff-icon="sparkles"></i> ${safeDirName}</div>
      <h1 class="showcase-headline" style="margin:0;text-align:left">${safeName}</h1>
      <p class="showcase-sub" style="margin:0;text-align:left">${safeReq}</p>
      <div class="lens-switcher" data-ff-tabs role="tablist" aria-label="交互视角切换" style="width:max-content;margin:4px 0">
        <button type="button" class="pill active" data-lens="0" data-ff-stage-trigger>${isCrypto ? '全球节点' : '核心能力'}</button>
        <button type="button" class="pill" data-lens="1" data-ff-stage-trigger>${isCrypto ? '安全架构' : '架构设计'}</button>
        <button type="button" class="pill" data-lens="2" data-ff-stage-trigger>${isCrypto ? '实时遥测' : '性能指标'}</button>
      </div>
      <div id="lens-caption" class="meta-note">点击上方维度切换视角 · 点击下方条目打开详情抽屉</div>
    </div>
    ${isCrypto
      ? `<div id="kinetic-stage" class="ff-3d-stage-seamless"><canvas data-ff-globe data-ff-primary="${primary}" data-ff-accent="${accent}" style="width:100%;height:320px;display:block"></canvas></div>`
      : `<div id="kinetic-stage" class="ff-content-layer" data-ff-3d-stage><div class="card" style="margin:0"><div class="ff-between" style="margin-bottom:12px"><span class="ff-micro-label"><span class="ff-status-dot"></span> LIVE WORKSPACE</span><span class="ff-micro-label ff-tabular">${primary}</span></div><svg width="100%" height="148" viewBox="0 0 320 148" aria-hidden="true" data-ff-svg-draw><path d="M8 124 C56 116, 82 88, 128 92 C174 96, 206 44, 254 52 C282 56, 300 28, 314 22" fill="none" stroke="var(--ff-color-primary)" stroke-width="2.4" stroke-linecap="round"/><path d="M8 134 C68 128, 118 112, 164 114 C210 116, 256 78, 314 66" fill="none" stroke="var(--ff-color-accent)" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.65"/></svg></div></div>`}
  </section>
  <section class="card" style="margin-top:18px" data-ff-spotlight data-ff-glow-border>
    <div class="ff-between" style="margin-bottom:10px"><h3 class="section-title" style="margin:0"><i data-ff-icon="chart"></i> 核心动态列表（点击任意条目滑出详情抽屉）</h3>${filterBar}</div>
    <div id="state-container"></div>
  </section>
  <form id="proto-form" style="display:none"><input id="title-input" /></form>`;

  const metricsHtml = useBento
    ? `<section class="bento-hero"><div class="bento-spot"><div class="kpi-label">${safeTopoName}</div><h2 class="bento-title">${safeName}</h2><p class="meta-note" style="margin-top:6px">${safeReq}</p></div><div class="bento-side"><div class="kpi-label">实时记录数</div><div class="kpi-val" id="kpi-total" style="font-size:34px">3</div><div class="meta-note" style="margin-top:6px">专属色签 ${primary} · 按 / 检索</div></div></section>`
    : `<section class="metrics"><div class="metric-cell"><div class="kpi-label">业务记录</div><div class="kpi-val" id="kpi-total">3</div></div><div class="metric-cell"><div class="kpi-label">项目专属色签</div><div class="kpi-val kpi-mono">${primary} · ${accent}</div></div><div class="metric-cell"><div class="kpi-label">交互拓扑</div><div class="kpi-val kpi-mono">${safeTopoName}</div></div></section>`;

  const mainBodyHtml = topology === 'scrollytelling-showcase' ? showcaseHtml
    : archetypeId === 'technical-noir'
      ? `<div class="noir-frame"><aside class="cmd-rail"><div class="rail-head"><span class="beacon"></span><span>LIVE · ${escapeHtml(topology.toUpperCase())}</span></div><div class="rail-nav"><div class="rail-item active">主工作台</div><div class="rail-item">实时流</div><div class="rail-item">审计规则</div></div><div class="rail-kbd">按 / 快速检索 · Esc 关抽屉</div></aside><div class="noir-main">${metricsHtml}${filterBar}<main class="layout ${topology === 'kanban' || topology === 'catalog-gallery' ? 'stack-layout' : ''}">${createCard}<section class="card"><h3 class="section-title">${safeTopoName}（点击条目滑出详情抽屉）</h3><div id="state-container"></div></section></main></div></div>`
      : archetypeId === 'editorial-paper' || topology === 'reader-split'
        ? `<header class="masthead"><div class="masthead-kicker">${safeDirName} · ${safeTopoName}</div><h1 class="masthead-title">${safeName}</h1><p class="masthead-deck">${safeReq}</p></header>${filterBar}<main class="layout editorial-layout"><section class="card reading-col"><h3 class="section-title">${safeTopoName}（点击条目展开阅读抽屉）</h3><div id="state-container"></div></section>${createCard}</main>`
        : `${metricsHtml}${filterBar}<main class="layout ${topology === 'kanban' || topology === 'catalog-gallery' ? 'stack-layout' : ''}">${createCard}<section class="card"><h3 class="section-title">${safeTopoName}（点击条目滑出详情抽屉）</h3><div id="state-container"></div></section></main>`;

  const pagesHtml = spec.pages.map((p) => `<div class="page-chip"><div class="page-route">${escapeHtml(p.route)}</div><div class="page-name">${escapeHtml(p.name)}</div><div class="page-desc">${escapeHtml(p.purpose)}</div></div>`).join('');
  const cleanFont = (f: string) => f.replace(/[<>]/g, '').replace(/,\s*$/, '') || 'Inter, system-ui, sans-serif';

  return `<!doctype html>
<html lang="zh-CN" data-topology="${escapeHtml(topology)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — ${safeDirName}</title>
  <style>
    :root {
      --ff-color-primary:${primary};--ff-color-on-primary:${onPrimary};--ff-color-accent:${accent};--ff-color-bg:${bg};
      --ff-color-surface:${surface};--ff-color-border:${border};--ff-color-text:${text};--ff-color-text-muted:${muted};
      --ff-radius:${radius};--ff-radius-inner:${innerRadius};--ff-space-section:clamp(56px,7vw,88px);--ff-space-card:20px;
      --ff-shadow:${tokens.shadowStyle.replace(/[<>]/g, '')};--ff-shadow-card:${tokens.shadowStyle.replace(/[<>]/g, '')};
      --ff-font-body:${cleanFont(tokens.fontFamily)};--ff-font-sans:${cleanFont(tokens.fontFamily)};--ff-font-heading:${cleanFont(tokens.headingFontFamily)};
      --ff-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
      --ff-duration-fast:${spec.motionProfile?.durationFast ?? '120ms'};--ff-duration-base:${spec.motionProfile?.durationBase ?? '180ms'};
      --ff-duration-slow:${spec.motionProfile?.durationSlow ?? '260ms'};--ff-ease:${spec.motionProfile?.easing ?? 'cubic-bezier(0.2,0,0,1)'};
      --ff-stagger-ms:${spec.motionProfile?.staggerMs ?? 35}ms;--ff-press-scale:${spec.motionProfile?.pressScale ?? '0.97'};
    }
    @keyframes ff-fade-up{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
    @keyframes ff-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; } }
    *{box-sizing:border-box}
    body{margin:0;font-family:var(--ff-font-body);background-color:var(--ff-color-bg);color:var(--ff-color-text);line-height:${useEditorial ? '1.65' : '1.55'};-webkit-font-smoothing:antialiased}
    h1,h2,h3,.brand-title{font-family:var(--ff-font-heading);letter-spacing:-0.02em}
    .shell{max-width:1100px;width:100%;margin:0 auto;padding:18px}
    .topbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:var(--ff-color-surface);border:${bw} solid var(--ff-color-border);border-radius:var(--ff-radius);${cardRim}margin-bottom:14px}
    .brand{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
    .swatch{width:11px;height:11px;border-radius:${useHairline ? '2px' : '999px'};background:var(--ff-color-primary);flex-shrink:0}
    .brand-title{font-weight:700;font-size:16px}
    .dir-pill{font-size:11px;padding:2px 8px;border-radius:var(--ff-radius-inner);border:1px solid var(--ff-color-border);color:var(--ff-color-text-muted);font-family:var(--ff-font-mono)}
    .state-bar,.filter-pills{display:flex;flex-wrap:wrap;gap:6px}
    .state-btn,.pill{border:${bw} solid var(--ff-color-border);background:transparent;color:var(--ff-color-text-muted);padding:5px 10px;border-radius:var(--ff-radius-inner);font-size:12px;cursor:pointer;font-weight:600;transition:transform var(--ff-duration-fast) var(--ff-ease),background-color var(--ff-duration-fast) var(--ff-ease),color var(--ff-duration-fast) var(--ff-ease)}
    .state-btn:active,.pill:active{transform:scale(var(--ff-press-scale))}
    .state-btn:focus-visible,.pill:focus-visible,.btn-primary:focus-visible,.input:focus-visible,.search-box:focus-visible{outline:2px solid var(--ff-color-primary);outline-offset:2px}
    .state-btn.active,.pill.active{background:var(--ff-color-primary);color:var(--ff-color-on-primary);border-color:var(--ff-color-primary)}
    .toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
    .search-box{min-width:200px;padding:6px 11px;border-radius:var(--ff-radius-inner);border:${bw} solid var(--ff-color-border);background:var(--ff-color-surface);color:var(--ff-color-text);font-size:12px;outline:none}
    .noir-frame{display:grid;grid-template-columns:168px 1fr;gap:14px}
    .cmd-rail,.card,.bento-spot,.bento-side,.page-chip{background:var(--ff-color-surface);border:${bw} solid var(--ff-color-border);border-radius:var(--ff-radius);${cardRim}padding:16px}
    .cmd-rail{display:flex;flex-direction:column;justify-content:space-between;gap:12px;padding:14px}
    .rail-head{display:flex;align-items:center;gap:8px;font-family:var(--ff-font-mono);font-size:11px;color:var(--ff-color-primary);font-weight:700}
    .beacon{width:7px;height:7px;border-radius:999px;background:var(--ff-color-primary)}
    .rail-nav{display:flex;flex-direction:column;gap:4px}.rail-item{padding:7px 10px;border-radius:var(--ff-radius-inner);font-size:12px;color:var(--ff-color-text-muted)}.rail-item.active{background:rgba(16,185,129,.14);color:var(--ff-color-text);font-weight:600}
    .rail-kbd{font-family:var(--ff-font-mono);font-size:10px;color:var(--ff-color-text-muted);border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);padding:5px 8px;text-align:center}
    .masthead{padding:16px 4px 18px;border-bottom:1px solid var(--ff-color-border);margin-bottom:14px}.masthead-kicker,.showcase-eyebrow{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--ff-color-primary);font-weight:700}.masthead-title{font-size:30px;margin:6px 0 8px;line-height:1.15}.masthead-deck{font-size:14px;color:var(--ff-color-text-muted);max-width:65ch;margin:0}
    .bento-hero{display:grid;grid-template-columns:1.65fr 1fr;gap:12px;margin-bottom:14px}.bento-title{margin:6px 0 0;font-size:22px}
    .showcase-headline{font-size:clamp(2rem,4.5vw,3.1rem);line-height:1.08;letter-spacing:-0.03em;max-width:18ch}.showcase-sub{font-size:15px;color:var(--ff-color-text-muted);max-width:56ch}
    .lens-switcher{display:inline-flex;gap:6px;padding:4px;border-radius:999px;border:1px solid var(--ff-color-border);background:var(--ff-color-surface)}.lens-switcher .pill{border:0;border-radius:999px;padding:6px 14px}
    .metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:${useHairline ? '0' : '12px'};margin-bottom:14px;${useHairline ? 'border:1px solid var(--ff-color-border);background:var(--ff-color-surface);' : ''}}
    .metric-cell{background:var(--ff-color-surface);border:${useHairline ? '0' : `${bw} solid var(--ff-color-border)`};${useHairline ? 'border-right:1px solid var(--ff-color-border);' : `border-radius:var(--ff-radius);${cardRim}`}padding:13px 15px}.metric-cell:last-child{border-right:0}
    .kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--ff-color-text-muted)}.kpi-val{font-size:22px;font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums}.kpi-mono{font-size:13px;padding-top:6px;font-family:var(--ff-font-mono)}
    .layout{display:grid;grid-template-columns:1fr 1.85fr;gap:14px}.stack-layout{grid-template-columns:1fr}.editorial-layout{grid-template-columns:1.7fr 1fr}
    .section-title{margin:0 0 6px;font-size:15px;font-weight:700}.meta-note{font-size:12px;color:var(--ff-color-text-muted);margin:0}.form-label{display:block;font-size:12px;font-weight:600;margin:12px 0 6px;color:var(--ff-color-text-muted)}
    .input{width:100%;padding:9px 12px;border-radius:var(--ff-radius-inner);border:${bw} solid var(--ff-color-border);font-size:14px;outline:none;margin-bottom:10px;background:var(--ff-color-bg);color:var(--ff-color-text)}.input:focus{border-color:var(--ff-color-primary)}
    .btn-primary{width:100%;padding:10px 14px;border:${bw} solid var(--ff-color-primary);border-radius:var(--ff-radius-inner);background:var(--ff-color-primary);color:var(--ff-color-on-primary);font-weight:600;font-size:14px;cursor:pointer;${useOffset ? 'box-shadow:3px 3px 0 #18181b;' : ''}transition:transform var(--ff-duration-fast) var(--ff-ease),opacity var(--ff-duration-fast) var(--ff-ease)}
    .btn-primary:hover{opacity:.94}.btn-primary:active{transform:${useOffset ? 'translate(2px,2px)' : 'scale(var(--ff-press-scale))'}}
    .list{display:flex;flex-direction:column;gap:8px;margin-top:12px}.kanban-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}
    .kanban-col{border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);padding:10px;background:var(--ff-color-bg)}.kanban-head{font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ff-color-text-muted);margin-bottom:8px;display:flex;justify-content:space-between}
    .gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;margin-top:12px}
    .timeline-list{position:relative;padding-left:20px;border-left:2px solid var(--ff-color-border);display:flex;flex-direction:column;gap:10px;margin-top:12px}
    .timeline-node{position:relative}.timeline-node::before{content:'';position:absolute;left:-25px;top:14px;width:8px;height:8px;border-radius:999px;background:var(--ff-color-primary);border:2px solid var(--ff-color-surface)}
    .ledger-table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}.ledger-table th{text-align:left;font-size:11px;text-transform:uppercase;color:var(--ff-color-text-muted);padding:8px 10px;border-bottom:1px solid var(--ff-color-border)}.ledger-table td{padding:10px;border-bottom:1px solid var(--ff-color-border);font-variant-numeric:tabular-nums}.ledger-row{cursor:pointer}.ledger-row:hover{background:var(--ff-color-bg)}
    .item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border-radius:var(--ff-radius-inner);cursor:pointer;border:1px solid var(--ff-color-border);background:var(--ff-color-surface);animation:ff-fade-up var(--ff-duration-base) var(--ff-ease) both;transition:transform var(--ff-duration-fast) var(--ff-ease),border-color var(--ff-duration-fast) var(--ff-ease)}
    .item:hover{border-color:var(--ff-color-primary);transform:translateY(-1px)}.item-title{font-size:14px;font-weight:600}.item-meta{font-size:12px;color:var(--ff-color-text-muted);font-variant-numeric:tabular-nums;margin-top:2px}
    .badge{display:inline-flex;align-items:center;gap:6px;font-size:11px;padding:2px 9px;border-radius:var(--ff-radius-inner);border:1px solid var(--ff-color-border);color:var(--ff-color-accent);font-weight:600;white-space:nowrap}.badge-dot{width:6px;height:6px;border-radius:999px;background:var(--ff-color-accent)}
    .banner-err{padding:12px;border-radius:var(--ff-radius-inner);background:${isDark ? 'rgba(220,38,38,.16)' : '#fef2f2'};color:${isDark ? '#fca5a5' : '#991b1b'};border:1px solid ${isDark ? 'rgba(248,113,113,.4)' : '#fecaca'};font-size:13px}
    .empty-box{padding:28px 16px;text-align:center;color:var(--ff-color-text-muted);border:1px dashed var(--ff-color-border);border-radius:var(--ff-radius-inner);font-size:13px}
    .skeleton{height:52px;border-radius:var(--ff-radius-inner);background:linear-gradient(90deg,${isDark ? 'rgba(255,255,255,.04) 25%,rgba(255,255,255,.1) 50%,rgba(255,255,255,.04) 75%' : 'rgba(24,24,27,.05) 25%,rgba(24,24,27,.11) 50%,rgba(24,24,27,.05) 75%'});background-size:200% 100%;animation:ff-shimmer 1.4s linear infinite}
    .pages-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:14px}.page-chip{padding:12px}.page-route{font-family:var(--ff-font-mono);font-size:11px;color:var(--ff-color-primary)}.page-name{font-weight:600;font-size:13px;margin-top:2px}.page-desc{font-size:12px;color:var(--ff-color-text-muted);margin-top:4px}
    .drawer-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.36);opacity:0;pointer-events:none;transition:opacity var(--ff-duration-base) var(--ff-ease)}.drawer-backdrop.open{opacity:1;pointer-events:auto}
    .drawer{position:fixed;top:12px;right:12px;bottom:12px;width:min(360px,calc(100vw - 24px));background:var(--ff-color-surface);border:${bw} solid var(--ff-color-border);border-radius:var(--ff-radius);box-shadow:0 18px 40px rgba(0,0,0,.18);padding:18px;transform:translateX(110%);transition:transform var(--ff-duration-slow) var(--ff-ease);display:flex;flex-direction:column;gap:12px}.drawer-backdrop.open .drawer{transform:translateX(0)}
    .drawer-close{align-self:flex-end;border:1px solid var(--ff-color-border);background:transparent;color:var(--ff-color-text-muted);border-radius:var(--ff-radius-inner);padding:4px 10px;cursor:pointer;font-size:12px}
    .toast{position:fixed;bottom:16px;right:16px;padding:9px 14px;background:var(--ff-color-primary);color:var(--ff-color-on-primary);border-radius:var(--ff-radius-inner);font-size:12px;font-weight:600;opacity:0;transform:translateY(10px);pointer-events:none;transition:opacity var(--ff-duration-base) var(--ff-ease),transform var(--ff-duration-base) var(--ff-ease)}.toast.show{opacity:1;transform:translateY(0)}
    @media(max-width:760px){.layout,.editorial-layout,.noir-frame,.bento-hero,.metrics,.kanban-grid{grid-template-columns:1fr}.shell{padding:12px}.search-box{min-width:0;width:100%}}
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div>
        <div class="brand"><span class="swatch"></span><span class="brand-title">${safeName}</span><span class="dir-pill">${safeDirName}</span><span class="dir-pill">${safeTopoName}</span></div>
        <p class="meta-note" style="margin-top:4px">${safeTone}</p>
      </div>
      <div class="state-bar" role="group" aria-label="原型状态预览">
        <button class="state-btn active" data-state="ready">正常态</button>
        <button class="state-btn" data-state="empty">空态</button>
        <button class="state-btn" data-state="loading">加载态</button>
        <button class="state-btn" data-state="error">报错态</button>
      </div>
    </header>
    ${mainBodyHtml}
    <section class="pages-row">${pagesHtml}</section>
  </div>
  <div id="drawer-backdrop" class="drawer-backdrop" aria-hidden="true">
    <aside class="drawer" role="dialog" aria-label="条目详情抽屉">
      <button id="drawer-close" class="drawer-close" type="button">关闭 (Esc) ✕</button>
      <div class="kpi-label">详情抽屉</div>
      <h3 id="drawer-title" class="section-title" style="font-size:18px"></h3>
      <p id="drawer-meta" class="meta-note"></p>
      <div id="drawer-badge"></div>
      <button id="drawer-advance" type="button" class="btn-primary" style="margin-top:6px">推进流转状态 →</button>
      <p class="meta-note" style="margin-top:6px;line-height:1.65">同心圆角（外 ${radius} / 内 ${innerRadius}）与 WCAG AA 对比度已物理锁定至 design-tokens.css。</p>
    </aside>
  </div>
  <div id="proto-toast" class="toast" role="status" aria-live="polite"></div>
  <script>
    const items=${sampleRecordsJson},topology=${JSON.stringify(topology)},showBeaconDot=${useBeacons ? 'true' : 'false'};
    let currentState='ready',filterLane='all',searchQuery='',activeItem=null,toastTimer=null;
    const $=id=>document.getElementById(id),container=$('state-container'),totalEl=$('kpi-total'),backdrop=$('drawer-backdrop'),searchInput=$('search-input');
    const mk=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e};
    const mkBadge=tag=>{const s=mk('span','badge');if(showBeaconDot)s.appendChild(mk('span','badge-dot'));s.appendChild(document.createTextNode(tag));return s};
    const notify=msg=>{const t=$('proto-toast');t.textContent=msg;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),2000)};
    const openDrawer=it=>{activeItem=it;$('drawer-title').textContent=it.title;$('drawer-meta').textContent=it.meta+' · 时段 '+(it.slot||'即时');const b=$('drawer-badge');b.replaceChildren(mkBadge(it.tag));backdrop.classList.add('open');backdrop.setAttribute('aria-hidden','false')};
    const closeDrawer=()=>{backdrop.classList.remove('open');backdrop.setAttribute('aria-hidden','true')};
    const mkCard=(it,idx,col)=>{const d=mk('div','item');d.dataset.idx=String(idx);if(col){d.style.flexDirection='column';d.style.alignItems='flex-start'}const left=mk('div');left.append(mk('div','item-title',it.title),mk('div','item-meta',it.meta));if(col)d.append(mkBadge(it.tag),left);else d.append(left,mkBadge(it.tag));d.addEventListener('click',()=>openDrawer(it));return d};
    function render(){
      if(totalEl)totalEl.textContent=String(items.length);
      if(currentState==='loading'){const l=mk('div','list');l.append(mk('div','skeleton'),mk('div','skeleton'),mk('div','skeleton'));container.replaceChildren(l);return}
      if(currentState==='error'){container.replaceChildren(mk('div','banner-err','服务连接超时（模拟报错态），输入内容已保留，请点击正常态恢复。'));return}
      const vis=items.map((it,idx)=>({it,idx})).filter(r=>(filterLane==='all'||r.it.lane===filterLane)&&(!searchQuery||r.it.title.toLowerCase().includes(searchQuery)));
      if(currentState==='empty'||!vis.length){container.replaceChildren(mk('div','empty-box','当前筛选条件下暂无记录，可在表单区录入新业务数据。'));return}
      if(topology==='kanban'){
        const g=mk('div','kanban-grid');
        [['todo','待处理'],['doing','进行中'],['done','已完成']].forEach(([k,lbl])=>{
          const col=mk('div','kanban-col'),rows=vis.filter(r=>r.it.lane===k),h=mk('div','kanban-head'),l=mk('div','list');
          h.append(mk('span','',lbl),mk('span','',String(rows.length)));l.style.marginTop='0';
          if(rows.length)rows.forEach(r=>l.appendChild(mkCard(r.it,r.idx,false)));else l.appendChild(mk('div','meta-note','空泳道'));
          col.append(h,l);g.appendChild(col);
        });
        container.replaceChildren(g);
      }else if(topology==='timeline'){
        const tl=mk('div','timeline-list');
        vis.forEach(r=>{const n=mk('div','timeline-node'),t=mk('div','meta-note',r.it.slot||'10:00');t.style.marginBottom='4px';n.append(t,mkCard(r.it,r.idx,false));tl.appendChild(n)});
        container.replaceChildren(tl);
      }else if(topology==='catalog-gallery'){
        const g=mk('div','gallery-grid');vis.forEach(r=>g.appendChild(mkCard(r.it,r.idx,true)));container.replaceChildren(g);
      }else if(topology==='data-ledger'){
        const tbl=mk('table','ledger-table'),th=mk('thead'),tr=mk('tr'),tb=mk('tbody');
        ['业务标题','指标 / 金额','状态'].forEach(c=>tr.appendChild(mk('th','',c)));th.appendChild(tr);
        vis.forEach(r=>{const row=mk('tr','ledger-row'),c1=mk('td','',r.it.title),c2=mk('td','',r.it.meta),c3=mk('td');c1.style.fontWeight='600';c3.appendChild(mkBadge(r.it.tag));row.append(c1,c2,c3);row.addEventListener('click',()=>openDrawer(r.it));tb.appendChild(row)});
        tbl.append(th,tb);container.replaceChildren(tbl);
      }else{
        const l=mk('div','list');vis.forEach(r=>l.appendChild(mkCard(r.it,r.idx,false)));container.replaceChildren(l);
      }
    }
    $('drawer-close').addEventListener('click',closeDrawer);
    $('drawer-advance').addEventListener('click',()=>{if(!activeItem)return;activeItem.lane=activeItem.lane==='todo'?'doing':'done';activeItem.tag=activeItem.lane==='doing'?'进行中':'已完成';openDrawer(activeItem);render();notify('状态已推进为：'+activeItem.tag)});
    backdrop.addEventListener('click',e=>{if(e.target===backdrop)closeDrawer()});
    document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();if(e.key==='/'&&document.activeElement!==searchInput&&document.activeElement?.tagName!=='INPUT'){e.preventDefault();searchInput?.focus()}});
    searchInput?.addEventListener('input',()=>{searchQuery=(searchInput.value||'').trim().toLowerCase();render()});
    document.querySelectorAll('.pill[data-lane]').forEach(p=>p.addEventListener('click',()=>{filterLane=p.getAttribute('data-lane')||'all';document.querySelectorAll('.pill[data-lane]').forEach(b=>b.classList.remove('active'));p.classList.add('active');render()}));
    document.querySelectorAll('.state-btn').forEach(b=>b.addEventListener('click',()=>{currentState=b.getAttribute('data-state')||'ready';document.querySelectorAll('.state-btn').forEach(x=>x.classList.remove('active'));b.classList.add('active');render()}));
    $('proto-form').addEventListener('submit',e=>{e.preventDefault();const inp=$('title-input'),v=(inp.value||'').trim();if(!v)return;items.unshift({title:v,tag:'新建',meta:'刚刚录入',lane:'todo',slot:'刚刚'});inp.value='';currentState='ready';filterLane='all';document.querySelectorAll('.state-btn').forEach(b=>b.classList.toggle('active',b.getAttribute('data-state')==='ready'));document.querySelectorAll('.pill[data-lane]').forEach(b=>b.classList.toggle('active',b.getAttribute('data-lane')==='all'));render();notify('已录入新业务记录')});
    const lensTexts=['克制留白与大字重视觉锚点，让核心价值第一眼直达用户','精密几何比例与同心圆角细节，遵循 60fps GPU 合成物理曲线','全状态无障碍反馈与响应式视口自适应，兼顾叙事美感与真实交互'];
    document.querySelectorAll('[data-lens]').forEach(b=>b.addEventListener('click',()=>{const i=Number(b.getAttribute('data-lens')||'0');document.querySelectorAll('[data-lens]').forEach(x=>x.classList.remove('active'));b.classList.add('active');const c=$('lens-caption');if(c)c.textContent=lensTexts[i]||lensTexts[0]}));
    render();
  </script>
</body>
</html>
`;
}
