/**
 * Public facade for the ForgeFlow Design System.
 * Implementation is modularized under `src/core/design/`:
 * - catalog.ts: types, archetypes, topologies, motion budgets, token synthesis
 * - storage.ts: workspace design reads, brownfield style scan, anti-slop audit
 * - prototype-sandbox.ts: CSP sandbox injection, prototype surgical healing & 1:1 promotion
 * - prototype-html.ts: interactive fallback HTML prototype generator
 * - figma-export.ts: CSS tokens, DESIGN.md, Figma Variables JSON & multi-artboard SVG export
 * - workflow.ts: S2 design orchestration, import/export round-trip & direction switching
 * - static-integrity.ts: prototype HTML/CSS static lint rules & inline-style lifting
 */

export {
  inspectPrototypeStaticIntegrity,
  liftInlineStylesToClasses,
  type PrototypeStaticIntegrityReport,
} from './design/static-integrity.js';

export {
  CORE_ANTI_SLOP_RULES,
  DESIGN_FIGMA_SVG_REL,
  DESIGN_FIGMA_TOKENS_REL,
  DESIGN_PROTOTYPE_REL,
  DESIGN_REFS_DIR_REL,
  DESIGN_SPEC_REL,
  DESIGN_TOKENS_CSS_REL,
  PIPELINE_DESIGN_MD_REL,
  ROOT_DESIGN_MD_REL,
  computeContrastRatio,
  deriveMotionBudgetGuide,
  detectInteractionTopology,
  isAllowedDesignRefFilename,
  listAllAestheticElements,
  listAllInteractionTopologies,
  listAllMotionPresets,
  mergeCustomTokens,
  normalizeDesignMode,
  normalizeDesignReferenceKind,
  resolveEffectiveDesignMode,
  selectAestheticElements,
  selectDesignCandidates,
  selectMotionProfile,
  synthesizeBespokeTokens,
  type AestheticElement,
  type AestheticElementId,
  type AestheticElementScope,
  type AntiSlopFinding,
  type DesignArchetypeId,
  type DesignDirectionCandidate,
  type DesignMode,
  type DesignPageSpec,
  type DesignReferenceAsset,
  type DesignReferenceKind,
  type DesignSpec,
  type DesignTokens,
  type DesignUploadImageInput,
  type DesignUploadInput,
  type EffectiveDesignMode,
  type ExistingStyleProfile,
  type InteractionTopologyId,
  type InteractionTopologyMeta,
  type MotionBudgetGuide,
  type MotionBudgetTier,
  type MotionPresetId,
  type MotionProfile,
} from './design/catalog.js';

export {
  READONLY_PLATFORM_KIT_FILES,
  detectImageMimeFromBuffer,
  hasDesignPrototype,
  isPlatformGeneratedDesignFile,
  listDesignReferences,
  loadDesignSpec,
  readDesignFigmaSvgRaw,
  readDesignMarkdown,
  readDesignPrototypeHtml,
  readDesignReferenceBuffer,
  readDesignTokensCss,
  runAntiSlopAudit,
  scanExistingProjectStyle,
} from './design/storage.js';

export {
  prepareSandboxedPrototypeHtml,
  promoteDesignPrototypeToPublic,
  sanitizeImportedFigmaSvg,
  stripSandboxedPrototypeInjections,
  surgicallyHealAgentPrototype,
} from './design/prototype-sandbox.js';

export {
  buildMobilePrototypeFidelityContract,
  extractPrototypeDesignSystem,
  extractPrototypeDesignSystemFromStrings,
  promoteDesignPrototypeToExpoRn,
  promoteDesignPrototypeToMiniProgram,
  type ExtractedPrototypeDesignSystem,
} from './design/mobile-prototype-promotion.js';

export { buildInteractivePrototypeHtml } from './design/prototype-html.js';

export {
  buildDesignMarkdown,
  buildDesignTokensCss,
  buildFigmaExportSvg,
  buildFigmaVariablesJson,
} from './design/figma-export.js';

export {
  renderFigmaSceneToSvg,
  validateFigmaSceneBundle,
  type FigmaArtboard,
  type FigmaSceneBundle,
  type FigmaSceneNode,
} from './design/figma-scene.js';

export {
  capturePrototypeToFigmaScene,
  DESIGN_FIGMA_SCENE_REL,
} from './design/figma-capture.js';

export {
  compileFigmaSceneToPrototype,
  fetchFigmaSceneFromUrl,
  parseFigmaShareUrl,
  type CompiledFigmaPrototype,
} from './design/figma-to-html.js';

export {
  attachVisualDnaToDesignSpec,
  ensureDesignArtifactsForS2,
  renderFigmaSvgForDirection,
  renderFigmaTokensForWorkspace,
  renderPrototypeHtmlForDirection,
  saveImportedDesignAssets,
  selectDesignDirectionForWorkspace,
} from './design/workflow.js';
