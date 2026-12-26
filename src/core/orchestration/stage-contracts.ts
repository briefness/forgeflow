import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { validateAcceptanceScenariosFile } from '../acceptance-runner.js';
import { loadBrownfieldBaseline } from '../brownfield.js';
import type { StackProfile } from '../profiles/types.js';
import type { AgentRole } from '../runners/types.js';
import type { StageId } from '../types.js';
import { discoverWorkspaceTestFiles, loadNormalizedTaskSlicesOptional } from './task-slices.js';
export {
  inspectPreLockTestContracts,
  inspectStageContractQuality,
  listMaestroFlowFiles,
  validateMaestroYamlContent,
} from './test-contract-validators.js';

function normalizeSafeRel(ws: string, raw: string): string | null {
  const clean = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || path.isAbsolute(clean)) return null;
  const root = path.resolve(ws);
  const abs = path.resolve(root, clean);
  if (abs === root || !abs.startsWith(root + path.sep)) return null;
  return path.relative(root, abs).replace(/\\/g, '/');
}

function fileHasMinContent(ws: string, rel: string, minChars: number): boolean {
  const abs = path.join(ws, rel);
  if (!fs.existsSync(abs)) return false;
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size === 0) return false;
    if (minChars <= 1) return true;
    return fs.readFileSync(abs, 'utf8').trim().length >= minChars;
  } catch {
    return false;
  }
}

export function extractExpectedTestFileFromCommand(ws: string, cmd?: string | null): string | null {
  if (typeof cmd !== 'string' || !cmd.trim()) return null;
  const m = cmd.match(/(?:\.\/)?(tests\/[A-Za-z0-9._/-]+\.(?:m?js|cjs|ts|tsx|py|go))/);
  return m?.[1] ? normalizeSafeRel(ws, m[1]) : null;
}

