import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import { isMobileLikeTerminal } from '../profiles/terminal-standards.js';
import { DISPLAY_FONT_CATALOG } from '../profiles/kits/display-fonts.js';
import { hueDistanceDeg } from './aesthetic-director.js';
import {
  auditRenderedPixelColorHarmony,
  evaluateTokenColorHarmony,
  inspectRenderedPngVisualStats,
  type RenderedColorAuditResult,
  type RenderedPngVisualStats,
} from './color-harmony.js';
import type { IdeationCandidate } from './ideation-sampler.js';
import { prepareSandboxedPrototypeHtml } from './prototype-sandbox.js';
import { inspectPrototypeStaticIntegrity } from './static-integrity.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../web-browser-verifier.js';

export const DESIGN_VARIANTS_DIR_REL = '.pipeline/design-variants';
export const DESIGN_VARIANTS_MANIFEST_REL = '.pipeline/design-variants/manifest.json';

export interface VariantDomMetrics {
  hasHorizontalOverflow: boolean;
  h1ToBodyRatio: number;
  interactiveCount: number;
  centerpieceAreaRatio: number;
  textClippingCount: number;
  visibleTextLen: number;
}

export interface VariantScoreBreakdown {
  mode: 'concept-board' | 'rendered-bespoke';
  browserVerified: boolean;
  colorAndContrast: number;
  layoutAndCraft: number;
  structuralNovelty: number;
  modeCapApplied: number | null;
  penalties: string[];
}

export interface DesignVariantEntry {
  id: string;
  label: string;
  title: string;
  typicalityProb: number;
  physicalMetaphor: string;
  polarity: 'dark' | 'light';
  primaryHex: string;
  bgHex: string;
  accentHex: string;
  displayFontId: IdeationCandidate['displayFontId'];
  heroComposition: IdeationCandidate['heroComposition'];
  signatureArtifactName: string;
  htmlFile: string;
  screenshotFile: string | null;
  harmonyScore: number;
  tasteScore: number;
  noveltyScore: number;
  compositeScore: number;
  scoreBreakdown?: VariantScoreBreakdown;
  source: 'llm-bespoke' | 'concept-fallback';
  selected: boolean;
  candidate: IdeationCandidate;
}

export function computeVariantTournamentScore(tasteScore: number, noveltyScore: number): number {
  const t = Math.max(0, Math.min(100, tasteScore));
  const n = Math.max(0, Math.min(100, noveltyScore));
  return Math.round(Math.min(t, n) * 0.6 + ((t + n) / 2) * 0.4);
}

const GENERIC_METAPHOR_RE = /^(?:modern|clean|simple|minimal)\s+(?:glass|card|ui|design)$/i;

function extractHtmlStructureTokens(html: string): Set<string> {
  const tokens = new Set<string>();
  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1]!.toLowerCase();
    if (tag === 'meta' || tag === 'title' || tag === 'head' || tag === 'html' || tag === 'style' || tag === 'script') continue;
    tokens.add(`t:${tag}`);
    const cls = m[2]?.match(/\bclass\s*=\s*["']([^"']+)["']/i)?.[1];
    if (cls) {
      for (const c of cls.split(/\s+/)) {
        if (c) tokens.add(`c:${c}`);
      }
    }
  }
  return tokens;
}

