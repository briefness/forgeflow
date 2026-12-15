/**
 * Multi-Turn Native Tool-Use Coding Agent Loop (`src/core/runners/tool-agent-loop.ts`).
 *
 * Brings Claude Code / OpenHands / SWE-agent iterative tool-calling execution to ForgeFlow's
 * Direct API Runner across BOTH Anthropic Messages API and OpenAI-Compatible Chat Completions
 * APIs, with strict workspace path jailing, locked-test protection, read-only kit guards,
 * and automatic graceful fallback when a third-party endpoint does not support `tools`.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  assertSafeWorkspaceRelativeWrite,
  buildSafeSubprocessEnv,
  redactSecrets,
} from '../security.js';
import type { AgentUsageMetrics } from './types.js';
import {
  buildAnthropicMessagesUrl,
  fetchWithRetry,
  isAnthropicProtocolUrl,
  normalizeOpenAiCompatibleBaseUrl,
} from './api-runner.js';

const execFileAsync = promisify(execFile);

const READONLY_BUILTIN_KIT_FILES = new Set([
  'public/motion-kit.css',
  'public/motion-kit.js',
  'public/ui-kit.css',
  'public/ui-kit.js',
  'public/webgl-stage.js',
  'public/globe-3d.js',
]);

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

export interface ToolAgentLoopInput {
  protocol: 'openai' | 'anthropic' | 'ollama';
  apiKey: string;
  baseUrl: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  workspacePath: string;
  lockedFiles: Set<string>;
  maxTurns?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  label?: string;
}

export interface ToolAgentLoopResult {
  completed: boolean;
  fallbackToSingleShot?: boolean;
  summary: string;
  rootCause?: string;
  filesWritten: string[];
  skippedReadonlyFiles: string[];
  rawOutput: string;
  turnsUsed: number;
  usage: AgentUsageMetrics;
}

interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const CODING_TOOL_DEFS: readonly ToolDef[] = [
  {
    name: 'list_files',
    description: 'List files in the workspace directory (relative path, default ".").',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Optional relative directory path' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a workspace file with optional 1-based start_line and end_line.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        start_line: { type: 'integer', description: 'Optional 1-based start line' },
        end_line: { type: 'integer', description: 'Optional 1-based end line' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_code',
    description: 'Search for a case-insensitive substring across workspace source files.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring to search for' },
        dir: { type: 'string', description: 'Optional subdirectory to scope search' },
      },
      required: ['query'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Surgically replace an exact target snippet inside an existing workspace file without rewriting the whole file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        target: { type: 'string', description: 'Exact existing text to replace' },
        replacement: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or completely overwrite a workspace file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        content: { type: 'string', description: 'Complete file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_check',
    description: 'Run workspace verification script ("typecheck" or "test") to immediately verify edits.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['typecheck', 'test'] },
      },
      required: ['kind'],
    },
  },
];

function normalizeRel(rawRel: string): string {
  return path
    .normalize(rawRel)
    .replace(/^(\.\.[/\\])+/, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function resolveSafeReadPath(workspacePath: string, rawRel: string): { rel: string; abs: string } {
  const root = path.resolve(workspacePath);
  const abs = path.resolve(root, rawRel || '.');
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`Path traversal rejected: ${rawRel}`);
  }
  return { rel: path.relative(root, abs).replace(/\\/g, '/') || '.', abs };
}

export async function executeWorkspaceTool(
  workspacePath: string,
  toolName: string,
  args: Record<string, unknown>,
  ctx: {
    lockedFiles: Set<string>;
    filesWritten: Set<string>;
    skippedReadonlyFiles: Set<string>;
    onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  }
): Promise<string> {
  const isLocked = (rel: string): boolean => {
    const clean = normalizeRel(rel).toLowerCase();
    for (const lf of ctx.lockedFiles) {
      if (normalizeRel(lf).toLowerCase() === clean) return true;
    }
    return false;
  };

  try {
    switch (toolName) {
      case 'list_files': {
        const { abs } = resolveSafeReadPath(workspacePath, String(args.dir ?? '.'));
        if (!fs.existsSync(abs)) return `Directory not found: ${String(args.dir ?? '.')}`;
        const out: string[] = [];
        const walk = (d: string, depth: number) => {
          if (depth > 4 || out.length >= 160) return;
          for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const full = path.join(d, entry.name);
            const rel = path.relative(workspacePath, full).replace(/\\/g, '/');
            if (entry.isDirectory()) {
              walk(full, depth + 1);
            } else {
              out.push(rel);
            }
          }
        };
        walk(abs, 0);
        return out.sort().join('\n') || '(empty directory)';
      }
      case 'read_file': {
        const rawPath = String(args.path ?? '').trim();
        if (!rawPath) return 'Error: path is required';
        const { rel, abs } = resolveSafeReadPath(workspacePath, rawPath);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          return `Error: file not found: ${rel}`;
        }
        const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
        const start = Math.max(1, Number(args.start_line ?? 1) || 1);
        const end = Math.min(lines.length, Number(args.end_line ?? start + 220) || start + 220);
        const slice = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`);
        return `[${rel} lines ${start}-${end} of ${lines.length}]\n${redactSecrets(slice.join('\n')).slice(0, 14_000)}`;
      }
      case 'search_code': {
        const query = String(args.query ?? '').trim();
        if (!query) return 'Error: query is required';
        const { abs } = resolveSafeReadPath(workspacePath, String(args.dir ?? '.'));
        if (!fs.existsSync(abs)) return `Directory not found: ${String(args.dir ?? '.')}`;
        const lowerQ = query.toLowerCase();
        const hits: string[] = [];
        const walk = (d: string) => {
          if (hits.length >= 40) return;
          for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) {
              walk(full);
            } else if (/\.(?:mjs|js|ts|tsx|vue|json|css|html|sql|md|py|go|swift|kt|dart)$/i.test(entry.name)) {
              const text = fs.readFileSync(full, 'utf8');
              if (!text.toLowerCase().includes(lowerQ)) continue;
              const rel = path.relative(workspacePath, full).replace(/\\/g, '/');
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length && hits.length < 40; i += 1) {
                if (lines[i]!.toLowerCase().includes(lowerQ)) {
                  hits.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 140)}`);
                }
              }
            }
          }
        };
        walk(abs);
        return hits.length > 0 ? redactSecrets(hits.join('\n')) : `No matches for "${query}"`;
      }
      case 'edit_file': {
        const rawPath = String(args.path ?? '').trim();
        const target = String(args.target ?? '');
        const replacement = String(args.replacement ?? '');
        if (!rawPath || !target) return 'Error: path and non-empty target are required';
        const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(workspacePath, rawPath);
        if (isLocked(normalized)) return `BLOCKED: ${normalized} is a locked acceptance test file`;
        if (READONLY_BUILTIN_KIT_FILES.has(normalized) && fs.existsSync(absPath)) {
          ctx.skippedReadonlyFiles.add(normalized);
          return `BLOCKED: ${normalized} is a read-only built-in ForgeFlow kit file`;
        }
        if (!fs.existsSync(absPath)) return `Error: file does not exist: ${normalized}`;
        const current = fs.readFileSync(absPath, 'utf8');
        if (!current.includes(target)) {
          return `Error: target text not found in ${normalized}. Call read_file to verify exact lines.`;
        }
        const next = current.replace(target, replacement);
        fs.writeFileSync(absPath, next, 'utf8');
        ctx.filesWritten.add(normalized);
        ctx.onLog?.(`✎ [Tool-Agent] 局部编辑：${normalized}\n`, 'stdout');
        return `OK: updated ${normalized}`;
      }
      case 'write_file': {
        const rawPath = String(args.path ?? '').trim();
        const content = String(args.content ?? '');
        if (!rawPath) return 'Error: path is required';
        const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(workspacePath, rawPath);
        if (isLocked(normalized)) return `BLOCKED: ${normalized} is a locked acceptance test file`;
        if (READONLY_BUILTIN_KIT_FILES.has(normalized) && fs.existsSync(absPath)) {
          ctx.skippedReadonlyFiles.add(normalized);
          return `BLOCKED: ${normalized} is a read-only built-in ForgeFlow kit file`;
        }
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, content, 'utf8');
        ctx.filesWritten.add(normalized);
        ctx.onLog?.(`📄 [Tool-Agent] 写入文件：${normalized}\n`, 'stdout');
        return `OK: wrote ${normalized} (${content.length} chars)`;
      }
      case 'run_check': {
        const kind = args.kind === 'test' ? 'test' : 'typecheck';
        ctx.onLog?.(`⚡ [Tool-Agent] 执行即时自检：npm run ${kind}\n`, 'stdout');
        try {
          const { stdout, stderr } = await execFileAsync('npm', ['run', kind], {
            cwd: workspacePath,
            env: buildSafeSubprocessEnv(),
            timeout: 25_000,
            maxBuffer: 2 * 1024 * 1024,
          });
          return `PASS (npm run ${kind}):\n${redactSecrets(`${stdout}\n${stderr}`).trim().slice(-2500)}`;
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string; message?: string };
          const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.trim();
          return `FAIL (npm run ${kind}):\n${redactSecrets(combined).slice(-3500)}`;
        }
      }
      default:
        return `Error: unknown tool "${toolName}"`;
    }
  } catch (err) {
    return `Tool error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function runToolUseCodingLoop(
  input: ToolAgentLoopInput
): Promise<ToolAgentLoopResult> {
  const maxTurns = Math.max(
    2,
    Math.min(18, input.maxTurns ?? (Number(process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS ?? 10) || 10))
  );
  const useAnthropic =
    input.protocol === 'anthropic' ||
    (input.protocol === 'openai' && isAnthropicProtocolUrl(input.baseUrl));

  const filesWritten = new Set<string>();
  const skippedReadonlyFiles = new Set<string>();
  const usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  let finalText = '';
  let turnsUsed = 0;

  const toolSysPrompt = [
    input.systemPrompt,
    '',
    'MULTI-TURN TOOL-USE CODING MODE (Claude Code / OpenHands Protocol):',
    'You have direct workspace tools (`list_files`, `read_file`, `search_code`, `edit_file`, `write_file`, `run_check`).',
    '1. Inspect files before editing; prefer surgical `edit_file` over full overwrites when modifying existing files.',
    '2. NEVER modify locked acceptance test files or read-only built-in kit files.',
    '3. Before finishing, run `run_check("typecheck")` (and `run_check("test")` for final fixes) to verify your changes pass.',
    '4. When done, reply with concise plain text starting with `SUMMARY:` (and `ROOT_CAUSE:` if repairing a failure).',
  ].join('\n');

  if (useAnthropic) {
    const endpoint = buildAnthropicMessagesUrl(input.baseUrl);
    const anthropicTools = CODING_TOOL_DEFS.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
    const messages: { role: 'user' | 'assistant'; content: unknown }[] = [
      { role: 'user', content: input.userPrompt },
    ];

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      if (input.signal?.aborted) throw new Error('RUN_CANCELLED');
      turnsUsed = turn;
      const res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': input.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: input.model,
            max_tokens: 8192,
            system: toolSysPrompt,
            tools: anthropicTools,
            messages,
          }),
        },
        { signal: input.signal, onLog: input.onLog, label: `${input.label ?? 'tool-loop'}:t${turn}` }
      );
      if (!res.ok) {
        const bodyText = redactSecrets(await res.text());
        if ((res.status === 400 || res.status === 422 || res.status === 404) && turn === 1) {
          return {
            completed: false,
            fallbackToSingleShot: true,
            summary: '',
            filesWritten: [],
            skippedReadonlyFiles: [],
            rawOutput: bodyText,
            turnsUsed: 0,
            usage,
          };
        }
        throw new Error(`Anthropic Tool-Loop HTTP ${res.status}: ${bodyText.slice(0, 320)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const inTok = data.usage?.input_tokens ?? 0;
      const outTok = data.usage?.output_tokens ?? 0;
      usage.inputTokens += inTok;
      usage.outputTokens += outTok;
      usage.estimatedCostUsd = Number(
        (usage.estimatedCostUsd + (inTok * 3 + outTok * 15) / 1_000_000).toFixed(4)
      );

      const blocks = data.content ?? [];
      const textParts = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text!);
      if (textParts.length > 0) finalText = textParts.join('\n');
      const toolCalls = blocks.filter((b) => b.type === 'tool_use' && b.id && b.name);
      if (toolCalls.length === 0) break;

      messages.push({ role: 'assistant', content: blocks });
      const toolResults: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = [];
      for (const tc of toolCalls) {
        const out = await executeWorkspaceTool(input.workspacePath, tc.name!, tc.input ?? {}, {
          lockedFiles: input.lockedFiles,
          filesWritten,
          skippedReadonlyFiles,
          onLog: input.onLog,
        });
        toolResults.push({ type: 'tool_result', tool_use_id: tc.id!, content: out });
      }
      messages.push({ role: 'user', content: toolResults });
    }
  } else {
    const cleanBase = normalizeOpenAiCompatibleBaseUrl(input.baseUrl);
    const endpoint = `${cleanBase}/chat/completions`;
    const openaiTools = CODING_TOOL_DEFS.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: toolSysPrompt },
      { role: 'user', content: input.userPrompt },
    ];

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      if (input.signal?.aborted) throw new Error('RUN_CANCELLED');
      turnsUsed = turn;
      const res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${input.apiKey}`,
          },
          body: JSON.stringify({
            model: input.model,
            ...(input.reasoningEffort ? { reasoning_effort: input.reasoningEffort } : {}),
            tools: openaiTools,
            tool_choice: 'auto',
            messages,
          }),
        },
        { signal: input.signal, onLog: input.onLog, label: `${input.label ?? 'tool-loop'}:t${turn}` }
      );
      if (!res.ok) {
        const bodyText = redactSecrets(await res.text());
        if ((res.status === 400 || res.status === 422 || res.status === 404) && turn === 1) {
          return {
            completed: false,
            fallbackToSingleShot: true,
            summary: '',
            filesWritten: [],
            skippedReadonlyFiles: [],
            rawOutput: bodyText,
            turnsUsed: 0,
            usage,
          };
        }
        throw new Error(`OpenAI Tool-Loop HTTP ${res.status}: ${bodyText.slice(0, 320)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            role?: string;
            content?: string | null;
            tool_calls?: Array<{ id: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const inTok = data.usage?.prompt_tokens ?? 0;
      const outTok = data.usage?.completion_tokens ?? 0;
      usage.inputTokens += inTok;
      usage.outputTokens += outTok;
      usage.estimatedCostUsd = Number(
        (usage.estimatedCostUsd + (inTok * 2 + outTok * 8) / 1_000_000).toFixed(4)
      );

      const msg = data.choices?.[0]?.message;
      if (msg?.content) finalText = msg.content;
      const toolCalls = msg?.tool_calls ?? [];
      if (toolCalls.length === 0) break;

      messages.push({
        role: 'assistant',
        content: msg?.content ?? null,
        tool_calls: toolCalls,
      });
      for (const tc of toolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function?.arguments || '{}') as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        const out = await executeWorkspaceTool(
          input.workspacePath,
          tc.function?.name || '',
          parsedArgs,
          {
            lockedFiles: input.lockedFiles,
            filesWritten,
            skippedReadonlyFiles,
            onLog: input.onLog,
          }
        );
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: out,
        });
      }
    }
  }

  const rootCauseMatch = finalText.match(/ROOT_CAUSE:\s*(.+)/i);
  const summaryMatch = finalText.match(/SUMMARY:\s*(.+)/i);
  return {
    completed: filesWritten.size > 0,
    fallbackToSingleShot: filesWritten.size === 0,
    summary: summaryMatch?.[1]?.trim() || finalText.trim().slice(0, 220) || 'Tool-Use Agent 完成修改',
    rootCause: rootCauseMatch?.[1]?.trim(),
    filesWritten: [...filesWritten],
    skippedReadonlyFiles: [...skippedReadonlyFiles],
    rawOutput: redactSecrets(finalText),
    turnsUsed,
    usage,
  };
}
