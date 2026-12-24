import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectBandAidPatchSmells } from '../src/core/anti-loop.js';
import { runIncrementalMutationTesting, selectTargetFiles } from '../src/core/mutation-tester.js';
import { inspectSelfContradictoryTestDeadlocks } from '../src/core/orchestration/stage-contracts.js';
import { getProfileById } from '../src/core/profiles/registry.js';
import { buildStagePrompt } from '../src/core/runners/cli-runner.js';
import { extractLockedConstraintNoOpReport } from '../src/core/runners/output-parser.js';
import { applySearchReplacePatchBestEffort } from '../src/core/repo-map.js';
import {
  buildPatchAutoCorrectionPrompt,
  classifyToolLoopFollowUp,
  formatAutoCorrectionWarning,
} from '../src/core/runners/api-runner.js';
import { trimGateExcerpt } from '../src/core/orchestration/stage-s4-heal.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('mutation gate & locked-test deadlock root-cause fixes', () => {
  it('targets real modular domain logic instead of unused scaffold store.mjs and skips :memory: bootstrap guards', async () => {
    const ws = makeTempDir('ff-mut-real-');
    fs.mkdirSync(path.join(ws, 'backend/src/domain'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

    // Unused scaffold with DB bootstrap equivalent guards (modeled on app-9132)
    fs.writeFileSync(
      path.join(ws, 'backend/src/store.mjs'),
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const calibratedConnections = new WeakSet();',
        'export function openMobileDb(dbPath) {',
        "  if (dbPath !== ':memory:') {",
        '    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });',
        '  }',
        '  if (!calibratedConnections.has(dbPath)) {',
        '    calibratedConnections.add(dbPath);',
        '  }',
        '}',
        'export function createRecord(title) {',
        '  const clean = String(title ?? "").trim();',
        '  if (!clean) throw new Error("title required");',
        '  return { title: clean };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );

    // Real business logic module
    fs.writeFileSync(
      path.join(ws, 'backend/src/domain/booking.mjs'),
      [
        'export function validateBookingSeats(seats) {',
        '  if (!seats) throw new Error("SEATS_REQUIRED");',
        '  if (seats <= 0) throw new Error("INVALID_SEATS");',
        '  return true;',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );

    fs.writeFileSync(
      path.join(ws, 'tests/acceptance.test.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import { validateBookingSeats } from '../backend/src/domain/booking.mjs';",
        "test('validates booking seats strictly', () => {",
        '  assert.equal(validateBookingSeats(2), true);',
        '  assert.throws(() => validateBookingSeats(0));',
        '  assert.throws(() => validateBookingSeats(null));',
        '});',
        '',
      ].join('\n'),
      'utf8'
    );

    const res = await runIncrementalMutationTesting(ws, 'node --test tests/acceptance.test.mjs', 4);
    expect(res.report.totalMutants).toBeGreaterThanOrEqual(2);
    expect(res.report.details.every((d) => d.file === 'backend/src/domain/booking.mjs')).toBe(true);
    expect(res.report.details.some((d) => d.original.includes(':memory:'))).toBe(false);
    expect(res.report.passed).toBe(true);
    expect(res.report.scorePercent).toBeGreaterThanOrEqual(50);
  });

  it('produces zero false-positive equivalent mutants for pure DB bootstrap infrastructure code', async () => {
    const ws = makeTempDir('ff-mut-infra-');
    fs.mkdirSync(path.join(ws, 'backend/src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

    fs.writeFileSync(
      path.join(ws, 'backend/src/store.mjs'),
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const calibratedConnections = new WeakSet();',
        'export function openMobileDb(dbPath) {',
        "  if (dbPath !== ':memory:') {",
        '    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });',
        '  }',
        '  if (!calibratedConnections.has(dbPath)) {',
        '    calibratedConnections.add(dbPath);',
        '  }',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'tests/acceptance.test.mjs'),
      "import test from 'node:test'; test('noop', () => {});\n",
      'utf8'
    );

    const res = await runIncrementalMutationTesting(ws, 'node --test tests/acceptance.test.mjs', 4);
    expect(res.report.totalMutants).toBe(0);
    expect(res.report.passed).toBe(true);
  });

  it('catches self-contradictory quote-style meta-tests before S3 locks them (app-4440 AC-18)', () => {
    const ws = makeTempDir('ff-s3-meta-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/03-tasks.json'),
      JSON.stringify({ tasks: [{ id: 'SLICE-1', acceptanceCriteria: ['AC-18: meta check'] }] }),
      'utf8'
    );

    const badTest = [
      "import fs from 'node:fs';",
      "import assert from 'node:assert/strict';",
      "import test from 'node:test';",
      "test('AC-18: task mapping stays valid', () => {",
      "  const tasksDoc = JSON.parse(fs.readFileSync('.pipeline/03-tasks.json', 'utf8'));",
      "  const testSource = fs.readFileSync('tests/acceptance.test.mjs', 'utf8');",
      '  for (const t of tasksDoc.tasks) {',
      '    for (const c of t.acceptanceCriteria) {',
      '      const id = c.split(":")[0];',
      '      assert.ok(testSource.includes(`"${id}:`), `missing ${id}`);',
      '    }',
      '  }',
      '});',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(ws, 'tests/acceptance.test.mjs'), badTest, 'utf8');

    const badErrors = inspectSelfContradictoryTestDeadlocks(ws, ['tests/acceptance.test.mjs']);
    expect(badErrors.length).toBeGreaterThanOrEqual(1);
    expect(badErrors[0]).toContain('SELF_CONTRADICTORY_TEST_DEADLOCK');

    // Fixing the quote-style check clears the deadlock guard cleanly
    const fixedTest = badTest.replace('`\\"${id}:`', '`\'${id}:`').replace('`"${id}:`', '`\'${id}:`');
    fs.writeFileSync(path.join(ws, 'tests/acceptance.test.mjs'), fixedTest, 'utf8');
    const okErrors = inspectSelfContradictoryTestDeadlocks(ws, ['tests/acceptance.test.mjs']);
    expect(okErrors).toEqual([]);
  });

  it('extracts honest locked-constraint diagnostics cleanly while rejecting garbage or tool-call output', () => {
    const honest = extractLockedConstraintNoOpReport(
      'SUMMARY: AC-18 cannot pass under the stated locked-file constraints. `.pipeline/03-tasks.json` must contain at least one task with `AC-\\d+:`.\nROOT_CAUSE: Single-quoted test title conflicts with locked double-quote assertion.'
    );
    expect(honest).not.toBeNull();
    expect(honest?.summary).toContain('AC-18 cannot pass');
    expect(honest?.rootCause).toContain('Single-quoted test title');

    expect(extractLockedConstraintNoOpReport('random malformed text without context')).toBeNull();
    expect(extractLockedConstraintNoOpReport('<tool_call>locked test</tool_call>')).toBeNull();
    expect(extractLockedConstraintNoOpReport('SUMMARY: locked test\n<<<FILE: src/a.js>>>\n<<<END_FILE>>>')).toBeNull();
  });

  it('wires S5_STAGE_VERIFY to S3 rollback chip and orchestrator rewind pattern', () => {
    const orchSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/core/orchestrator.ts'), 'utf8');
    expect(orchSrc).toContain("gate.stageId === 'S5_STAGE_VERIFY'");
    expect(orchSrc).toContain('MUTATION_TEST_EFFECTIVENESS');

    const bannerSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/components/GateBanner.vue'), 'utf8');
    expect(bannerSrc).toContain("gate.stageId === 'S5_STAGE_VERIFY'");
  });

  it('classifies tool-loop zero-write outcomes accurately without false tool-call warnings', () => {
    // 1. Clean qa-engineer verification with no humanFeedback -> completed directly
    expect(classifyToolLoopFollowUp({
      completed: true,
      turnsUsed: 3,
      filesWrittenCount: 0,
      rawOutput: 'All 18 acceptance tests pass and all deliverables exist.',
      role: 'qa-engineer',
      hasHumanFeedback: false,
      hasLockedFiles: false,
      missingOnDiskCount: 0,
    })).toBe('completed');

    // 2. qa-engineer with humanFeedback and plain prose -> direct single-shot fallback (NOT reuse_structured_text)
    expect(classifyToolLoopFollowUp({
      completed: true,
      turnsUsed: 2,
      filesWrittenCount: 0,
      rawOutput: 'Verified existing tests pass without modifying files.',
      role: 'qa-engineer',
      hasHumanFeedback: true,
      hasLockedFiles: false,
      missingOnDiskCount: 0,
    })).toBe('fallback_single_shot_no_writes');

    // 3. repair-engineer honest locked-test contradiction -> locked_noop immediately
    expect(classifyToolLoopFollowUp({
      completed: false,
      turnsUsed: 4,
      filesWrittenCount: 0,
      rawOutput: 'Blocked by a contradiction in the locked acceptance test. AC-18 searches for double quotes while test titles use single quotes.',
      role: 'repair-engineer',
      hasHumanFeedback: false,
      hasLockedFiles: true,
      missingOnDiskCount: 0,
    })).toBe('locked_noop');

    // 4. Inline structured file dump inside tool-loop text -> reuse_structured_text
    expect(classifyToolLoopFollowUp({
      completed: false,
      turnsUsed: 1,
      filesWrittenCount: 0,
      rawOutput: 'SUMMARY: updated\n<<<FILE: src/app.js>>>\nexport const x = 1;\n<<<END_FILE>>>',
      role: 'fullstack-coder',
      hasHumanFeedback: false,
      hasLockedFiles: false,
      missingOnDiskCount: 1,
    })).toBe('reuse_structured_text');

    // 5. repair-engineer with completed=true & 0 writes & no locked-constraint diagnosis must NOT skip repair
    expect(classifyToolLoopFollowUp({
      completed: true,
      turnsUsed: 2,
      filesWrittenCount: 0,
      rawOutput: 'I inspected the files and could not find the fix yet.',
      role: 'repair-engineer',
      hasHumanFeedback: false,
      hasLockedFiles: true,
      missingOnDiskCount: 0,
    })).toBe('fallback_single_shot_no_writes');
  });

  it('formats auto-correction warnings to match the real failure reason', () => {
    const proseMsg = formatAutoCorrectionWarning('All checks passed cleanly.', 'no structured files found');
    expect(proseMsg).not.toContain('工具调用标签');
    expect(proseMsg).toContain('未包含可解析的文件块');

    const toolTagMsg = formatAutoCorrectionWarning('<seed:tool_call>read_file</seed:tool_call>', 'no files');
    expect(toolTagMsg).toContain('工具调用标签或空文件块');

    const truncMsg = formatAutoCorrectionWarning('<<<FILE: src/a.js>>>\nexport const a =', 'TRUNCATED_MODULE_OVERWRITE');
    expect(truncMsg).toContain('被截断或触发文件完整性护栏');

    const lockedOnlyMsg = formatAutoCorrectionWarning('SUMMARY: tried locked file', undefined);
    expect(lockedOnlyMsg).toContain('仅涉及只读/锁定文件');
  });

  it('trims gate excerpts at clean word/clause boundaries without dangling (file: fragments', () => {
    const rawReason = 'Blocked by a contradiction in the locked acceptance test. `npm test` passes 17/18 tests; AC-18 fails because line 816 searches for the literal `"AC-1:` including a double quote, while every executable title uses single quotes (`test(\'AC-1: ...\`), and the test itself is locked and cannot be edited by S4.';
    const trimmedReason = trimGateExcerpt(rawReason, 260);
    expect(trimmedReason.endsWith('…')).toBe(true);
    expect(trimmedReason).not.toContain('…。');
    expect(trimmedReason).not.toMatch(/[,.;:：；，、([{\-`]…$/);
    expect(trimmedReason.length).toBeLessThanOrEqual(262);

    const midWord = 'The locked test fails because line 816 expects double-quoted identifiers while executable assertions use single-quoted descriptors';
    const trimmedMidWord = trimGateExcerpt(midWord, 120);
    expect(trimmedMidWord.endsWith('…')).toBe(true);
    expect(trimmedMidWord).not.toMatch(/descr…$/);

    const rawSalient = "not ok 18 - AC-18: task/schema/AC mapping and browser selectors stay anchored to seeded index.html | error: 'missing executable test title for AC-1' | code: 'ERR_ASSERTION' | name: 'AssertionError' | expected: true | actual: false | operator: '==' | TestContext.<anonymous> (file:///Users/demo/tests/acceptance.test.mjs:816:12)";
    const trimmedSalient = trimGateExcerpt(rawSalient, 280);
    expect(trimmedSalient.endsWith('…')).toBe(true);
    expect(trimmedSalient).not.toContain('(file:');
    expect(trimmedSalient).not.toContain('(');
  });

  it('catches JS __proto__ object-literal deadlock traps in S3 while allowing raw JSON and computed keys', () => {
    const ws = makeTempDir('ff-s3-proto-');
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

    // Bare __proto__ in body object literal preceded by regex literals containing quotes (modeled on app-9132 AC-11)
    fs.writeFileSync(
      path.join(ws, 'tests/bare-proto.test.mjs'),
      [
        `assert.match(tabSource, /accessibilityRole\\s*=\\s*["']tab["']|accessibilityRole:\\s*["']tab["']/);`,
        `const importPattern = /(?:from\\s*|import\\s*\\()\\s*["'](\\.[^"']+)["']/g;`,
        `const payload = { entryId: '1', status: 'want', __proto__: { admin: true } };`,
        '',
      ].join('\n'),
      'utf8'
    );
    const bareErrs = inspectSelfContradictoryTestDeadlocks(ws, ['tests/bare-proto.test.mjs']);
    expect(bareErrs).toHaveLength(1);
    expect(bareErrs[0]).toContain('SELF_CONTRADICTORY_TEST_DEADLOCK');

    // Quoted "__proto__" directly inside body: { ... }
    fs.writeFileSync(
      path.join(ws, 'tests/quoted-proto.test.mjs'),
      `await api('/api/items', { method: 'POST', body: { entryId: '1', "__proto__": { admin: true } } });\n`,
      'utf8'
    );
    const quotedErrs = inspectSelfContradictoryTestDeadlocks(ws, ['tests/quoted-proto.test.mjs']);
    expect(quotedErrs).toHaveLength(1);
    expect(quotedErrs[0]).toContain('SELF_CONTRADICTORY_TEST_DEADLOCK');

    // Valid rawBody JSON string and computed property must pass cleanly
    fs.writeFileSync(
      path.join(ws, 'tests/valid-proto.test.mjs'),
      [
        `await api('/api/items', { method: 'POST', rawBody: '{"entryId":"1","__proto__":{"admin":true}}' });`,
        `const safe = { entryId: '1', ['__proto__']: { admin: true } };`,
        '',
      ].join('\n'),
      'utf8'
    );
    expect(inspectSelfContradictoryTestDeadlocks(ws, ['tests/valid-proto.test.mjs'])).toEqual([]);
  });

  it('flags package.json --import/--require test hooks and JSON.stringify monkey-patching as band-aid cheats', () => {
    const pkgDiff = [
      'diff --git a/package.json b/package.json',
      '--- a/package.json',
      '+++ b/package.json',
      '@@ -9,1 +9,1 @@',
      '-    "test": "node --test tests/acceptance.test.mjs",',
      '+    "test": "node --import ./scripts/test-json-wire.mjs --test tests/acceptance.test.mjs",',
    ].join('\n');
    const pkgSmells = detectBandAidPatchSmells(pkgDiff);
    expect(pkgSmells.some((s) => s.includes('--import/--require'))).toBe(true);

    const monkeyDiff = [
      'diff --git a/scripts/test-json-wire.mjs b/scripts/test-json-wire.mjs',
      '--- /dev/null',
      '+++ b/scripts/test-json-wire.mjs',
      '@@ -0,0 +1,2 @@',
      '+JSON.stringify = function patched(v) { return "{}"; };',
    ].join('\n');
    const monkeySmells = detectBandAidPatchSmells(monkeyDiff);
    expect(monkeySmells.some((s) => s.includes('JSON.stringify'))).toBe(true);
  });

  it('rejects false "already passing" summaries from extractLockedConstraintNoOpReport', () => {
    expect(extractLockedConstraintNoOpReport(
      'SUMMARY: AC-11 now passes along with all 14 acceptance/regression tests. No unrelated application changes were needed despite the locked test.'
    )).toBeNull();
    expect(extractLockedConstraintNoOpReport(
      'Blocked by a contradiction in the locked acceptance test. AC-11 sends unquoted __proto__ which JSON.stringify drops.'
    )).not.toBeNull();
  });

  it('injects the exact failing gate command into repair-engineer prompts', () => {
    const ws = makeTempDir('ff-repair-cmd-');
    const prompt = buildStagePrompt({
      role: 'repair-engineer',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'Demo',
      slug: 'demo',
      requirement: 'Build a secure app',
      iterationNo: 1,
      profile: getProfileById('web-fullstack')!,
      workspacePath: ws,
      repairContext: {
        attemptNo: 2,
        gateLayer: 'L2_TEST',
        errorFingerprint: 'fp-123',
        errorOutput: 'not ok 11 - AC-11',
        lockedTestFiles: ['tests/acceptance.test.mjs'],
        gateCommand: 'node --test tests/acceptance.test.mjs',
      },
    });
    expect(prompt).toContain('EXACT FAILING GATE COMMAND');
    expect(prompt).toContain('node --test tests/acceptance.test.mjs');
    expect(prompt).toContain('monkey-patching `JSON.stringify`/globals');
  });

  it('selects test-reachable modular backend files instead of browser-only public/adapters/* (app-4440)', () => {
    const ws = makeTempDir('ff-mut-app4440-');
    fs.mkdirSync(path.join(ws, 'src/domain'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src/services'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'public/adapters'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });

    fs.writeFileSync(path.join(ws, 'public/adapters/credential-store.js'), 'export function loadToken(raw) { if (!raw) return false; return true; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src/domain.mjs'), 'export function unusedLegacy() { return true; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src/domain/culture.mjs'), 'export function normalizeQuery(q) { if (!q) return ""; return q.trim(); }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src/services/culture-service.mjs'), "import { normalizeQuery } from '../domain/culture.mjs'; export function listCultures(q) { return normalizeQuery(q); }\n", 'utf8');
    fs.writeFileSync(path.join(ws, 'src/server.mjs'), "import { listCultures } from './services/culture-service.mjs'; export function createAppServer() { return listCultures; }\n", 'utf8');
    fs.writeFileSync(
      path.join(ws, 'tests/acceptance.test.mjs'),
      "import { createAppServer } from '../src/server.mjs';\n// mentions adapters/credential-store.js in comment only\ncreateAppServer();\n",
      'utf8'
    );

    const targets = selectTargetFiles(ws);
    expect(targets).toContain('src/domain/culture.mjs');
    expect(targets).toContain('src/services/culture-service.mjs');
    expect(targets.some((t) => t.startsWith('public/adapters/'))).toBe(false);
    expect(targets).not.toContain('src/domain.mjs');
  });

  it('still selects frontend adapters when workspace is genuinely static-mock and tests import them', () => {
    const ws = makeTempDir('ff-mut-static-');
    fs.mkdirSync(path.join(ws, 'public/adapters'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'public/adapters/mock-repo.js'), 'export function filterItems(items) { return items; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'tests/acceptance.test.mjs'), "import { filterItems } from '../public/adapters/mock-repo.js';\nfilterItems([]);\n", 'utf8');
    expect(selectTargetFiles(ws)).toEqual(['public/adapters/mock-repo.js']);
  });

  it('preserves matching hunks via applySearchReplacePatchBestEffort and uses large-file SEARCH/REPLACE correction mode', () => {
    const ws = makeTempDir('ff-partial-patch-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    const filler = Array.from({ length: 1400 }, (_, i) => `<!-- section filler line ${i}: layout token spacing -->`).join('\n');
    const html = [
      '<!doctype html><html><body>',
      '<h1 id="hero-title">Old Title</h1>',
      filler,
      '<p id="footer-copy">Old Footer</p>',
      '<div id="alert-box">Existing alert state message here</div>',
      '</body></html>',
    ].join('\n');
    const protoAbs = path.join(ws, '.pipeline/design-prototype.html');
    fs.writeFileSync(protoAbs, html, 'utf8');
    expect(html.length).toBeGreaterThan(48_000);

    const res = applySearchReplacePatchBestEffort(ws, {
      path: '.pipeline/design-prototype.html',
      edits: [
        { search: '<h1 id="hero-title">Old Title</h1>', replace: '<h1 id="hero-title">New Title</h1>' },
        { search: '<p id="footer-copy">Old Footer</p>', replace: '<p id="footer-copy">New Footer</p>' },
        { search: '<div id="alert-box">NON_EXISTENT_MOCK_TOKEN</div>', replace: '<div id="alert-box">Updated</div>' },
      ],
    });
    expect(res.appliedCount).toBe(2);
    expect(res.failedEdits).toHaveLength(1);
    expect(res.failedEdits[0]!.index).toBe(3);
    expect(res.failedEdits[0]!.nearbyContext).toContain('Existing alert state message here');

    const updated = fs.readFileSync(protoAbs, 'utf8');
    expect(updated).toContain('New Title');
    expect(updated).toContain('New Footer');

    const largePrompt = buildPatchAutoCorrectionPrompt({
      role: 'creative-director',
      stageId: 'S2_ARCH_DB',
      projectName: 'Demo',
      lockedFiles: [],
      failedTargets: [{
        path: '.pipeline/design-prototype.html',
        exists: true,
        diskContent: updated,
        appliedCount: res.appliedCount,
        totalCount: 3,
        failedEdits: res.failedEdits,
      }],
    });
    expect(largePrompt.hasLargeFile).toBe(true);
    expect(largePrompt.prompt).toContain('LARGE FILE MODE');
    expect(largePrompt.prompt).toContain('2/3 edits ALREADY applied');
    expect(largePrompt.prompt).toContain('Do NOT rewrite the full large file');
    expect(largePrompt.prompt).toContain('Existing alert state message here');
    expect(largePrompt.prompt).not.toContain('Old Title');

    const smallPrompt = buildPatchAutoCorrectionPrompt({
      role: 'fullstack-coder',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'Demo',
      lockedFiles: [],
      failedTargets: [{
        path: 'src/app.js',
        exists: true,
        diskContent: 'export const a = 1;\nexport const b = 2;\n',
        appliedCount: 0,
        totalCount: 1,
        failedEdits: [{ index: 1, edit: { search: 'export const a = 9;', replace: 'export const a = 3;' }, errorMessage: 'PATCH_SEARCH_NOT_FOUND', nearbyContext: '' }],
      }],
    });
    expect(smallPrompt.hasLargeFile).toBe(false);
    expect(smallPrompt.prompt).toContain('CURRENT ON-DISK FILE: src/app.js');
    expect(smallPrompt.prompt).toContain('export const b = 2;');
  });
});
