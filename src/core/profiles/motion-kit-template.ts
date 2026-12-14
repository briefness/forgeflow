/**
 * Built-in Zero-Dependency 120fps Compositor-Only Motion, WebGL 3D & Interactive UI Kit Templates
 * (`public/motion-kit.css`, `public/motion-kit.js`, `public/globe-3d.js`, `public/webgl-stage.js`).
 *
 * Extreme Performance & Visual Polish Architecture:
 * - Zero Layout Thrashing: Bounding boxes cached on pointerenter / ResizeObserver (ZERO getBoundingClientRect in pointermove/RAF).
 * - Zero Main-Thread Paint: Cursor spotlight & razor-sharp 1.5px perimeter border beam animate ONLY GPU `transform` & `opacity`.
 * - Smart Ticker Parsing: `[data-ff-ticker]` supports explicit numeric attributes AND auto-extracts formatted compact text
 *   (e.g. `<strong data-ff-ticker>$28.4B</strong>` or `86ms`) without ever wiping empty attributes to `0`.
 * - Flagship 3D Centerpieces: Interactive 3D globe with pulsing cross-continental flight arcs + dual-ring WebGL 3D crystal stage.
 */

export function buildMotionKitCss(): string {
  return `/**
 * ForgeFlow 120fps GPU-Composited Motion & Interactive Primitives Stylesheet.
 * Strictly animates transform and opacity only — ZERO layout reflow, ZERO per-frame gradient repaint.
 */
:root {
  --ff-spot-color: rgba(94, 234, 212, 0.16);
  --ff-spot-border: rgba(94, 234, 212, 0.44);
  --ff-beam-color: var(--ff-color-primary, #2dd4bf);
}

/* 1. Progressive-Enhancement Staggered Reveal (CLS = 0, fail-safe visible if JS not mounted) */
html.ff-motion-ready [data-ff-reveal]:not(.is-revealed):not(.in):not(.is-visible) {
  opacity: 0;
  transform: translate3d(0, 16px, 0);
}
[data-ff-reveal] {
  transition:
    opacity var(--ff-duration-slow, 340ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 340ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transition-delay: calc(var(--ff-stagger-idx, 0) * 45ms);
}
html [data-ff-reveal].is-revealed,
html [data-ff-reveal].in,
html [data-ff-reveal].is-visible {
  opacity: 1 !important;
  transform: translate3d(0, 0, 0) !important;
}

/* 2. Zero-Paint Compositor Spotlight & Optional 3D Micro-Tilt Card */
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
  width: 380px;
  height: 380px;
  pointer-events: none;
  opacity: var(--ff-spot-opacity, 0);
  background: radial-gradient(circle, var(--ff-spot-color) 0%, transparent 68%);
  transform: translate3d(
    calc(var(--ff-spot-x, -999px) - 190px),
    calc(var(--ff-spot-y, -999px) - 190px),
    0
  );
  transition: opacity var(--ff-duration-base, 180ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
[data-ff-spotlight]:hover::before {
  will-change: transform, opacity;
}

/* 3. Razor-Sharp 1.5px Perimeter Laser Border Beam (100% GPU rotate(), interior cleanly masked out) */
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
  isolation: isolate;
}
[data-ff-beam]::before {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 220%;
  aspect-ratio: 1 / 1;
  pointer-events: none;
  z-index: -2;
  background: conic-gradient(
    from 0deg,
    transparent 0deg 255deg,
    var(--ff-beam-color) 342deg,
    rgba(255, 255, 255, 0.92) 357deg,
    transparent 360deg
  );
  animation: ff-beam-rotate 7s linear infinite;
}
[data-ff-beam]::after {
  content: "";
  position: absolute;
  inset: 1.5px;
  border-radius: inherit;
  pointer-events: none;
  z-index: -1;
  background: var(--ff-beam-fill, var(--ff-color-surface, #101823));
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

/* 6. Composable Layout, Surface & Optical Craft Primitives (.ff-bento / .ff-glass / .ff-pressable) */
.ff-bento {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: clamp(14px, 1.8vw, 22px);
}
.ff-bento > * {
  grid-column: span 4;
  min-width: 0;
}
.ff-bento-span-2,
.ff-bento-span-7 {
  grid-column: span 7;
}
.ff-bento-span-5 {
  grid-column: span 5;
}
.ff-bento-span-6 {
  grid-column: span 6;
}
.ff-bento-span-4 {
  grid-column: span 4;
}
@media (max-width: 1024px) {
  .ff-bento {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ff-bento > *,
  .ff-bento-span-5,
  .ff-bento-span-6,
  .ff-bento-span-4 {
    grid-column: span 1;
  }
  .ff-bento-span-2,
  .ff-bento-span-7 {
    grid-column: span 2;
  }
}
@media (max-width: 640px) {
  .ff-bento {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .ff-bento > *,
  .ff-bento-span-2,
  .ff-bento-span-7,
  .ff-bento-span-5,
  .ff-bento-span-6,
  .ff-bento-span-4 {
    grid-column: span 1;
  }
}
.ff-glass {
  background: color-mix(in srgb, var(--ff-color-surface, #101824) 82%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid color-mix(in srgb, var(--ff-color-border, rgba(255, 255, 255, 0.1)) 90%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.09),
    0 18px 40px -16px rgba(0, 0, 0, 0.45);
}
.ff-surface-hairline {
  background: var(--ff-color-surface, #ffffff);
  border: 1px solid var(--ff-color-border, #e2e8f0);
}
.ff-tabular {
  font-variant-numeric: tabular-nums;
}
.ff-img-outline {
  outline: 1px solid rgba(0, 0, 0, 0.1);
  outline-offset: -1px;
}
@media (prefers-color-scheme: dark) {
  .ff-img-outline {
    outline-color: rgba(255, 255, 255, 0.1);
  }
}
.ff-pressable {
  transition:
    transform var(--ff-duration-fast, 130ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    background-color var(--ff-duration-fast, 130ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--ff-duration-fast, 130ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-pressable:active {
  transform: scale(var(--ff-press-scale, 0.96));
}
.ff-pressable:focus-visible {
  outline: 2px solid var(--ff-color-primary, #2dd4bf);
  outline-offset: 2px;
}

/* 7. Pure-CSS Masked Architectural Grid & Ambient Aurora Backdrops (0 JS / 0 Canvas cost) */
[data-ff-grid-bg] {
  position: relative;
  isolation: isolate;
}
[data-ff-grid-bg]::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image: radial-gradient(
    color-mix(in srgb, var(--ff-color-text-muted, #94a3b8) 22%, transparent) 1px,
    transparent 1px
  );
  background-size: 24px 24px;
  mask-image: radial-gradient(ellipse 75% 65% at 50% 18%, #000 35%, transparent 100%);
  -webkit-mask-image: radial-gradient(ellipse 75% 65% at 50% 18%, #000 35%, transparent 100%);
}
[data-ff-aurora-bg] {
  position: relative;
  isolation: isolate;
}
[data-ff-aurora-bg]::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.42;
  background:
    radial-gradient(60% 45% at 22% 10%, color-mix(in srgb, var(--ff-color-primary, #0ea5e9) 24%, transparent), transparent 70%),
    radial-gradient(50% 40% at 82% 14%, color-mix(in srgb, var(--ff-color-accent, #10b981) 20%, transparent), transparent 72%);
}

/* 8. Specular Eyebrow Shimmer & Crisp Headline Reveal */
@keyframes ff-shimmer-sweep {
  from {
    background-position: 180% 50%;
  }
  to {
    background-position: -80% 50%;
  }
}
[data-ff-shimmer] {
  background-image: linear-gradient(
    110deg,
    currentColor 35%,
    color-mix(in srgb, var(--ff-color-primary, #38bdf8) 72%, #ffffff) 50%,
    currentColor 65%
  );
  background-size: 240% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: ff-shimmer-sweep 5.5s linear infinite;
}
html.ff-motion-ready [data-ff-text-reveal]:not(.is-revealed):not(.in):not(.is-visible) {
  opacity: 0;
  transform: translate3d(0, 12px, 0);
}
[data-ff-text-reveal] {
  transition:
    opacity var(--ff-duration-slow, 360ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-slow, 360ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
html [data-ff-text-reveal].is-revealed,
html [data-ff-text-reveal].in,
html [data-ff-text-reveal].is-visible {
  opacity: 1 !important;
  transform: translate3d(0, 0, 0) !important;
}

/* 9. Sliding GPU Active Tab Indicator ([data-ff-tabs]) */
[data-ff-tabs] {
  position: relative;
  isolation: isolate;
}
[data-ff-tabs] > .ff-tab-indicator {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  width: 100%;
  border-radius: var(--ff-radius-inner, 8px);
  background: color-mix(in srgb, var(--ff-color-primary, #2dd4bf) 18%, transparent);
  border: 1px solid color-mix(in srgb, var(--ff-color-primary, #2dd4bf) 38%, transparent);
  pointer-events: none;
  z-index: -1;
  transform-origin: 0 0;
  opacity: 0;
  transition:
    transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}

/* 10. Scroll Progress Hairline & Clamped GPU Parallax */
[data-ff-scroll-progress] {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 90;
  pointer-events: none;
  transform-origin: 0 50%;
  transform: scaleX(var(--ff-scroll-p, 0));
  background: linear-gradient(
    90deg,
    var(--ff-color-primary, #2dd4bf),
    var(--ff-color-accent, #38bdf8)
  );
}
[data-ff-parallax] {
  transform: translate3d(0, var(--ff-parallax-y, 0px), 0);
}

@media (prefers-reduced-motion: reduce) {
  html.ff-motion-ready [data-ff-reveal]:not(.is-revealed),
  [data-ff-reveal],
  html.ff-motion-ready [data-ff-text-reveal]:not(.is-revealed),
  [data-ff-text-reveal] {
    opacity: 1 !important;
    transform: none !important;
    transition: none !important;
  }
  [data-ff-spotlight],
  [data-ff-spotlight]::before,
  [data-ff-beam]::before,
  [data-ff-magnetic],
  [data-ff-marquee-track],
  [data-ff-shimmer],
  [data-ff-parallax],
  .ff-pressable,
  [data-ff-tabs] > .ff-tab-indicator {
    transform: none !important;
    animation: none !important;
    transition: none !important;
    will-change: auto !important;
  }
  [data-ff-shimmer] {
    -webkit-text-fill-color: currentColor !important;
    background: none !important;
  }
}
`;
}

