import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { resolveFrameworkPlan, type StackPreferences } from '../profiles/framework-catalog.js';
import type { StageId, TargetType } from '../types.js';

const KNOWN_MAESTRO_COMMANDS = new Set([
  'launchApp',
  'tapOn',
  'assertVisible',
  'assertNotVisible',
  'inputText',
  'scroll',
  'scrollUntilVisible',
  'swipe',
  'back',
  'waitForAnimationToEnd',
  'extendedWaitUntil',
  'clearState',
  'stopApp',
  'openLink',
  'pressKey',
  'hideKeyboard',
  'takeScreenshot',
  'repeat',
  'runFlow',
  'evalScript',
  'assertTrue',
  'eraseText',
  'copyTextFrom',
  'pasteText',
  'setLocation',
  'startRecording',
  'stopRecording',
]);

let cachedPythonAvailable: boolean | null = null;
let cachedTs: typeof import('typescript') | null | undefined;

function getTypeScriptCompiler(): typeof import('typescript') | null {
  if (cachedTs !== undefined) return cachedTs;
  try {
    const req = createRequire(import.meta.url);
    cachedTs = req('typescript') as typeof import('typescript');
  } catch {
    cachedTs = null;
  }
  return cachedTs;
}

function isPython3Available(): boolean {
  if (cachedPythonAvailable !== null) return cachedPythonAvailable;
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', ['python3'], {
      stdio: 'ignore',
      timeout: 2000,
    });
    cachedPythonAvailable = true;
  } catch {
    cachedPythonAvailable = false;
  }
  return cachedPythonAvailable;
}

function hasUnclosedQuoteInYamlValue(line: string): boolean {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '\\' && quote === '"') {
      i++;
      continue;
    }
    if (ch === '#' && !quote) break;
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
    } else if ((ch === '"' || ch === "'") && (i === 0 || /[\s:[,]/.test(line[i - 1]!))) {
      quote = ch;
    }
  }
  return quote !== null;
}

export function validateMaestroYamlContent(rel: string, raw: string): string[] {
  const errors: string[] = [];
  const trimmed = raw.trim();
  if (!trimmed) {
    return [`${rel}: Maestro 流程文件为空`];
  }
  const lines = raw.split(/\r?\n/);
  const sepIdx = lines.findIndex((l) => l.trim() === '---');
  if (sepIdx < 0) {
    errors.push(`${rel}: Maestro 流程缺少必需的 "---" 分隔符（头部配置与步骤之间）`);
  }
  const headerLines = sepIdx >= 0 ? lines.slice(0, sepIdx) : lines;
  if (!headerLines.some((l) => /^\s*appId\s*:\s*\S+/.test(l))) {
    errors.push(`${rel}: Maestro 流程头部缺少非空的 "appId:" 声明`);
  }

  const bodyLines = sepIdx >= 0 ? lines.slice(sepIdx + 1) : [];
  let stepCount = 0;
  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i]!;
    const lineNo = (sepIdx >= 0 ? sepIdx + 2 : 1) + i;
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (/^\t+/.test(line) || /^ *\t/.test(line)) {
      errors.push(`${rel}:${lineNo}: YAML 缩进禁止使用制表符 (Tab)`);
    }
    if (hasUnclosedQuoteInYamlValue(line)) {
      errors.push(`${rel}:${lineNo}: YAML 字符串存在未闭合引号`);
    }
    const topStep = line.match(/^-\s+([A-Za-z][A-Za-z0-9_]*)\s*(?::|$)/);
    if (topStep?.[1]) {
      stepCount++;
      const cmd = topStep[1];
      if (!KNOWN_MAESTRO_COMMANDS.has(cmd)) {
        errors.push(`${rel}:${lineNo}: 未知的 Maestro 指令 "${cmd}"`);
      }
    } else if (/^-\s/.test(line)) {
      errors.push(`${rel}:${lineNo}: Maestro 步骤格式不合法，应为 "- <command>" 或 "- <command>: ..."`);
    }
  }
  if (sepIdx >= 0 && stepCount === 0) {
    errors.push(`${rel}: Maestro 流程未定义任何可执行步骤`);
  }
  return errors;
}

