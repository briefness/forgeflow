import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref, nextTick, effectScope } from 'vue';
import { createForgeFlowServer } from '../src/server/index.js';
import { api } from '../web/src/lib/api.js';
import { followNestedScrollToBottom, useStickyAutoScroll } from '../web/src/composables/useAutoScroll.js';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenEphemeral(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Failed to obtain ephemeral port'));
    });
  });
}

class FakeEventTarget {
  private listeners = new Map<string, Set<(ev: any) => void>>();

  addEventListener(type: string, cb: (ev: any) => void, _opts?: any): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (ev: any) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  dispatch(type: string, ev: any = {}): void {
    for (const cb of this.listeners.get(type) ?? []) cb(ev);
  }
}

class FakeScrollElement extends FakeEventTarget {
  scrollHeight = 1000;
  clientHeight = 400;
  scrollTop = 600;
  isConnected = true;
  dataset: Record<string, string> = {};
}

class MockEventSource extends FakeEventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = MockEventSource.CONNECTING;
  closed = false;

  constructor(public url: string, public init?: { withCredentials?: boolean }) {
    super();
    MockEventSource.instances.push(this);
  }

  close(): void {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }

  emitOpen(): void {
    this.readyState = MockEventSource.OPEN;
    this.dispatch('connected', { data: JSON.stringify({ ok: true }) });
  }

  emitClosedError(): void {
    this.readyState = MockEventSource.CLOSED;
    this.dispatch('error', {});
  }

  emitPipeline(data: unknown): void {
    this.dispatch('pipeline', { data: JSON.stringify(data) });
  }
}

