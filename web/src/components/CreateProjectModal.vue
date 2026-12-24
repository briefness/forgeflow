<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { DesignMode, DesignReferenceKind, DesignUploadImageInput } from '../../../src/core/design-system.js';
import type { ProfileMeta } from '../../../src/core/profiles/types.js';
import type { RunnerInfo } from '../../../src/core/runners/types.js';
import type { SandboxMode } from '../../../src/core/sandbox.js';
import type { CreateProjectInput, DeployTarget, MobileTestTarget, StackPreferences, TargetType } from '../../../src/core/types.js';
import type { DeployTargetMeta, MobileTestTargetMeta } from '../lib/api.js';
import { attachAccessibleFormValidation, attachDialogLightDismissFallback, readDesignImageFiles } from '../lib/form-a11y.js';
import { t } from '../i18n/index.js';
import { translateDeployTarget, translateMobileTarget, translateProfileMeta, translateRunnerName } from '../i18n/meta-translations.js';
import AestheticCoachBar from './AestheticCoachBar.vue';
import DesignCreativityControl from './DesignCreativityControl.vue';
import DynamicStackPicker from './DynamicStackPicker.vue';
import RequirementForkCard from './RequirementForkCard.vue';
import { assessRequirementForks, formatSelectedForkDirectives } from '../../../src/core/profiles/requirement-forks.js';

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

const quickStarters = computed(() => [
  { label: t('精品咖啡品牌与点单站', 'Specialty Coffee Store'), name: t('山海手冲咖啡馆', 'RoastCraft Coffee'), profileId: 'web-fullstack', requirement: t('做一个温暖极简的精品咖啡品牌展示与在线豆单选购网站，支持按烘焙度筛选与心愿单汇总。', 'Build a warm minimal specialty coffee brand storefront with roast-level filtering and a wishlist summary.') },
  { label: t('敏捷工单与周报看板', 'Agile Kanban Board'), name: t('北辰团队看板', 'NorthStar Board'), profileId: 'web-fullstack', requirement: t('做一个轻量敏捷团队任务看板与状态流转工具，支持按状态筛选、关键词检索与详情查看。', 'Build a lightweight agile task board with status transitions, keyword search, and detail drawer.') },
  { label: t('多币种对账后端 API', 'Settlement Ledger API'), name: t('跨境结算台账服务', 'LedgerCore API'), profileId: 'api-service', requirement: t('构建一个纯后端财务结算批次与对账单 REST API 服务，要求落库持久化与严格参数边界校验。', 'Build a backend-only financial settlement batch & reconciliation REST API with ACID persistence and strict validation.') },
  { label: t('极简习惯打卡移动 App', 'Habit Tracker App'), name: t('每日专注打卡', 'DailyFocus App'), profileId: 'mobile-expo', requirement: t('做一个 iOS/Android 双端每日习惯打卡与连续天数追踪移动 App，支持弱网离线记录同步。', 'Build an iOS/Android daily habit tracker & streak app with offline queue sync.') },
  { label: t('茶饮扫码点单微信小程序', 'Tea Order Mini-App'), name: t('青岚茶饮小程序', 'LeafTea Mini-App'), profileId: 'auto', requirement: t('做一个茶饮扫码点单微信小程序，支持菜单分类筛选、加料定制、购物车结算与取餐号详情。', 'Build a tea ordering WeChat mini-program with menu filters, toppings, cart checkout, and pickup ticket details.') },
]);

const dialogRef = ref<HTMLDialogElement | null>(null);
const formRef = ref<HTMLFormElement | null>(null);
const designFileInputRef = ref<HTMLInputElement | null>(null);
const designNotesInputRef = ref<HTMLTextAreaElement | null>(null);
const designDetailsOpen = ref(false);
const userManuallyPickedRunner = ref(false);
const designUploadError = ref<string | null>(null);
const forkSelections = ref<Record<string, string>>({});
const forksDismissed = ref(false);

const initialForm = () => ({
  name: '',
  requirement: '',
  requestedProfileId: 'auto',
  stackPreferences: null as StackPreferences | null,
  runnerId: 'builtin-sandbox',
  sandboxMode: 'host' as SandboxMode,
  sandboxImage: '',
  designMode: 'auto' as DesignMode,
  designCreativity: 50,
  referenceKind: 'exact-mockup' as DesignReferenceKind,
  designNotes: '',
  designTokensJson: '',
  designImages: [] as DesignUploadImageInput[],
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
  deployTarget: 'local-sandbox' as DeployTarget,
  deployEndpoint: '',
  appStartCommand: '',
  appHealthPath: '',
  maxRepairAttempts: 5,
  maxBudgetUsd: 5,
  requirePrdGate: false,
  requireGate1: true,
  requireTestGate: false,
  requireGate2: true,
});

