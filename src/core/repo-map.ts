import fs from 'node:fs';
import path from 'node:path';
import { assertSafeWorkspaceRelativeWrite, redactSecrets } from './security.js';

export interface SearchReplaceEdit { search: string; replace: string; }
export interface FilePatchOperation { path: string; edits: SearchReplaceEdit[]; }

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline', 'coverage']);
const HARNESS_DOCS = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'];
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go', '.sql']);

export function buildRepoMap(workspacePath: string, maxChars = 8000): string {
  if (!fs.existsSync(workspacePath)) return '';
  const sections: string[] = [];
  let rem = maxChars;

  for (const docRel of HARNESS_DOCS) {
    const abs = path.join(workspacePath, docRel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const block = `### Repository Harness (${docRel})\n${redactSecrets(fs.readFileSync(abs, 'utf8')).slice(0, 2400)}`;
    if (block.length < rem) { sections.push(block); rem -= block.length; }
  }

  const entries: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(e.name) || (e.name.startsWith('.env') && e.name !== '.env.example')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && CODE_EXTS.has(path.extname(e.name).toLowerCase()) && fs.statSync(abs).size <= 128 * 1024) {
        const syms = extractFileSymbols(fs.readFileSync(abs, 'utf8'));
        const rel = path.relative(workspacePath, abs);
        entries.push(syms.length ? `- ${rel}\n  ${syms.slice(0, 12).join(' | ')}` : `- ${rel}`);
      }
    }
  };
  walk(workspacePath);

  if (entries.length) {
    const lines = ['### Repository Symbol Map'];
    for (const l of entries.sort()) { if (l.length + 2 > rem) break; lines.push(l); rem -= l.length + 2; }
    sections.push(lines.join('\n'));
  }
  return sections.join('\n\n');
}

function extractFileSymbols(source: string): string[] {
  const seen = new Set<string>();
  const add = (s: string) => { const c = s.replace(/\s+/g, ' ').trim().slice(0, 90); if (c) seen.add(c); };
  for (const line of source.split('\n')) {
    const t = line.trim();
    const fn = t.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z0-9_]+)/);
    if (fn?.[0]) { add(fn[0]); continue; }
    const cv = t.match(/^export\s+const\s+([A-Za-z0-9_]+)\s*=/);
    if (cv?.[1]) { add(`export const ${cv[1]}`); continue; }
    const sql = t.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_]+)/i);
    if (sql?.[1]) { add(`TABLE ${sql[1]}`); continue; }
    const rt = t.match(/url\.pathname\s*===\s*['"]([^'"]+)['"]|\.(?:get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/i);
    if (rt) add(`ROUTE ${rt[1] ?? rt[2]}`);
  }
  return [...seen];
}

