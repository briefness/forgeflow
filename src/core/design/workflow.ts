import fs from 'node:fs';
import path from 'node:path';
import type { TargetType } from '../types.js';
import {
  AESTHETIC_ELEMENTS_LIBRARY,
  buildDefaultPages,
  CORE_ANTI_SLOP_RULES,
  DESIGN_FIGMA_SVG_REL,
  DESIGN_FIGMA_TOKENS_REL,
  DESIGN_PROTOTYPE_REL,
  DESIGN_REFS_DIR_REL,
  DESIGN_SPEC_REL,
  DESIGN_TOKENS_CSS_REL,
  detectInteractionTopology,
  INTERACTION_TOPOLOGIES,
  isAllowedDesignRefFilename,
  MAX_DESIGN_IMAGE_BYTES,
  MAX_DESIGN_IMAGES,
  MAX_DESIGN_TEXT_BYTES,
  mergeCustomTokens,
  MOTION_PRESETS,
  normalizeDesignReferenceKind,
  resolveEffectiveDesignMode,
  selectAestheticElements,
  selectDesignCandidates,
  selectMotionProfile,
  synthesizeBespokeTokens,
  type AestheticElementId,
  type DesignArchetypeId,
  type DesignMode,
  type DesignSpec,
  type DesignUploadInput,
  type InteractionTopologyId,
  type MotionPresetId,
} from './catalog.js';
import { buildFigmaExportSvg, buildFigmaVariablesJson, writeDesignContractFiles } from './figma-export.js';
import { DESIGN_FIGMA_SCENE_REL } from './figma-capture.js';
import { validateFigmaSceneBundle } from './figma-scene.js';
import { compileFigmaSceneToPrototype } from './figma-to-html.js';
import { buildInteractivePrototypeHtml } from './prototype-html.js';
import {
  BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS,
  extractEditedCssVarsFromPrototypeHtml,
  sanitizeImportedFigmaSvg,
  stripSandboxedPrototypeInjections,
  surgicallyHealAgentPrototype,
} from './prototype-sandbox.js';
import { ANTI_SLOP_RULES, inspectPrototypeStaticIntegrity } from './static-integrity.js';
import {
  detectImageMimeFromBuffer,
  hasDesignPrototype,
  listDesignReferences,
  loadDesignSpec,
  readDesignFigmaSvgRaw,
  readDesignPrototypeHtml,
  readDesignTokensCss,
  readFileIfExists,
  scanExistingProjectStyle,
} from './storage.js';

