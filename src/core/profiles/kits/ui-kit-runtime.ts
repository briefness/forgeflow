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
  svg.setAttribute('focusable', 'false');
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
    const clsSize = String(host.getAttribute('class') || '').match(/\\bicon-(12|14|16|18|20|24|28|32)\\b/);
    const hostStyle = typeof getComputedStyle === 'function' ? getComputedStyle(host) : null;
    const styledW = hostStyle ? parseFloat(hostStyle.width) : NaN;
    const styledH = hostStyle ? parseFloat(hostStyle.height) : NaN;
    const explicitStyleSize = (Number.isFinite(styledW) && styledW >= 10 && styledW <= 64 && (!Number.isFinite(styledH) || styledH < 4 || Math.abs(styledW - styledH) <= 4))
      ? Math.round(styledW)
      : 0;
    const size = Number(host.dataset.ffSize || host.dataset.size || (clsSize ? clsSize[1] : (explicitStyleSize || 18))) || 18;
    const svg = ffIcon(name, { size, label: host.getAttribute('aria-label') || '' });
    const hasTagScopedStyle = Boolean(
      hostStyle && (
        (hostStyle.position && hostStyle.position !== 'static')
        || hostStyle.pointerEvents === 'none'
        || (hostStyle.transform && hostStyle.transform !== 'none')
        || (hostStyle.transitionDuration && hostStyle.transitionDuration !== '0s')
      )
    );
    const isEmptyPlaceholder =
      (host.tagName === 'I' || (host.tagName === 'SPAN' && !(host.textContent || '').trim()))
      && !host.hasAttribute('data-ff-copy')
      && !host.matches('button, a, [role="button"], [tabindex]')
      && !hasTagScopedStyle;
    if (isEmptyPlaceholder) {
      if (host.classList?.length) svg.classList.add(...host.classList);
      if (host.id) svg.id = host.id;
      const title = host.getAttribute('title');
      if (title) svg.setAttribute('title', title);
      const inlineStyle = host.getAttribute('style');
      if (inlineStyle) svg.setAttribute('style', inlineStyle);
      const parentStyle = host.parentElement && typeof getComputedStyle === 'function' ? getComputedStyle(host.parentElement) : null;
      if (hostStyle?.color && parentStyle?.color && hostStyle.color !== parentStyle.color) {
        svg.style.color = hostStyle.color;
      }
      if (host.hasAttribute('data-ff-icon')) svg.setAttribute('data-ff-icon', name);
      if (host.hasAttribute('data-icon')) svg.setAttribute('data-icon', name);
      if (host.dataset.ffSize) svg.setAttribute('data-ff-size', host.dataset.ffSize);
      svg.setAttribute('data-ff-icon-bound', '1');
      host.replaceWith(svg);
    } else {
      host.replaceChildren(svg);
    }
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
          if (iconHost.tagName.toLowerCase() === 'svg') {
            const origHtml = Array.from(iconHost.childNodes).map((n) => n.cloneNode(true));
            const checkSvg = ffIcon('check', { size: sz });
            iconHost.replaceChildren(...Array.from(checkSvg.childNodes));
            setTimeout(() => iconHost.replaceChildren(...origHtml), 1600);
          } else {
            iconHost.replaceChildren(ffIcon('check', { size: sz }));
            setTimeout(() => iconHost.replaceChildren(ffIcon(origName, { size: sz })), 1600);
          }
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

let activeSelectCloser = null;
let themeSyncBound = false;

