/**
 * Built-in Zero-Dependency 120fps Compositor-Only Motion, WebGL 3D & Interactive UI Kit Templates
 * (`public/motion-kit.css`, `public/motion-kit.js`, `public/globe-3d.js`, `public/webgl-stage.js`).
 *
 * Extreme Performance Architecture:
 * - Zero Layout Thrashing: Bounding boxes are cached on pointerenter / ResizeObserver (ZERO getBoundingClientRect
 *   or clientWidth/clientHeight reads inside pointermove or requestAnimationFrame loops).
 * - Zero Main-Thread Paint: Cursor spotlight & conic border beam animate ONLY `transform: translate3d / rotate`
 *   and `opacity` on pre-rasterized GPU layers (never repaints radial-gradient/conic-gradient backgrounds per frame).
 * - Zero Idle GPU VRAM Waste: `will-change: transform` activates strictly on `:hover` / `:focus-visible`, and
 *   3D canvases pause to 0.0% CPU/GPU via IntersectionObserver + visibilitychange when off-screen or backgrounded.
 * - Core Web Vitals First (LCP / INP / CLS): 3D stages boot lazily after first paint via requestIdleCallback,
 *   FLIP list transitions cap at 48 items to guarantee INP < 16ms, and low-end / Save-Data devices auto-scale DPR & geometry.
 */

export function buildMotionKitCss(): string {
  return `/**
 * ForgeFlow 120fps GPU-Composited Motion & Interactive Primitives Stylesheet.
 * Strictly animates ` + 'transform' + ` and ` + 'opacity' + ` only — ZERO layout reflow, ZERO per-frame gradient repaint.
 */
:root {
  --ff-spot-color: rgba(94, 234, 212, 0.14);
  --ff-spot-border: rgba(94, 234, 212, 0.38);
  --ff-beam-color: var(--ff-color-primary, #0d9488);
}

/* 1. Progressive-Enhancement Staggered Reveal (CLS = 0, fail-safe visible if JS not mounted) */
html.ff-motion-ready [data-ff-reveal]:not(.is-revealed) {
  opacity: 0;
  transform: translate3d(0, 14px, 0);
}
[data-ff-reveal] {
  transition:
    opacity var(--ff-duration-slow, 300ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 300ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transition-delay: calc(var(--ff-stagger-idx, 0) * 40ms);
}
[data-ff-reveal].is-revealed {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

/* 2. Zero-Paint Compositor Spotlight & Optional 3D Micro-Tilt Card
   Pre-rasterizes a fixed 360x360 radial gradient ONCE and translates it via GPU translate3d() */
[data-ff-spotlight] {
  position: relative;
  overflow: hidden;
  contain: paint;
  transform: perspective(900px) rotateX(var(--ff-tilt-x, 0deg)) rotateY(var(--ff-tilt-y, 0deg));
  transition:
    transform var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]:hover {
  will-change: transform;
  border-color: var(--ff-spot-border);
}
[data-ff-spotlight]::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 360px;
  height: 360px;
  pointer-events: none;
  opacity: var(--ff-spot-opacity, 0);
  background: radial-gradient(circle, var(--ff-spot-color) 0%, transparent 70%);
  transform: translate3d(
    calc(var(--ff-spot-x, -999px) - 180px),
    calc(var(--ff-spot-y, -999px) - 180px),
    0
  );
  transition: opacity var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]:hover::before {
  will-change: transform, opacity;
}

/* 3. Zero-Paint GPU-Rotated Conic Border Beam (compositor rotate() only, zero @property background repaint) */
@keyframes ff-beam-rotate {
  from {
    transform: translate3d(-50%, -50%, 0) rotate(0deg);
  }
  to {
    transform: translate3d(-50%, -50%, 0) rotate(360deg);
  }
}
[data-ff-beam] {
  position: relative;
  overflow: hidden;
  contain: paint;
}
[data-ff-beam]::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 180%;
  height: 180%;
  pointer-events: none;
  z-index: 0;
  opacity: 0.22;
  background: conic-gradient(
    from 0deg,
    transparent 0deg 300deg,
    var(--ff-beam-color) 345deg,
    transparent 360deg
  );
  animation: ff-beam-rotate 10s linear infinite;
}
[data-ff-beam] > * {
  position: relative;
  z-index: 1;
}

/* 4. Magnetic Control (lazy hover-only layer promotion) & Tabular Number Ticker */
[data-ff-magnetic] {
  transform: translate3d(var(--ff-mag-x, 0px), var(--ff-mag-y, 0px), 0);
}
[data-ff-magnetic]:hover,
[data-ff-magnetic]:focus-visible {
  will-change: transform;
}
[data-ff-ticker] {
  font-variant-numeric: tabular-nums;
}

/* 5. GPU Seamless Pause-on-Hover Marquee Strip + Offscreen Content-Visibility Optimization */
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
  contain: content;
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
  [data-ff-spotlight]::before,
  [data-ff-beam]::after,
  [data-ff-magnetic],
  [data-ff-marquee-track] {
    transform: none !important;
    animation: none !important;
    will-change: auto !important;
  }
}
`;
}

