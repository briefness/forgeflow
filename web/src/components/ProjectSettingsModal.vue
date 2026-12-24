<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { DesignMode, DesignReferenceKind, DesignUploadImageInput } from '../../../src/core/design-system.js';
import type { RunnerInfo } from '../../../src/core/runners/types.js';
import type { SandboxMode } from '../../../src/core/sandbox.js';
import type { DeployTarget, MobileTestTarget, ProjectRecord, StackPreferences, StressTestTier, TargetType, UpdateProjectInput, VerificationPackId } from '../../../src/core/types.js';
import type { DeployTargetMeta, MobileTestTargetMeta } from '../lib/api.js';
import { attachAccessibleFormValidation, attachDialogLightDismissFallback, readDesignImageFiles } from '../lib/form-a11y.js';
import { t } from '../i18n/index.js';
import { translateDeployTarget, translateMobileTarget, translateRunnerName } from '../i18n/meta-translations.js';
import DesignCreativityControl from './DesignCreativityControl.vue';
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

const emit = defineEmits<{ close: []; save: [patch: UpdateProjectInput] }>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const formRef = ref<HTMLFormElement | null>(null);
const editDesignFileInputRef = ref<HTMLInputElement | null>(null);
const designUploadError = ref<string | null>(null);

const f = reactive({
  name: '',
  stackPreferences: null as StackPreferences | null,
  runnerId: 'builtin-sandbox',
  sandboxMode: 'host' as SandboxMode,
  sandboxImage: '',
  designMode: 'auto' as DesignMode,
  designCreativity: 50,
  referenceKind: 'exact-mockup' as DesignReferenceKind,
  designNotes: '',
  designImages: [] as DesignUploadImageInput[],
  clearExistingDesignImages: false,
  customTestCmd: '',
  customTypecheckCmd: '',
  customBuildCmd: '',
  webhookUrl: '',
  repoUrl: '',
  gitDeliveryMode: 'direct-push' as 'direct-push' | 'pull-request',
  canaryEnabled: false,
  freezeWindows: '',
  mobileTestTarget: 'auto' as MobileTestTarget,
  mobileDeviceEndpoint: '',
  mobileStrictRealDevice: false,
  stressTier: 'auto' as StressTestTier,
  forceEnablePacks: [] as VerificationPackId[],
  deployTarget: 'local-sandbox' as DeployTarget,
  deployEndpoint: '',
  appStartCommand: '',
  appHealthPath: '',
  productionUrl: '',
  autoRollbackOnIncident: true,
  autoHotfixOnIncident: false,
  maxRepairAttempts: 5,
  maxBudgetUsd: 5,
  requirePrdGate: false,
  requireGate1: true,
  requireTestGate: false,
  requireGate2: true,
});

const selectedMobileTargetMeta = computed(() => { const found = props.mobileTestTargets.find((x) => x.id === f.mobileTestTarget); return found ? translateMobileTarget(found) : null; });
const selectedDeployTargetMeta = computed(() => { const found = props.deployTargets.find((x) => x.id === f.deployTarget); return found ? translateDeployTarget(found) : null; });
const projectTargetType = computed<TargetType>(() => {
  const pid = props.project?.resolvedProfileId ?? props.project?.requestedProfileId ?? 'web-fullstack';
  return pid === 'mobile-expo' ? 'mobile' : pid === 'api-service' ? 'api' : 'web';
});

