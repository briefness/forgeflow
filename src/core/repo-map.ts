import fs from 'node:fs';
import path from 'node:path';
import { assertSafeWorkspaceRelativeWrite, redactSecrets } from './security.js';

export interface SearchReplaceEdit {
  search: string;
  replace: string;
}

export interface FilePatchOperation {
  path: string;
  edits: SearchReplaceEdit[];
}

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline', 'coverage']);
const HARNESS_DOCS = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'];
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go', '.sql']);

/**
 * Extracts high-signal symbol signatures (exports, classes, interfaces, SQL tables, routes)
 * from a workspace to give LLMs Aider-style macro codebase awareness in minimal tokens,
 * alongside any repository-level harness instructions (AGENTS.md / CLAUDE.md).
 */
export function buildRepoMap(workspacePath: string, maxChars = 8000): string {
  if (!fs.existsSync(workspacePath)) return '';
  const sections: string[] = [];
  let remaining = maxChars;

  // 1. Load repository-level agent harness docs (AGENTS.md / CLAUDE.md)
  for (const docRel of HARNESS_DOCS) {
    const abs = path.join(workspacePath, docRel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const content = redactSecrets(fs.readFileSync(abs, 'utf8')).slice(0, 2400);
    const block = `### Repository Harness (${docRel})\n${content}`;
    if (block.length < remaining) {
      sections.push(block);
      remaining -= block.length;
    }
  }

  // 2. Walk codebase and extract compact structural symbols per file
  const entries: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name).toLowerCase())) {
        const rel = path.relative(workspacePath, abs);
        const stat = fs.statSync(abs);
        if (stat.size > 128 * 1024) continue;
        const symbols = extractFileSymbols(fs.readFileSync(abs, 'utf8'));
        entries.push(
          symbols.length > 0 ? `- ${rel}\n  ${symbols.slice(0, 12).join(' | ')}` : `- ${rel}`
        );
      }
    }
  };
  walk(workspacePath);

  if (entries.length > 0) {
    const mapLines: string[] = ['### Repository Symbol Map'];
    for (const line of entries.sort()) {
      if (line.length + 2 > remaining) break;
      mapLines.push(line);
      remaining -= line.length + 2;
    }
    sections.push(mapLines.join('\n'));
  }

  return sections.join('\n\n');
}

function extractFileSymbols(source: string): string[] {
  const symbols: string[] = [];
  const seen = new Set<string>();
  const add = (sym: string) => {
    const clean = sym.replace(/\s+/g, ' ').trim().slice(0, 90);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      symbols.push(clean);
    }
  };

  for (const line of source.split('\n')) {
    const trimmed = line.trim();
    const fnMatch = trimmed.match(
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z0-9_]+)/
    );
    if (fnMatch?.[0]) {
      add(fnMatch[0]);
      continue;
    }
    const constFnMatch = trimmed.match(/^export\s+const\s+([A-Za-z0-9_]+)\s*=/);
    if (constFnMatch?.[1]) {
      add(`export const ${constFnMatch[1]}`);
      continue;
    }
    const sqlMatch = trimmed.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_]+)/i);
    if (sqlMatch?.[1]) {
      add(`TABLE ${sqlMatch[1]}`);
      continue;
    }
    const routeMatch = trimmed.match(
      /url\.pathname\s*===\s*['"]([^'"]+)['"]|\.(?:get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/i
    );
    if (routeMatch) {
      add(`ROUTE ${routeMatch[1] ?? routeMatch[2]}`);
    }
  }
  return symbols;
}

/**
 * Parses Aider-style fenced SEARCH/REPLACE blocks when models emit diff blocks in raw text,
 * including consecutive hunks under a single `FILE: path/to/file.ext` header:
 *   path/to/file.ts
 *   <<<<<<< SEARCH
 *   old code
 *   =======
 *   new code
 *   >>>>>>> REPLACE
 */
