import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import type { UserDTO } from '@caiwutong/shared';

const KEY_SERVER_BASE_URL = 'cwt_server_base_url';
const KEY_ACCESS_TOKEN = 'cwt_access_token';
const KEY_REFRESH_TOKEN = 'cwt_refresh_token';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiFetchOptions extends RequestInit {
  skipAuthRefresh?: boolean;
}

let authFailureHandler: (() => void) | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export function setAuthFailureHandler(handler: (() => void) | null): void {
  authFailureHandler = handler;
}

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

export async function getServerBaseUrl(): Promise<string> {
  if (!isNativeApp()) {
    return '';
  }
  const { value } = await Preferences.get({ key: KEY_SERVER_BASE_URL });
  return value ? normalizeBaseUrl(value) : '';
}

export async function setServerBaseUrl(url: string): Promise<void> {
  const normalized = normalizeBaseUrl(url);
  if (!normalized) {
    await Preferences.remove({ key: KEY_SERVER_BASE_URL });
    return;
  }
  await Preferences.set({ key: KEY_SERVER_BASE_URL, value: normalized });
}

export async function getStoredTokens(): Promise<{
  accessToken: string | null;
  refreshToken: string | null;
}> {
  const [accessRes, refreshRes] = await Promise.all([
    Preferences.get({ key: KEY_ACCESS_TOKEN }),
    Preferences.get({ key: KEY_REFRESH_TOKEN }),
  ]);
  return {
    accessToken: accessRes.value ?? null,
    refreshToken: refreshRes.value ?? null,
  };
}

export async function setStoredTokens(
  accessToken: string | null,
  refreshToken: string | null,
): Promise<void> {
  if (accessToken) {
    await Preferences.set({ key: KEY_ACCESS_TOKEN, value: accessToken });
  } else {
    await Preferences.remove({ key: KEY_ACCESS_TOKEN });
  }

  if (refreshToken) {
    await Preferences.set({ key: KEY_REFRESH_TOKEN, value: refreshToken });
  } else {
    await Preferences.remove({ key: KEY_REFRESH_TOKEN });
  }
}

export async function clearStoredTokens(): Promise<void> {
  await Promise.all([
    Preferences.remove({ key: KEY_ACCESS_TOKEN }),
    Preferences.remove({ key: KEY_REFRESH_TOKEN }),
  ]);
}

export async function resolveApiUrl(path: string): Promise<string> {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!isNativeApp()) {
    return normalizedPath;
  }
  const baseUrl = await getServerBaseUrl();
  if (!baseUrl) {
    throw new ApiError(0, '请先在登录页配置服务器地址', 'MISSING_SERVER_URL');
  }
  return `${baseUrl}${normalizedPath}`;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  let code: string | undefined;
  let message = `请求失败 (${res.status})`;
  let details: unknown;

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const payload = (await res.json()) as {
        error?: string;
        message?: string;
        details?: unknown;
      };
      code = payload.error;
      if (payload.message) {
        message = payload.message;
      }
      details = payload.details;
    } catch {
      // keep fallback message
    }
  } else {
    try {
      const text = await res.text();
      if (text.trim()) {
        message = text.trim();
      }
    } catch {
      // keep fallback message
    }
  }

  return new ApiError(res.status, message, code, details);
}

interface RefreshResponse {
  user: UserDTO;
  accessToken?: string;
  refreshToken?: string;
}

async function refreshSessionSingleFlight(): Promise<boolean> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const native = isNativeApp();
      let body: Record<string, unknown> = { clientType: 'web' };

      if (native) {
        const { refreshToken } = await getStoredTokens();
        if (!refreshToken) {
          await clearStoredTokens();
          authFailureHandler?.();
          return false;
        }
        body = { refreshToken, clientType: 'android' };
      }

      const url = await resolveApiUrl('/api/auth/refresh');
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: native ? 'omit' : 'include',
      });

      if (!res.ok) {
        if (native) {
          await clearStoredTokens();
        }
        authFailureHandler?.();
        return false;
      }

      const data = (await res.json()) as RefreshResponse;
      if (native && data.accessToken && data.refreshToken) {
        await setStoredTokens(data.accessToken, data.refreshToken);
      }
      return true;
    } catch {
      if (isNativeApp()) {
        await clearStoredTokens();
      }
      authFailureHandler?.();
      return false;
    }
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

function isAuthEndpoint(path: string): boolean {
  return (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/refresh') ||
    path.startsWith('/api/auth/logout')
  );
}

async function buildRequestInit(init: ApiFetchOptions): Promise<RequestInit> {
  const headers = new Headers(init.headers);
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;

  if (!isFormData && init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const native = isNativeApp();
  if (native && !headers.has('Authorization')) {
    const { accessToken } = await getStoredTokens();
    if (accessToken) {
      headers.set('Authorization', `Bearer ${accessToken}`);
    }
  }

  const { skipAuthRefresh: _skip, ...rest } = init;
  return {
    ...rest,
    headers,
    credentials: rest.credentials ?? (native ? 'omit' : 'include'),
  };
}

/**
 * Low-level authenticated fetch returning the raw Response (for binary blobs,
 * PDFs, images, and CSV downloads), sharing URL resolution, request headers,
 * and single-flight 401 refresh with `apiFetch`.
 */
export async function apiFetchRaw(path: string, init: ApiFetchOptions = {}): Promise<Response> {
  const url = await resolveApiUrl(path);
  const reqInit = await buildRequestInit(init);
  let res = await fetch(url, reqInit);

  if (res.status === 401 && !init.skipAuthRefresh && !isAuthEndpoint(path)) {
    const refreshed = await refreshSessionSingleFlight();
    if (refreshed) {
      const retryInit = await buildRequestInit(init);
      res = await fetch(url, retryInit);
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  return res;
}

/**
 * Unified API fetch wrapper for Web (HttpOnly cookies) and Capacitor Android
 * (Bearer tokens stored in Preferences), with single-flight 401 token refresh.
 */
export async function apiFetch<T>(path: string, init: ApiFetchOptions = {}): Promise<T> {
  const res = await apiFetchRaw(path, init);

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }

  const text = await res.text();
  return text as unknown as T;
}

export function resetApiStateForTest(): void {
  authFailureHandler = null;
  refreshInFlight = null;
}
