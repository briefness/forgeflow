import fs from 'node:fs';
import path from 'node:path';
import { parseSearchReplaceBlocks, type FilePatchOperation } from '../repo-map.js';

export interface StructuredFileResponse {
  summary: string;
  rootCause?: string;
  files: { path: string; content: string }[];
  patches: FilePatchOperation[];
}

const SR_RE = /<<<<<<< SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n=======[ \t]*\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
const XML_SR_RE = /<search>[ \t]*\r?\n?([\s\S]*?)\r?\n?<\/search>\s*<replace>[ \t]*\r?\n?([\s\S]*?)\r?\n?<\/replace>/gi;

const isBogusPlaceholder = (raw: string) => {
  const t = raw.trim();
  return (
    !t ||
    /^<(?:seed:tool_call|tool_call|function_calls|invoke)\b/i.test(t) ||
    /<\/(?:seed:tool_call|tool_call|function_calls)>/i.test(t) ||
    /^(?:<(?:read|view|cat|open|file_view|noop|placeholder)\b[^>]*\/?>\s*)+$/i.test(t)
  );
};

const extractHunks = (body: string, re: RegExp) =>
  [...body.matchAll(re)].map((m) => ({ search: m[1] ?? '', replace: m[2] ?? '' }));

function hasOrphanedConflictMarkers(filePath: string, rawBody: string): boolean {
  if (['.md', '.txt', '.rst'].includes(path.extname(filePath).toLowerCase())) return false;
  return (
    /^[ \t]*(?:<<<<<<<[ \t]*\S*|=======|>>>>>>>[ \t]*\S*)[ \t]*$/m.test(rawBody) ||
    /^\s*<\/?(?:search|replace)>\s*$/im.test(rawBody) ||
    (rawBody.trim().length < 240 && /SEARCH\/REPLACE\s+block\s+outside|outside\s+of\s+<<<FILE>>>/i.test(rawBody))
  );
}

export function hasUnclosedFencedFileBlock(text: string): boolean {
  const open = (text.match(/<<<\s*FILE\b[:\s]*[^\r\n>]+>>>/gi) ?? []).length;
  return open > 0 && open > (text.match(/<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>/gi) ?? []).length;
}

const MONOLITH_CODE_EXTS = new Set([
  '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.py', '.go', '.rs', '.dart', '.swift', '.kt', '.java',
]);
const MONOLITH_EXEMPT_FILES = new Set([
  'public/motion-kit.js', 'public/ui-kit.js', 'public/webgl-stage.js', 'public/globe-3d.js',
  'app/src/design/PrototypeIcons.tsx', 'app/src/design/tokens.ts', 'utils/design-tokens.js',
]);

