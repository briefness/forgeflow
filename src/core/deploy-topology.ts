import fs from 'node:fs';
import path from 'node:path';
import type { ProjectRecord } from './types.js';

export type DeployTopologyMode = 'single-app' | 'split-frontend-backend';
export type DeployDatabaseEngine = 'sqlite' | 'postgresql' | 'mysql' | 'none';

export interface WorkspaceDeployTopology {
  mode: DeployTopologyMode;
  frontendDir: string | null;
  backendDir: string | null;
  frontendPort: number;
  backendPort: number;
  backendServiceName: 'app' | 'backend';
  hasCustomCompose: boolean;
  database: {
    engine: DeployDatabaseEngine;
    externalDatabaseUrlConfigured: boolean;
    needsSelfHostedDbContainer: boolean;
    hasMigrations: boolean;
    migrateCommand: string | null;
  };
}

const FRONTEND_DIR_CANDIDATES = ['frontend', 'web', 'client', 'ui', 'apps/web', 'packages/web'] as const;
const BACKEND_DIR_CANDIDATES = ['backend', 'server', 'api', 'apps/api', 'apps/server', 'services/api'] as const;

const SAFE_MIGRATE_COMMANDS = new Set([
  'npm run migrate',
  'npx prisma migrate deploy',
  'alembic upgrade head',
  'node scripts/migrate.mjs',
]);

function readTextSafe(absPath: string): string {
  try {
    return fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
  } catch {
    return '';
  }
}

function readPackageJsonSafe(dirAbs: string): {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
} | null {
  const pkgAbs = path.join(dirAbs, 'package.json');
  if (!fs.existsSync(pkgAbs)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgAbs, 'utf8')) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
  } catch {
    return null;
  }
}

function getAllPkgDeps(pkg: ReturnType<typeof readPackageJsonSafe>): string[] {
  if (!pkg) return [];
  return [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
}

function looksLikeFrontendDir(dirAbs: string): boolean {
  if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) return false;
  if (fs.existsSync(path.join(dirAbs, 'Dockerfile'))) return true;
  if (fs.existsSync(path.join(dirAbs, 'index.html'))) return true;
  const deps = getAllPkgDeps(readPackageJsonSafe(dirAbs));
  return deps.some((d) => ['vite', 'next', 'nuxt', 'react', 'vue', 'svelte', 'astro', '@angular/core'].includes(d));
}

function looksLikeBackendDir(dirAbs: string): boolean {
  if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) return false;
  if (fs.existsSync(path.join(dirAbs, 'Dockerfile'))) return true;
  for (const marker of ['go.mod', 'pyproject.toml', 'requirements.txt', 'pom.xml', 'build.gradle', 'src/server.mjs', 'src/server.ts', 'src/app.mjs', 'src/main.ts', 'main.py', 'main.go']) {
    if (fs.existsSync(path.join(dirAbs, marker))) return true;
  }
  const pkg = readPackageJsonSafe(dirAbs);
  if (!pkg) return false;
  if (pkg.scripts?.start) return true;
  const deps = getAllPkgDeps(pkg);
  return deps.some((d) => ['express', 'fastify', 'hono', '@nestjs/core', 'koa', 'pg', 'mysql2', 'prisma', 'drizzle-orm'].includes(d));
}

function parseDockerfilePort(dockerfileAbs: string, fallback: number): number {
  const txt = readTextSafe(dockerfileAbs);
  if (!txt) return fallback;
  const m = txt.match(/^\s*EXPOSE\s+(\d{2,5})/im);
  if (m?.[1]) {
    const port = Number(m[1]);
    if (port >= 1 && port <= 65535) return port;
  }
  if (/\b(?:nginx|caddy)\b/i.test(txt)) return 80;
  return fallback;
}

