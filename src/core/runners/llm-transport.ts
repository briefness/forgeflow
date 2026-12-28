import { redactSecrets, validateLlmBaseUrl } from '../security.js';
import type { AgentUsageMetrics } from './types.js';

export type LlmProtocol = 'openai' | 'anthropic' | 'gemini' | 'ollama';

export interface FetchRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  streamMode?: boolean;
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  label?: string;
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

const VENDOR_RULES: readonly [string, string][] = [
  ['volces.com/api/plan', '火山方舟 · Agent Plan'],
  ['volces.com/api/coding', '火山方舟 · Coding Plan'],
  ['volces.com', '火山方舟 · 豆包'],
  ['deepseek.com', 'DeepSeek 官方'],
  ['siliconflow.cn', '硅基流动'],
  ['coding.dashscope.aliyuncs.com', '阿里云百炼 · Coding Plan'],
  ['dashscope.aliyuncs.com', '阿里云百炼 · 通义千问'],
  ['bigmodel.cn/api/coding', '智谱 GLM · Coding Plan'],
  ['bigmodel.cn', '智谱 GLM'],
  ['moonshot.cn', '月之暗面 Kimi'],
  ['hunyuan.cloud.tencent.com', '腾讯混元'],
  ['lkeap.cloud.tencent.com', '腾讯混元'],
  ['baidubce.com', '百度千帆'],
  ['openrouter.ai', 'OpenRouter'],
];

export function normalizeOpenAiCompatibleBaseUrl(rawBaseUrl: string): string {
  const clean = validateLlmBaseUrl(rawBaseUrl).replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '');
  try {
    const u = new URL(clean);
    if (!u.pathname || u.pathname === '/') return `${clean}/v1`;
  } catch { /* keep clean url */ }
  return clean;
}

export function buildAnthropicMessagesUrl(rawBaseUrl: string): string {
  const clean = validateLlmBaseUrl(rawBaseUrl)
    .replace(/\/v1\/messages\/?$/i, '')
    .replace(/\/messages\/?$/i, '')
    .replace(/\/+$/, '');
  return /\/v\d+$/i.test(clean) ? `${clean}/messages` : `${clean}/v1/messages`;
}

export function isAnthropicProtocolUrl(baseUrl: string): boolean {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  return /\/(?:api\/|apps\/)?anthropic(?:\/v\d+)?$/i.test(clean) || /volces\.com\/api\/(?:plan|coding)$/i.test(clean);
}

export function maskKeyHint(key?: string | null): string | null {
  const c = key?.trim();
  if (!c) return null;
  return c.length <= 8 ? '••••' : `${c.slice(0, 4)}••••${c.slice(-4)}`;
}

export function inferVendorLabel(provider: LlmProtocol, baseUrl: string): string {
  if (provider === 'ollama') return 'Ollama / Local';
  const lower = baseUrl.toLowerCase();
  return (
    VENDOR_RULES.find(([needle]) => lower.includes(needle))?.[1] ??
    (provider === 'anthropic' ? 'Anthropic Claude' : provider === 'gemini' ? 'Google Gemini' : 'OpenAI 兼容接口')
  );
}

export function resolveTokenPricingPerMillion(params: {
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
}): [inRatePerM: number, outRatePerM: number] {
  if (params.protocol === 'ollama') return [0, 0];
  const sig = `${params.baseUrl} ${params.model}`.toLowerCase();
  const isDomesticCn =
    /volces\.com|volcengine|deepseek|dashscope|aliyuncs|bigmodel|moonshot|ark-|doubao|qwen|glm-|kimi|minimax|baichuan|siliconflow|hunyuan/.test(
      sig
    );
  if (isDomesticCn) return [0.35, 1.4];
  if (params.protocol === 'anthropic') return [3, 15];
  if (params.protocol === 'gemini') return [1.25, 10];
  return [1.25, 5];
}

