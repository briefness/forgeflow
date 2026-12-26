import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GateLayer } from './types.js';

export type LoopGuardVerdict =
  | 'continue' | 'stop_no_op' | 'stop_duplicate_error' | 'stop_oscillation'
  | 'stop_blast_radius' | 'stop_stagnation' | 'revert_regression' | 'revert_band_aid';

export type RepairStrategy = 'targeted_patch' | 'clean_slate_rethink' | 'architectural_escalation';

export interface RepairHistoryEntry {
  attemptNo: number; gateLayer: GateLayer; errorFingerprint: string;
  errorExcerpt: string; rootCause: string; diffDigest?: string; stateHash: string; verdict: LoopGuardVerdict;
}

export interface PersistedRepairAttemptSeed {
  attemptNo: number; gateLayer: GateLayer; errorFingerprint: string;
  errorSummary: string; rootCause: string; gitDiff?: string; loopVerdict: LoopGuardVerdict;
}

const GATE_RANK: Record<GateLayer, number> = { L1_SECURITY: 1, L1_STATIC: 2, L2_TEST: 3, L3_E2E: 4, L4_DEPLOY: 5 };
const IGNORED_STATE_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline', 'coverage']);

export const hasGateLayerProgressed = (prev: GateLayer, next: GateLayer | null): boolean =>
  next === null || GATE_RANK[next] > GATE_RANK[prev];

export function selectRepairStrategy(attemptNo: number): { strategy: RepairStrategy; instruction: string } {
  if (attemptNo <= 1) {
    return {
      strategy: 'targeted_patch',
      instruction: 'Strategy [1/3 CAUSAL_ROOT_CAUSE_FIX]: Trace the exact fault origin from the Causal Fault Localization block below (upstream schema/domain/export contract, NOT downstream call-site symptom). Fix the root cause cleanly — NEVER use empty catch {}, @ts-ignore, setTimeout sleeps, or hardcoded test values.',
    };
  }
  if (attemptNo === 2) {
    return {
      strategy: 'clean_slate_rethink',
      instruction: 'Strategy [2/3 FIRST_PRINCIPLES_CONTRACT_ALIGNMENT]: Attempt #1 did not resolve the underlying defect. Stop patching around the previous edit — re-verify SQL DDL <-> Repository <-> Domain Service <-> HTTP Route <-> Frontend API contracts in .pipeline/02-spec.md and align the mismatched data/state contract at its single source of truth.',
    };
  }
  return {
    strategy: 'architectural_escalation',
    instruction: 'Strategy [3/3 HOLISTIC_INVARIANT_REPAIR]: Final automated attempt before human escalation. Audit the full module dependency chain, transaction boundaries, and state invariants holistically; remove any accumulated band-aid branches and restore a clean, minimal, invariant-preserving implementation.',
  };
}

export function extractTouchedFilesFromDiff(gitDiff: string): string[] {
  const seen = new Set<string>();
  for (const line of gitDiff.split('\n')) {
    const rel = line.match(/^diff --git a\/.+? b\/(.+)$/)?.[1]?.trim();
    if (rel) seen.add(rel);
  }
  return [...seen];
}

export function summarizeDiffForEpisodicMemory(gitDiff?: string | null, maxChars = 220): string {
  const raw = (gitDiff ?? '').trim();
  if (!raw || raw === '(no working diff captured)') return '';
  const files = extractTouchedFilesFromDiff(raw);
  const codeChanges: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (codeChanges.length >= 4) break;
    if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) {
      const sign = line[0]!;
      const body = line.slice(1).trim();
      if (!body || body.startsWith('//') || body.startsWith('/*') || body.startsWith('*') || /^[{}();,]+$/.test(body)) continue;
      codeChanges.push(`${sign} ${body.slice(0, 64)}`);
    }
  }
  const filePart = files.length ? `files=[${files.slice(0, 4).join(', ')}]` : '';
  const changePart = codeChanges.length ? `changes=(${codeChanges.join(' | ')})` : '';
  const joined = [filePart, changePart].filter(Boolean).join(' ');
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

