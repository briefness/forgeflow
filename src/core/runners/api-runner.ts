import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRunner, AgentTaskContext, AgentTaskResult, AgentUsageMetrics,
  RunnerConfigSummary, RunnerInfo, RunnerRuntimeConfig,
} from './types.js';
import { buildStagePrompt } from './cli-runner.js';
import { runToolUseCodingLoop } from './tool-agent-loop.js';
import { extractFocusedFailureLog } from '../anti-loop.js';
import { applySearchReplacePatches, parseSearchReplaceBlocks, type FilePatchOperation } from '../repo-map.js';
import { assertSafeWorkspaceRelativeWrite, redactSecrets, validateLlmBaseUrl } from '../security.js';

export interface ApiRunnerConfig {
  id: string; name: string; provider: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  envKey: string; modelEnvKey?: string; baseUrlEnvKey?: string;
  defaultModel: string; defaultBaseUrl: string; requiresApiKey?: boolean;
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null;
  isLocalAvailable?: () => boolean;
}
export interface StructuredFileResponse {
  summary: string; rootCause?: string; files: { path: string; content: string }[]; patches: FilePatchOperation[];
}
export interface FetchRetryOptions {
  maxRetries?: number; baseDelayMs?: number; timeoutMs?: number; streamMode?: boolean;
  signal?: AbortSignal; onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void; label?: string;
}
export interface LlmConnectivityTestResult {
  ok: boolean; runnerId: string; vendor: string; protocol: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  endpointUrl: string; model: string; latencyMs: number; replySnippet?: string; error?: string;
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const READONLY_KIT_FILES = new Set([
  'public/motion-kit.css', 'public/motion-kit.js', 'public/ui-kit.css',
  'public/ui-kit.js', 'public/webgl-stage.js', 'public/globe-3d.js',
]);
const VENDOR_RULES: readonly [string, string][] = [
  ['volces.com/api/plan', '火山方舟 · Agent Plan'], ['volces.com/api/coding', '火山方舟 · Coding Plan'],
  ['volces.com', '火山方舟 · 豆包'], ['deepseek.com', 'DeepSeek 官方'], ['siliconflow.cn', '硅基流动'],
  ['coding.dashscope.aliyuncs.com', '阿里云百炼 · Coding Plan'], ['dashscope.aliyuncs.com', '阿里云百炼 · 通义千问'],
  ['bigmodel.cn/api/coding', '智谱 GLM · Coding Plan'], ['bigmodel.cn', '智谱 GLM'], ['moonshot.cn', '月之暗面 Kimi'],
  ['hunyuan.cloud.tencent.com', '腾讯混元'], ['lkeap.cloud.tencent.com', '腾讯混元'],
  ['baidubce.com', '百度千帆'], ['openrouter.ai', 'OpenRouter'],
];

export function normalizeOpenAiCompatibleBaseUrl(rawBaseUrl: string): string {
  const clean = validateLlmBaseUrl(rawBaseUrl).replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '');
  try { const u = new URL(clean); if (!u.pathname || u.pathname === '/') return `${clean}/v1`; } catch { /* keep */ }
  return clean;
}

export function buildAnthropicMessagesUrl(rawBaseUrl: string): string {
  const clean = validateLlmBaseUrl(rawBaseUrl).replace(/\/v1\/messages\/?$/i, '').replace(/\/messages\/?$/i, '').replace(/\/+$/, '');
  return /\/v\d+$/i.test(clean) ? `${clean}/messages` : `${clean}/v1/messages`;
}

export function isAnthropicProtocolUrl(baseUrl: string): boolean {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  return /\/(?:api\/|apps\/)?anthropic(?:\/v\d+)?$/i.test(clean) || /volces\.com\/api\/(?:plan|coding)$/i.test(clean);
}

const waitWithSignal = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('RUN_CANCELLED'));
  const onAbort = () => { clearTimeout(timer); reject(new Error('RUN_CANCELLED')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

export async function fetchWithRetry(url: string, init: Omit<RequestInit, 'signal'>, options?: FetchRetryOptions): Promise<Response> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 3);
  const baseDelayMs = Math.max(10, options?.baseDelayMs ?? 600);
  const timeoutMs = Math.max(1000, options?.timeoutMs ?? (Number(process.env.FORGEFLOW_LLM_TIMEOUT_MS ?? 240_000) || 240_000));
  const label = options?.label ?? 'LLM API';
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options?.signal?.aborted) throw new Error('RUN_CANCELLED');
    const connectAbort = new AbortController();
    const connectTimer = setTimeout(() => connectAbort.abort(new Error(`${label} 等待首字节响应超时 (${Math.round(timeoutMs / 1000)}s)：请检查 Base URL、网络连通性或模型名称是否正确`)), timeoutMs);
    const combinedSignal = options?.signal ? AbortSignal.any([options.signal, connectAbort.signal]) : connectAbort.signal;

    try {
      const res = await fetch(url, { ...init, signal: combinedSignal });
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (options?.streamMode && res.ok && ct.includes('text/event-stream')) clearTimeout(connectTimer);
      else if (!res.ok && RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < maxRetries) clearTimeout(connectTimer);
      else connectTimer.unref?.();

      if (res.ok || !RETRYABLE_HTTP_STATUSES.has(res.status) || attempt === maxRetries) return res;
      const ra = Number(res.headers.get('retry-after') ?? '');
      const backoff = Number.isFinite(ra) && ra > 0 ? Math.min(15_000, ra * 1000) : Math.min(15_000, baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 120));
      options?.onLog?.(`[${label}] HTTP ${res.status} rate-limit/transient error — retrying (${attempt + 1}/${maxRetries}) in ${backoff}ms...\n`, 'stderr');
      await waitWithSignal(backoff, options?.signal);
    } catch (err) {
      clearTimeout(connectTimer);
      if (options?.signal?.aborted) throw new Error('RUN_CANCELLED');
      lastError = connectAbort.signal.aborted && connectAbort.signal.reason instanceof Error
        ? connectAbort.signal.reason : err instanceof Error ? err : new Error(String(err));
      if (attempt === maxRetries) throw lastError;
      const backoff = Math.min(15_000, baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 120));
      options?.onLog?.(`[${label}] Network/timeout error (${redactSecrets(lastError.message)}) — retrying (${attempt + 1}/${maxRetries}) in ${backoff}ms...\n`, 'stderr');
      await waitWithSignal(backoff, options?.signal);
    }
  }
  throw lastError ?? new Error(`${label} request failed`);
}

const maskKeyHint = (key?: string | null) => {
  const c = key?.trim();
  return !c ? null : c.length <= 8 ? '••••' : `${c.slice(0, 4)}••••${c.slice(-4)}`;
};

function inferVendorLabel(provider: ApiRunnerConfig['provider'], baseUrl: string): string {
  if (provider === 'ollama') return 'Ollama / Local';
  const lower = baseUrl.toLowerCase();
  return VENDOR_RULES.find(([needle]) => lower.includes(needle))?.[1]
    ?? (provider === 'anthropic' ? 'Anthropic Claude' : provider === 'gemini' ? 'Google Gemini' : 'OpenAI 兼容接口');
}

