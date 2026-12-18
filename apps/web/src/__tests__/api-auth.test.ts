import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import type { UserDTO } from '@caiwutong/shared';

const capacitorState = {
  native: false,
  prefs: new Map<string, string>(),
};

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => capacitorState.native,
  },
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: capacitorState.prefs.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      capacitorState.prefs.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      capacitorState.prefs.delete(key);
    },
  },
}));

import {
  ApiError,
  apiFetch,
  getStoredTokens,
  resetApiStateForTest,
  setAuthFailureHandler,
  setServerBaseUrl,
  setStoredTokens,
} from '../lib/api';
import { resetAuthStoreForTest, useAuthStore } from '../lib/auth-store';
import { buildQrSvgData, encodeQrMatrix, renderQrCodeSvg } from '../lib/qrcode-svg';
import { createAppRouter } from '../router';
import AppShell from '../components/AppShell.vue';
import LoginView from '../views/LoginView.vue';

function makeUser(overrides: Partial<UserDTO> = {}): UserDTO {
  return {
    id: 'user-boss-1',
    username: 'boss',
    realName: '王总',
    roles: ['boss'],
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('apiFetch silent refresh and dual-mode auth', () => {
  beforeEach(() => {
    capacitorState.native = false;
    capacitorState.prefs.clear();
    resetApiStateForTest();
    resetAuthStoreForTest();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refreshes silently once on 401 and replays original request (single-flight)', async () => {
    let voucherCalls = 0;
    let refreshCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/vouchers/v-1' || url === '/api/vouchers/v-2') {
        voucherCalls += 1;
        if (voucherCalls <= 2) {
          return jsonResponse({ error: 'UNAUTHORIZED', message: 'expired' }, 401);
        }
        return jsonResponse({ id: url.split('/').pop(), ok: true }, 200);
      }
      if (url === '/api/auth/refresh') {
        refreshCalls += 1;
        return jsonResponse({ user: makeUser() }, 200);
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    });

    vi.stubGlobal('fetch', fetchMock);

    const [res1, res2] = await Promise.all([
      apiFetch<{ id: string; ok: boolean }>('/api/vouchers/v-1'),
      apiFetch<{ id: string; ok: boolean }>('/api/vouchers/v-2'),
    ]);

    expect(res1).toEqual({ id: 'v-1', ok: true });
    expect(res2).toEqual({ id: 'v-2', ok: true });
    expect(refreshCalls).toBe(1);
    expect(voucherCalls).toBe(4);
  });

  it('invokes auth failure handler and clears native tokens when refresh fails', async () => {
    capacitorState.native = true;
    await setServerBaseUrl('http://192.168.1.20:3000/');
    await setStoredTokens('expired-access', 'bad-refresh');

    const onAuthFailure = vi.fn();
    setAuthFailureHandler(onAuthFailure);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'http://192.168.1.20:3000/api/auth/me') {
        const headers = new Headers(init?.headers);
        expect(headers.get('Authorization')).toBe('Bearer expired-access');
        return jsonResponse({ error: 'UNAUTHORIZED', message: 'expired' }, 401);
      }
      if (url === 'http://192.168.1.20:3000/api/auth/refresh') {
        return jsonResponse({ error: 'AUTH_FAILED', message: 'refresh revoked' }, 401);
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    });

    vi.stubGlobal('fetch', fetchMock);

    await expect(apiFetch('/api/auth/me')).rejects.toBeInstanceOf(ApiError);
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
    expect(await getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
  });

  it('injects updated Bearer token after native refresh succeeds', async () => {
    capacitorState.native = true;
    await setServerBaseUrl('http://10.0.2.2:3000');
    await setStoredTokens('old-access', 'old-refresh');

    let meAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === 'http://10.0.2.2:3000/api/auth/me') {
        meAttempts += 1;
        if (meAttempts === 1) {
          expect(headers.get('Authorization')).toBe('Bearer old-access');
          return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
        }
        expect(headers.get('Authorization')).toBe('Bearer new-access');
        return jsonResponse({ user: makeUser() }, 200);
      }
      if (url === 'http://10.0.2.2:3000/api/auth/refresh') {
        return jsonResponse(
          {
            user: makeUser(),
            accessToken: 'new-access',
            refreshToken: 'new-refresh',
          },
          200,
        );
      }
      return jsonResponse({}, 404);
    });

    vi.stubGlobal('fetch', fetchMock);

    const result = await apiFetch<{ user: UserDTO }>('/api/auth/me');
    expect(result.user.username).toBe('boss');
    expect(await getStoredTokens()).toEqual({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    });
  });
});

