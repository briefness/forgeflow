import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './security.js';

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
 * Parses Aider-style fenced SEARCH/REPLACE blocks when models emit diff blocks in raw text:
 *   path/to/file.ts
 *   <<<<<<< SEARCH
 *   old code
 *   =======
 *   new code
 *   >>>>>>> REPLACE
 */
export function parseSearchReplaceBlocks(raw: string): FilePatchOperation[] {
  const ops = new Map<string, SearchReplaceEdit[]>();
  const blockRe =
    /(?:^|\n)([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)\s*\n(?:```[a-zA-Z0-9]*\n)?<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(raw)) !== null) {
    const filePath = m[1]!.trim();
    const search = m[2]!;
    const replace = m[3]!;
    const list = ops.get(filePath) ?? [];
    list.push({ search, replace });
    ops.set(filePath, list);
  }
  return [...ops.entries()].map(([p, edits]) => ({ path: p, edits }));
}

/**
 * Applies Aider-style SEARCH/REPLACE patches atomically per file, refusing ambiguous or
 * missing search blocks and enforcing locked-test & path-traversal guardrails.
 */
export function applySearchReplacePatches(
  workspacePath: string,
  patches: FilePatchOperation[],
  lockedFiles: Set<string> = new Set()
): string[] {
  const modified: string[] = [];
  const rootAbs = path.resolve(workspacePath);

  for (const patch of patches) {
    const normalized = path.normalize(patch.path).replace(/^(\.\.[/\\])+/, '');
    if (lockedFiles.has(normalized)) {
      throw new Error(`SECURITY_VIOLATION: Agent attempted to patch locked test file ${normalized}`);
    }
    const abs = path.resolve(rootAbs, normalized);
    if (!abs.startsWith(`${rootAbs}${path.sep}`)) {
      throw new Error(`PATH_TRAVERSAL_BLOCKED: ${patch.path}`);
    }
    if (!fs.existsSync(abs)) {
      throw new Error(`PATCH_TARGET_MISSING: Cannot apply SEARCH/REPLACE to non-existent file ${normalized}`);
    }

    let content = fs.readFileSync(abs, 'utf8');
    for (let i = 0; i < patch.edits.length; i += 1) {
      const edit = patch.edits[i]!;
      if (!edit.search) {
        throw new Error(`PATCH_EMPTY_SEARCH: Edit #${i + 1} for ${normalized} has empty search block`);
      }
      const firstIdx = content.indexOf(edit.search);
      if (firstIdx < 0) {
        throw new Error(
          `PATCH_SEARCH_NOT_FOUND: Edit #${i + 1} for ${normalized} did not match current file contents`
        );
      }
      const secondIdx = content.indexOf(edit.search, firstIdx + edit.search.length);
      if (secondIdx >= 0) {
        throw new Error(
          `PATCH_AMBIGUOUS_MATCH: Edit #${i + 1} for ${normalized} matched multiple locations; include more surrounding context`
        );
      }
      content =
        content.slice(0, firstIdx) + edit.replace + content.slice(firstIdx + edit.search.length);
    }

    fs.writeFileSync(abs, content, 'utf8');
    modified.push(normalized);
  }

  return modified;
}
