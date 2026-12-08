<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { RunnerConfigSummary, RunnerInfo } from '../../../src/core/runners/types.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  updated: [runners: RunnerInfo[], savedRunnerId?: string];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const configs = ref<RunnerConfigSummary[]>([]);
const ollamaModels = ref<string[]>([]);
const loading = ref(false);
const savingId = ref<string | null>(null);
const testingId = ref<string | null>(null);
const probingOllama = ref(false);
const errorMsg = ref<string | null>(null);
const infoMsg = ref<string | null>(null);
const testResults = reactive<
  Record<
    string,
    {
      ok: boolean;
      summary: string;
    }
  >
>({});

const drafts = reactive<
  Record<
    string,
    {
      apiKey: string;
      baseUrl: string;
      model: string;
      enabled: boolean;
    }
  >
>({});

interface ProviderPreset {
  label: string;
  baseUrl: string;
  model: string;
  hint?: string;
}

const PRESETS_BY_RUNNER: Readonly<Record<string, readonly ProviderPreset[]>> = {
  'api-deepseek': [
    {
      label: 'DeepSeek-V3 官方 (deepseek-chat)',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    },
    {
      label: 'DeepSeek-R1 深度推理 (deepseek-reasoner)',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-reasoner',
    },
    {
      label: '硅基流动 · DeepSeek-V3',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V3',
    },
    {
      label: '硅基流动 · Qwen2.5-Coder-32B',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'Qwen/Qwen2.5-Coder-32B-Instruct',
    },
  ],
  'api-cn': [
    {
      label: '火山方舟 · Agent Plan 套餐 (ark-code-latest)',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
      model: 'ark-code-latest',
      hint: '已匹配火山 Agent Plan 专属免按量计费端点（亦兼容 /api/plan Anthropic 协议地址）',
    },
    {
      label: '火山方舟 · Coding Plan 套餐',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
      model: 'ark-code-latest',
      hint: '火山 Coding Plan 专属端点（模型固定填 ark-code-latest 或你在控制台选定的模型）',
    },
    {
      label: '阿里云百炼 · 通义千问 Plus',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus',
    },
    {
      label: '阿里云百炼 · Coding Plan 套餐',
      baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
      model: 'qwen3-coder-plus',
    },
    {
      label: '智谱 GLM · Coding Plan 套餐',
      baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
      model: 'glm-4.7',
    },
    {
      label: '智谱清言 · GLM-4.7 标准版',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4.7',
    },
    {
      label: '月之暗面 · Kimi',
      baseUrl: 'https://api.moonshot.cn/v1',
      model: 'kimi-k3.1-pro',
    },
    {
      label: '火山方舟 · 豆包按量版',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-0-pro',
      hint: '注意：若购买了 Agent/Coding 套餐请选上方套餐端点，避免 /api/v3 产生按量计费',
    },
    {
      label: '腾讯混元',
      baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
      model: 'hunyuan-turbos-latest',
    },
  ],
  'api-openai': [
    { label: 'OpenAI 官方 (gpt-4.1)', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' },
    {
      label: 'OpenRouter 全球聚合',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'anthropic/claude-sonnet-4',
    },
  ],
};

const presetHints = reactive<Record<string, string>>({});

let cleanupDismiss: (() => void) | null = null;

function syncDrafts(list: RunnerConfigSummary[]) {
  configs.value = list;
  for (const cfg of list) {
    drafts[cfg.runnerId] = {
      apiKey: '',
      baseUrl: cfg.baseUrl ?? cfg.defaultBaseUrl,
      model: cfg.model || cfg.defaultModel,
      enabled: cfg.enabled,
    };
  }
}

async function loadSettings() {
  loading.value = true;
  errorMsg.value = null;
  try {
    const res = await api.getRunnerSettings();
    syncDrafts(res.configs);
    ollamaModels.value = res.detectedOllamaModels;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '读取模型配置失败';
  } finally {
    loading.value = false;
  }
}

function applyRunnerPreset(runnerId: string, preset: ProviderPreset) {
  const target = drafts[runnerId];
  if (!target) return;
  target.baseUrl = preset.baseUrl;
  target.model = preset.model;
  presetHints[runnerId] = preset.hint ?? '';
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
    if (result.ok) {
      testResults[cfg.runnerId] = {
        ok: true,
        summary: `✓ 连通正常（${result.vendor} · ${result.model} · 首包耗时 ${result.latencyMs}ms · 协议 ${result.protocol}）`,
      };
    } else {
      testResults[cfg.runnerId] = {
        ok: false,
        summary: `✕ 连接失败（${result.endpointUrl}）：${result.error ?? '未知错误'}`,
      };
    }
  } catch (err) {
    testResults[cfg.runnerId] = {
      ok: false,
      summary: `✕ 测试请求异常：${err instanceof Error ? err.message : '未知错误'}`,
    };
  } finally {
    testingId.value = null;
  }
}

