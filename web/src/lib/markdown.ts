export interface InlineSpan {
  kind: 'text' | 'code' | 'strong' | 'em';
  value: string;
}

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; spans: InlineSpan[] }
  | { kind: 'paragraph'; spans: InlineSpan[] }
  | { kind: 'quote'; spans: InlineSpan[] }
  | { kind: 'list'; items: InlineSpan[][] }
  | { kind: 'code'; code: string };

export function parseInlineSpans(input: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIdx = 0;

  for (const match of input.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      spans.push({ kind: 'text', value: input.slice(lastIdx, idx) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      spans.push({ kind: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      spans.push({ kind: 'strong', value: raw.slice(2, -2) });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      spans.push({ kind: 'em', value: raw.slice(1, -1) });
    } else {
      spans.push({ kind: 'text', value: raw });
    }
    lastIdx = idx + raw.length;
  }

  if (lastIdx < input.length) {
    spans.push({ kind: 'text', value: input.slice(lastIdx) });
  }
  return spans.length > 0 ? spans : [{ kind: 'text', value: input }];
}

/**
 * Parses Markdown into structured AST blocks so Vue templates render pure DOM text nodes
 * without touching dangerous innerHTML / v-html sinks (eliminating DOM XSS structurally).
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let listItems: InlineSpan[][] | null = null;

  const flushList = () => {
    if (listItems && listItems.length > 0) {
      blocks.push({ kind: 'list', items: listItems });
      listItems = null;
    }
  };

  for (const rawLine of lines) {
    if (rawLine.trim().startsWith('```')) {
      flushList();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        blocks.push({ kind: 'code', code: codeLines.join('\n') });
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(4, Math.max(1, headingMatch[1]!.length)) as 1 | 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, spans: parseInlineSpans(headingMatch[2]!) });
      continue;
    }

    if (trimmed.startsWith('> ')) {
      flushList();
      blocks.push({ kind: 'quote', spans: parseInlineSpans(trimmed.slice(2)) });
      continue;
    }

    const listMatch = trimmed.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      listItems ??= [];
      listItems.push(parseInlineSpans(listMatch[1]!));
      continue;
    }

    flushList();
    blocks.push({ kind: 'paragraph', spans: parseInlineSpans(trimmed) });
  }

  flushList();
  if (inCode && codeLines.length > 0) {
    blocks.push({ kind: 'code', code: codeLines.join('\n') });
  }
  return blocks;
}
