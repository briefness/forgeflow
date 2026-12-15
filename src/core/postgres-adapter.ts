/**
 * Async PostgreSQL 16 Control-Plane Pool & Cursor-Paginated Repository Adapter
 * (`src/core/postgres-adapter.ts`).
 *
 * - Zero forced dependency for local SQLite users: dynamically imports `pg` ONLY when
 *   `FORGEFLOW_DATABASE_URL` / `DATABASE_URL` starts with `postgres://` or `postgresql://`.
 * - Enforces 100% parameterized `$1..$N` queries, keyset/cursor pagination, bounded pool,
 *   TLS by default, schema auto-bootstrap, `/api/health` readiness probe, and graceful drain.
 */
import {
  buildControlPlanePostgresSchema,
  resolveControlPlaneStorageConfig,
  type ControlPlaneStorageConfig,
} from './storage-port.js';

export interface PgQueryResult<TRow = Record<string, unknown>> {
  rows: TRow[];
  rowCount?: number | null;
}

export interface PgPoolLike {
  query: <TRow = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ) => Promise<PgQueryResult<TRow>>;
  end: () => Promise<void>;
}

export interface PostgresReadinessStatus {
  enabled: boolean;
  connected: boolean;
  driver: 'sqlite-wal' | 'postgresql';
  target: string;
  latencyMs: number | null;
  error?: string;
}

export interface PostgresControlPlaneAdapter {
  readonly config: ControlPlaneStorageConfig;
  readonly pool: PgPoolLike | null;
  bootstrapSchema: () => Promise<void>;
  checkReadiness: () => Promise<PostgresReadinessStatus>;
  listProjectsCursor: (params?: {
    limit?: number;
    cursorCreatedAt?: string;
    cursorId?: string;
  }) => Promise<Record<string, unknown>[]>;
  appendAuditEvent: (params: {
    runId: string;
    eventType: string;
    stageId?: string | null;
    actor: string;
    message: string;
    metadata?: Record<string, unknown> | null;
  }) => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Creates a clean async PostgreSQL control-plane adapter (or a lightweight disabled adapter
 * when running in local SQLite WAL mode). Also accepts an injected `PgPoolLike` for unit tests.
 */
export async function createPostgresControlPlaneAdapter(options?: {
  env?: NodeJS.ProcessEnv;
  injectedPool?: PgPoolLike;
}): Promise<PostgresControlPlaneAdapter> {
  const env = options?.env ?? process.env;
  const config = resolveControlPlaneStorageConfig(env);
  let pool: PgPoolLike | null = options?.injectedPool ?? null;
  let initError: string | undefined;

  if (!pool && config.driver === 'postgresql') {
    const pgUrl = env.FORGEFLOW_DATABASE_URL?.trim() || env.DATABASE_URL?.trim() || '';
    try {
      const modName = 'pg';
      const pgMod = (await import(modName)) as {
        Pool?: new (cfg: Record<string, unknown>) => PgPoolLike;
        default?: { Pool?: new (cfg: Record<string, unknown>) => PgPoolLike };
      };
      const PoolCtor = pgMod.Pool ?? pgMod.default?.Pool;
      if (!PoolCtor) {
        throw new Error('pg module loaded without Pool constructor');
      }
      pool = new PoolCtor({
        connectionString: pgUrl,
        max: config.poolMax,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        ...(config.sslEnabled ? { ssl: { rejectUnauthorized: env.FORGEFLOW_PG_SSL_REJECT_UNAUTHORIZED !== 'false' } } : {}),
      });
    } catch (err) {
      initError =
        err instanceof Error
          ? `PostgreSQL 驱动未安装或初始化失败（如需启用请安装 pg 依赖）：${err.message}`
          : String(err);
    }
  }

  return {
    config,
    pool,
    async bootstrapSchema(): Promise<void> {
      if (!pool) return;
      const ddl = buildControlPlanePostgresSchema();
      const statements = ddl
        .split(/;\s*\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !s.startsWith('--'));
      for (const stmt of statements) {
        await pool.query(stmt);
      }
    },
    async checkReadiness(): Promise<PostgresReadinessStatus> {
      if (config.driver !== 'postgresql') {
        return {
          enabled: false,
          connected: true,
          driver: 'sqlite-wal',
          target: config.redactedTarget,
          latencyMs: 0,
        };
      }
      if (!pool) {
        return {
          enabled: true,
          connected: false,
          driver: 'postgresql',
          target: config.redactedTarget,
          latencyMs: null,
          error: initError ?? 'Pool not initialized',
        };
      }
      const t0 = performance.now();
      try {
        await pool.query('SELECT 1 AS ok');
        return {
          enabled: true,
          connected: true,
          driver: 'postgresql',
          target: config.redactedTarget,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
        };
      } catch (err) {
        return {
          enabled: true,
          connected: false,
          driver: 'postgresql',
          target: config.redactedTarget,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    async listProjectsCursor(params = {}): Promise<Record<string, unknown>[]> {
      if (!pool) return [];
      const limit = Math.max(1, Math.min(100, Number(params.limit ?? 30) || 30));
      if (params.cursorCreatedAt && params.cursorId) {
        const res = await pool.query(
          `SELECT id, name, slug, requested_profile_id, resolved_profile_id, runner_id, sandbox_mode, status, created_at, updated_at
           FROM projects
           WHERE (created_at, id) < ($1::timestamptz, $2)
           ORDER BY created_at DESC, id DESC
           LIMIT $3`,
          [params.cursorCreatedAt, params.cursorId, limit]
        );
        return res.rows;
      }
      const res = await pool.query(
        `SELECT id, name, slug, requested_profile_id, resolved_profile_id, runner_id, sandbox_mode, status, created_at, updated_at
         FROM projects
         ORDER BY created_at DESC, id DESC
         LIMIT $1`,
        [limit]
      );
      return res.rows;
    },
    async appendAuditEvent(params): Promise<void> {
      if (!pool) return;
      await pool.query(
        `INSERT INTO audit_events (run_id, event_type, stage_id, actor, message, metadata)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [
          params.runId,
          params.eventType,
          params.stageId ?? null,
          params.actor,
          params.message,
          params.metadata ? JSON.stringify(params.metadata) : null,
        ]
      );
    },
    async close(): Promise<void> {
      if (pool) {
        await pool.end().catch(() => {});
      }
    },
  };
}
