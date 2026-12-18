<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import type {
  NotificationChannel,
  PaperSize,
  SystemSettingsDTO,
  UserDTO,
  UserRole,
} from '@caiwutong/shared';
import { ApiError, apiFetch } from '../lib/api';
import { type AppVersionInfo, useAuthStore } from '../lib/auth-store';
import { formatFileSize } from '../lib/voucher-format';

type SettingsTab = 'users' | 'system' | 'notify' | 'apk';

const ALL_ROLES: Array<{ value: UserRole; label: string }> = [
  { value: 'hr', label: '人事提单' },
  { value: 'finance', label: '财务审核' },
  { value: 'boss', label: '老板签批' },
  { value: 'admin', label: '系统管理' },
];

const auth = useAuthStore();
const activeTab = ref<SettingsTab>('users');

const usersList = ref<UserDTO[]>([]);
const appVersion = ref<AppVersionInfo | null>(null);
const loading = ref(false);
const saving = ref(false);
const errorMsg = ref('');
const successMsg = ref('');

// User creation / edit state
const editingUserId = ref<string | null>(null);
const userFormOpen = ref(false);
const userForm = reactive({
  username: '',
  password: '',
  realName: '',
  phone: '',
  wecomUserId: '',
  roles: ['hr'] as UserRole[],
  isActive: true,
});

// System & Push settings state
const settingsForm = reactive<{
  companyName: string;
  defaultPaperSize: PaperSize;
  allowSelfApproval: boolean;
  showReprintWatermarkByDefault: boolean;
  notifyChannel: NotificationChannel;
  wecomCorpId: string;
  wecomAgentId: string;
  wecomSecret: string;
  wecomSecretConfigured: boolean;
  wecomWebhookUrl: string;
  publicBaseUrl: string;
  overdueRemindHours: number;
}>({
  companyName: '',
  defaultPaperSize: 'A4_PORTRAIT',
  allowSelfApproval: false,
  showReprintWatermarkByDefault: true,
  notifyChannel: 'mock',
  wecomCorpId: '',
  wecomAgentId: '',
  wecomSecret: '',
  wecomSecretConfigured: false,
  wecomWebhookUrl: '',
  publicBaseUrl: '',
  overdueRemindHours: 24,
});

// WW_verify upload state
const verifyFilename = ref('');
const verifyContent = ref('');
const verifyResultPath = ref('');

function applySettingsDto(dto: SystemSettingsDTO): void {
  settingsForm.companyName = dto.companyName;
  settingsForm.defaultPaperSize = dto.defaultPaperSize;
  settingsForm.allowSelfApproval = dto.allowSelfApproval;
  settingsForm.showReprintWatermarkByDefault = dto.showReprintWatermarkByDefault;
  settingsForm.notifyChannel = dto.notifyChannel;
  settingsForm.wecomCorpId = dto.wecomCorpId ?? '';
  settingsForm.wecomAgentId = dto.wecomAgentId ?? '';
  settingsForm.wecomSecret = '';
  settingsForm.wecomSecretConfigured = Boolean(dto.wecomSecretConfigured);
  settingsForm.wecomWebhookUrl = dto.wecomWebhookUrl ?? '';
  settingsForm.publicBaseUrl = dto.publicBaseUrl ?? '';
  settingsForm.overdueRemindHours = dto.overdueRemindHours ?? 24;
}

async function loadAll(): Promise<void> {
  loading.value = true;
  errorMsg.value = '';
  try {
    const [usersRes, settingsRes, versionRes] = await Promise.all([
      apiFetch<{ users: UserDTO[] }>('/api/users'),
      apiFetch<SystemSettingsDTO>('/api/settings'),
      apiFetch<AppVersionInfo>('/api/app/version'),
    ]);
    usersList.value = usersRes.users;
    applySettingsDto(settingsRes);
    appVersion.value = versionRes;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '加载设置失败';
  } finally {
    loading.value = false;
  }
}

function openNewUserForm(): void {
  editingUserId.value = null;
  userForm.username = '';
  userForm.password = '';
  userForm.realName = '';
  userForm.phone = '';
  userForm.wecomUserId = '';
  userForm.roles = ['hr'];
  userForm.isActive = true;
  userFormOpen.value = true;
  errorMsg.value = '';
  successMsg.value = '';
}