export function validateFileWriteIntegrity(
  workspacePath: string,
  relPath: string,
  candidateContent: string
): string | null {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const ext = path.extname(norm).toLowerCase();
  const abs = path.resolve(workspacePath, norm);

  if (MONOLITH_CODE_EXTS.has(ext)) {
    const cLines = candidateContent.split(/\r?\n/).length;
    const isTestOrScript = /^(?:tests?|scripts|\.pipeline)\/|\.(?:test|spec)\./i.test(norm);
    if (!isTestOrScript && !MONOLITH_EXEMPT_FILES.has(norm) && cLines > 550) {
      const existingLines = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').split(/\r?\n/).length : 0;
      if (existingLines <= 550) {
        return `GOD_FILE_MONOLITH: Refused to write "${norm}" (${cLines} lines exceeds the 550-line single-file limit). Split sub-components, screens, or domain helpers into separate modular files (each <= 450 lines) and import them!`;
      }
    }
  }

  if (['.mjs', '.js', '.ts', '.tsx'].includes(ext)) {
    if (!fs.existsSync(abs)) return null;
    const existing = fs.readFileSync(abs, 'utf8');
    const eLines = existing.split(/\r?\n/).length;
    const cLines = candidateContent.split(/\r?\n/).length;
    if (eLines >= 40 && cLines < Math.floor(eLines * 0.25)) {
      const getExp = (s: string) => [
        ...new Set([...s.matchAll(/^\s*export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]!)),
      ];
      const eExp = getExp(existing);
      const cExp = new Set(getExp(candidateContent));
      const dropped = eExp.filter((x) => !cExp.has(x));
      if (eExp.length >= 2 && dropped.length >= 2) {
        return `TRUNCATED_MODULE_OVERWRITE: Refused to overwrite "${norm}" (${eLines} lines -> ${cLines} lines) dropping existing exports [${dropped.join(', ')}]`;
      }
    }
    return null;
  }

  if (ext !== '.html' && ext !== '.htm') return null;
  const openSc = (candidateContent.match(/<script\b[^>]*>/gi) ?? []).length;
  const closeSc = (candidateContent.match(/<\/script\s*>/gi) ?? []).length;
  if (openSc > closeSc) {
    return `TRUNCATED_HTML_FILE: Refused to write "${norm}" with unclosed <script> tag (${openSc} opened vs ${closeSc} closed)`;
  }
  const openSt = (candidateContent.match(/<style\b[^>]*>/gi) ?? []).length;
  const closeSt = (candidateContent.match(/<\/style\s*>/gi) ?? []).length;
  if (openSt > closeSt) {
    return `TRUNCATED_HTML_FILE: Refused to write "${norm}" with unclosed <style> tag (${openSt} opened vs ${closeSt} closed)`;
  }
  const hasHtmlOpen = /(?:<!doctype\s+html|<html\b|<body\b)/i.test(candidateContent);
  const hasHtmlClose = /<\/(?:html|body)\s*>/i.test(candidateContent);
  if (hasHtmlOpen && !hasHtmlClose) {
    return `TRUNCATED_HTML_FILE: Refused to write "${norm}" missing closing </body>/</html> tag`;
  }
  if (hasHtmlClose && !hasHtmlOpen) {
    return `TRUNCATED_HTML_FRAGMENT: Refused to write "${norm}" missing opening <!doctype>/<html>/<body> header (detected severed tail fragment)`;
  }
  if (norm === '.pipeline/design-prototype.html' && (!hasHtmlOpen || !hasHtmlClose)) {
    return `TRUNCATED_HTML_FILE: Refused to write "${norm}" without complete <html>...</html> document structure`;
  }
  if (!fs.existsSync(abs)) return null;
  const existing = fs.readFileSync(abs, 'utf8');
  if (!(/<!doctype\s+html|<html\b/i.test(existing) && /<body\b/i.test(existing))) return null;
  if (!(/<!doctype\s+html|<html\b/i.test(candidateContent) && /<body\b/i.test(candidateContent))) {
    return `CORRUPTED_HTML_OVERWRITE: Refused to overwrite full HTML document "${norm}" (${existing.length} bytes) with a non-HTML fragment (${candidateContent.trim().length} bytes)`;
  }
  if (
    norm === 'public/index.html' &&
    existing.length >= 6000 &&
    candidateContent.length < Math.floor(existing.length * 0.3) &&
    fs.existsSync(path.join(workspacePath, '.pipeline/design-prototype.html'))
  ) {
    return `PROTOTYPE_DOWNGRADE_BLOCKED: Refused to shrink promoted design shell "public/index.html" from ${existing.length} bytes to ${candidateContent.length} bytes`;
  }
  return null;
}

function classifyDeliverable(
  filePath: string,
  body: string,
  files: { path: string; content: string }[],
  patchMap: Map<string, { search: string; replace: string }[]>
): void {
  if (!filePath || isBogusPlaceholder(body)) return;
  if (body.includes('<<<<<<< SEARCH')) {
    const edits = extractHunks(body, SR_RE);
    if (edits.length) patchMap.set(filePath, [...(patchMap.get(filePath) ?? []), ...edits]);
  } else if (/<search>[\s\S]*?<\/search>\s*<replace>[\s\S]*?<\/replace>/i.test(body)) {
    const edits = extractHunks(body, XML_SR_RE);
    if (edits.length) patchMap.set(filePath, [...(patchMap.get(filePath) ?? []), ...edits]);
  } else if (hasOrphanedConflictMarkers(filePath, body)) {
    throw new Error(`CORRUPTED_CONFLICT_MARKERS: File block for ${filePath} contains unresolved diff/patch markers`);
  } else {
    const idx = files.findIndex((f) => f.path === filePath);
    if (idx >= 0) {
      const ext = path.extname(filePath).toLowerCase();
      const prev = files[idx]!.content;
      const isHtmlTailSplice =
        (ext === '.html' || ext === '.htm') &&
        /(?:<!doctype\s+html|<html\b)/i.test(prev) &&
        !/<\/html\s*>/i.test(prev) &&
        !/(?:<!doctype\s+html|<html\b)/i.test(body);
      files[idx] = isHtmlTailSplice
        ? { path: filePath, content: `${prev}${body}` }
        : { path: filePath, content: body };
    } else {
      files.push({ path: filePath, content: body });
    }
  }
}

