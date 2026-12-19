import fs from 'node:fs';
import path from 'node:path';
import { loadBrownfieldBaseline } from '../brownfield.js';
import type { StackProfile } from '../profiles/types.js';
import type { AgentRole } from '../runners/types.js';
import type { StageId } from '../types.js';
import { discoverWorkspaceTestFiles, loadNormalizedTaskSlicesOptional } from './task-slices.js';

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
