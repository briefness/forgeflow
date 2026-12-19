/**
 * Canonical 1:1 Bidirectional Figma Scene Intermediate Representation (IR).
 * Shared by:
 *  - Playwright DOM -> Figma 1:1 capture (`figma-capture.ts`)
 *  - Figma Plugin / Figma REST API -> 1:1 HTML+CSS compiler (`figma-to-html.ts`)
 *  - Zero-plugin 1:1 multi-artboard layered SVG renderer (`renderFigmaSceneToSvg`)
 */
import { sanitizeImportedFigmaSvg } from './prototype-sandbox.js';

export interface FigmaRgba {
  r: number; // 0..1
  g: number; // 0..1
  b: number; // 0..1
  a: number; // 0..1
}

export interface FigmaGradientStop {
  position: number; // 0..1
  color: FigmaRgba;
}

export type FigmaPaint =
  | { type: 'SOLID'; color: FigmaRgba }
  | { type: 'GRADIENT_LINEAR'; angleDeg: number; stops: FigmaGradientStop[] }
  | { type: 'GRADIENT_RADIAL'; cx?: number; cy?: number; rx?: number; ry?: number; stops: FigmaGradientStop[] };

export interface FigmaStrokeSideWeights {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface FigmaStroke {
  color: FigmaRgba;
  weight: number;
  sideWeights?: FigmaStrokeSideWeights;
  dashPattern?: number[];
}

export type FigmaEffect =
  | { type: 'DROP_SHADOW' | 'INNER_SHADOW'; color: FigmaRgba; offsetX: number; offsetY: number; radius: number; spread?: number }
  | { type: 'BACKGROUND_BLUR' | 'LAYER_BLUR'; radius: number };

export interface FigmaTextPayload {
  characters: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  lineHeightPx: number;
  letterSpacingPx: number;
  textAlignHorizontal: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED';
  color: FigmaRgba;
  fills?: FigmaPaint[];
  textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH';
  textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE';
  singleLine?: boolean;
}

export interface FigmaSceneNode {
  id: string;
  name: string;
  type: 'FRAME' | 'RECTANGLE' | 'TEXT' | 'SVG' | 'IMAGE';
  tag?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  opacity?: number;
  clipsContent?: boolean;
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL';
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  primaryAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX';
  layoutWrap?: 'NO_WRAP' | 'WRAP';
  fills?: FigmaPaint[];
  strokes?: FigmaStroke[];
  cornerRadius?: number;
  cornerRadii?: [number, number, number, number];
  effects?: FigmaEffect[];
  text?: FigmaTextPayload;
  svgMarkup?: string;
  imageDataUrl?: string;
  children?: FigmaSceneNode[];
}

export interface FigmaArtboard {
  id: string;
  name: string;
  width: number;
  height: number;
  backgroundColor: string;
  root: FigmaSceneNode;
}

export interface FigmaSceneBundle {
  version: 1;
  generator: 'forgeflow-figma-bridge';
  projectName: string;
  exportedAt: string;
  source: 'playwright-capture' | 'figma-plugin' | 'figma-rest-api';
  tokens: Record<string, string>;
  artboards: FigmaArtboard[];
  referenceImageDataUrl?: string;
}

const MAX_SCENE_NODES = 8000;
const SAFE_DATA_IMG_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
export const round2 = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;

export function rgbaToCss(c: FigmaRgba): string {
  const r = Math.round(clamp01(c.r) * 255);
  const g = Math.round(clamp01(c.g) * 255);
  const b = Math.round(clamp01(c.b) * 255);
  const a = round2(clamp01(c.a));
  return a >= 0.995 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a})`;
}

export function rgbaToHex(c: FigmaRgba): string {
  const toH = (n: number) => Math.round(clamp01(n) * 255).toString(16).padStart(2, '0');
  return `#${toH(c.r)}${toH(c.g)}${toH(c.b)}`;
}