function parseFencedFileBlocks(text: string): StructuredFileResponse | null {
  if (!/<<<\s*FILE\b[:\s]*[^\r\n>]+>>>/i.test(text)) return null;
  const files: { path: string; content: string }[] = [];
  const patchMap = new Map<string, { search: string; replace: string }[]>();
  const re = /<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>[ \t]*\r?\n([\s\S]*?)(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|(?=<<<\s*FILE\b)|$)/gi;

  for (const m of text.matchAll(re)) {
    const fp = (m[1] ?? '').trim().replace(/^[`"']+|[`"']+$/g, '').trim();
    let body = m[2] ?? '';
    if (!fp.toLowerCase().endsWith('.md')) {
      const f = body.trim().match(/^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/);
      if (f?.[1] !== undefined) body = `${f[1]}\n`;
    }
    classifyDeliverable(fp, body, files, patchMap);
  }
  const outside = text.replace(/<<<\s*FILE\b[:\s]*[^\r\n>]+?\s*>>>[ \t]*\r?\n[\s\S]*?(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|$)/gi, '\n');
  for (const s of parseSearchReplaceBlocks(outside)) {
    patchMap.set(s.path, [...(patchMap.get(s.path) ?? []), ...s.edits]);
  }
  const patches: FilePatchOperation[] = [...patchMap.entries()].map(([p, edits]) => ({ path: p, edits }));
  if (!files.length && !patches.length) return null;
  return {
    summary: text.match(/^\s*SUMMARY:\s*(.+)$/im)?.[1]?.trim() || `Generated ${files.length} file(s)${patches.length ? ` and ${patches.length} patch(es)` : ''}`,
    rootCause: text.match(/^\s*ROOT_CAUSE:\s*(.+)$/im)?.[1]?.trim(),
    files,
    patches,
  };
}

function fallbackSalvage(cleaned: string, withoutThinking: string): StructuredFileResponse | null {
  const start = cleaned.indexOf('{');
  if (start >= 0 && /"files"\s*:\s*\[/.test(cleaned)) {
    const slice = cleaned.slice(start);
    const files: { path: string; content: string }[] = [];
    let lastEnd = 0;
    for (const m of slice.matchAll(/"path"\s*:\s*"((?:[^"\\]|\\.)+)"\s*,\s*"content"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      try {
        const p = JSON.parse(`"${m[1]}"`) as string;
        const c = JSON.parse(`"${m[2]}"`) as string;
        if (p && c) files.push({ path: p, content: c });
        lastEnd = (m.index ?? 0) + m[0].length;
      } catch { /* skip malformed entry */ }
    }
    const tr = slice.slice(lastEnd).match(/"path"\s*:\s*"((?:[^"\\]|\\.)+)"\s*,\s*"content"\s*:\s*"([\s\S]+)$/);
    if (tr?.[1] && tr[2]) {
      try {
        const p = JSON.parse(`"${tr[1]}"`) as string;
        const c = JSON.parse(`"${tr[2].replace(/\\$/, '')}"`) as string;
        if (p && c.trim().length >= 80 && !files.some((f) => f.path === p)) files.push({ path: p, content: `${c}\n` });
      } catch { /* skip truncated entry */ }
    }
    if (files.length) {
      let summary = `Recovered ${files.length} file(s) from partial JSON stream`;
      const sm = slice.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1];
      if (sm) try { summary = JSON.parse(`"${sm}"`) as string; } catch { /* default */ }
      return { summary, files, patches: [] };
    }
  }
  const mdFiles: { path: string; content: string }[] = [];
  for (const m of withoutThinking.matchAll(/(?:^|\n)(?:#{1,4}\s*(?:\d+[.)、]\s*)?|\*\*|File:\s*|文件[:：]\s*)[`"']*?((?:\.pipeline\/|[a-zA-Z0-9_-]+\/)[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+|DESIGN\.md|package\.json)[`"']*\*{0,2}[ \t]*\r?\n+```[\w-]*\r?\n([\s\S]*?)\r?\n```/g)) {
    const fp = (m[1] ?? '').trim();
    const body = m[2] ?? '';
    if (fp && body.trim()) {
      const idx = mdFiles.findIndex((f) => f.path === fp);
      if (idx >= 0) mdFiles[idx] = { path: fp, content: `${body}\n` };
      else mdFiles.push({ path: fp, content: `${body}\n` });
    }
  }
  if (mdFiles.length) {
    return {
      summary: `Extracted ${mdFiles.length} file(s) from labeled code blocks`,
      files: mdFiles,
      patches: parseSearchReplaceBlocks(withoutThinking),
    };
  }
  const patches = parseSearchReplaceBlocks(withoutThinking);
  if (patches.length) return { summary: 'Applied SEARCH/REPLACE diff blocks', files: [], patches };
  const htmlFence = withoutThinking.match(/```html\s*\r?\n([\s\S]*?<!doctype\s+html[\s\S]*?<\/html\s*>[\s\S]*?)\r?\n```/i)?.[1]
    ?? withoutThinking.match(/(<!doctype\s+html[\s\S]*?<\/html\s*>)/i)?.[1];
  if (htmlFence && htmlFence.trim().length >= 500 && /<html\b/i.test(htmlFence) && /<\/html\s*>/i.test(htmlFence)) {
    return {
      summary: 'Recovered standalone HTML document as .pipeline/design-prototype.html',
      files: [{ path: '.pipeline/design-prototype.html', content: `${htmlFence.trim()}\n` }],
      patches: [],
    };
  }
  return null;
}

export function parseStructuredJson(raw: string): StructuredFileResponse {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = parseFencedFileBlocks(withoutThinking);
  if (fenced) return fenced;

  const cleaned = withoutThinking.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/, '').trim();
  let parsed: (Partial<StructuredFileResponse> & { files?: unknown }) | null = null;
  try {
    parsed = JSON.parse(cleaned) as Partial<StructuredFileResponse>;
  } catch {
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try { parsed = JSON.parse(cleaned.slice(s, e + 1)) as Partial<StructuredFileResponse>; } catch { /* fallback */ }
    }
  }
  if (!parsed) {
    const recovered = fallbackSalvage(cleaned, withoutThinking);
    if (recovered) return recovered;
    throw new Error(`模型输出未包含可解析的文件块或完整 JSON（前 160 字：${cleaned.slice(0, 160)}）`);
  }

  const patchMap = new Map<string, { search: string; replace: string }[]>();
  if (Array.isArray(parsed.patches)) {
    for (const p of parsed.patches) {
      if (
        p &&
        typeof p.path === 'string' &&
        Array.isArray(p.edits) &&
        p.edits.every((e) => e && typeof e.search === 'string' && typeof e.replace === 'string')
      ) {
        patchMap.set(p.path, [...(patchMap.get(p.path) ?? []), ...p.edits]);
      }
    }
  }
  const rawFiles: { path: string; content: string }[] = Array.isArray(parsed.files)
    ? parsed.files.filter((f): f is { path: string; content: string } => Boolean(f && typeof f.path === 'string' && typeof f.content === 'string'))
    : parsed.files && typeof parsed.files === 'object'
      ? Object.entries(parsed.files as Record<string, unknown>)
          .filter(([, v]) => typeof v === 'string')
          .map(([k, v]) => ({ path: k, content: v as string }))
      : [];

  const safeFiles: { path: string; content: string }[] = [];
  for (const f of rawFiles) classifyDeliverable(f.path.trim(), f.content, safeFiles, patchMap);
  const patches = [...patchMap.entries()].map(([p, edits]) => ({ path: p, edits }));
  if (!safeFiles.length && !patches.length) {
    const recovered = fallbackSalvage(cleaned, withoutThinking);
    if (recovered) return recovered;
    throw new Error(`模型输出虽包含 JSON 片段但未包含任何有效 files/patches 文件块（前 160 字：${cleaned.slice(0, 160)}）`);
  }
  return {
    summary: String(parsed.summary ?? ''),
    rootCause: parsed.rootCause ? String(parsed.rootCause) : undefined,
    files: safeFiles,
    patches,
  };
}

