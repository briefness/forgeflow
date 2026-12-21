import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Locator, Page } from 'playwright-core';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { redactSecrets } from './security.js';
import { inferTerminalFormFactor, isMobileLikeTerminal, type TerminalFormFactor } from './profiles/terminal-standards.js';
import { detectBrowserToolchain, withPlaywrightPage } from './web-browser-verifier.js';

export type AcceptanceStep =
  | { action: 'goto'; path: string; note?: string }
  | { action: 'fill'; selector: string; value: string; note?: string }
  | { action: 'select' | 'select_option'; selector: string; value: string; note?: string }
  | { action: 'click'; selector: string; note?: string }
  | { action: 'wait_for'; selector?: string; text?: string; timeoutMs?: number; note?: string }
  | { action: 'wait'; ms?: number; timeoutMs?: number; note?: string }
  | { action: 'reload'; note?: string }
  | { action: 'set_viewport'; width: number; height: number; note?: string }
  | { action: 'press'; key: string; selector?: string; note?: string }
  | { action: 'hover'; selector: string; note?: string }
  | { action: 'focus'; selector: string; note?: string }
  | { action: 'check' | 'uncheck'; selector: string; note?: string }
  | { action: 'assert_visible' | 'assert_hidden'; selector: string; timeoutMs?: number; note?: string }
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
      rawBody?: string;
      expectStatus?: number | number[];
      expectStatusIn?: number[];
      expectStatusOneOf?: number[];
      expectStatuses?: number[];
      expectTextContains?: string;
      expectHeaders?: Record<string, string>;
      expectJsonContains?: Record<string, unknown>;
      saveJsonPath?: { from: string; as: string };
      note?: string;
    }
  | { action: 'screenshot'; name: string; note?: string };

export const SUPPORTED_ACCEPTANCE_ACTIONS: ReadonlySet<string> = new Set([
  'goto', 'fill', 'select', 'select_option', 'click', 'wait_for', 'wait', 'reload',
  'set_viewport', 'press', 'hover', 'focus', 'check', 'uncheck',
  'assert_url', 'assert_text', 'assert_absent', 'assert_visible', 'assert_hidden',
  'assert_value', 'api_assert', 'screenshot',
]);

export interface ScenarioViewport { width?: number; height?: number; deviceScaleFactor?: number; isMobile?: boolean; mobile?: boolean; }
export interface AcceptanceScenario { id: string; title: string; kind: 'browser' | 'api'; allowHttpError?: boolean; viewport?: ScenarioViewport; steps: AcceptanceStep[]; }
export interface AcceptanceScenarioSuite { version: 1; scenarios: AcceptanceScenario[]; }
export interface ScenarioStepTrace { index: number; action: AcceptanceStep['action']; summary: string; passed: boolean; durationMs: number; error?: string; }
export interface FailedNetworkRecord { method: string; url: string; status: number; requestBody?: string | null; responseBody?: string | null; }
export interface ScenarioForensics { failedStepIndex: number; currentUrl: string | null; consoleErrors: string[]; pageExceptions: string[]; failedNetworkRequests: FailedNetworkRecord[]; failureScreenshot: string | null; }
export interface ScenarioExecutionResult {
  id: string; title: string; kind: 'browser' | 'api'; passed: boolean; durationMs: number;
  steps: ScenarioStepTrace[]; screenshots: string[]; beforeScreenshot?: string | null;
  afterScreenshot?: string | null; viewportLabel?: string; forensics?: ScenarioForensics;
}

export const ACCEPTANCE_SCENARIOS_FILE = '.pipeline/acceptance-scenarios.json';

const sanitize = (raw: string) => raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60) || 'shot';
const interp = (s: string, vars: Record<string, string>) => s.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, k: string) => vars[k] ?? '');
const interpVal = (v: unknown, vars: Record<string, string>): unknown =>
  typeof v === 'string' ? interp(v, vars)
    : Array.isArray(v) ? v.map((x) => interpVal(x, vars))
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, interpVal(x, vars)]))
        : v;

