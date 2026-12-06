<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  ApiTokenSummary,
  AuthenticatedActor,
  UserRecord,
  UserRole,
} from '../../../src/core/auth.js';
import { api } from '../lib/api.js';
import { attachDialogLightDismissFallback } from '../lib/form-a11y.js';

const props = defineProps<{
  open: boolean;
  teamAuthActive: boolean;
  hasUsers: boolean;
  requiresBootstrapToken?: boolean;
  currentUser: AuthenticatedActor | null;
}>();

const emit = defineEmits<{
  close: [];
  authChanged: [];
}>();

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

onMounted(() => {
  if (dialogRef.value) {
    cleanupDismiss = attachDialogLightDismissFallback(dialogRef.value);
  }
});

onBeforeUnmount(() => {
  cleanupDismiss?.();
});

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

watch(
  () => props.open,
  async (isOpen) => {
    const dialog = dialogRef.value;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      errorMsg.value = null;
      infoMsg.value = null;
      createdTokenPlaintext.value = null;
      resetTargetId.value = null;
      dialog.showModal();
      await refreshDirectory();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }
);

function handleClose() {
  if (dialogRef.value) dialogRef.value.returnValue = '';
  emit('close');
}

async function handleBootstrap() {
  busy.value = true;
  errorMsg.value = null;
  try {
    await api.bootstrapAdmin({
      username: username.value || 'admin',
      displayName: displayName.value || '团队管理员',
      password: password.value,
      bootstrapToken: bootstrapToken.value.trim() || undefined,
    });
    username.value = '';
    displayName.value = '';
    password.value = '';
    bootstrapToken.value = '';
    emit('authChanged');
    dialogRef.value?.close();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '初始化失败';
  } finally {
    busy.value = false;
  }
}

async function handleAddUser() {
  busy.value = true;
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    await api.createUser({
      username: username.value,
      displayName: displayName.value,
      password: password.value,
      role: role.value,
    });
    username.value = '';
    displayName.value = '';
    password.value = '';
    infoMsg.value = '成员已添加';
    await refreshDirectory();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '添加成员失败';
  } finally {
    busy.value = false;
  }
}

async function handleChangeRole(user: UserRecord, nextRole: UserRole) {
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    await api.updateUser(user.id, { role: nextRole });
    infoMsg.value = `已更新 @${user.username} 角色为 ${nextRole}`;
    await refreshDirectory();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '修改角色失败';
    await refreshDirectory();
  }
}

async function handleResetPassword(userId: string) {
  if (resetPasswordValue.value.length < 8) {
    errorMsg.value = '新密码长度至少 8 位';
    return;
  }
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    await api.updateUser(userId, { password: resetPasswordValue.value });
    resetTargetId.value = null;
    resetPasswordValue.value = '';
    infoMsg.value = '密码已重置并吊销该成员旧会话';
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '重置密码失败';
  }
}

async function handleDeleteUser(user: UserRecord) {
  errorMsg.value = null;
  infoMsg.value = null;
  try {
    await api.deleteUser(user.id);
    infoMsg.value = `已移除成员 @${user.username}`;
    await refreshDirectory();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '移除成员失败';
  }
}

async function handleCreateToken() {
  if (!newTokenName.value.trim()) return;
  busy.value = true;
  errorMsg.value = null;
  try {
    const res = await api.createApiToken(newTokenName.value.trim());
    createdTokenPlaintext.value = res.token;
    newTokenName.value = '';
    await refreshDirectory();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '创建 API Token 失败';
  } finally {
    busy.value = false;
  }
}

async function handleRevokeToken(tokenId: string) {
  errorMsg.value = null;
  try {
    await api.revokeApiToken(tokenId);
    await refreshDirectory();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '吊销 Token 失败';
  }
}

async function copyToken() {
  if (!createdTokenPlaintext.value) return;
  try {
    await navigator.clipboard.writeText(createdTokenPlaintext.value);
    infoMsg.value = 'API Token 已复制到剪贴板';
  } catch {
    infoMsg.value = '请手动复制上方 Token';
  }
}

async function handleLogout() {
  await api.logout();
  emit('authChanged');
  dialogRef.value?.close();
}
</script>

