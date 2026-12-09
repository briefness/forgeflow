/**
 * Built-in Zero-Dependency Motion & Interactive UI Kit Templates (`public/motion-kit.css` & `public/motion-kit.js`).
 * Brings Motion (spring physics), FormKit AutoAnimate (FLIP layout transitions), Magic UI / Motion-Primitives
 * (cursor spotlight cards, rotating border beam, magnetic CTAs, tabular number tickers, marquee),
 * View Transitions API, and Cobe-style interactive 3D orthographic canvas globe into every generated Web workspace
 * while remaining 100% offline-ready and compliant with strict `default-src 'self'` sandbox CSP.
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

/* 3. Subtle Conic Border Beam Highlight for Hero / Featured Instrument Panels */
@keyframes ff-beam-spin {
  to {
    transform: rotate(360deg);
  }
}
[data-ff-beam] {
  position: relative;
  overflow: hidden;
}
[data-ff-beam]::after {
  content: "";
  position: absolute;
  inset: -1px;
  padding: 1px;
  border-radius: inherit;
  pointer-events: none;
  background: conic-gradient(
    from 0deg,
    transparent 0deg 290deg,
    var(--ff-beam-color) 338deg,
    transparent 360deg
  );
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  opacity: 0.72;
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
 * magnetic buttons, tabular number tickers, View Transitions wrapper, and an interactive 3D canvas globe.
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
 */
export function mountSpotlightCards(root = document) {
  let pendingEvt = null;
  let activeCard = null;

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
    if (card.hasAttribute('data-ff-tilt') && r.width > 0 && r.height > 0) {
      const rx = (((r.height / 2 - y) / r.height) * 5).toFixed(2);
      const ry = (((x - r.width / 2) / r.width) * 5).toFixed(2);
      card.style.setProperty('--ff-tilt-x', \`\${rx}deg\`);
      card.style.setProperty('--ff-tilt-y', \`\${ry}deg\`);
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
 * Binds magnetic hover attraction and spring release on [data-ff-magnetic] controls.
 */
export function mountMagneticControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-magnetic]')) {
    if (btn.dataset.ffMagBound === '1') continue;
    btn.dataset.ffMagBound = '1';
    let cancelX = () => {};
    let cancelY = () => {};
    let curX = 0;
    let curY = 0;

    btn.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion()) return;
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

export { mountInteractiveGlobe };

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
 * Auto-pauses via IntersectionObserver when scrolled off-screen and respects prefers-reduced-motion.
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
  let disposed = false;

  const drawFrame = () => {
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
      requestAnimationFrame(drawFrame);
    }
  };

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
  });
  window.addEventListener('pointerup', () => {
    dragging = false;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    vel = dx * 0.006;
    yaw += vel;
  });

  const io = new IntersectionObserver((entries) => {
    const next = Boolean(entries[0]?.isIntersecting);
    if (next && !inView) {
      inView = true;
      requestAnimationFrame(drawFrame);
    } else {
      inView = next;
    }
  });
  io.observe(canvas);
  drawFrame();
  return () => {
    disposed = true;
    io.disconnect();
  };
}
`;
}
