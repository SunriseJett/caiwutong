<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { FIELD_MAX_LENGTH, validateHttpUrl } from '@caiwutong/shared';
import {
  apiFetch,
  ApiError,
  getServerBaseUrl,
  isNativeApp,
  normalizeBaseUrl,
  setServerBaseUrl,
} from '../lib/api';
import { APP_VERSION_LABEL, buildVersionTooltip } from '../lib/app-version';
import { getDefaultRouteForUser, useAuthStore } from '../lib/auth-store';

const DEMO_ACCOUNTS = [
  { username: 'hr', roleLabel: '行政', realName: '张敏', desc: '填报费用/差旅/付款单据' },
  { username: 'rd', roleLabel: '研发部', realName: '陈工', desc: '填报日常报销与个人单据' },
  { username: 'finance', roleLabel: '财务', realName: '李会计', desc: '审核单据与PDF打印' },
  { username: 'boss', roleLabel: '老板', realName: '王总', desc: '移动端手写签字审批' },
  { username: 'admin', roleLabel: '管理员', realName: '系统管理员', desc: '账号权限与企微通知配置' },
] as const;

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const username = ref('');
const password = ref('');
const showPassword = ref(false);
const submitting = ref(false);
const formError = ref('');
const usernameInputRef = ref<HTMLInputElement | null>(null);
const passwordInputRef = ref<HTMLInputElement | null>(null);

const nativePlatform = isNativeApp();
const showServerConfig = ref(nativePlatform);
const serverUrlInput = ref('');
const serverSavedMsg = ref('');
const healthDemoMode = ref<boolean | null>(null);

const versionTooltip = buildVersionTooltip();

const showDemoPanel = computed(() => healthDemoMode.value === true);

async function fetchHealthDemoMode(): Promise<void> {
  try {
    const res = await apiFetch<{ ok?: boolean; demoMode?: boolean }>('/api/health', {
      skipAuthRefresh: true,
    });
    healthDemoMode.value = res?.demoMode === true;
  } catch {
    healthDemoMode.value = false;
  }
}

function resolveSafeRedirect(fallbackRoute: string): string {
  const raw = route.query.redirect;
  if (typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//')) {
    return raw;
  }
  return fallbackRoute;
}

async function validateAndSaveServerUrl(raw: string): Promise<boolean> {
  const trimmed = normalizeBaseUrl(raw);
  if (trimmed) {
    const urlErr = validateHttpUrl(trimmed, '服务器地址');
    if (urlErr) {
      formError.value = urlErr;
      return false;
    }
  }
  await setServerBaseUrl(trimmed);
  serverUrlInput.value = trimmed;
  return true;
}

async function saveServerConfig(): Promise<void> {
  formError.value = '';
  serverSavedMsg.value = '';
  const ok = await validateAndSaveServerUrl(serverUrlInput.value);
  if (!ok) return;
  serverSavedMsg.value = serverUrlInput.value ? '服务器地址已保存' : '已清除服务器地址';
  if (serverUrlInput.value) {
    await fetchHealthDemoMode();
  }
}

async function performLogin(user: string, pwd: string): Promise<void> {
  formError.value = '';
  submitting.value = true;
  try {
    if (nativePlatform) {
      const currentBase = await getServerBaseUrl();
      const inputBase = normalizeBaseUrl(serverUrlInput.value);
      if (inputBase !== currentBase) {
        const ok = await validateAndSaveServerUrl(inputBase);
        if (!ok) {
          return;
        }
      }
    }
    const loggedInUser = await auth.login(user, pwd);
    const target = resolveSafeRedirect(getDefaultRouteForUser(loggedInUser));
    await router.replace(target);
  } catch (err) {
    if (err instanceof ApiError) {
      formError.value = err.message;
    } else {
      formError.value = '登录失败，请检查网络连接或服务器地址';
    }
  } finally {
    submitting.value = false;
  }
}

async function handleSubmit(): Promise<void> {
  const trimmedUser = username.value.trim();
  if (!trimmedUser) {
    formError.value = '请输入登录账号';
    usernameInputRef.value?.focus();
    return;
  }
  if (!password.value) {
    formError.value = '请输入登录密码';
    passwordInputRef.value?.focus();
    return;
  }
  await performLogin(trimmedUser, password.value);
}

async function handleDemoLogin(demoUsername: string): Promise<void> {
  username.value = demoUsername;
  password.value = 'demo123456';
  await performLogin(demoUsername, 'demo123456');
}

onMounted(async () => {
  if (nativePlatform) {
    serverUrlInput.value = await getServerBaseUrl();
    if (serverUrlInput.value) {
      await fetchHealthDemoMode();
    }
    return;
  }
  await fetchHealthDemoMode();
});
</script>

