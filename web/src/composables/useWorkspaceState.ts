import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import type {
  AuditEventRecord, CreateProjectInput, GateAction, IncidentSeverity, LiveLogEntry,
  ProjectRecord, RepairAttemptRecord, RunDetail, StageId, StageRunRecord, TargetType, UpdateProjectInput,
} from '../../../src/core/types.js';
import { resolveFrameworkPlan } from '../../../src/core/profiles/framework-catalog.js';
import { getTerminalProfileSpec, isMobileLikeTerminal, type TerminalFormFactor } from '../../../src/core/profiles/terminal-standards.js';
import { api, type AuthStatePayload, type MetaPayload } from '../lib/api.js';
import { locale, t, toggleLocale } from '../i18n/index.js';
import { translateRunnerName, translateStageMeta, translateTerminalBadge } from '../i18n/meta-translations.js';
import { pickPreferredInitialWorkspaceFile } from '../lib/file-tree.js';
import { parseMarkdownBlocks } from '../lib/markdown.js';
import { isTransientRetryChunk, parseActivityLog, summarizeParsedActivity } from '../lib/log-parser.js';
import { normalizeLogText, stripBenignRuntimeWarnings, type ActiveTab, type MergedLogSection, type ThemePreference, type WorkspaceTabItem } from '../lib/workspace-helpers.js';

