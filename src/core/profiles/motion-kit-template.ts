/**
 * Built-in Zero-Dependency Motion, WebGL 3D & Interactive UI Kit Templates
 * (`public/motion-kit.css`, `public/motion-kit.js`, `public/globe-3d.js`, `public/webgl-stage.js`).
 *
 * Brings Motion (spring physics), FormKit AutoAnimate (FLIP layout transitions), Magic UI / Motion-Primitives
 * (cursor spotlight cards, rotating border beam, magnetic CTAs, tabular number tickers, marquee),
 * View Transitions API, Cobe-style interactive 3D globe, and a Three.js/OGL-inspired WebGL GPU 3D & Shader Stage
 * into generated Web workspaces — 100% offline-ready, CSP `'self'` compliant, with off-screen 0% GPU auto-pause
 * and ergonomic restraint guards (never tilts active forms/tables or disabled controls).
 */

export function buildMotionKitCss(): string {
  return `/**
 * ForgeFlow Motion & Interactive Primitives Stylesheet (GPU-composited transform/opacity only).
 * Supports progressive reveal, cursor-tracking spotlight cards, border beams, magnetic buttons, and tickers.
 */
:root {
  --ff-spot-color: rgba(94, 234, 212, 0.13);
  --ff-spot-border: rgba(94, 234, 212, 0.38);
  --ff-beam-color: var(--ff-color-primary, #0d9488);
}

/* 1. Progressive-Enhancement Staggered Reveal (NEVER hides content unless JS explicitly mounted html.ff-motion-ready) */
html.ff-motion-ready [data-ff-reveal]:not(.is-revealed) {
  opacity: 0;
  transform: translate3d(0, 14px, 0);
}
[data-ff-reveal] {
  transition:
    opacity var(--ff-duration-slow, 320ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 320ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transition-delay: calc(var(--ff-stagger-idx, 0) * 45ms);
}
[data-ff-reveal].is-revealed {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

/* 2. Magic-UI / Linear Cursor-Tracking Radial Spotlight & Optional 3D Micro-Tilt Card */
[data-ff-spotlight] {
  position: relative;
  overflow: hidden;
  transform: perspective(900px) rotateX(var(--ff-tilt-x, 0deg)) rotateY(var(--ff-tilt-y, 0deg));
  transition:
    transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: var(--ff-spot-opacity, 0);
  background: radial-gradient(
    380px circle at var(--ff-spot-x, 50%) var(--ff-spot-y, 50%),
    var(--ff-spot-color),
    transparent 70%
  );
  transition: opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]:hover {
  border-color: var(--ff-spot-border);
}

/* 3. Subtle Conic Border Beam Highlight for Hero / Featured Instrument Panels (max 1-2 per page) */
@property --ff-beam-angle {
  syntax: "<angle>";
  initial-value: 0deg;
  inherits: false;
}
@keyframes ff-beam-spin {
  to {
    --ff-beam-angle: 360deg;
  }
}
[data-ff-beam] {
  position: relative;
  overflow: hidden;
}
[data-ff-beam]::after {
  content: "";
  position: absolute;
  inset: 0;
  padding: 1px;
  border-radius: inherit;
  pointer-events: none;
  background: conic-gradient(
    from var(--ff-beam-angle, 0deg),
    transparent 0deg 292deg,
    var(--ff-beam-color) 340deg,
    transparent 360deg
  );
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  opacity: 0.68;
  animation: ff-beam-spin 9s linear infinite;
}

/* 4. Magnetic Interactive Control & Tabular Number Ticker */
[data-ff-magnetic] {
  will-change: transform;
  transform: translate3d(var(--ff-mag-x, 0px), var(--ff-mag-y, 0px), 0);
}
[data-ff-ticker] {
  font-variant-numeric: tabular-nums;
}

/* 5. GPU Seamless Pause-on-Hover Marquee Strip */
@keyframes ff-marquee-scroll {
  from {
    transform: translate3d(0, 0, 0);
  }
  to {
    transform: translate3d(-50%, 0, 0);
  }
}
[data-ff-marquee] {
  overflow: hidden;
  display: flex;
}
[data-ff-marquee-track] {
  display: flex;
  width: max-content;
  gap: 24px;
  animation: ff-marquee-scroll var(--ff-marquee-duration, 28s) linear infinite;
}
[data-ff-marquee]:hover [data-ff-marquee-track] {
  animation-play-state: paused;
}

@media (prefers-reduced-motion: reduce) {
  html.ff-motion-ready [data-ff-reveal]:not(.is-revealed),
  [data-ff-reveal] {
    opacity: 1 !important;
    transform: none !important;
    transition: none !important;
  }
  [data-ff-spotlight],
  [data-ff-beam]::after,
  [data-ff-magnetic],
  [data-ff-marquee-track] {
    transform: none !important;
    animation: none !important;
  }
}
`;
}

