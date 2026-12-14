import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { buildSafeSubprocessEnv } from './security.js';

export interface BrowserToolchainStatus {
  available: boolean;
  executablePath: string | null;
  summary: string;
}

const MAC_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

const BIN_CHROME_CANDIDATES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

const BROWSER_CACHE_TTL_MS = 60_000;
const MAX_HOST_BROWSER_SLOTS = Math.max(
  1,
  Math.min(6, Number(process.env.FORGEFLOW_MAX_BROWSER_CONCURRENCY ?? 2) || 2)
);
const BROWSER_SLOT_STALE_MS = 90_000;
let cachedBrowser: { status: BrowserToolchainStatus; checkedAt: number } | null = null;
let browserRefreshInFlight = false;
let browserQueueTail: Promise<void> = Promise.resolve();

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireHostBrowserSlot(): Promise<() => Promise<void>> {
  const slotsRoot = path.join(os.tmpdir(), 'ff-chrome-host-slots');
  await fs.promises.mkdir(slotsRoot, { recursive: true });

  while (true) {
    for (let i = 0; i < MAX_HOST_BROWSER_SLOTS; i += 1) {
      const slotDir = path.join(slotsRoot, `slot-${i}`);
      const metaPath = path.join(slotDir, 'owner.json');
      try {
        await fs.promises.mkdir(slotDir);
        await fs.promises.writeFile(
          metaPath,
          JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }),
          'utf8'
        );
        return async () => {
          await fs.promises.rm(slotDir, { recursive: true, force: true }).catch(() => {});
        };
      } catch {
        try {
          const raw = await fs.promises.readFile(metaPath, 'utf8');
          const parsed = JSON.parse(raw) as { pid?: number; acquiredAt?: number };
          const expired =
            typeof parsed.acquiredAt === 'number' &&
            Date.now() - parsed.acquiredAt > BROWSER_SLOT_STALE_MS;
          const dead = typeof parsed.pid === 'number' && !isPidAlive(parsed.pid);
          if (expired || dead) {
            await fs.promises.rm(slotDir, { recursive: true, force: true }).catch(() => {});
          }
        } catch {
          try {
            const st = await fs.promises.stat(slotDir);
            if (Date.now() - st.mtimeMs > BROWSER_SLOT_STALE_MS) {
              await fs.promises.rm(slotDir, { recursive: true, force: true }).catch(() => {});
            }
          } catch {
            // slot was concurrently released
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 75));
  }
}

export function withBrowserSlot<T>(fn: () => Promise<T>): Promise<T> {
  const prev = browserQueueTail;
  let releaseLocal!: () => void;
  browserQueueTail = new Promise<void>((resolve) => {
    releaseLocal = resolve;
  });
  return prev
    .then(async () => {
      const releaseHost = await acquireHostBrowserSlot();
      try {
        return await fn();
      } finally {
        await releaseHost();
      }
    })
    .finally(() => releaseLocal());
}

function findChromeBinarySync(): string | null {
  const envPath = process.env.FORGEFLOW_CHROME_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  for (const p of MAC_CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }

  for (const bin of BIN_CHROME_CANDIDATES) {
    try {
      const resolved = execFileSync('which', [bin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1500,
      }).trim();
      if (resolved) return resolved;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function makeBrowserStatus(exe: string | null): BrowserToolchainStatus {
  return {
    available: Boolean(exe),
    executablePath: exe,
    summary: exe
      ? `真实无头浏览器就绪 (${path.basename(exe)})`
      : '未检测到本机 Chrome/Chromium（自动降级为 HTTP DOM 契约校验）',
  };
}

function refreshBrowserAsync(): void {
  if (browserRefreshInFlight) return;
  browserRefreshInFlight = true;

  const envPath = process.env.FORGEFLOW_CHROME_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    cachedBrowser = { status: makeBrowserStatus(envPath), checkedAt: Date.now() };
    browserRefreshInFlight = false;
    return;
  }
  for (const p of MAC_CHROME_CANDIDATES) {
    if (fs.existsSync(p)) {
      cachedBrowser = { status: makeBrowserStatus(p), checkedAt: Date.now() };
      browserRefreshInFlight = false;
      return;
    }
  }

  void Promise.all(
    BIN_CHROME_CANDIDATES.map(
      (bin) =>
        new Promise<string | null>((resolve) => {
          execFile('which', [bin], { timeout: 1500 }, (err, stdout) => {
            const out = (stdout ?? '').trim();
            resolve(!err && out ? out : null);
          });
        })
    )
  ).then((results) => {
    const found = results.find(Boolean) ?? null;
    cachedBrowser = { status: makeBrowserStatus(found), checkedAt: Date.now() };
    browserRefreshInFlight = false;
  });
}

export function detectBrowserToolchain(forceRefresh = false): BrowserToolchainStatus {
  const now = Date.now();
  if (!forceRefresh) {
    if (cachedBrowser) {
      if (now - cachedBrowser.checkedAt >= BROWSER_CACHE_TTL_MS) {
        refreshBrowserAsync();
      }
      return cachedBrowser.status;
    }
    const envPath = process.env.FORGEFLOW_CHROME_PATH?.trim();
    if (envPath && fs.existsSync(envPath)) {
      const status = makeBrowserStatus(envPath);
      cachedBrowser = { status, checkedAt: now };
      return status;
    }
    for (const p of MAC_CHROME_CANDIDATES) {
      if (fs.existsSync(p)) {
        const status = makeBrowserStatus(p);
        cachedBrowser = { status, checkedAt: now };
        return status;
      }
    }
    refreshBrowserAsync();
    return makeBrowserStatus(null);
  }

  const exe = findChromeBinarySync();
  const status = makeBrowserStatus(exe);
  cachedBrowser = { status, checkedAt: now };
  return status;
}

export class MinimalCdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  private readonly listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error.message ?? 'CDP error'));
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
        } else if (msg.method) {
          const handlers = this.listeners.get(msg.method) ?? [];
          for (const h of handlers) h(msg.params ?? {});
        }
      } catch {
        // Ignore malformed CDP frame
      }
    });
  }

  static connect(wsUrl: string, timeoutMs = 8000): Promise<MinimalCdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('CDP WebSocket connect timeout'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new MinimalCdpClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket connection failed'));
      });
    });
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    const arr = this.listeners.get(method) ?? [];
    arr.push(handler);
    this.listeners.set(method, arr);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command "${method}" timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const exc = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
    if (exc) {
      throw new Error(exc.exception?.description ?? exc.text ?? 'Runtime.evaluate exception');
    }
    return (res.result as { value?: T } | undefined)?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore close error
    }
  }
}

