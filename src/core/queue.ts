export interface QueueStatus {
  maxConcurrency: number;
  activeCount: number;
  queuedCount: number;
  activeRunIds: string[];
  queuedRunIds: string[];
}

interface QueuedJob {
  runId: string;
  projectId: string;
  execute: () => Promise<void>;
  resolve: () => void;
}

/**
 * Bounded concurrency queue for multi-user cloud workloads with per-project mutex serialization.
 * Prevents simultaneous team runs from exhausting server CPU/RAM AND guarantees two runs of the
 * same project never mutate the shared workspace directory concurrently.
 */
export class RunConcurrencyQueue {
  private readonly maxConcurrency: number;
  private readonly active = new Set<string>();
  private readonly activeProjects = new Set<string>();
  private readonly pending: QueuedJob[] = [];

  constructor(maxConcurrency?: number) {
    const envVal = Number(process.env.FORGEFLOW_MAX_CONCURRENCY ?? 2);
    this.maxConcurrency = Math.max(1, maxConcurrency ?? (Number.isFinite(envVal) ? envVal : 2));
  }

  enqueue(
    runId: string,
    execute: () => Promise<void>,
    projectId = runId
  ): { queued: boolean; promise: Promise<void> } {
    const willQueue =
      this.active.size >= this.maxConcurrency || this.activeProjects.has(projectId);
    let resolveOuter!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveOuter = resolve;
    });

    this.pending.push({ runId, projectId, execute, resolve: resolveOuter });
    this.drain();
    return { queued: willQueue, promise };
  }

  removeQueued(runId: string): boolean {
    const idx = this.pending.findIndex((j) => j.runId === runId);
    if (idx < 0) return false;
    const [job] = this.pending.splice(idx, 1);
    job?.resolve();
    return true;
  }

  getStatus(): QueueStatus {
    return {
      maxConcurrency: this.maxConcurrency,
      activeCount: this.active.size,
      queuedCount: this.pending.length,
      activeRunIds: [...this.active],
      queuedRunIds: this.pending.map((p) => p.runId),
    };
  }

  private drain(): void {
    while (this.active.size < this.maxConcurrency && this.pending.length > 0) {
      const nextIdx = this.pending.findIndex((j) => !this.activeProjects.has(j.projectId));
      if (nextIdx < 0) break;
      const [job] = this.pending.splice(nextIdx, 1);
      if (!job) break;
      this.active.add(job.runId);
      this.activeProjects.add(job.projectId);
      job
        .execute()
        .catch(() => {
          // Error handling is owned by the orchestrator's task wrapper
        })
        .finally(() => {
          this.active.delete(job.runId);
          this.activeProjects.delete(job.projectId);
          job.resolve();
          this.drain();
        });
    }
  }
}
