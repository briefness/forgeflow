import type {
  CreateProjectInput,
  DeployTarget,
  GateAction,
  GateRecord,
  IncidentRecord,
  IncidentSeverity,
  LiveLogEntry,
  MobileTestTarget,
  PipelineStreamEvent,
  ProjectRecord,
  RunDetail,
  RunRecord,
  StageId,
  UpdateProjectInput,
  WatchdogProjectStatus,
} from '../../../src/core/types.js';
import type {
  ApiTokenSummary,
  AuthenticatedActor,
  UserRecord,
  UserRole,
} from '../../../src/core/auth.js';
import type {
  IconAestheticEntry,
  InteractionDesignEntry,
  Motion3dLibraryEntry,
  WebglStagePresetSpec,
} from '../../../src/core/aesthetic-taxonomy.js';
import type {
  AestheticElement,
  DesignMode,
  DesignReferenceAsset,
  DesignSpec,
  DesignUploadInput,
  InteractionTopologyMeta,
  MotionProfile,
} from '../../../src/core/design-system.js';
import type { MobileToolchainStatus } from '../../../src/core/mobile-verifier.js';
import type { LessonCategory, LessonRecord } from '../../../src/core/lessons-memory.js';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { ProfileMeta } from '../../../src/core/profiles/types.js';
import type { QueueStatus } from '../../../src/core/queue.js';
import type { FeatureFlagRecord } from '../../../src/core/release-policy.js';
import type { RunnerConfigSummary, RunnerInfo } from '../../../src/core/runners/types.js';
import type { BrowserToolchainStatus } from '../../../src/core/web-browser-verifier.js';

export interface MobileTestTargetMeta {
  id: MobileTestTarget;
  label: string;
  description: string;
  needsEndpoint: boolean;
  endpointPlaceholder?: string;
}

export interface DeployTargetMeta {
  id: DeployTarget;
  label: string;
  description: string;
  needsEndpoint: boolean;
  endpointPlaceholder?: string;
}

export interface MetaPayload {
  stages: {
    id: StageId;
    order: number;
    label: string;
    description: string;
  }[];
  profiles: ProfileMeta[];
  runners: RunnerInfo[];
  dockerAvailable: boolean;
  browserToolchain: BrowserToolchainStatus;
  mobileToolchain: MobileToolchainStatus;
  mobileTestTargets: MobileTestTargetMeta[];
  deployTargets: DeployTargetMeta[];
  designCatalog?: {
    aestheticElements: AestheticElement[];
    motionPresets: MotionProfile[];
    topologies?: InteractionTopologyMeta[];
    motion3dLibrary?: readonly Motion3dLibraryEntry[];
    webglPresets?: readonly WebglStagePresetSpec[];
    iconLibraries?: readonly IconAestheticEntry[];
    interactionPatterns?: readonly InteractionDesignEntry[];
  };
  frameworkCatalog?: {
    frontend: {
      id: string;
      name: string;
      shortName: string;
      tagline: string;
      bestFor: string;
      moduleLayout: string;
    }[];
    backend: {
      id: string;
      name: string;
      shortName: string;
      tagline: string;
      bestFor: string;
      moduleLayout: string;
    }[];
    database: {
      id: string;
      name: string;
      shortName: string;
      tagline: string;
    }[];
    uiLibraries?: {
      id: string;
      name: string;
      shortName: string;
      tagline: string;
      bestFor: string;
      usesBuiltinUiKit: boolean;
    }[];
    cssLibraries?: {
      id: string;
      name: string;
      shortName: string;
      githubRepo: string;
      tagline: string;
      bestFor: string;
      requiresBuild: boolean;
    }[];
  };
  queue: QueueStatus;
  teamAuthActive: boolean;
  currentUser: AuthenticatedActor;
}

export interface AuthStatePayload {
  teamAuthActive: boolean;
  hasUsers: boolean;
  requiresBootstrapToken?: boolean;
  user: AuthenticatedActor | null;
}

const DEFAULT_TIMEOUT_MS = 15_000;

