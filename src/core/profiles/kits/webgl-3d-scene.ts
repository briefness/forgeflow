/**
 * Zero-Dependency True 3D Perspective WebGL Engine & Declarative Scene Graph (`src/core/profiles/kits/webgl-3d-scene.ts`).
 * Embedded inside `public/webgl-stage.js` (100% offline, strict CSP, zero eval, DPR <= 2, 120fps):
 *  - True 4x4 perspective camera (`uProj * uView * uModel`) + `DEPTH_TEST`
 *  - 4 curated true-3D scene presets: `constellation-globe`, `orbital-sculpture`, `terrain-lattice`, `kinetic-swarm`
 *  - Declarative JSON composition (`data-ff-scene`) with Auto-Framer & polarity-aware 3-point lighting calibrator
 *  - Optional lightweight half-res FBO Bloom pass (auto-skipped on low-power / reduced-motion / ambient)
 *  - Proper premultiplied alpha compositing (`ONE, ONE_MINUS_SRC_ALPHA`) + zero-cost `__ffSampleVitality()` QA hook
 */

export const TRUE_3D_PRESET_NAMES = [
  'constellation-globe',
  'orbital-sculpture',
  'terrain-lattice',
  'kinetic-swarm',
] as const;

export const WEBGL_3D_SCENE_RUNTIME_SRC = `
const TRUE_3D_PRESETS = new Set(['constellation-globe', 'orbital-sculpture', 'terrain-lattice', 'kinetic-swarm']);

function mat4Identity() {
  return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
}
function mat4Mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c*4+r] = a[r]*b[c*4] + a[4+r]*b[c*4+1] + a[8+r]*b[c*4+2] + a[12+r]*b[c*4+3];
    }
  }
  return o;
}
function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  return new Float32Array([
    f/Math.max(0.2, aspect),0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1, 0,0,2*far*near*nf,0,
  ]);
}
function mat4LookAt(eye, target) {
  let zx = eye[0]-target[0], zy = eye[1]-target[1], zz = eye[2]-target[2];
  let len = Math.hypot(zx, zy, zz) || 1; zx/=len; zy/=len; zz/=len;
  let xx = zy*0 - zz*1, xy = zz*0 - zx*0, xz = zx*1 - zy*0;
  // Cross(up(0,1,0), z)
  xx = zz; xy = 0; xz = -zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-4) { xx = 1; xy = 0; xz = 0; } else { xx/=len; xy/=len; xz/=len; }
  const yx = zy*xz - zz*xy, yy = zz*xx - zx*xz, yz = zx*xy - zy*xx;
  return new Float32Array([
    xx,yx,zx,0, xy,yy,zy,0, xz,yz,zz,0,
    -(xx*eye[0]+xy*eye[1]+xz*eye[2]), -(yx*eye[0]+yy*eye[1]+yz*eye[2]), -(zx*eye[0]+zy*eye[1]+zz*eye[2]), 1,
  ]);
}
function mat4TRS(pos, rx, ry, rz, sx, sy, sz) {
  const cx=Math.cos(rx), sxr=Math.sin(rx), cy=Math.cos(ry), syr=Math.sin(ry), cz=Math.cos(rz), szr=Math.sin(rz);
  const m = new Float32Array(16);
  m[0] = (cy*cz)*sx; m[1] = (cx*szr+sxr*syr*cz)*sx; m[2] = (sxr*szr-cx*syr*cz)*sx; m[3] = 0;
  m[4] = (-cy*szr)*sy; m[5] = (cx*cz-sxr*syr*szr)*sy; m[6] = (sxr*cz+cx*syr*szr)*sy; m[7] = 0;
  m[8] = syr*sz; m[9] = (-sxr*cy)*sz; m[10] = (cx*cy)*sz; m[11] = 0;
  m[12] = pos[0]; m[13] = pos[1]; m[14] = pos[2]; m[15] = 1;
  return m;
}
function clampNum(v, lo, hi, fb) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
}

function buildIcosahedron(radius, detail) {
  const t = (1 + Math.sqrt(5)) / 2;
  const baseV = [[-1,t,0],[1,t,0],[-1,-t,0],[1,-t,0],[0,-1,t],[0,1,t],[0,-1,-t],[0,1,-t],[t,0,-1],[t,0,1],[-t,0,-1],[-t,0,1]]
    .map((v) => { const l = Math.hypot(v[0],v[1],v[2]); return [v[0]/l, v[1]/l, v[2]/l]; });
  let faces = [[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]];
  const verts = baseV.slice();
  const midCache = new Map();
  const midpoint = (a, b) => {
    const k = a < b ? a+':'+b : b+':'+a;
    if (midCache.has(k)) return midCache.get(k);
    const va = verts[a], vb = verts[b];
    const m = [(va[0]+vb[0])*0.5,(va[1]+vb[1])*0.5,(va[2]+vb[2])*0.5];
    const l = Math.hypot(m[0],m[1],m[2]) || 1;
    const idx = verts.length;
    verts.push([m[0]/l, m[1]/l, m[2]/l]);
    midCache.set(k, idx);
    return idx;
  };
  for (let d = 0; d < detail; d++) {
    const next = [];
    for (const [a,b,c] of faces) {
      const ab = midpoint(a,b), bc = midpoint(b,c), ca = midpoint(c,a);
      next.push([a,ab,ca],[b,bc,ab],[c,ca,bc],[ab,bc,ca]);
    }
    faces = next;
  }
  const pos = [], norm = [], wire = [];
  for (const [a,b,c] of faces) {
    const va = verts[a], vb = verts[b], vc = verts[c];
    const e1 = [vb[0]-va[0],vb[1]-va[1],vb[2]-va[2]];
    const e2 = [vc[0]-va[0],vc[1]-va[1],vc[2]-va[2]];
    let fn = [e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]];
    const fl = Math.hypot(fn[0],fn[1],fn[2]) || 1;
    fn = [fn[0]/fl, fn[1]/fl, fn[2]/fl];
    for (const v of [va,vb,vc]) {
      pos.push(v[0]*radius, v[1]*radius, v[2]*radius);
      if (detail >= 2) norm.push(v[0], v[1], v[2]); else norm.push(fn[0], fn[1], fn[2]);
    }
    wire.push(va[0]*radius,va[1]*radius,va[2]*radius, vb[0]*radius,vb[1]*radius,vb[2]*radius);
    wire.push(vb[0]*radius,vb[1]*radius,vb[2]*radius, vc[0]*radius,vc[1]*radius,vc[2]*radius);
    wire.push(vc[0]*radius,vc[1]*radius,vc[2]*radius, va[0]*radius,va[1]*radius,va[2]*radius);
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), wire: new Float32Array(wire) };
}

function buildOctahedron(radius) {
  const r = radius;
  const v = [[0,r,0],[r,0,0],[0,0,r],[-r,0,0],[0,0,-r],[0,-r,0]];
  const f = [[0,2,1],[0,1,4],[0,4,3],[0,3,2],[5,1,2],[5,4,1],[5,3,4],[5,2,3]];
  const pos = [], norm = [], wire = [];
  for (const [a,b,c] of f) {
    const va=v[a], vb=v[b], vc=v[c];
    const e1=[vb[0]-va[0],vb[1]-va[1],vb[2]-va[2]], e2=[vc[0]-va[0],vc[1]-va[1],vc[2]-va[2]];
    let n=[e1[1]*e2[2]-e1[2]*e2[1],e1[2]*e2[0]-e1[0]*e2[2],e1[0]*e2[1]-e1[1]*e2[0]];
    const l=Math.hypot(n[0],n[1],n[2])||1; n=[n[0]/l,n[1]/l,n[2]/l];
    for (const p of [va,vb,vc]) { pos.push(p[0],p[1],p[2]); norm.push(n[0],n[1],n[2]); }
    wire.push(va[0],va[1],va[2],vb[0],vb[1],vb[2], vb[0],vb[1],vb[2],vc[0],vc[1],vc[2], vc[0],vc[1],vc[2],va[0],va[1],va[2]);
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), wire: new Float32Array(wire) };
}

function buildTorus(R, tube, segR, segT) {
  const pos = [], norm = [], wire = [];
  const pt = (u, v) => {
    const cu=Math.cos(u), su=Math.sin(u), cv=Math.cos(v), sv=Math.sin(v);
    const rr = R + tube*cv;
    return [rr*cu, tube*sv, rr*su, cv*cu, sv, cv*su];
  };
  for (let i = 0; i < segR; i++) {
    const u0=(i/segR)*Math.PI*2, u1=((i+1)/segR)*Math.PI*2;
    for (let j = 0; j < segT; j++) {
      const v0=(j/segT)*Math.PI*2, v1=((j+1)/segT)*Math.PI*2;
      const a=pt(u0,v0), b=pt(u1,v0), c=pt(u1,v1), d=pt(u0,v1);
      for (const p of [a,b,c, a,c,d]) { pos.push(p[0],p[1],p[2]); norm.push(p[3],p[4],p[5]); }
      if (j % 2 === 0) wire.push(a[0],a[1],a[2], b[0],b[1],b[2]);
    }
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), wire: new Float32Array(wire) };
}

function buildParticles(count, shape, radius) {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  const phi = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const t = i / Math.max(1, count - 1);
    const rnd = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    const f = rnd - Math.floor(rnd);
    seed[i] = f;
    let x=0, y=0, z=0;
    if (shape === 'ring') {
      const a = t * Math.PI * 2;
      const r = radius * (0.86 + (f - 0.5) * 0.34);
      x = Math.cos(a) * r; z = Math.sin(a) * r; y = (Math.sin(i * 3.17) * 0.16) * radius;
    } else if (shape === 'grid') {
      const side = Math.max(8, Math.round(Math.sqrt(count)));
      const gx = (i % side) / (side - 1) - 0.5;
      const gz = Math.floor(i / side) / Math.max(1, Math.ceil(count / side) - 1) - 0.5;
      x = gx * radius * 2.4; z = gz * radius * 2.4; y = 0;
    } else if (shape === 'swarm') {
      const a = t * Math.PI * 2 * 7.0;
      const rr = radius * (0.35 + Math.pow(f, 0.65) * 0.85);
      const yOff = (Math.cos(i * 1.91) * 0.55) * radius;
      x = Math.cos(a) * rr; z = Math.sin(a) * rr; y = yOff;
    } else {
      // Fibonacci sphere
      y = (1 - t * 2) * radius;
      const sr = Math.sqrt(Math.max(0, radius * radius - y * y));
      const th = phi * i;
      x = Math.cos(th) * sr; z = Math.sin(th) * sr;
    }
    pos[i*3] = x; pos[i*3+1] = y; pos[i*3+2] = z;
  }
  return { pos, seed };
}

function buildArcLines(radius, arcCount) {
  const verts = [];
  const segs = 28;
  for (let a = 0; a < arcCount; a++) {
    const lon1 = (a * 1.618 * Math.PI * 2) % (Math.PI * 2);
    const lat1 = (Math.sin(a * 2.71) * 0.65);
    const lon2 = lon1 + 1.15 + (a % 3) * 0.45;
    const lat2 = (Math.cos(a * 1.93) * 0.62);
    const p1 = [Math.cos(lat1)*Math.cos(lon1)*radius, Math.sin(lat1)*radius, Math.cos(lat1)*Math.sin(lon1)*radius];
    const p2 = [Math.cos(lat2)*Math.cos(lon2)*radius, Math.sin(lat2)*radius, Math.cos(lat2)*Math.sin(lon2)*radius];
    for (let i = 0; i < segs; i++) {
      const s0 = i / segs, s1 = (i + 1) / segs;
      const interp = (s) => {
        const x = p1[0]*(1-s)+p2[0]*s, y = p1[1]*(1-s)+p2[1]*s, z = p1[2]*(1-s)+p2[2]*s;
        const l = Math.hypot(x,y,z) || 1;
        const lift = radius * (1.0 + Math.sin(s * Math.PI) * 0.28);
        return [x/l*lift, y/l*lift, z/l*lift];
      };
      const v0 = interp(s0), v1 = interp(s1);
      verts.push(v0[0],v0[1],v0[2], v1[0],v1[1],v1[2]);
    }
  }
  return new Float32Array(verts);
}

function buildTerrainMesh(span, res) {
  const pos = [], norm = [], wire = [];
  for (let iz = 0; iz < res; iz++) {
    for (let ix = 0; ix < res; ix++) {
      const x0 = (ix / res - 0.5) * span, x1 = ((ix+1) / res - 0.5) * span;
      const z0 = (iz / res - 0.5) * span, z1 = ((iz+1) / res - 0.5) * span;
      wire.push(x0,0,z0, x1,0,z0);
      if (ix % 2 === 0 || iz === res - 1) wire.push(x0,0,z0, x0,0,z1);
    }
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), wire: new Float32Array(wire) };
}

function presetToDefaultScene(preset, rawMat) {
  if (preset === 'constellation-globe') {
    return {
      base: 'constellation-globe',
      camera: { fov: 42, distance: 3.1, elevation: 0.28, autoOrbit: 0.16 },
      lighting: { rig: 'rim', intensity: 1.05 },
      objects: [
        { type: 'sphere', radius: 0.96, position: [0,0,0], rotationSpeed: [0,0.08,0], material: 'fresnel', colorRole: 'primary' },
        { type: 'ring', radius: 1.24, tube: 0.012, position: [0,0,0], rotationSpeed: [0.06,0.22,0.04], material: 'titanium', colorRole: 'accent' },
      ],
      particles: { count: 1650, shape: 'sphere', size: 15.0, speed: 0.22 },
      arcs: 7,
      bloom: true,
    };
  }
  if (preset === 'terrain-lattice') {
    return {
      base: 'terrain-lattice',
      camera: { fov: 46, distance: 3.3, elevation: 0.62, autoOrbit: 0.06 },
      lighting: { rig: 'studio', intensity: 1.0 },
      objects: [{ type: 'lattice', radius: 1.65, position: [0,-0.25,0], rotationSpeed: [0,0,0], material: 'wireframe', colorRole: 'primary' }],
      particles: { count: 1024, shape: 'grid', size: 13.5, speed: 0.45 },
      arcs: 0,
      bloom: true,
    };
  }
  if (preset === 'kinetic-swarm') {
    return {
      base: 'kinetic-swarm',
      camera: { fov: 44, distance: 3.0, elevation: 0.22, autoOrbit: 0.18 },
      lighting: { rig: 'dramatic', intensity: 1.1 },
      objects: [
        { type: 'torus', radius: 0.88, tube: 0.045, position: [0,0,0], rotationSpeed: [0.22,0.28,0.12], material: 'fresnel', colorRole: 'primary' },
        { type: 'octahedron', radius: 0.42, position: [0,0,0], rotationSpeed: [-0.3,0.42,0.18], material: rawMat === 'wireframe' ? 'wireframe' : 'glass', colorRole: 'accent' },
      ],
      particles: { count: 1900, shape: 'swarm', size: 16.0, speed: 0.52 },
      arcs: 4,
      bloom: true,
    };
  }
  // Default: orbital-sculpture
  return {
    base: 'orbital-sculpture',
    camera: { fov: 40, distance: 3.2, elevation: 0.26, autoOrbit: 0.14 },
    lighting: { rig: 'studio', intensity: 1.08 },
    objects: [
      { type: 'icosahedron', radius: 0.56, position: [0,0,0], rotationSpeed: [0.18,0.32,0.08], material: rawMat === 'ceramic' ? 'ceramic' : rawMat === 'titanium' ? 'titanium' : 'glass', colorRole: 'primary' },
      { type: 'ring', radius: 0.96, tube: 0.032, position: [0,0,0], rotationSpeed: [0.26,-0.18,0.22], material: 'titanium', colorRole: 'neutral' },
      { type: 'ring', radius: 1.24, tube: 0.018, position: [0,0,0], rotationSpeed: [-0.15,0.24,-0.12], material: 'fresnel', colorRole: 'accent' },
    ],
    particles: { count: 680, shape: 'ring', size: 12.5, speed: 0.28 },
    arcs: 0,
    bloom: true,
  };
}

function normalizeDeclarativeScene(rawPreset, rawSceneAttr, rawMat, lowPower, rawMode) {
  let parsed = null;
  if (rawSceneAttr) {
    try { parsed = typeof rawSceneAttr === 'string' ? JSON.parse(rawSceneAttr) : rawSceneAttr; } catch { parsed = null; }
  }
  const baseId = parsed && typeof parsed.base === 'string' && TRUE_3D_PRESETS.has(parsed.base)
    ? parsed.base
    : (TRUE_3D_PRESETS.has(rawPreset) ? rawPreset : 'orbital-sculpture');
  const def = presetToDefaultScene(baseId, rawMat);
  const validTypes = new Set(['icosahedron','octahedron','torus','ring','sphere','cylinder-ring','lattice']);
  const validMats = new Set(['glass','titanium','ceramic','wireframe','fresnel']);
  const validRoles = new Set(['primary','accent','neutral']);
  const validShapes = new Set(['sphere','ring','swarm','grid']);

  const objs = Array.isArray(parsed?.objects) && parsed.objects.length
    ? parsed.objects.slice(0, 6).map((o, i) => ({
        type: validTypes.has(o?.type) ? o.type : 'icosahedron',
        radius: clampNum(o?.radius, 0.18, 1.85, i === 0 ? 0.56 : 0.95),
        tube: clampNum(o?.tube, 0.01, 0.28, 0.03),
        position: Array.isArray(o?.position) && o.position.length === 3
          ? [clampNum(o.position[0], -1.2, 1.2, 0), clampNum(o.position[1], -1.2, 1.2, 0), clampNum(o.position[2], -1.2, 1.2, 0)]
          : [0,0,0],
        rotationSpeed: Array.isArray(o?.rotationSpeed) && o.rotationSpeed.length === 3
          ? [clampNum(o.rotationSpeed[0], -1.2, 1.2, 0.12), clampNum(o.rotationSpeed[1], -1.2, 1.2, 0.22), clampNum(o.rotationSpeed[2], -1.2, 1.2, 0.05)]
          : [0.14 + i*0.04, 0.24 - i*0.05, 0.08],
        material: validMats.has(o?.material) ? o.material : (i === 0 ? 'glass' : 'titanium'),
        colorRole: validRoles.has(o?.colorRole) ? o.colorRole : (i % 2 === 0 ? 'primary' : 'accent'),
      }))
    : def.objects;

  // Auto-Framer: compute bounding sphere across all declared objects & particles
  let maxR = 0.85;
  for (const o of objs) {
    const d = Math.hypot(o.position[0], o.position[1], o.position[2]) + o.radius + (o.tube || 0);
    if (d > maxR) maxR = d;
  }
  const pCountRaw = parsed?.particles ? clampNum(parsed.particles.count, 0, 2200, def.particles.count) : def.particles.count;
  const pCount = lowPower ? Math.min(480, Math.round(pCountRaw * 0.42)) : Math.round(pCountRaw);
  const pShape = parsed?.particles && validShapes.has(parsed.particles.shape) ? parsed.particles.shape : def.particles.shape;
  const pSize = clampNum(parsed?.particles?.size, 6.0, 28.0, def.particles.size);
  const pSpeed = clampNum(parsed?.particles?.speed, 0.05, 1.5, def.particles.speed);
  const fovDeg = clampNum(parsed?.camera?.fov, 30, 62, def.camera.fov);
  const minSafeDist = maxR * 2.55;
  const camDist = Math.max(minSafeDist, clampNum(parsed?.camera?.distance, 2.0, 6.5, def.camera.distance));
  const elevation = clampNum(parsed?.camera?.elevation, -0.5, 1.15, def.camera.elevation);
  const autoOrbit = clampNum(parsed?.camera?.autoOrbit, 0, 0.8, def.camera.autoOrbit);
  const rig = parsed?.lighting?.rig === 'rim' || parsed?.lighting?.rig === 'dramatic' || parsed?.lighting?.rig === 'studio'
    ? parsed.lighting.rig : def.lighting.rig;
  const lightIntensity = clampNum(parsed?.lighting?.intensity, 0.65, 1.5, def.lighting.intensity);
  const useBloom = !lowPower && rawMode !== 'ambient' && (parsed?.bloom !== undefined ? Boolean(parsed.bloom) : def.bloom);

  return {
    base: baseId,
    camera: { fovDeg, distance: camDist, elevation, autoOrbit },
    lighting: { rig, intensity: lightIntensity },
    objects: objs,
    particles: { count: pCount, shape: pShape, size: pSize, speed: pSpeed },
    arcs: clampNum(parsed?.arcs, 0, 10, def.arcs),
    bloom: useBloom,
    boundingRadius: maxR,
  };
}

function mountTrue3dScene(canvas, options = {}) {
  const lowPower = isLowPowerDevice();
  const rawPreset = String(options.preset || canvas.dataset.ffWebgl || 'orbital-sculpture').trim().toLowerCase();
  const rawSceneAttr = options.scene || canvas.getAttribute('data-ff-scene') || '';
  const rawMode = String(options.mode || canvas.dataset.ffMode || 'focal').trim().toLowerCase();
  const rawMat = String(options.material ?? canvas.dataset.ffMaterial ?? 'glass').toLowerCase();
  const intensity = Math.max(0.25, Math.min(1.5, Number(options.intensity ?? canvas.dataset.ffIntensity ?? 1.0) || 1.0));
  const speedScale = Math.max(0.1, Math.min(2.0, Number(options.speed ?? canvas.dataset.ffSpeed ?? (rawMode === 'ambient' ? 0.65 : 1.0)) || 1.0));
  const scene = normalizeDeclarativeScene(rawPreset, rawSceneAttr, rawMat, lowPower, rawMode);
  let theme = resolveStageTheme(canvas, options);

  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: !lowPower, premultipliedAlpha: true, depth: true, powerPreference: lowPower ? 'low-power' : 'default' }) ||
    canvas.getContext('experimental-webgl', { alpha: true, premultipliedAlpha: true, depth: true });
  if (!gl) return mountCanvas2dFallback(canvas, theme);

  const meshVs = \`
    attribute vec3 aPos;
    attribute vec3 aNorm;
    uniform mat4 uMVP;
    uniform mat4 uModel;
    varying vec3 vNormW;
    varying vec3 vPosW;
    void main() {
      vec4 wp = uModel * vec4(aPos, 1.0);
      vPosW = wp.xyz;
      vNormW = normalize(mat3(uModel) * aNorm);
      gl_Position = uMVP * vec4(aPos, 1.0);
    }\`;
  const meshFs = \`
    precision mediump float;
    uniform vec3 uColor;
    uniform vec3 uAccent;
    uniform vec3 uCamPos;
    uniform vec3 uBg;
    uniform float uMatType;
    uniform float uLightMode;
    uniform float uLightInt;
    uniform float uAlpha;
    uniform float uPulse;
    varying vec3 vNormW;
    varying vec3 vPosW;
    void main() {
      vec3 n = normalize(vNormW);
      if (!gl_FrontFacing) n = -n;
      vec3 v = normalize(uCamPos - vPosW);
      vec3 lKey = normalize(vec3(2.2, 2.8, 2.6));
      vec3 lRim = normalize(vec3(-2.6, 0.9, -1.8));
      vec3 lFill = normalize(vec3(0.8, -1.6, 1.2));
      float diff = max(dot(n, lKey), 0.0);
      float fill = max(dot(n, lFill), 0.0) * 0.35;
      float ndv = clamp(dot(n, v), 0.0, 1.0);
      float fres = pow(1.0 - ndv, 3.0);
      float rim = max(dot(n, lRim), 0.0) * fres;
      float spec = pow(max(dot(n, normalize(lKey + v)), 0.0), uMatType > 1.5 ? 24.0 : 56.0);
      vec3 col;
      float alpha = uAlpha;
      if (uMatType > 3.5) {
        // Fresnel shell
        col = mix(uColor, uAccent, 0.45 * fres) * (0.45 + 1.15 * fres + 0.35 * uPulse) + vec3(1.0) * spec * 0.45;
        alpha = clamp((0.12 + fres * 0.72) * uAlpha, 0.0, 0.92);
      } else if (uMatType > 1.5) {
        // Ceramic
        vec3 baseC = mix(uBg, uColor, mix(0.68, 0.85, uLightMode));
        col = baseC * (0.34 + 0.72 * diff + fill) + mix(uColor, vec3(1.0), 0.5) * fres * 0.35 + vec3(1.0) * spec * 0.35;
        alpha = clamp(0.95 * uAlpha, 0.0, 1.0);
      } else if (uMatType > 0.5) {
        // Brushed titanium
        vec3 metal = mix(vec3(0.28,0.31,0.36), uColor, 0.42);
        col = metal * (0.28 + 0.65 * diff + fill) + mix(uColor, uAccent, 0.4) * (rim * 1.1 + fres * 0.55) + vec3(1.0) * spec * 1.15;
        alpha = clamp(0.96 * uAlpha, 0.0, 1.0);
      } else {
        // Optical glass
        vec3 tint = mix(uColor, uAccent, clamp(0.5 + 0.5 * n.y, 0.0, 1.0));
        col = mix(uBg * 0.55, tint, 0.32 + 0.25 * diff) + tint * fres * (1.2 + uPulse * 0.45) + vec3(1.0) * spec * 1.1;
        alpha = clamp((0.36 + fres * 0.58 + spec * 0.4) * uAlpha, 0.0, 0.96);
      }
      col *= uLightInt;
      if (uLightMode > 0.5) {
        col = mix(col, col * 0.88 + uColor * 0.14, 0.22);
      }
      col = clamp(col / (col + vec3(0.65)) * 1.48, 0.0, 1.0);
      gl_FragColor = vec4(col * alpha, alpha);
    }\`;

  const lineVs = \`
    attribute vec3 aPos;
    uniform mat4 uMVP;
    void main() { gl_Position = uMVP * vec4(aPos, 1.0); }\`;
  const lineFs = \`
    precision mediump float;
    uniform vec3 uColor;
    uniform float uAlpha;
    void main() {
      float a = clamp(uAlpha, 0.0, 1.0);
      gl_FragColor = vec4(clamp(uColor, 0.0, 1.0) * a, a);
    }\`;

  const ptVs = \`
    attribute vec3 aPos;
    attribute float aSeed;
    uniform mat4 uMVP;
    uniform mat4 uMV;
    uniform float uTime;
    uniform float uPtScale;
    uniform float uIsTerrain;
    uniform vec2 uPtr;
    uniform float uPulse;
    varying float vSeed;
    varying float vDepth;
    void main() {
      vec3 p = aPos;
      if (uIsTerrain > 0.5) {
        float w = sin(p.x * 2.2 + uTime * 0.95) * cos(p.z * 2.0 - uTime * 0.78) * 0.24;
        float md = length(p.xz - vec2(uPtr.x * 1.4, -uPtr.y * 1.4));
        p.y += w + exp(-md * 1.8) * (0.28 + uPulse * 0.32);
      } else {
        float drift = sin(uTime * 0.75 + aSeed * 12.56) * 0.045;
        p += normalize(p + vec3(0.0001)) * (drift + uPulse * 0.08 * aSeed);
      }
      vec4 mv = uMV * vec4(p, 1.0);
      vDepth = clamp((-mv.z - 1.2) / 4.2, 0.0, 1.0);
      vSeed = aSeed;
      gl_Position = uMVP * vec4(p, 1.0);
      gl_PointSize = clamp(uPtScale * (0.7 + aSeed * 0.75) / max(0.7, -mv.z), 1.5, 16.0);
    }\`;
  const ptFs = \`
    precision mediump float;
    uniform vec3 uC1;
    uniform vec3 uC2;
    uniform float uLightMode;
    uniform float uAlpha;
    varying float vSeed;
    varying float vDepth;
    void main() {
      vec2 d = gl_PointCoord - vec2(0.5);
      float r = length(d) * 2.0;
      if (r > 1.0) discard;
      float core = smoothstep(0.65, 0.0, r);
      float halo = exp(-r * r * 3.8) * 0.55;
      float shape = clamp(core + halo, 0.0, 1.0);
      vec3 col = mix(uC1, uC2, vSeed);
      col = mix(mix(col, vec3(1.0), core * 0.42), mix(col, vec3(0.06,0.08,0.12), 0.25), uLightMode);
      float a = clamp(shape * mix(1.0, 0.36, vDepth) * uAlpha, 0.0, 1.0);
      gl_FragColor = vec4(col * a, a);
    }\`;

  const blurVs = 'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';
  const blurFs = \`
    precision mediump float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    uniform vec2 uDir;
    uniform float uThreshold;
    void main() {
      vec4 sum = vec4(0.0);
      vec4 c0 = texture2D(uTex, vUv);
      vec4 c1 = texture2D(uTex, vUv + uDir);
      vec4 c2 = texture2D(uTex, vUv - uDir);
      vec4 c3 = texture2D(uTex, vUv + uDir * 2.2);
      vec4 c4 = texture2D(uTex, vUv - uDir * 2.2);
      sum = c0 * 0.28 + (c1 + c2) * 0.24 + (c3 + c4) * 0.12;
      if (uThreshold > 0.0) {
        float lum = dot(sum.rgb, vec3(0.2126, 0.7152, 0.0722));
        float keep = smoothstep(uThreshold, uThreshold + 0.35, lum);
        sum *= keep;
      }
      gl_FragColor = sum;
    }\`;

  const meshProg = compileProgram(gl, meshVs, meshFs);
  const lineProg = compileProgram(gl, lineVs, lineFs);
  const ptProg = compileProgram(gl, ptVs, ptFs);
  const blurProg = scene.bloom ? compileProgram(gl, blurVs, blurFs) : null;
  if (!meshProg || !lineProg || !ptProg) return mountCanvas2dFallback(canvas, theme);

  try { Object.defineProperty(canvas, 'getContext', { value: () => null, configurable: true }); } catch {}
  canvas.dataset.ffRenderer = 'webgl-3d';
  canvas.dataset.ffPreset = scene.base;
  canvas.dataset.ffMode = rawMode;

  const mkBuf = (data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
  const gpuMeshes = scene.objects.map((o) => {
    let geo;
    if (o.type === 'octahedron') geo = buildOctahedron(o.radius);
    else if (o.type === 'torus') geo = buildTorus(o.radius, o.tube || 0.05, 42, 16);
    else if (o.type === 'ring' || o.type === 'cylinder-ring') geo = buildTorus(o.radius, o.tube || 0.022, 56, 10);
    else if (o.type === 'sphere') geo = buildIcosahedron(o.radius, lowPower ? 1 : 2);
    else if (o.type === 'lattice') geo = buildTerrainMesh(o.radius * 2.0, lowPower ? 14 : 22);
    else geo = buildIcosahedron(o.radius, 0);
    return {
      spec: o,
      posBuf: geo.pos.length ? mkBuf(geo.pos) : null,
      normBuf: geo.norm.length ? mkBuf(geo.norm) : null,
      triCount: Math.floor(geo.pos.length / 3),
      wireBuf: geo.wire.length ? mkBuf(geo.wire) : null,
      wireCount: Math.floor(geo.wire.length / 3),
    };
  });
  const ptGeo = scene.particles.count > 0 ? buildParticles(scene.particles.count, scene.particles.shape, scene.boundingRadius * 1.08) : null;
  const ptPosBuf = ptGeo ? mkBuf(ptGeo.pos) : null;
  const ptSeedBuf = ptGeo ? mkBuf(ptGeo.seed) : null;
  const arcData = scene.arcs > 0 ? buildArcLines(scene.boundingRadius * 0.88, scene.arcs) : null;
  const arcBuf = arcData && arcData.length ? mkBuf(arcData) : null;
  const quadBuf = mkBuf(new Float32Array([-1,-1, 1,-1, -1,1, 1,1]));

  // Optional half-res ping-pong Bloom FBOs
  let fboA = null, fboB = null, fboW = 0, fboH = 0, bloomReady = false;
  const disposeFbos = () => {
    for (const f of [fboA, fboB]) {
      if (!f) continue;
      gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb);
    }
    fboA = null; fboB = null; bloomReady = false;
  };
  const makeFbo = (w, h) => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) { gl.deleteTexture(tex); gl.deleteFramebuffer(fb); return null; }
    return { fb, tex };
  };
  const syncFbos = (w, h) => {
    if (!blurProg || !scene.bloom) return;
    const hw = Math.max(64, Math.floor(w * 0.5)), hh = Math.max(64, Math.floor(h * 0.5));
    if (bloomReady && hw === fboW && hh === fboH) return;
    disposeFbos();
    fboA = makeFbo(hw, hh); fboB = makeFbo(hw, hh);
    if (fboA && fboB) { fboW = hw; fboH = hh; bloomReady = true; } else disposeFbos();
  };

  let cssW = 360, cssH = 300, cachedRect = null;
  const maxDpr = lowPower ? 1 : rawMode === 'ambient' ? 1.5 : 2;
  const syncSize = (w, h) => {
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    cssW = Math.max(120, Math.round(w || canvas.clientWidth || 360));
    cssH = Math.max(120, Math.round(h || canvas.clientHeight || 300));
    canvas.width = Math.min(2048, Math.round(cssW * dpr));
    canvas.height = Math.min(2048, Math.round(cssH * dpr));
    syncFbos(canvas.width, canvas.height);
    cachedRect = null;
  };
  syncSize(canvas.clientWidth, canvas.clientHeight);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => { const b = entries[0]?.contentRect; if (b) syncSize(b.width, b.height); }) : null;
  ro?.observe(canvas);

  let targetPtrX = 0, targetPtrY = 0, curPtrX = 0, curPtrY = 0;
  let orbitX = 0, orbitY = 0, orbitVelX = 0, orbitVelY = 0, dragging = false, lastX = 0, lastY = 0;
  let pulse = 0, scrollPhase = 0, targetZoom = 1.0, curZoom = 1.0;
  let curC1 = [...theme.c1], curC2 = [...theme.c2], curBg = [...theme.bg], curLight = theme.lightMode;
  let tgtC1 = [...theme.c1], tgtC2 = [...theme.c2], tgtBg = [...theme.bg], tgtLight = theme.lightMode;
  let inView = true, rafId = 0, disposed = false, lastMs = 0;
  const t0 = performance.now();

  const drawScenePass = (sec, alphaScale, onlyEmissive) => {
    const aspect = cssW / Math.max(1, cssH);
    const camAngle = orbitX + sec * scene.camera.autoOrbit + curPtrX * 0.28 + scrollPhase * 0.65;
    const camElev = Math.max(-0.65, Math.min(1.25, scene.camera.elevation + orbitY * 0.55 - curPtrY * 0.2 + scrollPhase * 0.14));
    const dist = scene.camera.distance * curZoom * (1.0 - scrollPhase * 0.08);
    const eye = [Math.sin(camAngle) * Math.cos(camElev) * dist, Math.sin(camElev) * dist, Math.cos(camAngle) * Math.cos(camElev) * dist];
    const proj = mat4Perspective((scene.camera.fovDeg * Math.PI) / 180, aspect, 0.2, 24.0);
    const view = mat4LookAt(eye, [0, 0, 0]);
    const vp = mat4Mul(proj, view);
    const neutral = curLight > 0.5 ? [0.22, 0.25, 0.32] : [0.76, 0.80, 0.88];

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);

    // 1. Solid/Glass/Titanium/Ceramic/Fresnel 3D meshes
    if (!onlyEmissive) {
      gl.useProgram(meshProg);
      const mpPos = gl.getAttribLocation(meshProg, 'aPos');
      const mpNorm = gl.getAttribLocation(meshProg, 'aNorm');
      const uMVP = gl.getUniformLocation(meshProg, 'uMVP');
      const uModel = gl.getUniformLocation(meshProg, 'uModel');
      const uCol = gl.getUniformLocation(meshProg, 'uColor');
      const uAcc = gl.getUniformLocation(meshProg, 'uAccent');
      const uCam = gl.getUniformLocation(meshProg, 'uCamPos');
      const uBg = gl.getUniformLocation(meshProg, 'uBg');
      const uMat = gl.getUniformLocation(meshProg, 'uMatType');
      const uLM = gl.getUniformLocation(meshProg, 'uLightMode');
      const uLI = gl.getUniformLocation(meshProg, 'uLightInt');
      const uAl = gl.getUniformLocation(meshProg, 'uAlpha');
      const uPu = gl.getUniformLocation(meshProg, 'uPulse');

      gl.uniform3fv(uAcc, curC2);
      gl.uniform3fv(uCam, eye);
      gl.uniform3fv(uBg, curBg);
      gl.uniform1f(uLM, curLight);
      gl.uniform1f(uLI, scene.lighting.intensity);
      gl.uniform1f(uAl, alphaScale);
      gl.uniform1f(uPu, pulse);

      for (const gm of gpuMeshes) {
        const s = gm.spec;
        if (!gm.posBuf || gm.triCount <= 0 || s.material === 'wireframe') continue;
        const model = mat4TRS(s.position, sec*s.rotationSpeed[0], sec*s.rotationSpeed[1], sec*s.rotationSpeed[2], 1, 1, 1);
        const mvp = mat4Mul(vp, model);
        const matCode = s.material === 'fresnel' ? 4.0 : s.material === 'ceramic' ? 2.0 : s.material === 'titanium' ? 1.0 : 0.0;
        const rgb = s.colorRole === 'accent' ? curC2 : s.colorRole === 'neutral' ? neutral : curC1;
        gl.depthMask(s.material !== 'fresnel' && s.material !== 'glass');
        gl.uniformMatrix4fv(uMVP, false, mvp);
        gl.uniformMatrix4fv(uModel, false, model);
        gl.uniform3fv(uCol, rgb);
        gl.uniform1f(uMat, matCode);
        gl.bindBuffer(gl.ARRAY_BUFFER, gm.posBuf);
        gl.enableVertexAttribArray(mpPos);
        gl.vertexAttribPointer(mpPos, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, gm.normBuf);
        gl.enableVertexAttribArray(mpNorm);
        gl.vertexAttribPointer(mpNorm, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, gm.triCount);
      }
      gl.depthMask(false);
    }

    // 2. Wireframe & Orbital Arc lines
    gl.useProgram(lineProg);
    const lPos = gl.getAttribLocation(lineProg, 'aPos');
    const luMVP = gl.getUniformLocation(lineProg, 'uMVP');
    const luCol = gl.getUniformLocation(lineProg, 'uColor');
    const luAl = gl.getUniformLocation(lineProg, 'uAlpha');
    for (const gm of gpuMeshes) {
      if (!gm.wireBuf || gm.wireCount <= 0) continue;
      const s = gm.spec;
      if (onlyEmissive && s.material !== 'wireframe') continue;
      if (s.material !== 'wireframe' && s.material !== 'glass' && s.material !== 'fresnel' && s.type !== 'lattice') continue;
      const model = mat4TRS(s.position, sec*s.rotationSpeed[0], sec*s.rotationSpeed[1], sec*s.rotationSpeed[2], 1.005, 1.005, 1.005);
      gl.uniformMatrix4fv(luMVP, false, mat4Mul(vp, model));
      gl.uniform3fv(luCol, s.colorRole === 'accent' ? curC2 : curC1);
      gl.uniform1f(luAl, (s.material === 'wireframe' ? 0.62 : 0.24) * alphaScale);
      gl.bindBuffer(gl.ARRAY_BUFFER, gm.wireBuf);
      gl.enableVertexAttribArray(lPos);
      gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, gm.wireCount);
    }
    if (arcBuf && arcData) {
      const mArc = mat4TRS([0,0,0], 0, sec * 0.08, 0, 1, 1, 1);
      gl.uniformMatrix4fv(luMVP, false, mat4Mul(vp, mArc));
      gl.uniform3fv(luCol, curC2);
      gl.uniform1f(luAl, (curLight > 0.5 ? 0.48 : 0.58) * alphaScale);
      gl.bindBuffer(gl.ARRAY_BUFFER, arcBuf);
      gl.enableVertexAttribArray(lPos);
      gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, Math.floor(arcData.length / 3));
    }

    // 3. Perspective GPU Particle Field
    if (ptPosBuf && ptSeedBuf && scene.particles.count > 0) {
      gl.depthMask(false);
      gl.useProgram(ptProg);
      const pPos = gl.getAttribLocation(ptProg, 'aPos');
      const pSeed = gl.getAttribLocation(ptProg, 'aSeed');
      const mPt = mat4TRS([0,0,0], 0, sec * scene.particles.speed * 0.25, 0, 1, 1, 1);
      gl.uniformMatrix4fv(gl.getUniformLocation(ptProg, 'uMVP'), false, mat4Mul(vp, mPt));
      gl.uniformMatrix4fv(gl.getUniformLocation(ptProg, 'uMV'), false, mat4Mul(view, mPt));
      gl.uniform1f(gl.getUniformLocation(ptProg, 'uTime'), sec * scene.particles.speed * 1.4);
      gl.uniform1f(gl.getUniformLocation(ptProg, 'uPtScale'), scene.particles.size * Math.min(2, window.devicePixelRatio || 1));
      gl.uniform1f(gl.getUniformLocation(ptProg, 'uIsTerrain'), scene.base === 'terrain-lattice' ? 1.0 : 0.0);
      gl.uniform2f(gl.getUniformLocation(ptProg, 'uPtr'), curPtrX, curPtrY);
      gl.uniform1f(gl.getUniformLocation(ptProg, 'uPulse'), pulse);
      gl.uniform3fv(gl.getUniformLocation(ptProg, 'uC1'), curC1);
      gl.uniform3fv(gl.getUniformLocation(ptProg, 'uC2'), curC2);
      gl.uniform1f(gl.getUniformLocation(ptProg, 'uLightMode'), curLight);
      gl.uniform1f(gl.getUniformLocation(ptProg, 'uAlpha'), (rawMode === 'ambient' ? 0.72 : 0.94) * alphaScale);
      gl.bindBuffer(gl.ARRAY_BUFFER, ptPosBuf);
      gl.enableVertexAttribArray(pPos);
      gl.vertexAttribPointer(pPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ptSeedBuf);
      gl.enableVertexAttribArray(pSeed);
      gl.vertexAttribPointer(pSeed, 1, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.POINTS, 0, scene.particles.count);
    }
    gl.depthMask(true);
  };

  const renderOnce = (sec) => {
    const baseAlpha = Math.min(1.0, (rawMode === 'ambient' ? 0.80 : 1.0) * intensity);
    // Optional lightweight half-res Bloom pass
    if (bloomReady && blurProg && fboA && fboB && curLight < 0.5) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboA.fb);
      gl.viewport(0, 0, fboW, fboH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawScenePass(sec, baseAlpha, true);

      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(blurProg);
      const bp = gl.getAttribLocation(blurProg, 'aPos');
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(bp);
      gl.vertexAttribPointer(bp, 2, gl.FLOAT, false, 0, 0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fboB.fb);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fboA.tex);
      gl.uniform1i(gl.getUniformLocation(blurProg, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(blurProg, 'uDir'), 1.8 / fboW, 0);
      gl.uniform1f(gl.getUniformLocation(blurProg, 'uThreshold'), 0.08);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fboA.fb);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindTexture(gl.TEXTURE_2D, fboB.tex);
      gl.uniform2f(gl.getUniformLocation(blurProg, 'uDir'), 0, 1.8 / fboH);
      gl.uniform1f(gl.getUniformLocation(blurProg, 'uThreshold'), 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawScenePass(sec, baseAlpha, false);

    if (bloomReady && blurProg && fboA && curLight < 0.5) {
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(blurProg);
      const bp = gl.getAttribLocation(blurProg, 'aPos');
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(bp);
      gl.vertexAttribPointer(bp, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fboA.tex);
      gl.uniform1i(gl.getUniformLocation(blurProg, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(blurProg, 'uDir'), 0, 0);
      gl.uniform1f(gl.getUniformLocation(blurProg, 'uThreshold'), 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
  };

  // Zero-runtime-cost QA diagnostic hook (called on demand by headless Playwright)
  canvas.__ffSampleVitality = () => {
    const sec = ((performance.now() - t0) / 1000) * speedScale;
    renderOnce(sec);
    const w = canvas.width, h = canvas.height;
    const sw = Math.min(32, w), sh = Math.min(32, h);
    const ox = Math.floor((w - sw) / 2), oy = Math.floor((h - sh) / 2);
    const buf = new Uint8Array(sw * sh * 4);
    gl.readPixels(ox, oy, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let nonTrans = 0, sumL = 0, sumL2 = 0;
    const total = sw * sh;
    for (let i = 0; i < total; i++) {
      const a = buf[i*4+3] / 255;
      if (a > 0.05) nonTrans++;
      const l = (0.2126*buf[i*4] + 0.7152*buf[i*4+1] + 0.0722*buf[i*4+2]) / 255;
      sumL += l; sumL2 += l * l;
    }
    const mean = sumL / total;
    const std = Math.sqrt(Math.max(0, sumL2 / total - mean * mean));
    return { nonTransparentRatio: nonTrans / total, luminanceStdDev: std, meanLuminance: mean, renderer: 'webgl-3d' };
  };

  const lerp3 = (c, d, k) => { c[0]+=(d[0]-c[0])*k; c[1]+=(d[1]-c[1])*k; c[2]+=(d[2]-c[2])*k; };
  const render = (now = performance.now()) => {
    rafId = 0;
    if (disposed) return;
    const dt = lastMs > 0 ? Math.min(0.05, Math.max(0.004, (now - lastMs) / 1000)) : 0.016;
    lastMs = now;
    const k = 1 - Math.exp(-dt * 6.0);
    curPtrX += (targetPtrX - curPtrX) * k;
    curPtrY += (targetPtrY - curPtrY) * k;
    curZoom += (targetZoom - curZoom) * k;
    if (!dragging) {
      orbitX += orbitVelX; orbitY += orbitVelY;
      orbitVelX *= Math.exp(-dt * 4.5); orbitVelY *= Math.exp(-dt * 4.5);
      orbitY = Math.max(-0.85, Math.min(0.85, orbitY));
    }
    pulse *= Math.exp(-dt * 2.8);
    if (pulse < 0.002) pulse = 0;
    const ck = 1 - Math.exp(-dt * 5.0);
    lerp3(curC1, tgtC1, ck); lerp3(curC2, tgtC2, ck); lerp3(curBg, tgtBg, ck);
    curLight += (tgtLight - curLight) * ck;
    renderOnce(((now - t0) / 1000) * speedScale);
    if (!prefersReducedMotion() && inView && !document.hidden) rafId = requestAnimationFrame(render);
  };
  const schedule = () => { if (!disposed && !rafId && inView && !document.hidden) rafId = requestAnimationFrame(render); };

  const onEnter = () => { cachedRect = canvas.getBoundingClientRect(); };
  const onLeave = () => { targetPtrX = 0; targetPtrY = 0; dragging = false; };
  const onDown = (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; orbitVelX = 0; orbitVelY = 0; };
  const onMove = (e) => {
    const r = cachedRect || canvas.getBoundingClientRect();
    targetPtrX = Math.max(-1, Math.min(1, ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2));
    targetPtrY = Math.max(-1, Math.min(1, ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2));
    if (dragging) {
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      orbitVelX = dx * 0.007; orbitVelY = dy * 0.005;
      orbitX += orbitVelX; orbitY = Math.max(-0.85, Math.min(0.85, orbitY + orbitVelY));
      lastX = e.clientX; lastY = e.clientY;
    }
  };
  const onUp = () => { dragging = false; };
  const onWinMove = (e) => {
    targetPtrX = Math.max(-1, Math.min(1, (e.clientX / (window.innerWidth || 1280) - 0.5) * 2));
    targetPtrY = Math.max(-1, Math.min(1, (e.clientY / (window.innerHeight || 800) - 0.5) * 2));
  };
  const onScroll = () => {
    scrollPhase = Math.max(0, Math.min(1, window.scrollY / Math.max(1, document.documentElement.scrollHeight - window.innerHeight)));
  };
  const onStagePulse = (e) => {
    const d = e?.detail || {};
    pulse = Math.min(1.25, pulse + Number(d.intensity ?? 0.72));
    if (d.primaryColor) { const p = parseCssColorRgb(d.primaryColor, null); if (p) tgtC1 = p; }
    if (d.accentColor) { const a = parseCssColorRgb(d.accentColor, null); if (a) tgtC2 = a; }
    if (typeof d.spin === 'number') orbitVelX += d.spin;
    if (typeof d.zoom === 'number') targetZoom = clampNum(d.zoom, 0.72, 1.35, 1.0);
    schedule();
  };
  const themeObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(() => {
        const next = resolveStageTheme(canvas, options);
        tgtC1 = [...next.c1]; tgtC2 = [...next.c2]; tgtBg = [...next.bg]; tgtLight = next.lightMode; schedule();
      })
    : null;
  themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });

  if (rawMode === 'ambient') window.addEventListener('pointermove', onWinMove, { passive: true });
  else {
    canvas.addEventListener('pointerenter', onEnter, { passive: true });
    canvas.addEventListener('pointerleave', onLeave, { passive: true });
    canvas.addEventListener('pointerdown', onDown, { passive: true });
    canvas.addEventListener('pointermove', onMove, { passive: true });
  }
  window.addEventListener('pointerup', onUp, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('ff:stage-pulse', onStagePulse, { passive: true });
  document.addEventListener('visibilitychange', schedule);
  const io = new IntersectionObserver((entries) => { inView = Boolean(entries[0]?.isIntersecting); if (inView) schedule(); });
  io.observe(canvas);
  const cancelIdle = schedulePostPaint(() => render(performance.now()));

  return () => {
    disposed = true;
    cancelIdle();
    if (rafId) cancelAnimationFrame(rafId);
    ro?.disconnect(); themeObserver?.disconnect(); io.disconnect();
    if (rawMode === 'ambient') window.removeEventListener('pointermove', onWinMove);
    else {
      canvas.removeEventListener('pointerenter', onEnter);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
    }
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('ff:stage-pulse', onStagePulse);
    document.removeEventListener('visibilitychange', schedule);
    disposeFbos();
    for (const gm of gpuMeshes) {
      if (gm.posBuf) gl.deleteBuffer(gm.posBuf);
      if (gm.normBuf) gl.deleteBuffer(gm.normBuf);
      if (gm.wireBuf) gl.deleteBuffer(gm.wireBuf);
    }
    if (ptPosBuf) gl.deleteBuffer(ptPosBuf);
    if (ptSeedBuf) gl.deleteBuffer(ptSeedBuf);
    if (arcBuf) gl.deleteBuffer(arcBuf);
    gl.deleteBuffer(quadBuf);
    gl.deleteProgram(meshProg);
    gl.deleteProgram(lineProg);
    gl.deleteProgram(ptProg);
    if (blurProg) gl.deleteProgram(blurProg);
  };
}
`;
