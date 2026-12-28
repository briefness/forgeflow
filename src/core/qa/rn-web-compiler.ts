import fs from 'node:fs';
import { createRequire, stripTypeScriptTypes as rawNodeStripTs } from 'node:module';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import { buildVirtualDeviceTwinInitScript } from './virtual-hardware-bus.js';

const nodeStripTs: ((code: string, opts?: { mode?: 'strip' | 'transform' }) => string) | undefined =
  typeof rawNodeStripTs === 'function' ? rawNodeStripTs : undefined;

let cachedTsCompiler: typeof import('typescript') | null | undefined;
function getTypeScriptCompiler(): typeof import('typescript') | null {
  if (cachedTsCompiler !== undefined) return cachedTsCompiler;
  try {
    const req = createRequire(import.meta.url);
    cachedTsCompiler = req('typescript') as typeof import('typescript');
  } catch {
    cachedTsCompiler = null;
  }
  return cachedTsCompiler;
}

export function hasExpoRnEntry(workspacePath: string): boolean {
  return fs.existsSync(path.join(workspacePath, 'app/App.tsx'))
    || fs.existsSync(path.join(workspacePath, 'app/App.jsx'))
    || fs.existsSync(path.join(workspacePath, 'app/App.js'));
}

function readBalanced(src: string, start: number, open: string, close: string): number {
  let depth = 0, quote: string | null = null;
  for (let i = start; i < src.length; i++) {
    const ch = src[i]!;
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return -1;
}

function stripTsDeclarationsAndAnnotations(input: string): string {
  let s = input
    .replace(/\r\n/g, '\n')
    .replace(/import\s+type\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/export\s+type\s+[A-Za-z_$][\w$]*(?:<[^>{};]+>)?\s*=[\s\S]*?;/g, '')
    .replace(/^\s*type\s+[A-Za-z_$][\w$]*(?:<[^>{};]+>)?\s*=[\s\S]*?;/gm, '');

  // Strip interface blocks cleanly using balanced braces
  for (const kw of [/export\s+interface\s+[A-Za-z_$][\w$]*(?:<[^>]+>)?(?:\s+extends\s+[^{]+)?\s*\{/, /^\s*interface\s+[A-Za-z_$][\w$]*(?:<[^>]+>)?(?:\s+extends\s+[^{]+)?\s*\{/m]) {
    while (true) {
      const m = s.match(kw);
      if (!m || m.index === undefined) break;
      const braceOpen = m.index + m[0].length - 1;
      const braceClose = readBalanced(s, braceOpen, '{', '}');
      if (braceClose < 0) break;
      s = s.slice(0, m.index) + s.slice(braceClose + 1);
    }
  }

  // Strip generic type arguments (supports nested generics like useRef<Promise<void> | null>(null))
  for (const fn of ['useState', 'useRef', 'useCallback', 'useMemo', 'useReducer', 'useSyncExternalStore']) {
    const re = new RegExp(`\\b${fn}\\s*<`, 'g');
    let next = '', pos = 0;
    for (const m of s.matchAll(re)) {
      if (m.index === undefined || m.index < pos) continue;
      const openIdx = m.index + m[0].length - 1;
      const closeIdx = readBalanced(s, openIdx, '<', '>');
      if (closeIdx > openIdx && /^\s*\(/.test(s.slice(closeIdx + 1))) {
        next += s.slice(pos, m.index) + fn;
        pos = closeIdx + 1;
      }
    }
    if (pos > 0) s = next + s.slice(pos);
  }
  // Strip `as Type` casts safely (handles `as { foo?: string }`, `as RecordItem[]`, `as const`, `as Tab[][]`)
  let out = '';
  for (let i = 0; i < s.length;) {
    const rest = s.slice(i);
    const asM = rest.match(/^\s+as\s+(?:const\b|\{[^{}]*\}(?:\s*\[\])*|[A-Za-z_$][\w$.<>|&\s]*(?:\s*\[\])*)/);
    if (asM && i > 0 && /[\w)\]"'`>]/.test(s[i - 1]!)) {
      const cand = asM[0];
      if (!/^\s+as\s+in\b/.test(cand) && !/\b(?:return|const|let|var)\s*$/.test(s.slice(Math.max(0, i - 10), i))) {
        i += cand.length;
        continue;
      }
    }
    out += s[i++];
  }
  s = out;

const RN_WEB_ORIGIN_FALLBACK_EXPR =
  "(typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol) ? window.location.origin : 'http://127.0.0.1:4000')";

  // Strip parameter/function return type annotations on common signatures
  s = s
    .replace(/\(\s*\{\s*([A-Za-z_$][\w$]*)\s*\}\s*:\s*\{[^{}]*\}\s*\)/g, '({ $1 })')
    .replace(/([A-Za-z_$][\w$]*)\s*:\s*(?:string|number|boolean|void|any|unknown|never|null|undefined|RecordItem\[\]|RecordItem|SyncPhase|Promise<[^>]+>|\([^)]*\)\s*=>\s*[^\s,)=]+)(?=\s*[,)=])/g, '$1')
    .replace(/\)\s*:\s*(?:Promise<[^>]+>|JSX\.Element|React\.ReactNode|string|number|boolean|void|any|unknown)\s*(?=\{|=>)/g, ') ')
    .replace(/\bprocess\.env\.EXPO_PUBLIC_API_URL\s*\?\?\s*['"][^'"]+['"]/g, RN_WEB_ORIGIN_FALLBACK_EXPR);
  return s;
}

function findJsxTagEnd(src: string, start: number): number {
  let quote: string | null = null, brace = 0, angle = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i]!;
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') brace++;
    else if (ch === '}') brace--;
    else if (brace === 0 && i > start && ch === '<') angle++;
    else if (ch === '>' && brace === 0) {
      if (angle > 0) { angle--; continue; }
      const inner = src.slice(start + 1, i);
      if (/^[A-Za-z_$][\w$]*\s*(?:,\s*|\s+extends\s+)/.test(inner) && /^\s*\(/.test(src.slice(i + 1))) {
        return -1;
      }
      return i;
    }
  }
  return -1;
}

function parseJsxProps(raw: string): string {
  const parts: string[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    if (i >= raw.length) break;
    if (raw[i] === '{') {
      const end = readBalanced(raw, i, '{', '}');
      if (end < 0) break;
      const inner = raw.slice(i + 1, end).trim();
      if (inner.startsWith('...')) {
        parts.push(`...(${transformJsx(inner.slice(3).trim())})`);
      }
      i = end + 1;
      continue;
    }
    const nm = raw.slice(i).match(/^([A-Za-z_$][\w-]*)/);
    if (!nm) { i++; continue; }
    const key = JSON.stringify(nm[1]!);
    i += nm[0].length;
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    if (raw[i] !== '=') { parts.push(`${key}:true`); continue; }
    i++;
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    if (raw[i] === '"' || raw[i] === "'") {
      const q = raw[i++]!, st = i;
      while (i < raw.length && raw[i] !== q) i += raw[i] === '\\' ? 2 : 1;
      parts.push(`${key}:${JSON.stringify(raw.slice(st, i))}`);
      i++;
    } else if (raw[i] === '{') {
      const end = readBalanced(raw, i, '{', '}');
      if (end < 0) break;
      parts.push(`${key}:(${transformJsx(raw.slice(i + 1, end))})`);
      i = end + 1;
    }
  }
  return parts.length ? `{${parts.join(',')}}` : 'null';
}

function isJsxStartAt(src: string, idx: number): boolean {
  if (src[idx] !== '<') return false;
  if (!/^<[A-Za-z>]/.test(src.slice(idx))) return false;
  let j = idx - 1;
  while (j >= 0 && /\s/.test(src[j]!)) j--;
  if (j < 0) return true;
  const prev = src[j]!;
  return '(=,?:[!&|{;>'.includes(prev) || /\b(?:return|case|yield)\s*$/.test(src.slice(Math.max(0, j - 8), j + 1));
}

function parseJsxElement(src: string, start: number): { code: string; end: number } | null {
  const isFrag = src.slice(start, start + 2) === '<>';
  let tag = '__frag', props = 'null', bodyStart = start + 2;
  if (!isFrag) {
    const endGt = findJsxTagEnd(src, start);
    if (endGt < 0) return null;
    const head = src.slice(start + 1, endGt);
    const selfClose = head.trimEnd().endsWith('/');
    const cleaned = selfClose ? head.trimEnd().slice(0, -1) : head;
    const tm = cleaned.match(/^([A-Za-z_$][\w$.]*)/);
    if (!tm) return null;
    let attrStart = tm[0].length;
    if (cleaned[attrStart] === '<') {
      const gEnd = readBalanced(cleaned, attrStart, '<', '>');
      if (gEnd > attrStart) attrStart = gEnd + 1;
    }
    tag = /^[A-Z]/.test(tm[1]!) || tm[1]!.includes('.') ? tm[1]! : JSON.stringify(tm[1]!);
    props = parseJsxProps(cleaned.slice(attrStart));
    if (selfClose) return { code: `__h(${tag},${props})`, end: endGt + 1 };
    bodyStart = endGt + 1;
  }

  const closeToken = isFrag ? '</>' : `</${tag}>`;
  const children: string[] = [];
  let i = bodyStart, textBuf = '';
  const flushText = (keepTrailing = false) => {
    const t = textBuf.replace(/\s+/g, ' ');
    if (t.trim()) {
      const lead = children.length > 0 ? t.replace(/^\s+/, ' ') : t.replace(/^\s+/, '');
      const cleaned = keepTrailing ? lead.replace(/\s+$/, ' ') : lead.replace(/\s+$/, '');
      children.push(JSON.stringify(cleaned));
    }
    textBuf = '';
  };
  while (i < src.length) {
    if (src.slice(i).startsWith(closeToken)) {
      flushText(false);
      return { code: `__h(${tag},${props}${children.length ? `,${children.join(',')}` : ''})`, end: i + closeToken.length };
    }
    if (src[i] === '{') {
      flushText(true);
      const end = readBalanced(src, i, '{', '}');
      if (end < 0) break;
      const inner = src.slice(i + 1, end).trim();
      if (inner && !/^\/\*[\s\S]*\*\/$/.test(inner)) children.push(`(${transformJsx(inner)})`);
      i = end + 1;
      continue;
    }
    if (src[i] === '<' && /^<[A-Za-z>]/.test(src.slice(i)) && !src.slice(i).startsWith('</')) {
      flushText(true);
      const nested = parseJsxElement(src, i);
      if (nested) { children.push(nested.code); i = nested.end; continue; }
    }
    textBuf += src[i++];
  }
  return null;
}

function transformJsx(src: string): string {
  let out = '', quote: string | null = null;
  for (let i = 0; i < src.length;) {
    const ch = src[i]!;
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) out += src[++i];
      else if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); out += nl < 0 ? src.slice(i) : src.slice(i, nl); i = nl < 0 ? src.length : nl; continue; }
    if (ch === '/' && src[i + 1] === '*') { const cl = src.indexOf('*/', i + 2); out += cl < 0 ? src.slice(i) : src.slice(i, cl + 2); i = cl < 0 ? src.length : cl + 2; continue; }
    if (isJsxStartAt(src, i)) {
      const el = parseJsxElement(src, i);
      if (el) { out += el.code; i = el.end; continue; }
    }
    out += ch; i++;
  }
  return out;
}

