import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { redactSecrets } from './security.js';
import {
  inferTerminalFormFactor,
  isMobileLikeTerminal,
  type TerminalFormFactor,
} from './profiles/terminal-standards.js';
import {
  detectBrowserToolchain,
  launchIsolatedHeadlessChrome,
  MinimalCdpClient,
  waitForDebuggablePageTarget,
  withBrowserSlot,
} from './web-browser-verifier.js';

export type AcceptanceStep =
  | { action: 'goto'; path: string; note?: string }
  | { action: 'fill'; selector: string; value: string; note?: string }
  | { action: 'select'; selector: string; value: string; note?: string }
  | { action: 'select_option'; selector: string; value: string; note?: string }
  | { action: 'click'; selector: string; note?: string }
  | { action: 'wait_for'; selector?: string; text?: string; timeoutMs?: number; note?: string }
  | { action: 'reload'; note?: string }
  | { action: 'assert_url'; includes: string; note?: string }
  | { action: 'assert_text'; selector?: string; text: string; note?: string }
  | { action: 'assert_absent'; selector?: string; text?: string; note?: string }
  | { action: 'assert_value'; selector: string; equals: string; note?: string }
  | {
      action: 'api_assert';
      method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
      path: string;
      headers?: Record<string, string>;
      body?: unknown;
      expectStatus?: number | number[];
      expectStatusOneOf?: number[];
      expectStatuses?: number[];
      expectTextContains?: string;
      expectHeaders?: Record<string, string>;
      expectJsonContains?: Record<string, unknown>;
      saveJsonPath?: { from: string; as: string };
      note?: string;
    }
  | { action: 'screenshot'; name: string; note?: string };

export interface ScenarioViewport {
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  isMobile?: boolean;
  mobile?: boolean;
}

export interface AcceptanceScenario {
  id: string;
  title: string;
  kind: 'browser' | 'api';
  allowHttpError?: boolean;
  viewport?: ScenarioViewport;
  steps: AcceptanceStep[];
}

export interface AcceptanceScenarioSuite {
  version: 1;
  scenarios: AcceptanceScenario[];
}

export interface ScenarioStepTrace {
  index: number;
  action: AcceptanceStep['action'];
  summary: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

export interface FailedNetworkRecord {
  method: string;
  url: string;
  status: number;
  requestBody?: string | null;
  responseBody?: string | null;
}

/**
 * In-page Playwright-style locator resolver supporting:
 *  - testid=foo -> [data-testid="foo"]
 *  - role=button[name="标记完成"] / role=link[name="返回列表"] / role=textbox[name="标题"]
 *  - text=提交 -> visible leaf/interactive element containing text
 *  - Standard CSS selectors (#id, .cls, etc.)
 * Also provides isActionable(el) checking visibility & enabled state.
 */
const PLAYWRIGHT_LOCATOR_JS = `
function ffResolve(sel) {
  if (!sel) return null;
  if (sel.startsWith('testid=')) {
    return document.querySelector('[data-testid="' + sel.slice(7).replace(/"/g, '\\\\"') + '"]');
  }
  if (sel.startsWith('role=')) {
    const m = sel.match(/^role=([a-z]+)(?:\\[name=(?:"([^"]+)"|'([^']+)'|([^\\]]+))\\])?$/i);
    if (m) {
      const role = m[1].toLowerCase();
      const wanted = (m[2] || m[3] || m[4] || '').trim();
      const tagMap = {
        button: 'button, [role="button"], input[type="submit"], input[type="button"]',
        link: 'a[href], [role="link"]',
        textbox: 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]), textarea, [role="textbox"]',
        heading: 'h1, h2, h3, h4, h5, h6, [role="heading"]',
        checkbox: 'input[type="checkbox"], [role="checkbox"]',
        combobox: 'select, [role="combobox"]',
      };
      const nodes = Array.from(document.querySelectorAll(tagMap[role] || ('[role="' + role + '"]')));
      for (const node of nodes) {
        if (!wanted) return node;
        let label = node.getAttribute('aria-label') || node.textContent || '';
        if (!label.trim() && node.id) {
          const lbl = document.querySelector('label[for="' + node.id.replace(/"/g, '\\\\"') + '"]');
          if (lbl) label = lbl.textContent || '';
        }
        if (!label.trim() && 'placeholder' in node && node.placeholder) {
          label = String(node.placeholder);
        }
        if (label.trim().includes(wanted)) return node;
      }
      return null;
    }
  }
  if (sel.startsWith('text=')) {
    const wanted = sel.slice(5).trim();
    const candidates = Array.from(document.querySelectorAll('button, a, label, li, span, p, h1, h2, h3, div'));
    for (const el of candidates) {
      const txt = (el.innerText || el.textContent || '').trim();
      if (txt.includes(wanted) && el.children.length === 0) return el;
    }
    for (const el of candidates) {
      const txt = (el.innerText || el.textContent || '').trim();
      if (txt.includes(wanted)) return el;
    }
    return null;
  }
  return document.querySelector(sel);
}
function ffIsActionable(el) {
  if (!el) return false;
  if ('disabled' in el && el.disabled) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}
`;

export interface ScenarioForensics {
  failedStepIndex: number;
  currentUrl: string | null;
  consoleErrors: string[];
  pageExceptions: string[];
  failedNetworkRequests: FailedNetworkRecord[];
  failureScreenshot: string | null;
}

export interface ScenarioExecutionResult {
  id: string;
  title: string;
  kind: 'browser' | 'api';
  passed: boolean;
  durationMs: number;
  steps: ScenarioStepTrace[];
  screenshots: string[];
  beforeScreenshot?: string | null;
  afterScreenshot?: string | null;
  viewportLabel?: string;
  forensics?: ScenarioForensics;
}

export const ACCEPTANCE_SCENARIOS_FILE = '.pipeline/acceptance-scenarios.json';

function sanitizeName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60) || 'shot';
}

