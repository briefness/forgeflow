import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { StageId, TargetType } from '../types.js';
import type { AgentRole, AgentRunner, AgentTaskContext, AgentTaskResult, RunnerInfo } from './types.js';
import { buildAdversarialReviewPrompt } from '../code-reviewer.js';
import { diagnoseCausalFaultContext, extractFocusedFailureLog } from '../anti-loop.js';
import {
  formatReferenceReplicaPromptBlock,
  resolveDynamicAestheticBlueprint,
  type ExtractedUrlStyleDna,
} from '../aesthetic-intelligence.js';
import { loadBrownfieldBaseline } from '../brownfield.js';
import { compileBespokeDesignBrief } from '../design-brief.js';
import { deriveMotionBudgetGuide, loadDesignSpec } from '../design-system.js';
import { resolveFrameworkPlan } from '../profiles/framework-catalog.js';
import { buildRepoMap } from '../repo-map.js';
import { buildSafeSubprocessEnv, redactSecrets } from '../security.js';

export interface CliRunnerReadiness {
  available: boolean;
  detail: string;
  extraEnv?: Record<string, string>;
}

export interface CliRunnerOptions {
  id: string;
  name: string;
  binary: string;
  available: boolean;
  detail?: string;
  checkReadiness?: () => CliRunnerReadiness;
  buildArgs: (prompt: string) => string[];
  timeoutMs?: number;
}

const CONTEXT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data']);
const CONTEXT_SKIPPED_PIPELINE_FILES = new Set([
  '.pipeline/design-spec.json',
  '.pipeline/design-tokens.figma.json',
  '.pipeline/design.figma.svg',
  '.pipeline/test-lock.json',
  '.pipeline/quality-scorecard.json',
  '.pipeline/quality-report.json',
  '.pipeline/code-review.json',
  '.pipeline/verification-report.json',
  '.pipeline/brownfield-baseline.json',
  '.pipeline/s4-progress.json',
  '.pipeline/stack.json',
]);
const DOC_STAGE_PRIORITY_FILES = [
  '.pipeline/lessons-learned.md',
  '.pipeline/human-feedback.md',
  '.pipeline/changelog-requests.md',
  '.pipeline/01-prd.md',
  '.pipeline/02-spec.md',
  'DESIGN.md',
  '.pipeline/design-tokens.css',
  '.pipeline/design-prototype.html',
  '.pipeline/schema.sql',
  '.pipeline/03-tasks.json',
  '.pipeline/acceptance-scenarios.json',
  'package.json',
];
const CODE_STAGE_PRIORITY_FILES = [
  'package.json',
  '.pipeline/03-tasks.json',
  '.pipeline/acceptance-scenarios.json',
  '.pipeline/lessons-learned.md',
  '.pipeline/human-feedback.md',
  '.pipeline/changelog-requests.md',
  '.pipeline/schema.sql',
  'DESIGN.md',
  '.pipeline/design-tokens.css',
  '.pipeline/02-spec.md',
  '.pipeline/01-prd.md',
  '.pipeline/design-prototype.html',
];

export function detectCliFailureFromOutput(
  runnerName: string,
  exitCode: number | null,
  rawOutput: string
): string | null {
  const trimmed = rawOutput.trim();
  const tail = trimmed.slice(-600);

  if (/operation blocked by hook:/i.test(trimmed)) {
    return `[${runnerName}] 被本机用户级 Hook 拦截而未执行生成任务（请检查 ~/.claude/settings.json 中的 hooks 配置，或改用控制台直连 API / 本地 Ollama）：${tail.slice(0, 260)}`;
  }
  if (
    /^not logged in\b/im.test(trimmed) ||
    /please run \/login/i.test(trimmed) ||
    /\bauthentication[_\s-]?error\b|\binvalid[_\s-]?api[_\s-]?key\b/i.test(trimmed)
  ) {
    return `[${runnerName}] 尚未登录或凭据无效：请在终端执行对应 CLI 登录命令，或点击「配置 AI 模型」填入 API Key / 切换执行引擎`;
  }
  if (/credit balance is too low|insufficient_quota/i.test(trimmed)) {
    return `[${runnerName}] 模型账户余额或配额不足：${tail.slice(0, 240)}`;
  }
  if (exitCode !== 0) {
    return `[${runnerName}] 进程异常退出 (code ${String(exitCode)})：${tail || '无终端输出'}`;
  }
  return null;
}

export class CliAgentRunner implements AgentRunner {
  private readonly id: string;
  private readonly name: string;
  private readonly binary: string;
  private readonly staticAvailable: boolean;
  private readonly staticDetail?: string;
  private readonly checkReadiness?: () => CliRunnerReadiness;
  private readonly buildArgs: (prompt: string) => string[];
  private readonly timeoutMs: number;

  constructor(opts: CliRunnerOptions) {
    this.id = opts.id;
    this.name = opts.name;
    this.binary = opts.binary;
    this.staticAvailable = opts.available;
    this.staticDetail = opts.detail;
    this.checkReadiness = opts.checkReadiness;
    this.buildArgs = opts.buildArgs;
    this.timeoutMs = opts.timeoutMs ?? 180_000;
  }

  private resolveReadiness(): CliRunnerReadiness {
    if (this.checkReadiness) {
      return this.checkReadiness();
    }
    return {
      available: this.staticAvailable,
      detail:
        this.staticDetail ??
        (this.staticAvailable
          ? `检测到本地可执行文件：${this.binary}`
          : `未检测到本地命令：${this.binary}`),
    };
  }