async function handleSave(cfg: RunnerConfigSummary) {
  const draft = drafts[cfg.runnerId];
  if (!draft) return;
  savingId.value = cfg.runnerId;
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    const res = await api.saveRunnerSetting({
      runnerId: cfg.runnerId,
      apiKey: draft.apiKey.trim() || undefined,
      baseUrl: draft.baseUrl.trim() || null,
      model: draft.model.trim() || cfg.defaultModel,
      enabled: draft.enabled,
    });
    syncDrafts(res.configs);
    ollamaModels.value = res.detectedOllamaModels;
    emit('updated', res.runners, cfg.runnerId);
    infoMsg.value = `已保存「${cfg.name}」配置并即时生效（无需重启服务）`;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '保存失败';
  } finally {
    savingId.value = null;
  }
}

async function handleClearOverride(cfg: RunnerConfigSummary) {
  savingId.value = cfg.runnerId;
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    const res = await api.resetRunnerSetting(cfg.runnerId);
    syncDrafts(res.configs);
    ollamaModels.value = res.detectedOllamaModels;
    emit('updated', res.runners);
    infoMsg.value = `已清除「${cfg.name}」在线配置，回退至环境变量默认值`;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '重置失败';
  } finally {
    savingId.value = null;
  }
}

async function handleProbeOllama() {
  probingOllama.value = true;
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    const customBase = drafts['api-ollama']?.baseUrl?.trim() || null;
    const res = await api.probeOllama(customBase);
    syncDrafts(res.configs);
    ollamaModels.value = res.detectedOllamaModels;
    emit('updated', res.runners);
    if (res.probe.reachable) {
      if (res.probe.models[0] && drafts['api-ollama']) {
        drafts['api-ollama'].model = res.probe.models[0];
      }
      infoMsg.value =
        res.probe.models.length > 0
          ? `探测成功！发现 ${res.probe.models.length} 个本地模型：${res.probe.models.slice(0, 4).join(', ')}`
          : `Ollama 服务在线 (${res.probe.baseUrl})，但尚未拉取模型（可执行 ollama pull qwen2.5-coder:14b）`;
    } else {
      errorMsg.value = `未连接上 Ollama (${res.probe.baseUrl})：${res.probe.error ?? '请确认已运行 ollama serve'}`;
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '探测 Ollama 失败';
  } finally {
    probingOllama.value = false;
  }
}

function handleClose() {
  if (dialogRef.value) dialogRef.value.returnValue = '';
  emit('close');
}

onMounted(() => {
  if (dialogRef.value) {
    cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value);
  }
});

onBeforeUnmount(() => {
  cleanupDismiss?.();
});

watch(
  () => props.open,
  (isOpen) => {
    const dialog = dialogRef.value;
    if (!dialog) return;
    if (isOpen) {
      if (!dialog.open) dialog.showModal();
      infoMsg.value = null;
      errorMsg.value = null;
      void loadSettings();
    } else if (dialog.open) {
      dialog.close();
    }
  }
);
</script>