export function saveImportedDesignAssets(
  workspacePath: string, input: DesignUploadInput,
  context: { projectName: string; requirement: string; isBrownfield: boolean; targetType: TargetType; requestedMode: DesignMode }
): DesignSpec {
  const refsDir = path.join(workspacePath, DESIGN_REFS_DIR_REL);
  fs.mkdirSync(refsDir, { recursive: true });

  if (input.clearExistingImages) {
    for (const f of fs.readdirSync(refsDir)) if (isAllowedDesignRefFilename(f)) fs.rmSync(path.join(refsDir, f), { force: true });
  } else if (input.removeImageFilenames?.length) {
    for (const rawName of input.removeImageFilenames) {
      const safe = path.basename(String(rawName ?? '').trim());
      if (isAllowedDesignRefFilename(safe)) fs.rmSync(path.join(refsDir, safe), { force: true });
    }
  }

  const existingRefs = listDesignReferences(workspacePath);
  const newImages = input.images ?? [];
  if (newImages.length && existingRefs.length + newImages.length > MAX_DESIGN_IMAGES) {
    throw new Error(`最多支持导入 ${MAX_DESIGN_IMAGES} 张设计稿参考图（当前已有 ${existingRefs.length} 张）`);
  }

  const savedRefs = [...existingRefs];
  const now = new Date().toISOString();
  for (const img of newImages) {
    const raw = String(img.dataUrl ?? '').trim();
    const b64 = (raw.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i)?.[1] ?? raw).replace(/\s+/g, '');
    if (!b64 || b64.length > MAX_DESIGN_IMAGE_BYTES * 1.4) throw new Error('设计稿图片体积超过单张 4MB 上限或编码格式非法');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.length > MAX_DESIGN_IMAGE_BYTES) throw new Error('设计稿图片大小须在 1B ~ 4MB 之间');
    const detected = detectImageMimeFromBuffer(buf);
    if (!detected) throw new Error('仅支持有效的 PNG / JPEG / WebP 设计稿图片（文件头校验未通过）');

    const slug = (img.name || img.label || `screen-${savedRefs.length + 1}`).toLowerCase().replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || `screen-${savedRefs.length + 1}`;
    const used = new Set(savedRefs.map((r) => r.filename));
    let seq = savedRefs.length + 1, filename = `ref-${seq}-${slug}.${detected.ext}`;
    while (used.has(filename)) filename = `ref-${++seq}-${slug}.${detected.ext}`;
    if (!isAllowedDesignRefFilename(filename)) throw new Error('生成的设计稿文件名不合法');
    fs.writeFileSync(path.join(refsDir, filename), buf);
    savedRefs.push({ filename, label: (img.label || img.name || `设计稿 ${savedRefs.length + 1}`).trim().slice(0, 60), mimeType: detected.mimeType, bytes: buf.length, uploadedAt: now });
  }

  const existingSpec = loadDesignSpec(workspacePath);
  const existingTokensCss = readDesignTokensCss(workspacePath);
  let importedPrototypeHtml = false, extractedProtoTokensCss: string | null = null;
  if (input.prototypeHtml?.trim()) {
    const rawProto = input.prototypeHtml.trim();
    if (Buffer.byteLength(rawProto, 'utf8') > MAX_DESIGN_TEXT_BYTES) throw new Error('导入的 HTML 交互原型体积超过 4MB 上限');
    if (!/<[a-z][\s\S]*>/i.test(rawProto)) throw new Error('导入的交互原型不是有效的 HTML 文档');
    extractedProtoTokensCss = extractEditedCssVarsFromPrototypeHtml(rawProto, existingTokensCss);
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, `${stripSandboxedPrototypeInjections(rawProto).trim()}\n`, 'utf8');
    importedPrototypeHtml = true;
  }

  let importedFigmaSvg = false;
  let importedFigmaScene = false;
  let compiledSceneTokensCss: string | null = null;
  if (input.figmaSceneJson?.trim()) {
    const rawSceneText = input.figmaSceneJson.trim();
    if (Buffer.byteLength(rawSceneText, 'utf8') > 14 * 1024 * 1024) throw new Error('导入的 Figma 1:1 场景包超过 14MB 上限');
    let parsedRaw: unknown;
    try { parsedRaw = JSON.parse(rawSceneText); } catch { throw new Error('Figma 场景包不是合法的 JSON 格式'); }
    const bundle = validateFigmaSceneBundle(parsedRaw);
    const compiled = compileFigmaSceneToPrototype(bundle);
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    const svgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
    const sceneAbs = path.join(workspacePath, DESIGN_FIGMA_SCENE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, compiled.prototypeHtml, 'utf8');
    fs.writeFileSync(svgAbs, compiled.figmaSvg, 'utf8');
    fs.writeFileSync(sceneAbs, `${JSON.stringify(compiled.bundle, null, 2)}\n`, 'utf8');
    compiledSceneTokensCss = compiled.tokensCss;
    importedPrototypeHtml = true;
    importedFigmaSvg = true;
    importedFigmaScene = true;
    if (compiled.referenceImageDataUrl && savedRefs.length < MAX_DESIGN_IMAGES) {
      const refB64 = compiled.referenceImageDataUrl.replace(/^data:image\/(?:png|jpeg|jpg|webp);base64,/i, '').replace(/\s+/g, '');
      const refBuf = Buffer.from(refB64, 'base64');
      const det = refBuf.length > 0 && refBuf.length <= MAX_DESIGN_IMAGE_BYTES ? detectImageMimeFromBuffer(refBuf) : null;
      if (det) {
        const used = new Set(savedRefs.map((r) => r.filename));
        let seq = savedRefs.length + 1, filename = `ref-${seq}-figma-artboard.${det.ext}`;
        while (used.has(filename)) filename = `ref-${++seq}-figma-artboard.${det.ext}`;
        if (isAllowedDesignRefFilename(filename)) {
          fs.writeFileSync(path.join(refsDir, filename), refBuf);
          savedRefs.push({ filename, label: `Figma 1:1 画板 (${bundle.artboards[0]?.name ?? 'Frame'})`.slice(0, 60), mimeType: det.mimeType, bytes: refBuf.length, uploadedAt: now });
        }
      }
    }
  }
  if (input.figmaSvg?.trim()) {
    const svgAbs = path.join(workspacePath, DESIGN_FIGMA_SVG_REL);
    fs.mkdirSync(path.dirname(svgAbs), { recursive: true });
    fs.writeFileSync(svgAbs, sanitizeImportedFigmaSvg(input.figmaSvg), 'utf8');
    importedFigmaSvg = true;
  }

  const designNotes = input.designNotes !== undefined ? input.designNotes?.trim().slice(0, 8000) || null : existingSpec?.designNotes ?? null;
  const referenceKind = input.referenceKind !== undefined ? normalizeDesignReferenceKind(input.referenceKind) : existingSpec?.referenceKind ?? 'exact-mockup';
  const hasCustomTokens = Boolean(input.designTokensJson?.trim() || compiledSceneTokensCss);
  const requestedMode = input.designMode ?? context.requestedMode;
  const effectiveMode = resolveEffectiveDesignMode({
    requestedMode, isBrownfield: context.isBrownfield, targetType: context.targetType,
    hasImportedRefs: savedRefs.length > 0, hasImportedNotes: Boolean(designNotes || importedPrototypeHtml || importedFigmaSvg || hasCustomTokens),
  });

  const candidates = existingSpec?.candidates?.length ? existingSpec.candidates : selectDesignCandidates(context.requirement, context.projectName);
  const selectedDirectionId = existingSpec?.selectedDirectionId ?? candidates[0]!.id;
  const topology = existingSpec?.topology ?? detectInteractionTopology(context.requirement);
  let tokens = extractedProtoTokensCss ? mergeCustomTokens(existingSpec?.tokens ?? candidates[0]!.tokens, extractedProtoTokensCss) : (existingSpec?.tokens ?? candidates[0]!.tokens);
  if (compiledSceneTokensCss) tokens = mergeCustomTokens(tokens, compiledSceneTokensCss);
  if (input.designTokensJson?.trim()) tokens = mergeCustomTokens(tokens, input.designTokensJson);
  const existingStyle = context.isBrownfield ? scanExistingProjectStyle(workspacePath) : null;
  const customPrototypeImported = importedPrototypeHtml || Boolean(existingSpec?.customPrototypeImported);
  const customFigmaSvgImported = importedFigmaSvg || Boolean(existingSpec?.customFigmaSvgImported);
  const hasUserEdit = importedPrototypeHtml || importedFigmaSvg || importedFigmaScene || hasCustomTokens;

  const importedParts = [
    ...(importedFigmaScene ? ['Figma 1:1 场景稿 (已编译为像素级 HTML 原型)'] : []),
    ...(!importedFigmaScene && (importedPrototypeHtml || (customPrototypeImported && hasDesignPrototype(workspacePath))) ? ['自定义 HTML 原型'] : []),
    ...(!importedFigmaScene && (importedFigmaSvg || customFigmaSvgImported) ? ['Figma 矢量稿 (.svg)'] : []),
    ...(hasCustomTokens ? [`Design Tokens (${tokens.primaryColor})`] : []),
    ...(savedRefs.length ? [`${savedRefs.length} 张参考图`] : []),
    ...(designNotes ? ['设计规范说明'] : []),
  ];
  const refLabel = referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  const summary = hasUserEdit
    ? `已重新导入并同步最新设计稿（${importedParts.join(' + ')}），预览、导出与后续编码/视觉 QA 已即时对齐。`
    : effectiveMode === 'imported' ? `已导入${refLabel}基线（${importedParts.join(' + ') || '自定义规范'}），S4 编码与 S5 视觉 QA 将按此基线对齐。`
    : effectiveMode === 'preserve-existing' ? (existingStyle?.summary || '存量项目保持现有风格，不生成新设计稿。')
    : effectiveMode === 'none' ? '纯后端 API 项目，无需前端视觉设计稿。'
    : '新项目将在 S2 自动生成 3 套差异化美学方向与可交互 HTML 设计原型。';

  const spec: DesignSpec = {
    version: 2, mode: effectiveMode, requestedMode, referenceKind, isBrownfield: context.isBrownfield, targetType: context.targetType,
    generatedAt: now, summary, authoredBy: hasUserEdit ? 'user-edited' : existingSpec?.authoredBy,
    customPrototypeImported, customFigmaSvgImported, designNotes, visualDna: existingSpec?.visualDna ?? null,
    selectedDirectionId: effectiveMode === 'none' ? null : selectedDirectionId, topology,
    candidates: effectiveMode === 'generate' ? candidates : [], tokens,
    aestheticElements: effectiveMode === 'none' ? [] : (existingSpec?.aestheticElements?.length ? existingSpec.aestheticElements : selectAestheticElements(context.requirement, selectedDirectionId)),
    motionProfile: existingSpec?.motionProfile ?? selectMotionProfile(context.requirement, selectedDirectionId),
    antiSlopRules: [...CORE_ANTI_SLOP_RULES], pages: existingSpec?.pages ?? buildDefaultPages(context.projectName, context.targetType),
    existingStyle, references: savedRefs, prototypeFile: hasDesignPrototype(workspacePath) ? DESIGN_PROTOTYPE_REL : null,
    tokensCssFile: null, designMdFile: null,
  };
  const contract = writeDesignContractFiles(workspacePath, spec, context.projectName, { requirement: context.requirement, preserveCustomFigmaSvg: customFigmaSvgImported });
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

