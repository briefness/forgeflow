import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSshDockerDeployCommand, executeDeployAdapter } from '../src/core/deploy-adapter.js';
import {
  buildProductionCaddyfile,
  buildProductionComposeYaml,
  detectWorkspaceDeployTopology,
} from '../src/core/deploy-topology.js';
import { ensureReleaseArtifacts, saveReleaseConfig } from '../src/core/release-center.js';
import type { ProjectRecord, RunRecord } from '../src/core/types.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeTmpDir(prefix = 'ff-deploy-topo-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeProject(ws: string, overrides?: Partial<ProjectRecord>): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: 'proj-topo-1',
    name: 'Split Cloud App',
    slug: 'split-cloud-app',
    requirement: 'Build a fullstack web app',
    workspacePath: ws,
    requestedProfileId: 'web-fullstack',
    resolvedProfileId: 'web-fullstack',
    runnerId: 'builtin-sandbox',
    sandboxMode: 'host',
    sandboxImage: null,
    customCommands: null,
    deployTarget: 'ssh-docker',
    deployEndpoint: 'deploy@203.0.113.10:/srv/app',
    productionUrl: 'https://app.example.com',
    autoRollbackOnIncident: false,
    autoHotfixOnIncident: false,
    latestRunId: null,
    repoUrl: null,
    gitDeliveryMode: 'direct-push',
    canaryEnabled: false,
    freezeWindows: null,
    mobileTestTarget: 'auto',
    mobileDeviceEndpoint: null,
    mobileStrictRealDevice: false,
    appStartCommand: null,
    appHealthPath: null,
    stackPreferences: null,
    designMode: 'auto',
    designCreativity: 50,
    webhookUrl: null,
    maxRepairAttempts: 3,
    maxBudgetUsd: 5,
    requirePrdGate: false,
    requireGate1: false,
    requireTestGate: false,
    requireGate2: false,
    status: 'idle',
    createdBy: 'test',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeRun(projectId: string): RunRecord {
  const now = new Date().toISOString();
  return {
    id: 'run-topo-1',
    projectId,
    iterationNo: 1,
    changeRequest: null,
    triggeredBy: 'test',
    status: 'running',
    currentStage: 'S6_DEPLOY_VERIFY',
    maxRepairAttempts: 3,
    maxBudgetUsd: 5,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    durationMs: 0,
    releaseTag: 'release/v1',
    errorMessage: null,
    startedAt: now,
    finishedAt: null,
  };
}

