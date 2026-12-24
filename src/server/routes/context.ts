import type { HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AuthenticatedActor, TeamAuthService } from '../../core/auth.js';
import type { ForgeFlowDB } from '../../core/db.js';
import type { PipelineOrchestrator } from '../../core/orchestrator.js';
import type { PostgresControlPlaneAdapter } from '../../core/postgres-adapter.js';
import type { LivePreviewManager } from '../../core/preview-manager.js';
import type { RunnerRegistry } from '../../core/runners/registry.js';
import type { FastAutoFixConfig, ProjectRecord } from '../../core/types.js';
import type { ProductionWatchdog } from '../../core/watchdog.js';
import type { LoginRateLimiter } from '../http-helpers.js';

export type AppEnv = {
  Bindings: HttpBindings;
  Variables: { actor: AuthenticatedActor; actorTag: string };
};

export interface ServerRouteDeps {
  db: ForgeFlowDB;
  auth: TeamAuthService;
  runners: RunnerRegistry;
  orchestrator: PipelineOrchestrator;
  watchdog: ProductionWatchdog;
  previewManager: LivePreviewManager;
  loginLimiter: LoginRateLimiter;
  maxBodyBytes: number;
  getPgAdapter: () => PostgresControlPlaneAdapter | null;
  json: (c: Context<AppEnv>, body: unknown, status?: ContentfulStatusCode, extra?: Record<string, string>) => Response;
  needWrite: (c: Context<AppEnv>, msg: string) => void;
  needAdmin: (c: Context<AppEnv>, msg: string) => void;
  needProject: (id: string) => ProjectRecord;
  slugForRun: (runId: string) => string;
  runnersPayload: () => {
    configs: ReturnType<RunnerRegistry['listConfigurableSummaries']>;
    runners: ReturnType<RunnerRegistry['listInfo']>;
    detectedOllamaModels: string[];
    fastAutoFix: FastAutoFixConfig;
  };
}
