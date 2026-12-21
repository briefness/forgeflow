/**
 * Built-in Zero-Dependency 120fps Motion, Editorial CSS, WebGL 3D & Codrops Kit Facade.
 * Modularized under `src/core/profiles/kits/` and `src/core/design/editorial-recipes.ts`.
 */
import { buildEditorialRecipeCss } from '../design/editorial-recipes.js';
import { buildGlobe3dJs } from './kits/globe-3d-template.js';
import { buildCodropsMotionCss, buildCodropsMotionJs } from './kits/motion-kit-codrops.js';
import { buildMotionKitCss as buildBaseCss } from './kits/motion-kit-css.js';
import { buildMotionKitJs as buildBaseJs } from './kits/motion-kit-runtime.js';
import { buildWebglStageJs } from './kits/webgl-stage-template.js';

export { buildGlobe3dJs, buildWebglStageJs };
export const buildMotionKitCss = (): string => `${buildBaseCss()}\n${buildEditorialRecipeCss()}\n${buildCodropsMotionCss()}`;
export const buildMotionKitJs = (): string => `${buildBaseJs()}\n${buildCodropsMotionJs()}`;

const stripEsm = (src: string) =>
  src
    .replace(/^\s*import\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?function\b|const\b)/gm, '');

/** CSP-safe self-contained IIFE bundle for standalone S2 `.pipeline/design-prototype.html`. */
export function buildInlineMotionKitBundleJs(): string {
  const body = [stripEsm(buildBaseJs()), stripEsm(buildCodropsMotionJs()), stripEsm(buildGlobe3dJs()), stripEsm(buildWebglStageJs())].join('\n');
  return `(function () {
  'use strict';
${body}
  window.ForgeFlowMotion = {
    SPRING_PRESETS, prefersReducedMotion, isLowPowerDevice, schedulePostPaint, withViewTransition,
    animateSpring, animateFlipLayout, mountSpotlightCards, mountMagneticControls, mountNumberTickers,
    mountStaggerReveals, mountKineticText, mountScrollStory, mountEditorialChoreography, mountSpatialDepthPrimitives,
    mountSlidingTabs, mountScrollEffects, mountDeclarativeStages, mountLineMaskReveals, mountHoverPreview,
    mountCardStack, mountChapterStage, mountStateSvgMachines, mountCodropsPrimitives,
    pulseStage, mountInteractiveGlobe, mountWebglStage, initMotionKit,
  };
  function bootForgeFlowMotion() {
    try { initMotionKit(document); mountCodropsPrimitives(document); } catch (_err) { /* fail-safe */ }
  }
  try { mountDeclarativeStages(document); } catch (_err) { /* ignore pre-DOM edge cases */ }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootForgeFlowMotion, { once: true });
  else bootForgeFlowMotion();
})();`;
}
