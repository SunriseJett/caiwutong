import {
  createRouter,
  createWebHistory,
  type RouteRecordRaw,
  type Router,
  type RouterHistory,
} from 'vue-router';
import type { UserRole } from '@caiwutong/shared';
import { getDefaultRouteForUser, useAuthStore } from './lib/auth-store';
import LoginView from './views/LoginView.vue';
import VoucherCreateView from './views/VoucherCreateView.vue';

const FinanceWorkbenchView = () => import('./views/FinanceWorkbenchView.vue');
const LedgerView = () => import('./views/LedgerView.vue');
const BossSignListView = () => import('./views/BossSignListView.vue');
const VoucherDetailSignView = () => import('./views/VoucherDetailSignView.vue');
const SettingsView = () => import('./views/SettingsView.vue');

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean;
    title?: string;
    roles?: UserRole[];
  }
}

const EmptyRootView = { render: () => null };

export const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: LoginView,
    meta: { public: true, title: '登录' },
  },
  {
    path: '/',
    name: 'root',
    component: EmptyRootView,
    meta: { title: '首页' },
  },
  {
    path: '/finance',
    name: 'finance',
    component: FinanceWorkbenchView,
    meta: { title: '财务工作台', roles: ['finance', 'admin'] },
  },
  {
    path: '/ledger',
    name: 'ledger',
    component: LedgerView,
    meta: { title: '台账归档', roles: ['finance', 'boss', 'admin'] },
  },
  {
    path: '/vouchers/new',
    name: 'voucher-new',
    component: VoucherCreateView,
    meta: { title: '新建单据', roles: ['hr', 'finance', 'rd'] },
  },
  {
    path: '/boss/pending',
    name: 'boss-pending',
    component: BossSignListView,
    meta: { title: '待签批单据', roles: ['boss', 'admin'] },
  },
  {
    path: '/vouchers/:id/edit',
    name: 'voucher-edit',
    component: VoucherCreateView,
    meta: { title: '编辑单据', roles: ['hr', 'finance', 'rd'] },
  },
  {
    path: '/vouchers/:id',
    name: 'voucher-detail',
    component: VoucherDetailSignView,
    meta: { title: '单据详情' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: SettingsView,
    meta: { title: '系统设置', roles: ['admin'] },
  },
];

function isSafeRedirect(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//');
}

export function createAppRouter(history?: RouterHistory): Router {
  const router = createRouter({
    history: history ?? createWebHistory(),
    routes,
    scrollBehavior: () => ({ top: 0 }),
  });

  router.beforeEach(async (to) => {
    const auth = useAuthStore();
    if (!auth.initialized.value) {
      await auth.initAuth();
    }

    const user = auth.user.value;

    if (to.meta.public) {
      if (user && to.path === '/login') {
        const redirectTarget = isSafeRedirect(to.query.redirect)
          ? to.query.redirect
          : getDefaultRouteForUser(user);
        return redirectTarget;
      }
      return true;
    }

    if (!user) {
      return {
        path: '/login',
        query: to.fullPath && to.fullPath !== '/' ? { redirect: to.fullPath } : undefined,
      };
    }

    if (to.path === '/') {
      return getDefaultRouteForUser(user);
    }

    const allowedRoles = to.meta.roles;
    if (allowedRoles && allowedRoles.length > 0) {
      const hasAny = allowedRoles.some((role) => user.roles.includes(role));
      if (!hasAny) {
        return getDefaultRouteForUser(user);
      }
    }

    return true;
  });

  router.afterEach((to) => {
    if (typeof document !== 'undefined') {
      const pageTitle = to.meta.title ? `${to.meta.title} | 财务通` : '财务通';
      document.title = pageTitle;
    }
  });

  return router;
}
