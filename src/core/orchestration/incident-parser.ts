/**
 * External Incident Webhook Normalizer & Safe Input Sanitizers
 * (`src/core/orchestration/incident-parser.ts`).
 *
 * Extracted from `src/core/orchestrator.ts` for modular maintainability.
 */
import type { IncidentSeverity, IncidentSource } from '../types.js';

export function parseExternalIncidentPayload(raw: Record<string, unknown>): {
  source: IncidentSource;
  severity: IncidentSeverity;
  title: string;
  errorDetail: string;
  reportedBy: string;
} {
  // 1. Prometheus Alertmanager Webhook format
  if (Array.isArray(raw.alerts) && raw.alerts.length > 0) {
    const first = (raw.alerts[0] ?? {}) as {
      labels?: Record<string, string>;
      annotations?: Record<string, string>;
    };
    const sev = (first.labels?.severity ?? 'critical').toLowerCase();
    return {
      source: 'alertmanager',
      severity: sev === 'warning' || sev === 'medium' ? 'medium' : sev === 'high' ? 'high' : 'critical',
      title:
        first.annotations?.summary ||
        first.labels?.alertname ||
        'Prometheus Alertmanager 生产告警',
      errorDetail:
        first.annotations?.description || JSON.stringify(first.labels ?? raw.alerts[0]),
      reportedBy: 'alertmanager-webhook',
    };
  }

  // 2. Sentry Webhook format
  if (raw.data && typeof raw.data === 'object' && 'issue' in (raw.data as Record<string, unknown>)) {
    const issue = (raw.data as { issue?: Record<string, unknown> }).issue ?? {};
    const level = String(issue.level ?? 'error').toLowerCase();
    return {
      source: 'sentry',
      severity: level === 'fatal' ? 'critical' : level === 'warning' ? 'medium' : 'high',
      title: String(issue.title ?? 'Sentry 线上异常事件'),
      errorDetail: String(issue.culprit ?? issue.permalink ?? JSON.stringify(issue).slice(0, 800)),
      reportedBy: 'sentry-webhook',
    };
  }

  // 3. Direct ForgeFlow / Manual / Generic Webhook format
  const rawSource = String(raw.source ?? 'manual');
  const source: IncidentSource = ['watchdog', 'sentry', 'alertmanager', 'webhook', 'manual'].includes(
    rawSource
  )
    ? (rawSource as IncidentSource)
    : 'webhook';
  const rawSev = String(raw.severity ?? 'high').toLowerCase();
  const severity: IncidentSeverity = ['critical', 'high', 'medium'].includes(rawSev)
    ? (rawSev as IncidentSeverity)
    : 'high';
  const title = String(raw.title ?? '').trim();
  const errorDetail = String(raw.errorDetail ?? raw.message ?? '').trim();
  if (!title) {
    throw new Error('事故标题不能为空');
  }
  return {
    source,
    severity,
    title,
    errorDetail: errorDetail || title,
    reportedBy: String(raw.reportedBy ?? 'human-operator'),
  };
}

export function sanitizeStartCommand(raw: string): string {
  const clean = raw.trim();
  if (/[\r\n\0]/.test(clean) || clean.length > 400) {
    throw new Error('自定义启动命令 (appStartCommand) 不合法（禁止换行/空字节且长度 <= 400）');
  }
  return clean;
}

export function sanitizeHealthPath(raw: string): string {
  const clean = raw.trim();
  if (!clean.startsWith('/') || /[\s\r\n\0]/.test(clean) || clean.includes('..')) {
    throw new Error('自定义健康检查路径 (appHealthPath) 必须以 "/" 开头且不含空白或路径穿越');
  }
  return clean;
}

const ALLOWED_SCREENSHOT_RE =
  /^(?:web-desktop-screenshot|web-mobile-screenshot|mobile-device-screenshot|design-prototype-preview|(?:scenario|failure)-[a-zA-Z0-9_-]{1,64})\.png$/;

export function isAllowedScreenshotName(name: string): boolean {
  return ALLOWED_SCREENSHOT_RE.test(name);
}
