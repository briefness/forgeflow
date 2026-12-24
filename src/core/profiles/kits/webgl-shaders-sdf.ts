/**
 * Shared GLSL utility header and raymarched SDF/PBR sculpture presets
 * (`liquid`, `prism`, `rings`, `vortex`) for `public/webgl-stage.js`.
 */

export const WEBGL_GLSL_HEADER_SRC = `const GLSL_HEADER = \`#ifdef GL_FRAGMENT_PRECISION_HIGH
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
uniform float uSpeed;
uniform float uDensity;
uniform float uMaterial;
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
  float base = 1.0 - amb * mix(0.18, 0.24, uLightMode) - acc * 0.06;
  return clamp(base * uIntensity, 0.14, 1.45);
}

vec4 premultiplyOut(vec3 rgb, float a) {
  float ca = clamp(a, 0.0, 1.0);
  return vec4(clamp(rgb, 0.0, 1.0) * ca, ca);
}
\`;`;

export const WEBGL_SDF_SHADER_CASES_SRC = `  if (preset === 'liquid') {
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
    gl_FragColor = premultiplyOut(col, clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadeLiquid(closestPos, rd, uTime);
    vec3 outCol = mix(bgCol, edgeCol, cov);
    float outAlpha = mix(bgAlpha, 0.99, cov);
    gl_FragColor = premultiplyOut(outCol, clamp(outAlpha * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = premultiplyOut(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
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
    gl_FragColor = premultiplyOut(shadePrism(pos, rd, matId, uTime), clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadePrism(closestPos, rd, closestMat, uTime);
    gl_FragColor = premultiplyOut(mix(bgCol, edgeCol, cov), clamp(mix(bgAlpha, 0.99, cov) * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = premultiplyOut(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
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
    gl_FragColor = premultiplyOut(shadeRings(pos, rd, matId, uTime), clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadeRings(closestPos, rd, closestMat, uTime);
    gl_FragColor = premultiplyOut(mix(bgCol, edgeCol, cov), clamp(mix(bgAlpha, 0.99, cov) * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = premultiplyOut(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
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
    gl_FragColor = premultiplyOut(shadeVortex(pos, rd, uTime), clamp(0.99 * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  if (minCone < 1.65) {
    float cov = 1.0 - smoothstep(0.0, 1.65, minCone);
    vec3 edgeCol = shadeVortex(closestPos, rd, uTime);
    gl_FragColor = premultiplyOut(mix(bgCol, edgeCol, cov), clamp(mix(bgAlpha, 0.99, cov) * modeAlphaScale(), 0.0, 1.0));
    return;
  }
  gl_FragColor = premultiplyOut(bgCol, clamp(bgAlpha * modeAlphaScale(), 0.0, 1.0));
}\`;
  }`;
