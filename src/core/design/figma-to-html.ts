/**
 * 1:1 Deterministic Figma Scene -> HTML/CSS/Tokens Compiler + Figma REST API URL Importer.
 * Compiles any `FigmaSceneBundle` (from ForgeFlow Figma Bridge Plugin or Figma REST API)
 * into a pixel-faithful, CSP-compliant `.pipeline/design-prototype.html`, `.pipeline/design-tokens.css`,
 * and `.pipeline/design-figma.svg`.
 */
import { relativeLuminance } from './aesthetic-director.js';
import {
  clamp01, parseCssColorToRgba, renderFigmaSceneToSvg, rgbaToCss, rgbaToHex, round2,
  validateFigmaSceneBundle, type FigmaArtboard, type FigmaEffect, type FigmaPaint,
  type FigmaRgba, type FigmaSceneBundle, type FigmaSceneNode,
} from './figma-scene.js';
import { sanitizeImportedFigmaSvg } from './prototype-sandbox.js';

export interface CompiledFigmaPrototype {
  prototypeHtml: string;
  tokensCss: string;
  figmaSvg: string;
  bundle: FigmaSceneBundle;
  referenceImageDataUrl?: string;
}

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function paintToCssBackground(fills?: FigmaPaint[]): string | null {
  if (!fills?.length) return null;
  const parts: string[] = [];
  for (let i = fills.length - 1; i >= 0; i--) {
    const p = fills[i]!;
    if (p.type === 'SOLID') {
      if (parts.length === 0) return rgbaToCss(p.color);
      parts.push(`linear-gradient(${rgbaToCss(p.color)}, ${rgbaToCss(p.color)})`);
    } else if (p.type === 'GRADIENT_LINEAR' && p.stops.length >= 2) {
      const stops = p.stops.map((st) => `${rgbaToCss(st.color)} ${Math.round(st.position * 100)}%`).join(', ');
      parts.push(`linear-gradient(${round2(p.angleDeg)}deg, ${stops})`);
    } else if (p.type === 'GRADIENT_RADIAL' && p.stops.length >= 2) {
      const cx = Math.round((p.cx ?? 0.5) * 100), cy = Math.round((p.cy ?? 0.5) * 100);
      const stops = p.stops.map((st) => `${rgbaToCss(st.color)} ${Math.round(st.position * 100)}%`).join(', ');
      parts.push(`radial-gradient(circle at ${cx}% ${cy}%, ${stops})`);
    }
  }
  return parts.length ? parts.join(', ') : null;
}

function effectsToCss(effects?: FigmaEffect[]): { boxShadow?: string; backdropFilter?: string; filter?: string } {
  if (!effects?.length) return {};
  const shadows: string[] = [];
  let bgBlur = 0;
  let layerBlur = 0;
  for (const ef of effects) {
    if (ef.type === 'DROP_SHADOW' || ef.type === 'INNER_SHADOW') {
      const inset = ef.type === 'INNER_SHADOW' ? 'inset ' : '';
      shadows.push(`${inset}${round2(ef.offsetX)}px ${round2(ef.offsetY)}px ${round2(ef.radius)}px ${round2(ef.spread ?? 0)}px ${rgbaToCss(ef.color)}`);
    } else if (ef.type === 'BACKGROUND_BLUR' && ef.radius > bgBlur) {
      bgBlur = ef.radius;
    } else if (ef.type === 'LAYER_BLUR' && ef.radius > layerBlur) {
      layerBlur = ef.radius;
    }
  }
  return {
    ...(shadows.length ? { boxShadow: shadows.join(', ') } : {}),
    ...(bgBlur > 0.5 ? { backdropFilter: `blur(${round2(bgBlur)}px)` } : {}),
    ...(layerBlur > 0.5 ? { filter: `blur(${round2(layerBlur)}px)` } : {}),
  };
}

