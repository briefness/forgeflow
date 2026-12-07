<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  DesignMode,
  DesignReferenceKind,
  DesignUploadImageInput,
} from '../../../src/core/design-system.js';
import type { ProfileMeta } from '../../../src/core/profiles/types.js';
import type { RunnerInfo } from '../../../src/core/runners/types.js';
import type { SandboxMode } from '../../../src/core/sandbox.js';
import type { CreateProjectInput, DeployTarget, MobileTestTarget } from '../../../src/core/types.js';
import type { DeployTargetMeta, MobileTestTargetMeta } from '../lib/api.js';
import {
  attachAccessibleFormValidation,
  attachDialogLightDismissFallback,
} from '../lib/form-a11y.js';

const props = defineProps<{
  open: boolean;
  profiles: ProfileMeta[];
  runners: RunnerInfo[];
  mobileTestTargets: MobileTestTargetMeta[];
  deployTargets: DeployTargetMeta[];
  dockerAvailable: boolean;
  submitting: boolean;
}>();

const emit = defineEmits<{
  close: [];
  openRunnerSettings: [];
  submit: [payload: CreateProjectInput & { autoStart: boolean }];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const formRef = ref<HTMLFormElement | null>(null);

const name = ref('');
const requirement = ref('');
const requestedProfileId = ref('auto');
const runnerId = ref('builtin-sandbox');
const sandboxMode = ref<SandboxMode>('host');
const sandboxImage = ref('');
const designMode = ref<DesignMode>('auto');
const referenceKind = ref<DesignReferenceKind>('exact-mockup');
const designNotes = ref('');
const designTokensJson = ref('');
const designImages = ref<DesignUploadImageInput[]>([]);
const designUploadError = ref<string | null>(null);
const customTestCmd = ref('');
const customTypecheckCmd = ref('');
const customBuildCmd = ref('');
const webhookUrl = ref('');
const repoUrl = ref('');
const gitDeliveryMode = ref<'direct-push' | 'pull-request'>('direct-push');
const canaryEnabled = ref(false);
const freezeWindows = ref('');
const mobileTestTarget = ref<MobileTestTarget>('auto');
const mobileDeviceEndpoint = ref('');
const mobileStrictRealDevice = ref(false);
const deployTarget = ref<DeployTarget>('local-sandbox');
const deployEndpoint = ref('');
const appStartCommand = ref('');
const appHealthPath = ref('');
const maxRepairAttempts = ref(3);
const maxBudgetUsd = ref(5);
const requirePrdGate = ref(false);
const requireGate1 = ref(true);
const requireTestGate = ref(false);
const requireGate2 = ref(true);

const selectedMobileTargetMeta = computed(
  () => props.mobileTestTargets.find((t) => t.id === mobileTestTarget.value) ?? null
);
const selectedDeployTargetMeta = computed(
  () => props.deployTargets.find((t) => t.id === deployTarget.value) ?? null
);
const showMobileSection = computed(
  () => requestedProfileId.value === 'mobile-expo' || requestedProfileId.value === 'auto'
);

let cleanupValidation: (() => void) | null = null;
let cleanupDismiss: (() => void) | null = null;

onMounted(() => {
  if (formRef.value) {
    cleanupValidation = attachAccessibleFormValidation(formRef.value);
  }
  if (dialogRef.value) {
    cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value);
  }
});

onBeforeUnmount(() => {
  cleanupValidation?.();
  cleanupDismiss?.();
});

watch(
  () => props.open,
  (isOpen) => {
    const dialog = dialogRef.value;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }
);

function applyUnattendedPreset() {
  requirePrdGate.value = false;
  requireGate1.value = false;
  requireTestGate.value = false;
  requireGate2.value = false;
  if (props.dockerAvailable) {
    sandboxMode.value = 'docker';
  }
}

function handleDialogClose() {
  const dialog = dialogRef.value;
  if (dialog) {
    dialog.returnValue = '';
  }
  emit('close');
}

async function handleDesignFilesSelected(ev: Event) {
  designUploadError.value = null;
  const input = ev.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (files.length === 0) return;

  for (const file of files) {
    if (designImages.value.length >= 4) {
      designUploadError.value = '最多支持导入 4 张设计稿参考图';
      break;
    }
    if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
      designUploadError.value = `文件 ${file.name} 不受支持，仅支持 PNG / JPG / WebP 设计稿`;
      continue;
    }
    if (file.size > 4 * 1024 * 1024) {
      designUploadError.value = `文件 ${file.name} 超过 4MB 单张上限`;
      continue;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
    designImages.value.push({
      name: file.name,
      label: file.name.replace(/\.[a-z0-9]+$/i, ''),
      dataUrl,
    });
  }
  if (designImages.value.length > 0 && designMode.value === 'auto') {
    designMode.value = 'imported';
  }
}

