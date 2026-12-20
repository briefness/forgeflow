import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { extractSalientErrorExcerpt } from '../anti-loop.js';
import { buildSafeSubprocessEnv, redactSecrets } from '../security.js';
import {
  buildAnthropicMessagesUrl, fetchWithRetry, isAnthropicProtocolUrl, normalizeOpenAiCompatibleBaseUrl,
} from './llm-transport.js';
import { validateFileWriteIntegrity } from './output-parser.js';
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
  checkMissingDeliverables?: () => string[];
  maxTurns?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  label?: string;
}

export interface ToolAgentLoopResult {
  completed: boolean;
  fallbackToSingleShot?: boolean;
  missingDeliverables?: string[];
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
  {
    name: 'run_check',
    description: 'Run workspace verification check: kind="typecheck" (npm run typecheck), kind="test" (npm run test), or syntax check on a single JS/MJS file via path.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['typecheck', 'test', 'syntax'], description: 'Check kind (default: typecheck)' },
        path: { type: 'string', description: 'Optional relative JS/MJS file path when kind="syntax"' },
      },
    },
  },
] as const;

const TOOL_LOOP_SYSTEM_PROMPT = [
  'You are an autonomous software engineering agent inside ForgeFlow running in MULTI-TURN TOOL-USE CODING MODE.',
  'You have direct workspace tools (`list_files`, `read_file`, `search_code`, `edit_file`, `write_file`, `run_check`).',
  '1. Inspect files with `read_file` / `list_files` before editing; prefer surgical `edit_file` over full rewrites.',
  '2. NEVER modify locked acceptance test files or read-only built-in kit files.',
  '3. Use `run_check({ kind: "typecheck" })`, `run_check({ kind: "test" })`, or `run_check({ kind: "syntax", path: "tests/acceptance.test.mjs" })` to verify your work.',
  '4. When done, reply with concise plain text starting with `SUMMARY:` (and `ROOT_CAUSE:` if repairing a failure).',
].join('\n');

const normRel = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');

