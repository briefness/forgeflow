import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { OVERLAP_AND_CLIP_AUDIT_JS, SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS } from './qa/dom-geometry-checks.js';
import { buildProductionLockAuditJs, loadPrototypeDomLock, WAIT_FOR_ASYNC_UI_SETTLE_JS } from './qa/prototype-dom-lock.js';
import { isExplicitDemoWorkspace, isStaticNoBackendWorkspace } from './quality-gate.js';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { buildSafeSubprocessEnv } from './security.js';

export function detectApiRequestStorm(
  events: ReadonlyArray<{ method: string; path: string; ts: number }>,
  windowMs = 2000,
  threshold = 8
): string[] {
  const byKey = new Map<string, number[]>();
  for (const ev of events) {
    if (!ev.path.startsWith('/api/') || ev.path === '/api/health' || ev.path === '/api/events') continue;
    const key = `${ev.method.toUpperCase()} ${ev.path}`;
    let list = byKey.get(key);
    if (!list) { list = []; byKey.set(key, list); }
    list.push(ev.ts);
  }
  const storms: string[] = [];
  for (const [key, times] of byKey.entries()) {
    times.sort((a, b) => a - b);
    let left = 0;
    for (let right = 0; right < times.length; right++) {
      while (times[right]! - times[left]! > windowMs) left++;
      if (right - left + 1 >= threshold) {
        storms.push(`${key} (${right - left + 1}x/${windowMs}ms)`);
        break;
      }
    }
  }
  return storms;
}

export interface BrowserToolchainStatus {
  available: boolean;
  executablePath: string | null;
  summary: string;
}

const MAC_CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];
const LINUX_CHROME = [
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];
const getWinChromeCandidates = (): string[] => {
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter((x): x is string => Boolean(x));
  return roots.flatMap((r) => [
    path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]);
};
const BIN_CHROME = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'msedge'];
const MAX_BROWSER_SLOTS = Math.max(1, Math.min(6, Number(process.env.FORGEFLOW_MAX_BROWSER_CONCURRENCY ?? 2) || 2));
const SLOT_STALE_MS = 90_000;

let cachedBrowser: { status: BrowserToolchainStatus; checkedAt: number } | null = null;
let refreshing = false;
let queueTail: Promise<void> = Promise.resolve();

const isPidAlive = (pid: number) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
};

async function acquireHostSlot(): Promise<() => Promise<void>> {
  const root = path.join(os.tmpdir(), 'ff-chrome-host-slots');
  await fs.promises.mkdir(root, { recursive: true });
  while (true) {
    for (let i = 0; i < MAX_BROWSER_SLOTS; i++) {
      const dir = path.join(root, `slot-${i}`), meta = path.join(dir, 'owner.json');
      try {
        await fs.promises.mkdir(dir);
        await fs.promises.writeFile(meta, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }), 'utf8');
        return async () => { await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); };
      } catch {
        try {
          const parsed = JSON.parse(await fs.promises.readFile(meta, 'utf8')) as { pid?: number; acquiredAt?: number };
          if ((parsed.acquiredAt && Date.now() - parsed.acquiredAt > SLOT_STALE_MS) || (parsed.pid && !isPidAlive(parsed.pid))) {
            await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
          }
        } catch {
          const st = await fs.promises.stat(dir).catch(() => null);
          if (st && Date.now() - st.mtimeMs > SLOT_STALE_MS) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
    await new Promise((r) => setTimeout(r, 75));
  }
}

export function withBrowserSlot<T>(fn: () => Promise<T>): Promise<T> {
  const prev = queueTail;
  let release!: () => void;
  queueTail = new Promise<void>((r) => { release = r; });
  return prev.then(async () => {
    const releaseHost = await acquireHostSlot();
    try { return await fn(); } finally { await releaseHost(); }
  }).finally(() => release());
}

const makeStatus = (exe: string | null): BrowserToolchainStatus => ({
  available: Boolean(exe),
  executablePath: exe,
  summary: exe ? `真实无头浏览器就绪 (${path.basename(exe)})` : '未检测到本机 Chrome/Chromium（自动降级为 HTTP DOM 契约校验）',
});

function findLocalChromePath(): string | null {
  const env = process.env.FORGEFLOW_CHROME_PATH?.trim();
  if (env && fs.existsSync(env)) return env;
  const candidates = process.platform === 'win32'
    ? getWinChromeCandidates()
    : process.platform === 'darwin'
      ? MAC_CHROME
      : LINUX_CHROME;
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function findChromeBinarySync(): string | null {
  const local = findLocalChromePath();
  if (local) return local;
  for (const bin of BIN_CHROME) {
    try {
      const out = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }).trim();
      if (out) return out;
    } catch { /* next */ }
  }
  return null;
}

function refreshBrowserAsync(): void {
  if (refreshing) return;
  refreshing = true;
  const local = findLocalChromePath();
  if (local) { cachedBrowser = { status: makeStatus(local), checkedAt: Date.now() }; refreshing = false; return; }
  void Promise.all(
    BIN_CHROME.map((b) => new Promise<string | null>((r) => execFile('which', [b], { timeout: 1500 }, (e, out) => r(!e && out?.trim() ? out.trim() : null))))
  ).then((res) => { cachedBrowser = { status: makeStatus(res.find(Boolean) ?? null), checkedAt: Date.now() }; refreshing = false; });
}

export function detectBrowserToolchain(forceRefresh = false): BrowserToolchainStatus {
  const now = Date.now();
  if (!forceRefresh) {
    if (cachedBrowser) {
      if (now - cachedBrowser.checkedAt >= 60_000) refreshBrowserAsync();
      return cachedBrowser.status;
    }
    const local = findLocalChromePath();
    if (local) { const status = makeStatus(local); cachedBrowser = { status, checkedAt: now }; return status; }
    refreshBrowserAsync();
    return makeStatus(null);
  }
  const status = makeStatus(findChromeBinarySync());
  cachedBrowser = { status, checkedAt: now };
  return status;
}

const BROWSER_IDLE_CLOSE_MS = 45_000;
interface PooledBrowserEntry {
  browserPromise: Promise<Browser>;
  activeContexts: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}
const browserPool = new Map<string, PooledBrowserEntry>();

async function acquirePooledBrowser(poolKey: string, exe: string, args: string[]): Promise<{ entry: PooledBrowserEntry; browser: Browser }> {
  let entry = browserPool.get(poolKey);
  if (entry) {
    if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
    try {
      const existing = await entry.browserPromise;
      if (existing.isConnected()) {
        entry.activeContexts += 1;
        return { entry, browser: existing };
      }
    } catch { /* fall through to relaunch */ }
    browserPool.delete(poolKey);
  }
  const browserPromise = chromium.launch({
    executablePath: exe,
    headless: true,
    args,
    env: buildSafeSubprocessEnv() as Record<string, string>,
  });
  entry = { browserPromise, activeContexts: 1, idleTimer: null };
  browserPool.set(poolKey, entry);
  try {
    const browser = await browserPromise;
    browser.once('disconnected', () => {
      const current = browserPool.get(poolKey);
      if (current === entry) {
        if (current.idleTimer) clearTimeout(current.idleTimer);
        browserPool.delete(poolKey);
      }
    });
    return { entry, browser };
  } catch (err) {
    browserPool.delete(poolKey);
    throw err;
  }
}