function removeDesignImage(idx: number) {
  designImages.value.splice(idx, 1);
}

function handleSubmit() {
  const form = formRef.value;
  if (!form || !form.reportValidity()) return;
  const customCommands: Record<string, string> = {};
  if (customTestCmd.value.trim()) customCommands.test = customTestCmd.value.trim();
  if (customTypecheckCmd.value.trim()) customCommands.typecheck = customTypecheckCmd.value.trim();
  if (customBuildCmd.value.trim()) customCommands.build = customBuildCmd.value.trim();
  const hasDesignImport =
    designImages.value.length > 0 ||
    designNotes.value.trim().length > 0 ||
    designTokensJson.value.trim().length > 0;
  emit('submit', {
    name: name.value.trim(),
    requirement: requirement.value.trim(),
    requestedProfileId: requestedProfileId.value,
    runnerId: runnerId.value,
    sandboxMode: sandboxMode.value,
    sandboxImage: sandboxImage.value.trim() || null,
    customCommands: Object.keys(customCommands).length > 0 ? customCommands : null,
    designMode: designMode.value,
    designImport: hasDesignImport
      ? {
          designMode: designMode.value,
          referenceKind: referenceKind.value,
          designNotes: designNotes.value.trim() || null,
          designTokensJson: designTokensJson.value.trim() || null,
          images: [...designImages.value],
        }
      : null,
    webhookUrl: webhookUrl.value.trim() || null,
    repoUrl: repoUrl.value.trim() || null,
    gitDeliveryMode: gitDeliveryMode.value,
    canaryEnabled: canaryEnabled.value,
    freezeWindows: freezeWindows.value.trim() || null,
    mobileTestTarget: mobileTestTarget.value,
    mobileDeviceEndpoint: mobileDeviceEndpoint.value.trim() || null,
    mobileStrictRealDevice: mobileStrictRealDevice.value,
    deployTarget: deployTarget.value,
    deployEndpoint: deployEndpoint.value.trim() || null,
    appStartCommand: appStartCommand.value.trim() || null,
    appHealthPath: appHealthPath.value.trim() || null,
    maxRepairAttempts: maxRepairAttempts.value,
    maxBudgetUsd: maxBudgetUsd.value,
    requirePrdGate: requirePrdGate.value,
    requireGate1: requireGate1.value,
    requireTestGate: requireTestGate.value,
    requireGate2: requireGate2.value,
    autoStart: true,
  });
  name.value = '';
  requirement.value = '';
  designMode.value = 'auto';
  designNotes.value = '';
  designTokensJson.value = '';
  designImages.value = [];
  designUploadError.value = null;
  webhookUrl.value = '';
  repoUrl.value = '';
  mobileDeviceEndpoint.value = '';
  deployEndpoint.value = '';
  form.reset();
}
</script>