describe('router auth guard and push deep-link flow', () => {
  beforeEach(() => {
    capacitorState.native = false;
    capacitorState.prefs.clear();
    resetApiStateForTest();
    resetAuthStoreForTest();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('allows authenticated user to open /vouchers/:id?from=push directly', async () => {
    const boss = makeUser({ roles: ['boss'] });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/me') {
        return jsonResponse({ user: boss }, 200);
      }
      if (url === '/api/settings') {
        return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
      }
      return jsonResponse({}, 200);
    });
    vi.stubGlobal('fetch', fetchMock);

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/v-push-99?from=push');
    await router.isReady();

    expect(router.currentRoute.value.fullPath).toBe('/vouchers/v-push-99?from=push');
  });

  it('redirects unauthenticated push deep-link to /login with redirect query and restores after login', async () => {
    const boss = makeUser({ roles: ['boss'] });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/me') {
        return jsonResponse({ error: 'UNAUTHORIZED', message: 'not logged in' }, 401);
      }
      if (url === '/api/auth/refresh') {
        return jsonResponse({ error: 'UNAUTHORIZED', message: 'no refresh cookie' }, 401);
      }
      if (url === '/api/auth/login') {
        return jsonResponse({ user: boss }, 200);
      }
      if (url === '/api/settings') {
        return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
      }
      return jsonResponse({}, 200);
    });
    vi.stubGlobal('fetch', fetchMock);

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/v-push-99?from=push');
    await router.isReady();

    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.redirect).toBe('/vouchers/v-push-99?from=push');

    const store = useAuthStore();
    await store.login('boss', 'demo123456');

    const redirectTarget = String(router.currentRoute.value.query.redirect || '/');
    await router.replace(redirectTarget);
    expect(router.currentRoute.value.fullPath).toBe('/vouchers/v-push-99?from=push');
  });

  it('routes boss from / to /boss/pending and finance from / to /finance', async () => {
    const store = useAuthStore();
    const finance = makeUser({ id: 'u-fin', username: 'finance', realName: '李会计', roles: ['finance'] });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse({ user: finance }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
        }
        return jsonResponse({}, 200);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/finance');

    resetAuthStoreForTest();
    const boss = makeUser({ roles: ['boss'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse({ user: boss }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
        }
        return jsonResponse({}, 200);
      }),
    );

    const bossRouter = createAppRouter(createMemoryHistory());
    await bossRouter.push('/');
    await bossRouter.isReady();
    expect(bossRouter.currentRoute.value.path).toBe('/boss/pending');
    expect(store.user.value).toBeDefined();
  });
});

describe('qrcode-svg and UI shell components', () => {
  beforeEach(() => {
    capacitorState.native = false;
    capacitorState.prefs.clear();
    resetApiStateForTest();
    resetAuthStoreForTest();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('encodes LAN push URL into valid QR matrix with finder patterns and SVG output', () => {
    const url = 'http://192.168.1.50:5173/vouchers/v-123?from=push';
    const matrix = encodeQrMatrix(url);
    expect(matrix.size).toBeGreaterThanOrEqual(29);
    // Top-left finder center (3,3) and border (0,0) must be dark
    expect(matrix.modules[0]).toBe(1);
    expect(matrix.modules[3 * matrix.size + 3]).toBe(1);
    // Top-right finder center (3, size-4)
    expect(matrix.modules[3 * matrix.size + (matrix.size - 4)]).toBe(1);
    // Bottom-left finder center (size-4, 3)
    expect(matrix.modules[(matrix.size - 4) * matrix.size + 3]).toBe(1);

    const data = buildQrSvgData(url);
    expect(data.pathD.length).toBeGreaterThan(100);
    const svg = renderQrCodeSvg(url);
    expect(svg).toContain('<svg');
    expect(svg).toContain('role="img"');
  });

  it('renders LoginView with autofill attributes and handles demo quick login', async () => {
    const hrUser = makeUser({ id: 'u-hr', username: 'hr', realName: '张敏', roles: ['hr'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
        }
        if (url === '/api/auth/refresh') {
          return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
        }
        if (url === '/api/auth/login') {
          return jsonResponse({ user: hrUser }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
        }
        return jsonResponse({}, 200);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/login');
    await router.isReady();

    const wrapper = mount(LoginView, {
      global: { plugins: [router] },
    });

    const userInput = wrapper.find('input[name="username"]');
    const passInput = wrapper.find('input[name="password"]');
    expect(userInput.attributes('autocomplete')).toBe('username');
    expect(passInput.attributes('autocomplete')).toBe('current-password');

    const demoBtn = wrapper.findAll('button').find((b) => b.text().includes('张敏'));
    expect(demoBtn).toBeDefined();
    await demoBtn!.trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/vouchers/new');
    wrapper.unmount();
  });

  it('renders AppShell navigation and MockPushToast card with deep-link & QR', async () => {
    const boss = makeUser({ roles: ['boss'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse({ user: boss }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '测试科技', demoMode: true }, 200);
        }
        if (url === '/api/app/version') {
          return jsonResponse({ version: '0.1.0', hasApk: false, filename: null, downloadUrl: null, sizeBytes: null }, 200);
        }
        if (url === '/api/notifications/mock-feed') {
          return jsonResponse({
            items: [
              {
                id: 'notif-1',
                voucherId: 'v-88',
                voucherNo: 'BX-20261218-001',
                event: 'finance_approve',
                fromStatus: 'pending_finance',
                toStatus: 'pending_boss',
                title: '待老板签批：BX-20261218-001',
                description: '事由：差旅报销 | 金额：¥320.00',
                urlPath: '/vouchers/v-88?from=push',
                targetUserIds: ['user-boss-1'],
                targetUserNames: ['王总'],
                createdAt: '2026-12-18T12:00:00.000Z',
              },
            ],
          });
        }
        return jsonResponse({}, 200);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/boss/pending');
    await router.isReady();

    const wrapper = mount(AppShell, {
      global: { plugins: [router] },
      slots: { default: '<div>主内容</div>' },
    });
    await flushPromises();

    expect(wrapper.text()).toContain('测试科技');
    expect(wrapper.text()).toContain('老板待签');
    expect(wrapper.find('a[aria-current="page"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('待老板签批：BX-20261218-001');
    expect(wrapper.find('svg[aria-label="扫码直达单据详情"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