function syncFromProject(p: ProjectRecord | null) {
  if (!p) return;
  Object.assign(f, {
    name: p.name,
    stackPreferences: p.stackPreferences ? { ...p.stackPreferences } : null,
    runnerId: p.runnerId,
    sandboxMode: p.sandboxMode,
    sandboxImage: p.sandboxImage ?? '',
    designMode: p.designMode ?? 'auto',
    designCreativity: p.designCreativity ?? 50,
    designNotes: '',
    designImages: [],
    clearExistingDesignImages: false,
    customTestCmd: p.customCommands?.test ?? '',
    customTypecheckCmd: p.customCommands?.typecheck ?? '',
    customBuildCmd: p.customCommands?.build ?? '',
    webhookUrl: p.webhookUrl ?? '',
    repoUrl: p.repoUrl ?? '',
    gitDeliveryMode: p.gitDeliveryMode ?? 'direct-push',
    canaryEnabled: Boolean(p.canaryEnabled),
    freezeWindows: p.freezeWindows ?? '',
    mobileTestTarget: p.mobileTestTarget ?? 'auto',
    mobileDeviceEndpoint: p.mobileDeviceEndpoint ?? '',
    mobileStrictRealDevice: Boolean(p.mobileStrictRealDevice),
    stressTier: p.verificationPolicy?.stressTier ?? 'auto',
    forceEnablePacks: [...(p.verificationPolicy?.forceEnablePacks ?? [])],
    deployTarget: p.deployTarget ?? 'local-sandbox',
    deployEndpoint: p.deployEndpoint ?? '',
    appStartCommand: p.appStartCommand ?? '',
    appHealthPath: p.appHealthPath ?? '',
    productionUrl: p.productionUrl ?? '',
    autoRollbackOnIncident: p.autoRollbackOnIncident ?? true,
    autoHotfixOnIncident: Boolean(p.autoHotfixOnIncident),
    maxRepairAttempts: p.maxRepairAttempts,
    maxBudgetUsd: p.maxBudgetUsd,
    requirePrdGate: Boolean(p.requirePrdGate),
    requireGate1: p.requireGate1,
    requireTestGate: Boolean(p.requireTestGate),
    requireGate2: p.requireGate2,
  });
  designUploadError.value = null;
}

let cleanupValidation: (() => void) | null = null;
let cleanupDismiss: (() => void) | null = null;
onMounted(() => {
  if (formRef.value) cleanupValidation = attachAccessibleFormValidation(formRef.value);
  if (dialogRef.value) cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value);
});
onBeforeUnmount(() => { cleanupValidation?.(); cleanupDismiss?.(); });

watch(() => props.open, (isOpen) => {
  const d = dialogRef.value;
  if (!d) return;
  if (isOpen && !d.open) { syncFromProject(props.project); d.showModal(); }
  else if (!isOpen && d.open) d.close();
});

function handleClose() {
  if (dialogRef.value) dialogRef.value.returnValue = '';
  emit('close');
}

async function handleDesignFilesSelected(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const { added, error } = await readDesignImageFiles(Array.from(input.files ?? []), f.designImages.length, { strictFormat: true });
  input.value = '';
  designUploadError.value = error;
  f.designImages.push(...added);
  if (f.designImages.length > 0 && f.designMode === 'auto') f.designMode = 'imported';
}

function handleSubmit() {
  if (!formRef.value?.reportValidity()) return;
  const customCommands: Record<string, string> = {};
  if (f.customTestCmd.trim()) customCommands.test = f.customTestCmd.trim();
  if (f.customTypecheckCmd.trim()) customCommands.typecheck = f.customTypecheckCmd.trim();
  if (f.customBuildCmd.trim()) customCommands.build = f.customBuildCmd.trim();
  const hasDesignUpdate = f.designImages.length > 0 || f.designNotes.trim().length > 0 || f.clearExistingDesignImages;
  emit('save', {
    name: f.name.trim(),
    stackPreferences: f.stackPreferences,
    runnerId: f.runnerId,
    sandboxMode: f.sandboxMode,
    sandboxImage: f.sandboxImage.trim() || null,
    customCommands: Object.keys(customCommands).length > 0 ? customCommands : null,
    designMode: f.designMode,
    designCreativity: f.designCreativity,
    designImport: hasDesignUpdate ? {
      designMode: f.designMode,
      referenceKind: f.referenceKind,
      designNotes: f.designNotes.trim() || undefined,
      images: [...f.designImages],
      clearExistingImages: f.clearExistingDesignImages,
    } : undefined,
    webhookUrl: f.webhookUrl.trim() || null,
    repoUrl: f.repoUrl.trim() || null,
    gitDeliveryMode: f.gitDeliveryMode,
    canaryEnabled: f.canaryEnabled,
    freezeWindows: f.freezeWindows.trim() || null,
    mobileTestTarget: f.mobileTestTarget,
    mobileDeviceEndpoint: f.mobileDeviceEndpoint.trim() || null,
    mobileStrictRealDevice: f.mobileStrictRealDevice,
    verificationPolicy: (f.stressTier !== 'auto' || f.forceEnablePacks.length > 0)
      ? { stressTier: f.stressTier, ...(f.forceEnablePacks.length ? { forceEnablePacks: [...f.forceEnablePacks] } : {}) }
      : null,
    deployTarget: f.deployTarget,
    deployEndpoint: f.deployEndpoint.trim() || null,
    appStartCommand: f.appStartCommand.trim() || null,
    appHealthPath: f.appHealthPath.trim() || null,
    productionUrl: f.productionUrl.trim() || null,
    autoRollbackOnIncident: f.autoRollbackOnIncident,
    autoHotfixOnIncident: f.autoHotfixOnIncident,
    maxRepairAttempts: f.maxRepairAttempts,
    maxBudgetUsd: f.maxBudgetUsd,
    requirePrdGate: f.requirePrdGate,
    requireGate1: f.requireGate1,
    requireTestGate: f.requireTestGate,
    requireGate2: f.requireGate2,
  });
}
</script>

