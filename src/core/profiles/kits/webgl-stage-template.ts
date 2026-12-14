/**
 * Zero-Dependency WebGL 1.0 GPU 3D & Shader Stage Runtime (`public/webgl-stage.js`).
 */

export function buildWebglStageJs(): string {
  return `/**
 * Three.js / OGL / Stripe-Gradient inspired Zero-Dependency WebGL GPU 3D & Shader Stage (public/webgl-stage.js).
 * Supports 6 curated 120fps presets:
 *  - "prism"  : luminous dual-crystal polyhedra + twin tilted orbital rings
 *  - "aurora" : domain-warped fBM silk shader with anti-banding micro-grain
 *  - "mesh"   : Stripe/Apple 4-pole organic mesh gradient shader
 *  - "cosmos" : 3D Fibonacci spherical starfield with circular smoothstep bokeh dots
 *  - "ribbon" : Linear/Vercel 3D parametric undulating topographic wave lattice
 *  - "rings"  : Apple/Instrument concentric gyroscopic radar rings + cardinal ticks
 * All presets enforce ResizeObserver caching, DPR<=2 cap, and 0% off-screen GPU sleep.
 */
import { isLowPowerDevice, prefersReducedMotion, schedulePostPaint } from './motion-kit.js';

function parseHexRgb(hex, fallback) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function buildStageGeometry(preset, lowPower) {
  if (preset === 'aurora' || preset === 'mesh' || preset === 'liquid' || preset === 'silk') {
    return { positions: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), drawMode: 'quad' };
  }
  if (preset === 'vortex') {
    const count = lowPower ? 120 : 260;
    const verts = [];
    for (let i = 0; i < count; i++) {
      const t = (i / count) * Math.PI * 2;
      const p = 3;
      const q = 5;
      const r = 0.72 + 0.28 * Math.cos(q * t);
      const jitter = ((i * 29) % 100 - 50) * 0.0022;
      verts.push(
        r * Math.cos(p * t) + jitter,
        r * Math.sin(p * t) - jitter,
        0.34 * Math.sin(q * t) + jitter
      );
    }
    return { positions: new Float32Array(verts), drawMode: 'points' };
  }
  if (preset === 'cosmos') {
    const count = lowPower ? 100 : 210;
    const verts = [];
    for (let i = 0; i < count; i++) {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const rad = 0.28 + ((i * 37) % 100) / 96;
      verts.push(
        Math.cos(theta) * Math.sin(phi) * rad,
        Math.cos(phi) * rad,
        Math.sin(theta) * Math.sin(phi) * rad
      );
    }
    return { positions: new Float32Array(verts), drawMode: 'points' };
  }
  if (preset === 'ribbon') {
    const cols = lowPower ? 14 : 22;
    const rows = lowPower ? 10 : 16;
    const lines = [];
    const spanX = 2.6;
    const spanZ = 2.0;
    for (let r = 0; r <= rows; r++) {
      const z = (r / rows - 0.5) * spanZ;
      for (let c = 0; c < cols; c++) {
        const x0 = (c / cols - 0.5) * spanX;
        const x1 = ((c + 1) / cols - 0.5) * spanX;
        lines.push(x0, 0, z, x1, 0, z);
      }
    }
    for (let c = 0; c <= cols; c += 2) {
      const x = (c / cols - 0.5) * spanX;
      for (let r = 0; r < rows; r++) {
        const z0 = (r / rows - 0.5) * spanZ;
        const z1 = ((r + 1) / rows - 0.5) * spanZ;
        lines.push(x, 0, z0, x, 0, z1);
      }
    }
    return { positions: new Float32Array(lines), drawMode: 'lines' };
  }
  if (preset === 'rings') {
    const lines = [];
    const segs = lowPower ? 40 : 72;
    const ringSpecs = [
      { r: 1.28, tiltX: 0.32, tiltZ: 0.14 },
      { r: 0.96, tiltX: -0.58, tiltZ: 0.42 },
      { r: 0.66, tiltX: 0.84, tiltZ: -0.36 },
      { r: 0.36, tiltX: -0.22, tiltZ: -0.68 },
    ];
    for (const ring of ringSpecs) {
      const cx = Math.cos(ring.tiltX);
      const sx = Math.sin(ring.tiltX);
      const cz = Math.cos(ring.tiltZ);
      const sz = Math.sin(ring.tiltZ);
      const rot = (x, y, z) => {
        const y1 = y * cx - z * sx;
        const z1 = y * sx + z * cx;
        return [x * cz - y1 * sz, x * sz + y1 * cz, z1];
      };
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        const p0 = rot(Math.cos(a0) * ring.r, 0, Math.sin(a0) * ring.r);
        const p1 = rot(Math.cos(a1) * ring.r, 0, Math.sin(a1) * ring.r);
        lines.push(...p0, ...p1);
      }
    }
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const inner = k % 6 === 0 ? 1.1 : 1.2;
      lines.push(Math.cos(a) * inner, 0, Math.sin(a) * inner, Math.cos(a) * 1.32, 0, Math.sin(a) * 1.32);
    }
    return { positions: new Float32Array(lines), drawMode: 'lines' };
  }
  const t = (1 + Math.sqrt(5)) / 2;
  const outer = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(([x, y, z]) => {
    const len = Math.hypot(x, y, z);
    return [x / len, y / len, z / len];
  });
  const lines = [];
  for (let i = 0; i < outer.length; i++) {
    for (let j = i + 1; j < outer.length; j++) {
      const d = Math.hypot(outer[i][0] - outer[j][0], outer[i][1] - outer[j][1], outer[i][2] - outer[j][2]);
      if (d < 1.15) lines.push(...outer[i], ...outer[j]);
    }
  }
  const core = [[0.52, 0, 0], [-0.52, 0, 0], [0, 0.62, 0], [0, -0.62, 0], [0, 0, 0.52], [0, 0, -0.52]];
  for (let i = 0; i < core.length; i++) {
    for (let j = i + 1; j < core.length; j++) {
      if (Math.hypot(core[i][0] - core[j][0], core[i][1] - core[j][1], core[i][2] - core[j][2]) < 0.95) {
        lines.push(...core[i], ...core[j]);
      }
    }
  }
  const segs = lowPower ? 32 : 56;
  for (let s = 0; s < segs; s++) {
    const a0 = (s / segs) * Math.PI * 2;
    const a1 = ((s + 1) / segs) * Math.PI * 2;
    lines.push(Math.cos(a0) * 1.32, Math.sin(a0) * 0.24, Math.sin(a0) * 1.32);
    lines.push(Math.cos(a1) * 1.32, Math.sin(a1) * 0.24, Math.sin(a1) * 1.32);
    lines.push(Math.cos(a0) * 1.14, Math.cos(a0) * 0.36, Math.sin(a0) * 1.14);
    lines.push(Math.cos(a1) * 1.14, Math.cos(a1) * 0.36, Math.sin(a1) * 1.14);
  }
  return { positions: new Float32Array(lines), drawMode: 'lines' };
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

function createStageProgram(gl, preset) {
  const quadVs = 'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';
  if (preset === 'aurora') {
    return compileProgram(
      gl,
      quadVs,
      \`precision mediump float; varying vec2 vUv; uniform float uTime; uniform vec2 uPtr; uniform vec3 uC1; uniform vec3 uC2;
       void main(){
         vec2 p = vUv - 0.5 + uPtr * 0.12;
         vec2 q = vec2(
           sin(p.x * 3.4 + uTime * 0.52) + cos(p.y * 2.9 - uTime * 0.41),
           cos(p.x * 2.7 - uTime * 0.37) - sin(p.y * 3.6 + uTime * 0.48)
         );
         float silk = sin((p.x + q.x * 0.24) * 4.6 + uTime * 0.45) * cos((p.y + q.y * 0.24) * 3.9 - uTime * 0.38);
         float rib = cos((p.x * 1.3 - p.y) * 5.1 + q.x * 0.55 - uTime * 0.5);
         float m = smoothstep(-0.72, 0.86, silk * 0.62 + rib * 0.38);
         float vig = smoothstep(0.84, 0.08, length(p));
         float grain = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.025;
         vec3 col = mix(uC1, uC2, m) * (0.85 + 0.32 * vig) + grain;
         gl_FragColor = vec4(col, vig * 0.88);
       }\`
    );
  }
  if (preset === 'mesh') {
    return compileProgram(
      gl,
      quadVs,
      \`precision mediump float; varying vec2 vUv; uniform float uTime; uniform vec2 uPtr; uniform vec3 uC1; uniform vec3 uC2;
       void main(){
         vec2 uv = vUv + uPtr * 0.05;
         vec2 p1 = vec2(0.24 + 0.16 * sin(uTime * 0.42), 0.32 + 0.14 * cos(uTime * 0.36));
         vec2 p2 = vec2(0.76 + 0.14 * cos(uTime * 0.38), 0.28 + 0.16 * sin(uTime * 0.44));
         vec2 p3 = vec2(0.68 + 0.15 * sin(uTime * 0.31 + 1.4), 0.76 + 0.12 * cos(uTime * 0.4));
         vec2 p4 = vec2(0.26 + 0.12 * cos(uTime * 0.35 + 2.1), 0.72 + 0.15 * sin(uTime * 0.33));
         float w1 = exp(-3.4 * dot(uv - p1, uv - p1));
         float w2 = exp(-3.2 * dot(uv - p2, uv - p2));
         float w3 = exp(-2.9 * dot(uv - p3, uv - p3));
         float w4 = exp(-3.1 * dot(uv - p4, uv - p4));
         vec3 c3 = mix(uC1 * 0.32, vec3(0.06, 0.11, 0.22), 0.58);
         vec3 c4 = mix(uC2, vec3(0.92, 0.97, 1.0), 0.36);
         vec3 col = (uC1 * w1 + uC2 * w2 + c3 * w3 + c4 * w4) / max(0.001, w1 + w2 + w3 + w4);
         float sheen = 0.08 * smoothstep(0.6, 0.0, length(uv - vec2(0.5, 0.18)));
         float grain = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.022;
         float edge = smoothstep(0.86, 0.12, length(vUv - 0.5));
         gl_FragColor = vec4(col + sheen + grain, 0.36 + edge * 0.56);
       }\`
    );
  }
  if (preset === 'liquid') {
    return compileProgram(
      gl,
      quadVs,
      \`precision mediump float; varying vec2 vUv; uniform float uTime; uniform vec2 uPtr; uniform float uAspect; uniform vec3 uC1; uniform vec3 uC2;
       float smin(float a, float b, float k){
         float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
         return mix(b, a, h) - k * h * (1.0 - h);
       }
       float map(vec3 p, float t){
         float d = length(p) - 0.56;
         vec3 b1 = vec3(0.46 * sin(t * 0.9), 0.34 * cos(t * 0.75), 0.28 * sin(t * 0.6));
         vec3 b2 = vec3(-0.44 * cos(t * 0.7), 0.42 * sin(t * 0.85), -0.26 * cos(t * 0.8));
         vec3 b3 = vec3(0.28 * cos(t * 1.1), -0.44 * sin(t * 0.65), 0.36 * cos(t * 0.55));
         d = smin(d, length(p - b1) - 0.34, 0.34);
         d = smin(d, length(p - b2) - 0.31, 0.34);
         d = smin(d, length(p - b3) - 0.28, 0.32);
         return d;
       }
       void main(){
         vec2 uv = (vUv - 0.5) * 2.0;
         uv.x *= max(uAspect, 0.65);
         vec3 ro = vec3(0.0, 0.0, 2.35);
         vec3 rd = normalize(vec3(uv, -1.85));
         float dist = 0.0;
         bool hit = false;
         vec3 pos = ro;
         for (int i = 0; i < 28; i++) {
           pos = ro + rd * dist;
           float h = map(pos, uTime);
           if (h < 0.004) { hit = true; break; }
           dist += h;
           if (dist > 4.2) break;
         }
         if (!hit) {
           float aura = smoothstep(1.35, 0.15, length(uv));
           gl_FragColor = vec4(mix(uC1, uC2, 0.5) * 0.22, aura * 0.28);
           return;
         }
         vec2 e = vec2(0.015, 0.0);
         vec3 n = normalize(vec3(
           map(pos + e.xyy, uTime) - map(pos - e.xyy, uTime),
           map(pos + e.yxy, uTime) - map(pos - e.yxy, uTime),
           map(pos + e.yyx, uTime) - map(pos - e.yyx, uTime)
         ));
         vec3 l1 = normalize(vec3(0.7 + uPtr.x * 0.8, 0.85 - uPtr.y * 0.7, 0.9));
         vec3 l2 = normalize(vec3(-0.8, -0.5, 0.6));
         float diff1 = max(dot(n, l1), 0.0);
         float diff2 = max(dot(n, l2), 0.0);
         vec3 h1 = normalize(l1 - rd);
         float spec = pow(max(dot(n, h1), 0.0), 28.0);
         float fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
         vec3 irid = mix(uC1, uC2, 0.5 + 0.5 * sin(dot(n, vec3(2.2, 3.1, 1.8)) + uTime * 0.7));
         vec3 baseCol = vec3(0.06, 0.07, 0.09) + irid * (0.28 + diff1 * 0.68) + uC2 * diff2 * 0.34;
         vec3 col = baseCol + irid * fres * 0.92 + vec3(1.0) * spec * 0.78;
         float grain = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.02;
         gl_FragColor = vec4(col + grain, 0.96);
       }\`
    );
  }
  if (preset === 'silk') {
    return compileProgram(
      gl,
      quadVs,
      \`precision mediump float; varying vec2 vUv; uniform float uTime; uniform vec2 uPtr; uniform vec3 uC1; uniform vec3 uC2;
       void main(){
         vec2 p = (vUv - 0.5) * 2.2 + uPtr * 0.16;
         float a = sin(p.x * 2.6 + uTime * 0.55 + sin(p.y * 2.2 - uTime * 0.4));
         float b = cos(p.y * 2.8 - uTime * 0.48 + cos(p.x * 2.4 + uTime * 0.5));
         float ridge1 = pow(abs(sin((p.x + p.y * 0.7 + a * 0.35) * 3.4 - uTime * 0.45)), 5.0);
         float ridge2 = pow(abs(cos((p.x * 0.8 - p.y + b * 0.35) * 3.8 + uTime * 0.38)), 6.0);
         float glow = clamp(ridge1 * 0.75 + ridge2 * 0.65, 0.0, 1.0);
         float vig = smoothstep(1.55, 0.18, length(p));
         float grain = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.022;
         vec3 col = mix(uC1 * 0.25, mix(uC1, uC2, ridge2), glow) + vec3(1.0) * pow(glow, 3.0) * 0.35 + grain;
         gl_FragColor = vec4(col, (0.28 + glow * 0.68) * vig);
       }\`
    );
  }
  const deformExpr =
    preset === 'ribbon'
      ? 'vec3 p = vec3(aPos.x, aPos.y + sin(aPos.x * 2.8 + uTime * 0.95) * cos(aPos.z * 2.6 - uTime * 0.72) * 0.22 + sin((aPos.x - aPos.z) * 1.9 + uTime * 0.6) * 0.09, aPos.z);'
      : preset === 'rings'
        ? 'float pulse = 1.0 + 0.035 * sin(uTime * 1.45); vec3 p = aPos * pulse;'
        : preset === 'vortex'
          ? 'float sw = uTime * 0.65 + aPos.z * 1.8; vec3 p = vec3(aPos.x * cos(sw * 0.25) - aPos.y * sin(sw * 0.25), aPos.x * sin(sw * 0.25) + aPos.y * cos(sw * 0.25), aPos.z);'
          : 'vec3 p = aPos;';
  const frag3d =
    preset === 'cosmos' || preset === 'vortex'
      ? \`precision mediump float; varying float vDepth; uniform vec3 uC1; uniform vec3 uC2;
         void main(){
           float d = length(gl_PointCoord - vec2(0.5));
           if (d > 0.5) discard;
           float halo = smoothstep(0.5, 0.06, d);
           vec3 col = mix(uC1, uC2, vDepth);
           gl_FragColor = vec4(col * (0.88 + 0.42 * halo), halo * vDepth * 0.96);
         }\`
      : \`precision mediump float; varying float vDepth; uniform vec3 uC1; uniform vec3 uC2;
         void main(){ gl_FragColor = vec4(mix(uC1, uC2, vDepth), vDepth * 0.94); }\`;
  return compileProgram(
    gl,
    \`attribute vec3 aPos; uniform float uTime; uniform float uYaw; uniform float uPitch; uniform float uAspect; varying float vDepth;
     void main(){
       \${deformExpr}
       float cy = cos(uYaw), sy = sin(uYaw), cp = cos(uPitch), sp = sin(uPitch);
       vec3 r1 = vec3(p.x * cy - p.z * sy, p.y, p.x * sy + p.z * cy);
       vec3 r2 = vec3(r1.x, r1.y * cp - r1.z * sp, r1.y * sp + r1.z * cp);
       float z = r2.z + 2.55;
       vDepth = clamp((1.45 - r2.z) * 0.62, 0.32, 1.0);
       gl_Position = vec4((r2.x / z) * (1.78 / max(uAspect, 0.6)), (r2.y / z) * 1.78, 0.0, 1.0);
       gl_PointSize = 5.4 * vDepth + 2.2;
     }\`,
    frag3d
  );
}

function mountCanvas2dFallback(canvas, primaryHex, accentHex) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const w = Math.max(120, canvas.clientWidth || 320);
  const h = Math.max(120, canvas.clientHeight || 240);
  canvas.width = Math.min(1600, w);
  canvas.height = Math.min(1600, h);
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, Math.max(w, h) * 0.55);
  grad.addColorStop(0, accentHex);
  grad.addColorStop(0.55, primaryHex);
  grad.addColorStop(1, 'rgba(15, 23, 42, 0.05)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  canvas.dataset.ffRenderer = 'canvas2d-fallback';
  return () => {};
}

const VALID_WEBGL_PRESETS = new Set(['prism', 'aurora', 'mesh', 'cosmos', 'ribbon', 'rings', 'liquid', 'vortex', 'silk']);

export function mountWebglStage(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const lowPower = isLowPowerDevice();
  const rawPreset = String(options.preset || 'prism').trim().toLowerCase();
  const preset = VALID_WEBGL_PRESETS.has(rawPreset) ? rawPreset : 'prism';
  const primaryHex = options.primaryColor || '#d4ff00';
  const accentHex = options.accentColor || '#34d399';
  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: !lowPower, powerPreference: 'low-power' }) ||
    canvas.getContext('experimental-webgl');
  if (!gl) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const isQuad = preset === 'aurora' || preset === 'mesh' || preset === 'liquid' || preset === 'silk';
  const prog = createStageProgram(gl, preset);
  if (!prog) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  // Single-owner canvas seal: prevent duplicate inline/module scripts from calling canvas.getContext('webgl')
  // on a [data-ff-webgl] canvas and hijacking the shader program between S2 prototype and S4 production.
  try {
    Object.defineProperty(canvas, 'getContext', {
      value: () => null,
      configurable: true,
    });
  } catch (_sealErr) {
    // non-configurable canvas mock
  }

  const c1 = parseHexRgb(primaryHex, [0.06, 0.65, 0.91]);
  const c2 = parseHexRgb(accentHex, [0.18, 0.83, 0.75]);
  const geom = buildStageGeometry(preset, lowPower);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
  canvas.dataset.ffRenderer = 'webgl';
  canvas.dataset.ffPreset = preset;

  const locPos = gl.getAttribLocation(prog, 'aPos');
  const locC1 = gl.getUniformLocation(prog, 'uC1');
  const locC2 = gl.getUniformLocation(prog, 'uC2');
  const locTime = gl.getUniformLocation(prog, 'uTime');
  const locPtr = gl.getUniformLocation(prog, 'uPtr');
  const locYaw = gl.getUniformLocation(prog, 'uYaw');
  const locPitch = gl.getUniformLocation(prog, 'uPitch');
  const locAspect = gl.getUniformLocation(prog, 'uAspect');

  let cssW = 320;
  let cssH = 280;
  let cachedRect = null;
  const maxDpr = lowPower ? 1 : 2;
  const syncSize = (w, h) => {
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    cssW = Math.max(120, Math.round(w || canvas.clientWidth || 320));
    cssH = Math.max(120, Math.round(h || canvas.clientHeight || 280));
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

  let ptrX = 0;
  let ptrY = 0;
  let inView = true;
  let rafId = 0;
  let disposed = false;
  let lastFrameMs = 0;
  const minFrameInterval = lowPower ? 32 : 0;
  const t0 = performance.now();

  const render = (now = performance.now()) => {
    rafId = 0;
    if (disposed) return;
    if (minFrameInterval > 0 && now - lastFrameMs < minFrameInterval) {
      if (!prefersReducedMotion() && inView && !document.hidden) rafId = requestAnimationFrame(render);
      return;
    }
    lastFrameMs = now;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, isQuad ? 2 : 3, gl.FLOAT, false, 0, 0);
    if (locC1) gl.uniform3fv(locC1, c1);
    if (locC2) gl.uniform3fv(locC2, c2);
    const sec = (now - t0) / 1000;
    if (locTime) gl.uniform1f(locTime, sec);
    if (isQuad) {
      if (locPtr) gl.uniform2f(locPtr, ptrX, ptrY);
      if (locAspect) gl.uniform1f(locAspect, cssW / cssH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      const baseYaw = preset === 'ribbon' ? 0.38 + sec * 0.18 : sec * 0.42;
      const basePitch = preset === 'ribbon' ? 0.58 : 0.28;
      if (locYaw) gl.uniform1f(locYaw, baseYaw + ptrX * 0.55);
      if (locPitch) gl.uniform1f(locPitch, basePitch + ptrY * 0.42);
      if (locAspect) gl.uniform1f(locAspect, cssW / cssH);
      gl.drawArrays(geom.drawMode === 'points' ? gl.POINTS : gl.LINES, 0, geom.positions.length / 3);
    }
    if (!prefersReducedMotion() && inView && !document.hidden) rafId = requestAnimationFrame(render);
  };

  const schedule = () => {
    if (!disposed && !rafId && inView && !document.hidden) rafId = requestAnimationFrame(render);
  };
  const onEnter = () => {
    cachedRect = canvas.getBoundingClientRect();
  };
  const onMove = (e) => {
    const r = cachedRect || (cachedRect = canvas.getBoundingClientRect());
    if (r.width > 0 && r.height > 0) {
      ptrX = ((e.clientX - r.left) / r.width - 0.5) * 2;
      ptrY = ((e.clientY - r.top) / r.height - 0.5) * 2;
    }
  };
  canvas.addEventListener('pointerenter', onEnter, { passive: true });
  canvas.addEventListener('pointermove', onMove, { passive: true });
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
    canvas.removeEventListener('pointerenter', onEnter);
    canvas.removeEventListener('pointermove', onMove);
    document.removeEventListener('visibilitychange', schedule);
    io.disconnect();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  };
}
`;
}
