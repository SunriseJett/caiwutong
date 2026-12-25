import { computed, ref } from 'vue';
import type { SystemSettingsDTO, UserDTO, UserRole } from '@caiwutong/shared';
import {
  apiFetch,
  clearStoredTokens,
  getStoredTokens,
  isNativeApp,
  setAuthFailureHandler,
  setStoredTokens,
} from './api';

export interface AppVersionInfo {
  version: string;
  hasApk: boolean;
  filename: string | null;
  downloadUrl: string | null;
  sizeBytes: number | null;
}

export interface LoginResult {
  user: UserDTO;
  accessToken?: string;
  refreshToken?: string;
}

const user = ref<UserDTO | null>(null);
const initialized = ref(false);
const loading = ref(false);
const settings = ref<SystemSettingsDTO | null>(null);
const apkUpdate = ref<AppVersionInfo | null>(null);
const apkBannerDismissed = ref(false);
const sessionExpiredSeq = ref(0);

let initInFlight: Promise<UserDTO | null> | null = null;

function bindFailureHandler(): void {
  setAuthFailureHandler(() => {
    const wasAuthenticated = Boolean(user.value);
    user.value = null;
    settings.value = null;
    if (initialized.value && wasAuthenticated) {
      sessionExpiredSeq.value += 1;
    }
  });
}

bindFailureHandler();

export function hasUserRole(target: UserDTO | null | undefined, role: UserRole): boolean {
  return Boolean(target?.roles.includes(role));
}

export function getDefaultRouteForUser(target: UserDTO | null | undefined): string {
  if (!target) {
    return '/login';
  }
  if (target.roles.includes('boss')) {
    return '/boss/pending';
  }
  if (target.roles.includes('finance')) {
    return '/finance';
  }
  if (target.roles.includes('hr') || target.roles.includes('rd')) {
    return '/vouchers/new';
  }
  if (target.roles.includes('admin')) {
    return '/settings';
  }
  return '/vouchers/new';
}

async function fetchSettingsQuietly(): Promise<void> {
  try {
    settings.value = await apiFetch<SystemSettingsDTO>('/api/settings');
  } catch {
    // Non-blocking: settings summary enriches company name & demo mode
  }
}

async function initAuth(): Promise<UserDTO | null> {
  bindFailureHandler();

  if (initialized.value) {
    return user.value;
  }
  if (initInFlight) {
    return initInFlight;
  }

  initInFlight = (async () => {
    try {
      if (isNativeApp()) {
        const { accessToken, refreshToken } = await getStoredTokens();
        if (!accessToken && !refreshToken) {
          user.value = null;
          return null;
        }
        const data = await apiFetch<{ user: UserDTO }>('/api/auth/me');
        user.value = data.user;
        await fetchSettingsQuietly();
      } else {
        const session = await apiFetch<{
          authenticated?: boolean;
          user: UserDTO | null;
          canRefresh?: boolean;
        }>('/api/auth/session', { skipAuthRefresh: true });

        if (session.user) {
          user.value = session.user;
          await fetchSettingsQuietly();
        } else if (session.canRefresh) {
          const refreshed = await apiFetch<{ user: UserDTO }>('/api/auth/refresh', {
            method: 'POST',
            body: JSON.stringify({ clientType: 'web' }),
            skipAuthRefresh: true,
          });
          user.value = refreshed.user;
          await fetchSettingsQuietly();
        } else {
          user.value = null;
        }
      }
    } catch {
      user.value = null;
    } finally {
      initialized.value = true;
    }
    return user.value;
  })().finally(() => {
    initInFlight = null;
  });

  return initInFlight;
}

async function login(username: string, password: string, deviceName?: string): Promise<UserDTO> {
  bindFailureHandler();
  loading.value = true;
  try {
    const native = isNativeApp();
    const res = await apiFetch<LoginResult>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: username.trim(),
        password,
        clientType: native ? 'android' : 'web',
        deviceName,
      }),
    });

    if (native && res.accessToken && res.refreshToken) {
      await setStoredTokens(res.accessToken, res.refreshToken);
    }

    user.value = res.user;
    initialized.value = true;
    await fetchSettingsQuietly();
    return res.user;
  } finally {
    loading.value = false;
  }
}

async function loginDemo(username: string): Promise<UserDTO> {
  return login(username, 'demo123456', 'Demo Quick Switch');
}

async function logout(): Promise<void> {
  loading.value = true;
  try {
    const native = isNativeApp();
    let payload: Record<string, unknown> = {};
    if (native) {
      const { refreshToken } = await getStoredTokens();
      if (refreshToken) {
        payload = { refreshToken };
      }
    }
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).catch(() => undefined);

    if (native) {
      await clearStoredTokens();
    }
    user.value = null;
    settings.value = null;
    initialized.value = true;
  } finally {
    loading.value = false;
  }
}

async function checkAppVersion(): Promise<AppVersionInfo | null> {
  try {
    const info = await apiFetch<AppVersionInfo>('/api/app/version', {
      skipAuthRefresh: true,
    });
    apkUpdate.value = info;
    return info;
  } catch {
    return null;
  }
}

function dismissApkBanner(): void {
  apkBannerDismissed.value = true;
}

/**
 * Shared authentication, role inspection, and APK update store.
 */
export function useAuthStore() {
  const isAuthenticated = computed(() => Boolean(user.value));

  return {
    user,
    initialized,
    loading,
    settings,
    apkUpdate,
    apkBannerDismissed,
    sessionExpiredSeq,
    isAuthenticated,
    hasRole: (role: UserRole) => hasUserRole(user.value, role),
    getDefaultRoute: () => getDefaultRouteForUser(user.value),
    initAuth,
    refreshSettings: fetchSettingsQuietly,
    login,
    loginDemo,
    logout,
    checkAppVersion,
    dismissApkBanner,
  };
}

export function resetAuthStoreForTest(): void {
  user.value = null;
  initialized.value = false;
  loading.value = false;
  settings.value = null;
  apkUpdate.value = null;
  apkBannerDismissed.value = false;
  sessionExpiredSeq.value = 0;
  initInFlight = null;
  bindFailureHandler();
}
