import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { StageId, TargetType } from '../types.js';
import type { AgentRole, AgentRunner, AgentTaskContext, AgentTaskResult, RunnerInfo } from './types.js';
import { buildAdversarialReviewPrompt } from '../code-reviewer.js';
import { diagnoseCausalFaultContext, extractFocusedFailureLog } from '../anti-loop.js';
import { formatReferenceReplicaPromptBlock, resolveDynamicAestheticBlueprint, type ExtractedUrlStyleDna } from '../aesthetic-intelligence.js';
import { loadBrownfieldBaseline } from '../brownfield.js';
import { compileBespokeDesignBrief } from '../design-brief.js';
import { extractApprovedPrototypeContract } from '../design/prototype-sandbox.js';
import { deriveMotionBudgetGuide, loadDesignSpec } from '../design-system.js';
import { buildProjectAgentsCharter } from '../profiles/engineering-charter.js';
import { resolveFrameworkPlan } from '../profiles/framework-catalog.js';
import { assessRequirementForks } from '../profiles/requirement-forks.js';
import { buildRepoMap } from '../repo-map.js';
import { buildSafeSubprocessEnv, redactSecrets } from '../security.js';
import { describeObjective } from './api-runner.js';

export interface CliRunnerReadiness { available: boolean; detail: string; extraEnv?: Record<string, string>; }
export interface CliRunnerOptions {
  id: string; name: string; binary: string; available: boolean; detail?: string;
  checkReadiness?: () => CliRunnerReadiness;
  buildArgs: (prompt: string) => string[];
  timeoutMs?: number;
}

const CONTEXT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data']);
const CONTEXT_SKIPPED_PIPELINE_FILES = new Set([
  '.pipeline/design-spec.json', '.pipeline/design-tokens.figma.json', '.pipeline/design.figma.svg',
  '.pipeline/design-prototype-lock.json',
  '.pipeline/test-lock.json', '.pipeline/quality-scorecard.json', '.pipeline/quality-report.json',
  '.pipeline/code-review.json', '.pipeline/verification-report.json', '.pipeline/brownfield-baseline.json',
  '.pipeline/s4-progress.json', '.pipeline/stack.json',
]);
const DOC_STAGE_PRIORITY = [
  '.pipeline/lessons-learned.md', '.pipeline/human-feedback.md', '.pipeline/changelog-requests.md',
  '.pipeline/01-prd.md', '.pipeline/02-spec.md', 'DESIGN.md', '.pipeline/design-tokens.css',
  '.pipeline/design-prototype.html', '.pipeline/schema.sql', '.pipeline/03-tasks.json',
  '.pipeline/acceptance-scenarios.json', 'package.json',
];
const CODE_STAGE_PRIORITY = [
  'package.json', '.pipeline/03-tasks.json', '.pipeline/acceptance-scenarios.json',
  '.pipeline/lessons-learned.md', '.pipeline/human-feedback.md', '.pipeline/changelog-requests.md',
  '.pipeline/schema.sql', 'DESIGN.md', '.pipeline/design-tokens.css', '.pipeline/design-prototype.html',
  '.pipeline/02-spec.md', '.pipeline/01-prd.md',
];

export function detectCliFailureFromOutput(runnerName: string, exitCode: number | null, rawOutput: string): string | null {
  const trimmed = rawOutput.trim();
  const tail = trimmed.slice(-600);
  if (/operation blocked by hook:/i.test(trimmed)) {
    return `[${runnerName}] 被本机用户级 Hook 拦截而未执行生成任务（请检查 ~/.claude/settings.json 中的 hooks 配置，或改用控制台直连 API / 本地 Ollama）：${tail.slice(0, 260)}`;
  }
  if (/^not logged in\b/im.test(trimmed) || /please run \/login/i.test(trimmed) || /\bauthentication[_\s-]?error\b|\binvalid[_\s-]?api[_\s-]?key\b/i.test(trimmed)) {
    return `[${runnerName}] 尚未登录或凭据无效：请在终端执行对应 CLI 登录命令，或点击「配置 AI 模型」填入 API Key / 切换执行引擎`;
  }
  if (/credit balance is too low|insufficient_quota/i.test(trimmed)) {
    return `[${runnerName}] 模型账户余额或配额不足：${tail.slice(0, 240)}`;
  }
  if (exitCode !== 0) return `[${runnerName}] 进程异常退出 (code ${String(exitCode)})：${tail || '无终端输出'}`;
  return null;
}

export class CliAgentRunner implements AgentRunner {
  private readonly opts: CliRunnerOptions;
  private readonly timeoutMs: number;
  constructor(opts: CliRunnerOptions) {
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? 240_000;
  }

