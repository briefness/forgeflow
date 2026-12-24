import fs from 'node:fs';
import path from 'node:path';

export interface MigrationFinding {
  file: string;
  rule: string;
  detail: string;
}

export interface MigrationGuardOptions {
  /** Only intended for legacy/manual callers; defaults to false so AI-authored comments cannot bypass GATE_DESTRUCTIVE_SQL. */
  allowLegacyCommentBypass?: boolean;
}

const DESTRUCTIVE_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'DROP_TABLE',
    regex: /\bDROP\s+TABLE\b/i,
    detail: '检测到 DROP TABLE，可能导致线上存量业务表数据永久丢失（请改用兼容迁移，或通过人工高危卡点 GATE_DESTRUCTIVE_SQL 授权放行）',
  },
  {
    rule: 'DROP_COLUMN',
    regex: /\bALTER\s+TABLE\b[\s\S]{0,120}\bDROP\s+COLUMN\b/i,
    detail: '检测到 DROP COLUMN，建议采用 Expand-Contract 两阶段迁移，或通过人工高危卡点 GATE_DESTRUCTIVE_SQL 授权',
  },
  {
    rule: 'DROP_DATABASE_OR_SCHEMA',
    regex: /\bDROP\s+(?:DATABASE|SCHEMA)\b/i,
    detail: '检测到 DROP DATABASE / DROP SCHEMA，严禁在自动迁移中删除库或 Schema（需通过 GATE_DESTRUCTIVE_SQL 人工授权）',
  },
  {
    rule: 'DESTRUCTIVE_COLUMN_ALTER',
    regex: /\bALTER\s+TABLE\b[\s\S]{0,120}\b(?:MODIFY|ALTER)\s+COLUMN\b/i,
    detail: '检测到 ALTER/MODIFY COLUMN 可能引发锁表或类型截断，建议先评估兼容性并通过 GATE_DESTRUCTIVE_SQL 授权',
  },
  {
    rule: 'DROP_INDEX',
    regex: /\bDROP\s+INDEX\b/i,
    detail: '检测到 DROP INDEX 可能引发查询性能雪崩，请确认无慢查询影响并通过 GATE_DESTRUCTIVE_SQL 授权',
  },
  {
    rule: 'TRUNCATE_TABLE',
    regex: /\bTRUNCATE\s+TABLE?\b/i,
    detail: '检测到 TRUNCATE 清表语句，禁止在自动迁移中执行（需通过 GATE_DESTRUCTIVE_SQL 人工授权）',
  },
  {
    rule: 'UNBOUNDED_DELETE',
    regex: /\bDELETE\s+FROM\s+[A-Za-z0-9_"`.\[\]]+\s*(?:;|$)/i,
    detail: '检测到无 WHERE 条件的全表 DELETE 语句',
  },
];

const ALEMBIC_DESTRUCTIVE_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'DROP_TABLE',
    regex: /\bop\.drop_table\s*\(/,
    detail: '检测到 Alembic op.drop_table() 破坏性删表操作，需通过 GATE_DESTRUCTIVE_SQL 人工授权',
  },
  {
    rule: 'DROP_COLUMN',
    regex: /\bop\.drop_column\s*\(/,
    detail: '检测到 Alembic op.drop_column() 破坏性删列操作，建议采用 Expand-Contract 并经 GATE_DESTRUCTIVE_SQL 授权',
  },
];

const MIGRATION_SCRIPT_RE = /(?:^|\/)(?:migrations|db\/migrations|prisma\/migrations|alembic\/versions)\/[^/]+\.(?:m?js|cjs|ts|py)$/i;

function stripSqlComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, '');
}