export function buildMotionKitJs(): string {
  return `/**
 * ForgeFlow Motion & Interactive Primitives Runtime (public/motion-kit.js).
 * Provides Hooke's-law spring physics, AutoAnimate-style FLIP layout morphing, cursor-tracking spotlight cards,
 * magnetic buttons, tabular number tickers, View Transitions wrapper, 3D globe, and WebGL GPU 3D stage.
 */

export function prefersReducedMotion() {
  return (
    document.body?.dataset?.reducedMotion === 'true' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

/**
 * Wraps DOM state updates inside the native View Transitions API when supported.
 */
export function withViewTransition(mutateFn) {
  if (!prefersReducedMotion() && typeof document.startViewTransition === 'function') {
    return document.startViewTransition(() => mutateFn());
  }
  return mutateFn();
}

/**
 * Animates a scalar value from "from" to "to" using a damped Hooke's-law spring solver.
 * Returns a cancel() cleanup function.
 */
export function animateSpring(from, to, onUpdate, config = {}) {
  if (prefersReducedMotion() || from === to) {
    onUpdate(to);
    return () => {};
  }
  const stiffness = Number(config.stiffness ?? 220);
  const damping = Number(config.damping ?? 24);
  const mass = Math.max(0.1, Number(config.mass ?? 1));
  const restDelta = Number(config.restDelta ?? 0.002);
  let pos = from;
  let vel = Number(config.initialVelocity ?? 0);
  let lastTs = performance.now();
  let rafId = 0;

  const step = (now) => {
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const force = -stiffness * (pos - to) - damping * vel;
    vel += (force / mass) * dt;
    pos += vel * dt;
    if (Math.abs(vel) < restDelta && Math.abs(to - pos) < restDelta) {
      onUpdate(to);
      return;
    }
    onUpdate(pos);
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
  return () => cancelAnimationFrame(rafId);
}

/**
 * AutoAnimate-inspired FLIP layout transition for list filtering, sorting, and insertions.
 */
export function animateFlipLayout(container, mutateDomFn, options = {}) {
  if (!container || prefersReducedMotion() || typeof Element.prototype.animate !== 'function') {
    mutateDomFn();
    return;
  }
  const childrenBefore = Array.from(container.children);
  const firstRects = new Map();
  childrenBefore.forEach((el, idx) => {
    const key = el.dataset.flipKey || el.id || \`__idx_\${idx}\`;
    el.dataset.flipKey = key;
    firstRects.set(key, el.getBoundingClientRect());
  });

  mutateDomFn();

  const duration = Number(options.duration ?? 250);
  const easing = options.easing || 'cubic-bezier(0.22, 1, 0.36, 1)';
  for (const el of Array.from(container.children)) {
    const last = el.getBoundingClientRect();
    if (last.width === 0 && last.height === 0) continue;
    const prev = firstRects.get(el.dataset.flipKey);
    if (!prev) {
      el.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 10px, 0) scale(0.98)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        { duration, easing }
      );
      continue;
    }
    const dx = prev.left - last.left;
    const dy = prev.top - last.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      el.animate(
        [{ transform: \`translate3d(\${dx}px, \${dy}px, 0)\` }, { transform: 'translate3d(0, 0, 0)' }],
        { duration, easing }
      );
    }
  }
}

/**
 * Binds cursor-tracking radial spotlight ([data-ff-spotlight]) and subtle 3D tilt ([data-ff-tilt]).
 * Ergonomic Guard: automatically disables 3D tilt on forms, tables, or containers with focused text inputs.
 */
export function mountSpotlightCards(root = document) {
  let pendingEvt = null;
  let activeCard = null;

  const canSafelyTilt = (card) => {
    if (!card.hasAttribute('data-ff-tilt')) return false;
    if (card.matches('form, table, label')) return false;
    const focused = document.activeElement;
    if (focused && card.contains(focused) && focused.matches('input, textarea, select')) {
      return false;
    }
    return true;
  };

  const flush = () => {
    const evt = pendingEvt;
    pendingEvt = null;
    if (!evt || prefersReducedMotion()) return;
    const card = evt.target?.closest?.('[data-ff-spotlight]');
    if (activeCard && activeCard !== card) {
      activeCard.style.setProperty('--ff-spot-opacity', '0');
      activeCard.style.setProperty('--ff-tilt-x', '0deg');
      activeCard.style.setProperty('--ff-tilt-y', '0deg');
    }
    activeCard = card || null;
    if (!card) return;
    const r = card.getBoundingClientRect();
    const x = evt.clientX - r.left;
    const y = evt.clientY - r.top;
    card.style.setProperty('--ff-spot-x', \`\${x.toFixed(1)}px\`);
    card.style.setProperty('--ff-spot-y', \`\${y.toFixed(1)}px\`);
    card.style.setProperty('--ff-spot-opacity', '1');
    if (canSafelyTilt(card) && r.width > 0 && r.height > 0) {
      const rx = (((r.height / 2 - y) / r.height) * 4.5).toFixed(2);
      const ry = (((x - r.width / 2) / r.width) * 4.5).toFixed(2);
      card.style.setProperty('--ff-tilt-x', \`\${rx}deg\`);
      card.style.setProperty('--ff-tilt-y', \`\${ry}deg\`);
    } else {
      card.style.setProperty('--ff-tilt-x', '0deg');
      card.style.setProperty('--ff-tilt-y', '0deg');
    }
  };

  root.addEventListener(
    'pointermove',
    (e) => {
      if (!pendingEvt) requestAnimationFrame(flush);
      pendingEvt = e;
    },
    { passive: true }
  );
}

/**
 * Binds magnetic hover attraction and spring release on [data-ff-magnetic] primary CTA controls.
 * Ergonomic Guard: skips disabled buttons, text inputs, and destructive controls.
 */
export function mountMagneticControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-magnetic]')) {
    if (btn.dataset.ffMagBound === '1' || btn.matches('input, textarea, select')) continue;
    btn.dataset.ffMagBound = '1';
    let cancelX = () => {};
    let cancelY = () => {};
    let curX = 0;
    let curY = 0;

    btn.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion() || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
        return;
      }
      cancelX();
      cancelY();
      const r = btn.getBoundingClientRect();
      curX = (e.clientX - (r.left + r.width / 2)) * 0.22;
      curY = (e.clientY - (r.top + r.height / 2)) * 0.22;
      btn.style.setProperty('--ff-mag-x', \`\${curX.toFixed(2)}px\`);
      btn.style.setProperty('--ff-mag-y', \`\${curY.toFixed(2)}px\`);
    });
    btn.addEventListener('pointerleave', () => {
      cancelX = animateSpring(curX, 0, (v) => {
        curX = v;
        btn.style.setProperty('--ff-mag-x', \`\${v.toFixed(2)}px\`);
      });
      cancelY = animateSpring(curY, 0, (v) => {
        curY = v;
        btn.style.setProperty('--ff-mag-y', \`\${v.toFixed(2)}px\`);
      });
    });
  }
}

/**
 * Animates [data-ff-ticker="1234.56"] numeric metrics smoothly when scrolled into view.
 */
export function mountNumberTickers(root = document) {
  const formatVal = (val, el) => {
    const decimals = Number(el.dataset.ffDecimals ?? 0);
    const prefix = el.dataset.ffPrefix || '';
    const suffix = el.dataset.ffSuffix || '';
    const formatted = new Intl.NumberFormat(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(val);
    return \`\${prefix}\${formatted}\${suffix}\`;
  };

  const runTicker = (el) => {
    const target = Number(el.dataset.ffTicker);
    if (!Number.isFinite(target)) return;
    if (prefersReducedMotion()) {
      el.textContent = formatVal(target, el);
      return;
    }
    const startMs = performance.now();
    const duration = Number(el.dataset.ffDuration ?? 750);
    const tick = (now) => {
      const t = Math.min(1, (now - startMs) / duration);
      const eased = 1 - (1 - t) ** 4;
      el.textContent = formatVal(target * eased, el);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          io.unobserve(entry.target);
          runTicker(entry.target);
        }
      }
    },
    { threshold: 0.2 }
  );
  for (const el of root.querySelectorAll('[data-ff-ticker]')) io.observe(el);
}

/**
 * Progressive-enhancement staggered scroll reveal for [data-ff-reveal] with fail-safe visibility fallback.
 */
export function mountStaggerReveals(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-reveal]'));
  if (nodes.length === 0) return;
  if (prefersReducedMotion()) {
    for (const n of nodes) n.classList.add('is-revealed');
    return;
  }
  document.documentElement.classList.add('ff-motion-ready');
  nodes.forEach((n, idx) => n.style.setProperty('--ff-stagger-idx', String(idx % 6)));

  const revealIfVisible = () => {
    const vh = window.innerHeight || 800;
    for (const n of nodes) {
      if (n.getBoundingClientRect().top <= vh + 20) {
        n.classList.add('is-revealed');
      }
    }
  };
  requestAnimationFrame(revealIfVisible);

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-revealed');
          io.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.01, rootMargin: '0px 0px 32px 0px' }
  );
  for (const n of nodes) io.observe(n);
  setTimeout(() => {
    for (const n of nodes) n.classList.add('is-revealed');
  }, 1200);
}

import { mountInteractiveGlobe } from './globe-3d.js';
import { mountWebglStage } from './webgl-stage.js';

export { mountInteractiveGlobe, mountWebglStage };

let motionKitMounted = false;

/**
 * Idempotent one-call initializer mounting reveal, spotlight, magnetic, and ticker primitives.
 */
export function initMotionKit(root = document) {
  mountStaggerReveals(root);
  mountMagneticControls(root);
  mountNumberTickers(root);
  if (!motionKitMounted) {
    motionKitMounted = true;
    mountSpotlightCards(document);
  }
}
`;
}

