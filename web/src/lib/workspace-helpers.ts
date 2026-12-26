import type { StageId } from '../../../src/core/types.js';
import { formatLocaleTime, t } from '../i18n/index.js';

export type ActiveTab = 'gate' | 'files' | 'logs' | 'quality' | 'ops' | 'repairs' | 'audit' | 'secrets' | 'profiles';
export type ThemePreference = 'system' | 'dark' | 'light';

export interface MergedLogSection {
  id: string;
  stageId: StageId;
  source: string;
  stream: 'stdout' | 'stderr';
  timestamp: string;
  text: string;
}

export interface WorkspaceTabItem {
  id: ActiveTab;
  label: string;
  count?: number | string;
  accent?: 'gate';
}

type BiLabel = { zh: string; en: string };
const bi = (m: Readonly<Record<string | number, BiLabel>>, k: string | number, fallback: string) => {
  const hit = m[k];
  return hit ? t(hit.zh, hit.en) : fallback;
};

const ROLE_LABELS: Readonly<Record<string, BiLabel>> = {
  'product-analyst': { zh: 'AI 产品体验分析师', en: 'AI Product Analyst' },
  'solution-architect': { zh: 'AI 解决方案架构师', en: 'AI Solution Architect' },
  'creative-director': { zh: 'AI 创意视觉主创', en: 'AI Creative Director' },
  'creative-director-vlm': { zh: 'S2 视觉与交互实测引擎', en: 'S2 Visual & UX Probe Engine' },
  'qa-engineer': { zh: 'AI 测试与切片工程师', en: 'AI QA & Slice Engineer' },
  'fullstack-coder': { zh: 'AI 全栈研发工程师', en: 'AI Full-Stack Engineer' },
  'repair-engineer': { zh: 'AI 根因自愈工程师', en: 'AI Self-Heal Engineer' },
  'code-reviewer': { zh: 'AI 对抗式代码审查员', en: 'AI Adversarial Reviewer' },
  'release-engineer': { zh: 'AI 预发与发布工程师', en: 'AI Release Engineer' },
  'release-verifier': { zh: 'AI 预发与发布核验官', en: 'AI Release Verifier' },
};

const CMD_SOURCE_LABELS: Readonly<Record<string, BiLabel>> = {
  typecheck: { zh: '语法与类型静态检查', en: 'Static Typecheck' },
  migrate: { zh: '数据库迁移与约束校验', en: 'DB Migration Check' },
  'acceptance-test': { zh: '锁定 AC 验收测试套件', en: 'Locked AC Test Suite' },
  test: { zh: '锁定 AC 验收测试套件', en: 'Locked AC Test Suite' },
  'e2e-smoke': { zh: '端到端业务冒烟测试', en: 'E2E Smoke Test' },
  e2e: { zh: '端到端业务冒烟测试', en: 'E2E Smoke Test' },
  build: { zh: '生产构建与产物打包', en: 'Production Build' },
  healthcheck: { zh: '生产健康探针核验', en: 'Health Probe Check' },
  deploy: { zh: '环境部署执行器', en: 'Deploy Runner' },
};

