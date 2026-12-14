/**
 * Built-in Zero-Dependency Shadcn / Radix / Lucide / Sonner / Vaul Inspired UI & Icon Kit
 * (`public/ui-kit.css`, `public/ui-kit.js`).
 *
 * Designed from open-source copy-paste component architecture (shadcn/ui, Reka UI, Lucide, Sonner):
 *  - 100% Design-Token driven (`--ff-color-*`, `--ff-radius`, `--ff-ease`) — rethemes automatically.
 *  - 100% XSS-safe DOM/SVG construction (ZERO `innerHTML`, ZERO external CDN fetches).
 *  - Dynamically enabled or disabled via `StackPreferences.uiLibrary` (`none` opts out cleanly).
 *  - Identical runtime in BOTH S2 `.pipeline/design-prototype.html` preview and S4/S5 production app.
 */

export function buildUiKitCss(): string {
  return `/**
 * ForgeFlow UI Component Primitives (public/ui-kit.css)
 * Inspired by shadcn/ui, Radix/Reka UI, Sonner, and Vaul — 100% CSS-token themed & accessible.
 */
.ff-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 16px;
  border-radius: var(--ff-radius-inner, 8px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  background: var(--ff-color-surface, #111318);
  color: var(--ff-color-text, #f8fafc);
  font-weight: 600;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  text-decoration: none;
  transition:
    transform var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    background-color var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-btn:hover {
  border-color: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 55%, var(--ff-color-border, #334155));
}
.ff-btn:active {
  transform: scale(var(--ff-press-scale, 0.96));
}
.ff-btn:focus-visible {
  outline: 2px solid var(--ff-color-primary, #38bdf8);
  outline-offset: 2px;
}
.ff-btn:disabled,
.ff-btn[aria-disabled="true"] {
  opacity: 0.52;
  cursor: not-allowed;
  transform: none;
}
.ff-btn-primary {
  background: var(--ff-color-primary, #38bdf8);
  color: var(--ff-color-on-primary, #041016);
  border-color: transparent;
}
.ff-btn-primary:hover {
  background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 88%, #ffffff);
}
.ff-btn-ghost {
  background: transparent;
  border-color: transparent;
}
.ff-btn-ghost:hover {
  background: color-mix(in srgb, var(--ff-color-text, #ffffff) 7%, transparent);
}
.ff-btn-outline {
  background: transparent;
}
.ff-btn-danger {
  background: color-mix(in srgb, #f43f5e 16%, transparent);
  color: #fb7185;
  border-color: color-mix(in srgb, #f43f5e 40%, transparent);
}
.ff-btn-sm {
  min-height: 32px;
  padding: 0 11px;
  font-size: 12.5px;
}
.ff-btn-icon {
  width: 36px;
  min-height: 36px;
  padding: 0;
}

.ff-card {
  background: var(--ff-color-surface, #0f1115);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  border-radius: var(--ff-radius, 12px);
  padding: var(--ff-space-card, 24px);
  box-shadow: var(--ff-shadow-card, 0 14px 36px -20px rgba(0, 0, 0, 0.55));
}

.ff-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.2));
  background: color-mix(in srgb, var(--ff-color-surface, #111318) 84%, transparent);
  color: var(--ff-color-text-muted, #94a3b8);
}
.ff-badge-primary {
  color: var(--ff-color-primary, #38bdf8);
  background: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 12%, transparent);
  border-color: color-mix(in srgb, var(--ff-color-primary, #38bdf8) 32%, transparent);
}
.ff-badge-success {
  color: #34d399;
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.3);
}
.ff-badge-danger {
  color: #fb7185;
  background: rgba(244, 63, 94, 0.12);
  border-color: rgba(244, 63, 94, 0.3);
}

.ff-input,
.ff-select {
  width: 100%;
  min-height: 40px;
  padding: 0 12px;
  border-radius: var(--ff-radius-inner, 8px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  background: color-mix(in srgb, var(--ff-color-bg, #090a0d) 72%, var(--ff-color-surface, #111318));
  color: var(--ff-color-text, #f8fafc);
  font: inherit;
  outline: none;
  transition:
    border-color var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    box-shadow var(--ff-duration-fast, 140ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-input:focus,
.ff-select:focus {
  border-color: var(--ff-color-primary, #38bdf8);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ff-color-primary, #38bdf8) 18%, transparent);
}

.ff-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  border-radius: var(--ff-radius, 12px);
}
.ff-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
.ff-table th,
.ff-table td {
  padding: 13px 16px;
  text-align: left;
  border-bottom: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.12));
  font-variant-numeric: tabular-nums;
}
.ff-table th {
  font-size: 12px;
  font-weight: 600;
  color: var(--ff-color-text-muted, #94a3b8);
  letter-spacing: 0.04em;
}
.ff-table tbody tr:last-child td {
  border-bottom: 0;
}
.ff-table tbody tr:hover {
  background: color-mix(in srgb, var(--ff-color-text, #ffffff) 3.5%, transparent);
}

.ff-kpi {
  padding: 16px 18px;
  border-radius: var(--ff-radius-inner, 8px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.16));
  background: var(--ff-color-surface, #0f1115);
}
.ff-kpi-value {
  display: block;
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
}
.ff-kpi-label {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--ff-color-text-muted, #94a3b8);
}

.ff-empty {
  padding: 40px 24px;
  text-align: center;
  border: 1px dashed var(--ff-color-border, rgba(148, 163, 184, 0.25));
  border-radius: var(--ff-radius, 12px);
  color: var(--ff-color-text-muted, #94a3b8);
}

.ff-kbd {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  font-family: var(--ff-font-mono, ui-monospace, monospace);
  font-size: 11px;
  border-radius: 5px;
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.25));
  border-bottom-width: 2px;
  background: var(--ff-color-surface, #111318);
}

.ff-icon {
  display: inline-block;
  width: 1em;
  height: 1em;
  vertical-align: -0.125em;
  flex-shrink: 0;
}

.ff-toast-stack {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 160;
  display: grid;
  gap: 10px;
  width: min(360px, calc(100vw - 32px));
  pointer-events: none;
}
.ff-toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--ff-radius, 10px);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  background: var(--ff-color-surface, #101218);
  color: var(--ff-color-text, #f8fafc);
  font-size: 13px;
  box-shadow: 0 18px 40px -16px rgba(0, 0, 0, 0.65);
  opacity: 0;
  transform: translate3d(0, 10px, 0);
  transition:
    opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-toast.is-open {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}
.ff-toast[data-type="success"] {
  border-color: rgba(52, 211, 153, 0.45);
}
.ff-toast[data-type="error"] {
  border-color: rgba(251, 113, 133, 0.45);
}

.ff-drawer-backdrop,
.ff-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 140;
  background: rgba(0, 0, 0, 0.62);
  backdrop-filter: blur(4px);
  display: flex;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-modal-backdrop {
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.ff-drawer-backdrop {
  justify-content: flex-end;
}
.ff-drawer-backdrop.is-open,
.ff-modal-backdrop.is-open {
  opacity: 1;
  pointer-events: auto;
}
.ff-drawer-panel {
  width: min(460px, 100%);
  height: 100%;
  background: var(--ff-color-surface, #0e1015);
  border-left: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.2));
  padding: 24px;
  overflow-y: auto;
  transform: translate3d(100%, 0, 0);
  transition: transform var(--ff-duration-slow, 280ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-drawer-backdrop.is-open .ff-drawer-panel {
  transform: translate3d(0, 0, 0);
}
.ff-modal-panel {
  width: min(500px, 100%);
  background: var(--ff-color-surface, #0e1015);
  border: 1px solid var(--ff-color-border, rgba(148, 163, 184, 0.22));
  border-radius: var(--ff-radius, 12px);
  padding: 24px;
  transform: translate3d(0, 10px, 0) scale(0.97);
  transition: transform var(--ff-duration-base, 200ms) var(--ff-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ff-modal-backdrop.is-open .ff-modal-panel {
  transform: translate3d(0, 0, 0) scale(1);
}

[data-ff-accordion] .ff-accordion-panel {
  display: none;
}
[data-ff-accordion][aria-expanded="true"] .ff-accordion-panel {
  display: block;
}

@media (prefers-reduced-motion: reduce) {
  .ff-btn,
  .ff-toast,
  .ff-drawer-backdrop,
  .ff-drawer-panel,
  .ff-modal-backdrop,
  .ff-modal-panel {
    transition: none !important;
  }
}
`;
}

