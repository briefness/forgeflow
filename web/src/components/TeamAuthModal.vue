<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ApiTokenSummary, AuthenticatedActor, UserRecord, UserRole } from '../../../src/core/auth.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';
import { formatLocaleDateTime, t } from '../i18n/index.js';
import { translateActorName } from '../i18n/meta-translations.js';

const props = defineProps<{
  open: boolean;
  teamAuthActive: boolean;
  hasUsers: boolean;
  requiresBootstrapToken?: boolean;
  currentUser: AuthenticatedActor | null;
}>();

const emit = defineEmits<{ close: []; authChanged: [] }>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const users = ref<UserRecord[]>([]);
const tokens = ref<ApiTokenSummary[]>([]);
const errorMsg = ref<string | null>(null);
const infoMsg = ref<string | null>(null);
const busy = ref(false);

const username = ref('');
const displayName = ref('');
const password = ref('');
const bootstrapToken = ref('');
const role = ref<UserRole>('developer');
const resetTargetId = ref<string | null>(null);
const resetPasswordValue = ref('');
const newTokenName = ref('');
const createdTokenPlaintext = ref<string | null>(null);

let cleanupDismiss: (() => void) | null = null;
onMounted(() => { if (dialogRef.value) cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value); });
onBeforeUnmount(() => cleanupDismiss?.());

async function refreshDirectory() {
  if (!props.currentUser) return;
  try {
    const [uRes, tRes] = await Promise.all([api.listUsers(), api.listApiTokens()]);
    users.value = uRes.users;
    tokens.value = tRes.tokens;
  } catch {
    users.value = [];
    tokens.value = [];
  }
}

watch(() => props.open, async (isOpen) => {
  const d = dialogRef.value;
  if (!d) return;
  if (isOpen && !d.open) {
    errorMsg.value = infoMsg.value = createdTokenPlaintext.value = resetTargetId.value = null;
    d.showModal();
    await refreshDirectory();
  } else if (!isOpen && d.open) d.close();
});

async function runOp(fn: () => Promise<void>, fallbackErr: string, trackBusy = false) {
  if (trackBusy) busy.value = true;
  errorMsg.value = infoMsg.value = null;
  try {
    await fn();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : fallbackErr;
  } finally {
    if (trackBusy) busy.value = false;
  }
}

const handleBootstrap = () => runOp(async () => {
  await api.bootstrapAdmin({
    username: username.value || 'admin',
    displayName: displayName.value || t('团队管理员', 'Team Admin'),
    password: password.value,
    bootstrapToken: bootstrapToken.value.trim() || undefined,
  });
  username.value = displayName.value = password.value = bootstrapToken.value = '';
  emit('authChanged');
  dialogRef.value?.close();
}, t('初始化失败', 'Initialization failed'), true);

const handleAddUser = () => runOp(async () => {
  await api.createUser({ username: username.value, displayName: displayName.value, password: password.value, role: role.value });
  username.value = displayName.value = password.value = '';
  infoMsg.value = t('成员已添加', 'Member added');
  await refreshDirectory();
}, t('添加成员失败', 'Failed to add member'), true);

const handleChangeRole = (user: UserRecord, nextRole: UserRole) => runOp(async () => {
  try {
    await api.updateUser(user.id, { role: nextRole });
    infoMsg.value = t(`已更新 @${user.username} 角色为 ${nextRole}`, `Updated @${user.username} role to ${nextRole}`);
  } finally {
    await refreshDirectory();
  }
}, t('修改角色失败', 'Failed to update role'));

async function handleResetPassword(userId: string) {
  if (resetPasswordValue.value.length < 8) { errorMsg.value = t('新密码长度至少 8 位', 'Password must be at least 8 characters'); return; }
  await runOp(async () => {
    await api.updateUser(userId, { password: resetPasswordValue.value });
    resetTargetId.value = null;
    resetPasswordValue.value = '';
    infoMsg.value = t('密码已重置并吊销该成员旧会话', 'Password reset and old sessions revoked');
  }, t('重置密码失败', 'Failed to reset password'));
}

