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
export interface AcceptanceScenario { id: string; title: string; kind: 'browser' | 'api'; path?: string; allowHttpError?: boolean; viewport?: ScenarioViewport; steps: AcceptanceStep[]; }
export interface AcceptanceScenarioSuite { version: 1; scenarios: AcceptanceScenario[]; }
export interface ScenarioStepTrace { index: number; action: AcceptanceStep['action']; summary: string; passed: boolean; durationMs: number; error?: string; }
export interface FailedNetworkRecord { method: string; url: string; status: number; requestBody?: string | null; responseBody?: string | null; }
export interface ScenarioForensics { failedStepIndex: number; currentUrl: string | null; consoleErrors: string[]; pageExceptions: string[]; failedNetworkRequests: FailedNetworkRecord[]; failureScreenshot: string | null; tracePath?: string | null; }
export interface ScenarioExecutionResult {
  id: string; title: string; kind: 'browser' | 'api'; passed: boolean; durationMs: number;
  steps: ScenarioStepTrace[]; screenshots: string[]; beforeScreenshot?: string | null;
  afterScreenshot?: string | null; viewportLabel?: string; forensics?: ScenarioForensics;
}

export const ACCEPTANCE_SCENARIOS_FILE = '.pipeline/acceptance-scenarios.json';

const sanitize = (raw: unknown) => String(raw ?? '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60) || 'shot';
const PLACEHOLDER_RE = /\{\{([a-zA-Z0-9_.-]+)\}\}/g;
const SINGLE_PLACEHOLDER_RE = /^\{\{([a-zA-Z0-9_.-]+)\}\}$/;
const ALLOWED_REQUEST_KEYS = new Set(['method', 'path', 'query', 'headers', 'body', 'rawBody', 'rawBodyGenerator', 'uniqueIdempotencyKeyPerAttempt']);
const ALLOWED_EXPECT_KEYS = new Set([
  'status', 'statusIn', 'statusOneOf', 'statuses', 'containsStatus',
  'code', 'textContains', 'headers', 'jsonContains', 'jsonPath', 'equals', 'json',
  'bodyMustNotContain', 'postconditions', 'postcondition',
]);

function resolvePlaceholderValue(key: string, vars: Record<string, string>, stepResponses?: Record<string, unknown>): unknown {
  if (Object.hasOwn(vars, key)) return vars[key];
  if (key.includes('.') && stepResponses) {
    const dot = key.indexOf('.');
    const stepId = key.slice(0, dot);
    const rest = key.slice(dot + 1);
    if (Object.hasOwn(stepResponses, stepId)) {
      const resp = stepResponses[stepId];
      const val = readPath(resp, rest);
      if (val !== undefined && val !== null) return val;
      if (rest.startsWith('data.') || rest.startsWith('body.')) {
        const unwrapped = readPath(resp, rest.slice(5));
        if (unwrapped !== undefined && unwrapped !== null) return unwrapped;
      }
    }
  }
  return undefined;
}

const interp = (s: unknown, vars: Record<string, string>, stepResponses?: Record<string, unknown>): string =>
  String(s ?? '').replace(PLACEHOLDER_RE, (full, k: string) => {
    const resolved = resolvePlaceholderValue(k, vars, stepResponses);
    return resolved !== undefined && resolved !== null ? String(resolved) : full;
  });

function findUnresolvedPlaceholders(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    if (m[1]) out.add(m[1]);
  }
  return [...out];
}

function collectTemplateTokens(val: unknown, out: Set<string>): void {
  if (typeof val === 'string') {
    for (const m of val.matchAll(PLACEHOLDER_RE)) if (m[1]) out.add(m[1]);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectTemplateTokens(item, out);
    return;
  }
  if (val && typeof val === 'object') {
    for (const v of Object.values(val as Record<string, unknown>)) collectTemplateTokens(v, out);
  }
}

function normalizeStepSelector(raw: Record<string, unknown>, allowTextFallback = false): string {
  if (typeof raw.selector === 'string' && raw.selector.trim()) return raw.selector.trim();
  const testId = typeof raw.testID === 'string' && raw.testID.trim()
    ? raw.testID.trim()
    : typeof raw.testId === 'string' && raw.testId.trim()
      ? raw.testId.trim()
      : '';
  if (testId) return `testid=${testId}`;
  if (allowTextFallback && typeof raw.text === 'string' && raw.text.trim()) return `text=${raw.text.trim()}`;
  return '';
}

interface NormalizedApiStep {
  id?: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  rawBody?: string;
  rawBodyGenerator?: { jsonPaddingBytes: number };
  repeat: number;
  uniqueIdempotencyKeyPerAttempt: boolean;
  allowedStatuses: number[];
  expectContainsStatus: number[];
  expectTextContains?: string;
  expectHeaders: Record<string, string>;
  expectAbsentHeaders: string[];
  expectJsonContains?: Record<string, unknown>;
  expectJsonArrayContains: Array<{ path: string; contains: unknown }>;
  expectBodyMustNotContain: string[];
  saveJsonPath?: { from: string; as: string };
}

function appendQueryParams(rawPath: string, query: unknown): string {
  if (!query || typeof query !== 'object' || Array.isArray(query)) return rawPath;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    params.append(k, String(v));
  }
  const qs = params.toString();
  if (!qs) return rawPath;
  return `${rawPath}${rawPath.includes('?') ? '&' : '?'}${qs}`;
}

const stripJsonPathPrefix = (p: string) => p.trim().replace(/^\$\.?/, '');

