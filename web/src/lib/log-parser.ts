import { t } from '../i18n/index.js';

/**
 * Pure structured parser turning raw runner/sandbox logs into user-friendly
 * activity sections (AI thinking, file creates/edits with line deltas,
 * structured verifier/TAP checklists, milestones, folded retry notices,
 * and real command/error output).
 */

export type FileChangeKind = 'writing' | 'created' | 'modified' | 'patched' | 'read' | 'skipped';

export interface ParsedFileChange {
  path: string;
  kind: FileChangeKind;
  detail: string;
  added?: number;
  removed?: number;
}

export interface ParsedCheckResult {
  passed: boolean;
  category?: string;
  title: string;
  duration?: string;
  detail?: string;
}

export interface ParsedActivityLog {
  objective: string | null;
  engineMeta: string | null;
  command: string | null;
  summary: string | null;
  rootCause: string | null;
  thoughts: string[];
  fileChanges: ParsedFileChange[];
  checks: ParsedCheckResult[];
  milestones: string[];
  inspections: string[];
  notices: string[];
  warnings: string[];
  terminalLines: string[];
  progressHeartbeat: string | null;
  completion: string | null;
  hasStructured: boolean;
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const RETRY_LINE_RE = /^(?:↻\s*|\[[^\]]+\]\s*(?:HTTP\s+\d+|Network\/timeout).*retrying\s*\(\d+\/\d+\)|\[[^\]]+\]\s*单轮输出达到\s*max_tokens\s*上限)/i;
const BOGUS_ROOT_CAUSE_RE = /^(?:<<<|<<<<<<<|---|none|n\/a|null|nil|无|暂无|not\s+applicable|initial\s+implementation\b|first\s+pass\b|greenfield\b|no\s+(?:failure|error|bug)\b|初次实现|首次生成)\b/i;
const HEARTBEAT_LINE_RE = /^⏳\s+/u;
const MILESTONE_LINE_RE = /^(?:🔒|🏷|🚀|⏸|🖥|🎨|🏗|↺|⚡|🏆|🎯|🖼|⚖)\s+/u;
const BENIGN_TAP_WARN_RE = /^(?:#\s*)?(?:\(node:\d+\)\s*ExperimentalWarning:|\(Use `node --trace-warnings)/i;
const LOW_SIGNAL_CONFIG_FILE_RE = /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|tsconfig(?:\.[a-z0-9_-]+)?\.json|\.gitignore|\.eslintrc.*|biome\.json)$/i;
const TERMINAL_JUNK_TAIL_RE = /^(?:Node\.js\s+v\d+\.\d+|[\^~]+|at\s+.+|\(?node:internal\/.+|[{}[\]();,]+)$/i;
const VERIFIER_CHECK_RE = /^([✓✕])\s*\[([^\]]+)\]\s*(.+?)(?:\s*\(([0-9.]+ms)\))?(?:\s*—\s*(.+))?$/;
const TAP_NOISE_RE = /^(?:TAP version \d+|\d+\.\.\d+|#\s*(?:Subtest:|tests\s+\d+|suites\s+\d+|pass\s+\d+|fail\s+\d+|cancelled\s+\d+|skipped\s+\d+|todo\s+\d+|duration_ms\s+))/i;
const TAP_RESULT_RE = /^(\s*)(not ok|ok)\s+\d+\s*-\s*(.+)$/;
const TAP_DIAG_KEY_RE = /^(?:error|expected|actual|operator|code|stack|failureType|cause|message):/i;

function extractDelta(detail: string): { added?: number; removed?: number } {
  const m = detail.match(/\+(\d+)\s*\/\s*-(\d+)/);
  if (!m) return {};
  return { added: Number(m[1]), removed: Number(m[2]) };
}

function splitPathAndDetail(raw: string): { path: string; detail: string } {
  const trimmed = raw.trim();
  const parenIdx = trimmed.indexOf('（');
  const asciiIdx = trimmed.indexOf('(');
  const idx = parenIdx >= 0 && (asciiIdx < 0 || parenIdx < asciiIdx) ? parenIdx : asciiIdx;
  if (idx > 0) {
    const fp = trimmed.slice(0, idx).trim();
    const detail = trimmed.slice(idx).replace(/^[（(]\s*|\s*[）)]$/g, '').trim();
    return { path: fp, detail };
  }
  return { path: trimmed, detail: '' };
}

function cleanRetryNotice(line: string): string {
  if (line.startsWith('↻')) return line.slice(1).trim();
  const cont = line.match(/自动无缝续写\s*\((\d+\/\d+)\)/);
  if (cont) return t(`内容较长，已自动无缝续写 (${cont[1]})`, `Long output auto-continued (${cont[1]})`);
  const m = line.match(/retrying\s*\((\d+\/\d+)\)\s*in\s*(\d+)ms/i);
  if (m) {
    const sec = (Number(m[2]) / 1000).toFixed(1);
    return t(`网络临时波动，约 ${sec}s 后自动重试 (${m[1]})`, `Transient network hiccup, retrying in ${sec}s (${m[1]})`);
  }
  return line;
}

function canonicalSelfCheckKey(cmd: string): string {
  const norm = cmd.trim().replace(/\s+/g, ' ');
  if (/^(?:npm\s+run\s+test|node\s+--test(?:\s+--test-force-exit)?(?:\s+tests\/acceptance\.test\.m?js)?)$/i.test(norm)) {
    return 'suite:acceptance';
  }
  if (/^(?:npm\s+run\s+typecheck|node\s+scripts\/typecheck\.m?js)$/i.test(norm)) {
    return 'suite:typecheck';
  }
  return norm;
}

function sanitizeSelfCheckReason(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (/^>\s+|\bnode:internal\/|^(?:[A-Za-z0-9_$.<>]+\s*)?\((?:file:\/\/|node:)|^'testCodeFailure'$|^[{}[\]();,:'"`/\\+-]{1,8}$/i.test(s)) {
    return '';
  }
  return s;
}

export function isTransientRetryChunk(text: string): boolean {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => RETRY_LINE_RE.test(l));
}

export function parseActivityLog(rawText: string): ParsedActivityLog {
  const result: ParsedActivityLog = {
    objective: null,
    engineMeta: null,
    command: null,
    summary: null,
    rootCause: null,
    thoughts: [],
    fileChanges: [],
    checks: [],
    milestones: [],
    inspections: [],
    notices: [],
    warnings: [],
    terminalLines: [],
    progressHeartbeat: null,
    completion: null,
    hasStructured: false,
  };

  const thoughtSet = new Set<string>();
  const fileMap = new Map<string, ParsedFileChange>();
  const noticeSet = new Set<string>();
  const warningSet = new Set<string>();
  const milestoneSet = new Set<string>();
  let activeCommand: string | null = null;
  const selfCheckIndexByCmd = new Map<string, number>();

  const upsertFile = (rawPath: string, kind: FileChangeKind, detailOverride?: string) => {
    const { path: fp, detail: parsedDetail } = splitPathAndDetail(rawPath);
    if (!fp) return;
    const detail = detailOverride ?? parsedDetail;
    const delta = extractDelta(detail);
    const prev = fileMap.get(fp);
    const priority: Record<FileChangeKind, number> = { read: 1, skipped: 2, writing: 3, patched: 4, modified: 5, created: 6 };
    if (prev && priority[prev.kind] > priority[kind]) {
      if (detail && !prev.detail) prev.detail = detail;
      return;
    }
    fileMap.set(fp, {
      path: fp,
      kind,
      detail: detail || prev?.detail || '',
      added: delta.added ?? prev?.added,
      removed: delta.removed ?? prev?.removed,
    });
  };

  const pushMilestone = (msg: string) => {
    const clean = msg.trim();
    if (clean && !milestoneSet.has(clean)) {
      milestoneSet.add(clean);
      result.milestones.push(clean);
    }
  };

  const rawLines = rawText.replace(ANSI_ESCAPE_RE, '').split(/\r?\n/);
  const hasIndentedTapSubtests = rawLines.some((l) => /^\s{2,}(?:not ok|ok)\s+\d+\s*-/.test(l));
  let inTapYaml = false;
  let tapYamlLines: string[] = [];
  let tapYamlFailed = false;
  let pendingTapDurationIdx = -1;

  const flushTapYaml = () => {
    if (tapYamlFailed && tapYamlLines.length) {
      const meaningful = tapYamlLines.filter((yl) => !/^(?:duration_ms:|type:\s*'(?:test|suite)'|location:)/i.test(yl));
      if (meaningful.length) result.terminalLines.push(...meaningful);
    }
    inTapYaml = false;
    tapYamlLines = [];
    tapYamlFailed = false;
    pendingTapDurationIdx = -1;
  };

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line || BENIGN_TAP_WARN_RE.test(line)) continue;

    if (inTapYaml) {
      if (line === '...') {
        flushTapYaml();
        continue;
      }
      const dm = line.match(/^duration_ms:\s*([0-9.]+)/i);
      if (dm?.[1] && pendingTapDurationIdx >= 0 && result.checks[pendingTapDurationIdx]) {
        result.checks[pendingTapDurationIdx]!.duration = `${Number(dm[1]).toFixed(1)}ms`;
      }
      if (TAP_DIAG_KEY_RE.test(line)) tapYamlFailed = true;
      tapYamlLines.push(line);
      continue;
    }

    if (line === '---' && (result.checks.length > 0 || hasIndentedTapSubtests)) {
      inTapYaml = true;
      tapYamlLines = [];
      tapYamlFailed = Boolean(result.checks.at(-1) && !result.checks.at(-1)!.passed);
      pendingTapDurationIdx = result.checks.length - 1;
      continue;
    }

    if (line.startsWith('▶ 任务目标：')) {
      result.objective = line.slice('▶ 任务目标：'.length).trim();
      continue;
    }
    if (line.startsWith('↳ 模型引擎：') || line.startsWith('↳ ')) {
      result.engineMeta = line.replace(/^↳\s*(?:模型引擎：)?/, '').trim();
      continue;
    }
    if (line.startsWith('📋 方案摘要：')) {
      const nextSum = line.slice('📋 方案摘要：'.length).trim();
      const isMechanicalFallback = /^已完成 .+ 的(?:生成与更新|编码与校验)/.test(nextSum);
      if (!result.summary || !isMechanicalFallback || /^已完成 .+ 的(?:生成与更新|编码与校验)/.test(result.summary)) {
        result.summary = nextSum;
      }
      continue;
    }
    if (line.startsWith('🔍 根因诊断：')) {
      const val = line.slice('🔍 根因诊断：'.length).trim();
      if (val && !BOGUS_ROOT_CAUSE_RE.test(val)) result.rootCause = val;
      continue;
    }
    if (line.startsWith('💭 思考：') || line.startsWith('💭 思考:')) {
      const t = line.replace(/^💭\s*思考[：:]\s*/, '').trim();
      if (t && !thoughtSet.has(t)) {
        thoughtSet.add(t);
        result.thoughts.push(t);
      }
      continue;
    }
    if (line === '💭 模型已完成方案推演') continue;

    if (line.startsWith('$ ')) {
      const cmd = line.slice(2).trim();
      activeCommand = cmd || activeCommand;
      if (!result.command) result.command = cmd;
      continue;
    }

    const secBanner = line.match(/^──\s*\[[^\]]+\]\s*(.+?)\s*──$/);
    if (secBanner?.[1]) {
      pushMilestone(secBanner[1]);
      continue;
    }

    const verifierChk = line.match(VERIFIER_CHECK_RE);
    if (verifierChk?.[2] && verifierChk[3]) {
      result.checks.push({
        passed: verifierChk[1] === '✓',
        category: verifierChk[2].trim(),
        title: verifierChk[3].trim(),
        duration: verifierChk[4]?.trim(),
        detail: verifierChk[5]?.trim(),
      });
      continue;
    }

    const tapMatch = rawLine.match(TAP_RESULT_RE);
    if (tapMatch?.[2] && tapMatch[3]) {
      const indent = tapMatch[1]?.length ?? 0;
      const passed = tapMatch[2] === 'ok';
      if (!hasIndentedTapSubtests || indent > 0 || !passed) {
        result.checks.push({
          passed,
          category: t('验收测试', 'Acceptance Test'),
          title: tapMatch[3].trim(),
        });
      }
      continue;
    }
    if (TAP_NOISE_RE.test(line)) continue;

    const writingMatch = line.match(/^📄\s*(?:正在编写文件|正在生成文件|编写进度)[：:]\s*(.+)$/);
    if (writingMatch?.[1]) {
      upsertFile(writingMatch[1], 'writing');
      continue;
    }
    const patchStartMatch = line.match(/^✎\s*(?:正在生成增量补丁|补丁进度)[：:]\s*(.+)$/);
    if (patchStartMatch?.[1]) {
      upsertFile(patchStartMatch[1], 'writing', line.includes('补丁进度') ? undefined : t('正在生成增量补丁', 'Generating patch'));
      continue;
    }
    const createdMatch = line.match(/^✓\s*(?:已新建文件|已写入文件|已生成文件)[：:]\s*(.+)$/);
    if (createdMatch?.[1]) {
      upsertFile(createdMatch[1], 'created');
      continue;
    }
    const modifiedMatch = line.match(/^✎\s*已修改文件[：:]\s*(.+)$/);
    if (modifiedMatch?.[1]) {
      upsertFile(modifiedMatch[1], 'modified');
      continue;
    }
    const patchedMatch = line.match(/^✎\s*已应用(?:纠偏)?增量补丁[：:]\s*(.+)$/);
    if (patchedMatch?.[1]) {
      upsertFile(patchedMatch[1], 'patched');
      continue;
    }
    const readMatch = line.match(/^📖\s*读取文件[：:]\s*(.+)$/);
    if (readMatch?.[1]) {
      upsertFile(readMatch[1], 'read');
      continue;
    }
    const skipMatch = line.match(/^(?:ⓘ|⚠)\s*(?:已自动跳过|已跳过)[^：:]*[：:]\s*(.+)$/);
    if (skipMatch?.[1]) {
      upsertFile(skipMatch[1], 'skipped', t('只读/锁定文件已跳过', 'Read-only / locked file skipped'));
      continue;
    }
    if (line.startsWith('🔍 搜索代码：') || line.startsWith('📂 浏览目录：')) {
      if (!result.inspections.includes(line)) result.inspections.push(line);
      continue;
    }
    if (line.startsWith('✓ 阶段生成完成') || line.startsWith('✓ 阶段核验完成') || line.startsWith('✓ 里程碑 ') || line.startsWith('✓ 第 ')) {
      result.completion = line.replace(/^✓\s*/, '').trim();
      continue;
    }
    if (line.startsWith('✓ 已选定概念方案')) {
      pushMilestone(line);
      continue;
    }
    if (line === '✓ 命令校验通过') {
      const cmdTitle = activeCommand ?? result.command ?? t('命令校验通过', 'Command check passed');
      const cmdKey = canonicalSelfCheckKey(cmdTitle);
      const prevIdx = selfCheckIndexByCmd.get(cmdKey);
      if (prevIdx !== undefined && result.checks[prevIdx]) {
        const wasFailed = !result.checks[prevIdx]!.passed;
        result.checks[prevIdx] = {
          passed: true,
          category: t('自检命令', 'Self-Check'),
          title: cmdTitle,
          ...(wasFailed ? { detail: t('自检发现问题后已自动修正并通过', 'Auto-fixed and passed on retry') } : {}),
        };
      } else {
        selfCheckIndexByCmd.set(cmdKey, result.checks.length);
        result.checks.push({ passed: true, category: t('自检命令', 'Self-Check'), title: cmdTitle });
      }
      continue;
    }
    const failChk = line.match(/^⚠\s*命令校验未通过(?:[：:]\s*(.*))?$/);
    if (failChk) {
      const cmdTitle = activeCommand ?? result.command ?? t('命令自检', 'Self-Check');
      const cmdKey = canonicalSelfCheckKey(cmdTitle);
      const cleanReason = sanitizeSelfCheckReason(failChk[1] ?? '');
      const entry: ParsedCheckResult = {
        passed: false,
        category: t('自检命令', 'Self-Check'),
        title: cmdTitle,
        detail: cleanReason || t('自检未通过，Agent 正在读取报错并自动修复…', 'Check failed — agent is diagnosing and auto-fixing…'),
      };
      const prevIdx = selfCheckIndexByCmd.get(cmdKey);
      if (prevIdx !== undefined && result.checks[prevIdx]) {
        result.checks[prevIdx] = entry;
      } else {
        selfCheckIndexByCmd.set(cmdKey, result.checks.length);
        result.checks.push(entry);
      }
      continue;
    }
    if (HEARTBEAT_LINE_RE.test(line)) {
      result.progressHeartbeat = line.replace(/^⏳\s*/u, '').trim();
      continue;
    }
    if (MILESTONE_LINE_RE.test(line)) {
      pushMilestone(line);
      continue;
    }
    if (RETRY_LINE_RE.test(line)) {
      const cleaned = cleanRetryNotice(line);
      if (!noticeSet.has(cleaned)) {
        noticeSet.add(cleaned);
        result.notices.push(cleaned);
      }
      continue;
    }
    if (line.startsWith('🛠 ') || line.startsWith('ⓘ ')) {
      const cleaned = line.replace(/^(?:🛠|ⓘ)\s*/u, '').trim();
      if (cleaned && !noticeSet.has(cleaned)) {
        noticeSet.add(cleaned);
        result.notices.push(cleaned);
      }
      continue;
    }
    if (line.startsWith('⚠ ')) {
      const cleaned = line.replace(/^⚠\s*/u, '').trim();
      if (cleaned && !warningSet.has(cleaned)) {
        warningSet.add(cleaned);
        result.warnings.push(cleaned);
      }
      continue;
    }

    result.terminalLines.push(line);
  }
  if (inTapYaml) flushTapYaml();

  result.fileChanges = [...fileMap.values()];
  const hasMutatedOrDone =
    Boolean(result.completion) ||
    result.fileChanges.some((f) => f.kind !== 'read' && f.kind !== 'skipped');
  if (hasMutatedOrDone) {
    result.progressHeartbeat = null;
  }
  result.hasStructured = Boolean(
    result.objective ||
    result.summary ||
    result.rootCause ||
    result.thoughts.length ||
    result.fileChanges.length ||
    result.checks.length ||
    result.milestones.length ||
    result.inspections.length ||
    result.notices.length ||
    result.warnings.length ||
    result.progressHeartbeat ||
    result.completion
  );
  return result;
}

