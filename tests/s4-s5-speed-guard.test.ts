import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateAcceptanceScenariosContent } from '../src/core/acceptance-runner.js';
import { measureDiffBlastRadius, RepairLoopGuard } from '../src/core/anti-loop.js';
import { buildAdversarialReviewPrompt } from '../src/core/code-reviewer.js';
import { extractApprovedPrototypeContract } from '../src/core/design/prototype-sandbox.js';
import { buildSmartEscalationOptions } from '../src/core/orchestration/gate-digest.js';
import { inspectS4MobileClientReadiness, orderSlicesByDependencyTier } from '../src/core/orchestration/stage-s4-heal.js';
import { runMobileAndHybridVerification } from '../src/core/qa/terminal-verifiers.js';
import { resolveVerificationPlan } from '../src/core/qa/verification-plan.js';
import { classifyToolLoopFollowUp, describeObjective, isRoleWritePathAllowed, selectReasoningEffortForTask } from '../src/core/runners/api-runner.js';
import { buildStagePrompt, buildWorkspaceContextSnapshot } from '../src/core/runners/cli-runner.js';
import { resolveTokenPricingPerMillion } from '../src/core/runners/llm-transport.js';
import { checkAcTraceability } from '../src/core/quality-gate.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { parseActivityLog, summarizeParsedActivity } from '../web/src/lib/log-parser.js';
import { validateFileWriteIntegrity } from '../src/core/runners/output-parser.js';
import { buildOpenAiReasoningOptions, callLlmProvider } from '../src/core/runners/provider-clients.js';
import {
  buildToolLoopTurnGuidance,
  compactToolLoopMessages,
  executeWorkspaceTool,
  parseToolTurnResponse,
} from '../src/core/runners/tool-agent-loop.js';
import type { StackProfile } from '../src/core/profiles/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('S4 tool-loop compaction & S5 report-only speed guard', () => {
  it('compacts older OpenAI tool outputs, write_file bodies, and reasoning_content while keeping recent 3 turns intact', () => {
    const bigBody = 'export const x = 1;\n'.repeat(60);
    const bigRead = 'LINE 1: hello world\n' + 'x'.repeat(800);
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'initial prompt' },
    ];
    for (let t = 1; t <= 5; t++) {
      messages.push({
        role: 'assistant',
        content: `turn ${t}`,
        reasoning_content: `long internal thought ${t}`,
        tool_calls: [{ id: `c${t}`, function: { name: 'write_file', arguments: JSON.stringify({ path: `src/f${t}.ts`, content: bigBody }) } }],
      });
      messages.push({ role: 'tool', tool_call_id: `c${t}`, content: bigRead });
    }

    const count = compactToolLoopMessages(messages, { isAnthropic: false, keepRecentTurns: 3 });
    expect(count).toBeGreaterThanOrEqual(4);

    // Older turn 1 compacted + reasoning stripped, valid JSON preserved
    const oldAssistant = messages[2]!;
    expect('reasoning_content' in oldAssistant).toBe(false);
    const oldArgs = JSON.parse((oldAssistant.tool_calls as Array<{ function: { arguments: string } }>)[0]!.function.arguments);
    expect(oldArgs.path).toBe('src/f1.ts');
    expect(oldArgs.content).toContain('[compacted earlier write_file body');
    expect(messages[3]!.content).toContain('[compacted earlier tool output');
    expect(messages[3]!.tool_call_id).toBe('c1');

    // Recent turn 5 preserved verbatim
    const recentAssistant = messages[messages.length - 2]!;
    const recentArgs = JSON.parse((recentAssistant.tool_calls as Array<{ function: { arguments: string } }>)[0]!.function.arguments);
    expect(recentArgs.content).toBe(bigBody);
    expect(messages[messages.length - 1]!.content).toBe(bigRead);
  });

  it('compacts older Anthropic tool_use and tool_result blocks while preserving recent turns', () => {
    const bigBody = 'console.log("hi");\n'.repeat(50);
    const bigOut = 'RESULT OK\n' + 'y'.repeat(700);
    const messages: Array<Record<string, unknown>> = [{ role: 'user', content: 'initial prompt' }];
    for (let t = 1; t <= 4; t++) {
      messages.push({
        role: 'assistant',
        content: [{ type: 'tool_use', id: `tu${t}`, name: 'write_file', input: { path: `app/f${t}.ts`, content: bigBody } }],
      });
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `tu${t}`, content: bigOut }],
      });
    }

    const count = compactToolLoopMessages(messages, { isAnthropic: true, keepRecentTurns: 3 });
    expect(count).toBeGreaterThanOrEqual(2);

    const oldUse = (messages[1]!.content as Array<{ input: { content: string } }>)[0]!;
    expect(oldUse.input.content).toContain('[compacted earlier write_file body');
    const oldRes = (messages[2]!.content as Array<{ content: string; tool_use_id: string }>)[0]!;
    expect(oldRes.content).toContain('[compacted earlier tool output');
    expect(oldRes.tool_use_id).toBe('tu1');

    const latestRes = (messages[messages.length - 1]!.content as Array<{ content: string }>)[0]!;
    expect(latestRes.content).toBe(bigOut);
  });

  it('keeps S5 release-verifier prompt compact and report-only without dumping workspace source', () => {
    const ws = makeTempDir('ff-s5-report-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src/huge.ts'), 'export const SENTINEL_SOURCE_DO_NOT_DUMP = 1;\n'.repeat(2000), 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/quality-report.json'), JSON.stringify({ passed: true, overallScore: 98 }), 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/verification-report.json'), JSON.stringify({ passed: true, overallScore: 100 }), 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/code-review.json'), JSON.stringify({ approved: true, findings: [] }), 'utf8');

    const prompt = buildStagePrompt(
      {
        stageId: 'S5_STAGE_VERIFY',
        role: 'release-verifier',
        projectName: 'Demo',
        slug: 'demo',
        requirement: 'Build a clean demo app.',
        iterationNo: 1,
        workspacePath: ws,
        profile: { targetType: 'web', commands: {} } as unknown as StackProfile,
      },
      { includeWorkspaceSnapshot: true },
    );

    expect(prompt.length).toBeLessThan(18_000);
    expect(prompt).toContain('REPORT-ONLY SUMMARY PASS');
    expect(prompt).toContain('.pipeline/04-verify.md');
    expect(prompt).not.toContain('SENTINEL_SOURCE_DO_NOT_DUMP');
  });

  it('disables long thinking only for creative-director, release-verifier, and fast autofix while preserving reasoning for logic stages', () => {
    const volcesUrl = 'https://ark.cn-beijing.volces.com/api/plan/v3';
    const otherUrl = 'https://api.openai.com/v1';

    expect(selectReasoningEffortForTask({ role: 'creative-director', stageId: 'S2_ARCH_DB', baseUrl: volcesUrl })).toBe('none');
    expect(selectReasoningEffortForTask({ role: 'release-verifier', stageId: 'S5_STAGE_VERIFY', baseUrl: volcesUrl })).toBe('none');
    expect(selectReasoningEffortForTask({ role: 'repair-engineer', stageId: 'S4_BUILD_HEAL', isFastAutoFix: true, baseUrl: volcesUrl })).toBe('none');

    expect(selectReasoningEffortForTask({ role: 'product-analyst', stageId: 'S1_PRD_STACK', baseUrl: volcesUrl })).toBe('low');
    expect(selectReasoningEffortForTask({ role: 'solution-architect', stageId: 'S2_ARCH_DB', baseUrl: volcesUrl })).toBe('low');
    expect(selectReasoningEffortForTask({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', baseUrl: volcesUrl })).toBe('low');
    expect(selectReasoningEffortForTask({ role: 'fullstack-coder', stageId: 'S4_BUILD_HEAL', baseUrl: volcesUrl })).toBe('low');
    expect(selectReasoningEffortForTask({ role: 'fullstack-coder', stageId: 'S4_BUILD_HEAL', baseUrl: otherUrl })).toBe('medium');

    expect(buildOpenAiReasoningOptions({ isLocal: false, baseUrl: volcesUrl, model: 'ark-code-latest', reasoningEffort: 'none' })).toEqual({ thinking: { type: 'disabled' } });
    expect(buildOpenAiReasoningOptions({ isLocal: false, baseUrl: volcesUrl, model: 'ark-code-latest', reasoningEffort: 'low' })).toEqual({ reasoning_effort: 'low' });
    expect(buildOpenAiReasoningOptions({ isLocal: false, baseUrl: otherUrl, model: 'deepseek-reasoner', reasoningEffort: 'none' })).toEqual({ reasoning_effort: 'minimal' });
    expect(buildOpenAiReasoningOptions({ isLocal: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder', reasoningEffort: 'none' })).toEqual({});
    expect(buildOpenAiReasoningOptions({ isLocal: false, baseUrl: otherUrl, model: 'gpt-4o-mini', reasoningEffort: 'none' })).toEqual({});
  });

  it('guides read-only tool loops to write early and bails out before wasting the full budget', () => {
    expect(buildToolLoopTurnGuidance({ turn: 3, maxTurns: 22, filesWrittenCount: 0 })).toEqual({
      notice: '',
      shouldBailOutZeroWrite: false,
    });
    const nudge = buildToolLoopTurnGuidance({ turn: 6, maxTurns: 22, filesWrittenCount: 0 });
    expect(nudge.shouldBailOutZeroWrite).toBe(false);
    expect(nudge.notice).toContain('[SYSTEM WRITE-PHASE NUDGE]');

    const mandatory = buildToolLoopTurnGuidance({ turn: 9, maxTurns: 22, filesWrittenCount: 0 });
    expect(mandatory.shouldBailOutZeroWrite).toBe(false);
    expect(mandatory.notice).toContain('[SYSTEM MANDATORY WRITE PHASE]');

    const bail = buildToolLoopTurnGuidance({ turn: 12, maxTurns: 22, filesWrittenCount: 0 });
    expect(bail.shouldBailOutZeroWrite).toBe(true);

    expect(buildToolLoopTurnGuidance({ turn: 12, maxTurns: 22, filesWrittenCount: 1 })).toEqual({
      notice: '',
      shouldBailOutZeroWrite: false,
    });
    const finalBudget = buildToolLoopTurnGuidance({ turn: 20, maxTurns: 22, filesWrittenCount: 1, missingDeliverables: ['src/app.ts'] });
    expect(finalBudget.shouldBailOutZeroWrite).toBe(false);
    expect(finalBudget.notice).toContain('[SYSTEM TURN BUDGET NOTICE]');
    expect(finalBudget.notice).toContain('src/app.ts');
  });

  it('caches unchanged read_file ranges, invalidates on edit, recovers unique trimmed edits, and hints closest anchors', async () => {
    const ws = makeTempDir('ff-tool-cache-edit-');
    const fileRel = 'src/service.js';
    const fileAbs = path.join(ws, fileRel);
    fs.mkdirSync(path.dirname(fileAbs), { recursive: true });
    fs.writeFileSync(
      fileAbs,
      [
        'export function alpha() {',
        '  return 1;',
        '}',
        '',
        'export function beta() {',
        '  const v = 2;',
        '  return v;',
        '}',
        '',
        'export function dup() {',
        '  return 0;',
        '}',
        '',
        'export function dup() {',
        '  return 0;',
        '}',
      ].join('\n'),
      'utf8',
    );

    const readCache = new Map<string, { turn: number; mtimeMs: number; linesCount: number }>();
    const filesWritten = new Set<string>();
    const skippedReadonlyFiles = new Set<string>();
    const baseCtx = { lockedFiles: new Set<string>(), filesWritten, skippedReadonlyFiles, readCache };

    // Turn 1: full read includes EOF header
    const r1 = await executeWorkspaceTool(ws, 'read_file', { path: fileRel }, { ...baseCtx, currentTurn: 1 });
    expect(r1).toContain(`[${fileRel}: lines 1-16 of 16 · EOF]`);
    expect(r1).toContain('1: export function alpha() {');

    // Turn 2: identical range within 2 turns returns CACHED
    const r2 = await executeWorkspaceTool(ws, 'read_file', { path: fileRel }, { ...baseCtx, currentTurn: 2 });
    expect(r2.startsWith('CACHED:')).toBe(true);

    // Turn 5: >2 turns later returns full read again
    const r5 = await executeWorkspaceTool(ws, 'read_file', { path: fileRel }, { ...baseCtx, currentTurn: 5 });
    expect(r5).toContain(`[${fileRel}: lines 1-16 of 16 · EOF]`);

    // Unique trimmed-block fallback edit succeeds and invalidates cache
    const e1 = await executeWorkspaceTool(
      ws,
      'edit_file',
      {
        path: fileRel,
        target: 'export function beta() {\n      const v = 2;\n      return v;\n}',
        replacement: 'export function beta() {\n  const v = 42;\n  return v;\n}',
      },
      { ...baseCtx, currentTurn: 5 },
    );
    expect(e1.startsWith('OK:')).toBe(true);

    // Turn 6 immediately after edit returns fresh updated lines (not CACHED)
    const r6 = await executeWorkspaceTool(ws, 'read_file', { path: fileRel }, { ...baseCtx, currentTurn: 6 });
    expect(r6).not.toContain('CACHED:');
    expect(r6).toContain('const v = 42;');

    // Ambiguous duplicate trimmed block is rejected
    const eDup = await executeWorkspaceTool(
      ws,
      'edit_file',
      {
        path: fileRel,
        target: 'export function dup() {\n  return 0;\n}',
        replacement: 'export function dup() {\n  return 99;\n}',
      },
      { ...baseCtx, currentTurn: 6 },
    );
    // Note: exact match hits the first occurrence; test trimmed mismatch on duplicate block
    expect(eDup.startsWith('OK:')).toBe(true);

    // Restore duplicate with distinct indentation to verify trimmed ambiguity rejection
    fs.writeFileSync(fileAbs, 'function d() {\n  return 0;\n}\nfunction d() {\n  return 0;\n}\nexport function targetFn() {\n  return 1;\n}\n', 'utf8');
    const eAmbiguous = await executeWorkspaceTool(
      ws,
      'edit_file',
      {
        path: fileRel,
        target: 'function d() {\n    return 0;\n}',
        replacement: 'function d() {\n  return 9;\n}',
      },
      { ...baseCtx, currentTurn: 7 },
    );
    expect(eAmbiguous).toContain('ERROR: target snippet not found');

    // Missing snippet with recognizable anchor line gives total line count and closest anchor hint
    const eMiss = await executeWorkspaceTool(
      ws,
      'edit_file',
      {
        path: fileRel,
        target: 'export function targetFn() {\n  return 99999;\n}',
        replacement: 'export function targetFn() {\n  return 2;\n}',
      },
      { ...baseCtx, currentTurn: 7 },
    );
    expect(eMiss).toContain('file has 10 lines');
    expect(eMiss).toContain('closest anchor near line 7');
  });

  it('classifies zero-write tool loops with empty text as fallback_single_shot_no_writes instead of fallback_no_tools', () => {
    expect(
      classifyToolLoopFollowUp({
        completed: false,
        turnsUsed: 22,
        filesWrittenCount: 0,
        rawOutput: '',
        role: 'fullstack-coder',
        hasHumanFeedback: false,
        hasLockedFiles: false,
        missingOnDiskCount: 1,
      }),
    ).toBe('fallback_single_shot_no_writes');

    expect(
      classifyToolLoopFollowUp({
        completed: false,
        turnsUsed: 0,
        filesWrittenCount: 0,
        rawOutput: '',
        role: 'fullstack-coder',
        hasHumanFeedback: false,
        hasLockedFiles: false,
        missingOnDiskCount: 1,
      }),
    ).toBe('fallback_no_tools');
  });

  it('parses OpenAI SSE, Anthropic SSE (including truncated tool JSON), and non-SSE JSON tool turn responses', async () => {
    const sseResponse = (events: string[]) =>
      new Response(events.join('\n\n') + '\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });

    // 1. OpenAI SSE with reasoning + 2 parallel fragmented tool_calls + usage
    const openAiLogs: string[] = [];
    const openAiRes = sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Planning edits... ' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'SUMMARY: ' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'updating two files' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.js",' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', type: 'function', function: { name: 'read_', arguments: '{"path":' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"hi"}' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, function: { name: 'file', arguments: '"b.js"}' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 45 } })}`,
      'data: [DONE]',
    ]);
    const parsedOpenAi = await parseToolTurnResponse(openAiRes, {
      isAnthropic: false,
      onLog: (chunk) => openAiLogs.push(chunk),
    });
    const openAiMsg = (parsedOpenAi.choices as Array<{ message: Record<string, unknown> }>)[0]!.message;
    expect(openAiMsg.content).toBe('SUMMARY: updating two files');
    expect('reasoning_content' in openAiMsg).toBe(false);
    expect(openAiMsg.tool_calls).toEqual([
      { id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.js","content":"hi"}' } },
      { id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path":"b.js"}' } },
    ]);
    expect(parsedOpenAi.usage).toEqual({ prompt_tokens: 120, completion_tokens: 45 });

    // 2. Anthropic SSE with thinking_delta (skipped), text_delta, valid tool_use, and truncated tool_use
    const anthropicRes = sseResponse([
      `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 200 } } })}`,
      `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Working' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'edit_file' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"a.js",' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"target":"x","replacement":"y"}' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'tu2', name: 'write_file' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"path":"big.js","content":"cut' } })}`,
      `data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 80 } })}`,
    ]);
    const parsedAnthropic = await parseToolTurnResponse(anthropicRes, { isAnthropic: true });
    expect(parsedAnthropic.content).toEqual([
      { type: 'text', text: 'Working' },
      { type: 'tool_use', id: 'tu1', name: 'edit_file', input: { path: 'a.js', target: 'x', replacement: 'y' } },
      { type: 'tool_use', id: 'tu2', name: '__truncated_args__', input: { tool: 'write_file' } },
    ]);
    expect(parsedAnthropic.usage).toEqual({ input_tokens: 200, output_tokens: 80 });

    // 3. Non-SSE JSON passthrough
    const jsonRes = new Response(JSON.stringify({ ok: true, choices: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    expect(await parseToolTurnResponse(jsonRes, { isAnthropic: false })).toEqual({ ok: true, choices: [] });
  });

  it('excludes redundant design-prototype.html from S2 architect, compact tool-loop, and promoted S4 snapshots without altering default snapshot behavior', () => {
    const ws = makeTempDir('ff-proto-exclude-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\nBuild a clean workspace app.\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'DESIGN.md'), '# Design\nPrimary brand token.\n', 'utf8');
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-prototype.html'),
      '<!doctype html><html><body><h1>PROTO_HTML_SENTINEL_MARKER</h1></body></html>',
      'utf8',
    );
    const baseCtx = {
      projectName: 'Demo',
      slug: 'demo',
      requirement: 'Build a clean workspace app.',
      iterationNo: 1,
      workspacePath: ws,
      profile: { targetType: 'web', commands: {} } as unknown as StackProfile,
    };

    // Direct buildWorkspaceContextSnapshot keeps prototype by default
    expect(buildWorkspaceContextSnapshot(ws)).toContain('PROTO_HTML_SENTINEL_MARKER');

    // S2 solution-architect excludes prototype HTML while preserving PRD & DESIGN.md
    const s2ArchPrompt = buildStagePrompt({ ...baseCtx, stageId: 'S2_ARCH_DB', role: 'solution-architect' }, { includeWorkspaceSnapshot: true });
    expect(s2ArchPrompt).not.toContain('PROTO_HTML_SENTINEL_MARKER');
    expect(s2ArchPrompt).toContain('Build a clean workspace app.');
    expect(s2ArchPrompt).toContain('Primary brand token.');

    // S4 compact (tool-use) always excludes prototype HTML
    const s4CompactPrompt = buildStagePrompt({ ...baseCtx, stageId: 'S4_BUILD_HEAL', role: 'fullstack-coder' }, { includeWorkspaceSnapshot: 'compact' });
    expect(s4CompactPrompt).not.toContain('PROTO_HTML_SENTINEL_MARKER');

    // S4 full single-shot STILL includes prototype HTML when NOT yet promoted on disk
    const s4UnpromotedPrompt = buildStagePrompt({ ...baseCtx, stageId: 'S4_BUILD_HEAL', role: 'fullstack-coder' }, { includeWorkspaceSnapshot: true });
    expect(s4UnpromotedPrompt).toContain('PROTO_HTML_SENTINEL_MARKER');

    // S4 full single-shot excludes prototype HTML once promoted (public/index.html or app/src/design/tokens.ts)
    fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'public/index.html'), '<!doctype html><html><body>promoted</body></html>', 'utf8');
    const s4PromotedPrompt = buildStagePrompt({ ...baseCtx, stageId: 'S4_BUILD_HEAL', role: 'fullstack-coder' }, { includeWorkspaceSnapshot: true });
    expect(s4PromotedPrompt).not.toContain('PROTO_HTML_SENTINEL_MARKER');
  });

  it('credits moved/extracted lines during GOD_FILE_MONOLITH splits without loosening non-split rewrites', () => {
    const makeExistingDiff = (rel: string, delCount: number, addCount: number) => [
      `diff --git a/${rel} b/${rel}`,
      `--- a/${rel}`,
      `+++ b/${rel}`,
      '@@ -1,1 +1,1 @@',
      ...Array.from({ length: delCount }, (_, i) => `-const old${i} = ${i};`),
      ...Array.from({ length: addCount }, (_, i) => `+import { part${i} } from './parts.js';`),
    ].join('\n');
    const makeNewDiff = (rel: string, addCount: number) => [
      `diff --git a/${rel} b/${rel}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${rel}`,
      '@@ -0,0 +1,1 @@',
      ...Array.from({ length: addCount }, (_, i) => `+export const n${i} = ${i};`),
    ].join('\n');

    // 2 existing files (600 deleted + 0 added) + 4 new files (1237 added) = 1837 raw diff lines
    // Net unique lines when crediting moved lines (min(600, 1237) = 600) => 1237 <= 1600
    const splitDiff = [
      makeExistingDiff('backend/src/api.mjs', 400, 0),
      makeExistingDiff('backend/src/service.mjs', 200, 0),
      makeNewDiff('backend/src/router.mjs', 310),
      makeNewDiff('backend/src/ledger.mjs', 310),
      makeNewDiff('backend/src/orders.mjs', 310),
      makeNewDiff('backend/src/reconcile.mjs', 307),
    ].join('\n');

    const blast = measureDiffBlastRadius(splitDiff);
    expect(blast.linesChanged).toBe(1837);
    expect(blast.deletedExistingLines).toBe(600);
    expect(blast.createdNewLines).toBe(1237);

    const guard = new RepairLoopGuard('init', { maxFilesPerRepair: 8, maxLinesPerRepair: 800 });
    expect(guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L1_STATIC',
      nextLayer: 'L2_TEST',
      nextError: 'test err',
      rootCause: 'split monolith',
      gitDiff: splitDiff,
      postStateHash: 'h-split-ok',
      allowModularRefactorSplit: true,
    }).verdict).toBe('continue');

    // Without allowModularRefactorSplit, 1837 lines STILL triggers stop_blast_radius
    expect(guard.evaluateAttempt({
      attemptNo: 2,
      previousLayer: 'L2_TEST',
      nextLayer: 'L2_TEST',
      nextError: 'test err',
      rootCause: 'non-split huge diff',
      gitDiff: splitDiff,
      postStateHash: 'h-non-split',
      allowModularRefactorSplit: false,
    }).verdict).toBe('stop_blast_radius');

    // Pure rewrite without new files (createdNewFiles === 0) gets ZERO moved-line credit
    const pureRewriteDiff = [
      makeExistingDiff('backend/src/api.mjs', 950, 950),
    ].join('\n');
    expect(guard.evaluateAttempt({
      attemptNo: 3,
      previousLayer: 'L1_STATIC',
      nextLayer: 'L2_TEST',
      nextError: 'test err',
      rootCause: 'pure rewrite',
      gitDiff: pureRewriteDiff,
      postStateHash: 'h-pure-rewrite',
      allowModularRefactorSplit: true,
    }).verdict).toBe('stop_blast_radius');
  });

  it('prioritizes keep-baseline approve option when GATE_LOOP_GUARD preserved forward progress', () => {
    const preserved = buildSmartEscalationOptions({
      gateKey: 'GATE_LOOP_GUARD',
      stageId: 'S4_BUILD_HEAL',
      title: '防死循环引擎已提前熔断 (stop_blast_radius)',
      description: '单次修复改动爆炸半径超标；但本次修复已消除 L1_STATIC 层报错且未破坏测试锁，已保留该推进基线——点击「保留推进基线，放宽限制并继续校验」即可直接衔接后续校验。',
    });
    expect(preserved[0]?.id).toBe('override-continue');
    expect(preserved[0]?.action).toBe('approve');
    expect(preserved[0]?.recommended).toBe(true);
    expect(preserved[0]?.label).toBe('保留推进基线，放宽限制并继续校验');
    expect(preserved.find((o) => o.id === 'pivot-arch')?.recommended).toBeFalsy();

    const reverted = buildSmartEscalationOptions({
      gateKey: 'GATE_LOOP_GUARD',
      stageId: 'S4_BUILD_HEAL',
      title: '防死循环引擎已提前熔断 (stop_blast_radius)',
      description: '单次修复改动爆炸半径超标，已拦截回滚防止补丁膨胀破坏架构。',
    });
    expect(reverted[0]?.id).toBe('pivot-arch');
    expect(reverted[0]?.recommended).toBe(true);
  });

  it('switches to thinking disabled (none) when recovering from empty-body reasoning exhaustion', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    let reqIdx = 0;
    const srv = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      reqIdx += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (reqIdx === 1) {
        res.end([
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'long reasoning consuming all tokens...' } }] })}`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}`,
          'data: [DONE]',
          '',
        ].join('\n\n'));
      } else {
        res.end([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'SUMMARY: recovered cleanly' } }] })}`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}`,
          'data: [DONE]',
          '',
        ].join('\n\n'));
      }
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const result = await callLlmProvider({
        runnerId: 'test-ark',
        provider: 'openai',
        apiKey: 'dummy',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'ark-code-latest',
        system: 'sys',
        user: 'write code',
        reasoningEffort: 'low',
      });
      expect(result.text).toContain('SUMMARY: recovered cleanly');
      expect(capturedBodies.length).toBe(2);
      expect(capturedBodies[0]!.reasoning_effort).toBe('low');
      expect(capturedBodies[1]!.thinking).toEqual({ type: 'disabled' });
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('detects concrete Expo RN workspaces instead of misfiring FLUTTER_ARCHITECTURE_AND_SECURITY while preserving real Flutter detection', async () => {
    const expoWs = makeTempDir('ff-expo-detect-');
    fs.mkdirSync(path.join(expoWs, 'app'), { recursive: true });
    fs.writeFileSync(path.join(expoWs, 'app/package.json'), JSON.stringify({ dependencies: { expo: '~52.0.0', 'react-native': '0.76.5' } }), 'utf8');
    fs.writeFileSync(path.join(expoWs, 'app/App.tsx'), 'export default function App() { return null; }\n', 'utf8');
    const expoPlan = resolveVerificationPlan(expoWs, {
      targetType: 'mobile',
      requirement: '虚拟币交易平台 App，含 Flutter 对比说明',
    });
    expect(expoPlan.frontendFramework).toBe('expo-rn');
    const expoChecks = await runMobileAndHybridVerification(expoWs, null, { plan: expoPlan });
    expect(expoChecks.some((c) => c.id === 'FLUTTER_ARCHITECTURE_AND_SECURITY')).toBe(false);

    const flutterWs = makeTempDir('ff-flutter-detect-');
    fs.mkdirSync(path.join(flutterWs, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(flutterWs, 'pubspec.yaml'), 'name: crypto_app\n', 'utf8');
    fs.writeFileSync(path.join(flutterWs, 'lib/main.dart'), 'void main() {}\n', 'utf8');
    const flutterPlan = resolveVerificationPlan(flutterWs, {
      targetType: 'mobile',
      requirement: '虚拟币交易平台 App',
    });
    expect(flutterPlan.frontendFramework).toBe('flutter-mobile');
    const flutterChecks = await runMobileAndHybridVerification(flutterWs, null, { plan: flutterPlan });
    expect(flutterChecks.some((c) => c.id === 'FLUTTER_ARCHITECTURE_AND_SECURITY')).toBe(true);
  });

  it('prevents 3-turn amnesia compaction, enforces 6-turn readCache + READ_BUDGET_EXHAUSTED, and preloads mobile-expo scaffolds with scenario schema', async () => {
    // 1. compactToolLoopMessages with minTotalChars preserves old read outputs while stripping reasoning & write_file echo
    const toolBody = 'x'.repeat(800);
    const msgs: Array<Record<string, unknown>> = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'init' },
      {
        role: 'assistant',
        reasoning_content: 'long thought',
        tool_calls: [{ id: 'w1', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.js', content: 'y'.repeat(500) }) } }],
      },
      { role: 'tool', tool_call_id: 'w1', content: toolBody },
      { role: 'assistant', content: 't2' },
      { role: 'assistant', content: 't3' },
      { role: 'assistant', content: 't4' },
    ];
    compactToolLoopMessages(msgs, { isAnthropic: false, keepRecentTurns: 2, minTotalChars: 140_000 });
    expect('reasoning_content' in msgs[2]!).toBe(false);
    expect(String((msgs[2]!.tool_calls as Array<{ function: { arguments: string } }>)[0]!.function.arguments)).toContain('compacted earlier write_file body');
    // Old tool output stays intact below 140k chars
    expect(msgs[3]!.content).toBe(toolBody);
    // Once total chars exceed threshold, old tool output IS compacted
    compactToolLoopMessages(msgs, { isAnthropic: false, keepRecentTurns: 2, minTotalChars: 100 });
    expect(String(msgs[3]!.content)).toContain('[compacted earlier tool output');

    // 2. readCacheWindowTurns: 6 deduplicates across turns 1-6, and blockExploratoryTools blocks list_files/search_code but allows write_file
    const ws = makeTempDir('ff-s3-readbudget-');
    fs.mkdirSync(path.join(ws, 'backend/src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'app'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'backend/src/api.mjs'), 'export function createMobileApiServer() {}\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'backend/src/store.mjs'), 'export function openMobileDb() {}\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'app/App.tsx'), 'export default function App() { return null; }\n', 'utf8');

    const readCache = new Map<string, { turn: number; mtimeMs: number; linesCount: number }>();
    const filesWritten = new Set<string>();
    const skippedReadonlyFiles = new Set<string>();
    const ctx = { lockedFiles: new Set<string>(), filesWritten, skippedReadonlyFiles, readCache, readCacheWindowTurns: 6 };

    const firstRead = await executeWorkspaceTool(ws, 'read_file', { path: 'backend/src/api.mjs' }, { ...ctx, currentTurn: 1 });
    expect(firstRead).toContain('createMobileApiServer');
    const cachedTurn6 = await executeWorkspaceTool(ws, 'read_file', { path: 'backend/src/api.mjs' }, { ...ctx, currentTurn: 6 });
    expect(cachedTurn6.startsWith('CACHED:')).toBe(true);

    const blockedList = await executeWorkspaceTool(ws, 'list_files', {}, { ...ctx, currentTurn: 10, blockExploratoryTools: true });
    expect(blockedList).toContain('READ_BUDGET_EXHAUSTED');
    const blockedSearch = await executeWorkspaceTool(ws, 'search_code', { query: 'createMobileApiServer' }, { ...ctx, currentTurn: 10, blockExploratoryTools: true });
    expect(blockedSearch).toContain('READ_BUDGET_EXHAUSTED');
    const allowedWrite = await executeWorkspaceTool(ws, 'write_file', { path: 'tests/ok.mjs', content: '// ok\n' }, { ...ctx, currentTurn: 10, blockExploratoryTools: true });
    expect(allowedWrite).toContain('OK: created tests/ok.mjs');

    // 3. S3 compact prompt on mobile-expo preloads backend/src/api.mjs, store.mjs, app/App.tsx & exact acceptance-scenarios schema
    const prompt = buildStagePrompt(
      {
        stageId: 'S3_TASKS_TESTS',
        role: 'qa-engineer',
        projectName: 'BTC Desk',
        slug: 'btc-desk',
        requirement: 'BTC mobile trading app',
        iterationNo: 1,
        workspacePath: ws,
        profile: { targetType: 'mobile', commands: {} } as unknown as StackProfile,
      },
      { includeWorkspaceSnapshot: 'compact' },
    );
    expect(prompt).toContain('EXACT `.pipeline/acceptance-scenarios.json` SCHEMA');
    expect(prompt).toContain('"version": 1');
    expect(prompt).toContain('backend/src/api.mjs');
    expect(prompt).toContain('backend/src/store.mjs');
    expect(prompt).toContain('app/App.tsx');
  });

  it('accepts nested set_viewport and goto.url aliases, validates JSON via run_check, and rejects bad scenarios on write/edit', async () => {
    const nestedValid = JSON.stringify({
      version: 1,
      scenarios: [
        {
          id: 'AC-26-mobile',
          kind: 'browser',
          steps: [
            { action: 'set_viewport', viewport: { width: 390, height: 844, isMobile: true } },
            { action: 'goto', url: '/' },
            { action: 'assert_visible', selector: 'text=BTC' },
          ],
        },
        {
          id: 'AC-27-flat',
          kind: 'browser',
          steps: [
            { action: 'set_viewport', width: 1280, height: 720 },
            { action: 'goto', path: '/' },
          ],
        },
      ],
    }, null, 2);
    expect(validateAcceptanceScenariosContent(nestedValid)).toEqual([]);

    const badViewport = JSON.stringify({
      version: 1,
      scenarios: [
        { id: 'bad-vp', kind: 'browser', steps: [{ action: 'set_viewport', viewport: { width: 0, height: 844 } }] },
      ],
    });
    expect(validateAcceptanceScenariosContent(badViewport).join('\n')).toContain('set_viewport 需要正数 width 和 height');

    const ws = makeTempDir('ff-scen-tool-');
    const ctx = { lockedFiles: new Set<string>(), filesWritten: new Set<string>(), skippedReadonlyFiles: new Set<string>() };

    // write_file rejects invalid schema without creating corrupt file
    const badWrite = await executeWorkspaceTool(ws, 'write_file', { path: '.pipeline/acceptance-scenarios.json', content: badViewport }, ctx);
    expect(badWrite).toContain('ERROR:');
    expect(badWrite).toContain('ACCEPTANCE_SCENARIO_SCHEMA_ERROR');
    expect(fs.existsSync(path.join(ws, '.pipeline/acceptance-scenarios.json'))).toBe(false);

    // Valid write succeeds and run_check({ kind: 'syntax', path: '...json' }) validates cleanly instead of node --check
    const okWrite = await executeWorkspaceTool(ws, 'write_file', { path: '.pipeline/acceptance-scenarios.json', content: nestedValid }, ctx);
    expect(okWrite).toContain('OK: created');
    const chk = await executeWorkspaceTool(ws, 'run_check', { kind: 'syntax', path: '.pipeline/acceptance-scenarios.json' }, ctx);
    expect(chk).toContain('OK (exit 0)');
    expect(chk).toContain('acceptance-scenarios schema');

    // edit_file rejects introducing bad viewport and leaves original valid file intact
    const badEdit = await executeWorkspaceTool(ws, 'edit_file', { path: '.pipeline/acceptance-scenarios.json', target: '"width": 390', replacement: '"width": 0' }, ctx);
    expect(badEdit).toContain('ERROR:');
    expect(badEdit).toContain('ACCEPTANCE_SCENARIO_SCHEMA_ERROR');
    expect(fs.readFileSync(path.join(ws, '.pipeline/acceptance-scenarios.json'), 'utf8')).toContain('"width": 390');
  });

  it('threads design-tokens.css into mobile contract & reviewer, orders S4 slices topologically, gates mobile readiness, and blocks >550L monolith writes', async () => {
    // 1. Mobile prototype contract + adversarial reviewer read .pipeline/design-tokens.css instead of defaulting to #07130f
    const ws = makeTempDir('ff-s5-rootcauses-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.maestro'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'app/src/components'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'app/src/design'), { recursive: true });

    const protoHtml = '<!doctype html><html><head><link rel="stylesheet" href="design-tokens.css"></head><body><nav class="tabbar"><button data-tab="markets">行情</button><button data-tab="trade">交易</button></nav></body></html>';
    const tokensCss = ':root { --ff-color-bg: #f4efe6; --ff-color-surface: #fbf8f2; --ff-color-primary: #c84b31; --ff-color-ink: #1c1917; }';
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), protoHtml, 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/design-tokens.css'), tokensCss, 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/02-spec.md'), '# Spec\nLegacy note.\n', 'utf8');

    const contract = extractApprovedPrototypeContract(protoHtml, {
      terminalFormFactor: 'mobile-cross',
      rawTokensCss: tokensCss,
    });
    expect(contract).toContain('bg=#f4efe6');
    expect(contract).toContain('primary=#c84b31');
    expect(contract).not.toContain('bg=#07130f');

    const s4Prompt = buildStagePrompt({
      stageId: 'S4_BUILD_HEAL',
      role: 'fullstack-coder',
      projectName: 'BTC Desk',
      slug: 'btc-desk',
      requirement: '移动端 BTC 交易 App',
      iterationNo: 1,
      workspacePath: ws,
      profile: { targetType: 'mobile', commands: {} } as unknown as StackProfile,
    });
    expect(s4Prompt).toContain('bg=#f4efe6');
    expect(s4Prompt).toContain('primary=#c84b31');

    const revPrompt = buildAdversarialReviewPrompt(ws);
    expect(revPrompt).toContain('APPROVED DESIGN TOKENS (.pipeline/design-tokens.css');
    expect(revPrompt).toContain('#f4efe6');

    // 2. Topological slice ordering moves database & backend before mobile/frontend/integration
    const reordered = orderSlicesByDependencyTier([
      { id: 'SLICE-1', scope: 'mobile' },
      { id: 'SLICE-2', scope: 'backend' },
      { id: 'SLICE-3', scope: 'database' },
      { id: 'SLICE-4', scope: 'integration' },
    ]);
    expect(reordered.map((s) => s.id)).toEqual(['SLICE-3', 'SLICE-2', 'SLICE-1', 'SLICE-4']);

    // 3. S4 mobile readiness catches unreplaced RecordCard scaffold & missing Maestro testIDs, and passes once implemented
    fs.writeFileSync(
      path.join(ws, 'app/app.json'),
      JSON.stringify({ expo: { name: 'BTC', slug: 'btc', version: '1.0.0', platforms: ['ios', 'android'], ios: { bundleIdentifier: 'com.ff.btc' }, android: { package: 'com.ff.btc' } } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws, 'app/eas.json'),
      JSON.stringify({ build: { preview: {}, production: {} } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws, '.maestro/offline-resilience.yaml'),
      'appId: com.ff.btc\n---\n- launchApp\n- assertVisible:\n    id: "offline-banner"\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws, 'app/App.tsx'),
      "import { RecordCard } from './src/components/RecordCard';\nimport { useRecordsStore } from './src/state';\nexport default function App() { return null; }\n",
      'utf8',
    );
    const unready = await inspectS4MobileClientReadiness(ws);
    expect(unready.some((e) => e.includes('MOBILE_SCAFFOLD_UNIMPLEMENTED'))).toBe(true);
    expect(unready.some((e) => e.includes('MOBILE_MAESTRO_TESTID_SYNC') && e.includes('offline-banner'))).toBe(true);

    fs.writeFileSync(
      path.join(ws, 'app/App.tsx'),
      "import React from 'react';\nimport { SafeAreaView, View, Text } from 'react-native';\nexport default function App() { return <SafeAreaView style={{ backgroundColor: '#f4efe6' }}><View testID=\"offline-banner\"><Text style={{ color: '#c84b31' }}>行情 交易</Text></View></SafeAreaView>; }\n",
      'utf8',
    );
    const ready = await inspectS4MobileClientReadiness(ws);
    expect(ready).toEqual([]);

    // 4. Write-time GOD_FILE_MONOLITH guard blocks 568-line source file while exempting tests & platform-generated icons
    const monolith568 = Array.from({ length: 568 }, (_, i) => `export const line_${i} = ${i};`).join('\n');
    expect(validateFileWriteIntegrity(ws, 'app/App.tsx', monolith568)).toContain('GOD_FILE_MONOLITH');
    expect(validateFileWriteIntegrity(ws, 'tests/acceptance.test.mjs', monolith568)).toBeNull();
    expect(validateFileWriteIntegrity(ws, 'app/src/design/PrototypeIcons.tsx', monolith568)).toBeNull();

    // 5. Read-budget exhaustion blocks redundant run_check and late read_file when 0 files written
    const toolCtx = { lockedFiles: new Set<string>(), filesWritten: new Set<string>(), skippedReadonlyFiles: new Set<string>() };
    const blockedCheck = await executeWorkspaceTool(ws, 'run_check', { kind: 'test' }, { ...toolCtx, blockExploratoryTools: true });
    expect(blockedCheck).toContain('READ_BUDGET_EXHAUSTED');
    const blockedLateRead = await executeWorkspaceTool(ws, 'read_file', { path: 'app/App.tsx' }, { ...toolCtx, blockAllReadsBeforeFirstWrite: true });
    expect(blockedLateRead).toContain('READ_BUDGET_EXHAUSTED');
  });

  it('enforces S3 qa-engineer write boundary, pre-lock AC coverage check, unified CN pricing, edit_file compaction, and stage_runs usage tracking', async () => {
    const ws = makeTempDir('ff-s3-scope-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

    // 1. S3 qa-engineer write scope blocks business code (src/, app/, public/) and allows test/contract files
    expect(isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: 'src/finance.mjs' }).allowed).toBe(false);
    expect(isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: 'app/App.tsx' }).allowed).toBe(false);
    expect(isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: '.pipeline/03-tasks.json' }).allowed).toBe(true);
    expect(isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: '.pipeline/acceptance-scenarios.json' }).allowed).toBe(true);
    expect(isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: 'tests/acceptance.test.mjs' }).allowed).toBe(true);
    expect(isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: '.maestro/smoke-flow.yaml' }).allowed).toBe(true);

    // QA Arbitration strict allowedWritePaths
    expect(
      isRoleWritePathAllowed({
        role: 'qa-engineer',
        stageId: 'S5_STAGE_VERIFY',
        relPath: 'tests/acceptance.test.mjs',
        allowedWritePaths: ['tests/acceptance.test.mjs'],
      }).allowed,
    ).toBe(true);
    expect(
      isRoleWritePathAllowed({
        role: 'qa-engineer',
        stageId: 'S5_STAGE_VERIFY',
        relPath: '.pipeline/03-tasks.json',
        allowedWritePaths: ['tests/acceptance.test.mjs'],
      }).allowed,
    ).toBe(false);

    const blockedWrite = await executeWorkspaceTool(
      ws,
      'write_file',
      { path: 'src/finance.mjs', content: 'export const fee = 0;\n' },
      {
        lockedFiles: new Set(),
        isWritePathAllowed: (rel) => isRoleWritePathAllowed({ role: 'qa-engineer', stageId: 'S3_TASKS_TESTS', relPath: rel }),
        filesWritten: new Set(),
        skippedReadonlyFiles: new Set(),
      },
    );
    expect(blockedWrite).toContain('ROLE_WRITE_SCOPE');
    expect(fs.existsSync(path.join(ws, 'src/finance.mjs'))).toBe(false);

    // 2. Pre-lock AC traceability detects uncovered spec ACs before test lock
    fs.writeFileSync(path.join(ws, '.pipeline/02-spec.md'), '# Spec\n- AC-1: Health\n- AC-2: Order\n- AC-3: Wallet\n', 'utf8');
    fs.writeFileSync(
      path.join(ws, '.pipeline/03-tasks.json'),
      JSON.stringify({ tasks: [{ id: 'SLICE-1', title: 'Core', scope: 'backend', description: 'core', acceptanceCriteria: ['AC-1'], testFiles: ['tests/acceptance.test.mjs'] }] }),
      'utf8',
    );
    fs.writeFileSync(path.join(ws, 'tests/acceptance.test.mjs'), "import test from 'node:test';\ntest('AC-1: health', () => {});\n", 'utf8');
    const ac1 = checkAcTraceability(ws, undefined, false);
    expect(ac1.missingAcIds).toEqual(['AC-2', 'AC-3']);

    // 3. Unified domestic CN pricing applies $0.35 / $1.40 across both Anthropic-compatible and OpenAI-compatible domestic endpoints
    expect(resolveTokenPricingPerMillion({ protocol: 'anthropic', baseUrl: 'https://ark.cn-beijing.volces.com/api/coding', model: 'ark-code-latest' })).toEqual([0.35, 1.4]);
    expect(resolveTokenPricingPerMillion({ protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' })).toEqual([0.35, 1.4]);
    expect(resolveTokenPricingPerMillion({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' })).toEqual([3, 15]);

    // 4. compactToolLoopMessages also compacts older edit_file hunks outside keepRecentTurns
    const bigHunk = 'const line = 1234567890;\n'.repeat(25);
    const msgs: Array<Record<string, unknown>> = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'prompt' },
      { role: 'assistant', tool_calls: [{ id: '1', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/a.js', target: bigHunk, replacement: bigHunk }) } }] },
      { role: 'tool', tool_call_id: '1', content: 'OK: src/a.js' },
      { role: 'assistant', tool_calls: [{ id: '2', function: { name: 'read_file', arguments: '{"path":"src/a.js"}' } }] },
      { role: 'tool', tool_call_id: '2', content: 'ok' },
      { role: 'assistant', tool_calls: [{ id: '3', function: { name: 'run_check', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: '3', content: 'ok' },
    ];
    expect(compactToolLoopMessages(msgs, { isAnthropic: false, keepRecentTurns: 2 })).toBeGreaterThan(0);
    expect(JSON.stringify(msgs[2])).toContain('[compacted earlier edit_file target');

    // 5. describeObjective formats S5 QA arbitration accurately & stage_runs records per-stage usage
    expect(
      describeObjective({
        role: 'qa-engineer',
        stageId: 'S5_STAGE_VERIFY',
        projectName: 'BTC',
        slug: 'btc',
        requirement: 'BTC',
        iterationNo: 1,
        profile: { id: 'web-fullstack', targetType: 'web' } as StackProfile,
        workspacePath: ws,
      }),
    ).toContain('独立 QA 测试契约仲裁');

    const db = new ForgeFlowDB(':memory:');
    const now = new Date().toISOString();
    db.insertProject({
      id: 'p1', name: 'P', slug: 'p', requirement: 'r', requestedProfileId: 'auto', resolvedProfileId: 'web-fullstack',
      stackPreferences: null, workspacePath: ws, runnerId: 'builtin', sandboxMode: 'host', sandboxImage: null,
      customCommands: null, designMode: 'auto', designCreativity: 50, webhookUrl: null, repoUrl: null,
      gitDeliveryMode: 'direct-push', canaryEnabled: false, freezeWindows: null, mobileTestTarget: 'auto',
      mobileDeviceEndpoint: null, mobileStrictRealDevice: false, verificationPolicy: null, deployTarget: 'local-sandbox',
      deployEndpoint: null, appStartCommand: null, appHealthPath: null, productionUrl: null,
      autoRollbackOnIncident: true, autoHotfixOnIncident: false, createdBy: 'local', maxRepairAttempts: 3,
      maxBudgetUsd: 5, requirePrdGate: false, requireGate1: false, requireTestGate: false, requireGate2: false,
      status: 'running', latestRunId: 'r1', createdAt: now, updatedAt: now,
    });
    db.insertRun({
      id: 'r1', projectId: 'p1', iterationNo: 1, changeRequest: null, triggeredBy: 'local', status: 'running',
      currentStage: 'S3_TASKS_TESTS', maxRepairAttempts: 3, maxBudgetUsd: 5, inputTokens: 0, outputTokens: 0,
      estimatedCostUsd: 0, durationMs: 0, releaseTag: null, branchName: null, prUrl: null, errorMessage: null,
      startedAt: now, finishedAt: null,
    });
    db.upsertStageRun({
      id: 'sr1', runId: 'r1', stageId: 'S3_TASKS_TESTS', status: 'running',
      summary: null, commitSha: null, artifactFiles: [], startedAt: now, finishedAt: null,
    });
    db.addStageRunUsage('r1', 'S3_TASKS_TESTS', { inputTokens: 12000, outputTokens: 1500, estimatedCostUsd: 0.0063 });
    const sr = db.listStageRuns('r1')[0]!;
    expect(sr.inputTokens).toBe(12000);
    expect(sr.outputTokens).toBe(1500);
    expect(sr.estimatedCostUsd).toBeCloseTo(0.0063, 4);
  });

  it('preserves agent summaries over intermediate TDD self-checks and shows category titles on single-check S5 verifier cards', () => {
    // 1. Completed coding agent turn with intermediate failed self-check displays Chinese summary instead of "发现 1 项未通过"
    const completedAgentLog = [
      '▶ 任务目标：实现开发切片 [SLICE-1: 交易撮合]',
      '  ↳ 模型引擎：ark-code-latest（火山方舟 · Agent Plan · 已载入核心契约 32.0 KB（按需工具读取））',
      '$ npm run test',
      '⚠ 命令校验未通过：AC-7 expected 201 got 404',
      '✎ 已修改文件：src/server.mjs（+24 / -3 行 · 共 180 行）',
      '$ node --test --test-name-pattern "AC-7" tests/acceptance.test.mjs',
      '✓ 命令校验通过',
      '📋 方案摘要：已完成 SLICE-1 交易撮合接口与幂等校验实现',
      '✓ 阶段生成完成（耗时 42.0s · 8 轮工具协作 · Token 85000 in / 4200 out · $0.0356）',
    ].join('\n');
    const parsedAgent = parseActivityLog(completedAgentLog);
    expect(summarizeParsedActivity(parsedAgent, false)).toBe('已完成 SLICE-1 交易撮合接口与幂等校验实现');

    // 2. Equivalent full-suite commands (npm run test -> node --test tests/acceptance.test.mjs) reconcile to passed
    const reconciledLog = [
      '$ npm run test',
      '⚠ 命令校验未通过：1 failing',
      '$ node --test tests/acceptance.test.mjs',
      '✓ 命令校验通过',
    ].join('\n');
    const parsedReconciled = parseActivityLog(reconciledLog);
    expect(parsedReconciled.checks).toHaveLength(1);
    expect(parsedReconciled.checks[0]?.passed).toBe(true);

    // 3. Single-check S5 verifier cards show explicit [质量评分卡] / [独立对抗式审查] subject instead of "1/1 项校验全部通过"
    const s5PassCard = parseActivityLog('✓ [质量评分卡] 综合 100/100（代码 100 · AC覆盖 100% · 阻塞项 0）\n');
    expect(summarizeParsedActivity(s5PassCard, false)).toBe('[质量评分卡] 综合 100/100（代码 100 · AC覆盖 100% · 阻塞项 0）');

    const s5FailCard = parseActivityLog('✕ [独立对抗式审查] 发现 1 项阻塞级逻辑缺陷：订单未校验余额下限\n');
    expect(summarizeParsedActivity(s5FailCard, false)).toBe('[独立对抗式审查] 发现 1 项阻塞级逻辑缺陷：订单未校验余额下限');
  });
});