const handleDeleteUser = (user: UserRecord) => runOp(async () => {
  await api.deleteUser(user.id);
  infoMsg.value = t(`已移除成员 @${user.username}`, `Removed @${user.username}`);
  await refreshDirectory();
}, t('移除成员失败', 'Failed to remove member'));

async function handleCreateToken() {
  if (!newTokenName.value.trim()) return;
  await runOp(async () => {
    const res = await api.createApiToken(newTokenName.value.trim());
    createdTokenPlaintext.value = res.token;
    newTokenName.value = '';
    await refreshDirectory();
  }, t('创建 API Token 失败', 'Failed to create API token'), true);
}

const handleRevokeToken = (tokenId: string) => runOp(async () => {
  await api.revokeApiToken(tokenId);
  await refreshDirectory();
}, t('吊销 Token 失败', 'Failed to revoke token'));

async function copyToken() {
  if (!createdTokenPlaintext.value) return;
  try {
    await navigator.clipboard.writeText(createdTokenPlaintext.value);
    infoMsg.value = t('API Token 已复制到剪贴板', 'API token copied to clipboard');
  } catch {
    infoMsg.value = t('请手动复制上方 Token', 'Please copy the token manually');
  }
}

async function handleLogout() {
  await api.logout();
  emit('authChanged');
  dialogRef.value?.close();
}
</script>

