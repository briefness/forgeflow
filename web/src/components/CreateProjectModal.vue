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
import type { CreateProjectInput, DeployTarget, MobileTestTarget, StackPreferences, TargetType } from '../../../src/core/types.js';
import type { DeployTargetMeta, MobileTestTargetMeta } from '../lib/api.js';
import {
  attachAccessibleFormValidation,
  attachDialogLightDismissFallback,
} from '../lib/form-a11y.js';
import AestheticCoachBar from './AestheticCoachBar.vue';
import DynamicStackPicker from './DynamicStackPicker.vue';

const props = defineProps<{
  open: boolean;
  profiles: ProfileMeta[];
  runners: RunnerInfo[];
  preferredRunnerId?: string | null;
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

const QUICK_STARTERS: readonly {
  label: string;
  name: string;
  profileId: string;
  requirement: string;
}[] = [
  {
    label: '精品咖啡品牌与点单站',
    name: '山海手冲咖啡馆',
    profileId: 'web-fullstack',
    requirement: '做一个温暖极简的精品咖啡品牌展示与在线豆单选购网站，支持按烘焙度筛选与心愿单汇总。',
  },
  {
    label: '敏捷工单与周报看板',
    name: '北辰团队看板',
    profileId: 'web-fullstack',
    requirement: '做一个轻量敏捷团队任务看板与状态流转工具，支持按状态筛选、关键词检索与详情查看。',
  },
  {
    label: '多币种对账后端 API',
    name: '跨境结算台账服务',
    profileId: 'api-service',
    requirement: '构建一个纯后端财务结算批次与对账单 REST API 服务，要求落库持久化与严格参数边界校验。',
  },
  {
    label: '极简习惯打卡移动 App',
    name: '每日专注打卡',
    profileId: 'mobile-expo',
    requirement: '做一个 iOS/Android 双端每日习惯打卡与连续天数追踪移动 App，支持弱网离线记录同步。',
  },
  {
    label: '茶饮扫码点单微信小程序',
    name: '青岚茶饮小程序',
    profileId: 'auto',
    requirement: '做一个茶饮扫码点单微信小程序，支持菜单分类筛选、加料定制、购物车结算与取餐号详情。',
  },
];

const dialogRef = ref<HTMLDialogElement | null>(null);
const formRef = ref<HTMLFormElement | null>(null);
const designDetailsOpen = ref(false);
const designFileInputRef = ref<HTMLInputElement | null>(null);
const designNotesInputRef = ref<HTMLTextAreaElement | null>(null);

const name = ref('');
const requirement = ref('');
const requestedProfileId = ref('auto');
const stackPreferences = ref<StackPreferences | null>(null);
const runnerId = ref('builtin-sandbox');
const userManuallyPickedRunner = ref(false);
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
const maxRepairAttempts = ref(5);
const maxBudgetUsd = ref(5);
const requirePrdGate = ref(false);
const requireGate1 = ref(true);
const requireTestGate = ref(false);
const requireGate2 = ref(true);

const selectedRunnerMeta = computed(
  () => props.runners.find((r) => r.id === runnerId.value) ?? null
);
const selectedMobileTargetMeta = computed(
  () => props.mobileTestTargets.find((t) => t.id === mobileTestTarget.value) ?? null
);
const selectedDeployTargetMeta = computed(
  () => props.deployTargets.find((t) => t.id === deployTarget.value) ?? null
);
const showMobileSection = computed(
  () => requestedProfileId.value === 'mobile-expo' || requestedProfileId.value === 'auto'
);
const inferredTargetType = computed<TargetType>(() => {
  if (requestedProfileId.value === 'mobile-expo') return 'mobile';
  if (requestedProfileId.value === 'api-service') return 'api';
  if (requestedProfileId.value === 'web-fullstack') return 'web';
  const req = requirement.value.toLowerCase();
  if (
    /mobile|ios|android|expo|react\s*native|flutter|swiftui|jetpack\s*compose|手机\s*app|移动端|小程序|taro|uni-?app/i.test(
      req
    )
  ) {
    return 'mobile';
  }
  if (/纯后端|纯\s*api|无前端|headless|微服务/i.test(req)) return 'api';
  return 'web';
});

function pickSmartDefaultRunnerId(): string {
  if (props.preferredRunnerId) {
    const preferred = props.runners.find((r) => r.id === props.preferredRunnerId && r.available);
    if (preferred) return preferred.id;
  }
  const realGenerative = props.runners.find((r) => r.kind !== 'builtin' && r.available);
  if (realGenerative) return realGenerative.id;
  return props.runners.find((r) => r.available)?.id ?? 'builtin-sandbox';
}

function applyStarter(starter: (typeof QUICK_STARTERS)[number]) {
  name.value = starter.name;
  requestedProfileId.value = starter.profileId;
  requirement.value = starter.requirement;
}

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
    if (isOpen) {
      if (!userManuallyPickedRunner.value) {
        runnerId.value = pickSmartDefaultRunnerId();
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }
);

watch(
  () => props.preferredRunnerId,
  (nextPreferred) => {
    if (!nextPreferred) return;
    const match = props.runners.find((r) => r.id === nextPreferred && r.available);
    if (match) {
      runnerId.value = match.id;
    }
  }
);

watch(
  () => props.runners,
  () => {
    const cur = props.runners.find((r) => r.id === runnerId.value);
    if (!cur?.available || (!userManuallyPickedRunner.value && runnerId.value === 'builtin-sandbox')) {
      runnerId.value = pickSmartDefaultRunnerId();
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

function handleAppendDesignNote(snippet: string, focusNotes = false) {
  designDetailsOpen.value = true;
  const cur = designNotes.value.trim();
  if (!cur.includes(snippet)) {
    designNotes.value = cur ? `${cur}\n${snippet}` : snippet;
  }
  if (focusNotes) {
    requestAnimationFrame(() => designNotesInputRef.value?.focus());
  }
}

function handleOpenMoodboardPicker() {
  designDetailsOpen.value = true;
  referenceKind.value = 'style-moodboard';
  requestAnimationFrame(() => designFileInputRef.value?.click());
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
    stackPreferences: stackPreferences.value,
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
  stackPreferences.value = null;
  designMode.value = 'auto';
  designDetailsOpen.value = false;
  designNotes.value = '';
  designTokensJson.value = '';
  designImages.value = [];
  designUploadError.value = null;
  webhookUrl.value = '';
  repoUrl.value = '';
  mobileDeviceEndpoint.value = '';
  deployEndpoint.value = '';
  userManuallyPickedRunner.value = false;
  form.reset();
  runnerId.value = pickSmartDefaultRunnerId();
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
    <div class="flex items-center justify-between px-6 pt-5 pb-4 ff-hairline-b">
      <div>
        <h1 id="create-project-title" class="text-lg font-semibold tracking-tight">
          新建全自动研发项目
        </h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">
          只需填写一句话想法，系统自动按最佳用户体验补齐交互闭环、设计原型（可一键进 Figma）与真实验收测试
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
      <!-- 1-Click Inspiration Starters -->
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="text-[11px] text-[var(--text-muted)]">快速填入示例：</span>
        <button
          v-for="tpl in QUICK_STARTERS"
          :key="tpl.label"
          type="button"
          class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-blue-500/15 hover:text-blue-700 dark:hover:text-blue-300 ff-press"
          @click="applyStarter(tpl)"
        >
          {{ tpl.label }}
        </button>
      </div>

      <div>
        <label for="project-name" class="block text-sm font-medium mb-1">项目名称</label>
        <span id="project-name-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
          简短清晰的业务名称（2–40 字符），将自动创建隔离 Git 工作区
        </span>
        <input
          id="project-name"
          v-model="name"
          type="text"
          required
          minlength="2"
          maxlength="40"
          autofocus
          placeholder="例如：山海手冲咖啡馆 / 北辰团队看板"
          aria-describedby="project-name-hint"
          data-error="project-name-error"
          class="ff-input text-sm"
        />
        <div id="project-name-error" class="ff-error-msg">
          <span role="img" aria-label="错误">✕</span> 请输入 2 到 40 个字符的项目名称。
        </div>
      </div>

      <div>
        <label for="project-req" class="block text-sm font-medium mb-1">你想做什么？（一句话或详细说明均可）</label>
        <span id="project-req-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">
          即使写得很简短，S1 也会从用户体验出发自动补齐四态交互闭环与示例数据，并在审批栏透明列出供你确认
        </span>
        <textarea
          id="project-req"
          v-model="requirement"
          rows="3"
          required
          minlength="8"
          placeholder="例如：做一个极简精品咖啡菜单与选购网站；或做一个支持状态筛选与详情抽屉的团队工单看板..."
          aria-describedby="project-req-hint"
          data-error="project-req-error"
          class="ff-input text-sm resize-y"
        ></textarea>
        <div id="project-req-error" class="ff-error-msg">
          <span role="img" aria-label="错误">✕</span> 请提供至少 8 个字符的需求说明。
        </div>
      </div>

      <AestheticCoachBar
        v-if="requestedProfileId !== 'api-service'"
        :requirement="requirement"
        :design-notes="designNotes"
        :image-count="designImages.length"
        @append-design-note="handleAppendDesignNote"
        @open-image-picker="handleOpenMoodboardPicker"
      />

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
              class="text-[11px] text-blue-600 dark:text-blue-400 hover:underline font-medium"
              @click="emit('openRunnerSettings')"
            >
              配置密钥 / Ollama
            </button>
          </div>
          <select
            id="runner-select"
            v-model="runnerId"
            class="ff-input text-xs"
            @change="userManuallyPickedRunner = true"
          >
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

      <DynamicStackPicker
        v-model="stackPreferences"
        :requirement="requirement"
        :target-type="inferredTargetType"
        id-prefix="create-stack"
      />

      <div
        v-if="selectedRunnerMeta?.kind === 'builtin'"
        class="rounded-xl px-3.5 py-2.5 bg-blue-500/10 ring-1 ring-blue-500/25 flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <span class="text-[var(--text-muted)]">
          当前选中的是 <strong>$0 离线流程演练引擎</strong>（使用固定示例骨架快速演示 S1–S6 机制）。如需按你的描述定制生成真实代码与创意 UI，请配置或切换 AI 模型。
        </span>
        <button
          type="button"
          class="h-7 px-2.5 rounded-lg font-medium ff-btn-primary shrink-0"
          @click="emit('openRunnerSettings')"
        >
          去配置 AI 模型 / 本地 Ollama
        </button>
      </div>

      <!-- Primary Human Review Checkpoints -->
      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-semibold">人工审核卡点（默认仅在设计拍板与上线前确认，不频繁打扰）</span>
          <button
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25 ff-press"
            @click="applyUnattendedPreset"
          >
            一键切换云端无人值守
          </button>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="flex items-start gap-2.5 cursor-pointer text-sm">
            <input v-model="requireGate1" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
              <span class="font-medium block">卡点 1：架构与 UI 设计稿确认（推荐）</span>
              <span class="text-xs text-[var(--text-muted)]">S2 后审阅体验补全清单、交互原型并可一键进 Figma</span>
            </span>
          </label>
          <label class="flex items-start gap-2.5 cursor-pointer text-sm">
            <input v-model="requireGate2" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
              <span class="font-medium block">卡点 2：预发验收与上线放行（推荐）</span>
              <span class="text-xs text-[var(--text-muted)]">S5 四维验证通过后在线试玩确认再发布生产</span>
            </span>
          </label>
        </div>

        <details class="text-xs pt-1 ff-hairline-t">
          <summary class="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none">
            更多精细卡点与自愈预算护栏（卡点 0 需求确认 / 卡点 1.5 测试锁确认 / 预算上限 ${{ maxBudgetUsd }}）
          </summary>
          <div class="pt-3 space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label class="flex items-start gap-2 cursor-pointer">
                <input v-model="requirePrdGate" type="checkbox" class="mt-0.5 h-4 w-4" />
                <span>
                  <span class="font-medium block">卡点 0：S1 需求边界确认（可选）</span>
                  <span class="text-[11px] text-[var(--text-muted)]">先确认 PRD 再进入 S2 架构与设计生成</span>
                </span>
              </label>
              <label class="flex items-start gap-2 cursor-pointer">
                <input v-model="requireTestGate" type="checkbox" class="mt-0.5 h-4 w-4" />
                <span>
                  <span class="font-medium block">卡点 1.5：S3 锁定验收测试确认（可选）</span>
                  <span class="text-[11px] text-[var(--text-muted)]">S4 编码前先确认切片与 SHA-256 测试锁</span>
                </span>
              </label>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 ff-hairline-t">
              <div class="flex items-center justify-between gap-2">
                <span>自动修复轮次上限</span>
                <div class="flex items-center gap-1.5">
                  <input
                    v-model.number="maxRepairAttempts"
                    type="number"
                    min="1"
                    max="8"
                    aria-label="最大自动修复轮次"
                    class="ff-input !w-16 text-center tabular-nums text-xs"
                  />
                  <span class="text-[var(--text-muted)]">轮</span>
                </div>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span>单次成本预算熔断</span>
                <div class="flex items-center gap-1.5">
                  <span class="text-[var(--text-muted)]">$</span>
                  <input
                    v-model.number="maxBudgetUsd"
                    type="number"
                    min="0.5"
                    max="200"
                    step="0.5"
                    aria-label="最大预算美元"
                    class="ff-input !w-20 text-center tabular-nums text-xs"
                  />
                </div>
              </div>
            </div>
          </div>
        </details>
      </div>

      <!-- Folded Progressive Disclosure 1: UI Reference / Figma Tokens Import -->
      <details
        :open="designDetailsOpen || designMode === 'imported' || designImages.length > 0 || designNotes.trim().length > 0"
        class="rounded-2xl p-4 surface-subtle text-xs"
      >
        <summary class="cursor-pointer font-semibold select-none">
          导入已有设计稿参考图 / 情绪板 / 对标网址风格说明 / Figma Variables（可选 · 默认由 AI 自动原创设计）
        </summary>
        <div class="pt-3 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label for="design-mode-select" class="font-medium">UI 设计策略</label>
            <select id="design-mode-select" v-model="designMode" class="ff-input text-xs sm:w-64">
              <option value="auto">智能自动（新项目出原型 / 旧项目保原风）</option>
              <option value="generate">强制生成新项目设计原型</option>
              <option value="preserve-existing">保持现有旧项目风格（不出新稿）</option>
              <option value="imported">使用导入的设计稿基线</option>
            </select>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="design-files-input" class="block font-medium mb-1">
                上传参考图（PNG / JPG / WebP，最多 4 张，≤ 4MB）
              </label>
              <input
                id="design-files-input"
                ref="designFileInputRef"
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
                  <option value="exact-mockup">精确设计稿（按图还原布局与配色）</option>
                  <option value="style-moodboard">风格情绪板（仅提取配色与气质）</option>
                </select>
              </div>
              <p v-if="designUploadError" class="text-xs text-rose-600 dark:text-rose-400 mt-1">
                {{ designUploadError }}
              </p>
              <div v-if="designImages.length > 0" class="flex flex-wrap gap-2 mt-2">
                <div
                  v-for="(img, idx) in designImages"
                  :key="`${img.name}-${idx}`"
                  class="relative group rounded-lg overflow-hidden ff-img-outline w-20 h-14 bg-black/5 dark:bg-white/5"
                >
                  <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-full object-cover" />
                  <button
                    type="button"
                    aria-label="移除设计稿"
                    class="absolute top-0.5 right-0.5 h-5 w-5 rounded-full bg-slate-900/80 text-white text-[10px] leading-none flex items-center justify-center ff-hit-40 ff-press"
                    @click="removeDesignImage(idx)"
                  >
                    ✕
                  </button>
                </div>
              </div>
            </div>

            <div class="space-y-2">
              <div>
                <label for="design-notes-input" class="block font-medium mb-1">风格与对标网址补充说明（可选 · 支持贴 https:// 参考站自动提取配色 DNA）</label>
                <textarea
                  id="design-notes-input"
                  ref="designNotesInputRef"
                  v-model="designNotes"
                  rows="2"
                  placeholder="例如：参考 https://linear.app 的暗色玻璃层次，首屏加 3D 飞线地球仪与面积走势图..."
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
                  placeholder='{"color":{"primary":{"$value":"#1B5E5A"}}}'
                  class="ff-input text-xs font-mono resize-y"
                ></textarea>
              </div>
            </div>
          </div>
        </div>
      </details>

      <!-- Folded Progressive Disclosure 2: Brownfield Git Repo, Cloud Deploy, Mobile Farm & Webhooks -->
      <details
        :open="Boolean(repoUrl.trim()) || deployTarget !== 'local-sandbox'"
        class="rounded-2xl p-4 surface-subtle text-xs"
      >
        <summary class="cursor-pointer font-semibold select-none">
          高级工程配置：导入存量 Git 仓库、生产 CD 发布目标、移动端真机池与通知 Webhook（可选）
        </summary>
        <div class="pt-3 space-y-3.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="repo-url" class="block font-medium mb-1">导入已有 Git 仓库（自动保原风格 + 增量门禁）</label>
              <input
                id="repo-url"
                v-model="repoUrl"
                type="text"
                placeholder="https://github.com/org/repo.git 或 git@..."
                class="ff-input text-xs font-mono"
              />
            </div>
            <div>
              <label for="webhook-url" class="block font-medium mb-1">飞书 / Slack 告警通知 Webhook</label>
              <input
                id="webhook-url"
                v-model="webhookUrl"
                type="url"
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                data-error="webhook-error"
                class="ff-input text-xs font-mono"
              />
              <div id="webhook-error" class="ff-error-msg">
                <span role="img" aria-label="错误">✕</span> 请输入合法的 http(s) Webhook URL。
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="app-start-cmd" class="block font-medium mb-1">自定义起服命令（存量仓库可选）</label>
              <input
                id="app-start-cmd"
                v-model="appStartCommand"
                type="text"
                placeholder="npm run start / go run ./cmd/server"
                class="ff-input text-xs font-mono"
              />
            </div>
            <div>
              <label for="app-health-path" class="block font-medium mb-1">健康检查路径（默认 /api/health）</label>
              <input
                id="app-health-path"
                v-model="appHealthPath"
                type="text"
                placeholder="/api/health 或 /healthz"
                class="ff-input text-xs font-mono"
              />
            </div>
          </div>

          <div v-if="deployTargets.length > 0" class="rounded-xl p-3 bg-[var(--surface)]/70 space-y-2.5">
            <div>
              <label for="deploy-target-select" class="block font-semibold mb-1">目标部署环境</label>
              <select id="deploy-target-select" v-model="deployTarget" class="ff-input text-xs">
                <option v-for="d in deployTargets" :key="d.id" :value="d.id">{{ d.label }}</option>
              </select>
            </div>
            <div v-if="selectedDeployTargetMeta?.needsEndpoint">
              <label for="deploy-endpoint-input" class="block font-medium mb-1">发布目标地址</label>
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
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="git-delivery-mode" class="block font-medium mb-1">Git 远端交付方式</label>
                <select id="git-delivery-mode" v-model="gitDeliveryMode" class="ff-input text-xs">
                  <option value="direct-push">直接推送 Release Tag</option>
                  <option value="pull-request">隔离分支 + 自动提 GitHub PR</option>
                </select>
              </div>
              <div>
                <label for="freeze-windows-input" class="block font-medium mb-1">发布冻结窗规则（可选）</label>
                <input
                  id="freeze-windows-input"
                  v-model="freezeWindows"
                  type="text"
                  placeholder="Fri 17:00-23:59,Sat 00:00-23:59"
                  class="ff-input text-xs font-mono"
                />
              </div>
            </div>
            <label v-if="deployTarget === 'webhook-cd'" class="flex items-center gap-2 cursor-pointer">
              <input v-model="canaryEnabled" type="checkbox" class="h-4 w-4" />
              <span>启用金丝雀灰度发布（10% 观测 → 100% 全量 / 异常撤回）</span>
            </label>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="custom-test-cmd" class="block font-medium mb-1">覆写测试命令（可选）</label>
              <input
                id="custom-test-cmd"
                v-model="customTestCmd"
                type="text"
                placeholder="如 pytest / go test ./..."
                class="ff-input text-xs font-mono"
              />
            </div>
            <div>
              <label for="custom-typecheck-cmd" class="block font-medium mb-1">覆写类型检查命令（可选）</label>
              <input
                id="custom-typecheck-cmd"
                v-model="customTypecheckCmd"
                type="text"
                placeholder="如 go vet ./...（填 skip 跳过）"
                class="ff-input text-xs font-mono"
              />
            </div>
            <div>
              <label for="custom-build-cmd" class="block font-medium mb-1">覆写构建命令（可选）</label>
              <input
                id="custom-build-cmd"
                v-model="customBuildCmd"
                type="text"
                placeholder="如 cargo build"
                class="ff-input text-xs font-mono"
              />
            </div>
            <div>
              <label for="sandbox-image-input" class="block font-medium mb-1">自定义 Docker 沙箱镜像（可选）</label>
              <input
                id="sandbox-image-input"
                v-model="sandboxImage"
                type="text"
                placeholder="如 python:3.12-slim / golang:1.23-alpine"
                class="ff-input text-xs font-mono"
              />
            </div>
          </div>

          <div v-if="showMobileSection && mobileTestTargets.length > 0" class="rounded-xl p-3 bg-[var(--surface)]/70 space-y-2.5">
            <div>
              <label for="mobile-target-select" class="block font-semibold mb-1">移动端真机池策略（移动 App 生效）</label>
              <select id="mobile-target-select" v-model="mobileTestTarget" class="ff-input text-xs">
                <option v-for="t in mobileTestTargets" :key="t.id" :value="t.id">{{ t.label }}</option>
              </select>
            </div>
            <div v-if="selectedMobileTargetMeta?.needsEndpoint || mobileTestTarget === 'auto'">
              <input
                id="mobile-endpoint-input"
                v-model="mobileDeviceEndpoint"
                type="text"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                :placeholder="selectedMobileTargetMeta?.endpointPlaceholder ?? '真机/真机池地址（留空自动兜底）'"
                class="ff-input text-xs font-mono"
              />
            </div>
            <label v-if="mobileTestTarget !== 'contract-only'" class="flex items-center gap-2 cursor-pointer">
              <input v-model="mobileStrictRealDevice" type="checkbox" class="h-4 w-4" />
              <span>强制真机门禁（无真机在线时阻断发布）</span>
            </label>
          </div>
        </div>
      </details>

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
          class="h-10 px-5 rounded-xl text-sm font-medium ff-btn-primary disabled:opacity-50"
        >
          {{ submitting ? '入队启动中...' : '立即创建并开始构建' }}
        </button>
      </div>
    </form>
  </dialog>
</template>
