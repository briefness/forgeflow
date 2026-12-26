import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { resolveFrameworkPlan, type StackPreferences } from '../profiles/framework-catalog.js';
import type { StageId, TargetType } from '../types.js';

const KNOWN_MAESTRO_COMMANDS = new Set([
  'launchApp',
  'tapOn',
  'longPressOn',
  'longPress',
  'doubleTapOn',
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
  'killApp',
  'setAirplaneMode',
  'toggleAirplaneMode',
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
  'travel',
  'addMedia',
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

export interface WorkspaceAuthBoundary {
  hasUserScopedOwnershipModel: boolean;
  specOrBackendHasAuthRoutes: boolean;
  declaresGuestNoLoginDemo: boolean;
  isGuestDemoSinglePrincipal: boolean;
}

export function resolveWorkspaceAuthBoundary(ws: string): WorkspaceAuthBoundary {
  const readOpt = (rel: string, max = 48_000) => {
    const p = path.join(ws, rel);
    if (!fs.existsSync(p)) return '';
    try { return fs.readFileSync(p, 'utf8').slice(0, max); } catch { return ''; }
  };
  const prdText = readOpt('.pipeline/01-prd.md', 32_000);
  const specText = readOpt('.pipeline/02-spec.md', 48_000);
  const schemaText = [
    readOpt('.pipeline/schema.sql', 32_000),
    readOpt('backend/migrations/001_init.sql', 16_000),
    readOpt('migrations/001_init.sql', 16_000),
    readOpt('migrations/001.sql', 16_000),
  ].join('\n');

  let backendCode = '';
  for (const dirRel of ['backend/src', 'src']) {
    const dirAbs = path.join(ws, dirRel);
    if (!fs.existsSync(dirAbs)) continue;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries.slice(0, 20)) {
      if (ent.isFile() && /\.(?:m?js|cjs|ts)$/i.test(ent.name)) {
        try { backendCode += `\n${fs.readFileSync(path.join(dirAbs, ent.name), 'utf8').slice(0, 20_000)}`; } catch { /* ignore */ }
      }
    }
  }

  const hasAuthContractFile = fs.existsSync(path.join(ws, '.pipeline/auth-contract.json'));
  const hasUserScopedOwnershipModel =
    /\b(?:user_id|owner_id|tenant_id|org_id)\b/i.test(schemaText) ||
    /\bCREATE\s+TABLE\b[^;]*\b(?:users?|fin_users|fin_orders|fin_accounts|wallets?|portfolios?)\b/i.test(schemaText);
  const authRouteRe = /\/api\/(?:v\d+\/)?(?:auth\/[a-z0-9_-]+|login|register|signin|signup|session|demo-session|token)\b/i;
  const backendAuthMiddlewareRe =
    /\b(?:req|request)\.headers(?:\[['"]authorization['"]\]|\.authorization)\b|\b(?:requireAuth|verifyJwt|authenticateRequest|verifyBearerToken)\b/i;
  const specOrBackendHasAuthRoutes =
    hasAuthContractFile ||
    authRouteRe.test(specText) ||
    authRouteRe.test(backendCode) ||
    backendAuthMiddlewareRe.test(backendCode);
  const combinedDoc = `${prdText}\n${specText}`;
  const declaresGuestNoLoginDemo =
    /(?:不设登录(?:拦截)?墙|不设置强制登录墙|免登录首屏[^\n。]{0,40}无需注册|无需注册即可[^\n。]{0,28}(?:下单|交易|操作|使用)|默认使用本地演示主体\s*`?guest[-_]?demo`?)/i.test(combinedDoc);
  const isGuestDemoSinglePrincipal = declaresGuestNoLoginDemo && !specOrBackendHasAuthRoutes;

  return {
    hasUserScopedOwnershipModel,
    specOrBackendHasAuthRoutes,
    declaresGuestNoLoginDemo,
    isGuestDemoSinglePrincipal,
  };
}

export function inspectPreLockTestContracts(ws: string, lockedFiles: string[]): string[] {
  const errors: string[] = [];
  const hasMobileApp =
    fs.existsSync(path.join(ws, 'app/app.json')) ||
    fs.existsSync(path.join(ws, 'app/App.tsx')) ||
    fs.existsSync(path.join(ws, 'project.config.json')) ||
    lockedFiles.some((f) => f.startsWith('.maestro/') || f === 'tests/mobile-contract-e2e.mjs');
  const candidateSet = new Set<string>(lockedFiles);
  if (hasMobileApp) {
    for (const mf of listMaestroFlowFiles(ws)) candidateSet.add(mf);
  }

  const readOpt = (rel: string, max = 32_000) => {
    const p = path.join(ws, rel);
    if (!fs.existsSync(p)) return '';
    try { return fs.readFileSync(p, 'utf8').slice(0, max); } catch { return ''; }
  };
  const specText = readOpt('.pipeline/02-spec.md', 48_000);
  const protoHtml = readOpt('.pipeline/design-prototype.html', 64_000);
  const isBespokeNonRecordsSpec =
    Boolean(specText) &&
    /\/api\/v\d+\/(?!records\b)[a-z]/i.test(specText) &&
    !/\/api\/records\b/i.test(specText) &&
    !/\brecord-input\b/i.test(protoHtml);
  const authBoundary = resolveWorkspaceAuthBoundary(ws);
  const { hasUserScopedOwnershipModel, isGuestDemoSinglePrincipal } = authBoundary;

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
      if (
        isBespokeNonRecordsSpec &&
        /\brecord-input\b/.test(raw) &&
        /(?:Maestro Smoke Check|Offline Resilience Entry)/.test(raw)
      ) {
        errors.push(
          `[STALE_SCAFFOLD_TEST_LOCK] ${rel}: 规格文档 (.pipeline/02-spec.md) 已定义专属业务领域接口，但 Maestro 流程仍停留在默认脚手架的 id="record-input" 记录演示步骤；加锁后将迫使移动端保留假 RecordCard 页面，请改写为真实业务屏幕与 Tab 导航 (如 id: "tab-...") 断言`
        );
      }
      continue;
    }

    if (rel === '.pipeline/acceptance-scenarios.json') {
      if (isBespokeNonRecordsSpec && /\btestid=record-input\b|\/api\/records\b/.test(raw)) {
        errors.push(
          `[STALE_SCAFFOLD_TEST_LOCK] ${rel}: 规格文档已定义专属业务接口，但验收剧本仍断言默认脚手架的 testid=record-input 或 /api/records；请改为校验真实业务接口与移动端屏幕元素`
        );
      }
      if (Boolean(protoHtml) && !/\bid=["']item-title["']/i.test(protoHtml) && /#item-title\b|#item-form\b/.test(raw)) {
        errors.push(
          `[STALE_SCAFFOLD_TEST_LOCK] ${rel}: 已锁定的 S2 设计原型 (.pipeline/design-prototype.html) 不包含默认脚手架的 #item-title / #item-form，但验收剧本仍残留通用 items 脚手架选择器；请按设计稿真实 DOM 锚点与 02-spec.md 业务路由重写 acceptance-scenarios.json`
        );
      }
      try {
        const parsed = JSON.parse(raw) as { scenarios?: Array<{ id?: string; steps?: Array<Record<string, unknown>> }> };
        let reportedAuthIssue = false;
        for (const scen of parsed.scenarios ?? []) {
          if (reportedAuthIssue) break;
          for (const [idx, st] of (scen.steps ?? []).entries()) {
            if (st?.action !== 'api_assert') continue;
            const req = (st.request && typeof st.request === 'object' ? st.request : {}) as Record<string, unknown>;
            const exp = (st.expect && typeof st.expect === 'object' ? st.expect : {}) as Record<string, unknown>;
            const p = String(st.path ?? req.path ?? '').trim();

            if (
              isGuestDemoSinglePrincipal &&
              /^\/api\/(?:v\d+\/)?(?:auth\/[a-z0-9_-]+|login|register|demo-session)\b/i.test(p)
            ) {
              errors.push(
                `[PHANTOM_AUTH_ENDPOINT_DEADLOCK] ${rel} [${scen.id ?? 'scenario'} #${idx + 1}]: 当前产品规格 (.pipeline/01-prd.md & 02-spec.md) 明确为免登录本地演示主体模式且未定义认证端点 "${p}"，剧本调用不存在的认证路由会导致 404/token 提取失败；请直接按 02-spec.md 实际定义的 REST 端点编写断言`
              );
              reportedAuthIssue = true;
              break;
            }

            if (!hasUserScopedOwnershipModel || isGuestDemoSinglePrincipal) continue;
            if (!/^\/api\/(?:v\d+\/)?(?:me|profile|account|admin|private|wallet|orders|portfolio|transactions|ledger)(?:\/|$|\?)/i.test(p)) continue;
            const statuses = [
              ...(Array.isArray(st.expectStatus) ? st.expectStatus : typeof st.expectStatus === 'number' ? [st.expectStatus] : []),
              ...(Array.isArray(st.expectStatusIn) ? st.expectStatusIn : []),
              ...(Array.isArray(exp.status) ? exp.status : typeof exp.status === 'number' ? [exp.status] : []),
              ...(Array.isArray(exp.statusIn) ? exp.statusIn : []),
            ].map(Number);
            const expects2xx = statuses.length === 0 ? true : statuses.some((code) => code >= 200 && code < 300);
            const expectsAuthProtected404 =
              authBoundary.specOrBackendHasAuthRoutes &&
              statuses.length > 0 &&
              statuses.every((code) => code === 404);
            const allows401 = statuses.includes(401) || statuses.includes(403);
            if ((!expects2xx && !expectsAuthProtected404) || allows401) continue;
            const hdrs = (st.headers && typeof st.headers === 'object' ? st.headers : req.headers && typeof req.headers === 'object' ? req.headers : {}) as Record<string, unknown>;
            const hasAuthHdr = Object.keys(hdrs).some((k) => /^(?:authorization|cookie|x-api-key|x-auth-token|x-session-token|x-demo-token)$/i.test(k));
            if (!hasAuthHdr) {
              errors.push(
                `[ANON_PROTECTED_ROUTE_TEST_DEADLOCK] ${rel} [${scen.id ?? 'scenario'} #${idx + 1}]: 受保护私有端点 "${p}" 在无 Authorization 鉴权头下断言了 HTTP ${statuses.length ? statuses.join('/') : '2xx'}（非 401/403），但鉴权中间件会在资源查询前拦截无凭据请求并返回 401/403（且 S5 零信任探针 AUTH_LIVE_IDOR_AND_ANON_PROBE 强制匿名越权返回 401/403）；请先调用登录/注册或演示会话签发接口提取 Bearer Token 并在 headers.Authorization 中携带后再访问私有端点`
              );
              reportedAuthIssue = true;
              break;
            }
          }
        }
      } catch { /* JSON syntax handled separately */ }
      continue;
    }

    if (/\.(?:m?js|cjs|tsx?)$/i.test(rel) && /^tests\//i.test(rel)) {
      const noComments = raw
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/^\s*\/\/.*$/gm, '');
      const hasDynamicFileGuard = /\b(?:existsSync|readdirSync)\s*\(/.test(noComments);
      if (!hasDynamicFileGuard) {
        const missingInternalTargets = new Set<string>();
        for (const m of noComments.matchAll(/\breadFile(?:Sync)?\s*\([^\n;]*?['"`](?:\.\.\/|\.\/)?((?:backend\/src|src)\/[A-Za-z0-9_./-]+\.(?:m?js|cjs|ts|tsx))['"`]/g)) {
          const targetRel = m[1]!;
          const rootSrcDir = targetRel.startsWith('backend/src/') ? 'backend/src' : 'src';
          if (fs.existsSync(path.join(ws, rootSrcDir)) && !fs.existsSync(path.join(ws, targetRel))) {
            missingInternalTargets.add(targetRel);
          }
        }
        if (missingInternalTargets.size > 0) {
          const sample = [...missingInternalTargets].slice(0, 3).join(', ');
          errors.push(
            `[BRITTLE_UNWRITTEN_MODULE_PATH] ${rel}: 锁定测试硬编码读取了当前尚不存在的内部源码子模块路径 (${sample})；S4 模块化实现可能采用不同子文件名，请改为递归扫描目录 (readdirSync)、带 existsSync 兜底，或直接通过 HTTP/数据库契约测试运行时行为（对源码做禁止词如 SELECT * 正则校验前请先剥离注释，避免误伤文档注释）`
          );
        }
      }
    }

    if (hasMobileApp && /\.(?:m?js|cjs|tsx?)$/i.test(rel) && /^tests\//i.test(rel)) {
      if (
        rel === 'tests/mobile-contract-e2e.mjs' &&
        isBespokeNonRecordsSpec &&
        /\/api\/records\b/.test(raw) &&
        /Mobile Sync Entry/.test(raw)
      ) {
        errors.push(
          `[STALE_SCAFFOLD_TEST_LOCK] ${rel}: 规格文档 (.pipeline/02-spec.md) 已定义专属业务 API（非默认 /api/records 演示路由），但 tests/mobile-contract-e2e.mjs 仍残留 S0 默认 /api/records (Mobile Sync Entry) 断言，加锁后必然与真实后端冲突；请同步更新 tests/mobile-contract-e2e.mjs 校验真实业务接口`
        );
      }
      const noComments = raw
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/^\s*\/\/.*$/gm, '');
      const hasRecursiveDirWalk = /\breaddirSync\s*\(/.test(noComments);
      const readsAppEntryOnly =
        !hasRecursiveDirWalk &&
        /['"`](?:\.\.\/|\.\/)?app\/App\.tsx['"`]/.test(noComments);
      if (readsAppEntryOnly) {
        const uiWidgetMatches = noComments.match(/(?:assert\.match|\.toMatch)\s*\([^,\n]*,\s*\/[^/\n]*(?:testID=|FlatList|retry-btn|error-banner|disabled=\{submitting\}|minHeight:)/g) ?? [];
        const hasLoopIncludesOnApp = /for\s*\(\s*const\s+\w+\s+of\s+\[[^\]]{40,}\]\s*\)[\s\S]{0,160}?\.includes\s*\(/.test(noComments);
        if (uiWidgetMatches.length >= 3 || hasLoopIncludesOnApp) {
          errors.push(
            `[MONOLITH_FORCING_UI_TEST] ${rel}: 验收测试仅读取单文件 app/App.tsx 并对其源码执行组件级 testID / 色板断言；当 S4/S5 按 <=550 行规范将屏幕与组件拆分至 app/src/** 子模块后该测试会误报失败，请改为递归拼接读取 app/ 目录下全部 .ts/.tsx 源码或测试运行时行为`
          );
        }
      }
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
