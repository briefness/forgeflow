import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRole, AgentRunner, AgentTaskContext, AgentTaskResult, AgentUsageMetrics,
  RunnerConfigSummary, RunnerInfo, RunnerRuntimeConfig,
} from './types.js';
import type { StageId } from '../types.js';
import { buildStagePrompt } from './cli-runner.js';
import { runToolUseCodingLoop } from './tool-agent-loop.js';
import { extractFocusedFailureLog } from '../anti-loop.js';
import { inspectMissingStageDeliverables, salvagePlainMarkdownReportForStage } from '../orchestration/stage-contracts.js';
import {
  applySearchReplacePatchBestEffort,
  type FilePatchOperation,
  type PartialPatchFailure,
} from '../repo-map.js';
import { assertSafeWorkspaceRelativeWrite, redactSecrets } from '../security.js';
import {
  addUsage, buildAnthropicMessagesUrl, fetchWithRetry, inferVendorLabel,
  isAnthropicProtocolUrl, maskKeyHint, normalizeOpenAiCompatibleBaseUrl,
  probeOllamaModels, type FetchRetryOptions, type LlmProtocol,
} from './llm-transport.js';
import {
  extractLockedConstraintNoOpReport, hasUnclosedFencedFileBlock, parseStructuredJson, validateFileWriteIntegrity,
  type StructuredFileResponse,
} from './output-parser.js';
import {
  callLlmProvider, testProviderConnection,
  type LlmConnectivityTestResult, type ReasoningEffortLevel,
} from './provider-clients.js';

export function selectReasoningEffortForTask(params: {
  role: string;
  stageId: string;
  isFastAutoFix?: boolean;
  baseUrl: string;
}): ReasoningEffortLevel {
  if (params.isFastAutoFix || params.role === 'creative-director' || params.role === 'release-verifier') {
    return 'none';
  }
  if (
    !params.baseUrl.toLowerCase().includes('volces.com') &&
    (params.stageId === 'S3_TASKS_TESTS' ||
      params.stageId === 'S4_BUILD_HEAL' ||
      (params.stageId === 'S5_STAGE_VERIFY' && (params.role === 'repair-engineer' || params.role === 'qa-engineer')))
  ) {
    return 'medium';
  }
  return 'low';
}

export {
  buildAnthropicMessagesUrl, fetchWithRetry, hasUnclosedFencedFileBlock, isAnthropicProtocolUrl,
  normalizeOpenAiCompatibleBaseUrl, parseStructuredJson, probeOllamaModels, validateFileWriteIntegrity,
  type FetchRetryOptions, type LlmConnectivityTestResult, type StructuredFileResponse,
};

export interface ApiRunnerConfig {
  id: string;
  name: string;
  provider: LlmProtocol;
  envKey: string;
  modelEnvKey?: string;
  baseUrlEnvKey?: string;
  defaultModel: string;
  defaultBaseUrl: string;
  requiresApiKey?: boolean;
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null;
  isLocalAvailable?: () => boolean;
}

const READONLY_KIT_FILES = new Set([
  'public/motion-kit.css', 'public/motion-kit.js', 'public/ui-kit.css',
  'public/ui-kit.js', 'public/webgl-stage.js', 'public/globe-3d.js',
]);

const SYSTEM_PROMPT = [
  'You are an autonomous software engineering agent inside ForgeFlow.',
  'CRITICAL RUNTIME CONSTRAINT: Stateless direct-API mode with NO external tool runtime. NEVER emit <seed:tool_call>, <tool_call>, <function>, file_view, bash, or empty <<<FILE>>> blocks.',
  'All relevant workspace source files, locked acceptance tests, and specifications are ALREADY included inline below.',
  'Output deliverables verbatim using zero-escape fenced file blocks:',
  'SUMMARY: <concise summary strictly in Simplified Chinese (简体中文，严禁输出英文摘要)>',
  'ROOT_CAUSE: <OMIT completely unless repairing a failed gate; when repairing, write one-line root cause strictly in Simplified Chinese>',
  '<<<FILE: relative/path/to/file.ext>>>',
  '<complete raw file content — NO placeholders, NO triple backticks, NO <<<<<<< SEARCH inside <<<FILE>>> blocks>',
  '<<<END_FILE>>>',
  'Or for small edits to shown files, emit standalone Aider SEARCH/REPLACE blocks (`FILE: path` + `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`) OUTSIDE of <<<FILE>>> blocks.',
].join('\n');

