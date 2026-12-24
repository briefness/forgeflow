<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type {
  LocalRealDeviceSession,
  ReleaseActionResult,
  ReleaseCenterState,
  ReleasePreflightItem,
  ReleaseSecretPatch,
} from '../../../src/core/release-center.js';
import type { DeployTarget, ProjectRecord } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';
import { t } from '../i18n/index.js';
import { translateTerminalBadge } from '../i18n/meta-translations.js';
import ReleaseCiArtifactsCard from './ReleaseCiArtifactsCard.vue';

type CenterTab = 'device' | 'cloud' | 'store';

const props = defineProps<{
  open: boolean;
  project: ProjectRecord | null;
  canWrite: boolean;
  initialTab?: CenterTab;
}>();

const emit = defineEmits<{
  close: [];
  updated: [];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const activeTab = ref<CenterTab>('device');
const loading = ref(false);
const saving = ref(false);
const hydrating = ref(false);
const deviceBusy = ref(false);
const executing = ref<string | null>(null);
const showAllStorePlatforms = ref(false);
const message = ref<{ ok: boolean; text: string } | null>(null);
const state = ref<ReleaseCenterState | null>(null);
const deviceSession = ref<LocalRealDeviceSession | null>(null);
const lastResult = ref<ReleaseActionResult | null>(null);

const form = reactive({
  cloud: {
    deployTarget: 'local-sandbox' as DeployTarget,
    deployEndpoint: '',
    productionDomain: '',
    autoHttpsCaddy: true,
    autoSyncApiBase: true,
  },
  mobile: {
    bundleId: '',
    version: '1.0.0',
    easProjectId: '',
    apiBaseUrl: '',
    appleKeyId: '',
    appleIssuerId: '',
    appleTeamId: '',
    appleAscAppId: '',
    googlePlayTrack: 'internal' as 'internal' | 'alpha' | 'beta' | 'production',
    autoSubmitIos: false,
    autoSubmitAndroid: false,
  },
  miniprogram: {
    appId: '',
    version: '1.0.0',
    desc: '',
    apiBaseUrl: '',
    robot: 1,
  },
});

const secretsDraft = reactive<Record<keyof ReleaseSecretPatch, string>>({
  expoToken: '',
  appleAscKey: '',
  googlePlayJson: '',
  wechatPrivateKey: '',
  deployToken: '',
  webhookSecret: '',
});

const iconInputRef = ref<HTMLInputElement | null>(null);
const p8InputRef = ref<HTMLInputElement | null>(null);
const googleJsonInputRef = ref<HTMLInputElement | null>(null);
const wxKeyInputRef = ref<HTMLInputElement | null>(null);

const isMiniProgram = computed(() => state.value?.terminalFormFactor === 'miniprogram');
const isDesktop = computed(() => state.value?.terminalFormFactor === 'desktop');
const ciWorkflowReady = computed(() => (state.value?.preflight.items ?? []).some((i) => i.id === 'common_ci_workflow' && i.status === 'pass'));
const isMobile = computed(() => {
  const ff = state.value?.terminalFormFactor;
  return ff === 'mobile-cross' || ff === 'native-ios' || ff === 'native-android' || ff === 'hybrid-mobile';
});
const showMobileCard = computed(() => isMobile.value || showAllStorePlatforms.value);
const showMiniProgramCard = computed(() => isMiniProgram.value || showAllStorePlatforms.value);
const autoFixableCount = computed(() => (state.value?.preflight.items ?? []).filter((i) => i.autoFixable).length);
const cloudChoices = computed<{ id: DeployTarget; title: string; hint: string }[]>(() => [
  { id: 'ssh-docker', title: t('SSH + 自动 HTTPS', 'SSH + Auto HTTPS'), hint: t('阿里云 ECS / 腾讯云 CVM + Caddy SSL', 'Aliyun ECS / Tencent CVM / VPS + Caddy TLS') },
  { id: 'webhook-cd', title: t('云端 CD Webhook', 'CD Webhook'), hint: t('云效 Flow / 腾讯云 CODING / Vercel', 'Aliyun Flow / Tencent CODING / Vercel') },
  { id: 'docker-local', title: t('本机 Docker', 'Local Docker'), hint: t('镜像打包校验', 'Build local image') },
  { id: 'local-sandbox', title: t('本地沙箱', 'Local Sandbox'), hint: t('零外部账号', 'No cloud account') },
]);

let cleanupDismiss: (() => void) | null = null;
onMounted(() => { if (dialogRef.value) cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value); });
onBeforeUnmount(() => { cleanupDismiss?.(); });

function applyState(next: ReleaseCenterState) {
  state.value = next;
  Object.assign(form.cloud, next.config.cloud);
  Object.assign(form.mobile, next.config.mobile);
  Object.assign(form.miniprogram, next.config.miniprogram);
}

