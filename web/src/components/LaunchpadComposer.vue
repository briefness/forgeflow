<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DesignUploadImageInput } from '../../../src/core/design-system.js';
import type { RunnerInfo } from '../../../src/core/runners/types.js';
import type { CreateProjectInput } from '../../../src/core/types.js';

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

const TERMINAL_OPTIONS: readonly {
  id: TerminalChoice;
  label: string;
  profileId: string;
  prefixHint: string;
}[] = [
  { id: 'web', label: 'Web 全栈', profileId: 'web-fullstack', prefixHint: '' },
  { id: 'miniprogram', label: '微信小程序', profileId: 'wechat-miniprogram', prefixHint: '微信小程序：' },
  { id: 'mobile', label: '移动 App', profileId: 'mobile-expo', prefixHint: '原生移动 App：' },
  { id: 'api', label: '后端 API', profileId: 'api-service', prefixHint: '' },
];

const STARTERS: readonly {
  label: string;
  terminal: TerminalChoice;
  name: string;
  prompt: string;
}[] = [
  {
    label: '手冲咖啡点单小程序',
    terminal: 'miniprogram',
    name: '山海手冲咖啡',
    prompt: '做一个极简手冲精品咖啡微信小程序，支持按产区与烘焙度筛选豆单、购物车加减、订单确认和门店自提。',
  },
  {
    label: '品牌官网与在线选购',
    terminal: 'web',
    name: '素器家居设计馆',
    prompt: '做一个高端极简建筑与家居设计品牌官网，包含首屏视觉舞台、产品画廊筛选、详情抽屉与心愿单。',
  },
  {
    label: '团队敏捷看板 SaaS',
    terminal: 'web',
    name: '北辰协作看板',
    prompt: '做一个轻量敏捷团队任务看板与迭代追踪工具，支持状态列切换、优先级筛选、详情侧栏与实时搜索。',
  },
];

const prompt = ref('');
const terminal = ref<TerminalChoice>('web');
const pickedName = ref('');
const images = ref<DesignUploadImageInput[]>([]);
const uploadError = ref<string | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);

const activeRunner = computed(() => {
  if (props.preferredRunnerId) {
    const pref = props.runners.find((r) => r.id === props.preferredRunnerId && r.available);
    if (pref) return pref;
  }
  return (
    props.runners.find((r) => r.kind !== 'builtin' && r.available) ??
    props.runners.find((r) => r.id === 'builtin-sandbox') ??
    props.runners[0] ??
    null
  );
});

const canSubmit = computed(() => props.canWrite && !props.submitting && prompt.value.trim().length >= 4);

function deriveProjectName(text: string): string {
  if (pickedName.value.trim()) return pickedName.value.trim();
  const cleaned = text
    .replace(/^(请|帮我|我想|做一个|开发一个|构建一个|设计一个|实现一个)+/, '')
    .replace(/[，。！？、；：,.!?;:\n].*$/, '')
    .trim();
  return (cleaned.slice(0, 18) || '新建工程项目').trim();
}

function applyStarter(item: (typeof STARTERS)[number]) {
  terminal.value = item.terminal;
  pickedName.value = item.name;
  prompt.value = item.prompt;
}