export function buildUiKitJs(): string {
  return `/**
 * ForgeFlow Zero-Dependency UI & Lucide-Style Icon Runtime (public/ui-kit.js).
 * Provides XSS-safe DOM helpers, 32 crisp Lucide-style SVG icons, Sonner-style undoable toasts,
 * accessible modal/drawer focus management, and WAI-ARIA accordions.
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Curated 24x24 stroke-based vector icon paths (Lucide proportions, 1.75px stroke). */
export const FF_ICONS = Object.freeze({
  search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'm21 21-4.35-4.35'],
  star: ['M12 2.5 14.9 8.4l6.5.9-4.7 4.6 1.1 6.5L12 17.3 6.2 20.4l1.1-6.5-4.7-4.6 6.5-.9L12 2.5Z'],
  check: ['M20 6 9 17l-5-5'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  plus: ['M12 5v14', 'M5 12h14'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'],
  refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
  'chevron-down': ['m6 9 6 6 6-6'],
  'chevron-right': ['m9 18 6-6-6-6'],
  'arrow-right': ['M5 12h14', 'm12 5 7 7-7 7'],
  'arrow-up-right': ['M7 17 17 7', 'M7 7h10v10'],
  'arrow-left-right': ['m7 16-4-4 4-4', 'M3 12h18', 'm17 8 4 4-4 4'],
  'trending-up': ['m22 7-8.5 8.5-5-5L2 17', 'M16 7h6v6'],
  'trending-down': ['m22 17-8.5-8.5-5 5L2 7', 'M16 17h6v-6'],
  'shield-check': ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z', 'm9 12 2 2 4-4'],
  wallet: ['M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3v2a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5'],
  sparkles: ['m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z', 'M5 3v4', 'M3 5h4', 'M19 17v4', 'M17 19h4'],
  globe: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z'],
  lock: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14v10H5z'],
  zap: ['M13 2 3 14h9l-1 8 10-12h-9l1-8Z'],
  layers: ['m12 2 10 5-10 5L2 7l10-5Z', 'm2 17 10 5 10-5', 'm2 12 10 5 10-5'],
  chart: ['M3 3v18h18', 'm19 9-5 5-4-4-3 3'],
  sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M2 14h4', 'M10 8h4', 'M18 16h4'],
  bell: ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  user: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  'external-link': ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  copy: ['M8 8h12v12H8z', 'M16 8V4H4v12h4'],
  undo: ['M3 7v6h6', 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13'],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 16v-4', 'M12 8h.01'],
  alert: ['M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z', 'M12 9v4', 'M12 17h.01'],
  sun: ['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'],
});

/** XSS-safe DOM factory helper (no innerHTML). */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'className' || k === 'class') node.className = String(v);
    else if (k === 'textContent' || k === 'text') node.textContent = String(v);
    else if (k === 'value') node.value = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  const items = Array.isArray(children) ? children : [children];
  for (const child of items) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Creates an accessible, crisp Lucide-proportion vector SVG icon element. */
export function ffIcon(name, { size = 18, strokeWidth = 1.75, className = '', label = '' } = {}) {
  const paths = FF_ICONS[name] || FF_ICONS.sparkles;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', className ? \`ff-icon \${className}\` : 'ff-icon');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

/** Hydrates declarative \`<i data-ff-icon="shield-check"></i>\` placeholders cleanly. */
export function mountIcons(root = document) {
  for (const host of root.querySelectorAll('[data-ff-icon]')) {
    if (host.dataset.ffIconBound === '1') continue;
    host.dataset.ffIconBound = '1';
    const name = (host.dataset.ffIcon || '').trim();
    const size = Number(host.dataset.ffSize || 18) || 18;
    host.replaceChildren(ffIcon(name, { size, label: host.getAttribute('aria-label') || '' }));
  }
}

/** Sonner-style stacked toast notification with optional Undo action button. */
export function toast(message, { type = 'default', actionLabel = '', onAction = null, duration = 5000 } = {}) {
  let stack = document.querySelector('.ff-toast-stack');
  if (!stack) {
    stack = el('div', { className: 'ff-toast-stack', role: 'region', 'aria-live': 'polite', 'aria-label': '通知提示' });
    document.body.appendChild(stack);
  }
  const item = el('div', { className: 'ff-toast', role: 'status', 'data-type': type }, [
    el('span', { textContent: message }),
  ]);
  const dismiss = () => {
    item.classList.remove('is-open');
    setTimeout(() => item.remove(), 220);
  };
  if (actionLabel && typeof onAction === 'function') {
    const actionBtn = el('button', {
      type: 'button',
      className: 'ff-btn ff-btn-sm ff-btn-outline',
      textContent: actionLabel,
      onClick: () => {
        onAction();
        dismiss();
      },
    });
    item.appendChild(actionBtn);
  }
  const closeBtn = el('button', {
    type: 'button',
    className: 'ff-btn ff-btn-sm ff-btn-ghost ff-btn-icon',
    'aria-label': '关闭提示',
    onClick: dismiss,
  }, [ffIcon('x', { size: 14 })]);
  item.appendChild(closeBtn);
  stack.appendChild(item);
  requestAnimationFrame(() => item.classList.add('is-open'));
  if (duration > 0) setTimeout(dismiss, duration);
  return dismiss;
}

const lastTriggerMap = new WeakMap();

export function openOverlay(id) {
  const node = typeof id === 'string' ? document.getElementById(id) : id;
  if (!node) return;
  lastTriggerMap.set(node, document.activeElement);
  node.hidden = false;
  node.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => node.classList.add('is-open'));
  const focusable = node.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  if (focusable && typeof focusable.focus === 'function') focusable.focus();
}

export function closeOverlay(id) {
  const node = typeof id === 'string' ? document.getElementById(id) : id;
  if (!node) return;
  node.classList.remove('is-open');
  node.setAttribute('aria-hidden', 'true');
  setTimeout(() => { node.hidden = true; }, 220);
  const trigger = lastTriggerMap.get(node);
  if (trigger && typeof trigger.focus === 'function') trigger.focus();
}

export function mountOverlays(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-modal-open], [data-ff-drawer-open]')) {
    if (btn.dataset.ffOverlayBound === '1') continue;
    btn.dataset.ffOverlayBound = '1';
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.ffModalOpen || btn.dataset.ffDrawerOpen;
      if (targetId) openOverlay(targetId);
    });
  }
  for (const btn of root.querySelectorAll('[data-ff-close]')) {
    if (btn.dataset.ffCloseBound === '1') continue;
    btn.dataset.ffCloseBound = '1';
    btn.addEventListener('click', () => {
      const parent = btn.closest('.ff-modal-backdrop, .ff-drawer-backdrop, [role="dialog"]');
      if (parent) closeOverlay(parent);
    });
  }
  for (const backdrop of root.querySelectorAll('.ff-modal-backdrop, .ff-drawer-backdrop')) {
    if (backdrop.dataset.ffBackdropBound === '1') continue;
    backdrop.dataset.ffBackdropBound = '1';
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeOverlay(backdrop);
    });
  }
}

export function mountAccordions(root = document) {
  for (const acc of root.querySelectorAll('[data-ff-accordion]')) {
    if (acc.dataset.ffAccBound === '1') continue;
    acc.dataset.ffAccBound = '1';
    const trigger = acc.querySelector('button, [role="button"]');
    if (!trigger) continue;
    trigger.addEventListener('click', () => {
      const next = acc.getAttribute('aria-expanded') !== 'true';
      acc.setAttribute('aria-expanded', String(next));
    });
  }
}

let escBound = false;
export function initUiKit(root = document) {
  mountIcons(root);
  mountOverlays(root);
  mountAccordions(root);
  if (!escBound && typeof document !== 'undefined') {
    escBound = true;
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      for (const openEl of document.querySelectorAll('.ff-modal-backdrop.is-open, .ff-drawer-backdrop.is-open')) {
        closeOverlay(openEl);
      }
    });
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (!window.ForgeFlowUI) {
    window.ForgeFlowUI = {
      FF_ICONS,
      el,
      ffIcon,
      mountIcons,
      toast,
      openOverlay,
      closeOverlay,
      mountOverlays,
      mountAccordions,
      initUiKit,
    };
  }
  const autoBootUiKit = () => {
    try {
      initUiKit(document);
    } catch (err) {
      console.warn('[ui-kit]', err);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoBootUiKit, { once: true });
  } else {
    autoBootUiKit();
  }
}
`;
}

/**
 * Self-contained IIFE bundle for S2 sandboxed `.pipeline/design-prototype.html` previews
 * (runs under strict CSP `script-src 'unsafe-inline'` without module imports).
 */
export function buildInlineUiKitBundleJs(): string {
  const body = buildUiKitJs()
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var)/gm, '')
    .replace(/if\s*\(typeof window !== 'undefined'[\s\S]*$/m, '');
  return `(function () {
  'use strict';
${body}
  window.ForgeFlowUI = {
    FF_ICONS,
    el,
    ffIcon,
    mountIcons,
    toast,
    openOverlay,
    closeOverlay,
    mountOverlays,
    mountAccordions,
    initUiKit,
  };
  function bootForgeFlowUI() {
    try {
      initUiKit(document);
    } catch (err) {
      console.warn('[ui-kit]', err);
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootForgeFlowUI, { once: true });
  } else {
    bootForgeFlowUI();
  }
})();`;
}
