import fs from 'node:fs';
import path from 'node:path';

export interface MigrationFinding {
  file: string;
  rule: string;
  detail: string;
}

const DESTRUCTIVE_RULES: { rule: string; regex: RegExp; detail: string }[] = [
  {
    rule: 'DROP_TABLE',
    regex: /\bDROP\s+TABLE\b/i,
    detail: '检测到 DROP TABLE，可能导致线上存量业务表数据永久丢失（请改用兼容迁移或加注释 -- forgeflow:allow-destructive）',
  },
  {
    rule: 'DROP_COLUMN',
    regex: /\bALTER\s+TABLE\b[\s\S]{0,120}\bDROP\s+COLUMN\b/i,
    detail: '检测到 DROP COLUMN，建议采用 Expand-Contract 两阶段迁移，避免灰度期间老代码读库崩溃',
  },
  {
    rule: 'TRUNCATE_TABLE',
    regex: /\bTRUNCATE\s+TABLE?\b/i,
    detail: '检测到 TRUNCATE 清表语句，禁止在自动迁移中执行',
  },
  {
    rule: 'UNBOUNDED_DELETE',
    regex: /\bDELETE\s+FROM\s+[A-Za-z0-9_"`]+\s*;/i,
    detail: '检测到无 WHERE 条件的全表 DELETE 语句',
  },
];

/**
 * Scans workspace SQL migrations for destructive DDL operations so unattended AI
 * iterations (especially v2/v3+) never silently wipe production data.
 */
export function scanDestructiveMigrations(workspacePath: string): {
  passed: boolean;
  findings: MigrationFinding[];
} {
  const findings: MigrationFinding[] = [];
  if (!fs.existsSync(workspacePath)) return { passed: true, findings };

  const sqlFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['.git', 'node_modules', 'dist', 'data'].includes(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.sql')) {
        sqlFiles.push(abs);
      }
    }
  };
  walk(workspacePath);

  for (const abs of sqlFiles) {
    const content = fs.readFileSync(abs, 'utf8');
    if (/--\s*forgeflow:allow-destructive/i.test(content)) {
      continue;
    }
    const rel = path.relative(workspacePath, abs);
    for (const rule of DESTRUCTIVE_RULES) {
      if (rule.regex.test(content)) {
        findings.push({ file: rel, rule: rule.rule, detail: rule.detail });
      }
    }
  }

  return { passed: findings.length === 0, findings };
}