function openEditUserForm(u: UserDTO): void {
  editingUserId.value = u.id;
  userForm.username = u.username;
  userForm.password = '';
  userForm.realName = u.realName;
  userForm.phone = u.phone ?? '';
  userForm.wecomUserId = u.wecomUserId ?? '';
  userForm.roles = [...u.roles];
  userForm.isActive = u.isActive;
  userFormOpen.value = true;
  errorMsg.value = '';
  successMsg.value = '';
}

function toggleFormRole(role: UserRole): void {
  const idx = userForm.roles.indexOf(role);
  if (idx >= 0) {
    userForm.roles.splice(idx, 1);
  } else {
    userForm.roles.push(role);
  }
}

async function saveUserForm(): Promise<void> {
  errorMsg.value = '';
  successMsg.value = '';
  if (!userForm.realName.trim()) {
    errorMsg.value = '请填写真实姓名';
    return;
  }
  if (userForm.roles.length === 0) {
    errorMsg.value = '请至少选择一个角色';
    return;
  }

  saving.value = true;
  try {
    if (editingUserId.value) {
      const payload: Record<string, unknown> = {
        realName: userForm.realName.trim(),
        phone: userForm.phone.trim() || null,
        wecomUserId: userForm.wecomUserId.trim() || null,
        roles: [...userForm.roles],
        isActive: userForm.isActive,
      };
      if (userForm.password) {
        payload.password = userForm.password;
      }
      const res = await apiFetch<{ user: UserDTO }>(
        `/api/users/${encodeURIComponent(editingUserId.value)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        },
      );
      usersList.value = usersList.value.map((u) => (u.id === res.user.id ? res.user : u));
      successMsg.value = `已更新账号 ${res.user.realName}`;
    } else {
      if (!userForm.username.trim() || userForm.password.length < 6) {
        errorMsg.value = '新建账号需填写用户名且密码至少 6 位';
        saving.value = false;
        return;
      }
      const res = await apiFetch<{ user: UserDTO }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: userForm.username.trim(),
          password: userForm.password,
          realName: userForm.realName.trim(),
          phone: userForm.phone.trim() || null,
          wecomUserId: userForm.wecomUserId.trim() || null,
          roles: [...userForm.roles],
          isActive: userForm.isActive,
        }),
      });
      usersList.value = [...usersList.value, res.user];
      successMsg.value = `已创建账号 ${res.user.realName}`;
    }
    userFormOpen.value = false;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '保存账号失败';
  } finally {
    saving.value = false;
  }
}

async function toggleUserActive(u: UserDTO): Promise<void> {
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ user: UserDTO }>(`/api/users/${encodeURIComponent(u.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !u.isActive }),
    });
    usersList.value = usersList.value.map((item) => (item.id === u.id ? res.user : item));
    successMsg.value = `${res.user.realName} 已${res.user.isActive ? '启用' : '禁用'}`;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '修改账号状态失败';
  }
}

async function revokeUserTokens(u: UserDTO): Promise<void> {
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ ok: boolean; revokedCount: number }>(
      `/api/users/${encodeURIComponent(u.id)}/revoke-tokens`,
      { method: 'POST' },
    );
    successMsg.value = `已吊销 ${u.realName} 的全部设备令牌（共 ${res.revokedCount} 个）`;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '吊销令牌失败';
  }
}

async function saveSettings(): Promise<void> {
  errorMsg.value = '';
  successMsg.value = '';
  saving.value = true;
  try {
    const payload: Record<string, unknown> = {
      companyName: settingsForm.companyName.trim(),
      defaultPaperSize: settingsForm.defaultPaperSize,
      allowSelfApproval: settingsForm.allowSelfApproval,
      showReprintWatermarkByDefault: settingsForm.showReprintWatermarkByDefault,
      notifyChannel: settingsForm.notifyChannel,
      wecomCorpId: settingsForm.wecomCorpId.trim(),
      wecomAgentId: settingsForm.wecomAgentId.trim(),
      wecomWebhookUrl: settingsForm.wecomWebhookUrl.trim(),
      publicBaseUrl: settingsForm.publicBaseUrl.trim(),
      overdueRemindHours: Number(settingsForm.overdueRemindHours) || 0,
    };
    if (settingsForm.wecomSecret.trim()) {
      payload.wecomSecret = settingsForm.wecomSecret.trim();
    }

    const updated = await apiFetch<SystemSettingsDTO>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    applySettingsDto(updated);
    await auth.refreshSettings();
    successMsg.value = '系统设置已保存并立即生效';
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '保存设置失败';
  } finally {
    saving.value = false;
  }
}

