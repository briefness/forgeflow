<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';
import { t } from '../i18n/index.js';

type TasteRule = { id: string; text: string; category: string; source: string; createdAt: string };
type InspirationItem = { id: string; name: string; sourceUrl: string; category: string; tags: string[]; dna: Record<string, unknown>; crossDomainNote: string; createdAt: string };

const props = defineProps<{ open: boolean; canWrite: boolean }>();
const emit = defineEmits<{ close: [] }>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const activeTab = ref<'taste' | 'inspirations' | 'image-gen'>('taste');
const loading = ref(false);
const saving = ref(false);
const extracting = ref(false);
const notice = ref<string | null>(null);
const errorMsg = ref<string | null>(null);

const likes = ref<TasteRule[]>([]);
const dislikes = ref<TasteRule[]>([]);
const customMarkdown = ref('');
const newRuleKind = ref<'like' | 'dislike'>('like');
const newRuleText = ref('');

const inspirations = ref<InspirationItem[]>([]);
const inspForm = reactive({ url: '', name: '', category: 'editorial', crossDomainNote: '' });

const imgForm = reactive({
  enabled: false,
  provider: 'openai' as 'openai' | 'gemini' | 'openai-compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-image-1',
  apiKey: '',
  clearApiKey: false,
  hasApiKey: false,
  maskedKeyHint: null as string | null,
});

let cleanupDismiss: (() => void) | null = null;
onMounted(() => { if (dialogRef.value) cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value); });
onBeforeUnmount(() => cleanupDismiss?.());