const f = reactive(initialForm());

const selectedRunnerMeta = computed(() => props.runners.find((r) => r.id === f.runnerId) ?? null);
const selectedMobileTargetMeta = computed(() => { const found = props.mobileTestTargets.find((x) => x.id === f.mobileTestTarget); return found ? translateMobileTarget(found) : null; });
const selectedDeployTargetMeta = computed(() => { const found = props.deployTargets.find((x) => x.id === f.deployTarget); return found ? translateDeployTarget(found) : null; });
const showMobileSection = computed(() => f.requestedProfileId === 'mobile-expo' || f.requestedProfileId === 'auto');
const baseTargetType = computed<TargetType>(() => {
  if (f.requestedProfileId === 'mobile-expo') return 'mobile';
  if (f.requestedProfileId === 'api-service') return 'api';
  if (f.requestedProfileId === 'web-fullstack') return 'web';
  const req = f.requirement.toLowerCase();
  if (/mobile|ios|android|expo|react\s*native|flutter|swiftui|jetpack\s*compose|mini-?program|手机\s*app|移动端|小程序|taro|uni-?app/i.test(req)) return 'mobile';
  if (/桌面|desktop|tauri|electron/i.test(req)) return 'desktop';
  if (/纯后端|纯\s*api|无前端|headless|backend-only|api-only|microservice|微服务/i.test(req)) return 'api';
  return 'web';
});
const forkAssessment = computed(() => assessRequirementForks({
  requirement: f.requirement,
  requestedProfileId: f.requestedProfileId,
  targetType: baseTargetType.value,
  stackPreferences: f.stackPreferences,
}));
const effectiveRequirement = computed(() => {
  const base = f.requirement.trim();
  const extra = !forksDismissed.value && forkAssessment.value.forks.length > 0
    ? formatSelectedForkDirectives(forkAssessment.value, forkSelections.value)
    : '';
  return extra && !base.includes(extra) ? `${base}\n${extra}` : base;
});
const inferredTargetType = computed<TargetType>(() => {
  if (f.requestedProfileId === 'mobile-expo') return 'mobile';
  if (f.requestedProfileId === 'api-service') return 'api';
  if (f.requestedProfileId === 'web-fullstack') return 'web';
  const req = effectiveRequirement.value.toLowerCase();
  if (/载体:\s*移动端|mobile|ios|android|expo|react\s*native|flutter|swiftui|jetpack\s*compose|mini-?program|手机\s*app|移动端|小程序|taro|uni-?app/i.test(req)) return 'mobile';
  if (/载体:\s*桌面|桌面|desktop|tauri|electron/i.test(req)) return 'desktop';
  if (/纯后端|纯\s*api|无前端|headless|backend-only|api-only|microservice|微服务/i.test(req)) return 'api';
  return 'web';
});

function pickSmartDefaultRunnerId(): string {
  const pref = props.preferredRunnerId && props.runners.find((r) => r.id === props.preferredRunnerId && r.available);
  if (pref) return pref.id;
  return props.runners.find((r) => r.kind === 'api' && r.configSource === 'web-ui' && r.available)?.id
    ?? props.runners.find((r) => r.kind !== 'builtin' && r.available)?.id
    ?? props.runners.find((r) => r.available)?.id ?? 'builtin-sandbox';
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
  if (isOpen) {
    if (!userManuallyPickedRunner.value) f.runnerId = pickSmartDefaultRunnerId();
    if (!d.open) d.showModal();
  } else if (d.open) d.close();
});
watch(() => props.preferredRunnerId, (id) => {
  if (id && props.runners.some((r) => r.id === id && r.available)) f.runnerId = id;
});
watch(() => props.runners, () => {
  const cur = props.runners.find((r) => r.id === f.runnerId);
  if (!cur?.available || (!userManuallyPickedRunner.value && f.runnerId === 'builtin-sandbox')) f.runnerId = pickSmartDefaultRunnerId();
});

function applyUnattendedPreset() {
  f.requirePrdGate = f.requireGate1 = f.requireTestGate = f.requireGate2 = false;
  if (props.dockerAvailable) f.sandboxMode = 'docker';
}

