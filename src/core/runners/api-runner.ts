import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRunner,
  AgentTaskContext,
  AgentTaskResult,
  AgentUsageMetrics,
  RunnerConfigSummary,
  RunnerInfo,
  RunnerRuntimeConfig,
} from './types.js';
import { buildStagePrompt } from './cli-runner.js';
import { runToolUseCodingLoop } from './tool-agent-loop.js';
import { extractFocusedFailureLog } from '../anti-loop.js';
import {
  applySearchReplacePatches,
  parseSearchReplaceBlocks,
  type FilePatchOperation,
} from '../repo-map.js';
import {
  assertSafeWorkspaceRelativeWrite,
  redactSecrets,
  validateLlmBaseUrl,
} from '../security.js';

export interface ApiRunnerConfig {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  envKey: string;
  modelEnvKey?: string;
  baseUrlEnvKey?: string;
  defaultModel: string;
  defaultBaseUrl: string;
  requiresApiKey?: boolean;
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null;
  isLocalAvailable?: () => boolean;
}

export interface StructuredFileResponse {
  summary: string;
  rootCause?: string;
  files: { path: string; content: string }[];
  patches: FilePatchOperation[];
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

export interface FetchRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  /** If true, clears the initial connect/first-byte timeout as soon as HTTP headers arrive so long SSE streams are governed by per-chunk idle timeout instead of a fixed wall-clock cutoff. */
  streamMode?: boolean;
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  label?: string;
}

export interface LlmConnectivityTestResult {
  ok: boolean;
  runnerId: string;
  vendor: string;
  protocol: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  endpointUrl: string;
  model: string;
  latencyMs: number;
  replySnippet?: string;
  error?: string;
}

export function normalizeOpenAiCompatibleBaseUrl(rawBaseUrl: string): string {
  const clean = validateLlmBaseUrl(rawBaseUrl)
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');
  try {
    const parsed = new URL(clean);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${clean}/v1`;
    }
  } catch {
    // keep validated url
  }
  return clean;
}

export function buildAnthropicMessagesUrl(rawBaseUrl: string): string {
  const clean = validateLlmBaseUrl(rawBaseUrl)
    .replace(/\/v1\/messages\/?$/i, '')
    .replace(/\/messages\/?$/i, '')
    .replace(/\/+$/, '');
  if (/\/v\d+$/i.test(clean)) {
    return `${clean}/messages`;
  }
  return `${clean}/v1/messages`;
}

export function isAnthropicProtocolUrl(baseUrl: string): boolean {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  return (
    /\/(?:api\/|apps\/)?anthropic(?:\/v\d+)?$/i.test(clean) ||
    /volces\.com\/api\/(?:plan|coding)$/i.test(clean)
  );
}

export async function fetchWithRetry(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options?: FetchRetryOptions
): Promise<Response> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 3);
  const baseDelayMs = Math.max(10, options?.baseDelayMs ?? 600);
  const timeoutMs = Math.max(
    1000,
    options?.timeoutMs ?? (Number(process.env.FORGEFLOW_LLM_TIMEOUT_MS ?? 240_000) || 240_000)
  );
  const label = options?.label ?? 'LLM API';

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options?.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }
    const connectAbort = new AbortController();
    const connectTimer = setTimeout(() => {
      connectAbort.abort(
        new Error(
          `${label} 等待首字节响应超时 (${Math.round(timeoutMs / 1000)}s)：请检查 Base URL、网络连通性或模型名称是否正确`
        )
      );
    }, timeoutMs);
    const combinedSignal = options?.signal
      ? AbortSignal.any([options.signal, connectAbort.signal])
      : connectAbort.signal;

    try {
      const res = await fetch(url, { ...init, signal: combinedSignal });
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (options?.streamMode && res.ok && ct.includes('text/event-stream')) {
        // Headers & SSE stream established: release connect timer so long reasoning/coding streams are never cut off at fixed 120s!
        clearTimeout(connectTimer);
      } else {
        // Non-SSE response: keep timer alive slightly only if caller hasn't consumed body, or clear after body settles;
        // clear connectTimer on retryable status before sleeping.
        if (!res.ok && RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < maxRetries) {
          clearTimeout(connectTimer);
        } else {
          // Allow up to timeoutMs for non-SSE body consumption, unref so it never blocks Node exit
          connectTimer.unref?.();
        }
      }

      if (res.ok || !RETRYABLE_HTTP_STATUSES.has(res.status) || attempt === maxRetries) {
        return res;
      }
      const retryAfterSec = Number(res.headers.get('retry-after') ?? '');
      const backoffMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(15_000, retryAfterSec * 1000)
          : Math.min(15_000, baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 120));
      options?.onLog?.(
        `[${label}] HTTP ${res.status} rate-limit/transient error — retrying (${attempt + 1}/${maxRetries}) in ${backoffMs}ms...\n`,
        'stderr'
      );
      await waitWithSignal(backoffMs, options?.signal);
    } catch (err) {
      clearTimeout(connectTimer);
      if (options?.signal?.aborted) {
        throw new Error('RUN_CANCELLED');
      }
      const rawErr =
        connectAbort.signal.aborted && connectAbort.signal.reason instanceof Error
          ? connectAbort.signal.reason
          : err instanceof Error
            ? err
            : new Error(String(err));
      lastError = rawErr;
      if (attempt === maxRetries) {
        throw lastError;
      }
      const backoffMs = Math.min(15_000, baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 120));
      options?.onLog?.(
        `[${label}] Network/timeout error (${redactSecrets(lastError.message)}) — retrying (${attempt + 1}/${maxRetries}) in ${backoffMs}ms...\n`,
        'stderr'
      );
      await waitWithSignal(backoffMs, options?.signal);
    }
  }
  throw lastError ?? new Error(`${label} request failed`);
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('RUN_CANCELLED'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('RUN_CANCELLED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function maskKeyHint(key: string | null | undefined): string | null {
  const clean = key?.trim();
  if (!clean) return null;
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function inferVendorLabel(provider: ApiRunnerConfig['provider'], baseUrl: string): string {
  const lower = baseUrl.toLowerCase();
  if (provider === 'ollama') return 'Ollama / Local';
  if (lower.includes('volces.com/api/plan')) return '火山方舟 · Agent Plan';
  if (lower.includes('volces.com/api/coding')) return '火山方舟 · Coding Plan';
  if (lower.includes('volces.com')) return '火山方舟 · 豆包';
  if (lower.includes('deepseek.com')) return 'DeepSeek 官方';
  if (lower.includes('siliconflow.cn')) return '硅基流动';
  if (lower.includes('coding.dashscope.aliyuncs.com')) return '阿里云百炼 · Coding Plan';
  if (lower.includes('dashscope.aliyuncs.com')) return '阿里云百炼 · 通义千问';
  if (lower.includes('bigmodel.cn/api/coding')) return '智谱 GLM · Coding Plan';
  if (lower.includes('bigmodel.cn')) return '智谱 GLM';
  if (lower.includes('moonshot.cn')) return '月之暗面 Kimi';
  if (lower.includes('hunyuan.cloud.tencent.com') || lower.includes('lkeap.cloud.tencent.com')) {
    return '腾讯混元';
  }
  if (lower.includes('baidubce.com')) return '百度千帆';
  if (lower.includes('openrouter.ai')) return 'OpenRouter';
  if (provider === 'anthropic') return 'Anthropic Claude';
  if (provider === 'gemini') return 'Google Gemini';
  return 'OpenAI 兼容接口';
}

function cleanReasoningSentence(raw: string): string | null {
  const clean = raw
    .replace(/<\/?think>/gi, '')
    .replace(/^[\s#*>-]+/, '')
    .replace(/^\d+[.)、]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < 10) return null;
  if (/^(?:```|<<<|<<<<<<<|=======|>>>>>>>|\{|\[|\}|\]|\/\/|\/\*)/.test(clean)) return null;
  if (/^(?:import|export|const|let|var|function|return|CREATE\s+TABLE|INSERT\s+INTO|SELECT\s+)\b/i.test(clean)) {
    return null;
  }
  if (/^<(?:seed:tool_call|tool_call|function|parameter|div|span|main|html|head|body|script|style)\b/i.test(clean)) {
    return null;
  }
  return clean.length > 130 ? `${clean.slice(0, 128)}…` : clean;
}

function describeAgentTaskObjective(ctx: AgentTaskContext): string {
  if (ctx.stageId === 'S1_PRD_STACK') {
    return '拆解用户需求、补全交互体验闭环并制定技术栈选型 (.pipeline/01-prd.md)';
  }
  if (ctx.stageId === 'S2_ARCH_DB' && ctx.role === 'creative-director') {
    return '构思定制视觉风格、生成 CSS 设计令牌与可交互 HTML 原型 (.pipeline/design-prototype.html)';
  }
  if (ctx.stageId === 'S2_ARCH_DB') {
    return '设计模块化分层架构、缓存/幂等契约与索引数据库 DDL (.pipeline/02-spec.md)';
  }
  if (ctx.stageId === 'S3_TASKS_TESTS') {
    return '拆解业务开发切片并编写防篡改锁定验收测试与端到端剧本';
  }
  if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
    if (ctx.slice) {
      const acText = ctx.slice.acceptanceCriteria?.length
        ? ` · 验收项 ${ctx.slice.acceptanceCriteria.join(', ')}`
        : '';
      return `实现开发切片 [${ctx.slice.id}: ${ctx.slice.title}]${acText}`;
    }
    return '实现模块化全栈业务代码、状态机与公共前端组件';
  }
  if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer' && ctx.repairContext) {
    return `执行第 ${ctx.repairContext.attemptNo} 轮自动根因自愈 [门禁 ${ctx.repairContext.gateLayer} · 指纹 ${ctx.repairContext.errorFingerprint}]`;
  }
  if (ctx.stageId === 'S5_STAGE_VERIFY') {
    return '汇总质量评分、对抗审查与四维运行时验证报告 (.pipeline/04-verify.md)';
  }
  if (ctx.stageId === 'S6_DEPLOY_VERIFY') {
    return '执行生产健康探针核验并生成正式发布报告 (.pipeline/05-production.md)';
  }
  return `执行 ${ctx.stageId} (${ctx.role})`;
}

class LiveStreamLogBuffer {
  private lastThoughtEmitMs = 0;
  private reasoningCarry = '';
  private insideInlineThink = false;
  private scanWindow = '';
  private loggedSummary = false;
  private loggedRootCause = false;
  private readonly emittedThoughts = new Set<string>();
  private readonly mentionedThoughtFiles = new Set<string>();
  private readonly loggedFiles = new Set<string>();

