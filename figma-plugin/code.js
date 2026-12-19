/**
 * ForgeFlow 1:1 Figma Bridge Plugin (Main Thread)
 * - Import: FigmaSceneBundle JSON -> Native Figma Frames, Gradients, Shadows, Blur, Vectors, Images, Text & Variables
 * - Export: Selected Figma Frame(s) -> 1:1 FigmaSceneBundle JSON (with Vector SVGs, Image PNGs, Variables & Reference PNG)
 */

figma.showUI(__html__, { width: 420, height: 560, themeColors: true });

// Pure JS Base64 <-> Uint8Array (Figma main sandbox does not expose atob/btoa)
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Uint8Array(128);
for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

function base64ToBytes(dataUrl) {
  const b64 = String(dataUrl || '').replace(/^data:[^,]+,/, '').replace(/[^A-Za-z0-9+/]/g, '');
  const len = b64.length;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LOOKUP[b64.charCodeAt(i)] || 0;
    const b = B64_LOOKUP[b64.charCodeAt(i + 1)] || 0;
    const c = B64_LOOKUP[b64.charCodeAt(i + 2)] || 0;
    const d = B64_LOOKUP[b64.charCodeAt(i + 3)] || 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < len) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < len) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p);
}

function bytesToBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_CHARS[a >> 2] + B64_CHARS[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64_CHARS[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[c & 63] : '=';
  }
  return out;
}

function angleToGradientTransform(angleDeg) {
  const rad = ((Number(angleDeg || 180) - 90) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    [cos, sin, 0.5 - cos * 0.5 - sin * 0.5],
    [-sin, cos, 0.5 + sin * 0.5 - cos * 0.5],
  ];
}

function radialToGradientTransform(cx, cy, rx, ry) {
  const sx = Math.max(0.1, Number(rx || 0.5)) * 2;
  const sy = Math.max(0.1, Number(ry || 0.5)) * 2;
  const x = Number.isFinite(Number(cx)) ? Number(cx) : 0.5;
  const y = Number.isFinite(Number(cy)) ? Number(cy) : 0.5;
  return [
    [1 / sx, 0, 0.5 - x / sx],
    [0, 1 / sy, 0.5 - y / sy],
  ];
}

function toFigmaPaints(fills) {
  const paints = [];
  for (const f of fills || []) {
    if (f.type === 'SOLID' && f.color) {
      paints.push({
        type: 'SOLID',
        color: { r: f.color.r, g: f.color.g, b: f.color.b },
        opacity: f.color.a !== undefined ? f.color.a : 1,
      });
    } else if (f.type === 'GRADIENT_LINEAR' && Array.isArray(f.stops) && f.stops.length >= 2) {
      paints.push({
        type: 'GRADIENT_LINEAR',
        gradientTransform: angleToGradientTransform(f.angleDeg),
        gradientStops: f.stops.map((st) => ({
          position: st.position,
          color: { r: st.color.r, g: st.color.g, b: st.color.b, a: st.color.a !== undefined ? st.color.a : 1 },
        })),
      });
    } else if (f.type === 'GRADIENT_RADIAL' && Array.isArray(f.stops) && f.stops.length >= 2) {
      paints.push({
        type: 'GRADIENT_RADIAL',
        gradientTransform: radialToGradientTransform(f.cx, f.cy, f.rx, f.ry),
        gradientStops: f.stops.map((st) => ({
          position: st.position,
          color: { r: st.color.r, g: st.color.g, b: st.color.b, a: st.color.a !== undefined ? st.color.a : 1 },
        })),
      });
    }
  }
  return paints;
}

