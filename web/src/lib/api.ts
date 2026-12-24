import type {
  CreateProjectInput, DeployTarget, FastAutoFixConfig, GateAction, GateRecord, IncidentRecord, IncidentSeverity,
  LiveLogEntry, MobileTestTarget, PipelineStreamEvent, ProjectRecord, RunDetail, RunRecord,
  StageId, UpdateProjectInput, WatchdogProjectStatus,
} from '../../../src/core/types.js';
import type { ApiTokenSummary, AuthenticatedActor, UserRecord, UserRole } from '../../../src/core/auth.js';
import type { IconAestheticEntry, InteractionDesignEntry, Motion3dLibraryEntry, WebglStagePresetSpec } from '../../../src/core/aesthetic-taxonomy.js';
import type { AestheticElement, DesignMode, DesignReferenceAsset, DesignSpec, DesignUploadInput, InteractionTopologyMeta, MotionProfile } from '../../../src/core/design-system.js';
import type { MobileToolchainStatus } from '../../../src/core/mobile-verifier.js';
import type { LessonCategory, LessonRecord } from '../../../src/core/lessons-memory.js';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { ProfileMeta } from '../../../src/core/profiles/types.js';
import type { QueueStatus } from '../../../src/core/queue.js';
import type {
  LocalRealDeviceSession,
  ReleaseActionResult,
  ReleaseCenterState,
  ReleaseConfigPatch,
  ReleasePreflightReport,
  ReleaseSecretPatch,
} from '../../../src/core/release-center.js';
import type { FeatureFlagRecord } from '../../../src/core/release-policy.js';
import type { RunnerConfigSummary, RunnerInfo } from '../../../src/core/runners/types.js';
import type { BrowserToolchainStatus } from '../../../src/core/web-browser-verifier.js';

import { t } from '../i18n/index.js';

export interface MobileTestTargetMeta { id: MobileTestTarget; label: string; description: string; needsEndpoint: boolean; endpointPlaceholder?: string; }
export interface DeployTargetMeta { id: DeployTarget; label: string; description: string; needsEndpoint: boolean; endpointPlaceholder?: string; }

export interface MetaPayload {
  stages: { id: StageId; order: number; label: string; description: string }[];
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
    frontend: { id: string; name: string; shortName: string; tagline: string; bestFor: string; moduleLayout: string; securityTier?: 'S' | 'A' | 'B'; performanceTier?: 'S' | 'A' | 'B'; caution?: string }[];
    backend: { id: string; name: string; shortName: string; tagline: string; bestFor: string; moduleLayout: string; securityTier?: 'S' | 'A' | 'B'; performanceTier?: 'S' | 'A' | 'B'; caution?: string }[];
    database: { id: string; name: string; shortName: string; tagline: string; securityTier?: 'S' | 'A' | 'B'; performanceTier?: 'S' | 'A' | 'B' }[];
    uiLibraries?: { id: string; name: string; shortName: string; tagline: string; bestFor: string; usesBuiltinUiKit: boolean; securityTier?: 'S' | 'A' | 'B'; performanceTier?: 'S' | 'A' | 'B' }[];
    cssLibraries?: { id: string; name: string; shortName: string; githubRepo: string; tagline: string; bestFor: string; requiresBuild: boolean; securityTier?: 'S' | 'A' | 'B'; performanceTier?: 'S' | 'A' | 'B' }[];
    architecturePatterns?: { id: string; name: string; shortName: string; tagline: string; securityTier: 'S' | 'A' | 'B'; performanceTier: 'S' | 'A' | 'B'; coreInvariants: string }[];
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

type RunnerSettingsResp = { configs: RunnerConfigSummary[]; runners: RunnerInfo[]; detectedOllamaModels: string[]; fastAutoFix?: FastAutoFixConfig };
type DesignKind = 'prototype' | 'figma-svg' | 'figma-tokens' | 'tokens-css' | 'design-md';
type ProjectDesignResp<S = DesignSpec | null> = {
  designMode: DesignMode; designSpec: S; hasDesignPrototype: boolean; hasFigmaSvg: boolean;
  hasFigmaTokens: boolean; hasDesignTokensCss: boolean; designRefs: DesignReferenceAsset[];
};

const enc = encodeURIComponent;
const withQs = (base: string, entries: Record<string, string | number | boolean | null | undefined>) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(entries)) {
    if (v === undefined || v === null || v === false || v === '') continue;
    qs.set(k, v === true ? '1' : String(v));
  }
  const s = qs.toString();
  return s ? `${base}?${s}` : base;
};

