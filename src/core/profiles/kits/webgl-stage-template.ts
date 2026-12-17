/**
 * World-Class Zero-Dependency WebGL 1.0 Studio PBR, Atmospheric Beams & Volumetric 3D Stage Runtime (`public/webgl-stage.js`).
 *
 * Inspired by Stripe, Linear, Apple, Paper Shaders (@paper-design/shaders), Lusion, Unicorn Studio & Active Theory:
 *  - True 2D/3D Ashima Simplex Noise (zero blocky value-noise grid artifacts).
 *  - Analytical Photographic Softbox Studio HDRI with negative-fill horizon bands + RGB chromatic dispersion.
 *  - Sub-pixel Cone-Traced Analytical Silhouette Anti-Aliasing on all raymarched SDF sculptures (zero jagged edges!).
 *  - Integration-Modality Aware (`data-ff-mode="ambient|accent|focal"`, `data-ff-intensity`, `data-ff-speed`):
 *      - `ambient`: whisper-quiet atmospheric backdrop behind hero/CTA copy (Stripe / Linear / Raycast style).
 *      - `accent`: refined embedded surface material inside a relevant Bento card or banner.
 *      - `focal`: full studio-lit interactive centerpiece with drag orbit, scroll depth & `ff:stage-pulse` causality.
 *  - Auto-syncs with page `:root` design tokens (`--ff-color-bg/surface/primary/accent`) & Light/Dark polarity.
 *  - P0 Performance: `DPR <= 2` (1.5 on heavy full-bleed ambient), `ResizeObserver` caching, `IntersectionObserver`
 *    0% off-screen GPU sleep, `prefers-reduced-motion` crisp static render, Canvas 2D graceful fallback.
 */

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

