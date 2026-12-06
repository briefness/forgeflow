import { performance } from 'node:perf_hooks';
import type { ForgeFlowDB } from './db.js';
import type { PipelineOrchestrator } from './orchestrator.js';
import { assertSafeResolvedUrl, redactSecrets } from './security.js';
import type { WatchdogProjectStatus } from './types.js';

export interface WatchdogOptions {
  intervalMs?: number;
  failureThreshold?: number;
  probeTimeoutMs?: number;
}

/**
 * Post-release synthetic production monitor (Day-2 Operations).
 * Periodically probes projects with `productionUrl` configured; after `failureThreshold`
 * consecutive failures it automatically files a critical incident -> triggers rollback-first
 * and optional AI Auto-Hotfix without flooding duplicate alerts.
 */
export class ProductionWatchdog {
  private readonly states = new Map<string, WatchdogProjectStatus>();
  private readonly intervalMs: number;
  private readonly failureThreshold: number;
  private readonly probeTimeoutMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: ForgeFlowDB,
    private readonly orchestrator: PipelineOrchestrator,
    options?: WatchdogOptions
  ) {
    this.intervalMs = Math.max(
      1000,
      options?.intervalMs ?? (Number(process.env.FORGEFLOW_WATCHDOG_INTERVAL_MS ?? 60_000) || 60_000)
    );
    this.failureThreshold = Math.max(
      1,
      options?.failureThreshold ?? (Number(process.env.FORGEFLOW_WATCHDOG_FAIL_THRESHOLD ?? 3) || 3)
    );
    this.probeTimeoutMs = Math.max(1000, options?.probeTimeoutMs ?? 8_000);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.probeAllMonitoredProjects();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus(projectId: string): WatchdogProjectStatus | null {
    const project = this.db.getProject(projectId);
    if (!project?.productionUrl) return null;
    const existing = this.states.get(projectId);
    if (existing && existing.productionUrl === project.productionUrl) {
      return existing;
    }
    return {
      projectId,
      productionUrl: project.productionUrl,
      state: 'unknown',
      consecutiveFailures: 0,
      failureThreshold: this.failureThreshold,
      lastCheckedAt: null,
      lastStatusCode: null,
      lastLatencyMs: null,
      lastError: null,
    };
  }

  async probeAllMonitoredProjects(): Promise<void> {
    const projects = this.db.listProjects().filter((p) => Boolean(p.productionUrl));
    await Promise.all(projects.map((p) => this.probeProjectNow(p.id).catch(() => null)));
  }

  async probeProjectNow(projectId: string): Promise<WatchdogProjectStatus> {
    const project = this.db.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    if (!project.productionUrl) {
      throw new Error('该项目尚未配置线上探测地址 (productionUrl)');
    }

    const prev = this.getStatus(projectId)!;
    const checkedAt = new Date().toISOString();
    const t0 = performance.now();

    let statusCode: number | null = null;
    let ok = false;
    let errorMsg: string | null = null;

    try {
      const safeUrl = await assertSafeResolvedUrl(project.productionUrl, '线上探测地址');
      const res = await fetch(safeUrl, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      });
      statusCode = res.status;
      ok = res.status >= 200 && res.status < 400;
      if (!ok) {
        const snippet = redactSecrets((await res.text().catch(() => '')).slice(0, 160));
        errorMsg = `HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
      }
    } catch (err) {
      errorMsg =
        err instanceof DOMException && err.name === 'TimeoutError'
          ? `探测超时 (>${this.probeTimeoutMs}ms)`
          : err instanceof Error
            ? err.message
            : String(err);
    }

    const latencyMs = Number((performance.now() - t0).toFixed(2));
    const consecutiveFailures = ok ? 0 : prev.consecutiveFailures + 1;
    const state: WatchdogProjectStatus['state'] = ok
      ? 'healthy'
      : consecutiveFailures >= this.failureThreshold
        ? 'failing'
        : 'degraded';

    const nextStatus: WatchdogProjectStatus = {
      projectId,
      productionUrl: project.productionUrl,
      state,
      consecutiveFailures,
      failureThreshold: this.failureThreshold,
      lastCheckedAt: checkedAt,
      lastStatusCode: statusCode,
      lastLatencyMs: latencyMs,
      lastError: errorMsg,
    };
    this.states.set(projectId, nextStatus);

    if (!ok && consecutiveFailures >= this.failureThreshold) {
      // Storm suppression: avoid duplicating open watchdog incidents for the same outage
      const activeWatchdog = this.db
        .listIncidentsForProject(projectId)
        .find((inc) => inc.source === 'watchdog' && inc.status !== 'resolved');

      if (!activeWatchdog) {
        await this.orchestrator.reportIncident(projectId, {
          source: 'watchdog',
          severity: 'critical',
          title: `线上健康哨兵连续 ${consecutiveFailures} 次探测失败`,
          errorDetail: `探测地址：${project.productionUrl}\n最近状态：${errorMsg ?? 'unknown'}\n延迟：${latencyMs}ms`,
          reportedBy: 'production-watchdog',
        });
      }
    }

    return nextStatus;
  }
}