<template>
  <dialog
    ref="dialogRef"
    class="ff-modal"
    closedby="any"
    aria-labelledby="create-project-title"
    @close="handleDialogClose"
  >
    <div class="flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-500/15">
      <div>
        <h1 id="create-project-title" class="text-lg font-semibold tracking-tight">
          新建全自动研发项目
        </h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">
          支持人工卡点协作或云端无人值守模式，内置 6 层防死循环引擎、容器沙箱与 Webhook 告警
        </p>
      </div>
      <button
        type="button"
        aria-label="关闭弹窗"
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10 active:scale-[0.96] transition-[transform,background-color] duration-150"
        @click="dialogRef?.close()"
      >
        ✕
      </button>
    </div>

    <form
      ref="formRef"
      class="scroller overflow-y-auto px-6 py-5 space-y-5"
      @submit.prevent="handleSubmit"
    >
      <div>
        <label for="project-name" class="block text-sm font-medium mb-1">项目名称</label>
        <span id="project-name-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
          简短清晰的业务名称（2–40 字符），将自动生成隔离 Git 仓库目录
        </span>
        <input
          id="project-name"
          v-model="name"
          type="text"
          required
          minlength="2"
          maxlength="40"
          autofocus
          placeholder="例如：团队工单与知识库系统 / 健身习惯打卡 App"
          aria-describedby="project-name-hint"
          data-error="project-name-error"
          class="ff-input text-sm"
        />
        <div id="project-name-error" class="ff-error-msg">
          <span role="img" aria-label="错误">✕</span> 请输入 2 到 40 个字符的项目名称。
        </div>
      </div>

      <div>
        <label for="project-req" class="block text-sm font-medium mb-1">业务需求描述</label>
        <span id="project-req-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
          描述目标形态（网站 / 移动 App / 独立后端 API）、核心功能、数据存储与业务规则（至少 10 字）
        </span>
        <textarea
          id="project-req"
          v-model="requirement"
          rows="4"
          required
          minlength="10"
          placeholder="例如：做一个带数据库的客户反馈管理网站，支持提交工单、状态流转、审核日志记录，要求空标题和超长输入被后端拒绝并具备端到端自动测试。"
          aria-describedby="project-req-hint"
          data-error="project-req-error"
          class="ff-input text-sm resize-y"
        ></textarea>
        <div id="project-req-error" class="ff-error-msg">
          <span role="img" aria-label="错误">✕</span> 请提供至少 10 个字符的需求说明，便于架构 Agent 准确设计数据库与验收标准。
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label for="profile-select" class="block text-sm font-medium mb-1">技术栈 Profile</label>
          <select id="profile-select" v-model="requestedProfileId" class="ff-input text-xs">
            <option value="auto">智能自动匹配</option>
            <option v-for="p in profiles" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>
        </div>

        <div>
          <div class="flex items-center justify-between mb-1">
            <label for="runner-select" class="block text-sm font-medium">AI 执行引擎</label>
            <button
              type="button"
              class="text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
              @click="emit('openRunnerSettings')"
            >
              配置密钥 / Ollama
            </button>
          </div>
          <select id="runner-select" v-model="runnerId" class="ff-input text-xs">
            <option
              v-for="r in runners"
              :key="r.id"
              :value="r.id"
              :disabled="!r.available"
            >
              {{ r.name }} {{ r.available ? '· 就绪' : '· 未配置' }}
            </option>
          </select>
        </div>

        <div>
          <label for="sandbox-select" class="block text-sm font-medium mb-1">执行沙箱隔离</label>
          <select id="sandbox-select" v-model="sandboxMode" class="ff-input text-xs">
            <option value="host">宿主机隔离目录 (Host)</option>
            <option value="docker" :disabled="!dockerAvailable">
              Docker 容器断网沙箱 {{ dockerAvailable ? '· 就绪' : '· 未启动' }}
            </option>
          </select>
        </div>
      </div>

      <div class="rounded-2xl p-4 surface-subtle space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <label for="design-mode-select" class="block text-sm font-semibold">
              UI 设计策略 & 设计稿导入（可选）
            </label>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              新前端项目默认在 S2 自动生成可交互 HTML 原型供 Gate 1 拍板；存量旧仓库默认保持现有风格不重做设计稿；也支持直接导入 Figma/UI 截图。
            </p>
          </div>
          <select id="design-mode-select" v-model="designMode" class="ff-input text-xs sm:w-56">
            <option value="auto">智能自动（新项目出原型 / 旧项目保原风）</option>
            <option value="generate">强制生成新项目设计原型</option>
            <option value="preserve-existing">保持现有旧项目风格（不出新稿）</option>
            <option value="imported">使用导入的设计稿基线</option>
          </select>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label for="design-files-input" class="block text-xs font-medium mb-1">
              导入设计稿参考图（PNG / JPG / WebP，最多 4 张，每张 ≤ 4MB）
            </label>
            <input
              id="design-files-input"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              class="block w-full text-xs text-[var(--text-muted)] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-blue-500/15 file:text-blue-700 dark:file:text-blue-300 hover:file:bg-blue-500/25"
              @change="handleDesignFilesSelected"
            />
            <div v-if="designImages.length > 0" class="mt-2">
              <label for="design-ref-kind" class="block text-[11px] text-[var(--text-muted)] mb-1">
                参考图用途
              </label>
              <select id="design-ref-kind" v-model="referenceKind" class="ff-input text-xs">
                <option value="exact-mockup">精确设计稿（按图还原布局、组件与配色）</option>
                <option value="style-moodboard">风格情绪板（仅提取配色与气质，按新业务重构布局）</option>
              </select>
            </div>
            <p v-if="designUploadError" class="text-xs text-rose-600 dark:text-rose-400 mt-1">
              {{ designUploadError }}
            </p>
            <div v-if="designImages.length > 0" class="flex flex-wrap gap-2 mt-2">
              <div
                v-for="(img, idx) in designImages"
                :key="`${img.name}-${idx}`"
                class="relative group rounded-lg overflow-hidden ring-1 ring-slate-500/20 w-20 h-14 bg-slate-900/10"
              >
                <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-full object-cover" />
                <button
                  type="button"
                  aria-label="移除设计稿"
                  class="absolute top-0.5 right-0.5 h-5 w-5 rounded-full bg-slate-900/80 text-white text-[10px] leading-none flex items-center justify-center"
                  @click="removeDesignImage(idx)"
                >
                  ✕
                </button>
              </div>
            </div>
          </div>

          <div class="space-y-2">
            <div>
              <label for="design-notes-input" class="block text-xs font-medium mb-1">
                设计规范 / 风格补充（可选）
              </label>
              <textarea
                id="design-notes-input"
                v-model="designNotes"
                rows="2"
                placeholder="例如：精品咖啡温暖手作风，主色 #5C3A21，左侧目录树 + 右侧阅读区..."
                class="ff-input text-xs resize-y"
              ></textarea>
            </div>
            <div>
              <label for="design-tokens-input" class="block text-[11px] text-[var(--text-muted)] mb-1">
                粘贴 Figma W3C Design Tokens JSON 或 :root CSS 变量（可选）
              </label>
              <textarea
                id="design-tokens-input"
                v-model="designTokensJson"
                rows="2"
                placeholder='{"color":{"primary":{"$value":"#1B5E5A"}}} 或 :root { --primary: #1B5E5A; }'
                class="ff-input text-xs font-mono resize-y"
              ></textarea>
            </div>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="webhook-url" class="block text-sm font-medium mb-1">
            无人值守通知 Webhook（可选）
          </label>
          <span id="webhook-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
            支持飞书机器人 / Slack / 自定义 JSON Webhook
          </span>
          <input
            id="webhook-url"
            v-model="webhookUrl"
            type="url"
            placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
            aria-describedby="webhook-hint"
            data-error="webhook-error"
            class="ff-input text-xs font-mono"
          />
          <div id="webhook-error" class="ff-error-msg">
            <span role="img" aria-label="错误">✕</span> 请输入合法的 http(s) Webhook URL。
          </div>
        </div>

        <div>
          <label for="repo-url" class="block text-sm font-medium mb-1">
            导入已有 Git 仓库（可选）
          </label>
          <span id="repo-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
            留空从零新建；填写后将自动克隆并在生产发布后推送 Release Tag
          </span>
          <input
            id="repo-url"
            v-model="repoUrl"
            type="text"
            placeholder="https://github.com/org/repo.git 或 git@..."
            aria-describedby="repo-hint"
            class="ff-input text-xs font-mono"
          />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="app-start-cmd" class="block text-sm font-medium mb-1">
            自定义验收启动命令（可选，兼容公司已有仓库）
          </label>
          <span id="app-start-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
            留空自动识别内置模板；导入自定义技术栈仓库可填如 <code>npm run start</code>
          </span>
          <input
            id="app-start-cmd"
            v-model="appStartCommand"
            type="text"
            placeholder="npm run start 或 node server.js"
            aria-describedby="app-start-hint"
            class="ff-input text-xs font-mono"
          />
        </div>
        <div>
          <label for="app-health-path" class="block text-sm font-medium mb-1">
            验收健康探针路径（可选）
          </label>
          <span id="app-health-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
            S5 启动服务后等待就绪的 HTTP 路径，默认 <code>/api/health</code>
          </span>
          <input
            id="app-health-path"
            v-model="appHealthPath"
            type="text"
            placeholder="/api/health 或 /healthz"
            aria-describedby="app-health-hint"
            class="ff-input text-xs font-mono"
          />
        </div>
      </div>

      <div v-if="deployTargets.length > 0" class="surface-subtle rounded-2xl p-4 space-y-2.5">
        <div>
          <label for="deploy-target-select" class="block text-xs font-semibold mb-1">
            目标部署环境（Deploy Target，默认本地沙箱兜底）
          </label>
          <select id="deploy-target-select" v-model="deployTarget" class="ff-input text-xs">
            <option v-for="d in deployTargets" :key="d.id" :value="d.id">
              {{ d.label }}
            </option>
          </select>
          <p v-if="selectedDeployTargetMeta" class="text-[11px] text-[var(--text-muted)] mt-1">
            {{ selectedDeployTargetMeta.description }}
          </p>
        </div>
        <div v-if="selectedDeployTargetMeta?.needsEndpoint">
          <label for="deploy-endpoint-input" class="block text-xs font-medium mb-1">
            发布目标地址
          </label>
          <input
            id="deploy-endpoint-input"
            v-model="deployEndpoint"
            type="text"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            :placeholder="selectedDeployTargetMeta.endpointPlaceholder"
            class="ff-input text-xs font-mono"
          />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
          <div>
            <label for="git-delivery-mode" class="block text-xs font-medium mb-1">Git 远端交付方式</label>
            <select id="git-delivery-mode" v-model="gitDeliveryMode" class="ff-input text-xs">
              <option value="direct-push">直接推送 Release Tag</option>
              <option value="pull-request">隔离分支 + 自动提 GitHub PR（兼容 main 保护）</option>
            </select>
          </div>
          <label v-if="deployTarget === 'webhook-cd'" class="flex items-center gap-2 cursor-pointer pt-5">
            <input v-model="canaryEnabled" type="checkbox" class="h-4 w-4" />
            <span>启用金丝雀灰度发布（10% 观测 → 100% 全量 / 异常撤回）</span>
          </label>
        </div>
        <div class="pt-1">
          <label for="freeze-windows-input" class="block text-xs font-medium mb-1">
            发布冻结窗规则（可选，如周五晚与周末禁止普通上线，P0 事故热修自动破窗）
          </label>
          <input
            id="freeze-windows-input"
            v-model="freezeWindows"
            type="text"
            placeholder="Fri 17:00-23:59,Sat 00:00-23:59,Sun 00:00-23:59"
            class="ff-input text-xs font-mono"
          />
        </div>
      </div>

      <details class="surface-subtle rounded-2xl p-4 text-xs">
        <summary class="cursor-pointer font-semibold select-none">
          存量旧项目适配（可选：留空自动探测 Node / Python / Go / Rust / Java 原生命令，并启用 Diff-Only 增量门禁）
        </summary>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3">
          <div>
            <label for="custom-test-cmd" class="block font-medium mb-1">自定义测试命令（test）</label>
            <input
              id="custom-test-cmd"
              v-model="customTestCmd"
              type="text"
              placeholder="如 pnpm test / pytest / go test ./..."
              class="ff-input text-xs font-mono"
            />
          </div>
          <div>
            <label for="custom-typecheck-cmd" class="block font-medium mb-1">自定义类型/Lint 命令（typecheck）</label>
            <input
              id="custom-typecheck-cmd"
              v-model="customTypecheckCmd"
              type="text"
              placeholder="如 pnpm typecheck / go vet ./...（填 skip 跳过）"
              class="ff-input text-xs font-mono"
            />
          </div>
          <div>
            <label for="custom-build-cmd" class="block font-medium mb-1">自定义构建命令（build）</label>
            <input
              id="custom-build-cmd"
              v-model="customBuildCmd"
              type="text"
              placeholder="如 pnpm build / cargo build"
              class="ff-input text-xs font-mono"
            />
          </div>
          <div>
            <label for="sandbox-image-input" class="block font-medium mb-1">自定义 Docker 沙箱镜像（docker 模式）</label>
            <input
              id="sandbox-image-input"
              v-model="sandboxImage"
              type="text"
              placeholder="如 python:3.12-slim / golang:1.23-alpine"
              class="ff-input text-xs font-mono"
            />
          </div>
        </div>
      </details>

      <div v-if="showMobileSection && mobileTestTargets.length > 0" class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <label for="mobile-target-select" class="block text-xs font-semibold mb-1">
            移动端真机 / 真机池测试策略（仅移动 App 生效，默认自动兜底）
          </label>
          <select id="mobile-target-select" v-model="mobileTestTarget" class="ff-input text-xs">
            <option v-for="t in mobileTestTargets" :key="t.id" :value="t.id">
              {{ t.label }}
            </option>
          </select>
          <p v-if="selectedMobileTargetMeta" class="text-[11px] text-[var(--text-muted)] mt-1">
            {{ selectedMobileTargetMeta.description }}
          </p>
        </div>

        <div v-if="selectedMobileTargetMeta?.needsEndpoint || mobileTestTarget === 'auto'">
          <label for="mobile-endpoint-input" class="block text-xs font-medium mb-1">
            真机节点 / 真机池地址（{{ mobileTestTarget === 'auto' ? '可选，留空按本机 USB → ReDroid → 云端契约兜底' : '必填或通过环境变量配置' }}）
          </label>
          <input
            id="mobile-endpoint-input"
            v-model="mobileDeviceEndpoint"
            type="text"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            :placeholder="selectedMobileTargetMeta?.endpointPlaceholder ?? '192.168.1.50:5555 或 http://192.168.1.60:4723'"
            class="ff-input text-xs font-mono"
          />
        </div>

        <label v-if="mobileTestTarget !== 'contract-only'" class="flex items-start gap-2 cursor-pointer text-xs">
          <input v-model="mobileStrictRealDevice" type="checkbox" class="mt-0.5 h-4 w-4" />
          <span>
            <span class="font-medium block">强制真机门禁（关闭自动兜底）</span>
            <span class="text-[11px] text-[var(--text-muted)]">开启后若所选真机/云真机池不在线则直接阻断上线；默认关闭以保证云端无人值守不卡死</span>
          </span>
        </label>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-500/15">
          <span class="text-xs font-semibold">防死循环、预算与人工卡点策略</span>
          <button
            type="button"
            class="h-8 px-3 rounded-lg text-xs font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25 active:scale-[0.96] transition-[transform,background-color]"
            @click="applyUnattendedPreset"
          >
            一键切换云端无人值守模式
          </button>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div class="flex items-center justify-between gap-2">
            <div>
              <div class="text-sm font-medium">自动修复上限</div>
              <div class="text-xs text-[var(--text-muted)]">另有同错/振荡提前熔断</div>
            </div>
            <div class="flex items-center gap-1.5">
              <input
                v-model.number="maxRepairAttempts"
                type="number"
                min="1"
                max="8"
                aria-label="最大自动修复轮次"
                class="ff-input !w-16 text-center tabular-nums text-sm"
              />
              <span class="text-xs text-[var(--text-muted)]">轮</span>
            </div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div>
              <div class="text-sm font-medium">单次预算熔断</div>
              <div class="text-xs text-[var(--text-muted)]">超出估算费用即暂停</div>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-xs text-[var(--text-muted)]">$</span>
              <input
                v-model.number="maxBudgetUsd"
                type="number"
                min="0.5"
                max="200"
                step="0.5"
                aria-label="最大预算美元"
                class="ff-input !w-20 text-center tabular-nums text-sm"
              />
            </div>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-500/15">
          <label class="flex items-start gap-2.5 cursor-pointer text-sm">
            <input v-model="requireGate1" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
              <span class="font-medium block">卡点 1：架构与 UI 设计稿确认（推荐）</span>
              <span class="text-xs text-[var(--text-muted)]">S2 产出表结构、交互原型与 Figma 稿后暂停审阅</span>
            </span>
          </label>
          <label class="flex items-start gap-2.5 cursor-pointer text-sm">
            <input v-model="requireGate2" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
              <span class="font-medium block">卡点 2：预发验收与上线放行（推荐）</span>
              <span class="text-xs text-[var(--text-muted)]">S5 四维验证通过后人工试玩确认再发布生产</span>
            </span>
          </label>
          <label class="flex items-start gap-2.5 cursor-pointer text-sm">
            <input v-model="requirePrdGate" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
              <span class="font-medium block">卡点 0：S1 需求边界与选型确认（可选）</span>
              <span class="text-xs text-[var(--text-muted)]">适合复杂/模糊需求，先拍板 PRD 再生成架构与设计</span>
            </span>
          </label>
          <label class="flex items-start gap-2.5 cursor-pointer text-sm">
            <input v-model="requireTestGate" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
              <span class="font-medium block">卡点 1.5：S3 锁定验收测试确认（可选）</span>
              <span class="text-xs text-[var(--text-muted)]">在 S4 大规模编码前确认切片与 SHA-256 验收测试锁</span>
            </span>
          </label>
        </div>
        <p class="text-[11px] text-[var(--text-muted)]">
          注：即使开启无人值守，遇到破坏性删表 SQL（<code>DROP / TRUNCATE</code>）、超预算、发布冻结窗或死循环仍会自动熔断保护。
        </p>
      </div>

      <div class="flex items-center justify-end gap-2.5 pt-2">
        <button
          type="button"
          class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:opacity-90 active:scale-[0.96] transition-[transform,opacity] duration-150"
          @click="dialogRef?.close()"
        >
          取消
        </button>
        <button
          type="submit"
          :disabled="submitting"
          class="h-10 px-5 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color] duration-150"
        >
          {{ submitting ? '入队启动中...' : '创建并进入调度队列' }}
        </button>
      </div>
    </form>
  </dialog>
</template>