function cleanReasoningSentence(raw: string): string | null {
  const clean = raw.replace(/<\/?think>/gi, '').replace(/^[\s#*>-]+/, '').replace(/^\d+[.)、]\s*/, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length < 10 || /^(?:```|<<<|<<<<<<<|=======|>>>>>>>|\{|\[|\}|\]|\/\/|\/\*)/.test(clean)) return null;
  if (/^(?:import|export|const|let|var|function|return|CREATE\s+TABLE|INSERT\s+INTO|SELECT\s+)\b/i.test(clean)) return null;
  if (/^<(?:seed:tool_call|tool_call|function|parameter|div|span|main|html|head|body|script|style)\b/i.test(clean)) return null;
  return clean.length > 130 ? `${clean.slice(0, 128)}…` : clean;
}

function describeObjective(ctx: AgentTaskContext): string {
  if (ctx.stageId === 'S1_PRD_STACK') return '拆解用户需求、补全交互体验闭环并制定技术栈选型 (.pipeline/01-prd.md)';
  if (ctx.stageId === 'S2_ARCH_DB') return ctx.role === 'creative-director'
    ? '构思定制视觉风格、生成 CSS 设计令牌与可交互 HTML 原型 (.pipeline/design-prototype.html)'
    : '设计模块化分层架构、缓存/幂等契约与索引数据库 DDL (.pipeline/02-spec.md)';
  if (ctx.stageId === 'S3_TASKS_TESTS') return '拆解业务开发切片并编写防篡改锁定验收测试与端到端剧本';
  if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
    return ctx.slice ? `实现开发切片 [${ctx.slice.id}: ${ctx.slice.title}]${ctx.slice.acceptanceCriteria?.length ? ` · 验收项 ${ctx.slice.acceptanceCriteria.join(', ')}` : ''}` : '实现模块化全栈业务代码、状态机与公共前端组件';
  }
  if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer' && ctx.repairContext) {
    return `执行第 ${ctx.repairContext.attemptNo} 轮自动根因自愈 [门禁 ${ctx.repairContext.gateLayer} · 指纹 ${ctx.repairContext.errorFingerprint}]`;
  }
  if (ctx.stageId === 'S5_STAGE_VERIFY') return '汇总质量评分、对抗审查与四维运行时验证报告 (.pipeline/04-verify.md)';
  if (ctx.stageId === 'S6_DEPLOY_VERIFY') return '执行生产健康探针核验并生成正式发布报告 (.pipeline/05-production.md)';
  return `执行 ${ctx.stageId} (${ctx.role})`;
}

class LiveStreamLogBuffer {
  private lastThoughtMs = 0; private carry = ''; private inThink = false; private win = '';
  private loggedSummary = false; private loggedRc = false;
  private readonly thoughts = new Set<string>(); private readonly thoughtFiles = new Set<string>(); private readonly files = new Set<string>();
  constructor(private readonly onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void) {}

  private emitThought(raw: string, force = false): void {
    if (!this.onLog) return;
    const c = cleanReasoningSentence(raw);
    if (!c || this.thoughts.has(c)) return;
    const now = Date.now();
    const fm = c.match(/\b(?:src|public|tests|migrations|app|backend|\.pipeline)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+\b/)?.[0];
    if (!force && this.thoughts.size > 0 && !(fm && !this.thoughtFiles.has(fm)) && now - this.lastThoughtMs < 3500) return;
    this.thoughts.add(c); if (fm) this.thoughtFiles.add(fm); this.lastThoughtMs = now;
    this.onLog(`💭 思考：${redactSecrets(c)}\n`, 'stdout');
  }

  pushReasoning(text: string): void {
    if (!text || !this.onLog) return;
    this.carry += text;
    const re = /[\r\n]+|[。！？!?]+|\.\s+(?=[A-Z\u4e00-\u9fa5])/;
    for (let m = re.exec(this.carry); m; m = re.exec(this.carry)) {
      this.emitThought(this.carry.slice(0, m.index));
      this.carry = this.carry.slice(m.index + m[0].length);
    }
    if (this.carry.length > 260) { this.emitThought(this.carry); this.carry = ''; }
  }

  pushContent(text: string): void {
    if (!text || !this.onLog) return;
    let rem = text;
    while (rem) {
      if (this.inThink) {
        const end = rem.toLowerCase().indexOf('</think>');
        if (end < 0) { this.pushReasoning(rem); return; }
        this.pushReasoning(rem.slice(0, end)); this.inThink = false; rem = rem.slice(end + 8);
      } else {
        const start = rem.toLowerCase().indexOf('<think>');
        if (start < 0) break;
        if (start > 0) this.scan(rem.slice(0, start));
        this.inThink = true; rem = rem.slice(start + 7);
      }
    }
    if (rem) this.scan(rem);
  }

  private scan(text: string): void {
    const comb = this.win + text;
    if (comb.length > 1400) {
      const nl = comb.indexOf('\n', comb.length - 1400);
      this.win = nl >= 0 ? comb.slice(nl) : comb.slice(-1400);
    } else this.win = comb;

    if (!this.loggedSummary) {
      const s = this.win.match(/(?:^|\n)\s*SUMMARY:\s*([^\r\n]+)\r?\n/i)?.[1]?.trim() ?? this.win.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1]?.trim();
      if (s) { this.loggedSummary = true; this.onLog?.(`📋 方案摘要：${redactSecrets(s).slice(0, 220)}\n`, 'stdout'); }
    }
    if (!this.loggedRc) {
      const rc = this.win.match(/(?:^|\n)\s*ROOT_CAUSE:\s*([^\r\n]+)\r?\n/i)?.[1]?.trim();
      if (rc) { this.loggedRc = true; this.onLog?.(`🔍 根因诊断：${redactSecrets(rc).slice(0, 220)}\n`, 'stdout'); }
    }
    const logFile = (fp: string, icon: string, verb: string) => {
      if (fp && !this.files.has(fp)) { this.files.add(fp); this.onLog?.(`${icon} ${verb}：${fp}\n`, 'stdout'); }
    };
    for (const m of this.win.matchAll(/<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>/gi)) logFile((m[1] ?? '').trim().replace(/^[`"']+|[`"']+$/g, '').trim(), '📄', '正在编写文件');
    for (const m of this.win.matchAll(/(?:^|\r?\n)[ \t]*(?:FILE:\s*)?`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`?[ \t]*\r?\n<<<<<<< SEARCH/g)) logFile((m[1] ?? '').trim(), '✎', '正在生成增量补丁');
    for (const m of this.win.matchAll(/"path"\s*:\s*"([^"\r\n]+)"/g)) logFile((m[1] ?? '').trim(), '📄', '正在编写文件');
  }

  flush(): void {
    if (this.carry.trim() && this.thoughts.size === 0) this.emitThought(this.carry, true);
    this.carry = '';
  }
}

async function readSseDataLines(
  res: Response,
  onEventData: (data: string, eventType: string) => void,
  options?: { signal?: AbortSignal; idleTimeoutMs?: number; maxTotalStreamMs?: number }
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader(), dec = new TextDecoder();
  const idleMs = Math.max(5000, options?.idleTimeoutMs ?? (Number(process.env.FORGEFLOW_LLM_STREAM_IDLE_MS ?? 180_000) || 180_000));
  const maxMs = Math.max(idleMs, options?.maxTotalStreamMs ?? 20 * 60_000);
  const startMs = Date.now();
  let carry = '', evType = 'message', parts: string[] = [];
  const dispatch = () => { if (parts.length) { onEventData(parts.join('\n'), evType); parts = []; } evType = 'message'; };

  while (true) {
    if (options?.signal?.aborted) { void reader.cancel().catch(() => {}); throw new Error('RUN_CANCELLED'); }
    if (Date.now() - startMs > maxMs) { void reader.cancel().catch(() => {}); throw new Error(`模型单次流式生成超过安全上限 (${Math.round(maxMs / 60_000)} 分钟)`); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => { void reader.cancel().catch(() => {}); };
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    let chunk: { done: boolean; value?: Uint8Array };
    try {
      chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => { void reader.cancel().catch(() => {}); rej(new Error(`模型流式连接连续 ${Math.round(idleMs / 1000)}s 无新 Token 输出（流空闲超时）`)); }, idleMs);
        }),
      ]);
    } finally { clearTimeout(timer); options?.signal?.removeEventListener('abort', onAbort); }
    if (chunk.done) break;
    carry += dec.decode(chunk.value, { stream: true });
    for (let nl = carry.indexOf('\n'); nl >= 0; nl = carry.indexOf('\n')) {
      const line = carry.slice(0, nl).replace(/\r$/, '');
      carry = carry.slice(nl + 1);
      if (!line) dispatch();
      else if (line.startsWith('event:')) evType = line.slice(6).trim();
      else if (line.startsWith('data:')) parts.push(line.slice(5).trimStart());
    }
  }
  carry += dec.decode();
  for (const raw of carry.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('data:')) parts.push(line.slice(5).trimStart());
  }
  dispatch();
}