const LOCKED_NO_OP_RE =
  /(?:locked[- ]?file|locked\s+(?:[\w-]+\s+)?test|test[- ]?lock|cannot\s+pass\s+under|impossible\s+under|read[- ]?only|锁定测试|无法修改锁定|只读.*限制)/i;

export function extractLockedConstraintNoOpReport(raw: string): { summary: string; rootCause: string } | null {
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!cleaned || cleaned.length > 4000) return null;
  if (/<(?:seed:tool_call|tool_call|function_calls|invoke)\b/i.test(cleaned)) return null;
  if (/<<<\s*FILE\b/i.test(cleaned)) return null;
  if (/\b(?:now passes|all \d+ .*pass(?:es|ed)?|already pass(?:es|ed)?|no (?:unrelated |application )?changes (?:were |are )?needed)\b/i.test(cleaned)) return null;
  if (!LOCKED_NO_OP_RE.test(cleaned)) return null;

  const hasHeader = /^\s*(?:SUMMARY|ROOT_CAUSE):/im.test(cleaned);
  if (!hasHeader && cleaned.length > 1600) return null;

  const summary = (cleaned.match(/^\s*SUMMARY:\s*(.+)$/im)?.[1]?.trim() || cleaned.slice(0, 280)).slice(0, 400);
  const rootCause = (cleaned.match(/^\s*ROOT_CAUSE:\s*(.+)$/im)?.[1]?.trim() || summary).slice(0, 500);
  return { summary, rootCause };
}