<template>
  <dialog ref="dialogRef" class="ff-modal" closedby="any" aria-labelledby="project-settings-title" @close="handleClose">
    <div class="flex items-center justify-between px-6 pt-5 pb-4 ff-hairline-b">
      <div>
        <h1 id="project-settings-title" class="text-lg font-semibold tracking-tight">{{ t('项目运行配置与策略', 'Project Settings & Policies') }}</h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">{{ t('调整执行引擎、容器沙箱、Git 远程仓库、Webhook 告警与预算/卡点护栏，保存后对当前运行（含暂停/续跑）与后续迭代即时生效', 'Changes to AI engine, sandbox, Git remote, webhooks, and gate/budget policies apply immediately to active and future runs.') }}</p>
      </div>
      <button type="button" :aria-label="t('关闭弹窗', 'Close modal')" class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10 ff-press" @click="dialogRef?.close()">✕</button>
    </div>

    <form ref="formRef" class="scroller overflow-y-auto px-6 py-5 space-y-4" @submit.prevent="handleSubmit">
      <div>
        <label for="edit-project-name" class="block text-sm font-medium mb-1">{{ t('项目名称', 'Project Name') }}</label>
        <input id="edit-project-name" v-model="f.name" type="text" required minlength="2" maxlength="40" class="ff-input text-sm" />
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="edit-runner" class="block text-sm font-medium mb-1">{{ t('AI 执行引擎', 'AI Engine') }}</label>
          <select id="edit-runner" v-model="f.runnerId" class="ff-input text-xs">
            <option v-for="r in runners" :key="r.id" :value="r.id" :disabled="!r.available">{{ translateRunnerName(r) }} {{ r.available ? t('· 就绪', '· Ready') : t('· 未配置', '· Unconfigured') }}</option>
          </select>
        </div>
        <div>
          <label for="edit-sandbox" class="block text-sm font-medium mb-1">{{ t('执行沙箱隔离', 'Sandbox Isolation') }}</label>
          <select id="edit-sandbox" v-model="f.sandboxMode" class="ff-input text-xs">
            <option value="host">{{ t('宿主机隔离目录 (Host)', 'Host Isolated Dir') }}</option>
            <option value="docker" :disabled="!dockerAvailable">{{ t('Docker 容器断网沙箱', 'Docker Offline Sandbox') }} {{ dockerAvailable ? t('· 就绪', '· Ready') : t('· 未启动', '· Unavailable') }}</option>
          </select>
        </div>
      </div>

      <DynamicStackPicker v-model="f.stackPreferences" :requirement="project?.requirement ?? ''" :target-type="projectTargetType" id-prefix="edit-stack" />

      <div class="rounded-2xl p-3.5 surface-subtle space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label for="edit-design-mode" class="text-xs font-semibold">{{ t('UI 设计策略 & 设计稿导入（新/旧项目通用）', 'Design Mode & Reference Import') }}</label>
          <select id="edit-design-mode" v-model="f.designMode" class="ff-input text-xs sm:w-56">
            <option value="auto">{{ t('智能自动（新项目出原型 / 旧项目保原风）', 'Auto (Prototype / Preserve)') }}</option>
            <option value="generate">{{ t('新项目生成交互原型', 'Generate Prototype') }}</option>
            <option value="preserve-existing">{{ t('旧项目保持现有风格', 'Preserve Existing Style') }}</option>
            <option value="imported">{{ t('使用导入的设计稿基线', 'Use Imported Baseline') }}</option>
          </select>
        </div>
        <DesignCreativityControl v-model="f.designCreativity" compact id-prefix="edit-creativity" />
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label for="edit-design-files" class="block text-[11px] text-[var(--text-muted)] mb-1">{{ t('追加 / 替换设计稿参考图（PNG / JPG / WebP，≤ 4MB）', 'Add / Replace Reference Images (PNG/JPG/WebP, ≤4MB)') }}</label>
            <input id="edit-design-files" ref="editDesignFileInputRef" type="file" accept="image/png,image/jpeg,image/webp" multiple class="sr-only" @change="handleDesignFilesSelected" />
            <div class="flex items-center gap-2">
              <button type="button" class="h-7 px-2.5 rounded-lg text-xs font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25 ff-press shrink-0" @click="editDesignFileInputRef?.click()">{{ t('选择文件', 'Choose Files') }}</button>
              <span class="text-xs text-[var(--text-muted)] truncate">{{ f.designImages.length > 0 ? t(`已选择 ${f.designImages.length} 张参考图`, `${f.designImages.length} file(s) selected`) : t('未选择任何文件', 'No file chosen') }}</span>
            </div>
            <select v-if="f.designImages.length > 0" v-model="f.referenceKind" class="ff-input text-xs mt-1.5">
              <option value="exact-mockup">{{ t('精确设计稿（按图还原布局）', 'Exact Mockup') }}</option>
              <option value="style-moodboard">{{ t('风格情绪板（仅提取配色与气质）', 'Style Moodboard') }}</option>
            </select>
            <label class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] mt-1.5 cursor-pointer"><input v-model="f.clearExistingDesignImages" type="checkbox" class="rounded" />{{ t('保存时清空之前导入的设计稿图片', 'Clear previous reference images on save') }}</label>
            <p v-if="designUploadError" class="text-xs text-rose-600 dark:text-rose-400 mt-1">{{ designUploadError }}</p>
            <div v-if="f.designImages.length > 0" class="flex flex-wrap gap-1.5 mt-1.5">
              <div v-for="(img, idx) in f.designImages" :key="`${img.name}-${idx}`" class="relative rounded-lg overflow-hidden ff-img-outline w-16 h-12">
                <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-full object-cover" />
                <button type="button" :aria-label="t('移除设计稿', 'Remove image')" class="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-slate-900/80 text-white text-[9px] flex items-center justify-center ff-hit-40 ff-press" @click="f.designImages.splice(idx, 1)">✕</button>
              </div>
            </div>
          </div>
          <div>
            <label for="edit-design-notes" class="block text-[11px] text-[var(--text-muted)] mb-1">{{ t('更新设计规范 / 风格补充（留空则保持原说明）', 'Update Design Notes (blank keeps current)') }}</label>
            <textarea id="edit-design-notes" v-model="f.designNotes" rows="2" :placeholder="t('例如：按新导入的 Figma 首页稿还原顶部导航与双栏布局', 'e.g. Match the imported Figma hero navbar and two-column layout')" class="ff-input text-xs resize-y"></textarea>
          </div>
        </div>
      </div>

      <div><label for="edit-repo" class="block text-sm font-medium mb-1">{{ t('远程 Git 仓库地址', 'Remote Git Repo URL') }}</label><input id="edit-repo" v-model="f.repoUrl" type="text" placeholder="https://github.com/org/repo.git" class="ff-input text-xs font-mono" /></div>
      <div><label for="edit-webhook" class="block text-sm font-medium mb-1">{{ t('Webhook 通知地址', 'Webhook URL') }}</label><input id="edit-webhook" v-model="f.webhookUrl" type="url" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." class="ff-input text-xs font-mono" /></div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div><label for="edit-start-cmd" class="block text-sm font-medium mb-1">{{ t('自定义验收启动命令（可选）', 'Custom Boot Command') }}</label><input id="edit-start-cmd" v-model="f.appStartCommand" type="text" placeholder="npm run start / node server.js" class="ff-input text-xs font-mono" /></div>
        <div><label for="edit-health-path" class="block text-sm font-medium mb-1">{{ t('验收健康探针路径（可选）', 'Health Probe Path') }}</label><input id="edit-health-path" v-model="f.appHealthPath" type="text" placeholder="/api/health" class="ff-input text-xs font-mono" /></div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <label for="edit-prod-url" class="block text-xs font-semibold mb-1">{{ t('上线后健康哨兵探测地址（可选）', 'Production Watchdog URL') }}</label>
          <input id="edit-prod-url" v-model="f.productionUrl" type="url" placeholder="https://app.example.com/api/health" class="ff-input text-xs font-mono" />
          <p class="text-[11px] text-[var(--text-muted)] mt-1">{{ t('配置后后台定时巡检线上存活；连续 3 次异常将自动建事故单并按策略止损回滚', 'Probes production health; opens an incident and auto-rolls back after 3 failures.') }}</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.autoRollbackOnIncident" type="checkbox" class="h-4 w-4" /><span>{{ t('严重事故自动止损回滚', 'Auto-rollback on critical incident') }}</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.autoHotfixOnIncident" type="checkbox" class="h-4 w-4" /><span>{{ t('事故后自动发起 AI 热修', 'Auto-trigger AI hotfix') }}</span></label>
        </div>
      </div>

      <div v-if="deployTargets.length > 0" class="surface-subtle rounded-2xl p-4 space-y-2.5">
        <div>
          <label for="edit-deploy-target" class="block text-xs font-semibold mb-1">{{ t('目标部署环境（Deploy Target）', 'Deploy Target') }}</label>
          <select id="edit-deploy-target" v-model="f.deployTarget" class="ff-input text-xs"><option v-for="d in deployTargets" :key="d.id" :value="d.id">{{ translateDeployTarget(d).label }}</option></select>
          <p v-if="selectedDeployTargetMeta" class="text-[11px] text-[var(--text-muted)] mt-1">{{ selectedDeployTargetMeta.description }}</p>
        </div>
        <div v-if="selectedDeployTargetMeta?.needsEndpoint">
          <label for="edit-deploy-endpoint" class="block text-xs font-medium mb-1">{{ t('发布目标地址', 'Deploy Endpoint') }}</label>
          <input id="edit-deploy-endpoint" v-model="f.deployEndpoint" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" :placeholder="selectedDeployTargetMeta.endpointPlaceholder" class="ff-input text-xs font-mono" />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
          <div>
            <label for="edit-git-delivery" class="block text-xs font-medium mb-1">{{ t('Git 远端交付方式', 'Git Delivery Mode') }}</label>
            <select id="edit-git-delivery" v-model="f.gitDeliveryMode" class="ff-input text-xs"><option value="direct-push">{{ t('直接推送 Release Tag', 'Push Release Tag') }}</option><option value="pull-request">{{ t('隔离分支 + 自动提 GitHub PR', 'Branch + Auto GitHub PR') }}</option></select>
          </div>
          <label v-if="f.deployTarget === 'webhook-cd'" class="flex items-center gap-2 cursor-pointer pt-5"><input v-model="f.canaryEnabled" type="checkbox" class="h-4 w-4" /><span>{{ t('金丝雀灰度 10%→100% 发布', 'Canary rollout 10%→100%') }}</span></label>
        </div>
        <div class="pt-1">
          <label for="edit-freeze-windows" class="block text-xs font-medium mb-1">{{ t('发布冻结窗规则（可选，P0 事故热修自动破窗）', 'Freeze Windows (P0 hotfixes override)') }}</label>
          <input id="edit-freeze-windows" v-model="f.freezeWindows" type="text" placeholder="Fri 17:00-23:59,Sat 00:00-23:59,Sun 00:00-23:59" class="ff-input text-xs font-mono" />
        </div>
      </div>

      <details class="surface-subtle rounded-2xl p-4 text-xs">
        <summary class="cursor-pointer font-semibold select-none">{{ t('存量旧项目命令覆写与自定义 Docker 镜像（可选，留空自动探测）', 'Command Overrides & Custom Docker Image (Optional)') }}</summary>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3">
          <div><label for="edit-custom-test" class="block font-medium mb-1">{{ t('测试命令（test）', 'Test Command') }}</label><input id="edit-custom-test" v-model="f.customTestCmd" type="text" placeholder="pnpm test / pytest / go test ./..." class="ff-input text-xs font-mono" /></div>
          <div><label for="edit-custom-typecheck" class="block font-medium mb-1">{{ t('类型/Lint 命令（typecheck）', 'Typecheck Command') }}</label><input id="edit-custom-typecheck" v-model="f.customTypecheckCmd" type="text" placeholder="pnpm typecheck (skip)" class="ff-input text-xs font-mono" /></div>
          <div><label for="edit-custom-build" class="block font-medium mb-1">{{ t('构建命令（build）', 'Build Command') }}</label><input id="edit-custom-build" v-model="f.customBuildCmd" type="text" placeholder="pnpm build / cargo build" class="ff-input text-xs font-mono" /></div>
          <div><label for="edit-sandbox-image" class="block font-medium mb-1">{{ t('自定义 Docker 沙箱镜像', 'Docker Sandbox Image') }}</label><input id="edit-sandbox-image" v-model="f.sandboxImage" type="text" placeholder="python:3.12-slim / golang:1.23-alpine" class="ff-input text-xs font-mono" /></div>
        </div>
      </details>

      <div v-if="mobileTestTargets.length > 0" class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <label for="edit-mobile-target" class="block text-xs font-semibold mb-1">{{ t('移动端真机 / 真机池测试策略', 'Mobile Device Farm Policy') }}</label>
          <select id="edit-mobile-target" v-model="f.mobileTestTarget" class="ff-input text-xs"><option v-for="mt in mobileTestTargets" :key="mt.id" :value="mt.id">{{ translateMobileTarget(mt).label }}</option></select>
          <p v-if="selectedMobileTargetMeta" class="text-[11px] text-[var(--text-muted)] mt-1">{{ selectedMobileTargetMeta.description }}</p>
        </div>
        <div v-if="selectedMobileTargetMeta?.needsEndpoint || f.mobileTestTarget === 'auto'">
          <label for="edit-mobile-endpoint" class="block text-xs font-medium mb-1">{{ t('真机节点 / 真机池地址（可选）', 'Device / Farm Endpoint') }}</label>
          <input id="edit-mobile-endpoint" v-model="f.mobileDeviceEndpoint" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" :placeholder="selectedMobileTargetMeta?.endpointPlaceholder ?? '192.168.1.50:5555 or http://192.168.1.60:4723'" class="ff-input text-xs font-mono" />
        </div>
        <label v-if="f.mobileTestTarget !== 'contract-only'" class="flex items-center gap-2 cursor-pointer text-xs"><input v-model="f.mobileStrictRealDevice" type="checkbox" class="h-4 w-4" /><span>{{ t('强制真机门禁（真机不可用时拒绝自动兜底并阻断发布）', 'Require real device (no fallback, block if offline)') }}</span></label>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div>
          <label for="edit-stress-tier" class="block text-xs font-semibold mb-1">{{ t('智能验收策略与压测档位（按形态与业务风险自动路由）', 'Adaptive QA Policy & Stress Tier') }}</label>
          <select id="edit-stress-tier" v-model="f.stressTier" class="ff-input text-xs">
            <option value="auto">{{ t('智能自动匹配（常规 Fast · 金融/API/高并发自动升档 Standard）', 'Auto (Fast default · Standard for finance/API)') }}</option>
            <option value="fast">{{ t('Fast · 并发冒烟 + 热点 Key 锁竞争 (~3s)', 'Fast · Smoke + hot-key contention (~3s)') }}</option>
            <option value="standard">{{ t('Standard · 阶梯增压 + 429 限流自愈 + 内存泄漏采样 (~12s)', 'Standard · Ramp + 429 recovery + memory (~12s)') }}</option>
            <option value="deep">{{ t('Deep · 多波次混合负载长稳浸泡 (~25s)', 'Deep · Multi-wave soak test (~25s)') }}</option>
          </select>
        </div>
        <div class="grid grid-cols-1 gap-2 text-xs">
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.forceEnablePacks" type="checkbox" value="domain-financial-ledger" class="h-4 w-4" /><span>{{ t('强制开启金融资金账本五铁律（精度 / 并发防双花 / 幂等 / 流水守恒）', 'Force Financial Ledger Five Laws') }}</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.forceEnablePacks" type="checkbox" value="domain-rbac-idor" class="h-4 w-4" /><span>{{ t('强制开启多角色鉴权与防越权 IDOR 渗透', 'Force Multi-Role RBAC & Anti-IDOR Pack') }}</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.forceEnablePacks" type="checkbox" value="domain-public-seo" class="h-4 w-4" /><span>{{ t('强制开启公网站点 SEO 与分享元数据验收', 'Force Public SEO & Share Metadata Pack') }}</span></label>
        </div>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div class="flex items-center justify-between gap-2"><span class="text-sm font-medium">{{ t('自动修复上限', 'Max Repair Rounds') }}</span><div class="flex items-center gap-1.5"><input v-model.number="f.maxRepairAttempts" type="number" min="1" max="8" :aria-label="t('最大自动修复轮次', 'Max repair rounds')" class="ff-input !w-16 text-center tabular-nums text-sm" /><span class="text-xs text-[var(--text-muted)]">{{ t('轮', 'rounds') }}</span></div></div>
          <div class="flex items-center justify-between gap-2"><span class="text-sm font-medium">{{ t('单次预算上限', 'Max Budget') }}</span><div class="flex items-center gap-1.5"><span class="text-xs text-[var(--text-muted)]">$</span><input v-model.number="f.maxBudgetUsd" type="number" min="0.5" max="200" step="0.5" :aria-label="t('最大预算美元', 'Max budget USD')" class="ff-input !w-20 text-center tabular-nums text-sm" /></div></div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 ff-hairline-t text-sm">
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.requireGate1" type="checkbox" class="h-4 w-4" /><span>{{ t('卡点 1：架构与 UI 设计稿确认', 'Gate 1: Architecture & UI') }}</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.requireGate2" type="checkbox" class="h-4 w-4" /><span>{{ t('卡点 2：预发验收与上线放行', 'Gate 2: Staging & Release') }}</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.requirePrdGate" type="checkbox" class="h-4 w-4" /><span>{{ t('卡点 0：S1 需求边界确认（可选）', 'Gate 0: S1 PRD Scope') }}</span></label>
          <label class="flex items-center gap-2 cursor-pointer"><input v-model="f.requireTestGate" type="checkbox" class="h-4 w-4" /><span>{{ t('卡点 1.5：S3 锁定验收测试确认（可选）', 'Gate 1.5: S3 Locked Tests') }}</span></label>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2.5 pt-2">
        <button type="button" class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle" @click="dialogRef?.close()">{{ t('取消', 'Cancel') }}</button>
        <button type="submit" :disabled="saving" class="h-10 px-5 rounded-xl text-sm font-medium ff-btn-primary disabled:opacity-50">{{ saving ? t('保存中...', 'Saving...') : t('保存配置', 'Save Settings') }}</button>
      </div>
    </form>
  </dialog>
</template>