export async function probeOllamaModels(rawBaseUrl?: string | null): Promise<{ reachable: boolean; baseUrl: string; models: string[]; error?: string }> {
  const candidate = rawBaseUrl?.trim() || process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434/v1';
  let validatedBase: string;
  try { validatedBase = validateLlmBaseUrl(candidate); } catch (err) {
    return { reachable: false, baseUrl: candidate, models: [], error: err instanceof Error ? err.message : String(err) };
  }
  try {
    const res = await fetch(`${validatedBase.replace(/\/v1$/i, '')}/api/tags`, { method: 'GET', signal: AbortSignal.timeout(1800) });
    if (!res.ok) return { reachable: false, baseUrl: validatedBase, models: [], error: `HTTP ${res.status}` };
    const json = (await res.json()) as { models?: { name?: string }[] };
    return { reachable: true, baseUrl: validatedBase, models: (json.models ?? []).map((m) => String(m.name ?? '').trim()).filter(Boolean) };
  } catch (err) {
    return { reachable: false, baseUrl: validatedBase, models: [], error: err instanceof Error ? err.message : '本机未检测到运行中的 Ollama 服务' };
  }
}

const normRel = (p: string) => path.normalize(p).replace(/^(\.\.[/\\])+/, '').replace(/\\/g, '/').replace(/^\.\//, '');
const addUsage = (a: AgentUsageMetrics, b: AgentUsageMetrics): AgentUsageMetrics => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  estimatedCostUsd: Number((a.estimatedCostUsd + b.estimatedCostUsd).toFixed(4)),
});

export class DirectApiAgentRunner implements AgentRunner {
  constructor(private readonly config: ApiRunnerConfig) {}

  private resolveEffective() {
    const rt = this.config.getRuntimeConfig?.(this.config.id) ?? null;
    const envKeyVal = this.config.envKey ? process.env[this.config.envKey]?.trim() || null : null;
    const envBase = this.config.baseUrlEnvKey ? process.env[this.config.baseUrlEnvKey]?.trim() || null : null;
    const envModel = this.config.modelEnvKey ? process.env[this.config.modelEnvKey]?.trim() || null : null;
    const requiresApiKey = this.config.requiresApiKey ?? this.config.provider !== 'ollama';
    const apiKey = rt?.apiKey?.trim() || envKeyVal || null;
    const baseUrl = rt?.baseUrl?.trim() || envBase || this.config.defaultBaseUrl;
    const model = rt?.model?.trim() || envModel || this.config.defaultModel;
    const enabled = rt ? rt.enabled : true;
    const source: RunnerConfigSummary['source'] = rt && (rt.apiKey || rt.baseUrl || rt.model || !requiresApiKey) ? 'web-ui'
      : apiKey || envBase || envModel ? 'env'
      : !requiresApiKey && this.config.isLocalAvailable?.() ? 'auto-detected' : 'none';
    const available = enabled && (requiresApiKey ? Boolean(apiKey) : Boolean(source !== 'none' || this.config.isLocalAvailable?.()));
    return { rt, requiresApiKey, apiKey, baseUrl, model, enabled, available, source };
  }

  get info(): RunnerInfo {
    const e = this.resolveEffective(), vendor = inferVendorLabel(this.config.provider, e.baseUrl);
    const detail = !e.enabled ? '已在模型配置面板中手动停用'
      : e.available ? (e.source === 'web-ui' ? `已由控制台在线配置 (${vendor} · ${e.model})` : e.source === 'auto-detected' ? `已自动探测到本机在线服务 (${e.baseUrl})` : `已加载环境变量 ${this.config.envKey || this.config.baseUrlEnvKey} (${vendor} · ${e.model})`)
      : e.requiresApiKey ? `可在「AI 模型配置」免重启填入密钥，或设置 ${this.config.envKey}` : '启动本机 Ollama (11434) 或在「AI 模型配置」指定地址即可免 Key 使用';
    return {
      id: this.config.id, name: this.config.name, kind: 'api', available: e.available, detail,
      description: this.config.provider === 'ollama' ? `免 API Key 直连本地 Ollama / vLLM / LM Studio (${e.model})，流式实时输出代码` : `直连 ${vendor} 流式 API (${e.model})，支持 Aider 式精准补丁与实时成本计量`,
      configurable: true, requiresApiKey: e.requiresApiKey, activeModel: e.model, activeBaseUrl: e.baseUrl, configSource: e.source,
    };
  }

