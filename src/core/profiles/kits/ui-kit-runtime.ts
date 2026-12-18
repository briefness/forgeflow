/** ForgeFlow XSS-Safe UI, Interaction & Icon Hydration Runtime (`public/ui-kit.js`). */
import { buildUiKitIconsSnippet } from './ui-kit-icons.js';

export function buildUiKitJs(): string {
  return `/**
 * ForgeFlow Zero-Dependency UI, Interaction & Lucide-Style Icon Runtime (public/ui-kit.js).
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
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function ffIcon(name, { size = 18, strokeWidth = 1.75, className = '', label = '' } = {}) {
  const paths = FF_ICONS[resolveIconName(name)] || FF_ICONS.layers;
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of [
    ['viewBox', '0 0 24 24'], ['width', String(size)], ['height', String(size)],
    ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', String(strokeWidth)],
    ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'],
    ['class', className ? \`ff-icon \${className}\` : 'ff-icon'],
  ]) svg.setAttribute(k, v);
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); }
  else svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

export function mountIcons(root = document) {
  for (const host of root.querySelectorAll('[data-ff-icon], [data-icon]')) {
    if (host.dataset.ffIconBound === '1') continue;
    host.dataset.ffIconBound = '1';
    const name = (host.dataset.ffIcon || host.dataset.icon || host.getAttribute('aria-label') || 'sparkles').trim();
    const size = Number(host.dataset.ffSize || host.dataset.size || 18) || 18;
    host.replaceChildren(ffIcon(name, { size, label: host.getAttribute('aria-label') || '' }));
  }
  for (const box of root.querySelectorAll('.icon-btn, .ff-icon-box, button[class*="icon"], span[class*="icon"]')) {
    if (box.dataset.ffIconBound === '1' || (box.textContent || '').trim().length > 0 || box.querySelector('svg, img, canvas')) continue;
    box.dataset.ffIconBound = '1';
    box.appendChild(ffIcon(box.getAttribute('aria-label') || box.getAttribute('title') || box.id || 'sparkles', { size: 18 }));
  }
}

export function toast(message, { type = 'default', actionLabel = '', onAction = null, duration = 5000 } = {}) {
  let stack = document.querySelector('.ff-toast-stack');
  if (!stack) {
    stack = el('div', { className: 'ff-toast-stack', role: 'region', 'aria-live': 'polite', 'aria-label': '通知提示' });
    document.body.appendChild(stack);
  }
  const item = el('div', { className: 'ff-toast', role: 'status', 'data-type': type }, [el('span', { textContent: message })]);
  const dismiss = () => { item.classList.remove('is-open'); setTimeout(() => item.remove(), 220); };
  if (actionLabel && typeof onAction === 'function') {
    item.appendChild(el('button', { type: 'button', className: 'ff-btn ff-btn-sm ff-btn-outline', textContent: actionLabel, onClick: () => { onAction(); dismiss(); } }));
  }
  item.appendChild(el('button', { type: 'button', className: 'ff-btn ff-btn-sm ff-btn-ghost ff-btn-icon', 'aria-label': '关闭提示', onClick: dismiss }, [ffIcon('x', { size: 14 })]));
  stack.appendChild(item);
  requestAnimationFrame(() => item.classList.add('is-open'));
  if (duration > 0) setTimeout(dismiss, duration);
  return dismiss;
}

const lastTriggerMap = new WeakMap();
const resolveNode = (id) => (typeof id === 'string' ? document.getElementById(id) : id);

export function openOverlay(id) {
  const node = resolveNode(id);
  if (!node) return;
  lastTriggerMap.set(node, document.activeElement);
  node.hidden = false;
  node.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => node.classList.add('is-open'));
  const focusable = node.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  if (focusable && typeof focusable.focus === 'function') focusable.focus();
}

export function closeOverlay(id) {
  const node = resolveNode(id);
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
    btn.addEventListener('click', () => { const t = btn.dataset.ffModalOpen || btn.dataset.ffDrawerOpen; if (t) openOverlay(t); });
  }
  for (const btn of root.querySelectorAll('[data-ff-close]')) {
    if (btn.dataset.ffCloseBound === '1') continue;
    btn.dataset.ffCloseBound = '1';
    btn.addEventListener('click', () => { const p = btn.closest('.ff-modal-backdrop, .ff-drawer-backdrop, [role="dialog"]'); if (p) closeOverlay(p); });
  }
  for (const backdrop of root.querySelectorAll('.ff-modal-backdrop, .ff-drawer-backdrop')) {
    if (backdrop.dataset.ffBackdropBound === '1') continue;
    backdrop.dataset.ffBackdropBound = '1';
    backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) closeOverlay(backdrop); });
  }
}

export function mountAccordions(root = document) {
  for (const acc of root.querySelectorAll('[data-ff-accordion]')) {
    if (acc.dataset.ffAccBound === '1') continue;
    acc.dataset.ffAccBound = '1';
    acc.querySelector('button, [role="button"]')?.addEventListener('click', () => {
      acc.setAttribute('aria-expanded', String(acc.getAttribute('aria-expanded') !== 'true'));
    });
  }
}

export function mountCopyControls(root = document) {
  for (const btn of root.querySelectorAll('[data-ff-copy]')) {
    if (btn.dataset.ffCopyBound === '1') continue;
    btn.dataset.ffCopyBound = '1';
    btn.addEventListener('click', async () => {
      const targetSel = btn.dataset.ffCopyTarget;
      const cleaned = String((targetSel ? document.querySelector(targetSel)?.textContent : '') || btn.dataset.ffCopy || btn.textContent || '').trim();
      if (!cleaned) return;
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(cleaned);
        const iconHost = btn.querySelector('[data-ff-icon]');
        if (iconHost) {
          const origName = iconHost.dataset.ffIcon || 'copy';
          const sz = Number(iconHost.dataset.ffSize || 16) || 16;
          iconHost.replaceChildren(ffIcon('check', { size: sz }));
          setTimeout(() => iconHost.replaceChildren(ffIcon(origName, { size: sz })), 1600);
        }
        toast(btn.dataset.ffCopyToast || '已复制到剪贴板', { type: 'success', duration: 2200 });
      } catch (err) { console.warn('[ui-kit:copy]', err); }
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
      if (!visible.length) return;
      activeIdx = Math.max(0, Math.min(activeIdx, visible.length - 1));
      visible.forEach((item, idx) => item.classList.toggle('is-active', idx === activeIdx));
    };
    if (input) {
      input.addEventListener('input', () => {
        const q = String(input.value || '').trim().toLowerCase();
        for (const item of items()) item.hidden = Boolean(q && !(item.dataset.ffKeywords || item.textContent || '').toLowerCase().includes(q));
        activeIdx = 0; syncHighlight();
      });
      input.addEventListener('keydown', (ev) => {
        const visible = items().filter((item) => !item.hidden);
        if (!visible.length) return;
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          activeIdx = (activeIdx + (ev.key === 'ArrowDown' ? 1 : visible.length - 1)) % visible.length;
          syncHighlight();
        } else if (ev.key === 'Enter' && visible[activeIdx]) {
          ev.preventDefault(); visible[activeIdx].click(); closeOverlay(palette);
        }
      });
    }
    syncHighlight();
  }
}

let escBound = false;
let domObserverBound = false;
export function initUiKit(root = document) {
  mountIcons(root); mountOverlays(root); mountAccordions(root); mountCopyControls(root); mountCommandPalettes(root);
  if (!domObserverBound && typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    const target = document.body || document.documentElement;
    if (target) {
      domObserverBound = true;
      let scheduled = false;
      const mo = new MutationObserver((mutations) => {
        if (scheduled || !mutations.some((m) => m.addedNodes?.length)) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; mountIcons(document); mountOverlays(document); mountAccordions(document); mountCopyControls(document); });
      });
      mo.observe(target, { childList: true, subtree: true });
    }
  }
  if (!escBound && typeof document !== 'undefined') {
    escBound = true;
    document.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        const cmdk = document.querySelector('[data-ff-cmdk]');
        if (cmdk) { ev.preventDefault(); cmdk.classList.contains('is-open') ? closeOverlay(cmdk) : openOverlay(cmdk); }
        return;
      }
      if (ev.key === 'Escape') {
        for (const openEl of document.querySelectorAll('.ff-modal-backdrop.is-open, .ff-drawer-backdrop.is-open, [data-ff-cmdk].is-open')) closeOverlay(openEl);
      }
    });
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.ForgeFlowUI ||= { FF_ICONS, resolveIconName, el, ffIcon, mountIcons, toast, openOverlay, closeOverlay, mountOverlays, mountAccordions, mountCopyControls, mountCommandPalettes, initUiKit };
  const boot = () => { try { initUiKit(document); } catch (err) { console.warn('[ui-kit]', err); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
}
`;
}
