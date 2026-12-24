<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { RunnerConfigSummary, RunnerInfo } from '../../../src/core/runners/types.js';
import type { FastAutoFixConfig } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';
import { t } from '../i18n/index.js';
import { translateRunnerName } from '../i18n/meta-translations.js';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; updated: [runners: RunnerInfo[], savedRunnerId?: string] }>();

interface ProviderPreset { zhLabel: string; enLabel: string; baseUrl: string; model: string; zhHint?: string; enHint?: string }

const PRESETS_BY_RUNNER: Readonly<Record<string, readonly ProviderPreset[]>> = {
  'api-deepseek': [
    { zhLabel: 'DeepSeek-V3 官方 (deepseek-chat)', enLabel: 'DeepSeek-V3 Official (deepseek-chat)', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { zhLabel: 'DeepSeek-R1 深度推理 (deepseek-reasoner)', enLabel: 'DeepSeek-R1 Reasoning (deepseek-reasoner)', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner' },
    { zhLabel: '硅基流动 · DeepSeek-V3', enLabel: 'SiliconFlow · DeepSeek-V3', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
    { zhLabel: '硅基流动 · Qwen2.5-Coder-32B', enLabel: 'SiliconFlow · Qwen2.5-Coder-32B', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-Coder-32B-Instruct' },
  ],
  'api-cn': [
    {
      zhLabel: '火山方舟 · Agent Plan 套餐 (ark-code-latest)',
      enLabel: 'Volcengine Ark · Agent Plan (ark-code-latest)',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
      model: 'ark-code-latest',
      zhHint: '已匹配火山 Agent Plan 专属免按量计费端点（亦兼容 /api/plan Anthropic 协议地址）',
      enHint: 'Matched Volcengine Agent Plan flat-rate endpoint (also supports /api/plan Anthropic protocol).',
    },
    {
      zhLabel: '火山方舟 · Coding Plan 套餐',
      enLabel: 'Volcengine Ark · Coding Plan',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
      model: 'ark-code-latest',
      zhHint: '火山 Coding Plan 专属端点（模型固定填 ark-code-latest 或你在控制台选定的模型）',
      enHint: 'Volcengine Coding Plan endpoint (set model to ark-code-latest or your console selection).',
    },
    { zhLabel: '阿里云百炼 · 通义千问 Plus', enLabel: 'Alibaba Bailian · Qwen-Plus', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { zhLabel: '阿里云百炼 · Coding Plan 套餐', enLabel: 'Alibaba Bailian · Coding Plan', baseUrl: 'https://coding.dashscope.aliyuncs.com/v1', model: 'qwen3-coder-plus' },
    { zhLabel: '智谱 GLM · Coding Plan 套餐', enLabel: 'Zhipu GLM · Coding Plan', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-4.7' },
    { zhLabel: '智谱清言 · GLM-4.7 标准版', enLabel: 'Zhipu · GLM-4.7 Standard', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7' },
    { zhLabel: '月之暗面 · Kimi', enLabel: 'Moonshot · Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3.1-pro' },
    {
      zhLabel: '火山方舟 · 豆包按量版',
      enLabel: 'Volcengine Ark · Doubao Pay-As-You-Go',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-0-pro',
      zhHint: '注意：若购买了 Agent/Coding 套餐请选上方套餐端点，避免 /api/v3 产生按量计费',
      enHint: 'Note: If you have an Agent/Coding Plan, pick the plan endpoint above to avoid /api/v3 pay-as-you-go billing.',
    },
    { zhLabel: '腾讯混元', enLabel: 'Tencent Hunyuan', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-turbos-latest' },
  ],
  'api-openai': [
    { zhLabel: 'OpenAI 官方 (gpt-4.1)', enLabel: 'OpenAI Official (gpt-4.1)', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' },
    { zhLabel: 'OpenRouter 全球聚合', enLabel: 'OpenRouter Global', baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4' },
  ],
};

const dialogRef = ref<HTMLDialogElement | null>(null);
const configs = ref<RunnerConfigSummary[]>([]);
const runnersList = ref<RunnerInfo[]>([]);
const ollamaModels = ref<string[]>([]);
const loading = ref(false);
const savingId = ref<string | null>(null);
const savingFastAutoFix = ref(false);
const testingId = ref<string | null>(null);
const probingOllama = ref(false);
const errorMsg = ref<string | null>(null);
const infoMsg = ref<string | null>(null);
const testResults = reactive<Record<string, { ok: boolean; summary: string }>>({});
const drafts = reactive<Record<string, { apiKey: string; baseUrl: string; model: string; enabled: boolean }>>({});
const selectedPresets = reactive<Record<string, ProviderPreset | undefined>>({});
const fastAutoFix = reactive<FastAutoFixConfig>({ enabled: false, runnerId: null, model: '' });
const savedFastAutoFixEnabled = ref(false);

function syncDrafts(list: RunnerConfigSummary[], detected?: string[], allRunners?: RunnerInfo[], faf?: FastAutoFixConfig) {
  configs.value = list;
  if (allRunners) runnersList.value = allRunners;
  if (detected) ollamaModels.value = detected;
  if (faf) {
    fastAutoFix.enabled = Boolean(faf.enabled);
    savedFastAutoFixEnabled.value = Boolean(faf.enabled);
    fastAutoFix.runnerId = faf.runnerId ?? null;
    fastAutoFix.model = faf.model ?? '';
  }
  for (const cfg of list) {
    drafts[cfg.runnerId] = { apiKey: '', baseUrl: cfg.baseUrl ?? cfg.defaultBaseUrl, model: cfg.model || cfg.defaultModel, enabled: cfg.enabled };
  }
}

async function handleSaveFastAutoFix() {
  savingFastAutoFix.value = true;
  errorMsg.value = infoMsg.value = null;
  try {
    const res = await api.saveFastAutoFix({
      enabled: fastAutoFix.enabled,
      runnerId: fastAutoFix.runnerId || null,
      model: fastAutoFix.model?.trim() || null,
    });
    syncDrafts(res.configs, res.detectedOllamaModels, res.runners, res.fastAutoFix);
    emit('updated', res.runners);
    infoMsg.value = fastAutoFix.enabled && fastAutoFix.runnerId
      ? t(`已启用 AutoFix 高速快修通道：${fastAutoFix.runnerId}${fastAutoFix.model ? ` · ${fastAutoFix.model}` : ''}`, `Fast AutoFix enabled: ${fastAutoFix.runnerId}${fastAutoFix.model ? ` · ${fastAutoFix.model}` : ''}`)
      : t('已保存 AutoFix 快修通道设置（当前关闭，所有修复走主模型）', 'Saved Fast AutoFix settings (disabled — all repairs use main runner)');
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('保存 Fast AutoFix 失败', 'Failed to save Fast AutoFix');
  } finally {
    savingFastAutoFix.value = false;
  }
}

async function loadSettings() {
  loading.value = true;
  errorMsg.value = null;
  try {
    const res = await api.getRunnerSettings();
    syncDrafts(res.configs, res.detectedOllamaModels, res.runners, res.fastAutoFix);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('读取模型配置失败', 'Failed to load model settings');
  } finally {
    loading.value = false;
  }
}

function applyRunnerPreset(runnerId: string, preset: ProviderPreset) {
  const target = drafts[runnerId];
  if (!target) return;
  target.baseUrl = preset.baseUrl;
  target.model = preset.model;
  selectedPresets[runnerId] = preset;
}

async function handleTestConnection(cfg: RunnerConfigSummary) {
  const draft = drafts[cfg.runnerId];
  if (!draft) return;
  testingId.value = cfg.runnerId;
  delete testResults[cfg.runnerId];
  errorMsg.value = null;
  try {
    const { result } = await api.testRunnerConnection({
      runnerId: cfg.runnerId,
      apiKey: draft.apiKey.trim() || undefined,
      baseUrl: draft.baseUrl.trim() || null,
      model: draft.model.trim() || cfg.defaultModel,
    });
    testResults[cfg.runnerId] = result.ok
      ? { ok: true, summary: t(`✓ 连通正常（${result.vendor} · ${result.model} · 首包耗时 ${result.latencyMs}ms · 协议 ${result.protocol}）`, `✓ Connected (${result.vendor} · ${result.model} · ${result.latencyMs}ms · ${result.protocol})`) }
      : { ok: false, summary: t(`✕ 连接失败（${result.endpointUrl}）：${result.error ?? '未知错误'}`, `✕ Connection failed (${result.endpointUrl}): ${result.error ?? 'Unknown error'}`) };
  } catch (err) {
    testResults[cfg.runnerId] = { ok: false, summary: t(`✕ 测试请求异常：${err instanceof Error ? err.message : '未知错误'}`, `✕ Probe error: ${err instanceof Error ? err.message : 'Unknown error'}`) };
  } finally {
    testingId.value = null;
  }
}

async function handleSave(cfg: RunnerConfigSummary) {
  const draft = drafts[cfg.runnerId];
  if (!draft) return;
  savingId.value = cfg.runnerId;
  errorMsg.value = infoMsg.value = null;
  try {
    const res = await api.saveRunnerSetting({
      runnerId: cfg.runnerId,
      apiKey: draft.apiKey.trim() || undefined,
      baseUrl: draft.baseUrl.trim() || null,
      model: draft.model.trim() || cfg.defaultModel,
      enabled: draft.enabled,
    });
    syncDrafts(res.configs, res.detectedOllamaModels);
    emit('updated', res.runners, cfg.runnerId);
    infoMsg.value = t(`已保存「${cfg.name}」配置并即时生效（无需重启服务）`, `Saved "${translateRunnerName({ id: cfg.runnerId, name: cfg.name })}" — active immediately`);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('保存失败', 'Failed to save');
  } finally {
    savingId.value = null;
  }
}

async function handleClearOverride(cfg: RunnerConfigSummary) {
  savingId.value = cfg.runnerId;
  errorMsg.value = infoMsg.value = null;
  try {
    const res = await api.resetRunnerSetting(cfg.runnerId);
    syncDrafts(res.configs, res.detectedOllamaModels);
    emit('updated', res.runners);
    infoMsg.value = t(`已清除「${cfg.name}」在线配置，回退至环境变量默认值`, `Cleared UI override for "${translateRunnerName({ id: cfg.runnerId, name: cfg.name })}"`);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('重置失败', 'Failed to reset');
  } finally {
    savingId.value = null;
  }
}

async function handleProbeOllama() {
  probingOllama.value = true;
  errorMsg.value = infoMsg.value = null;
  try {
    const res = await api.probeOllama(drafts['api-ollama']?.baseUrl?.trim() || null);
    syncDrafts(res.configs, res.detectedOllamaModels);
    emit('updated', res.runners);
    if (res.probe.reachable) {
      if (res.probe.models[0] && drafts['api-ollama']) drafts['api-ollama'].model = res.probe.models[0];
      infoMsg.value = res.probe.models.length > 0
        ? t(`探测成功！发现 ${res.probe.models.length} 个本地模型：${res.probe.models.slice(0, 4).join(', ')}`, `Found ${res.probe.models.length} local model(s): ${res.probe.models.slice(0, 4).join(', ')}`)
        : t(`Ollama 服务在线 (${res.probe.baseUrl})，但尚未拉取模型（可执行 ollama pull qwen2.5-coder:14b）`, `Ollama online at ${res.probe.baseUrl}, no models pulled yet (run: ollama pull qwen2.5-coder:14b)`);
    } else {
      errorMsg.value = t(`未连接上 Ollama (${res.probe.baseUrl})：${res.probe.error ?? '请确认已运行 ollama serve'}`, `Cannot reach Ollama at ${res.probe.baseUrl}: ${res.probe.error ?? 'ensure ollama serve is running'}`);
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('探测 Ollama 失败', 'Ollama probe failed');
  } finally {
    probingOllama.value = false;
  }
}

let cleanupDismiss: (() => void) | null = null;
onMounted(() => { if (dialogRef.value) cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value); });
onBeforeUnmount(() => cleanupDismiss?.());
watch(() => props.open, (isOpen) => {
  const d = dialogRef.value;
  if (!d) return;
  if (isOpen) {
    if (!d.open) d.showModal();
    infoMsg.value = errorMsg.value = null;
    void loadSettings();
  } else if (d.open) d.close();
});
</script>

<template>
  <dialog ref="dialogRef" class="ff-modal" closedby="any" aria-labelledby="runner-settings-title" @close="dialogRef && (dialogRef.returnValue = ''); emit('close')">
    <div class="flex items-center justify-between px-6 pt-5 pb-4 ff-hairline-b">
      <div>
        <h1 id="runner-settings-title" class="text-lg font-semibold tracking-tight">{{ t('国内外大模型 API 与本地 Ollama 免重启配置', 'AI Model APIs & Local Ollama Configuration') }}</h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">{{ t('原生直连国内主流厂商（DeepSeek / 阿里云通义千问 / 字节豆包 / 智谱 GLM / Kimi / 硅基流动 / 混元）、海外官方 API 与免 Key 本地 Ollama', 'Connect DeepSeek, Qwen, Doubao, GLM, Kimi, OpenAI, Claude, Gemini, or keyless local Ollama without restarting.') }}</p>
      </div>
      <button type="button" :aria-label="t('关闭弹窗', 'Close modal')" class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10" @click="dialogRef?.close()">✕</button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-4">
      <div v-if="errorMsg" class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-700 dark:text-rose-300">{{ errorMsg }}</div>
      <div v-if="infoMsg" class="rounded-xl p-3 bg-emerald-500/15 text-xs text-emerald-700 dark:text-emerald-300">{{ infoMsg }}</div>
      <div v-if="loading" class="text-xs text-[var(--text-muted)] py-6 text-center">{{ t('加载模型配置中...', 'Loading model settings...') }}</div>

      <div v-if="!loading" class="surface-subtle rounded-2xl px-4 py-3 space-y-2.5" :class="fastAutoFix.enabled ? 'ring-1 ring-amber-500/25' : ''">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="text-sm font-semibold">{{ t('⚡ AutoFix 高速快修通道（分级模型路由）', '⚡ Fast AutoFix Channel (Tiered Routing)') }}</div>
            <p class="text-[11px] text-[var(--text-muted)] mt-0.5">{{ t('S4 静态编译/类型/安全头/残留日志等轻报错自动路由至高速模型秒级修复，复杂逻辑仍走主模型。', 'Routes deterministic S4 L1_STATIC/header/debug-trace fixes to a fast model; complex logic stays on the main runner.') }}</p>
          </div>
          <label class="inline-flex items-center gap-2 text-xs cursor-pointer shrink-0">
            <input v-model="fastAutoFix.enabled" type="checkbox" class="h-3.5 w-3.5" />
            <span class="font-medium">{{ t('启用快修路由', 'Enable') }}</span>
          </label>
        </div>
        <div v-if="fastAutoFix.enabled || savedFastAutoFixEnabled" class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end pt-1 ff-hairline-t">
          <div>
            <label for="fast-autofix-runner" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">{{ t('快修引擎', 'Fast Runner') }}</label>
            <select id="fast-autofix-runner" v-model="fastAutoFix.runnerId" class="ff-input text-xs">
              <option :value="null">{{ t('未指定（跟随主引擎）', 'Unset (use main)') }}</option>
              <option v-for="r in runnersList" :key="r.id" :value="r.id">{{ translateRunnerName(r) }}{{ r.available ? '' : t('（未就绪）', ' (offline)') }}</option>
            </select>
          </div>
          <div>
            <label for="fast-autofix-model" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">{{ t('指定模型 ID（可选）', 'Model ID (optional)') }}</label>
            <input id="fast-autofix-model" v-model="fastAutoFix.model" type="text" :placeholder="t('留空用默认，如 deepseek-chat / gpt-4.1-mini', 'e.g. deepseek-chat / gpt-4.1-mini')" class="ff-input text-xs font-mono" />
          </div>
          <div class="flex justify-end">
            <button type="button" :disabled="savingFastAutoFix" class="h-8 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="handleSaveFastAutoFix">{{ savingFastAutoFix ? t('保存中...', 'Saving...') : t('保存快修通道', 'Save Fast Route') }}</button>
          </div>
        </div>
      </div>

      <div v-for="cfg in configs" :key="cfg.runnerId" class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-sm font-semibold">{{ translateRunnerName({ id: cfg.runnerId, name: cfg.name }) }}</span>
            <span class="text-[11px] px-2 py-0.5 rounded-md font-medium" :class="cfg.available ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-slate-500/15 text-[var(--text-muted)]'">{{ cfg.available ? t('已就绪', 'Ready') : t('未配置', 'Unconfigured') }}</span>
            <span v-if="cfg.maskedKeyHint" class="text-[11px] font-mono text-[var(--text-muted)]">{{ t('当前密钥:', 'Key:') }} {{ cfg.maskedKeyHint }}</span>
          </div>
          <button v-if="cfg.runnerId === 'api-ollama'" type="button" :disabled="probingOllama" class="h-7 px-2.5 rounded-lg text-xs font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25" @click="handleProbeOllama">{{ probingOllama ? t('探测中...', 'Probing...') : t('探测本机 Ollama 模型', 'Probe Local Ollama') }}</button>
        </div>

        <div v-if="PRESETS_BY_RUNNER[cfg.runnerId]" class="space-y-1">
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <span class="text-[11px] text-[var(--text-muted)]">{{ t('一键切换厂商预设：', 'Provider presets:') }}</span>
            <button v-for="preset in PRESETS_BY_RUNNER[cfg.runnerId]" :key="preset.enLabel" type="button" class="h-6 px-2 rounded-md text-[11px] ring-1 ff-press" :class="drafts[cfg.runnerId]?.baseUrl === preset.baseUrl && drafts[cfg.runnerId]?.model === preset.model ? 'ff-btn-primary ring-transparent font-medium' : 'bg-[var(--surface)] ring-slate-500/20 hover:bg-slate-500/10'" @click="applyRunnerPreset(cfg.runnerId, preset)">{{ t(preset.zhLabel, preset.enLabel) }}</button>
          </div>
          <div v-if="selectedPresets[cfg.runnerId]?.zhHint" class="text-[11px] text-amber-700 dark:text-amber-300">{{ t(selectedPresets[cfg.runnerId]!.zhHint!, selectedPresets[cfg.runnerId]!.enHint!) }}</div>
        </div>

        <div v-if="drafts[cfg.runnerId]" class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div v-if="cfg.requiresApiKey">
            <label :for="`key-${cfg.runnerId}`" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">API Key {{ cfg.hasApiKey ? t('（留空保持原密钥不变）', '(leave blank to keep)') : '' }}</label>
            <input :id="`key-${cfg.runnerId}`" v-model="drafts[cfg.runnerId]!.apiKey" type="password" autocomplete="off" :placeholder="cfg.maskedKeyHint ?? 'sk-... / AIza...'" class="ff-input text-xs font-mono" />
          </div>
          <div :class="cfg.requiresApiKey ? '' : 'sm:col-span-2'">
            <label :for="`url-${cfg.runnerId}`" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">API Base URL{{ cfg.runnerId === 'api-ollama' ? t('（Docker 内连宿主机可用 http://host.docker.internal:11434/v1）', ' (Docker: http://host.docker.internal:11434/v1)') : '' }}</label>
            <input :id="`url-${cfg.runnerId}`" v-model="drafts[cfg.runnerId]!.baseUrl" type="url" :placeholder="cfg.defaultBaseUrl" class="ff-input text-xs font-mono" />
          </div>
          <div>
            <label :for="`model-${cfg.runnerId}`" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">{{ t('模型名称 (Model ID)', 'Model ID') }}</label>
            <select v-if="cfg.runnerId === 'api-ollama' && ollamaModels.length > 0" :id="`model-${cfg.runnerId}`" v-model="drafts[cfg.runnerId]!.model" class="ff-input text-xs font-mono"><option v-for="m in ollamaModels" :key="m" :value="m">{{ m }}</option></select>
            <input v-else :id="`model-${cfg.runnerId}`" v-model="drafts[cfg.runnerId]!.model" type="text" :placeholder="cfg.defaultModel" class="ff-input text-xs font-mono" />
          </div>
        </div>

        <div class="flex items-center justify-between gap-2 pt-1">
          <label class="inline-flex items-center gap-2 text-xs cursor-pointer"><input v-if="drafts[cfg.runnerId]" v-model="drafts[cfg.runnerId]!.enabled" type="checkbox" class="h-3.5 w-3.5" /><span class="text-[var(--text-muted)]">{{ t('启用该引擎', 'Enable engine') }}</span></label>
          <div class="flex flex-wrap items-center gap-2">
            <button v-if="cfg.source === 'web-ui'" type="button" :disabled="savingId === cfg.runnerId || testingId === cfg.runnerId" class="h-8 px-3 rounded-lg text-xs surface-card hover:bg-slate-500/10" @click="handleClearOverride(cfg)">{{ t('恢复默认', 'Reset') }}</button>
            <button type="button" :disabled="testingId === cfg.runnerId || savingId === cfg.runnerId" class="h-8 px-3 rounded-lg text-xs font-medium surface-card ring-1 ring-slate-500/20 hover:bg-slate-500/10 disabled:opacity-50" @click="handleTestConnection(cfg)">{{ testingId === cfg.runnerId ? t('正在握手测试...', 'Testing...') : t('测试连通性', 'Test') }}</button>
            <button type="button" :disabled="savingId === cfg.runnerId" class="h-8 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="handleSave(cfg)">{{ savingId === cfg.runnerId ? t('保存中...', 'Saving...') : cfg.runnerId === 'api-ollama' ? t('保存并启用本地模型', 'Save & Enable') : t('保存并立即启用', 'Save & Enable') }}</button>
          </div>
        </div>

        <div v-if="testResults[cfg.runnerId]" class="rounded-xl px-3 py-2 text-xs font-mono break-all" :class="testResults[cfg.runnerId]!.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'">{{ testResults[cfg.runnerId]!.summary }}</div>
      </div>
    </div>
  </dialog>
</template>
