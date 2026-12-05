import { execFileSync } from 'node:child_process';
import { DeterministicRunner } from './deterministic-runner.js';
import { CliAgentRunner } from './cli-runner.js';
import { DirectApiAgentRunner } from './api-runner.js';
import type { AgentRunner, RunnerInfo } from './types.js';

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

export class RunnerRegistry {
  private readonly runners = new Map<string, AgentRunner>();

  constructor() {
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

    this.register(
      new DirectApiAgentRunner({
        id: 'api-openai',
        name: 'OpenAI Compatible API',
        provider: 'openai',
        envKey: 'OPENAI_API_KEY',
        model: process.env.OPENAI_MODEL ?? 'gpt-4.1',
      })
    );

    this.register(
      new DirectApiAgentRunner({
        id: 'api-anthropic',
        name: 'Anthropic Messages API',
        provider: 'anthropic',
        envKey: 'ANTHROPIC_API_KEY',
        model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5',
      })
    );

    this.register(
      new DirectApiAgentRunner({
        id: 'api-gemini',
        name: 'Google Gemini API',
        provider: 'gemini',
        envKey: 'GEMINI_API_KEY',
        model: process.env.GEMINI_MODEL ?? 'gemini-2.5-pro',
      })
    );
  }

  register(runner: AgentRunner): void {
    this.runners.set(runner.info.id, runner);
  }

  listInfo(): RunnerInfo[] {
    return [...this.runners.values()].map((r) => r.info);
  }

  get(id: string): AgentRunner {
    const found = this.runners.get(id);
    if (!found) {
      throw new Error(`Unknown runner: ${id}`);
    }
    return found;
  }
}
