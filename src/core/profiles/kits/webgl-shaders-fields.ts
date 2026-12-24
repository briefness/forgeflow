/**
 * Volumetric, atmospheric, and procedural field GLSL presets
 * (`beams`, `ribbon`, `silk`, `aurora`, `cosmos`, default `mesh`) for `public/webgl-stage.js`.
 */

export const WEBGL_FIELD_SHADER_CASES_SRC = `  if (preset === 'beams') {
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
  gl_FragColor = premultiplyOut(col, clamp(rawAlpha * modeAlphaScale(), 0.0, 0.92));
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
  gl_FragColor = premultiplyOut(col, alpha);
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
  gl_FragColor = premultiplyOut(col, clamp((0.36 + 0.58 * vig) * modeAlphaScale(), 0.0, 0.95));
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
  vec3 lightOut = mix(uBg, mix(uC1, uC2, clamp(0.5 + 0.4 * p.x, 0.0, 1.0)), clamp(acc * 0.64, 0.0, 0.72));
  vec3 col = acesToneMap(mix(darkOut, lightOut, uLightMode)) + ditherGrain(gl_FragCoord.xy);
  gl_FragColor = premultiplyOut(col, clamp((0.20 + acc * 0.78) * vig * modeAlphaScale(), 0.0, 0.94));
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
  gl_FragColor = premultiplyOut(col, clamp((core * 0.48 + ring + starAlpha) * vig * modeAlphaScale(), 0.0, 0.95));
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
  gl_FragColor = premultiplyOut(col, clamp((edge * 0.92) * modeAlphaScale(), 0.0, 0.92));
}\`;`;
