import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { LoopGuardVerdict } from './anti-loop.js';
import type { UserRecord, UserRole } from './auth.js';
import type { ProjectCustomCommands } from './brownfield.js';
import { normalizeDesignMode } from './design-system.js';
import { normalizeStackPreferences } from './profiles/framework-catalog.js';
import { normalizeVerificationPolicy } from './qa/verification-plan.js';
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

type Row = Record<string, unknown>;
type SqlVal = SQLInputValue;

const optStr = (v: unknown): string | null => (v ? String(v) : null);
const boolInt = (v: boolean | undefined): number => (v ? 1 : 0);
const parseJson = <T>(raw: unknown, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
};

const DDL_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
  role TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_prefix TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  last_used_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, requirement TEXT NOT NULL,
  requested_profile_id TEXT NOT NULL, resolved_profile_id TEXT, stack_preferences_json TEXT,
  workspace_path TEXT NOT NULL, runner_id TEXT NOT NULL, sandbox_mode TEXT NOT NULL DEFAULT 'host',
  sandbox_image TEXT, custom_commands_json TEXT, design_mode TEXT NOT NULL DEFAULT 'auto',
  design_creativity INTEGER NOT NULL DEFAULT 50,
  webhook_url TEXT, repo_url TEXT, git_delivery_mode TEXT NOT NULL DEFAULT 'direct-push',
  canary_enabled INTEGER NOT NULL DEFAULT 0, freeze_windows TEXT,
  mobile_test_target TEXT NOT NULL DEFAULT 'auto', mobile_device_endpoint TEXT,
  mobile_strict_real_device INTEGER NOT NULL DEFAULT 0,
  verification_policy_json TEXT,
  deploy_target TEXT NOT NULL DEFAULT 'local-sandbox', deploy_endpoint TEXT,
  app_start_command TEXT, app_health_path TEXT, production_url TEXT,
  auto_rollback_on_incident INTEGER NOT NULL DEFAULT 1, auto_hotfix_on_incident INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'local', max_repair_attempts INTEGER NOT NULL DEFAULT 3,
  max_budget_usd REAL NOT NULL DEFAULT 5.0, require_prd_gate INTEGER NOT NULL DEFAULT 0,
  require_gate_1 INTEGER NOT NULL DEFAULT 1, require_test_gate INTEGER NOT NULL DEFAULT 0,
  require_gate_2 INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'idle',
  latest_run_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  iteration_no INTEGER NOT NULL DEFAULT 1, change_request TEXT, triggered_by TEXT NOT NULL DEFAULT 'local',
  status TEXT NOT NULL, current_stage TEXT NOT NULL, max_repair_attempts INTEGER NOT NULL,
  max_budget_usd REAL NOT NULL DEFAULT 5.0, input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0, estimated_cost_usd REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0, release_tag TEXT, branch_name TEXT, pr_url TEXT,
  error_message TEXT, started_at TEXT NOT NULL, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS stage_runs (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  stage_id TEXT NOT NULL, status TEXT NOT NULL, summary TEXT, commit_sha TEXT,
  artifact_files_json TEXT NOT NULL DEFAULT '[]',
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  started_at TEXT, finished_at TEXT,
  UNIQUE(run_id, stage_id)
);
CREATE TABLE IF NOT EXISTS gates (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  stage_id TEXT NOT NULL, gate_key TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  status TEXT NOT NULL, reviewer_note TEXT, resolved_by TEXT, created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS repair_attempts (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  slice_id TEXT NOT NULL, attempt_no INTEGER NOT NULL, gate_layer TEXT NOT NULL,
  test_lock_valid INTEGER NOT NULL, error_fingerprint TEXT NOT NULL DEFAULT '',
  loop_verdict TEXT NOT NULL DEFAULT 'continue', error_summary TEXT NOT NULL,
  root_cause TEXT NOT NULL, git_diff TEXT NOT NULL, passed INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, event_type TEXT NOT NULL,
  stage_id TEXT, actor TEXT NOT NULL, message TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  release_tag TEXT, source TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL,
  error_detail TEXT NOT NULL, status TEXT NOT NULL, rollback_tag TEXT, hotfix_run_id TEXT,
  reported_by TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS runner_configs (
  runner_id TEXT PRIMARY KEY, api_key_enc TEXT, base_url TEXT, model TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_kv_settings (
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS design_inspirations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, source_url TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general', tags_json TEXT NOT NULL DEFAULT '[]',
  dna_json TEXT NOT NULL, cross_domain_note TEXT NOT NULL DEFAULT '',
  screenshot_base64 TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, iteration_no DESC);
CREATE INDEX IF NOT EXISTS idx_stage_runs_run ON stage_runs(run_id);
CREATE INDEX IF NOT EXISTS idx_events_run ON audit_events(run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_gates_run ON gates(run_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_incidents_project ON incidents(project_id, created_at);
`;

const MIGRATIONS: [string, string, string][] = [
  ['projects', 'stack_preferences_json', 'TEXT'],
  ['projects', 'sandbox_mode', "TEXT NOT NULL DEFAULT 'host'"],
  ['projects', 'sandbox_image', 'TEXT'],
  ['projects', 'custom_commands_json', 'TEXT'],
  ['projects', 'design_mode', "TEXT NOT NULL DEFAULT 'auto'"],
  ['projects', 'design_creativity', 'INTEGER NOT NULL DEFAULT 50'],
  ['projects', 'webhook_url', 'TEXT'],
  ['projects', 'repo_url', 'TEXT'],
  ['projects', 'git_delivery_mode', "TEXT NOT NULL DEFAULT 'direct-push'"],
  ['projects', 'canary_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'freeze_windows', 'TEXT'],
  ['projects', 'mobile_test_target', "TEXT NOT NULL DEFAULT 'auto'"],
  ['projects', 'mobile_device_endpoint', 'TEXT'],
  ['projects', 'mobile_strict_real_device', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'verification_policy_json', 'TEXT'],
  ['projects', 'deploy_target', "TEXT NOT NULL DEFAULT 'local-sandbox'"],
  ['projects', 'deploy_endpoint', 'TEXT'],
  ['projects', 'app_start_command', 'TEXT'],
  ['projects', 'app_health_path', 'TEXT'],
  ['projects', 'production_url', 'TEXT'],
  ['projects', 'auto_rollback_on_incident', 'INTEGER NOT NULL DEFAULT 1'],
  ['projects', 'auto_hotfix_on_incident', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'created_by', "TEXT NOT NULL DEFAULT 'local'"],
  ['projects', 'max_budget_usd', 'REAL NOT NULL DEFAULT 5.0'],
  ['projects', 'require_prd_gate', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'require_test_gate', 'INTEGER NOT NULL DEFAULT 0'],
  ['runs', 'iteration_no', 'INTEGER NOT NULL DEFAULT 1'],
  ['runs', 'change_request', 'TEXT'],
  ['runs', 'triggered_by', "TEXT NOT NULL DEFAULT 'local'"],
  ['runs', 'max_budget_usd', 'REAL NOT NULL DEFAULT 5.0'],
  ['runs', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['runs', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['runs', 'estimated_cost_usd', 'REAL NOT NULL DEFAULT 0'],
  ['runs', 'duration_ms', 'INTEGER NOT NULL DEFAULT 0'],
  ['runs', 'release_tag', 'TEXT'],
  ['runs', 'branch_name', 'TEXT'],
  ['runs', 'pr_url', 'TEXT'],
  ['gates', 'resolved_by', 'TEXT'],
  ['repair_attempts', 'error_fingerprint', "TEXT NOT NULL DEFAULT ''"],
  ['repair_attempts', 'loop_verdict', "TEXT NOT NULL DEFAULT 'continue'"],
  ['stage_runs', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['stage_runs', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0'],
  ['stage_runs', 'estimated_cost_usd', 'REAL NOT NULL DEFAULT 0'],
];

export class ForgeFlowDB {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864;');
    this.db.exec(DDL_SQL);
    if (dbPath !== ':memory:' && process.platform !== 'win32') {
      for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        try { if (fs.existsSync(f)) fs.chmodSync(f, 0o600); } catch { /* ignore */ }
      }
    }
    const colCache = new Map<string, Set<string>>();
    for (const [table, col, def] of MIGRATIONS) {
      let cols = colCache.get(table);
      if (!cols) {
        cols = new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[]).map((c) => c.name ?? ''));
        colCache.set(table, cols);
      }
      if (!cols.has(col)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
        cols.add(col);
      }
    }
  }

  private insertObj(table: string, data: Record<string, SqlVal>): void {
    const keys = Object.keys(data);
    this.db
      .prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
      .run(...keys.map((k) => data[k] ?? null));
  }

  private updateById(table: string, id: string, data: Record<string, SqlVal>): number {
    const keys = Object.keys(data);
    if (!keys.length) return 0;
    const res = this.db
      .prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => data[k] ?? null), id);
    return Number(res.changes);
  }

  private one<T>(sql: string, map: (r: Row) => T, ...args: SqlVal[]): T | null {
    const row = this.db.prepare(sql).get(...args) as Row | undefined;
    return row ? map(row) : null;
  }

  private many<T>(sql: string, map: (r: Row) => T, ...args: SqlVal[]): T[] {
    return (this.db.prepare(sql).all(...args) as Row[]).map(map);
  }

  close = () => this.db.close();

  pruneOldAuditEvents(maxRows = 20_000, maxAgeDays = 90): number {
    let removed = 0;
    const cutoff = new Date(Date.now() - Math.max(1, maxAgeDays) * 86_400_000).toISOString();
    removed += Number(this.db.prepare('DELETE FROM audit_events WHERE created_at < ?').run(cutoff).changes);
    const total = Number((this.db.prepare('SELECT COUNT(*) AS cnt FROM audit_events').get() as { cnt?: number })?.cnt ?? 0);
    if (total > maxRows) {
      const excess = total - maxRows;
      removed += Number(this.db.prepare(
        'DELETE FROM audit_events WHERE id IN (SELECT id FROM audit_events ORDER BY created_at ASC LIMIT ?)'
      ).run(excess).changes);
    }
    return removed;
  }

  // ---- Users & Sessions ----
  countUsers = () => Number((this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt?: number })?.cnt ?? 0);
  countAdmins = () => Number((this.db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get() as { cnt?: number })?.cnt ?? 0);
  listUsers = () => this.many('SELECT id, username, display_name, role, created_at FROM users ORDER BY created_at ASC', mapUserRow);
  getUserById = (id: string) => this.one('SELECT id, username, display_name, role, created_at FROM users WHERE id = ?', mapUserRow, id);
  getUserByUsername = (u: string) => this.one('SELECT id, username, display_name, role, created_at FROM users WHERE username = ?', mapUserRow, u);

  insertUser(user: UserRecord, passwordHash: string): void {
    this.insertObj('users', {
      id: user.id, username: user.username, display_name: user.displayName,
      role: user.role, password_hash: passwordHash, created_at: user.createdAt,
    });
  }

  getUserAuthByUsername(username: string): { user: UserRecord; passwordHash: string } | null {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as Row | undefined;
    return row ? { user: mapUserRow(row), passwordHash: String(row.password_hash) } : null;
  }

  insertSession(id: string, userId: string, tokenHash: string, expiresAt: string): void {
    this.insertObj('sessions', { id, user_id: userId, token_hash: tokenHash, expires_at: expiresAt, created_at: new Date().toISOString() });
  }

  getUserBySessionTokenHash(tokenHash: string): UserRecord | null {
    return this.one(
      'SELECT u.id, u.username, u.display_name, u.role, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
      mapUserRow, tokenHash, new Date().toISOString()
    );
  }

  deleteSessionByTokenHash = (h: string) => { this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h); };
  deleteSessionsByUserId = (id: string) => { this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); };
  pruneExpiredSessions = () => Number(this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString()).changes);
  updateUserRole = (id: string, role: UserRole) => { this.updateById('users', id, { role }); return this.getUserById(id); };
  updateUserPassword = (id: string, passwordHash: string) => this.updateById('users', id, { password_hash: passwordHash }) > 0;
  deleteUser = (id: string) => Number(this.db.prepare('DELETE FROM users WHERE id = ?').run(id).changes) > 0;

  // ---- Personal API Tokens ----
  insertApiToken(t: { id: string; userId: string; name: string; tokenPrefix: string; tokenHash: string; createdAt: string }): void {
    this.insertObj('api_tokens', {
      id: t.id, user_id: t.userId, name: t.name, token_prefix: t.tokenPrefix,
      token_hash: t.tokenHash, last_used_at: null, created_at: t.createdAt,
    });
  }

  listApiTokensByUser(userId: string) {
    return this.many(
      'SELECT id, name, token_prefix, last_used_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC',
      (r) => ({ id: String(r.id), name: String(r.name), tokenPrefix: String(r.token_prefix), lastUsedAt: optStr(r.last_used_at), createdAt: String(r.created_at) }),
      userId
    );
  }

  getUserByApiTokenHash(tokenHash: string): UserRecord | null {
    const row = this.db.prepare(
      'SELECT t.id AS token_id, t.last_used_at, u.id, u.username, u.display_name, u.role, u.created_at FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?'
    ).get(tokenHash) as Row | undefined;
    if (!row) return null;
    const prevMs = row.last_used_at ? Date.parse(String(row.last_used_at)) : 0;
    if (!prevMs || Date.now() - prevMs >= 60_000) {
      this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), String(row.token_id));
    }
    return mapUserRow(row);
  }

  deleteApiToken = (id: string, userId: string) => Number(this.db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes) > 0;

  // ---- Projects ----
  insertProject(p: ProjectRecord): void {
    this.insertObj('projects', {
      id: p.id, name: p.name, slug: p.slug, requirement: p.requirement,
      requested_profile_id: p.requestedProfileId, resolved_profile_id: p.resolvedProfileId,
      stack_preferences_json: p.stackPreferences ? JSON.stringify(p.stackPreferences) : null,
      workspace_path: p.workspacePath, runner_id: p.runnerId, sandbox_mode: p.sandboxMode,
      sandbox_image: p.sandboxImage, custom_commands_json: p.customCommands ? JSON.stringify(p.customCommands) : null,
      design_mode: p.designMode, design_creativity: Math.max(0, Math.min(100, Math.round(p.designCreativity ?? 50))),
      webhook_url: p.webhookUrl, repo_url: p.repoUrl,
      git_delivery_mode: p.gitDeliveryMode, canary_enabled: boolInt(p.canaryEnabled),
      freeze_windows: p.freezeWindows, mobile_test_target: p.mobileTestTarget,
      mobile_device_endpoint: p.mobileDeviceEndpoint, mobile_strict_real_device: boolInt(p.mobileStrictRealDevice),
      verification_policy_json: p.verificationPolicy ? JSON.stringify(p.verificationPolicy) : null,
      deploy_target: p.deployTarget, deploy_endpoint: p.deployEndpoint, app_start_command: p.appStartCommand,
      app_health_path: p.appHealthPath, production_url: p.productionUrl,
      auto_rollback_on_incident: boolInt(p.autoRollbackOnIncident), auto_hotfix_on_incident: boolInt(p.autoHotfixOnIncident),
      created_by: p.createdBy, max_repair_attempts: p.maxRepairAttempts, max_budget_usd: p.maxBudgetUsd,
      require_prd_gate: boolInt(p.requirePrdGate), require_gate_1: boolInt(p.requireGate1),
      require_test_gate: boolInt(p.requireTestGate), require_gate_2: boolInt(p.requireGate2),
      status: p.status, latest_run_id: p.latestRunId, created_at: p.createdAt, updated_at: p.updatedAt,
    });
  }

  listProjects = () => this.many('SELECT * FROM projects ORDER BY updated_at DESC', mapProjectRow);
  getProject = (id: string) => this.one('SELECT * FROM projects WHERE id = ?', mapProjectRow, id);
  deleteProject = (id: string) => Number(this.db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes) > 0;

  updateProject(id: string, patch: Partial<Pick<ProjectRecord, 'resolvedProfileId' | 'status' | 'latestRunId' | 'updatedAt'>>): void {
    const data: Record<string, SqlVal> = { updated_at: patch.updatedAt ?? new Date().toISOString() };
    if (patch.resolvedProfileId !== undefined) data.resolved_profile_id = patch.resolvedProfileId;
    if (patch.status !== undefined) data.status = patch.status;
    if (patch.latestRunId !== undefined) data.latest_run_id = patch.latestRunId;
    this.updateById('projects', id, data);
  }

  updateProjectSettings(
    id: string,
    patch: Partial<Omit<ProjectRecord, 'id' | 'slug' | 'requestedProfileId' | 'resolvedProfileId' | 'workspacePath' | 'createdBy' | 'status' | 'latestRunId' | 'createdAt' | 'updatedAt'>>
  ): ProjectRecord | null {
    if (!this.getProject(id)) return null;
    const map: [keyof typeof patch, string, ((v: unknown) => SqlVal)?][] = [
      ['name', 'name'], ['requirement', 'requirement'],
      ['stackPreferences', 'stack_preferences_json', (v) => (v ? JSON.stringify(normalizeStackPreferences(v as ProjectRecord['stackPreferences'])) : null)],
      ['runnerId', 'runner_id'], ['sandboxMode', 'sandbox_mode'], ['sandboxImage', 'sandbox_image'],
      ['customCommands', 'custom_commands_json', (v) => (v ? JSON.stringify(v) : null)],
      ['designMode', 'design_mode'],
      ['designCreativity', 'design_creativity', (v) => Math.max(0, Math.min(100, Math.round(Number(v ?? 50))))],
      ['webhookUrl', 'webhook_url'], ['repoUrl', 'repo_url'],
      ['gitDeliveryMode', 'git_delivery_mode'], ['canaryEnabled', 'canary_enabled', (v) => boolInt(Boolean(v))],
      ['freezeWindows', 'freeze_windows'], ['mobileTestTarget', 'mobile_test_target'],
      ['mobileDeviceEndpoint', 'mobile_device_endpoint'], ['mobileStrictRealDevice', 'mobile_strict_real_device', (v) => boolInt(Boolean(v))],
      ['verificationPolicy', 'verification_policy_json', (v) => (v ? JSON.stringify(normalizeVerificationPolicy(v as ProjectRecord['verificationPolicy'])) : null)],
      ['deployTarget', 'deploy_target'], ['deployEndpoint', 'deploy_endpoint'],
      ['appStartCommand', 'app_start_command'], ['appHealthPath', 'app_health_path'],
      ['productionUrl', 'production_url'], ['autoRollbackOnIncident', 'auto_rollback_on_incident', (v) => boolInt(Boolean(v))],
      ['autoHotfixOnIncident', 'auto_hotfix_on_incident', (v) => boolInt(Boolean(v))],
      ['maxRepairAttempts', 'max_repair_attempts'], ['maxBudgetUsd', 'max_budget_usd'],
      ['requirePrdGate', 'require_prd_gate', (v) => boolInt(Boolean(v))], ['requireGate1', 'require_gate_1', (v) => boolInt(Boolean(v))],
      ['requireTestGate', 'require_test_gate', (v) => boolInt(Boolean(v))], ['requireGate2', 'require_gate_2', (v) => boolInt(Boolean(v))],
    ];
    const data: Record<string, SqlVal> = { updated_at: new Date().toISOString() };
    for (const [k, col, transform] of map) {
      if (patch[k] !== undefined) data[col] = transform ? transform(patch[k]) : (patch[k] as SqlVal);
    }
    this.updateById('projects', id, data);
    return this.getProject(id);
  }

  // ---- Runs ----
  insertRun(r: RunRecord): void {
    this.insertObj('runs', {
      id: r.id, project_id: r.projectId, iteration_no: r.iterationNo, change_request: r.changeRequest,
      triggered_by: r.triggeredBy, status: r.status, current_stage: r.currentStage,
      max_repair_attempts: r.maxRepairAttempts, max_budget_usd: r.maxBudgetUsd,
      input_tokens: r.inputTokens, output_tokens: r.outputTokens, estimated_cost_usd: r.estimatedCostUsd,
      duration_ms: r.durationMs, release_tag: r.releaseTag, branch_name: r.branchName ?? null,
      pr_url: r.prUrl ?? null, error_message: r.errorMessage, started_at: r.startedAt, finished_at: r.finishedAt,
    });
  }

  getRun = (id: string) => this.one('SELECT * FROM runs WHERE id = ?', mapRunRow, id);
  listRunsForProject = (projectId: string, limit = 200) =>
    this.many('SELECT * FROM runs WHERE project_id = ? ORDER BY iteration_no DESC, started_at DESC LIMIT ?', mapRunRow, projectId, limit);
  listStaleRunningRuns = () => this.many("SELECT * FROM runs WHERE status IN ('running', 'queued')", mapRunRow);

  updateRun(id: string, patch: Partial<Pick<RunRecord, 'status' | 'currentStage' | 'errorMessage' | 'finishedAt' | 'inputTokens' | 'outputTokens' | 'estimatedCostUsd' | 'durationMs' | 'releaseTag' | 'branchName' | 'prUrl' | 'maxRepairAttempts' | 'maxBudgetUsd'>>): void {
    const map: Record<string, string> = {
      status: 'status', currentStage: 'current_stage', errorMessage: 'error_message', finishedAt: 'finished_at',
      inputTokens: 'input_tokens', outputTokens: 'output_tokens', estimatedCostUsd: 'estimated_cost_usd',
      durationMs: 'duration_ms', releaseTag: 'release_tag', branchName: 'branch_name', prUrl: 'pr_url',
      maxRepairAttempts: 'max_repair_attempts', maxBudgetUsd: 'max_budget_usd',
    };
    const data: Record<string, SqlVal> = {};
    for (const [k, col] of Object.entries(map)) {
      const val = (patch as Record<string, SqlVal | undefined>)[k];
      if (val !== undefined) data[col] = val ?? null;
    }
    this.updateById('runs', id, data);
  }

  addRunUsage(id: string, d: { inputTokens: number; outputTokens: number; estimatedCostUsd: number; durationMs: number }): RunRecord | null {
    const res = this.db.prepare(
      'UPDATE runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, estimated_cost_usd = ROUND(estimated_cost_usd + ?, 4), duration_ms = duration_ms + ? WHERE id = ?'
    ).run(d.inputTokens, d.outputTokens, d.estimatedCostUsd, d.durationMs, id);
    return Number(res.changes) === 0 ? null : this.getRun(id);
  }

  // ---- Stage Runs ----
  upsertStageRun(s: StageRunRecord): void {
    this.db.prepare(
      `INSERT INTO stage_runs (id, run_id, stage_id, status, summary, commit_sha, artifact_files_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, stage_id) DO UPDATE SET
         status = excluded.status, summary = excluded.summary, commit_sha = excluded.commit_sha,
         artifact_files_json = excluded.artifact_files_json,
         started_at = CASE WHEN excluded.status = 'running' AND excluded.started_at IS NOT NULL THEN excluded.started_at ELSE COALESCE(stage_runs.started_at, excluded.started_at) END,
         finished_at = excluded.finished_at`
    ).run(s.id, s.runId, s.stageId, s.status, s.summary, s.commitSha, JSON.stringify(s.artifactFiles), s.startedAt, s.finishedAt);
  }

  addStageRunUsage(runId: string, stageId: StageId, d: { inputTokens: number; outputTokens: number; estimatedCostUsd: number }): void {
    this.db.prepare(
      'UPDATE stage_runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, estimated_cost_usd = ROUND(estimated_cost_usd + ?, 5) WHERE run_id = ? AND stage_id = ?'
    ).run(d.inputTokens, d.outputTokens, d.estimatedCostUsd, runId, stageId);
  }

  listStageRuns = (runId: string) => this.many('SELECT * FROM stage_runs WHERE run_id = ?', mapStageRunRow, runId);

  // ---- Gates ----
  insertGate(g: GateRecord): void {
    this.insertObj('gates', {
      id: g.id, run_id: g.runId, stage_id: g.stageId, gate_key: g.gateKey, title: g.title,
      description: g.description, status: g.status, reviewer_note: g.reviewerNote,
      resolved_by: g.resolvedBy, created_at: g.createdAt, resolved_at: g.resolvedAt,
    });
  }

  getGate = (id: string) => this.one('SELECT * FROM gates WHERE id = ?', mapGateRow, id);
  listGates = (runId: string) => this.many('SELECT * FROM gates WHERE run_id = ? ORDER BY created_at ASC', mapGateRow, runId);
  resolveGate(id: string, status: GateStatus, reviewerNote: string | null, resolvedBy: string): GateRecord | null {
    this.updateById('gates', id, { status, reviewer_note: reviewerNote, resolved_by: resolvedBy, resolved_at: new Date().toISOString() });
    return this.getGate(id);
  }

  // ---- Repair Attempts & Audit Events ----
  insertRepairAttempt(a: RepairAttemptRecord): void {
    this.insertObj('repair_attempts', {
      id: a.id, run_id: a.runId, slice_id: a.sliceId, attempt_no: a.attemptNo, gate_layer: a.gateLayer,
      test_lock_valid: boolInt(a.testLockValid), error_fingerprint: a.errorFingerprint, loop_verdict: a.loopVerdict,
      error_summary: a.errorSummary, root_cause: a.rootCause, git_diff: a.gitDiff,
      passed: boolInt(a.passed), created_at: a.createdAt,
    });
  }

  listRepairAttempts = (runId: string) =>
    this.many('SELECT * FROM repair_attempts WHERE run_id = ? ORDER BY created_at ASC', mapRepairRow, runId);

  insertAuditEvent(e: AuditEventRecord): void {
    this.insertObj('audit_events', {
      id: e.id, run_id: e.runId, project_id: e.projectId, event_type: e.eventType, stage_id: e.stageId,
      actor: e.actor, message: e.message, payload_json: JSON.stringify(e.payload), created_at: e.createdAt,
    });
  }

  listAuditEvents = (runId: string, limit = 1000) =>
    this.many('SELECT * FROM audit_events WHERE run_id = ? ORDER BY created_at ASC LIMIT ?', mapAuditRow, runId, limit);

  // ---- Production Incidents ----
  insertIncident(i: IncidentRecord): void {
    this.insertObj('incidents', {
      id: i.id, project_id: i.projectId, release_tag: i.releaseTag, source: i.source, severity: i.severity,
      title: i.title, error_detail: i.errorDetail, status: i.status, rollback_tag: i.rollbackTag,
      hotfix_run_id: i.hotfixRunId, reported_by: i.reportedBy, created_at: i.createdAt, resolved_at: i.resolvedAt,
    });
  }

  getIncident = (id: string) => this.one('SELECT * FROM incidents WHERE id = ?', mapIncidentRow, id);
  listIncidentsForProject = (projectId: string, limit = 200) =>
    this.many('SELECT * FROM incidents WHERE project_id = ? ORDER BY created_at DESC LIMIT ?', mapIncidentRow, projectId, limit);
  findIncidentByHotfixRunId = (runId: string) =>
    this.one('SELECT * FROM incidents WHERE hotfix_run_id = ?', mapIncidentRow, runId);

  updateIncident(id: string, patch: Partial<Pick<IncidentRecord, 'status' | 'rollbackTag' | 'hotfixRunId' | 'resolvedAt'>>): IncidentRecord | null {
    const data: Record<string, SqlVal> = {};
    if (patch.status !== undefined) data.status = patch.status;
    if (patch.rollbackTag !== undefined) data.rollback_tag = patch.rollbackTag;
    if (patch.hotfixRunId !== undefined) data.hotfix_run_id = patch.hotfixRunId;
    if (patch.resolvedAt !== undefined) data.resolved_at = patch.resolvedAt;
    if (!this.updateById('incidents', id, data)) return null;
    return this.getIncident(id);
  }

  // ---- Runner Configs ----
  getRunnerConfig = (id: string) => this.one('SELECT * FROM runner_configs WHERE runner_id = ?', mapRunnerConfigRow, id);
  listRunnerConfigs = () => this.many('SELECT * FROM runner_configs ORDER BY runner_id ASC', mapRunnerConfigRow);
  deleteRunnerConfig = (id: string) => Number(this.db.prepare('DELETE FROM runner_configs WHERE runner_id = ?').run(id).changes) > 0;

  upsertRunnerConfig(input: {
    runnerId: string;
    apiKey?: string | null;
    clearApiKey?: boolean;
    baseUrl?: string | null;
    model?: string | null;
    enabled?: boolean;
  }): RunnerRuntimeConfig {
    const ex = this.db.prepare('SELECT api_key_enc, base_url, model, enabled FROM runner_configs WHERE runner_id = ?').get(input.runnerId) as
      | { api_key_enc?: string | null; base_url?: string | null; model?: string | null; enabled?: number }
      | undefined;
    const apiKeyEnc = input.clearApiKey
      ? null
      : typeof input.apiKey === 'string' && input.apiKey.trim()
        ? encryptSecretValue(input.apiKey.trim())
        : (ex?.api_key_enc ?? null);
    this.db.prepare(
      `INSERT INTO runner_configs (runner_id, api_key_enc, base_url, model, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(runner_id) DO UPDATE SET api_key_enc = excluded.api_key_enc, base_url = excluded.base_url,
         model = excluded.model, enabled = excluded.enabled, updated_at = excluded.updated_at`
    ).run(
      input.runnerId,
      apiKeyEnc,
      input.baseUrl !== undefined ? input.baseUrl?.trim() || null : (ex?.base_url ?? null),
      input.model !== undefined ? input.model?.trim() || null : (ex?.model ?? null),
      input.enabled !== undefined ? boolInt(input.enabled) : (ex?.enabled ?? 1),
      new Date().toISOString()
    );
    return this.getRunnerConfig(input.runnerId)!;
  }

  getAppSetting<T>(key: string): T | null {
    const r = this.db.prepare('SELECT value_json FROM app_kv_settings WHERE key = ?').get(key) as Row | undefined;
    return r?.value_json ? parseJson<T | null>(r.value_json, null) : null;
  }

  setAppSetting(key: string, value: unknown): void {
    this.db.prepare(
      `INSERT INTO app_kv_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(key, JSON.stringify(value), new Date().toISOString());
  }

  listDesignInspirations(): Array<{
    id: string; name: string; sourceUrl: string; category: string; tags: string[];
    dna: Record<string, unknown>; crossDomainNote: string; screenshotBase64: string | null; createdAt: string;
  }> {
    return (this.db.prepare('SELECT * FROM design_inspirations ORDER BY created_at DESC LIMIT 60').all() as Row[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      sourceUrl: String(r.source_url),
      category: String(r.category ?? 'general'),
      tags: parseJson<string[]>(r.tags_json, []),
      dna: parseJson<Record<string, unknown>>(r.dna_json, {}),
      crossDomainNote: String(r.cross_domain_note ?? ''),
      screenshotBase64: optStr(r.screenshot_base64),
      createdAt: String(r.created_at),
    }));
  }

  insertDesignInspiration(input: {
    id: string; name: string; sourceUrl: string; category?: string; tags?: string[];
    dna: Record<string, unknown>; crossDomainNote?: string; screenshotBase64?: string | null;
  }): void {
    this.db.prepare(
      `INSERT INTO design_inspirations (id, name, source_url, category, tags_json, dna_json, cross_domain_note, screenshot_base64, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.id,
      input.name.trim().slice(0, 100),
      input.sourceUrl.trim().slice(0, 500),
      (input.category ?? 'general').trim().slice(0, 40),
      JSON.stringify((input.tags ?? []).slice(0, 8)),
      JSON.stringify(input.dna ?? {}),
      (input.crossDomainNote ?? '').trim().slice(0, 300),
      input.screenshotBase64 ?? null,
      new Date().toISOString()
    );
  }

  deleteDesignInspiration(id: string): boolean {
    const info = this.db.prepare('DELETE FROM design_inspirations WHERE id = ?').run(id);
    return Number(info.changes ?? 0) > 0;
  }

  getDataDir(): string {
    return this.dbPath === ':memory:' ? '' : path.dirname(this.dbPath);
  }
}

function mapRunnerConfigRow(r: Row): RunnerRuntimeConfig {
  let apiKey: string | null = null;
  if (r.api_key_enc && String(r.api_key_enc).trim()) {
    try { apiKey = decryptSecretValue(String(r.api_key_enc)); } catch { apiKey = null; }
  }
  return {
    runnerId: String(r.runner_id), apiKey, baseUrl: optStr(r.base_url), model: optStr(r.model),
    enabled: r.enabled === undefined ? true : Number(r.enabled) === 1, updatedAt: String(r.updated_at),
  };
}

const mapUserRow = (r: Row): UserRecord => ({
  id: String(r.id), username: String(r.username), displayName: String(r.display_name),
  role: String(r.role) as UserRole, createdAt: String(r.created_at),
});

const mapProjectRow = (r: Row): ProjectRecord => ({
  id: String(r.id), name: String(r.name), slug: String(r.slug), requirement: String(r.requirement),
  requestedProfileId: String(r.requested_profile_id), resolvedProfileId: optStr(r.resolved_profile_id),
  stackPreferences: r.stack_preferences_json ? normalizeStackPreferences(parseJson(r.stack_preferences_json, null)) : null,
  workspacePath: String(r.workspace_path), runnerId: String(r.runner_id),
  sandboxMode: String(r.sandbox_mode || 'host') as SandboxMode, sandboxImage: optStr(r.sandbox_image),
  customCommands: parseJson<ProjectCustomCommands | null>(r.custom_commands_json, null),
  designMode: normalizeDesignMode(optStr(r.design_mode)),
  designCreativity: Number.isFinite(Number(r.design_creativity)) ? Math.max(0, Math.min(100, Math.round(Number(r.design_creativity)))) : 50,
  webhookUrl: optStr(r.webhook_url),
  repoUrl: optStr(r.repo_url), gitDeliveryMode: r.git_delivery_mode === 'pull-request' ? 'pull-request' : 'direct-push',
  canaryEnabled: Number(r.canary_enabled ?? 0) === 1, freezeWindows: optStr(r.freeze_windows),
  mobileTestTarget: String(r.mobile_test_target || 'auto') as MobileTestTarget,
  mobileDeviceEndpoint: optStr(r.mobile_device_endpoint), mobileStrictRealDevice: Number(r.mobile_strict_real_device ?? 0) === 1,
  verificationPolicy: r.verification_policy_json ? normalizeVerificationPolicy(parseJson(r.verification_policy_json, null)) : null,
  deployTarget: String(r.deploy_target || 'local-sandbox') as DeployTarget, deployEndpoint: optStr(r.deploy_endpoint),
  appStartCommand: optStr(r.app_start_command), appHealthPath: optStr(r.app_health_path), productionUrl: optStr(r.production_url),
  autoRollbackOnIncident: r.auto_rollback_on_incident === undefined ? true : Number(r.auto_rollback_on_incident) === 1,
  autoHotfixOnIncident: Number(r.auto_hotfix_on_incident ?? 0) === 1, createdBy: String(r.created_by ?? 'local'),
  maxRepairAttempts: Number(r.max_repair_attempts), maxBudgetUsd: Number(r.max_budget_usd ?? 5),
  requirePrdGate: Number(r.require_prd_gate ?? 0) === 1, requireGate1: Number(r.require_gate_1) === 1,
  requireTestGate: Number(r.require_test_gate ?? 0) === 1, requireGate2: Number(r.require_gate_2) === 1,
  status: String(r.status) as ProjectRecord['status'], latestRunId: optStr(r.latest_run_id),
  createdAt: String(r.created_at), updatedAt: String(r.updated_at),
});

const mapRunRow = (r: Row): RunRecord => ({
  id: String(r.id), projectId: String(r.project_id), iterationNo: Number(r.iteration_no ?? 1),
  changeRequest: optStr(r.change_request), triggeredBy: String(r.triggered_by ?? 'local'),
  status: String(r.status) as RunStatus, currentStage: String(r.current_stage) as StageId,
  maxRepairAttempts: Number(r.max_repair_attempts), maxBudgetUsd: Number(r.max_budget_usd ?? 5),
  inputTokens: Number(r.input_tokens ?? 0), outputTokens: Number(r.output_tokens ?? 0),
  estimatedCostUsd: Number(r.estimated_cost_usd ?? 0), durationMs: Number(r.duration_ms ?? 0),
  releaseTag: optStr(r.release_tag), branchName: optStr(r.branch_name), prUrl: optStr(r.pr_url),
  errorMessage: optStr(r.error_message), startedAt: String(r.started_at), finishedAt: optStr(r.finished_at),
});

const mapStageRunRow = (r: Row): StageRunRecord => ({
  id: String(r.id), runId: String(r.run_id), stageId: String(r.stage_id) as StageId,
  status: String(r.status) as StageStatus, summary: optStr(r.summary), commitSha: optStr(r.commit_sha),
  artifactFiles: parseJson<string[]>(r.artifact_files_json, []),
  inputTokens: Number(r.input_tokens ?? 0), outputTokens: Number(r.output_tokens ?? 0),
  estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
  startedAt: optStr(r.started_at), finishedAt: optStr(r.finished_at),
});

const mapGateRow = (r: Row): GateRecord => ({
  id: String(r.id), runId: String(r.run_id), stageId: String(r.stage_id) as StageId,
  gateKey: String(r.gate_key), title: String(r.title), description: String(r.description),
  status: String(r.status) as GateStatus, reviewerNote: optStr(r.reviewer_note),
  resolvedBy: optStr(r.resolved_by), createdAt: String(r.created_at), resolvedAt: optStr(r.resolved_at),
});

const mapRepairRow = (r: Row): RepairAttemptRecord => ({
  id: String(r.id), runId: String(r.run_id), sliceId: String(r.slice_id), attemptNo: Number(r.attempt_no),
  gateLayer: String(r.gate_layer) as GateLayer, testLockValid: Number(r.test_lock_valid) === 1,
  errorFingerprint: String(r.error_fingerprint ?? ''), loopVerdict: String(r.loop_verdict || 'continue') as LoopGuardVerdict,
  errorSummary: String(r.error_summary), rootCause: String(r.root_cause), gitDiff: String(r.git_diff),
  passed: Number(r.passed) === 1, createdAt: String(r.created_at),
});

const mapAuditRow = (r: Row): AuditEventRecord => ({
  id: String(r.id), runId: String(r.run_id), projectId: String(r.project_id),
  eventType: String(r.event_type), stageId: r.stage_id ? (String(r.stage_id) as StageId) : null,
  actor: String(r.actor), message: String(r.message),
  payload: parseJson<Record<string, unknown>>(r.payload_json, {}), createdAt: String(r.created_at),
});

const mapIncidentRow = (r: Row): IncidentRecord => ({
  id: String(r.id), projectId: String(r.project_id), releaseTag: optStr(r.release_tag),
  source: String(r.source) as IncidentSource, severity: String(r.severity) as IncidentSeverity,
  title: String(r.title), errorDetail: String(r.error_detail), status: String(r.status) as IncidentStatus,
  rollbackTag: optStr(r.rollback_tag), hotfixRunId: optStr(r.hotfix_run_id),
  reportedBy: String(r.reported_by), createdAt: String(r.created_at), resolvedAt: optStr(r.resolved_at),
});