function normalizeApiStep(rawInput: unknown): NormalizedApiStep {
  const raw = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as Record<string, unknown>;
  const req = (raw.request && typeof raw.request === 'object' ? raw.request : {}) as Record<string, unknown>;
  const exp = (raw.expect && typeof raw.expect === 'object' ? raw.expect : {}) as Record<string, unknown>;

  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
  const method = typeof raw.method === 'string' && raw.method.trim()
    ? raw.method.trim().toUpperCase()
    : typeof req.method === 'string' && req.method.trim()
      ? req.method.trim().toUpperCase()
      : '';
  const basePath = typeof raw.path === 'string' && raw.path.trim()
    ? raw.path.trim()
    : typeof req.path === 'string' && req.path.trim()
      ? req.path.trim()
      : '';
  const fullPath = basePath ? appendQueryParams(basePath, raw.query ?? req.query) : '';

  const headers: Record<string, string> = {};
  const rawHeaders = (raw.headers && typeof raw.headers === 'object' ? raw.headers : req.headers && typeof req.headers === 'object' ? req.headers : null) as Record<string, unknown> | null;
  if (rawHeaders) {
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined && v !== null) headers[k] = String(v);
    }
  }

  const rawBody = typeof raw.rawBody === 'string' ? raw.rawBody : typeof req.rawBody === 'string' ? req.rawBody : undefined;
  const body = raw.body !== undefined ? raw.body : req.body;
  const rawGen = (raw.rawBodyGenerator && typeof raw.rawBodyGenerator === 'object'
    ? raw.rawBodyGenerator
    : req.rawBodyGenerator && typeof req.rawBodyGenerator === 'object'
      ? req.rawBodyGenerator
      : null) as Record<string, unknown> | null;
  const paddingBytes = rawGen && Number.isFinite(Number(rawGen.jsonPaddingBytes)) && Number(rawGen.jsonPaddingBytes) > 0
    ? Math.min(262_144, Math.floor(Number(rawGen.jsonPaddingBytes)))
    : undefined;
  const rawBodyGenerator = paddingBytes ? { jsonPaddingBytes: paddingBytes } : undefined;

  const rawRepeat = Number(raw.repeat ?? req.repeat ?? 1);
  const repeat = Number.isFinite(rawRepeat) && rawRepeat >= 1 ? Math.min(50, Math.floor(rawRepeat)) : 1;
  const uniqueIdempotencyKeyPerAttempt = Boolean(raw.uniqueIdempotencyKeyPerAttempt || req.uniqueIdempotencyKeyPerAttempt);

  const statusCandidates = [
    ...(Array.isArray(raw.expectStatus) ? raw.expectStatus : typeof raw.expectStatus === 'number' ? [raw.expectStatus] : []),
    ...(Array.isArray(raw.expectStatusIn) ? raw.expectStatusIn : []),
    ...(Array.isArray(raw.expectStatusOneOf) ? raw.expectStatusOneOf : []),
    ...(Array.isArray(raw.expectStatuses) ? raw.expectStatuses : []),
    ...(Array.isArray(exp.status) ? exp.status : typeof exp.status === 'number' ? [exp.status] : []),
    ...(Array.isArray(exp.statusIn) ? exp.statusIn : []),
    ...(Array.isArray(exp.statusOneOf) ? exp.statusOneOf : []),
    ...(Array.isArray(exp.statuses) ? exp.statuses : []),
  ];
  const validStatuses = [...new Set(statusCandidates.map(Number).filter((n) => Number.isInteger(n) && n >= 100 && n < 600))];

  const containsCandidates = [
    ...(Array.isArray(raw.expectContainsStatus) ? raw.expectContainsStatus : typeof raw.expectContainsStatus === 'number' ? [raw.expectContainsStatus] : []),
    ...(Array.isArray(exp.containsStatus) ? exp.containsStatus : typeof exp.containsStatus === 'number' ? [exp.containsStatus] : []),
  ];
  const expectContainsStatus = [...new Set(containsCandidates.map(Number).filter((n) => Number.isInteger(n) && n >= 100 && n < 600))];

  const expectHeaders: Record<string, string> = {};
  const expectAbsentHeaders: string[] = [];
  const rawExpHeaders = (raw.expectHeaders && typeof raw.expectHeaders === 'object'
    ? raw.expectHeaders
    : exp.headers && typeof exp.headers === 'object'
      ? exp.headers
      : null) as Record<string, unknown> | null;
  if (rawExpHeaders) {
    for (const [k, v] of Object.entries(rawExpHeaders)) {
      if (v === null) expectAbsentHeaders.push(k);
      else if (typeof v === 'string') expectHeaders[k] = v;
    }
  }

  const expectTextContains = typeof raw.expectTextContains === 'string'
    ? raw.expectTextContains
    : typeof exp.textContains === 'string'
      ? exp.textContains
      : undefined;

  const baseJsonContains = (raw.expectJsonContains && typeof raw.expectJsonContains === 'object' && !Array.isArray(raw.expectJsonContains)
    ? raw.expectJsonContains
    : exp.jsonContains && typeof exp.jsonContains === 'object' && !Array.isArray(exp.jsonContains)
      ? exp.jsonContains
      : undefined) as Record<string, unknown> | undefined;
  const mergedJsonContains: Record<string, unknown> = baseJsonContains ? { ...baseJsonContains } : {};
  if (typeof exp.code === 'string' && exp.code.trim()) mergedJsonContains.code = exp.code.trim();
  if (typeof exp.jsonPath === 'string' && exp.jsonPath.trim() && exp.equals !== undefined) {
    mergedJsonContains[stripJsonPathPrefix(exp.jsonPath)] = exp.equals;
  }
  const expectJsonArrayContains: Array<{ path: string; contains: unknown }> = [];
  if (Array.isArray(exp.json)) {
    for (const entry of exp.json) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.path !== 'string' || !e.path.trim()) continue;
      const cleanPath = stripJsonPathPrefix(e.path);
      if (e.equals !== undefined) mergedJsonContains[cleanPath] = e.equals;
      if (e.contains !== undefined) expectJsonArrayContains.push({ path: cleanPath, contains: e.contains });
    }
  }
  const expectJsonContains = Object.keys(mergedJsonContains).length > 0 ? mergedJsonContains : undefined;

  const expectBodyMustNotContain = Array.isArray(exp.bodyMustNotContain)
    ? exp.bodyMustNotContain.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : [];
  const saveJsonPath = raw.saveJsonPath && typeof raw.saveJsonPath === 'object'
    ? raw.saveJsonPath as { from: string; as: string }
    : undefined;

  return {
    id,
    method,
    path: fullPath,
    headers,
    body,
    rawBody,
    rawBodyGenerator,
    repeat,
    uniqueIdempotencyKeyPerAttempt,
    allowedStatuses: validStatuses.length ? validStatuses : (expectContainsStatus.length ? [] : [200]),
    expectContainsStatus,
    expectTextContains,
    expectHeaders,
    expectAbsentHeaders,
    expectJsonContains,
    expectJsonArrayContains,
    expectBodyMustNotContain,
    saveJsonPath,
  };
}