export function addUsage(a: AgentUsageMetrics, b: AgentUsageMetrics): AgentUsageMetrics {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    estimatedCostUsd: Number((a.estimatedCostUsd + b.estimatedCostUsd).toFixed(4)),
  };
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('RUN_CANCELLED'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('RUN_CANCELLED'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchWithRetry(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options?: FetchRetryOptions
): Promise<Response> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 3);
  const baseDelayMs = Math.max(10, options?.baseDelayMs ?? 600);
  const timeoutMs = Math.max(1000, options?.timeoutMs ?? (Number(process.env.FORGEFLOW_LLM_TIMEOUT_MS ?? 240_000) || 240_000));
  const label = options?.label ?? 'LLM API';
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options?.signal?.aborted) throw new Error('RUN_CANCELLED');
    const connectAbort = new AbortController();
    const connectTimer = setTimeout(
      () => connectAbort.abort(new Error(`${label} 等待首字节响应超时 (${Math.round(timeoutMs / 1000)}s)：请检查 Base URL、网络连通性或模型名称是否正确`)),
      timeoutMs
    );
    const combinedSignal = options?.signal ? AbortSignal.any([options.signal, connectAbort.signal]) : connectAbort.signal;

    try {
      const res = await fetch(url, { ...init, signal: combinedSignal });
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (options?.streamMode && res.ok && ct.includes('text/event-stream')) clearTimeout(connectTimer);
      else if (!res.ok && RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < maxRetries) clearTimeout(connectTimer);
      else connectTimer.unref?.();

      if (res.ok || !RETRYABLE_HTTP_STATUSES.has(res.status) || attempt === maxRetries) return res;
      const ra = Number(res.headers.get('retry-after') ?? '');
      const backoff =
        Number.isFinite(ra) && ra > 0
          ? Math.min(15_000, ra * 1000)
          : Math.min(15_000, baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 120));
      options?.onLog?.(`↻ 模型接口临时繁忙 (HTTP ${res.status})，约 ${(backoff / 1000).toFixed(1)}s 后自动重试 (${attempt + 1}/${maxRetries})…\n`, 'stdout');
      await waitWithSignal(backoff, options?.signal);
    } catch (err) {
      clearTimeout(connectTimer);
      if (options?.signal?.aborted) throw new Error('RUN_CANCELLED');
      lastError =
        connectAbort.signal.aborted && connectAbort.signal.reason instanceof Error
          ? connectAbort.signal.reason
          : err instanceof Error
            ? err
            : new Error(String(err));
      if (attempt === maxRetries) throw lastError;
      const backoff = Math.min(15_000, baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 120));
      options?.onLog?.(`↻ 网络连接短暂波动 (${redactSecrets(lastError.message).slice(0, 80)})，约 ${(backoff / 1000).toFixed(1)}s 后自动重连 (${attempt + 1}/${maxRetries})…\n`, 'stdout');
      await waitWithSignal(backoff, options?.signal);
    }
  }
  throw lastError ?? new Error(`${label} request failed`);
}