function jaccardDistance(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) {
    if (b.has(t)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? 1 - inter / union : 0;
}

export interface ScoreDesignVariantInput {
  candidate: IdeationCandidate;
  siblings: readonly IdeationCandidate[];
  html: string;
  siblingHtmls?: readonly string[];
  source: 'llm-bespoke' | 'concept-fallback';
  creativity: number;
  isMobile: boolean;
  formFactor?: TerminalFormFactor;
  browserVerified: boolean;
  pixelAudit?: RenderedColorAuditResult | null;
  pngStats?: RenderedPngVisualStats | null;
  domMetrics?: VariantDomMetrics | null;
}

export interface ScoreDesignVariantResult {
  harmonyScore: number;
  tasteScore: number;
  noveltyScore: number;
  compositeScore: number;
  scoreBreakdown: VariantScoreBreakdown;
}

export function scoreDesignVariant(input: ScoreDesignVariantInput): ScoreDesignVariantResult {
  const { candidate, siblings, html, siblingHtmls, source, creativity, isMobile, browserVerified, pixelAudit, pngStats, domMetrics } = input;
  const penalties: string[] = [];
  const dark = candidate.polarity === 'dark';

  // A. colorAndContrast (0–100)
  let colorAndContrast = 80;
  const colorIssues = evaluateTokenColorHarmony(
    {
      bg: candidate.bgHex,
      surface: dark ? '#161920' : '#ffffff',
      text: dark ? '#f4f5f7' : '#111318',
      textMuted: dark ? '#9ca3af' : '#525866',
      primary: candidate.primaryHex,
      onPrimary: dark ? '#0b0d11' : '#ffffff',
      accent: candidate.accentHex,
    },
    { creativity }
  );
  if (colorIssues.length > 0) {
    colorAndContrast -= colorIssues.length * 14;
    for (const issue of colorIssues) {
      penalties.push(issue.replace(/^\[[^\]]+\]\s*/, '').slice(0, 48));
    }
  }
  if (browserVerified && pixelAudit) {
    if (!pixelAudit.passed) {
      colorAndContrast -= 22;
      penalties.push('渲染像素过饱和');
    } else if (pixelAudit.saturatedRatio > pixelAudit.maxAllowedRatio * 0.7) {
      colorAndContrast -= 6;
      penalties.push('高饱和像素占比偏高');
    } else if (pixelAudit.saturatedRatio >= 0.015 && pixelAudit.saturatedRatio <= pixelAudit.maxAllowedRatio * 0.55) {
      colorAndContrast += 6;
    } else if (pixelAudit.saturatedRatio < 0.002) {
      colorAndContrast -= 4;
      penalties.push('画面缺少有效强调色焦点');
    }
  }
  if (browserVerified && pngStats && pngStats.sampledPixels > 0) {
    if (pngStats.dominantBucketRatio > 0.94 || pngStats.lumaStdDev < 8) {
      colorAndContrast -= 30;
      penalties.push('渲染画面近乎纯色/白屏');
    } else if (pngStats.lumaStdDev >= 22 && pngStats.dominantBucketRatio <= 0.82) {
      colorAndContrast += 6;
    }
  }
  if (!browserVerified) {
    colorAndContrast = Math.min(colorAndContrast, 70);
    penalties.push('未经过无头浏览器像素实测');
  }
  colorAndContrast = Math.max(15, Math.min(96, Math.round(colorAndContrast)));

  // B. layoutAndCraft (0–100)
  let layoutAndCraft = 76;
  const integrity = inspectPrototypeStaticIntegrity(html, null, { designCreativity: creativity, isMobile, formFactor: input.formFactor });
  if (integrity.hasFatalSyntaxOrTagError) {
    layoutAndCraft -= 35;
    penalties.push('HTML 存在致命语法/标签错误');
  }
  if (integrity.violations.length > 0) {
    layoutAndCraft -= Math.min(28, integrity.violations.length * 7);
    penalties.push(integrity.violations[0]!.replace(/^\[[^\]]+\]\s*/, '').slice(0, 48));
  }
  if (browserVerified && domMetrics) {
    if (domMetrics.hasHorizontalOverflow) {
      layoutAndCraft -= 18;
      penalties.push('存在横向溢出');
    }
    if (domMetrics.h1ToBodyRatio >= 1.7 && domMetrics.h1ToBodyRatio <= 4.5) {
      layoutAndCraft += 8;
    } else if (domMetrics.h1ToBodyRatio < 1.35) {
      layoutAndCraft -= 10;
      penalties.push('标题字号层级过平');
    }
    const minInteractive = source === 'llm-bespoke' ? 3 : 2;
    if (domMetrics.interactiveCount >= minInteractive) {
      layoutAndCraft += 4;
    } else if (domMetrics.interactiveCount === 0) {
      layoutAndCraft -= 12;
      penalties.push('缺少可见交互控件');
    }
    if (domMetrics.centerpieceAreaRatio >= 0.06 && domMetrics.centerpieceAreaRatio <= 0.65) {
      layoutAndCraft += 6;
    } else if (domMetrics.centerpieceAreaRatio < 0.02) {
      layoutAndCraft -= 12;
      penalties.push('首屏主视觉区域缺失或塌陷');
    }
    if (domMetrics.textClippingCount > 0) {
      layoutAndCraft -= Math.min(12, domMetrics.textClippingCount * 4);
      penalties.push('存在文本裁切溢出');
    }
    if (domMetrics.visibleTextLen < 30) {
      layoutAndCraft -= 20;
      penalties.push('首屏有效内容极少');
    }
  }
  if (!browserVerified) {
    layoutAndCraft = Math.min(layoutAndCraft, 68);
  }
  layoutAndCraft = Math.max(15, Math.min(96, Math.round(layoutAndCraft)));

  // C. tasteScore & honesty cap
  const rawTaste = Math.round(colorAndContrast * 0.45 + layoutAndCraft * 0.55);
  const tasteCap = source === 'concept-fallback' ? 76 : !browserVerified ? 70 : 94;
  const tasteScore = Math.max(15, Math.min(tasteCap, rawTaste));
  const harmonyScore = Math.max(15, Math.min(source === 'concept-fallback' ? 78 : 96, colorAndContrast));

  // D. Objective noveltyScore (anti-self-grading)
  let orthogonality = 0;
  const minHueDist = siblings.length > 0
    ? Math.min(...siblings.map((sib) => hueDistanceDeg(candidate.primaryHueDeg, sib.primaryHueDeg)))
    : 60;
  if (minHueDist >= 90) orthogonality += 12;
  else if (minHueDist >= 55) orthogonality += 8;
  else if (minHueDist >= 30) orthogonality += 4;

  const heroUnique = siblings.every((sib) => sib.heroComposition !== candidate.heroComposition);
  orthogonality += heroUnique ? 8 : 2;
  const fontUnique = siblings.every((sib) => sib.displayFontId !== candidate.displayFontId);
  orthogonality += fontUnique ? 6 : 1;
  const rendererUnique = siblings.every((sib) => sib.signatureArtifact.renderer !== candidate.signatureArtifact.renderer);
  orthogonality += rendererUnique ? 6 : 2;
  const polarityDiff = siblings.length === 0 || siblings.some((sib) => sib.polarity !== candidate.polarity);
  orthogonality += polarityDiff ? 4 : 1;

  let specificity = 0;
  const customConceptLen = (candidate.customSpatialConcept ?? '').trim().length;
  if (customConceptLen >= 16) specificity += 10;
  else if (customConceptLen >= 6) specificity += 4;
  if (candidate.declarative3dScene || candidate.signatureArtifact.renderer !== 'dom-interactive') specificity += 8;
  else specificity += 3;
  const metaphor = candidate.physicalMetaphor.trim();
  if (metaphor.length >= 12 && !GENERIC_METAPHOR_RE.test(metaphor)) specificity += 8;
  else specificity += 2;
  const interactionLen = candidate.signatureArtifact.interactionModel.trim().length;
  specificity += interactionLen >= 10 ? 8 : 2;

  const tailWeight = Math.round(Math.max(0, Math.min(1, 1 - candidate.typicalityProb)) * 16);

  let bespokeStructure = 0;
  if (source === 'llm-bespoke') {
    const validSiblingHtmls = (siblingHtmls ?? []).filter((h) => h && h.trim().length > 0);
    if (validSiblingHtmls.length > 0) {
      const myTokens = extractHtmlStructureTokens(html);
      const minDist = Math.min(...validSiblingHtmls.map((sh) => jaccardDistance(myTokens, extractHtmlStructureTokens(sh))));
      bespokeStructure = Math.round(6 + Math.max(0, Math.min(1, minDist)) * 8);
    } else {
      bespokeStructure = 10;
    }
  }

  const rawNovelty = orthogonality + specificity + tailWeight + bespokeStructure;
  const noveltyCap = source === 'concept-fallback' ? 74 : 94;
  const noveltyScore = Math.max(20, Math.min(noveltyCap, Math.round(rawNovelty)));

  let modeCapApplied: number | null = null;
  if (rawTaste > tasteCap) modeCapApplied = tasteCap;
  if (rawNovelty > noveltyCap) modeCapApplied = modeCapApplied !== null ? Math.min(modeCapApplied, noveltyCap) : noveltyCap;

  const compositeScore = computeVariantTournamentScore(tasteScore, noveltyScore);
  return {
    harmonyScore,
    tasteScore,
    noveltyScore,
    compositeScore,
    scoreBreakdown: {
      mode: source === 'concept-fallback' ? 'concept-board' : 'rendered-bespoke',
      browserVerified,
      colorAndContrast,
      layoutAndCraft,
      structuralNovelty: noveltyScore,
      modeCapApplied,
      penalties,
    },
  };
}

