import fs from 'node:fs';
import path from 'node:path';
import {
  READONLY_PLATFORM_KIT_FILES,
  inspectPrototypeStaticIntegrity,
  isPlatformGeneratedDesignFile,
  runAntiSlopAudit,
} from './design-system.js';
import { loadNormalizedTaskSlicesOptional } from './orchestration/task-slices.js';
import type { TargetType } from './types.js';

export interface QualityIssue {
  severity: 'blocker' | 'warning';
  category: 'code_quality' | 'ac_coverage' | 'product_readiness';
  file: string;
  rule: string;
  detail: string;
}

export interface QualityScorecard {
  generatedAt: string; passed: boolean; overallScore: number; codeQualityScore: number;
  acCoveragePercent: number; productReadinessScore: number; specAcIds: string[];
  coveredAcIds: string[]; missingAcIds: string[]; blockers: QualityIssue[]; warnings: QualityIssue[];
}

export interface QualityGateOptions { changedFilesOnly?: string[] | null; isBrownfield?: boolean; }

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data', '.pipeline']);
const DECLARATIVE_UI_EXTS = new Set(['.tsx', '.jsx', '.vue']);
const CODE_BLOCKERS: [string, RegExp, string][] = [
  ['NO_PLACEHOLDER_TODO', /\/\/\s*(?:TODO|FIXME|XXX|HACK)\b|throw\s+new\s+Error\s*\(\s*['"`]not implemented/i, '检测到未完成占位符（TODO / FIXME / not implemented），禁止交付半成品代码'],
  ['NO_PLACEHOLDER_SCREEN', /\b(?:function|const)\s+Placeholder(?:Screen|Tab|View|Page)\b|<Placeholder(?:Screen|Tab|View|Page)\b/, '检测到未落地的占位页面组件（PlaceholderScreen / PlaceholderTab），所有主导航 Tab 与业务视图必须接入真实交互与数据流'],
  ['NO_SKIPPED_TESTS', /\b(?:test|it|describe)\.(?:skip|only)\s*\(/, '检测到跳过的测试用例（.skip / .only），禁止规避验收门禁'],
  ['NO_SWALLOWED_ERRORS', /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, '检测到空 catch {} 静默吞错，必须显式处理或向上抛出错误'],
  ['NO_TS_SUPPRESSION', /@ts-(?:ignore|nocheck|expect-error)\b|eslint-disable(?:-next-line|-line)?\b/, '检测到 @ts-ignore / @ts-nocheck / @ts-expect-error / eslint-disable 静态检查屏蔽指令，禁止掩盖类型或 lint 缺陷'],
];

function findOversizedFunctions(content: string, maxLines = 130): { name: string; lines: number }[] {
  const lines = content.split('\n'), out: { name: string; lines: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]?.match(/^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/);
    if (!m?.[1]) continue;
    let depth = 0, opened = false, end = i;
    for (let j = i; j < lines.length; j++) {
      for (const ch of (lines[j] ?? '').replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""')) {
        if (ch === '{') { depth++; opened = true; } else if (ch === '}') depth--;
      }
      if (opened && depth <= 0) { end = j; break; }
    }
    if (opened && end - i + 1 > maxLines) out.push({ name: m[1], lines: end - i + 1 });
  }
  return out;
}

function findRunawayCssTypography(content: string): string | null {
  for (const m of content.matchAll(/font-size\s*:\s*([^;}\n]+)/gi)) {
    const val = m[1]!.trim();
    for (const r of val.matchAll(/(\d+(?:\.\d+)?)\s*rem\b/gi)) if (Number(r[1]) > 4.25) return `font-size: ${val}（${r[1]}rem 超出 Web 界面上限 4.25rem/68px）`;
    for (const p of val.matchAll(/(\d+(?:\.\d+)?)\s*px\b/gi)) if (Number(p[1]) > 68) return `font-size: ${val}（${p[1]}px 超出 Web 界面上限 68px）`;
    for (const v of val.matchAll(/(\d+(?:\.\d+)?)\s*vw\b/gi)) if (Number(v[1]) >= 7) return `font-size: ${val}（${v[1]}vw 流体字号过大）`;
  }
  return null;
}

function collectFiles(workspacePath: string): string[] {
  if (!fs.existsSync(workspacePath)) return [];
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(e.name)) continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs); else if (e.isFile()) files.push(abs);
    }
  };
  walk(workspacePath);
  return files;
}

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.py', '.go', '.rs', '.swift', '.kt', '.dart', '.java']);
const TEST_FILE_RE = /^(?:tests?|test|__tests__)\/|(?:\.|_)(?:test|spec)\.[a-z]+$|Tests?\.swift$|Test\.kt$|_test\.(?:go|py|dart)$|^test_.*\.py$|^\.maestro\/.*\.ya?ml$/i;
const TEST_MARKER_RE = /\b(?:test|it)\s*\(|#\[\s*(?:tokio::)?test\s*\]|\bfunc\s+Test|\bdef\s+test_|@Test\b|assertVisible\s*:/;

export function isStaticNoBackendWorkspace(ws: string): boolean {
  const stackPath = path.join(ws, '.pipeline/stack.json');
  if (fs.existsSync(stackPath)) {
    try {
      const s = JSON.parse(fs.readFileSync(stackPath, 'utf8')) as {
        backendFramework?: string; backend?: string; databaseChoice?: string; database?: string;
      };
      const joined = [s.backendFramework, s.backend, s.databaseChoice, s.database].filter(Boolean).join(' ');
      if (/static[-_ ]?mock|\bnone\b|纯前端|无后端|无需后端|不要后端|mock\s*适配器|no[-_ ]?backend/i.test(joined)) return true;
    } catch { /* ignore */ }
  }
  const readExcerpt = (rel: string) => {
    const p = path.join(ws, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').slice(0, 4000) : '';
  };
  return /不要后端|无后端|无需后端|纯web|纯页面|纯前端|数据可以mock|mock数据|静态页|static\s*only|no\s*backend|ui\s*only/i.test(
    `${readExcerpt('.pipeline/01-prd.md')}\n${readExcerpt('.pipeline/02-spec.md')}`
  );
}

export function isExplicitDemoWorkspace(ws: string): boolean {
  const readExcerpt = (rel: string) => {
    const p = path.join(ws, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').slice(0, 4000) : '';
  };
  return /\b(?:pure\s+demo|mock\s+demo|ui\s+demo)\b|纯演示|做个\s*demo|只要\s*demo|仅演示/i.test(
    `${readExcerpt('.pipeline/01-prd.md')}\n${readExcerpt('.pipeline/02-spec.md')}`
  );
}

const FRONTEND_UI_PATH_RE = /^(?:public|web\/src|frontend\/src|src\/(?:components|pages|views))\//i;
const FRONTEND_CODE_EXTS = new Set(['.js', '.mjs', '.ts', '.tsx', '.jsx', '.vue']);
const BLOATED_DEPS = new Set(['moment', 'lodash', 'jquery', 'underscore']);
const DB_LAYER_PATH_RE = /(?:^|\/)(?:db|database|sqlite|postgres|migrations?|repositories?)(?:\/|\.[a-z]+$)/i;

export function detectFakeFrontendSubmit(
  workspacePath: string,
  allFiles: string[],
  isStaticOrDemo: boolean
): QualityIssue[] {
  if (isStaticOrDemo) return [];
  const issues: QualityIssue[] = [];
  for (const abs of allFiles) {
    const ext = path.extname(abs).toLowerCase();
    if (!FRONTEND_CODE_EXTS.has(ext)) continue;
    const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    if (!FRONTEND_UI_PATH_RE.test(rel)) continue;
    if (/^(?:tests?|scripts|\.pipeline)\/|\.(?:test|spec)\./i.test(rel)) continue;
    if (READONLY_PLATFORM_KIT_FILES.has(rel) || isPlatformGeneratedDesignFile(rel, workspacePath)) continue;
    let content = '';
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const hasSubmitHandler = /addEventListener\s*\(\s*['"]submit['"]|onSubmit\b|@submit\b/.test(content);
    const hasTimeout = /\bsetTimeout\s*\(/.test(content);
    const hasNetworkCall = /\b(?:fetch|axios|XMLHttpRequest|sendBeacon|invoke)\s*\(|\/api\/|\btrpc\b|\bgraphql\b/i.test(content);
    if (hasSubmitHandler && hasTimeout && !hasNetworkCall) {
      issues.push({
        severity: 'blocker',
        category: 'product_readiness',
        file: rel,
        rule: 'FAKE_FRONTEND_SUBMIT',
        detail: '检测到前端表单提交逻辑使用 setTimeout 模拟成功且无真实网络请求（fetch / /api/），非纯演示项目必须接入真实数据流',
      });
    }
  }
  return issues;
}

const HEAVY_MIDDLEWARE_DEPS = ['kafkajs', 'amqplib', '@elastic/elasticsearch', '@opensearch-project/opensearch', 'zookeeper'] as const;
const HEAVY_MIDDLEWARE_TRIGGER_RE = /\b(?:kafka|rabbitmq|amqp|mq|message\s*queue|elasticsearch|opensearch|full[- ]?text\s*search|high\s*concurrency|seckill|flash\s*sale|async\s*worker|transcod|event[- ]?driven|outbox)\b|消息队列|削峰|秒杀|大促|全文检索|搜索引擎|高并发|异步任务|转码|事件解耦/i;

export function detectOverEngineeredMiddleware(workspacePath: string, isBrownfield: boolean): QualityIssue[] {
  const readExcerpt = (rel: string) => {
    const p = path.join(workspacePath, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').slice(0, 6000) : '';
  };
  const prd = readExcerpt('.pipeline/01-prd.md');
  const spec = readExcerpt('.pipeline/02-spec.md');
  if (!prd && !spec) return [];
  if (HEAVY_MIDDLEWARE_TRIGGER_RE.test(`${prd}\n${spec}`)) return [];

  const issues: QualityIssue[] = [];
  for (const pkgRel of ['package.json', 'backend/package.json']) {
    const pkgAbs = path.join(workspacePath, pkgRel);
    if (!fs.existsSync(pkgAbs)) continue;
    let parsed: { dependencies?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as { dependencies?: Record<string, unknown> }; } catch { continue; }
    const deps = parsed.dependencies;
    if (!deps || typeof deps !== 'object') continue;
    for (const dep of HEAVY_MIDDLEWARE_DEPS) {
      if (Object.hasOwn(deps, dep)) {
        issues.push({
          severity: isBrownfield ? 'warning' : 'blocker',
          category: 'code_quality',
          file: pkgRel,
          rule: 'OVER_ENGINEERED_MIDDLEWARE',
          detail: `检测到过度设计依赖 "${dep}"：PRD/Spec 未包含异步削峰、消息队列或全文检索触发条件，请移除重型中间件保持极简可演进架构`,
        });
      }
    }
  }
  return issues;
}

const EXCLUSIVE_UI_LIB_PACKAGES = [
  'antd', '@arco-design/web-react', '@douyinfe/semi-ui', '@mui/material', '@chakra-ui/react',
  'element-plus', 'naive-ui', 'ant-design-vue', 'vuetify', 'vant', '@nutui/nutui',
] as const;

export function detectMixedUiLibraries(workspacePath: string, isBrownfield: boolean): QualityIssue[] {
  const issues: QualityIssue[] = [];
  for (const pkgRel of ['package.json', 'web/package.json', 'frontend/package.json']) {
    const pkgAbs = path.join(workspacePath, pkgRel);
    if (!fs.existsSync(pkgAbs)) continue;
    let parsed: { dependencies?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as { dependencies?: Record<string, unknown> }; } catch { continue; }
    const deps = parsed.dependencies;
    if (!deps || typeof deps !== 'object') continue;
    const found = EXCLUSIVE_UI_LIB_PACKAGES.filter((p) => Object.hasOwn(deps, p));
    if (found.length >= 2) {
      issues.push({
        severity: isBrownfield ? 'warning' : 'blocker',
        category: 'code_quality',
        file: pkgRel,
        rule: 'MIXED_UI_LIBRARIES',
        detail: `检测到混用多套互斥 UI 组件库 (${found.join(', ')})，单项目严禁混用两套 UI 库以防样式冲突与包体积膨胀`,
      });
    }
  }
  return issues;
}

export function detectBloatedDependencies(workspacePath: string, isBrownfield: boolean): QualityIssue[] {
  const issues: QualityIssue[] = [];
  for (const pkgRel of ['package.json', 'web/package.json', 'frontend/package.json']) {
    const pkgAbs = path.join(workspacePath, pkgRel);
    if (!fs.existsSync(pkgAbs)) continue;
    let parsed: { dependencies?: Record<string, unknown> } = {};
    try { parsed = JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as { dependencies?: Record<string, unknown> }; } catch { continue; }
    const deps = parsed.dependencies;
    if (!deps || typeof deps !== 'object') continue;
    for (const dep of Object.keys(deps)) {
      if (BLOATED_DEPS.has(dep)) {
        issues.push({
          severity: isBrownfield ? 'warning' : 'blocker',
          category: 'code_quality',
          file: pkgRel,
          rule: 'BLOATED_LEGACY_DEPENDENCY',
          detail: `检测到臃肿过时依赖 "${dep}"，请改用原生现代 API（如 Intl.DateTimeFormat / Date / 原生 Array & Object 方法）`,
        });
      }
    }
  }
  return issues;
}

function resolveRelativeImport(workspacePath: string, fromAbs: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromAbs), spec);
  const root = path.resolve(workspacePath);
  if (!base.startsWith(root + path.sep)) return null;
  const candidates = [base];
  if (/\.(?:js|mjs|cjs)$/i.test(base)) {
    const stem = base.replace(/\.(?:js|mjs|cjs)$/i, '');
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue']) {
    candidates.push(`${base}${ext}`, path.join(base, `index${ext}`));
  }
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return path.relative(workspacePath, c).replace(/\\/g, '/');
    }
  }
  return null;
}

export function detectCircularAndLayerViolations(
  workspacePath: string,
  allFiles: string[],
  isBrownfield: boolean
): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const adj = new Map<string, string[]>();
  const severity: QualityIssue['severity'] = isBrownfield ? 'warning' : 'blocker';
  const importRe = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

  for (const abs of allFiles) {
    const ext = path.extname(abs).toLowerCase();
    if (!CODE_EXTS.has(ext)) continue;
    const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    if (/^(?:tests?|scripts|\.pipeline)\/|\.(?:test|spec)\./i.test(rel)) continue;
    if (READONLY_PLATFORM_KIT_FILES.has(rel) || isPlatformGeneratedDesignFile(rel, workspacePath)) continue;
    let content = '';
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const deps: string[] = [];
    for (const m of content.matchAll(importRe)) {
      const spec = (m[1] ?? m[2] ?? '').trim();
      if (!spec.startsWith('.')) continue;
      const resolved = resolveRelativeImport(workspacePath, abs, spec);
      if (!resolved) continue;
      if (!deps.includes(resolved)) deps.push(resolved);
      if (FRONTEND_UI_PATH_RE.test(rel) && DB_LAYER_PATH_RE.test(resolved)) {
        issues.push({
          severity,
          category: 'code_quality',
          file: rel,
          rule: 'LAYER_BOUNDARY_VIOLATION',
          detail: `前端 UI 层 (${rel}) 禁止直接引用数据库/仓储层 (${resolved})，请通过 HTTP API / Service 层隔离`,
        });
      }
    }
    adj.set(rel, deps);
  }

  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const seenCycles = new Set<string>();
  const dfs = (node: string) => {
    if (seenCycles.size >= 5) return;
    state.set(node, 1);
    stack.push(node);
    for (const nxt of adj.get(node) ?? []) {
      if (!adj.has(nxt)) continue;
      const st = state.get(nxt);
      if (st === 1) {
        const idx = stack.indexOf(nxt);
        const cycle = stack.slice(idx);
        const canonical = [...cycle].sort().join('|');
        if (!seenCycles.has(canonical)) {
          seenCycles.add(canonical);
          const chain = [...cycle, nxt].join(' -> ');
          issues.push({
            severity,
            category: 'code_quality',
            file: node,
            rule: 'CIRCULAR_DEPENDENCY',
            detail: `检测到模块循环依赖（${chain}），请提取共享契约/工具模块解耦`,
          });
        }
      } else if (!st) {
        dfs(nxt);
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const node of [...adj.keys()].sort()) {
    if (!state.get(node)) dfs(node);
  }
  return issues;
}

export function checkAcTraceability(ws: string, allFiles?: string[], isBrownfield = false) {
  const effectiveFiles = allFiles ?? collectFiles(ws);
  const specPath = path.join(ws, '.pipeline/02-spec.md');
  if (!fs.existsSync(specPath)) {
    return { specAcIds: [] as string[], coveredAcIds: [] as string[], missingAcIds: [] as string[], hasMissingSpecAcs: false, issues: [] as QualityIssue[] };
  }
  const specAcIds = [...new Set(fs.readFileSync(specPath, 'utf8').match(/\bAC-\d+\b/g) ?? [])].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  if (!specAcIds.length) {
    const issues: QualityIssue[] = isBrownfield
      ? []
      : [{
          severity: 'blocker',
          category: 'ac_coverage',
          file: '.pipeline/02-spec.md',
          rule: 'MISSING_ACCEPTANCE_CRITERIA',
          detail: '规格文档缺少可追溯的编号化验收标准（AC-1..N），无法验证需求覆盖率',
        }];
    return { specAcIds, coveredAcIds: [] as string[], missingAcIds: [] as string[], hasMissingSpecAcs: !isBrownfield, issues };
  }

  const testFiles = effectiveFiles.filter((f) => TEST_FILE_RE.test(path.relative(ws, f).replace(/\\/g, '/')));
  const scenPath = path.join(ws, '.pipeline/acceptance-scenarios.json');
  const verText = [...testFiles.map((f) => fs.readFileSync(f, 'utf8')), fs.existsSync(scenPath) ? fs.readFileSync(scenPath, 'utf8') : ''].join('\n');

  const taskMapped = new Set<string>();
  for (const task of loadNormalizedTaskSlicesOptional(ws)) {
    const hasValid = task.testFiles.some((rel) => {
      const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
      const abs = path.resolve(ws, clean);
      if (!clean || !abs.startsWith(path.resolve(ws) + path.sep) || !fs.existsSync(abs)) return false;
      const src = fs.readFileSync(abs, 'utf8');
      return TEST_MARKER_RE.test(src) && !/\b(?:test|it|describe)\.(?:skip|only)\s*\(/.test(src);
    });
    if (hasValid) for (const line of task.acceptanceCriteria) for (const m of String(line).match(/\bAC-\d+\b/gi) ?? []) taskMapped.add(m.toUpperCase());
  }

  const coveredAcIds: string[] = [], missingAcIds: string[] = [], issues: QualityIssue[] = [];
  for (const id of specAcIds) {
    if (new RegExp(`\\b${id}\\b`, 'i').test(verText) || taskMapped.has(id.toUpperCase())) {
      coveredAcIds.push(id);
    } else {
      missingAcIds.push(id);
      issues.push({ severity: 'blocker', category: 'ac_coverage', file: '.pipeline/02-spec.md', rule: 'UNCOVERED_ACCEPTANCE_CRITERION', detail: `验收标准 ${id} 未在 tests/ 自动化用例或验收剧本中覆盖，存在需求遗漏风险` });
    }
  }
  return { specAcIds, coveredAcIds, missingAcIds, hasMissingSpecAcs: false, issues };
}

function checkProductReadiness(ws: string, targetType: TargetType, allFiles: string[]): QualityIssue[] {
  const issues: QualityIssue[] = [];
  const rels = allFiles.map((f) => path.relative(ws, f).replace(/\\/g, '/'));
  const relSet = new Set(rels);
  const isStatic = isStaticNoBackendWorkspace(ws);
  if (!isStatic && !rels.some((r) => r.endsWith('.sql'))) {
    issues.push({ severity: 'blocker', category: 'product_readiness', file: 'migrations/', rule: 'MISSING_DB_MIGRATION', detail: '未检测到任何 SQL 数据库迁移文件' });
  }
  if (targetType === 'web') {
    const be = allFiles.filter((f) => /^src\/.*\.(?:mjs|js|cjs|ts|tsx|go|rs|py)$/.test(path.relative(ws, f).replace(/\\/g, '/')));
    if (!isStatic && be.length && !be.map((f) => fs.readFileSync(f, 'utf8')).join('\n').includes('/api/health')) {
      issues.push({ severity: 'blocker', category: 'product_readiness', file: 'src/server.mjs', rule: 'MISSING_HEALTH_ENDPOINT', detail: 'Web 服务缺少 /api/health 健康探针接口' });
    }
    const ui = allFiles.filter((f) => /^(?:public|src|web)\/.*\.(?:html|vue|tsx|jsx|mjs|js|ts)$/.test(path.relative(ws, f).replace(/\\/g, '/')));
    if (ui.length) {
      const comb = ui.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      if (!/<main[\s>]/i.test(comb) || !/<h1[\s>]/i.test(comb)) {
        issues.push({ severity: 'warning', category: 'product_readiness', file: 'public/index.html', rule: 'SEMANTIC_HTML_CHECK', detail: '页面 HTML 建议包含语义化 <main> 与 <h1> 结构以保障基础无障碍体验' });
      }
    }
    const srv = path.join(ws, 'src/server.mjs');
    if (fs.existsSync(srv)) {
      const s = fs.readFileSync(srv, 'utf8');
      if (s.split('\n').length > 260 && !rels.some((r) => r.startsWith('public/') && /\.(?:js|mjs|css)$/.test(r)) && s.includes('<style>') && s.includes('<script')) {
        issues.push({ severity: 'warning', category: 'code_quality', file: 'src/server.mjs', rule: 'INLINE_MONOLITH_UI', detail: '服务端路由文件内联了大量 HTML/CSS/JS，建议拆分至 public/ 独立模块' });
      }
    }
  } else if (targetType === 'mobile' && (!relSet.has('app/app.json') || !relSet.has('.maestro/smoke-flow.yaml'))) {
    issues.push({ severity: 'blocker', category: 'product_readiness', file: 'app/app.json', rule: 'MISSING_MOBILE_CONTRACT', detail: '移动端项目缺少 app/app.json 或 .maestro/smoke-flow.yaml 交付契约' });
  } else if (targetType === 'api' && !relSet.has('.env.example')) {
    issues.push({ severity: 'warning', category: 'product_readiness', file: '.env.example', rule: 'MISSING_ENV_EXAMPLE', detail: '建议提供 .env.example 模板明确服务所需环境变量' });
  }
  if (!isStatic && (targetType === 'web' || targetType === 'api')) {
    const beFiles = allFiles.filter((f) => /^(?:src|backend\/src)\/.*\.(?:mjs|js|cjs|ts|tsx|go|rs|py)$/.test(path.relative(ws, f).replace(/\\/g, '/')));
    if (beFiles.length) {
      const beCombined = beFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      if (!/\b(?:SIGTERM|SIGINT|graceful|shutdown|NotifyContext|ctrl_c)\b/i.test(beCombined)) {
        issues.push({
          severity: 'warning',
          category: 'product_readiness',
          file: path.relative(ws, beFiles[0]!).replace(/\\/g, '/'),
          rule: 'MISSING_GRACEFUL_SHUTDOWN',
          detail: '后端服务未检测到 SIGTERM/SIGINT 优雅停机处理，滚动发版或重启时可能中断在途请求',
        });
      }
      for (const bf of beFiles) {
        if (!/\.(?:m?js|cjs|ts)$/.test(bf)) continue;
        const bSrc = fs.readFileSync(bf, 'utf8');
        if (!/\bcreateServer\s*\(/.test(bSrc)) continue;
        const asyncFns = [...bSrc.matchAll(/\basync\s+function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)].map((m) => m[1]!);
        const badDirectAsync = /\bcreateServer\s*\(\s*async\b/.test(bSrc) && !/\btry\s*\{/.test(bSrc);
        const badDelegatedAsync = asyncFns.some((fn) => new RegExp(`createServer\\s*\\([^)]*=>\\s*(?:\\{\\s*(?:void\\s+)?)?${fn}\\s*\\(`).test(bSrc) && !new RegExp(`${fn}\\s*\\([^)]*\\)\\s*\\.catch\\s*\\(`).test(bSrc));
        if (badDirectAsync || badDelegatedAsync) {
          issues.push({
            severity: 'warning',
            category: 'product_readiness',
            file: path.relative(ws, bf).replace(/\\/g, '/'),
            rule: 'UNCAUGHT_ASYNC_HTTP_HANDLER',
            detail: 'http.createServer 调用 async 请求处理器未包裹 .catch() 或顶层 try/catch 兜底关闭 res，运行时异常会导致连接永久挂起',
          });
        }
      }
    }
  }
  return issues;
}

export function findResidualDebugTraces(workspacePath: string, changedFilesOnly?: readonly string[] | null): Array<{ file: string; line: number }> {
  const hits: Array<{ file: string; line: number }> = [];
  const filter = changedFilesOnly != null ? new Set(changedFilesOnly.map((f) => f.replace(/\\/g, '/'))) : null;
  for (const abs of collectFiles(workspacePath)) {
    const ext = path.extname(abs).toLowerCase();
    if (!CODE_EXTS.has(ext)) continue;
    const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    if (filter && !filter.has(rel)) continue;
    if (/^(?:tests?|scripts|\.pipeline)\/|\.(?:test|spec)\./i.test(rel)) continue;
    if (READONLY_PLATFORM_KIT_FILES.has(rel) || isPlatformGeneratedDesignFile(rel, workspacePath)) continue;
    let src = '';
    try { src = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (!src.includes('[DEBUG_TRACE]')) continue;
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes('[DEBUG_TRACE]')) {
        hits.push({ file: rel, line: i + 1 });
        if (hits.length >= 20) return hits;
      }
    }
  }
  return hits;
}

export function evaluateWorkspaceQuality(workspacePath: string, targetType: TargetType, options?: QualityGateOptions): QualityScorecard {
  const allFiles = collectFiles(workspacePath), blockers: QualityIssue[] = [], warnings: QualityIssue[] = [];
  const isBrownfield = Boolean(options?.isBrownfield);
  const changedSet = options?.changedFilesOnly != null ? new Set(options.changedFilesOnly) : null;

  const definedVars = new Set<string>();
  if (targetType === 'web') {
    const scanVars = (src: string) => {
      for (const m of src.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) if (m[1]) definedVars.add(m[1]);
      for (const m of src.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) if (m[1]) definedVars.add(m[1]);
    };
    const tk = path.join(workspacePath, '.pipeline/design-tokens.css');
    if (fs.existsSync(tk)) scanVars(fs.readFileSync(tk, 'utf8'));
    for (const f of allFiles) if (['.css', '.scss', '.html', '.vue', '.js', '.mjs', '.ts', '.tsx'].includes(path.extname(f).toLowerCase())) scanVars(fs.readFileSync(f, 'utf8'));
  }

  for (const abs of allFiles) {
    const ext = path.extname(abs).toLowerCase(), rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    const legacy = changedSet !== null && !changedSet.has(rel);

    if (targetType === 'web' && !legacy && ['.css', '.scss', '.html', '.vue'].includes(ext)) {
      const style = fs.readFileSync(abs, 'utf8'), badTypo = findRunawayCssTypography(style);
      if (badTypo) {
        (isBrownfield ? warnings : blockers).push({
          severity: isBrownfield ? 'warning' : 'blocker', category: 'code_quality', file: rel,
          rule: isBrownfield ? 'LEGACY_RUNAWAY_DISPLAY_TYPOGRAPHY' : 'RUNAWAY_DISPLAY_TYPOGRAPHY',
          detail: isBrownfield ? `[存量仓库提示] ${badTypo}` : `检测到失控超大字号 ${badTypo}`,
        });
      }
      if (!isBrownfield) {
        const missing = [...new Set([...style.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g)].filter((m) => m[2] === ')' && !definedVars.has(m[1]!)).map((m) => m[1]!))];
        if (missing.length) blockers.push({ severity: 'blocker', category: 'code_quality', file: rel, rule: 'UNDEFINED_CSS_VARIABLE', detail: `使用了全仓未定义且无回退值的 CSS 变量 (${missing.slice(0, 5).join(', ')})` });
        if (ext === '.html') {
          for (const v of inspectPrototypeStaticIntegrity(style, ':root {}').violations) {
            if (v.startsWith('HTML 标签与属性缺少空格粘连')) blockers.push({ severity: 'blocker', category: 'code_quality', file: rel, rule: 'MALFORMED_HTML_TAG', detail: v });
            else if (v.startsWith('内联 <script> 存在 JavaScript 语法错误')) blockers.push({ severity: 'blocker', category: 'code_quality', file: rel, rule: 'INLINE_SCRIPT_SYNTAX_ERROR', detail: v });
          }
        }
      }
    }

    if (!CODE_EXTS.has(ext)) continue;
    const isTestOrScript = /^(?:tests?|scripts)\/|\.(?:test|spec)\./.test(rel);
    const content = fs.readFileSync(abs, 'utf8'), lines = content.split('\n').length;

    const isPlatformManaged = isPlatformGeneratedDesignFile(rel, workspacePath);
    if (!isTestOrScript && !legacy && !READONLY_PLATFORM_KIT_FILES.has(rel) && !isPlatformManaged) {
      const fnThreshold = DECLARATIVE_UI_EXTS.has(ext) ? 260 : 130;
      if (lines > 550) blockers.push({ severity: 'blocker', category: 'code_quality', file: rel, rule: 'GOD_FILE_MONOLITH', detail: `严禁交付超过 550 行的庞大单文件（当前 ${lines} 行），必须按职责拆分模块` });
      else if (lines > 350) warnings.push({ severity: 'warning', category: 'code_quality', file: rel, rule: 'LARGE_MODULE', detail: `单文件共 ${lines} 行（>350 行），建议拆分为职责更单一的子模块` });
      for (const fn of findOversizedFunctions(content, fnThreshold)) warnings.push({ severity: 'warning', category: 'code_quality', file: rel, rule: 'OVERSIZED_FUNCTION', detail: `函数 ${fn.name}() 长达 ${fn.lines} 行（>${fnThreshold} 行）` });
      if (lines > 140 && !/\/\*\*[\s\S]*?\*\//.test(content) && content.split('\n').filter((l) => /^\s*\/\/\s*\S+/.test(l)).length < 2) {
        warnings.push({ severity: 'warning', category: 'code_quality', file: rel, rule: 'MISSING_INTENT_COMMENTS', detail: `核心模块（${lines} 行）缺少模块职责头或 JSDoc 契约注释` });
      }
    }

    if (!READONLY_PLATFORM_KIT_FILES.has(rel) && !isPlatformManaged) {
      for (const [rule, regex, detail] of CODE_BLOCKERS) {
        if (regex.test(content)) {
          (legacy ? warnings : blockers).push({ severity: legacy ? 'warning' : 'blocker', category: 'code_quality', file: rel, rule: legacy ? `LEGACY_${rule}` : rule, detail: legacy ? `[存量历史债 · 未修改不阻断] ${detail}` : detail });
        }
      }
      if (!legacy && !isTestOrScript && /\.(?:ts|tsx|vue)$/i.test(ext)) {
        const anyCount = (content.match(/(?::\s*any\b|\bas\s+any\b)/g) ?? []).length;
        if (anyCount >= 3) {
          blockers.push({ severity: 'blocker', category: 'code_quality', file: rel, rule: 'EXCESSIVE_EXPLICIT_ANY', detail: `检测到 ${anyCount} 处显式 any / as any（单文件阈值 3 处），请收敛为明确接口类型` });
        } else if (anyCount > 0) {
          warnings.push({ severity: 'warning', category: 'code_quality', file: rel, rule: 'AVOID_EXPLICIT_ANY', detail: '存在显式 any 类型标注，建议收紧为明确接口类型' });
        }
      }
      if (!legacy && !isTestOrScript && FRONTEND_UI_PATH_RE.test(rel) && /\bconsole\.log\s*\(/.test(content)) {
        warnings.push({ severity: 'warning', category: 'code_quality', file: rel, rule: 'RESIDUAL_FRONTEND_CONSOLE_LOG', detail: '前端生产代码中残留 console.log 调试输出，建议清理或改用受控日志' });
      }
    }
  }

  const isStaticOrDemo = isStaticNoBackendWorkspace(workspacePath) || isExplicitDemoWorkspace(workspacePath);
  for (const iss of [
    ...detectFakeFrontendSubmit(workspacePath, allFiles, isStaticOrDemo),
    ...detectBloatedDependencies(workspacePath, isBrownfield),
    ...detectMixedUiLibraries(workspacePath, isBrownfield),
    ...detectOverEngineeredMiddleware(workspacePath, isBrownfield),
    ...detectCircularAndLayerViolations(workspacePath, allFiles, isBrownfield),
  ]) {
    const legacy = changedSet !== null && !changedSet.has(iss.file);
    if (iss.severity === 'blocker' && !isBrownfield && !legacy) blockers.push(iss);
    else warnings.push({ ...iss, severity: 'warning', detail: legacy || isBrownfield ? `[存量仓库提示] ${iss.detail}` : iss.detail });
  }

  const debugTraces = findResidualDebugTraces(workspacePath, options?.changedFilesOnly ?? null);
  for (const dt of debugTraces) {
    blockers.push({
      severity: 'blocker',
      category: 'code_quality',
      file: dt.file,
      rule: 'RESIDUAL_DEBUG_TRACE',
      detail: `第 ${dt.line} 行残留临时白盒排查日志 [DEBUG_TRACE]，提交绿灯快照前必须清理干净`,
    });
  }

  const ac = checkAcTraceability(workspacePath, allFiles, isBrownfield);
  for (const iss of [...ac.issues, ...checkProductReadiness(workspacePath, targetType, allFiles)]) {
    if (iss.severity === 'blocker' && !isBrownfield) blockers.push(iss);
    else warnings.push({ ...iss, severity: 'warning', detail: isBrownfield ? `[存量仓库提示] ${iss.detail}` : iss.detail });
  }
  if (targetType !== 'api') {
    for (const f of runAntiSlopAudit(workspacePath, { onlyFiles: options?.changedFilesOnly ?? undefined })) {
      warnings.push({ severity: 'warning', category: 'product_readiness', file: f.file, rule: f.rule, detail: f.detail });
    }
  }

  const codeBlockers = blockers.filter((i) => i.category === 'code_quality').length;
  const activeCodeWarns = warnings.filter((i) => i.category === 'code_quality' && !i.rule.startsWith('LEGACY_'));
  const warnedCodeFiles = new Set(activeCodeWarns.map((i) => i.file)).size;
  const legacyWarns = warnings.filter((i) => i.rule.startsWith('LEGACY_')).length;
  const codeWarnPenalty = codeBlockers === 0 ? Math.min(18, warnedCodeFiles * 4) : activeCodeWarns.length * 5;
  const codeQualityScore = Math.max(0, 100 - codeBlockers * 25 - codeWarnPenalty - Math.min(10, legacyWarns * 2));
  const acCoveragePercent = ac.hasMissingSpecAcs
    ? 0
    : !ac.specAcIds.length
      ? 100
      : Math.max(isBrownfield ? 80 : 0, Math.round((ac.coveredAcIds.length / ac.specAcIds.length) * 100));
  const prodBlockers = blockers.filter((i) => i.category === 'product_readiness').length;
  const prodWarns = warnings.filter((i) => i.category === 'product_readiness').length;
  const prodWarnPenalty = prodBlockers === 0 ? Math.min(18, prodWarns * 6) : (isBrownfield ? Math.min(10, prodWarns * 5) : prodWarns * 10);
  const productReadinessScore = Math.max(0, 100 - prodBlockers * 30 - prodWarnPenalty);
  const overallScore = Math.round(codeQualityScore * 0.4 + acCoveragePercent * 0.35 + productReadinessScore * 0.25);

  return { generatedAt: new Date().toISOString(), passed: blockers.length === 0 && overallScore >= 80, overallScore, codeQualityScore, acCoveragePercent, productReadinessScore, specAcIds: ac.specAcIds, coveredAcIds: ac.coveredAcIds, missingAcIds: ac.missingAcIds, blockers, warnings };
}

/** Formats actionable failure details even when blockers === 0 and warnings dropped overallScore below 80. */
export function formatQualityGateFailure(scorecard: QualityScorecard): string {
  const actionable = scorecard.blockers.length > 0 ? scorecard.blockers : scorecard.warnings;
  const detailText = actionable.slice(0, 10).map((b) => `[${b.rule}] ${b.file}: ${b.detail}`).join('; ')
    || `综合评分 ${scorecard.overallScore}/100 低于 80 分阈值（代码 ${scorecard.codeQualityScore} · AC覆盖 ${scorecard.acCoveragePercent}% · 产品就绪 ${scorecard.productReadinessScore}）`;
  return `质量门禁未通过（评分 ${scorecard.overallScore}/100，阻塞项 ${scorecard.blockers.length}）：${detailText}`;
}