  constructor(private readonly onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void) {}

  private tryEmitThoughtCandidate(rawSegment: string, force = false): void {
    if (!this.onLog) return;
    const cleaned = cleanReasoningSentence(rawSegment);
    if (!cleaned || this.emittedThoughts.has(cleaned)) return;

    const now = Date.now();
    const fileMention = cleaned.match(/\b(?:src|public|tests|migrations|app|backend|\.pipeline)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+\b/)?.[0];
    const isNewFileInsight = Boolean(fileMention && !this.mentionedThoughtFiles.has(fileMention));
    const isFirstThought = this.emittedThoughts.size === 0;

    if (!force && !isFirstThought && !isNewFileInsight && now - this.lastThoughtEmitMs < 3500) {
      return;
    }

    this.emittedThoughts.add(cleaned);
    if (fileMention) this.mentionedThoughtFiles.add(fileMention);
    this.lastThoughtEmitMs = now;
    this.onLog(`💭 思考：${redactSecrets(cleaned)}\n`, 'stdout');
  }

  pushReasoning(text: string): void {
    if (!text || !this.onLog) return;
    this.reasoningCarry += text;
    const boundaryRe = /[\r\n]+|[。！？!?]+|\.\s+(?=[A-Z\u4e00-\u9fa5])/;
    let match = boundaryRe.exec(this.reasoningCarry);
    while (match && match.index !== undefined) {
      const segment = this.reasoningCarry.slice(0, match.index);
      this.reasoningCarry = this.reasoningCarry.slice(match.index + match[0].length);
      this.tryEmitThoughtCandidate(segment);
      match = boundaryRe.exec(this.reasoningCarry);
    }
    if (this.reasoningCarry.length > 260) {
      this.tryEmitThoughtCandidate(this.reasoningCarry);
      this.reasoningCarry = '';
    }
  }

  pushContent(text: string): void {
    if (!text || !this.onLog) return;

    // Route inline <think>...</think> blocks from OpenAI-compatible reasoning models to pushReasoning
    let remaining = text;
    while (remaining.length > 0) {
      if (this.insideInlineThink) {
        const closeIdx = remaining.toLowerCase().indexOf('</think>');
        if (closeIdx < 0) {
          this.pushReasoning(remaining);
          return;
        }
        this.pushReasoning(remaining.slice(0, closeIdx));
        this.insideInlineThink = false;
        remaining = remaining.slice(closeIdx + 8);
      } else {
        const openIdx = remaining.toLowerCase().indexOf('<think>');
        if (openIdx < 0) break;
        if (openIdx > 0) {
          this.scanDeliverableStream(remaining.slice(0, openIdx));
        }
        this.insideInlineThink = true;
        remaining = remaining.slice(openIdx + 7);
      }
    }
    if (remaining.length > 0) {
      this.scanDeliverableStream(remaining);
    }
  }

  private scanDeliverableStream(text: string): void {
    if (!text || !this.onLog) return;
    const combined = this.scanWindow + text;
    if (combined.length > 1400) {
      // Always trim at a newline boundary so sliding-window scans never chop file paths mid-line
      const nlIdx = combined.indexOf('\n', combined.length - 1400);
      this.scanWindow = nlIdx >= 0 ? combined.slice(nlIdx) : combined.slice(-1400);
    } else {
      this.scanWindow = combined;
    }

    if (!this.loggedSummary) {
      const sumMatch = this.scanWindow.match(/(?:^|\n)\s*SUMMARY:\s*([^\r\n]+)\r?\n/i);
      const jsonSumMatch = this.scanWindow.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      const rawSum = sumMatch?.[1]?.trim() ?? jsonSumMatch?.[1]?.trim();
      if (rawSum) {
        this.loggedSummary = true;
        this.onLog(`📋 方案摘要：${redactSecrets(rawSum).slice(0, 220)}\n`, 'stdout');
      }
    }

    if (!this.loggedRootCause) {
      const rcMatch = this.scanWindow.match(/(?:^|\n)\s*ROOT_CAUSE:\s*([^\r\n]+)\r?\n/i);
      if (rcMatch?.[1]?.trim()) {
        this.loggedRootCause = true;
        this.onLog(`🔍 根因诊断：${redactSecrets(rcMatch[1].trim()).slice(0, 220)}\n`, 'stdout');
      }
    }

    const fencedMatches = this.scanWindow.matchAll(/<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>/gi);
    for (const m of fencedMatches) {
      const fp = (m[1] ?? '').trim().replace(/^[`"']+|[`"']+$/g, '').trim();
      if (fp && !this.loggedFiles.has(fp)) {
        this.loggedFiles.add(fp);
        this.onLog(`📄 正在编写文件：${fp}\n`, 'stdout');
      }
    }

    const patchMatches = this.scanWindow.matchAll(
      /(?:^|\r?\n)[ \t]*(?:FILE:\s*)?`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`?[ \t]*\r?\n<<<<<<< SEARCH/g
    );
    for (const m of patchMatches) {
      const fp = (m[1] ?? '').trim();
      if (fp && !this.loggedFiles.has(fp)) {
        this.loggedFiles.add(fp);
        this.onLog(`✎ 正在生成增量补丁：${fp}\n`, 'stdout');
      }
    }

    const jsonFileMatches = this.scanWindow.matchAll(/"path"\s*:\s*"([^"\r\n]+)"/g);
    for (const m of jsonFileMatches) {
      const fp = (m[1] ?? '').trim();
      if (fp && !this.loggedFiles.has(fp)) {
        this.loggedFiles.add(fp);
        this.onLog(`📄 正在编写文件：${fp}\n`, 'stdout');
      }
    }
  }

  push(text: string): void {
    this.pushContent(text);
  }

  flush(_ensureTrailingNewline = false): void {
    if (this.reasoningCarry.trim() && this.emittedThoughts.size === 0) {
      this.tryEmitThoughtCandidate(this.reasoningCarry, true);
    }
    this.reasoningCarry = '';
  }
}

async function readSseDataLines(
  res: Response,
  onEventData: (data: string, eventType: string) => void,
  options?: { signal?: AbortSignal; idleTimeoutMs?: number; maxTotalStreamMs?: number }
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const idleTimeoutMs = Math.max(
    5000,
    options?.idleTimeoutMs ??
      (Number(process.env.FORGEFLOW_LLM_STREAM_IDLE_MS ?? 180_000) || 180_000)
  );
  const maxTotalStreamMs = Math.max(
    idleTimeoutMs,
    options?.maxTotalStreamMs ?? 20 * 60_000
  );
  const streamStartMs = Date.now();
  let carry = '';
  let currentEvent = 'message';
  let dataParts: string[] = [];

  const dispatch = () => {
    if (dataParts.length > 0) {
      onEventData(dataParts.join('\n'), currentEvent);
      dataParts = [];
    }
    currentEvent = 'message';
  };

  const readNextChunkWithIdleGuard = async (): ReturnType<typeof reader.read> => {
    if (options?.signal?.aborted) {
      void reader.cancel().catch(() => {});
      throw new Error('RUN_CANCELLED');
    }
    if (Date.now() - streamStartMs > maxTotalStreamMs) {
      void reader.cancel().catch(() => {});
      throw new Error(`模型单次流式生成超过安全上限 (${Math.round(maxTotalStreamMs / 60_000)} 分钟)`);
    }
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          idleTimer = setTimeout(() => {
            void reader.cancel().catch(() => {});
            reject(
              new Error(
                `模型流式连接连续 ${Math.round(idleTimeoutMs / 1000)}s 无新 Token 输出（流空闲超时）`
              )
            );
          }, idleTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(idleTimer);
      options?.signal?.removeEventListener('abort', onAbort);
    }
  };

  while (true) {
    const { done, value } = await readNextChunkWithIdleGuard();
    if (done) break;
    if (options?.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }
    carry += decoder.decode(value, { stream: true });
    let nlIdx = carry.indexOf('\n');
    while (nlIdx >= 0) {
      const line = carry.slice(0, nlIdx).replace(/\r$/, '');
      carry = carry.slice(nlIdx + 1);
      if (line === '') {
        dispatch();
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataParts.push(line.slice(5).trimStart());
      }
      nlIdx = carry.indexOf('\n');
    }
  }
  carry += decoder.decode();
  if (carry.trim()) {
    for (const rawLine of carry.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith('data:')) {
        dataParts.push(line.slice(5).trimStart());
      }
    }
  }
  dispatch();
}