export function buildBespokeVariantPrompt(
  candidate: IdeationCandidate,
  projectName: string,
  requirement: string,
  formFactor: TerminalFormFactor,
  creativity: number
): string {
  const isMobile = isMobileLikeTerminal(formFactor);
  const sceneHint = candidate.signatureArtifact.renderer === 'webgl-3d'
    ? `Use <canvas data-ff-webgl="${candidate.signatureArtifact.webglPreset || 'orbital-sculpture'}" data-ff-mode="focal" data-ff-primary="${candidate.primaryHex}" data-ff-accent="${candidate.accentHex}"> (or declarative data-ff-scene JSON for custom 3D geometry/particles/lighting).`
    : `Craft a bespoke ${candidate.signatureArtifact.renderer} interactive centerpiece (${candidate.signatureArtifact.name}).`;
  return [
    `Generate ONE compact, self-contained, operable HTML concept prototype (~160–240 lines) for "${projectName}" (${formFactor}, creativity=${creativity}/100).`,
    `Requirement: ${requirement.slice(0, 320)}`,
    `Direction: "${candidate.title}" — ${candidate.physicalMetaphor}`,
    candidate.customSpatialConcept ? `Unbounded Spatial Concept: ${candidate.customSpatialConcept}` : `Composition: ${candidate.heroComposition} | Surface: ${candidate.surfaceArchetype}`,
    `Tokens (SINGLE unified polarity=${candidate.polarity}, ZERO inverted dark/light slab splits!): --ff-color-bg:${candidate.bgHex}; --ff-color-primary:${candidate.primaryHex}; --ff-color-accent:${candidate.accentHex}; displayFontId=${candidate.displayFontId}.`,
    `Centerpiece: ${sceneHint}`,
    isMobile ? 'Mobile 390px layout with fixed bottom TabBar.' : 'Desktop 1280px layout with crisp 4-tier optical depth (--ff-surface-1/2/elevated + 1px specular rim).',
    'Hard rules: zero external CDN links, zero innerHTML, zero onclick=, return ONLY raw <!doctype html>...</html>.',
  ].join('\n');
}

