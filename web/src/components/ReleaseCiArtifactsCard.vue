<script setup lang="ts">
import type { DeployTarget } from '../../../src/core/types.js';
import { t } from '../i18n/index.js';

defineProps<{
  deployTarget: DeployTarget;
  isDesktop: boolean;
  ciReady: boolean;
  canWrite: boolean;
  hydrating: boolean;
}>();

const emit = defineEmits<{ hydrate: [] }>();
</script>

<template>
  <div class="surface-subtle rounded-2xl p-4 space-y-3 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <span class="font-semibold">{{ t('确定性 CI/CD 发布物（AI 准备发布物 · CI 执行上架）', 'Deterministic CI/CD Artifacts (AI Prepares · CI Ships)') }}</span>
        <span
          class="px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0"
          :class="ciReady ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'"
        >
          {{ ciReady ? t('已生成', 'Ready') : t('待补齐', 'Missing') }}
        </span>
      </div>
      <button
        v-if="canWrite"
        type="button"
        :disabled="hydrating"
        class="h-7 px-3 rounded-lg text-[11px] font-medium surface-card ring-1 ring-slate-500/20 hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50 ff-press"
        @click="emit('hydrate')"
      >
        {{ hydrating ? t('生成中…', 'Generating…') : t('生成 / 刷新 CI 模板', 'Generate / Refresh CI') }}
      </button>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
      <div class="rounded-xl px-2.5 py-2 bg-[var(--bg-surface)]">
        <div class="font-semibold">{{ t('1. 快照备份', '1. Snapshot') }}</div>
        <div class="text-[var(--text-muted)] mt-0.5">{{ t('发布前确认可回滚点', 'Rollback anchor ready') }}</div>
      </div>
      <div class="rounded-xl px-2.5 py-2 bg-[var(--bg-surface)]">
        <div class="font-semibold">{{ t('2. SQL 审计 & 迁移', '2. SQL Guard') }}</div>
        <div class="text-[var(--text-muted)] mt-0.5">{{ t('拦截删表/无默认非空', 'Expand-only migration') }}</div>
      </div>
      <div class="rounded-xl px-2.5 py-2 bg-[var(--bg-surface)]">
        <div class="font-semibold">{{ t('3. 探针就绪', '3. Health Probe') }}</div>
        <div class="text-[var(--text-muted)] mt-0.5">{{ t('/api/health 返回 200', 'Wait for 200 OK') }}</div>
      </div>
      <div class="rounded-xl px-2.5 py-2 bg-[var(--bg-surface)]">
        <div class="font-semibold">{{ t('4. 灰度 & 回滚', '4. Switch & Rollback') }}</div>
        <div class="text-[var(--text-muted)] mt-0.5">{{ t('SIGTERM 排空零停机', 'Graceful drain') }}</div>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
      <code class="px-2 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]">.github/workflows/ci-release.yml</code>
      <code v-if="isDesktop" class="px-2 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]">.github/workflows/desktop-release.yml</code>
      <code class="px-2 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]">CHANGELOG.md</code>
      <code class="px-2 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]">STORE_SUBMISSION_CHECKLIST.md</code>
    </div>

    <p class="m-0 text-[11px] text-[var(--text-muted)] leading-relaxed">
      {{ t('零生产密钥给 AI：生产密钥仅存于 CI Secrets。国内云部署推荐阿里云云效 Flow / 腾讯云 CODING 或 Serverless Devs (s.yaml) 以避免跨境构建超时。', 'Zero prod secrets exposed to AI — store secrets strictly in CI. Works cleanly with GitHub Actions, Aliyun Flow, and Tencent CODING.') }}
    </p>

    <div v-if="deployTarget === 'ssh-docker'" class="rounded-xl px-3 py-2 bg-amber-500/10 text-[11px] text-amber-900 dark:text-amber-200 ring-1 ring-amber-500/25">
      {{ t('安全建议：当前选择了 SSH 直连部署。生产环境建议优先切换为 Webhook CD、容器托管平台、阿里云云助手或腾讯云 TAT，避免长期托管 SSH 私钥。', 'Security tip: Prefer Webhook CD or managed cloud runners over long-lived SSH private keys in production.') }}
    </div>
  </div>
</template>
