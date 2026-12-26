import fs from 'node:fs';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { DESIGN_PROTOTYPE_REL, loadDesignSpec } from '../design-system.js';
import { extractPrototypeDesignSystemFromStrings } from '../design/mobile-prototype-promotion.js';
import { decodePngScanlines } from '../shadow-replay.js';
import type { VisualQaFinding } from '../visual-qa.js';
import { hasExpoRnEntry } from './rn-web-compiler.js';
import { hasNativeWxmlPages } from './wxml-compiler.js';

export function comparePrototypeToProductionPixels(
  protoPngPath: string,
  prodPngPath: string
): { diffPercent: number; fidelityPercent: number; comparedPixels: number; maxTileDiffPercent: number; hotTiles: number } | null {
  const a = decodePngScanlines(protoPngPath);
  const b = decodePngScanlines(prodPngPath);
  if (!a || !b || a.width < 16 || a.height < 16 || b.width < 16 || b.height < 16) return null;

  const TILE_COLS = 8, TILE_ROWS = 5;
  const tileStats = (w: number, h: number, sampleDiff: (x: number, y: number) => boolean) => {
    const tot = new Int32Array(TILE_COLS * TILE_ROWS);
    const bad = new Int32Array(TILE_COLS * TILE_ROWS);
    const stepX = Math.max(1, Math.floor(w / 320)), stepY = Math.max(1, Math.floor(h / 200));
    for (let y = 0; y < h; y += stepY) {
      const ty = Math.min(TILE_ROWS - 1, Math.floor((y * TILE_ROWS) / h));
      for (let x = 0; x < w; x += stepX) {
        const tx = Math.min(TILE_COLS - 1, Math.floor((x * TILE_COLS) / w));
        const idx = ty * TILE_COLS + tx;
        tot[idx] = (tot[idx] ?? 0) + 1;
        if (sampleDiff(x, y)) bad[idx] = (bad[idx] ?? 0) + 1;
      }
    }
    let maxTile = 0, hot = 0;
    for (let i = 0; i < tot.length; i++) {
      if (!tot[i]) continue;
      const pct = ((bad[i] ?? 0) / tot[i]!) * 100;
      if (pct > maxTile) maxTile = pct;
      if (pct > 52) hot++;
    }
    return { maxTileDiffPercent: Number(maxTile.toFixed(1)), hotTiles: hot };
  };

  if (a.width === b.width && a.height === b.height) {
    const compared = a.width * a.height;
    const diffBuf = Buffer.alloc(compared * 4);
    const diff = pixelmatch(a.raw, b.raw, diffBuf, a.width, a.height, { threshold: 0.14 });
    const diffPercent = Number(((diff / compared) * 100).toFixed(1));
    const ts = tileStats(a.width, a.height, (x, y) => {
      const i = (y * a.width + x) * 4;
      return diffBuf[i] === 255 && diffBuf[i + 1] === 0 && diffBuf[i + 2] === 0;
    });
    return { diffPercent, fidelityPercent: Number(Math.max(0, 100 - diffPercent).toFixed(1)), comparedPixels: compared, ...ts };
  }

  const cols = Math.min(a.width, b.width, 320);
  const rows = Math.min(a.height, b.height, 200);
  let compared = 0, differed = 0;
  const isDiffAt = (sx: number, sy: number) => {
    const y1 = Math.min(a.height - 1, Math.floor((sy * a.height) / rows));
    const y2 = Math.min(b.height - 1, Math.floor((sy * b.height) / rows));
    const x1 = Math.min(a.width - 1, Math.floor((sx * a.width) / cols));
    const x2 = Math.min(b.width - 1, Math.floor((sx * b.width) / cols));
    const i1 = (y1 * a.width + x1) * 4, i2 = (y2 * b.width + x2) * 4;
    return Math.abs(a.raw[i1]! - b.raw[i2]!) > 24 || Math.abs(a.raw[i1 + 1]! - b.raw[i2 + 1]!) > 24 || Math.abs(a.raw[i1 + 2]! - b.raw[i2 + 2]!) > 24;
  };
  for (let sy = 0; sy < rows; sy++) for (let sx = 0; sx < cols; sx++) { compared++; if (isDiffAt(sx, sy)) differed++; }
  const ts = tileStats(cols, rows, isDiffAt);
  const diffPercent = Number(((differed / Math.max(1, compared)) * 100).toFixed(1));
  return { diffPercent, fidelityPercent: Number(Math.max(0, 100 - diffPercent).toFixed(1)), comparedPixels: compared, ...ts };
}