export interface DesignVariantsManifest {
  generatedAt: string;
  creativity: number;
  activeVariantId: string;
  variants: DesignVariantEntry[];
}

const VALID_VARIANT_ID_RE = /^v[1-9]\d?$/;

const escapeHtml = (s: string) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function isValidVariantId(value: string | null | undefined): value is string {
  return Boolean(value && VALID_VARIANT_ID_RE.test(value.trim()));
}

export function buildConceptVariantHtml(
  candidate: IdeationCandidate,
  projectName: string,
  requirement: string,
  formFactor: TerminalFormFactor
): string {
  const isMobile = isMobileLikeTerminal(formFactor);
  const dark = candidate.polarity === 'dark';
  const textHex = dark ? '#f4f5f7' : '#111318';
  const mutedHex = dark ? '#9ca3af' : '#525866';
  const surfaceHex = dark ? '#161920' : '#ffffff';
  const borderCss = dark ? 'rgba(255,255,255,0.12)' : 'rgba(17,19,24,0.12)';
  const fontMeta = DISPLAY_FONT_CATALOG[candidate.displayFontId];
  const fontAttr = candidate.displayFontId !== 'system' ? ` data-ff-display-font="${candidate.displayFontId}"` : '';
  const isAsymmetric = !isMobile && (candidate.heroComposition === 'editorial-asymmetric-spread' || candidate.heroComposition === 'swiss-indexed-grid');
  const isCentered = !isMobile && candidate.heroComposition === 'apple-centered-stage';
  const isWebgl = candidate.signatureArtifact.renderer === 'webgl-3d' && candidate.signatureArtifact.webglPreset;
  const fullBleedBg = isWebgl && !isMobile && /(?:大背景|全屏背景|背景.*3d|3d.*背景)/i.test(requirement);
  const backdropCanvas = fullBleedBg
    ? `<div class="ff-3d-ambient-bg" style="position:fixed;inset:0;z-index:0;pointer-events:none;opacity:0.78;"><canvas data-ff-webgl="${escapeHtml(candidate.signatureArtifact.webglPreset!)}" data-ff-mode="ambient" data-ff-intensity="0.88" data-ff-primary="${candidate.primaryHex}" data-ff-accent="${candidate.accentHex}" style="width:100%;height:100%;display:block;"></canvas></div>`
    : '';
  const stageVisual = isWebgl
    ? `<canvas data-ff-webgl="${escapeHtml(candidate.signatureArtifact.webglPreset!)}" data-ff-mode="focal" data-ff-material="${dark ? 'titanium' : 'ceramic'}" data-ff-primary="${candidate.primaryHex}" data-ff-accent="${candidate.accentHex}" style="width:100%;height:${isMobile ? '180px' : '280px'};display:block;border-radius:14px;"></canvas>`
    : candidate.signatureArtifact.renderer === 'dom-interactive'
      ? `<div style="display:grid;gap:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;font-family:ui-monospace,monospace;font-size:10px;color:${mutedHex};letter-spacing:0.1em;"><span>INTERACTIVE MODULE</span><span style="color:${candidate.primaryHex};">● READY</span></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div style="padding:14px;border-radius:12px;border:1px solid ${borderCss};background:${dark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)'};"><div style="font-size:10px;color:${mutedHex};">MODE</div><div style="font-size:20px;font-weight:700;margin-top:4px;color:${candidate.primaryHex};">LIVE</div></div>
            <div style="padding:14px;border-radius:12px;border:1px solid ${borderCss};background:${dark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)'};"><div style="font-size:10px;color:${mutedHex};">OUTPUT</div><div style="font-size:20px;font-weight:700;margin-top:4px;color:${candidate.accentHex};">01</div></div>
          </div>
          <div style="padding:12px 14px;border-radius:12px;border:1px dashed ${candidate.primaryHex};display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:600;"><span>${escapeHtml(candidate.signatureArtifact.name.slice(0, 24))}</span><span style="padding:3px 9px;border-radius:99px;background:${candidate.primaryHex};color:${dark ? '#0b0d11' : '#fff'};font-size:10px;">TRY</span></div>
        </div>`
      : candidate.signatureArtifact.renderer === '2d-canvas'
        ? `<svg viewBox="0 0 420 220" width="100%" height="${isMobile ? '180' : '220'}" aria-label="${escapeHtml(candidate.signatureArtifact.name)}">
            <rect x="8" y="8" width="404" height="204" rx="14" fill="none" stroke="${borderCss}" stroke-width="1"/>
            ${Array.from({ length: 14 }, (_, i) => { const h = 34 + ((i * 37 + candidate.primaryHueDeg) % 108); const x = 32 + i * 26; return `<rect x="${x}" y="${170 - h}" width="14" height="${h}" rx="4" fill="${i % 3 === 0 ? candidate.accentHex : candidate.primaryHex}" opacity="${0.35 + (i % 4) * 0.16}"/>`; }).join('')}
            <line x1="24" y1="172" x2="396" y2="172" stroke="${borderCss}" stroke-width="1"/>
            <text x="28" y="34" fill="${mutedHex}" font-size="10" font-family="ui-monospace, monospace">2D TELEMETRY · ${escapeHtml(candidate.signatureArtifact.name.slice(0, 24))}</text>
          </svg>`
        : `<svg viewBox="0 0 420 220" width="100%" height="${isMobile ? '180' : '220'}" aria-label="${escapeHtml(candidate.signatureArtifact.name)}">
            <rect x="8" y="8" width="404" height="204" rx="14" fill="none" stroke="${borderCss}" stroke-width="1"/>
            <circle cx="210" cy="112" r="72" fill="none" stroke="${candidate.primaryHex}" stroke-width="1.5" stroke-dasharray="5 5"/>
            <circle cx="210" cy="112" r="44" fill="none" stroke="${candidate.accentHex}" stroke-width="1.5"/>
            <line x1="112" y1="112" x2="308" y2="112" stroke="${borderCss}" stroke-width="1"/>
            <line x1="210" y1="24" x2="210" y2="200" stroke="${borderCss}" stroke-width="1"/>
            <polygon points="210,56 266,112 210,168 154,112" fill="none" stroke="${candidate.primaryHex}" stroke-width="2"/>
            <text x="28" y="34" fill="${mutedHex}" font-size="10" font-family="ui-monospace, monospace">BLUEPRINT SVG · ${escapeHtml(candidate.signatureArtifact.name.slice(0, 22))}</text>
          </svg>`;

  return `<!doctype html>
<html lang="zh-CN"${fontAttr} data-ff-terminal="${escapeHtml(formFactor)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(projectName)} — ${escapeHtml(candidate.title)}</title>
<style>
  :root {
    color-scheme: ${candidate.polarity};
    --ff-color-bg: ${candidate.bgHex};
    --ff-color-surface: ${surfaceHex};
    --ff-color-text: ${textHex};
    --ff-color-text-muted: ${mutedHex};
    --ff-color-primary: ${candidate.primaryHex};
    --ff-color-on-primary: ${dark ? '#0b0d11' : '#ffffff'};
    --ff-color-accent: ${candidate.accentHex};
    --ff-color-border: ${borderCss};
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100dvh;
    background: var(--ff-color-bg);
    color: var(--ff-color-text);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif;
    ${isMobile ? 'max-width:393px;margin:0 auto;padding:16px;' : 'padding:28px 48px;'}
  }
  .v-nav { display:flex; align-items:center; justify-content:space-between; padding-bottom:18px; border-bottom:1px solid var(--ff-color-border); font-size:12px; }
  .v-brand { font-weight:600; letter-spacing:0.04em; display:flex; align-items:center; gap:8px; }
  .v-dot { width:8px; height:8px; border-radius:99px; background:var(--ff-color-primary); }
  .v-pill { font-family:ui-monospace, monospace; font-size:11px; color:var(--ff-color-text-muted); border:1px solid var(--ff-color-border); padding:4px 10px; border-radius:99px; }
  .v-hero {
    margin-top: ${isMobile ? '22px' : '48px'};
    display: grid;
    gap: ${isMobile ? '18px' : '36px'};
    ${isAsymmetric ? 'grid-template-columns: 1.2fr 0.8fr; align-items: center;' : isCentered ? 'grid-template-columns: 1fr; text-align: center; max-width: 920px; margin-inline: auto;' : isMobile ? 'grid-template-columns: 1fr;' : 'grid-template-columns: 1fr 1fr; align-items: center;'}
  }
  .v-h1 {
    font-family: var(--ff-font-display, ${fontMeta.fallbackStack});
    font-size: ${isMobile ? '24px' : candidate.heroComposition === 'apple-centered-stage' ? 'clamp(2.4rem, 4.4vw, 3.6rem)' : 'clamp(2rem, 3.6vw, 3.1rem)'};
    line-height: 1.14;
    letter-spacing: -0.025em;
    margin: 10px 0 14px;
    font-weight: ${candidate.displayFontId === 'instrument-serif' ? '400' : '600'};
  }
  .v-sub { margin: 0; font-size: ${isMobile ? '13.5px' : '15px'}; line-height: 1.65; color: var(--ff-color-text-muted); ${isCentered ? 'max-width:600px;margin-inline:auto;' : ''} }
  .v-meta { margin-top: 22px; display: flex; flex-wrap: wrap; gap: 10px; ${isCentered ? 'justify-content:center;' : ''} }
  .v-btn { border:0; border-radius: 10px; padding: 10px 18px; font-size: 13px; font-weight: 600; background: var(--ff-color-primary); color: var(--ff-color-on-primary); cursor: pointer; }
  .v-btn-ghost { border:1px solid var(--ff-color-border); border-radius: 10px; padding: 10px 16px; font-size: 13px; background: transparent; color: var(--ff-color-text); cursor: pointer; }
  .v-stage { background: var(--ff-color-surface); border: 1px solid var(--ff-color-border); border-radius: ${candidate.surfaceArchetype === 'hairline-flat' ? '8px' : '18px'}; padding: 16px; }
  .v-foot { margin-top: 28px; padding-top: 14px; border-top: 1px solid var(--ff-color-border); display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px; font-size:11px; color:var(--ff-color-text-muted); font-family:ui-monospace, monospace; }
</style>
</head>
<body>
  ${backdropCanvas}
  <header class="v-nav" style="position:relative;z-index:1;">
    <span class="v-brand"><span class="v-dot"></span>${escapeHtml(projectName)}</span>
    <span class="v-pill">${escapeHtml(candidate.title)} · p=${candidate.typicalityProb.toFixed(2)}</span>
  </header>
  <main class="v-hero" style="position:relative;z-index:1;">
    <section>
      <div class="v-pill" style="display:inline-block;">${escapeHtml(fontMeta.familyName)} · ${escapeHtml(candidate.polarity.toUpperCase())}</div>
      <h1 class="v-h1">${escapeHtml(candidate.title)}</h1>
      <p class="v-sub">${escapeHtml(candidate.physicalMetaphor)} — ${escapeHtml(candidate.rationale)}</p>
      <div class="v-meta">
        <button type="button" class="v-btn">选定此概念精修</button>
        <button type="button" class="v-btn-ghost">${escapeHtml(candidate.signatureArtifact.name.slice(0, 16))}</button>
      </div>
    </section>
    <section class="v-stage">${stageVisual}</section>
  </main>
  <footer class="v-foot">
    <span>Metaphor: ${escapeHtml(candidate.heroComposition)} / ${escapeHtml(candidate.surfaceArchetype)}</span>
    <span>Palette: ${candidate.bgHex} · ${candidate.primaryHex} · ${candidate.accentHex}</span>
  </footer>
</body>
</html>`;
}

