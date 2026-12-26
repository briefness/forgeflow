import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { BootedTargetApp, PerformanceMetrics, VerificationCheckItem } from '../runtime-verifier.js';

export interface ExtendedPerformanceMetrics extends PerformanceMetrics {
  p99Ms?: number;
  tier?: 'fast' | 'standard' | 'deep';
  hotKeyErrors?: number;
  rateLimited429Count?: number;
  recoveryMs?: number;
  rssGrowthKb?: number;
  mixedRwP95Ms?: number;
  eventLoopLagP99Ms?: number;
}

const pct = (sorted: number[], p: number) =>
  sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!.toFixed(2)) : 0;

function sampleProcessRssKb(pid?: number): Promise<number | null> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 1500 }, (err, out) => {
      if (err) return resolve(null);
      const val = Number(String(out ?? '').trim());
      resolve(Number.isFinite(val) && val > 0 ? val : null);
    });
  });
}

async function runWave(
  app: BootedTargetApp,
  count: number,
  options: { allowWrites: boolean; targetPath?: string; timeoutMs?: number }
): Promise<{ lats: number[]; errs5xxOrNet: number; count429: number; totalMs: number }> {
  const lats: number[] = [];
  let errs5xxOrNet = 0;
  let count429 = 0;
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      const ts = performance.now();
      try {
        const doWrite = options.allowWrites && i % 5 === 0;
        const url = `${app.baseUrl}${options.targetPath ?? app.collectionPath}`;
        const res = doWrite
          ? await fetch(url, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(app.createPayload(`Perf-${i}`)),
              signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
            })
          : await fetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 5000) });
        if (res.status === 429) count429++;
        else if (res.status === 401 || res.status === 403) { /* auth enforcement is not a server crash/perf error */ }
        else if (res.status >= 500 || (doWrite && !app.isCustomCommand && res.status !== 201 && res.status >= 400)) errs5xxOrNet++;
        else if (!doWrite && !app.isCustomCommand && res.status >= 400) errs5xxOrNet++;
        await res.arrayBuffer().catch(() => {});
      } catch {
        errs5xxOrNet++;
      } finally {
        lats.push(performance.now() - ts);
      }
    })
  );
  return { lats: lats.toSorted((a, b) => a - b), errs5xxOrNet, count429, totalMs: performance.now() - t0 };
}