<template>
  <dialog
    ref="dialogRef"
    class="ff-modal"
    closedby="any"
    aria-labelledby="runner-settings-title"
    @close="handleClose"
  >
    <div class="flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-500/15">
      <div>
        <h1 id="runner-settings-title" class="text-lg font-semibold tracking-tight">
          国内外大模型 API 与本地 Ollama 免重启配置
        </h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">
          原生直连国内主流厂商（DeepSeek / 阿里云通义千问 / 字节豆包 / 智谱 GLM / Kimi / 硅基流动 / 混元）、海外官方 API 与免 Key 本地 Ollama
        </p>
      </div>
      <button
        type="button"
        aria-label="关闭弹窗"
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10"
        @click="dialogRef?.close()"
      >
        ✕
      </button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-4">
      <div
        v-if="errorMsg"
        class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-700 dark:text-rose-300"
      >
        {{ errorMsg }}
      </div>
      <div
        v-if="infoMsg"
        class="rounded-xl p-3 bg-emerald-500/15 text-xs text-emerald-700 dark:text-emerald-300"
      >
        {{ infoMsg }}
      </div>

      <div v-if="loading" class="text-xs text-[var(--text-muted)] py-6 text-center">
        加载模型配置中...
      </div>

      <div
        v-for="cfg in configs"
        :key="cfg.runnerId"
        class="surface-subtle rounded-2xl p-4 space-y-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-sm font-semibold">{{ cfg.name }}</span>
            <span
              class="text-[11px] px-2 py-0.5 rounded-md font-medium"
              :class="
                cfg.available
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-500/15 text-[var(--text-muted)]'
              "
            >
              {{ cfg.available ? '已就绪' : '未配置' }}
            </span>
            <span v-if="cfg.maskedKeyHint" class="text-[11px] font-mono text-[var(--text-muted)]">
              当前密钥: {{ cfg.maskedKeyHint }}
            </span>
          </div>

          <div v-if="cfg.runnerId === 'api-ollama'" class="flex items-center gap-1.5">
            <button
              type="button"
              :disabled="probingOllama"
              class="h-7 px-2.5 rounded-lg text-xs font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25"
              @click="handleProbeOllama"
            >
              {{ probingOllama ? '探测中...' : '探测本机 Ollama 模型' }}
            </button>
          </div>
        </div>

        <!-- Quick Presets for Domestic & OpenAI-compatible providers -->
        <div v-if="PRESETS_BY_RUNNER[cfg.runnerId]" class="space-y-1">
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <span class="text-[11px] text-[var(--text-muted)]">一键切换厂商预设：</span>
            <button
              v-for="preset in PRESETS_BY_RUNNER[cfg.runnerId]"
              :key="preset.label"
              type="button"
              class="h-6 px-2 rounded-md text-[11px] ring-1 transition"
              :class="
                drafts[cfg.runnerId]?.baseUrl === preset.baseUrl &&
                drafts[cfg.runnerId]?.model === preset.model
                  ? 'bg-blue-600 text-white ring-blue-600 font-medium'
                  : 'bg-[var(--surface)] ring-slate-500/20 hover:bg-slate-500/10'
              "
              @click="applyRunnerPreset(cfg.runnerId, preset)"
            >
              {{ preset.label }}
            </button>
          </div>
          <div v-if="presetHints[cfg.runnerId]" class="text-[11px] text-amber-700 dark:text-amber-300">
            {{ presetHints[cfg.runnerId] }}
          </div>
        </div>

        <div v-if="drafts[cfg.runnerId]" class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div v-if="cfg.requiresApiKey">
            <label :for="`key-${cfg.runnerId}`" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">
              API Key {{ cfg.hasApiKey ? '（留空保持原密钥不变）' : '' }}
            </label>
            <input
              :id="`key-${cfg.runnerId}`"
              v-model="drafts[cfg.runnerId]!.apiKey"
              type="password"
              autocomplete="off"
              :placeholder="cfg.maskedKeyHint ?? 'sk-... / AIza...'"
              class="ff-input text-xs font-mono"
            />
          </div>

          <div :class="cfg.requiresApiKey ? '' : 'sm:col-span-2'">
            <label :for="`url-${cfg.runnerId}`" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">
              API Base URL{{ cfg.runnerId === 'api-ollama' ? '（Docker 内连宿主机可用 http://host.docker.internal:11434/v1）' : '' }}
            </label>
            <input
              :id="`url-${cfg.runnerId}`"
              v-model="drafts[cfg.runnerId]!.baseUrl"
              type="url"
              :placeholder="cfg.defaultBaseUrl"
              class="ff-input text-xs font-mono"
            />
          </div>

          <div>
            <label :for="`model-${cfg.runnerId}`" class="block text-[11px] font-medium mb-1 text-[var(--text-muted)]">
              模型名称 (Model ID)
            </label>
            <select
              v-if="cfg.runnerId === 'api-ollama' && ollamaModels.length > 0"
              :id="`model-${cfg.runnerId}`"
              v-model="drafts[cfg.runnerId]!.model"
              class="ff-input text-xs font-mono"
            >
              <option v-for="m in ollamaModels" :key="m" :value="m">{{ m }}</option>
            </select>
            <input
              v-else
              :id="`model-${cfg.runnerId}`"
              v-model="drafts[cfg.runnerId]!.model"
              type="text"
              :placeholder="cfg.defaultModel"
              class="ff-input text-xs font-mono"
            />
          </div>
        </div>

        <div class="flex items-center justify-between gap-2 pt-1">
          <label class="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              v-if="drafts[cfg.runnerId]"
              v-model="drafts[cfg.runnerId]!.enabled"
              type="checkbox"
              class="h-3.5 w-3.5"
            />
            <span class="text-[var(--text-muted)]">启用该引擎</span>
          </label>

          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="cfg.source === 'web-ui'"
              type="button"
              :disabled="savingId === cfg.runnerId || testingId === cfg.runnerId"
              class="h-8 px-3 rounded-lg text-xs surface-card hover:bg-slate-500/10"
              @click="handleClearOverride(cfg)"
            >
              恢复默认
            </button>
            <button
              type="button"
              :disabled="testingId === cfg.runnerId || savingId === cfg.runnerId"
              class="h-8 px-3 rounded-lg text-xs font-medium surface-card ring-1 ring-slate-500/20 hover:bg-slate-500/10 disabled:opacity-50"
              @click="handleTestConnection(cfg)"
            >
              {{ testingId === cfg.runnerId ? '正在握手测试...' : '测试连通性' }}
            </button>
            <button
              type="button"
              :disabled="savingId === cfg.runnerId"
              class="h-8 px-3.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50"
              @click="handleSave(cfg)"
            >
              {{ savingId === cfg.runnerId ? '保存中...' : cfg.runnerId === 'api-ollama' ? '保存并启用本地模型' : '保存并立即启用' }}
            </button>
          </div>
        </div>

        <div
          v-if="testResults[cfg.runnerId]"
          class="rounded-xl px-3 py-2 text-xs font-mono break-all"
          :class="
            testResults[cfg.runnerId]!.ok
              ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
          "
        >
          {{ testResults[cfg.runnerId]!.summary }}
        </div>
      </div>
    </div>
  </dialog>
</template>
