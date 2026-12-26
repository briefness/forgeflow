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
import { resolveWorkspaceAuthBoundary } from '../orchestration/test-contract-validators.js';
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
  '.pipeline/s4-progress.json', '.pipeline/s5-eval-cache.json', '.pipeline/stack.json',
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
  opts?: { stageId?: StageId; role?: AgentRole; targetFiles?: string[]; excludeFiles?: ReadonlySet<string>; perFileMaxChars?: number }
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
    const defaultFileLimit = rel === '.pipeline/design-prototype.html' ? 54_000 : isCode && /^(src|public|backend|frontend|app)\//.test(rel) ? 24_000 : 14_000;
    const limit = opts?.perFileMaxChars ? Math.min(defaultFileLimit, opts.perFileMaxChars) : defaultFileLimit;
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
    ? extractApprovedPrototypeContract(
        readOptional(ctx.workspacePath, '.pipeline/design-prototype.html', 120_000),
        {
          terminalFormFactor: stackPlan.terminalFormFactor,
          rawTokensCss: readOptional(ctx.workspacePath, '.pipeline/design-tokens.css', 24_000),
        },
      )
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
      'LOSSLESS SIZE & SAFETY DISCIPLINE (ZERO VISUAL LOSS): Target ~28-40 KB (single-pass, zero continuation) while keeping 100% of visual richness, layout polish, typography, SVG icons, and key flows. Write all static screens, tabs, cards, hero visuals, and bottom sheets DECLARATIVELY in static HTML inside `<body>` (fast first paint, zero XSS, compact tokens) — DO NOT leave `<body>` empty and rebuild static UI via verbose `document.createElement` boilerplate! Keep `<script>` lean (<= 10 KB): wire tab switching, sheet/modal open-close, filter/state updates, and small dynamic row updates via `textContent` / `classList` / a tiny `h(tag, cls, text)` helper; NEVER use `.innerHTML`. Keep normal multi-line formatting (do not minify into single long lines).',
      brief.promptBlock,
      replica,
      `Motion & Performance Guide [${motionGuide.tier}]: ${motionGuide.directive}`,
      ctx.visualCritique ? `VISUAL CRITIQUE TO ADDRESS:\n${ctx.visualCritique}` : '',
    ].filter(Boolean).join('\n\n');
  }

  if (ctx.role === 'code-reviewer') {
    return buildAdversarialReviewPrompt(ctx.workspacePath);
  }

  if (ctx.role === 'repair-engineer') {
    const locked = ctx.repairContext?.lockedTestFiles ?? [];
    const sliceScope = ctx.slice ? `ACTIVE SLICE CONTEXT: ${ctx.slice.id} (${ctx.slice.scope}) — ${ctx.slice.title}` : '';
    return [
      'ROLE: Principal Self-Heal Repair Engineer (repair-engineer).',
      sliceScope,
      locked.length ? `LOCKED TEST FILES (DO NOT EDIT): ${locked.join(', ')}` : 'NEVER edit locked acceptance tests or `.pipeline/acceptance-scenarios.json`.',
      protoContract,
      `STRICT SURGICAL REPAIR SCOPE: Fix ONLY the failing check reported in REPAIR ATTEMPT (${ctx.repairContext?.gateLayer ?? 'active gate'}) with minimal file edits. NEVER pre-implement future slices from .pipeline/03-tasks.json or scaffold unrelated feature directories during a repair turn.`,
      'LOCKED-TEST CONTRADICTION PROTOCOL: If a locked test/scenario/Maestro file directly contradicts a zero-trust security gate (e.g. locked test calls `/orders` or `/wallet` anonymously expecting 2xx while `AUTH_LIVE_IDOR_AND_ANON_PROBE` mandates 401) or has a broken test assertion (e.g. `expectJsonContains: { requestId: true }` vs string `requestId`), NEVER add test-mode/NODE_ENV/loopback auth-bypass backdoors — stop immediately with 0 file edits and reply `SUMMARY: LOCKED_TEST_CONFLICT — <concise conflict>` and `ROOT_CAUSE: <locked file & conflicting rule>` so Independent QA Arbitration repairs the locked test!',
      'MANDATORY 4-Step Root-Cause Protocol: (1) Trace upstream origin rather than masking downstream symptoms; (2) Align SQL/domain/route/UI contracts at the source; (3) NEVER add `@ts-ignore`, empty `catch {}`, `setTimeout` sleep hacks, `PlaceholderScreen`, or `// TODO`, and NEVER bypass failing tests by monkey-patching `JSON.stringify`/globals or adding `--import`/`--require` preload hooks to `package.json`; (4) Keep minimal blast radius, preserve 1:1 `.pipeline/design-prototype.html` parity & read-only built-in kit files, verify fixes using the EXACT failing gate command below verbatim, and include `ROOT_CAUSE: <one-line upstream cause & fix>`.',
    ].filter(Boolean).join('\n');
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
    case 'S2_ARCH_DB': {
      const hasArtDirectedDesign =
        hasApprovedProto &&
        fs.existsSync(path.join(ctx.workspacePath, '.pipeline/design-tokens.css')) &&
        fs.existsSync(path.join(ctx.workspacePath, 'DESIGN.md'));
      const prdForS2 = readOptional(ctx.workspacePath, '.pipeline/01-prd.md', 24_000);
      const prdDeclaresNoLoginGuestDemo =
        /(?:不设登录(?:拦截)?墙|不设置强制登录墙|无需注册即可[^\n。]{0,28}(?:下单|交易|操作|使用)|默认使用本地演示主体\s*`?guest[-_]?demo`?)/i.test(prdForS2);
      return [
        `ROLE: Solution Architect (${ctx.role}).`,
        stackPlan.promptBlock,
        hasArtDirectedDesign
          ? 'Produce ONLY `.pipeline/02-spec.md` (include business invariants, 4-state UI flows for empty/loading/error/offline, and Given/When/Then `AC-1..N`) and `.pipeline/schema.sql`. DO NOT rewrite or overwrite `DESIGN.md`, `.pipeline/design-tokens.css`, or `.pipeline/design-prototype.html` — they are already authored and locked by the Creative Director.'
          : 'Produce `.pipeline/02-spec.md` (include business invariants, 4-state UI flows for empty/loading/error/offline, and Given/When/Then `AC-1..N`), `.pipeline/schema.sql`, `DESIGN.md`, and `.pipeline/design-tokens.css`.',
        protoContract,
        'IMMUTABLE PLATFORM KITS (BLACK-BOX BOUNDARY): `public/ui-kit.js`, `public/ui-kit.css`, `public/motion-kit.js`, `public/motion-kit.css`, `public/webgl-stage.js`, and `public/globe-3d.js` are pre-built READ-ONLY platform runtimes that S4 CANNOT modify. Treat them as black-box capabilities — NEVER prescribe internal source-code edits or white-box regex requirements inside those read-only kit files in `.pipeline/02-spec.md`.',
        isStaticMock
          ? 'Static/Mock Showcase Priority: keep data layer purely client-side (`public/adapters/mock-*-repository.js`), zero DB/backend boilerplate.'
          : prdDeclaresNoLoginGuestDemo
            ? 'Enforce parameterized SQL, WAL mode, strict CSP, and clean domain/repository layering. GUEST-DEMO SINGLE-PRINCIPAL CONSISTENCY: `.pipeline/01-prd.md` specifies a zero-login-wall local `guest-demo` principal — keep `.pipeline/02-spec.md` 100% unambiguous on whether routes execute directly under the implicit `guest-demo` principal (loopback-only, `user_id`-scoped SQL, `404` on foreign resource IDs) OR via an explicit `POST /api/v1/auth/demo-session` token, and NEVER mix contradictory anonymous `200` and anonymous `401` requirements on the same endpoint.'
            : 'Enforce parameterized SQL, WAL mode, strict CSP, and clean domain/repository layering. ZERO-TRUST AUTH BOUNDARY FOR PRIVATE ROUTES: Public discovery routes (e.g. `/api/health`, `/api/v1/markets`) may be guest-readable without a login wall, but ANY user-scoped or financial route matching `/me`, `/profile`, `/account`, `/admin`, `/private`, `/wallet`, `/orders`, `/portfolio`, or `/transactions` MUST require `Authorization: Bearer <token>` (returning `401` when unauthenticated and `403`/`404` across distinct user tokens to prevent IDOR) — even in zero-friction demo apps (expose `POST /api/v1/auth/demo-session` or `POST /api/v1/auth/register` issuing real per-user signed tokens so first-screen market browsing stays instant while private endpoints remain 100% authenticated!).',
      ].filter(Boolean).join('\n');
    }
    case 'S3_TASKS_TESTS': {
      const s3AuthBoundary = resolveWorkspaceAuthBoundary(ctx.workspacePath);
      const s3AuthRule = s3AuthBoundary.isGuestDemoSinglePrincipal
        ? 'GUEST-DEMO AUTH CONSISTENCY RULE: `.pipeline/01-prd.md` & `.pipeline/02-spec.md` specify a zero-login-wall `guest-demo` principal with NO `/auth/*` endpoints — keep ALL test files (`tests/acceptance.test.mjs`, `tests/mobile-contract-e2e.mjs`, `.pipeline/acceptance-scenarios.json`) 100% consistent (NEVER assert HTTP `401` on header-less `guest-demo` calls in one test while asserting HTTP `200`/`201` without headers on the same route in another test; test `404` on foreign resource IDs).'
        : 'PRIVATE ROUTE AUTH RULE: Any test or scenario calling `/me`, `/profile`, `/account`, `/admin`, `/private`, `/wallet`, `/orders`, `/portfolio`, or `/transactions` MUST obtain a `Bearer` token first (and assert `401` on unauthenticated probes) consistently across ALL test files (`tests/acceptance.test.mjs`, `tests/mobile-contract-e2e.mjs`, and `.pipeline/acceptance-scenarios.json`).';
      return [
        'ROLE: QA & Delivery Engineer (' + ctx.role + ').',
        'STRICT SEPARATION OF DUTIES: Create/edit ONLY `.pipeline/03-tasks.json`, `.pipeline/acceptance-scenarios.json`, `tests/**`, and `.maestro/**` — NEVER write or modify production application files under `src/`, `backend/`, `app/`, `public/`, or `migrations/` (production implementation belongs exclusively to S4 `fullstack-coder`).',
        'Write `.pipeline/03-tasks.json` using the EXACT JSON schema `{ "tasks": [{ "id": "SLICE-1", "title": "...", "scope": "database|backend|frontend|mobile|integration", "description": "...", "acceptanceCriteria": ["AC-1: ..."], "testFiles": ["tests/acceptance.test.mjs"] }] }` — group into 1 to 3 cohesive vertical PRODUCTION slices max rather than over-fragmenting into 5+ micro-slices, and NEVER emit a QA-only / test-maintenance slice (S3 already authors & locks `tests/**`, `.maestro/**`, and `.pipeline/acceptance-scenarios.json` before S4 begins).',
        'NO BRITTLE UNWRITTEN MODULE PATHS OR UNSTRIPPED COMMENT REGEXES: NEVER hardcode `readFileSync` on invented internal submodule filenames under `backend/src/...` or `src/...` that do not exist on disk yet (S4 chooses its own internal module filenames — either test runtime HTTP/DB behavior or recursively scan the directory with `readdirSync`); whenever running negative source-text regexes like `!/SELECT \\*/i` on source files, strip JS/SQL comments first so JSDoc comments like `// 严禁 SELECT *` never trigger false failures.',
        'Create executable `tests/acceptance.test.mjs` covering all AC items (explicitly include each `AC-*` ID in test titles/comments, e.g. `test("AC-2: ...", ...)`) and update `.pipeline/acceptance-scenarios.json` with browser & `api_assert` scenarios (EXACT `.pipeline/acceptance-scenarios.json` SCHEMA: `{ "version": 1, "scenarios": [{ "id": "AC-1-health", "title": "...", "kind": "api", "steps": [{ "action": "api_assert", "method": "GET", "path": "/api/health", "expectStatus": 200, "expectJsonContains": { "ok": true } }] }] }` — for web browser scenarios use `"kind": "browser"` with actions `goto`/`fill`/`click`/`assert_visible`/`assert_text`/`screenshot` and `{ "action": "set_viewport", "width": 390, "height": 844 }`; for mobile-expo / native mobile apps prefer `"kind": "api"` scenarios here and verify native screens via `.maestro/*.yaml`). (Supported `api_assert` fields: `id`, `method`, `path`, `query`, `headers`, `body`/`rawBody`/`rawBodyGenerator: { jsonPaddingBytes }`, `repeat`, `uniqueIdempotencyKeyPerAttempt`, `expectStatus`/`expectStatusIn`/`expectContainsStatus`, `expectJsonContains`, `expectHeaders`, `expectTextContains`, `saveJsonPath: { from, as }`, or referencing an earlier step id via `{{priorStepId.data.id}}`; for mobile/responsive hamburger-menu browser scenarios declare `"viewport": { "width": 390, "height": 844, "isMobile": true }` or `{ "action": "set_viewport", "width": 390, "height": 844 }`; NEVER invent unsupported keys like `replay`, `everyOrderHasStatus`, or undefined `{{...}}` variables, and NEVER omit status matchers inside `expect`; browser `selector` supports `#id`, `testid=...`, `text=...`). Do NOT write brittle self-referential meta-tests inside `tests/acceptance.test.mjs` that assert raw quote styles (such as `includes(\'"AC-1:\')`) or inspect `.pipeline/03-tasks.json` / `tests/acceptance.test.mjs` source text (ForgeFlow\'s Quality Gate already verifies AC traceability & `03-tasks.json` automatically). Focus tests strictly on application database, domain, API, security, and UI behavior.',
        hasApprovedProto && isUiTarget
          ? ctx.profile.targetType === 'mobile'
            ? `CRITICAL MOBILE/MINI-PROGRAM SINGLE-SOURCE UI ALIGNMENT: Anchor acceptance assertions to the real mobile client (\`app/App.tsx\` / \`app/src/**\` reusing \`app/src/design/tokens.ts\` + \`PrototypeIcons.tsx\`, or \`pages/**/*.wxml\` + \`styles/design-tokens.wxss\`). DO NOT demand duplicate Web DOM classes inside \`public/index.html\`. MODULAR RN TEST RULE: NEVER write white-box regex assertions against \`readFileSync("app/App.tsx")\` alone (e.g. asserting \`retry-btn\` or \`FlatList\` in \`app/App.tsx\` specifically), because S4/S5 splits \`app/\` into modular \`< 550\`-line files under \`app/src/**\` — always scan all \`.ts\`/\`.tsx\` files under \`app/\` recursively! BESPOKE DOMAIN SCAFFOLD REPLACEMENT: When \`.pipeline/02-spec.md\` defines real domain routes/tables (not a generic \`records\` demo), update \`.maestro/smoke-flow.yaml\`, \`.maestro/offline-resilience.yaml\`, \`tests/mobile-contract-e2e.mjs\`, and \`.pipeline/acceptance-scenarios.json\` to test the REAL domain APIs and promoted tab screens (\`tab-<id>\`) — NEVER lock \`testid=record-input\` or \`/api/records\` onto a non-records product! ${s3AuthRule}`
            : 'CRITICAL DOM ALIGNMENT: `public/index.html` and `public/styles.css` were seeded 1:1 from the approved `.pipeline/design-prototype.html`. Anchor EVERY browser selector (`#id`, `[data-testid]`, links, buttons, sections) in `.pipeline/acceptance-scenarios.json` to existing elements in `public/index.html`.'
          : s3AuthRule,
        protoContract,
        isStaticMock
          ? 'Static/Mock Frontend Scope: keep `tests/acceptance.test.mjs` focused on frontend domain/mock logic and HTTP static/health serving instead of demanding heavy SQLite/Outbox backend pipelines.'
          : '',
        'IMMUTABLE BUILT-IN KIT FILES & TEST HYGIENE: `public/motion-kit.js`, `public/motion-kit.css`, `public/ui-kit.js`, `public/ui-kit.css`, `public/webgl-stage.js`, `public/globe-3d.js` are read-only platform kits (DOM-only/canvas-managed); NEVER call `read()` / `readFileSync()` / `readFile()` on those kit files, NEVER write source-text regex assertions against kit internals, and NEVER assert internal DPR/devicePixelRatio constants or modify kit internals — only test project/business files, HTML script tags, or HTTP serving. For path-traversal security checks in `.pipeline/acceptance-scenarios.json`, test encoded `/%2e%2e/src/server.mjs` and accept 400 or 404. For TypeScript syntax checks in `scripts/typecheck.mjs`, use `stripTypeScriptTypes` from `node:module` (mode: `strip`) instead of naive word-boundary regexes like `/\\bnamespace\\b/` that falsely match ordinary variable/parameter names such as `namespace: string`. For prototype-pollution HTTP tests, ALWAYS send raw JSON strings (e.g. `rawBody: \'{"__proto__":{"admin":true}}\'`) — NEVER write `{ __proto__: ... }` or `{ "__proto__": ... }` inside a JS object literal because ECMAScript treats it as a prototype setter and `JSON.stringify` drops the key.',
      ].filter(Boolean).join('\n');
    }
    case 'S4_BUILD_HEAL': {
      const acList = Array.isArray(ctx.slice?.acceptanceCriteria) ? ctx.slice.acceptanceCriteria : [];
      const sliceScopeLower = (ctx.slice?.scope ?? '').toLowerCase();
      const clientSlicePriority = sliceScopeLower === 'mobile'
        ? 'CLIENT SLICE PRIORITY: Your primary deliverable for this `mobile` slice is implementing the real mobile client screens & state under `app/` (`app/App.tsx` + modular `app/src/**` screens replacing any default `RecordCard` / `useRecordsStore` scaffold and aligning all Maestro `testID`s) — verify compilation via `run_check({ kind: "typecheck" })` and `run_check({ kind: "build" })` rather than spending your turn budget rewriting unrelated backend modules. If you write any `scripts/verify-*.mjs` contract check, NEVER scan `app/App.tsx` alone — always concatenate `app/App.tsx` + all files under `app/src/**` recursively so modular `< 500`-line components like `OrderForm.tsx` are included.'
        : sliceScopeLower === 'frontend'
          ? 'CLIENT SLICE PRIORITY: Your primary deliverable for this `frontend` slice is implementing the real client UI & data bindings under `public/` / `frontend/` — verify via `run_check({ kind: "typecheck" })` rather than spending your turn budget rewriting unrelated backend modules.'
          : '';
      const parts = [
        `ROLE: Fullstack Engineer (${ctx.role}).`,
        ctx.slice ? `ACTIVE SLICE: ${ctx.slice.id} (${ctx.slice.scope}) — ${ctx.slice.title}\nDescription: ${ctx.slice.description}\nAC: ${acList.join('; ')}\nSLICE DISCIPLINE: Focus strictly on deliverables required for ${ctx.slice.id} (${ctx.slice.scope}) and leave modules belonging exclusively to later slices in \`.pipeline/03-tasks.json\` for their dedicated slice turns.` : 'Implement full runnable application passing all tests and quality gates.',
        clientSlicePriority,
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
    case 'S5_STAGE_VERIFY': {
      if (ctx.role === 'release-verifier') {
        return 'ROLE: Release Verification Reporter (release-verifier). REPORT-ONLY SUMMARY PASS. All quality, security, code-review, and runtime gates have ALREADY PASSED. DO NOT create, edit, or refactor ANY application source or test files! Output ONLY `.pipeline/04-verify.md` (<= 100 lines) summarizing staging verification results and release readiness using SUMMARY: ... and <<<FILE: .pipeline/04-verify.md>>>...<<<END_FILE>>>.';
      }
      const s5Parts = [
        `ROLE: Verification & Self-Heal Engineer (${ctx.role}). Fix all failing checks, runtime/visual/security defects surgically on application code without relaxing or modifying locked tests.`,
      ];
      if (hasApprovedProto && isUiTarget) {
        s5Parts.push(
          ctx.profile.targetType === 'mobile'
            ? `Approved Mobile Visual Shell Freeze: Preserve \`DESIGN_TOKENS\`, \`<PrototypeIcon>\`, and \`<PrototypeSparkline>\` inside \`app/\`.\n${protoContract}`
            : `Approved Visual Shell Freeze: Preserve the exact visual shell, tokens, layout, and 3D stage mode promoted in \`public/\`.\n${protoContract}`
        );
      }
      return s5Parts.filter(Boolean).join('\n\n');
    }
    default:
      if (ctx.role === 'release-verifier') {
        return 'ROLE: Production Release Reporter (release-verifier). REPORT-ONLY SUMMARY PASS. DO NOT create, edit, or refactor ANY application source or test files! Output ONLY `.pipeline/05-production.md` (<= 90 lines) summarizing build, healthcheck, rollback tag, and production readiness.';
      }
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
    const finalBudget = 'FINAL OUTPUT BUDGET (LOSSLESS — ZERO VISUAL LOSS, SINGLE-PASS): Keep `DESIGN.md` <= 50 lines, `.pipeline/design-tokens.css` <= 80 lines (`:root` vars only), and `.pipeline/design-prototype.html` between 24–38 KB (normal multi-line formatting; NEVER pack CSS/JS onto 500-char single lines; author static screens/tabs/cards/sheets declaratively in HTML inside `<body>`; keep `<script>` <= 8 KB for interactions without implementing full backend business logic for every PRD AC). Close every file block with `<<<END_FILE>>>`.';
    const body = [
      `PROJECT: ${ctx.projectName} (${ctx.slug}) | Iter #${ctx.iterationNo} | Target: ${ctx.profile.targetType}`,
      `REQUIREMENT: ${ctx.requirement}`,
      roleDirective,
      prd ? `PRD EXCERPT:\n${prd}` : '',
      feedback ? `CURRENT HUMAN FEEDBACK (follow latest only, ignore superseded drafts):\n${feedback}` : '',
    ].filter(Boolean).join('\n\n');
    const maxBody = Math.max(0, 16_000 - finalBudget.length - 2);
    return `${body.slice(0, maxBody)}\n\n${finalBudget}`;
  }

  if (ctx.role === 'qa-engineer' && ctx.humanFeedback?.includes('[INDEPENDENT QA TEST ARBITRATION')) {
    const prdExcerpt = readOptional(ctx.workspacePath, '.pipeline/01-prd.md', 4500);
    const specExcerpt = readOptional(ctx.workspacePath, '.pipeline/02-spec.md', 12_000);
    let lockedSnapshot = '';
    const lockRaw = readOptional(ctx.workspacePath, '.pipeline/test-lock.json', 8000);
    if (lockRaw) {
      try {
        const parsedLock = JSON.parse(lockRaw) as { files?: Record<string, string> };
        const lockedPaths = Object.keys(parsedLock.files ?? {});
        lockedSnapshot = lockedPaths
          .map((rel) => {
            const content = readOptional(ctx.workspacePath, rel, 18_000);
            return content ? `--- LOCKED TEST FILE: ${rel} ---\n${content}\n--- END FILE ---` : '';
          })
          .filter(Boolean)
          .join('\n\n');
      } catch { /* ignore */ }
    }
    return [
      `PROJECT: ${ctx.projectName} (${ctx.slug}) | Iter #${ctx.iterationNo} | Target: ${ctx.profile.targetType}`,
      'ROLE: Independent QA Test Arbitrator (qa-engineer — SURGICAL LOCKED-TEST REPAIR ONLY).',
      'CRITICAL EFFICIENCY RULE: All locked test files are ALREADY preloaded below. DO NOT browse unrelated application screens (`app/src/presentation/**`, `public/**`) or regenerate `.pipeline/03-tasks.json`. Verify the reported conflict against `.pipeline/01-prd.md` & `.pipeline/02-spec.md`, apply the minimal surgical edit to the offending locked test/scenario/Maestro file(s) only, and finish immediately.',
      ctx.humanFeedback,
      prdExcerpt ? `--- PRD EXCERPT (.pipeline/01-prd.md) ---\n${prdExcerpt}` : '',
      specExcerpt ? `--- SPEC EXCERPT (.pipeline/02-spec.md) ---\n${specExcerpt}` : '',
      lockedSnapshot,
    ].filter(Boolean).join('\n\n');
  }

  if (ctx.role === 'release-verifier' && (ctx.stageId === 'S5_STAGE_VERIFY' || ctx.stageId === 'S6_DEPLOY_VERIFY')) {
    const qualityReport = readOptional(ctx.workspacePath, '.pipeline/quality-report.json', 3500);
    const verifyReport = readOptional(ctx.workspacePath, '.pipeline/verification-report.json', 4500);
    const codeReview = readOptional(ctx.workspacePath, '.pipeline/code-review.json', 3000);
    const prdExcerpt = readOptional(ctx.workspacePath, '.pipeline/01-prd.md', 1500);
    const changelogExcerpt = ctx.stageId === 'S6_DEPLOY_VERIFY' ? readOptional(ctx.workspacePath, 'CHANGELOG.md', 1000) : '';
    const targetFile = ctx.stageId === 'S5_STAGE_VERIFY' ? '.pipeline/04-verify.md' : '.pipeline/05-production.md';
    return [
      `PROJECT: ${ctx.projectName} (${ctx.slug}) | Stage: ${ctx.stageId} | Iter #${ctx.iterationNo} | Target: ${ctx.profile.targetType}`,
      `REQUIREMENT EXCERPT:\n${ctx.requirement.slice(0, 1200)}`,
      roleDirective,
      `STRICT OUTPUT SCOPE: Emit ONLY \`${targetFile}\`. Any other file edits will be ignored.`,
      prdExcerpt ? `PRD EXCERPT:\n${prdExcerpt}` : '',
      qualityReport ? `QUALITY REPORT (.pipeline/quality-report.json):\n${qualityReport}` : '',
      verifyReport ? `VERIFICATION REPORT (.pipeline/verification-report.json):\n${verifyReport}` : '',
      codeReview ? `CODE REVIEW REPORT (.pipeline/code-review.json):\n${codeReview}` : '',
      changelogExcerpt ? `CHANGELOG EXCERPT:\n${changelogExcerpt}` : '',
      ctx.humanFeedback ? `HUMAN FEEDBACK:\n${ctx.humanFeedback.slice(0, 800)}` : '',
    ].filter(Boolean).join('\n\n');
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
        'SURGICAL DIFF DISCIPLINE: Prefer minimal Aider SEARCH/REPLACE patch blocks over full-file rewrites; NEVER bloat any single file past 500 lines (extract a focused helper module if a file approaches 500 lines).',
        extractFocusedFailureLog(ctx.repairContext.errorOutput, 4000),
        diagnoseCausalFaultContext(ctx.workspacePath, ctx.repairContext.gateLayer, ctx.repairContext.errorOutput, ctx.repairContext.gateCommand),
        ctx.repairContext.previousAttemptsDigest ? `PREVIOUS ATTEMPTS:\n${ctx.repairContext.previousAttemptsDigest}` : '',
      ].filter(Boolean).join('\n')
    : '';
  const isPrototypePromotedOnDisk =
    fs.existsSync(path.join(ctx.workspacePath, 'public/index.html')) ||
    fs.existsSync(path.join(ctx.workspacePath, 'app/src/design/tokens.ts')) ||
    fs.existsSync(path.join(ctx.workspacePath, 'styles/design-tokens.wxss'));
  const excludePrototypeFromSnapshot =
    ctx.role === 'solution-architect' ||
    opts?.includeWorkspaceSnapshot === 'compact' ||
    (opts?.includeWorkspaceSnapshot === true &&
      (ctx.stageId === 'S3_TASKS_TESTS' || ctx.stageId === 'S4_BUILD_HEAL') &&
      isPrototypePromotedOnDisk);
  const excludeFiles = excludePrototypeFromSnapshot ? new Set(['.pipeline/design-prototype.html']) : undefined;
  const compactTargetFiles = ctx.stageId === 'S3_TASKS_TESTS'
    ? [
        'package.json', '.pipeline/02-spec.md', '.pipeline/schema.sql', 'DESIGN.md', 'public/index.html',
        'src/server.mjs', 'src/domain.mjs',
        'backend/src/api.mjs', 'backend/src/store.mjs', 'backend/migrations/001_init.sql',
        'app/App.tsx', 'app/src/state.ts', 'app/src/design/tokens.ts',
        'tests/mobile-contract-e2e.mjs', '.pipeline/acceptance-scenarios.json', '.pipeline/03-tasks.json',
      ]
    : [
        'package.json', '.pipeline/03-tasks.json', '.pipeline/02-spec.md', '.pipeline/schema.sql',
        '.pipeline/acceptance-scenarios.json', 'public/index.html',
        'src/server.mjs', 'backend/src/api.mjs', 'backend/src/store.mjs',
        'app/App.tsx', 'app/src/design/tokens.ts',
      ];
  const snapshot = opts?.includeWorkspaceSnapshot === 'compact'
    ? buildWorkspaceContextSnapshot(ctx.workspacePath, 36_000, { stageId: ctx.stageId, role: ctx.role, targetFiles: compactTargetFiles, excludeFiles, perFileMaxChars: 10_000 })
    : opts?.includeWorkspaceSnapshot
      ? buildWorkspaceContextSnapshot(ctx.workspacePath, 160_000, { stageId: ctx.stageId, role: ctx.role, excludeFiles })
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
  const hasExplicitAuthReq = /登录|注册|账号|鉴权|权限|角色|多租户|sso|oauth|login|signup|auth|rbac/.test(lower);
  const hasPrivateAssetOrOrderDomain = /交易|下单|委托|订单|钱包|资产|账本|支付|转账|提现|充值|理财|证券|合约|后台|管理端|exchange|trading|wallet|ledger|portfolio|payment|checkout|admin/.test(lower);
  if (!hasExplicitAuthReq) {
    if (hasPrivateAssetOrOrderDomain) {
      restrainedNonGoals.push('首屏公共行情/目录免登录直接浏览（不设首屏强制注册拦截墙），但订单/钱包/资产/账本等私有接口必须强制 Bearer Token 鉴权（匿名请求返回 401、跨用户防 IDOR），可通过一键演示会话签发接口自动获取隔离 Token');
    } else {
      restrainedNonGoals.push('默认免登录打开即用（不擅自增加注册/登录拦截墙阻挡首屏核心体验）');
    }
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
