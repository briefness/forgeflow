import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GateLayer } from './types.js';

export type LoopGuardVerdict =
  | 'continue'
  | 'stop_no_op'
  | 'stop_duplicate_error'
  | 'stop_oscillation'
  | 'stop_blast_radius'
  | 'stop_stagnation'
  | 'revert_regression'
  | 'revert_band_aid';

export type RepairStrategy = 'targeted_patch' | 'clean_slate_rethink' | 'architectural_escalation';

export interface RepairHistoryEntry {
  attemptNo: number;
  gateLayer: GateLayer;
  errorFingerprint: string;
  errorExcerpt: string;
  rootCause: string;
  stateHash: string;
  verdict: LoopGuardVerdict;
}

export interface PersistedRepairAttemptSeed {
  attemptNo: number;
  gateLayer: GateLayer;
  errorFingerprint: string;
  errorSummary: string;
  rootCause: string;
  loopVerdict: LoopGuardVerdict;
}

const GATE_SEVERITY_RANK: Record<GateLayer, number> = {
  L1_SECURITY: 1,
  L1_STATIC: 2,
  L2_TEST: 3,
  L3_E2E: 4,
  L4_DEPLOY: 5,
};

/**
 * Returns true when a repair either passed all active gates (`nextLayer === null`)
 * or strictly advanced past the failing gate layer without regressing to an earlier layer.
 */
export function hasGateLayerProgressed(
  previousLayer: GateLayer,
  nextLayer: GateLayer | null
): boolean {
  if (nextLayer === null) return true;
  return GATE_SEVERITY_RANK[nextLayer] > GATE_SEVERITY_RANK[previousLayer];
}

/**
 * Escalates repair strategy across attempts so the agent doesn't repeat the same blind spot
 * or stack messy band-aid patches on top of earlier failed patches.
 */
export function selectRepairStrategy(attemptNo: number): {
  strategy: RepairStrategy;
  instruction: string;
} {
  if (attemptNo <= 1) {
    return {
      strategy: 'targeted_patch',
      instruction:
        'Strategy [1/3 CAUSAL_ROOT_CAUSE_FIX]: Trace the exact fault origin from the Causal Fault Localization block below (upstream schema/domain/export contract, NOT downstream call-site symptom). Fix the root cause cleanly — NEVER use empty catch {}, @ts-ignore, setTimeout sleeps, or hardcoded test values.',
    };
  }
  if (attemptNo === 2) {
    return {
      strategy: 'clean_slate_rethink',
      instruction:
        'Strategy [2/3 FIRST_PRINCIPLES_CONTRACT_ALIGNMENT]: Attempt #1 did not resolve the underlying defect. Stop patching around the previous edit — re-verify SQL DDL <-> Repository <-> Domain Service <-> HTTP Route <-> Frontend API contracts in .pipeline/02-spec.md and align the mismatched data/state contract at its single source of truth.',
    };
  }
  return {
    strategy: 'architectural_escalation',
    instruction:
      'Strategy [3/3 HOLISTIC_INVARIANT_REPAIR]: Final automated attempt before human escalation. Audit the full module dependency chain, transaction boundaries, and state invariants holistically; remove any accumulated band-aid branches and restore a clean, minimal, invariant-preserving implementation.',
  };
}

/**
 * Extracts normalized workspace-relative file paths touched in a unified git diff.
 */
export function extractTouchedFilesFromDiff(gitDiff: string): string[] {
  const touched: string[] = [];
  for (const line of gitDiff.split('\n')) {
    const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    const rel = m?.[2]?.trim();
    if (rel && !touched.includes(rel)) {
      touched.push(rel);
    }
  }
  return touched;
}

/**
 * Inspects newly added (+) lines in a repair git diff for classic band-aid / error-hiding anti-patterns
 * (inspired by SWE-bench / OpenHands anti-reward-hacking & root-cause quality guards):
 *  - Compiler/linter suppression (@ts-ignore, @ts-nocheck, eslint-disable) added to hide errors
 *  - Silent exception swallowing (empty catch {} or .catch(() => {}))
 *  - Unresolved merge/diff conflict markers leaked into code
 *  - Blind race-condition sleep timers (setTimeout(..., 100..1500)) added inside backend domain/server code
 */