async function appendImageFiles(rawFiles: File[]) {
  uploadError.value = null;
  const files = rawFiles.filter((f) => f.type.startsWith('image/')).slice(0, Math.max(0, 4 - images.value.length));
  for (const file of files) {
    if (file.size > 4 * 1024 * 1024) {
      uploadError.value = `「${file.name || '剪贴板图片'}」超过 4MB 限制`;
      continue;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
    const label = file.name || `paste-${images.value.length + 1}.png`;
    images.value.push({ name: label, label, dataUrl });
  }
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
  if (files.length > 0) await appendImageFiles(files);
}

async function handlePaste(event: ClipboardEvent) {
  if (!props.canWrite || props.submitting) return;
  const items = Array.from(event.clipboardData?.items ?? []);
  const imageFiles = items
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((f): f is File => Boolean(f));
  if (imageFiles.length > 0) {
    event.preventDefault();
    await appendImageFiles(imageFiles);
  }
}

function removeImage(idx: number) {
  images.value.splice(idx, 1);
}

function submitPrompt() {
  if (!canSubmit.value) return;
  const raw = prompt.value.trim();
  const choice = TERMINAL_OPTIONS.find((o) => o.id === terminal.value) ?? TERMINAL_OPTIONS[0]!;
  const hasTerminalHint =
    terminal.value === 'miniprogram'
      ? /小程序|taro|uniapp|微信/i.test(raw)
      : terminal.value === 'mobile'
        ? /app|ios|android|移动端|flutter/i.test(raw)
        : true;
  const requirement = hasTerminalHint ? raw : `${choice.prefixHint}${raw}`;
  const runnerId = activeRunner.value?.id ?? 'builtin-sandbox';

  const payload: CreateProjectInput & { autoStart: boolean } = {
    name: deriveProjectName(raw),
    requirement,
    profileId: choice.profileId,
    targetType: 'greenfield',
    runnerId,
    sandboxMode: props.dockerAvailable ? 'docker' : 'local',
    requireGate0: false,
    requireGate1: true,
    requireGate1b: false,
    requireGate2: true,
    autoStart: true,
  };

  if (images.value.length > 0) {
    payload.designMode = 'imported';
    payload.designImport = {
      referenceKind: 'style-moodboard',
      images: [...images.value],
    };
  }

  emit('submit', payload);
}
</script>

<template>
  <div class="relative flex-1 min-h-0 flex flex-col items-center justify-center overflow-y-auto scroller px-4 py-8 sm:px-6 ff-dot-canvas">
    <!-- Ultra-restrained radial ambient spotlight -->
    <div
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(59,130,246,0.08),transparent_72%)] dark:bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(255,255,255,0.055),transparent_72%)]"
    ></div>
    <div class="relative w-full max-w-2xl space-y-6">
      <!-- Minimalist Eyebrow + Headline -->
      <div class="text-center space-y-2.5 ff-stagger-item">
        <button
          v-if="isAdmin"
          type="button"
          class="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-medium surface-card text-[var(--text-muted)] hover:text-[var(--text-primary)] ff-press"
          @click="emit('openRunnerSettings')"
        >
          <span
            class="h-1.5 w-1.5 rounded-full"
            :class="activeRunner && activeRunner.kind !== 'builtin' ? 'bg-emerald-500' : 'bg-amber-500'"
          ></span>
          <span>
            引擎：{{ activeRunner?.name ?? '未配置' }}
          </span>
          <span class="opacity-50">·</span>
          <span>切换模型</span>
        </button>

        <h1 class="text-2xl sm:text-[32px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
          想构建什么产品？
        </h1>
        <p class="text-[13px] text-[var(--text-muted)] max-w-lg mx-auto">
          描述需求或拖入参考图，自动完成架构设计、高保真原型、全栈实现与真机验收。
        </p>
      </div>

      <!-- Direct Interactive Prompt Composer (Drag & Drop + ⌘V Paste Enabled) -->
      <div
        class="surface-card rounded-2xl overflow-hidden transition-[box-shadow] duration-150 focus-within:ring-2 focus-within:ring-black/20 dark:focus-within:ring-white/25 ff-stagger-item ff-stagger-delay-1"
        :class="dragOver ? 'ring-2 ring-blue-500/70' : ''"
        @dragover.prevent="dragOver = true"
        @dragleave.self="dragOver = false"
        @drop.prevent="handleDrop"
      >
        <div class="p-4 pb-2">
          <label for="launchpad-prompt" class="visually-hidden">输入产品需求</label>
          <textarea
            id="launchpad-prompt"
            v-model="prompt"
            rows="3"
            :disabled="!canWrite || submitting"
            placeholder="例如：做一个极简手冲精品咖啡微信小程序，支持按产区筛选豆单、购物车与门店自提…（支持直接拖入或 ⌘V 粘贴参考截图）"
            class="w-full bg-transparent text-sm leading-relaxed resize-none outline-none placeholder:text-[var(--text-muted)]/75"
            @input="pickedName = ''"
            @paste="handlePaste"
            @keydown.meta.enter.prevent="submitPrompt"
            @keydown.ctrl.enter.prevent="submitPrompt"
          ></textarea>

          <!-- Uploaded Reference Thumbnails -->
          <div v-if="images.length > 0" class="flex flex-wrap gap-2 pt-2">
            <div
              v-for="(img, idx) in images"
              :key="`${img.name}-${idx}`"
              class="relative w-14 h-11 rounded-lg overflow-hidden ff-img-outline"
            >
              <img :src="img.dataUrl" :alt="img.name" class="w-full h-full object-cover" />
              <button
                type="button"
                aria-label="移除参考图"
                class="ff-hit-40 ff-press absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/75 text-white text-[9px] grid place-items-center"
                @click="removeImage(idx)"
              >
                ✕
              </button>
            </div>
          </div>
          <p v-if="uploadError" class="text-[11px] text-rose-500 mt-1">{{ uploadError }}</p>
        </div>

        <!-- Composer Action Bar -->
        <div class="px-3 py-2.5 ff-hairline-t flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-elevated)]/45">
          <div class="flex flex-wrap items-center gap-1">
            <!-- Terminal Segmented Pills -->
            <div class="inline-flex items-center p-0.5 rounded-lg bg-black/[0.04] dark:bg-white/[0.05]">
              <button
                v-for="opt in TERMINAL_OPTIONS"
                :key="opt.id"
                type="button"
                class="h-7 px-2.5 rounded-md text-[11px] font-medium ff-press"
                :class="
                  terminal === opt.id
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                "
                @click="terminal = opt.id"
              >
                {{ opt.label }}
              </button>
            </div>

            <!-- Attach Reference Image -->
            <input
              ref="fileInputRef"
              type="file"
              accept="image/*"
              multiple
              class="hidden"
              @change="handleImagePick"
            />
            <button
              v-if="canWrite"
              type="button"
              title="上传参考截图 / 设计稿（最多 4 张）"
              aria-label="上传参考图"
              class="h-7 px-2 rounded-lg text-[11px] font-medium ff-btn-ghost inline-flex items-center gap-1"
              @click="fileInputRef?.click()"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="m21 15-5-5L5 21" />
              </svg>
              <span class="hidden sm:inline">参考图</span>
            </button>

            <!-- Advanced Modal Trigger -->
            <button
              v-if="canWrite"
              type="button"
              class="h-7 px-2 rounded-lg text-[11px] font-medium ff-btn-ghost"
              @click="emit('openAdvancedModal')"
            >
              高级配置…
            </button>
          </div>

          <div class="flex items-center gap-2">
            <span class="hidden sm:inline text-[11px] text-[var(--text-muted)]">
              <span class="ff-kbd">⌘↵</span>
            </span>
            <button
              type="button"
              :disabled="!canSubmit"
              class="h-8 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-40 inline-flex items-center gap-1.5"
              @click="submitPrompt"
            >
              <span>{{ submitting ? '创建中…' : '开始构建' }}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <path d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <!-- Quiet 1-Click Starters -->
      <div class="flex flex-wrap items-center justify-center gap-2 ff-stagger-item ff-stagger-delay-2">
        <button
          v-for="item in STARTERS"
          :key="item.label"
          type="button"
          class="h-7 px-3 rounded-full text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] surface-subtle hover:bg-black/[0.04] dark:hover:bg-white/[0.06] ff-press inline-flex items-center gap-1.5"
          @click="applyStarter(item)"
        >
          <span>{{ item.label }}</span>
          <span class="opacity-45">↗</span>
        </button>
      </div>
    </div>
  </div>
</template>