async function loadState() {
  if (!props.project) return;
  loading.value = true;
  message.value = null;
  try {
    applyState(await api.getReleaseState(props.project.id));
    if (props.initialTab) activeTab.value = props.initialTab;
    else if (!isMobile.value && !isMiniProgram.value) activeTab.value = 'cloud';
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('加载发布配置失败', 'Failed to load release config') };
  } finally {
    loading.value = false;
  }
}

watch(() => props.open, (isOpen) => {
  const d = dialogRef.value;
  if (!d) return;
  if (isOpen && !d.open) {
    deviceSession.value = null;
    lastResult.value = null;
    d.showModal();
    void loadState();
  } else if (!isOpen && d.open) {
    d.close();
  }
});

function buildSecretsPatch(): ReleaseSecretPatch {
  const patch: ReleaseSecretPatch = {};
  (Object.keys(secretsDraft) as (keyof ReleaseSecretPatch)[]).forEach((k) => {
    const v = secretsDraft[k].trim();
    if (v) patch[k] = v;
  });
  return patch;
}

function clearSecretsDraft() {
  (Object.keys(secretsDraft) as (keyof ReleaseSecretPatch)[]).forEach((k) => { secretsDraft[k] = ''; });
}

async function saveConfig(silent = false): Promise<boolean> {
  if (!props.project || !props.canWrite) return false;
  saving.value = true;
  if (!silent) message.value = null;
  try {
    const next = await api.saveReleaseConfig(props.project.id, {
      cloud: { ...form.cloud },
      mobile: { ...form.mobile },
      miniprogram: { ...form.miniprogram },
      secrets: buildSecretsPatch(),
    });
    applyState(next);
    clearSecretsDraft();
    if (!silent) message.value = { ok: true, text: t('配置已加密保存并同步工程文件', 'Settings encrypted and synced to workspace') };
    emit('updated');
    return true;
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('保存失败', 'Save failed') };
    return false;
  } finally {
    saving.value = false;
  }
}

async function clearSavedSecret(field: keyof ReleaseSecretPatch) {
  if (!props.project || !props.canWrite) return;
  saving.value = true;
  try {
    applyState(await api.saveReleaseConfig(props.project.id, { secrets: { [field]: null } }));
    message.value = { ok: true, text: t('已清除该隔离密钥', 'Secret removed') };
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('清除失败', 'Failed to remove secret') };
  } finally {
    saving.value = false;
  }
}

async function hydrateArtifacts() {
  if (!props.project || !props.canWrite) return;
  hydrating.value = true;
  message.value = null;
  try {
    const res = await api.hydrateReleaseArtifacts(props.project.id);
    if (state.value) state.value = { ...state.value, preflight: res.preflight };
    message.value = { ok: true, text: t(`已自动补齐 ${res.filesWritten.length} 个发布与过审工程件`, `Hydrated ${res.filesWritten.length} release artifacts`) };
    emit('updated');
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('自动补齐失败', 'Hydration failed') };
  } finally {
    hydrating.value = false;
  }
}

async function refreshPreflight() {
  if (!props.project) return;
  try {
    const res = await api.runReleasePreflight(props.project.id);
    if (state.value) state.value = { ...state.value, preflight: res.preflight };
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('体检失败', 'Preflight failed') };
  }
}

async function startRealDeviceSession() {
  if (!props.project || !props.canWrite) return;
  deviceBusy.value = true;
  message.value = null;
  try {
    const res = await api.prepareRealDeviceTest(props.project.id);
    deviceSession.value = res.session;
    await refreshPreflight();
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('启动真机直测会话失败', 'Failed to prepare device session') };
  } finally {
    deviceBusy.value = false;
  }
}

async function runChannel(channel: 'cloud' | 'mobile-eas' | 'wechat-preview' | 'wechat-upload') {
  if (!props.project || !props.canWrite) return;
  const saved = await saveConfig(true);
  if (!saved) return;
  executing.value = channel;
  message.value = null;
  lastResult.value = null;
  try {
    const resp = await api.executeReleaseChannel(props.project.id, {
      channel,
      environment: channel === 'wechat-preview' ? 'staging' : 'production',
      version: channel.startsWith('wechat') ? form.miniprogram.version : form.mobile.version,
      desc: form.miniprogram.desc,
    });
    applyState(resp.state);
    lastResult.value = resp.result;
    message.value = { ok: resp.result.ok, text: resp.result.detail };
    emit('updated');
  } catch (err) {
    message.value = { ok: false, text: err instanceof Error ? err.message : t('执行失败', 'Execution failed') };
  } finally {
    executing.value = null;
  }
}

