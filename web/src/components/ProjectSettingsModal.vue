<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  DesignMode,
  DesignReferenceKind,
  DesignUploadImageInput,
} from '../../../src/core/design-system.js';
import type { RunnerInfo } from '../../../src/core/runners/types.js';
import type { SandboxMode } from '../../../src/core/sandbox.js';
import type { DeployTarget, MobileTestTarget, ProjectRecord, StackPreferences, TargetType, UpdateProjectInput } from '../../../src/core/types.js';
import type { DeployTargetMeta, MobileTestTargetMeta } from '../lib/api.js';
import {
  attachAccessibleFormValidation,
  attachDialogLightDismissFallback,
} from '../lib/form-a11y.js';
import DynamicStackPicker from './DynamicStackPicker.vue';

const props = defineProps<{
  open: boolean;
  project: ProjectRecord | null;
  runners: RunnerInfo[];
  mobileTestTargets: MobileTestTargetMeta[];
  deployTargets: DeployTargetMeta[];
  dockerAvailable: boolean;
  saving: boolean;
}>();

const emit = defineEmits<{
  close: [];
  save: [patch: UpdateProjectInput];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const formRef = ref<HTMLFormElement | null>(null);

const name = ref('');
const stackPreferences = ref<StackPreferences | null>(null);
const runnerId = ref('builtin-sandbox');
const sandboxMode = ref<SandboxMode>('host');
const sandboxImage = ref('');
const designMode = ref<DesignMode>('auto');
const referenceKind = ref<DesignReferenceKind>('exact-mockup');
const designNotes = ref('');
const designImages = ref<DesignUploadImageInput[]>([]);
const clearExistingDesignImages = ref(false);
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
const productionUrl = ref('');
const autoRollbackOnIncident = ref(true);
const autoHotfixOnIncident = ref(false);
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
const projectTargetType = computed<TargetType>(() => {
  const pid = props.project?.resolvedProfileId ?? props.project?.requestedProfileId ?? 'web-fullstack';
  if (pid === 'mobile-expo') return 'mobile';
  if (pid === 'api-service') return 'api';
  return 'web';
});

let cleanupValidation: (() => void) | null = null;
let cleanupDismiss: (() => void) | null = null;

function syncFromProject(p: ProjectRecord | null) {
  if (!p) return;
  name.value = p.name;
  stackPreferences.value = p.stackPreferences ? { ...p.stackPreferences } : null;
  runnerId.value = p.runnerId;
  sandboxMode.value = p.sandboxMode;
  sandboxImage.value = p.sandboxImage ?? '';
  designMode.value = p.designMode ?? 'auto';
  designNotes.value = '';
  designImages.value = [];
  clearExistingDesignImages.value = false;
  designUploadError.value = null;
  customTestCmd.value = p.customCommands?.test ?? '';
  customTypecheckCmd.value = p.customCommands?.typecheck ?? '';
  customBuildCmd.value = p.customCommands?.build ?? '';
  webhookUrl.value = p.webhookUrl ?? '';
  repoUrl.value = p.repoUrl ?? '';
  gitDeliveryMode.value = p.gitDeliveryMode ?? 'direct-push';
  canaryEnabled.value = Boolean(p.canaryEnabled);
  freezeWindows.value = p.freezeWindows ?? '';
  mobileTestTarget.value = p.mobileTestTarget ?? 'auto';
  mobileDeviceEndpoint.value = p.mobileDeviceEndpoint ?? '';
  mobileStrictRealDevice.value = Boolean(p.mobileStrictRealDevice);
  deployTarget.value = p.deployTarget ?? 'local-sandbox';
  deployEndpoint.value = p.deployEndpoint ?? '';
  appStartCommand.value = p.appStartCommand ?? '';
  appHealthPath.value = p.appHealthPath ?? '';
  productionUrl.value = p.productionUrl ?? '';
  autoRollbackOnIncident.value = p.autoRollbackOnIncident ?? true;
  autoHotfixOnIncident.value = Boolean(p.autoHotfixOnIncident);
  maxRepairAttempts.value = p.maxRepairAttempts;
  maxBudgetUsd.value = p.maxBudgetUsd;
  requirePrdGate.value = Boolean(p.requirePrdGate);
  requireGate1.value = p.requireGate1;
  requireTestGate.value = Boolean(p.requireTestGate);
  requireGate2.value = p.requireGate2;
}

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
      syncFromProject(props.project);
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }
);

function handleClose() {
  if (dialogRef.value) dialogRef.value.returnValue = '';
  emit('close');
}