function checkBalancedDelimiters(src: string): string | null {
  const stack: string[] = [];
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      i++;
      while (i < src.length) {
        const c = src[i]!;
        if (c === '\\' && q !== '`') {
          i += 2;
          continue;
        }
        if (c === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.pop() !== pairs[ch]) {
        return `括号/花括号不匹配（遇到多余或错位的 "${ch}"）`;
      }
    }
    i++;
  }
  if (stack.length > 0) {
    return `括号/花括号未闭合（缺少 ${stack.length} 个闭合符号）`;
  }
  return null;
}

export function inspectStageContractQuality(params: {
  stageId: StageId;
  workspacePath: string;
  requirement: string;
  targetType: TargetType;
  stackPreferences?: StackPreferences | null;
  isBrownfield?: boolean;
}): string[] {
  const { stageId, workspacePath: ws, requirement, targetType, stackPreferences, isBrownfield } = params;
  const issues: string[] = [];

  if (stageId === 'S1_PRD_STACK') {
    const prdPath = path.join(ws, '.pipeline/01-prd.md');
    if (!fs.existsSync(prdPath)) return issues;
    const prd = fs.readFileSync(prdPath, 'utf8');
    if (!isBrownfield && !/\bAC-\d+\b/i.test(prd)) {
      issues.push('PRD (.pipeline/01-prd.md) 缺少编号化的验收标准（如 AC-1, AC-2, AC-3...），无法建立端到端需求追踪。');
    }
    return issues;
  }

  if (stageId === 'S2_ARCH_DB') {
    const specPath = path.join(ws, '.pipeline/02-spec.md');
    if (!fs.existsSync(specPath)) return issues;
    const spec = fs.readFileSync(specPath, 'utf8');
    const plan = resolveFrameworkPlan({ requirement, targetType, preferences: stackPreferences ?? null });

    if (!isBrownfield && !/\bAC-\d+\b/i.test(spec)) {
      issues.push('规格文档 (.pipeline/02-spec.md) 缺少编号化的验收标准（AC-1..N），S5 质量门禁无法追踪覆盖率。');
    }
    if (!/security|安全|csp|xss|sql|鉴权|auth|rbac|限流|加密|防护/i.test(spec)) {
      issues.push('规格文档 (.pipeline/02-spec.md) 缺少安全与威胁防护设计章节（CSP / XSS / 参数化 SQL / 鉴权 / 限流等）。');
    }
    if (plan.backend.id !== 'static-mock' && plan.database.id !== 'none-mock') {
      if (!/\/api\/|CREATE\s+TABLE|schema|DDL|表结构|接口|endpoint|route|模型/i.test(spec)) {
        issues.push('当前架构包含后端与数据层，但规格文档 (.pipeline/02-spec.md) 缺少 API 接口契约或 SQL 表结构/DDL 设计。');
      }
    }
    if (plan.architecture.id === 'financial-zero-trust-ledger') {
      if (!/idempotency|幂等|ledger|账本|复式|double-entry|transaction|事务|audit|审计/i.test(spec)) {
        issues.push('已选定金融零信任账本架构 (financial-zero-trust-ledger)，规格文档必须明确复式账本/幂等键 (Idempotency-Key)/ACID 事务与审计留痕设计。');
      }
    }
    if (!isBrownfield) {
      const hasUiLayer =
        fs.existsSync(path.join(ws, 'DESIGN.md')) ||
        fs.existsSync(path.join(ws, '.pipeline/design-prototype.html')) ||
        /\bui\b|前端|页面|组件|交互|frontend|page|screen|view|form|表单|列表/i.test(spec);
      if (targetType !== 'api' && hasUiLayer && !/空状态|空态|加载态|报错态|断网|异常态|empty\s*state|loading\s*state|error\s*state|offline/i.test(spec)) {
        issues.push('规格文档 (.pipeline/02-spec.md) 缺少全状态交互流定义（空态 / 加载态 / 报错态 / 断网态），请补充四态行为契约防止前端遗漏异常反馈。');
      }
      if (!/不变量|invariant|约束|constraint|状态机|唯一|unique|>= 0|> 0|precision|精度|校验规则|\bacid\b|double-entry|idempotency|幂等/i.test(spec)) {
        issues.push('规格文档 (.pipeline/02-spec.md) 缺少核心业务不变量或数据约束说明（如非负校验、唯一性约束、合法状态流转）。');
      }
    }
  }

  return issues;
}