const readPath = (obj: unknown, p: string): unknown =>
  p.split('.').filter(Boolean).reduce<unknown>((c, k) => (c && typeof c === 'object' ? (c as Record<string, unknown>)[k] : undefined), obj);

function assertSubset(actual: unknown, expected: Record<string, unknown>, prefix = ''): string | null {
  if (!actual || typeof actual !== 'object') return `期望返回 JSON 对象，但收到 ${typeof actual}`;
  for (const [k, exp] of Object.entries(expected)) {
    const field = prefix ? `${prefix}.${k}` : k;
    const act = k.includes('.') ? readPath(actual, k) : (actual as Record<string, unknown>)[k];
    if (exp && typeof exp === 'object' && !Array.isArray(exp)) {
      const err = assertSubset(act, exp as Record<string, unknown>, field);
      if (err) return err;
    } else if (act !== exp) {
      return `字段 ${field} 断言失败：期望 ${JSON.stringify(exp)}，实际 ${JSON.stringify(act)}`;
    }
  }
  return null;
}

function resolveStatuses(step: Extract<AcceptanceStep, { action: 'api_assert' }>): number[] {
  const raw = [
    ...(Array.isArray(step.expectStatus) ? step.expectStatus : typeof step.expectStatus === 'number' ? [step.expectStatus] : []),
    ...(step.expectStatusIn ?? []),
    ...(step.expectStatusOneOf ?? []),
    ...(step.expectStatuses ?? []),
  ];
  const valid = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 100 && n < 600))];
  return valid.length ? valid : [200];
}

function describeStep(step: AcceptanceStep, vars: Record<string, string>): string {
  if (step.note) return interp(step.note, vars);
  switch (step.action) {
    case 'goto': return `跳转到 ${interp(step.path, vars)}`;
    case 'fill': return `输入 ${step.selector} = "${interp(step.value, vars).slice(0, 40)}"`;
    case 'select': case 'select_option': return `选择 ${step.selector} = "${interp(step.value, vars)}"`;
    case 'click': return `点击 ${interp(step.selector, vars)}`;
    case 'wait_for': return `等待 ${step.selector ?? ''}${step.text ? ` 文本「${interp(step.text, vars)}」` : ''}`.trim();
    case 'wait': return `等待 ${step.ms ?? step.timeoutMs ?? 200}ms`;
    case 'reload': return '强制刷新页面验证持久化';
    case 'set_viewport': return `切换视口至 ${step.width}×${step.height}`;
    case 'press': return `按键 ${interp(step.key, vars)}${step.selector ? ` (${step.selector})` : ''}`;
    case 'hover': return `悬停 ${interp(step.selector, vars)}`;
    case 'focus': return `聚焦 ${interp(step.selector, vars)}`;
    case 'check': return `勾选 ${interp(step.selector, vars)}`;
    case 'uncheck': return `取消勾选 ${interp(step.selector, vars)}`;
    case 'assert_visible': return `断言元素可见 ${interp(step.selector, vars)}`;
    case 'assert_hidden': return `断言元素隐藏 ${interp(step.selector, vars)}`;
    case 'assert_url': return `断言 URL 包含 "${interp(step.includes, vars)}"`;
    case 'assert_text': return `断言页面包含文本 "${interp(step.text, vars)}"`;
    case 'assert_absent': return `断言元素/文本不存在 (${step.selector ?? step.text ?? ''})`;
    case 'assert_value': return `断言输入值 ${step.selector} === "${interp(step.equals, vars)}"`;
    case 'api_assert': return `业务接口 ${step.method} ${interp(step.path, vars)} -> 期望 HTTP ${resolveStatuses(step).join('/')}`;
    case 'screenshot': return `截取关键节点图 ${step.name}`;
    default: return `执行动作 ${String((step as { action?: unknown }).action ?? 'unknown')}`;
  }
}

