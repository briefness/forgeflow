import type { ForgeFlowDB } from './db.js';
import type { PipelineOrchestrator } from './orchestrator.js';
import { redactSecrets } from './security.js';

export interface ChatOpsResponse {
  ok: boolean;
  challenge?: string;
  command: string;
  replyText: string;
  data?: Record<string, unknown>;
}

function extractChatText(raw: Record<string, unknown>): { text: string; sender: string } {
  // 1. Feishu / Lark Event v2 callback payload
  const event = raw.event as Record<string, unknown> | undefined;
  const message = event?.message as Record<string, unknown> | undefined;
  if (message && typeof message.content === 'string') {
    let text = message.content;
    try {
      const parsed = JSON.parse(message.content) as { text?: string };
      if (parsed.text) text = parsed.text;
    } catch {
      // plain string
    }
    const senderObj = event?.sender as { sender_id?: { open_id?: string } } | undefined;
    return {
      text: text.replace(/@_user_\d+\s*/g, '').trim(),
      sender: `feishu:${senderObj?.sender_id?.open_id ?? 'member'}`,
    };
  }

  // 2. Slack / Generic ChatOps payload
  const directText = String(raw.text ?? raw.command ?? raw.message ?? '').trim();
  const sender = String(raw.user_name ?? raw.sender ?? raw.actor ?? 'chatops-bot').trim();
  return { text: directText, sender };
}

/**
 * Inbound ChatOps Command Gateway (Feishu Bot / Slack / Jira / Generic Webhook):
 * lets PMs, QA, and SREs trigger builds, inspect status, approve gates, file incidents,
 * and roll back production directly from team chat.
 */