<template>
  <dialog ref="dialogRef" class="ff-modal" closedby="any" aria-labelledby="team-auth-title" @close="dialogRef && (dialogRef.returnValue = ''); emit('close')">
    <div class="flex items-center justify-between px-6 pt-5 pb-4 ff-hairline-b">
      <div>
        <h1 id="team-auth-title" class="text-lg font-semibold tracking-tight">{{ t('团队多用户、RBAC 权限与 API Token', 'Team RBAC & API Tokens') }}</h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">{{ t('admin（全权 + 成员管理）· developer（研发/审批/密钥）· viewer（只读审阅与导出）', 'admin (full access) · developer (build/approve/secrets) · viewer (read-only audit & export)') }}</p>
      </div>
      <button type="button" :aria-label="t('关闭弹窗', 'Close modal')" class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10" @click="dialogRef?.close()">✕</button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-5">
      <div v-if="errorMsg" class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-600 dark:text-rose-300">{{ errorMsg }}</div>
      <div v-if="infoMsg" class="rounded-xl p-3 bg-emerald-500/15 text-xs text-emerald-700 dark:text-emerald-300">{{ infoMsg }}</div>

      <form v-if="!hasUsers" class="space-y-3" @submit.prevent="handleBootstrap">
        <div class="surface-subtle rounded-2xl p-4 text-xs text-[var(--text-muted)] leading-relaxed">
          {{ t('当前处于单人本地免登模式。初始化首位 Admin 管理员后，平台自动切换为团队多用户 RBAC 模式，所有操作与审批均记录真实成员身份。', 'Currently in local single-user mode. Creating the first admin enables team RBAC authentication and attributes every approval to a member.') }}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input v-model="username" required minlength="3" :placeholder="t('管理员用户名（如 admin）', 'Admin username (e.g. admin)')" class="ff-input text-sm" />
          <input v-model="displayName" required :placeholder="t('显示名称（如 Lucas）', 'Display name (e.g. Lucas)')" class="ff-input text-sm" />
        </div>
        <input v-if="requiresBootstrapToken" v-model="bootstrapToken" type="password" required :placeholder="t('初始管理员引导密钥 (FORGEFLOW_BOOTSTRAP_TOKEN)', 'Bootstrap token (FORGEFLOW_BOOTSTRAP_TOKEN)')" class="ff-input text-sm font-mono" />
        <input v-model="password" type="password" required minlength="8" :placeholder="t('设置管理员密码（至少 8 位）', 'Admin password (min 8 chars)')" class="ff-input text-sm" />
        <button type="submit" :disabled="busy" class="h-10 px-5 rounded-xl text-sm font-medium ff-btn-primary">{{ t('启用团队多用户模式并初始化管理员', 'Enable Team Mode & Create Admin') }}</button>
      </form>

      <template v-else>
        <div class="surface-subtle rounded-2xl p-4 flex items-center justify-between gap-3">
          <div class="text-sm">{{ t('当前登录：', 'Signed in as: ') }}<strong>{{ translateActorName(currentUser) }}</strong><span class="ml-1.5 font-mono text-xs px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">{{ currentUser?.role }}</span></div>
          <button type="button" class="h-9 px-3.5 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-300 bg-rose-500/12 hover:bg-rose-500/20" @click="handleLogout">{{ t('退出 / 切换账号', 'Sign Out') }}</button>
        </div>

        <form v-if="currentUser?.role === 'admin'" class="surface-subtle rounded-2xl p-4 space-y-3" @submit.prevent="handleAddUser">
          <div class="text-xs font-semibold">{{ t('添加团队成员', 'Add Team Member') }}</div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input v-model="username" required minlength="3" :placeholder="t('用户名（小写英文）', 'Username (lowercase)')" class="ff-input text-xs" />
            <input v-model="displayName" required :placeholder="t('姓名', 'Display name')" class="ff-input text-xs" />
            <select v-model="role" class="ff-input text-xs">
              <option value="developer">developer ({{ t('研发/审批', 'build/approve') }})</option>
              <option value="viewer">viewer ({{ t('只读审计', 'read-only') }})</option>
              <option value="admin">admin ({{ t('管理员', 'admin') }})</option>
            </select>
          </div>
          <div class="flex gap-2.5">
            <input v-model="password" type="password" required minlength="8" :placeholder="t('初始密码（至少 8 位）', 'Initial password (min 8 chars)')" class="ff-input text-xs flex-1" />
            <button type="submit" :disabled="busy" class="h-9 px-4 rounded-xl text-xs font-medium ff-btn-primary shrink-0">{{ t('添加成员', 'Add Member') }}</button>
          </div>
        </form>

        <div class="space-y-2">
          <div class="text-xs font-semibold text-[var(--text-muted)]">{{ t('团队成员列表', 'Members') }} ({{ users.length }})</div>
          <ul class="space-y-2">
            <li v-for="u in users" :key="u.id" class="surface-subtle rounded-xl px-3.5 py-2.5 space-y-2 text-xs">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div><span class="font-semibold">{{ u.displayName }}</span><span class="text-[var(--text-muted)] font-mono ml-1.5">@{{ u.username }}</span></div>
                <div class="flex items-center gap-1.5">
                  <select v-if="currentUser?.role === 'admin'" :value="u.role" :aria-label="t(`修改 ${u.username} 角色`, `Change role for ${u.username}`)" class="ff-input !py-1 !px-2 !text-xs !w-auto font-mono" @change="handleChangeRole(u, ($event.target as HTMLSelectElement).value as UserRole)">
                    <option value="admin">admin</option><option value="developer">developer</option><option value="viewer">viewer</option>
                  </select>
                  <span v-else class="font-mono px-2 py-0.5 rounded bg-slate-500/15">{{ u.role }}</span>
                  <button v-if="currentUser?.role === 'admin'" type="button" class="h-7 px-2.5 rounded-lg bg-slate-500/12 hover:bg-slate-500/20 text-[11px]" @click="resetTargetId = resetTargetId === u.id ? null : u.id; resetPasswordValue = ''">{{ t('重置密码', 'Reset PW') }}</button>
                  <button v-if="currentUser?.role === 'admin' && u.id !== currentUser.id" type="button" class="h-7 px-2.5 rounded-lg text-rose-600 dark:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 text-[11px]" @click="handleDeleteUser(u)">{{ t('移除', 'Remove') }}</button>
                </div>
              </div>
              <div v-if="resetTargetId === u.id" class="flex items-center gap-2 pt-1 ff-hairline-t">
                <input v-model="resetPasswordValue" type="password" minlength="8" :placeholder="t('输入新密码（至少 8 位）', 'New password (min 8 chars)')" class="ff-input !py-1.5 text-xs flex-1" />
                <button type="button" class="h-8 px-3 rounded-lg ff-btn-primary text-xs font-medium shrink-0" @click="handleResetPassword(u.id)">{{ t('确认重置', 'Confirm') }}</button>
              </div>
            </li>
          </ul>
        </div>

        <div class="surface-subtle rounded-2xl p-4 space-y-3">
          <div>
            <div class="text-xs font-semibold">{{ t('个人 API Token（CI/CD 与脚本 Bearer 鉴权）', 'Personal API Tokens (Bearer Auth)') }}</div>
            <p class="text-[11px] text-[var(--text-muted)] mt-0.5">{{ t('使用', 'Use') }} <code class="font-mono">Authorization: Bearer ff_pat_...</code> {{ t('触发流水线或拉取审计报告。明文仅展示一次。', 'for CI/CD triggers and audit reads. Plaintext shown once.') }}</p>
          </div>
          <form class="flex gap-2" @submit.prevent="handleCreateToken">
            <input v-model="newTokenName" required minlength="2" maxlength="48" :placeholder="t('Token 用途（如 GitHub Actions Nightly）', 'Token label (e.g. GitHub Actions Nightly)')" class="ff-input text-xs flex-1" />
            <button type="submit" :disabled="busy" class="h-9 px-4 rounded-xl text-xs font-medium ff-btn-primary shrink-0">{{ t('生成 Token', 'Create Token') }}</button>
          </form>
          <div v-if="createdTokenPlaintext" class="rounded-xl p-3 bg-amber-500/12 ring-1 ring-amber-500/35 space-y-2 text-xs">
            <div class="font-semibold text-amber-800 dark:text-amber-200">{{ t('请立即复制保存（关闭弹窗后无法再次查看明文）：', 'Copy now — plaintext will not be shown again:') }}</div>
            <div class="flex items-center gap-2">
              <code class="flex-1 font-mono text-[11px] break-all select-all">{{ createdTokenPlaintext }}</code>
              <button type="button" class="h-7 px-3 rounded-lg ff-btn-primary text-[11px] font-medium shrink-0" @click="copyToken">{{ t('复制', 'Copy') }}</button>
            </div>
          </div>
          <ul v-if="tokens.length" class="space-y-1.5">
            <li v-for="tk in tokens" :key="tk.id" class="rounded-xl px-3 py-2 surface-card flex items-center justify-between gap-2 text-xs">
              <div class="min-w-0">
                <div class="font-medium truncate">{{ tk.name }}</div>
                <div class="text-[10px] font-mono text-[var(--text-muted)]">{{ tk.tokenPrefix }} · {{ tk.lastUsedAt ? t(`最近使用 ${formatLocaleDateTime(tk.lastUsedAt)}`, `Last used ${formatLocaleDateTime(tk.lastUsedAt)}`) : t('尚未使用', 'Never used') }}</div>
              </div>
              <button type="button" class="h-7 px-2.5 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-500/15 text-[11px] shrink-0" @click="handleRevokeToken(tk.id)">{{ t('吊销', 'Revoke') }}</button>
            </li>
          </ul>
          <div v-else class="text-[11px] text-[var(--text-muted)]">{{ t('暂无个人 API Token。', 'No personal API tokens yet.') }}</div>
        </div>
      </template>
    </div>
  </dialog>
</template>
