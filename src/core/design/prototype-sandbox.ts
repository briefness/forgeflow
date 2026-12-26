import fs from 'node:fs';
import path from 'node:path';
import { buildInlineMotionKitBundleJs, buildMotionKitCss } from '../profiles/motion-kit-template.js';
import { buildInlineUiKitBundleJs, buildUiKitCss, buildUiKitJs } from '../profiles/ui-kit-template.js';
import { inferTerminalFormFactor, isMobileLikeTerminal, type TerminalFormFactor } from '../profiles/terminal-standards.js';
import { buildTerminalTypographyCssVars } from '../profiles/terminal-typography.js';
import { buildEmbeddedDisplayFontCss, detectRequestedDisplayFont } from '../profiles/kits/display-fonts.js';
import { relativeLuminance } from './aesthetic-director.js';
import { MAX_DESIGN_TEXT_BYTES } from './catalog.js';
import { liftInlineStylesToClasses } from './static-integrity.js';
import { readDesignPrototypeHtml, readDesignTokensCss } from './storage.js';
import { REGION_INSPECTOR_SCRIPT } from './surgical-patch.js';
import { inlineLocalDesignAssets } from './visual-asset-generator.js';
import { buildMobilePrototypeFidelityContract } from './mobile-prototype-promotion.js';

export const BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS = `:root { --ff-space-section: clamp(56px, 7vw, 88px); --ff-space-card: 24px; --ff-radius: 14px; --ff-radius-inner: 8px; --ff-duration-fast: 140ms; --ff-duration-base: 220ms; --ff-duration-slow: 420ms; --ff-ease: cubic-bezier(0.22, 1, 0.36, 1); --ff-press-scale: 0.97; }`;
export const MOBILE_PROTOTYPE_TOKEN_FALLBACK_CSS = `:root { --ff-space-section: 16px; --ff-space-card: 14px; --ff-radius: 14px; --ff-radius-inner: 10px; --ff-duration-fast: 140ms; --ff-duration-base: 220ms; --ff-duration-slow: 340ms; --ff-ease: cubic-bezier(0.22, 1, 0.36, 1); --ff-press-scale: 0.97; }`;

const SANDBOX_STORAGE_SHIM_SCRIPT = `<script id="ff-sandbox-storage-shim">(function(){function mk(){var m=Object.create(null);return{get length(){return Object.keys(m).length},key:function(i){return Object.keys(m)[i]||null},getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[String(k)]=String(v)},removeItem:function(k){delete m[String(k)]},clear:function(){m=Object.create(null)}}}try{localStorage.setItem('__ff_sbx__','1');localStorage.removeItem('__ff_sbx__')}catch(_){var l=mk(),s=mk();try{Object.defineProperty(window,'localStorage',{configurable:true,get:function(){return l}})}catch(_2){}try{Object.defineProperty(window,'sessionStorage',{configurable:true,get:function(){return s}})}catch(_3){}}})();</script>`;

function normalizeDeclarativeCanvasAttrs(html: string): string {
  return html.replace(/<canvas\b([^>]*)>/gi, (full, attrs: string) =>
    /\bdata-(?:ff-)?(?:webgl|globe)\b/i.test(attrs)
      ? `<canvas${attrs
          .replace(/\bdata-webgl(?=\s*=|\s|$)/gi, 'data-ff-webgl')
          .replace(/\bdata-globe(?=\s*=|\s|$)/gi, 'data-ff-globe')
          .replace(/\bdata-primary(?=\s*=)/gi, 'data-ff-primary')
          .replace(/\bdata-accent(?=\s*=)/gi, 'data-ff-accent')}>`
      : full
  );
}

