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

function readVar(css: string, names: string[], fallback: string): string {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = css.match(new RegExp(`${escaped}\\s*:\\s*([^;}\\n]+)`, 'i'))?.[1]?.trim();
    if (hit && !/^var\(/i.test(hit)) return hit;
  }
  return fallback;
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

function extractSymbols(html: string): ExtractedSymbol[] {
  const symbols: ExtractedSymbol[] = [];
  const allowedTags = new Set(['path', 'circle', 'rect', 'polyline', 'polygon', 'line', 'text']);
  const symRe = /<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/gi;
  for (const m of html.matchAll(symRe)) {
    const headAttrs = m[1] ?? '';
    const id = headAttrs.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]?.trim();
    if (!id) continue;
    const viewBox = headAttrs.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() || '0 0 24 24';
    const body = m[2] ?? '';
    const primitives: SvgPrimitive[] = [];
    const elRe = /<(path|circle|rect|polyline|polygon|line|text)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
    for (const em of body.matchAll(elRe)) {
      const tag = em[1]!.toLowerCase() as SvgPrimitive['tag'];
      if (!allowedTags.has(tag)) continue;
      const attrs = parseTagAttrs(em[2] ?? '');
      const text = tag === 'text' ? (em[3] ?? '').replace(/<[^>]+>/g, '').trim() : undefined;
      primitives.push(text !== undefined ? { tag, attrs, text } : { tag, attrs });
    }
    if (primitives.length > 0) symbols.push({ id, viewBox, primitives });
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
    const iconId = body.match(/<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/i)?.[1]?.trim() ?? null;
    const label = body.replace(/<svg[\s\S]*?<\/svg>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (label) tabs.push({ id, label, iconId });
  }
  if (tabs.length >= 2) return tabs.slice(0, 5);

  const navBlock = html.match(/<(?:nav|div)\b[^>]*class\s*=\s*["'][^"']*\btabbar\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:nav|div)>/i)?.[1] ?? '';
  if (navBlock) {
    for (const bm of navBlock.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)) {
      const body = bm[1] ?? '';
      const iconId = body.match(/<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/i)?.[1]?.trim() ?? null;
      const label = body.replace(/<svg[\s\S]*?<\/svg>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `tab-${tabs.length + 1}`;
      if (label && !seen.has(label)) {
        seen.add(label);
        tabs.push({ id, label, iconId });
      }
    }
  }
  return tabs.slice(0, 5);
}

function extractCoinColors(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/data-symbol\s*=\s*["']([A-Z0-9]{2,10})["'][^>]*?--coin\s*:\s*(#[0-9a-fA-F]{3,8})/gi)) {
    out[m[1]!.toUpperCase()] = m[2]!;
  }
  for (const m of html.matchAll(/--coin\s*:\s*(#[0-9a-fA-F]{3,8})[^>]*?data-symbol\s*=\s*["']([A-Z0-9]{2,10})["']/gi)) {
    out[m[2]!.toUpperCase()] = m[1]!;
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

  const colors = {
    bg: readVar(css, ['--ff-color-bg', '--color-bg'], '#07130f'),
    surface: readVar(css, ['--ff-color-surface', '--color-surface'], '#0c1b15'),
    surfaceRaised: readVar(css, ['--ff-color-surface-raised', '--ff-color-surface-soft'], '#11241c'),
    surfacePressed: readVar(css, ['--ff-color-surface-pressed'], '#162b22'),
    primary: readVar(css, ['--ff-color-primary', '--color-primary'], '#91e7c2'),
    onPrimary: readVar(css, ['--ff-color-on-primary'], '#062018'),
    accent: readVar(css, ['--ff-color-accent'], '#d9ba7c'),
    text: readVar(css, ['--ff-color-text', '--color-text'], '#eef4ef'),
    textMuted: readVar(css, ['--ff-color-text-muted', '--color-text-muted'], '#a3b5ac'),
    textFaint: readVar(css, ['--ff-color-text-faint'], '#7f958a'),
    border: readVar(css, ['--ff-color-border'], 'rgba(218, 239, 228, 0.11)'),
    positive: readVar(css, ['--ff-color-success'], '#91e7c2'),
    negative: readVar(css, ['--ff-color-danger'], '#ff9b91'),
    warning: readVar(css, ['--ff-color-warning'], '#e2c286'),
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
    card: clampNum(readPx(css, ['--radius-4', '--ff-radius'], 14), 10, 18),
    control: clampNum(readPx(css, ['--radius-2', '--ff-radius-inner'], 10), 8, 14),
    pill: readPx(css, ['--radius-pill'], 999),
  };

  return {
    colors,
    fontSize,
    radius,
    tabs: extractTabs(rawHtml),
    coinColors: extractCoinColors(rawHtml),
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

const SYMBOLS: Record<string, { viewBox: string; primitives: SvgPrimitive[] }> = {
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
  const normalized = SYMBOLS[name] ? name : (SYMBOLS[\`i-\${name}\`] ? \`i-\${name}\` : name);
  const sym = SYMBOLS[normalized];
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
  formFactor: TerminalFormFactor
): string {
  const ds = extractPrototypeDesignSystemFromStrings(rawHtml, '', formFactor);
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
    `- TABBAR LOCK: Bottom TabBar must display BOTH \`<PrototypeIcon>\` AND label for every approved tab: ${tabDesc} (\`>= 44px\` touch target, \`accessibilityRole="tab"\`).`,
    '- LIST ROW ANATOMY: Wrap rows inside a bordered rounded card container (`borderWidth: 1`, `borderRadius: 12..16`, `overflow: "hidden"`) with horizontal inset hairlines, left `<PrototypeIcon>` badge + stacked title/subtitle, optional `<PrototypeSparkline>`, and right-aligned tabular numerals + polarity pill.',
  ].filter(Boolean).join('\n');
}
