import fs from 'node:fs';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import { readDesignPrototypeHtml, readDesignTokensCss } from './storage.js';

export interface SvgPrimitive {
  tag: 'path' | 'circle' | 'rect' | 'polyline' | 'polygon' | 'line' | 'text';
  attrs: Record<string, string>;
  text?: string;
}

export interface ExtractedSymbol {
  id: string;
  viewBox: string;
  primitives: SvgPrimitive[];
}

export interface ExtractedTabItem {
  id: string;
  label: string;
  iconId: string | null;
}

export interface ExtractedPrototypeDesignSystem {
  colors: {
    bg: string;
    surface: string;
    surfaceRaised: string;
    surfacePressed: string;
    primary: string;
    onPrimary: string;
    accent: string;
    text: string;
    textMuted: string;
    textFaint: string;
    border: string;
    positive: string;
    negative: string;
    warning: string;
  };
  fontSize: {
    display: number;
    h1: number;
    h2: number;
    body: number;
    caption: number;
    input: number;
  };
  radius: {
    card: number;
    control: number;
    pill: number;
  };
  tabs: ExtractedTabItem[];
  coinColors: Record<string, string>;
  symbols: ExtractedSymbol[];
  hasSparklines: boolean;
  hasEquityCard: boolean;
}

function parseHexRgb(color: string): [number, number, number] | null {
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1]!;
  if (h.length === 3) {
    return [
      parseInt(h[0]! + h[0]!, 16),
      parseInt(h[1]! + h[1]!, 16),
      parseInt(h[2]! + h[2]!, 16),
    ];
  }
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function relativeHexLuminance(color: string): number | null {
  const rgb = parseHexRgb(color);
  if (!rgb) return null;
  const chan = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2]);
}

function isLightHex(color: string): boolean {
  const lum = relativeHexLuminance(color);
  return lum !== null && lum > 0.45;
}

function pickOnColor(bgColor: string, fallbackDark = '#062018', fallbackLight = '#ffffff'): string {
  const lum = relativeHexLuminance(bgColor);
  if (lum === null) return fallbackDark;
  return lum > 0.42 ? '#090d16' : fallbackLight;
}

function resolveCssVarValue(css: string, rawVal: string, depth = 0): string {
  const trimmed = rawVal.trim();
  if (depth >= 3) return trimmed;
  const vm = trimmed.match(/^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)$/i);
  if (!vm?.[1]) return trimmed;
  const escaped = vm[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const target = css.match(new RegExp(`${escaped}\\s*:\\s*([^;}\\n]+)`, 'i'))?.[1]?.trim();
  if (target) return resolveCssVarValue(css, target, depth + 1);
  return vm[2] ? resolveCssVarValue(css, vm[2], depth + 1) : trimmed;
}

function readVar(css: string, names: string[], fallback: string): string {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = css.match(new RegExp(`${escaped}\\s*:\\s*([^;}\\n]+)`, 'i'))?.[1]?.trim();
    if (hit) {
      const resolved = resolveCssVarValue(css, hit);
      if (resolved && !/^var\(/i.test(resolved)) return resolved;
    }
  }
  return fallback;
}

function inferCanvasBackgroundFromCss(css: string, styleBlocks: string): string | null {
  for (const sel of [
    /\.app\s*\{([^}]*)\}/i,
    /\.phone(?:-shell)?\s*\{([^}]*)\}/i,
    /\.ff-shell\s*\{([^}]*)\}/i,
    /(?:^|\n|\})\s*body\s*\{([^}]*)\}/i,
  ]) {
    const body = styleBlocks.match(sel)?.[1];
    if (!body) continue;
    const bgRaw = body.match(/\bbackground(?:-color)?\s*:\s*([^;}\n]+)/i)?.[1]?.trim();
    if (!bgRaw) continue;
    const firstToken = bgRaw.match(/var\([^)]+\)|#[0-9a-fA-F]{3,8}/)?.[0];
    if (!firstToken) continue;
    const resolved = resolveCssVarValue(css, firstToken);
    if (/^#[0-9a-f]{3,8}$/i.test(resolved)) return resolved;
  }
  const surf = readVar(css, ['--ff-surface-2', '--ff-surface-1', '--ff-color-surface'], '');
  const ink = readVar(css, ['--ff-color-text', '--ff-color-ink', '--ff-ink-1', '--color-text'], '');
  if (/^#[0-9a-f]{3,8}$/i.test(surf) && /^#[0-9a-f]{3,8}$/i.test(ink) && isLightHex(surf) && !isLightHex(ink)) {
    return surf;
  }
  return null;
}

function readPx(css: string, names: string[], fallback: number): number {
  const raw = readVar(css, names, '');
  const m = raw.match(/(\d+(?:\.\d+)?)px/i);
  return m ? Math.round(Number(m[1])) : fallback;
}

function parseTagAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const attrMap: Record<string, string> = {
    'stroke-width': 'strokeWidth',
    'stroke-linecap': 'strokeLinecap',
    'stroke-linejoin': 'strokeLinejoin',
    'stroke-dasharray': 'strokeDasharray',
    'stroke-opacity': 'strokeOpacity',
    'fill-opacity': 'fillOpacity',
    'font-size': 'fontSize',
    'font-weight': 'fontWeight',
    'text-anchor': 'textAnchor',
    'fill-rule': 'fillRule',
    'clip-rule': 'clipRule',
  };
  for (const m of raw.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const rawKey = m[1]!;
    if (rawKey === 'hidden' || rawKey === 'class' || rawKey === 'style') continue;
    const key = attrMap[rawKey.toLowerCase()] ?? rawKey;
    out[key] = m[2] ?? m[3] ?? '';
  }
  return out;
}

const ALLOWED_SVG_PRIMITIVE_TAGS = new Set(['path', 'circle', 'rect', 'polyline', 'polygon', 'line', 'text']);

function extractPrimitivesFromSvgBody(body: string): SvgPrimitive[] {
  const primitives: SvgPrimitive[] = [];
  const elRe = /<(path|circle|rect|polyline|polygon|line|text)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
  for (const em of body.matchAll(elRe)) {
    const tag = em[1]!.toLowerCase() as SvgPrimitive['tag'];
    if (!ALLOWED_SVG_PRIMITIVE_TAGS.has(tag)) continue;
    const attrs = parseTagAttrs(em[2] ?? '');
    const text = tag === 'text' ? (em[3] ?? '').replace(/<[^>]+>/g, '').trim() : undefined;
    primitives.push(text !== undefined ? { tag, attrs, text } : { tag, attrs });
  }
  return primitives;
}

function isIconSizedViewBox(viewBox: string): boolean {
  const nums = viewBox.trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return true;
  return nums[2]! <= 96 && nums[3]! <= 96;
}

function cleanTabLabelHtml(body: string): string {
  return body
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<span\b[^>]*(?:\bhidden\b|\btab-dot\b|\bbadge\b|\bcount\b|\bdot\b)[^>]*>[\s\S]*?<\/span>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSymbols(html: string): ExtractedSymbol[] {
  const symbols: ExtractedSymbol[] = [];
  const seenIds = new Set<string>();
  const seenSignatures = new Map<string, string>();
  const addSymbol = (id: string, viewBox: string, primitives: SvgPrimitive[]) => {
    if (!id || seenIds.has(id) || primitives.length === 0) return;
    seenIds.add(id);
    symbols.push({ id, viewBox, primitives });
  };

  const symRe = /<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/gi;
  for (const m of html.matchAll(symRe)) {
    const headAttrs = m[1] ?? '';
    const id = headAttrs.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]?.trim();
    if (!id) continue;
    const viewBox = headAttrs.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() || '0 0 24 24';
    addSymbol(id, viewBox, extractPrimitivesFromSvgBody(m[2] ?? ''));
  }
  const hasSpriteSymbols = symbols.length > 0;

  // Extract inline <svg> icons inside [data-tab] buttons when <symbol>/<use> sprites are not used
  const tabBtnRe = /<button\b([^>]*\bdata-tab\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/button>/gi;
  for (const m of html.matchAll(tabBtnRe)) {
    const tabId = (m[2] ?? '').trim();
    const body = m[3] ?? '';
    if (!tabId || /<use\b/i.test(body)) continue;
    const svgMatch = body.match(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/i);
    if (!svgMatch) continue;
    const viewBox = svgMatch[1]?.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() || '0 0 24 24';
    const primitives = extractPrimitivesFromSvgBody(svgMatch[2] ?? '');
    if (primitives.length > 0) {
      const symId = `tab-${tabId}`;
      addSymbol(symId, viewBox, primitives);
      seenSignatures.set(JSON.stringify(primitives), symId);
    }
  }

  // When prototype uses inline <svg> icons instead of a <symbol> sprite sheet, promote distinct inline vector icons too
  if (!hasSpriteSymbols) {
    let inlineIdx = 0;
    for (const sm of html.matchAll(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi)) {
      const attrsRaw = sm[1] ?? '';
      const svgBody = sm[2] ?? '';
      if (/<symbol\b|<use\b/i.test(svgBody)) continue;
      if (/\b(?:spark|chart|graph|wave|plot)\b/i.test(attrsRaw)) continue;
      const viewBox = attrsRaw.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() || '0 0 24 24';
      if (!isIconSizedViewBox(viewBox)) continue;
      const primitives = extractPrimitivesFromSvgBody(svgBody);
      if (primitives.length === 0 || primitives.length > 12) continue;
      const sig = JSON.stringify(primitives);
      if (seenSignatures.has(sig)) continue;
      const explicitId =
        attrsRaw.match(/\bdata-(?:ff-)?icon\s*=\s*["']([^"']+)["']/i)?.[1]?.trim()
        || attrsRaw.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]?.trim()
        || attrsRaw.match(/\bclass\s*=\s*["']([^"'\s]+)["']/i)?.[1]?.trim();
      const cleanExplicit = explicitId && !/^(?:icon|svg|ico)$/i.test(explicitId)
        ? explicitId.replace(/[^a-zA-Z0-9_-]+/g, '-')
        : null;
      inlineIdx += 1;
      const id = cleanExplicit && !seenIds.has(cleanExplicit) ? cleanExplicit : `icon-${inlineIdx}`;
      seenSignatures.set(sig, id);
      addSymbol(id, viewBox, primitives);
      if (symbols.length >= 18) break;
    }
  }

  return symbols;
}