export function parseCssColorToRgba(raw?: string | null): FigmaRgba | null {
  if (!raw) return null;
  const s = raw.trim();
  const rgb = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (rgb) {
    let a = 1;
    if (rgb[4] !== undefined) a = rgb[4].endsWith('%') ? Number(rgb[4].slice(0, -1)) / 100 : Number(rgb[4]);
    return { r: clamp01(Number(rgb[1]) / 255), g: clamp01(Number(rgb[2]) / 255), b: clamp01(Number(rgb[3]) / 255), a: clamp01(a) };
  }
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
  if (!hex) return null;
  const exp = hex.length <= 4 ? hex.split('').map((ch) => ch + ch).join('') : hex;
  const r = parseInt(exp.slice(0, 2), 16) / 255;
  const g = parseInt(exp.slice(2, 4), 16) / 255;
  const b = parseInt(exp.slice(4, 6), 16) / 255;
  const a = exp.length === 8 ? parseInt(exp.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

function sanitizeRgba(raw: unknown): FigmaRgba {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { r: clamp01(Number(o.r ?? 0)), g: clamp01(Number(o.g ?? 0)), b: clamp01(Number(o.b ?? 0)), a: clamp01(Number(o.a ?? 1)) };
}

function sanitizeNode(raw: unknown, counter: { n: number }, depth: number): FigmaSceneNode | null {
  if (!raw || typeof raw !== 'object' || counter.n >= MAX_SCENE_NODES || depth > 28) return null;
  const o = raw as Record<string, unknown>;
  const type = String(o.type ?? 'FRAME').toUpperCase();
  if (!['FRAME', 'RECTANGLE', 'TEXT', 'SVG', 'IMAGE'].includes(type)) return null;
  counter.n += 1;

  const node: FigmaSceneNode = {
    id: String(o.id ?? `n-${counter.n}`).slice(0, 80),
    name: String(o.name ?? type.toLowerCase()).slice(0, 80),
    type: type as FigmaSceneNode['type'],
    tag: typeof o.tag === 'string' ? o.tag.toLowerCase().slice(0, 24) : undefined,
    x: round2(Number(o.x ?? 0)),
    y: round2(Number(o.y ?? 0)),
    width: Math.max(0, round2(Number(o.width ?? 0))),
    height: Math.max(0, round2(Number(o.height ?? 0))),
  };
  if (o.rotation !== undefined && Number.isFinite(Number(o.rotation)) && Math.abs(Number(o.rotation)) > 0.05) {
    node.rotation = round2(Number(o.rotation));
  }
  if (o.opacity !== undefined) node.opacity = clamp01(Number(o.opacity));
  if (o.clipsContent) node.clipsContent = true;
  if (o.layoutMode === 'HORIZONTAL' || o.layoutMode === 'VERTICAL') {
    node.layoutMode = o.layoutMode;
    if (o.itemSpacing !== undefined) node.itemSpacing = Math.max(0, round2(Number(o.itemSpacing)));
    if (o.paddingTop !== undefined) node.paddingTop = Math.max(0, round2(Number(o.paddingTop)));
    if (o.paddingRight !== undefined) node.paddingRight = Math.max(0, round2(Number(o.paddingRight)));
    if (o.paddingBottom !== undefined) node.paddingBottom = Math.max(0, round2(Number(o.paddingBottom)));
    if (o.paddingLeft !== undefined) node.paddingLeft = Math.max(0, round2(Number(o.paddingLeft)));
    if (['MIN', 'CENTER', 'MAX', 'SPACE_BETWEEN'].includes(String(o.primaryAxisAlignItems))) {
      node.primaryAxisAlignItems = o.primaryAxisAlignItems as FigmaSceneNode['primaryAxisAlignItems'];
    }
    if (['MIN', 'CENTER', 'MAX'].includes(String(o.counterAxisAlignItems))) {
      node.counterAxisAlignItems = o.counterAxisAlignItems as FigmaSceneNode['counterAxisAlignItems'];
    }
    if (o.layoutWrap === 'WRAP') node.layoutWrap = 'WRAP';
  }
  const sanitizePaints = (rawPaints: unknown): FigmaPaint[] => {
    if (!Array.isArray(rawPaints)) return [];
    const fills: FigmaPaint[] = [];
    for (const p of rawPaints.slice(0, 6)) {
      if (!p || typeof p !== 'object') continue;
      const po = p as Record<string, unknown>;
      if (po.type === 'SOLID') fills.push({ type: 'SOLID', color: sanitizeRgba(po.color) });
      else if (po.type === 'GRADIENT_LINEAR' && Array.isArray(po.stops) && po.stops.length >= 2) {
        fills.push({
          type: 'GRADIENT_LINEAR',
          angleDeg: round2(Number(po.angleDeg ?? 180)),
          stops: po.stops.slice(0, 8).map((st) => {
            const so = (st && typeof st === 'object' ? st : {}) as Record<string, unknown>;
            return { position: clamp01(Number(so.position ?? 0)), color: sanitizeRgba(so.color) };
          }),
        });
      } else if (po.type === 'GRADIENT_RADIAL' && Array.isArray(po.stops) && po.stops.length >= 2) {
        fills.push({
          type: 'GRADIENT_RADIAL',
          cx: po.cx !== undefined ? clamp01(Number(po.cx)) : 0.5,
          cy: po.cy !== undefined ? clamp01(Number(po.cy)) : 0.5,
          rx: po.rx !== undefined ? Math.max(0.05, Math.min(2, round2(Number(po.rx)))) : 0.5,
          ry: po.ry !== undefined ? Math.max(0.05, Math.min(2, round2(Number(po.ry)))) : 0.5,
          stops: po.stops.slice(0, 8).map((st) => {
            const so = (st && typeof st === 'object' ? st : {}) as Record<string, unknown>;
            return { position: clamp01(Number(so.position ?? 0)), color: sanitizeRgba(so.color) };
          }),
        });
      }
    }
    return fills;
  };
  const fills = sanitizePaints(o.fills);
  if (fills.length) node.fills = fills;
  if (Array.isArray(o.strokes)) {
    const strokes: FigmaStroke[] = o.strokes.slice(0, 4).filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object')).map((s) => {
      const sw = s.sideWeights && typeof s.sideWeights === 'object' ? (s.sideWeights as Record<string, unknown>) : null;
      const sideWeights = sw
        ? {
            top: Math.max(0, Math.min(24, round2(Number(sw.top ?? 0)))),
            right: Math.max(0, Math.min(24, round2(Number(sw.right ?? 0)))),
            bottom: Math.max(0, Math.min(24, round2(Number(sw.bottom ?? 0)))),
            left: Math.max(0, Math.min(24, round2(Number(sw.left ?? 0)))),
          }
        : undefined;
      const dashPattern = Array.isArray(s.dashPattern)
        ? s.dashPattern.slice(0, 4).map((d) => Math.max(1, Math.min(64, round2(Number(d))))).filter((d) => Number.isFinite(d))
        : undefined;
      return {
        color: sanitizeRgba(s.color),
        weight: Math.max(0.5, Math.min(24, round2(Number(s.weight ?? 1)))),
        ...(sideWeights ? { sideWeights } : {}),
        ...(dashPattern?.length ? { dashPattern } : {}),
      };
    });
    if (strokes.length) node.strokes = strokes;
  }
  if (Array.isArray(o.cornerRadii) && o.cornerRadii.length === 4) {
    node.cornerRadii = o.cornerRadii.map((v) => Math.max(0, round2(Number(v ?? 0)))) as [number, number, number, number];
  } else if (o.cornerRadius !== undefined) {
    node.cornerRadius = Math.max(0, round2(Number(o.cornerRadius)));
  }
  if (Array.isArray(o.effects)) {
    const effects: FigmaEffect[] = [];
    for (const ef of o.effects.slice(0, 6)) {
      if (!ef || typeof ef !== 'object') continue;
      const eo = ef as Record<string, unknown>;
      if (eo.type === 'DROP_SHADOW' || eo.type === 'INNER_SHADOW') {
        effects.push({
          type: eo.type,
          color: sanitizeRgba(eo.color),
          offsetX: round2(Number(eo.offsetX ?? 0)),
          offsetY: round2(Number(eo.offsetY ?? 0)),
          radius: Math.max(0, round2(Number(eo.radius ?? 0))),
          spread: eo.spread !== undefined ? round2(Number(eo.spread)) : undefined,
        });
      } else if (eo.type === 'BACKGROUND_BLUR' || eo.type === 'LAYER_BLUR') {
        effects.push({ type: eo.type, radius: Math.max(0, Math.min(96, round2(Number(eo.radius ?? 0)))) });
      }
    }
    if (effects.length) node.effects = effects;
  }
  if (node.type === 'TEXT' && o.text && typeof o.text === 'object') {
    const t = o.text as Record<string, unknown>;
    const align = String(t.textAlignHorizontal ?? 'LEFT').toUpperCase();
    const textFills = sanitizePaints(t.fills);
    const tc = String(t.textCase ?? 'ORIGINAL').toUpperCase();
    node.text = {
      characters: String(t.characters ?? '').slice(0, 4000),
      fontFamily: String(t.fontFamily ?? 'Inter, system-ui, sans-serif').slice(0, 120),
      fontSize: Math.max(8, Math.min(180, round2(Number(t.fontSize ?? 14)))),
      fontWeight: Math.max(100, Math.min(900, Math.round(Number(t.fontWeight ?? 400)))),
      lineHeightPx: Math.max(10, Math.min(240, round2(Number(t.lineHeightPx ?? Number(t.fontSize ?? 14) * 1.4)))),
      letterSpacingPx: Math.max(-10, Math.min(40, round2(Number(t.letterSpacingPx ?? 0)))),
      textAlignHorizontal: (['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED'].includes(align) ? align : 'LEFT') as FigmaTextPayload['textAlignHorizontal'],
      color: sanitizeRgba(t.color),
      ...(textFills.length ? { fills: textFills } : {}),
      textDecoration: t.textDecoration === 'UNDERLINE' || t.textDecoration === 'STRIKETHROUGH' ? t.textDecoration : 'NONE',
      ...(tc === 'UPPER' || tc === 'LOWER' || tc === 'TITLE' ? { textCase: tc } : {}),
      ...(t.singleLine ? { singleLine: true } : {}),
    };
  }
  if (node.type === 'SVG' && typeof o.svgMarkup === 'string' && o.svgMarkup.trim()) {
    try { node.svgMarkup = sanitizeImportedFigmaSvg(o.svgMarkup).trim(); } catch { return null; }
  }
  if (node.type === 'IMAGE' && typeof o.imageDataUrl === 'string' && SAFE_DATA_IMG_RE.test(o.imageDataUrl.trim()) && o.imageDataUrl.length < 3_500_000) {
    node.imageDataUrl = o.imageDataUrl.trim();
  }
  if (Array.isArray(o.children) && o.children.length) {
    const kids: FigmaSceneNode[] = [];
    for (const c of o.children) {
      const k = sanitizeNode(c, counter, depth + 1);
      if (k) kids.push(k);
    }
    if (kids.length) node.children = kids;
  }
  return node;
}