const normRel = (p: string) => path.normalize(p).replace(/^(\.\.[/\\])+/, '').replace(/\\/g, '/').replace(/^\.\//, '');

function computeLineDelta(prev: string, next: string): { added: number; removed: number } {
  const counts = new Map<string, number>();
  for (const line of prev.split(/\r?\n/)) counts.set(line, (counts.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of next.split(/\r?\n/)) {
    const c = counts.get(line) ?? 0;
    if (c > 0) counts.set(line, c - 1);
    else added++;
  }
  let removed = 0;
  for (const c of counts.values()) removed += c;
  return { added, removed };
}

export function isRoleWritePathAllowed(params: {
  role: AgentRole;
  stageId: StageId;
  relPath: string;
  allowedWritePaths?: readonly string[];
}): { allowed: boolean; reason?: string } {
  const rel = normRel(params.relPath);
  const lower = rel.toLowerCase();
  if (params.allowedWritePaths && params.allowedWritePaths.length > 0) {
    const ok = params.allowedWritePaths.some((p) => normRel(p).toLowerCase() === lower);
    return ok
      ? { allowed: true }
      : { allowed: false, reason: `Only [${params.allowedWritePaths.join(', ')}] may be modified during independent QA test arbitration` };
  }
  if (params.role === 'release-verifier') {
    const reportTarget = params.stageId === 'S5_STAGE_VERIFY' ? '.pipeline/04-verify.md' : params.stageId === 'S6_DEPLOY_VERIFY' ? '.pipeline/05-production.md' : null;
    if (reportTarget && lower !== reportTarget.toLowerCase()) {
      return { allowed: false, reason: `release-verifier may only write ${reportTarget}` };
    }
  }
  if (params.role === 'qa-engineer' && params.stageId === 'S3_TASKS_TESTS') {
    const isAllowedQaArtifact =
      lower === '.pipeline/03-tasks.json' ||
      lower === '.pipeline/acceptance-scenarios.json' ||
      /^\.pipeline\/(?!0[12]-|design-|schema\.sql|test-lock\.json)[a-z0-9._-]+\.(?:json|md|ya?ml)$/i.test(rel) ||
      /^(?:tests?|__tests__|e2e|cypress|playwright|\.maestro)\//i.test(rel) ||
      /(?:\.|_)(?:test|spec)\.[a-z0-9]+$/i.test(rel) ||
      /(?:Tests?\.swift|Test\.kt|_test\.(?:go|py|dart)|^test_.*\.py)$/i.test(rel);
    if (!isAllowedQaArtifact) {
      return {
        allowed: false,
        reason: `qa-engineer in S3 must ONLY create/edit .pipeline/03-tasks.json, .pipeline/acceptance-scenarios.json, tests/**, or .maestro/** — leave production code (${rel}) to S4 fullstack-coder`,
      };
    }
  }
  return { allowed: true };
}

export function describeObjective(ctx: AgentTaskContext): string {
  if (ctx.role === 'code-reviewer') return '执行独立对抗式代码审查（排查越权、注入、竞态与架构死角）';
  if (ctx.stageId === 'S1_PRD_STACK') return '拆解用户需求、补全交互体验闭环并制定技术栈选型 (.pipeline/01-prd.md)';
  if (ctx.stageId === 'S2_ARCH_DB') {
    if (ctx.role === 'creative-director') {
      return ctx.visualCritique
        ? '根据无头浏览器视觉与交互验收反馈，精准增量修补设计原型 (.pipeline/design-prototype.html)'
        : '构思定制视觉风格、生成 CSS 设计令牌与可交互 HTML 原型 (.pipeline/design-prototype.html)';
    }
    return '设计模块化分层架构、缓存/幂等契约与索引数据库 DDL (.pipeline/02-spec.md)';
  }
  if (ctx.stageId === 'S3_TASKS_TESTS') return '拆解业务开发切片并编写防篡改锁定验收测试与端到端剧本';
  if (ctx.role === 'qa-engineer' && (ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S5_STAGE_VERIFY')) {
    return '执行独立 QA 测试契约仲裁（对齐冻结规格与锁定验收测试断言）';
  }
  if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder') {
    return ctx.slice
      ? `实现开发切片 [${ctx.slice.id}: ${ctx.slice.title}]${ctx.slice.acceptanceCriteria?.length ? ` · 验收项 ${ctx.slice.acceptanceCriteria.join(', ')}` : ''}`
      : '实现模块化全栈业务代码、状态机与公共前端组件';
  }
  if (ctx.role === 'repair-engineer' && ctx.repairContext) {
    const label = ctx.repairContext.roundLabel ? ` ${ctx.repairContext.roundLabel}` : `第 ${ctx.repairContext.attemptNo} 轮`;
    return `执行${label}自动根因自愈 [门禁 ${ctx.repairContext.gateLayer} · 指纹 ${ctx.repairContext.errorFingerprint}]`;
  }
  if (ctx.stageId === 'S5_STAGE_VERIFY') return '汇总质量评分、对抗审查与四维运行时验证报告 (.pipeline/04-verify.md)';
  if (ctx.stageId === 'S6_DEPLOY_VERIFY') return '执行生产健康探针核验并生成正式发布报告 (.pipeline/05-production.md)';
  return `执行 ${ctx.stageId} (${ctx.role})`;
}

function collectLockedFileSet(ctx: AgentTaskContext): Set<string> {
  const locked = new Set<string>([...(ctx.lockedTestFiles ?? []), ...(ctx.repairContext?.lockedTestFiles ?? [])]);
  if (ctx.stageId === 'S2_ARCH_DB' && ctx.role === 'solution-architect') {
    if (
      fs.existsSync(path.join(ctx.workspacePath, '.pipeline/design-prototype.html')) &&
      fs.existsSync(path.join(ctx.workspacePath, '.pipeline/design-tokens.css')) &&
      fs.existsSync(path.join(ctx.workspacePath, 'DESIGN.md'))
    ) {
      locked.add('DESIGN.md');
      locked.add('.pipeline/design-tokens.css');
      locked.add('.pipeline/design-prototype.html');
    }
  }
  if (ctx.stageId === 'S4_BUILD_HEAL' || ctx.stageId === 'S5_STAGE_VERIFY') {
    const isAuthorizedQaArbitrator = ctx.role === 'qa-engineer' && Boolean(ctx.allowedWritePaths?.length);
    try {
      const lockAbs = path.join(ctx.workspacePath, '.pipeline/test-lock.json');
      if (!isAuthorizedQaArbitrator && fs.existsSync(lockAbs)) {
        const parsed = JSON.parse(fs.readFileSync(lockAbs, 'utf8')) as { files?: Record<string, string> };
        for (const lf of Object.keys(parsed.files ?? {})) locked.add(lf);
      }
      if (fs.existsSync(path.join(ctx.workspacePath, '.pipeline/02-spec.md'))) {
        locked.add('.pipeline/02-spec.md');
      }
      if (fs.existsSync(path.join(ctx.workspacePath, '.pipeline/design-brief.json'))) {
        locked.add('.pipeline/design-brief.json');
      }
    } catch { /* ignore unreadable lock manifest */ }
  }
  return locked;
}

export function hasStructuredFilePayload(text: string): boolean {
  return /<<<\s*FILE\s*:|<<<<<<<\s*SEARCH|"(?:files|patches)"\s*:\s*\[/i.test(text);
}

export type ToolLoopFollowUp =
  | 'completed'
  | 'locked_noop'
  | 'missing_partial'
  | 'reuse_structured_text'
  | 'fallback_single_shot_no_writes'
  | 'fallback_no_tools';

export function classifyToolLoopFollowUp(params: {
  completed: boolean;
  turnsUsed: number;
  filesWrittenCount: number;
  missingDeliverables?: string[];
  rawOutput: string;
  role: string;
  hasHumanFeedback: boolean;
  hasLockedFiles: boolean;
  missingOnDiskCount: number;
}): ToolLoopFollowUp {
  if (params.completed && params.filesWrittenCount > 0) return 'completed';
  if (
    params.role === 'repair-engineer' &&
    params.filesWrittenCount === 0 &&
    params.hasLockedFiles &&
    extractLockedConstraintNoOpReport(params.rawOutput)
  ) {
    return 'locked_noop';
  }
  if (
    params.completed &&
    params.filesWrittenCount === 0 &&
    !params.hasHumanFeedback &&
    params.role !== 'repair-engineer' &&
    params.missingOnDiskCount === 0
  ) {
    return 'completed';
  }
  if (!params.completed && (params.missingDeliverables?.length ?? 0) > 0 && params.filesWrittenCount > 0) {
    return 'missing_partial';
  }
  if (params.turnsUsed >= 1 && params.filesWrittenCount === 0) {
    return params.rawOutput.trim() && hasStructuredFilePayload(params.rawOutput)
      ? 'reuse_structured_text'
      : 'fallback_single_shot_no_writes';
  }
  return 'fallback_no_tools';
}

export function formatAutoCorrectionWarning(
  rawText: string,
  errMessage?: string,
  opts?: { hadLockedFilter?: boolean }
): string {
  if (
    /<\s*(?:seed:)?tool_call\b|<\s*function\b|tool_use/i.test(rawText) ||
    /empty\s*<<<FILE|空文件块/i.test(errMessage ?? '')
  ) {
    return '⚠ 模型首轮输出包含无效工具调用标签或空文件块，正在自动纠偏并重新生成有效产物 (1/1)...\n';
  }
  if (/TRUNCATED_|UNCLOSED|截断/i.test(errMessage ?? '') || hasUnclosedFencedFileBlock(rawText)) {
    return '⚠ 模型首轮输出被截断或触发文件完整性护栏，正在自动纠偏并补全完整文件 (1/1)...\n';
  }
  if (!errMessage) {
    if (opts?.hadLockedFilter === false) {
      return '⚠ 模型首轮输出未包含可写入的文件块，正在自动纠偏并明确必填交付文件重生成 (1/1)...\n';
    }
    return '⚠ 模型首轮输出仅涉及只读/锁定文件而未修改可写源码，正在自动纠偏并限定可写范围重生成 (1/1)...\n';
  }
  if (!rawText.trim()) {
    return '⚠ 模型首轮未输出任何正文内容（可能思考耗尽额度或连接提前中断），正在自动收紧预算并重新生成 (1/1)...\n';
  }
  return '⚠ 模型首轮输出未包含可解析的文件块，正在自动纠偏并重新生成有效产物 (1/1)...\n';
}

const LARGE_FILE_FULL_REWRITE_LIMIT = 48_000;
const LARGE_FILE_CONTEXT_READ_LIMIT = 140_000;

export function buildPatchAutoCorrectionPrompt(params: {
  role: string;
  stageId: string;
  projectName: string;
  slice?: AgentTaskContext['slice'];
  repairContext?: AgentTaskContext['repairContext'];
  lockedFiles: string[];
  failedTargets: Array<{
    path: string;
    exists: boolean;
    diskContent?: string;
    appliedCount: number;
    totalCount: number;
    failedEdits: PartialPatchFailure[];
  }>;
}): { prompt: string; hasLargeFile: boolean } {
  let hasLargeFile = false;
  const snaps = params.failedTargets.map((t) => {
    const hunks = t.failedEdits
      .map((f) => {
        const ctxBlock = f.nearbyContext
          ? `\nNearby on-disk lines around best match:\n${redactSecrets(f.nearbyContext)}`
          : '';
        return `Attempted Edit #${f.index} (${f.errorMessage}):\n<<<<<<< SEARCH\n${f.edit.search}\n=======\n${f.edit.replace}\n>>>>>>> REPLACE${ctxBlock}`;
      })
      .join('\n\n');
    const progressNote = t.appliedCount > 0 ? ` (${t.appliedCount}/${t.totalCount} edits ALREADY applied to disk — DO NOT re-emit them)` : '';
    if (!t.exists) {
      return `FAILED PATCH TARGET: ${t.path} (file does not exist yet — create via <<<FILE: ${t.path}>>>)\n\n${hunks}`;
    }
    const rawDisk = t.diskContent ?? '';
    if (rawDisk.length <= LARGE_FILE_FULL_REWRITE_LIMIT) {
      return `FAILED PATCH TARGET: ${t.path}${progressNote}\n\n${hunks}\n\n--- CURRENT ON-DISK FILE: ${t.path} ---\n${redactSecrets(rawDisk)}\n--- END FILE ---`;
    }
    hasLargeFile = true;
    const anyNearby = t.failedEdits.some((f) => Boolean(f.nearbyContext));
    if (!anyNearby && rawDisk.length <= LARGE_FILE_CONTEXT_READ_LIMIT) {
      return `FAILED PATCH TARGET: ${t.path}${progressNote} [LARGE FILE: ${(rawDisk.length / 1024).toFixed(1)}KB — DO NOT rewrite full file!]\n\n${hunks}\n\n--- CURRENT ON-DISK FILE (READ-ONLY REFERENCE): ${t.path} ---\n${redactSecrets(rawDisk)}\n--- END FILE ---`;
    }
    return `FAILED PATCH TARGET: ${t.path}${progressNote} [LARGE FILE: ${(rawDisk.length / 1024).toFixed(1)}KB — DO NOT rewrite full file; emit ONLY SEARCH/REPLACE for failed edit(s)]\n\n${hunks}`;
  });

  const instruction = hasLargeFile
    ? '\n[SYSTEM PATCH AUTO-CORRECTION — LARGE FILE MODE]: Earlier matching edits were ALREADY applied to disk. Do NOT rewrite the full large file with <<<FILE>>> (risks truncation). Output ONLY standalone Aider SEARCH/REPLACE blocks (`FILE: path` + `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`) for the remaining failed edit(s) above — or omit an edit (SUMMARY only) if it is already satisfied/obsolete in the current file.'
    : '\n[SYSTEM PATCH AUTO-CORRECTION]: Earlier matching edits (if any) were already applied to disk. Fix ONLY the failed edit(s) above using standalone Aider SEARCH/REPLACE blocks or complete `<<<FILE: path>>>...<<<END_FILE>>>`.';

  const prompt = [
    `You are role "${params.role}" in stage "${params.stageId}" for project "${params.projectName}".`,
    params.slice ? `Active Slice: ${params.slice.id} — ${params.slice.title}\n${params.slice.description}` : '',
    params.repairContext ? `Active Repair (${params.repairContext.gateLayer}):${params.repairContext.maxFilesBudget ? `\nSURGICAL BLAST-RADIUS BUDGET: Touch ONLY files directly needed for these failures (budget <= ${params.repairContext.maxFilesBudget} files / <= ${params.repairContext.maxLinesBudget ?? 800} changed lines).` : ''}\n${extractFocusedFailureLog(params.repairContext.errorOutput, 3000)}` : '',
    params.lockedFiles.length ? `LOCKED FILES (DO NOT OUTPUT): ${params.lockedFiles.join(', ')}` : '',
    instruction,
    snaps.join('\n\n'),
  ].filter(Boolean).join('\n');
  return { prompt, hasLargeFile };
}

export class DirectApiAgentRunner implements AgentRunner {
  constructor(private readonly config: ApiRunnerConfig) {}

  private resolveEffective() {
    const rt = this.config.getRuntimeConfig?.(this.config.id) ?? null;
    const envKeyVal = this.config.envKey ? process.env[this.config.envKey]?.trim() || null : null;
    const envBase = this.config.baseUrlEnvKey ? process.env[this.config.baseUrlEnvKey]?.trim() || null : null;
    const envModel = this.config.modelEnvKey ? process.env[this.config.modelEnvKey]?.trim() || null : null;
    const requiresApiKey = this.config.requiresApiKey ?? this.config.provider !== 'ollama';
    const apiKey = rt?.apiKey?.trim() || envKeyVal || null;
    const baseUrl = rt?.baseUrl?.trim() || envBase || this.config.defaultBaseUrl;
    const model = rt?.model?.trim() || envModel || this.config.defaultModel;
    const enabled = rt ? rt.enabled : true;
    const source: RunnerConfigSummary['source'] =
      rt && (rt.apiKey || rt.baseUrl || rt.model || !requiresApiKey) ? 'web-ui'
      : apiKey || envBase || envModel ? 'env'
      : !requiresApiKey && this.config.isLocalAvailable?.() ? 'auto-detected' : 'none';
    const available = enabled && (requiresApiKey ? Boolean(apiKey) : Boolean(source !== 'none' || this.config.isLocalAvailable?.()));
    return { rt, requiresApiKey, apiKey, baseUrl, model, enabled, available, source };
  }

  get info(): RunnerInfo {
    const e = this.resolveEffective();
    const vendor = inferVendorLabel(this.config.provider, e.baseUrl);
    const detail = !e.enabled
      ? '已在模型配置面板中手动停用'
      : e.available
        ? e.source === 'web-ui' ? `已由控制台在线配置 (${vendor} · ${e.model})`
          : e.source === 'auto-detected' ? `已自动探测到本机在线服务 (${e.baseUrl})`
          : `已加载环境变量 ${this.config.envKey || this.config.baseUrlEnvKey} (${vendor} · ${e.model})`
        : e.requiresApiKey
          ? `可在「AI 模型配置」免重启填入密钥，或设置 ${this.config.envKey}`
          : '启动本机 Ollama (11434) 或在「AI 模型配置」指定地址即可免 Key 使用';
    return {
      id: this.config.id, name: this.config.name, kind: 'api', available: e.available, detail,
      description: this.config.provider === 'ollama'
        ? `免 API Key 直连本地 Ollama / vLLM / LM Studio (${e.model})，流式实时输出代码`
        : `直连 ${vendor} 流式 API (${e.model})，支持 Aider 式精准补丁与实时成本计量`,
      configurable: true, requiresApiKey: e.requiresApiKey, activeModel: e.model, activeBaseUrl: e.baseUrl, configSource: e.source,
    };
  }

  getConfigSummary(): RunnerConfigSummary {
    const e = this.resolveEffective();
    return {
      runnerId: this.config.id, name: this.config.name, provider: this.config.provider, requiresApiKey: e.requiresApiKey,
      hasApiKey: Boolean(e.apiKey), maskedKeyHint: maskKeyHint(e.apiKey), baseUrl: e.rt?.baseUrl ?? null,
      defaultBaseUrl: this.config.defaultBaseUrl, model: e.model, defaultModel: this.config.defaultModel,
      enabled: e.enabled, available: e.available, source: e.source, updatedAt: e.rt?.updatedAt ?? null,
    };
  }

  async testConnection(override?: { apiKey?: string | null; baseUrl?: string | null; model?: string | null }): Promise<LlmConnectivityTestResult> {
    const eff = this.resolveEffective();
    return testProviderConnection({
      runnerId: this.config.id,
      provider: this.config.provider,
      requiresApiKey: eff.requiresApiKey,
      apiKey: override?.apiKey?.trim() || eff.apiKey || (eff.requiresApiKey ? '' : 'ollama'),
      rawBaseUrl: override?.baseUrl?.trim() || eff.baseUrl,
      model: override?.model?.trim() || eff.model,
    });
  }

  async completeJson(system: string, user: string, signal?: AbortSignal): Promise<string> {
    const eff = this.resolveEffective();
    if (!eff.enabled) throw new Error(`Runner "${this.config.id}" 已停用`);
    if (eff.requiresApiKey && !eff.apiKey) throw new Error(`Runner "${this.config.id}" 未配置 API Key`);
    const { text } = await callLlmProvider({
      runnerId: this.config.id,
      provider: this.config.provider,
      apiKey: eff.apiKey ?? 'ollama',
      baseUrl: eff.baseUrl,
      model: eff.model,
      system,
      user,
      signal,
      jsonMode: true,
      reasoningEffort: 'none',
    });
    return text;
  }

  async completeText(system: string, user: string, signal?: AbortSignal): Promise<string> {
    const eff = this.resolveEffective();
    if (!eff.enabled) throw new Error(`Runner "${this.config.id}" 已停用`);
    if (eff.requiresApiKey && !eff.apiKey) throw new Error(`Runner "${this.config.id}" 未配置 API Key`);
    const { text } = await callLlmProvider({
      runnerId: this.config.id,
      provider: this.config.provider,
      apiKey: eff.apiKey ?? 'ollama',
      baseUrl: eff.baseUrl,
      model: eff.model,
      system,
      user,
      signal,
      jsonMode: false,
      reasoningEffort: 'none',
    });
    return text;
  }

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    const eff = this.resolveEffective();
    if (!eff.enabled) throw new Error(`Runner "${this.config.id}" 已停用，请在「AI 模型配置」中启用`);
    if (eff.requiresApiKey && !eff.apiKey) {
      throw new Error(`API Runner "${this.config.id}" 尚未配置密钥：请点击控制台「AI 模型配置」免重启填入，或配置环境变量 ${this.config.envKey}`);
    }
    if (ctx.signal?.aborted) throw new Error('RUN_CANCELLED');
    const apiKey = eff.apiKey ?? 'ollama';

    const effectiveModel = ctx.modelOverride?.trim() || eff.model;
    const isFastAutoFix = Boolean(ctx.modelOverride?.trim() || ctx.runnerOverrideId?.trim());
    const allowRootCause = ctx.role === 'repair-engineer';
    const invoke = (system: string, user: string, opts?: { jsonMode?: boolean; reasoningEffort?: ReasoningEffortLevel; maxTokensOverride?: number }) =>
      callLlmProvider({
        runnerId: this.config.id, provider: this.config.provider, apiKey, baseUrl: eff.baseUrl, model: effectiveModel,
        system, user, signal: ctx.signal, onLog: ctx.onLog, allowRootCause,
        ...opts,
      });

    if (ctx.role === 'code-reviewer') {
      const tRev = Date.now();
      const vendor = inferVendorLabel(this.config.provider, eff.baseUrl);
      ctx.onLog?.(`▶ 任务目标：${describeObjective(ctx)}\n  ↳ 模型引擎：${effectiveModel}（${vendor}）\n`, 'stdout');
      const { text, usage } = await invoke(
        'You are an independent read-only adversarial code reviewer. Output valid JSON only.',
        buildStagePrompt(ctx, { includeWorkspaceSnapshot: false }),
        { jsonMode: true }
      );
      ctx.onLog?.(`✓ 阶段生成完成（独立对抗式代码审查完毕 · 耗时 ${((Date.now() - tRev) / 1000).toFixed(1)}s · Token ${usage.inputTokens} in / ${usage.outputTokens} out · $${usage.estimatedCostUsd.toFixed(4)}）\n`, 'stdout');
      return { summary: `[${this.config.id}] 独立对抗式代码审查完成`, filesWritten: [], rawOutput: redactSecrets(text).slice(0, 8000), usage };
    }

    const vendor = inferVendorLabel(this.config.provider, eff.baseUrl);
    const reasoningEffort = selectReasoningEffortForTask({
      role: ctx.role,
      stageId: ctx.stageId,
      isFastAutoFix,
      baseUrl: eff.baseUrl,
    });
    const t0 = Date.now();

    const enableToolLoop =
      process.env.FORGEFLOW_AGENT_TOOL_LOOP !== 'false' &&
      ['anthropic', 'openai', 'ollama'].includes(this.config.provider) &&
      (ctx.stageId === 'S4_BUILD_HEAL' ||
        ctx.stageId === 'S3_TASKS_TESTS' ||
        (ctx.stageId === 'S5_STAGE_VERIFY' && (ctx.role === 'repair-engineer' || ctx.role === 'qa-engineer'))) &&
      ['fullstack-coder', 'repair-engineer', 'qa-engineer'].includes(ctx.role);

    let cachedFullUserPrompt: string | null = null;
    const getFullUserPrompt = () => (cachedFullUserPrompt ??= buildStagePrompt(ctx, { includeWorkspaceSnapshot: true }));
    const toolUserPrompt = enableToolLoop ? buildStagePrompt(ctx, { includeWorkspaceSnapshot: 'compact' }) : '';
    const initialContextNote = enableToolLoop
      ? `已载入核心契约 ${(toolUserPrompt.length / 1024).toFixed(1)} KB（按需工具读取）`
      : `已载入工作区源码与契约 ${(getFullUserPrompt().length / 1024).toFixed(1)} KB`;
    ctx.onLog?.(`▶ 任务目标：${describeObjective(ctx)}\n  ↳ 模型引擎：${effectiveModel}（${vendor}${isFastAutoFix ? ' · ⚡ Fast AutoFix' : ''} · ${initialContextNote}）\n`, 'stdout');

    const lockedSet = collectLockedFileSet(ctx);
    const lockedLower = new Set([...lockedSet].map((f) => normRel(f).toLowerCase()));
    const isLocked = (p: string) => lockedLower.has(normRel(p).toLowerCase());
    const checkWriteScope = (p: string) =>
      isRoleWritePathAllowed({
        role: ctx.role,
        stageId: ctx.stageId,
        relPath: p,
        allowedWritePaths: ctx.allowedWritePaths,
      });
    const hasCustomWriteScope =
      Boolean(ctx.allowedWritePaths?.length) ||
      ctx.role === 'release-verifier' ||
      (ctx.role === 'qa-engineer' && ctx.stageId === 'S3_TASKS_TESTS');
    const filterLocked = (cand: StructuredFileResponse, log: boolean): StructuredFileResponse =>
      !lockedSet.size && !hasCustomWriteScope ? cand : {
        ...cand,
        files: cand.files.filter((f) => {
          if (!checkWriteScope(f.path).allowed) {
            if (log) ctx.onLog?.(`ⓘ 已拦截 ${ctx.role} 对跨职责文件的越界修改：${f.path}\n`, 'stdout');
            return false;
          }
          if (isLocked(f.path)) {
            if (log) ctx.onLog?.(`⚠ 已自动跳过受保护的锁定验收文件修改：${f.path}\n`, 'stdout');
            return false;
          }
          return true;
        }),
        patches: cand.patches.filter((p) => {
          if (!checkWriteScope(p.path).allowed) {
            if (log) ctx.onLog?.(`ⓘ 已拦截 ${ctx.role} 对跨职责文件的越界补丁：${p.path}\n`, 'stdout');
            return false;
          }
          if (isLocked(p.path)) {
            if (log) ctx.onLog?.(`⚠ 已自动跳过受保护的锁定验收文件补丁：${p.path}\n`, 'stdout');
            return false;
          }
          return true;
        }),
      };

    let rawText = '';
    let usage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    let preUsage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    const preWrittenFiles: string[] = [];
    const preSkippedReadonly: string[] = [];
    let missingAfterToolLoop: string[] = [];
    let reusedToolText = false;

    if (enableToolLoop) {
      // Seed compact core specs & DOM anchors (~42KB) so tool-use agents write deliverables in 2-4 turns instead of burning turns reading specs
      ctx.onLog?.('🛠 启动多轮 Tool-Use Coding Agent 模式（已预载核心契约，按需读取源码与自检）\n', 'stdout');
      try {
        const tr = await runToolUseCodingLoop({
          protocol: this.config.provider as 'openai' | 'anthropic' | 'ollama', apiKey, baseUrl: eff.baseUrl, model: effectiveModel,
          systemPrompt: '', userPrompt: toolUserPrompt, workspacePath: ctx.workspacePath, lockedFiles: lockedSet, reasoningEffort,
          isWritePathAllowed: checkWriteScope,
          allowRootCause,
          maxTurns: process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS
            ? undefined
            : (ctx.role === 'fullstack-coder' ? 22 : ctx.role === 'repair-engineer' ? 24 : 14),
          checkMissingDeliverables: () => inspectMissingStageDeliverables(ctx),
          signal: ctx.signal, onLog: ctx.onLog, label: this.config.id,
        });
        preUsage = addUsage(preUsage, tr.usage);
        for (const fw of tr.filesWritten) if (!preWrittenFiles.includes(fw)) preWrittenFiles.push(fw);
        for (const sr of tr.skippedReadonlyFiles) if (!preSkippedReadonly.includes(sr)) preSkippedReadonly.push(sr);

        const missingOnDisk = tr.completed && tr.filesWritten.length === 0 ? inspectMissingStageDeliverables(ctx).length : 0;
        const followUp = classifyToolLoopFollowUp({
          completed: tr.completed,
          turnsUsed: tr.turnsUsed,
          filesWrittenCount: tr.filesWritten.length,
          missingDeliverables: tr.missingDeliverables,
          rawOutput: tr.rawOutput,
          role: ctx.role,
          hasHumanFeedback: Boolean(ctx.humanFeedback?.trim()),
          hasLockedFiles: lockedSet.size > 0,
          missingOnDiskCount: missingOnDisk,
        });

        if (followUp === 'completed') {
          const msg = tr.filesWritten.length > 0
            ? `✓ 阶段生成完成（耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · ${tr.turnsUsed} 轮工具协作 · Token ${tr.usage.inputTokens} in / ${tr.usage.outputTokens} out · $${tr.usage.estimatedCostUsd.toFixed(4)}）\n`
            : `✓ 阶段核验完成（现有产物已满足契约且无缺失，无需重复写入 · 耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · ${tr.turnsUsed} 轮工具协作 · Token ${tr.usage.inputTokens} in / ${tr.usage.outputTokens} out · $${tr.usage.estimatedCostUsd.toFixed(4)}）\n`;
          ctx.onLog?.(msg, 'stdout');
          return {
            summary: `[${this.config.id} · Tool-Loop ${tr.turnsUsed}轮] ${tr.summary}`, rootCause: tr.rootCause,
            filesWritten: tr.filesWritten, skippedReadonlyFiles: tr.skippedReadonlyFiles.length ? tr.skippedReadonlyFiles : undefined,
            rawOutput: tr.rawOutput.slice(0, 8000), usage: tr.usage,
          };
        }
        if (followUp === 'locked_noop') {
          const diag = extractLockedConstraintNoOpReport(tr.rawOutput)!;
          ctx.onLog?.('⚠ 修复工程师诊断为锁定测试/只读约束冲突，未产出无效补丁，转交防死循环门禁处理\n', 'stderr');
          return {
            summary: diag.summary,
            rootCause: diag.rootCause,
            filesWritten: [...preWrittenFiles],
            skippedReadonlyFiles: preSkippedReadonly.length ? preSkippedReadonly : undefined,
            lockedConstraintReason: diag.summary,
            rawOutput: redactSecrets(tr.rawOutput).slice(0, 8000),
            usage: preUsage,
          };
        }
        if (followUp === 'missing_partial') {
          missingAfterToolLoop = tr.missingDeliverables ?? [];
          ctx.onLog?.(`⚠ Tool-Use 轮次耗尽，尚缺产物 [${missingAfterToolLoop.join(', ')}]，自动切换单轮补齐模式完成剩余文件...\n`, 'stdout');
        } else if (followUp === 'reuse_structured_text') {
          rawText = tr.rawOutput;
          usage = preUsage;
          reusedToolText = true;
        } else if (followUp === 'fallback_single_shot_no_writes') {
          ctx.onLog?.('ⓘ 多轮工具探索未产生文件写入，切换单轮结构化模式直接生成修改...\n', 'stdout');
        } else {
          ctx.onLog?.('ⓘ 端点未支持原生 tools，自动无缝回退单轮结构化文件生成模式...\n', 'stdout');
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === 'RUN_CANCELLED') throw e;
        ctx.onLog?.(`ⓘ Tool-Use 模式降级回退单轮生成：${msg.slice(0, 140)}\n`, 'stdout');
      }
    }

    if (!reusedToolText) {
      const repairFallbackRule = ctx.role === 'repair-engineer'
        ? '\n\n[SURGICAL REPAIR FALLBACK RULE]: Prefer standalone Aider SEARCH/REPLACE blocks (`FILE: path` + `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`) over full-file `<<<FILE>>>` rewrites on existing files so your diff stays small and well within the blast-radius budget. NEVER import uninstalled third-party npm packages absent from package.json (use Node 22 built-in `node:sqlite` `DatabaseSync`, NEVER `better-sqlite3` or `sqlite3`).'
        : '';
      const effectiveSinglePrompt = missingAfterToolLoop.length > 0
        ? [
            getFullUserPrompt(),
            '',
            `[SYSTEM TARGETED COMPLETION]: Earlier tool turns already wrote [${preWrittenFiles.join(', ')}]. Output ONLY the remaining missing required deliverable file(s) right now using <<<FILE: path>>>...<<<END_FILE>>> blocks: ${missingAfterToolLoop.join(', ')}`,
          ].join('\n')
        : `${getFullUserPrompt()}${repairFallbackRule}`;
      // If tool-use loop already spent turns reasoning/inspecting, disable redundant CoT on the single-shot file-emission pass to avoid multi-minute thinking & token exhaustion
      const singleShotEffort: ReasoningEffortLevel = preUsage.inputTokens > 0 ? 'none' : reasoningEffort;
      const r = await invoke(SYSTEM_PROMPT, effectiveSinglePrompt, { reasoningEffort: singleShotEffort });
      rawText = r.text;
      usage = addUsage(preUsage, r.usage);
    }

    let parsed: StructuredFileResponse | null = null;
    let firstErr: Error | null = null;
    let filteredByLockCount = 0;
    try {
      const rawCand = parseStructuredJson(rawText);
      const cand = filterLocked(rawCand, false);
      filteredByLockCount = (rawCand.files.length + rawCand.patches.length) - (cand.files.length + cand.patches.length);
      for (const f of cand.files) {
        const err = validateFileWriteIntegrity(ctx.workspacePath, f.path, f.content);
        if (err) throw new Error(err);
      }
      if (cand.files.length || cand.patches.length) parsed = filterLocked(rawCand, true);
    } catch (e) {
      firstErr = e instanceof Error ? e : new Error(String(e));
    }

    if (!parsed && firstErr) {
      const salvagedDoc = salvagePlainMarkdownReportForStage(ctx.stageId, ctx.role, rawText);
      if (salvagedDoc) {
        ctx.onLog?.(`ⓘ 已自动识别并封装纯 Markdown 报告产物：${salvagedDoc.path}\n`, 'stdout');
        parsed = { summary: `Generated ${salvagedDoc.path}`, files: [salvagedDoc], patches: [] };
      }
    }

    const buildLockedNoOpResult = (text: string): AgentTaskResult | null => {
      if (ctx.role !== 'repair-engineer' || !lockedSet.size) return null;
      const diag = extractLockedConstraintNoOpReport(text);
      if (!diag) return null;
      ctx.onLog?.('⚠ 修复工程师诊断为锁定测试/只读约束冲突，未产出无效补丁，转交防死循环门禁处理\n', 'stderr');
      return {
        summary: diag.summary,
        rootCause: diag.rootCause,
        filesWritten: [...preWrittenFiles],
        skippedReadonlyFiles: preSkippedReadonly.length ? preSkippedReadonly : undefined,
        lockedConstraintReason: diag.summary,
        rawOutput: redactSecrets(text).slice(0, 8000),
        usage,
      };
    };

    if (!parsed) {
      const earlyLockedDiag = buildLockedNoOpResult(rawText);
      if (earlyLockedDiag) return earlyLockedDiag;
      ctx.onLog?.(formatAutoCorrectionWarning(rawText, firstErr?.message, { hadLockedFilter: filteredByLockCount > 0 }), 'stderr');
      const requiredMissing = missingAfterToolLoop.length > 0 ? missingAfterToolLoop : inspectMissingStageDeliverables(ctx);
      const corr = [
        getFullUserPrompt(), '',
        `[SYSTEM AUTO-CORRECTION]: Previous output could not be applied (${firstErr?.message.slice(0, 180) ?? 'no editable files/patches'}).`,
        requiredMissing.length > 0 ? `Required missing deliverable file(s): ${requiredMissing.join(', ')}.` : '',
        `NO tool runtime exists and empty <<<FILE>>> blocks are invalid.${lockedSet.size ? ` Do NOT output locked files (${[...lockedSet].join(', ')}).` : ''}`,
        'Output complete runnable files right now using SUMMARY: ... and <<<FILE: path>>>...<<<END_FILE>>>.',
      ].filter(Boolean).join('\n');
      const corrReasoningEffort: ReasoningEffortLevel = 'none';
      const retry = await invoke(SYSTEM_PROMPT, corr, { reasoningEffort: corrReasoningEffort });
      rawText = retry.text;
      usage = addUsage(usage, retry.usage);
      let retryFilteredByLock = 0;
      try {
        const rawRetry = parseStructuredJson(rawText);
        parsed = filterLocked(rawRetry, true);
        retryFilteredByLock = (rawRetry.files.length + rawRetry.patches.length) - (parsed.files.length + parsed.patches.length);
      } catch (e) {
        const retryLockedDiag = buildLockedNoOpResult(rawText);
        if (retryLockedDiag) return retryLockedDiag;
        const salvagedRetry = salvagePlainMarkdownReportForStage(ctx.stageId, ctx.role, rawText);
        if (salvagedRetry) parsed = { summary: `Generated ${salvagedRetry.path}`, files: [salvagedRetry], patches: [] };
        else throw e;
      }
      if (!parsed.files.length && !parsed.patches.length) {
        const emptyLockedDiag = buildLockedNoOpResult(rawText);
        if (emptyLockedDiag) return emptyLockedDiag;
        if (ctx.role === 'repair-engineer') {
          return {
            summary: parsed.summary?.trim() || '修复工程师未输出可应用的源码修改',
            rootCause: parsed.rootCause,
            filesWritten: [...preWrittenFiles],
            skippedReadonlyFiles: preSkippedReadonly.length ? preSkippedReadonly : undefined,
            rawOutput: redactSecrets(rawText).slice(0, 8000),
            usage,
          };
        }
        if (lockedSet.size > 0 && retryFilteredByLock > 0) {
          throw new Error(`模型纠偏后仍未产出可写源码文件（仅尝试修改了锁定的验收测试文件：${[...lockedSet].join(', ')}）`);
        }
        throw new Error(`模型纠偏后仍未产出可解析的文件块（未检测到合法 <<<FILE: path>>> 块，输出前 140 字：${redactSecrets(rawText).replace(/\s+/g, ' ').slice(0, 140)}）`);
      }
    }

    const written: string[] = [];
    const skippedReadonly: string[] = [...preSkippedReadonly];
    const fullSet = new Set(parsed.files.map((f) => normRel(f.path)));
    const patches = parsed.patches.filter((p) => {
      const rel = normRel(p.path);
      if (fullSet.has(rel)) return false;
      if (READONLY_KIT_FILES.has(rel) && fs.existsSync(path.join(ctx.workspacePath, rel))) {
        if (!skippedReadonly.includes(rel)) skippedReadonly.push(rel);
        ctx.onLog?.(`ⓘ 已跳过只读内置动效/3D 引擎补丁（防止破坏动效契约）：${rel}\n`, 'stdout');
        return false;
      }
      return true;
    });

    if (patches.length) {
      const healed = await this.applyOrHealPatches(ctx, patches, lockedSet, written, invoke, reasoningEffort, filterLocked);
      if (healed) {
        rawText = `${rawText}\n${healed.rawText}`;
        usage = addUsage(usage, healed.usage);
        const merged = new Map(parsed.files.map((f) => [normRel(f.path), f]));
        for (const f of healed.files) merged.set(normRel(f.path), f);
        parsed = { ...parsed, summary: parsed.summary || healed.summary, rootCause: parsed.rootCause ?? healed.rootCause, files: [...merged.values()] };
      }
    }

    for (const file of parsed.files) {
      const { normalized, absPath } = assertSafeWorkspaceRelativeWrite(ctx.workspacePath, file.path, lockedSet);
      if (READONLY_KIT_FILES.has(normalized) && fs.existsSync(absPath)) {
        if (!skippedReadonly.includes(normalized)) skippedReadonly.push(normalized);
        ctx.onLog?.(`ⓘ 已跳过只读内置动效/3D 引擎文件（防止破坏动效契约）：${normalized}\n`, 'stdout');
        continue;
      }
      const err = validateFileWriteIntegrity(ctx.workspacePath, normalized, file.content);
      if (err) throw new Error(err);
      const existed = fs.existsSync(absPath);
      const prevContent = existed ? fs.readFileSync(absPath, 'utf8') : null;
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, file.content, 'utf8');
      const lineCount = file.content.split(/\r?\n/).length;
      const kb = (Buffer.byteLength(file.content, 'utf8') / 1024).toFixed(1);
      if (prevContent !== null) {
        const d = computeLineDelta(prevContent, file.content);
        ctx.onLog?.(`✎ 已修改文件：${normalized}（+${d.added} / -${d.removed} 行 · 共 ${lineCount} 行 · ${kb} KB）\n`, 'stdout');
      } else {
        ctx.onLog?.(`✓ 已新建文件：${normalized}（${lineCount} 行 · ${kb} KB）\n`, 'stdout');
      }
      if (!written.includes(normalized)) written.push(normalized);
    }

    const allFilesWritten = [...new Set([...preWrittenFiles, ...written])];
    const rawSum = parsed.summary?.trim() || '';
    const inlineCjkSum = rawText.match(/(?:^|\n)[ \t]*SUMMARY:[ \t]*([^\r\n]*[\u4e00-\u9fff][^\r\n]*)/i)?.[1]?.trim() || '';
    const hasCjkSummary = /[\u4e00-\u9fff]/.test(rawSum);
    const cleanFinalSummary = hasCjkSummary
      ? rawSum
      : inlineCjkSum
        ? inlineCjkSum
        : allFilesWritten.length > 0
          ? `已完成 ${allFilesWritten.slice(0, 3).join(', ')}${allFilesWritten.length > 3 ? ` 等 ${allFilesWritten.length} 个文件` : ''} 的生成与更新`
          : `[${this.config.id}] 完成 ${describeObjective(ctx)}`;
    if (!hasCjkSummary && !inlineCjkSum && rawSum) {
      ctx.onLog?.(`📋 方案摘要：${cleanFinalSummary}\n`, 'stdout');
    }
    ctx.onLog?.(`✓ 阶段生成完成（耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · Token ${usage.inputTokens} in / ${usage.outputTokens} out · $${usage.estimatedCostUsd.toFixed(4)}）\n`, 'stdout');
    return {
      summary: cleanFinalSummary,
      rootCause: allowRootCause ? parsed.rootCause : undefined,
      filesWritten: allFilesWritten, skippedReadonlyFiles: skippedReadonly.length ? skippedReadonly : undefined,
      rawOutput: redactSecrets(rawText).slice(0, 8000), usage,
    };
  }

  private async applyOrHealPatches(
    ctx: AgentTaskContext,
    patches: FilePatchOperation[],
    lockedSet: Set<string>,
    written: string[],
    invoke: (system: string, user: string, opts?: { reasoningEffort?: ReasoningEffortLevel }) => Promise<{ text: string; usage: AgentUsageMetrics }>,
    reasoningEffort: ReasoningEffortLevel,
    filterLocked: (cand: StructuredFileResponse, log: boolean) => StructuredFileResponse
  ): Promise<{ rawText: string; usage: AgentUsageMetrics; files: { path: string; content: string }[]; summary: string; rootCause?: string } | null> {
    const failed: Array<{
      path: string;
      exists: boolean;
      diskContent?: string;
      appliedCount: number;
      totalCount: number;
      failedEdits: PartialPatchFailure[];
    }> = [];

    for (const p of patches) {
      const res = applySearchReplacePatchBestEffort(ctx.workspacePath, p, lockedSet);
      if (res.appliedCount > 0) {
        ctx.onLog?.(`✎ 已应用增量补丁：${res.path}（+${res.addedLines} / -${res.removedLines} 行 · ${res.appliedCount}/${p.edits.length} 处修改）\n`, 'stdout');
        if (!written.includes(res.path)) written.push(res.path);
      }
      if (res.failedEdits.length > 0) {
        const { absPath } = assertSafeWorkspaceRelativeWrite(ctx.workspacePath, res.path, lockedSet);
        const exists = fs.existsSync(absPath);
        failed.push({
          path: res.path,
          exists,
          diskContent: exists ? fs.readFileSync(absPath, 'utf8') : undefined,
          appliedCount: res.appliedCount,
          totalCount: p.edits.length,
          failedEdits: res.failedEdits,
        });
      }
    }
    if (!failed.length) return null;

    const someApplied = failed.some((f) => f.appliedCount > 0) || written.length > 0;
    const desc = failed.map((f) => `${f.path} (${f.appliedCount}/${f.totalCount} 已应用)`).join(', ');
    ctx.onLog?.(
      someApplied
        ? `⚠ 部分增量补丁未精确匹配（${desc}），已保留已应用修改，正在针对剩余片段自动纠偏 (1/1)...\n`
        : `⚠ 增量补丁未精确匹配磁盘最新源码（${failed.map((f) => f.path).join(', ')}），正在载入目标文件上下文自动纠偏 (1/1)...\n`,
      'stderr'
    );

    const { prompt: retryPrompt } = buildPatchAutoCorrectionPrompt({
      role: ctx.role,
      stageId: ctx.stageId,
      projectName: ctx.projectName,
      slice: ctx.slice,
      repairContext: ctx.repairContext,
      lockedFiles: [...lockedSet],
      failedTargets: failed,
    });

    const pr = await invoke(SYSTEM_PROMPT, retryPrompt, { reasoningEffort: 'none' });
    let healed: StructuredFileResponse = { summary: '', files: [], patches: [] };
    try {
      healed = filterLocked(parseStructuredJson(pr.text), true);
    } catch (e) {
      if (written.length > 0) {
        ctx.onLog?.(`ⓘ 纠偏模型判断剩余失配片段无需再修改，保留已成功应用的 ${written.length} 个文件补丁\n`, 'stdout');
        return { rawText: pr.text, usage: pr.usage, files: [], summary: pr.text.match(/^\s*SUMMARY:\s*(.+)$/im)?.[1]?.trim() || '保留已应用增量补丁' };
      }
      throw e;
    }

    const validFullFiles: { path: string; content: string }[] = [];
    for (const f of healed.files) {
      const err = validateFileWriteIntegrity(ctx.workspacePath, f.path, f.content);
      if (err) {
        if (written.length > 0) {
          ctx.onLog?.(`⚠ 已拦截纠偏全量覆盖（${f.path}）：${err}，保留已应用的增量补丁\n`, 'stderr');
          continue;
        }
        throw new Error(err);
      }
      validFullFiles.push(f);
    }

    const hSet = new Set(validFullFiles.map((f) => normRel(f.path)));
    const hPatches = healed.patches.filter((p) => !hSet.has(normRel(p.path)));
    for (const hp of hPatches) {
      const res = applySearchReplacePatchBestEffort(ctx.workspacePath, hp, lockedSet);
      if (res.appliedCount > 0) {
        ctx.onLog?.(`✎ 已应用纠偏增量补丁：${res.path}（+${res.addedLines} / -${res.removedLines} 行 · ${res.appliedCount}/${hp.edits.length} 处修改）\n`, 'stdout');
        if (!written.includes(res.path)) written.push(res.path);
      }
    }
    if (!validFullFiles.length && !written.length) {
      throw new Error(failed[0]!.failedEdits[0]!.errorMessage);
    }
    return { rawText: pr.text, usage: pr.usage, files: validFullFiles, summary: healed.summary, rootCause: healed.rootCause };
  }
}
