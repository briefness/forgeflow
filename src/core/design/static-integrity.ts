/**
 * Prototype Static Integrity Compiler & CSP Inline-Style Lifter
 * (`src/core/design/static-integrity.ts`).
 *
 * Extracted from `src/core/design-system.ts` for modular maintainability:
 *  - `liftInlineStylesToClasses()`: lifts static inline `style="..."` into `.ff-p-sN` CSS classes
 *    so BOTH S2 sandbox previews and S4 strict-CSP (`style-src 'self'`) production apps match 1:1.
 *  - `inspectPrototypeStaticIntegrity()`: catches truncated HTML, fused tag attributes, unclosed
 *    attribute quotes, debug state bars, inline JS syntax errors via `node:vm`, dual-renderer
 *    canvas collisions, blind hand-coded GLSL shaders, `.innerHTML =` XSS, undefined CSS vars,
 *    and anti-slop meta-copy leakage.
 */
import vm from 'node:vm';
import { computeContrastRatio } from './aesthetic-director.js';

export const ANTI_SLOP_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'SLOP_PURPLE_BLUE_GRADIENT',
    regex:
      /(?:from-(?:indigo|purple|violet|blue)-[4567]00[\s\S]{0,60}to-(?:purple|violet|pink|fuchsia|indigo)-[4567]00)|(?:linear-gradient\([^)]*(?:#6366f1|#8b5cf6|#a855f7)[^)]*(?:#8b5cf6|#a855f7|#ec4899|#3b82f6))/i,
    detail: '检测到高频 AI 味蓝紫/紫粉渐变，建议改用 DESIGN.md 约定的克制 60-30-10 配色方案',
  },
  {
    rule: 'SLOP_GENERIC_AI_COPY',
    regex:
      /\b(?:Lorem ipsum|Revolutionize your workflow|Seamless AI-powered|Supercharge your productivity)\b|一站式智能赋能|颠覆传统工作流/i,
    detail: '检测到典型 AI 味空泛营销文案或 Lorem ipsum 占位文本，请替换为贴合业务的真实微文案',
  },
  {
    rule: 'SLOP_PROMPT_META_LEAKAGE',
    regex:
      /不是三张空泛概念卡|骨架屏、异常重试和空态|异常重试和空态全部可直接体验|领域真实币种|支持\s*Tab\s*聚焦、?\s*Enter\s*展开|所有行情为本地\s*Mock\s*数据|为本地\s*Mock\s*数据|仅保留你的自选偏好/,
    detail: '检测到将内部 PRD/工程术语（如“本地 Mock 数据 / 骨架屏 / 不是三张空泛概念卡”）直接暴露在面向用户的界面文案中，请改为真实自然的产品业务表达',
  },
  {
    rule: 'SLOP_EMOJI_UI_ICONS',
    regex: /(?:🚀|✨|🔥|💡|🎯|⚡){2,}|<button[^>]*>\s*(?:🚀|✨|🔥|💡|🎯)/,
    detail: '检测到按钮或界面中堆砌原始 Emoji 当图标，建议改用规范 SVG 图标或简洁文字',
  },
  {
    rule: 'SLOP_TRANSITION_ALL',
    regex: /\btransition\s*:\s*all\b|\btransition-all\b/i,
    detail: '检测到 transition: all / transition-all，动效请明确限定 GPU 合成属性（transform / opacity）并遵循 design-tokens.css 动效时长',
  },
  {
    rule: 'SLOP_FLOATING_GLOW_BLOBS',
    regex: /\bblur-3xl\b[\s\S]{0,120}\b(?:rounded-full|opacity-(?:20|30|40))\b/i,
    detail: '检测到典型 AI Landing Page 彩色悬浮发光球（blur-3xl + rounded-full），请改用克制网格/纸纹表面肌理',
  },
  {
    rule: 'SLOP_NAKED_OUTLINE_NONE',
    regex: /\boutline-none\b(?![^\n>]{0,120}\bfocus(?:-visible)?:(?:ring|outline|border))/,
    detail: '检测到移除焦点轮廓（outline-none）却未提供 focus-visible 替代高亮，破坏键盘无障碍体验',
  },
  {
    rule: 'SLOP_OVERSIZED_BILLBOARD_FONT',
    regex:
      /font-size\s*:[^;}\n]*(?<![.\d])(?:(?:[5-9]|\d{2,})(?:\.\d+)?\s*rem\b|(?:[7-9]\d|\d{3,})(?:\.\d+)?\s*px\b|(?:[7-9]\d|\d{2,})(?:\.\d+)?\s*vw\b)/i,
    detail: '检测到失控巨型字号（>=5rem / >=70px / >=7vw），会撑爆首屏视口并造成中文单字孤行；H1 请控制在 clamp(2rem, 3.6vw, 3.25rem) 以内',
  },
  {
    rule: 'SLOP_HOSTILE_CONTROL_MOTION',
    regex:
      /<(?:form|table|thead|tbody|tr|input|textarea|select)\b[^>]*\bdata-ff-(?:tilt|magnetic)\b|<button\b[^>]*\bdata-ff-magnetic\b[^>]*>[^<]*(?:删除|移除|清空|注销|取消|delete|remove|destroy|cancel)/i,
    detail: '检测到在表单/表格/输入框或危险删除/取消按钮上滥用 3D 倾斜（data-ff-tilt）或磁吸（data-ff-magnetic），严重干扰输入与点击精度',
  },
  {
    rule: 'PERF_NON_COMPOSITED_ANIMATION',
    regex:
      /\btransition\s*:[^;}\n]*(?:^|[,:\s])(?:width|height|top|left|right|bottom|margin|padding|filter)\s+\d|@keyframes\s+[\w-]+\s*\{(?:\s*(?:from|to|\d+%)\s*\{[^{}]*\b(?:width|height|top|left|right|bottom|margin|padding)\s*:|[^{}]*\b(?:width|height|top|left|right|bottom|margin|padding)\s*:)/im,
    detail: '检测到 CSS 动画/过渡直接驱动非 GPU 合成属性（width/height/top/left/margin/padding/filter），会引发主线程高频重排重绘掉帧；请一律改用 transform (translate3d/scale) 与 opacity',
  },
  {
    rule: 'PERF_WILL_CHANGE_ABUSE',
    regex: /\bwill-change\s*:\s*all\b|\*\s*\{[^}]*\bwill-change\s*:/i,
    detail: '检测到滥用 will-change: all 或全局通配符 will-change，会导致浏览器合成层显存暴涨卡顿；请仅在 :hover/:focus-visible 按需激活 transform/opacity',
  },
];

