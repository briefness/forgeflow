import { execFileSync } from 'node:child_process';
import { DeterministicRunner } from './deterministic-runner.js';
import { CliAgentRunner } from './cli-runner.js';
import { DirectApiAgentRunner, probeOllamaModels } from './api-runner.js';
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
        buildArgs: (prompt) => ['-p', prompt, '--permission-mode', 'acceptEdits'],
      })
    );

    const codexBin = detectBinary('codex');
    this.register(
      new CliAgentRunner({
        id: 'cli-codex',
        name: 'OpenAI Codex CLI',
        binary: codexBin ?? 'codex',
        available: Boolean(codexBin),
        buildArgs: (prompt) => ['exec', prompt],
      })
    );

    const geminiBin = detectBinary('gemini');
    this.register(
      new CliAgentRunner({
        id: 'cli-gemini',
        name: 'Google Gemini CLI',
        binary: geminiBin ?? 'gemini',
        available: Boolean(geminiBin),
        buildArgs: (prompt) => ['-p', prompt, '-y'],
      })
    );

    this.registerApiRunner(
      new DirectApiAgentRunner({
        id: 'api-openai',
        name: 'OpenAI / DeepSeek / OpenRouter API',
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

  get(id: string): AgentRunner {
    const found = this.runners.get(id);
    if (!found) {
      throw new Error(`Unknown runner: ${id}`);
    }
    return found;
  }
}
