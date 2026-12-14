let announcerEl: HTMLDivElement | null = null;
let announceTimer: ReturnType<typeof setTimeout> | undefined;
let announcedField: Element | null = null;

function ensureAnnouncer(): HTMLDivElement {
  if (!announcerEl) {
    announcerEl = document.createElement('div');
    announcerEl.setAttribute('aria-live', 'polite');
    announcerEl.className = 'visually-hidden';
    document.body.append(announcerEl);
  }
  return announcerEl;
}

function linkError(el: HTMLElement, shown: boolean): void {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length > 0) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
}

function spokenText(node: HTMLElement): string {
  const copy = node.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
    n.replaceWith(`${n.getAttribute('aria-label')}: `);
  });
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function attachAccessibleFormValidation(form: HTMLFormElement): () => void {
  const announcer = ensureAnnouncer();
  const flagged = new WeakSet<Element>();
  const announced = new WeakSet<Element>();
  const dirtyFallback = new WeakMap<Element, { interacted: boolean; blurred: boolean }>();
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');

  const announceError = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const errNode = document.getElementById(errorId);
    if (!errNode) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = label + spokenText(errNode);
    }, 500);
  };

  const syncField = (target: EventTarget | null, announce = false) => {
    if (
      !(
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      )
    ) {
      return;
    }

    const isInvalid = supportsUserInvalid
      ? target.matches(':user-invalid')
      : !target.validity.valid && Boolean(dirtyFallback.get(target)?.blurred);

    if (!supportsUserInvalid) {
      const state = dirtyFallback.get(target);
      if (state?.blurred) {
        target.classList.toggle('user-invalid-fallback', !target.validity.valid);
        target.classList.toggle('user-valid-fallback', target.validity.valid);
      }
    }

    if (isInvalid) {
      if (announce && !announced.has(target)) {
        announceError(target);
        announced.add(target);
      }
      target.setAttribute('aria-invalid', 'true');
      linkError(target, true);
      flagged.add(target);
    } else if (flagged.has(target) || target.getAttribute('aria-invalid') !== 'true') {
      target.setAttribute('aria-invalid', 'false');
      linkError(target, false);
      flagged.delete(target);
      announced.delete(target);
      if (announcedField === target) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  form.querySelectorAll('input, select, textarea').forEach((el) => {
    el.setAttribute('aria-invalid', 'false');
  });

  const onBlur = (e: Event) => {
    if (e.target instanceof Element) {
      const s = dirtyFallback.get(e.target) ?? { interacted: false, blurred: false };
      s.blurred = true;
      dirtyFallback.set(e.target, s);
    }
    syncField(e.target, true);
  };

  const onInput = (e: Event) => {
    if (e.target instanceof Element) {
      const s = dirtyFallback.get(e.target) ?? { interacted: false, blurred: false };
      s.interacted = true;
      dirtyFallback.set(e.target, s);
    }
    if (e.target instanceof Element && e.target.hasAttribute('aria-invalid')) {
      syncField(e.target, false);
    }
  };

  const onInvalid = (e: Event) => {
    if (e.target instanceof Element) {
      dirtyFallback.set(e.target, { interacted: true, blurred: true });
      announced.add(e.target);
    }
    syncField(e.target, false);
  };

  const onReset = () => {
    setTimeout(() => {
      form.querySelectorAll('input, select, textarea').forEach((el) => {
        dirtyFallback.delete(el);
        el.classList.remove('user-invalid-fallback', 'user-valid-fallback');
        syncField(el, false);
      });
    });
  };

  form.addEventListener('blur', onBlur, true);
  form.addEventListener('input', onInput);
  form.addEventListener('invalid', onInvalid, true);
  form.addEventListener('reset', onReset, true);

  return () => {
    form.removeEventListener('blur', onBlur, true);
    form.removeEventListener('input', onInput);
    form.removeEventListener('invalid', onInvalid, true);
    form.removeEventListener('reset', onReset, true);
  };
}

export function attachDialogLightDismissFallback(dialog: HTMLDialogElement): () => void {
  if ('closedBy' in HTMLDialogElement.prototype) {
    return () => {};
  }
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  const onDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };
  const onUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      if (dialog.getAttribute('closedby') !== 'any') return;
      dialog.close();
    }
  };
  dialog.addEventListener('pointerdown', onDown);
  dialog.addEventListener('pointerup', onUp);
  return () => {
    dialog.removeEventListener('pointerdown', onDown);
    dialog.removeEventListener('pointerup', onUp);
  };
}
