<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import type { UserRole } from '@caiwutong/shared';
import { ApiError, isNativeApp } from '../lib/api';
import { APP_VERSION, APP_VERSION_LABEL, buildVersionTooltip } from '../lib/app-version';
import { getDefaultRouteForUser, useAuthStore } from '../lib/auth-store';
import MockPushToast from './MockPushToast.vue';

interface NavItem {
  to: string;
  label: string;
  mobileLabel: string;
  visible: boolean;
}

const ROLE_LABELS: Record<UserRole, string> = {
  hr: '行政',
  rd: '研发部',
  finance: '财务',
  boss: '老板',
  admin: '管理员',
};

const DEMO_SWITCH_USERS = [
  { username: 'hr', label: '行政·张敏' },
  { username: 'rd', label: '研发部·陈工' },
  { username: 'finance', label: '财务·李会计' },
  { username: 'boss', label: '老板·王总' },
  { username: 'admin', label: '系统管理员' },
];

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const switching = ref(false);
const switchError = ref('');
const apkDialogRef = ref<HTMLDialogElement | null>(null);

const companyName = computed(() => auth.settings.value?.companyName || '财务通');
const userRolesText = computed(() =>
  (auth.user.value?.roles ?? []).map((r) => ROLE_LABELS[r] ?? r).join('/'),
);

const navItems = computed<NavItem[]>(() => {
  const isHr = auth.hasRole('hr');
  const isRd = auth.hasRole('rd');
  const isFinance = auth.hasRole('finance');
  const isBoss = auth.hasRole('boss');
  const isAdmin = auth.hasRole('admin');
  const isRdOnly = isRd && !isHr && !isFinance;

  return [
    {
      to: '/finance',
      label: '财务工作台',
      mobileLabel: '工作台',
      visible: isFinance || isAdmin,
    },
    {
      to: '/boss/pending',
      label: '老板待签',
      mobileLabel: '待签',
      visible: isBoss || isAdmin,
    },
    {
      to: '/ledger',
      label: '台账归档',
      mobileLabel: '台账',
      visible: isFinance || isBoss || isAdmin,
    },
    {
      to: '/vouchers/new',
      label: isRdOnly ? '日常报销' : '新建报销/付款',
      mobileLabel: isRdOnly ? '报销' : '新建',
      visible: isHr || isFinance || isRd,
    },
    {
      to: '/settings',
      label: '系统设置',
      mobileLabel: '设置',
      visible: isAdmin,
    },
  ].filter((item) => item.visible);
});

const showApkNotice = computed(
  () => Boolean(auth.apkUpdate.value?.hasApk) && !auth.apkBannerDismissed.value,
);

const showDemoSwitch = computed(() => auth.settings.value?.demoMode === true);
const footerBrandLabel = computed(() =>
  companyName.value === '财务通' ? '财务通' : `${companyName.value} · 财务通`,
);
const serverVersion = computed(() => auth.apkUpdate.value?.version?.trim() || '');
const showServerVersionMismatch = computed(
  () => Boolean(serverVersion.value) && serverVersion.value !== APP_VERSION,
);
const versionTooltip = computed(() => buildVersionTooltip(serverVersion.value));

function isCurrentPath(target: string): boolean {
  return route.path === target || route.path.startsWith(`${target}/`);
}

async function handleSwitchDemo(event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement;
  const username = select.value;
  const previousUsername = auth.user.value?.username ?? '';
  if (!username || username === previousUsername) return;
  switchError.value = '';
  switching.value = true;
  try {
    const nextUser = await auth.loginDemo(username);
    await router.push(getDefaultRouteForUser(nextUser));
  } catch (err) {
    select.value = auth.user.value?.username ?? previousUsername;
    switchError.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '切换演示角色失败，请重试';
  } finally {
    switching.value = false;
  }
}

async function handleLogout(): Promise<void> {
  await auth.logout();
  await router.push('/login');
}

function openApkDialog(): void {
  apkDialogRef.value?.showModal();
}

function closeApkDialog(): void {
  apkDialogRef.value?.close();
}

onMounted(() => {
  if (!isNativeApp()) {
    void auth.checkAppVersion();
  }
});
</script>

