import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDockerMountPath } from '../src/core/sandbox.js';
import { buildWorkspaceContextSnapshot } from '../src/core/runners/cli-runner.js';
import { parseStructuredJson } from '../src/core/runners/api-runner.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Hardening, Docker DinD Path Mapping, API Context, Git Import & RBAC Management', () => {
  it('translates container paths to host paths for Docker-in-Docker sibling sandboxes', () => {
    const mappedByDataDir = resolveDockerMountPath('/app/data/workspaces/demo-1234', {
      FORGEFLOW_CONTAINER_DATA_DIR: '/app/data',
      FORGEFLOW_HOST_DATA_DIR: '/srv/forgeflow/data',
    });
    expect(mappedByDataDir).toBe('/srv/forgeflow/data/workspaces/demo-1234');

    const mappedByWsRoot = resolveDockerMountPath('/app/data/workspaces/demo-1234', {
      FORGEFLOW_CONTAINER_WORKSPACES_ROOT: '/app/data/workspaces',
      FORGEFLOW_HOST_WORKSPACES_ROOT: '/mnt/ws',
    });
    expect(mappedByWsRoot).toBe('/mnt/ws/demo-1234');
  });

  it('builds secret-redacted workspace snapshots for Direct API runners and parses fenced/wrapped JSON', () => {
    const ws = makeTempDir('ff-ctx-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/02-spec.md'), '# Spec\n- AC-1: works\n');
    fs.writeFileSync(path.join(ws, 'src/app.mjs'), 'export const k = "sk-proj-1234567890abcdefghijklmnop";\n');
    fs.writeFileSync(path.join(ws, '.env.local'), 'SECRET_TOKEN="super_secret_should_never_appear"\n');

    const snapshot = buildWorkspaceContextSnapshot(ws);
    expect(snapshot).toContain('.pipeline/02-spec.md');
    expect(snapshot).toContain('AC-1: works');
    expect(snapshot).toContain('[REDACTED_API_KEY]');
    expect(snapshot).not.toContain('super_secret_should_never_appear');
    expect(snapshot).not.toContain('.env.local');

    const parsed = parseStructuredJson(
      'Here is your response:\n```json\n{"summary":"ok","files":[{"path":"src/a.ts","content":"export const a = 1;"}]}\n```\nDone!'
    );
    expect(parsed.summary).toBe('ok');
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0]!.path).toBe('src/a.ts');
  });

  it('imports existing Git repo, pushes Release Tag on S6, serves live logs & archive, updates settings, and cleans disk on delete', async () => {
    const root = makeTempDir('ff-git-e2e-');
    const bareRepo = path.join(root, 'remote.git');
    const seedDir = path.join(root, 'seed');

    execFileSync('git', ['init', '--bare', '-b', 'main', bareRepo], { stdio: 'ignore' });
    execFileSync('git', ['init', '-b', 'main', seedDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Seed'], { cwd: seedDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'seed@example.com'], { cwd: seedDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(seedDir, 'README.md'), '# Legacy Repo\n');
    execFileSync('git', ['add', '-A'], { cwd: seedDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init seed'], { cwd: seedDir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', bareRepo], { cwd: seedDir, stdio: 'ignore' });
    execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir, stdio: 'ignore' });

    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const created = (await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '已有仓库迭代项目',
          requirement: '基于已有 Git 仓库迭代一个带数据库的管理网站系统',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          repoUrl: `file://${bareRepo}`,
          requireGate1: false,
          requireGate2: false,
        }),
      }).then((r) => r.json())) as {
        project: { id: string; workspacePath: string };
        run: { id: string };
      };

      await app.orchestrator.waitForRunIdle(created.run.id);

      // Verify existing seed README survived clone and release tag was pushed to bare remote
      expect(fs.existsSync(path.join(created.project.workspacePath, 'README.md'))).toBe(true);
      const remoteTags = execFileSync('git', ['tag', '--list', 'release/*'], {
        cwd: bareRepo,
        encoding: 'utf8',
      }).trim();
      expect(remoteTags).toMatch(/^release\/v1-/);

      // Verify live logs buffer captured real command output
      const logsRes = (await fetch(`${base}/api/runs/${created.run.id}/logs`).then((r) =>
        r.json()
      )) as { logs: { text: string }[] };
      expect(logsRes.logs.length).toBeGreaterThan(0);
      expect(logsRes.logs.some((l) => l.text.includes('Live HTTP /api/health probe PASSED'))).toBe(
        true
      );

      // Save secret, then download .tar.gz archive and ensure .env.local & .git are excluded
      await fetch(`${base}/api/projects/${created.project.id}/secrets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'ARCHIVE_SECRET', value: 'must_not_be_in_tarball' }),
      });
      const archiveRes = await fetch(`${base}/api/runs/${created.run.id}/download`);
      expect(archiveRes.status).toBe(200);
      const tarBuf = Buffer.from(await archiveRes.arrayBuffer());
      const tarFile = path.join(root, 'out.tar.gz');
      fs.writeFileSync(tarFile, tarBuf);
      const tarList = execFileSync('tar', ['-tzf', tarFile], { encoding: 'utf8' });
      expect(tarList).toContain('src/domain.mjs');
      expect(tarList).not.toContain('.env.local');
      expect(tarList).not.toContain('.git/');

      // Update project settings via PATCH
      const patchRes = (await fetch(`${base}/api/projects/${created.project.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          maxRepairAttempts: 5,
          maxBudgetUsd: 12.5,
          requireGate1: true,
        }),
      }).then((r) => r.json())) as {
        project: { maxRepairAttempts: number; maxBudgetUsd: number; requireGate1: boolean };
      };
      expect(patchRes.project.maxRepairAttempts).toBe(5);
      expect(patchRes.project.maxBudgetUsd).toBe(12.5);
      expect(patchRes.project.requireGate1).toBe(true);

      // Delete project and verify workspace directory is cleaned up from disk
      const wsPath = created.project.workspacePath;
      expect(fs.existsSync(wsPath)).toBe(true);
      const delRes = await fetch(`${base}/api/projects/${created.project.id}`, {
        method: 'DELETE',
      });
      expect(delRes.status).toBe(200);
      expect(fs.existsSync(wsPath)).toBe(false);
    } finally {
      app.server.close();
      app.db.close();
    }
  });

  it('supports RBAC member update/delete, Personal API Tokens, payload limit (413), and login rate limiting (429)', async () => {
    const root = makeTempDir('ff-auth-hardening-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'auth.sqlite'),
      workspacesRoot: path.join(root, 'ws'),
      enforceTeamAuth: true,
      maxBodyBytes: 2048,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Oversized body returns 413 Payload Too Large
      const tooBig = await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'Password123!', pad: 'x'.repeat(3000) }),
      });
      expect(tooBig.status).toBe(413);

      // Bootstrap admin
      const boot = (await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Boss', password: 'Password123!' }),
      }).then((r) => r.json())) as { user: { id: string }; token: string };

      // Cannot demote the last admin
      const demoteLast = await fetch(`${base}/api/users/${boot.user.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${boot.token}` },
        body: JSON.stringify({ role: 'viewer' }),
      });
      expect(demoteLast.status).toBe(400);

      // Create member, promote/demote role, reset password, then delete member
      const createdUser = (await fetch(`${base}/api/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${boot.token}` },
        body: JSON.stringify({
          username: 'member1',
          displayName: 'Member One',
          password: 'Password123!',
          role: 'viewer',
        }),
      }).then((r) => r.json())) as { user: { id: string } };

      const updatedUser = (await fetch(`${base}/api/users/${createdUser.user.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${boot.token}` },
        body: JSON.stringify({ role: 'developer', password: 'NewPassword456!' }),
      }).then((r) => r.json())) as { user: { role: string } };
      expect(updatedUser.user.role).toBe('developer');

      // Login with new password succeeds
      const memberLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'member1', password: 'NewPassword456!' }),
      });
      expect(memberLogin.status).toBe(200);

      // Create Personal API Token & authenticate via Bearer PAT
      const patRes = (await fetch(`${base}/api/auth/tokens`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${boot.token}` },
        body: JSON.stringify({ name: 'CI Deploy Token' }),
      }).then((r) => r.json())) as { token: string; summary: { id: string } };
      expect(patRes.token).toMatch(/^ff_pat_/);

      const patAuthCheck = await fetch(`${base}/api/projects`, {
        headers: { authorization: `Bearer ${patRes.token}` },
      });
      expect(patAuthCheck.status).toBe(200);

      // Revoke PAT -> immediately rejected with 401
      const revokeRes = await fetch(`${base}/api/auth/tokens/${patRes.summary.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${boot.token}` },
      });
      expect(revokeRes.status).toBe(200);
      const revokedCheck = await fetch(`${base}/api/projects`, {
        headers: { authorization: `Bearer ${patRes.token}` },
      });
      expect(revokedCheck.status).toBe(401);

      // Delete member succeeds
      const delMember = await fetch(`${base}/api/users/${createdUser.user.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${boot.token}` },
      });
      expect(delMember.status).toBe(200);

      // Login brute-force rate limit triggers 429 on 11th failed attempt
      for (let i = 0; i < 10; i += 1) {
        const fail = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: 'WrongPassword!' }),
        });
        expect(fail.status).toBe(400);
      }
      const rateLimited = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'WrongPassword!' }),
      });
      expect(rateLimited.status).toBe(429);
    } finally {
      app.server.close();
      app.db.close();
    }
  });
});