  get info(): RunnerInfo {
    const r = this.opts.checkReadiness?.();
    const available = r ? r.available : this.opts.available;
    return {
      id: this.opts.id,
      name: this.opts.name,
      kind: 'cli',
      available,
      description: `调用本机 ${this.opts.name} 在工作区中直接读写文件并执行工程任务`,
      detail: r ? r.detail : (this.opts.detail ?? (available ? `${this.opts.binary} 已就绪` : `未检测到 ${this.opts.binary}`)),
    };
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    const readiness = this.opts.checkReadiness?.();
    if (readiness && !readiness.available) throw new Error(`[${this.opts.name}] ${readiness.detail}`);
    if (!readiness && !this.opts.available) throw new Error(`[${this.opts.name}] 不可用：${this.opts.detail ?? 'CLI 未安装'}`);

    const prompt = buildStagePrompt(ctx);
    const args = this.opts.buildArgs(prompt);
    ctx.onLog?.(`▶ 任务目标：${describeObjective(ctx)}\n  ↳ 模型引擎：${this.opts.name} (${this.opts.binary})\n`, 'stdout');

    const env = buildSafeSubprocessEnv(readiness?.extraEnv);
    const combined = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.opts.binary, args, { cwd: ctx.workspacePath, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3_000).unref(); }, this.timeoutMs);
      const onAbort = () => child.kill('SIGTERM');
      ctx.signal?.addEventListener('abort', onAbort, { once: true });

      const onData = (stream: 'stdout' | 'stderr') => (buf: Buffer) => {
        const text = redactSecrets(buf.toString('utf8'));
        out = (out + text).slice(-64_000);
        for (const line of text.split(/\r?\n/)) if (line.trim()) ctx.onLog?.(`${line.slice(0, 400)}\n`, stream);
      };
      child.stdout.on('data', onData('stdout'));
      child.stderr.on('data', onData('stderr'));
      child.on('error', (err) => { clearTimeout(timer); reject(new Error(`[${this.opts.name}] 启动失败: ${err.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
        if (ctx.signal?.aborted) return reject(new Error('RUN_CANCELLED'));
        if (timedOut) return reject(new Error(`[${this.opts.name}] 执行超时 (${Math.round(this.timeoutMs / 1000)}s)`));
        const errMsg = detectCliFailureFromOutput(this.opts.name, code, out);
        if (errMsg) return reject(new Error(errMsg));
        resolve(out.trim());
      });
    });

    const inputTokens = Math.ceil(prompt.length / 4);
    const outputTokens = Math.ceil(combined.length / 4);
    return {
      summary: `[${this.opts.id}] 完成 ${ctx.stageId} (${ctx.role})`,
      rootCause: ctx.role === 'repair-engineer' ? extractRootCause(combined) : undefined,
      filesWritten: [],
      rawOutput: combined.slice(0, 8000),
      usage: { inputTokens, outputTokens, estimatedCostUsd: Number(((inputTokens * 3 + outputTokens * 15) / 1_000_000).toFixed(4)) },
    };
  }

  async completeText(prompt: string, signal?: AbortSignal, options?: { timeoutMs?: number; cwd?: string }): Promise<string> {
    const readiness = this.opts.checkReadiness?.();
    if (readiness && !readiness.available) throw new Error(`[${this.opts.name}] ${readiness.detail}`);
    if (!readiness && !this.opts.available) throw new Error(`[${this.opts.name}] 不可用：${this.opts.detail ?? 'CLI 未安装'}`);

    const args = this.opts.buildArgs(prompt);
    const env = buildSafeSubprocessEnv(readiness?.extraEnv);
    const timeoutMs = options?.timeoutMs ?? 60_000;
    const cwd = options?.cwd ?? process.cwd();
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(this.opts.binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3_000).unref(); }, timeoutMs);
      const onAbort = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', onAbort, { once: true });
      const collect = (buf: Buffer) => { out = (out + redactSecrets(buf.toString('utf8'))).slice(-64_000); };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.on('error', (err) => { clearTimeout(timer); reject(new Error(`[${this.opts.name}] 启动失败: ${err.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) return reject(new Error('RUN_CANCELLED'));
        if (timedOut) return reject(new Error(`[${this.opts.name}] 构思请求超时 (${Math.round(timeoutMs / 1000)}s)`));
        const errMsg = detectCliFailureFromOutput(this.opts.name, code, out);
        if (errMsg) return reject(new Error(errMsg));
        resolve(out.trim());
      });
    });
  }
}

function compactPrototypeNonStructuralLiterals(html: string): string {
  return html.replace(
    /const\s+ICON_PATHS\s*=\s*\{[\s\S]*?\};/g,
    'const ICON_PATHS = { /* SVG path literals omitted for context brevity */ };'
  );
}