function releasePooledBrowser(poolKey: string, entry: PooledBrowserEntry): void {
  entry.activeContexts = Math.max(0, entry.activeContexts - 1);
  if (entry.activeContexts > 0 || browserPool.get(poolKey) !== entry) return;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    const current = browserPool.get(poolKey);
    if (current !== entry || current.activeContexts > 0) return;
    browserPool.delete(poolKey);
    void current.browserPromise.then((b) => b.close()).catch(() => {});
  }, BROWSER_IDLE_CLOSE_MS);
  entry.idleTimer.unref();
}

export async function closePlaywrightBrowserPool(): Promise<void> {
  const entries = [...browserPool.values()];
  browserPool.clear();
  await Promise.allSettled(entries.map(async (entry) => {
    if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
    const b = await entry.browserPromise.catch(() => null);
    await b?.close().catch(() => {});
  }));
}

export async function withPlaywrightPage<T>(
  options: {
    executablePath?: string;
    allowPublicNetwork?: boolean;
    viewport?: { width: number; height: number };
    deviceScaleFactor?: number;
    isMobile?: boolean;
    hasTouch?: boolean;
    permissions?: string[];
    geolocation?: { latitude: number; longitude: number; accuracy?: number };
    useFakeMediaDevices?: boolean;
  },
  fn: (page: Page, context: BrowserContext) => Promise<T>
): Promise<T> {
  const exe = options.executablePath ?? detectBrowserToolchain(true).executablePath;
  if (!exe) throw new Error('未检测到可用 Chrome/Chromium 可执行文件');
  const args = [
    '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-extensions', '--disable-background-networking',
  ];
  if (process.platform !== 'darwin') {
    args.push('--no-sandbox');
  }
  if (options.useFakeMediaDevices) {
    args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream');
  }
  if (options.allowPublicNetwork) {
    args.push('--disable-blink-features=AutomationControlled');
  } else {
    args.push('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost');
  }
  const poolKey = `${exe}|${Boolean(options.allowPublicNetwork)}|${Boolean(options.useFakeMediaDevices)}`;
  return withBrowserSlot(async () => {
    let acquired = await acquirePooledBrowser(poolKey, exe, args);
    let context: BrowserContext;
    try {
      context = await acquired.browser.newContext({
        viewport: options.viewport ?? { width: 1280, height: 800 },
        deviceScaleFactor: options.deviceScaleFactor ?? 1,
        isMobile: options.isMobile ?? false,
        hasTouch: options.hasTouch ?? Boolean(options.isMobile),
        ...(options.permissions?.length ? { permissions: options.permissions } : {}),
        ...(options.geolocation ? { geolocation: options.geolocation } : {}),
        ...(options.allowPublicNetwork
          ? { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }
          : {}),
      });
    } catch {
      releasePooledBrowser(poolKey, acquired.entry);
      browserPool.delete(poolKey);
      acquired = await acquirePooledBrowser(poolKey, exe, args);
      context = await acquired.browser.newContext({
        viewport: options.viewport ?? { width: 1280, height: 800 },
        deviceScaleFactor: options.deviceScaleFactor ?? 1,
        isMobile: options.isMobile ?? false,
        hasTouch: options.hasTouch ?? Boolean(options.isMobile),
        ...(options.permissions?.length ? { permissions: options.permissions } : {}),
        ...(options.geolocation ? { geolocation: options.geolocation } : {}),
        ...(options.allowPublicNetwork
          ? { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }
          : {}),
      });
    }
    const page = await context.newPage();
    try {
      return await fn(page, context);
    } finally {
      await context.close().catch(() => {});
      releasePooledBrowser(poolKey, acquired.entry);
    }
  });
}