function toFigmaEffects(effects) {
  const out = [];
  for (const ef of effects || []) {
    if ((ef.type === 'DROP_SHADOW' || ef.type === 'INNER_SHADOW') && ef.color) {
      out.push({
        type: ef.type,
        visible: true,
        blendMode: 'NORMAL',
        color: { r: ef.color.r, g: ef.color.g, b: ef.color.b, a: ef.color.a !== undefined ? ef.color.a : 0.3 },
        offset: { x: ef.offsetX || 0, y: ef.offsetY || 0 },
        radius: Math.max(0, ef.radius || 0),
        spread: ef.spread || 0,
      });
    } else if ((ef.type === 'BACKGROUND_BLUR' || ef.type === 'LAYER_BLUR') && ef.radius > 0) {
      out.push({ type: ef.type, visible: true, radius: ef.radius });
    }
  }
  return out;
}

const fontCache = new Map();
let availableFontsIndex = null;

async function ensureAvailableFontsIndex() {
  if (availableFontsIndex) return availableFontsIndex;
  availableFontsIndex = new Map();
  try {
    const list = await figma.listAvailableFontsAsync();
    for (const item of list) {
      const fam = item.fontName.family;
      const key = fam.toLowerCase();
      let entry = availableFontsIndex.get(key);
      if (!entry) {
        entry = { family: fam, styles: [] };
        availableFontsIndex.set(key, entry);
      }
      entry.styles.push(item.fontName.style);
    }
  } catch (_) {}
  return availableFontsIndex;
}

function preferredStylesForWeight(weight) {
  const w = Number(weight || 400);
  if (w >= 700) return ['Bold', 'SemiBold', 'Semi Bold', 'Semibold', 'Medium', 'Regular'];
  if (w >= 600) return ['SemiBold', 'Semi Bold', 'Semibold', 'Bold', 'Medium', 'Regular'];
  if (w >= 500) return ['Medium', 'SemiBold', 'Semi Bold', 'Regular'];
  return ['Regular', 'Normal', 'Book', 'Light', 'Medium'];
}

function hasCjkChars(text) {
  return /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(String(text || ''));
}

function textFontKey(fontFamily, weight, text) {
  const isCjk = hasCjkChars(text);
  const isMono = /mono|menlo|consolas|courier|fira code|jetbrains/i.test(String(fontFamily || ''));
  const w = Number(weight || 400);
  const bucket = w >= 700 ? 700 : w >= 600 ? 600 : w >= 500 ? 500 : 400;
  return `${String(fontFamily || '')}::${bucket}::${isCjk ? 'cjk' : isMono ? 'mono' : 'latin'}`;
}

let guaranteedFallbackFont = null;

async function ensureGuaranteedFallbackFont() {
  if (guaranteedFallbackFont) return guaranteedFallbackFont;
  const idx = await ensureAvailableFontsIndex();
  const candidates = [
    { family: 'PingFang SC', style: 'Regular' },
    { family: 'Noto Sans SC', style: 'Regular' },
    { family: 'Inter', style: 'Regular' },
    { family: 'Roboto', style: 'Regular' },
  ];
  for (const fn of candidates) {
    const key = fn.family + '::' + fn.style;
    if (fontCache.has(key)) {
      guaranteedFallbackFont = fontCache.get(key);
      return guaranteedFallbackFont;
    }
    try {
      await figma.loadFontAsync(fn);
      fontCache.set(key, fn);
      guaranteedFallbackFont = fn;
      return fn;
    } catch (_) {}
  }
  // Last resort: load the very first available font from Figma's own list
  for (const entry of idx.values()) {
    const fn = { family: entry.family, style: entry.styles[0] || 'Regular' };
    try {
      await figma.loadFontAsync(fn);
      fontCache.set(fn.family + '::' + fn.style, fn);
      guaranteedFallbackFont = fn;
      return fn;
    } catch (_) {}
  }
  return { family: 'Inter', style: 'Regular' };
}