function extractTabs(html: string): ExtractedTabItem[] {
  const tabs: ExtractedTabItem[] = [];
  const seen = new Set<string>();
  const re = /<button\b([^>]*\bdata-tab\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/button>/gi;
  for (const m of html.matchAll(re)) {
    const id = (m[2] ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const body = m[3] ?? '';
    const useId = body.match(/<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/i)?.[1]?.trim() ?? null;
    const hasInlineSvg = !useId && /<svg\b[\s\S]*?<(?:path|circle|rect|polyline|polygon|line)\b/i.test(body);
    const iconId = useId ?? (hasInlineSvg ? `tab-${id}` : null);
    const label = cleanTabLabelHtml(body);
    if (label) tabs.push({ id, label, iconId });
  }
  if (tabs.length >= 2) return tabs.slice(0, 5);

  const navBlock = html.match(/<(?:nav|div)\b[^>]*class\s*=\s*["'][^"']*\btabbar\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:nav|div)>/i)?.[1] ?? '';
  if (navBlock) {
    for (const bm of navBlock.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)) {
      const body = bm[1] ?? '';
      const iconId = body.match(/<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/i)?.[1]?.trim() ?? null;
      const label = cleanTabLabelHtml(body);
      const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `tab-${tabs.length + 1}`;
      if (label && !seen.has(label)) {
        seen.add(label);
        tabs.push({ id, label, iconId });
      }
    }
  }
  return tabs.slice(0, 5);
}

function extractCoinColors(html: string, css = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/data-symbol\s*=\s*["']([A-Z0-9]{2,10})["'][^>]*?--coin\s*:\s*(#[0-9a-fA-F]{3,8})/gi)) {
    out[m[1]!.toUpperCase()] = m[2]!;
  }
  for (const m of html.matchAll(/--coin\s*:\s*(#[0-9a-fA-F]{3,8})[^>]*?data-symbol\s*=\s*["']([A-Z0-9]{2,10})["']/gi)) {
    out[m[2]!.toUpperCase()] = m[1]!;
  }
  for (const m of css.matchAll(/--ff-color-badge-([a-z0-9]{2,10})(?:-1)?\s*:\s*(#[0-9a-fA-F]{3,8})/gi)) {
    const sym = m[1]!.toUpperCase();
    if (!out[sym]) out[sym] = m[2]!;
  }
  return out;
}

const clampNum = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export function extractPrototypeDesignSystemFromStrings(
  rawHtml: string,
  rawTokensCss = '',
  formFactor?: TerminalFormFactor
): ExtractedPrototypeDesignSystem {
  const styleBlocks = [...rawHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? '').join('\n');
  const css = `${rawTokensCss}\n${styleBlocks}`;
  const isMp = formFactor === 'miniprogram' || /data-ff-terminal=["']miniprogram["']/i.test(rawHtml);

  const explicitBg = readVar(
    css,
    [
      '--ff-color-bg', '--color-bg', '--ff-bg', '--bg',
      '--ff-app-bg', '--ff-page-bg', '--ff-color-canvas', '--ff-canvas',
      '--ff-color-porcelain', '--ff-color-paper',
    ],
    '',
  );
  const bg = explicitBg || inferCanvasBackgroundFromCss(css, styleBlocks) || '#07130f';
  const light = isLightHex(bg);
  const primary = readVar(
    css,
    [
      '--ff-color-primary', '--color-primary', '--ff-primary',
      '--ff-color-brand', '--ff-brand', '--color-brand', '--brand', '--ff-accent-1',
    ],
    light ? '#3b46c8' : '#91e7c2',
  );

  const colors = {
    bg,
    surface: readVar(css, ['--ff-color-surface', '--color-surface', '--ff-surface', '--ff-surface-1'], light ? '#ffffff' : '#0c1b15'),
    surfaceRaised: readVar(css, ['--ff-color-surface-raised', '--ff-color-surface-soft', '--ff-color-surface-2', '--ff-color-elevated', '--ff-surface-2', '--ff-surface-elevated'], light ? '#f6f8fb' : '#11241c'),
    surfacePressed: readVar(css, ['--ff-color-surface-pressed', '--ff-color-bg-2', '--ff-surface-sunken', '--ff-color-page-backdrop'], light ? '#e9edf5' : '#162b22'),
    primary,
    onPrimary: readVar(css, ['--ff-color-on-primary', '--ff-on-accent', '--ff-color-on-accent', '--ff-ink-on-accent', '--ff-color-ink-inverse'], pickOnColor(primary)),
    accent: readVar(css, ['--ff-color-accent', '--color-accent', '--ff-accent', '--ff-accent-1', '--ff-color-gold', '--ff-color-fav', '--ff-color-primary-press'], light ? primary : '#d9ba7c'),
    text: readVar(css, ['--ff-color-text', '--ff-color-ink', '--ff-ink-1', '--ink-1', '--color-text', '--ff-ink'], light ? '#0d1220' : '#eef4ef'),
    textMuted: readVar(css, ['--ff-color-text-muted', '--ff-color-muted', '--ff-ink-2', '--ink-2', '--color-text-muted', '--ff-muted'], light ? '#5b6478' : '#a3b5ac'),
    textFaint: readVar(css, ['--ff-color-text-faint', '--ff-color-faint', '--ff-ink-3', '--ink-3', '--ff-faint'], light ? '#8b95a8' : '#7f958a'),
    border: readVar(css, ['--ff-color-border', '--ff-color-line', '--ff-hairline', '--ff-border', '--color-border', '--ff-line'], light ? 'rgba(16, 24, 44, 0.10)' : 'rgba(218, 239, 228, 0.11)'),
    positive: readVar(css, ['--ff-color-success', '--ff-color-up', '--ff-up', '--ff-color-positive', '--ff-ok', '--color-up', '--color-success'], light ? '#0a9d6c' : '#91e7c2'),
    negative: readVar(css, ['--ff-color-danger', '--ff-color-down', '--ff-down', '--ff-color-negative', '--color-down', '--color-danger'], light ? '#d6455c' : '#ff9b91'),
    warning: readVar(css, ['--ff-color-warning', '--ff-color-warn', '--ff-warn', '--color-warn', '--color-warning'], light ? '#b7791f' : '#e2c286'),
  };

  const fontSize = {
    display: clampNum(readPx(css, ['--ff-text-display'], isMp ? 22 : 24), 18, isMp ? 24 : 26),
    h1: clampNum(readPx(css, ['--ff-text-h1'], isMp ? 18 : 20), 16, isMp ? 22 : 24),
    h2: clampNum(readPx(css, ['--ff-text-h2'], isMp ? 16 : 17), 15, isMp ? 18 : 20),
    body: clampNum(readPx(css, ['--ff-text-body'], 14), 13, 15),
    caption: clampNum(readPx(css, ['--ff-text-caption'], 11), 10, 12),
    input: clampNum(readPx(css, ['--ff-text-input'], 16), 15, 16),
  };

  const radius = {
    card: clampNum(readPx(css, ['--ff-r-card', '--ff-radius-card', '--ff-radius-m', '--ff-radius-l', '--r-card', '--radius-4', '--ff-radius'], 14), 10, 18),
    control: clampNum(readPx(css, ['--ff-r-control', '--ff-radius-control', '--ff-radius-s', '--ff-r-tile', '--r-control', '--radius-2', '--ff-radius-inner'], 10), 8, 14),
    pill: readPx(css, ['--ff-r-pill', '--ff-radius-pill', '--radius-pill'], 999),
  };

  return {
    colors,
    fontSize,
    radius,
    tabs: extractTabs(rawHtml),
    coinColors: extractCoinColors(rawHtml, css),
    symbols: extractSymbols(rawHtml),
    hasSparklines: /sparkline|market-spark|equity-spark/i.test(rawHtml),
    hasEquityCard: /equity-card|asset-total-card/i.test(rawHtml),
  };
}

export function extractPrototypeDesignSystem(
  workspacePath: string,
  formFactor?: TerminalFormFactor
): ExtractedPrototypeDesignSystem | null {
  const protoHtml = readDesignPrototypeHtml(workspacePath);
  const tokensCss = readDesignTokensCss(workspacePath) ?? '';
  if (!protoHtml?.trim() && !tokensCss.trim()) return null;
  return extractPrototypeDesignSystemFromStrings(protoHtml ?? '', tokensCss, formFactor);
}

function buildExpoTokensTs(ds: ExtractedPrototypeDesignSystem): string {
  return `/** Auto-generated deterministically from approved .pipeline/design-prototype.html & design-tokens.css */
export const DESIGN_TOKENS = {
  colors: ${JSON.stringify(ds.colors, null, 2)},
  fontSize: ${JSON.stringify(ds.fontSize, null, 2)},
  radius: ${JSON.stringify(ds.radius, null, 2)},
  tabs: ${JSON.stringify(ds.tabs, null, 2)},
  coinColors: ${JSON.stringify(ds.coinColors, null, 2)},
} as const;

export type DesignColors = typeof DESIGN_TOKENS.colors;
`;
}

function buildExpoIconsTsx(ds: ExtractedPrototypeDesignSystem): string {
  const symbolLines = ds.symbols.map((sym) =>
    `  ${JSON.stringify(sym.id)}: ${JSON.stringify({ viewBox: sym.viewBox, primitives: sym.primitives })},`
  );
  return `/** Auto-generated deterministically from approved .pipeline/design-prototype.html <symbol> definitions */
import React from 'react';
import Svg, { Circle, Line, Path, Polygon, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { DESIGN_TOKENS } from './tokens';

interface SvgPrimitive {
  tag: 'path' | 'circle' | 'rect' | 'polyline' | 'polygon' | 'line' | 'text';
  attrs: Record<string, string>;
  text?: string;
}

const FALLBACK_SYMBOLS: Record<string, { viewBox: string; primitives: SvgPrimitive[] }> = {
  search: { viewBox: '0 0 24 24', primitives: [{ tag: 'circle', attrs: { cx: '11', cy: '11', r: '7' } }, { tag: 'path', attrs: { d: 'm20 20-3.5-3.5' } }] },
  alert: { viewBox: '0 0 24 24', primitives: [{ tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } }, { tag: 'path', attrs: { d: 'M12 8v5M12 16h.01' } }] },
  refresh: { viewBox: '0 0 24 24', primitives: [{ tag: 'path', attrs: { d: 'M21 12a9 9 0 1 1-2.6-6.4' } }, { tag: 'path', attrs: { d: 'M21 4v5h-5' } }] },
  shield: { viewBox: '0 0 24 24', primitives: [{ tag: 'path', attrs: { d: 'M12 2 4 5v6c0 5 3.4 8.5 8 11 4.6-2.5 8-6 8-11V5l-8-3z' } }, { tag: 'path', attrs: { d: 'm9 12 2 2 4-4' } }] },
  check: { viewBox: '0 0 24 24', primitives: [{ tag: 'path', attrs: { d: 'm5 13 4 4L19 7' } }] },
  close: { viewBox: '0 0 24 24', primitives: [{ tag: 'path', attrs: { d: 'M6 6l12 12M18 6 6 18' } }] },
  'chevron-right': { viewBox: '0 0 24 24', primitives: [{ tag: 'path', attrs: { d: 'm9 6 6 6-6 6' } }] },
  eye: { viewBox: '0 0 24 24', primitives: [{ tag: 'path', attrs: { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z' } }, { tag: 'circle', attrs: { cx: '12', cy: '12', r: '3' } }] },
  lock: { viewBox: '0 0 24 24', primitives: [{ tag: 'rect', attrs: { x: '4', y: '10', width: '16', height: '10', rx: '2' } }, { tag: 'path', attrs: { d: 'M8 10V7a4 4 0 0 1 8 0v3' } }] },
};

const SYMBOLS: Record<string, { viewBox: string; primitives: SvgPrimitive[] }> = {
  ...FALLBACK_SYMBOLS,
${symbolLines.join('\n')}
};

export const PROTOTYPE_ICON_NAMES = Object.keys(SYMBOLS);

export function PrototypeIcon({
  name,
  size = 21,
  color = DESIGN_TOKENS.colors.primary,
  strokeWidth = 1.8,
}: {
  name: string;
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  const candidates = [name, \`tab-\${name}\`, \`i-\${name}\`, \`icon-\${name}\`];
  const matched = candidates.find((k) => Boolean(SYMBOLS[k]));
  const sym = matched ? SYMBOLS[matched] : undefined;
  if (!sym) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={strokeWidth} opacity={0.85} />
        <Circle cx={12} cy={12} r={2.5} fill={color} />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox={sym.viewBox} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {sym.primitives.map((p, idx) => {
        const fill = p.attrs.fill === 'currentColor' ? color : p.attrs.fill;
        const stroke = p.attrs.stroke === 'currentColor' ? color : p.attrs.stroke;
        const opacity = p.attrs.opacity !== undefined ? Number(p.attrs.opacity) : undefined;
        const sw = p.attrs.strokeWidth !== undefined ? Number(p.attrs.strokeWidth) : undefined;
        if (p.tag === 'path') {
          return <Path key={idx} d={p.attrs.d || ''} fill={fill} stroke={stroke} opacity={opacity} strokeWidth={sw} />;
        }
        if (p.tag === 'circle') {
          return <Circle key={idx} cx={Number(p.attrs.cx || 0)} cy={Number(p.attrs.cy || 0)} r={Number(p.attrs.r || 1)} fill={fill} stroke={stroke} opacity={opacity} strokeWidth={sw} />;
        }
        if (p.tag === 'rect') {
          return <Rect key={idx} x={Number(p.attrs.x || 0)} y={Number(p.attrs.y || 0)} width={Number(p.attrs.width || 0)} height={Number(p.attrs.height || 0)} rx={p.attrs.rx ? Number(p.attrs.rx) : undefined} fill={fill} stroke={stroke} opacity={opacity} strokeWidth={sw} />;
        }
        if (p.tag === 'polyline') {
          return <Polyline key={idx} points={p.attrs.points || ''} fill={fill || 'none'} stroke={stroke} opacity={opacity} strokeWidth={sw} />;
        }
        if (p.tag === 'polygon') {
          return <Polygon key={idx} points={p.attrs.points || ''} fill={fill} stroke={stroke} opacity={opacity} strokeWidth={sw} />;
        }
        if (p.tag === 'line') {
          return <Line key={idx} x1={Number(p.attrs.x1 || 0)} y1={Number(p.attrs.y1 || 0)} x2={Number(p.attrs.x2 || 0)} y2={Number(p.attrs.y2 || 0)} stroke={stroke} opacity={opacity} strokeWidth={sw} />;
        }
        return (
          <SvgText
            key={idx}
            x={Number(p.attrs.x || 12)}
            y={Number(p.attrs.y || 16)}
            fill={fill || color}
            stroke="none"
            fontSize={Number(p.attrs.fontSize || 11)}
            fontWeight={p.attrs.fontWeight || '700'}
            textAnchor={p.attrs.textAnchor || 'middle'}
          >
            {p.text || ''}
          </SvgText>
        );
      })}
    </Svg>
  );
}

export function PrototypeSparkline({
  points,
  positive = true,
  width = 56,
  height = 26,
  color,
  strokeWidth = 1.6,
  showArea = true,
}: {
  points?: number[];
  positive?: boolean;
  width?: number;
  height?: number;
  color?: string;
  strokeWidth?: number;
  showArea?: boolean;
}) {
  const series = points && points.length >= 2
    ? points
    : (positive ? [42, 46, 44, 52, 50, 58, 63, 61, 69] : [68, 65, 67, 58, 60, 52, 47, 50, 41]);
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = Math.max(1, max - min);
  const pad = 2;
  const coords = series.map((v, i) => {
    const x = (i / (series.length - 1)) * width;
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });
  const linePoints = coords.map((c) => \`\${c.x},\${c.y}\`).join(' ');
  const areaD = \`M 0,\${height} L \${coords.map((c) => \`\${c.x},\${c.y}\`).join(' L ')} L \${width},\${height} Z\`;
  const stroke = color || (positive ? DESIGN_TOKENS.colors.positive : DESIGN_TOKENS.colors.negative);
  return (
    <Svg width={width} height={height} viewBox={\`0 0 \${width} \${height}\`} fill="none">
      {showArea ? <Path d={areaD} fill={stroke} fillOpacity={0.12} stroke="none" /> : null}
      <Polyline points={linePoints} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
`;
}

function alignExpoScaffoldFiles(workspacePath: string, ds: ExtractedPrototypeDesignSystem): string[] {
  const written: string[] = [];
  const replaceColors = (rel: string, replacer: (src: string) => string) => {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) return;
    const prev = fs.readFileSync(abs, 'utf8');
    const next = replacer(prev);
    if (next !== prev) {
      fs.writeFileSync(abs, next, 'utf8');
      written.push(rel);
    }
  };
  replaceColors('app/App.tsx', (src) =>
    src
      .replace(/#0f172a/gi, ds.colors.bg)
      .replace(/#1e293b/gi, ds.colors.surface)
      .replace(/#f8fafc/gi, ds.colors.text)
      .replace(/#94a3b8/gi, ds.colors.textMuted)
      .replace(/#38bdf8/gi, ds.colors.primary)
  );
  replaceColors('app/src/components/RecordCard.tsx', (src) =>
    src
      .replace(/#1e293b/gi, ds.colors.surface)
      .replace(/#f8fafc/gi, ds.colors.text)
      .replace(/#94a3b8/gi, ds.colors.textMuted)
  );

  // Align Maestro scaffold flows with promoted S2 tabs so S3 never locks stale `record-input` CRUD flows onto bespoke domain apps
  const protoHtml = readDesignPrototypeHtml(workspacePath) ?? '';
  if (ds.tabs.length >= 2 && !/\brecord-input\b/i.test(protoHtml)) {
    const firstTab = ds.tabs[0]!;
    const secondTab = ds.tabs[1]!;
    let appId = 'com.forgeflow.app';
    let appTitle = firstTab.label;
    const appJsonAbs = path.join(workspacePath, 'app/app.json');
    if (fs.existsSync(appJsonAbs)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(appJsonAbs, 'utf8')) as {
          expo?: { name?: string; ios?: { bundleIdentifier?: string }; android?: { package?: string } };
        };
        appId = parsed.expo?.ios?.bundleIdentifier || parsed.expo?.android?.package || appId;
        appTitle = parsed.expo?.name?.trim() || appTitle;
      } catch { /* ignore */ }
    }
    replaceColors('.maestro/smoke-flow.yaml', (src) => {
      if (!/\brecord-input\b/.test(src) || !/Maestro Smoke Check/.test(src)) return src;
      const existingAppId = src.match(/^\s*appId:\s*(\S+)/m)?.[1] ?? appId;
      return [
        `appId: ${existingAppId}`,
        '---',
        '- launchApp',
        `- assertVisible: "${firstTab.label.replace(/"/g, '\\"')}"`,
        '- tapOn:',
        `    id: "tab-${secondTab.id}"`,
        `- assertVisible: "${secondTab.label.replace(/"/g, '\\"')}"`,
        '- tapOn:',
        `    id: "tab-${firstTab.id}"`,
        `- assertVisible: "${firstTab.label.replace(/"/g, '\\"')}"`,
        '',
      ].join('\n');
    });
    replaceColors('.maestro/offline-resilience.yaml', (src) => {
      if (!/\brecord-input\b/.test(src) || !/Offline Resilience Entry/.test(src)) return src;
      const existingAppId = src.match(/^\s*appId:\s*(\S+)/m)?.[1] ?? appId;
      return [
        `appId: ${existingAppId}`,
        '---',
        '- launchApp',
        '- setAirplaneMode: enabled',
        '- tapOn:',
        `    id: "tab-${secondTab.id}"`,
        `- assertVisible: "${secondTab.label.replace(/"/g, '\\"')}"`,
        '- setAirplaneMode: disabled',
        '- tapOn:',
        `    id: "tab-${firstTab.id}"`,
        `- assertVisible: "${firstTab.label.replace(/"/g, '\\"')}"`,
        '',
      ].join('\n');
    });
  }
  return written;
}

export function promoteDesignPrototypeToExpoRn(
  workspacePath: string,
  opts?: { overwriteAppEntry?: boolean }
): { promoted: boolean; filesWritten: string[]; symbolCount: number } {
  const ds = extractPrototypeDesignSystem(workspacePath);
  if (!ds) return { promoted: false, filesWritten: [], symbolCount: 0 };

  const outDir = path.join(workspacePath, 'app', 'src', 'design');
  fs.mkdirSync(outDir, { recursive: true });
  const tokensPath = path.join(outDir, 'tokens.ts');
  const iconsPath = path.join(outDir, 'PrototypeIcons.tsx');
  fs.writeFileSync(tokensPath, buildExpoTokensTs(ds), 'utf8');
  fs.writeFileSync(iconsPath, buildExpoIconsTsx(ds), 'utf8');

  const filesWritten = ['app/src/design/tokens.ts', 'app/src/design/PrototypeIcons.tsx'];
  if (opts?.overwriteAppEntry) {
    filesWritten.push(...alignExpoScaffoldFiles(workspacePath, ds));
  }
  return { promoted: true, filesWritten, symbolCount: ds.symbols.length };
}

export function promoteDesignPrototypeToMiniProgram(
  workspacePath: string
): { promoted: boolean; filesWritten: string[] } {
  const ds = extractPrototypeDesignSystem(workspacePath);
  if (!ds) return { promoted: false, filesWritten: [] };

  const stylesDir = path.join(workspacePath, 'styles');
  const utilsDir = path.join(workspacePath, 'utils');
  fs.mkdirSync(stylesDir, { recursive: true });
  fs.mkdirSync(utilsDir, { recursive: true });

  const wxss = `/* Auto-generated from approved .pipeline/design-prototype.html & design-tokens.css */
page {
  background-color: ${ds.colors.bg};
  color: ${ds.colors.text};
  font-size: ${ds.fontSize.body * 2}rpx;
  --ff-color-bg: ${ds.colors.bg};
  --ff-color-surface: ${ds.colors.surface};
  --ff-color-primary: ${ds.colors.primary};
  --ff-color-accent: ${ds.colors.accent};
  --ff-color-text: ${ds.colors.text};
  --ff-color-text-muted: ${ds.colors.textMuted};
  --ff-color-positive: ${ds.colors.positive};
  --ff-color-negative: ${ds.colors.negative};
}
.ff-card { background: ${ds.colors.surface}; border: 2rpx solid ${ds.colors.border}; border-radius: ${ds.radius.card * 2}rpx; padding: 28rpx; }
.ff-search-box { background: ${ds.colors.surface}; border: 2rpx solid ${ds.colors.border}; border-radius: ${ds.radius.control * 2}rpx; min-height: 88rpx; display: flex; align-items: center; padding: 0 24rpx; }
.ff-chip { background: ${ds.colors.surface}; border: 2rpx solid ${ds.colors.border}; border-radius: ${ds.radius.control * 2}rpx; color: ${ds.colors.textMuted}; font-size: ${ds.fontSize.caption * 2}rpx; padding: 0 28rpx; min-height: 88rpx; display: inline-flex; align-items: center; }
.ff-chip-active { background: ${ds.colors.primary}; border-color: ${ds.colors.primary}; color: ${ds.colors.onPrimary}; font-weight: 600; }
.ff-list { background: ${ds.colors.surface}; border: 2rpx solid ${ds.colors.border}; border-radius: ${ds.radius.card * 2}rpx; overflow: hidden; }
.ff-tabbar { background: ${ds.colors.bg}; border-top: 2rpx solid ${ds.colors.border}; display: flex; justify-content: space-around; align-items: center; padding: 12rpx 16rpx calc(20rpx + env(safe-area-inset-bottom)); }
`;
  fs.writeFileSync(path.join(stylesDir, 'design-tokens.wxss'), wxss, 'utf8');
  fs.writeFileSync(
    path.join(utilsDir, 'design-tokens.js'),
    `/** Auto-generated from approved .pipeline/design-prototype.html & design-tokens.css */\nexport const DESIGN_TOKENS = ${JSON.stringify(ds, null, 2)};\n`,
    'utf8'
  );

  const filesWritten = ['styles/design-tokens.wxss', 'utils/design-tokens.js'];
  for (const [rel, importPath] of [['app.wxss', './styles/design-tokens.wxss'], ['src/app.wxss', '../styles/design-tokens.wxss']] as const) {
    const abs = path.join(workspacePath, rel);
    if (!fs.existsSync(abs)) continue;
    const prev = fs.readFileSync(abs, 'utf8');
    if (!prev.includes('design-tokens.wxss')) {
      fs.writeFileSync(abs, `@import "${importPath}";\n${prev}`, 'utf8');
      filesWritten.push(rel);
    }
  }
  const hasRootConfig = fs.existsSync(path.join(workspacePath, 'project.config.json'));
  const hasNestedConfig = fs.existsSync(path.join(workspacePath, 'miniprogram', 'project.config.json'));
  if (!hasRootConfig && !hasNestedConfig) {
    const hardenedProjectConfig = {
      compileType: 'miniprogram',
      libVersion: 'latest',
      setting: {
        urlCheck: true,
        es6: true,
        enhance: true,
        minified: true,
        uglifyFileName: true,
        uploadWithSourceMap: false,
      },
    };
    fs.writeFileSync(path.join(workspacePath, 'project.config.json'), `${JSON.stringify(hardenedProjectConfig, null, 2)}\n`, 'utf8');
    filesWritten.push('project.config.json');
  }
  return { promoted: true, filesWritten };
}

export function buildMobilePrototypeFidelityContract(
  rawHtml: string,
  formFactor: TerminalFormFactor,
  rawTokensCss = ''
): string {
  const ds = extractPrototypeDesignSystemFromStrings(rawHtml, rawTokensCss, formFactor);
  const iconNames = ds.symbols.map((s) => s.id).slice(0, 18);
  const tabDesc = ds.tabs.length
    ? ds.tabs.map((t) => `"${t.label}"${t.iconId ? ` (${t.iconId})` : ''}`).join(' | ')
    : 'matches prototype bottom tabbar';

  if (formFactor === 'miniprogram') {
    return [
      `APPROVED MINI-PROGRAM 1:1 PROTOTYPE FIDELITY CONTRACT (terminal=${formFactor}):`,
      `- SINGLE SOURCE OF UI TRUTH: Pre-compiled \`styles/design-tokens.wxss\` and \`utils/design-tokens.js\` are your runtime style contract. DO NOT build a duplicate Web frontend in \`public/\`.`,
      `- PALETTE LOCK: bg=${ds.colors.bg}, surface=${ds.colors.surface}, primary=${ds.colors.primary}, accent=${ds.colors.accent}, text=${ds.colors.text}, muted=${ds.colors.textMuted}, positive=${ds.colors.positive}, negative=${ds.colors.negative}.`,
      `- TYPOGRAPHY & DENSITY LOCK: display=${ds.fontSize.display}px, h1=${ds.fontSize.h1}px, h2=${ds.fontSize.h2}px, body=${ds.fontSize.body}px, caption=${ds.fontSize.caption}px, card radius=${ds.radius.card}px, page gutter 12–16px.`,
      `- TABBAR LOCK: ${tabDesc}. Reserve \`padding-right: 104px\` top navigation clearance for the 87×32px WeChat capsule.`,
      ds.hasSparklines ? '- VISUAL CRAFT LOCK: Keep bordered cards, crisp SVG/Canvas sparklines with positive/negative polarity colors, and hairline row dividers.' : '',
    ].filter(Boolean).join('\n');
  }

  return [
    `APPROVED REACT NATIVE 1:1 PROTOTYPE FIDELITY CONTRACT (terminal=${formFactor}):`,
    `- SINGLE SOURCE OF UI TRUTH: Pre-compiled \`app/src/design/tokens.ts\` (\`DESIGN_TOKENS\`) and \`app/src/design/PrototypeIcons.tsx\` (\`<PrototypeIcon>\`, \`<PrototypeSparkline>\`) are already generated from the approved S2 prototype. Build ALL screens strictly inside \`app/\` — DO NOT build a duplicate Web frontend in \`public/\`.`,
    `- PALETTE LOCK: bg=${ds.colors.bg}, surface=${ds.colors.surface}, raised=${ds.colors.surfaceRaised}, primary=${ds.colors.primary}, onPrimary=${ds.colors.onPrimary}, accent=${ds.colors.accent}, text=${ds.colors.text}, muted=${ds.colors.textMuted}, positive=${ds.colors.positive}, negative=${ds.colors.negative}. NEVER leave generic scaffold colors (#0f172a / #38bdf8).`,
    `- TYPOGRAPHY & DENSITY LOCK: display=${ds.fontSize.display}px, h1=${ds.fontSize.h1}px, h2=${ds.fontSize.h2}px, body=${ds.fontSize.body}px, caption=${ds.fontSize.caption}px, card radius=${ds.radius.card}px, page gutter 12–16px.`,
    iconNames.length
      ? `- VECTOR ICON LOCK (${ds.symbols.length} symbols extracted): Reuse \`<PrototypeIcon name="..." />\` from \`app/src/design/PrototypeIcons.tsx\` (${iconNames.join(', ')}). NEVER replace icons or coin emblems with 2-letter text boxes or single Unicode dots!`
      : '- VECTOR ICON LOCK: Render crisp vector icons via `react-native-svg` (`<PrototypeIcon>`).',
    ds.hasSparklines
      ? '- SPARKLINE LOCK: Render real SVG `<PrototypeSparkline positive={...} />` charts with semantic positive/negative polarity — NEVER stub sparklines with a flat `borderBottomWidth: 1` View!'
      : '',
    ds.hasEquityCard
      ? '- HERO CARD LOCK: Reproduce the bordered elevated hero KPI summary card (accent hairline border, tabular numerals, privacy toggle / primary action link) above the list.'
      : '',
    `- TABBAR LOCK: Bottom TabBar must display BOTH \`<PrototypeIcon>\` AND label for every approved tab: ${tabDesc} (\`>= 44px\` touch target, \`accessibilityRole="tab"\`${ds.tabs.length ? `, \`testID\` matching [${ds.tabs.map((t) => `"tab-${t.id}"`).join(', ')}]` : ''}).`,
    '- LIST ROW ANATOMY: Wrap rows inside a bordered rounded card container (`borderWidth: 1`, `borderRadius: 12..16`, `overflow: "hidden"`) with horizontal inset hairlines, left `<PrototypeIcon>` badge + stacked title/subtitle, optional `<PrototypeSparkline>`, and right-aligned tabular numerals + polarity pill.',
  ].filter(Boolean).join('\n');
}
