import fs from 'node:fs';
import path from 'node:path';
import type { TypographyVoiceId } from '../../design/aesthetic-director.js';

export type DisplayFontId = 'instrument-serif' | 'space-grotesk' | 'syne' | 'jetbrains-mono' | 'system';

export interface DisplayFontMeta {
  id: DisplayFontId;
  familyName: string;
  label: string;
  fallbackStack: string;
  file: string | null;
  weight: string;
  unicodeRange: string;
  bestForVoices: readonly TypographyVoiceId[];
}

const LATIN_UNICODE_RANGE = 'U+0000-00FF, U+2000-206F, U+20A0-20CF';

export const DISPLAY_FONT_CATALOG: Readonly<Record<DisplayFontId, DisplayFontMeta>> = {
  'instrument-serif': {
    id: 'instrument-serif',
    familyName: 'Instrument Serif',
    label: 'Instrument Serif (编辑衬线展示体)',
    fallbackStack: 'Georgia, "Noto Serif SC", "Songti SC", serif',
    file: 'instrument-serif-latin.woff2',
    weight: '400',
    unicodeRange: LATIN_UNICODE_RANGE,
    bestForVoices: ['editorial-serif-display'],
  },
  'space-grotesk': {
    id: 'space-grotesk',
    familyName: 'Space Grotesk',
    label: 'Space Grotesk (几何工作室展示体)',
    fallbackStack: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif',
    file: 'space-grotesk-latin.woff2',
    weight: '400 600',
    unicodeRange: LATIN_UNICODE_RANGE,
    bestForVoices: ['geometric-precision-sans', 'expressive-studio-contrast'],
  },
  syne: {
    id: 'syne',
    familyName: 'Syne',
    label: 'Syne (先锋海报展示体)',
    fallbackStack: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif',
    file: 'syne-latin.woff2',
    weight: '600 800',
    unicodeRange: LATIN_UNICODE_RANGE,
    bestForVoices: ['expressive-studio-contrast'],
  },
  'jetbrains-mono': {
    id: 'jetbrains-mono',
    familyName: 'JetBrains Mono',
    label: 'JetBrains Mono (精密仪器等宽体)',
    fallbackStack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    file: 'jetbrains-mono-latin.woff2',
    weight: '400 600',
    unicodeRange: LATIN_UNICODE_RANGE,
    bestForVoices: ['tabular-instrument-mono'],
  },
  system: {
    id: 'system',
    familyName: 'System Default',
    label: '系统原生字体栈',
    fallbackStack: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif',
    file: null,
    weight: '400 700',
    unicodeRange: LATIN_UNICODE_RANGE,
    bestForVoices: ['geometric-precision-sans'],
  },
};

export function isDisplayFontId(value: string | null | undefined): value is DisplayFontId {
  return Boolean(value && value in DISPLAY_FONT_CATALOG);
}

export function selectDisplayFontForVoice(
  voice: TypographyVoiceId,
  creativity: number,
  isMobile: boolean
): DisplayFontId {
  const c = Number.isFinite(Number(creativity)) ? Math.max(0, Math.min(100, Math.round(Number(creativity)))) : 50;
  if (isMobile || c <= 25) {
    return voice === 'tabular-instrument-mono' ? 'jetbrains-mono' : 'system';
  }
  switch (voice) {
    case 'editorial-serif-display':
      return 'instrument-serif';
    case 'expressive-studio-contrast':
      return c >= 66 ? 'syne' : 'space-grotesk';
    case 'tabular-instrument-mono':
      return 'jetbrains-mono';
    case 'geometric-precision-sans':
    default:
      return c >= 55 ? 'space-grotesk' : 'system';
  }
}

function resolveFontsDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'assets/fonts'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../assets/fonts'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../../assets/fonts'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0]!;
}

const fontBase64Cache = new Map<DisplayFontId, string | null>();

export function clearDisplayFontCache(): void {
  fontBase64Cache.clear();
}

export function buildEmbeddedDisplayFontCss(fontId: DisplayFontId): string {
  const meta = DISPLAY_FONT_CATALOG[fontId];
  if (!meta || !meta.file || fontId === 'system') return '';

  let b64 = fontBase64Cache.get(fontId);
  if (b64 === undefined) {
    try {
      const fontAbs = path.join(resolveFontsDir(), meta.file);
      if (fs.existsSync(fontAbs)) {
        const buf = fs.readFileSync(fontAbs);
        b64 = buf.length >= 16 && buf.subarray(0, 4).toString('ascii') === 'wOF2'
          ? buf.toString('base64')
          : null;
      } else {
        b64 = null;
      }
    } catch {
      b64 = null;
    }
    fontBase64Cache.set(fontId, b64);
  }
  if (!b64) return '';

  return [
    `@font-face {`,
    `  font-family: "${meta.familyName}";`,
    `  font-style: normal;`,
    `  font-weight: ${meta.weight};`,
    `  font-display: swap;`,
    `  src: url(data:font/woff2;base64,${b64}) format("woff2");`,
    `  unicode-range: ${meta.unicodeRange};`,
    `}`,
    `:root { --ff-font-display: "${meta.familyName}", ${meta.fallbackStack}; }`,
  ].join('\n');
}

export function detectRequestedDisplayFont(html: string, tokensCss?: string | null): DisplayFontId | null {
  const attrMatch = html.match(/\bdata-ff-display-font=["'](instrument-serif|space-grotesk|syne|jetbrains-mono)["']/i)?.[1]?.toLowerCase();
  if (attrMatch && isDisplayFontId(attrMatch)) return attrMatch;

  const combined = `${html}\n${tokensCss ?? ''}`;
  if (/\bInstrument Serif\b/i.test(combined)) return 'instrument-serif';
  if (/\bSyne\b/i.test(combined)) return 'syne';
  if (/\bSpace Grotesk\b/i.test(combined)) return 'space-grotesk';
  if (/\bJetBrains Mono\b/i.test(combined)) return 'jetbrains-mono';
  return null;
}
