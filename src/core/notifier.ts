import crypto from 'node:crypto';
import { assertSafeResolvedUrl, redactSecrets } from './security.js';

export interface NotificationPayload {
  event:
    | 'run_completed'
    | 'gate_paused'
    | 'rollback_executed'
    | 'run_failed'
    | 'loop_stopped'
    | 'incident_opened'
    | 'hotfix_started';
  projectName: string;
  projectId: string;
  runId: string;
  iterationNo: number;
  title: string;
  summary: string;
  timestamp: string;
}

/**
 * Dispatches unattended cloud alerts to Feishu, Slack, or any generic JSON Webhook.
 * Automatically signs payload with HMAC-SHA256 when FORGEFLOW_WEBHOOK_SECRET is configured.
 */
export async function sendWebhookNotification(
  webhookUrl: string | null | undefined,
  payload: NotificationPayload
): Promise<{ sent: boolean; status?: number; error?: string }> {
  const url = webhookUrl?.trim() || process.env.FORGEFLOW_DEFAULT_WEBHOOK_URL?.trim();
  if (!url) return { sent: false };

  const safeTitle = redactSecrets(payload.title);
  const safeSummary = redactSecrets(payload.summary);

  let bodyObj: Record<string, unknown>;
  if (url.includes('open.feishu.cn') || url.includes('open.larksuite.com')) {
    // Feishu / Lark Bot webhook format
    bodyObj = {
      msg_type: 'text',
      content: {
        text: `[ForgeFlow · ${payload.projectName} v${payload.iterationNo}] ${safeTitle}\n${safeSummary}`,
      },
    };
  } else if (url.includes('hooks.slack.com')) {
    bodyObj = {
      text: `*[ForgeFlow · ${payload.projectName} v${payload.iterationNo}] ${safeTitle}*\n${safeSummary}`,
    };
  } else {
    bodyObj = { ...payload, title: safeTitle, summary: safeSummary };
  }

  const rawBody = JSON.stringify(bodyObj);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'ForgeFlow-Notifier/1.0',
  };

  const secret = process.env.FORGEFLOW_WEBHOOK_SECRET;
  if (secret) {
    const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    headers['x-forgeflow-signature'] = `sha256=${sig}`;
  }

  try {
    const safeUrl = await assertSafeResolvedUrl(url, 'Webhook URL');
    const res = await fetch(safeUrl, {
      method: 'POST',
      headers,
      body: rawBody,
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    return { sent: res.ok, status: res.status };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