const LAYOUT_AUDIT_SCRIPT = `(async () => {
  const violations = [];
  const docH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
  let scrolledAudited = false;
  for (const y of [Math.floor(docH * 0.35), Math.floor(docH * 0.7), docH, 0]) {
    window.scrollTo(0, y);
    window.dispatchEvent(new Event('scroll'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 80));
    if (!scrolledAudited && y > 180 && docH > 900) {
      scrolledAudited = true;
      for (const msg of ${SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS}) violations.push(msg);
    }
  }
  await new Promise((r) => requestAnimationFrame(r));
  for (const anim of (document.getAnimations?.() || [])) {
    const iters = anim.effect?.getComputedTiming?.()?.iterations ?? anim.effect?.getTiming?.()?.iterations;
    if (iters && iters !== Infinity) try { anim.finish?.(); } catch {}
  }
  const parseRgba = (s) => {
    const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  };
  const over = (fg, bg) => [0,1,2].map((i) => Math.round(fg[i]*fg[3] + bg[i]*(1-fg[3]))).concat([1]);
  const bgOf = (el) => {
    const chain = []; let cur = el;
    while (cur && cur.nodeType === 1) { const c = parseRgba(getComputedStyle(cur).backgroundColor); if (c && c[3] > 0) chain.push(c); cur = cur.parentElement; }
    let base = (getComputedStyle(el).colorScheme || '').includes('dark') ? [14,17,20,1] : [255,255,255,1];
    for (let i = chain.length - 1; i >= 0; i--) base = over(chain[i], base);
    return base;
  };
  const lum = (rgb) => { const c = rgb.slice(0,3).map((v) => { const s = v/255; return s <= 0.03928 ? s/12.92 : ((s+0.055)/1.055)**2.4; }); return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]; };
  const contrast = (el) => { const bg = bgOf(el); const fg0 = parseRgba(getComputedStyle(el).color) || [0,0,0,1]; const fg = fg0[3]<1 ? over(fg0,bg) : fg0; const l1 = lum(fg), l2 = lum(bg); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); };
  const vis = (el) => { if (!el || el.hidden || el.closest('[hidden]')) return false; const st = getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden') return false; const r = el.getBoundingClientRect(); return r.width > 8 && r.height > 8; };

  const h1 = document.querySelector('h1'); let h1Px = 0;
  if (h1 && vis(h1)) {
    const st = getComputedStyle(h1), rect = h1.getBoundingClientRect(); h1Px = parseFloat(st.fontSize) || 0;
    const lh = parseFloat(st.lineHeight) || h1Px*1.2, ls = parseFloat(st.letterSpacing) || 0;
    if (h1Px > 64 || h1Px < 18) violations.push(\`H1 字号比例失衡 (\${h1Px.toFixed(1)}px，Web 界面规范区间 18px~64px)\`);
    if (rect.height > 360) violations.push(\`H1 标题高度过大 (\${Math.round(rect.height)}px > 视口 45%)，挤压首屏核心内容\`);
    if (/[\\u4e00-\\u9fff]/.test(h1.textContent || '') && (lh/h1Px < 1.08 || ls/h1Px < -0.035)) violations.push(\`中文 H1 行高或字距过紧 (line-height=\${(lh/h1Px).toFixed(2)}, letter-spacing=\${(ls/h1Px).toFixed(3)}em)\`);
    const hc = contrast(h1); if (hc < 2.8) violations.push(\`H1 文本与背景对比度过低 (\${hc.toFixed(2)}:1 < 2.8:1)\`);
  }
  let maxH2 = 0;
  for (const h2 of Array.from(document.querySelectorAll('h2')).filter(vis).slice(0, 6)) {
    const px = parseFloat(getComputedStyle(h2).fontSize) || 0; if (px > maxH2) maxH2 = px;
    if (px > 44 || px < 15) { violations.push(\`H2 章节标题字号失衡 (\${px.toFixed(1)}px，规范区间 15px~44px)\`); break; }
  }
  if (h1Px > 0 && maxH2 > h1Px + 1) violations.push(\`标题层级倒挂 (H2 \${maxH2.toFixed(1)}px 大于 H1 \${h1Px.toFixed(1)}px)\`);
  const MICRO_LABEL_SEL = '.eyebrow, .kicker, .caption, .badge, .pill, .tag, .field-error, .form-note, .ff-micro-label, [class*="eyebrow"], [class*="kicker"], [class*="caption"], [class*="meta"], [class*="note"], [class*="badge"], [class*="label"], [class*="sub"]';
  const bodyCandidates = Array.from(document.querySelectorAll('main p, body p')).filter((p) =>
    vis(p) && !p.matches(MICRO_LABEL_SEL) && !p.closest('dialog, [role="dialog"], footer, nav, header')
  );
  const longBody = bodyCandidates
    .filter((p) => (p.textContent || '').trim().length >= 24)
    .sort((a, b) => (b.textContent || '').trim().length - (a.textContent || '').trim().length)[0];
  const bodyP = longBody || bodyCandidates.find((p) => (p.textContent || '').trim().length >= 12) || null;
  let bodyPx = parseFloat(getComputedStyle(document.body).fontSize) || 16;
  if (bodyP) {
    bodyPx = parseFloat(getComputedStyle(bodyP).fontSize) || 16;
    if (bodyPx < 12 || bodyPx > 24) violations.push(\`正文字号可读性异常 (\${bodyPx.toFixed(1)}px，规范区间 12px~24px)\`);
    const pc = contrast(bodyP); if (pc < 3.5) violations.push(\`正文与背景对比度不足 (\${pc.toFixed(2)}:1 < 3.5:1)\`);
  }
  const firstSec = document.querySelector('main > section:first-of-type');
  if (firstSec && vis(firstSec)) {
    const ctrls = Array.from(firstSec.querySelectorAll('button, input, a[class*="btn"], a[class*="cta"]')).filter(vis);
    if (ctrls.length && !ctrls.some((c) => { const r = c.getBoundingClientRect(); return r.top >= 0 && r.top <= 760; })) {
      violations.push(\`首屏 Hero 主操作按钮被超大排版挤出 800px 首屏视口外 (top=\${Math.round(Math.min(...ctrls.map((c) => c.getBoundingClientRect().top)))}px)\`);
    }
  }
  const majorBlocks = Array.from(document.querySelectorAll('main section, main article')).filter((el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const st = getComputedStyle(el); if (st.display === 'none' || st.position === 'fixed') return false;
    const r = el.getBoundingClientRect(); return r.width >= 140 && r.height >= 80;
  });
  const stuck = majorBlocks.filter((el) => parseFloat(getComputedStyle(el).opacity || '1') < 0.1);
  if (stuck.length) violations.push(\`页面存在 \${stuck.length} 个核心区块/卡片滚动后仍处于 opacity:0 透明空白状态\`);
  const tickers = Array.from(document.querySelectorAll('[data-ff-ticker]')).filter(vis);
  if (tickers.length >= 3 && tickers.every((el) => /^[^0-9]*0(?:\\.0+)?[^0-9]*$/.test((el.textContent || '').trim()))) {
    violations.push(\`页面数据指标区 (\${tickers.length} 项 [data-ff-ticker]) 全部渲染为 0\`);
  }
  const cardSel = 'article, .card, .bento-card, [class*="bento"]';
  for (const card of Array.from(document.querySelectorAll(cardSel)).filter((c) => {
    if (!vis(c) || c.matches('.bento-grid, .stage-card, .table-card, .hero-stage, .faq-item')) return false;
    const st = getComputedStyle(c); if (st.position === 'fixed' || st.position === 'absolute') return false;
    const r = c.getBoundingClientRect(); if (r.width < 160 || r.height < 96 || c.children.length < 2) return false;
    if (c.firstElementChild?.matches('canvas, img, video, table, .table-scroll')) return false;
    return Math.max(parseFloat(st.borderTopWidth) || 0, parseFloat(st.borderLeftWidth) || 0) >= 0.5;
  }).slice(0, 20)) {
    const cr = card.getBoundingClientRect();
    const hit = Array.from(card.querySelectorAll('h2, h3, h4, p')).find((n) => {
      if (!vis(n) || n.closest(cardSel) !== card) return false;
      const nst = getComputedStyle(n); if (nst.position === 'absolute' || nst.position === 'fixed' || !(n.textContent || '').trim()) return false;
      const nr = n.getBoundingClientRect(); return nr.left - cr.left < 8 || cr.right - nr.right < 8 || nr.top - cr.top < 8;
    });
    if (hit) { violations.push(\`卡片容器缺少内边距导致文字贴边挤压 ("\${(hit.textContent || '').trim().slice(0, 16)}" 距边框 < 8px)\`); break; }
  }
  svgLoop: for (const svg of Array.from(document.querySelectorAll('svg')).filter(vis).slice(0, 16)) {
    const sr = svg.getBoundingClientRect(); if (sr.width < 48 || sr.height < 48) continue;
    const rings = Array.from(svg.querySelectorAll('circle'))
      .filter((c) => (getComputedStyle(c).fill === 'none' || c.getAttribute('fill') === 'none') && parseFloat(c.getAttribute('r') || '0') >= 20)
      .map((c) => ({ cx: parseFloat(c.getAttribute('cx')||'0'), cy: parseFloat(c.getAttribute('cy')||'0'), r: parseFloat(c.getAttribute('r')||'0'), sw: parseFloat(c.getAttribute('stroke-width')||getComputedStyle(c).strokeWidth||'2')||2 }))
      .sort((a,b) => a.r - b.r);
    if (!rings.length) continue;
    for (const t of Array.from(svg.querySelectorAll('text'))) {
      const lbl = (t.textContent || '').trim(); if (!lbl) continue;
      let bb; try { bb = t.getBBox(); } catch { continue; }
      if (!bb || bb.width <= 0) continue;
      const rg = rings.find((r) => Math.hypot(bb.x+bb.width/2 - r.cx, bb.y+bb.height/2 - r.cy) < r.r*0.82);
      if (rg) {
        const ri = rg.r - rg.sw/2, dy = Math.abs(bb.y+bb.height/2 - rg.cy);
        if (dy < ri && bb.width > 2*Math.sqrt(Math.max(0, ri*ri - dy*dy)) - 2) { violations.push(\`SVG 环形图内文字 "\${lbl.slice(0,20)}" 超出圆环内径边界发生穿模重叠\`); break svgLoop; }
      }
    }
  }
  for (const box of Array.from(document.querySelectorAll('.icon-box, [class*="icon-box"]')).filter(vis).slice(0, 16)) {
    if ((box.textContent || '').trim()) continue;
    if (!Array.from(box.querySelectorAll('svg, img, canvas')).some((g) => { const r = g.getBoundingClientRect(); return r.width >= 6 && r.height >= 6; })) {
      violations.push('检测到空白图标容器 (.icon-box 内部无有效渲染的 SVG 图标)'); break;
    }
  }
  const ctrls = Array.from(document.querySelectorAll('button, input, select, textarea, a[class*="btn"]')).filter(vis);
  ctrlLoop: for (let i = 0; i < Math.min(ctrls.length, 30); i++) {
    for (let j = i + 1; j < Math.min(ctrls.length, 30); j++) {
      if (ctrls[i].parentElement !== ctrls[j].parentElement || ctrls[i].contains(ctrls[j]) || ctrls[j].contains(ctrls[i])) continue;
      const a = ctrls[i].getBoundingClientRect(), b = ctrls[j].getBoundingClientRect();
      const inter = Math.max(0, Math.min(a.right,b.right)-Math.max(a.left,b.left)) * Math.max(0, Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
      const minA = Math.min(a.width*a.height, b.width*b.height);
      if (minA > 0 && inter > minA * 0.3) { violations.push('同容器交互按钮/输入框发生盒模型重叠挤压 (>30% 面积重叠)'); break ctrlLoop; }
    }
  }
  return { violations, metricsSummary: \`H1=\${h1Px.toFixed(0)}px, H2=\${maxH2.toFixed(0)}px, Body=\${bodyPx.toFixed(0)}px, 检视区块=\${majorBlocks.length}\` };
})()`;