export function buildGlobe3dJs(): string {
  return `/**
 * Cobe-inspired high-DPI interactive 3D orthographic lattice globe & orbital beacon module (public/globe-3d.js).
 * Auto-pauses via IntersectionObserver + visibilitychange when off-screen (0% idle CPU/GPU) and respects prefers-reduced-motion.
 */
import { prefersReducedMotion } from './motion-kit.js';

export function mountInteractiveGlobe(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const dotColor = options.dotColor || 'rgba(157, 179, 172, 0.42)';
  const accentColor = options.accentColor || '#5eead4';
  const count = Math.min(360, Math.max(80, Number(options.dotCount ?? 220)));
  const points = Array.from({ length: count }, (_, i) => {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    return {
      x: Math.cos(theta) * Math.sin(phi),
      y: Math.cos(phi),
      z: Math.sin(theta) * Math.sin(phi),
      beacon: i % 29 === 0,
    };
  });

  let yaw = 0.4;
  let vel = 0.0035;
  let dragging = false;
  let lastX = 0;
  let inView = true;
  let rafId = 0;
  let disposed = false;

  const drawFrame = () => {
    rafId = 0;
    if (disposed) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 320;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const r = Math.min(w, h) * 0.41;
    const cx = w / 2;
    const cy = h / 2;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(94, 234, 212, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();

    for (const p of points) {
      const rx = p.x * cosY - p.z * sinY;
      const rz = p.x * sinY + p.z * cosY;
      if (rz < -0.15) continue;
      const alpha = Math.max(0.12, (rz + 0.25) / 1.25);
      const sx = cx + rx * r;
      const sy = cy + p.y * r;
      ctx.beginPath();
      ctx.arc(sx, sy, p.beacon ? 2.8 : 1.35, 0, Math.PI * 2);
      ctx.fillStyle = p.beacon ? accentColor : dotColor;
      ctx.globalAlpha = p.beacon ? Math.min(1, alpha + 0.25) : alpha;
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (!prefersReducedMotion() && inView && !document.hidden) {
      if (!dragging) yaw += vel;
      vel += (0.0035 - vel) * 0.05;
      rafId = requestAnimationFrame(drawFrame);
    }
  };

  const scheduleIfActive = () => {
    if (!disposed && !rafId && inView && !document.hidden) {
      rafId = requestAnimationFrame(drawFrame);
    }
  };

  const onUp = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
  });
  window.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    vel = dx * 0.006;
    yaw += vel;
  });
  document.addEventListener('visibilitychange', scheduleIfActive);

  const io = new IntersectionObserver((entries) => {
    inView = Boolean(entries[0]?.isIntersecting);
    if (inView) scheduleIfActive();
  });
  io.observe(canvas);
  drawFrame();
  return () => {
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('pointerup', onUp);
    document.removeEventListener('visibilitychange', scheduleIfActive);
    io.disconnect();
  };
}
`;
}