<template>
  <div class="min-h-dvh flex flex-col bg-surface-page text-slate-800">
    <a
      href="#main-content"
      class="visually-hidden fixed top-2 left-2 z-50 px-3 py-1.5 bg-brand text-white text-xs rounded-sm"
    >
      跳到主要内容
    </a>

    <header
      class="sticky top-0 z-30 bg-brand text-white border-b border-slate-800/30 safe-top-bar"
    >
      <div class="max-w-7xl mx-auto px-3 md:px-5 min-h-12 py-1 flex items-center justify-between gap-3">
        <div class="flex items-center gap-4 min-w-0">
          <RouterLink
            to="/"
            class="flex items-center gap-2 font-semibold text-sm tracking-tight text-white shrink-0"
          >
            <span
              class="inline-flex items-center justify-center w-6 h-6 rounded-sm bg-white/15 border border-white/25 text-xs font-bold"
              aria-hidden="true"
            >
              财
            </span>
            <span class="truncate max-w-[160px] sm:max-w-[220px]">{{ companyName }}</span>
          </RouterLink>

          <nav aria-label="主导航" class="hidden md:flex items-center gap-1">
            <ul class="flex items-center gap-1">
              <li v-for="item in navItems" :key="item.to">
                <RouterLink
                  :to="item.to"
                  :aria-current="isCurrentPath(item.to) ? 'page' : undefined"
                  class="px-2.5 py-1.5 text-xs font-medium rounded-sm transition-colors inline-flex items-center border"
                  :class="
                    isCurrentPath(item.to)
                      ? 'bg-white text-brand border-white font-semibold'
                      : 'text-slate-100 border-transparent hover:bg-white/10'
                  "
                >
                  {{ item.label }}
                </RouterLink>
              </li>
            </ul>
          </nav>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            v-if="showApkNotice"
            type="button"
            class="hidden sm:inline-flex items-center px-2 py-1 text-[11px] bg-white/15 hover:bg-white/25 text-white border border-white/25 rounded-sm"
            @click="openApkDialog"
          >
            Android 客户端 v{{ auth.apkUpdate.value?.version }}
          </button>

          <div v-if="showDemoSwitch" class="hidden sm:inline-flex relative items-center shrink-0">
            <label for="demo-role-select" class="visually-hidden">
              切换演示角色
            </label>
            <select
              id="demo-role-select"
              :value="auth.user.value?.username"
              :disabled="switching"
              class="bg-white/10 hover:bg-white/15 text-white text-xs border border-white/25 rounded-sm px-2.5 py-1 min-h-[30px] leading-normal whitespace-nowrap cursor-pointer disabled:opacity-60"
              @change="handleSwitchDemo"
            >
              <option
                v-for="demo in DEMO_SWITCH_USERS"
                :key="demo.username"
                :value="demo.username"
                class="text-slate-900 bg-white"
              >
                {{ demo.label }}
              </option>
            </select>
          </div>

          <div class="text-xs text-slate-100 flex items-center gap-1.5">
            <span class="font-medium">{{ auth.user.value?.realName }}</span>
            <span
              v-if="userRolesText"
              class="hidden sm:inline px-1.5 py-0.5 text-[11px] bg-white/15 rounded-sm"
            >
              {{ userRolesText }}
            </span>
          </div>

          <button
            type="button"
            class="min-h-[44px] sm:min-h-[30px] px-3 sm:px-2.5 py-1 text-xs text-slate-100 hover:text-white hover:bg-white/15 border border-white/20 rounded-sm whitespace-nowrap shrink-0"
            @click="handleLogout"
          >
            退出
          </button>
        </div>
      </div>
    </header>

    <div
      v-if="switchError"
      role="alert"
      class="max-w-7xl mx-auto w-full px-3 md:px-5 pt-3"
    >
      <div
        class="flex items-center justify-between gap-2 px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm"
      >
        <span>{{ switchError }}</span>
        <button
          type="button"
          class="text-red-700 hover:underline shrink-0"
          @click="switchError = ''"
        >
          关闭
        </button>
      </div>
    </div>

    <main id="main-content" tabindex="-1" class="flex-1 w-full max-w-7xl mx-auto px-3 md:px-5 pt-4 pb-3">
      <slot />
    </main>

    <footer
      data-testid="app-version-footer"
      class="w-full max-w-7xl mx-auto px-3 md:px-5 pt-2.5 pb-20 md:pb-4 border-t border-surface-border/70 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 print:hidden"
    >
      <span class="truncate">{{ footerBrandLabel }}</span>
      <span class="font-mono tabular-nums" :title="versionTooltip">
        {{ APP_VERSION_LABEL }}
        <span v-if="showServerVersionMismatch" class="font-sans">
          （服务端 v{{ serverVersion }}）
        </span>
      </span>
    </footer>

    <nav
      aria-label="移动端快捷导航"
      class="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-surface-border safe-bottom-bar"
    >
      <ul class="grid gap-1 px-1 pt-1" :style="{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }">
        <li v-for="item in navItems" :key="item.to" class="flex">
          <RouterLink
            :to="item.to"
            :aria-current="isCurrentPath(item.to) ? 'page' : undefined"
            class="w-full flex flex-col items-center justify-center py-1.5 px-1 text-xs rounded-sm border-t-2"
            :class="
              isCurrentPath(item.to)
                ? 'border-brand text-brand font-semibold bg-brand-light/60'
                : 'border-transparent text-slate-600'
            "
          >
            <span>{{ item.mobileLabel }}</span>
          </RouterLink>
        </li>
      </ul>
    </nav>

    <dialog
      ref="apkDialogRef"
      aria-labelledby="apk-dialog-title"
      class="p-0 rounded border border-surface-border bg-white text-slate-800 max-w-sm w-[calc(100%-2rem)] backdrop:bg-slate-900/40"
    >
      <div class="p-4 space-y-3">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2">
          <h2 id="apk-dialog-title" class="text-sm font-semibold text-slate-900">
            Android 老板签批客户端
          </h2>
          <button
            type="button"
            class="text-xs text-slate-500 hover:text-slate-800 px-1.5 py-0.5"
            @click="closeApkDialog"
          >
            关闭
          </button>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">
          服务端已托管最新 Android 安装包（版本 v{{ auth.apkUpdate.value?.version }}，文件
          {{ auth.apkUpdate.value?.filename }}）。
        </p>
        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            class="px-3 py-1.5 text-xs border border-surface-border rounded-sm text-slate-600 hover:bg-slate-50"
            @click="
              auth.dismissApkBanner();
              closeApkDialog();
            "
          >
            暂不提示
          </button>
          <a
            v-if="auth.apkUpdate.value?.downloadUrl"
            :href="auth.apkUpdate.value.downloadUrl"
            download
            class="inline-flex items-center px-3 py-1.5 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm"
          >
            下载 APK
          </a>
        </div>
      </div>
    </dialog>

    <MockPushToast />
  </div>
</template>