async function handleDesignFilesSelected(ev: Event) {
  designUploadError.value = null;
  const input = ev.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  for (const file of files) {
    if (designImages.value.length >= 4) {
      designUploadError.value = '最多支持导入 4 张设计稿参考图';
      break;
    }
    if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
      designUploadError.value = `文件 ${file.name} 不受支持，仅支持 PNG / JPG / WebP`;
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
  const hasDesignUpdate =
    designImages.value.length > 0 ||
    designNotes.value.trim().length > 0 ||
    clearExistingDesignImages.value;
  emit('save', {
    name: name.value.trim(),
    stackPreferences: stackPreferences.value,
    runnerId: runnerId.value,
    sandboxMode: sandboxMode.value,
    sandboxImage: sandboxImage.value.trim() || null,
    customCommands: Object.keys(customCommands).length > 0 ? customCommands : null,
    designMode: designMode.value,
    designImport: hasDesignUpdate
      ? {
          designMode: designMode.value,
          referenceKind: referenceKind.value,
          designNotes: designNotes.value.trim() || undefined,
          images: [...designImages.value],
          clearExistingImages: clearExistingDesignImages.value,
        }
      : undefined,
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
    productionUrl: productionUrl.value.trim() || null,
    autoRollbackOnIncident: autoRollbackOnIncident.value,
    autoHotfixOnIncident: autoHotfixOnIncident.value,
    maxRepairAttempts: maxRepairAttempts.value,
    maxBudgetUsd: maxBudgetUsd.value,
    requirePrdGate: requirePrdGate.value,
    requireGate1: requireGate1.value,
    requireTestGate: requireTestGate.value,
    requireGate2: requireGate2.value,
  });
}
</script>

<template>
  <dialog
    ref="dialogRef"
    class="ff-modal"
    closedby="any"
    aria-labelledby="project-settings-title"
    @close="handleClose"
  >
    <div class="flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-500/15">
      <div>
        <h1 id="project-settings-title" class="text-lg font-semibold tracking-tight">
          项目运行配置与策略
        </h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">
          调整执行引擎、容器沙箱、Git 远程仓库、Webhook 告警与预算/卡点护栏，下一次运行即时生效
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
      class="scroller overflow-y-auto px-6 py-5 space-y-4"
      @submit.prevent="handleSubmit"
    >
      <div>
        <label for="edit-project-name" class="block text-sm font-medium mb-1">项目名称</label>
        <input
          id="edit-project-name"
          v-model="name"
          type="text"
          required
          minlength="2"
          maxlength="40"
          class="ff-input text-sm"
        />
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="edit-runner" class="block text-sm font-medium mb-1">AI 执行引擎</label>
          <select id="edit-runner" v-model="runnerId" class="ff-input text-xs">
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
          <label for="edit-sandbox" class="block text-sm font-medium mb-1">执行沙箱隔离</label>
          <select id="edit-sandbox" v-model="sandboxMode" class="ff-input text-xs">
            <option value="host">宿主机隔离目录 (Host)</option>
            <option value="docker" :disabled="!dockerAvailable">
              Docker 容器断网沙箱 {{ dockerAvailable ? '· 就绪' : '· 未启动' }}
            </option>
          </select>
        </div>
      </div>

      <DynamicStackPicker
        v-model="stackPreferences"
        :requirement="project?.requirement ?? ''"
        :target-type="projectTargetType"
        id-prefix="edit-stack"
      />

      <div class="rounded-2xl p-3.5 surface-subtle space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label for="edit-design-mode" class="text-xs font-semibold">
            UI 设计策略 & 设计稿导入（新/旧项目通用）
          </label>
          <select id="edit-design-mode" v-model="designMode" class="ff-input text-xs sm:w-56">
            <option value="auto">智能自动（新项目出原型 / 旧项目保原风）</option>
            <option value="generate">新项目生成交互原型</option>
            <option value="preserve-existing">旧项目保持现有风格</option>
            <option value="imported">使用导入的设计稿基线</option>
          </select>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label for="edit-design-files" class="block text-[11px] text-[var(--text-muted)] mb-1">
              追加 / 替换设计稿参考图（PNG / JPG / WebP，≤ 4MB）
            </label>
            <input
              id="edit-design-files"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              class="block w-full text-xs text-[var(--text-muted)] file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-blue-500/15 file:text-blue-700 dark:file:text-blue-300"
              @change="handleDesignFilesSelected"
            />
            <select v-if="designImages.length > 0" v-model="referenceKind" class="ff-input text-xs mt-1.5">
              <option value="exact-mockup">精确设计稿（按图还原布局）</option>
              <option value="style-moodboard">风格情绪板（仅提取配色与气质）</option>
            </select>
            <label class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] mt-1.5 cursor-pointer">
              <input v-model="clearExistingDesignImages" type="checkbox" class="rounded" />
              保存时清空之前导入的设计稿图片
            </label>
            <p v-if="designUploadError" class="text-xs text-rose-600 dark:text-rose-400 mt-1">
              {{ designUploadError }}
            </p>
            <div v-if="designImages.length > 0" class="flex flex-wrap gap-1.5 mt-1.5">
              <div
                v-for="(img, idx) in designImages"
                :key="`${img.name}-${idx}`"
                class="relative rounded-lg overflow-hidden ring-1 ring-slate-500/20 w-16 h-12"
              >
                <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-full object-cover" />
                <button
                  type="button"
                  aria-label="移除设计稿"
                  class="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-slate-900/80 text-white text-[9px] flex items-center justify-center"
                  @click="removeDesignImage(idx)"
                >
                  ✕
                </button>
              </div>
            </div>
          </div>

          <div>
            <label for="edit-design-notes" class="block text-[11px] text-[var(--text-muted)] mb-1">
              更新设计规范 / 风格补充（留空则保持原说明）
            </label>
            <textarea
              id="edit-design-notes"
              v-model="designNotes"
              rows="2"
              placeholder="例如：按新导入的 Figma 首页稿还原顶部导航与双栏布局"
              class="ff-input text-xs resize-y"
            ></textarea>
          </div>
        </div>
      </div>

      <div>
        <label for="edit-repo" class="block text-sm font-medium mb-1">远程 Git 仓库地址</label>
        <input
          id="edit-repo"
          v-model="repoUrl"
          type="text"
          placeholder="https://github.com/org/repo.git 或 git@..."
          class="ff-input text-xs font-mono"
        />
      </div>

      <div>
        <label for="edit-webhook" class="block text-sm font-medium mb-1">Webhook 通知地址</label>
        <input
          id="edit-webhook"
          v-model="webhookUrl"
          type="url"
          placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
          class="ff-input text-xs font-mono"
        />
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="edit-start-cmd" class="block text-sm font-medium mb-1">自定义验收启动命令（可选）</label>
          <input
            id="edit-start-cmd"
            v-model="appStartCommand"
            type="text"
            placeholder="npm run start 或 node server.js"
            class="ff-input text-xs font-mono"
          />
        </div>
        <div>
          <label for="edit-health-path" class="block text-sm font-medium mb-1">验收健康探针路径（可选）</label>
          <input
            id="edit-health-path"
            v-model="appHealthPath"
            type="text"
            placeholder="/api/health"
            class="ff-input text-xs font-mono"
          />
        </div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <label for="edit-prod-url" class="block text-xs font-semibold mb-1">
            上线后健康哨兵探测地址（可选）
          </label>
          <input
            id="edit-prod-url"
            v-model="productionUrl"
            type="url"
            placeholder="https://app.example.com/api/health"
            class="ff-input text-xs font-mono"
          />
          <p class="text-[11px] text-[var(--text-muted)] mt-1">
            配置后后台定时巡检线上存活；连续 3 次异常将自动建事故单并按策略止损回滚
          </p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <label class="flex items-center gap-2 cursor-pointer">
            <input v-model="autoRollbackOnIncident" type="checkbox" class="h-4 w-4" />
            <span>严重事故自动止损回滚</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input v-model="autoHotfixOnIncident" type="checkbox" class="h-4 w-4" />
            <span>事故后自动发起 AI 热修</span>
          </label>
        </div>
      </div>

      <div v-if="deployTargets.length > 0" class="surface-subtle rounded-2xl p-4 space-y-2.5">
        <div>
          <label for="edit-deploy-target" class="block text-xs font-semibold mb-1">
            目标部署环境（Deploy Target）
          </label>
          <select id="edit-deploy-target" v-model="deployTarget" class="ff-input text-xs">
            <option v-for="d in deployTargets" :key="d.id" :value="d.id">
              {{ d.label }}
            </option>
          </select>
          <p v-if="selectedDeployTargetMeta" class="text-[11px] text-[var(--text-muted)] mt-1">
            {{ selectedDeployTargetMeta.description }}
          </p>
        </div>
        <div v-if="selectedDeployTargetMeta?.needsEndpoint">
          <label for="edit-deploy-endpoint" class="block text-xs font-medium mb-1">发布目标地址</label>
          <input
            id="edit-deploy-endpoint"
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
            <label for="edit-git-delivery" class="block text-xs font-medium mb-1">Git 远端交付方式</label>
            <select id="edit-git-delivery" v-model="gitDeliveryMode" class="ff-input text-xs">
              <option value="direct-push">直接推送 Release Tag</option>
              <option value="pull-request">隔离分支 + 自动提 GitHub PR</option>
            </select>
          </div>
          <label v-if="deployTarget === 'webhook-cd'" class="flex items-center gap-2 cursor-pointer pt-5">
            <input v-model="canaryEnabled" type="checkbox" class="h-4 w-4" />
            <span>金丝雀灰度 10%→100% 发布</span>
          </label>
        </div>
        <div class="pt-1">
          <label for="edit-freeze-windows" class="block text-xs font-medium mb-1">
            发布冻结窗规则（可选，P0 事故热修自动破窗）
          </label>
          <input
            id="edit-freeze-windows"
            v-model="freezeWindows"
            type="text"
            placeholder="Fri 17:00-23:59,Sat 00:00-23:59,Sun 00:00-23:59"
            class="ff-input text-xs font-mono"
          />
        </div>
      </div>

      <details class="surface-subtle rounded-2xl p-4 text-xs">
        <summary class="cursor-pointer font-semibold select-none">
          存量旧项目命令覆写与自定义 Docker 镜像（可选，留空自动探测）
        </summary>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3">
          <div>
            <label for="edit-custom-test" class="block font-medium mb-1">测试命令（test）</label>
            <input
              id="edit-custom-test"
              v-model="customTestCmd"
              type="text"
              placeholder="如 pnpm test / pytest / go test ./..."
              class="ff-input text-xs font-mono"
            />
          </div>
          <div>
            <label for="edit-custom-typecheck" class="block font-medium mb-1">类型/Lint 命令（typecheck）</label>
            <input
              id="edit-custom-typecheck"
              v-model="customTypecheckCmd"
              type="text"
              placeholder="如 pnpm typecheck（填 skip 跳过）"
              class="ff-input text-xs font-mono"
            />
          </div>
          <div>
            <label for="edit-custom-build" class="block font-medium mb-1">构建命令（build）</label>
            <input
              id="edit-custom-build"
              v-model="customBuildCmd"
              type="text"
              placeholder="如 pnpm build / cargo build"
              class="ff-input text-xs font-mono"
            />
          </div>
          <div>
            <label for="edit-sandbox-image" class="block font-medium mb-1">自定义 Docker 沙箱镜像</label>
            <input
              id="edit-sandbox-image"
              v-model="sandboxImage"
              type="text"
              placeholder="如 python:3.12-slim / golang:1.23-alpine"
              class="ff-input text-xs font-mono"
            />
          </div>
        </div>
      </details>

      <div v-if="mobileTestTargets.length > 0" class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <label for="edit-mobile-target" class="block text-xs font-semibold mb-1">
            移动端真机 / 真机池测试策略
          </label>
          <select id="edit-mobile-target" v-model="mobileTestTarget" class="ff-input text-xs">
            <option v-for="t in mobileTestTargets" :key="t.id" :value="t.id">
              {{ t.label }}
            </option>
          </select>
          <p v-if="selectedMobileTargetMeta" class="text-[11px] text-[var(--text-muted)] mt-1">
            {{ selectedMobileTargetMeta.description }}
          </p>
        </div>

        <div v-if="selectedMobileTargetMeta?.needsEndpoint || mobileTestTarget === 'auto'">
          <label for="edit-mobile-endpoint" class="block text-xs font-medium mb-1">
            真机节点 / 真机池地址（可选）
          </label>
          <input
            id="edit-mobile-endpoint"
            v-model="mobileDeviceEndpoint"
            type="text"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            :placeholder="selectedMobileTargetMeta?.endpointPlaceholder ?? '192.168.1.50:5555 或 http://192.168.1.60:4723'"
            class="ff-input text-xs font-mono"
          />
        </div>

        <label v-if="mobileTestTarget !== 'contract-only'" class="flex items-center gap-2 cursor-pointer text-xs">
          <input v-model="mobileStrictRealDevice" type="checkbox" class="h-4 w-4" />
          <span>强制真机门禁（真机不可用时拒绝自动兜底并阻断发布）</span>
        </label>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-medium">自动修复上限</span>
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
            <span class="text-sm font-medium">单次预算上限</span>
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
          <label class="flex items-center gap-2 cursor-pointer text-sm">
            <input v-model="requireGate1" type="checkbox" class="h-4 w-4" />
            <span>卡点 1：架构与 UI 设计稿确认</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer text-sm">
            <input v-model="requireGate2" type="checkbox" class="h-4 w-4" />
            <span>卡点 2：预发验收与上线放行</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer text-sm">
            <input v-model="requirePrdGate" type="checkbox" class="h-4 w-4" />
            <span>卡点 0：S1 需求边界确认（可选）</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer text-sm">
            <input v-model="requireTestGate" type="checkbox" class="h-4 w-4" />
            <span>卡点 1.5：S3 锁定验收测试确认（可选）</span>
          </label>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2.5 pt-2">
        <button
          type="button"
          class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle"
          @click="dialogRef?.close()"
        >
          取消
        </button>
        <button
          type="submit"
          :disabled="saving"
          class="h-10 px-5 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 active:scale-[0.96] transition-[transform,background-color]"
        >
          {{ saving ? '保存中...' : '保存配置' }}
        </button>
      </div>
    </form>
  </dialog>
</template>