async function request<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('当前处于离线断网状态，请恢复网络连接后重试');
  }

  const timeoutMs = init?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;

  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-forgeflow-request': '1',
        ...(init?.headers ?? {}),
      },
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new Error(`网络请求超时（>${Math.round(timeoutMs / 1000)}s），弱网环境下请稍后重试`, {
        cause: err,
      });
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('网络连接已中断，请检查网络后重试', { cause: err });
    }
    throw new Error(
      err instanceof Error ? `网络异常：${err.message}` : '网络请求失败，请检查服务连接',
      { cause: err }
    );
  }

  let data: (T & { error?: string }) | null = null;
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    if (!res.ok) {
      throw new Error(`服务响应异常 (${res.status})`);
    }
    return {} as T;
  }

  if (!res.ok) {
    throw new Error(data.error ?? `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  getAuthMe(): Promise<AuthStatePayload> {
    return request<AuthStatePayload>('/api/auth/me');
  },

  bootstrapAdmin(payload: {
    username: string;
    displayName: string;
    password: string;
    bootstrapToken?: string;
  }): Promise<{ user: UserRecord; token: string }> {
    return request('/api/auth/bootstrap', { method: 'POST', body: JSON.stringify(payload) });
  },

  login(username: string, password: string): Promise<{ user: UserRecord; token: string }> {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return request('/api/auth/logout', { method: 'POST' });
  },

  listUsers(): Promise<{ users: UserRecord[] }> {
    return request('/api/users');
  },

  createUser(payload: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): Promise<{ user: UserRecord }> {
    return request('/api/users', { method: 'POST', body: JSON.stringify(payload) });
  },

  updateUser(
    userId: string,
    payload: { role?: UserRole; password?: string }
  ): Promise<{ user: UserRecord }> {
    return request(`/api/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteUser(userId: string): Promise<{ deleted: boolean }> {
    return request(`/api/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  },

  listApiTokens(): Promise<{ tokens: ApiTokenSummary[] }> {
    return request('/api/auth/tokens');
  },

  createApiToken(name: string): Promise<{ token: string; summary: ApiTokenSummary }> {
    return request('/api/auth/tokens', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },

  revokeApiToken(tokenId: string): Promise<{ revoked: boolean }> {
    return request(`/api/auth/tokens/${encodeURIComponent(tokenId)}`, {
      method: 'DELETE',
    });
  },

  getMeta(): Promise<MetaPayload> {
    return request<MetaPayload>('/api/meta');
  },

  getRunnerSettings(): Promise<{
    configs: RunnerConfigSummary[];
    runners: RunnerInfo[];
    detectedOllamaModels: string[];
  }> {
    return request('/api/settings/runners');
  },

  saveRunnerSetting(payload: {
    runnerId: string;
    apiKey?: string | null;
    clearApiKey?: boolean;
    baseUrl?: string | null;
    model?: string | null;
    enabled?: boolean;
  }): Promise<{
    configs: RunnerConfigSummary[];
    runners: RunnerInfo[];
    detectedOllamaModels: string[];
  }> {
    return request('/api/settings/runners', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  resetRunnerSetting(runnerId: string): Promise<{
    configs: RunnerConfigSummary[];
    runners: RunnerInfo[];
    detectedOllamaModels: string[];
  }> {
    return request(`/api/settings/runners/${encodeURIComponent(runnerId)}`, {
      method: 'DELETE',
    });
  },

  probeOllama(baseUrl?: string | null): Promise<{
    probe: { reachable: boolean; baseUrl: string; models: string[]; error?: string };
    configs: RunnerConfigSummary[];
    runners: RunnerInfo[];
    detectedOllamaModels: string[];
  }> {
    return request('/api/settings/runners/ollama-probe', {
      method: 'POST',
      body: JSON.stringify({ baseUrl }),
    });
  },

  testRunnerConnection(payload: {
    runnerId: string;
    apiKey?: string | null;
    baseUrl?: string | null;
    model?: string | null;
  }): Promise<{
    result: {
      ok: boolean;
      runnerId: string;
      vendor: string;
      protocol: string;
      endpointUrl: string;
      model: string;
      latencyMs: number;
      replySnippet?: string;
      error?: string;
    };
  }> {
    return request('/api/settings/runners/test', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
    });
  },

  listProjects(): Promise<{ projects: ProjectRecord[] }> {
    return request<{ projects: ProjectRecord[] }>('/api/projects');
  },

  createProject(
    input: CreateProjectInput & { autoStart?: boolean }
  ): Promise<{ project: ProjectRecord; run: RunRecord | null }> {
    return request('/api/projects', {
      method: 'POST',
      body: JSON.stringify(input),
      timeoutMs: 30_000,
    });
  },

  updateProject(
    projectId: string,
    patch: UpdateProjectInput
  ): Promise<{ project: ProjectRecord }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteProject(projectId: string): Promise<{ deleted: boolean }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
  },

  startRun(projectId: string, changeRequest?: string): Promise<{ run: RunRecord }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/runs`, {
      method: 'POST',
      body: JSON.stringify({ changeRequest }),
    });
  },

  resumeRun(runId: string): Promise<{ run: RunRecord }> {
    return request(`/api/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
    });
  },

  cancelRun(runId: string, reason?: string): Promise<{ run: RunRecord }> {
    return request(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  getRunDetail(runId: string): Promise<RunDetail> {
    return request<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`);
  },

  getRunLogs(runId: string): Promise<{ logs: LiveLogEntry[] }> {
    return request(`/api/runs/${encodeURIComponent(runId)}/logs`);
  },

  getLogsDownloadUrl(runId: string): string {
    return `/api/runs/${encodeURIComponent(runId)}/logs/download`;
  },

  getWorkspaceFile(runId: string, relPath: string): Promise<{ path: string; content: string }> {
    return request(
      `/api/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(relPath)}`
    );
  },

  getExportUrl(runId: string): string {
    return `/api/runs/${encodeURIComponent(runId)}/export`;
  },

  getDownloadUrl(runId: string): string {
    return `/api/runs/${encodeURIComponent(runId)}/download`;
  },

  getTerminalExportUrl(runId: string): string {
    return `/api/runs/${encodeURIComponent(runId)}/export-terminal`;
  },

  getScreenshotUrl(runId: string, filename: string): string {
    return `/api/runs/${encodeURIComponent(runId)}/screenshots/${encodeURIComponent(filename)}`;
  },

  saveSecret(projectId: string, key: string, value: string): Promise<{ keys: string[] }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/secrets`, {
      method: 'POST',
      body: JSON.stringify({ key, value }),
    });
  },

  deleteSecret(projectId: string, key: string): Promise<{ keys: string[] }> {
    return request(
      `/api/projects/${encodeURIComponent(projectId)}/secrets/${encodeURIComponent(key)}`,
      { method: 'DELETE' }
    );
  },

  resolveGate(
    gateId: string,
    action: GateAction,
    note?: string
  ): Promise<{ gate: GateRecord }> {
    return request(`/api/gates/${encodeURIComponent(gateId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action, note }),
    });
  },

  rollbackProject(
    projectId: string,
    payload: { targetTag?: string; reason?: string; incidentId?: string }
  ): Promise<{
    rolledBackTo: string;
    commitSha: string | null;
    pushed: boolean;
    redeployed: boolean;
    deployDetail: string;
  }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/rollback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  probeProduction(projectId: string): Promise<{ watchdogStatus: WatchdogProjectStatus }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/probe`, {
      method: 'POST',
    });
  },

  reportIncident(
    projectId: string,
    payload: {
      title: string;
      errorDetail: string;
      severity: IncidentSeverity;
      autoRollback?: boolean;
      autoHotfix?: boolean;
    }
  ): Promise<{ incident: IncidentRecord; rollbackTag: string | null; hotfixRun: RunRecord | null }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/incidents`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  startHotfix(incidentId: string): Promise<{ incident: IncidentRecord; run: RunRecord }> {
    return request(`/api/incidents/${encodeURIComponent(incidentId)}/hotfix`, {
      method: 'POST',
    });
  },

  resolveIncident(incidentId: string, note?: string): Promise<{ incident: IncidentRecord }> {
    return request(`/api/incidents/${encodeURIComponent(incidentId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
  },

  startPreview(runId: string): Promise<{ preview: LivePreviewInfo }> {
    return request(`/api/runs/${encodeURIComponent(runId)}/preview/start`, {
      method: 'POST',
    });
  },

  stopPreview(runId: string): Promise<{ stopped: boolean }> {
    return request(`/api/runs/${encodeURIComponent(runId)}/preview/stop`, {
      method: 'POST',
    });
  },

  addLesson(
    projectId: string,
    payload: { category?: LessonCategory; title: string; rule: string }
  ): Promise<{ lesson: LessonRecord; lessons: LessonRecord[] }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/lessons`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteLesson(
    projectId: string,
    lessonId: string
  ): Promise<{ deleted: boolean; lessons: LessonRecord[] }> {
    return request(
      `/api/projects/${encodeURIComponent(projectId)}/lessons/${encodeURIComponent(lessonId)}`,
      { method: 'DELETE' }
    );
  },

  upsertFlag(
    projectId: string,
    payload: { key: string; enabled: boolean; rolloutPercent?: number; description?: string }
  ): Promise<{ flags: FeatureFlagRecord[] }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/flags`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteFlag(projectId: string, key: string): Promise<{ flags: FeatureFlagRecord[] }> {
    return request(
      `/api/projects/${encodeURIComponent(projectId)}/flags/${encodeURIComponent(key)}`,
      { method: 'DELETE' }
    );
  },

  getProjectDesign(projectId: string): Promise<{
    designMode: DesignMode;
    designSpec: DesignSpec | null;
    hasDesignPrototype: boolean;
    hasFigmaSvg: boolean;
    hasFigmaTokens: boolean;
    hasDesignTokensCss: boolean;
    designRefs: DesignReferenceAsset[];
  }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/design`);
  },

  updateProjectDesign(
    projectId: string,
    payload: DesignUploadInput
  ): Promise<{
    designMode: DesignMode;
    designSpec: DesignSpec;
    hasDesignPrototype: boolean;
    hasFigmaSvg: boolean;
    hasFigmaTokens: boolean;
    hasDesignTokensCss: boolean;
    designRefs: DesignReferenceAsset[];
  }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/design`, {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
    });
  },

  projectDesignArtifactUrl(
    projectId: string,
    kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md',
    options?: { rev?: string | number | null; download?: boolean; raw?: boolean }
  ): string {
    const base = `/api/projects/${encodeURIComponent(projectId)}/design/artifacts/${encodeURIComponent(kind)}`;
    const params = new URLSearchParams();
    if (options?.rev !== undefined && options?.rev !== null && options?.rev !== '') {
      params.set('v', String(options.rev));
    }
    if (options?.download) params.set('download', '1');
    if (options?.raw) params.set('raw', '1');
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  },

  async fetchProjectDesignArtifactText(
    projectId: string,
    kind: 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md',
    options?: { raw?: boolean }
  ): Promise<string> {
    const url = api.projectDesignArtifactUrl(projectId, kind, {
      raw: options?.raw,
      rev: Date.now(),
    });
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'x-forgeflow-request': '1' },
    });
    if (!res.ok) {
      throw new Error(`读取设计稿产物失败 (${res.status})`);
    }
    return res.text();
  },

  projectDesignRefUrl(projectId: string, filename: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/design-refs/${encodeURIComponent(filename)}`;
  },

  designPrototypeUrl(
    runId: string,
    directionId?: string | null,
    rev?: string | number | null,
    download?: boolean
  ): string {
    const base = `/api/runs/${encodeURIComponent(runId)}/design-prototype`;
    const params = new URLSearchParams();
    if (directionId) params.set('direction', directionId);
    if (rev !== undefined && rev !== null && rev !== '') params.set('v', String(rev));
    if (download) params.set('download', '1');
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  },

  designFigmaSvgUrl(
    runId: string,
    options?: { directionId?: string | null; rev?: string | number | null; download?: boolean }
  ): string {
    const base = `/api/runs/${encodeURIComponent(runId)}/design-figma.svg`;
    const params = new URLSearchParams();
    if (options?.directionId) params.set('direction', options.directionId);
    if (options?.rev !== undefined && options?.rev !== null && options?.rev !== '') {
      params.set('v', String(options.rev));
    }
    if (options?.download) params.set('download', '1');
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  },

  designFigmaTokensUrl(runId: string, download = true): string {
    const base = `/api/runs/${encodeURIComponent(runId)}/design-tokens.figma.json`;
    return download ? `${base}?download=1` : base;
  },

  async fetchDesignFigmaSvgText(runId: string, directionId?: string | null): Promise<string> {
    const url = api.designFigmaSvgUrl(runId, { directionId, rev: Date.now() });
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'x-forgeflow-request': '1' },
    });
    if (!res.ok) {
      throw new Error(`导出 Figma SVG 失败 (${res.status})`);
    }
    return res.text();
  },

  selectDesignDirection(
    runId: string,
    payload: {
      directionId?: string;
      topology?: string;
      aestheticElementIds?: string[];
      motionPresetId?: string;
    }
  ): Promise<{ designSpec: DesignSpec }> {
    return request(`/api/runs/${encodeURIComponent(runId)}/design-direction`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  designRefUrl(runId: string, filename: string): string {
    return `/api/runs/${encodeURIComponent(runId)}/design-refs/${encodeURIComponent(filename)}`;
  },

  subscribeEvents(
    onEvent: (event: PipelineStreamEvent) => void,
    onConnectionChange?: (connected: boolean, reconnected: boolean) => void
  ): () => void {
    const es = new EventSource('/api/events', { withCredentials: true });
    let hadDisconnect = false;

    const pipelineListener = (ev: MessageEvent) => {
      try {
        onEvent(JSON.parse(ev.data) as PipelineStreamEvent);
      } catch {
        // Ignore malformed frame
      }
    };

    const connectedListener = () => {
      onConnectionChange?.(true, hadDisconnect);
      hadDisconnect = false;
    };

    const errorListener = () => {
      hadDisconnect = true;
      onConnectionChange?.(false, false);
    };

    es.addEventListener('pipeline', pipelineListener);
    es.addEventListener('connected', connectedListener);
    es.addEventListener('error', errorListener);

    return () => {
      es.removeEventListener('pipeline', pipelineListener);
      es.removeEventListener('connected', connectedListener);
      es.removeEventListener('error', errorListener);
      es.close();
    };
  },
};
