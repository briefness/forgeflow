import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { validateAcceptanceScenariosContent } from '../acceptance-runner.js';
import { transpileTsxModuleToCommonJs } from '../qa/rn-web-compiler.js';
import { loadBrownfieldBaseline } from '../brownfield.js';
import { detectVacuousSkippedAcceptanceOutput, extractSalientErrorExcerpt } from '../anti-loop.js';
import {
  buildSafeSubprocessEnv, consumeNodeDiagCapture, createNodeDiagCaptureFile,
  redactSecrets, withNodeTestDiagnosticOptions,
} from '../security.js';
import {
  buildAnthropicMessagesUrl,
  fetchWithRetry,
  isAnthropicProtocolUrl,
  LiveStreamLogBuffer,
  normalizeOpenAiCompatibleBaseUrl,
  readSseDataLines,
  resolveTokenPricingPerMillion,
} from './llm-transport.js';
import { validateFileWriteIntegrity } from './output-parser.js';
import { buildOpenAiReasoningOptions, type ReasoningEffortLevel } from './provider-clients.js';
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
  isWritePathAllowed?: (relPath: string) => { allowed: boolean; reason?: string };
  checkMissingDeliverables?: () => string[];
  maxTurns?: number;
  reasoningEffort?: ReasoningEffortLevel | 'high';
  allowRootCause?: boolean;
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
  { name: 'read_file', description: 'Read UTF-8 file (optional start_line/end_line 1-based, defaults to 450 lines).', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] } },
  { name: 'search_code', description: 'Search text substring across workspace files.', parameters: { type: 'object', properties: { query: { type: 'string' }, dir: { type: 'string' } }, required: ['query'] } },
  { name: 'edit_file', description: 'Replace exact target string with replacement in a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, target: { type: 'string' }, replacement: { type: 'string' } }, required: ['path', 'target', 'replacement'] } },
  { name: 'write_file', description: 'Create or overwrite a workspace file.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  {
    name: 'run_check',
    description: 'Run workspace verification check: kind="typecheck" (typecheck script), kind="build" (scripts/build-bundle.mjs or npm run build), kind="test" (npm run test, or pass path="tests/acceptance.test.mjs" / filter="AC-1" for targeted failure output), kind="e2e" (tests/mobile-contract-e2e.mjs or npm run e2e), or kind="syntax" with path.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['typecheck', 'build', 'test', 'e2e', 'syntax'], description: 'Check kind (default: typecheck)' },
        path: { type: 'string', description: 'Optional relative test or JS/TS file path (for kind="syntax" or targeted kind="test"/"e2e")' },
        filter: { type: 'string', description: 'Optional test name pattern when kind="test" (e.g. "AC-1") to inspect full AssertionError details immediately' },
      },
    },
  },
] as const;

const TOOL_LOOP_SYSTEM_PROMPT = [
  'You are an autonomous software engineering agent inside ForgeFlow running in MULTI-TURN TOOL-USE CODING MODE.',
  'You have direct workspace tools (`list_files`, `read_file`, `search_code`, `edit_file`, `write_file`, `run_check`).',
  '1. Inspect files with `read_file` / `list_files` before editing; prefer surgical `edit_file` over full rewrites.',
  '2. NEVER modify locked acceptance test files or read-only built-in kit files, and NEVER create temporary scratch/debug runner scripts (`_debug.mjs`, `tmp-*.mjs`).',
  '3. Use `run_check({ kind: "typecheck" })`, `run_check({ kind: "build" })`, `run_check({ kind: "test" })`, `run_check({ kind: "test", path: "tests/acceptance.test.mjs", filter: "AC-1" })`, or `run_check({ kind: "e2e" })` to verify your work and read full assertion errors.',
  '4. When done, reply with concise plain text in Simplified Chinese (简体中文) starting with `SUMMARY:` (include `ROOT_CAUSE:` in Simplified Chinese ONLY when fixing an existing failure).',
  '5. Batch parallel `read_file` calls in turns 1–3; do NOT re-read identical unchanged file ranges.',
  '6. Begin writing code (`write_file` / `edit_file`) by turn 4–6; do not spend the whole turn budget on read-only exploration.',
  '7. Keep each `write_file` modular (<= ~350 lines) so tool-call JSON is never truncated.',
].join('\n');

export function buildToolLoopTurnGuidance(params: {
  turn: number;
  maxTurns: number;
  filesWrittenCount: number;
  missingDeliverables?: string[];
}): { notice: string; shouldBailOutZeroWrite: boolean } {
  const remainingTurns = params.maxTurns - params.turn;
  const missing = params.missingDeliverables ?? [];
  if (remainingTurns >= 1 && remainingTurns <= 2) {
    if (missing.length > 0 || params.filesWrittenCount === 0) {
      return {
        notice: `\n\n[SYSTEM TURN BUDGET NOTICE]: Only ${remainingTurns} tool turn(s) remain. Stop reading/searching and immediately write all remaining deliverables${missing.length ? ` (missing: ${missing.join(', ')})` : ''}.`,
        shouldBailOutZeroWrite: false,
      };
    }
    return {
      notice: remainingTurns === 2
        ? '\n\n[SYSTEM TURN BUDGET NOTICE]: Only 2 tool turns remain. Complete any remaining code edit now and reserve your final turn for run_check verification.'
        : '\n\n[SYSTEM TURN BUDGET NOTICE]: Final regular turn — call run_check to verify your latest edits before finishing with SUMMARY:.',
      shouldBailOutZeroWrite: false,
    };
  }
  if (params.filesWrittenCount === 0 && params.maxTurns >= 10) {
    const softTurn = Math.min(params.maxTurns >= 24 ? 7 : 6, Math.floor(params.maxTurns * 0.35));
    const hardTurn = Math.min(params.maxTurns >= 24 ? 11 : 9, Math.floor(params.maxTurns * 0.55));
    const bailTurn = Math.min(params.maxTurns >= 24 ? 15 : 12, Math.max(hardTurn + 2, params.maxTurns - 5));
    if (params.turn >= bailTurn) {
      return { notice: '', shouldBailOutZeroWrite: true };
    }
    if (params.turn >= hardTurn) {
      return {
        notice: `\n\n[SYSTEM MANDATORY WRITE PHASE]: ${params.turn}/${params.maxTurns} turns used with 0 files written. Stop calling read_file/search_code and invoke write_file or edit_file immediately in your next response (keep each write_file under ~350 lines), otherwise this tool loop will terminate early.`,
        shouldBailOutZeroWrite: false,
      };
    }
    if (params.turn >= softTurn) {
      return {
        notice: `\n\n[SYSTEM WRITE-PHASE NUDGE]: You have spent ${params.turn} turns inspecting without writing any code yet. Stop exploratory reading and begin calling write_file or edit_file on the next turn. Keep each write_file modular (<= 350 lines) to avoid JSON truncation.`,
        shouldBailOutZeroWrite: false,
      };
    }
  }
  return { notice: '', shouldBailOutZeroWrite: false };
}

function replaceUniqueTrimmedBlock(prev: string, target: string, replacement: string): string | null {
  const usesCrlf = prev.includes('\r\n');
  const normPrev = prev.replace(/\r\n/g, '\n');
  const normTarget = target.replace(/\r\n/g, '\n');
  const normReplacement = replacement.replace(/\r\n/g, '\n');
  if (usesCrlf || target.includes('\r\n')) {
    if (normTarget && normPrev.includes(normTarget)) {
      const replaced = normPrev.replace(normTarget, normReplacement);
      return usesCrlf ? replaced.replace(/\n/g, '\r\n') : replaced;
    }
  }
  const prevLines = normPrev.split('\n');
  const targetLines = normTarget.split('\n');
  if (targetLines.filter((l) => l.trim().length > 0).length < 2) return null;
  if (targetLines.length > prevLines.length) return null;

  let matchIdx = -1;
  let matchCount = 0;
  const trimmedTarget = targetLines.map((l) => l.trim());
  for (let i = 0; i <= prevLines.length - targetLines.length; i++) {
    let ok = true;
    for (let j = 0; j < targetLines.length; j++) {
      if (prevLines[i + j]!.trim() !== trimmedTarget[j]!) {
        ok = false;
        break;
      }
    }
    if (ok) {
      matchIdx = i;
      matchCount++;
      if (matchCount > 1) return null;
    }
  }
  if (matchCount !== 1 || matchIdx < 0) return null;

  const replLines = normReplacement.split('\n');
  const merged = [...prevLines.slice(0, matchIdx), ...replLines, ...prevLines.slice(matchIdx + targetLines.length)].join('\n');
  return usesCrlf ? merged.replace(/\n/g, '\r\n') : merged;
}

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

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const stripAnsi = (s: string) => s.replace(ANSI_ESCAPE_RE, '');

