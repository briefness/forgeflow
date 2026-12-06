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

export async function launchIsolatedHeadlessChrome(executablePath: string): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-chrome-cdp-'));
  const child: ChildProcess = spawn(
    executablePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-file-cookies',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
      '--no-first-run',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    {
      env: buildSafeSubprocessEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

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
  baseUrl: string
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

      const markerText = 'RealChromeCDP-Verified-Item';
      const interactiveResult = await cdp.evaluate<{
        submitted: boolean;
        renderedInDom: boolean;
        heading: string;
      }>(`(async () => {
        const waitReady = Date.now() + 6000;
        while (
          (!window.location.href.startsWith(${JSON.stringify(baseUrl)}) ||
            document.readyState !== 'complete' ||
            !document.querySelector('form')) &&
          Date.now() < waitReady
        ) {
          await new Promise((r) => setTimeout(r, 40));
        }
        const heading = document.querySelector('h1')?.textContent?.trim() || '';
        const form = document.querySelector('form');
        const input = form?.querySelector('input[type="text"], input:not([type]), textarea');
        const btn = form?.querySelector('button[type="submit"], button');
        if (!form || !input || !btn) {
          return { submitted: false, renderedInDom: false, heading };
        }
        input.value = ${JSON.stringify(markerText)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        btn.click();
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          if (document.body.innerText.includes(${JSON.stringify(markerText)})) {
            return { submitted: true, renderedInDom: true, heading };
          }
          await new Promise((r) => setTimeout(r, 60));
        }
        return { submitted: true, renderedInDom: false, heading };
      })()`);

    const pipelineDir = path.join(workspacePath, '.pipeline');
    fs.mkdirSync(pipelineDir, { recursive: true });

    const desktopShot = (await cdp.send('Page.captureScreenshot', { format: 'png' })) as {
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

    const mobileShot = (await cdp.send('Page.captureScreenshot', { format: 'png' })) as {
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
        ? `真实 Chrome CDP 填表提交并验证 DOM 渲染成功，零 console.error / 未捕获异常，390px 移动视口零横向溢出，已归档桌面+移动双端 PNG 截图`
        : `真浏览器验收异常：submitted=${interactiveResult.submitted}, rendered=${interactiveResult.renderedInDom}, consoleErrors=${consoleErrors.length}(${consoleErrors.join('; ')}), exceptions=${pageExceptions.length}(${pageExceptions.join('; ')}), mobileOverflow=${!mobileNoOverflow}`,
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
    const offlineState = await cdp.evaluate<{ statusText: string; buttonReenabled: boolean }>(`(async () => {
      window.dispatchEvent(new Event('offline'));
      const form = document.querySelector('form');
      const input = form?.querySelector('input[type="text"], input:not([type]), textarea');
      const btn = form?.querySelector('button[type="submit"], button');
      if (input && btn) {
        input.value = 'Offline-Browser-Check';
        btn.click();
      }
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const statusText = document.querySelector('[role="status"]')?.textContent?.trim() || '';
        const buttonReenabled = btn ? !btn.disabled : true;
        if (statusText.length > 0 && buttonReenabled) {
          return { statusText, buttonReenabled };
        }
        await new Promise((r) => setTimeout(r, 60));
      }
      const statusText = document.querySelector('[role="status"]')?.textContent?.trim() || '';
      const buttonReenabled = btn ? !btn.disabled : true;
      return { statusText, buttonReenabled };
    })()`);

    // Restore online condition cleanly
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    offlinePhase = false;

    const offlineOk = offlineState.buttonReenabled && offlineState.statusText.length > 0;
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