async function handleVerifyFilePicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  verifyFilename.value = file.name;
  verifyContent.value = await file.text();
  input.value = '';
}

async function uploadVerifyFile(): Promise<void> {
  errorMsg.value = '';
  successMsg.value = '';
  verifyResultPath.value = '';
  if (!verifyFilename.value.trim() || !verifyContent.value) {
    errorMsg.value = '请填写校验文件名（WW_verify_*.txt）与文本内容';
    return;
  }
  saving.value = true;
  try {
    const res = await apiFetch<{ ok: boolean; filename: string; path: string }>(
      '/api/settings/verify-file',
      {
        method: 'POST',
        body: JSON.stringify({
          filename: verifyFilename.value.trim(),
          content: verifyContent.value,
        }),
      },
    );
    verifyResultPath.value = res.path;
    successMsg.value = `企微域名校验文件已托管至 ${res.path}`;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '校验文件上传失败';
  } finally {
    saving.value = false;
  }
}

function roleLabel(role: UserRole): string {
  return ALL_ROLES.find((r) => r.value === role)?.label ?? role;
}

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="max-w-5xl mx-auto space-y-4">
    <header class="bg-white border border-surface-border rounded p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 class="text-base sm:text-lg font-semibold text-slate-900">系统设置与账号管理</h1>
        <p class="text-xs text-slate-500 mt-0.5">
          管理企业账号与多角色授权、打印纸张与防自审策略、企微推送渠道及安卓客户端发布状态。
        </p>
      </div>
      <button
        type="button"
        class="min-h-[44px] px-3 py-1.5 text-xs border border-surface-border rounded-sm text-slate-700 hover:bg-slate-50"
        :disabled="loading"
        @click="loadAll"
      >
        {{ loading ? '刷新中...' : '刷新配置' }}
      </button>
    </header>

    <div
      role="tablist"
      aria-label="设置分类"
      class="flex flex-wrap gap-1 bg-white border border-surface-border rounded p-1"
    >
      <button
        type="button"
        role="tab"
        data-testid="settings-tab-users"
        :aria-selected="activeTab === 'users'"
        class="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium rounded-sm"
        :class="activeTab === 'users' ? 'text-brand font-semibold bg-brand-light/70' : 'text-slate-600'"
        @click="activeTab = 'users'"
      >
        账号与角色
      </button>
      <button
        type="button"
        role="tab"
        data-testid="settings-tab-system"
        :aria-selected="activeTab === 'system'"
        class="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium rounded-sm"
        :class="activeTab === 'system' ? 'text-brand font-semibold bg-brand-light/70' : 'text-slate-600'"
        @click="activeTab = 'system'"
      >
        公司与打印策略
      </button>
      <button
        type="button"
        role="tab"
        data-testid="settings-tab-notify"
        :aria-selected="activeTab === 'notify'"
        class="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium rounded-sm"
        :class="activeTab === 'notify' ? 'text-brand font-semibold bg-brand-light/70' : 'text-slate-600'"
        @click="activeTab = 'notify'"
      >
        推送渠道与企微校验
      </button>
      <button
        type="button"
        role="tab"
        data-testid="settings-tab-apk"
        :aria-selected="activeTab === 'apk'"
        class="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium rounded-sm"
        :class="activeTab === 'apk' ? 'text-brand font-semibold bg-brand-light/70' : 'text-slate-600'"
        @click="activeTab = 'apk'"
      >
        安卓客户端 APK
      </button>
    </div>

    <div
      v-if="errorMsg"
      role="alert"
      class="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm"
    >
      {{ errorMsg }}
    </div>
    <div
      v-if="successMsg"
      role="status"
      class="px-3 py-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-sm"
    >
      {{ successMsg }}
    </div>

    <!-- Users Tab -->
    <section
      v-if="activeTab === 'users'"
      role="tabpanel"
      class="bg-white border border-surface-border rounded p-4 sm:p-5 space-y-4"
    >
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-sm font-semibold text-slate-900">员工账号与多角色列表（{{ usersList.length }}）</h2>
        <button
          type="button"
          data-testid="open-new-user-btn"
          class="min-h-[44px] px-3.5 py-1.5 text-xs font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
          @click="openNewUserForm"
        >
          + 新增账号
        </button>
      </div>

      <div v-if="userFormOpen" class="p-4 bg-slate-50 border border-surface-border rounded space-y-3">
        <h3 class="text-xs font-semibold text-slate-900">
          {{ editingUserId ? `编辑账号：${userForm.username}` : '创建新账号' }}
        </h3>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label v-if="!editingUserId" class="block space-y-1">
            <span class="block text-xs text-slate-700">登录用户名 *</span>
            <input
              v-model="userForm.username"
              type="text"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs text-slate-700">真实姓名 *</span>
            <input
              v-model="userForm.realName"
              type="text"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs text-slate-700">
              {{ editingUserId ? '重置密码（留空不改）' : '初始密码（≥6位）*' }}
            </span>
            <input
              v-model="userForm.password"
              type="password"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs text-slate-700">手机号</span>
            <input
              v-model="userForm.phone"
              type="text"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs text-slate-700">企业微信 UserID</span>
            <input
              v-model="userForm.wecomUserId"
              type="text"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
            />
          </label>
        </div>

        <div class="space-y-1.5">
          <span class="block text-xs font-medium text-slate-700">分配角色（可多选）*</span>
          <div class="flex flex-wrap gap-3">
            <label
              v-for="r in ALL_ROLES"
              :key="r.value"
              class="inline-flex items-center gap-1.5 text-xs text-slate-800 cursor-pointer"
            >
              <input
                type="checkbox"
                :checked="userForm.roles.includes(r.value)"
                @change="toggleFormRole(r.value)"
              />
              <span>{{ r.label }}</span>
            </label>
          </div>
        </div>

        <div class="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            class="min-h-[44px] px-3 py-1.5 text-xs text-slate-600 bg-white border border-surface-border rounded-sm"
            @click="userFormOpen = false"
          >
            取消
          </button>
          <button
            type="button"
            class="min-h-[44px] px-4 py-1.5 text-xs font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
            :disabled="saving"
            @click="saveUserForm"
          >
            {{ saving ? '保存中...' : '保存账号' }}
          </button>
        </div>
      </div>

      <div class="cwt-table-wrapper">
        <table class="cwt-table cwt-table-responsive text-xs">
          <thead class="bg-slate-50 text-slate-600 border-b border-surface-border">
            <tr>
              <th class="text-left py-2 px-3 font-semibold">姓名 / 用户名</th>
              <th class="text-left py-2 px-3 font-semibold">角色</th>
              <th class="text-left py-2 px-3 font-semibold">企微 / 手机</th>
              <th class="text-left py-2 px-3 font-semibold">状态</th>
              <th class="text-right py-2 px-3 font-semibold">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="u in usersList" :key="u.id">
              <td data-label="姓名" class="py-2.5 px-3">
                <div class="font-semibold text-slate-900">{{ u.realName }}</div>
                <div class="font-mono text-[11px] text-slate-500">{{ u.username }}</div>
              </td>
              <td data-label="角色" class="py-2.5 px-3">
                <div class="flex flex-wrap gap-1">
                  <span
                    v-for="role in u.roles"
                    :key="role"
                    class="px-1.5 py-0.5 text-[11px] rounded-sm bg-brand-light text-brand"
                  >
                    {{ roleLabel(role) }}
                  </span>
                </div>
              </td>
              <td data-label="联系" class="py-2.5 px-3 text-slate-600">
                <div>{{ u.wecomUserId || '未绑企微' }}</div>
                <div class="text-[11px] text-slate-500">{{ u.phone || '—' }}</div>
              </td>
              <td data-label="状态" class="py-2.5 px-3">
                <span
                  class="px-1.5 py-0.5 text-[11px] rounded-sm border"
                  :class="
                    u.isActive
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-slate-500 border-slate-200'
                  "
                >
                  {{ u.isActive ? '正常启用' : '已禁用' }}
                </span>
              </td>
              <td data-label="操作" class="py-2.5 px-3 text-right">
                <div class="inline-flex flex-wrap items-center justify-end gap-1.5">
                  <button
                    type="button"
                    class="px-2 py-1 text-xs border border-surface-border rounded-sm hover:bg-slate-50"
                    @click="openEditUserForm(u)"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    class="px-2 py-1 text-xs border border-surface-border rounded-sm hover:bg-slate-50"
                    @click="toggleUserActive(u)"
                  >
                    {{ u.isActive ? '禁用' : '启用' }}
                  </button>
                  <button
                    type="button"
                    :data-testid="`revoke-tokens-${u.id}`"
                    class="px-2 py-1 text-xs text-red-700 border border-red-200 rounded-sm hover:bg-red-50"
                    @click="revokeUserTokens(u)"
                  >
                    吊销全部令牌
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- System & Print Settings Tab -->
    <section
      v-if="activeTab === 'system'"
      role="tabpanel"
      class="bg-white border border-surface-border rounded p-4 sm:p-5 space-y-4"
    >
      <h2 class="text-sm font-semibold text-slate-900">公司抬头、打印纸张与审批安全策略</h2>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label class="block space-y-1">
          <span class="block text-xs font-medium text-slate-700">公司抬头名称 *</span>
          <input
            v-model="settingsForm.companyName"
            data-testid="setting-company-name"
            type="text"
            class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
          />
        </label>

        <label class="block space-y-1">
          <span class="block text-xs font-medium text-slate-700">默认套打纸张尺寸</span>
          <select
            v-model="settingsForm.defaultPaperSize"
            class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
          >
            <option value="A4_PORTRAIT">A4 竖版报销单</option>
            <option value="A5_LANDSCAPE">A5 横版单联凭证</option>
          </select>
        </label>

        <label class="sm:col-span-2 block space-y-1">
          <span class="block text-xs font-medium text-slate-700">公开访问地址（推送直达链接 & 二维码基址）</span>
          <input
            v-model="settingsForm.publicBaseUrl"
            type="url"
            placeholder="例如：https://cw.example.com 或 http://192.168.1.50:5173"
            class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white font-mono"
          />
        </label>
      </div>

      <div class="space-y-2 pt-2 border-t border-slate-100 text-xs">
        <label class="flex items-center gap-2 cursor-pointer">
          <input v-model="settingsForm.showReprintWatermarkByDefault" type="checkbox" />
          <span class="text-slate-800 font-medium">
            打印次数 ≥ 1 时默认开启「复打件」防伪水印
          </span>
        </label>
        <label class="flex items-center gap-2 cursor-pointer">
          <input v-model="settingsForm.allowSelfApproval" type="checkbox" />
          <span class="text-slate-800 font-medium">
            允许单人自审自批（关闭时严格执行防自审校验，防止同一人既是申请人又是审/签人）
          </span>
        </label>
      </div>

      <div class="flex justify-end pt-2">
        <button
          type="button"
          data-testid="save-system-settings-btn"
          class="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
          :disabled="saving"
          @click="saveSettings"
        >
          {{ saving ? '保存中...' : '保存系统设置' }}
        </button>
      </div>
    </section>

    <!-- Notify & WW_verify Tab -->
    <section
      v-if="activeTab === 'notify'"
      role="tabpanel"
      class="bg-white border border-surface-border rounded p-4 sm:p-5 space-y-5"
    >
      <div class="space-y-4">
        <h2 class="text-sm font-semibold text-slate-900">审批消息推送渠道配置</h2>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">当前推送渠道</span>
            <select
              v-model="settingsForm.notifyChannel"
              class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="mock">模拟企微推送（局域网演示与扫码）</option>
              <option value="wecom">企业微信应用消息</option>
              <option value="webhook">企业微信群机器人 Webhook</option>
            </select>
          </label>

          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">超时自动催办阈值（小时，0 为关闭）</span>
            <input
              v-model.number="settingsForm.overdueRemindHours"
              type="number"
              min="0"
              max="720"
              class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
            />
          </label>
        </div>

        <div
          v-if="settingsForm.notifyChannel === 'wecom'"
          class="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 bg-slate-50 border border-surface-border rounded"
        >
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">CorpID</span>
            <input
              v-model="settingsForm.wecomCorpId"
              type="text"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white font-mono"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">AgentId</span>
            <input
              v-model="settingsForm.wecomAgentId"
              type="text"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white font-mono"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">
              Secret {{ settingsForm.wecomSecretConfigured ? '（已配置，留空保持）' : '' }}
            </span>
            <input
              v-model="settingsForm.wecomSecret"
              type="password"
              placeholder="输入新 Secret"
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white font-mono"
            />
          </label>
        </div>

        <div
          v-else-if="settingsForm.notifyChannel === 'webhook'"
          class="p-3.5 bg-slate-50 border border-surface-border rounded"
        >
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">企业微信群 Webhook URL</span>
            <input
              v-model="settingsForm.wecomWebhookUrl"
              type="url"
              placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
              class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white font-mono"
            />
          </label>
        </div>

        <div class="flex justify-end">
          <button
            type="button"
            class="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
            :disabled="saving"
            @click="saveSettings"
          >
            保存推送配置
          </button>
        </div>
      </div>

      <div class="pt-4 border-t border-slate-100 space-y-3">
        <div>
          <h3 class="text-sm font-semibold text-slate-900">企业微信域名归属校验文件（WW_verify_*.txt）</h3>
          <p class="text-xs text-slate-500 mt-0.5">
            上传后将自动托管在根路径 <code>/WW_verify_*.txt</code>，无需手动修改 Nginx 或静态目录。
          </p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">校验文件名</span>
            <input
              v-model="verifyFilename"
              data-testid="verify-filename-input"
              type="text"
              placeholder="WW_verify_xxxxxxxx.txt"
              class="w-full px-3 py-2 text-xs border border-surface-border rounded-sm bg-white font-mono"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">从本地选择 .txt 文件</span>
            <input
              type="file"
              accept=".txt,text/plain"
              class="w-full text-xs text-slate-600 py-1.5"
              @change="handleVerifyFilePicked"
            />
          </label>
          <label class="sm:col-span-2 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">校验文件内容</span>
            <textarea
              v-model="verifyContent"
              data-testid="verify-content-input"
              rows="2"
              placeholder="粘贴校验字符串"
              class="w-full px-3 py-2 text-xs border border-surface-border rounded-sm bg-white font-mono"
            />
          </label>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <span v-if="verifyResultPath" class="text-xs text-emerald-700 font-mono">
            已托管路径：{{ verifyResultPath }}
          </span>
          <button
            type="button"
            data-testid="upload-verify-btn"
            class="min-h-[44px] ml-auto px-4 py-2 text-xs font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
            :disabled="saving"
            @click="uploadVerifyFile"
          >
            上传校验文件
          </button>
        </div>
      </div>
    </section>

    <!-- Android APK Tab -->
    <section
      v-if="activeTab === 'apk'"
      role="tabpanel"
      class="bg-white border border-surface-border rounded p-4 sm:p-5 space-y-3"
    >
      <h2 class="text-sm font-semibold text-slate-900">Android 老板签批客户端分发状态</h2>
      <div v-if="appVersion" class="p-4 rounded bg-slate-50 border border-surface-border space-y-2 text-xs">
        <div>
          服务端版本号：<strong class="font-mono text-slate-900">v{{ appVersion.version }}</strong>
        </div>
        <div v-if="appVersion.hasApk" class="space-y-2">
          <div class="text-emerald-800 font-medium">
            已检测到安装包：{{ appVersion.filename }}
            <span v-if="appVersion.sizeBytes" class="text-slate-600">
              （{{ formatFileSize(appVersion.sizeBytes) }}）
            </span>
          </div>
          <a
            v-if="appVersion.downloadUrl"
            :href="appVersion.downloadUrl"
            download
            class="min-h-[44px] inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
          >
            下载最新 Android APK
          </a>
        </div>
        <p v-else class="text-slate-600">
          尚未在服务端 <code>data/releases/android/</code> 目录放置 APK 安装包，放置后此处将自动显示下载入口。
        </p>
      </div>
    </section>
  </div>
</template>