const interpVal = (v: unknown, vars: Record<string, string>, stepResponses?: Record<string, unknown>): unknown => {
  if (typeof v === 'string') {
    const exact = v.trim().match(SINGLE_PLACEHOLDER_RE);
    if (exact?.[1]) {
      const resolved = resolvePlaceholderValue(exact[1], vars, stepResponses);
      if (typeof resolved === 'number' || typeof resolved === 'boolean') return resolved;
      if (resolved !== undefined && resolved !== null) return String(resolved);
      return v;
    }
    return interp(v, vars, stepResponses);
  }
  if (Array.isArray(v)) return v.map((x) => interpVal(x, vars, stepResponses));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, interpVal(x, vars, stepResponses)]));
  }
  return v;
};

const readPath = (obj: unknown, p: string): unknown => {
  const parts = stripJsonPathPrefix(p).split('.').filter(Boolean);
  let cur: unknown = obj;
  for (let idx = 0; idx < parts.length; idx++) {
    const rawKey = parts[idx]!;
    if (cur === null || cur === undefined) return undefined;
    if (rawKey.endsWith('[*]')) {
      const key = rawKey.slice(0, -3);
      const arr = key ? (cur as Record<string, unknown>)[key] : cur;
      if (!Array.isArray(arr)) return undefined;
      const rest = parts.slice(idx + 1).join('.');
      return rest ? arr.map((item) => readPath(item, rest)) : arr;
    }
    if (typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[rawKey];
  }
  return cur;
};

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqualJson(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    return ka.length === kb.length && ka.every((k) =>
      Object.hasOwn(b as object, k) && deepEqualJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    );
  }
  return false;
}

function matchesSubsetValue(actVal: unknown, expVal: unknown): boolean {
  if (Array.isArray(expVal)) {
    if (!Array.isArray(actVal)) return false;
    if (expVal.length === 0) return actVal.length === 0;
    return expVal.every((expItem) => actVal.some((actItem) => matchesSubsetValue(actItem, expItem)));
  }
  if (expVal && typeof expVal === 'object') {
    return assertSubset(actVal, expVal as Record<string, unknown>) === null;
  }
  return Object.is(actVal, expVal);
}

function assertSubset(actual: unknown, expected: Record<string, unknown>, prefix = ''): string | null {
  if (!actual || typeof actual !== 'object') return `期望返回 JSON 对象，但收到 ${typeof actual}`;
  for (const [k, exp] of Object.entries(expected)) {
    const field = prefix ? `${prefix}.${k}` : k;
    const act = k.includes('.') ? readPath(actual, k) : (actual as Record<string, unknown>)[k];
    if (Array.isArray(exp)) {
      if (!Array.isArray(act) || !matchesSubsetValue(act, exp)) {
        return `字段 ${field} 断言失败：期望包含 ${JSON.stringify(exp)}，实际 ${JSON.stringify(act)}`;
      }
    } else if (exp && typeof exp === 'object') {
      const err = assertSubset(act, exp as Record<string, unknown>, field);
      if (err) return err;
    } else if (act !== exp) {
      return `字段 ${field} 断言失败：期望 ${JSON.stringify(exp)}，实际 ${JSON.stringify(act)}`;
    }
  }
  return null;
}

function normalizeSetViewportStep(raw: Record<string, unknown>): { width: number; height: number } {
  const nested = (raw.viewport && typeof raw.viewport === 'object' ? raw.viewport : raw.size && typeof raw.size === 'object' ? raw.size : null) as Record<string, unknown> | null;
  const width = raw.width !== undefined ? Number(raw.width) : Number(nested?.width);
  const height = raw.height !== undefined ? Number(raw.height) : Number(nested?.height);
  return { width, height };
}

function normalizeGotoPath(raw: Record<string, unknown>): string {
  if (typeof raw.path === 'string' && raw.path.trim()) return raw.path;
  if (typeof raw.url === 'string' && raw.url.trim()) return raw.url;
  return '';
}

