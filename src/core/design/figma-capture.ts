/**
 * Playwright Headless Chrome -> 1:1 Pixel-Perfect Hybrid Figma Scene Capture (`figma-capture.ts`).
 *
 * Industry-grade architecture inspired by BuilderIO/figma-html, html.to.design & Playwright:
 *  - Native Figma Frames, Auto-Layout hints, SOLID / GRADIENT_LINEAR / GRADIENT_RADIAL fills,
 *    exact individual 4-side borders (`strokeTop/Right/Bottom/LeftWeight`) + dash patterns,
 *    radii, DROP_SHADOW / INNER_SHADOW / BACKGROUND_BLUR / LAYER_BLUR,
 *    CSS `::before` & `::after` pseudo-elements, `<select>` / `<input>` native controls,
 *    `text-transform` + `background-clip: text` + `Range.getClientRects()` exact line boxes,
 *    CSS stacking order (`z-index`), inline SVGs with `<use>` symbol viewBox/color inheritance
 *    & `pathLength` arc-length scaling.
 *  - Hybrid 2× Retina PNG element capture for text-free CSS 3D / perspective / conic / tiled-grid
 *    decorative stages (`preserve-3d`, `matrix3d`, `clip-path`, `<canvas>`), so every headline,
 *    button, card, table, and icon stays 100% editable in Figma while 3D visuals render 1:1!
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { detectBrowserToolchain, withPlaywrightPage } from '../web-browser-verifier.js';
import { DESIGN_FIGMA_SVG_REL } from './catalog.js';
import { renderFigmaSceneToSvg, validateFigmaSceneBundle, type FigmaArtboard, type FigmaSceneBundle } from './figma-scene.js';
import { prepareSandboxedPrototypeHtml } from './prototype-sandbox.js';
import { readDesignPrototypeHtml, readDesignTokensCss } from './storage.js';

export const DESIGN_FIGMA_SCENE_REL = '.pipeline/design-figma.scene.json';

interface CachedSceneFile extends FigmaSceneBundle {
  _sourceHash?: string;
}

/**
 * Tags text-free decorative subtrees that use CSS features Figma cannot represent natively
 * (CSS 3D `preserve-3d`/`perspective`/`matrix3d`, `conic-gradient`, tiled CSS grid backgrounds,
 * `clip-path`, or rotated decorative beams) so Playwright can screenshot them at 2× Retina PNG
 * with transparent background while preserving all surrounding text & interactive UI as native layers.
 */
const TAG_COMPLEX_VISUALS_SCRIPT = `((maxHeight) => {
  const MAX_RASTERS = 16;
  const docW = window.innerWidth;
  const rawDocH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0, window.innerHeight);
  const docH = Math.min(maxHeight, Math.max(window.innerHeight, rawDocH));

  const hasInteractiveOrText = (root) => {
    if (root.querySelector('a, button, input, select, textarea, h1, h2, h3, h4, h5, h6, p, table')) return true;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if ((node.textContent || '').trim().length > 0) {
        const pe = node.parentElement;
        if (pe) {
          const pst = getComputedStyle(pe);
          if (pst.display !== 'none' && pst.visibility !== 'hidden' && parseFloat(pst.opacity || '1') >= 0.03) return true;
        }
      }
    }
    return false;
  };

  const isComplexNode = (el) => {
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.03) return false;
    if (st.transformStyle === 'preserve-3d') return true;
    if (st.perspective && st.perspective !== 'none') return true;
    if (st.transform && /^matrix3d\\(/i.test(st.transform)) return true;
    if (st.clipPath && st.clipPath !== 'none' && !/^inset\\(0/i.test(st.clipPath)) return true;
    const bg = st.backgroundImage || '';
    if (/conic-gradient\\(|repeating-linear-gradient\\(|repeating-radial-gradient\\(/i.test(bg)) return true;
    // Tiled CSS grid background-image (e.g. background-size: 28px 28px with linear-gradient lines)
    if (bg.includes('linear-gradient(') && st.backgroundSize && st.backgroundSize !== 'auto' && st.backgroundSize !== 'cover' && st.backgroundSize !== 'contain') {
      const m = st.backgroundSize.match(/([\\d.]+)px/);
      const r = el.getBoundingClientRect();
      if (m && parseFloat(m[1]) > 0 && parseFloat(m[1]) < Math.min(r.width, r.height) * 0.45) return true;
    }
    // 2D rotated decorative element (e.g. diagonal light beam / tilted orbital line)
    const tm = st.transform && st.transform.match(/^matrix\\(([^)]+)\\)$/);
    if (tm) {
      const parts = tm[1].split(',').map((v) => parseFloat(v));
      if (parts.length >= 4 && (Math.abs(parts[1]) > 0.02 || Math.abs(parts[2]) > 0.02)) return true;
    }
    return false;
  };

  const candidates = [];
  const all = Array.from(document.body.querySelectorAll('*'));
  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'svg', 'path', 'circle', 'rect', 'g', 'ellipse', 'line', 'polyline', 'polygon', 'use', 'defs', 'symbol', 'canvas', 'img'].includes(tag) || el.closest('svg')) continue;
    if (!isComplexNode(el)) continue;
    // Climb up to the highest text-free decorative visual stage (e.g. .orbit-stage)
    let target = el;
    let cur = el.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const ctag = cur.tagName.toLowerCase();
      if (['header', 'nav', 'main', 'section', 'footer', 'article'].includes(ctag)) break;
      const cr = cur.getBoundingClientRect();
      if (cr.width > docW * 0.92 || cr.height > 900) break;
      if (hasInteractiveOrText(cur)) break;
      target = cur;
      cur = cur.parentElement;
    }
    if (hasInteractiveOrText(target)) continue;
    const r = target.getBoundingClientRect();
    const absTop = r.top + window.scrollY;
    if (r.width < 12 || r.height < 12 || r.width > docW || r.height > 1200 || absTop > docH + 40) continue;
    if (!candidates.includes(target)) candidates.push(target);
  }

  // Deduplicate nested candidates (keep outermost container)
  const outermost = candidates.filter((el) => !candidates.some((other) => other !== el && other.contains(el)));
  const taggedIds = [];
  for (const el of outermost.slice(0, MAX_RASTERS)) {
    const id = 'ff-r-' + (taggedIds.length + 1);
    el.setAttribute('data-ff-figma-raster', id);
    taggedIds.push(id);
  }
  return taggedIds;
})`;

