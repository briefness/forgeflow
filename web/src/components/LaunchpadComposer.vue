<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DesignUploadImageInput } from '../../../src/core/design-system.js';
import type { RunnerInfo } from '../../../src/core/runners/types.js';
import type { CreateProjectInput } from '../../../src/core/types.js';
import { readDesignImageFiles } from '../lib/form-a11y.js';
import { t } from '../i18n/index.js';
import { translateRunnerName } from '../i18n/meta-translations.js';
import DesignCreativityControl from './DesignCreativityControl.vue';

const props = defineProps<{
  canWrite: boolean;
  isAdmin: boolean;
  submitting: boolean;
  runners: RunnerInfo[];
  preferredRunnerId?: string | null;
  dockerAvailable: boolean;
}>();

const emit = defineEmits<{
  submit: [payload: CreateProjectInput & { autoStart: boolean }];
  openAdvancedModal: [];
  openRunnerSettings: [];
}>();

type TerminalChoice = 'web' | 'miniprogram' | 'mobile' | 'api';

const terminalOptions = computed<{ id: TerminalChoice; label: string; profileId: string; prefixHint: string }[]>(() => [
  { id: 'web', label: t('Web 全栈', 'Web Full-Stack'), profileId: 'web-fullstack', prefixHint: '' },
  { id: 'miniprogram', label: t('微信小程序', 'Mini-Program'), profileId: 'auto', prefixHint: t('微信小程序：', 'WeChat Mini-Program: ') },
  { id: 'mobile', label: t('移动 App', 'Mobile App'), profileId: 'mobile-expo', prefixHint: t('原生移动 App：', 'Mobile App: ') },
  { id: 'api', label: t('后端 API', 'Backend API'), profileId: 'api-service', prefixHint: '' },
]);

const starters = computed<{ label: string; terminal: TerminalChoice; name: string; prompt: string }[]>(() => [
  {
    label: t('手冲咖啡点单小程序', 'Coffee Order Mini-App'),
    terminal: 'miniprogram',
    name: t('山海手冲咖啡', 'RoastCraft Coffee'),
    prompt: t(
      '做一个极简手冲精品咖啡微信小程序，支持按产区与烘焙度筛选豆单、购物车加减、订单确认和门店自提。',
      'Build a minimal specialty pour-over coffee mini-program with origin & roast filtering, cart quantity controls, order confirmation, and store pickup.'
    ),
  },
  {
    label: t('品牌官网与在线选购', 'Brand Storefront'),
    terminal: 'web',
    name: t('素器家居设计馆', 'Atelier Homeware'),
    prompt: t(
      '做一个高端极简建筑与家居设计品牌官网，包含首屏视觉舞台、产品画廊筛选、详情抽屉与心愿单。',
      'Build a minimal architectural homeware brand storefront featuring an editorial hero stage, filterable gallery, detail drawer, and wishlist.'
    ),
  },
  {
    label: t('团队敏捷看板 SaaS', 'Agile Kanban SaaS'),
    terminal: 'web',
    name: t('北辰协作看板', 'NorthStar Board'),
    prompt: t(
      '做一个轻量敏捷团队任务看板与迭代追踪工具，支持状态列切换、优先级筛选、详情侧栏与实时搜索。',
      'Build a lightweight agile team task board & sprint tracker with status columns, priority filters, detail sidebar, and instant search.'
    ),
  },
]);

const prompt = ref('');
const terminal = ref<TerminalChoice>('web');
const designCreativity = ref(50);
const creativityPopoverOpen = ref(false);
const pickedName = ref('');
const images = ref<DesignUploadImageInput[]>([]);
const referenceKind = ref<'style-moodboard' | 'exact-mockup'>('style-moodboard');
const uploadError = ref<string | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);

const activeRunner = computed(() => {
  const pref = props.preferredRunnerId && props.runners.find((r) => r.id === props.preferredRunnerId && r.available);
  return pref
    || props.runners.find((r) => r.kind === 'api' && r.configSource === 'web-ui' && r.available)
    || props.runners.find((r) => r.kind !== 'builtin' && r.available)
    || props.runners.find((r) => r.id === 'builtin-sandbox')
    || props.runners[0] || null;
});
const canSubmit = computed(() => props.canWrite && !props.submitting && prompt.value.trim().length >= 4);

function deriveProjectName(text: string): string {
  if (pickedName.value.trim()) return pickedName.value.trim();
  const cleaned = text.replace(/^(请|帮我|我想|做一个|开发一个|构建一个|设计一个|实现一个)+/, '').replace(/[，。！？、；：,.!?;:\n].*$/, '').trim();
  return (cleaned.slice(0, 18) || t('新建工程项目', 'New Project')).trim();
}