function cleanNamedImports(raw: string): string {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^type\s+/.test(s))
    .map((s) => s.replace(/\s+as\s+/g, ': '))
    .join(', ');
}

export function transpileTsxModuleToCommonJs(tsxSource: string): string {
  const originFallback =
    "(typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol) ? window.location.origin : 'http://127.0.0.1:4000')";
  const normalized = tsxSource.replace(
    /\bprocess\.env\.EXPO_PUBLIC_API_URL\s*(?:\?\?|\|\|)\s*['"][^'"]+['"]/g,
    originFallback
  );
  const ts = getTypeScriptCompiler();
  if (ts) {
    try {
      const res = ts.transpileModule(normalized, {
        fileName: 'module.tsx',
        compilerOptions: {
          jsx: ts.JsxEmit.React,
          jsxFactory: '__h',
          jsxFragmentFactory: '__frag',
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          isolatedModules: true,
        },
      });
      if (typeof res.outputText === 'string' && res.outputText.trim().length > 0) {
        return `const require = __require;\n${res.outputText}`;
      }
    } catch {
      // Fall back to lightweight stripper below if ts.transpileModule unexpectedly fails
    }
  }

  const jsxFreeCode = transformJsx(normalized);
  let code: string;
  if (nodeStripTs) {
    try {
      code = nodeStripTs(jsxFreeCode, { mode: 'strip' });
    } catch {
      code = stripTsDeclarationsAndAnnotations(jsxFreeCode);
    }
  } else {
    code = stripTsDeclarationsAndAnnotations(jsxFreeCode);
  }
  // Imports -> __require
  code = code
    .replace(/import\s+type\s+[\s\S]*?from\s*['"][^'"]+['"];?/g, '')
    .replace(
      /import\s+([A-Za-z_$][\w$]*)\s*,\s*\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"];?/g,
      (_m, def: string, ns: string, mod: string) =>
        `const ${ns} = __require(${JSON.stringify(mod)}); const ${def} = ${ns}.default || ${ns};`
    )
    .replace(
      /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"];?/g,
      (_m, ns: string, mod: string) => `const ${ns} = __require(${JSON.stringify(mod)});`
    )
    .replace(
      /import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]+?)\}\s*from\s*['"]([^'"]+)['"];?/g,
      (_m, def: string, named: string, mod: string) => {
        const cleaned = cleanNamedImports(named);
        const defStmt = `const ${def} = __require(${JSON.stringify(mod)}).default || __require(${JSON.stringify(mod)});`;
        return cleaned ? `${defStmt} const { ${cleaned} } = __require(${JSON.stringify(mod)});` : defStmt;
      }
    )
    .replace(
      /import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"];?/g,
      (_m, def: string, mod: string) =>
        `const ${def} = __require(${JSON.stringify(mod)}).default || __require(${JSON.stringify(mod)});`
    )
    .replace(
      /import\s*\{([\s\S]+?)\}\s*from\s*['"]([^'"]+)['"];?/g,
      (_m, named: string, mod: string) => {
        const cleaned = cleanNamedImports(named);
        return cleaned ? `const { ${cleaned} } = __require(${JSON.stringify(mod)});` : '';
      }
    )
    .replace(/import\s*['"]([^'"]+)['"];?/g, (_m, mod: string) => `__require(${JSON.stringify(mod)});`);

  // Exports -> preserve local bindings and attach to exports.*
  const exportedNames: string[] = [];
  const defMatch = code.match(/export\s+default\s+(?:(?:async\s+)?function|class)\s+([A-Za-z_$][\w$]*)/);
  const defName = defMatch?.[1];
  code = code
    .replace(/export\s*\*\s*from\s*['"]([^'"]+)['"];?/g, (_m, mod: string) => `Object.assign(exports, __require(${JSON.stringify(mod)}));`)
    .replace(/export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/g, (_m, named: string, mod: string) => {
      const items = named.split(',').map((x) => x.trim()).filter((x) => x && !/^type\s+/.test(x));
      if (!items.length) return '';
      const modRef = `__require(${JSON.stringify(mod)})`;
      return items.map((item) => {
        const [orig, alias] = item.split(/\s+as\s+/i).map((x) => x.trim());
        const outName = alias || orig;
        return orig && outName ? `exports.${outName} = ${modRef}.${orig};` : '';
      }).filter(Boolean).join(' ');
    })
    .replace(/export\s*\{([\s\S]*?)\};?/g, (_m, named: string) => {
      const items = named.split(',').map((x) => x.trim()).filter((x) => x && !/^type\s+/.test(x));
      return items.map((item) => {
        const [orig, alias] = item.split(/\s+as\s+/i).map((x) => x.trim());
        const outName = alias || orig;
        return orig && outName ? `exports.${outName} = ${orig};` : '';
      }).filter(Boolean).join(' ');
    })
    .replace(/export\s+default\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/g, (_m, asyncKw: string | undefined, name: string) => `${asyncKw || ''}function ${name}`)
    .replace(/export\s+default\s+class\s+([A-Za-z_$][\w$]*)/g, (_m, name: string) => `class ${name}`)
    .replace(/export\s+default\s+/g, 'exports.default = ')
    .replace(/export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/g, (_m, asyncKw: string | undefined, name: string) => {
      if (!exportedNames.includes(name)) exportedNames.push(name);
      return `${asyncKw || ''}function ${name}`;
    })
    .replace(/export\s+class\s+([A-Za-z_$][\w$]*)/g, (_m, name: string) => {
      if (!exportedNames.includes(name)) exportedNames.push(name);
      return `class ${name}`;
    })
    .replace(/export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g, (_m, kw: string, name: string) => {
      if (!exportedNames.includes(name)) exportedNames.push(name);
      return `${kw} ${name} =`;
    });
  const suffix: string[] = [];
  for (const name of exportedNames) suffix.push(`exports.${name} = ${name};`);
  if (defName) suffix.push(`exports.default = ${defName};`);
  if (suffix.length) code += `\n${suffix.join('\n')}\n`;
  return code;
}

