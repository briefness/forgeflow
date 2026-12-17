/**
 * ForgeFlow 120fps Motion & Interactive Primitives JS Runtime (`public/motion-kit.js`).
 */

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

export const SPRING_PRESETS = Object.freeze({
  snappy: Object.freeze({ stiffness: 380, damping: 32, mass: 1 }),
  apple: Object.freeze({ stiffness: 260, damping: 28, mass: 1 }),
  smooth: Object.freeze({ stiffness: 220, damping: 26, mass: 1 }),
  gentle: Object.freeze({ stiffness: 150, damping: 22, mass: 1 }),
  bouncy: Object.freeze({ stiffness: 300, damping: 18, mass: 0.9 }),
});

export function animateSpring(from, to, onUpdate, config = {}) {
  if (prefersReducedMotion() || from === to) {
    onUpdate(to);
    return () => {};
  }
  const presetKey = typeof config === 'string' ? config : config?.preset;
  const preset = presetKey && SPRING_PRESETS[presetKey] ? SPRING_PRESETS[presetKey] : null;
  const opts = typeof config === 'object' && config ? config : {};
  const stiffness = Number(opts.stiffness ?? preset?.stiffness ?? 220);
  const damping = Number(opts.damping ?? preset?.damping ?? 24);
  const mass = Math.max(0.1, Number(opts.mass ?? preset?.mass ?? 1));
  const restDelta = Number(opts.restDelta ?? 0.002);
  let pos = from;
  let vel = Number(opts.initialVelocity ?? 0);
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
    if ((!card.hasAttribute('data-ff-tilt') && !card.hasAttribute('data-ff-glare-card')) || isLowPowerDevice() || card.matches('form, table, label')) return false;
    const focused = document.activeElement;
    return !(focused && card.contains(focused) && focused.matches('input, textarea, select'));
  };

  const flush = () => {
    const evt = pendingEvt;
    pendingEvt = null;
    if (!evt || prefersReducedMotion()) return;
    const card = evt.target?.closest?.('[data-ff-spotlight], [data-ff-glow-border], [data-ff-glare-card]') || null;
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
  for (const group of root.querySelectorAll('[data-ff-stagger-group], .stagger')) {
    if (group.dataset.ffStaggerBound === '1') continue;
    group.dataset.ffStaggerBound = '1';
    const children = Array.from(group.children).filter(
      (el) => !el.matches('script, style, template')
    );
    children.slice(0, 12).forEach((child, idx) => {
      if (!child.hasAttribute('data-ff-reveal') && !child.hasAttribute('data-ff-blur-in')) {
        child.setAttribute('data-ff-reveal', '');
      }
      child.style.setProperty('--ff-stagger-idx', String(idx));
    });
  }
  const nodes = Array.from(
    root.querySelectorAll(
      '[data-ff-reveal], [data-ff-text-reveal], [data-ff-blur-in], [data-ff-stagger-group], .stagger, .reveal, .scroll-reveal, [data-reveal]'
    )
  );
  const markRevealed = (node) => {
    node.classList.add('is-revealed', 'in');
    node.classList.add('is-visible');
  };
  const rescueStrandedOpacityZero = () => {
    const scope = root.querySelector?.('main') || root.body || root;
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    const candidates = scope.querySelectorAll(
      'section, article, [class*="card"], [class*="bento"], .stagger, .stagger > *, .reveal, [data-ff-reveal], [data-ff-blur-in]'
    );
    for (const el of candidates) {
      if (
        el.hidden ||
        el.getAttribute('aria-hidden') === 'true' ||
        el.closest('[hidden], [role="dialog"], [aria-modal="true"], .toast, .toast-region, .ff-toast, .ff-modal-backdrop, .ff-drawer-backdrop, .ff-cmdk-backdrop, [data-ff-story-panel]')
      ) {
        continue;
      }
      const text = (el.textContent || '').trim();
      if (text.length < 2) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.pointerEvents === 'none') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 24) continue;
      if (parseFloat(st.opacity || '1') < 0.08) {
        markRevealed(el);
        const p = el.parentElement;
        if (p && (p.classList.contains('stagger') || p.hasAttribute('data-ff-stagger-group'))) {
          markRevealed(p);
        }
        if (parseFloat(getComputedStyle(el).opacity || '1') < 0.08) {
          el.style.opacity = '1';
          el.style.transform = 'none';
        }
      }
    }
  };
  if (nodes.length === 0) {
    setTimeout(rescueStrandedOpacityZero, 1100);
    return;
  }
  if (prefersReducedMotion()) {
    for (const n of nodes) markRevealed(n);
    rescueStrandedOpacityZero();
    return;
  }
  document.documentElement.classList.add('ff-motion-ready');
  nodes.forEach((n, idx) => {
    if (!n.style.getPropertyValue('--ff-stagger-idx')) {
      n.style.setProperty('--ff-stagger-idx', String(idx % 6));
    }
  });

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
    { threshold: 0.01, rootMargin: '0px 0px 48px 0px' }
  );
  for (const n of nodes) io.observe(n);
  setTimeout(() => {
    for (const n of nodes) markRevealed(n);
    rescueStrandedOpacityZero();
  }, 1100);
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