export function parseSearchReplaceBlocks(raw: string): FilePatchOperation[] {
  const ops = new Map<string, SearchReplaceEdit[]>();
  const lines = raw.split(/\r?\n/);
  const hdrRe = /^[ \t]*(?:FILE:\s*|#{1,4}\s*|\*\*)?`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`?(?:\*\*)?[ \t]*$/;
  const startRe = /^[ \t]*<<<<<<< SEARCH[ \t]*$/, divRe = /^[ \t]*=======[ \t]*$/, endRe = /^[ \t]*>>>>>>> REPLACE[ \t]*$/, fenceRe = /^[ \t]*```[a-zA-Z0-9_-]*[ \t]*$/;
  let lastPath: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!startRe.test(line)) { const hm = line.match(hdrRe); if (hm?.[1]) lastPath = hm[1].trim(); continue; }
    let filePath: string | null = lastPath;
    for (let b = i - 1; b >= Math.max(0, i - 3); b--) {
      if (fenceRe.test(lines[b]!) || !lines[b]!.trim()) continue;
      const hm = lines[b]!.match(hdrRe);
      if (hm?.[1]) filePath = hm[1].trim();
      break;
    }
    let divIdx = -1, endIdx = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (divIdx < 0 && divRe.test(lines[j]!)) divIdx = j;
      else if (divIdx >= 0 && endRe.test(lines[j]!)) { endIdx = j; break; }
      else if (startRe.test(lines[j]!)) break;
    }
    if (filePath && divIdx > i && endIdx > divIdx) {
      const list = ops.get(filePath) ?? [];
      list.push({ search: lines.slice(i + 1, divIdx).join('\n'), replace: lines.slice(divIdx + 1, endIdx).join('\n') });
      ops.set(filePath, list);
      lastPath = filePath;
      i = endIdx;
    }
  }
  return [...ops.entries()].map(([p, edits]) => ({ path: p, edits }));
}

interface IndexedLine { trimmedRight: string; start: number; end: number; }

function indexLines(content: string): IndexedLine[] {
  const out: IndexedLine[] = [];
  for (let cur = 0; cur <= content.length;) {
    const nl = content.indexOf('\n', cur);
    if (nl < 0) { out.push({ trimmedRight: content.slice(cur).replace(/[ \t\r]+$/, ''), start: cur, end: content.length }); break; }
    const end = nl > cur && content[nl - 1] === '\r' ? nl - 1 : nl;
    out.push({ trimmedRight: content.slice(cur, end).replace(/[ \t]+$/, ''), start: cur, end });
    cur = nl + 1;
  }
  return out;
}

const minSpaces = (ls: string[]) => ls.reduce((m, l) => (l.trim() ? Math.min(m, l.match(/^[ ]*/)?.[0].length ?? 0) : m), Infinity);

function findUniquePatchSpan(content: string, search: string, replace: string):
  | { kind: 'matched'; start: number; end: number; replacement: string } | { kind: 'not_found' } | { kind: 'ambiguous' } {
  const exact = content.indexOf(search);
  if (exact >= 0) return content.indexOf(search, exact + search.length) >= 0 ? { kind: 'ambiguous' } : { kind: 'matched', start: exact, end: exact + search.length, replacement: replace };

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const cLines = indexLines(content), sRaw = search.split(/\r?\n/), rRaw = replace.split(/\r?\n/);
  let ts = 0, te = sRaw.length;
  while (ts < te && !sRaw[ts]!.trim()) ts++;
  while (te > ts && !sRaw[te - 1]!.trim()) te--;
  const cands = ts > 0 || te < sRaw.length ? [sRaw, sRaw.slice(ts, te)].filter((c) => c.length) : [sRaw];

  for (const sLines of cands) {
    if (sLines.length > cLines.length) continue;
    const sTrim = sLines.map((l) => l.replace(/[ \t]+$/, ''));
    const hits: number[] = [];
    for (let s = 0; s <= cLines.length - sTrim.length; s++) {
      if (sTrim.every((l, k) => cLines[s + k]!.trimmedRight === l)) hits.push(s);
    }
    if (hits.length > 1) return { kind: 'ambiguous' };
    if (hits.length === 1) return { kind: 'matched', start: cLines[hits[0]!]!.start, end: cLines[hits[0]! + sTrim.length - 1]!.end, replacement: rRaw.join(eol) };
  }

  const core = cands.at(-1)!;
  if (core.filter((l) => l.trim()).length >= 2 && core.reduce((s, l) => s + l.trim().length, 0) >= 20 && core.length <= cLines.length && core.every((l) => !l.startsWith('\t'))) {
    const base = minSpaces(core), sDed = core.map((l) => (l.trim() ? l.slice(base).replace(/[ \t]+$/, '') : ''));
    const hits: { idx: number; indent: number }[] = [];
    for (let s = 0; s <= cLines.length - core.length; s++) {
      const win = cLines.slice(s, s + core.length).map((cl) => cl.trimmedRight);
      if (win.some((l) => l.startsWith('\t'))) continue;
      const wi = minSpaces(win);
      if (win.every((l, k) => (l.trim() ? l.slice(wi) : '') === sDed[k])) hits.push({ idx: s, indent: wi });
    }
    if (hits.length > 1) return { kind: 'ambiguous' };
    if (hits.length === 1) {
      const { idx, indent } = hits[0]!, delta = indent - base;
      const reind = rRaw.map((l) => (!l.trim() ? '' : delta > 0 ? `${' '.repeat(delta)}${l}` : delta < 0 ? l.slice(Math.min(-delta, l.match(/^[ ]*/)?.[0].length ?? 0)) : l));
      return { kind: 'matched', start: cLines[idx]!.start, end: cLines[idx + core.length - 1]!.end, replacement: reind.join(eol) };
    }
  }
  return { kind: 'not_found' };
}

export interface PartialPatchFailure {
  index: number;
  edit: { search: string; replace: string };
  errorMessage: string;
  nearbyContext: string;
}

export interface PartialPatchResult {
  path: string;
  appliedCount: number;
  addedLines: number;
  removedLines: number;
  failedEdits: PartialPatchFailure[];
}

function extractNearbyContext(content: string, search: string, radiusLines = 18): string {
  const docLines = content.split(/\r?\n/);
  const lineAnchors = search
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 6)
    .sort((a, b) => b.length - a.length)
    .slice(0, 4);
  const tokenAnchors = (search.match(/[A-Za-z0-9_./:-]{6,}/g) ?? [])
    .sort((a, b) => b.length - a.length)
    .slice(0, 6);
  const anchors = [...new Set([...lineAnchors, ...tokenAnchors])];
  if (!anchors.length) return '';
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < docLines.length; i++) {
    const line = docLines[i]!;
    let score = 0;
    for (const a of anchors) {
      if (line.includes(a)) score += a.length;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestScore === 0) return '';
  const start = Math.max(0, bestIdx - radiusLines);
  const end = Math.min(docLines.length - 1, bestIdx + radiusLines);
  const out: string[] = [];
  for (let i = start; i <= end; i++) out.push(`L${i + 1}: ${docLines[i]}`);
  return out.join('\n').slice(0, 4000);
}

export function applySearchReplacePatchBestEffort(
  workspacePath: string,
  patch: FilePatchOperation,
  lockedFiles = new Set<string>()
): PartialPatchResult {
  const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(workspacePath, patch.path, lockedFiles);
  if (!fs.existsSync(absPath)) {
    return {
      path: normalized,
      appliedCount: 0,
      addedLines: 0,
      removedLines: 0,
      failedEdits: patch.edits.map((edit, i) => ({
        index: i + 1,
        edit,
        errorMessage: `PATCH_TARGET_MISSING: Cannot apply SEARCH/REPLACE to non-existent file ${normalized}`,
        nearbyContext: '',
      })),
    };
  }
  let content = fs.readFileSync(absPath, 'utf8');
  let appliedCount = 0;
  let addedLines = 0;
  let removedLines = 0;
  const failedEdits: PartialPatchFailure[] = [];

  patch.edits.forEach((edit, i) => {
    if (!edit.search?.trim()) {
      failedEdits.push({ index: i + 1, edit, errorMessage: `PATCH_EMPTY_SEARCH: Edit #${i + 1} for ${normalized} has empty search block`, nearbyContext: '' });
      return;
    }
    const m = findUniquePatchSpan(content, edit.search, edit.replace);
    if (m.kind === 'not_found') {
      failedEdits.push({
        index: i + 1,
        edit,
        errorMessage: `PATCH_SEARCH_NOT_FOUND: Edit #${i + 1} for ${normalized} did not match current file contents`,
        nearbyContext: extractNearbyContext(content, edit.search),
      });
      return;
    }
    if (m.kind === 'ambiguous') {
      failedEdits.push({
        index: i + 1,
        edit,
        errorMessage: `PATCH_AMBIGUOUS_MATCH: Edit #${i + 1} for ${normalized} matched multiple locations; include more surrounding context`,
        nearbyContext: extractNearbyContext(content, edit.search),
      });
      return;
    }
    content = content.slice(0, m.start) + m.replacement + content.slice(m.end);
    appliedCount++;
    addedLines += edit.replace.split(/\r?\n/).length;
    removedLines += edit.search.split(/\r?\n/).length;
  });

  if (appliedCount > 0) fs.writeFileSync(absPath, content, 'utf8');
  return { path: normalized, appliedCount, addedLines, removedLines, failedEdits };
}