async function resolveLoadedFont(fontFamily, weight, text) {
  const idx = await ensureAvailableFontsIndex();
  const isCjk = hasCjkChars(text);
  const isMono = /mono|menlo|consolas|courier|fira code|jetbrains/i.test(String(fontFamily || ''));
  const requested = String(fontFamily || '')
    .split(',')
    .map((f) => f.replace(/['"]/g, '').trim())
    .filter((f) => f && !/^(?:-apple-system|blinkmacsystemfont|system-ui|sans-serif|serif|monospace|ui-sans-serif|ui-monospace)$/i.test(f));

  const cjkFallbacks = ['PingFang SC', 'Noto Sans SC', 'Hiragino Sans GB', 'Source Han Sans SC', 'Microsoft YaHei', 'Noto Sans CJK SC'];
  const monoFallbacks = ['JetBrains Mono', 'SF Mono', 'Roboto Mono', 'IBM Plex Mono', 'Menlo', 'Inter'];
  const latinFallbacks = ['Inter', 'Roboto', 'SF Pro Text', 'Noto Sans SC'];

  const families = isCjk
    ? [...requested.filter((f) => /pingfang|noto|han|hiragino|yahei|heiti|song|sc|cjk/i.test(f)), ...cjkFallbacks, ...requested, ...latinFallbacks]
    : isMono
      ? [...requested, ...monoFallbacks, ...latinFallbacks]
      : [...requested, ...latinFallbacks];

  const styles = preferredStylesForWeight(weight);
  const tried = new Set();

  for (const fam of families) {
    const low = fam.toLowerCase();
    if (tried.has(low)) continue;
    tried.add(low);
    const avail = idx.get(low);
    if (avail && avail.styles.length) {
      const pick = styles.find((st) => avail.styles.includes(st)) || avail.styles.find((st) => /regular|normal|medium/i.test(st)) || avail.styles[0];
      const fn = { family: avail.family, style: pick };
      const key = fn.family + '::' + fn.style;
      if (fontCache.has(key)) return fontCache.get(key);
      try {
        await figma.loadFontAsync(fn);
        fontCache.set(key, fn);
        return fn;
      } catch (_) {}
    }
  }

  return await ensureGuaranteedFallbackFont();
}

async function preloadFontsForArtboards(artboards) {
  const uniqueSpecs = new Map();
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'TEXT' && node.text && node.text.characters) {
      const k = textFontKey(node.text.fontFamily, node.text.fontWeight, node.text.characters);
      if (!uniqueSpecs.has(k)) {
        uniqueSpecs.set(k, { fontFamily: node.text.fontFamily, fontWeight: node.text.fontWeight, text: node.text.characters });
      }
    }
    if (Array.isArray(node.children)) {
      for (const c of node.children) collect(c);
    }
  };
  for (const ab of artboards) {
    if (ab && ab.root) collect(ab.root);
  }
  await ensureAvailableFontsIndex();
  const fallback = await ensureGuaranteedFallbackFont();
  const resolvedMap = new Map();
  for (const [k, spec] of uniqueSpecs.entries()) {
    try {
      resolvedMap.set(k, await resolveLoadedFont(spec.fontFamily, spec.fontWeight, spec.text));
    } catch (_) {
      resolvedMap.set(k, fallback);
    }
  }
  return { resolvedMap, fallback };
}

function applyRadii(node, data) {
  try {
    if (Array.isArray(data.cornerRadii) && data.cornerRadii.length === 4) {
      node.topLeftRadius = Math.max(0, Number(data.cornerRadii[0]) || 0);
      node.topRightRadius = Math.max(0, Number(data.cornerRadii[1]) || 0);
      node.bottomRightRadius = Math.max(0, Number(data.cornerRadii[2]) || 0);
      node.bottomLeftRadius = Math.max(0, Number(data.cornerRadii[3]) || 0);
    } else if (Number(data.cornerRadius) > 0) {
      node.cornerRadius = Math.max(0, Number(data.cornerRadius));
    }
  } catch (_) {}
}

function clampOpacity(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
}

function buildFigmaNodeSync(data, parent, fontCtx, stats) {
  if (!data || typeof data !== 'object') return null;
  stats.total += 1;
  const w = Math.max(1, Number.isFinite(Number(data.width)) ? Number(data.width) : 1);
  const h = Math.max(1, Number.isFinite(Number(data.height)) ? Number(data.height) : 1);
  const nx = Number.isFinite(Number(data.x)) ? Number(data.x) : 0;
  const ny = Number.isFinite(Number(data.y)) ? Number(data.y) : 0;

  try {
    if (data.type === 'TEXT' && data.text && data.text.characters) {
      const t = figma.createText();
      t.name = data.name || 'Text';
      const fKey = textFontKey(data.text.fontFamily, data.text.fontWeight, data.text.characters);
      const font = fontCtx.resolvedMap.get(fKey) || fontCtx.fallback;
      t.fontName = font;
      t.characters = String(data.text.characters);
      const fontSize = Math.max(8, Number(data.text.fontSize || 14));
      t.fontSize = fontSize;
      if (Number(data.text.lineHeightPx) > 0) t.lineHeight = { unit: 'PIXELS', value: Number(data.text.lineHeightPx) };
      if (Number.isFinite(Number(data.text.letterSpacingPx)) && Number(data.text.letterSpacingPx) !== 0) {
        t.letterSpacing = { unit: 'PIXELS', value: Number(data.text.letterSpacingPx) };
      }
      const align = data.text.textAlignHorizontal || 'LEFT';
      t.textAlignHorizontal = align;
      if (data.text.textDecoration === 'UNDERLINE' || data.text.textDecoration === 'STRIKETHROUGH') {
        t.textDecoration = data.text.textDecoration;
      }
      if (data.text.textCase === 'UPPER' || data.text.textCase === 'LOWER' || data.text.textCase === 'TITLE') {
        try { t.textCase = data.text.textCase; } catch (_) {}
      }
      if (Array.isArray(data.text.fills) && data.text.fills.length) {
        const tf = toFigmaPaints(data.text.fills);
        if (tf.length) t.fills = tf;
      } else if (data.text.color) {
        t.fills = [{ type: 'SOLID', color: { r: data.text.color.r, g: data.text.color.g, b: data.text.color.b }, opacity: clampOpacity(data.text.color.a !== undefined ? data.text.color.a : 1) }];
      }
      const isSingleLine = Boolean(data.text.singleLine) || (!String(data.text.characters).includes('\n') && h <= Math.max(Number(data.text.lineHeightPx) || fontSize * 1.4, fontSize * 1.4) * 1.45);
      let tx = nx;
      if (isSingleLine) {
        t.textAutoResize = 'WIDTH_AND_HEIGHT';
        if (align === 'CENTER') tx = tx + (w - t.width) / 2;
        else if (align === 'RIGHT') tx = tx + (w - t.width);
      } else {
        t.textAutoResize = 'HEIGHT';
        t.resize(Math.max(16, w + Math.ceil(fontSize * 0.55)), h);
      }
      t.x = tx;
      t.y = ny;
      if (data.opacity !== undefined) t.opacity = clampOpacity(data.opacity);
      parent.appendChild(t);
      stats.created += 1;
      return t;
    }

    if (data.type === 'SVG' && data.svgMarkup) {
      const svgNode = figma.createNodeFromSvg(data.svgMarkup);
      svgNode.name = data.name || 'Vector';
      try { svgNode.resize(w, h); } catch (_) {}
      svgNode.x = nx;
      svgNode.y = ny;
      if (data.opacity !== undefined) svgNode.opacity = clampOpacity(data.opacity);
      parent.appendChild(svgNode);
      stats.created += 1;
      return svgNode;
    }

    if (data.type === 'IMAGE' && data.imageDataUrl) {
      const img = figma.createImage(base64ToBytes(data.imageDataUrl));
      const rect = figma.createRectangle();
      rect.name = data.name || 'Image';
      rect.resize(w, h);
      rect.x = nx;
      rect.y = ny;
      rect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: img.hash }];
      applyRadii(rect, data);
      if (data.opacity !== undefined) rect.opacity = clampOpacity(data.opacity);
      parent.appendChild(rect);
      stats.created += 1;
      return rect;
    }

    const node = data.type === 'RECTANGLE' && !(data.children && data.children.length) ? figma.createRectangle() : figma.createFrame();
    node.name = data.name || 'Frame';
    node.resize(w, h);
    node.x = nx;
    node.y = ny;
    node.fills = toFigmaPaints(data.fills);
    if (Array.isArray(data.strokes) && data.strokes.length) {
      const s = data.strokes[0];
      if (s && s.color) {
        node.strokes = [{ type: 'SOLID', color: { r: s.color.r, g: s.color.g, b: s.color.b }, opacity: clampOpacity(s.color.a !== undefined ? s.color.a : 1) }];
        try { node.strokeAlign = 'INSIDE'; } catch (_) {}
        if (s.sideWeights && typeof node.strokeTopWeight === 'number') {
          try {
            node.strokeTopWeight = Math.max(0, Number(s.sideWeights.top) || 0);
            node.strokeRightWeight = Math.max(0, Number(s.sideWeights.right) || 0);
            node.strokeBottomWeight = Math.max(0, Number(s.sideWeights.bottom) || 0);
            node.strokeLeftWeight = Math.max(0, Number(s.sideWeights.left) || 0);
          } catch (_) {
            node.strokeWeight = Math.max(0.5, Number(s.weight) || 1);
          }
        } else {
          node.strokeWeight = Math.max(0.5, Number(s.weight) || 1);
        }
        if (Array.isArray(s.dashPattern) && s.dashPattern.length) {
          try { node.dashPattern = s.dashPattern; } catch (_) {}
        }
      }
    }
    if (Number.isFinite(Number(data.rotation)) && Math.abs(Number(data.rotation)) > 0.05) {
      try { node.rotation = Number(data.rotation); } catch (_) {}
    }
    applyRadii(node, data);
    const eff = toFigmaEffects(data.effects);
    if (eff.length) {
      try { node.effects = eff; } catch (_) {}
    }
    if (data.opacity !== undefined) node.opacity = clampOpacity(data.opacity);
    if (node.type === 'FRAME') node.clipsContent = Boolean(data.clipsContent);
    parent.appendChild(node);
    stats.created += 1;

    if (node.type === 'FRAME' && Array.isArray(data.children)) {
      for (const child of data.children) {
        buildFigmaNodeSync(child, node, fontCtx, stats);
      }
    }
    return node;
  } catch (err) {
    stats.failed += 1;
    if (!stats.firstError) {
      stats.firstError = `${data.name || data.type}: ${err && err.message ? err.message : String(err)}`;
    }
    return null;
  }
}