export function pulseStage(detail = {}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('ff:stage-pulse', { detail }));
}

let stageCausalityBound = false;
export function mountDeclarativeStages(root = document) {
  for (const cv of root.querySelectorAll('canvas[data-ff-webgl], canvas[data-ff-globe], canvas[data-webgl], canvas[data-globe]')) {
    if (cv.dataset.ffStageBound === '1') continue;
    cv.dataset.ffStageBound = '1';
    const opts = {
      primaryColor: cv.dataset.ffPrimary || cv.dataset.primary || undefined,
      accentColor: cv.dataset.ffAccent || cv.dataset.accent || undefined,
      bgColor: cv.dataset.ffBg || undefined,
      mode: cv.dataset.ffMode || undefined,
      intensity: cv.dataset.ffIntensity !== undefined ? Number(cv.dataset.ffIntensity) : undefined,
      speed: cv.dataset.ffSpeed !== undefined ? Number(cv.dataset.ffSpeed) : undefined,
      scale: cv.dataset.ffScale !== undefined ? Number(cv.dataset.ffScale) : undefined,
      offsetX: cv.dataset.ffOffsetX !== undefined ? Number(cv.dataset.ffOffsetX) : undefined,
      offsetY: cv.dataset.ffOffsetY !== undefined ? Number(cv.dataset.ffOffsetY) : undefined,
    };
    if (cv.hasAttribute('data-ff-webgl') || cv.hasAttribute('data-webgl')) {
      const preset = (cv.dataset.ffWebgl || cv.dataset.webgl || 'beams').trim().toLowerCase();
      mountWebglStage(cv, { preset, ...opts });
    } else {
      mountInteractiveGlobe(cv, opts);
    }
  }
  // Causal Choreography Bridge: subtle optical response when users switch tabs, chapters, or stage triggers
  if (!stageCausalityBound && typeof document !== 'undefined') {
    stageCausalityBound = true;
    document.addEventListener('click', (e) => {
      const trigger = e.target?.closest?.('[data-ff-stage-trigger], [data-ff-tabs] > button, [data-ff-story-step]');
      if (!trigger) return;
      pulseStage({
        intensity: trigger.hasAttribute('data-ff-stage-trigger') ? 0.78 : 0.42,
        spin: trigger.hasAttribute('data-ff-stage-trigger') ? 0.032 : 0.014,
        primaryColor: trigger.dataset.ffStagePrimary || undefined,
        accentColor: trigger.dataset.ffStageAccent || undefined,
      });
    }, { passive: true });
  }
}

