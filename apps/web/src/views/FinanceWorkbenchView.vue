<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import {
  FIELD_MAX_LENGTH,
  MIN_ALLOWED_DATE,
  getTodayDateString,
  isValidCalendarDate,
  validateDateRange,
  validateHistoricalDate,
  type VoucherDTO,
  type VoucherStatus,
  type VoucherType,
} from '@caiwutong/shared';
import { ApiError, apiFetch } from '../lib/api';
import {
  DATE_RANGE_PRESETS,
  VOUCHER_STATUS_BADGE_CLASS,
  VOUCHER_STATUS_LABELS,
  VOUCHER_TYPE_LABELS,
  type DateRangePreset,
  type VoucherListResponse,
  buildVoucherQueryString,
  formatVoucherAmountCell,
  resolveDateRangePreset,
} from '../lib/voucher-format';
import DatePicker from '../components/DatePicker.vue';
import PaginationBar from '../components/PaginationBar.vue';
import VoucherDrawer from '../components/VoucherDrawer.vue';

type StatusTabKey = VoucherStatus | '';

interface StatusTab {
  key: StatusTabKey;
  label: string;
}

const STATUS_TABS: StatusTab[] = [
  { key: 'pending_finance', label: '待财务审' },
  { key: 'pending_boss', label: '待老板签' },
  { key: 'approved', label: '已批准归档' },
  { key: 'rejected', label: '已驳回' },
  { key: 'draft', label: '草稿' },
  { key: 'voided', label: '已作废' },
  { key: '', label: '全部单据' },
];

const activeStatus = ref<StatusTabKey>('pending_finance');
const filterType = ref<VoucherType | ''>('');
const filterQuery = ref('');
const fromDate = ref('');
const toDate = ref('');
const minDate = MIN_ALLOWED_DATE;
const todayDate = ref(getTodayDateString());

const fromDateMax = computed(() =>
  isValidCalendarDate(toDate.value) && toDate.value <= todayDate.value
    ? toDate.value
    : todayDate.value,
);
const toDateMin = computed(() =>
  isValidCalendarDate(fromDate.value) && fromDate.value >= MIN_ALLOWED_DATE
    ? fromDate.value
    : MIN_ALLOWED_DATE,
);

function refreshTodayDate(): void {
  todayDate.value = getTodayDateString();
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    refreshTodayDate();
  }
}

function validateFilterDates(): boolean {
  const today = getTodayDateString();
  todayDate.value = today;

  const fromTrimmed = fromDate.value.trim();
  const toTrimmed = toDate.value.trim();
  if (fromTrimmed) {
    const err = validateHistoricalDate(fromTrimmed, '发生日期起', today);
    if (err) {
      errorMsg.value = err;
      return false;
    }
  }
  if (toTrimmed) {
    const err = validateHistoricalDate(toTrimmed, '发生日期止', today);
    if (err) {
      errorMsg.value = err;
      return false;
    }
  }
  const rangeErr = validateDateRange(fromTrimmed, toTrimmed, {
    from: '发生日期起',
    to: '发生日期止',
  });
  if (rangeErr) {
    errorMsg.value = rangeErr;
    return false;
  }
  return true;
}