function inferSemanticTag(node: FigmaSceneNode, depth: number): string {
  if (node.type === 'TEXT') {
    const fs = node.text?.fontSize ?? 14;
    if (fs >= 32) return 'h1';
    if (fs >= 22) return 'h2';
    if (fs >= 17 && (node.text?.fontWeight ?? 400) >= 600) return 'h3';
    return 'p';
  }
  // Container FRAMEs must stay valid HTML5 flow containers (never h1-h3/p/a/form which auto-close nested headings/links)
  if (node.tag && ['header', 'nav', 'main', 'section', 'article', 'footer', 'button'].includes(node.tag)) {
    return node.tag;
  }
  const n = node.name.toLowerCase();
  if (depth === 1 && /header|topbar|navbar|nav/.test(n)) return 'header';
  if (depth === 1 && /footer/.test(n)) return 'footer';
  if (/button|btn|cta/.test(n) && node.height <= 68 && node.width <= 360) return 'button';
  if (depth === 1) return 'section';
  return 'div';
}

function extractTokensCss(bundle: FigmaSceneBundle): string {
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(bundle.tokens)) {
    const cssKey = k.startsWith('--') ? k : `--ff-${k.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}`;
    vars[cssKey] = v;
  }
  const primaryAb = bundle.artboards[0]!;
  const bgRgba = parseCssColorToRgba(primaryAb.backgroundColor) ?? (primaryAb.root.fills?.[0]?.type === 'SOLID' ? primaryAb.root.fills[0].color : null);
  const bgHex = bgRgba ? rgbaToHex(bgRgba) : '#0f1115';
  const lum = relativeLuminance(bgHex);
  const isDark = lum !== null ? lum < 0.35 : true;

  // Harvest dominant surface, text, border & accent colors from the scene graph if missing
  let surfaceHex = '', textHex = '', primaryHex = '', borderHex = '';
  const visit = (n: FigmaSceneNode) => {
    if (!textHex && n.type === 'TEXT' && n.text) textHex = rgbaToHex(n.text.color);
    if (!borderHex && n.strokes?.[0]) borderHex = rgbaToHex(n.strokes[0].color);
    if (n.fills?.[0]?.type === 'SOLID') {
      const hx = rgbaToHex(n.fills[0].color);
      const nl = relativeLuminance(hx);
      if (!surfaceHex && hx.toLowerCase() !== bgHex.toLowerCase() && n.width >= 160 && n.height >= 60) {
        if ((isDark && nl !== null && nl < 0.3) || (!isDark && nl !== null && nl > 0.7)) surfaceHex = hx;
      }
      if (!primaryHex && n.width >= 60 && n.width <= 260 && n.height >= 28 && n.height <= 64) {
        const c = n.fills[0].color;
        const sat = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
        if (sat > 0.25) primaryHex = hx;
      }
    }
    for (const k of n.children ?? []) visit(k);
  };
  visit(primaryAb.root);

  vars['--ff-color-bg'] ||= bgHex;
  vars['--ff-color-surface'] ||= surfaceHex || (isDark ? '#161a20' : '#ffffff');
  vars['--ff-color-text'] ||= textHex || (isDark ? '#f3f5f8' : '#111827');
  vars['--ff-color-text-muted'] ||= isDark ? '#94a3b8' : '#64748b';
  vars['--ff-color-primary'] ||= primaryHex || '#2dd4bf';
  vars['--ff-color-border'] ||= borderHex || (isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)');
  vars['--ff-radius'] ||= '12px';

  const lines = Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`);
  return `:root {\n  color-scheme: ${isDark ? 'dark' : 'light'};\n  accent-color: var(--ff-color-primary);\n${lines.join('\n')}\n}\n`;
}

/**
 * Compiles any FigmaSceneBundle into a pixel-exact 1:1 HTML+CSS prototype,
 * CSS design tokens, and synchronized layered SVG.
 */
export function compileFigmaSceneToPrototype(rawBundle: FigmaSceneBundle): CompiledFigmaPrototype {
  const bundle = validateFigmaSceneBundle(rawBundle);
  const tokensCss = extractTokensCss(bundle);
  const figmaSvg = renderFigmaSceneToSvg(bundle);

  const desktopAb = bundle.artboards.find((a) => a.width >= 768) ?? bundle.artboards[0]!;
  const mobileAb = bundle.artboards.find((a) => a !== desktopAb && a.width < 768) ?? null;

  const cssRules: string[] = [];
  let clsSeq = 0;

  const compileArtboard = (ab: FigmaArtboard, abClass: string): string => {
    const emitNode = (node: FigmaSceneNode, depth: number, isRoot: boolean): string => {
      const cls = `fg-n${++clsSeq}`;
      const decls: string[] = [];
      if (isRoot) {
        decls.push(`position: relative`, `width: ${round2(ab.width)}px`, `min-height: ${round2(ab.height)}px`, `margin: 0 auto`);
      } else {
        decls.push(`position: absolute`, `left: ${round2(node.x)}px`, `top: ${round2(node.y)}px`, `width: ${round2(node.width)}px`, `height: ${round2(node.height)}px`);
      }
      if (node.opacity !== undefined && node.opacity < 0.99) decls.push(`opacity: ${round2(node.opacity)}`);
      if (node.clipsContent) decls.push('overflow: hidden');

      if (node.rotation && Math.abs(node.rotation) > 0.05) decls.push(`transform: rotate(${round2(-node.rotation)}deg)`);
      const bg = paintToCssBackground(node.fills);
      if (bg) decls.push(`background: ${bg}`);
      if (node.strokes?.[0]) {
        const st = node.strokes[0];
        const style = st.dashPattern?.length ? 'dashed' : 'solid';
        const col = rgbaToCss(st.color);
        if (st.sideWeights) {
          if (st.sideWeights.top > 0) decls.push(`border-top: ${round2(st.sideWeights.top)}px ${style} ${col}`);
          if (st.sideWeights.right > 0) decls.push(`border-right: ${round2(st.sideWeights.right)}px ${style} ${col}`);
          if (st.sideWeights.bottom > 0) decls.push(`border-bottom: ${round2(st.sideWeights.bottom)}px ${style} ${col}`);
          if (st.sideWeights.left > 0) decls.push(`border-left: ${round2(st.sideWeights.left)}px ${style} ${col}`);
        } else {
          decls.push(`border: ${round2(st.weight)}px ${style} ${col}`);
        }
      }
      if (node.cornerRadii) decls.push(`border-radius: ${node.cornerRadii.map((r) => `${round2(r)}px`).join(' ')}`);
      else if (node.cornerRadius && node.cornerRadius > 0) decls.push(`border-radius: ${round2(node.cornerRadius)}px`);

      const eff = effectsToCss(node.effects);
      if (eff.boxShadow) decls.push(`box-shadow: ${eff.boxShadow}`);
      if (eff.backdropFilter) decls.push(`backdrop-filter: ${eff.backdropFilter}`, `-webkit-backdrop-filter: ${eff.backdropFilter}`);
      if (eff.filter) decls.push(`filter: ${eff.filter}`);

      if (node.type === 'TEXT' && node.text) {
        const t = node.text;
        const alignMap = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' } as const;
        decls.push(
          'margin: 0',
          `color: ${rgbaToCss(t.color)}`,
          `font-family: ${t.fontFamily}`,
          `font-size: ${round2(t.fontSize)}px`,
          `font-weight: ${t.fontWeight}`,
          `line-height: ${round2(t.lineHeightPx)}px`,
          `text-align: ${alignMap[t.textAlignHorizontal] ?? 'left'}`,
          'white-space: pre-wrap',
          'word-break: break-word'
        );
        if (Math.abs(t.letterSpacingPx) >= 0.05) decls.push(`letter-spacing: ${round2(t.letterSpacingPx)}px`);
        if (t.textDecoration === 'UNDERLINE') decls.push('text-decoration: underline');
        else if (t.textDecoration === 'STRIKETHROUGH') decls.push('text-decoration: line-through');
        cssRules.push(`.${cls} { ${decls.join('; ')}; }`);
        const tag = inferSemanticTag(node, depth);
        return `<${tag} class="${cls}" data-figma-name="${escHtml(node.name)}">${escHtml(t.characters)}</${tag}>`;
      }

      if (node.type === 'SVG' && node.svgMarkup) {
        decls.push('display: flex', 'align-items: center', 'justify-content: center');
        cssRules.push(`.${cls} { ${decls.join('; ')}; }`, `.${cls} > svg { width: 100%; height: 100%; display: block; }`);
        return `<div class="${cls}" data-figma-name="${escHtml(node.name)}" aria-hidden="true">${node.svgMarkup}</div>`;
      }

      if (node.type === 'IMAGE' && node.imageDataUrl) {
        decls.push('display: block', 'object-fit: cover');
        cssRules.push(`.${cls} { ${decls.join('; ')}; }`);
        return `<img class="${cls}" src="${escHtml(node.imageDataUrl)}" alt="${escHtml(node.name)}" loading="lazy">`;
      }

      const tag = isRoot ? 'main' : inferSemanticTag(node, depth);
      if (tag === 'button') decls.push('cursor: pointer', 'font: inherit', 'color: inherit');
      cssRules.push(`.${cls} { ${decls.join('; ')}; }`);
      const layoutAttr = node.layoutMode && node.layoutMode !== 'NONE' ? ` data-figma-layout="${node.layoutMode}"` : '';
      const typeAttr = tag === 'button' ? ' type="button"' : '';
      const childrenHtml = (node.children ?? []).map((c) => emitNode(c, depth + 1, false)).join('\n');
      return `<${tag} class="${cls}" data-figma-name="${escHtml(node.name)}"${layoutAttr}${typeAttr}>${childrenHtml}</${tag}>`;
    };

    const rootHtml = emitNode(ab.root, 0, true);
    return `<div class="fg-artboard-wrap ${abClass}" data-design-width="${round2(ab.width)}" data-design-height="${round2(ab.height)}"><div class="fg-scaler">${rootHtml}</div></div>`;
  };

  const desktopHtml = compileArtboard(desktopAb, 'fg-desktop');
  const mobileHtml = mobileAb ? compileArtboard(mobileAb, 'fg-mobile') : '';
  const bodyBg = desktopAb.backgroundColor || 'var(--ff-color-bg)';

  const prototypeHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escHtml(bundle.projectName)} — Figma 1:1 Imported Prototype</title>
  <style>
${tokensCss}
    *, *::before, *::after { box-sizing: border-box; }
    h1, h2, h3, p { margin: 0; }
    button { background: transparent; border: 0; padding: 0; margin: 0; appearance: none; -webkit-appearance: none; font: inherit; color: inherit; }
    html, body { margin: 0; padding: 0; background: ${escHtml(bodyBg)}; color: var(--ff-color-text); font-family: -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Hiragino Sans GB", sans-serif; overflow-x: hidden; -webkit-font-smoothing: antialiased; }
    .fg-artboard-wrap { width: 100%; overflow: hidden; display: flex; justify-content: center; }
    .fg-scaler { transform-origin: top center; }
    ${mobileAb ? '.fg-mobile { display: none; }\n    @media (max-width: 767px) { .fg-desktop { display: none; } .fg-mobile { display: flex; } }' : ''}
    ${cssRules.join('\n    ')}
  </style>
</head>
<body>
  <!-- Compiled 1:1 from FigmaSceneBundle (${escHtml(bundle.source)} · ${escHtml(bundle.exportedAt)}) -->
  ${desktopHtml}
  ${mobileHtml}
  <script>
    (function () {
      function fitArtboards() {
        var vw = document.documentElement.clientWidth || window.innerWidth || 1280;
        var wraps = document.querySelectorAll('.fg-artboard-wrap');
        for (var i = 0; i < wraps.length; i++) {
          var w = wraps[i];
          if (getComputedStyle(w).display === 'none') continue;
          var dw = Number(w.getAttribute('data-design-width')) || 1440;
          var dh = Number(w.getAttribute('data-design-height')) || 900;
          var sc = Math.min(1, vw / dw);
          var scaler = w.firstElementChild;
          if (!scaler) continue;
          scaler.style.width = dw + 'px';
          scaler.style.height = dh + 'px';
          scaler.style.transform = sc < 0.999 ? 'scale(' + sc.toFixed(4) + ')' : 'none';
          w.style.height = Math.ceil(dh * sc) + 'px';
        }
      }
      fitArtboards();
      window.addEventListener('resize', fitArtboards, { passive: true });
    })();
  </script>
</body>
</html>
`;

  return {
    prototypeHtml,
    tokensCss,
    figmaSvg,
    bundle,
    referenceImageDataUrl: bundle.referenceImageDataUrl,
  };
}

