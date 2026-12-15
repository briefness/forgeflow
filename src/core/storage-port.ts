/**
 * Control-Plane Pluggable Storage Port & PostgreSQL 16 Production Schema
 * (`src/core/storage-port.ts`).
 *
 * Allows seamless local zero-config SQLite WAL operation while providing a validated
 * PostgreSQL 16 control-plane DDL and connection resolver for multi-node cloud clusters.
 */

export type ControlPlaneStorageDriver = 'sqlite-wal' | 'postgresql';

export interface ControlPlaneStorageConfig {
  driver: ControlPlaneStorageDriver;
  redactedTarget: string;
  poolMax: number;
  sslEnabled: boolean;
}

export function resolveControlPlaneStorageConfig(
  env: NodeJS.ProcessEnv = process.env
): ControlPlaneStorageConfig {
  const pgUrl = env.FORGEFLOW_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (pgUrl && /^postgres(?:ql)?:\/\//i.test(pgUrl)) {
    let redactedTarget = 'postgresql://***';
    try {
      const parsed = new URL(pgUrl);
      redactedTarget = `postgresql://${parsed.hostname}:${parsed.port || '5432'}${parsed.pathname}`;
    } catch {
      redactedTarget = 'postgresql://[invalid-url]';
    }
    return {
      driver: 'postgresql',
      redactedTarget,
      poolMax: Math.max(2, Math.min(100, Number(env.FORGEFLOW_PG_POOL_MAX ?? 20) || 20)),
      sslEnabled: env.FORGEFLOW_PG_SSL !== 'false',
    };
  }
  return {
    driver: 'sqlite-wal',
    redactedTarget: env.FORGEFLOW_DB_PATH?.trim() || 'data/forgeflow.sqlite',
    poolMax: 1,
    sslEnabled: false,
  };
}

/**
 * Production-grade PostgreSQL 16 control-plane DDL mirroring ForgeFlow's SQLite schema
 * with TIMESTAMPTZ, JSONB, composite indexes for cursor/keyset queries, and strict foreign keys.
 */
export function buildControlPlanePostgresSchema(): string {
  return `-- ForgeFlow Cloud Control-Plane Schema (PostgreSQL 16+)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'developer', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  requirement TEXT NOT NULL,
  requested_profile_id TEXT NOT NULL DEFAULT 'auto',
  resolved_profile_id TEXT,
  stack_preferences JSONB,
  workspace_path TEXT NOT NULL,
  runner_id TEXT NOT NULL,
  sandbox_mode TEXT NOT NULL DEFAULT 'docker',
  max_repair_attempts INTEGER NOT NULL DEFAULT 5,
  max_budget_usd NUMERIC(10, 4) NOT NULL DEFAULT 5.0000,
  status TEXT NOT NULL DEFAULT 'idle',
  created_by TEXT NOT NULL DEFAULT 'local',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  iteration_no INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  current_stage TEXT,
  estimated_cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  max_budget_usd NUMERIC(10, 4) NOT NULL DEFAULT 5.0000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  stage_id TEXT,
  actor TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_projects_created_at_id ON projects (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_runs_project_created ON pipeline_runs (project_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_run_id ON audit_events (run_id, id DESC);
`;
}