const GLSL_HEADER = \`#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform float uTime;
uniform vec2 uPtr;
uniform vec2 uOrbit;
uniform vec2 uRes;
uniform float uAspect;
uniform float uPulse;
uniform float uScroll;
uniform float uLightMode;
uniform float uMode;
uniform float uIntensity;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uBg;

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Ashima 2D Simplex Noise (artifact-free organic smoothness)
vec3 mod289v3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289v2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute3(vec3 x) { return mod289v3(((x * 34.0) + 1.0) * x); }

float snoise2(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289v2(i);
  vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float fbmSimplex(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * (snoise2(p) * 0.5 + 0.5);
    p = m * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

float fresnelSchlick(float cosTheta, float f0) {
  return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Photographic Studio Softbox HDRI (Paper Shaders / Apple Product Studio Lighting)
vec3 studioEnvPro(vec3 r, vec3 c1, vec3 c2, vec3 bg, float lightMode) {
  vec3 dir = normalize(r);
  float up = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  // Crisp negative-fill horizon band for authentic chrome/glass contrast
  float horizonDip = 1.0 - 0.68 * exp(-abs(dir.y + 0.06) * 8.5);
  vec3 darkBase = mix(bg * 0.42, mix(bg, c1, 0.14) + vec3(0.05, 0.06, 0.09), pow(up, 1.35)) * horizonDip;
  vec3 lightBase = mix(vec3(0.76, 0.78, 0.82), vec3(0.99, 0.995, 1.0), pow(up, 0.8)) * mix(0.72, 1.0, horizonDip);
  vec3 env = mix(darkBase, lightBase, lightMode);

  // 1. Razor-crisp overhead architectural softbox strip
  float box1 = smoothstep(0.70, 0.90, dot(dir, normalize(vec3(0.28, 0.86, 0.42))));
  // 2. Sculpted left rim light bar (brand primary)
  float box2 = smoothstep(0.74, 0.93, dot(dir, normalize(vec3(-0.82, 0.24, 0.52))));
  // 3. Lower-right counter bounce strip (brand accent)
  float box3 = smoothstep(0.72, 0.92, dot(dir, normalize(vec3(0.64, -0.46, 0.61))));
  // 4. Fine studio light-tube reflection stripe (gives Paper Shaders chrome crispness)
  float tube = exp(-pow((dir.y - 0.34 - 0.18 * dir.x) * 14.0, 2.0)) * smoothstep(-0.2, 0.75, dir.z);

  env += vec3(1.0, 0.992, 0.98) * (box1 * mix(1.85, 1.25, lightMode) + tube * mix(0.85, 0.55, lightMode));
  env += mix(c1, vec3(1.0), lightMode * 0.32) * box2 * mix(1.25, 0.78, lightMode);
  env += mix(c2, c1, 0.35) * box3 * mix(0.88, 0.52, lightMode);
  return env;
}

// 3-Channel RGB Prismatic Dispersion Sampling (subtle authentic optical chrome/glass fringing)
vec3 studioEnvDispersed(vec3 rd, vec3 n, float spread, vec3 c1, vec3 c2, vec3 bg, float lightMode) {
  vec3 rR = reflect(rd, normalize(n + vec3(spread, spread * 0.35, 0.0)));
  vec3 rG = reflect(rd, n);
  vec3 rB = reflect(rd, normalize(n - vec3(spread, -spread * 0.35, 0.0)));
  float chR = studioEnvPro(rR, c1, c2, bg, lightMode).r;
  float chG = studioEnvPro(rG, c1, c2, bg, lightMode).g;
  float chB = studioEnvPro(rB, c1, c2, bg, lightMode).b;
  return vec3(chR, chG, chB);
}

float ditherGrain(vec2 fragCoord) {
  return (hash21(fragCoord) - 0.5) * 0.014;
}

float modeAlphaScale() {
  // uMode: 0.0 = focal, 1.0 = ambient backdrop, 2.0 = embedded card accent
  float amb = step(0.5, uMode) * step(uMode, 1.5);
  float acc = step(1.5, uMode);
  float base = 1.0 - amb * mix(0.32, 0.44, uLightMode) - acc * 0.12;
  return clamp(base * uIntensity, 0.08, 1.35);
}
\`;

function buildFragmentSource(preset, lowPower) {
  const marchSteps = lowPower ? 32 : 52;

  if (preset === 'beams') {
    // Linear / Vercel / Raycast Wide Architectural Volumetric Light Shafts
    return GLSL_HEADER + \`
void main() {
  vec2 uv = vUv;
  vec2 p = (uv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);

  // Broad angled architectural shafts sweeping gracefully across the upper canvas
  vec2 origin = vec2(-0.35 + uPtr.x * 0.16, 1.55 - uPtr.y * 0.08);
  vec2 rel = p - origin;
  float ang = atan(rel.x, -rel.y);
  float rad = length(rel);

  float t = uTime * 0.16;
  float n1 = snoise2(vec2(ang * 2.4 + t * 0.35, rad * 0.35 - t * 0.22));
  float n2 = snoise2(vec2(ang * 5.2 - t * 0.24, rad * 0.65 - t * 0.34));
  float broadCone = exp(-pow((ang - 0.18) * 0.88, 2.0));
  float shafts = pow(clamp(0.56 + 0.30 * n1 + 0.18 * n2, 0.0, 1.0), 1.65);
  float falloff = smoothstep(3.2, 0.25, rad) * smoothstep(-1.05, 0.45, p.y);
  float beam1 = broadCone * shafts * falloff;

  // Counter-angled soft accent wash from upper right
  vec2 rel2 = p - vec2(0.72 + uPtr.x * 0.10, 1.48);
  float ang2 = atan(rel2.x, -rel2.y);
  float cone2 = exp(-pow((ang2 + 0.32) * 1.05, 2.0));
  float n3 = snoise2(vec2(ang2 * 3.1 - t * 0.22, length(rel2) * 0.45 - t * 0.2));
  float beam2 = cone2 * pow(clamp(0.52 + 0.34 * n3, 0.0, 1.0), 1.8) * smoothstep(3.0, 0.25, length(rel2)) * 0.68;

  // Soft overhead horizon bloom (Linear/Vercel keynote glow)
  float horizonGlow = exp(-pow((p.x - 0.08) * 0.65, 2.0)) * exp(-pow((p.y - 0.92) * 1.45, 2.0)) * (0.62 + 0.24 * uPulse);

  // Whisper-subtle drifting optical motes inside light shafts
  vec2 mp = p * 3.4 + vec2(t * 0.12, -t * 0.24 - uScroll * 0.35);
  vec2 mid = floor(mp);
  vec2 mgv = fract(mp) - 0.5;
  float mrnd = hash21(mid);
  vec2 moff = (vec2(hash21(mid + 13.1), hash21(mid + 29.7)) - 0.5) * 0.64;
  float mote = smoothstep(0.048, 0.0, length(mgv - moff)) * step(0.72, mrnd) * (0.55 + 0.45 * sin(uTime * 1.6 + mrnd * 18.0)) * (beam1 + beam2) * 0.72;

  vec3 tint1 = mix(uC1, vec3(1.0), mix(0.20, 0.04, uLightMode));
  vec3 tint2 = mix(uC2, uC1, 0.35);
  vec3 darkCol = uBg * 0.12 + tint1 * (beam1 * 0.95 + horizonGlow * 0.78) + tint2 * (beam2 * 0.85) + vec3(1.0) * mote;
  vec3 lightCol = mix(uBg, tint1, clamp(beam1 * 0.44 + horizonGlow * 0.32, 0.0, 0.58)) + (tint2 - uBg) * beam2 * 0.34;

  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.78, 0.24, length(p * vec2(0.62, 0.84)));
  float rawAlpha = clamp((beam1 * 0.76 + beam2 * 0.58 + horizonGlow * 0.54 + mote) * edgeVig, 0.0, 0.90);
  gl_FragColor = vec4(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.92));
}\`;
  }

  if (preset === 'liquid') {
    // Paper Shaders / Lusion Liquid Chrome with Analytical Softbox Bands, RGB Dispersion & Cone-AA
    return GLSL_HEADER + \`
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
float mapLiquid(vec3 p, float t) {
  vec3 q = p;
  q.xz *= rot2(t * 0.20 + uOrbit.x * 1.15 + uScroll * 0.55);
  q.yz *= rot2(0.20 + uOrbit.y * 0.65);
  // Smooth organic sculptural displacement via layered harmonics
  float disp = sin(q.x * 3.4 + t * 0.95) * cos(q.y * 3.1 - t * 0.82) * sin(q.z * 2.8 + t * 0.65) * 0.048;
  float ripple = sin(length(q.xy) * 11.0 - t * 6.5) * 0.03 * uPulse;
  float d = length(q) - 0.60 + disp + ripple;

  vec3 b1 = vec3(0.44 * sin(t * 0.54), 0.32 * cos(t * 0.46), 0.24 * sin(t * 0.41));
  vec3 b2 = vec3(-0.42 * cos(t * 0.49), 0.36 * sin(t * 0.61), -0.26 * cos(t * 0.51));
  vec3 b3 = vec3(0.22 * cos(t * 0.68), -0.42 * sin(t * 0.48), 0.32 * cos(t * 0.39));
  vec3 ptrLobe = vec3(uPtr.x * 0.44, -uPtr.y * 0.38, 0.26);
  d = smin(d, length(q - b1) - 0.33, 0.40);
  d = smin(d, length(q - b2) - 0.30, 0.40);
  d = smin(d, length(q - b3) - 0.26, 0.36);
  d = smin(d, length(q - ptrLobe) - 0.22, 0.36);
  return d * 0.88;
}
vec3 calcLiquidNormal(vec3 p, float t) {
  vec2 e = vec2(0.0045, 0.0);
  return normalize(vec3(
    mapLiquid(p + e.xyy, t) - mapLiquid(p - e.xyy, t),
    mapLiquid(p + e.yxy, t) - mapLiquid(p - e.yxy, t),
    mapLiquid(p + e.yyx, t) - mapLiquid(p - e.yyx, t)
  ));
}
vec3 shadeLiquid(vec3 pos, vec3 rd, float t) {
  vec3 n = calcLiquidNormal(pos, t);
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);
  float fres = fresnelSchlick(ndv, 0.14);
  float ao = clamp(mapLiquid(pos + n * 0.16, t) / 0.16, 0.35, 1.0);

  // Dispersed photographic studio softbox reflection (Paper Shaders liquid chrome look)
  vec3 env = studioEnvDispersed(rd, n, 0.032 + 0.028 * fres, uC1, uC2, uBg, uLightMode);
  vec3 lKey = normalize(vec3(0.52 + uPtr.x * 0.45, 0.84 - uPtr.y * 0.32, 0.74));
  vec3 hKey = normalize(lKey + v);
  float diff = max(dot(n, lKey), 0.0);
  float spec = pow(max(dot(n, hKey), 0.0), 86.0);

  float iridPhase = clamp(0.5 + 0.5 * sin(ndv * 5.2 + dot(n, vec3(1.6, 2.2, 1.2)) + t * 0.38), 0.0, 1.0);
  vec3 brandSheen = mix(uC1, uC2, iridPhase);
  vec3 darkMat = env * (0.86 + 0.14 * ao) + brandSheen * (0.08 + 0.22 * diff + 0.78 * fres);
  vec3 lightMat = mix(vec3(0.56, 0.60, 0.68), env * 1.05, 0.78) * (0.76 + 0.24 * ao) + brandSheen * (0.14 + 0.72 * fres);
  vec3 col = mix(darkMat, lightMat, uLightMode);
  col += vec3(1.0) * spec * mix(1.05, 0.75, uLightMode);
  col += brandSheen * uPulse * 0.32 * fres;
  return acesToneMap(col) + ditherGrain(gl_FragCoord.xy);
}
void main() {
  vec2 uv = (vUv - 0.5) * 2.0;
  uv.x *= max(uAspect, 0.62);
  vec3 ro = vec3(0.0, 0.0, 2.65);
  vec3 rd = normalize(vec3(uv, -2.05));
  float pxAngle = 2.0 / max(uRes.y * 2.05, 240.0);

  float dist = 0.0;
  bool hit = false;
  vec3 pos = ro;
  float minCone = 1e5;
  vec3 closestPos = ro;
  for (int i = 0; i < \${marchSteps}; i++) {
    pos = ro + rd * dist;
    float h = mapLiquid(pos, uTime);
    if (h < 0.0018) { hit = true; break; }
    float cone = h / max(dist * pxAngle, 0.0001);
    if (cone < minCone) { minCone = cone; closestPos = pos; }
    dist += h;
    if (dist > 4.8) break;
  }

  // Soft studio ambient aura & grounded contact shadow underneath
  float bgAura = smoothstep(1.36, 0.06, length(uv));
  float floorShadow = exp(-pow((uv.x) * 1.65, 2.0) - pow((uv.y + 0.78) * 5.8, 2.0));
  vec3 auraCol = mix(uC1, uC2, 0.5 + 0.45 * uv.x);
  vec3 bgCol = mix(mix(uBg, auraCol, 0.52), uBg * 0.72, floorShadow * mix(0.25, 0.48, uLightMode));
  float bgAlpha = clamp(bgAura * mix(0.18, 0.12, uLightMode) + floorShadow * mix(0.14, 0.16, uLightMode), 0.0, 0.42);

  if (hit) {
    vec3 col = shadeLiquid(pos, rd, uTime);
    gl_FragColor = vec4(col, clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadeLiquid(closestPos, rd, uTime);
    vec3 outCol = mix(bgCol, edgeCol, cov);
    float outAlpha = mix(bgAlpha, 0.99, cov);
    gl_FragColor = vec4(outCol, clamp(outAlpha * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = vec4(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
}\`;
  }

  if (preset === 'prism') {
    // Apple Vision Pro / Spline Sculpted Optical Refractive Glass Crystal + Fluted Facets + Cone-AA
    return GLSL_HEADER + \`
float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}
float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xz) - t.x, p.y);
  return length(q) - t.y;
}
vec2 mapPrism(vec3 p, float t) {
  vec3 q = p;
  q.y -= sin(t * 0.75) * 0.04;
  q.xz *= rot2(t * 0.22 + uOrbit.x * 1.15 + uScroll * 0.5);
  q.yz *= rot2(0.36 + uOrbit.y * 0.6);
  // Smoothly beveled fluted optical crystal lens (never flat-shaded harsh white planes)
  float flutes = 0.016 * sin(atan(q.z, q.x) * 8.0) * smoothstep(0.75, 0.1, abs(q.y));
  float lens = sdRoundBox(q, vec3(0.36, 0.54, 0.36), 0.24) + flutes;
  float bevel = length(q * vec3(1.0, 0.78, 1.0)) - 0.66;
  float crystal = max(lens, bevel) * 0.85;
  // Precision machined slender orbital halo
  vec3 r1 = p;
  r1.xz *= rot2(-t * 0.28 + uOrbit.x * 0.75);
  r1.xy *= rot2(0.58 + uOrbit.y * 0.42);
  float ring = sdTorus(r1, vec2(1.00, 0.017 + 0.005 * uPulse));
  return crystal < ring ? vec2(crystal, 1.0) : vec2(ring, 2.0);
}
vec3 shadePrism(vec3 pos, vec3 rd, float matId, float t) {
  vec2 e = vec2(0.0038, 0.0);
  vec3 n = normalize(vec3(
    mapPrism(pos + e.xyy, t).x - mapPrism(pos - e.xyy, t).x,
    mapPrism(pos + e.yxy, t).x - mapPrism(pos - e.yxy, t).x,
    mapPrism(pos + e.yyx, t).x - mapPrism(pos - e.yyx, t).x
  ));
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);
  float fres = fresnelSchlick(ndv, 0.09);
  vec3 dispRefl = studioEnvDispersed(rd, n, 0.042 + 0.032 * fres, uC1, uC2, uBg, uLightMode);
  vec3 lKey = normalize(vec3(0.56 + uPtr.x * 0.42, 0.84 - uPtr.y * 0.32, 0.78));
  float spec = pow(max(dot(n, normalize(lKey + v)), 0.0), 88.0);

  vec3 col;
  if (matId < 1.5) {
    // True refractive optical glass with smooth chromatic internal caustics
    vec3 refrR = refract(rd, n, 0.68);
    vec3 refrG = refract(rd, n, 0.72);
    vec3 refrB = refract(rd, n, 0.76);
    float coreGlow = exp(-2.0 * length(pos.xy));
    vec3 caustic = vec3(
      mix(uC1.r, uC2.r, clamp(0.5 + 0.58 * refrR.y, 0.0, 1.0)),
      mix(uC1.g, uC2.g, clamp(0.5 + 0.58 * refrG.y, 0.0, 1.0)),
      mix(uC1.b, uC2.b, clamp(0.5 + 0.58 * refrB.y, 0.0, 1.0))
    ) * (0.38 + 0.78 * coreGlow);
    vec3 darkGlass = mix(caustic * 0.74, dispRefl * 0.92, 0.34 + 0.60 * fres);
    vec3 lightGlass = mix(mix(vec3(0.76, 0.82, 0.92), caustic, 0.42), dispRefl, 0.42 + 0.48 * fres);
    col = mix(darkGlass, lightGlass, uLightMode) + vec3(1.0) * spec * mix(0.95, 0.72, uLightMode) + mix(uC1, uC2, 0.5) * (0.28 + 0.35 * uPulse) * fres;
  } else {
    vec3 metal = mix(mix(uC1, vec3(0.92), 0.45), mix(uC1, vec3(0.28), 0.42), uLightMode);
    col = dispRefl * 0.72 + metal * (0.32 + 0.55 * fres) + vec3(1.0) * spec * 0.88;
  }
  return acesToneMap(col) + ditherGrain(gl_FragCoord.xy);
}
void main() {
  vec2 uv = (vUv - 0.5) * 2.0;
  uv.x *= max(uAspect, 0.62);
  vec3 ro = vec3(0.0, 0.0, 2.75);
  vec3 rd = normalize(vec3(uv, -2.10));
  float pxAngle = 2.0 / max(uRes.y * 2.10, 240.0);

  float dist = 0.0;
  float matId = 0.0;
  vec3 pos = ro;
  float minCone = 1e5;
  vec3 closestPos = ro;
  float closestMat = 1.0;
  for (int i = 0; i < \${marchSteps}; i++) {
    pos = ro + rd * dist;
    vec2 res = mapPrism(pos, uTime);
    if (res.x < 0.0018) { matId = res.y; break; }
    float cone = res.x / max(dist * pxAngle, 0.0001);
    if (cone < minCone) { minCone = cone; closestPos = pos; closestMat = res.y; }
    dist += res.x * 0.92;
    if (dist > 5.0) break;
  }

  float aura = smoothstep(1.32, 0.08, length(uv));
  vec3 bgCol = mix(uBg, mix(uC1, uC2, 0.45 + 0.35 * uv.y), 0.52);
  float bgAlpha = aura * mix(0.18, 0.12, uLightMode);

  if (matId > 0.5) {
    gl_FragColor = vec4(shadePrism(pos, rd, matId, uTime), clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadePrism(closestPos, rd, closestMat, uTime);
    gl_FragColor = vec4(mix(bgCol, edgeCol, cov), clamp(mix(bgAlpha, 0.99, cov) * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = vec4(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
}\`;
  }

  if (preset === 'rings') {
    // Apple Watch Ultra / Braun Machined Brushed Titanium Gyroscope Rings + Cone-AA
    return GLSL_HEADER + \`
float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xz) - t.x, p.y);
  return length(q) - t.y;
}
vec2 mapRings(vec3 p, float t) {
  vec3 base = p;
  base.xz *= rot2(uOrbit.x * 0.95 + uScroll * 0.5);
  base.yz *= rot2(0.32 + uOrbit.y * 0.6);

  vec3 p1 = base;
  p1.xy *= rot2(0.34 + t * 0.20);
  p1.yz *= rot2(0.42);
  float r1 = sdTorus(p1, vec2(0.96, 0.048));

  vec3 p2 = base;
  p2.xz *= rot2(-t * 0.27);
  p2.xy *= rot2(-0.68 + 0.12 * sin(t * 0.38));
  float r2 = sdTorus(p2, vec2(0.71, 0.040));

  vec3 p3 = base;
  p3.yz *= rot2(t * 0.34 + 0.5);
  p3.xz *= rot2(0.75);
  float r3 = sdTorus(p3, vec2(0.47, 0.032));

  float core = length(base) - (0.20 + 0.012 * sin(t * 2.0) + 0.022 * uPulse);
  float ringsMin = min(r1, min(r2, r3));
  return core < ringsMin ? vec2(core, 2.0) : vec2(ringsMin, 1.0);
}
vec3 shadeRings(vec3 pos, vec3 rd, float matId, float t) {
  vec2 e = vec2(0.0038, 0.0);
  vec3 n = normalize(vec3(
    mapRings(pos + e.xyy, t).x - mapRings(pos - e.xyy, t).x,
    mapRings(pos + e.yxy, t).x - mapRings(pos - e.yxy, t).x,
    mapRings(pos + e.yyx, t).x - mapRings(pos - e.yyx, t).x
  ));
  float ao = clamp(mapRings(pos + n * 0.14, t).x / 0.14, 0.26, 1.0);
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);
  float fres = fresnelSchlick(ndv, 0.16);
  // Subtle micro-brushed titanium radial groove modulation
  float brush = 0.94 + 0.06 * sin(atan(pos.z, pos.x) * 48.0 + pos.y * 60.0);
  vec3 env = studioEnvPro(reflect(rd, n), uC1, uC2, uBg, uLightMode) * brush;
  vec3 lKey = normalize(vec3(0.45 + uPtr.x * 0.4, 0.90 - uPtr.y * 0.3, 0.74));
  float diff = max(dot(n, lKey), 0.0);
  float spec = pow(max(dot(n, normalize(lKey + v)), 0.0), 72.0);
  vec3 col;
  if (matId < 1.5) {
    vec3 darkMetal = mix(vec3(0.10, 0.11, 0.14), env, 0.76) * (0.58 + 0.42 * diff) + mix(uC1, uC2, 0.4) * fres * 0.56;
    vec3 lightMetal = mix(vec3(0.84, 0.85, 0.88), env, 0.58) * (0.72 + 0.28 * diff) + uC1 * fres * 0.42;
    col = mix(darkMetal, lightMetal, uLightMode) * ao + vec3(1.0) * spec * mix(0.95, 0.65, uLightMode);
  } else {
    vec3 coreTint = mix(uC1, uC2, 0.5 + 0.5 * n.y);
    col = mix(coreTint * (0.42 + 0.65 * diff), env, 0.38 + 0.48 * fres) + coreTint * (0.42 + 0.55 * uPulse) * fres + vec3(1.0) * spec;
  }
  return acesToneMap(col) + ditherGrain(gl_FragCoord.xy);
}
void main() {
  vec2 uv = (vUv - 0.5) * 2.0;
  uv.x *= max(uAspect, 0.62);
  vec3 ro = vec3(0.0, 0.0, 2.75);
  vec3 rd = normalize(vec3(uv, -2.10));
  float pxAngle = 2.0 / max(uRes.y * 2.10, 240.0);

  float dist = 0.0;
  float matId = 0.0;
  vec3 pos = ro;
  float minCone = 1e5;
  vec3 closestPos = ro;
  float closestMat = 1.0;
  for (int i = 0; i < \${marchSteps}; i++) {
    pos = ro + rd * dist;
    vec2 res = mapRings(pos, uTime);
    if (res.x < 0.0018) { matId = res.y; break; }
    float cone = res.x / max(dist * pxAngle, 0.0001);
    if (cone < minCone) { minCone = cone; closestPos = pos; closestMat = res.y; }
    dist += res.x * 0.92;
    if (dist > 5.0) break;
  }

  float aura = smoothstep(1.26, 0.05, length(uv));
  vec3 bgCol = mix(uBg, mix(uC1, uC2, 0.5), 0.46);
  float bgAlpha = aura * mix(0.15, 0.10, uLightMode);

  if (matId > 0.5) {
    gl_FragColor = vec4(shadeRings(pos, rd, matId, uTime), clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadeRings(closestPos, rd, closestMat, uTime);
    gl_FragColor = vec4(mix(bgCol, edgeCol, cov), clamp(mix(bgAlpha, 0.99, cov) * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = vec4(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
}\`;
  }

  if (preset === 'vortex') {
    // Sculpted Helical Iridescent Glass Torus + Cone-AA
    return GLSL_HEADER + \`
float mapVortex(vec3 p, float t) {
  vec3 q = p;
  q.xz *= rot2(t * 0.22 + uOrbit.x * 1.1 + uScroll * 0.5);
  q.yz *= rot2(0.46 + uOrbit.y * 0.6);
  float ang = atan(q.z, q.x);
  vec2 tr = vec2(length(q.xz) - 0.76, q.y);
  tr *= rot2(ang * 2.0 + t * 0.65);
  float flute = 0.04 * sin(ang * 4.0 - t * 1.4);
  vec2 box = abs(tr) - vec2(0.15 + flute * 0.45, 0.075);
  float d = length(max(box, 0.0)) + min(max(box.x, box.y), 0.0) - 0.068;
  return d * 0.72;
}
vec3 shadeVortex(vec3 pos, vec3 rd, float t) {
  vec2 e = vec2(0.0045, 0.0);
  vec3 n = normalize(vec3(
    mapVortex(pos + e.xyy, t) - mapVortex(pos - e.xyy, t),
    mapVortex(pos + e.yxy, t) - mapVortex(pos - e.yxy, t),
    mapVortex(pos + e.yyx, t) - mapVortex(pos - e.yyx, t)
  ));
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);
  float fres = fresnelSchlick(ndv, 0.11);
  vec3 env = studioEnvDispersed(rd, n, 0.03 + 0.025 * fres, uC1, uC2, uBg, uLightMode);
  float stripe = 0.5 + 0.5 * sin(atan(pos.z, pos.x) * 6.0 + pos.y * 9.0 - t * 1.9);
  float filament = smoothstep(0.76, 0.99, stripe);
  vec3 energyCol = mix(uC1, uC2, 0.5 + 0.5 * sin(atan(pos.z, pos.x) + t * 0.45));
  vec3 lKey = normalize(vec3(0.5 + uPtr.x * 0.4, 0.85 - uPtr.y * 0.3, 0.75));
  float spec = pow(max(dot(n, normalize(lKey + v)), 0.0), 68.0);
  vec3 darkV = mix(env * 0.78, energyCol, 0.20 + 0.36 * filament) + energyCol * fres * 0.85;
  vec3 lightV = mix(mix(vec3(0.94, 0.95, 0.98), env, 0.65), energyCol, 0.22 + 0.26 * filament) + energyCol * fres * 0.58;
  vec3 col = mix(darkV, lightV, uLightMode) + vec3(1.0) * spec * 0.95 + energyCol * uPulse * 0.32 * fres;
  return acesToneMap(col) + ditherGrain(gl_FragCoord.xy);
}
void main() {
  vec2 uv = (vUv - 0.5) * 2.0;
  uv.x *= max(uAspect, 0.62);
  vec3 ro = vec3(0.0, 0.0, 2.75);
  vec3 rd = normalize(vec3(uv, -2.05));
  float pxAngle = 2.0 / max(uRes.y * 2.05, 240.0);

  float dist = 0.0;
  bool hit = false;
  vec3 pos = ro;
  float minCone = 1e5;
  vec3 closestPos = ro;
  for (int i = 0; i < \${marchSteps}; i++) {
    pos = ro + rd * dist;
    float h = mapVortex(pos, uTime);
    if (h < 0.002) { hit = true; break; }
    float cone = h / max(dist * pxAngle, 0.0001);
    if (cone < minCone) { minCone = cone; closestPos = pos; }
    dist += h;
    if (dist > 4.9) break;
  }

  float aura = smoothstep(1.3, 0.08, length(uv));
  vec3 bgCol = mix(uBg, mix(uC1, uC2, 0.5), 0.5);
  float bgAlpha = aura * mix(0.16, 0.11, uLightMode);

  if (hit) {
    gl_FragColor = vec4(shadeVortex(pos, rd, uTime), clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadeVortex(closestPos, rd, uTime);
    gl_FragColor = vec4(mix(bgCol, edgeCol, cov), clamp(mix(bgAlpha, 0.99, cov) * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = vec4(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
}\`;
  }

  if (preset === 'ribbon') {
    // Vercel / Active Theory 3D Perspective Luminous Dot-Matrix & Smooth Topographic Wave Field
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);

  float z = 1.42 / max(0.28, 1.08 - p.y * 0.72);
  vec2 g = vec2(p.x * z * 0.76, z * 0.70 - uTime * 0.24 - uScroll * 0.75);
  vec2 ptrShift = vec2(uPtr.x * 0.32, -uPtr.y * 0.22);

  // Smooth Simplex-driven undulating terrain height
  float n1 = snoise2(g * 0.58 + ptrShift + vec2(uTime * 0.08, 0.0));
  float n2 = snoise2(g * 1.25 - vec2(0.0, uTime * 0.12));
  float wave = n1 * 0.66 + n2 * 0.34 + uPulse * 0.24 * exp(-length(p) * 1.8);

  // Architectural dot-matrix lattice riding the Simplex wave
  vec2 gridUv = g * 5.2 + vec2(0.0, wave * 0.85);
  vec2 cell = fract(gridUv) - 0.5;
  float dotDist = length(cell);
  float dotSize = mix(0.11, 0.21, clamp(0.5 + 0.5 * wave, 0.0, 1.0));
  float dots = 1.0 - smoothstep(dotSize * 0.45, dotSize * 1.35, dotDist);

  // Subtle translucent silky elevation contour
  float majorIso = abs(fract(wave * 2.5) - 0.5);
  float contour = (1.0 - smoothstep(0.014, 0.065, majorIso)) * 0.55;

  // Gentle luminous scan wave
  float scan = exp(-pow((vUv.x - fract(uTime * 0.09 + 0.2)) * 4.2, 2.0));
  float depthFade = smoothstep(4.2, 0.82, z) * smoothstep(-0.98, 0.32, p.y);
  float edgeVig = smoothstep(1.42, 0.22, length(p * vec2(0.74, 0.92)));

  vec3 tint = mix(uC1, uC2, clamp(0.5 + 0.5 * wave, 0.0, 1.0));
  float lum = dots * 0.82 + contour * 0.52 + scan * (dots + contour) * 0.42;

  vec3 darkFill = mix(uBg, tint * 0.24, smoothstep(-0.35, 0.85, wave) * 0.48);
  vec3 darkCol = darkFill + mix(tint, vec3(1.0), 0.25 * scan) * lum;
  vec3 lightFill = mix(uBg, mix(uBg, tint, 0.12), smoothstep(-0.3, 0.85, wave));
  vec3 lightCol = mix(lightFill, tint, clamp(lum * 0.72, 0.0, 0.88));

  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float alpha = clamp((0.20 + lum * 0.72) * depthFade * edgeVig * modeAlphaScale(), 0.0, 0.95);
  gl_FragColor = vec4(col, alpha);
}\`;
  }

  if (preset === 'silk') {
    // Atelier / Private Wealth Simplex-Draped Anisotropic Liquid Satin
    return GLSL_HEADER + \`
float silkHeight(vec2 p, float t) {
  vec2 q = p * 1.38 + uPtr * 0.18;
  float w1 = snoise2(q + vec2(t * 0.11, -t * 0.09));
  float w2 = snoise2(q * 1.45 + vec2(w1 * 1.15 - t * 0.07, w1 * 0.85 + t * 0.09));
  float fold = sin((p.x * 2.15 + p.y * 1.15 + w2 * 2.35) - t * 0.30) * 0.5 + 0.5;
  return w2 * 0.52 + pow(fold, 1.45) * 0.46 + uPulse * 0.12 * exp(-length(p) * 1.5);
}
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);
  float h = silkHeight(p, uTime);
  vec2 eps = vec2(0.014, 0.0);
  float hx = silkHeight(p + eps.xy, uTime) - silkHeight(p - eps.xy, uTime);
  float hy = silkHeight(p + eps.yx, uTime) - silkHeight(p - eps.yx, uTime);
  vec3 n = normalize(vec3(-hx * 5.8, -hy * 5.8, 1.0));
  vec3 l1 = normalize(vec3(0.42 + uPtr.x * 0.5, 0.64 - uPtr.y * 0.42, 0.86));
  vec3 l2 = normalize(vec3(-0.68, -0.35, 0.64));
  vec3 v = vec3(0.0, 0.0, 1.0);
  float diff1 = max(dot(n, l1), 0.0);
  float diff2 = max(dot(n, l2), 0.0);
  float spec = pow(max(dot(n, normalize(l1 + v)), 0.0), 38.0);
  float sheen = pow(1.0 - max(dot(n, v), 0.0), 2.2);
  vec3 brand = mix(uC1, uC2, clamp(0.45 + h * 0.72, 0.0, 1.0));
  vec3 darkSilk = mix(uBg * 0.75, brand * 0.68, 0.22 + 0.58 * diff1) + brand * sheen * 0.72 + mix(brand, vec3(1.0), 0.58) * spec * 0.72 + uC2 * diff2 * 0.18;
  vec3 lightSilk = mix(uBg, mix(uBg, brand, 0.22), 0.32 + 0.45 * (1.0 - diff1)) + mix(brand, vec3(1.0), 0.65) * spec * 0.58 + brand * sheen * 0.26;
  vec3 col = acesToneMap(mix(darkSilk, lightSilk, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float vig = smoothstep(1.52, 0.18, length(p * vec2(0.78, 0.90)));
  gl_FragColor = vec4(col, clamp((0.36 + 0.58 * vig) * modeAlphaScale(), 0.0, 0.95));
}\`;
  }

  if (preset === 'aurora') {
    // Apple Pro Display Simplex Volumetric Optical Silk Curtains
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.68);
  vec2 sway = p + vec2(uPtr.x * 0.16, uPtr.y * 0.08);
  float acc = 0.0;
  vec3 colAcc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float speed = 0.18 + fi * 0.055;
    float wave = fbmSimplex(vec2(sway.x * (1.15 + fi * 0.36) + uTime * speed, fi * 1.9 + uScroll * 0.35));
    float ribbonY = (wave - 0.5) * 1.18 + (fi - 1.5) * 0.16;
    float distY = abs(sway.y - ribbonY);
    float curtain = exp(-distY * (3.4 + fi * 0.85)) * smoothstep(-0.92, 0.38, sway.y - ribbonY + 0.55);
    float rays = 0.80 + 0.20 * snoise2(vec2(sway.x * 6.5 + fi * 2.1 - uTime * 0.4, sway.y * 0.8));
    vec3 layerTint = mix(uC1, uC2, fi / 3.0);
    colAcc += layerTint * curtain * rays * (0.44 + 0.14 * uPulse);
    acc += curtain * 0.36;
  }
  float vig = smoothstep(1.52, 0.14, length(p * vec2(0.74, 0.92)));
  vec3 darkOut = uBg * 0.42 + colAcc * 1.22;
  vec3 lightOut = mix(uBg, mix(uC1, uC2, clamp(0.5 + 0.4 * p.x, 0.0, 1.0)), clamp(acc * 0.48, 0.0, 0.58));
  vec3 col = acesToneMap(mix(darkOut, lightOut, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  gl_FragColor = vec4(col, clamp((0.20 + acc * 0.78) * vig * modeAlphaScale(), 0.0, 0.94));
}\`;
  }

  if (preset === 'cosmos') {
    // True 3D Perspective Depth-of-Field Bokeh Starfield & Orbital Constellation
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.68);
  vec2 camShift = vec2(uPtr.x * 0.22 + uOrbit.x * 0.15, -uPtr.y * 0.18 + uOrbit.y * 0.12);
  vec3 starCol = vec3(0.0);
  float starAlpha = 0.0;

  // 5 true perspective depth planes sliding smoothly toward the camera
  for (int layer = 0; layer < 5; layer++) {
    float fl = float(layer);
    float depth = fract(fl * 0.2 + uTime * 0.032 + uScroll * 0.18);
    float persp = mix(6.8, 1.35, depth);
    float fade = smoothstep(0.0, 0.24, depth) * smoothstep(1.0, 0.78, depth);
    vec2 lp = (p - camShift * depth * 0.7) * persp;
    lp *= rot2(fl * 0.62 + uTime * 0.015);
    vec2 id = floor(lp);
    vec2 gv = fract(lp) - 0.5;
    float rnd = hash21(id + fl * 41.7);
    vec2 offs = (vec2(hash21(id * 1.7 + fl * 7.3), hash21(id * 2.3 + fl * 13.1)) - 0.5) * 0.76;
    float d = length(gv - offs);
    float bokehRadius = mix(0.024, 0.085, fract(rnd * 29.1)) * mix(0.65, 1.35, depth);
    float twinkle = 0.76 + 0.24 * sin(uTime * (1.2 + rnd * 2.2) + rnd * 14.0);
    float halo = exp(-d * d / max(0.0005, bokehRadius * bokehRadius * 3.8)) * 0.45;
    float coreDot = smoothstep(bokehRadius, bokehRadius * 0.22, d);
    float mask = step(0.56, rnd);
    vec3 tint = mix(mix(uC1, uC2, fract(rnd * 9.7)), vec3(1.0), mix(0.52, 0.05, uLightMode));
    starCol += tint * (coreDot + halo) * twinkle * mask * fade * 0.95;
    starAlpha += (coreDot + halo * 0.65) * mask * fade * 0.62;
  }

  // Subtle central orbital light-ring & nebular depth
  float core = exp(-dot(p, p) * 1.75);
  float ring = exp(-pow((length(p) - (0.64 + 0.04 * uPulse)) * 7.5, 2.0)) * 0.28;
  vec3 nebula = mix(uC1, uC2, 0.5 + 0.5 * snoise2(p * 1.2 + vec2(uTime * 0.08, -uTime * 0.06)));
  vec3 darkOut = uBg * 0.42 + nebula * (core * 0.36 + ring) + starCol;
  vec3 lightOut = mix(uBg, nebula, clamp(core * 0.20 + ring * 0.38 + starAlpha * 0.65, 0.0, 0.82));
  vec3 col = acesToneMap(mix(darkOut, lightOut, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float vig = smoothstep(1.50, 0.16, length(p * vec2(0.78, 0.92)));
  gl_FragColor = vec4(col, clamp((core * 0.48 + ring + starAlpha) * vig * modeAlphaScale(), 0.0, 0.95));
}\`;
  }

  // Default: "mesh" (Real Stripe.com / Apple Sequoia 3D Simplex Undulating Fluid Silk Wave Mesh)
  return GLSL_HEADER + \`
void main() {
  vec2 uv = vUv;
  float t = uTime * 0.18;
  // Diagonal architectural wave field with smooth 2-pass Simplex domain warping
  vec2 baseCoord = vec2(uv.x * 1.65 + uv.y * 0.45, uv.y * 1.45 - uv.x * 0.25) + uPtr * 0.12;
  float nA = snoise2(baseCoord + vec2(t * 0.65, -t * 0.42));
  float nB = snoise2(baseCoord * 1.35 + vec2(nA * 0.62 - t * 0.38, nA * 0.48 + t * 0.52));
  float height = nA * 0.55 + nB * 0.45;

  // Approximate surface slope for subtle silky studio specular highlights across the waves
  float hx = snoise2(baseCoord + vec2(0.03, 0.0) + vec2(t * 0.65, -t * 0.42)) - nA;
  float hy = snoise2(baseCoord + vec2(0.0, 0.03) + vec2(t * 0.65, -t * 0.42)) - nA;
  vec3 n = normalize(vec3(-hx * 7.5, -hy * 7.5, 1.0));
  vec3 lDir = normalize(vec3(0.35 + uPtr.x * 0.35, 0.65 - uPtr.y * 0.25, 0.85));
  float sheen = pow(max(dot(n, normalize(lDir + vec3(0.0, 0.0, 1.0))), 0.0), 18.0);

  vec3 midTone = mix(uBg, uC1, mix(0.42, 0.24, uLightMode));
  vec3 blendA = mix(midTone, uC1, smoothstep(-0.55, 0.55, height + (uv.x - 0.5) * 0.45));
  vec3 blend = mix(blendA, uC2, smoothstep(-0.35, 0.72, nB + (0.5 - uv.y) * 0.45));

  vec3 darkCol = mix(uBg, blend, 0.80) + mix(uC1, vec3(1.0), 0.5) * sheen * 0.26 + mix(uC1, uC2, 0.5) * uPulse * 0.16;
  vec3 lightCol = mix(uBg, mix(uBg, blend, 0.52), 0.90) + vec3(1.0) * sheen * 0.18;
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edge = smoothstep(0.76, 0.18, length(vUv - 0.5));
  gl_FragColor = vec4(col, clamp((edge * 0.92) * modeAlphaScale(), 0.0, 0.92));
}\`;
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