function clipDesignPrototypePreservingBody(html: string, maxChars: number): string {
  if (html.length <= maxChars) return html;
  let compacted = compactPrototypeNonStructuralLiterals(html);
  if (compacted.length > maxChars) {
    compacted = compacted.replace(
      /(<path\b[^>]*\bd=")([^"]{80,})(")/gi,
      (_m, pre: string, d: string, post: string) => `${pre}${d.slice(0, 32)}...${post}`
    );
  }
  if (compacted.length <= maxChars) return compacted;

  const bodyIdx = compacted.search(/<body\b/i);
  if (bodyIdx === -1) return `${compacted.slice(0, maxChars)}\n/* ...truncated... */`;
  const head = compacted.slice(0, bodyIdx);
  const bodyFull = compacted.slice(bodyIdx);

  const scriptIdx = bodyFull.search(/<script\b(?![^>]*\bsrc=)/i);
  if (scriptIdx !== -1) {
    const bodyMarkup = bodyFull.slice(0, scriptIdx);
    const bodyScript = bodyFull.slice(scriptIdx);
    const scriptBudget = Math.min(bodyScript.length, Math.max(16_000, Math.floor(maxChars * 0.36)));
    const headBudget = Math.min(head.length, Math.max(4_000, Math.floor(maxChars * 0.24)));
    const markupBudget = Math.max(4_000, maxChars - scriptBudget - headBudget - 160);
    const cHead = head.length > headBudget ? `${head.slice(0, headBudget)}\n/* ...<head> truncated... */\n</head>\n` : head;
    const cMarkup = bodyMarkup.length > markupBudget ? `${bodyMarkup.slice(0, markupBudget)}\n<!-- ...<body> markup truncated... -->\n` : bodyMarkup;
    const cScript = bodyScript.length > scriptBudget ? `${bodyScript.slice(0, scriptBudget)}\n/* ...<script> tail truncated... */\n</script>` : bodyScript;
    return cHead + cMarkup + cScript;
  }

  const bodyBudget = Math.min(bodyFull.length, Math.max(Math.floor(maxChars * 0.72), maxChars - 12_000));
  const headBudget = Math.max(2000, maxChars - bodyBudget - 80);
  const cHead = head.length > headBudget ? `${head.slice(0, headBudget)}\n/* ...<head> truncated... */\n</head>\n` : head;
  const cBody = bodyFull.length > bodyBudget ? `${bodyFull.slice(0, bodyBudget)}\n<!-- ...<body> tail truncated... -->` : bodyFull;
  return cHead + cBody;
}