export function detectBandAidPatchSmells(gitDiff: string): string[] {
  const smells: string[] = [];
  const pushUnique = (msg: string) => {
    if (!smells.includes(msg)) smells.push(msg);
  };

  let currentFile = '';
  for (const line of gitDiff.split('\n')) {
    const header = line.match(/^diff --git a\/.+? b\/(.+)$/);
    if (header?.[1]) {
      currentFile = header[1].trim();
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (currentFile.endsWith('.md') || currentFile.startsWith('.pipeline/')) continue;

    const added = line.slice(1);
    if (/@ts-ignore\b|@ts-nocheck\b|eslint-disable(?:-next-line|-line)?\b/.test(added)) {
      pushUnique(
        `${currentFile || 'patch'}: 新增静态检查屏蔽注释 (@ts-ignore / eslint-disable) 掩盖错误而非修复类型/契约`
      );
    }
    if (
      /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(added) ||
      /\.catch\(\s*\(\s*\)\s*=>\s*(?:\{\s*\}|null|undefined)\s*\)/.test(added)
    ) {
      pushUnique(`${currentFile || 'patch'}: 新增空 catch 吞掉异常以掩盖故障症状`);
    }
    if (/^[ \t]*(?:<<<<<<<|=======|>>>>>>>)(?:[ \t]+(?:SEARCH|REPLACE|HEAD))?[ \t]*$/.test(added)) {
      pushUnique(`${currentFile || 'patch'}: 写入了未解决的冲突标记 (<<<<<<< / ======= / >>>>>>>)`);
    }
    if (
      /^(?:src|backend|server)\//.test(currentFile) &&
      /\bnew\s+Promise\s*\(\s*\(?r(?:esolve)?\)?\s*=>\s*setTimeout\(/.test(added)
    ) {
      pushUnique(`${currentFile}: 在后端逻辑中引入盲目 setTimeout 延迟补丁掩盖时序/事务根因`);
    }
  }

  return smells;
}

function collectExportedSymbols(fileContent: string): string[] {
  const exports: string[] = [];
  const add = (sym: string) => {
    if (sym && !exports.includes(sym)) exports.push(sym);
  };
  for (const line of fileContent.split(/\r?\n/)) {
    const direct = line.match(
      /^\s*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/
    );
    if (direct?.[1]) add(direct[1]);
    if (/^\s*export\s+default\b/.test(line)) add('default');
    const namedList = line.match(/^\s*export\s*\{([^}]+)\}/);
    if (namedList?.[1]) {
      for (const part of namedList[1].split(',')) {
        const alias = part.trim().split(/\s+as\s+/i);
        const exportedName = (alias[1] ?? alias[0] ?? '').trim();
        if (exportedName) add(exportedName);
      }
    }
  }
  return exports;
}

/**
 * Extracts ONLY failing blocks & error diagnostics from verbose TAP (`node --test`),
 * Vitest/Jest, or Node compiler output, stripping passing `ok N - ...` subtest blocks.
 * Ensures both error fingerprinting and LLM repair prompts focus on the true remaining
 * failures rather than getting truncated inside passing `AC-1` TAP headers.
 */
export function extractFocusedFailureLog(rawError: string, maxChars = 4000): string {
  const cleanedRaw = rawError
    .replace(/^\s*\(node:\d+\)\s*ExperimentalWarning:[^\n]*\n?/gim, '')
    .replace(/^\s*\(Use `node --trace-warnings[^\n]*\n?/gim, '')
    .trim();
  if (!cleanedRaw) return '';

  const lines = cleanedRaw.split(/\r?\n/);
  const looksLikeTap =
    lines.some((l) => /^\s*not ok \d+\b/.test(l)) &&
    (lines.some((l) => /^\s*ok \d+\b/.test(l)) || lines.some((l) => /^TAP version \d+/i.test(l)));

  if (!looksLikeTap) {
    return cleanedRaw.slice(0, maxChars);
  }

  const kept: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (/^not ok \d+\b/.test(trimmed)) {
      const prevLine = i > 0 ? lines[i - 1]?.trim() ?? '' : '';
      if (prevLine.startsWith('# Subtest:') && kept[kept.length - 1] !== lines[i - 1]) {
        kept.push(lines[i - 1]!);
      }
      kept.push(line);
      i += 1;
      // Capture indented YAML diagnostic block (`---` ... `...`) belonging to this `not ok`
      if (i < lines.length && lines[i]!.trim() === '---') {
        kept.push(lines[i]!);
        i += 1;
        while (i < lines.length) {
          kept.push(lines[i]!);
          const curTrim = lines[i]!.trim();
          i += 1;
          if (curTrim === '...') break;
        }
      }
      continue;
    }

    // Preserve standalone runtime errors / crash lines outside YAML blocks (e.g. SyntaxError at import time)
    if (
      /^#?\s*(?:SyntaxError|ReferenceError|TypeError|AssertionError|RangeError|Error):/i.test(
        trimmed
      ) ||
      /^#\s+at\s+/.test(trimmed)
    ) {
      kept.push(line);
    }
    i += 1;
  }

  const focused = kept.join('\n').trim();
  return (focused || cleanedRaw).slice(0, maxChars);
}

/**
 * AutoCodeRover / Claude-Code-inspired deterministic Causal Fault Localization:
 * Parses stack-trace `file:line` sites from FAILING gate output (stripping passing TAP noise),
 * extracts exact +/-12 line code windows, verifies cross-module local `import` <-> `export`
 * symbol contracts, automatically follows `read('...')` targets inside failing acceptance tests
 * (pinpointing exact offending lines for `assert.doesNotMatch` / `assert.match`), and links
 * failing `AC-*` specs so `repair-engineer` fixes the true upstream root cause on Attempt #1.
 */
export function diagnoseCausalFaultContext(
  workspacePath: string,
  gateLayer: GateLayer,
  errorOutput: string
): string {
  if (!fs.existsSync(workspacePath) || !errorOutput.trim()) return '';

  const focusedError = extractFocusedFailureLog(errorOutput, 5000);
  const sections: string[] = [
    `[CAUSAL FAULT LOCALIZATION & CONTRACT TRACE — Gate ${gateLayer}]`,
  ];

  // 1. Extract workspace file:line locations from FAILING output first, falling back to full output
  const normalizedWs = workspacePath.replace(/\\/g, '/').replace(/\/$/, '');
  const hits: { relPath: string; lineNo: number }[] = [];
  const addHit = (candidateRel: string, lineNo: number) => {
    const cleanRel = candidateRel
      .replace(/^file:\/\//, '')
      .replace(/\\/g, '/')
      .replace(new RegExp(`^${normalizedWs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '')
      .replace(/^\.\//, '')
      .trim();
    if (!cleanRel || cleanRel.startsWith('node:') || cleanRel.includes('node_modules/')) return;
    const abs = path.resolve(workspacePath, cleanRel);
    if (!abs.startsWith(path.resolve(workspacePath) + path.sep) || !fs.existsSync(abs)) return;
    if (!fs.statSync(abs).isFile()) return;
    if (!hits.some((h) => h.relPath === cleanRel && Math.abs(h.lineNo - lineNo) <= 6)) {
      hits.push({ relPath: cleanRel, lineNo: Math.max(1, lineNo) });
    }
  };

  const scanForHits = (sourceText: string) => {
    const locRegex = /((?:file:\/\/)?[^\s()'":]+?\.[a-zA-Z0-9]+):(\d+)(?::\d+)?/g;
    let m: RegExpExecArray | null = locRegex.exec(sourceText);
    while (m && hits.length < 4) {
      addHit(m[1]!, Number(m[2]!));
      m = locRegex.exec(sourceText);
    }
  };
  scanForHits(focusedError);
  if (hits.length === 0) {
    scanForHits(errorOutput);
  }

  // 2. For each pinpointed fault file, extract exact numbered window, import/export check,
  //    and (for failing test files) auto-inspect referenced target files & regex assertions!
  for (const hit of hits) {
    try {
      const abs = path.join(workspacePath, hit.relPath);
      const raw = fs.readFileSync(abs, 'utf8');
      const allLines = raw.split(/\r?\n/);
      const isTestFile = /(?:^|\/)(?:tests?|__tests__)\/|\.test\.|\.spec\./i.test(hit.relPath);
      const start = Math.max(1, hit.lineNo - (isTestFile ? 4 : 10));
      const end = Math.min(allLines.length, hit.lineNo + (isTestFile ? 18 : 10));
      const snippet: string[] = [`Fault Site: ${hit.relPath}:${hit.lineNo}`];
      for (let ln = start; ln <= end; ln += 1) {
        const marker = ln === hit.lineNo ? '>>' : '  ';
        snippet.push(`${marker} ${String(ln).padStart(4, ' ')} | ${allLines[ln - 1] ?? ''}`);
      }

      // Claude-style auto-read: when a failing test calls read('path') / exists('path') / readFileSync(..., 'path'),
      // inspect the target file and pinpoint exact lines matching assert.doesNotMatch / assert.match regexes!
      if (isTestFile) {
        const testWindow = allLines.slice(start - 1, end).join('\n');
        const referencedFiles = new Set<string>();
        for (const rm of testWindow.matchAll(
          /\b(?:read|exists|readFileSync)\s*\([^)'"`\n]*['"`]([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)['"`]/g
        )) {
          if (rm[1]) referencedFiles.add(rm[1].replace(/^\.\//, ''));
        }
        const doesNotMatchRegexes: { pattern: string; flags: string }[] = [];
        for (const dm of testWindow.matchAll(
          /assert\.doesNotMatch\s*\([^,\n]+,\s*\/((?:\\\/|[^/\n])+)\/([gimsuy]*)/g
        )) {
          if (dm[1]) doesNotMatchRegexes.push({ pattern: dm[1], flags: dm[2] ?? '' });
        }
        const mustMatchRegexes: { pattern: string; flags: string }[] = [];
        for (const mm of testWindow.matchAll(
          /assert\.match\s*\([^,\n]+,\s*\/((?:\\\/|[^/\n])+)\/([gimsuy]*)/g
        )) {
          if (mm[1]) mustMatchRegexes.push({ pattern: mm[1], flags: mm[2] ?? '' });
        }

        const testTargetNotes: string[] = [];
        for (const refRel of [...referencedFiles].slice(0, 3)) {
          const refAbs = path.resolve(workspacePath, refRel);
          if (!refAbs.startsWith(path.resolve(workspacePath) + path.sep)) continue;
          if (!fs.existsSync(refAbs)) {
            testTargetNotes.push(`  ! MISSING_TARGET_FILE: failing test expects "${refRel}", which does not exist`);
            continue;
          }
          const refContent = fs.readFileSync(refAbs, 'utf8');
          const refLines = refContent.split(/\r?\n/);
          for (const rx of doesNotMatchRegexes) {
            try {
              const safeFlags = rx.flags.replace(/g/g, '');
              const lineRe = new RegExp(rx.pattern, safeFlags);
              const offending: string[] = [];
              for (let idx = 0; idx < refLines.length && offending.length < 4; idx += 1) {
                if (lineRe.test(refLines[idx]!)) {
                  offending.push(`L${idx + 1}: ${refLines[idx]!.trim().slice(0, 140)}`);
                }
              }
              if (offending.length > 0) {
                testTargetNotes.push(
                  `  ! FORBIDDEN_MATCH in ${refRel} for /${rx.pattern}/${rx.flags} -> ${offending.join(' | ')}`
                );
              }
            } catch {
              // Skip invalid regex literal
            }
          }
          for (const rx of mustMatchRegexes) {
            try {
              const checkRe = new RegExp(rx.pattern, rx.flags.replace(/g/g, ''));
              if (!checkRe.test(refContent)) {
                testTargetNotes.push(
                  `  ! MISSING_REQUIRED_PATTERN in ${refRel}: expected to match /${rx.pattern}/${rx.flags}`
                );
              }
            } catch {
              // Skip invalid regex literal
            }
          }
        }
        if (testTargetNotes.length > 0) {
          snippet.push('Auto-Inspected Target File Evidence (Read + Regex Match):', ...testTargetNotes);
        }
      }

      // Inspect local relative imports in this fault file against actual exported symbols of target modules
      const contractMismatches: string[] = [];
      const importRe = /import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g;
      let im: RegExpExecArray | null = importRe.exec(raw);
      while (im) {
        const importedSymbols = im[1]!
          .split(',')
          .map((s) => s.trim().split(/\s+as\s+/i)[0]?.trim() ?? '')
          .filter(Boolean);
        const relTarget = im[2]!;
        const targetAbs = path.resolve(path.dirname(abs), relTarget);
        if (targetAbs.startsWith(path.resolve(workspacePath) + path.sep)) {
          if (!fs.existsSync(targetAbs)) {
            contractMismatches.push(
              `  ! BROKEN_IMPORT_PATH: ${hit.relPath} imports "${relTarget}", which does NOT exist on disk`
            );
          } else {
            const targetRel = path.relative(workspacePath, targetAbs).replace(/\\/g, '/');
            const actualExports = collectExportedSymbols(fs.readFileSync(targetAbs, 'utf8'));
            const missing = importedSymbols.filter((sym) => !actualExports.includes(sym));
            if (missing.length > 0) {
              contractMismatches.push(
                `  ! CONTRACT_MISMATCH: ${hit.relPath} imports { ${missing.join(', ')} } from ${targetRel}, but ${targetRel} exports: [ ${actualExports.join(', ') || 'NONE'} ]`
              );
            }
          }
        }
        im = importRe.exec(raw);
      }

      if (contractMismatches.length > 0) {
        snippet.push('Cross-Module Contract Diagnosis:', ...contractMismatches);
      }
      sections.push(snippet.join('\n'));
    } catch {
      // Ignore unreadable file during diagnostic extraction
    }
  }

  // 3. Link failing AC-N requirement contracts from .pipeline/02-spec.md if referenced in FAILING output
  const acIds = [...new Set(focusedError.match(/\bAC-\d+\b/gi)?.map((x) => x.toUpperCase()) ?? [])];
  const specPath = path.join(workspacePath, '.pipeline/02-spec.md');
  if (acIds.length > 0 && fs.existsSync(specPath)) {
    try {
      const specLines = fs.readFileSync(specPath, 'utf8').split(/\r?\n/);
      const matchedSpecs = specLines.filter((line) =>
        acIds.some((id) => line.toUpperCase().includes(id))
      );
      if (matchedSpecs.length > 0) {
        sections.push(
          `Violated Specification Contracts (.pipeline/02-spec.md):\n${matchedSpecs
            .slice(0, 6)
            .map((l) => `  ${l.trim()}`)
            .join('\n')}`
        );
      }
    } catch {
      // Non-fatal
    }
  }

  return sections.length > 1 ? sections.join('\n\n') : '';
}

/**
 * Computes changed file count and changed line count from a unified git diff
 * to detect runaway "patch bloat" where an AI agent rewrites huge swathes of the codebase.
 */
export function measureDiffBlastRadius(gitDiff: string): {
  filesChanged: number;
  linesChanged: number;
} {
  let filesChanged = 0;
  let linesChanged = 0;
  for (const line of gitDiff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      filesChanged += 1;
    } else if (
      (line.startsWith('+') && !line.startsWith('+++')) ||
      (line.startsWith('-') && !line.startsWith('---'))
    ) {
      linesChanged += 1;
    }
  }
  return { filesChanged, linesChanged };
}

/**
 * Detects transient environment flakiness (port collision, temp network timeout)
 * so we re-run once before blaming source code and triggering a phantom repair loop.
 */
export function isLikelyTransientFlake(errorOutput: string): boolean {
  return /\b(EADDRINUSE|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up)\b/i.test(errorOutput);
}

/**
 * Extracts high-signal failure lines from verbose TAP / Node / compiler output
 * (stripping `TAP version 13`, Node `ExperimentalWarning`, and passing `ok N -` lines)
 * so episodic memory always preserves the actual failing assertion or stack message.
 */
export function extractSalientErrorExcerpt(rawError: string, maxChars = 320): string {
  const lines = rawError
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (/^TAP version \d+$/i.test(l)) return false;
      if (/^\(node:\d+\)\s*ExperimentalWarning:/i.test(l)) return false;
      if (/^\(Use `node --trace-warnings/i.test(l)) return false;
      if (/^1\.\.\d+$/.test(l)) return false;
      if (/^ok \d+\b/i.test(l)) return false;
      if (/^#\s*(?:tests|suites|pass|cancelled|skipped|todo|duration_ms)\b/i.test(l)) return false;
      return true;
    });

  if (lines.length === 0) {
    return rawError.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  }

  const anchorIdx = lines.findIndex((l) =>
    /^(?:not ok \d+\b|AssertionError\b|SyntaxError\b|TypeError\b|ReferenceError\b|Error:|\[[A-Z0-9_-]+\])/i.test(
      l
    )
  );
  const startIdx = anchorIdx > 0 ? Math.max(0, anchorIdx - 1) : 0;
  return lines.slice(startIdx, startIdx + 8).join(' | ').slice(0, maxChars);
}

/**
 * Normalizes volatile runtime details (timestamps, temp file paths, UUIDs, ports, PIDs, durations)
 * AFTER stripping passing TAP `ok` subtests so the fingerprint hashes ONLY the active failing assertions.
 * That guarantees fixing AC-2 while AC-5 still fails yields a distinct fingerprint (forward progress),
 * while repeating the exact same failing test yields an identical fingerprint (loop detected).
 */
export function normalizeErrorFingerprint(layer: GateLayer, rawError: string): string {
  const focused = extractFocusedFailureLog(rawError, 2400);
  const normalized = focused
    .replace(/\(node:\d+\)\s*ExperimentalWarning:[^\n]*/g, '')
    .replace(/\(Use `node --trace-warnings[^\n]*/g, '')
    .replace(/\(node:\d+\)/g, '(node:<PID>)')
    .replace(/duration_ms[:\s]*[\d.]+/gi, 'duration_ms:<DUR>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|µs|us)\b/gi, '<DUR>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<TS>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/\/tmp\/[^\s:'"]+/g, '<TMP_PATH>')
    .replace(/\/var\/folders\/[^\s:'"]+/g, '<TMP_PATH>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<HEX>')
    .replace(/\b\d{10,13}\b/g, '<EPOCH>')
    .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<PORT>')
    .replace(/\bpid\s*=?\s*\d+/gi, 'pid=<PID>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);

  return crypto
    .createHash('sha256')
    .update(`${layer}::${normalized}`)
    .digest('hex')
    .slice(0, 16);
}

const STATE_HASH_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'data',
  '.pipeline',
  'coverage',
]);

/**
 * Computes a deterministic content-addressed hash of all workspace source files (excluding .pipeline/)
 * to detect A -> B -> A state oscillation across repair attempts regardless of intermediate git commits.
 */
export function computeWorkspaceStateHash(workspacePath: string): string {
  try {
    if (!fs.existsSync(workspacePath)) {
      return crypto.randomBytes(8).toString('hex');
    }
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (STATE_HASH_IGNORED_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          files.push(path.relative(workspacePath, abs).replace(/\\/g, '/'));
        }
      }
    };
    walk(workspacePath);
    files.sort();

    const hasher = crypto.createHash('sha256');
    for (const rel of files) {
      const abs = path.join(workspacePath, rel);
      const stat = fs.statSync(abs);
      hasher.update(`FILE:${rel}:${stat.size}\n`);
      if (stat.size <= 512 * 1024) {
        hasher.update(fs.readFileSync(abs));
      }
      hasher.update('\n');
    }
    return hasher.digest('hex').slice(0, 16);
  } catch {
    return crypto.randomBytes(8).toString('hex');
  }
}

export class RepairLoopGuard {
  private readonly visitedStates = new Set<string>();
  private readonly errorCounts = new Map<string, number>();
  private readonly history: RepairHistoryEntry[] = [];
  private lastErrorFingerprint: string | null = null;
  private sameLayerStreak = 0;
  private readonly sameLayerFileTouchCounts = new Map<string, number>();
  private readonly maxFilesPerRepair: number;
  private readonly maxLinesPerRepair: number;

  constructor(
    initialStateHash: string,
    limits?: { maxFilesPerRepair?: number; maxLinesPerRepair?: number }
  ) {
    this.visitedStates.add(initialStateHash);
    // Note: DirectApiAgentRunner applies full-file <<<FILE>>> replacements where unified git diff
    // counts BOTH deleted (-) and added (+) lines (e.g. replacing a 150-line file with 320 lines = 470 diff lines).
    // 8 files / 800 diff lines accommodates 1-2 full modular file replacements while still catching >900-line runaway rewrites.
    this.maxFilesPerRepair = limits?.maxFilesPerRepair ?? 8;
    this.maxLinesPerRepair = limits?.maxLinesPerRepair ?? 800;
  }

  /**
   * Re-hydrates episodic memory and fingerprint counters from SQLite `repair_attempts`
   * so resuming an interrupted or human-reviewed run NEVER suffers amnesia or resets its trajectory history.
   */
  hydrateFromPersistedAttempts(
    persisted: PersistedRepairAttemptSeed[],
    options?: { clearTerminalBlockForHumanOverride?: boolean }
  ): void {
    for (const item of persisted) {
      const excerptPrefix =
        item.loopVerdict === 'revert_band_aid'
          ? 'BAND_AID_REJECTED (previous superficial band-aid was auto-reverted — fix true root cause): '
          : item.loopVerdict === 'revert_regression' && !item.errorSummary.startsWith('[REVERTED')
            ? 'REGRESSION_REVERTED (previous patch broke an earlier gate and was rolled back — preserve existing passing tests!): '
            : '';
      this.history.push({
        attemptNo: item.attemptNo,
        gateLayer: item.gateLayer,
        errorFingerprint: item.errorFingerprint,
        errorExcerpt: extractSalientErrorExcerpt(`${excerptPrefix}${item.errorSummary}`, 320),
        rootCause: item.rootCause,
        stateHash: `persisted-${item.attemptNo}`,
        verdict: item.loopVerdict,
      });
      if (
        !options?.clearTerminalBlockForHumanOverride &&
        item.loopVerdict !== 'revert_band_aid' &&
        item.loopVerdict !== 'revert_regression'
      ) {
        this.errorCounts.set(
          item.errorFingerprint,
          (this.errorCounts.get(item.errorFingerprint) ?? 0) + 1
        );
        this.lastErrorFingerprint = item.errorFingerprint;
      }
    }
  }

  recordInitialFailure(layer: GateLayer, rawError: string): string {
    const fp = normalizeErrorFingerprint(layer, rawError);
    this.lastErrorFingerprint = fp;
    this.errorCounts.set(fp, Math.max(1, this.errorCounts.get(fp) ?? 0));
    return fp;
  }

  /**
   * Evaluates a repair attempt BEFORE moving to the next round.
   * Structurally prevents:
   *  1) Runaway patch bloat (blast-radius explosion)
   *  2) Band-aid / error-suppression hacks (@ts-ignore, empty catch {}, conflict markers, backend sleep timers)
   *  3) No-op patches (empty diff)
   *  4) A -> B -> A state oscillation (revisiting an earlier failed workspace hash)
   *  5) Identical error fingerprint repeating with zero progress
   *  6) Gate layer regression (e.g. L2 test bug degraded into L1 syntax/security breakage)
   *  7) Lateral whack-a-mole stagnation (3+ patches thrashing the same file inside the same gate layer)
   */
  evaluateAttempt(params: {
    attemptNo: number;
    previousLayer: GateLayer;
    nextLayer: GateLayer | null;
    nextError: string | null;
    rootCause: string;
    gitDiff: string;
    postStateHash: string;
    allowModularRefactorSplit?: boolean;
  }): { verdict: LoopGuardVerdict; reason: string; errorFingerprint: string } {
    const cleanDiff = params.gitDiff.trim();

    // 0. Blast-radius runaway check (widens quota ONLY when splitting a GOD_FILE_MONOLITH into focused modules!)
    const effectiveMaxFiles = params.allowModularRefactorSplit
      ? Math.max(this.maxFilesPerRepair, 12)
      : this.maxFilesPerRepair;
    const effectiveMaxLines = params.allowModularRefactorSplit
      ? Math.max(this.maxLinesPerRepair, 1600)
      : this.maxLinesPerRepair;
    const blast = measureDiffBlastRadius(cleanDiff);
    if (blast.filesChanged > effectiveMaxFiles || blast.linesChanged > effectiveMaxLines) {
      const fp = params.nextLayer
        ? normalizeErrorFingerprint(params.nextLayer, params.nextError ?? '')
        : 'BLAST_RADIUS';
      this.pushHistory(
        params.attemptNo,
        params.nextLayer ?? params.previousLayer,
        fp,
        params.nextError ?? '',
        params.rootCause,
        params.postStateHash,
        'stop_blast_radius'
      );
      return {
        verdict: 'stop_blast_radius',
        reason: `单次修复改动爆炸半径超标（修改 ${blast.filesChanged} 个文件 / ${blast.linesChanged} 行，上限 ${effectiveMaxFiles} 文件 / ${effectiveMaxLines} 行），已拦截回滚防止补丁膨胀破坏架构。`,
        errorFingerprint: fp,
      };
    }

    // 0b. Anti-Band-Aid Guard: reject superficial suppression / empty-catch / sleep hacks even if they silenced the gate!
    const bandAidSmells = detectBandAidPatchSmells(cleanDiff);
    if (bandAidSmells.length > 0) {
      const fp = params.nextLayer
        ? normalizeErrorFingerprint(params.nextLayer, params.nextError ?? '')
        : 'BAND_AID_REJECTED';
      const detail = bandAidSmells.join('；');
      this.pushHistory(
        params.attemptNo,
        params.nextLayer ?? params.previousLayer,
        fp,
        `BAND_AID_REJECTED: ${detail}`,
        params.rootCause,
        params.postStateHash,
        'revert_band_aid'
      );
      return {
        verdict: 'revert_band_aid',
        reason: `拦截治标不治本的创可贴式补丁（${detail}），已自动回滚并强制下一轮从根因契约修复。`,
        errorFingerprint: fp,
      };
    }

    // Passed all gates cleanly within safe blast radius and zero band-aid smells!
    if (params.nextLayer === null) {
      this.visitedStates.add(params.postStateHash);
      this.sameLayerStreak = 0;
      this.sameLayerFileTouchCounts.clear();
      this.history.push({
        attemptNo: params.attemptNo,
        gateLayer: params.previousLayer,
        errorFingerprint: 'PASSED',
        errorExcerpt: '',
        rootCause: params.rootCause,
        stateHash: params.postStateHash,
        verdict: 'continue',
      });
      return { verdict: 'continue', reason: '全部门禁与代码质量检查通过', errorFingerprint: 'PASSED' };
    }

    const nextFp = normalizeErrorFingerprint(params.nextLayer, params.nextError ?? '');

    // 1. No-op patch detection
    if (!cleanDiff || cleanDiff === '(no working diff captured)') {
      this.pushHistory(params.attemptNo, params.nextLayer, nextFp, params.nextError ?? '', params.rootCause, params.postStateHash, 'stop_no_op');
      return {
        verdict: 'stop_no_op',
        reason: '修复 Agent 未产生任何有效源码改动（空补丁），判定无进展，立即中止重试防止空转。',
        errorFingerprint: nextFp,
      };
    }

    // 2. A -> B -> A state oscillation detection
    if (this.visitedStates.has(params.postStateHash)) {
      this.pushHistory(params.attemptNo, params.nextLayer, nextFp, params.nextError ?? '', params.rootCause, params.postStateHash, 'stop_oscillation');
      return {
        verdict: 'stop_oscillation',
        reason: `检测到状态振荡死循环（代码状态哈希 ${params.postStateHash} 与历史失败快照完全重复），立即熔断防 A↔B 往复修改。`,
        errorFingerprint: nextFp,
      };
    }
    this.visitedStates.add(params.postStateHash);

    // 3. Consecutive or repeated identical error fingerprint detection
    const seenCount = (this.errorCounts.get(nextFp) ?? 0) + 1;
    this.errorCounts.set(nextFp, seenCount);
    if (nextFp === this.lastErrorFingerprint || seenCount >= 2) {
      this.pushHistory(params.attemptNo, params.nextLayer, nextFp, params.nextError ?? '', params.rootCause, params.postStateHash, 'stop_duplicate_error');
      return {
        verdict: 'stop_duplicate_error',
        reason: `错误指纹 ${nextFp} 在修复后重复出现（第 ${seenCount} 次），说明当前修复方向未触及根因，提前熔断交人工。`,
        errorFingerprint: nextFp,
      };
    }
    this.lastErrorFingerprint = nextFp;

    // 4. Regression detection (repair broke an earlier/lower gate layer)
    if (GATE_SEVERITY_RANK[params.nextLayer] < GATE_SEVERITY_RANK[params.previousLayer]) {
      this.pushHistory(params.attemptNo, params.nextLayer, nextFp, params.nextError ?? '', params.rootCause, params.postStateHash, 'revert_regression');
      return {
        verdict: 'revert_regression',
        reason: `修复引发门禁倒退（从 ${params.previousLayer} 恶化为 ${params.nextLayer}），已自动回滚本次错误补丁并注入教训后再试。`,
        errorFingerprint: nextFp,
      };
    }

    // 5. Lateral whack-a-mole stagnation detection (repeatedly patching the same file inside the same gate layer without advancing)
    if (params.nextLayer === params.previousLayer) {
      this.sameLayerStreak += 1;
      const touched = extractTouchedFilesFromDiff(cleanDiff);
      let thrashedFile: string | null = null;
      for (const f of touched) {
        const count = (this.sameLayerFileTouchCounts.get(f) ?? 0) + 1;
        this.sameLayerFileTouchCounts.set(f, count);
        if (count >= 3 && !thrashedFile) {
          thrashedFile = f;
        }
      }
      if (this.sameLayerStreak >= 3 && thrashedFile) {
        this.pushHistory(
          params.attemptNo,
          params.nextLayer,
          nextFp,
          params.nextError ?? '',
          params.rootCause,
          params.postStateHash,
          'stop_stagnation'
        );
        return {
          verdict: 'stop_stagnation',
          reason: `检测到打地鼠式横向修补停滞（连续 ${this.sameLayerStreak} 轮停留在 ${params.nextLayer} 层反复修改 ${thrashedFile}，按下葫芦浮起瓢），已提前熔断防止无效叠加补丁。`,
          errorFingerprint: nextFp,
        };
      }
    } else {
      // Strictly advanced to a higher gate layer (e.g. L1_STATIC -> L2_TEST -> L3_E2E): reset lateral streak!
      this.sameLayerStreak = 0;
      this.sameLayerFileTouchCounts.clear();
    }

    this.pushHistory(params.attemptNo, params.nextLayer, nextFp, params.nextError ?? '', params.rootCause, params.postStateHash, 'continue');
    return {
      verdict: 'continue',
      reason: `错误指纹已推进至新问题 (${nextFp})，允许进入下一轮修复`,
      errorFingerprint: nextFp,
    };
  }

  /**
   * Progress-aware stuckness predicate (OpenHands / SWE-agent / Claude Code pattern):
   * Returns true only when recent repair rounds are strictly advancing to distinct error fingerprints
   * without repeats, oscillation, band-aid reverts, or stagnation — allowing safe adaptive budget
   * extension so real multi-bug integration slices finish cleanly without false-positive interrupts.
   */
  isMakingMonotonicProgress(): boolean {
    if (this.history.length === 0) return false;
    const latest = this.history[this.history.length - 1];
    if (!latest || latest.verdict !== 'continue') return false;
    for (const count of this.errorCounts.values()) {
      if (count > 1) return false;
    }
    const recent = this.history.slice(-3);
    if (recent.some((h) => h.verdict !== 'continue')) return false;
    return true;
  }

  formatEpisodicMemory(): string {
    if (this.history.length === 0) return '';
    const lines = ['PREVIOUS REPAIR ATTEMPTS (DO NOT REPEAT THESE FAILED APPROACHES):'];
    for (const h of this.history) {
      const outcomeLabel =
        h.verdict === 'revert_regression'
          ? `REVERTED because patch regressed ${h.gateLayer}`
          : h.verdict === 'revert_band_aid'
            ? 'REVERTED band-aid anti-pattern'
            : 'still failed';
      lines.push(
        `- Attempt #${h.attemptNo} [${h.gateLayer}, fp=${h.errorFingerprint}, verdict=${h.verdict}]: tried "${h.rootCause}" -> ${outcomeLabel} (${h.errorExcerpt.slice(0, 260)})`
      );
    }
    return lines.join('\n');
  }

  private pushHistory(
    attemptNo: number,
    gateLayer: GateLayer,
    errorFingerprint: string,
    errorExcerpt: string,
    rootCause: string,
    stateHash: string,
    verdict: LoopGuardVerdict
  ): void {
    this.history.push({
      attemptNo,
      gateLayer,
      errorFingerprint,
      errorExcerpt: extractSalientErrorExcerpt(errorExcerpt, 320),
      rootCause,
      stateHash,
      verdict,
    });
  }
}
