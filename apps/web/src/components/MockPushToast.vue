<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { apiFetch } from '../lib/api';
import { useAuthStore } from '../lib/auth-store';
import { buildQrSvgData } from '../lib/qrcode-svg';

export interface MockFeedItem {
  id: string;
  voucherId: string;
  voucherNo: string;
  event: string;
  fromStatus: string;
  toStatus: string;
  title: string;
  description: string;
  urlPath: string;
  targetUserIds: string[];
  targetUserNames: string[];
  createdAt: string;
}

const auth = useAuthStore();
const items = ref<MockFeedItem[]>([]);
const open = ref(false);
const showQr = ref(true);
const seenIds = new Set<string>();
let timerId: number | undefined;

const demoEnabled = computed(() => {
  if (!auth.isAuthenticated.value) return false;
  return auth.settings.value?.demoMode === true;
});

const latestItem = computed(() => items.value[0] ?? null);

const targetQrUrl = computed(() => {
  if (!latestItem.value) return '';
  const base =
    auth.settings.value?.publicBaseUrl?.trim().replace(/\/+$/, '') ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:5173');
  const path = latestItem.value.urlPath.startsWith('/')
    ? latestItem.value.urlPath
    : `/${latestItem.value.urlPath}`;
  return `${base}${path}`;
});

const qrSvg = computed(() => (targetQrUrl.value ? buildQrSvgData(targetQrUrl.value) : null));

const isForCurrentUser = computed(() => {
  if (!latestItem.value || !auth.user.value) return false;
  return latestItem.value.targetUserIds.includes(auth.user.value.id);
});

async function pollMockFeed(): Promise<void> {
  if (!demoEnabled.value) return;
  try {
    const res = await apiFetch<{ items: MockFeedItem[] }>('/api/notifications/mock-feed');
    items.value = res.items;
    const newest = res.items[0];
    if (newest && !seenIds.has(newest.id)) {
      for (const item of res.items) {
        seenIds.add(item.id);
      }
      open.value = true;
    }
  } catch {
    // Ignore background polling errors when offline or unauthenticated
  }
}

function startPolling(): void {
  stopPolling();
  if (!demoEnabled.value) return;
  void pollMockFeed();
  timerId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void pollMockFeed();
    }
  }, 5000);
}

function stopPolling(): void {
  if (timerId !== undefined) {
    window.clearInterval(timerId);
    timerId = undefined;
  }
}

watch(
  () => auth.user.value?.id,
  () => {
    seenIds.clear();
  },
);

watch(demoEnabled, (enabled) => {
  if (enabled) {
    startPolling();
  } else {
    stopPolling();
    items.value = [];
    open.value = false;
  }
});

onMounted(() => {
  if (demoEnabled.value) {
    startPolling();
  }
});

onUnmounted(() => {
  stopPolling();
});
</script>

<template>
  <aside
    v-if="demoEnabled && items.length > 0"
    aria-label="模拟微信推送通知"
    class="fixed z-40 top-14 inset-x-3 sm:left-auto sm:right-4 sm:w-[340px] pointer-events-none"
  >
    <div
      v-if="open && latestItem"
      role="status"
      aria-live="polite"
      class="pointer-events-auto bg-white border border-surface-border rounded shadow-sm p-3 text-xs text-slate-800"
    >
      <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
        <div class="flex items-center gap-1.5 min-w-0">
          <span
            class="inline-flex items-center px-1.5 py-0.5 rounded-sm text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200"
          >
            模拟企微推送
          </span>
          <span
            v-if="isForCurrentUser"
            class="inline-flex items-center px-1.5 py-0.5 rounded-sm text-[11px] font-medium bg-brand-light text-brand"
          >
            发给当前角色
          </span>
        </div>
        <button
          type="button"
          class="px-1.5 py-0.5 text-slate-500 hover:text-slate-800 border border-transparent rounded-sm"
          aria-label="收起推送卡片"
          @click="open = false"
        >
          收起
        </button>
      </div>

      <div class="mt-2 space-y-1">
        <p class="font-semibold text-sm text-slate-900 leading-snug">{{ latestItem.title }}</p>
        <p class="text-slate-600 leading-relaxed">{{ latestItem.description }}</p>
        <p v-if="latestItem.targetUserNames.length" class="text-[11px] text-slate-500">
          接收人：{{ latestItem.targetUserNames.join('、') }}
        </p>
      </div>

      <div v-if="showQr && qrSvg" class="mt-2.5 pt-2.5 border-t border-slate-100 flex items-center gap-3">
        <div class="shrink-0 p-1 bg-white border border-surface-border rounded-sm">
          <svg
            :viewBox="qrSvg.viewBox"
            width="88"
            height="88"
            shape-rendering="crispEdges"
            role="img"
            aria-label="扫码直达单据详情"
          >
            <rect :width="qrSvg.size" :height="qrSvg.size" fill="#FFFFFF" />
            <path :d="qrSvg.pathD" fill="#1E3A5F" />
          </svg>
        </div>
        <div class="min-w-0 flex-1 space-y-1.5">
          <p class="text-[11px] text-slate-500 leading-normal">
            手机同局域网扫码直达签批页，或点击下方按钮在当前端打开：
          </p>
          <p class="text-[11px] font-mono text-slate-500 break-all">{{ latestItem.urlPath }}</p>
        </div>
      </div>

      <div class="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="px-2 py-1 text-xs text-slate-600 border border-surface-border rounded-sm hover:bg-slate-50"
          @click="showQr = !showQr"
        >
          {{ showQr ? '隐藏二维码' : '显示二维码' }}
        </button>
        <RouterLink
          :to="latestItem.urlPath"
          class="inline-flex items-center justify-center px-3 py-1 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm"
          @click="open = false"
        >
          直达单据
        </RouterLink>
      </div>
    </div>

    <div v-else class="flex justify-end">
      <button
        type="button"
        class="pointer-events-auto inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[34px] px-3 py-1.5 text-xs font-medium bg-white text-brand border border-surface-border rounded-sm shadow-sm hover:bg-brand-light"
        @click="open = true"
      >
        <span>模拟推送</span>
        <span class="px-1.5 py-0.2 bg-brand text-white rounded-sm text-[11px]">
          {{ items.length }}
        </span>
      </button>
    </div>
  </aside>
</template>
