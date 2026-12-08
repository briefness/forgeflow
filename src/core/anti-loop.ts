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
  | 'revert_regression';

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
        'Strategy [1/3 TARGETED_PATCH]: Locate the exact root cause and apply the smallest clean fix without band-aid workarounds.',
    };
  }
  if (attemptNo === 2) {
    return {
      strategy: 'clean_slate_rethink',
      instruction:
        'Strategy [2/3 CLEAN_SLATE_RETHINK]: Previous targeted patch did not solve the issue. Re-read .pipeline/02-spec.md and rethink your hypothesis from first principles instead of layering more if/else patches.',
    };
  }
  return {
    strategy: 'architectural_escalation',
    instruction:
      'Strategy [3/3 ARCHITECTURAL_ESCALATION]: Final automated attempt. Inspect data flow, schema contracts, and module boundaries holistically; keep blast radius strictly minimal.',
  };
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
 * Normalizes volatile runtime details (timestamps, temp file paths, UUIDs, ports, PIDs, durations)
 * so the same underlying bug hashes to a stable fingerprint across repair rounds.
 */
export function normalizeErrorFingerprint(layer: GateLayer, rawError: string): string {
  const normalized = rawError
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
    .slice(0, 800);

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

  recordInitialFailure(layer: GateLayer, rawError: string): string {
    const fp = normalizeErrorFingerprint(layer, rawError);
    this.lastErrorFingerprint = fp;
    this.errorCounts.set(fp, (this.errorCounts.get(fp) ?? 0) + 1);
    return fp;
  }

  /**
   * Evaluates a repair attempt BEFORE moving to the next round.
   * Structurally prevents:
   *  1) Runaway patch bloat (blast-radius explosion)
   *  2) No-op patches (empty diff)
   *  3) A -> B -> A state oscillation (revisiting an earlier failed workspace hash)
   *  4) Identical error fingerprint repeating with zero progress
   *  5) Gate layer regression (e.g. L2 test bug degraded into L1 syntax/security breakage)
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

    // Passed all gates cleanly within safe blast radius!
    if (params.nextLayer === null) {
      this.visitedStates.add(params.postStateHash);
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

    this.pushHistory(params.attemptNo, params.nextLayer, nextFp, params.nextError ?? '', params.rootCause, params.postStateHash, 'continue');
    return {
      verdict: 'continue',
      reason: `错误指纹已推进至新问题 (${nextFp})，允许进入下一轮修复`,
      errorFingerprint: nextFp,
    };
  }

  formatEpisodicMemory(): string {
    if (this.history.length === 0) return '';
    const lines = ['PREVIOUS REPAIR ATTEMPTS (DO NOT REPEAT THESE FAILED APPROACHES):'];
    for (const h of this.history) {
      lines.push(
        `- Attempt #${h.attemptNo} [${h.gateLayer}, fp=${h.errorFingerprint}, verdict=${h.verdict}]: tried "${h.rootCause}" -> still failed (${h.errorExcerpt.slice(0, 160)})`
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
      errorExcerpt: errorExcerpt.slice(0, 300),
      rootCause,
      stateHash,
      verdict,
    });
  }
}
