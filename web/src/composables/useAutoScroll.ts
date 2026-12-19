import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

const BOTTOM_ATTACH_PX = 28;
const BOTTOM_DETACH_PX = 44;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/**
 * Silky 120fps rAF-coalesced sticky-bottom auto-scroll composable.
 * - Automatically follows streaming content while pinned to bottom.
 * - Immediately yields to user intent (wheel-up / touch / scrollbar drag) without ever fighting scroll position.
 * - Coalesces rapid SSE chunks into a single smooth damped rAF loop (0% CPU when idle, respects reduced-motion).
 */
export function useStickyAutoScroll(containerRef: Ref<HTMLElement | null>) {
  const pinned = ref(true);
  const hasUnread = ref(false);

  let rafId: number | null = null;
  let animating = false;
  let lastProgrammaticAt = 0;
  let boundEl: HTMLElement | null = null;

  const stopGlide = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    animating = false;
  };

  const distanceFromBottom = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);

  const runGlide = (instant = false) => {
    const el = containerRef.value;
    if (!el) return;
    const dist = distanceFromBottom(el);
    if (dist <= 1) {
      stopGlide();
      return;
    }
    if (instant || prefersReducedMotion() || dist > 960) {
      stopGlide();
      lastProgrammaticAt = performance.now();
      el.scrollTop = el.scrollHeight - el.clientHeight;
      return;
    }
    if (animating) return;
    animating = true;
    const step = () => {
      const targetEl = containerRef.value;
      if (!targetEl || !pinned.value) {
        stopGlide();
        return;
      }
      const remaining = distanceFromBottom(targetEl);
      if (remaining <= 1.2) {
        lastProgrammaticAt = performance.now();
        targetEl.scrollTop = targetEl.scrollHeight - targetEl.clientHeight;
        stopGlide();
        return;
      }
      const delta = Math.max(1.5, Math.min(remaining, remaining * 0.26));
      lastProgrammaticAt = performance.now();
      targetEl.scrollTop += delta;
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  };

  const onWheel = (ev: WheelEvent) => {
    if (ev.deltaY < -2) {
      stopGlide();
      if (boundEl && distanceFromBottom(boundEl) > 4) pinned.value = false;
    }
  };

  const onPointerDown = (ev: PointerEvent) => {
    // Clicking the scrollbar track/thumb targets the scroll container directly
    if (ev.target === boundEl) stopGlide();
  };

  const onTouchStart = () => {
    // Yield control immediately when touch gesture starts
    stopGlide();
  };

  const onScroll = () => {
    const el = boundEl;
    if (!el) return;
    if (animating || performance.now() - lastProgrammaticAt < 48) return;
    const dist = distanceFromBottom(el);
    if (dist <= BOTTOM_ATTACH_PX) {
      pinned.value = true;
      hasUnread.value = false;
    } else if (dist > BOTTOM_DETACH_PX) {
      pinned.value = false;
    }
  };

  const unbind = () => {
    stopGlide();
    if (!boundEl) return;
    boundEl.removeEventListener('wheel', onWheel);
    boundEl.removeEventListener('pointerdown', onPointerDown);
    boundEl.removeEventListener('touchstart', onTouchStart);
    boundEl.removeEventListener('scroll', onScroll);
    boundEl = null;
  };

  const bind = (el: HTMLElement | null) => {
    if (boundEl === el) return;
    unbind();
    if (!el) return;
    boundEl = el;
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
  };

  watch(containerRef, (el) => bind(el), { immediate: true });
  onBeforeUnmount(unbind);

  const notifyContentChanged = (options?: { instant?: boolean }) => {
    if (!pinned.value) {
      hasUnread.value = true;
      return;
    }
    hasUnread.value = false;
    runGlide(Boolean(options?.instant));
  };

  const jumpToBottom = (instant = false) => {
    pinned.value = true;
    hasUnread.value = false;
    runGlide(instant);
  };

  return { pinned, hasUnread, notifyContentChanged, jumpToBottom };
}

/**
 * Lightweight sticky-bottom follow for nested scrollable boxes (active thought list or terminal pre).
 * Only scrolls when the nested box is already near its bottom so manual inspection is never interrupted.
 */
export function followNestedScrollToBottom(el: HTMLElement | null | undefined, options?: { force?: boolean; instant?: boolean }): void {
  if (!el) return;
  if (!el.dataset.ffNestedScrollBound) {
    el.dataset.ffNestedScrollBound = '1';
    el.addEventListener('wheel', (ev) => {
      if (ev.deltaY < -2) {
        const id = Number(el.dataset.ffScrollRaf || 0);
        if (id) cancelAnimationFrame(id);
        delete el.dataset.ffScrollRaf;
        el.dataset.ffUserPaused = '1';
      }
    }, { passive: true });
    el.addEventListener('scroll', () => {
      if (!el.dataset.ffScrollRaf && el.scrollHeight - el.clientHeight - el.scrollTop <= 24) {
        delete el.dataset.ffUserPaused;
      }
    }, { passive: true });
  }
  if (options?.force) delete el.dataset.ffUserPaused;
  if (el.dataset.ffUserPaused === '1') return;
  const remaining = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
  if (remaining <= 1) return;
  if (!options?.force && remaining > 160) return;
  if (options?.instant || prefersReducedMotion() || remaining > 600) {
    el.scrollTop = el.scrollHeight - el.clientHeight;
    return;
  }
  const prevId = Number(el.dataset.ffScrollRaf || 0);
  if (prevId) cancelAnimationFrame(prevId);
  const step = () => {
    if (!el.isConnected || el.dataset.ffUserPaused === '1') {
      delete el.dataset.ffScrollRaf;
      return;
    }
    const rem = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
    if (rem <= 1.2) {
      el.scrollTop = el.scrollHeight - el.clientHeight;
      delete el.dataset.ffScrollRaf;
      return;
    }
    el.scrollTop += Math.max(1.5, Math.min(rem, rem * 0.28));
    el.dataset.ffScrollRaf = String(requestAnimationFrame(step));
  };
  el.dataset.ffScrollRaf = String(requestAnimationFrame(step));
}
