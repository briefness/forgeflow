import fs from 'node:fs';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { DESIGN_PROTOTYPE_REL, loadDesignSpec } from '../design-system.js';
import { decodePngScanlines } from '../shadow-replay.js';
import type { VisualQaFinding } from '../visual-qa.js';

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

export function auditPrototypeToProductionParity(
  workspacePath: string,
  options?: { forceCheck?: boolean }
): VisualQaFinding[] {
  const findings: VisualQaFinding[] = [];
  const push = (severity: 'critical' | 'warning', category: VisualQaFinding['category'], title: string, detail: string) =>
    findings.push({ screenshot: 'web-desktop-screenshot.png', severity, category, title, detail });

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
  const prodAbs = path.join(workspacePath, 'public', 'index.html');
  if (!fs.existsSync(protoAbs) || !fs.existsSync(prodAbs)) return findings;

  const protoHtml = fs.readFileSync(protoAbs, 'utf8');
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

  const protoPng = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  const prodPng = path.join(workspacePath, '.pipeline', 'web-desktop-screenshot.png');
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
