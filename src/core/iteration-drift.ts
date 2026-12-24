import fs from 'node:fs';
import path from 'node:path';

export interface TableSchemaInfo { columns: Record<string, string>; }
export interface ArchitectureBaselineSnapshot { capturedAt: string; iterationNo: number; tables: Record<string, TableSchemaInfo>; apiRoutes: string[]; }
export interface ArchitectureDriftFinding { severity: 'critical' | 'warning' | 'info'; rule: string; target: string; detail: string; }
export interface ArchitectureDriftReport {
  passed: boolean; hasBaseline: boolean; baselineIterationNo: number | null;
  currentTableCount: number; currentRouteCount: number; findings: ArchitectureDriftFinding[]; summary: string;
}

const BASELINE_REL = '.pipeline/architecture-baseline.json';
const MONEY_COL_RE = /(?:price|amount|balance|fee|cost|total|salary|rate|credit|debit|yuan|usd|cents?)/i;
const FLOAT_TYPE_RE = /\b(?:FLOAT|DOUBLE|REAL)\b/i;

export function extractSchemaSnapshot(workspacePath: string): Record<string, TableSchemaInfo> {
  const sources: string[] = [];
  const schemaAbs = path.join(workspacePath, '.pipeline/schema.sql');
  if (fs.existsSync(schemaAbs)) sources.push(fs.readFileSync(schemaAbs, 'utf8'));
  for (const dir of [path.join(workspacePath, 'migrations'), path.join(workspacePath, 'backend/migrations')]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) sources.push(fs.readFileSync(path.join(dir, f), 'utf8'));
  }

  const tables: Record<string, TableSchemaInfo> = {};
  for (const raw of sources) {
    const clean = raw.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of clean.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s*\(([\s\S]*?)\)\s*;/gi)) {
      const tbl = m[1]!.toLowerCase();
      const cols: Record<string, string> = tables[tbl]?.columns ?? {};
      for (const rawLine of m[2]!.split(/,(?![^()]*\))/)) {
        const line = rawLine.trim();
        if (!line || /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT|INDEX|KEY)\b/i.test(line)) continue;
        const cm = line.match(/^[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+([a-zA-Z0-9_().,\s]+)/);
        if (cm) cols[cm[1]!.toLowerCase()] = cm[2]!.trim().split(/\s+(?:NOT\s+NULL|NULL|DEFAULT|PRIMARY|UNIQUE|REFERENCES|CHECK)/i)[0]!.trim().toUpperCase() || 'UNKNOWN';
      }
      tables[tbl] = { columns: cols };
    }
    for (const am of clean.matchAll(/ALTER\s+TABLE\s+[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+ADD\s+(?:COLUMN\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+([a-zA-Z0-9_()]+)/gi)) {
      const tbl = am[1]!.toLowerCase();
      (tables[tbl] ??= { columns: {} }).columns[am[2]!.toLowerCase()] = am[3]!.trim().toUpperCase();
    }
  }
  return tables;
}

