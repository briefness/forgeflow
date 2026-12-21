/**
 * Shadertoy-Caliber Pure-Math GLSL ES 1.00 Extended Presets (`src/core/profiles/kits/webgl-shaders-extended.ts`).
 * Presets: `caustics` (optical water interference), `iridescent` (thin-film spectral sheen),
 * `contour` (Swiss topographic isolines), `halftone` (dynamic print dot-matrix wave).
 * Zero external assets, polarity-aware (`uLightMode`), ACES filmic, anti-banded (`ditherGrain`).
 */

export const WEBGL_EXTENDED_SHADER_CASES_SRC = `  if (preset === 'caustics') {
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
  vec3 lightCol = mix(uBg, tint, clamp(caustic * 0.38, 0.0, 0.52));
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.65, 0.2, length(p * vec2(0.72, 0.88)));
  float rawAlpha = clamp((0.18 + caustic * 0.72) * edgeVig, 0.0, 0.90);
  gl_FragColor = vec4(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.92));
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
  vec3 lightCol = mix(uBg, sheen, clamp(0.18 + specMask * 0.28, 0.0, 0.46));
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.62, 0.22, length(p * vec2(0.74, 0.9)));
  float rawAlpha = clamp((0.28 + specMask * 0.55) * edgeVig, 0.0, 0.88);
  gl_FragColor = vec4(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.90));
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
  vec3 lightCol = mix(uBg, mix(tint, vec3(0.08), 0.25), stroke * 0.58);
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.55, 0.2, length(p * vec2(0.75, 0.9)));
  float rawAlpha = clamp(stroke * 0.82 * edgeVig, 0.0, 0.88);
  gl_FragColor = vec4(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.90));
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
  vec3 lightCol = mix(uBg, mix(tint, vec3(0.08), 0.32), dotMask * 0.62);
  vec3 col = acesToneMap(mix(darkCol, lightCol, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  float edgeVig = smoothstep(1.55, 0.25, length(p * vec2(0.75, 0.9)));
  float rawAlpha = clamp(dotMask * 0.82 * edgeVig, 0.0, 0.88);
  gl_FragColor = vec4(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.90));
}\`;
  }
`;