export function mountKineticText(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-kinetic-text]'));
  if (nodes.length === 0) return;
  for (const el of nodes) {
    if (el.dataset.ffKineticBound === '1') continue;
    el.dataset.ffKineticBound = '1';
    if (prefersReducedMotion()) {
      el.classList.add('is-revealed');
      continue;
    }
    const raw = (el.textContent || '').trim();
    if (!raw) {
      el.classList.add('is-revealed');
      continue;
    }
    // Split into clean typographic chunks (spaces/punctuation for Latin, 3-4 char rhythm for CJK)
    const parts = /\\s/.test(raw)
      ? raw.split(/(\\s+)/).filter(Boolean)
      : raw.match(/.{1,4}/g) || [raw];
    const frag = document.createDocumentFragment();
    let idx = 0;
    for (const part of parts) {
      if (/^\\s+$/.test(part)) {
        frag.appendChild(document.createTextNode(part));
        continue;
      }
      const mask = document.createElement('span');
      mask.className = 'ff-k-mask';
      const inner = document.createElement('span');
      inner.className = 'ff-k-chunk';
      inner.style.setProperty('--ff-k-idx', String(Math.min(idx++, 10)));
      inner.textContent = part;
      mask.appendChild(inner);
      frag.appendChild(mask);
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
    if (steps.length === 0) continue;

    const activate = (key) => {
      let activeStep = null;
      for (const s of steps) {
        const isOn = s.dataset.ffStoryStep === key;
        s.classList.toggle('is-active', isOn);
        if (isOn) activeStep = s;
      }
      for (const p of panels) p.classList.toggle('is-active', p.dataset.ffStoryPanel === key);
      story.dispatchEvent(new CustomEvent('ff:story-change', { detail: { step: key } }));
      if (activeStep && (activeStep.dataset.ffStagePrimary || activeStep.dataset.ffStageAccent)) {
        pulseStage({
          intensity: 0.48,
          primaryColor: activeStep.dataset.ffStagePrimary || undefined,
          accentColor: activeStep.dataset.ffStageAccent || undefined,
        });
      }
    };

    for (const step of steps) {
      step.addEventListener('click', () => activate(step.dataset.ffStoryStep || '0'), { passive: true });
    }
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              activate(entry.target.dataset.ffStoryStep || '0');
            }
          }
        },
        { rootMargin: '-32% 0px -48% 0px', threshold: 0.1 }
      );
      for (const step of steps) io.observe(step);
    }
    activate(steps[0].dataset.ffStoryStep || '0');
  }
}