describe('Auto deploy topology detection, DB deployment & ordered SSH rollout', () => {
  it('detects split frontend/backend across non-hardcoded directory conventions and single-app fallback', () => {
    const pairs: Array<[string, string]> = [
      ['web', 'server'],
      ['client', 'api'],
      ['apps/web', 'apps/api'],
      ['frontend', 'backend'],
    ];

    for (const [fe, be] of pairs) {
      const ws = makeTmpDir();
      fs.mkdirSync(path.join(ws, fe), { recursive: true });
      fs.mkdirSync(path.join(ws, be), { recursive: true });
      fs.writeFileSync(path.join(ws, fe, 'Dockerfile'), 'FROM nginx:alpine\nEXPOSE 80\n', 'utf8');
      fs.writeFileSync(path.join(ws, be, 'Dockerfile'), 'FROM node:22-alpine\nEXPOSE 4100\n', 'utf8');
      const topo = detectWorkspaceDeployTopology(ws);
      expect(topo.mode).toBe('split-frontend-backend');
      expect(topo.frontendDir).toBe(fe);
      expect(topo.backendDir).toBe(be);
      expect(topo.frontendPort).toBe(80);
      expect(topo.backendPort).toBe(4100);
      expect(topo.backendServiceName).toBe('backend');
    }

    const singleWs = makeTmpDir();
    fs.writeFileSync(path.join(singleWs, 'Dockerfile'), 'FROM node:22-alpine\nEXPOSE 3000\n', 'utf8');
    const single = detectWorkspaceDeployTopology(singleWs);
    expect(single.mode).toBe('single-app');
    expect(single.backendServiceName).toBe('app');
    expect(single.backendPort).toBe(3000);
  });

  it('generates Caddy path-split routing and safe DB configs for SQLite, internal Postgres/MySQL, and external RDS', () => {
    // 1. Split + SQLite
    const wsSqlite = makeTmpDir();
    fs.mkdirSync(path.join(wsSqlite, 'web'), { recursive: true });
    fs.mkdirSync(path.join(wsSqlite, 'server/migrations'), { recursive: true });
    fs.writeFileSync(path.join(wsSqlite, 'web/Dockerfile'), 'FROM nginx:alpine\nEXPOSE 80\n', 'utf8');
    fs.writeFileSync(path.join(wsSqlite, 'server/Dockerfile'), 'FROM node:22-alpine\nEXPOSE 4000\n', 'utf8');
    fs.writeFileSync(path.join(wsSqlite, 'server/package.json'), JSON.stringify({ scripts: { migrate: 'node scripts/migrate.mjs', start: 'node src/server.mjs' } }), 'utf8');
    const topoSqlite = detectWorkspaceDeployTopology(wsSqlite);
    expect(topoSqlite.database.engine).toBe('sqlite');
    expect(topoSqlite.database.needsSelfHostedDbContainer).toBe(false);
    expect(topoSqlite.database.migrateCommand).toBe('npm run migrate');

    const caddy = buildProductionCaddyfile('shop.example.com', topoSqlite);
    expect(caddy).toContain('handle /api/*');
    expect(caddy).toContain('reverse_proxy backend:4000');
    expect(caddy).toContain('reverse_proxy frontend:80');
    expect(caddy).toContain('X-Content-Type-Options "nosniff"');

    const sqliteCompose = buildProductionComposeYaml(topoSqlite, 'my-shop');
    expect(sqliteCompose).toContain('app_data:/app/data');
    expect(sqliteCompose).toContain('build: ./server');
    expect(sqliteCompose).toContain('build: ./web');
    expect(sqliteCompose).not.toContain('postgres:16-alpine');

    // 2. Internal PostgreSQL (zero exposed ports!)
    const wsPg = makeTmpDir();
    fs.writeFileSync(path.join(wsPg, 'package.json'), JSON.stringify({ dependencies: { pg: '^8.12.0' } }), 'utf8');
    const topoPg = detectWorkspaceDeployTopology(wsPg);
    expect(topoPg.database.engine).toBe('postgresql');
    expect(topoPg.database.needsSelfHostedDbContainer).toBe(true);
    const pgCompose = buildProductionComposeYaml(topoPg, 'pg-app');
    expect(pgCompose).toContain('image: postgres:16-alpine');
    expect(pgCompose).toContain('db_data:/var/lib/postgresql/data');
    expect(pgCompose).toContain('condition: service_healthy');
    expect(pgCompose).not.toMatch(/5432:5432/);

    // 3. Internal MySQL (zero exposed ports!)
    const wsMy = makeTmpDir();
    fs.writeFileSync(path.join(wsMy, 'package.json'), JSON.stringify({ dependencies: { mysql2: '^3.0.0' } }), 'utf8');
    const topoMy = detectWorkspaceDeployTopology(wsMy);
    expect(topoMy.database.engine).toBe('mysql');
    expect(topoMy.database.needsSelfHostedDbContainer).toBe(true);
    const myCompose = buildProductionComposeYaml(topoMy, 'my-app');
    expect(myCompose).toContain('image: mysql:8.0');
    expect(myCompose).toContain('db_data:/var/lib/mysql');
    expect(myCompose).not.toMatch(/3306:3306/);

    // 4. External Aliyun RDS (.env DATABASE_URL) -> omits self-hosted db container
    const wsRds = makeTmpDir();
    fs.writeFileSync(path.join(wsRds, 'package.json'), JSON.stringify({ dependencies: { pg: '^8.12.0' } }), 'utf8');
    fs.writeFileSync(path.join(wsRds, '.env'), 'DATABASE_URL=postgres://app:secret@rm-bp1xxx.pg.rds.aliyuncs.com:5432/prod\n', 'utf8');
    const topoRds = detectWorkspaceDeployTopology(wsRds);
    expect(topoRds.database.engine).toBe('postgresql');
    expect(topoRds.database.externalDatabaseUrlConfigured).toBe(true);
    expect(topoRds.database.needsSelfHostedDbContainer).toBe(false);
    const rdsCompose = buildProductionComposeYaml(topoRds, 'rds-app');
    expect(rdsCompose).not.toContain('image: postgres:16-alpine');
    expect(rdsCompose).toContain('DATABASE_URL: ${DATABASE_URL:?set cloud RDS DATABASE_URL in .env}');
  });

  it('orders SSH docker rollout safely: build -> wait db -> migrate -> up -d', () => {
    const ws = makeTmpDir();
    fs.mkdirSync(path.join(ws, 'frontend'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'backend/migrations'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'frontend/Dockerfile'), 'FROM nginx:alpine\nEXPOSE 80\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'backend/Dockerfile'), 'FROM node:22-alpine\nEXPOSE 4000\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'backend/package.json'), JSON.stringify({ dependencies: { pg: '^8.12.0' }, scripts: { migrate: 'node scripts/migrate.mjs' } }), 'utf8');

    const topology = detectWorkspaceDeployTopology(ws);
    const cmd = buildSshDockerDeployCommand({
      remoteDir: '/srv/app',
      releaseTag: 'release/v2',
      hasProdCompose: true,
      topology,
    });

    const idxFetch = cmd.indexOf('git fetch --tags');
    const idxBuild = cmd.indexOf('docker compose -f docker-compose.prod.yml build');
    const idxDb = cmd.indexOf('up -d --wait db');
    const idxMig = cmd.indexOf("run --rm backend sh -lc 'npm run migrate'");
    const idxUp = cmd.indexOf('up -d --remove-orphans');
    expect(idxFetch).toBeGreaterThan(-1);
    expect(idxBuild).toBeGreaterThan(idxFetch);
    expect(idxDb).toBeGreaterThan(idxBuild);
    expect(idxMig).toBeGreaterThan(idxDb);
    expect(idxUp).toBeGreaterThan(idxMig);
  });

  it('blocks destructive SQL before invoking SSH during production ssh-docker deploy and hydrates topology checklist', async () => {
    const ws = makeTmpDir();
    fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'migrations/002_drop.sql'), 'DROP TABLE users;\n', 'utf8');
    const project = makeProject(ws);
    const result = await executeDeployAdapter({
      project,
      run: makeRun(project.id),
      environment: 'production',
      releaseTag: 'release/v1',
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('破坏性数据库迁移');
    expect(result.detail).toContain('DROP_TABLE');

    // Hydrate release artifacts with SSH + Auto HTTPS
    const ws2 = makeTmpDir();
    fs.mkdirSync(path.join(ws2, 'client'), { recursive: true });
    fs.mkdirSync(path.join(ws2, 'api'), { recursive: true });
    fs.writeFileSync(path.join(ws2, 'client/Dockerfile'), 'FROM nginx:alpine\nEXPOSE 80\n', 'utf8');
    fs.writeFileSync(path.join(ws2, 'api/Dockerfile'), 'FROM node:22-alpine\nEXPOSE 8080\n', 'utf8');
    const proj2 = makeProject(ws2);
    saveReleaseConfig(ws2, {
      cloud: { deployTarget: 'ssh-docker', deployEndpoint: 'deploy@203.0.113.10:/srv/app', productionDomain: 'https://api.myprod.com', autoHttpsCaddy: true },
    }, proj2);
    ensureReleaseArtifacts(ws2, proj2, 'web');
    const caddy = fs.readFileSync(path.join(ws2, 'Caddyfile'), 'utf8');
    const compose = fs.readFileSync(path.join(ws2, 'docker-compose.prod.yml'), 'utf8');
    const checklist = fs.readFileSync(path.join(ws2, 'STORE_SUBMISSION_CHECKLIST.md'), 'utf8');
    expect(caddy).toContain('reverse_proxy backend:8080');
    expect(caddy).toContain('reverse_proxy frontend:80');
    expect(compose).toContain('build: ./client');
    expect(compose).toContain('build: ./api');
    expect(checklist).toContain('双容器分流');
  });
});