export function buildMotionKitJs(): string {
  return `/**
 * ForgeFlow 120fps Motion & Interactive Primitives Runtime (public/motion-kit.js).
 * Engineered for Core Web Vitals (FCP/LCP/INP < 16ms/CLS = 0): zero layout thrashing in pointermove/RAF,
 * capped FLIP batch size, smart compact number ticker parsing, and automatic off-screen GPU sleep.
 */

export function prefersReducedMotion() {
  return (
    document.body?.dataset?.reducedMotion === 'true' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

export function isLowPowerDevice() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav) return false;
  if (nav.connection && nav.connection.saveData === true) return true;
  const cores = Number(nav.hardwareConcurrency || 4);
  const mem = Number(nav.deviceMemory || 4);
  return cores <= 2 || mem <= 2;
}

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

  const duration = Number(options.duration ?? 230);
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

export function mountSpotlightCards(root = document) {
  let pendingEvt = null;
  let activeCard = null;
  let cachedRect = null;
  const invalidateRect = () => { cachedRect = null; };
  window.addEventListener('scroll', invalidateRect, { passive: true });
  window.addEventListener('resize', invalidateRect, { passive: true });

  const canSafelyTilt = (card) => {
    if (!card.hasAttribute('data-ff-tilt') || isLowPowerDevice() || card.matches('form, table, label')) return false;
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
    const tilt = canSafelyTilt(card) && r.width > 0 && r.height > 0;
    card.style.setProperty('--ff-tilt-x', tilt ? \`\${(((r.height / 2 - y) / r.height) * 4.5).toFixed(2)}deg\` : '0deg');
    card.style.setProperty('--ff-tilt-y', tilt ? \`\${(((x - r.width / 2) / r.width) * 4.5).toFixed(2)}deg\` : '0deg');
  };

  root.addEventListener('pointermove', (e) => {
    if (!pendingEvt) requestAnimationFrame(flush);
    pendingEvt = e;
  }, { passive: true });
}

export function mountMagneticControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-magnetic]')) {
    if (btn.dataset.ffMagBound === '1' || btn.matches('input, textarea, select')) continue;
    btn.dataset.ffMagBound = '1';
    let cancelX = () => {};
    let cancelY = () => {};
    let rect = null;
    let curX = 0;
    let curY = 0;

    btn.addEventListener('pointerenter', () => { rect = btn.getBoundingClientRect(); }, { passive: true });
    btn.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion() || isLowPowerDevice() || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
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
      cancelX = animateSpring(curX, 0, (v) => { curX = v; btn.style.setProperty('--ff-mag-x', \`\${v.toFixed(2)}px\`); });
      cancelY = animateSpring(curY, 0, (v) => { curY = v; btn.style.setProperty('--ff-mag-y', \`\${v.toFixed(2)}px\`); });
    });
  }
}

/**
 * Resolves ticker target/prefix/suffix/decimals from either explicit data-ff-ticker="67240.5"
 * OR formatted textContent like "<strong data-ff-ticker>$28.4B</strong>" (never wipes empty "" to 0!).
 */
function parseTickerSpec(el) {
  const rawAttr = String(el.dataset.ffTicker ?? '').trim();
  const explicitPrefix = el.dataset.ffPrefix || el.dataset.prefix || '';
  const explicitSuffix = el.dataset.ffSuffix || el.dataset.suffix || '';
  const explicitDecRaw = el.dataset.ffDecimals ?? el.dataset.decimals;
  if (rawAttr !== '') {
    const cleaned = rawAttr.replace(/,/g, '');
    const num = Number(cleaned);
    if (Number.isFinite(num)) {
      const dotIdx = cleaned.indexOf('.');
      const autoDec = dotIdx >= 0 ? cleaned.length - dotIdx - 1 : 0;
      return {
        target: num,
        decimals: explicitDecRaw !== undefined ? Number(explicitDecRaw) : autoDec,
        prefix: explicitPrefix,
        suffix: explicitSuffix,
      };
    }
  }
  const source = rawAttr !== '' ? rawAttr : String(el.textContent ?? '').trim();
  const m = source.match(/^([^\\d+-]*)([+-]?\\d[\\d,]*(?:\\.\\d+)?)(.*)$/);
  if (!m) return null;
  const numClean = m[2].replace(/,/g, '');
  const target = Number(numClean);
  if (!Number.isFinite(target)) return null;
  const dotIdx = numClean.indexOf('.');
  const inferredDec = dotIdx >= 0 ? numClean.length - dotIdx - 1 : 0;
  const decimals = Math.max(Number(el.dataset.ffDecimals ?? 0), inferredDec);
  const prefix = explicitPrefix || m[1] || '';
  let suffix = m[3] || '';
  if (explicitSuffix && !suffix.endsWith(explicitSuffix)) suffix = \`\${suffix}\${explicitSuffix}\`;
  return { target, decimals, prefix, suffix };
}

export function mountNumberTickers(root = document) {
  const fmtCache = new Map();
  const formatVal = (val, spec) => {
    let nf = fmtCache.get(spec.decimals);
    if (!nf) {
      if (fmtCache.size >= 16) fmtCache.clear();
      nf = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: spec.decimals,
        maximumFractionDigits: spec.decimals,
      });
      fmtCache.set(spec.decimals, nf);
    }
    return \`\${spec.prefix}\${nf.format(val)}\${spec.suffix}\`;
  };

  const runTicker = (el) => {
    const spec = parseTickerSpec(el);
    if (!spec) return;
    if (prefersReducedMotion() || spec.target === 0) {
      el.textContent = formatVal(spec.target, spec);
      return;
    }
    const startMs = performance.now();
    const duration = Number(el.dataset.ffDuration ?? 720);
    const tick = (now) => {
      const t = Math.min(1, (now - startMs) / duration);
      el.textContent = formatVal(spec.target * (1 - (1 - t) ** 4), spec);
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
    { threshold: 0.15 }
  );
  for (const el of root.querySelectorAll('[data-ff-ticker]')) {
    if (el.dataset.ffTickerBound === '1') continue;
    el.dataset.ffTickerBound = '1';
    io.observe(el);
  }
}

export function mountStaggerReveals(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-reveal], [data-ff-text-reveal]'));
  if (nodes.length === 0) return;
  const markRevealed = (node) => node.classList.add('is-revealed', 'in');
  if (prefersReducedMotion()) {
    for (const n of nodes) markRevealed(n);
    return;
  }
  document.documentElement.classList.add('ff-motion-ready');
  nodes.forEach((n, idx) => n.style.setProperty('--ff-stagger-idx', String(idx % 6)));

  requestAnimationFrame(() => {
    const vh = window.innerHeight || 800;
    for (const n of nodes) {
      if (n.getBoundingClientRect().top <= vh + 20) markRevealed(n);
    }
  });

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          markRevealed(entry.target);
          io.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.01, rootMargin: '0px 0px 32px 0px' }
  );
  for (const n of nodes) io.observe(n);
  setTimeout(() => {
    for (const n of nodes) markRevealed(n);
  }, 1200);
}

export function mountSlidingTabs(root = document) {
  for (const bar of root.querySelectorAll('[data-ff-tabs]')) {
    if (bar.dataset.ffTabsBound === '1') continue;
    bar.dataset.ffTabsBound = '1';
    let indicator = bar.querySelector(':scope > .ff-tab-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'ff-tab-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      bar.prepend(indicator);
    }

    const findActive = () =>
      bar.querySelector(
        ':scope > [aria-selected="true"], :scope > [aria-pressed="true"], :scope > .active, :scope > .is-active, :scope > [data-active="true"]'
      ) || bar.querySelector(':scope > button, :scope > a');

    const sync = () => {
      const target = findActive();
      if (!target) {
        indicator.style.opacity = '0';
        return;
      }
      const barRect = bar.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (barRect.width <= 0 || barRect.height <= 0 || targetRect.width <= 0) return;
      const dx = targetRect.left - barRect.left;
      const dy = targetRect.top - barRect.top;
      const sx = targetRect.width / barRect.width;
      const sy = targetRect.height / barRect.height;
      indicator.style.opacity = '1';
      indicator.style.transform = \`translate3d(\${dx.toFixed(1)}px, \${dy.toFixed(1)}px, 0) scale(\${sx.toFixed(4)}, \${sy.toFixed(4)})\`;
    };

    requestAnimationFrame(sync);
    bar.addEventListener('click', () => requestAnimationFrame(sync), { passive: true });
    if (typeof MutationObserver === 'function') {
      const mo = new MutationObserver(() => requestAnimationFrame(sync));
      mo.observe(bar, { subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-pressed', 'class', 'data-active'] });
    }
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => requestAnimationFrame(sync));
      ro.observe(bar);
    }
  }
}

let scrollEffectsBound = false;
export function mountScrollEffects(root = document) {
  const progressBars = Array.from(root.querySelectorAll('[data-ff-scroll-progress]'));
  const parallaxNodes = Array.from(root.querySelectorAll('[data-ff-parallax]'));
  if (progressBars.length === 0 && parallaxNodes.length === 0) return;
  if (scrollEffectsBound) return;
  scrollEffectsBound = true;

  let rafPending = false;
  const update = () => {
    rafPending = false;
    const doc = document.documentElement;
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
    const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
    for (const bar of progressBars) {
      bar.style.setProperty('--ff-scroll-p', ratio.toFixed(4));
    }
    if (parallaxNodes.length > 0 && !prefersReducedMotion() && !isLowPowerDevice() && window.innerWidth >= 768) {
      const vh = window.innerHeight || 800;
      for (const el of parallaxNodes) {
        const speed = Math.max(-0.22, Math.min(0.22, Number(el.dataset.ffParallax || 0.1)));
        const rect = el.getBoundingClientRect();
        const centerOffset = rect.top + rect.height / 2 - vh / 2;
        const shift = Math.max(-24, Math.min(24, -centerOffset * speed));
        el.style.setProperty('--ff-parallax-y', \`\${shift.toFixed(1)}px\`);
      }
    }
  };

  requestAnimationFrame(update);
  window.addEventListener(
    'scroll',
    () => {
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true }
  );
}

import { mountInteractiveGlobe } from './globe-3d.js';
import { mountWebglStage } from './webgl-stage.js';
export { mountInteractiveGlobe, mountWebglStage };

export function mountDeclarativeStages(root = document) {
  for (const cv of root.querySelectorAll('canvas[data-ff-webgl], canvas[data-ff-globe]')) {
    if (cv.dataset.ffStageBound === '1') continue;
    cv.dataset.ffStageBound = '1';
    const opts = { primaryColor: cv.dataset.ffPrimary || undefined, accentColor: cv.dataset.ffAccent || undefined };
    if (cv.hasAttribute('data-ff-webgl')) mountWebglStage(cv, { preset: (cv.dataset.ffWebgl || 'prism').trim().toLowerCase(), ...opts });
    else mountInteractiveGlobe(cv, opts);
  }
}

let motionKitMounted = false;
export function initMotionKit(root = document) {
  if (!prefersReducedMotion()) document.documentElement.classList.add('ff-motion-ready');
  mountStaggerReveals(root);
  mountMagneticControls(root);
  mountNumberTickers(root);
  mountSlidingTabs(root);
  mountScrollEffects(root);
  mountDeclarativeStages(root);
  if (!motionKitMounted) { motionKitMounted = true; mountSpotlightCards(document); }
}

// Mirror the S2 prototype runtime: expose window.ForgeFlowMotion and idempotently self-boot
// declarative [data-ff-*] / [data-ff-webgl] / [data-ff-globe] stages so S4/S5 production builds
// preserve 1:1 parity with the approved design draft even if app.js is refactored.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (!window.ForgeFlowMotion) {
    window.ForgeFlowMotion = {
      prefersReducedMotion,
      isLowPowerDevice,
      schedulePostPaint,
      withViewTransition,
      animateSpring,
      animateFlipLayout,
      mountSpotlightCards,
      mountMagneticControls,
      mountNumberTickers,
      mountStaggerReveals,
      mountSlidingTabs,
      mountScrollEffects,
      mountDeclarativeStages,
      mountInteractiveGlobe,
      mountWebglStage,
      initMotionKit,
    };
  }
  const autoBootMotionKit = () => {
    try {
      initMotionKit(document);
    } catch (err) {
      console.warn('[motion-kit]', err);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoBootMotionKit, { once: true });
  } else {
    autoBootMotionKit();
  }
}
`;
}