export async function handleChatOpsWebhook(
  rawBody: Record<string, unknown>,
  db: ForgeFlowDB,
  orchestrator: PipelineOrchestrator
): Promise<ChatOpsResponse> {
  // Feishu URL verification handshake
  if (rawBody.type === 'url_verification' && typeof rawBody.challenge === 'string') {
    return {
      ok: true,
      challenge: rawBody.challenge,
      command: 'url_verification',
      replyText: 'Challenge verified',
    };
  }

  const { text, sender } = extractChatText(rawBody);
  const clean = text.trim();
  if (!clean || clean === '/help' || clean === 'help') {
    return {
      ok: true,
      command: 'help',
      replyText: [
        'ForgeFlow ChatOps 指令：',
        '- /status [项目名]：查看平台队列与项目最新状态',
        '- /build <项目名> :: <需求描述>：新建或触发自动研发流水线',
        '- /approve <gateId> [批注]：审批通过卡点（Gate 1 / Gate 2 / 冻结窗）',
        '- /incident <projectId> :: <故障标题>：上报线上故障并按策略止损回滚',
        '- /rollback <projectId> [targetTag]：一键回滚至历史稳定版并重部署',
      ].join('\n'),
    };
  }

  if (clean.startsWith('/status')) {
    const keyword = clean.slice('/status'.length).trim().toLowerCase();
    const queue = orchestrator.getQueueStatus();
    const projects = db
      .listProjects()
      .filter((p) => !keyword || p.name.toLowerCase().includes(keyword) || p.id.includes(keyword))
      .slice(0, 8);
    const lines = [
      `ForgeFlow 调度队列：运行 ${queue.activeCount}/${queue.maxConcurrency} · 排队 ${queue.queuedCount}`,
      ...projects.map((p) => `- [${p.status}] ${p.name} (${p.id.slice(0, 8)})`),
    ];
    return {
      ok: true,
      command: 'status',
      replyText: lines.join('\n'),
      data: { queue, projectCount: projects.length },
    };
  }

  if (clean.startsWith('/build')) {
    const rest = clean.slice('/build'.length).trim();
    const sep = rest.indexOf('::');
    if (sep <= 0) {
      return {
        ok: false,
        command: 'build',
        replyText: '格式错误：请使用 `/build <项目名> :: <需求描述>`',
      };
    }
    const name = rest.slice(0, sep).trim();
    const requirement = rest.slice(sep + 2).trim();
    if (!name || !requirement) {
      return {
        ok: false,
        command: 'build',
        replyText: '项目名和需求描述均不能为空',
      };
    }

    const existing = db.listProjects().find((p) => p.name === name || p.id === name);
    if (existing) {
      const run = orchestrator.startRun(existing.id, {
        changeRequest: requirement,
        triggeredBy: sender,
      });
      return {
        ok: true,
        command: 'build',
        replyText: `已为「${existing.name}」启动 v${run.iterationNo} 迭代（Run: ${run.id.slice(0, 8)}）`,
        data: { projectId: existing.id, runId: run.id },
      };
    }

    const project = orchestrator.createProject({
      name,
      requirement,
      requestedProfileId: 'auto',
      runnerId: 'builtin-sandbox',
      createdBy: sender,
      requireGate1: false,
      requireGate2: true,
    });
    const run = orchestrator.startRun(project.id, { triggeredBy: sender });
    return {
      ok: true,
      command: 'build',
      replyText: `已创建项目「${project.name}」并启动 v1 流水线（Project: ${project.id.slice(0, 8)}, Run: ${run.id.slice(0, 8)}）`,
      data: { projectId: project.id, runId: run.id },
    };
  }

  if (clean.startsWith('/approve')) {
    const parts = clean.slice('/approve'.length).trim().split(/\s+/);
    const gateId = parts[0] ?? '';
    const note = parts.slice(1).join(' ').trim() || 'ChatOps 审批通过';
    if (!gateId) {
      return { ok: false, command: 'approve', replyText: '请提供 gateId：`/approve <gateId> [批注]`' };
    }
    const gate = orchestrator.resolveGate(gateId, 'approve', note, sender);
    return {
      ok: true,
      command: 'approve',
      replyText: `已审批通过卡点「${gate.title}」(${gate.gateKey})，流水线继续推进`,
      data: { gateId: gate.id, status: gate.status },
    };
  }

  if (clean.startsWith('/incident')) {
    const rest = clean.slice('/incident'.length).trim();
    const sep = rest.indexOf('::');
    if (sep <= 0) {
      return {
        ok: false,
        command: 'incident',
        replyText: '格式错误：请使用 `/incident <projectId> :: <故障标题>`',
      };
    }
    const projectId = rest.slice(0, sep).trim();
    const title = rest.slice(sep + 2).trim();
    const res = await orchestrator.reportIncident(projectId, {
      source: 'webhook',
      severity: 'critical',
      title,
      errorDetail: redactSecrets(`ChatOps (${sender}) 紧急报障：${title}`),
      reportedBy: sender,
    });
    return {
      ok: true,
      command: 'incident',
      replyText: `已建事故单 ${res.incident.id.slice(0, 8)}（${res.incident.title}）${res.rollbackTag ? `，并已自动回滚至 ${res.rollbackTag}` : ''}`,
      data: { incidentId: res.incident.id, rollbackTag: res.rollbackTag },
    };
  }

  if (clean.startsWith('/rollback')) {
    const parts = clean.slice('/rollback'.length).trim().split(/\s+/);
    const projectId = parts[0] ?? '';
    const targetTag = parts[1] || undefined;
    if (!projectId) {
      return { ok: false, command: 'rollback', replyText: '请提供 projectId：`/rollback <projectId> [tag]`' };
    }
    const rb = await orchestrator.rollbackProject(projectId, {
      targetTag,
      reason: `ChatOps (${sender}) 紧急回滚`,
      actor: sender,
    });
    return {
      ok: true,
      command: 'rollback',
      replyText: `已秒级回滚至 ${rb.rolledBackTo}（重新部署：${rb.redeployed ? '成功' : '已降级'}）`,
      data: rb,
    };
  }

  return {
    ok: false,
    command: 'unknown',
    replyText: `未识别的 ChatOps 指令：${clean.slice(0, 80)}。发送 /help 查看可用指令。`,
  };
}