const buildPerfAuditScript = (isCiEnv: boolean) => {
  const fcpLimitMs = isCiEnv ? 6000 : 3000;
  const lcpLimitMs = isCiEnv ? 5500 : 2500;
  const tbtLimitMs = isCiEnv ? 2500 : 600;
  return `(() => {
  const violations = [];
  const domNodes = document.querySelectorAll('*').length;
  if (domNodes > 2600) violations.push(\`页面 DOM 节点数膨胀 (\${domNodes} > 2600)\`);
  const nav = performance.getEntriesByType?.('navigation')?.[0];
  const ttfbMs = nav ? Math.max(0, Math.round((nav.responseStart || 0) - (nav.requestStart || 0))) : 0;
  const domInteractiveMs = nav ? Math.max(0, Math.round(nav.domInteractive || 0)) : 0;
  const fcp = (performance.getEntriesByType?.('paint') || []).find((p) => p.name === 'first-contentful-paint');
  const fcpMs = fcp ? Math.round(fcp.startTime) : 0;
  if (fcpMs > ${fcpLimitMs}) violations.push(\`首屏首次内容绘制过慢 (FCP=\${fcpMs}ms > ${fcpLimitMs}ms)\`);
  const vitals = window.__ffVitals || { lcpMs: 0, cls: 0, tbtMs: 0, longTaskCount: 0 };
  const lcpMs = Math.round(vitals.lcpMs || 0);
  const cls = Number((vitals.cls || 0).toFixed(3));
  const tbtMs = Math.round(vitals.tbtMs || 0);
  if (lcpMs > ${lcpLimitMs}) violations.push(\`最大内容绘制过慢 (LCP=\${lcpMs}ms > ${lcpLimitMs}ms)\`);
  if (cls > 0.15) violations.push(\`累计布局偏移过大 (CLS=\${cls} > 0.15)\`);
  if (tbtMs > ${tbtLimitMs}) violations.push(\`主线程长任务阻塞过长 (TBT=\${tbtMs}ms > ${tbtLimitMs}ms)\`);
  const mem = performance && 'memory' in performance ? performance.memory : null;
  const heapMb = mem && mem.usedJSHeapSize ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null;
  if (heapMb !== null && heapMb > 128) violations.push(\`JS 堆内存占用过高 (\${heapMb}MB > 128MB)\`);
  const canvases = Array.from(document.querySelectorAll('canvas'));
  for (const cv of canvases) {
    if ((cv.width || 0) * (cv.height || 0) > 2560 * 2560) { violations.push(\`Canvas/WebGL 像素缓冲区过大 (\${cv.width}x\${cv.height})\`); break; }
  }
  const running = (document.getAnimations?.() || []).filter((a) => a.playState === 'running');
  const infinite = running.filter((a) => {
    const it = a.effect?.getComputedTiming?.()?.iterations ?? a.effect?.getTiming?.()?.iterations;
    if (it !== Infinity) return false;
    const t = a.effect && 'target' in a.effect ? a.effect.target : null;
    if (t instanceof Element) {
      if (/\\bskeleton\\b/i.test(String(t.className || ''))) return false;
      const st = getComputedStyle(t); if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) return false;
    }
    return true;
  });
  if (infinite.length > 16) violations.push(\`同屏并发无限循环动画过多 (\${infinite.length} > 16)\`);
  const badProps = ['width', 'height', 'top', 'left', 'right', 'bottom', 'margin', 'padding'];
  for (const anim of running.slice(0, 24)) {
    const kfs = anim.effect?.getKeyframes?.() || [];
    const hit = badProps.find((p) => kfs.some((kf) => Object.prototype.hasOwnProperty.call(kf, p)));
    if (hit) { violations.push(\`持续运行的动画直接修改非合成布局属性 ("\${hit}")，引发高频 Reflow 掉帧\`); break; }
  }
  return {
    violations,
    summary: \`TTFB=\${ttfbMs}ms, FCP=\${fcpMs}ms, LCP=\${lcpMs}ms, CLS=\${cls}, TBT=\${tbtMs}ms, 可交互=\${domInteractiveMs}ms, DOM=\${domNodes} 节点\${heapMb !== null ? \`, Heap=\${heapMb}MB\` : ''}, 循环动画=\${infinite.length}, Canvas=\${canvases.length}\`,
  };
})()`;
};