export function extractApiRouteSnapshot(workspacePath: string): string[] {
  const routes = new Set<string>();
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (/\.(?:mjs|js|ts)$/.test(e.name)) {
        const text = fs.readFileSync(abs, 'utf8');
        for (const m of text.matchAll(/\.\s*(get|post|put|patch|delete)\s*\(\s*['"`](\/api\/[^'"`\s)]+)['"`]/gi)) {
          routes.add(`${m[1]!.toUpperCase()} ${m[2]!.replace(/\/+$/, '')}`);
        }
        for (const nm of text.matchAll(/(?:method\s*===\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`][\s\S]{0,80}?(?:pathname|url)[^'"`]{0,30}['"`](\/api\/[^'"`\s?]+)['"`]|(?:pathname|url)[^'"`]{0,30}['"`](\/api\/[^'"`\s?]+)['"`][\s\S]{0,80}?method\s*===\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`])/gi)) {
          const p = (nm[2] || nm[3] || '').replace(/\/+$/, '');
          if (p) routes.add(`${(nm[1] || nm[4] || 'GET').toUpperCase()} ${p}`);
        }
      }
    }
  };
  walk(path.join(workspacePath, 'src'));
  walk(path.join(workspacePath, 'backend/src'));
  return [...routes].sort();
}

export function auditIterationArchitectureDrift(
  workspacePath: string,
  options?: { iterationNo?: number; persistBaselineOnPass?: boolean }
): ArchitectureDriftReport {
  const tables = extractSchemaSnapshot(workspacePath);
  const apiRoutes = extractApiRouteSnapshot(workspacePath);
  const findings: ArchitectureDriftFinding[] = [];
  const push = (severity: ArchitectureDriftFinding['severity'], rule: string, target: string, detail: string) =>
    findings.push({ severity, rule, target, detail });

  for (const [tbl, info] of Object.entries(tables)) {
    const cols = Object.keys(info.columns);
    if (!cols.length) continue;
    if (!cols.includes('id')) push('warning', 'DB_MISSING_PRIMARY_KEY_ID', tbl, `表 \`${tbl}\` 缺少标准主键列 \`id\`，建议遵循统一主键规约以支持游标分页与审计追踪。`);
    if (!cols.includes('created_at') && !tbl.includes('meta') && !tbl.includes('idempotency')) {
      push('warning', 'DB_MISSING_AUDIT_TIMESTAMP', tbl, `表 \`${tbl}\` 缺少标准审计列 \`created_at\`（UTC ISO-8601 / TIMESTAMPTZ）。`);
    }
    for (const [col, typ] of Object.entries(info.columns)) {
      if (MONEY_COL_RE.test(col) && FLOAT_TYPE_RE.test(typ)) {
        push('critical', 'DB_FLOAT_MONEY_FORBIDDEN', `${tbl}.${col}`, `金额/费率字段 \`${tbl}.${col}\` 使用了浮点类型 \`${typ}\`（存在二进制精度丢失风险），必须改为最小整数单位 (\`INTEGER\`) 或精确 \`DECIMAL(18,8)\`。`);
      }
    }
  }

  const baselineAbs = path.join(workspacePath, BASELINE_REL);
  let baseline: ArchitectureBaselineSnapshot | null = null;
  if (fs.existsSync(baselineAbs)) { try { baseline = JSON.parse(fs.readFileSync(baselineAbs, 'utf8')) as ArchitectureBaselineSnapshot; } catch { baseline = null; } }

  if (baseline) {
    const currRoutes = new Set(apiRoutes);
    for (const [oldTbl, oldInfo] of Object.entries(baseline.tables)) {
      const currTbl = tables[oldTbl];
      if (!currTbl) { push('critical', 'SCHEMA_BREAKING_TABLE_DROPPED', oldTbl, `跨迭代破坏性变更：历史基线 (v${baseline.iterationNo}) 中的表 \`${oldTbl}\` 在当前版本被删除，会导致已有数据丢失或旧服务崩溃。`); continue; }
      for (const [oldCol, oldType] of Object.entries(oldInfo.columns)) {
        const currType = currTbl.columns[oldCol];
        if (!currType) push('critical', 'SCHEMA_BREAKING_COLUMN_DROPPED', `${oldTbl}.${oldCol}`, `跨迭代破坏性变更：历史表 \`${oldTbl}\` 的列 \`${oldCol}\` 被删除，请改用前向兼容的增量迁移（新增列而非删除旧列）。`);
        else if (currType !== oldType) push('warning', 'SCHEMA_COLUMN_TYPE_CHANGED', `${oldTbl}.${oldCol}`, `列 \`${oldTbl}.${oldCol}\` 类型由 \`${oldType}\` 变更为 \`${currType}\`，请确认兼容历史数据迁移。`);
      }
    }
    for (const r of baseline.apiRoutes) {
      if (!currRoutes.has(r)) push('critical', 'API_BREAKING_ROUTE_REMOVED', r, `跨迭代 API 破坏性变更：历史基线 (v${baseline.iterationNo}) 的公开接口 \`${r}\` 在当前版本中丢失，可能破坏已有前端或第三方调用方。`);
    }
    const addedTables = Object.keys(tables).filter((t) => !baseline!.tables[t]).length;
    const addedRoutes = apiRoutes.filter((r) => !baseline!.apiRoutes.includes(r)).length;
    if (addedTables || addedRoutes) push('info', 'BACKWARD_COMPATIBLE_EVOLUTION', 'architecture', `检测到前向兼容增量演进：新增表 ${addedTables} 张、新增 API 路由 ${addedRoutes} 条。`);
  }

  const critical = findings.filter((f) => f.severity === 'critical').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  const passed = critical === 0;
  const tblCount = Object.keys(tables).length;

  if (passed && options?.persistBaselineOnPass && (tblCount > 0 || apiRoutes.length > 0)) {
    fs.mkdirSync(path.dirname(baselineAbs), { recursive: true });
    fs.writeFileSync(baselineAbs, `${JSON.stringify({ capturedAt: new Date().toISOString(), iterationNo: options.iterationNo ?? (baseline ? baseline.iterationNo + 1 : 1), tables, apiRoutes }, null, 2)}\n`, 'utf8');
  }

  const warnNote = warnings > 0 ? ` · ${warnings} 项规范建议` : '';
  const summary = baseline
    ? passed ? `跨迭代架构体检通过（对比 v${baseline.iterationNo} 基线 · ${tblCount} 张表 / ${apiRoutes.length} 条 API 路由，零破坏性变更${warnNote}）` : `检测到 ${critical} 项跨迭代破坏性变更或数据库规范高危项（对比 v${baseline.iterationNo} 基线）`
    : passed ? `数据库与 API 契约体检通过（已建立 v${options?.iterationNo ?? 1} 基线：${tblCount} 张表 / ${apiRoutes.length} 条 API 路由${warnNote}）` : `检测到 ${critical} 项数据库表设计高危规范违背（如金额字段误用浮点类型）`;

  return { passed, hasBaseline: Boolean(baseline), baselineIterationNo: baseline?.iterationNo ?? null, currentTableCount: tblCount, currentRouteCount: apiRoutes.length, findings, summary };
}