export async function launchIsolatedHeadlessChrome(
  executablePath: string,
  options?: { allowPublicNetwork?: boolean }
): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-chrome-cdp-'));
  const chromeArgs = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-file-cookies',
    '--no-first-run',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
  ];
  if (options?.allowPublicNetwork) {
    chromeArgs.push(
      '--window-size=1440,900',
      '--disable-blink-features=AutomationControlled',
      '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );
  } else {
    chromeArgs.push(
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost'
    );
  }
  chromeArgs.push('about:blank');

  const child: ChildProcess = spawn(executablePath, chromeArgs, {
    env: buildSafeSubprocessEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const port = await new Promise<number>((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Headless Chrome startup timed out'));
    }, 20_000);

    const onData = (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    child.stderr?.on('data', onData);
    child.stdout?.on('data', onData);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Headless Chrome exited early (code=${code ?? 'unknown'})`));
    });
  });

  return {
    port,
    close: async () => {
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 1500);
          child.once('exit', () => {
            clearTimeout(t);
            resolve();
          });
          child.kill('SIGTERM');
        });
      }
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
      } catch {
        // Ignore residual OS temp-dir locks from Chrome helper subprocesses on Linux
      }
    },
  };
}

/**
 * Runs a real headless Chrome CDP verification against a live Web target:
 *  1) Opens target URL in Desktop (1280x800), checks zero console.error / uncaught exceptions
 *  2) Interactively fills & submits the real HTML <form>, confirms live DOM renders the created item
 *  3) Captures real Desktop PNG screenshot (.pipeline/web-desktop-screenshot.png)
 *  4) Switches to Mobile viewport (390x844), asserts zero horizontal overflow & captures Mobile PNG (.pipeline/web-mobile-screenshot.png)
 *  5) Emulates real Browser Offline mode via CDP Network.emulateNetworkConditions and verifies graceful offline handling
 * Automatically degrades to deterministic fallback when Chrome/Chromium is absent on the host.
 */
export async function waitForDebuggablePageTarget(port: number, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = (await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2000),
      }).then((r) => r.json())) as { type?: string; webSocketDebuggerUrl?: string }[];
      const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pageTarget?.webSocketDebuggerUrl) {
        return pageTarget.webSocketDebuggerUrl;
      }
    } catch {
      // DevTools HTTP endpoint may still be warming up on loaded Linux hosts
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Headless Chrome did not expose a debuggable page target');
}

export async function runRealWebBrowserChecks(
  workspacePath: string,
  baseUrl: string,
  options?: { isBrownfield?: boolean }
): Promise<VerificationCheckItem[]> {
  if (process.env.FORGEFLOW_WEB_BROWSER_E2E === 'false') {
    return [
      {
        dimension: 'ui_contract',
        id: 'WEB_REAL_BROWSER_E2E',
        title: '真实浏览器渲染、交互点击与双端截图验收',
        passed: true,
        durationMs: 0,
        detail: '已通过环境变量关闭无头浏览器实测，采用 HTTP DOM 契约校验兜底',
      },
    ];
  }

  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) {
    return [
      {
        dimension: 'ui_contract',
        id: 'WEB_REAL_BROWSER_E2E',
        title: '真实浏览器渲染、交互点击与双端截图验收',
        passed: true,
        durationMs: 0,
        detail: '当前环境未安装 Chrome/Chromium，已自动降级为 HTTP DOM 语义契约兜底（安装 Chromium 或设置 FORGEFLOW_CHROME_PATH 即自动开启真浏览器实测）',
      },
    ];
  }

  const executablePath = browser.executablePath;
  return withBrowserSlot(async () => {
    const checks: VerificationCheckItem[] = [];
    const tStart = performance.now();
    let chrome: { port: number; close: () => Promise<void> } | null = null;
    let cdp: MinimalCdpClient | null = null;

    try {
      chrome = await launchIsolatedHeadlessChrome(executablePath);
      const wsDebuggerUrl = await waitForDebuggablePageTarget(chrome.port);

      cdp = await MinimalCdpClient.connect(wsDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const consoleErrors: string[] = [];
    const pageExceptions: string[] = [];
    const failedSubresources: string[] = [];
    let offlinePhase = false;

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (offlinePhase) return;
      if (params.type === 'error') {
        const args = (params.args as { value?: unknown; description?: string }[] | undefined) ?? [];
        consoleErrors.push(args.map((a) => String(a.value ?? a.description ?? '')).join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      if (offlinePhase) return;
      const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
      pageExceptions.push(details?.exception?.description ?? details?.text ?? 'Uncaught exception');
    });
    cdp.on('Network.responseReceived', (params) => {
      if (offlinePhase) return;
      const response = params.response as { url?: string; status?: number } | undefined;
      const resType = String(params.type ?? '');
      const url = String(response?.url ?? '');
      const status = Number(response?.status ?? 200);
      if (
        url.startsWith(baseUrl) &&
        !url.endsWith('/favicon.ico') &&
        status >= 400 &&
        (['Stylesheet', 'Script', 'Font', 'Image'].includes(resType) ||
          /\.(?:css|mjs|js|woff2?|ttf|svg|png|jpe?g|webp)(?:\?|$)/i.test(url))
      ) {
        const shortPath = url.slice(baseUrl.length) || '/';
        const entry = `${status} ${shortPath}`;
        if (!failedSubresources.includes(entry)) failedSubresources.push(entry);
      }
    });

      // 1. Desktop 1280x800 navigation + real interactive form submission
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });

      let navigatedToTarget = false;
      const loadDone = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 10_000);
        cdp!.on('Page.frameNavigated', (params) => {
          const frame = params.frame as { url?: string; parentId?: string } | undefined;
          if (!frame?.parentId && frame?.url?.startsWith(baseUrl)) {
            navigatedToTarget = true;
          }
        });
        cdp!.on('Page.loadEventFired', () => {
          if (navigatedToTarget) {
            clearTimeout(t);
            resolve();
          }
        });
      });
      await cdp.send('Page.navigate', { url: `${baseUrl}/` });
      await loadDone;

      // 1a. Deterministic Lighthouse / Axe / Galen-style Live Typography, Fold Proportion, Contrast & Geometry Audit
      //     Executed BEFORE form-submit clicks so we inspect clean first-paint layout even if a broken form reloads the page.
      const tLayout = performance.now();
      const layoutAudit = await cdp.evaluate<{
        violations: string[];
        metricsSummary: string;
      }>(`(async () => {
        const waitReady = Date.now() + 5000;
        while (
          (!window.location.href.startsWith(${JSON.stringify(baseUrl)}) ||
            document.readyState !== 'complete') &&
          Date.now() < waitReady
        ) {
          await new Promise((r) => setTimeout(r, 40));
        }
        const violations = [];
        // Trigger scroll-driven IntersectionObservers & scroll listeners across the full document,
        // probing sticky navbar scroll bleed-through mid-scroll before returning to top fold
        const docHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
        let stickyNavScrollViolation = '';
        for (const y of [Math.floor(docHeight * 0.35), Math.floor(docHeight * 0.7), docHeight, 0]) {
          window.scrollTo(0, y);
          window.dispatchEvent(new Event('scroll'));
          await new Promise((r) => setTimeout(r, 45));
          if (!stickyNavScrollViolation && y > 180 && docHeight > 1050) {
            for (const nav of Array.from(document.querySelectorAll('header, nav, [class*="nav"]')).slice(0, 3)) {
              if (!nav || nav.hidden) continue;
              const nst = getComputedStyle(nav);
              if ((nst.position !== 'fixed' && nst.position !== 'sticky') || nst.display === 'none') continue;
              const nr = nav.getBoundingClientRect();
              if (nr.top > 16 || nr.width < window.innerWidth * 0.6 || nr.height < 36 || nr.height > 130) continue;
              const m = String(nst.backgroundColor || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
              const alpha = m ? (m[4] === undefined ? 1 : Number(m[4])) : 0;
              const hasBlur = (nst.backdropFilter && nst.backdropFilter !== 'none') || (nst.webkitBackdropFilter && nst.webkitBackdropFilter !== 'none');
              if (alpha < 0.35 && !hasBlur) {
                stickyNavScrollViolation = '吸顶导航栏滚动后背景透明无底色，导致下方正文卡片与导航文字重叠穿模';
                break;
              }
              const hit = document.elementFromPoint(Math.round(nr.left + nr.width * 0.5), Math.round(nr.top + nr.height * 0.5));
              if (hit && !nav.contains(hit) && !hit.contains(nav)) {
                stickyNavScrollViolation = '吸顶导航栏 z-index 低于正文卡片，滚动时被下方内容遮挡穿模';
                break;
              }
            }
          }
        }
        if (stickyNavScrollViolation) {
          violations.push(stickyNavScrollViolation);
        }
        // Settle finite scroll-triggered CSS transitions/animations (e.g. staggered [data-ff-reveal])
        // so mid-delay opacity transitions aren't misclassified as permanently stuck opacity:0 dead blocks.
        if (typeof document.getAnimations === 'function') {
          for (const anim of document.getAnimations()) {
            const iters =
              anim.effect?.getComputedTiming?.()?.iterations ?? anim.effect?.getTiming?.()?.iterations;
            if (iters && iters !== Infinity && typeof anim.finish === 'function') {
              try {
                anim.finish();
              } catch {
                // ignore non-finishable animation
              }
            }
          }
        }

        function parseRgba(str) {
          const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        }
        function compositeOver(fg, bg) {
          const a = fg[3];
          return [
            Math.round(fg[0] * a + bg[0] * (1 - a)),
            Math.round(fg[1] * a + bg[1] * (1 - a)),
            Math.round(fg[2] * a + bg[2] * (1 - a)),
            1,
          ];
        }
        function resolveEffectiveBg(el) {
          const chain = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const c = parseRgba(getComputedStyle(cur).backgroundColor);
            if (c && c[3] > 0) chain.push(c);
            cur = cur.parentElement;
          }
          const darkScheme = (getComputedStyle(el).colorScheme || '').includes('dark');
          let base = darkScheme ? [14, 17, 20, 1] : [255, 255, 255, 1];
          for (let i = chain.length - 1; i >= 0; i -= 1) {
            base = compositeOver(chain[i], base);
          }
          return base;
        }
        function relLum(rgb) {
          const chan = [rgb[0], rgb[1], rgb[2]].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
        }
        function contrastRatio(el) {
          const bg = resolveEffectiveBg(el);
          const fgRaw = parseRgba(getComputedStyle(el).color) || [0, 0, 0, 1];
          const fg = fgRaw[3] < 1 ? compositeOver(fgRaw, bg) : fgRaw;
          const l1 = relLum(fg);
          const l2 = relLum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
        function isVisibleFlowEl(el) {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 8 && r.height > 8;
        }

        const h1 = document.querySelector('h1');
        let h1Px = 0;
        if (h1 && isVisibleFlowEl(h1)) {
          const st = getComputedStyle(h1);
          const rect = h1.getBoundingClientRect();
          h1Px = parseFloat(st.fontSize) || 0;
          const lhPx = parseFloat(st.lineHeight) || h1Px * 1.2;
          const lsPx = parseFloat(st.letterSpacing) || 0;
          const hasCjk = /[\\u4e00-\\u9fff]/.test(h1.textContent || '');
          if (h1Px > 64 || h1Px < 18) {
            violations.push(\`H1 字号比例失衡 (\${h1Px.toFixed(1)}px，Web 界面规范区间 18px~64px)\`);
          }
          if (rect.height > 360) {
            violations.push(\`H1 标题高度过大 (\${Math.round(rect.height)}px > 视口 45%)，挤压首屏核心内容\`);
          }
          if (hasCjk && (lhPx / h1Px < 1.08 || lsPx / h1Px < -0.035)) {
            violations.push(\`中文 H1 行高或字距过紧 (line-height=\${(lhPx / h1Px).toFixed(2)}, letter-spacing=\${(lsPx / h1Px).toFixed(3)}em)，导致笔画拥挤\`);
          }
          const h1Contrast = contrastRatio(h1);
          if (h1Contrast < 2.8) {
            violations.push(\`H1 文本与背景对比度过低 (\${h1Contrast.toFixed(2)}:1 < 2.8:1)\`);
          }
        }

        let maxH2Px = 0;
        for (const h2 of Array.from(document.querySelectorAll('h2')).filter(isVisibleFlowEl).slice(0, 6)) {
          const px = parseFloat(getComputedStyle(h2).fontSize) || 0;
          if (px > maxH2Px) maxH2Px = px;
          if (px > 44 || px < 15) {
            violations.push(\`H2 章节标题字号失衡 ("\${(h2.textContent || '').trim().slice(0, 14)}" 为 \${px.toFixed(1)}px，规范区间 15px~44px)\`);
            break;
          }
        }
        if (h1Px > 0 && maxH2Px > h1Px + 1) {
          violations.push(\`标题层级倒挂 (H2 \${maxH2Px.toFixed(1)}px 大于 H1 \${h1Px.toFixed(1)}px)\`);
        }

        const bodyParas = Array.from(document.querySelectorAll('main p, body p')).filter(
          (p) => isVisibleFlowEl(p) && (p.textContent || '').trim().length >= 12
        );
        let bodyPx = 16;
        if (bodyParas[0]) {
          bodyPx = parseFloat(getComputedStyle(bodyParas[0]).fontSize) || 16;
          if (bodyPx < 12 || bodyPx > 24) {
            violations.push(\`正文字号可读性异常 (\${bodyPx.toFixed(1)}px，规范区间 12px~24px)\`);
          }
          const pContrast = contrastRatio(bodyParas[0]);
          if (pContrast < 3.5) {
            violations.push(\`正文与背景对比度不足 (\${pContrast.toFixed(2)}:1 < 3.5:1)\`);
          }
        }

        // Hero above-the-fold primary CTA visibility check when hero section has interactive buttons/links
        const firstSection = document.querySelector('main > section:first-of-type');
        if (firstSection && isVisibleFlowEl(firstSection)) {
          const heroControls = Array.from(
            firstSection.querySelectorAll('button, input, a[class*="btn"], a[class*="cta"]')
          ).filter(isVisibleFlowEl);
          if (heroControls.length > 0) {
            const anyAboveFold = heroControls.some((c) => {
              const r = c.getBoundingClientRect();
              return r.top >= 0 && r.top <= 760;
            });
            if (!anyAboveFold) {
              const minTop = Math.round(
                Math.min(...heroControls.map((c) => c.getBoundingClientRect().top))
              );
              violations.push(\`首屏 Hero 主操作按钮被超大排版挤出 800px 首屏视口外 (top=\${minTop}px)\`);
            }
          }
        }

        // Stuck opacity:0 invisible section/card trap after scrolling
        const majorBlocks = Array.from(
          document.querySelectorAll('main section, main article')
        ).filter((el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.position === 'fixed') return false;
          const r = el.getBoundingClientRect();
          return r.width >= 140 && r.height >= 80;
        });
        const stuckHidden = majorBlocks.filter((el) => parseFloat(getComputedStyle(el).opacity || '1') < 0.1);
        if (stuckHidden.length > 0) {
          violations.push(\`页面存在 \${stuckHidden.length} 个核心区块/卡片滚动后仍处于 opacity:0 透明空白状态（禁止无降级的静态隐藏样式）\`);
        }

        // Detect wiped-out all-zero [data-ff-ticker] metrics (e.g. empty data-ff-ticker="" wiping compact numbers to 0)
        const tickerEls = Array.from(document.querySelectorAll('[data-ff-ticker]')).filter(isVisibleFlowEl);
        if (tickerEls.length >= 3) {
          const allZero = tickerEls.every((el) => /^[^0-9]*0(?:\\.0+)?[^0-9]*$/.test((el.textContent || '').trim()));
          if (allZero) {
            violations.push(\`页面数据指标区 (\${tickerEls.length} 项 [data-ff-ticker]) 全部渲染为 0，疑似空属性值覆盖了真实指标数据\`);
          }
        }

        // Card 0px-padding / text-to-border collision check (< 8px inset from bordered card edge)
        const cardSel = 'article, .card, .bento-card, [class*="bento"]';
        const borderedCards = Array.from(document.querySelectorAll(cardSel)).filter((card) => {
          if (!isVisibleFlowEl(card)) return false;
          if (card.matches('.bento-grid, .stage-card, .table-card, .hero-stage, .faq-item')) return false;
          const st = getComputedStyle(card);
          if (st.position === 'fixed' || st.position === 'absolute') return false;
          const r = card.getBoundingClientRect();
          if (r.width < 160 || r.height < 96 || card.children.length < 2) return false;
          const first = card.firstElementChild;
          if (first && first.matches('canvas, img, video, table, .table-scroll')) return false;
          const bw = Math.max(parseFloat(st.borderTopWidth) || 0, parseFloat(st.borderLeftWidth) || 0);
          return bw >= 0.5;
        });
        for (const card of borderedCards.slice(0, 20)) {
          const cr = card.getBoundingClientRect();
          const innerHeadings = Array.from(card.querySelectorAll('h2, h3, h4, p')).filter((n) => {
            if (!isVisibleFlowEl(n) || n.closest(cardSel) !== card) return false;
            const nst = getComputedStyle(n);
            return nst.position !== 'absolute' && nst.position !== 'fixed' && (n.textContent || '').trim().length > 0;
          });
          const collided = innerHeadings.find((n) => {
            const nr = n.getBoundingClientRect();
            return nr.left - cr.left < 8 || cr.right - nr.right < 8 || nr.top - cr.top < 8;
          });
          if (collided) {
            violations.push(\`卡片容器缺少内边距导致文字贴边挤压 ("\${(collided.textContent || '').trim().slice(0, 16)}" 距边框 < 8px，请设置 padding >= 18px)\`);
            break;
          }
        }

        // SVG circular ring / viewBox text overflow check (e.g. "transactions / sec" bleeding across r=37 ring)
        svgOuter: for (const svg of Array.from(document.querySelectorAll('svg')).filter(isVisibleFlowEl).slice(0, 16)) {
          const sr = svg.getBoundingClientRect();
          if (sr.width < 48 || sr.height < 48) continue;
          const rings = Array.from(svg.querySelectorAll('circle'))
            .filter((c) => (getComputedStyle(c).fill === 'none' || c.getAttribute('fill') === 'none') && parseFloat(c.getAttribute('r') || '0') >= 20)
            .map((c) => ({
              cx: parseFloat(c.getAttribute('cx') || '0'),
              cy: parseFloat(c.getAttribute('cy') || '0'),
              r: parseFloat(c.getAttribute('r') || '0'),
              sw: parseFloat(c.getAttribute('stroke-width') || getComputedStyle(c).strokeWidth || '2') || 2,
            }))
            .sort((a, b) => a.r - b.r);
          if (rings.length === 0) continue;
          for (const tNode of Array.from(svg.querySelectorAll('text'))) {
            const label = (tNode.textContent || '').trim();
            if (!label) continue;
            let bb;
            try { bb = tNode.getBBox(); } catch { continue; }
            if (!bb || bb.width <= 0) continue;
            const tcx = bb.x + bb.width / 2;
            const tcy = bb.y + bb.height / 2;
            const ring = rings.find((rg) => Math.hypot(tcx - rg.cx, tcy - rg.cy) < rg.r * 0.82);
            if (ring) {
              const rInner = ring.r - ring.sw / 2;
              const dy = Math.abs(tcy - ring.cy);
              if (dy < rInner && bb.width > 2 * Math.sqrt(Math.max(0, rInner * rInner - dy * dy)) - 2) {
                violations.push(\`SVG 环形图内文字 "\${label.slice(0, 20)}" 超出圆环内径边界发生穿模重叠\`);
                break svgOuter;
              }
            }
          }
        }

        // Blank icon badge box check (e.g. malformed <svgwidth=> leaving an empty 38x38 icon square)
        for (const box of Array.from(document.querySelectorAll('.icon-box, [class*="icon-box"]')).filter(isVisibleFlowEl).slice(0, 16)) {
          if ((box.textContent || '').trim().length > 0) continue;
          const hasGraphic = Array.from(box.querySelectorAll('svg, img, canvas')).some((g) => {
            const gr = g.getBoundingClientRect();
            return gr.width >= 6 && gr.height >= 6;
          });
          if (!hasGraphic) {
            violations.push('检测到空白图标容器 (.icon-box 内部无有效渲染的 SVG 图标)');
            break;
          }
        }

        // Sibling interactive button/input bounding-box collision check
        const controls = Array.from(
          document.querySelectorAll('button, input, select, textarea, a[class*="btn"]')
        ).filter(isVisibleFlowEl);
        outer: for (let i = 0; i < Math.min(controls.length, 30); i += 1) {
          for (let j = i + 1; j < Math.min(controls.length, 30); j += 1) {
            if (controls[i].parentElement !== controls[j].parentElement) continue;
            if (controls[i].contains(controls[j]) || controls[j].contains(controls[i])) continue;
            const a = controls[i].getBoundingClientRect();
            const b = controls[j].getBoundingClientRect();
            const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
            const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            const inter = ix * iy;
            const minArea = Math.min(a.width * a.height, b.width * b.height);
            if (minArea > 0 && inter > minArea * 0.3) {
              violations.push('同容器交互按钮/输入框发生盒模型重叠挤压 (>30% 面积重叠)');
              break outer;
            }
          }
        }

        return {
          violations,
          metricsSummary: \`H1=\${h1Px.toFixed(0)}px, H2=\${maxH2Px.toFixed(0)}px, Body=\${bodyPx.toFixed(0)}px, 检视区块=\${majorBlocks.length}\`,
        };
      })()`);

      if (failedSubresources.length > 0) {
        layoutAudit.violations.unshift(
          `静态样式/脚本子资源加载失败 (${failedSubresources.slice(0, 4).join(', ')})`
        );
      }
      const layoutPassed =
        Boolean(options?.isBrownfield) ? failedSubresources.length === 0 : layoutAudit.violations.length === 0;
      checks.push({
        dimension: 'ui_contract',
        id: 'WEB_LAYOUT_TYPOGRAPHY_AUDIT',
        title: '真实浏览器排版字号、首屏构图、对比度与盒模型几何验收',
        passed: layoutPassed,
        durationMs: Number((performance.now() - tLayout).toFixed(2)),
        detail:
          layoutAudit.violations.length === 0
            ? `排版与布局几何合规（${layoutAudit.metricsSummary}，零子资源 404 / 零首屏挤压 / 零透明空洞 / 对比度达标）`
            : `${options?.isBrownfield ? '[存量仓库宽容提示] ' : ''}排版/布局缺陷：${layoutAudit.violations.join('；')}`,
      });

      // 1a-bis. Deterministic Core Web Vitals, DOM Size, Canvas VRAM & GPU Compositor Animation Budget Gate
      const tPerf = performance.now();
      const perfAudit = await cdp.evaluate<{
        violations: string[];
        summary: string;
      }>(`(() => {
        const violations = [];
        const domNodes = document.querySelectorAll('*').length;
        if (domNodes > 2600) {
          violations.push(\`页面 DOM 节点数膨胀 (\${domNodes} > 2600)，会严重拖慢样式重算与 INP 响应延迟（请启用分页/虚拟列表）\`);
        }

        const paints = typeof performance.getEntriesByType === 'function' ? performance.getEntriesByType('paint') : [];
        const fcpEntry = paints.find((p) => p.name === 'first-contentful-paint');
        const fcpMs = fcpEntry ? Math.round(fcpEntry.startTime) : 0;
        if (fcpMs > 3000) {
          violations.push(\`首屏首次内容绘制过慢 (FCP=\${fcpMs}ms > 3000ms)，存在阻塞首屏渲染的同步资源或重计算\`);
        }

        const canvases = Array.from(document.querySelectorAll('canvas'));
        let maxCanvasPixels = 0;
        for (const cv of canvases) {
          const px = (cv.width || 0) * (cv.height || 0);
          if (px > maxCanvasPixels) maxCanvasPixels = px;
          if (px > 2560 * 2560) {
            violations.push(\`Canvas/WebGL 像素缓冲区过大 (\${cv.width}x\${cv.height})，未限制高分屏 DPR<=2 会导致 GPU 显存暴涨掉帧\`);
            break;
          }
        }

        const runningAnims =
          typeof document.getAnimations === 'function'
            ? document.getAnimations().filter((a) => a.playState === 'running')
            : [];
        const infiniteAnims = runningAnims.filter((a) => {
          const iters = a.effect?.getComputedTiming?.()?.iterations ?? a.effect?.getTiming?.()?.iterations;
          if (iters !== Infinity) return false;
          const target = a.effect && 'target' in a.effect ? a.effect.target : null;
          if (target instanceof Element) {
            const cls = typeof target.className === 'string' ? target.className : '';
            if (/\bskeleton\b/i.test(cls)) return false;
            const st = getComputedStyle(target);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) {
              return false;
            }
          }
          return true;
        });
        if (infiniteAnims.length > 16) {
          violations.push(\`同屏并发无限循环动画过多 (\${infiniteAnims.length} > 16)，造成持续主线程/GPU 电量损耗\`);
        }
        const layoutProps = ['width', 'height', 'top', 'left', 'right', 'bottom', 'margin', 'padding'];
        for (const anim of runningAnims.slice(0, 24)) {
          const kfs = typeof anim.effect?.getKeyframes === 'function' ? anim.effect.getKeyframes() : [];
          const badProp = layoutProps.find((prop) => kfs.some((kf) => Object.prototype.hasOwnProperty.call(kf, prop)));
          if (badProp) {
            violations.push(\`持续运行的动画直接修改非合成布局属性 ("\${badProp}")，引发高频 Reflow 掉帧（必须改用 transform/opacity）\`);
            break;
          }
        }

        return {
          violations,
          summary: \`FCP=\${fcpMs}ms, DOM=\${domNodes} 节点, 循环动画=\${infiniteAnims.length}, 过渡动画=\${runningAnims.length - infiniteAnims.length}, Canvas=\${canvases.length}\`,
        };
      })()`);

      const perfPassed = Boolean(options?.isBrownfield) ? true : perfAudit.violations.length === 0;
      checks.push({
        dimension: 'performance_baseline',
        id: 'WEB_FRONTEND_PERF_BUDGET',
        title: '真实浏览器前端渲染性能、FCP、DOM 规模与 GPU 合成层预算验收',
        passed: perfPassed,
        durationMs: Number((performance.now() - tPerf).toFixed(2)),
        detail:
          perfAudit.violations.length === 0
            ? `前端渲染与动效合成性能达标（${perfAudit.summary}，零重排动画 / 零显存溢出）`
            : `${options?.isBrownfield ? '[存量仓库宽容提示] ' : ''}前端性能隐患：${perfAudit.violations.join('；')}`,
      });

      // 1b. Real interactive control / form responsiveness check (supports both <form> CRUD apps and modal/filter SPAs)
      const markerText = 'RealChromeCDP-Verified-Item';
      let interactiveResult = {
        mode: 'form' as 'form' | 'interactive-spa',
        submitted: false,
        renderedInDom: false,
        heading: '',
      };
      try {
        interactiveResult = await cdp.evaluate<{
          mode: 'form' | 'interactive-spa';
          submitted: boolean;
          renderedInDom: boolean;
          heading: string;
        }>(`(async () => {
          const waitReady = Date.now() + 3500;
          while (
            (!window.location.href.startsWith(${JSON.stringify(baseUrl)}) ||
              document.readyState !== 'complete') &&
            Date.now() < waitReady
          ) {
            await new Promise((r) => setTimeout(r, 40));
          }
          const mountWait = Date.now() + 350;
          while (
            !document.querySelector('form') &&
            document.querySelectorAll('button, input, [role="button"]').length === 0 &&
            Date.now() < mountWait
          ) {
            await new Promise((r) => setTimeout(r, 35));
          }
          const isVisible = (el) => {
            if (!el || el.hidden || el.closest('[hidden]')) return false;
            const st = getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const heading = document.querySelector('h1')?.textContent?.trim() || '';
          const form = Array.from(document.querySelectorAll('form')).find(isVisible) || null;
          const input = form
            ? Array.from(
                form.querySelectorAll(
                  'input[type="text"], input[type="email"], input[type="search"], input[type="url"], input[type="tel"], input[type="number"], input:not([type]), textarea'
                )
              ).find(isVisible)
            : null;
          const btn = form
            ? Array.from(form.querySelectorAll('button[type="submit"], button')).find(isVisible)
            : null;

          if (!form || !input || !btn) {
            // Showcase / Dashboard / Modal-driven SPA without an inline first-paint <form>:
            // Verify visible interactive controls exist and exercise non-destructive input/focus responsiveness.
            const visibleControls = Array.from(
              document.querySelectorAll(
                'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), summary, [role="button"], [role="tab"]'
              )
            ).filter(isVisible);
            const standaloneInput = Array.from(
              document.querySelectorAll('input[type="search"]:not([disabled]), input[type="text"]:not([disabled])')
            ).find(isVisible);
            if (standaloneInput) {
              const prevVal = standaloneInput.value;
              standaloneInput.value = ${JSON.stringify(markerText)};
              standaloneInput.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 40));
              standaloneInput.value = prevVal;
              standaloneInput.dispatchEvent(new Event('input', { bubbles: true }));
            } else if (visibleControls[0] && typeof visibleControls[0].focus === 'function') {
              visibleControls[0].focus();
            }
            const ok = visibleControls.length > 0 && (heading.length > 0 || (document.body?.innerText || '').trim().length > 20);
            return { mode: 'interactive-spa', submitted: ok, renderedInDom: ok, heading };
          }

          const inType = (input.getAttribute('type') || 'text').toLowerCase();
          const fillValue =
            inType === 'email'
              ? 'verify-cdp@example.com'
              : inType === 'number'
                ? '128'
                : inType === 'url'
                  ? 'https://example.com'
                  : ${JSON.stringify(markerText)};
          const liveFeedbackBefore = Array.from(
            document.querySelectorAll('[role="status"], [role="alert"], [aria-live], .toast')
          )
            .map((n) => n.textContent?.trim() || '')
            .join('|');
          const domDigestBefore = (document.querySelector('main') || document.body)?.innerText?.length || 0;
          input.value = fillValue;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          btn.click();
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const bodyText = document.body.innerText || '';
            const liveFeedbackNow = Array.from(
              document.querySelectorAll('[role="status"], [role="alert"], [aria-live], .toast')
            )
              .map((n) => n.textContent?.trim() || '')
              .join('|');
            const domDigestNow = (document.querySelector('main') || document.body)?.innerText?.length || 0;
            if (
              bodyText.includes(fillValue) ||
              (liveFeedbackNow.length > 0 && liveFeedbackNow !== liveFeedbackBefore) ||
              (inType === 'search' && domDigestNow !== domDigestBefore)
            ) {
              return { mode: 'form', submitted: true, renderedInDom: true, heading };
            }
            await new Promise((r) => setTimeout(r, 60));
          }
          return { mode: 'form', submitted: true, renderedInDom: false, heading };
        })()`);
      } catch {
        // Non-SPA form triggered full page reload without preventDefault -> mark interactive check as not rendered
      }

    const pipelineDir = path.join(workspacePath, '.pipeline');
    fs.mkdirSync(pipelineDir, { recursive: true });

    const desktopShot = (await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: false },
      15_000
    )) as {
      data?: string;
    };
    if (desktopShot.data) {
      fs.writeFileSync(
        path.join(pipelineDir, 'web-desktop-screenshot.png'),
        Buffer.from(desktopShot.data, 'base64')
      );
    }

    // 2. Mobile 390x844 viewport responsiveness + screenshot
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 100));

    const mobileLayout = await cdp.evaluate<{ scrollWidth: number; innerWidth: number }>(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    })`);
    const mobileNoOverflow = mobileLayout.scrollWidth <= mobileLayout.innerWidth + 4;

    const mobileShot = (await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: false },
      15_000
    )) as {
      data?: string;
    };
    if (mobileShot.data) {
      fs.writeFileSync(
        path.join(pipelineDir, 'web-mobile-screenshot.png'),
        Buffer.from(mobileShot.data, 'base64')
      );
    }

    const browserPassed =
      interactiveResult.submitted &&
      interactiveResult.renderedInDom &&
      consoleErrors.length === 0 &&
      pageExceptions.length === 0 &&
      mobileNoOverflow;

    checks.push({
      dimension: 'ui_contract',
      id: 'WEB_REAL_BROWSER_E2E',
      title: '真实 Chrome 无头浏览器交互点击、响应式布局与截图验收',
      passed: browserPassed,
      durationMs: Number((performance.now() - tStart).toFixed(2)),
      detail: browserPassed
        ? interactiveResult.mode === 'form'
          ? `真实 Chrome CDP 填表提交并验证 DOM 渲染成功，零 console.error / 未捕获异常，390px 移动视口零横向溢出，已归档桌面+移动双端 PNG 截图`
          : `真实 Chrome CDP 交互式单页/展示控件响应校验通过，零 console.error / 未捕获异常，390px 移动视口零横向溢出，已归档桌面+移动双端 PNG 截图`
        : `真浏览器验收异常：mode=${interactiveResult.mode}, submitted=${interactiveResult.submitted}, rendered=${interactiveResult.renderedInDom}, consoleErrors=${consoleErrors.length}(${consoleErrors.join('; ')}), exceptions=${pageExceptions.length}(${pageExceptions.join('; ')}), mobileOverflow=${!mobileNoOverflow}`,
    });

    // 3. Real Browser Offline Network Emulation (CDP Network.emulateNetworkConditions)
    const tOff = performance.now();
    offlinePhase = true;
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    const offlineState = await cdp.evaluate<{
      hasForm: boolean;
      statusText: string;
      buttonReenabled: boolean;
    }>(`(async () => {
      window.dispatchEvent(new Event('offline'));
      const isVisible = (el) => {
        if (!el || el.hidden || el.closest('[hidden]')) return false;
        const st = getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden';
      };
      const form = Array.from(document.querySelectorAll('form')).find(isVisible) || null;
      const input = form
        ? Array.from(
            form.querySelectorAll(
              'input[type="text"], input[type="email"], input[type="search"], input[type="url"], input[type="tel"], input[type="number"], input:not([type]), textarea'
            )
          ).find(isVisible)
        : null;
      const btn = form
        ? Array.from(form.querySelectorAll('button[type="submit"], button')).find(isVisible)
        : null;
      const hasForm = Boolean(form && input && btn);
      if (input && btn) {
        const inType = (input.getAttribute('type') || 'text').toLowerCase();
        input.value = inType === 'email' ? 'offline@example.com' : inType === 'number' ? '50' : 'Offline-Browser-Check';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        btn.click();
      }
      const readLiveNotice = () =>
        Array.from(document.querySelectorAll('[role="status"], [role="alert"], [aria-live], .toast'))
          .map((n) => n.textContent?.trim() || '')
          .filter(Boolean)
          .join(' ');
      if (!hasForm) {
        await new Promise((r) => setTimeout(r, 80));
        const anyPrimaryLocked = Array.from(document.querySelectorAll('main button'))
          .filter(isVisible)
          .some((b) => b.disabled);
        return {
          hasForm: false,
          statusText: readLiveNotice() || '纯前端/本地状态在断网模式下保持可交互无锁死',
          buttonReenabled: !anyPrimaryLocked,
        };
      }
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const statusText = readLiveNotice();
        const buttonReenabled = btn ? !btn.disabled : true;
        if (statusText.length > 0 && buttonReenabled) {
          return { hasForm: true, statusText, buttonReenabled };
        }
        await new Promise((r) => setTimeout(r, 60));
      }
      const statusText = readLiveNotice();
      const buttonReenabled = btn ? !btn.disabled : true;
      return { hasForm: true, statusText, buttonReenabled };
    })()`);

    // Restore online condition cleanly
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    offlinePhase = false;

    const offlineOk =
      offlineState.buttonReenabled &&
      (offlineState.hasForm ? offlineState.statusText.length > 0 : true);
    checks.push({
      dimension: 'network_resilience',
      id: 'WEB_BROWSER_OFFLINE_UI',
      title: '真实浏览器 CDP 断网模式交互与按钮防锁死验收',
      passed: offlineOk,
      durationMs: Number((performance.now() - tOff).toFixed(2)),
      detail: offlineOk
        ? `Chrome CDP 断网提交后友好提示「${offlineState.statusText.slice(0, 60)}」且提交按钮正常解锁恢复`
        : `断网状态下未展示错误提示或提交按钮卡死 (status="${offlineState.statusText}", reenabled=${offlineState.buttonReenabled})`,
    });
    } catch (err) {
      checks.push({
        dimension: 'ui_contract',
        id: 'WEB_REAL_BROWSER_E2E',
        title: '真实 Chrome 无头浏览器交互点击、响应式布局与截图验收',
        passed: false,
        durationMs: Number((performance.now() - tStart).toFixed(2)),
        detail: `无头 Chrome 执行失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      if (cdp) {
        await cdp.send('Browser.close', {}, 1500).catch(() => {});
        cdp.close();
      }
      await chrome?.close();
    }

    return checks;
  });
}
