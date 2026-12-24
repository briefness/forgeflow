/** ForgeFlow 120fps Motion & Interactive Primitives JS Runtime (`public/motion-kit.js`). */
export function buildMotionKitJs(): string {
  return `/**
 * ForgeFlow 120fps Motion & Interactive Primitives Runtime (public/motion-kit.js).
 * Core Web Vitals budget: zero layout thrashing in pointermove/RAF, passive scroll, off-screen GPU sleep.
 */

export function prefersReducedMotion() {
  return document.body?.dataset?.reducedMotion === 'true'
    || (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export function isLowPowerDevice() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav) return false;
  return nav.connection?.saveData === true || Number(nav.hardwareConcurrency || 4) <= 2 || Number(nav.deviceMemory || 4) <= 2;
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
  return !prefersReducedMotion() && typeof document.startViewTransition === 'function'
    ? document.startViewTransition(() => mutateFn())
    : mutateFn();
}

export const SPRING_PRESETS = Object.freeze({
  snappy: Object.freeze({ stiffness: 380, damping: 32, mass: 1 }),
  apple: Object.freeze({ stiffness: 260, damping: 28, mass: 1 }),
  smooth: Object.freeze({ stiffness: 220, damping: 26, mass: 1 }),
  gentle: Object.freeze({ stiffness: 150, damping: 22, mass: 1 }),
  bouncy: Object.freeze({ stiffness: 300, damping: 18, mass: 0.9 }),
});

export function animateSpring(from, to, onUpdate, config = {}) {
  if (prefersReducedMotion() || from === to) { onUpdate(to); return () => {}; }
  const presetKey = typeof config === 'string' ? config : config?.preset;
  const preset = presetKey && SPRING_PRESETS[presetKey] ? SPRING_PRESETS[presetKey] : null;
  const opts = typeof config === 'object' && config ? config : {};
  const stiffness = Number(opts.stiffness ?? preset?.stiffness ?? 220);
  const damping = Number(opts.damping ?? preset?.damping ?? 24);
  const mass = Math.max(0.1, Number(opts.mass ?? preset?.mass ?? 1));
  const restDelta = Number(opts.restDelta ?? 0.002);
  let pos = from, vel = Number(opts.initialVelocity ?? 0), lastTs = performance.now(), rafId = 0;
  const step = (now) => {
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    vel += ((-stiffness * (pos - to) - damping * vel) / mass) * dt;
    pos += vel * dt;
    if (Math.abs(vel) < restDelta && Math.abs(to - pos) < restDelta) { onUpdate(to); return; }
    onUpdate(pos);
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
  return () => cancelAnimationFrame(rafId);
}

export function animateFlipLayout(container, mutateDomFn, options = {}) {
  const maxItems = Number(options.maxItems ?? 48);
  if (!container || prefersReducedMotion() || isLowPowerDevice() || typeof Element.prototype.animate !== 'function' || container.children.length > maxItems) {
    mutateDomFn(); return;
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
      el.animate([{ opacity: 0, transform: 'translate3d(0, 10px, 0) scale(0.98)' }, { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }], { duration, easing });
    } else if (Math.abs(prev.left - last.left) > 0.5 || Math.abs(prev.top - last.top) > 0.5) {
      el.animate([{ transform: \`translate3d(\${prev.left - last.left}px, \${prev.top - last.top}px, 0)\` }, { transform: 'translate3d(0, 0, 0)' }], { duration, easing });
    }
  }
}

export function mountSpotlightCards(root = document) {
  let pendingEvt = null, activeCard = null, cachedRect = null;
  const invalidateRect = () => { cachedRect = null; };
  window.addEventListener('scroll', invalidateRect, { passive: true });
  window.addEventListener('resize', invalidateRect, { passive: true });
  const canSafelyTilt = (card) => {
    if ((!card.hasAttribute('data-ff-tilt') && !card.hasAttribute('data-ff-glare-card')) || isLowPowerDevice() || card.matches('form, table, label')) return false;
    const focused = document.activeElement;
    return !(focused && card.contains(focused) && focused.matches('input, textarea, select'));
  };
  const flush = () => {
    const evt = pendingEvt; pendingEvt = null;
    if (!evt || prefersReducedMotion()) return;
    const card = evt.target?.closest?.('[data-ff-spotlight], [data-ff-glow-border], [data-ff-glare-card], .spotlight') || null;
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
    const x = evt.clientX - r.left, y = evt.clientY - r.top;
    card.style.setProperty('--ff-spot-x', \`\${x.toFixed(1)}px\`);
    card.style.setProperty('--ff-spot-y', \`\${y.toFixed(1)}px\`);
    card.style.setProperty('--spot-x', \`\${x.toFixed(1)}px\`);
    card.style.setProperty('--spot-y', \`\${y.toFixed(1)}px\`);
    card.style.setProperty('--ff-spot-opacity', '1');
    const tilt = canSafelyTilt(card) && r.width > 0 && r.height > 0;
    card.style.setProperty('--ff-tilt-x', tilt ? \`\${(((r.height / 2 - y) / r.height) * 4.5).toFixed(2)}deg\` : '0deg');
    card.style.setProperty('--ff-tilt-y', tilt ? \`\${(((x - r.width / 2) / r.width) * 4.5).toFixed(2)}deg\` : '0deg');
  };
  root.addEventListener('pointermove', (e) => { if (!pendingEvt) requestAnimationFrame(flush); pendingEvt = e; }, { passive: true });
}

export function mountMagneticControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-magnetic]')) {
    if (btn.dataset.ffMagBound === '1' || btn.matches('input, textarea, select')) continue;
    btn.dataset.ffMagBound = '1';
    let cancelX = () => {}, cancelY = () => {}, rect = null, curX = 0, curY = 0;
    btn.addEventListener('pointerenter', () => { rect = btn.getBoundingClientRect(); }, { passive: true });
    btn.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion() || isLowPowerDevice() || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
      cancelX(); cancelY();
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

function parseTickerSpec(el) {
  const rawAttr = String(el.dataset.ffTicker ?? '').trim();
  const explicitPrefix = el.dataset.ffPrefix || el.dataset.prefix || '';
  const explicitSuffix = el.dataset.ffSuffix || el.dataset.suffix || '';
  const explicitDecRaw = el.dataset.ffDecimals ?? el.dataset.decimals;
  if (rawAttr !== '') {
    const cleaned = rawAttr.replace(/,/g, ''), num = Number(cleaned);
    if (Number.isFinite(num)) {
      const dot = cleaned.indexOf('.');
      return { target: num, decimals: explicitDecRaw !== undefined ? Number(explicitDecRaw) : (dot >= 0 ? cleaned.length - dot - 1 : 0), prefix: explicitPrefix, suffix: explicitSuffix };
    }
  }
  const source = rawAttr !== '' ? rawAttr : String(el.textContent ?? '').trim();
  const m = source.match(/^([^\\d+-]*)([+-]?\\d[\\d,]*(?:\\.\\d+)?)(.*)$/);
  if (!m) return null;
  const numClean = m[2].replace(/,/g, ''), target = Number(numClean);
  if (!Number.isFinite(target)) return null;
  const dot = numClean.indexOf('.');
  let suffix = m[3] || '';
  if (explicitSuffix && !suffix.endsWith(explicitSuffix)) suffix = \`\${suffix}\${explicitSuffix}\`;
  return { target, decimals: Math.max(Number(el.dataset.ffDecimals ?? 0), dot >= 0 ? numClean.length - dot - 1 : 0), prefix: explicitPrefix || m[1] || '', suffix };
}

export function mountNumberTickers(root = document) {
  const fmtCache = new Map();
  const formatVal = (val, spec) => {
    let nf = fmtCache.get(spec.decimals);
    if (!nf) {
      if (fmtCache.size >= 16) fmtCache.clear();
      nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: spec.decimals, maximumFractionDigits: spec.decimals });
      fmtCache.set(spec.decimals, nf);
    }
    return \`\${spec.prefix}\${nf.format(val)}\${spec.suffix}\`;
  };
  const runTicker = (el) => {
    const spec = parseTickerSpec(el);
    if (!spec) return;
    if (prefersReducedMotion() || spec.target === 0) { el.textContent = formatVal(spec.target, spec); return; }
    const startMs = performance.now(), duration = Number(el.dataset.ffDuration ?? 720);
    const tick = (now) => {
      const t = Math.min(1, (now - startMs) / duration);
      el.textContent = formatVal(spec.target * (1 - (1 - t) ** 4), spec);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); runTicker(e.target); }
  }, { threshold: 0.15 });
  for (const el of root.querySelectorAll('[data-ff-ticker]')) {
    if (el.dataset.ffTickerBound === '1') continue;
    el.dataset.ffTickerBound = '1';
    io.observe(el);
  }
}

export function mountStaggerReveals(root = document) {
  for (const group of root.querySelectorAll('[data-ff-stagger-group], .stagger')) {
    if (group.dataset.ffStaggerBound === '1') continue;
    group.dataset.ffStaggerBound = '1';
    Array.from(group.children).filter((el) => !el.matches('script, style, template')).slice(0, 12).forEach((child, idx) => {
      if (!child.hasAttribute('data-ff-reveal') && !child.hasAttribute('data-ff-blur-in')) child.setAttribute('data-ff-reveal', '');
      child.style.setProperty('--ff-stagger-idx', String(idx));
    });
  }
  const nodes = Array.from(root.querySelectorAll('[data-ff-reveal], [data-ff-text-reveal], [data-ff-blur-in], [data-ff-stagger-group], .stagger, .reveal, .scroll-reveal, [data-reveal]'));
  const markRevealed = (node) => { node.classList.add('is-revealed', 'in'); node.classList.add('is-visible'); };
  const rescueStrandedOpacityZero = () => {
    const scope = root.querySelector?.('main') || root.body || root;
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    for (const el of scope.querySelectorAll('section, article, [class*="card"], [class*="bento"], .stagger, .stagger > *, .reveal, [data-ff-reveal], [data-ff-blur-in]')) {
      if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.closest('[hidden], [role="dialog"], [aria-modal="true"], .toast, .toast-region, .ff-toast, .ff-modal-backdrop, .ff-drawer-backdrop, .ff-cmdk-backdrop, [data-ff-story-panel]')) continue;
      if ((el.textContent || '').trim().length < 2) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.pointerEvents === 'none') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 24 || parseFloat(st.opacity || '1') >= 0.08) continue;
      markRevealed(el);
      const p = el.parentElement;
      if (p && (p.classList.contains('stagger') || p.hasAttribute('data-ff-stagger-group'))) markRevealed(p);
      if (parseFloat(getComputedStyle(el).opacity || '1') < 0.08) { el.style.opacity = '1'; el.style.transform = 'none'; }
    }
  };
  if (!nodes.length) { setTimeout(rescueStrandedOpacityZero, 1100); return; }
  if (prefersReducedMotion()) { nodes.forEach(markRevealed); rescueStrandedOpacityZero(); return; }
  document.documentElement.classList.add('ff-motion-ready');
  nodes.forEach((n, idx) => { if (!n.style.getPropertyValue('--ff-stagger-idx')) n.style.setProperty('--ff-stagger-idx', String(idx % 6)); });
  requestAnimationFrame(() => {
    const vh = window.innerHeight || 800;
    for (const n of nodes) if (n.getBoundingClientRect().top <= vh + 20) markRevealed(n);
  });
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { markRevealed(e.target); io.unobserve(e.target); }
  }, { threshold: 0.01, rootMargin: '0px 0px 48px 0px' });
  nodes.forEach((n) => io.observe(n));
  setTimeout(() => { nodes.forEach(markRevealed); rescueStrandedOpacityZero(); }, 1100);
}

export function mountSlidingTabs(root = document) {
  const hasVisibleBg = (st) => {
    if (st.backgroundImage && st.backgroundImage !== 'none') return true;
    const m = String(st.backgroundColor || '').match(/^rgba?\\(([^)]+)\\)$/i);
    if (!m) return false;
    const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
    return parts.length < 4 ? true : (parts[3] || 0) > 0.05;
  };
  for (const bar of root.querySelectorAll('[data-ff-tabs]')) {
    if (bar.dataset.ffTabsBound === '1') continue;
    bar.dataset.ffTabsBound = '1';
    if (bar.querySelector(':scope > [aria-hidden="true"][class*="pill"], :scope > [aria-hidden="true"][class*="indicator"]:not(.ff-tab-indicator), :scope > [aria-hidden="true"][class*="thumb"], :scope > [aria-hidden="true"][class*="slider"]')) continue;
    let indicator = bar.querySelector(':scope > .ff-tab-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'ff-tab-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      bar.prepend(indicator);
    }
    const findActive = () => bar.querySelector(':scope > [aria-selected="true"], :scope > [aria-pressed="true"], :scope > .active, :scope > .is-active, :scope > [data-active="true"]') || bar.querySelector(':scope > button, :scope > a');
    const sync = () => {
      const target = findActive();
      if (!target) { indicator.style.opacity = '0'; return; }
      const ts = getComputedStyle(target);
      if (hasVisibleBg(ts)) { indicator.style.opacity = '0'; return; }
      const br = bar.getBoundingClientRect(), tr = target.getBoundingClientRect();
      if (br.width <= 0 || br.height <= 0 || tr.width <= 0) return;
      const dx = tr.left - br.left - (bar.clientLeft || 0);
      const dy = tr.top - br.top - (bar.clientTop || 0);
      const barRadius = parseFloat(getComputedStyle(bar).borderRadius) || 0;
      const tabRadius = ts.borderRadius;
      indicator.style.borderRadius = tabRadius && tabRadius !== '0px' ? tabRadius : (barRadius >= 100 ? '999px' : 'var(--ff-radius-inner, 8px)');
      indicator.style.width = \`\${tr.width.toFixed(1)}px\`;
      indicator.style.height = \`\${tr.height.toFixed(1)}px\`;
      indicator.style.transform = \`translate3d(\${dx.toFixed(1)}px, \${dy.toFixed(1)}px, 0)\`;
      indicator.style.opacity = '1';
    };
    requestAnimationFrame(sync);
    bar.addEventListener('click', () => requestAnimationFrame(sync), { passive: true });
    if (typeof MutationObserver === 'function') new MutationObserver(() => requestAnimationFrame(sync)).observe(bar, { subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-pressed', 'class', 'data-active'] });
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => requestAnimationFrame(sync)).observe(bar);
  }
}

let scrollEffectsBound = false;
export function mountScrollEffects(root = document) {
  const progressBars = Array.from(root.querySelectorAll('[data-ff-scroll-progress]'));
  const parallaxNodes = Array.from(root.querySelectorAll('[data-ff-parallax]'));
  if ((!progressBars.length && !parallaxNodes.length) || scrollEffectsBound) return;
  scrollEffectsBound = true;
  let rafPending = false;
  const update = () => {
    rafPending = false;
    const ratio = Math.max(0, Math.min(1, window.scrollY / Math.max(1, document.documentElement.scrollHeight - window.innerHeight)));
    for (const bar of progressBars) {
      bar.style.setProperty('--ff-scroll-p', ratio.toFixed(4));
      bar.style.transform = \`scaleX(\${ratio.toFixed(4)})\`;
    }
    if (parallaxNodes.length && !prefersReducedMotion() && !isLowPowerDevice() && window.innerWidth >= 768) {
      const vh = window.innerHeight || 800;
      for (const el of parallaxNodes) {
        const speed = Math.max(-0.22, Math.min(0.22, Number(el.dataset.ffParallax || 0.1)));
        const r = el.getBoundingClientRect();
        const shift = Math.max(-24, Math.min(24, -(r.top + r.height / 2 - vh / 2) * speed));
        el.style.setProperty('--ff-parallax-y', \`\${shift.toFixed(1)}px\`);
      }
    }
  };
  requestAnimationFrame(update);
  window.addEventListener('scroll', () => { if (!rafPending) { rafPending = true; requestAnimationFrame(update); } }, { passive: true });
}

import { mountInteractiveGlobe } from './globe-3d.js';
import { mountWebglStage } from './webgl-stage.js';
export { mountInteractiveGlobe, mountWebglStage };

export function pulseStage(detail = {}) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ff:stage-pulse', { detail }));
}

let stageCausalityBound = false;
export function mountDeclarativeStages(root = document) {
  for (const cv of root.querySelectorAll('canvas[data-ff-webgl], canvas[data-ff-scene], canvas[data-ff-globe], canvas[data-webgl], canvas[data-globe]')) {
    if (cv.dataset.ffStageBound === '1') continue;
    cv.dataset.ffStageBound = '1';
    const d = cv.dataset;
    const opts = {
      primaryColor: d.ffPrimary || d.primary || undefined, accentColor: d.ffAccent || d.accent || undefined,
      bgColor: d.ffBg || undefined, mode: d.ffMode || undefined,
      scene: cv.getAttribute('data-ff-scene') || undefined,
      intensity: d.ffIntensity !== undefined ? Number(d.ffIntensity) : undefined,
      speed: d.ffSpeed !== undefined ? Number(d.ffSpeed) : undefined,
      scale: d.ffScale !== undefined ? Number(d.ffScale) : undefined,
      offsetX: d.ffOffsetX !== undefined ? Number(d.ffOffsetX) : undefined,
      offsetY: d.ffOffsetY !== undefined ? Number(d.ffOffsetY) : undefined,
    };
    if (cv.hasAttribute('data-ff-webgl') || cv.hasAttribute('data-webgl') || cv.hasAttribute('data-ff-scene')) {
      mountWebglStage(cv, { preset: (d.ffWebgl || d.webgl || 'orbital-sculpture').trim().toLowerCase(), ...opts });
    } else mountInteractiveGlobe(cv, opts);
  }
  if (!stageCausalityBound && typeof document !== 'undefined') {
    stageCausalityBound = true;
    document.addEventListener('click', (e) => {
      const tr = e.target?.closest?.('[data-ff-stage-trigger], [data-ff-tabs] > button, [data-ff-story-step]');
      if (!tr) return;
      const isTrigger = tr.hasAttribute('data-ff-stage-trigger');
      pulseStage({
        intensity: isTrigger ? 0.78 : 0.42,
        spin: isTrigger ? 0.032 : 0.014,
        zoom: tr.dataset.ffStageZoom !== undefined ? Number(tr.dataset.ffStageZoom) : undefined,
        primaryColor: tr.dataset.ffStagePrimary || undefined,
        accentColor: tr.dataset.ffStageAccent || undefined,
      });
    }, { passive: true });
  }
}

export function mountKineticText(root = document) {
  for (const el of root.querySelectorAll('[data-ff-kinetic-text]')) {
    if (el.dataset.ffKineticBound === '1') continue;
    el.dataset.ffKineticBound = '1';
    const raw = (el.textContent || '').trim();
    if (prefersReducedMotion() || !raw) { el.classList.add('is-revealed'); continue; }
    const parts = /\\s/.test(raw) ? raw.split(/(\\s+)/).filter(Boolean) : raw.match(/.{1,4}/g) || [raw];
    const frag = document.createDocumentFragment();
    let idx = 0;
    for (const part of parts) {
      if (/^\\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
      const mask = document.createElement('span'); mask.className = 'ff-k-mask';
      const inner = document.createElement('span'); inner.className = 'ff-k-chunk';
      inner.style.setProperty('--ff-k-idx', String(Math.min(idx++, 10)));
      inner.textContent = part;
      mask.appendChild(inner); frag.appendChild(mask);
    }
    el.replaceChildren(frag);
    requestAnimationFrame(() => el.classList.add('is-revealed'));
    setTimeout(() => el.classList.add('is-revealed'), 900);
  }
}

export function mountScrollStory(root = document) {
  for (const story of root.querySelectorAll('[data-ff-scroll-story]')) {
    if (story.dataset.ffStoryBound === '1') continue;
    story.dataset.ffStoryBound = '1';
    const steps = Array.from(story.querySelectorAll('[data-ff-story-step]'));
    const panels = Array.from(story.querySelectorAll('[data-ff-story-panel]'));
    if (!steps.length) continue;
    const activate = (key) => {
      let activeStep = null;
      for (const s of steps) { const on = s.dataset.ffStoryStep === key; s.classList.toggle('is-active', on); if (on) activeStep = s; }
      for (const p of panels) p.classList.toggle('is-active', p.dataset.ffStoryPanel === key);
      story.dispatchEvent(new CustomEvent('ff:story-change', { detail: { step: key } }));
      if (activeStep && (activeStep.dataset.ffStagePrimary || activeStep.dataset.ffStageAccent)) {
        pulseStage({ intensity: 0.48, primaryColor: activeStep.dataset.ffStagePrimary || undefined, accentColor: activeStep.dataset.ffStageAccent || undefined });
      }
    };
    steps.forEach((s) => s.addEventListener('click', () => activate(s.dataset.ffStoryStep || '0'), { passive: true }));
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) activate(e.target.dataset.ffStoryStep || '0');
      }, { rootMargin: '-32% 0px -48% 0px', threshold: 0.1 });
      steps.forEach((s) => io.observe(s));
    }
    activate(steps[0].dataset.ffStoryStep || '0');
  }
}

export function mountEditorialChoreography(root = document) {
  const revealNodes = Array.from(root.querySelectorAll('[data-ff-curtain], [data-ff-svg-draw]'));
  for (const el of revealNodes) {
    if (el.hasAttribute('data-ff-svg-draw') && el.dataset.ffDrawReady !== '1') {
      el.dataset.ffDrawReady = '1';
      const shapes = typeof el.getTotalLength === 'function'
        ? [el]
        : Array.from(el.querySelectorAll('path, circle, ellipse, rect, line, polyline, polygon'));
      shapes.forEach((sh, idx) => {
        if (typeof sh.getTotalLength !== 'function') return;
        try {
          const len = Math.ceil(sh.getTotalLength());
          if (len > 0 && Number.isFinite(len)) {
            sh.style.strokeDasharray = String(len);
            sh.style.setProperty('--ff-draw-len', String(len));
            sh.style.setProperty('--ff-draw-idx', String(idx));
            sh.setAttribute('data-ff-draw-len', String(len));
          }
        } catch { /* ignore non-rendered SVG elements */ }
      });
    }
    if (prefersReducedMotion()) el.classList.add('is-revealed');
  }
  if (!prefersReducedMotion() && revealNodes.length) {
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-revealed'); io.unobserve(e.target); }
      }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
      revealNodes.forEach((el) => io.observe(el));
    } else revealNodes.forEach((el) => el.classList.add('is-revealed'));
    setTimeout(() => revealNodes.forEach((el) => el.classList.add('is-revealed')), 1400);
  }

  const scaleNodes = Array.from(root.querySelectorAll('[data-ff-scroll-scale]'));
  const scrubGroups = [];
  for (const el of root.querySelectorAll('[data-ff-text-scrub]')) {
    if (el.dataset.ffScrubReady === '1') continue;
    el.dataset.ffScrubReady = '1';
    const raw = (el.textContent || '').trim();
    const segments = raw.split(/(?<=[，。；！？.!?;,])\\s*|\\s+/).map((s) => s.trim()).filter(Boolean);
    if (segments.length <= 1) continue;
    const frag = document.createDocumentFragment(), spans = [], isCjk = /[\\u4e00-\\u9fff]/.test(raw);
    segments.forEach((seg, idx) => {
      const sp = document.createElement('span'); sp.className = 'ff-scrub-seg';
      sp.textContent = !isCjk && idx < segments.length - 1 ? seg + ' ' : seg;
      sp.style.setProperty('--ff-seg-o', prefersReducedMotion() || idx === 0 ? '1' : '0.24');
      frag.appendChild(sp); spans.push(sp);
    });
    el.replaceChildren(frag);
    scrubGroups.push({ el, spans });
  }

  if (!prefersReducedMotion() && !isLowPowerDevice() && (scaleNodes.length || scrubGroups.length)) {
    let rafPending = false;
    const update = () => {
      rafPending = false;
      const vh = window.innerHeight || 800;
      for (const el of scaleNodes) {
        const p = Math.max(0, Math.min(1, (vh - el.getBoundingClientRect().top) / (vh * 0.72)));
        const e = 1 - Math.pow(1 - p, 3);
        el.style.setProperty('--ff-ss-scale', (0.92 + 0.08 * e).toFixed(4));
        el.style.setProperty('--ff-ss-y', ((1 - e) * 18).toFixed(2) + 'px');
        el.style.setProperty('--ff-ss-media', (1.06 - 0.06 * e).toFixed(4));
      }
      for (const grp of scrubGroups) {
        const p = Math.max(0.08, Math.min(1, (vh * 0.86 - grp.el.getBoundingClientRect().top) / (vh * 0.56)));
        const n = grp.spans.length;
        for (let i = 0; i < n; i++) {
          const local = Math.max(0, Math.min(1, (p - i / n) * n * 1.15));
          grp.spans[i].style.setProperty('--ff-seg-o', (0.24 + 0.76 * local).toFixed(3));
        }
      }
    };
    const onScroll = () => { if (!rafPending) { rafPending = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    update();
  }

  for (const dock of root.querySelectorAll('[data-ff-dock]')) {
    if (dock.dataset.ffDockBound === '1' || prefersReducedMotion() || isLowPowerDevice()) continue;
    dock.dataset.ffDockBound = '1';
    const items = Array.from(dock.querySelectorAll('[data-ff-dock-item]'));
    if (!items.length) continue;
    let centers = null, pointerX = null, rafId = 0;
    const measure = () => { centers = items.map((item) => { const r = item.getBoundingClientRect(); return r.left + r.width / 2; }); };
    const renderDock = () => {
      rafId = 0;
      if (pointerX === null || !centers) return;
      for (let i = 0; i < items.length; i++) {
        const inf = Math.exp(-((pointerX - centers[i]) ** 2) / (2 * 64 * 64));
        items[i].style.setProperty('--ff-dock-scale', (1 + 0.24 * inf).toFixed(3));
        items[i].style.setProperty('--ff-dock-y', (-6 * inf).toFixed(2) + 'px');
      }
    };
    dock.addEventListener('pointerenter', measure, { passive: true });
    dock.addEventListener('pointermove', (e) => { if (!centers) measure(); pointerX = e.clientX; if (!rafId) rafId = requestAnimationFrame(renderDock); }, { passive: true });
    dock.addEventListener('pointerleave', () => {
      pointerX = centers = null;
      for (const item of items) { item.style.setProperty('--ff-dock-scale', '1'); item.style.setProperty('--ff-dock-y', '0px'); }
    }, { passive: true });
  }
}

export function mountSpatialDepthPrimitives(root = document) {
  if (prefersReducedMotion() || isLowPowerDevice()) return;
  const stages = Array.from(root.querySelectorAll('[data-ff-3d-stage]'))
    .filter((el) => el.dataset.ff3dStageBound !== '1')
    .filter((el) => !el.classList.contains('ff-3d-stage-seamless') || Boolean(el.querySelector(':scope > .ff-window, :scope > .ff-3d-stage-plane')));
  if (stages.length) {
    stages.forEach((s) => { s.dataset.ff3dStageBound = '1'; });
    let rafPending = false;
    const syncStages = () => {
      rafPending = false;
      const vh = window.innerHeight || 800;
      for (const el of stages) {
        const p = Math.max(0, Math.min(1, (vh * 0.92 - el.getBoundingClientRect().top) / (vh * 0.62)));
        const e = 1 - Math.pow(1 - p, 3);
        el.style.setProperty('--ff-p3d-rx', ((1 - e) * 8.5).toFixed(2) + 'deg');
        el.style.setProperty('--ff-p3d-s', (0.965 + 0.035 * e).toFixed(4));
      }
    };
    const onScroll = () => { if (!rafPending) { rafPending = true; requestAnimationFrame(syncStages); } };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    syncStages();
  }
  for (const card of root.querySelectorAll('[data-ff-3d-card]')) {
    if (card.dataset.ff3dCardBound === '1' || card.matches('form, table, input, textarea, select')) continue;
    card.dataset.ff3dCardBound = '1';
    const host = card.closest('[data-ff-3d-stage]') || card;
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(card) : null;
    const isTransparentRig = Boolean(
      cs
      && (!cs.backgroundColor || cs.backgroundColor === 'transparent' || /rgba\\([^)]*,\\s*0(?:\\.0+)?\\s*\\)/.test(cs.backgroundColor))
      && (!cs.backgroundImage || cs.backgroundImage === 'none')
      && (parseFloat(cs.borderTopWidth || '0') === 0)
    );
    let rect = null, rafId = 0, lastEvt = null;
    const flushCard = () => {
      rafId = 0;
      const e = lastEvt; lastEvt = null;
      if (!e || prefersReducedMotion()) return;
      const focused = document.activeElement;
      if (focused && card.contains(focused) && focused.matches('input, textarea, select')) return;
      const r = rect || (rect = host.getBoundingClientRect());
      if (r.width <= 0 || r.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
      const rx = (-ny * 6.5).toFixed(2) + 'deg';
      const ry = (nx * 6.5).toFixed(2) + 'deg';
      card.style.setProperty('--ff-c3d-rx', rx);
      card.style.setProperty('--ff-c3d-ry', ry);
      card.style.setProperty('--tilt-x', rx);
      card.style.setProperty('--tilt-y', ry);
      card.style.setProperty('--ff-c3d-angle', Math.round(125 + nx * 35 - ny * 25) + 'deg');
      card.style.setProperty('--ff-c3d-glare', isTransparentRig ? '0' : '0.85');
    };
    host.addEventListener('pointerenter', () => { rect = host.getBoundingClientRect(); }, { passive: true });
    host.addEventListener('pointermove', (e) => { lastEvt = e; if (!rafId) rafId = requestAnimationFrame(flushCard); }, { passive: true });
    host.addEventListener('pointerleave', () => {
      rect = lastEvt = null;
      card.style.setProperty('--ff-c3d-rx', '0deg'); card.style.setProperty('--ff-c3d-ry', '0deg');
      card.style.setProperty('--tilt-x', '0deg'); card.style.setProperty('--tilt-y', '0deg');
      card.style.setProperty('--ff-c3d-glare', '0');
    }, { passive: true });
  }
}

let motionKitMounted = false;
export function initMotionKit(root = document) {
  if (!prefersReducedMotion()) {
    document.documentElement.classList.add('ff-motion-ready');
    document.documentElement.classList.add('motion-ready');
  }
  mountStaggerReveals(root); mountKineticText(root); mountScrollStory(root); mountEditorialChoreography(root);
  mountSpatialDepthPrimitives(root); mountMagneticControls(root); mountNumberTickers(root); mountSlidingTabs(root);
  mountScrollEffects(root); mountDeclarativeStages(root);
  if (!motionKitMounted) { motionKitMounted = true; mountSpotlightCards(document); }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.ForgeFlowMotion ||= {
    SPRING_PRESETS, prefersReducedMotion, isLowPowerDevice, schedulePostPaint, withViewTransition,
    animateSpring, animateFlipLayout, mountSpotlightCards, mountMagneticControls, mountNumberTickers,
    mountStaggerReveals, mountKineticText, mountScrollStory, mountEditorialChoreography, mountSpatialDepthPrimitives,
    mountSlidingTabs, mountScrollEffects, mountDeclarativeStages, pulseStage, mountInteractiveGlobe, mountWebglStage, initMotionKit,
  };
  const autoBootMotionKit = () => { try { initMotionKit(document); } catch (err) { console.warn('[motion-kit]', err); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoBootMotionKit, { once: true }); else autoBootMotionKit();
}
`;
}
