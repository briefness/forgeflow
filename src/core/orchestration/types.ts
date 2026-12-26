import fs from 'node:fs';
import path from 'node:path';
import type { LoopGuardVerdict } from '../anti-loop.js';
import type { ForgeFlowDB } from '../db.js';
import type { TestLockManifest } from '../git.js';
import type { MigrationFinding } from '../migration-guard.js';
import type { NotificationPayload } from '../notifier.js';
import type { StackProfile } from '../profiles/types.js';
import type { RunConcurrencyQueue } from '../queue.js';
import type { RunnerRegistry } from '../runners/registry.js';
import type { AgentTaskContext, AgentTaskResult } from '../runners/types.js';
import type {
  GateLayer,
  PipelineStreamEvent,
  ProjectRecord,
  RunDetail,
  RunRecord,
  StageId,
  TaskSlice,
} from '../types.js';
import type { resolveEffectiveCommands } from '../brownfield.js';

export const TERMINAL_STOP_VERDICTS = new Set<LoopGuardVerdict>([
  'stop_no_op',
  'stop_duplicate_error',
  'stop_oscillation',
  'stop_blast_radius',
  'stop_stagnation',
]);

export interface S4Progress {
  runId: string;
  iterationNo: number;
  draftedSlices: string[];
  verifiedSlices: string[];
  fullGateVerified?: boolean;
}

export interface GateFailureInfo {
  layer: GateLayer;
  output: string;
  command?: string;
  destructiveSqlFindings?: MigrationFinding[];
}

export interface StageOutcome {
  summary: string;
  artifacts: string[];
  pausedForGate?: boolean;
}

export interface BrownfieldExecContext {
  isBrownfield: boolean;
  changedFilesOnly: string[] | null;
  commands: ReturnType<typeof resolveEffectiveCommands>;
}

export function readJsonFileSafe<T>(ws: string, rel: string): T | null {
  const abs = path.join(ws, rel);
  if (!fs.existsSync(abs)) return null;
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as T;
  } catch {
    return null;
  }
}

export interface OrchestratorHost {
  readonly db: ForgeFlowDB;
  readonly runners: RunnerRegistry;
  readonly queue: RunConcurrencyQueue;
  requireRunAndProject(runId: string): { run: RunRecord; project: ProjectRecord };
  resolveProjectProfile(project: ProjectRecord): StackProfile;
  resolveBrownfieldContext(project: ProjectRecord, profile: StackProfile): BrownfieldExecContext;
  invokeRunner(
    project: ProjectRecord,
    run: RunRecord,
    ctx: Omit<AgentTaskContext, 'iterationNo' | 'changeRequest' | 'onLog'>
  ): Promise<AgentTaskResult>;
  runProfileCommand(
    project: ProjectRecord,
    run: RunRecord,
    stageId: StageId,
    label: string,
    command: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; output: string }>;
  assertRequiredFiles(ws: string, rels: string[], ctx?: { runnerId?: string; rawOutput?: string }): void;
  loadTaskSlices(ws: string): TaskSlice[];
  loadTestLock(ws: string): TestLockManifest;
  recordAudit(
    run: RunRecord,
    eventType: string,
    stageId: StageId | null,
    actor: string,
    message: string,
    payload: Record<string, unknown>,
    workspacePath?: string
  ): void;
  pauseAtGate(run: RunRecord, stageId: StageId, gateKey: string, title: string, description: string): void;
  notify(run: RunRecord, event: NotificationPayload['event'], title: string, summary: string): Promise<void>;
  emitStream(type: PipelineStreamEvent['type'], projectId: string, runId: string, data: Record<string, unknown>): void;
  invalidateWorkspaceView(ws: string): void;
  flushRunLogWrites(runId: string): Promise<void>;
  appendLiveLog(run: RunRecord, stageId: StageId, source: string, stream: 'stdout' | 'stderr', rawText: string, workspacePath?: string): void;
  startRun(projectId: string, options?: { changeRequest?: string | null; triggeredBy?: string }): RunRecord;
  getRunDetail(runId: string): RunDetail | null;
  exportRunReportMarkdown(runId: string): string;
}