// ---------------------------------------------------------------------------
// Direct Figma Share URL + REST API Importer (Strict api.figma.com only)
// ---------------------------------------------------------------------------

export function parseFigmaShareUrl(rawUrl: string): { fileKey: string; nodeId: string | null } {
  let u: URL;
  try { u = new URL(rawUrl.trim()); } catch { throw new Error('请输入有效的 Figma 设计稿链接（例如 https://www.figma.com/design/<fileKey>/...?node-id=1-2）'); }
  if (!/^(?:www\.)?figma\.com$/i.test(u.hostname)) throw new Error('仅允许官方 figma.com 设计稿链接（已拦截非官方域名）');
  const m = u.pathname.match(/^\/(?:design|file|proto|board)\/([A-Za-z0-9_-]{10,64})/i);
  if (!m?.[1]) throw new Error('无法从链接中解析 Figma fileKey，请复制完整的 /design/ 或 /file/ 链接');
  const rawNode = u.searchParams.get('node-id')?.trim() || null;
  const nodeId = rawNode ? rawNode.replace(/-/g, ':') : null;
  return { fileKey: m[1], nodeId };
}

interface FigmaApiNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  opacity?: number;
  clipsContent?: boolean;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL';
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  primaryAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX';
  layoutWrap?: 'NO_WRAP' | 'WRAP';
  backgroundColor?: FigmaRgba;
  fills?: Array<{ type?: string; visible?: boolean; opacity?: number; color?: FigmaRgba; gradientStops?: Array<{ position: number; color: FigmaRgba }>; gradientHandlePositions?: Array<{ x: number; y: number }> }>;
  strokes?: Array<{ type?: string; visible?: boolean; opacity?: number; color?: FigmaRgba }>;
  strokeWeight?: number;
  cornerRadius?: number;
  rectangleCornerRadii?: [number, number, number, number];
  effects?: Array<{ type?: string; visible?: boolean; color?: FigmaRgba; offset?: { x: number; y: number }; radius?: number; spread?: number }>;
  characters?: string;
  style?: { fontFamily?: string; fontSize?: number; fontWeight?: number; lineHeightPx?: number; letterSpacing?: number; textAlignHorizontal?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED'; textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH' };
  children?: FigmaApiNode[];
}