function collectRnModules(ws: string): Record<string, string> {
  const appRoot = path.join(ws, 'app');
  const mods: Record<string, string> = {};
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && /\.(?:tsx?|jsx?)$/.test(e.name)) {
        const key = `./${path.relative(appRoot, abs).replace(/\\/g, '/').replace(/\.(?:tsx?|jsx?)$/, '')}`;
        const compiled = transpileTsxModuleToCommonJs(fs.readFileSync(abs, 'utf8'));
        try {
          new Function('exports', '__require', '__h', '__frag', compiled);
          mods[key] = compiled;
        } catch (err) {
          const msg = `${key}: ${err instanceof Error ? err.message : String(err)}`;
          mods[key] = `throw new SyntaxError(${JSON.stringify(msg)});`;
        }
      }
    }
  };
  walk(appRoot);
  return mods;
}

export function compileExpoRnWorkspaceToHtml(
  workspacePath: string,
  opts: { projectName?: string; injectTwinScript?: boolean; terminalFormFactor?: TerminalFormFactor }
): string {
  const mods = collectRnModules(workspacePath);
  const title = (opts.projectName?.trim() || path.basename(workspacePath)).replace(/[<>]/g, '');
  const formFactor: TerminalFormFactor = opts.terminalFormFactor === 'miniprogram' ? 'miniprogram' : 'mobile-cross';
  let rootBg = '#0f172a', rootText = '#f8fafc';
  const tokensPath = path.join(workspacePath, '.pipeline/design-tokens.css');
  if (fs.existsSync(tokensPath)) {
    try {
      const css = fs.readFileSync(tokensPath, 'utf8');
      const bgHit = css.match(/--(?:ff-)?color-bg\s*:\s*([^;}\n]+)/i)?.[1]?.trim();
      const txHit = css.match(/--(?:ff-color-text|ff-color-ink|ff-ink-1|color-text)\s*:\s*([^;}\n]+)/i)?.[1]?.trim();
      if (bgHit && /^#[0-9a-fA-F]{3,8}$/.test(bgHit)) rootBg = bgHit;
      if (txHit && /^#[0-9a-fA-F]{3,8}$/.test(txHit)) rootText = txHit;
    } catch { /* fallback defaults */ }
  }
  const twinScript = opts.injectTwinScript === false ? '' : `<script id="ff-virtual-device-twin">${buildVirtualDeviceTwinInitScript({ terminalFormFactor: formFactor })}</script>`;
  const capsuleStyle = formFactor === 'miniprogram'
    ? '\n    #ff-wx-capsule { position: fixed; top: 48px; right: 12px; width: 87px; height: 32px; border-radius: 999px; background: rgba(15,23,42,0.58); border: 1px solid rgba(255,255,255,0.22); color: #fff; font-size: 11px; letter-spacing: 2px; display: flex; align-items: center; justify-content: center; z-index: 30; pointer-events: none; }'
    : '';
  const capsuleHtml = formFactor === 'miniprogram'
    ? '\n  <div id="ff-wx-capsule" aria-label="微信胶囊按钮安全区">••• | ◉</div>'
    : '';
  const modEntries = Object.entries(mods)
    .map(([k, code]) => `${JSON.stringify(k)}: function(exports, __require, __h, __frag) {\n${code.replace(/<\/script/gi, '<\\/script')}\n}`)
    .join(',\n');

  return `<!doctype html>
<html lang="zh-CN" data-ff-terminal="${formFactor}" data-ff-compiler="rn-web-tsx">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${title} · RN-Web 虚拟真机</title>
  ${twinScript}
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100dvh; overflow: hidden; background: ${rootBg}; color: ${rootText}; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", sans-serif; font-size: 14px; line-height: 1.45; max-width: 393px; margin-inline: auto; -webkit-font-smoothing: antialiased; }${capsuleStyle}
    #rn-root { height: 100dvh; max-height: 100dvh; display: flex; flex-direction: column; overflow: hidden; }
    #rn-root div, #rn-root span, #rn-root button { min-width: 0; overflow-wrap: anywhere; }
    #rn-root button { padding: 0; margin: 0; border: 0; background: transparent; color: inherit; text-align: left; max-width: 100%; user-select: none; -webkit-tap-highlight-color: transparent; }
    #rn-root input, #rn-root textarea { margin: 0; border: 0; outline: none; background: transparent; color: inherit; font-family: inherit; appearance: none; -webkit-appearance: none; min-width: 0; }
    #rn-root input::placeholder, #rn-root textarea::placeholder { color: var(--rn-ph, rgba(163,181,172,0.72)); opacity: 1; }
    #rn-root [data-rn-scroll="1"] { overflow-y: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
    #rn-root [data-rn-scroll="1"]::-webkit-scrollbar { display: none; }
    #rn-root [data-rn-scroll="1"] > * { flex-shrink: 0; }
    input, button { font-family: inherit; }
  </style>
</head>
<body>${capsuleHtml}
  <div id="rn-root"></div>
  <script>
  var process = window.process || (window.process = {
    env: {
      NODE_ENV: 'production',
      EXPO_PUBLIC_API_URL: (window.location && /^https?:$/i.test(window.location.protocol)) ? window.location.origin : 'http://127.0.0.1:4000'
    }
  });
  if (!process.env) process.env = {};
  if (!process.env.EXPO_PUBLIC_API_URL) {
    process.env.EXPO_PUBLIC_API_URL = (window.location && /^https?:$/i.test(window.location.protocol)) ? window.location.origin : 'http://127.0.0.1:4000';
  }
  (function(){
    var ROOT = document.getElementById('rn-root');
    var NUM_PX = {
      padding:1,paddingTop:1,paddingBottom:1,paddingLeft:1,paddingRight:1,
      margin:1,marginTop:1,marginBottom:1,marginLeft:1,marginRight:1,
      gap:1,rowGap:1,columnGap:1,
      borderRadius:1,borderTopLeftRadius:1,borderTopRightRadius:1,borderBottomLeftRadius:1,borderBottomRightRadius:1,
      fontSize:1,lineHeight:1,letterSpacing:1,
      minHeight:1,maxHeight:1,minWidth:1,maxWidth:1,width:1,height:1,flexBasis:1,
      borderWidth:1,borderTopWidth:1,borderRightWidth:1,borderBottomWidth:1,borderLeftWidth:1,
      top:1,right:1,bottom:1,left:1
    };
    var BORDER_STYLE_MAP = { borderWidth:'borderStyle', borderTopWidth:'borderTopStyle', borderRightWidth:'borderRightStyle', borderBottomWidth:'borderBottomStyle', borderLeftWidth:'borderLeftStyle' };
    var TRANSFORM_PX = { translateX:1, translateY:1, perspective:1 };
    function hexToRgba(hex, alpha){
      var h = String(hex || '').replace('#', '').trim();
      if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
      if (!/^[0-9a-fA-F]{6}$/.test(h)) return 'rgba(0,0,0,' + alpha + ')';
      return 'rgba(' + parseInt(h.slice(0,2),16) + ',' + parseInt(h.slice(2,4),16) + ',' + parseInt(h.slice(4,6),16) + ',' + alpha + ')';
    }
    function applyStyle(el, st){
      var list = Array.isArray(st) ? st : [st];
      var m = {};
      list.forEach(function(item){ if (!item) return; if (Array.isArray(item)) item.forEach(function(x){ if (x) Object.assign(m, x); }); else Object.assign(m, item); });
      if (m.paddingHorizontal !== undefined) { m.paddingLeft = m.paddingHorizontal; m.paddingRight = m.paddingHorizontal; delete m.paddingHorizontal; }
      if (m.paddingVertical !== undefined) { m.paddingTop = m.paddingVertical; m.paddingBottom = m.paddingVertical; delete m.paddingVertical; }
      if (m.paddingStart !== undefined) { m.paddingLeft = m.paddingStart; delete m.paddingStart; }
      if (m.paddingEnd !== undefined) { m.paddingRight = m.paddingEnd; delete m.paddingEnd; }
      if (m.marginHorizontal !== undefined) { m.marginLeft = m.marginHorizontal; m.marginRight = m.marginHorizontal; delete m.marginHorizontal; }
      if (m.marginVertical !== undefined) { m.marginTop = m.marginVertical; m.marginBottom = m.marginVertical; delete m.marginVertical; }
      if (m.marginStart !== undefined) { m.marginLeft = m.marginStart; delete m.marginStart; }
      if (m.marginEnd !== undefined) { m.marginRight = m.marginEnd; delete m.marginEnd; }
      if (m.start !== undefined) { m.left = m.start; delete m.start; }
      if (m.end !== undefined) { m.right = m.end; delete m.end; }
      if (Array.isArray(m.fontVariant)) {
        if (m.fontVariant.indexOf('tabular-nums') >= 0) el.style.fontVariantNumeric = 'tabular-nums';
        else el.style.fontVariantNumeric = m.fontVariant.join(' ');
        delete m.fontVariant;
      }
      if (Array.isArray(m.transform)) {
        var tParts = [];
        m.transform.forEach(function(entry){
          if (!entry || typeof entry !== 'object') return;
          Object.keys(entry).forEach(function(tk){
            var tv = entry[tk];
            if (tv == null) return;
            tParts.push(tk + '(' + (typeof tv === 'number' && TRANSFORM_PX[tk] ? (tv + 'px') : String(tv)) + ')');
          });
        });
        if (tParts.length) el.style.transform = tParts.join(' ');
        delete m.transform;
      }
      if (!m.boxShadow && (m.shadowOpacity || m.shadowRadius)) {
        var so = m.shadowOffset || { width: 0, height: 4 };
        var sc = hexToRgba(m.shadowColor || '#000000', m.shadowOpacity != null ? m.shadowOpacity : 0.25);
        m.boxShadow = (so.width || 0) + 'px ' + (so.height || 0) + 'px ' + (m.shadowRadius || 8) + 'px ' + sc;
      }
      delete m.shadowColor; delete m.shadowOffset; delete m.shadowOpacity; delete m.shadowRadius; delete m.elevation;
      Object.keys(BORDER_STYLE_MAP).forEach(function(bwKey){
        var bsKey = BORDER_STYLE_MAP[bwKey];
        if (typeof m[bwKey] === 'number' && m[bwKey] > 0 && !m[bsKey] && !m.borderStyle) {
          el.style[bsKey] = 'solid';
        }
      });
      Object.keys(m).forEach(function(k){
        var v = m[k]; if (v == null || v === false) return;
        el.style[k] = typeof v === 'number' && NUM_PX[k] ? (v + 'px') : String(v);
      });
    }
    var __frag = Symbol('frag');
    function __h(type, props){
      var children = [];
      for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
      return { type: type, props: props || {}, children: children.flat(Infinity).filter(function(c){ return c !== null && c !== undefined && c !== false && c !== true; }) };
    }

    // Per-component Fiber hooks runtime w/ cleanup tracking & memoized hooks
    var compMap = Object.create(null), renderGen = 0, curInst = null, effects = [], rerenderTimer = 0, curApp = null;
    var fnIds = typeof WeakMap === 'function' ? new WeakMap() : null, nextFnId = 1;
    function getFnTag(fn){
      if (!fn) return 'Anon';
      var name = fn.displayName || fn.name || 'Anon';
      if (!fnIds) return name;
      var id = fnIds.get(fn);
      if (!id) { id = nextFnId++; fnIds.set(fn, id); }
      return name + '#' + id;
    }
    function getOrCreateInst(key){
      var inst = compMap[key];
      if (!inst) inst = compMap[key] = { states: [], deps: [], refs: [], cleanups: [], hookIdx: 0, seenGen: renderGen, classRef: null };
      inst.hookIdx = 0;
      inst.seenGen = renderGen;
      return inst;
    }
    function withComponent(key, invoke){
      var inst = getOrCreateInst(key);
      var prev = curInst;
      curInst = inst;
      try { return invoke(inst); } finally { curInst = prev; }
    }
    function activeInst(){
      if (!curInst) curInst = getOrCreateInst('__global__');
      return curInst;
    }
    function scheduleRender(){ if (rerenderTimer) return; rerenderTimer = setTimeout(function(){ rerenderTimer = 0; mountRoot(); }, 0); }
    function depsChanged(prev, next){
      if (!prev || !next || prev.length !== next.length) return true;
      for (var k = 0; k < next.length; k++) if (!Object.is(prev[k], next[k])) return true;
      return false;
    }
    function Component(props){ this.props = props || {}; this.state = {}; }
    Component.prototype.setState = function(u){
      var patch = typeof u === 'function' ? u(this.state, this.props) : u;
      if (patch && typeof patch === 'object') Object.assign(this.state, patch);
      scheduleRender();
    };
    var ReactMod = {
      __esModule: true, default: null, createElement: __h, Fragment: __frag, Component: Component,
      memo: function(fn){ return fn; },
      forwardRef: function(fn){ return function(p){ return fn(p, (p && p.ref) || null); }; },
      createContext: function(def){
        var ctx = {
          _val: def,
          Provider: function(p){ if (p && 'value' in p) ctx._val = p.value; return p ? p.children : null; },
          Consumer: function(p){ return p && typeof p.children === 'function' ? p.children(ctx._val) : null; }
        };
        ctx.Provider._isHost = true;
        ctx.Consumer._isHost = true;
        return ctx;
      },
      useContext: function(ctx){ return ctx ? ctx._val : undefined; },
      useState: function(init){
        var inst = activeInst(), i = inst.hookIdx++;
        if (!(i in inst.states)) inst.states[i] = typeof init === 'function' ? init() : init;
        var set = function(next){
          var val = typeof next === 'function' ? next(inst.states[i]) : next;
          if (!Object.is(val, inst.states[i])) { inst.states[i] = val; scheduleRender(); }
        };
        return [inst.states[i], set];
      },
      useRef: function(init){
        var inst = activeInst(), i = inst.hookIdx++;
        if (!(i in inst.refs)) inst.refs[i] = { current: init };
        return inst.refs[i];
      },
      useCallback: function(fn, d){
        var inst = activeInst(), i = inst.hookIdx++;
        if (!inst.refs[i] || depsChanged(inst.refs[i].deps, d)) inst.refs[i] = { val: fn, deps: d ? d.slice() : undefined };
        return inst.refs[i].val;
      },
      useMemo: function(fn, d){
        var inst = activeInst(), i = inst.hookIdx++;
        if (!inst.refs[i] || depsChanged(inst.refs[i].deps, d)) inst.refs[i] = { val: fn(), deps: d ? d.slice() : undefined };
        return inst.refs[i].val;
      },
      useEffect: function(fn, d){
        var inst = activeInst(), i = inst.hookIdx++;
        if (depsChanged(inst.deps[i], d)) {
          inst.deps[i] = d ? d.slice() : undefined;
          effects.push({ fn: fn, inst: inst, idx: i });
        }
      },
      useLayoutEffect: function(fn, d){ return ReactMod.useEffect(fn, d); },
      useReducer: function(reducer, initArg, initFn){
        var pair = ReactMod.useState(function(){ return typeof initFn === 'function' ? initFn(initArg) : initArg; });
        var state = pair[0], setState = pair[1];
        var dispatch = ReactMod.useCallback(function(action){ setState(function(prev){ return reducer(prev, action); }); }, [reducer]);
        return [state, dispatch];
      },
      useSyncExternalStore: function(subscribe, getSnapshot){
        var inst = activeInst(), i = inst.hookIdx++;
        var snap = typeof getSnapshot === 'function' ? getSnapshot() : undefined;
        if (!inst.refs[i]) inst.refs[i] = { snap: snap };
        else inst.refs[i].snap = snap;
        var slot = inst.refs[i];
        ReactMod.useEffect(function(){
          if (typeof subscribe !== 'function' || typeof getSnapshot !== 'function') return;
          var check = function(){
            var next = getSnapshot();
            if (!Object.is(slot.snap, next)) { slot.snap = next; scheduleRender(); }
          };
          var unsub = subscribe(check);
          check();
          return typeof unsub === 'function' ? unsub : undefined;
        }, [subscribe, getSnapshot]);
        return snap;
      },
      useId: function(){
        var inst = activeInst(), i = inst.hookIdx++;
        if (!inst.refs[i]) inst.refs[i] = 'ff-rn-' + String(inst.key || 'root') + '-' + i;
        return inst.refs[i];
      },
      useDeferredValue: function(val){ return val; },
      useTransition: function(){ return [false, function(fn){ if (typeof fn === 'function') fn(); }]; },
      useImperativeHandle: function(ref, createHandle, d){
        ReactMod.useEffect(function(){
          var handle = typeof createHandle === 'function' ? createHandle() : undefined;
          if (typeof ref === 'function') { ref(handle); return function(){ ref(null); }; }
          if (ref && typeof ref === 'object') { ref.current = handle; return function(){ ref.current = null; }; }
        }, d);
      },
      startTransition: function(fn){ if (typeof fn === 'function') fn(); },
      memo: function(Comp){ return Comp; },
      forwardRef: function(render){
        var wrapped = function(props){ return render(props, props && props.ref || null); };
        wrapped._isHost = Boolean(render && render._isHost);
        return wrapped;
      }
    };
    ReactMod.default = ReactMod;

    function host(fn){ fn._isHost = true; return fn; }
    function mkBox(tag, display){ return host(function(props){ return { _dom: tag, _display: display, props: props }; }); }
    var SAFE_NOOP = function(){};
    var SAFE_API_STUB = typeof Proxy === 'function' ? new Proxy(function(){ return Promise.resolve(); }, {
      get: function(_t, prop){
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        if (prop === 'remove' || prop === 'stop' || prop === 'cancel' || prop === 'dismiss') return SAFE_NOOP;
        if (/^(?:add|on)[A-Z]|Listener/.test(String(prop))) return function(){ return { remove: SAFE_NOOP }; };
        return SAFE_API_STUB;
      }
    }) : SAFE_NOOP;
    function AnimValue(v){ this._v = v || 0; }
    AnimValue.prototype.setValue = function(n){ this._v = n; };
    AnimValue.prototype.interpolate = function(){ return this._v; };
    AnimValue.prototype.addListener = function(){ return '1'; };
    AnimValue.prototype.removeListener = SAFE_NOOP;
    AnimValue.prototype.removeAllListeners = SAFE_NOOP;
    AnimValue.prototype.stopAnimation = function(cb){ if (cb) cb(this._v); };
    function AnimValueXY(v){ this.x = new AnimValue(v && v.x || 0); this.y = new AnimValue(v && v.y || 0); }
    AnimValueXY.prototype.setValue = function(v){ this.x.setValue(v && v.x || 0); this.y.setValue(v && v.y || 0); };
    AnimValueXY.prototype.getLayout = function(){ return {}; };
    AnimValueXY.prototype.getTranslateTransform = function(){ return []; };
    var makeAnimCtrl = function(){ return { start: function(cb){ if (cb) cb({ finished: true }); }, stop: SAFE_NOOP, reset: SAFE_NOOP }; };
    var renderOptComp = function(c){ return typeof c === 'function' ? c() : (c || null); };

    var RN = {
      View: mkBox('div', 'flex'), SafeAreaView: mkBox('div', 'flex'), SafeAreaProvider: mkBox('div', 'flex'), KeyboardAvoidingView: mkBox('div', 'flex'),
      ImageBackground: mkBox('div', 'flex'),
      StatusBar: host(function(){ return null; }),
      ScrollView: host(function(p){
        var outerStyle = [{ flex: 1, minHeight: 0 }, p.style].filter(Boolean);
        var children = p.contentContainerStyle
          ? [__h(RN.View, { style: p.contentContainerStyle }, p.children)]
          : p.children;
        return { _dom: 'div', _display: 'flex', _scroll: true, props: Object.assign({}, p, { style: outerStyle, children: children }) };
      }),
      Image: host(function(p){ return { _dom: 'img', props: p }; }),
      Text: mkBox('span', 'inline'),
      TextInput: host(function(p){ return { _dom: 'input', props: p }; }),
      Pressable: host(function(p){ return { _dom: 'button', _display: 'flex', props: p }; }),
      TouchableOpacity: host(function(p){ return { _dom: 'button', _display: 'flex', props: p }; }),
      Button: host(function(p){ return { _dom: 'button', props: Object.assign({}, p, { children: p.title || '' }) }; }),
      FlatList: host(function(p){
        var data = Array.isArray(p.data) ? p.data : [];
        var rows = data.length ? data.map(function(item, index){ return p.renderItem ? p.renderItem({ item: item, index: index }) : null; }) : (p.ListEmptyComponent || null);
        var out = [];
        if (p.ListHeaderComponent) out.push(renderOptComp(p.ListHeaderComponent));
        if (Array.isArray(rows)) out.push.apply(out, rows); else if (rows) out.push(rows);
        if (p.ListFooterComponent) out.push(renderOptComp(p.ListFooterComponent));
        return { _dom: 'div', _display: 'flex', _scroll: true, props: Object.assign({}, p, { style: [{ flex: 1, minHeight: 0 }, p.style, p.contentContainerStyle].filter(Boolean), children: out }) };
      }),
      SectionList: host(function(p){
        var secs = Array.isArray(p.sections) ? p.sections : [];
        var out = [];
        if (p.ListHeaderComponent) out.push(renderOptComp(p.ListHeaderComponent));
        if (secs.length) {
          secs.forEach(function(section){
            if (p.renderSectionHeader) out.push(p.renderSectionHeader({ section: section }));
            (Array.isArray(section && section.data) ? section.data : []).forEach(function(item, index){
              if (p.renderItem) out.push(p.renderItem({ item: item, index: index, section: section }));
            });
          });
        } else if (p.ListEmptyComponent) out.push(renderOptComp(p.ListEmptyComponent));
        if (p.ListFooterComponent) out.push(renderOptComp(p.ListFooterComponent));
        return { _dom: 'div', _display: 'flex', _scroll: true, props: Object.assign({}, p, { style: [{ flex: 1, minHeight: 0 }, p.style, p.contentContainerStyle].filter(Boolean), children: out }) };
      }),
      VirtualizedList: host(function(p){
        var count = typeof p.getItemCount === 'function' ? Number(p.getItemCount(p.data) || 0) : 0;
        var out = [];
        if (p.ListHeaderComponent) out.push(renderOptComp(p.ListHeaderComponent));
        if (count > 0) {
          for (var i = 0; i < count; i++) {
            var item = typeof p.getItem === 'function' ? p.getItem(p.data, i) : (p.data && p.data[i]);
            if (p.renderItem) out.push(p.renderItem({ item: item, index: i }));
          }
        } else if (p.ListEmptyComponent) out.push(renderOptComp(p.ListEmptyComponent));
        if (p.ListFooterComponent) out.push(renderOptComp(p.ListFooterComponent));
        return { _dom: 'div', _display: 'flex', _scroll: true, props: Object.assign({}, p, { style: [{ flex: 1, minHeight: 0 }, p.style, p.contentContainerStyle].filter(Boolean), children: out }) };
      }),
      Modal: host(function(p){ return p.visible ? { _dom: 'div', _display: 'flex', props: p } : null; }),
      Switch: host(function(p){ return { _dom: 'input', props: Object.assign({ type: 'checkbox', checked: Boolean(p.value) }, p) }; }),
      ActivityIndicator: host(function(){ return { _dom: 'span', _display: 'inline', props: { children: '加载中...' } }; }),
      RefreshControl: host(function(){ return null; }),
      StyleSheet: { create: function(o){ return o || {}; }, flatten: function(s){ return s; } },
      Platform: { OS: 'ios', select: function(o){ return o.ios || o.web || o.default; } },
      Dimensions: { get: function(){ return { width: window.innerWidth, height: window.innerHeight }; } },
      useSafeAreaInsets: function(){ return { top: 44, bottom: 34, left: 0, right: 0 }; },
      useWindowDimensions: function(){ return { width: window.innerWidth, height: window.innerHeight, scale: 2, fontScale: 1 }; },
      Alert: { alert: function(t, m){ console.warn('[RN Alert]', t, m); } },
      Keyboard: {
        dismiss: function(){ try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (_e) {} },
        addListener: function(){ return { remove: SAFE_NOOP }; },
        removeAllListeners: SAFE_NOOP,
        isVisible: function(){ return false; },
        metrics: function(){ return null; }
      },
      AppState: {
        currentState: 'active',
        addEventListener: function(_t, fn){
          var h = function(){ if (typeof fn === 'function') fn(document.hidden ? 'background' : 'active'); };
          document.addEventListener('visibilitychange', h);
          return { remove: function(){ document.removeEventListener('visibilitychange', h); } };
        }
      },
      BackHandler: { exitApp: SAFE_NOOP, addEventListener: function(){ return { remove: SAFE_NOOP }; }, removeEventListener: SAFE_NOOP },
      Linking: {
        openURL: function(){ return Promise.resolve(true); },
        canOpenURL: function(){ return Promise.resolve(true); },
        getInitialURL: function(){ return Promise.resolve(null); },
        openSettings: function(){ return Promise.resolve(); },
        addEventListener: function(){ return { remove: SAFE_NOOP }; }
      },
      Appearance: { getColorScheme: function(){ return 'dark'; }, addChangeListener: function(){ return { remove: SAFE_NOOP }; } },
      useColorScheme: function(){ return 'dark'; },
      Share: { share: function(){ return Promise.resolve({ action: 'sharedAction' }); }, sharedAction: 'sharedAction', dismissedAction: 'dismissedAction' },
      Vibration: { vibrate: SAFE_NOOP, cancel: SAFE_NOOP },
      PixelRatio: {
        get: function(){ return Math.min(window.devicePixelRatio || 2, 2); },
        getFontScale: function(){ return 1; },
        getPixelSizeForLayoutSize: function(n){ return Math.round((n || 0) * 2); },
        roundToNearestPixel: function(n){ return n || 0; }
      },
      LayoutAnimation: { configureNext: SAFE_NOOP, create: function(){ return {}; }, Types: {}, Properties: {}, Presets: { easeInEaseOut: {}, linear: {}, spring: {} } },
      UIManager: { setLayoutAnimationEnabledExperimental: SAFE_NOOP, measure: function(_n, cb){ if (cb) cb(0,0,0,0,0,0); } },
      InteractionManager: { runAfterInteractions: function(fn){ if (typeof fn === 'function') fn(); return { then: function(cb){ if (cb) cb(); return Promise.resolve(); }, cancel: SAFE_NOOP }; } },
      I18nManager: { isRTL: false, allowRTL: SAFE_NOOP, forceRTL: SAFE_NOOP },
      Easing: {
        linear: function(t){ return t; }, ease: function(t){ return t; },
        quad: function(t){ return t * t; }, cubic: function(t){ return t * t * t; },
        bezier: function(){ return function(t){ return t; }; },
        in: function(f){ return f || function(t){ return t; }; },
        out: function(f){ return f || function(t){ return t; }; },
        inOut: function(f){ return f || function(t){ return t; }; }
      }
    };
    RN.TouchableHighlight = RN.Pressable;
    RN.TouchableWithoutFeedback = RN.Pressable;
    RN.Animated = {
      Value: AnimValue, ValueXY: AnimValueXY,
      timing: makeAnimCtrl, spring: makeAnimCtrl, decay: makeAnimCtrl,
      loop: makeAnimCtrl, sequence: makeAnimCtrl, parallel: makeAnimCtrl, stagger: makeAnimCtrl, delay: makeAnimCtrl,
      event: function(){ return SAFE_NOOP; },
      createAnimatedComponent: function(c){ return c; },
      View: RN.View, Text: RN.Text, Image: RN.Image, ScrollView: RN.ScrollView, FlatList: RN.FlatList
    };
    var RNProxy = typeof Proxy === 'function' ? new Proxy(RN, {
      get: function(t, prop){
        if (prop in t) return t[prop];
        if (typeof prop === 'symbol') return undefined;
        return /^[A-Z]/.test(String(prop)) ? t.View : SAFE_API_STUB;
      }
    }) : RN;
    var UnknownModProxy = typeof Proxy === 'function' ? new Proxy({}, {
      get: function(_t, prop){
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        if (prop === 'default') return UnknownModProxy;
        return /^[A-Z]/.test(String(prop)) ? RN.View : SAFE_API_STUB;
      }
    }) : {};

    var SVG_NS = 'http://www.w3.org/2000/svg';
    function mkSvg(tag){ return host(function(p){ return { _svg: tag, props: p || {} }; }); }
    var RNSvg = {
      __esModule: true,
      default: null,
      Svg: mkSvg('svg'), G: mkSvg('g'), Path: mkSvg('path'), Polyline: mkSvg('polyline'),
      Polygon: mkSvg('polygon'), Line: mkSvg('line'), Circle: mkSvg('circle'), Rect: mkSvg('rect'),
      Defs: mkSvg('defs'), LinearGradient: mkSvg('linearGradient'), Stop: mkSvg('stop'), Text: mkSvg('text'),
      Use: mkSvg('use')
    };
    RNSvg.default = RNSvg.Svg;
    var SVG_ATTR_MAP = { strokeWidth: 'stroke-width', strokeLinecap: 'stroke-linecap', strokeLinejoin: 'stroke-linejoin', strokeDasharray: 'stroke-dasharray', strokeOpacity: 'stroke-opacity', fillOpacity: 'fill-opacity', stopColor: 'stop-color', stopOpacity: 'stop-opacity', fontSize: 'font-size', fontWeight: 'font-weight', letterSpacing: 'letter-spacing', vectorEffect: 'vector-effect', textAnchor: 'text-anchor', clipRule: 'clip-rule', fillRule: 'fill-rule', viewBox: 'viewBox', preserveAspectRatio: 'preserveAspectRatio', xlinkHref: 'href' };
    var IconFallbackProxy = typeof Proxy === 'function' ? new Proxy({}, {
      get: function(_t, name){
        return host(function(p){
          var sz = Number((p && p.size) || 18);
          return __h('span', { style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: sz, height: sz, color: (p && p.color) || 'currentColor', fontSize: Math.max(10, Math.round(sz * 0.72)) }, 'aria-hidden': 'true' }, String(name || '•').slice(0, 1).toUpperCase());
        });
      }
    }) : {};

    var MODS = { ${modEntries} };
    var CACHE = {};
    function resolveMod(fromKey, req){
      if (req === 'react') return ReactMod;
      if (req === 'react-native') return RNProxy;
      if (req === 'react-native-svg') return RNSvg;
      if (req === 'expo-linear-gradient') return {
        LinearGradient: host(function(p){
          var cols = Array.isArray(p.colors) && p.colors.length >= 2 ? p.colors : ['#1e293b', '#0f172a'];
          return { _dom: 'div', _display: 'flex', props: Object.assign({}, p, { style: [{ background: 'linear-gradient(135deg, ' + cols.join(', ') + ')' }, p.style] }) };
        })
      };
      if (req === 'react-native-safe-area-context') return {
        SafeAreaProvider: RN.SafeAreaProvider,
        SafeAreaView: RN.SafeAreaView,
        useSafeAreaInsets: RN.useSafeAreaInsets
      };
      if (req === 'expo-secure-store') {
        var secStore = {
          WHEN_UNLOCKED: 1, AFTER_FIRST_UNLOCK: 2, ALWAYS: 3,
          getItemAsync: function(k){ return Promise.resolve(localStorage.getItem('__ff_sec_' + k)); },
          setItemAsync: function(k, v){ localStorage.setItem('__ff_sec_' + k, String(v)); return Promise.resolve(); },
          deleteItemAsync: function(k){ localStorage.removeItem('__ff_sec_' + k); return Promise.resolve(); }
        };
        return Object.assign({ default: secStore }, secStore);
      }
      if (req === 'expo-haptics') return {
        impactAsync: function(){ return Promise.resolve(); },
        notificationAsync: function(){ return Promise.resolve(); },
        selectionAsync: function(){ return Promise.resolve(); },
        ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
        NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' }
      };
      if (req === '@react-native-community/netinfo') {
        var netInfo = {
          fetch: function(){ return Promise.resolve({ isConnected: navigator.onLine !== false, isInternetReachable: navigator.onLine !== false, type: 'wifi' }); },
          addEventListener: function(){ return function(){}; }
        };
        return Object.assign({ default: netInfo }, netInfo);
      }
      if (req === '@expo/vector-icons' || req.indexOf('@expo/vector-icons/') === 0 || req === 'lucide-react-native') return IconFallbackProxy;
      if (req === 'expo-status-bar') return { StatusBar: function(){ return null; } };
      if (req === 'expo-location') return {
        requestForegroundPermissionsAsync: function(){ return Promise.resolve({ status: 'granted', granted: true }); },
        getCurrentPositionAsync: function(){ return new Promise(function(res, rej){ navigator.geolocation.getCurrentPosition(function(p){ res({ coords: p.coords, timestamp: p.timestamp }); }, rej); }); }
      };
      if (req === 'expo-local-authentication') return {
        hasHardwareAsync: function(){ return Promise.resolve(true); },
        isEnrolledAsync: function(){ return Promise.resolve(true); },
        authenticateAsync: function(){ return Promise.resolve({ success: true }); }
      };
      if (req === '@react-native-async-storage/async-storage') {
        var asyncStore = {
          getItem: function(k){ return Promise.resolve(localStorage.getItem(k)); },
          setItem: function(k, v){ localStorage.setItem(k, v); return Promise.resolve(); },
          removeItem: function(k){ localStorage.removeItem(k); return Promise.resolve(); }
        };
        return Object.assign({ default: asyncStore }, asyncStore);
      }
      if (req === 'expo-clipboard') return {
        setStringAsync: function(){ return Promise.resolve(true); },
        getStringAsync: function(){ return Promise.resolve(''); }
      };
      if (req === 'expo-crypto') return {
        randomUUID: function(){ return (crypto && crypto.randomUUID) ? crypto.randomUUID() : ('id-' + Date.now()); },
        getRandomBytesAsync: function(n){ return Promise.resolve(new Uint8Array(n || 16)); }
      };
      if (req === 'expo-constants') return { default: { expoConfig: {}, manifest: null }, expoConfig: {} };
      if (req === 'expo-linking') return RN.Linking;
      if (req === 'expo-image') return { Image: RN.Image };
      if (req === 'expo-blur') return { BlurView: RN.View };
      if (req === 'expo-network') return {
        getNetworkStateAsync: function(){ return Promise.resolve({ isConnected: navigator.onLine !== false, isInternetReachable: navigator.onLine !== false }); }
      };
      if (req === '@tarojs/components') return {
        View: RN.View, Text: RN.Text, ScrollView: RN.ScrollView, Image: RN.Image,
        Input: RN.TextInput, Textarea: RN.TextInput, Button: RN.Pressable, Switch: RN.Switch
      };
      if (req === '@tarojs/taro') {
        var wxApi = (typeof window !== 'undefined' && window.wx) ? window.wx : {};
        return Object.assign({ default: wxApi, useDidShow: function(fn){ ReactMod.useEffect(fn, []); }, useReady: function(fn){ ReactMod.useEffect(fn, []); } }, wxApi);
      }
      if (req.indexOf('./') !== 0 && req.indexOf('../') !== 0) return UnknownModProxy;
      var baseParts = fromKey.split('/').slice(0, -1).filter(function(p){ return p && p !== '.'; });
      req.split('/').forEach(function(p){ if (p === '.' || !p) return; if (p === '..') baseParts.pop(); else baseParts.push(p); });
      var target = './' + baseParts.join('/').replace(/\\.(tsx?|jsx?)$/, '');
      if (MODS[target]) return loadMod(target);
      return {};
    }
    function loadMod(key){
      if (CACHE[key]) return CACHE[key].exports;
      var mod = { exports: {} }; CACHE[key] = mod;
      if (MODS[key]) MODS[key](mod.exports, function(req){ return resolveMod(key, req); }, __h, __frag);
      return mod.exports;
    }

    function toDom(vnode, pathPrefix){
      var prefix = pathPrefix || 'r';
      if (vnode == null || vnode === false || vnode === true) return null;
      if (typeof vnode === 'string' || typeof vnode === 'number') return document.createTextNode(String(vnode));
      if (Array.isArray(vnode)) {
        var f = document.createDocumentFragment();
        vnode.forEach(function(c, idx){
          var seg = (c && c.props && c.props.key != null) ? String(c.props.key) : String(idx);
          var d = toDom(c, prefix + '/' + seg);
          if (d) f.appendChild(d);
        });
        return f;
      }
      if (vnode.type === __frag) return toDom(vnode.children, prefix + '/<>');
      if (typeof vnode.type === 'function') {
        var callProps = Object.assign({}, vnode.props, { children: vnode.children });
        var keySeg = (vnode.props && vnode.props.key != null) ? String(vnode.props.key) : '0';
        var compKey = prefix + '/' + keySeg + ':' + getFnTag(vnode.type);
        var res;
        if (vnode.type._isHost) {
          res = vnode.type(callProps);
        } else if (vnode.type.prototype && typeof vnode.type.prototype.render === 'function') {
          res = withComponent(compKey, function(inst){
            if (!inst.classRef) inst.classRef = new vnode.type(callProps);
            else inst.classRef.props = callProps;
            return inst.classRef.render();
          });
        } else {
          res = withComponent(compKey, function(){ return vnode.type(callProps); });
        }
        if (res && res._svg) {
          var sel = document.createElementNS(SVG_NS, res._svg);
          var sp = res.props || {};
          Object.keys(sp).forEach(function(k){
            if (k === 'children' || k === 'style' || /^on/i.test(k)) return;
            var v = sp[k]; if (v == null || v === false) return;
            var attr = SVG_ATTR_MAP[k] || k;
            sel.setAttribute(attr, String(v));
          });
          if (sp.style) applyStyle(sel, sp.style);
          var sKids = sp.children !== undefined ? (Array.isArray(sp.children) ? sp.children : [sp.children]) : vnode.children;
          sKids.forEach(function(k, idx){ var d = toDom(k, compKey + '/s' + idx); if (d) sel.appendChild(d); });
          return sel;
        }
        if (res && res._dom) {
          var el = document.createElement(res._dom);
          var p = res.props || {};
          if (res._display === 'flex') { el.style.display = 'flex'; el.style.flexDirection = 'column'; }
          if (res._scroll) el.setAttribute('data-rn-scroll', '1');
          if (p.className) el.setAttribute('class', String(p.className));
          if (p.testID) { el.setAttribute('data-testid', p.testID); el.id = p.testID; }
          if (p.accessibilityLabel) el.setAttribute('aria-label', p.accessibilityLabel);
          if (p.accessibilityRole) el.setAttribute('role', p.accessibilityRole);
          if (p.style) applyStyle(el, typeof p.style === 'function' ? p.style({ pressed: false }) : p.style);
          if (res._dom === 'img') {
            var srcVal = p.source && typeof p.source === 'object' ? p.source.uri : (typeof p.src === 'string' ? p.src : '');
            if (srcVal && /^(?:https?:|data:image\\/|\\/)/i.test(srcVal)) el.src = srcVal;
            el.alt = p.accessibilityLabel || p.alt || '';
          } else if (res._dom === 'input') {
            el.type = p.secureTextEntry ? 'password' : (p.type || 'text');
            if (p.editable === false) el.readOnly = true;
            if (p.placeholderTextColor) el.style.setProperty('--rn-ph', String(p.placeholderTextColor));
            if (p.placeholder) el.placeholder = p.placeholder;
            if (p.maxLength) el.maxLength = p.maxLength;
            if (p.value !== undefined) el.value = String(p.value);
            if (p.onChangeText) el.addEventListener('input', function(e){ p.onChangeText(e.target.value); });
          } else if (res._dom === 'button') {
            el.type = 'button'; el.style.cursor = 'pointer';
            if (p.disabled) el.disabled = true;
            if (p.onPress) el.addEventListener('click', function(){ if (!p.disabled) p.onPress(); });
            if (p.onLongPress) el.addEventListener('contextmenu', function(e){ e.preventDefault(); p.onLongPress(); });
          }
          var kids = p.children !== undefined ? (Array.isArray(p.children) ? p.children : [p.children]) : vnode.children;
          kids.forEach(function(k, idx){
            var kSeg = (k && k.props && k.props.key != null) ? String(k.props.key) : String(idx);
            var d = toDom(k, compKey + '/' + kSeg);
            if (d) el.appendChild(d);
          });
          return el;
        }
        return toDom(res, compKey);
      }
      var el = document.createElement(typeof vnode.type === 'string' ? vnode.type : 'div');
      vnode.children.forEach(function(c, idx){ var d = toDom(c, prefix + '/' + idx); if (d) el.appendChild(d); });
      return el;
    }

    function mountRoot(){
      var activeId = document.activeElement && document.activeElement.id;
      var selStart = activeId && document.activeElement.selectionStart;
      renderGen++; effects = [];
      try {
        var rootKey = 'root:' + getFnTag(curApp);
        var tree = withComponent(rootKey, function(){ return curApp({}); });
        while (ROOT.firstChild) ROOT.removeChild(ROOT.firstChild);
        var dom = toDom(tree, rootKey);
        if (dom) ROOT.appendChild(dom);
        if (activeId) {
          var nextInp = document.getElementById(activeId);
          if (nextInp && nextInp.focus) { nextInp.focus(); if (typeof selStart === 'number' && nextInp.setSelectionRange) try { nextInp.setSelectionRange(selStart, selStart); } catch (_e) {} }
        }
        effects.forEach(function(item){
          try {
            var prevClean = item.inst.cleanups[item.idx];
            if (typeof prevClean === 'function') { try { prevClean(); } catch (_ce) {} }
            var clean = item.fn();
            item.inst.cleanups[item.idx] = typeof clean === 'function' ? clean : null;
          } catch (err) { console.error('[RN useEffect]', err); }
        });
        Object.keys(compMap).forEach(function(k){
          if (compMap[k] && compMap[k].seenGen !== renderGen) {
            (compMap[k].cleanups || []).forEach(function(cl){ if (typeof cl === 'function') try { cl(); } catch (_ue) {} });
            delete compMap[k];
          }
        });
      } catch (err) {
        console.error('[RN-Web Runtime]', err);
        while (ROOT.firstChild) ROOT.removeChild(ROOT.firstChild);
        var eb = document.createElement('div'); eb.style.padding = '20px'; eb.textContent = 'RN-Web 渲染异常：' + String(err && err.message || err);
        ROOT.appendChild(eb);
      }
    }
    var appExports = loadMod('./App');
    curApp = appExports.default || appExports;
    mountRoot();
  })();
  </script>
</body>
</html>`;
}