export function mountEditorialChoreography(root = document) {
  // 1. Editorial Curtain Unveil ([data-ff-curtain]) & Precision SVG Line-Draw ([data-ff-svg-draw])
  const revealNodes = Array.from(root.querySelectorAll('[data-ff-curtain], [data-ff-svg-draw]'));
  for (const el of revealNodes) {
    if (el.hasAttribute('data-ff-svg-draw') && el.dataset.ffDrawReady !== '1') {
      el.dataset.ffDrawReady = '1';
      const shapes = el.querySelectorAll('path, circle, ellipse, rect, line, polyline, polygon');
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
        } catch {
          // ignore non-rendered SVG elements
        }
      });
    }
    if (prefersReducedMotion()) {
      el.classList.add('is-revealed');
      continue;
    }
  }
  if (!prefersReducedMotion() && revealNodes.length > 0) {
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-revealed');
              io.unobserve(entry.target);
            }
          }
        },
        { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
      );
      for (const el of revealNodes) io.observe(el);
    } else {
      for (const el of revealNodes) el.classList.add('is-revealed');
    }
    setTimeout(() => {
      for (const el of revealNodes) el.classList.add('is-revealed');
    }, 1400);
  }

  // 2. Apple.com Keynote Scroll-Scrubbed Scale ([data-ff-scroll-scale]) & Scroll-Illuminated Manifesto ([data-ff-text-scrub])
  const scaleNodes = Array.from(root.querySelectorAll('[data-ff-scroll-scale]'));
  const scrubNodes = Array.from(root.querySelectorAll('[data-ff-text-scrub]'));
  const scrubGroups = [];

  for (const el of scrubNodes) {
    if (el.dataset.ffScrubReady === '1') continue;
    el.dataset.ffScrubReady = '1';
    const raw = (el.textContent || '').trim();
    if (!raw) continue;
    const segments = raw
      .split(/(?<=[，。；！？.!?;,])\s*|\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length <= 1) continue;
    const frag = document.createDocumentFragment();
    const spans = [];
    const isCjk = /[\u4e00-\u9fff]/.test(raw);
    segments.forEach((seg, idx) => {
      const sp = document.createElement('span');
      sp.className = 'ff-scrub-seg';
      sp.textContent = !isCjk && idx < segments.length - 1 ? seg + ' ' : seg;
      sp.style.setProperty('--ff-seg-o', prefersReducedMotion() ? '1' : idx === 0 ? '1' : '0.24');
      frag.appendChild(sp);
      spans.push(sp);
    });
    el.replaceChildren(frag);
    scrubGroups.push({ el, spans });
  }

  if (!prefersReducedMotion() && !isLowPowerDevice() && (scaleNodes.length > 0 || scrubGroups.length > 0)) {
    let rafPending = false;
    const updateScrollChoreography = () => {
      rafPending = false;
      const vh = window.innerHeight || 800;
      for (const el of scaleNodes) {
        const rect = el.getBoundingClientRect();
        const progress = Math.max(0, Math.min(1, (vh - rect.top) / (vh * 0.72)));
        const eased = 1 - Math.pow(1 - progress, 3);
        const scale = 0.92 + 0.08 * eased;
        const y = (1 - eased) * 18;
        const mediaScale = 1.06 - 0.06 * eased;
        el.style.setProperty('--ff-ss-scale', scale.toFixed(4));
        el.style.setProperty('--ff-ss-y', y.toFixed(2) + 'px');
        el.style.setProperty('--ff-ss-media', mediaScale.toFixed(4));
      }
      for (const grp of scrubGroups) {
        const rect = grp.el.getBoundingClientRect();
        const progress = Math.max(0.08, Math.min(1, (vh * 0.86 - rect.top) / (vh * 0.56)));
        const total = grp.spans.length;
        for (let i = 0; i < total; i++) {
          const threshold = i / total;
          const local = Math.max(0, Math.min(1, (progress - threshold) * total * 1.15));
          grp.spans[i].style.setProperty('--ff-seg-o', (0.24 + 0.76 * local).toFixed(3));
        }
      }
    };
    const onScroll = () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(updateScrollChoreography);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    updateScrollChoreography();
  }

  // 3. macOS / Rauno.me Proximity Magnification Dock ([data-ff-dock])
  for (const dock of root.querySelectorAll('[data-ff-dock]')) {
    if (dock.dataset.ffDockBound === '1' || prefersReducedMotion() || isLowPowerDevice()) continue;
    dock.dataset.ffDockBound = '1';
    const items = Array.from(dock.querySelectorAll('[data-ff-dock-item]'));
    if (items.length === 0) continue;
    let centers = null;
    const measure = () => {
      centers = items.map((item) => {
        const r = item.getBoundingClientRect();
        return r.left + r.width / 2;
      });
    };
    let pointerX = null;
    let rafId = 0;
    const renderDock = () => {
      rafId = 0;
      if (pointerX === null || !centers) return;
      for (let i = 0; i < items.length; i++) {
        const dist = Math.abs(pointerX - centers[i]);
        const influence = Math.exp(-(dist * dist) / (2 * 64 * 64));
        const sc = 1 + 0.24 * influence;
        const lift = -6 * influence;
        items[i].style.setProperty('--ff-dock-scale', sc.toFixed(3));
        items[i].style.setProperty('--ff-dock-y', lift.toFixed(2) + 'px');
      }
    };
    dock.addEventListener('pointerenter', measure, { passive: true });
    dock.addEventListener('pointermove', (e) => {
      if (!centers) measure();
      pointerX = e.clientX;
      if (!rafId) rafId = requestAnimationFrame(renderDock);
    }, { passive: true });
    dock.addEventListener('pointerleave', () => {
      pointerX = null;
      centers = null;
      for (const item of items) {
        item.style.setProperty('--ff-dock-scale', '1');
        item.style.setProperty('--ff-dock-y', '0px');
      }
    }, { passive: true });
  }
}

