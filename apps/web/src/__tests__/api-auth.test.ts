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
  getServerBaseUrl,
  getStoredTokens,
  resetApiStateForTest,
  setAuthFailureHandler,
  setServerBaseUrl,
  setStoredTokens,
} from '../lib/api';
import { getDefaultRouteForUser, resetAuthStoreForTest, useAuthStore } from '../lib/auth-store';
import { buildQrSvgData, encodeQrMatrix, renderQrCodeSvg } from '../lib/qrcode-svg';
import { createAppRouter } from '../router';
import App from '../App.vue';
import AppShell from '../components/AppShell.vue';
import MockPushToast from '../components/MockPushToast.vue';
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
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, user: boss, canRefresh: true }, 200);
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
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: false, user: null, canRefresh: false }, 200);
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
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: finance, canRefresh: true }, 200);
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
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: boss, canRefresh: true }, 200);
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
        if (url === '/api/health') {
          return jsonResponse({ ok: true, demoMode: true }, 200);
        }
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: false, user: null, canRefresh: false }, 200);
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
    await flushPromises();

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

  it('keeps demo quick-login panel hidden while /api/health is loading, when it fails, or when demoMode is false', async () => {
    let resolveHealth!: (res: Response) => void;
    const healthPromise = new Promise<Response>((resolve) => {
      resolveHealth = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/health') {
          return healthPromise;
        }
        return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/login');
    await router.isReady();

    // Case 1: While /api/health is still pending -> hidden (no flash)
    const wrapperLoading = mount(LoginView, {
      global: { plugins: [router] },
    });
    expect(wrapperLoading.find('#demo-login-heading').exists()).toBe(false);

    // Resolve with demoMode: false -> stays hidden
    resolveHealth(jsonResponse({ ok: true, demoMode: false }, 200));
    await flushPromises();
    expect(wrapperLoading.find('#demo-login-heading').exists()).toBe(false);
    wrapperLoading.unmount();

    // Case 2: /api/health rejects -> fails closed (hidden)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/health') {
          throw new Error('network error');
        }
        return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
      }),
    );

    const wrapperError = mount(LoginView, {
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(wrapperError.find('#demo-login-heading').exists()).toBe(false);
    wrapperError.unmount();
  });

  it('renders AppShell navigation and MockPushToast card with deep-link & QR', async () => {
    const boss = makeUser({ roles: ['boss'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: boss, canRefresh: true }, 200);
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
    expect(wrapper.text()).not.toContain('新建报销/付款');
    expect(wrapper.find('a[aria-current="page"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('待老板签批：BX-20261218-001');
    expect(wrapper.find('svg[aria-label="扫码直达单据详情"]').exists()).toBe(true);

    // Non-hr/finance user navigating to /vouchers/new is redirected to default route
    await router.push('/vouchers/new');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/boss/pending');

    wrapper.unmount();
  });

  it('shows 新建报销/付款 after 台账归档 for finance and permits /vouchers/new and /vouchers/:id/edit routes', async () => {
    const finance = makeUser({ roles: ['finance'] });
    const store = useAuthStore();
    store.user.value = finance;
    store.initialized.value = true;
    store.settings.value = {
      companyName: '测试科技',
      defaultPaperSize: 'A4_PORTRAIT',
      allowSelfApproval: false,
      showReprintWatermarkByDefault: true,
      notifyChannel: 'mock',
      wecomSecretConfigured: false,
      overdueRemindHours: 24,
      demoMode: true,
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/app/version') {
          return jsonResponse({ hasApk: false });
        }
        if (url === '/api/notifications/mock-feed') {
          return jsonResponse({ items: [] });
        }
        return jsonResponse({}, 200);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/finance');
    await router.isReady();

    const wrapper = mount(AppShell, {
      global: { plugins: [router] },
      slots: { default: '<div>主内容</div>' },
    });
    await flushPromises();

    const desktopLinks = wrapper
      .findAll('nav[aria-label="主导航"] a')
      .map((a) => a.text().trim());
    expect(desktopLinks).toEqual(['财务工作台', '台账归档', '新建报销/付款']);

    const mobileLinks = wrapper
      .findAll('nav[aria-label="移动端快捷导航"] a')
      .map((a) => a.text().trim());
    expect(mobileLinks).toEqual(['工作台', '台账', '新建']);

    await router.push('/vouchers/new');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/vouchers/new');

    await router.push('/vouchers/v-123/edit');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/vouchers/v-123/edit');

    wrapper.unmount();
  });

  it('MockPushToast does not poll when settings is null or demoMode is false', async () => {
    const boss = makeUser({ roles: ['boss'] });
    const mockFeedCalls: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/notifications/mock-feed') {
          mockFeedCalls.push(url);
          return jsonResponse({ items: [] });
        }
        return jsonResponse({}, 200);
      }),
    );

    const store = useAuthStore();
    store.user.value = boss;
    store.initialized.value = true;
    store.settings.value = null;

    const router = createAppRouter(createMemoryHistory());
    await router.push('/boss/pending');
    await router.isReady();

    const wrapper = mount(MockPushToast, {
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(mockFeedCalls).toHaveLength(0);

    store.settings.value = {
      companyName: '示例科技有限公司',
      defaultPaperSize: 'A4_PORTRAIT',
      allowSelfApproval: false,
      showReprintWatermarkByDefault: true,
      notifyChannel: 'wecom',
      overdueRemindHours: 24,
      demoMode: false,
    };
    await flushPromises();
    expect(mockFeedCalls).toHaveLength(0);
    wrapper.unmount();
  });

  it('AppShell rolls back demo role select and shows error alert when loginDemo fails', async () => {
    const boss = makeUser({ roles: ['boss'], username: 'boss', realName: '王总' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: boss, canRefresh: true }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
        }
        if (url === '/api/app/version') {
          return jsonResponse({ version: '0.1.0', hasApk: false, filename: null, downloadUrl: null, sizeBytes: null }, 200);
        }
        if (url === '/api/notifications/mock-feed') {
          return jsonResponse({ items: [] }, 200);
        }
        if (url === '/api/auth/login') {
          return jsonResponse({ error: 'AUTH_FAILED', message: '演示账号切换失败' }, 401);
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

    const select = wrapper.find('#demo-role-select');
    expect((select.element as HTMLSelectElement).value).toBe('boss');

    await select.setValue('finance');
    await flushPromises();

    expect((select.element as HTMLSelectElement).value).toBe('boss');
    expect(wrapper.find('[role="alert"]').text()).toContain('演示账号切换失败');
    wrapper.unmount();
  });

  it('LoginView validates and persists modified serverBaseUrl on direct login in native mode', async () => {
    capacitorState.native = true;
    await setServerBaseUrl('http://192.168.1.10:3000');

    const boss = makeUser({ roles: ['boss'] });
    const loginUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/auth/login')) {
          loginUrls.push(url);
          return jsonResponse(
            {
              user: boss,
              accessToken: 'native-access',
              refreshToken: 'native-refresh',
            },
            200,
          );
        }
        if (url.endsWith('/api/settings')) {
          return jsonResponse({ companyName: '示例科技有限公司', demoMode: true }, 200);
        }
        return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/login');
    await router.isReady();

    const wrapper = mount(LoginView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const serverInput = wrapper.find('#server-base-url');
    expect((serverInput.element as HTMLInputElement).value).toBe('http://192.168.1.10:3000');

    await wrapper.find('input[name="username"]').setValue('boss');
    await wrapper.find('input[name="password"]').setValue('demo123456');

    // Invalid server URL blocks login and preserves previously saved base URL
    await serverInput.setValue('invalid-host:3000');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(loginUrls).toHaveLength(0);
    expect(wrapper.find('[role="alert"]').text()).toContain('http://');
    expect(await getServerBaseUrl()).toBe('http://192.168.1.10:3000');

    // Modified valid server URL is saved and used immediately on direct login
    await serverInput.setValue('http://192.168.1.88:3000/');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(loginUrls).toEqual(['http://192.168.1.88:3000/api/auth/login']);
    expect(await getServerBaseUrl()).toBe('http://192.168.1.88:3000');
    expect(router.currentRoute.value.path).toBe('/boss/pending');
    wrapper.unmount();
  });

  it('redirects to /login with redirect query when session expires on a protected route', async () => {
    const boss = makeUser({ roles: ['boss'] });
    let voucherAttempts = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: boss, canRefresh: true }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技有限公司', demoMode: false }, 200);
        }
        if (url === '/api/app/version') {
          return jsonResponse({ version: '0.1.0', hasApk: false, filename: null, downloadUrl: null, sizeBytes: null }, 200);
        }
        if (url === '/api/vouchers/v-99') {
          voucherAttempts += 1;
          if (voucherAttempts === 1) {
            return jsonResponse({
              voucher: {
                id: 'v-99',
                voucherNo: 'FY-20261218-099',
                type: 'expense',
                templateVersion: '1.0',
                status: 'pending_boss',
                applicantId: 'u-hr',
                applicantName: '张敏',
                department: '综合部',
                title: '测试单据',
                occurredDate: '2026-12-18',
                totalAmountCents: 1000,
                totalAmountUpper: '壹拾元整',
                formData: {},
                printCount: 0,
                version: 1,
                createdAt: '2026-12-18T00:00:00.000Z',
                updatedAt: '2026-12-18T00:00:00.000Z',
                items: [],
                attachments: [],
                approvalLogs: [],
              },
            }, 200);
          }
          return jsonResponse({ error: 'UNAUTHORIZED', message: 'expired' }, 401);
        }
        if (url === '/api/auth/refresh') {
          return jsonResponse({ error: 'AUTH_FAILED', message: 'refresh expired' }, 401);
        }
        return jsonResponse({}, 200);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/v-99?from=push');
    await router.isReady();

    const wrapper = mount(App, {
      global: { plugins: [router] },
    });
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe('/vouchers/v-99?from=push');

    await expect(apiFetch('/api/vouchers/v-99')).rejects.toBeInstanceOf(ApiError);
    await flushPromises();

    expect(voucherAttempts).toBe(2);
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.redirect).toBe('/vouchers/v-99?from=push');
    wrapper.unmount();
  });

  it('initAuth uses /api/auth/session cleanly without calling /api/auth/refresh when unauthenticated, and refreshes once when canRefresh is true', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: false, user: null, canRefresh: false }, 200);
        }
        return jsonResponse({}, 404);
      }),
    );

    const store = useAuthStore();
    expect(await store.initAuth()).toBeNull();
    expect(calls).toEqual(['/api/auth/session']);

    // canRefresh: true -> silently refreshes once and loads settings
    resetAuthStoreForTest();
    const refreshCalls: string[] = [];
    const boss = makeUser({ roles: ['boss'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        refreshCalls.push(url);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: false, user: null, canRefresh: true }, 200);
        }
        if (url === '/api/auth/refresh') {
          return jsonResponse({ user: boss }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技', demoMode: true }, 200);
        }
        return jsonResponse({}, 404);
      }),
    );

    const refreshedUser = await useAuthStore().initAuth();
    expect(refreshedUser?.username).toBe('boss');
    expect(refreshCalls).toEqual(['/api/auth/session', '/api/auth/refresh', '/api/settings']);
  });

  it('renders system version footer on LoginView and AppShell with server mismatch hint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/health') {
          return jsonResponse({ ok: true, demoMode: false }, 200);
        }
        if (url === '/api/app/version') {
          return jsonResponse(
            {
              version: '0.2.0',
              hasApk: false,
              filename: null,
              downloadUrl: null,
              sizeBytes: null,
            },
            200,
          );
        }
        return jsonResponse({}, 404);
      }),
    );

    const router = createAppRouter(createMemoryHistory());
    await router.push('/login');
    await router.isReady();

    const loginWrapper = mount(LoginView, {
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(loginWrapper.find('[data-testid="login-version-footer"]').text()).toContain('v0.1.0');
    loginWrapper.unmount();

    const auth = useAuthStore();
    auth.user.value = makeUser({ roles: ['finance'] });
    auth.settings.value = {
      companyName: '财务通',
      demoMode: false,
      allowSelfApproval: false,
      wecomEnabled: false,
      wecomCorpId: '',
      wecomAgentId: '',
      wecomHasSecret: false,
      wecomCallbackBaseUrl: '',
      wecomNotifyEvents: [],
      voucherRetentionDays: 3650,
    } as never;

    const shellWrapper = mount(AppShell, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const footer = shellWrapper.find('[data-testid="app-version-footer"]');
    expect(footer.exists()).toBe(true);
    expect(footer.text()).toContain('v0.1.0');
    expect(footer.text()).toContain('服务端 v0.2.0');
    expect(footer.text()).not.toContain('财务通 · 财务通');
    expect(footer.classes()).toContain('print:hidden');
    shellWrapper.unmount();
  });

  it('routes rd role to /vouchers/new, enforces route guards, and shows rd labels in AppShell and LoginView', async () => {
    const rdUser = makeUser({ id: 'u-rd', username: 'rd', realName: '陈工', roles: ['rd'] });
    expect(getDefaultRouteForUser(rdUser)).toBe('/vouchers/new');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/health') {
          return jsonResponse({ ok: true, demoMode: true }, 200);
        }
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: rdUser, canRefresh: false }, 200);
        }
        if (url === '/api/settings') {
          return jsonResponse({ companyName: '示例科技', demoMode: true }, 200);
        }
        if (url === '/api/app/version') {
          return jsonResponse(
            { version: '0.1.0', hasApk: false, filename: null, downloadUrl: null, sizeBytes: null },
            200,
          );
        }
        if (url === '/api/notifications/mock-feed') {
          return jsonResponse({ items: [] }, 200);
        }
        return jsonResponse({}, 404);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();
    const router = createAppRouter(createMemoryHistory());

    // Allowed routes for rd
    await router.push('/vouchers/new');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/vouchers/new');

    await router.push('/vouchers/v-123/edit');
    expect(router.currentRoute.value.path).toBe('/vouchers/v-123/edit');

    await router.push('/vouchers/v-123');
    expect(router.currentRoute.value.path).toBe('/vouchers/v-123');

    // Restricted routes redirect back to /vouchers/new
    for (const forbidden of ['/finance', '/ledger', '/boss/pending', '/settings']) {
      await router.push(forbidden);
      expect(router.currentRoute.value.path).toBe('/vouchers/new');
    }

    // AppShell displays 日常报销 nav, 研发部 role badge, and 研发部·陈工 demo switch option
    const shell = mount(AppShell, { global: { plugins: [router] } });
    await flushPromises();
    const desktopNavLabels = shell
      .find('nav[aria-label="主导航"]')
      .findAll('a')
      .map((a) => a.text());
    expect(desktopNavLabels).toEqual(['日常报销']);
    expect(shell.text()).toContain('研发部');
    const demoOptions = shell
      .find('#demo-role-select')
      .findAll('option')
      .map((o) => o.text());
    expect(demoOptions).toContain('研发部·陈工');
    shell.unmount();

    // LoginView demo card displays 陈工 / 研发部
    auth.user.value = null;
    await router.push('/login');
    const login = mount(LoginView, { global: { plugins: [router] } });
    await flushPromises();
    expect(login.text()).toContain('陈工');
    expect(login.text()).toContain('研发部');
    const rdCard = login.findAll('button').find((b) => b.text().includes('陈工'));
    expect(rdCard?.classes()).toContain('last:odd:col-span-2');
    login.unmount();
  });
});
