import { execFileSync } from 'node:child_process';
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

function readJsonSafe(p: string): Record<string, unknown> | null {
  try { return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>) : null; }
  catch { return null; }
}

function buildCliReadiness(
  kind: 'claude' | 'codex' | 'gemini',
  bin: string | null,
  getRuntimeConfig?: (id: string) => RunnerRuntimeConfig | null
): CliRunnerReadiness {
  if (!bin) return { available: false, detail: `未检测到 ${kind} CLI` };
  const home = os.homedir();
  if (kind === 'claude') {
    const apiCfg = getRuntimeConfig?.('api-anthropic');
    const apiKey = apiCfg?.enabled && apiCfg.apiKey ? apiCfg.apiKey : process.env.ANTHROPIC_API_KEY;
    const hasCreds = Boolean(apiKey || process.env.CLAUDE_CODE_OAUTH_TOKEN || fs.existsSync(path.join(home, '.claude/.credentials.json')) || fs.existsSync(path.join(home, '.claude.json')));
    if (!hasCreds) return { available: false, detail: '已安装 claude CLI，但未登录（请运行 claude login 或配置 Anthropic API Key）' };
    const settings = readJsonSafe(path.join(home, '.claude/settings.json'));
    const hasHooks = Boolean(settings && typeof settings.hooks === 'object' && settings.hooks && Object.keys(settings.hooks as object).length > 0);
    return {
      available: true,
      detail: hasHooks ? `已就绪 (${bin}) · 检测到用户级 hooks` : `已就绪 (${bin})`,
      extraEnv: apiKey ? { ANTHROPIC_API_KEY: apiKey } : undefined,
    };
  }
  if (kind === 'codex') {
    const apiCfg = getRuntimeConfig?.('api-openai');
    const apiKey = apiCfg?.enabled && apiCfg.apiKey ? apiCfg.apiKey : process.env.OPENAI_API_KEY;
    const hasCreds = Boolean(apiKey || readJsonSafe(path.join(home, '.codex/auth.json')));
    if (!hasCreds) return { available: false, detail: '已安装 codex CLI，但未登录（请运行 codex login 或配置 OpenAI API Key）' };
    return { available: true, detail: `已就绪 (${bin})`, extraEnv: apiKey ? { OPENAI_API_KEY: apiKey } : undefined };
  }
  const apiCfg = getRuntimeConfig?.('api-gemini');
  const apiKey = apiCfg?.enabled && apiCfg.apiKey ? apiCfg.apiKey : (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  const hasCreds = Boolean(apiKey || fs.existsSync(path.join(home, '.gemini/oauth_creds.json')));
  if (!hasCreds) return { available: false, detail: '已安装 gemini CLI，但未登录（请运行 gemini 登录或配置 Gemini API Key）' };
  return { available: true, detail: `已就绪 (${bin})`, extraEnv: apiKey ? { GEMINI_API_KEY: apiKey } : undefined };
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

  get(id: string): AgentRunner {
    const found = this.runners.get(id);
    if (!found) throw new Error(`Unknown runner: ${id}`);
    return found;
  }
}
