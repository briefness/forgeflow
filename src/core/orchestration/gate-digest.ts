import fs from 'node:fs';
import path from 'node:path';
import { ACCEPTANCE_SCENARIOS_FILE } from '../acceptance-runner.js';
import type { CodeReviewReport } from '../code-reviewer.js';
import type { TestLockManifest } from '../git.js';
import { scanDestructiveMigrations } from '../migration-guard.js';
import type { StackProfile } from '../profiles/types.js';
import type { QualityScorecard } from '../quality-gate.js';
import { parsePrdUxExpansionSections } from '../runners/cli-runner.js';
import type { RuntimeVerificationReport } from '../runtime-verifier.js';
import { redactSecrets } from '../security.js';
import type { GateEscalationOption, GateRecord, GateReviewDigest, RunDetail } from '../types.js';
import { loadNormalizedTaskSlicesOptional } from './task-slices.js';
import { readJsonFileSafe } from './types.js';

export function buildSmartEscalationOptions(
  gate: Pick<GateRecord, 'gateKey' | 'stageId' | 'title' | 'description'> | null | undefined
): GateEscalationOption[] {
  if (!gate) return [];
  const text = `${gate.title} ${gate.description}`;
  if (gate.gateKey === 'GATE_CIRCUIT_BREAKER' || gate.gateKey === 'GATE_LOOP_GUARD') {
    const isLockedConflict = /锁定测试|锁定验收剧本|ACCEPTANCE_SCENARIO_SCHEMA_ERROR|locked test/i.test(text);
    if (isLockedConflict) {
      return [
        {
          id: 'rewind-s3-locked',
          label: '回退 S3 修正锁定测试/剧本',
          labelEn: 'Roll back to S3 & fix locked tests',
          description: 'S4/S5 无权改动锁定测试，回退 S3 修复断言或剧本格式后重新加锁自动续跑',
          descriptionEn: 'Rewind to S3 to repair locked test/scenario assertions, re-lock SHA-256, and resume.',
          action: 'changes_requested',
          note: '[REWIND_S3] 修复锁定验收测试或剧本中的格式/断言冲突，重新加锁后自动续跑',
          recommended: true,
        },
        {
          id: 'pivot-arch',
          label: '重置当前思路，换架构重新实现',
          labelEn: 'Reset & pivot implementation',
          description: '丢弃失败补丁路径，对照规格采用更简洁稳定的方案重新实现',
          descriptionEn: 'Discard failed patches and re-implement cleanly against .pipeline/02-spec.md.',
          action: 'changes_requested',
          note: '[ARCHITECTURAL_PIVOT] 放弃当前修补路径，严格对照 .pipeline/02-spec.md 采用极简稳定方案重新实现',
        },
        {
          id: 'abort-keep',
          label: '终止流水线并保留当前快照',
          labelEn: 'Abort & keep snapshot',
          description: '立即停止自动化并保留工作区供人工排查',
          descriptionEn: 'Stop automation immediately and preserve the workspace snapshot.',
          action: 'reject',
          note: '人工终止当前流水线并保留工作区快照',
        },
      ];
    }
    const hasPreservedBaseline = /已保留该推进基线|已保留推进基线|preserved.*baseline/i.test(text);
    if (hasPreservedBaseline) {
      return [
        {
          id: 'override-continue',
          label: '保留推进基线，放宽限制并继续校验',
          labelEn: 'Keep baseline, relax guard & continue',
          description: '本次改动已消除前序门禁报错且未破坏测试锁，保留该基线并直接衔接后续校验',
          descriptionEn: 'This change cleared the prior gate without breaking locked tests; keep the baseline and continue verification.',
          action: 'approve',
          note: '人工确认保留当前推进基线，放宽本轮爆炸半径限制并继续推进',
          recommended: true,
        },
        {
          id: 'pivot-arch',
          label: '放弃基线，强制换路重新实现',
          labelEn: 'Discard baseline & pivot',
          description: '放弃当前推进基线，对照规格换用更简架构重新实现并跑通门禁',
          descriptionEn: 'Discard the preserved baseline and re-implement a simpler contract-aligned approach.',
          action: 'changes_requested',
          note: '[ARCHITECTURAL_PIVOT] 回退此前修补思路，对照 .pipeline/02-spec.md 换用更简架构重新实现并跑通全部门禁',
        },
        {
          id: 'rewind-s3-check',
          label: '回退 S3 核对并修订锁定测试',
          labelEn: 'Rewind to S3 to review tests',
          description: '排查锁定验收测试是否与规格/契约存在隐性冲突，修订后重进 S4',
          descriptionEn: 'Verify locked tests against the spec and revise mismatched assertions before S4.',
          action: 'changes_requested',
          note: '[REWIND_S3] 检查并修订锁定验收测试断言与契约对齐后重新进入 S4',
        },
      ];
    }
    return [
      {
        id: 'pivot-arch',
        label: '重置脏补丁，强制换路重新实现',
        labelEn: 'Reset dirty patches & pivot',
        description: '回退此前未收敛的修补思路，对照规格换用更简架构重新实现并跑通门禁',
        descriptionEn: 'Discard non-converging patches and re-implement a simpler contract-aligned approach.',
        action: 'changes_requested',
        note: '[ARCHITECTURAL_PIVOT] 回退此前失败的修补思路，对照 .pipeline/02-spec.md 换用更简架构重新实现并跑通全部门禁',
        recommended: true,
      },
      {
        id: 'rewind-s3-check',
        label: '回退 S3 核对并修订锁定测试',
        labelEn: 'Rewind to S3 to review tests',
        description: '排查锁定验收测试是否与规格/契约存在隐性冲突，修订后重进 S4',
        descriptionEn: 'Verify locked tests against the spec and revise mismatched assertions before S4.',
        action: 'changes_requested',
        note: '[REWIND_S3] 检查并修订锁定验收测试断言与契约对齐后重新进入 S4',
      },
      {
        id: 'override-continue',
        label: '跳过本次阻断尝试继续推进',
        labelEn: 'Override & continue repair',
        description: '放宽本次防死循环限制，允许继续尝试修复当前切片',
        descriptionEn: 'Relax the loop guard once and continue automatic repair.',
        action: 'approve',
        note: '人工确认放行当前卡点并继续推进',
      },
    ];
  }
  if (gate.gateKey === 'GATE_BUDGET_EXCEEDED') {
    return [
      {
        id: 'budget-approve',
        label: '确认放行，自动扩容余量并完成剩余阶段',
        labelEn: 'Approve, auto-expand headroom & finish run',
        description: '自动为本轮追加预算余量（+$5 或 +50%），继续完成当前迭代直至交付',
        descriptionEn: 'Automatically grants +$5 (or +50%) budget headroom for this run and finishes remaining stages.',
        action: 'approve',
        note: '管理员已确认放行成本预算卡点，继续完成剩余阶段',
        recommended: true,
      },
      {
        id: 'budget-stop',
        label: '停止消费，保留当前最新绿灯快照',
        labelEn: 'Stop & keep latest green snapshot',
        description: '终止后续模型调用，安全保留已完成的文件与提交',
        descriptionEn: 'Stop further model spend and keep the latest committed green snapshot.',
        action: 'reject',
        note: '按预算上限停止流水线并保留最近绿灯快照',
      },
    ];
  }
  if (gate.gateKey === 'GATE_DESTRUCTIVE_SQL') {
    return [
      {
        id: 'sql-rewrite',
        label: '打回改写为向后兼容增量迁移',
        labelEn: 'Rewrite as safe additive migration',
        description: '避免 DROP TABLE/COLUMN 等破坏性 DDL，改为兼容的增量迁移脚本',
        descriptionEn: 'Replace destructive DDL with a backward-compatible additive migration.',
        action: 'changes_requested',
        note: '禁止 DROP TABLE / DROP COLUMN / TRUNCATE 等破坏性 DDL，请改写为向后兼容的安全增量迁移',
        recommended: true,
      },
      {
        id: 'sql-allow',
        label: '确认属预期清理，授权放行执行',
        labelEn: 'Authorize expected cleanup DDL',
        description: '人工已核实无存量数据风险，明确授权执行该迁移',
        descriptionEn: 'Explicitly authorize executing this migration after confirming zero data loss risk.',
        action: 'approve',
        note: '管理员已复核并明确授权执行该破坏性 SQL 迁移',
      },
    ];
  }
  return [];
}

