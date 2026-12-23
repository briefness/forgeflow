import vm from 'node:vm';
import { computeContrastRatio } from './aesthetic-director.js';

export const ANTI_SLOP_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  { rule: 'SLOP_PURPLE_BLUE_GRADIENT', regex: /(?:from-(?:indigo|purple|violet|blue)-[4567]00[\s\S]{0,60}to-(?:purple|violet|pink|fuchsia|indigo)-[4567]00)|(?:linear-gradient\([^)]*(?:#6366f1|#8b5cf6|#a855f7)[^)]*(?:#8b5cf6|#a855f7|#ec4899|#3b82f6))/i, detail: '检测到高频 AI 味蓝紫/紫粉渐变，建议改用 DESIGN.md 约定的克制 60-30-10 配色方案' },
  { rule: 'SLOP_GENERIC_AI_COPY', regex: /\b(?:Lorem ipsum|Revolutionize your workflow|Seamless AI-powered|Supercharge your productivity)\b|一站式智能赋能|颠覆传统工作流/i, detail: '检测到典型 AI 味空泛营销文案或 Lorem ipsum 占位文本，请替换为贴合业务的真实微文案' },
  { rule: 'SLOP_PROMPT_META_LEAKAGE', regex: /不是三张空泛概念卡|骨架屏、异常重试和空态|异常重试和空态全部可直接体验|领域真实币种|支持\s*Tab\s*聚焦、?\s*Enter\s*展开|所有行情为本地\s*Mock\s*数据|为本地\s*Mock\s*数据|仅保留你的自选偏好/, detail: '检测到将内部 PRD/工程术语直接暴露在界面文案中，请改为真实自然的产品业务表达' },
  { rule: 'SLOP_EMOJI_UI_ICONS', regex: /(?:🚀|✨|🔥|💡|🎯|⚡){2,}|<button[^>]*>\s*(?:🚀|✨|🔥|💡|🎯)/, detail: '检测到按钮或界面中堆砌原始 Emoji 当图标，建议改用规范 SVG 图标或简洁文字' },
  { rule: 'SLOP_TRANSITION_ALL', regex: /\btransition\s*:\s*all\b|\btransition-all\b/i, detail: '检测到 transition: all / transition-all，动效请明确限定 GPU 合成属性（transform / opacity）' },
  { rule: 'SLOP_FLOATING_GLOW_BLOBS', regex: /\bblur-3xl\b[\s\S]{0,120}\b(?:rounded-full|opacity-(?:20|30|40))\b/i, detail: '检测到典型 AI Landing Page 彩色悬浮发光球，请改用克制网格/纸纹表面肌理' },
  { rule: 'SLOP_NAKED_OUTLINE_NONE', regex: /\boutline-none\b(?![^\n>]{0,120}\bfocus(?:-visible)?:(?:ring|outline|border))/, detail: '检测到移除焦点轮廓（outline-none）却未提供 focus-visible 替代高亮' },
  { rule: 'SLOP_OVERSIZED_BILLBOARD_FONT', regex: /font-size\s*:[^;}\n]*(?<![.\d])(?:(?:[5-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:[7-9]\d|\d{3,})(?:\.\d+)?\s*px\b|(?:[7-9]\d|\d{2,})(?:\.\d+)?\s*vw\b)/i, detail: '检测到失控巨型字号（>=5rem / >=70px / >=7vw），H1 请控制在 clamp(2rem, 3.6vw, 3.25rem) 以内' },
  { rule: 'SLOP_HOSTILE_CONTROL_MOTION', regex: /<(?:form|table|thead|tbody|tr|input|textarea|select)\b[^>]*\bdata-ff-(?:tilt|magnetic)\b|<button\b[^>]*\bdata-ff-magnetic\b[^>]*>[^<]*(?:删除|移除|清空|注销|取消|delete|remove|destroy|cancel)/i, detail: '检测到在表单/表格/输入框或危险操作按钮上滥用 3D 倾斜或磁吸动效' },
  { rule: 'PERF_NON_COMPOSITED_ANIMATION', regex: /\btransition\s*:[^;}\n]*(?:^|[,:\s])(?:width|height|top|left|right|bottom|margin|padding|filter)\s+\d|@keyframes\s+[\w-]+\s*\{(?:\s*(?:from|to|\d+%)\s*\{[^{}]*\b(?:width|height|top|left|right|bottom|margin|padding)\s*:|[^{}]*\b(?:width|height|top|left|right|bottom|margin|padding)\s*:)/im, detail: '检测到 CSS 动画直接驱动非 GPU 合成属性（width/height/top/left/margin/padding/filter），请改用 transform 与 opacity' },
  { rule: 'PERF_WILL_CHANGE_ABUSE', regex: /\bwill-change\s*:\s*all\b|\*\s*\{[^}]*\bwill-change\s*:/i, detail: '检测到滥用 will-change: all 或全局通配符 will-change' },
  { rule: 'OFFLINE_EXTERNAL_WEBFONT_CDN', regex: /fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|@import\s+url\(\s*['"]?https?:\/\/[^)'"]*font/i, detail: '检测到引入外链 WebFont CDN（Google Fonts / Typekit），违反离线沙盒 CSP 与小程序包体规范，请改用 .pipeline/design-tokens.css 中的终端原生系统字体栈 (--ff-font-sans / --ff-font-heading / --ff-font-numeric)' },
  { rule: 'OFFLINE_EXTERNAL_MOTION_CDN', regex: /(?:src|href)\s*=\s*['"]https?:\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|prod\.spline\.design|unpkg\.com\/@rive-app|cdn\.rive\.app)[^'"]*(?:gsap|three|rive|spline|lottie|lenis|framer)[^'"]*['"]/i, detail: '检测到外链动效/3D CDN 运行时（GSAP / Three / Rive / Spline / Lottie），违反零外链离线铁律，请直接复用内置 120fps motion-kit 原语与 WebGL 预设' },
];

const VALID_WEBGL_PRESETS = new Set([
  'beams', 'prism', 'aurora', 'mesh', 'cosmos', 'ribbon', 'rings', 'liquid', 'vortex', 'silk',
  'caustics', 'iridescent', 'contour', 'halftone',
]);

export interface PrototypeStaticIntegrityReport { valid: boolean; hasFatalSyntaxOrTagError: boolean; violations: string[]; }

const FUSED_TAG_RE = /<(svg|path|circle|rect|line|polygon|polyline|ellipse|g|div|span|button|input|section|article|header|footer|nav|main|form|label|img|a|canvas|table|thead|tbody|tr|th|td)(width|height|viewBox|class|id|style|fill|stroke|href|src|type|name|value|placeholder|data-[a-z-]+|aria-[a-z-]+)=/gi;

export function liftInlineStylesToClasses(html: string): { html: string; liftedCss: string } {
  const map = new Map<string, string>(), rules: string[] = [];
  const nextHtml = html.replace(/<([a-z][a-z0-9-]*)(\b[^>]*?)\s+style=(["'])([^"']+)\3([^>]*)>/gi, (full, tag: string, before: string, _q: string, rawCss: string, after: string) => {
    if (/^(?:svg|path|circle|rect|line|polygon|linearGradient|stop)$/i.test(tag)) return full;
    const decl = rawCss.trim().replace(/;+\s*$/, '');
    if (!decl) return `<${tag}${before}${after}>`;
    let cls = map.get(decl);
    if (!cls) { cls = `ff-p-s${map.size + 1}`; map.set(decl, cls); rules.push(`.${cls} { ${decl}; }`); }
    const attrs = `${before}${after}`;
    return /\bclass\s*=\s*(["'])([^"']*)\1/i.test(attrs)
      ? `<${tag}${attrs.replace(/\bclass\s*=\s*(["'])([^"']*)\1/i, (_m, q: string, ex: string) => `class=${q}${ex} ${cls}${q}`)}>`
      : `<${tag}${attrs} class="${cls}">`;
  });
  return { html: nextHtml, liftedCss: rules.length ? `/* Auto-lifted inline styles for S2/S4 strict-CSP parity */\n${rules.join('\n')}` : '' };
}

export function inspectPrototypeStaticIntegrity(html: string, extraTokensCss?: string | null): PrototypeStaticIntegrityReport {
  const violations: string[] = [];
  let fatal = false;
  const count = (re: RegExp) => (html.match(re) ?? []).length;

  const os = count(/<script\b[^>]*>/gi), cs = count(/<\/script\s*>/gi);
  if (os > cs) { fatal = true; violations.push(`HTML 内联 <script> 标签未闭合（共 ${os} 个起始标签但仅 ${cs} 个闭合标签，疑似输出截断）`); }
  const ost = count(/<style\b[^>]*>/gi), cst = count(/<\/style\s*>/gi);
  if (ost > cst) { fatal = true; violations.push(`HTML 内联 <style> 标签未闭合（${ost} 开 / ${cst} 闭，疑似输出被截断）`); }
  if (/(?:<!doctype\s+html|<html\b|<body\b)/i.test(html) && !/<\/(?:body|html)\s*>/i.test(html)) {
    fatal = true; violations.push('HTML 文档尾部缺少 </body> 或 </html> 闭合标签（疑似输出被截断，无法安全渲染）');
  }

  const fused = [...new Set([...html.matchAll(FUSED_TAG_RE)].map((m) => `<${m[1]}${m[2]}=`))].slice(0, 4);
  if (fused.length) { fatal = true; violations.push(`HTML 标签与属性缺少空格粘连 (${fused.join(', ')})，会导致浏览器识别为未知标签、SVG 图标渲染为空白方框`); }

  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const unclosed: string[] = [];
  for (const m of markup.matchAll(/<[a-z][a-z0-9-]*\s+[^>]*>/gi)) {
    if (/=\s*["']/.test(m[0]!.replace(/=\s*"[^"]*"/g, '=').replace(/=\s*'[^']*'/g, '='))) {
      unclosed.push(m[0]!.slice(0, 64));
      if (unclosed.length >= 3) break;
    }
  }
  if (unclosed.length) { fatal = true; violations.push(`HTML 标签属性引号未闭合 (${unclosed.join(' ; ')})，会吞噬后续 DOM 节点导致卡片样式错乱`); }

  if (/<[a-z0-9-]+\b[^>]*\bdata-ff-icon\s*=\s*(?:""|''|\s*>)/i.test(markup)) violations.push('存在空的 data-ff-icon="" 图标占位，必须填写有效内置矢量图标名');
  if (/<img\b[^>]*\bsrc\s*=\s*(?:""|''|"#"|'#')/i.test(markup)) violations.push('存在空 src 的 <img> 破损图片占位，请改用内置 <i data-ff-icon="..."> 矢量图标或合法 data:image/svg+xml 图形');
  if (/原型状态切换|class=["'][^"']*\bdevbar\b[^"']*["']/i.test(markup) || (/骨架加载/.test(markup) && /空态/.test(markup) && /(?:离线错误|异常态|错误态)/.test(markup))) {
    violations.push('禁止在面向终端用户的界面顶部摆放「正常 / 骨架加载 / 空态 / 离线错误」调试状态切换栏（.devbar）');
  }
  for (const pm of markup.matchAll(/<canvas\b[^>]*\bdata-ff-webgl\s*=\s*["']([^"']+)["']/gi)) {
    const presetName = pm[1]!.trim().toLowerCase();
    if (presetName && !VALID_WEBGL_PRESETS.has(presetName)) {
      fatal = true;
      violations.push(`[INVALID_WEBGL_PRESET] 检测到未注册的 WebGL 预设 "${presetName}"，合法值为：${[...VALID_WEBGL_PRESETS].join('|')}`);
    }
  }

  const htmlIds = new Set([...markup.matchAll(/\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/gi)].map((m) => m[1]!));
  const stageIds = [...markup.matchAll(/<canvas\b([^>]*\bdata-(?:ff-)?(?:webgl|globe)\b[^>]*)>/gi)].map((m) => m[1]?.match(/\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/i)?.[1]).filter(Boolean) as string[];
  let idx = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    idx++;
    const attrs = m[1] ?? '', code = m[2] ?? '';
    if (!code.trim() || /\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(attrs)) continue;
    const probe = /\btype\s*=\s*["']module["']/i.test(attrs)
      ? code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '').replace(/^\s*import\s+['"][^'"]+['"]\s*;?/gm, '').replace(/^\s*export\s+default\s+/gm, '').replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class|\{)/gm, '')
      : code;
    try { new vm.Script(probe, { filename: `prototype-inline-script-${idx}.js` }); } catch (err) {
      fatal = true;
      const first = err instanceof Error ? (err.stack ?? err.message).split('\n').slice(0, 3).join(' ').trim() : String(err);
      violations.push(`内联 <script> 存在 JavaScript 语法错误，导致页面全部点击/弹窗/折叠交互失效 (${first.slice(0, 220)})`);
    }
    for (const cid of stageIds) {
      if (new RegExp(`['"#]${cid}['"]`).test(code) && /\.getContext\s*\(\s*['"](?:2d|webgl|webgl2|experimental-webgl)['"]/.test(code)) {
        fatal = true; violations.push(`3D 画布 #${cid} 同时声明了 data-ff-webgl/data-ff-globe 且内联脚本又调用了 getContext()，双渲染器争抢同一画布`);
      }
    }
    if (/\b(?:createShader|shaderSource)\s*\(/.test(code)) {
      fatal = true; violations.push('禁止在内联脚本中盲写原生 GLSL/WebGL 着色器 (gl.createShader/shaderSource)，请直接使用内置 `<canvas data-ff-webgl="...">` 或 `<canvas data-ff-globe>`');
    }
    if (/\.innerHTML\s*[+]?=/.test(code)) violations.push('设计稿内联脚本中使用了 `.innerHTML =` 拼接 HTML/SVG（违反 P0 安全底线）；请改用 `document.createElement` / `ForgeFlowUI.el()`');
    for (const lm of code.matchAll(/addEventListener\(\s*['"](?:scroll|pointermove)['"]\s*,\s*(?:function\b[^{]*|\([^)]*\)\s*=>)\s*\{([^}]{0,420})\}/g)) {
      const handlerBody = lm[1] ?? '';
      if (/\.getBoundingClientRect\s*\(/.test(handlerBody) && !/requestAnimationFrame/.test(handlerBody)) {
        violations.push('[PERF_SCROLL_LAYOUT_THRASH] 检测到在 scroll / pointermove 监听回调内未经 requestAnimationFrame 缓存直接调用 getBoundingClientRect()，请改为 pointerenter/resize 缓存或使用内置 motion-kit 原语');
        break;
      }
    }
    for (const fm of code.matchAll(/\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)) {
      const fn = fm[1]!;
      if (htmlIds.has(fn) && new RegExp(`\\b${fn}\\s*\\.\\s*addEventListener\\s*\\(`).test(code)) {
        fatal = true; violations.push(`内联 <script> 中函数名 "${fn}()" 与 HTML id="${fn}" 重名并直接调用了 ${fn}.addEventListener(...)，请改用 document.getElementById('${fn}')`);
      }
    }
  }

  const combinedCss = [
    extraTokensCss ?? '',
    ...[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? ''),
    ...[...html.matchAll(/\bstyle\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] ?? ''),
  ].join('\n');
  const defined = new Set([
    ...[...combinedCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]!),
    ...[...html.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)].map((m) => m[1]!),
  ]);
  const missing = [...new Set([...combinedCss.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g)].filter((m) => m[2] === ')' && !defined.has(m[1]!)).map((m) => m[1]!))];
  if (missing.length) violations.push(`使用了未定义且无回退值的 CSS 变量 (${missing.slice(0, 6).join(', ')})，会导致卡片 padding 或区块间距坍缩为 0px`);

  const bgHex = combinedCss.match(/--ff-color-bg\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  const textHex = combinedCss.match(/--ff-color-text\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  if (bgHex && textHex) {
    const ratio = computeContrastRatio(bgHex, textHex);
    if (ratio !== null && ratio < 4.5) violations.push(`[WCAG_LOW_CONTRAST] 背景色 ${bgHex} 与正文色 ${textHex} 对比度仅为 ${ratio}:1（低于 WCAG AA 4.5:1 标准）`);
  }

  // Mobile/mini-program bottom TabBar floating-sticky detection (without full-height flex column shell)
  const hasStickyBottomTabbar = /(?:\.(?:tabbar|tab-bar|bottom-nav|bottom-bar)\b|nav\[role=["']tablist["']\])[^{}]*\{[^}]*\bposition\s*:\s*sticky\b[^}]*\bbottom\s*:\s*0\b[^}]*\}/i.test(combinedCss)
    || /(?:\.(?:tabbar|tab-bar|bottom-nav|bottom-bar)\b|nav\[role=["']tablist["']\])[^{}]*\{[^}]*\bbottom\s*:\s*0\b[^}]*\bposition\s*:\s*sticky\b[^}]*\}/i.test(combinedCss);
  if (hasStickyBottomTabbar) {
    const hasFlexColShell = /\bflex-direction\s*:\s*column\b/i.test(combinedCss);
    const hasMainFlexGrow = /\bmain\s*\{[^}]*\bflex\s*:\s*1(?:\s|;|})/i.test(combinedCss)
      || /(?:\.(?:tabbar|tab-bar|bottom-nav|bottom-bar)\b|nav\[role=["']tablist["']\])[^{}]*\{[^}]*\bmargin-top\s*:\s*auto\b/i.test(combinedCss);
    if (!hasFlexColShell || !hasMainFlexGrow) {
      violations.push('[MOBILE_FLOATING_TABBAR] 检测到移动端底部 TabBar 仅使用 position: sticky; bottom: 0 但外层容器缺少全高 Flex 撑底布局，在短内容或空状态页面会导致 TabBar 随内容上浮悬空；请改用 position: fixed; left: 0; right: 0; bottom: 0（并给 main 预留底部安全间距），或为外层壳设置 display: flex; flex-direction: column; min-height: 100dvh 且 main { flex: 1 0 auto } + TabBar { margin-top: auto }');
    }
  }

  for (const r of ANTI_SLOP_RULES) if (r.regex.test(html)) violations.push(`[${r.rule}] ${r.detail}`);
  return { valid: violations.length === 0, hasFatalSyntaxOrTagError: fatal, violations };
}
