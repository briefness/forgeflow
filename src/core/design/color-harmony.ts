/**
 * OKLCH Perceptual Color Harmony & Rendered Pixel Saturation Audit Engine.
 * Preserves 360° creative hue freedom while eliminating muddy neutrals, unreadable
 * button/muted contrast, and unintended full-screen neon saturation dumps.
 */
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { computeContrastRatio, hueDistanceDeg, parseHexRgb } from './aesthetic-director.js';

export interface OklchColor { l: number; c: number; h: number; }

export interface ColorHarmonyTokens {
  bg?: string | null;
  surface?: string | null;
  text?: string | null;
  textMuted?: string | null;
  primary?: string | null;
  onPrimary?: string | null;
  accent?: string | null;
}

export interface RenderedColorAuditResult {
  passed: boolean;
  saturatedRatio: number;
  maxAllowedRatio: number;
  sampledPixels: number;
  violation: string | null;
}

export const clampCreativity = (v?: number | null): number =>
  v !== undefined && v !== null && Number.isFinite(Number(v))
    ? Math.max(0, Math.min(100, Math.round(Number(v))))
    : 50;

export function creativityTierOf(creativity?: number | null): 'precision' | 'balanced' | 'avant-garde' {
  const c = clampCreativity(creativity);
  return c <= 30 ? 'precision' : c <= 65 ? 'balanced' : 'avant-garde';
}

export function maxSaturatedPixelRatioForCreativity(creativity?: number | null): number {
  const c = clampCreativity(creativity);
  if (c <= 30) return 0.15;
  if (c <= 65) return 0.25;
  return Number((0.28 + ((c - 66) / 34) * 0.14).toFixed(2));
}

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * (Math.max(0, c) ** (1 / 2.4)) - 0.055);
const toByteHex = (c: number) => Math.max(0, Math.min(255, Math.round(linearToSrgb(c) * 255))).toString(16).padStart(2, '0');

export function hexToOklch(hex: string | null | undefined): OklchColor | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const r = srgbToLinear(rgb[0]), g = srgbToLinear(rgb[1]), b = srgbToLinear(rgb[2]);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.hypot(a, bb);
  let H = (Math.atan2(bb, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: Number(L.toFixed(4)), c: Number(C.toFixed(4)), h: C < 0.0005 ? 0 : Number(H.toFixed(1)) };
}

export function oklchToHex(l: number, c: number, h: number): string {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const bb = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * bb;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * bb;
  const s_ = l - 0.0894841775 * a - 1.291485548 * bb;
  const l3 = l_ * l_ * l_, m3 = m_ * m_ * m_, s3 = s_ * s_ * s_;
  const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const b = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
  return `#${toByteHex(r)}${toByteHex(g)}${toByteHex(b)}`;
}