export interface GateDigestContext {
  pendingGate?: Pick<GateRecord, 'gateKey' | 'stageId' | 'title' | 'description'> | null;
  screenshots?: string[];
  workspaceFiles?: string[];
}

export function buildGateReviewDigest(
  ws: string,
  requirement: string,
  targetType: StackProfile['targetType'],
  ver: RuntimeVerificationReport | null,
  qual: QualityScorecard | null,
  rev: CodeReviewReport | null,
  repairCount: number,
  context?: GateDigestContext
): GateReviewDigest | null {
  if (!fs.existsSync(ws)) return null;
  const readRaw = (rel: string) => {
    const abs = path.join(ws, rel);
    try {
      return fs.existsSync(abs) ? redactSecrets(fs.readFileSync(abs, 'utf8')).trim() : null;
    } catch {
      return null;
    }
  };
  const clip = (s: string | null, max: number) => (s ? (s.length > max ? `${s.slice(0, max).trim()}…` : s) : null);
  const fullPrd = readRaw('.pipeline/01-prd.md');
  const uxPlan = parsePrdUxExpansionSections(fullPrd, requirement, targetType);
  const tasks = loadNormalizedTaskSlicesOptional(ws);
  const lock = readJsonFileSafe<TestLockManifest>(ws, '.pipeline/test-lock.json');
  const scens = readJsonFileSafe<{ scenarios?: { title?: string; id?: string }[] }>(ws, ACCEPTANCE_SCENARIOS_FILE)?.scenarios ?? [];

  let deliveryPack: NonNullable<GateReviewDigest['releaseSummary']>['deliveryPack'] = undefined;
  if (ver || qual || rev) {
    const coveredSet = new Set(qual?.coveredAcIds ?? []);
    const acItems = (qual?.specAcIds ?? []).map((id) => ({ id, covered: coveredSet.has(id) }));
    const dimensions = ver ? [
      { id: 'uiContract', label: 'UI 契约', score: ver.dimensions.uiContract.score, passed: ver.dimensions.uiContract.passed },
      { id: 'securityDast', label: '安全 DAST', score: ver.dimensions.securityDast.score, passed: ver.dimensions.securityDast.passed },
      { id: 'networkResilience', label: '弱网韧性', score: ver.dimensions.networkResilience.score, passed: ver.dimensions.networkResilience.passed },
      { id: 'performanceBaseline', label: '性能基线', score: ver.dimensions.performanceBaseline.score, passed: ver.dimensions.performanceBaseline.passed },
    ] : [];
    const filteredFiles = (context?.workspaceFiles ?? []).filter((f) => !f.startsWith('.pipeline/') && !f.startsWith('node_modules/') && !f.startsWith('.git/'));
    let screenshots = (context?.screenshots ?? []).filter((n) => /\.(?:png|webp)$/i.test(n));
    if (!screenshots.length) {
      const pipeDir = path.join(ws, '.pipeline');
      if (fs.existsSync(pipeDir)) {
        try {
          screenshots = fs.readdirSync(pipeDir).filter((n) => /^(?:web-desktop-screenshot|web-mobile-screenshot|mobile-device-screenshot|failure-[a-zA-Z0-9_-]+|scenario-[a-zA-Z0-9_-]+)\.(?:png|webp)$/i.test(n)).sort();
        } catch { /* ignore */ }
      }
    }
    const riskNotes: string[] = [];
    for (const w of qual?.warnings ?? []) {
      if (riskNotes.length >= 5) break;
      riskNotes.push(`[${w.rule}] ${w.file}: ${w.detail}`);
    }
    for (const f of rev?.findings ?? []) {
      if (riskNotes.length >= 5) break;
      riskNotes.push(`[${f.severity.toUpperCase()}] ${f.file}: ${f.title}`);
    }
    for (const c of ver?.checks ?? []) {
      if (riskNotes.length >= 5) break;
      if (!c.passed) riskNotes.push(`[FAIL] ${c.id}: ${c.title}`);
    }
    deliveryPack = {
      acItems,
      dimensions,
      changedFilesCount: filteredFiles.length,
      changedFilesSample: filteredFiles.slice(0, 12),
      screenshots,
      riskNotes,
    };
  }

  return {
    prdExcerpt: clip(fullPrd, 620),
    archExcerpt: clip(readRaw('.pipeline/02-spec.md'), 680),
    isBriefRequirement: uxPlan.isBriefRequirement,
    uxCompletions: uxPlan.uxCompletions,
    restrainedNonGoals: uxPlan.restrainedNonGoals,
    autoAssumptions: uxPlan.autoAssumptions,
    taskSlices: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      scope: t.scope,
      acCount: Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria.length : 0,
      testFiles: Array.isArray(t.testFiles) ? t.testFiles : [],
    })),
    lockedTestFiles: Object.keys(lock?.files ?? {}),
    acceptanceScenarioTitles: scens.map((s) => String(s.title ?? s.id ?? '').trim()).filter(Boolean),
    destructiveSqlFindings: scanDestructiveMigrations(ws).findings,
    escalationOptions: buildSmartEscalationOptions(context?.pendingGate),
    releaseSummary: (ver || qual || rev) ? {
      verificationScore: ver?.overallScore ?? null,
      verificationPassed: ver?.passed ?? null,
      qualityScore: qual?.overallScore ?? null,
      acCoveragePercent: qual?.acCoveragePercent ?? null,
      codeReviewApproved: rev?.approved ?? null,
      codeReviewSummary: rev?.summary ?? null,
      warningFindingsCount: rev?.findings.length ?? 0,
      repairCount,
      deliveryPack,
    } : null,
  };
}