  getConfigSummary(): RunnerConfigSummary {
    const e = this.resolveEffective();
    return {
      runnerId: this.config.id, name: this.config.name, provider: this.config.provider, requiresApiKey: e.requiresApiKey,
      hasApiKey: Boolean(e.apiKey), maskedKeyHint: maskKeyHint(e.apiKey), baseUrl: e.rt?.baseUrl ?? null,
      defaultBaseUrl: this.config.defaultBaseUrl, model: e.model, defaultModel: this.config.defaultModel,
      enabled: e.enabled, available: e.available, source: e.source, updatedAt: e.rt?.updatedAt ?? null,
    };
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    const eff = this.resolveEffective();
    if (!eff.enabled) throw new Error(`Runner "${this.config.id}" 已停用，请在「AI 模型配置」中启用`);
    if (eff.requiresApiKey && !eff.apiKey) throw new Error(`API Runner "${this.config.id}" 尚未配置密钥：请点击控制台「AI 模型配置」免重启填入，或配置环境变量 ${this.config.envKey}`);
    if (ctx.signal?.aborted) throw new Error('RUN_CANCELLED');
    const apiKey = eff.apiKey ?? 'ollama';

    if (ctx.role === 'code-reviewer') {
      const { text, usage } = await this.callProvider(apiKey, eff.baseUrl, eff.model, 'You are an independent read-only adversarial code reviewer. Output valid JSON only.', buildStagePrompt(ctx, { includeWorkspaceSnapshot: false }), ctx.signal, ctx.onLog, { jsonMode: true });
      return { summary: `[${this.config.id}] 独立对抗式代码审查完成`, filesWritten: [], rawOutput: redactSecrets(text).slice(0, 8000), usage };
    }

    const systemPrompt = [
      'You are an autonomous software engineering agent inside ForgeFlow.',
      'CRITICAL RUNTIME CONSTRAINT: Stateless direct-API mode with NO external tool runtime. NEVER emit <seed:tool_call>, <tool_call>, <function>, file_view, bash, or empty <<<FILE>>> blocks.',
      'All relevant workspace source files, locked acceptance tests, and specifications are ALREADY included inline below.',
      'Output deliverables verbatim using zero-escape fenced file blocks:',
      'SUMMARY: <concise summary>', 'ROOT_CAUSE: <optional one-line root cause when repairing>',
      '<<<FILE: relative/path/to/file.ext>>>', '<complete raw file content — NO placeholders, NO triple backticks, NO <<<<<<< SEARCH inside <<<FILE>>> blocks>', '<<<END_FILE>>>',
      'Or for small edits to shown files, emit standalone Aider SEARCH/REPLACE blocks (`FILE: path` + `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`) OUTSIDE of <<<FILE>>> blocks.',
    ].join('\n');

    const userPrompt = buildStagePrompt(ctx, { includeWorkspaceSnapshot: true });
    const vendor = inferVendorLabel(this.config.provider, eff.baseUrl);
    const reasoningEffort: 'low' | 'medium' = !eff.baseUrl.toLowerCase().includes('volces.com') && (ctx.stageId === 'S3_TASKS_TESTS' || ctx.stageId === 'S4_BUILD_HEAL') ? 'medium' : 'low';
    const t0 = Date.now();
    ctx.onLog?.(`▶ 任务目标：${describeObjective(ctx)}\n  ↳ 模型引擎：${eff.model}（${vendor} · 已载入工作区源码与契约 ${(userPrompt.length / 1024).toFixed(1)} KB）\n`, 'stdout');

    const lockedSet = new Set<string>([...(ctx.lockedTestFiles ?? []), ...(ctx.repairContext?.lockedTestFiles ?? [])]);
    if (ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S5_STAGE_VERIFY') {
      try {
        const lockAbs = path.join(ctx.workspacePath, '.pipeline/test-lock.json');
        if (fs.existsSync(lockAbs)) for (const lf of Object.keys((JSON.parse(fs.readFileSync(lockAbs, 'utf8')) as { files?: Record<string, string> }).files ?? {})) lockedSet.add(lf);
      } catch { /* ignore */ }
    }
    const lockedLower = new Set([...lockedSet].map((f) => normRel(f).toLowerCase()));
    const isLocked = (p: string) => lockedLower.has(normRel(p).toLowerCase());
    const filterLocked = (cand: StructuredFileResponse, log: boolean): StructuredFileResponse => !lockedSet.size ? cand : {
      ...cand,
      files: cand.files.filter((f) => !isLocked(f.path) || (log && ctx.onLog?.(`⚠ 已自动跳过受保护的锁定验收文件修改：${f.path}\n`, 'stdout'), false)),
      patches: cand.patches.filter((p) => !isLocked(p.path) || (log && ctx.onLog?.(`⚠ 已自动跳过受保护的锁定验收文件补丁：${p.path}\n`, 'stdout'), false)),
    };

    let rawText = '', usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 }, reusedToolText = false;
    const enableToolLoop = process.env.FORGEFLOW_AGENT_TOOL_LOOP !== 'false'
      && ['anthropic', 'openai', 'ollama'].includes(this.config.provider)
      && (ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S3_TASKS_TESTS')
      && ['fullstack-coder', 'repair-engineer', 'qa-engineer'].includes(ctx.role);

    if (enableToolLoop) {
      ctx.onLog?.('🛠 启动多轮 Tool-Use Coding Agent 模式（read_file / search_code / edit_file / write_file / run_check）\n', 'stdout');
      try {
        const tr = await runToolUseCodingLoop({
          protocol: this.config.provider as 'openai' | 'anthropic' | 'ollama', apiKey, baseUrl: eff.baseUrl, model: eff.model,
          systemPrompt, userPrompt, workspacePath: ctx.workspacePath, lockedFiles: lockedSet, reasoningEffort, signal: ctx.signal, onLog: ctx.onLog, label: this.config.id,
        });
        if (tr.completed && tr.filesWritten.length > 0) {
          return {
            summary: `[${this.config.id} · Tool-Loop ${tr.turnsUsed}轮] ${tr.summary}`, rootCause: tr.rootCause,
            filesWritten: tr.filesWritten, skippedReadonlyFiles: tr.skippedReadonlyFiles.length ? tr.skippedReadonlyFiles : undefined,
            rawOutput: tr.rawOutput.slice(0, 8000), usage: tr.usage,
          };
        }
        if (tr.turnsUsed >= 1 && tr.rawOutput.trim()) { rawText = tr.rawOutput; usage = tr.usage; reusedToolText = true; }
        else ctx.onLog?.('ⓘ 端点未支持原生 tools，自动无缝回退单轮结构化文件生成模式...\n', 'stdout');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === 'RUN_CANCELLED') throw e;
        ctx.onLog?.(`ⓘ Tool-Use 模式降级回退单轮生成：${msg.slice(0, 140)}\n`, 'stdout');
      }
    }

    if (!reusedToolText) {
      const r = await this.callProvider(apiKey, eff.baseUrl, eff.model, systemPrompt, userPrompt, ctx.signal, ctx.onLog, { reasoningEffort });
      rawText = r.text; usage = r.usage;
    }

    let parsed: StructuredFileResponse | null = null, firstErr: Error | null = null;
    try {
      const cand = filterLocked(parseStructuredJson(rawText), false);
      for (const f of cand.files) { const err = validateFileWriteIntegrity(ctx.workspacePath, f.path, f.content); if (err) throw new Error(err); }
      if (cand.files.length || cand.patches.length) parsed = filterLocked(parseStructuredJson(rawText), true);
    } catch (e) { firstErr = e instanceof Error ? e : new Error(String(e)); }

    if (!parsed) {
      ctx.onLog?.('⚠ 模型首轮输出包含工具调用标签或空文件块，正在自动纠偏并重新生成有效产物 (1/1)...\n', 'stderr');
      const corr = [
        userPrompt, '',
        `[SYSTEM AUTO-CORRECTION]: Previous output could not be applied (${firstErr?.message.slice(0, 180) ?? 'no editable files/patches'}).`,
        `NO tool runtime exists and empty <<<FILE>>> blocks are invalid.${lockedSet.size ? ` Do NOT output locked files (${[...lockedSet].join(', ')}).` : ''}`,
        'Output complete runnable files right now using SUMMARY: ... and <<<FILE: path>>>...<<<END_FILE>>>.',
      ].join('\n');
      const retry = await this.callProvider(apiKey, eff.baseUrl, eff.model, systemPrompt, corr, ctx.signal, ctx.onLog, { reasoningEffort });
      rawText = retry.text; usage = addUsage(usage, retry.usage);
      parsed = filterLocked(parseStructuredJson(rawText), true);
      if (!parsed.files.length && !parsed.patches.length) {
        throw new Error(`模型纠偏后仍未产出可写源码文件（可能仅尝试修改了锁定的验收测试文件：${[...lockedSet].join(', ')}）`);
      }
    }

    const written: string[] = [], skippedReadonly: string[] = [];
    const fullSet = new Set(parsed.files.map((f) => normRel(f.path)));
    const patches = parsed.patches.filter((p) => {
      const rel = normRel(p.path);
      if (fullSet.has(rel)) return false;
      if (READONLY_KIT_FILES.has(rel) && fs.existsSync(path.join(ctx.workspacePath, rel))) {
        if (!skippedReadonly.includes(rel)) skippedReadonly.push(rel);
        ctx.onLog?.(`ⓘ 已跳过只读内置动效/3D 引擎补丁（防止破坏动效契约）：${rel}\n`, 'stdout');
        return false;
      }
      return true;
    });