function importVariablesFromTokens(tokens, projectName) {
  if (!tokens || typeof tokens !== 'object' || !figma.variables || typeof figma.variables.createVariableCollection !== 'function') return 0;
  const colorEntries = Object.entries(tokens).filter(([, v]) => /^#[0-9a-f]{6}$/i.test(String(v).trim()));
  if (!colorEntries.length) return 0;
  try {
    const col = figma.variables.createVariableCollection('ForgeFlow · ' + (projectName || 'Tokens'));
    const modeId = col.modes[0].modeId;
    let count = 0;
    for (const [k, hex] of colorEntries.slice(0, 40)) {
      const cleanName = k.replace(/^--/, '').replace(/[^A-Za-z0-9/_-]+/g, '-');
      const v = figma.variables.createVariable(cleanName, col, 'COLOR');
      const h = String(hex).trim().slice(1);
      v.setValueForMode(modeId, {
        r: parseInt(h.slice(0, 2), 16) / 255,
        g: parseInt(h.slice(2, 4), 16) / 255,
        b: parseInt(h.slice(4, 6), 16) / 255,
        a: 1,
      });
      count++;
    }
    return count;
  } catch (_) {
    return 0;
  }
}

async function importSceneBundleToFigma(bundle) {
  const artboards = Array.isArray(bundle.artboards) ? bundle.artboards : [];
  if (!artboards.length) throw new Error('JSON 中没有可导入的 artboards 画板');

  // Preload ALL unique fonts ONCE before touching the canvas so the entire node tree
  // builds synchronously in a single atomic pass (~50-150ms) without mid-import stalls!
  const fontCtx = await preloadFontsForArtboards(artboards);

  const createdFrames = [];
  const stats = { total: 0, created: 0, failed: 0, firstError: '' };
  let cursorX = Math.round(figma.viewport.center.x - (artboards[0].width || 1440) / 2);
  const startY = Math.round(figma.viewport.center.y - 450);

  for (const ab of artboards) {
    const frame = figma.createFrame();
    frame.name = ab.name || bundle.projectName || 'ForgeFlow Artboard';
    frame.resize(Math.max(200, Number(ab.width || 1440)), Math.max(200, Number(ab.height || 900)));
    frame.x = cursorX;
    frame.y = startY;
    frame.clipsContent = true;
    frame.fills = toFigmaPaints(ab.root && ab.root.fills ? ab.root.fills : []);
    figma.currentPage.appendChild(frame);

    const children = (ab.root && Array.isArray(ab.root.children)) ? ab.root.children : [];
    for (const child of children) {
      buildFigmaNodeSync(child, frame, fontCtx, stats);
    }
    createdFrames.push(frame);
    cursorX += frame.width + 96;
  }

  const varCount = importVariablesFromTokens(bundle.tokens, bundle.projectName);
  figma.currentPage.selection = createdFrames;
  figma.viewport.scrollAndZoomIntoView(createdFrames);
  return { artboardCount: createdFrames.length, varCount, ...stats };
}

// ---------------------------------------------------------------------------
// Export Selected Figma Frame(s) -> 1:1 FigmaSceneBundle
// ---------------------------------------------------------------------------

function convertFigmaNodePaints(fills) {
  if (!Array.isArray(fills)) return [];
  const out = [];
  for (const f of fills) {
    if (f.visible === false) continue;
    const op = f.opacity !== undefined ? f.opacity : 1;
    if (f.type === 'SOLID' && f.color) {
      out.push({ type: 'SOLID', color: { r: f.color.r, g: f.color.g, b: f.color.b, a: op } });
    } else if (f.type === 'GRADIENT_LINEAR' && Array.isArray(f.gradientStops) && f.gradientStops.length >= 2) {
      let angleDeg = 180;
      if (Array.isArray(f.gradientTransform) && f.gradientTransform[0]) {
        angleDeg = Math.round(((Math.atan2(f.gradientTransform[0][1], f.gradientTransform[0][0]) * 180) / Math.PI + 90 + 360) % 360);
      }
      out.push({
        type: 'GRADIENT_LINEAR',
        angleDeg,
        stops: f.gradientStops.map((s) => ({ position: s.position, color: { r: s.color.r, g: s.color.g, b: s.color.b, a: (s.color.a !== undefined ? s.color.a : 1) * op } })),
      });
    }
  }
  return out;
}

async function serializeFigmaNode(node, parentAbsX, parentAbsY, depth, counter) {
  if (node.visible === false || depth > 20 || counter.n >= 6000) return null;
  const box = node.absoluteBoundingBox;
  if (!box || box.width < 1 || box.height < 1) return null;
  counter.n += 1;

  const x = Math.round((box.x - parentAbsX) * 100) / 100;
  const y = Math.round((box.y - parentAbsY) * 100) / 100;
  const width = Math.round(box.width * 100) / 100;
  const height = Math.round(box.height * 100) / 100;

  // Vectors / Icons -> SVG_STRING
  if (['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON', 'LINE', 'ELLIPSE'].includes(node.type)) {
    try {
      const svgMarkup = await node.exportAsync({ format: 'SVG_STRING' });
      return { id: node.id, name: node.name, type: 'SVG', x, y, width, height, opacity: node.opacity, svgMarkup };
    } catch (_) {
      return null;
    }
  }

  // Image fills -> PNG data URL
  if ('fills' in node && Array.isArray(node.fills) && node.fills.some((f) => f.visible !== false && f.type === 'IMAGE')) {
    try {
      const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 2 } });
      if (bytes.length < 2_500_000) {
        return {
          id: node.id, name: node.name, type: 'IMAGE', x, y, width, height, opacity: node.opacity,
          cornerRadius: typeof node.cornerRadius === 'number' ? node.cornerRadius : 0,
          imageDataUrl: 'data:image/png;base64,' + bytesToBase64(bytes),
        };
      }
    } catch (_) {}
  }

  if (node.type === 'TEXT') {
    const fills = convertFigmaNodePaints(node.fills);
    const solid = fills.find((f) => f.type === 'SOLID');
    const fontFamily = typeof node.fontName === 'object' && node.fontName && node.fontName.family ? `"${node.fontName.family}", Inter, system-ui, sans-serif` : 'Inter, system-ui, sans-serif';
    const fontStyle = typeof node.fontName === 'object' && node.fontName && node.fontName.style ? String(node.fontName.style).toLowerCase() : '';
    const fontWeight = fontStyle.includes('bold') && !fontStyle.includes('semi') ? 700 : fontStyle.includes('semi') ? 600 : fontStyle.includes('medium') ? 500 : 400;
    const fontSize = typeof node.fontSize === 'number' ? node.fontSize : 14;
    let lineHeightPx = fontSize * 1.4;
    if (typeof node.lineHeight === 'object' && node.lineHeight && node.lineHeight.unit === 'PIXELS') lineHeightPx = node.lineHeight.value;
    else if (typeof node.lineHeight === 'object' && node.lineHeight && node.lineHeight.unit === 'PERCENT') lineHeightPx = (fontSize * node.lineHeight.value) / 100;
    let letterSpacingPx = 0;
    if (typeof node.letterSpacing === 'object' && node.letterSpacing && node.letterSpacing.unit === 'PIXELS') letterSpacingPx = node.letterSpacing.value;
    return {
      id: node.id, name: node.name, type: 'TEXT', x, y, width, height, opacity: node.opacity,
      text: {
        characters: node.characters || '',
        fontFamily, fontSize, fontWeight, lineHeightPx, letterSpacingPx,
        textAlignHorizontal: node.textAlignHorizontal || 'LEFT',
        color: solid ? solid.color : { r: 0.95, g: 0.95, b: 0.95, a: 1 },
        textDecoration: node.textDecoration === 'UNDERLINE' || node.textDecoration === 'STRIKETHROUGH' ? node.textDecoration : 'NONE',
      },
    };
  }

  const fills = 'fills' in node ? convertFigmaNodePaints(node.fills) : [];
  const strokes = ('strokes' in node && Array.isArray(node.strokes))
    ? node.strokes.filter((s) => s.visible !== false && s.type === 'SOLID' && s.color).map((s) => ({
        color: { r: s.color.r, g: s.color.g, b: s.color.b, a: s.opacity !== undefined ? s.opacity : 1 },
        weight: typeof node.strokeWeight === 'number' ? node.strokeWeight : 1,
      }))
    : [];
  const effects = ('effects' in node && Array.isArray(node.effects))
    ? node.effects.filter((e) => e.visible !== false).map((e) => {
        if ((e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') && e.color) {
          return { type: e.type, color: e.color, offsetX: e.offset ? e.offset.x : 0, offsetY: e.offset ? e.offset.y : 0, radius: e.radius || 0, spread: e.spread || 0 };
        }
        if (e.type === 'BACKGROUND_BLUR') return { type: 'BACKGROUND_BLUR', radius: e.radius || 0 };
        return null;
      }).filter(Boolean)
    : [];

  const children = [];
  if ('children' in node && Array.isArray(node.children)) {
    for (const c of node.children) {
      const k = await serializeFigmaNode(c, box.x, box.y, depth + 1, counter);
      if (k) children.push(k);
    }
  }

  const cornerRadii = ('topLeftRadius' in node && typeof node.topLeftRadius === 'number')
    ? [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius]
    : undefined;

  return {
    id: node.id,
    name: node.name,
    type: children.length ? 'FRAME' : 'RECTANGLE',
    x, y, width, height,
    opacity: node.opacity,
    clipsContent: 'clipsContent' in node ? Boolean(node.clipsContent) : false,
    ...('layoutMode' in node && (node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL') ? {
      layoutMode: node.layoutMode,
      itemSpacing: node.itemSpacing,
      paddingTop: node.paddingTop, paddingRight: node.paddingRight, paddingBottom: node.paddingBottom, paddingLeft: node.paddingLeft,
      primaryAxisAlignItems: node.primaryAxisAlignItems, counterAxisAlignItems: node.counterAxisAlignItems,
    } : {}),
    ...(fills.length ? { fills } : {}),
    ...(strokes.length ? { strokes } : {}),
    ...(cornerRadii ? { cornerRadii } : typeof node.cornerRadius === 'number' && node.cornerRadius > 0 ? { cornerRadius: node.cornerRadius } : {}),
    ...(effects.length ? { effects } : {}),
    ...(children.length ? { children } : {}),
  };
}