  get info(): RunnerInfo {
    const readiness = this.resolveReadiness();
    return {
      id: this.id,
      name: this.name,
      kind: 'cli',
      available: readiness.available,
      description: `调用本地 Coding Agent CLI (${path.basename(this.binary)}) 在隔离项目目录中直接读写文件并执行任务`,
      detail: readiness.detail,
    };
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    const readiness = this.resolveReadiness();
    if (!readiness.available) {
      throw new Error(`[${this.name}] 尚未就绪：${readiness.detail}`);
    }
    if (ctx.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }

    const prompt = buildStagePrompt(ctx, { cliDirectWriteHint: true });
    const args = this.buildArgs(prompt);
    const combined = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        cwd: ctx.workspacePath,
        env: buildSafeSubprocessEnv(readiness.extraEnv, { includeHostCredentials: true }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const MAX_CAPTURE = 512 * 1024;
      let output = '';
      let settled = false;

      const onData = (buf: Buffer, stream: 'stdout' | 'stderr') => {
        const text = redactSecrets(buf.toString('utf8'));
        if (output.length < MAX_CAPTURE) {
          output += text.slice(0, MAX_CAPTURE - output.length);
        }
        if (text) ctx.onLog?.(text, stream);
      };

      child.stdout?.on('data', (c: Buffer) => onData(c, 'stdout'));
      child.stderr?.on('data', (c: Buffer) => onData(c, 'stderr'));

      const cleanup = () => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        child.kill('SIGTERM');
        reject(new Error('RUN_CANCELLED'));
      };
      ctx.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        child.kill('SIGKILL');
        reject(new Error(`CLI Runner "${this.id}" timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        const diagnosedError = detectCliFailureFromOutput(this.name, code, output);
        if (diagnosedError) {
          reject(new Error(diagnosedError));
          return;
        }
        resolve(output.trim());
      });
    });

    const approxInput = Math.ceil(prompt.length / 4);
    const approxOutput = Math.ceil(combined.length / 4);
    const estimatedCostUsd = Number(((approxInput * 3 + approxOutput * 15) / 1_000_000).toFixed(4));

    return {
      summary: `[${this.id}] 完成 ${ctx.stageId} (${ctx.role})`,
      rootCause: ctx.role === 'repair-engineer' ? extractRootCause(combined) : undefined,
      filesWritten: [],
      rawOutput: combined.slice(0, 8000),
      usage: {
        inputTokens: approxInput,
        outputTokens: approxOutput,
        estimatedCostUsd,
      },
    };
  }
}

/**
 * Builds a bounded, secret-redacted workspace snapshot (file tree + key pipeline artifacts & source files)
 * so stateless Direct API runners have full awareness of upstream specs and existing code.
 */
const STATIC_MOCK_SHOWCASE_RE =
  /不要后端|无后端|无需后端|纯web|纯页面|纯前端|数据可以mock|mock数据|静态页|只是看样式|只看样式|看效果|landing\s*page|ui\s*only|static\s*only|no\s*backend/i;

/**
 * Clips a large `.pipeline/design-prototype.html` without ever amputating `<body>` behind `<style>`:
 * when `<style>` + `<body>` exceeds `maxChars`, trims `<style>` first so S4 coders ALWAYS see
 * the complete HTML DOM hierarchy, nav links, hero KPIs, sections, and SVG icons.
 */
function clipDesignPrototypePreservingBody(html: string, maxChars: number): string {
  if (html.length <= maxChars) return html;
  const bodyIdx = html.search(/<body\b/i);
  if (bodyIdx === -1) {
    return `${html.slice(0, maxChars)}\n/* ...truncated... */`;
  }
  const headPart = html.slice(0, bodyIdx);
  const bodyPart = html.slice(bodyIdx);
  const bodyBudget = Math.min(bodyPart.length, Math.max(Math.floor(maxChars * 0.72), maxChars - 12_000));
  const headBudget = Math.max(2000, maxChars - bodyBudget - 80);
  const clippedHead =
    headPart.length > headBudget
      ? `${headPart.slice(0, headBudget)}\n/* ...<head>/<style> truncated to preserve full <body>... */\n</head>\n`
      : headPart;
  const clippedBody =
    bodyPart.length > bodyBudget
      ? `${bodyPart.slice(0, bodyBudget)}\n<!-- ...tail of <body> truncated... -->`
      : bodyPart;
  return `${clippedHead}${clippedBody}`;
}

export function buildWorkspaceContextSnapshot(
  workspacePath: string,
  maxChars = 180_000,
  options?: { stageId?: StageId; role?: AgentRole; focusHint?: string }
): string {
  if (!fs.existsSync(workspacePath)) return '';

  const allFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (CONTEXT_IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        allFiles.push(rel);
      }
    }
  };
  walk(workspacePath);
  allFiles.sort();

  if (allFiles.length === 0) return '';

  const repoMap = buildRepoMap(workspacePath, Math.min(8000, Math.floor(maxChars * 0.2)));
  const lines: string[] = [];
  if (repoMap) {
    lines.push(`\n${repoMap}`);
  }
  lines.push('\nWorkspace File Tree:', ...allFiles.map((f) => `- ${f}`));
  let budget = maxChars - lines.join('\n').length;

  const hasRootDesignMd = allFiles.includes('DESIGN.md');
  const sourceExts = new Set([
    '.ts',
    '.tsx',
    '.js',
    '.mjs',
    '.cjs',
    '.vue',
    '.html',
    '.css',
    '.scss',
    '.sql',
    '.json',
    '.yaml',
    '.yml',
    '.md',
  ]);
  const isCodeStage =
    options?.stageId === 'S3_TASKS_TESTS' ||
    options?.stageId === 'S4_BUILD_HEAL' ||
    options?.stageId === 'S5_STAGE_VERIFY' ||
    options?.stageId === 'S6_DEPLOY_VERIFY';

  const prioritized: string[] = [];
  const pushUnique = (rel: string) => {
    if (!allFiles.includes(rel) || prioritized.includes(rel)) return;
    if (rel === '.pipeline/DESIGN.md' && hasRootDesignMd) return;
    if (CONTEXT_SKIPPED_PIPELINE_FILES.has(rel)) return;
    if (
      rel.startsWith('.pipeline/run-log') ||
      rel.startsWith('.pipeline/logs/') ||
      rel.startsWith('.pipeline/design-refs/') ||
      rel.startsWith('.pipeline/visual-')
    ) {
      return;
    }
    prioritized.push(rel);
  };

  const BUILTIN_READONLY_KIT_FILES = new Set([
    'public/motion-kit.js',
    'public/motion-kit.css',
    'public/ui-kit.js',
    'public/ui-kit.css',
    'public/webgl-stage.js',
    'public/globe-3d.js',
  ]);

  if (isCodeStage) {
    // 0. Files explicitly referenced in slice objective or compiler/test stack trace come first!
    if (options?.focusHint) {
      const lowerHint = options.focusHint.toLowerCase();
      for (const f of allFiles) {
        if (!f.startsWith('.pipeline/') && lowerHint.includes(f.toLowerCase())) {
          pushUnique(f);
        }
      }
    }
    for (const head of [
      'package.json',
      'AGENTS.md',
      '.pipeline/02-spec.md',
      '.pipeline/03-tasks.json',
      '.pipeline/acceptance-scenarios.json',
    ]) {
      pushUnique(head);
    }
    for (const f of allFiles) {
      if (f.startsWith('tests/') || f.includes('.test.') || f.includes('.spec.')) pushUnique(f);
    }
    for (const f of allFiles) {
      if (f.startsWith('migrations/') || f === '.pipeline/schema.sql') pushUnique(f);
    }
    // Prioritize core executable runtime code (src/, backend/, app/, lib/, server/) BEFORE static assets/docs
    // so multi-file modular repositories never starve `src/server.mjs` behind `DESIGN.md` or `public/styles.css`!
    for (const f of allFiles) {
      if (
        /^(?:src|backend|app|lib|server)\//.test(f) &&
        sourceExts.has(path.extname(f).toLowerCase())
      ) {
        pushUnique(f);
      }
    }
    // Prioritize application HTML entrypoints & frontend controllers ahead of built-in read-only motion/3D engine files
    for (const f of allFiles) {
      if (
        f.startsWith('public/') &&
        !BUILTIN_READONLY_KIT_FILES.has(f) &&
        ['.html', '.js', '.mjs', '.ts', '.tsx', '.vue'].includes(path.extname(f).toLowerCase())
      ) {
        pushUnique(f);
      }
    }
    for (const f of allFiles) {
      if (
        !f.startsWith('.pipeline/') &&
        !BUILTIN_READONLY_KIT_FILES.has(f) &&
        sourceExts.has(path.extname(f).toLowerCase())
      ) {
        pushUnique(f);
      }
    }
    for (const pf of CODE_STAGE_PRIORITY_FILES) {
      pushUnique(pf);
    }
    if (!hasRootDesignMd) pushUnique('.pipeline/DESIGN.md');
    for (const f of allFiles) {
      if (BUILTIN_READONLY_KIT_FILES.has(f)) {
        pushUnique(f);
      }
    }
  } else {
    for (const pf of DOC_STAGE_PRIORITY_FILES) {
      pushUnique(pf);
    }
    if (!hasRootDesignMd) pushUnique('.pipeline/DESIGN.md');
  }

  for (const f of allFiles) {
    if (sourceExts.has(path.extname(f).toLowerCase())) {
      pushUnique(f);
    }
  }

  const omittedSourceFiles: string[] = [];
  for (const rel of prioritized) {
    if (budget <= 400) {
      if (!rel.startsWith('.pipeline/')) omittedSourceFiles.push(rel);
      continue;
    }
    const abs = path.join(workspacePath, rel);
    const stat = fs.statSync(abs);
    if (stat.size > 160 * 1024) continue;
    const content = redactSecrets(fs.readFileSync(abs, 'utf8'));
    let maxClip = 10_000;
    if (rel === '.pipeline/design-prototype.html') {
      maxClip = options?.role === 'repair-engineer' ? 32_000 : 64_000;
    } else if (rel === '.pipeline/acceptance-scenarios.json' || rel === '.pipeline/03-tasks.json') {
      maxClip = 32_000;
    } else if (!rel.startsWith('.pipeline/')) {
      // Never truncate runnable source, migration, or locked acceptance test files mid-file during coding/repair!
      maxClip = 48_000;
    }
    const clipped =
      rel === '.pipeline/design-prototype.html'
        ? clipDesignPrototypePreservingBody(content, maxClip)
        : content.length > maxClip
          ? `${content.slice(0, maxClip)}\n/* ...truncated... */`
          : content;
    const block = `\n--- FILE: ${rel} ---\n${clipped}\n--- END FILE ---`;
    if (block.length > budget) {
      if (!rel.startsWith('.pipeline/')) omittedSourceFiles.push(rel);
      continue;
    }
    lines.push(block);
    budget -= block.length;
  }

  if (omittedSourceFiles.length > 0) {
    lines.push(
      `\n[Snapshot Budget Notice: Omitted files: ${omittedSourceFiles.join(', ')} — NEVER emit blind SEARCH/REPLACE blocks for omitted files.]`
    );
  }

  return lines.join('\n');
}

export function buildStagePrompt(
  ctx: AgentTaskContext,
  options?: { includeWorkspaceSnapshot?: boolean; cliDirectWriteHint?: boolean }
): string {
  const fwPlan = resolveFrameworkPlan({
    requirement: ctx.requirement,
    targetType: ctx.profile.targetType,
    preferences: ctx.stackPreferences,
  });
  const lines = [
    `You are acting as role "${ctx.role}" inside ForgeFlow SDLC Pipeline stage "${ctx.stageId}" (Iteration v${ctx.iterationNo}).`,
    `P0 FIRST-PRIORITY LAW (性能与安全第一要素): Performance and Security are ALWAYS the #1 priority of every generated project. NEVER sacrifice security (strict CSP, zero XSS/innerHTML/inline-onclick, 100% parameterized SQL, anti-IDOR/path-traversal/SSRF, zero hardcoded secrets) or performance (120fps GPU-only transform/opacity, zero RAF/pointermove layout thrashing, DPR<=2 & off-screen 0% GPU sleep, O(1) lookups, zero N+1 SQL, bounded memory/cache, fast LCP/INP) for any visual gimmick or shortcut.`,
    `Project: ${ctx.projectName} (slug: ${ctx.slug})`,
    `Target Profile: ${ctx.profile.id} (${ctx.profile.name}) — Dynamic Stack: ${fwPlan.frontend.shortName} + ${fwPlan.cssLibrary.shortName} + ${fwPlan.uiLibrary.shortName} + ${fwPlan.backend.shortName} + ${fwPlan.database.shortName}`,
    `Base Requirement:\n${ctx.requirement}`,
  ];

  if (ctx.changeRequest) {
    lines.push(
      `\nIncremental Change Request for v${ctx.iterationNo} (preserve existing working features & DB migrations; add new migrations rather than breaking old tables):\n${ctx.changeRequest}`
    );
  }

  if (ctx.humanFeedback) {
    lines.push(`\nHuman Reviewer Feedback (MUST address):\n${ctx.humanFeedback}`);
  }

  lines.push(
    '\nSecurity rules: NEVER hardcode API keys/passwords/tokens in source files, NEVER create a tracked .env file (use process.env / .env.local), NEVER use eval() or new Function().'
  );

  if (ctx.stageId === 'S1_PRD_STACK') {
    const uxDefaults = deriveUxExpansionForRequirement(ctx.requirement, ctx.profile.targetType);
    lines.push(
      '\nYou are the Lead Product Experience Analyst. Users often write brief or high-level requirements — NEVER reduce a brief prompt to a barebones half-finished CRUD toy, and NEVER bloat it with unrequested enterprise bureaucracy. Strictly apply the 3-Rule User-Experience-First Expansion Protocol:',
      '1. Complete Implicit UX Essentials (必补用户体验闭环):',
      '   - Infer and complete the natural end-to-end user journey for this domain (discovery/browse/filter → primary action & status transition → instant visual confirmation → detail view → safe edit/delete with confirmation or undo).',
      '   - Zero Blank Cold-Start & Rich Domain Content Density: Specify 6–8 realistic, domain-authentic initial seed items with rich multi-dimensional attributes (never sparse 1-line placeholders!), a live telemetry/ticker strip when appropriate, rich asymmetric Bento capability modules with concrete visual indicators, and a single concise footer disclaimer (NEVER repeat disclaimers across Hero and every section!).',
      '   - Forgiving Micro-UX: Require inline human-readable validation (never expose raw JSON errors/stack traces to end users), loading/disabled submit states to prevent double-clicks, keyboard shortcuts (Enter/Esc), and mobile touch ergonomics.',
      '2. Anti-Bloat Scope Restraint (严禁擅自加戏添堵):',
      '   - Unless the user EXPLICITLY requested them, DO NOT invent mandatory login/registration walls (let users experience core value on the very first screen!), multi-tenant RBAC, real third-party payment gateways, or external email/SMS integrations.',
      '3. Transparent Human Sign-Off Sections in `.pipeline/01-prd.md` (MANDATORY headings so the Gate review UI can extract them):',
      '   - Include a section titled `## 体验自动补全 (UX Experience Completions)` with 3–5 concise `- ` bullet points listing the UX details you proactively completed for the user.',
      '   - Include a section titled `## 首期克制边界 (Restrained Non-Goals)` with 2–4 concise `- ` bullet points listing heavy features intentionally left out so the user can opt-in with 1 click if desired.',
      `   - Baseline domain UX baseline for reference: Completions=[${uxDefaults.uxCompletions.join('；')}] | Non-Goals=[${uxDefaults.restrainedNonGoals.join('；')}].`,
      `\n${fwPlan.promptBlock}`,
      '\nKeep `.pipeline/01-prd.md` crisp, high-signal, and concise (80–150 lines max; focus on user experience, core modules, dynamic framework/module split, UX completions, and non-goals — leave detailed SQL DDL and low-level API schemas to S2!). Write `.pipeline/01-prd.md` and `.pipeline/stack.json` (including `frontendFramework`, `backendFramework`, `databaseChoice`).'
    );
  } else if (ctx.stageId === 'S2_ARCH_DB' && ctx.role === 'creative-director') {
    const existingDesign = loadDesignSpec(ctx.workspacePath);
    const refUrlDnaPath = path.join(ctx.workspacePath, '.pipeline/reference-url-dna.json');
    let referenceUrlBlock = '';
    if (fs.existsSync(refUrlDnaPath)) {
      try {
        const dna = JSON.parse(fs.readFileSync(refUrlDnaPath, 'utf8')) as ExtractedUrlStyleDna;
        const isReplica =
          existingDesign?.referenceKind === 'exact-mockup' ||
          /复刻|高仿|仿照|参照|参考|replica|clone|copy/i.test(
            `${ctx.requirement}\n${existingDesign?.designNotes ?? ''}`
          );
        referenceUrlBlock = formatReferenceReplicaPromptBlock(dna, isReplica);
      } catch {
        // ignore malformed cache
      }
    }
    const humanFeedbackPath = path.join(ctx.workspacePath, '.pipeline/human-feedback.md');
    const latestHumanFeedback = fs.existsSync(humanFeedbackPath)
      ? fs.readFileSync(humanFeedbackPath, 'utf8').slice(-2000)
      : '';
    const mergedDesignNotes = [existingDesign?.designNotes, latestHumanFeedback].filter(Boolean).join('\n') || undefined;
    const brief = compileBespokeDesignBrief({
      projectName: ctx.projectName,
      requirement: ctx.requirement,
      workspacePath: ctx.workspacePath,
      designNotes: mergedDesignNotes,
      terminalFormFactor: fwPlan.terminalFormFactor,
      usesBuiltinUiKit: fwPlan.usesBuiltinUiKit,
      uiLibraryName: fwPlan.uiLibrary.name,
      cssLibraryName: fwPlan.cssLibrary.name,
      cssLibraryShortName: fwPlan.cssLibrary.shortName,
      referenceUrlBlock: referenceUrlBlock || undefined,
      visualCritique: ctx.visualCritique,
    });
    lines.push(brief.promptBlock);
  } else if (ctx.stageId === 'S2_ARCH_DB') {
    const existingDesign = loadDesignSpec(ctx.workspacePath);
    const bf = loadBrownfieldBaseline(ctx.workspacePath);
    const isBrownfield = Boolean(bf?.isBrownfield);
    let designHint = '';
    if (existingDesign?.mode === 'imported') {
      designHint =
        ' An imported design baseline already exists in .pipeline/design-spec.json (and .pipeline/design-refs/); reference and preserve it in .pipeline/02-spec.md.';
    } else if (isBrownfield || existingDesign?.mode === 'preserve-existing') {
      designHint =
        ' This is a BROWNFIELD legacy repository: preserve the existing project visual style, UI libraries, and CSS conventions. Do NOT create a new visual redesign or prototype.';
    }
    const isVisualShowcaseOnly = fwPlan.isStaticMockOnly || STATIC_MOCK_SHOWCASE_RE.test(ctx.requirement);
    const showcaseHint = isVisualShowcaseOnly
      ? ' Note: The user explicitly requested a pure frontend / mock-data visual showcase ("纯前端/不要后端/数据可以mock") — keep backend endpoints and SQLite DDL ultra-minimal (or static-only mock mode) instead of over-engineering SQLite/Outbox/Idempotency backend pipelines!'
      : '';
    lines.push(
      `\n${fwPlan.promptBlock}`,
      `\nWrite .pipeline/02-spec.md (keep it crisp and focused at 110–190 lines max) and .pipeline/schema.sql (clean DDL WITH explicit CREATE INDEX IF NOT EXISTS on filter/sort/foreign-key columns).${showcaseHint}${designHint}`,
      'Architecture, Middleware & Evolvability Requirements in .pipeline/02-spec.md:',
      '1. Modular Ports & Adapters Extensibility (NO God Files): Separate pure domain services/invariants from infrastructure adapters (HTTP routes, DB repository, L1/L2 CachePort, Outbox/MQ EventBusPort, frontend api-client, FSM state store, and reusable UI components; target <= 300 lines/file, >550 lines is hard-blocked).',
      '2. Optimal Data Store, Database/Table Design Standards, Redis & MQ Middleware: Enforce production DB & table specs in `.pipeline/schema.sql` (`snake_case` tables/columns, mandatory `id`/`created_at`/`updated_at` + optimistic `version` or `deleted_at` where needed, integer cents or `DECIMAL` NEVER `FLOAT`/`DOUBLE` for money, UTC ISO-8601/`TIMESTAMPTZ`, composite indexes following leftmost-prefix & cursor/keyset pagination — zero `SELECT *`, zero deep `OFFSET`, zero N+1 SQL); multi-tier caching (`createBoundedCache` L1 + optional Redis L2 with Singleflight, TTL jitter, negative-cache, write-through invalidation); and when async side effects/bursts apply, Transactional Outbox + MQ consumer idempotency + exponential backoff + DLQ. Isolate DB/Redis/MQ on private networks with auth/TLS.',
      '3. Pragmatic Third-Party Ecosystem & Optimal Algorithms: Use optimal O(1)/O(log N) algorithms & native Node 22/Web standards for simple primitives; pragmatically adopt mature, actively maintained, secure third-party libraries (wrapped behind adapter interfaces with pinned SemVer versions) where they avoid reinventing complex wheels.',
      '4. Production Backend Guarantees & Observability: Specify High Concurrency (non-blocking I/O, rate-limiting, connection/request coalescing), Data Consistency (`runInTransaction` ACID + `Idempotency-Key` mutation safety), Fault Tolerance (`createCircuitBreaker` + timeouts + `SIGTERM` graceful shutdown), Security (parameterized SQL, anti-IDOR, CSP), and Observability (`X-Request-Id` tracing, secret-redacted structured logs, `/api/health` readiness checks), alongside measurable acceptance criteria AC-1..AC-8.'
    );
  } else if (ctx.stageId === 'S3_TASKS_TESTS') {
    const isVisualShowcaseOnly = fwPlan.isStaticMockOnly || STATIC_MOCK_SHOWCASE_RE.test(ctx.requirement);
    const hasSeededProto = fs.existsSync(path.join(ctx.workspacePath, '.pipeline/design-prototype.html'));
    const protoAnchorHint = hasSeededProto
      ? ' CRITICAL DOM ALIGNMENT: `public/index.html` and `public/styles.css` have ALREADY been seeded 1:1 from the approved `.pipeline/design-prototype.html`. Anchor EVERY browser selector (`#id`, `[data-testid]`, links, buttons, sections) in `.pipeline/acceptance-scenarios.json` directly to the EXISTING elements in `public/index.html` — do NOT invent conflicting IDs or layouts that would force S4 to rewrite the approved design!'
      : '';
    const staticMockS3Hint = isVisualShowcaseOnly
      ? ' Static/Mock Frontend Scope: The user explicitly asked for a pure frontend / mock-data webpage without backend services — keep `tests/acceptance.test.mjs` focused on frontend domain/mock logic and HTTP static/health serving instead of demanding heavy SQLite/Outbox/Idempotency backend migrations.'
      : '';
    const readonlyKitS3Hint =
      ' IMMUTABLE BUILT-IN KIT FILES & TEST HYGIENE: `public/motion-kit.css`, `public/motion-kit.js`, `public/ui-kit.css`, `public/ui-kit.js`, `public/webgl-stage.js`, and `public/globe-3d.js` are read-only pre-installed engine files that S4 CANNOT edit (`public/motion-kit.js` is DOM-only and does NOT use Canvas/`devicePixelRatio`). NEVER write source-regex assertions against read-only files unless verified verbatim in the snapshot above. NEVER assert raw HTML source strings against CSS bracket syntax like `indexHtml.includes("[data-scroll-swap]")` (raw HTML contains `data-scroll-swap`, not square brackets!). For HTTP path-traversal security checks in `.pipeline/acceptance-scenarios.json`, test encoded `/%2e%2e/src/server.mjs` (not raw `/../` which Fetch normalizes before sending) and accept status 400 or 404.';
    lines.push(
      `\nThe workspace already has the modular profile scaffold (including AGENTS.md, bounded Singleflight cache, resilience/outbox/observability module, HTTP utilities, domain module, and modular frontend api-client/state/components).${protoAnchorHint}${staticMockS3Hint}${readonlyKitS3Hint} Write .pipeline/03-tasks.json (JSON \`{ "tasks": [{ "id", "title", "scope", "description", "acceptanceCriteria", "testFiles": ["tests/acceptance.test.mjs"] }] }\` — group into 1 to 3 cohesive vertical slices max rather than over-fragmenting into 5+ micro-slices), create executable tests/acceptance.test.mjs covering all AC items (explicitly include each \`AC-*\` ID in test titles/comments, e.g. \`test("AC-2: ...", ...)\`), and update .pipeline/acceptance-scenarios.json with end-to-end browser (goto/fill/click/assert_url/assert_text/reload/screenshot) and business-rule api_assert scenarios whose DOM selectors (\`#id\` / \`[data-testid]\`) strictly match \`public/index.html\`, \`.pipeline/02-spec.md\` & \`DESIGN.md\`.`
    );
  } else if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
    const designSpec = loadDesignSpec(ctx.workspacePath);
    const isVisualShowcaseOnly = fwPlan.isStaticMockOnly || STATIC_MOCK_SHOWCASE_RE.test(ctx.requirement);
    const hasApprovedProto = Boolean(
      designSpec?.prototypeFile &&
        fs.existsSync(path.join(ctx.workspacePath, '.pipeline/design-prototype.html'))
    );
    const fidelityMandate = hasApprovedProto
      ? ' MANDATORY 1:1 DESIGN PROTOTYPE FIDELITY (PIXEL-DIFF AUDITED IN S5!): `public/index.html` and `public/styles.css` were promoted 1:1 from the user-approved `.pipeline/design-prototype.html` (with `/motion-kit.js` and `/ui-kit.js` auto-booted). DO NOT rewrite `public/styles.css` or alter the visual layout/colors/typography/sections of `public/index.html` — keep the exact navbar links, brand logo, hero headline & KPI strip, `<canvas>` effect renderer (NEVER replace a prototype bespoke Canvas 2D particle/chart effect with `mountWebglStage`, and NEVER switch `data-ff-webgl` preset between `prism`/`aurora`/`mesh`/`cosmos`/`ribbon`/`rings`!), Bento cards, section sequence, copy, and stylesheets verbatim, and NEVER overwrite read-only `public/motion-kit.*` / `public/ui-kit.*` / `public/webgl-stage.js` / `public/globe-3d.js`. Only wire clean modular JS (`public/domain/`, `public/adapters/`, `public/state/`, `public/ui/`, `public/app.js`) onto the existing DOM structure!'
      : '';
    let designRule = '';
    if (designSpec?.mode === 'preserve-existing') {
      designRule =
        ' UI Rule (Brownfield): STRICTLY preserve the existing repository visual style, CSS variables, DESIGN.md (if any), and component libraries documented in .pipeline/design-spec.json. Do NOT redesign existing pages or add conflicting UI frameworks.';
    } else if (designSpec?.mode === 'imported') {
      const importedSources = [
        '.pipeline/DESIGN.md',
        designSpec.tokensCssFile ? '.pipeline/design-tokens.css' : null,
        designSpec.prototypeFile ? '.pipeline/design-prototype.html' : null,
        designSpec.customFigmaSvgImported ? '.pipeline/design-figma.svg' : null,
        designSpec.references.length > 0 ? '.pipeline/design-refs/' : null,
      ]
        .filter(Boolean)
        .join(', ');
      designRule =
        (designSpec.referenceKind === 'style-moodboard'
          ? ` UI Rule (Style Moodboard): Extract the visual mood, palette, typography, and spacing craft from ${importedSources}, while designing a domain-authentic layout for the requirement. Anti-Slop: NO generic purple/blue gradients, NO emoji icons, NO Lorem ipsum/cliché copy.`
          : ` UI Rule (Imported Exact Mockup): Closely match the imported mockup layout, hierarchy, interactive states, and design tokens in ${importedSources}. Anti-Slop: NO placeholder copy or generic purple gradients.`) +
        fidelityMandate;
    } else if (designSpec?.mode === 'generate') {
      designRule =
        ' UI Rule (Greenfield Anti-Slop Design): STRICTLY follow DESIGN.md, .pipeline/design-tokens.css (use CSS variables rather than arbitrary hex), and .pipeline/design-prototype.html (ready/empty/loading/error states). Apply each modular aesthetic element ONLY to its designated zone (e.g. tabular hairline grid for metrics/tables, editorial rhythm for detail/content) and follow the motion tokens (GPU transform/opacity only, NO transition-all, include prefers-reduced-motion). Anti-Slop: NO generic indigo/purple gradients, NO emoji-as-icons, NO cliché marketing copy or Lorem ipsum, ALWAYS use tabular-nums for metrics/tables.' +
        fidelityMandate;
    }
    if (isVisualShowcaseOnly) {
      designRule +=
        ' Static/Mock Showcase Priority: Because the user explicitly requested a pure frontend / mock-data showcase page, prioritize 100% 1:1 visual & animation fidelity to `.pipeline/design-prototype.html` and rich client-side mock interactions rather than inventing heavy SQLite/Outbox backend tables.';
    }
    const motionBudget = deriveMotionBudgetGuide(ctx.requirement);
    let s4RefReplicaBlock = '';
    const s4RefDnaPath = path.join(ctx.workspacePath, '.pipeline/reference-url-dna.json');
    if (ctx.profile.targetType === 'web' && fs.existsSync(s4RefDnaPath)) {
      try {
        const dna = JSON.parse(fs.readFileSync(s4RefDnaPath, 'utf8')) as ExtractedUrlStyleDna;
        s4RefReplicaBlock = `\n${formatReferenceReplicaPromptBlock(dna, designSpec?.referenceKind === 'exact-mockup')}`;
      } catch {
        // ignore malformed cache
      }
    }
    const aestheticBp =
      ctx.profile.targetType === 'web' &&
      designSpec?.mode !== 'preserve-existing' &&
      !hasApprovedProto
        ? `${s4RefReplicaBlock}\n${resolveDynamicAestheticBlueprint(ctx.requirement, designSpec?.designNotes).promptBlock}`
        : '';
    const frontendStageStandard = hasApprovedProto
      ? '5. Approved Visual Shell Freeze, Modular JS Wiring & 120fps Budget: `public/index.html`, `public/styles.css`, and the 3D/motion stage were ALREADY approved in S2 — DO NOT redesign CSS, DO NOT add `<meta http-equiv="Content-Security-Policy">` tags (CSP belongs strictly in `src/http-utils.mjs` HTTP headers), DO NOT call `canvas.getContext("2d"|"webgl")` on a `[data-ff-webgl]`/`[data-ff-globe]` canvas, and DO NOT overwrite read-only `public/motion-kit.*` / `public/ui-kit.*` / `public/webgl-stage.js` / `public/globe-3d.js`. Wire clean modular FSM/domain/adapter JS onto the existing DOM with XSS-safe DOM builders (zero `innerHTML`/`onclick=`/`eval`), `{ passive: true }` listeners, zero layout thrashing in RAF/pointermove, and concise JSDoc (zero `// TODO`).'
      : `5. Frontend FSM, 120fps GPU Performance Budget, Built-in Motion & WebGL 3D Kit (\`public/motion-kit.js\` + \`/motion-kit.css\` + \`/webgl-stage.js\`), Domain Motion Restraint, Layout Geometry & Operable Mock UX: Drive UI lifecycles (\`idle | loading | ready | empty | submitting | error\`) via a dedicated FSM store + decoupled \`api-client\`, build XSS-safe reusable components (never \`innerHTML\`), ensure EVERY visible interactive control is wired and operable, keep CSP strictly in HTTP response headers (NEVER \`<meta http-equiv="Content-Security-Policy">\`), compose pre-installed \`/motion-kit.css\` and \`./motion-kit.js\` primitives WITHOUT calling \`getContext()\` on a \`[data-ff-webgl]\`/\`[data-ff-globe]\` canvas, obey ${motionBudget.directive}, enforce 120fps GPU-only \`transform\`/\`opacity\` animations (\`DPR <= 2\`, off-screen \`IntersectionObserver\` pause, \`{ passive: true }\`), balanced Web UI typography (\`H1 <= 3.25rem\`, \`H2 <= 2.1rem\`, card padding \`>= 20px\`), and concise JSDoc (zero \`// TODO\`).`;
    lines.push(
      `\nImplement slice ${ctx.slice?.id ?? 'SLICE-1'}: ${ctx.slice?.title ?? ''}. Satisfy .pipeline/01-prd.md, .pipeline/02-spec.md, and AGENTS.md while keeping profile scripts, locked acceptance tests, and every locked DOM selector (\`#id\` / \`[data-testid]\` / \`aria-label\`) declared in \`.pipeline/acceptance-scenarios.json\` passing. Do NOT modify locked acceptance test files.${designRule}${aestheticBp}`,
      `\n${fwPlan.promptBlock}`,
      '\nPrincipal Software Engineering, Security, Performance & Extensibility Standards (MANDATORY):',
      '1. Modular Ports & Adapters & Zero God Files: Keep files <= 300 lines (>550 lines is HARD-BLOCKED by `GOD_FILE_MONOLITH`) and functions <= 60 lines. Decouple pure domain logic from HTTP/UI, DB, Redis/CachePort, and Outbox/MQ adapters so both frontend and backend scale and refactor cleanly.',
      '2. Optimal Algorithms & Pragmatic Vetted Libraries: Use O(1) `Map`/`Set` lookups (never O(N^2) `.find()` inside `.map()`/`.filter()`), indexed SQL + cursor pagination (avoid deep OFFSET and N+1 SQL in loops). Leverage mature, secure, tree-shakeable third-party libraries via clean adapter wrappers when appropriate instead of reinventing complex wheels, while banning deprecated/bloated/wildcard-pinned packages.',
      '3. High Concurrency, Consistency & Middleware Safety (DB / Redis / MQ): Wrap multi-step writes in `runInTransaction(db, ...)` (`resilience.mjs`), honor `Idempotency-Key` via `createIdempotencyGuard` on mutations, use `createBoundedCache` (`cache.mjs` Singleflight + TTL jitter + negative cache + mandatory `invalidateByPrefix` on writes) + HTTP `ETag` (`304`), and decouple async events via `createOutboxBus` (retry + DLQ). Never expose DB/Redis/MQ ports to `0.0.0.0`.',
      '4. Fault Tolerance, Security & Observability: Guard external/middleware calls with `createCircuitBreaker` + `AbortSignal.timeout`, support `SIGTERM` graceful shutdown, propagate `X-Request-Id` with secret-redacted structured JSON logs, enforce HTTP-header CSP (never `<meta>` CSP nonce hacks)/rate-limiting/parameterized SQL/anti-IDOR, and keep `/api/health` readiness accurate.',
      frontendStageStandard
    );
  } else if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer' && ctx.repairContext) {
    const focusedFailure = extractFocusedFailureLog(ctx.repairContext.errorOutput, 5000);
    const causalTrace = diagnoseCausalFaultContext(
      ctx.workspacePath,
      ctx.repairContext.gateLayer,
      ctx.repairContext.errorOutput
    );
    lines.push(
      `\nRepair Attempt #${ctx.repairContext.attemptNo} for gate ${ctx.repairContext.gateLayer} (fingerprint=${ctx.repairContext.errorFingerprint}).`,
      ctx.repairContext.strategyInstruction ?? '',
      `LOCKED TEST FILES (DO NOT EDIT): ${ctx.repairContext.lockedTestFiles.join(', ')}`,
      causalTrace ? `\n${causalTrace}\n` : '',
      `Focused Gate Failure Output (passing tests stripped):\n${focusedFailure || ctx.repairContext.errorOutput}`,
      ctx.repairContext.previousAttemptsDigest ? `\n${ctx.repairContext.previousAttemptsDigest}` : '',
      '\nMANDATORY 4-Step Root-Cause Engineering Protocol (NO Band-Aid Patching):',
      '1. Separate Upstream Origin from Downstream Symptom: Trace where the bad state, missing export, schema mismatch, or invariant violation ORIGINATES. Never slap `|| {}`, optional-chaining masks, or hardcoded test strings onto a downstream consumer when an upstream repository/domain/route contract is wrong.',
      '2. Align Cross-Module Contracts at the Source: Verify SQL DDL (`migrations/`) <-> Repository/Domain (`src/`) <-> HTTP Routes (`src/server.*`) <-> Frontend API Client (`public/`). Fix export names, parameter shapes, and transaction/cache invalidation invariants consistently across module boundaries.',
      '3. Strictly Forbidden Band-Aids (Auto-Reverted by Anti-Loop Guard!): NEVER add `@ts-ignore` / `@ts-nocheck` / `eslint-disable`, NEVER add empty `catch {}` / `.catch(() => {})` that swallow errors, NEVER add backend `setTimeout` sleep hacks to mask race conditions, and NEVER leave `// TODO` or merge markers (`<<<<<<<` / `=======` / `>>>>>>>`).',
      '4. Minimal Blast Radius & Traceable Summary: Modify only the modules required to cure the root cause cleanly (unless splitting a `GOD_FILE_MONOLITH` >550 lines into focused modules), NEVER overwrite built-in read-only `public/motion-kit.css` / `public/motion-kit.js` / `public/webgl-stage.js` / `public/globe-3d.js`, preserve 1:1 visual parity with `.pipeline/design-prototype.html` when fixing UI issues, and include `ROOT_CAUSE: <exact upstream cause & contract fix in one line>`.'
    );
  } else if (ctx.role === 'code-reviewer') {
    return buildAdversarialReviewPrompt(ctx.workspacePath);
  } else if (ctx.stageId === 'S5_STAGE_VERIFY') {
    lines.push('\nWrite .pipeline/04-verify.md summarizing staging verification and release readiness.');
  } else if (ctx.stageId === 'S6_DEPLOY_VERIFY') {
    lines.push('\nWrite .pipeline/05-production.md summarizing production deployment and healthcheck.');
  }