    if (patches.length) {
      const failed: { patch: FilePatchOperation; errorMessage: string }[] = [];
      for (const p of patches) {
        try {
          for (const done of applySearchReplacePatches(ctx.workspacePath, [p], lockedSet)) {
            ctx.onLog?.(`✎ 已应用增量补丁：${done}\n`, 'stdout');
            if (!written.includes(done)) written.push(done);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.startsWith('PATCH_')) failed.push({ patch: p, errorMessage: msg }); else throw err;
        }
      }
      if (failed.length) {
        ctx.onLog?.(`⚠ 增量补丁未精确匹配磁盘最新源码（${failed.map((f) => f.patch.path).join(', ')}），正在载入目标文件完整源码自动纠偏 (1/1)...\n`, 'stderr');
        const snaps = failed.map(({ patch, errorMessage }) => {
          const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(ctx.workspacePath, patch.path, lockedSet);
          const hunks = patch.edits.map((ed, i) => `Attempted Edit #${i + 1}:\n<<<<<<< SEARCH\n${ed.search}\n=======\n${ed.replace}\n>>>>>>> REPLACE`).join('\n\n');
          return fs.existsSync(absPath)
            ? `FAILED PATCH TARGET: ${normalized}\nError: ${errorMessage}\n\n${hunks}\n\n--- CURRENT ON-DISK FILE: ${normalized} ---\n${redactSecrets(fs.readFileSync(absPath, 'utf8')).slice(0, 48_000)}\n--- END FILE ---`
            : `FAILED PATCH TARGET: ${normalized}\nError: ${errorMessage} (file does not exist yet — create via <<<FILE: ${normalized}>>>)\n\n${hunks}`;
        });
        const retryPrompt = [
          `You are role "${ctx.role}" in stage "${ctx.stageId}" for project "${ctx.projectName}".`,
          ctx.slice ? `Active Slice: ${ctx.slice.id} — ${ctx.slice.title}\n${ctx.slice.description}` : '',
          ctx.repairContext ? `Active Repair (${ctx.repairContext.gateLayer}):\n${extractFocusedFailureLog(ctx.repairContext.errorOutput, 3000)}` : '',
          lockedSet.size ? `LOCKED FILES (DO NOT OUTPUT): ${[...lockedSet].join(', ')}` : '',
          '\n[SYSTEM PATCH AUTO-CORRECTION]: Integrate your changes cleanly and output COMPLETE updated file(s) using `<<<FILE: path>>>...<<<END_FILE>>>`.',
          snaps.join('\n\n'),
        ].filter(Boolean).join('\n');
        const pr = await this.callProvider(apiKey, eff.baseUrl, eff.model, systemPrompt, retryPrompt, ctx.signal, ctx.onLog, { reasoningEffort });
        rawText = `${rawText}\n${pr.text}`; usage = addUsage(usage, pr.usage);
        const healed = filterLocked(parseStructuredJson(pr.text), true);
        if (!healed.files.length && !healed.patches.length) throw new Error(failed[0]!.errorMessage);
        const hSet = new Set(healed.files.map((f) => normRel(f.path)));
        const hPatches = healed.patches.filter((p) => !hSet.has(normRel(p.path)));
        if (hPatches.length) {
          for (const done of applySearchReplacePatches(ctx.workspacePath, hPatches, lockedSet)) {
            ctx.onLog?.(`✎ 已应用纠偏增量补丁：${done}\n`, 'stdout');
            if (!written.includes(done)) written.push(done);
          }
        }
        const merged = new Map(parsed.files.map((f) => [normRel(f.path), f]));
        for (const f of healed.files) merged.set(normRel(f.path), f);
        parsed = { ...parsed, summary: parsed.summary || healed.summary, rootCause: parsed.rootCause ?? healed.rootCause, files: [...merged.values()] };
      }
    }