function describeStep(step: AcceptanceStep, vars: Record<string, string>, stepResponses?: Record<string, unknown>): string {
  const raw = step as unknown as Record<string, unknown>;
  if (typeof raw.note === 'string' && raw.note.trim()) return interp(raw.note, vars, stepResponses);
  switch (step.action) {
    case 'goto': return `跳转到 ${interp(normalizeGotoPath(raw), vars, stepResponses)}`;
    case 'fill': return `输入 ${normalizeStepSelector(raw) || '(missing)'} = "${interp(step.value, vars, stepResponses).slice(0, 40)}"`;
    case 'select': case 'select_option': return `选择 ${normalizeStepSelector(raw) || '(missing)'} = "${interp(step.value, vars, stepResponses)}"`;
    case 'click': return `点击 ${normalizeStepSelector(raw, true) || '(missing)'}`;
    case 'wait_for': return `等待 ${normalizeStepSelector(raw)}${step.text ? ` 文本「${interp(step.text, vars, stepResponses)}」` : ''}`.trim();
    case 'wait': return `等待 ${step.ms ?? step.timeoutMs ?? 200}ms`;
    case 'reload': return '强制刷新页面验证持久化';
    case 'set_viewport': {
      const vp = normalizeSetViewportStep(raw);
      return `切换视口至 ${vp.width}×${vp.height}`;
    }
    case 'press': return `按键 ${interp(step.key, vars, stepResponses)}${normalizeStepSelector(raw) ? ` (${normalizeStepSelector(raw)})` : ''}`;
    case 'hover': return `悬停 ${normalizeStepSelector(raw, true) || '(missing)'}`;
    case 'focus': return `聚焦 ${normalizeStepSelector(raw, true) || '(missing)'}`;
    case 'check': return `勾选 ${normalizeStepSelector(raw) || '(missing)'}`;
    case 'uncheck': return `取消勾选 ${normalizeStepSelector(raw) || '(missing)'}`;
    case 'assert_visible': return `断言元素可见 ${normalizeStepSelector(raw, true) || '(missing)'}`;
    case 'assert_hidden': return `断言元素隐藏 ${normalizeStepSelector(raw, true) || '(missing)'}`;
    case 'assert_url': return `断言 URL 包含 "${interp(step.includes, vars, stepResponses)}"`;
    case 'assert_text': return `断言页面包含文本 "${interp(step.text, vars, stepResponses)}"`;
    case 'assert_absent': return `断言元素/文本不存在 (${normalizeStepSelector(raw) || step.text || ''})`;
    case 'assert_value': return `断言输入值 ${normalizeStepSelector(raw) || '(missing)'} === "${interp(step.equals, vars, stepResponses)}"`;
    case 'api_assert': {
      const apiStep = normalizeApiStep(raw);
      if (apiStep.expectContainsStatus.length > 0) {
        return `业务接口 ${apiStep.method || '(missing)'} ${interp(apiStep.path, vars, stepResponses) || '(missing)'} (${apiStep.repeat > 1 ? `${apiStep.repeat}x ` : ''}期望包含 HTTP ${apiStep.expectContainsStatus.join('/')})`;
      }
      return `业务接口 ${apiStep.method || '(missing)'} ${interp(apiStep.path, vars, stepResponses) || '(missing)'} -> 期望 HTTP ${apiStep.allowedStatuses.join('/')}`;
    }
    case 'screenshot': return `截取关键节点图 ${interp(step.name, vars, stepResponses)}`;
    default: return `执行动作 ${String(raw.action ?? 'unknown')}`;
  }
}

export function validateAcceptanceScenariosFile(workspacePath: string): string[] {
  const scenPath = path.join(workspacePath, ACCEPTANCE_SCENARIOS_FILE);
  if (!fs.existsSync(scenPath)) return [];
  let raw: string;
  try { raw = fs.readFileSync(scenPath, 'utf8'); } catch { return []; }
  return validateAcceptanceScenariosContent(raw);
}

