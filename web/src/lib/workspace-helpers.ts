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
  'qa-engineer': 'AI 测试与切片工程师',
  'fullstack-coder': 'AI 全栈研发工程师',
  'repair-engineer': 'AI 根因自愈工程师',
  'code-reviewer': 'AI 对抗式代码审查员',
  'release-engineer': 'AI 预发与发布工程师',
};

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
  const [id, role] = s.split(':');
  return id && role ? `${ROLE_NAMES[role] ?? role} (${id})` : `沙箱终端 · ${s}`;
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
  return out.split(/\r?\n/).filter((l) => {
    const t = l.trim();
    return !/^⏳\s*(?:模型持续推理中|正在持续生成产物)/.test(t) && !(hasThoughts && t === '💭 模型正在进行任务分析与方案推理...');
  }).join('\n');
}

export function activeSectionStatusHint(sec: MergedLogSection): string {
  const lines = sec.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const wm = l.match(/^📄\s*正在(?:编写|生成)文件：(.+)$/);
    if (wm?.[1]) return `正在流式编写 ${wm[1]}，生成完毕后将自动落盘校验...`;
    const pm = l.match(/^✎\s*正在生成增量补丁：(.+)$/);
    if (pm?.[1]) return `正在生成 ${pm[1]} 的增量修复补丁...`;
    if (l.startsWith('💭 思考：')) return '模型正在推演实现细节，即将输出目标代码文件...';
    if (l.startsWith('$')) return '沙箱正在执行自动化命令校验...';
  }
  return sec.source.includes(':') ? '已载入工作区源码与验收契约，正在推演方案...' : '正在执行当前阶段任务...';
}