export function evaluateTokenColorHarmony(
  tokens: ColorHarmonyTokens,
  opts?: { creativity?: number; allowColorfulBg?: boolean }
): string[] {
  const violations: string[] = [];
  const bg = tokens.bg?.trim() || null;
  const surface = tokens.surface?.trim() || bg;
  const text = tokens.text?.trim() || null;
  const muted = tokens.textMuted?.trim() || null;
  const primary = tokens.primary?.trim() || null;
  const onPrimary = tokens.onPrimary?.trim() || null;

  if (bg && text) {
    const ratio = computeContrastRatio(bg, text);
    if (ratio !== null && ratio < 4.5) {
      violations.push(`[WCAG_LOW_CONTRAST] 背景色 ${bg} 与正文色 ${text} 对比度仅为 ${ratio}:1（低于 WCAG AA 4.5:1 标准）`);
    }
  }
  if (primary && onPrimary) {
    const btnRatio = computeContrastRatio(primary, onPrimary);
    if (btnRatio !== null && btnRatio < 4.5) {
      violations.push(`[COLOR_CONTRAST_BUTTON] 主色按钮背景 ${primary} 与文字 ${onPrimary} 对比度仅为 ${btnRatio}:1（低于 4.5:1，请自动切换纯白或深炭文字色）`);
    }
  }
  if (surface && muted) {
    const mutedRatio = computeContrastRatio(surface, muted);
    if (mutedRatio !== null && mutedRatio < 3.0) {
      violations.push(`[COLOR_CONTRAST_MUTED] 表面色 ${surface} 与辅助文字 ${muted} 对比度仅为 ${mutedRatio}:1（低于 3.0:1 可读底线）`);
    }
  }

  if (!opts?.allowColorfulBg) {
    const bgRgb = parseHexRgb(bg);
    const explicitSurfaceRgb = tokens.surface ? parseHexRgb(tokens.surface.trim()) : null;
    if (bgRgb && bgRgb[0] === 0 && bgRgb[1] === 0 && bgRgb[2] === 0) {
      violations.push('[COLOR_DEAD_BLACK_CANVAS] 禁止使用纯黑 #000000 作为画布底色，请改用带微色温的深炭/曜石色 (OKLCH C=0.004~0.015)');
    } else if (
      bgRgb && bgRgb[0] === 1 && bgRgb[1] === 1 && bgRgb[2] === 1 &&
      explicitSurfaceRgb && explicitSurfaceRgb[0] === 1 && explicitSurfaceRgb[1] === 1 && explicitSurfaceRgb[2] === 1
    ) {
      violations.push('[COLOR_FLAT_PURE_WHITE] 背景与卡片同为纯白 #ffffff，缺少微色温中性色阶与层次感，请将背景微调为 C=0.004~0.012 的暖纸/冷瓷底色');
    }
    const tier = creativityTierOf(opts?.creativity);
    const maxDarkC = tier === 'avant-garde' ? 0.048 : 0.036;
    const maxLightC = tier === 'avant-garde' ? 0.038 : 0.028;
    for (const [label, hex] of [['bg', bg], ['surface', surface]] as const) {
      const ok = hexToOklch(hex);
      if (!ok) continue;
      if (ok.l < 0.35 && ok.c > maxDarkC) {
        violations.push(`[COLOR_MUDDY_NEUTRAL] 深色中性画布 --ff-color-${label} (${hex}) OKLCH 色度偏高 (C=${ok.c} > ${maxDarkC})，易呈现发脏色偏；请收紧至 0.004–0.020 的洁净曜石/石墨色温区间`);
        break;
      }
      if (ok.l > 0.80 && ok.c > maxLightC) {
        violations.push(`[COLOR_MUDDY_NEUTRAL] 浅色中性画布 --ff-color-${label} (${hex}) OKLCH 色度偏高 (C=${ok.c} > ${maxLightC})，易显廉价偏色；请收紧至 0.004–0.018 的高级暖纸/冷瓷白区间`);
        break;
      }
    }
  }

  return violations;
}

export function deriveCreativityPaletteDirective(creativity?: number | null, polarity: 'dark' | 'light' = 'dark'): string {
  const c = clampCreativity(creativity);
  const tier = creativityTierOf(c);
  const maxSatPct = Math.round(maxSaturatedPixelRatioForCreativity(c) * 100);
  if (tier === 'precision') {
    return `Creativity=${c}/100 (Precision): narrow hues, clean ${polarity} neutrals (C<=0.012), vivid<=${maxSatPct}%.`;
  }
  if (tier === 'avant-garde') {
    return `Creativity=${c}/100 (Avant-Garde): bold 360° harmonies, clean neutrals (dark C<=0.035/light C<=0.025), 3-pair contrast locked, vivid<=${maxSatPct}%.`;
  }
  return `Creativity=${c}/100 (Balanced): original 90-8-2 palette, clean neutrals (C<=0.018), 3-pair contrast locked, vivid<=${maxSatPct}%.`;
}

