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
}): string[] {
  const { stageId, role, workspacePath: ws, profile, visualCritique } = params;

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

    return [...new Set(missing)];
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
    if (!hasRegexAssert) continue;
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
  for (const rel of testFiles) {
    if (!/\.(?:m?js|cjs)$/i.test(rel)) continue;
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    let raw: string;
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const cleaned = stripJsCommentsPreserveLines(raw);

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

      const touchesMetaArtifact = body.includes('.pipeline/03-tasks.json') || body.includes('tests/acceptance.test');
      if (!touchesMetaArtifact || RUNTIME_IMPORT_RE.test(body)) continue;
      try {
        execFileSync(
          process.execPath,
          ['--test', '--test-name-pattern', `^${escapeRegExp(cur.title)}$`, abs],
          { cwd: ws, timeout: 8_000, stdio: 'pipe' }
        );
      } catch (e: unknown) {
        const stderr = String((e as { stderr?: Buffer | string; stdout?: Buffer | string })?.stderr ?? '');
        const stdout = String((e as { stdout?: Buffer | string })?.stdout ?? '');
        const excerpt = `${stderr}\n${stdout}`.trim().replace(/\s+/g, ' ').slice(0, 260);
        errors.push(
          `[SELF_CONTRADICTORY_TEST_DEADLOCK] ${rel}: 锁定前预检发现纯元数据自检用例 "${cur.title}" 在当前 S3 产物上已直接失败（S4 无权修改锁定测试，继续加锁必将死锁）: ${excerpt}`
        );
      }
    }
  }
  errors.push(...validateAcceptanceScenariosFile(ws));
  return errors;
}
