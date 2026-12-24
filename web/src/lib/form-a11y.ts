import type { DesignUploadImageInput } from '../../../src/core/design-system.js';
import { t } from '../i18n/index.js';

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
  const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
}

function spokenText(node: HTMLElement): string {
  const copy = node.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => n.replaceWith(`${n.getAttribute('aria-label')}: `));
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function attachAccessibleFormValidation(form: HTMLFormElement): () => void {
  const announcer = ensureAnnouncer();
  const flagged = new WeakSet<Element>();
  const announced = new WeakSet<Element>();
  const dirtyFallback = new WeakMap<Element, { interacted: boolean; blurred: boolean }>();
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');

  const announceError = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => {
    const errNode = el.dataset.error ? document.getElementById(el.dataset.error) : null;
    if (!errNode) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => { announcer.textContent = label + spokenText(errNode); }, 500);
  };

  const syncField = (target: EventTarget | null, announce = false) => {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
    const blurred = Boolean(dirtyFallback.get(target)?.blurred);
    const isInvalid = supportsUserInvalid ? target.matches(':user-invalid') : !target.validity.valid && blurred;
    if (!supportsUserInvalid && blurred) {
      target.classList.toggle('user-invalid-fallback', !target.validity.valid);
      target.classList.toggle('user-valid-fallback', target.validity.valid);
    }
    if (isInvalid) {
      if (announce && !announced.has(target)) { announceError(target); announced.add(target); }
      target.setAttribute('aria-invalid', 'true');
      linkError(target, true);
      flagged.add(target);
    } else if (flagged.has(target) || target.getAttribute('aria-invalid') !== 'true') {
      target.setAttribute('aria-invalid', 'false');
      linkError(target, false);
      flagged.delete(target);
      announced.delete(target);
      if (announcedField === target) { clearTimeout(announceTimer); announcer.textContent = ''; }
    }
  };

  form.querySelectorAll('input, select, textarea').forEach((el) => el.setAttribute('aria-invalid', 'false'));

  const onBlur = (e: Event) => {
    if (e.target instanceof Element) dirtyFallback.set(e.target, { interacted: dirtyFallback.get(e.target)?.interacted ?? false, blurred: true });
    syncField(e.target, true);
  };
  const onInput = (e: Event) => {
    if (e.target instanceof Element) {
      dirtyFallback.set(e.target, { interacted: true, blurred: dirtyFallback.get(e.target)?.blurred ?? false });
      if (e.target.hasAttribute('aria-invalid')) syncField(e.target, false);
    }
  };
  const onInvalid = (e: Event) => {
    if (e.target instanceof Element) { dirtyFallback.set(e.target, { interacted: true, blurred: true }); announced.add(e.target); }
    syncField(e.target, false);
  };
  const onReset = () => setTimeout(() => form.querySelectorAll('input, select, textarea').forEach((el) => {
    dirtyFallback.delete(el);
    el.classList.remove('user-invalid-fallback', 'user-valid-fallback');
    syncField(el, false);
  }));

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
  if ('closedBy' in HTMLDialogElement.prototype) return () => {};
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  const onDown = (e: PointerEvent) => { pressedOutside = isOutside(e); };
  const onUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e) && dialog.getAttribute('closedby') === 'any') dialog.close();
  };
  dialog.addEventListener('pointerdown', onDown);
  dialog.addEventListener('pointerup', onUp);
  return () => {
    dialog.removeEventListener('pointerdown', onDown);
    dialog.removeEventListener('pointerup', onUp);
  };
}

export async function readDesignImageFiles(
  files: File[],
  existingCount: number,
  options: { maxFiles?: number; strictFormat?: boolean } = {}
): Promise<{ added: DesignUploadImageInput[]; error: string | null }> {
  const maxFiles = options.maxFiles ?? 4;
  const added: DesignUploadImageInput[] = [];
  let error: string | null = null;
  for (const file of files) {
    if (existingCount + added.length >= maxFiles) {
      error = t(`最多支持导入 ${maxFiles} 张设计稿参考图`, `Up to ${maxFiles} design reference images are supported`);
      break;
    }
    const validType = options.strictFormat ? /^image\/(?:png|jpeg|webp)$/i.test(file.type) : file.type.startsWith('image/');
    if (!validType) {
      error = t(`文件 ${file.name} 不受支持，仅支持 PNG / JPG / WebP`, `Unsupported file ${file.name}. Only PNG / JPG / WebP are allowed.`);
      continue;
    }
    if (file.size > 4 * 1024 * 1024) {
      error = t(`文件 ${file.name || '剪贴板图片'} 超过 4MB 单张上限`, `File ${file.name || 'clipboard image'} exceeds the 4MB limit.`);
      continue;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error(t('读取图片失败', 'Failed to read image')));
      reader.readAsDataURL(file);
    });
    const name = file.name || `paste-${existingCount + added.length + 1}.png`;
    added.push({ name, label: name.replace(/\.[a-z0-9]+$/i, ''), dataUrl });
  }
  return { added, error };
}
