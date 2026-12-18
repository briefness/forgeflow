<script setup lang="ts">
import { ref } from 'vue';
import type { AuthStatePayload } from '../lib/api.js';

defineProps<{
  authState: AuthStatePayload | null;
  loginError: string | null;
}>();

const emit = defineEmits<{
  login: [payload: { username: string; password: string }];
  openBootstrap: [];
}>();

const username = ref('');
const password = ref('');

function submit() {
  emit('login', { username: username.value, password: password.value });
  username.value = '';
  password.value = '';
}
</script>

<template>
  <section class="surface-card rounded-3xl p-8 max-w-md w-full space-y-5">
    <div class="space-y-1">
      <div class="h-10 w-10 rounded-xl ff-btn-primary grid place-items-center mb-3" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z" /></svg>
      </div>
      <h1 class="text-xl font-bold tracking-tight">登录 ForgeFlow 团队云端平台</h1>
      <p class="text-xs text-[var(--text-muted)]">已启用团队多用户 RBAC 鉴权。请使用管理员分配的账号登录。</p>
    </div>
    <div v-if="loginError" class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-600 dark:text-rose-300">{{ loginError }}</div>
    <form class="space-y-3" @submit.prevent="submit">
      <input v-model="username" required autocomplete="username" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="用户名" class="ff-input text-sm" />
      <input v-model="password" type="password" required autocomplete="current-password" placeholder="密码" class="ff-input text-sm" />
      <button type="submit" class="w-full h-11 rounded-xl text-sm font-medium ff-btn-primary">登录团队空间</button>
    </form>
    <div v-if="!authState?.hasUsers" class="pt-2 border-t border-slate-500/15">
      <button type="button" class="text-xs text-blue-600 dark:text-blue-400 underline" @click="emit('openBootstrap')">首次部署？点击初始化首位团队管理员</button>
    </div>
  </section>
</template>