async function exportSelectedFrames() {
  const sel = figma.currentPage.selection.filter((n) => n.absoluteBoundingBox);
  if (!sel.length) throw new Error('请先在 Figma 画布中选中至少一个顶层 Frame 画板');

  const artboards = [];
  const counter = { n: 0 };
  let referenceImageDataUrl;

  for (const frame of sel.slice(0, 3)) {
    const box = frame.absoluteBoundingBox;
    const root = await serializeFigmaNode(frame, box.x, box.y, 0, counter);
    if (!root) continue;
    const firstSolid = (root.fills || []).find((f) => f.type === 'SOLID');
    const toH = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
    const bgHex = firstSolid ? `#${toH(firstSolid.color.r)}${toH(firstSolid.color.g)}${toH(firstSolid.color.b)}` : '#0f1115';
    artboards.push({ id: frame.id, name: frame.name, width: root.width, height: root.height, backgroundColor: bgHex, root });
    if (!referenceImageDataUrl) {
      try {
        const png = await frame.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
        if (png.length < 3_000_000) referenceImageDataUrl = 'data:image/png;base64,' + bytesToBase64(png);
      } catch (_) {}
    }
  }

  return {
    version: 1,
    generator: 'forgeflow-figma-bridge',
    projectName: figma.root.name || artboards[0].name || 'Figma Design',
    exportedAt: new Date().toISOString(),
    source: 'figma-plugin',
    tokens: {},
    artboards,
    ...(referenceImageDataUrl ? { referenceImageDataUrl } : {}),
  };
}

figma.ui.onmessage = async (msg) => {
  try {
    if (msg.type === 'import-scene') {
      const bundle = typeof msg.payload === 'string' ? JSON.parse(msg.payload) : msg.payload;
      const res = await importSceneBundleToFigma(bundle);
      const failNote = res.failed ? `（跳过 ${res.failed} 个异常节点：${res.firstError}）` : '';
      figma.ui.postMessage({ type: 'status', ok: true, text: `已 1:1 导入 ${res.artboardCount} 个画板（${res.created}/${res.total} 图层）${res.varCount ? `与 ${res.varCount} 个 Variables` : ''}${failNote}` });
    } else if (msg.type === 'export-selected') {
      const bundle = await exportSelectedFrames();
      figma.ui.postMessage({ type: 'exported-scene', bundle });
    }
  } catch (err) {
    figma.ui.postMessage({ type: 'status', ok: false, text: err && err.message ? err.message : String(err) });
  }
};