export function useWorkspaceState(activeTab: Ref<ActiveTab>) {
  const authState = ref<AuthStatePayload | null>(null);
  const loginError = ref<string | null>(null);
  const meta = ref<MetaPayload | null>(null);
  const readSession = (key: string) => { try { return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null; } catch { return null; } };
  const writeSession = (key: string, val: string | null) => { try { if (typeof sessionStorage === 'undefined') return; if (val) sessionStorage.setItem(key, val); else sessionStorage.removeItem(key); } catch { /* ignore */ } };
  const projects = ref<ProjectRecord[]>([]);
  const selectedProjectId = ref<string | null>(readSession('ff-selected-project'));
  const selectedRunId = ref<string | null>(readSession('ff-selected-run'));
  const runDetail = ref<RunDetail | null>(null);
  watch(selectedProjectId, (v) => writeSession('ff-selected-project', v));
  watch(selectedRunId, (v) => writeSession('ff-selected-run', v));

  const selectedFilePath = ref<string | null>(null);
  const fileContent = ref('');
  const fileLoading = ref(false);
  const liveLogs = ref<LiveLogEntry[]>([]);
  const replayStep = ref(0);

  const submitting = ref(false);
  const settingsSaving = ref(false);
  const gateBusy = ref(false);
  const actionBusy = ref(false);
  const previewBusy = ref(false);
  const virtualDeviceOpen = ref(false);
  const inlineWebPreviewOpen = ref(false);
  const toastMessage = ref<string | null>(null);
  const preferredRunnerId = ref<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('ff-preferred-runner') : null);
  const sseConnected = ref(false);
  const sseDisconnected = ref(false);
  const browserOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const liveClockMs = ref(Date.now());

  const confirmDialogState = ref<{ open: boolean; title: string; message: string; confirmLabel: string; danger: boolean; resolve: ((ok: boolean) => void) | null }>({
    open: false, title: '', message: '', confirmLabel: '', danger: true, resolve: null,
  });

  const storedTheme = typeof localStorage !== 'undefined' ? localStorage.getItem('ff-theme') : null;
  const themePreference = ref<ThemePreference>(storedTheme === 'dark' || storedTheme === 'light' || storedTheme === 'system' ? storedTheme : 'system');
  const themeLabel = computed(() => themePreference.value === 'dark' ? t('暗黑', 'Dark') : themePreference.value === 'light' ? t('浅色', 'Light') : t('跟随系统', 'System'));

  let unsubscribeSse: (() => void) | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let sidebarRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let liveClockTimer: ReturnType<typeof setInterval> | undefined;
  let fallbackSyncTimer: ReturnType<typeof setInterval> | undefined;
  let fallbackSyncBusy = false;
  let refreshSeq = 0;
  let inFlightLogBuffer: { runId: string; chunks: LiveLogEntry[] } | null = null;
  let colorSchemeMedia: MediaQueryList | null = null;
  let loadedRunLogsId: string | null = null;
  let loadedFileRunKey: string | null = null;

  function appendLiveLogEntry(list: LiveLogEntry[], entry: LiveLogEntry): void {
    const last = list.at(-1);
    const startsNewRound = /^\s*▶\s*任务目标：/.test(entry.text);
    if (
      last
      && last.stageId === entry.stageId
      && last.source === entry.source
      && last.stream === entry.stream
      && !startsNewRound
      && last.text.length + entry.text.length <= 24_000
    ) {
      last.text += entry.text;
    } else {
      list.push({ ...entry });
      if (list.length > 800) list.splice(0, list.length - 800);
    }
  }

  const requiresLogin = computed(() => Boolean(authState.value?.teamAuthActive && !authState.value?.user));
  const currentRole = computed(() => meta.value?.currentUser.role ?? authState.value?.user?.role);
  const canWrite = computed(() => currentRole.value === 'admin' || currentRole.value === 'developer');
  const isAdmin = computed(() => currentRole.value === 'admin');
  const selectedProject = computed(() => projects.value.find((p) => p.id === selectedProjectId.value) ?? null);
  const selectedProjectRunnerInfo = computed(() => meta.value?.runners.find((r) => r.id === selectedProject.value?.runnerId) ?? null);
  const selectedProjectStackPlan = computed(() => {
    const p = selectedProject.value;
    if (!p) return null;
    const pid = p.resolvedProfileId ?? p.requestedProfileId;
    const targetType: TargetType = pid === 'mobile-expo' ? 'mobile' : pid === 'api-service' ? 'api' : 'web';
    return resolveFrameworkPlan({ requirement: p.requirement, targetType, preferences: p.stackPreferences ?? null });
  });
  const activeTerminalFormFactor = computed<TerminalFormFactor>(() => selectedProjectStackPlan.value?.terminalFormFactor ?? 'web');
  const activeTerminalSpec = computed(() => getTerminalProfileSpec(activeTerminalFormFactor.value));
  const isMobileTerminalPreview = computed(() => isMobileLikeTerminal(activeTerminalFormFactor.value));
  const alternateReadyRealRunner = computed(() => {
    const list = meta.value?.runners ?? [], curId = selectedProject.value?.runnerId;
    return (preferredRunnerId.value && preferredRunnerId.value !== curId && list.find((r) => r.id === preferredRunnerId.value && r.kind !== 'builtin' && r.available))
      || list.find((r) => r.kind !== 'builtin' && r.available && r.id !== curId) || null;
  });
  const pendingGate = computed(() =>
    runDetail.value?.run.status === 'waiting_gate'
      ? ([...runDetail.value.gates].reverse().find((g) => g.status === 'pending') ?? null)
      : null
  );
  const canResume = computed(() => ['interrupted', 'failed', 'cancelled'].includes(runDetail.value?.run.status ?? ''));
  const canCancel = computed(() => ['running', 'queued'].includes(runDetail.value?.run.status ?? ''));
  const isAppCodeBuiltForPreview = computed(() => Boolean(runDetail.value && (runDetail.value.run.iterationNo > 1 || runDetail.value.stages.some((s) => s.stageId === 'S4_BUILD_HEAL' && s.status === 'completed'))));
  const currentRunningStageLabel = computed(() => {
    const sid = runDetail.value?.run.currentStage;
    if (!sid) return t('队列调度中', 'Queued');
    const raw = meta.value?.stages.find((s) => s.id === sid);
    const m = raw ? translateStageMeta(raw) : null;
    return m ? `S${m.order} · ${m.label}` : sid;
  });
  const isMarkdownFile = computed(() => Boolean(selectedFilePath.value?.toLowerCase().endsWith('.md')));
  const isDesignPrototypeFile = computed(() => selectedFilePath.value === '.pipeline/design-prototype.html');
  const isDesignFigmaSvgFile = computed(() => selectedFilePath.value === '.pipeline/design-figma.svg');
  const isDesignTokensFile = computed(() => selectedFilePath.value === '.pipeline/design-tokens.figma.json' || selectedFilePath.value === '.pipeline/design-tokens.css');
  const canExportFigmaDesign = computed(() => Boolean(runDetail.value?.designSpec && (runDetail.value.designSpec.mode === 'generate' || runDetail.value.designSpec.mode === 'imported')));
  const hasExportableDesign = computed(() => Boolean(runDetail.value && (runDetail.value.hasDesignPrototype || canExportFigmaDesign.value)));
  const markdownBlocks = computed(() => isMarkdownFile.value && fileContent.value ? parseMarkdownBlocks(fileContent.value) : []);
  const openIncidentCount = computed(() => (runDetail.value?.incidents ?? []).filter((i) => i.status !== 'resolved').length);

  const getStageRecord = (stageId: StageId) => runDetail.value?.stages.find((s) => s.stageId === stageId);
  const pipelineProgressRatio = computed(() => {
    const stages = meta.value?.stages ?? [];
    if (!stages.length) return 0;
    return Math.min(1, stages.reduce((acc, s) => acc + (getStageRecord(s.id)?.status === 'completed' ? 1 : ['running', 'waiting_gate'].includes(getStageRecord(s.id)?.status ?? '') ? 0.5 : 0), 0) / stages.length);
  });

  const mergedLogSections = computed<MergedLogSection[]>(() => {
    const out: MergedLogSection[] = [];
    const objectiveSplitRe = /(?=(?:^|\r?\n)▶\s*任务目标：)/;
    for (const item of liveLogs.value) {
      const subParts = item.text.split(objectiveSplitRe).filter((p) => p.length > 0);
      subParts.forEach((part, pIdx) => {
        const startsNewRound = /^\s*▶\s*任务目标：/.test(part);
        const prev = out.at(-1);
        const isBenignStderr = item.stream === 'stderr' && stripBenignRuntimeWarnings(part).trim().length === 0;
        if (isBenignStderr) return;
        const isRetryOnly = isTransientRetryChunk(part);
        const effectiveStream: 'stdout' | 'stderr' = isRetryOnly ? 'stdout' : item.stream;
        if (prev && prev.stageId === item.stageId && prev.source === item.source && !(startsNewRound && /▶\s*任务目标：/.test(prev.text))) {
          prev.text += part;
          if (effectiveStream === 'stderr') prev.stream = 'stderr';
        } else {
          out.push({ ...item, id: pIdx > 0 ? `${item.id}#${pIdx}` : item.id, stream: effectiveStream, text: part });
        }
      });
    }
    return out.map((s) => ({ ...s, text: normalizeLogText(s.text).trimEnd() })).filter((s) => s.text.length > 0);
  });

  const latestLiveActivityLine = computed(() => {
    if (!runDetail.value?.run.id) return '';
    const lastSec = mergedLogSections.value.at(-1);
    if (lastSec) {
      const headline = summarizeParsedActivity(parseActivityLog(lastSec.text), canCancel.value);
      if (headline) return headline.length > 150 ? `${headline.slice(0, 150)}…` : headline;
    }
    const ev = runDetail.value.events.at(-1)?.message?.trim();
    if (ev) return ev.length > 150 ? `${ev.slice(0, 150)}…` : ev;
    return runDetail.value.run.status === 'queued'
      ? t('已在调度队列就绪，即将分配沙箱执行...', 'Queued and waiting for sandbox worker...')
      : t('AI 引擎与沙箱流水线正在执行当前阶段...', 'AI engine and sandbox are executing current stage...');
  });

  const primaryWorkspaceTabs = computed<WorkspaceTabItem[]>(() => {
    const qScore = runDetail.value?.verificationReport?.overallScore ?? runDetail.value?.qualityScorecard?.overallScore;
    return [
      ...(pendingGate.value && canWrite.value ? [{ id: 'gate' as const, label: t('审阅放行', 'Review Gate'), accent: 'gate' as const }] : []),
      { id: 'files', label: t('预览与源码', 'Preview & Code'), count: runDetail.value?.workspaceFiles.length ?? 0 },
      { id: 'quality', label: t('质量验收', 'Quality QA'), count: qScore !== undefined ? `${qScore}` : undefined },
      { id: 'logs', label: t('实时日志', 'Live Logs'), count: mergedLogSections.value.length || undefined },
    ];
  });

  const secondaryWorkspaceTabs = computed<WorkspaceTabItem[]>(() => [
    { id: 'ops', label: t('上线运维与回滚', 'Ops & Rollback'), count: openIncidentCount.value > 0 ? openIncidentCount.value : undefined },
    { id: 'repairs', label: t('自愈修复轨迹', 'Self-Heal History'), count: runDetail.value?.repairs.length ?? 0 },
    { id: 'audit', label: t('留痕与时间轴回放', 'Audit & Replay'), count: runDetail.value?.events.length ?? 0 },
    { id: 'secrets', label: t('隔离环境变量与密钥', 'Env & Secrets'), count: runDetail.value?.secretKeys.length ?? 0 },
    { id: 'profiles', label: t('技术栈模板规范', 'Stack Profiles'), count: meta.value?.profiles.length ?? 0 },
  ]);
  const activeSecondaryTab = computed(() => secondaryWorkspaceTabs.value.find((t) => t.id === activeTab.value) ?? null);

  const formatLogStageLabel = (sid: StageId) => {
    const raw = meta.value?.stages.find((s) => s.id === sid);
    const f = raw ? translateStageMeta(raw) : null;
    return f ? `S${f.order} ${f.label}` : sid;
  };
  const formatSectionElapsed = (iso?: string | null) => {
    if (!iso) return '1s';
    const sec = Math.max(1, Math.floor((liveClockMs.value - new Date(iso).getTime()) / 1000));
    return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
  };

  function showToast(msg: string) {
    toastMessage.value = msg;
    setTimeout(() => { if (toastMessage.value === msg) toastMessage.value = null; }, 3600);
  }

  async function runBusyAction(fn: () => Promise<string | void>, fallbackErr: string, busyRef = actionBusy) {
    if (busyRef.value) return;
    busyRef.value = true;
    try { const msg = await fn(); if (msg) showToast(msg); }
    catch (err) { showToast(err instanceof Error ? err.message : fallbackErr); }
    finally { busyRef.value = false; }
  }

  function requestConfirm(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
    return new Promise((resolve) => {
      confirmDialogState.value = { open: true, title: opts.title, message: opts.message, confirmLabel: opts.confirmLabel ?? t('确认', 'Confirm'), danger: opts.danger ?? true, resolve };
    });
  }
  function settleConfirmDialog(accepted: boolean) {
    const r = confirmDialogState.value.resolve;
    confirmDialogState.value = { ...confirmDialogState.value, open: false, resolve: null };
    r?.(accepted);
  }

  const resolveEffectiveTheme = (p: ThemePreference): 'dark' | 'light' =>
    p === 'dark' || p === 'light' ? p : (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  function applyThemePreference(pref: ThemePreference) {
    themePreference.value = pref;
    try { localStorage.setItem('ff-theme', pref); } catch { /* ignore */ }
    document.documentElement.setAttribute('data-theme', resolveEffectiveTheme(pref));
  }
  function handleSystemThemeChange() {
    if (themePreference.value === 'system') document.documentElement.setAttribute('data-theme', resolveEffectiveTheme('system'));
  }
  function cycleThemePreference() {
    const order: ThemePreference[] = ['system', 'dark', 'light'];
    const next = order[(order.indexOf(themePreference.value) + 1) % 3]!;
    applyThemePreference(next);
    showToast(t(`外观已切换为「${next === 'dark' ? '暗黑' : next === 'light' ? '浅色' : '跟随系统'}」模式`, `Theme switched to ${next === 'dark' ? 'Dark' : next === 'light' ? 'Light' : 'System'}`));
  }
  function cycleLocale() {
    const next = toggleLocale();
    showToast(next === 'en' ? 'Switched to English' : '已切换为中文');
  }

  async function bootApp() {
    unsubscribeSse?.(); unsubscribeSse = null; sseDisconnected.value = false;
    authState.value = await api.getAuthMe();
    if (requiresLogin.value) { meta.value = null; projects.value = []; runDetail.value = null; return; }
    const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
    meta.value = m; projects.value = p.projects;
    if (!selectedProjectId.value || !p.projects.some((item) => item.id === selectedProjectId.value)) {
      selectedProjectId.value = p.projects[0]?.id ?? null;
      selectedRunId.value = p.projects[0]?.latestRunId ?? null;
    } else if (!selectedRunId.value) {
      selectedRunId.value = p.projects.find((item) => item.id === selectedProjectId.value)?.latestRunId ?? null;
    }
    await refreshSelectedRun({ reloadLogs: true, reloadFile: true });

    unsubscribeSse = api.subscribeEvents((event) => {
      sseConnected.value = true; sseDisconnected.value = false;
      const activeRunId = selectedRunId.value ?? runDetail.value?.run.id ?? null;
      if (event.type === 'log_chunk') {
        const entry = event.data.entry as LiveLogEntry | undefined;
        if (entry) {
          if (inFlightLogBuffer && entry.runId === inFlightLogBuffer.runId) {
            inFlightLogBuffer.chunks.push({ ...entry });
          }
          if (entry.runId === activeRunId) appendLiveLogEntry(liveLogs.value, entry);
        }
        return;
      }
      if (selectedProjectId.value && event.projectId !== selectedProjectId.value) {
        clearTimeout(sidebarRefreshTimer); sidebarRefreshTimer = setTimeout(() => void refreshSidebarOnly(), 400); return;
      }
      if (event.type === 'audit_event' && runDetail.value && event.runId === activeRunId) {
        const ev = event.data.event as AuditEventRecord | undefined;
        if (ev && !runDetail.value.events.some((x) => x.id === ev.id)) {
          const pinned = replayStep.value >= runDetail.value.events.length;
          runDetail.value.events.push(ev);
          if (pinned) replayStep.value = runDetail.value.events.length;
        }
        return;
      }
      if (event.type === 'repair_recorded' && runDetail.value && event.runId === activeRunId) {
        const rep = event.data.repair as RepairAttemptRecord | undefined;
        if (rep && !runDetail.value.repairs.some((x) => x.id === rep.id)) runDetail.value.repairs.push(rep);
        return;
      }
      const sp = event.type === 'stage_updated' ? (event.data.stage as Partial<StageRunRecord> | undefined) : undefined;
      if (sp?.stageId && runDetail.value && event.runId === activeRunId && sp.status === 'running') {
        const idx = runDetail.value.stages.findIndex((s) => s.stageId === sp.stageId);
        if (idx >= 0) { runDetail.value.stages[idx] = { ...runDetail.value.stages[idx]!, ...sp } as StageRunRecord; runDetail.value.run.currentStage = sp.stageId; return; }
      }
      const reloadFile = (event.type === 'stage_updated' && sp?.status === 'completed') || event.type === 'run_updated';
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => void refreshProjectsAndRun({ reloadFile, silentFile: true }), 160);
    }, (connected, reconnected) => {
      sseConnected.value = connected; sseDisconnected.value = !connected;
      if (reconnected) { showToast(t('实时连接已恢复，已自动同步最新流水线状态', 'Live stream reconnected — pipeline state synced')); void refreshProjectsAndRun({ reloadLogs: true, reloadFile: true, silentFile: true }); }
    });
  }

  async function handleTeamLogin(payload: { username: string; password: string }) {
    loginError.value = null;
    try { await api.login(payload.username, payload.password); await bootApp(); }
    catch (err) { loginError.value = err instanceof Error ? err.message : t('登录失败', 'Sign-in failed'); }
  }

  async function refreshSidebarOnly() {
    if (requiresLogin.value) return;
    const [m, p] = await Promise.all([api.getMeta(), api.listProjects()]);
    meta.value = m; projects.value = p.projects;
  }

  async function refreshProjectsAndRun(options?: { reloadLogs?: boolean; reloadFile?: boolean; silentFile?: boolean }) {
    if (requiresLogin.value) return;
    await refreshSidebarOnly();
    const proj = projects.value.find((item) => item.id === selectedProjectId.value);
    if (proj && !selectedRunId.value) selectedRunId.value = proj.latestRunId;
    await refreshSelectedRun(options);
  }

  async function refreshSelectedRun(options?: { reloadLogs?: boolean; reloadFile?: boolean; silentFile?: boolean }) {
    let targetRunId = selectedRunId.value ?? selectedProject.value?.latestRunId ?? null;
    if (!targetRunId) {
      refreshSeq += 1;
      inFlightLogBuffer = null;
      runDetail.value = null; selectedFilePath.value = null; fileContent.value = ''; liveLogs.value = []; loadedRunLogsId = loadedFileRunKey = null;
      return;
    }
    const switchingRun = loadedRunLogsId !== targetRunId;
    if (switchingRun) liveLogs.value = [];
    const needLogs = Boolean(options?.reloadLogs || switchingRun);
    const seq = ++refreshSeq;
    const buf = needLogs ? { runId: targetRunId, chunks: [] as LiveLogEntry[] } : null;
    if (buf) inFlightLogBuffer = buf;
    let detail: RunDetail;
    let logsRes: { logs: LiveLogEntry[] } | null = null;
    try {
      try {
        detail = await api.getRunDetail(targetRunId);
      } catch {
        const fallback = selectedProject.value?.latestRunId ?? null;
        if (!fallback || fallback === targetRunId) return;
        targetRunId = fallback;
        selectedRunId.value = fallback;
        if (buf) { buf.runId = fallback; buf.chunks.length = 0; }
        detail = await api.getRunDetail(targetRunId);
      }
      logsRes = needLogs ? await api.getRunLogs(targetRunId).catch(() => null) : null;
    } finally {
      if (buf && inFlightLogBuffer === buf) inFlightLogBuffer = null;
    }
    if (seq !== refreshSeq) return;
    const pinned = !runDetail.value || runDetail.value.run.id !== targetRunId || replayStep.value >= runDetail.value.events.length;
    runDetail.value = detail;
    if (logsRes !== null) {
      const merged = logsRes.logs.map((x) => ({ ...x }));
      const existingIds = new Set(merged.map((x) => x.id));
      for (const chunk of buf?.chunks ?? []) {
        if (chunk.runId !== targetRunId || existingIds.has(chunk.id)) continue;
        const last = merged.at(-1);
        const alreadyTrailing = Boolean(
          last
          && last.stageId === chunk.stageId
          && last.source === chunk.source
          && last.stream === chunk.stream
          && chunk.text.length > 0
          && last.text.endsWith(chunk.text)
        );
        if (!alreadyTrailing) appendLiveLogEntry(merged, chunk);
      }
      liveLogs.value = merged;
      loadedRunLogsId = targetRunId;
    }
    if (pinned) replayStep.value = detail.events.length;
    if (detail.workspaceFiles.length) {
      const nextFile = detail.workspaceFiles.some((f) => f.path === selectedFilePath.value)
        ? selectedFilePath.value!
        : (pickPreferredInitialWorkspaceFile(detail.workspaceFiles) ?? detail.workspaceFiles[0]!.path);
      if (options?.reloadFile || loadedFileRunKey !== `${targetRunId}::${nextFile}`) await openWorkspaceFile(nextFile, { silent: options?.silentFile });
    } else { selectedFilePath.value = null; fileContent.value = ''; loadedFileRunKey = null; }
  }

  async function openWorkspaceFile(relPath: string, options?: { silent?: boolean }) {
    if (!runDetail.value) return;
    const runId = runDetail.value.run.id;
    selectedFilePath.value = relPath;
    if (!options?.silent) fileLoading.value = true;
    try { fileContent.value = (await api.getWorkspaceFile(runId, relPath)).content; loadedFileRunKey = `${runId}::${relPath}`; }
    catch (err) { fileContent.value = err instanceof Error ? err.message : t('读取失败', 'Failed to load file'); }
    finally { fileLoading.value = false; }
  }

  async function handleRunnersUpdated(nextRunners: MetaPayload['runners'], savedId?: string) {
    if (meta.value) meta.value = { ...meta.value, runners: nextRunners };
    if (!savedId) return;
    preferredRunnerId.value = savedId;
    try { localStorage.setItem('ff-preferred-runner', savedId); } catch { /* ignore */ }
    const savedMeta = nextRunners.find((r) => r.id === savedId);
    const proj = selectedProject.value;
    const curRunner = nextRunners.find((r) => r.id === proj?.runnerId);
    const shouldAdopt = Boolean(
      proj && canWrite.value && savedMeta?.available && proj.runnerId !== savedId && !canCancel.value
      && (!curRunner?.available || proj.runnerId === 'builtin-sandbox' || runDetail.value?.run.status === 'failed')
    );
    if (shouldAdopt && proj) {
      try {
        await api.updateProject(proj.id, { runnerId: savedId });
        await refreshProjectsAndRun();
        showToast(t(`已将当前项目引擎切换为「${savedMeta!.name}」，点击「断点续跑 / 重试续跑」即可使用`, `Switched active engine to ${translateRunnerName(savedMeta!)}. Click Resume to run.`));
      } catch { /* keep manual switch fallback */ }
    }
  }

  const handleCreateProject = (payload: CreateProjectInput & { autoStart: boolean }, onCreated?: () => void) => runBusyAction(async () => {
    const { designImport, ...base } = payload;
    const hasAssets = Boolean(designImport && ((designImport.images?.length ?? 0) > 0 || designImport.designNotes || designImport.designTokensJson));
    const created = await api.createProject({ ...base, autoStart: hasAssets ? false : base.autoStart });
    let run = created.run;
    if (hasAssets && designImport) {
      await api.updateProjectDesign(created.project.id, designImport);
      if (base.autoStart !== false) run = (await api.startRun(created.project.id)).run;
    }
    onCreated?.();
    await refreshSidebarOnly();
    selectedProjectId.value = created.project.id;
    selectedRunId.value = run?.id ?? created.project.latestRunId;
    if (base.autoStart !== false && base.runnerId && base.runnerId !== 'builtin-sandbox') activeTab.value = 'logs';
    return t(`项目「${created.project.name}」已创建并进入调度队列`, `Project "${created.project.name}" created and queued`);
  }, t('创建失败', 'Failed to create project'), submitting);

  const handleStartIteration = (changeText: string, onStarted?: () => void) => selectedProject.value && runBusyAction(async () => {
    const { run } = await api.startRun(selectedProject.value!.id, changeText.trim() || undefined);
    onStarted?.();
    await refreshSidebarOnly(); selectedRunId.value = run.id;
    if (selectedProject.value?.runnerId && selectedProject.value.runnerId !== 'builtin-sandbox') activeTab.value = 'logs';
    return changeText.trim()
      ? t(`已启动迭代 v${run.iterationNo}（增量变更）`, `Started iteration v${run.iterationNo} (incremental change)`)
      : t(`已启动第 v${run.iterationNo} 轮全量运行`, `Started full run v${run.iterationNo}`);
  }, t('启动失败', 'Failed to start run'));

  const handleResumeRun = () => runDetail.value && runBusyAction(async () => { await api.resumeRun(runDetail.value!.run.id); await refreshProjectsAndRun(); return t(`已从断点 ${runDetail.value!.run.currentStage} 恢复运行`, `Resumed from ${runDetail.value!.run.currentStage}`); }, t('续跑失败', 'Failed to resume run'));
  const handleCancelRun = () => runDetail.value && runBusyAction(async () => { await api.cancelRun(runDetail.value!.run.id, t('用户在控制台手动中止', 'Cancelled by user from console')); await refreshProjectsAndRun(); return t('已中止当前运行', 'Run cancelled'); }, t('中止失败', 'Failed to cancel run'));
  const handleSwitchRunnerAndResume = (targetId: string) => selectedProject.value && runDetail.value && runBusyAction(async () => {
    await api.updateProject(selectedProject.value!.id, { runnerId: targetId });
    await api.resumeRun(runDetail.value!.run.id);
    if (targetId !== 'builtin-sandbox') activeTab.value = 'logs';
    await refreshProjectsAndRun();
    const r = meta.value?.runners.find((x) => x.id === targetId);
    return t(`已切换至「${r?.name ?? targetId}」并从 ${runDetail.value!.run.currentStage} 恢复执行`, `Switched to ${r ? translateRunnerName(r) : targetId} and resumed from ${runDetail.value!.run.currentStage}`);
  }, t('切换引擎续跑失败', 'Failed to switch engine and resume'));

  const handleResolveGate = (gateId: string, action: GateAction, note: string) => runBusyAction(async () => {
    await api.resolveGate(gateId, action, note); await refreshProjectsAndRun();
    return action === 'approve'
      ? t('已放行，流水线继续推进', 'Approved — pipeline continuing')
      : action === 'changes_requested'
        ? t('已写入修订批注并回退重跑', 'Revision notes saved — re-running stage')
        : t('已终止当前运行', 'Run terminated');
  }, t('审批失败', 'Failed to resolve gate'), gateBusy);

  const handleSaveSecret = (p: { key: string; value: string }) => selectedProject.value && p.key.trim() && runBusyAction(async () => {
    await api.saveSecret(selectedProject.value!.id, p.key, p.value);
    await refreshSelectedRun();
    return t('已安全写入 gitignored .env.local', 'Saved securely to gitignored .env.local');
  }, t('写入密钥失败', 'Failed to save secret'));

  async function handleDeleteSecret(key: string) {
    if (!selectedProject.value || !(await requestConfirm({ title: t('删除隔离密钥', 'Delete Secret'), message: t(`确认删除环境变量「${key}」？删除后下次构建与部署将不再生效。`, `Delete environment variable "${key}"? It will no longer apply on subsequent builds.`), confirmLabel: t('确认删除', 'Delete') }))) return;
    await api.deleteSecret(selectedProject.value.id, key); await refreshSelectedRun(); showToast(t(`已删除环境变量 ${key}`, `Deleted secret ${key}`));
  }

  const handleUpdateDesignComposition = (p: { directionId?: string; topology?: string; aestheticElementIds?: string[]; motionPresetId?: string }) =>
    runDetail.value && runBusyAction(async () => {
      const { designSpec } = await api.selectDesignDirection(runDetail.value!.run.id, p);
      runDetail.value = { ...runDetail.value!, designSpec, hasDesignPrototype: Boolean(designSpec.prototypeFile) };
      return designSpec.summary;
    }, t('更新设计组合失败', 'Failed to update design composition'), gateBusy);

  async function handleDesignStudioSaved(updated: { designMode: ProjectRecord['designMode']; designSpec: NonNullable<RunDetail['designSpec']>; hasDesignPrototype: boolean; designRefs: RunDetail['designRefs'] }) {
    if (runDetail.value) runDetail.value = { ...runDetail.value, designSpec: updated.designSpec, hasDesignPrototype: updated.hasDesignPrototype, designRefs: updated.designRefs };
    const cur = selectedFilePath.value;
    await refreshProjectsAndRun();
    if (cur?.startsWith('.pipeline/design-')) await openWorkspaceFile(cur);
    showToast(updated.designSpec.summary);
  }

  const handleSaveProjectSettings = (patch: UpdateProjectInput, onSaved?: () => void) => selectedProject.value && runBusyAction(async () => {
    const { designImport, ...rest } = patch;
    const wasWaitingGate = runDetail.value?.run.status === 'waiting_gate';
    await api.updateProject(selectedProject.value!.id, rest);
    if (designImport) await api.updateProjectDesign(selectedProject.value!.id, designImport);
    onSaved?.(); await refreshProjectsAndRun();
    if (wasWaitingGate && runDetail.value && runDetail.value.run.status !== 'waiting_gate') {
      return t('项目运行策略已生效，已自动解除卡点并继续推进流水线', 'Policy saved — gate cleared and pipeline resumed');
    }
    return designImport ? t('项目配置与设计稿基线已更新', 'Project settings & design baseline updated') : t('项目运行策略已更新', 'Project settings updated');
  }, t('保存配置失败', 'Failed to save settings'), settingsSaving);

  const handleProbeProduction = () => selectedProject.value && runBusyAction(async () => {
    const { watchdogStatus: w } = await api.probeProduction(selectedProject.value!.id); await refreshProjectsAndRun();
    return w.state === 'healthy'
      ? t(`线上探测健康 (${w.lastStatusCode} · ${w.lastLatencyMs}ms)`, `Production healthy (${w.lastStatusCode} · ${w.lastLatencyMs}ms)`)
      : t(`线上探测异常：${w.lastError ?? '请检查服务'}`, `Production probe failed: ${w.lastError ?? 'Check service'}`);
  }, t('线上探测失败', 'Probe failed'));

  async function handleInstantRollback(p: { targetTag?: string; reason?: string; incidentId?: string }) {
    if (!selectedProject.value || actionBusy.value) return;
    if (!(await requestConfirm({ title: t('确认紧急回滚', 'Confirm Emergency Rollback'), message: t(`将项目「${selectedProject.value.name}」立即回滚至 ${p.targetTag || '上一稳定版本'} 并触发生产重新部署？`, `Roll back "${selectedProject.value.name}" to ${p.targetTag || 'previous stable tag'} and trigger redeploy?`), confirmLabel: t('立即回滚', 'Rollback Now') }))) return;
    await runBusyAction(async () => {
      const res = await api.rollbackProject(selectedProject.value!.id, p); await refreshProjectsAndRun();
      return t(`已秒级止损回滚至稳定版本 ${res.rolledBackTo}${res.redeployed ? '，并已触发线上重新部署' : ''}`, `Rolled back to ${res.rolledBackTo}${res.redeployed ? ' and triggered redeploy' : ''}`);
    }, t('回滚失败', 'Rollback failed'));
  }

  const handleReportIncident = (p: { title: string; errorDetail: string; severity: IncidentSeverity; autoRollback: boolean }) =>
    selectedProject.value && p.title.trim() && runBusyAction(async () => {
      const res = await api.reportIncident(selectedProject.value!.id, p); await refreshProjectsAndRun();
      return res.rollbackTag
        ? t(`事故已建单并自动回滚止损至 ${res.rollbackTag}`, `Incident logged and auto-rolled back to ${res.rollbackTag}`)
        : t('线上事故已建单，可一键发起 AI 热修', 'Incident logged — ready for 1-click AI hotfix');
    }, t('上报事故失败', 'Failed to report incident'));
  const handleStartHotfix = (id: string) => runBusyAction(async () => { const res = await api.startHotfix(id); selectedRunId.value = res.run.id; await refreshProjectsAndRun(); return t(`已发起 AI 热修流水线 v${res.run.iterationNo}（含回归测试锁）`, `Started AI hotfix run v${res.run.iterationNo} (with regression lock)`); }, t('发起热修失败', 'Failed to start hotfix'));
  const handleResolveIncident = (id: string) => runBusyAction(async () => { await api.resolveIncident(id, t('值班人员确认线上恢复', 'Resolved by on-call operator')); await refreshProjectsAndRun(); return t('事故已标记为闭环解决', 'Incident marked resolved'); }, t('关闭事故失败', 'Failed to resolve incident'));
  const handleStartPreview = (silent?: boolean | Event) => {
    const isSilent = silent === true;
    return runDetail.value && runBusyAction(async () => {
      const { preview } = await api.startPreview(runDetail.value!.run.id); await refreshSelectedRun();
      if (isMobileTerminalPreview.value) {
        if (!isSilent) virtualDeviceOpen.value = true;
        return t(`内置虚拟真机已就绪：${activeTerminalSpec.value.shortBadge}`, `Virtual device ready: ${translateTerminalBadge(activeTerminalSpec.value.shortBadge)}`);
      }
      if (!isSilent) {
        inlineWebPreviewOpen.value = true;
        if (activeTab.value !== 'gate' && activeTab.value !== 'quality') activeTab.value = 'files';
      }
      return t(`实时应用预览已就绪：${preview.previewUrl}`, `Live preview ready: ${preview.previewUrl}`);
    }, t('启动预览失败', 'Failed to start preview'), previewBusy);
  };
  const openVirtualDevicePreview = () => {
    if (!runDetail.value) return;
    virtualDeviceOpen.value = true;
    if (isAppCodeBuiltForPreview.value && !runDetail.value.livePreview?.active && canWrite.value && !previewBusy.value) {
      void handleStartPreview(true);
    }
  };
  const handleStopPreview = () => runDetail.value && runBusyAction(async () => { await api.stopPreview(runDetail.value!.run.id); await refreshSelectedRun(); return t('已回收临时预览进程', 'Preview server stopped'); }, t('关闭预览失败', 'Failed to stop preview'), previewBusy);
  const handleAddFlag = (p: { key: string; description: string }) => selectedProject.value && p.key.trim() && runBusyAction(async () => {
    await api.upsertFlag(selectedProject.value!.id, { key: p.key.trim(), enabled: true, rolloutPercent: 100, description: p.description.trim() }); await refreshSelectedRun();
    return t('特性开关已保存（自动注入构建与发布环境）', 'Feature flag saved (injected into builds & deploys)');
  }, t('保存特性开关失败', 'Failed to save flag'));
  const handleToggleFlag = (p: { key: string; enabled: boolean; description: string }) => selectedProject.value && runBusyAction(async () => {
    await api.upsertFlag(selectedProject.value!.id, { key: p.key, enabled: p.enabled, rolloutPercent: p.enabled ? 100 : 0, description: p.description }); await refreshSelectedRun();
    return t(`特性开关 ${p.key} 已${p.enabled ? '开启' : '秒级熔断关闭'}`, `Flag ${p.key} ${p.enabled ? 'enabled' : 'disabled'}`);
  }, t('切换开关失败', 'Failed to toggle flag'));
  const handleDeleteFlag = (key: string) => selectedProject.value && runBusyAction(async () => { await api.deleteFlag(selectedProject.value!.id, key); await refreshSelectedRun(); return t(`已移除特性开关 ${key}`, `Deleted flag ${key}`); }, t('删除开关失败', 'Failed to delete flag'));
  const handleAddLesson = (p: { title: string; rule: string }) => selectedProject.value && p.title.trim() && p.rule.trim() && runBusyAction(async () => {
    await api.addLesson(selectedProject.value!.id, { category: 'manual', title: p.title.trim(), rule: p.rule.trim() }); await refreshSelectedRun();
    return t('已写入项目踩坑免疫记忆库，后续所有迭代自动注入 AI 提示词', 'Lesson saved and injected into future AI prompts');
  }, t('写入经验失败', 'Failed to save lesson'));
  const handleDeleteLesson = (id: string) => selectedProject.value && runBusyAction(async () => { await api.deleteLesson(selectedProject.value!.id, id); await refreshSelectedRun(); return t('已移除该条免疫记忆', 'Lesson removed'); }, t('移除记忆失败', 'Failed to remove lesson'));

  async function handleDeleteProject(project: ProjectRecord) {
    if (!(await requestConfirm({ title: t('永久删除项目', 'Delete Project Permanently'), message: t(`确认删除「${project.name}」及其所有运行记录与本地工作区文件？该操作不可恢复。`, `Delete "${project.name}", all run history, and local workspace files? This cannot be undone.`), confirmLabel: t('永久删除', 'Delete') }))) return;
    await runBusyAction(async () => {
      await api.deleteProject(project.id);
      if (selectedProjectId.value === project.id) { selectedProjectId.value = null; selectedRunId.value = null; }
      await refreshProjectsAndRun();
      if (!selectedProjectId.value && projects.value[0]) { selectedProjectId.value = projects.value[0].id; selectedRunId.value = projects.value[0].latestRunId; await refreshSelectedRun(); }
      return t(`已移除项目记录「${project.name}」`, `Deleted project "${project.name}"`);
    }, t('删除失败', 'Failed to delete project'));
  }

  async function handleCopyDesignToFigma(runId: string) {
    try { await navigator.clipboard.writeText(await api.fetchDesignFigmaSvgText(runId)); showToast(t('已复制分层矢量画板！打开 Figma 直接按 ⌘V / Ctrl+V 即可粘贴为可编辑图层', 'Copied layered SVG! Paste into Figma with ⌘V / Ctrl+V.')); }
    catch (err) { showToast(err instanceof Error ? err.message : t('复制失败，请直接点击下载 .svg 文件拖入 Figma', 'Copy failed — download the .svg file directly.')); }
  }

  function syncLiveClockTicker() {
    const active = runDetail.value?.run.status === 'running' || runDetail.value?.run.status === 'queued';
    if (active && !liveClockTimer) { liveClockMs.value = Date.now(); liveClockTimer = setInterval(() => { liveClockMs.value = Date.now(); }, 1000); }
    else if (!active && liveClockTimer) { clearInterval(liveClockTimer); liveClockTimer = undefined; }
  }
  function syncFallbackPolling() {
    const status = runDetail.value?.run.status;
    const needPoll = (status === 'running' || status === 'queued') && (!sseConnected.value || sseDisconnected.value) && !requiresLogin.value;
    if (needPoll && !fallbackSyncTimer) {
      fallbackSyncTimer = setInterval(() => {
        if (fallbackSyncBusy || requiresLogin.value) return;
        fallbackSyncBusy = true;
        void refreshProjectsAndRun({ reloadLogs: true, silentFile: true }).finally(() => { fallbackSyncBusy = false; });
      }, 3000);
    } else if (!needPoll && fallbackSyncTimer) {
      clearInterval(fallbackSyncTimer);
      fallbackSyncTimer = undefined;
    }
  }
  watch(() => runDetail.value?.run.status, syncLiveClockTicker, { immediate: true });
  watch(() => [runDetail.value?.run.status, sseConnected.value, sseDisconnected.value, requiresLogin.value], syncFallbackPolling, { immediate: true });
  watch(() => pendingGate.value?.id ?? null, (next, prev) => {
    if (next && canWrite.value && next !== prev) activeTab.value = 'gate';
    else if (!next && activeTab.value === 'gate') activeTab.value = canCancel.value ? 'logs' : 'files';
  }, { immediate: true });
  watch([selectedProjectId, selectedRunId], () => {
    inlineWebPreviewOpen.value = false;
    if (!requiresLogin.value) void refreshSelectedRun();
  });

  const onOnline = () => { browserOnline.value = true; showToast(t('网络已恢复，正在同步最新运行状态...', 'Back online — syncing pipeline state...')); void bootApp(); };
  const onOffline = () => { browserOnline.value = false; sseConnected.value = false; };
  onMounted(() => {
    applyThemePreference(themePreference.value);
    colorSchemeMedia = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    colorSchemeMedia?.addEventListener?.('change', handleSystemThemeChange);
    window.addEventListener('online', onOnline); window.addEventListener('offline', onOffline);
    syncLiveClockTicker(); syncFallbackPolling(); void bootApp();
  });
  onBeforeUnmount(() => {
    colorSchemeMedia?.removeEventListener?.('change', handleSystemThemeChange);
    window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline);
    unsubscribeSse?.(); clearTimeout(refreshTimer); clearTimeout(sidebarRefreshTimer);
    if (liveClockTimer) clearInterval(liveClockTimer);
    if (fallbackSyncTimer) clearInterval(fallbackSyncTimer);
  });

  return {
    authState, loginError, meta, projects, selectedProjectId, selectedRunId, runDetail,
    selectedFilePath, fileContent, fileLoading, liveLogs, replayStep,
    submitting, settingsSaving, gateBusy, actionBusy, previewBusy, virtualDeviceOpen, inlineWebPreviewOpen, toastMessage,
    preferredRunnerId, sseConnected, sseDisconnected, browserOnline, confirmDialogState,
    themePreference, themeLabel, locale, cycleLocale, requiresLogin, canWrite, isAdmin,
    selectedProject, selectedProjectRunnerInfo, selectedProjectStackPlan,
    activeTerminalFormFactor, activeTerminalSpec, isMobileTerminalPreview, alternateReadyRealRunner,
    pendingGate, canResume, canCancel, isAppCodeBuiltForPreview, currentRunningStageLabel,
    isMarkdownFile, isDesignPrototypeFile, isDesignFigmaSvgFile, isDesignTokensFile,
    canExportFigmaDesign, hasExportableDesign, markdownBlocks,
    getStageRecord, pipelineProgressRatio, mergedLogSections, latestLiveActivityLine,
    primaryWorkspaceTabs, secondaryWorkspaceTabs, activeSecondaryTab,
    formatLogStageLabel, formatSectionElapsed, settleConfirmDialog, cycleThemePreference,
    bootApp, refreshProjectsAndRun, refreshSelectedRun, handleTeamLogin, openWorkspaceFile, handleRunnersUpdated, handleCreateProject,
    handleStartIteration, handleResumeRun, handleCancelRun, handleSwitchRunnerAndResume,
    handleResolveGate, handleSaveSecret, handleDeleteSecret, handleUpdateDesignComposition,
    handleDesignStudioSaved, handleSaveProjectSettings, handleProbeProduction,
    handleInstantRollback, handleReportIncident, handleStartHotfix, handleResolveIncident,
    handleStartPreview, handleStopPreview, openVirtualDevicePreview, handleAddFlag, handleToggleFlag, handleDeleteFlag,
    handleAddLesson, handleDeleteLesson, handleDeleteProject, handleCopyDesignToFigma,
  };
}