export function stripSandboxedPrototypeInjections(rawHtml: string): string {
  return rawHtml
    .replace(/<style\b[^>]*\bid=["']ff-(?:design-tokens-fallback|brand-token-aliases|design-tokens-inline|display-font-css|motion-kit-css|ui-kit-css|mobile-layout-guards|device-frame-dedup)["'][^>]*>[\s\S]*?<\/style>\s*/gi, '')
    .replace(/<script\b[^>]*\bid=["']ff-(?:sandbox-storage-shim|motion-kit-runtime|ui-kit-runtime|region-inspector)["'][^>]*>[\s\S]*?<\/script>\s*/gi, '')
    .replace(/<!--\s*external stylesheet link omitted under sandbox CSP\s*-->\s*/gi, '');
}

export function surgicallyHealAgentPrototype(rawHtml: string, opts?: { isMobile?: boolean; designCreativity?: number }): { html: string; healedRules: string[] } {
  let html = rawHtml;
  const healedRules: string[] = [];
  const heal = (rule: string, next: string) => {
    if (next !== html) { html = next; if (!healedRules.includes(rule)) healedRules.push(rule); }
  };

  heal('CSS_TRAILING_COMMA', html.replace(/,\s*;/g, ';'));
  heal('SLOP_TRANSITION_ALL', html
    .replace(/\btransition\s*:\s*all\b[^;}\n]*/gi, 'transition: transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1))')
    .replace(/\btransition-all\b/g, 'transition-transform'));
  heal('PERF_WILL_CHANGE_ABUSE', html.replace(/\bwill-change\s*:\s*all\b/gi, 'will-change: transform, opacity').replace(/(\*\s*\{[^}]*?)\bwill-change\s*:[^;}\n]+;?/gi, '$1'));
  heal('PERF_NON_COMPOSITED_ANIMATION', html.replace(/\btransition\s*:\s*([^;}\n]+)/gi, (full, list: string) =>
    /\b(?:width|height|top|left|right|bottom|margin|padding|filter)\s+\d/i.test(list)
      ? `transition: ${list.split(',').map((p) => p.replace(/\b(?:width|height|top|left|right|bottom|margin|padding|filter)(?=\s+\d)/gi, 'transform')).join(',')}`
      : full));
  const allowAvantGardeDisplay = !opts?.isMobile && (opts?.designCreativity ?? 50) >= 66;
  const decorativeWatermarkRe = /::(?:before|after)|\.(?:footer-wordmark|watermark|statement-word|bg-word)\b/i;
  const billboardRe = allowAvantGardeDisplay
    ? /font-size\s*:\s*([^;}\n]*(?<![.\d])(?:(?:[7-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:11[2-9]|1[2-9]\d|[2-9]\d\d|\d{4,})(?:\.\d+)?\s*px\b|(?:1\d|[2-9]\d|\d{3,})(?:\.\d+)?\s*vw\b)[^;}\n]*)/gi
    : /font-size\s*:\s*([^;}\n]*(?<![.\d])(?:(?:[5-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:[7-9]\d|\d{3,})(?:\.\d+)?\s*px\b|(?:[7-9]\d|\d{2,})(?:\.\d+)?\s*vw\b)[^;}\n]*)/gi;
  const billboardFallback = opts?.isMobile ? 'font-size: var(--ff-text-h1, 20px)' : allowAvantGardeDisplay ? 'font-size: clamp(2.8rem, 5.8vw, 5.5rem)' : 'font-size: clamp(2rem, 3.6vw, 3.25rem)';
  heal('SLOP_OVERSIZED_BILLBOARD_FONT', html.replace(/([^{}]+)\{([^{}]*)\}/g, (full, sel: string, body: string) =>
    decorativeWatermarkRe.test(sel) ? full : `${sel}{${body.replace(billboardRe, billboardFallback)}}`
  ));
  heal('SLOP_PROMPT_META_LEAKAGE', html
    .replace(/不是三张空泛概念卡[，,。；;\s]*/g, '')
    .replace(/骨架屏、异常重试和空态(?:全部可直接体验)?/g, '全状态实时反馈')
    .replace(/异常重试和空态全部可直接体验/g, '全状态实时交互')
    .replace(/领域真实币种/g, '主流核心资产')
    .replace(/支持\s*Tab\s*聚焦、?\s*Enter\s*展开/g, '支持快捷键盘交互'));
  heal('SLOP_GENERIC_AI_COPY', html
    .replace(/\bLorem ipsum(?:\s+dolor\s+sit\s+amet[^<"]*)?/gi, '高并发低延迟架构与全链路可验证数据闭环')
    .replace(/一站式智能赋能|颠覆传统工作流/g, '毫秒级响应与可验证安全底座'));
  heal('LAYOUT_CONTAINER_MASK_BLACKOUT', html.replace(/([^{}]+)\{([^{}]*?(?:-webkit-)?mask-image\s*:[^;{}]+;[^{}]*)\}/gi, (full, rawSel: string, body: string) =>
    /::(?:before|after)|shimmer|glow-border|beam/i.test(rawSel.trim()) ? full : `${rawSel}{${body.replace(/(?:-webkit-)?mask-image\s*:[^;{}]+;?/gi, '')}}`));
  heal('ICON_PSEUDO_FALLBACK_BOX', html.replace(/([^{}]*data-(?:ff-)?icon[^{}]*?)::(before|after)\s*\{([^{}]*)\}/gi, (full, pre: string, pseudo: string, body: string) =>
    /:empty/i.test(pre) ? full : `${pre.trim()}:empty::${pseudo} {${body}}`));
  heal('REVEAL_TOGGLE_REHIDE_BUG', html.replace(/([A-Za-z_$][\w$.]*)\.classList\.toggle\(\s*(['"])(in|is-revealed|is-visible|visible|revealed)\2\s*,\s*([A-Za-z_$][\w$.]*\.isIntersecting)\s*\)/g, '($4 && $1.classList.add($2$3$2))'));
  heal('ORPHAN_STAGGER_CONTAINER', html.replace(/<([a-z][a-z0-9-]*)(\b[^>]*\bclass\s*=\s*["'][^"']*\bstagger\b[^"']*["'][^>]*)>/gi, (full, tag: string, attrs: string) =>
    /\bdata-ff-stagger-group\b/i.test(attrs) ? full : `<${tag}${attrs} data-ff-stagger-group>`));
  return { html, healedRules };
}

function parseCssCustomPropMap(cssText: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of cssText.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;\n}]+)/g)) {
    if (m[1] && m[2]?.trim()) map[m[1].toLowerCase()] = m[2].trim();
  }
  return map;
}

export function extractEditedCssVarsFromPrototypeHtml(rawHtml: string, existingTokensCss?: string | null): string | null {
  const baseline = existingTokensCss ? parseCssCustomPropMap(existingTokensCss) : {};
  const inlineVars: Record<string, string> = {};
  const authorVars: Record<string, string> = {};
  for (const m of rawHtml.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi)) {
    if (/\bid=["'](?:ff-design-tokens-fallback|ff-motion-kit-css)["']/i.test(m[1] ?? '')) continue;
    Object.assign(/\bid=["']ff-design-tokens-inline["']/i.test(m[1] ?? '') ? inlineVars : authorVars, parseCssCustomPropMap(m[2] ?? ''));
  }
  const resolved: string[] = [];
  for (const key of new Set([...Object.keys(inlineVars), ...Object.keys(authorVars)])) {
    const prev = baseline[key], a = authorVars[key], i = inlineVars[key];
    const chosen = a && prev && a !== prev ? a : i && prev && i !== prev ? i : (a ?? i);
    if (chosen) resolved.push(`  ${key}: ${chosen};`);
  }
  return resolved.length ? `:root {\n${resolved.join('\n')}\n}` : null;
}

export function sanitizeImportedFigmaSvg(rawSvg: string): string {
  const trimmed = rawSvg.trim();
  if (!trimmed) throw new Error('导入的 Figma SVG 内容为空');
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_DESIGN_TEXT_BYTES) throw new Error('导入的 Figma SVG 体积超过 4MB 上限');
  const lower = trimmed.toLowerCase();
  const openIdx = lower.indexOf('<svg'), closeIdx = lower.lastIndexOf('</svg>');
  if (openIdx === -1 || closeIdx === -1 || closeIdx <= openIdx) throw new Error('仅支持有效的 SVG 矢量文件（须包含完整的 <svg>…</svg> 标签）');
  return `${trimmed
    .replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:iframe|object|embed|script|foreignObject)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/url\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, 'none')}\n`;
}

function buildBrandTokenAliasCss(tokensCss: string, baseHtml: string): string {
  const combined = `${tokensCss}\n${baseHtml}`;
  const aliasSpecs: [string, RegExp[]][] = [
    ['--ff-color-bg', [/--[a-z0-9-]+-color-bg\s*:\s*([^;}\n]+)/i, /--color-bg\s*:\s*([^;}\n]+)/i, /--bg\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-surface', [/--[a-z0-9-]+-color-surface\s*:\s*([^;}\n]+)/i, /--color-surface\s*:\s*([^;}\n]+)/i, /--surface\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-text', [
      /--[a-z0-9-]+-color-text\s*:\s*([^;}\n]+)/i,
      /--color-text\s*:\s*([^;}\n]+)/i,
      /--ff-color-ink\s*:\s*([^;}\n]+)/i,
      /--[a-z0-9-]+-color-ink\s*:\s*([^;}\n]+)/i,
      /--color-ink\s*:\s*([^;}\n]+)/i,
      /--ff-ink\s*:\s*(#[0-9a-f]{3,6})/i,
      /--(?:text|ink)\s*:\s*(#[0-9a-f]{3,6})/i,
    ]],
    ['--ff-color-text-muted', [
      /--[a-z0-9-]+-color-text-muted\s*:\s*([^;}\n]+)/i,
      /--ff-color-muted\s*:\s*([^;}\n]+)/i,
      /--[a-z0-9-]+-color-muted\s*:\s*([^;}\n]+)/i,
      /--color-muted\s*:\s*([^;}\n]+)/i,
      /--ff-muted\s*:\s*(#[0-9a-f]{3,6})/i,
      /--muted\s*:\s*(#[0-9a-f]{3,6})/i,
    ]],
    ['--ff-color-primary', [/--[a-z0-9-]+-color-primary\s*:\s*([^;}\n]+)/i, /--color-primary\s*:\s*([^;}\n]+)/i, /--ff-accent-1\s*:\s*(#[0-9a-f]{3,6})/i, /--primary\s*:\s*(#[0-9a-f]{3,6})/i]],
    ['--ff-color-on-primary', [
      /--[a-z0-9-]+-color-on-primary\s*:\s*([^;}\n]+)/i,
      /--ff-on-accent\s*:\s*([^;}\n]+)/i,
      /--ff-color-on-accent\s*:\s*([^;}\n]+)/i,
      /--[a-z0-9-]+-color-text-inverse\s*:\s*([^;}\n]+)/i,
      /--on-primary\s*:\s*(#[0-9a-f]{3,6})/i,
      /--on-accent\s*:\s*(#[0-9a-f]{3,6})/i,
    ]],
    ['--ff-color-accent', [/--[a-z0-9-]+-color-accent\s*:\s*([^;}\n]+)/i, /--color-accent\s*:\s*([^;}\n]+)/i]],
    ['--ff-color-border', [
      /--[a-z0-9-]+-color-border\s*:\s*([^;}\n]+)/i,
      /--ff-color-line\s*:\s*([^;}\n]+)/i,
      /--[a-z0-9-]+-color-line\s*:\s*([^;}\n]+)/i,
      /--color-line\s*:\s*([^;}\n]+)/i,
      /--ff-line\s*:\s*([^;}\n]+)/i,
      /--[a-z0-9-]+-color-hairline\s*:\s*([^;}\n]+)/i,
    ]],
  ];
  const definedKeys = new Set<string>();
  const aliases: string[] = [];
  const hasDef = (token: string) => new RegExp(`${token}\\s*:`, 'i').test(combined);
  for (const [target, patterns] of aliasSpecs) {
    if (hasDef(target)) { definedKeys.add(target); continue; }
    for (const re of patterns) {
      const m = combined.match(re);
      if (m?.[1]) { aliases.push(`${target}: ${m[1].trim()};`); definedKeys.add(target); break; }
    }
  }
  const bgHex =
    combined.match(/--(?:ff-)?color-bg\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combined.match(/--bg\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combined.match(/body\s*\{[^}]*background(?:-color)?\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    null;
  const primaryHex =
    combined.match(/--(?:ff-)?color-primary\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combined.match(/--ff-accent-1\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combined.match(/--primary\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    null;
  const bgLum = relativeLuminance(bgHex);
  const primaryLum = relativeLuminance(primaryHex);
  const isLightTheme = bgLum !== null && bgLum >= 0.45;
  const autoOnPrimary = primaryLum !== null ? (primaryLum < 0.42 ? '#ffffff' : '#0d1220') : '#ffffff';

  if (bgLum !== null) {
    if (!definedKeys.has('--ff-color-text')) {
      aliases.push(`--ff-color-text: ${isLightTheme ? '#111827' : '#f3f5f8'};`);
      definedKeys.add('--ff-color-text');
    }
    if (!definedKeys.has('--ff-color-text-muted')) {
      aliases.push(`--ff-color-text-muted: ${isLightTheme ? '#525c70' : '#94a3b8'};`);
      definedKeys.add('--ff-color-text-muted');
    }
    if (!definedKeys.has('--ff-color-surface')) {
      aliases.push(`--ff-color-surface: ${isLightTheme ? '#ffffff' : '#111318'};`);
      definedKeys.add('--ff-color-surface');
    }
    if (!definedKeys.has('--ff-color-border') && isLightTheme) {
      aliases.push('--ff-color-border: rgba(15, 23, 42, 0.12);');
      definedKeys.add('--ff-color-border');
    }
    if (!/color-scheme\s*:/i.test(combined)) {
      aliases.push(`color-scheme: ${bgLum < 0.35 ? 'dark' : 'light'};`);
    }
  }
  if (!definedKeys.has('--ff-color-on-primary') && primaryLum !== null) {
    aliases.push(`--ff-color-on-primary: ${autoOnPrimary};`);
    definedKeys.add('--ff-color-on-primary');
  }
  if (/var\(\s*--ff-on-accent\s*[,)]/i.test(combined) && !hasDef('--ff-on-accent')) {
    aliases.push(`--ff-on-accent: var(--ff-color-on-primary, ${autoOnPrimary});`);
  }
  if (/var\(\s*--ff-color-on-accent\s*[,)]/i.test(combined) && !hasDef('--ff-color-on-accent')) {
    aliases.push(`--ff-color-on-accent: var(--ff-color-on-primary, ${autoOnPrimary});`);
  }
  if (/var\(\s*--ff-color-ink\s*[,)]/i.test(combined) && !hasDef('--ff-color-ink')) {
    aliases.push(`--ff-color-ink: var(--ff-color-text, ${isLightTheme ? '#111827' : '#f3f5f8'});`);
  }
  return aliases.length ? `\n<style id="ff-brand-token-aliases">\n@layer ff-kit {\n  :root { ${aliases.join(' ')} }\n}\n</style>` : '';
}

export function prepareSandboxedPrototypeHtml(workspacePath: string, rawHtml: string, options?: { includeStorageShim?: boolean; hostedInDeviceFrame?: boolean; inspectorMode?: boolean; designCreativity?: number }): string {
  const preClean = normalizeDeclarativeCanvasAttrs(stripSandboxedPrototypeInjections(rawHtml));
  const tokensCss = (readDesignTokensCss(workspacePath) ?? '').replace(/<\/style/gi, '<\\/style');
  let stackTarget = 'web', stackFw = '';
  try {
    const rawStack = fs.readFileSync(path.join(workspacePath, '.pipeline/stack.json'), 'utf8');
    const st = JSON.parse(rawStack) as { targetType?: string; frontendFramework?: string };
    stackTarget = st.targetType ?? 'web'; stackFw = st.frontendFramework ?? '';
  } catch { /* ignore */ }
  const htmlTerminalMatch = preClean.match(/data-ff-terminal=["'](web|miniprogram|mobile-cross|hybrid-mobile|native-ios|native-android|desktop|api)["']/i)?.[1] as TerminalFormFactor | undefined;
  const resolvedFormFactor: TerminalFormFactor = htmlTerminalMatch ?? inferTerminalFormFactor({ targetType: stackTarget, frontendFramework: stackFw });
  const isMobileProto = isMobileLikeTerminal(resolvedFormFactor);
  let baseHtml = surgicallyHealAgentPrototype(preClean, { isMobile: isMobileProto, designCreativity: options?.designCreativity }).html;
  if (isMobileProto && /\b100vh\b/i.test(baseHtml)) {
    baseHtml = baseHtml.replace(/(<style\b[^>]*>[\s\S]*?<\/style>)/gi, (blk) => blk.replace(/\b100vh\b/gi, '100dvh'));
  }
  const mobileFrameCss = isMobileProto && !/max-width\s*:\s*(?:375|390|393|400|412|420|430)px/i.test(baseHtml)
    ? '\n<style id="ff-mobile-proto-frame">html,body{background:#090a0d;}body{max-width:393px;min-height:100dvh;margin:0 auto;overflow-x:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.35);}</style>'
    : '';
  const usesMotionKit = /\bdata-ff-(?:webgl|globe|material|3d-stage|3d-card|3d-layer|spotlight|tilt|beam|magnetic|ticker|reveal|marquee|marquee-reverse|tabs|shimmer|text-reveal|blur-in|glow-border|stagger-group|kinetic-text|glare-card|scroll-story|story-step|story-panel|scroll-progress|scroll-reveal|scroll-explode|parallax|grid-bg|aurora-bg|scroll-scale|scroll-media|curtain|text-scrub|svg-draw|odometer|pill-tabs|spring-sheet|dock|dock-item)\b|\bff-(?:bento|bento-card|bento-row-2|ambient-stage|hero-split|3d-stage|3d-stage-seamless|3d-ambient-bg|3d-card-accent|3d-hud|bg-canvas|divider-glow|grain-overlay|blueprint-grid|crosshair|micro-label|content-layer|scroll-story|story-sticky|story-step|glass|surface-hairline|pressable|tabular|img-outline|odo|pill-indicator)\b|ForgeFlowMotion/.test(baseHtml);
  const usesUiKit = /<select\b|\bdata-(?:ff-(?:icon|accordion|modal-open|drawer-open|close|cmdk|copy)|icon)\b|\bff-(?:btn|card|badge|input|select|select-compact|search-field|toolbar|toolbar-group|table|kpi|empty|kbd|drawer-backdrop|modal-backdrop|toast|cmdk|stack|row|between|grid-2|grid-3|container|nav-frosted|icon-box|status-dot|window)\b|\bicon-btn\b|ForgeFlowUI/i.test(baseHtml);

  const requestedDisplayFont = detectRequestedDisplayFont(baseHtml, tokensCss);
  const displayFontCss = requestedDisplayFont ? buildEmbeddedDisplayFontCss(requestedDisplayFont) : '';
  const kitCss = [
    tokensCss ? `<style id="ff-design-tokens-inline">\n${tokensCss}\n</style>` : '',
    displayFontCss ? `\n<style id="ff-display-font-css">\n${displayFontCss}\n</style>` : '',
    buildBrandTokenAliasCss(tokensCss, baseHtml),
    mobileFrameCss,
    usesUiKit ? `\n<style id="ff-ui-kit-css">\n${buildUiKitCss().replace(/<\/style/gi, '<\\/style')}\n</style>` : '',
    usesMotionKit ? `\n<style id="ff-motion-kit-css">\n${buildMotionKitCss().replace(/<\/style/gi, '<\\/style')}\n</style>` : '',
  ].join('');
  const tokenBaselineCss = isMobileProto ? MOBILE_PROTOTYPE_TOKEN_FALLBACK_CSS : BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS;
  const fallbackBlock = `<style id="ff-design-tokens-fallback">\n@layer ff-kit;\n@layer ff-kit {\n${tokenBaselineCss}\n:root {\n${buildTerminalTypographyCssVars(resolvedFormFactor)}\n}\n${isMobileProto ? 'body { font-size: var(--ff-text-body); line-height: var(--ff-leading-body, 1.48); }\n* { -webkit-tap-highlight-color: transparent; }\nbutton, [role="tab"] { -webkit-user-select: none; user-select: none; }\ninput, textarea, select { font-size: max(16px, 1em); }\n' : ''}}\n</style>`;
  const headStart = [fallbackBlock, options?.includeStorageShim === false ? '' : SANDBOX_STORAGE_SHIM_SCRIPT, kitCss].filter(Boolean).join('\n');

  const lifted = liftInlineStylesToClasses(
    baseHtml
      .replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, '<!-- external stylesheet link omitted under sandbox CSP -->')
      .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi, '<!-- prototype meta CSP omitted; sandbox HTTP header is authoritative -->')
  );
  let cleanedHtml = lifted.html;
  if (lifted.liftedCss) {
    const tag = `\n<style id="ff-lifted-inline-styles">\n${lifted.liftedCss.replace(/<\/style/gi, '<\\/style')}\n</style>`;
    cleanedHtml = /<\/head>/i.test(cleanedHtml) ? cleanedHtml.replace(/<\/head>/i, `${tag}\n</head>`) : `${cleanedHtml}${tag}`;
  }

  let outputHtml = /<head(?:\s[^>]*)?>/i.test(cleanedHtml)
    ? cleanedHtml.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${headStart}`)
    : /<html(?:\s[^>]*)?>/i.test(cleanedHtml)
      ? cleanedHtml.replace(/<html(?:\s[^>]*)?>/i, (m) => `${m}\n<head>${headStart}</head>`)
      : `${headStart}\n${cleanedHtml}`;

  const endHeadInjections: string[] = [];
  const hasMobileTabbar = /(?:\.(?:ff-tabbar|tabbar|tab-bar|bottom-nav|bottom-bar)\b|role=["']tablist["'])/i.test(baseHtml);
  const hasMobileShell = /\bclass\s*=\s*["'][^"']*\b(?:ff-shell|phone-shell|app-shell)\b/i.test(baseHtml);
  const hasMobileScrollOrSheet = /\boverflow-y\s*:\s*auto\b|\bdata-ff-spring-sheet\b|\.(?:ff-sheet|bottom-sheet|sheet)\b[^{}]*\{[^}]*translateY\s*\(\s*(?:10[0-9]|1[1-9]\d|[2-9]\d\d)%/i.test(baseHtml);
  if (isMobileProto && hasMobileTabbar && hasMobileShell && hasMobileScrollOrSheet) {
    endHeadInjections.push(`<style id="ff-mobile-layout-guards">\nhtml, body { height: 100%; overflow: hidden; }\n.ff-shell, .phone-shell, .app-shell { display: flex; flex-direction: column; height: 100dvh; max-height: 100dvh; position: relative; overflow: hidden; }\n.ff-shell > main, .phone-shell > main, .app-shell > main { flex: 1 1 0%; min-height: 0; overflow-y: auto; }\n.ff-tabbar, .tabbar, .tab-bar, .bottom-nav, .bottom-bar, nav[role="tablist"] { margin-top: auto; flex-shrink: 0; }\n</style>`);
  } else if (isMobileProto && hasMobileTabbar && /\bposition\s*:\s*sticky\b/i.test(baseHtml)) {
    endHeadInjections.push(`<style id="ff-mobile-layout-guards">\n.ff-shell, .phone-shell, .app-shell { display: flex; flex-direction: column; min-height: 100dvh; }\n.ff-shell > main, .phone-shell > main, .app-shell > main, body > main { flex: 1 0 auto; }\n.ff-tabbar, .tabbar, .tab-bar, .bottom-nav, .bottom-bar, nav[role="tablist"] { margin-top: auto; flex-shrink: 0; }\n</style>`);
  }
  if (isMobileProto && options?.hostedInDeviceFrame) {
    const shellContainmentCss = hasMobileShell && (hasMobileTabbar || hasMobileScrollOrSheet)
      ? `\nhtml, body { height: 100% !important; overflow: hidden !important; }\n.ff-shell, .phone-shell, .app-shell { max-width: none !important; height: 100dvh !important; max-height: 100dvh !important; min-height: 100dvh !important; position: relative !important; overflow: hidden !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }\n.ff-shell > main, .phone-shell > main, .app-shell > main { flex: 1 1 0% !important; min-height: 0 !important; overflow-y: auto !important; }`
      : `\n.ff-shell, .phone-shell, .app-shell { max-width: none !important; min-height: 100dvh !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }`;
    endHeadInjections.push(`<style id="ff-device-frame-dedup">\nbody { padding: 0 !important; }${shellContainmentCss}\n.status-wrap, .status-bar, .dynamic-island, .home-indicator, .home-ind { display: none !important; }\n.app-nav { top: 0 !important; }\n.mp-capsule { top: 8px !important; }\n</style>`);
  }
  if (endHeadInjections.length) {
    const guardBlock = `\n${endHeadInjections.join('\n')}\n`;
    outputHtml = /<\/head>/i.test(outputHtml) ? outputHtml.replace(/<\/head>/i, `${guardBlock}</head>`) : `${guardBlock}${outputHtml}`;
  }

  const runtimeScripts = [
    ...(usesUiKit ? [`<script id="ff-ui-kit-runtime">\n${buildInlineUiKitBundleJs().replace(/<\/script/gi, '<\\/script')}\n</script>`] : []),
    ...(usesMotionKit ? [`<script id="ff-motion-kit-runtime">\n${buildInlineMotionKitBundleJs().replace(/<\/script/gi, '<\\/script')}\n</script>`] : []),
    ...(options?.inspectorMode ? [REGION_INSPECTOR_SCRIPT] : []),
  ];
  if (runtimeScripts.length) {
    const blk = runtimeScripts.join('\n');
    const bodyMatch = outputHtml.match(/<body\b[^>]*>/i);
    const bodyStart = bodyMatch?.index !== undefined ? bodyMatch.index + bodyMatch[0].length : -1;
    const firstScriptRel = bodyStart >= 0 ? outputHtml.slice(bodyStart).search(/<script\b/i) : -1;
    if (bodyStart >= 0 && firstScriptRel >= 0) {
      outputHtml = `${outputHtml.slice(0, bodyStart + firstScriptRel)}${blk}\n${outputHtml.slice(bodyStart + firstScriptRel)}`;
    } else if (/<\/body>/i.test(outputHtml)) {
      outputHtml = outputHtml.replace(/<\/body>/i, `${blk}\n</body>`);
    } else {
      outputHtml = `${outputHtml}\n${blk}`;
    }
  }
  if (options?.inspectorMode && !outputHtml.includes('id="ff-region-inspector"')) {
    outputHtml = `${outputHtml}\n${REGION_INSPECTOR_SCRIPT}`;
  }
  if (workspacePath && /design-assets\//i.test(outputHtml)) {
    outputHtml = inlineLocalDesignAssets(workspacePath, outputHtml);
  }
  return outputHtml;
}

function extractStyleAndScriptClassContract(rawHtml: string): { dynamicStyledClasses: string[]; feedbackIds: string[] } {
  const styleBlocks = [...rawHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? '').join('\n');
  const scriptBlocks = [...rawHtml.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] ?? '').join('\n');

  const definedStyleClasses = new Set<string>();
  for (const m of styleBlocks.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
    if (m[1]) definedStyleClasses.add(m[1]);
  }

  const ignored = new Set(['sr-only', 'ff-btn', 'ff-btn-primary', 'ff-btn-outline', 'ff-btn-ghost', 'ff-card', 'ff-input', 'ff-select', 'ff-kbd', 'is-visible', 'is-active', 'is-open', 'is-done', 'is-current', 'is-drawn', 'is-scrolled', 'is-paused', 'is-revealed', 'in']);
  const scriptClasses = new Set<string>();
  const addTokens = (raw: string) => {
    const cleaned = raw.replace(/\$\{[^}]*\}/g, ' ');
    for (const tok of cleaned.split(/\s+/)) {
      const c = tok.trim();
      if (/^[a-zA-Z][a-zA-Z0-9_-]{2,}$/.test(c) && !ignored.has(c) && !/^(?:is|has|js|ff-p)-/.test(c)) {
        scriptClasses.add(c);
      }
    }
  };
  for (const m of scriptBlocks.matchAll(/\bh\(\s*['"][a-z0-9-]+['"]\s*,\s*(['"`])([\s\S]*?)\1/gi)) addTokens(m[2] ?? '');
  for (const m of scriptBlocks.matchAll(/\.className\s*=\s*(['"`])([\s\S]*?)\1/g)) addTokens(m[2] ?? '');
  for (const m of scriptBlocks.matchAll(/setAttribute\(\s*['"]class['"]\s*,\s*(['"`])([\s\S]*?)\1/gi)) addTokens(m[2] ?? '');
  for (const m of scriptBlocks.matchAll(/classList\.add\(([^)]+)\)/g)) {
    for (const sm of (m[1] ?? '').matchAll(/(['"`])([^'"`]+)\1/g)) addTokens(sm[2] ?? '');
  }
  if (/changeTone|\bpositive\b/.test(scriptBlocks) && definedStyleClasses.has('positive')) scriptClasses.add('positive');
  if (/changeTone|\bnegative\b/.test(scriptBlocks) && definedStyleClasses.has('negative')) scriptClasses.add('negative');
  if (/changeTone|\bflat\b/.test(scriptBlocks) && definedStyleClasses.has('flat')) scriptClasses.add('flat');

  const dynamicStyledClasses = [...scriptClasses].filter((c) => definedStyleClasses.has(c));

  const feedbackIds = new Set<string>();
  for (const m of rawHtml.matchAll(/\bid=["']([a-z0-9_-]*(?:feedback|empty|state|loading|error)[a-z0-9_-]*)["']/gi)) {
    if (m[1]) feedbackIds.add(m[1]);
  }
  for (const m of rawHtml.matchAll(/<div[^>]*\bid=["']([^"']+)["'][^>]*\bhidden\b/gi)) {
    if (m[1]) feedbackIds.add(m[1]);
  }
  return { dynamicStyledClasses, feedbackIds: [...feedbackIds] };
}

export function extractApprovedPrototypeContract(
  rawHtml: string,
  opts?: { terminalFormFactor?: string; rawTokensCss?: string }
): string {
  const ff = opts?.terminalFormFactor as TerminalFormFactor | undefined;
  if (ff === 'mobile-cross' || ff === 'native-ios' || ff === 'native-android' || ff === 'miniprogram') {
    return buildMobilePrototypeFidelityContract(rawHtml, ff, opts?.rawTokensCss ?? '');
  }
  const hasWebglCanvas = /<canvas\b[^>]*\bdata-(?:ff-)?(?:webgl|scene)\b/i.test(rawHtml);
  const hasGlobeCanvas = /<canvas\b[^>]*\bdata-(?:ff-)?globe\b/i.test(rawHtml);
  const hasAnyCanvas = /<canvas\b/i.test(rawHtml);
  const canvasCount = (rawHtml.match(/<canvas\b/gi) ?? []).length;
  const webglPreset = rawHtml.match(/\bdata-(?:ff-)?webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase() ?? null;
  const hasDeclarativeScene = /<canvas\b[^>]*\bdata-ff-scene\b/i.test(rawHtml);
  const hasCss3d = /\bdata-ff-3d-stage\b|\bpreserve-3d\b/i.test(rawHtml);
  const mode = hasWebglCanvas || hasGlobeCanvas
    ? 'DECLARATIVE_WEBGL_OR_GLOBE'
    : hasAnyCanvas
      ? 'CUSTOM_CANVAS_3D'
      : hasCss3d
        ? 'PURE_CSS_3D_ZERO_CANVAS'
        : 'STATIC_OR_2D';
  const desktopHiddenToggles = /\.(?:nav-toggle|menu-toggle|hamburger)\s*\{[^}]*display\s*:\s*none\b/i.test(rawHtml);
  const { dynamicStyledClasses, feedbackIds } = extractStyleAndScriptClassContract(rawHtml);
  const isMobile = opts?.terminalFormFactor ? isMobileLikeTerminal(opts.terminalFormFactor as Parameters<typeof isMobileLikeTerminal>[0]) : false;
  const lines = [
    `APPROVED PROTOTYPE 1:1 FIDELITY CONTRACT (mode=${mode}, canvasCount=${canvasCount}${webglPreset ? `, webglPreset=${webglPreset}` : ''}${isMobile ? `, terminal=${opts?.terminalFormFactor}` : ''}):`,
    mode === 'PURE_CSS_3D_ZERO_CANVAS'
      ? '- 3D STAGE LOCK: Prototype uses pure CSS 3D (0 `<canvas>`). Do NOT introduce `webgl-stage.js` / `globe-3d.js` `<canvas>` overlays, do NOT add `isolation: isolate` onto `preserve-3d` stages, and preserve exact CSS 3D DOM/classes + `data-ff-3d-stage`/`data-ff-3d-card`.'
      : mode === 'DECLARATIVE_WEBGL_OR_GLOBE'
        ? `- 3D STAGE LOCK: Keep exact ${canvasCount} declarative \`<canvas>\` element(s)${webglPreset ? ` with \`data-ff-webgl="${webglPreset}"\`` : ''}${hasDeclarativeScene ? ' preserving its `data-ff-scene` JSON graph' : ''}. NEVER drop, replace, or alter the shader preset.`
        : mode === 'CUSTOM_CANVAS_3D'
          ? `- 3D STAGE LOCK: Preserve exact ${canvasCount} custom \`<canvas>\` stage element(s) without adding extra WebGL overlays.`
          : '- 3D STAGE LOCK: Prototype has zero `<canvas>` 3D stages. Do NOT inject unrequested WebGL canvases.',
    desktopHiddenToggles
      ? '- RESPONSIVE NAV LOCK: `.nav-toggle` MUST stay `display: none` on desktop (`> 820px`) and only become `display: inline-flex` inside mobile `@media`; keep all its classes (`btn btn-ghost icon-btn nav-toggle`).'
      : '',
    '- TOOLBAR & SEGMENTED PILL PARITY: Keep `mountIcons` direct `<svg>` replacement on `<i data-ff-icon="...">`. Align top-level toolbar controls (`.search-box`, outer segmented group `.filter-group`/`[role="group"]`, standalone `.icon-btn`) vertically via `align-items: center`, NEVER strip the outer border/background/padding of a segmented control (`.filter-group`, `.range-tabs`, `[role="group"]`, `[role="tablist"]`), NEVER add individual borders or full toolbar height onto nested buttons inside a segmented pill, and NEVER inject extra counter badges onto tabs that did not have them in the prototype.',
    dynamicStyledClasses.length
      ? `- DYNAMIC DOM CLASS & POLARITY LOCK: When modularizing prototype scripts into \`public/\`, you MUST reuse the exact styled classes already in \`public/styles.css\` (${dynamicStyledClasses.slice(0, 24).map((c) => `\`.${c}\``).join(', ')}). NEVER invent unstyled replacement class names for table/list rows, badges, titles/subtitles, or sparklines, and ALWAYS preserve dynamic polarity modifier classes (\`.positive\` / \`.negative\` / \`.flat\`) on trend charts/sparklines and pills.`
      : '',
    feedbackIds.length
      ? `- EMPTY / FEEDBACK CONTAINER COLLAPSE LOCK: Always set \`el.hidden = true\` on inactive feedback/empty/loading containers (${feedbackIds.map((id) => `\`#${id}\``).join(', ')}) whenever normal data rows are displayed so \`min-height\` placeholders never render blank gaps.`
      : '',
    '- TEST HYGIENE: Write CSS-class regexes flexibly (e.g. `class="[^"]*\\bnav-toggle\\b"`) instead of banning utility classes, and never write tests that contradict the approved 3D mode above.',
  ].filter(Boolean);
  return lines.join('\n');
}

export function promoteDesignPrototypeToPublic(
  workspacePath: string,
  opts?: { terminalFormFactor?: TerminalFormFactor }
): { promoted: boolean; filesWritten: string[] } {
  const rawProto = readDesignPrototypeHtml(workspacePath);
  if (!rawProto?.trim()) return { promoted: false, filesWritten: [] };

  let html = surgicallyHealAgentPrototype(normalizeDeclarativeCanvasAttrs(stripSandboxedPrototypeInjections(rawProto))).html;
  if (opts?.terminalFormFactor === 'hybrid-mobile' && !/\bdata-ff-terminal=/i.test(html)) {
    html = html.replace(/<html\b/i, '<html data-ff-terminal="hybrid-mobile"');
  }
  const styleBlocks: string[] = [];
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>\s*/gi, (_m, css: string) => {
    if (css.trim()) styleBlocks.push(css.trim());
    return '';
  });
  html = html.replace(/<link\b[^>]*href=["'](?:\.\/|\/)?(?:\.pipeline\/)?design-tokens\.css["'][^>]*>\s*/gi, '');

  const classicScriptBlocks: string[] = [];
  const moduleScriptBlocks: string[] = [];
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>\s*/gi, (full, attrs: string, body: string) => {
    if (/\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(attrs) || /\bsrc\s*=\s*["'][^"']+["']/i.test(attrs)) return full;
    const trimmed = body.trim();
    if (!trimmed) return '';
    (/\btype\s*=\s*["']module["']/i.test(attrs) ? moduleScriptBlocks : classicScriptBlocks).push(trimmed);
    return '';
  });

  const lifted = liftInlineStylesToClasses(html);
  html = lifted.html
    .replace(/<base\b[^>]*>\s*/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>\s*/gi, '');
  if (lifted.liftedCss) styleBlocks.push(lifted.liftedCss);

  const hasUiKit = fs.existsSync(path.join(workspacePath, 'public/ui-kit.css')) ||
    /<select\b|\bdata-ff-(?:icon|accordion|modal-open|drawer-open|close)\b|\bff-(?:btn|card|badge|input|select|table|kpi|empty|kbd|drawer-backdrop|modal-backdrop|toast)\b|ForgeFlowUI/i.test(html);

  const titleText = (html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const h1Text = (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const seoTitle = (titleText || h1Text || 'ForgeFlow Web Application').replace(/"/g, '&quot;');
  const seoDesc = (`${titleText || h1Text || 'ForgeFlow Web Application'}${h1Text && h1Text !== titleText ? ` — ${h1Text}` : ''}`).slice(0, 160).replace(/"/g, '&quot;');

  const headLinks = [
    ...(!/<meta\b[^>]*\bname=["']description["']/i.test(html) ? [`  <meta name="description" content="${seoDesc}">`] : []),
    ...(!/<meta\b[^>]*\bproperty=["']og:title["']/i.test(html) ? [`  <meta property="og:title" content="${seoTitle}">`] : []),
    ...(hasUiKit && !/href=["']\/ui-kit\.css["']/i.test(html) ? ['  <link rel="stylesheet" href="/ui-kit.css">'] : []),
    ...(!/href=["']\/motion-kit\.css["']/i.test(html) ? ['  <link rel="stylesheet" href="/motion-kit.css">'] : []),
    ...(!/href=["']\/styles\.css["']/i.test(html) ? ['  <link rel="stylesheet" href="/styles.css">'] : []),
  ];
  if (headLinks.length) {
    const blk = `${headLinks.join('\n')}\n`;
    html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${blk}</head>`) : /<head(?:\s[^>]*)?>/i.test(html) ? html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${blk}`) : `${blk}${html}`;
  }

  const bodyScripts = [
    ...(hasUiKit && !/src=["']\/ui-kit\.js["']/i.test(html) ? ['  <script type="module" src="/ui-kit.js"></script>'] : []),
    ...(!/src=["']\/motion-kit\.js["']/i.test(html) ? ['  <script type="module" src="/motion-kit.js"></script>'] : []),
    ...(!/src=["']\/app\.js["']/i.test(html) ? ['  <script type="module" src="/app.js"></script>'] : []),
    ...(classicScriptBlocks.length && !/src=["']\/prototype-runtime\.js["']/i.test(html) ? ['  <script defer src="/prototype-runtime.js"></script>'] : []),
    ...(moduleScriptBlocks.length && !/src=["']\/prototype-module\.js["']/i.test(html) ? ['  <script type="module" src="/prototype-module.js"></script>'] : []),
  ];
  if (bodyScripts.length) {
    const blk = `${bodyScripts.join('\n')}\n`;
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${blk}</body>`) : `${html}\n${blk}`;
  }

  const publicDir = path.join(workspacePath, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const filesWritten: string[] = [];
  const writePub = (name: string, content: string) => {
    fs.writeFileSync(path.join(publicDir, name), content, 'utf8');
    filesWritten.push(`public/${name}`);
  };

  writePub('index.html', `${html.trim()}\n`);
  if (hasUiKit) {
    writePub('ui-kit.css', buildUiKitCss());
    writePub('ui-kit.js', buildUiKitJs());
  }
  if (fs.existsSync(path.join(publicDir, 'motion-kit.css'))) writePub('motion-kit.css', buildMotionKitCss());

  const tokensCss = (readDesignTokensCss(workspacePath) ?? '').trim();
  const cssParts = [
    ...(tokensCss ? [`/* Embedded single-source design tokens (.pipeline/design-tokens.css) */\n${tokensCss}`] : []),
    ...(styleBlocks.length ? [`/* Promoted 1:1 from approved .pipeline/design-prototype.html */\n${styleBlocks.join('\n\n')}`] : []),
  ];
  let mergedCss = (cssParts.length ? `${cssParts.join('\n\n')}\n` : '/* Promoted from approved .pipeline/design-prototype.html */\n')
    .replace(/(^|[\n}])\s*\[data-ff-reveal\]\s*(\{[^}]*opacity\s*:\s*0(?:\.0+)?[^}]*\})/gi, '$1html.ff-motion-ready [data-ff-reveal]:not(.is-revealed):not(.in):not(.is-visible)$2')
    .replace(/\[data-ff-reveal\]:not\(\.in\)(?!:not\(\.is-revealed\))/gi, '[data-ff-reveal]:not(.in):not(.is-revealed)');
  const emptyCollapseRules: string[] = [];
  for (const m of mergedCss.matchAll(/(?:^|[\n}])\s*(\.[a-zA-Z0-9_-]*(?:feedback|empty-state|empty-panel|state-slot|loading-box|error-box)[a-zA-Z0-9_-]*)\s*\{([^}]*)\}/gi)) {
    const sel = m[1]!;
    const body = m[2] ?? '';
    const minH = body.match(/\bmin-height\s*:\s*(\d+(?:\.\d+)?)px\b/i)?.[1];
    if (minH && Number(minH) >= 64 && !new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:empty\\b`, 'i').test(mergedCss)) {
      const rule = `${sel}:empty { display: none; }`;
      if (!emptyCollapseRules.includes(rule)) emptyCollapseRules.push(rule);
    }
  }
  if (emptyCollapseRules.length) {
    mergedCss += `\n/* Auto-collapse tall empty status/feedback placeholders */\n${emptyCollapseRules.join('\n')}\n`;
  }
  writePub('styles.css', mergedCss);

  writePub('app.js', `${hasUiKit ? "import { initUiKit } from './ui-kit.js';\n" : ''}import * as MotionKit from './motion-kit.js';
import { mountWebglStage } from './webgl-stage.js';
import { mountInteractiveGlobe } from './globe-3d.js';

if (typeof window !== 'undefined' && !window.ForgeFlowMotion) {
  window.ForgeFlowMotion = { ...MotionKit, mountWebglStage, mountInteractiveGlobe };
}
const bootMotion = () => { ${hasUiKit ? 'initUiKit(document); ' : ''}MotionKit.initMotionKit(document); };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootMotion, { once: true });
else bootMotion();
`);

  const fixEmptyCatch = (src: string) =>
    src.replace(/\bcatch\s*(?:\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\))?\s*\{\s*\}/g, (_m, v?: string) => `catch (${v || '_err'}) { console.warn('[prototype]', ${v || '_err'}); }`);

  if (classicScriptBlocks.length) {
    writePub('prototype-runtime.js', `/** Extracted from approved .pipeline/design-prototype.html (CSP compliant) */\n${classicScriptBlocks.map((b) => `(function(){\n${fixEmptyCatch(b)}\n})();`).join('\n\n')}\n`);
  }
  if (moduleScriptBlocks.length) {
    writePub('prototype-module.js', `/** Extracted ESM scripts from approved .pipeline/design-prototype.html */\n${moduleScriptBlocks.map(fixEmptyCatch).join('\n\n')}\n`);
  }
  return { promoted: true, filesWritten };
}