export function buildWorkspaceContextSnapshot(
  workspacePath: string,
  maxChars = 160_000,
  opts?: { stageId?: StageId; role?: AgentRole; targetFiles?: string[]; excludeFiles?: ReadonlySet<string> }
): string {
  const isCode = opts?.stageId === 'S4_BUILD_HEAL' || opts?.stageId === 'S5_STAGE_VERIFY' || opts?.role === 'fullstack-coder' || opts?.role === 'repair-engineer' || opts?.role === 'code-reviewer';
  const allFiles: string[] = [];
  const walk = (dir: string, rel = '') => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (CONTEXT_IGNORED_DIRS.has(ent.name)) continue;
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(path.join(dir, ent.name), r);
      else if (ent.isFile()) {
        if ((ent.name.startsWith('.env') && ent.name !== '.env.example') || /\.(pem|key|p12|pfx)$/i.test(ent.name)) continue;
        if (CONTEXT_SKIPPED_PIPELINE_FILES.has(r) || opts?.excludeFiles?.has(r) || r.startsWith('.pipeline/design-shots/') || r.startsWith('.pipeline/design-variants/') || r.startsWith('.pipeline/snapshots/')) continue;
        if (/\.(png|jpe?g|webp|gif|ico|woff2?|ttf|sqlite|db|lock|map)$/i.test(r)) continue;
        allFiles.push(r);
      }
    }
  };
  walk(workspacePath);

  const priority = new Map<string, number>();
  (opts?.targetFiles ?? []).forEach((f, i) => priority.set(f.replace(/\\/g, '/'), -1000 + i));
  if (isCode) {
    allFiles.forEach((f) => {
      if (priority.has(f)) return;
      if (/^(src|backend\/src|frontend\/src|app)\//.test(f)) priority.set(f, -500);
      else if (/^public\/(index\.html|app\.js|prototype-runtime\.js|prototype-module\.js|state\.js|ui\/|js\/)/.test(f)) priority.set(f, -400);
      else if (/^tests\//.test(f)) priority.set(f, -300);
    });
  }
  const baseList = isCode ? CODE_STAGE_PRIORITY : DOC_STAGE_PRIORITY;
  baseList.forEach((f, i) => { if (!priority.has(f)) priority.set(f, isCode ? i : -200 + i); });

  const sorted = [...allFiles].sort((a, b) => (priority.get(a) ?? 500) - (priority.get(b) ?? 500) || a.localeCompare(b));
  const parts: string[] = [];
  let used = 0;

  for (const rel of sorted) {
    if (used >= maxChars - 256) break;
    let raw: string;
    try { raw = redactSecrets(fs.readFileSync(path.join(workspacePath, rel), 'utf8')); } catch { continue; }
    const limit = rel === '.pipeline/design-prototype.html' ? 54_000 : isCode && /^(src|public|backend|frontend|app)\//.test(rel) ? 24_000 : 14_000;
    const clipped = rel === '.pipeline/design-prototype.html'
      ? clipDesignPrototypePreservingBody(raw, limit)
      : (raw.length > limit ? `${raw.slice(0, limit)}\n/* ... truncated (${raw.length - limit} chars) ... */` : raw);
    const block = `--- FILE: ${rel} ---\n${clipped}\n`;
    if (used + block.length > maxChars && parts.length > 0) {
      const rem = maxChars - used - 120;
      if (rem > 400) { parts.push(`--- FILE: ${rel} ---\n${clipped.slice(0, rem)}\n/* ... budget truncated ... */\n`); used = maxChars; }
      break;
    }
    parts.push(block);
    used += block.length;
  }
  return parts.join('\n');
}

function readOptional(ws: string, rel: string, maxChars = 4000): string {
  const full = path.join(ws, rel);
  if (!fs.existsSync(full)) return '';
  try { return fs.readFileSync(full, 'utf8').slice(0, maxChars); } catch { return ''; }
}

function loadUrlStyleDna(ws: string): ExtractedUrlStyleDna | null {
  const raw = readOptional(ws, '.pipeline/reference-url-dna.json', 24_000) || readOptional(ws, '.pipeline/design-reference-dna.json', 24_000);
  if (!raw) return null;
  try { return JSON.parse(raw) as ExtractedUrlStyleDna; } catch { return null; }
}

function buildRoleDirective(ctx: AgentTaskContext, stackPlan: ReturnType<typeof resolveFrameworkPlan>): string {
  const protoAbs = path.join(ctx.workspacePath, '.pipeline/design-prototype.html');
  const hasApprovedProto = fs.existsSync(protoAbs);
  const isUiTarget = ctx.profile.targetType === 'web' || ctx.profile.targetType === 'mobile';
  const protoContract = hasApprovedProto && isUiTarget
    ? extractApprovedPrototypeContract(readOptional(ctx.workspacePath, '.pipeline/design-prototype.html', 120_000), { terminalFormFactor: stackPlan.terminalFormFactor })
    : '';
  const isStaticMock = stackPlan.backend.id === 'static-mock';

  if (ctx.role === 'creative-director') {
    const spec = loadDesignSpec(ctx.workspacePath);
    const urlDna = loadUrlStyleDna(ctx.workspacePath);
    const brief = compileBespokeDesignBrief({
      projectName: ctx.projectName,
      requirement: ctx.requirement,
      designNotes: spec?.designNotes ?? ctx.humanFeedback,
      workspacePath: ctx.workspacePath,
      designCreativity: ctx.designCreativity,
      ideationCandidate: ctx.ideationCandidate ?? null,
      tastePromptBlock: ctx.tastePromptBlock ?? null,
      inspirationAnchorBlock: ctx.inspirationAnchorBlock ?? null,
      generatedAssetPaths: ctx.generatedAssetPaths,
      terminalFormFactor: stackPlan.terminalFormFactor,
      usesBuiltinUiKit: stackPlan.usesBuiltinUiKit,
      uiLibraryName: stackPlan.uiLibrary.name,
      cssLibraryName: stackPlan.cssLibrary.name,
      cssLibraryShortName: stackPlan.cssLibrary.shortName,
    });
    const replica = urlDna ? formatReferenceReplicaPromptBlock(urlDna) : '';
    const motionGuide = deriveMotionBudgetGuide(ctx.requirement);
    return [
      'ROLE: Lead Creative Art Director & Motion Choreographer (S2 Visual Prototype Pass).',
      'GOAL: Produce an agency-grade, standalone interactive HTML prototype in `.pipeline/design-prototype.html` and design tokens in `.pipeline/design-tokens.css` & `DESIGN.md`.',
      brief.promptBlock,
      replica,
      `Motion & Performance Guide [${motionGuide.tier}]: ${motionGuide.directive}`,
      ctx.visualCritique ? `VISUAL CRITIQUE TO ADDRESS:\n${ctx.visualCritique}` : '',
    ].filter(Boolean).join('\n\n');
  }

  if (ctx.role === 'code-reviewer') {
    return buildAdversarialReviewPrompt(ctx.workspacePath);
  }

  const ux = deriveUxExpansionForRequirement(ctx.requirement, ctx.profile.targetType);
  switch (ctx.stageId) {
    case 'S1_PRD_STACK':
      return [
        `ROLE: Product Analyst (${ctx.role}).`,
        `Dynamic Stack: ${stackPlan.frontend.shortName} + ${stackPlan.cssLibrary.shortName} + ${stackPlan.uiLibrary.shortName} + ${stackPlan.backend.shortName} + ${stackPlan.database.shortName}`,
        stackPlan.promptBlock,
        'Produce `.pipeline/01-prd.md` (MUST include numbered `AC-1..N` acceptance criteria instead of plain 1/2/3 lists, plus `## 体验自动补全 (UX Experience Completions)`, `## 首期克制边界 (Restrained Non-Goals)`, and `## 默认假设表 (Auto-Assumptions)`), `.pipeline/stack.json`, and `DESIGN.md` draft.',
        `Suggested UX Completions:\n- ${ux.uxCompletions.join('\n- ')}`,
        `Restrained Non-Goals:\n- ${ux.restrainedNonGoals.join('\n- ')}`,
      ].join('\n');
    case 'S2_ARCH_DB':
      return [
        `ROLE: Solution Architect (${ctx.role}).`,
        stackPlan.promptBlock,
        'Produce `.pipeline/02-spec.md` (include business invariants, 4-state UI flows for empty/loading/error/offline, and Given/When/Then `AC-1..N`), `.pipeline/schema.sql`, `DESIGN.md`, and `.pipeline/design-tokens.css`.',
        protoContract,
        'IMMUTABLE PLATFORM KITS (BLACK-BOX BOUNDARY): `public/ui-kit.js`, `public/ui-kit.css`, `public/motion-kit.js`, `public/motion-kit.css`, `public/webgl-stage.js`, and `public/globe-3d.js` are pre-built READ-ONLY platform runtimes that S4 CANNOT modify. Treat them as black-box capabilities — NEVER prescribe internal source-code edits or white-box regex requirements inside those read-only kit files in `.pipeline/02-spec.md`.',
        isStaticMock ? 'Static/Mock Showcase Priority: keep data layer purely client-side (`public/adapters/mock-*-repository.js`), zero DB/backend boilerplate.' : 'Enforce parameterized SQL, WAL mode, strict CSP, and clean domain/repository layering.',
      ].filter(Boolean).join('\n');
    case 'S3_TASKS_TESTS':
      return [
        `ROLE: QA & Delivery Engineer (${ctx.role}).`,
        'Write `.pipeline/03-tasks.json` using the EXACT JSON schema `{ "tasks": [{ "id": "SLICE-1", "title": "...", "scope": "database|backend|frontend|mobile|integration", "description": "...", "acceptanceCriteria": ["AC-1: ..."], "testFiles": ["tests/acceptance.test.mjs"] }] }` — group into 1 to 3 cohesive vertical slices max rather than over-fragmenting into 5+ micro-slices.',
        'Create executable `tests/acceptance.test.mjs` covering all AC items (explicitly include each `AC-*` ID in test titles/comments, e.g. `test("AC-2: ...", ...)`) and update `.pipeline/acceptance-scenarios.json` with browser & `api_assert` scenarios (supported `api_assert` fields: `id`, `method`, `path`, `query`, `headers`, `body`/`rawBody`/`rawBodyGenerator: { jsonPaddingBytes }`, `repeat`, `uniqueIdempotencyKeyPerAttempt`, `expectStatus`/`expectStatusIn`/`expectContainsStatus`, `expectJsonContains`, `expectHeaders`, `expectTextContains`, `saveJsonPath: { from, as }`, or referencing an earlier step id via `{{priorStepId.data.id}}`; for mobile/responsive hamburger-menu browser scenarios declare `"viewport": { "width": 390, "height": 844, "isMobile": true }` or `set_viewport`; NEVER invent unsupported keys like `replay`, `everyOrderHasStatus`, or undefined `{{...}}` variables, and NEVER omit status matchers inside `expect`; browser `selector` supports `#id`, `testid=...`, `text=...`). Do NOT write brittle self-referential meta-tests inside `tests/acceptance.test.mjs` that assert raw quote styles (such as `includes(\'"AC-1:\')`) or inspect `.pipeline/03-tasks.json` / `tests/acceptance.test.mjs` source text (ForgeFlow\'s Quality Gate already verifies AC traceability & `03-tasks.json` automatically). Focus tests strictly on application database, domain, API, security, and UI behavior.',
        hasApprovedProto && isUiTarget
          ? ctx.profile.targetType === 'mobile'
            ? 'CRITICAL MOBILE/MINI-PROGRAM SINGLE-SOURCE UI ALIGNMENT: Anchor acceptance assertions to the real mobile client (`app/App.tsx` / `app/src/**` reusing `app/src/design/tokens.ts` + `PrototypeIcons.tsx`, or `pages/**/*.wxml` + `styles/design-tokens.wxss`). DO NOT demand duplicate Web DOM classes inside `public/index.html`.'
            : 'CRITICAL DOM ALIGNMENT: `public/index.html` and `public/styles.css` were seeded 1:1 from the approved `.pipeline/design-prototype.html`. Anchor EVERY browser selector (`#id`, `[data-testid]`, links, buttons, sections) in `.pipeline/acceptance-scenarios.json` to existing elements in `public/index.html`.'
          : '',
        protoContract,
        isStaticMock
          ? 'Static/Mock Frontend Scope: keep `tests/acceptance.test.mjs` focused on frontend domain/mock logic and HTTP static/health serving instead of demanding heavy SQLite/Outbox backend pipelines.'
          : '',
        'IMMUTABLE BUILT-IN KIT FILES & TEST HYGIENE: `public/motion-kit.js`, `public/motion-kit.css`, `public/ui-kit.js`, `public/ui-kit.css`, `public/webgl-stage.js`, `public/globe-3d.js` are read-only platform kits (DOM-only/canvas-managed); NEVER call `read()` / `readFileSync()` / `readFile()` on those kit files, NEVER write source-text regex assertions against kit internals, and NEVER assert internal DPR/devicePixelRatio constants or modify kit internals — only test project/business files, HTML script tags, or HTTP serving. For path-traversal security checks in `.pipeline/acceptance-scenarios.json`, test encoded `/%2e%2e/src/server.mjs` and accept 400 or 404. For TypeScript syntax checks in `scripts/typecheck.mjs`, use `stripTypeScriptTypes` from `node:module` (mode: `strip`) instead of naive word-boundary regexes like `/\\bnamespace\\b/` that falsely match ordinary variable/parameter names such as `namespace: string`. For prototype-pollution HTTP tests, ALWAYS send raw JSON strings (e.g. `rawBody: \'{"__proto__":{"admin":true}}\'`) — NEVER write `{ __proto__: ... }` or `{ "__proto__": ... }` inside a JS object literal because ECMAScript treats it as a prototype setter and `JSON.stringify` drops the key.',
      ].filter(Boolean).join('\n');
    case 'S4_BUILD_HEAL': {
      if (ctx.role === 'repair-engineer') {
        const locked = ctx.repairContext?.lockedTestFiles ?? [];
        const sliceScope = ctx.slice ? `ACTIVE SLICE CONTEXT: ${ctx.slice.id} (${ctx.slice.scope}) — ${ctx.slice.title}` : '';
        return [
          'ROLE: Principal Self-Heal Repair Engineer (repair-engineer).',
          sliceScope,
          locked.length ? `LOCKED TEST FILES (DO NOT EDIT): ${locked.join(', ')}` : 'NEVER edit locked acceptance tests or `.pipeline/acceptance-scenarios.json`.',
          protoContract,
          `STRICT SURGICAL REPAIR SCOPE: Fix ONLY the failing check reported in REPAIR ATTEMPT (${ctx.repairContext?.gateLayer ?? 'active gate'}) with minimal file edits. NEVER pre-implement future slices from .pipeline/03-tasks.json or scaffold unrelated feature directories during a repair turn.`,
          'MANDATORY 4-Step Root-Cause Protocol: (1) Trace upstream origin rather than masking downstream symptoms; (2) Align SQL/domain/route/UI contracts at the source; (3) NEVER add `@ts-ignore`, empty `catch {}`, `setTimeout` sleep hacks, or `// TODO`, and NEVER bypass failing tests by monkey-patching `JSON.stringify`/globals or adding `--import`/`--require` preload hooks to `package.json`; (4) Keep minimal blast radius, preserve 1:1 `.pipeline/design-prototype.html` parity & read-only built-in kit files, verify fixes using the EXACT failing gate command below verbatim, and include `ROOT_CAUSE: <one-line upstream cause & fix>`.',
        ].filter(Boolean).join('\n');
      }
      const acList = Array.isArray(ctx.slice?.acceptanceCriteria) ? ctx.slice.acceptanceCriteria : [];
      const parts = [
        `ROLE: Fullstack Engineer (${ctx.role}).`,
        ctx.slice ? `ACTIVE SLICE: ${ctx.slice.id} (${ctx.slice.scope}) — ${ctx.slice.title}\nDescription: ${ctx.slice.description}\nAC: ${acList.join('; ')}\nSLICE DISCIPLINE: Focus strictly on deliverables required for ${ctx.slice.id} (${ctx.slice.scope}) and leave modules belonging exclusively to later slices in \`.pipeline/03-tasks.json\` for their dedicated slice turns.` : 'Implement full runnable application passing all tests and quality gates.',
        isStaticMock ? 'Static/Mock Showcase Priority: implement deterministic mock adapters in `public/adapters/mock-*-repository.js` and keep server lightweight/static.' : '',
      ];
      if (hasApprovedProto && isUiTarget) {
        parts.push(
          ctx.profile.targetType === 'mobile'
            ? `Approved Mobile Visual Shell Freeze: \`.pipeline/design-prototype.html\` is approved and deterministically compiled into \`app/src/design/\` (or \`styles/design-tokens.wxss\` for mini-program). Build the real UI 1:1 inside that single client runtime using \`DESIGN_TOKENS\`, \`<PrototypeIcon>\`, and \`<PrototypeSparkline>\`; DO NOT create a duplicate Web frontend in \`public/\`.\n${protoContract}`
            : `Approved Visual Shell Freeze: \`.pipeline/design-prototype.html\` is already approved and promoted into \`public/\`. Preserve its exact visual shell, tokens, layout, and 3D stage mode; only wire interactive logic & data bindings.\n${protoContract}`
        );
      } else if (ctx.profile.targetType === 'web') {
        const dyn = resolveDynamicAestheticBlueprint(ctx.requirement);
        parts.push(dyn.promptBlock);
      }
      return parts.filter(Boolean).join('\n\n');
    }
    case 'S5_STAGE_VERIFY':
      return `ROLE: Verification & Self-Heal Engineer (${ctx.role}). Fix all failing checks, runtime/visual/security defects without relaxing or modifying locked tests, and write \`.pipeline/04-verify.md\` summarizing staging verification and release readiness.`;
    default:
      return `ROLE: Release & Operations Engineer (${ctx.role}). Ensure build, healthcheck, rollback manifest, and release docs are verified, and write \`.pipeline/05-production.md\`.`;
  }
}

export function buildStagePrompt(ctx: AgentTaskContext, opts?: { includeWorkspaceSnapshot?: boolean | 'compact' }): string {
  const stackPlan = resolveFrameworkPlan({ requirement: ctx.requirement, targetType: ctx.profile.targetType, preferences: ctx.stackPreferences });
  const charter = buildProjectAgentsCharter(
    { projectName: ctx.projectName, slug: ctx.slug, requirement: ctx.requirement, stackPreferences: ctx.stackPreferences },
    ctx.profile.targetType
  );
  const roleDirective = buildRoleDirective(ctx, stackPlan);

  if (ctx.role === 'creative-director') {
    const existingProto = readOptional(ctx.workspacePath, '.pipeline/design-prototype.html', 140_000);
    if (ctx.visualCritique && existingProto && existingProto.length >= 600) {
      const existingTokens = readOptional(ctx.workspacePath, '.pipeline/design-tokens.css', 12_000);
      return [
        `PROJECT: ${ctx.projectName} (${ctx.slug}) | Iter #${ctx.iterationNo} | Target: ${ctx.profile.targetType}`,
        'ROLE: Lead Creative Art Director — SURGICAL VISUAL POLISH PASS (Patch Existing Prototype Only).',
        'CRITICAL EFFICIENCY RULE: Do NOT rewrite the entire `.pipeline/design-prototype.html` or re-emit unchanged `DESIGN.md` / `design-tokens.css`! Output ONLY minimal, exact standalone Aider SEARCH/REPLACE patch blocks (`FILE: .pipeline/design-prototype.html` + `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`) fixing the exact critique issues below.',
        `VISUAL CRITIQUE TO ADDRESS (FIX EVERY ITEM):\n${ctx.visualCritique}`,
        existingTokens ? `--- CURRENT ON-DISK FILE: .pipeline/design-tokens.css ---\n${existingTokens}\n--- END FILE ---` : '',
        `--- CURRENT ON-DISK FILE: .pipeline/design-prototype.html ---\n${existingProto}\n--- END FILE ---`,
      ].filter(Boolean).join('\n\n');
    }
    const prd = readOptional(ctx.workspacePath, '.pipeline/01-prd.md', 2400);
    const rawFeedback = ctx.humanFeedback?.trim() || readOptional(ctx.workspacePath, '.pipeline/human-feedback.md', 1000);
    const feedback = rawFeedback ? rawFeedback.slice(-1000) : '';
    return [
      `PROJECT: ${ctx.projectName} (${ctx.slug}) | Iter #${ctx.iterationNo} | Target: ${ctx.profile.targetType}`,
      `REQUIREMENT: ${ctx.requirement}`,
      roleDirective,
      prd ? `PRD EXCERPT:\n${prd}` : '',
      feedback ? `CURRENT HUMAN FEEDBACK (follow latest only, ignore superseded drafts):\n${feedback}` : '',
    ].filter(Boolean).join('\n\n').slice(0, 16_000);
  }

  const brownfield = loadBrownfieldBaseline(ctx.workspacePath);
  const repoMap = ctx.stageId === 'S3_TASKS_TESTS' || ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S5_STAGE_VERIFY'
    ? buildRepoMap(ctx.workspacePath, 6000)
    : '';
  const failureBlock = ctx.repairContext
    ? [
        `REPAIR ATTEMPT #${ctx.repairContext.attemptNo} (${ctx.repairContext.gateLayer} | ${ctx.repairContext.errorFingerprint}):`,
        ctx.repairContext.gateCommand ? `EXACT FAILING GATE COMMAND (MUST RE-RUN VERBATIM TO VERIFY — DO NOT substitute npm run test or alter test runners): ${ctx.repairContext.gateCommand}` : '',
        ctx.repairContext.strategyInstruction ?? '',
        ctx.repairContext.maxFilesBudget ? `SURGICAL BLAST-RADIUS BUDGET: Touch ONLY files directly needed for these failures (budget <= ${ctx.repairContext.maxFilesBudget} files / <= ${ctx.repairContext.maxLinesBudget ?? 800} changed lines).` : '',
        extractFocusedFailureLog(ctx.repairContext.errorOutput, 4000),
        diagnoseCausalFaultContext(ctx.workspacePath, ctx.repairContext.gateLayer, ctx.repairContext.errorOutput),
        ctx.repairContext.previousAttemptsDigest ? `PREVIOUS ATTEMPTS:\n${ctx.repairContext.previousAttemptsDigest}` : '',
      ].filter(Boolean).join('\n')
    : '';
  const compactTargetFiles = ctx.stageId === 'S3_TASKS_TESTS'
    ? ['package.json', '.pipeline/02-spec.md', 'DESIGN.md', 'public/index.html', '.pipeline/acceptance-scenarios.json', '.pipeline/03-tasks.json']
    : ['package.json', '.pipeline/03-tasks.json', '.pipeline/02-spec.md', '.pipeline/acceptance-scenarios.json', 'public/index.html'];
  const snapshot = opts?.includeWorkspaceSnapshot === 'compact'
    ? buildWorkspaceContextSnapshot(ctx.workspacePath, 42_000, { stageId: ctx.stageId, role: ctx.role, targetFiles: compactTargetFiles })
    : opts?.includeWorkspaceSnapshot
      ? buildWorkspaceContextSnapshot(ctx.workspacePath, 160_000, { stageId: ctx.stageId, role: ctx.role })
      : '';

  return [
    `PROJECT: ${ctx.projectName} (${ctx.slug}) | Stage: ${ctx.stageId} | Iter #${ctx.iterationNo}`,
    `REQUIREMENT:\n${ctx.requirement}`,
    ctx.changeRequest ? `CHANGE REQUEST:\n${ctx.changeRequest}` : '',
    stackPlan.promptBlock,
    roleDirective,
    charter,
    brownfield ? `BROWNFIELD BASELINE: Existing repo (${brownfield.detectedStack}); preserve unrelated modules.` : '',
    ctx.humanFeedback ? `HUMAN FEEDBACK:\n${ctx.humanFeedback}` : '',
    ctx.visualCritique ? `VISUAL CRITIQUE:\n${ctx.visualCritique}` : '',
    failureBlock,
    repoMap ? `REPO MAP:\n${repoMap}` : '',
    snapshot ? `WORKSPACE FILES:\n${snapshot}` : '',
  ].filter(Boolean).join('\n\n');
}

function extractRootCause(output: string): string {
  const m = output.match(/ROOT_CAUSE:\s*(.+)/i);
  if (m?.[1]) return m[1].trim();
  const first = output.split('\n').find((l) => l.trim().length > 0);
  return first ? first.slice(0, 240) : '已通过 CLI Agent 分析报错并应用源码补丁';
}

export function deriveUxExpansionForRequirement(requirement: string, targetType: TargetType) {
  const clean = requirement.trim();
  const isBriefRequirement = clean.length < 120 && !/\n.*\n/.test(clean);
  const lower = clean.toLowerCase();
  const uxCompletions = targetType === 'api'
    ? [
        '补齐统一结构化错误响应与人类可读校验提示（空值/超长/非法参数明确返回 400，不暴露内部堆栈）',
        '列表查询默认按时间稳定排序，并保证写入后持久化重读一致性与迁移脚本幂等可重入',
        '内置 GET /api/health 健康探针与并发读写安全（SQLite WAL / busy_timeout）',
      ]
    : /点单|商城|电商|咖啡|餐饮|预约|门店|shop|menu|order|booking/.test(lower)
      ? [
          '首屏预置贴合领域的真实商品/服务示例数据，打开即可浏览体验，拒绝冷启动白屏',
          '补齐「分类筛选/检索 → 选择与状态汇总 → 提交反馈 → 记录状态查看」完整主流程闭环',
          '补齐加载态防重复提交、空状态友好引导、删除/取消二次确认及桌面/移动端触控自适应',
        ]
      : /看板|任务|工单|周报|项目|待办|协作|todo|kanban|task|issue/.test(lower)
        ? [
            '首屏提供开箱可见的示例条目与清晰状态分区（待处理 / 进行中 / 已完成），零配置即可上手',
            '补齐快速录入、按状态/关键词即时筛选、状态一键流转与详情抽屉查看闭环',
            '补齐表单即时防呆校验、按钮防连点、键盘快捷操作（Enter 提交 / Esc 关闭）与误删保护',
          ]
        : /博客|文档|内容|知识库|笔记|阅读|wiki|blog|note|article/.test(lower)
          ? [
              '采用舒适阅读排版层级（65ch 行宽与清晰目录检索），首屏预置真实感示例文章避免空洞占位符',
              '补齐「目录筛选/搜索 → 沉浸阅读详情 → 快速新建/编辑保存 → 刷新持久化」完整动线',
              '补齐空搜索结果友好提示、草稿输入校验、响应式阅读布局与无障碍焦点导航',
            ]
          : [
              '首屏提供贴合业务语境的真实感示例数据与清晰主操作入口，避免冷启动空白页',
              '自动补齐「浏览/检索 → 核心新建或状态流转 → 即时视觉反馈 → 刷新持久化」完整用户体验闭环',
              '补齐页面四态（正常/空态/加载/错误）、防重复提交、人类可读表单校验提示与桌面/移动双端自适应',
            ];

  const restrainedNonGoals: string[] = [];
  if (!/登录|注册|账号|鉴权|权限|角色|多租户|sso|oauth|login|signup|auth|rbac/.test(lower)) {
    restrainedNonGoals.push('默认免登录打开即用（不擅自增加注册/登录拦截墙阻挡首屏核心体验）');
  }
  if (!/微信支付|支付宝|真实支付|收银|网关|stripe|paypal|payment gateway/.test(lower)) {
    restrainedNonGoals.push('不擅自接入第三方真实资金支付网关（仅保留轻量业务状态闭环）');
  }
  if (!/邮件通知|短信|飞书推送|企微通知|smtp|sendgrid|twilio|sms/.test(lower)) {
    restrainedNonGoals.push('不擅自引入外部邮件/短信推送配置门槛（聚焦站内即时交互反馈）');
  }
  if (restrainedNonGoals.length === 0) {
    restrainedNonGoals.push('聚焦当前描述的核心主流程，不额外堆砌未提及的后台报表与多级审批流');
  }
  return { isBriefRequirement, uxCompletions, restrainedNonGoals };
}

export function parsePrdUxExpansionSections(prdMarkdown: string | null | undefined, fallbackRequirement: string, targetType: TargetType) {
  const fallback = deriveUxExpansionForRequirement(fallbackRequirement, targetType);
  const defaultAssumptions = assessRequirementForks({ requirement: fallbackRequirement, targetType }).defaultAssumptionsZh;
  if (!prdMarkdown?.trim()) return { ...fallback, autoAssumptions: defaultAssumptions };
  const extract = (re: RegExp) => {
    const out: string[] = [];
    let on = false;
    for (const raw of prdMarkdown.split('\n')) {
      const line = raw.trim();
      if (/^#{1,3}\s+/.test(line)) { if (on) break; if (re.test(line)) on = true; continue; }
      if (on) {
        const m = line.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
        if (m?.[1]) { const c = m[1].replace(/\*\*/g, '').trim(); if (c) out.push(c.slice(0, 180)); }
      }
    }
    return out.slice(0, 6);
  };
  const completions = extract(/体验自动补全|UX\s*Experience\s*Completions|体验补全/i);
  const nonGoals = extract(/首期克制边界|Restrained\s*Non-Goals|默认不做|克制边界/i);
  const autoAssumptions = extract(/默认假设|Auto-Assumptions|默认拍板/i);
  return {
    isBriefRequirement: fallback.isBriefRequirement,
    uxCompletions: completions.length > 0 ? completions : fallback.uxCompletions,
    restrainedNonGoals: nonGoals.length > 0 ? nonGoals : fallback.restrainedNonGoals,
    autoAssumptions: autoAssumptions.length > 0 ? autoAssumptions : defaultAssumptions,
  };
}
