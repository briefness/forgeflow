import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileBespokeDesignBrief } from '../src/core/design-brief.js';
import {
  computeS2FeedbackHash,
  loadValidS2Checkpoint,
  saveS2Checkpoint,
} from '../src/core/orchestration/stage-handlers.js';
import { buildStagePrompt } from '../src/core/runners/cli-runner.js';
import { LiveStreamLogBuffer } from '../src/core/runners/llm-transport.js';
import { parseStructuredJson, validateFileWriteIntegrity } from '../src/core/runners/output-parser.js';
import { autoCloseCompletedFencedBlock, buildContinuationUserPrompt, mergeContinuationChunk } from '../src/core/runners/provider-clients.js';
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

describe('S2 design speed budget & sub-stage checkpointing', () => {
  it('enforces concise <=90-line :root-only token CSS and bounded prototype output in design brief', () => {
    const ws = makeTempDir('ff-s2-brief-');
    const brief = compileBespokeDesignBrief({
      projectName: 'Crypto Desk',
      requirement: 'Build a clean mobile crypto exchange with market feed, order sheet, and portfolio.',
      workspacePath: ws,
      designCreativity: 50,
      terminalFormFactor: 'mobile-cross',
      usesBuiltinUiKit: false,
      uiLibraryName: 'Tailwind',
      cssLibraryName: 'Tailwind CSS',
      cssLibraryShortName: 'TW',
    });
    expect(brief.promptBlock).toContain('`DESIGN.md` (`<=50` lines)');
    expect(brief.promptBlock).toContain('`.pipeline/design-tokens.css` (`<=80` lines, `:root` CSS vars ONLY');
    expect(brief.promptBlock).toContain('`.pipeline/design-prototype.html` (`24–38 KB`');
  });

  it('persists and matches S2 checkpoints by (runId, feedbackHash, creativity) and invalidates on change', () => {
    const ws = makeTempDir('ff-s2-cp-');
    const fbHash = computeS2FeedbackHash(null);
    expect(computeS2FeedbackHash('   ')).toBe(fbHash);
    expect(computeS2FeedbackHash('change accent color')).not.toBe(fbHash);

    saveS2Checkpoint(ws, {
      runId: 'run-1',
      feedbackHash: fbHash,
      creativity: 50,
      ideationDone: true,
      prototypeVerified: true,
      prototypeScore: 84,
    });

    const hit = loadValidS2Checkpoint(ws, { runId: 'run-1', feedbackHash: fbHash, creativity: 50 });
    expect(hit?.ideationDone).toBe(true);
    expect(hit?.prototypeVerified).toBe(true);
    expect(hit?.prototypeScore).toBe(84);

    // Invalidates when runId, feedbackHash, or creativity differs
    expect(loadValidS2Checkpoint(ws, { runId: 'run-2', feedbackHash: fbHash, creativity: 50 })).toBeNull();
    expect(loadValidS2Checkpoint(ws, { runId: 'run-1', feedbackHash: computeS2FeedbackHash('revise'), creativity: 50 })).toBeNull();
    expect(loadValidS2Checkpoint(ws, { runId: 'run-1', feedbackHash: fbHash, creativity: 80 })).toBeNull();
  });

  it('locks Creative Director design files during S2 solution-architect pass and adds hard size/safety discipline to creative-director', () => {
    const ws = makeTempDir('ff-s2-arch-lock-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\nCrypto exchange app.\n', 'utf8');
    const baseCtx = {
      projectName: 'Crypto Desk',
      slug: 'crypto-desk',
      requirement: 'Build a clean mobile crypto exchange.',
      iterationNo: 1,
      workspacePath: ws,
      profile: { targetType: 'mobile', commands: {} } as unknown as StackProfile,
    };

    const cdPrompt = buildStagePrompt({ ...baseCtx, stageId: 'S2_ARCH_DB', role: 'creative-director' });
    expect(cdPrompt).toContain('LOSSLESS SIZE & SAFETY DISCIPLINE');
    expect(cdPrompt).toContain('28-40 KB');
    expect(cdPrompt).toContain('DECLARATIVELY in static HTML');
    expect(cdPrompt).toContain('<= 10 KB');
    expect(cdPrompt).toContain('NEVER use `.innerHTML`');
    // Recency-anchored budget sits at the very tail of the creative-director prompt
    const finalBudgetIdx = cdPrompt.indexOf('FINAL OUTPUT BUDGET');
    expect(finalBudgetIdx).toBeGreaterThan(cdPrompt.indexOf('Motion & Performance Guide'));
    expect(cdPrompt.trimEnd().endsWith('Close every file block with `<<<END_FILE>>>`.')).toBe(true);

    // Without art-directed design files yet, architect may author DESIGN.md and design-tokens.css
    const archBefore = buildStagePrompt({ ...baseCtx, stageId: 'S2_ARCH_DB', role: 'solution-architect' });
    expect(archBefore).not.toContain('DO NOT rewrite or overwrite `DESIGN.md`');

    // Once all 3 art-directed files exist, architect is instructed to leave them untouched
    fs.writeFileSync(path.join(ws, 'DESIGN.md'), '# Design\n', 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/design-tokens.css'), ':root { --brand: #111; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), '<!doctype html><html><body>ok</body></html>', 'utf8');
    const archAfter = buildStagePrompt({ ...baseCtx, stageId: 'S2_ARCH_DB', role: 'solution-architect' });
    expect(archAfter).toContain('Produce ONLY `.pipeline/02-spec.md`');
    expect(archAfter).toContain('DO NOT rewrite or overwrite `DESIGN.md`, `.pipeline/design-tokens.css`, or `.pipeline/design-prototype.html`');
  });

  it('streams patch progress every 120 lines in LiveStreamLogBuffer', () => {
    const logs: string[] = [];
    const buf = new LiveStreamLogBuffer((chunk) => logs.push(chunk));
    buf.pushContent('FILE: .pipeline/design-prototype.html\n<<<<<<< SEARCH\n');
    const block = Array.from({ length: 130 }, (_, i) => `const line_${i} = ${i};`).join('\n') + '\n';
    buf.pushContent(block);
    buf.pushContent(block);

    expect(logs.some((l) => l.includes('✎ 正在生成增量补丁：.pipeline/design-prototype.html'))).toBe(true);
    const progressLogs = logs.filter((l) => l.includes('✎ 补丁进度：.pipeline/design-prototype.html'));
    expect(progressLogs.length).toBeGreaterThanOrEqual(2);
    expect(progressLogs[0]).toMatch(/已生成 \d+ 行/);
  });

  it('streams byte-level KB progress for JSON path mode and long-line <<<FILE>>> mode', () => {
    const jsonLogs: string[] = [];
    const jsonBuf = new LiveStreamLogBuffer((chunk) => jsonLogs.push(chunk));
    jsonBuf.pushContent('{"files":[{"path":".pipeline/design-prototype.html","content":"');
    jsonBuf.pushContent('x'.repeat(9000));
    expect(jsonLogs.some((l) => l.includes('📄 正在编写文件：.pipeline/design-prototype.html'))).toBe(true);
    expect(jsonLogs.some((l) => /📄 编写进度：\.pipeline\/design-prototype\.html（已生成 \d+\.\d+ KB）/.test(l))).toBe(true);

    const fileLogs: string[] = [];
    const fileBuf = new LiveStreamLogBuffer((chunk) => fileLogs.push(chunk));
    fileBuf.pushContent('<<<FILE: .pipeline/design-prototype.html>>>\n');
    fileBuf.pushContent('a'.repeat(9000));
    expect(fileLogs.some((l) => /📄 编写进度：\.pipeline\/design-prototype\.html（已生成 \d+ 行 · \d+\.\d+ KB）/.test(l))).toBe(true);
  });

  it('anchors continuations, splices repeated-header HTML tails, replaces full restarts, and blocks severed HTML fragments', () => {
    const part1 = '<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html>\n<html><head><style>body{color:#fff}</style></head><body><main><h1>BTC Desk</h1>';
    const prompt = buildContinuationUserPrompt(part1);
    expect(prompt).toContain('<<<FILE: .pipeline/design-prototype.html>>>');
    expect(prompt).toContain('NEVER emit <<<FILE: .pipeline/design-prototype.html>>> again');
    expect(prompt).toContain('<h1>BTC Desk</h1>');

    // Case A: model repeats header + SUMMARY but outputs the tail fragment -> splice into one intact HTML doc
    const tailWithRepeatedHeader = 'SUMMARY: continued\n<<<FILE: .pipeline/design-prototype.html>>>\n</main><script>const ok = true;</script></body></html>\n<<<END_FILE>>>';
    const spliced = mergeContinuationChunk(part1, tailWithRepeatedHeader);
    expect((spliced.match(/<<<FILE:/gi) ?? []).length).toBe(1);
    expect((spliced.match(/<!doctype html>/gi) ?? []).length).toBe(1);
    expect(spliced).toContain('<style>body{color:#fff}</style>');
    expect(spliced).toContain('</body></html>');

    const parsedSpliced = parseStructuredJson(spliced);
    expect(parsedSpliced.files).toHaveLength(1);
    expect(parsedSpliced.files[0]!.content).toContain('<!doctype html>');
    expect(parsedSpliced.files[0]!.content).toContain('<style>body{color:#fff}</style>');
    expect(parsedSpliced.files[0]!.content).toContain('</html>');

    // Case B: model repeats header and restarts from <!doctype html> -> replace earlier truncated draft cleanly
    const fullRestart = '<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html>\n<html><head><style>body{color:#000}</style></head><body><p>Fresh</p></body></html>\n<<<END_FILE>>>';
    const replaced = mergeContinuationChunk(part1, fullRestart);
    expect((replaced.match(/<<<FILE:/gi) ?? []).length).toBe(1);
    expect((replaced.match(/<!doctype html>/gi) ?? []).length).toBe(1);
    expect(replaced).toContain('Fresh');
    expect(replaced).not.toContain('BTC Desk');

    // Case C: parser splices duplicate HTML tail block even if raw text arrives with two <<<FILE:>>> blocks
    const rawTwoBlocks = [
      '<<<FILE: .pipeline/design-prototype.html>>>',
      '<!doctype html><html><head><style>.a{}</style></head><body><div>Top</div>',
      '<<<END_FILE>>>',
      '<<<FILE: .pipeline/design-prototype.html>>>',
      '<div>Bottom</div></body></html>',
      '<<<END_FILE>>>',
    ].join('\n');
    const parsedTwo = parseStructuredJson(rawTwoBlocks);
    expect(parsedTwo.files).toHaveLength(1);
    expect(parsedTwo.files[0]!.content).toContain('<style>.a{}</style>');
    expect(parsedTwo.files[0]!.content).toContain('<div>Bottom</div></body></html>');

    // Case D: severed headless HTML tail fragment is hard-blocked by validateFileWriteIntegrity
    const ws = makeTempDir('ff-html-tail-');
    const headlessTail = '</main><script>console.log(1)</script></body></html>';
    const err = validateFileWriteIntegrity(ws, '.pipeline/design-prototype.html', headlessTail);
    expect(err).toContain('TRUNCATED_HTML_FRAGMENT');
    expect(validateFileWriteIntegrity(ws, '.pipeline/design-prototype.html', '<div>partial</div>')).toContain('TRUNCATED_HTML_FILE');
    expect(validateFileWriteIntegrity(ws, '.pipeline/design-prototype.html', '<!doctype html><html><body>ok</body></html>')).toBeNull();
  });

  it('auto-closes completed unclosed HTML blocks and guards against shorter truncated restarts', () => {
    const completeHtmlNoEnd = '<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html><html><body><h1>Done</h1></body></html>';
    const closed = autoCloseCompletedFencedBlock(completeHtmlNoEnd, 'end_turn');
    expect(closed).toContain('<<<END_FILE>>>');

    // Genuinely hit max_tokens or missing </html> must stay unclosed for continuation
    expect(autoCloseCompletedFencedBlock(completeHtmlNoEnd, 'max_tokens')).toBe(completeHtmlNoEnd);
    const incompleteHtml = '<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html><html><body><h1>Half';
    expect(autoCloseCompletedFencedBlock(incompleteHtml, 'end_turn')).toBe(incompleteHtml);

    // A shorter truncated restart must NOT clobber an already complete or longer earlier block
    const shorterTruncatedRestart = '<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html><html><body><p>Cut';
    expect(mergeContinuationChunk(completeHtmlNoEnd, shorterTruncatedRestart)).toBe(completeHtmlNoEnd);
    const longerIncomplete = '<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html><html><body><p>' + 'x'.repeat(200);
    expect(mergeContinuationChunk(longerIncomplete, shorterTruncatedRestart)).toBe(longerIncomplete);
  });
});