export function mountSpatialDepthPrimitives(root = document) {
  if (prefersReducedMotion() || isLowPowerDevice()) return;

  // 1. Linear / Vercel Scroll-Flattening Isometric Product Window ([data-ff-3d-stage])
  const stages = Array.from(root.querySelectorAll('[data-ff-3d-stage]')).filter((el) => el.dataset.ff3dStageBound !== '1');
  if (stages.length > 0) {
    for (const s of stages) s.dataset.ff3dStageBound = '1';
    let rafPending = false;
    const syncStages = () => {
      rafPending = false;
      const vh = window.innerHeight || 800;
      for (const el of stages) {
        const rect = el.getBoundingClientRect();
        // Flatten cleanly from 8.5deg tilt -> 0deg as the product window settles into the upper-middle viewport
        const progress = Math.max(0, Math.min(1, (vh * 0.92 - rect.top) / (vh * 0.62)));
        const eased = 1 - Math.pow(1 - progress, 3);
        const rx = (1 - eased) * 8.5;
        const sc = 0.965 + 0.035 * eased;
        el.style.setProperty('--ff-p3d-rx', rx.toFixed(2) + 'deg');
        el.style.setProperty('--ff-p3d-s', sc.toFixed(4));
      }
    };
    const onScroll = () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(syncStages);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    syncStages();
  }

  // 2. Apple / Stripe Physical Layered 3D Card ([data-ff-3d-card]) — smooth damped tilt + foil specular angle
  for (const card of root.querySelectorAll('[data-ff-3d-card]')) {
    if (card.dataset.ff3dCardBound === '1' || card.matches('form, table, input, textarea, select')) continue;
    card.dataset.ff3dCardBound = '1';
    let rect = null;
    let rafId = 0;
    let lastEvt = null;
    const flushCard = () => {
      rafId = 0;
      const e = lastEvt;
      lastEvt = null;
      if (!e || prefersReducedMotion()) return;
      const focused = document.activeElement;
      if (focused && card.contains(focused) && focused.matches('input, textarea, select')) return;
      const r = rect || (rect = card.getBoundingClientRect());
      if (r.width <= 0 || r.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
      const rx = (-ny * 6.5).toFixed(2);
      const ry = (nx * 6.5).toFixed(2);
      const angle = Math.round(125 + nx * 35 - ny * 25);
      card.style.setProperty('--ff-c3d-rx', rx + 'deg');
      card.style.setProperty('--ff-c3d-ry', ry + 'deg');
      card.style.setProperty('--ff-c3d-angle', angle + 'deg');
      card.style.setProperty('--ff-c3d-glare', '0.85');
    };
    card.addEventListener('pointerenter', () => { rect = card.getBoundingClientRect(); }, { passive: true });
    card.addEventListener('pointermove', (e) => {
      lastEvt = e;
      if (!rafId) rafId = requestAnimationFrame(flushCard);
    }, { passive: true });
    card.addEventListener('pointerleave', () => {
      rect = null;
      lastEvt = null;
      card.style.setProperty('--ff-c3d-rx', '0deg');
      card.style.setProperty('--ff-c3d-ry', '0deg');
      card.style.setProperty('--ff-c3d-glare', '0');
    }, { passive: true });
  }
}

let motionKitMounted = false;
export function initMotionKit(root = document) {
  if (!prefersReducedMotion()) document.documentElement.classList.add('ff-motion-ready');
  mountStaggerReveals(root);
  mountKineticText(root);
  mountScrollStory(root);
  mountEditorialChoreography(root);
  mountSpatialDepthPrimitives(root);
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
      SPRING_PRESETS,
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
      mountKineticText,
      mountScrollStory,
      mountEditorialChoreography,
      mountSpatialDepthPrimitives,
      mountSlidingTabs,
      mountScrollEffects,
      mountDeclarativeStages,
      pulseStage,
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