export async function runAdaptiveStressSuite(
  app: BootedTargetApp,
  opts: { tier: 'fast' | 'standard' | 'deep'; isStaticMockOnly: boolean; p95LimitMs: number; childPid?: number }
): Promise<{ checks: VerificationCheckItem[]; metrics: ExtendedPerformanceMetrics }> {
  const checks: VerificationCheckItem[] = [];
  const allowWrites = !opts.isStaticMockOnly && !app.isCustomCommand;
  const readTarget = opts.isStaticMockOnly ? '/' : app.collectionPath;

  const mkCheck = async (id: string, title: string, fn: () => Promise<{ passed: boolean; detail: string }>) => {
    const t0 = performance.now();
    try { checks.push({ dimension: 'performance_baseline', id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) }); }
    catch (e) { checks.push({ dimension: 'performance_baseline', id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) }); }
  };

  let metrics: ExtendedPerformanceMetrics = {
    concurrency: 30, totalRequests: 0, errorRatePercent: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, rps: 0, tier: opts.tier,
  };

  // Warm up & probe auth/schema capabilities so protected endpoints aren't falsely flagged as perf errors
  await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  let effectiveReadTarget = readTarget;
  try {
    const rProbe = await fetch(`${app.baseUrl}${readTarget}`, { signal: AbortSignal.timeout(4000) });
    if (rProbe.status === 401 || rProbe.status === 403) effectiveReadTarget = app.healthPath;
    await rProbe.arrayBuffer().catch(() => {});
  } catch { /* let wave surface network/crash error */ }

  let effectiveAllowWrites = allowWrites;
  if (effectiveAllowWrites) {
    try {
      const wProbe = await fetch(`${app.baseUrl}${app.collectionPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(app.createPayload('Perf-Probe')),
        signal: AbortSignal.timeout(4000),
      });
      if (wProbe.status < 200 || wProbe.status >= 300) effectiveAllowWrites = false;
      await wProbe.arrayBuffer().catch(() => {});
    } catch {
      effectiveAllowWrites = false;
    }
  }

  // 1. Fast Tier — Burst baseline
  await mkCheck('PERF_CONCURRENT_BURST', `30 并发突发延迟基线 (P95 <= ${opts.p95LimitMs}ms)`, async () => {
    const w = await runWave(app, 30, { allowWrites: effectiveAllowWrites, targetPath: effectiveReadTarget });
    const errorRatePercent = Number(((w.errs5xxOrNet / 30) * 100).toFixed(2));
    metrics = {
      ...metrics, concurrency: 30, totalRequests: 30, errorRatePercent,
      p50Ms: pct(w.lats, 50), p95Ms: pct(w.lats, 95), p99Ms: pct(w.lats, 99), maxMs: pct(w.lats, 100),
      rps: Math.round(30 / Math.max(0.001, w.totalMs / 1000)),
    };
    const crashHint = w.errs5xxOrNet > 0 && app.isAlive && !app.isAlive() ? ` | ${app.getCrashReport?.() ?? '目标服务进程已退出'}` : '';
    return {
      passed: errorRatePercent === 0 && metrics.p95Ms <= opts.p95LimitMs,
      detail: `并发 30 请求：错误率 ${errorRatePercent}% · P50=${metrics.p50Ms}ms · P95=${metrics.p95Ms}ms · P99=${metrics.p99Ms}ms · 吞吐 ${metrics.rps} req/s${crashHint}`,
    };
  });

  // 2. Fast Tier — Hot-key contention (catches SQLITE_BUSY / singleflight breakdown)
  await mkCheck('PERF_HOT_KEY_CONTENTION', '20 并发热点 Key 锁竞争与缓存击穿测试', async () => {
    const w = await runWave(app, 20, { allowWrites: false, targetPath: effectiveReadTarget });
    metrics.hotKeyErrors = w.errs5xxOrNet;
    const crashHint = w.errs5xxOrNet > 0 && app.isAlive && !app.isAlive() ? ` | ${app.getCrashReport?.() ?? '目标服务进程已退出'}` : '';
    return {
      passed: w.errs5xxOrNet === 0,
      detail: w.errs5xxOrNet === 0
        ? `20 路并发击打热点接口 (${effectiveReadTarget}) 零锁死/零 5xx（P95=${pct(w.lats, 95)}ms）`
        : crashHint
          ? `热点争抢失败：目标服务进程已崩溃${crashHint}`
          : `热点争抢出现 ${w.errs5xxOrNet} 次 5xx 或连接超时（疑似 SQLITE_BUSY 或缓存击穿）`,
    };
  });

  if (opts.tier === 'standard' || opts.tier === 'deep') {
    // 3. Standard Tier — Stepped ramp-up & graceful 429 backpressure recovery
    await mkCheck('PERF_STEPPED_RAMP_AND_BACKPRESSURE', '阶梯增压 (15→45→90) 与过载限流自愈测试', async () => {
      let total5xx = 0, total429 = 0;
      const stageP95: string[] = [];
      for (const n of [15, 45, 90]) {
        const w = await runWave(app, n, { allowWrites: false, targetPath: effectiveReadTarget, timeoutMs: 8000 });
        total5xx += w.errs5xxOrNet;
        total429 += w.count429;
        stageP95.push(`${n}c:${pct(w.lats, 95)}ms`);
      }
      const tRec = performance.now();
      const h = await fetch(`${app.baseUrl}${app.healthPath}`, { signal: AbortSignal.timeout(3000) });
      const recoveryMs = Number((performance.now() - tRec).toFixed(2));
      metrics.rateLimited429Count = total429;
      metrics.recoveryMs = recoveryMs;
      const ok = total5xx === 0 && h.status < 500 && recoveryMs <= 1000;
      return {
        passed: ok,
        detail: `阶梯波次 [${stageP95.join(' → ')}] · 429限流 ${total429} · 5xx异常 ${total5xx} · 峰后恢复 ${recoveryMs}ms`,
      };
    });

    // 4. Standard Tier — Fast memory leak slope probe (180 requests across 3 windows)
    await mkCheck('PERF_MEMORY_LEAK_SLOPE', '连续负载快速内存与尾延迟泄漏斜率采样', async () => {
      const rssBefore = await sampleProcessRssKb(opts.childPid);
      const winP95: number[] = [];
      let totalErr = 0;
      for (let i = 0; i < 3; i++) {
        const w = await runWave(app, 60, { allowWrites: false, targetPath: effectiveReadTarget });
        totalErr += w.errs5xxOrNet;
        winP95.push(pct(w.lats, 95));
      }
      const rssAfter = await sampleProcessRssKb(opts.childPid);
      const rssGrowthKb = rssBefore !== null && rssAfter !== null ? Math.max(0, rssAfter - rssBefore) : undefined;
      metrics.rssGrowthKb = rssGrowthKb;
      const latencyBlowup = winP95[2]! > winP95[0]! * 4 + 150;
      const memBlowup = rssGrowthKb !== undefined && rssGrowthKb > 65_536;
      const ok = totalErr === 0 && !latencyBlowup && !memBlowup;
      return {
        passed: ok,
        detail: `3 窗口 P95 [${winP95.map((v) => `${v}ms`).join(' → ')}]${rssGrowthKb !== undefined ? ` · RSS 增长 ${(rssGrowthKb / 1024).toFixed(1)}MB` : ''} · 错误 ${totalErr}`,
      };
    });

    if (!opts.isStaticMockOnly && effectiveAllowWrites) {
      await mkCheck('PERF_MIXED_RW_AND_EVENT_LOOP_LAG', '混合读写并发 (40% 写 / 60% 读) 与事件循环延迟监测', async () => {
        const elDelay = monitorEventLoopDelay({ resolution: 10 });
        elDelay.enable();
        const lats: number[] = [];
        let errs5xx = 0;
        try {
          await Promise.all(Array.from({ length: 25 }, async (_, i) => {
            const isWrite = i % 5 < 2; // 40% write, 60% read
            const ts = performance.now();
            try {
              const res = isWrite
                ? await fetch(`${app.baseUrl}${app.collectionPath}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'idempotency-key': `ff-mixed-${crypto.randomUUID()}` },
                    body: JSON.stringify(app.createPayload(`MixedRW-${i}`)),
                    signal: AbortSignal.timeout(8000),
                  })
                : await fetch(`${app.baseUrl}${effectiveReadTarget}`, { signal: AbortSignal.timeout(8000) });
              if (res.status >= 500) errs5xx++;
              await res.arrayBuffer().catch(() => {});
            } catch {
              errs5xx++;
            } finally {
              lats.push(performance.now() - ts);
            }
          }));
        } finally {
          elDelay.disable();
        }
        const sorted = lats.toSorted((a, b) => a - b);
        const mixedP95 = pct(sorted, 95);
        const lagP99Ms = Number((elDelay.percentile(99) / 1e6).toFixed(2));
        metrics.mixedRwP95Ms = mixedP95;
        metrics.eventLoopLagP99Ms = lagP99Ms;
        const ok = errs5xx === 0 && mixedP95 <= opts.p95LimitMs * 1.5;
        return {
          passed: ok,
          detail: `25 路混合读写 (40% POST / 60% GET)：P95=${mixedP95}ms · ELU/事件循环 P99=${lagP99Ms}ms · 5xx=${errs5xx}`,
        };
      });
    }
  }

  if (opts.tier === 'deep') {
    await mkCheck('PERF_SUSTAINED_SOAK', 'Deep 档位 320 请求多波次长稳浸泡测试', async () => {
      let totalErr = 0, total429 = 0;
      const allLats: number[] = [];
      for (let i = 0; i < 4; i++) {
        const w = await runWave(app, 80, { allowWrites: effectiveAllowWrites, targetPath: effectiveReadTarget, timeoutMs: 8000 });
        totalErr += w.errs5xxOrNet; total429 += w.count429; allLats.push(...w.lats);
      }
      const sorted = allLats.toSorted((a, b) => a - b);
      return {
        passed: totalErr === 0,
        detail: `4×80 波次浸泡完成：5xx/断连 ${totalErr} · 429限流 ${total429} · P95=${pct(sorted, 95)}ms · P99=${pct(sorted, 99)}ms`,
      };
    });
  }

  return { checks, metrics };
}
