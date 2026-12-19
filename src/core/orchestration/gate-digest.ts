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
import type { GateReviewDigest, RunDetail } from '../types.js';
import { loadNormalizedTaskSlicesOptional } from './task-slices.js';
import { readJsonFileSafe } from './types.js';

export function buildGateReviewDigest(
  ws: string,
  requirement: string,
  targetType: StackProfile['targetType'],
  ver: RuntimeVerificationReport | null,
  qual: QualityScorecard | null,
  rev: CodeReviewReport | null,
  repairCount: number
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
  return {
    prdExcerpt: clip(fullPrd, 620),
    archExcerpt: clip(readRaw('.pipeline/02-spec.md'), 680),
    isBriefRequirement: uxPlan.isBriefRequirement,
    uxCompletions: uxPlan.uxCompletions,
    restrainedNonGoals: uxPlan.restrainedNonGoals,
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
    releaseSummary: (ver || qual || rev) ? {
      verificationScore: ver?.overallScore ?? null,
      verificationPassed: ver?.passed ?? null,
      qualityScore: qual?.overallScore ?? null,
      acCoveragePercent: qual?.acCoveragePercent ?? null,
      codeReviewApproved: rev?.approved ?? null,
      codeReviewSummary: rev?.summary ?? null,
      warningFindingsCount: rev?.findings.length ?? 0,
      repairCount,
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
