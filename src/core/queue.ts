export interface QueueStatus {
  maxConcurrency: number;
  activeCount: number;
  queuedCount: number;
  activeRunIds: string[];
  queuedRunIds: string[];
}

interface QueuedJob {
  runId: string;
  execute: () => Promise<void>;
  resolve: () => void;
}

/**
 * Bounded concurrency queue for multi-user cloud workloads.
 * Prevents simultaneous team runs from exhausting server CPU/RAM.
 */
export class RunConcurrencyQueue {
  private readonly maxConcurrency: number;
  private readonly active = new Set<string>();
  private readonly pending: QueuedJob[] = [];

  constructor(maxConcurrency?: number) {
    const envVal = Number(process.env.FORGEFLOW_MAX_CONCURRENCY ?? 2);
    this.maxConcurrency = Math.max(1, maxConcurrency ?? (Number.isFinite(envVal) ? envVal : 2));
  }

  enqueue(runId: string, execute: () => Promise<void>): { queued: boolean; promise: Promise<void> } {
    const willQueue = this.active.size >= this.maxConcurrency;
    let resolveOuter!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveOuter = resolve;
    });

    this.pending.push({ runId, execute, resolve: resolveOuter });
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
      const job = this.pending.shift()!;
      this.active.add(job.runId);
      job
        .execute()
        .catch(() => {
          // Error handling is owned by the orchestrator's task wrapper
        })
        .finally(() => {
          this.active.delete(job.runId);
          job.resolve();
          this.drain();
        });
    }
  }
}