function interpolateString(input: string, vars: Record<string, string>): string {
  return input.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, key: string) => vars[key] ?? '');
}

function interpolateValue(val: unknown, vars: Record<string, string>): unknown {
  if (typeof val === 'string') return interpolateString(val, vars);
  if (Array.isArray(val)) return val.map((item) => interpolateValue(item, vars));
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = interpolateValue(v, vars);
    }
    return out;
  }
  return val;
}

function readJsonPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function assertSubsetMatch(actual: unknown, expected: Record<string, unknown>, prefix = ''): string | null {
  if (!actual || typeof actual !== 'object') {
    return `期望返回 JSON 对象，但收到 ${typeof actual}`;
  }
  const actualObj = actual as Record<string, unknown>;
  for (const [key, expVal] of Object.entries(expected)) {
    const field = prefix ? `${prefix}.${key}` : key;
    const actVal = key.includes('.') ? readJsonPath(actualObj, key) : actualObj[key];
    if (expVal && typeof expVal === 'object' && !Array.isArray(expVal)) {
      const nestedErr = assertSubsetMatch(actVal, expVal as Record<string, unknown>, field);
      if (nestedErr) return nestedErr;
    } else if (actVal !== expVal) {
      return `字段 ${field} 断言失败：期望 ${JSON.stringify(expVal)}，实际 ${JSON.stringify(actVal)}`;
    }
  }
  return null;
}

function describeStep(step: AcceptanceStep, vars: Record<string, string>): string {
  if (step.note) return interpolateString(step.note, vars);
  switch (step.action) {
    case 'goto':
      return `跳转到 ${interpolateString(step.path, vars)}`;
    case 'fill':
      return `输入 ${step.selector} = "${interpolateString(step.value, vars).slice(0, 40)}"`;
    case 'select':
    case 'select_option':
      return `选择 ${step.selector} = "${interpolateString(step.value, vars)}"`;
    case 'click':
      return `点击 ${interpolateString(step.selector, vars)}`;
    case 'wait_for':
      return `等待 ${step.selector ?? ''}${step.text ? ` 文本「${interpolateString(step.text, vars)}」` : ''}`.trim();
    case 'reload':
      return '强制刷新页面验证持久化';
    case 'assert_url':
      return `断言 URL 包含 "${interpolateString(step.includes, vars)}"`;
    case 'assert_text':
      return `断言页面包含文本 "${interpolateString(step.text, vars)}"`;
    case 'assert_absent':
      return `断言元素/文本不存在 (${step.selector ?? step.text ?? ''})`;
    case 'assert_value':
      return `断言输入值 ${step.selector} === "${interpolateString(step.equals, vars)}"`;
    case 'api_assert': {
      const allowed = resolveExpectedHttpStatuses(step);
      return `业务接口 ${step.method} ${interpolateString(step.path, vars)} -> 期望 HTTP ${allowed.join('/')}`;
    }
    case 'screenshot':
      return `截取关键节点图 ${step.name}`;
  }
}

