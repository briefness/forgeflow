/**
 * Cross-Iteration Architecture Drift & Database/API Breaking-Change Guard
 * (`src/core/iteration-drift.ts`).
 *
 * 1) Audits DB/table production standards on EVERY iteration (no FLOAT/DOUBLE money columns,
 *    audit columns id/created_at, snake_case discipline).
 * 2) Snapshots `.pipeline/architecture-baseline.json` (tables, columns, HTTP API routes)
 *    on passing iterations and compares v(N) against v(N-1) to catch breaking schema drops
 *    or removed public API endpoints before promotion.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface TableSchemaInfo {
  columns: Record<string, string>;
}

export interface ArchitectureBaselineSnapshot {
  capturedAt: string;
  iterationNo: number;
  tables: Record<string, TableSchemaInfo>;
  apiRoutes: string[];
}

export interface ArchitectureDriftFinding {
  severity: 'critical' | 'warning' | 'info';
  rule: string;
  target: string;
  detail: string;
}

export interface ArchitectureDriftReport {
  passed: boolean;
  hasBaseline: boolean;
  baselineIterationNo: number | null;
  currentTableCount: number;
  currentRouteCount: number;
  findings: ArchitectureDriftFinding[];
  summary: string;
}

const BASELINE_REL = '.pipeline/architecture-baseline.json';
const MONEY_COL_RE = /(?:price|amount|balance|fee|cost|total|salary|rate|credit|debit|yuan|usd|cents?)/i;
const FLOAT_TYPE_RE = /\b(?:FLOAT|DOUBLE|REAL)\b/i;

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Extracts table & column definitions from `.pipeline/schema.sql` and `migrations/*.sql`.
 */
export function extractSchemaSnapshot(workspacePath: string): Record<string, TableSchemaInfo> {
  const sqlSources: string[] = [];
  const schemaAbs = path.join(workspacePath, '.pipeline/schema.sql');
  if (fs.existsSync(schemaAbs)) {
    sqlSources.push(fs.readFileSync(schemaAbs, 'utf8'));
  }
  const migDirs = [
    path.join(workspacePath, 'migrations'),
    path.join(workspacePath, 'backend/migrations'),
  ];
  for (const dir of migDirs) {
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of files) {
      sqlSources.push(fs.readFileSync(path.join(dir, f), 'utf8'));
    }
  }

  const tables: Record<string, TableSchemaInfo> = {};
  for (const raw of sqlSources) {
    const clean = stripSqlComments(raw);
    const createRe =
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s*\(([\s\S]*?)\)\s*;/gi;
    let m: RegExpExecArray | null = createRe.exec(clean);
    while (m) {
      const tableName = m[1]!.toLowerCase();
      const body = m[2]!;
      const cols: Record<string, string> = tables[tableName]?.columns ?? {};
      for (const rawLine of body.split(/,(?![^()]*\))/)) {
        const line = rawLine.trim();
        if (
          !line ||
          /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT|INDEX|KEY)\b/i.test(line)
        ) {
          continue;
        }
        const colMatch = line.match(/^[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+([a-zA-Z0-9_().,\s]+)/);
        if (colMatch) {
          const colName = colMatch[1]!.toLowerCase();
          const colType = colMatch[2]!.trim().split(/\s+(?:NOT\s+NULL|NULL|DEFAULT|PRIMARY|UNIQUE|REFERENCES|CHECK)/i)[0]!.trim().toUpperCase();
          cols[colName] = colType || 'UNKNOWN';
        }
      }
      tables[tableName] = { columns: cols };
      m = createRe.exec(clean);
    }

    const alterRe =
      /ALTER\s+TABLE\s+[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+ADD\s+(?:COLUMN\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+([a-zA-Z0-9_()]+)/gi;
    let am: RegExpExecArray | null = alterRe.exec(clean);
    while (am) {
      const tableName = am[1]!.toLowerCase();
      const colName = am[2]!.toLowerCase();
      const colType = am[3]!.trim().toUpperCase();
      tables[tableName] = tables[tableName] ?? { columns: {} };
      tables[tableName]!.columns[colName] = colType;
      am = alterRe.exec(clean);
    }
  }
  return tables;
}

/**
 * Extracts public HTTP `/api/...` route signatures from backend source modules.
 */