  if (options?.cliDirectWriteHint && ctx.role !== 'code-reviewer') {
    lines.push(
      '\nIMPORTANT (Headless CLI Execution): You are running non-interactively inside the workspace root directory. Directly create/write all required files on disk using your file-writing tools — do NOT merely print file contents to stdout and do NOT ask interactive confirmation questions.'
    );
  }

  if (options?.includeWorkspaceSnapshot) {
    const isCodeStageSnapshot =
      ctx.stageId === 'S3_TASKS_TESTS' ||
      ctx.stageId === 'S4_BUILD_HEAL' ||
      ctx.stageId === 'S5_STAGE_VERIFY' ||
      ctx.stageId === 'S6_DEPLOY_VERIFY';
    const focusHint = [ctx.slice?.title, ctx.slice?.description, ctx.repairContext?.errorOutput]
      .filter(Boolean)
      .join('\n');
    const snapshot = buildWorkspaceContextSnapshot(
      ctx.workspacePath,
      isCodeStageSnapshot ? 180_000 : 72_000,
      {
        stageId: ctx.stageId,
        role: ctx.role,
        focusHint,
      }
    );
    if (snapshot) {
      lines.push(snapshot);
    }
  }

  return lines.join('\n');
}

function extractRootCause(output: string): string {
  const match = output.match(/ROOT_CAUSE:\s*(.+)/i);
  if (match?.[1]) return match[1].trim();
  const firstLine = output.split('\n').find((l) => l.trim().length > 0);
  return firstLine ? firstLine.slice(0, 240) : '已通过 CLI Agent 分析报错并应用源码补丁';
}

