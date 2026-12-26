import type { GateLayer, RunnerKind, StackPreferences, StageId, TaskSlice } from '../types.js';
import type { StackProfile } from '../profiles/types.js';

export type AgentRole =
  | 'product-analyst'
  | 'solution-architect'
  | 'creative-director'
  | 'qa-engineer'
  | 'fullstack-coder'
  | 'repair-engineer'
  | 'code-reviewer'
  | 'release-verifier';

export interface AgentTaskContext {
  role: AgentRole;
  stageId: StageId;
  projectName: string;
  slug: string;
  requirement: string;
  changeRequest?: string | null;
  iterationNo: number;
  profile: StackProfile;
  stackPreferences?: StackPreferences | null;
  designCreativity?: number;
  ideationCandidate?: import('../design/ideation-sampler.js').IdeationCandidate | null;
  tastePromptBlock?: string | null;
  inspirationAnchorBlock?: string | null;
  generatedAssetPaths?: string[];
  workspacePath: string;
  runnerOverrideId?: string | null;
  modelOverride?: string | null;
  humanFeedback?: string | null;
  visualCritique?: string | null;
  slice?: TaskSlice;
  lockedTestFiles?: string[];
  allowedWritePaths?: string[];
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  repairContext?: {
    attemptNo: number;
    roundLabel?: string;
    gateLayer: GateLayer;
    errorFingerprint: string;
    errorOutput: string;
    lockedTestFiles: string[];
    strategyInstruction?: string;
    previousAttemptsDigest?: string;
    maxFilesBudget?: number;
    maxLinesBudget?: number;
    gateCommand?: string;
  };
}

export interface AgentUsageMetrics {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface AgentTaskResult {
  summary: string;
  rootCause?: string;
  filesWritten: string[];
  skippedReadonlyFiles?: string[];
  lockedConstraintReason?: string;
  rawOutput: string;
  usage?: AgentUsageMetrics;
}

export interface RunnerInfo {
  id: string;
  name: string;
  kind: RunnerKind;
  available: boolean;
  description: string;
  detail: string;
  configurable?: boolean;
  requiresApiKey?: boolean;
  activeModel?: string;
  activeBaseUrl?: string | null;
  configSource?: 'web-ui' | 'env' | 'auto-detected' | 'none';
}

export interface RunnerRuntimeConfig {
  runnerId: string;
  apiKey: string | null;
  baseUrl: string | null;
  model: string | null;
  enabled: boolean;
  updatedAt: string;
}

export interface RunnerConfigSummary {
  runnerId: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  requiresApiKey: boolean;
  hasApiKey: boolean;
  maskedKeyHint: string | null;
  baseUrl: string | null;
  defaultBaseUrl: string;
  model: string;
  defaultModel: string;
  enabled: boolean;
  available: boolean;
  source: 'web-ui' | 'env' | 'auto-detected' | 'none';
  updatedAt: string | null;
}

export interface AgentRunner {
  readonly info: RunnerInfo;
  runTask(ctx: AgentTaskContext): Promise<AgentTaskResult>;
}