function readEnvDatabaseUrl(workspacePath: string): string | null {
  for (const envName of ['.env', '.env.local']) {
    const content = readTextSafe(path.join(workspacePath, envName));
    if (!content) continue;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^DATABASE_URL\s*=\s*(.+)$/);
      if (m?.[1]) {
        return m[1].trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  return null;
}

function isExternalDatabaseUrl(url: string | null): boolean {
  if (!url) return false;
  if (!/^(?:postgres(?:ql)?|mysql):\/\//i.test(url)) return false;
  if (/change_me|example\.com/i.test(url)) return false;
  try {
    const parsed = new URL(url.replace(/^postgresql:\/\//i, 'postgres://'));
    const host = parsed.hostname.toLowerCase();
    if (!host || ['localhost', '127.0.0.1', '::1', 'db', 'postgres', 'mysql'].includes(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function hasSqliteFileInData(workspacePath: string): boolean {
  const dataDir = path.join(workspacePath, 'data');
  if (!fs.existsSync(dataDir)) return false;
  try {
    return fs.readdirSync(dataDir).some((f) => /\.sqlite(?:-wal|-shm)?$/i.test(f));
  } catch {
    return false;
  }
}

function detectDatabaseEngine(
  workspacePath: string,
  backendDir: string | null,
  envDbUrl: string | null,
  project?: Partial<ProjectRecord>
): DeployDatabaseEngine {
  // Priority 1: explicit stackPreferences.database
  const prefDb = project?.stackPreferences?.database;
  if (prefDb === 'postgresql' || prefDb === 'mysql' || prefDb === 'sqlite') return prefDb;
  if (prefDb === 'none-mock') return 'none';

  // Priority 2: DATABASE_URL scheme in .env / .env.local
  if (envDbUrl) {
    if (/^postgres(?:ql)?:\/\//i.test(envDbUrl)) return 'postgresql';
    if (/^mysql:\/\//i.test(envDbUrl)) return 'mysql';
  }

  // Priority 3: docker-compose.yml image or project dependency manifests
  const composeTxt = readTextSafe(path.join(workspacePath, 'docker-compose.yml'));
  if (/image:\s*['"]?postgres/i.test(composeTxt)) return 'postgresql';
  if (/image:\s*['"]?mysql|image:\s*['"]?mariadb/i.test(composeTxt)) return 'mysql';

  const scanDirs = [workspacePath, ...(backendDir ? [path.join(workspacePath, backendDir)] : [])];
  for (const dir of scanDirs) {
    const depsText = [
      getAllPkgDeps(readPackageJsonSafe(dir)).join(' '),
      readTextSafe(path.join(dir, 'go.mod')),
      readTextSafe(path.join(dir, 'pyproject.toml')),
      readTextSafe(path.join(dir, 'requirements.txt')),
      readTextSafe(path.join(dir, 'pom.xml')),
    ].join('\n');
    if (/\b(?:pg|postgres|postgresql|psycopg|psycopg2|asyncpg|gorm\.io\/driver\/postgres)\b/i.test(depsText)) return 'postgresql';
    if (/\b(?:mysql2?|pymysql|mysqlclient|go-sql-driver\/mysql)\b/i.test(depsText)) return 'mysql';
    if (/\b(?:better-sqlite3|sqlite3|node:sqlite|sql\.js)\b/i.test(depsText)) return 'sqlite';
    const srcServer = readTextSafe(path.join(dir, 'src/server.mjs'))
      + readTextSafe(path.join(dir, 'src/domain.mjs'))
      + readTextSafe(path.join(dir, 'src/store.mjs'))
      + readTextSafe(path.join(dir, 'src/repository.mjs'));
    if (/node:sqlite/i.test(srcServer)) return 'sqlite';
  }

  // Priority 4: migration folders or data/*.sqlite
  if (
    fs.existsSync(path.join(workspacePath, 'migrations')) ||
    (backendDir && fs.existsSync(path.join(workspacePath, backendDir, 'migrations'))) ||
    hasSqliteFileInData(workspacePath)
  ) {
    return 'sqlite';
  }

  return 'none';
}

function detectMigrateCommand(workspacePath: string, backendDir: string | null): { hasMigrations: boolean; migrateCommand: string | null } {
  const backendAbs = backendDir ? path.join(workspacePath, backendDir) : null;
  let migrateCommand: string | null = null;

  if (backendAbs && readPackageJsonSafe(backendAbs)?.scripts?.migrate) {
    migrateCommand = 'npm run migrate';
  } else if (readPackageJsonSafe(workspacePath)?.scripts?.migrate) {
    migrateCommand = 'npm run migrate';
  } else if (
    fs.existsSync(path.join(workspacePath, 'prisma/migrations')) ||
    (backendAbs && fs.existsSync(path.join(backendAbs, 'prisma/migrations')))
  ) {
    migrateCommand = 'npx prisma migrate deploy';
  } else if (
    fs.existsSync(path.join(workspacePath, 'alembic.ini')) ||
    (backendAbs && fs.existsSync(path.join(backendAbs, 'alembic.ini')))
  ) {
    migrateCommand = 'alembic upgrade head';
  } else if (fs.existsSync(path.join(workspacePath, 'scripts/migrate.mjs'))) {
    migrateCommand = 'node scripts/migrate.mjs';
  } else if (backendAbs && fs.existsSync(path.join(backendAbs, 'scripts/migrate.mjs'))) {
    migrateCommand = 'node scripts/migrate.mjs';
  }

  const hasMigrations = Boolean(migrateCommand)
    || fs.existsSync(path.join(workspacePath, 'migrations'))
    || Boolean(backendAbs && fs.existsSync(path.join(backendAbs, 'migrations')));

  return { hasMigrations, migrateCommand };
}

export function isSafeMigrateCommand(cmd: string | null | undefined): cmd is string {
  return Boolean(cmd && SAFE_MIGRATE_COMMANDS.has(cmd.trim()));
}

export function detectWorkspaceDeployTopology(
  workspacePath: string,
  project?: Partial<ProjectRecord>
): WorkspaceDeployTopology {
  const frontendDir = FRONTEND_DIR_CANDIDATES.find((rel) => looksLikeFrontendDir(path.join(workspacePath, rel))) ?? null;
  const backendDir = BACKEND_DIR_CANDIDATES.find((rel) => looksLikeBackendDir(path.join(workspacePath, rel))) ?? null;

  const isSplit = Boolean(frontendDir && backendDir);
  const mode: DeployTopologyMode = isSplit ? 'split-frontend-backend' : 'single-app';
  const backendServiceName: 'app' | 'backend' = isSplit ? 'backend' : 'app';

  const frontendPort = isSplit && frontendDir
    ? parseDockerfilePort(path.join(workspacePath, frontendDir, 'Dockerfile'), 3000)
    : 3000;
  const backendPort = isSplit && backendDir
    ? parseDockerfilePort(path.join(workspacePath, backendDir, 'Dockerfile'), 3000)
    : parseDockerfilePort(path.join(workspacePath, 'Dockerfile'), 3000);

  const hasCustomCompose = fs.existsSync(path.join(workspacePath, 'docker-compose.yml'));
  const envDbUrl = readEnvDatabaseUrl(workspacePath);
  const externalDatabaseUrlConfigured = isExternalDatabaseUrl(envDbUrl);
  const engine = detectDatabaseEngine(workspacePath, isSplit ? backendDir : null, envDbUrl, project);
  const needsSelfHostedDbContainer = (engine === 'postgresql' || engine === 'mysql') && !externalDatabaseUrlConfigured;
  const { hasMigrations, migrateCommand } = detectMigrateCommand(workspacePath, isSplit ? backendDir : null);

  return {
    mode,
    frontendDir: isSplit ? frontendDir : null,
    backendDir: isSplit ? backendDir : null,
    frontendPort,
    backendPort,
    backendServiceName,
    hasCustomCompose,
    database: {
      engine,
      externalDatabaseUrlConfigured,
      needsSelfHostedDbContainer,
      hasMigrations,
      migrateCommand,
    },
  };
}

export function buildProductionCaddyfile(host: string, topology: WorkspaceDeployTopology): string {
  const cleanHost = (host || '').trim() || 'app.example.com';
  const headers = `  encode zstd gzip
  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    X-Content-Type-Options "nosniff"
    X-Frame-Options "DENY"
    Referrer-Policy "strict-origin-when-cross-origin"
  }`;

  if (topology.mode === 'split-frontend-backend') {
    return `${cleanHost} {
${headers}
  handle /api/* {
    reverse_proxy backend:${topology.backendPort}
  }
  handle /health {
    reverse_proxy backend:${topology.backendPort}
  }
  handle {
    reverse_proxy frontend:${topology.frontendPort}
  }
}
`;
  }

  return `${cleanHost} {
${headers}
  reverse_proxy app:${topology.backendPort}
}
`;
}

export function buildProductionComposeYaml(topology: WorkspaceDeployTopology, slug: string): string {
  const dbName = slug.replace(/[^a-z0-9_]/gi, '_').toLowerCase() || 'app_db';
  const lines: string[] = ['services:'];
  const volumes: string[] = ['caddy_data:', 'caddy_config:'];

  if (topology.database.needsSelfHostedDbContainer && topology.database.engine === 'postgresql') {
    volumes.push('db_data:');
    lines.push(
      '  db:',
      '    image: postgres:16-alpine',
      '    restart: unless-stopped',
      '    security_opt:',
      '      - no-new-privileges:true',
      '    environment:',
      `      POSTGRES_DB: ${dbName}`,
      '      POSTGRES_USER: ${POSTGRES_USER:-app}',
      '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}',
      '    volumes:',
      '      - db_data:/var/lib/postgresql/data',
      '    healthcheck:',
      '      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-app}"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 5',
      '    networks:',
      '      - internal'
    );
  } else if (topology.database.needsSelfHostedDbContainer && topology.database.engine === 'mysql') {
    volumes.push('db_data:');
    lines.push(
      '  db:',
      '    image: mysql:8.0',
      '    restart: unless-stopped',
      '    security_opt:',
      '      - no-new-privileges:true',
      '    environment:',
      `      MYSQL_DATABASE: ${dbName}`,
      '      MYSQL_USER: ${MYSQL_USER:-app}',
      '      MYSQL_PASSWORD: ${MYSQL_PASSWORD:?set MYSQL_PASSWORD in .env}',
      '      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?set MYSQL_ROOT_PASSWORD in .env}',
      '    volumes:',
      '      - db_data:/var/lib/mysql',
      '    healthcheck:',
      '      test: ["CMD-SHELL", "mysqladmin ping -h localhost -u root -p$$MYSQL_ROOT_PASSWORD"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 5',
      '    networks:',
      '      - internal'
    );
  }

  const svcName = topology.backendServiceName;
  const buildCtx = topology.mode === 'split-frontend-backend' && topology.backendDir
    ? `./${topology.backendDir}`
    : '.';
  lines.push(
    `  ${svcName}:`,
    `    build: ${buildCtx}`,
    '    restart: unless-stopped',
    '    security_opt:',
    '      - no-new-privileges:true',
    '    read_only: true',
    '    tmpfs:',
    '      - /tmp',
    '    environment:',
    '      NODE_ENV: production',
    `      PORT: "${topology.backendPort}"`
  );
  if (topology.database.engine === 'postgresql') {
    const dbUrlLine = topology.database.needsSelfHostedDbContainer
      ? `      DATABASE_URL: \${DATABASE_URL:-postgres://\${POSTGRES_USER:-app}:\${POSTGRES_PASSWORD}@db:5432/${dbName}}`
      : '      DATABASE_URL: ${DATABASE_URL:?set cloud RDS DATABASE_URL in .env}';
    lines.push(dbUrlLine);
  } else if (topology.database.engine === 'mysql') {
    const dbUrlLine = topology.database.needsSelfHostedDbContainer
      ? `      DATABASE_URL: \${DATABASE_URL:-mysql://\${MYSQL_USER:-app}:\${MYSQL_PASSWORD}@db:3306/${dbName}}`
      : '      DATABASE_URL: ${DATABASE_URL:?set cloud RDS DATABASE_URL in .env}';
    lines.push(dbUrlLine);
  }
  if (topology.database.engine === 'sqlite') {
    volumes.push('app_data:');
    lines.push(
      '    volumes:',
      '      - app_data:/app/data'
    );
  }
  if (topology.database.needsSelfHostedDbContainer) {
    lines.push(
      '    depends_on:',
      '      db:',
      '        condition: service_healthy'
    );
  }
  lines.push(
    '    networks:',
    '      - internal'
  );

  if (topology.mode === 'split-frontend-backend' && topology.frontendDir) {
    lines.push(
      '  frontend:',
      `    build: ./${topology.frontendDir}`,
      '    restart: unless-stopped',
      '    security_opt:',
      '      - no-new-privileges:true',
      '    networks:',
      '      - internal'
    );
  }

  lines.push(
    '  caddy:',
    '    image: caddy:2-alpine',
    '    restart: unless-stopped',
    '    ports:',
    '      - "80:80"',
    '      - "443:443"',
    '    volumes:',
    '      - ./Caddyfile:/etc/caddy/Caddyfile:ro',
    '      - caddy_data:/data',
    '      - caddy_config:/config',
    '    depends_on:',
    ...(topology.mode === 'split-frontend-backend' ? ['      - frontend', '      - backend'] : ['      - app']),
    '    networks:',
    '      - internal',
    'volumes:',
    ...volumes.map((v) => `  ${v}`),
    'networks:',
    '  internal:',
    '    driver: bridge'
  );

  return `${lines.join('\n')}\n`;
}
