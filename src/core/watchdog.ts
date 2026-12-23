import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ForgeFlowDB } from './db.js';
import type { PipelineOrchestrator } from './orchestrator.js';
import { assertSafeResolvedUrl, redactSecrets } from './security.js';
import type { WatchdogProjectStatus } from './types.js';

const WATCHDOG_STATE_FILE = '.pipeline/watchdog-state.json';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;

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

  private loadPersistedStatus(workspacePath: string | null | undefined, productionUrl: string): WatchdogProjectStatus | null {
    if (!workspacePath) return null;
    try {
      const p = path.join(workspacePath, WATCHDOG_STATE_FILE);
      if (!fs.existsSync(p)) return null;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<WatchdogProjectStatus>;
      if (parsed && parsed.productionUrl === productionUrl && typeof parsed.consecutiveFailures === 'number') {
        return {
          projectId: String(parsed.projectId ?? ''),
          productionUrl,
          state: parsed.state === 'healthy' || parsed.state === 'degraded' || parsed.state === 'failing' ? parsed.state : 'unknown',
          consecutiveFailures: Math.max(0, Math.floor(parsed.consecutiveFailures)),
          failureThreshold: this.failureThreshold,
          lastCheckedAt: typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
          lastStatusCode: typeof parsed.lastStatusCode === 'number' ? parsed.lastStatusCode : null,
          lastLatencyMs: typeof parsed.lastLatencyMs === 'number' ? parsed.lastLatencyMs : null,
          lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
        };
      }
    } catch { /* non-fatal */ }
    return null;
  }

  private persistStatus(workspacePath: string | null | undefined, status: WatchdogProjectStatus): void {
    if (!workspacePath || !fs.existsSync(workspacePath)) return;
    try {
      const p = path.join(workspacePath, WATCHDOG_STATE_FILE);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, `${JSON.stringify(status, null, 2)}\n`, 'utf8');
    } catch { /* non-fatal */ }
  }

  getStatus(projectId: string): WatchdogProjectStatus | null {
    const project = this.db.getProject(projectId);
    if (!project?.productionUrl) return null;
    const existing = this.states.get(projectId);
    if (existing && existing.productionUrl === project.productionUrl) {
      return existing;
    }
    const persisted = this.loadPersistedStatus(project.workspacePath, project.productionUrl);
    if (persisted) {
      const hydrated = { ...persisted, projectId };
      this.states.set(projectId, hydrated);
      return hydrated;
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
      let currentUrl = project.productionUrl;
      let res: Response | null = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const label = hop === 0 ? '线上探测地址' : '线上探测重定向地址';
        const safeUrl = await assertSafeResolvedUrl(currentUrl, label);
        const attemptRes = await fetch(safeUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(this.probeTimeoutMs),
        });
        if (REDIRECT_STATUSES.has(attemptRes.status)) {
          const location = attemptRes.headers.get('location');
          if (!location || hop === MAX_REDIRECTS) {
            res = attemptRes;
            break;
          }
          currentUrl = new URL(location, safeUrl).toString();
          continue;
        }
        res = attemptRes;
        break;
      }
      if (!res) throw new Error('探测未获得响应');
      statusCode = res.status;
      ok = res.status >= 200 && res.status < 400;
      if (!ok) {
        const snippet = redactSecrets((await res.text().catch(() => '')).slice(0, 160));
        errorMsg = `HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
      } else {
        const ct = (res.headers.get('content-type') ?? '').toLowerCase();
        if (ct.includes('application/json')) {
          const raw = (await res.text().catch(() => '')).slice(0, 8192);
          try {
            const body = JSON.parse(raw) as { ok?: boolean; status?: string };
            const bodyStatus = String(body?.status ?? '').toLowerCase();
            if (body?.ok === false || ['error', 'unhealthy', 'down', 'failed'].includes(bodyStatus)) {
              ok = false;
              errorMsg = `HTTP ${res.status} 但健康契约异常: ${redactSecrets(raw).slice(0, 160)}`;
            }
          } catch { /* ignore malformed JSON */ }
        }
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
    this.persistStatus(project.workspacePath, nextStatus);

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
