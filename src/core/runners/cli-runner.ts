import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentRunner, AgentTaskContext, AgentTaskResult, RunnerInfo } from './types.js';
import { buildAdversarialReviewPrompt } from '../code-reviewer.js';
import { loadBrownfieldBaseline } from '../brownfield.js';
import { loadDesignSpec } from '../design-system.js';
import { buildRepoMap } from '../repo-map.js';
import { buildSafeSubprocessEnv, redactSecrets } from '../security.js';

export interface CliRunnerOptions {
  id: string;
  name: string;
  binary: string;
  available: boolean;
  buildArgs: (prompt: string) => string[];
  timeoutMs?: number;
}

const CONTEXT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'data']);
const PRIORITY_CONTEXT_FILES = [
  '.pipeline/lessons-learned.md',
  'DESIGN.md',
  '.pipeline/DESIGN.md',
  '.pipeline/01-prd.md',
  '.pipeline/02-spec.md',
  '.pipeline/design-spec.json',
  '.pipeline/design-tokens.css',
  '.pipeline/design-prototype.html',
  '.pipeline/schema.sql',
  '.pipeline/03-tasks.json',
  '.pipeline/acceptance-scenarios.json',
  '.pipeline/human-feedback.md',
  '.pipeline/changelog-requests.md',
  'package.json',
];

export class CliAgentRunner implements AgentRunner {
  readonly info: RunnerInfo;
  private readonly binary: string;
  private readonly buildArgs: (prompt: string) => string[];
  private readonly timeoutMs: number;

  constructor(opts: CliRunnerOptions) {
    this.binary = opts.binary;
    this.buildArgs = opts.buildArgs;
    this.timeoutMs = opts.timeoutMs ?? 180_000;
    this.info = {
      id: opts.id,
      name: opts.name,
      kind: 'cli',
      available: opts.available,
      description: `调用本地 Coding Agent CLI (${opts.binary}) 在隔离项目目录中直接读写文件并执行任务`,
      detail: opts.available ? `检测到本地可执行文件：${opts.binary}` : `未检测到本地命令：${opts.binary}`,
    };
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    if (!this.info.available) {
      throw new Error(`CLI Runner "${this.info.id}" 不可用：未找到 ${this.binary}`);
    }
    if (ctx.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }

    const prompt = buildStagePrompt(ctx);
    const args = this.buildArgs(prompt);
    const combined = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        cwd: ctx.workspacePath,
        env: buildSafeSubprocessEnv(undefined, { includeHostCredentials: true }),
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
        reject(new Error(`CLI Runner "${this.info.id}" timed out after ${this.timeoutMs}ms`));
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
        if (code === 0) {
          resolve(output.trim());
        } else {
          reject(new Error(`CLI Runner "${this.info.id}" exited with code ${code}: ${output.slice(-800)}`));
        }
      });
    });

    const approxInput = Math.ceil(prompt.length / 4);
    const approxOutput = Math.ceil(combined.length / 4);
    const estimatedCostUsd = Number(((approxInput * 3 + approxOutput * 15) / 1_000_000).toFixed(4));

    return {
      summary: `[${this.info.id}] 完成 ${ctx.stageId} (${ctx.role})`,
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
export function buildWorkspaceContextSnapshot(workspacePath: string, maxChars = 28_000): string {
  if (!fs.existsSync(workspacePath)) return '';

  const allFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (CONTEXT_IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(workspacePath, abs);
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

  const repoMap = buildRepoMap(workspacePath, Math.min(8000, Math.floor(maxChars * 0.3)));
  const lines: string[] = [];
  if (repoMap) {
    lines.push(`\n${repoMap}`);
  }
  lines.push('\nWorkspace File Tree:', ...allFiles.map((f) => `- ${f}`));
  let budget = maxChars - lines.join('\n').length;

  const prioritized: string[] = [];
  for (const pf of PRIORITY_CONTEXT_FILES) {
    if (allFiles.includes(pf)) prioritized.push(pf);
  }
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
  ]);
  for (const f of allFiles) {
    if (prioritized.includes(f)) continue;
    if (f.startsWith('.pipeline/run-log') || f.startsWith('.pipeline/logs/')) continue;
    if (sourceExts.has(path.extname(f).toLowerCase())) {
      prioritized.push(f);
    }
  }

  for (const rel of prioritized) {
    if (budget <= 400) break;
    const abs = path.join(workspacePath, rel);
    const stat = fs.statSync(abs);
    if (stat.size > 64 * 1024) continue;
    const content = redactSecrets(fs.readFileSync(abs, 'utf8'));
    const maxClip = rel === '.pipeline/design-prototype.html' ? 14_000 : 6000;
    const clipped =
      content.length > maxClip ? `${content.slice(0, maxClip)}\n/* ...truncated... */` : content;
    const block = `\n--- FILE: ${rel} ---\n${clipped}\n--- END FILE ---`;
    if (block.length > budget) continue;
    lines.push(block);
    budget -= block.length;
  }

  return lines.join('\n');
}

