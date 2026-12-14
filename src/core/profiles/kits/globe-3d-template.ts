/**
 * Cobe/Stripe-inspired 3D Orthographic Lattice Globe Runtime (`public/globe-3d.js`).
 */

export function buildGlobe3dJs(): string {
  return `/**
 * Flagship Cobe/Stripe/GitHub-inspired 3D Orthographic Lattice Globe (public/globe-3d.js).
 * Features illuminated 3D sphere volume, tilted latitude/meridian graticule rings, continent-clustered
 * Fibonacci lattice, pulsing liquidity hub beacons, and elevated 3D great-circle comet flight arcs.
 * ResizeObserver caches dimensions outside RAF, DPR<=2 cap, and off-screen sleep = 0% CPU/GPU.
 */
import { isLowPowerDevice, prefersReducedMotion, schedulePostPaint } from './motion-kit.js';

const GLOBE_PITCH = 0.28;
const COS_P = Math.cos(GLOBE_PITCH);
const SIN_P = Math.sin(GLOBE_PITCH);

function projectSpherePoint(p, cosY, sinY, cx, cy, r) {
  const x1 = p.x * cosY - p.z * sinY;
  const z1 = p.x * sinY + p.z * cosY;
  const y2 = p.y * COS_P - z1 * SIN_P;
  const rz = p.y * SIN_P + z1 * COS_P;
  return { sx: cx + x1 * r, sy: cy - y2 * r, rz };
}

function drawGlobeGraticule(ctx, cosY, sinY, cx, cy, r, primaryColor) {
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = primaryColor;
  const lats = [-0.52, 0, 0.52];
  for (const lat of lats) {
    const ry = Math.sin(lat);
    const rad = Math.cos(lat);
    ctx.beginPath();
    let started = false;
    for (let s = 0; s <= 48; s++) {
      const lon = (s / 48) * Math.PI * 2;
      const pr = projectSpherePoint({ x: Math.cos(lon) * rad, y: ry, z: Math.sin(lon) * rad }, cosY, sinY, cx, cy, r);
      if (pr.rz < -0.05) {
        started = false;
        continue;
      }
      if (!started) {
        ctx.moveTo(pr.sx, pr.sy);
        started = true;
      } else {
        ctx.lineTo(pr.sx, pr.sy);
      }
    }
    ctx.globalAlpha = lat === 0 ? 0.22 : 0.12;
    ctx.stroke();
  }

  for (let m = 0; m < 6; m++) {
    const lon = (m / 6) * Math.PI;
    ctx.beginPath();
    let started = false;
    for (let s = 0; s <= 48; s++) {
      const a = (s / 48) * Math.PI * 2;
      const pr = projectSpherePoint(
        { x: Math.cos(a) * Math.cos(lon), y: Math.sin(a), z: Math.cos(a) * Math.sin(lon) },
        cosY,
        sinY,
        cx,
        cy,
        r
      );
      if (pr.rz < -0.05) {
        started = false;
        continue;
      }
      if (!started) {
        ctx.moveTo(pr.sx, pr.sy);
        started = true;
      } else {
        ctx.lineTo(pr.sx, pr.sy);
      }
    }
    ctx.globalAlpha = 0.13;
    ctx.stroke();
  }
}

function sampleElevatedArcPoint(a, b, t) {
  const x = a.x * (1 - t) + b.x * t;
  const y = a.y * (1 - t) + b.y * t;
  const z = a.z * (1 - t) + b.z * t;
  const len = Math.hypot(x, y, z) || 1;
  const lift = 1 + Math.sin(t * Math.PI) * 0.24;
  return { x: (x / len) * lift, y: (y / len) * lift, z: (z / len) * lift };
}

function drawGlobeFlightArcs(ctx, arcs, cosY, sinY, cx, cy, r, tick, primaryColor, accentColor) {
  for (const arc of arcs) {
    const pa = projectSpherePoint(arc.a, cosY, sinY, cx, cy, r);
    const pb = projectSpherePoint(arc.b, cosY, sinY, cx, cy, r);
    if (pa.rz < -0.25 && pb.rz < -0.25) continue;

    ctx.beginPath();
    for (let s = 0; s <= 20; s++) {
      const pt = projectSpherePoint(sampleElevatedArcPoint(arc.a, arc.b, s / 20), cosY, sinY, cx, cy, r);
      if (s === 0) ctx.moveTo(pt.sx, pt.sy);
      else ctx.lineTo(pt.sx, pt.sy);
    }
    ctx.strokeStyle = accentColor;
    ctx.globalAlpha = 0.46;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    const headT = (tick * arc.speed + arc.phase) % 1;
    for (let trail = 3; trail >= 0; trail--) {
      const tt = Math.max(0, headT - trail * 0.035);
      const pt = projectSpherePoint(sampleElevatedArcPoint(arc.a, arc.b, tt), cosY, sinY, cx, cy, r);
      if (pt.rz < -0.15) continue;
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, trail === 0 ? 3.1 : 2.1 - trail * 0.4, 0, Math.PI * 2);
      ctx.fillStyle = trail === 0 ? '#ffffff' : primaryColor;
      ctx.globalAlpha = trail === 0 ? 0.96 : 0.45 - trail * 0.1;
      ctx.fill();
    }
  }
}

function buildGlobePoints(count) {
  const points = Array.from({ length: count }, (_, i) => {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    const x = Math.cos(theta) * Math.sin(phi);
    const y = Math.cos(phi);
    const z = Math.sin(theta) * Math.sin(phi);
    const landMask = Math.sin(x * 3.6 + 0.5) * Math.cos(y * 3.1 - 0.3) + Math.cos(z * 4.1 + x * 2.2) * 0.6;
    return {
      x,
      y,
      z,
      isLand: landMask > -0.18,
      beacon: i % 36 === 8 && Math.abs(y) < 0.78,
    };
  });
  const beacons = points.filter((p) => p.beacon);
  const arcs = beacons.slice(0, 6).map((a, idx) => ({
    a,
    b: beacons[(idx * 2 + 3) % Math.max(1, beacons.length)] || a,
    phase: idx * 0.19,
    speed: 0.85 + (idx % 3) * 0.16,
  }));
  return { points, arcs, beacons };
}

export function mountInteractiveGlobe(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return () => {};
  // Single-owner canvas seal: prevent duplicate scripts from hijacking [data-ff-globe]
  try {
    Object.defineProperty(canvas, 'getContext', {
      value: () => null,
      configurable: true,
    });
  } catch (_sealErr) {
    // non-configurable canvas mock
  }
  canvas.dataset.ffRenderer = 'canvas2d-fallback';
  const lowPower = isLowPowerDevice();
  const maxDpr = lowPower ? 1 : 2;
  const primaryColor = options.primaryColor || '#38bdf8';
  const accentColor = options.accentColor || '#2dd4bf';
  const dotColor = options.dotColor || 'rgba(186, 230, 253, 0.78)';
  const oceanDotColor = 'rgba(148, 163, 184, 0.24)';
  const baseCount = Math.min(420, Math.max(140, Number(options.dotCount ?? 320)));
  const count = lowPower ? Math.max(110, Math.round(baseCount * 0.55)) : baseCount;
  const { points, arcs } = buildGlobePoints(count);

  let cssW = 340;
  let cssH = 340;
  const syncSize = (w, h) => {
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    cssW = Math.max(140, Math.round(w || canvas.clientWidth || 340));
    cssH = Math.max(140, Math.round(h || canvas.clientHeight || 340));
    canvas.width = Math.min(2048, Math.round(cssW * dpr));
    canvas.height = Math.min(2048, Math.round(cssH * dpr));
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

  let yaw = 0.55;
  let vel = 0.0045;
  let tick = 0;
  let dragging = false;
  let lastX = 0;
  let inView = true;
  let rafId = 0;
  let disposed = false;

  const drawFrame = () => {
    rafId = 0;
    if (disposed) return;
    tick += 0.012;
    ctx.setTransform(canvas.width / cssW, 0, 0, canvas.height / cssH, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const r = Math.min(cssW, cssH) * 0.41;
    const cx = cssW / 2;
    const cy = cssH / 2;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // 1. Outer atmospheric Fresnel aura
    const halo = ctx.createRadialGradient(cx, cy, r * 0.72, cx, cy, r * 1.24);
    halo.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
    halo.addColorStop(0.6, 'rgba(45, 212, 191, 0.09)');
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.24, 0, Math.PI * 2);
    ctx.fill();

    // 2. 3D Illuminated obsidian-glass sphere core
    const sphereGrad = ctx.createRadialGradient(cx - r * 0.34, cy - r * 0.34, r * 0.08, cx, cy, r);
    sphereGrad.addColorStop(0, 'rgba(56, 189, 248, 0.18)');
    sphereGrad.addColorStop(0.52, 'rgba(15, 23, 42, 0.42)');
    sphereGrad.addColorStop(1, 'rgba(2, 6, 14, 0.74)');
    ctx.fillStyle = sphereGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // 3. Tilted 3D graticule rings
    drawGlobeGraticule(ctx, cosY, sinY, cx, cy, r, primaryColor);

    // 4. Crisp specular sphere rim
    ctx.globalAlpha = 0.48;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 1.35;
    ctx.stroke();

    // 5. Continent-clustered lattice points & pulsing hub beacons
    const pulseR = 5.2 + Math.sin(tick * 5.2) * 2.2;
    for (const p of points) {
      const pr = projectSpherePoint(p, cosY, sinY, cx, cy, r);
      if (pr.rz < -0.15) continue;
      const depthAlpha = Math.max(0.14, Math.min(1, (pr.rz + 0.2) / 1.12));
      if (p.beacon && pr.rz > 0) {
        ctx.beginPath();
        ctx.arc(pr.sx, pr.sy, pulseR, 0, Math.PI * 2);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 1;
        ctx.globalAlpha = depthAlpha * 0.42;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(pr.sx, pr.sy, p.beacon ? 3.3 : p.isLand ? 1.75 : 1.1, 0, Math.PI * 2);
      ctx.fillStyle = p.beacon ? accentColor : p.isLand ? dotColor : oceanDotColor;
      ctx.globalAlpha = p.beacon ? Math.min(1, depthAlpha + 0.35) : p.isLand ? depthAlpha * 0.92 : depthAlpha * 0.45;
      ctx.fill();
    }

    // 6. Elevated 3D great-circle comet flight arcs
    drawGlobeFlightArcs(ctx, arcs, cosY, sinY, cx, cy, r, tick, primaryColor, accentColor);
    ctx.globalAlpha = 1;

    if (!prefersReducedMotion() && inView && !document.hidden) {
      if (!dragging) yaw += vel;
      vel += (0.0045 - vel) * 0.05;
      rafId = requestAnimationFrame(drawFrame);
    }
  };

  const scheduleIfActive = () => {
    if (!disposed && !rafId && inView && !document.hidden) rafId = requestAnimationFrame(drawFrame);
  };
  const onUp = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
  }, { passive: true });
  window.addEventListener('pointerup', onUp, { passive: true });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    vel = (e.clientX - lastX) * 0.006;
    lastX = e.clientX;
    yaw += vel;
  }, { passive: true });
  document.addEventListener('visibilitychange', scheduleIfActive);
  const io = new IntersectionObserver((entries) => {
    inView = Boolean(entries[0]?.isIntersecting);
    if (inView) scheduleIfActive();
  });
  io.observe(canvas);
  const cancelIdle = schedulePostPaint(drawFrame);

  return () => {
    disposed = true;
    cancelIdle();
    if (rafId) cancelAnimationFrame(rafId);
    ro?.disconnect();
    window.removeEventListener('pointerup', onUp);
    document.removeEventListener('visibilitychange', scheduleIfActive);
    io.disconnect();
  };
}
`;
}