export async function readSseDataLines(
  res: Response,
  onEventData: (data: string, eventType: string) => void,
  options?: { signal?: AbortSignal; idleTimeoutMs?: number; maxTotalStreamMs?: number }
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const idleMs = Math.max(5000, options?.idleTimeoutMs ?? (Number(process.env.FORGEFLOW_LLM_STREAM_IDLE_MS ?? 180_000) || 180_000));
  const maxMs = Math.max(idleMs, options?.maxTotalStreamMs ?? 20 * 60_000);
  const startMs = Date.now();
  let carry = '';
  let evType = 'message';
  let parts: string[] = [];

  const dispatch = () => {
    if (parts.length) {
      onEventData(parts.join('\n'), evType);
      parts = [];
    }
    evType = 'message';
  };

  while (true) {
    if (options?.signal?.aborted) {
      void reader.cancel().catch(() => {});
      throw new Error('RUN_CANCELLED');
    }
    if (Date.now() - startMs > maxMs) {
      void reader.cancel().catch(() => {});
      throw new Error(`模型单次流式生成超过安全上限 (${Math.round(maxMs / 60_000)} 分钟)`);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => { void reader.cancel().catch(() => {}); };
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    let chunk: { done: boolean; value?: Uint8Array };
    try {
      chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => {
            void reader.cancel().catch(() => {});
            rej(new Error(`模型流式连接连续 ${Math.round(idleMs / 1000)}s 无新 Token 输出（流空闲超时）`));
          }, idleMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
    }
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

export async function probeOllamaModels(rawBaseUrl?: string | null): Promise<{
  reachable: boolean;
  baseUrl: string;
  models: string[];
  error?: string;
}> {
  const candidate = rawBaseUrl?.trim() || process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434/v1';
  let validatedBase: string;
  try {
    validatedBase = validateLlmBaseUrl(candidate);
  } catch (err) {
    return { reachable: false, baseUrl: candidate, models: [], error: err instanceof Error ? err.message : String(err) };
  }
  try {
    const res = await fetch(`${validatedBase.replace(/\/v1$/i, '')}/api/tags`, { method: 'GET', signal: AbortSignal.timeout(1800) });
    if (!res.ok) return { reachable: false, baseUrl: validatedBase, models: [], error: `HTTP ${res.status}` };
    const json = (await res.json()) as { models?: { name?: string }[] };
    return {
      reachable: true,
      baseUrl: validatedBase,
      models: (json.models ?? []).map((m) => String(m.name ?? '').trim()).filter(Boolean),
    };
  } catch (err) {
    return { reachable: false, baseUrl: validatedBase, models: [], error: err instanceof Error ? err.message : '本机未检测到运行中的 Ollama 服务' };
  }
}

function trimAtNaturalBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  const cut = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('，'), slice.lastIndexOf('、'), slice.lastIndexOf('；'), slice.lastIndexOf(','), slice.lastIndexOf(';'));
  return `${(cut > maxLen * 0.65 ? slice.slice(0, cut) : slice).trimEnd()}…`;
}

function cleanReasoningSentence(raw: string): string | null {
  const clean = raw
    .replace(/<\/?think>/gi, '')
    .replace(/^[\s#*>-]+/, '')
    .replace(/^\d+[.)、]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < 14 || /^(?:```|<<<|<<<<<<<|=======|>>>>>>>|\{|\[|\}|\]|\/\/|\/\*)/.test(clean)) return null;
  if ((clean.match(/"/g)?.length ?? 0) % 2 === 1) return null;
  if (clean.length < 64 && /^(?:we\s+need(?:\s+need)?|i\s+need|i\s+will|i'?ll|i'?m\s+(?:also|now|still|currently)|let'?s|next,?\s+i'?ll|possible\s+approaches|the\s+exact\s+trigger)\b/i.test(clean) && !/\/|\.[A-Za-z0-9]/.test(clean)) return null;
  if (/^(?:import|export|const|let|var|function|return|CREATE\s+TABLE|INSERT\s+INTO|SELECT\s+)\b/i.test(clean)) return null;
  if (/^<(?:seed:tool_call|tool_call|function|parameter|div|span|main|html|head|body|script|style)\b/i.test(clean)) return null;
  return trimAtNaturalBoundary(clean, 240);
}

export class LiveStreamLogBuffer {
  private lastThoughtMs = 0;
  private lastReasoningHeartbeatMs = 0;
  private reasoningBytes = 0;
  private genericThoughtCount = 0;
  private carry = '';
  private inThink = false;
  private win = '';
  private activeFile: string | null = null;
  private activeMode: 'file' | 'patch' | 'json' = 'file';
  private activeFileLines = 0;
  private lastProgressLines = 0;
  private activeFileBytes = 0;
  private lastProgressBytes = 0;
  private rawContentBytes = 0;
  private lastStreamHeartbeatMs = 0;
  private loggedSummary = false;
  private loggedRc = false;
  private readonly thoughts = new Set<string>();
  private readonly thoughtFiles = new Set<string>();
  private readonly files = new Set<string>();
  private readonly allowRootCause: boolean;

  constructor(
    private readonly onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void,
    options?: { allowRootCause?: boolean }
  ) {
    this.allowRootCause = options?.allowRootCause ?? true;
  }

  private emitThought(raw: string, force = false): void {
    if (!this.onLog || this.files.size > 0) return;
    const c = cleanReasoningSentence(raw);
    if (!c || this.thoughts.has(c)) return;
    const now = Date.now();
    const fm = c.match(/\b(?:src|public|tests|migrations|app|backend|\.pipeline)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+\b/)?.[0];
    const isNewFileMention = Boolean(fm && !this.thoughtFiles.has(fm));
    if (!force && this.thoughts.size > 0 && !isNewFileMention) {
      if (this.genericThoughtCount >= 6) {
        if (now - this.lastReasoningHeartbeatMs >= 15_000) {
          this.lastReasoningHeartbeatMs = now;
          this.onLog(`⏳ 模型正在深度推演代码方案（已推演 ${(this.reasoningBytes / 1024).toFixed(1)} KB），即将输出文件改动…\n`, 'stdout');
        }
        return;
      }
      if (now - this.lastThoughtMs < 8000) return;
    }
    this.thoughts.add(c);
    if (fm) this.thoughtFiles.add(fm);
    else this.genericThoughtCount += 1;
    this.lastThoughtMs = now;
    this.lastReasoningHeartbeatMs = now;
    this.onLog(`💭 思考：${redactSecrets(c)}\n`, 'stdout');
  }

  pushReasoning(text: string): void {
    if (!text || !this.onLog) return;
    this.reasoningBytes += Buffer.byteLength(text, 'utf8');
    this.carry += text;
    const re = /[\r\n]+|[。！？!?]+|\.\s+(?=[A-Z\u4e00-\u9fa5])/;
    for (let m = re.exec(this.carry); m; m = re.exec(this.carry)) {
      this.emitThought(this.carry.slice(0, m.index));
      this.carry = this.carry.slice(m.index + m[0].length);
    }
    if (this.carry.length > 380) {
      this.emitThought(this.carry);
      this.carry = '';
    }
  }

  pushContent(text: string): void {
    if (!text || !this.onLog) return;
    let rem = text;
    while (rem) {
      if (this.inThink) {
        const end = rem.toLowerCase().indexOf('</think>');
        if (end < 0) {
          this.pushReasoning(rem);
          return;
        }
        this.pushReasoning(rem.slice(0, end));
        this.inThink = false;
        rem = rem.slice(end + 8);
      } else {
        const start = rem.toLowerCase().indexOf('<think>');
        if (start < 0) break;
        if (start > 0) this.scan(rem.slice(0, start));
        this.inThink = true;
        rem = rem.slice(start + 7);
      }
    }
    if (rem) this.scan(rem);
  }

  private scan(text: string): void {
    const comb = this.win + text;
    this.rawContentBytes += Buffer.byteLength(text, 'utf8');
    if (comb.length > 1400) {
      const nl = comb.indexOf('\n', comb.length - 1400);
      this.win = nl >= 0 ? comb.slice(nl) : comb.slice(-1400);
    } else {
      this.win = comb;
    }
    const isValidSummaryField = (v: string) =>
      v.length >= 2 && !/^(?:<<<|<<<<<<<|---|none|n\/a|null|nil|无|暂无|not\s+applicable)\b/i.test(v);
    const isValidRootCauseField = (v: string) =>
      isValidSummaryField(v) &&
      !/^(?:initial\s+implementation|first\s+pass|greenfield\b|no\s+(?:failure|error|bug)\b|初次实现|首次生成)/i.test(v);
    if (!this.loggedSummary) {
      const s =
        this.win.match(/(?:^|\n)[ \t]*SUMMARY:[ \t]*([^\r\n]+)\r?\n/i)?.[1]?.trim() ??
        this.win.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1]?.trim();
      if (s && isValidSummaryField(s)) {
        this.loggedSummary = true;
        this.onLog?.(`📋 方案摘要：${redactSecrets(s).slice(0, 220)}\n`, 'stdout');
      }
    }
    if (this.allowRootCause && !this.loggedRc) {
      const rc = this.win.match(/(?:^|\n)[ \t]*ROOT_CAUSE:[ \t]*([^\r\n]+)\r?\n/i)?.[1]?.trim();
      if (rc && isValidRootCauseField(rc)) {
        this.loggedRc = true;
        this.onLog?.(`🔍 根因诊断：${redactSecrets(rc).slice(0, 220)}\n`, 'stdout');
      }
    }
    const logFile = (fp: string, icon: string, verb: string, trackMode?: 'file' | 'patch' | 'json') => {
      if (!fp) return;
      if (!this.files.has(fp)) {
        this.files.add(fp);
        if (trackMode) {
          this.activeFile = fp;
          this.activeMode = trackMode;
          this.activeFileLines = 0;
          this.lastProgressLines = 0;
          this.activeFileBytes = 0;
          this.lastProgressBytes = 0;
        }
        this.onLog?.(`${icon} ${verb}：${fp}\n`, 'stdout');
      } else if (trackMode === 'patch') {
        this.activeFile = fp;
        this.activeMode = 'patch';
      }
    };
    for (const m of this.win.matchAll(/<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>/gi)) {
      logFile((m[1] ?? '').trim().replace(/^[`"']+|[`"']+$/g, '').trim(), '📄', '正在编写文件', 'file');
    }
    for (const m of this.win.matchAll(/(?:^|\r?\n)[ \t]*(?:FILE:\s*)?`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`?[ \t]*\r?\n<<<<<<< SEARCH/g)) {
      logFile((m[1] ?? '').trim(), '✎', '正在生成增量补丁', 'patch');
    }
    for (const m of this.win.matchAll(/"path"\s*:\s*"([^"\r\n]+)"/g)) {
      logFile((m[1] ?? '').trim(), '📄', '正在编写文件', 'json');
    }
    if (this.activeFile) {
      if (this.activeMode === 'patch') {
        const nlCount = (text.match(/\n/g) ?? []).length;
        const chunkBytes = Buffer.byteLength(text, 'utf8');
        this.activeFileLines += nlCount;
        this.activeFileBytes += chunkBytes;
        if (this.activeFileLines - this.lastProgressLines >= 120) {
          this.lastProgressLines = this.activeFileLines;
          this.lastProgressBytes = this.activeFileBytes;
          this.onLog?.(`✎ 补丁进度：${this.activeFile}（已生成 ${this.activeFileLines} 行）\n`, 'stdout');
        } else if (this.activeFileBytes - this.lastProgressBytes >= 8192) {
          this.lastProgressLines = this.activeFileLines;
          this.lastProgressBytes = this.activeFileBytes;
          this.onLog?.(`✎ 补丁进度：${this.activeFile}（已生成 ${this.activeFileLines} 行 · ${(this.activeFileBytes / 1024).toFixed(1)} KB）\n`, 'stdout');
        }
      } else if (this.activeMode === 'json') {
        const chunkBytes = Buffer.byteLength(text, 'utf8');
        this.activeFileBytes += chunkBytes;
        if (this.activeFileBytes - this.lastProgressBytes >= 8192) {
          this.lastProgressBytes = this.activeFileBytes;
          this.onLog?.(`📄 编写进度：${this.activeFile}（已生成 ${(this.activeFileBytes / 1024).toFixed(1)} KB）\n`, 'stdout');
        }
      } else {
        const endIdx = text.search(/<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>/i);
        const bodyChunk = endIdx >= 0 ? text.slice(0, endIdx) : text;
        const nlCount = (bodyChunk.match(/\n/g) ?? []).length;
        const chunkBytes = Buffer.byteLength(bodyChunk, 'utf8');
        this.activeFileLines += nlCount;
        this.activeFileBytes += chunkBytes;
        if (this.activeFileLines - this.lastProgressLines >= 150) {
          this.lastProgressLines = this.activeFileLines;
          this.lastProgressBytes = this.activeFileBytes;
          this.onLog?.(`📄 编写进度：${this.activeFile}（已生成 ${this.activeFileLines} 行）\n`, 'stdout');
        } else if (this.activeFileBytes - this.lastProgressBytes >= 8192) {
          this.lastProgressLines = this.activeFileLines;
          this.lastProgressBytes = this.activeFileBytes;
          this.onLog?.(`📄 编写进度：${this.activeFile}（已生成 ${this.activeFileLines} 行 · ${(this.activeFileBytes / 1024).toFixed(1)} KB）\n`, 'stdout');
        }
        if (endIdx >= 0) this.activeFile = null;
      }
    } else if (this.files.size === 0 && this.rawContentBytes >= 2048) {
      const now = Date.now();
      if (this.lastStreamHeartbeatMs === 0) {
        this.lastStreamHeartbeatMs = now;
      } else if (now - this.lastStreamHeartbeatMs >= 12_000) {
        this.lastStreamHeartbeatMs = now;
        this.onLog?.(`⏳ 模型正在流式生成结构化分析结论（已接收 ${(this.rawContentBytes / 1024).toFixed(1)} KB）…\n`, 'stdout');
      }
    }
  }

  flush(): void {
    if (this.carry.trim() && this.thoughts.size === 0) this.emitThought(this.carry, true);
    this.carry = '';
  }
}
