import fs from 'node:fs';
import path from 'node:path';

export interface FreezeWindowEvaluation {
  frozen: boolean;
  matchedRule: string | null;
  reason: string;
}

const DAY_MAP: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function parseHm(hm: string): number | null {
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Evaluates aviation/finance-style release freeze windows.
 * Supported comma-separated rules:
 *  - "Fri 17:00-23:59,Sat 00:00-23:59,Sun 00:00-23:59"
 *  - "daily 22:00-08:00" (supports overnight wrap)
 *  - "always" (emergency global production lock)
 */
export function evaluateFreezeWindow(
  rawRules: string | null | undefined,
  now: Date = new Date()
): FreezeWindowEvaluation {
  const rulesStr = (rawRules ?? process.env.FORGEFLOW_FREEZE_WINDOWS ?? '').trim();
  if (!rulesStr) {
    return { frozen: false, matchedRule: null, reason: '未配置发布冻结窗' };
  }

  const day = now.getDay(); // 0=Sun .. 6=Sat
  const curMin = now.getHours() * 60 + now.getMinutes();

  for (const part of rulesStr.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (part.toLowerCase() === 'always') {
      return {
        frozen: true,
        matchedRule: part,
        reason: '当前处于全局发布冻结状态 (always)，需管理员破窗审批或解除冻结后上线',
      };
    }

    const m = part.match(/^([a-zA-Z]+)\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
    if (!m) continue;
    const dayToken = m[1]!.toLowerCase();
    const startMin = parseHm(m[2]!);
    const endMin = parseHm(m[3]!);
    if (startMin === null || endMin === null) continue;

    const dayMatches =
      dayToken === 'daily' || dayToken === 'all' || DAY_MAP[dayToken.slice(0, 3)] === day;
    if (!dayMatches) continue;

    const inRange =
      startMin <= endMin
        ? curMin >= startMin && curMin <= endMin
        : curMin >= startMin || curMin <= endMin;

    if (inRange) {
      return {
        frozen: true,
        matchedRule: part,
        reason: `命中发布冻结窗规则「${part}」，为保护生产稳定已自动暂停发版（紧急 P0 热修可自动破窗，或由管理员手动放行）`,
      };
    }
  }

  return { frozen: false, matchedRule: null, reason: '当前不在发布冻结窗口内' };
}

// ---- OpenFeature-Compatible Project Feature Flags (instant kill-switch decoupling deploy from release) ----

export interface FeatureFlagRecord {
  key: string;
  enabled: boolean;
  rolloutPercent: number;
  description: string;
  updatedAt: string;
  updatedBy: string;
}

const FLAGS_FILE = '.pipeline/feature-flags.json';

export function listFeatureFlags(workspacePath: string): FeatureFlagRecord[] {
  const filePath = path.join(workspacePath, FLAGS_FILE);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { flags?: FeatureFlagRecord[] };
    return Array.isArray(parsed.flags) ? parsed.flags : [];
  } catch {
    return [];
  }
}

export function upsertFeatureFlag(
  workspacePath: string,
  input: {
    key: string;
    enabled: boolean;
    rolloutPercent?: number;
    description?: string;
    actor?: string;
  }
): FeatureFlagRecord[] {
  const cleanKey = input.key.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{1,63}$/.test(cleanKey)) {
    throw new Error('特性开关 Key 仅支持小写字母、数字、下划线或短横线，且须以字母开头');
  }
  const rolloutPercent = Math.max(0, Math.min(100, Math.round(Number(input.rolloutPercent ?? (input.enabled ? 100 : 0)))));
  const existing = listFeatureFlags(workspacePath);
  const record: FeatureFlagRecord = {
    key: cleanKey,
    enabled: Boolean(input.enabled),
    rolloutPercent,
    description: (input.description ?? '').trim().slice(0, 200),
    updatedAt: new Date().toISOString(),
    updatedBy: input.actor ?? 'human-operator',
  };

  const next = [record, ...existing.filter((f) => f.key !== cleanKey)].sort((a, b) =>
    a.key.localeCompare(b.key)
  );
  fs.mkdirSync(path.join(workspacePath, '.pipeline'), { recursive: true });
  fs.writeFileSync(
    path.join(workspacePath, FLAGS_FILE),
    `${JSON.stringify({ updatedAt: new Date().toISOString(), flags: next }, null, 2)}\n`,
    'utf8'
  );
  return next;
}

export function deleteFeatureFlag(workspacePath: string, key: string): FeatureFlagRecord[] {
  const cleanKey = key.trim().toLowerCase();
  const next = listFeatureFlags(workspacePath).filter((f) => f.key !== cleanKey);
  fs.mkdirSync(path.join(workspacePath, '.pipeline'), { recursive: true });
  fs.writeFileSync(
    path.join(workspacePath, FLAGS_FILE),
    `${JSON.stringify({ updatedAt: new Date().toISOString(), flags: next }, null, 2)}\n`,
    'utf8'
  );
  return next;
}

export function buildFeatureFlagEnv(workspacePath: string): Record<string, string> {
  const flags = listFeatureFlags(workspacePath);
  if (flags.length === 0) return {};
  const map: Record<string, { enabled: boolean; rolloutPercent: number }> = {};
  const env: Record<string, string> = {};
  for (const f of flags) {
    map[f.key] = { enabled: f.enabled, rolloutPercent: f.rolloutPercent };
    env[`FF_FLAG_${f.key.toUpperCase().replace(/-/g, '_')}`] = f.enabled ? 'true' : 'false';
  }
  env.FORGEFLOW_FLAGS_JSON = JSON.stringify(map);
  return env;
}