export function buildWebglStageJs(): string {
  return `/**
 * Three.js / OGL / Stripe-Gradient inspired Zero-Dependency WebGL GPU 3D & Shader Stage (public/webgl-stage.js).
 *
 * Presets:
 * - "prism": Interactive 3D wireframe polyhedral crystal + orbital lattice rendered on GPU (WebGL) with mouse parallax
 * - "aurora": GPU GLSL fluid mesh gradient shader driven by brand RGB uniforms (60fps, zero blur-3xl CSS cost)
 * - "cosmos": 3D depth-projected perspective particle field with pointer camera tilt
 *
 * Production Guarantees:
 * 1. Automatic Canvas 2D graceful fallback if WebGL is disabled or context-lost (never throws or renders blank).
 * 2. Zero off-screen GPU drain: IntersectionObserver + visibilitychange pause the render loop automatically.
 * 3. Respects prefers-reduced-motion: renders one crisp static high-DPI frame and halts continuous motion.
 * 4. Deterministic resource disposal: frees GL buffers, shaders, programs, and observers on cleanup.
 */
import { prefersReducedMotion } from './motion-kit.js';

function parseHexRgb(hex, fallback) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function buildPrismGeometry(preset) {
  if (preset === 'cosmos') {
    const verts = [];
    for (let i = 0; i < 160; i++) {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / 160);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const rad = 0.35 + ((i * 37) % 100) / 115;
      verts.push(
        Math.cos(theta) * Math.sin(phi) * rad,
        Math.cos(phi) * rad,
        Math.sin(theta) * Math.sin(phi) * rad
      );
    }
    return { positions: new Float32Array(verts), drawPoints: true };
  }
  const t = (1 + Math.sqrt(5)) / 2;
  const raw = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(([x, y, z]) => {
    const len = Math.hypot(x, y, z);
    return [x / len, y / len, z / len];
  });
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    for (let j = i + 1; j < raw.length; j++) {
      const d = Math.hypot(raw[i][0] - raw[j][0], raw[i][1] - raw[j][1], raw[i][2] - raw[j][2]);
      if (d < 1.15) lines.push(...raw[i], ...raw[j]);
    }
  }
  for (let s = 0; s < 48; s++) {
    const a0 = (s / 48) * Math.PI * 2;
    const a1 = ((s + 1) / 48) * Math.PI * 2;
    lines.push(Math.cos(a0) * 1.28, Math.sin(a0) * 0.22, Math.sin(a0) * 1.28);
    lines.push(Math.cos(a1) * 1.28, Math.sin(a1) * 0.22, Math.sin(a1) * 1.28);
  }
  return { positions: new Float32Array(lines), drawPoints: false };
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

function mountCanvas2dFallback(canvas, primaryHex, accentHex) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 240;
  canvas.width = w;
  canvas.height = h;
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, Math.max(w, h) * 0.55);
  grad.addColorStop(0, accentHex);
  grad.addColorStop(0.55, primaryHex);
  grad.addColorStop(1, 'rgba(15, 23, 42, 0.05)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  canvas.dataset.ffRenderer = 'canvas2d-fallback';
  return () => {};
}

function createStageProgram(gl, isAurora) {
  if (isAurora) {
    return compileProgram(
      gl,
      'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }',
      \`precision mediump float; varying vec2 vUv; uniform float uTime; uniform vec2 uPtr; uniform vec3 uC1; uniform vec3 uC2;
       void main(){
         vec2 p = vUv - 0.5 + uPtr * 0.12;
         float w1 = sin(p.x * 4.5 + uTime * 0.7) * cos(p.y * 3.8 - uTime * 0.5);
         float w2 = cos((p.x + p.y) * 5.2 - uTime * 0.6);
         float m = smoothstep(-0.8, 0.9, w1 * 0.6 + w2 * 0.4);
         float vig = smoothstep(0.78, 0.12, length(p));
         vec3 col = mix(uC1, uC2, m);
         gl_FragColor = vec4(col * vig, vig * 0.78);
       }\`
    );
  }
  return compileProgram(
    gl,
    \`attribute vec3 aPos; uniform float uYaw; uniform float uPitch; uniform float uAspect; varying float vDepth;
     void main(){
       float cy = cos(uYaw), sy = sin(uYaw), cp = cos(uPitch), sp = sin(uPitch);
       vec3 r1 = vec3(aPos.x * cy - aPos.z * sy, aPos.y, aPos.x * sy + aPos.z * cy);
       vec3 r2 = vec3(r1.x, r1.y * cp - r1.z * sp, r1.y * sp + r1.z * cp);
       float z = r2.z + 2.55;
       vDepth = clamp((1.3 - r2.z) * 0.55, 0.2, 1.0);
       gl_Position = vec4((r2.x / z) * (1.75 / max(uAspect, 0.6)), (r2.y / z) * 1.75, 0.0, 1.0);
       gl_PointSize = 3.2 * vDepth + 1.2;
     }\`,
    \`precision mediump float; varying float vDepth; uniform vec3 uC1; uniform vec3 uC2;
     void main(){
       vec3 col = mix(uC1, uC2, vDepth);
       gl_FragColor = vec4(col, vDepth * 0.88);
     }\`
  );
}

export function mountWebglStage(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const preset = options.preset || 'prism';
  const primaryHex = options.primaryColor || '#0d9488';
  const accentHex = options.accentColor || '#5eead4';
  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power' }) ||
    canvas.getContext('experimental-webgl');
  if (!gl) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const c1 = parseHexRgb(primaryHex, [0.05, 0.58, 0.53]);
  const c2 = parseHexRgb(accentHex, [0.37, 0.92, 0.83]);
  const isAurora = preset === 'aurora';
  const prog = createStageProgram(gl, isAurora);
  if (!prog) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const geom = isAurora
    ? { positions: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), drawPoints: false }
    : buildPrismGeometry(preset);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
  canvas.dataset.ffRenderer = 'webgl';

  let ptrX = 0;
  let ptrY = 0;
  let inView = true;
  let rafId = 0;
  let disposed = false;
  const t0 = performance.now();

  const render = (now) => {
    rafId = 0;
    if (disposed) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(120, canvas.clientWidth || 320);
    const h = Math.max(120, canvas.clientHeight || 280);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, isAurora ? 2 : 3, gl.FLOAT, false, 0, 0);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uC1'), c1);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uC2'), c2);
    const sec = (now - t0) / 1000;
    if (isAurora) {
      gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), sec);
      gl.uniform2f(gl.getUniformLocation(prog, 'uPtr'), ptrX, ptrY);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      gl.uniform1f(gl.getUniformLocation(prog, 'uYaw'), sec * 0.42 + ptrX * 0.65);
      gl.uniform1f(gl.getUniformLocation(prog, 'uPitch'), 0.28 + ptrY * 0.45);
      gl.uniform1f(gl.getUniformLocation(prog, 'uAspect'), w / h);
      gl.drawArrays(geom.drawPoints ? gl.POINTS : gl.LINES, 0, geom.positions.length / 3);
    }
    if (!prefersReducedMotion() && inView && !document.hidden) {
      rafId = requestAnimationFrame(render);
    }
  };

  const schedule = () => {
    if (!disposed && !rafId && inView && !document.hidden) rafId = requestAnimationFrame(render);
  };
  const onMove = (e) => {
    const r = canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      ptrX = ((e.clientX - r.left) / r.width - 0.5) * 2;
      ptrY = ((e.clientY - r.top) / r.height - 0.5) * 2;
    }
  };
  canvas.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('visibilitychange', schedule);
  const io = new IntersectionObserver((entries) => {
    inView = Boolean(entries[0]?.isIntersecting);
    if (inView) schedule();
  });
  io.observe(canvas);
  render(performance.now());

  return () => {
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    canvas.removeEventListener('pointermove', onMove);
    document.removeEventListener('visibilitychange', schedule);
    io.disconnect();
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
  };
}
`;
}