    for (const file of parsed.files) {
      const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(ctx.workspacePath, file.path, lockedSet);
      if (READONLY_KIT_FILES.has(normalized) && fs.existsSync(absPath)) {
        if (!skippedReadonly.includes(normalized)) skippedReadonly.push(normalized);
        ctx.onLog?.(`ⓘ 已跳过只读内置动效/3D 引擎文件（防止破坏动效契约）：${normalized}\n`, 'stdout');
        continue;
      }
      const err = validateFileWriteIntegrity(ctx.workspacePath, normalized, file.content);
      if (err) throw new Error(err);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, file.content, 'utf8');
      ctx.onLog?.(`✓ 已写入文件：${normalized}（${file.content.split(/\r?\n/).length} 行 · ${(Buffer.byteLength(file.content, 'utf8') / 1024).toFixed(1)} KB）\n`, 'stdout');
      if (!written.includes(normalized)) written.push(normalized);
    }

    ctx.onLog?.(`✓ 阶段生成完成（耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · Token ${usage.inputTokens} in / ${usage.outputTokens} out · $${usage.estimatedCostUsd.toFixed(4)}）\n`, 'stdout');
    return {
      summary: parsed.summary || `[${this.config.id}] 完成 ${ctx.stageId}`, rootCause: parsed.rootCause,
      filesWritten: written, skippedReadonlyFiles: skippedReadonly.length ? skippedReadonly : undefined,
      rawOutput: redactSecrets(rawText).slice(0, 8000), usage,
    };
  }

  async testConnection(override?: { apiKey?: string | null; baseUrl?: string | null; model?: string | null }): Promise<LlmConnectivityTestResult> {
    const eff = this.resolveEffective();
    const apiKey = override?.apiKey?.trim() || eff.apiKey || (eff.requiresApiKey ? '' : 'ollama');
    const rawBaseUrl = override?.baseUrl?.trim() || eff.baseUrl;
    const model = override?.model?.trim() || eff.model;
    const protocol: ApiRunnerConfig['provider'] = this.config.provider === 'openai' && isAnthropicProtocolUrl(rawBaseUrl) ? 'anthropic' : this.config.provider;
    const vendor = inferVendorLabel(protocol, rawBaseUrl), t0 = Date.now();
    let endpointUrl = rawBaseUrl;
    const resObj = (ok: boolean, extra: Partial<LlmConnectivityTestResult>): LlmConnectivityTestResult => ({
      ok, runnerId: this.config.id, vendor, protocol, endpointUrl, model, latencyMs: Date.now() - t0, ...extra,
    });
    if (eff.requiresApiKey && !apiKey) return resObj(false, { latencyMs: 0, error: '请先填入 API Key 再测试连通性' });

    try {
      if (protocol === 'openai' || protocol === 'ollama') {
        endpointUrl = `${normalizeOpenAiCompatibleBaseUrl(rawBaseUrl)}/chat/completions`;
        const res = await fetchWithRetry(endpointUrl, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: 'Reply with OK' }] }),
        }, { maxRetries: 0, timeoutMs: 25_000, streamMode: true, label: `${this.config.id}:ping` });
        if (!res.ok) return resObj(false, { error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}` });
        let snippet = '';
        if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream') && res.body) {
          const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
          try {
            while (!snippet) {
              const { done, value } = await Promise.race([reader.read(), new Promise<never>((_, r) => setTimeout(() => r(new Error('等待首个流式 Token 超时 (20s)')), 20_000))]);
              if (done) break;
              buf += dec.decode(value, { stream: true });
              for (const l of buf.split('\n')) {
                if (!l.trim().startsWith('data:')) continue;
                const p = l.trim().slice(5).trim();
                if (!p || p === '[DONE]') continue;
                try {
                  const j = JSON.parse(p) as { error?: { message?: string }; choices?: { delta?: { content?: string; reasoning_content?: string }; message?: { content?: string } }[] };
                  if (j.error?.message) throw new Error(j.error.message);
                  const tok = j.choices?.[0]?.delta?.content || j.choices?.[0]?.delta?.reasoning_content || j.choices?.[0]?.message?.content || '';
                  if (tok.trim()) { snippet = tok.trim().slice(0, 60); break; }
                } catch (e) { if (e instanceof Error && !e.message.includes('JSON')) throw e; }
              }
            }
          } finally { void reader.cancel().catch(() => {}); }
        } else {
          const j = (await res.json()) as { error?: { message?: string }; choices?: { message?: { content?: string; reasoning_content?: string } }[] };
          if (j.error?.message) throw new Error(j.error.message);
          snippet = (j.choices?.[0]?.message?.content || j.choices?.[0]?.message?.reasoning_content || 'OK').trim().slice(0, 60);
        }
        return resObj(true, { replySnippet: snippet || 'SSE Stream Connected' });
      }

      if (protocol === 'anthropic') {
        endpointUrl = buildAnthropicMessagesUrl(rawBaseUrl);
        const body = JSON.stringify({ model, max_tokens: 32, messages: [{ role: 'user', content: 'Reply with OK' }] });
        const send = (authBearer: boolean) => fetchWithRetry(endpointUrl, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', ...(authBearer ? { authorization: `Bearer ${apiKey}` } : {}) }, body,
        }, { maxRetries: 0, timeoutMs: 25_000, label: `${this.config.id}:ping` });
        let res = await send(false);
        if ((res.status === 401 || res.status === 403) && !/anthropic\.com/i.test(endpointUrl)) res = await send(true);
        return res.ok ? resObj(true, { replySnippet: 'Anthropic Messages Connected' }) : resObj(false, { error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}` });
      }

      endpointUrl = `${validateLlmBaseUrl(rawBaseUrl).replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetchWithRetry(`${endpointUrl}?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }] }),
      }, { maxRetries: 0, timeoutMs: 25_000, label: `${this.config.id}:ping` });
      return res.ok ? resObj(true, { replySnippet: 'Gemini Connected' }) : resObj(false, { error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}` });
    } catch (err) {
      return resObj(false, { error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  }

  private async callProvider(
    apiKey: string, baseUrl: string, model: string, system: string, user: string,
    signal?: AbortSignal, onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void,
    options?: { jsonMode?: boolean; reasoningEffort?: 'low' | 'medium' }
  ): Promise<{ text: string; usage: AgentUsageMetrics }> {
    const conv: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: user }];
    let combined = '', totalUsage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    for (let turn = 0; turn <= 2; turn++) {
      const r = await this.callProviderSingleTurn(apiKey, baseUrl, model, system, conv, signal, onLog, options);
      combined += r.text;
      totalUsage = addUsage(totalUsage, r.usage);
      const hitCeiling = ['length', 'max_tokens', 'MAX_TOKENS'].includes(r.finishReason ?? '') || hasUnclosedFencedFileBlock(combined);
      if (!hitCeiling || !r.text.trim() || turn === 2) break;
      onLog?.(`\n[${this.config.id}] 单轮输出达到 max_tokens 上限，正在自动无缝续写 (${turn + 1}/2)...\n`, 'stdout');
      conv.push({ role: 'assistant', content: r.text }, { role: 'user', content: 'Your previous output reached max_tokens and was cut off mid-stream. Continue outputting IMMEDIATELY from the exact character where you stopped. Do NOT repeat earlier text and do NOT add any preamble.' });
    }
    return { text: combined || '{}', usage: totalUsage };
  }

  private async callProviderSingleTurn(
    apiKey: string, baseUrl: string, model: string, system: string,
    conversation: { role: 'user' | 'assistant'; content: string }[],
    signal?: AbortSignal, onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void,
    options?: { jsonMode?: boolean; reasoningEffort?: 'low' | 'medium' }
  ): Promise<{ text: string; finishReason: string | null; usage: AgentUsageMetrics }> {
    const isLocal = this.config.provider === 'ollama';
    const proto: ApiRunnerConfig['provider'] = this.config.provider === 'openai' && isAnthropicProtocolUrl(baseUrl) ? 'anthropic' : this.config.provider;
    const promptChars = system.length + conversation.reduce((a, m) => a + m.content.length, 0);
    const mkUsage = (inTok: number, outTok: number, textLen: number, inRate: number, outRate: number): AgentUsageMetrics => {
      const i = inTok || Math.ceil(promptChars / 4), o = outTok || Math.ceil(textLen / 4);
      return { inputTokens: i, outputTokens: o, estimatedCostUsd: isLocal ? 0 : Number(((i * inRate + o * outRate) / 1_000_000).toFixed(4)) };
    };

    if (proto === 'openai' || proto === 'ollama') {
      const cleanBase = normalizeOpenAiCompatibleBaseUrl(baseUrl), vendor = inferVendorLabel(proto, cleanBase);
      const isReasoner = /reasoner|\br1\b|qwq|thinking|ark-code/i.test(model);
      const maxTokens = Math.max(4096, Number(process.env.OPENAI_MAX_TOKENS ?? 16384) || 16384);
      const msgs = [{ role: 'system', content: system }, ...conversation];
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
      const post = (body: Record<string, unknown>) => fetchWithRetry(`${cleanBase}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, { signal, onLog, streamMode: true, label: this.config.id });
      let res = await post({
        model, stream: true, messages: msgs,
        ...(!isLocal ? { max_tokens: maxTokens, stream_options: { include_usage: true } } : {}),
        ...(!isLocal && (/volces\.com|\/api\/plan\/v3/i.test(cleanBase) || /ark|seed|doubao/i.test(model) || isReasoner) ? { reasoning_effort: options?.reasoningEffort ?? 'low' } : {}),
        ...(options?.jsonMode && !isReasoner ? { response_format: { type: 'json_object' } } : {}),
      });
      if (res.status === 400 || res.status === 422) res = await post({ model, stream: true, ...(isLocal ? {} : { max_tokens: 8192 }), messages: msgs });
      if (res.status === 400 || res.status === 422) res = await post({ model, stream: true, messages: msgs });
      if (!res.ok) throw new Error(`${isLocal ? 'Ollama/Local' : vendor} API error ${res.status}: ${redactSecrets(await res.text())}`);

      if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
        let text = '', finishReason: string | null = null, inTok = 0, outTok = 0, streamErr: string | null = null;
        const logBuf = new LiveStreamLogBuffer(onLog);
        await readSseDataLines(res, (data) => {
          if (!data || data === '[DONE]') return;
          try {
            const c = JSON.parse(data) as { error?: { message?: string }; choices?: { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string }; message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
            if (c.error?.message) { streamErr = `${vendor} stream error: ${redactSecrets(c.error.message)}`; return; }
            const ch = c.choices?.[0];
            if (ch?.finish_reason) finishReason = ch.finish_reason;
            if (ch?.delta?.reasoning_content) logBuf.pushReasoning(ch.delta.reasoning_content);
            const piece = ch?.delta?.content ?? ch?.message?.content ?? '';
            if (piece) { text += piece; logBuf.pushContent(piece); }
            if (c.usage) { inTok = c.usage.prompt_tokens ?? inTok; outTok = c.usage.completion_tokens ?? outTok; }
          } catch { /* ignore */ }
        }, { signal });
        logBuf.flush();
        if (streamErr) throw new Error(streamErr);
        return { text, finishReason, usage: mkUsage(inTok, outTok, text.length, 2, 8) };
      }
      const j = (await res.json()) as { error?: { message?: string }; choices?: { finish_reason?: string | null; message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      if (j.error?.message) throw new Error(`${vendor} API error: ${redactSecrets(j.error.message)}`);
      const text = j.choices?.[0]?.message?.content ?? '';
      return { text, finishReason: j.choices?.[0]?.finish_reason ?? null, usage: mkUsage(j.usage?.prompt_tokens ?? 0, j.usage?.completion_tokens ?? 0, text.length, 2, 8) };
    }

    if (proto === 'anthropic') {
      const url = buildAnthropicMessagesUrl(baseUrl), vendor = inferVendorLabel('anthropic', baseUrl);
      const body = JSON.stringify({ model, max_tokens: Math.max(4096, Number(process.env.ANTHROPIC_MAX_TOKENS ?? 16384) || 16384), stream: true, system, messages: conversation });
      const send = (bearer: boolean) => fetchWithRetry(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', ...(bearer ? { authorization: `Bearer ${apiKey}` } : {}) }, body,
      }, { signal, onLog, streamMode: true, label: this.config.id });
      let res = await send(false);
      if ((res.status === 401 || res.status === 403) && !/anthropic\.com/i.test(url)) res = await send(true);
      if (!res.ok) throw new Error(`${vendor} API error ${res.status}: ${redactSecrets(await res.text())}`);

      if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
        let text = '', finishReason: string | null = null, inTok = 0, outTok = 0;
        const logBuf = new LiveStreamLogBuffer(onLog);
        await readSseDataLines(res, (data) => {
          if (!data || data === '[DONE]') return;
          try {
            const ev = JSON.parse(data) as { type?: string; message?: { usage?: { input_tokens?: number } }; delta?: { text?: string; thinking?: string; stop_reason?: string | null }; usage?: { output_tokens?: number } };
            if (ev.type === 'message_start' && ev.message?.usage?.input_tokens) inTok = ev.message.usage.input_tokens;
            else if (ev.type === 'content_block_delta') {
              if (ev.delta?.thinking) logBuf.pushReasoning(ev.delta.thinking);
              if (ev.delta?.text) { text += ev.delta.text; logBuf.pushContent(ev.delta.text); }
            } else if (ev.type === 'message_delta') {
              if (ev.delta?.stop_reason) finishReason = ev.delta.stop_reason;
              if (ev.usage?.output_tokens) outTok = ev.usage.output_tokens;
            }
          } catch { /* ignore */ }
        }, { signal });
        logBuf.flush();
        return { text, finishReason, usage: mkUsage(inTok, outTok, text.length, 3, 15) };
      }
      const j = (await res.json()) as { stop_reason?: string | null; content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
      const text = j.content?.find((b) => b.type === 'text')?.text ?? '';
      return { text, finishReason: j.stop_reason ?? null, usage: mkUsage(j.usage?.input_tokens ?? 0, j.usage?.output_tokens ?? 0, text.length, 3, 15) };
    }

    const url = `${validateLlmBaseUrl(baseUrl).replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithRetry(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: conversation.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: 16384, ...(options?.jsonMode ? { responseMimeType: 'application/json' } : {}) },
      }),
    }, { signal, onLog, streamMode: true, label: this.config.id });
    if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${redactSecrets(await res.text())}`);

    let text = '', finishReason: string | null = null, inTok = 0, outTok = 0;
    if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      const logBuf = new LiveStreamLogBuffer(onLog);
      await readSseDataLines(res, (data) => {
        if (!data || data === '[DONE]') return;
        try {
          const c = JSON.parse(data) as { candidates?: { finishReason?: string | null; content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } };
          const cand = c.candidates?.[0];
          if (cand?.finishReason) finishReason = cand.finishReason;
          const piece = cand?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
          if (piece) { text += piece; logBuf.pushContent(piece); }
          if (c.usageMetadata) { inTok = c.usageMetadata.promptTokenCount ?? inTok; outTok = c.usageMetadata.candidatesTokenCount ?? outTok; }
        } catch { /* ignore */ }
      }, { signal });
      logBuf.flush();
    } else {
      const rawJson = await res.json();
      for (const it of (Array.isArray(rawJson) ? rawJson : [rawJson]) as { candidates?: { finishReason?: string | null; content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }[]) {
        text += it.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        finishReason = it.candidates?.[0]?.finishReason ?? finishReason;
        inTok = it.usageMetadata?.promptTokenCount ?? inTok;
        outTok = it.usageMetadata?.candidatesTokenCount ?? outTok;
      }
    }
    return { text, finishReason, usage: mkUsage(inTok, outTok, text.length, 1.25, 10) };
  }
}

