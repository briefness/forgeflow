import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildSafeSubprocessEnv, redactSecrets } from '../security.js';
import type { AgentUsageMetrics } from './types.js';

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

const READONLY_KITS = new Set([
  'public/motion-kit.js', 'public/motion-kit.css', 'public/ui-kit.js',
  'public/ui-kit.css', 'public/webgl-stage.js', 'public/globe-3d.js',
]);
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);
const ALLOWED_CMD_RE = /^(npm|pnpm|node|npx|tsc|vitest|eslint|biome)\b/;
const SHELL_META_RE = /[;&|`$<>\\]|\$\(|\r|\n/;

const CODING_TOOL_DEFS = [
  { name: 'list_files', description: 'List files in workspace (optional dir).', parameters: { type: 'object', properties: { dir: { type: 'string' } } } },
  { name: 'read_file', description: 'Read UTF-8 file (optional start_line/end_line 1-based).', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] } },
  { name: 'search_code', description: 'Search text substring across workspace files.', parameters: { type: 'object', properties: { query: { type: 'string' }, dir: { type: 'string' } }, required: ['query'] } },
  { name: 'edit_file', description: 'Replace exact target string with replacement in a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, target: { type: 'string' }, replacement: { type: 'string' } }, required: ['path', 'target', 'replacement'] } },
  { name: 'write_file', description: 'Create or overwrite a workspace file.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'run_check', description: 'Run read-only test/lint command (node/npm/pnpm/tsc/vitest).', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
] as const;

const normRel = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');

function resolveInWorkspace(workspacePath: string, rawRel: string): { rel: string; abs: string } {
  const root = path.resolve(workspacePath);
  const abs = path.resolve(root, rawRel || '.');
  if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Path traversal rejected: ${rawRel}`);
  }
  return { rel: path.relative(root, abs).replace(/\\/g, '/') || '.', abs };
}