async function request<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(t('当前处于离线断网状态，请恢复网络连接后重试', 'You are offline. Reconnect and try again.'));
  const timeoutMs = init?.timeoutMs ?? 15_000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;

  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin', ...init, signal,
      headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1', ...(init?.headers ?? {}) },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') throw new Error(t(`网络请求超时（>${Math.round(timeoutMs / 1000)}s），弱网环境下请稍后重试`, `Request timed out (>${Math.round(timeoutMs / 1000)}s). Please retry.`), { cause: err });
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(t('网络连接已中断，请检查网络后重试', 'Network connection lost. Please check your connection and retry.'), { cause: err });
    throw new Error(err instanceof Error ? t(`网络异常：${err.message}`, `Network error: ${err.message}`) : t('网络请求失败，请检查服务连接', 'Network request failed. Please check server connectivity.'), { cause: err });
  }

  let data: (T & { error?: string }) | null = null;
  try { data = (await res.json()) as T & { error?: string }; }
  catch { if (!res.ok) throw new Error(t(`服务响应异常 (${res.status})`, `Unexpected server response (${res.status})`)); return {} as T; }
  if (!res.ok) throw new Error(data.error ?? t(`请求失败 (${res.status})`, `Request failed (${res.status})`));
  return data;
}

const post = <T>(p: string, body?: unknown, timeoutMs?: number) =>
  request<T>(p, { method: 'POST', ...(body !== undefined ? { body: JSON.stringify(body) } : {}), timeoutMs });
const put = <T>(p: string, body: unknown) => request<T>(p, { method: 'PUT', body: JSON.stringify(body) });
const patch = <T>(p: string, body: unknown) => request<T>(p, { method: 'PATCH', body: JSON.stringify(body) });
const del = <T>(p: string) => request<T>(p, { method: 'DELETE' });
async function fetchText(url: string, errPrefix: string): Promise<string> {
  const res = await fetch(url, { credentials: 'same-origin', headers: { 'x-forgeflow-request': '1' } });
  if (!res.ok) throw new Error(`${errPrefix} (${res.status})`);
  return res.text();
}

