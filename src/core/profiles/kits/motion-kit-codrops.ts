/**
 * Codrops & Rive-Inspired 120fps Compositor-Only Motion Primitives (`src/core/profiles/kits/motion-kit-codrops.ts`).
 * Strictly animates `transform`, `opacity`, `clip-path`, and `stroke-dashoffset`.
 * Zero `innerHTML`, zero layout thrashing in `pointermove`/`scroll`, passive listeners, reduced-motion safe.
 */

export function buildCodropsMotionCss(): string {
  return `/* ForgeFlow Codrops & Rive-Inspired 120fps Motion Primitives */
@layer ff-kit {
  /* 1. Line-by-Line Masked Typography Reveal ([data-ff-line-mask]) */
  .ff-lm-wrap { display: inline-block; overflow: hidden; vertical-align: bottom; }
  .ff-lm-inner {
    display: inline-block;
    transform: translate3d(0, 0, 0);
    transition: transform 600ms cubic-bezier(0.16, 1, 0.3, 1), opacity 420ms cubic-bezier(0.16, 1, 0.3, 1);
    transition-delay: calc(var(--ff-lm-idx, 0) * 65ms);
  }
  html.ff-motion-ready [data-ff-line-mask]:not(.is-revealed) .ff-lm-inner {
    transform: translate3d(0, 108%, 0);
    opacity: 0;
  }
  html [data-ff-line-mask].is-revealed .ff-lm-inner {
    transform: translate3d(0, 0, 0);
    opacity: 1;
  }

  /* 2. Cursor-Following Index Hover Preview ([data-ff-hover-preview]) */
  .ff-hover-preview-card {
    position: fixed; top: 0; left: 0; width: 220px; min-height: 132px;
    padding: 12px; border-radius: var(--ff-radius-inner, 10px);
    background: var(--ff-color-surface, #ffffff);
    color: var(--ff-color-text, #0f172a);
    border: 1px solid var(--ff-color-border, rgba(15, 23, 42, 0.14));
    box-shadow: 0 18px 40px -16px rgba(0, 0, 0, 0.35);
    pointer-events: none; z-index: 90; opacity: 0;
    transform: translate3d(var(--ff-hp-x, -999px), var(--ff-hp-y, -999px), 0) scale(0.94);
    transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
    will-change: transform, opacity;
  }
  .ff-hover-preview-card.is-visible { opacity: 1; transform: translate3d(var(--ff-hp-x, 0px), var(--ff-hp-y, 0px), 0) scale(1); }
  .ff-hover-preview-card img { display: block; width: 100%; height: 108px; object-fit: cover; border-radius: 6px; margin-bottom: 8px; }
  .ff-hover-preview-label { font-size: 12px; font-weight: 600; line-height: 1.3; }
  .ff-hover-preview-meta { font-size: 11px; opacity: 0.7; margin-top: 2px; font-variant-numeric: tabular-nums; }

  /* 3. Scroll-Driven Sticky Card Stack ([data-ff-card-stack]) */
  [data-ff-card-stack] { display: flex; flex-direction: column; gap: clamp(20px, 3vw, 36px); position: relative; }
  [data-ff-stack-card] {
    position: sticky; top: calc(76px + var(--ff-stack-idx, 0) * 18px);
    transform-origin: center top;
    transform: translate3d(0, var(--ff-stack-y, 0px), 0) scale(var(--ff-stack-scale, 1));
    transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
    will-change: transform;
  }

  /* 4. Chapter-Synced Showcase Stage ([data-ff-chapter-stage]) */
  [data-ff-chapter] { opacity: 0.5; transition: opacity 260ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1, 0.36, 1); }
  [data-ff-chapter].is-active { opacity: 1; transform: translate3d(4px, 0, 0); }
  [data-ff-stage-item] {
    opacity: 0; transform: translate3d(0, 12px, 0) scale(0.985); pointer-events: none;
    transition: opacity 300ms cubic-bezier(0.22, 1, 0.36, 1), transform 300ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  [data-ff-stage-item].is-active { opacity: 1; transform: translate3d(0, 0, 0) scale(1); pointer-events: auto; }

  /* 5. Lightweight Rive-Style SVG State Machine ([data-ff-state-svg]) */
  @keyframes ff-state-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  [data-ff-state-svg] { display: inline-flex; align-items: center; justify-content: center; }
  [data-ff-state-svg] [data-state-part] {
    transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1), stroke-dashoffset 420ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
    transform-origin: center;
  }
  [data-ff-state-svg][data-state="loading"] svg { animation: ff-state-spin 900ms linear infinite; }
  [data-ff-state-svg]:not([data-state="idle"]) [data-state-part="idle"],
  [data-ff-state-svg]:not([data-state="loading"]) [data-state-part="loading"],
  [data-ff-state-svg]:not([data-state="success"]) [data-state-part="success"],
  [data-ff-state-svg]:not([data-state="error"]) [data-state-part="error"] { opacity: 0; transform: scale(0.8); }
  [data-ff-state-svg][data-state="idle"] [data-state-part="idle"],
  [data-ff-state-svg][data-state="loading"] [data-state-part="loading"],
  [data-ff-state-svg][data-state="success"] [data-state-part="success"],
  [data-ff-state-svg][data-state="error"] [data-state-part="error"] { opacity: 1; transform: scale(1); stroke-dashoffset: 0; }

  /* 6. Native Compositor Scroll-Driven Reveal & 3D Explode Stage (progressive @supports) */
  @keyframes ff-scroll-reveal-kf {
    from { opacity: 0.25; transform: translate3d(0, 22px, 0) scale(0.985); }
    to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
  }
  @keyframes ff-scroll-explode-kf {
    from { transform: perspective(1100px) rotateX(12deg) scale(0.94); opacity: 0.86; }
    to { transform: perspective(1100px) rotateX(0deg) scale(1); opacity: 1; }
  }
  @supports (animation-timeline: view()) {
    [data-ff-scroll-reveal] {
      animation: ff-scroll-reveal-kf linear both;
      animation-timeline: view();
      animation-range: entry 0% cover 30%;
    }
    [data-ff-scroll-explode] {
      transform-origin: center top;
      animation: ff-scroll-explode-kf linear both;
      animation-timeline: view();
      animation-range: entry 0% cover 45%;
    }
  }

  /* 7. Mechanical Odometer Digit Roller ([data-ff-odometer]) */
  .ff-odo { display: inline-flex; align-items: baseline; font-variant-numeric: tabular-nums; line-height: 1; }
  .ff-odo-col { display: inline-block; overflow: hidden; height: 1.05em; vertical-align: bottom; }
  .ff-odo-strip {
    display: flex; flex-direction: column; will-change: transform;
    transform: translate3d(0, calc(var(--ff-odo-d, 0) * -1.05em), 0);
    transition: transform 520ms var(--ff-ease-enter, cubic-bezier(0.16, 1, 0.3, 1));
  }
  .ff-odo-strip > span { display: block; height: 1.05em; line-height: 1.05em; }

  /* 8. Spring Segmented Pill Tabs ([data-ff-pill-tabs]) */
  [data-ff-pill-tabs] { position: relative; display: inline-flex; align-items: center; isolation: isolate; }
  [data-ff-pill-tabs] .ff-pill-indicator {
    position: absolute; top: 3px; bottom: 3px; left: 0; border-radius: 999px; z-index: 0; pointer-events: none;
    background: var(--ff-color-surface, #ffffff);
    box-shadow: 0 2px 8px -2px rgba(0, 0, 0, 0.16);
    transform-origin: left center;
    transform: translate3d(var(--ff-pill-x, 0px), 0, 0) scaleX(var(--ff-pill-sx, 1));
    transition: transform 280ms var(--ff-ease-enter, cubic-bezier(0.16, 1, 0.3, 1)), opacity 180ms ease;
  }
  [data-ff-pill-tabs] > [role="tab"], [data-ff-pill-tabs] > button { position: relative; z-index: 1; }

  /* 9. Tactile Spring Bottom Sheet ([data-ff-spring-sheet]) */
  [data-ff-spring-sheet] {
    transition: transform var(--ff-duration-enter, 280ms) var(--ff-ease-enter, cubic-bezier(0.16, 1, 0.3, 1)), opacity var(--ff-duration-exit, 150ms) var(--ff-ease-exit, cubic-bezier(0.4, 0, 1, 1));
    will-change: transform, opacity;
  }
  [data-ff-spring-sheet].is-dragging { transition: none; }

  @media (prefers-reduced-motion: reduce) {
    html.ff-motion-ready [data-ff-line-mask]:not(.is-revealed) .ff-lm-inner,
    .ff-lm-inner, [data-ff-stack-card], [data-ff-chapter], [data-ff-stage-item],
    [data-ff-state-svg] svg, [data-ff-state-svg] [data-state-part], .ff-hover-preview-card,
    [data-ff-scroll-reveal], [data-ff-scroll-explode], .ff-odo-strip, .ff-pill-indicator, [data-ff-spring-sheet] {
      opacity: 1 !important; transform: none !important; transition: none !important; animation: none !important; will-change: auto !important;
    }
    .ff-hover-preview-card:not(.is-visible) { opacity: 0 !important; }
  }
}
`;
}