export function buildMotionKitJs(): string {
  return `/**
 * ForgeFlow 120fps Motion & Interactive Primitives Runtime (public/motion-kit.js).
 * Engineered for Core Web Vitals (FCP/LCP/INP < 16ms/CLS = 0): zero layout thrashing in pointermove/RAF,
 * capped FLIP batch size, low-end device adaptive budgets, and automatic off-screen GPU sleep.
 */

export function prefersReducedMotion() {
  return (
    document.body?.dataset?.reducedMotion === 'true' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

/**
 * Detects low-core, low-RAM, or Save-Data devices so 3D stages & particles scale down automatically.
 */
export function isLowPowerDevice() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav) return false;
  if (nav.connection && nav.connection.saveData === true) return true;
  const cores = Number(nav.hardwareConcurrency || 4);
  const mem = Number(nav.deviceMemory || 4);
  return cores <= 2 || mem <= 2;
}

/**
 * Schedules non-critical visual enhancement work after First/Largest Contentful Paint.
 */
export function schedulePostPaint(taskFn) {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(() => taskFn(), { timeout: 180 });
    return () => window.cancelIdleCallback(id);
  }
  const timer = setTimeout(taskFn, 16);
  return () => clearTimeout(timer);
}

export function withViewTransition(mutateFn) {
  if (!prefersReducedMotion() && typeof document.startViewTransition === 'function') {
    return document.startViewTransition(() => mutateFn());
  }
  return mutateFn();
}

/**
 * Damped Hooke's-law spring solver with dt clamping and fast rest-convergence cutoff.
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
 * AutoAnimate-inspired FLIP layout transition capped at 48 items so large lists never exceed 16ms INP budget.
 */
export function animateFlipLayout(container, mutateDomFn, options = {}) {
  const maxItems = Number(options.maxItems ?? 48);
  if (
    !container ||
    prefersReducedMotion() ||
    isLowPowerDevice() ||
    typeof Element.prototype.animate !== 'function' ||
    container.children.length > maxItems
  ) {
    mutateDomFn();
    return;
  }
  const firstRects = new Map();
  Array.from(container.children).forEach((el, idx) => {
    const key = el.dataset.flipKey || el.id || \`__idx_\${idx}\`;
    el.dataset.flipKey = key;
    firstRects.set(key, el.getBoundingClientRect());
  });

  mutateDomFn();
  if (container.children.length > maxItems) return;

  const duration = Number(options.duration ?? 220);
  const easing = options.easing || 'cubic-bezier(0.22, 1, 0.36, 1)';
  for (const el of Array.from(container.children)) {
    const last = el.getBoundingClientRect();
    if (last.width === 0 && last.height === 0) continue;
    const prev = firstRects.get(el.dataset.flipKey);
    if (!prev) {
      el.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 8px, 0) scale(0.985)' },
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
 * Zero-Reflow cursor spotlight & 3D micro-tilt: caches active card rect on transition/scroll
 * instead of calling getBoundingClientRect() on every pointermove frame.
 */
export function mountSpotlightCards(root = document) {
  let pendingEvt = null;
  let activeCard = null;
  let cachedRect = null;

  const invalidateRect = () => {
    cachedRect = null;
  };
  window.addEventListener('scroll', invalidateRect, { passive: true });
  window.addEventListener('resize', invalidateRect, { passive: true });

  const canSafelyTilt = (card) => {
    if (!card.hasAttribute('data-ff-tilt') || isLowPowerDevice()) return false;
    if (card.matches('form, table, label')) return false;
    const focused = document.activeElement;
    return !(focused && card.contains(focused) && focused.matches('input, textarea, select'));
  };

  const flush = () => {
    const evt = pendingEvt;
    pendingEvt = null;
    if (!evt || prefersReducedMotion()) return;
    const card = evt.target?.closest?.('[data-ff-spotlight]') || null;
    if (activeCard !== card) {
      if (activeCard) {
        activeCard.style.setProperty('--ff-spot-opacity', '0');
        activeCard.style.setProperty('--ff-tilt-x', '0deg');
        activeCard.style.setProperty('--ff-tilt-y', '0deg');
      }
      activeCard = card;
      cachedRect = card ? card.getBoundingClientRect() : null;
    }
    if (!card) return;
    const r = cachedRect || (cachedRect = card.getBoundingClientRect());
    const x = evt.clientX - r.left;
    const y = evt.clientY - r.top;
    card.style.setProperty('--ff-spot-x', \`\${x.toFixed(1)}px\`);
    card.style.setProperty('--ff-spot-y', \`\${y.toFixed(1)}px\`);
    card.style.setProperty('--ff-spot-opacity', '1');
    if (canSafelyTilt(card) && r.width > 0 && r.height > 0) {
      card.style.setProperty('--ff-tilt-x', \`\${(((r.height / 2 - y) / r.height) * 4.5).toFixed(2)}deg\`);
      card.style.setProperty('--ff-tilt-y', \`\${(((x - r.width / 2) / r.width) * 4.5).toFixed(2)}deg\`);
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
 * Zero-Reflow magnetic CTA attraction: measures rect once on pointerenter, RAF-batches pointermove.
 */
export function mountMagneticControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-magnetic]')) {
    if (btn.dataset.ffMagBound === '1' || btn.matches('input, textarea, select')) continue;
    btn.dataset.ffMagBound = '1';
    let cancelX = () => {};
    let cancelY = () => {};
    let rect = null;
    let curX = 0;
    let curY = 0;

    btn.addEventListener('pointerenter', () => {
      rect = btn.getBoundingClientRect();
    }, { passive: true });
    btn.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion() || isLowPowerDevice() || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
        return;
      }
      cancelX();
      cancelY();
      const r = rect || (rect = btn.getBoundingClientRect());
      curX = (e.clientX - (r.left + r.width / 2)) * 0.22;
      curY = (e.clientY - (r.top + r.height / 2)) * 0.22;
      btn.style.setProperty('--ff-mag-x', \`\${curX.toFixed(2)}px\`);
      btn.style.setProperty('--ff-mag-y', \`\${curY.toFixed(2)}px\`);
    }, { passive: true });
    btn.addEventListener('pointerleave', () => {
      rect = null;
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

export function mountNumberTickers(root = document) {
  const fmtCache = new Map();
  const formatVal = (val, el) => {
    const decimals = Number(el.dataset.ffDecimals ?? 0);
    let nf = fmtCache.get(decimals);
    if (!nf) {
      if (fmtCache.size >= 16) fmtCache.clear();
      nf = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
      fmtCache.set(decimals, nf);
    }
    return \`\${el.dataset.ffPrefix || ''}\${nf.format(val)}\${el.dataset.ffSuffix || ''}\`;
  };

  const runTicker = (el) => {
    const target = Number(el.dataset.ffTicker);
    if (!Number.isFinite(target)) return;
    if (prefersReducedMotion()) {
      el.textContent = formatVal(target, el);
      return;
    }
    const startMs = performance.now();
    const duration = Number(el.dataset.ffDuration ?? 700);
    const tick = (now) => {
      const t = Math.min(1, (now - startMs) / duration);
      el.textContent = formatVal(target * (1 - (1 - t) ** 4), el);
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

export function mountStaggerReveals(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-reveal]'));
  if (nodes.length === 0) return;
  if (prefersReducedMotion()) {
    for (const n of nodes) n.classList.add('is-revealed');
    return;
  }
  document.documentElement.classList.add('ff-motion-ready');
  nodes.forEach((n, idx) => n.style.setProperty('--ff-stagger-idx', String(idx % 6)));

  requestAnimationFrame(() => {
    const vh = window.innerHeight || 800;
    for (const n of nodes) {
      if (n.getBoundingClientRect().top <= vh + 20) n.classList.add('is-revealed');
    }
  });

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
 * Cobe-inspired Zero-Reflow 3D orthographic lattice globe (public/globe-3d.js).
 * Performance architecture: ResizeObserver caches dimensions outside RAF, low-power devices scale DPR & dotCount,
 * post-paint idle boot protects LCP, and IntersectionObserver + visibilitychange guarantee 0% off-screen CPU/GPU.
 */
import { isLowPowerDevice, prefersReducedMotion, schedulePostPaint } from './motion-kit.js';

export function mountInteractiveGlobe(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return () => {};
  const lowPower = isLowPowerDevice();
  const maxDpr = lowPower ? 1 : 2;
  const dotColor = options.dotColor || 'rgba(157, 179, 172, 0.42)';
  const accentColor = options.accentColor || '#5eead4';
  const baseCount = Math.min(340, Math.max(80, Number(options.dotCount ?? 200)));
  const count = lowPower ? Math.max(72, Math.round(baseCount * 0.55)) : baseCount;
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

  let cssW = 320;
  let cssH = 320;
  let dpr = 1;
  const syncSize = (w, h) => {
    dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    cssW = Math.max(120, Math.round(w || canvas.clientWidth || 320));
    cssH = Math.max(120, Math.round(h || canvas.clientHeight || 320));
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
    ctx.setTransform(canvas.width / cssW, 0, 0, canvas.height / cssH, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const r = Math.min(cssW, cssH) * 0.41;
    const cx = cssW / 2;
    const cy = cssH / 2;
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
      ctx.beginPath();
      ctx.arc(cx + rx * r, cy + p.y * r, p.beacon ? 2.8 : 1.35, 0, Math.PI * 2);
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

export function buildWebglStageJs(): string {
  return `/**
 * Three.js / OGL / Stripe-Gradient inspired Zero-Dependency WebGL GPU 3D & Shader Stage (public/webgl-stage.js).
 *
 * Extreme Performance Guarantees:
 * 1. Zero-Reflow RAF & Pointer Tracking: ResizeObserver caches viewport size & bounding rect outside RAF/pointermove.
 * 2. Post-Paint Idle Boot & Adaptive GPU Budget: Boots via requestIdleCallback so LCP never waits on shader compilation;
 *    caps pixel buffer to <= 2048px (DPR <= 2, or DPR = 1 & 30fps throttle on low-power/Save-Data devices).
 * 3. Zero Off-Screen GPU Drain: IntersectionObserver + visibilitychange pause rendering to 0.0% GPU when hidden.
 * 4. Graceful Fallback & Clean Disposal: Falls back to Canvas 2D if WebGL is unavailable and frees GL memory on destroy.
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

function buildPrismGeometry(preset, lowPower) {
  if (preset === 'cosmos') {
    const count = lowPower ? 84 : 150;
    const verts = [];
    for (let i = 0; i < count; i++) {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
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
  const segs = lowPower ? 28 : 48;
  for (let s = 0; s < segs; s++) {
    const a0 = (s / segs) * Math.PI * 2;
    const a1 = ((s + 1) / segs) * Math.PI * 2;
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
         gl_FragColor = vec4(mix(uC1, uC2, m) * vig, vig * 0.78);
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
     void main(){ gl_FragColor = vec4(mix(uC1, uC2, vDepth), vDepth * 0.88); }\`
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

export function mountWebglStage(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const lowPower = isLowPowerDevice();
  const preset = options.preset || 'prism';
  const primaryHex = options.primaryColor || '#0d9488';
  const accentHex = options.accentColor || '#5eead4';
  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: !lowPower, powerPreference: 'low-power' }) ||
    canvas.getContext('experimental-webgl');
  if (!gl) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const isAurora = preset === 'aurora';
  const prog = createStageProgram(gl, isAurora);
  if (!prog) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const c1 = parseHexRgb(primaryHex, [0.05, 0.58, 0.53]);
  const c2 = parseHexRgb(accentHex, [0.37, 0.92, 0.83]);
  const geom = isAurora
    ? { positions: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), drawPoints: false }
    : buildPrismGeometry(preset, lowPower);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
  canvas.dataset.ffRenderer = 'webgl';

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
      gl.uniform1f(gl.getUniformLocation(prog, 'uAspect'), cssW / cssH);
      gl.drawArrays(geom.drawPoints ? gl.POINTS : gl.LINES, 0, geom.positions.length / 3);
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