function resolveProductionScreenshotName(workspacePath: string): string {
  const pipeDir = path.join(workspacePath, '.pipeline');
  for (const name of ['miniprogram-device-screenshot.png', 'mobile-device-screenshot.png', 'web-desktop-screenshot.png']) {
    if (fs.existsSync(path.join(pipeDir, name))) return name;
  }
  return 'web-desktop-screenshot.png';
}

function collectMobileSourceText(workspacePath: string, isRn: boolean): string {
  const roots = isRn ? ['app'] : ['pages', 'src/pages', 'styles', 'utils'];
  const exts = new Set(['.ts', '.tsx', '.js', '.jsx', '.wxml', '.wxss', '.json']);
  const chunks: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || !fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, depth + 1);
      else if (ent.isFile() && exts.has(path.extname(ent.name).toLowerCase())) {
        try { chunks.push(fs.readFileSync(abs, 'utf8')); } catch { /* ignore */ }
      }
    }
  };
  for (const rel of roots) walk(path.join(workspacePath, rel), 0);
  if (!isRn) {
    for (const f of ['app.wxss', 'src/app.wxss', 'app.json', 'src/pages.json']) {
      const abs = path.join(workspacePath, f);
      if (fs.existsSync(abs)) try { chunks.push(fs.readFileSync(abs, 'utf8')); } catch { /* ignore */ }
    }
  }
  return chunks.join('\n');
}

function auditMobileClientParity(
  workspacePath: string,
  protoHtml: string,
  isRn: boolean,
  push: (severity: 'critical' | 'warning', category: VisualQaFinding['category'], title: string, detail: string) => void
): void {
  const tokensAbs = path.join(workspacePath, '.pipeline', 'design-tokens.css');
  const tokensCss = fs.existsSync(tokensAbs) ? fs.readFileSync(tokensAbs, 'utf8') : '';
  const ds = extractPrototypeDesignSystemFromStrings(protoHtml, tokensCss);
  const src = collectMobileSourceText(workspacePath, isRn);
  const lowerSrc = src.toLowerCase();

  // 1. Palette token parity (ignore generic #0f172a / #38bdf8 scaffold leftovers)
  const bgHex = ds.colors.bg.toLowerCase();
  const primaryHex = ds.colors.primary.toLowerCase();
  const usesScaffoldLeftovers = /#0f172a/i.test(src) && bgHex !== '#0f172a'
    || /#38bdf8/i.test(src) && primaryHex !== '#38bdf8';
  const hasBg = /^#[0-9a-f]{3,8}$/i.test(bgHex) ? lowerSrc.includes(bgHex) : true;
  const hasPrimary = /^#[0-9a-f]{3,8}$/i.test(primaryHex) ? lowerSrc.includes(primaryHex) : true;
  if (!hasBg || !hasPrimary || usesScaffoldLeftovers) {
    push(
      'critical',
      'design_mismatch',
      `移动端客户端未对齐 S2 设计稿核心配色（bg=${bgHex}, primary=${primaryHex}${usesScaffoldLeftovers ? '，且残留默认脚手架色值' : ''}）`,
      `检测真实渲染源（${isRn ? 'app/' : 'pages/'}）缺少设计稿背景色/主色 Token 或残留了默认 #0f172a/#38bdf8 占位配色。`
    );
  }

  // 2. Vector icon & sparkline parity
  if (isRn) {
    const protoSymbolCount = ds.symbols.length;
    const protoSvgCount = (protoHtml.match(/<svg\b/gi) ?? []).length;
    if (protoSymbolCount >= 3 || protoSvgCount >= 3) {
      const usesSvg = /react-native-svg|<Svg\b|<PrototypeIcon\b/.test(src);
      if (!usesSvg) {
        push(
          'critical',
          'design_mismatch',
          `移动端缺失设计稿矢量图标（设计稿含 ${protoSymbolCount} 个 SVG symbol，app/ 源码零 SVG 组件）`,
          'S4 将设计稿中的 SVG 图标与币种/导航图标退化成了纯文本或符号占位，请复用 `app/src/design/PrototypeIcons.tsx` 的 `<PrototypeIcon>`。'
        );
      }
    }
    if (ds.hasSparklines) {
      const hasRealSparkline = /<PrototypeSparkline\b|<Polyline\b|<Path\b[\s\S]{0,160}spark/i.test(src);
      if (!hasRealSparkline) {
        push(
          'critical',
          'design_mismatch',
          '移动端趋势折线图 (Sparkline) 退化为静态色条或被省略，未还原设计稿 SVG 折线图',
          '设计稿包含涨跌语义 Sparkline 趋势图，请在 `app/` 中使用 `react-native-svg` 或 `<PrototypeSparkline>` 渲染真实折线。'
        );
      }
    }
  }

  // 3. Bottom TabBar parity
  if (ds.tabs.length >= 2) {
    const missingTabs = ds.tabs.filter((t) => !src.includes(t.label));
    if (missingTabs.length > 0) {
      push(
        missingTabs.length >= 2 ? 'critical' : 'warning',
        'design_mismatch',
        `移动端底部 TabBar 与设计稿不一致，缺失标签：${missingTabs.map((t) => t.label).join('、')}`,
        '请确保 `app/`（或 `pages.json`/`app.json`）完整保留已批准设计稿的底部导航标签。'
      );
    }
  }
}

