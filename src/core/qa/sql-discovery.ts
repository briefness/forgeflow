import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__', 'coverage']);
const SQL_DIRS = ['migrations', 'backend/migrations', 'db/migrations', 'src/migrations'];

export interface WorkspaceSqlDoc {
  rel: string;
  sql: string;
}

function readSafe(abs: string): string {
  try {
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  } catch {
    return '';
  }
}

function walkSqlFiles(root: string, out: string[]): void {
  if (!fs.existsSync(root)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(root, e.name);
    if (e.isDirectory()) walkSqlFiles(abs, out);
    else if (e.isFile() && path.extname(e.name).toLowerCase() === '.sql') out.push(abs);
  }
}

/**
 * Collects `.pipeline/schema.sql` plus all `.sql` migration files across
 * `migrations/`, `backend/migrations/`, `db/migrations/`, and `src/migrations/`.
 */
export function collectWorkspaceSqlDocs(ws: string): WorkspaceSqlDoc[] {
  const seen = new Set<string>();
  const out: WorkspaceSqlDoc[] = [];

  const pushFile = (abs: string) => {
    const resolved = path.resolve(abs);
    if (seen.has(resolved) || !fs.existsSync(resolved)) return;
    seen.add(resolved);
    const rel = path.relative(ws, resolved).replace(/\\/g, '/');
    const sql = readSafe(resolved);
    if (sql) out.push({ rel, sql });
  };

  pushFile(path.join(ws, '.pipeline/schema.sql'));
  for (const dir of SQL_DIRS) {
    const files: string[] = [];
    walkSqlFiles(path.join(ws, dir), files);
    for (const abs of files) pushFile(abs);
  }
  return out;
}

export function collectWorkspaceSqlText(ws: string): string {
  return collectWorkspaceSqlDocs(ws).map((d) => d.sql).join('\n');
}

export function discoverAllVersionedRoutes(code: string, patternBody: string): string[] {
  const rx = new RegExp(`['"\`](\\/api\\/(?:v\\d+\\/)?(?:${patternBody})(?:\\/[a-zA-Z0-9_-]*)?)['"\`]`, 'g');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of code.matchAll(rx)) {
    const route = m[1];
    if (route && !seen.has(route)) {
      seen.add(route);
      out.push(route);
    }
  }
  return out;
}

export function discoverVersionedRoute(code: string, patternBody: string): string | null {
  return discoverAllVersionedRoutes(code, patternBody)[0] ?? null;
}