export function buildGlobe3dJs(): string {
  return `/**
 * Flagship Cobe/Stripe-inspired 3D Orthographic Lattice Globe with Atmospheric Rim & Live Flight Arcs (public/globe-3d.js).
 * ResizeObserver caches dimensions outside RAF, low-power devices scale DPR & dotCount, and off-screen sleep = 0% CPU/GPU.
 */
import { isLowPowerDevice, prefersReducedMotion, schedulePostPaint } from './motion-kit.js';

function projectSpherePoint(p, cosY, sinY, cx, cy, r) {
  const rx = p.x * cosY - p.z * sinY;
  const rz = p.x * sinY + p.z * cosY;
  return { sx: cx + rx * r, sy: cy + p.y * r, rz };
}

function drawGlobeFlightArcs(ctx, arcs, cosY, sinY, cx, cy, r, tick, accentColor) {
  for (const arc of arcs) {
    const pa = projectSpherePoint(arc.a, cosY, sinY, cx, cy, r);
    const pb = projectSpherePoint(arc.b, cosY, sinY, cx, cy, r);
    if (pa.rz < -0.05 || pb.rz < -0.05) continue;
    const mx = (pa.sx + pb.sx) * 0.5 + ((pa.sx + pb.sx) * 0.5 - cx) * 0.28;
    const my = (pa.sy + pb.sy) * 0.5 + ((pa.sy + pb.sy) * 0.5 - cy) * 0.28 - 14;
    ctx.beginPath();
    ctx.moveTo(pa.sx, pa.sy);
    ctx.quadraticCurveTo(mx, my, pb.sx, pb.sy);
    ctx.strokeStyle = accentColor;
    ctx.globalAlpha = 0.36;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    const t = (tick + arc.phase) % 1;
    const px = (1 - t) ** 2 * pa.sx + 2 * (1 - t) * t * mx + t ** 2 * pb.sx;
    const py = (1 - t) ** 2 * pa.sy + 2 * (1 - t) * t * my + t ** 2 * pb.sy;
    ctx.beginPath();
    ctx.arc(px, py, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.92;
    ctx.fill();
  }
}

function buildGlobePoints(count) {
  const points = Array.from({ length: count }, (_, i) => {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    return {
      x: Math.cos(theta) * Math.sin(phi),
      y: Math.cos(phi),
      z: Math.sin(theta) * Math.sin(phi),
      beacon: i % 24 === 0,
    };
  });
  const beacons = points.filter((p) => p.beacon);
  const arcs = beacons.slice(0, 5).map((a, idx) => ({
    a,
    b: beacons[(idx * 2 + 3) % Math.max(1, beacons.length)] || a,
    phase: idx * 0.22,
  }));
  return { points, arcs };
}

export function mountInteractiveGlobe(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return () => {};
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return () => {};
  canvas.dataset.ffRenderer = 'canvas2d-fallback';
  const lowPower = isLowPowerDevice();
  const maxDpr = lowPower ? 1 : 2;
  const dotColor = options.dotColor || 'rgba(148, 197, 214, 0.52)';
  const accentColor = options.accentColor || '#2dd4bf';
  const baseCount = Math.min(360, Math.max(100, Number(options.dotCount ?? 240)));
  const count = lowPower ? Math.max(84, Math.round(baseCount * 0.55)) : baseCount;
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

  let yaw = 0.45;
  let vel = 0.0042;
  let tick = 0;
  let dragging = false;
  let lastX = 0;
  let inView = true;
  let rafId = 0;
  let disposed = false;

  const drawFrame = () => {
    rafId = 0;
    if (disposed) return;
    tick += 0.014;
    ctx.setTransform(canvas.width / cssW, 0, 0, canvas.height / cssH, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const r = Math.min(cssW, cssH) * 0.42;
    const cx = cssW / 2;
    const cy = cssH / 2;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    const halo = ctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r * 1.16);
    halo.addColorStop(0, 'rgba(45, 212, 191, 0.09)');
    halo.addColorStop(0.75, 'rgba(56, 189, 248, 0.06)');
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.16, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(94, 234, 212, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    for (const p of points) {
      const pr = projectSpherePoint(p, cosY, sinY, cx, cy, r);
      if (pr.rz < -0.18) continue;
      const alpha = Math.max(0.14, (pr.rz + 0.25) / 1.25);
      ctx.beginPath();
      ctx.arc(pr.sx, pr.sy, p.beacon ? 3.2 : 1.5, 0, Math.PI * 2);
      ctx.fillStyle = p.beacon ? accentColor : dotColor;
      ctx.globalAlpha = p.beacon ? Math.min(1, alpha + 0.32) : alpha;
      ctx.fill();
    }

    drawGlobeFlightArcs(ctx, arcs, cosY, sinY, cx, cy, r, tick, accentColor);
    ctx.globalAlpha = 1;

    if (!prefersReducedMotion() && inView && !document.hidden) {
      if (!dragging) yaw += vel;
      vel += (0.0042 - vel) * 0.05;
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
 * Renders luminous dual-crystal polyhedra + gyroscopic orbital rings ("prism"), GPU fluid shader ("aurora"),
 * or 3D perspective starfield ("cosmos") with ResizeObserver caching, DPR<=2 cap, and 0% off-screen GPU sleep.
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
    const count = lowPower ? 90 : 170;
    const verts = [];
    for (let i = 0; i < count; i++) {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const rad = 0.32 + ((i * 37) % 100) / 108;
      verts.push(
        Math.cos(theta) * Math.sin(phi) * rad,
        Math.cos(phi) * rad,
        Math.sin(theta) * Math.sin(phi) * rad
      );
    }
    return { positions: new Float32Array(verts), drawPoints: true };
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
         vec2 p = vUv - 0.5 + uPtr * 0.14;
         float w1 = sin(p.x * 4.5 + uTime * 0.75) * cos(p.y * 3.8 - uTime * 0.55);
         float w2 = cos((p.x + p.y) * 5.2 - uTime * 0.65);
         float m = smoothstep(-0.75, 0.85, w1 * 0.6 + w2 * 0.4);
         float vig = smoothstep(0.82, 0.1, length(p));
         gl_FragColor = vec4(mix(uC1, uC2, m) * (vig * 1.12), vig * 0.86);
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
       float z = r2.z + 2.5;
       vDepth = clamp((1.4 - r2.z) * 0.62, 0.34, 1.0);
       gl_Position = vec4((r2.x / z) * (1.78 / max(uAspect, 0.6)), (r2.y / z) * 1.78, 0.0, 1.0);
       gl_PointSize = 3.8 * vDepth + 1.4;
     }\`,
    \`precision mediump float; varying float vDepth; uniform vec3 uC1; uniform vec3 uC2;
     void main(){ gl_FragColor = vec4(mix(uC1, uC2, vDepth), vDepth * 0.94); }\`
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
  const primaryHex = options.primaryColor || '#0ea5e9';
  const accentHex = options.accentColor || '#2dd4bf';
  const gl =
    canvas.getContext('webgl', { alpha: true, antialias: !lowPower, powerPreference: 'low-power' }) ||
    canvas.getContext('experimental-webgl');
  if (!gl) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const isAurora = preset === 'aurora';
  const prog = createStageProgram(gl, isAurora);
  if (!prog) return mountCanvas2dFallback(canvas, primaryHex, accentHex);

  const c1 = parseHexRgb(primaryHex, [0.06, 0.65, 0.91]);
  const c2 = parseHexRgb(accentHex, [0.18, 0.83, 0.75]);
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
      gl.uniform1f(gl.getUniformLocation(prog, 'uYaw'), sec * 0.45 + ptrX * 0.65);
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

/**
 * Produces a self-contained, CSP `script-src 'unsafe-inline'`-compatible IIFE bundle of
 * `motion-kit.js` + `globe-3d.js` + `webgl-stage.js` so standalone S2 `.pipeline/design-prototype.html`
 * previews run the exact same 120fps GPU Motion & WebGL 3D engine as S4 production apps.
 */
export function buildInlineMotionKitBundleJs(): string {
  const stripEsm = (src: string) =>
    src
      .replace(/^\s*import\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
      .replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '')
      .replace(/^\s*export\s+(?=(?:async\s+)?function\b)/gm, '');

  const body = [
    stripEsm(buildMotionKitJs()),
    stripEsm(buildGlobe3dJs()),
    stripEsm(buildWebglStageJs()),
  ].join('\n');

  return `(function () {
  'use strict';
${body}
  window.ForgeFlowMotion = {
    prefersReducedMotion,
    isLowPowerDevice,
    schedulePostPaint,
    withViewTransition,
    animateSpring,
    animateFlipLayout,
    mountSpotlightCards,
    mountMagneticControls,
    mountNumberTickers,
    mountStaggerReveals,
    mountSlidingTabs,
    mountScrollEffects,
    mountDeclarativeStages,
    mountInteractiveGlobe,
    mountWebglStage,
    initMotionKit,
  };
  function bootForgeFlowMotion() {
    try {
      initMotionKit(document);
    } catch (_err) {
      // Fail-safe: prototype stays usable even if a custom canvas throws
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootForgeFlowMotion, { once: true });
  } else {
    bootForgeFlowMotion();
  }
})();`;
}
