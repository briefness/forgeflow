import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeterministicRunner } from './deterministic-runner.js';
import { CliAgentRunner, type CliRunnerReadiness } from './cli-runner.js';
import {
  DirectApiAgentRunner,
  probeOllamaModels,
  type LlmConnectivityTestResult,
} from './api-runner.js';
import type {
  AgentRunner,
  RunnerConfigSummary,
  RunnerInfo,
  RunnerRuntimeConfig,
} from './types.js';

function detectBinary(name: string): string | null {
  try {
    const out = execFileSync('which', [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

const CLI_AUTH_CACHE_TTL_MS = 15_000;
const claudeAuthCache = new Map<string, { loggedIn: boolean | null; checkedAt: number }>();

function probeClaudeCliLoggedIn(binary: string): boolean | null {
  const now = Date.now();
  const cached = claudeAuthCache.get(binary);
  if (cached && now - cached.checkedAt < CLI_AUTH_CACHE_TTL_MS) {
    return cached.loggedIn;
  }
  let loggedIn: boolean | null = null;
  try {
    // Note: `claude auth status` exits with code 1 when loggedIn=false while still writing JSON to stdout!
    const proc = spawnSync(binary, ['auth', 'status'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const raw = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as { loggedIn?: unknown };
      if (typeof parsed.loggedIn === 'boolean') {
        loggedIn = parsed.loggedIn;
      }
    }
  } catch {
    loggedIn = null;
  }
  claudeAuthCache.set(binary, { loggedIn, checkedAt: now });
  return loggedIn;
}

function buildClaudeCliReadiness(
  claudeBin: string | null,
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null
): CliRunnerReadiness {
  if (!claudeBin) {
    return { available: false, detail: '未检测到本地命令：claude' };
  }
  const envKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (envKey) {
    return {
      available: true,
      detail: `已就绪（环境变量 ANTHROPIC_API_KEY · ${claudeBin}）`,
    };
  }
  const rtAnthropic = getRuntimeConfig?.('api-anthropic');
  if (rtAnthropic && rtAnthropic.enabled && rtAnthropic.apiKey?.trim()) {
    const extraEnv: Record<string, string> = {
      ANTHROPIC_API_KEY: rtAnthropic.apiKey.trim(),
    };
    if (rtAnthropic.baseUrl?.trim()) {
      extraEnv.ANTHROPIC_BASE_URL = rtAnthropic.baseUrl.trim();
    }
    return {
      available: true,
      detail: `已就绪（复用控制台配置的 Anthropic API Key · ${claudeBin}）`,
      extraEnv,
    };
  }
  const loggedIn = probeClaudeCliLoggedIn(claudeBin);
  if (loggedIn === false) {
    return {
      available: false,
      detail:
        '检测到本机 claude 命令但尚未登录（请在终端运行 claude login，或在控制台配置 API Key / 本地 Ollama）',
    };
  }
  return {
    available: true,
    detail: `已登录就绪：${claudeBin}`,
  };
}

function buildCodexCliReadiness(
  codexBin: string | null,
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null
): CliRunnerReadiness {
  if (!codexBin) {
    return { available: false, detail: '未检测到本地命令：codex' };
  }
  if (process.env.OPENAI_API_KEY?.trim()) {
    return { available: true, detail: `已就绪（环境变量 OPENAI_API_KEY · ${codexBin}）` };
  }
  const rtOpenai = getRuntimeConfig?.('api-openai');
  if (rtOpenai && rtOpenai.enabled && rtOpenai.apiKey?.trim()) {
    const extraEnv: Record<string, string> = {
      OPENAI_API_KEY: rtOpenai.apiKey.trim(),
    };
    if (rtOpenai.baseUrl?.trim()) {
      extraEnv.OPENAI_BASE_URL = rtOpenai.baseUrl.trim();
    }
    return {
      available: true,
      detail: `已就绪（复用控制台配置的 OpenAI 兼容 API Key · ${codexBin}）`,
      extraEnv,
    };
  }
  const hasAuthFile = fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json'));
  if (!hasAuthFile) {
    return {
      available: false,
      detail: '检测到本机 codex 命令但尚未登录（请运行 codex login 或在控制台配置 OpenAI API Key）',
    };
  }
  return { available: true, detail: `已登录就绪：${codexBin}` };
}

function buildGeminiCliReadiness(
  geminiBin: string | null,
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null
): CliRunnerReadiness {
  if (!geminiBin) {
    return { available: false, detail: '未检测到本地命令：gemini' };
  }
  if (process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim()) {
    return { available: true, detail: `已就绪（环境变量 GEMINI_API_KEY · ${geminiBin}）` };
  }
  const rtGemini = getRuntimeConfig?.('api-gemini');
  if (rtGemini && rtGemini.enabled && rtGemini.apiKey?.trim()) {
    return {
      available: true,
      detail: `已就绪（复用控制台配置的 Gemini API Key · ${geminiBin}）`,
      extraEnv: { GEMINI_API_KEY: rtGemini.apiKey.trim() },
    };
  }
  const geminiDir = path.join(os.homedir(), '.gemini');
  const hasOauth =
    fs.existsSync(path.join(geminiDir, 'oauth_creds.json')) ||
    fs.existsSync(path.join(geminiDir, 'google_accounts.json'));
  if (!hasOauth) {
    return {
      available: false,
      detail: '检测到本机 gemini 命令但尚未登录（请先在终端运行 gemini 登录，或在控制台配置 Gemini API Key）',
    };
  }
  return { available: true, detail: `已登录就绪：${geminiBin}` };
}

export interface RunnerRegistryOptions {
  getRuntimeConfig?: (runnerId: string) => RunnerRuntimeConfig | null;
  autoProbeOllama?: boolean;
}

export class RunnerRegistry {
  private readonly runners = new Map<string, AgentRunner>();
  private readonly apiRunners = new Map<string, DirectApiAgentRunner>();
  private ollamaDetected = false;
  private ollamaDetectedModels: string[] = [];

  constructor(options?: RunnerRegistryOptions) {
    const getRuntimeConfig = options?.getRuntimeConfig;

    this.register(new DeterministicRunner());

    const claudeBin = detectBinary('claude');
    this.register(
      new CliAgentRunner({
        id: 'cli-claude',
        name: 'Claude Code CLI',
        binary: claudeBin ?? 'claude',
        available: Boolean(claudeBin),
        checkReadiness: () => buildClaudeCliReadiness(claudeBin, getRuntimeConfig),
        buildArgs: (prompt) => [
          '-p',
          prompt,
          '--permission-mode',
          'acceptEdits',
          '--safe-mode',
          '--no-session-persistence',
        ],
      })
    );

    const codexBin = detectBinary('codex');
    this.register(
      new CliAgentRunner({
        id: 'cli-codex',
        name: 'OpenAI Codex CLI',
        binary: codexBin ?? 'codex',
        available: Boolean(codexBin),
        checkReadiness: () => buildCodexCliReadiness(codexBin, getRuntimeConfig),
        buildArgs: (prompt) => ['exec', '--full-auto', prompt],
      })
    );

    const geminiBin = detectBinary('gemini');
    this.register(
      new CliAgentRunner({
        id: 'cli-gemini',
        name: 'Google Gemini CLI',
        binary: geminiBin ?? 'gemini',
        available: Boolean(geminiBin),
        checkReadiness: () => buildGeminiCliReadiness(geminiBin, getRuntimeConfig),
        buildArgs: (prompt) => ['-p', prompt, '-y'],
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-deepseek',
        name: 'DeepSeek / 硅基流动 API（国内直连）',
        provider: 'openai',
        envKey: 'DEEPSEEK_API_KEY',
        modelEnvKey: 'DEEPSEEK_MODEL',
        baseUrlEnvKey: 'DEEPSEEK_BASE_URL',
        defaultModel: 'deepseek-chat',
        defaultBaseUrl: 'https://api.deepseek.com/v1',
        getRuntimeConfig,
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-cn',
        name: '通义千问 / 豆包 / 智谱 GLM / Kimi（国内大模型）',
        provider: 'openai',
        envKey: 'DASHSCOPE_API_KEY',
        modelEnvKey: 'CN_LLM_MODEL',
        baseUrlEnvKey: 'CN_LLM_BASE_URL',
        defaultModel: 'qwen-plus',
        defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        getRuntimeConfig,
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-openai',
        name: 'OpenAI / OpenRouter API（海外直连）',
        provider: 'openai',
        envKey: 'OPENAI_API_KEY',
        modelEnvKey: 'OPENAI_MODEL',
        baseUrlEnvKey: 'OPENAI_BASE_URL',
        defaultModel: 'gpt-4.1',
        defaultBaseUrl: 'https://api.openai.com/v1',
        getRuntimeConfig,
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-anthropic',
        name: 'Anthropic Claude API',
        provider: 'anthropic',
        envKey: 'ANTHROPIC_API_KEY',
        modelEnvKey: 'ANTHROPIC_MODEL',
        baseUrlEnvKey: 'ANTHROPIC_BASE_URL',
        defaultModel: 'claude-sonnet-4-5',
        defaultBaseUrl: 'https://api.anthropic.com/v1',
        getRuntimeConfig,
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-gemini',
        name: 'Google Gemini API',
        provider: 'gemini',
        envKey: 'GEMINI_API_KEY',
        modelEnvKey: 'GEMINI_MODEL',
        baseUrlEnvKey: 'GEMINI_BASE_URL',
        defaultModel: 'gemini-2.5-pro',
        defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        getRuntimeConfig,
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-ollama',
        name: 'Local Ollama / vLLM (免 Key)',
        provider: 'ollama',
        envKey: 'OLLAMA_API_KEY',
        modelEnvKey: 'OLLAMA_MODEL',
        baseUrlEnvKey: 'OLLAMA_BASE_URL',
        defaultModel: 'qwen2.5-coder:14b',
        defaultBaseUrl: 'http://127.0.0.1:11434/v1',
        requiresApiKey: false,
        getRuntimeConfig,
        isLocalAvailable: () => this.ollamaDetected,
      })
    );

    if (options?.autoProbeOllama) {
      void this.refreshOllamaStatus();
    }
  }

  private registerApiRunner(runner: DirectApiAgentRunner): void {
    this.apiRunners.set(runner.getConfigSummary().runnerId, runner);
    this.runners.set(runner.getConfigSummary().runnerId, runner);
  }

  async refreshOllamaStatus(customBaseUrl?: string | null): Promise<{
    reachable: boolean;
    baseUrl: string;
    models: string[];
    error?: string;
  }> {
    const res = await probeOllamaModels(customBaseUrl);
    this.ollamaDetected = res.reachable;
    this.ollamaDetectedModels = res.models;
    return res;
  }

  getDetectedOllamaModels(): string[] {
    return [...this.ollamaDetectedModels];
  }

  register(runner: AgentRunner): void {
    this.runners.set(runner.info.id, runner);
  }

  listInfo(): RunnerInfo[] {
    return [...this.runners.values()].map((r) => r.info);
  }

  listConfigurableSummaries(): RunnerConfigSummary[] {
    return [...this.apiRunners.values()].map((r) => r.getConfigSummary());
  }

  isConfigurableRunner(runnerId: string): boolean {
    return this.apiRunners.has(runnerId);
  }

  async testApiRunnerConnection(
    runnerId: string,
    override?: { apiKey?: string | null; baseUrl?: string | null; model?: string | null }
  ): Promise<LlmConnectivityTestResult> {
    const runner = this.apiRunners.get(runnerId);
    if (!runner) {
      throw new Error(`不支持在线连通性测试的 Runner: ${runnerId}`);
    }
    return runner.testConnection(override);
  }

  get(id: string): AgentRunner {
    const found = this.runners.get(id);
    if (!found) {
      throw new Error(`Unknown runner: ${id}`);
    }
    return found;
  }
}