export async function probeOllamaModels(rawBaseUrl?: string | null): Promise<{
  reachable: boolean;
  baseUrl: string;
  models: string[];
  error?: string;
}> {
  const candidate =
    rawBaseUrl?.trim() || process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434/v1';
  let validatedBase: string;
  try {
    validatedBase = validateLlmBaseUrl(candidate);
  } catch (err) {
    return {
      reachable: false,
      baseUrl: candidate,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const rootUrl = validatedBase.replace(/\/v1$/i, '');
  try {
    const res = await fetch(`${rootUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(1800),
    });
    if (!res.ok) {
      return {
        reachable: false,
        baseUrl: validatedBase,
        models: [],
        error: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as { models?: { name?: string }[] };
    const models = (json.models ?? [])
      .map((m) => String(m.name ?? '').trim())
      .filter(Boolean);
    return { reachable: true, baseUrl: validatedBase, models };
  } catch (err) {
    return {
      reachable: false,
      baseUrl: validatedBase,
      models: [],
      error: err instanceof Error ? err.message : '本机未检测到运行中的 Ollama 服务',
    };
  }
}

export class DirectApiAgentRunner implements AgentRunner {
  private readonly config: ApiRunnerConfig;

  constructor(config: ApiRunnerConfig) {
    this.config = config;
  }

  private resolveEffective() {
    const rt = this.config.getRuntimeConfig?.(this.config.id) ?? null;
    const envKeyVal = this.config.envKey ? process.env[this.config.envKey]?.trim() || null : null;
    const envBaseUrl = this.config.baseUrlEnvKey
      ? process.env[this.config.baseUrlEnvKey]?.trim() || null
      : null;
    const envModel = this.config.modelEnvKey
      ? process.env[this.config.modelEnvKey]?.trim() || null
      : null;

    const requiresApiKey = this.config.requiresApiKey ?? this.config.provider !== 'ollama';
    const apiKey = rt?.apiKey?.trim() || envKeyVal || null;
    const baseUrl = rt?.baseUrl?.trim() || envBaseUrl || this.config.defaultBaseUrl;
    const model = rt?.model?.trim() || envModel || this.config.defaultModel;
    const enabled = rt ? rt.enabled : true;

    let source: RunnerConfigSummary['source'] = 'none';
    if (rt && (rt.apiKey || rt.baseUrl || rt.model || !requiresApiKey)) {
      source = 'web-ui';
    } else if (apiKey || envBaseUrl || envModel) {
      source = 'env';
    } else if (!requiresApiKey && this.config.isLocalAvailable?.()) {
      source = 'auto-detected';
    }

    const available =
      enabled &&
      (requiresApiKey
        ? Boolean(apiKey)
        : Boolean(source !== 'none' || this.config.isLocalAvailable?.()));

    return {
      rt,
      requiresApiKey,
      apiKey,
      baseUrl,
      model,
      enabled,
      available,
      source,
    };
  }

  get info(): RunnerInfo {
    const eff = this.resolveEffective();
    const vendor = inferVendorLabel(this.config.provider, eff.baseUrl);
    const detail = !eff.enabled
      ? '已在模型配置面板中手动停用'
      : eff.available
        ? eff.source === 'web-ui'
          ? `已由控制台在线配置 (${vendor} · ${eff.model})`
          : eff.source === 'auto-detected'
            ? `已自动探测到本机在线服务 (${eff.baseUrl})`
            : `已加载环境变量 ${this.config.envKey || this.config.baseUrlEnvKey} (${vendor} · ${eff.model})`
        : eff.requiresApiKey
          ? `可在「AI 模型配置」免重启填入密钥，或设置 ${this.config.envKey}`
          : `启动本机 Ollama (11434) 或在「AI 模型配置」指定地址即可免 Key 使用`;

    return {
      id: this.config.id,
      name: this.config.name,
      kind: 'api',
      available: eff.available,
      description:
        this.config.provider === 'ollama'
          ? `免 API Key 直连本地 Ollama / vLLM / LM Studio (${eff.model})，流式实时输出代码`
          : `直连 ${vendor} 流式 API (${eff.model})，支持 Aider 式精准补丁与实时成本计量`,
      detail,
      configurable: true,
      requiresApiKey: eff.requiresApiKey,
      activeModel: eff.model,
      activeBaseUrl: eff.baseUrl,
      configSource: eff.source,
    };
  }

  getConfigSummary(): RunnerConfigSummary {
    const eff = this.resolveEffective();
    return {
      runnerId: this.config.id,
      name: this.config.name,
      provider: this.config.provider,
      requiresApiKey: eff.requiresApiKey,
      hasApiKey: Boolean(eff.apiKey),
      maskedKeyHint: maskKeyHint(eff.apiKey),
      baseUrl: eff.rt?.baseUrl ?? null,
      defaultBaseUrl: this.config.defaultBaseUrl,
      model: eff.model,
      defaultModel: this.config.defaultModel,
      enabled: eff.enabled,
      available: eff.available,
      source: eff.source,
      updatedAt: eff.rt?.updatedAt ?? null,
    };
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    const eff = this.resolveEffective();
    if (!eff.enabled) {
      throw new Error(`Runner "${this.config.id}" 已停用，请在「AI 模型配置」中启用`);
    }
    if (eff.requiresApiKey && !eff.apiKey) {
      throw new Error(
        `API Runner "${this.config.id}" 尚未配置密钥：请点击控制台「AI 模型配置」免重启填入，或配置环境变量 ${this.config.envKey}`
      );
    }
    if (ctx.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }

    const effectiveKey = eff.apiKey ?? 'ollama';

    if (ctx.role === 'code-reviewer') {
      const reviewPrompt = buildStagePrompt(ctx, { includeWorkspaceSnapshot: false });
      const { text: rawReview, usage } = await this.callProvider(
        effectiveKey,
        eff.baseUrl,
        eff.model,
        'You are an independent read-only adversarial code reviewer. Output valid JSON only.',
        reviewPrompt,
        ctx.signal,
        ctx.onLog,
        { jsonMode: true }
      );
      return {
        summary: `[${this.config.id}] 独立对抗式代码审查完成`,
        filesWritten: [],
        rawOutput: redactSecrets(rawReview).slice(0, 8000),
        usage,
      };
    }

    const systemPrompt = [
      'You are an autonomous software engineering agent inside ForgeFlow.',
      'CRITICAL RUNTIME CONSTRAINT: You are running in a stateless direct-API completion pipeline with NO external tool or function execution runtime.',
      '- NEVER emit XML/JSON tool calls such as <seed:tool_call>, <tool_call>, <function>, file_view, bash, cat, or <read/>.',
      '- NEVER output empty <<<FILE: ...>>><<<END_FILE>>> blocks.',
      '- All relevant workspace source files, locked acceptance tests, and specifications are ALREADY included inline in the user prompt below.',
      'Output your deliverables directly using zero-escape fenced file blocks (write raw file contents verbatim without JSON escaping):',
      'SUMMARY: <one concise sentence summarizing what you produced>',
      'ROOT_CAUSE: <optional one-line root cause when repairing a bug>',
      '<<<FILE: relative/path/to/file.ext>>>',
      '<complete raw file content — NEVER use placeholders like "// TODO" or "// rest unchanged", do NOT wrap inside triple backticks, and do NOT put <<<<<<< SEARCH markers inside <<<FILE>>> blocks>',
      '<<<END_FILE>>>',
      'Alternatively, when modifying a small region of an existing file whose --- FILE: ... --- block is shown verbatim below, output standalone Aider SEARCH/REPLACE blocks (`FILE: existing/file.ts` followed by `<<<<<<< SEARCH`, `=======`, `>>>>>>> REPLACE`) OUTSIDE of <<<FILE>>> blocks. Every line in `<<<<<<< SEARCH` MUST match the current file contents verbatim; if rewriting multiple sections or unsure of exact surrounding lines, output the complete `<<<FILE: path>>>...<<<END_FILE>>>` block instead.',
    ].join('\n');

    const userPrompt = buildStagePrompt(ctx, { includeWorkspaceSnapshot: true });
    const vendor = inferVendorLabel(this.config.provider, eff.baseUrl);
    const isVolcengineEndpoint = eff.baseUrl.toLowerCase().includes('volces.com');
    const reasoningEffort: 'low' | 'medium' =
      !isVolcengineEndpoint && (ctx.stageId === 'S3_TASKS_TESTS' || ctx.stageId === 'S4_BUILD_HEAL')
        ? 'medium'
        : 'low';
    const taskStartMs = Date.now();
    ctx.onLog?.(
      `▶ 任务目标：${describeAgentTaskObjective(ctx)}\n  ↳ 模型引擎：${eff.model}（${vendor} · 已载入工作区源码与契约 ${(userPrompt.length / 1024).toFixed(1)} KB）\n`,
      'stdout'
    );

    const lockedSet = new Set<string>([
      ...(ctx.lockedTestFiles ?? []),
      ...(ctx.repairContext?.lockedTestFiles ?? []),
    ]);
    if (ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S5_STAGE_VERIFY') {
      const lockFileAbs = path.join(ctx.workspacePath, '.pipeline/test-lock.json');
      if (fs.existsSync(lockFileAbs)) {
        try {
          const lockJson = JSON.parse(fs.readFileSync(lockFileAbs, 'utf8')) as {
            files?: Record<string, string>;
          };
          for (const lf of Object.keys(lockJson.files ?? {})) {
            lockedSet.add(lf);
          }
        } catch {
          // ignore unreadable lock file
        }
      }
    }
    const isLockedRelPath = (rawRel: string): boolean => {
      const norm = path.normalize(rawRel).replace(/^(\.\.[/\\])+/, '').replace(/\\/g, '/').replace(/^\.\//, '');
      const lower = norm.toLowerCase();
      for (const lf of lockedSet) {
        const cleanLf = path.normalize(lf).replace(/\\/g, '/').replace(/^\.\//, '');
        if (cleanLf === norm || cleanLf.toLowerCase() === lower) return true;
      }
      return false;
    };
    const filterLockedDeliverables = (
      candidate: StructuredFileResponse,
      emitLog: boolean
    ): StructuredFileResponse => {
      if (lockedSet.size === 0) return candidate;
      const files = candidate.files.filter((f) => {
        if (isLockedRelPath(f.path)) {
          if (emitLog) {
            ctx.onLog?.(`⚠ 已自动跳过受保护的锁定验收文件修改：${f.path}\n`, 'stdout');
          }
          return false;
        }
        return true;
      });
      const patches = candidate.patches.filter((p) => {
        if (isLockedRelPath(p.path)) {
          if (emitLog) {
            ctx.onLog?.(`⚠ 已自动跳过受保护的锁定验收文件补丁：${p.path}\n`, 'stdout');
          }
          return false;
        }
        return true;
      });
      return { ...candidate, files, patches };
    };

    let rawText = '';
    let usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    let reusedToolTurnText = false;

    const enableToolLoop =
      process.env.FORGEFLOW_AGENT_TOOL_LOOP !== 'false' &&
      (this.config.provider === 'anthropic' ||
        this.config.provider === 'openai' ||
        this.config.provider === 'ollama') &&
      (ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S3_TASKS_TESTS') &&
      (ctx.role === 'fullstack-coder' || ctx.role === 'repair-engineer' || ctx.role === 'qa-engineer');

    if (enableToolLoop) {
      ctx.onLog?.(
        `🛠 启动多轮 Tool-Use Coding Agent 模式（read_file / search_code / edit_file / write_file / run_check）\n`,
        'stdout'
      );
      try {
        const toolRes = await runToolUseCodingLoop({
          protocol: this.config.provider as 'openai' | 'anthropic' | 'ollama',
          apiKey: effectiveKey,
          baseUrl: eff.baseUrl,
          model: eff.model,
          systemPrompt,
          userPrompt,
          workspacePath: ctx.workspacePath,
          lockedFiles: lockedSet,
          reasoningEffort,
          signal: ctx.signal,
          onLog: ctx.onLog,
          label: this.config.id,
        });
        if (toolRes.completed && toolRes.filesWritten.length > 0) {
          return {
            summary: `[${this.config.id} · Tool-Loop ${toolRes.turnsUsed}轮] ${toolRes.summary}`,
            rootCause: toolRes.rootCause,
            filesWritten: toolRes.filesWritten,
            skippedReadonlyFiles:
              toolRes.skippedReadonlyFiles.length > 0 ? toolRes.skippedReadonlyFiles : undefined,
            rawOutput: toolRes.rawOutput.slice(0, 8000),
            usage: toolRes.usage,
          };
        }
        // Zero-waste reuse: if the model replied directly with structured text/patches on turn 1
        // without emitting tool_calls, hand that response straight to the structured parser without burning a 2nd API call!
        if (toolRes.turnsUsed >= 1 && toolRes.rawOutput.trim().length > 0) {
          rawText = toolRes.rawOutput;
          usage = toolRes.usage;
          reusedToolTurnText = true;
        } else {
          ctx.onLog?.(
            `ⓘ 端点未支持原生 tools，自动无缝回退单轮结构化文件生成模式...\n`,
            'stdout'
          );
        }
      } catch (toolErr) {
        const errMsg = toolErr instanceof Error ? toolErr.message : String(toolErr);
        if (errMsg === 'RUN_CANCELLED') throw toolErr;
        ctx.onLog?.(
          `ⓘ Tool-Use 模式降级回退单轮生成：${errMsg.slice(0, 140)}\n`,
          'stdout'
        );
      }
    }

    if (!reusedToolTurnText) {
      const singleRes = await this.callProvider(
        effectiveKey,
        eff.baseUrl,
        eff.model,
        systemPrompt,
        userPrompt,
        ctx.signal,
        ctx.onLog,
        { reasoningEffort }
      );
      rawText = singleRes.text;
      usage = singleRes.usage;
    }

    let parsed: StructuredFileResponse | null = null;
    let firstParseError: Error | null = null;
    try {
      const candidate = filterLockedDeliverables(parseStructuredJson(rawText), false);
      for (const f of candidate.files) {
        const integrityErr = validateFileWriteIntegrity(ctx.workspacePath, f.path, f.content);
        if (integrityErr) {
          throw new Error(integrityErr);
        }
      }
      if (candidate.files.length > 0 || candidate.patches.length > 0) {
        parsed = filterLockedDeliverables(parseStructuredJson(rawText), true);
      }
    } catch (err) {
      firstParseError = err instanceof Error ? err : new Error(String(err));
    }

    if (!parsed) {
      const lockedHint =
        lockedSet.size > 0
          ? ` Do NOT output locked files (${[...lockedSet].join(', ')}) — only modify editable implementation files (e.g. src/*, public/*, migrations/*).`
          : '';
      ctx.onLog?.(
        '⚠ 模型首轮输出包含工具调用标签或空文件块，正在自动纠偏并重新生成有效产物 (1/1)...\n',
        'stderr'
      );
      const correctionPrompt = [
        userPrompt,
        '',
        `[SYSTEM AUTO-CORRECTION]: Your previous output could not be applied (${firstParseError ? firstParseError.message.slice(0, 180) : 'no editable source files or patches were produced'}).`,
        `Remember: NO tool execution runtime exists (<seed:tool_call>, <tool_call>, file_view, and <read/> DO NOT WORK here), and empty <<<FILE>>><<<END_FILE>>> blocks are invalid.${lockedHint}`,
        'All workspace file contents are ALREADY provided in the snapshot above. Output the complete deliverable file(s) directly right now using:',
        'SUMMARY: <concise summary>',
        '<<<FILE: relative/path/to/target-file>>>',
        '<complete runnable file content>',
        '<<<END_FILE>>>',
      ].join('\n');

      const retryRes = await this.callProvider(
        effectiveKey,
        eff.baseUrl,
        eff.model,
        systemPrompt,
        correctionPrompt,
        ctx.signal,
        ctx.onLog,
        { reasoningEffort }
      );
      rawText = retryRes.text;
      usage = {
        inputTokens: usage.inputTokens + retryRes.usage.inputTokens,
        outputTokens: usage.outputTokens + retryRes.usage.outputTokens,
        estimatedCostUsd: Number((usage.estimatedCostUsd + retryRes.usage.estimatedCostUsd).toFixed(4)),
      };
      parsed = filterLockedDeliverables(parseStructuredJson(rawText), true);
      if (parsed.files.length === 0 && parsed.patches.length === 0) {
        throw new Error(
          `模型纠偏后仍未产出可写源码文件（可能仅尝试修改了锁定的验收测试文件：${[...lockedSet].join(', ')}）`
        );
      }
    }

    const normalizeDeliverableRel = (rawRel: string): string =>
      path
        .normalize(rawRel)
        .replace(/^(\.\.[/\\])+/, '')
        .replace(/\\/g, '/')
        .replace(/^\.\//, '');

    const READONLY_BUILTIN_KIT_FILES = new Set([
      'public/motion-kit.css',
      'public/motion-kit.js',
      'public/ui-kit.css',
      'public/ui-kit.js',
      'public/webgl-stage.js',
      'public/globe-3d.js',
    ]);

    const written: string[] = [];
    const skippedReadonlyFiles: string[] = [];
    const fullFileSet = new Set(parsed.files.map((f) => normalizeDeliverableRel(f.path)));
    // Full-file <<<FILE>>> blocks already contain the authoritative complete file and supersede any patch on the same path
    const effectivePatches = parsed.patches.filter((p) => {
      const rel = normalizeDeliverableRel(p.path);
      if (fullFileSet.has(rel)) return false;
      if (READONLY_BUILTIN_KIT_FILES.has(rel) && fs.existsSync(path.join(ctx.workspacePath, rel))) {
        if (!skippedReadonlyFiles.includes(rel)) skippedReadonlyFiles.push(rel);
        ctx.onLog?.(
          `ⓘ 已跳过只读内置动效/3D 引擎补丁（防止破坏动效契约）：${rel}\n`,
          'stdout'
        );
        return false;
      }
      return true;
    });

    if (effectivePatches.length > 0) {
      const failedPatches: { patch: (typeof effectivePatches)[number]; errorMessage: string }[] = [];
      for (const patch of effectivePatches) {
        try {
          const patched = applySearchReplacePatches(ctx.workspacePath, [patch], lockedSet);
          for (const p of patched) {
            ctx.onLog?.(`✎ 已应用增量补丁：${p}\n`, 'stdout');
            if (!written.includes(p)) written.push(p);
          }
        } catch (patchErr) {
          const errMsg = patchErr instanceof Error ? patchErr.message : String(patchErr);
          if (errMsg.startsWith('PATCH_')) {
            failedPatches.push({ patch, errorMessage: errMsg });
          } else {
            throw patchErr;
          }
        }
      }

      if (failedPatches.length > 0) {
        const failedNames = failedPatches.map((f) => f.patch.path).join(', ');
        ctx.onLog?.(
          `⚠ 增量补丁未精确匹配磁盘最新源码（${failedNames}），正在载入目标文件完整源码自动纠偏 (1/1)...\n`,
          'stderr'
        );

        const targetSnapshots: string[] = [];
        for (const failed of failedPatches) {
          const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(
            ctx.workspacePath,
            failed.patch.path,
            lockedSet
          );
          const attemptedHunks = failed.patch.edits
            .map(
              (ed, idx) =>
                `Attempted Edit #${idx + 1}:\n<<<<<<< SEARCH\n${ed.search}\n=======\n${ed.replace}\n>>>>>>> REPLACE`
            )
            .join('\n\n');
          if (fs.existsSync(absPath)) {
            const currentOnDisk = redactSecrets(fs.readFileSync(absPath, 'utf8')).slice(0, 48_000);
            targetSnapshots.push(
              `FAILED PATCH TARGET: ${normalized}\nError: ${failed.errorMessage}\n\n${attemptedHunks}\n\n--- CURRENT ON-DISK FILE: ${normalized} ---\n${currentOnDisk}\n--- END FILE ---`
            );
          } else {
            targetSnapshots.push(
              `FAILED PATCH TARGET: ${normalized}\nError: ${failed.errorMessage} (file does not exist on disk yet — create it with <<<FILE: ${normalized}>>>...<<<END_FILE>>>)\n\n${attemptedHunks}`
            );
          }
        }

        const patchRetryPrompt = [
          `You are role "${ctx.role}" in stage "${ctx.stageId}" for project "${ctx.projectName}".`,
          ctx.slice ? `Active Slice: ${ctx.slice.id} — ${ctx.slice.title}\n${ctx.slice.description}` : '',
          ctx.repairContext
            ? `Active Repair (${ctx.repairContext.gateLayer}):\n${extractFocusedFailureLog(ctx.repairContext.errorOutput, 3000)}`
            : '',
          lockedSet.size > 0 ? `LOCKED FILES (DO NOT OUTPUT): ${[...lockedSet].join(', ')}` : '',
          '\n[SYSTEM PATCH AUTO-CORRECTION]: One or more of your SEARCH/REPLACE patches did not match the current on-disk file contents.',
          'Inspect the exact CURRENT ON-DISK FILE contents below, integrate your intended changes cleanly, and output the COMPLETE updated file(s) using `<<<FILE: path>>>...<<<END_FILE>>>` (do NOT use SEARCH/REPLACE or `// TODO` placeholders in this retry):',
          '',
          targetSnapshots.join('\n\n'),
        ]
          .filter(Boolean)
          .join('\n');

        const patchRetryRes = await this.callProvider(
          effectiveKey,
          eff.baseUrl,
          eff.model,
          systemPrompt,
          patchRetryPrompt,
          ctx.signal,
          ctx.onLog,
          { reasoningEffort }
        );
        rawText = `${rawText}\n${patchRetryRes.text}`;
        usage = {
          inputTokens: usage.inputTokens + patchRetryRes.usage.inputTokens,
          outputTokens: usage.outputTokens + patchRetryRes.usage.outputTokens,
          estimatedCostUsd: Number(
            (usage.estimatedCostUsd + patchRetryRes.usage.estimatedCostUsd).toFixed(4)
          ),
        };

        const healed = filterLockedDeliverables(parseStructuredJson(patchRetryRes.text), true);
        if (healed.files.length === 0 && healed.patches.length === 0) {
          throw new Error(failedPatches[0]!.errorMessage);
        }
        const healedFileSet = new Set(healed.files.map((f) => normalizeDeliverableRel(f.path)));
        const healedPatches = healed.patches.filter(
          (p) => !healedFileSet.has(normalizeDeliverableRel(p.path))
        );
        if (healedPatches.length > 0) {
          const patched = applySearchReplacePatches(ctx.workspacePath, healedPatches, lockedSet);
          for (const p of patched) {
            ctx.onLog?.(`✎ 已应用纠偏增量补丁：${p}\n`, 'stdout');
            if (!written.includes(p)) written.push(p);
          }
        }
        // Merge healed full files into parsed.files (overriding any earlier entry for the same path)
        const mergedMap = new Map<string, { path: string; content: string }>();
        for (const f of parsed.files) {
          mergedMap.set(normalizeDeliverableRel(f.path), f);
        }
        for (const f of healed.files) {
          mergedMap.set(normalizeDeliverableRel(f.path), f);
        }
        parsed = {
          ...parsed,
          summary: parsed.summary || healed.summary,
          rootCause: parsed.rootCause ?? healed.rootCause,
          files: [...mergedMap.values()],
        };
      }
    }

    for (const file of parsed.files) {
      const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(
        ctx.workspacePath,
        file.path,
        lockedSet
      );
      if (READONLY_BUILTIN_KIT_FILES.has(normalized) && fs.existsSync(absPath)) {
        if (!skippedReadonlyFiles.includes(normalized)) skippedReadonlyFiles.push(normalized);
        ctx.onLog?.(
          `ⓘ 已跳过只读内置动效/3D 引擎文件（防止破坏动效契约）：${normalized}\n`,
          'stdout'
        );
        continue;
      }
      const integrityErr = validateFileWriteIntegrity(ctx.workspacePath, normalized, file.content);
      if (integrityErr) {
        throw new Error(integrityErr);
      }
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, file.content, 'utf8');
      const lineCount = file.content.split(/\r?\n/).length;
      const sizeKb = (Buffer.byteLength(file.content, 'utf8') / 1024).toFixed(1);
      ctx.onLog?.(`✓ 已写入文件：${normalized}（${lineCount} 行 · ${sizeKb} KB）\n`, 'stdout');
      if (!written.includes(normalized)) written.push(normalized);
    }

    const elapsedSec = ((Date.now() - taskStartMs) / 1000).toFixed(1);
    ctx.onLog?.(
      `✓ 阶段生成完成（耗时 ${elapsedSec}s · Token ${usage.inputTokens} in / ${usage.outputTokens} out · $${usage.estimatedCostUsd.toFixed(4)}）\n`,
      'stdout'
    );

    return {
      summary: parsed.summary || `[${this.config.id}] 完成 ${ctx.stageId}`,
      rootCause: parsed.rootCause,
      filesWritten: written,
      skippedReadonlyFiles: skippedReadonlyFiles.length > 0 ? skippedReadonlyFiles : undefined,
      rawOutput: redactSecrets(rawText).slice(0, 8000),
      usage,
    };
  }

  async testConnection(override?: {
    apiKey?: string | null;
    baseUrl?: string | null;
    model?: string | null;
  }): Promise<LlmConnectivityTestResult> {
    const eff = this.resolveEffective();
    const apiKey = override?.apiKey?.trim() || eff.apiKey || (eff.requiresApiKey ? '' : 'ollama');
    const rawBaseUrl = override?.baseUrl?.trim() || eff.baseUrl;
    const model = override?.model?.trim() || eff.model;
    const effectiveProtocol: ApiRunnerConfig['provider'] =
      this.config.provider === 'openai' && isAnthropicProtocolUrl(rawBaseUrl)
        ? 'anthropic'
        : this.config.provider;
    const vendor = inferVendorLabel(effectiveProtocol, rawBaseUrl);
    const startMs = Date.now();

    if (eff.requiresApiKey && !apiKey) {
      return {
        ok: false,
        runnerId: this.config.id,
        vendor,
        protocol: effectiveProtocol,
        endpointUrl: rawBaseUrl,
        model,
        latencyMs: 0,
        error: '请先填入 API Key 再测试连通性',
      };
    }

    let endpointUrl = rawBaseUrl;
    try {
      if (effectiveProtocol === 'openai' || effectiveProtocol === 'ollama') {
        const cleanBase = normalizeOpenAiCompatibleBaseUrl(rawBaseUrl);
        endpointUrl = `${cleanBase}/chat/completions`;
        const res = await fetchWithRetry(
          endpointUrl,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              stream: true,
              messages: [{ role: 'user', content: 'Reply with OK' }],
            }),
          },
          { maxRetries: 0, timeoutMs: 25_000, streamMode: true, label: `${this.config.id}:ping` }
        );
        if (!res.ok) {
          const errBody = redactSecrets(await res.text()).slice(0, 320);
          return {
            ok: false,
            runnerId: this.config.id,
            vendor,
            protocol: effectiveProtocol,
            endpointUrl,
            model,
            latencyMs: Date.now() - startMs,
            error: `HTTP ${res.status}: ${errBody}`,
          };
        }
        const ct = (res.headers.get('content-type') ?? '').toLowerCase();
        let snippet = '';
        if (ct.includes('text/event-stream') && res.body) {
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          try {
            while (!snippet) {
              const { done, value } = await Promise.race([
                reader.read(),
                new Promise<never>((_, rej) =>
                  setTimeout(() => rej(new Error('等待首个流式 Token 超时 (20s)')), 20_000)
                ),
              ]);
              if (done) break;
              buf += dec.decode(value, { stream: true });
              for (const line of buf.split('\n')) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const payload = trimmed.slice(5).trim();
                if (!payload || payload === '[DONE]') continue;
                try {
                  const parsed = JSON.parse(payload) as {
                    error?: { message?: string };
                    choices?: {
                      delta?: { content?: string; reasoning_content?: string };
                      message?: { content?: string };
                    }[];
                  };
                  if (parsed.error?.message) {
                    throw new Error(parsed.error.message);
                  }
                  const tok =
                    parsed.choices?.[0]?.delta?.content ||
                    parsed.choices?.[0]?.delta?.reasoning_content ||
                    parsed.choices?.[0]?.message?.content ||
                    '';
                  if (tok.trim()) {
                    snippet = tok.trim().slice(0, 60);
                    break;
                  }
                } catch (e) {
                  if (e instanceof Error && !e.message.includes('JSON')) throw e;
                }
              }
            }
          } finally {
            void reader.cancel().catch(() => {});
          }
        } else {
          const json = (await res.json()) as {
            error?: { message?: string };
            choices?: { message?: { content?: string; reasoning_content?: string } }[];
          };
          if (json.error?.message) {
            throw new Error(json.error.message);
          }
          snippet = (
            json.choices?.[0]?.message?.content ||
            json.choices?.[0]?.message?.reasoning_content ||
            'OK'
          )
            .trim()
            .slice(0, 60);
        }

        return {
          ok: true,
          runnerId: this.config.id,
          vendor,
          protocol: effectiveProtocol,
          endpointUrl,
          model,
          latencyMs: Date.now() - startMs,
          replySnippet: snippet || 'SSE Stream Connected',
        };
      }

      if (effectiveProtocol === 'anthropic') {
        endpointUrl = buildAnthropicMessagesUrl(rawBaseUrl);
        const isOfficialAnthropic = /anthropic\.com/i.test(endpointUrl);
        let res = await fetchWithRetry(
          endpointUrl,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model,
              max_tokens: 32,
              messages: [{ role: 'user', content: 'Reply with OK' }],
            }),
          },
          { maxRetries: 0, timeoutMs: 25_000, label: `${this.config.id}:ping` }
        );
        if ((res.status === 401 || res.status === 403) && !isOfficialAnthropic) {
          res = await fetchWithRetry(
            endpointUrl,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${apiKey}`,
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
              },
              body: JSON.stringify({
                model,
                max_tokens: 32,
                messages: [{ role: 'user', content: 'Reply with OK' }],
              }),
            },
            { maxRetries: 0, timeoutMs: 25_000, label: `${this.config.id}:ping` }
          );
        }
        if (!res.ok) {
          return {
            ok: false,
            runnerId: this.config.id,
            vendor,
            protocol: effectiveProtocol,
            endpointUrl,
            model,
            latencyMs: Date.now() - startMs,
            error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}`,
          };
        }
        return {
          ok: true,
          runnerId: this.config.id,
          vendor,
          protocol: effectiveProtocol,
          endpointUrl,
          model,
          latencyMs: Date.now() - startMs,
          replySnippet: 'Anthropic Messages Connected',
        };
      }

      const cleanGeminiBase = validateLlmBaseUrl(rawBaseUrl).replace(/\/+$/, '');
      endpointUrl = `${cleanGeminiBase}/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetchWithRetry(
        `${endpointUrl}?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
          }),
        },
        { maxRetries: 0, timeoutMs: 25_000, label: `${this.config.id}:ping` }
      );
      if (!res.ok) {
        return {
          ok: false,
          runnerId: this.config.id,
          vendor,
          protocol: effectiveProtocol,
          endpointUrl,
          model,
          latencyMs: Date.now() - startMs,
          error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}`,
        };
      }
      return {
        ok: true,
        runnerId: this.config.id,
        vendor,
        protocol: effectiveProtocol,
        endpointUrl,
        model,
        latencyMs: Date.now() - startMs,
        replySnippet: 'Gemini Connected',
      };
    } catch (err) {
      return {
        ok: false,
        runnerId: this.config.id,
        vendor,
        protocol: effectiveProtocol,
        endpointUrl,
        model,
        latencyMs: Date.now() - startMs,
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  private async callProvider(
    apiKey: string,
    baseUrl: string,
    model: string,
    system: string,
    user: string,
    signal?: AbortSignal,
    onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void,
    options?: { jsonMode?: boolean; reasoningEffort?: 'low' | 'medium' }
  ): Promise<{ text: string; usage: AgentUsageMetrics }> {
    const conversation: { role: 'user' | 'assistant'; content: string }[] = [
      { role: 'user', content: user },
    ];
    let combinedText = '';
    const totalUsage: AgentUsageMetrics = {
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
    const maxContinuations = 2;

    for (let turn = 0; turn <= maxContinuations; turn += 1) {
      const turnRes = await this.callProviderSingleTurn(
        apiKey,
        baseUrl,
        model,
        system,
        conversation,
        signal,
        onLog,
        options
      );
      combinedText += turnRes.text;
      totalUsage.inputTokens += turnRes.usage.inputTokens;
      totalUsage.outputTokens += turnRes.usage.outputTokens;
      totalUsage.estimatedCostUsd = Number(
        (totalUsage.estimatedCostUsd + turnRes.usage.estimatedCostUsd).toFixed(4)
      );

      const hitLengthCeiling =
        turnRes.finishReason === 'length' ||
        turnRes.finishReason === 'max_tokens' ||
        turnRes.finishReason === 'MAX_TOKENS' ||
        hasUnclosedFencedFileBlock(combinedText);
      if (!hitLengthCeiling || !turnRes.text.trim() || turn === maxContinuations) {
        break;
      }

      onLog?.(
        `\n[${this.config.id}] 单轮输出达到 max_tokens 上限，正在自动无缝续写 (${turn + 1}/${maxContinuations})...\n`,
        'stdout'
      );
      conversation.push(
        { role: 'assistant', content: turnRes.text },
        {
          role: 'user',
          content:
            'Your previous output reached max_tokens and was cut off mid-stream. Continue outputting IMMEDIATELY from the exact character where you stopped. Do NOT repeat earlier text and do NOT add any preamble.',
        }
      );
    }

    return {
      text: combinedText || '{}',
      usage: totalUsage,
    };
  }

  private async callProviderSingleTurn(
    apiKey: string,
    baseUrl: string,
    model: string,
    system: string,
    conversation: { role: 'user' | 'assistant'; content: string }[],
    signal?: AbortSignal,
    onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void,
    options?: { jsonMode?: boolean; reasoningEffort?: 'low' | 'medium' }
  ): Promise<{ text: string; finishReason: string | null; usage: AgentUsageMetrics }> {
    const isLocalZeroCost = this.config.provider === 'ollama';
    const effectiveProtocol: ApiRunnerConfig['provider'] =
      this.config.provider === 'openai' && isAnthropicProtocolUrl(baseUrl)
        ? 'anthropic'
        : this.config.provider;
    const totalPromptChars =
      system.length + conversation.reduce((acc, m) => acc + m.content.length, 0);

    if (effectiveProtocol === 'openai' || effectiveProtocol === 'ollama') {
      const cleanBase = normalizeOpenAiCompatibleBaseUrl(baseUrl);
      const vendor = inferVendorLabel(effectiveProtocol, cleanBase);
      const isReasoningModel = /reasoner|\br1\b|qwq|thinking|ark-code/i.test(model);
      const maxOutputTokens = Math.max(
        4096,
        Number(process.env.OPENAI_MAX_TOKENS ?? 16384) || 16384
      );
      const baseMessages = [{ role: 'system', content: system }, ...conversation];
      const bodyPayload: Record<string, unknown> = {
        model,
        stream: true,
        messages: baseMessages,
      };
      if (!isLocalZeroCost) {
        bodyPayload.max_tokens = maxOutputTokens;
        bodyPayload.stream_options = { include_usage: true };
      }
      if (!isLocalZeroCost && (cleanBase.includes('volces.com') || isReasoningModel)) {
        bodyPayload.reasoning_effort = options?.reasoningEffort ?? 'low';
      }
      if (options?.jsonMode && !isReasoningModel) {
        bodyPayload.response_format = { type: 'json_object' };
      }

      let res = await fetchWithRetry(
        `${cleanBase}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(bodyPayload),
        },
        { signal, onLog, streamMode: true, label: this.config.id }
      );

      // Tier-1 fallback: strip optional parameters (stream_options / reasoning_effort / response_format) & clamp max_tokens to 8192
      if (res.status === 400 || res.status === 422) {
        res = await fetchWithRetry(
          `${cleanBase}/chat/completions`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              stream: true,
              ...(isLocalZeroCost ? {} : { max_tokens: 8192 }),
              messages: baseMessages,
            }),
          },
          { signal, onLog, streamMode: true, label: this.config.id }
        );
      }

      // Tier-2 fallback: pure minimal OpenAI Chat Completions payload (for o-series / strict gateways rejecting max_tokens)
      if (res.status === 400 || res.status === 422) {
        res = await fetchWithRetry(
          `${cleanBase}/chat/completions`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              stream: true,
              messages: baseMessages,
            }),
          },
          { signal, onLog, streamMode: true, label: this.config.id }
        );
      }

      if (!res.ok) {
        throw new Error(
          `${isLocalZeroCost ? 'Ollama/Local' : vendor} API error ${res.status}: ${redactSecrets(await res.text())}`
        );
      }

      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (ct.includes('text/event-stream')) {
        let fullText = '';
        let finishReason: string | null = null;
        let inputTokens = 0;
        let outputTokens = 0;
        let streamApiError: string | null = null;
        const logBuf = new LiveStreamLogBuffer(onLog);

        await readSseDataLines(
          res,
          (data) => {
            if (!data || data === '[DONE]') return;
            try {
              const chunk = JSON.parse(data) as {
                error?: { message?: string; code?: string };
                choices?: {
                  finish_reason?: string | null;
                  delta?: { content?: string; reasoning_content?: string };
                  message?: { content?: string };
                }[];
                usage?: { prompt_tokens?: number; completion_tokens?: number };
              };
              if (chunk.error?.message) {
                streamApiError = `${vendor} stream error: ${redactSecrets(chunk.error.message)}`;
                return;
              }
              const choice = chunk.choices?.[0];
              if (choice?.finish_reason) {
                finishReason = choice.finish_reason;
              }
              const delta = choice?.delta;
              if (delta?.reasoning_content) {
                logBuf.pushReasoning(delta.reasoning_content);
              }
              const piece = delta?.content ?? choice?.message?.content ?? '';
              if (piece) {
                fullText += piece;
                logBuf.pushContent(piece);
              }
              if (chunk.usage) {
                inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
                outputTokens = chunk.usage.completion_tokens ?? outputTokens;
              }
            } catch {
              // ignore non-JSON keepalive frame
            }
          },
          { signal }
        );
        logBuf.flush(true);
        if (streamApiError) {
          throw new Error(streamApiError);
        }

        if (inputTokens === 0) inputTokens = Math.ceil(totalPromptChars / 4);
        if (outputTokens === 0) outputTokens = Math.ceil(fullText.length / 4);

        return {
          text: fullText,
          finishReason,
          usage: {
            inputTokens,
            outputTokens,
            estimatedCostUsd: isLocalZeroCost
              ? 0
              : Number(((inputTokens * 2 + outputTokens * 8) / 1_000_000).toFixed(4)),
          },
        };
      }

      const json = (await res.json()) as {
        error?: { message?: string };
        choices?: { finish_reason?: string | null; message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      if (json.error?.message) {
        throw new Error(`${vendor} API error: ${redactSecrets(json.error.message)}`);
      }
      const inputTokens = json.usage?.prompt_tokens ?? Math.ceil(totalPromptChars / 4);
      const outputTokens = json.usage?.completion_tokens ?? 0;
      return {
        text: json.choices?.[0]?.message?.content ?? '',
        finishReason: json.choices?.[0]?.finish_reason ?? null,
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: isLocalZeroCost
            ? 0
            : Number(((inputTokens * 2 + outputTokens * 8) / 1_000_000).toFixed(4)),
        },
      };
    }

    if (effectiveProtocol === 'anthropic') {
      const messagesUrl = buildAnthropicMessagesUrl(baseUrl);
      const isOfficialAnthropic = /anthropic\.com/i.test(messagesUrl);
      const vendor = inferVendorLabel('anthropic', baseUrl);
      const maxTokens = Math.max(4096, Number(process.env.ANTHROPIC_MAX_TOKENS ?? 16384) || 16384);
      const payloadBody = JSON.stringify({
        model,
        max_tokens: maxTokens,
        stream: true,
        system,
        messages: conversation,
      });
      let res = await fetchWithRetry(
        messagesUrl,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: payloadBody,
        },
        { signal, onLog, streamMode: true, label: this.config.id }
      );
      // Domestic Anthropic-compatible plans (Volcengine /api/plan, Zhipu /api/anthropic, Bailian) also support Bearer auth
      if ((res.status === 401 || res.status === 403) && !isOfficialAnthropic) {
        res = await fetchWithRetry(
          messagesUrl,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${apiKey}`,
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
            },
            body: payloadBody,
          },
          { signal, onLog, streamMode: true, label: this.config.id }
        );
      }
      if (!res.ok) {
        throw new Error(`${vendor} API error ${res.status}: ${redactSecrets(await res.text())}`);
      }

      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (ct.includes('text/event-stream')) {
        let fullText = '';
        let finishReason: string | null = null;
        let inputTokens = 0;
        let outputTokens = 0;
        const logBuf = new LiveStreamLogBuffer(onLog);

        await readSseDataLines(
          res,
          (data) => {
            if (!data || data === '[DONE]') return;
            try {
              const ev = JSON.parse(data) as {
                type?: string;
                message?: { usage?: { input_tokens?: number; output_tokens?: number } };
                delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string | null };
                usage?: { output_tokens?: number };
              };
              if (ev.type === 'message_start' && ev.message?.usage?.input_tokens) {
                inputTokens = ev.message.usage.input_tokens;
              } else if (ev.type === 'content_block_delta') {
                if (ev.delta?.thinking) {
                  logBuf.pushReasoning(ev.delta.thinking);
                }
                if (ev.delta?.text) {
                  fullText += ev.delta.text;
                  logBuf.pushContent(ev.delta.text);
                }
              } else if (ev.type === 'message_delta') {
                if (ev.delta?.stop_reason) {
                  finishReason = ev.delta.stop_reason;
                }
                if (ev.usage?.output_tokens) {
                  outputTokens = ev.usage.output_tokens;
                }
              }
            } catch {
              // ignore malformed SSE chunk
            }
          },
          { signal }
        );
        logBuf.flush(true);

        if (inputTokens === 0) inputTokens = Math.ceil(totalPromptChars / 4);
        if (outputTokens === 0) outputTokens = Math.ceil(fullText.length / 4);

        return {
          text: fullText,
          finishReason,
          usage: {
            inputTokens,
            outputTokens,
            estimatedCostUsd: Number(((inputTokens * 3 + outputTokens * 15) / 1_000_000).toFixed(4)),
          },
        };
      }

      const json = (await res.json()) as {
        stop_reason?: string | null;
        content?: { type: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const inputTokens = json.usage?.input_tokens ?? 0;
      const outputTokens = json.usage?.output_tokens ?? 0;
      return {
        text: json.content?.find((b) => b.type === 'text')?.text ?? '',
        finishReason: json.stop_reason ?? null,
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: Number(((inputTokens * 3 + outputTokens * 15) / 1_000_000).toFixed(4)),
        },
      };
    }

    const cleanGeminiBase = validateLlmBaseUrl(baseUrl).replace(/\/+$/, '');
    const url = `${cleanGeminiBase}/models/${encodeURIComponent(
      model
    )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: conversation.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
          ...(options?.jsonMode
            ? { generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16384 } }
            : { generationConfig: { maxOutputTokens: 16384 } }),
        }),
      },
      { signal, onLog, streamMode: true, label: this.config.id }
    );
    if (!res.ok) {
      throw new Error(`Gemini API error ${res.status}: ${redactSecrets(await res.text())}`);
    }

    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (ct.includes('text/event-stream')) {
      let fullText = '';
      let finishReason: string | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      const logBuf = new LiveStreamLogBuffer(onLog);

      await readSseDataLines(
        res,
        (data) => {
          if (!data || data === '[DONE]') return;
          try {
            const chunk = JSON.parse(data) as {
              candidates?: {
                finishReason?: string | null;
                content?: { parts?: { text?: string }[] };
              }[];
              usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
            };
            const cand = chunk.candidates?.[0];
            if (cand?.finishReason) {
              finishReason = cand.finishReason;
            }
            const piece = cand?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
            if (piece) {
              fullText += piece;
              logBuf.push(piece);
            }
            if (chunk.usageMetadata) {
              inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
              outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
            }
          } catch {
            // ignore malformed SSE chunk
          }
        },
        { signal }
      );
      logBuf.flush(true);

      if (inputTokens === 0) inputTokens = Math.ceil(totalPromptChars / 4);
      if (outputTokens === 0) outputTokens = Math.ceil(fullText.length / 4);

      return {
        text: fullText,
        finishReason,
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: Number(((inputTokens * 1.25 + outputTokens * 10) / 1_000_000).toFixed(4)),
        },
      };
    }

    const rawJson = await res.json();
    const items = Array.isArray(rawJson) ? rawJson : [rawJson];
    let fullText = '';
    let finishReason: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    for (const item of items as {
      candidates?: { finishReason?: string | null; content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    }[]) {
      fullText += item.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      finishReason = item.candidates?.[0]?.finishReason ?? finishReason;
      inputTokens = item.usageMetadata?.promptTokenCount ?? inputTokens;
      outputTokens = item.usageMetadata?.candidatesTokenCount ?? outputTokens;
    }
    return {
      text: fullText,
      finishReason,
      usage: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: Number(((inputTokens * 1.25 + outputTokens * 10) / 1_000_000).toFixed(4)),
      },
    };
  }
}

function isBogusToolPlaceholderContent(rawBody: string): boolean {
  const trimmed = rawBody.trim();
  if (!trimmed) return true;
  if (
    /^<(?:seed:tool_call|tool_call|function_calls|invoke)\b/i.test(trimmed) ||
    /<\/(?:seed:tool_call|tool_call|function_calls)>/i.test(trimmed)
  ) {
    return true;
  }
  if (/^(?:<(?:read|view|cat|open|file_view|noop|placeholder)\b[^>]*\/?>\s*)+$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function extractSearchReplaceHunksFromBody(rawBody: string): { search: string; replace: string }[] {
  const edits: { search: string; replace: string }[] = [];
  const hunkRe =
    /<<<<<<< SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n=======[ \t]*\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
  let m: RegExpExecArray | null = hunkRe.exec(rawBody);
  while (m) {
    edits.push({ search: m[1] ?? '', replace: m[2] ?? '' });
    m = hunkRe.exec(rawBody);
  }
  return edits;
}

function extractXmlSearchReplaceHunks(rawBody: string): { search: string; replace: string }[] {
  const edits: { search: string; replace: string }[] = [];
  const xmlRe = /<search>[ \t]*\r?\n?([\s\S]*?)\r?\n?<\/search>\s*<replace>[ \t]*\r?\n?([\s\S]*?)\r?\n?<\/replace>/gi;
  let m: RegExpExecArray | null = xmlRe.exec(rawBody);
  while (m) {
    edits.push({ search: m[1] ?? '', replace: m[2] ?? '' });
    m = xmlRe.exec(rawBody);
  }
  return edits;
}

function hasOrphanedConflictMarkers(filePath: string, rawBody: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.md' || ext === '.txt' || ext === '.rst') return false;
  if (/^[ \t]*(?:<<<<<<<[ \t]*\S*|=======|>>>>>>>[ \t]*\S*)[ \t]*$/m.test(rawBody)) {
    return true;
  }
  if (/^\s*<(?:search|replace)>\s*$/im.test(rawBody) || /^\s*<\/(?:search|replace)>\s*$/im.test(rawBody)) {
    return true;
  }
  // Reject stray LLM meta-commentary / patch-protocol prose mistakenly wrapped in <<<FILE>>>
  if (
    rawBody.trim().length < 240 &&
    /SEARCH\/REPLACE\s+block\s+outside|outside\s+of\s+<<<FILE>>>/i.test(rawBody)
  ) {
    return true;
  }
  return false;
}

export function hasUnclosedFencedFileBlock(text: string): boolean {
  const openCount = (text.match(/<<<\s*FILE\b[:\s]*[^\r\n>]+>>>/gi) ?? []).length;
  if (openCount === 0) return false;
  const closeCount = (text.match(/<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>/gi) ?? []).length;
  return openCount > closeCount;
}

export function validateFileWriteIntegrity(
  workspacePath: string,
  relPath: string,
  candidateContent: string
): string | null {
  const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const ext = path.extname(normalizedRel).toLowerCase();

  // Guard JS/TS modules against catastrophic LLM truncation (e.g. overwriting a 120-line module with an 8-line stub
  // that silently wipes existing named exports and triggers cascading SyntaxError import failures).
  if (ext === '.mjs' || ext === '.js' || ext === '.ts' || ext === '.tsx') {
    const absPath = path.resolve(workspacePath, normalizedRel);
    if (!fs.existsSync(absPath)) return null;
    const existing = fs.readFileSync(absPath, 'utf8');
    const existingLines = existing.split(/\r?\n/).length;
    const candidateLines = candidateContent.split(/\r?\n/).length;
    if (existingLines >= 40 && candidateLines < Math.floor(existingLines * 0.25)) {
      const extractExports = (src: string): string[] => {
        const names = new Set<string>();
        for (const m of src.matchAll(
          /^\s*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm
        )) {
          if (m[1]) names.add(m[1]);
        }
        return [...names];
      };
      const existingExports = extractExports(existing);
      const candidateExports = new Set(extractExports(candidateContent));
      const dropped = existingExports.filter((e) => !candidateExports.has(e));
      if (existingExports.length >= 2 && dropped.length >= 2) {
        return `TRUNCATED_MODULE_OVERWRITE: Refused to overwrite "${normalizedRel}" (${existingLines} lines -> ${candidateLines} lines) dropping existing exports [${dropped.join(', ')}] — emit a surgical SEARCH/REPLACE patch or preserve all existing exports`;
      }
    }
    return null;
  }

  if (ext !== '.html' && ext !== '.htm') return null;

  // Reject any truncated HTML document (unclosed <script>/<style> or missing closing </body>/</html>)
  // BEFORE writing to disk — prevents LLM max_tokens cutoffs from destroying dynamic JS & existing files!
  const openScripts = (candidateContent.match(/<script\b[^>]*>/gi) ?? []).length;
  const closeScripts = (candidateContent.match(/<\/script\s*>/gi) ?? []).length;
  if (openScripts > closeScripts) {
    return `TRUNCATED_HTML_FILE: Refused to write "${normalizedRel}" with unclosed <script> tag (${openScripts} opened vs ${closeScripts} closed — likely max_tokens truncation mid-script)`;
  }
  const openStyles = (candidateContent.match(/<style\b[^>]*>/gi) ?? []).length;
  const closeStyles = (candidateContent.match(/<\/style\s*>/gi) ?? []).length;
  if (openStyles > closeStyles) {
    return `TRUNCATED_HTML_FILE: Refused to write "${normalizedRel}" with unclosed <style> tag (${openStyles} opened vs ${closeStyles} closed — likely max_tokens truncation mid-style)`;
  }
  const startsAsDoc = /(?:<!doctype\s+html|<html\b|<body\b)/i.test(candidateContent);
  if (startsAsDoc && !/<\/(?:html|body)\s*>/i.test(candidateContent)) {
    return `TRUNCATED_HTML_FILE: Refused to write "${normalizedRel}" missing closing </body>/</html> tag (likely max_tokens truncation)`;
  }

  const absPath = path.resolve(workspacePath, normalizedRel);
  if (!fs.existsSync(absPath)) return null;
  const existing = fs.readFileSync(absPath, 'utf8');
  const existingIsFullDoc = /<!doctype\s+html|<html\b/i.test(existing) && /<body\b/i.test(existing);
  if (!existingIsFullDoc) return null;
  const candidateIsFullDoc =
    /(?:<!doctype\s+html|<html\b)/i.test(candidateContent) && /<body\b/i.test(candidateContent);
  if (!candidateIsFullDoc) {
    return `CORRUPTED_HTML_OVERWRITE: Refused to overwrite full HTML document "${normalizedRel}" (${existing.length} bytes) with a non-HTML fragment (${candidateContent.trim().length} bytes)`;
  }
  // Protect promoted 1:1 S2 design prototype (`public/index.html`) from being downgraded into a bare skeleton
  if (
    normalizedRel === 'public/index.html' &&
    existing.length >= 6000 &&
    candidateContent.length < Math.floor(existing.length * 0.3) &&
    fs.existsSync(path.join(workspacePath, '.pipeline/design-prototype.html'))
  ) {
    return `PROTOTYPE_DOWNGRADE_BLOCKED: Refused to shrink promoted design shell "public/index.html" from ${existing.length} bytes to ${candidateContent.length} bytes — preserve the approved S2 DOM shell and use surgical SEARCH/REPLACE patches`;
  }
  return null;
}

function parseFencedFileBlocks(text: string): StructuredFileResponse | null {
  if (!/<<<\s*FILE\b[:\s]*[^\r\n>]+>>>/i.test(text)) {
    return null;
  }
  const summaryMatch = text.match(/^\s*SUMMARY:\s*(.+)$/im);
  const rootCauseMatch = text.match(/^\s*ROOT_CAUSE:\s*(.+)$/im);
  const files: { path: string; content: string }[] = [];
  const patchMap = new Map<string, { search: string; replace: string }[]>();
  const blockRegex =
    /<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>[ \t]*\r?\n([\s\S]*?)(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|(?=<<<\s*FILE\b)|$)/gi;
  let match: RegExpExecArray | null = blockRegex.exec(text);
  while (match) {
    const filePath = (match[1] ?? '').trim().replace(/^[`"']+|[`"']+$/g, '').trim();
    let body = match[2] ?? '';
    if (!filePath.toLowerCase().endsWith('.md')) {
      const strippedFence = body.trim().match(/^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/);
      if (strippedFence?.[1] !== undefined) {
        body = `${strippedFence[1]}\n`;
      }
    }
    if (filePath && !isBogusToolPlaceholderContent(body)) {
      if (body.includes('<<<<<<< SEARCH')) {
        // Model placed Aider SEARCH/REPLACE diff hunks inside <<<FILE>>>: convert to patches instead of writing conflict markers!
        const embeddedEdits = extractSearchReplaceHunksFromBody(body);
        if (embeddedEdits.length > 0) {
          const prev = patchMap.get(filePath) ?? [];
          prev.push(...embeddedEdits);
          patchMap.set(filePath, prev);
        }
      } else if (/<search>[\s\S]*?<\/search>\s*<replace>[\s\S]*?<\/replace>/i.test(body)) {
        // Model wrapped XML <search>/<replace> tags inside <<<FILE>>>: convert to patches instead of wiping the file!
        const xmlEdits = extractXmlSearchReplaceHunks(body);
        if (xmlEdits.length > 0) {
          const prev = patchMap.get(filePath) ?? [];
          prev.push(...xmlEdits);
          patchMap.set(filePath, prev);
        }
      } else if (hasOrphanedConflictMarkers(filePath, body)) {
        // Reject partial/corrupted merge markers or stray patch-protocol prose
        // so DirectApiAgentRunner triggers in-flight auto-correction instead of corrupting disk files!
        throw new Error(
          `CORRUPTED_CONFLICT_MARKERS: File block for ${filePath} contains unresolved diff/patch markers`
        );
      } else {
        const existingIdx = files.findIndex((f) => f.path === filePath);
        if (existingIdx >= 0) {
          files[existingIdx] = { path: filePath, content: body };
        } else {
          files.push({ path: filePath, content: body });
        }
      }
    }
    match = blockRegex.exec(text);
  }

  const textOutsideFenced = text.replace(
    /<<<\s*FILE\b[:\s]*[^\r\n>]+?\s*>>>[ \t]*\r?\n[\s\S]*?(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|$)/gi,
    '\n'
  );
  for (const standalone of parseSearchReplaceBlocks(textOutsideFenced)) {
    const prev = patchMap.get(standalone.path) ?? [];
    prev.push(...standalone.edits);
    patchMap.set(standalone.path, prev);
  }

  const patches: FilePatchOperation[] = [...patchMap.entries()].map(([p, edits]) => ({
    path: p,
    edits,
  }));
  if (files.length === 0 && patches.length === 0) {
    return null;
  }
  return {
    summary:
      summaryMatch?.[1]?.trim() ||
      `Generated ${files.length} file(s)${patches.length > 0 ? ` and ${patches.length} patch(es)` : ''}`,
    rootCause: rootCauseMatch?.[1]?.trim(),
    files,
    patches,
  };
}

function parseMarkdownLabeledFileBlocks(text: string): StructuredFileResponse | null {
  const files: { path: string; content: string }[] = [];
  const mdFileRegex =
    /(?:^|\n)(?:#{1,4}\s*|\*\*|File:\s*|文件[:：]\s*)`?((?:\.pipeline\/|[a-zA-Z0-9_-]+\/)[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+|DESIGN\.md|package\.json)`?\*\*?[ \t]*\r?\n+```[\w-]*\r?\n([\s\S]*?)\r?\n```/g;
  let m: RegExpExecArray | null = mdFileRegex.exec(text);
  while (m) {
    const filePath = (m[1] ?? '').trim();
    const body = m[2] ?? '';
    if (filePath && body.trim().length > 0) {
      const idx = files.findIndex((f) => f.path === filePath);
      const formatted = `${body}\n`;
      if (idx >= 0) files[idx] = { path: filePath, content: formatted };
      else files.push({ path: filePath, content: formatted });
    }
    m = mdFileRegex.exec(text);
  }
  if (files.length === 0) return null;
  return {
    summary: `Extracted ${files.length} file(s) from labeled code blocks`,
    files,
    patches: parseSearchReplaceBlocks(text),
  };
}

function salvageFilesFromTruncatedJson(text: string): StructuredFileResponse | null {
  const start = text.indexOf('{');
  if (start < 0 || !/"files"\s*:\s*\[/.test(text)) {
    return null;
  }
  const slice = text.slice(start);
  const files: { path: string; content: string }[] = [];
  // Match complete JSON file objects {"path": "...", "content": "..."}
  const completeRegex =
    /"path"\s*:\s*"((?:[^"\\]|\\.)+)"\s*,\s*"content"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null = completeRegex.exec(slice);
  let lastEnd = 0;
  while (m) {
    try {
      const p = JSON.parse(`"${m[1]}"`) as string;
      const c = JSON.parse(`"${m[2]}"`) as string;
      if (p && c) files.push({ path: p, content: c });
      lastEnd = m.index + m[0].length;
    } catch {
      // skip malformed pair
    }
    m = completeRegex.exec(slice);
  }

  // Also salvage a trailing unterminated "path": "...", "content": "...<EOF>
  const remainder = slice.slice(lastEnd);
  const trailingMatch = remainder.match(
    /"path"\s*:\s*"((?:[^"\\]|\\.)+)"\s*,\s*"content"\s*:\s*"([\s\S]+)$/
  );
  if (trailingMatch?.[1] && trailingMatch[2]) {
    const rawTrailing = trailingMatch[2].replace(/\\$/, '');
    try {
      const p = JSON.parse(`"${trailingMatch[1]}"`) as string;
      const c = JSON.parse(`"${rawTrailing}"`) as string;
      if (p && c.trim().length >= 80 && !files.some((f) => f.path === p)) {
        files.push({ path: p, content: `${c}\n` });
      }
    } catch {
      // ignore if unrecoverable escape sequence
    }
  }

  if (files.length === 0) return null;
  const summaryMatch = slice.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  let summary = `Recovered ${files.length} file(s) from partial JSON stream`;
  if (summaryMatch?.[1]) {
    try {
      summary = JSON.parse(`"${summaryMatch[1]}"`) as string;
    } catch {
      // keep default summary
    }
  }
  return { summary, files, patches: [] };
}

export function parseStructuredJson(raw: string): StructuredFileResponse {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // 1. Primary zero-escape fenced file protocol (<<<FILE: path>>> ... <<<END_FILE>>>)
  const fenced = parseFencedFileBlocks(withoutThinking);
  if (fenced) {
    return fenced;
  }

  const cleaned = withoutThinking
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();

  // 2. Standard JSON structured response ({ summary, files, patches })
  let parsed: Partial<StructuredFileResponse> & { files?: unknown };
  try {
    parsed = JSON.parse(cleaned) as Partial<StructuredFileResponse>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1)) as Partial<StructuredFileResponse>;
      } catch {
        const salvaged = salvageFilesFromTruncatedJson(cleaned);
        if (salvaged) return salvaged;
        const mdBlocks = parseMarkdownLabeledFileBlocks(withoutThinking);
        if (mdBlocks) return mdBlocks;
        const blockPatches = parseSearchReplaceBlocks(withoutThinking);
        if (blockPatches.length > 0) {
          return { summary: 'Applied SEARCH/REPLACE diff blocks', files: [], patches: blockPatches };
        }
        throw new Error(
          `模型输出未包含可解析的文件块或完整 JSON（可能是模型单次 max_tokens 截断，前 160 字：${cleaned.slice(0, 160)}）`
        );
      }
    } else {
      const salvaged = salvageFilesFromTruncatedJson(cleaned);
      if (salvaged) return salvaged;
      const mdBlocks = parseMarkdownLabeledFileBlocks(withoutThinking);
      if (mdBlocks) return mdBlocks;
      const blockPatches = parseSearchReplaceBlocks(withoutThinking);
      if (blockPatches.length > 0) {
        return { summary: 'Applied SEARCH/REPLACE diff blocks', files: [], patches: blockPatches };
      }
      throw new Error(
        `模型输出未包含可解析的文件块或 JSON（前 160 字：${cleaned.slice(0, 160)}）`
      );
    }
  }

  const patches: FilePatchOperation[] = Array.isArray(parsed.patches)
    ? parsed.patches.filter(
        (p): p is FilePatchOperation =>
          Boolean(
            p &&
              typeof p.path === 'string' &&
              Array.isArray(p.edits) &&
              p.edits.every(
                (e) => e && typeof e.search === 'string' && typeof e.replace === 'string'
              )
          )
      )
    : [];

  let normalizedFiles: { path: string; content: string }[] = [];
  if (Array.isArray(parsed.files)) {
    normalizedFiles = parsed.files.filter(
      (f): f is { path: string; content: string } =>
        Boolean(f && typeof f.path === 'string' && typeof f.content === 'string')
    );
  } else if (parsed.files && typeof parsed.files === 'object') {
    for (const [filePath, fileContent] of Object.entries(parsed.files as Record<string, unknown>)) {
      if (typeof filePath === 'string' && typeof fileContent === 'string') {
        normalizedFiles.push({ path: filePath, content: fileContent });
      }
    }
  }

  const safeFiles: { path: string; content: string }[] = [];
  for (const f of normalizedFiles) {
    if (!f.path.trim() || isBogusToolPlaceholderContent(f.content)) continue;
    if (f.content.includes('<<<<<<< SEARCH')) {
      const embedded = extractSearchReplaceHunksFromBody(f.content);
      if (embedded.length > 0) {
        patches.push({ path: f.path.trim(), edits: embedded });
      }
      continue;
    }
    if (/<search>[\s\S]*?<\/search>\s*<replace>[\s\S]*?<\/replace>/i.test(f.content)) {
      const xmlEdits = extractXmlSearchReplaceHunks(f.content);
      if (xmlEdits.length > 0) {
        patches.push({ path: f.path.trim(), edits: xmlEdits });
      }
      continue;
    }
    if (hasOrphanedConflictMarkers(f.path.trim(), f.content)) {
      throw new Error(
        `CORRUPTED_CONFLICT_MARKERS: File block for ${f.path.trim()} contains unresolved diff/patch markers`
      );
    }
    safeFiles.push(f);
  }

  return {
    summary: String(parsed.summary ?? ''),
    rootCause: parsed.rootCause ? String(parsed.rootCause) : undefined,
    files: safeFiles,
    patches,
  };
}