export function inspectMissingStageDeliverables(params: {
  stageId: StageId;
  role: AgentRole;
  workspacePath: string;
  profile: StackProfile;
  visualCritique?: string | null;
  slice?: { id: string; scope?: string } | null;
}): string[] {
  const { stageId, role, workspacePath: ws, profile, visualCritique, slice } = params;

  if (stageId === 'S1_PRD_STACK' && role === 'product-analyst') {
    return fileHasMinContent(ws, '.pipeline/01-prd.md', 40) ? [] : ['.pipeline/01-prd.md'];
  }

  if (stageId === 'S2_ARCH_DB' && role === 'solution-architect') {
    return fileHasMinContent(ws, '.pipeline/02-spec.md', 40) ? [] : ['.pipeline/02-spec.md'];
  }

  if (stageId === 'S2_ARCH_DB' && role === 'creative-director' && !visualCritique) {
    return fileHasMinContent(ws, '.pipeline/design-prototype.html', 400)
      ? []
      : ['.pipeline/design-prototype.html'];
  }

  if (stageId === 'S3_TASKS_TESTS' && role === 'qa-engineer') {
    const expectedTest = extractExpectedTestFileFromCommand(ws, profile.commands.test);
    if (!fileHasMinContent(ws, '.pipeline/03-tasks.json', 2)) {
      return ['.pipeline/03-tasks.json', ...(expectedTest ? [expectedTest] : [])];
    }
    const slices = loadNormalizedTaskSlicesOptional(ws);
    if (slices.length === 0) {
      return ['.pipeline/03-tasks.json'];
    }

    const declared = new Set<string>();
    for (const slice of slices) {
      for (const rel of slice.testFiles) {
        const safe = normalizeSafeRel(ws, rel);
        if (safe) declared.add(safe);
      }
    }

    const missing: string[] = [];
    for (const rel of declared) {
      if (!fileHasMinContent(ws, rel, 1)) missing.push(rel);
    }

    const isBrownfield = Boolean(loadBrownfieldBaseline(ws)?.isBrownfield);
    if (!isBrownfield && declared.size === 0 && discoverWorkspaceTestFiles(ws).length === 0) {
      missing.push(expectedTest ?? 'tests/acceptance.test.mjs');
    }

    const scenRel = '.pipeline/acceptance-scenarios.json';
    const scenAbs = path.join(ws, scenRel);
    if (!isBrownfield && fs.existsSync(scenAbs)) {
      try {
        const scenRaw = fs.readFileSync(scenAbs, 'utf8');
        const protoHtml = fs.existsSync(path.join(ws, '.pipeline/design-prototype.html'))
          ? fs.readFileSync(path.join(ws, '.pipeline/design-prototype.html'), 'utf8')
          : '';
        const specText = fs.existsSync(path.join(ws, '.pipeline/02-spec.md'))
          ? fs.readFileSync(path.join(ws, '.pipeline/02-spec.md'), 'utf8')
          : '';
        const hasUntouchedWebItemScaffold =
          /#item-title\b|#item-form\b/.test(scenRaw) &&
          Boolean(protoHtml) &&
          !/\bid=["']item-title["']/i.test(protoHtml);
        const hasUntouchedMobileRecordScaffold =
          /\btestid=record-input\b|\/api\/records\b/.test(scenRaw) &&
          Boolean(specText) &&
          /\/api\/v\d+\/(?!records\b)[a-z]/i.test(specText) &&
          !/\/api\/records\b/i.test(specText);
        if (hasUntouchedWebItemScaffold || hasUntouchedMobileRecordScaffold) {
          missing.push(scenRel);
        }
      } catch { /* non-fatal */ }
    }

    return [...new Set(missing)];
  }

  if (
    stageId === 'S4_BUILD_HEAL' &&
    role === 'fullstack-coder' &&
    profile.targetType === 'mobile' &&
    (!slice || (slice.scope ?? '').toLowerCase() === 'mobile')
  ) {
    const appEntry = path.join(ws, 'app/App.tsx');
    if (fs.existsSync(appEntry)) {
      try {
        const appSrc = fs.readFileSync(appEntry, 'utf8');
        const usesLegacyRecordScaffold = /\.\/src\/components\/RecordCard\b|\buseRecordsStore\b|\bfunction\s+RecordsScreen\b/.test(appSrc);
        if (usesLegacyRecordScaffold) {
          const specText = fs.existsSync(path.join(ws, '.pipeline/02-spec.md'))
            ? fs.readFileSync(path.join(ws, '.pipeline/02-spec.md'), 'utf8')
            : '';
          const isBespokeNonRecordsDomain =
            /\/api\/v\d+\/(?!records\b)[a-z]/i.test(specText) && !/\/api\/records\b/i.test(specText);
          const lockedRequiresRecordInput = ['.maestro/smoke-flow.yaml', '.maestro/offline-resilience.yaml', '.pipeline/acceptance-scenarios.json', 'tests/acceptance.test.mjs']
            .some((rel) => {
              const abs = path.join(ws, rel);
              return fs.existsSync(abs) && /\brecord-input\b/.test(fs.readFileSync(abs, 'utf8'));
            });
          if (isBespokeNonRecordsDomain && !lockedRequiresRecordInput) {
            return ['app/App.tsx'];
          }
        }
      } catch {
        // Non-fatal
      }
    }
  }

  if (stageId === 'S5_STAGE_VERIFY' && role === 'release-verifier') {
    return fileHasMinContent(ws, '.pipeline/04-verify.md', 1) ? [] : ['.pipeline/04-verify.md'];
  }

  if (stageId === 'S6_DEPLOY_VERIFY' && role === 'release-verifier') {
    return fileHasMinContent(ws, '.pipeline/05-production.md', 1) ? [] : ['.pipeline/05-production.md'];
  }

  return [];
}

export function salvagePlainMarkdownReportForStage(
  stageId: StageId,
  role: AgentRole,
  rawText: string
): { path: string; content: string } | null {
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (cleaned.length < 80) return null;
  if (/<(?:seed:)?tool_call\b|<<<\s*FILE\b/i.test(cleaned)) return null;
  if (!/(?:^|\n)(?:#{1,4}\s+\S|[-*+]\s+\S|\d+\.\s+\S)/.test(cleaned)) return null;

  const content = `${cleaned}\n`;
  if (stageId === 'S1_PRD_STACK' && role === 'product-analyst') {
    return { path: '.pipeline/01-prd.md', content };
  }
  if (stageId === 'S5_STAGE_VERIFY' && role === 'release-verifier') {
    return { path: '.pipeline/04-verify.md', content };
  }
  if (stageId === 'S6_DEPLOY_VERIFY' && role === 'release-verifier') {
    return { path: '.pipeline/05-production.md', content };
  }
  return null;
}

export const READONLY_PLATFORM_KIT_FILES = [
  'public/ui-kit.js',
  'public/ui-kit.css',
  'public/motion-kit.js',
  'public/motion-kit.css',
  'public/webgl-stage.js',
  'public/globe-3d.js',
] as const;

const READONLY_KIT_READ_RE =
  /\b(?:read|readFileSync|readFile)\s*\(\s*['"`](?:\.\/|\.\.\/)?(public\/(?:ui-kit|motion-kit|webgl-stage|globe-3d)\.(?:js|css))['"`]\s*(?:,[^)]*)?\)/g;

const READONLY_KIT_ASSIGN_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:await\s+)?(?:read|readFileSync|readFile)\s*\(\s*['"`](?:\.\/|\.\.\/)?(public\/(?:ui-kit|motion-kit|webgl-stage|globe-3d)\.(?:js|css))['"`]\s*(?:,[^)]*)?\)/g;

function stripJsCommentsPreserveLines(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split(/\r?\n/)
    .map((line) => (line.trimStart().startsWith('//') ? '' : line))
    .join('\n');
}

export function inspectReadonlyKitTestDeadlocks(ws: string, testFiles: string[]): string[] {
  const errors: string[] = [];
  for (const rel of testFiles) {
    if (!/\.(?:m?js|cjs|tsx?)$/i.test(rel)) continue;
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    let raw: string;
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const cleaned = stripJsCommentsPreserveLines(raw);
    const hasRegexAssert = /\b(?:assert\.match|assert\.doesNotMatch|\.match\s*\(|\.toMatch\s*\()/.test(cleaned);
    if (hasRegexAssert) {
      const matchedKits = new Set<string>();
      for (const m of cleaned.matchAll(READONLY_KIT_READ_RE)) {
        if (m[1]) matchedKits.add(m[1]);
      }
      if (matchedKits.size > 0) {
        errors.push(
          `[READONLY_KIT_DEADLOCK] ${rel}: 验收测试直接读取并白盒正则断言了只读内置底座文件 (${[...matchedKits].join(', ')}) 的内部源码；S4 严禁修改只读底座文件，加锁后会导致死锁，请改为测试项目业务文件或运行时行为`
        );
      }
    }

    const testHeaderRe = /^(?:test|it)\s*\(\s*(['"`])([^'"`]+)\1\s*,/gm;
    const headers: { title: string; index: number }[] = [];
    for (const m of cleaned.matchAll(testHeaderRe)) {
      if (m[2] && m.index !== undefined) headers.push({ title: m[2], index: m.index });
    }
    const blocks = headers.length > 0
      ? headers.map((h, i) => ({ title: h.title, body: cleaned.slice(h.index, i + 1 < headers.length ? headers[i + 1]!.index : cleaned.length) }))
      : [{ title: rel, body: cleaned }];
    for (const blk of blocks) {
      const scansPublicRoot = /\breaddir(?:Sync)?\b/.test(blk.body) && /['"`]public['"`]/.test(blk.body);
      const assertsLineLimit = /\blines\.length\s*<=\s*\d+|\.split\(\s*['"]\\n['"]\s*\)\.length\s*<=\s*\d+|hard limit \d+ lines/i.test(blk.body);
      const excludesReadonlyKits = /globe-3d/.test(blk.body) && /webgl-stage/.test(blk.body) && /ui-kit/.test(blk.body);
      if (scansPublicRoot && assertsLineLimit && !excludesReadonlyKits) {
        errors.push(
          `[READONLY_KIT_DEADLOCK] ${rel}: 用例 "${blk.title}" 遍历 public/ 目录并断言单文件行数/函数长度上限，但未排除只读内置引擎与原型提取文件 (ui-kit.*, motion-kit.*, globe-3d.js, webgl-stage.js, prototype-runtime.js, prototype-module.js)；其中 public/globe-3d.js 超过 550 行且禁止修改，必须在扫描列表中过滤排除这些内置文件`
        );
      }
    }
  }
  return errors;
}

export function stripFailingReadonlyKitAssertions(ws: string, testFiles: string[]): string[] {
  const healed: string[] = [];
  for (const rel of testFiles) {
    if (!/\.(?:m?js|cjs|tsx?)$/i.test(rel)) continue;
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    let raw: string;
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const kitVars = new Map<string, string>();
    for (const m of raw.matchAll(READONLY_KIT_ASSIGN_RE)) {
      const varName = m[1], kitRel = m[2];
      if (!varName || !kitRel) continue;
      const kitAbs = path.join(ws, kitRel);
      if (fs.existsSync(kitAbs)) {
        try { kitVars.set(varName, fs.readFileSync(kitAbs, 'utf8')); } catch { /* ignore */ }
      }
    }
    if (!kitVars.size) continue;

    let changed = false;
    const nextLines = raw.split(/\r?\n/).map((line) => {
      if (line.trimStart().startsWith('//')) return line;
      const m = line.match(/^(\s*)assert\.(match|doesNotMatch)\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*,\s*\/((?:\\\/|[^/\n])+)\/([gimsuy]*)\s*(?:,[^)]*)?\)\s*;?\s*$/);
      if (!m?.[2] || !m[3] || !m[4]) return line;
      const kitText = kitVars.get(m[3]);
      if (kitText === undefined) return line;
      let ok = true;
      try {
        const re = new RegExp(m[4], (m[5] ?? '').replace(/g/g, ''));
        ok = m[2] === 'match' ? re.test(kitText) : !re.test(kitText);
      } catch {
        return line;
      }
      if (!ok) {
        changed = true;
        return `${m[1] ?? ''}// [auto-pruned impossible assertion on read-only platform kit] ${line.trim()}`;
      }
      return line;
    });
    if (changed) {
      fs.writeFileSync(abs, nextLines.join('\n'), 'utf8');
      healed.push(rel);
    }
  }
  return healed;
}

const RUNTIME_IMPORT_RE = /\b(?:src|backend|app)\/|(?:\bfetch\s*\(|\bhttp\.|\bcreateServer\b|\bopenDb\b|\bopenMobileDb\b)/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const REGEX_PREFIX_CHARS = new Set(['', '(', '[', '{', ',', ':', ';', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>', '\n']);
const REGEX_PREFIX_KEYWORDS = new Set(['return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'of', 'await', 'yield']);

function stripJsStringLiterals(src: string): string {
  let out = '';
  let i = 0;
  let prevNonWs = '';
  let prevIdent = '';
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '/' && src[i + 1] !== '/' && src[i + 1] !== '*' && (REGEX_PREFIX_CHARS.has(prevNonWs) || REGEX_PREFIX_KEYWORDS.has(prevIdent))) {
      i++;
      let inClass = false;
      while (i < src.length && src[i] !== '\n') {
        const c = src[i]!;
        if (c === '\\') { i += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { i++; break; }
        i++;
      }
      out += ' ';
      prevNonWs = ')';
      prevIdent = '';
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i++;
      while (i < src.length) {
        const c = src[i]!;
        if (c === '\\') { i += 2; continue; }
        if (c === quote) { i++; break; }
        if (c === '\n') { out += '\n'; i++; break; }
        i++;
      }
      out += quote;
      prevNonWs = quote;
      prevIdent = '';
      continue;
    }
    if (ch === '`') {
      out += '`';
      i++;
      while (i < src.length) {
        const c = src[i]!;
        if (c === '\\') { i += 2; continue; }
        if (c === '`') { i++; break; }
        if (c === '$' && src[i + 1] === '{') {
          i += 2;
          let depth = 1;
          const exprStart = i;
          while (i < src.length && depth > 0) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}') depth--;
            i++;
          }
          out += '${' + stripJsStringLiterals(src.slice(exprStart, Math.max(exprStart, i - 1))) + '}';
          continue;
        }
        if (c === '\n') out += '\n';
        i++;
      }
      out += '`';
      prevNonWs = '`';
      prevIdent = '';
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < src.length && /[A-Za-z0-9_$]/.test(src[end]!)) end++;
      const ident = src.slice(i, end);
      out += ident;
      prevIdent = ident;
      prevNonWs = ident[ident.length - 1]!;
      i = end;
      continue;
    }
    out += ch;
    if (ch === '\n' || !/\s/.test(ch)) {
      prevNonWs = ch;
      prevIdent = '';
    }
    i++;
  }
  return out;
}

export function inspectSelfContradictoryTestDeadlocks(ws: string, testFiles: string[]): string[] {
  const errors: string[] = [];
  const anonGetAssertions = new Map<string, { ok2xx?: string; deny401?: string; firstRel?: string }>();
  const recordAnonGet = (routeRaw: string, code: number, loc: string, rel: string) => {
    const route = routeRaw.split('?')[0]!.replace(/\/+$/, '') || '/';
    if (!route.startsWith('/api/')) return;
    const entry = anonGetAssertions.get(route) ?? { firstRel: rel };
    if (code >= 200 && code < 300 && !entry.ok2xx) entry.ok2xx = loc;
    else if ((code === 401 || code === 403) && !entry.deny401) entry.deny401 = loc;
    anonGetAssertions.set(route, entry);
  };

  const specAbsForStale = path.join(ws, '.pipeline/02-spec.md');
  const specRawForStale = fs.existsSync(specAbsForStale) ? fs.readFileSync(specAbsForStale, 'utf8') : '';
  const isBespokeNonRecordsDomain =
    Boolean(specRawForStale) &&
    /\/api\/v\d+\/(?!records\b)[a-z]/i.test(specRawForStale) &&
    !/\/api\/records\b/i.test(specRawForStale);
  const backendApiAbs = path.join(ws, 'backend/src/api.mjs');
  const backendApiRaw = fs.existsSync(backendApiAbs) ? fs.readFileSync(backendApiAbs, 'utf8') : '';

  for (const rel of testFiles) {
    if (!/\.(?:m?js|cjs)$/i.test(rel)) continue;
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    let raw: string;
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (
      rel === 'tests/mobile-contract-e2e.mjs' &&
      isBespokeNonRecordsDomain &&
      /\/api\/records\b/.test(raw) &&
      /Mobile Sync Entry/.test(raw) &&
      Boolean(backendApiRaw.trim()) &&
      !/\/api\/records\b/.test(backendApiRaw)
    ) {
      errors.push(
        `[STALE_SCAFFOLD_TEST_LOCK] ${rel}: 锁定 E2E 冒烟脚本仍残留 S0 默认 /api/records (Mobile Sync Entry) 脚手架断言，但已冻结规格 (.pipeline/02-spec.md) 与后端实现均已切换为专属业务路由（无 /api/records）；请按 02-spec.md 真实接口更新 tests/mobile-contract-e2e.mjs`
      );
    }
    const cleaned = stripJsCommentsPreserveLines(raw);

    // Track unauthenticated GET status assertions across all locked JS test files to catch cross-file/intra-file 200 vs 401 deadlocks.
    // Do NOT misclassify a custom `call('GET', ...)` helper as anonymous when that helper injects default auth headers unless `{ anonymous: true }` is passed.
    const callDefMatch = cleaned.match(
      /(?:async\s+function\s+call\b|function\s+call\b|(?:const|let|var)\s+call\s*=\s*(?:async\b)?)\s*(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?:=>|\{)[\s\S]{0,650}/
    );
    const callHelperInjectsDefaultAuth = Boolean(
      callDefMatch &&
        /\b(?:Authorization|authorization|Bearer|authHeaders|demoAuthHeaders|sessionToken|bearerToken|opts\.anonymous)\b/.test(
          callDefMatch[0]
        )
    );
    const lines = cleaned.split(/\r?\n/);
    const varToAnonRoute = new Map<string, { route: string; lineNo: number }>();
    const extractAnonGetFromExpr = (expr: string): string | null => {
      const bareFetch = expr.match(/\bfetch\s*\(\s*[`'"]\$\{[^}]+\}(\/api\/[^`'")\s]+)[`'"]\s*\)/);
      if (bareFetch?.[1]) return bareFetch[1];
      const explicitAnonCall = expr.match(
        /\bcall\s*\(\s*['"]GET['"]\s*,\s*[`'"'](\/api\/[^`'")\s]+)[`'"']\s*,\s*\{\s*anonymous\s*:\s*true\s*\}\s*\)/
      );
      if (explicitAnonCall?.[1]) return explicitAnonCall[1];
      if (!callHelperInjectsDefaultAuth) {
        const bareCall = expr.match(/\bcall\s*\(\s*['"]GET['"]\s*,\s*[`'"'](\/api\/[^`'")\s]+)[`'"']\s*\)/);
        if (bareCall?.[1]) return bareCall[1];
      }
      return null;
    };
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li]!;
      const inlineStatus = line.match(/assert\.(?:strict)?[Ee]qual\s*\(\s*\(\s*await\s+(.+?)\s*\)\.status\s*,\s*(200|201|401|403)\b/);
      if (inlineStatus?.[1]) {
        const route = extractAnonGetFromExpr(inlineStatus[1]);
        if (route) recordAnonGet(route, Number(inlineStatus[2]), `${rel}:${li + 1}`, rel);
      }
      const assignMatch = line.match(/\b(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*await\s+(.+?)\s*;?\s*$/);
      if (assignMatch?.[1] && assignMatch[2]) {
        const route = extractAnonGetFromExpr(assignMatch[2]);
        if (route) {
          varToAnonRoute.set(assignMatch[1], { route, lineNo: li + 1 });
          continue;
        }
      }
      const statusCheck = line.match(/assert\.(?:strict)?[Ee]qual\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\.status\s*,\s*(200|201|401|403)\b/);
      if (statusCheck?.[1]) {
        const tracked = varToAnonRoute.get(statusCheck[1]);
        if (tracked && li - tracked.lineNo <= 4) {
          recordAnonGet(tracked.route, Number(statusCheck[2]), `${rel}:${li + 1}`, rel);
        }
      }
    }

    // 1. Static quote-style contradiction detector (e.g. `test('AC-18: ...')` asserting `includes('"AC-18:')`)
    const readsSelf = /tests\/acceptance\.test/i.test(cleaned) || cleaned.includes(path.basename(rel));
    if (readsSelf) {
      const singleQuotedAcTests = /\b(?:test|it)\s*\(\s*'AC-\d+:/.test(cleaned);
      const doubleQuotedAcTests = /\b(?:test|it)\s*\(\s*"AC-\d+:/.test(cleaned);
      const assertsDoubleQuotedAc = /\.includes\s*\(\s*`"\$\{[^}]+\}:`|\.includes\s*\(\s*'"AC-\d*:/.test(cleaned);
      const assertsSingleQuotedAc = /\.includes\s*\(\s*`'\$\{[^}]+\}:`|\.includes\s*\(\s*"'AC-\d*:/.test(cleaned);
      if ((singleQuotedAcTests && !doubleQuotedAcTests && assertsDoubleQuotedAc)
        || (doubleQuotedAcTests && !singleQuotedAcTests && assertsSingleQuotedAc)) {
        errors.push(
          `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 测试文件自我断言了与实际 test(...) 引号风格冲突的 AC 标题格式（例如单引号 test('AC-18:') 却断言 includes('"AC-18:')）。请移除脆性元测试，或改为兼容单/双引号的正则校验。`
        );
        continue;
      }
    }

    // 1b. JS __proto__ object-literal serialization deadlock detector
    const withoutStrings = stripJsStringLiterals(cleaned);
    const hasBareProtoKey = /[{,]\s*__proto__\s*:/.test(withoutStrings);
    const hasQuotedProtoInPayload = /(?:\bbody\s*:\s*|\bJSON\.stringify\s*\(\s*)\{[^;\n]*['"]__proto__['"]\s*:/.test(cleaned);
    if (hasBareProtoKey || hasQuotedProtoInPayload) {
      errors.push(
        `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 测试在 JS 对象字面量中使用了 { __proto__: ... } 或 { "__proto__": ... }，ECMAScript 会将其视为原型设置器并在 JSON.stringify 时静默丢弃该键，导致后端根本收不到 __proto__ 字段（原型污染 400 断言永远无法通过）。请改用 rawBody 原始 JSON 字符串（如 '{"__proto__":{"admin":true}}'）或计算属性 { ["__proto__"]: ... }。`
      );
      continue;
    }

    // 1c. Hallucinated Node assert.notMatch (Node node:assert only provides assert.doesNotMatch)
    if (/\bassert\.notMatch\s*\(/.test(withoutStrings)) {
      errors.push(
        `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 使用了 Node node:assert 不存在的 API "assert.notMatch(...)"（运行时必报 TypeError: assert.notMatch is not a function），请统一改为标准 API "assert.doesNotMatch(...)"。`
      );
    }

    const protoAbs = path.join(ws, '.pipeline/design-prototype.html');
    const protoRaw = fs.existsSync(protoAbs) ? fs.readFileSync(protoAbs, 'utf8') : '';
    const protoBodyMarkup = protoRaw
      ? protoRaw.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      : '';
    const protoHasSvg = Boolean(protoBodyMarkup) && /<svg\b/i.test(protoBodyMarkup);
    const protoHasDataFfIcon = Boolean(protoBodyMarkup) && /\bdata-ff-icon\s*=/i.test(protoBodyMarkup);
    const protoNavSet = new Set(
      [...protoBodyMarkup.matchAll(/\bdata-nav\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]!).filter(Boolean)
    );

    // 2. Pure-artifact meta-subtest preflight + arithmetic & one-shot mock-reuse deadlock detectors
    const testHeaderRe = /^(?:test|it)\s*\(\s*(['"`])([^'"`]+)\1\s*,/gm;
    const headers: { title: string; index: number }[] = [];
    for (const m of cleaned.matchAll(testHeaderRe)) {
      if (m[2] && m.index !== undefined) headers.push({ title: m[2], index: m.index });
    }
    for (let i = 0; i < headers.length; i++) {
      const cur = headers[i]!;
      const nextIdx = i + 1 < headers.length ? headers[i + 1]!.index : cleaned.length;
      const body = cleaned.slice(cur.index, nextIdx);

      // 2a. Array literal sum vs .reduce(...) assertion contradiction (e.g. [4000,2500,2000,1200,800] vs 10000)
      const arrayAssertRe = /\bassert\.deep(?:Strict)?Equal\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)(?:\.map\((?:[^()]|\([^()]*\))*\))?\s*,\s*\[\s*([0-9.,\s-]+)\s*\]/g;
      for (const am of body.matchAll(arrayAssertRe)) {
        const varName = am[1];
        const rawNums = am[2];
        if (!varName || !rawNums) continue;
        const nums = rawNums.split(',').map((s) => Number(s.trim()));
        if (nums.length < 2 || nums.some((n) => !Number.isFinite(n))) continue;
        const sumRe = new RegExp(`\\bassert\\.(?:strict)?[Ee]qual\\s*\\(\\s*${escapeRegExp(varName)}\\.reduce\\([\\s\\S]{0,160}?\\)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*[,)]`);
        const sm = body.match(sumRe);
        if (!sm?.[1]) continue;
        const expectedSum = Number(sm[1]);
        const actualSum = nums.reduce((a, b) => a + b, 0);
        if (Number.isFinite(expectedSum) && Math.abs(actualSum - expectedSum) > 1e-9) {
          errors.push(
            `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 用例 "${cur.title}" 存在算术自相矛盾：断言数组 [${nums.join(', ')}] 之和为 ${actualSum}，却同时断言 reduce 总和等于 ${expectedSum}，任何实现都无法同时满足，请修正测试数值`
          );
        }
      }

      // 2b. Consumed one-shot failFirst* mock reused in subsequent state-machine error assertion
      const oneShotRe = /\b(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:await\s+)?[^\n;]*\{[^}]*\bfailFirst[A-Za-z0-9_]*\s*:\s*true\b/g;
      for (const om of body.matchAll(oneShotRe)) {
        const varName = om[1];
        if (!varName) continue;
        const rejectMatch = new RegExp(`\\bassert\\.rejects\\s*\\(\\s*${escapeRegExp(varName)}\\.`).exec(body);
        if (!rejectMatch) continue;
        const afterReject = body.slice(rejectMatch.index + rejectMatch[0].length);
        const reused = new RegExp(`(?:\\{\\s*[^}]*:\\s*|[(,]\\s*)${escapeRegExp(varName)}\\b`).test(afterReject);
        const assertsErrorPhase = /['"]error['"]/.test(afterReject);
        if (reused && assertsErrorPhase) {
          errors.push(
            `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 用例 "${cur.title}" 复用了已被前序 assert.rejects 消费的一次性失败 Mock "${varName}"（failFirst*: true），后续状态机 error 断言必然死锁；请为状态机失败分支单独新建 Mock 实例`
          );
        }
      }

      // 2c. Contradictions against Gate-1-approved .pipeline/design-prototype.html static markup
      if (protoBodyMarkup && body.includes('public/index.html') && !RUNTIME_IMPORT_RE.test(body)) {
        if (protoHasSvg && /assert\.doesNotMatch\s*\([^,\n]+,\s*\/<svg\b/i.test(body)) {
          errors.push(
            `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 用例 "${cur.title}" 断言 public/index.html 不含内联 <svg>，但人工卡点 1 已审批锁定的 .pipeline/design-prototype.html 原生包含 <svg> 矢量图标（且 S5 1:1 视觉还原门禁严禁删改设计稿图标），请对齐设计稿实际图标结构。`
          );
        }
        if (!protoHasDataFfIcon && /assert\.match\s*\([^,\n]+,\s*\/[^/\n]*data-ff-icon=/i.test(body)) {
          errors.push(
            `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 用例 "${cur.title}" 强制断言 public/index.html 包含 data-ff-icon 属性，但已审批锁定的 .pipeline/design-prototype.html 使用的是原生 <svg> 而非 data-ff-icon，请按 .pipeline/design-prototype.html 实际 DOM 属性修正测试断言。`
          );
        }
        if (protoNavSet.size >= 2 && /data-nav/.test(body)) {
          const navLoopMatch = body.match(/for\s*\(\s*const\s+\w+\s+of\s+\[([^\]]+)\]\s*\)[\s\S]{0,180}?data-nav/);
          if (navLoopMatch?.[1]) {
            const assertedNavs = [...navLoopMatch[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!);
            const missingNavs = assertedNavs.filter((n) => !protoNavSet.has(n));
            if (missingNavs.length > 0) {
              errors.push(
                `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 用例 "${cur.title}" 断言了不存在于已锁定设计稿的导航标识 data-nav (${missingNavs.join(', ')})；.pipeline/design-prototype.html 实际锁定导航为 [${[...protoNavSet].join(', ')}]（S5 严禁擅改设计稿导航），请对齐设计稿实际 data-nav 值。`
              );
            }
          }
        }
        const clsLoopMatch = body.match(/for\s*\(\s*const\s+\w+\s+of\s+\[([^\]]+)\]\s*\)[\s\S]{0,200}?class=\["'\]\[\^"'\]\*\\\\b/);
        if (clsLoopMatch?.[1]) {
          const assertedClasses = [...clsLoopMatch[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!);
          const missingStaticClasses = assertedClasses.filter(
            (c) => !new RegExp(`\\bclass=["'][^"']*\\b${escapeRegExp(c)}\\b`).test(protoBodyMarkup)
          );
          if (missingStaticClasses.length > 0) {
            errors.push(
              `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 用例 "${cur.title}" 在静态 public/index.html 上断言了仅存在于设计稿动态脚本/样式或未定义的类名 (${missingStaticClasses.slice(0, 6).join(', ')})，在 .pipeline/design-prototype.html 静态 HTML 中并不存在这些 class 属性；请仅断言静态 HTML 真实存在的锚点或合并读取 public/prototype-runtime.js 与 public/styles.css。`
            );
          }
        }
      }

      const readsMutableAppFiles = /['"`](?:\.\.?\/)?(?:src|backend|app|public|migrations|scripts)\//.test(body);
      const touchesFrozenPipelineArtifact =
        body.includes('.pipeline/03-tasks.json') ||
        body.includes('tests/acceptance.test') ||
        (!readsMutableAppFiles && /\.pipeline\/(?:01-prd\.md|02-spec\.md|schema\.sql|design-prototype\.html|design-tokens\.css)/.test(body));
      if (!touchesFrozenPipelineArtifact || RUNTIME_IMPORT_RE.test(body)) continue;
      try {
        execFileSync(
          process.execPath,
          ['--test', '--test-name-pattern', `^${escapeRegExp(cur.title)}$`, path.resolve(ws, rel)],
          { cwd: path.resolve(ws), timeout: 8_000, stdio: 'pipe' }
        );
      } catch (e: unknown) {
        const stderr = String((e as { stderr?: Buffer | string; stdout?: Buffer | string })?.stderr ?? '');
        const stdout = String((e as { stdout?: Buffer | string })?.stdout ?? '');
        const combinedOut = `${stderr}\n${stdout}`;
        const errLine = combinedOut.match(/^\s*error:\s*(?:\|-\s*\n\s*)?(.+)$/m)?.[1]?.trim();
        const excerpt = (errLine ? `${errLine} | ${combinedOut}` : combinedOut).trim().replace(/\s+/g, ' ').slice(0, 280);
        errors.push(
          `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 锁定前预检发现纯规格/元数据静态用例 "${cur.title}" 在当前已审批锁定的 .pipeline 权威产物上已直接失败（S4/S5 无权篡改锁定测试或已冻结规格，请对齐 .pipeline/schema.sql 与 02-spec.md 实际命名）: ${excerpt}`
        );
      }
    }
  }
  for (const [route, info] of anonGetAssertions) {
    if (info.ok2xx && info.deny401) {
      errors.push(
        `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${info.firstRel ?? 'tests'}: 锁定测试对同一无凭据匿名请求 "GET ${route}" 存在自相矛盾的 HTTP 状态码断言（${info.deny401} 断言匿名返回 401/403，而 ${info.ok2xx} 却断言同一匿名请求返回 200，任何后端实现都无法同时满足）；请严格按 .pipeline/01-prd.md 与 02-spec.md 统一全套测试文件的鉴权契约`
      );
    }
  }
  errors.push(...validateAcceptanceScenariosFile(ws));
  return errors;
}