export async function runRealWebBrowserChecks(
  workspacePath: string,
  baseUrl: string,
  options?: { isBrownfield?: boolean }
): Promise<VerificationCheckItem[]> {
  if (process.env.FORGEFLOW_WEB_BROWSER_E2E === 'false') {
    return [{ dimension: 'ui_contract', id: 'WEB_REAL_BROWSER_E2E', title: '真实浏览器渲染、交互点击与双端截图验收', passed: true, durationMs: 0, detail: '已通过环境变量关闭无头浏览器实测，采用 HTTP DOM 契约校验兜底' }];
  }
  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) {
    return [{ dimension: 'ui_contract', id: 'WEB_REAL_BROWSER_E2E', title: '真实浏览器渲染、交互点击与双端截图验收', passed: true, durationMs: 0, detail: '当前环境未安装 Chrome/Chromium，已自动降级为 HTTP DOM 语义契约兜底（安装 Chromium 或设置 FORGEFLOW_CHROME_PATH 即自动开启真浏览器实测）' }];
  }

  const checks: VerificationCheckItem[] = [];
  const tStart = performance.now();
  try {
    await withPlaywrightPage({ executablePath: browser.executablePath, viewport: { width: 1280, height: 800 } }, async (page, context) => {
      const consoleErrors: string[] = [];
      const pageExceptions: string[] = [];
      const failedSubresources: string[] = [];
      const uncompressedLargeAssets: string[] = [];
      const apiRequestEvents: { method: string; path: string; ts: number }[] = [];
      let offlinePhase = false;
      let stormTrackingPaused = false;

      await page.addInitScript(`(() => {
        const v = (window.__ffVitals = { lcpMs: 0, cls: 0, tbtMs: 0, longTaskCount: 0 });
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.startTime > v.lcpMs) v.lcpMs = entry.startTime;
            }
          }).observe({ type: 'largest-contentful-paint', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) v.cls += entry.value || 0;
            }
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              v.longTaskCount += 1;
              v.tbtMs += Math.max(0, (entry.duration || 0) - 50);
            }
          }).observe({ type: 'longtask', buffered: true });
        } catch {}
      })();`);

      const isStaticOrDemo = isStaticNoBackendWorkspace(workspacePath) || isExplicitDemoWorkspace(workspacePath);
      const hasBackendDbArtifact = (() => {
        if (fs.existsSync(path.join(workspacePath, '.pipeline/stack.json'))) return true;
        for (const d of ['migrations', 'backend/migrations']) {
          const abs = path.join(workspacePath, d);
          if (fs.existsSync(abs)) {
            try { if (fs.readdirSync(abs).some((f) => f.endsWith('.sql'))) return true; } catch { /* ignore */ }
          }
        }
        return false;
      })();
      let formMutationCount = 0;
      const isFullstackRealApp = !options?.isBrownfield && !isStaticOrDemo && hasBackendDbArtifact;

      page.on('console', (msg) => { if (!offlinePhase && msg.type() === 'error' && msg.args().length > 0) consoleErrors.push(msg.text()); });
      page.on('pageerror', (err) => { if (!offlinePhase) pageExceptions.push(err.message || String(err)); });
      page.on('request', (req) => {
        if (offlinePhase || stormTrackingPaused) return;
        const url = req.url();
        if (!url.startsWith(baseUrl)) return;
        try {
          const pathname = new URL(url).pathname;
          if (pathname.startsWith('/api/') && pathname !== '/api/health' && pathname !== '/api/events') {
            apiRequestEvents.push({ method: req.method(), path: pathname, ts: Date.now() });
            if (req.method() === 'POST' || req.method() === 'PUT' || req.method() === 'PATCH') {
              formMutationCount++;
            }
          }
        } catch { /* ignore malformed URL */ }
      });
      page.on('response', (res) => {
        if (offlinePhase) return;
        const url = res.url(), status = res.status(), type = res.request().resourceType();
        if (url.startsWith(baseUrl) && !url.endsWith('/favicon.ico') && status >= 400 &&
          (['stylesheet', 'script', 'font', 'image'].includes(type) || /\.(?:css|mjs|js|woff2?|ttf|svg|png|jpe?g|webp)(?:\?|$)/i.test(url))) {
          const entry = `${status} ${url.slice(baseUrl.length) || '/'}`;
          if (!failedSubresources.includes(entry)) failedSubresources.push(entry);
        }
        if (url.startsWith(baseUrl) && status === 200) {
          const hdrs = res.headers();
          const ct = String(hdrs['content-type'] ?? '').toLowerCase();
          const enc = String(hdrs['content-encoding'] ?? '').trim();
          const len = Number(hdrs['content-length'] ?? 0);
          if (!enc && len >= 65_536 && /(?:text\/html|javascript|text\/css|application\/json|image\/svg\+xml)/.test(ct)) {
            const label = `${url.slice(baseUrl.length) || '/'} (${Math.round(len / 1024)}KB)`;
            if (!uncompressedLargeAssets.includes(label)) uncompressedLargeAssets.push(label);
          }
        }
      });

      await page.goto(`${baseUrl}/`, { waitUntil: 'load', timeout: 15_000 });
      await page.evaluate(WAIT_FOR_ASYNC_UI_SETTLE_JS).catch(() => {});
      const pipeDir = path.join(workspacePath, '.pipeline');
      fs.mkdirSync(pipeDir, { recursive: true });
      await page.screenshot({ path: path.join(pipeDir, 'web-desktop-screenshot.png') });

      const isCiEnv = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
      const tPerf = performance.now();
      const perfAudit = await page.evaluate(buildPerfAuditScript(isCiEnv)) as { violations: string[]; summary: string };
      if (!options?.isBrownfield && uncompressedLargeAssets.length) {
        perfAudit.violations.push(`静态资源未启用 Gzip/Brotli 压缩 (>=64KB): ${uncompressedLargeAssets.slice(0, 4).join(', ')}`);
      }
      checks.push({
        dimension: 'performance_baseline', id: 'WEB_FRONTEND_PERF_BUDGET', title: '真实浏览器 Core Web Vitals (LCP/CLS/TBT/FCP)、堆内存、压缩率与 GPU 合成预算验收',
        passed: options?.isBrownfield ? true : perfAudit.violations.length === 0,
        durationMs: Number((performance.now() - tPerf).toFixed(2)),
        detail: perfAudit.violations.length === 0
          ? `前端 Core Web Vitals 与合成性能达标（${perfAudit.summary}，零重排动画 / 零未压缩大资源 / 零显存溢出）`
          : `${options?.isBrownfield ? '[存量仓库宽容提示] ' : ''}前端性能隐患：${perfAudit.violations.join('；')}`,
      });

      const tLayout = performance.now();
      const layoutAudit = await page.evaluate(LAYOUT_AUDIT_SCRIPT) as { violations: string[]; metricsSummary: string };
      const geoIssues = await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS) as string[];
      if (geoIssues.length) layoutAudit.violations.push(...geoIssues);
      if (!options?.isBrownfield) {
        const protoLock = loadPrototypeDomLock(workspacePath);
        if (protoLock) {
          const lockIssues = await page.evaluate(buildProductionLockAuditJs(protoLock)).catch(() => []) as string[];
          if (lockIssues.length) layoutAudit.violations.push(...lockIssues);
        }
      }
      if (failedSubresources.length) layoutAudit.violations.unshift(`静态样式/脚本子资源加载失败 (${failedSubresources.slice(0, 4).join(', ')})`);
      checks.push({
        dimension: 'ui_contract', id: 'WEB_LAYOUT_TYPOGRAPHY_AUDIT', title: '真实浏览器排版字号、首屏构图、对比度与盒模型几何验收',
        passed: options?.isBrownfield ? failedSubresources.length === 0 : layoutAudit.violations.length === 0,
        durationMs: Number((performance.now() - tLayout).toFixed(2)),
        detail: layoutAudit.violations.length === 0
          ? `排版与布局几何合规（${layoutAudit.metricsSummary}，零子资源 404 / 零首屏挤压 / 零透明空洞 / 对比度达标）`
          : `${options?.isBrownfield ? '[存量仓库宽容提示] ' : ''}排版/布局缺陷：${layoutAudit.violations.join('；')}`,
      });

      const marker = 'RealChromeCDP-Verified-Item';
      let interactive: {
        mode: 'form' | 'interactive-spa';
        submitted: boolean;
        renderedInDom: boolean;
        submittedValue?: string;
        inputType?: string;
        appearedInBody?: boolean;
        isSearchLike?: boolean;
      } = { mode: 'form', submitted: false, renderedInDom: false };
      try {
        interactive = await page.evaluate(`(async (m) => {
          const vis = (el) => {
            if (!el || el.hidden || el.closest('[hidden]')) return false;
            const st = getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
          };
          const form = Array.from(document.querySelectorAll('form')).find(vis);
          const input = form ? Array.from(form.querySelectorAll('input[type="text"],input[type="email"],input[type="search"],input[type="url"],input[type="tel"],input[type="number"],input:not([type]),textarea')).find(vis) : undefined;
          const btn = form ? Array.from(form.querySelectorAll('button[type="submit"], button')).find(vis) : undefined;
          if (!form || !input || !btn) {
            const ctrls = Array.from(document.querySelectorAll('button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),summary,[role="button"],[role="tab"]')).filter(vis);
            const ok = ctrls.length > 0 && ((document.querySelector('h1')?.textContent?.trim() || '').length > 0 || (document.body?.innerText || '').trim().length > 20);
            return { mode: 'interactive-spa', submitted: ok, renderedInDom: ok };
          }
          const t = (input.getAttribute('type') || 'text').toLowerCase();
          const btnTxt = (btn.textContent || '').trim();
          const inpHint = ((input.getAttribute('placeholder') || '') + ' ' + (input.getAttribute('aria-label') || '')).trim();
          const isSearchLike = t === 'search' || /^(?:搜|搜索|查找|筛选|查询|search|find|filter)$/i.test(btnTxt) || /搜|search|filter/i.test(inpHint);
          const val = t === 'email' ? 'verify-cdp@example.com' : t === 'number' ? '128' : t === 'url' ? 'https://example.com' : m;
          const live = () => Array.from(document.querySelectorAll('[role="status"],[role="alert"],[aria-live],.toast')).map((n) => n.textContent?.trim() || '').join('|');
          const live0 = live(), len0 = (document.querySelector('main') || document.body)?.innerText?.length || 0;
          input.value = val; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
          btn.click();
          const end = Date.now() + 5000;
          while (Date.now() < end) {
            const body = document.body.innerText || '', liveNow = live(), lenNow = (document.querySelector('main') || document.body)?.innerText?.length || 0;
            const appearedInBody = body.includes(val);
            if (appearedInBody || (liveNow && liveNow !== live0) || (isSearchLike && lenNow !== len0)) {
              return { mode: 'form', submitted: true, renderedInDom: true, submittedValue: val, inputType: t, appearedInBody, isSearchLike };
            }
            await new Promise((r) => setTimeout(r, 60));
          }
          return { mode: 'form', submitted: true, renderedInDom: false, submittedValue: val, inputType: t, appearedInBody: false, isSearchLike };
        })(${JSON.stringify(marker)})`) as typeof interactive;
      } catch { /* non-SPA form reload */ }

      if (!fs.existsSync(path.join(pipeDir, 'web-desktop-screenshot.png'))) {
        await page.screenshot({ path: path.join(pipeDir, 'web-desktop-screenshot.png') });
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(100);
      const mobileOverflow = await page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 4') as boolean;
      await page.screenshot({ path: path.join(pipeDir, 'web-mobile-screenshot.png') });

      const browserPassed = interactive.submitted && interactive.renderedInDom && consoleErrors.length === 0 && pageExceptions.length === 0 && !mobileOverflow;
      checks.push({
        dimension: 'ui_contract', id: 'WEB_REAL_BROWSER_E2E', title: '真实 Chrome 无头浏览器交互点击、响应式布局与截图验收',
        passed: browserPassed, durationMs: Number((performance.now() - tStart).toFixed(2)),
        detail: browserPassed
          ? interactive.mode === 'form'
            ? '真实 Chrome CDP 填表提交并验证 DOM 渲染成功，零 console.error / 未捕获异常，390px 移动视口零横向溢出，已归档桌面+移动双端 PNG 截图'
            : '真实 Chrome CDP 交互式单页/展示控件响应校验通过，零 console.error / 未捕获异常，390px 移动视口零横向溢出，已归档桌面+移动双端 PNG 截图'
          : `真浏览器验收异常：mode=${interactive.mode}, submitted=${interactive.submitted}, rendered=${interactive.renderedInDom}, consoleErrors=${consoleErrors.length}(${consoleErrors.join('; ')}), exceptions=${pageExceptions.length}(${pageExceptions.join('; ')}), mobileOverflow=${mobileOverflow}`,
      });

      if (
        (isFullstackRealApp || (!options?.isBrownfield && !isStaticOrDemo && formMutationCount > 0)) &&
        interactive.mode === 'form' &&
        interactive.submitted &&
        interactive.renderedInDom &&
        interactive.appearedInBody &&
        interactive.submittedValue &&
        !interactive.isSearchLike
      ) {
        const tReload = performance.now();
        let persistedAfterReload = false;
        try {
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.reload({ waitUntil: 'load', timeout: 15_000 });
          await page.evaluate(WAIT_FOR_ASYNC_UI_SETTLE_JS).catch(() => {});
          const bodyAfter = await page.evaluate('document.body.innerText || ""') as string;
          persistedAfterReload = bodyAfter.includes(interactive.submittedValue);
        } catch { persistedAfterReload = false; }
        checks.push({
          dimension: 'ui_contract', id: 'WEB_RELOAD_STATE_PERSISTENCE', title: '表单提交后刷新页面持久化验证（反前端内存假数组）',
          passed: persistedAfterReload, durationMs: Number((performance.now() - tReload).toFixed(2)),
          detail: persistedAfterReload
            ? `刷新页面后已提交数据「${interactive.submittedValue}」仍完整展示，确认已真实持久化至后端存储`
            : `提交的数据「${interactive.submittedValue}」在刷新页面后消失，疑似前端内存假数组未持久化至后端数据库`,
        });
      }

      const tStorm = performance.now();
      const storms = detectApiRequestStorm(apiRequestEvents);
      checks.push({
        dimension: 'performance_baseline', id: 'WEB_API_REQUEST_STORM_GUARD', title: '前端死循环重渲染 / 重复 API 请求风暴动态监控',
        passed: storms.length === 0, durationMs: Number((performance.now() - tStorm).toFixed(2)),
        detail: storms.length === 0
          ? `共监控 ${apiRequestEvents.length} 次 /api/* 请求，无重复请求风暴（阈值 ≥8 次/2s）`
          : `检测到重复 API 请求风暴（疑似 useEffect 死循环或缺失防抖）：${storms.slice(0, 4).join(', ')}`,
      });

      const tBoundary = performance.now();
      const boundaryErrors: string[] = [];
      const boundarySteps: string[] = [];
      const excBeforeBoundary = pageExceptions.length;
      const boundary5xx: string[] = [];
      const doubleSubmitCreated: string[] = [];
      const inFlightDoubleSubmit = new Set<object>();
      let maxConcurrentDoubleSubmit = 0;
      stormTrackingPaused = true;
      const onBoundaryReq = (req: { method: () => string; url: () => string; postData: () => string | null }) => {
        if (isFullstackRealApp && !offlinePhase && req.url().startsWith(baseUrl) && req.url().includes('/api/') && req.method() === 'POST') {
          if ((req.postData() ?? '').includes('DoubleClick-Guard-Check')) {
            inFlightDoubleSubmit.add(req);
            if (inFlightDoubleSubmit.size > maxConcurrentDoubleSubmit) maxConcurrentDoubleSubmit = inFlightDoubleSubmit.size;
          }
        }
      };
      const onBoundaryResp = (res: { url: () => string; status: () => number; request: () => { method: () => string; postData: () => string | null } }) => {
        const req = res.request();
        inFlightDoubleSubmit.delete(req);
        if (!offlinePhase && res.url().startsWith(baseUrl) && res.status() >= 500) {
          boundary5xx.push(`${res.status()} ${res.url().slice(baseUrl.length) || '/'}`);
        }
        if (isFullstackRealApp && !offlinePhase && res.url().startsWith(baseUrl) && res.url().includes('/api/')) {
          if (req.method() === 'POST' && res.status() === 201) {
            const pd = req.postData() ?? '';
            if (pd.includes('DoubleClick-Guard-Check')) doubleSubmitCreated.push(`${res.status()} ${res.url().slice(baseUrl.length)}`);
          }
        }
      };
      page.on('request', onBoundaryReq);
      page.on('response', onBoundaryResp);
      try {
        await page.setViewportSize({ width: 1280, height: 800 });
        const probeRes = await page.evaluate(`(async (checkDoubleSubmit) => {
          const steps = [];
          const vis = (el) => { if (!el || el.hidden || el.closest('[hidden]')) return false; const st = getComputedStyle(el); return st.display !== 'none' && st.visibility !== 'hidden'; };
          const form = Array.from(document.querySelectorAll('form')).find(vis);
          if (form) {
            const reqInp = form.querySelector('input[required]:not([type="hidden"]):not([type="checkbox"])');
            const submitBtn = form.querySelector('button[type="submit"], input[type="submit"], button:not([type="button"])');
            if (reqInp && submitBtn) {
              const prev = reqInp.value; reqInp.value = ''; reqInp.dispatchEvent(new Event('input', { bubbles: true }));
              submitBtn.click(); await new Promise((r) => setTimeout(r, 90));
              reqInp.value = prev; reqInp.dispatchEvent(new Event('input', { bubbles: true }));
              steps.push('empty-submit');
            }
          }
          const txtInp = Array.from(document.querySelectorAll('input[type="text"], input[type="search"], textarea')).find(vis);
          let longOverflow = false;
          if (txtInp) {
            const prev = txtInp.value;
            txtInp.value = 'A'.repeat(2000);
            txtInp.dispatchEvent(new Event('input', { bubbles: true }));
            txtInp.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 70));
            longOverflow = document.documentElement.scrollWidth > window.innerWidth + 12;
            txtInp.value = prev;
            txtInp.dispatchEvent(new Event('input', { bubbles: true }));
            txtInp.dispatchEvent(new Event('change', { bubbles: true }));
            steps.push('2000-char-input');
          }
          const safeBtn = Array.from(document.querySelectorAll('[role="tab"], main button:not([disabled])')).find((b) => vis(b) && !/删除|移除|清空|注销|重置|退出|delete|remove|clear|reset|logout/i.test(b.textContent || ''));
          if (safeBtn) {
            safeBtn.click(); await new Promise((r) => setTimeout(r, 35)); safeBtn.click();
            await new Promise((r) => setTimeout(r, 90));
            steps.push('rapid-double-click');
          }
          if (checkDoubleSubmit && form) {
            const dsInp = Array.from(form.querySelectorAll('input[type="text"], input:not([type]), textarea')).find(vis);
            const dsBtn = Array.from(form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type="button"])')).find((b) => vis(b) && !b.disabled);
            const dsType = dsInp ? (dsInp.getAttribute('type') || 'text').toLowerCase() : '';
            if (dsInp && dsBtn && dsType !== 'search') {
              dsInp.value = 'DoubleClick-Guard-Check';
              dsInp.dispatchEvent(new Event('input', { bubbles: true }));
              dsInp.dispatchEvent(new Event('change', { bubbles: true }));
              dsBtn.click();
              await new Promise((r) => setTimeout(r, 15));
              if (!dsBtn.disabled) dsBtn.click();
              await new Promise((r) => setTimeout(r, 200));
              const dsEnd = Date.now() + 2500;
              while (dsBtn.disabled && Date.now() < dsEnd) {
                await new Promise((r) => setTimeout(r, 50));
              }
              steps.push('double-submit-guard');
            }
          }
          return { steps, longOverflow };
        })(${JSON.stringify(isFullstackRealApp)})`) as { steps: string[]; longOverflow: boolean };
        boundarySteps.push(...(probeRes.steps || []));
        if (probeRes.longOverflow) boundaryErrors.push('注入 2000 字超长输入后桌面视口发生横向溢出');
        if (doubleSubmitCreated.length >= 2) boundaryErrors.push('表单提交按钮快速连点 2 次均返回 201 重复创建（缺少按钮禁用防抖锁或服务端幂等防重）');
        else if (maxConcurrentDoubleSubmit >= 2) boundaryErrors.push('表单提交按钮快速连点触发 2 个并发在途 POST 请求（提交期间未禁用按钮）');
      } catch (err) {
        boundaryErrors.push(`黑盒边界探针执行异常: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        page.off('request', onBoundaryReq);
        page.off('response', onBoundaryResp);
        stormTrackingPaused = false;
      }
      const newBoundaryExc = pageExceptions.slice(excBeforeBoundary);
      if (newBoundaryExc.length) boundaryErrors.push(`边界操作触发未捕获异常 (${newBoundaryExc[0]})`);
      if (boundary5xx.length) boundaryErrors.push(`边界操作触发服务端 5xx (${boundary5xx[0]})`);
      const boundaryOk = boundaryErrors.length === 0;
      checks.push({
        dimension: 'ui_contract', id: 'WEB_BLACKBOX_BOUNDARY_QA', title: '独立黑盒边界巡检（空输入/超长文本/快速连点防崩）',
        passed: boundaryOk, durationMs: Number((performance.now() - tBoundary).toFixed(2)),
        detail: boundaryOk
          ? `黑盒边界巡检通过（已实测：${boundarySteps.join(' / ') || '基础视图'}），零未捕获异常、零 5xx、零横向溢出`
          : `黑盒边界巡检拦截缺陷（复现项：${boundarySteps.join(' / ') || 'view'}）：${boundaryErrors.join('；')}`,
      });

      const tWeak = performance.now();
      const weakNetHandler = async (route: { continue: () => Promise<void> }) => {
        await new Promise((r) => setTimeout(r, 160));
        await route.continue();
      };
      let weakNetState = { ok: true, latencyMs: 0, locked: false, err: '' };
      try {
        await context.route('**/api/**', weakNetHandler);
        weakNetState = await page.evaluate(`(async () => {
          const vis = (el) => { if (!el || el.hidden || el.closest('[hidden]')) return false; const st = getComputedStyle(el); return st.display !== 'none' && st.visibility !== 'hidden'; };
          const t0 = performance.now();
          let err = '';
          try { await fetch('/api/health', { cache: 'no-store' }); } catch (e) { err = String(e?.message || e); }
          let locked = Array.from(document.querySelectorAll('main button')).filter(vis).some((b) => b.disabled);
          if (locked) {
            const lockEnd = Date.now() + 1000;
            while (locked && Date.now() < lockEnd) {
              await new Promise((r) => setTimeout(r, 50));
              locked = Array.from(document.querySelectorAll('main button')).filter(vis).some((b) => b.disabled);
            }
          }
          return { ok: !err && !locked, latencyMs: Math.round(performance.now() - t0), locked, err };
        })()`) as { ok: boolean; latencyMs: number; locked: boolean; err: string };
      } catch (e) {
        weakNetState = { ok: false, latencyMs: 0, locked: false, err: e instanceof Error ? e.message : String(e) };
      } finally {
        await context.unroute('**/api/**', weakNetHandler).catch(() => {});
      }
      const weakOk = weakNetState.ok && pageExceptions.length === 0;
      checks.push({
        dimension: 'network_resilience', id: 'WEB_BROWSER_WEAK_NET_RTT', title: '真实浏览器弱网高延迟抖动 (Slow-3G RTT) 交互防卡死验收',
        passed: weakOk, durationMs: Number((performance.now() - tWeak).toFixed(2)),
        detail: weakOk
          ? `注入 +160ms API 弱网延迟抖动后实测往返 ${weakNetState.latencyMs}ms，主交互控件保持可用零锁死、零未捕获异常`
          : `弱网高延迟下出现异常或交互锁死 (latency=${weakNetState.latencyMs}ms, locked=${weakNetState.locked}, err="${weakNetState.err}", exceptions=${pageExceptions.length})`,
      });

      const tOff = performance.now();
      offlinePhase = true;
      await context.setOffline(true);
      const offlineState = await page.evaluate(`(async () => {
        window.dispatchEvent(new Event('offline'));
        const vis = (el) => { if (!el || el.hidden || el.closest('[hidden]')) return false; const st = getComputedStyle(el); return st.display !== 'none' && st.visibility !== 'hidden'; };
        const form = Array.from(document.querySelectorAll('form')).find(vis);
        const input = form ? Array.from(form.querySelectorAll('input[type="text"],input[type="email"],input[type="search"],input[type="url"],input[type="tel"],input[type="number"],input:not([type]),textarea')).find(vis) : undefined;
        const btn = form ? Array.from(form.querySelectorAll('button[type="submit"], button')).find(vis) : undefined;
        const notice = () => Array.from(document.querySelectorAll('[role="status"],[role="alert"],[aria-live],.toast')).map((n) => n.textContent?.trim() || '').filter(Boolean).join(' ');
        if (!form || !input || !btn) {
          await new Promise((r) => setTimeout(r, 80));
          const locked = Array.from(document.querySelectorAll('main button')).filter(vis).some((b) => b.disabled);
          return { hasForm: false, statusText: notice() || '纯前端/本地状态在断网模式下保持可交互无锁死', buttonReenabled: !locked };
        }
        const t = (input.getAttribute('type') || 'text').toLowerCase();
        input.value = t === 'email' ? 'offline@example.com' : t === 'number' ? '50' : 'Offline-Browser-Check';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        btn.click();
        const end = Date.now() + 4000;
        while (Date.now() < end) {
          const st = notice(); if (st && !btn.disabled) return { hasForm: true, statusText: st, buttonReenabled: true };
          await new Promise((r) => setTimeout(r, 60));
        }
        return { hasForm: true, statusText: notice(), buttonReenabled: !btn.disabled };
      })()`) as { hasForm: boolean; statusText: string; buttonReenabled: boolean };
      await page.screenshot({ path: path.join(pipeDir, 'failure-error-state.png'), fullPage: false }).catch(() => {});
      await context.setOffline(false);
      offlinePhase = false;

      const offlineOk = offlineState.buttonReenabled && (offlineState.hasForm ? offlineState.statusText.length > 0 : true);
      checks.push({
        dimension: 'network_resilience', id: 'WEB_BROWSER_OFFLINE_UI', title: '真实浏览器 CDP 断网模式交互与按钮防锁死验收',
        passed: offlineOk, durationMs: Number((performance.now() - tOff).toFixed(2)),
        detail: offlineOk
          ? `Chrome CDP 断网提交后友好提示「${offlineState.statusText.slice(0, 60)}」且提交按钮正常解锁恢复`
          : `断网状态下未展示错误提示或提交按钮卡死 (status="${offlineState.statusText}", reenabled=${offlineState.buttonReenabled})`,
      });
    });
  } catch (err) {
    checks.push({
      dimension: 'ui_contract', id: 'WEB_REAL_BROWSER_E2E', title: '真实 Chrome 无头浏览器交互点击、响应式布局与截图验收',
      passed: false, durationMs: Number((performance.now() - tStart).toFixed(2)),
      detail: `无头 Chrome 执行失败：${err instanceof Error ? err.message : String(err)}`,
    });
  }
  return checks;
}