export function buildStagePrompt(ctx: AgentTaskContext, options?: { includeWorkspaceSnapshot?: boolean }): string {
  const lines = [
    `You are acting as role "${ctx.role}" inside ForgeFlow SDLC Pipeline stage "${ctx.stageId}" (Iteration v${ctx.iterationNo}).`,
    `Project: ${ctx.projectName} (slug: ${ctx.slug})`,
    `Target Profile: ${ctx.profile.id} (${ctx.profile.name}) — Stack: ${ctx.profile.stack.join(', ')} — DB: ${ctx.profile.database}`,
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
    lines.push(
      '\nWrite .pipeline/01-prd.md and .pipeline/stack.json detailing requirements, edge cases, and selected stack profile.'
    );
  } else if (ctx.stageId === 'S2_ARCH_DB' && ctx.role === 'creative-director') {
    lines.push(
      '\nYou are the Lead Creative Art Director & Motion Choreographer (inspired by Apple Design, Linear, Pentagram, Anthropic frontend-design & Impeccable).',
      'Your SOLE focus in this pass is creating an unforgettable, bespoke, non-generic visual identity and interactive prototype for this specific product.',
      '\n1. Design Thinking Blueprint (commit BEFORE coding):',
      '   - Sensory/Physical Metaphor: Anchor the design in a vivid real-world material or spatial world tailored to this product (e.g., machined aluminum & acoustic silence, tactile analog instrument, warm archival monograph, architectural blueprint, botanical apothecary). NEVER settle for a safe middle-ground SaaS look.',
      '   - Modular Aesthetic Composition: You do NOT need one uniform look across every section — combine complementary aesthetic primitives per zone (e.g., monumental editorial typography for narrative headers + crisp 1px tabular hairline grid for data/metrics + asymmetric Bento focus for highlights).',
      '   - Anti-Cliché Skeleton Ban: DO NOT build the telltale AI template ("pill badge above centered Title Case headline + two CTA buttons with → + 3 equal feature cards + Inter/Roboto font"). Use deliberate spatial asymmetry, expressive display vs. body font pairing, fluid clamp() type scale, tight negative headline tracking, and generous negative space.',
      '   - Spatial Motion Choreography: Motion must tell a spatial story and earn its place. Invent ONE Signature Interactive Centerpiece exclusive to this product (e.g., scroll-driven stage reveal via IntersectionObserver, kinetic interactive SVG/Canvas diagram, tactile lens/dial configurator, or pointer-reactive spotlight/parallax), paired with physics-based cubic-bezier curves, staggered directional reveals, tactile press feedback, and full @media (prefers-reduced-motion: reduce) support.',
      '\n2. Output three cohesive files:',
      '   - DESIGN.md (document the bespoke metaphor, color story, typography scale, per-module aesthetic elements, signature motion choreography, and banned clichés)',
      '   - .pipeline/design-tokens.css (:root CSS variables --ff-color-primary, --ff-color-on-primary, --ff-color-accent, --ff-color-bg, --ff-color-surface, --ff-color-border, --ff-color-text, --ff-color-text-muted, --ff-radius, --ff-radius-inner, --ff-duration-fast, --ff-duration-base, --ff-duration-slow, --ff-ease with WCAG AA >= 4.5 contrast)',
      '   - .pipeline/design-prototype.html (self-contained interactive HTML+CSS+JS prototype covering ready/empty/loading/error states; NO external CDN links because it runs inside sandbox CSP default-src \'none\'; style-src/script-src \'unsafe-inline\'; img-src data:).',
      '\n3. Four Hard Laws: NO indigo/purple AI-slop gradients, NO blur-3xl floating glow blobs, NO emoji-as-icons or Lorem ipsum/hollow slogans ("Elevate/Revolutionize your workflow"), NO transition:all (animate GPU transform/opacity only).'
    );
    if (ctx.visualCritique) {
      lines.push(
        `\n4. VLM Art-Director Screenshot Critique on Your Previous Draft (MUST fix & elevate):\n${ctx.visualCritique}`
      );
    }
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
    lines.push(
      `\nWrite .pipeline/02-spec.md (architecture, API contracts, measurable acceptance criteria AC-1..AC-N) and .pipeline/schema.sql (DDL).${designHint}`
    );
  } else if (ctx.stageId === 'S3_TASKS_TESTS') {
    lines.push(
      '\nThe workspace already has the base profile scaffold. Write .pipeline/03-tasks.json (JSON `{ "tasks": [{ "id", "title", "scope", "description", "acceptanceCriteria", "testFiles": ["tests/acceptance.test.mjs"] }] }`), create executable tests/acceptance.test.mjs covering all AC items, and update .pipeline/acceptance-scenarios.json with end-to-end browser (goto/fill/click/assert_url/assert_text/reload/screenshot) and business-rule api_assert scenarios derived from the PRD.'
    );
  } else if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
    const designSpec = loadDesignSpec(ctx.workspacePath);
    let designRule = '';
    if (designSpec?.mode === 'preserve-existing') {
      designRule =
        ' UI Rule (Brownfield): STRICTLY preserve the existing repository visual style, CSS variables, DESIGN.md (if any), and component libraries documented in .pipeline/design-spec.json. Do NOT redesign existing pages or add conflicting UI frameworks.';
    } else if (designSpec?.mode === 'imported') {
      designRule =
        designSpec.referenceKind === 'style-moodboard'
          ? ' UI Rule (Style Moodboard): Extract the visual mood, palette, typography, and spacing craft from .pipeline/DESIGN.md & .pipeline/design-refs/, while designing a domain-authentic layout for the requirement. Anti-Slop: NO generic purple/blue gradients, NO emoji icons, NO Lorem ipsum/cliché copy.'
          : ' UI Rule (Imported Exact Mockup): Closely match the imported mockup layout, hierarchy, and design tokens in .pipeline/DESIGN.md & .pipeline/design-refs/. Anti-Slop: NO placeholder copy or generic purple gradients.';
    } else if (designSpec?.mode === 'generate') {
      designRule =
        ' UI Rule (Greenfield Anti-Slop Design): STRICTLY follow DESIGN.md, .pipeline/design-tokens.css (use CSS variables rather than arbitrary hex), and .pipeline/design-prototype.html (ready/empty/loading/error states). Apply each modular aesthetic element ONLY to its designated zone (e.g. tabular hairline grid for metrics/tables, editorial rhythm for detail/content) and follow the motion tokens (GPU transform/opacity only, NO transition-all, include prefers-reduced-motion). Anti-Slop: NO generic indigo/purple gradients, NO emoji-as-icons, NO cliché marketing copy or Lorem ipsum, ALWAYS use tabular-nums for metrics/tables.';
    }
    lines.push(
      `\nImplement slice ${ctx.slice?.id ?? 'SLICE-1'}: ${ctx.slice?.title ?? ''}. Satisfy .pipeline/02-spec.md and keep profile scripts working. Do NOT modify locked acceptance test files.${designRule}`
    );
  } else if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'repair-engineer' && ctx.repairContext) {
    lines.push(
      `\nRepair Attempt #${ctx.repairContext.attemptNo} for gate ${ctx.repairContext.gateLayer} (fingerprint=${ctx.repairContext.errorFingerprint}).`,
      ctx.repairContext.strategyInstruction ?? '',
      `LOCKED TEST FILES (DO NOT EDIT): ${ctx.repairContext.lockedTestFiles.join(', ')}`,
      `Error output:\n${ctx.repairContext.errorOutput}`,
      ctx.repairContext.previousAttemptsDigest ? `\n${ctx.repairContext.previousAttemptsDigest}` : '',
      '\nDiagnose root cause, keep blast radius minimal, fix source code cleanly (no TODO/placeholders, no empty catch, no band-aid hacks), and start your final summary with "ROOT_CAUSE: <one line>".'
    );
  } else if (ctx.role === 'code-reviewer') {
    return buildAdversarialReviewPrompt(ctx.workspacePath);
  } else if (ctx.stageId === 'S5_STAGE_VERIFY') {
    lines.push('\nWrite .pipeline/04-verify.md summarizing staging verification and release readiness.');
  } else if (ctx.stageId === 'S6_DEPLOY_VERIFY') {
    lines.push('\nWrite .pipeline/05-production.md summarizing production deployment and healthcheck.');
  }

  if (options?.includeWorkspaceSnapshot) {
    const snapshot = buildWorkspaceContextSnapshot(ctx.workspacePath);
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