export function validateFigmaSceneBundle(raw: unknown): FigmaSceneBundle {
  if (!raw || typeof raw !== 'object') throw new Error('Figma 场景 JSON 格式非法：根节点必须是对象');
  const o = raw as Record<string, unknown>;
  const rawArtboards = Array.isArray(o.artboards) ? o.artboards : (o.root && typeof o.root === 'object' ? [{ id: 'artboard-1', name: String(o.projectName ?? 'Artboard'), width: Number((o.root as Record<string, unknown>).width ?? 1440), height: Number((o.root as Record<string, unknown>).height ?? 900), backgroundColor: '#ffffff', root: o.root }] : []);
  if (!rawArtboards.length) throw new Error('Figma 场景 JSON 缺少有效的 artboards 画板列表');

  const counter = { n: 0 };
  const artboards: FigmaArtboard[] = [];
  for (const ab of rawArtboards.slice(0, 6)) {
    if (!ab || typeof ab !== 'object') continue;
    const abo = ab as Record<string, unknown>;
    const root = sanitizeNode(abo.root, counter, 0);
    if (!root) continue;
    artboards.push({
      id: String(abo.id ?? `ab-${artboards.length + 1}`).slice(0, 80),
      name: String(abo.name ?? `Artboard ${artboards.length + 1}`).slice(0, 80),
      width: Math.max(200, Math.min(4096, round2(Number(abo.width ?? root.width) || 1440))),
      height: Math.max(200, Math.min(12000, round2(Number(abo.height ?? root.height) || 900))),
      backgroundColor: typeof abo.backgroundColor === 'string' && abo.backgroundColor.trim() ? abo.backgroundColor.trim().slice(0, 40) : '#0f1115',
      root,
    });
  }
  if (!artboards.length) throw new Error('Figma 场景 JSON 未包含可解析的画板节点树');

  const tokens: Record<string, string> = {};
  if (o.tokens && typeof o.tokens === 'object') {
    for (const [k, v] of Object.entries(o.tokens as Record<string, unknown>).slice(0, 120)) {
      if (typeof v === 'string' && /^[a-z0-9_./-]+$/i.test(k) && v.trim().length <= 160) tokens[k] = v.trim();
    }
  }
  const src = o.source === 'figma-plugin' || o.source === 'figma-rest-api' ? o.source : 'playwright-capture';
  const refImg = typeof o.referenceImageDataUrl === 'string' && SAFE_DATA_IMG_RE.test(o.referenceImageDataUrl.trim()) && o.referenceImageDataUrl.length < 5_000_000
    ? o.referenceImageDataUrl.trim()
    : undefined;

  return {
    version: 1,
    generator: 'forgeflow-figma-bridge',
    projectName: String(o.projectName ?? artboards[0]!.name ?? 'ForgeFlow Design').slice(0, 80),
    exportedAt: typeof o.exportedAt === 'string' ? o.exportedAt : new Date().toISOString(),
    source: src,
    tokens,
    artboards,
    ...(refImg ? { referenceImageDataUrl: refImg } : {}),
  };
}

