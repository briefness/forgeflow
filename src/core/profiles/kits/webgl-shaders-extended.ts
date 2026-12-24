/**
 * Shadertoy-Caliber Pure-Math GLSL ES 1.00 Extended Presets (`src/core/profiles/kits/webgl-shaders-extended.ts`).
 * Presets: `caustics`, `iridescent`, `contour`, `halftone`, `particles` (interactive force-field node mesh),
 * `polyhedron` (raymarched faceted crystal/titanium/ceramic/wireframe sculpture with 360° drag orbit).
 * Zero external assets, polarity-aware (`uLightMode`), ACES filmic, anti-banded (`ditherGrain`).
 */

export const WEBGL_EXTENDED_SHADER_CASES_SRC = `  if (preset === 'particles') {
    // Interactive 3D perspective particle constellation & force-field links (Stripe / Vercel Edge caliber)
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);
  float t = uTime * 0.24 * max(0.3, uSpeed) + uScroll * 0.5;
  float dens = mix(3.2, 5.4, clamp(uDensity * 0.55, 0.0, 1.0));
  vec2 ptr = vec2(uPtr.x * max(uAspect, 0.65), -uPtr.y) * 0.85;
  float glow = 0.0;
  float lines = 0.0;
  vec2 prevPt = vec2(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float fl = float(layer);
    float scale = dens * (1.0 + fl * 0.58);
    vec2 uv = p * scale + vec2(t * (0.28 - fl * 0.12) + uOrbit.x * 0.6, -t * 0.16 + uOrbit.y * 0.4);
    vec2 gv = fract(uv) - 0.5;
    vec2 id = floor(uv);
    float h = hash21(id + fl * 17.3);
    vec2 jitter = vec2(sin(t * 0.9 + h * 6.2831), cos(t * 0.7 + h * 11.1)) * 0.31;
    vec2 worldCell = (id + 0.5 + jitter) / scale;
    vec2 dp = worldCell - ptr;
    float dPtr = length(dp);
    vec2 push = dPtr > 0.001 ? normalize(dp) * exp(-dPtr * 3.0) * (0.28 + uPulse * 0.22) : vec2(0.0);
    vec2 ptLocal = jitter + push;
    float d = length(gv - ptLocal);
    float spark = 0.016 / max(0.018, d * d * (2.1 + fl * 1.2));
    glow += spark * (1.0 - fl * 0.34);
    if (layer == 0) {
      vec2 nb = vec2(sin(t * 0.9 + hash21(id + vec2(1.0, 0.0)) * 6.2831), cos(t * 0.7 + hash21(id + vec2(1.0, 0.0)) * 11.1)) * 0.31 + vec2(1.0, 0.0);
      vec2 pa = gv - ptLocal;
      vec2 ba = nb - ptLocal;
      float proj = clamp(dot(pa, ba) / max(0.001, dot(ba, ba)), 0.0, 1.0);
      float ld = length(pa - ba * proj);
      lines += smoothstep(0.042, 0.008, ld) * 0.55;
      prevPt = worldCell;
    }
  }
  float pulseWave = exp(-abs(length(p - ptr) - fract(uTime * 0.38) * 1.6) * 8.0) * (0.22 + uPulse * 0.75);
  vec3 tint = mix(uC1, uC2, clamp(0.5 + 0.5 * sin(prevPt.x * 2.1 + t * 0.5), 0.0, 1.0));
  float energy = clamp(glow * 0.48 + lines * 0.72 + pulseWave * 0.38, 0.0, 1.45);
  vec3 darkCol = uBg * 0.32 + tint * energy + vec3(0.95, 0.98, 1.0) * clamp(glow * 0.28, 0.0, 0.75);
  vec3 lightInk = mix(tint, vec3(0.04, 0.06, 0.12), 0.52);
  vec3 lightCol = mix(uBg, lightInk, clamp(0.12 + energy * 0.92, 0.0, 0.95));
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float vig = smoothstep(1.65, 0.18, length(p * vec2(0.72, 0.88)));
  float rawAlpha = clamp(mix(0.16 + energy * 0.78, 0.28 + energy * 0.86, uLightMode) * vig, 0.0, 0.95);
  gl_FragColor = premultiplyOut(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.95));
}\`;
  }

  if (preset === 'polyhedron') {
    // Parametric faceted crystal / titanium / ceramic / wireframe SDF sculpture with 360° drag orbit
    return GLSL_HEADER + \`
float ffPolySdf(vec3 pos) {
  float angY = uTime * 0.32 * max(0.25, uSpeed) + uOrbit.x * 2.2 + uPtr.x * 0.42 + uScroll * 1.25;
  float angX = 0.42 + uOrbit.y * 1.6 + uPtr.y * 0.28 + sin(uTime * 0.25) * 0.12;
  pos.xz *= rot2(angY);
  pos.yz *= rot2(angX);
  vec3 q = abs(pos);
  float oct = (q.x + q.y + q.z - 0.96) * 0.57735;
  float box = length(max(q - vec3(0.56), 0.0)) + min(max(q.x - 0.56, max(q.y - 0.56, q.z - 0.56)), 0.0);
  float shell = max(oct, box - 0.08) - 0.055;
  float facets = mix(0.22, 0.03, clamp(uDensity * 0.5, 0.0, 1.0));
  return mix(shell, oct - 0.02, facets);
}
vec3 ffPolyNorm(vec3 pos) {
  vec2 e = vec2(0.0028, -0.0028);
  return normalize(e.xyy * ffPolySdf(pos + e.xyy) + e.yyx * ffPolySdf(pos + e.yyx) + e.yxy * ffPolySdf(pos + e.yxy) + e.xxx * ffPolySdf(pos + e.xxx));
}
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.72);
  vec3 ro = vec3(0.0, 0.0, 2.75);
  vec3 rd = normalize(vec3(p * 0.88, -1.6));
  float t = 0.2;
  bool hit = false;
  for (int i = 0; i < 40; i++) {
    float d = ffPolySdf(ro + rd * t);
    if (d < 0.0025) { hit = true; break; }
    t += d * 0.92;
    if (t > 5.5) break;
  }
  if (!hit) {
    float halo = exp(-length(p) * 2.4) * (0.14 + uPulse * 0.14);
    vec3 bgGlow = mix(uC1, uC2, 0.45) * halo;
    gl_FragColor = premultiplyOut(acesToneMap(mix(bgGlow, mix(uBg, bgGlow, 0.45), uLightMode)), clamp(halo * modeAlphaScale(), 0.0, 0.35));
    return;
  }
  vec3 pos = ro + rd * t;
  vec3 n = ffPolyNorm(pos);
  vec3 l1 = normalize(vec3(1.6, 1.9, 2.2));
  vec3 l2 = normalize(vec3(-1.8, -0.8, 1.2));
  float diff = max(dot(n, l1), 0.0);
  float rim = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
  float spec = pow(max(dot(reflect(-l1, n), -rd), 0.0), mix(42.0, 14.0, clamp(uMaterial * 0.5, 0.0, 1.0)));
  float spec2 = pow(max(dot(reflect(-l2, n), -rd), 0.0), 22.0);
  vec3 base = mix(uC1, uC2, clamp(0.5 + 0.5 * n.y + 0.25 * sin(pos.x * 4.0), 0.0, 1.0));
  vec3 col;
  if (uMaterial > 2.5) {
    float edge = smoothstep(0.62, 0.94, max(abs(n.x), max(abs(n.y), abs(n.z))));
    col = mix(uBg * 0.3, base * (1.1 + edge * 0.65) + vec3(1.0) * rim * 0.6, 0.45 + rim * 0.55);
  } else if (uMaterial > 1.5) {
    col = mix(uBg, mix(base, vec3(0.95), 0.35), 0.72) * (0.45 + diff * 0.65) + vec3(1.0) * spec * 0.28 + base * rim * 0.45;
  } else if (uMaterial > 0.5) {
    col = mix(vec3(0.22), base, 0.45) * (0.3 + diff * 0.7) + vec3(1.0) * (spec * 1.15 + spec2 * 0.4) + base * rim * 0.72;
  } else {
    col = mix(uBg * 0.45, base, 0.38) * (0.42 + diff * 0.45) + base * rim * (1.1 + uPulse * 0.4) + vec3(1.0) * (spec * 0.95 + spec2 * 0.35);
  }
  vec3 finalCol = acesToneMap(mix(col, mix(uBg, col, 0.86), uLightMode * 0.35)) + ditherGrain(gl_FragCoord.xy);
  gl_FragColor = premultiplyOut(finalCol, clamp(0.94 * modeAlphaScale(), 0.32, 0.98));
}\`;
  }

  if (preset === 'caustics') {
    // Dual-phase optical water caustics inspired by Shadertoy pure-math refraction fields
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);
  float t = uTime * 0.28 + uScroll * 0.6;
  vec2 q = p * 1.85 + vec2(uPtr.x * 0.22, -uPtr.y * 0.22);
  vec2 r = q;
  float c = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i + 1);
    r += vec2(sin(r.y * 1.45 + t * fi * 0.6), cos(r.x * 1.35 - t * fi * 0.5)) * 0.42;
    c += 1.0 / max(0.22, abs(sin(r.x + t * 0.4) + cos(r.y - t * 0.35)) + 0.16);
  }
  float caustic = pow(clamp(c * 0.145 + uPulse * 0.12 * exp(-length(p) * 1.6), 0.0, 1.0), 2.1);
  vec3 tint = mix(uC1, uC2, clamp(0.5 + 0.5 * snoise2(q * 0.5 + t * 0.1), 0.0, 1.0));
  vec3 darkCol = uBg * 0.22 + tint * (caustic * 0.95) + vec3(0.95, 0.98, 1.0) * pow(caustic, 3.0) * 0.45;
  vec3 lightCol = mix(uBg, tint, clamp(caustic * 0.52, 0.0, 0.66));
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.65, 0.2, length(p * vec2(0.72, 0.88)));
  float rawAlpha = clamp((0.18 + caustic * 0.72) * edgeVig, 0.0, 0.90);
  gl_FragColor = premultiplyOut(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.92));
}\`;
  }

  if (preset === 'iridescent') {
    // Thin-film cosine spectral interference sheen (mother-of-pearl / anodized titanium)
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);
  float t = uTime * 0.20;
  float n1 = snoise2(p * 1.15 + vec2(t * 0.25 + uPtr.x * 0.24, -t * 0.18 - uPtr.y * 0.20));
  float n2 = snoise2(p * 2.10 + vec2(n1 * 0.8, -n1 * 0.6 + uScroll * 0.5));
  float film = n1 * 0.62 + n2 * 0.38 + dot(p, normalize(vec2(0.7, 0.5))) * 0.28 + uPulse * 0.18;
  vec3 spectral = 0.5 + 0.5 * cos(6.28318 * (film * 0.62 + vec3(0.0, 0.18, 0.34) + t * 0.08));
  vec3 baseTint = mix(uC1, uC2, clamp(0.5 + 0.5 * n1, 0.0, 1.0));
  vec3 sheen = mix(baseTint, spectral, mix(0.42, 0.26, uLightMode));
  float specMask = smoothstep(0.08, 0.92, 0.5 + 0.5 * sin(film * 4.2));
  vec3 darkCol = uBg * 0.3 + sheen * (0.35 + specMask * 0.55);
  vec3 lightCol = mix(uBg, sheen, clamp(0.24 + specMask * 0.36, 0.0, 0.56));
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.62, 0.22, length(p * vec2(0.74, 0.9)));
  float rawAlpha = clamp((0.28 + specMask * 0.55) * edgeVig, 0.0, 0.88);
  gl_FragColor = premultiplyOut(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.90));
}\`;
  }

  if (preset === 'contour') {
    // High-precision Swiss topographic elevation contour isolines
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);
  float t = uTime * 0.09 + uScroll * 0.35;
  vec2 q = p * 1.15 + vec2(uPtr.x * 0.16, -uPtr.y * 0.14);
  float h = snoise2(q + vec2(t, -t * 0.6)) * 0.65 + snoise2(q * 2.2 - vec2(t * 0.7, t * 0.4)) * 0.35;
  float levels = h * 7.5 + uPulse * 0.6 * exp(-length(p) * 1.7);
  float distLine = abs(fract(levels) - 0.5);
  float lineAA = 1.0 - smoothstep(0.025, 0.085, distLine);
  float majorLine = 1.0 - smoothstep(0.03, 0.09, abs(fract(levels * 0.25) - 0.5));
  float stroke = clamp(lineAA * 0.58 + majorLine * 0.85, 0.0, 1.0);
  vec3 tint = mix(uC1, uC2, clamp(0.5 + 0.5 * h, 0.0, 1.0));
  vec3 darkCol = mix(uBg * 0.85, tint, stroke * 0.88);
  vec3 lightCol = mix(uBg, mix(tint, vec3(0.08), 0.25), stroke * 0.68);
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.55, 0.2, length(p * vec2(0.75, 0.9)));
  float rawAlpha = clamp(stroke * 0.82 * edgeVig, 0.0, 0.88);
  gl_FragColor = premultiplyOut(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.90));
}\`;
  }

  if (preset === 'halftone') {
    // Editorial print halftone dot-matrix wave field (zine / brutalist / studio print)
    return GLSL_HEADER + \`
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= max(uAspect, 0.65);
  float density = 18.0;
  vec2 grid = p * density;
  vec2 cell = fract(grid) - 0.5;
  vec2 id = floor(grid) / density;
  float t = uTime * 0.35 + uScroll * 0.8;
  float wave = 0.5 + 0.5 * snoise2(id * 1.45 + vec2(t * 0.4 + uPtr.x * 0.3, -t * 0.28 - uPtr.y * 0.25));
  float radius = clamp(mix(0.08, 0.42, wave) + uPulse * 0.1 * exp(-length(p) * 1.8), 0.05, 0.46);
  float dotMask = 1.0 - smoothstep(radius - 0.06, radius + 0.05, length(cell));
  vec3 tint = mix(uC1, uC2, clamp(wave, 0.0, 1.0));
  vec3 darkCol = mix(uBg, tint, dotMask * 0.9);
  vec3 lightCol = mix(uBg, mix(tint, vec3(0.08), 0.32), dotMask * 0.72);
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.55, 0.25, length(p * vec2(0.75, 0.9)));
  float rawAlpha = clamp(dotMask * 0.82 * edgeVig, 0.0, 0.88);
  gl_FragColor = premultiplyOut(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.90));
}\`;
  }
`;