export function ensureDesignArtifactsForS2(params: {
  workspacePath: string; projectName: string; requirement: string; requestedMode: DesignMode; isBrownfield: boolean;
  targetType: TargetType; humanFeedback?: string | null; forceRefreshPrototype?: boolean; preserveAgentAuthored?: boolean;
}): { spec: DesignSpec; filesWritten: string[]; healedSlopPrototype?: boolean } {
  const { workspacePath, projectName, requirement, requestedMode, isBrownfield, targetType, humanFeedback, forceRefreshPrototype, preserveAgentAuthored } = params;
  const existingSpec = loadDesignSpec(workspacePath);
  const refs = listDesignReferences(workspacePath);
  const designNotes = existingSpec?.designNotes ?? null;
  const referenceKind = existingSpec?.referenceKind ?? 'exact-mockup';
  const combined = [requirement, designNotes ?? '', humanFeedback ?? ''].filter(Boolean).join('\n');
  const effectiveMode = resolveEffectiveDesignMode({ requestedMode, isBrownfield, targetType, hasImportedRefs: refs.length > 0, hasImportedNotes: Boolean(designNotes) });
  const existingStyle = effectiveMode === 'preserve-existing' || isBrownfield ? scanExistingProjectStyle(workspacePath) : null;
  const candidates = effectiveMode === 'generate' ? (existingSpec?.candidates?.length && !humanFeedback ? existingSpec.candidates : selectDesignCandidates(combined, projectName)) : [];
  const selectedDirectionId: DesignArchetypeId | null = effectiveMode === 'generate'
    ? (existingSpec?.selectedDirectionId && candidates.some((c) => c.id === existingSpec.selectedDirectionId) ? existingSpec.selectedDirectionId : candidates[0]!.id)
    : null;
  const topology: InteractionTopologyId = humanFeedback && INTERACTION_TOPOLOGIES[detectInteractionTopology(humanFeedback)].keywords.test(humanFeedback.toLowerCase())
    ? detectInteractionTopology(humanFeedback)
    : (existingSpec?.topology ?? detectInteractionTopology(combined));

  const activeCandidate = candidates.find((c) => c.id === selectedDirectionId) ?? candidates[0] ?? null;
  let tokens = activeCandidate?.tokens ?? existingSpec?.tokens ?? selectDesignCandidates(combined, projectName)[0]!.tokens;
  if (humanFeedback?.trim()) tokens = synthesizeBespokeTokens(tokens, `${projectName}:${combined}`, humanFeedback, selectedDirectionId === 'technical-noir');
  const agentCssAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const hasAgentCss = Boolean(preserveAgentAuthored) && fs.existsSync(agentCssAbs) && fs.statSync(agentCssAbs).size > 20;
  if (hasAgentCss) tokens = mergeCustomTokens(tokens, fs.readFileSync(agentCssAbs, 'utf8'));

  const filesWritten: string[] = [];
  let prototypeFile: string | null = hasDesignPrototype(workspacePath) ? DESIGN_PROTOTYPE_REL : null;
  let healedSlopPrototype = false;
  const preserveUserProto = Boolean(existingSpec?.customPrototypeImported) && Boolean(prototypeFile) && !forceRefreshPrototype && !humanFeedback?.trim();
  const preserveUserSvg = Boolean(existingSpec?.customFigmaSvgImported) && !forceRefreshPrototype && !humanFeedback?.trim();
  if (preserveUserProto && existingSpec?.tokens) tokens = existingSpec.tokens;

  const refLabel = referenceKind === 'style-moodboard' ? '风格情绪板' : '精确设计稿';
  const spec: DesignSpec = {
    version: 2, mode: effectiveMode, requestedMode, referenceKind, isBrownfield, targetType,
    generatedAt: new Date().toISOString(),
    summary: effectiveMode === 'imported' ? `采用已导入${refLabel}（${refs.length} 张参考图${designNotes ? ' + 设计说明' : ''}），S4 与 S5 视觉 QA 将按此对齐`
      : effectiveMode === 'preserve-existing' ? (existingStyle?.summary || '存量旧项目保持现有风格，不生成新设计稿')
      : effectiveMode === 'generate' ? `已生成专属反 AI 味视觉方案（方向：${activeCandidate?.name ?? '定制方向'} · 拓扑：${INTERACTION_TOPOLOGIES[topology].name} · 专属主色 ${tokens.primaryColor}）`
      : '纯后端 API 服务，跳过前端设计稿生成',
    designNotes, visualDna: existingSpec?.visualDna ?? null, selectedDirectionId, topology, candidates, tokens,
    aestheticElements: effectiveMode === 'none' ? [] : (existingSpec?.aestheticElements?.length ? existingSpec.aestheticElements : selectAestheticElements(combined, selectedDirectionId ?? 'calm-utility')),
    motionProfile: existingSpec?.motionProfile ?? selectMotionProfile(combined, selectedDirectionId ?? 'calm-utility'),
    antiSlopRules: [...CORE_ANTI_SLOP_RULES], pages: effectiveMode === 'none' ? [] : (existingSpec?.pages ?? buildDefaultPages(projectName, targetType)),
    existingStyle, references: refs, prototypeFile: null, tokensCssFile: null, designMdFile: null,
  };

  let agentAuthoredCleanProto = false;
  if (effectiveMode === 'generate') {
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    let existingHasSlop = false;
    if (!preserveUserProto && prototypeFile && fs.existsSync(protoAbs)) {
      const existingHtml = fs.readFileSync(protoAbs, 'utf8');
      const staticCheck = inspectPrototypeStaticIntegrity(existingHtml, fs.existsSync(agentCssAbs) ? fs.readFileSync(agentCssAbs, 'utf8') : BASELINE_PROTOTYPE_TOKEN_FALLBACK_CSS);
      if (preserveAgentAuthored && !staticCheck.hasFatalSyntaxOrTagError && existingHtml.trim().length >= 900) {
        const surgical = surgicallyHealAgentPrototype(existingHtml);
        if (surgical.healedRules.length) { fs.writeFileSync(protoAbs, surgical.html, 'utf8'); healedSlopPrototype = true; filesWritten.push(DESIGN_PROTOTYPE_REL); }
        agentAuthoredCleanProto = true;
      } else {
        existingHasSlop = staticCheck.hasFatalSyntaxOrTagError || ANTI_SLOP_RULES.some((r) => r.regex.test(existingHtml));
        if (existingHasSlop) healedSlopPrototype = true;
        else if (preserveAgentAuthored) agentAuthoredCleanProto = true;
      }
    }
    if (!preserveUserProto && !agentAuthoredCleanProto && (!prototypeFile || forceRefreshPrototype || humanFeedback?.trim() || existingHasSlop)) {
      fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
      fs.writeFileSync(protoAbs, buildInteractivePrototypeHtml({ projectName, requirement, spec }), 'utf8');
      prototypeFile = DESIGN_PROTOTYPE_REL;
      filesWritten.push(DESIGN_PROTOTYPE_REL);
    }
  } else if (effectiveMode === 'preserve-existing' || effectiveMode === 'none') {
    prototypeFile = null;
  }

  spec.authoredBy = preserveUserProto || preserveUserSvg ? 'user-edited' : agentAuthoredCleanProto ? 'ai-art-director' : 'deterministic-engine';
  spec.customPrototypeImported = preserveUserProto;
  spec.customFigmaSvgImported = preserveUserSvg;
  if (preserveUserProto || preserveUserSvg) spec.summary = `采用用户编辑并重新导入的设计稿（主色 ${spec.tokens.primaryColor} · S4 编码与 S5 视觉 QA 将严格对齐）`;
  else if (agentAuthoredCleanProto) spec.summary = `已由 AI 创意主创从零构思专属视觉隐喻与交互原型（主色 ${spec.tokens.primaryColor} · 已通过 Anti-Slop 审美校验）`;
  spec.prototypeFile = prototypeFile;

  const contract = writeDesignContractFiles(workspacePath, spec, projectName, { preserveExistingFiles: agentAuthoredCleanProto || hasAgentCss, preserveCustomFigmaSvg: preserveUserSvg, requirement });
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  filesWritten.push(...contract.filesWritten);

  const specAbs = path.join(workspacePath, DESIGN_SPEC_REL);
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  filesWritten.push(DESIGN_SPEC_REL);
  return { spec, filesWritten: [...new Set(filesWritten)], healedSlopPrototype };
}

