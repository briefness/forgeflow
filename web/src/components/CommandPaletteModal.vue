<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ProjectRecord } from '../../../src/core/types.js';

export interface CommandPaletteItem {
  id: string;
  group: '项目跳转' | '快捷操作' | '视图切换';
  label: string;
  hint?: string;
  shortcut?: string;
  run: () => void;
}

const props = defineProps<{
  open: boolean;
  projects: ProjectRecord[];
  selectedProjectId: string | null;
  canWrite: boolean;
  isAdmin: boolean;
  hasActiveProject: boolean;
  themeLabel: string;
}>();

const emit = defineEmits<{
  close: [];
  selectProject: [project: ProjectRecord];
  createProject: [];
  openRunners: [];
  openSettings: [];
  openDesignStudio: [];
  openTeam: [];
  switchTab: [tab: 'gate' | 'files' | 'logs' | 'quality' | 'ops' | 'repairs' | 'audit'];
  toggleTheme: [];
}>();

const query = ref('');
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

const allItems = computed<CommandPaletteItem[]>(() => {
  const items: CommandPaletteItem[] = [];
  if (props.canWrite) {
    items.push({
      id: 'act-new',
      group: '快捷操作',
      label: '提交新需求并创建项目',
      hint: 'Web / 小程序 / 原生 iOS·Android / API',
      shortcut: 'N',
      run: () => emit('createProject'),
    });
  }
  if (props.hasActiveProject && props.canWrite) {
    items.push(
      {
        id: 'act-design',
        group: '快捷操作',
        label: '打开设计工作室（导出 / 导入 / 调优设计稿）',
        hint: 'HTML / Figma SVG / Tokens',
        run: () => emit('openDesignStudio'),
      },
      {
        id: 'act-settings',
        group: '快捷操作',
        label: '当前项目技术栈与运行设置',
        hint: '框架 / 沙箱 / 预算 / 门禁',
        run: () => emit('openSettings'),
      }
    );
  }
  if (props.isAdmin) {
    items.push({
      id: 'act-runners',
      group: '快捷操作',
      label: '配置 AI 大模型引擎（国内外模型 & Ollama）',
      hint: 'Claude / OpenAI / DeepSeek / 千问 / 豆包',
      run: () => emit('openRunners'),
    });
  }
  items.push(
    {
      id: 'act-theme',
      group: '快捷操作',
      label: `切换控制台外观主题（当前：${props.themeLabel}）`,
      hint: '跟随系统 / 暗黑 / 浅色',
      run: () => emit('toggleTheme'),
    },
    {
      id: 'act-team',
      group: '快捷操作',
      label: '成员权限与 API Token 管理',
      run: () => emit('openTeam'),
    }
  );

  if (props.hasActiveProject) {
    const tabs: Array<{ id: 'files' | 'logs' | 'quality' | 'ops' | 'repairs' | 'audit'; label: string }> = [
      { id: 'files', label: '切到「代码与设计产物」' },
      { id: 'logs', label: '切到「实时执行日志」' },
      { id: 'quality', label: '切到「质量评分与四维验收」' },
      { id: 'ops', label: '切到「上线运维、回滚与热修」' },
      { id: 'repairs', label: '切到「自愈修复轨迹」' },
      { id: 'audit', label: '切到「全链路审计日志」' },
    ];
    for (const t of tabs) {
      items.push({
        id: `tab-${t.id}`,
        group: '视图切换',
        label: t.label,
        run: () => emit('switchTab', t.id),
      });
    }
  }

  for (const p of props.projects) {
    items.push({
      id: `proj-${p.id}`,
      group: '项目跳转',
      label: p.name,
      hint: p.id === props.selectedProjectId ? '当前项目' : (p.resolvedProfileId ?? p.requestedProfileId),
      run: () => emit('selectProject', p),
    });
  }
  return items;
});

const filteredItems = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return allItems.value.slice(0, 14);
  return allItems.value
    .filter((item) => item.label.toLowerCase().includes(q) || (item.hint ?? '').toLowerCase().includes(q))
    .slice(0, 14);
});

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      query.value = '';
      activeIndex.value = 0;
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

watch(query, () => {
  activeIndex.value = 0;
});

function runItem(item: CommandPaletteItem) {
  emit('close');
  item.run();
}

function handleKeydown(e: KeyboardEvent) {
  const list = filteredItems.value;
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (list.length > 0) activeIndex.value = (activeIndex.value + 1) % list.length;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (list.length > 0) activeIndex.value = (activeIndex.value - 1 + list.length) % list.length;
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const target = list[activeIndex.value];
    if (target) runItem(target);
  }
}
</script>

<template>
  <Transition name="ff-toast">
    <div
      v-if="open"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令面板"
      class="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/55 backdrop-blur-sm"
      @click.self="emit('close')"
      @keydown="handleKeydown"
    >
      <div class="w-full max-w-xl rounded-2xl surface-card overflow-hidden">
        <div class="flex items-center gap-2.5 px-4 py-3 border-b border-black/10 dark:border-white/10">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="text-[var(--text-muted)] shrink-0" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref="inputRef"
            v-model="query"
            type="search"
            placeholder="搜索项目、跳转视图或执行快捷命令…"
            class="w-full bg-transparent text-sm outline-none placeholder:text-[var(--text-muted)]"
          />
          <span class="ff-kbd shrink-0">ESC</span>
        </div>

        <div class="max-h-[52vh] overflow-y-auto scroller p-2 space-y-1">
          <div
            v-if="filteredItems.length === 0"
            class="py-8 text-center text-xs text-[var(--text-muted)]"
          >
            没有匹配的命令或项目
          </div>
          <button
            v-for="(item, idx) in filteredItems"
            :key="item.id"
            type="button"
            class="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left text-xs ff-press"
            :class="
              idx === activeIndex
                ? 'ff-btn-primary shadow-sm'
                : 'hover:bg-black/5 dark:hover:bg-white/5 text-[var(--text-primary)]'
            "
            @mouseenter="activeIndex = idx"
            @click="runItem(item)"
          >
            <div class="flex items-center gap-2.5 min-w-0">
              <span
                class="text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                :class="
                  idx === activeIndex
                    ? 'bg-white/20 dark:bg-black/15 opacity-90'
                    : 'bg-black/5 dark:bg-white/8 text-[var(--text-muted)]'
                "
              >
                {{ item.group }}
              </span>
              <span class="font-medium truncate">{{ item.label }}</span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span
                v-if="item.hint"
                class="text-[11px] truncate max-w-[160px]"
                :class="idx === activeIndex ? 'opacity-75' : 'text-[var(--text-muted)]'"
              >
                {{ item.hint }}
              </span>
              <span
                v-if="item.shortcut"
                class="ff-kbd"
                :class="idx === activeIndex ? '!bg-white/20 dark:!bg-black/15 !text-current !border-current/25 !shadow-none' : ''"
              >
                {{ item.shortcut }}
              </span>
            </div>
          </button>
        </div>

        <div class="px-4 py-2 border-t border-black/10 dark:border-white/10 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <div class="flex items-center gap-3">
            <span class="inline-flex items-center gap-1"><span class="ff-kbd">↑</span><span class="ff-kbd">↓</span> 选择</span>
            <span class="inline-flex items-center gap-1"><span class="ff-kbd">↵</span> 执行</span>
          </div>
          <span>ForgeFlow Command Palette</span>
        </div>
      </div>
    </div>
  </Transition>
</template>