export function deriveUxExpansionForRequirement(
  requirement: string,
  targetType: TargetType
): {
  isBriefRequirement: boolean;
  uxCompletions: string[];
  restrainedNonGoals: string[];
} {
  const clean = requirement.trim();
  const isBriefRequirement = clean.length < 120 && !/\n.*\n/.test(clean);
  const lower = clean.toLowerCase();

  const mentionsAuth = /登录|注册|账号|鉴权|权限|角色|多租户|sso|oauth|login|signup|auth|rbac/.test(lower);
  const mentionsPayment = /微信支付|支付宝|真实支付|收银|网关|stripe|paypal|payment gateway/.test(lower);
  const mentionsExternalPush = /邮件通知|短信|飞书推送|企微通知|smtp|sendgrid|twilio|sms/.test(lower);

  const uxCompletions: string[] = [];
  if (targetType === 'api') {
    uxCompletions.push(
      '补齐统一结构化错误响应与人类可读校验提示（空值/超长/非法参数明确返回 400，不暴露内部堆栈）',
      '列表查询默认按时间稳定排序，并保证写入后持久化重读一致性与迁移脚本幂等可重入',
      '内置 GET /api/health 健康探针与并发读写安全（SQLite WAL / busy_timeout）'
    );
  } else if (/点单|商城|电商|咖啡|餐饮|预约|门店|shop|menu|order|booking/.test(lower)) {
    uxCompletions.push(
      '首屏预置贴合领域的真实商品/服务示例数据，打开即可浏览体验，拒绝冷启动白屏',
      '补齐「分类筛选/检索 → 选择与状态汇总 → 提交反馈 → 记录状态查看」完整主流程闭环',
      '补齐加载态防重复提交、空状态友好引导、删除/取消二次确认及桌面/移动端触控自适应'
    );
  } else if (/看板|任务|工单|周报|项目|待办|协作|todo|kanban|task|issue/.test(lower)) {
    uxCompletions.push(
      '首屏提供开箱可见的示例条目与清晰状态分区（待处理 / 进行中 / 已完成），零配置即可上手',
      '补齐快速录入、按状态/关键词即时筛选、状态一键流转与详情抽屉查看闭环',
      '补齐表单即时防呆校验、按钮防连点、键盘快捷操作（Enter 提交 / Esc 关闭）与误删保护'
    );
  } else if (/博客|文档|内容|知识库|笔记|阅读|wiki|blog|note|article/.test(lower)) {
    uxCompletions.push(
      '采用舒适阅读排版层级（65ch 行宽与清晰目录检索），首屏预置真实感示例文章避免空洞占位符',
      '补齐「目录筛选/搜索 → 沉浸阅读详情 → 快速新建/编辑保存 → 刷新持久化」完整动线',
      '补齐空搜索结果友好提示、草稿输入校验、响应式阅读布局与无障碍焦点导航'
    );
  } else {
    uxCompletions.push(
      '首屏提供贴合业务语境的真实感示例数据与清晰主操作入口，避免冷启动空白页',
      '自动补齐「浏览/检索 → 核心新建或状态流转 → 即时视觉反馈 → 刷新持久化」完整用户体验闭环',
      '补齐页面四态（正常/空态/加载/错误）、防重复提交、人类可读表单校验提示与桌面/移动双端自适应'
    );
  }

  const restrainedNonGoals: string[] = [];
  if (!mentionsAuth) {
    restrainedNonGoals.push('默认免登录打开即用（不擅自增加注册/登录拦截墙阻挡首屏核心体验）');
  }
  if (!mentionsPayment) {
    restrainedNonGoals.push('不擅自接入第三方真实资金支付网关（仅保留轻量业务状态闭环）');
  }
  if (!mentionsExternalPush) {
    restrainedNonGoals.push('不擅自引入外部邮件/短信推送配置门槛（聚焦站内即时交互反馈）');
  }
  if (restrainedNonGoals.length === 0) {
    restrainedNonGoals.push('聚焦当前描述的核心主流程，不额外堆砌未提及的后台报表与多级审批流');
  }

  return {
    isBriefRequirement,
    uxCompletions,
    restrainedNonGoals,
  };
}