export function auditRenderedPixelColorHarmony(
  pngPath: string,
  opts?: { creativity?: number | null; hasReferenceImages?: boolean; allowVibrant?: boolean }
): RenderedColorAuditResult {
  const maxAllowedRatio = maxSaturatedPixelRatioForCreativity(opts?.creativity);
  if (!fs.existsSync(pngPath) || opts?.hasReferenceImages || opts?.allowVibrant) {
    return { passed: true, saturatedRatio: 0, maxAllowedRatio, sampledPixels: 0, violation: null };
  }
  let png: PNG;
  try {
    png = PNG.sync.read(fs.readFileSync(pngPath));
  } catch {
    return { passed: true, saturatedRatio: 0, maxAllowedRatio, sampledPixels: 0, violation: null };
  }
  const total = png.width * png.height;
  if (total === 0) return { passed: true, saturatedRatio: 0, maxAllowedRatio, sampledPixels: 0, violation: null };
  const stride = Math.max(1, Math.floor(Math.sqrt(total / 16_000)));
  let sampled = 0;
  let saturated = 0;
  for (let y = 0; y < png.height; y += stride) {
    for (let x = 0; x < png.width; x += stride) {
      const idx = (y * png.width + x) * 4;
      const a = png.data[idx + 3] ?? 255;
      if (a < 180) continue;
      const r = (png.data[idx] ?? 0) / 255;
      const g = (png.data[idx + 1] ?? 0) / 255;
      const b = (png.data[idx + 2] ?? 0) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      sampled++;
      if (sat >= 0.65 && max >= 0.30) saturated++;
    }
  }
  const ratio = sampled > 0 ? Number((saturated / sampled).toFixed(3)) : 0;
  const passed = ratio <= maxAllowedRatio;
  const cVal = clampCreativity(opts?.creativity);
  const violation = passed
    ? null
    : `[COLOR_OVER_SATURATED_SCREEN] 实测渲染截图中高饱和彩色像素占比达 ${(ratio * 100).toFixed(1)}%（当前创意度 ${cVal} 上限为 ${Math.round(maxAllowedRatio * 100)}%），画面偏艳杂乱；请收紧大面积背景与卡片回中性表面色，仅将高饱和强调色留给主按钮与关键焦点`;
  return { passed, saturatedRatio: ratio, maxAllowedRatio, sampledPixels: sampled, violation };
}

export interface RenderedPngVisualStats {
  dominantBucketRatio: number;
  lumaStdDev: number;
  sampledPixels: number;
}

export function inspectRenderedPngVisualStats(pngPath: string): RenderedPngVisualStats | null {
  if (!fs.existsSync(pngPath)) return null;
  let png: PNG;
  try {
    png = PNG.sync.read(fs.readFileSync(pngPath));
  } catch {
    return null;
  }
  const total = png.width * png.height;
  if (total === 0) return null;
  const stride = Math.max(1, Math.floor(Math.sqrt(total / 12_000)));
  const buckets = new Map<number, number>();
  let sampled = 0;
  let lumaSum = 0;
  let lumaSqSum = 0;
  for (let y = 0; y < png.height; y += stride) {
    for (let x = 0; x < png.width; x += stride) {
      const idx = (y * png.width + x) * 4;
      const a = png.data[idx + 3] ?? 255;
      if (a < 180) continue;
      const r = png.data[idx] ?? 0;
      const g = png.data[idx + 1] ?? 0;
      const b = png.data[idx + 2] ?? 0;
      const bucketKey = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      buckets.set(bucketKey, (buckets.get(bucketKey) ?? 0) + 1);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumaSum += luma;
      lumaSqSum += luma * luma;
      sampled++;
    }
  }
  if (sampled === 0) return { dominantBucketRatio: 1, lumaStdDev: 0, sampledPixels: 0 };
  let maxBucket = 0;
  for (const count of buckets.values()) {
    if (count > maxBucket) maxBucket = count;
  }
  const mean = lumaSum / sampled;
  const variance = Math.max(0, lumaSqSum / sampled - mean * mean);
  return {
    dominantBucketRatio: Number((maxBucket / sampled).toFixed(4)),
    lumaStdDev: Number(Math.sqrt(variance).toFixed(2)),
    sampledPixels: sampled,
  };
}