const isBogusPlaceholder = (raw: string) => {
  const t = raw.trim();
  return !t || /^<(?:seed:tool_call|tool_call|function_calls|invoke)\b/i.test(t) || /<\/(?:seed:tool_call|tool_call|function_calls)>/i.test(t)
    || /^(?:<(?:read|view|cat|open|file_view|noop|placeholder)\b[^>]*\/?>\s*)+$/i.test(t);
};

const extractHunks = (body: string, re: RegExp) => [...body.matchAll(re)].map((m) => ({ search: m[1] ?? '', replace: m[2] ?? '' }));
const SR_RE = /<<<<<<< SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n=======[ \t]*\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
const XML_SR_RE = /<search>[ \t]*\r?\n?([\s\S]*?)\r?\n?<\/search>\s*<replace>[ \t]*\r?\n?([\s\S]*?)\r?\n?<\/replace>/gi;

function hasOrphanedConflictMarkers(filePath: string, rawBody: string): boolean {
  if (['.md', '.txt', '.rst'].includes(path.extname(filePath).toLowerCase())) return false;
  return /^[ \t]*(?:<<<<<<<[ \t]*\S*|=======|>>>>>>>[ \t]*\S*)[ \t]*$/m.test(rawBody)
    || /^\s*<\/?(?:search|replace)>\s*$/im.test(rawBody)
    || (rawBody.trim().length < 240 && /SEARCH\/REPLACE\s+block\s+outside|outside\s+of\s+<<<FILE>>>/i.test(rawBody));
}

export function hasUnclosedFencedFileBlock(text: string): boolean {
  const open = (text.match(/<<<\s*FILE\b[:\s]*[^\r\n>]+>>>/gi) ?? []).length;
  return open > 0 && open > (text.match(/<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>/gi) ?? []).length;
}

export function validateFileWriteIntegrity(workspacePath: string, relPath: string, candidateContent: string): string | null {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, ''), ext = path.extname(norm).toLowerCase();
  const abs = path.resolve(workspacePath, norm);
  if (['.mjs', '.js', '.ts', '.tsx'].includes(ext)) {
    if (!fs.existsSync(abs)) return null;
    const existing = fs.readFileSync(abs, 'utf8');
    const eLines = existing.split(/\r?\n/).length, cLines = candidateContent.split(/\r?\n/).length;
    if (eLines >= 40 && cLines < Math.floor(eLines * 0.25)) {
      const getExp = (s: string) => [...new Set([...s.matchAll(/^\s*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]!))];
      const eExp = getExp(existing), cExp = new Set(getExp(candidateContent)), dropped = eExp.filter((x) => !cExp.has(x));
      if (eExp.length >= 2 && dropped.length >= 2) {
        return `TRUNCATED_MODULE_OVERWRITE: Refused to overwrite "${norm}" (${eLines} lines -> ${cLines} lines) dropping existing exports [${dropped.join(', ')}]`;
      }
    }
    return null;
  }
  if (ext !== '.html' && ext !== '.htm') return null;
  const openSc = (candidateContent.match(/<script\b[^>]*>/gi) ?? []).length, closeSc = (candidateContent.match(/<\/script\s*>/gi) ?? []).length;
  if (openSc > closeSc) return `TRUNCATED_HTML_FILE: Refused to write "${norm}" with unclosed <script> tag (${openSc} opened vs ${closeSc} closed)`;
  const openSt = (candidateContent.match(/<style\b[^>]*>/gi) ?? []).length, closeSt = (candidateContent.match(/<\/style\s*>/gi) ?? []).length;
  if (openSt > closeSt) return `TRUNCATED_HTML_FILE: Refused to write "${norm}" with unclosed <style> tag (${openSt} opened vs ${closeSt} closed)`;
  if (/(?:<!doctype\s+html|<html\b|<body\b)/i.test(candidateContent) && !/<\/(?:html|body)\s*>/i.test(candidateContent)) {
    return `TRUNCATED_HTML_FILE: Refused to write "${norm}" missing closing </body>/</html> tag`;
  }
  if (!fs.existsSync(abs)) return null;
  const existing = fs.readFileSync(abs, 'utf8');
  if (!(/<!doctype\s+html|<html\b/i.test(existing) && /<body\b/i.test(existing))) return null;
  if (!(/<!doctype\s+html|<html\b/i.test(candidateContent) && /<body\b/i.test(candidateContent))) {
    return `CORRUPTED_HTML_OVERWRITE: Refused to overwrite full HTML document "${norm}" (${existing.length} bytes) with a non-HTML fragment (${candidateContent.trim().length} bytes)`;
  }
  if (norm === 'public/index.html' && existing.length >= 6000 && candidateContent.length < Math.floor(existing.length * 0.3) && fs.existsSync(path.join(workspacePath, '.pipeline/design-prototype.html'))) {
    return `PROTOTYPE_DOWNGRADE_BLOCKED: Refused to shrink promoted design shell "public/index.html" from ${existing.length} bytes to ${candidateContent.length} bytes`;
  }
  return null;
}