export function parsePrdUxExpansionSections(
  prdMarkdown: string | null | undefined,
  fallbackRequirement: string,
  targetType: TargetType
): {
  isBriefRequirement: boolean;
  uxCompletions: string[];
  restrainedNonGoals: string[];
} {
  const fallback = deriveUxExpansionForRequirement(fallbackRequirement, targetType);
  if (!prdMarkdown || !prdMarkdown.trim()) {
    return fallback;
  }

  const extractBulletsUnderHeading = (headingPattern: RegExp): string[] => {
    const lines = prdMarkdown.split('\n');
    let capturing = false;
    const bullets: string[] = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^#{1,3}\s+/.test(line)) {
        if (capturing) break;
        if (headingPattern.test(line)) {
          capturing = true;
          continue;
        }
      }
      if (capturing) {
        const m = line.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
        if (m?.[1]) {
          const cleanItem = m[1].replace(/\*\*/g, '').trim();
          if (cleanItem) bullets.push(cleanItem.slice(0, 180));
        }
      }
    }
    return bullets.slice(0, 6);
  };

  const parsedCompletions = extractBulletsUnderHeading(
    /体验自动补全|UX\s*Experience\s*Completions|体验补全/i
  );
  const parsedNonGoals = extractBulletsUnderHeading(
    /首期克制边界|Restrained\s*Non-Goals|默认不做|克制边界/i
  );

  return {
    isBriefRequirement: fallback.isBriefRequirement,
    uxCompletions: parsedCompletions.length > 0 ? parsedCompletions : fallback.uxCompletions,
    restrainedNonGoals: parsedNonGoals.length > 0 ? parsedNonGoals : fallback.restrainedNonGoals,
  };
}