function walkFiles(root: string, dir = ''): string[] {
  const { abs } = resolveInWorkspace(root, dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(ent.name)) continue;
    const rel = dir && dir !== '.' ? `${normRel(dir)}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...walkFiles(root, rel));
    else if (ent.isFile()) out.push(rel);
  }
  return out;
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
    const lower = normRel(rel).toLowerCase();
    for (const lf of ctx.lockedFiles) if (normRel(lf).toLowerCase() === lower) return true;
    return false;
  };
  const isReadonlyKit = (rel: string): boolean => READONLY_KITS.has(normRel(rel).toLowerCase());

  try {
    switch (toolName) {
      case 'list_files': {
        const files = walkFiles(workspacePath, typeof args.dir === 'string' ? args.dir : '.').slice(0, 250);
        return files.join('\n') || '(empty)';
      }
      case 'read_file': {
        const { rel, abs } = resolveInWorkspace(workspacePath, String(args.path ?? ''));
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return `ERROR: file not found: ${rel}`;
        const lines = fs.readFileSync(abs, 'utf8').split('\n');
        const start = Math.max(1, Number(args.start_line ?? 1));
        const end = Math.min(lines.length, Number(args.end_line ?? start + 299));
        return lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join('\n').slice(0, 24_000);
      }
      case 'search_code': {
        const q = String(args.query ?? '').trim();
        if (!q) return 'ERROR: missing query';
        const hits: string[] = [];
        for (const rel of walkFiles(workspacePath, typeof args.dir === 'string' ? args.dir : '.')) {
          if (hits.length >= 60) break;
          let text: string;
          try { text = fs.readFileSync(path.join(workspacePath, rel), 'utf8'); } catch { continue; }
          if (!text.includes(q)) continue;
          text.split('\n').forEach((line, idx) => {
            if (hits.length < 60 && line.includes(q)) hits.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 140)}`);
          });
        }
        return hits.join('\n') || 'No matches';
      }
      case 'edit_file': {
        const { rel, abs } = resolveInWorkspace(workspacePath, String(args.path ?? ''));
        if (isLocked(rel)) return `BLOCKED: ${rel} is locked by test-lock`;
        if (isReadonlyKit(rel)) { ctx.skippedReadonlyFiles.add(rel); return `BLOCKED: ${rel} is a read-only platform kit`; }
        if (!fs.existsSync(abs)) return `ERROR: file not found: ${rel}`;
        const prev = fs.readFileSync(abs, 'utf8');
        const target = String(args.target ?? args.search ?? '');
        const replacement = String(args.replacement ?? args.replace ?? '');
        if (!target || !prev.includes(target)) return `ERROR: target snippet not found in ${rel}`;
        fs.writeFileSync(abs, prev.replace(target, replacement), 'utf8');
        ctx.filesWritten.add(rel);
        return `OK: edited ${rel}`;
      }
      case 'write_file': {
        const { rel, abs } = resolveInWorkspace(workspacePath, String(args.path ?? ''));
        if (isLocked(rel)) return `BLOCKED: ${rel} is locked by test-lock`;
        if (isReadonlyKit(rel)) { ctx.skippedReadonlyFiles.add(rel); return `BLOCKED: ${rel} is a read-only platform kit`; }
        const content = String(args.content ?? '');
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
        ctx.filesWritten.add(rel);
        return `OK: wrote ${rel} (${content.length} chars)`;
      }
      case 'run_check': {
        const cmd = String(args.command ?? '').trim();
        if (!cmd || !ALLOWED_CMD_RE.test(cmd) || SHELL_META_RE.test(cmd)) return `BLOCKED: disallowed command: ${cmd}`;
        const [bin, ...argv] = cmd.split(/\s+/);
        try {
          const out = execFileSync(bin!, argv, {
            cwd: workspacePath,
            env: buildSafeSubprocessEnv(),
            timeout: 45_000,
            maxBuffer: 4 * 1024 * 1024,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          return `OK (exit 0):\n${redactSecrets(out).slice(-6000)}`;
        } catch (err: unknown) {
          const e = err as { stdout?: string; stderr?: string; message?: string };
          return `EXIT NON-ZERO:\n${redactSecrets(`${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`).slice(-6000)}`;
        }
      }
      default:
        return `ERROR: unknown tool ${toolName}`;
    }
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function runToolUseCodingLoop(input: ToolAgentLoopInput): Promise<ToolAgentLoopResult> {
  const maxTurns = Math.max(2, Math.min(18, input.maxTurns ?? (Number(process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS ?? 10) || 10)));
  const filesWritten = new Set<string>();
  const skippedReadonlyFiles = new Set<string>();
  const usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  let lastText = '';

  const isAnthropic = input.protocol === 'anthropic';
  const endpoint = isAnthropic
    ? `${input.baseUrl.replace(/\/+$/, '')}/messages`
    : `${input.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = isAnthropic
    ? { 'content-type': 'application/json', 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' }
    : { 'content-type': 'application/json', ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}) };

  const messages: Array<Record<string, unknown>> = isAnthropic
    ? [{ role: 'user', content: input.userPrompt }]
    : [{ role: 'system', content: input.systemPrompt }, { role: 'user', content: input.userPrompt }];

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (input.signal?.aborted) throw new Error('RUN_CANCELLED');
    const body = isAnthropic
      ? {
          model: input.model,
          max_tokens: 8192,
          system: input.systemPrompt,
          tools: CODING_TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          messages,
        }
      : {
          model: input.model,
          temperature: 0.2,
          max_tokens: 8192,
          ...(input.reasoningEffort && input.protocol !== 'ollama' ? { reasoning_effort: input.reasoningEffort } : {}),
          tools: CODING_TOOL_DEFS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
          messages,
        };

    let res: Response;
    try {
      res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: input.signal });
    } catch {
      return { completed: false, fallbackToSingleShot: true, summary: '', filesWritten: [...filesWritten], skippedReadonlyFiles: [...skippedReadonlyFiles], rawOutput: lastText, turnsUsed: turn - 1, usage };
    }
    if (!res.ok) {
      if (turn === 1 && (res.status === 400 || res.status === 404 || res.status === 422)) {
        return { completed: false, fallbackToSingleShot: true, summary: '', filesWritten: [], skippedReadonlyFiles: [], rawOutput: '', turnsUsed: 0, usage };
      }
      throw new Error(`Tool-Use API ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }

    const json = (await res.json()) as Record<string, unknown>;
    const u = json.usage as { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number } | undefined;
    if (u) {
      const iT = u.input_tokens ?? u.prompt_tokens ?? 0;
      const oT = u.output_tokens ?? u.completion_tokens ?? 0;
      usage.inputTokens += iT;
      usage.outputTokens += oT;
      usage.estimatedCostUsd = Number(((usage.inputTokens * 3 + usage.outputTokens * 15) / 1_000_000).toFixed(5));
    }

    const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    if (isAnthropic) {
      const blocks = (json.content as Array<Record<string, unknown>> | undefined) ?? [];
      messages.push({ role: 'assistant', content: blocks });
      for (const b of blocks) {
        if (b.type === 'text' && typeof b.text === 'string') lastText = b.text;
        if (b.type === 'tool_use') calls.push({ id: String(b.id), name: String(b.name), args: (b.input as Record<string, unknown>) ?? {} });
      }
    } else {
      const msg = ((json.choices as Array<{ message?: Record<string, unknown> }> | undefined)?.[0]?.message) ?? {};
      messages.push(msg);
      if (typeof msg.content === 'string' && msg.content.trim()) lastText = msg.content;
      for (const tc of (msg.tool_calls as Array<{ id: string; function?: { name: string; arguments: string } }> | undefined) ?? []) {
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(tc.function?.arguments ?? '{}') as Record<string, unknown>; } catch { parsed = {}; }
        calls.push({ id: tc.id, name: tc.function?.name ?? '', args: parsed });
      }
    }

    if (calls.length === 0) {
      const completed = filesWritten.size > 0;
      return {
        completed,
        fallbackToSingleShot: !completed,
        summary: lastText.slice(0, 240) || `Tool-Use loop completed (${filesWritten.size} files)`,
        rootCause: lastText.match(/ROOT_CAUSE:\s*(.+)/i)?.[1]?.trim(),
        filesWritten: [...filesWritten],
        skippedReadonlyFiles: [...skippedReadonlyFiles],
        rawOutput: lastText,
        turnsUsed: turn,
        usage,
      };
    }

    const anthropicResults: Array<Record<string, unknown>> = [];
    for (const c of calls) {
      const out = await executeWorkspaceTool(input.workspacePath, c.name, c.args, {
        lockedFiles: input.lockedFiles,
        filesWritten,
        skippedReadonlyFiles,
        onLog: input.onLog,
      });
      input.onLog?.(`[tool:${turn}] ${c.name}(${String(c.args.path ?? c.args.command ?? c.args.query ?? '')}) -> ${out.slice(0, 80)}\n`, 'stdout');
      if (isAnthropic) anthropicResults.push({ type: 'tool_result', tool_use_id: c.id, content: out, is_error: out.startsWith('ERROR:') || out.startsWith('BLOCKED:') });
      else messages.push({ role: 'tool', tool_call_id: c.id, content: out });
    }
    if (isAnthropic) messages.push({ role: 'user', content: anthropicResults });
  }

  return {
    completed: filesWritten.size > 0,
    fallbackToSingleShot: filesWritten.size === 0,
    summary: lastText.slice(0, 240) || `Tool-Use loop reached ${maxTurns} turns`,
    filesWritten: [...filesWritten],
    skippedReadonlyFiles: [...skippedReadonlyFiles],
    rawOutput: lastText,
    turnsUsed: maxTurns,
    usage,
  };
}