function handleDialogClose() {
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

function handleAppendDesignNote(snippet: string, focusNotes = false) {
  designDetailsOpen.value = true;
  const cur = f.designNotes.trim();
  if (!cur.includes(snippet)) f.designNotes = cur ? `${cur}\n${snippet}` : snippet;
  if (focusNotes) requestAnimationFrame(() => designNotesInputRef.value?.focus());
}

function handleOpenMoodboardPicker() {
  designDetailsOpen.value = true;
  f.referenceKind = 'style-moodboard';
  requestAnimationFrame(() => designFileInputRef.value?.click());
}

function handleSubmit() {
  const form = formRef.value;
  if (!form?.reportValidity()) return;
  const customCommands: Record<string, string> = {};
  if (f.customTestCmd.trim()) customCommands.test = f.customTestCmd.trim();
  if (f.customTypecheckCmd.trim()) customCommands.typecheck = f.customTypecheckCmd.trim();
  if (f.customBuildCmd.trim()) customCommands.build = f.customBuildCmd.trim();
  const hasDesignImport = f.designImages.length > 0 || f.designNotes.trim().length > 0 || f.designTokensJson.trim().length > 0;
  emit('submit', {
    name: f.name.trim(),
    requirement: effectiveRequirement.value,
    requestedProfileId: f.requestedProfileId,
    stackPreferences: f.stackPreferences,
    runnerId: f.runnerId,
    sandboxMode: f.sandboxMode,
    sandboxImage: f.sandboxImage.trim() || null,
    customCommands: Object.keys(customCommands).length > 0 ? customCommands : null,
    designMode: f.designMode,
    designCreativity: f.designCreativity,
    designImport: hasDesignImport ? {
      designMode: f.designMode,
      referenceKind: f.referenceKind,
      designNotes: f.designNotes.trim() || null,
      designTokensJson: f.designTokensJson.trim() || null,
      images: [...f.designImages],
    } : null,
    webhookUrl: f.webhookUrl.trim() || null,
    repoUrl: f.repoUrl.trim() || null,
    gitDeliveryMode: f.gitDeliveryMode,
    canaryEnabled: f.canaryEnabled,
    freezeWindows: f.freezeWindows.trim() || null,
    mobileTestTarget: f.mobileTestTarget,
    mobileDeviceEndpoint: f.mobileDeviceEndpoint.trim() || null,
    mobileStrictRealDevice: f.mobileStrictRealDevice,
    deployTarget: f.deployTarget,
    deployEndpoint: f.deployEndpoint.trim() || null,
    appStartCommand: f.appStartCommand.trim() || null,
    appHealthPath: f.appHealthPath.trim() || null,
    maxRepairAttempts: f.maxRepairAttempts,
    maxBudgetUsd: f.maxBudgetUsd,
    requirePrdGate: f.requirePrdGate,
    requireGate1: f.requireGate1,
    requireTestGate: f.requireTestGate,
    requireGate2: f.requireGate2,
    autoStart: true,
  });
  Object.assign(f, { name: '', requirement: '', stackPreferences: null, designMode: 'auto', designCreativity: 50, designNotes: '', designTokensJson: '', designImages: [], webhookUrl: '', repoUrl: '', mobileDeviceEndpoint: '', deployEndpoint: '' });
  designDetailsOpen.value = false;
  designUploadError.value = null;
  userManuallyPickedRunner.value = false;
  forkSelections.value = {};
  forksDismissed.value = false;
  form.reset();
  f.runnerId = pickSmartDefaultRunnerId();
}
</script>

<template>
  <dialog ref="dialogRef" class="ff-modal" closedby="any" aria-labelledby="create-project-title" @close="handleDialogClose">
    <div class="flex items-center justify-between px-6 pt-5 pb-4 ff-hairline-b">
      <div>
        <h1 id="create-project-title" class="text-lg font-semibold tracking-tight">{{ t('新建全自动研发项目', 'Create Autonomous Project') }}</h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">{{ t('只需填写一句话想法，系统自动按最佳用户体验补齐交互闭环、设计原型（可一键进 Figma）与真实验收测试', 'Describe your idea — ForgeFlow auto-designs UX flows, interactive prototypes (Figma-ready), and runtime verification.') }}</p>
      </div>
      <button type="button" :aria-label="t('关闭弹窗', 'Close modal')" class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10 ff-press" @click="dialogRef?.close()">✕</button>
    </div>

    <form ref="formRef" class="scroller overflow-y-auto px-6 py-5 space-y-4" @submit.prevent="handleSubmit">
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="text-[11px] text-[var(--text-muted)]">{{ t('快速填入示例：', 'Quick starters:') }}</span>
        <button v-for="tpl in quickStarters" :key="tpl.label" type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium surface-subtle hover:bg-blue-500/15 hover:text-blue-700 dark:hover:text-blue-300 ff-press" @click="f.name = tpl.name; f.requestedProfileId = tpl.profileId; f.requirement = tpl.requirement">{{ tpl.label }}</button>
      </div>

      <div>
        <label for="project-name" class="block text-sm font-medium mb-1">{{ t('项目名称', 'Project Name') }}</label>
        <span id="project-name-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">{{ t('简短清晰的业务名称（2–40 字符），将自动创建隔离 Git 工作区', 'Short clear name (2–40 chars). Creates an isolated Git workspace.') }}</span>
        <input id="project-name" v-model="f.name" type="text" required minlength="2" maxlength="40" autofocus :placeholder="t('例如：山海手冲咖啡馆 / 北辰团队看板', 'e.g. RoastCraft Coffee / NorthStar Board')" aria-describedby="project-name-hint" data-error="project-name-error" class="ff-input text-sm" />
        <div id="project-name-error" class="ff-error-msg"><span role="img" :aria-label="t('错误', 'Error')">✕</span> {{ t('请输入 2 到 40 个字符的项目名称。', 'Enter a project name between 2 and 40 characters.') }}</div>
      </div>

      <div>
        <label for="project-req" class="block text-sm font-medium mb-1">{{ t('你想做什么？（一句话或详细说明均可）', 'What are you building?') }}</label>
        <span id="project-req-hint" class="block text-xs text-[var(--text-muted)] mb-1.5">{{ t('即使写得很简短，S1 也会从用户体验出发自动补齐四态交互闭环与示例数据，并在审批栏透明列出供你确认', 'Even a brief prompt is fine — S1 completes UX states and seed data, then lists assumptions for your approval.') }}</span>
        <textarea id="project-req" v-model="f.requirement" rows="3" required minlength="8" :placeholder="t('例如：做一个极简精品咖啡菜单与选购网站；或做一个支持状态筛选与详情抽屉的团队工单看板...', 'e.g. A minimal specialty coffee menu and ordering site, or a team kanban board with filters and detail drawer...')" aria-describedby="project-req-hint" data-error="project-req-error" class="ff-input text-sm resize-y"></textarea>
        <div id="project-req-error" class="ff-error-msg"><span role="img" :aria-label="t('错误', 'Error')">✕</span> {{ t('请提供至少 8 个字符的需求说明。', 'Please provide at least 8 characters describing your project.') }}</div>
      </div>

      <RequirementForkCard v-model="forkSelections" :assessment="forkAssessment" :dismissed="forksDismissed" @dismiss="forksDismissed = true" />
      <AestheticCoachBar v-if="f.requestedProfileId !== 'api-service'" :requirement="f.requirement" :design-notes="f.designNotes" :image-count="f.designImages.length" @append-design-note="handleAppendDesignNote" @open-image-picker="handleOpenMoodboardPicker" />
      <DesignCreativityControl v-if="f.requestedProfileId !== 'api-service'" v-model="f.designCreativity" id-prefix="create-creativity" />

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label for="profile-select" class="block text-sm font-medium mb-1">{{ t('技术栈 Profile', 'Stack Profile') }}</label>
          <select id="profile-select" v-model="f.requestedProfileId" class="ff-input text-xs">
            <option value="auto">{{ t('智能自动匹配', 'Auto-Match Stack') }}</option>
            <option v-for="p in profiles" :key="p.id" :value="p.id">{{ translateProfileMeta(p).name }}</option>
          </select>
        </div>
        <div>
          <div class="flex items-center justify-between mb-1">
            <label for="runner-select" class="block text-sm font-medium">{{ t('AI 执行引擎', 'AI Engine') }}</label>
            <button type="button" class="text-[11px] text-blue-600 dark:text-blue-400 hover:underline font-medium" @click="emit('openRunnerSettings')">{{ t('配置密钥 / Ollama', 'Keys / Ollama') }}</button>
          </div>
          <select id="runner-select" v-model="f.runnerId" class="ff-input text-xs" @change="userManuallyPickedRunner = true">
            <option v-for="r in runners" :key="r.id" :value="r.id" :disabled="!r.available">{{ translateRunnerName(r) }} {{ r.available ? t('· 就绪', '· Ready') : t('· 未配置', '· Unconfigured') }}</option>
          </select>
        </div>
        <div>
          <label for="sandbox-select" class="block text-sm font-medium mb-1">{{ t('执行沙箱隔离', 'Sandbox Isolation') }}</label>
          <select id="sandbox-select" v-model="f.sandboxMode" class="ff-input text-xs">
            <option value="host">{{ t('宿主机隔离目录 (Host)', 'Host Isolated Dir') }}</option>
            <option value="docker" :disabled="!dockerAvailable">{{ t('Docker 容器断网沙箱', 'Docker Offline Sandbox') }} {{ dockerAvailable ? t('· 就绪', '· Ready') : t('· 未启动', '· Unavailable') }}</option>
          </select>
        </div>
      </div>

      <DynamicStackPicker v-model="f.stackPreferences" :requirement="effectiveRequirement" :target-type="inferredTargetType" id-prefix="create-stack" />

      <div v-if="selectedRunnerMeta?.kind === 'builtin'" class="rounded-xl px-3.5 py-2.5 bg-blue-500/10 ring-1 ring-blue-500/25 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="text-[var(--text-muted)]">{{ t('当前选中的是 $0 离线流程演练引擎（使用固定示例骨架快速演示 S1–S6 机制）。如需按你的描述定制生成真实代码与创意 UI，请配置或切换 AI 模型。', 'Selected engine is the $0 offline demo sandbox. Configure an AI model to generate custom production code and UI.') }}</span>
        <button type="button" class="h-7 px-2.5 rounded-lg font-medium ff-btn-primary shrink-0" @click="emit('openRunnerSettings')">{{ t('去配置 AI 模型 / 本地 Ollama', 'Configure AI / Ollama') }}</button>
      </div>

      <div class="surface-subtle rounded-2xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-semibold">{{ t('人工审核卡点（默认仅在设计拍板与上线前确认，不频繁打扰）', 'Human Review Gates (design & release by default)') }}</span>
          <button type="button" class="h-7 px-2.5 rounded-lg text-xs font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25 ff-press" @click="applyUnattendedPreset">{{ t('一键切换云端无人值守', 'Unattended Mode') }}</button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="flex items-start gap-2.5 cursor-pointer text-sm"><input v-model="f.requireGate1" type="checkbox" class="mt-0.5 h-4 w-4" /><span><span class="font-medium block">{{ t('卡点 1：架构与 UI 设计稿确认（推荐）', 'Gate 1: Architecture & UI Prototype') }}</span><span class="text-xs text-[var(--text-muted)]">{{ t('S2 后审阅体验补全清单、交互原型并可一键进 Figma', 'Review UX list, prototype, and Figma export after S2') }}</span></span></label>
          <label class="flex items-start gap-2.5 cursor-pointer text-sm"><input v-model="f.requireGate2" type="checkbox" class="mt-0.5 h-4 w-4" /><span><span class="font-medium block">{{ t('卡点 2：预发验收与上线放行（推荐）', 'Gate 2: Staging & Release Sign-off') }}</span><span class="text-xs text-[var(--text-muted)]">{{ t('S5 四维验证通过后在线试玩确认再发布生产', 'Inspect live staging app & QA scores before release') }}</span></span></label>
        </div>
        <details class="text-xs pt-1 ff-hairline-t">
          <summary class="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)] select-none">{{ t(`更多精细卡点与自愈预算护栏（卡点 0 / 卡点 1.5 / 预算上限 $${f.maxBudgetUsd}）`, `Optional gates & guardrails (Gate 0 / Gate 1.5 / Budget $${f.maxBudgetUsd})`) }}</summary>
          <div class="pt-3 space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label class="flex items-start gap-2 cursor-pointer"><input v-model="f.requirePrdGate" type="checkbox" class="mt-0.5 h-4 w-4" /><span><span class="font-medium block">{{ t('卡点 0：S1 需求边界确认（可选）', 'Gate 0: S1 PRD Scope (Optional)') }}</span><span class="text-[11px] text-[var(--text-muted)]">{{ t('先确认 PRD 再进入 S2 架构与设计生成', 'Approve PRD before S2 architecture & design') }}</span></span></label>
              <label class="flex items-start gap-2 cursor-pointer"><input v-model="f.requireTestGate" type="checkbox" class="mt-0.5 h-4 w-4" /><span><span class="font-medium block">{{ t('卡点 1.5：S3 锁定验收测试确认（可选）', 'Gate 1.5: S3 Locked Tests (Optional)') }}</span><span class="text-[11px] text-[var(--text-muted)]">{{ t('S4 编码前先确认切片与 SHA-256 测试锁', 'Confirm slices & SHA-256 test locks before S4') }}</span></span></label>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 ff-hairline-t">
              <div class="flex items-center justify-between gap-2"><span>{{ t('自动修复轮次上限', 'Max Auto-Heal Rounds') }}</span><div class="flex items-center gap-1.5"><input v-model.number="f.maxRepairAttempts" type="number" min="1" max="8" :aria-label="t('最大自动修复轮次', 'Max repair rounds')" class="ff-input !w-16 text-center tabular-nums text-xs" /><span class="text-[var(--text-muted)]">{{ t('轮', 'rounds') }}</span></div></div>
              <div class="flex items-center justify-between gap-2"><span>{{ t('单次成本预算熔断', 'Cost Budget Cap') }}</span><div class="flex items-center gap-1.5"><span class="text-[var(--text-muted)]">$</span><input v-model.number="f.maxBudgetUsd" type="number" min="0.5" max="200" step="0.5" :aria-label="t('最大预算美元', 'Max budget USD')" class="ff-input !w-20 text-center tabular-nums text-xs" /></div></div>
            </div>
          </div>
        </details>
      </div>

      <details :open="designDetailsOpen || f.designMode === 'imported' || f.designImages.length > 0 || f.designNotes.trim().length > 0" class="rounded-2xl p-4 surface-subtle text-xs">
        <summary class="cursor-pointer font-semibold select-none">{{ t('导入已有设计稿参考图 / 情绪板 / 对标网址风格说明 / Figma Variables（可选 · 默认由 AI 自动原创设计）', 'Import Reference Images / Moodboard / Reference URL / Figma Variables (Optional)') }}</summary>
        <div class="pt-3 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label for="design-mode-select" class="font-medium">{{ t('UI 设计策略', 'Design Mode') }}</label>
            <select id="design-mode-select" v-model="f.designMode" class="ff-input text-xs sm:w-64">
              <option value="auto">{{ t('智能自动（新项目出原型 / 旧项目保原风）', 'Auto (Prototype / Preserve Existing)') }}</option>
              <option value="generate">{{ t('强制生成新项目设计原型', 'Generate New Prototype') }}</option>
              <option value="preserve-existing">{{ t('保持现有旧项目风格（不出新稿）', 'Preserve Existing Style') }}</option>
              <option value="imported">{{ t('使用导入的设计稿基线', 'Use Imported Design Baseline') }}</option>
            </select>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="design-files-input" class="block font-medium mb-1">{{ t('上传参考图（PNG / JPG / WebP，最多 4 张，≤ 4MB）', 'Upload Reference Images (PNG/JPG/WebP, max 4, ≤4MB)') }}</label>
              <input id="design-files-input" ref="designFileInputRef" type="file" accept="image/png,image/jpeg,image/webp" multiple class="sr-only" @change="handleDesignFilesSelected" />
              <div class="flex items-center gap-2.5">
                <button type="button" class="h-8 px-3 rounded-lg text-xs font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-500/25 ff-press shrink-0" @click="designFileInputRef?.click()">{{ t('选择文件', 'Choose Files') }}</button>
                <span class="text-xs text-[var(--text-muted)] truncate">{{ f.designImages.length > 0 ? t(`已选择 ${f.designImages.length} 张参考图`, `${f.designImages.length} file(s) selected`) : t('未选择任何文件', 'No file chosen') }}</span>
              </div>
              <div v-if="f.designImages.length > 0" class="mt-2">
                <label for="design-ref-kind" class="block text-[11px] text-[var(--text-muted)] mb-1">{{ t('参考图用途', 'Reference Usage') }}</label>
                <select id="design-ref-kind" v-model="f.referenceKind" class="ff-input text-xs">
                  <option value="exact-mockup">{{ t('精确设计稿（按图还原布局与配色）', 'Exact Mockup (match layout & palette)') }}</option>
                  <option value="style-moodboard">{{ t('风格情绪板（仅提取配色与气质）', 'Moodboard (extract palette & vibe)') }}</option>
                </select>
              </div>
              <p v-if="designUploadError" class="text-xs text-rose-600 dark:text-rose-400 mt-1">{{ designUploadError }}</p>
              <div v-if="f.designImages.length > 0" class="flex flex-wrap gap-2 mt-2">
                <div v-for="(img, idx) in f.designImages" :key="`${img.name}-${idx}`" class="relative group rounded-lg overflow-hidden ff-img-outline w-20 h-14 bg-black/5 dark:bg-white/5">
                  <img :src="img.dataUrl" :alt="img.label || img.name" class="w-full h-full object-cover" />
                  <button type="button" :aria-label="t('移除设计稿', 'Remove image')" class="absolute top-0.5 right-0.5 h-5 w-5 rounded-full bg-slate-900/80 text-white text-[10px] leading-none flex items-center justify-center ff-hit-40 ff-press" @click="f.designImages.splice(idx, 1)">✕</button>
                </div>
              </div>
            </div>
            <div class="space-y-2">
              <div>
                <label for="design-notes-input" class="block font-medium mb-1">{{ t('风格与对标网址补充说明（可选 · 支持贴 https:// 参考站自动提取配色 DNA）', 'Style Notes / Reference URL (Optional)') }}</label>
                <textarea id="design-notes-input" ref="designNotesInputRef" v-model="f.designNotes" rows="2" :placeholder="t('例如：参考 https://linear.app 的暗色玻璃层次，首屏加 3D 飞线地球仪与面积走势图...', 'e.g. Reference https://linear.app dark glass hierarchy with a 3D hero visual...')" class="ff-input text-xs resize-y"></textarea>
              </div>
              <div>
                <label for="design-tokens-input" class="block text-[11px] text-[var(--text-muted)] mb-1">{{ t('粘贴 Figma W3C Design Tokens JSON 或 :root CSS 变量（可选）', 'Figma W3C Design Tokens JSON or :root CSS (Optional)') }}</label>
                <textarea id="design-tokens-input" v-model="f.designTokensJson" rows="2" placeholder='{"color":{"primary":{"$value":"#1B5E5A"}}}' class="ff-input text-xs font-mono resize-y"></textarea>
              </div>
            </div>
          </div>
        </div>
      </details>

      <details :open="Boolean(f.repoUrl.trim()) || f.deployTarget !== 'local-sandbox'" class="rounded-2xl p-4 surface-subtle text-xs">
        <summary class="cursor-pointer font-semibold select-none">{{ t('高级工程配置：导入存量 Git 仓库、生产 CD 发布目标、移动端真机池与通知 Webhook（可选）', 'Advanced: Existing Git Repo, CD Deploy Target, Device Farm & Webhook (Optional)') }}</summary>
        <div class="pt-3 space-y-3.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label for="repo-url" class="block font-medium mb-1">{{ t('导入已有 Git 仓库（自动保原风格 + 增量门禁）', 'Existing Git Repo URL') }}</label><input id="repo-url" v-model="f.repoUrl" type="text" placeholder="https://github.com/org/repo.git" class="ff-input text-xs font-mono" /></div>
            <div>
              <label for="webhook-url" class="block font-medium mb-1">{{ t('飞书 / Slack 告警通知 Webhook', 'Notification Webhook (Feishu / Slack)') }}</label>
              <input id="webhook-url" v-model="f.webhookUrl" type="url" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." data-error="webhook-error" class="ff-input text-xs font-mono" />
              <div id="webhook-error" class="ff-error-msg"><span role="img" :aria-label="t('错误', 'Error')">✕</span> {{ t('请输入合法的 http(s) Webhook URL。', 'Enter a valid http(s) webhook URL.') }}</div>
            </div>
            <div><label for="app-start-cmd" class="block font-medium mb-1">{{ t('自定义起服命令（存量仓库可选）', 'Custom Boot Command (Optional)') }}</label><input id="app-start-cmd" v-model="f.appStartCommand" type="text" placeholder="npm run start / go run ./cmd/server" class="ff-input text-xs font-mono" /></div>
            <div><label for="app-health-path" class="block font-medium mb-1">{{ t('健康检查路径（默认 /api/health）', 'Health Check Path (default /api/health)') }}</label><input id="app-health-path" v-model="f.appHealthPath" type="text" placeholder="/api/health or /healthz" class="ff-input text-xs font-mono" /></div>
          </div>

          <div v-if="deployTargets.length > 0" class="rounded-xl p-3 bg-[var(--surface)]/70 space-y-2.5">
            <div><label for="deploy-target-select" class="block font-semibold mb-1">{{ t('目标部署环境', 'Deploy Target') }}</label><select id="deploy-target-select" v-model="f.deployTarget" class="ff-input text-xs"><option v-for="d in deployTargets" :key="d.id" :value="d.id">{{ translateDeployTarget(d).label }}</option></select></div>
            <div v-if="selectedDeployTargetMeta?.needsEndpoint"><label for="deploy-endpoint-input" class="block font-medium mb-1">{{ t('发布目标地址', 'Deploy Endpoint') }}</label><input id="deploy-endpoint-input" v-model="f.deployEndpoint" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" :placeholder="selectedDeployTargetMeta.endpointPlaceholder" class="ff-input text-xs font-mono" /></div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label for="git-delivery-mode" class="block font-medium mb-1">{{ t('Git 远端交付方式', 'Git Delivery Mode') }}</label><select id="git-delivery-mode" v-model="f.gitDeliveryMode" class="ff-input text-xs"><option value="direct-push">{{ t('直接推送 Release Tag', 'Push Release Tag') }}</option><option value="pull-request">{{ t('隔离分支 + 自动提 GitHub PR', 'Branch + Auto GitHub PR') }}</option></select></div>
              <div><label for="freeze-windows-input" class="block font-medium mb-1">{{ t('发布冻结窗规则（可选）', 'Freeze Windows (Optional)') }}</label><input id="freeze-windows-input" v-model="f.freezeWindows" type="text" placeholder="Fri 17:00-23:59,Sat 00:00-23:59" class="ff-input text-xs font-mono" /></div>
            </div>
            <label v-if="f.deployTarget === 'webhook-cd'" class="flex items-center gap-2 cursor-pointer"><input v-model="f.canaryEnabled" type="checkbox" class="h-4 w-4" /><span>{{ t('启用金丝雀灰度发布（10% 观测 → 100% 全量 / 异常撤回）', 'Enable Canary Rollout (10% → 100% / auto-revert)') }}</span></label>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label for="custom-test-cmd" class="block font-medium mb-1">{{ t('覆写测试命令（可选）', 'Test Command Override') }}</label><input id="custom-test-cmd" v-model="f.customTestCmd" type="text" placeholder="pytest / go test ./..." class="ff-input text-xs font-mono" /></div>
            <div><label for="custom-typecheck-cmd" class="block font-medium mb-1">{{ t('覆写类型检查命令（可选）', 'Typecheck Override') }}</label><input id="custom-typecheck-cmd" v-model="f.customTypecheckCmd" type="text" placeholder="go vet ./... (skip)" class="ff-input text-xs font-mono" /></div>
            <div><label for="custom-build-cmd" class="block font-medium mb-1">{{ t('覆写构建命令（可选）', 'Build Command Override') }}</label><input id="custom-build-cmd" v-model="f.customBuildCmd" type="text" placeholder="cargo build" class="ff-input text-xs font-mono" /></div>
            <div><label for="sandbox-image-input" class="block font-medium mb-1">{{ t('自定义 Docker 沙箱镜像（可选）', 'Custom Docker Image') }}</label><input id="sandbox-image-input" v-model="f.sandboxImage" type="text" placeholder="python:3.12-slim / golang:1.23-alpine" class="ff-input text-xs font-mono" /></div>
          </div>

          <div v-if="showMobileSection && mobileTestTargets.length > 0" class="rounded-xl p-3 bg-[var(--surface)]/70 space-y-2.5">
            <div><label for="mobile-target-select" class="block font-semibold mb-1">{{ t('移动端真机池策略（移动 App 生效）', 'Mobile Device Farm Policy') }}</label><select id="mobile-target-select" v-model="f.mobileTestTarget" class="ff-input text-xs"><option v-for="mt in mobileTestTargets" :key="mt.id" :value="mt.id">{{ translateMobileTarget(mt).label }}</option></select></div>
            <div v-if="selectedMobileTargetMeta?.needsEndpoint || f.mobileTestTarget === 'auto'"><input id="mobile-endpoint-input" v-model="f.mobileDeviceEndpoint" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" :placeholder="selectedMobileTargetMeta?.endpointPlaceholder ?? t('真机/真机池地址（留空自动兜底）', 'Device / farm endpoint (blank = auto fallback)')" class="ff-input text-xs font-mono" /></div>
            <label v-if="f.mobileTestTarget !== 'contract-only'" class="flex items-center gap-2 cursor-pointer"><input v-model="f.mobileStrictRealDevice" type="checkbox" class="h-4 w-4" /><span>{{ t('强制真机门禁（无真机在线时阻断发布）', 'Require real device (block release if offline)') }}</span></label>
          </div>
        </div>
      </details>

      <div class="flex items-center justify-end gap-2.5 pt-2">
        <button type="button" class="h-10 px-4 rounded-xl text-sm font-medium surface-subtle hover:opacity-90 ff-press" @click="dialogRef?.close()">{{ t('取消', 'Cancel') }}</button>
        <button type="submit" :disabled="submitting" class="h-10 px-5 rounded-xl text-sm font-medium ff-btn-primary disabled:opacity-50">{{ submitting ? t('入队启动中...', 'Starting...') : t('立即创建并开始构建', 'Create & Build') }}</button>
      </div>
    </form>
  </dialog>
</template>