const BENIGN_WARN_LINE_RE = /^(?:#\s*)?(?:\(node:\d+\)\s*ExperimentalWarning:\s*(?:SQLite|stripTypeScriptTypes) is an experimental feature|\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)|npm warn Unknown env config\b)/i;

export function stripBenignRuntimeWarnings(raw: string): string {
  return raw.split(/\r?\n/).filter((l) => !BENIGN_WARN_LINE_RE.test(l.trim())).join('\n');
}

const SHORT_STAGES: Record<number, BiLabel> = {
  1: { zh: '需求', en: 'PRD' }, 2: { zh: '设计', en: 'Design' }, 3: { zh: '切片', en: 'Slices' },
  4: { zh: '开发', en: 'Build' }, 5: { zh: '验收', en: 'Verify' }, 6: { zh: '发布', en: 'Deploy' },
};

const STATUS_LABELS: Record<string, BiLabel> = {
  idle: { zh: '待启动', en: 'Idle' }, queued: { zh: '队列等待', en: 'Queued' }, pending: { zh: '待执行', en: 'Pending' },
  running: { zh: '执行中', en: 'Running' }, waiting_gate: { zh: '等待人工卡点', en: 'Awaiting Gate' },
  interrupted: { zh: '可断点续跑', en: 'Resumable' }, blocked: { zh: '已中断', en: 'Blocked' },
  completed: { zh: '已完成', en: 'Completed' }, failed: { zh: '失败', en: 'Failed' }, cancelled: { zh: '已终止', en: 'Cancelled' },
  approved: { zh: '已通过', en: 'Approved' }, changes_requested: { zh: '打回修订', en: 'Changes Requested' }, rejected: { zh: '已拒绝', en: 'Rejected' },
};

const VERDICT_LABELS: Record<string, BiLabel> = {
  continue: { zh: '正常推进', en: 'Continue' },
  stop_no_op: { zh: '空补丁熔断', en: 'Halted (No-op Patch)' },
  stop_duplicate_error: { zh: '同错重复熔断', en: 'Halted (Duplicate Error)' },
  stop_oscillation: { zh: '状态振荡熔断', en: 'Halted (Oscillation)' },
  stop_blast_radius: { zh: '爆炸半径熔断', en: 'Halted (Blast Radius)' },
  stop_stagnation: { zh: '横向打地鼠停滞熔断', en: 'Halted (Stagnation)' },
  revert_regression: { zh: '回归倒退已回滚', en: 'Reverted (Regression)' },
  revert_band_aid: { zh: '治标补丁已拦截回滚', en: 'Reverted (Band-aid Patch)' },
};

export const shortStageLabel = (order: number, fallback: string) => bi(SHORT_STAGES, order, fallback);
export const statusLabel = (s: string) => bi(STATUS_LABELS, s, s);
export const verdictLabel = (v: string) => bi(VERDICT_LABELS, v, v);
export const formatTime = (iso?: string | null) => formatLocaleTime(iso);
export const formatLogSourceLabel = (s: string) => {
  if (s === 'system:pipeline' || s === 'orchestrator:pipeline') return t('流水线进度与里程碑', 'Pipeline Progress & Milestones');
  if (s === 'qa-arbitrator') return t('独立 QA 测试仲裁官', 'Independent QA Arbitrator');
  if (s === 'verifier:s5') return t('S5 全维度实战验收引擎', 'S5 Full-Stack Verification Engine');
  if (s === 'verifier:s2') return t('S2 设计原型无头浏览器实测', 'S2 Prototype Headless Browser Probe');
  if (s === 'verifier:s4') return t('S4 质量与安全门禁', 'S4 Quality & Security Gate');
  const [id, role] = s.split(':');
  if (id === 'cmd' && role) return bi(CMD_SOURCE_LABELS, role, t(`自动化命令 · ${role}`, `Command · ${role}`));
  if (id && role) return bi(ROLE_LABELS, role, role);
  return t(`沙箱终端 · ${s}`, `Sandbox · ${s}`);
};

export function stageDotClass(status: string): string {
  if (status === 'completed' || status === 'approved') return 'bg-emerald-500';
  if (status === 'running') return 'bg-blue-500 animate-pulse';
  if (['waiting_gate', 'interrupted', 'blocked', 'queued'].includes(status)) return 'bg-amber-500';
  if (['failed', 'rejected', 'cancelled'].includes(status)) return 'bg-rose-500';
  return 'bg-slate-400/70';
}

export function normalizeLogText(raw: string): string {
  let out = raw;
  if (/<<<\s*FILE\b/i.test(out)) {
    const idx = out.search(/SUMMARY:|<<<\s*FILE\b/i);
    if (idx > 120) {
      const kept = out.slice(0, idx).split(/\r?\n/).filter((l) => /^\s*(?:\[|▶|↳|💭|📋|🔍|📄|✎|✓|⚠|✕|\$)/.test(l));
      out = `${kept.join('\n')}${kept.length ? '\n' : ''}💭 模型已完成方案推演\n${out.slice(idx)}`;
    }
    out = out.replace(/<<<\s*FILE\b[:\s]*([^\r\n>]+?)\s*>>>[ \t]*\r?\n([\s\S]*?)(?:<<<\s*(?:END[_-\s]?FILE|\/FILE|END)\s*>>>|(?=<<<\s*FILE\b)|$)/gi,
      (_a, fp: string, body: string) => `✓ 已生成文件：${String(fp).trim().replace(/^[`"']+|[`"']+$/g, '')}（${String(body).split(/\r?\n/).length} 行 · 源码请切至「产物与源码」查看）\n`);
  } else if (out.includes('"files"') && /"path"\s*:\s*"/.test(out)) {
    const kept = out.split(/\r?\n/).filter((l) => /^\s*(?:\[|▶|↳|💭|📋|🔍|📄|✎|✓|⚠|✕|\$)/.test(l));
    const files = [...out.matchAll(/"path"\s*:\s*"([^"\r\n]+)"/g)].map((m) => `✓ 已生成文件：${m[1]}（源码请切至「产物与源码」查看）`);
    out = [...kept, ...files].join('\n');
  }
  const hasThoughts = /^\s*💭\s*思考：/m.test(out);
  return stripBenignRuntimeWarnings(out).split(/\r?\n/).filter((l) => {
    const t = l.trim();
    return !/^⏳\s*(?:模型持续推理中|正在持续生成产物)/.test(t) && !(hasThoughts && t === '💭 模型正在进行任务分析与方案推理...');
  }).join('\n');
}

export function activeSectionStatusHint(sec: MergedLogSection): string {
  const lines = sec.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const prog = l.match(/^📄\s*编写进度[：:]\s*(.+)$/);
    if (prog?.[1]) return t(`正在流式编写 ${prog[1]}…`, `Streaming ${prog[1]}…`);
    const wm = l.match(/^📄\s*正在(?:编写|生成)文件[：:]\s*(.+)$/);
    if (wm?.[1]) return t(`正在流式编写 ${wm[1]}，完成后将自动落盘校验…`, `Writing ${wm[1]}, auto-checking on save…`);
    const pm = l.match(/^✎\s*正在生成增量补丁[：:]\s*(.+)$/);
    if (pm?.[1]) return t(`正在生成 ${pm[1]} 的增量修复补丁…`, `Generating patch for ${pm[1]}…`);
    const dm = l.match(/^(?:✓|✎)\s*(?:已新建文件|已修改文件|已写入文件|已应用(?:纠偏)?增量补丁)[：:]\s*(.+)$/);
    if (dm?.[1]) return t(`已落盘 ${dm[1]}，继续处理后续文件…`, `Saved ${dm[1]}, continuing…`);
    if (l.startsWith('💭 思考：') || l.startsWith('💭 思考:')) return t('AI 正在推演架构与实现细节，即将输出代码文件…', 'AI is reasoning through architecture and implementation…');
    if (l.startsWith('$')) return t('沙箱正在执行自动化命令校验…', 'Sandbox is running automated command checks…');
  }
  return sec.source.includes(':')
    ? t('已载入工作区源码与验收契约，正在推演方案…', 'Workspace context loaded, planning solution…')
    : t('正在执行当前阶段任务…', 'Executing current stage…');
}