export function extractApiRouteSnapshot(workspacePath: string): string[] {
  const routes = new Set<string>();
  const scanDirs = [
    path.join(workspacePath, 'src'),
    path.join(workspacePath, 'backend/src'),
  ];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (/\.(?:mjs|js|ts)$/.test(entry.name)) {
        const text = fs.readFileSync(abs, 'utf8');
        // Express / Fastify / Hono style: app.get('/api/...')
        const fwRe = /\.\s*(get|post|put|patch|delete)\s*\(\s*['"`](\/api\/[^'"`\s)]+)['"`]/gi;
        let m: RegExpExecArray | null = fwRe.exec(text);
        while (m) {
          routes.add(`${m[1]!.toUpperCase()} ${m[2]!.replace(/\/+$/, '')}`);
          m = fwRe.exec(text);
        }
        // Native Node HTTP router style: method === 'GET' && pathname === '/api/...'
        const nativeRe =
          /(?:method\s*===\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`][\s\S]{0,80}?(?:pathname|url)[^'"`]{0,30}['"`](\/api\/[^'"`\s?]+)['"`]|(?:pathname|url)[^'"`]{0,30}['"`](\/api\/[^'"`\s?]+)['"`][\s\S]{0,80}?method\s*===\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`])/gi;
        let nm: RegExpExecArray | null = nativeRe.exec(text);
        while (nm) {
          const method = (nm[1] || nm[4] || 'GET').toUpperCase();
          const routePath = (nm[2] || nm[3] || '').replace(/\/+$/, '');
          if (routePath) routes.add(`${method} ${routePath}`);
          nm = nativeRe.exec(text);
        }
      }
    }
  };
  for (const d of scanDirs) walk(d);
  return [...routes].sort();
}

/**
 * Runs DB production-hygiene checks AND cross-iteration breaking-change drift comparison
 * against `.pipeline/architecture-baseline.json` (when present from an earlier iteration).
 */
export function auditIterationArchitectureDrift(
  workspacePath: string,
  options?: { iterationNo?: number; persistBaselineOnPass?: boolean }
): ArchitectureDriftReport {
  const tables = extractSchemaSnapshot(workspacePath);
  const apiRoutes = extractApiRouteSnapshot(workspacePath);
  const findings: ArchitectureDriftFinding[] = [];

  // 1. Universal DB/Table Production Standards Audit (runs on v1 and every iteration)
  for (const [tableName, info] of Object.entries(tables)) {
    const colNames = Object.keys(info.columns);
    if (colNames.length === 0) continue;
    if (!colNames.includes('id')) {
      findings.push({
        severity: 'warning',
        rule: 'DB_MISSING_PRIMARY_KEY_ID',
        target: tableName,
        detail: `表 \`${tableName}\` 缺少标准主键列 \`id\`，建议遵循统一主键规约以支持游标分页与审计追踪。`,
      });
    }
    if (!colNames.includes('created_at') && !tableName.includes('meta') && !tableName.includes('idempotency')) {
      findings.push({
        severity: 'warning',
        rule: 'DB_MISSING_AUDIT_TIMESTAMP',
        target: tableName,
        detail: `表 \`${tableName}\` 缺少标准审计列 \`created_at\`（UTC ISO-8601 / TIMESTAMPTZ）。`,
      });
    }
    for (const [colName, colType] of Object.entries(info.columns)) {
      if (MONEY_COL_RE.test(colName) && FLOAT_TYPE_RE.test(colType)) {
        findings.push({
          severity: 'critical',
          rule: 'DB_FLOAT_MONEY_FORBIDDEN',
          target: `${tableName}.${colName}`,
          detail: `金额/费率字段 \`${tableName}.${colName}\` 使用了浮点类型 \`${colType}\`（存在二进制精度丢失风险），必须改为最小整数单位 (\`INTEGER\`) 或精确 \`DECIMAL(18,8)\`。`,
        });
      }
    }
  }

  // 2. Cross-Iteration Breaking-Change Diff against previous iteration baseline
  const baselineAbs = path.join(workspacePath, BASELINE_REL);
  let baseline: ArchitectureBaselineSnapshot | null = null;
  if (fs.existsSync(baselineAbs)) {
    try {
      baseline = JSON.parse(fs.readFileSync(baselineAbs, 'utf8')) as ArchitectureBaselineSnapshot;
    } catch {
      baseline = null;
    }
  }

  if (baseline) {
    const currRouteSet = new Set(apiRoutes);
    for (const [oldTable, oldInfo] of Object.entries(baseline.tables)) {
      const currTable = tables[oldTable];
      if (!currTable) {
        findings.push({
          severity: 'critical',
          rule: 'SCHEMA_BREAKING_TABLE_DROPPED',
          target: oldTable,
          detail: `跨迭代破坏性变更：历史基线 (v${baseline.iterationNo}) 中的表 \`${oldTable}\` 在当前版本被删除，会导致已有数据丢失或旧服务崩溃。`,
        });
        continue;
      }
      for (const [oldCol, oldType] of Object.entries(oldInfo.columns)) {
        const currType = currTable.columns[oldCol];
        if (!currType) {
          findings.push({
            severity: 'critical',
            rule: 'SCHEMA_BREAKING_COLUMN_DROPPED',
            target: `${oldTable}.${oldCol}`,
            detail: `跨迭代破坏性变更：历史表 \`${oldTable}\` 的列 \`${oldCol}\` 被删除，请改用前向兼容的增量迁移（新增列而非删除旧列）。`,
          });
        } else if (currType !== oldType) {
          findings.push({
            severity: 'warning',
            rule: 'SCHEMA_COLUMN_TYPE_CHANGED',
            target: `${oldTable}.${oldCol}`,
            detail: `列 \`${oldTable}.${oldCol}\` 类型由 \`${oldType}\` 变更为 \`${currType}\`，请确认兼容历史数据迁移。`,
          });
        }
      }
    }

    for (const oldRoute of baseline.apiRoutes) {
      if (!currRouteSet.has(oldRoute)) {
        findings.push({
          severity: 'critical',
          rule: 'API_BREAKING_ROUTE_REMOVED',
          target: oldRoute,
          detail: `跨迭代 API 破坏性变更：历史基线 (v${baseline.iterationNo}) 的公开接口 \`${oldRoute}\` 在当前版本中丢失，可能破坏已有前端或第三方调用方。`,
        });
      }
    }

    const addedTables = Object.keys(tables).filter((t) => !baseline!.tables[t]);
    const addedRoutes = apiRoutes.filter((r) => !baseline!.apiRoutes.includes(r));
    if (addedTables.length > 0 || addedRoutes.length > 0) {
      findings.push({
        severity: 'info',
        rule: 'BACKWARD_COMPATIBLE_EVOLUTION',
        target: 'architecture',
        detail: `检测到前向兼容增量演进：新增表 ${addedTables.length} 张、新增 API 路由 ${addedRoutes.length} 条。`,
      });
    }
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const passed = criticalCount === 0;

  if (passed && options?.persistBaselineOnPass && (Object.keys(tables).length > 0 || apiRoutes.length > 0)) {
    fs.mkdirSync(path.dirname(baselineAbs), { recursive: true });
    const nextSnapshot: ArchitectureBaselineSnapshot = {
      capturedAt: new Date().toISOString(),
      iterationNo: options.iterationNo ?? (baseline ? baseline.iterationNo + 1 : 1),
      tables,
      apiRoutes,
    };
    fs.writeFileSync(baselineAbs, `${JSON.stringify(nextSnapshot, null, 2)}\n`, 'utf8');
  }

  const summary = baseline
    ? passed
      ? `跨迭代架构体检通过（对比 v${baseline.iterationNo} 基线 · ${Object.keys(tables).length} 张表 / ${apiRoutes.length} 条 API 路由，零破坏性变更${warningCount > 0 ? ` · ${warningCount} 项规范建议` : ''}）`
      : `检测到 ${criticalCount} 项跨迭代破坏性变更或数据库规范高危项（对比 v${baseline.iterationNo} 基线）`
    : passed
      ? `数据库与 API 契约体检通过（已建立 v${options?.iterationNo ?? 1} 基线：${Object.keys(tables).length} 张表 / ${apiRoutes.length} 条 API 路由${warningCount > 0 ? ` · ${warningCount} 项规范建议` : ''}）`
      : `检测到 ${criticalCount} 项数据库表设计高危规范违背（如金额字段误用浮点类型）`;

  return {
    passed,
    hasBaseline: Boolean(baseline),
    baselineIterationNo: baseline?.iterationNo ?? null,
    currentTableCount: Object.keys(tables).length,
    currentRouteCount: apiRoutes.length,
    findings,
    summary,
  };
}
