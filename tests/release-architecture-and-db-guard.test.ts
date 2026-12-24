import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isBlockingReviewFinding, runDeterministicAdversarialAudit } from '../src/core/code-reviewer.js';
import { scanDestructiveMigrations } from '../src/core/migration-guard.js';
import { appendReleaseChangelog } from '../src/core/orchestration/stage-handlers.js';
import { ensureReleaseArtifacts, runReleasePreflight } from '../src/core/release-center.js';
import type { ProjectRecord } from '../src/core/types.js';

function makeTmpDir(prefix = 'ff-rel-arch-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeProject(ws: string, overrides?: Partial<ProjectRecord>): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: 'proj-rel-1',
    name: 'Demo Release App',
    slug: 'demo-release',
    requirement: 'Build a web SaaS app',
    workspacePath: ws,
    requestedProfileId: 'web-fullstack',
    resolvedProfileId: 'web-fullstack',
    runnerId: 'builtin-sandbox',
    sandboxMode: 'host',
    sandboxImage: null,
    customCommands: null,
    deployTarget: 'local-sandbox',
    deployEndpoint: null,
    productionUrl: null,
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

describe('Release Architecture, DB Zero-Downtime Guard & CI Artifacts', () => {
  it('scanDestructiveMigrations blocks ADD COLUMN NOT NULL without DEFAULT and allows DEFAULT/nullable', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'migrations/001_bad.sql'), 'ALTER TABLE users ADD COLUMN role TEXT NOT NULL;\n', 'utf8');
      const bad = scanDestructiveMigrations(ws);
      expect(bad.passed).toBe(false);
      expect(bad.findings.some((f) => f.rule === 'ADD_NOT_NULL_WITHOUT_DEFAULT')).toBe(true);

      fs.writeFileSync(
        path.join(ws, 'migrations/001_bad.sql'),
        "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member';\nALTER TABLE users ADD COLUMN bio TEXT;\n",
        'utf8'
      );
      const ok = scanDestructiveMigrations(ws);
      expect(ok.passed).toBe(true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('runDeterministicAdversarialAudit blocks synchronize:true and sync({ force: true })', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/db.ts'), 'export const cfg = { synchronize: true };\n', 'utf8');
      const res1 = runDeterministicAdversarialAudit(ws);
      const hit1 = res1.find((f) => f.title.includes('ORM 自动同步改表'));
      expect(hit1).toBeDefined();
      expect(isBlockingReviewFinding(hit1!)).toBe(true);

      fs.writeFileSync(path.join(ws, 'src/db.ts'), 'export const cfg = { synchronize: false };\n', 'utf8');
      expect(runDeterministicAdversarialAudit(ws).some((f) => f.title.includes('ORM 自动同步改表'))).toBe(false);

      fs.writeFileSync(path.join(ws, 'src/db.ts'), 'await sequelize.sync({ force: true });\n', 'utf8');
      expect(runDeterministicAdversarialAudit(ws).some((f) => f.title.includes('ORM 自动同步改表'))).toBe(true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('appendReleaseChangelog prepends SemVer entries with rollback command and deduplicates identical tags', () => {
    const ws = makeTmpDir();
    try {
      appendReleaseChangelog(ws, {
        projectName: 'NovaApp',
        iterationNo: 1,
        releaseTag: 'release/v1-aaa111',
        qualityScore: 95,
        acCoveragePercent: 100,
        verificationScore: 96,
      });
      appendReleaseChangelog(ws, {
        projectName: 'NovaApp',
        iterationNo: 2,
        releaseTag: 'release/v2-bbb222',
        changeRequest: 'Add CSV export',
        prevTag: 'release/v1-aaa111',
      });
      // Re-run with same tag should be idempotent
      appendReleaseChangelog(ws, {
        projectName: 'NovaApp',
        iterationNo: 2,
        releaseTag: 'release/v2-bbb222',
      });

      const content = fs.readFileSync(path.join(ws, 'CHANGELOG.md'), 'utf8');
      expect(content.match(/release\/v2-bbb222/g)).toHaveLength(1);
      expect(content.indexOf('v1.2.0')).toBeLessThan(content.indexOf('v1.1.0'));
      expect(content).toContain('Add CSV export');
      expect(content).toContain('git checkout release/v1-aaa111');
      expect(content).toContain('质量评分 95/100');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('ensureReleaseArtifacts generates deterministic CI & Desktop Tauri workflows and preflight flags SSH key risk', () => {
    const ws = makeTmpDir();
    try {
      const proj = makeProject(ws, { deployTarget: 'ssh-docker', requirement: '桌面效率工具客户端' });

      const preBefore = runReleasePreflight(ws, proj, 'desktop');
      expect(preBefore.items.find((i) => i.id === 'common_ci_workflow')?.autoFixable).toBe(true);
      expect(preBefore.items.some((i) => i.id === 'cloud_ssh_key_advisory')).toBe(true);

      const { filesWritten } = ensureReleaseArtifacts(ws, proj, 'desktop');
      expect(filesWritten).toContain('.github/workflows/ci-release.yml');
      expect(filesWritten).toContain('.github/workflows/desktop-release.yml');

      const ciYml = fs.readFileSync(path.join(ws, '.github/workflows/ci-release.yml'), 'utf8');
      expect(ciYml).toContain('Static destructive SQL audit');
      expect(ciYml).toContain('DEPLOY_WEBHOOK_URL');

      const deskYml = fs.readFileSync(path.join(ws, '.github/workflows/desktop-release.yml'), 'utf8');
      expect(deskYml).toContain('tauri-apps/tauri-action@v0');
      expect(deskYml).toContain('includeUpdaterJson: true');
      expect(deskYml).toContain('APPLE_TEAM_ID');

      const checklist = fs.readFileSync(path.join(ws, 'STORE_SUBMISSION_CHECKLIST.md'), 'utf8');
      expect(checklist).toContain('阿里云云效 Flow');
      expect(checklist).toContain('SIGTERM');

      const preAfter = runReleasePreflight(ws, proj, 'desktop');
      expect(preAfter.items.find((i) => i.id === 'common_ci_workflow')?.status).toBe('pass');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