function computeLineDelta(prev: string, next: string): { added: number; removed: number } {
  const counts = new Map<string, number>();
  for (const line of prev.split(/\r?\n/)) counts.set(line, (counts.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of next.split(/\r?\n/)) {
    const c = counts.get(line) ?? 0;
    if (c > 0) counts.set(line, c - 1);
    else added++;
  }
  let removed = 0;
  for (const c of counts.values()) removed += c;
  return { added, removed };
}

/** Preserves both start and tail on complete line boundaries so top errors aren't cut mid-line. */
export function clipCommandOutputPreservingHeadAndTail(raw: string, maxChars = 6000): string {
  const text = redactSecrets(raw).trim();
  if (text.length <= maxChars) return text;
  const headBudget = Math.floor(maxChars * 0.36);
  const tailBudget = Math.floor(maxChars * 0.6);
  const headSlice = text.slice(0, headBudget);
  const headEnd = headSlice.lastIndexOf('\n');
  const head = headEnd > headBudget * 0.5 ? headSlice.slice(0, headEnd) : headSlice;
  const tailRaw = text.slice(-tailBudget);
  const tailStart = tailRaw.indexOf('\n');
  const tail = tailStart >= 0 && tailStart < tailBudget * 0.3 ? tailRaw.slice(tailStart + 1) : tailRaw;
  return `${head}\n... [middle output omitted] ...\n${tail}`;
}

function hasPackageTypecheckScript(workspacePath: string): boolean {
  const pkgAbs = path.join(workspacePath, 'package.json');
  if (!fs.existsSync(pkgAbs)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as { scripts?: Record<string, unknown> };
    return typeof pkg.scripts?.typecheck === 'string' && pkg.scripts.typecheck.trim().length > 0;
  } catch {
    return false;
  }
}

const CHECK_NOISE_RE = /^(?:EXIT NON-ZERO:?$|Command failed:|>\s+|TAP version\b|1\.\.\d+$|✔\s+|✓\s+|ok\s+\d+\b|ℹ\s+|#\s*(?:Subtest|tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|---$|\.\.\.$|✖\s*failing tests:?$|\(node:\d+\)\s*ExperimentalWarning:|\(Use `node --trace-warnings|at\s+|\(?file:\/\/.*:\d+:\d+\)?$|test at\s+|(?:duration_ms|type|failureType|location|stack|error|code|operator):\s*|[{}[\]();,:'"`+-]+$|\.\.\.\s+\d+\s+more characters)/i;

/** Extracts a concise, user-meaningful failure reason from run_check output (never npm banners or internal stack tails). */
export function extractToolCheckFailureReason(rawOut: string, maxChars = 160): string {
  const rawLines = rawOut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const cleaned = rawLines.filter((l) => !CHECK_NOISE_RE.test(l) && !/\bnode:internal\//.test(l));
  let failedTest = '';
  let errorLine = '';
  let errorIdx = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const l = cleaned[i]!;
    if (!failedTest) {
      const tm = l.match(/^(?:✖|✕|×|not ok\s+\d+\s*-|FAIL\b)\s*(.+)/);
      if (tm?.[1] && !/^failing tests:?$/i.test(tm[1].trim())) failedTest = tm[1].trim();
    }
    if (!errorLine && /(?:AssertionError|SyntaxError|TypeError|ReferenceError|RangeError|error TS\d+|\bERR_[A-Z0-9_]+\b|BLOCKED:|^\S*Error\b)/i.test(l)) {
      errorLine = l;
      errorIdx = i;
    }
  }
  const clip = (s: string) => (s.length > maxChars ? `${s.slice(0, maxChars - 1)}…` : s);
  if (failedTest && errorLine && !errorLine.includes(failedTest)) {
    return clip(`${failedTest} — ${errorLine}`);
  }
  if (errorLine) {
    const prev = errorIdx > 0 ? cleaned[errorIdx - 1]! : '';
    const loc = prev.match(/([A-Za-z0-9_./-]+\.(?:tsx?|jsx?|m?js):\d+(?::\d+)?)/)?.[1];
    return clip(loc && !errorLine.includes(loc) ? `${loc}: ${errorLine}` : errorLine);
  }
  if (failedTest) return clip(failedTest);
  if (cleaned.length > 0) return clip(extractSalientErrorExcerpt(cleaned.join('\n'), maxChars));
  return '';
}

function formatToolActionLog(name: string, args: Record<string, unknown>, out: string): string {
  const fp = String(args.path ?? '');
  if (name === 'read_file') return `📖 读取文件：${fp}\n`;
  if (name === 'search_code') {
    const hits = out === 'No matches' ? 0 : out.split('\n').filter(Boolean).length;
    return `🔍 搜索代码："${String(args.query ?? '').slice(0, 48)}"（命中 ${hits} 处）\n`;
  }
  if (name === 'list_files') {
    const count = out === '(empty)' ? 0 : out.split('\n').filter(Boolean).length;
    return `📂 浏览目录：${String(args.dir ?? '.') || '.'}（${count} 个文件）\n`;
  }
  if (name === 'edit_file') {
    if (out.startsWith('OK:')) return `✎ 已修改文件：${out.slice(3).trim()}\n`;
    return `⚠ 修改文件未生效 (${fp})：${out.slice(0, 120)}\n`;
  }
  if (name === 'write_file') {
    if (out.startsWith('OK: created ')) return `✓ 已新建文件：${out.slice(12).trim()}\n`;
    if (out.startsWith('OK: updated ')) return `✎ 已修改文件：${out.slice(12).trim()}\n`;
    return `⚠ 写入文件未生效 (${fp})：${out.slice(0, 120)}\n`;
  }
  if (name === 'run_check') {
    const isTsLikeSyntax = args.kind === 'syntax' && /\.(?:tsx?|jsx)$/i.test(fp);
    const label = args.kind === 'syntax' && fp
      ? (isTsLikeSyntax ? 'npm run typecheck' : `node --check ${fp}`)
      : args.kind === 'test' || args.kind === 'typecheck'
        ? `npm run ${String(args.kind)}`
        : String(args.command ?? 'npm run typecheck').trim();
    const ok = out.startsWith('OK (exit 0)');
    const reason = !ok ? extractToolCheckFailureReason(out, 160) : '';
    return ok ? `$ ${label}\n✓ 命令校验通过\n` : `$ ${label}\n⚠ 命令校验未通过${reason ? `：${reason}` : ''}\n`;
  }
  return `ⓘ 工具 ${name}：${out.slice(0, 100)}\n`;
}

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
    if (rel === '.pipeline/logs' || rel === '.pipeline/run-log.jsonl' || rel === '.pipeline/s4-progress.json') continue;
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
        const next = prev.replace(target, replacement);
        fs.writeFileSync(abs, next, 'utf8');
        ctx.filesWritten.add(rel);
        const d = computeLineDelta(prev, next);
        return `OK: ${rel}（+${d.added} / -${d.removed} 行）`;
      }
      case 'write_file': {
        const { rel, abs } = resolveInWorkspace(workspacePath, String(args.path ?? ''));
        if (isLocked(rel)) return `BLOCKED: ${rel} is locked by test-lock`;
        if (isReadonlyKit(rel)) { ctx.skippedReadonlyFiles.add(rel); return `BLOCKED: ${rel} is a read-only platform kit`; }
        const content = String(args.content ?? '');
        const integrityErr = validateFileWriteIntegrity(workspacePath, rel, content);
        if (integrityErr) return `ERROR: ${integrityErr}`;
        const existed = fs.existsSync(abs);
        const prev = existed ? fs.readFileSync(abs, 'utf8') : null;
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
        ctx.filesWritten.add(rel);
        const lines = content.split(/\r?\n/).length;
        if (prev !== null) {
          const d = computeLineDelta(prev, content);
          return `OK: updated ${rel}（+${d.added} / -${d.removed} 行 · 共 ${lines} 行）`;
        }
        return `OK: created ${rel}（${lines} 行）`;
      }
      case 'run_check': {
        let bin = 'npm';
        let argv: string[] = ['run', 'typecheck'];
        if (args.kind === 'syntax' && typeof args.path === 'string' && args.path.trim()) {
          const { rel } = resolveInWorkspace(workspacePath, args.path.trim());
          if (/\.(?:tsx?|jsx)$/i.test(rel) && hasPackageTypecheckScript(workspacePath)) {
            bin = 'npm';
            argv = ['run', 'typecheck'];
          } else {
            bin = 'node';
            argv = ['--check', rel];
          }
        } else if (args.kind === 'test' || args.kind === 'typecheck') {
          bin = 'npm';
          argv = ['run', args.kind];
        } else if (typeof args.command === 'string' && args.command.trim()) {
          const cmd = args.command.trim();
          if (!ALLOWED_CMD_RE.test(cmd) || SHELL_META_RE.test(cmd)) {
            return `BLOCKED: 不支持含 shell 元字符的复合命令，请改用 run_check({ kind: "typecheck" | "test" | "syntax", path })`;
          }
          const parts = cmd.split(/\s+/);
          bin = parts[0]!;
          argv = parts.slice(1);
        }
        try {
          const out = execFileSync(bin, argv, {
            cwd: workspacePath,
            env: buildSafeSubprocessEnv(),
            timeout: 45_000,
            maxBuffer: 4 * 1024 * 1024,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          return `OK (exit 0):\n${clipCommandOutputPreservingHeadAndTail(out, 6000)}`;
        } catch (err: unknown) {
          const e = err as { stdout?: string; stderr?: string; message?: string };
          const combined = [e.stdout, e.stderr].filter((s) => typeof s === 'string' && s.trim().length > 0).join('\n').trim() || (e.message ?? '');
          return `EXIT NON-ZERO:\n${clipCommandOutputPreservingHeadAndTail(combined, 6000)}`;
        }
      }
      case '__truncated_args__': {
        return `ERROR: Tool arguments JSON for "${String(args.tool ?? 'unknown')}" was truncated or invalid (single-turn output too large). Write smaller modular files or split across multiple tool calls.`;
      }
      default:
        return `ERROR: unknown tool ${toolName}`;
    }
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function runToolUseCodingLoop(input: ToolAgentLoopInput): Promise<ToolAgentLoopResult> {
  const maxTurns = Math.max(2, Math.min(22, input.maxTurns ?? (Number(process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS ?? 14) || 14)));
  const filesWritten = new Set<string>();
  const skippedReadonlyFiles = new Set<string>();
  const usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  let lastText = '';
  let turnMaxTokens = 16384;
  let downgradedMaxTokens = false;

  const isAnthropic = input.protocol === 'anthropic' || (input.protocol === 'openai' && isAnthropicProtocolUrl(input.baseUrl));
  const endpoint = isAnthropic
    ? buildAnthropicMessagesUrl(input.baseUrl)
    : `${normalizeOpenAiCompatibleBaseUrl(input.baseUrl)}/chat/completions`;
  const headers: Record<string, string> = isAnthropic
    ? { 'content-type': 'application/json', 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' }
    : { 'content-type': 'application/json', ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}) };

  const effectiveSystem = input.systemPrompt.trim() ? `${TOOL_LOOP_SYSTEM_PROMPT}\n\n${input.systemPrompt}` : TOOL_LOOP_SYSTEM_PROMPT;
  const messages: Array<Record<string, unknown>> = isAnthropic
    ? [{ role: 'user', content: input.userPrompt }]
    : [{ role: 'system', content: effectiveSystem }, { role: 'user', content: input.userPrompt }];

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (input.signal?.aborted) throw new Error('RUN_CANCELLED');
    const buildBody = () => isAnthropic
      ? {
          model: input.model,
          max_tokens: turnMaxTokens,
          system: effectiveSystem,
          tools: CODING_TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          messages,
        }
      : {
          model: input.model,
          temperature: 0.2,
          max_tokens: turnMaxTokens,
          ...(input.reasoningEffort && input.protocol !== 'ollama' ? { reasoning_effort: input.reasoningEffort } : {}),
          tools: CODING_TOOL_DEFS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
          messages,
        };

    let res: Response;
    try {
      res = await fetchWithRetry(endpoint, { method: 'POST', headers, body: JSON.stringify(buildBody()) }, { signal: input.signal, onLog: input.onLog, maxRetries: 2, label: input.label ?? 'tool-loop' });
    } catch {
      const missing = input.checkMissingDeliverables?.() ?? [];
      return { completed: false, fallbackToSingleShot: true, ...(missing.length ? { missingDeliverables: missing } : {}), summary: '', filesWritten: [...filesWritten], skippedReadonlyFiles: [...skippedReadonlyFiles], rawOutput: lastText, turnsUsed: turn - 1, usage };
    }
    if (!res.ok) {
      const errBody = await res.text();
      if (res.status === 400 && !downgradedMaxTokens && /max[_\s-]?tokens|max_completion_tokens/i.test(errBody) && turnMaxTokens > 8192) {
        downgradedMaxTokens = true;
        turnMaxTokens = 8192;
        input.onLog?.('ⓘ 端点限制单轮 max_tokens，已自动降级为 8192 重试本轮...\n', 'stdout');
        turn -= 1;
        continue;
      }
      if (turn === 1 && (res.status === 400 || res.status === 404 || res.status === 422)) {
        return { completed: false, fallbackToSingleShot: true, summary: '', filesWritten: [], skippedReadonlyFiles: [], rawOutput: '', turnsUsed: 0, usage };
      }
      throw new Error(`Tool-Use API ${res.status}: ${errBody.slice(0, 300)}`);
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
      for (const tc of (msg.tool_calls as Array<{ id: string; function?: { name?: string; arguments?: string } }> | undefined) ?? []) {
        const rawArgs = tc.function?.arguments ?? '';
        let parsed: Record<string, unknown> = {};
        if (rawArgs.trim()) {
          try {
            parsed = JSON.parse(rawArgs) as Record<string, unknown>;
          } catch {
            calls.push({ id: tc.id, name: '__truncated_args__', args: { tool: tc.function?.name ?? 'unknown' } });
            continue;
          }
        }
        calls.push({ id: tc.id, name: tc.function?.name ?? '', args: parsed });
      }
    }

    if (calls.length === 0) {
      const missing = input.checkMissingDeliverables?.() ?? [];
      if (missing.length > 0 && turn < maxTurns) {
        input.onLog?.(`⚠ 阶段契约自检：尚缺必要产物 (${missing.join(', ')})，继续引导 Agent 补齐...\n`, 'stdout');
        messages.push({
          role: 'user',
          content: `[SYSTEM CONTRACT CHECK]: You cannot finish yet — required deliverable file(s) are still missing on disk: ${missing.join(', ')}. Use write_file right now to create every missing file completely.`,
        });
        continue;
      }
      const dumpedStructuredText = filesWritten.size === 0 && /<<<\s*FILE\b|<<<<<<< SEARCH/.test(lastText);
      const hasContract = Boolean(input.checkMissingDeliverables);
      const completed = !dumpedStructuredText && (hasContract
        ? missing.length === 0 && (filesWritten.size > 0 || turn > 1)
        : filesWritten.size > 0);
      return {
        completed,
        fallbackToSingleShot: !completed,
        ...(missing.length ? { missingDeliverables: missing } : {}),
        summary: lastText.slice(0, 240) || `Tool-Use loop completed (${filesWritten.size} files)`,
        rootCause: lastText.match(/ROOT_CAUSE:\s*(.+)/i)?.[1]?.trim(),
        filesWritten: [...filesWritten],
        skippedReadonlyFiles: [...skippedReadonlyFiles],
        rawOutput: lastText,
        turnsUsed: turn,
        usage,
      };
    }

    if (calls.length > 0 && lastText.trim()) {
      const thought = lastText.replace(/\s+/g, ' ').trim();
      if (thought.length >= 12) input.onLog?.(`💭 思考：${redactSecrets(thought.slice(0, 260))}\n`, 'stdout');
    }

    const remainingTurns = maxTurns - turn;
    const budgetNotice = remainingTurns >= 1 && remainingTurns <= 2
      ? (() => {
          const stillMissing = input.checkMissingDeliverables?.() ?? [];
          return `\n\n[SYSTEM TURN BUDGET NOTICE]: Only ${remainingTurns} tool turn(s) remain. Stop reading/searching and immediately write all remaining deliverables${stillMissing.length ? ` (missing: ${stillMissing.join(', ')})` : ''}.`;
        })()
      : '';

    const anthropicResults: Array<Record<string, unknown>> = [];
    for (let ci = 0; ci < calls.length; ci++) {
      const c = calls[ci]!;
      const out = await executeWorkspaceTool(input.workspacePath, c.name, c.args, {
        lockedFiles: input.lockedFiles,
        filesWritten,
        skippedReadonlyFiles,
        onLog: input.onLog,
      });
      input.onLog?.(formatToolActionLog(c.name, c.args, out), 'stdout');
      const isLastCall = ci === calls.length - 1;
      const contentWithNotice = isLastCall && budgetNotice ? `${out}${budgetNotice}` : out;
      if (isAnthropic) anthropicResults.push({ type: 'tool_result', tool_use_id: c.id, content: contentWithNotice, is_error: out.startsWith('ERROR:') || out.startsWith('BLOCKED:') });
      else messages.push({ role: 'tool', tool_call_id: c.id, content: contentWithNotice });
    }
    if (isAnthropic) messages.push({ role: 'user', content: anthropicResults });
  }

  const finalMissing = input.checkMissingDeliverables?.() ?? [];
  const completed = filesWritten.size > 0 && finalMissing.length === 0;
  return {
    completed,
    fallbackToSingleShot: !completed,
    ...(finalMissing.length ? { missingDeliverables: finalMissing } : {}),
    summary: lastText.slice(0, 240) || `Tool-Use loop reached ${maxTurns} turns`,
    filesWritten: [...filesWritten],
    skippedReadonlyFiles: [...skippedReadonlyFiles],
    rawOutput: lastText,
    turnsUsed: maxTurns,
    usage,
  };
}