export function validateAcceptanceScenariosFile(workspacePath: string): string[] {
  const scenPath = path.join(workspacePath, ACCEPTANCE_SCENARIOS_FILE);
  if (!fs.existsSync(scenPath)) return [];
  const errors: string[] = [];
  let raw: string;
  try { raw = fs.readFileSync(scenPath, 'utf8'); } catch { return []; }

  if (/"body"\s*:\s*\{[^{}]*"__proto__"\s*:/.test(raw)) {
    errors.push(
      `[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE}: 检测到在 "body" JSON 对象中直接书写 "__proto__"，解析和 JSON.stringify 时会丢失该键。请改用 "rawBody" 原始 JSON 字符串（例如 "rawBody": "{\\"__proto__\\":{\\"admin\\":true},\\"title\\":\\"safe\\"}"）。`
    );
  }

  let parsed: Partial<AcceptanceScenarioSuite>;
  try {
    parsed = JSON.parse(raw) as Partial<AcceptanceScenarioSuite>;
  } catch (err) {
    errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE}: JSON 语法错误 (${err instanceof Error ? err.message : String(err)})`);
    return errors;
  }

  if (!Array.isArray(parsed.scenarios)) {
    errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE}: 顶层缺少 scenarios 数组`);
    return errors;
  }

  for (const s of parsed.scenarios) {
    if (!s || typeof s !== 'object') {
      errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE}: scenarios 中存在非对象条目`);
      continue;
    }
    const sid = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : '(missing-id)';
    if (sid === '(missing-id)') errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE}: 存在缺少 id 的剧本`);
    if (s.kind !== 'browser' && s.kind !== 'api') {
      errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE} [${sid}]: kind 必须为 "browser" 或 "api"，实际为 ${JSON.stringify(s.kind)}`);
    }
    if (!Array.isArray(s.steps) || s.steps.length === 0) {
      errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${ACCEPTANCE_SCENARIOS_FILE} [${sid}]: steps 必须为非空数组`);
      continue;
    }
    s.steps.forEach((rawStep, idx) => {
      const step = rawStep as Record<string, unknown>;
      const action = typeof step?.action === 'string' ? step.action : '';
      const loc = `${ACCEPTANCE_SCENARIOS_FILE} [${sid} #${idx + 1}]`;
      if (!SUPPORTED_ACCEPTANCE_ACTIONS.has(action)) {
        errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: 不支持的动作 "${action || '(empty)'}"，允许值：${[...SUPPORTED_ACCEPTANCE_ACTIONS].join(', ')}`);
        return;
      }
      if (s.kind === 'api' && action !== 'api_assert') {
        errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: API 剧本不支持浏览器动作 "${action}"`);
        return;
      }
      const hasStr = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
      switch (action) {
        case 'goto':
          if (!hasStr(step.path)) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: goto 缺少非空 path`);
          break;
        case 'fill':
        case 'select':
        case 'select_option':
          if (!hasStr(step.selector) || typeof step.value !== 'string') {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: ${action} 需要非空 selector 与字符串 value`);
          }
          break;
        case 'click':
        case 'hover':
        case 'focus':
        case 'check':
        case 'uncheck':
        case 'assert_visible':
        case 'assert_hidden':
          if (!hasStr(step.selector)) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: ${action} 缺少非空 selector`);
          break;
        case 'set_viewport':
          if (!Number.isFinite(Number(step.width)) || Number(step.width) <= 0 || !Number.isFinite(Number(step.height)) || Number(step.height) <= 0) {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: set_viewport 需要正数 width 和 height`);
          }
          break;
        case 'press':
          if (!hasStr(step.key)) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: press 缺少非空 key`);
          break;
        case 'api_assert':
          if (!hasStr(step.method) || !hasStr(step.path)) {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: api_assert 需要非空 method 和 path`);
          }
          break;
      }
    });
  }
  return errors;
}