async function appendImageFiles(rawFiles: File[]) {
  const imgFiles = rawFiles.filter((f) => f.type.startsWith('image/'));
  const { added, error } = await readDesignImageFiles(imgFiles, images.value.length);
  uploadError.value = error;
  images.value.push(...added);
}

async function handleImagePick(event: Event) {
  const input = event.target as HTMLInputElement;
  await appendImageFiles(Array.from(input.files ?? []));
  input.value = '';
}

async function handleDrop(event: DragEvent) {
  dragOver.value = false;
  if (!props.canWrite || props.submitting) return;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length) await appendImageFiles(files);
}

async function handlePaste(event: ClipboardEvent) {
  if (!props.canWrite || props.submitting) return;
  const files = Array.from(event.clipboardData?.items ?? [])
    .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
    .map((i) => i.getAsFile())
    .filter((f): f is File => Boolean(f));
  if (files.length) { event.preventDefault(); await appendImageFiles(files); }
}

function submitPrompt() {
  if (!canSubmit.value) return;
  const raw = prompt.value.trim();
  const choice = terminalOptions.value.find((o) => o.id === terminal.value) ?? terminalOptions.value[0]!;
  const hasHint = terminal.value === 'miniprogram' ? /小程序|taro|uniapp|微信/i.test(raw) : terminal.value === 'mobile' ? /app|ios|android|移动端|flutter/i.test(raw) : true;
  const payload: CreateProjectInput & { autoStart: boolean } = {
    name: deriveProjectName(raw),
    requirement: hasHint ? raw : `${choice.prefixHint}${raw}`,
    requestedProfileId: choice.profileId,
    designCreativity: designCreativity.value,
    runnerId: activeRunner.value?.id ?? 'builtin-sandbox',
    sandboxMode: props.dockerAvailable ? 'docker' : 'host',
    requirePrdGate: false,
    requireGate1: true,
    requireTestGate: false,
    requireGate2: true,
    autoStart: true,
  };
  if (images.value.length > 0) {
    payload.designMode = 'imported';
    payload.designImport = { referenceKind: referenceKind.value, images: [...images.value] };
  }
  emit('submit', payload);
}
</script>

