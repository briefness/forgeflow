import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

const BOTTOM_ATTACH_PX = 28;
const BOTTOM_DETACH_PX = 44;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/**
 * Silky 120fps rAF-coalesced sticky-bottom auto-scroll composable.
 * - Direction-aware: never detaches `pinned` just because streaming content grew taller before scroll fired.
 * - Immediately yields to user intent (wheel-up / touch drag / scrollbar drag) without fighting scroll position.
 * - Tracks container & inner content resizes via ResizeObserver so card expansions stay pinned cleanly.
 */
export function useStickyAutoScroll(containerRef: Ref<HTMLElement | null>, contentRef?: Ref<HTMLElement | null>) {
  const pinned = ref(true);
  const hasUnread = ref(false);

  let rafId: number | null = null;
  let animating = false;
  let lastProgrammaticAt = 0;
  let lastScrollTop = 0;
  let pointerDragging = false;
  let touchStartY: number | null = null;
  let boundEl: HTMLElement | null = null;
  let boundContentEl: HTMLElement | null = null;
  let resizeObserver: ResizeObserver | null = null;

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
      lastScrollTop = el.scrollTop;
      stopGlide();
      return;
    }
    if (instant || prefersReducedMotion() || dist > 960) {
      stopGlide();
      lastProgrammaticAt = performance.now();
      el.scrollTop = el.scrollHeight - el.clientHeight;
      lastScrollTop = el.scrollTop;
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
        lastScrollTop = targetEl.scrollTop;
        stopGlide();
        return;
      }
      const delta = Math.max(1.5, Math.min(remaining, remaining * 0.26));
      lastProgrammaticAt = performance.now();
      targetEl.scrollTop += delta;
      lastScrollTop = targetEl.scrollTop;
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  };

  const onWheel = (ev: WheelEvent) => {
    if (ev.deltaY < -2 && boundEl && boundEl.scrollHeight > boundEl.clientHeight + 2) {
      stopGlide();
      if (distanceFromBottom(boundEl) > 4) pinned.value = false;
    }
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (ev.target === boundEl) {
      pointerDragging = true;
      stopGlide();
    }
  };

  const onWindowPointerUp = () => {
    pointerDragging = false;
  };

  const onTouchStart = (ev: TouchEvent) => {
    touchStartY = ev.touches?.[0]?.clientY ?? null;
    stopGlide();
  };

  const onTouchMove = (ev: TouchEvent) => {
    if (touchStartY === null || !boundEl) return;
    const curY = ev.touches?.[0]?.clientY ?? touchStartY;
    if (curY - touchStartY > 6 && distanceFromBottom(boundEl) > 4) {
      pinned.value = false;
    }
  };

  const onScroll = () => {
    const el = boundEl;
    if (!el) return;
    const curTop = el.scrollTop;
    const scrolledUp = curTop < lastScrollTop - 2;
    lastScrollTop = curTop;
    if (animating || performance.now() - lastProgrammaticAt < 80) return;
    const dist = distanceFromBottom(el);
    if (dist <= BOTTOM_ATTACH_PX) {
      pinned.value = true;
      hasUnread.value = false;
    } else if ((scrolledUp || pointerDragging) && dist > BOTTOM_DETACH_PX) {
      pinned.value = false;
    }
  };

  const syncResizeObserver = () => {
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (typeof ResizeObserver === 'undefined') return;
    const el = boundEl;
    const contentEl = boundContentEl;
    if (!el && !contentEl) return;
    resizeObserver = new ResizeObserver(() => {
      if (pinned.value) runGlide(false);
    });
    if (el) resizeObserver.observe(el);
    if (contentEl && contentEl !== el) resizeObserver.observe(contentEl);
  };

  const unbind = () => {
    stopGlide();
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    }
    if (!boundEl) return;
    boundEl.removeEventListener('wheel', onWheel);
    boundEl.removeEventListener('pointerdown', onPointerDown);
    boundEl.removeEventListener('touchstart', onTouchStart);
    boundEl.removeEventListener('touchmove', onTouchMove);
    boundEl.removeEventListener('scroll', onScroll);
    boundEl = null;
    boundContentEl = null;
  };

  const bind = (el: HTMLElement | null) => {
    if (boundEl === el) return;
    unbind();
    if (!el) return;
    boundEl = el;
    boundContentEl = contentRef?.value ?? null;
    lastScrollTop = el.scrollTop;
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
      window.addEventListener('pointercancel', onWindowPointerUp, { passive: true });
    }
    syncResizeObserver();
  };

  watch(containerRef, (el) => bind(el), { immediate: true });
  if (contentRef) {
    watch(contentRef, (el) => {
      boundContentEl = el;
      if (boundEl) syncResizeObserver();
    }, { immediate: true });
  }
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
 * Sticky-bottom follow for nested scrollable boxes (active thought list or terminal pre).
 * Follows large bursts of streaming output unconditionally unless the user intentionally scrolled up.
 */
