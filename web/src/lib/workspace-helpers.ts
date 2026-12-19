import type { StageId } from '../../../src/core/types.js';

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

export const ROLE_NAMES: Readonly<Record<string, string>> = {
  'product-analyst': 'AI 产品体验分析师',
  'solution-architect': 'AI 解决方案架构师',
  'creative-director': 'AI 创意视觉主创',
  'creative-director-vlm': 'S2 视觉与交互实测引擎',
  'qa-engineer': 'AI 测试与切片工程师',
  'fullstack-coder': 'AI 全栈研发工程师',
  'repair-engineer': 'AI 根因自愈工程师',
  'code-reviewer': 'AI 对抗式代码审查员',
  'release-engineer': 'AI 预发与发布工程师',
  'release-verifier': 'AI 预发与发布核验官',
};

const CMD_SOURCE_LABELS: Readonly<Record<string, string>> = {
  typecheck: '语法与类型静态检查',
  migrate: '数据库迁移与约束校验',
  'acceptance-test': '锁定 AC 验收测试套件',
  test: '锁定 AC 验收测试套件',
  'e2e-smoke': '端到端业务冒烟测试',
  e2e: '端到端业务冒烟测试',
  build: '生产构建与产物打包',
  healthcheck: '生产健康探针核验',
  deploy: '环境部署执行器',
};

const BENIGN_WARN_LINE_RE = /^(?:\(node:\d+\)\s*ExperimentalWarning:\s*SQLite is an experimental feature|\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)|npm warn Unknown env config\b)/i;

export function stripBenignRuntimeWarnings(raw: string): string {
  return raw.split(/\r?\n/).filter((l) => !BENIGN_WARN_LINE_RE.test(l.trim())).join('\n');
}

const SHORT_STAGES: Record<number, string> = { 1: '需求', 2: '设计', 3: '切片', 4: '开发', 5: '验收', 6: '发布' };

const STATUS_LABELS: Record<string, string> = {
  idle: '待启动', queued: '队列等待', pending: '待执行', running: '执行中', waiting_gate: '等待人工卡点',
  interrupted: '可断点续跑', blocked: '已中断', completed: '已完成', failed: '失败', cancelled: '已终止',
  approved: '已通过', changes_requested: '打回修订', rejected: '已拒绝',
};

const VERDICT_LABELS: Record<string, string> = {
  continue: '正常推进', stop_no_op: '空补丁熔断', stop_duplicate_error: '同错重复熔断', stop_oscillation: '状态振荡熔断',
  stop_blast_radius: '爆炸半径熔断', stop_stagnation: '横向打地鼠停滞熔断', revert_regression: '回归倒退已回滚', revert_band_aid: '治标补丁已拦截回滚',
};

export const shortStageLabel = (order: number, fallback: string) => SHORT_STAGES[order] ?? fallback;
export const statusLabel = (s: string) => STATUS_LABELS[s] ?? s;
export const verdictLabel = (v: string) => VERDICT_LABELS[v] ?? v;
export const formatTime = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) : '—');
export const formatLogSourceLabel = (s: string) => {
  if (s === 'system:pipeline' || s === 'orchestrator:pipeline') return '流水线进度与里程碑';
  if (s === 'verifier:s5') return 'S5 全维度实战验收引擎';
  if (s === 'verifier:s2') return 'S2 设计原型无头浏览器实测';
  if (s === 'verifier:s4') return 'S4 质量与安全门禁';
  const [id, role] = s.split(':');
  if (id === 'cmd' && role) return CMD_SOURCE_LABELS[role] ?? `自动化命令 · ${role}`;
  if (id && role) return ROLE_NAMES[role] ?? role;
  return `沙箱终端 · ${s}`;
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
    if (prog?.[1]) return `正在流式编写 ${prog[1]}…`;
    const wm = l.match(/^📄\s*正在(?:编写|生成)文件[：:]\s*(.+)$/);
    if (wm?.[1]) return `正在流式编写 ${wm[1]}，完成后将自动落盘校验…`;
    const pm = l.match(/^✎\s*正在生成增量补丁[：:]\s*(.+)$/);
    if (pm?.[1]) return `正在生成 ${pm[1]} 的增量修复补丁…`;
    const dm = l.match(/^(?:✓|✎)\s*(?:已新建文件|已修改文件|已写入文件|已应用(?:纠偏)?增量补丁)[：:]\s*(.+)$/);
    if (dm?.[1]) return `已落盘 ${dm[1]}，继续处理后续文件…`;
    if (l.startsWith('💭 思考：') || l.startsWith('💭 思考:')) return 'AI 正在推演架构与实现细节，即将输出代码文件…';
    if (l.startsWith('$')) return '沙箱正在执行自动化命令校验…';
  }
  return sec.source.includes(':') ? '已载入工作区源码与验收契约，正在推演方案…' : '正在执行当前阶段任务…';
}