export function buildCodropsMotionJs(): string {
  return `
export function mountLineMaskReveals(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-line-mask]'));
  if (!nodes.length) return;
  for (const el of nodes) {
    if (el.dataset.ffLineMaskBound === '1') continue;
    el.dataset.ffLineMaskBound = '1';
    if (prefersReducedMotion()) { el.classList.add('is-revealed'); continue; }
    if (!el.querySelector('.ff-lm-inner')) {
      const text = (el.textContent || '').trim();
      const lines = text.includes('\\n') ? text.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean) : [text];
      el.textContent = '';
      lines.forEach((line, idx) => {
        const wrap = document.createElement('span');
        wrap.className = 'ff-lm-wrap';
        const inner = document.createElement('span');
        inner.className = 'ff-lm-inner';
        inner.style.setProperty('--ff-lm-idx', String(idx));
        inner.textContent = line;
        wrap.appendChild(inner);
        el.appendChild(wrap);
        if (idx < lines.length - 1) el.appendChild(document.createElement('br'));
      });
    }
  }
  if (prefersReducedMotion() || typeof IntersectionObserver !== 'function') {
    for (const el of nodes) el.classList.add('is-revealed');
    return;
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) { entry.target.classList.add('is-revealed'); io.unobserve(entry.target); }
    }
  }, { threshold: 0.12 });
  for (const el of nodes) if (!el.classList.contains('is-revealed')) io.observe(el);
}

export function mountHoverPreview(root = document) {
  const items = Array.from(root.querySelectorAll('[data-ff-hover-preview]'));
  if (!items.length || prefersReducedMotion() || isLowPowerDevice()) return;
  let card = document.querySelector('.ff-hover-preview-card');
  if (!card) {
    card = document.createElement('div');
    card.className = 'ff-hover-preview-card';
    card.setAttribute('aria-hidden', 'true');
    const img = document.createElement('img');
    img.alt = '';
    img.style.display = 'none';
    const label = document.createElement('div');
    label.className = 'ff-hover-preview-label';
    const meta = document.createElement('div');
    meta.className = 'ff-hover-preview-meta';
    card.append(img, label, meta);
    document.body.appendChild(card);
  }
  const imgEl = card.querySelector('img');
  const labelEl = card.querySelector('.ff-hover-preview-label');
  const metaEl = card.querySelector('.ff-hover-preview-meta');
  let rafId = 0, ptrX = 0, ptrY = 0;
  const paint = () => {
    rafId = 0;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const x = Math.min(vw - 236, Math.max(12, ptrX + 18));
    const y = Math.min(vh - 168, Math.max(12, ptrY - 24));
    card.style.setProperty('--ff-hp-x', x.toFixed(1) + 'px');
    card.style.setProperty('--ff-hp-y', y.toFixed(1) + 'px');
  };
  for (const item of items) {
    if (item.dataset.ffHpBound === '1') continue;
    item.dataset.ffHpBound = '1';
    item.addEventListener('pointerenter', (e) => {
      const src = item.dataset.ffPreviewImg || '';
      if (src && imgEl && /^https?:\\/\\/|^data:image\\/|^\\//.test(src)) { imgEl.src = src; imgEl.style.display = 'block'; }
      else if (imgEl) { imgEl.style.display = 'none'; }
      if (labelEl) labelEl.textContent = item.dataset.ffHoverPreview || item.textContent?.trim().slice(0, 48) || '';
      if (metaEl) metaEl.textContent = item.dataset.ffPreviewMeta || '';
      ptrX = e.clientX; ptrY = e.clientY;
      paint();
      card.classList.add('is-visible');
    }, { passive: true });
    item.addEventListener('pointermove', (e) => {
      ptrX = e.clientX; ptrY = e.clientY;
      if (!rafId) rafId = requestAnimationFrame(paint);
    }, { passive: true });
    item.addEventListener('pointerleave', () => { card.classList.remove('is-visible'); }, { passive: true });
  }
}

export function mountCardStack(root = document) {
  const stacks = Array.from(root.querySelectorAll('[data-ff-card-stack]'));
  if (!stacks.length) return;
  for (const stack of stacks) {
    if (stack.dataset.ffStackBound === '1') continue;
    stack.dataset.ffStackBound = '1';
    const cards = Array.from(stack.querySelectorAll('[data-ff-stack-card]'));
    cards.forEach((c, idx) => c.style.setProperty('--ff-stack-idx', String(idx)));
    if (prefersReducedMotion() || isLowPowerDevice() || cards.length < 2) continue;
    let tops = [];
    let active = false;
    let rafPending = false;
    const measure = () => {
      const sy = window.scrollY || 0;
      tops = cards.map((c) => c.getBoundingClientRect().top + sy);
    };
    const update = () => {
      rafPending = false;
      if (!active) return;
      const sy = window.scrollY || 0;
      for (let i = 0; i < cards.length - 1; i++) {
        const nextTop = tops[i + 1] || 0;
        const delta = Math.max(0, Math.min(1, (sy + 180 - nextTop) / 360));
        cards[i].style.setProperty('--ff-stack-scale', (1 - delta * 0.045).toFixed(3));
        cards[i].style.setProperty('--ff-stack-y', (-delta * 8).toFixed(1) + 'px');
      }
    };
    const onScroll = () => { if (!rafPending) { rafPending = true; requestAnimationFrame(update); } };
    const onResize = () => { measure(); onScroll(); };
    measure();
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => { active = Boolean(entries[0]?.isIntersecting); if (active) { measure(); onScroll(); } }, { rootMargin: '120px 0px' });
      io.observe(stack);
    } else active = true;
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
  }
}

export function mountChapterStage(root = document) {
  const containers = Array.from(root.querySelectorAll('[data-ff-chapter-stage]'));
  for (const box of containers) {
    if (box.dataset.ffChapterBound === '1') continue;
    box.dataset.ffChapterBound = '1';
    const chapters = Array.from(box.querySelectorAll('[data-ff-chapter]'));
    const items = Array.from(box.querySelectorAll('[data-ff-stage-item]'));
    if (!chapters.length || !items.length) continue;
    const activate = (id) => {
      for (const ch of chapters) ch.classList.toggle('is-active', ch.dataset.ffChapter === id);
      for (const it of items) it.classList.toggle('is-active', it.dataset.ffStageItem === id);
    };
    activate(chapters[0].dataset.ffChapter);
    for (const ch of chapters) {
      ch.addEventListener('click', () => activate(ch.dataset.ffChapter), { passive: true });
      ch.addEventListener('pointerenter', () => activate(ch.dataset.ffChapter), { passive: true });
    }
    if (typeof IntersectionObserver === 'function' && !prefersReducedMotion()) {
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) activate(e.target.dataset.ffChapter);
      }, { rootMargin: '-30% 0px -45% 0px', threshold: 0.1 });
      for (const ch of chapters) io.observe(ch);
    }
  }
}

export function mountStateSvgMachines(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-state-svg]'));
  for (const el of nodes) {
    if (el.dataset.ffStateSvgBound === '1') continue;
    el.dataset.ffStateSvgBound = '1';
    if (!el.dataset.state) el.dataset.state = 'idle';
    for (const path of el.querySelectorAll('path, polyline, circle, line')) {
      try {
        if (typeof path.getTotalLength === 'function') {
          const len = Math.ceil(path.getTotalLength());
          if (len > 0 && Number.isFinite(len)) {
            path.style.strokeDasharray = String(len);
            if (el.dataset.state !== path.getAttribute('data-state-part')) {
              path.style.strokeDashoffset = String(len);
            }
          }
        }
      } catch (_err) { /* ignore non-rendered geometry */ }
    }
    if (typeof MutationObserver === 'function') {
      const sync = () => {
        const cur = el.dataset.state || 'idle';
        for (const part of el.querySelectorAll('[data-state-part]')) {
          const isMatch = part.getAttribute('data-state-part') === cur;
          const len = part.style.strokeDasharray || '';
          if (len) part.style.strokeDashoffset = isMatch ? '0' : len;
        }
      };
      new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['data-state'] });
    }
  }
}

export function mountOdometerTickers(root = document) {
  const nodes = Array.from(root.querySelectorAll('[data-ff-odometer]'));
  for (const el of nodes) {
    if (el.dataset.ffOdoBound === '1') continue;
    el.dataset.ffOdoBound = '1';
    const raw = (el.getAttribute('data-ff-odometer') || el.textContent || '').trim();
    if (!raw || prefersReducedMotion()) { el.textContent = raw; continue; }
    el.classList.add('ff-odo');
    el.setAttribute('aria-label', raw);
    el.textContent = '';
    for (const ch of raw) {
      if (ch >= '0' && ch <= '9') {
        const col = document.createElement('span');
        col.className = 'ff-odo-col';
        col.setAttribute('aria-hidden', 'true');
        const strip = document.createElement('span');
        strip.className = 'ff-odo-strip';
        strip.style.setProperty('--ff-odo-d', '0');
        for (let d = 0; d <= 9; d++) {
          const s = document.createElement('span');
          s.textContent = String(d);
          strip.appendChild(s);
        }
        col.appendChild(strip);
        el.appendChild(col);
        requestAnimationFrame(() => strip.style.setProperty('--ff-odo-d', ch));
      } else {
        const lit = document.createElement('span');
        lit.setAttribute('aria-hidden', 'true');
        lit.textContent = ch;
        el.appendChild(lit);
      }
    }
  }
}

export function mountPillTabs(root = document) {
  const groups = Array.from(root.querySelectorAll('[data-ff-pill-tabs]'));
  for (const grp of groups) {
    if (grp.dataset.ffPillBound === '1') continue;
    grp.dataset.ffPillBound = '1';
    const tabs = Array.from(grp.querySelectorAll('[role="tab"], button'));
    if (tabs.length < 2) continue;
    const ind = grp.querySelector('.ff-pill-indicator') || document.createElement('span');
    ind.className = 'ff-pill-indicator';
    ind.setAttribute('aria-hidden', 'true');
    if (!ind.parentElement) grp.insertBefore(ind, grp.firstChild);
    ind.style.width = '1px';
    const sync = (target) => {
      if (!target) return;
      const gr = grp.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      ind.style.setProperty('--ff-pill-x', (tr.left - gr.left).toFixed(1) + 'px');
      ind.style.setProperty('--ff-pill-sx', String(Math.max(1, tr.width).toFixed(1)));
    };
    const active = tabs.find((t) => t.getAttribute('aria-selected') === 'true' || t.getAttribute('aria-pressed') === 'true' || t.classList.contains('active')) || tabs[0];
    requestAnimationFrame(() => sync(active));
    for (const tab of tabs) tab.addEventListener('click', () => requestAnimationFrame(() => sync(tab)), { passive: true });
    window.addEventListener('resize', () => {
      const cur = tabs.find((t) => t.getAttribute('aria-selected') === 'true' || t.getAttribute('aria-pressed') === 'true' || t.classList.contains('active')) || tabs[0];
      sync(cur);
    }, { passive: true });
  }
}

export function mountSpringSheets(root = document) {
  const sheets = Array.from(root.querySelectorAll('[data-ff-spring-sheet]'));
  for (const sheet of sheets) {
    if (sheet.dataset.ffSheetBound === '1') continue;
    sheet.dataset.ffSheetBound = '1';
    let startY = 0, dy = 0, dragging = false;
    sheet.addEventListener('touchstart', (e) => {
      if (sheet.scrollTop > 2) return;
      startY = e.touches[0]?.clientY ?? 0; dy = 0; dragging = true;
      sheet.classList.add('is-dragging');
    }, { passive: true });
    sheet.addEventListener('touchmove', (e) => {
      if (!dragging) return;
      dy = Math.max(0, (e.touches[0]?.clientY ?? startY) - startY);
      if (dy > 0) sheet.style.transform = 'translate3d(0,' + dy.toFixed(0) + 'px,0)';
    }, { passive: true });
    sheet.addEventListener('touchend', () => {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('is-dragging');
      sheet.style.transform = '';
      if (dy > 96) {
        const closeBtn = sheet.querySelector('[data-ff-close], [aria-label*="关闭"], [aria-label*="Close"]');
        if (closeBtn && typeof closeBtn.click === 'function') closeBtn.click();
      }
    }, { passive: true });
  }
}

export function mountCodropsPrimitives(root = document) {
  mountLineMaskReveals(root);
  mountHoverPreview(root);
  mountCardStack(root);
  mountChapterStage(root);
  mountStateSvgMachines(root);
  mountOdometerTickers(root);
  mountPillTabs(root);
  mountSpringSheets(root);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.ForgeFlowMotion ||= {};
  Object.assign(window.ForgeFlowMotion, {
    mountLineMaskReveals,
    mountHoverPreview,
    mountCardStack,
    mountChapterStage,
    mountStateSvgMachines,
    mountOdometerTickers,
    mountPillTabs,
    mountSpringSheets,
    mountCodropsPrimitives,
  });
  const bootCodrops = () => { try { mountCodropsPrimitives(document); } catch (_err) { /* fail-safe */ } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootCodrops, { once: true });
  else bootCodrops();
}
`;
}