export function parseSearchReplaceBlocks(raw: string): FilePatchOperation[] {
  const ops = new Map<string, SearchReplaceEdit[]>();
  const lines = raw.split(/\r?\n/);
  const fileHeaderRe =
    /^[ \t]*(?:FILE:\s*|#{1,4}\s*|\*\*)?`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`?(?:\*\*)?[ \t]*$/;
  const searchStartRe = /^[ \t]*<<<<<<< SEARCH[ \t]*$/;
  const dividerRe = /^[ \t]*=======[ \t]*$/;
  const replaceEndRe = /^[ \t]*>>>>>>> REPLACE[ \t]*$/;
  const fenceRe = /^[ \t]*```[a-zA-Z0-9_-]*[ \t]*$/;

  let lastHeaderPath: string | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (searchStartRe.test(line)) {
      let candidatePath: string | null = lastHeaderPath;
      for (let back = i - 1; back >= Math.max(0, i - 3); back -= 1) {
        const prev = lines[back]!;
        if (fenceRe.test(prev) || prev.trim() === '') continue;
        const hm = prev.match(fileHeaderRe);
        if (hm?.[1]) {
          candidatePath = hm[1].trim();
        }
        break;
      }

      let divIdx = -1;
      let endIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (divIdx < 0 && dividerRe.test(lines[j]!)) {
          divIdx = j;
        } else if (divIdx >= 0 && replaceEndRe.test(lines[j]!)) {
          endIdx = j;
          break;
        } else if (searchStartRe.test(lines[j]!)) {
          break;
        }
      }

      if (candidatePath && divIdx > i && endIdx > divIdx) {
        const search = lines.slice(i + 1, divIdx).join('\n');
        const replace = lines.slice(divIdx + 1, endIdx).join('\n');
        const list = ops.get(candidatePath) ?? [];
        list.push({ search, replace });
        ops.set(candidatePath, list);
        lastHeaderPath = candidatePath;
        i = endIdx + 1;
        continue;
      }
    } else {
      const hm = line.match(fileHeaderRe);
      if (hm?.[1]) {
        lastHeaderPath = hm[1].trim();
      }
    }
    i += 1;
  }
  return [...ops.entries()].map(([p, edits]) => ({ path: p, edits }));
}

interface IndexedLine {
  raw: string;
  trimmedRight: string;
  start: number;
  end: number;
}

function indexContentLines(content: string): IndexedLine[] {
  const indexed: IndexedLine[] = [];
  let cursor = 0;
  while (cursor <= content.length) {
    const nl = content.indexOf('\n', cursor);
    if (nl < 0) {
      const raw = content.slice(cursor);
      indexed.push({
        raw,
        trimmedRight: raw.replace(/[ \t\r]+$/, ''),
        start: cursor,
        end: content.length,
      });
      break;
    }
    const lineEnd = nl > cursor && content[nl - 1] === '\r' ? nl - 1 : nl;
    const raw = content.slice(cursor, lineEnd);
    indexed.push({
      raw,
      trimmedRight: raw.replace(/[ \t]+$/, ''),
      start: cursor,
      end: lineEnd,
    });
    cursor = nl + 1;
  }
  return indexed;
}

function minLeadingSpaces(lines: string[]): number {
  let min = Infinity;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const m = line.match(/^[ ]*/);
    const count = m ? m[0].length : 0;
    if (count < min) min = count;
  }
  return min === Infinity ? 0 : min;
}

function findUniquePatchSpan(
  content: string,
  search: string,
  replace: string
):
  | { kind: 'matched'; start: number; end: number; replacement: string }
  | { kind: 'not_found' }
  | { kind: 'ambiguous' } {
  // Pass 1: Exact substring match
  const exactIdx = content.indexOf(search);
  if (exactIdx >= 0) {
    const secondIdx = content.indexOf(search, exactIdx + search.length);
    if (secondIdx >= 0) return { kind: 'ambiguous' };
    return {
      kind: 'matched',
      start: exactIdx,
      end: exactIdx + search.length,
      replacement: replace,
    };
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const contentLines = indexContentLines(content);
  const rawSearchLines = search.split(/\r?\n/);
  const rawReplaceLines = replace.split(/\r?\n/);

  // Try both verbatim line array and outer-blank-trimmed line array
  const candidates: string[][] = [rawSearchLines];
  let trimStart = 0;
  let trimEnd = rawSearchLines.length;
  while (trimStart < trimEnd && rawSearchLines[trimStart]!.trim() === '') trimStart += 1;
  while (trimEnd > trimStart && rawSearchLines[trimEnd - 1]!.trim() === '') trimEnd -= 1;
  if (trimStart > 0 || trimEnd < rawSearchLines.length) {
    const stripped = rawSearchLines.slice(trimStart, trimEnd);
    if (stripped.length > 0) candidates.push(stripped);
  }

  // Pass 2: Line-ending & trailing-whitespace-normalized exact-indentation match
  for (const sLines of candidates) {
    if (sLines.length === 0 || sLines.length > contentLines.length) continue;
    const sTrimmed = sLines.map((l) => l.replace(/[ \t]+$/, ''));
    const hits: number[] = [];
    for (let start = 0; start <= contentLines.length - sTrimmed.length; start += 1) {
      let ok = true;
      for (let k = 0; k < sTrimmed.length; k += 1) {
        if (contentLines[start + k]!.trimmedRight !== sTrimmed[k]) {
          ok = false;
          break;
        }
      }
      if (ok) hits.push(start);
    }
    if (hits.length > 1) return { kind: 'ambiguous' };
    if (hits.length === 1) {
      const m = hits[0]!;
      return {
        kind: 'matched',
        start: contentLines[m]!.start,
        end: contentLines[m + sTrimmed.length - 1]!.end,
        replacement: rawReplaceLines.join(eol),
      };
    }
  }

  // Pass 3: Uniform leading-indentation-offset match (requires >= 2 non-empty lines & >= 20 non-ws chars)
  const coreSearch = candidates[candidates.length - 1]!;
  const nonEmptyCount = coreSearch.filter((l) => l.trim().length > 0).length;
  const nonWsChars = coreSearch.reduce((sum, l) => sum + l.trim().length, 0);
  if (
    nonEmptyCount >= 2 &&
    nonWsChars >= 20 &&
    coreSearch.length <= contentLines.length &&
    coreSearch.every((l) => !l.startsWith('\t'))
  ) {
    const searchBaseIndent = minLeadingSpaces(coreSearch);
    const sDedented = coreSearch.map((l) =>
      l.trim().length === 0 ? '' : l.slice(searchBaseIndent).replace(/[ \t]+$/, '')
    );
    const hits: { lineIdx: number; targetIndent: number }[] = [];

    for (let start = 0; start <= contentLines.length - coreSearch.length; start += 1) {
      const windowRaw = contentLines
        .slice(start, start + coreSearch.length)
        .map((cl) => cl.trimmedRight);
      if (windowRaw.some((l) => l.startsWith('\t'))) continue;
      const winIndent = minLeadingSpaces(windowRaw);
      let ok = true;
      for (let k = 0; k < coreSearch.length; k += 1) {
        const wNorm = windowRaw[k]!.trim().length === 0 ? '' : windowRaw[k]!.slice(winIndent);
        if (wNorm !== sDedented[k]) {
          ok = false;
          break;
        }
      }
      if (ok) hits.push({ lineIdx: start, targetIndent: winIndent });
    }

    if (hits.length > 1) return { kind: 'ambiguous' };
    if (hits.length === 1) {
      const { lineIdx, targetIndent } = hits[0]!;
      const indentDelta = targetIndent - searchBaseIndent;
      const reindented = rawReplaceLines.map((line) => {
        if (line.trim().length === 0) return '';
        if (indentDelta > 0) return `${' '.repeat(indentDelta)}${line}`;
        if (indentDelta < 0) {
          const removable = Math.min(-indentDelta, (line.match(/^[ ]*/)?.[0].length ?? 0));
          return line.slice(removable);
        }
        return line;
      });
      return {
        kind: 'matched',
        start: contentLines[lineIdx]!.start,
        end: contentLines[lineIdx + coreSearch.length - 1]!.end,
        replacement: reindented.join(eol),
      };
    }
  }

  return { kind: 'not_found' };
}

/**
 * Applies Aider-style SEARCH/REPLACE patches atomically across the entire batch, refusing ambiguous
 * or missing search blocks and enforcing locked-test & path-traversal guardrails.
 */
export function applySearchReplacePatches(
  workspacePath: string,
  patches: FilePatchOperation[],
  lockedFiles: Set<string> = new Set()
): string[] {
  const stagedWrites = new Map<string, { normalized: string; absPath: string; content: string }>();
  const modifiedOrder: string[] = [];

  for (const patch of patches) {
    const { normalized, absPath: abs } = assertSafeWorkspaceRelativeWrite(
      workspacePath,
      patch.path,
      lockedFiles
    );
    const existingStaged = stagedWrites.get(normalized);
    if (!existingStaged && !fs.existsSync(abs)) {
      throw new Error(`PATCH_TARGET_MISSING: Cannot apply SEARCH/REPLACE to non-existent file ${normalized}`);
    }

    let content = existingStaged ? existingStaged.content : fs.readFileSync(abs, 'utf8');
    for (let i = 0; i < patch.edits.length; i += 1) {
      const edit = patch.edits[i]!;
      if (!edit.search || edit.search.trim().length === 0) {
        throw new Error(`PATCH_EMPTY_SEARCH: Edit #${i + 1} for ${normalized} has empty search block`);
      }
      const match = findUniquePatchSpan(content, edit.search, edit.replace);
      if (match.kind === 'not_found') {
        throw new Error(
          `PATCH_SEARCH_NOT_FOUND: Edit #${i + 1} for ${normalized} did not match current file contents`
        );
      }
      if (match.kind === 'ambiguous') {
        throw new Error(
          `PATCH_AMBIGUOUS_MATCH: Edit #${i + 1} for ${normalized} matched multiple locations; include more surrounding context`
        );
      }
      content = content.slice(0, match.start) + match.replacement + content.slice(match.end);
    }

    stagedWrites.set(normalized, { normalized, absPath: abs, content });
    if (!modifiedOrder.includes(normalized)) {
      modifiedOrder.push(normalized);
    }
  }

  for (const key of modifiedOrder) {
    const entry = stagedWrites.get(key)!;
    fs.writeFileSync(entry.absPath, entry.content, 'utf8');
  }

  return modifiedOrder;
}