const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[^A-Za-z_]/, 'N_').slice(0, 64) || 'Layer';

/**
 * Renders a 1:1 FigmaSceneBundle into a real multi-artboard layered SVG so even
 * zero-plugin ⌘V copy-paste into Figma reproduces the exact rendered page 1:1.
 */
export function renderFigmaSceneToSvg(bundle: FigmaSceneBundle): string {
  const defs: string[] = [];
  let defSeq = 0;

  const paintFillAttr = (fills?: FigmaPaint[]): string => {
    if (!fills?.length) return 'none';
    const top = fills[fills.length - 1]!;
    if (top.type === 'SOLID') return rgbaToCss(top.color);
    const gid = `ff_grad_${++defSeq}`;
    const stops = top.stops.map((st) => `<stop offset="${Math.round(st.position * 100)}%" stop-color="${rgbaToHex(st.color)}" stop-opacity="${round2(st.color.a)}"/>`).join('');
    if (top.type === 'GRADIENT_RADIAL') {
      const cx = Math.round((top.cx ?? 0.5) * 100), cy = Math.round((top.cy ?? 0.5) * 100), rr = Math.round(Math.max(top.rx ?? 0.5, top.ry ?? 0.5) * 100);
      defs.push(`<radialGradient id="${gid}" cx="${cx}%" cy="${cy}%" r="${rr}%">${stops}</radialGradient>`);
      return `url(#${gid})`;
    }
    const rad = ((top.angleDeg - 90) * Math.PI) / 180;
    const x1 = round2(50 - Math.cos(rad) * 50), y1 = round2(50 - Math.sin(rad) * 50);
    const x2 = round2(50 + Math.cos(rad) * 50), y2 = round2(50 + Math.sin(rad) * 50);
    defs.push(`<linearGradient id="${gid}" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">${stops}</linearGradient>`);
    return `url(#${gid})`;
  };

  const renderNode = (node: FigmaSceneNode, ox: number, oy: number): string => {
    const ax = round2(ox + node.x), ay = round2(oy + node.y);
    const w = round2(node.width), h = round2(node.height);
    const opAttr = node.opacity !== undefined && node.opacity < 0.99 ? ` opacity="${round2(node.opacity)}"` : '';
    const r = node.cornerRadii ? Math.max(...node.cornerRadii) : (node.cornerRadius ?? 0);
    const rxAttr = r > 0 ? ` rx="${round2(Math.min(r, w / 2, h / 2))}"` : '';

    if (node.type === 'TEXT' && node.text?.characters.trim()) {
      const t = node.text;
      const lines = t.characters.split(/\r?\n/);
      const anchor = t.textAlignHorizontal === 'CENTER' ? 'middle' : t.textAlignHorizontal === 'RIGHT' ? 'end' : 'start';
      const tx = anchor === 'middle' ? round2(ax + w / 2) : anchor === 'end' ? round2(ax + w) : ax;
      const ff = escXml(t.fontFamily.replace(/"/g, "'"));
      const ls = Math.abs(t.letterSpacingPx) >= 0.1 ? ` letter-spacing="${t.letterSpacingPx}"` : '';
      const tspans = lines.map((ln, idx) => `<tspan x="${tx}" dy="${idx === 0 ? 0 : round2(t.lineHeightPx)}">${escXml(ln)}</tspan>`).join('');
      const baseY = round2(ay + Math.min(t.lineHeightPx, t.fontSize * 1.15));
      return `<text id="${safeId(node.name)}" x="${tx}" y="${baseY}" fill="${rgbaToCss(t.color)}" font-family="${ff}" font-size="${t.fontSize}" font-weight="${t.fontWeight}" text-anchor="${anchor}"${ls}${opAttr}>${tspans}</text>`;
    }

    if (node.type === 'SVG' && node.svgMarkup && w > 0 && h > 0) {
      const inner = node.svgMarkup.replace(/^<\?xml[\s\S]*?\?>\s*/i, '');
      const placed = inner.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
        const cleaned = attrs.replace(/\s(?:x|y|width|height)=["'][^"']*["']/gi, '');
        return `<svg x="${ax}" y="${ay}" width="${w}" height="${h}"${cleaned}>`;
      });
      return `<g id="${safeId(node.name)}"${opAttr}>${placed}</g>`;
    }

    if (node.type === 'IMAGE' && node.imageDataUrl && w > 0 && h > 0) {
      let clipAttr = '';
      if (r > 0) {
        const cid = `ff_clip_${++defSeq}`;
        defs.push(`<clipPath id="${cid}"><rect x="${ax}" y="${ay}" width="${w}" height="${h}"${rxAttr}/></clipPath>`);
        clipAttr = ` clip-path="url(#${cid})"`;
      }
      return `<image id="${safeId(node.name)}" x="${ax}" y="${ay}" width="${w}" height="${h}" href="${escXml(node.imageDataUrl)}" preserveAspectRatio="xMidYMid slice"${clipAttr}${opAttr}/>`;
    }

    const fill = paintFillAttr(node.fills);
    const st = node.strokes?.[0];
    const dashAttr = st?.dashPattern?.length ? ` stroke-dasharray="${st.dashPattern.join(' ')}"` : '';
    const hasSideStroke = Boolean(st?.sideWeights);
    const uniformStrokeAttr = st && !hasSideStroke ? ` stroke="${rgbaToCss(st.color)}" stroke-width="${st.weight}"${dashAttr}` : '';
    let bgRect = (fill !== 'none' || (st && !hasSideStroke)) && w > 0 && h > 0
      ? `<rect x="${ax}" y="${ay}" width="${w}" height="${h}" fill="${fill}"${uniformStrokeAttr}${rxAttr}/>`
      : '';
    if (st?.sideWeights && w > 0 && h > 0) {
      const col = rgbaToCss(st.color);
      const sw = st.sideWeights;
      if (sw.top > 0) bgRect += `<line x1="${ax}" y1="${round2(ay + sw.top / 2)}" x2="${round2(ax + w)}" y2="${round2(ay + sw.top / 2)}" stroke="${col}" stroke-width="${sw.top}"${dashAttr}/>`;
      if (sw.bottom > 0) bgRect += `<line x1="${ax}" y1="${round2(ay + h - sw.bottom / 2)}" x2="${round2(ax + w)}" y2="${round2(ay + h - sw.bottom / 2)}" stroke="${col}" stroke-width="${sw.bottom}"${dashAttr}/>`;
      if (sw.left > 0) bgRect += `<line x1="${round2(ax + sw.left / 2)}" y1="${ay}" x2="${round2(ax + sw.left / 2)}" y2="${round2(ay + h)}" stroke="${col}" stroke-width="${sw.left}"${dashAttr}/>`;
      if (sw.right > 0) bgRect += `<line x1="${round2(ax + w - sw.right / 2)}" y1="${ay}" x2="${round2(ax + w - sw.right / 2)}" y2="${round2(ay + h)}" stroke="${col}" stroke-width="${sw.right}"${dashAttr}/>`;
    }
    const kids = (node.children ?? []).map((c) => renderNode(c, ax, ay)).filter(Boolean).join('');
    if (!bgRect && !kids) return '';
    let clipAttr = '';
    if (node.clipsContent && kids && w > 0 && h > 0) {
      const cid = `ff_clip_${++defSeq}`;
      defs.push(`<clipPath id="${cid}"><rect x="${ax}" y="${ay}" width="${w}" height="${h}"${rxAttr}/></clipPath>`);
      clipAttr = ` clip-path="url(#${cid})"`;
    }
    return `<g id="${safeId(node.name)}"${clipAttr}${opAttr}>${bgRect}${kids}</g>`;
  };

  const gap = 80;
  const pad = 48;
  let curX = pad;
  let maxH = 0;
  const artboardBlocks: string[] = [];

  for (const ab of bundle.artboards) {
    const cid = `ff_ab_${++defSeq}`;
    defs.push(`<clipPath id="${cid}"><rect x="${curX}" y="${pad + 32}" width="${ab.width}" height="${ab.height}" rx="12"/></clipPath>`);
    const content = renderNode(ab.root, curX, pad + 32);
    artboardBlocks.push(
      `<g id="${safeId(ab.name)}">` +
        `<text x="${curX}" y="${pad + 18}" fill="#475569" font-family="ui-monospace, Menlo, monospace" font-size="13" font-weight="700">${escXml(ab.name)} (${Math.round(ab.width)} × ${Math.round(ab.height)})</text>` +
        `<g clip-path="url(#${cid})"><rect x="${curX}" y="${pad + 32}" width="${ab.width}" height="${ab.height}" fill="${escXml(ab.backgroundColor)}"/>${content}</g>` +
      `</g>`
    );
    curX += ab.width + gap;
    maxH = Math.max(maxH, ab.height);
  }

  const totalW = Math.max(400, Math.round(curX - gap + pad));
  const totalH = Math.max(400, Math.round(maxH + pad * 2 + 32));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">\n  <title>${escXml(bundle.projectName)} — ForgeFlow 1:1 Figma Layered Export</title>\n  <defs>${defs.join('')}</defs>\n  <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#e2e8f0" id="Canvas_Backdrop"/>\n  ${artboardBlocks.join('\n  ')}\n</svg>\n`;
}