function convertFigmaApiPaints(fills?: FigmaApiNode['fills']): FigmaPaint[] {
  const out: FigmaPaint[] = [];
  for (const f of fills ?? []) {
    if (f.visible === false) continue;
    const op = f.opacity ?? 1;
    if (f.type === 'SOLID' && f.color) {
      out.push({ type: 'SOLID', color: { r: clamp01(f.color.r), g: clamp01(f.color.g), b: clamp01(f.color.b), a: clamp01((f.color.a ?? 1) * op) } });
    } else if (f.type === 'GRADIENT_LINEAR' && f.gradientStops && f.gradientStops.length >= 2) {
      let angleDeg = 180;
      const h = f.gradientHandlePositions;
      if (h && h.length >= 2) {
        angleDeg = Math.round(((Math.atan2(h[1]!.y - h[0]!.y, h[1]!.x - h[0]!.x) * 180) / Math.PI + 90 + 360) % 360);
      }
      out.push({
        type: 'GRADIENT_LINEAR',
        angleDeg,
        stops: f.gradientStops.map((s) => ({ position: clamp01(s.position), color: { r: clamp01(s.color.r), g: clamp01(s.color.g), b: clamp01(s.color.b), a: clamp01((s.color.a ?? 1) * op) } })),
      });
    }
  }
  return out;
}