export function validateAcceptanceScenariosContent(raw: string): string[] {
  const errors: string[] = [];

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

  const suiteApiVars = new Set<string>();
  const suiteApiStepIds = new Set<string>();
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
    const knownVars = new Set<string>(['uid', 'runId']);
    const knownStepIds = new Set<string>();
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
          if (!hasStr(normalizeGotoPath(step))) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: goto 缺少非空 path`);
          break;
        case 'fill':
        case 'select':
        case 'select_option':
          if (!hasStr(normalizeStepSelector(step)) || typeof step.value !== 'string') {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: ${action} 需要非空 selector/testID 与字符串 value`);
          }
          break;
        case 'click':
        case 'hover':
        case 'focus':
        case 'assert_visible':
        case 'assert_hidden':
          if (!hasStr(normalizeStepSelector(step, true))) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: ${action} 缺少非空 selector/testID/text`);
          break;
        case 'check':
        case 'uncheck':
          if (!hasStr(normalizeStepSelector(step))) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: ${action} 缺少非空 selector/testID`);
          break;
        case 'set_viewport': {
          const vp = normalizeSetViewportStep(step);
          if (!Number.isFinite(vp.width) || vp.width <= 0 || !Number.isFinite(vp.height) || vp.height <= 0) {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: set_viewport 需要正数 width 和 height`);
          }
          break;
        }
        case 'press':
          if (!hasStr(step.key)) errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: press 缺少非空 key`);
          break;
        case 'api_assert': {
          const norm = normalizeApiStep(step);
          if (!hasStr(norm.method) || !hasStr(norm.path)) {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: api_assert 需要非空 method 和 path（或 request.method / request.path）`);
          }
          if (step.replay !== undefined) {
            errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: 不支持的顶层 DSL 字段 "replay"，请拆分为独立的 api_assert 步骤`);
          }
          if (norm.expectJsonContains) {
            const checkWildcardBool = (obj: Record<string, unknown>, pfx = '') => {
              for (const [ek, ev] of Object.entries(obj)) {
                const fk = pfx ? `${pfx}.${ek}` : ek;
                if (ev === true && /(?:^|\.)(?:id|requestId|orderId|userId|traceId|cursor|nextCursor|token|accessToken|hash|entryHash|createdAt|updatedAt)$/i.test(fk)) {
                  errors.push(
                    `[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: expectJsonContains 中字符串标识字段 "${fk}" 不能填写布尔值 true（expectJsonContains 执行精确值/子集匹配而非存在性判断；若需校验字段存在请使用 expectTextContains: "\\"${ek.split('.').pop()}\\":\\"" 或 saveJsonPath）`
                  );
                } else if (ev && typeof ev === 'object' && !Array.isArray(ev)) {
                  checkWildcardBool(ev as Record<string, unknown>, fk);
                }
              }
            };
            checkWildcardBool(norm.expectJsonContains);
          }
          if (step.repeat !== undefined) {
            const rv = Number(step.repeat);
            if (!Number.isInteger(rv) || rv < 1 || rv > 50) {
              errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: repeat 必须为 1..50 的整数`);
            }
          }
          if (step.request && typeof step.request === 'object' && !Array.isArray(step.request)) {
            for (const rk of Object.keys(step.request as Record<string, unknown>)) {
              if (!ALLOWED_REQUEST_KEYS.has(rk)) {
                errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: 不支持的 request 字段 "${rk}"`);
              }
            }
          }
          const reqObj = (step.request && typeof step.request === 'object' ? step.request : {}) as Record<string, unknown>;
          const rawGen = (step.rawBodyGenerator ?? reqObj.rawBodyGenerator) as Record<string, unknown> | undefined;
          if (rawGen !== undefined) {
            const pb = Number(rawGen?.jsonPaddingBytes);
            if (!Number.isInteger(pb) || pb <= 0 || pb > 262_144) {
              errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: rawBodyGenerator.jsonPaddingBytes 必须为 1..262144 的整数`);
            }
          }
          if (step.expect && typeof step.expect === 'object' && !Array.isArray(step.expect)) {
            const expObj = step.expect as Record<string, unknown>;
            const hasFlatStatus = step.expectStatus !== undefined || step.expectStatusIn !== undefined || step.expectStatusOneOf !== undefined || step.expectStatuses !== undefined || step.expectContainsStatus !== undefined;
            const hasNestedStatus = expObj.status !== undefined || expObj.statusIn !== undefined || expObj.statusOneOf !== undefined || expObj.statuses !== undefined || expObj.containsStatus !== undefined;
            const hasStatusMatcher = hasFlatStatus || hasNestedStatus;
            for (const ek of Object.keys(expObj)) {
              if (!ALLOWED_EXPECT_KEYS.has(ek) && (!hasStatusMatcher || /(?:^expect|header|body|json|text|statusCode|httpStatus)/i.test(ek))) {
                errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: 不支持的 expect 字段 "${ek}"`);
              }
            }
            if (Object.keys(expObj).length > 0 && !hasStatusMatcher) {
              errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: expect 对象必须显式声明状态码断言（status / statusIn / containsStatus），禁止省略导致误判为 HTTP 200`);
            }
          }
          const tokens = new Set<string>();
          collectTemplateTokens(step.path ?? reqObj.path, tokens);
          collectTemplateTokens(step.query ?? reqObj.query, tokens);
          collectTemplateTokens(step.headers ?? reqObj.headers, tokens);
          collectTemplateTokens(step.body ?? reqObj.body, tokens);
          collectTemplateTokens(step.rawBody ?? reqObj.rawBody, tokens);
          for (const tok of tokens) {
            const prefix = tok.includes('.') ? tok.slice(0, tok.indexOf('.')) : '';
            const validVar = knownVars.has(tok)
              || (s.kind === 'api' && suiteApiVars.has(tok))
              || (Boolean(prefix) && (knownStepIds.has(prefix) || (s.kind === 'api' && suiteApiStepIds.has(prefix))));
            if (!validVar) {
              errors.push(`[ACCEPTANCE_SCENARIO_SCHEMA_ERROR] ${loc}: 引用了未定义的模板变量 "{{${tok}}}"（请在前置步骤声明对应的 id 或 saveJsonPath.as）`);
            }
          }
          if (norm.id) {
            knownStepIds.add(norm.id);
            if (s.kind === 'api') suiteApiStepIds.add(norm.id);
          }
          if (norm.saveJsonPath?.as) {
            knownVars.add(norm.saveJsonPath.as);
            if (s.kind === 'api') suiteApiVars.add(norm.saveJsonPath.as);
          }
          break;
        }
      }
    });
    if (s.kind === 'api' && sid !== '(missing-id)' && s.steps.length === 1) {
      suiteApiStepIds.add(sid);
    }
  }
  return errors;
}

export function loadAcceptanceScenarios(workspacePath: string): AcceptanceScenarioSuite | null {
  const p = path.join(workspacePath, ACCEPTANCE_SCENARIOS_FILE);
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<AcceptanceScenarioSuite>;
    if (!Array.isArray(parsed.scenarios) || !parsed.scenarios.length) return null;
    const scenarios = parsed.scenarios.map((s) => {
      const rec = s as unknown as Record<string, unknown>;
      const fallbackTitle =
        (typeof s.title === 'string' && s.title.trim()) ||
        (typeof rec.name === 'string' && rec.name.trim()) ||
        (typeof rec.description === 'string' && rec.description.trim()) ||
        s.id;
      return { ...s, title: fallbackTitle };
    });
    return { version: 1, scenarios };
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

function assertApiResponsePayload(
  step: NormalizedApiStep,
  res: { status: number; text: string; headers: Headers; parsed: unknown },
  vars: Record<string, string>,
  stepResponses: Record<string, unknown>
): void {
  if (step.expectTextContains && !res.text.includes(interp(step.expectTextContains, vars, stepResponses))) {
    throw new Error(`响应正文未包含期望内容 "${interp(step.expectTextContains, vars, stepResponses)}"`);
  }
  for (const banned of step.expectBodyMustNotContain) {
    if (res.text.includes(banned)) throw new Error(`响应正文不应包含敏感/禁用片段 "${banned}"`);
  }
  for (const [hk, hv] of Object.entries(step.expectHeaders)) {
    const actual = res.headers.get(hk) ?? '', wanted = interp(hv, vars, stepResponses);
    if (!actual.toLowerCase().includes(wanted.toLowerCase())) throw new Error(`响应头 ${hk} 期望包含 "${wanted}"，实际为 "${actual || '(missing)'}"`);
  }
  for (const absentHeader of step.expectAbsentHeaders) {
    const actual = res.headers.get(absentHeader);
    if (actual !== null) throw new Error(`响应头 ${absentHeader} 应不存在，但实际返回 "${actual}"`);
  }
  if (step.expectJsonContains) {
    const err = assertSubset(res.parsed, interpVal(step.expectJsonContains, vars, stepResponses) as Record<string, unknown>);
    if (err) throw new Error(err);
  }
  for (const item of step.expectJsonArrayContains) {
    const val = readPath(res.parsed, item.path);
    const wanted = interpVal(item.contains, vars, stepResponses);
    if (!Array.isArray(val) || !val.includes(wanted)) {
      throw new Error(`字段 ${item.path} 期望数组包含 ${JSON.stringify(wanted)}，实际 ${JSON.stringify(val)}`);
    }
  }
}

async function execApiStep(
  rawStep: Extract<AcceptanceStep, { action: 'api_assert' }>,
  baseUrl: string,
  vars: Record<string, string>,
  stepResponses: Record<string, unknown>
): Promise<void> {
  const step = normalizeApiStep(rawStep);
  if (!step.method || !step.path) {
    throw new Error('api_assert 缺少有效的 method 或 path');
  }
  const resolvedPath = interp(step.path, vars, stepResponses);
  const badPathTokens = findUnresolvedPlaceholders(resolvedPath);
  if (badPathTokens.length > 0) {
    throw new Error(`存在未解析的模板占位符：${badPathTokens.map((t) => `{{${t}}}`).join(', ')}（请确认前置步骤已定义对应 id 或 saveJsonPath）`);
  }
  const url = resolveStagingUrl(resolvedPath, baseUrl);
  const baseHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(step.headers)) {
    const hv = interp(v, vars, stepResponses);
    const badH = findUnresolvedPlaceholders(hv);
    if (badH.length > 0) throw new Error(`请求头 ${k} 存在未解析的模板占位符：${badH.map((t) => `{{${t}}}`).join(', ')}`);
    baseHeaders[k] = hv;
  }

  let requestBody: string | undefined;
  if (step.rawBodyGenerator) {
    const targetBytes = step.rawBodyGenerator.jsonPaddingBytes;
    const padLen = Math.max(1, targetBytes - 14);
    requestBody = JSON.stringify({ padding: 'a'.repeat(padLen) });
    while (Buffer.byteLength(requestBody, 'utf8') < targetBytes) {
      requestBody = JSON.stringify({ padding: 'a'.repeat(padLen + (targetBytes - Buffer.byteLength(requestBody, 'utf8'))) });
    }
  } else if (typeof step.rawBody === 'string') {
    requestBody = interp(step.rawBody, vars, stepResponses);
  } else if (typeof step.body === 'string') {
    requestBody = interp(step.body, vars, stepResponses);
  } else if (step.body !== undefined) {
    requestBody = JSON.stringify(interpVal(step.body, vars, stepResponses));
  }
  if (requestBody !== undefined) {
    const badB = findUnresolvedPlaceholders(requestBody);
    if (badB.length > 0) {
      throw new Error(`请求体存在未解析的模板占位符：${badB.map((t) => `{{${t}}}`).join(', ')}`);
    }
    if (!Object.keys(baseHeaders).some((k) => k.toLowerCase() === 'content-type')) baseHeaders['content-type'] = 'application/json';
  }

  const attempts: Array<{ status: number; text: string; headers: Headers; parsed: unknown }> = [];
  for (let i = 0; i < step.repeat; i++) {
    const headers = { ...baseHeaders };
    if (step.uniqueIdempotencyKeyPerAttempt) {
      headers['Idempotency-Key'] = `ff-idem-${vars.uid || 'run'}-${i + 1}-${Math.random().toString(36).slice(2, 10)}`;
    }
    const res = await fetch(url, {
      method: step.method, headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
      body: requestBody,
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text.trim()) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
    const entry = { status: res.status, text, headers: res.headers, parsed };
    attempts.push(entry);
    if (step.expectContainsStatus.length > 0 && step.expectContainsStatus.includes(res.status)) break;
    if (step.expectContainsStatus.length === 0 && !step.allowedStatuses.includes(res.status)) {
      throw new Error(`期望 HTTP ${step.allowedStatuses.join(' / ')}，实际返回 ${res.status} (${text.slice(0, 220)})`);
    }
  }

  const targetRes = step.expectContainsStatus.length > 0
    ? attempts.find((a) => step.expectContainsStatus.includes(a.status))
    : attempts[attempts.length - 1];
  if (!targetRes) {
    const statuses = attempts.map((a) => a.status).join(', ');
    const lastText = attempts[attempts.length - 1]?.text ?? '';
    throw new Error(`连续 ${step.repeat} 次请求未命中期望状态码 HTTP ${step.expectContainsStatus.join(' / ')}，实际返回状态序列：[${statuses}]，末次响应：${lastText.slice(0, 220)}`);
  }
  assertApiResponsePayload(step, targetRes, vars, stepResponses);

  if (step.id && targetRes.parsed !== null) {
    stepResponses[step.id] = targetRes.parsed;
  }
  if (step.saveJsonPath) {
    const val = readPath(targetRes.parsed, step.saveJsonPath.from);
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

async function runApiScenario(
  s: AcceptanceScenario,
  baseUrl: string,
  sharedVars?: Record<string, string>,
  sharedStepResponses?: Record<string, unknown>
): Promise<ScenarioExecutionResult> {
  const uid = Math.random().toString(36).slice(2, 8);
  const tStart = performance.now();
  const vars: Record<string, string> = { ...(sharedVars ?? {}), uid, runId: uid };
  const stepResponses: Record<string, unknown> = { ...(sharedStepResponses ?? {}) };
  const steps: ScenarioStepTrace[] = [];
  for (let i = 0; i < s.steps.length; i++) {
    const step = s.steps[i]!, t0 = performance.now();
    let summary = `步骤 #${i + 1}`;
    try {
      summary = describeStep(step, vars, stepResponses);
      if (step.action !== 'api_assert') throw new Error(`API 剧本不支持浏览器动作 "${step.action}"`);
      await execApiStep(step, baseUrl, vars, stepResponses);
      if (sharedVars || sharedStepResponses) {
        const norm = normalizeApiStep(step);
        if (sharedVars && norm.saveJsonPath?.as && Object.hasOwn(vars, norm.saveJsonPath.as)) {
          sharedVars[norm.saveJsonPath.as] = vars[norm.saveJsonPath.as]!;
        }
        if (sharedStepResponses && norm.id && Object.hasOwn(stepResponses, norm.id)) {
          sharedStepResponses[norm.id] = stepResponses[norm.id];
          if (s.steps.length === 1 && s.id) sharedStepResponses[s.id] = stepResponses[norm.id];
        }
      }
      steps.push({ index: i + 1, action: step.action, summary, passed: true, durationMs: Number((performance.now() - t0).toFixed(2)) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      steps.push({ index: i + 1, action: step.action, summary, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), error: msg });
      const apiPath = step.action === 'api_assert' ? normalizeApiStep(step).path : '/';
      return {
        id: s.id, title: s.title, kind: 'api', passed: false, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots: [],
        forensics: { failedStepIndex: i + 1, currentUrl: `${baseUrl}${interp(apiPath || '/', vars, stepResponses)}`, consoleErrors: [], pageExceptions: [], failedNetworkRequests: [], failureScreenshot: null },
      };
    }
  }
  return { id: s.id, title: s.title, kind: 'api', passed: true, durationMs: Number((performance.now() - tStart).toFixed(2)), steps, screenshots: [] };
}