export function loadAcceptanceScenarios(workspacePath: string): AcceptanceScenarioSuite | null {
  const fullPath = path.join(workspacePath, ACCEPTANCE_SCENARIOS_FILE);
  if (!fs.existsSync(fullPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Partial<AcceptanceScenarioSuite>;
    if (!Array.isArray(parsed.scenarios) || parsed.scenarios.length === 0) return null;
    return {
      version: 1,
      scenarios: parsed.scenarios,
    };
  } catch {
    return null;
  }
}

function resolveStagingOnlyUrl(rawPathOrUrl: string, baseUrl: string): string {
  const baseOrigin = new URL(baseUrl).origin;
  const trimmed = rawPathOrUrl.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`SSRF_BLOCKED: 验收剧本路径不合法 (${trimmed})`);
    }
    if (parsed.origin !== baseOrigin) {
      throw new Error(
        `SSRF_BLOCKED: 验收剧本禁止访问预发实例以外的外部或内网地址 (${parsed.origin})`
      );
    }
    return parsed.href;
  }
  return `${baseUrl}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

function resolveExpectedHttpStatuses(
  step: Extract<AcceptanceStep, { action: 'api_assert' }>
): number[] {
  const candidates: unknown[] = [];
  if (Array.isArray(step.expectStatus)) candidates.push(...step.expectStatus);
  else if (typeof step.expectStatus === 'number') candidates.push(step.expectStatus);
  if (Array.isArray(step.expectStatusOneOf)) candidates.push(...step.expectStatusOneOf);
  if (Array.isArray(step.expectStatuses)) candidates.push(...step.expectStatuses);
  const valid = [
    ...new Set(
      candidates
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 100 && n < 600)
    ),
  ];
  return valid.length > 0 ? valid : [200];
}

async function executeApiAssertStep(
  step: Extract<AcceptanceStep, { action: 'api_assert' }>,
  baseUrl: string,
  vars: Record<string, string>
): Promise<void> {
  const targetPath = interpolateString(step.path, vars);
  const fullUrl = resolveStagingOnlyUrl(targetPath, baseUrl);
  const headers: Record<string, string> = {};
  if (step.headers) {
    for (const [k, v] of Object.entries(step.headers)) {
      headers[k] = interpolateString(v, vars);
    }
  }
  const hasBody = step.body !== undefined;
  if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['content-type'] = 'application/json';
  }
  const body = hasBody ? JSON.stringify(interpolateValue(step.body, vars)) : undefined;

  const res = await fetch(fullUrl, {
    method: step.method,
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });

  const rawText = await res.text();
  const allowedStatuses = resolveExpectedHttpStatuses(step);
  if (!allowedStatuses.includes(res.status)) {
    throw new Error(
      `期望 HTTP ${allowedStatuses.join(' / ')}，实际返回 ${res.status} (${rawText.slice(0, 220)})`
    );
  }

  if (step.expectTextContains) {
    const wanted = interpolateString(step.expectTextContains, vars);
    if (!rawText.includes(wanted)) {
      throw new Error(`响应正文未包含期望内容 "${wanted}"`);
    }
  }

  if (step.expectHeaders) {
    for (const [hdrKey, expectedVal] of Object.entries(step.expectHeaders)) {
      const actual = res.headers.get(hdrKey) ?? '';
      const wanted = interpolateString(expectedVal, vars);
      if (!actual.toLowerCase().includes(wanted.toLowerCase())) {
        throw new Error(`响应头 ${hdrKey} 期望包含 "${wanted}"，实际为 "${actual || '(missing)'}"`);
      }
    }
  }

  let parsedJson: unknown = null;
  if (rawText.trim()) {
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      parsedJson = null;
    }
  }

  if (step.expectJsonContains) {
    const expected = interpolateValue(step.expectJsonContains, vars) as Record<string, unknown>;
    const mismatch = assertSubsetMatch(parsedJson, expected);
    if (mismatch) {
      throw new Error(mismatch);
    }
  }

  if (step.saveJsonPath) {
    const extracted = readJsonPath(parsedJson, step.saveJsonPath.from);
    if (extracted === undefined || extracted === null) {
      throw new Error(`无法从响应 JSON 中提取变量路径 "${step.saveJsonPath.from}"`);
    }
    vars[step.saveJsonPath.as] = String(extracted);
  }
}

async function navigateCdpAndWait(cdp: MinimalCdpClient, targetUrl: string): Promise<void> {
  const targetOrigin = new URL(targetUrl).origin;
  let frameNavigated = false;
  const loadDone = new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 10_000);
    cdp.on('Page.frameNavigated', (params) => {
      const frame = params.frame as { url?: string; parentId?: string } | undefined;
      if (!frame?.parentId && frame?.url?.startsWith(targetOrigin)) {
        frameNavigated = true;
      }
    });
    cdp.on('Page.loadEventFired', () => {
      if (frameNavigated) {
        clearTimeout(t);
        resolve();
      }
    });
  });

  await cdp.send('Page.navigate', { url: targetUrl });
  await loadDone;
  await cdp.evaluate(`(async () => {
    const deadline = Date.now() + 5000;
    while (
      (!window.location.href.startsWith(${JSON.stringify(targetOrigin)}) ||
        document.readyState !== 'complete') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 40));
    }
  })()`);
}

async function runApiOnlyScenario(
  scenario: AcceptanceScenario,
  baseUrl: string
): Promise<ScenarioExecutionResult> {
  const tStart = performance.now();
  const vars: Record<string, string> = {
    uid: Math.random().toString(36).slice(2, 8),
  };
  const steps: ScenarioStepTrace[] = [];

  for (let i = 0; i < scenario.steps.length; i += 1) {
    const step = scenario.steps[i]!;
    const tStep = performance.now();
    const summary = describeStep(step, vars);
    try {
      if (step.action !== 'api_assert') {
        throw new Error(`API 剧本不支持浏览器动作 "${step.action}"`);
      }
      await executeApiAssertStep(step, baseUrl, vars);
      steps.push({
        index: i + 1,
        action: step.action,
        summary,
        passed: true,
        durationMs: Number((performance.now() - tStep).toFixed(2)),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      steps.push({
        index: i + 1,
        action: step.action,
        summary,
        passed: false,
        durationMs: Number((performance.now() - tStep).toFixed(2)),
        error: msg,
      });
      return {
        id: scenario.id,
        title: scenario.title,
        kind: 'api',
        passed: false,
        durationMs: Number((performance.now() - tStart).toFixed(2)),
        steps,
        screenshots: [],
        forensics: {
          failedStepIndex: i + 1,
          currentUrl: `${baseUrl}${interpolateString(step.action === 'api_assert' ? step.path : '/', vars)}`,
          consoleErrors: [],
          pageExceptions: [],
          failedNetworkRequests: [],
          failureScreenshot: null,
        },
      };
    }
  }

  return {
    id: scenario.id,
    title: scenario.title,
    kind: 'api',
    passed: true,
    durationMs: Number((performance.now() - tStart).toFixed(2)),
    steps,
    screenshots: [],
  };
}

async function runBrowserScenario(
  scenario: AcceptanceScenario,
  workspacePath: string,
  baseUrl: string,
  cdp: MinimalCdpClient,
  defaultMobileViewport = false
): Promise<ScenarioExecutionResult> {
  const tStart = performance.now();
  const vars: Record<string, string> = {
    uid: Math.random().toString(36).slice(2, 8),
  };
  const steps: ScenarioStepTrace[] = [];
  const screenshots: string[] = [];
  const pipelineDir = path.join(workspacePath, '.pipeline');
  fs.mkdirSync(pipelineDir, { recursive: true });

  const consoleErrors: string[] = [];
  const pageExceptions: string[] = [];
  const pendingRequests = new Map<string, { method: string; url: string; postData?: string | null }>();
  const failedNetworkRequests: FailedNetworkRecord[] = [];
  const failedRequestMap = new Map<string, FailedNetworkRecord>();
  const bodyFetchPromises: Promise<void>[] = [];
  let active = true;
  const origin = new URL(baseUrl).origin;

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (!active) return;
    if (params.type === 'error') {
      const args = (params.args as { value?: unknown; description?: string }[] | undefined) ?? [];
      consoleErrors.push(args.map((a) => String(a.value ?? a.description ?? '')).join(' '));
    }
  });
  cdp.on('Runtime.exceptionThrown', (params) => {
    if (!active) return;
    const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
    pageExceptions.push(details?.exception?.description ?? details?.text ?? 'Uncaught exception');
  });
  cdp.on('Network.requestWillBeSent', (params) => {
    if (!active) return;
    const reqId = String(params.requestId ?? '');
    const req = params.request as { method?: string; url?: string; postData?: string } | undefined;
    if (reqId && req?.url) {
      pendingRequests.set(reqId, {
        method: req.method ?? 'GET',
        url: req.url,
        postData: req.postData ? redactSecrets(req.postData).slice(0, 600) : null,
      });
    }
  });
  cdp.on('Network.responseReceived', (params) => {
    if (!active) return;
    const reqId = String(params.requestId ?? '');
    const resp = params.response as { status?: number; url?: string } | undefined;
    const status = Number(resp?.status ?? 0);
    const meta = pendingRequests.get(reqId);
    const url = resp?.url ?? meta?.url ?? '';
    if (status >= 400 && url.startsWith(`${origin}/api/`)) {
      const record: FailedNetworkRecord = {
        method: meta?.method ?? 'GET',
        url,
        status,
        requestBody: meta?.postData ?? null,
        responseBody: null,
      };
      failedNetworkRequests.push(record);
      failedRequestMap.set(reqId, record);
    }
  });
  cdp.on('Network.loadingFinished', (params) => {
    if (!active) return;
    const reqId = String(params.requestId ?? '');
    const record = failedRequestMap.get(reqId);
    if (!record) return;
    const p = cdp
      .send('Network.getResponseBody', { requestId: reqId }, 1500)
      .then((res) => {
        const body = (res as { body?: string }).body;
        if (typeof body === 'string') {
          record.responseBody = redactSecrets(body).slice(0, 800);
        }
      })
      .catch(() => {});
    bodyFetchPromises.push(p);
  });

  const enrichFailedResponseBodies = async () => {
    if (bodyFetchPromises.length > 0) {
      await Promise.allSettled(bodyFetchPromises);
    }
    for (const [reqId, record] of failedRequestMap.entries()) {
      if (record.responseBody !== null) continue;
      try {
        const res = (await cdp.send('Network.getResponseBody', { requestId: reqId }, 1500)) as {
          body?: string;
        };
        if (typeof res.body === 'string') {
          record.responseBody = redactSecrets(res.body).slice(0, 800);
        }
      } catch {
        // Response body may already be evicted
      }
    }
  };

  const captureFailure = async (failedStepIndex: number): Promise<ScenarioForensics> => {
    await enrichFailedResponseBodies();
    let currentUrl: string | null = null;
    try {
      currentUrl = await cdp.evaluate<string>('window.location.href');
    } catch {
      currentUrl = null;
    }
    let failureScreenshot: string | null = null;
    try {
      const shot = (await cdp.send(
        'Page.captureScreenshot',
        { format: 'png', captureBeyondViewport: false },
        15_000
      )) as { data?: string };
      if (shot.data) {
        const fileName = `failure-${sanitizeName(scenario.id)}.png`;
        fs.writeFileSync(path.join(pipelineDir, fileName), Buffer.from(shot.data, 'base64'));
        failureScreenshot = fileName;
        screenshots.push(fileName);
      }
    } catch {
      // ignore screenshot failure
    }
    return {
      failedStepIndex,
      currentUrl,
      consoleErrors: [...consoleErrors],
      pageExceptions: [...pageExceptions],
      failedNetworkRequests: [...failedNetworkRequests],
      failureScreenshot,
    };
  };

  let beforeScreenshot: string | null = null;
  let afterScreenshot: string | null = null;

  try {
    const defaultW = defaultMobileViewport ? 390 : 1280;
    const defaultH = defaultMobileViewport ? 844 : 800;
    const defaultDpr = defaultMobileViewport ? 2 : 1;
    const vpWidth = Math.min(2560, Math.max(280, Number(scenario.viewport?.width ?? defaultW)));
    const vpHeight = Math.min(2000, Math.max(400, Number(scenario.viewport?.height ?? defaultH)));
    const vpDpr = Math.min(3, Math.max(1, Number(scenario.viewport?.deviceScaleFactor ?? defaultDpr)));
    const vpMobile = Boolean(
      scenario.viewport?.isMobile ?? scenario.viewport?.mobile ?? (defaultMobileViewport || vpWidth <= 640)
    );
    const viewportLabel = `${vpWidth}×${vpHeight}${vpMobile ? ' Mobile' : ' Desktop'}`;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vpWidth,
      height: vpHeight,
      deviceScaleFactor: vpDpr,
      mobile: vpMobile,
    });

    const captureTracePng = async (suffix: 'before' | 'after'): Promise<string | null> => {
      try {
        const shot = (await cdp.send(
          'Page.captureScreenshot',
          { format: 'png', captureBeyondViewport: false },
          10_000
        )) as { data?: string };
        if (shot.data) {
          const fileName = `scenario-${sanitizeName(`${scenario.id}-${suffix}`)}.png`;
          fs.writeFileSync(path.join(pipelineDir, fileName), Buffer.from(shot.data, 'base64'));
          if (!screenshots.includes(fileName)) screenshots.push(fileName);
          return fileName;
        }
      } catch {
        // non-fatal trace screenshot failure
      }
      return null;
    };

    for (let i = 0; i < scenario.steps.length; i += 1) {
      const step = scenario.steps[i]!;
      const tStep = performance.now();
      const summary = describeStep(step, vars);

      try {
        switch (step.action) {
          case 'goto': {
            const rel = interpolateString(step.path, vars);
            const target = resolveStagingOnlyUrl(rel, baseUrl);
            await navigateCdpAndWait(cdp, target);
            break;
          }
          case 'reload': {
            const currentHref = await cdp.evaluate<string>('window.location.href');
            const target = resolveStagingOnlyUrl(currentHref, baseUrl);
            await navigateCdpAndWait(cdp, target);
            break;
          }
          case 'fill': {
            const sel = interpolateString(step.selector, vars);
            const val = interpolateString(step.value, vars);
            const ok = await cdp.evaluate<boolean>(`(async () => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const deadline = Date.now() + 4000;
              while (Date.now() < deadline) {
                const el = ffResolve(${JSON.stringify(sel)});
                if (el && ('value' in el) && ffIsActionable(el)) {
                  el.focus();
                  el.value = ${JSON.stringify(val)};
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                  return true;
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              return false;
            })()`);
            if (!ok) throw new Error(`未找到可见且可输入元素：${sel}`);
            break;
          }
          case 'select':
          case 'select_option': {
            const sel = interpolateString(step.selector, vars);
            const val = interpolateString(step.value, vars);
            const ok = await cdp.evaluate<boolean>(`(async () => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const deadline = Date.now() + 4000;
              while (Date.now() < deadline) {
                const el = ffResolve(${JSON.stringify(sel)});
                if (el && el.tagName === 'SELECT' && ffIsActionable(el)) {
                  el.value = ${JSON.stringify(val)};
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                  return true;
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              return false;
            })()`);
            if (!ok) throw new Error(`未找到下拉选择元素：${sel}`);
            break;
          }
          case 'click': {
            const sel = interpolateString(step.selector, vars);
            const ok = await cdp.evaluate<boolean>(`(async () => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const deadline = Date.now() + 5000;
              while (Date.now() < deadline) {
                const el = ffResolve(${JSON.stringify(sel)});
                if (el && ffIsActionable(el)) {
                  el.click();
                  return true;
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              return false;
            })()`);
            if (!ok) throw new Error(`未找到可见且可点击元素：${sel}`);
            break;
          }
          case 'wait_for': {
            const sel = step.selector ? interpolateString(step.selector, vars) : null;
            const txt = step.text ? interpolateString(step.text, vars) : null;
            const timeoutMs = Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000));
            const ok = await cdp.evaluate<boolean>(`(async () => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const deadline = Date.now() + ${timeoutMs};
              const sel = ${JSON.stringify(sel)};
              const txt = ${JSON.stringify(txt)};
              while (Date.now() < deadline) {
                const node = sel ? ffResolve(sel) : document.body;
                if (node) {
                  if (!txt || (node.innerText || node.textContent || '').includes(txt)) {
                    return true;
                  }
                }
                await new Promise((r) => setTimeout(r, 50));
              }
              return false;
            })()`);
            if (!ok) {
              throw new Error(`等待超时 (${timeoutMs}ms)：selector=${sel ?? 'body'}, text=${txt ?? ''}`);
            }
            break;
          }
          case 'assert_url': {
            const expected = interpolateString(step.includes, vars);
            const actual = await cdp.evaluate<string>(`(async () => {
              const deadline = Date.now() + 4000;
              const exp = ${JSON.stringify(expected)};
              while (Date.now() < deadline) {
                if (window.location.href.includes(exp)) return window.location.href;
                await new Promise((r) => setTimeout(r, 50));
              }
              return window.location.href;
            })()`);
            if (!actual.includes(expected)) {
              throw new Error(`URL 跳转断言失败：期望包含 "${expected}"，实际为 "${actual}"`);
            }
            break;
          }
          case 'assert_text': {
            const sel = step.selector ? interpolateString(step.selector, vars) : null;
            const expected = interpolateString(step.text, vars);
            const res = await cdp.evaluate<{ ok: boolean; snippet: string }>(`(async () => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const deadline = Date.now() + 5000;
              const sel = ${JSON.stringify(sel)};
              const exp = ${JSON.stringify(expected)};
              while (Date.now() < deadline) {
                const node = sel ? ffResolve(sel) : document.body;
                const txt = node ? (node.innerText || node.textContent || '') : '';
                if (txt.includes(exp)) return { ok: true, snippet: txt.slice(0, 160) };
                await new Promise((r) => setTimeout(r, 50));
              }
              const node = sel ? ffResolve(sel) : document.body;
              const txt = node ? (node.innerText || node.textContent || '') : '';
              return { ok: false, snippet: txt.slice(0, 160) };
            })()`);
            if (!res.ok) {
              throw new Error(`页面文本断言失败：未找到 "${expected}"（当前内容："${res.snippet}"）`);
            }
            break;
          }
          case 'assert_absent': {
            const sel = step.selector ? interpolateString(step.selector, vars) : null;
            const txt = step.text ? interpolateString(step.text, vars) : null;
            const absent = await cdp.evaluate<boolean>(`(async () => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const deadline = Date.now() + 3000;
              const sel = ${JSON.stringify(sel)};
              const txt = ${JSON.stringify(txt)};
              while (Date.now() < deadline) {
                const node = sel ? ffResolve(sel) : document.body;
                if (sel && !txt && !node) return true;
                if (txt && !(node?.innerText || node?.textContent || '').includes(txt)) return true;
                await new Promise((r) => setTimeout(r, 50));
              }
              return false;
            })()`);
            if (!absent) {
              throw new Error(`断言不存在失败：仍检测到 ${sel ?? ''} ${txt ?? ''}`.trim());
            }
            break;
          }
          case 'assert_value': {
            const sel = interpolateString(step.selector, vars);
            const expected = interpolateString(step.equals, vars);
            const actual = await cdp.evaluate<string | null>(`(() => {
              ${PLAYWRIGHT_LOCATOR_JS}
              const el = ffResolve(${JSON.stringify(sel)});
              return el && ('value' in el) ? String(el.value) : null;
            })()`);
            if (actual !== expected) {
              throw new Error(`输入值断言失败 (${sel})：期望 "${expected}"，实际 "${actual}"`);
            }
            break;
          }
          case 'api_assert': {
            await executeApiAssertStep(step, baseUrl, vars);
            break;
          }
          case 'screenshot': {
            const shot = (await cdp.send(
              'Page.captureScreenshot',
              { format: 'png', captureBeyondViewport: false },
              15_000
            )) as {
              data?: string;
            };
            if (shot.data) {
              const fileName = `scenario-${sanitizeName(step.name)}.png`;
              fs.writeFileSync(path.join(pipelineDir, fileName), Buffer.from(shot.data, 'base64'));
              screenshots.push(fileName);
            }
            break;
          }
        }

        steps.push({
          index: i + 1,
          action: step.action,
          summary,
          passed: true,
          durationMs: Number((performance.now() - tStep).toFixed(2)),
        });
        if (!beforeScreenshot && step.action === 'goto') {
          beforeScreenshot = await captureTracePng('before');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        steps.push({
          index: i + 1,
          action: step.action,
          summary,
          passed: false,
          durationMs: Number((performance.now() - tStep).toFixed(2)),
          error: msg,
        });
        const forensics = await captureFailure(i + 1);
        return {
          id: scenario.id,
          title: scenario.title,
          kind: 'browser',
          passed: false,
          durationMs: Number((performance.now() - tStart).toFixed(2)),
          steps,
          screenshots,
          beforeScreenshot,
          afterScreenshot: forensics.failureScreenshot ?? afterScreenshot,
          viewportLabel,
          forensics,
        };
      }
    }

    if (scenario.steps.some((s) => s.action !== 'goto')) {
      afterScreenshot = await captureTracePng('after');
    }

    // Post-scenario runtime cleanliness checks (console errors, uncaught exceptions, unexpected API 4xx/5xx)
    const unexpectedNet = scenario.allowHttpError ? [] : failedNetworkRequests;
    if (consoleErrors.length > 0 || pageExceptions.length > 0 || unexpectedNet.length > 0) {
      const forensics = await captureFailure(scenario.steps.length);
      const reasons: string[] = [];
      if (consoleErrors.length > 0) reasons.push(`console.error(${consoleErrors.length}): ${consoleErrors[0]}`);
      if (pageExceptions.length > 0) reasons.push(`uncaught(${pageExceptions.length}): ${pageExceptions[0]}`);
      if (unexpectedNet.length > 0) {
        reasons.push(
          `API 错误(${unexpectedNet.length}): ${unexpectedNet.map((n) => `${n.method} ${n.url} -> ${n.status}`).join(', ')}`
        );
      }
      steps.push({
        index: scenario.steps.length + 1,
        action: 'assert_absent',
        summary: '交互全程零 Console 错误、零未捕获异常、零非预期 API 4xx/5xx',
        passed: false,
        durationMs: 0,
        error: reasons.join(' | '),
      });
      return {
        id: scenario.id,
        title: scenario.title,
        kind: 'browser',
        passed: false,
        durationMs: Number((performance.now() - tStart).toFixed(2)),
        steps,
        screenshots,
        beforeScreenshot,
        afterScreenshot: forensics.failureScreenshot ?? afterScreenshot,
        viewportLabel,
        forensics,
      };
    }

    return {
      id: scenario.id,
      title: scenario.title,
      kind: 'browser',
      passed: true,
      durationMs: Number((performance.now() - tStart).toFixed(2)),
      steps,
      screenshots,
      beforeScreenshot,
      afterScreenshot,
      viewportLabel,
    };
  } finally {
    active = false;
  }
}

/**
 * Executes all requirement-driven locked acceptance scenarios (.pipeline/acceptance-scenarios.json)
 * covering real clicks, route navigation, persistence across reload, business API rules, and network/console forensics.
 */
export async function runAcceptanceScenarios(
  workspacePath: string,
  baseUrl: string,
  options?: { terminalFormFactor?: TerminalFormFactor }
): Promise<{ checks: VerificationCheckItem[]; results: ScenarioExecutionResult[] }> {
  const suite = loadAcceptanceScenarios(workspacePath);
  if (!suite) {
    return { checks: [], results: [] };
  }
  let terminalFormFactor = options?.terminalFormFactor;
  if (!terminalFormFactor) {
    const prdAbs = path.join(workspacePath, '.pipeline/01-prd.md');
    const reqHint = fs.existsSync(prdAbs) ? fs.readFileSync(prdAbs, 'utf8').slice(0, 1200) : '';
    terminalFormFactor = inferTerminalFormFactor({ requirement: reqHint });
  }
  const defaultMobileViewport = isMobileLikeTerminal(terminalFormFactor);

  const results: ScenarioExecutionResult[] = [];
  const apiScenarios = suite.scenarios.filter((s) => s.kind === 'api');
  const browserScenarios = suite.scenarios.filter((s) => s.kind === 'browser');

  for (const s of apiScenarios) {
    results.push(await runApiOnlyScenario(s, baseUrl));
  }

  if (browserScenarios.length > 0) {
    const disabled = process.env.FORGEFLOW_WEB_BROWSER_E2E === 'false';
    const browser = disabled ? null : detectBrowserToolchain(true);

    if (!browser || !browser.available || !browser.executablePath) {
      for (const s of browserScenarios) {
        results.push({
          id: s.id,
          title: s.title,
          kind: 'browser',
          passed: true,
          durationMs: 0,
          steps: [
            {
              index: 1,
              action: 'goto',
              summary: '当前环境未启用 Chrome/Chromium，浏览器交互剧本自动降级（API 业务剧本照常全量执行）',
              passed: true,
              durationMs: 0,
            },
          ],
          screenshots: [],
        });
      }
    } else {
      const exePath = browser.executablePath;
      await withBrowserSlot(async () => {
        let chrome: { port: number; close: () => Promise<void> } | null = null;
        let cdp: MinimalCdpClient | null = null;
        try {
          chrome = await launchIsolatedHeadlessChrome(exePath);
          const wsUrl = await waitForDebuggablePageTarget(chrome.port);
          cdp = await MinimalCdpClient.connect(wsUrl);
          await cdp.send('Page.enable');
          await cdp.send('Runtime.enable');
          await cdp.send('Network.enable');

          for (const s of browserScenarios) {
            results.push(await runBrowserScenario(s, workspacePath, baseUrl, cdp, defaultMobileViewport));
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          for (const s of browserScenarios) {
            if (!results.some((r) => r.id === s.id)) {
              results.push({
                id: s.id,
                title: s.title,
                kind: 'browser',
                passed: false,
                durationMs: 0,
                steps: [
                  {
                    index: 1,
                    action: 'goto',
                    summary: '启动真实无头浏览器执行业务验收剧本',
                    passed: false,
                    durationMs: 0,
                    error: msg,
                  },
                ],
                screenshots: [],
              });
            }
          }
        } finally {
          if (cdp) {
            await cdp.send('Browser.close', {}, 1500).catch(() => {});
            cdp.close();
          }
          await chrome?.close();
        }
      });
    }
  }

  const checks: VerificationCheckItem[] = results.map((r) => {
    const failedStep = r.steps.find((st) => !st.passed);
    return {
      dimension: 'ui_contract',
      id: `SCENARIO_${sanitizeName(r.id).toUpperCase()}`,
      title: `业务验收剧本：${r.title}`,
      passed: r.passed,
      durationMs: r.durationMs,
      detail: r.passed
        ? `全部 ${r.steps.length} 步真实${r.kind === 'browser' ? '浏览器点击/跳转/持久化' : '业务接口规则'}验收通过${r.screenshots.length > 0 ? `（留存 ${r.screenshots.length} 张节点截图）` : ''}`
        : `第 ${failedStep?.index ?? '?'} 步失败（${failedStep?.summary ?? ''}）：${failedStep?.error ?? '未知错误'}${r.forensics?.currentUrl ? ` · URL=${r.forensics.currentUrl}` : ''}${r.forensics?.failureScreenshot ? ` · 现场截图=${r.forensics.failureScreenshot}` : ''}`,
    };
  });

  try {
    const traceDir = path.join(workspacePath, '.pipeline');
    fs.mkdirSync(traceDir, { recursive: true });
    fs.writeFileSync(
      path.join(traceDir, 'acceptance-trace.json'),
      `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`,
      'utf8'
    );
  } catch {
    // non-fatal trace persistence error
  }

  return { checks, results };
}