function convertFigmaApiNode(
  apiNode: FigmaApiNode,
  parentBox: { x: number; y: number },
  svgMap: Map<string, string>,
  imageMap: Map<string, string>,
  depth = 0
): FigmaSceneNode | null {
  if (apiNode.visible === false || depth > 22) return null;
  const box = apiNode.absoluteBoundingBox;
  if (!box || box.width < 1 || box.height < 1) return null;

  const x = round2(box.x - parentBox.x);
  const y = round2(box.y - parentBox.y);
  const w = round2(box.width);
  const h = round2(box.height);

  if (svgMap.has(apiNode.id)) {
    return {
      id: apiNode.id, name: apiNode.name || 'Vector', type: 'SVG',
      x, y, width: w, height: h,
      ...(apiNode.opacity !== undefined && apiNode.opacity < 0.99 ? { opacity: apiNode.opacity } : {}),
      svgMarkup: svgMap.get(apiNode.id),
    };
  }
  if (imageMap.has(apiNode.id)) {
    return {
      id: apiNode.id, name: apiNode.name || 'Image', type: 'IMAGE',
      x, y, width: w, height: h,
      ...(apiNode.opacity !== undefined && apiNode.opacity < 0.99 ? { opacity: apiNode.opacity } : {}),
      ...(apiNode.cornerRadius ? { cornerRadius: apiNode.cornerRadius } : {}),
      imageDataUrl: imageMap.get(apiNode.id),
    };
  }

  const fills = convertFigmaApiPaints(apiNode.fills);
  if (apiNode.type === 'TEXT') {
    const firstSolid = fills.find((f): f is Extract<FigmaPaint, { type: 'SOLID' }> => f.type === 'SOLID');
    const st = apiNode.style ?? {};
    return {
      id: apiNode.id, name: apiNode.name || 'Text', type: 'TEXT',
      x, y, width: w, height: h,
      ...(apiNode.opacity !== undefined && apiNode.opacity < 0.99 ? { opacity: apiNode.opacity } : {}),
      text: {
        characters: apiNode.characters ?? '',
        fontFamily: st.fontFamily ? `"${st.fontFamily}", Inter, system-ui, sans-serif` : 'Inter, system-ui, sans-serif',
        fontSize: st.fontSize ?? 14,
        fontWeight: st.fontWeight ?? 400,
        lineHeightPx: st.lineHeightPx ?? (st.fontSize ?? 14) * 1.4,
        letterSpacingPx: st.letterSpacing ?? 0,
        textAlignHorizontal: st.textAlignHorizontal ?? 'LEFT',
        color: firstSolid?.color ?? { r: 0.95, g: 0.95, b: 0.95, a: 1 },
        ...(st.textDecoration && st.textDecoration !== 'NONE' ? { textDecoration: st.textDecoration } : {}),
      },
    };
  }

  const strokes = (apiNode.strokes ?? [])
    .filter((s) => s.visible !== false && s.type === 'SOLID' && s.color)
    .map((s) => ({ color: { r: clamp01(s.color!.r), g: clamp01(s.color!.g), b: clamp01(s.color!.b), a: clamp01((s.color!.a ?? 1) * (s.opacity ?? 1)) }, weight: apiNode.strokeWeight ?? 1 }));

  const effects: FigmaEffect[] = [];
  for (const ef of apiNode.effects ?? []) {
    if (ef.visible === false) continue;
    if ((ef.type === 'DROP_SHADOW' || ef.type === 'INNER_SHADOW') && ef.color) {
      effects.push({ type: ef.type, color: ef.color, offsetX: ef.offset?.x ?? 0, offsetY: ef.offset?.y ?? 0, radius: ef.radius ?? 0, spread: ef.spread ?? 0 });
    } else if (ef.type === 'BACKGROUND_BLUR' && ef.radius) {
      effects.push({ type: 'BACKGROUND_BLUR', radius: ef.radius });
    }
  }

  const children = (apiNode.children ?? [])
    .map((c) => convertFigmaApiNode(c, box, svgMap, imageMap, depth + 1))
    .filter((n): n is FigmaSceneNode => Boolean(n));

  return {
    id: apiNode.id,
    name: apiNode.name || apiNode.type,
    type: children.length ? 'FRAME' : 'RECTANGLE',
    x, y, width: w, height: h,
    ...(apiNode.opacity !== undefined && apiNode.opacity < 0.99 ? { opacity: apiNode.opacity } : {}),
    ...(apiNode.clipsContent ? { clipsContent: true } : {}),
    ...(apiNode.layoutMode === 'HORIZONTAL' || apiNode.layoutMode === 'VERTICAL' ? {
      layoutMode: apiNode.layoutMode,
      itemSpacing: apiNode.itemSpacing,
      paddingTop: apiNode.paddingTop, paddingRight: apiNode.paddingRight, paddingBottom: apiNode.paddingBottom, paddingLeft: apiNode.paddingLeft,
      primaryAxisAlignItems: apiNode.primaryAxisAlignItems, counterAxisAlignItems: apiNode.counterAxisAlignItems,
      ...(apiNode.layoutWrap === 'WRAP' ? { layoutWrap: 'WRAP' as const } : {}),
    } : {}),
    ...(fills.length ? { fills } : {}),
    ...(strokes.length ? { strokes } : {}),
    ...(apiNode.rectangleCornerRadii ? { cornerRadii: apiNode.rectangleCornerRadii } : apiNode.cornerRadius ? { cornerRadius: apiNode.cornerRadius } : {}),
    ...(effects.length ? { effects } : {}),
    ...(children.length ? { children } : {}),
  };
}

