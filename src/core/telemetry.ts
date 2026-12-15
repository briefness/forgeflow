/**
 * Zero-Dependency OpenTelemetry (OTLP/JSON) & Prometheus Metrics Instrumentation
 * (`src/core/telemetry.ts`).
 *
 * - Records W3C TraceContext spans (`traceId`, `spanId`, `attributes`, `durationMs`)
 * - Automatically exports spans asynchronously to `OTEL_EXPORTER_OTLP_ENDPOINT` when configured
 * - Exposes a Prometheus text-format scrape payload for `/api/metrics`
 */
import crypto from 'node:crypto';
import { resolveControlPlaneStorageConfig } from './storage-port.js';

export interface TelemetrySpanRecord {
  traceId: string;
  spanId: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  durationMs: number;
  status: 'ok' | 'error';
  attributes: Record<string, string | number | boolean>;
}

const MAX_RETAINED_SPANS = 200;
const recentSpans: TelemetrySpanRecord[] = [];
const counters = new Map<string, number>();
const stageDurationSums = new Map<string, { sumMs: number; count: number }>();

export function incrementMetric(name: string, delta = 1): void {
  counters.set(name, (counters.get(name) ?? 0) + delta);
}

export function startTelemetrySpan(
  name: string,
  attributes: Record<string, string | number | boolean> = {}
): {
  traceId: string;
  spanId: string;
  end: (status?: 'ok' | 'error', extraAttrs?: Record<string, string | number | boolean>) => TelemetrySpanRecord;
} {
  const traceId = crypto.randomBytes(16).toString('hex');
  const spanId = crypto.randomBytes(8).toString('hex');
  const startMs = Date.now();
  const startPerf = performance.now();

  return {
    traceId,
    spanId,
    end(status = 'ok', extraAttrs = {}): TelemetrySpanRecord {
      const durationMs = Number((performance.now() - startPerf).toFixed(2));
      const endMs = Math.max(startMs, Date.now());
      const record: TelemetrySpanRecord = {
        traceId,
        spanId,
        name,
        startTimeUnixNano: `${BigInt(startMs) * 1_000_000n}`,
        endTimeUnixNano: `${BigInt(endMs) * 1_000_000n}`,
        durationMs,
        status,
        attributes: { ...attributes, ...extraAttrs },
      };
      recentSpans.push(record);
      if (recentSpans.length > MAX_RETAINED_SPANS) recentSpans.shift();

      incrementMetric('forgeflow_spans_recorded_total', 1);
      if (status === 'error') incrementMetric('forgeflow_span_errors_total', 1);
      const bucket = stageDurationSums.get(name) ?? { sumMs: 0, count: 0 };
      bucket.sumMs += durationMs;
      bucket.count += 1;
      stageDurationSums.set(name, bucket);

      const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
      if (otlpEndpoint && /^https?:\/\//i.test(otlpEndpoint)) {
        void exportSpanToOtlp(otlpEndpoint, record);
      }
      return record;
    },
  };
}

async function exportSpanToOtlp(endpoint: string, span: TelemetrySpanRecord): Promise<void> {
  const url = endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/+$/, '')}/v1/traces`;
  const payload = {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'forgeflow-control-plane' } }],
        },
        scopeSpans: [
          {
            scope: { name: 'forgeflow.telemetry', version: '1.0.0' },
            spans: [
              {
                traceId: span.traceId,
                spanId: span.spanId,
                name: span.name,
                kind: 1,
                startTimeUnixNano: span.startTimeUnixNano,
                endTimeUnixNano: span.endTimeUnixNano,
                attributes: Object.entries(span.attributes).map(([key, val]) => ({
                  key,
                  value:
                    typeof val === 'number'
                      ? { doubleValue: val }
                      : typeof val === 'boolean'
                        ? { boolValue: val }
                        : { stringValue: String(val) },
                })),
                status: { code: span.status === 'ok' ? 1 : 2 },
              },
            ],
          },
        ],
      },
    ],
  };
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Telemetry export is strictly best-effort and never blocks pipeline execution
  }
}

export function listRecentTelemetrySpans(): TelemetrySpanRecord[] {
  return [...recentSpans];
}

export function formatPrometheusMetrics(): string {
  const storage = resolveControlPlaneStorageConfig();
  const mem = process.memoryUsage();
  const lines: string[] = [
    '# HELP forgeflow_process_uptime_seconds Control-plane process uptime in seconds',
    '# TYPE forgeflow_process_uptime_seconds gauge',
    `forgeflow_process_uptime_seconds ${process.uptime().toFixed(2)}`,
    '# HELP forgeflow_memory_rss_bytes Resident set size memory in bytes',
    '# TYPE forgeflow_memory_rss_bytes gauge',
    `forgeflow_memory_rss_bytes ${mem.rss}`,
    '# HELP forgeflow_storage_driver Active control-plane storage driver info',
    '# TYPE forgeflow_storage_driver gauge',
    `forgeflow_storage_driver{driver="${storage.driver}"} 1`,
  ];

  for (const [k, v] of counters.entries()) {
    const safeName = k.replace(/[^a-zA-Z0-9_:]/g, '_');
    lines.push(`# TYPE ${safeName} counter`, `${safeName} ${v}`);
  }
  for (const [spanName, stats] of stageDurationSums.entries()) {
    const label = spanName.replace(/"/g, '\\"');
    lines.push(
      `forgeflow_span_duration_ms_sum{span="${label}"} ${stats.sumMs.toFixed(2)}`,
      `forgeflow_span_duration_ms_count{span="${label}"} ${stats.count}`
    );
  }
  return `${lines.join('\n')}\n`;
}