const DOM_TO_FIGMA_EXTRACT_SCRIPT = `((artboardName, maxHeight, rasterMap) => {
  const MAX_NODES = 6000;
  let seq = 0;

  const parseColor = (raw) => {
    const m = String(raw || '').match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+%?))?\\s*\\)/i);
    if (!m) return null;
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return { r: Math.min(1, Number(m[1]) / 255), g: Math.min(1, Number(m[2]) / 255), b: Math.min(1, Number(m[3]) / 255), a: Math.max(0, Math.min(1, a)) };
  };

  const sameColor = (a, b) => a && b && Math.abs(a.r - b.r) < 0.015 && Math.abs(a.g - b.g) < 0.015 && Math.abs(a.b - b.b) < 0.015 && Math.abs(a.a - b.a) < 0.02;

  const splitTopLevelComma = (str) => {
    const parts = [];
    let cur = '', depth = 0;
    for (const ch of str) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };

  const extractFnBody = (str, fnPrefix) => {
    const start = str.indexOf(fnPrefix);
    if (start < 0) return null;
    let depth = 0, end = -1;
    for (let i = start + fnPrefix.length - 1; i < str.length; i++) {
      if (str[i] === '(') depth++;
      else if (str[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    return end < 0 ? null : str.slice(start + fnPrefix.length, end);
  };

  const parseStops = (stopParts) => {
    const stops = [];
    stopParts.forEach((sp, i) => {
      const cm = sp.match(/rgba?\\([^)]+\\)/i);
      const col = cm ? parseColor(cm[0]) : (/\\btransparent\\b/i.test(sp) ? { r: 0, g: 0, b: 0, a: 0 } : null);
      if (!col) return;
      const pct = sp.match(/([\\d.]+)%/);
      const pos = pct ? Math.max(0, Math.min(1, Number(pct[1]) / 100)) : (stopParts.length > 1 ? i / (stopParts.length - 1) : 0);
      stops.push({ position: pos, color: col });
    });
    return stops;
  };

  const parseLinearGradient = (bgImg, st, rect) => {
    if (!bgImg || !bgImg.includes('linear-gradient(')) return null;
    // Do NOT turn tiled background-size grid patterns into a full-size gradient fill
    if (st && rect && st.backgroundSize && st.backgroundSize !== 'auto' && st.backgroundSize !== 'cover' && st.backgroundSize !== 'contain') {
      const sz = st.backgroundSize.match(/([\\d.]+)px/);
      if (sz && parseFloat(sz[1]) > 0 && parseFloat(sz[1]) < Math.min(rect.width, rect.height) * 0.45) return null;
    }
    const body = extractFnBody(bgImg, 'linear-gradient(');
    if (!body) return null;
    const parts = splitTopLevelComma(body);
    if (parts.length < 2) return null;
    let angleDeg = 180;
    let idx = 0;
    const first = parts[0];
    if (/deg$/i.test(first)) { angleDeg = parseFloat(first) || 180; idx = 1; }
    else if (/^to\\s+/i.test(first)) {
      const dir = first.toLowerCase();
      angleDeg = dir.includes('right') && dir.includes('bottom') ? 135 : dir.includes('left') && dir.includes('bottom') ? 225 : dir.includes('right') && dir.includes('top') ? 45 : dir.includes('left') && dir.includes('top') ? 315 : dir.includes('right') ? 90 : dir.includes('left') ? 270 : dir.includes('top') ? 0 : 180;
      idx = 1;
    }
    const stops = parseStops(parts.slice(idx));
    return stops.length >= 2 ? { type: 'GRADIENT_LINEAR', angleDeg, stops } : null;
  };

  const parseRadialGradient = (bgImg) => {
    if (!bgImg || !bgImg.includes('radial-gradient(')) return null;
    const body = extractFnBody(bgImg, 'radial-gradient(');
    if (!body) return null;
    const parts = splitTopLevelComma(body);
    if (parts.length < 2) return null;
    let cx = 0.5, cy = 0.5, idx = 0;
    const first = parts[0];
    if (!/rgba?\\(|\\btransparent\\b/i.test(first)) {
      idx = 1;
      const atMatch = first.match(/\\bat\\s+([\\d.]+%|left|center|right)(?:\\s+([\\d.]+%|top|center|bottom))?/i);
      if (atMatch) {
        const mapPos = (v, fallback) => !v ? fallback : v.endsWith('%') ? parseFloat(v) / 100 : v === 'left' || v === 'top' ? 0 : v === 'right' || v === 'bottom' ? 1 : 0.5;
        cx = mapPos(atMatch[1].toLowerCase(), 0.5);
        cy = mapPos(atMatch[2] ? atMatch[2].toLowerCase() : '', 0.5);
      }
    }
    const stops = parseStops(parts.slice(idx));
    return stops.length >= 2 ? { type: 'GRADIENT_RADIAL', cx, cy, rx: 0.5, ry: 0.5, stops } : null;
  };

  const parseFillsFromStyle = (st, rect) => {
    const fills = [];
    const bgCol = parseColor(st.backgroundColor);
    if (bgCol && bgCol.a > 0.01) fills.push({ type: 'SOLID', color: bgCol });
    const bgImg = st.backgroundImage || '';
    if (bgImg && bgImg !== 'none') {
      const lin = parseLinearGradient(bgImg, st, rect);
      if (lin) fills.push(lin);
      const rad = parseRadialGradient(bgImg);
      if (rad) fills.push(rad);
    }
    return fills;
  };

  const parseBorders = (st, w, h) => {
    const sideDefs = [
      { key: 'top', width: parseFloat(st.borderTopWidth) || 0, style: st.borderTopStyle, color: parseColor(st.borderTopColor) },
      { key: 'right', width: parseFloat(st.borderRightWidth) || 0, style: st.borderRightStyle, color: parseColor(st.borderRightColor) },
      { key: 'bottom', width: parseFloat(st.borderBottomWidth) || 0, style: st.borderBottomStyle, color: parseColor(st.borderBottomColor) },
      { key: 'left', width: parseFloat(st.borderLeftWidth) || 0, style: st.borderLeftStyle, color: parseColor(st.borderLeftColor) },
    ];
    const active = sideDefs.filter((s) => s.width >= 0.5 && s.style !== 'none' && s.style !== 'hidden' && s.color && s.color.a > 0.01);
    if (!active.length) return { strokes: [], extraEdges: [] };

    const primary = active[0];
    const dashPattern = primary.style === 'dashed' ? [6, 4] : primary.style === 'dotted' ? [2, 2] : undefined;
    const allFourSame = active.length === 4 && active.every((s) => Math.abs(s.width - primary.width) < 0.25 && sameColor(s.color, primary.color));
    if (allFourSame) {
      return { strokes: [{ color: primary.color, weight: primary.width, ...(dashPattern ? { dashPattern } : {}) }], extraEdges: [] };
    }

    const sameColorSides = active.filter((s) => sameColor(s.color, primary.color));
    const sideWeights = { top: 0, right: 0, bottom: 0, left: 0 };
    for (const s of sameColorSides) sideWeights[s.key] = s.width;
    const maxW = Math.max(sideWeights.top, sideWeights.right, sideWeights.bottom, sideWeights.left);
    const strokes = [{ color: primary.color, weight: maxW, sideWeights, ...(dashPattern ? { dashPattern } : {}) }];

    const extraEdges = [];
    for (const s of active) {
      if (sameColor(s.color, primary.color)) continue;
      if (s.key === 'top') extraEdges.push({ id: \`n-\${++seq}\`, name: 'border-top', type: 'RECTANGLE', x: 0, y: 0, width: w, height: s.width, fills: [{ type: 'SOLID', color: s.color }] });
      else if (s.key === 'bottom') extraEdges.push({ id: \`n-\${++seq}\`, name: 'border-bottom', type: 'RECTANGLE', x: 0, y: Math.max(0, h - s.width), width: w, height: s.width, fills: [{ type: 'SOLID', color: s.color }] });
      else if (s.key === 'left') extraEdges.push({ id: \`n-\${++seq}\`, name: 'border-left', type: 'RECTANGLE', x: 0, y: 0, width: s.width, height: h, fills: [{ type: 'SOLID', color: s.color }] });
      else if (s.key === 'right') extraEdges.push({ id: \`n-\${++seq}\`, name: 'border-right', type: 'RECTANGLE', x: Math.max(0, w - s.width), y: 0, width: s.width, height: h, fills: [{ type: 'SOLID', color: s.color }] });
    }
    return { strokes, extraEdges };
  };

  const parseEffects = (st) => {
    const out = [];
    const bs = st.boxShadow;
    if (bs && bs !== 'none') {
      const chunks = bs.split(/,(?![^(]*\\))/);
      for (const ch of chunks.slice(0, 4)) {
        const inset = /\\binset\\b/i.test(ch);
        const cm = ch.match(/rgba?\\([^)]+\\)/i);
        const col = cm ? parseColor(cm[0]) : null;
        if (!col || col.a <= 0.008) continue;
        const nums = ch.replace(/rgba?\\([^)]+\\)/gi, '').replace(/\\binset\\b/gi, '').trim().split(/\\s+/).map((n) => parseFloat(n) || 0);
        if (nums.length >= 2) {
          out.push({ type: inset ? 'INNER_SHADOW' : 'DROP_SHADOW', color: col, offsetX: nums[0] || 0, offsetY: nums[1] || 0, radius: Math.max(0, nums[2] || 0), spread: nums[3] || 0 });
        }
      }
    }
    const bf = st.backdropFilter || st.webkitBackdropFilter || '';
    const bm = bf.match(/blur\\(([\\d.]+)px\\)/i);
    if (bm && Number(bm[1]) > 0.5) out.push({ type: 'BACKGROUND_BLUR', radius: Math.min(48, Number(bm[1])) });
    const flt = st.filter || '';
    const fm = flt.match(/blur\\(([\\d.]+)px\\)/i);
    if (fm && Number(fm[1]) > 0.5) out.push({ type: 'LAYER_BLUR', radius: Math.min(96, Number(fm[1])) });
    return out;
  };

  const parseBorderRadii = (st) => {
    const vals = [st.borderTopLeftRadius, st.borderTopRightRadius, st.borderBottomRightRadius, st.borderBottomLeftRadius].map((v) => Math.max(0, parseFloat(v) || 0));
    if (vals.every((v) => v === 0)) return {};
    if (vals.every((v) => Math.abs(v - vals[0]) < 0.5)) return { cornerRadius: Math.round(vals[0] * 100) / 100 };
    return { cornerRadii: vals.map((v) => Math.round(v * 100) / 100) };
  };

  const applyTextTransform = (raw, tt) => {
    if (!tt || tt === 'none') return { text: raw, textCase: undefined };
    if (tt === 'uppercase') return { text: raw.toUpperCase(), textCase: 'UPPER' };
    if (tt === 'lowercase') return { text: raw.toLowerCase(), textCase: 'LOWER' };
    if (tt === 'capitalize') return { text: raw.replace(/\\b\\w/g, (ch) => ch.toUpperCase()), textCase: 'TITLE' };
    return { text: raw, textCase: undefined };
  };

  const labelFor = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : '';
    return (tag + id + cls).slice(0, 64);
  };

  const mapAlign = (v) => {
    if (!v) return 'MIN';
    if (v.includes('center')) return 'CENTER';
    if (v.includes('end') || v.includes('right') || v.includes('bottom')) return 'MAX';
    if (v.includes('space-between')) return 'SPACE_BETWEEN';
    return 'MIN';
  };

  const mapCounter = (v) => {
    if (!v) return 'MIN';
    if (v.includes('center')) return 'CENTER';
    if (v.includes('end')) return 'MAX';
    return 'MIN';
  };

  const extractPseudo = (el, which, parentRect, parentSt) => {
    let pst;
    try { pst = getComputedStyle(el, which); } catch { return null; }
    if (!pst) return null;
    const rawContent = pst.content;
    if (!rawContent || rawContent === 'none' || rawContent === 'normal') return null;
    if (pst.display === 'none' || pst.visibility === 'hidden') return null;
    const op = parseFloat(pst.opacity || '1');
    if (op < 0.03) return null;

    const cleanText = rawContent.replace(/^["']|["']$/g, '').trim();
    const pw = parseFloat(pst.width) || 0;
    const ph = parseFloat(pst.height) || 0;
    const fills = parseFillsFromStyle(pst, { width: pw || parentRect.width, height: ph || parentRect.height });
    const { strokes } = parseBorders(pst, pw || parentRect.width, ph || parentRect.height);
    const effects = parseEffects(pst);
    const radii = parseBorderRadii(pst);

    // Ignore invisible/empty pseudo-elements (like clearfixes)
    if (!cleanText && !fills.length && !strokes.length && !effects.length) return null;

    const isAbs = pst.position === 'absolute' || pst.position === 'fixed';
    let x = 0, y = 0, w = pw, h = ph;
    const parsePx = (v) => (v && v !== 'auto' ? parseFloat(v) : NaN);

    if (isAbs) {
      const L = parsePx(pst.left), R = parsePx(pst.right), T = parsePx(pst.top), B = parsePx(pst.bottom);
      if (w < 0.5 && Number.isFinite(L) && Number.isFinite(R)) w = Math.max(0, parentRect.width - L - R);
      if (h < 0.5 && Number.isFinite(T) && Number.isFinite(B)) h = Math.max(0, parentRect.height - T - B);
      x = Number.isFinite(L) ? L : Number.isFinite(R) ? parentRect.width - R - w : 0;
      y = Number.isFinite(T) ? T : Number.isFinite(B) ? parentRect.height - B - h : 0;
    } else {
      const padL = parseFloat(parentSt.paddingLeft) || 0;
      const padR = parseFloat(parentSt.paddingRight) || 0;
      const padT = parseFloat(parentSt.paddingTop) || 0;
      const alignItems = parentSt.alignItems || 'stretch';
      x = which === '::before' ? padL : Math.max(padL, parentRect.width - padR - w);
      y = alignItems.includes('center') ? (parentRect.height - h) / 2 : padT;
    }

    if (cleanText && !fills.length && !strokes.length && !effects.length) {
      const fs = parseFloat(pst.fontSize) || parseFloat(parentSt.fontSize) || 12;
      const lh = parseFloat(pst.lineHeight) || fs * 1.4;
      const tc = parseColor(pst.color) || parseColor(parentSt.color) || { r: 1, g: 1, b: 1, a: 1 };
      const { text: txChars, textCase } = applyTextTransform(cleanText, pst.textTransform);
      return {
        id: \`n-\${++seq}\`, name: labelFor(el) + which, type: 'TEXT',
        x, y, width: Math.max(w, txChars.length * fs * 0.7), height: Math.max(h, lh),
        ...(op < 0.99 ? { opacity: op } : {}),
        text: {
          characters: txChars, fontFamily: pst.fontFamily || parentSt.fontFamily || 'Inter, sans-serif',
          fontSize: fs, fontWeight: parseInt(pst.fontWeight, 10) || 400, lineHeightPx: lh,
          letterSpacingPx: parseFloat(pst.letterSpacing) || 0, textAlignHorizontal: 'LEFT',
          color: tc, singleLine: true, ...(textCase ? { textCase } : {}),
        },
      };
    }

    if (w < 0.5 || h < 0.5) return null;
    return {
      id: \`n-\${++seq}\`,
      name: labelFor(el) + which,
      type: 'RECTANGLE',
      x, y, width: w, height: h,
      ...(op < 0.99 ? { opacity: op } : {}),
      ...(fills.length ? { fills } : {}),
      ...(strokes.length ? { strokes } : {}),
      ...radii,
      ...(effects.length ? { effects } : {}),
    };
  };

  const cloneSvgWithColor = (svgEl, rect, st) => {
    const clone = svgEl.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    const resolvePaint = (val, fallbackColor) => {
      if (!val || val === 'none' || val === 'transparent') return 'none';
      if (val === 'currentColor') return fallbackColor || '#ffffff';
      return val;
    };
    const cleanDashArray = (raw, scale) => {
      if (!raw || raw === 'none') return '';
      const nums = String(raw).split(/[\\s,]+/).map((s) => parseFloat(s)).filter((n) => Number.isFinite(n));
      if (!nums.length) return '';
      return nums.map((n) => Math.round(n * scale * 100) / 100).join(' ');
    };
    const applyGraphicStyle = (cn, lst, inheritedColor, liveEl) => {
      const col = lst.color || inheritedColor || '#ffffff';
      let fill = resolvePaint(lst.fill, col);
      const stroke = resolvePaint(lst.stroke, col);
      if (
        liveEl &&
        liveEl.tagName.toLowerCase() === 'path' &&
        !liveEl.hasAttribute('fill') &&
        stroke !== 'none' &&
        fill === 'rgb(0, 0, 0)' &&
        !/z\\s*$/i.test(String(liveEl.getAttribute('d') || '').trim())
      ) {
        fill = 'none';
      }
      if (fill && !fill.startsWith('url(')) cn.setAttribute('fill', fill);
      if (stroke && !stroke.startsWith('url(')) cn.setAttribute('stroke', stroke);
      const sw = parseFloat(lst.strokeWidth);
      if (stroke !== 'none' && Number.isFinite(sw) && sw > 0) cn.setAttribute('stroke-width', String(sw));
      if (lst.strokeLinecap && lst.strokeLinecap !== 'butt') cn.setAttribute('stroke-linecap', lst.strokeLinecap);
      if (lst.strokeLinejoin && lst.strokeLinejoin !== 'miter') cn.setAttribute('stroke-linejoin', lst.strokeLinejoin);

      let dashScale = 1;
      const plAttr = liveEl ? parseFloat(liveEl.getAttribute('pathLength') || '') : NaN;
      if (liveEl && Number.isFinite(plAttr) && plAttr > 0 && typeof liveEl.getTotalLength === 'function') {
        try {
          const realLen = liveEl.getTotalLength();
          if (Number.isFinite(realLen) && realLen > 0) dashScale = realLen / plAttr;
        } catch {}
        cn.removeAttribute('pathLength');
      }
      const rawDash = liveEl?.getAttribute('stroke-dasharray') || lst.strokeDasharray || '';
      const rawOffset = parseFloat(liveEl?.getAttribute('stroke-dashoffset') || lst.strokeDashoffset || '0');
      if (rawDash && rawDash !== 'none') {
        const isFullyRevealedDraw = Number.isFinite(plAttr) && plAttr <= 1.01 && Math.abs(rawOffset) < 0.01 && /^1(?:px)?(?:\\s*,\\s*1(?:px)?)?$/.test(rawDash.trim());
        if (isFullyRevealedDraw) {
          cn.removeAttribute('stroke-dasharray');
          cn.removeAttribute('stroke-dashoffset');
        } else {
          const scaledDash = cleanDashArray(rawDash, dashScale);
          if (scaledDash) cn.setAttribute('stroke-dasharray', scaledDash);
          if (Number.isFinite(rawOffset) && Math.abs(rawOffset) > 0.001) {
            cn.setAttribute('stroke-dashoffset', String(Math.round(rawOffset * dashScale * 100) / 100));
          }
        }
      }

      const op = parseFloat(lst.opacity || '1');
      if (Number.isFinite(op) && op < 0.99) cn.setAttribute('opacity', String(op));
      const fo = parseFloat(lst.fillOpacity || '1');
      if (Number.isFinite(fo) && fo < 0.99) cn.setAttribute('fill-opacity', String(fo));
      const so = parseFloat(lst.strokeOpacity || '1');
      if (Number.isFinite(so) && so < 0.99) cn.setAttribute('stroke-opacity', String(so));
    };

    const liveNodes = svgEl.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse, text');
    const cloneNodes = clone.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse, text');
    for (let i = 0; i < liveNodes.length && i < cloneNodes.length; i++) {
      applyGraphicStyle(cloneNodes[i], getComputedStyle(liveNodes[i]), st.color || '#ffffff', liveNodes[i]);
    }

    const liveStops = svgEl.querySelectorAll('stop');
    const cloneStops = clone.querySelectorAll('stop');
    for (let i = 0; i < liveStops.length && i < cloneStops.length; i++) {
      const sst = getComputedStyle(liveStops[i]);
      if (sst.stopColor) cloneStops[i].setAttribute('stop-color', sst.stopColor);
      if (sst.stopOpacity) cloneStops[i].setAttribute('stop-opacity', sst.stopOpacity);
    }

    const liveUses = Array.from(svgEl.querySelectorAll('use'));
    const cloneUses = Array.from(clone.querySelectorAll('use'));
    let inheritedViewBox = '';
    for (let i = 0; i < cloneUses.length; i++) {
      const u = cloneUses[i];
      const liveU = liveUses[i];
      const ref = (u.getAttribute('href') || u.getAttribute('xlink:href') || '').trim();
      if (!ref.startsWith('#')) continue;
      const target = document.getElementById(ref.slice(1));
      if (!target) continue;
      const symVb = target.getAttribute('viewBox');
      if (symVb && !inheritedViewBox) inheritedViewBox = symVb;

      const ust = liveU ? getComputedStyle(liveU) : st;
      const uColor = ust.color || st.color || '#ffffff';
      const uFill = resolvePaint(ust.fill || st.fill, uColor);
      const uStroke = resolvePaint(ust.stroke || st.stroke, uColor);
      const uSw = parseFloat(ust.strokeWidth || st.strokeWidth || '');
      const uCap = ust.strokeLinecap || st.strokeLinecap || '';
      const uJoin = ust.strokeLinejoin || st.strokeLinejoin || '';

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      if (uFill && !uFill.startsWith('url(')) g.setAttribute('fill', uFill);
      if (uStroke && !uStroke.startsWith('url(')) g.setAttribute('stroke', uStroke);
      if (uStroke !== 'none' && Number.isFinite(uSw) && uSw > 0) g.setAttribute('stroke-width', String(uSw));
      if (uCap && uCap !== 'butt') g.setAttribute('stroke-linecap', uCap);
      if (uJoin && uJoin !== 'miter') g.setAttribute('stroke-linejoin', uJoin);

      for (const ch of Array.from(target.children)) {
        const clonedCh = ch.cloneNode(true);
        const shapes = clonedCh.matches?.('path, circle, rect, line, polyline, polygon, ellipse')
          ? [clonedCh, ...Array.from(clonedCh.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse'))]
          : Array.from(clonedCh.querySelectorAll?.('path, circle, rect, line, polyline, polygon, ellipse') || []);
        for (const sh of shapes) {
          const shFill = sh.getAttribute('fill');
          if (!shFill) { if (uFill && !uFill.startsWith('url(')) sh.setAttribute('fill', uFill); }
          else if (shFill === 'currentColor') sh.setAttribute('fill', uColor);
          const shStroke = sh.getAttribute('stroke');
          if (!shStroke) { if (uStroke && !uStroke.startsWith('url(')) sh.setAttribute('stroke', uStroke); }
          else if (shStroke === 'currentColor') sh.setAttribute('stroke', uColor);
          if (!sh.getAttribute('stroke-width') && uStroke !== 'none' && Number.isFinite(uSw) && uSw > 0) sh.setAttribute('stroke-width', String(uSw));
          if (!sh.getAttribute('stroke-linecap') && uCap && uCap !== 'butt') sh.setAttribute('stroke-linecap', uCap);
          if (!sh.getAttribute('stroke-linejoin') && uJoin && uJoin !== 'miter') sh.setAttribute('stroke-linejoin', uJoin);
        }
        g.appendChild(clonedCh);
      }
      u.replaceWith(g);
    }

    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', inheritedViewBox || \`0 0 \${Math.max(1, Math.round(rect.width))} \${Math.max(1, Math.round(rect.height))}\`);
    }
    clone.setAttribute('width', String(Math.max(1, Math.round(rect.width))));
    clone.setAttribute('height', String(Math.max(1, Math.round(rect.height))));

    const html = new XMLSerializer().serializeToString(clone).replace(/currentColor/gi, st.color || '#ffffff');
    return html.length <= 90000 ? html : null;
  };

  const docW = window.innerWidth;
  const rawDocH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0, window.innerHeight);
  const docH = Math.min(maxHeight, Math.max(window.innerHeight, rawDocH));

  const bodySt = getComputedStyle(document.body);
  const htmlSt = getComputedStyle(document.documentElement);
  const rootBgColor = parseColor(bodySt.backgroundColor)?.a > 0.05 ? bodySt.backgroundColor : (parseColor(htmlSt.backgroundColor)?.a > 0.05 ? htmlSt.backgroundColor : '#ffffff');
  const rootBgRgba = parseColor(rootBgColor) || { r: 1, g: 1, b: 1, a: 1 };

  const extractTokens = () => {
    const out = {};
    for (const sheet of Array.from(document.styleSheets || [])) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const r of Array.from(rules || [])) {
        if (r.selectorText && /:root\\b/.test(r.selectorText) && r.style) {
          for (const prop of Array.from(r.style)) {
            if (prop.startsWith('--')) {
              const val = r.style.getPropertyValue(prop).trim();
              if (val && val.length <= 140) out[prop] = val;
            }
          }
        }
      }
    }
    return out;
  };

  const getStackOrder = (el) => {
    const st = getComputedStyle(el);
    const z = parseInt(st.zIndex, 10);
    if (Number.isFinite(z)) return z * 10 + 1;
    if (st.position && st.position !== 'static') return 1;
    return 0;
  };

  const walk = (el, parentLeft, parentTop, depth) => {
    if (!el || seq >= MAX_NODES || depth > 24) return null;
    if (el.hidden) return null;
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'meta', 'link', 'head', 'title', 'br'].includes(tag)) return null;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return null;
    const opacity = parseFloat(st.opacity || '1');
    if (opacity < 0.03) return null;

    const r = el.getBoundingClientRect();
    const absTop = r.top + window.scrollY;
    const absLeft = r.left + window.scrollX;
    if (r.width < 1 || r.height < 1 || absTop > docH + 40 || absTop + r.height < -20 || absLeft + r.width < -40 || absLeft > docW + 40) return null;

    // Hybrid 2x Retina element capture for CSS 3D / perspective / complex visual stages
    const rasterKey = el.getAttribute('data-ff-figma-raster');
    if (rasterKey && rasterMap && rasterMap[rasterKey]) {
      return {
        id: \`n-\${++seq}\`, name: labelFor(el), type: 'IMAGE', tag,
        x: absLeft - parentLeft, y: absTop - parentTop, width: r.width, height: r.height,
        ...(opacity < 0.99 ? { opacity } : {}),
        ...parseBorderRadii(st),
        imageDataUrl: rasterMap[rasterKey],
      };
    }

    // Inline SVG -> crisp vector node
    if (tag === 'svg') {
      const svgMarkup = cloneSvgWithColor(el, r, st);
      if (!svgMarkup) return null;
      return {
        id: \`n-\${++seq}\`, name: labelFor(el), type: 'SVG', tag: 'svg',
        x: absLeft - parentLeft, y: absTop - parentTop, width: r.width, height: r.height,
        ...(opacity < 0.99 ? { opacity } : {}),
        svgMarkup,
      };
    }

    // Canvas -> PNG image node
    if (tag === 'canvas') {
      let dataUrl = '';
      try { dataUrl = el.toDataURL('image/png'); } catch { dataUrl = ''; }
      if (!dataUrl || dataUrl.length < 48 || dataUrl.length > 2_500_000) return null;
      return {
        id: \`n-\${++seq}\`, name: labelFor(el), type: 'IMAGE', tag: 'canvas',
        x: absLeft - parentLeft, y: absTop - parentTop, width: r.width, height: r.height,
        ...(opacity < 0.99 ? { opacity } : {}),
        ...parseBorderRadii(st),
        imageDataUrl: dataUrl,
      };
    }

    // Raster <img> -> data URL capture
    if (tag === 'img') {
      let dataUrl = el.src && el.src.startsWith('data:image/') ? el.src : '';
      if (!dataUrl && el.complete && el.naturalWidth > 0) {
        try {
          const cv = document.createElement('canvas');
          cv.width = Math.min(1200, el.naturalWidth);
          cv.height = Math.min(1200, el.naturalHeight);
          cv.getContext('2d')?.drawImage(el, 0, 0, cv.width, cv.height);
          dataUrl = cv.toDataURL('image/png');
        } catch { dataUrl = ''; }
      }
      if (!dataUrl || dataUrl.length > 2_500_000) return null;
      return {
        id: \`n-\${++seq}\`, name: labelFor(el), type: 'IMAGE', tag: 'img',
        x: absLeft - parentLeft, y: absTop - parentTop, width: r.width, height: r.height,
        ...(opacity < 0.99 ? { opacity } : {}),
        ...parseBorderRadii(st),
        imageDataUrl: dataUrl,
      };
    }

    const isGradientText = (st.webkitBackgroundClip === 'text' || st.backgroundClip === 'text') && (st.backgroundImage || '').includes('gradient(');
    const fills = isGradientText ? [] : parseFillsFromStyle(st, r);
    const gradientTextFills = isGradientText ? parseFillsFromStyle(st, r).filter((p) => p.type !== 'SOLID') : [];
    const { strokes, extraEdges } = parseBorders(st, r.width, r.height);
    const effects = parseEffects(st);
    const radii = parseBorderRadii(st);
    const clipsContent = st.overflowX === 'hidden' || st.overflowY === 'hidden' || st.overflowX === 'clip' || st.overflowY === 'clip';

    const children = [];
    const beforeNode = extractPseudo(el, '::before', r, st);
    if (beforeNode) children.push(beforeNode);

    if (tag === 'input' || tag === 'textarea') {
      const val = (el.value || el.getAttribute('placeholder') || '').trim();
      if (val && el.type !== 'checkbox' && el.type !== 'radio' && el.type !== 'hidden') {
        const tc = parseColor(st.color) || { r: 0.9, g: 0.9, b: 0.9, a: 1 };
        const pl = parseFloat(st.paddingLeft) || 10, pt = parseFloat(st.paddingTop) || 8;
        const fs = parseFloat(st.fontSize) || 14;
        const lh = parseFloat(st.lineHeight) || fs * 1.4;
        children.push({
          id: \`n-\${++seq}\`, name: 'InputText', type: 'TEXT',
          x: pl, y: tag === 'textarea' ? pt : Math.max(2, (r.height - lh) / 2),
          width: Math.max(20, r.width - pl * 2), height: Math.max(lh, 18),
          text: {
            characters: val, fontFamily: st.fontFamily || 'Inter, sans-serif', fontSize: fs,
            fontWeight: parseInt(st.fontWeight, 10) || 400, lineHeightPx: lh,
            letterSpacingPx: parseFloat(st.letterSpacing) || 0, textAlignHorizontal: 'LEFT',
            color: el.value ? tc : { ...tc, a: Math.min(tc.a, 0.55) },
            ...(tag === 'input' ? { singleLine: true } : {}),
          },
        });
      }
    } else if (tag === 'select') {
      const selOpt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      const val = (selOpt ? selOpt.textContent : '').trim();
      const tc = parseColor(st.color) || { r: 0.9, g: 0.9, b: 0.9, a: 1 };
      const pl = parseFloat(st.paddingLeft) || 12;
      const pr = parseFloat(st.paddingRight) || 32;
      const fs = parseFloat(st.fontSize) || 13;
      const lh = parseFloat(st.lineHeight) || fs * 1.4;
      if (val) {
        children.push({
          id: \`n-\${++seq}\`, name: val.slice(0, 32), type: 'TEXT',
          x: pl, y: Math.max(2, (r.height - lh) / 2),
          width: Math.max(20, r.width - pl - pr), height: Math.max(lh, 18),
          text: {
            characters: val, fontFamily: st.fontFamily || 'Inter, sans-serif', fontSize: fs,
            fontWeight: parseInt(st.fontWeight, 10) || 400, lineHeightPx: lh,
            letterSpacingPx: parseFloat(st.letterSpacing) || 0, textAlignHorizontal: 'LEFT',
            color: tc, singleLine: true,
          },
        });
      }
      const chevCol = \`rgb(\${Math.round(tc.r * 255)}, \${Math.round(tc.g * 255)}, \${Math.round(tc.b * 255)})\`;
      children.push({
        id: \`n-\${++seq}\`, name: 'select-chevron', type: 'SVG', tag: 'svg',
        x: Math.max(4, r.width - 24), y: Math.max(2, (r.height - 14) / 2), width: 14, height: 14,
        svgMarkup: \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14"><path d="M6 9l6 6 6-6" fill="none" stroke="\${chevCol}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>\`,
      });
    } else {
      const padL = parseFloat(st.paddingLeft) || 0, padR = parseFloat(st.paddingRight) || 0;
      const bL = parseFloat(st.borderLeftWidth) || 0, bR = parseFloat(st.borderRightWidth) || 0;
      const parentContentW = Math.max(12, r.width - padL - padR - bL - bR);

      // Preserve CSS stacking order among element children while keeping text nodes inline
      const rawKids = [];
      let orderIdx = 0;
      for (const child of Array.from(el.childNodes)) {
        if (seq >= MAX_NODES) break;
        if (child.nodeType === 1) {
          rawKids.push({ kind: 'el', el: child, z: getStackOrder(child), idx: orderIdx++ });
        } else if (child.nodeType === 3) {
          rawKids.push({ kind: 'txt', node: child, z: 0, idx: orderIdx++ });
        }
      }
      rawKids.sort((a, b) => a.z - b.z || a.idx - b.idx);

      for (const item of rawKids) {
        if (seq >= MAX_NODES) break;
        if (item.kind === 'el') {
          const kid = walk(item.el, absLeft, absTop, depth + 1);
          if (kid) children.push(kid);
        } else {
          const child = item.node;
          const rawTxt = (child.textContent || '').replace(/\\s+/g, ' ').trim();
          if (!rawTxt) continue;
          const range = document.createRange();
          range.selectNodeContents(child);
          const tr = range.getBoundingClientRect();
          if (tr.width < 1 || tr.height < 1) continue;
          const lineRects = Array.from(range.getClientRects()).filter((lr) => lr.width >= 0.5 && lr.height >= 0.5);
          const distinctLines = [];
          for (const lr of lineRects) {
            if (!distinctLines.some((y0) => Math.abs(y0 - lr.top) < 4)) distinctLines.push(lr.top);
          }
          const singleLine = distinctLines.length <= 1;
          const tc = parseColor(st.color) || { r: 1, g: 1, b: 1, a: 1 };
          const fs = parseFloat(st.fontSize) || 14;
          const lh = parseFloat(st.lineHeight) || fs * 1.4;
          const ta = (st.textAlign || 'left').toLowerCase();
          const align = ta === 'center' ? 'CENTER' : ta === 'right' || ta === 'end' ? 'RIGHT' : ta === 'justify' ? 'JUSTIFIED' : 'LEFT';
          const dec = (st.textDecorationLine || '').includes('underline') ? 'UNDERLINE' : (st.textDecorationLine || '').includes('line-through') ? 'STRIKETHROUGH' : 'NONE';
          const { text: transformedChars, textCase } = applyTextTransform(rawTxt, st.textTransform);
          const yCenterAdj = singleLine ? Math.max(0, (lh - tr.height) / 2) : 0;
          const boxW = singleLine ? Math.max(tr.width + 2, 4) : Math.max(tr.width + 4, Math.min(parentContentW, tr.width + Math.ceil(fs * 0.75)));
          children.push({
            id: \`n-\${++seq}\`, name: transformedChars.slice(0, 32), type: 'TEXT',
            x: tr.left + window.scrollX - absLeft,
            y: (tr.top + window.scrollY - absTop) - yCenterAdj,
            width: boxW,
            height: Math.max(tr.height, lh),
            text: {
              characters: transformedChars,
              fontFamily: st.fontFamily || 'Inter, sans-serif',
              fontSize: fs,
              fontWeight: parseInt(st.fontWeight, 10) || 400,
              lineHeightPx: lh,
              letterSpacingPx: parseFloat(st.letterSpacing) || 0,
              textAlignHorizontal: align,
              color: tc,
              ...(gradientTextFills.length ? { fills: gradientTextFills } : {}),
              ...(dec !== 'NONE' ? { textDecoration: dec } : {}),
              ...(textCase ? { textCase } : {}),
              ...(singleLine ? { singleLine: true } : {}),
            },
          });
        }
      }
    }

    const afterNode = extractPseudo(el, '::after', r, st);
    if (afterNode) children.push(afterNode);
    for (const edge of extraEdges) children.push(edge);

    const hasVisual = fills.length > 0 || strokes.length > 0 || effects.length > 0 || clipsContent;
    if (!hasVisual && children.length === 0) return null;
    if (!hasVisual && children.length === 1 && !['header', 'nav', 'main', 'section', 'article', 'footer', 'form'].includes(tag)) {
      const only = children[0];
      return { ...only, x: only.x + (absLeft - parentLeft), y: only.y + (absTop - parentTop) };
    }

    const isFlex = st.display === 'flex' || st.display === 'inline-flex';
    const layoutProps = isFlex ? {
      layoutMode: (st.flexDirection || '').startsWith('column') ? 'VERTICAL' : 'HORIZONTAL',
      itemSpacing: Math.max(0, parseFloat(st.gap) || parseFloat((st.flexDirection || '').startsWith('column') ? st.rowGap : st.columnGap) || 0),
      paddingTop: Math.max(0, parseFloat(st.paddingTop) || 0),
      paddingRight: Math.max(0, parseFloat(st.paddingRight) || 0),
      paddingBottom: Math.max(0, parseFloat(st.paddingBottom) || 0),
      paddingLeft: Math.max(0, parseFloat(st.paddingLeft) || 0),
      primaryAxisAlignItems: mapAlign(st.justifyContent),
      counterAxisAlignItems: mapCounter(st.alignItems),
      ...(st.flexWrap === 'wrap' ? { layoutWrap: 'WRAP' } : {}),
    } : {};

    return {
      id: \`n-\${++seq}\`,
      name: labelFor(el),
      type: children.length > 0 ? 'FRAME' : 'RECTANGLE',
      tag,
      x: absLeft - parentLeft,
      y: absTop - parentTop,
      width: r.width,
      height: r.height,
      ...(opacity < 0.99 ? { opacity } : {}),
      ...(clipsContent ? { clipsContent: true } : {}),
      ...layoutProps,
      ...(fills.length ? { fills } : {}),
      ...(strokes.length ? { strokes } : {}),
      ...radii,
      ...(effects.length ? { effects } : {}),
      ...(children.length ? { children } : {}),
    };
  };

  const rootChildren = [];
  for (const ch of Array.from(document.body.children)) {
    const n = walk(ch, 0, 0, 1);
    if (n) rootChildren.push(n);
  }

  return {
    tokens: extractTokens(),
    artboard: {
      id: artboardName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name: artboardName,
      width: docW,
      height: docH,
      backgroundColor: rootBgColor,
      root: {
        id: 'root',
        name: artboardName,
        type: 'FRAME',
        tag: 'body',
        x: 0,
        y: 0,
        width: docW,
        height: docH,
        clipsContent: true,
        fills: [{ type: 'SOLID', color: rootBgRgba }],
        children: rootChildren,
      },
    },
  };
})`;