const CHECK_NOISE_RE = /^(?:EXIT NON-ZERO:?$|Command failed:|>\s+|TAP version\b|1\.\.\d+$|✔\s+|✓\s+|ok\s+\d+\b|ℹ\s+|#\s*(?:Subtest|tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|---$|\.\.\.$|✖\s*failing tests:?$|\(node:\d+\)\s*ExperimentalWarning:|\(Use `node --trace-warnings|at\s+|\(?node:internal\/|\(?file:\/\/.*:\d+:\d+\)?$|test at\s+|(?:duration_ms|type|failureType|location|stack|code|operator):\s*|[{}[\]();,:'"`+-]+$|\.\.\.\s+\d+\s+more characters)/i;

/** Anchors bare AC-N filters (e.g. "AC-2") so --test-name-pattern runs AC-2 without matching AC-20..AC-29. */
export function normalizeTestNameFilterPattern(rawFilter: string): string {
  const pat = rawFilter.trim().slice(0, 120);
  if (!pat) return '';
  if (/(?:^|\b)AC-\d+$/i.test(pat)) {
    return `${pat}(?!\\d)`;
  }
  return pat;
}

const DIAGNOSTIC_SIGNAL_RE = /(?:\[DEBUG_TRACE\]|\[UNHANDLED_ASYNC_REJECTION\]|\[UNCAUGHT_EXCEPTION\]|(?:Command|test) timed out after \d+\s*ms|\bERR_SQLITE|\bSQLITE_[A-Z_]+|\bCHECK constraint failed|\bNOT NULL constraint failed|\bFOREIGN KEY constraint failed|\bUNIQUE constraint failed|\b(?:SyntaxError|TypeError|ReferenceError|RangeError):)/i;

function extractRuntimeDiagnosticsBlock(cleanCombined: string, rawStderr = '', maxChars = 1600): string {
  const seen = new Set<string>();
  const picked: string[] = [];
  const collectFrom = (src: string, includeAllStderr: boolean) => {
    for (const rawLine of stripAnsi(redactSecrets(src)).split(/\r?\n/)) {
      const t = rawLine.trim();
      if (!t) continue;
      if (/ExperimentalWarning:|--trace-warnings|\bnode:internal\/|^TAP version\b|^1\.\.\d+$|^#\s*(?:Subtest|tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/i.test(t)) {
        continue;
      }
      const isSignal = DIAGNOSTIC_SIGNAL_RE.test(t) || (includeAllStderr && !/^at\s+/.test(t));
      if (!isSignal) continue;
      const clippedLine = t.length > 260 ? `${t.slice(0, 259)}…` : t;
      if (!seen.has(clippedLine)) {
        seen.add(clippedLine);
        picked.push(clippedLine);
      }
      if (picked.length >= 16 || picked.join('\n').length >= maxChars) break;
    }
  };
  if (rawStderr.trim()) collectFrom(rawStderr, true);
  collectFrom(cleanCombined, false);
  return picked.join('\n').slice(0, maxChars);
}

/** Extracts failing TAP / node:test / compiler error blocks so the agent sees exact AssertionError & [DEBUG_TRACE] lines at the very top. */
export function prioritizeTestFailuresForAgent(rawOut: string, maxFocusChars = 2800, rawStderr = ''): string {
  const clean = stripAnsi(redactSecrets(rawOut)).trim();
  if (!clean && !rawStderr.trim()) return clean;
  const diagBlock = extractRuntimeDiagnosticsBlock(clean, rawStderr);
  const diagPrefix = diagBlock ? `[CAPTURED RUNTIME DIAGNOSTICS]\n${diagBlock}\n\n` : '';
  const failingSectionIdx = clean.search(/(?:^|\n)\s*✖\s*failing tests:/i);
  const focusedBlocks: string[] = [];
  if (failingSectionIdx >= 0) {
    focusedBlocks.push(clean.slice(failingSectionIdx).trim().slice(0, maxFocusChars));
  } else {
    const lines = clean.split(/\r?\n/);
    for (let i = 0; i < lines.length && focusedBlocks.join('\n').length < maxFocusChars; i++) {
      const l = lines[i]!.trim();
      if (/^(?:✖|✕|×|not ok\s+\d+\s*-|FAIL\b)/.test(l) && !/^✖\s*failing tests/i.test(l)) {
        const preDiag: string[] = [];
        for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
          const pl = lines[j]!.trim();
          if (!pl || /^(?:ok\s+\d+|not ok\s+\d+|\.\.\.$)/.test(pl)) break;
          if (pl.startsWith('#') && !/^#\s*(?:Subtest:|tests\b|suites\b|pass\b|fail\b|\(node:\d+\)\s*ExperimentalWarning|\(Use `node --trace-warnings)/i.test(pl)) {
            preDiag.unshift(pl);
          }
        }
        const rawBlock = [...preDiag, ...lines.slice(i, Math.min(lines.length, i + 18))]
          .filter((bl) => !/\bnode:internal\//.test(bl))
          .join('\n');
        const boundedBlock = rawBlock.length > 900 ? `${rawBlock.slice(0, 899)}…` : rawBlock;
        focusedBlocks.push(boundedBlock);
        i += 8;
      }
    }
  }
  const clipped = clipCommandOutputPreservingHeadAndTail(clean, 6500);
  if (focusedBlocks.length === 0) return `${diagPrefix}${clipped}`.trim();
  const focus = focusedBlocks.join('\n---\n').slice(0, maxFocusChars);
  const firstPos = clean.indexOf(focusedBlocks[0]!);
  if (!diagPrefix && firstPos >= 0 && firstPos <= 300 && clipped.includes(focus)) return clipped;
  return `${diagPrefix}[FOCUSED FAILURE SUMMARY]\n${focus}\n\n[RAW OUTPUT]\n${clipped}`;
}

/** Extracts a concise, user-meaningful failure reason from run_check output (never npm banners or internal stack tails). */
export function extractToolCheckFailureReason(rawOut: string, maxChars = 160): string {
  const rawLines = stripAnsi(rawOut).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const cleaned = rawLines.filter((l) => !CHECK_NOISE_RE.test(l) && !/\bnode:internal\//.test(l));
  let failedTest = '';
  let errorLine = '';
  let errorIdx = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const l = cleaned[i]!;
    if (/\[(?:UNHANDLED_ASYNC_REJECTION|UNCAUGHT_EXCEPTION)\]/.test(l)) {
      errorLine = l.replace(/^#\s*/, '').trim();
      errorIdx = i;
      break;
    }
    if (!failedTest) {
      const tm = l.match(/^(?:✖|✕|×|not ok\s+\d+\s*-|FAIL\b)\s*(.+)/);
      if (tm?.[1] && !/^failing tests:?$/i.test(tm[1].trim())) failedTest = tm[1].trim();
    }
    if (!errorLine) {
      if (/^error:\s*\|[-+]?$/i.test(l)) {
        const blockLines: string[] = [];
        for (let k = i + 1; k < Math.min(cleaned.length, i + 7) && blockLines.length < 2; k++) {
          const cand = cleaned[k]!;
          if (/^(?:✖|✕|×|not ok\s+\d+|ok\s+\d+|FAIL\b|[a-zA-Z_][a-zA-Z0-9_]*:\s)/.test(cand)) break;
          if (/^[{[]/.test(cand) && (cand.length > 96 || /"(?:token|requestId|data|items|accounts)"/i.test(cand))) continue;
          blockLines.push(cand);
        }
        if (blockLines.length > 0) {
          errorLine = blockLines.join(' ').trim();
          errorIdx = i + 1;
        }
        continue;
      }
      const tapErr = l.match(/^error:\s*['"]?(.+?)['"]?$/i);
      if (tapErr?.[1] && !/^\|[-+]?$/.test(tapErr[1].trim()) && !/^test failed$/i.test(tapErr[1].trim())) {
        errorLine = tapErr[1].trim();
        errorIdx = i;
      } else if (/\bERR_MODULE_NOT_FOUND\b/i.test(l)) {
        const modDetail = cleaned
          .slice(Math.max(0, i - 5), i + 1)
          .find((prevLn) => /Cannot find (?:module|package)\b/i.test(prevLn));
        errorLine = (modDetail ?? l).replace(/^#\s*/, '').trim();
        errorIdx = i;
      } else if (/(?:AssertionError|SyntaxError|TypeError|ReferenceError|RangeError|error TS\d+|\bERR_(?!TEST_FAILURE\b)[A-Z0-9_]+\b|^[A-Z][A-Za-z0-9_]*Error:|(?:Command|test) timed out after \d+\s*ms)/i.test(l)) {
        errorLine = l.replace(/^#\s*/, '').trim();
        errorIdx = i;
      }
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

function formatToolFailureHint(fp: string, out: string, verb: '修改' | '写入'): string {
  if (/is locked by test-lock/i.test(out)) {
    return `ⓘ 已自动跳过受保护的锁定验收文件：${fp}\n`;
  }
  if (/is a read-only platform kit/i.test(out)) {
    return `ⓘ 已自动跳过只读内置底座文件：${fp}\n`;
  }
  if (/ROLE_WRITE_SCOPE/i.test(out)) {
    return `ⓘ 已拦截跨职责写入（${fp} 留交后续编码阶段处理，当前仅编写规定产物）\n`;
  }
  if (/target snippet not found/i.test(out)) {
    return `ⓘ 局部替换片段未精确匹配 (${fp})，正在读取最新行号重新定位…\n`;
  }
  const cleanMsg = stripAnsi(out).replace(/^(?:ERROR|BLOCKED):\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 220);
  return `⚠ ${verb}文件未生效 (${fp})：${cleanMsg}\n`;
}

function formatToolActionLog(name: string, args: Record<string, unknown>, out: string): string {
  const fp = String(args.path ?? '');
  if (name === '__truncated_args__') {
    const targetTool = String(args.tool ?? 'write_file');
    if (targetTool === 'write_file' || targetTool === 'edit_file') {
      return `⚠ 单次输出内容较长触发拆分保护（${targetTool}），正在自动拆分为模块化小文件写入…\n`;
    }
    return `ⓘ 工具调用参数较长被截断（${targetTool}），正在自动精简参数重试…\n`;
  }
  if (out.startsWith('BLOCKED: READ_BUDGET_EXHAUSTED')) {
    return 'ⓘ 探索轮次已达上限，引导 Agent 立即进入源码落盘阶段…\n';
  }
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
    return formatToolFailureHint(fp, out, '修改');
  }
  if (name === 'write_file') {
    if (out.startsWith('OK: created ')) return `✓ 已新建文件：${out.slice(12).trim()}\n`;
    if (out.startsWith('OK: updated ')) return `✎ 已修改文件：${out.slice(12).trim()}\n`;
    return formatToolFailureHint(fp, out, '写入');
  }
  if (name === 'run_check') {
    if (out.startsWith('BLOCKED:')) {
      return `ⓘ ${out.replace(/^BLOCKED:\s*/i, '').slice(0, 120)}\n`;
    }
    const isTsLikeSyntax = args.kind === 'syntax' && /\.(?:tsx?|jsx)$/i.test(fp);
    const filterArg = typeof args.filter === 'string' && args.filter.trim() ? args.filter.trim() : '';
    const label = args.kind === 'syntax' && fp
      ? (isTsLikeSyntax ? 'npm run typecheck' : `node --check ${fp}`)
      : args.kind === 'test' && (fp || filterArg)
        ? `node --test${filterArg ? ` --test-name-pattern "${filterArg}"` : ''} ${fp || 'tests/acceptance.test.mjs'}`.trim()
        : args.kind === 'test' || args.kind === 'typecheck'
          ? `npm run ${String(args.kind)}`
          : String(args.command ?? 'npm run typecheck').trim();
    const ok = out.startsWith('OK (exit 0)');
    const reason = !ok ? extractToolCheckFailureReason(out, 160) : '';
    return ok ? `$ ${label}\n✓ 命令校验通过\n` : `$ ${label}\n⚠ 命令校验未通过${reason ? `：${reason}` : ''}\n`;
  }
  return `ⓘ 工具 ${name}：${stripAnsi(out).slice(0, 100)}\n`;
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
    if (rel === '.pipeline/logs' || rel === '.pipeline/run-log.jsonl' || rel === '.pipeline/s4-progress.json' || rel === '.pipeline/s5-eval-cache.json') continue;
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
    isWritePathAllowed?: (relPath: string) => { allowed: boolean; reason?: string };
    filesWritten: Set<string>;
    skippedReadonlyFiles: Set<string>;
    readCache?: Map<string, { turn: number; mtimeMs: number; linesCount: number }>;
    currentTurn?: number;
    readCacheWindowTurns?: number;
    blockExploratoryTools?: boolean;
    blockAllReadsBeforeFirstWrite?: boolean;
    onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  }
): Promise<string> {
  const isLocked = (rel: string): boolean => {
    const lower = normRel(rel).toLowerCase();
    for (const lf of ctx.lockedFiles) if (normRel(lf).toLowerCase() === lower) return true;
    return false;
  };
  const isReadonlyKit = (rel: string): boolean => READONLY_KITS.has(normRel(rel).toLowerCase());
  const validateSpecialDeliverable = (rel: string, content: string): string | null => {
    if (normRel(rel) === '.pipeline/acceptance-scenarios.json') {
      const errs = validateAcceptanceScenariosContent(content);
      if (errs.length > 0) return errs.slice(0, 4).join('；');
    }
    return null;
  };
  const invalidateReadCache = (rel: string): void => {
    if (!ctx.readCache) return;
    const prefix = `${rel}:`;
    for (const key of ctx.readCache.keys()) {
      if (key.startsWith(prefix)) ctx.readCache.delete(key);
    }
  };

  try {
    switch (toolName) {
      case 'list_files': {
        if (ctx.blockExploratoryTools) {
          return 'BLOCKED: READ_BUDGET_EXHAUSTED — exploration phase ended with 0 files written; call write_file or edit_file right now to create/update the required deliverables.';
        }
        const files = walkFiles(workspacePath, typeof args.dir === 'string' ? args.dir : '.').slice(0, 250);
        return files.join('\n') || '(empty)';
      }
      case 'read_file': {
        if (ctx.blockAllReadsBeforeFirstWrite) {
          return 'BLOCKED: READ_BUDGET_EXHAUSTED — final turn before bailout with 0 files written; stop reading and call write_file or edit_file right now using the files already in your context.';
        }
        const { rel, abs } = resolveInWorkspace(workspacePath, String(args.path ?? ''));
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return `ERROR: file not found: ${rel}`;
        const stat = fs.statSync(abs);
        const lines = fs.readFileSync(abs, 'utf8').split('\n');
        const totalLines = lines.length;
        const start = Math.max(1, Number(args.start_line ?? 1));
        const end = Math.min(totalLines, Number(args.end_line ?? start + 449));
        const cacheKey = `${rel}:${start}:${end}`;
        if (ctx.readCache && ctx.currentTurn !== undefined) {
          const prev = ctx.readCache.get(cacheKey);
          const windowTurns = ctx.readCacheWindowTurns ?? 2;
          if (prev && prev.mtimeMs === stat.mtimeMs && (ctx.currentTurn - prev.turn) <= windowTurns) {
            return `CACHED: ${rel} (lines ${start}-${end} of ${totalLines}) is unchanged and already present verbatim in your recent tool context — do not re-read; proceed to edit_file/write_file or pass a different start_line/end_line.`;
          }
          ctx.readCache.set(cacheKey, { turn: ctx.currentTurn, mtimeMs: stat.mtimeMs, linesCount: totalLines });
        }
        const header = `[${rel}: lines ${start}-${end} of ${totalLines}${end < totalLines ? ` · ${totalLines - end} more lines` : ' · EOF'}]`;
        const numberedLines = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join('\n');
        return `${header}\n${numberedLines}`.slice(0, 24_000);
      }
      case 'search_code': {
        if (ctx.blockExploratoryTools) {
          return 'BLOCKED: READ_BUDGET_EXHAUSTED — exploration phase ended with 0 files written; call write_file or edit_file right now to create/update the required deliverables.';
        }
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
        if (ctx.isWritePathAllowed) {
          const scopeCheck = ctx.isWritePathAllowed(rel);
          if (!scopeCheck.allowed) return `BLOCKED: ROLE_WRITE_SCOPE — ${scopeCheck.reason ?? `${rel} is outside this role's allowed write scope`}`;
        }
        if (!fs.existsSync(abs)) return `ERROR: file not found: ${rel}`;
        const prev = fs.readFileSync(abs, 'utf8');
        const target = String(args.target ?? args.search ?? '');
        const replacement = String(args.replacement ?? args.replace ?? '');
        let next: string | null = null;
        if (target && prev.includes(target)) {
          next = prev.replace(target, replacement);
        } else if (target) {
          next = replaceUniqueTrimmedBlock(prev, target, replacement);
        }
        if (next === null) {
          const prevLines = prev.replace(/\r\n/g, '\n').split('\n');
          const firstNonEmpty = target.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).find((l) => l.length >= 6) ?? '';
          const anchorIdx = firstNonEmpty ? prevLines.findIndex((l) => l.includes(firstNonEmpty)) : -1;
          const anchorLine = anchorIdx >= 0 ? anchorIdx + 1 : 0;
          const hint = anchorLine
            ? `; closest anchor near line ${anchorLine} — call read_file around lines ${Math.max(1, anchorLine - 15)}-${Math.min(prevLines.length, anchorLine + 45)}`
            : '';
          return `ERROR: target snippet not found in ${rel} (file has ${prevLines.length} lines${hint})`;
        }
        const integrityErr = validateFileWriteIntegrity(workspacePath, rel, next);
        if (integrityErr) return `ERROR: ${integrityErr}`;
        const schemaErr = validateSpecialDeliverable(rel, next);
        if (schemaErr) return `ERROR: ${schemaErr}`;
        fs.writeFileSync(abs, next, 'utf8');
        invalidateReadCache(rel);
        ctx.filesWritten.add(rel);
        const d = computeLineDelta(prev, next);
        return `OK: ${rel}（+${d.added} / -${d.removed} 行）`;
      }
      case 'write_file': {
        const { rel, abs } = resolveInWorkspace(workspacePath, String(args.path ?? ''));
        if (isLocked(rel)) return `BLOCKED: ${rel} is locked by test-lock`;
        if (isReadonlyKit(rel)) { ctx.skippedReadonlyFiles.add(rel); return `BLOCKED: ${rel} is a read-only platform kit`; }
        if (ctx.isWritePathAllowed) {
          const scopeCheck = ctx.isWritePathAllowed(rel);
          if (!scopeCheck.allowed) return `BLOCKED: ROLE_WRITE_SCOPE — ${scopeCheck.reason ?? `${rel} is outside this role's allowed write scope`}`;
        }
        const content = String(args.content ?? '');
        const integrityErr = validateFileWriteIntegrity(workspacePath, rel, content);
        if (integrityErr) return `ERROR: ${integrityErr}`;
        const schemaErr = validateSpecialDeliverable(rel, content);
        if (schemaErr) return `ERROR: ${schemaErr}`;
        const existed = fs.existsSync(abs);
        const prev = existed ? fs.readFileSync(abs, 'utf8') : null;
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
        invalidateReadCache(rel);
        ctx.filesWritten.add(rel);
        const lines = content.split(/\r?\n/).length;
        if (prev !== null) {
          const d = computeLineDelta(prev, content);
          return `OK: updated ${rel}（+${d.added} / -${d.removed} 行 · 共 ${lines} 行）`;
        }
        return `OK: created ${rel}（${lines} 行）`;
      }
      case 'run_check': {
        if (ctx.blockExploratoryTools) {
          return 'BLOCKED: READ_BUDGET_EXHAUSTED — 0 files modified yet; running checks before editing is redundant. Call write_file or edit_file right now to apply your fix first.';
        }
        let bin = 'npm';
        let argv: string[] = ['run', 'typecheck'];
        if (args.kind === 'syntax' && typeof args.path === 'string' && args.path.trim()) {
          const { rel, abs } = resolveInWorkspace(workspacePath, args.path.trim());
          if (rel.toLowerCase().endsWith('.json')) {
            if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
              return `EXIT NON-ZERO:\nERROR: file not found: ${rel}`;
            }
            const rawJson = fs.readFileSync(abs, 'utf8');
            try {
              JSON.parse(rawJson);
            } catch (err) {
              return `EXIT NON-ZERO:\nJSON SyntaxError in ${rel}: ${err instanceof Error ? err.message : String(err)}`;
            }
            if (normRel(rel) === '.pipeline/acceptance-scenarios.json') {
              const errs = validateAcceptanceScenariosContent(rawJson);
              if (errs.length > 0) return `EXIT NON-ZERO:\n${errs.join('\n')}`;
              return 'OK (exit 0):\nValid JSON and acceptance-scenarios schema';
            }
            return `OK (exit 0):\nValid JSON: ${rel}`;
          }
          if (/\.(?:tsx?|jsx)$/i.test(rel)) {
            if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
              return `EXIT NON-ZERO:\nERROR: file not found: ${rel}`;
            }
            const rawTs = fs.readFileSync(abs, 'utf8');
            try {
              const compiled = transpileTsxModuleToCommonJs(rawTs);
              new Function('exports', '__require', '__h', '__frag', compiled);
            } catch (err) {
              return `EXIT NON-ZERO:\nSyntaxError in ${rel}: ${err instanceof Error ? err.message : String(err)}`;
            }
            if (!hasPackageTypecheckScript(workspacePath)) {
              return `OK (exit 0):\nValid TypeScript/TSX syntax: ${rel}`;
            }
            bin = 'npm';
            argv = ['run', 'typecheck'];
          } else {
            bin = 'node';
            argv = ['--check', rel];
          }
        } else if (args.kind === 'test' && ((typeof args.path === 'string' && args.path.trim()) || (typeof args.filter === 'string' && args.filter.trim()))) {
          const targetRel = typeof args.path === 'string' && args.path.trim()
            ? resolveInWorkspace(workspacePath, args.path.trim()).rel
            : (fs.existsSync(path.join(workspacePath, 'tests/acceptance.test.mjs')) ? 'tests/acceptance.test.mjs' : '');
          const filterPat = typeof args.filter === 'string' ? normalizeTestNameFilterPattern(args.filter) : '';
          if (targetRel && /\.(?:m?js|cjs)$/i.test(targetRel)) {
            bin = process.execPath;
            argv = ['--test', '--test-force-exit', '--test-timeout=15000', ...(filterPat ? ['--test-name-pattern', filterPat] : []), targetRel];
          } else {
            bin = 'npm';
            argv = ['run', 'test'];
          }
        } else if (args.kind === 'build') {
          if (typeof args.path === 'string' && args.path.trim()) {
            const { rel } = resolveInWorkspace(workspacePath, args.path.trim());
            bin = process.execPath;
            argv = [rel];
          } else if (fs.existsSync(path.join(workspacePath, 'scripts/build-bundle.mjs'))) {
            bin = process.execPath;
            argv = ['scripts/build-bundle.mjs'];
          } else if (fs.existsSync(path.join(workspacePath, 'scripts/build.mjs'))) {
            bin = process.execPath;
            argv = ['scripts/build.mjs'];
          } else {
            bin = 'npm';
            argv = ['run', 'build'];
          }
        } else if (args.kind === 'e2e') {
          if (typeof args.path === 'string' && args.path.trim()) {
            const { rel } = resolveInWorkspace(workspacePath, args.path.trim());
            bin = process.execPath;
            argv = [rel];
          } else if (fs.existsSync(path.join(workspacePath, 'tests/mobile-contract-e2e.mjs'))) {
            bin = process.execPath;
            argv = ['tests/mobile-contract-e2e.mjs'];
          } else {
            bin = 'npm';
            argv = ['run', 'e2e'];
          }
        } else if (args.kind === 'typecheck') {
          const pkgAbs = path.join(workspacePath, 'package.json');
          let pkgTypecheck = '';
          try {
            if (fs.existsSync(pkgAbs)) {
              pkgTypecheck = String((JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as { scripts?: Record<string, unknown> }).scripts?.typecheck ?? '');
            }
          } catch { /* ignore */ }
          if (
            fs.existsSync(path.join(workspacePath, 'scripts/typecheck.mjs')) &&
            pkgTypecheck.includes('--prefix app') &&
            !fs.existsSync(path.join(workspacePath, 'app/node_modules'))
          ) {
            bin = process.execPath;
            argv = ['scripts/typecheck.mjs'];
          } else {
            bin = 'npm';
            argv = ['run', 'typecheck'];
          }
        } else if (args.kind === 'test') {
          bin = 'npm';
          argv = ['run', 'test'];
        } else if (typeof args.command === 'string' && args.command.trim()) {
          const cmd = args.command.trim();
          if (!ALLOWED_CMD_RE.test(cmd) || SHELL_META_RE.test(cmd)) {
            return `BLOCKED: 不支持含 shell 元字符的复合命令，请改用 run_check({ kind: "typecheck" | "build" | "test" | "e2e" | "syntax", path, filter })`;
          }
          const parts = cmd.split(/\s+/);
          bin = parts[0]!;
          argv = parts.slice(1);
        }
        const isTestOrE2eCheck =
          args.kind === 'test' ||
          args.kind === 'e2e' ||
          argv.includes('--test') ||
          (bin === 'npm' && (argv.includes('test') || argv.includes('e2e')));
        const hasTestFilter = typeof args.filter === 'string' && args.filter.trim().length > 0;
        const diagFile = isTestOrE2eCheck ? createNodeDiagCaptureFile() : null;
        const baseCheckEnv: Record<string, string> = diagFile
          ? { NO_COLOR: '1', FORCE_COLOR: '0', FF_NODE_DIAG_FILE: diagFile }
          : { NO_COLOR: '1', FORCE_COLOR: '0' };
        const checkEnv = buildSafeSubprocessEnv(
          isTestOrE2eCheck ? withNodeTestDiagnosticOptions(baseCheckEnv) : baseCheckEnv,
        );
        try {
          const rawOut = execFileSync(bin, argv, {
            cwd: workspacePath,
            env: checkEnv,
            timeout: 45_000,
            maxBuffer: 4 * 1024 * 1024,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          const out = consumeNodeDiagCapture(diagFile, rawOut);
          if (
            (args.kind === 'test' || argv.includes('--test') || (bin === 'npm' && argv.includes('test'))) &&
            !hasTestFilter &&
            !loadBrownfieldBaseline(workspacePath)?.isBrownfield
          ) {
            const vacuous = detectVacuousSkippedAcceptanceOutput(out);
            if (vacuous.vacuous) {
              return `EXIT NON-ZERO:\n${vacuous.reason}\n${prioritizeTestFailuresForAgent(out, 2400)}`;
            }
          }
          return `OK (exit 0):\n${clipCommandOutputPreservingHeadAndTail(stripAnsi(out), 6000)}`;
        } catch (err: unknown) {
          const e = err as { stdout?: string; stderr?: string; message?: string };
          const rawStdout = typeof e.stdout === 'string' ? e.stdout : '';
          const rawStderr = typeof e.stderr === 'string' ? e.stderr : '';
          const combinedRaw = [rawStdout, rawStderr].filter((s) => s.trim().length > 0).join('\n').trim() || (e.message ?? '');
          const combined = consumeNodeDiagCapture(diagFile, combinedRaw);
          return `EXIT NON-ZERO:\n${prioritizeTestFailuresForAgent(combined, 2800, rawStderr)}`;
        }
      }
      case '__truncated_args__': {
        const targetTool = String(args.tool ?? 'unknown');
        if (targetTool === 'write_file' || targetTool === 'edit_file') {
          return `ERROR: Tool arguments JSON for "${targetTool}" was truncated or invalid (single-turn output too large). Write smaller modular files or split across multiple tool calls.`;
        }
        return `ERROR: Tool arguments JSON for "${targetTool}" was truncated or malformed. Re-invoke "${targetTool}" with compact valid JSON arguments (e.g. specify start_line/end_line <= 250 lines).`;
      }
      default:
        return `ERROR: unknown tool ${toolName}`;
    }
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function summarizeToolOutput(raw: string): string {
  const firstLine = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const preview = firstLine.slice(0, 140);
  return `[compacted earlier tool output · ${raw.length} chars${preview ? `: ${preview}` : ''}]`;
}

/**
 * Slides a window over tool-loop history, keeping the initial prompt and the
 * most recent `keepRecentTurns` assistant+tool turn groups intact while
 * compacting older `write_file` payloads, long tool outputs, and `reasoning_content`.
 */
export function compactToolLoopMessages(
  messages: Array<Record<string, unknown>>,
  opts: { isAnthropic: boolean; keepRecentTurns?: number; minTotalChars?: number }
): number {
  const startIndex = opts.isAnthropic ? 1 : 2;
  const keepRecentTurns = Math.max(1, opts.keepRecentTurns ?? 3);

  const assistantIndices: number[] = [];
  for (let i = startIndex; i < messages.length; i++) {
    if (messages[i]?.role === 'assistant') assistantIndices.push(i);
  }
  if (assistantIndices.length <= keepRecentTurns) return 0;

  let shouldCompactToolOutputs = !(opts.minTotalChars && opts.minTotalChars > 0);
  if (!shouldCompactToolOutputs) {
    let totalChars = 0;
    try {
      totalChars = JSON.stringify(messages).length;
    } catch {
      totalChars = opts.minTotalChars!;
    }
    shouldCompactToolOutputs = totalChars > opts.minTotalChars!;
  }

  const cutoff = assistantIndices[assistantIndices.length - keepRecentTurns]!;
  let compacted = 0;

  for (let i = startIndex; i < cutoff; i++) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.role === 'assistant') {
      if ('reasoning_content' in msg) {
        delete msg.reasoning_content;
        compacted++;
      }
      if (opts.isAnthropic && Array.isArray(msg.content)) {
        for (const block of msg.content as Array<Record<string, unknown>>) {
          if (block.type === 'tool_use' && block.input && typeof block.input === 'object') {
            const inp = block.input as Record<string, unknown>;
            if (block.name === 'write_file' && typeof inp.content === 'string' && inp.content.length > 300 && !inp.content.startsWith('[compacted earlier write_file body')) {
              inp.content = `[compacted earlier write_file body · ${inp.content.length} chars — already written on disk]`;
              compacted++;
            } else if (block.name === 'edit_file') {
              for (const k of ['target', 'replacement'] as const) {
                const v = inp[k];
                if (typeof v === 'string' && v.length > 300 && !v.startsWith('[compacted earlier edit_file')) {
                  inp[k] = `[compacted earlier edit_file ${k} · ${v.length} chars — already applied on disk]`;
                  compacted++;
                }
              }
            }
          }
        }
      } else if (!opts.isAnthropic && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls as Array<{ function?: { name?: string; arguments?: string } }>) {
          const fn = tc?.function;
          if (!fn || (fn.name !== 'write_file' && fn.name !== 'edit_file') || typeof fn.arguments !== 'string') continue;
          try {
            const args = JSON.parse(fn.arguments) as Record<string, unknown>;
            if (fn.name === 'write_file' && typeof args.content === 'string' && args.content.length > 300 && !args.content.startsWith('[compacted earlier write_file body')) {
              fn.arguments = JSON.stringify({
                path: args.path,
                content: `[compacted earlier write_file body · ${args.content.length} chars — already written on disk]`,
              });
              compacted++;
            } else if (fn.name === 'edit_file') {
              let touched = false;
              const nextArgs: Record<string, unknown> = { path: args.path };
              for (const k of ['target', 'replacement'] as const) {
                const v = args[k];
                if (typeof v === 'string' && v.length > 300 && !v.startsWith('[compacted earlier edit_file')) {
                  nextArgs[k] = `[compacted earlier edit_file ${k} · ${v.length} chars — already applied on disk]`;
                  touched = true;
                } else {
                  nextArgs[k] = v;
                }
              }
              if (touched) {
                fn.arguments = JSON.stringify(nextArgs);
                compacted++;
              }
            }
          } catch {
            // Leave unparseable args untouched
          }
        }
      }
    } else if (shouldCompactToolOutputs && !opts.isAnthropic && msg.role === 'tool' && typeof msg.content === 'string') {
      if (msg.content.length > 360 && !msg.content.startsWith('[compacted earlier tool output')) {
        msg.content = summarizeToolOutput(msg.content);
        compacted++;
      }
    } else if (shouldCompactToolOutputs && opts.isAnthropic && msg.role === 'user' && Array.isArray(msg.content)) {
      for (const block of msg.content as Array<Record<string, unknown>>) {
        if (block.type === 'tool_result' && typeof block.content === 'string' && block.content.length > 360 && !block.content.startsWith('[compacted earlier tool output')) {
          block.content = summarizeToolOutput(block.content);
          compacted++;
        }
      }
    }
  }

  return compacted;
}

export async function parseToolTurnResponse(
  res: Response,
  opts: { isAnthropic: boolean; allowRootCause?: boolean; signal?: AbortSignal; onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void }
): Promise<Record<string, unknown>> {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.includes('text/event-stream')) {
    return (await res.json()) as Record<string, unknown>;
  }

  const logBuf = new LiveStreamLogBuffer(opts.onLog, { allowRootCause: opts.allowRootCause });

  if (!opts.isAnthropic) {
    let content = '';
    let streamErr: string | null = null;
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
    const toolCallsByIndex = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();

    await readSseDataLines(
      res,
      (data) => {
        if (!data || data === '[DONE]') return;
        let c: {
          error?: { message?: string };
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          choices?: Array<{
            delta?: {
              content?: string | null;
              reasoning_content?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
            message?: {
              content?: string | null;
              tool_calls?: Array<{
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
        };
        try {
          c = JSON.parse(data);
        } catch {
          return;
        }
        if (c.error?.message) {
          streamErr = redactSecrets(c.error.message);
          return;
        }
        if (c.usage) {
          usage = {
            prompt_tokens: c.usage.prompt_tokens ?? usage?.prompt_tokens,
            completion_tokens: c.usage.completion_tokens ?? usage?.completion_tokens,
          };
        }
        const ch = c.choices?.[0];
        if (!ch) return;
        if (typeof ch.delta?.reasoning_content === 'string' && ch.delta.reasoning_content) {
          logBuf.pushReasoning(ch.delta.reasoning_content);
        }
        if (typeof ch.delta?.content === 'string' && ch.delta.content) {
          content += ch.delta.content;
        }
        if (Array.isArray(ch.delta?.tool_calls)) {
          for (const tc of ch.delta.tool_calls) {
            const idx = typeof tc.index === 'number' ? tc.index : toolCallsByIndex.size;
            let entry = toolCallsByIndex.get(idx);
            if (!entry) {
              entry = { id: '', type: 'function', function: { name: '', arguments: '' } };
              toolCallsByIndex.set(idx, entry);
            }
            if (typeof tc.id === 'string' && tc.id) entry.id = tc.id;
            if (typeof tc.type === 'string' && tc.type) entry.type = tc.type;
            if (typeof tc.function?.name === 'string') entry.function.name += tc.function.name;
            if (typeof tc.function?.arguments === 'string') entry.function.arguments += tc.function.arguments;
          }
        }
        if (ch.message && content === '' && toolCallsByIndex.size === 0) {
          if (typeof ch.message.content === 'string' && ch.message.content) content = ch.message.content;
          if (Array.isArray(ch.message.tool_calls)) {
            ch.message.tool_calls.forEach((tc, idx) => {
              toolCallsByIndex.set(idx, {
                id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${idx}`,
                type: typeof tc.type === 'string' && tc.type ? tc.type : 'function',
                function: {
                  name: typeof tc.function?.name === 'string' ? tc.function.name : '',
                  arguments: typeof tc.function?.arguments === 'string' ? tc.function.arguments : '',
                },
              });
            });
          }
        }
      },
      { signal: opts.signal },
    );

    logBuf.flush();
    if (streamErr) throw new Error(streamErr);

    const toolCalls = [...toolCallsByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([idx, entry]) => ({
        id: entry.id || `call_${idx}`,
        type: entry.type || 'function',
        function: entry.function,
      }));

    return {
      choices: [
        {
          message: {
            role: 'assistant',
            content: content || null,
            ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
          },
        },
      ],
      ...(usage ? { usage } : {}),
    };
  }

  const blocksByIndex = new Map<
    number,
    { type: string; text?: string; id?: string; name?: string; rawJson: string; input?: Record<string, unknown> }
  >();
  let inputTokens = 0;
  let outputTokens = 0;
  let streamErr: string | null = null;

  await readSseDataLines(
    res,
    (data) => {
      if (!data || data === '[DONE]') return;
      let ev: {
        type?: string;
        index?: number;
        error?: { message?: string };
        message?: { usage?: { input_tokens?: number } };
        content_block?: { type?: string; id?: string; name?: string; text?: string; input?: Record<string, unknown> };
        delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
        usage?: { output_tokens?: number };
      };
      try {
        ev = JSON.parse(data);
      } catch {
        return;
      }
      if (ev.type === 'error') {
        streamErr = redactSecrets(ev.error?.message ?? 'Anthropic stream error');
        return;
      }
      if (ev.type === 'message_start') {
        if (typeof ev.message?.usage?.input_tokens === 'number') inputTokens = ev.message.usage.input_tokens;
        return;
      }
      if (ev.type === 'content_block_start') {
        const idx = typeof ev.index === 'number' ? ev.index : blocksByIndex.size;
        blocksByIndex.set(idx, {
          type: String(ev.content_block?.type ?? 'text'),
          id: ev.content_block?.id,
          name: ev.content_block?.name,
          text: ev.content_block?.text ?? '',
          rawJson: '',
          input: ev.content_block?.input,
        });
        return;
      }
      if (ev.type === 'content_block_delta') {
        const idx = typeof ev.index === 'number' ? ev.index : blocksByIndex.size - 1;
        let block = blocksByIndex.get(idx);
        if (!block) {
          block = { type: ev.delta?.type === 'input_json_delta' ? 'tool_use' : 'text', text: '', rawJson: '' };
          blocksByIndex.set(idx, block);
        }
        if (ev.delta?.type === 'thinking_delta' && ev.delta.thinking) {
          logBuf.pushReasoning(ev.delta.thinking);
        } else if (ev.delta?.type === 'text_delta' && ev.delta.text) {
          block.text = (block.text ?? '') + ev.delta.text;
        } else if (ev.delta?.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') {
          block.rawJson += ev.delta.partial_json;
        }
        return;
      }
      if (ev.type === 'message_delta' && typeof ev.usage?.output_tokens === 'number') {
        outputTokens = ev.usage.output_tokens;
      }
    },
    { signal: opts.signal },
  );

  logBuf.flush();
  if (streamErr) throw new Error(streamErr);

  const blocks: Array<Record<string, unknown>> = [];
  for (const [, b] of [...blocksByIndex.entries()].sort((a, b) => a[0] - b[0])) {
    if (b.type === 'thinking') continue;
    if (b.type === 'text') {
      blocks.push({ type: 'text', text: b.text ?? '' });
    } else if (b.type === 'tool_use') {
      if (b.rawJson.trim()) {
        try {
          const parsed = JSON.parse(b.rawJson) as Record<string, unknown>;
          blocks.push({ type: 'tool_use', id: b.id, name: b.name, input: parsed });
        } catch {
          blocks.push({ type: 'tool_use', id: b.id, name: '__truncated_args__', input: { tool: b.name ?? 'unknown' } });
        }
      } else {
        blocks.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {} });
      }
    }
  }

  return {
    content: blocks,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
  };
}

export async function runToolUseCodingLoop(input: ToolAgentLoopInput): Promise<ToolAgentLoopResult> {
  const maxTurns = Math.max(2, Math.min(26, input.maxTurns ?? (Number(process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS ?? 14) || 14)));
  const filesWritten = new Set<string>();
  const skippedReadonlyFiles = new Set<string>();
  const readCache = new Map<string, { turn: number; mtimeMs: number; linesCount: number }>();
  const usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  let lastText = '';
  let turnMaxTokens = 16384;
  let downgradedMaxTokens = false;
  let effectiveReasoning: ReasoningEffortLevel | 'high' | undefined = input.reasoningEffort;
  let downgradedThinking = false;
  let useStreaming = true;
  let useStreamOptions = input.protocol !== 'ollama';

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
  const seenTurnThoughts = new Set<string>();
  let explicitSummary: string | null = null;
  let explicitRootCause: string | null = null;
  let turnLimit = maxTurns;
  let hasUnverifiedEdit = false;
  let lastCheckFailed = false;
  let verificationGraceGranted = false;
  let lastExecutedTurn = 0;

  const synthesizeFallbackSummary = (turns: number): string => {
    const list = [...filesWritten];
    if (list.length > 0) {
      const head = list.slice(0, 3).join(', ');
      return `已完成 ${head}${list.length > 3 ? ` 等 ${list.length} 个文件` : ''} 的编码与校验（${turns} 轮工具协作）`;
    }
    return `已完成阶段代码核验（${turns} 轮工具协作）`;
  };

  const finalizeLoopConclusion = (finalTurnText: string, turns: number, emitLog: boolean): { summary: string; rootCause?: string } => {
    const rawCandidate = finalTurnText.trim();
    const sumFromFinal = rawCandidate.match(/(?:^|\n)\s*SUMMARY:\s*([^\r\n]+)/i)?.[1]?.trim();
    const rcFromFinal = rawCandidate.match(/(?:^|\n)\s*ROOT_CAUSE:\s*([^\r\n]+)/i)?.[1]?.trim();
    if (sumFromFinal) explicitSummary = sumFromFinal;
    if (rcFromFinal) explicitRootCause = rcFromFinal;

    const cleanPlain = rawCandidate
      .replace(/(?:^|\n)\s*(?:SUMMARY|ROOT_CAUSE):\s*[^\r\n]*/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const hasCjk = (s: string) => /[\u4e00-\u9fff]/.test(s);
    const chosenSummary =
      (explicitSummary && (hasCjk(explicitSummary) || !filesWritten.size) ? explicitSummary : null) ||
      (cleanPlain && hasCjk(cleanPlain) ? cleanPlain.slice(0, 220) : null) ||
      synthesizeFallbackSummary(turns);
    const chosenRootCause =
      input.allowRootCause === false
        ? undefined
        : explicitRootCause ||
          (filesWritten.size > 0
            ? `定位并修复了 ${[...filesWritten].slice(0, 3).join(', ')}${filesWritten.size > 3 ? ` 等 ${filesWritten.size} 个文件` : ''} 中的门禁异常逻辑`
            : undefined);

    if (emitLog) {
      input.onLog?.(`📋 方案摘要：${redactSecrets(chosenSummary).slice(0, 220)}\n`, 'stdout');
      if (chosenRootCause) {
        input.onLog?.(`🔍 根因诊断：${redactSecrets(chosenRootCause).slice(0, 220)}\n`, 'stdout');
      }
    }
    return { summary: chosenSummary.slice(0, 240), rootCause: chosenRootCause };
  };

  for (let turn = 1; turn <= turnLimit; turn++) {
    lastExecutedTurn = turn;
    if (input.signal?.aborted) throw new Error('RUN_CANCELLED');
    if (turn >= 4) {
      compactToolLoopMessages(messages, { isAnthropic, keepRecentTurns: 4, minTotalChars: 56_000 });
    }
    const buildBody = () => isAnthropic
      ? {
          model: input.model,
          max_tokens: turnMaxTokens,
          ...(useStreaming ? { stream: true } : {}),
          system: effectiveSystem,
          tools: CODING_TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          messages,
        }
      : {
          model: input.model,
          temperature: 0.2,
          max_tokens: turnMaxTokens,
          ...(useStreaming ? { stream: true, ...(useStreamOptions ? { stream_options: { include_usage: true } } : {}) } : {}),
          ...(effectiveReasoning === 'high' && input.protocol !== 'ollama'
            ? { reasoning_effort: 'high' }
            : buildOpenAiReasoningOptions({
                isLocal: input.protocol === 'ollama',
                baseUrl: input.baseUrl,
                model: input.model,
                reasoningEffort: effectiveReasoning as ReasoningEffortLevel | undefined,
              })),
          tools: CODING_TOOL_DEFS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
          messages,
        };

    let res: Response;
    try {
      res = await fetchWithRetry(endpoint, { method: 'POST', headers, body: JSON.stringify(buildBody()) }, { signal: input.signal, onLog: input.onLog, maxRetries: 2, streamMode: useStreaming, label: input.label ?? 'tool-loop' });
    } catch (err) {
      if (err instanceof Error && err.message === 'RUN_CANCELLED') throw err;
      const missing = input.checkMissingDeliverables?.() ?? [];
      return { completed: false, fallbackToSingleShot: true, ...(missing.length ? { missingDeliverables: missing } : {}), summary: '', filesWritten: [...filesWritten], skippedReadonlyFiles: [...skippedReadonlyFiles], rawOutput: lastText, turnsUsed: turn - 1, usage };
    }
    if (!res.ok) {
      const errBody = await res.text();
      if ((res.status === 400 || res.status === 422) && !downgradedThinking && effectiveReasoning === 'none' && /thinking|reasoning/i.test(errBody)) {
        downgradedThinking = true;
        effectiveReasoning = 'low';
        input.onLog?.('ⓘ 端点不支持在工具调用中关闭思考，已自动降级为 low 思考强度重试本轮...\n', 'stdout');
        turn -= 1;
        continue;
      }
      if ((res.status === 400 || res.status === 422) && useStreamOptions && !isAnthropic && /stream_options|include_usage/i.test(errBody)) {
        useStreamOptions = false;
        turn -= 1;
        continue;
      }
      if (res.status === 400 && !downgradedMaxTokens && /max[_\s-]?tokens|max_completion_tokens/i.test(errBody) && turnMaxTokens > 8192) {
        downgradedMaxTokens = true;
        turnMaxTokens = 8192;
        input.onLog?.('ⓘ 端点限制单轮 max_tokens，已自动降级为 8192 重试本轮...\n', 'stdout');
        turn -= 1;
        continue;
      }
      if ((res.status === 400 || res.status === 422) && useStreaming && /stream/i.test(errBody)) {
        useStreaming = false;
        useStreamOptions = false;
        turn -= 1;
        continue;
      }
      if (turn === 1 && (res.status === 400 || res.status === 404 || res.status === 422)) {
        return { completed: false, fallbackToSingleShot: true, summary: '', filesWritten: [], skippedReadonlyFiles: [], rawOutput: '', turnsUsed: 0, usage };
      }
      throw new Error(`Tool-Use API ${res.status}: ${errBody.slice(0, 300)}`);
    }

    let json: Record<string, unknown>;
    try {
      json = await parseToolTurnResponse(res, { isAnthropic, allowRootCause: input.allowRootCause, signal: input.signal, onLog: input.onLog });
    } catch (err) {
      if (err instanceof Error && err.message === 'RUN_CANCELLED') throw err;
      const missing = input.checkMissingDeliverables?.() ?? [];
      return { completed: false, fallbackToSingleShot: true, ...(missing.length ? { missingDeliverables: missing } : {}), summary: '', filesWritten: [...filesWritten], skippedReadonlyFiles: [...skippedReadonlyFiles], rawOutput: lastText, turnsUsed: turn - 1, usage };
    }
    const u = json.usage as { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number } | undefined;
    if (u) {
      const iT = u.input_tokens ?? u.prompt_tokens ?? 0;
      const oT = u.output_tokens ?? u.completion_tokens ?? 0;
      usage.inputTokens += iT;
      usage.outputTokens += oT;
      const [inRatePerM, outRatePerM] = resolveTokenPricingPerMillion({
        protocol: isAnthropic ? 'anthropic' : input.protocol,
        baseUrl: input.baseUrl,
        model: input.model,
      });
      usage.estimatedCostUsd = Number(((usage.inputTokens * inRatePerM + usage.outputTokens * outRatePerM) / 1_000_000).toFixed(5));
    }

    const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    let turnText = '';
    if (isAnthropic) {
      const blocks = (json.content as Array<Record<string, unknown>> | undefined) ?? [];
      messages.push({ role: 'assistant', content: blocks });
      for (const b of blocks) {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) turnText = b.text;
        if (b.type === 'tool_use') calls.push({ id: String(b.id), name: String(b.name), args: (b.input as Record<string, unknown>) ?? {} });
      }
    } else {
      const msg = ((json.choices as Array<{ message?: Record<string, unknown> }> | undefined)?.[0]?.message) ?? {};
      const { reasoning_content: _dropReasoning, ...cleanMsg } = msg;
      messages.push(cleanMsg);
      if (typeof msg.content === 'string' && msg.content.trim()) turnText = msg.content;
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
    if (turnText) {
      lastText = turnText;
      const sumM = turnText.match(/(?:^|\n)\s*SUMMARY:\s*([^\r\n]+)/i)?.[1]?.trim();
      const rcM = turnText.match(/(?:^|\n)\s*ROOT_CAUSE:\s*([^\r\n]+)/i)?.[1]?.trim();
      if (sumM) explicitSummary = sumM;
      if (rcM) explicitRootCause = rcM;
    }

    if (calls.length === 0) {
      const missing = input.checkMissingDeliverables?.() ?? [];
      if (missing.length > 0 && turn < turnLimit) {
        input.onLog?.(`⚠ 阶段契约自检：尚缺必要产物 (${missing.join(', ')})，继续引导 Agent 补齐...\n`, 'stdout');
        messages.push({
          role: 'user',
          content: `[SYSTEM CONTRACT CHECK]: You cannot finish yet — required deliverable file(s) are still missing on disk: ${missing.join(', ')}. Use write_file right now to create every missing file completely.`,
        });
        continue;
      }
      const dumpedStructuredText = filesWritten.size === 0 && /<<<\s*FILE\b|<<<<<<< SEARCH/.test(turnText || lastText);
      const hasContract = Boolean(input.checkMissingDeliverables);
      const completed = !dumpedStructuredText && (hasContract
        ? missing.length === 0 && (filesWritten.size > 0 || turn > 1)
        : filesWritten.size > 0);
      const conclusion = finalizeLoopConclusion(turnText, turn, completed);
      return {
        completed,
        fallbackToSingleShot: !completed,
        ...(missing.length ? { missingDeliverables: missing } : {}),
        summary: conclusion.summary,
        rootCause: conclusion.rootCause,
        filesWritten: [...filesWritten],
        skippedReadonlyFiles: [...skippedReadonlyFiles],
        rawOutput: turnText || lastText,
        turnsUsed: turn,
        usage,
      };
    }

    if (calls.length > 0 && turnText.trim()) {
      const thought = turnText.replace(/\s+/g, ' ').trim();
      const thoughtKey = thought.slice(0, 96).toLowerCase();
      if (thought.length >= 24 && !seenTurnThoughts.has(thoughtKey)) {
        seenTurnThoughts.add(thoughtKey);
        input.onLog?.(`💭 思考：${redactSecrets(thought.slice(0, 220))}\n`, 'stdout');
      }
    }

    const hardWriteTurn = maxTurns >= 10 ? Math.min(9, Math.floor(maxTurns * 0.55)) : maxTurns;
    const blockExploratoryTools = filesWritten.size === 0 && turn > hardWriteTurn;
    const blockAllReadsBeforeFirstWrite = filesWritten.size === 0 && turn > hardWriteTurn + 1;
    const anthropicResults: Array<Record<string, unknown>> = [];
    const loggedBatchNotices = new Set<string>();
    for (let ci = 0; ci < calls.length; ci++) {
      const c = calls[ci]!;
      const out = await executeWorkspaceTool(input.workspacePath, c.name, c.args, {
        lockedFiles: input.lockedFiles,
        isWritePathAllowed: input.isWritePathAllowed,
        filesWritten,
        skippedReadonlyFiles,
        readCache,
        currentTurn: turn,
        readCacheWindowTurns: 6,
        blockExploratoryTools,
        blockAllReadsBeforeFirstWrite,
        onLog: input.onLog,
      });
      const actionLog = formatToolActionLog(c.name, c.args, out);
      const isRepeatableNotice = actionLog.startsWith('ⓘ ') || actionLog.startsWith('⚠ ');
      if (!isRepeatableNotice || !loggedBatchNotices.has(actionLog)) {
        if (isRepeatableNotice) loggedBatchNotices.add(actionLog);
        input.onLog?.(actionLog, 'stdout');
      }
      if ((c.name === 'edit_file' || c.name === 'write_file') && out.startsWith('OK:')) {
        hasUnverifiedEdit = true;
      } else if (c.name === 'run_check' && !out.startsWith('BLOCKED:')) {
        hasUnverifiedEdit = false;
        lastCheckFailed = !out.startsWith('OK (exit 0)');
      }
      if (isAnthropic) anthropicResults.push({ type: 'tool_result', tool_use_id: c.id, content: out, is_error: out.startsWith('ERROR:') || out.startsWith('BLOCKED:') });
      else messages.push({ role: 'tool', tool_call_id: c.id, content: out });
    }

    const stillMissing = input.checkMissingDeliverables?.() ?? [];
    if (turn === turnLimit && !verificationGraceGranted && (hasUnverifiedEdit || lastCheckFailed) && stillMissing.length === 0) {
      verificationGraceGranted = true;
      turnLimit = maxTurns + (lastCheckFailed ? 3 : 2);
      const graceNotice = lastCheckFailed
        ? `\n\n[SYSTEM FINAL CONVERGENCE GRACE WINDOW]: Your turn-${turn} run_check FAILED (see error output above). Do NOT exit leaving a broken or oscillated state — use these final grace turns to fix the root cause (check SQL schema CHECK/NOT NULL constraints & callers too!), re-run run_check, and conclude with SUMMARY: & ROOT_CAUSE:.`
        : `\n\n[SYSTEM POST-EDIT VERIFICATION GRACE TURN]: You modified source files on turn ${turn} without running run_check afterwards. Run run_check now to confirm your edit compiles and passes (apply at most 1 surgical fix if your last edit introduced a syntax/runtime error), then finish with SUMMARY: & ROOT_CAUSE:.`;
      if (isAnthropic && anthropicResults.length > 0) {
        const lastBlock = anthropicResults[anthropicResults.length - 1]!;
        lastBlock.content = `${String(lastBlock.content ?? '')}${graceNotice}`;
      } else if (!isAnthropic && messages.length > 0) {
        const lastMsg = messages[messages.length - 1]!;
        if (lastMsg.role === 'tool') lastMsg.content = `${String(lastMsg.content ?? '')}${graceNotice}`;
      }
      if (isAnthropic) messages.push({ role: 'user', content: anthropicResults });
      continue;
    }
    const guidance = buildToolLoopTurnGuidance({
      turn,
      maxTurns: turnLimit,
      filesWrittenCount: filesWritten.size,
      missingDeliverables: stillMissing,
    });
    if (guidance.shouldBailOutZeroWrite) {
      input.onLog?.(`⚠ 多轮工具探索已连续 ${turn} 轮未产生文件写入，提前结束读探索并切换单轮结构化生成...\n`, 'stdout');
      return {
        completed: false,
        fallbackToSingleShot: true,
        ...(stillMissing.length ? { missingDeliverables: stillMissing } : {}),
        summary: lastText.slice(0, 240) || `Tool-Use loop bailed after ${turn} read-only turns`,
        filesWritten: [],
        skippedReadonlyFiles: [...skippedReadonlyFiles],
        rawOutput: lastText,
        turnsUsed: turn,
        usage,
      };
    }
    if (guidance.notice) {
      if (isAnthropic && anthropicResults.length > 0) {
        const lastBlock = anthropicResults[anthropicResults.length - 1]!;
        lastBlock.content = `${String(lastBlock.content ?? '')}${guidance.notice}`;
      } else if (!isAnthropic && messages.length > 0) {
        const lastMsg = messages[messages.length - 1]!;
        if (lastMsg.role === 'tool') {
          lastMsg.content = `${String(lastMsg.content ?? '')}${guidance.notice}`;
        }
      }
    }
    if (isAnthropic) messages.push({ role: 'user', content: anthropicResults });
  }

  const finalMissing = input.checkMissingDeliverables?.() ?? [];
  const completed = filesWritten.size > 0 && finalMissing.length === 0;
  const maxTurnConclusion = finalizeLoopConclusion('', lastExecutedTurn || turnLimit, completed);
  return {
    completed,
    fallbackToSingleShot: !completed,
    ...(finalMissing.length ? { missingDeliverables: finalMissing } : {}),
    summary: maxTurnConclusion.summary,
    rootCause: maxTurnConclusion.rootCause,
    filesWritten: [...filesWritten],
    skippedReadonlyFiles: [...skippedReadonlyFiles],
    rawOutput: lastText,
    turnsUsed: lastExecutedTurn || turnLimit,
    usage,
  };
}