<template>
  <main class="min-h-dvh bg-surface-page flex flex-col justify-center px-4 py-8">
    <div class="w-full max-w-md mx-auto space-y-4">
      <div class="bg-white border border-surface-border rounded p-6">
        <div class="flex items-center gap-2.5 pb-4 mb-5 border-b border-slate-100">
          <div
            class="w-8 h-8 rounded-sm bg-brand text-white flex items-center justify-center font-bold text-sm"
            aria-hidden="true"
          >
            财
          </div>
          <div>
            <h1 class="text-lg font-semibold text-slate-900 leading-tight">财务通</h1>
            <p class="text-xs text-slate-500">企业费用报销、对公付款与电子签批</p>
          </div>
        </div>

        <form method="post" class="space-y-4" novalidate @submit.prevent="handleSubmit">
          <div class="space-y-1">
            <label for="login-username" class="block text-xs font-medium text-slate-700">
              账号
            </label>
            <input
              id="login-username"
              ref="usernameInputRef"
              v-model="username"
              name="username"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.username"
              autocomplete="username"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="next"
              required
              :aria-invalid="formError && !username.trim() ? 'true' : 'false'"
              class="field-input w-full px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-sm text-slate-900"
              placeholder="输入用户名，如 finance / boss"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <label for="login-password" class="block text-xs font-medium text-slate-700">
                密码
              </label>
              <button
                type="button"
                :aria-pressed="showPassword"
                class="text-xs text-brand hover:underline px-1"
                @click="showPassword = !showPassword"
              >
                {{ showPassword ? '隐藏密码' : '显示密码' }}
              </button>
            </div>
            <input
              id="login-password"
              ref="passwordInputRef"
              v-model="password"
              name="password"
              :type="showPassword ? 'text' : 'password'"
              :maxlength="FIELD_MAX_LENGTH.password"
              autocomplete="current-password"
              enterkeyhint="done"
              required
              :aria-invalid="formError && !password ? 'true' : 'false'"
              class="field-input w-full px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-sm text-slate-900"
              placeholder="请输入密码"
            />
          </div>

          <div
            v-if="formError"
            role="alert"
            class="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm"
          >
            {{ formError }}
          </div>

          <button
            type="submit"
            :disabled="submitting"
            class="w-full py-2.5 px-4 text-sm font-medium text-white bg-brand hover:bg-brand-hover disabled:opacity-60 rounded-sm transition-colors"
          >
            {{ submitting ? '正在登录...' : '登录系统' }}
          </button>
        </form>
      </div>

      <section
        v-if="showDemoPanel"
        aria-labelledby="demo-login-heading"
        class="bg-white border border-surface-border rounded p-4 space-y-3"
      >
        <div class="flex items-center justify-between">
          <h2 id="demo-login-heading" class="text-xs font-semibold text-slate-700">
            演示角色快速体验
          </h2>
          <span class="text-[11px] text-slate-500 font-mono">默认密码 demo123456</span>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <button
            v-for="acc in DEMO_ACCOUNTS"
            :key="acc.username"
            type="button"
            :disabled="submitting"
            class="last:odd:col-span-2 text-left p-2.5 border border-surface-border rounded-sm hover:border-brand hover:bg-brand-light/40 transition-colors disabled:opacity-60"
            @click="handleDemoLogin(acc.username)"
          >
            <div class="flex items-center justify-between gap-1">
              <span class="text-xs font-semibold text-slate-900">{{ acc.realName }}</span>
              <span class="text-[11px] px-1.5 py-0.5 bg-slate-100 text-slate-700 rounded-sm">
                {{ acc.roleLabel }}
              </span>
            </div>
            <p class="mt-1 text-[11px] text-slate-500 leading-snug">{{ acc.desc }}</p>
          </button>
        </div>
      </section>

      <section
        aria-labelledby="server-config-heading"
        class="bg-white border border-surface-border rounded p-4"
      >
        <div class="flex items-center justify-between">
          <h2 id="server-config-heading" class="text-xs font-semibold text-slate-700">
            服务器连接设置{{ nativePlatform ? '（Android 端必填）' : '（原生 App 用）' }}
          </h2>
          <button
            type="button"
            :aria-expanded="showServerConfig"
            aria-controls="server-config-panel"
            class="text-xs text-brand hover:underline"
            @click="showServerConfig = !showServerConfig"
          >
            {{ showServerConfig ? '收起' : '展开设置' }}
          </button>
        </div>

        <div v-if="showServerConfig" id="server-config-panel" class="mt-3 space-y-2">
          <label for="server-base-url" class="block text-[11px] text-slate-600">
            后端服务地址（例如 http://192.168.1.10:3000）
          </label>
          <div class="flex gap-2">
            <input
              id="server-base-url"
              v-model="serverUrlInput"
              type="url"
              :maxlength="FIELD_MAX_LENGTH.url"
              inputmode="url"
              autocomplete="url"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              placeholder="http://192.168.1.10:3000"
              class="flex-1 min-w-0 px-2.5 py-1.5 text-sm border border-slate-300 rounded-sm text-slate-900"
            />
            <button
              type="button"
              class="px-3 py-1.5 text-xs font-medium text-brand border border-brand rounded-sm hover:bg-brand-light shrink-0"
              @click="saveServerConfig"
            >
              保存
            </button>
          </div>
          <p v-if="serverSavedMsg" role="status" class="text-[11px] text-emerald-700">
            {{ serverSavedMsg }}
          </p>
        </div>
      </section>

      <footer
        data-testid="login-version-footer"
        class="pt-1 text-center text-[11px] text-slate-400 font-mono tabular-nums print:hidden"
      >
        <span :title="versionTooltip">{{ APP_VERSION_LABEL }}</span>
      </footer>
    </div>
  </main>
</template>