export const api = {
  getAuthMe: () => request<AuthStatePayload>('/api/auth/me'),
  bootstrapAdmin: (p: { username: string; displayName: string; password: string; bootstrapToken?: string }) => post<{ user: UserRecord; token: string }>('/api/auth/bootstrap', p),
  login: (username: string, password: string) => post<{ user: UserRecord; token: string }>('/api/auth/login', { username, password }),
  logout: () => post<{ ok: boolean }>('/api/auth/logout'),
  listUsers: () => request<{ users: UserRecord[] }>('/api/users'),
  createUser: (p: { username: string; displayName: string; password: string; role: UserRole }) => post<{ user: UserRecord }>('/api/users', p),
  updateUser: (id: string, p: { role?: UserRole; password?: string }) => patch<{ user: UserRecord }>(`/api/users/${enc(id)}`, p),
  deleteUser: (id: string) => del<{ deleted: boolean }>(`/api/users/${enc(id)}`),
  listApiTokens: () => request<{ tokens: ApiTokenSummary[] }>('/api/auth/tokens'),
  createApiToken: (name: string) => post<{ token: string; summary: ApiTokenSummary }>('/api/auth/tokens', { name }),
  revokeApiToken: (id: string) => del<{ revoked: boolean }>(`/api/auth/tokens/${enc(id)}`),

  getMeta: () => request<MetaPayload>('/api/meta'),
  getRunnerSettings: () => request<RunnerSettingsResp>('/api/settings/runners'),
  saveRunnerSetting: (p: { runnerId: string; apiKey?: string | null; clearApiKey?: boolean; baseUrl?: string | null; model?: string | null; enabled?: boolean }) => put<RunnerSettingsResp>('/api/settings/runners', p),
  saveFastAutoFix: (p: FastAutoFixConfig) => put<{ fastAutoFix: FastAutoFixConfig } & RunnerSettingsResp>('/api/settings/fast-autofix', p),
  resetRunnerSetting: (id: string) => del<RunnerSettingsResp>(`/api/settings/runners/${enc(id)}`),
  probeOllama: (baseUrl?: string | null) => post<{ probe: { reachable: boolean; baseUrl: string; models: string[]; error?: string } } & RunnerSettingsResp>('/api/settings/runners/ollama-probe', { baseUrl }),
  testRunnerConnection: (p: { runnerId: string; apiKey?: string | null; baseUrl?: string | null; model?: string | null }) =>
    post<{ result: { ok: boolean; runnerId: string; vendor: string; protocol: string; endpointUrl: string; model: string; latencyMs: number; replySnippet?: string; error?: string } }>('/api/settings/runners/test', p, 30_000),

  listProjects: () => request<{ projects: ProjectRecord[] }>('/api/projects'),
  createProject: (input: CreateProjectInput & { autoStart?: boolean }) => post<{ project: ProjectRecord; run: RunRecord | null }>('/api/projects', input, 30_000),
  updateProject: (id: string, p: UpdateProjectInput) => patch<{ project: ProjectRecord }>(`/api/projects/${enc(id)}`, p),
  deleteProject: (id: string) => del<{ deleted: boolean }>(`/api/projects/${enc(id)}`),

  startRun: (projectId: string, changeRequest?: string) => post<{ run: RunRecord }>(`/api/projects/${enc(projectId)}/runs`, { changeRequest }),
  resumeRun: (runId: string) => post<{ run: RunRecord }>(`/api/runs/${enc(runId)}/resume`),
  cancelRun: (runId: string, reason?: string) => post<{ run: RunRecord }>(`/api/runs/${enc(runId)}/cancel`, { reason }),
  getRunDetail: (runId: string) => request<RunDetail>(`/api/runs/${enc(runId)}`),
  getRunLogs: (runId: string) => request<{ logs: LiveLogEntry[] }>(`/api/runs/${enc(runId)}/logs`),
  getWorkspaceFile: (runId: string, relPath: string) => request<{ path: string; content: string }>(`/api/runs/${enc(runId)}/file?path=${enc(relPath)}`),
  getLogsDownloadUrl: (runId: string) => `/api/runs/${enc(runId)}/logs/download`,
  getExportUrl: (runId: string) => `/api/runs/${enc(runId)}/export`,
  getDownloadUrl: (runId: string) => `/api/runs/${enc(runId)}/download`,
  getTerminalExportUrl: (runId: string) => `/api/runs/${enc(runId)}/export-terminal`,
  getScreenshotUrl: (runId: string, filename: string) => `/api/runs/${enc(runId)}/screenshots/${enc(filename)}`,

  saveSecret: (projectId: string, key: string, value: string) => post<{ keys: string[] }>(`/api/projects/${enc(projectId)}/secrets`, { key, value }),
  deleteSecret: (projectId: string, key: string) => del<{ keys: string[] }>(`/api/projects/${enc(projectId)}/secrets/${enc(key)}`),
  resolveGate: (gateId: string, action: GateAction, note?: string) => post<{ gate: GateRecord }>(`/api/gates/${enc(gateId)}/resolve`, { action, note }),

  rollbackProject: (projectId: string, p: { targetTag?: string; reason?: string; incidentId?: string }) =>
    post<{ rolledBackTo: string; commitSha: string | null; pushed: boolean; redeployed: boolean; deployDetail: string }>(`/api/projects/${enc(projectId)}/rollback`, p),
  probeProduction: (projectId: string) => post<{ watchdogStatus: WatchdogProjectStatus }>(`/api/projects/${enc(projectId)}/probe`),
  reportIncident: (projectId: string, p: { title: string; errorDetail: string; severity: IncidentSeverity; autoRollback?: boolean; autoHotfix?: boolean }) =>
    post<{ incident: IncidentRecord; rollbackTag: string | null; hotfixRun: RunRecord | null }>(`/api/projects/${enc(projectId)}/incidents`, p),
  startHotfix: (incidentId: string) => post<{ incident: IncidentRecord; run: RunRecord }>(`/api/incidents/${enc(incidentId)}/hotfix`),
  resolveIncident: (incidentId: string, note?: string) => post<{ incident: IncidentRecord }>(`/api/incidents/${enc(incidentId)}/resolve`, { note }),

  startPreview: (runId: string) => post<{ preview: LivePreviewInfo }>(`/api/runs/${enc(runId)}/preview/start`),
  stopPreview: (runId: string) => post<{ stopped: boolean }>(`/api/runs/${enc(runId)}/preview/stop`),
  clearPreviewErrors: (runId: string) => post<{ cleared: boolean }>(`/api/runs/${enc(runId)}/preview/errors/clear`),

  addLesson: (projectId: string, p: { category?: LessonCategory; title: string; rule: string }) => post<{ lesson: LessonRecord; lessons: LessonRecord[] }>(`/api/projects/${enc(projectId)}/lessons`, p),
  deleteLesson: (projectId: string, lessonId: string) => del<{ deleted: boolean; lessons: LessonRecord[] }>(`/api/projects/${enc(projectId)}/lessons/${enc(lessonId)}`),
  upsertFlag: (projectId: string, p: { key: string; enabled: boolean; rolloutPercent?: number; description?: string }) => post<{ flags: FeatureFlagRecord[] }>(`/api/projects/${enc(projectId)}/flags`, p),
  deleteFlag: (projectId: string, key: string) => del<{ flags: FeatureFlagRecord[] }>(`/api/projects/${enc(projectId)}/flags/${enc(key)}`),

  getReleaseState: (projectId: string) => request<ReleaseCenterState>(`/api/projects/${enc(projectId)}/release/config`),
  saveReleaseConfig: (projectId: string, p: ReleaseConfigPatch & { secrets?: ReleaseSecretPatch }) => put<ReleaseCenterState>(`/api/projects/${enc(projectId)}/release/config`, p),
  uploadReleaseIcon: (projectId: string, dataUrl: string) => post<{ written: string[]; state: ReleaseCenterState }>(`/api/projects/${enc(projectId)}/release/icon`, { dataUrl }, 30_000),
  hydrateReleaseArtifacts: (projectId: string) => post<{ filesWritten: string[]; preflight: ReleasePreflightReport }>(`/api/projects/${enc(projectId)}/release/hydrate`, undefined, 30_000),
  runReleasePreflight: (projectId: string) => post<{ preflight: ReleasePreflightReport }>(`/api/projects/${enc(projectId)}/release/preflight`),
  prepareRealDeviceTest: (projectId: string, previewPort?: number) => post<{ session: LocalRealDeviceSession }>(`/api/projects/${enc(projectId)}/release/real-device`, previewPort ? { previewPort } : {}, 30_000),
  executeReleaseChannel: (projectId: string, p: { channel: 'cloud' | 'mobile-eas' | 'wechat-preview' | 'wechat-upload'; environment?: 'staging' | 'production'; version?: string; desc?: string }) =>
    post<{ result: ReleaseActionResult; state: ReleaseCenterState }>(`/api/projects/${enc(projectId)}/release/execute`, p, 125_000),

  getProjectDesign: (projectId: string) => request<ProjectDesignResp>(`/api/projects/${enc(projectId)}/design`),
  updateProjectDesign: (projectId: string, p: DesignUploadInput) => post<ProjectDesignResp<DesignSpec>>(`/api/projects/${enc(projectId)}/design`, p, 30_000),
  projectDesignArtifactUrl: (projectId: string, kind: DesignKind, opts?: { rev?: string | number | null; download?: boolean; raw?: boolean; capture?: boolean; mobile?: boolean }) =>
    withQs(`/api/projects/${enc(projectId)}/design/artifacts/${enc(kind)}`, { v: opts?.rev, download: opts?.download, raw: opts?.raw, capture: opts?.capture, mobile: opts?.mobile }),
  fetchProjectDesignArtifactText: (projectId: string, kind: DesignKind, opts?: { raw?: boolean; capture?: boolean }) =>
    fetchText(api.projectDesignArtifactUrl(projectId, kind, { raw: opts?.raw, capture: opts?.capture, rev: Date.now() }), t('读取设计稿产物失败', 'Failed to read design artifact')),
  projectFigmaSceneUrl: (projectId: string, opts?: { download?: boolean; mobile?: boolean; force?: boolean; rev?: string | number | null }) =>
    withQs(`/api/projects/${enc(projectId)}/design/figma-scene`, { download: opts?.download, mobile: opts?.mobile, force: opts?.force, v: opts?.rev }),
  fetchProjectFigmaSceneText: (projectId: string, opts?: { mobile?: boolean; force?: boolean }) =>
    fetchText(api.projectFigmaSceneUrl(projectId, { mobile: opts?.mobile, force: opts?.force, rev: Date.now() }), t('捕获 1:1 Figma 场景包失败', 'Failed to capture 1:1 Figma scene bundle')),
  importFigmaUrl: (projectId: string, p: { figmaUrl: string; accessToken: string }) =>
    post<ProjectDesignResp<DesignSpec>>(`/api/projects/${enc(projectId)}/design/figma-import-url`, p, 45_000),
  figmaPluginDownloadUrl: () => '/api/figma-plugin/download',
  projectDesignRefUrl: (projectId: string, filename: string) => `/api/projects/${enc(projectId)}/design-refs/${enc(filename)}`,

  designPrototypeUrl: (runId: string, directionId?: string | null, rev?: string | number | null, download?: boolean, deviceFrame?: boolean, opts?: { inspect?: boolean; variant?: string | null }) =>
    withQs(`/api/runs/${enc(runId)}/design-prototype`, { direction: directionId, v: rev, download, deviceFrame, inspect: opts?.inspect, variant: opts?.variant }),
  designVariantThumbUrl: (runId: string, variantId: string, rev?: string | number | null) =>
    withQs(`/api/runs/${enc(runId)}/design-variants/${enc(variantId)}/png`, { v: rev }),
  getTasteProfile: () => request<{ profile: { updatedAt: string; likes: Array<{ id: string; text: string; category: string; source: string; createdAt: string }>; dislikes: Array<{ id: string; text: string; category: string; source: string; createdAt: string }>; customMarkdown: string } }>('/api/design-studio/taste'),
  saveTasteProfile: (p: { likes?: Array<{ id: string; text: string; category: string; source: string; createdAt: string }>; dislikes?: Array<{ id: string; text: string; category: string; source: string; createdAt: string }>; customMarkdown?: string }) =>
    put<{ profile: { updatedAt: string; likes: Array<{ id: string; text: string; category: string; source: string; createdAt: string }>; dislikes: Array<{ id: string; text: string; category: string; source: string; createdAt: string }>; customMarkdown: string } }>('/api/design-studio/taste', p),
  listInspirations: () => request<{ inspirations: Array<{ id: string; name: string; sourceUrl: string; category: string; tags: string[]; dna: Record<string, unknown>; crossDomainNote: string; createdAt: string }> }>('/api/design-studio/inspirations'),
  extractInspiration: (p: { url: string; name?: string; category?: string; crossDomainNote?: string }) =>
    post<{ id: string; inspirations: Array<{ id: string; name: string; sourceUrl: string; category: string; tags: string[]; dna: Record<string, unknown>; crossDomainNote: string; createdAt: string }> }>('/api/design-studio/inspirations/extract', p, 30_000),
  deleteInspiration: (id: string) => del<{ deleted: boolean; inspirations: Array<{ id: string; name: string; sourceUrl: string; category: string; tags: string[]; dna: Record<string, unknown>; crossDomainNote: string; createdAt: string }> }>(`/api/design-studio/inspirations/${enc(id)}`),
  getImageGenSettings: () => request<{ settings: { enabled: boolean; provider: 'openai' | 'gemini' | 'openai-compatible'; baseUrl: string; model: string; hasApiKey: boolean; maskedKeyHint: string | null; updatedAt: string | null } }>('/api/design-studio/image-gen'),
  saveImageGenSettings: (p: { enabled?: boolean; provider?: 'openai' | 'gemini' | 'openai-compatible'; baseUrl?: string; model?: string; apiKey?: string | null; clearApiKey?: boolean }) =>
    put<{ settings: { enabled: boolean; provider: 'openai' | 'gemini' | 'openai-compatible'; baseUrl: string; model: string; hasApiKey: boolean; maskedKeyHint: string | null; updatedAt: string | null } }>('/api/design-studio/image-gen', p),
  designFigmaSvgUrl: (runId: string, opts?: { directionId?: string | null; rev?: string | number | null; download?: boolean }) =>
    withQs(`/api/runs/${enc(runId)}/design-figma.svg`, { direction: opts?.directionId, v: opts?.rev, download: opts?.download }),
  designFigmaTokensUrl: (runId: string, download = true) => withQs(`/api/runs/${enc(runId)}/design-tokens.figma.json`, { download }),
  fetchDesignFigmaSvgText: (runId: string, directionId?: string | null) =>
    fetchText(api.designFigmaSvgUrl(runId, { directionId, rev: Date.now() }), t('导出 Figma SVG 失败', 'Failed to export Figma SVG')),
  selectDesignDirection: (runId: string, p: { directionId?: string; topology?: string; aestheticElementIds?: string[]; motionPresetId?: string }) =>
    post<{ designSpec: DesignSpec }>(`/api/runs/${enc(runId)}/design-direction`, p),
  designRefUrl: (runId: string, filename: string) => `/api/runs/${enc(runId)}/design-refs/${enc(filename)}`,
  getVirtualDeviceTrace: (runId: string) =>
    request<{ generatedAt?: string; viewport?: { width: number; height: number }; steps: Array<{ stepIndex: number; flowFile: string; action: string; label: string; xRatio: number; yRatio: number; endXRatio?: number; endYRatio?: number; passed: boolean; durationMs: number }> }>(`/api/runs/${enc(runId)}/virtual-device/trace`),
  getAdbMirrorStatus: (runId: string) =>
    request<{ available: boolean; serial: string | null; model: string | null; width: number; height: number; summary: string }>(`/api/runs/${enc(runId)}/virtual-device/adb-status`),
  adbFrameUrl: (runId: string, ts: number) => withQs(`/api/runs/${enc(runId)}/virtual-device/adb-frame`, { ts }),
  sendAdbInput: (runId: string, p: { kind: 'tap' | 'swipe' | 'longPress' | 'back' | 'home'; xRatio?: number; yRatio?: number; endXRatio?: number; endYRatio?: number }) =>
    post<{ ok: boolean; detail: string }>(`/api/runs/${enc(runId)}/virtual-device/adb-input`, p),

  subscribeEvents(onEvent: (event: PipelineStreamEvent) => void, onConnectionChange?: (connected: boolean, reconnected: boolean) => void): () => void {
    let disposed = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let hadDisconnect = false;
    let attempt = 0;

    const clearTimers = () => {
      if (reconnectTimer !== null) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (stallTimer !== null) { clearTimeout(stallTimer); stallTimer = null; }
    };

    const onPipeline = (ev: MessageEvent) => { try { onEvent(JSON.parse(ev.data) as PipelineStreamEvent); } catch { /* ignore */ } };
    const onConnected = () => {
      if (stallTimer !== null) { clearTimeout(stallTimer); stallTimer = null; }
      attempt = 0;
      const reconnected = hadDisconnect;
      hadDisconnect = false;
      onConnectionChange?.(true, reconnected);
    };

    const detachEs = (target: EventSource | null) => {
      if (!target) return;
      target.removeEventListener('pipeline', onPipeline);
      target.removeEventListener('connected', onConnected);
      target.removeEventListener('error', onError);
      target.close();
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      const base = Math.min(10_000, 1000 * 2 ** Math.min(attempt, 4));
      const delay = Math.round(base * (0.85 + Math.random() * 0.3));
      attempt += 1;
      detachEs(es);
      es = null;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) connect();
      }, delay);
    };

    function onError() {
      if (disposed) return;
      hadDisconnect = true;
      onConnectionChange?.(false, false);
      const current = es;
      if (!current || current.readyState === EventSource.CLOSED) {
        scheduleReconnect();
        return;
      }
      if (stallTimer === null) {
        stallTimer = setTimeout(() => {
          stallTimer = null;
          if (!disposed && es === current && current.readyState !== EventSource.OPEN) {
            detachEs(current);
            es = null;
            scheduleReconnect();
          }
        }, 12_000);
      }
    }

    const connect = () => {
      if (disposed) return;
      if (stallTimer !== null) { clearTimeout(stallTimer); stallTimer = null; }
      detachEs(es);
      const current = new EventSource('/api/events', { withCredentials: true });
      es = current;
      current.addEventListener('pipeline', onPipeline);
      current.addEventListener('connected', onConnected);
      current.addEventListener('error', onError);
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !disposed && (!es || es.readyState === EventSource.CLOSED)) {
        if (reconnectTimer !== null) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        connect();
      }
    };

    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
    connect();

    return () => {
      disposed = true;
      clearTimers();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
      detachEs(es);
      es = null;
    };
  },
};
