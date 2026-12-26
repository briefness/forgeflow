import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentRunner, RunnerConfigSummary, RunnerInfo, RunnerRuntimeConfig } from './types.js';
import { DirectApiAgentRunner, type LlmConnectivityTestResult, probeOllamaModels } from './api-runner.js';
import { CliAgentRunner, type CliRunnerReadiness } from './cli-runner.js';
import { DeterministicRunner } from './deterministic-runner.js';

export interface RunnerRegistryOptions {
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null;
  autoProbeOllama?: boolean;
}

function detectBinary(bin: string): string | null {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3_000 }).trim();
    return out.split(/\r?\n/)[0]?.trim() || null;
  } catch { return null; }
}

const CLI_AUTH_CACHE_TTL_MS = 15_000;
const claudeAuthCache = new Map<string, { loggedIn: boolean | null; checkedAt: number }>();

function probeClaudeCliLoggedIn(binary: string): boolean | null {
  const now = Date.now();
  const cached = claudeAuthCache.get(binary);
  if (cached && now - cached.checkedAt < CLI_AUTH_CACHE_TTL_MS) return cached.loggedIn;
  let loggedIn: boolean | null = null;
  try {
    const proc = spawnSync(binary, ['auth', 'status'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim();
    const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
    if (s >= 0 && e > s) {
      const parsed = JSON.parse(raw.slice(s, e + 1)) as { loggedIn?: unknown };
      if (typeof parsed.loggedIn === 'boolean') loggedIn = parsed.loggedIn;
    }
  } catch { loggedIn = null; }
  claudeAuthCache.set(binary, { loggedIn, checkedAt: now });
  return loggedIn;
}

function buildCliReadiness(
  kind: 'claude' | 'codex' | 'gemini',
  bin: string | null,
  getRuntimeConfig?: (id: string) => RunnerRuntimeConfig | null
): CliRunnerReadiness {
  if (!bin) return { available: false, detail: `未检测到本地命令：${kind}` };
  if (kind === 'claude') {
    if (process.env.ANTHROPIC_API_KEY?.trim()) return { available: true, detail: `已就绪（环境变量 ANTHROPIC_API_KEY · ${bin}）` };
    const rt = getRuntimeConfig?.('api-anthropic');
    if (rt?.enabled && rt.apiKey?.trim()) {
      return {
        available: true,
        detail: `已就绪（复用控制台配置的 Anthropic API Key · ${bin}）`,
        extraEnv: { ANTHROPIC_API_KEY: rt.apiKey.trim(), ...(rt.baseUrl?.trim() ? { ANTHROPIC_BASE_URL: rt.baseUrl.trim() } : {}) },
      };
    }
    if (probeClaudeCliLoggedIn(bin) === false) {
      return { available: false, detail: '检测到本机 claude 命令但尚未登录（请在终端运行 claude login，或在控制台配置 API Key / 本地 Ollama）' };
    }
    return { available: true, detail: `已登录就绪：${bin}` };
  }
  if (kind === 'codex') {
    if (process.env.OPENAI_API_KEY?.trim()) return { available: true, detail: `已就绪（环境变量 OPENAI_API_KEY · ${bin}）` };
    const rt = getRuntimeConfig?.('api-openai');
    if (rt?.enabled && rt.apiKey?.trim()) {
      return {
        available: true,
        detail: `已就绪（复用控制台配置的 OpenAI 兼容 API Key · ${bin}）`,
        extraEnv: { OPENAI_API_KEY: rt.apiKey.trim(), ...(rt.baseUrl?.trim() ? { OPENAI_BASE_URL: rt.baseUrl.trim() } : {}) },
      };
    }
    if (!fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json'))) {
      return { available: false, detail: '检测到本机 codex 命令但尚未登录（请运行 codex login 或在控制台配置 OpenAI API Key）' };
    }
    return { available: true, detail: `已登录就绪：${bin}` };
  }
  if (process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim()) return { available: true, detail: `已就绪（环境变量 GEMINI_API_KEY · ${bin}）` };
  const rt = getRuntimeConfig?.('api-gemini');
  if (rt?.enabled && rt.apiKey?.trim()) {
    return { available: true, detail: `已就绪（复用控制台配置的 Gemini API Key · ${bin}）`, extraEnv: { GEMINI_API_KEY: rt.apiKey.trim() } };
  }
  const gemDir = path.join(os.homedir(), '.gemini');
  if (!fs.existsSync(path.join(gemDir, 'oauth_creds.json')) && !fs.existsSync(path.join(gemDir, 'google_accounts.json'))) {
    return { available: false, detail: '检测到本机 gemini 命令但尚未登录（请先在终端运行 gemini 登录，或在控制台配置 Gemini API Key）' };
  }
  return { available: true, detail: `已登录就绪：${bin}` };
}

const API_RUNNER_DEFS = [
  { id: 'api-deepseek', name: 'DeepSeek / 硅基流动 API（国内直连）', provider: 'openai' as const, envKey: 'DEEPSEEK_API_KEY', modelEnvKey: 'DEEPSEEK_MODEL', baseUrlEnvKey: 'DEEPSEEK_BASE_URL', defaultModel: 'deepseek-chat', defaultBaseUrl: 'https://api.deepseek.com/v1', requiresApiKey: true },
  { id: 'api-cn', name: '通义千问 / 豆包 / 智谱 GLM / Kimi（国内大模型）', provider: 'openai' as const, envKey: 'DASHSCOPE_API_KEY', modelEnvKey: 'CN_LLM_MODEL', baseUrlEnvKey: 'CN_LLM_BASE_URL', defaultModel: 'qwen-plus', defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', requiresApiKey: true },
  { id: 'api-openai', name: 'OpenAI / OpenRouter API（海外直连）', provider: 'openai' as const, envKey: 'OPENAI_API_KEY', modelEnvKey: 'OPENAI_MODEL', baseUrlEnvKey: 'OPENAI_BASE_URL', defaultModel: 'gpt-4.1', defaultBaseUrl: 'https://api.openai.com/v1', requiresApiKey: true },
  { id: 'api-anthropic', name: 'Anthropic Claude API', provider: 'anthropic' as const, envKey: 'ANTHROPIC_API_KEY', modelEnvKey: 'ANTHROPIC_MODEL', baseUrlEnvKey: 'ANTHROPIC_BASE_URL', defaultModel: 'claude-sonnet-4-5', defaultBaseUrl: 'https://api.anthropic.com/v1', requiresApiKey: true },
  { id: 'api-gemini', name: 'Google Gemini API', provider: 'gemini' as const, envKey: 'GEMINI_API_KEY', modelEnvKey: 'GEMINI_MODEL', baseUrlEnvKey: 'GEMINI_BASE_URL', defaultModel: 'gemini-2.5-pro', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', requiresApiKey: true },
  { id: 'api-ollama', name: 'Local Ollama / vLLM (免 Key)', provider: 'ollama' as const, envKey: 'OLLAMA_API_KEY', modelEnvKey: 'OLLAMA_MODEL', baseUrlEnvKey: 'OLLAMA_BASE_URL', defaultModel: 'qwen2.5-coder:14b', defaultBaseUrl: 'http://127.0.0.1:11434/v1', requiresApiKey: false },
];

export class RunnerRegistry {
  private readonly runners = new Map<string, AgentRunner>();
  private readonly apiRunners = new Map<string, DirectApiAgentRunner>();
  private ollamaDetected = false;
  private ollamaDetectedModels: string[] = [];

  constructor(options?: RunnerRegistryOptions) {
    const getRuntimeConfig = options?.getRuntimeConfig;
    this.register(new DeterministicRunner());

    const claudeBin = detectBinary('claude');
    const codexBin = detectBinary('codex');
    const geminiBin = detectBinary('gemini');

    this.register(new CliAgentRunner({
      id: 'cli-claude', name: 'Claude Code CLI', binary: claudeBin ?? 'claude', available: Boolean(claudeBin),
      checkReadiness: () => buildCliReadiness('claude', claudeBin, getRuntimeConfig),
      buildArgs: (p) => ['-p', p, '--permission-mode', 'acceptEdits', '--safe-mode', '--no-session-persistence'],
    }));
    this.register(new CliAgentRunner({
      id: 'cli-codex', name: 'OpenAI Codex CLI', binary: codexBin ?? 'codex', available: Boolean(codexBin),
      checkReadiness: () => buildCliReadiness('codex', codexBin, getRuntimeConfig),
      buildArgs: (p) => ['exec', '--full-auto', p],
    }));
    this.register(new CliAgentRunner({
      id: 'cli-gemini', name: 'Google Gemini CLI', binary: geminiBin ?? 'gemini', available: Boolean(geminiBin),
      checkReadiness: () => buildCliReadiness('gemini', geminiBin, getRuntimeConfig),
      buildArgs: (p) => ['-p', p, '-y'],
    }));

    for (const def of API_RUNNER_DEFS) {
      this.registerApiRunner(new DirectApiAgentRunner({
        ...def,
        getRuntimeConfig,
        isLocalAvailable: def.provider === 'ollama' ? () => this.ollamaDetected : undefined,
      }));
    }

    if (options?.autoProbeOllama) void this.refreshOllamaStatus();
  }

  private registerApiRunner(runner: DirectApiAgentRunner): void {
    const id = runner.getConfigSummary().runnerId;
    this.apiRunners.set(id, runner);
    this.runners.set(id, runner);
  }

  async refreshOllamaStatus(customBaseUrl?: string | null): Promise<{ reachable: boolean; baseUrl: string; models: string[]; error?: string }> {
    const res = await probeOllamaModels(customBaseUrl);
    this.ollamaDetected = res.reachable;
    this.ollamaDetectedModels = res.models;
    return res;
  }

  getDetectedOllamaModels(): string[] { return [...this.ollamaDetectedModels]; }
  register(runner: AgentRunner): void { this.runners.set(runner.info.id, runner); }
  listInfo(): RunnerInfo[] { return [...this.runners.values()].map((r) => r.info); }
  listConfigurableSummaries(): RunnerConfigSummary[] { return [...this.apiRunners.values()].map((r) => r.getConfigSummary()); }
  isConfigurableRunner(runnerId: string): boolean { return this.apiRunners.has(runnerId); }

  async testApiRunnerConnection(
    runnerId: string,
    override?: { apiKey?: string | null; baseUrl?: string | null; model?: string | null }
  ): Promise<LlmConnectivityTestResult> {
    const runner = this.apiRunners.get(runnerId);
    if (!runner) throw new Error(`不支持在线连通性测试的 Runner: ${runnerId}`);
    return runner.testConnection(override);
  }

  getApiRunner(id: string): DirectApiAgentRunner | null { return this.apiRunners.get(id) ?? null; }

  getTextCompleter(id: string): ((system: string, user: string, signal?: AbortSignal, opts?: { json?: boolean; cwd?: string }) => Promise<string>) | null {
    const api = this.apiRunners.get(id);
    if (api && api.info.available) {
      return (system, user, signal, opts) =>
        opts?.json ? api.completeJson(system, user, signal) : api.completeText(system, user, signal);
    }
    const generic = this.runners.get(id);
    if (generic && generic instanceof CliAgentRunner && generic.info.available) {
      return (system, user, signal, opts) =>
        generic.completeText(`${system}\n\n${user}`, signal, { cwd: opts?.cwd });
    }
    return null;
  }

  get(id: string): AgentRunner {
    const found = this.runners.get(id);
    if (!found) throw new Error(`Unknown runner: ${id}`);
    return found;
  }

  resolveDefaultRunnerId(): string {
    const forced = process.env.FORGEFLOW_DEFAULT_RUNNER_ID?.trim();
    if (forced && this.runners.has(forced)) return forced;
    const list = this.listInfo();
    const pick = list.find((r) => r.kind === 'api' && r.configSource === 'web-ui' && r.available)
      ?? list.find((r) => r.kind !== 'builtin' && r.available)
      ?? list.find((r) => r.id === 'builtin-sandbox')
      ?? list[0];
    return pick?.id ?? 'builtin-sandbox';
  }
}