export function renderPrototypeHtmlForDirection(params: { workspacePath: string; projectName: string; requirement: string; directionId?: string | null; topology?: string | null }): string | null {
  const { workspacePath, projectName, requirement, directionId, topology } = params;
  const spec = loadDesignSpec(workspacePath);
  const validTopo = topology && topology in INTERACTION_TOPOLOGIES ? (topology as InteractionTopologyId) : null;
  if (spec && ((directionId && directionId !== spec.selectedDirectionId) || (validTopo && validTopo !== spec.topology))) {
    const match = directionId ? spec.candidates.find((c) => c.id === directionId) ?? null : null;
    if (match || validTopo) return buildInteractivePrototypeHtml({ projectName, requirement, spec, directionOverride: match, topologyOverride: validTopo });
  }
  return readDesignPrototypeHtml(workspacePath);
}

export function renderFigmaSvgForDirection(params: { workspacePath: string; projectName: string; requirement: string; directionId?: string | null; topology?: string | null }): string | null {
  const { workspacePath, projectName, requirement, directionId, topology } = params;
  const spec = loadDesignSpec(workspacePath);
  if (!spec || spec.mode === 'none') return null;
  const validTopo = topology && topology in INTERACTION_TOPOLOGIES ? (topology as InteractionTopologyId) : null;
  if ((directionId && directionId !== spec.selectedDirectionId) || (validTopo && validTopo !== spec.topology)) {
    const match = directionId ? spec.candidates.find((c) => c.id === directionId) ?? null : null;
    if (match || validTopo) return buildFigmaExportSvg({ projectName, requirement, spec, prototypeHtml: readDesignPrototypeHtml(workspacePath), directionOverride: match, topologyOverride: validTopo });
  }
  return readDesignFigmaSvgRaw(workspacePath) ?? buildFigmaExportSvg({ projectName, requirement, spec, prototypeHtml: readDesignPrototypeHtml(workspacePath) });
}