export function auditPrototypeToProductionParity(
  workspacePath: string,
  options?: { forceCheck?: boolean }
): VisualQaFinding[] {
  const findings: VisualQaFinding[] = [];
  const prodShotName = resolveProductionScreenshotName(workspacePath);
  const push = (severity: 'critical' | 'warning', category: VisualQaFinding['category'], title: string, detail: string) =>
    findings.push({ screenshot: prodShotName, severity, category, title, detail });

  const motionCssAbs = path.join(workspacePath, 'public', 'motion-kit.css');
  if (fs.existsSync(motionCssAbs)) {
    const css = fs.readFileSync(motionCssAbs, 'utf8');
    if (/(?:^|\n)\s*\[data-ff-reveal\]\s*\{[^}]*\bopacity\s*:\s*0(?:\s*;|\s*\})/i.test(css) && !css.includes('html.ff-motion-ready [data-ff-reveal]:not(.is-revealed)')) {
      push('critical', 'missing_ui', 'public/motion-kit.css 被错误覆写导致 [data-ff-reveal] 首屏区块永久隐身 (opacity: 0)',
        '检测到非作用域化的 `[data-ff-reveal] { opacity: 0 }`，请恢复内置 `public/motion-kit.css`。');
    }
  }

  const spec = loadDesignSpec(workspacePath);
  if (!options?.forceCheck && (!spec || spec.mode === 'preserve-existing' || (spec.authoredBy !== 'ai-art-director' && spec.authoredBy !== 'user-edited'))) {
    return findings;
  }

  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(protoAbs)) return findings;
  const protoHtml = fs.readFileSync(protoAbs, 'utf8');

  const isPureRn = hasExpoRnEntry(workspacePath);
  const isPureMp = hasNativeWxmlPages(workspacePath);
  if (isPureRn || isPureMp) {
    auditMobileClientParity(workspacePath, protoHtml, isPureRn, push);
    const protoPng = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
    const prodPng = path.join(workspacePath, '.pipeline', prodShotName);
    if (fs.existsSync(protoPng) && fs.existsSync(prodPng) && prodShotName !== 'web-desktop-screenshot.png') {
      const diff = comparePrototypeToProductionPixels(protoPng, prodPng);
      if (diff && diff.diffPercent > 52) {
        push('critical', 'design_mismatch', `移动端设计稿与虚拟真机首屏像素差异过大（差异 ${diff.diffPercent}% · 视觉还原度 ${diff.fidelityPercent}%）`,
          `S5 虚拟真机截图（${prodShotName}）与已批准的 S2 设计稿截图存在大幅视觉偏离，请对照设计稿修复布局、色彩与组件还原度。`);
      } else if (diff && (diff.diffPercent > 30 || diff.hotTiles >= 3)) {
        push('warning', 'design_mismatch', `移动端设计稿与虚拟真机首屏存在显著局部差异（全局差异 ${diff.diffPercent}% · 高差异区块 ${diff.hotTiles} 个 · 最差区块 ${diff.maxTileDiffPercent}%）`,
          '请核对头部卡片、列表密度、图标与底栏 TabBar 是否与已批准设计稿保持一致。');
      }
    }
    return findings;
  }

  const prodAbs = path.join(workspacePath, 'public', 'index.html');
  if (!fs.existsSync(prodAbs)) return findings;

  const prodHtml = fs.readFileSync(prodAbs, 'utf8');
  const navLinks = (h: string) => (h.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i)?.[1]?.match(/<a\b[^>]*>/gi) ?? []).length;
  const pNav = navLinks(protoHtml), rNav = navLinks(prodHtml);
  if (pNav >= 4 && rNav < Math.ceil(pNav * 0.65)) {
    push(pNav - rNav >= 3 ? 'critical' : 'warning', 'design_mismatch',
      `顶部导航栏与设计稿不一致（设计稿 ${pNav} 项链接，成品仅保留 ${rNav} 项）`,
      'S4 成品擅自删减了已确认设计稿 `.pipeline/design-prototype.html` 的顶栏导航项，请直接沿用设计稿 `<nav>` 结构与链接文案。');
  }

  const pSec = (protoHtml.match(/<section\b[^>]*>/gi) ?? []).length;
  const rSec = (prodHtml.match(/<section\b[^>]*>/gi) ?? []).length;
  if (pSec >= 4 && rSec < pSec - 1) {
    push('critical', 'design_mismatch',
      `页面模块数量与设计稿偏离（设计稿 ${pSec} 个区块，成品仅 ${rSec} 个）`,
      '成品遗漏了设计稿 `.pipeline/design-prototype.html` 中已确认的核心 `<section>` 区块，请与设计稿保持 1:1 模块结构一致。');
  }
  if (/<h1\b[^>]*>/i.test(protoHtml) && !/<h1\b[^>]*>/i.test(prodHtml)) {
    push('critical', 'design_mismatch', '成品缺失设计稿首屏主标题 (<h1>)', '设计稿包含首屏 `<h1>` 主标题，但 `public/index.html` 缺失该元素。');
  }

  const p3d = /<canvas\b[^>]*\bdata-ff-(?:webgl|globe)\b/i.test(protoHtml);
  const r3d = /<canvas\b[^>]*\bdata-ff-(?:webgl|globe)\b/i.test(prodHtml);
  const appJsAbs = path.join(workspacePath, 'public', 'app.js');
  const appJs = fs.existsSync(appJsAbs) ? fs.readFileSync(appJsAbs, 'utf8') : '';
  const stylesAbs = path.join(workspacePath, 'public', 'styles.css');
  const stylesCss = fs.existsSync(stylesAbs) ? fs.readFileSync(stylesAbs, 'utf8') : '';
  const extraCss = fs.existsSync(path.join(workspacePath, 'public'))
    ? fs.readdirSync(path.join(workspacePath, 'public')).filter((n) => n.endsWith('.css') && !/^(?:ui-kit|motion-kit|styles)\.css$/.test(n))
        .map((n) => fs.readFileSync(path.join(workspacePath, 'public', n), 'utf8')).join('\n')
    : '';
  const allProdCss = `${stylesCss}\n${extraCss}`;
  const protoHasAnyCanvas = /<canvas\b/i.test(protoHtml);

  if (p3d && !r3d) {
    push('critical', 'design_mismatch', '成品丢失了设计稿中的 3D WebGL / 地球舞台 (<canvas data-ff-webgl/globe>)',
      'S2 设计稿包含声明式 3D 舞台，但 `public/index.html` 将其删改或移除了 `data-ff-webgl` / `data-ff-globe` 属性。');
  } else if (p3d && r3d) {
    const pPreset = protoHtml.match(/\bdata-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase();
    const rPreset = prodHtml.match(/\bdata-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase();
    if (pPreset && rPreset && pPreset !== rPreset) {
      push('critical', 'design_mismatch', `3D WebGL 着色器预设漂移（设计稿为 "${pPreset}"，成品被改成了 "${rPreset}"）`,
        'S4 成品必须 1:1 保持 S2 设计稿批准的 3D 动效预设，请恢复一致的 `data-ff-webgl` 属性。');
    }
  } else if (!protoHasAnyCanvas && /\bdata-ff-3d-stage\b|\bpreserve-3d\b/i.test(protoHtml)) {
    const mountsUnauthorizedWebgl = /import\s*\(\s*['"]\.\/(?:webgl-stage|globe-3d)\.js['"]\s*\)|(?:mountWebglStage|mountInteractiveGlobe)\s*\(/.test(appJs);
    if (mountsUnauthorizedWebgl) {
      push('critical', 'design_mismatch', '成品在纯 CSS 3D 舞台上擅自叠加了未授权的 WebGL/Globe Canvas 遮罩',
        'S2 设计稿为纯 CSS 3D 雕塑（零 `<canvas>`），但 `public/app.js` 动态挂载了 `webgl-stage.js` / `globe-3d.js`，破坏 1:1 视觉还原度。');
    }
    if (/\.(?:orbit-stage|hero-3d|scene-3d)[^{]*\{[^}]*isolation\s*:\s*isolate/i.test(allProdCss)) {
      push('critical', 'design_mismatch', '成品对 CSS 3D 舞台容器添加了 isolation: isolate，导致 preserve-3d 层次压扁变形',
        '请移除 3D 舞台容器上的 `isolation: isolate` 以保留设计稿原生 3D 透视层级。');
    }
  }

  const protoHidesToggleDesktop = /\.nav-toggle\s*\{[^}]*display\s*:\s*none\b/i.test(protoHtml);
  const prodBaseToggleMatch = stylesCss.split('@media')[0]?.match(/\.nav-toggle\s*\{([^}]*)\}/i);
  if (protoHidesToggleDesktop && prodBaseToggleMatch && /display\s*:\s*(?:inline-)?flex|display\s*:\s*block/i.test(prodBaseToggleMatch[1]!)) {
    push('critical', 'design_mismatch', '桌面端顶栏移动端菜单按钮 (.nav-toggle) 被错误改为常显',
      '设计稿在桌面宽屏隐藏 `.nav-toggle`，但 `public/styles.css` 基础规则改为常显，导致桌面顶栏多余汉堡按钮。');
  }

  // Deterministic component-fidelity checks (works even with zero VLM API key)
  const protoStyleText = [...protoHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? '').join('\n');
  const protoScriptText = [...protoHtml.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] ?? '').join('\n');
  const kitCssText = ['ui-kit.css', 'motion-kit.css']
    .map((n) => {
      const p = path.join(workspacePath, 'public', n);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    })
    .join('\n');
  const collectCssClasses = (css: string) => {
    const out = new Set<string>();
    for (const m of css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) if (m[1]) out.add(m[1]);
    return out;
  };
  const protoDefinedClasses = collectCssClasses(protoStyleText);
  const prodDefinedClasses = collectCssClasses(`${allProdCss}\n${kitCssText}`);

  const readCustomPublicJs = (): string => {
    const pubDir = path.join(workspacePath, 'public');
    if (!fs.existsSync(pubDir)) return '';
    const skip = new Set(['ui-kit.js', 'motion-kit.js', 'webgl-stage.js', 'globe-3d.js', 'prototype-runtime.js', 'prototype-module.js']);
    const buf: string[] = [];
    const walk = (d: string, relPrefix = '') => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          if (ent.name === 'mocks' || ent.name === 'node_modules') continue;
          walk(path.join(d, ent.name), rel);
        } else if (ent.isFile() && /\.(?:mjs|js)$/.test(ent.name) && !skip.has(rel)) {
          try { buf.push(fs.readFileSync(path.join(d, ent.name), 'utf8')); } catch { /* ignore */ }
        }
      }
    };
    walk(pubDir);
    return buf.join('\n');
  };
  const customJs = readCustomPublicJs();
  const extractJsClasses = (src: string): Set<string> => {
    const out = new Set<string>();
    const add = (raw: string) => {
      for (const tok of raw.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) {
        const c = tok.trim();
        if (/^[a-zA-Z][a-zA-Z0-9_-]{2,}$/.test(c) && !/^(?:is|has|js|skeleton|ff-p)-/.test(c) && c !== 'sr-only') out.add(c);
      }
    };
    for (const m of src.matchAll(/\bh\(\s*['"][a-z0-9-]+['"]\s*,\s*(['"`])([\s\S]*?)\1/gi)) add(m[2] ?? '');
    for (const m of src.matchAll(/\.className\s*=\s*(['"`])([\s\S]*?)\1/g)) add(m[2] ?? '');
    for (const m of src.matchAll(/classList\.add\(([^)]+)\)/g)) {
      for (const sm of (m[1] ?? '').matchAll(/(['"`])([^'"`]+)\1/g)) add(sm[2] ?? '');
    }
    return out;
  };
  const protoScriptClasses = extractJsClasses(protoScriptText);
  const prodJsClasses = extractJsClasses(customJs);
  const activeProtoRuntimeText = ['prototype-runtime.js', 'prototype-module.js']
    .filter((n) => prodHtml.includes(n) || customJs.includes(n))
    .map((n) => {
      const p = path.join(workspacePath, 'public', n);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    })
    .join('\n');
  const ignoreUtil = new Set([
    'ff-btn', 'ff-btn-primary', 'ff-btn-outline', 'ff-btn-ghost', 'ff-card', 'ff-input', 'ff-select', 'ff-kbd',
    'row-watch', 'market-row', 'positive', 'negative', 'flat', 'neutral', 'error', 'success', 'loading', 'empty', 'ready',
    'show', 'hide', 'open', 'close', 'closed', 'active', 'selected', 'disabled', 'visible', 'hidden',
    'toast-in', 'toast-out', 'fade-in', 'fade-out', 'spin', 'up', 'down', 'is-on', 'is-off',
  ]);
  const unstyledJsClasses = [...prodJsClasses].filter((c) => !prodDefinedClasses.has(c) && !ignoreUtil.has(c));
  const protoStyledDynamicClasses = [...protoScriptClasses].filter((c) => protoDefinedClasses.has(c) && !ignoreUtil.has(c));
  const abandonedProtoClasses = protoStyledDynamicClasses.filter(
    (c) =>
      !new RegExp(`\\b${c}\\b`).test(prodHtml) &&
      !new RegExp(`\\b${c}\\b`).test(customJs) &&
      !new RegExp(`\\b${c}\\b`).test(activeProtoRuntimeText)
  );
  if (unstyledJsClasses.length >= 1 && abandonedProtoClasses.length >= 1 && customJs.length > 0) {
    push('critical', 'design_mismatch',
      `S4 动态组件类名偏离设计稿且缺少样式规则（未定义类名：${unstyledJsClasses.slice(0, 4).map((c) => `.${c}`).join(', ')}；被弃用的设计稿已样式化类名：${abandonedProtoClasses.slice(0, 4).map((c) => `.${c}`).join(', ')}）`,
      'S4 重写动态 DOM 渲染模块时未复用设计稿 `.pipeline/design-prototype.html` 中已样式化的类名，请直接沿用原类名并保留对应布局与语义色。');
  }

  // Sparkline / trend polarity color loss check
  const protoHasSparkPolarity =
    /\.sparkline\.(?:positive|negative)\b/.test(protoStyleText) ||
    (/sparkline/i.test(protoScriptText) && /changeTone|['"]positive['"]/.test(protoScriptText));
  if (protoHasSparkPolarity && customJs) {
    const sparkFnMatch = customJs.match(/function\s+[A-Za-z0-9_]*sparkline[A-Za-z0-9_]*\s*\([\s\S]{0,1200}?\}/i);
    if (sparkFnMatch) {
      const fnBody = sparkFnMatch[0];
      const usesCurrentColor = /['"]currentColor['"]/i.test(fnBody);
      const hasPolarity = /changeTone|\bpositive\b|\bnegative\b|tone\s*\(/i.test(fnBody);
      if (usesCurrentColor && !hasPolarity) {
        push('critical', 'design_mismatch',
          '趋势折线图 (Sparkline) 丢失了设计稿的涨跌红绿语义着色，退化为单色灰线，请保留设计稿的 positive / negative 状态类名或语义色绑定',
          '检测到自定义 sparkline 渲染函数使用 `stroke="currentColor"` 但未挂载涨跌语义类名或颜色，导致全部折线退化为单色。');
      }
    }
  }

  // Segmented pill control destruction check (.filter-group / .range-tabs / .segmented)
  for (const sel of ['.filter-group', '.range-tabs', '.segmented']) {
    const esc = sel.replace('.', '\\.');
    const protoOuter = protoStyleText.match(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'i'))?.[1] ?? '';
    const protoInner = protoStyleText.match(new RegExp(`${esc}\\s+button\\s*\\{([^}]*)\\}`, 'i'))?.[1] ?? '';
    const protoIsPill = /\bborder\s*:\s*[1-9]\d*(?:\.\d+)?px\s+solid/i.test(protoOuter) && /\bborder\s*:\s*0(?:\b|px|;)/i.test(protoInner);
    if (!protoIsPill) continue;
    const prodOuterMatches = [...stylesCss.matchAll(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'gi'))].map((m) => m[1] ?? '');
    const prodInnerMatches = [...stylesCss.matchAll(new RegExp(`${esc}\\s+button\\s*\\{([^}]*)\\}`, 'gi'))].map((m) => m[1] ?? '');
    const lastOuter = prodOuterMatches.at(-1) ?? '';
    const lastInner = prodInnerMatches.at(-1) ?? '';
    if (/\bborder\s*:\s*0(?:\b|px|;)/i.test(lastOuter) && /\bborder\s*:\s*[1-9]\d*(?:\.\d+)?px\s+solid/i.test(lastInner)) {
      push('critical', 'design_mismatch',
        `分段胶囊切换组 (${sel}) 被错误拆散为双层带框按钮，请恢复设计稿外层一体胶囊边框 + 内部无边框子按钮样式`,
        `检测到 \`public/styles.css\` 将设计稿中一体化的 \`${sel}\` 外框设为 \`border: 0\` 并给内部子按钮强行添加 \`border: 1px solid\`。`);
    }
  }

  // Hidden prototype visual/chart slot parity check
  const hiddenVisualIds: string[] = [];
  const visualTagRe = /<(?:div|section|figure|canvas|svg)\b([^>]*\bid=["']([^"']+)["'][^>]*)>/gi;
  for (const m of protoHtml.matchAll(visualTagRe)) {
    const attrs = m[1] ?? '';
    const id = m[2] ?? '';
    if (!/(?:chart|spark|graph|hero|stage|visual|metric)/i.test(id)) continue;
    if (/(?:feedback|empty|error|loading|toast|alert|modal|drawer|menu|preview)/i.test(id)) continue;
    if (/\bhidden(?:\s|=|>|\/|$)/i.test(attrs)) continue;
    const escId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const prodTagRe = new RegExp(`<[a-z0-9-]+\\b[^>]*\\b(?:id=["']${escId}["'][^>]*\\bhidden(?:\\s|=|>|\\/|$)|hidden(?:\\s|=|(?=>|\\/))[^>]*\\bid=["']${escId}["'])[^>]*>`, 'i');
    if (prodTagRe.test(prodHtml)) hiddenVisualIds.push(`#${id}`);
  }
  if (hiddenVisualIds.length) {
    const uniq = [...new Set(hiddenVisualIds)];
    push('critical', 'design_mismatch',
      `设计稿可见的视觉/图表容器 (${uniq.join(', ')}) 在成品 public/index.html 中被错误添加了 hidden 属性，导致首屏缺失图表或视觉块`,
      '请移除上述视觉容器的初始 hidden 属性并在首屏初始化时同步渲染（保留与设计稿一致的尺寸参数，如 large=true），不要将图表/主舞台容器当作空状态反馈块隐藏。');
  }

  const protoPng = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  const prodPng = path.join(workspacePath, '.pipeline', prodShotName);
  if (fs.existsSync(protoPng) && fs.existsSync(prodPng)) {
    const diff = comparePrototypeToProductionPixels(protoPng, prodPng);
    if (diff && diff.diffPercent > 38) {
      push('critical', 'design_mismatch', `设计稿与成品首屏像素差异过大（差异 ${diff.diffPercent}% · 视觉还原度 ${diff.fidelityPercent}%）`,
        'S5 成品首屏截图与已批准的 S2 设计稿截图存在大幅视觉偏离，请严格保持与 `.pipeline/design-prototype.html` 1:1 视觉一致。');
    } else if (diff && (diff.diffPercent > 22 || diff.hotTiles >= 2)) {
      push('warning', 'design_mismatch', `设计稿与成品首屏存在显著局部视觉偏移（全局差异 ${diff.diffPercent}% · 高差异区块 ${diff.hotTiles} 个 · 最差区块 ${diff.maxTileDiffPercent}%）`,
        '请核对顶栏按钮显隐、Hero 3D 舞台层级及工具栏对齐是否与已确认设计稿完全一致。');
    }
  }
  return findings;
}