<template>
  <dialog
    ref="dialogRef"
    class="ff-modal"
    closedby="any"
    aria-labelledby="team-auth-title"
    @close="handleClose"
  >
    <div class="flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-500/15">
      <div>
        <h1 id="team-auth-title" class="text-lg font-semibold tracking-tight">
          团队多用户、RBAC 权限与 API Token
        </h1>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">
          admin（全权 + 成员管理）· developer（研发/审批/密钥）· viewer（只读审阅与导出）
        </p>
      </div>
      <button
        type="button"
        aria-label="关闭弹窗"
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-slate-500/10"
        @click="dialogRef?.close()"
      >
        ✕
      </button>
    </div>

    <div class="scroller overflow-y-auto px-6 py-5 space-y-5">
      <div v-if="errorMsg" class="rounded-xl p-3 bg-rose-500/15 text-xs text-rose-600 dark:text-rose-300">
        {{ errorMsg }}
      </div>
      <div v-if="infoMsg" class="rounded-xl p-3 bg-emerald-500/15 text-xs text-emerald-700 dark:text-emerald-300">
        {{ infoMsg }}
      </div>

      <!-- Case 1: Not yet enabled team mode (0 users) -> Bootstrap First Admin -->
      <form v-if="!hasUsers" class="space-y-3" @submit.prevent="handleBootstrap">
        <div class="surface-subtle rounded-2xl p-4 text-xs text-[var(--text-muted)] leading-relaxed">
          当前处于单人本地免登模式。初始化首位 <strong>Admin 管理员</strong> 后，平台自动切换为<strong>团队多用户 RBAC 模式</strong>，所有操作与审批均记录真实成员身份。
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input v-model="username" required minlength="3" placeholder="管理员用户名（如 admin）" class="ff-input text-sm" />
          <input v-model="displayName" required placeholder="显示名称（如 Lucas）" class="ff-input text-sm" />
        </div>
        <input
          v-if="requiresBootstrapToken"
          v-model="bootstrapToken"
          type="password"
          required
          placeholder="初始管理员引导密钥 (FORGEFLOW_BOOTSTRAP_TOKEN)"
          class="ff-input text-sm font-mono"
        />
        <input v-model="password" type="password" required minlength="8" placeholder="设置管理员密码（至少 8 位）" class="ff-input text-sm" />
        <button
          type="submit"
          :disabled="busy"
          class="h-10 px-5 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 active:scale-[0.96] transition-[transform,background-color]"
        >
          启用团队多用户模式并初始化管理员
        </button>
      </form>

      <!-- Case 2: Team mode active -> Member directory + Admin management + Personal API Tokens -->
      <template v-else>
        <div class="surface-subtle rounded-2xl p-4 flex items-center justify-between gap-3">
          <div class="text-sm">
            当前登录：<strong>{{ currentUser?.displayName }}</strong>
            <span class="ml-1.5 font-mono text-xs px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">
              {{ currentUser?.role }}
            </span>
          </div>
          <button
            type="button"
            class="h-9 px-3.5 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-300 bg-rose-500/12 hover:bg-rose-500/20"
            @click="handleLogout"
          >
            退出 / 切换账号
          </button>
        </div>

        <form
          v-if="currentUser?.role === 'admin'"
          class="surface-subtle rounded-2xl p-4 space-y-3"
          @submit.prevent="handleAddUser"
        >
          <div class="text-xs font-semibold">添加团队成员</div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input v-model="username" required minlength="3" placeholder="用户名（小写英文）" class="ff-input text-xs" />
            <input v-model="displayName" required placeholder="姓名" class="ff-input text-xs" />
            <select v-model="role" class="ff-input text-xs">
              <option value="developer">developer（研发/审批）</option>
              <option value="viewer">viewer（只读审计）</option>
              <option value="admin">admin（管理员）</option>
            </select>
          </div>
          <div class="flex gap-2.5">
            <input v-model="password" type="password" required minlength="8" placeholder="初始密码（至少 8 位）" class="ff-input text-xs flex-1" />
            <button
              type="submit"
              :disabled="busy"
              class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 shrink-0"
            >
              添加成员
            </button>
          </div>
        </form>

        <div class="space-y-2">
          <div class="text-xs font-semibold text-[var(--text-muted)]">团队成员列表 ({{ users.length }})</div>
          <ul class="space-y-2">
            <li
              v-for="u in users"
              :key="u.id"
              class="surface-subtle rounded-xl px-3.5 py-2.5 space-y-2 text-xs"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span class="font-semibold">{{ u.displayName }}</span>
                  <span class="text-[var(--text-muted)] font-mono ml-1.5">@{{ u.username }}</span>
                </div>

                <div class="flex items-center gap-1.5">
                  <select
                    v-if="currentUser?.role === 'admin'"
                    :value="u.role"
                    :aria-label="`修改 ${u.username} 角色`"
                    class="ff-input !py-1 !px-2 !text-xs !w-auto font-mono"
                    @change="handleChangeRole(u, ($event.target as HTMLSelectElement).value as UserRole)"
                  >
                    <option value="admin">admin</option>
                    <option value="developer">developer</option>
                    <option value="viewer">viewer</option>
                  </select>
                  <span v-else class="font-mono px-2 py-0.5 rounded bg-slate-500/15">{{ u.role }}</span>

                  <button
                    v-if="currentUser?.role === 'admin'"
                    type="button"
                    class="h-7 px-2.5 rounded-lg bg-slate-500/12 hover:bg-slate-500/20 text-[11px]"
                    @click="resetTargetId = resetTargetId === u.id ? null : u.id; resetPasswordValue = ''"
                  >
                    重置密码
                  </button>
                  <button
                    v-if="currentUser?.role === 'admin' && u.id !== currentUser.id"
                    type="button"
                    class="h-7 px-2.5 rounded-lg text-rose-600 dark:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 text-[11px]"
                    @click="handleDeleteUser(u)"
                  >
                    移除
                  </button>
                </div>
              </div>

              <div v-if="resetTargetId === u.id" class="flex items-center gap-2 pt-1 border-t border-slate-500/15">
                <input
                  v-model="resetPasswordValue"
                  type="password"
                  minlength="8"
                  placeholder="输入新密码（至少 8 位）"
                  class="ff-input !py-1.5 text-xs flex-1"
                />
                <button
                  type="button"
                  class="h-8 px-3 rounded-lg bg-blue-600 text-white text-xs font-semibold shrink-0"
                  @click="handleResetPassword(u.id)"
                >
                  确认重置
                </button>
              </div>
            </li>
          </ul>
        </div>

        <!-- Personal API Tokens -->
        <div class="surface-subtle rounded-2xl p-4 space-y-3">
          <div>
            <div class="text-xs font-semibold">个人 API Token（CI/CD 与脚本 Bearer 鉴权）</div>
            <p class="text-[11px] text-[var(--text-muted)] mt-0.5">
              使用 <code class="font-mono">Authorization: Bearer ff_pat_...</code> 触发流水线或拉取审计报告。明文仅展示一次。
            </p>
          </div>

          <form class="flex gap-2" @submit.prevent="handleCreateToken">
            <input
              v-model="newTokenName"
              required
              minlength="2"
              maxlength="48"
              placeholder="Token 用途（如 GitHub Actions Nightly）"
              class="ff-input text-xs flex-1"
            />
            <button
              type="submit"
              :disabled="busy"
              class="h-9 px-4 rounded-xl text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 shrink-0"
            >
              生成 Token
            </button>
          </form>

          <div
            v-if="createdTokenPlaintext"
            class="rounded-xl p-3 bg-amber-500/12 ring-1 ring-amber-500/35 space-y-2 text-xs"
          >
            <div class="font-semibold text-amber-800 dark:text-amber-200">
              请立即复制保存（关闭弹窗后无法再次查看明文）：
            </div>
            <div class="flex items-center gap-2">
              <code class="flex-1 font-mono text-[11px] break-all select-all">{{ createdTokenPlaintext }}</code>
              <button
                type="button"
                class="h-7 px-3 rounded-lg bg-blue-600 text-white text-[11px] font-semibold shrink-0"
                @click="copyToken"
              >
                复制
              </button>
            </div>
          </div>

          <ul v-if="tokens.length" class="space-y-1.5">
            <li
              v-for="t in tokens"
              :key="t.id"
              class="rounded-xl px-3 py-2 surface-card flex items-center justify-between gap-2 text-xs"
            >
              <div class="min-w-0">
                <div class="font-medium truncate">{{ t.name }}</div>
                <div class="text-[10px] font-mono text-[var(--text-muted)]">
                  {{ t.tokenPrefix }} · {{ t.lastUsedAt ? `最近使用 ${new Date(t.lastUsedAt).toLocaleString('zh-CN')}` : '尚未使用' }}
                </div>
              </div>
              <button
                type="button"
                class="h-7 px-2.5 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-500/15 text-[11px] shrink-0"
                @click="handleRevokeToken(t.id)"
              >
                吊销
              </button>
            </li>
          </ul>
          <div v-else class="text-[11px] text-[var(--text-muted)]">暂无个人 API Token。</div>
        </div>
      </template>
    </div>
  </dialog>
</template>
