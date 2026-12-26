import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import type { VerificationCheckItem } from '../runtime-verifier.js';
import { collectWorkspaceSqlDocs } from './sql-discovery.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__', 'coverage']);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx']);
const SYSTEM_SKIP_TABLES = new Set(['audit_logs', 'sqlite_master', 'sqlite_sequence', 'schema_migrations', 'outbox_events']);

function walkCodeFiles(root: string, out: string[]): void {
  if (!fs.existsSync(root)) return;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(root, e.name);
    if (e.isDirectory()) walkCodeFiles(abs, out);
    else if (e.isFile() && CODE_EXTS.has(path.extname(e.name).toLowerCase())) out.push(abs);
  }
}

function splitSqlStatements(sql: string): string[] {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
  return cleaned.split(';').map((s) => s.trim()).filter(Boolean);
}

function normalizeQueryForExplain(rawSql: string): string {
  return rawSql
    .replace(/\s+/g, ' ')
    .replace(/\$\d+/g, "'probe'")
    .replace(/@[a-zA-Z_][a-zA-Z0-9_]*/g, "'probe'")
    .replace(/:[a-zA-Z_][a-zA-Z0-9_]*/g, "'probe'")
    .replace(/\?/g, "'probe'")
    .trim();
}

function extractSelectQueries(code: string): string[] {
  const out: string[] = [];
  const rx = /['"`]\s*(SELECT\s+[\s\S]{1,420}?\s+FROM\s+["'`]?[a-zA-Z_][a-zA-Z0-9_]*["'`]?[\s\S]{0,260}?WHERE\s+[\s\S]{1,220}?)['"`]/gi;
  for (const m of code.matchAll(rx)) {
    const candidate = (m[1] ?? '').trim();
    if (!candidate || candidate.includes('${')) continue;
    out.push(candidate.replace(/;+$/, ''));
  }
  return out;
}

function isSimplePkLookup(whereClause: string): boolean {
  const normalized = whereClause.replace(/\s+/g, ' ').trim();
  return /^["'`]?id["'`]?\s*=\s*(?:\?|\$\d+|@\w+|:\w+|'[^']*'|\d+)(?:\s+(?:LIMIT\s+\d+|OFFSET\s+\d+|ORDER\s+BY\s+.*))?$/i.test(normalized);
}

export function auditSqliteQueryPlans(ws: string): VerificationCheckItem {
  const t0 = performance.now();
  const sqlDocs = collectWorkspaceSqlDocs(ws);
  const codeFiles: string[] = [];
  for (const root of ['src', 'backend', 'server']) {
    walkCodeFiles(path.join(ws, root), codeFiles);
  }
  const inlineDdlChunks: string[] = [];
  for (const abs of codeFiles) {
    let raw = '';
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    for (const m of raw.matchAll(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?[a-zA-Z0-9_"`]+[\s\S]{1,1800}?;/gi)) {
      if (!m[0].includes('${')) inlineDdlChunks.push(m[0]);
    }
  }
  if (!sqlDocs.length && !inlineDdlChunks.length) {
    return {
      dimension: 'performance_baseline',
      id: 'PERF_SQLITE_QUERY_PLAN_INDEXES',
      title: 'SQLite 查询计划 (EXPLAIN QUERY PLAN) 索引覆盖审计',
      passed: true,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: '未检测到 SQL 迁移 Schema，跳过查询计划索引审计',
    };
  }

  const db = new DatabaseSync(':memory:');
  try {
    let loadedStmts = 0;
    const allSqlSources = [...sqlDocs.map((d) => d.sql), ...inlineDdlChunks];
    for (const sqlText of allSqlSources) {
      for (const stmt of splitSqlStatements(sqlText)) {
        if (!/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b/i.test(stmt)) continue;
        try {
          db.exec(stmt);
          loadedStmts += 1;
        } catch {
          // Ignore Postgres-specific DDL syntax when auditing SQLite plans
        }
      }
    }
    if (loadedStmts === 0) {
      return {
        dimension: 'performance_baseline',
        id: 'PERF_SQLITE_QUERY_PLAN_INDEXES',
        title: 'SQLite 查询计划 (EXPLAIN QUERY PLAN) 索引覆盖审计',
        passed: true,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: 'Schema 为非 SQLite 方言或无可加载表结构，跳过 SQLite 查询计划审计',
      };
    }

    const seenQueries = new Set<string>();
    const issues: string[] = [];
    let auditedCount = 0;

    for (const abs of codeFiles) {
      const rel = path.relative(ws, abs).replace(/\\/g, '/');
      let raw = '';
      try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      for (const q of extractSelectQueries(raw)) {
        const whereMatch = q.match(/\bWHERE\s+([\s\S]+?)(?:\s+ORDER\s+BY|\s+GROUP\s+BY|\s+LIMIT|\s+OFFSET|$)/i);
        const fromMatch = q.match(/\bFROM\s+["'`]?([a-zA-Z_][a-zA-Z0-9_]*)["'`]?/i);
        const table = fromMatch?.[1]?.toLowerCase() ?? '';
        const whereClause = whereMatch?.[1]?.trim() ?? '';
        if (!table || SYSTEM_SKIP_TABLES.has(table) || !whereClause || isSimplePkLookup(whereClause)) continue;

        const normalized = normalizeQueryForExplain(q);
        if (seenQueries.has(normalized)) continue;
        seenQueries.add(normalized);

        try {
          const rows = db.prepare(`EXPLAIN QUERY PLAN ${normalized}`).all() as Array<{ detail?: string }>;
          auditedCount += 1;
          for (const r of rows) {
            const detail = String(r.detail ?? '');
            const scanRe = new RegExp(`\\bSCAN\\s+(?:TABLE\\s+)?${table}\\b`, 'i');
            if (scanRe.test(detail) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b|\bINTEGER\s+PRIMARY\s+KEY\b/i.test(detail)) {
              issues.push(`${rel}: 查询 "${q.slice(0, 72)}" 对表 "${table}" 触发全表扫描 (${detail})，建议补充对应 WHERE/ORDER BY 复合索引`);
              break;
            }
          }
        } catch {
          // Skip queries referencing views/tables not present in migrations or non-SQLite functions
        }
      }
    }

    return {
      dimension: 'performance_baseline',
      id: 'PERF_SQLITE_QUERY_PLAN_INDEXES',
      title: 'SQLite 查询计划 (EXPLAIN QUERY PLAN) 索引覆盖审计',
      passed: issues.length === 0,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: issues.length === 0
        ? `已加载 ${loadedStmts} 条 DDL 并审计 ${auditedCount} 条业务过滤查询，零全表扫描 (SCAN) 缺失索引风险`
        : issues.slice(0, 5).join('；'),
    };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}