const HEX_LITERAL_RE = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const GRADIENT_EXPR_RE = /(?:linear|radial|conic)-gradient\(([^;{}]{1,420})\)/gi;

function normalizeShortHex(hex: string): string {
  const c = hex.toLowerCase().replace(/^#/, '');
  return c.length === 3 ? `#${c[0]}${c[0]}${c[1]}${c[1]}${c[2]}${c[2]}` : `#${c}`;
}

export function auditCssColorDiscipline(combinedCss: string): string[] {
  const violations: string[] = [];
  if (!combinedCss) return violations;

  // 1. Cheap multi-hue gradient (ΔH > 28° between vivid chromatic stops)
  for (const gm of combinedCss.matchAll(GRADIENT_EXPR_RE)) {
    const args = gm[1] ?? '';
    const stops = [...new Set((args.match(HEX_LITERAL_RE) ?? []).map(normalizeShortHex))]
      .map((hex) => ({ hex, ok: hexToOklch(hex) }))
      .filter((s): s is { hex: string; ok: OklchColor } => Boolean(s.ok && s.ok.c >= 0.08));
    let foundBadPair: [string, string, number] | null = null;
    for (let i = 0; i < stops.length && !foundBadPair; i++) {
      for (let j = i + 1; j < stops.length; j++) {
        const dH = hueDistanceDeg(stops[i]!.ok.h, stops[j]!.ok.h);
        if (dH > 28) {
          foundBadPair = [stops[i]!.hex, stops[j]!.hex, Math.round(dH)];
          break;
        }
      }
    }
    if (foundBadPair) {
      violations.push(`[COLOR_CHEAP_MULTI_HUE_GRADIENT] 检测到跨色相多色渐变 (${foundBadPair[0]} → ${foundBadPair[1]}，ΔH=${foundBadPair[2]}° > 28°)，易显廉价霓虹感；请改为同色相明暗微渐变 (ΔH<=25°)`);
      break;
    }
  }

  // 2. Multi-accent chaos (>= 4 distinct high-chroma hue clusters excluding semantic tokens)
  const semanticStripped = combinedCss
    .split(/\r?\n/)
    .filter((line) => !/--[a-z0-9_-]*(?:success|warning|danger|error|info|green|red|amber|emerald|rose|ok|fail|bad|good)\b/i.test(line))
    .join('\n');
  const vividBuckets = new Set<number>();
  for (const rawHex of semanticStripped.match(HEX_LITERAL_RE) ?? []) {
    const ok = hexToOklch(rawHex);
    if (!ok || ok.c < 0.13 || ok.l < 0.25 || ok.l > 0.85) continue;
    vividBuckets.add(Math.floor(ok.h / 35));
  }
  if (vividBuckets.size >= 4) {
    violations.push(`[COLOR_MULTI_ACCENT_CHAOS] 检测到 ${vividBuckets.size} 组高饱和强调色相桶同时出现，违反「全站最多 1 个主强调色」纪律；请收敛至单主色 + 克制中性色阶`);
  }

  // 3. Token bypass (>= 10 distinct chromatic hardcoded hexes outside :root)
  const outsideRoot = combinedCss.replace(/:root\s*\{[^}]*\}/gi, '');
  const wildChromaticHexes = new Set<string>();
  for (const rawHex of outsideRoot.match(HEX_LITERAL_RE) ?? []) {
    const norm = normalizeShortHex(rawHex);
    const ok = hexToOklch(norm);
    if (ok && ok.c >= 0.08) wildChromaticHexes.add(norm);
  }
  if (wildChromaticHexes.size >= 10) {
    violations.push(`[COLOR_TOKEN_BYPASS] 在 :root 之外硬编码了 ${wildChromaticHexes.size} 个野生彩色色值，绕过了 --ff-color-* Design Token；请统一引用语义 CSS 变量`);
  }

  return violations;
}
