import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRunner,
  AgentTaskContext,
  AgentTaskResult,
  AgentUsageMetrics,
  RunnerInfo,
} from './types.js';
import { buildStagePrompt } from './cli-runner.js';
import {
  applySearchReplacePatches,
  parseSearchReplaceBlocks,
  type FilePatchOperation,
} from '../repo-map.js';
import { isPathInsideRoot, redactSecrets } from '../security.js';

export interface ApiRunnerConfig {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'gemini';
  envKey: string;
  model: string;
  baseUrl?: string;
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
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  label?: string;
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
    options?.timeoutMs ?? (Number(process.env.FORGEFLOW_LLM_TIMEOUT_MS ?? 120_000) || 120_000)
  );
  const label = options?.label ?? 'LLM API';

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options?.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = options?.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    try {
      const res = await fetch(url, { ...init, signal: combinedSignal });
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
      if (options?.signal?.aborted) {
        throw new Error('RUN_CANCELLED');
      }
      lastError = err instanceof Error ? err : new Error(String(err));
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

export class DirectApiAgentRunner implements AgentRunner {
  readonly info: RunnerInfo;
  private readonly config: ApiRunnerConfig;

  constructor(config: ApiRunnerConfig) {
    this.config = config;
    const apiKey = process.env[config.envKey];
    const available = Boolean(apiKey && apiKey.trim().length > 0);
    this.info = {
      id: config.id,
      name: config.name,
      kind: 'api',
      available,
      description: `直连 ${config.provider.toUpperCase()} HTTP API (${config.model})，自动注入工作区上下文、结构化写入文件并计量成本`,
      detail: available
        ? `已检测到环境变量 ${config.envKey}`
        : `未配置环境变量 ${config.envKey}（配置后重启即可启用）`,
    };
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    const apiKey = process.env[this.config.envKey];
    if (!apiKey) {
      throw new Error(`API Runner "${this.info.id}" 缺少环境变量 ${this.config.envKey}`);
    }
    if (ctx.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }

    if (ctx.role === 'code-reviewer') {
      const reviewPrompt = buildStagePrompt(ctx, { includeWorkspaceSnapshot: false });
      const { text: rawReview, usage } = await this.callProvider(
        apiKey,
        'You are an independent read-only adversarial code reviewer. Output valid JSON only.',
        reviewPrompt,
        ctx.signal,
        ctx.onLog
      );
      return {
        summary: `[${this.info.id}] 独立对抗式代码审查完成`,
        filesWritten: [],
        rawOutput: redactSecrets(rawReview).slice(0, 8000),
        usage,
      };
    }

    const systemPrompt = [
      'You are an autonomous software engineering agent inside ForgeFlow.',
      'Respond ONLY with a valid JSON object matching this exact schema:',
      '{ "summary": "string", "rootCause": "optional string", "patches": [{ "path": "existing/file.ts", "edits": [{ "search": "exact existing snippet", "replace": "new snippet" }] }], "files": [{ "path": "new/file.ts", "content": "full file content" }] }',
      'Prefer "patches" (Aider-style exact SEARCH/REPLACE edits) when modifying existing files to minimize tokens and avoid accidental truncation. Use "files" for newly created files. Never use placeholders like "// TODO" or "// rest unchanged".',
    ].join('\n');

    const userPrompt = buildStagePrompt(ctx, { includeWorkspaceSnapshot: true });
    ctx.onLog?.(
      `[${this.info.id}] Sending ${ctx.stageId} (${ctx.role}) prompt (${userPrompt.length} chars) to ${this.config.model}...\n`,
      'stdout'
    );

    const { text: rawText, usage } = await this.callProvider(
      apiKey,
      systemPrompt,
      userPrompt,
      ctx.signal,
      ctx.onLog
    );
    ctx.onLog?.(
      `[${this.info.id}] Response received (${usage.inputTokens} in / ${usage.outputTokens} out, $${usage.estimatedCostUsd.toFixed(4)})\n`,
      'stdout'
    );

    const parsed = parseStructuredJson(rawText);

    const written: string[] = [];
    const lockedSet = new Set(ctx.repairContext?.lockedTestFiles ?? []);
    if (parsed.patches.length > 0) {
      const patched = applySearchReplacePatches(ctx.workspacePath, parsed.patches, lockedSet);
      written.push(...patched);
    }
    for (const file of parsed.files) {
      const normalized = path.normalize(file.path).replace(/^(\.\.[/\\])+/, '');
      if (lockedSet.has(normalized)) {
        throw new Error(`SECURITY_VIOLATION: API agent attempted to modify locked test file ${normalized}`);
      }
      const abs = path.resolve(ctx.workspacePath, normalized);
      if (!isPathInsideRoot(ctx.workspacePath, abs)) {
        throw new Error(`PATH_TRAVERSAL_BLOCKED: ${file.path}`);
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, file.content, 'utf8');
      if (!written.includes(normalized)) written.push(normalized);
    }

    if (written.length > 0) {
      ctx.onLog?.(`[${this.info.id}] Written files: ${written.join(', ')}\n`, 'stdout');
    }

    return {
      summary: parsed.summary || `[${this.info.id}] 完成 ${ctx.stageId}`,
      rootCause: parsed.rootCause,
      filesWritten: written,
      rawOutput: redactSecrets(rawText).slice(0, 8000),
      usage,
    };
  }

  private async callProvider(
    apiKey: string,
    system: string,
    user: string,
    signal?: AbortSignal,
    onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void
  ): Promise<{ text: string; usage: AgentUsageMetrics }> {
    if (this.config.provider === 'openai') {
      const base = this.config.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
      const res = await fetchWithRetry(
        `${base.replace(/\/$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: this.config.model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
        },
        { signal, onLog, label: this.info.id }
      );
      if (!res.ok) throw new Error(`OpenAI API error ${res.status}: ${redactSecrets(await res.text())}`);
      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const inputTokens = json.usage?.prompt_tokens ?? 0;
      const outputTokens = json.usage?.completion_tokens ?? 0;
      return {
        text: json.choices?.[0]?.message?.content ?? '{}',
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: Number(((inputTokens * 2 + outputTokens * 8) / 1_000_000).toFixed(4)),
        },
      };
    }

    if (this.config.provider === 'anthropic') {
      const base = this.config.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com/v1';
      const maxTokens = Math.max(4096, Number(process.env.ANTHROPIC_MAX_TOKENS ?? 16384) || 16384);
      const res = await fetchWithRetry(
        `${base.replace(/\/$/, '')}/messages`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: this.config.model,
            max_tokens: maxTokens,
            system,
            messages: [{ role: 'user', content: user }],
          }),
        },
        { signal, onLog, label: this.info.id }
      );
      if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${redactSecrets(await res.text())}`);
      const json = (await res.json()) as {
        content?: { type: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const inputTokens = json.usage?.input_tokens ?? 0;
      const outputTokens = json.usage?.output_tokens ?? 0;
      return {
        text: json.content?.find((b) => b.type === 'text')?.text ?? '{}',
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: Number(((inputTokens * 3 + outputTokens * 15) / 1_000_000).toFixed(4)),
        },
      };
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.config.model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      },
      { signal, onLog, label: this.info.id }
    );
    if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${redactSecrets(await res.text())}`);
    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const inputTokens = json.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = json.usageMetadata?.candidatesTokenCount ?? 0;
    return {
      text: json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}',
      usage: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: Number(((inputTokens * 1.25 + outputTokens * 10) / 1_000_000).toFixed(4)),
      },
    };
  }
}

export function parseStructuredJson(raw: string): StructuredFileResponse {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();

  let parsed: Partial<StructuredFileResponse>;
  try {
    parsed = JSON.parse(cleaned) as Partial<StructuredFileResponse>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1)) as Partial<StructuredFileResponse>;
      } catch {
        const blockPatches = parseSearchReplaceBlocks(raw);
        if (blockPatches.length > 0) {
          return { summary: 'Applied SEARCH/REPLACE diff blocks', files: [], patches: blockPatches };
        }
        throw new Error('LLM API returned non-JSON structured output');
      }
    } else {
      const blockPatches = parseSearchReplaceBlocks(raw);
      if (blockPatches.length > 0) {
        return { summary: 'Applied SEARCH/REPLACE diff blocks', files: [], patches: blockPatches };
      }
      throw new Error('LLM API returned non-JSON structured output');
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

  return {
    summary: String(parsed.summary ?? ''),
    rootCause: parsed.rootCause ? String(parsed.rootCause) : undefined,
    files: Array.isArray(parsed.files)
      ? parsed.files.filter(
          (f): f is { path: string; content: string } =>
            Boolean(f && typeof f.path === 'string' && typeof f.content === 'string')
        )
      : [],
    patches,
  };
}