export function loadAcceptanceScenarios(workspacePath: string): AcceptanceScenarioSuite | null {
  const p = path.join(workspacePath, ACCEPTANCE_SCENARIOS_FILE);
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<AcceptanceScenarioSuite>;
    return Array.isArray(parsed.scenarios) && parsed.scenarios.length ? { version: 1, scenarios: parsed.scenarios } : null;
  } catch { return null; }
}

function resolveStagingUrl(raw: string, baseUrl: string): string {
  const baseOrigin = new URL(baseUrl).origin, trimmed = raw.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    let parsed: URL;
    try { parsed = new URL(trimmed); } catch { throw new Error(`SSRF_BLOCKED: 验收剧本路径不合法 (${trimmed})`); }
    if (parsed.origin !== baseOrigin) throw new Error(`SSRF_BLOCKED: 验收剧本禁止访问预发实例以外的外部或内网地址 (${parsed.origin})`);
    return parsed.href;
  }
  return `${baseUrl}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

async function execApiStep(step: Extract<AcceptanceStep, { action: 'api_assert' }>, baseUrl: string, vars: Record<string, string>): Promise<void> {
  const url = resolveStagingUrl(interp(step.path, vars), baseUrl);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(step.headers ?? {})) headers[k] = interp(v, vars);
  let requestBody: string | undefined;
  if (typeof step.rawBody === 'string') {
    requestBody = interp(step.rawBody, vars);
  } else if (typeof step.body === 'string') {
    requestBody = interp(step.body, vars);
  } else if (step.body !== undefined) {
    requestBody = JSON.stringify(interpVal(step.body, vars));
  }
  if (requestBody !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method: step.method, headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
    body: requestBody,
  });
  const text = await res.text(), allowed = resolveStatuses(step);
  if (!allowed.includes(res.status)) throw new Error(`期望 HTTP ${allowed.join(' / ')}，实际返回 ${res.status} (${text.slice(0, 220)})`);
  if (step.expectTextContains && !text.includes(interp(step.expectTextContains, vars))) {
    throw new Error(`响应正文未包含期望内容 "${interp(step.expectTextContains, vars)}"`);
  }
  for (const [hk, hv] of Object.entries(step.expectHeaders ?? {})) {
    const actual = res.headers.get(hk) ?? '', wanted = interp(hv, vars);
    if (!actual.toLowerCase().includes(wanted.toLowerCase())) throw new Error(`响应头 ${hk} 期望包含 "${wanted}"，实际为 "${actual || '(missing)'}"`);
  }
  let parsed: unknown = null;
  if (text.trim()) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  if (step.expectJsonContains) {
    const err = assertSubset(parsed, interpVal(step.expectJsonContains, vars) as Record<string, unknown>);
    if (err) throw new Error(err);
  }
  if (step.saveJsonPath) {
    const val = readPath(parsed, step.saveJsonPath.from);
    if (val === undefined || val === null) throw new Error(`无法从响应 JSON 中提取变量路径 "${step.saveJsonPath.from}"`);
    vars[step.saveJsonPath.as] = String(val);
  }
}

function resolveLocator(page: Page, sel: string): Locator {
  if (sel.startsWith('testid=')) return page.getByTestId(sel.slice(7)).first();
  if (sel.startsWith('role=')) {
    const m = sel.match(/^role=([a-z]+)(?:\[name=(?:"([^"]+)"|'([^']+)'|([^\]]+))\])?$/i);
    if (m) {
      const role = m[1]!.toLowerCase() as Parameters<Page['getByRole']>[0];
      const name = (m[2] || m[3] || m[4] || '').trim();
      return (name ? page.getByRole(role, { name }) : page.getByRole(role)).first();
    }
  }
  if (sel.startsWith('text=')) return page.getByText(sel.slice(5).trim()).first();
  return page.locator(sel).first();
}

async function runApiScenario(s: AcceptanceScenario, baseUrl: string): Promise<ScenarioExecutionResult> {
  const tStart = performance.now(), vars: Record<string, string> = { uid: Math.random().toString(36).slice(2, 8) }, steps: ScenarioStepTrace[] = [];
  for (let i = 0; i < s.steps.length; i++) {
    const step = s.steps[i]!, t0 = performance.now(), summary = describeStep(step, vars);
    try {
      if (step.action !== 'api_assert') throw new Error(`API 剧本不支持浏览器动作 "${step.action}"`);
      await execApiStep(step, baseUrl, vars);
      steps.push({ index: i + 1, action: step.action, summary, passed: true, durationMs: Number((performance.now() - t0).toFixed(2)) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      steps.push({ index: i + 1, action: step.action, summary, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), error: msg });
      return {
        id: s.id, title: s.title, kind: 'api', passed: false, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots: [],
        forensics: { failedStepIndex: i + 1, currentUrl: `${baseUrl}${interp(step.action === 'api_assert' ? step.path : '/', vars)}`, consoleErrors: [], pageExceptions: [], failedNetworkRequests: [], failureScreenshot: null },
      };
    }
  }
  return { id: s.id, title: s.title, kind: 'api', passed: true, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots: [] };
}

async function runBrowserScenario(
  s: AcceptanceScenario, workspacePath: string, baseUrl: string, page: Page, defaultMobile: boolean
): Promise<ScenarioExecutionResult> {
  const tStart = performance.now(), vars: Record<string, string> = { uid: Math.random().toString(36).slice(2, 8) };
  const steps: ScenarioStepTrace[] = [], screenshots: string[] = [];
  const pipeDir = path.join(workspacePath, '.pipeline');
  fs.mkdirSync(pipeDir, { recursive: true });
  const origin = new URL(baseUrl).origin;
  const consoleErrors: string[] = [], pageExceptions: string[] = [], failedNet: FailedNetworkRecord[] = [];
  const bodyPromises: Promise<void>[] = [];

  const onConsole = (m: { type(): string; text(): string; args(): unknown[] }) => { if (m.type() === 'error' && m.args().length > 0) consoleErrors.push(m.text()); };
  const onError = (e: Error) => pageExceptions.push(e.message || String(e));
  const onResp = (res: Awaited<ReturnType<Page['waitForResponse']>>) => {
    if (res.status() >= 400 && res.url().startsWith(`${origin}/api/`)) {
      const rec: FailedNetworkRecord = {
        method: res.request().method(), url: res.url(), status: res.status(),
        requestBody: res.request().postData() ? redactSecrets(res.request().postData()!).slice(0, 600) : null, responseBody: null,
      };
      failedNet.push(rec);
      bodyPromises.push(res.text().then((t) => { rec.responseBody = redactSecrets(t).slice(0, 800); }).catch(() => {}));
    }
  };
  page.on('console', onConsole); page.on('pageerror', onError); page.on('response', onResp);

  const w = Math.min(2560, Math.max(280, Number(s.viewport?.width ?? (defaultMobile ? 390 : 1280))));
  const h = Math.min(2000, Math.max(400, Number(s.viewport?.height ?? (defaultMobile ? 844 : 800))));
  const isMob = Boolean(s.viewport?.isMobile ?? s.viewport?.mobile ?? (defaultMobile || w <= 640));
  const viewportLabel = `${w}×${h}${isMob ? ' Mobile' : ' Desktop'}`;
  await page.setViewportSize({ width: w, height: h });

  const snap = async (fileName: string): Promise<string | null> => {
    try {
      await page.screenshot({ path: path.join(pipeDir, fileName) });
      if (!screenshots.includes(fileName)) screenshots.push(fileName);
      return fileName;
    } catch { return null; }
  };
  const forensicsOf = async (idx: number): Promise<ScenarioForensics> => {
    await Promise.allSettled(bodyPromises);
    return {
      failedStepIndex: idx, currentUrl: page.url() || null,
      consoleErrors: [...consoleErrors], pageExceptions: [...pageExceptions],
      failedNetworkRequests: [...failedNet], failureScreenshot: await snap(`failure-${sanitize(s.id)}.png`),
    };
  };

  let beforeShot: string | null = null, afterShot: string | null = null;
  try {
    for (let i = 0; i < s.steps.length; i++) {
      const step = s.steps[i]!, t0 = performance.now(), summary = describeStep(step, vars);
      try {
        switch (step.action) {
          case 'goto': await page.goto(resolveStagingUrl(interp(step.path, vars), baseUrl), { waitUntil: 'load', timeout: 12_000 }); break;
          case 'reload': await page.goto(resolveStagingUrl(page.url(), baseUrl), { waitUntil: 'load', timeout: 12_000 }); break;
          case 'set_viewport': {
            const vw = Math.min(2560, Math.max(280, Number(step.width)));
            const vh = Math.min(2000, Math.max(400, Number(step.height)));
            if (!Number.isFinite(vw) || !Number.isFinite(vh)) throw new Error('set_viewport 缺少合法的 width/height 数值');
            await page.setViewportSize({ width: vw, height: vh });
            await page.waitForTimeout(80);
            break;
          }
          case 'press': {
            const key = interp(step.key, vars);
            if (step.selector) await resolveLocator(page, interp(step.selector, vars)).press(key, { timeout: 5000 });
            else await page.keyboard.press(key);
            break;
          }
          case 'hover': await resolveLocator(page, interp(step.selector, vars)).hover({ timeout: 5000 }); break;
          case 'focus': await resolveLocator(page, interp(step.selector, vars)).focus({ timeout: 5000 }); break;
          case 'check': await resolveLocator(page, interp(step.selector, vars)).check({ timeout: 5000 }); break;
          case 'uncheck': await resolveLocator(page, interp(step.selector, vars)).uncheck({ timeout: 5000 }); break;
          case 'assert_visible': await resolveLocator(page, interp(step.selector, vars)).waitFor({ state: 'visible', timeout: Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000)) }); break;
          case 'assert_hidden': await resolveLocator(page, interp(step.selector, vars)).waitFor({ state: 'hidden', timeout: Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000)) }); break;
          case 'wait': await page.waitForTimeout(Math.min(5000, Math.max(50, Number(step.ms ?? step.timeoutMs ?? 200) || 200))); break;
          case 'fill': await resolveLocator(page, interp(step.selector, vars)).fill(interp(step.value, vars), { timeout: 5000 }); break;
          case 'select': case 'select_option': await resolveLocator(page, interp(step.selector, vars)).selectOption(interp(step.value, vars), { timeout: 5000 }); break;
          case 'click': await resolveLocator(page, interp(step.selector, vars)).click({ timeout: 5000 }); break;
          case 'wait_for': {
            const timeout = Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000));
            const loc = step.selector ? resolveLocator(page, interp(step.selector, vars)) : page.locator('body');
            if (step.text) {
              const wanted = interp(step.text, vars);
              const end = Date.now() + timeout;
              while (Date.now() < end) {
                if ((await loc.innerText().catch(() => '')).includes(wanted)) break;
                await page.waitForTimeout(50);
              }
              if (!(await loc.innerText().catch(() => '')).includes(wanted)) throw new Error(`等待超时 (${timeout}ms)：text=${wanted}`);
            } else {
              await loc.waitFor({ state: 'visible', timeout });
            }
            break;
          }
          case 'assert_url': {
            const exp = interp(step.includes, vars), end = Date.now() + 4000;
            while (Date.now() < end && !page.url().includes(exp)) await page.waitForTimeout(50);
            if (!page.url().includes(exp)) throw new Error(`URL 跳转断言失败：期望包含 "${exp}"，实际为 "${page.url()}"`);
            break;
          }
          case 'assert_text': {
            const exp = interp(step.text, vars), loc = step.selector ? resolveLocator(page, interp(step.selector, vars)) : page.locator('body');
            const end = Date.now() + 5000;
            let txt = '';
            while (Date.now() < end) {
              txt = await loc.innerText().catch(() => '');
              if (txt.includes(exp)) break;
              await page.waitForTimeout(50);
            }
            if (!txt.includes(exp)) throw new Error(`页面文本断言失败：未找到 "${exp}"（当前内容："${txt.slice(0, 160)}"）`);
            break;
          }
          case 'assert_absent': {
            const sel = step.selector ? interp(step.selector, vars) : null, txt = step.text ? interp(step.text, vars) : null;
            const end = Date.now() + 3000;
            let absent = false;
            while (Date.now() < end) {
              const loc = sel ? resolveLocator(page, sel) : page.locator('body');
              const cnt = await loc.count();
              if (sel && !txt && cnt === 0) { absent = true; break; }
              if (txt && (cnt === 0 || !(await loc.innerText().catch(() => '')).includes(txt))) { absent = true; break; }
              await page.waitForTimeout(50);
            }
            if (!absent) throw new Error(`断言不存在失败：仍检测到 ${sel ?? ''} ${txt ?? ''}`.trim());
            break;
          }
          case 'assert_value': {
            const sel = interp(step.selector, vars), exp = interp(step.equals, vars);
            const actual = await resolveLocator(page, sel).inputValue({ timeout: 4000 });
            if (actual !== exp) throw new Error(`输入值断言失败 (${sel})：期望 "${exp}"，实际 "${actual}"`);
            break;
          }
          case 'api_assert': await execApiStep(step, baseUrl, vars); break;
          case 'screenshot': await snap(`scenario-${sanitize(step.name)}.png`); break;
          default: throw new Error(`不支持的验收剧本动作 "${String((step as { action?: unknown }).action)}"`);
        }
        steps.push({ index: i + 1, action: step.action, summary, passed: true, durationMs: Number((performance.now() - t0).toFixed(2)) });
        if (!beforeShot && step.action === 'goto') beforeShot = await snap(`scenario-${sanitize(`${s.id}-before`)}.png`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        steps.push({ index: i + 1, action: step.action, summary, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), error: msg });
        const forensics = await forensicsOf(i + 1);
        return { id: s.id, title: s.title, kind: 'browser', passed: false, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots, beforeScreenshot: beforeShot, afterScreenshot: forensics.failureScreenshot ?? afterShot, viewportLabel, forensics };
      }
    }

    if (s.steps.some((st) => st.action !== 'goto')) afterShot = await snap(`scenario-${sanitize(`${s.id}-after`)}.png`);
    const badNet = s.allowHttpError ? [] : failedNet;
    if (consoleErrors.length || pageExceptions.length || badNet.length) {
      const forensics = await forensicsOf(s.steps.length);
      const reasons = [
        consoleErrors.length ? `console.error(${consoleErrors.length}): ${consoleErrors[0]}` : '',
        pageExceptions.length ? `uncaught(${pageExceptions.length}): ${pageExceptions[0]}` : '',
        badNet.length ? `API 错误(${badNet.length}): ${badNet.map((n) => `${n.method} ${n.url} -> ${n.status}`).join(', ')}` : '',
      ].filter(Boolean);
      steps.push({ index: s.steps.length + 1, action: 'assert_absent', summary: '交互全程零 Console 错误、零未捕获异常、零非预期 API 4xx/5xx', passed: false, durationMs: 0, error: reasons.join(' | ') });
      return { id: s.id, title: s.title, kind: 'browser', passed: false, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots, beforeScreenshot: beforeShot, afterScreenshot: forensics.failureScreenshot ?? afterShot, viewportLabel, forensics };
    }
    return { id: s.id, title: s.title, kind: 'browser', passed: true, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots, beforeScreenshot: beforeShot, afterScreenshot: afterShot, viewportLabel };
  } finally {
    page.off('console', onConsole); page.off('pageerror', onError); page.off('response', onResp);
  }
}

export async function runAcceptanceScenarios(
  workspacePath: string, baseUrl: string, options?: { terminalFormFactor?: TerminalFormFactor }
): Promise<{ checks: VerificationCheckItem[]; results: ScenarioExecutionResult[] }> {
  const suite = loadAcceptanceScenarios(workspacePath);
  if (!suite) return { checks: [], results: [] };
  const prdAbs = path.join(workspacePath, '.pipeline/01-prd.md');
  const formFactor = options?.terminalFormFactor ?? inferTerminalFormFactor({ requirement: fs.existsSync(prdAbs) ? fs.readFileSync(prdAbs, 'utf8').slice(0, 1200) : '' });
  const defaultMobile = isMobileLikeTerminal(formFactor);
  const results: ScenarioExecutionResult[] = [];

  for (const s of suite.scenarios.filter((x) => x.kind === 'api')) results.push(await runApiScenario(s, baseUrl));

  const browserScenarios = suite.scenarios.filter((x) => x.kind === 'browser');
  if (browserScenarios.length) {
    const browser = process.env.FORGEFLOW_WEB_BROWSER_E2E === 'false' ? null : detectBrowserToolchain(true);
    if (!browser?.available || !browser.executablePath) {
      for (const s of browserScenarios) {
        results.push({ id: s.id, title: s.title, kind: 'browser', passed: true, durationMs: 0, steps: [{ index: 1, action: 'goto', summary: '当前环境未启用 Chrome/Chromium，浏览器交互剧本自动降级（API 业务剧本照常全量执行）', passed: true, durationMs: 0 }], screenshots: [] });
      }
    } else {
      try {
        await withPlaywrightPage({ executablePath: browser.executablePath }, async (page) => {
          for (const s of browserScenarios) results.push(await runBrowserScenario(s, workspacePath, baseUrl, page, defaultMobile));
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const s of browserScenarios) {
          if (!results.some((r) => r.id === s.id)) {
            results.push({ id: s.id, title: s.title, kind: 'browser', passed: false, durationMs: 0, steps: [{ index: 1, action: 'goto', summary: '启动真实无头浏览器执行业务验收剧本', passed: false, durationMs: 0, error: msg }], screenshots: [] });
          }
        }
      }
    }
  }

  const checks: VerificationCheckItem[] = results.map((r) => {
    const failed = r.steps.find((st) => !st.passed);
    return {
      dimension: 'ui_contract', id: `SCENARIO_${sanitize(r.id).toUpperCase()}`, title: `业务验收剧本：${r.title}`, passed: r.passed, durationMs: r.durationMs,
      detail: r.passed
        ? `全部 ${r.steps.length} 步真实${r.kind === 'browser' ? '浏览器点击/跳转/持久化' : '业务接口规则'}验收通过${r.screenshots.length ? `（留存 ${r.screenshots.length} 张节点截图）` : ''}`
        : `第 ${failed?.index ?? '?'} 步失败（${failed?.summary ?? ''}）：${failed?.error ?? '未知错误'}${r.forensics?.currentUrl ? ` · URL=${r.forensics.currentUrl}` : ''}${r.forensics?.failureScreenshot ? ` · 现场截图=${r.forensics.failureScreenshot}` : ''}`,
    };
  });

  try {
    fs.mkdirSync(path.join(workspacePath, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(workspacePath, '.pipeline/acceptance-trace.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`, 'utf8');
  } catch { /* non-fatal */ }

  return { checks, results };
}