async function loadAll() {
  loading.value = true;
  errorMsg.value = null;
  try {
    const [tasteRes, inspRes, imgRes] = await Promise.all([
      api.getTasteProfile(),
      api.listInspirations(),
      api.getImageGenSettings(),
    ]);
    likes.value = tasteRes.profile.likes;
    dislikes.value = tasteRes.profile.dislikes;
    customMarkdown.value = tasteRes.profile.customMarkdown;
    inspirations.value = inspRes.inspirations;
    Object.assign(imgForm, {
      enabled: imgRes.settings.enabled,
      provider: imgRes.settings.provider,
      baseUrl: imgRes.settings.baseUrl,
      model: imgRes.settings.model,
      hasApiKey: imgRes.settings.hasApiKey,
      maskedKeyHint: imgRes.settings.maskedKeyHint,
      apiKey: '',
      clearApiKey: false,
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('加载审美档案失败', 'Failed to load taste studio');
  } finally {
    loading.value = false;
  }
}

watch(() => props.open, (isOpen) => {
  const d = dialogRef.value;
  if (!d) return;
  if (isOpen && !d.open) {
    notice.value = errorMsg.value = null;
    d.showModal();
    void loadAll();
  } else if (!isOpen && d.open) {
    d.close();
  }
});

function addManualRule() {
  const txt = newRuleText.value.trim();
  if (!txt) return;
  const rule: TasteRule = { id: `m-${Date.now()}`, text: txt, category: 'craft', source: 'manual', createdAt: new Date().toISOString() };
  if (newRuleKind.value === 'like') likes.value = [...likes.value, rule];
  else dislikes.value = [...dislikes.value, rule];
  newRuleText.value = '';
}

function removeRule(kind: 'like' | 'dislike', id: string) {
  if (kind === 'like') likes.value = likes.value.filter((r) => r.id !== id);
  else dislikes.value = dislikes.value.filter((r) => r.id !== id);
}

async function saveTaste() {
  saving.value = true; notice.value = errorMsg.value = null;
  try {
    const res = await api.saveTasteProfile({ likes: likes.value, dislikes: dislikes.value, customMarkdown: customMarkdown.value });
    likes.value = res.profile.likes; dislikes.value = res.profile.dislikes; customMarkdown.value = res.profile.customMarkdown;
    notice.value = t('已保存并同步写入 TASTE.md', 'Saved and mirrored to TASTE.md');
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('保存失败', 'Save failed');
  } finally { saving.value = false; }
}

async function handleExtractInspiration() {
  if (!inspForm.url.trim()) return;
  extracting.value = true; notice.value = errorMsg.value = null;
  try {
    const res = await api.extractInspiration({ url: inspForm.url.trim(), name: inspForm.name.trim() || undefined, category: inspForm.category, crossDomainNote: inspForm.crossDomainNote.trim() });
    inspirations.value = res.inspirations;
    inspForm.url = inspForm.name = inspForm.crossDomainNote = '';
    notice.value = t('已提取参考网站视觉 DNA 并入库', 'Extracted visual DNA and saved to library');
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('提取失败', 'Extraction failed');
  } finally { extracting.value = false; }
}

async function handleDeleteInspiration(id: string) {
  try {
    const res = await api.deleteInspiration(id);
    inspirations.value = res.inspirations;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('删除失败', 'Delete failed');
  }
}

async function saveImageGen() {
  saving.value = true; notice.value = errorMsg.value = null;
  try {
    const res = await api.saveImageGenSettings({
      enabled: imgForm.enabled,
      provider: imgForm.provider,
      baseUrl: imgForm.baseUrl.trim(),
      model: imgForm.model.trim(),
      apiKey: imgForm.apiKey.trim() || undefined,
      clearApiKey: imgForm.clearApiKey,
    });
    imgForm.hasApiKey = res.settings.hasApiKey;
    imgForm.maskedKeyHint = res.settings.maskedKeyHint;
    imgForm.apiKey = '';
    imgForm.clearApiKey = false;
    notice.value = t('已保存生图模型配置（密钥已加密存储）', 'Saved image generation config (key encrypted at rest)');
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t('保存失败', 'Save failed');
  } finally { saving.value = false; }
}
</script>

<template>
  <dialog ref="dialogRef" class="w-full max-w-2xl rounded-2xl surface-card shadow-2xl p-0 backdrop:bg-black/50 text-[var(--text-primary)]" @close="emit('close')">
    <div class="px-5 py-4 ff-hairline-b flex items-center justify-between gap-2">
      <div>
        <h2 class="text-sm font-semibold m-0">{{ t('审美基因与灵感工作室', 'Taste & Inspiration Studio') }}</h2>
        <p class="text-[11px] text-[var(--text-muted)] m-0 mt-0.5">{{ t('管理 TASTE.md 个人偏好、跨界视觉灵感库与可选本地生图引擎', 'Manage TASTE.md preferences, cross-domain inspirations, and optional local image generation') }}</p>
      </div>
      <button type="button" :aria-label="t('关闭', 'Close')" class="h-8 w-8 rounded-lg ff-btn-ghost grid place-items-center" @click="dialogRef?.close()">✕</button>
    </div>

    <div class="px-5 pt-3 ff-hairline-b flex items-center gap-1">
      <button
        v-for="tab in ([['taste', t('个人审美基因 (TASTE.md)', 'Taste Profile')], ['inspirations', t('跨界灵感库', 'Inspirations')], ['image-gen', t('可选生图资产', 'Image Gen')]] as const)"
        :key="tab[0]"
        type="button"
        class="h-8 px-3 rounded-t-lg text-xs font-medium border-b-2 transition-colors"
        :class="activeTab === tab[0] ? 'border-[var(--text-primary)] text-[var(--text-primary)]' : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
        @click="activeTab = tab[0]"
      >{{ tab[1] }}</button>
    </div>

    <div class="p-5 max-h-[68dvh] overflow-y-auto scroller space-y-4 text-xs">
      <div v-if="errorMsg" class="rounded-lg px-3 py-2 bg-rose-500/10 text-rose-600 dark:text-rose-400">{{ errorMsg }}</div>
      <div v-if="notice" class="rounded-lg px-3 py-2 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">{{ notice }}</div>

      <div v-if="loading" class="py-8 text-center text-[var(--text-muted)]">{{ t('加载中…', 'Loading…') }}</div>

      <template v-else-if="activeTab === 'taste'">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="rounded-xl p-3 surface-subtle space-y-2">
            <div class="font-semibold text-emerald-700 dark:text-emerald-300">{{ t(`喜欢 / 保留 (${likes.length})`, `Likes / Keep (${likes.length})`) }}</div>
            <div class="flex flex-wrap gap-1.5">
              <span v-for="r in likes" :key="r.id" class="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-500/12 text-emerald-800 dark:text-emerald-200 text-[11px]">
                <span>{{ r.text }}</span>
                <button v-if="canWrite" type="button" class="opacity-60 hover:opacity-100" @click="removeRule('like', r.id)">×</button>
              </span>
              <span v-if="!likes.length" class="text-[11px] text-[var(--text-muted)]">{{ t('批准或批注后会自动学习，也可手动添加', 'Auto-learned from gate reviews or add manually') }}</span>
            </div>
          </div>
          <div class="rounded-xl p-3 surface-subtle space-y-2">
            <div class="font-semibold text-rose-600 dark:text-rose-400">{{ t(`避免 / 拒绝 (${dislikes.length})`, `Dislikes / Avoid (${dislikes.length})`) }}</div>
            <div class="flex flex-wrap gap-1.5">
              <span v-for="r in dislikes" :key="r.id" class="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 text-[11px]">
                <span>{{ r.text }}</span>
                <button v-if="canWrite" type="button" class="opacity-60 hover:opacity-100" @click="removeRule('dislike', r.id)">×</button>
              </span>
              <span v-if="!dislikes.length" class="text-[11px] text-[var(--text-muted)]">{{ t('暂无忌口条目', 'No avoid rules yet') }}</span>
            </div>
          </div>
        </div>

        <div v-if="canWrite" class="flex items-center gap-2">
          <select v-model="newRuleKind" class="ff-select !w-28 !h-8 text-xs">
            <option value="like">{{ t('喜欢', 'Like') }}</option>
            <option value="dislike">{{ t('避免', 'Avoid') }}</option>
          </select>
          <input v-model="newRuleText" type="text" class="ff-input !h-8 flex-1 text-xs" :placeholder="t('例：偏好大留白与棉纸质感 / 不要霓虹紫发光', 'e.g. Spacious archival paper / Avoid neon purple glows')" @keydown.enter.prevent="addManualRule" />
          <button type="button" class="h-8 px-3 rounded-lg surface-subtle hover:bg-black/[0.06] dark:hover:bg-white/[0.08] font-medium shrink-0" @click="addManualRule">{{ t('添加', 'Add') }}</button>
        </div>

        <div class="space-y-1">
          <label for="taste-md" class="font-medium text-[var(--text-muted)]">{{ t('补充审美笔记（Markdown）', 'Custom Taste Notes (Markdown)') }}</label>
          <textarea id="taste-md" v-model="customMarkdown" rows="4" :disabled="!canWrite" class="ff-input text-xs font-mono" :placeholder="t('记录你最看重的高级感原则，每次 S2 构思自动注入…', 'Write personal taste principles injected into every S2 ideation pass…')"></textarea>
        </div>

        <div class="flex justify-end">
          <button v-if="canWrite" type="button" :disabled="saving" class="h-8 px-4 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="saveTaste">{{ saving ? t('保存中…', 'Saving…') : t('保存 TASTE.md', 'Save TASTE.md') }}</button>
        </div>
      </template>

      <template v-else-if="activeTab === 'inspirations'">
        <div v-if="canWrite" class="rounded-xl p-3.5 surface-subtle space-y-2.5">
          <div class="font-semibold">{{ t('从参考网址提取视觉 DNA 入库', 'Extract Visual DNA from Public HTTPS URL') }}</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input v-model="inspForm.url" type="url" class="ff-input !h-8 text-xs sm:col-span-2" placeholder="https://linear.app" />
            <input v-model="inspForm.name" type="text" class="ff-input !h-8 text-xs" :placeholder="t('灵感名称（可选）', 'Name (optional)')" />
            <select v-model="inspForm.category" class="ff-select !h-8 text-xs">
              <option value="editorial">{{ t('杂志 / 画册 / 建筑', 'Editorial / Arch') }}</option>
              <option value="devtools">{{ t('开发者 / AI / SaaS', 'DevTools / AI') }}</option>
              <option value="commerce">{{ t('消费 / 时尚 / 咖啡', 'Commerce / Brand') }}</option>
              <option value="finance">{{ t('金融 / 精密仪器', 'Finance / Precision') }}</option>
              <option value="general">{{ t('通用灵感', 'General') }}</option>
            </select>
            <input v-model="inspForm.crossDomainNote" type="text" class="ff-input !h-8 text-xs sm:col-span-2" :placeholder="t('借鉴点备注：例“喜欢它的发丝线栅格与冷暖灰对比”', 'What to borrow: e.g. hairline grid and warm-cool contrast')" />
          </div>
          <div class="flex justify-end">
            <button type="button" :disabled="extracting || !inspForm.url.trim()" class="h-8 px-3.5 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="handleExtractInspiration">{{ extracting ? t('提取中…', 'Extracting…') : t('提取并收藏', 'Extract & Save') }}</button>
          </div>
        </div>

        <div v-if="!inspirations.length" class="py-6 text-center text-[var(--text-muted)]">{{ t('暂无收藏灵感。高创意度时会自动跨界借用这里的视觉基因。', 'No inspirations saved yet. High creativity cross-pollinates visual DNA from this library.') }}</div>
        <div v-else class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div v-for="item in inspirations" :key="item.id" class="rounded-xl p-3 surface-subtle space-y-1.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="font-semibold truncate">{{ item.name }}</div>
                <div class="text-[10px] text-[var(--text-muted)] truncate">{{ item.category }} · {{ item.sourceUrl }}</div>
              </div>
              <button v-if="canWrite" type="button" class="text-[11px] text-[var(--text-muted)] hover:text-rose-500 shrink-0" @click="handleDeleteInspiration(item.id)">✕</button>
            </div>
            <div class="flex items-center gap-1.5">
              <span v-for="c in [String(item.dna.backgroundColor || ''), String(item.dna.accentColor || '')].filter(Boolean)" :key="c" class="w-3 h-3 rounded-full ff-img-outline" :style="{ backgroundColor: c }"></span>
              <span class="text-[10px] font-mono text-[var(--text-muted)]">{{ item.dna.polarity || '—' }} · {{ item.dna.heroLayout || '—' }}</span>
            </div>
            <p v-if="item.crossDomainNote" class="m-0 text-[10px] text-[var(--text-muted)]">{{ item.crossDomainNote }}</p>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="rounded-xl p-3.5 surface-subtle space-y-3">
          <label class="flex items-center justify-between gap-2 cursor-pointer">
            <div>
              <div class="font-semibold">{{ t('启用色调对齐本地主视觉生图', 'Enable Color-Aligned Local Image Generation') }}</div>
              <div class="text-[11px] text-[var(--text-muted)]">{{ t('仅在消费/咖啡/时尚/硬件/建筑等实体类目按需生成并本地落盘（离线零外链）', 'Only invoked for visual consumer/editorial/hardware domains; saved locally offline') }}</div>
            </div>
            <input v-model="imgForm.enabled" type="checkbox" :disabled="!canWrite" class="h-4 w-4 accent-[var(--text-primary)]" />
          </label>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label for="img-prov" class="text-[10px] text-[var(--text-muted)]">Provider</label>
              <select id="img-prov" v-model="imgForm.provider" :disabled="!canWrite" class="ff-select !h-8 text-xs mt-0.5">
                <option value="openai">OpenAI (gpt-image-1)</option>
                <option value="gemini">Gemini (gemini-2.5-flash-image)</option>
                <option value="openai-compatible">OpenAI-Compatible</option>
              </select>
            </div>
            <div>
              <label for="img-model" class="text-[10px] text-[var(--text-muted)]">Model</label>
              <input id="img-model" v-model="imgForm.model" type="text" :disabled="!canWrite" class="ff-input !h-8 text-xs mt-0.5" />
            </div>
            <div class="sm:col-span-2">
              <label for="img-base" class="text-[10px] text-[var(--text-muted)]">Base URL</label>
              <input id="img-base" v-model="imgForm.baseUrl" type="url" :disabled="!canWrite" class="ff-input !h-8 text-xs mt-0.5" />
            </div>
            <div class="sm:col-span-2">
              <label for="img-key" class="text-[10px] text-[var(--text-muted)]">API Key {{ imgForm.hasApiKey ? `(${t('已加密保存', 'Saved')}: ${imgForm.maskedKeyHint})` : '' }}</label>
              <input id="img-key" v-model="imgForm.apiKey" type="password" :disabled="!canWrite" class="ff-input !h-8 text-xs mt-0.5" :placeholder="imgForm.hasApiKey ? t('留空保持原密钥', 'Leave blank to keep existing key') : 'sk-...'" />
            </div>
          </div>
          <label v-if="imgForm.hasApiKey && canWrite" class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <input v-model="imgForm.clearApiKey" type="checkbox" /> {{ t('清除已保存密钥', 'Clear saved API key') }}
          </label>
          <div class="flex justify-end">
            <button v-if="canWrite" type="button" :disabled="saving" class="h-8 px-4 rounded-lg text-xs font-medium ff-btn-primary disabled:opacity-50" @click="saveImageGen">{{ saving ? t('保存中…', 'Saving…') : t('保存配置', 'Save Config') }}</button>
          </div>
        </div>
      </template>
    </div>
  </dialog>
</template>