export function renderFigmaTokensForWorkspace(workspacePath: string, projectName: string): string | null {
  const spec = loadDesignSpec(workspacePath);
  if (!spec || spec.mode === 'none') return null;
  return readFileIfExists(path.join(workspacePath, DESIGN_FIGMA_TOKENS_REL)) ?? buildFigmaVariablesJson(spec, projectName);
}

export function selectDesignDirectionForWorkspace(params: {
  workspacePath: string; projectName: string; requirement: string; directionId?: string | null;
  topology?: string | null; aestheticElementIds?: string[] | null; motionPresetId?: string | null;
}): DesignSpec {
  const { workspacePath, projectName, requirement, directionId, topology, aestheticElementIds, motionPresetId } = params;
  const spec = loadDesignSpec(workspacePath);
  if (!spec) throw new Error('当前项目尚未生成设计规范');
  let activeDir = spec.candidates.find((c) => c.id === spec.selectedDirectionId) ?? spec.candidates[0] ?? null;

  if (directionId) {
    const chosen = spec.candidates.find((c) => c.id === directionId);
    if (!chosen) throw new Error(`未知的设计方向：${directionId}`);
    activeDir = chosen;
    spec.selectedDirectionId = chosen.id;
    spec.tokens = { ...chosen.tokens };
    if (!aestheticElementIds) spec.aestheticElements = selectAestheticElements(requirement, chosen.id);
    if (!motionPresetId) spec.motionProfile = selectMotionProfile(requirement, chosen.id);
  }
  if (topology) {
    if (!(topology in INTERACTION_TOPOLOGIES)) throw new Error(`未知的交互拓扑：${topology}`);
    spec.topology = topology as InteractionTopologyId;
  }
  if (Array.isArray(aestheticElementIds)) {
    spec.aestheticElements = aestheticElementIds.filter((id): id is AestheticElementId => id in AESTHETIC_ELEMENTS_LIBRARY).slice(0, 6).map((id) => AESTHETIC_ELEMENTS_LIBRARY[id]);
  }
  if (motionPresetId) {
    if (!(motionPresetId in MOTION_PRESETS)) throw new Error(`未知的动效节奏：${motionPresetId}`);
    spec.motionProfile = MOTION_PRESETS[motionPresetId as MotionPresetId];
  }

  const topoName = INTERACTION_TOPOLOGIES[spec.topology ?? 'kanban'].name;
  spec.generatedAt = new Date().toISOString();
  spec.authoredBy = 'deterministic-engine';
  spec.customPrototypeImported = false;
  spec.customFigmaSvgImported = false;
  spec.summary = activeDir
    ? `已锁定「${activeDir.name}」· ${topoName} + ${spec.aestheticElements.length} 个模块化原语 + ${spec.motionProfile.name}`
    : `已更新拓扑（${topoName}）、原语（${spec.aestheticElements.length} 个）与动效（${spec.motionProfile.name}）`;

  if (spec.mode === 'generate' || hasDesignPrototype(workspacePath)) {
    const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
    fs.mkdirSync(path.dirname(protoAbs), { recursive: true });
    fs.writeFileSync(protoAbs, buildInteractivePrototypeHtml({ projectName, requirement, spec, directionOverride: activeDir }), 'utf8');
    spec.prototypeFile = DESIGN_PROTOTYPE_REL;
  }
  const contract = writeDesignContractFiles(workspacePath, spec, projectName, { requirement, preserveCustomFigmaSvg: false });
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  fs.writeFileSync(path.join(workspacePath, DESIGN_SPEC_REL), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}

export function attachVisualDnaToDesignSpec(workspacePath: string, projectName: string, visualDna: string): DesignSpec | null {
  const spec = loadDesignSpec(workspacePath);
  if (!spec) return null;
  const clean = visualDna.trim().slice(0, 4000);
  if (!clean) return spec;
  spec.visualDna = clean;
  spec.generatedAt = new Date().toISOString();
  const contract = writeDesignContractFiles(workspacePath, spec, projectName);
  Object.assign(spec, { tokensCssFile: contract.tokensCssFile, designMdFile: contract.designMdFile, figmaSvgFile: contract.figmaSvgFile, figmaTokensFile: contract.figmaTokensFile });
  fs.writeFileSync(path.join(workspacePath, DESIGN_SPEC_REL), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  return spec;
}
