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
import { redactSecrets } from '../security.js';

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

    const systemPrompt = [
      'You are an autonomous software engineering agent inside ForgeFlow.',
      'Respond ONLY with a valid JSON object matching this exact schema:',
      '{ "summary": "string", "rootCause": "optional string", "files": [{ "path": "relative/file/path", "content": "full file content" }] }',
      'Only include files you are creating or modifying. Never use placeholders like "// TODO" or "// rest unchanged". Output complete runnable file contents.',
    ].join('\n');

    const userPrompt = buildStagePrompt(ctx, { includeWorkspaceSnapshot: true });
    ctx.onLog?.(
      `[${this.info.id}] Sending ${ctx.stageId} (${ctx.role}) prompt (${userPrompt.length} chars) to ${this.config.model}...\n`,
      'stdout'
    );

    const { text: rawText, usage } = await this.callProvider(apiKey, systemPrompt, userPrompt, ctx.signal);
    ctx.onLog?.(
      `[${this.info.id}] Response received (${usage.inputTokens} in / ${usage.outputTokens} out, $${usage.estimatedCostUsd.toFixed(4)})\n`,
      'stdout'
    );

    const parsed = parseStructuredJson(rawText);

    const written: string[] = [];
    const lockedSet = new Set(ctx.repairContext?.lockedTestFiles ?? []);
    for (const file of parsed.files) {
      const normalized = path.normalize(file.path).replace(/^(\.\.[/\\])+/, '');
      if (lockedSet.has(normalized)) {
        throw new Error(`SECURITY_VIOLATION: API agent attempted to modify locked test file ${normalized}`);
      }
      const abs = path.resolve(ctx.workspacePath, normalized);
      if (!abs.startsWith(path.resolve(ctx.workspacePath))) {
        throw new Error(`PATH_TRAVERSAL_BLOCKED: ${file.path}`);
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, file.content, 'utf8');
      written.push(normalized);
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
    signal?: AbortSignal
  ): Promise<{ text: string; usage: AgentUsageMetrics }> {
    if (this.config.provider === 'openai') {
      const base = this.config.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
      const res = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal,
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
      });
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
      const res = await fetch(`${base.replace(/\/$/, '')}/messages`, {
        method: 'POST',
        signal,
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
      });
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
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    });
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
      parsed = JSON.parse(cleaned.slice(start, end + 1)) as Partial<StructuredFileResponse>;
    } else {
      throw new Error('LLM API returned non-JSON structured output');
    }
  }

  return {
    summary: String(parsed.summary ?? ''),
    rootCause: parsed.rootCause ? String(parsed.rootCause) : undefined,
    files: Array.isArray(parsed.files)
      ? parsed.files.filter(
          (f): f is { path: string; content: string } =>
            Boolean(f && typeof f.path === 'string' && typeof f.content === 'string')
        )
      : [],
  };
}