export function formatRunReportMarkdown(d: RunDetail): string {
  const lines: string[] = [
    `# ForgeFlow 交付与留痕审计报告 — ${d.project.name} (v${d.run.iterationNo})`, '',
    `- **Project ID**: \`${d.project.id}\` (创建人: ${d.project.createdBy})`,
    `- **Run ID**: \`${d.run.id}\` (触发人: ${d.run.triggeredBy})`,
    `- **Profile / Sandbox**: \`${d.project.resolvedProfileId ?? d.project.requestedProfileId}\` / \`${d.project.sandboxMode}\``,
    `- **Runner**: \`${d.project.runnerId}\` · **最终状态**: \`${d.run.status}\` · **Release Tag**: \`${d.run.releaseTag ?? '—'}\``,
    ...(d.run.branchName ? [`- **隔离分支 / PR**: \`${d.run.branchName}\`${d.run.prUrl ? ` (${d.run.prUrl})` : ''}`] : []),
    `- **总耗时**: ${(d.run.durationMs / 1000).toFixed(2)}s · **Token / 估算成本**: ${d.run.inputTokens} in / ${d.run.outputTokens} out ($${d.run.estimatedCostUsd.toFixed(4)})`,
    '', '## 1. 原始需求与迭代变更', d.project.requirement,
    ...(d.run.changeRequest ? ['', `### 本轮迭代需求 (v${d.run.iterationNo})`, d.run.changeRequest] : []),
    '', '## 2. 阶段执行与 Git 留痕', '| 阶段 | 状态 | Commit | 摘要 |', '|---|---|---|---|',
    ...d.stages.map((s) => `| ${s.stageId} | ${s.status} | \`${s.commitSha?.slice(0, 7) ?? '—'}\` | ${(s.summary ?? '—').replace(/\|/g, '\\|')} |`),
  ];

  if (d.designSpec) {
    const ds = d.designSpec;
    lines.push('', '## 2.2 UI 设计契约与视觉方案',
      `- **生效模式**: \`${ds.mode}\`（来源: \`${ds.authoredBy ?? 'deterministic-engine'}\` · 拓扑: \`${ds.topology ?? '—'}\`）`,
      `- **主色 / 圆角 / 动效**: \`${ds.tokens.primaryColor}\` / \`${ds.tokens.borderRadius}\` / \`${ds.motionProfile?.name ?? '—'}\``,
      `- **Figma 协同资产**: ${ds.figmaSvgFile ? `\`${ds.figmaSvgFile}\`` : '—'}${ds.figmaTokensFile ? ` · \`${ds.figmaTokensFile}\`` : ''}`,
      `- **摘要**: ${ds.summary}`);
  }
  if (d.qualityScorecard) {
    const q = d.qualityScorecard;
    lines.push('', '## 2.5 代码与产品质量评分卡', `- **综合评分**: ${q.overallScore}/100（${q.passed ? 'PASSED' : 'FAILED'}） · 代码 ${q.codeQualityScore} · AC覆盖 ${q.acCoveragePercent}% (${q.coveredAcIds.length}/${q.specAcIds.length}) · 产品就绪 ${q.productReadinessScore} · 阻塞 ${q.blockers.length} · 警告 ${q.warnings.length}`);
  }
  if (d.codeReviewReport) {
    const cr = d.codeReviewReport;
    lines.push('', '## 2.55 独立对抗式代码审查报告', `- **审查结论**: ${cr.approved ? 'APPROVED' : 'BLOCKED'} (${cr.reviewer}) — ${cr.summary}`,
      ...cr.findings.map((f) => `  - [${f.severity.toUpperCase()} / ${f.category}] \`${f.file}\` ${f.title}: ${f.detail}`));
  }
  if (d.verificationReport) {
    const v = d.verificationReport;
    lines.push('', '## 2.6 四维运行时验证报告（UI契约 · 动态安全DAST · 弱网断连韧性 · 并发性能基线）',
      `- **验证结论**: ${v.overallScore}/100（${v.passed ? 'PASSED' : 'FAILED'}） · UI ${v.dimensions.uiContract.score} · DAST ${v.dimensions.securityDast.score} · 弱网 ${v.dimensions.networkResilience.score} · 性能 ${v.dimensions.performanceBaseline.score}`,
      ...(v.performance ? [`- **并发压测基线**: ${v.performance.concurrency} 并发 · 错误率 ${v.performance.errorRatePercent}% · P50=${v.performance.p50Ms}ms · P95=${v.performance.p95Ms}ms · 吞吐 ${v.performance.rps} req/s`] : []),
      ...(v.mutationTest ? [`- **增量变异测试**: 得分 ${v.mutationTest.scorePercent}%（击杀 ${v.mutationTest.killed}/${v.mutationTest.totalMutants} · ${v.mutationTest.passed ? 'PASSED' : 'FAILED'}）`] : []),
      ...(v.visualDiff ? [`- **Argos 像素基线回归对比**: 最大像素变化 ${v.visualDiff.maxDiffPercent}%（${v.visualDiff.passed ? 'PASSED' : 'FAILED'}）`] : []),
      ...(v.shadowReplay ? [`- **影子流量回放**: ${v.shadowReplay.endpoints.length} 条只读契约比对（${v.shadowReplay.passed ? 'PASSED' : 'FAILED'}）`] : []),
      ...v.checks.map((c) => `  - [${c.passed ? 'PASS' : 'FAIL'}] \`${c.id}\` ${c.title} (${c.durationMs}ms): ${c.detail}`));
    if (v.visualQa) {
      lines.push('', '### 多模态 AI 视觉 QA', `- **模式 / 评分**: \`${v.visualQa.mode}\` (${v.visualQa.provider}) · ${v.visualQa.score}/100 · ${v.visualQa.passed ? 'PASSED' : 'FAILED'} — ${v.visualQa.summary}`,
        ...v.visualQa.findings.map((vf) => `  - [${vf.severity.toUpperCase()} / ${vf.category}] \`${vf.screenshot}\` ${vf.title}: ${vf.detail}`));
    }
    if (v.scenarioResults?.length) {
      lines.push('', '### 业务验收剧本逐步留痕');
      for (const sc of v.scenarioResults) {
        lines.push(`- **${sc.title}** (\`${sc.kind}\` · ${sc.passed ? 'PASSED' : 'FAILED'} · ${sc.durationMs}ms)`,
          ...sc.steps.map((st) => `  - Step ${st.index} [${st.passed ? 'OK' : 'FAIL'}] \`${st.action}\` ${st.summary} (${st.durationMs}ms)${st.error ? ` — ${st.error}` : ''}`));
        if (sc.forensics) {
          lines.push(`  - 现场取证: URL=\`${sc.forensics.currentUrl ?? '—'}\` · ConsoleErrors=${sc.forensics.consoleErrors.length} · FailedAPI=${sc.forensics.failedNetworkRequests.length}${sc.forensics.failureScreenshot ? ` · 截图=\`${sc.forensics.failureScreenshot}\`` : ''}`);
        }
      }
    }
  }
  if (d.incidents.length || d.releaseTags.length) {
    lines.push('', '## 2.7 线上运维、历史版本与事故闭环记录',
      `- **可回滚历史 Release Tags**: ${d.releaseTags.length ? d.releaseTags.map((t) => `\`${t}\``).join(', ') : '暂无'}`,
      ...d.incidents.map((inc) => `- [${inc.status.toUpperCase()} / ${inc.severity.toUpperCase()}] **${inc.title}** (来源: ${inc.source}${inc.rollbackTag ? ` · 已回滚至 \`${inc.rollbackTag}\`` : ''}${inc.hotfixRunId ? ` · 热修 Run \`${inc.hotfixRunId.slice(0, 8)}\`` : ''})`));
  }
  lines.push('', '## 3. 人工审批卡点记录',
    ...(d.gates.length ? d.gates.map((g) => `- **${g.title}** (\`${g.gateKey}\`): \`${g.status}\`${g.resolvedBy ? ` by ${g.resolvedBy}` : ''}${g.reviewerNote ? ` — 批注：${g.reviewerNote}` : ''}`) : ['- 本轮运行未配置人工卡点（无人值守模式）。']),
    '', '## 4. 自动修复闭环与防死循环记录',
    ...(d.repairs.length ? d.repairs.flatMap((r) => [`### ${r.sliceId} · 第 ${r.attemptNo} 轮 (${r.gateLayer}, fp=\`${r.errorFingerprint}\`, verdict=\`${r.loopVerdict}\`) — ${r.passed ? 'PASSED' : 'FAILED'}`, `- **SHA-256 测试锁**: ${r.testLockValid ? '完整' : '被破坏'} · **根因**: ${r.rootCause}`, '```diff', r.gitDiff, '```']) : ['- 本轮运行未触发 Bug 自愈修复。']),
    '', '## 5. 全程审计事件时间轴',
    ...d.events.map((ev) => `- \`${ev.createdAt}\` [${ev.stageId ?? 'SYSTEM'}] **${ev.actor}** (${ev.eventType}): ${ev.message}`));
  return `${redactSecrets(lines.join('\n'))}\n`;
}