function cleanHumanSummaryText(raw: string): string {
  return raw.replace(/^\[[^\]]*Tool-Loop[^\]]*\]\s*/i, '').trim();
}

function pickBestTerminalHeadline(lines: string[]): string | null {
  if (!lines.length) return null;
  const errLine = lines.find((l) =>
    /(?:AssertionError|SyntaxError|TypeError|ReferenceError|RangeError|error TS\d+|\bERR_[A-Z0-9_]+\b|throw new Error|\bError:)/i.test(l)
  );
  if (errLine) {
    return errLine.replace(/^throw new Error\((['"`]?)(.+)\1\);?$/, '$2').trim();
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim();
    if (!l || TERMINAL_JUNK_TAIL_RE.test(l) || /^file:\/\/\/.*:\d+$/.test(l)) continue;
    if (/^\[healthcheck\].*PASSED/i.test(l)) return t('服务健康探针实测通过 (HTTP 200 OK)', 'Live health probe passed (200 OK)');
    if (/^\[mobile-migrate\]\s*ACID schema ready/i.test(l)) return t('数据库 Schema 与迁移校验就绪', 'Database ACID schema migration ready');
    if (/^\[deploy-eas-stage\]/i.test(l)) return t('预发环境沙箱产物部署就绪', 'Staging sandbox release artifact ready');
    if (/^\[mobile-build\]/i.test(l)) return t('移动端生产包与资源校验完成', 'Mobile production bundle verified');
    const tc = l.match(/^\[typecheck\]\s*Verified\s+(.+)$/i);
    if (tc?.[1]) return t(`静态语法与类型校验通过（${tc[1]}）`, `Static typecheck passed (${tc[1]})`);
    return l;
  }
  return lines[0] ?? null;
}

export function summarizeParsedActivity(parsed: ParsedActivityLog, isRunning = false): string {
  const mutated = parsed.fileChanges.filter((f) => f.kind !== 'read' && f.kind !== 'skipped');
  const writing = [...mutated].reverse().find((f) => f.kind === 'writing');
  if (writing && (isRunning || mutated.every((f) => f.kind === 'writing'))) {
    if (!isRunning && parsed.summary) return cleanHumanSummaryText(parsed.summary);
    return t(
      `正在编写 ${writing.path}${writing.detail ? `（${writing.detail}）` : '…'}`,
      `Writing ${writing.path}${writing.detail ? ` (${writing.detail})` : '…'}`
    );
  }

  const isCompletedAgentTurn = !isRunning && Boolean(parsed.engineMeta && parsed.completion);
  const isSelfCheckCategory = (cat?: string) => cat === '自检命令' || cat === 'Self-Check';
  const formatSingleCheckHeadline = (c: ParsedCheckResult, separator = '：'): string => {
    if (c.detail) return `${c.title}${separator}${c.detail}`;
    const showCat =
      c.category &&
      c.category !== '验收测试' &&
      c.category !== 'Acceptance Test' &&
      !isSelfCheckCategory(c.category);
    const prefix = showCat ? `[${c.category}] ` : '';
    return `${prefix}${c.title}`;
  };

  const failedChecks = parsed.checks.filter(
    (c) => !c.passed && (!isCompletedAgentTurn || !isSelfCheckCategory(c.category))
  );
  if (failedChecks.length > 0) {
    if (failedChecks.length === 1 && failedChecks[0]) {
      return formatSingleCheckHeadline(failedChecks[0], '：');
    }
    return t(
      `发现 ${failedChecks.length} 项未通过（共 ${parsed.checks.length} 项校验）`,
      `${failedChecks.length} failed out of ${parsed.checks.length} checks`
    );
  }

  if (!isRunning && parsed.summary) {
    const cleanSum = cleanHumanSummaryText(parsed.summary);
    if (cleanSum) return cleanSum;
  }

  if (!isRunning && parsed.checks.length > 0 && mutated.length === 0) {
    if (parsed.checks.length === 1 && parsed.checks[0]?.passed) {
      return formatSingleCheckHeadline(parsed.checks[0], ' — ');
    }
    return t(
      `${parsed.checks.length}/${parsed.checks.length} 项校验全部通过`,
      `${parsed.checks.length}/${parsed.checks.length} checks passed`
    );
  }

  const finishedFiles = mutated.filter((f) => f.kind !== 'writing');
  if (finishedFiles.length > 0) {
    const primary =
      finishedFiles.find((f) => !LOW_SIGNAL_CONFIG_FILE_RE.test(f.path)) ??
      finishedFiles[finishedFiles.length - 1]!;
    if (finishedFiles.length === 1) {
      const verb =
        primary.kind === 'created'
          ? t('已新建', 'Created')
          : primary.kind === 'patched'
            ? t('已打补丁', 'Patched')
            : t('已修改', 'Modified');
      const delta =
        primary.added !== undefined && primary.removed !== undefined
          ? ` (+${primary.added} / -${primary.removed})`
          : '';
      return `${verb} ${primary.path}${delta}`;
    }
    const totalAdded = finishedFiles.reduce((s, f) => s + (f.added ?? 0), 0);
    const totalRemoved = finishedFiles.reduce((s, f) => s + (f.removed ?? 0), 0);
    const delta = totalAdded > 0 || totalRemoved > 0 ? ` (+${totalAdded} / -${totalRemoved})` : '';
    const baseName = primary.path.split('/').pop() || primary.path;
    return t(
      `已产出 ${baseName} 等 ${finishedFiles.length} 个文件${delta}`,
      `Updated ${baseName} and ${finishedFiles.length - 1} other files${delta}`
    );
  }

  if (parsed.checks.length > 0) {
    return t(
      `${parsed.checks.length}/${parsed.checks.length} 项校验通过`,
      `${parsed.checks.length}/${parsed.checks.length} checks passed`
    );
  }
  if (!isRunning && parsed.completion) return parsed.completion;
  if (parsed.summary) return cleanHumanSummaryText(parsed.summary);
  if (parsed.milestones.length) return parsed.milestones[parsed.milestones.length - 1]!;
  if (isRunning && parsed.progressHeartbeat) return parsed.progressHeartbeat;
  if (parsed.thoughts.length) {
    const last = parsed.thoughts[parsed.thoughts.length - 1]!;
    return isRunning ? t(`思考中：${last}`, `Thinking: ${last}`) : (parsed.objective ?? last);
  }
  const termHeadline = pickBestTerminalHeadline(parsed.terminalLines);
  if (isRunning && termHeadline) return termHeadline;
  if (parsed.warnings.length) return parsed.warnings[parsed.warnings.length - 1]!;
  if (termHeadline) return termHeadline;
  if (parsed.objective) return parsed.objective;
  if (parsed.notices.length) return parsed.notices[parsed.notices.length - 1]!;
  return isRunning ? t('正在执行当前阶段任务…', 'Executing current stage…') : t('已完成执行', 'Execution complete');
}