export function listMaestroFlowFiles(ws: string): string[] {
  const dir = path.join(ws, '.maestro');
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isFile() && /\.(?:ya?ml)$/i.test(ent.name)) {
      out.push(`.maestro/${ent.name}`);
    }
  }
  return out.sort();
}

export function inspectPreLockTestContracts(ws: string, lockedFiles: string[]): string[] {
  const errors: string[] = [];
  const hasMobileApp = fs.existsSync(path.join(ws, 'app/app.json')) || lockedFiles.some((f) => f.startsWith('.maestro/'));
  const candidateSet = new Set<string>(lockedFiles);
  if (hasMobileApp) {
    for (const mf of listMaestroFlowFiles(ws)) candidateSet.add(mf);
  }

  for (const rel of candidateSet) {
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }

    if (rel.startsWith('.maestro/') && /\.(?:ya?ml)$/i.test(rel)) {
      errors.push(...validateMaestroYamlContent(rel, raw));
      continue;
    }

    if (/\.(?:tsx?)$/i.test(rel)) {
      const ts = getTypeScriptCompiler();
      if (ts) {
        const res = ts.transpileModule(raw, {
          fileName: rel,
          reportDiagnostics: true,
          compilerOptions: {
            jsx: ts.JsxEmit.React,
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
          },
        });
        const diagErrors = (res.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
        if (diagErrors.length > 0) {
          const msg = ts.flattenDiagnosticMessageText(diagErrors[0]!.messageText, ' ').slice(0, 220);
          errors.push(`${rel}: TypeScript 语法校验失败 (${msg})`);
        }
      } else {
        const bal = checkBalancedDelimiters(raw);
        if (bal) errors.push(`${rel}: TypeScript 语法预检失败（${bal}）`);
      }
      continue;
    }

    if (/\.py$/i.test(rel) && isPython3Available()) {
      try {
        execFileSync('python3', ['-m', 'py_compile', abs], { timeout: 8_000, stdio: 'pipe' });
      } catch (e: unknown) {
        const stderr = String((e as { stderr?: Buffer | string })?.stderr ?? e).trim().slice(0, 240);
        errors.push(`${rel}: Python 语法校验失败 (${stderr})`);
      }
      continue;
    }

    if (/\.go$/i.test(rel)) {
      const bal = checkBalancedDelimiters(raw);
      if (bal) errors.push(`${rel}: Go 测试文件语法异常（${bal}）`);
      if (!/\bfunc\s+Test[A-Z0-9_]/.test(raw)) {
        errors.push(`${rel}: Go 测试文件缺少有效的 func Test... 用例`);
      }
      continue;
    }

    if (/\.rs$/i.test(rel)) {
      const bal = checkBalancedDelimiters(raw);
      if (bal) errors.push(`${rel}: Rust 测试文件语法异常（${bal}）`);
      if (!/#\[\s*(?:tokio::)?test\s*\]/.test(raw)) {
        errors.push(`${rel}: Rust 测试文件缺少 #[test] 用例标注`);
      }
    }
  }

  return errors;
}