export async function capturePrototypeToFigmaScene(
  workspacePath: string,
  projectName: string,
  options?: { force?: boolean; includeMobile?: boolean; maxHeight?: number }
): Promise<{ bundle: FigmaSceneBundle; svg: string; fromCache: boolean } | null> {
  const rawHtml = readDesignPrototypeHtml(workspacePath);
  if (!rawHtml?.trim()) return null;

  const tokensCss = readDesignTokensCss(workspacePath) ?? '';
  const sourceHash = crypto
    .createHash('sha256')
    .update('v4:')
    .update(rawHtml)
    .update('\0')
    .update(tokensCss)
    .update(options?.includeMobile ? ':dm' : ':d')
    .digest('hex')
    .slice(0, 20);

  const sceneAbs = path.join(workspacePath, DESIGN_FIGMA_SCENE_REL);
  const svgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);

  if (!options?.force && fs.existsSync(sceneAbs)) {
    try {
      const cached = JSON.parse(fs.readFileSync(sceneAbs, 'utf8')) as CachedSceneFile;
      if (cached._sourceHash === sourceHash) {
        const validated = validateFigmaSceneBundle(cached);
        const svg = fs.existsSync(svgAbs) ? fs.readFileSync(svgAbs, 'utf8') : renderFigmaSceneToSvg(validated);
        return { bundle: validated, svg, fromCache: true };
      }
    } catch { /* rebuild cache */ }
  }

  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) return null;

  const sandboxed = prepareSandboxedPrototypeHtml(workspacePath, rawHtml);
  const maxHeight = Math.max(900, Math.min(14000, options?.maxHeight ?? 12000));
  const artboards: FigmaArtboard[] = [];
  let capturedTokens: Record<string, string> = {};
  let referenceImageDataUrl: string | undefined;

  let formFactorHint = '';
  try {
    const rawStack = fs.readFileSync(path.join(workspacePath, '.pipeline/stack.json'), 'utf8');
    const st = JSON.parse(rawStack) as { targetType?: string; frontendFramework?: string };
    formFactorHint = `${st.targetType ?? ''}:${st.frontendFramework ?? ''}`;
  } catch { /* ignore */ }
  const isMiniProg = /miniprogram/i.test(formFactorHint) || /data-ff-terminal=["']miniprogram["']/i.test(rawHtml);
  const isMobileOnly = isMiniProg || /^(?:mobile):/i.test(formFactorHint) || /expo-rn|flutter-mobile|capacitor-hybrid|ios-swiftui|android-compose/i.test(formFactorHint) || /data-ff-terminal=["'](?:mobile-cross|hybrid-mobile|native-ios|native-android)["']/i.test(rawHtml);
  const viewports: Array<{ name: string; width: number; height: number; isMobile: boolean }> = isMobileOnly
    ? [{ name: `${projectName} · ${isMiniProg ? 'MiniProgram' : 'Mobile'} 390`, width: 390, height: 844, isMobile: true }]
    : [
        { name: `${projectName} · Desktop 1440`, width: 1440, height: 900, isMobile: false },
        ...(options?.includeMobile ? [{ name: `${projectName} · Mobile 390`, width: 390, height: 844, isMobile: true }] : []),
      ];

  for (const vp of viewports) {
    const res = await withPlaywrightPage(
      { executablePath: browser.executablePath, viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2, isMobile: vp.isMobile },
      async (page) => {
        await page.setContent(sandboxed, { waitUntil: 'load', timeout: 15_000 });
        await page.evaluate(`(async () => {
          if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch {} }
          for (const el of document.querySelectorAll('[data-ff-reveal], [data-ff-blur-in], [data-ff-curtain], [data-ff-text-reveal], [data-ff-kinetic-text], [data-ff-svg-draw], .reveal, .scroll-reveal')) {
            el.classList.add('is-revealed', 'in', 'is-visible');
          }
          const h = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
          for (let y = 0; y <= h; y += 640) { window.scrollTo(0, y); window.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 40)); }
          window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll'));
          // Wait for simulated mock data / skeleton loaders (e.g. 400-700ms demo fetch timers) to finish populating
          for (let i = 0; i < 12; i++) {
            await new Promise((r) => setTimeout(r, 80));
            const busy = document.querySelector('[aria-busy="true"], .skeleton, [data-loading="true"]');
            if (!busy || getComputedStyle(busy).display === 'none') break;
          }
          await new Promise((r) => setTimeout(r, 120));
          for (const a of (document.getAnimations?.() || [])) {
            const it = a.effect?.getComputedTiming?.()?.iterations ?? a.effect?.getTiming?.()?.iterations;
            if (it && it !== Infinity) try { a.finish?.(); } catch {}
          }
        })()`);

        // Hybrid Pass 1: Tag & screenshot text-free 3D/complex visual stages at 2× Retina transparent PNG
        const rasterIds = (await page.evaluate(`(${TAG_COMPLEX_VISUALS_SCRIPT})(${maxHeight})`)) as string[];
        const rasterMap: Record<string, string> = {};
        for (const rid of rasterIds) {
          try {
            const buf = await page.locator(`[data-ff-figma-raster="${rid}"]`).first().screenshot({
              type: 'png',
              omitBackground: true,
              animations: 'disabled',
              timeout: 4_000,
            });
            if (buf.length > 64 && buf.length < 1_800_000) {
              rasterMap[rid] = `data:image/png;base64,${buf.toString('base64')}`;
            }
          } catch { /* fall back to native vector extraction */ }
        }
        // Reset scroll back to y=0 after any element screenshot scrolling
        await page.evaluate('window.scrollTo(0, 0); window.dispatchEvent(new Event("scroll"));');

        // Hybrid Pass 2: Extract complete 1:1 native Figma scene tree
        const extracted = await page.evaluate(
          `(${DOM_TO_FIGMA_EXTRACT_SCRIPT})(${JSON.stringify(vp.name)}, ${maxHeight}, ${JSON.stringify(rasterMap)})`
        ) as {
          tokens: Record<string, string>;
          artboard: FigmaArtboard;
        };

        let shotDataUrl: string | undefined;
        if (!vp.isMobile) {
          const buf = await page.screenshot({ type: 'png', fullPage: false });
          if (buf.length < 3_500_000) shotDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
        }
        return { ...extracted, shotDataUrl };
      }
    );
    if (!Object.keys(capturedTokens).length && res.tokens) capturedTokens = res.tokens;
    if (res.shotDataUrl && !referenceImageDataUrl) referenceImageDataUrl = res.shotDataUrl;
    if (res.artboard) artboards.push(res.artboard);
  }

  if (!artboards.length) return null;
  const bundle = validateFigmaSceneBundle({
    version: 1,
    generator: 'forgeflow-figma-bridge',
    projectName,
    exportedAt: new Date().toISOString(),
    source: 'playwright-capture',
    tokens: capturedTokens,
    artboards,
    ...(referenceImageDataUrl ? { referenceImageDataUrl } : {}),
  });

  const svg = renderFigmaSceneToSvg(bundle);
  fs.mkdirSync(path.dirname(sceneAbs), { recursive: true });
  fs.writeFileSync(sceneAbs, `${JSON.stringify({ ...bundle, _sourceHash: sourceHash })}\n`, 'utf8');
  fs.writeFileSync(svgAbs, svg, 'utf8');
  return { bundle, svg, fromCache: false };
}