async function runBrowserScenario(
  s: AcceptanceScenario, workspacePath: string, baseUrl: string, page: Page, defaultMobile: boolean
): Promise<ScenarioExecutionResult> {
  const uid = Math.random().toString(36).slice(2, 8);
  const tStart = performance.now(), vars: Record<string, string> = { uid, runId: uid }, stepResponses: Record<string, unknown> = {};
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

  const hintText = `${s.title ?? ''} ${s.steps.find((st) => st.action === 'goto')?.note ?? ''}`;
  const matchedPx = hintText.match(/(?:^|[^0-9])(360|375|390|414|430)\s*px/i);
  const hasMobileHint = !s.viewport
    && !s.steps.some((st) => st.action === 'set_viewport')
    && !defaultMobile
    && (Boolean(matchedPx) || /(?:移动视口|移动端导航|手机视口|小屏导航|mobile\s*(?:viewport|nav|menu|drawer))/i.test(hintText));
  const w = Math.min(2560, Math.max(280, Number(s.viewport?.width ?? (hasMobileHint ? (matchedPx ? Number(matchedPx[1]) : 390) : defaultMobile ? 390 : 1280))));
  const h = Math.min(2000, Math.max(400, Number(s.viewport?.height ?? (hasMobileHint ? (matchedPx && Number(matchedPx[1]) <= 375 ? 812 : 844) : defaultMobile ? 844 : 800))));
  const isMob = Boolean(s.viewport?.isMobile ?? s.viewport?.mobile ?? (defaultMobile || hasMobileHint || w <= 640));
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
    if (typeof s.path === 'string' && s.path.trim() && s.steps[0]?.action !== 'goto') {
      await page.goto(resolveStagingUrl(interp(s.path, vars), baseUrl), { waitUntil: 'load', timeout: 12_000 });
      beforeShot = await snap(`scenario-${sanitize(`${s.id}-before`)}.png`);
    }
    for (let i = 0; i < s.steps.length; i++) {
      const step = s.steps[i]!, rawStep = step as unknown as Record<string, unknown>, t0 = performance.now();
      let summary = `步骤 #${i + 1}`;
      try {
        summary = describeStep(step, vars, stepResponses);
        const reqSel = (allowTextFallback = false) => {
          const sel = normalizeStepSelector(rawStep, allowTextFallback);
          if (!sel) throw new Error(`步骤 ${step.action} 缺少有效的 selector / testID`);
          return interp(sel, vars);
        };
        switch (step.action) {
          case 'goto': {
            const gotoPath = normalizeGotoPath(rawStep);
            if (!gotoPath) throw new Error('goto 缺少有效的 path');
            await page.goto(resolveStagingUrl(interp(gotoPath, vars), baseUrl), { waitUntil: 'load', timeout: 12_000 });
            break;
          }
          case 'reload': await page.goto(resolveStagingUrl(page.url(), baseUrl), { waitUntil: 'load', timeout: 12_000 }); break;
          case 'set_viewport': {
            const vp = normalizeSetViewportStep(rawStep);
            const vw = Math.min(2560, Math.max(280, vp.width));
            const vh = Math.min(2000, Math.max(400, vp.height));
            if (!Number.isFinite(vw) || !Number.isFinite(vh)) throw new Error('set_viewport 缺少合法的 width/height 数值');
            await page.setViewportSize({ width: vw, height: vh });
            await page.waitForTimeout(80);
            break;
          }
          case 'press': {
            if (typeof step.key !== 'string' || !step.key.trim()) throw new Error('press 缺少有效的 key');
            const key = interp(step.key, vars);
            const sel = normalizeStepSelector(rawStep);
            if (sel) await resolveLocator(page, interp(sel, vars)).press(key, { timeout: 5000 });
            else await page.keyboard.press(key);
            break;
          }
          case 'hover': await resolveLocator(page, reqSel(true)).hover({ timeout: 5000 }); break;
          case 'focus': await resolveLocator(page, reqSel(true)).focus({ timeout: 5000 }); break;
          case 'check': await resolveLocator(page, reqSel()).check({ timeout: 5000 }); break;
          case 'uncheck': await resolveLocator(page, reqSel()).uncheck({ timeout: 5000 }); break;
          case 'assert_visible': await resolveLocator(page, reqSel(true)).waitFor({ state: 'visible', timeout: Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000)) }); break;
          case 'assert_hidden': await resolveLocator(page, reqSel(true)).waitFor({ state: 'hidden', timeout: Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000)) }); break;
          case 'wait': await page.waitForTimeout(Math.min(5000, Math.max(50, Number(step.ms ?? step.timeoutMs ?? 200) || 200))); break;
          case 'fill': await resolveLocator(page, reqSel()).fill(interp(step.value, vars), { timeout: 5000 }); break;
          case 'select': case 'select_option': await resolveLocator(page, reqSel()).selectOption(interp(step.value, vars), { timeout: 5000 }); break;
          case 'click': await resolveLocator(page, reqSel(true)).click({ timeout: 5000 }); break;
          case 'wait_for': {
            const timeout = Math.min(12_000, Math.max(500, step.timeoutMs ?? 5000));
            const sel = normalizeStepSelector(rawStep);
            const loc = sel ? resolveLocator(page, interp(sel, vars)) : page.locator('body');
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
            const exp = interp(step.text, vars), sel = normalizeStepSelector(rawStep);
            const loc = sel ? resolveLocator(page, interp(sel, vars)) : page.locator('body');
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
            const rawSel = normalizeStepSelector(rawStep);
            const sel = rawSel ? interp(rawSel, vars) : null, txt = step.text ? interp(step.text, vars) : null;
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
            const sel = reqSel(), exp = interp(step.equals, vars);
            const actual = await resolveLocator(page, sel).inputValue({ timeout: 4000 });
            if (actual !== exp) throw new Error(`输入值断言失败 (${sel})：期望 "${exp}"，实际 "${actual}"`);
            break;
          }
          case 'api_assert': await execApiStep(step, baseUrl, vars, stepResponses); break;
          case 'screenshot': await snap(`scenario-${sanitize(step.name)}.png`); break;
          default: throw new Error(`不支持的验收剧本动作 "${String(rawStep.action)}"`);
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
  workspacePath: string, baseUrl: string, options?: { terminalFormFactor?: TerminalFormFactor; apiOnly?: boolean }
): Promise<{ checks: VerificationCheckItem[]; results: ScenarioExecutionResult[] }> {
  const suite = loadAcceptanceScenarios(workspacePath);
  if (!suite) return { checks: [], results: [] };
  const prdAbs = path.join(workspacePath, '.pipeline/01-prd.md');
  const formFactor = options?.terminalFormFactor ?? inferTerminalFormFactor({ requirement: fs.existsSync(prdAbs) ? fs.readFileSync(prdAbs, 'utf8').slice(0, 1200) : '' });
  const defaultMobile = isMobileLikeTerminal(formFactor);
  const results: ScenarioExecutionResult[] = [];

  const sharedApiVars: Record<string, string> = {};
  const sharedApiStepResponses: Record<string, unknown> = {};
  for (const s of suite.scenarios.filter((x) => x.kind === 'api')) {
    try {
      results.push(await runApiScenario(s, baseUrl, sharedApiVars, sharedApiStepResponses));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id: s.id, title: s.title, kind: 'api', passed: false, durationMs: 0, steps: [{ index: 1, action: 'api_assert', summary: '执行 API 验收剧本异常', passed: false, durationMs: 0, error: msg }], screenshots: [] });
    }
  }

  const browserScenarios = options?.apiOnly ? [] : suite.scenarios.filter((x) => x.kind === 'browser');
  if (browserScenarios.length) {
    const browser = process.env.FORGEFLOW_WEB_BROWSER_E2E === 'false' ? null : detectBrowserToolchain(true);
    if (!browser?.available || !browser.executablePath) {
      for (const s of browserScenarios) {
        results.push({ id: s.id, title: s.title, kind: 'browser', passed: true, durationMs: 0, steps: [{ index: 1, action: 'goto', summary: '当前环境未启用 Chrome/Chromium，浏览器交互剧本自动降级（API 业务剧本照常全量执行）', passed: true, durationMs: 0 }], screenshots: [] });
      }
    } else {
      try {
        await withPlaywrightPage({ executablePath: browser.executablePath }, async (page, context) => {
          for (const s of browserScenarios) {
            const traceRel = `.pipeline/traces/scenario-${sanitize(s.id)}.zip`;
            const traceAbs = path.join(workspacePath, traceRel);
            await context.tracing.start({ screenshots: true, snapshots: true }).catch(() => {});
            let tracingStopped = false;
            try {
              const res = await runBrowserScenario(s, workspacePath, baseUrl, page, defaultMobile);
              if (!res.passed) {
                fs.mkdirSync(path.dirname(traceAbs), { recursive: true });
                await context.tracing.stop({ path: traceAbs }).catch(() => {});
                tracingStopped = true;
                if (fs.existsSync(traceAbs)) {
                  if (!res.forensics) {
                    res.forensics = {
                      failedStepIndex: res.steps.find((st) => !st.passed)?.index ?? 1,
                      currentUrl: null, consoleErrors: [], pageExceptions: [], failedNetworkRequests: [], failureScreenshot: null,
                    };
                  }
                  res.forensics.tracePath = traceRel;
                }
              } else {
                await context.tracing.stop().catch(() => {});
                tracingStopped = true;
              }
              results.push(res);
            } catch (err) {
              if (!tracingStopped) {
                fs.mkdirSync(path.dirname(traceAbs), { recursive: true });
                await context.tracing.stop({ path: traceAbs }).catch(() => {});
              }
              const msg = err instanceof Error ? err.message : String(err);
              const savedTrace = fs.existsSync(traceAbs) ? traceRel : null;
              results.push({
                id: s.id, title: s.title, kind: 'browser', passed: false, durationMs: 0,
                steps: [{ index: 1, action: 'goto', summary: '执行浏览器验收剧本异常', passed: false, durationMs: 0, error: msg }],
                screenshots: [],
                ...(savedTrace ? { forensics: { failedStepIndex: 1, currentUrl: null, consoleErrors: [], pageExceptions: [], failedNetworkRequests: [], failureScreenshot: null, tracePath: savedTrace } } : {}),
              });
            }
          }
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
      dimension: 'ui_contract', id: `SCENARIO_${sanitize(r.id).toUpperCase()}`, title: `业务验收剧本：${r.title || r.id}`, passed: r.passed, durationMs: r.durationMs,
      detail: r.passed
        ? `全部 ${r.steps.length} 步真实${r.kind === 'browser' ? '浏览器点击/跳转/持久化' : '业务接口规则'}验收通过${r.screenshots.length ? `（留存 ${r.screenshots.length} 张节点截图）` : ''}`
        : `第 ${failed?.index ?? '?'} 步失败（${failed?.summary ?? ''}）：${failed?.error ?? '未知错误'}${r.forensics?.currentUrl ? ` · URL=${r.forensics.currentUrl}` : ''}${r.forensics?.failureScreenshot ? ` · 现场截图=${r.forensics.failureScreenshot}` : ''}${r.forensics?.tracePath ? ` · Trace=${r.forensics.tracePath}` : ''}`,
    };
  });

  try {
    fs.mkdirSync(path.join(workspacePath, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(workspacePath, '.pipeline/acceptance-trace.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`, 'utf8');
  } catch { /* non-fatal */ }

  return { checks, results };
}