export function extractStandaloneHtmlDocument(raw: string): string | null {
  const noThink = String(raw ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!noThink) return null;
  const fenced = noThink.match(/```html\s*\r?\n([\s\S]*?)\r?\n```/i)?.[1]?.trim();
  const source = fenced ?? noThink;
  const docMatch = source.match(/(<!doctype\s+html[\s\S]*?<\/html\s*>)/i) ?? source.match(/(<html\b[\s\S]*?<\/html\s*>)/i);
  const candidate = (docMatch?.[1] ?? source.replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '')).trim();
  if (candidate.length < 400 || !/<html\b/i.test(candidate) || !/<\/html\s*>/i.test(candidate)) return null;
  return candidate;
}

export async function generateDesignConceptVariants(input: {
  workspacePath: string;
  projectName: string;
  requirement: string;
  formFactor: TerminalFormFactor;
  creativity: number;
  candidates: readonly IdeationCandidate[];
  skipBrowser?: boolean;
  autoSelectBest?: boolean;
  signal?: AbortSignal;
  perVariantTimeoutMs?: number;
  generateVariantHtml?: (candidate: IdeationCandidate, idx: number, signal?: AbortSignal) => Promise<string | null>;
}): Promise<DesignVariantsManifest> {
  const dirAbs = path.join(input.workspacePath, DESIGN_VARIANTS_DIR_REL);
  fs.mkdirSync(dirAbs, { recursive: true });
  const labels = ['A', 'B', 'C'];
  const entries: DesignVariantEntry[] = [];
  const isMobile = isMobileLikeTerminal(input.formFactor);
  const vp = isMobile ? { width: 390, height: 844 } : { width: 1280, height: 760 };
  const targetCandidates = input.candidates.slice(0, 3);
  const perVariantTimeoutMs = input.perVariantTimeoutMs ?? 75_000;

  // Bounded concurrency (2 at a time) + per-variant timeout so slow reasoning models never hang 7+ min
  const settledHtml: PromiseSettledResult<string | null>[] = new Array(targetCandidates.length);
  let cursor = 0;
  const runOne = async (): Promise<void> => {
    while (cursor < targetCandidates.length) {
      const idx = cursor++;
      const cand = targetCandidates[idx]!;
      if (!input.generateVariantHtml || input.signal?.aborted) {
        settledHtml[idx] = { status: 'fulfilled', value: null };
        continue;
      }
      const ctrl = new AbortController();
      const onParentAbort = () => ctrl.abort();
      input.signal?.addEventListener('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), perVariantTimeoutMs);
      try {
        const val = await Promise.race<string | null>([
          input.generateVariantHtml(cand, idx, ctrl.signal),
          new Promise<null>((resolve) => {
            ctrl.signal.addEventListener('abort', () => resolve(null), { once: true });
          }),
        ]);
        settledHtml[idx] = { status: 'fulfilled', value: val };
      } catch (reason) {
        settledHtml[idx] = { status: 'rejected', reason };
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onParentAbort);
      }
    }
  };
  await Promise.all([runOne(), runOne()]);

  const variantHtmls: string[] = new Array(targetCandidates.length).fill('');
  const variantSources: DesignVariantEntry['source'][] = new Array(targetCandidates.length).fill('concept-fallback');

  for (let i = 0; i < targetCandidates.length; i++) {
    const candidate = targetCandidates[i]!;
    const id = `v${i + 1}`;
    const htmlFile = `${id}.html`;
    let html: string | null = null;
    let source: DesignVariantEntry['source'] = 'concept-fallback';
    const res = settledHtml[i];
    if (res && res.status === 'fulfilled' && res.value) {
      const custom = extractStandaloneHtmlDocument(res.value);
      if (custom && !inspectPrototypeStaticIntegrity(custom, null, { designCreativity: input.creativity, isMobile, formFactor: input.formFactor }).hasFatalSyntaxOrTagError) {
        html = custom;
        source = 'llm-bespoke';
      }
    }
    if (!html) html = buildConceptVariantHtml(candidate, input.projectName, input.requirement, input.formFactor);
    variantHtmls[i] = html;
    variantSources[i] = source;
    fs.writeFileSync(path.join(dirAbs, htmlFile), html, 'utf8');
  }

  for (let i = 0; i < targetCandidates.length; i++) {
    const candidate = targetCandidates[i]!;
    const id = `v${i + 1}`;
    const htmlFile = `${id}.html`;
    const source = variantSources[i]!;
    const siblings = targetCandidates.filter((_, idx) => idx !== i);
    const siblingHtmls = variantHtmls.filter((_, idx) => idx !== i && variantSources[idx] === 'llm-bespoke');
    const scored = scoreDesignVariant({
      candidate,
      siblings,
      html: variantHtmls[i]!,
      siblingHtmls,
      source,
      creativity: input.creativity,
      isMobile,
      formFactor: input.formFactor,
      browserVerified: false,
    });
    entries.push({
      id,
      label: `方案 ${labels[i] ?? id.toUpperCase()}`,
      title: candidate.title,
      typicalityProb: candidate.typicalityProb,
      physicalMetaphor: candidate.physicalMetaphor,
      polarity: candidate.polarity,
      primaryHex: candidate.primaryHex,
      bgHex: candidate.bgHex,
      accentHex: candidate.accentHex,
      displayFontId: candidate.displayFontId,
      heroComposition: candidate.heroComposition,
      signatureArtifactName: candidate.signatureArtifact.name,
      htmlFile,
      screenshotFile: null,
      harmonyScore: scored.harmonyScore,
      tasteScore: scored.tasteScore,
      noveltyScore: scored.noveltyScore,
      compositeScore: scored.compositeScore,
      scoreBreakdown: scored.scoreBreakdown,
      source,
      selected: i === 0,
      candidate,
    });
  }

  const browser = input.skipBrowser || process.env.FORGEFLOW_VISUAL_QA === 'false' ? null : detectBrowserToolchain();
  if (browser?.available && browser.executablePath && entries.length) {
    let activeHtml = '';
    const server = http.createServer((_req, res) => {
      const buf = Buffer.from(activeHtml, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; img-src 'self' data:",
        'content-length': String(buf.length),
      });
      res.end(buf);
    });
    try {
      await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res()); });
      const addr = server.address();
      if (addr && typeof addr !== 'string') {
        await withPlaywrightPage({ executablePath: browser.executablePath, viewport: vp, deviceScaleFactor: 1, isMobile }, async (page) => {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]!;
            const raw = variantHtmls[i] ?? fs.readFileSync(path.join(dirAbs, entry.htmlFile), 'utf8');
            activeHtml = prepareSandboxedPrototypeHtml(input.workspacePath, raw, { includeStorageShim: true, designCreativity: input.creativity });
            const pngFile = `${entry.id}.png`;
            const pngAbs = path.join(dirAbs, pngFile);
            await page.goto(`http://127.0.0.1:${addr.port}/`, { waitUntil: 'load', timeout: 8_000 });
            await page.waitForTimeout(160);
            let domMetrics: VariantDomMetrics | null = null;
            try {
              domMetrics = (await page.evaluate(`(() => {
                const doc = document.documentElement;
                const vw = window.innerWidth || 1;
                const vh = window.innerHeight || 1;
                const hasHorizontalOverflow = doc.scrollWidth > vw + 2;
                const bodySize = parseFloat(getComputedStyle(document.body).fontSize) || 14;
                const h1 = document.querySelector('h1');
                const h1Size = h1 ? parseFloat(getComputedStyle(h1).fontSize) || bodySize : bodySize;
                const h1ToBodyRatio = bodySize > 0 ? Number((h1Size / bodySize).toFixed(2)) : 1;
                const interactiveCount = document.querySelectorAll('button, a[href], input, select, textarea, [role="button"]').length;
                const stage = document.querySelector('canvas, svg, .v-stage');
                const stageRect = stage ? stage.getBoundingClientRect() : null;
                const centerpieceAreaRatio = stageRect ? Number(Math.max(0, (stageRect.width * stageRect.height) / (vw * vh)).toFixed(3)) : 0;
                let textClippingCount = 0;
                for (const el of document.querySelectorAll('h1, h2, h3, p, button, span, a')) {
                  const st = getComputedStyle(el);
                  if ((st.overflowX === 'hidden' || st.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 4 && el.clientWidth > 0) {
                    textClippingCount++;
                  }
                }
                const visibleTextLen = (document.body.innerText || '').trim().length;
                return { hasHorizontalOverflow, h1ToBodyRatio, interactiveCount, centerpieceAreaRatio, textClippingCount, visibleTextLen };
              })()`)) as VariantDomMetrics;
            } catch { /* non-fatal dom metric capture */ }
            await page.screenshot({ path: pngAbs });
            if (fs.existsSync(pngAbs) && fs.statSync(pngAbs).size > 200) {
              entry.screenshotFile = pngFile;
              const pixelAudit = auditRenderedPixelColorHarmony(pngAbs, { creativity: input.creativity });
              const pngStats = inspectRenderedPngVisualStats(pngAbs);
              const siblings = targetCandidates.filter((_, idx) => idx !== i);
              const siblingHtmls = variantHtmls.filter((_, idx) => idx !== i && variantSources[idx] === 'llm-bespoke');
              const rescored = scoreDesignVariant({
                candidate: entry.candidate,
                siblings,
                html: raw,
                siblingHtmls,
                source: entry.source,
                creativity: input.creativity,
                isMobile,
                formFactor: input.formFactor,
                browserVerified: true,
                pixelAudit,
                pngStats,
                domMetrics,
              });
              entry.harmonyScore = rescored.harmonyScore;
              entry.tasteScore = rescored.tasteScore;
              entry.noveltyScore = rescored.noveltyScore;
              entry.compositeScore = rescored.compositeScore;
              entry.scoreBreakdown = rescored.scoreBreakdown;
            }
          }
        });
      }
    } catch { /* non-fatal thumbnail render */ }
    finally { server.close(); }
  }

  let activeIdx = 0;
  if (input.autoSelectBest && entries.length > 1) {
    for (let i = 1; i < entries.length; i++) {
      if (entries[i]!.compositeScore > entries[activeIdx]!.compositeScore) activeIdx = i;
    }
  }
  for (let i = 0; i < entries.length; i++) entries[i]!.selected = i === activeIdx;

  const manifest: DesignVariantsManifest = {
    generatedAt: new Date().toISOString(),
    creativity: input.creativity,
    activeVariantId: entries[activeIdx]?.id ?? 'v1',
    variants: entries,
  };
  fs.writeFileSync(path.join(input.workspacePath, DESIGN_VARIANTS_MANIFEST_REL), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

export function loadDesignVariantsManifest(workspacePath: string): DesignVariantsManifest | null {
  try {
    const abs = path.join(workspacePath, DESIGN_VARIANTS_MANIFEST_REL);
    if (!fs.existsSync(abs)) return null;
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as DesignVariantsManifest;
  } catch { return null; }
}

export function selectDesignVariant(workspacePath: string, variantId: string): DesignVariantEntry | null {
  if (!isValidVariantId(variantId)) return null;
  const manifest = loadDesignVariantsManifest(workspacePath);
  if (!manifest) return null;
  const hit = manifest.variants.find((v) => v.id === variantId);
  if (!hit) return null;
  manifest.activeVariantId = hit.id;
  for (const v of manifest.variants) v.selected = v.id === hit.id;
  fs.writeFileSync(path.join(workspacePath, DESIGN_VARIANTS_MANIFEST_REL), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return hit;
}

export function readDesignVariantArtifact(workspacePath: string, variantId: string, kind: 'html' | 'png'): Buffer | null {
  if (!isValidVariantId(variantId)) return null;
  const abs = path.join(workspacePath, DESIGN_VARIANTS_DIR_REL, `${variantId}.${kind}`);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs);
}