async function handleTextSecretFile(ev: Event, field: keyof ReleaseSecretPatch) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 64 * 1024) {
    message.value = { ok: false, text: t('凭据文件过大（须 ≤ 64KB）', 'Credential file too large (max 64KB)') };
    return;
  }
  secretsDraft[field] = await file.text();
  message.value = { ok: true, text: t(`已读取 ${file.name}，点击保存或直接执行即可加密写入`, `Loaded ${file.name}. Save or execute to encrypt it.`) };
}

async function handleIconUpload(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || !props.project) return;
  if (file.type !== 'image/png' || file.size > 2 * 1024 * 1024) {
    message.value = { ok: false, text: t('请上传 ≤ 2MB 的 PNG 图标（推荐 1024×1024）', 'Please upload a PNG icon ≤ 2MB (1024×1024 recommended)') };
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const dataUrl = String(reader.result || '');
      const resp = await api.uploadReleaseIcon(props.project!.id, dataUrl);
      applyState(resp.state);
      message.value = { ok: true, text: t('已替换自定义 App 图标', 'Custom App icon updated') };
    } catch (err) {
      message.value = { ok: false, text: err instanceof Error ? err.message : t('图标上传失败', 'Icon upload failed') };
    }
  };
  reader.readAsDataURL(file);
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.value = { ok: true, text: t('已复制到剪贴板', 'Copied to clipboard') };
  } catch { /* ignore */ }
}

function jumpToPreflightItem(item: ReleasePreflightItem) {
  if (item.group === 'cloud') activeTab.value = 'cloud';
  else if (item.group === 'mobile' || item.group === 'miniprogram') activeTab.value = 'store';
}
</script>