<template>
  <div class="relative flex-1 min-h-0 flex flex-col items-center justify-center overflow-y-auto scroller px-4 py-8 sm:px-6 ff-dot-canvas">
    <div aria-hidden="true" class="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(59,130,246,0.08),transparent_72%)] dark:bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(255,255,255,0.055),transparent_72%)]"></div>
    <div class="relative w-full max-w-2xl space-y-6">
      <div class="text-center space-y-2.5 ff-stagger-item">
        <button v-if="isAdmin" type="button" class="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-medium surface-card text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press" @click="emit('openRunnerSettings')">
          <span class="h-1.5 w-1.5 rounded-full" :class="activeRunner && activeRunner.kind !== 'builtin' ? 'bg-emerald-500' : 'bg-amber-500'"></span>
          <span>{{ t('引擎：', 'Model: ') }}{{ activeRunner ? translateRunnerName(activeRunner) : t('未配置', 'Unconfigured') }}</span><span class="opacity-50">·</span><span>{{ t('切换模型', 'Switch') }}</span>
        </button>
        <h1 class="text-2xl sm:text-[32px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">{{ t('想构建什么产品？', 'What would you like to build?') }}</h1>
        <p class="text-[13px] text-[var(--text-muted)] max-w-lg mx-auto">{{ t('描述需求或拖入参考图，自动完成架构设计、高保真原型、全栈实现与真机验收。', 'Describe your product or drop reference images — ForgeFlow handles architecture, prototype, full-stack code, and QA.') }}</p>
      </div>

      <div class="surface-card rounded-2xl overflow-hidden transition-[box-shadow] duration-150 focus-within:ring-2 focus-within:ring-black/20 dark:focus-within:ring-white/25 ff-stagger-item ff-stagger-delay-1" :class="dragOver ? 'ring-2 ring-blue-500/70' : ''" @dragover.prevent="dragOver = true" @dragleave.self="dragOver = false" @drop.prevent="handleDrop">
        <div class="p-4 pb-2">
          <label for="launchpad-prompt" class="visually-hidden">{{ t('输入产品需求', 'Product requirement') }}</label>
          <textarea id="launchpad-prompt" v-model="prompt" rows="3" :disabled="!canWrite || submitting" :placeholder="t('例如：做一个极简手冲精品咖啡微信小程序，支持按产区筛选豆单、购物车与门店自提…（支持直接拖入或 ⌘V 粘贴参考截图）', 'e.g. Build a minimal coffee ordering app with roast filtering, cart, and pickup… (drop or ⌘V paste screenshots)')" class="w-full bg-transparent text-sm leading-relaxed resize-none outline-none placeholder:text-[var(--text-muted)]/75" @input="pickedName = ''" @paste="handlePaste" @keydown.meta.enter.prevent="submitPrompt" @keydown.ctrl.enter.prevent="submitPrompt"></textarea>
          <div v-if="images.length" class="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div class="flex flex-wrap gap-2">
              <div v-for="(img, idx) in images" :key="`${img.name}-${idx}`" class="relative w-14 h-11 rounded-lg overflow-hidden ff-img-outline">
                <img :src="img.dataUrl" :alt="img.name" class="w-full h-full object-cover" />
                <button type="button" :aria-label="t('移除参考图', 'Remove image')" class="ff-press absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/75 hover:bg-rose-600 text-white text-[9px] grid place-items-center" @click="images.splice(idx, 1)">✕</button>
              </div>
            </div>
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.045] dark:bg-white/[0.06] text-[10.5px]">
              <button type="button" class="h-6 px-2 rounded-md font-medium ff-press" :class="referenceKind === 'style-moodboard' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="referenceKind = 'style-moodboard'">{{ t('参考风格氛围', 'Moodboard') }}</button>
              <button type="button" class="h-6 px-2 rounded-md font-medium ff-press" :class="referenceKind === 'exact-mockup' ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)]'" @click="referenceKind = 'exact-mockup'">{{ t('1:1 还原设计稿', 'Exact Mockup') }}</button>
            </div>
          </div>
          <p v-if="uploadError" class="text-[11px] text-rose-500 mt-1">{{ uploadError }}</p>
        </div>

        <div class="px-3 py-2.5 ff-hairline-t flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-elevated)]/45">
          <div class="flex flex-wrap items-center gap-1">
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.04] dark:bg-white/[0.05]">
              <button v-for="opt in terminalOptions" :key="opt.id" type="button" class="h-7 px-2.5 rounded-md text-[11px] font-medium ff-press" :class="terminal === opt.id ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'" @click="terminal = opt.id">{{ opt.label }}</button>
            </div>
            <input ref="fileInputRef" type="file" accept="image/*" multiple class="hidden" @change="handleImagePick" />
            <div v-if="terminal !== 'api'" class="relative">
              <button type="button" :title="t('调节设计创意度（默认 50 为均衡旗舰，调高释放更强创意与 3D 叙事）', 'Adjust design creativity (50 default balanced, higher for bolder art direction)')" :aria-expanded="creativityPopoverOpen" class="h-7 px-2 rounded-lg text-[11px] font-medium ff-btn-ghost inline-flex items-center gap-1 tabular-nums" :class="designCreativity !== 50 ? 'text-amber-700 dark:text-amber-300 bg-amber-500/12' : ''" @click="creativityPopoverOpen = !creativityPopoverOpen">
                <span>{{ t(`创意度 ${designCreativity}`, `Creativity ${designCreativity}`) }}</span>
              </button>
              <div v-if="creativityPopoverOpen" class="absolute left-0 bottom-full mb-2 w-72 rounded-2xl surface-card shadow-2xl p-3 z-40">
                <DesignCreativityControl v-model="designCreativity" compact id-prefix="launchpad-creativity" />
              </div>
            </div>
            <button v-if="canWrite" type="button" :title="t('上传参考截图 / 设计稿（最多 4 张）', 'Upload reference screenshots (up to 4)')" :aria-label="t('上传参考图', 'Upload reference image')" class="h-7 px-2 rounded-lg text-[11px] font-medium ff-btn-ghost inline-flex items-center gap-1" @click="fileInputRef?.click()">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></svg>
              <span class="hidden sm:inline">{{ t('参考图', 'Images') }}</span>
            </button>
            <button v-if="canWrite" type="button" class="h-7 px-2 rounded-lg text-[11px] font-medium ff-btn-ghost" @click="emit('openAdvancedModal')">{{ t('高级配置…', 'Advanced…') }}</button>
          </div>
          <div class="flex items-center gap-2">
            <span class="hidden sm:inline text-[11px] text-[var(--text-muted)]"><span class="ff-kbd">⌘↵</span></span>
            <button type="button" :disabled="!canSubmit" class="h-8 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-40 inline-flex items-center gap-1.5" @click="submitPrompt">
              <span>{{ submitting ? t('创建中…', 'Creating…') : t('开始构建', 'Build Now') }}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
            </button>
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-2 ff-stagger-item ff-stagger-delay-2">
        <button v-for="item in starters" :key="item.label" type="button" class="h-7 px-3 rounded-full text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] surface-subtle hover:bg-black/[0.04] dark:hover:bg-white/[0.06] ff-press inline-flex items-center gap-1.5" @click="terminal = item.terminal; pickedName = item.name; prompt = item.prompt">
          <span>{{ item.label }}</span><span class="opacity-45">↗</span>
        </button>
      </div>
    </div>
  </div>
</template>