const items = ref<VoucherDTO[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const tableWrapperRef = ref<HTMLDivElement | null>(null);
const statusCounts = ref<Record<VoucherStatus, number>>({
  draft: 0,
  pending_finance: 0,
  pending_boss: 0,
  approved: 0,
  paid: 0,
  rejected: 0,
  voided: 0,
});
const loading = ref(false);
const errorMsg = ref('');

const selectedVoucherId = ref<string | null>(null);
const drawerOpen = ref(false);

let fetchSeq = 0;

const totalAllCount = computed(() =>
  Object.values(statusCounts.value).reduce((sum, n) => sum + n, 0),
);

const selectedVoucher = computed(
  () => items.value.find((v) => v.id === selectedVoucherId.value) ?? null,
);

function tabCount(key: StatusTabKey): number {
  if (key === '') return totalAllCount.value;
  if (key === 'approved') {
    return (statusCounts.value.approved ?? 0) + (statusCounts.value.paid ?? 0);
  }
  return statusCounts.value[key] ?? 0;
}

function closeDrawerSelection(): void {
  drawerOpen.value = false;
  selectedVoucherId.value = null;
}

async function fetchVouchers(
  options: { preserveDrawer?: boolean; resetPage?: boolean } = {},
): Promise<void> {
  if (!validateFilterDates()) {
    return;
  }
  if (options.resetPage) {
    page.value = 1;
  }
  const seq = ++fetchSeq;
  loading.value = true;
  errorMsg.value = '';
  try {
    const qs = buildVoucherQueryString({
      status: activeStatus.value,
      type: filterType.value,
      q: filterQuery.value,
      fromDate: fromDate.value,
      toDate: toDate.value,
      page: page.value,
      pageSize: pageSize.value,
    });
    const res = await apiFetch<VoucherListResponse>(`/api/vouchers?${qs}`);
    if (seq !== fetchSeq) return;
    if (res.total > 0 && res.items.length === 0 && page.value > 1) {
      page.value = Math.max(1, Math.ceil(res.total / pageSize.value));
      void fetchVouchers(options);
      return;
    }
    items.value = res.items;
    total.value = res.total;
    statusCounts.value = res.statusCounts;
    if (
      !options.preserveDrawer &&
      selectedVoucherId.value &&
      !res.items.some((v) => v.id === selectedVoucherId.value)
    ) {
      closeDrawerSelection();
    }
  } catch (err) {
    if (seq !== fetchSeq) return;
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '获取单据列表失败';
  } finally {
    if (seq === fetchSeq) {
      loading.value = false;
    }
  }
}

function selectStatusTab(key: StatusTabKey): void {
  const selectedStatus = selectedVoucher.value?.status;
  const matchesTargetTab =
    key === '' ||
    (key === 'approved'
      ? selectedStatus === 'approved' || selectedStatus === 'paid'
      : selectedStatus === key);
  if (key !== activeStatus.value && selectedVoucher.value && !matchesTargetTab) {
    closeDrawerSelection();
  }
  activeStatus.value = key;
  void fetchVouchers({ resetPage: true });
}

function applyDatePreset(preset: DateRangePreset): void {
  const today = getTodayDateString();
  todayDate.value = today;
  const range = resolveDateRangePreset(preset, today);
  fromDate.value = range.fromDate;
  toDate.value = range.toDate;
  void fetchVouchers({ resetPage: true });
}

function resetFilters(): void {
  filterType.value = '';
  filterQuery.value = '';
  fromDate.value = '';
  toDate.value = '';
  void fetchVouchers({ resetPage: true });
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
  void fetchVouchers();
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
  void fetchVouchers();
}

function openRowDrawer(voucher: VoucherDTO): void {
  selectedVoucherId.value = voucher.id;
  drawerOpen.value = true;
}

async function scrollRowIntoView(voucherId: string): Promise<void> {
  await nextTick();
  const wrapper = tableWrapperRef.value;
  if (!wrapper) return;
  const rowEl = wrapper.querySelector<HTMLElement>(`[data-testid="voucher-row-${voucherId}"]`);
  if (rowEl && typeof rowEl.scrollIntoView === 'function') {
    rowEl.scrollIntoView({ block: 'nearest' });
  }
}

function handleTableKeydown(event: KeyboardEvent): void {
  if (items.value.length === 0) return;
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

  event.preventDefault();
  const currentIndex = items.value.findIndex((v) => v.id === selectedVoucherId.value);
  let nextIndex = 0;
  if (event.key === 'ArrowDown') {
    nextIndex = currentIndex < 0 ? 0 : Math.min(items.value.length - 1, currentIndex + 1);
  } else {
    nextIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
  }

  const nextVoucher = items.value[nextIndex];
  if (nextVoucher) {
    openRowDrawer(nextVoucher);
    void scrollRowIntoView(nextVoucher.id);
  }
}

function handleDrawerUpdated(updatedVoucher: VoucherDTO): void {
  const idx = items.value.findIndex((v) => v.id === updatedVoucher.id);
  if (idx >= 0) {
    items.value[idx] = updatedVoucher;
  }
  void fetchVouchers({ preserveDrawer: true });
}

onMounted(() => {
  window.addEventListener('focus', refreshTodayDate);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  void fetchVouchers();
});

onUnmounted(() => {
  window.removeEventListener('focus', refreshTodayDate);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
});
</script>

<template>
  <div class="space-y-3">
    <section class="bg-white border border-surface-border rounded p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 class="text-base font-semibold text-slate-900">财务工作台</h1>
          <p class="text-xs text-slate-500 mt-0.5">
            点击任意单据或使用键盘 ↑ / ↓ 键切换，在右侧抽屉不跳页完成核票、批复、催办与打印归档。
          </p>
        </div>

        <button
          type="button"
          class="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-50"
          @click="fetchVouchers()"
        >
          刷新列表
        </button>
      </div>

      <div
        role="tablist"
        aria-label="单据状态筛选"
        class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5 bg-slate-100 p-1 rounded"
      >
        <button
          v-for="tab in STATUS_TABS"
          :key="tab.key || 'all'"
          :data-testid="`status-tab-${tab.key || 'all'}`"
          type="button"
          role="tab"
          :aria-selected="activeStatus === tab.key ? 'true' : 'false'"
          class="min-h-[44px] px-2 py-2 text-xs sm:text-sm font-medium rounded-sm transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap"
          :class="[
            activeStatus === tab.key
              ? 'bg-white text-brand shadow-sm font-semibold'
              : 'text-slate-600 hover:text-slate-900',
            tab.key === '' ? 'col-span-2 sm:col-span-2 lg:col-span-1' : '',
          ]"
          @click="selectStatusTab(tab.key)"
        >
          <span>{{ tab.label }}</span>
          <span
            class="px-1.5 py-0.5 text-[10px] leading-none rounded-sm tabular-nums"
            :class="
              activeStatus === tab.key
                ? 'bg-brand/10 text-brand'
                : 'bg-slate-200/80 text-slate-600'
            "
          >
            {{ tabCount(tab.key) }}
          </span>
        </button>
      </div>

      <form
        novalidate
        class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-end"
        @submit.prevent="fetchVouchers({ resetPage: true })"
      >
        <div class="lg:col-span-2">
          <label for="wb-filter-type" class="block text-[11px] text-slate-600 mb-1">单据类型</label>
          <select
            id="wb-filter-type"
            v-model="filterType"
            class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
          >
            <option value="">全部类型</option>
            <option value="expense">日常报销</option>
            <option value="travel">差旅报销</option>
            <option value="payment">借款/付款</option>
            <option value="corporate_transfer">对公转账</option>
            <option value="payroll">工资单</option>
            <option value="performance_review">绩效考核</option>
            <option value="salary_adjustment">薪资调整</option>
          </select>
        </div>

        <div class="lg:col-span-4">
          <label for="wb-filter-q" class="block text-[11px] text-slate-600 mb-1">关键字检索</label>
          <input
            id="wb-filter-q"
            v-model="filterQuery"
            type="search"
            :maxlength="FIELD_MAX_LENGTH.searchQuery"
            placeholder="单号 / 事由 / 部门 / 申请人"
            class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
          />
        </div>

        <div class="lg:col-span-2">
          <label for="wb-from-date" class="block text-[11px] text-slate-600 mb-1">发生日期起</label>
          <DatePicker
            v-model="fromDate"
            input-id="wb-from-date"
            :min="minDate"
            :max="fromDateMax"
            aria-label="发生日期起"
            size="xs"
            @open="refreshTodayDate"
          />
        </div>

        <div class="lg:col-span-2">
          <label for="wb-to-date" class="block text-[11px] text-slate-600 mb-1">发生日期止</label>
          <DatePicker
            v-model="toDate"
            input-id="wb-to-date"
            :min="toDateMin"
            :max="todayDate"
            aria-label="发生日期止"
            size="xs"
            @open="refreshTodayDate"
          />
        </div>

        <div class="sm:col-span-2 lg:col-span-2 flex items-center justify-center gap-2 pt-1 lg:pt-0">
          <button
            type="submit"
            class="px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white bg-brand border border-brand hover:bg-brand-hover hover:border-brand-hover rounded-sm"
          >
            筛选
          </button>
          <button
            type="button"
            class="px-3 py-1.5 text-xs font-medium whitespace-nowrap text-slate-600 bg-white border border-surface-border rounded-sm hover:bg-slate-50"
            @click="resetFilters"
          >
            重置
          </button>
        </div>
      </form>

      <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
        <span>快捷日期：</span>
        <button
          v-for="preset in DATE_RANGE_PRESETS"
          :key="preset.key"
          type="button"
          :data-testid="`wb-date-preset-${preset.key}`"
          class="px-2 py-0.5 border border-surface-border rounded-sm bg-slate-50 text-slate-700 hover:bg-slate-100 hover:border-slate-300"
          @click="applyDatePreset(preset.key)"
        >
          {{ preset.label }}
        </button>
      </div>
    </section>

    <div
      v-if="errorMsg"
      role="alert"
      class="px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200 rounded"
    >
      {{ errorMsg }}
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      <section
        :class="drawerOpen ? 'lg:col-span-5' : 'lg:col-span-12'"
        class="min-w-0 bg-white border border-surface-border rounded overflow-hidden"
      >
        <div
          ref="tableWrapperRef"
          tabindex="0"
          role="region"
          aria-labelledby="workbench-table-caption"
          class="cwt-table-wrapper max-h-[calc(100vh-15rem)] focus-visible:outline-brand"
          @keydown="handleTableKeydown"
        >
          <table class="cwt-table cwt-table-responsive cwt-table-voucher text-xs">
            <caption id="workbench-table-caption" class="visually-hidden">
              财务工作台单据列表
            </caption>
            <thead class="bg-slate-50 text-slate-600 border-b border-surface-border">
              <tr>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">单据号</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">类型</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2">事由 / 部门</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">申请人</th>
                <th scope="col" class="text-right font-medium px-2.5 py-2 whitespace-nowrap">金额 / 指标</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">状态</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-if="loading && items.length === 0" class="cwt-table-empty-row">
                <td colspan="6" class="px-4 py-8 text-center text-slate-500">
                  正在加载单据列表...
                </td>
              </tr>
              <tr v-else-if="items.length === 0" class="cwt-table-empty-row">
                <td colspan="6" class="px-4 py-8 text-center text-slate-500">
                  当前筛选条件下暂无单据
                </td>
              </tr>
              <tr
                v-for="voucher in items"
                :key="voucher.id"
                :data-testid="`voucher-row-${voucher.id}`"
                :data-selected="selectedVoucherId === voucher.id && drawerOpen ? 'true' : 'false'"
                class="cursor-pointer transition-colors"
                :class="
                  selectedVoucherId === voucher.id && drawerOpen
                    ? 'bg-brand-light/70'
                    : 'hover:bg-slate-50'
                "
                @click="openRowDrawer(voucher)"
              >
                <td data-label="单据号" class="px-2.5 py-2 font-mono text-slate-900 whitespace-nowrap tabular-nums">
                  <div class="flex items-center gap-1.5">
                    <span>{{ voucher.voucherNo }}</span>
                    <span
                      v-if="voucher.printCount > 0"
                      class="px-1 text-[10px] rounded-sm bg-amber-50 text-amber-700 border border-amber-200"
                      :title="`已打印 ${voucher.printCount} 次`"
                    >
                      印{{ voucher.printCount }}
                    </span>
                  </div>
                </td>
                <td data-label="类型" class="px-2.5 py-2 text-slate-700 whitespace-nowrap">
                  {{ VOUCHER_TYPE_LABELS[voucher.type] }}
                </td>
                <td data-label="事由" class="px-2.5 py-2 text-slate-800 max-w-[200px]">
                  <div class="min-w-0">
                    <p class="font-medium truncate">{{ voucher.title }}</p>
                    <p class="text-[11px] text-slate-500 truncate">
                      {{ voucher.department }} · <span class="tabular-nums">{{ voucher.occurredDate }}</span>
                    </p>
                  </div>
                </td>
                <td data-label="申请人" class="px-2.5 py-2 text-slate-700 whitespace-nowrap">
                  {{ voucher.applicantName || '—' }}
                </td>
                <td data-label="金额 / 指标" class="px-2.5 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  <div>{{ formatVoucherAmountCell(voucher).primary }}</div>
                  <div
                    v-if="formatVoucherAmountCell(voucher).secondary"
                    class="text-[10px] font-normal text-slate-500 mt-0.5"
                  >
                    {{ formatVoucherAmountCell(voucher).secondary }}
                  </div>
                </td>
                <td data-label="状态" class="px-2.5 py-2 whitespace-nowrap">
                  <span
                    class="inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium rounded-sm border"
                    :class="VOUCHER_STATUS_BADGE_CLASS[voucher.status]"
                  >
                    {{ VOUCHER_STATUS_LABELS[voucher.status] }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <PaginationBar
          :total="total"
          :page="page"
          :page-size="pageSize"
          :disabled="loading"
          @update:page="handlePageChange"
          @update:page-size="handlePageSizeChange"
        />
      </section>

      <div v-if="drawerOpen" class="lg:col-span-7 min-w-0">
        <VoucherDrawer
          v-model:open="drawerOpen"
          :voucher-id="selectedVoucherId"
          :initial-voucher="selectedVoucher"
          @updated="handleDrawerUpdated"
        />
      </div>
    </div>
  </div>
</template>
