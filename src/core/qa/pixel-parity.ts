/**
 * Deterministic S2-to-S5 Structural & Pixel-Level Visual Parity Comparator
 * (`src/core/qa/pixel-parity.ts`).
 *
 * Extracted from `src/core/visual-qa.ts` so visual parity auditing stays modular,
 * zero-dependency, and independently unit-testable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DESIGN_PROTOTYPE_REL, loadDesignSpec } from '../design-system.js';
import { decodePngScanlines } from '../shadow-replay.js';
import type { VisualQaFinding } from '../visual-qa.js';

export function comparePrototypeToProductionPixels(
  protoPngPath: string,
  prodPngPath: string
): { diffPercent: number; fidelityPercent: number; comparedPixels: number } | null {
  const protoPng = decodePngScanlines(protoPngPath);
  const prodPng = decodePngScanlines(prodPngPath);
  if (!protoPng || !prodPng) return null;
  if (protoPng.width < 16 || protoPng.height < 16 || prodPng.width < 16 || prodPng.height < 16) {
    return null;
  }
  const protoBpp = Math.round(protoPng.raw.length / Math.max(1, protoPng.width * protoPng.height));
  const prodBpp = Math.round(prodPng.raw.length / Math.max(1, prodPng.width * prodPng.height));
  if (protoBpp < 3 || prodBpp < 3) return null;

  const sampleCols = Math.min(protoPng.width, prodPng.width, 320);
  const sampleRows = Math.min(protoPng.height, prodPng.height, 200);
  let compared = 0;
  let differed = 0;

  for (let sy = 0; sy < sampleRows; sy += 1) {
    const py1 = Math.min(protoPng.height - 1, Math.floor((sy * protoPng.height) / sampleRows));
    const py2 = Math.min(prodPng.height - 1, Math.floor((sy * prodPng.height) / sampleRows));
    for (let sx = 0; sx < sampleCols; sx += 1) {
      const px1 = Math.min(protoPng.width - 1, Math.floor((sx * protoPng.width) / sampleCols));
      const px2 = Math.min(prodPng.width - 1, Math.floor((sx * prodPng.width) / sampleCols));
      const idx1 = (py1 * protoPng.width + px1) * protoBpp;
      const idx2 = (py2 * prodPng.width + px2) * prodBpp;
      if (idx1 + 2 >= protoPng.raw.length || idx2 + 2 >= prodPng.raw.length) continue;
      compared += 1;
      const dr = Math.abs(protoPng.raw[idx1]! - prodPng.raw[idx2]!);
      const dg = Math.abs(protoPng.raw[idx1 + 1]! - prodPng.raw[idx2 + 1]!);
      const db = Math.abs(protoPng.raw[idx1 + 2]! - prodPng.raw[idx2 + 2]!);
      if (dr > 24 || dg > 24 || db > 24) {
        differed += 1;
      }
    }
  }

  if (compared === 0) return null;
  const diffPercent = Number(((differed / compared) * 100).toFixed(1));
  const fidelityPercent = Number(Math.max(0, 100 - diffPercent).toFixed(1));
  return { diffPercent, fidelityPercent, comparedPixels: compared };
}

export function auditPrototypeToProductionParity(
  workspacePath: string,
  options?: { forceCheck?: boolean }
): VisualQaFinding[] {
  const findings: VisualQaFinding[] = [];

  const motionCssAbs = path.join(workspacePath, 'public', 'motion-kit.css');
  if (fs.existsSync(motionCssAbs)) {
    const motionCss = fs.readFileSync(motionCssAbs, 'utf8');
    const hasUnscopedHiddenReveal =
      /(?:^|\n)\s*\[data-ff-reveal\]\s*\{[^}]*\bopacity\s*:\s*0(?:\s*;|\s*\})/i.test(motionCss) &&
      !motionCss.includes('html.ff-motion-ready [data-ff-reveal]:not(.is-revealed)');
    if (hasUnscopedHiddenReveal) {
      findings.push({
        screenshot: 'web-desktop-screenshot.png',
        severity: 'critical',
        category: 'missing_ui',
        title: 'public/motion-kit.css 被错误覆写导致 [data-ff-reveal] 首屏区块永久隐身 (opacity: 0)',
        detail:
          '检测到非作用域化的 `[data-ff-reveal] { opacity: 0 }`，会使首屏 KPI 栏或卡片区域完全不可见。请恢复内置 `public/motion-kit.css`（使用 `html.ff-motion-ready [data-ff-reveal]:not(.is-revealed)`）。',
      });
    }
  }

  const designSpec = loadDesignSpec(workspacePath);
  if (
    !options?.forceCheck &&
    (!designSpec ||
      designSpec.mode === 'preserve-existing' ||
      (designSpec.authoredBy !== 'ai-art-director' && designSpec.authoredBy !== 'user-edited'))
  ) {
    return findings;
  }

  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  const prodAbs = path.join(workspacePath, 'public', 'index.html');
  if (!fs.existsSync(protoAbs) || !fs.existsSync(prodAbs)) {
    return findings;
  }

  const protoHtml = fs.readFileSync(protoAbs, 'utf8');
  const prodHtml = fs.readFileSync(prodAbs, 'utf8');

  const firstNavLinks = (html: string): number => {
    const navMatch = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
    if (!navMatch) return 0;
    return (navMatch[1]!.match(/<a\b[^>]*>/gi) ?? []).length;
  };
  const protoNavCount = firstNavLinks(protoHtml);
  const prodNavCount = firstNavLinks(prodHtml);
  if (protoNavCount >= 4 && prodNavCount < Math.ceil(protoNavCount * 0.65)) {
    const lost = protoNavCount - prodNavCount;
    findings.push({
      screenshot: 'web-desktop-screenshot.png',
      severity: lost >= 3 ? 'critical' : 'warning',
      category: 'design_mismatch',
      title: `顶部导航栏与设计稿不一致（设计稿 ${protoNavCount} 项链接，成品仅保留 ${prodNavCount} 项）`,
      detail:
        'S4 成品擅自删减了已确认设计稿 `.pipeline/design-prototype.html` 的顶栏导航项，请直接沿用设计稿 `<nav>` 结构与链接文案。',
    });
  }

  const sectionCount = (html: string): number => (html.match(/<section\b[^>]*>/gi) ?? []).length;
  const protoSections = sectionCount(protoHtml);
  const prodSections = sectionCount(prodHtml);
  if (protoSections >= 4 && prodSections < protoSections - 1) {
    findings.push({
      screenshot: 'web-desktop-screenshot.png',
      severity: 'critical',
      category: 'design_mismatch',
      title: `页面模块数量与设计稿偏离（设计稿 ${protoSections} 个区块，成品仅 ${prodSections} 个）`,
      detail:
        '成品遗漏了设计稿 `.pipeline/design-prototype.html` 中已确认的核心 `<section>` 区块，请与设计稿保持 1:1 模块结构一致。',
    });
  }

  if (/<h1\b[^>]*>/i.test(protoHtml) && !/<h1\b[^>]*>/i.test(prodHtml)) {
    findings.push({
      screenshot: 'web-desktop-screenshot.png',
      severity: 'critical',
      category: 'design_mismatch',
      title: '成品缺失设计稿首屏主标题 (<h1>)',
      detail: '设计稿包含首屏 `<h1>` 主标题，但 `public/index.html` 缺失该元素。',
    });
  }

  const protoHas3dStage = /<canvas\b[^>]*\bdata-ff-(?:webgl|globe)\b/i.test(protoHtml);
  const prodHas3dStage = /<canvas\b[^>]*\bdata-ff-(?:webgl|globe)\b/i.test(prodHtml);
  if (protoHas3dStage && !prodHas3dStage) {
    findings.push({
      screenshot: 'web-desktop-screenshot.png',
      severity: 'critical',
      category: 'design_mismatch',
      title: '成品丢失了设计稿中的 3D WebGL / 地球舞台 (<canvas data-ff-webgl/globe>)',
      detail:
        'S2 设计稿包含声明式 3D 舞台，但 `public/index.html` 将其删改或移除了 `data-ff-webgl` / `data-ff-globe` 属性，请完整保留原 `<canvas>` 标签。',
    });
  } else if (protoHas3dStage && prodHas3dStage) {
    const protoPreset = protoHtml.match(/\bdata-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase() ?? null;
    const prodPreset = prodHtml.match(/\bdata-ff-webgl=["']([a-z0-9-]+)["']/i)?.[1]?.toLowerCase() ?? null;
    if (protoPreset && prodPreset && protoPreset !== prodPreset) {
      findings.push({
        screenshot: 'web-desktop-screenshot.png',
        severity: 'critical',
        category: 'design_mismatch',
        title: `3D WebGL 着色器预设漂移（设计稿为 "${protoPreset}"，成品被改成了 "${prodPreset}"）`,
        detail:
          'S4 成品必须 1:1 保持 S2 设计稿批准的 3D 动效预设，请恢复 `public/index.html` 中一致的 `data-ff-webgl` 属性。',
      });
    }
  }

  const protoPngAbs = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  const prodPngAbs = path.join(workspacePath, '.pipeline', 'web-desktop-screenshot.png');
  if (fs.existsSync(protoPngAbs) && fs.existsSync(prodPngAbs)) {
    const pixelDiff = comparePrototypeToProductionPixels(protoPngAbs, prodPngAbs);
    if (pixelDiff) {
      if (pixelDiff.diffPercent > 38) {
        findings.push({
          screenshot: 'web-desktop-screenshot.png',
          severity: 'critical',
          category: 'design_mismatch',
          title: `设计稿与成品首屏像素差异过大（差异 ${pixelDiff.diffPercent}% · 视觉还原度 ${pixelDiff.fidelityPercent}%）`,
          detail:
            'S5 成品首屏截图与已批准的 S2 设计稿截图存在大幅视觉偏离（疑似改写了 `public/styles.css` 配色/排版、丢失 3D 舞台或部分区块未渲染）。请严格保持与 `.pipeline/design-prototype.html` 1:1 视觉一致。',
        });
      } else if (pixelDiff.diffPercent > 22) {
        findings.push({
          screenshot: 'web-desktop-screenshot.png',
          severity: 'warning',
          category: 'design_mismatch',
          title: `设计稿与成品首屏存在中度视觉偏移（差异 ${pixelDiff.diffPercent}% · 还原度 ${pixelDiff.fidelityPercent}%）`,
          detail:
            '请核对 Hero 留白、主色调、字体层级与卡片边框是否与已确认设计稿完全一致。',
        });
      }
    }
  }

  return findings;
}