export function followNestedScrollToBottom(el: HTMLElement | null | undefined, options?: { force?: boolean; instant?: boolean }): void {
  if (!el) return;
  if (!el.dataset.ffNestedScrollBound) {
    el.dataset.ffNestedScrollBound = '1';
    el.dataset.ffLastScrollTop = String(el.scrollTop);
    let nestedTouchStartY: number | null = null;
    el.addEventListener('wheel', (ev) => {
      if (ev.deltaY < -2) {
        const id = Number(el.dataset.ffScrollRaf || 0);
        if (id) cancelAnimationFrame(id);
        delete el.dataset.ffScrollRaf;
        el.dataset.ffUserPaused = '1';
      }
    }, { passive: true });
    el.addEventListener('touchstart', (ev) => {
      nestedTouchStartY = ev.touches?.[0]?.clientY ?? null;
      const id = Number(el.dataset.ffScrollRaf || 0);
      if (id) cancelAnimationFrame(id);
      delete el.dataset.ffScrollRaf;
    }, { passive: true });
    el.addEventListener('touchmove', (ev) => {
      if (nestedTouchStartY === null) return;
      const curY = ev.touches?.[0]?.clientY ?? nestedTouchStartY;
      if (curY - nestedTouchStartY > 6 && el.scrollHeight - el.clientHeight - el.scrollTop > 4) {
        el.dataset.ffUserPaused = '1';
      }
    }, { passive: true });
    el.addEventListener('scroll', () => {
      const prevTop = Number(el.dataset.ffLastScrollTop ?? el.scrollTop);
      const curTop = el.scrollTop;
      const scrolledUp = curTop < prevTop - 2;
      el.dataset.ffLastScrollTop = String(curTop);
      if (!el.dataset.ffScrollRaf) {
        const dist = Math.max(0, el.scrollHeight - el.clientHeight - curTop);
        if (dist <= 24) delete el.dataset.ffUserPaused;
        else if (scrolledUp && dist > 36) el.dataset.ffUserPaused = '1';
      }
    }, { passive: true });
  }
  if (options?.force) delete el.dataset.ffUserPaused;
  if (el.dataset.ffUserPaused === '1') return;
  const remaining = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
  if (remaining <= 1) {
    el.dataset.ffLastScrollTop = String(el.scrollTop);
    return;
  }
  if (options?.instant || prefersReducedMotion() || remaining > 600) {
    const prevId = Number(el.dataset.ffScrollRaf || 0);
    if (prevId) cancelAnimationFrame(prevId);
    delete el.dataset.ffScrollRaf;
    el.scrollTop = el.scrollHeight - el.clientHeight;
    el.dataset.ffLastScrollTop = String(el.scrollTop);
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
      el.dataset.ffLastScrollTop = String(el.scrollTop);
      delete el.dataset.ffScrollRaf;
      return;
    }
    el.scrollTop += Math.max(1.5, Math.min(rem, rem * 0.28));
    el.dataset.ffLastScrollTop = String(el.scrollTop);
    el.dataset.ffScrollRaf = String(requestAnimationFrame(step));
  };
  el.dataset.ffScrollRaf = String(requestAnimationFrame(step));
}