export function applySearchReplacePatches(workspacePath: string, patches: FilePatchOperation[], lockedFiles = new Set<string>()): string[] {
  const staged = new Map<string, { absPath: string; content: string }>();
  const order: string[] = [];
  for (const patch of patches) {
    const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(workspacePath, patch.path, lockedFiles);
    const existing = staged.get(normalized);
    if (!existing && !fs.existsSync(absPath)) throw new Error(`PATCH_TARGET_MISSING: Cannot apply SEARCH/REPLACE to non-existent file ${normalized}`);
    let content = existing ? existing.content : fs.readFileSync(absPath, 'utf8');
    patch.edits.forEach((edit, i) => {
      if (!edit.search?.trim()) throw new Error(`PATCH_EMPTY_SEARCH: Edit #${i + 1} for ${normalized} has empty search block`);
      const m = findUniquePatchSpan(content, edit.search, edit.replace);
      if (m.kind === 'not_found') throw new Error(`PATCH_SEARCH_NOT_FOUND: Edit #${i + 1} for ${normalized} did not match current file contents`);
      if (m.kind === 'ambiguous') throw new Error(`PATCH_AMBIGUOUS_MATCH: Edit #${i + 1} for ${normalized} matched multiple locations; include more surrounding context`);
      content = content.slice(0, m.start) + m.replacement + content.slice(m.end);
    });
    staged.set(normalized, { absPath, content });
    if (!order.includes(normalized)) order.push(normalized);
  }
  for (const k of order) fs.writeFileSync(staged.get(k)!.absPath, staged.get(k)!.content, 'utf8');
  return order;
}
