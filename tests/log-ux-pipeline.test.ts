import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractSalientErrorExcerpt } from '../src/core/anti-loop.js';
import { loadAcceptanceScenarios, runAcceptanceScenarios } from '../src/core/acceptance-runner.js';
import { ForgeFlowDB } from '../src/core/db.js';
import { PipelineOrchestrator } from '../src/core/orchestrator.js';
import { inspectReadonlyKitTestDeadlocks, stripFailingReadonlyKitAssertions } from '../src/core/orchestration/stage-contracts.js';
import { WorkspaceLogStore } from '../src/core/orchestration/workspace-logs.js';
import { buildUiKitJs } from '../src/core/profiles/kits/ui-kit-runtime.js';
import { getProfileById } from '../src/core/profiles/registry.js';
import { auditSqliteQueryPlans } from '../src/core/qa/sqlite-query-plan-audit.js';
import { buildStagePrompt } from '../src/core/runners/cli-runner.js';
import { LiveStreamLogBuffer } from '../src/core/runners/llm-transport.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import { clipCommandOutputPreservingHeadAndTail, extractToolCheckFailureReason } from '../src/core/runners/tool-agent-loop.js';
import type { RunRecord, StageId } from '../src/core/types.js';
import { parseActivityLog, summarizeParsedActivity } from '../web/src/lib/log-parser.js';
import { formatLogSourceLabel, normalizeLogText, stripBenignRuntimeWarnings } from '../web/src/lib/workspace-helpers.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Pipeline Log UX Optimization', () => {
  it('prevents empty ROOT_CAUSE from capturing <<<FILE:...>>> and filters trivial meta-thoughts', () => {
    const chunks: string[] = [];
    const buf = new LiveStreamLogBuffer((chunk) => chunks.push(chunk));

    buf.pushReasoning('We need output files only.\n');
    buf.pushReasoning('We need need produce two files.\n');
    buf.pushReasoning('Work on the market panel toolbar is now in progress across breakpoints.\n');
    buf.pushContent('SUMMARY: 完成全栈核心功能\nROOT_CAUSE:\n<<<FILE: .pipeline/stack.json>>>\n{}\n<<<END_FILE>>>\n');
    buf.flush();

    const text = chunks.join('');
    expect(text).not.toContain('We need output files only');
    expect(text).not.toContain('We need need produce two files');
    expect(text).toContain('Work on the market panel toolbar is now in progress across breakpoints');
    expect(text).toContain('📋 方案摘要：完成全栈核心功能');
    expect(text).not.toContain('🔍 根因诊断：<<<FILE');
  });

  it('ignores legacy bogus ROOT_CAUSE, parses S5 verifier checks & TAP output, and keeps failure diagnostics', () => {
    const raw = [
      '▶ 任务目标：S5 全维度验收',
      '🔍 根因诊断：<<<FILE: .pipeline/stack.json>>>',
      '── [1/3 安全第一要务] 启动动态渗透 (DAST) 与领域/终端安全红线验收 ──',
      '✓ [安全] HTTP 安全响应头防御检查 (12.4ms) — 已启用 X-Content-Type-Options: nosniff',
      '✕ [安全] 目录穿越拦截 (8.1ms) — 返回 HTTP 200',
      '🔒 已锁定 3 个验收测试与业务剧本文件（SHA-256 防篡改保护已生效）',
    ].join('\n');

    const parsed = parseActivityLog(raw);
    expect(parsed.rootCause).toBeNull();
    expect(parsed.milestones.length).toBe(2);
    expect(parsed.checks).toHaveLength(2);
    expect(parsed.checks[0]).toMatchObject({ passed: true, category: '安全', title: 'HTTP 安全响应头防御检查', duration: '12.4ms' });
    expect(parsed.checks[1]).toMatchObject({ passed: false, category: '安全', title: '目录穿越拦截', detail: '返回 HTTP 200' });
    expect(summarizeParsedActivity(parsed, false)).toBe('目录穿越拦截：返回 HTTP 200');

    const tapRaw = [
      '$ node --test tests/acceptance.test.mjs',
      'TAP version 13',
      '    # Subtest: AC-1: 列表加载正常',
      '    ok 1 - AC-1: 列表加载正常',
      '      ---',
      '      duration_ms: 4.5',
      "      type: 'test'",
      '      ...',
      '    not ok 2 - AC-2: 负数转账必须返回 400',
      '      ---',
      '      duration_ms: 7.2',
      '      expected: 400',
      '      actual: 200',
      '      error: status mismatch',
      '      ...',
      '1..1',
      '# tests 2',
      '# pass 1',
      '# fail 1',
    ].join('\n');

    const tapParsed = parseActivityLog(tapRaw);
    expect(tapParsed.command).toBe('node --test tests/acceptance.test.mjs');
    expect(tapParsed.checks).toHaveLength(2);
    expect(tapParsed.checks[0]).toMatchObject({ passed: true, title: 'AC-1: 列表加载正常', duration: '4.5ms' });
    expect(tapParsed.checks[1]).toMatchObject({ passed: false, title: 'AC-2: 负数转账必须返回 400', duration: '7.2ms' });
    expect(tapParsed.terminalLines.some((l) => l.includes('expected: 400'))).toBe(true);
    expect(tapParsed.terminalLines.some((l) => l.includes("type: 'test'"))).toBe(false);
    expect(tapParsed.terminalLines.some((l) => l.startsWith('TAP version'))).toBe(false);
  });

  it('strips benign Node SQLite ExperimentalWarning noise and formats human-readable source labels', () => {
    const noisy = [
      '(node:27232) ExperimentalWarning: SQLite is an experimental feature and might change at any time',
      '(Use `node --trace-warnings ...` to show where the warning was created)',
      '[mobile-contract-e2e] PASSED',
    ].join('\n');
    expect(stripBenignRuntimeWarnings(noisy).trim()).toBe('[mobile-contract-e2e] PASSED');
    expect(normalizeLogText(noisy).trim()).toBe('[mobile-contract-e2e] PASSED');

    expect(formatLogSourceLabel('api-cn:release-verifier')).toBe('AI 预发与发布核验官');
    expect(formatLogSourceLabel('verifier:s5')).toBe('S5 全维度实战验收引擎');
    expect(formatLogSourceLabel('verifier:s2')).toBe('S2 设计原型无头浏览器实测');
    expect(formatLogSourceLabel('cmd:acceptance-test')).toBe('锁定 AC 验收测试套件');
    expect(formatLogSourceLabel('cmd:healthcheck')).toBe('生产健康探针核验');
    expect(formatLogSourceLabel('system:pipeline')).toBe('流水线进度与里程碑');
  });

  it('prevents read-only built-in kit deadlocks across ui-kit, S2 prompts, S3 pre-lock guards, and TAP excerpts', () => {
    const kitJs = buildUiKitJs();
    expect(kitJs).toContain("svg.setAttribute('focusable', 'false')");

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-kit-deadlock-'));
    tmpDirs.push(ws);
    fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'public/ui-kit.js'), kitJs, 'utf8');

    const badTestRel = 'tests/acceptance.test.mjs';
    fs.writeFileSync(
      path.join(ws, badTestRel),
      [
        "import assert from 'node:assert/strict';",
        "const kit = read('public/ui-kit.js');",
        'assert.match(kit, /replaceWith\\(svg\\)/);',
        'assert.match(kit, /nonexistent_readonly_attr_xyz/);',
      ].join('\n'),
      'utf8'
    );

    const safeTestRel = 'tests/http-smoke.test.mjs';
    fs.writeFileSync(
      path.join(ws, safeTestRel),
      [
        "const res = await fetch(`${base}/ui-kit.js`);",
        "assert.match(html, /ui-kit\\.js/);",
      ].join('\n'),
      'utf8'
    );

    const findings = inspectReadonlyKitTestDeadlocks(ws, [badTestRel, safeTestRel]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('[READONLY_KIT_DEADLOCK]');
    expect(findings[0]).toContain('public/ui-kit.js');

    const pruned = stripFailingReadonlyKitAssertions(ws, [badTestRel, safeTestRel]);
    expect(pruned).toEqual([badTestRel]);
    const healedCode = fs.readFileSync(path.join(ws, badTestRel), 'utf8');
    expect(healedCode).toContain('assert.match(kit, /replaceWith\\(svg\\)/);');
    expect(healedCode).toContain('// [auto-pruned impossible assertion on read-only platform kit] assert.match(kit, /nonexistent_readonly_attr_xyz/);');

    const tapError = [
      '# Subtest: AC-4: unified 44px market controls',
      'not ok 4 - AC-4: unified 44px market controls',
      '  ---',
      '  duration_ms: 0.72025',
      "  type: 'test'",
      "  location: '/tmp/app/tests/acceptance.test.mjs:112:1'",
      '  failureType: \'testCodeFailure\'',
      '  error: |-',
      '    AssertionError [ERR_ASSERTION]: missing focusable',
      "    '/**\\n' +",
      '    ... 26413 more characters',
      "    expected: /focusable/",
      '  ...',
    ].join('\n');
    const excerpt = extractSalientErrorExcerpt(tapError, 260);
    expect(excerpt).toContain('not ok 4 - AC-4');
    expect(excerpt).toContain('AssertionError');
    expect(excerpt).not.toContain('duration_ms');
    expect(excerpt).not.toContain("type: 'test'");
    expect(excerpt).not.toContain('location:');

    const s2Prompt = buildStagePrompt({
      role: 'solution-architect',
      stageId: 'S2_ARCH_DB',
      projectName: 'NOVA',
      slug: 'nova',
      requirement: '虚拟币官网',
      iterationNo: 1,
      profile: getProfileById('web-fullstack')!,
      workspacePath: ws,
    });
    expect(s2Prompt).toContain('IMMUTABLE PLATFORM KITS');
  });

  it('hydrates and coalesces full S1-S4 persisted logs across simulated server restart even after new append', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-log-hydrate-'));
    tmpDirs.push(ws);
    const run = { id: 'run-restart-test' } as unknown as RunRecord;

    const store1 = new WorkspaceLogStore();
    const stages: [StageId, number][] = [
      ['S1_PRD_STACK', 100],
      ['S2_ARCH_DB', 300],
      ['S3_TASKS_TESTS', 250],
      ['S4_BUILD_HEAL', 250],
    ];
    for (const [stage, count] of stages) {
      for (let i = 0; i < count; i++) {
        store1.appendLiveLog(run, stage, 'api-cn:fullstack-coder', 'stdout', `${stage} line ${i}\n`, ws);
      }
    }
    await store1.flushRunLogWrites(run.id);

    // Simulate server restart: brand-new empty WorkspaceLogStore appends 1 log before any GET /logs
    const store2 = new WorkspaceLogStore();
    store2.appendLiveLog(run, 'S4_BUILD_HEAL', 'api-cn:fullstack-coder', 'stdout', 'post-restart line\n', ws);
    await store2.flushRunLogWrites(run.id);

    const logs = store2.getRunLogs(run.id, ws);
    const seenStages = new Set(logs.map((l) => l.stageId));
    expect(seenStages).toEqual(new Set(['S1_PRD_STACK', 'S2_ARCH_DB', 'S3_TASKS_TESTS', 'S4_BUILD_HEAL']));
    expect(logs.some((l) => l.text.includes('post-restart line'))).toBe(true);
    expect(logs.some((l) => l.text.includes('S1_PRD_STACK line 0'))).toBe(true);
  });

  it('extracts real run_check failure reasons instead of npm banners or internal stack tails and converges self-checks cleanly', () => {
    const typecheckFail = [
      'EXIT NON-ZERO:',
      '> app-2592@0.1.0 typecheck',
      '> node scripts/typecheck.mjs',
      "app/src/screens/MarketsScreen.tsx(42,9): error TS2322: Type 'number' is not assignable to type 'string'.",
    ].join('\n');
    const tcReason = extractToolCheckFailureReason(typecheckFail);
    expect(tcReason).toContain('MarketsScreen.tsx(42,9): error TS2322');
    expect(tcReason).not.toContain('> app-2592@0.1.0 typecheck');

    const longPadding = Array.from({ length: 180 }, (_, i) => `✔ AC-${i + 1}: baseline assertion ok (${i}ms)`).join('\n');
    const testFailRaw = [
      '> app-2592@0.1.0 test',
      '> node --test tests/acceptance.test.mjs',
      longPadding,
      '✖ AC-18: executable delivery scripts',
      '  AssertionError [ERR_ASSERTION]: missing script',
      '  at Test.run (node:internal/test_runner/test:1047:25)',
      '  at async Test.processPendingSubtests (node:internal/test_runner/test:744:7)',
    ].join('\n');
    expect(testFailRaw.length).toBeGreaterThan(6000);
    const clipped = clipCommandOutputPreservingHeadAndTail(testFailRaw, 6000);
    expect(clipped).toContain('... [middle output omitted] ...');
    expect(clipped).toContain('AssertionError [ERR_ASSERTION]: missing script');
    const testReason = extractToolCheckFailureReason(`EXIT NON-ZERO:\n${clipped}`);
    expect(testReason).toContain('AC-18: executable delivery scripts');
    expect(testReason).toContain('AssertionError [ERR_ASSERTION]: missing script');
    expect(testReason).not.toContain('node:internal/');

    const streamLog = [
      '🛠 启动多轮 Tool-Use Coding Agent 模式',
      '$ npm run typecheck',
      '⚠ 命令校验未通过：> app-2592@0.1.0 typecheck',
      '$ npm run test',
      '⚠ 命令校验未通过：(node:internal/test_runner/test:1047:25)',
      '$ npm run typecheck',
      '✓ 命令校验通过',
    ].join('\n');
    const parsed = parseActivityLog(streamLog);
    expect(parsed.terminalLines).toEqual([]);
    expect(parsed.checks).toHaveLength(2);
    expect(parsed.checks[0]).toMatchObject({
      passed: true,
      category: '自检命令',
      title: 'npm run typecheck',
      detail: '自检发现问题后已自动修正并通过',
    });
    expect(parsed.checks[1]).toMatchObject({
      passed: false,
      category: '自检命令',
      title: 'npm run test',
      detail: '自检未通过，Agent 正在读取报错并自动修复…',
    });
  });

  it('routes friendly notices, design milestones, and self-healing warnings into structured UI lanes instead of raw terminal blocks', () => {
    const raw = [
      'ⓘ 当前模型推理较慢（构思耗时 70s），已自动切换为快速概念选优以节省等待时间…',
      '🏆 已选定初始视觉方向：方案 B「红外共识粒子流」（配色与对比度 74 · 方向差异度 72 · 概念初选，成稿后将做完整实测体检）',
      '🎯 执行局部区域精准微调（#hero），锁定其余已确认区块…',
      '🖼 已生成并本地落盘 1 张色调对齐主视觉资产（离线零外链）',
      '✓ 已选定概念方案 方案 B（红外共识粒子流），正在扩写并精修全站原型…',
      '⚠ 模型本轮将全部输出额度耗尽于思考过程（思考 2827 字，未输出正文），已自动收紧思考预算并重新生成…',
    ].join('\n');

    const parsed = parseActivityLog(raw);
    expect(parsed.hasStructured).toBe(true);
    expect(parsed.terminalLines).toEqual([]);
    expect(parsed.notices).toHaveLength(1);
    expect(parsed.notices[0]).toContain('当前模型推理较慢');
    expect(parsed.milestones).toHaveLength(4);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain('全部输出额度耗尽于思考过程');
    expect(parsed.warnings[0]).not.toMatch(/^⚠/);
    expect(summarizeParsedActivity(parsed, false)).toContain('已选定概念方案');

    const warningOnly = parseActivityLog('⚠ 模型本轮将全部输出额度耗尽于思考过程（思考 2827 字，未输出正文），已自动收紧思考预算并重新生成…');
    expect(warningOnly.hasStructured).toBe(true);
    expect(warningOnly.terminalLines).toEqual([]);
    expect(summarizeParsedActivity(warningOnly, false)).toContain('全部输出额度耗尽于思考过程');

    const selfCheck = parseActivityLog('$ npm test\n⚠ 命令校验未通过：exit 1');
    expect(selfCheck.warnings).toEqual([]);
    expect(selfCheck.checks).toHaveLength(1);
    expect(selfCheck.checks[0]).toMatchObject({ passed: false, category: '自检命令' });
  });

  it('rewinds S5 GATE_CIRCUIT_BREAKER with [REWIND_S3] note back to S3_TASKS_TESTS, eliminates undefined scenario titles, caps thinking spam, and audits inline SQLite DDL', async () => {
    // 1. [REWIND_S3] button note rewinds S5 circuit breaker directly to S3_TASKS_TESTS
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-rewind-s3-'));
    tmpDirs.push(dataDir);
    const db = new ForgeFlowDB(path.join(dataDir, 'test.sqlite'));
    const orch = new PipelineOrchestrator(db, new RunnerRegistry(), path.join(dataDir, 'ws'));
    const proj = orch.createProject({
      name: 'BTC交易平台',
      requirement: '移动端 BTC 交易平台',
      requestedProfileId: 'mobile-expo',
      runnerId: 'builtin-sandbox',
    });
    const runId = 'rewind-s3-run-1';
    const nowIso = new Date().toISOString();
    db.insertRun({
      id: runId,
      projectId: proj.id,
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'admin',
      status: 'waiting_gate',
      currentStage: 'S5_STAGE_VERIFY',
      maxRepairAttempts: 5,
      maxBudgetUsd: 50,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: null,
      branchName: null,
      prUrl: null,
      errorMessage: null,
      startedAt: nowIso,
      finishedAt: null,
    });
    const gateId = 'gate-s5-cb';
    db.insertGate({
      id: gateId,
      runId,
      stageId: 'S5_STAGE_VERIFY',
      gateKey: 'GATE_CIRCUIT_BREAKER',
      status: 'pending',
      title: 'S5 验收自愈达到上限熔断 (3 轮)',
      description: '已执行 3 轮自动修复仍未全部通过，已停止重试转人工审阅：独立对抗式代码审查拦截高危问题',
      reviewerNote: null,
      resolvedBy: null,
      createdAt: nowIso,
      resolvedAt: null,
    });
    // Stub scheduleExecution so we inspect the exact target stage queued by resolveGate
    let scheduledStage = '';
    (orch as unknown as { scheduleExecution: (rid: string, st: StageId) => void }).scheduleExecution = (_rid, st) => {
      scheduledStage = st;
    };
    orch.resolveGate(gateId, 'changes_requested', '[REWIND_S3] 检查并修订锁定验收测试断言与契约对齐后重新进入 S4', 'admin');
    expect(scheduledStage).toBe('S3_TASKS_TESTS');
    expect(db.getRun(runId)?.currentStage).toBe('S3_TASKS_TESTS');
    db.close();

    // 2. Acceptance scenarios without `title` fall back to `name` or `id` (never "业务验收剧本：undefined")
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-scen-title-'));
    tmpDirs.push(ws);
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/acceptance-scenarios.json'),
      JSON.stringify({
        version: 1,
        scenarios: [
          { id: 'AC-24-health-api', kind: 'api', steps: [{ action: 'api_assert', method: 'GET', path: '/api/health', expectStatus: 200 }] },
        ],
      }),
      'utf8'
    );
    const loaded = loadAcceptanceScenarios(ws);
    expect(loaded?.scenarios[0]?.title).toBe('AC-24-health-api');
    const failedRun = await runAcceptanceScenarios(ws, 'http://127.0.0.1:9');
    expect(failedRun.checks[0]?.title).toBe('业务验收剧本：AC-24-health-api');
    expect(failedRun.checks[0]?.title).not.toContain('undefined');

    // 3. LiveStreamLogBuffer filters trivial filler and caps generic non-file thoughts to <= 6
    const streamChunks: string[] = [];
    const buf = new LiveStreamLogBuffer((c) => streamChunks.push(c));
    buf.pushReasoning("I'm now reviewing the authentication plan.\n");
    for (let i = 0; i < 25; i++) {
      buf.pushReasoning(`Evaluating transaction boundary invariant number ${i} across core service handlers.\n`);
    }
    buf.flush();
    const thoughtLines = streamChunks.filter((c) => c.startsWith('💭 思考：'));
    expect(thoughtLines.length).toBeLessThanOrEqual(6);

    // 4. parseActivityLog routes ⚖ to milestones, collapses repeated ⏳ heartbeats into 1 transient progressHeartbeat (auto-cleared on file write/completion), and humanizes summaries
    const thinkingOnly = parseActivityLog([
      '⏳ 模型正在深度推演代码方案（已推演 7.2 KB），即将输出文件改动…',
      '⏳ 模型正在深度推演代码方案（已推演 12.4 KB），即将输出文件改动…',
      '⏳ 模型正在深度推演代码方案（已推演 19.5 KB），即将输出文件改动…',
    ].join('\n'));
    expect(thinkingOnly.milestones).toEqual([]);
    expect(thinkingOnly.progressHeartbeat).toContain('19.5 KB');

    const structured = parseActivityLog([
      '⚖ 检测到锁定验收测试/剧本存在契约或脚手架冲突（2 项），优先启动独立 QA 仲裁修订测试锁（第 1/2 轮）…',
      '⏳ 模型正在深度推演代码方案（已推演 12.4 KB），即将输出文件改动…',
      '✎ 补丁进度：backend/src/api.mjs（已生成 120 行）',
      '✓ 阶段核验完成（现有产物已满足契约且无缺失 · 耗时 4.2s）',
    ].join('\n'));
    expect(structured.terminalLines).toEqual([]);
    expect(structured.milestones).toHaveLength(1);
    expect(structured.progressHeartbeat).toBeNull();
    expect(structured.fileChanges[0]).toMatchObject({ path: 'backend/src/api.mjs', kind: 'writing' });
    expect(structured.completion).toContain('阶段核验完成');

    const multiFileLog = parseActivityLog([
      '▶ 任务目标：拆解业务开发切片并编写防篡改锁定验收测试',
      '📖 读取文件：.pipeline/01-prd.md',
      '📖 读取文件：.pipeline/02-spec.md',
      '✓ 已新建文件：tests/acceptance.test.mjs（320 行）',
      '✎ 已修改文件：.pipeline/acceptance-scenarios.json（+80 / -12 行）',
      '✎ 已修改文件：package.json（+1 / -1 行）',
    ].join('\n'));
    const multiHeadline = summarizeParsedActivity(multiFileLog, false);
    expect(multiHeadline).toContain('acceptance.test.mjs');
    expect(multiHeadline).toContain('3 个文件');
    expect(multiHeadline).not.toContain('package.json');

    const cmdCrashLog = parseActivityLog([
      'file:///workspace/scripts/typecheck.mjs:31',
      'throw new Error("miniprogram TypeScript must use erasable syntax");',
      '^',
      'Node.js v22.19.0',
    ].join('\n'));
    expect(summarizeParsedActivity(cmdCrashLog, false)).toContain('miniprogram TypeScript must use erasable syntax');
    expect(summarizeParsedActivity(cmdCrashLog, false)).not.toContain('Node.js v22.19.0');

    // 5. auditSqliteQueryPlans extracts inline JS/MJS CREATE TABLE DDL and detects missing indexes
    fs.mkdirSync(path.join(ws, 'backend/src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'backend/src/financial-domain.mjs'),
      `
        export function init(db) {
          db.exec("CREATE TABLE IF NOT EXISTS fin_orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, status TEXT NOT NULL);");
          db.exec("CREATE INDEX IF NOT EXISTS idx_fin_orders_user_status ON fin_orders (user_id, status);");
        }
        export function list(db, uid, st) {
          return db.prepare("SELECT * FROM fin_orders WHERE user_id = ? AND status = ? LIMIT 20").all(uid, st);
        }
      `,
      'utf8'
    );
    const planCheck = auditSqliteQueryPlans(ws);
    expect(planCheck.passed).toBe(true);
    expect(planCheck.detail).toContain('审计 1 条业务过滤查询');
  });
});
