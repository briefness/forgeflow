/**
 * ForgeFlow XSS-Safe UI, Interaction & Icon Hydration Runtime (`public/ui-kit.js`).
 */
import { buildUiKitIconsSnippet } from './ui-kit-icons.js';

export function buildUiKitJs(): string {
  return `/**
 * ForgeFlow Zero-Dependency UI, Interaction & Lucide-Style Icon Runtime (public/ui-kit.js).
 * Provides XSS-safe DOM helpers, 78 crisp Lucide-proportion SVG icons with semantic aliases
 * & zero-empty fallback, Sonner-style undoable toasts, Linear CMDK command palette (Cmd/Ctrl+K),
 * zero-latency copy-to-clipboard morph, accessible modal/drawer focus management, and accordions.
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

${buildUiKitIconsSnippet()}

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
  const resolved = resolveIconName(name);
  const paths = FF_ICONS[resolved] || FF_ICONS.layers;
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

/** Hydrates declarative \`<i data-ff-icon="shield-check"></i>\` AND rescues empty icon containers cleanly. */
export function mountIcons(root = document) {
  for (const host of root.querySelectorAll('[data-ff-icon], [data-icon]')) {
    if (host.dataset.ffIconBound === '1') continue;
    host.dataset.ffIconBound = '1';
    const name = (host.dataset.ffIcon || host.dataset.icon || host.getAttribute('aria-label') || 'sparkles').trim();
    const size = Number(host.dataset.ffSize || host.dataset.size || 18) || 18;
    host.replaceChildren(ffIcon(name, { size, label: host.getAttribute('aria-label') || '' }));
  }
  // Rescue empty .icon-btn / .ff-icon-box / [class*="icon"] elements that forgot an inner <svg>
  for (const box of root.querySelectorAll('.icon-btn, .ff-icon-box, button[class*="icon"], span[class*="icon"]')) {
    if (box.dataset.ffIconBound === '1') continue;
    if ((box.textContent || '').trim().length > 0) continue;
    if (box.querySelector('svg, img, canvas')) continue;
    box.dataset.ffIconBound = '1';
    const hint = box.getAttribute('aria-label') || box.getAttribute('title') || box.id || 'sparkles';
    box.appendChild(ffIcon(hint, { size: 18 }));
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

export function mountCopyControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-copy]')) {
    if (btn.dataset.ffCopyBound === '1') continue;
    btn.dataset.ffCopyBound = '1';
    btn.addEventListener('click', async () => {
      const targetSel = btn.dataset.ffCopyTarget;
      const text =
        (targetSel ? document.querySelector(targetSel)?.textContent : '') ||
        btn.dataset.ffCopy ||
        btn.textContent ||
        '';
      const cleaned = String(text).trim();
      if (!cleaned) return;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(cleaned);
        }
        const iconHost = btn.querySelector('[data-ff-icon]');
        if (iconHost) {
          const origName = iconHost.dataset.ffIcon || 'copy';
          iconHost.replaceChildren(ffIcon('check', { size: Number(iconHost.dataset.ffSize || 16) || 16 }));
          setTimeout(() => {
            iconHost.replaceChildren(ffIcon(origName, { size: Number(iconHost.dataset.ffSize || 16) || 16 }));
          }, 1600);
        }
        toast(btn.dataset.ffCopyToast || '已复制到剪贴板', { type: 'success', duration: 2200 });
      } catch (err) {
        console.warn('[ui-kit:copy]', err);
      }
    });
  }
}

export function mountCommandPalettes(root = document) {
  for (const palette of root.querySelectorAll('[data-ff-cmdk]')) {
    if (palette.dataset.ffCmdkBound === '1') continue;
    palette.dataset.ffCmdkBound = '1';
    const input = palette.querySelector('input[type="search"], input[type="text"], .ff-cmdk-input');
    const items = () => Array.from(palette.querySelectorAll('[data-ff-cmdk-item], .ff-cmdk-item'));
    let activeIdx = 0;

    const syncHighlight = () => {
      const visible = items().filter((item) => !item.hidden);
      if (visible.length === 0) return;
      activeIdx = Math.max(0, Math.min(activeIdx, visible.length - 1));
      visible.forEach((item, idx) => item.classList.toggle('is-active', idx === activeIdx));
    };

    if (input) {
      input.addEventListener('input', () => {
        const q = String(input.value || '').trim().toLowerCase();
        for (const item of items()) {
          const hay = (item.dataset.ffKeywords || item.textContent || '').toLowerCase();
          item.hidden = Boolean(q && !hay.includes(q));
        }
        activeIdx = 0;
        syncHighlight();
      });
      input.addEventListener('keydown', (ev) => {
        const visible = items().filter((item) => !item.hidden);
        if (visible.length === 0) return;
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          activeIdx = (activeIdx + 1) % visible.length;
          syncHighlight();
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          activeIdx = (activeIdx - 1 + visible.length) % visible.length;
          syncHighlight();
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          const chosen = visible[activeIdx];
          if (chosen) {
            chosen.click();
            closeOverlay(palette);
          }
        }
      });
    }
    syncHighlight();
  }
}

let escBound = false;
let domObserverBound = false;
export function initUiKit(root = document) {
  mountIcons(root);
  mountOverlays(root);
  mountAccordions(root);
  mountCopyControls(root);
  mountCommandPalettes(root);
  if (!domObserverBound && typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    const observeTarget = document.body || document.documentElement;
    if (observeTarget) {
      domObserverBound = true;
      let hydrateScheduled = false;
      const mo = new MutationObserver((mutations) => {
        if (hydrateScheduled) return;
        for (const m of mutations) {
          if (m.addedNodes && m.addedNodes.length > 0) {
            hydrateScheduled = true;
            requestAnimationFrame(() => {
              hydrateScheduled = false;
              mountIcons(document);
              mountOverlays(document);
              mountAccordions(document);
              mountCopyControls(document);
            });
            break;
          }
        }
      });
      mo.observe(observeTarget, { childList: true, subtree: true });
    }
  }
  if (!escBound && typeof document !== 'undefined') {
    escBound = true;
    document.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        const cmdk = document.querySelector('[data-ff-cmdk]');
        if (cmdk) {
          ev.preventDefault();
          if (cmdk.classList.contains('is-open')) closeOverlay(cmdk);
          else openOverlay(cmdk);
        }
        return;
      }
      if (ev.key !== 'Escape') return;
      for (const openEl of document.querySelectorAll('.ff-modal-backdrop.is-open, .ff-drawer-backdrop.is-open, [data-ff-cmdk].is-open')) {
        closeOverlay(openEl);
      }
    });
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (!window.ForgeFlowUI) {
    window.ForgeFlowUI = {
      FF_ICONS,
      resolveIconName,
      el,
      ffIcon,
      mountIcons,
      toast,
      openOverlay,
      closeOverlay,
      mountOverlays,
      mountAccordions,
      mountCopyControls,
      mountCommandPalettes,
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