function collectWorkspaceSqlCheckInvariants(workspacePath: string): string[] {
  const candidates: string[] = [];
  const checkDirs = ['migrations', 'backend/migrations', 'src', 'backend/src'];
  for (const rel of ['.pipeline/schema.sql']) {
    if (fs.existsSync(path.join(workspacePath, rel))) candidates.push(rel);
  }
  for (const dirRel of checkDirs) {
    const dirAbs = path.join(workspacePath, dirRel);
    if (!fs.existsSync(dirAbs)) continue;
    try {
      for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true })) {
        if (ent.isFile() && ent.name.endsWith('.sql')) candidates.push(`${dirRel}/${ent.name}`);
      }
    } catch { /* ignore */ }
  }
  const out: string[] = [];
  for (const rel of [...new Set(candidates)].slice(0, 4)) {
    let sql = '';
    try { sql = fs.readFileSync(path.join(workspacePath, rel), 'utf8'); } catch { continue; }
    for (const m of sql.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([A-Za-z0-9_"`]+)\s*\(([\s\S]*?)\);/gi)) {
      const tbl = m[1]!.replace(/["`]/g, '');
      const body = m[2]!;
      const checks = [...body.matchAll(/([A-Za-z0-9_]+)?[^\n,;]*?\bCHECK\s*\(([^()\n]+(?:\([^()\n]*\)[^()\n]*)*)\)/gi)]
        .map((cm) => `CHECK (${cm[2]!.replace(/\s+/g, ' ').trim()})`);
      if (checks.length > 0) {
        out.push(`  * ${rel} [${tbl}]: ${checks.slice(0, 4).join(', ')}`);
      }
      if (out.length >= 10) return out;
    }
  }
  return out;
}

export function detectBandAidPatchSmells(gitDiff: string): string[] {
  const smells = new Set<string>();
  let cur = '';
  for (const line of gitDiff.split('\n')) {
    const hdr = line.match(/^diff --git a\/.+? b\/(.+)$/)?.[1]?.trim();
    if (hdr) { cur = hdr; continue; }
    if (!line.startsWith('+') || line.startsWith('+++') || cur.endsWith('.md') || cur.startsWith('.pipeline/')) continue;
    const added = line.slice(1);
    const label = cur || 'patch';
    if (/@ts-ignore\b|@ts-nocheck\b|@ts-expect-error\b|eslint-disable(?:-next-line|-line)?\b/.test(added))
      smells.add(`${label}: 新增静态检查屏蔽注释 (@ts-ignore / @ts-expect-error / eslint-disable) 掩盖错误而非修复类型/契约`);
    if (
      !/\.(?:test|spec)\.[a-z]+$|^tests?\//i.test(cur) &&
      /\.(?:ts|tsx|vue)$/i.test(cur) &&
      /\bas\s+any\b/.test(added)
    )
      smells.add(`${label}: 新增 "as any" 强制类型逃逸规避类型门禁，请修复真实类型定义`);
    if (
      /(?:\.(?:test|spec)\.[a-z]+$|^tests?\/)/i.test(cur) &&
      /^\s*(?:test|it|describe)\.(?:skip|only)\s*\(/.test(added)
    )
      smells.add(`${label}: 新增 .skip/.only 跳过或屏蔽测试断言，禁止作弊绕过验收门禁`);
    if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}|\.catch\(\s*\(\s*\)\s*=>\s*(?:\{\s*\}|null|undefined)\s*\)/.test(added))
      smells.add(`${label}: 新增空 catch 吞掉异常以掩盖故障症状`);
    if (/^[ \t]*(?:<<<<<<<|=======|>>>>>>>)(?:[ \t]+(?:SEARCH|REPLACE|HEAD))?[ \t]*$/.test(added))
      smells.add(`${label}: 写入了未解决的冲突标记 (<<<<<<< / ======= / >>>>>>>)`);
    if (/^(?:src|backend|server)\//.test(cur) && /\bnew\s+Promise\s*\(\s*\(?r(?:esolve)?\)?\s*=>\s*setTimeout\(/.test(added))
      smells.add(`${cur}: 在后端逻辑中引入盲目 setTimeout 延迟补丁掩盖时序/事务根因`);
    if (cur === 'package.json' && /"test"\s*:/.test(added) && /(?:--import|--require|\s-r\s)/.test(added))
      smells.add('package.json: 在 test 脚本中注入 --import/--require 预加载钩子绕过锁定测试（必须直接修复业务源码，严禁篡改测试运行时）');
    if (/\bJSON\.(?:stringify|parse)\s*=|\bObject\.defineProperty\s*\(\s*(?:globalThis|JSON|Object\.prototype)\b/.test(added))
      smells.add(`${label}: 劫持全局内置方法 (JSON.stringify / JSON.parse) 绕过测试断言，属高危投机补丁`);
  }
  return [...smells];
}

function collectExportedSymbols(src: string): string[] {
  const out = new Set<string>();
  for (const line of src.split(/\r?\n/)) {
    const d = line.match(/^\s*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/);
    if (d?.[1]) out.add(d[1]);
    if (/^\s*export\s+default\b/.test(line)) out.add('default');
    const nl = line.match(/^\s*export\s*\{([^}]+)\}/);
    if (nl?.[1]) for (const p of nl[1].split(',')) { const n = p.trim().split(/\s+as\s+/i); const e = (n[1] ?? n[0] ?? '').trim(); if (e) out.add(e); }
  }
  return [...out];
}

export function extractFocusedFailureLog(rawError: string, maxChars = 4000): string {
  const cleaned = rawError
    .replace(/^\s*\(node:\d+\)\s*ExperimentalWarning:[^\n]*\n?/gim, '')
    .replace(/^\s*\(Use `node --trace-warnings[^\n]*\n?/gim, '')
    .trim();
  if (!cleaned) return '';
  const lines = cleaned.split(/\r?\n/);
  const isTap = lines.some((l) => /^\s*not ok \d+\b/.test(l)) && (lines.some((l) => /^\s*ok \d+\b/.test(l)) || lines.some((l) => /^TAP version \d+/i.test(l)));
  if (!isTap) return cleaned.slice(0, maxChars);

  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, t = line.trim();
    if (/^not ok \d+\b/.test(t)) {
      if (i > 0 && lines[i - 1]!.trim().startsWith('# Subtest:') && kept.at(-1) !== lines[i - 1]) kept.push(lines[i - 1]!);
      kept.push(line);
      if (lines[i + 1]?.trim() === '---') {
        kept.push(lines[++i]!);
        while (++i < lines.length) { kept.push(lines[i]!); if (lines[i]!.trim() === '...') break; }
      }
    } else if (/^#?\s*(?:SyntaxError|ReferenceError|TypeError|AssertionError|RangeError|Error):/i.test(t) || /^#\s+at\s+/.test(t)) {
      kept.push(line);
    }
  }
  return (kept.join('\n').trim() || cleaned).slice(0, maxChars);
}

export function diagnoseCausalFaultContext(workspacePath: string, gateLayer: GateLayer, errorOutput: string): string {
  if (!fs.existsSync(workspacePath) || !errorOutput.trim()) return '';
  const focused = extractFocusedFailureLog(errorOutput, 5000);
  const sections = [`[CAUSAL FAULT LOCALIZATION & CONTRACT TRACE — Gate ${gateLayer}]`];
  const rootAbs = path.resolve(workspacePath);
  const wsPrefixRe = new RegExp(`^${workspacePath.replace(/\\/g, '/').replace(/\/$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
  const hits: { relPath: string; lineNo: number }[] = [];

  const scan = (txt: string) => {
    for (const m of txt.matchAll(/((?:file:\/\/)?[^\s()'":]+?\.[a-zA-Z0-9]+):(\d+)(?::\d+)?/g)) {
      if (hits.length >= 4) break;
      const rel = m[1]!.replace(/^file:\/\//, '').replace(/\\/g, '/').replace(wsPrefixRe, '').replace(/^\.\//, '').trim();
      if (!rel || rel.startsWith('node:') || rel.includes('node_modules/')) continue;
      const abs = path.resolve(workspacePath, rel);
      if (!abs.startsWith(rootAbs + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const lineNo = Math.max(1, Number(m[2]!));
      if (!hits.some((h) => h.relPath === rel && Math.abs(h.lineNo - lineNo) <= 6)) hits.push({ relPath: rel, lineNo });
    }
  };
  scan(focused);
  if (!hits.length) scan(errorOutput);

  for (const hit of hits) {
    try {
      const abs = path.join(workspacePath, hit.relPath);
      const raw = fs.readFileSync(abs, 'utf8');
      const allLines = raw.split(/\r?\n/);
      const isTest = /(?:^|\/)(?:tests?|__tests__)\/|\.test\.|\.spec\./i.test(hit.relPath);
      const start = Math.max(1, hit.lineNo - (isTest ? 4 : 10));
      const end = Math.min(allLines.length, hit.lineNo + (isTest ? 18 : 10));
      const snippet = [`Fault Site: ${hit.relPath}:${hit.lineNo}`];
      for (let ln = start; ln <= end; ln++) snippet.push(`${ln === hit.lineNo ? '>>' : '  '} ${String(ln).padStart(4)} | ${allLines[ln - 1] ?? ''}`);

      if (isTest) {
        const win = allLines.slice(start - 1, end).join('\n');
        const refs = [...new Set([...win.matchAll(/\b(?:read|exists|readFileSync)\s*\([^)'"`\n]*['"`]([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)['"`]/g)].map((m) => m[1]!.replace(/^\.\//, '')))].slice(0, 3);
        const notMatch = [...win.matchAll(/assert\.doesNotMatch\s*\([^,\n]+,\s*\/((?:\\\/|[^/\n])+)\/([gimsuy]*)/g)];
        const mustMatch = [...win.matchAll(/assert\.match\s*\([^,\n]+,\s*\/((?:\\\/|[^/\n])+)\/([gimsuy]*)/g)];
        const notes: string[] = [];
        for (const refRel of refs) {
          const refAbs = path.resolve(workspacePath, refRel);
          if (!refAbs.startsWith(rootAbs + path.sep)) continue;
          if (!fs.existsSync(refAbs)) { notes.push(`  ! MISSING_TARGET_FILE: failing test expects "${refRel}", which does not exist`); continue; }
          const refText = fs.readFileSync(refAbs, 'utf8'), refLines = refText.split(/\r?\n/);
          for (const rx of notMatch) {
            try {
              const re = new RegExp(rx[1]!, (rx[2] ?? '').replace(/g/g, ''));
              const bad = refLines.map((l, idx) => (re.test(l) ? `L${idx + 1}: ${l.trim().slice(0, 140)}` : '')).filter(Boolean).slice(0, 4);
              if (bad.length) notes.push(`  ! FORBIDDEN_MATCH in ${refRel} for /${rx[1]}/${rx[2] ?? ''} -> ${bad.join(' | ')}`);
            } catch { /* invalid regex */ }
          }
          for (const rx of mustMatch) {
            try {
              if (!new RegExp(rx[1]!, (rx[2] ?? '').replace(/g/g, '')).test(refText))
                notes.push(`  ! MISSING_REQUIRED_PATTERN in ${refRel}: expected to match /${rx[1]}/${rx[2] ?? ''}`);
            } catch { /* invalid regex */ }
          }
        }
        if (notes.length) snippet.push('Auto-Inspected Target File Evidence (Read + Regex Match):', ...notes);
      }

      const mismatches: string[] = [];
      for (const im of raw.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
        const syms = im[1]!.split(',').map((s) => s.trim().split(/\s+as\s+/i)[0]?.trim() ?? '').filter(Boolean);
        const tAbs = path.resolve(path.dirname(abs), im[2]!);
        if (!tAbs.startsWith(rootAbs + path.sep)) continue;
        if (!fs.existsSync(tAbs)) {
          mismatches.push(`  ! BROKEN_IMPORT_PATH: ${hit.relPath} imports "${im[2]}", which does NOT exist on disk`);
        } else {
          const tRel = path.relative(workspacePath, tAbs).replace(/\\/g, '/');
          const exps = collectExportedSymbols(fs.readFileSync(tAbs, 'utf8'));
          const miss = syms.filter((s) => !exps.includes(s));
          if (miss.length) mismatches.push(`  ! CONTRACT_MISMATCH: ${hit.relPath} imports { ${miss.join(', ')} } from ${tRel}, but ${tRel} exports: [ ${exps.join(', ') || 'NONE'} ]`);
        }
      }
      if (mismatches.length) snippet.push('Cross-Module Contract Diagnosis:', ...mismatches);
      sections.push(snippet.join('\n'));
    } catch { /* ignore unreadable */ }
  }

  const acIds = [...new Set(focused.match(/\bAC-\d+\b/gi)?.map((x) => x.toUpperCase()) ?? [])];
  const specPath = path.join(workspacePath, '.pipeline/02-spec.md');
  if (acIds.length && fs.existsSync(specPath)) {
    try {
      const matched = fs.readFileSync(specPath, 'utf8').split(/\r?\n/).filter((l) => acIds.some((id) => l.toUpperCase().includes(id))).slice(0, 6);
      if (matched.length) sections.push(`Violated Specification Contracts (.pipeline/02-spec.md):\n${matched.map((l) => `  ${l.trim()}`).join('\n')}`);
    } catch { /* non-fatal */ }
  }
  if (
    (gateLayer === 'L2_TEST' || gateLayer === 'L3_E2E') &&
    /\b500\s*!==\s*20\d\b|\bactual:\s*500\b|\bHTTP\s+500\b/i.test(errorOutput)
  ) {
    const sqlChecks = collectWorkspaceSqlCheckInvariants(workspacePath);
    const hintLines = [
      '[OPAQUE HTTP 500 FAULT HINT & SQL SCHEMA INVARIANTS]:',
      '  - The server returned HTTP 500 (production error handlers mask uncaught exceptions such as SQLite CHECK/NOT NULL/FOREIGN KEY constraint violations or BigInt JSON serialization errors).',
      ...(sqlChecks.length
        ? ['  - Active SQL CHECK constraints on disk (verify every JS INSERT/UPDATE satisfies these, especially contra/custodian negative balances!):', ...sqlChecks]
        : []),
      '  - Fast 1-turn diagnosis: temporarily log `console.error("[DEBUG_TRACE]", err)` in the server catch/errorResponse handler, run `run_check({ kind: "test", filter: "AC-..." })` (runtime stderr & `[DEBUG_TRACE]` are pinned at the top of tool output), fix the true root cause across JS & SQL schema, and remove `[DEBUG_TRACE]`.',
    ];
    sections.push(hintLines.join('\n'));
  }
  return sections.length > 1 ? sections.join('\n\n') : '';
}

export function computeAdaptiveBlastRadiusLimits(
  workspacePath: string,
  opts?: { approvedOverride?: boolean }
): { maxFilesPerRepair: number; maxLinesPerRepair: number } {
  const BUILTIN_KITS = new Set([
    'public/motion-kit.js', 'public/motion-kit.css',
    'public/ui-kit.js', 'public/ui-kit.css',
    'public/webgl-stage.js', 'public/globe-3d.js',
  ]);
  const SRC_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.wxml', '.wxss', '.css', '.scss', '.sql', '.py', '.go', '.swift', '.kt', '.dart']);
  let srcCount = 0;
  if (fs.existsSync(workspacePath)) {
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (IGNORED_STATE_DIRS.has(e.name) || e.name === 'tests' || e.name === '__tests__') continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else if (e.isFile() && SRC_EXTS.has(path.extname(e.name).toLowerCase())) {
          const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
          if (!BUILTIN_KITS.has(rel)) srcCount++;
        }
      }
    };
    walk(workspacePath);
  }
  const baseFiles = Math.min(20, Math.max(8, Math.ceil(srcCount * 0.3)));
  return opts?.approvedOverride
    ? { maxFilesPerRepair: Math.max(28, baseFiles * 2), maxLinesPerRepair: 2400 }
    : { maxFilesPerRepair: baseFiles, maxLinesPerRepair: 800 };
}

export interface DiffBlastRadiusMetrics {
  filesChanged: number;
  linesChanged: number;
  modifiedExistingFiles?: number;
  createdNewFiles?: number;
  modifiedExistingLines?: number;
  createdNewLines?: number;
  deletedExistingLines?: number;
  modifiedExistingUnits?: number;
  createdNewUnits?: number;
}

const MP_MARKUP_EXTS = new Set(['.wxml', '.wxss', '.wxs', '.axml', '.acss', '.ttml', '.ttss', '.swan']);
const MP_BUNDLE_EXTS = new Set([...MP_MARKUP_EXTS, '.json', '.ts', '.js', '.mjs']);

function parseDiffBlockTargetPath(headerLine: string): string {
  const quoted = headerLine.match(/^diff --git "(?:a\/)?[^"]*" "(?:b\/)?([^"]+)"\s*$/);
  if (quoted?.[1]) return quoted[1].replace(/\\/g, '/').replace(/^\.\//, '');
  const plain = headerLine.match(/^diff --git a\/.+ b\/(.+)\s*$/);
  if (plain?.[1]) return plain[1].replace(/\\/g, '/').replace(/^\.\//, '');
  return '';
}

function getPathDirAndStem(relPath: string): { stemKey: string; ext: string } {
  const ext = path.posix.extname(relPath).toLowerCase();
  const base = path.posix.basename(relPath, ext);
  const dir = path.posix.dirname(relPath);
  return { stemKey: dir === '.' ? base : `${dir}/${base}`, ext };
}

export function formatBlastRadiusSummary(blast: DiffBlastRadiusMetrics): string {
  if ((blast.createdNewFiles ?? 0) > 0) {
    return `修改现有 ${blast.modifiedExistingFiles ?? 0} 个文件 / 新增 ${blast.createdNewFiles ?? 0} 个文件 · 共 ${blast.linesChanged} 行`;
  }
  return `修改 ${blast.filesChanged} 个文件 / ${blast.linesChanged} 行`;
}

export function isBlastRadiusExceeded(
  blast: DiffBlastRadiusMetrics,
  limits: { maxFiles: number; maxLines: number; allowModularRefactorSplit?: boolean }
): boolean {
  const movedLinesCredit =
    limits.allowModularRefactorSplit && (blast.createdNewFiles ?? 0) > 0
      ? Math.min(blast.deletedExistingLines ?? 0, blast.createdNewLines ?? 0)
      : 0;
  const effectiveLines = Math.max(0, blast.linesChanged - movedLinesCredit);
  if (effectiveLines > limits.maxLines) return true;
  const existingUnits = blast.modifiedExistingUnits ?? blast.modifiedExistingFiles ?? blast.filesChanged;
  const existingLines = blast.modifiedExistingLines ?? blast.linesChanged;
  const existingOk =
    existingUnits <= limits.maxFiles ||
    (
      limits.maxFiles >= 8 &&
      existingUnits <= limits.maxFiles + 8 &&
      effectiveLines <= Math.floor(limits.maxLines * 0.85) &&
      existingLines / Math.max(1, existingUnits) <= 45
    );
  if (!existingOk) return true;
  const newUnits = blast.createdNewUnits ?? blast.createdNewFiles ?? 0;
  if (newUnits > Math.max(limits.maxFiles * 3, 48)) return true;
  return false;
}

function isIgnoredBlastArtifactPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (norm === '.pipeline' || norm.startsWith('.pipeline/')) return true;
  if (/(?:^|\/)(?:dist|build|coverage|data|node_modules|\.next|\.nuxt|\.expo)\//.test(norm)) return true;
  if (/\.(?:sqlite|sqlite-wal|sqlite-shm|db|db-wal|db-shm)$/i.test(norm)) return true;
  if (/(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|Podfile\.lock)$/.test(norm)) return true;
  return false;
}

export function measureDiffBlastRadius(gitDiff: string): DiffBlastRadiusMetrics {
  const allLines = gitDiff.split('\n');
  if (!allLines.some((line) => line.startsWith('diff --git '))) {
    let linesChanged = 0;
    let deletedExistingLines = 0;
    for (const line of allLines) {
      if (line.startsWith('+') && !line.startsWith('+++')) linesChanged++;
      else if (line.startsWith('-') && !line.startsWith('---')) {
        linesChanged++;
        deletedExistingLines++;
      }
    }
    return {
      filesChanged: 0,
      linesChanged,
      modifiedExistingFiles: 0,
      createdNewFiles: 0,
      modifiedExistingLines: linesChanged,
      createdNewLines: 0,
      deletedExistingLines,
      modifiedExistingUnits: 0,
      createdNewUnits: 0,
    };
  }

  const blocks: Array<{ relPath: string; isNewFile: boolean; linesChanged: number; deletedLines: number }> = [];
  let current: { relPath: string; isNewFile: boolean; linesChanged: number; deletedLines: number; inHeader: boolean } | null = null;
  const flush = () => {
    if (!current) return;
    if (!isIgnoredBlastArtifactPath(current.relPath)) {
      blocks.push({ relPath: current.relPath, isNewFile: current.isNewFile, linesChanged: current.linesChanged, deletedLines: current.deletedLines });
    }
    current = null;
  };

  for (const line of allLines) {
    if (line.startsWith('diff --git ')) {
      flush();
      current = { relPath: parseDiffBlockTargetPath(line), isNewFile: false, linesChanged: 0, deletedLines: 0, inHeader: true };
      continue;
    }
    if (!current) continue;
    if (current.inHeader) {
      if (line.startsWith('@@ ')) {
        current.inHeader = false;
        continue;
      }
      if (line.startsWith('new file mode ') || line === '--- /dev/null') {
        current.isNewFile = true;
        continue;
      }
      if (line.startsWith('+') && !line.startsWith('+++')) {
        current.inHeader = false;
        current.linesChanged++;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        current.inHeader = false;
        current.linesChanged++;
        current.deletedLines++;
      }
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      current.linesChanged++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      current.linesChanged++;
      current.deletedLines++;
    }
  }
  flush();

  const mpStems = new Set<string>();
  for (const b of blocks) {
    const { stemKey, ext } = getPathDirAndStem(b.relPath);
    if (MP_MARKUP_EXTS.has(ext)) mpStems.add(stemKey);
  }

  let modifiedExistingFiles = 0;
  let createdNewFiles = 0;
  let modifiedExistingLines = 0;
  let createdNewLines = 0;
  let deletedExistingLines = 0;
  const existingUnits = new Set<string>();
  const newUnits = new Set<string>();

  for (const b of blocks) {
    const { stemKey, ext } = getPathDirAndStem(b.relPath);
    const unitKey = mpStems.has(stemKey) && MP_BUNDLE_EXTS.has(ext) ? `mp:${stemKey}` : `file:${b.relPath}`;
    if (b.isNewFile) {
      createdNewFiles++;
      createdNewLines += b.linesChanged;
      newUnits.add(unitKey);
    } else {
      modifiedExistingFiles++;
      modifiedExistingLines += b.linesChanged;
      deletedExistingLines += b.deletedLines;
      existingUnits.add(unitKey);
    }
  }

  return {
    filesChanged: blocks.length,
    linesChanged: modifiedExistingLines + createdNewLines,
    modifiedExistingFiles,
    createdNewFiles,
    modifiedExistingLines,
    createdNewLines,
    deletedExistingLines,
    modifiedExistingUnits: existingUnits.size,
    createdNewUnits: newUnits.size,
  };
}

export const isLikelyTransientFlake = (err: string): boolean =>
  /\b(EADDRINUSE|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up)\b/i.test(err);

export function extractSalientErrorExcerpt(rawError: string, maxChars = 320): string {
  const noiseLineRe = /^(?:EXIT NON-ZERO:?$|Command failed:\s*|>\s+\S+@\S+\s+\S+|>\s+(?:node|npm|pnpm|npx|tsc|vitest)\b|TAP version \d+|\(node:\d+\)\s*ExperimentalWarning:|\(Use `node --trace-warnings|1\.\.\d+$|ok \d+\b|✔\s+|ℹ\s+|✖\s+failing tests:?$|\(?node:internal\/|at\s+.*\((?:node:internal\/|node:async_hooks)|#\s*(?:tests|suites|pass|cancelled|skipped|todo|duration_ms)\b|---$|\.\.\.$|duration_ms:\s*[\d.]+|type:\s*'(?:test|suite)'|failureType:\s*|location:\s*|stack:\s*\|?-?$|error:\s*\|-?$|'[/*\s]|"\s*\+|\.\.\.\s+\d+\s+more characters|[{}[\]();,:'"`]+$)/i;
  const lines = rawError.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !noiseLineRe.test(l));
  if (!lines.length) return rawError.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  const idx = lines.findIndex((l) => /^(?:not ok \d+\b|✖\s+(?!failing tests)|AssertionError\b|SyntaxError\b|TypeError\b|ReferenceError\b|Error:|\[[A-Z0-9_-]+\])|error TS\d+:|\(\d+,\d+\):\s*error\b|:\d+:\d+\s*-\s*error\b|\bERR_[A-Z0-9_]+\b/i.test(l));
  const start = idx > 0 && !lines[idx - 1]!.startsWith('# Subtest:') ? Math.max(0, idx - 1) : Math.max(0, idx);
  return lines.slice(start, start + 8).join(' | ').slice(0, maxChars);
}

export function normalizeErrorFingerprint(layer: GateLayer, rawError: string): string {
  const norm = extractFocusedFailureLog(rawError, 2400)
    .replace(/\(node:\d+\)\s*ExperimentalWarning:[^\n]*/g, '')
    .replace(/\(Use `node --trace-warnings[^\n]*/g, '')
    .replace(/\(node:\d+\)/g, '(node:<PID>)')
    .replace(/duration_ms[:\s]*[\d.]+/gi, 'duration_ms:<DUR>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|µs|us)\b/gi, '<DUR>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<TS>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/\/(?:tmp|var\/folders)\/[^\s:'"]+/g, '<TMP_PATH>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<HEX>')
    .replace(/\b\d{10,13}\b/g, '<EPOCH>')
    .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<PORT>')
    .replace(/\bpid\s*=?\s*\d+/gi, 'pid=<PID>')
    .replace(/\s+/g, ' ').trim().slice(0, 1200);
  return crypto.createHash('sha256').update(`${layer}::${norm}`).digest('hex').slice(0, 16);
}

export function computeWorkspaceStateHash(workspacePath: string): string {
  try {
    if (!fs.existsSync(workspacePath)) return crypto.randomBytes(8).toString('hex');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (IGNORED_STATE_DIRS.has(e.name) || (e.name.startsWith('.env') && e.name !== '.env.example')) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else if (e.isFile()) files.push(path.relative(workspacePath, abs).replace(/\\/g, '/'));
      }
    };
    walk(workspacePath);
    const h = crypto.createHash('sha256');
    for (const rel of files.sort()) {
      const abs = path.join(workspacePath, rel), st = fs.statSync(abs);
      h.update(`FILE:${rel}:${st.size}\n`);
      if (st.size <= 512 * 1024) h.update(fs.readFileSync(abs));
      h.update('\n');
    }
    return h.digest('hex').slice(0, 16);
  } catch { return crypto.randomBytes(8).toString('hex'); }
}

const MAX_CONSECUTIVE_REVERTS = 3;

export function extractGateFailureMetrics(
  layer: GateLayer,
  rawError: string | null | undefined,
): { failCount: number; passCount: number } | null {
  if (!rawError || !rawError.trim()) return null;
  const tapFail = rawError.match(/(?:^|\n)\s*[#ℹ]\s*fail\s+(\d+)\b/i);
  const tapPass = rawError.match(/(?:^|\n)\s*[#ℹ]\s*pass\s+(\d+)\b/i);
  if (tapFail?.[1]) {
    return { failCount: Number(tapFail[1]), passCount: Number(tapPass?.[1] ?? 0) };
  }

  const vitestSummary = rawError.match(/\bTests?:?\s+(\d+)\s+failed(?:\s*[,|]\s*(\d+)\s+passed)?/i);
  if (vitestSummary?.[1]) {
    return { failCount: Number(vitestSummary[1]), passCount: Number(vitestSummary[2] ?? 0) };
  }

  let notOkCount = 0;
  let okCount = 0;
  let ruleIssueCount = 0;
  for (const line of rawError.split(/\r?\n/)) {
    const t = line.trim();
    if (/^not ok\s+\d+\b/.test(t)) notOkCount++;
    else if (/^ok\s+\d+\b/.test(t)) okCount++;
    if ((layer === 'L1_STATIC' || layer === 'L1_SECURITY') && (/^\[[A-Z0-9_ -]+\]/.test(t) || /\berror\s+TS\d+:/.test(t))) {
      ruleIssueCount++;
    }
  }
  if (notOkCount > 0 && notOkCount + okCount >= 2) {
    return { failCount: notOkCount, passCount: okCount };
  }
  if (ruleIssueCount >= 2) {
    return { failCount: ruleIssueCount, passCount: 0 };
  }
  return null;
}

export class RepairLoopGuard {
  private readonly visitedStates = new Set<string>();
  private readonly errorCounts = new Map<string, number>();
  private readonly history: RepairHistoryEntry[] = [];
  private lastErrorFingerprint: string | null = null;
  private sameLayerStreak = 0;
  private consecutiveRevertStreak = 0;
  private bestSameLayerFailCount: number | null = null;
  private bestSameLayerPassCount: number | null = null;
  private readonly sameLayerFileTouchCounts = new Map<string, number>();
  private readonly maxFilesPerRepair: number;
  private readonly maxLinesPerRepair: number;

  constructor(initialStateHash: string, limits?: { maxFilesPerRepair?: number; maxLinesPerRepair?: number }) {
    this.visitedStates.add(initialStateHash);
    this.maxFilesPerRepair = limits?.maxFilesPerRepair ?? 8;
    this.maxLinesPerRepair = limits?.maxLinesPerRepair ?? 800;
  }

  hydrateFromPersistedAttempts(persisted: PersistedRepairAttemptSeed[], options?: { clearTerminalBlockForHumanOverride?: boolean }): void {
    for (const item of persisted) {
      const prefix = item.loopVerdict === 'revert_band_aid'
        ? 'BAND_AID_REJECTED (previous superficial band-aid was auto-reverted — fix true root cause): '
        : item.loopVerdict === 'revert_regression' && !item.errorSummary.startsWith('[REVERTED')
          ? 'REGRESSION_REVERTED (previous patch broke an earlier gate and was rolled back — preserve existing passing tests!): '
          : '';
      this.history.push({
        attemptNo: item.attemptNo, gateLayer: item.gateLayer, errorFingerprint: item.errorFingerprint,
        errorExcerpt: extractSalientErrorExcerpt(`${prefix}${item.errorSummary}`, 320),
        rootCause: item.rootCause, diffDigest: summarizeDiffForEpisodicMemory(item.gitDiff),
        stateHash: `persisted-${item.attemptNo}`, verdict: item.loopVerdict,
      });
      if (!options?.clearTerminalBlockForHumanOverride && item.loopVerdict !== 'revert_band_aid' && item.loopVerdict !== 'revert_regression') {
        this.errorCounts.set(item.errorFingerprint, (this.errorCounts.get(item.errorFingerprint) ?? 0) + 1);
        this.lastErrorFingerprint = item.errorFingerprint;
      }
      if (item.loopVerdict !== 'revert_band_aid' && item.loopVerdict !== 'revert_regression') {
        const seededMetrics = extractGateFailureMetrics(item.gateLayer, item.errorSummary);
        if (seededMetrics) {
          if (this.bestSameLayerFailCount === null || seededMetrics.failCount < this.bestSameLayerFailCount) {
            this.bestSameLayerFailCount = seededMetrics.failCount;
          }
          if (this.bestSameLayerPassCount === null || seededMetrics.passCount > this.bestSameLayerPassCount) {
            this.bestSameLayerPassCount = seededMetrics.passCount;
          }
        }
      }
    }
    if (options?.clearTerminalBlockForHumanOverride) {
      this.consecutiveRevertStreak = 0;
      this.sameLayerStreak = 0;
      this.sameLayerFileTouchCounts.clear();
    } else {
      let trailingReverts = 0;
      for (let i = persisted.length - 1; i >= 0; i--) {
        const v = persisted[i]!.loopVerdict;
        if (v === 'revert_band_aid' || v === 'revert_regression') trailingReverts++;
        else break;
      }
      this.consecutiveRevertStreak = trailingReverts;
    }
  }

  recordInitialFailure(layer: GateLayer, rawError: string): string {
    const fp = normalizeErrorFingerprint(layer, rawError);
    this.lastErrorFingerprint = fp;
    this.errorCounts.set(fp, Math.max(1, this.errorCounts.get(fp) ?? 0));
    const initMetrics = extractGateFailureMetrics(layer, rawError);
    if (initMetrics) {
      if (this.bestSameLayerFailCount === null || initMetrics.failCount < this.bestSameLayerFailCount) {
        this.bestSameLayerFailCount = initMetrics.failCount;
      }
      if (this.bestSameLayerPassCount === null || initMetrics.passCount > this.bestSameLayerPassCount) {
        this.bestSameLayerPassCount = initMetrics.passCount;
      }
    }
    return fp;
  }

  evaluateAttempt(p: {
    attemptNo: number; previousLayer: GateLayer; nextLayer: GateLayer | null; nextError: string | null;
    rootCause: string; gitDiff: string; postStateHash: string; allowModularRefactorSplit?: boolean;
  }): { verdict: LoopGuardVerdict; reason: string; errorFingerprint: string } {
    const diff = p.gitDiff.trim();
    const diffDigest = summarizeDiffForEpisodicMemory(diff);
    const record = (verdict: LoopGuardVerdict, fp: string, reason: string, excerpt = p.nextError ?? '') => {
      this.history.push({
        attemptNo: p.attemptNo, gateLayer: p.nextLayer ?? p.previousLayer, errorFingerprint: fp,
        errorExcerpt: extractSalientErrorExcerpt(excerpt, 320), rootCause: p.rootCause,
        ...(diffDigest ? { diffDigest } : {}), stateHash: p.postStateHash, verdict,
      });
      return { verdict, reason, errorFingerprint: fp };
    };

    const maxF = p.allowModularRefactorSplit ? Math.max(this.maxFilesPerRepair, 12) : this.maxFilesPerRepair;
    const maxL = p.allowModularRefactorSplit ? Math.max(this.maxLinesPerRepair, 1600) : this.maxLinesPerRepair;
    const blast = measureDiffBlastRadius(diff);
    if (isBlastRadiusExceeded(blast, { maxFiles: maxF, maxLines: maxL, allowModularRefactorSplit: p.allowModularRefactorSplit })) {
      const fp = p.nextLayer ? normalizeErrorFingerprint(p.nextLayer, p.nextError ?? '') : 'BLAST_RADIUS';
      return record('stop_blast_radius', fp, `单次修复改动爆炸半径超标（${formatBlastRadiusSummary(blast)}，上限 ${maxF} 文件 / ${maxL} 行），已拦截回滚防止补丁膨胀破坏架构。`);
    }

    const smells = detectBandAidPatchSmells(diff);
    if (smells.length) {
      const fp = p.nextLayer ? normalizeErrorFingerprint(p.nextLayer, p.nextError ?? '') : 'BAND_AID_REJECTED';
      const detail = smells.join('；');
      this.consecutiveRevertStreak++;
      if (this.consecutiveRevertStreak >= MAX_CONSECUTIVE_REVERTS) {
        return record('stop_stagnation', fp, `连续 ${this.consecutiveRevertStreak} 轮修复补丁均触发自动回滚（创可贴反模式/门禁倒退），未产生有效收敛进展，提前熔断交人工决策。`, `BAND_AID_REJECTED: ${detail}`);
      }
      return record('revert_band_aid', fp, `拦截治标不治本的创可贴式补丁（${detail}），已自动回滚并强制下一轮从根因契约修复。`, `BAND_AID_REJECTED: ${detail}`);
    }

    if (p.nextLayer === null) {
      this.visitedStates.add(p.postStateHash);
      this.sameLayerStreak = 0;
      this.consecutiveRevertStreak = 0;
      this.bestSameLayerFailCount = null;
      this.bestSameLayerPassCount = null;
      this.sameLayerFileTouchCounts.clear();
      return record('continue', 'PASSED', '全部门禁与代码质量检查通过', '');
    }

    const fp = normalizeErrorFingerprint(p.nextLayer, p.nextError ?? '');
    if (!diff || diff === '(no working diff captured)') {
      return record('stop_no_op', fp, '修复 Agent 未产生任何有效源码改动（空补丁），判定无进展，立即中止重试防止空转。');
    }
    if (this.visitedStates.has(p.postStateHash)) {
      return record('stop_oscillation', fp, `检测到状态振荡死循环（代码状态哈希 ${p.postStateHash} 与历史失败快照完全重复），立即熔断防 A↔B 往复修改。`);
    }
    this.visitedStates.add(p.postStateHash);

    if (GATE_RANK[p.nextLayer] < GATE_RANK[p.previousLayer]) {
      this.consecutiveRevertStreak++;
      if (this.consecutiveRevertStreak >= MAX_CONSECUTIVE_REVERTS) {
        return record('stop_stagnation', fp, `连续 ${this.consecutiveRevertStreak} 轮修复补丁均触发自动回滚（门禁倒退从 ${p.previousLayer} 恶化为 ${p.nextLayer}），未产生有效收敛进展，提前熔断防止无效重试。`);
      }
      return record('revert_regression', fp, `修复引发门禁倒退（从 ${p.previousLayer} 恶化为 ${p.nextLayer}），已自动回滚本次错误补丁并注入教训后再试。`);
    }

    this.consecutiveRevertStreak = 0;

    const seen = (this.errorCounts.get(fp) ?? 0) + 1;
    this.errorCounts.set(fp, seen);
    if (fp === this.lastErrorFingerprint || seen >= 2) {
      return record('stop_duplicate_error', fp, `错误指纹 ${fp} 在修复后重复出现（第 ${seen} 次），说明当前修复方向未触及根因，提前熔断交人工。`);
    }
    this.lastErrorFingerprint = fp;

    if (p.nextLayer === p.previousLayer) {
      const curMetrics = extractGateFailureMetrics(p.nextLayer, p.nextError);
      const madeQuantitativeProgress =
        curMetrics !== null &&
        ((this.bestSameLayerFailCount !== null && curMetrics.failCount < this.bestSameLayerFailCount) ||
          (this.bestSameLayerPassCount !== null &&
            curMetrics.passCount > this.bestSameLayerPassCount &&
            (this.bestSameLayerFailCount === null || curMetrics.failCount <= this.bestSameLayerFailCount)));
      if (curMetrics !== null) {
        if (this.bestSameLayerFailCount === null || curMetrics.failCount < this.bestSameLayerFailCount) {
          this.bestSameLayerFailCount = curMetrics.failCount;
        }
        if (this.bestSameLayerPassCount === null || curMetrics.passCount > this.bestSameLayerPassCount) {
          this.bestSameLayerPassCount = curMetrics.passCount;
        }
      }
      if (madeQuantitativeProgress) {
        this.sameLayerStreak = 0;
        this.sameLayerFileTouchCounts.clear();
      } else {
        this.sameLayerStreak++;
        let thrashed: string | null = null;
        for (const f of extractTouchedFilesFromDiff(diff)) {
          const c = (this.sameLayerFileTouchCounts.get(f) ?? 0) + 1;
          this.sameLayerFileTouchCounts.set(f, c);
          if (c >= 3 && !thrashed) thrashed = f;
        }
        if (this.sameLayerStreak >= 3 && thrashed) {
          return record('stop_stagnation', fp, `检测到打地鼠式横向修补停滞（连续 ${this.sameLayerStreak} 轮停留在 ${p.nextLayer} 层反复修改 ${thrashed} 且未降低失败数，按下葫芦浮起瓢），已提前熔断防止无效叠加补丁。`);
        }
      }
    } else {
      this.sameLayerStreak = 0;
      this.sameLayerFileTouchCounts.clear();
      const nextMetrics = extractGateFailureMetrics(p.nextLayer, p.nextError);
      this.bestSameLayerFailCount = nextMetrics?.failCount ?? null;
      this.bestSameLayerPassCount = nextMetrics?.passCount ?? null;
    }

    return record('continue', fp, `错误指纹已推进至新问题 (${fp})，允许进入下一轮修复`);
  }

  isMakingMonotonicProgress(): boolean {
    if (!this.history.length || this.history.at(-1)?.verdict !== 'continue') return false;
    for (const c of this.errorCounts.values()) if (c > 1) return false;
    return !this.history.slice(-3).some((h) => h.verdict !== 'continue');
  }

  allowOneShotDeadEndPivot(duplicateFp: string, cleanRollbackStateHash: string): void {
    const prev = this.errorCounts.get(duplicateFp) ?? 0;
    if (prev >= 2) this.errorCounts.set(duplicateFp, 1);
    else this.errorCounts.delete(duplicateFp);
    this.lastErrorFingerprint = null;
    this.visitedStates.add(cleanRollbackStateHash);
  }

  formatEpisodicMemory(): string {
    if (!this.history.length) return '';
    return [
      'PREVIOUS REPAIR ATTEMPTS (DO NOT REPEAT THESE FAILED APPROACHES):',
      'ANTI-PING-PONG RULE: NEVER toggle a condition back to an earlier failed attempt below! If toggling a check switched error A (e.g. 422) <-> error B (e.g. 500), both fail because of a deeper shared invariant (such as an SQL CHECK constraint or unseeded contra balance) that MUST be resolved together.',
      ...this.history.map((h) => {
        const outcome = h.verdict === 'revert_regression' ? `REVERTED because patch regressed ${h.gateLayer}` : h.verdict === 'revert_band_aid' ? 'REVERTED band-aid anti-pattern' : 'still failed';
        const diffPart = h.diffDigest ? ` [${h.diffDigest}]` : '';
        return `- Attempt #${h.attemptNo} [${h.gateLayer}, fp=${h.errorFingerprint}, verdict=${h.verdict}]: tried "${h.rootCause}"${diffPart} -> ${outcome} (${h.errorExcerpt.slice(0, 240)})`;
      }),
    ].join('\n');
  }

  buildDeadEndMemo(): string {
    if (!this.history.length) return '';
    const recent = this.history.slice(-5);
    return [
      '[L2 DEAD-END MEMO — FALSIFIED APPROACHES, DO NOT REPEAT]',
      ...recent.map((h) => {
        const diffPart = h.diffDigest ? ` [${h.diffDigest}]` : '';
        return `- #${h.attemptNo} [${h.gateLayer} · fp=${h.errorFingerprint}]: tried "${h.rootCause}"${diffPart} -> failed (${h.errorExcerpt.slice(0, 180)})`;
      }),
      'The unverified circling patch was rolled back to the last committed checkpoint. Do NOT toggle back and forth between the two failed edits above — diagnose and fix the shared upstream SQL/domain contract invariant cleanly.',
    ].join('\n');
  }
}
