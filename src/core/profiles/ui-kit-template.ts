/**
 * Built-in Zero-Dependency Shadcn / Radix / Lucide / Sonner / Vaul Inspired UI & Icon Kit Facade
 * (`src/core/profiles/ui-kit-template.ts`).
 *
 * Modularized under `src/core/profiles/kits/` (`ui-kit-css.ts`, `ui-kit-icons.ts`, `ui-kit-runtime.ts`)
 * while preserving 100% backwards-compatible exports for S2 preview and S4 production builds.
 */
import { buildUiKitCss } from './kits/ui-kit-css.js';
import { buildUiKitJs } from './kits/ui-kit-runtime.js';

export { buildUiKitCss, buildUiKitJs };

/**
 * Self-contained IIFE bundle for S2 sandboxed `.pipeline/design-prototype.html` previews
 * (runs under strict CSP `script-src 'unsafe-inline'` without module imports).
 */
export function buildInlineUiKitBundleJs(): string {
  const body = buildUiKitJs()
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var)/gm, '')
    .replace(/if\s*\(typeof window !== 'undefined'[\s\S]*$/m, '');
  return `(function () {
  'use strict';
${body}
  window.ForgeFlowUI = {
    FF_ICONS,
    resolveIconName,
    el,
    ffIcon,
    syncNativeTheme,
    mountIcons,
    mountThemedSelects,
    toast,
    openOverlay,
    closeOverlay,
    mountOverlays,
    mountAccordions,
    mountCopyControls,
    mountCommandPalettes,
    initUiKit,
  };
  function bootForgeFlowUI() {
    try {
      initUiKit(document);
    } catch (err) {
      console.warn('[ui-kit]', err);
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootForgeFlowUI, { once: true });
  } else {
    bootForgeFlowUI();
  }
})();`;
}