describe('live log SSE stream & auto-scroll resilience', () => {
  const originalEventSource = (globalThis as any).EventSource;
  const originalWindow = (globalThis as any).window;
  const originalRaf = (globalThis as any).requestAnimationFrame;
  const originalCancelRaf = (globalThis as any).cancelAnimationFrame;
  const originalResizeObserver = (globalThis as any).ResizeObserver;
  const originalDocument = (globalThis as any).document;

  afterEach(() => {
    vi.useRealTimers();
    MockEventSource.instances = [];
    if (originalEventSource === undefined) delete (globalThis as any).EventSource;
    else (globalThis as any).EventSource = originalEventSource;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
    if (originalRaf === undefined) delete (globalThis as any).requestAnimationFrame;
    else (globalThis as any).requestAnimationFrame = originalRaf;
    if (originalCancelRaf === undefined) delete (globalThis as any).cancelAnimationFrame;
    else (globalThis as any).cancelAnimationFrame = originalCancelRaf;
    if (originalResizeObserver === undefined) delete (globalThis as any).ResizeObserver;
    else (globalThis as any).ResizeObserver = originalResizeObserver;
    if (originalDocument === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = originalDocument;
  });

  it('sets non-buffering SSE headers, retry hint, and streams live log_chunk events', async () => {
    const tmp = createTempDir('ff-sse-test-');
    const srv = createForgeFlowServer({
      dbPath: path.join(tmp, 'db.sqlite'),
      workspacesRoot: path.join(tmp, 'workspaces'),
    });
    const port = await listenEphemeral(srv.server);
    try {
      const result = await new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
        body: string;
      }>((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/events`, (res) => {
          let buf = '';
          let emitted = false;
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            buf += chunk;
            if (!emitted && buf.includes('event: connected')) {
              emitted = true;
              srv.orchestrator.emit('stream', {
                type: 'log_chunk',
                projectId: 'proj-1',
                runId: 'run-1',
                timestamp: new Date().toISOString(),
                data: {
                  entry: {
                    id: 'log-1',
                    runId: 'run-1',
                    stageId: 'S4_BUILD_HEAL',
                    source: 'system:pipeline',
                    stream: 'stdout',
                    text: 'live chunk ok\n',
                    timestamp: new Date().toISOString(),
                  },
                },
              });
            }
            if (buf.includes('live chunk ok')) {
              req.destroy();
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buf });
            }
          });
          res.on('error', reject);
        });
        req.on('error', reject);
        setTimeout(() => {
          req.destroy();
          reject(new Error('Timed out waiting for SSE frames'));
        }, 4000).unref();
      });

      expect(result.status).toBe(200);
      expect(String(result.headers['content-type'] ?? '')).toContain('text/event-stream');
      expect(String(result.headers['cache-control'] ?? '')).toContain('no-cache');
      expect(String(result.headers['cache-control'] ?? '')).toContain('no-transform');
      expect(result.headers['x-accel-buffering']).toBe('no');
      expect(result.body).toContain('retry: 2000');
      expect(result.body).toContain('event: connected');
      expect(result.body).toContain('event: pipeline');
      expect(result.body).toContain('live chunk ok');
    } finally {
      await srv.gracefulShutdown('TEST');
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('api.subscribeEvents auto-reconnects after EventSource enters CLOSED and stops after unsubscribe', () => {
    vi.useFakeTimers();
    (globalThis as any).EventSource = MockEventSource;
    const fakeDoc = Object.assign(new FakeEventTarget(), { visibilityState: 'visible' });
    (globalThis as any).document = fakeDoc;

    const connChanges: Array<[boolean, boolean]> = [];
    const events: any[] = [];
    const unsubscribe = api.subscribeEvents(
      (ev) => events.push(ev),
      (connected, reconnected) => connChanges.push([connected, reconnected]),
    );

    expect(MockEventSource.instances).toHaveLength(1);
    const first = MockEventSource.instances[0]!;
    first.emitOpen();
    expect(connChanges).toEqual([[true, false]]);

    // Simulate proxy 502 / server restart closing EventSource permanently
    first.emitClosedError();
    expect(connChanges).toEqual([[true, false], [false, false]]);

    vi.advanceTimersByTime(1500);
    expect(MockEventSource.instances).toHaveLength(2);
    const second = MockEventSource.instances[1]!;
    second.emitOpen();
    expect(connChanges).toEqual([[true, false], [false, false], [true, true]]);

    second.emitPipeline({ type: 'log_chunk', projectId: 'p', runId: 'r', timestamp: '', data: { ok: 1 } });
    expect(events).toHaveLength(1);

    // Unsubscribe must stop future reconnect timers
    unsubscribe();
    second.emitClosedError();
    vi.advanceTimersByTime(15_000);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it('useStickyAutoScroll stays pinned on height growth + delayed scroll, detaches only on user scroll up, and re-attaches at bottom', async () => {
    const fakeWin = Object.assign(new FakeEventTarget(), {
      matchMedia: () => ({ matches: true }),
    });
    (globalThis as any).window = fakeWin;
    (globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as unknown as number;
    (globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);

    let roCallback: (() => void) | undefined;
    class FakeResizeObserver {
      constructor(cb: () => void) { roCallback = cb; }
      observe() {}
      disconnect() {}
    }
    (globalThis as any).ResizeObserver = FakeResizeObserver;

    const el = new FakeScrollElement();
    const contentEl = new FakeScrollElement();
    const containerRef = ref<HTMLElement | null>(null);
    const contentRef = ref<HTMLElement | null>(null);

    const scope = effectScope();
    const auto = scope.run(() => useStickyAutoScroll(containerRef, contentRef))!;
    containerRef.value = el as unknown as HTMLElement;
    contentRef.value = contentEl as unknown as HTMLElement;
    await nextTick();

    // Initially at bottom (1000 - 400 = 600)
    expect(auto.pinned.value).toBe(true);

    // Simulate content growing suddenly by +300px and a delayed scroll event (>80ms later) without user scrolling up
    el.scrollHeight = 1300;
    await new Promise((r) => setTimeout(r, 100));
    el.dispatch('scroll');
    expect(auto.pinned.value).toBe(true);

    // ResizeObserver callback should automatically glide to the new bottom (1300 - 400 = 900)
    (roCallback as (() => void) | undefined)?.();
    expect(el.scrollTop).toBe(900);

    // Upward wheel detaches pinned
    el.scrollTop = 800;
    el.dispatch('wheel', { deltaY: -40 });
    expect(auto.pinned.value).toBe(false);

    // Scrolling back down within BOTTOM_ATTACH_PX (28px) after programmatic cooldown re-attaches pinned
    await new Promise((r) => setTimeout(r, 90));
    el.scrollTop = 885;
    el.dispatch('scroll');
    expect(auto.pinned.value).toBe(true);

    // Upward scrollTop movement (>44px from bottom) also detaches pinned
    el.scrollTop = 700;
    el.dispatch('scroll');
    expect(auto.pinned.value).toBe(false);

    scope.stop();
  });

  it('followNestedScrollToBottom follows >160px bursts unless user explicitly scrolled up', () => {
    const fakeWin = Object.assign(new FakeEventTarget(), {
      matchMedia: () => ({ matches: true }),
    });
    (globalThis as any).window = fakeWin;
    (globalThis as any).requestAnimationFrame = (cb: () => void) => { cb(); return 1; };
    (globalThis as any).cancelAnimationFrame = () => {};

    const el = new FakeScrollElement();
    el.clientHeight = 200;
    el.scrollHeight = 600;
    el.scrollTop = 400;

    // Sudden +400px burst (> old 160px limit) must still auto-scroll to bottom (800)
    el.scrollHeight = 1000;
    followNestedScrollToBottom(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(800);

    // User scrolls up via wheel -> paused
    el.scrollTop = 500;
    el.dispatch('wheel', { deltaY: -30 });
    el.scrollHeight = 1200;
    followNestedScrollToBottom(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(500);
    expect(el.dataset.ffUserPaused).toBe('1');

    // Calling with force overrides pause
    followNestedScrollToBottom(el as unknown as HTMLElement, { force: true, instant: true });
    expect(el.scrollTop).toBe(1000);
    expect(el.dataset.ffUserPaused).toBeUndefined();
  });
});
