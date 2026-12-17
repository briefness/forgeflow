/**
 * Built-in Zero-Dependency 120fps Compositor-Only Motion, WebGL 3D & Interactive Kit Facade
 * (`src/core/profiles/motion-kit-template.ts`).
 *
 * Modularized under `src/core/profiles/kits/` so CSS, JS runtime, 3D Globe, and WebGL Shaders
 * each live in their own focused, maintainable module while preserving 100% backwards-compatible exports.
 */
import { buildGlobe3dJs } from './kits/globe-3d-template.js';
import { buildMotionKitCss } from './kits/motion-kit-css.js';
import { buildMotionKitJs } from './kits/motion-kit-runtime.js';
import { buildWebglStageJs } from './kits/webgl-stage-template.js';

export { buildGlobe3dJs, buildMotionKitCss, buildMotionKitJs, buildWebglStageJs };

/**
 * Produces a self-contained, CSP `script-src 'unsafe-inline'`-compatible IIFE bundle of
 * `motion-kit.js` + `globe-3d.js` + `webgl-stage.js` so standalone S2 `.pipeline/design-prototype.html`
 * previews run the exact same 120fps GPU Motion & WebGL 3D engine as S4 production apps.
 */
export function buildInlineMotionKitBundleJs(): string {
  const stripEsm = (src: string) =>
    src
      .replace(/^\s*import\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
      .replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '')
      .replace(/^\s*export\s+(?=(?:async\s+)?function\b|const\b)/gm, '');

  const body = [
    stripEsm(buildMotionKitJs()),
    stripEsm(buildGlobe3dJs()),
    stripEsm(buildWebglStageJs()),
  ].join('\n');

  return `(function () {
  'use strict';
${body}
  window.ForgeFlowMotion = {
    SPRING_PRESETS,
    prefersReducedMotion,
    isLowPowerDevice,
    schedulePostPaint,
    withViewTransition,
    animateSpring,
    animateFlipLayout,
    mountSpotlightCards,
    mountMagneticControls,
    mountNumberTickers,
    mountStaggerReveals,
    mountKineticText,
    mountScrollStory,
    mountEditorialChoreography,
    mountSpatialDepthPrimitives,
    mountSlidingTabs,
    mountScrollEffects,
    mountDeclarativeStages,
    pulseStage,
    mountInteractiveGlobe,
    mountWebglStage,
    initMotionKit,
  };
  function bootForgeFlowMotion() {
    try {
      initMotionKit(document);
    } catch (_err) {
      // Fail-safe: prototype stays usable even if a custom canvas throws
    }
  }
  // Claim any already-parsed declarative <canvas data-ff-webgl|data-ff-globe> synchronously so
  // subsequent inline scripts cannot race for an incompatible 2D context on the same canvas.
  try {
    mountDeclarativeStages(document);
  } catch (_err) {
    // ignore pre-DOMContentLoaded edge cases
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootForgeFlowMotion, { once: true });
  } else {
    bootForgeFlowMotion();
  }
})();`;
}