export async function fetchFigmaSceneFromUrl(params: {
  figmaUrl: string;
  accessToken: string;
  projectName?: string;
}): Promise<FigmaSceneBundle> {
  const token = params.accessToken.trim();
  if (!token) throw new Error('请填写 Figma Personal Access Token（可在 Figma → Settings → Security → Personal access tokens 生成）');
  const { fileKey, nodeId } = parseFigmaShareUrl(params.figmaUrl);
  const headers = { 'X-Figma-Token': token };

  const fetchFigmaJson = async <T>(apiPath: string): Promise<T> => {
    const res = await fetch(`https://api.figma.com/v1${apiPath}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.status === 403 || res.status === 401) throw new Error('Figma Token 无效或无权访问该设计文件，请检查 Token 权限 (file_content:read)');
    if (res.status === 404) throw new Error('未找到对应的 Figma 文件或节点 ID，请确认链接是否正确');
    if (!res.ok) throw new Error(`Figma API 请求失败 (HTTP ${res.status})`);
    return (await res.json()) as T;
  };

  let targetNode: FigmaApiNode | null = null;
  let docName = params.projectName || 'Figma Design';

  if (nodeId) {
    const data = await fetchFigmaJson<{ name?: string; nodes?: Record<string, { document?: FigmaApiNode }> }>(
      `/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}`
    );
    if (data.name) docName = data.name;
    targetNode = data.nodes?.[nodeId]?.document ?? Object.values(data.nodes ?? {})[0]?.document ?? null;
  } else {
    const data = await fetchFigmaJson<{ name?: string; document?: { children?: Array<{ children?: FigmaApiNode[] }> } }>(
      `/files/${encodeURIComponent(fileKey)}?depth=6`
    );
    if (data.name) docName = data.name;
    const firstPage = data.document?.children?.[0];
    targetNode = firstPage?.children?.find((n) => n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'SECTION') ?? firstPage?.children?.[0] ?? null;
  }

  if (!targetNode || !targetNode.absoluteBoundingBox) {
    throw new Error('选中的 Figma 节点不是有效画板（请选择一个顶层 Frame 再复制链接）');
  }

  // Collect vector & image-fill node IDs for batched asset export (bounded <= 24 for speed)
  const vectorIds: string[] = [];
  const imageNodeIds: string[] = [];
  const scanAssets = (n: FigmaApiNode, depth: number) => {
    if (n.visible === false || depth > 14) return;
    if (['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON', 'LINE', 'ELLIPSE'].includes(n.type) && vectorIds.length < 24) {
      vectorIds.push(n.id);
      return;
    }
    if ((n.fills ?? []).some((f) => f.visible !== false && f.type === 'IMAGE') && imageNodeIds.length < 16) {
      imageNodeIds.push(n.id);
    }
    for (const c of n.children ?? []) scanAssets(c, depth + 1);
  };
  scanAssets(targetNode, 0);

  const svgMap = new Map<string, string>();
  const imageMap = new Map<string, string>();
  let referenceImageDataUrl: string | undefined;

  // Fetch reference PNG + optional image nodes in parallel
  const pngIds = [targetNode.id, ...imageNodeIds];
  const emptyImages: { images?: Record<string, string | null> } = { images: {} };
  const [pngUrlResp, svgUrlResp] = await Promise.all([
    fetchFigmaJson<{ images?: Record<string, string | null> }>(`/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(pngIds.join(','))}&format=png&scale=2`).catch(() => emptyImages),
    vectorIds.length
      ? fetchFigmaJson<{ images?: Record<string, string | null> }>(`/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(vectorIds.join(','))}&format=svg`).catch(() => emptyImages)
      : Promise.resolve(emptyImages),
  ]);

  const fetchCdnBytes = async (url: string, maxBytes: number): Promise<Buffer | null> => {
    try {
      const parsed = new URL(url);
      if (!/(?:figma\.com|amazonaws\.com|cloudfront\.net)$/i.test(parsed.hostname)) return null;
      const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
      if (!r.ok) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      return buf.length > 0 && buf.length <= maxBytes ? buf : null;
    } catch { return null; }
  };

  const refPngUrl = pngUrlResp.images?.[targetNode.id];
  if (refPngUrl) {
    const buf = await fetchCdnBytes(refPngUrl, 3_500_000);
    if (buf) referenceImageDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
  }
  await Promise.all(imageNodeIds.map(async (id) => {
    const u = pngUrlResp.images?.[id];
    if (!u) return;
    const buf = await fetchCdnBytes(u, 1_500_000);
    if (buf) imageMap.set(id, `data:image/png;base64,${buf.toString('base64')}`);
  }));
  await Promise.all(vectorIds.map(async (id) => {
    const u = svgUrlResp.images?.[id];
    if (!u) return;
    const buf = await fetchCdnBytes(u, 250_000);
    if (buf) {
      try { svgMap.set(id, sanitizeImportedFigmaSvg(buf.toString('utf8')).trim()); } catch { /* skip malformed svg */ }
    }
  }));

  const rootBox = targetNode.absoluteBoundingBox;
  const rootScene = convertFigmaApiNode(targetNode, rootBox, svgMap, imageMap, 0);
  if (!rootScene) throw new Error('Figma 节点树转换失败');

  const bgSolid = rootScene.fills?.find((f): f is Extract<FigmaPaint, { type: 'SOLID' }> => f.type === 'SOLID');
  const bgCss = bgSolid ? rgbaToHex(bgSolid.color) : targetNode.backgroundColor ? rgbaToHex(targetNode.backgroundColor) : '#ffffff';

  return validateFigmaSceneBundle({
    version: 1,
    generator: 'forgeflow-figma-bridge',
    projectName: docName,
    exportedAt: new Date().toISOString(),
    source: 'figma-rest-api',
    tokens: {},
    artboards: [{
      id: targetNode.id,
      name: targetNode.name || docName,
      width: round2(rootBox.width),
      height: round2(rootBox.height),
      backgroundColor: bgCss,
      root: rootScene,
    }],
    ...(referenceImageDataUrl ? { referenceImageDataUrl } : {}),
  });
}