export interface PrototypeStaticIntegrityReport {
  valid: boolean;
  hasFatalSyntaxOrTagError: boolean;
  violations: string[];
}

const FUSED_HTML_TAG_RE =
  /<(svg|path|circle|rect|line|polygon|polyline|ellipse|g|div|span|button|input|section|article|header|footer|nav|main|form|label|img|a|canvas|table|thead|tbody|tr|th|td)(width|height|viewBox|class|id|style|fill|stroke|href|src|type|name|value|placeholder|data-[a-z-]+|aria-[a-z-]+)=/gi;

export function liftInlineStylesToClasses(html: string): { html: string; liftedCss: string } {
  const liftedStyleMap = new Map<string, string>();
  const liftedStyleRules: string[] = [];
  const nextHtml = html.replace(
    /<([a-z][a-z0-9-]*)(\b[^>]*?)\s+style=(["'])([^"']+)\3([^>]*)>/gi,
    (full, tag: string, before: string, _q: string, rawCss: string, after: string) => {
      if (/^(?:svg|path|circle|rect|line|polygon|linearGradient|stop)$/i.test(tag)) return full;
      const decl = rawCss.trim().replace(/;+\s*$/, '');
      if (!decl) return `<${tag}${before}${after}>`;
      let cls = liftedStyleMap.get(decl);
      if (!cls) {
        cls = `ff-p-s${liftedStyleMap.size + 1}`;
        liftedStyleMap.set(decl, cls);
        liftedStyleRules.push(`.${cls} { ${decl}; }`);
      }
      const combinedAttrs = `${before}${after}`;
      if (/\bclass\s*=\s*(["'])([^"']*)\1/i.test(combinedAttrs)) {
        const patched = combinedAttrs.replace(
          /\bclass\s*=\s*(["'])([^"']*)\1/i,
          (_cm, cq: string, existing: string) => `class=${cq}${existing} ${cls}${cq}`
        );
        return `<${tag}${patched}>`;
      }
      return `<${tag}${combinedAttrs} class="${cls}">`;
    }
  );
  const liftedCss =
    liftedStyleRules.length > 0
      ? `/* Auto-lifted inline styles for S2/S4 strict-CSP style-src 'self' parity */\n${liftedStyleRules.join('\n')}`
      : '';
  return { html: nextHtml, liftedCss };
}

export function inspectPrototypeStaticIntegrity(
  html: string,
  extraTokensCss?: string | null
): PrototypeStaticIntegrityReport {
  const violations: string[] = [];
  let hasFatalSyntaxOrTagError = false;

  // 0. Truncated HTML / unclosed <script> or <style> detection
  const openScriptCount = (html.match(/<script\b[^>]*>/gi) ?? []).length;
  const closeScriptCount = (html.match(/<\/script\s*>/gi) ?? []).length;
  if (openScriptCount > closeScriptCount) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 内联 <script> 标签未闭合（共 ${openScriptCount} 个起始标签但仅 ${closeScriptCount} 个闭合标签，疑似模型输出被 max_tokens 截断，会导致整页动态列表与交互全部空白失效）`
    );
  }
  const openStyleCount = (html.match(/<style\b[^>]*>/gi) ?? []).length;
  const closeStyleCount = (html.match(/<\/style\s*>/gi) ?? []).length;
  if (openStyleCount > closeStyleCount) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 内联 <style> 标签未闭合（${openStyleCount} 开 / ${closeStyleCount} 闭，疑似输出被截断）`
    );
  }
  if (/(?:<!doctype\s+html|<html\b|<body\b)/i.test(html) && !/<\/(?:body|html)\s*>/i.test(html)) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      'HTML 文档尾部缺少 </body> 或 </html> 闭合标签（疑似输出被截断，无法安全渲染）'
    );
  }

  // 1. Fused HTML tag attribute check (e.g. <svgwidth="19")
  FUSED_HTML_TAG_RE.lastIndex = 0;
  const fusedMatches: string[] = [];
  let fm: RegExpExecArray | null = FUSED_HTML_TAG_RE.exec(html);
  while (fm && fusedMatches.length < 4) {
    const snippet = `<${fm[1]}${fm[2]}=`;
    if (!fusedMatches.includes(snippet)) fusedMatches.push(snippet);
    fm = FUSED_HTML_TAG_RE.exec(html);
  }
  if (fusedMatches.length > 0) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 标签与属性缺少空格粘连 (${fusedMatches.join(', ')})，会导致浏览器识别为未知标签、SVG 图标渲染为空白方框`
    );
  }

  // 1b. Unclosed attribute quote inside HTML opening tags
  const markupWithoutScriptsAndStyles = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const unclosedTagHits: string[] = [];
  const openTagRe = /<[a-z][a-z0-9-]*\s+[^>]*>/gi;
  let tm: RegExpExecArray | null = openTagRe.exec(markupWithoutScriptsAndStyles);
  while (tm && unclosedTagHits.length < 3) {
    const tagText = tm[0]!;
    const stripped = tagText
      .replace(/=\s*"[^"]*"/g, '=')
      .replace(/=\s*'[^']*'/g, '=');
    if (/=\s*["']/.test(stripped)) {
      unclosedTagHits.push(tagText.slice(0, 64));
    }
    tm = openTagRe.exec(markupWithoutScriptsAndStyles);
  }
  if (unclosedTagHits.length > 0) {
    hasFatalSyntaxOrTagError = true;
    violations.push(
      `HTML 标签属性引号未闭合 (${unclosedTagHits.join(' ; ')})，会吞噬后续 DOM 节点导致卡片样式错乱`
    );
  }

  // 1c. Empty icon, empty <img> placeholder, and leaked debug state-switcher bars
  if (/<[a-z0-9-]+\b[^>]*\bdata-ff-icon\s*=\s*(?:""|''|\s*>)/i.test(markupWithoutScriptsAndStyles)) {
    violations.push(
      '存在空的 data-ff-icon="" 图标占位，必须填写有效内置矢量图标名（如 shield-check / sparkles / coins / chart / zap 等 78+ 图标）'
    );
  }
  if (/<img\b[^>]*\bsrc\s*=\s*(?:""|''|"#"|'#')/i.test(markupWithoutScriptsAndStyles)) {
    violations.push(
      '存在空 src 的 <img> 破损图片占位，请改用内置 <i data-ff-icon="..."> 矢量图标或合法 data:image/svg+xml 图形'
    );
  }
  if (
    /原型状态切换|class=["'][^"']*\bdevbar\b[^"']*["']/i.test(markupWithoutScriptsAndStyles) ||
    (/骨架加载/.test(markupWithoutScriptsAndStyles) &&
      /空态/.test(markupWithoutScriptsAndStyles) &&
      /(?:离线错误|异常态|错误态)/.test(markupWithoutScriptsAndStyles))
  ) {
    violations.push(
      '禁止在面向终端用户的界面顶部摆放「正常 / 骨架加载 / 空态 / 离线错误」调试状态切换栏（.devbar）；加载态/空态/错误态应通过真实交互自然触发（如点击刷新、搜索无结果）'
    );
  }

  // 2. Inline <script> JS syntax compilation, dual-canvas lock, blind GLSL & innerHTML hygiene
  const htmlIds = new Set<string>();
  const idAttrRe = /\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/gi;
  let idm: RegExpExecArray | null = idAttrRe.exec(markupWithoutScriptsAndStyles);
  while (idm) {
    if (idm[1]) htmlIds.add(idm[1]);
    idm = idAttrRe.exec(markupWithoutScriptsAndStyles);
  }
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm: RegExpExecArray | null = scriptRe.exec(html);
  let scriptIdx = 0;
  while (sm) {
    scriptIdx += 1;
    const attrs = sm[1] ?? '';
    const code = sm[2] ?? '';
    const isJsonOrImportMap = /\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(
      attrs
    );
    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);
    if (!isJsonOrImportMap && code.trim().length > 0) {
      const syntaxProbe = isModule
        ? code
            .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '')
            .replace(/^\s*import\s+['"][^'"]+['"]\s*;?/gm, '')
            .replace(/^\s*export\s+default\s+/gm, '')
            .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class|\{)/gm, '')
        : code;
      try {
        new vm.Script(syntaxProbe, { filename: `prototype-inline-script-${scriptIdx}.js` });
      } catch (err) {
        hasFatalSyntaxOrTagError = true;
        const msg = err instanceof Error ? err.message : String(err);
        const stackFirst = err instanceof Error ? (err.stack ?? '').split('\n').slice(0, 3).join(' ').trim() : msg;
        violations.push(
          `内联 <script> 存在 JavaScript 语法错误，导致页面全部点击/弹窗/折叠交互失效 (${stackFirst.slice(0, 220)})`
        );
      }
      const stageCanvasRe = /<canvas\b([^>]*\bdata-(?:ff-)?(?:webgl|globe)\b[^>]*)>/gi;
      let scm: RegExpExecArray | null = stageCanvasRe.exec(markupWithoutScriptsAndStyles);
      while (scm) {
        const idMatch = scm[1]?.match(/\bid\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]*)["']/i);
        const canvasId = idMatch?.[1];
        if (
          canvasId &&
          new RegExp(`['"#]${canvasId}['"]`).test(code) &&
          /\.getContext\s*\(\s*['"](?:2d|webgl|webgl2|experimental-webgl)['"]/.test(code)
        ) {
          hasFatalSyntaxOrTagError = true;
          violations.push(
            `3D 画布 #${canvasId} 同时声明了 data-ff-webgl/data-ff-globe 且内联脚本又调用了 getContext()，双渲染器争抢同一画布会导致 S2 与 S4 动效完全不一致（请只使用内置 data-ff-webgl，或移除 data-ff-webgl 仅保留自研画布）`
          );
        }
        scm = stageCanvasRe.exec(markupWithoutScriptsAndStyles);
      }
      if (/\b(?:createShader|shaderSource)\s*\(/.test(code)) {
        hasFatalSyntaxOrTagError = true;
        violations.push(
          '禁止在内联脚本中盲写原生 GLSL/WebGL 着色器 (gl.createShader/shaderSource)，极易出现渲染瑕疵与性能失控；请直接使用已验证的内置 GPU 舞台 `<canvas data-ff-webgl="liquid|vortex|silk|mesh|aurora|ribbon|rings|prism|cosmos" data-ff-primary="..." data-ff-accent="...">` 或 `<canvas data-ff-globe>`'
        );
      }
      if (/\.innerHTML\s*[+]?=/.test(code)) {
        violations.push(
          '设计稿内联脚本中使用了 `.innerHTML =` 拼接 HTML/SVG（违反 P0 安全底线且导致 S4 重写漂移）；请改用 `document.createElement` / `ForgeFlowUI.el()` 与内置 `<i data-ff-icon="..."></i>`'
        );
      }
      const fnDeclRe = /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
      let fnm: RegExpExecArray | null = fnDeclRe.exec(code);
      while (fnm) {
        const fnName = fnm[1]!;
        if (htmlIds.has(fnName) && new RegExp(`\\b${fnName}\\s*\\.\\s*addEventListener\\s*\\(`).test(code)) {
          hasFatalSyntaxOrTagError = true;
          violations.push(
            `内联 <script> 中函数名 "${fnName}()" 与 HTML id="${fnName}" 重名并直接调用了 ${fnName}.addEventListener(...)，会导致运行时 TypeError 崩溃；请改用 document.getElementById('${fnName}')`
          );
        }
        fnm = fnDeclRe.exec(code);
      }
    }
    sm = scriptRe.exec(html);
  }

  // 3. Undefined fallback-less CSS custom property check
  const combinedCss = [
    extraTokensCss ?? '',
    ...Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)).map((m) => m[1] ?? ''),
    ...Array.from(html.matchAll(/\bstyle\s*=\s*["']([^"']+)["']/gi)).map((m) => m[1] ?? ''),
  ].join('\n');
  const definedVars = new Set<string>();
  for (const dm of combinedCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    if (dm[1]) definedVars.add(dm[1]);
  }
  for (const jm of html.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) {
    if (jm[1]) definedVars.add(jm[1]);
  }
  const missingVars: string[] = [];
  for (const um of combinedCss.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g)) {
    const varName = um[1];
    const sep = um[2];
    if (varName && sep === ')' && !definedVars.has(varName) && !missingVars.includes(varName)) {
      missingVars.push(varName);
    }
  }
  if (missingVars.length > 0) {
    violations.push(
      `使用了未定义且无回退值的 CSS 变量 (${missingVars.slice(0, 6).join(', ')})，会导致卡片 padding 或区块间距坍缩为 0px`
    );
  }

  // 4. Deterministic WCAG AA Text/Background Contrast Guard on :root tokens
  const bgHex = combinedCss.match(/--ff-color-bg\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  const textHex = combinedCss.match(/--ff-color-text\s*:\s*(#[0-9a-f]{3,6})/i)?.[1];
  if (bgHex && textHex) {
    const ratio = computeContrastRatio(bgHex, textHex);
    if (ratio !== null && ratio < 4.5) {
      violations.push(
        `[WCAG_LOW_CONTRAST] 背景色 ${bgHex} 与正文色 ${textHex} 对比度仅为 ${ratio}:1（低于 WCAG AA 4.5:1 标准），请提高文字与背景明暗反差`
      );
    }
  }

  // 5. Anti-Slop & Prompt Meta-Copy Leakage rules
  for (const rule of ANTI_SLOP_RULES) {
    if (rule.regex.test(html)) {
      violations.push(`[${rule.rule}] ${rule.detail}`);
    }
  }

  return {
    valid: violations.length === 0,
    hasFatalSyntaxOrTagError,
    violations,
  };
}
