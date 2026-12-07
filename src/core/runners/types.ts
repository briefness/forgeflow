import type { GateLayer, RunnerKind, StageId, TaskSlice } from '../types.js';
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
  workspacePath: string;
  humanFeedback?: string | null;
  visualCritique?: string | null;
  slice?: TaskSlice;
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  repairContext?: {
    attemptNo: number;
    gateLayer: GateLayer;
    errorFingerprint: string;
    errorOutput: string;
    lockedTestFiles: string[];
    strategyInstruction?: string;
    previousAttemptsDigest?: string;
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
}

export interface AgentRunner {
  readonly info: RunnerInfo;
  runTask(ctx: AgentTaskContext): Promise<AgentTaskResult>;
}