function parseRgbLuminance(colorStr) {
  const m = String(colorStr || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
  if (!m || (m[4] !== undefined && Number(m[4]) < 0.05)) return null;
  const c = [Number(m[1]), Number(m[2]), Number(m[3])].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function syncNativeTheme() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const body = document.body;
  const lum = (body && parseRgbLuminance(getComputedStyle(body).backgroundColor)) ?? parseRgbLuminance(getComputedStyle(document.documentElement).backgroundColor);
  if (lum !== null) {
    const target = lum < 0.35 ? 'dark' : 'light';
    const cur = String(getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
    if (cur === 'normal' || (target === 'dark' && !cur.includes('dark')) || (target === 'light' && cur === 'dark')) {
      document.documentElement.style.colorScheme = target;
    }
  }
  if (!themeSyncBound && typeof MutationObserver === 'function') {
    themeSyncBound = true;
    new MutationObserver(() => requestAnimationFrame(syncNativeTheme)).observe(document.documentElement, {
      attributes: true, attributeFilter: ['class', 'data-theme'],
    });
  }
}

export function mountThemedSelects(root = document) {
  if (typeof document === 'undefined') return;
  for (const select of root.querySelectorAll('select:not([multiple]):not([size]):not([data-ff-native])')) {
    if (select.dataset.ffSelectBound === '1' || select.closest('.ff-select-wrap')) continue;
    select.dataset.ffSelectBound = '1';

    const st = getComputedStyle(select);
    const parent = select.parentElement;
    const pSt = parent ? getComputedStyle(parent) : null;
    const rect = select.getBoundingClientRect();
    const pRect = parent ? parent.getBoundingClientRect() : null;
    const siblingControls = parent
      ? Array.from(parent.children).filter((ch) => ch !== select && ch.matches?.('input:not([type="hidden"]), select, textarea, button, [role="tablist"], [role="group"]'))
      : [];
    const isDedicatedSelectWrapper = Boolean(
      parent && (parent.tagName === 'LABEL' || parent.matches?.('[class*="select"]')) && siblingControls.length === 0
    );
    const isInline = !isDedicatedSelectWrapper && (
      select.classList.contains('ff-select-compact') || st.display.startsWith('inline') ||
      Boolean(pSt && pSt.display.includes('flex') && pSt.flexDirection !== 'column' && pRect && rect.width > 0 && rect.width < pRect.width * 0.85)
    );

    const wrap = document.createElement('div');
    wrap.className = isInline ? 'ff-select-wrap ff-select-wrap-inline' : 'ff-select-wrap';
    wrap.style.verticalAlign = 'middle';
    if (isDedicatedSelectWrapper && pSt && pSt.display.includes('flex')) {
      wrap.style.flex = '1 1 auto';
    }
    const effH = Math.max(Math.round(rect.height || 0), Math.round(parseFloat(st.minHeight) || 0));
    if (effH >= 24) wrap.style.setProperty('--ff-sel-h', \`\${effH}px\`);
    if (st.borderRadius && st.borderRadius !== '0px') wrap.style.setProperty('--ff-sel-r', st.borderRadius);
    if (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)') wrap.style.setProperty('--ff-sel-bg', st.backgroundColor);
    if (st.borderWidth && st.borderWidth !== '0px') wrap.style.setProperty('--ff-sel-bd', \`\${st.borderWidth} \${st.borderStyle || 'solid'} \${st.borderColor}\`);
    if (st.color) wrap.style.setProperty('--ff-sel-fg', st.color);
    if (st.fontSize) wrap.style.setProperty('--ff-sel-fs', st.fontSize);

    const authorCaret = parent
      ? Array.from(parent.children).find((ch) =>
          ch !== select
          && !ch.classList?.contains('sr-only')
          && !ch.classList?.contains('ff-sr-only')
          && (ch.matches?.('[data-ff-icon], [data-icon], svg, i, [class*="chevron"], [class*="caret"], [class*="arrow"]')
            || Boolean(ch.querySelector?.('svg, [data-ff-icon], [data-icon]')))
        ) || null
      : null;

    const display = document.createElement('div');
    const inheritedClasses = String(select.className || '').split(/\\s+/).filter((c) => c && c !== 'ff-select-native-proxy');
    display.className = [
      ...new Set([
        'ff-select',
        ...inheritedClasses,
        'ff-select-display',
        authorCaret ? 'ff-select-has-custom-caret' : 'ff-select-has-kit-caret',
      ]),
    ].join(' ');
    display.setAttribute('aria-hidden', 'true');
    if (st.paddingLeft && st.paddingLeft !== '0px') display.style.paddingLeft = st.paddingLeft;
    if (st.paddingRight && st.paddingRight !== '0px') display.style.paddingRight = st.paddingRight;
    const labelSpan = document.createElement('span');
    labelSpan.style.overflow = 'hidden';
    labelSpan.style.textOverflow = 'ellipsis';
    display.appendChild(labelSpan);

    if (authorCaret) {
      if (typeof getComputedStyle === 'function' && getComputedStyle(authorCaret).position !== 'static') {
        authorCaret.style.zIndex = '3';
        authorCaret.style.pointerEvents = 'none';
      }
    } else {
      const kitCaret = document.createElement('span');
      kitCaret.className = 'ff-select-caret';
      kitCaret.setAttribute('aria-hidden', 'true');
      kitCaret.appendChild(ffIcon('chevron-down', { size: 15 }));
      display.appendChild(kitCaret);
    }

    if (parent) parent.insertBefore(wrap, select);
    wrap.appendChild(display);
    select.classList.add('ff-select-native-proxy');
    wrap.appendChild(select);

    let menu = null;
    let open = false;
    let activeIdx = 0;

    const syncLabel = () => {
      const opt = select.selectedOptions?.[0] || select.options[select.selectedIndex] || select.options[0];
      labelSpan.textContent = opt ? opt.textContent || '' : '';
      display.classList.toggle('is-placeholder', Boolean(!opt || opt.value === ''));
      wrap.classList.toggle('is-disabled', Boolean(select.disabled));
    };

    const closeMenu = () => {
      if (!open) return;
      open = false;
      wrap.classList.remove('is-open');
      select.setAttribute('aria-expanded', 'false');
      if (menu) {
        menu.classList.remove('is-open');
        const m = menu;
        setTimeout(() => { if (!open && m.isConnected) m.hidden = true; }, 150);
      }
      if (activeSelectCloser === closeMenu) activeSelectCloser = null;
    };

    const getOptionButtons = () => (menu ? Array.from(menu.querySelectorAll('.ff-select-option:not([aria-disabled="true"])')) : []);

    const highlightActive = () => {
      const btns = getOptionButtons();
      if (!btns.length) return;
      activeIdx = Math.max(0, Math.min(activeIdx, btns.length - 1));
      btns.forEach((b, i) => b.classList.toggle('is-active', i === activeIdx));
      btns[activeIdx]?.scrollIntoView?.({ block: 'nearest' });
    };

    const selectOptionValue = (val) => {
      if (select.value !== val) {
        select.value = val;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncLabel();
      closeMenu();
    };

    const renderMenu = () => {
      if (!menu) {
        menu = document.createElement('div');
        menu.className = 'ff-select-menu';
        menu.setAttribute('role', 'listbox');
        menu.hidden = true;
        document.body.appendChild(menu);
      }
      menu.replaceChildren();
      const appendOpt = (opt) => {
        const isSel = opt.value === select.value && opt.selected;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ff-select-option';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(isSel));
        if (opt.disabled) btn.setAttribute('aria-disabled', 'true');
        btn.dataset.ffVal = opt.value;
        const txt = document.createElement('span');
        txt.textContent = opt.textContent || '';
        btn.appendChild(txt);
        if (isSel) btn.appendChild(ffIcon('check', { size: 14 }));
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          if (!opt.disabled) selectOptionValue(opt.value);
        });
        menu.appendChild(btn);
      };
      for (const child of Array.from(select.children)) {
        if (child.tagName === 'OPTGROUP') {
          const grp = document.createElement('div');
          grp.className = 'ff-select-group-label';
          grp.textContent = child.getAttribute('label') || '';
          menu.appendChild(grp);
          for (const opt of Array.from(child.children)) if (opt.tagName === 'OPTION') appendOpt(opt);
        } else if (child.tagName === 'OPTION') appendOpt(child);
      }
      const btns = getOptionButtons();
      const selIdx = btns.findIndex((b) => b.getAttribute('aria-selected') === 'true');
      activeIdx = selIdx >= 0 ? selIdx : 0;
    };

    const positionMenu = () => {
      if (!menu) return;
      const r = wrap.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      const spaceBelow = vh - r.bottom - 12;
      const spaceAbove = r.top - 12;
      const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
      menu.classList.toggle('is-up', openUp);
      menu.style.left = \`\${Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 160) - 8))}px\`;
      menu.style.width = \`\${Math.max(r.width, 160)}px\`;
      if (openUp) {
        menu.style.top = 'auto';
        menu.style.bottom = \`\${vh - r.top + 6}px\`;
      } else {
        menu.style.bottom = 'auto';
        menu.style.top = \`\${r.bottom + 6}px\`;
      }
    };

    const openMenu = () => {
      if (select.disabled || !select.isConnected) return;
      if (activeSelectCloser && activeSelectCloser !== closeMenu) activeSelectCloser();
      renderMenu();
      positionMenu();
      menu.hidden = false;
      open = true;
      wrap.classList.add('is-open');
      select.setAttribute('aria-expanded', 'true');
      activeSelectCloser = closeMenu;
      requestAnimationFrame(() => { if (open && menu) { menu.classList.add('is-open'); highlightActive(); } });
    };

    select.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0 || select.disabled) return;
      ev.preventDefault();
      select.focus();
      open ? closeMenu() : openMenu();
    });

    select.addEventListener('keydown', (ev) => {
      if (select.disabled) return;
      if (ev.key === 'Escape' && open) { ev.preventDefault(); closeMenu(); return; }
      if (ev.key === 'Tab' && open) { closeMenu(); return; }
      if (ev.key === ' ' || ev.key === 'Enter') {
        ev.preventDefault();
        if (!open) { openMenu(); return; }
        const btns = getOptionButtons();
        if (btns[activeIdx]) selectOptionValue(btns[activeIdx].dataset.ffVal ?? '');
        return;
      }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (!open) { openMenu(); return; }
        const btns = getOptionButtons();
        if (!btns.length) return;
        activeIdx = (activeIdx + (ev.key === 'ArrowDown' ? 1 : btns.length - 1)) % btns.length;
        highlightActive();
      }
    });

    select.addEventListener('change', syncLabel);
    select.addEventListener('blur', () => { setTimeout(() => { if (open && document.activeElement !== select && !(menu && menu.contains(document.activeElement))) closeMenu(); }, 60); });
    if (select.form) select.form.addEventListener('reset', () => requestAnimationFrame(syncLabel));
    if (typeof HTMLSelectElement !== 'undefined') {
      for (const prop of ['value', 'selectedIndex']) {
        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
        if (desc?.get && desc?.set) {
          try {
            Object.defineProperty(select, prop, {
              configurable: true,
              get() { return desc.get.call(this); },
              set(v) { desc.set.call(this, v); syncLabel(); },
            });
          } catch { /* non-configurable instance */ }
        }
      }
    }
    if (typeof MutationObserver === 'function') {
      new MutationObserver(() => requestAnimationFrame(syncLabel)).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected', 'value'] });
    }
    syncLabel();
  }
}

let escBound = false;
let domObserverBound = false;
export function initUiKit(root = document) {
  syncNativeTheme(); mountIcons(root); mountThemedSelects(root); mountOverlays(root); mountAccordions(root); mountCopyControls(root); mountCommandPalettes(root);
  if (!domObserverBound && typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    const target = document.body || document.documentElement;
    if (target) {
      domObserverBound = true;
      let scheduled = false;
      const mo = new MutationObserver((mutations) => {
        if (scheduled || !mutations.some((m) => m.addedNodes?.length)) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; mountIcons(document); mountThemedSelects(document); mountOverlays(document); mountAccordions(document); mountCopyControls(document); });
      });
      mo.observe(target, { childList: true, subtree: true });
    }
  }
  if (!escBound && typeof document !== 'undefined') {
    escBound = true;
    document.addEventListener('pointerdown', (ev) => {
      if (activeSelectCloser && !ev.target?.closest?.('.ff-select-wrap, .ff-select-menu')) activeSelectCloser();
    }, { passive: true });
    window.addEventListener('scroll', (ev) => {
      if (activeSelectCloser && !(ev.target instanceof Element && ev.target.closest('.ff-select-menu'))) activeSelectCloser();
    }, { passive: true, capture: true });
    window.addEventListener('resize', () => { if (activeSelectCloser) activeSelectCloser(); }, { passive: true });
    document.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        const cmdk = document.querySelector('[data-ff-cmdk]');
        if (cmdk) { ev.preventDefault(); cmdk.classList.contains('is-open') ? closeOverlay(cmdk) : openOverlay(cmdk); }
        return;
      }
      if (ev.key === 'Escape') {
        if (activeSelectCloser) activeSelectCloser();
        for (const openEl of document.querySelectorAll('.ff-modal-backdrop.is-open, .ff-drawer-backdrop.is-open, [data-ff-cmdk].is-open')) closeOverlay(openEl);
      }
    });
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.ForgeFlowUI ||= { FF_ICONS, resolveIconName, el, ffIcon, syncNativeTheme, mountIcons, mountThemedSelects, toast, openOverlay, closeOverlay, mountOverlays, mountAccordions, mountCopyControls, mountCommandPalettes, initUiKit };
  const boot = () => { try { initUiKit(document); } catch (err) { console.warn('[ui-kit]', err); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
}
`;
}
