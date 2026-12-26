import vm from 'node:vm';
import { auditCssColorDiscipline, evaluateTokenColorHarmony } from './color-harmony.js';
import { resolvePlatformBucket } from './trait-pool.js';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';

export const ANTI_SLOP_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  { rule: 'SLOP_PURPLE_BLUE_GRADIENT', regex: /(?:from-(?:indigo|purple|violet|blue)-[4567]00[\s\S]{0,60}to-(?:purple|violet|pink|fuchsia|indigo)-[4567]00)|(?:linear-gradient\([^)]*(?:#6366f1|#8b5cf6|#a855f7)[^)]*(?:#8b5cf6|#a855f7|#ec4899|#3b82f6))/i, detail: '检测到高频 AI 味蓝紫/紫粉渐变，建议改用 DESIGN.md 约定的克制 60-30-10 配色方案' },
  { rule: 'SLOP_GENERIC_AI_COPY', regex: /\b(?:Lorem ipsum|Revolutionize your workflow|Seamless AI-powered|Supercharge your productivity|foo@bar\.com|example@example\.com)\b|一站式智能赋能|颠覆传统工作流|赋能千行百业|开启全新时代|开启智能新纪元|重塑行业格局|打造极致体验|智慧新纪元|万物互联新时代|示例数据\s*[1-9]|测试用户\s*[1-9]|(?<=>)\s*Test\s*[1-9]\s*(?=<)/i, detail: '检测到典型 AI 味空泛营销文案或假占位数据（如 Lorem ipsum / 赋能千行百业 / 示例数据 1 / Test 1），请替换为贴合业务的真实微文案' },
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
  'caustics', 'iridescent', 'contour', 'halftone', 'particles', 'polyhedron',
  'constellation-globe', 'orbital-sculpture', 'terrain-lattice', 'kinetic-swarm',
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

export function inspectPrototypeStaticIntegrity(
  html: string,
  extraTokensCss?: string | null,
  opts?: { designCreativity?: number; isMobile?: boolean; allowInvertedSections?: boolean; formFactor?: TerminalFormFactor }
): PrototypeStaticIntegrityReport {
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
  const hasDeclarativeStage = /<canvas\b[^>]*\bdata-(?:ff-)?(?:webgl|scene|globe)\b/i.test(markup);
  const stageIds = [...markup.matchAll(/<canvas\b([^>]*\bdata-(?:ff-)?(?:webgl|scene|globe)\b[^>]*)>/gi)].map((m) => m[1]?.match(/\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/i)?.[1]).filter(Boolean) as string[];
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
    let flaggedStageHijack = false;
    for (const cid of stageIds) {
      if (new RegExp(`['"#]${cid}['"]`).test(code) && /\.getContext\s*\(\s*['"](?:2d|webgl|webgl2|experimental-webgl)['"]/.test(code)) {
        fatal = true; flaggedStageHijack = true;
        violations.push(`[WEBGL_CANVAS_HIJACK] 3D 画布 #${cid} 同时声明了 data-ff-webgl/data-ff-scene/data-ff-globe 且内联脚本又调用了 getContext()，双渲染器争抢同一画布`);
      }
    }
    if (
      !flaggedStageHijack &&
      hasDeclarativeStage &&
      /querySelector(?:All)?\s*\([^)]*data-(?:ff-)?(?:webgl|scene|globe)[^)]*\)/i.test(code) &&
      /\.getContext\s*\(\s*['"](?:2d|webgl|webgl2|experimental-webgl)['"]/.test(code)
    ) {
      fatal = true;
      violations.push('[WEBGL_CANVAS_HIJACK] 内联脚本通过属性选择器对已声明 data-ff-webgl/data-ff-scene/data-ff-globe 的画布调用了 getContext()，会与内置 WebGL 引擎争抢画布导致白雾空屏或 null.setTransform 运行时崩溃；请直接删除自定义 canvas 绘制脚本，交由内置引擎自动渲染');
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
  const surfaceHex = combinedCss.match(/--ff-color-surface\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  const textHex =
    combinedCss.match(/--ff-color-text\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combinedCss.match(/--(?:ff-)?color-ink\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  const textMutedHex =
    combinedCss.match(/--ff-color-text-muted\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combinedCss.match(/--ff-color-muted\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  const primaryHex =
    combinedCss.match(/--ff-color-primary\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combinedCss.match(/--ff-accent-1\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  const onPrimaryHex =
    combinedCss.match(/--ff-color-on-primary\s*:\s*(#[0-9a-f]{3,6})/i)?.[1] ??
    combinedCss.match(/--ff-(?:color-)?on-accent\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  violations.push(...evaluateTokenColorHarmony({
    bg: bgHex, surface: surfaceHex, text: textHex, textMuted: textMutedHex, primary: primaryHex, onPrimary: onPrimaryHex,
  }));
  violations.push(...auditCssColorDiscipline(combinedCss));

  // Quantitative Motion Budget Gates
  const heavy3dCount = (markup.match(/<canvas\b[^>]*\bdata-(?:ff-)?(?:webgl|scene|globe)\b/gi) ?? []).length;
  if (heavy3dCount > 1) {
    violations.push(`[MOTION_MULTI_HEAVY_3D] 检测到 ${heavy3dCount} 个重型 3D/WebGL 画布，违反「一屏一主角」配额（整页最多 1 个），请移除多余 3D 画布`);
  }
  const cssWithoutReducedMotion = combinedCss.replace(/@media\s*\([^)]*prefers-reduced-motion[^)]*\)\s*\{[\s\S]*?\}\s*\}/gi, '');
  const infiniteLoopRules = [...cssWithoutReducedMotion.matchAll(/([^{};]{0,120})\{([^}]*\banimation[^;{}]*\binfinite\b[^}]*)\}/gi)]
    .filter((m) => !/(?:spinner|loading|skeleton|pulse|shimmer|ff-pulse|animate-pulse)/i.test(m[1] ?? ''));
  if (infiniteLoopRules.length > 3) {
    violations.push(`[MOTION_EXCESSIVE_INFINITE_LOOPS] 检测到 ${infiniteLoopRules.length} 处非加载态 infinite 循环动画，违反动效克制配额（上限 3 处）；请仅保留 1 处低对比度环境循环`);
  }
  for (const km of combinedCss.matchAll(/@keyframes\s+([a-zA-Z0-9_-]+)\s*\{([\s\S]*?)\}\s*\}/gi)) {
    const kName = km[1] ?? '';
    const kBody = km[2] ?? '';
    if (/marquee|slide|drawer|sheet|modal|ticker|spin|rotate|orbit|wave|float|shimmer/i.test(kName)) continue;
    const oversized = [...kBody.matchAll(/translate[XY]?\(\s*(-?\d+(?:\.\d+)?)px/gi)].find((tm) => Math.abs(Number(tm[1])) > 48);
    if (oversized) {
      violations.push(`[MOTION_OVERSIZED_DISPLACEMENT] 入场动画 @keyframes ${kName} 位移达 ${oversized[1]}px（超出安全上限 48px，推荐 <=24px），易产生廉价飞入感`);
      break;
    }
  }
  if (/<(?:table|form)\b[^>]*\bdata-ff-(?:reveal|scroll-reveal|curtain|stagger-group)\b/i.test(markup)) {
    violations.push('[MOTION_WORKBENCH_ENTRANCE] 干活区降维违例：禁止在表格/表单上添加入场揭幕或级联动画（data-ff-reveal/curtain/stagger-group），交互区请仅保留 <=200ms 纯 CSS 反馈');
  }

  // Background-image text scrim gate
  const hasDesignAssetBg = /<img\b[^>]*\bsrc\s*=\s*["'][^"']*design-assets\//i.test(markup) || /background(?:-image)?\s*:\s*[^;{}]*url\(\s*['"]?[^)'"]*design-assets\//i.test(combinedCss);
  const hasHeadlineOverAsset = /<h[12]\b/i.test(markup) && hasDesignAssetBg;
  const hasGradientScrim = /(?:linear|radial)-gradient\(|\.scrim\b|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,|rgba\(\s*1\d\s*,/i.test(combinedCss);
  if (hasHeadlineOverAsset && !hasGradientScrim) {
    violations.push('[ASSET_TEXT_OVER_IMAGE_NO_SCRIM] 检测到标题与定制背景资产共存但缺少渐隐遮罩 (Gradient Scrim)，易造成文字在复杂图片上不可读；请叠加 linear-gradient/rgba 遮罩层');
  }

  // Platform-specific native skeleton gatekeeper rules
  if (opts?.formFactor) {
    const bucket = resolvePlatformBucket(opts.formFactor);
    if (bucket === 'miniprogram') {
      if (heavy3dCount > 0) {
        violations.push('[PLATFORM_MINIAPP_NO_3D] 小程序端严禁重型 WebGL/3D 画布，请改用轻量 SVG 或纯 CSS 动效以保障 60fps 与 2MB 主包体积');
      }
      if (/\bdata-ff-(?:scroll-scale|scroll-story|scroll-explode|curtain|hover-preview|dock)\b/i.test(markup)) {
        violations.push('[PLATFORM_MINIAPP_NO_WEB_CHOREO] 小程序端严禁 Web 滚动视差与桌面悬停预览原语，请使用原生轻量过渡与底部抽屉');
      }
    } else if (bucket === 'app') {
      if (heavy3dCount > 0) {
        violations.push('[PLATFORM_MOBILE_NO_HEAVY_WEBGL] 移动端 App 默认禁用重型 WebGL 画布，请改用原生弹簧转场、底部抽屉与轻量 2D/SVG 交互视觉');
      }
      if (/\bdata-ff-(?:scroll-scale|scroll-story|scroll-explode|hover-preview|dock)\b/i.test(markup)) {
        violations.push('[PLATFORM_MOBILE_NO_WEB_CHOREO] 移动端 App 严禁 Web 桌面悬停与滚动视差原语，请改用单手拇指热区、弹簧微交互与 Bottom Sheet');
      }
    } else if (bucket === 'desktop') {
      if (/\bdata-ff-(?:scroll-scale|scroll-story|scroll-explode|curtain)\b/i.test(markup)) {
        violations.push('[PLATFORM_DESKTOP_NO_WEB_PARALLAX] 桌面客户端严禁网页式滚动视差与营销揭幕动效，请保持精密多栏工作区与 <=150ms 瞬时微交互');
      }
      for (const hm of combinedCss.matchAll(/\bh1\b[^{]*\{([^}]*)\}/gi)) {
        const body = hm[1] ?? '';
        const pxMatch = body.match(/font-size\s*:\s*(\d+(?:\.\d+)?)\s*px/i);
        const remMatch = body.match(/font-size\s*:\s*(\d+(?:\.\d+)?)\s*rem/i);
        if ((pxMatch && Number(pxMatch[1]) >= 44) || (remMatch && Number(remMatch[1]) >= 3)) {
          violations.push('[PLATFORM_DESKTOP_OVERSIZED_H1] 桌面端 H1 字号过大，易显网页套壳感，请收紧至 20–36px 精密工具字阶');
          break;
        }
      }
    }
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

  const isMobileFormFactor = Boolean(
    opts?.isMobile ||
      (opts?.formFactor && ['miniprogram', 'mobile-cross', 'hybrid-mobile', 'native-ios', 'native-android'].includes(opts.formFactor))
  );
  if (isMobileFormFactor) {
    const cssWithoutMedia = combinedCss.replace(/@media\s*[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/gi, '');
    const hasOffscreenSheet =
      /(?:\.(?:ff-sheet|bottom-sheet|sheet)\b|\[data-ff-spring-sheet\])[^{}]*\{[^}]*translateY\s*\(\s*(?:10[0-9]|1[1-9]\d|[2-9]\d\d)%[^}]*\}/i.test(combinedCss) ||
      (/\bdata-ff-spring-sheet\b/i.test(markup) && /translateY\s*\(\s*(?:10[0-9]|1[1-9]\d|[2-9]\d\d)%/i.test(combinedCss));
    const hasShellOverflowVisible = /\.(?:ff-shell|phone-shell|app-shell)\b[^{}]*\{[^}]*\boverflow\s*:\s*visible\b[^}]*\}/i.test(cssWithoutMedia);
    if (hasOffscreenSheet && hasShellOverflowVisible) {
      violations.push('[MOBILE_SHELL_OVERFLOW_LEAK] 检测到移动端主壳 (.ff-shell) 设置了 overflow: visible 但包含 translateY(100%+) 底部抽屉，在 393px 真机视口下关闭态抽屉会直接外溢显示在底部 TabBar 下方；请将主壳改为 height: 100dvh; overflow: hidden 并让内部 main 独立滚动 (overflow-y: auto)');
    }
  }

  if (!opts?.allowInvertedSections && bgHex) {
    const cleanBg = bgHex.replace('#', '');
    const fullBg = cleanBg.length === 3 ? cleanBg.replace(/./g, '$&$&') : cleanBg;
    if (/^[0-9a-f]{6}$/i.test(fullBg)) {
      const toLin = (v: number) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; };
      const rootLum = 0.2126 * toLin(parseInt(fullBg.slice(0, 2), 16)) + 0.7152 * toLin(parseInt(fullBg.slice(2, 4), 16)) + 0.0722 * toLin(parseInt(fullBg.slice(4, 6), 16));
      if (rootLum >= 0.45) {
        const darkSlabRe = /(?:^|\})\s*(?:section|footer|main\s*>\s*div|\.[a-z0-9_-]*(?:section|band|slab|dark-band)[a-z0-9_-]*)[^{}]*\{[^}]*\bbackground(?:-color)?\s*:\s*(#0[0-9a-f]{5}|#1[0-5][0-9a-f]{4}|#000\b|#111\b)/i;
        const m = combinedCss.match(darkSlabRe);
        if (m) {
          violations.push(`[SECTION_POLARITY_BREAK] 浅色页面 (--ff-color-bg: ${bgHex}) 中存在硬编码深色区块背景 (${m[1]})，易造成黑白拼接割裂；请统一使用同极性 --ff-surface-1 / --ff-surface-2 / --ff-surface-elevated 表面层级`);
        }
      }
    }
  }
  if (
    /\bperspective\s*:\s*\d+/i.test(combinedCss) &&
    /\btransform-style\s*:\s*preserve-3d\b/i.test(combinedCss) &&
    /(?:\.(?:stage-halo|hero-halo|card-backdrop|stage-bg)|\[class\*=["']halo["']\]|position\s*:\s*absolute[^{}]*inset\s*:\s*0)[^{}]*\{[^}]*(?:-webkit-)?backdrop-filter\s*:\s*blur\(/i.test(combinedCss)
  ) {
    violations.push('[CSS_3D_BACKDROP_BLUR_CLIP] 检测到 3D 舞台 (perspective / preserve-3d) 同级存在 backdrop-filter: blur 背景层，Chrome 合成器在卡片旋转入负 Z 轴时会把卡片主体糊成毛玻璃白雾；请移除背景层的 backdrop-filter: blur（改用纯渐变+阴影），或将 perspective 仅隔离在卡片栈内部');
  }
  const allowAvantGardeDisplay = !opts?.isMobile && (opts?.designCreativity ?? 50) >= 66;
  const decorativeWatermarkRe = /::(?:before|after)|\.(?:footer-wordmark|watermark|statement-word|bg-word)\b/i;
  const nonDecorativeHtml = html.replace(/([^{}]+)\{([^{}]*)\}/g, (full, sel: string, body: string) =>
    decorativeWatermarkRe.test(sel) ? `${sel}{${body.replace(/font-size\s*:[^;}\n]+;?/gi, '')}}` : full
  );
  const runawayDisplayRe = /font-size\s*:[^;}\n]*(?<![.\d])(?:(?:[7-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:11[2-9]|1[2-9]\d|[2-9]\d\d|\d{4,})(?:\.\d+)?\s*px\b|(?:1\d|[2-9]\d|\d{3,})(?:\.\d+)?\s*vw\b)/i;
  for (const r of ANTI_SLOP_RULES) {
    if (r.rule === 'SLOP_OVERSIZED_BILLBOARD_FONT') {
      if (allowAvantGardeDisplay) {
        if (runawayDisplayRe.test(nonDecorativeHtml)) violations.push(`[${r.rule}] 先锋创意模式检测到失控字号（>=7rem / >=112px / >=10vw），请将主标题控制在 96px 以内`);
      } else if (r.regex.test(nonDecorativeHtml)) {
        violations.push(`[${r.rule}] ${r.detail}`);
      }
      continue;
    }
    if (r.rule === 'SLOP_GENERIC_AI_COPY') {
      if (r.regex.test(markup)) violations.push(`[${r.rule}] ${r.detail}`);
      continue;
    }
    if (r.regex.test(html)) violations.push(`[${r.rule}] ${r.detail}`);
  }
  return { valid: violations.length === 0, hasFatalSyntaxOrTagError: fatal, violations };
}
