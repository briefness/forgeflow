/**
 * Zero-Dependency WebGL 1.0 Studio PBR, Atmospheric Beams & Volumetric 3D Stage Runtime (`public/webgl-stage.js`).
 * Shader presets are modularized into `webgl-shaders-sdf.ts` (liquid/prism/rings/vortex)
 * and `webgl-shaders-fields.ts` (beams/ribbon/silk/aurora/cosmos/mesh).
 */

import { WEBGL_EXTENDED_SHADER_CASES_SRC } from './webgl-shaders-extended.js';
import { WEBGL_FIELD_SHADER_CASES_SRC } from './webgl-shaders-fields.js';
import { WEBGL_GLSL_HEADER_SRC, WEBGL_SDF_SHADER_CASES_SRC } from './webgl-shaders-sdf.js';

export function buildWebglStageJs(): string {
  return `/**
 * ForgeFlow World-Class Studio PBR & Atmospheric WebGL 3D Stage Runtime (public/webgl-stage.js).
 * Presets (all polarity-aware for Dark OLED & Light Studio Porcelain, ACES Filmic, 120fps):
 *  - "beams"  : Linear / Vercel / Raycast architectural volumetric light shafts + subtle drifting dust motes
 *  - "mesh"   : Stripe / Apple Sequoia true 3D Simplex undulating studio silk wave mesh
 *  - "liquid" : Paper Shaders / Lusion sculpted liquid chrome with softbox bands, RGB dispersion & cone-AA
 *  - "prism"  : Apple Vision Pro / Spline beveled refractive optical crystal lens + caustic core & cone-AA
 *  - "rings"  : Apple Watch Ultra / Braun brushed anodized 3D gyroscope rings + analytical AO & cone-AA
 *  - "ribbon" : Vercel / Active Theory 3D perspective luminous dot-matrix & contour wave terrain
 *  - "silk"   : Atelier / Private Wealth Simplex-draped anisotropic brushed metallic satin folds
 *  - "aurora" : Apple Pro Display volumetric optical silk light curtains with soft vertical shafts
 *  - "cosmos" : True 3D perspective depth-of-field bokeh starfield & orbital constellation
 *  - "vortex" : Sculpted helical iridescent glass torus with studio softbox highlights & cone-AA
 */
import { isLowPowerDevice, prefersReducedMotion, schedulePostPaint } from './motion-kit.js';

function parseCssColorRgb(raw, fallback) {
  if (!raw) return fallback;
  const str = String(raw).trim();
  const hexMatch = str.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (hexMatch) {
    const h = hexMatch[1];
    const full = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h;
    return [
      parseInt(full.slice(0, 2), 16) / 255,
      parseInt(full.slice(2, 4), 16) / 255,
      parseInt(full.slice(4, 6), 16) / 255,
    ];
  }
  const rgbMatch = str.match(/^rgba?\\(\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/i);
  if (rgbMatch) {
    const a = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1;
    if (a <= 0.02) return null;
    return [
      Math.min(1, Math.max(0, Number(rgbMatch[1]) / 255)),
      Math.min(1, Math.max(0, Number(rgbMatch[2]) / 255)),
      Math.min(1, Math.max(0, Number(rgbMatch[3]) / 255)),
    ];
  }
  return fallback;
}

function rgbLuminance(rgb) {
  if (!rgb) return 0.05;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

function readEffectiveBackgroundRgb(el) {
  let cur = el;
  while (cur && cur.nodeType === 1) {
    const bgStr = getComputedStyle(cur).backgroundColor;
    const parsed = parseCssColorRgb(bgStr, null);
    if (parsed) return parsed;
    cur = cur.parentElement;
  }
  const rootStyle = getComputedStyle(document.documentElement);
  const tokenBg = rootStyle.getPropertyValue('--ff-color-bg').trim();
  return parseCssColorRgb(tokenBg, [0.04, 0.05, 0.07]);
}

function resolveStageTheme(canvas, options) {
  const rootStyle = getComputedStyle(document.documentElement);
  const tokenPrimary = rootStyle.getPropertyValue('--ff-color-primary').trim();
  const tokenAccent = rootStyle.getPropertyValue('--ff-color-accent').trim();
  const tokenBg = rootStyle.getPropertyValue('--ff-color-bg').trim();
  const tokenSurface = rootStyle.getPropertyValue('--ff-color-surface').trim();

  const bgRgb = parseCssColorRgb(options.bgColor || canvas.dataset.ffBg || tokenBg, null) || readEffectiveBackgroundRgb(canvas);
  const lightMode = rgbLuminance(bgRgb) > 0.36 ? 1.0 : 0.0;
  const defaultC1 = lightMode > 0.5 ? [0.16, 0.36, 0.78] : [0.38, 0.68, 0.96];
  const defaultC2 = lightMode > 0.5 ? [0.08, 0.55, 0.48] : [0.24, 0.84, 0.72];

  const primaryStr = options.primaryColor || canvas.dataset.ffPrimary || canvas.dataset.primary || tokenPrimary;
  const accentStr = options.accentColor || canvas.dataset.ffAccent || canvas.dataset.accent || tokenAccent || primaryStr;
  const c1 = parseCssColorRgb(primaryStr, defaultC1) || defaultC1;
  const c2 = parseCssColorRgb(accentStr, defaultC2) || defaultC2;
  const surfFallback = lightMode > 0.5 ? [0.96, 0.96, 0.97] : [0.08, 0.1, 0.14];
  const surfaceRgb = parseCssColorRgb(tokenSurface, surfFallback) || surfFallback;

  return { c1, c2, bg: bgRgb, surface: surfaceRgb, lightMode };
}

${WEBGL_GLSL_HEADER_SRC}

function buildFragmentSource(preset, lowPower) {
  const marchSteps = lowPower ? 32 : 52;

${WEBGL_SDF_SHADER_CASES_SRC}

${WEBGL_EXTENDED_SHADER_CASES_SRC}

${WEBGL_FIELD_SHADER_CASES_SRC}
}

function compileProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function mountCanvas2dFallback(canvas, theme) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const w = Math.max(120, canvas.clientWidth || 320);
  const h = Math.max(120, canvas.clientHeight || 240);
  canvas.width = Math.min(1600, w);
  canvas.height = Math.min(1600, h);
  const toRgba = (rgb, a) => \`rgba(\${Math.round(rgb[0] * 255)},\${Math.round(rgb[1] * 255)},\${Math.round(rgb[2] * 255)},\${a})\`;
  const grad = ctx.createRadialGradient(w * 0.48, h * 0.44, 12, w * 0.5, h * 0.5, Math.max(w, h) * 0.56);
  grad.addColorStop(0, toRgba(theme.c2, theme.lightMode > 0.5 ? 0.28 : 0.46));
  grad.addColorStop(0.55, toRgba(theme.c1, theme.lightMode > 0.5 ? 0.16 : 0.30));
  grad.addColorStop(1, toRgba(theme.bg, 0.02));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  canvas.dataset.ffRenderer = 'canvas2d-fallback';
  return () => {};
}

const VALID_WEBGL_PRESETS = new Set([
  'beams',
  'prism',
  'aurora',
  'mesh',
  'cosmos',
  'ribbon',
  'rings',
  'liquid',
  'vortex',
  'silk',
]);

export function mountWebglStage(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const lowPower = isLowPowerDevice();
  const rawPreset = String(options.preset || 'beams').trim().toLowerCase();
  const preset = VALID_WEBGL_PRESETS.has(rawPreset) ? rawPreset : 'mesh';
  const rawMode = String(options.mode || canvas.dataset.ffMode || 'focal').trim().toLowerCase();
  const modeVal = rawMode === 'ambient' ? 1.0 : rawMode === 'accent' ? 2.0 : 0.0;
  const intensity = Math.max(0.12, Math.min(1.5, Number(options.intensity ?? canvas.dataset.ffIntensity ?? 1.0) || 1.0));
  const defaultSpeed = rawMode === 'ambient' ? 0.62 : 1.0;
  const speedScale = Math.max(0.1, Math.min(2.0, Number(options.speed ?? canvas.dataset.ffSpeed ?? defaultSpeed) || defaultSpeed));
  let theme = resolveStageTheme(canvas, options);

  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: !lowPower, powerPreference: 'low-power' }) ||
    canvas.getContext('experimental-webgl');
  if (!gl) return mountCanvas2dFallback(canvas, theme);

  const quadVs = 'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';
  const prog = compileProgram(gl, quadVs, buildFragmentSource(preset, lowPower));
  if (!prog) return mountCanvas2dFallback(canvas, theme);

  // Single-owner canvas seal: prevent duplicate inline scripts from hijacking [data-ff-webgl]
  try {
    Object.defineProperty(canvas, 'getContext', {
      value: () => null,
      configurable: true,
    });
  } catch (_sealErr) {
    // non-configurable canvas mock
  }

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  canvas.dataset.ffRenderer = 'webgl';
  canvas.dataset.ffPreset = preset;
  canvas.dataset.ffMode = rawMode;

  const locPos = gl.getAttribLocation(prog, 'aPos');
  const locTime = gl.getUniformLocation(prog, 'uTime');
  const locPtr = gl.getUniformLocation(prog, 'uPtr');
  const locOrbit = gl.getUniformLocation(prog, 'uOrbit');
  const locRes = gl.getUniformLocation(prog, 'uRes');
  const locAspect = gl.getUniformLocation(prog, 'uAspect');
  const locPulse = gl.getUniformLocation(prog, 'uPulse');
  const locScroll = gl.getUniformLocation(prog, 'uScroll');
  const locLight = gl.getUniformLocation(prog, 'uLightMode');
  const locMode = gl.getUniformLocation(prog, 'uMode');
  const locIntensity = gl.getUniformLocation(prog, 'uIntensity');
  const locC1 = gl.getUniformLocation(prog, 'uC1');
  const locC2 = gl.getUniformLocation(prog, 'uC2');
  const locBg = gl.getUniformLocation(prog, 'uBg');

  let cssW = 340;
  let cssH = 300;
  let cachedRect = null;
  const maxDpr = lowPower ? 1 : rawMode === 'ambient' ? 1.5 : 2;
  const syncSize = (w, h) => {
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    cssW = Math.max(120, Math.round(w || canvas.clientWidth || 340));
    cssH = Math.max(120, Math.round(h || canvas.clientHeight || 300));
    canvas.width = Math.min(2048, Math.round(cssW * dpr));
    canvas.height = Math.min(2048, Math.round(cssH * dpr));
    cachedRect = null;
  };
  syncSize(canvas.clientWidth, canvas.clientHeight);
  const ro =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          const box = entries[0]?.contentRect;
          if (box) syncSize(box.width, box.height);
        })
      : null;
  ro?.observe(canvas);

  // Smooth spring-damped interaction & color state
  let targetPtrX = 0;
  let targetPtrY = 0;
  let curPtrX = 0;
  let curPtrY = 0;
  let orbitX = 0;
  let orbitY = 0;
  let orbitVelX = 0;
  let orbitVelY = 0;
  let dragging = false;
  let lastDragX = 0;
  let lastDragY = 0;
  let pulseEnergy = 0;
  let scrollPhase = 0;

  let curC1 = [...theme.c1];
  let curC2 = [...theme.c2];
  let curBg = [...theme.bg];
  let curLight = theme.lightMode;
  let targetC1 = [...theme.c1];
  let targetC2 = [...theme.c2];
  let targetBg = [...theme.bg];
  let targetLight = theme.lightMode;

  let inView = true;
  let rafId = 0;
  let disposed = false;
  let lastFrameMs = 0;
  const minFrameInterval = lowPower ? 32 : 0;
  const t0 = performance.now();

  const lerp3 = (cur, dst, k) => {
    cur[0] += (dst[0] - cur[0]) * k;
    cur[1] += (dst[1] - cur[1]) * k;
    cur[2] += (dst[2] - cur[2]) * k;
  };

  const render = (now = performance.now()) => {
    rafId = 0;
    if (disposed) return;
    if (minFrameInterval > 0 && now - lastFrameMs < minFrameInterval) {
      if (!prefersReducedMotion() && inView && !document.hidden) rafId = requestAnimationFrame(render);
      return;
    }
    const dt = lastFrameMs > 0 ? Math.min(0.05, Math.max(0.004, (now - lastFrameMs) / 1000)) : 0.016;
    lastFrameMs = now;

    const smoothK = 1 - Math.exp(-dt * 6.0);
    curPtrX += (targetPtrX - curPtrX) * smoothK;
    curPtrY += (targetPtrY - curPtrY) * smoothK;
    if (!dragging) {
      orbitX += orbitVelX;
      orbitY += orbitVelY;
      orbitVelX *= Math.exp(-dt * 4.5);
      orbitVelY *= Math.exp(-dt * 4.5);
      orbitY = Math.max(-0.85, Math.min(0.85, orbitY));
    }
    pulseEnergy *= Math.exp(-dt * 2.8);
    if (pulseEnergy < 0.002) pulseEnergy = 0;

    const colorK = 1 - Math.exp(-dt * 5.0);
    lerp3(curC1, targetC1, colorK);
    lerp3(curC2, targetC2, colorK);
    lerp3(curBg, targetBg, colorK);
    curLight += (targetLight - curLight) * colorK;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

    const sec = ((now - t0) / 1000) * speedScale;
    if (locTime) gl.uniform1f(locTime, sec);
    if (locPtr) gl.uniform2f(locPtr, curPtrX, curPtrY);
    if (locOrbit) gl.uniform2f(locOrbit, orbitX + curPtrX * 0.35, orbitY + curPtrY * 0.25);
    if (locRes) gl.uniform2f(locRes, canvas.width, canvas.height);
    if (locAspect) gl.uniform1f(locAspect, cssW / Math.max(1, cssH));
    if (locPulse) gl.uniform1f(locPulse, pulseEnergy);
    if (locScroll) gl.uniform1f(locScroll, scrollPhase);
    if (locLight) gl.uniform1f(locLight, curLight);
    if (locMode) gl.uniform1f(locMode, modeVal);
    if (locIntensity) gl.uniform1f(locIntensity, intensity);
    if (locC1) gl.uniform3fv(locC1, curC1);
    if (locC2) gl.uniform3fv(locC2, curC2);
    if (locBg) gl.uniform3fv(locBg, curBg);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (!prefersReducedMotion() && inView && !document.hidden) rafId = requestAnimationFrame(render);
  };

  const schedule = () => {
    if (!disposed && !rafId && inView && !document.hidden) rafId = requestAnimationFrame(render);
  };
  const onEnter = () => {
    cachedRect = canvas.getBoundingClientRect();
  };
  const onLeave = () => {
    targetPtrX = 0;
    targetPtrY = 0;
    dragging = false;
  };
  const onDown = (e) => {
    if (rawMode === 'ambient') return;
    dragging = true;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    pulseEnergy = Math.min(1.2, pulseEnergy + 0.85);
    schedule();
  };
  const onUp = () => {
    dragging = false;
  };
  const onMove = (e) => {
    const r = cachedRect || (cachedRect = canvas.getBoundingClientRect());
    if (r.width > 0 && r.height > 0) {
      targetPtrX = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
      targetPtrY = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
    }
    if (dragging) {
      const dx = (e.clientX - lastDragX) * 0.008;
      const dy = (e.clientY - lastDragY) * 0.006;
      orbitX += dx;
      orbitY = Math.max(-0.85, Math.min(0.85, orbitY + dy));
      orbitVelX = dx * 0.85;
      orbitVelY = dy * 0.85;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
    }
  };
  const onWindowMoveAmbient = (e) => {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    targetPtrX = Math.max(-1, Math.min(1, (e.clientX / vw - 0.5) * 2));
    targetPtrY = Math.max(-1, Math.min(1, (e.clientY / vh - 0.5) * 2));
  };
  const onScroll = () => {
    const maxS = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    scrollPhase = Math.max(0, Math.min(1, window.scrollY / maxS));
  };
  const onStagePulse = (e) => {
    const detail = e?.detail || {};
    pulseEnergy = Math.min(1.25, pulseEnergy + Number(detail.intensity ?? 0.72));
    if (detail.primaryColor) {
      const p = parseCssColorRgb(detail.primaryColor, null);
      if (p) targetC1 = p;
    }
    if (detail.accentColor) {
      const a = parseCssColorRgb(detail.accentColor, null);
      if (a) targetC2 = a;
    }
    if (typeof detail.spin === 'number') orbitVelX += detail.spin;
    schedule();
  };

  const themeObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          const next = resolveStageTheme(canvas, options);
          targetC1 = [...next.c1];
          targetC2 = [...next.c2];
          targetBg = [...next.bg];
          targetLight = next.lightMode;
          schedule();
        })
      : null;
  themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });

  if (rawMode === 'ambient') {
    window.addEventListener('pointermove', onWindowMoveAmbient, { passive: true });
  } else {
    canvas.addEventListener('pointerenter', onEnter, { passive: true });
    canvas.addEventListener('pointerleave', onLeave, { passive: true });
    canvas.addEventListener('pointerdown', onDown, { passive: true });
    canvas.addEventListener('pointermove', onMove, { passive: true });
  }
  window.addEventListener('pointerup', onUp, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('ff:stage-pulse', onStagePulse, { passive: true });
  document.addEventListener('visibilitychange', schedule);
  const io = new IntersectionObserver((entries) => {
    inView = Boolean(entries[0]?.isIntersecting);
    if (inView) schedule();
  });
  io.observe(canvas);
  const cancelIdle = schedulePostPaint(() => render(performance.now()));

  return () => {
    disposed = true;
    cancelIdle();
    if (rafId) cancelAnimationFrame(rafId);
    ro?.disconnect();
    themeObserver?.disconnect();
    if (rawMode === 'ambient') {
      window.removeEventListener('pointermove', onWindowMoveAmbient);
    } else {
      canvas.removeEventListener('pointerenter', onEnter);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
    }
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('ff:stage-pulse', onStagePulse);
    document.removeEventListener('visibilitychange', schedule);
    io.disconnect();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  };
}
`;
}