const normalizeIdent = (raw: string): string => raw.trim().replace(/^["'`\[]|["'`\]]$/g, '').toLowerCase();

function splitSqlStatements(cleanedSql: string): string[] {
  return cleanedSql
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * Formally verifies whether a DROP TABLE statement at `dropIdx` is part of SQLite's
 * standard lossless atomic table rebuild pattern:
 *   BEGIN [IMMEDIATE|DEFERRED|EXCLUSIVE] ->
 *   CREATE TABLE <tmp> ->
 *   INSERT INTO <tmp> ... SELECT ... FROM <target> (NO WHERE / LIMIT) ->
 *   DROP TABLE <target> ->
 *   ALTER TABLE <tmp> RENAME TO <target> ->
 *   COMMIT
 */
function isSafeAtomicTableRebuild(stmts: string[], dropIdx: number, rawTarget: string): boolean {
  const target = normalizeIdent(rawTarget);
  if (!target) return false;

  const isBegin = (s: string) => /^BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?$/i.test(s);
  const isCommit = (s: string) => /^(?:COMMIT|END)(?:\s+TRANSACTION)?$/i.test(s);

  let beginIdx = -1;
  for (let i = dropIdx - 1; i >= 0; i--) {
    if (isBegin(stmts[i]!)) { beginIdx = i; break; }
    if (isCommit(stmts[i]!)) return false;
  }
  if (beginIdx < 0) return false;

  // Find matching ALTER TABLE <tmp> RENAME TO <target> after dropIdx (before COMMIT)
  let renameIdx = -1;
  let tempTable = '';
  let commitIdx = -1;
  for (let i = dropIdx + 1; i < stmts.length; i++) {
    const s = stmts[i]!;
    if (isCommit(s)) { commitIdx = i; break; }
    if (renameIdx < 0) {
      const m = s.match(/^ALTER\s+TABLE\s+([A-Za-z0-9_"`.\[\]]+)\s+RENAME\s+TO\s+([A-Za-z0-9_"`.\[\]]+)$/i);
      if (m?.[1] && m[2] && normalizeIdent(m[2]) === target && normalizeIdent(m[1]) !== target) {
        tempTable = normalizeIdent(m[1]);
        renameIdx = i;
      }
    }
  }
  if (renameIdx < 0 || commitIdx < 0 || !tempTable) return false;

  // Require CREATE TABLE <tmp> strictly between beginIdx and dropIdx
  let createIdx = -1;
  for (let i = beginIdx + 1; i < dropIdx; i++) {
    const m = stmts[i]!.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_"`.\[\]]+)\b/i);
    if (m?.[1] && normalizeIdent(m[1]) === tempTable) {
      createIdx = i;
      break;
    }
  }
  if (createIdx < 0) return false;

  // Require unfiltered full-table INSERT INTO <tmp> (...) SELECT ... FROM <target> strictly between createIdx and dropIdx
  for (let i = createIdx + 1; i < dropIdx; i++) {
    const s = stmts[i]!;
    const ins = s.match(/^INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z0-9_"`.\[\]]+)(?:\s*\([^)]*\))?\s+SELECT\s+([\s\S]+?)\s+FROM\s+([A-Za-z0-9_"`.\[\]]+)(?:\s+([\s\S]*))?$/i);
    if (!ins?.[1] || !ins[3]) continue;
    if (normalizeIdent(ins[1]) !== tempTable || normalizeIdent(ins[3]) !== target) continue;
    const trailingClause = (ins[4] ?? '').trim();
    if (/\b(?:WHERE|LIMIT|OFFSET)\b/i.test(trailingClause)) return false;
    return true;
  }
  return false;
}

function isSafeAtomicIndexRebuild(stmts: string[], dropIdx: number, rawIndex: string): boolean {
  const idxName = normalizeIdent(rawIndex);
  if (!idxName) return false;
  const isBegin = (s: string) => /^BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?$/i.test(s);
  const isCommit = (s: string) => /^(?:COMMIT|END)(?:\s+TRANSACTION)?$/i.test(s);

  let beginIdx = -1;
  for (let i = dropIdx - 1; i >= 0; i--) {
    if (isBegin(stmts[i]!)) { beginIdx = i; break; }
    if (isCommit(stmts[i]!)) return false;
  }
  if (beginIdx < 0) return false;

  let recreated = false;
  for (let i = dropIdx + 1; i < stmts.length; i++) {
    const s = stmts[i]!;
    if (isCommit(s)) return recreated;
    const m = s.match(/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_"`.\[\]]+)\b/i);
    if (m?.[1] && normalizeIdent(m[1]) === idxName) recreated = true;
  }
  return false;
}

function hasAddNotNullWithoutDefault(cleanedSql: string): boolean {
  for (const s of splitSqlStatements(cleanedSql)) {
    if (!/^ALTER\s+TABLE\s+\S+\s+ADD\s+(?:COLUMN\s+)?/i.test(s)) continue;
    if (/\bNOT\s+NULL\b/i.test(s) && !/\bDEFAULT\b/i.test(s)) return true;
  }
  return false;
}

function hasUnboundedUpdate(content: string): boolean {
  const cleaned = stripSqlComments(content);
  for (const stmt of cleaned.split(';')) {
    const s = stmt.trim();
    if (!/\bUPDATE\s+[A-Za-z0-9_"`.\[\]]+\s+SET\b/i.test(s)) continue;
    if (!/\bWHERE\b/i.test(s)) return true;
  }
  return false;
}

/**
 * Scans workspace SQL migrations and ORM/script migrations for destructive DDL/DML
 * operations so unattended AI iterations never silently wipe or corrupt production data.
 * AI-written inline comments cannot bypass this guard; approval goes through GATE_DESTRUCTIVE_SQL.
 * Formally verified lossless SQLite atomic table/index rebuilds inside BEGIN...COMMIT are allowed.
 */
export function scanDestructiveMigrations(
  workspacePath: string,
  options?: MigrationGuardOptions
): {
  passed: boolean;
  findings: MigrationFinding[];
} {
  const findings: MigrationFinding[] = [];
  if (!fs.existsSync(workspacePath)) return { passed: true, findings };

  const migrationFiles: Array<{ abs: string; rel: string; isSql: boolean }> = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['.git', 'node_modules', 'dist', 'data'].includes(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
        if (entry.name.toLowerCase().endsWith('.sql')) {
          migrationFiles.push({ abs, rel, isSql: true });
        } else if (MIGRATION_SCRIPT_RE.test(rel)) {
          migrationFiles.push({ abs, rel, isSql: false });
        }
      }
    }
  };
  walk(workspacePath);

  for (const { abs, rel, isSql } of migrationFiles) {
    const content = fs.readFileSync(abs, 'utf8');
    if (options?.allowLegacyCommentBypass === true && /--\s*forgeflow:allow-destructive/i.test(content)) {
      continue;
    }
    const seenRules = new Set<string>();
    const add = (rule: string, detail: string) => {
      if (seenRules.has(rule)) return;
      seenRules.add(rule);
      findings.push({ file: rel, rule, detail });
    };

    if (isSql) {
      const cleaned = stripSqlComments(content);
      const stmts = splitSqlStatements(cleaned);
      for (let i = 0; i < stmts.length; i++) {
        const s = stmts[i]!;
        const dropTbl = s.match(/^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_"`.\[\]]+)\b/i);
        if (dropTbl?.[1] && !isSafeAtomicTableRebuild(stmts, i, dropTbl[1])) {
          const rule = DESTRUCTIVE_RULES.find((r) => r.rule === 'DROP_TABLE')!;
          add(rule.rule, rule.detail);
        }
        const dropIdx = s.match(/^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_"`.\[\]]+)\b/i);
        if (dropIdx?.[1] && !isSafeAtomicIndexRebuild(stmts, i, dropIdx[1])) {
          const rule = DESTRUCTIVE_RULES.find((r) => r.rule === 'DROP_INDEX')!;
          add(rule.rule, rule.detail);
        }
      }
      for (const rule of DESTRUCTIVE_RULES) {
        if (rule.rule === 'DROP_TABLE' || rule.rule === 'DROP_INDEX') continue;
        if (rule.regex.test(cleaned)) add(rule.rule, rule.detail);
      }
      if (hasUnboundedUpdate(cleaned)) {
        add('UNBOUNDED_UPDATE', '检测到无 WHERE 条件的全表 UPDATE 语句，可能导致存量业务数据被批量覆盖篡改');
      }
      if (hasAddNotNullWithoutDefault(cleaned)) {
        add('ADD_NOT_NULL_WITHOUT_DEFAULT', '检测到向存量表直接添加无 DEFAULT 的 NOT NULL 字段，可能导致锁表或存量行迁移失败（请先加可空列并回填，或指定默认值，或经 GATE_DESTRUCTIVE_SQL 人工授权）');
      }
    } else {
      for (const rule of DESTRUCTIVE_RULES) {
        if (rule.regex.test(content)) add(rule.rule, rule.detail);
      }
      if (rel.toLowerCase().endsWith('.py')) {
        for (const rule of ALEMBIC_DESTRUCTIVE_RULES) {
          if (rule.regex.test(content)) add(rule.rule, rule.detail);
        }
      }
      if (/\bUPDATE\s+[A-Za-z0-9_"`.\[\]]+\s+SET\b/i.test(content)) {
        for (const m of content.matchAll(/(['"`])((?:\\.|(?!\1)[\s\S]){6,600})\1/g)) {
          const snippet = m[2] ?? '';
          if (/\bUPDATE\s+[A-Za-z0-9_"`.\[\]]+\s+SET\b/i.test(snippet) && hasUnboundedUpdate(snippet)) {
            add('UNBOUNDED_UPDATE', '检测到迁移脚本中存在无 WHERE 条件的全表 UPDATE 语句，可能导致存量数据被批量覆盖篡改');
            break;
          }
        }
      }
    }
  }

  return { passed: findings.length === 0, findings };
}
