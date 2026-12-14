import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { LoopGuardVerdict } from './anti-loop.js';
import type { UserRecord, UserRole } from './auth.js';
import type { ProjectCustomCommands } from './brownfield.js';
import { normalizeDesignMode } from './design-system.js';
import { normalizeStackPreferences } from './profiles/framework-catalog.js';
import type { RunnerRuntimeConfig } from './runners/types.js';
import type { SandboxMode } from './sandbox.js';
import { decryptSecretValue, encryptSecretValue } from './security.js';
import type {
  AuditEventRecord,
  DeployTarget,
  GateLayer,
  GateRecord,
  GateStatus,
  IncidentRecord,
  IncidentSeverity,
  IncidentSource,
  IncidentStatus,
  MobileTestTarget,
  ProjectRecord,
  RepairAttemptRecord,
  RunRecord,
  RunStatus,
  StageId,
  StageRunRecord,
  StageStatus,
} from './types.js';

export class ForgeFlowDB {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_prefix TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        last_used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        requirement TEXT NOT NULL,
        requested_profile_id TEXT NOT NULL,
        resolved_profile_id TEXT,
        stack_preferences_json TEXT,
        workspace_path TEXT NOT NULL,
        runner_id TEXT NOT NULL,
        sandbox_mode TEXT NOT NULL DEFAULT 'host',
        sandbox_image TEXT,
        custom_commands_json TEXT,
        design_mode TEXT NOT NULL DEFAULT 'auto',
        webhook_url TEXT,
        repo_url TEXT,
        git_delivery_mode TEXT NOT NULL DEFAULT 'direct-push',
        canary_enabled INTEGER NOT NULL DEFAULT 0,
        freeze_windows TEXT,
        mobile_test_target TEXT NOT NULL DEFAULT 'auto',
        mobile_device_endpoint TEXT,
        mobile_strict_real_device INTEGER NOT NULL DEFAULT 0,
        deploy_target TEXT NOT NULL DEFAULT 'local-sandbox',
        deploy_endpoint TEXT,
        app_start_command TEXT,
        app_health_path TEXT,
        production_url TEXT,
        auto_rollback_on_incident INTEGER NOT NULL DEFAULT 1,
        auto_hotfix_on_incident INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'local',
        max_repair_attempts INTEGER NOT NULL DEFAULT 3,
        max_budget_usd REAL NOT NULL DEFAULT 5.0,
        require_prd_gate INTEGER NOT NULL DEFAULT 0,
        require_gate_1 INTEGER NOT NULL DEFAULT 1,
        require_test_gate INTEGER NOT NULL DEFAULT 0,
        require_gate_2 INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'idle',
        latest_run_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        iteration_no INTEGER NOT NULL DEFAULT 1,
        change_request TEXT,
        triggered_by TEXT NOT NULL DEFAULT 'local',
        status TEXT NOT NULL,
        current_stage TEXT NOT NULL,
        max_repair_attempts INTEGER NOT NULL,
        max_budget_usd REAL NOT NULL DEFAULT 5.0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        release_tag TEXT,
        branch_name TEXT,
        pr_url TEXT,
        error_message TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS stage_runs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT,
        commit_sha TEXT,
        artifact_files_json TEXT NOT NULL DEFAULT '[]',
        started_at TEXT,
        finished_at TEXT,
        UNIQUE(run_id, stage_id)
      );

      CREATE TABLE IF NOT EXISTS gates (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        stage_id TEXT NOT NULL,
        gate_key TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        reviewer_note TEXT,
        resolved_by TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS repair_attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        slice_id TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        gate_layer TEXT NOT NULL,
        test_lock_valid INTEGER NOT NULL,
        error_fingerprint TEXT NOT NULL DEFAULT '',
        loop_verdict TEXT NOT NULL DEFAULT 'continue',
        error_summary TEXT NOT NULL,
        root_cause TEXT NOT NULL,
        git_diff TEXT NOT NULL,
        passed INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        stage_id TEXT,
        actor TEXT NOT NULL,
        message TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        release_tag TEXT,
        source TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        error_detail TEXT NOT NULL,
        status TEXT NOT NULL,
        rollback_tag TEXT,
        hotfix_run_id TEXT,
        reported_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS runner_configs (
        runner_id TEXT PRIMARY KEY,
        api_key_enc TEXT,
        base_url TEXT,
        model TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, iteration_no DESC);
      CREATE INDEX IF NOT EXISTS idx_stage_runs_run ON stage_runs(run_id);
      CREATE INDEX IF NOT EXISTS idx_events_run ON audit_events(run_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_gates_run ON gates(run_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
      CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
      CREATE INDEX IF NOT EXISTS idx_incidents_project ON incidents(project_id, created_at);
    `);

    this.ensureColumn('projects', 'stack_preferences_json', 'TEXT');
    this.ensureColumn('projects', 'sandbox_mode', "TEXT NOT NULL DEFAULT 'host'");
    this.ensureColumn('projects', 'sandbox_image', 'TEXT');
    this.ensureColumn('projects', 'custom_commands_json', 'TEXT');
    this.ensureColumn('projects', 'design_mode', "TEXT NOT NULL DEFAULT 'auto'");
    this.ensureColumn('projects', 'webhook_url', 'TEXT');
    this.ensureColumn('projects', 'repo_url', 'TEXT');
    this.ensureColumn('projects', 'git_delivery_mode', "TEXT NOT NULL DEFAULT 'direct-push'");
    this.ensureColumn('projects', 'canary_enabled', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('projects', 'freeze_windows', 'TEXT');
    this.ensureColumn('projects', 'mobile_test_target', "TEXT NOT NULL DEFAULT 'auto'");
    this.ensureColumn('projects', 'mobile_device_endpoint', 'TEXT');
    this.ensureColumn('projects', 'mobile_strict_real_device', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('projects', 'deploy_target', "TEXT NOT NULL DEFAULT 'local-sandbox'");
    this.ensureColumn('projects', 'deploy_endpoint', 'TEXT');
    this.ensureColumn('projects', 'app_start_command', 'TEXT');
    this.ensureColumn('projects', 'app_health_path', 'TEXT');
    this.ensureColumn('projects', 'production_url', 'TEXT');
    this.ensureColumn('projects', 'auto_rollback_on_incident', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('projects', 'auto_hotfix_on_incident', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('projects', 'created_by', "TEXT NOT NULL DEFAULT 'local'");
    this.ensureColumn('projects', 'max_budget_usd', 'REAL NOT NULL DEFAULT 5.0');
    this.ensureColumn('projects', 'require_prd_gate', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('projects', 'require_test_gate', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'iteration_no', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('runs', 'change_request', 'TEXT');
    this.ensureColumn('runs', 'triggered_by', "TEXT NOT NULL DEFAULT 'local'");
    this.ensureColumn('runs', 'max_budget_usd', 'REAL NOT NULL DEFAULT 5.0');
    this.ensureColumn('runs', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'estimated_cost_usd', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'duration_ms', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'release_tag', 'TEXT');
    this.ensureColumn('runs', 'branch_name', 'TEXT');
    this.ensureColumn('runs', 'pr_url', 'TEXT');
    this.ensureColumn('gates', 'resolved_by', 'TEXT');
    this.ensureColumn('repair_attempts', 'error_fingerprint', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('repair_attempts', 'loop_verdict', "TEXT NOT NULL DEFAULT 'continue'");
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as { name?: string }[];
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }

  // ---- Users & Sessions ----
  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt?: number };
    return Number(row?.cnt ?? 0);
  }

  insertUser(user: UserRecord, passwordHash: string): void {
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, role, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(user.id, user.username, user.displayName, user.role, passwordHash, user.createdAt);
  }

  listUsers(): UserRecord[] {
    const rows = this.db
      .prepare('SELECT id, username, display_name, role, created_at FROM users ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map(mapUserRow);
  }

  getUserByUsername(username: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT id, username, display_name, role, created_at FROM users WHERE username = ?')
      .get(username) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  getUserAuthByUsername(username: string): { user: UserRecord; passwordHash: string } | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      user: mapUserRow(row),
      passwordHash: String(row.password_hash),
    };
  }

  insertSession(id: string, userId: string, tokenHash: string, expiresAt: string): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, userId, tokenHash, expiresAt, new Date().toISOString());
  }

  getUserBySessionTokenHash(tokenHash: string): UserRecord | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.role, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`
      )
      .get(tokenHash, now) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  deleteSessionByTokenHash(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  deleteSessionsByUserId(userId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  pruneExpiredSessions(): number {
    const res = this.db
      .prepare('DELETE FROM sessions WHERE expires_at <= ?')
      .run(new Date().toISOString());
    return Number(res.changes);
  }

  getUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT id, username, display_name, role, created_at FROM users WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  countAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'")
      .get() as { cnt?: number };
    return Number(row?.cnt ?? 0);
  }

  updateUserRole(id: string, role: UserRole): UserRecord | null {
    this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    return this.getUserById(id);
  }

  updateUserPassword(id: string, passwordHash: string): boolean {
    const res = this.db
      .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      .run(passwordHash, id);
    return Number(res.changes) > 0;
  }

  deleteUser(id: string): boolean {
    const res = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // ---- Personal API Tokens ----
  insertApiToken(token: {
    id: string;
    userId: string;
    name: string;
    tokenPrefix: string;
    tokenHash: string;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO api_tokens (id, user_id, name, token_prefix, token_hash, last_used_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(token.id, token.userId, token.name, token.tokenPrefix, token.tokenHash, token.createdAt);
  }

  listApiTokensByUser(userId: string): {
    id: string;
    name: string;
    tokenPrefix: string;
    lastUsedAt: string | null;
    createdAt: string;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, token_prefix, last_used_at, created_at
         FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC`
      )
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      tokenPrefix: String(r.token_prefix),
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  getUserByApiTokenHash(tokenHash: string): UserRecord | null {
    const row = this.db
      .prepare(
        `SELECT t.id AS token_id, t.last_used_at, u.id, u.username, u.display_name, u.role, u.created_at
         FROM api_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`
      )
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    const prevUsedMs = row.last_used_at ? Date.parse(String(row.last_used_at)) : 0;
    if (!prevUsedMs || Date.now() - prevUsedMs >= 60_000) {
      this.db
        .prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
        .run(new Date().toISOString(), String(row.token_id));
    }
    return mapUserRow(row);
  }

  deleteApiToken(id: string, userId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?')
      .run(id, userId);
    return Number(res.changes) > 0;
  }

  // ---- Projects ----
  insertProject(project: ProjectRecord): void {
    this.db
      .prepare(
        `INSERT INTO projects (
          id, name, slug, requirement, requested_profile_id, resolved_profile_id, stack_preferences_json,
          workspace_path, runner_id, sandbox_mode, sandbox_image, custom_commands_json, design_mode, webhook_url, repo_url,
          git_delivery_mode, canary_enabled, freeze_windows,
          mobile_test_target, mobile_device_endpoint, mobile_strict_real_device,
          deploy_target, deploy_endpoint, app_start_command, app_health_path,
          production_url, auto_rollback_on_incident, auto_hotfix_on_incident,
          created_by, max_repair_attempts, max_budget_usd,
          require_prd_gate, require_gate_1, require_test_gate, require_gate_2, status, latest_run_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        project.name,
        project.slug,
        project.requirement,
        project.requestedProfileId,
        project.resolvedProfileId,
        project.stackPreferences ? JSON.stringify(project.stackPreferences) : null,
        project.workspacePath,
        project.runnerId,
        project.sandboxMode,
        project.sandboxImage,
        project.customCommands ? JSON.stringify(project.customCommands) : null,
        project.designMode,
        project.webhookUrl,
        project.repoUrl,
        project.gitDeliveryMode,
        project.canaryEnabled ? 1 : 0,
        project.freezeWindows,
        project.mobileTestTarget,
        project.mobileDeviceEndpoint,
        project.mobileStrictRealDevice ? 1 : 0,
        project.deployTarget,
        project.deployEndpoint,
        project.appStartCommand,
        project.appHealthPath,
        project.productionUrl,
        project.autoRollbackOnIncident ? 1 : 0,
        project.autoHotfixOnIncident ? 1 : 0,
        project.createdBy,
        project.maxRepairAttempts,
        project.maxBudgetUsd,
        project.requirePrdGate ? 1 : 0,
        project.requireGate1 ? 1 : 0,
        project.requireTestGate ? 1 : 0,
        project.requireGate2 ? 1 : 0,
        project.status,
        project.latestRunId,
        project.createdAt,
        project.updatedAt
      );
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map(mapProjectRow);
  }

  getProject(id: string): ProjectRecord | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapProjectRow(row) : null;
  }

  updateProject(
    id: string,
    patch: Partial<
      Pick<ProjectRecord, 'resolvedProfileId' | 'status' | 'latestRunId' | 'updatedAt'>
    >
  ): void {
    const current = this.getProject(id);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE projects
         SET resolved_profile_id = ?, status = ?, latest_run_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.resolvedProfileId !== undefined
          ? patch.resolvedProfileId
          : current.resolvedProfileId,
        patch.status ?? current.status,
        patch.latestRunId !== undefined ? patch.latestRunId : current.latestRunId,
        patch.updatedAt ?? new Date().toISOString(),
        id
      );
  }

  updateProjectSettings(
    id: string,
    patch: Partial<
      Pick<
        ProjectRecord,
        | 'name'
        | 'requirement'
        | 'stackPreferences'
        | 'runnerId'
        | 'sandboxMode'
        | 'sandboxImage'
        | 'customCommands'
        | 'designMode'
        | 'webhookUrl'
        | 'repoUrl'
        | 'gitDeliveryMode'
        | 'canaryEnabled'
        | 'freezeWindows'
        | 'mobileTestTarget'
        | 'mobileDeviceEndpoint'
        | 'mobileStrictRealDevice'
        | 'deployTarget'
        | 'deployEndpoint'
        | 'appStartCommand'
        | 'appHealthPath'
        | 'productionUrl'
        | 'autoRollbackOnIncident'
        | 'autoHotfixOnIncident'
        | 'maxRepairAttempts'
        | 'maxBudgetUsd'
        | 'requirePrdGate'
        | 'requireGate1'
        | 'requireTestGate'
        | 'requireGate2'
      >
    >
  ): ProjectRecord | null {
    const current = this.getProject(id);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE projects
         SET name = ?, requirement = ?, stack_preferences_json = ?, runner_id = ?, sandbox_mode = ?, sandbox_image = ?, custom_commands_json = ?, design_mode = ?, webhook_url = ?,
             repo_url = ?, git_delivery_mode = ?, canary_enabled = ?, freeze_windows = ?,
             mobile_test_target = ?, mobile_device_endpoint = ?,
             mobile_strict_real_device = ?, deploy_target = ?, deploy_endpoint = ?,
             app_start_command = ?, app_health_path = ?,
             production_url = ?, auto_rollback_on_incident = ?, auto_hotfix_on_incident = ?,
             max_repair_attempts = ?, max_budget_usd = ?,
             require_prd_gate = ?, require_gate_1 = ?, require_test_gate = ?, require_gate_2 = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? current.name,
        patch.requirement ?? current.requirement,
        patch.stackPreferences !== undefined
          ? patch.stackPreferences
            ? JSON.stringify(normalizeStackPreferences(patch.stackPreferences))
            : null
          : current.stackPreferences
            ? JSON.stringify(current.stackPreferences)
            : null,
        patch.runnerId ?? current.runnerId,
        patch.sandboxMode ?? current.sandboxMode,
        patch.sandboxImage !== undefined ? patch.sandboxImage : current.sandboxImage,
        patch.customCommands !== undefined
          ? patch.customCommands
            ? JSON.stringify(patch.customCommands)
            : null
          : current.customCommands
            ? JSON.stringify(current.customCommands)
            : null,
        patch.designMode ?? current.designMode,
        patch.webhookUrl !== undefined ? patch.webhookUrl : current.webhookUrl,
        patch.repoUrl !== undefined ? patch.repoUrl : current.repoUrl,
        patch.gitDeliveryMode ?? current.gitDeliveryMode,
        (patch.canaryEnabled ?? current.canaryEnabled) ? 1 : 0,
        patch.freezeWindows !== undefined ? patch.freezeWindows : current.freezeWindows,
        patch.mobileTestTarget ?? current.mobileTestTarget,
        patch.mobileDeviceEndpoint !== undefined
          ? patch.mobileDeviceEndpoint
          : current.mobileDeviceEndpoint,
        (patch.mobileStrictRealDevice ?? current.mobileStrictRealDevice) ? 1 : 0,
        patch.deployTarget ?? current.deployTarget,
        patch.deployEndpoint !== undefined ? patch.deployEndpoint : current.deployEndpoint,
        patch.appStartCommand !== undefined ? patch.appStartCommand : current.appStartCommand,
        patch.appHealthPath !== undefined ? patch.appHealthPath : current.appHealthPath,
        patch.productionUrl !== undefined ? patch.productionUrl : current.productionUrl,
        (patch.autoRollbackOnIncident ?? current.autoRollbackOnIncident) ? 1 : 0,
        (patch.autoHotfixOnIncident ?? current.autoHotfixOnIncident) ? 1 : 0,
        patch.maxRepairAttempts ?? current.maxRepairAttempts,
        patch.maxBudgetUsd ?? current.maxBudgetUsd,
        (patch.requirePrdGate ?? current.requirePrdGate) ? 1 : 0,
        (patch.requireGate1 ?? current.requireGate1) ? 1 : 0,
        (patch.requireTestGate ?? current.requireTestGate) ? 1 : 0,
        (patch.requireGate2 ?? current.requireGate2) ? 1 : 0,
        new Date().toISOString(),
        id
      );
    return this.getProject(id);
  }

  deleteProject(id: string): boolean {
    const result = this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  // ---- Runs ----
  insertRun(run: RunRecord): void {
    this.db
      .prepare(
        `INSERT INTO runs (
          id, project_id, iteration_no, change_request, triggered_by, status, current_stage,
          max_repair_attempts, max_budget_usd, input_tokens, output_tokens,
          estimated_cost_usd, duration_ms, release_tag, branch_name, pr_url, error_message, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.projectId,
        run.iterationNo,
        run.changeRequest,
        run.triggeredBy,
        run.status,
        run.currentStage,
        run.maxRepairAttempts,
        run.maxBudgetUsd,
        run.inputTokens,
        run.outputTokens,
        run.estimatedCostUsd,
        run.durationMs,
        run.releaseTag,
        run.branchName ?? null,
        run.prUrl ?? null,
        run.errorMessage,
        run.startedAt,
        run.finishedAt
      );
  }

  getRun(id: string): RunRecord | null {
    const row = this.db
      .prepare('SELECT * FROM runs WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapRunRow(row) : null;
  }

  listRunsForProject(projectId: string, limit = 200): RunRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM runs WHERE project_id = ? ORDER BY iteration_no DESC, started_at DESC LIMIT ?'
      )
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map(mapRunRow);
  }

  listStaleRunningRuns(): RunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE status IN ('running', 'queued')")
      .all() as Record<string, unknown>[];
    return rows.map(mapRunRow);
  }

  updateRun(
    id: string,
    patch: Partial<
      Pick<
        RunRecord,
        | 'status'
        | 'currentStage'
        | 'errorMessage'
        | 'finishedAt'
        | 'inputTokens'
        | 'outputTokens'
        | 'estimatedCostUsd'
        | 'durationMs'
        | 'releaseTag'
        | 'branchName'
        | 'prUrl'
      >
    >
  ): void {
    const current = this.getRun(id);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE runs
         SET status = ?, current_stage = ?, error_message = ?, finished_at = ?,
             input_tokens = ?, output_tokens = ?, estimated_cost_usd = ?,
             duration_ms = ?, release_tag = ?, branch_name = ?, pr_url = ?
         WHERE id = ?`
      )
      .run(
        patch.status ?? current.status,
        patch.currentStage ?? current.currentStage,
        patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
        patch.finishedAt !== undefined ? patch.finishedAt : current.finishedAt,
        patch.inputTokens ?? current.inputTokens,
        patch.outputTokens ?? current.outputTokens,
        patch.estimatedCostUsd ?? current.estimatedCostUsd,
        patch.durationMs ?? current.durationMs,
        patch.releaseTag !== undefined ? patch.releaseTag : current.releaseTag,
        (patch.branchName !== undefined ? patch.branchName : current.branchName) ?? null,
        (patch.prUrl !== undefined ? patch.prUrl : current.prUrl) ?? null,
        id
      );
  }

  addRunUsage(
    id: string,
    delta: { inputTokens: number; outputTokens: number; estimatedCostUsd: number; durationMs: number }
  ): RunRecord | null {
    const res = this.db
      .prepare(
        `UPDATE runs
         SET input_tokens = input_tokens + ?,
             output_tokens = output_tokens + ?,
             estimated_cost_usd = ROUND(estimated_cost_usd + ?, 4),
             duration_ms = duration_ms + ?
         WHERE id = ?`
      )
      .run(delta.inputTokens, delta.outputTokens, delta.estimatedCostUsd, delta.durationMs, id);
    if (Number(res.changes) === 0) return null;
    return this.getRun(id);
  }

  // ---- Stage Runs ----
  upsertStageRun(stage: StageRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO stage_runs (
          id, run_id, stage_id, status, summary, commit_sha,
          artifact_files_json, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, stage_id) DO UPDATE SET
          status = excluded.status,
          summary = excluded.summary,
          commit_sha = excluded.commit_sha,
          artifact_files_json = excluded.artifact_files_json,
          started_at = COALESCE(stage_runs.started_at, excluded.started_at),
          finished_at = excluded.finished_at`
      )
      .run(
        stage.id,
        stage.runId,
        stage.stageId,
        stage.status,
        stage.summary,
        stage.commitSha,
        JSON.stringify(stage.artifactFiles),
        stage.startedAt,
        stage.finishedAt
      );
  }

  listStageRuns(runId: string): StageRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM stage_runs WHERE run_id = ?')
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapStageRunRow);
  }

  // ---- Gates ----
  insertGate(gate: GateRecord): void {
    this.db
      .prepare(
        `INSERT INTO gates (
          id, run_id, stage_id, gate_key, title, description,
          status, reviewer_note, resolved_by, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        gate.id,
        gate.runId,
        gate.stageId,
        gate.gateKey,
        gate.title,
        gate.description,
        gate.status,
        gate.reviewerNote,
        gate.resolvedBy,
        gate.createdAt,
        gate.resolvedAt
      );
  }

  getGate(id: string): GateRecord | null {
    const row = this.db
      .prepare('SELECT * FROM gates WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapGateRow(row) : null;
  }

  listGates(runId: string): GateRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM gates WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapGateRow);
  }

  resolveGate(
    id: string,
    status: GateStatus,
    reviewerNote: string | null,
    resolvedBy: string
  ): GateRecord | null {
    const resolvedAt = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE gates
         SET status = ?, reviewer_note = ?, resolved_by = ?, resolved_at = ?
         WHERE id = ?`
      )
      .run(status, reviewerNote, resolvedBy, resolvedAt, id);
    return this.getGate(id);
  }

  // ---- Repair Attempts ----
  insertRepairAttempt(attempt: RepairAttemptRecord): void {
    this.db
      .prepare(
        `INSERT INTO repair_attempts (
          id, run_id, slice_id, attempt_no, gate_layer, test_lock_valid,
          error_fingerprint, loop_verdict,
          error_summary, root_cause, git_diff, passed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        attempt.id,
        attempt.runId,
        attempt.sliceId,
        attempt.attemptNo,
        attempt.gateLayer,
        attempt.testLockValid ? 1 : 0,
        attempt.errorFingerprint,
        attempt.loopVerdict,
        attempt.errorSummary,
        attempt.rootCause,
        attempt.gitDiff,
        attempt.passed ? 1 : 0,
        attempt.createdAt
      );
  }

  listRepairAttempts(runId: string): RepairAttemptRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM repair_attempts WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapRepairRow);
  }

  // ---- Audit Events ----
  insertAuditEvent(event: AuditEventRecord): void {
    this.db
      .prepare(
        `INSERT INTO audit_events (
          id, run_id, project_id, event_type, stage_id, actor, message, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.id,
        event.runId,
        event.projectId,
        event.eventType,
        event.stageId,
        event.actor,
        event.message,
        JSON.stringify(event.payload),
        event.createdAt
      );
  }

  listAuditEvents(runId: string, limit = 1000): AuditEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_events WHERE run_id = ? ORDER BY created_at ASC LIMIT ?')
      .all(runId, limit) as Record<string, unknown>[];
    return rows.map(mapAuditRow);
  }

  // ---- Production Incidents (Day-2 Ops) ----
  insertIncident(incident: IncidentRecord): void {
    this.db
      .prepare(
        `INSERT INTO incidents (
          id, project_id, release_tag, source, severity, title, error_detail,
          status, rollback_tag, hotfix_run_id, reported_by, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        incident.id,
        incident.projectId,
        incident.releaseTag,
        incident.source,
        incident.severity,
        incident.title,
        incident.errorDetail,
        incident.status,
        incident.rollbackTag,
        incident.hotfixRunId,
        incident.reportedBy,
        incident.createdAt,
        incident.resolvedAt
      );
  }

  getIncident(id: string): IncidentRecord | null {
    const row = this.db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapIncidentRow(row) : null;
  }

  listIncidentsForProject(projectId: string, limit = 200): IncidentRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM incidents WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map(mapIncidentRow);
  }

  findIncidentByHotfixRunId(runId: string): IncidentRecord | null {
    const row = this.db
      .prepare('SELECT * FROM incidents WHERE hotfix_run_id = ?')
      .get(runId) as Record<string, unknown> | undefined;
    return row ? mapIncidentRow(row) : null;
  }

  updateIncident(
    id: string,
    patch: Partial<Pick<IncidentRecord, 'status' | 'rollbackTag' | 'hotfixRunId' | 'resolvedAt'>>
  ): IncidentRecord | null {
    const current = this.getIncident(id);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE incidents
         SET status = ?, rollback_tag = ?, hotfix_run_id = ?, resolved_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status ?? current.status,
        patch.rollbackTag !== undefined ? patch.rollbackTag : current.rollbackTag,
        patch.hotfixRunId !== undefined ? patch.hotfixRunId : current.hotfixRunId,
        patch.resolvedAt !== undefined ? patch.resolvedAt : current.resolvedAt,
        id
      );
    return this.getIncident(id);
  }

  // ---- Dynamic Runtime LLM / Ollama Runner Configs ----
  getRunnerConfig(runnerId: string): RunnerRuntimeConfig | null {
    const row = this.db
      .prepare('SELECT * FROM runner_configs WHERE runner_id = ?')
      .get(runnerId) as Record<string, unknown> | undefined;
    return row ? mapRunnerConfigRow(row) : null;
  }

  listRunnerConfigs(): RunnerRuntimeConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM runner_configs ORDER BY runner_id ASC')
      .all() as Record<string, unknown>[];
    return rows.map(mapRunnerConfigRow);
  }

  upsertRunnerConfig(input: {
    runnerId: string;
    apiKey?: string | null;
    clearApiKey?: boolean;
    baseUrl?: string | null;
    model?: string | null;
    enabled?: boolean;
  }): RunnerRuntimeConfig {
    const existing = this.db
      .prepare('SELECT api_key_enc, base_url, model, enabled FROM runner_configs WHERE runner_id = ?')
      .get(input.runnerId) as
      | { api_key_enc?: string | null; base_url?: string | null; model?: string | null; enabled?: number }
      | undefined;

    let nextApiKeyEnc: string | null = existing?.api_key_enc ?? null;
    if (input.clearApiKey) {
      nextApiKeyEnc = null;
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      nextApiKeyEnc = encryptSecretValue(input.apiKey.trim());
    }

    const nextBaseUrl =
      input.baseUrl !== undefined
        ? input.baseUrl?.trim() || null
        : (existing?.base_url ?? null);
    const nextModel =
      input.model !== undefined
        ? input.model?.trim() || null
        : (existing?.model ?? null);
    const nextEnabled =
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : (existing?.enabled ?? 1);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO runner_configs (runner_id, api_key_enc, base_url, model, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(runner_id) DO UPDATE SET
           api_key_enc = excluded.api_key_enc,
           base_url = excluded.base_url,
           model = excluded.model,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`
      )
      .run(input.runnerId, nextApiKeyEnc, nextBaseUrl, nextModel, nextEnabled, now);

    return this.getRunnerConfig(input.runnerId)!;
  }

  deleteRunnerConfig(runnerId: string): boolean {
    const res = this.db.prepare('DELETE FROM runner_configs WHERE runner_id = ?').run(runnerId);
    return Number(res.changes) > 0;
  }
}

function mapRunnerConfigRow(r: Record<string, unknown>): RunnerRuntimeConfig {
  let decryptedKey: string | null = null;
  if (r.api_key_enc && String(r.api_key_enc).trim()) {
    try {
      decryptedKey = decryptSecretValue(String(r.api_key_enc));
    } catch {
      decryptedKey = null;
    }
  }
  return {
    runnerId: String(r.runner_id),
    apiKey: decryptedKey,
    baseUrl: r.base_url ? String(r.base_url) : null,
    model: r.model ? String(r.model) : null,
    enabled: r.enabled === undefined ? true : Number(r.enabled) === 1,
    updatedAt: String(r.updated_at),
  };
}

function mapUserRow(r: Record<string, unknown>): UserRecord {
  return {
    id: String(r.id),
    username: String(r.username),
    displayName: String(r.display_name),
    role: String(r.role) as UserRole,
    createdAt: String(r.created_at),
  };
}

function mapProjectRow(r: Record<string, unknown>): ProjectRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    slug: String(r.slug),
    requirement: String(r.requirement),
    requestedProfileId: String(r.requested_profile_id),
    resolvedProfileId: r.resolved_profile_id ? String(r.resolved_profile_id) : null,
    stackPreferences: (() => {
      if (!r.stack_preferences_json) return null;
      try {
        return normalizeStackPreferences(JSON.parse(String(r.stack_preferences_json)));
      } catch {
        return null;
      }
    })(),
    workspacePath: String(r.workspace_path),
    runnerId: String(r.runner_id),
    sandboxMode: (String(r.sandbox_mode || 'host') as SandboxMode),
    sandboxImage: r.sandbox_image ? String(r.sandbox_image) : null,
    customCommands: r.custom_commands_json
      ? (JSON.parse(String(r.custom_commands_json)) as ProjectCustomCommands)
      : null,
    designMode: normalizeDesignMode(r.design_mode ? String(r.design_mode) : null),
    webhookUrl: r.webhook_url ? String(r.webhook_url) : null,
    repoUrl: r.repo_url ? String(r.repo_url) : null,
    gitDeliveryMode: r.git_delivery_mode === 'pull-request' ? 'pull-request' : 'direct-push',
    canaryEnabled: Number(r.canary_enabled ?? 0) === 1,
    freezeWindows: r.freeze_windows ? String(r.freeze_windows) : null,
    mobileTestTarget: (String(r.mobile_test_target || 'auto') as MobileTestTarget),
    mobileDeviceEndpoint: r.mobile_device_endpoint ? String(r.mobile_device_endpoint) : null,
    mobileStrictRealDevice: Number(r.mobile_strict_real_device ?? 0) === 1,
    deployTarget: (String(r.deploy_target || 'local-sandbox') as DeployTarget),
    deployEndpoint: r.deploy_endpoint ? String(r.deploy_endpoint) : null,
    appStartCommand: r.app_start_command ? String(r.app_start_command) : null,
    appHealthPath: r.app_health_path ? String(r.app_health_path) : null,
    productionUrl: r.production_url ? String(r.production_url) : null,
    autoRollbackOnIncident: r.auto_rollback_on_incident === undefined ? true : Number(r.auto_rollback_on_incident) === 1,
    autoHotfixOnIncident: Number(r.auto_hotfix_on_incident ?? 0) === 1,
    createdBy: String(r.created_by ?? 'local'),
    maxRepairAttempts: Number(r.max_repair_attempts),
    maxBudgetUsd: Number(r.max_budget_usd ?? 5),
    requirePrdGate: Number(r.require_prd_gate ?? 0) === 1,
    requireGate1: Number(r.require_gate_1) === 1,
    requireTestGate: Number(r.require_test_gate ?? 0) === 1,
    requireGate2: Number(r.require_gate_2) === 1,
    status: String(r.status) as ProjectRecord['status'],
    latestRunId: r.latest_run_id ? String(r.latest_run_id) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapRunRow(r: Record<string, unknown>): RunRecord {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    iterationNo: Number(r.iteration_no ?? 1),
    changeRequest: r.change_request ? String(r.change_request) : null,
    triggeredBy: String(r.triggered_by ?? 'local'),
    status: String(r.status) as RunStatus,
    currentStage: String(r.current_stage) as StageId,
    maxRepairAttempts: Number(r.max_repair_attempts),
    maxBudgetUsd: Number(r.max_budget_usd ?? 5),
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
    durationMs: Number(r.duration_ms ?? 0),
    releaseTag: r.release_tag ? String(r.release_tag) : null,
    branchName: r.branch_name ? String(r.branch_name) : null,
    prUrl: r.pr_url ? String(r.pr_url) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    startedAt: String(r.started_at),
    finishedAt: r.finished_at ? String(r.finished_at) : null,
  };
}

function mapStageRunRow(r: Record<string, unknown>): StageRunRecord {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    stageId: String(r.stage_id) as StageId,
    status: String(r.status) as StageStatus,
    summary: r.summary ? String(r.summary) : null,
    commitSha: r.commit_sha ? String(r.commit_sha) : null,
    artifactFiles: JSON.parse(String(r.artifact_files_json || '[]')) as string[],
    startedAt: r.started_at ? String(r.started_at) : null,
    finishedAt: r.finished_at ? String(r.finished_at) : null,
  };
}

function mapGateRow(r: Record<string, unknown>): GateRecord {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    stageId: String(r.stage_id) as StageId,
    gateKey: String(r.gate_key),
    title: String(r.title),
    description: String(r.description),
    status: String(r.status) as GateStatus,
    reviewerNote: r.reviewer_note ? String(r.reviewer_note) : null,
    resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
    createdAt: String(r.created_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
  };
}

function mapRepairRow(r: Record<string, unknown>): RepairAttemptRecord {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    sliceId: String(r.slice_id),
    attemptNo: Number(r.attempt_no),
    gateLayer: String(r.gate_layer) as GateLayer,
    testLockValid: Number(r.test_lock_valid) === 1,
    errorFingerprint: String(r.error_fingerprint ?? ''),
    loopVerdict: (String(r.loop_verdict || 'continue') as LoopGuardVerdict),
    errorSummary: String(r.error_summary),
    rootCause: String(r.root_cause),
    gitDiff: String(r.git_diff),
    passed: Number(r.passed) === 1,
    createdAt: String(r.created_at),
  };
}

function mapAuditRow(r: Record<string, unknown>): AuditEventRecord {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    projectId: String(r.project_id),
    eventType: String(r.event_type),
    stageId: r.stage_id ? (String(r.stage_id) as StageId) : null,
    actor: String(r.actor),
    message: String(r.message),
    payload: JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>,
    createdAt: String(r.created_at),
  };
}

function mapIncidentRow(r: Record<string, unknown>): IncidentRecord {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    releaseTag: r.release_tag ? String(r.release_tag) : null,
    source: String(r.source) as IncidentSource,
    severity: String(r.severity) as IncidentSeverity,
    title: String(r.title),
    errorDetail: String(r.error_detail),
    status: String(r.status) as IncidentStatus,
    rollbackTag: r.rollback_tag ? String(r.rollback_tag) : null,
    hotfixRunId: r.hotfix_run_id ? String(r.hotfix_run_id) : null,
    reportedBy: String(r.reported_by),
    createdAt: String(r.created_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
  };
}