function classifyDeliverable(filePath: string, body: string, files: { path: string; content: string }[], patchMap: Map<string, { search: string; replace: string }[]>): void {
  if (!filePath || isBogusPlaceholder(body)) return;
  if (body.includes('<<<<<<< SEARCH')) {
    const edits = extractHunks(body, SR_RE);
    if (edits.length) patchMap.set(filePath, [...(patchMap.get(filePath) ?? []), ...edits]);
  } else if (/<search>[\s\S]*?<\/search>\s*<replace>[\s\S]*?<\/replace>/i.test(body)) {
    const edits = extractHunks(body, XML_SR_RE);
    if (edits.length) patchMap.set(filePath, [...(patchMap.get(filePath) ?? []), ...edits]);
  } else if (hasOrphanedConflictMarkers(filePath, body)) {
    throw new Error(`CORRUPTED_CONFLICT_MARKERS: File block for ${filePath} contains unresolved diff/patch markers`);
  } else {
    const idx = files.findIndex((f) => f.path === filePath);
    if (idx >= 0) files[idx] = { path: filePath, content: body }; else files.push({ path: filePath, content: body });
  }
}

function parseFencedFileBlocks(text: string): StructuredFileResponse | null {
  if (!/<<<\s*FILE\b[:\s]*[^\r\n>]+>>>/i.test(text)) return null;
  const files: { path: string; content: string }[] = [], patchMap = new Map<string, { search: string; replace: string }[]>();
  const re = /<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>[ \t]*\r?\n([\s\S]*?)(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|(?=<<<\s*FILE\b)|$)/gi;
  for (const m of text.matchAll(re)) {
    const fp = (m[1] ?? '').trim().replace(/^[`"']+|[`"']+$/g, '').trim();
    let body = m[2] ?? '';
    if (!fp.toLowerCase().endsWith('.md')) {
      const f = body.trim().match(/^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/);
      if (f?.[1] !== undefined) body = `${f[1]}\n`;
    }
    classifyDeliverable(fp, body, files, patchMap);
  }
  const outside = text.replace(/<<<\s*FILE\b[:\s]*[^\r\n>]+?\s*>>>[ \t]*\r?\n[\s\S]*?(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|$)/gi, '\n');
  for (const s of parseSearchReplaceBlocks(outside)) patchMap.set(s.path, [...(patchMap.get(s.path) ?? []), ...s.edits]);
  const patches: FilePatchOperation[] = [...patchMap.entries()].map(([p, edits]) => ({ path: p, edits }));
  if (!files.length && !patches.length) return null;
  return {
    summary: text.match(/^\s*SUMMARY:\s*(.+)$/im)?.[1]?.trim() || `Generated ${files.length} file(s)${patches.length ? ` and ${patches.length} patch(es)` : ''}`,
    rootCause: text.match(/^\s*ROOT_CAUSE:\s*(.+)$/im)?.[1]?.trim(),
    files, patches,
  };
}

function fallbackSalvage(cleaned: string, withoutThinking: string): StructuredFileResponse | null {
  const start = cleaned.indexOf('{');
  if (start >= 0 && /"files"\s*:\s*\[/.test(cleaned)) {
    const slice = cleaned.slice(start), files: { path: string; content: string }[] = [];
    let lastEnd = 0;
    for (const m of slice.matchAll(/"path"\s*:\s*"((?:[^"\\]|\\.)+)"\s*,\s*"content"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      try {
        const p = JSON.parse(`"${m[1]}"`) as string, c = JSON.parse(`"${m[2]}"`) as string;
        if (p && c) files.push({ path: p, content: c });
        lastEnd = (m.index ?? 0) + m[0].length;
      } catch { /* skip */ }
    }
    const tr = slice.slice(lastEnd).match(/"path"\s*:\s*"((?:[^"\\]|\\.)+)"\s*,\s*"content"\s*:\s*"([\s\S]+)$/);
    if (tr?.[1] && tr[2]) {
      try {
        const p = JSON.parse(`"${tr[1]}"`) as string, c = JSON.parse(`"${tr[2].replace(/\\$/, '')}"`) as string;
        if (p && c.trim().length >= 80 && !files.some((f) => f.path === p)) files.push({ path: p, content: `${c}\n` });
      } catch { /* skip */ }
    }
    if (files.length) {
      let summary = `Recovered ${files.length} file(s) from partial JSON stream`;
      const sm = slice.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1];
      if (sm) try { summary = JSON.parse(`"${sm}"`) as string; } catch { /* default */ }
      return { summary, files, patches: [] };
    }
  }
  const mdFiles: { path: string; content: string }[] = [];
  for (const m of withoutThinking.matchAll(/(?:^|\n)(?:#{1,4}\s*|\*\*|File:\s*|文件[:：]\s*)`?((?:\.pipeline\/|[a-zA-Z0-9_-]+\/)[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+|DESIGN\.md|package\.json)`?\*\*?[ \t]*\r?\n+```[\w-]*\r?\n([\s\S]*?)\r?\n```/g)) {
    const fp = (m[1] ?? '').trim(), body = m[2] ?? '';
    if (fp && body.trim()) {
      const idx = mdFiles.findIndex((f) => f.path === fp);
      if (idx >= 0) mdFiles[idx] = { path: fp, content: `${body}\n` }; else mdFiles.push({ path: fp, content: `${body}\n` });
    }
  }
  if (mdFiles.length) return { summary: `Extracted ${mdFiles.length} file(s) from labeled code blocks`, files: mdFiles, patches: parseSearchReplaceBlocks(withoutThinking) };
  const patches = parseSearchReplaceBlocks(withoutThinking);
  return patches.length ? { summary: 'Applied SEARCH/REPLACE diff blocks', files: [], patches } : null;
}

export function parseStructuredJson(raw: string): StructuredFileResponse {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = parseFencedFileBlocks(withoutThinking);
  if (fenced) return fenced;

  const cleaned = withoutThinking.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/, '').trim();
  let parsed: (Partial<StructuredFileResponse> & { files?: unknown }) | null = null;
  try { parsed = JSON.parse(cleaned) as Partial<StructuredFileResponse>; } catch {
    const s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}');
    if (s >= 0 && e > s) try { parsed = JSON.parse(cleaned.slice(s, e + 1)) as Partial<StructuredFileResponse>; } catch { /* fallback */ }
  }
  if (!parsed) {
    const recovered = fallbackSalvage(cleaned, withoutThinking);
    if (recovered) return recovered;
    throw new Error(`模型输出未包含可解析的文件块或完整 JSON（前 160 字：${cleaned.slice(0, 160)}）`);
  }

  const patchMap = new Map<string, { search: string; replace: string }[]>();
  if (Array.isArray(parsed.patches)) {
    for (const p of parsed.patches) {
      if (p && typeof p.path === 'string' && Array.isArray(p.edits) && p.edits.every((e) => e && typeof e.search === 'string' && typeof e.replace === 'string')) {
        patchMap.set(p.path, [...(patchMap.get(p.path) ?? []), ...p.edits]);
      }
    }
  }
  const rawFiles: { path: string; content: string }[] = Array.isArray(parsed.files)
    ? parsed.files.filter((f): f is { path: string; content: string } => Boolean(f && typeof f.path === 'string' && typeof f.content === 'string'))
    : parsed.files && typeof parsed.files === 'object'
      ? Object.entries(parsed.files as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => ({ path: k, content: v as string }))
      : [];

  const safeFiles: { path: string; content: string }[] = [];
  for (const f of rawFiles) classifyDeliverable(f.path.trim(), f.content, safeFiles, patchMap);
  return {
    summary: String(parsed.summary ?? ''),
    rootCause: parsed.rootCause ? String(parsed.rootCause) : undefined,
    files: safeFiles,
    patches: [...patchMap.entries()].map(([p, edits]) => ({ path: p, edits })),
  };
}
