import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import type { VerificationCheckItem } from '../runtime-verifier.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__', 'coverage']);
const AST_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx']);
const SQL_VERB_RE = /\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i;
const DB_SINK_METHODS = new Set(['prepare', 'exec', 'query', 'execute']);
const EXEC_SINKS = new Set(['exec', 'execSync']);
const INDIRECT_GLOBALS = new Set(['globalThis', 'window', 'self', 'global']);
const SUSPICIOUS_HOOK_RE = /(?:curl\b[^\n|]*\|\s*(?:sh|bash)|wget\b[^\n|]*\|\s*(?:sh|bash)|\bnc\s+-[a-z]*e\b|powershell(?:\.exe)?\s+-enc)/i;
const FLOATING_SPEC_RE = /^(?:\*|x|latest|next|canary)$/i;
const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];

function walkFiles(root: string, exts: Set<string>, out: string[]): void {
  if (!fs.existsSync(root)) return;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(abs, exts, out);
    else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(abs);
  }
}

function evalConstString(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = evalConstString(node.left);
    const r = evalConstString(node.right);
    if (l !== null && r !== null) return l + r;
  }
  return null;
}

function containsDynamicConcatOrTemplate(node: ts.Expression): { dynamic: boolean; textHint: string } {
  if (ts.isTemplateExpression(node)) {
    const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ');
    return { dynamic: node.templateSpans.length > 0, textHint: parts };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const parts: string[] = [];
    let hasNonLiteral = false;
    const collect = (expr: ts.Expression) => {
      if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        collect(expr.left);
        collect(expr.right);
      } else if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        parts.push(expr.text);
      } else {
        hasNonLiteral = true;
      }
    };
    collect(node);
    return { dynamic: hasNonLiteral, textHint: parts.join(' ') };
  }
  return { dynamic: false, textHint: '' };
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function scanSourceAst(rel: string, content: string, issues: string[]): void {
  const kind = rel.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : rel.endsWith('.ts')
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest, true, kind);

  const evalAliases = new Set<string>();
  const taintedSqlVars = new Map<string, string>();
  const taintedConcatVars = new Set<string>();

  const visit = (node: ts.Node) => {
    // 1. Track aliases & variable-propagated SQL / command concatenations
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text;
      const init = node.initializer;
      if (ts.isIdentifier(init) && (init.text === 'eval' || init.text === 'Function' || evalAliases.has(init.text))) {
        evalAliases.add(name);
      }
      const info = containsDynamicConcatOrTemplate(init);
      if (info.dynamic) {
        taintedConcatVars.add(name);
        if (SQL_VERB_RE.test(info.textHint)) {
          taintedSqlVars.set(name, info.textHint.trim().slice(0, 60));
        }
      }
    }

    // 2. Indirect eval / Function via globalThis['ev' + 'al'] / window['Function']
    if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isIdentifier(node.expression)) {
      if (INDIRECT_GLOBALS.has(node.expression.text)) {
        const key = evalConstString(node.argumentExpression);
        if (key === 'eval' || key === 'Function') {
          issues.push(`${rel}:${lineOf(sf, node)}: 检测到绕过正则的间接动态代码执行 ${node.expression.text}[${key}]`);
        }
      }
    }

    // 3. Call expressions: aliased eval, tainted SQL sink, tainted shell exec sink
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr) && evalAliases.has(expr.text)) {
        issues.push(`${rel}:${lineOf(sf, node)}: 检测到通过别名变量调用 eval/Function (${expr.text}())`);
      }
      if (ts.isPropertyAccessExpression(expr) && DB_SINK_METHODS.has(expr.name.text)) {
        const arg0 = node.arguments[0];
        if (arg0 && ts.isIdentifier(arg0) && taintedSqlVars.has(arg0.text)) {
          issues.push(`${rel}:${lineOf(sf, node)}: 变量 "${arg0.text}" 存在跨行拼接 SQL 并传入 .${expr.name.text}()，高危 SQL 注入风险`);
        } else if (arg0) {
          const inline = containsDynamicConcatOrTemplate(arg0);
          if (inline.dynamic && SQL_VERB_RE.test(inline.textHint)) {
            issues.push(`${rel}:${lineOf(sf, node)}: 检测到动态拼接 SQL 直接传入 .${expr.name.text}()，高危 SQL 注入风险`);
          }
        }
      }
      if ((ts.isIdentifier(expr) && EXEC_SINKS.has(expr.text))
        || (ts.isPropertyAccessExpression(expr) && EXEC_SINKS.has(expr.name.text))) {
        const arg0 = node.arguments[0];
        if (arg0 && ts.isIdentifier(arg0) && taintedConcatVars.has(arg0.text)) {
          issues.push(`${rel}:${lineOf(sf, node)}: 动态拼接变量 "${arg0.text}" 传入命令执行函数，高危 RCE 注入风险`);
        }
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function runAstSecurityAudit(ws: string): VerificationCheckItem {
  const t0 = performance.now();
  const files: string[] = [];
  for (const dir of ['src', 'backend/src', 'public', 'app']) {
    walkFiles(path.join(ws, dir), AST_EXTS, files);
  }
  const issues: string[] = [];
  for (const abs of files) {
    const rel = path.relative(ws, abs).replace(/\\/g, '/');
    let content = '';
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    scanSourceAst(rel, content, issues);
  }
  return {
    dimension: 'security_dast',
    id: 'SEC_AST_TAINT_AUDIT',
    title: 'TypeScript/JS AST 级污点与绕过审计（间接 eval / 跨行拼接 SQL / 动态命令）',
    passed: issues.length === 0,
    durationMs: Number((performance.now() - t0).toFixed(2)),
    detail: issues.length === 0
      ? `已完成 ${files.length} 个源码文件的 AST 级污点扫描，零间接 eval 绕过、零跨行 SQL 拼接注入`
      : issues.slice(0, 6).join('；'),
  };
}

function hasAnyLockfile(ws: string, pkgDir: string): boolean {
  return LOCKFILES.some((lf) => fs.existsSync(path.join(pkgDir, lf)) || fs.existsSync(path.join(ws, lf)));
}

export function runSupplyChainScaAudit(ws: string, opts?: { isBrownfield?: boolean }): VerificationCheckItem {
  const t0 = performance.now();
  const issues: string[] = [];
  const pkgPaths = ['package.json', 'backend/package.json', 'app/package.json']
    .map((rel) => path.join(ws, rel))
    .filter((abs) => fs.existsSync(abs));

  for (const abs of pkgPaths) {
    const rel = path.relative(ws, abs).replace(/\\/g, '/');
    let pkg: {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    try {
      pkg = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch {
      issues.push(`${rel}: JSON 解析失败`);
      continue;
    }
    const deps = pkg.dependencies ?? {};
    const allDeps = { ...deps, ...(pkg.devDependencies ?? {}) };
    for (const [name, spec] of Object.entries(allDeps)) {
      const s = String(spec ?? '').trim();
      if (FLOATING_SPEC_RE.test(s)) {
        issues.push(`${rel}: 依赖 "${name}" 使用不安全的浮动/通配版本 "${s}"`);
      } else if (/^http:\/\//i.test(s)) {
        issues.push(`${rel}: 依赖 "${name}" 使用明文 HTTP tarball 地址 "${s}"`);
      }
    }
    for (const hook of ['preinstall', 'install', 'postinstall']) {
      const cmd = pkg.scripts?.[hook];
      if (cmd && SUSPICIOUS_HOOK_RE.test(cmd)) {
        issues.push(`${rel}: 生命周期脚本 ${hook} 命中高危远程下载执行特征`);
      }
    }
    if (Object.keys(deps).length > 0 && !opts?.isBrownfield && !hasAnyLockfile(ws, path.dirname(abs))) {
      issues.push(`${rel}: 声明了外部 dependencies 但缺少锁文件 (package-lock.json / pnpm-lock.yaml / yarn.lock)`);
    }
  }

  for (const cargoRel of ['Cargo.toml', 'src-tauri/Cargo.toml', 'backend/Cargo.toml']) {
    const abs = path.join(ws, cargoRel);
    if (!fs.existsSync(abs)) continue;
    const raw = fs.readFileSync(abs, 'utf8');
    if (/^\s*[a-zA-Z0-9_-]+\s*=\s*["']\*["']/m.test(raw)) {
      issues.push(`${cargoRel}: 检测到通配 "*" 依赖版本`);
    }
  }

  for (const reqRel of ['requirements.txt', 'backend/requirements.txt']) {
    const abs = path.join(ws, reqRel);
    if (!fs.existsSync(abs)) continue;
    const raw = fs.readFileSync(abs, 'utf8');
    if (/--(?:extra-)?index-url\s+http:\/\//i.test(raw)) {
      issues.push(`${reqRel}: 检测到明文 HTTP PyPI 镜像源 (--index-url http://)`);
    }
  }

  return {
    dimension: 'security_dast',
    id: 'SEC_SUPPLY_CHAIN_SCA',
    title: '依赖供应链安全与锁文件完整性门禁（SCA / 禁通配版本 / 禁可疑安装脚本）',
    passed: issues.length === 0,
    durationMs: Number((performance.now() - t0).toFixed(2)),
    detail: issues.length === 0
      ? `已审计 ${pkgPaths.length} 份包清单及多语言依赖文件，零通配版本、零可疑安装钩子、锁文件基线合规`
      : issues.slice(0, 6).join('；'),
  };
}