<template>
  <dialog ref="dialogRef" class="ff-modal !max-w-4xl" closedby="any" aria-labelledby="release-center-title" @close="emit('close')">
    <div class="shrink-0 flex items-center justify-between gap-3 px-6 pt-5 pb-4 ff-hairline-b">
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <h1 id="release-center-title" class="text-lg font-semibold tracking-tight">{{ t('发布与上架中心', 'Release & Store Center') }}</h1>
          <span v-if="state" class="text-[11px] font-mono px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.07] text-[var(--text-muted)]">{{ translateTerminalBadge(state.terminalFormFactor) }}</span>
          <span v-if="state" class="text-[11px] font-semibold px-2 py-0.5 rounded-full tabular-nums" :class="state.preflight.ready ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'">{{ t('就绪度', 'Readiness') }} {{ state.preflight.score }}%</span>
        </div>
        <p class="m-0 text-xs text-[var(--text-muted)] mt-0.5">{{ t('渐进式三步闭环：本地真机直测 → 云端 HTTPS 自动部署 → 商店与小程序一键提审（凭据 0600 隔离保存，绝不回显明文）', 'Progressive 3-step delivery: Local Real-Device Test → Cloud HTTPS Deploy → Automated Store & Mini-Program Release.') }}</p>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button v-if="canWrite && autoFixableCount > 0" type="button" :disabled="hydrating" class="h-8 px-3 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="hydrateArtifacts">{{ hydrating ? t('补齐中…', 'Hydrating…') : t(`一键补齐工程件 (${autoFixableCount})`, `Auto-fix (${autoFixableCount})`) }}</button>
        <button type="button" class="h-8 px-2.5 rounded-lg text-xs ff-btn-ghost" @click="refreshPreflight">{{ t('刷新体检', 'Re-check') }}</button>
        <button type="button" :aria-label="t('关闭弹窗', 'Close modal')" class="inline-flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10 ff-press" @click="dialogRef?.close()">✕</button>
      </div>
    </div>

    <div class="shrink-0 px-6 ff-hairline-b bg-[var(--bg-surface)] flex items-center gap-1">
      <button v-for="tab in ([['device', t('1 · 本地真机直测', '1 · Local Device')], ['cloud', t('2 · 云端自动部署', '2 · Cloud HTTPS')], ['store', t('3 · 商店与小程序上架', '3 · App Store & MP')]] as const)" :key="tab[0]" type="button" class="relative h-10 px-3 text-xs font-medium transition-colors" :class="activeTab === tab[0] ? 'text-[var(--text-primary)] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="activeTab = tab[0]">
        <span>{{ tab[1] }}</span>
        <span v-if="activeTab === tab[0]" class="absolute bottom-0 left-2 right-2 h-[2px] rounded-t-full bg-[var(--text-primary)]"></span>
      </button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-4">
      <div v-if="message" role="status" class="rounded-xl px-3.5 py-2.5 text-xs flex items-center justify-between gap-2" :class="message.ok ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'">
        <span class="break-words">{{ message.text }}</span>
        <button type="button" class="opacity-70 hover:opacity-100 shrink-0" @click="message = null">✕</button>
      </div>

      <div v-if="lastResult && (lastResult.qrDataUrl || lastResult.consoleUrl || lastResult.deployedUrl)" class="surface-subtle rounded-2xl p-4 flex flex-wrap items-center gap-4 text-xs">
        <img v-if="lastResult.qrDataUrl" :src="lastResult.qrDataUrl" :alt="t('微信真机预览二维码', 'WeChat preview QR code')" class="w-32 h-32 rounded-xl bg-white p-1.5 ff-img-outline shrink-0" />
        <div class="space-y-1.5 min-w-0 flex-1">
          <div class="font-semibold">{{ lastResult.ok ? t('执行成功', 'Success') : t('执行提示', 'Result') }}</div>
          <p class="m-0 text-[var(--text-muted)] break-words">{{ lastResult.detail }}</p>
          <div class="flex flex-wrap gap-2 pt-1">
            <a v-if="lastResult.deployedUrl" :href="lastResult.deployedUrl" target="_blank" rel="noopener noreferrer" class="h-7 px-3 rounded-lg ff-btn-primary inline-flex items-center">{{ t('打开线上地址 ↗', 'Open Live URL ↗') }}</a>
            <a v-if="lastResult.consoleUrl" :href="lastResult.consoleUrl" target="_blank" rel="noopener noreferrer" class="h-7 px-3 rounded-lg surface-card inline-flex items-center hover:bg-black/5">{{ t('打开平台后台提审 ↗', 'Open Console ↗') }}</a>
          </div>
        </div>
      </div>

      <div v-if="loading && !state" class="py-10 text-center text-xs text-[var(--text-muted)]">{{ t('正在检测工具链与发布配置…', 'Checking toolchain & release config…') }}</div>

      <template v-else-if="state">
        <!-- Tab 1: Local Real-Device Test -->
        <section v-if="activeTab === 'device'" class="space-y-4">
          <div class="surface-subtle rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div class="space-y-1">
              <h2 class="text-sm font-semibold m-0">{{ t('免账号 · 本地真机直测', 'Zero-Account Local Real-Device Test') }}</h2>
              <p class="m-0 text-xs text-[var(--text-muted)]">{{ isMiniProgram ? t('自动补齐完整多页 Taro/uni-app 工程并给出微信开发者工具扫码路径', 'Prepares full multi-page Taro/uni-app project for WeChat DevTools QR preview.') : t('自动检测 USB ADB 端口转发与局域网 IP，生成 Expo Go 真机扫码二维码', 'Auto-configures USB adb reverse & LAN IP with an Expo Go QR code.') }}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button v-if="canWrite && isMiniProgram" type="button" :disabled="executing === 'wechat-preview'" class="h-9 px-3.5 rounded-xl text-xs font-medium surface-card hover:bg-black/5 disabled:opacity-50" @click="runChannel('wechat-preview')">{{ executing === 'wechat-preview' ? t('出码中…', 'Generating…') : t('微信 CI 一键出码', 'WeChat CI QR') }}</button>
              <button v-if="canWrite" type="button" :disabled="deviceBusy" class="h-9 px-4 rounded-xl text-xs font-medium ff-btn-primary disabled:opacity-50" @click="startRealDeviceSession">{{ deviceBusy ? t('准备中…', 'Preparing…') : t('生成真机调试会话', 'Start Device Session') }}</button>
            </div>
          </div>

          <div v-if="deviceSession" class="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div class="md:col-span-4 surface-subtle rounded-2xl p-4 flex flex-col items-center justify-center text-center gap-2">
              <img v-if="deviceSession.qrDataUrl" :src="deviceSession.qrDataUrl" :alt="t('本地真机调试二维码', 'Local real-device QR code')" class="w-44 h-44 rounded-xl bg-white p-2 ff-img-outline" />
              <span class="font-mono text-[11px] text-[var(--text-muted)] break-all">{{ deviceSession.expoUrl || deviceSession.apiBaseUrl }}</span>
            </div>
            <div class="md:col-span-8 surface-subtle rounded-2xl p-4 space-y-3 text-xs">
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-2 py-0.5 rounded-full font-semibold" :class="deviceSession.usbAdbConnected ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-black/[0.06] dark:bg-white/[0.08] text-[var(--text-muted)]'">{{ deviceSession.usbAdbSummary }}</span>
              </div>
              <div class="space-y-1.5">
                <div class="text-[11px] font-semibold text-[var(--text-muted)]">{{ t('一键启动命令（复制至终端执行）', 'Quick Commands') }}</div>
                <div v-for="cmd in deviceSession.quickCommands" :key="cmd" class="flex items-center gap-2 rounded-lg surface-card px-3 py-2 font-mono text-[11px]">
                  <code class="flex-1 min-w-0 truncate">{{ cmd }}</code>
                  <button type="button" class="text-[10px] font-sans font-medium px-2 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] shrink-0" @click="copyText(cmd)">{{ t('复制', 'Copy') }}</button>
                </div>
              </div>
              <ul class="m-0 pl-4 space-y-1 text-[var(--text-muted)]">
                <li v-for="n in deviceSession.notes" :key="n">{{ n }}</li>
              </ul>
            </div>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div class="surface-subtle rounded-xl px-3 py-2 flex items-center justify-between"><span>ADB</span><strong :class="state.preflight.toolchain.adb ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'">{{ state.preflight.toolchain.adb ? '✓' : '—' }}</strong></div>
            <div class="surface-subtle rounded-xl px-3 py-2 flex items-center justify-between"><span>EAS CLI</span><strong :class="state.preflight.toolchain.eas ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'">{{ state.preflight.toolchain.eas ? '✓' : '—' }}</strong></div>
            <div class="surface-subtle rounded-xl px-3 py-2 flex items-center justify-between"><span>MP-CI</span><strong :class="state.preflight.toolchain.miniprogramCi ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'">{{ state.preflight.toolchain.miniprogramCi ? '✓' : '—' }}</strong></div>
            <div class="surface-subtle rounded-xl px-3 py-2 flex items-center justify-between"><span>LAN IP</span><strong class="font-mono">{{ state.preflight.toolchain.lanIp || '—' }}</strong></div>
          </div>
        </section>

        <!-- Tab 2: Cloud Deploy -->
        <section v-else-if="activeTab === 'cloud'" class="space-y-4">
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button v-for="c in cloudChoices" :key="c.id" type="button" class="rounded-xl p-3 text-left transition-colors ff-press" :class="form.cloud.deployTarget === c.id ? 'surface-card ring-2 ring-[var(--text-primary)]/80' : 'surface-subtle opacity-80 hover:opacity-100'" @click="form.cloud.deployTarget = c.id">
              <div class="text-xs font-semibold">{{ c.title }}</div>
              <div class="text-[10px] text-[var(--text-muted)] mt-0.5">{{ c.hint }}</div>
            </button>
          </div>

          <div class="surface-subtle rounded-2xl p-4 space-y-3 text-xs">
            <div v-if="form.cloud.deployTarget === 'ssh-docker' || form.cloud.deployTarget === 'webhook-cd'" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label class="block font-medium mb-1">{{ form.cloud.deployTarget === 'ssh-docker' ? t('SSH 服务器目标', 'SSH Target') : t('CD Webhook 地址', 'CD Webhook URL') }}</label>
                <input v-model="form.cloud.deployEndpoint" type="text" class="ff-input text-xs font-mono" :placeholder="form.cloud.deployTarget === 'ssh-docker' ? 'deploy@203.0.113.10:/srv/app' : 'https://api.deploy.example.com/v1/deploy'" />
              </div>
              <div>
                <label class="block font-medium mb-1">{{ t('正式 HTTPS 域名', 'Production HTTPS Domain') }}</label>
                <input v-model="form.cloud.productionDomain" type="url" class="ff-input text-xs font-mono" placeholder="https://api.yourapp.com" />
              </div>
            </div>
            <div v-else>
              <label class="block font-medium mb-1">{{ t('正式 HTTPS 域名（可选，回填至 App/小程序）', 'Production HTTPS Domain (optional)') }}</label>
              <input v-model="form.cloud.productionDomain" type="url" class="ff-input text-xs font-mono" placeholder="https://api.yourapp.com" />
            </div>

            <div v-if="form.cloud.deployTarget === 'webhook-cd'" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div class="flex items-center justify-between mb-1"><label class="font-medium">DEPLOY_TOKEN</label><button v-if="state.secretsConfigured.deployToken && canWrite" type="button" class="text-[10px] text-rose-500" @click="clearSavedSecret('deployToken')">{{ t('✓ 已加密 · 清除', '✓ Saved · Clear') }}</button></div>
                <input v-model="secretsDraft.deployToken" type="password" class="ff-input text-xs font-mono" :placeholder="state.secretsConfigured.deployToken ? t('留空保持原密钥', 'Leave blank to keep') : 'Bearer token...'" />
              </div>
              <div>
                <div class="flex items-center justify-between mb-1"><label class="font-medium">WEBHOOK_SECRET</label><button v-if="state.secretsConfigured.webhookSecret && canWrite" type="button" class="text-[10px] text-rose-500" @click="clearSavedSecret('webhookSecret')">{{ t('✓ 已加密 · 清除', '✓ Saved · Clear') }}</button></div>
                <input v-model="secretsDraft.webhookSecret" type="password" class="ff-input text-xs font-mono" :placeholder="state.secretsConfigured.webhookSecret ? t('留空保持原密钥', 'Leave blank to keep') : 'HMAC signing secret...'" />
              </div>
            </div>

            <div class="flex flex-wrap gap-4 pt-1">
              <label v-if="form.cloud.deployTarget === 'ssh-docker'" class="inline-flex items-center gap-2 cursor-pointer"><input v-model="form.cloud.autoHttpsCaddy" type="checkbox" class="h-4 w-4" /><span>{{ t('自动生成 Caddyfile 签发 HTTPS', 'Generate Caddyfile for Auto HTTPS') }}</span></label>
              <label class="inline-flex items-center gap-2 cursor-pointer"><input v-model="form.cloud.autoSyncApiBase" type="checkbox" class="h-4 w-4" /><span>{{ t('部署后自动将 HTTPS 域名同步给 App 与小程序', 'Sync HTTPS domain to App & Mini-Program') }}</span></label>
            </div>

            <div v-if="canWrite" class="flex items-center justify-end gap-2 pt-2">
              <button type="button" :disabled="saving" class="h-9 px-4 rounded-xl text-xs font-medium surface-card hover:bg-black/5 disabled:opacity-50" @click="saveConfig(false)">{{ saving ? t('保存中…', 'Saving…') : t('保存配置', 'Save') }}</button>
              <button type="button" :disabled="executing === 'cloud'" class="h-9 px-4 rounded-xl text-xs font-medium ff-btn-primary disabled:opacity-50" @click="runChannel('cloud')">{{ executing === 'cloud' ? t('部署中…', 'Deploying…') : t('立即部署并验证', 'Deploy & Verify') }}</button>
            </div>
          </div>
          <ReleaseCiArtifactsCard :deploy-target="form.cloud.deployTarget" :is-desktop="isDesktop" :ci-ready="ciWorkflowReady" :can-write="canWrite" :hydrating="hydrating" @hydrate="hydrateArtifacts" />
        </section>

        <!-- Tab 3: App Store / Google Play / WeChat Mini-Program -->
        <section v-else class="space-y-4">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="text-[var(--text-muted)]">{{ t('已按当前项目形态自动展示对应上架通道', 'Showing channels tailored to your project terminal') }}</span>
            <button type="button" class="underline text-[var(--text-muted)] hover:text-[var(--text-primary)]" @click="showAllStorePlatforms = !showAllStorePlatforms">{{ showAllStorePlatforms ? t('仅显示主端', 'Show primary only') : t('展开多端（App + 小程序）', 'Show all platforms') }}</button>
          </div>

          <div v-if="showMobileCard" class="surface-subtle rounded-2xl p-4 space-y-3 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-sm font-semibold m-0">{{ t('iOS App Store & Google Play (Expo EAS)', 'iOS App Store & Google Play (Expo EAS)') }}</h3>
                <p class="m-0 text-[11px] text-[var(--text-muted)]">{{ t('自动补齐 PrivacyInfo.xcprivacy、图标与启动屏，云端构建 .ipa/.aab 并支持自动提审', 'Auto-hydrates PrivacyInfo.xcprivacy, icon & splash; cloud builds .ipa/.aab with optional auto-submit.') }}</p>
              </div>
              <div class="flex items-center gap-2">
                <input ref="iconInputRef" type="file" accept="image/png" class="sr-only" @change="handleIconUpload" />
                <button v-if="canWrite" type="button" class="h-8 px-3 rounded-lg surface-card hover:bg-black/5" @click="iconInputRef?.click()">{{ t('上传 PNG 图标', 'Upload PNG Icon') }}</button>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label class="block font-medium mb-1">Bundle ID / Package</label><input v-model="form.mobile.bundleId" type="text" class="ff-input text-xs font-mono" placeholder="com.yourorg.myapp" /></div>
              <div><label class="block font-medium mb-1">{{ t('版本号', 'Version') }}</label><input v-model="form.mobile.version" type="text" class="ff-input text-xs font-mono" placeholder="1.0.0" /></div>
              <div>
                <div class="flex items-center justify-between mb-1"><label class="font-medium">EXPO_TOKEN</label><button v-if="state.secretsConfigured.expoToken && canWrite" type="button" class="text-[10px] text-rose-500" @click="clearSavedSecret('expoToken')">{{ t('✓ 清除', '✓ Clear') }}</button></div>
                <input v-model="secretsDraft.expoToken" type="password" class="ff-input text-xs font-mono" :placeholder="state.secretsConfigured.expoToken ? t('已加密保存', 'Saved') : 'expo_...'" />
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label class="block font-medium mb-1">{{ t('App 正式 HTTPS API 地址', 'Production HTTPS API URL') }}</label><input v-model="form.mobile.apiBaseUrl" type="url" class="ff-input text-xs font-mono" placeholder="https://api.yourapp.com" /></div>
              <div><label class="block font-medium mb-1">EAS Project ID {{ t('（可选）', '(optional)') }}</label><input v-model="form.mobile.easProjectId" type="text" class="ff-input text-xs font-mono" placeholder="uuid" /></div>
            </div>

            <details class="rounded-xl surface-card p-3">
              <summary class="cursor-pointer font-semibold select-none flex items-center justify-between">
                <span>Apple App Store Connect API Key (.p8)</span>
                <span class="text-[10px] font-medium" :class="state.secretsConfigured.appleAscKey ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'">{{ state.secretsConfigured.appleAscKey ? t('✓ 已加密', '✓ Saved') : t('未配置', 'Not set') }}</span>
              </summary>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-3">
                <input v-model="form.mobile.appleKeyId" type="text" class="ff-input text-xs font-mono" placeholder="Key ID" />
                <input v-model="form.mobile.appleIssuerId" type="text" class="ff-input text-xs font-mono" placeholder="Issuer ID" />
                <input v-model="form.mobile.appleTeamId" type="text" class="ff-input text-xs font-mono" placeholder="Team ID" />
                <input v-model="form.mobile.appleAscAppId" type="text" class="ff-input text-xs font-mono" placeholder="ASC App ID" />
                <div class="sm:col-span-2 flex flex-wrap items-center gap-2">
                  <input ref="p8InputRef" type="file" accept=".p8,.pem,.txt" class="sr-only" @change="(e) => handleTextSecretFile(e, 'appleAscKey')" />
                  <button type="button" class="h-8 px-3 rounded-lg surface-subtle hover:bg-black/5" @click="p8InputRef?.click()">{{ t('选择 .p8 私钥文件', 'Choose .p8 File') }}</button>
                  <label class="inline-flex items-center gap-1.5 cursor-pointer"><input v-model="form.mobile.autoSubmitIos" type="checkbox" class="h-4 w-4" /><span>{{ t('构建后自动推 TestFlight', 'Auto-submit to TestFlight') }}</span></label>
                  <button v-if="state.secretsConfigured.appleAscKey && canWrite" type="button" class="text-[10px] text-rose-500 ml-auto" @click="clearSavedSecret('appleAscKey')">{{ t('清除 .p8', 'Clear .p8') }}</button>
                </div>
              </div>
            </details>

            <details class="rounded-xl surface-card p-3">
              <summary class="cursor-pointer font-semibold select-none flex items-center justify-between">
                <span>Google Play Service Account (.json)</span>
                <span class="text-[10px] font-medium" :class="state.secretsConfigured.googlePlayJson ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'">{{ state.secretsConfigured.googlePlayJson ? t('✓ 已加密', '✓ Saved') : t('未配置', 'Not set') }}</span>
              </summary>
              <div class="flex flex-wrap items-center gap-2.5 pt-3">
                <input ref="googleJsonInputRef" type="file" accept=".json" class="sr-only" @change="(e) => handleTextSecretFile(e, 'googlePlayJson')" />
                <button type="button" class="h-8 px-3 rounded-lg surface-subtle hover:bg-black/5" @click="googleJsonInputRef?.click()">{{ t('选择 Service Account JSON', 'Choose JSON Key') }}</button>
                <select v-model="form.mobile.googlePlayTrack" class="ff-input !h-8 !w-auto text-xs">
                  <option value="internal">internal ({{ t('内测', 'Internal') }})</option>
                  <option value="alpha">alpha</option>
                  <option value="beta">beta</option>
                  <option value="production">production ({{ t('正式', 'Prod') }})</option>
                </select>
                <label class="inline-flex items-center gap-1.5 cursor-pointer"><input v-model="form.mobile.autoSubmitAndroid" type="checkbox" class="h-4 w-4" /><span>{{ t('构建后自动提交', 'Auto-submit') }}</span></label>
                <button v-if="state.secretsConfigured.googlePlayJson && canWrite" type="button" class="text-[10px] text-rose-500 ml-auto" @click="clearSavedSecret('googlePlayJson')">{{ t('清除 JSON', 'Clear JSON') }}</button>
              </div>
            </details>

            <div v-if="canWrite" class="flex items-center justify-end gap-2 pt-1">
              <button type="button" :disabled="saving" class="h-9 px-4 rounded-xl surface-card hover:bg-black/5 disabled:opacity-50" @click="saveConfig(false)">{{ t('保存配置', 'Save') }}</button>
              <button type="button" :disabled="executing === 'mobile-eas'" class="h-9 px-4 rounded-xl ff-btn-primary font-medium disabled:opacity-50" @click="runChannel('mobile-eas')">{{ executing === 'mobile-eas' ? t('提交中…', 'Submitting…') : t('云端打包并提审', 'EAS Build & Submit') }}</button>
            </div>
          </div>

          <div v-if="showMiniProgramCard" class="surface-subtle rounded-2xl p-4 space-y-3 text-xs">
            <div>
              <h3 class="text-sm font-semibold m-0">{{ t('微信小程序（真机预览 & 自动上传体验版）', 'WeChat Mini-Program (QR Preview & Trial Upload)') }}</h3>
              <p class="m-0 text-[11px] text-[var(--text-muted)]">{{ t('请先在微信公众平台 → 开发管理 → 开发设置下载代码上传私钥，并将本机公网 IP 加入白名单。', 'Download the upload key in WeChat MP Console → Development Settings and allowlist your IP.') }}</p>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label class="block font-medium mb-1">AppID</label><input v-model="form.miniprogram.appId" type="text" class="ff-input text-xs font-mono" placeholder="wx1234567890abcdef" /></div>
              <div><label class="block font-medium mb-1">{{ t('版本号', 'Version') }}</label><input v-model="form.miniprogram.version" type="text" class="ff-input text-xs font-mono" placeholder="1.0.0" /></div>
              <div><label class="block font-medium mb-1">{{ t('CI 机器人编号', 'Robot #') }}</label><input v-model.number="form.miniprogram.robot" type="number" min="1" max="30" class="ff-input text-xs font-mono" /></div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label class="block font-medium mb-1">{{ t('合法 HTTPS 请求域名', 'Production HTTPS API') }}</label><input v-model="form.miniprogram.apiBaseUrl" type="url" class="ff-input text-xs font-mono" placeholder="https://api.yourapp.com" /></div>
              <div><label class="block font-medium mb-1">{{ t('版本说明', 'Release Note') }}</label><input v-model="form.miniprogram.desc" type="text" class="ff-input text-xs" placeholder="v1.0.0 release" /></div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <input ref="wxKeyInputRef" type="file" accept=".key,.pem,.txt" class="sr-only" @change="(e) => handleTextSecretFile(e, 'wechatPrivateKey')" />
              <button type="button" class="h-8 px-3 rounded-lg surface-card hover:bg-black/5" @click="wxKeyInputRef?.click()">{{ t('选择 private.<appid>.key 私钥', 'Choose private.<appid>.key') }}</button>
              <span class="text-[11px]" :class="state.secretsConfigured.wechatPrivateKey ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-[var(--text-muted)]'">{{ state.secretsConfigured.wechatPrivateKey ? t('✓ 上传私钥已加密保存', '✓ Private key encrypted') : t('未上传私钥', 'No key uploaded') }}</span>
              <button v-if="state.secretsConfigured.wechatPrivateKey && canWrite" type="button" class="text-[10px] text-rose-500 ml-auto" @click="clearSavedSecret('wechatPrivateKey')">{{ t('清除私钥', 'Clear key') }}</button>
            </div>
            <div v-if="canWrite" class="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button type="button" :disabled="saving" class="h-9 px-3.5 rounded-xl surface-card hover:bg-black/5 disabled:opacity-50" @click="saveConfig(false)">{{ t('保存', 'Save') }}</button>
              <button type="button" :disabled="executing === 'wechat-preview'" class="h-9 px-3.5 rounded-xl surface-card hover:bg-black/5 font-medium disabled:opacity-50" @click="runChannel('wechat-preview')">{{ executing === 'wechat-preview' ? t('出码中…', 'Generating…') : t('生成真机扫码预览', 'QR Preview') }}</button>
              <button type="button" :disabled="executing === 'wechat-upload'" class="h-9 px-4 rounded-xl ff-btn-primary font-medium disabled:opacity-50" @click="runChannel('wechat-upload')">{{ executing === 'wechat-upload' ? t('上传中…', 'Uploading…') : t('上传至微信体验版', 'Upload Trial') }}</button>
            </div>
          </div>
        </section>

        <!-- Compact Preflight Checklist -->
        <section class="pt-2 ff-hairline-t space-y-2">
          <div class="text-[11px] font-semibold text-[var(--text-muted)]">{{ t('发布前体检清单', 'Preflight Readiness Checklist') }} ({{ state.preflight.items.length }})</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
            <button v-for="it in state.preflight.items" :key="it.id" type="button" class="rounded-xl px-3 py-2 surface-subtle text-left flex items-start gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-colors" @click="jumpToPreflightItem(it)">
              <span class="mt-0.5 shrink-0 font-bold" :class="it.status === 'pass' ? 'text-emerald-600 dark:text-emerald-400' : it.status === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'">{{ it.status === 'pass' ? '✓' : it.status === 'warn' ? '!' : '✕' }}</span>
              <div class="min-w-0">
                <div class="font-medium truncate">{{ it.title }}</div>
                <div class="text-[10px] text-[var(--text-muted)] line-clamp-2">{{ it.detail }}</div>
              </div>
            </button>
          </div>
        </section>
      </template>
    </div>
  </dialog>
</template>
