<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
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
import { ApiError, apiFetch, apiFetchRaw } from '../lib/api';
import {
  DATE_RANGE_PRESETS,
  VOUCHER_STATUS_BADGE_CLASS,
  VOUCHER_STATUS_LABELS,
  VOUCHER_TYPE_LABELS,
  type DateRangePreset,
  type VoucherListResponse,
  buildVoucherQueryString,
  extractDownloadFilename,
  formatDateTimeShort,
  formatVoucherAmountCell,
  formatYuan,
  resolveDateRangePreset,
  triggerBlobDownload,
} from '../lib/voucher-format';
import DatePicker from '../components/DatePicker.vue';
import PaginationBar from '../components/PaginationBar.vue';
import VoucherDrawer from '../components/VoucherDrawer.vue';

const filterStatus = ref<VoucherStatus | ''>('');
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
const serverTotalAmountCents = ref<number | null>(null);
const loading = ref(false);
const exporting = ref(false);
const errorMsg = ref('');

const selectedVoucherId = ref<string | null>(null);
const drawerOpen = ref(false);
let fetchSeq = 0;

const totalAmountCents = computed(
  () => serverTotalAmountCents.value ?? items.value.reduce((sum, v) => sum + v.totalAmountCents, 0),
);

const selectedVoucher = computed(
  () => items.value.find((v) => v.id === selectedVoucherId.value) ?? null,
);

function closeDrawerSelection(): void {
  drawerOpen.value = false;
  selectedVoucherId.value = null;
}

async function fetchLedger(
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
      status: filterStatus.value,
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
      void fetchLedger(options);
      return;
    }
    items.value = res.items;
    total.value = res.total;
    serverTotalAmountCents.value =
      typeof res.totalAmountCents === 'number' ? res.totalAmountCents : null;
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
          : '加载台账数据失败';
  } finally {
    if (seq === fetchSeq) {
      loading.value = false;
    }
  }
}

function applyDatePreset(preset: DateRangePreset): void {
  const today = getTodayDateString();
  todayDate.value = today;
  const range = resolveDateRangePreset(preset, today);
  fromDate.value = range.fromDate;
  toDate.value = range.toDate;
  void fetchLedger({ resetPage: true });
}

function resetFilters(): void {
  filterStatus.value = '';
  filterType.value = '';
  filterQuery.value = '';
  fromDate.value = '';
  toDate.value = '';
  void fetchLedger({ resetPage: true });
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
  void fetchLedger();
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
  void fetchLedger();
}

async function exportCsv(): Promise<void> {
  if (exporting.value) return;
  if (!validateFilterDates()) {
    return;
  }
  exporting.value = true;
  errorMsg.value = '';
  try {
    const qs = buildVoucherQueryString({
      status: filterStatus.value,
      type: filterType.value,
      q: filterQuery.value,
      fromDate: fromDate.value,
      toDate: toDate.value,
    });
    const path = qs ? `/api/ledger/export?${qs}` : '/api/ledger/export';
    const res = await apiFetchRaw(path);
    const blob = await res.blob();
    const filename = extractDownloadFilename(
      res.headers.get('Content-Disposition'),
      'caiwutong-ledger.csv',
    );
    triggerBlobDownload(blob, filename);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '导出 CSV 失败';
  } finally {
    exporting.value = false;
  }
}

function openDetailDrawer(voucher: VoucherDTO): void {
  selectedVoucherId.value = voucher.id;
  drawerOpen.value = true;
}

function handleDrawerUpdated(updated: VoucherDTO): void {
  const idx = items.value.findIndex((v) => v.id === updated.id);
  if (idx >= 0) {
    items.value[idx] = updated;
  }
  void fetchLedger({ preserveDrawer: true });
}

onMounted(() => {
  window.addEventListener('focus', refreshTodayDate);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  void fetchLedger();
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
          <h1 class="text-base font-semibold text-slate-900">台账归档与导出</h1>
          <p class="text-xs text-slate-500 mt-0.5">
            按状态、单据类型、起止日期与关键字多维检索历史单据，支持一键导出 UTF-8 CSV 账表与调阅套打凭证。
          </p>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            data-testid="export-csv-btn"
            :disabled="exporting"
            class="px-3 py-1.5 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm disabled:opacity-50"
            @click="exportCsv"
          >
            {{ exporting ? '正在导出...' : '导出台账 CSV' }}
          </button>
        </div>
      </div>

      <form
        novalidate
        class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-end"
        @submit.prevent="fetchLedger({ resetPage: true })"
      >
        <div class="lg:col-span-2">
          <label for="ledger-status" class="block text-[11px] text-slate-600 mb-1">单据状态</label>
          <select
            id="ledger-status"
            v-model="filterStatus"
            class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
          >
            <option value="">全部状态</option>
            <option value="approved">已批准归档</option>
            <option value="pending_boss">待老板签</option>
            <option value="pending_finance">待财务审</option>
            <option value="rejected">已驳回</option>
            <option value="draft">草稿</option>
            <option value="voided">已作废</option>
          </select>
        </div>

        <div class="lg:col-span-2">
          <label for="ledger-type" class="block text-[11px] text-slate-600 mb-1">单据类型</label>
          <select
            id="ledger-type"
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

        <div class="sm:col-span-2 lg:col-span-2">
          <label for="ledger-q" class="block text-[11px] text-slate-600 mb-1">关键字</label>
          <input
            id="ledger-q"
            v-model="filterQuery"
            type="search"
            :maxlength="FIELD_MAX_LENGTH.searchQuery"
            placeholder="单号 / 事由 / 部门 / 申请人"
            class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
          />
        </div>

        <div class="lg:col-span-2">
          <label for="ledger-from" class="block text-[11px] text-slate-600 mb-1">发生日期起</label>
          <DatePicker
            v-model="fromDate"
            input-id="ledger-from"
            :min="minDate"
            :max="fromDateMax"
            aria-label="发生日期起"
            size="xs"
            @open="refreshTodayDate"
          />
        </div>

        <div class="lg:col-span-2">
          <label for="ledger-to" class="block text-[11px] text-slate-600 mb-1">发生日期止</label>
          <DatePicker
            v-model="toDate"
            input-id="ledger-to"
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
            查询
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

      <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
          <span>快捷日期：</span>
          <button
            v-for="preset in DATE_RANGE_PRESETS"
            :key="preset.key"
            type="button"
            :data-testid="`ledger-date-preset-${preset.key}`"
            class="px-2 py-0.5 border border-surface-border rounded-sm bg-slate-50 text-slate-700 hover:bg-slate-100 hover:border-slate-300"
            @click="applyDatePreset(preset.key)"
          >
            {{ preset.label }}
          </button>
        </div>
        <div class="flex flex-wrap items-center gap-4">
          <span>
            检索结果：<strong class="text-slate-900 tabular-nums">{{ total }}</strong> 笔单据
          </span>
          <span>
            汇总金额（仅支出）：<strong class="text-slate-900 tabular-nums">¥{{ formatYuan(totalAmountCents) }}</strong>
            <span class="text-[11px] text-slate-500 ml-1">（绩效/调薪不计支出）</span>
          </span>
        </div>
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
          tabindex="0"
          role="region"
          aria-labelledby="ledger-table-caption"
          class="cwt-table-wrapper max-h-[calc(100vh-16rem)]"
        >
          <table class="cwt-table cwt-table-responsive cwt-table-voucher text-xs">
            <caption id="ledger-table-caption" class="visually-hidden">
              财务台账归档列表
            </caption>
            <thead class="bg-slate-50 text-slate-600 border-b border-surface-border">
              <tr>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">单据号</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">类型</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2">事由 / 部门</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">申请人</th>
                <th scope="col" class="text-right font-medium px-2.5 py-2 whitespace-nowrap">金额 / 指标</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">批准/归档时间</th>
                <th scope="col" class="text-left font-medium px-2.5 py-2 whitespace-nowrap">状态</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-if="loading && items.length === 0" class="cwt-table-empty-row">
                <td colspan="7" class="px-4 py-8 text-center text-slate-500">
                  正在加载台账数据...
                </td>
              </tr>
              <tr v-else-if="items.length === 0" class="cwt-table-empty-row">
                <td colspan="7" class="px-4 py-8 text-center text-slate-500">
                  未检索到符合条件的台账记录
                </td>
              </tr>
              <tr
                v-for="voucher in items"
                :key="voucher.id"
                :data-selected="selectedVoucherId === voucher.id && drawerOpen ? 'true' : 'false'"
                class="cursor-pointer transition-colors"
                :class="
                  selectedVoucherId === voucher.id && drawerOpen
                    ? 'bg-brand-light/70'
                    : 'hover:bg-slate-50'
                "
                @click="openDetailDrawer(voucher)"
              >
                <td data-label="单据号" class="px-2.5 py-2 font-mono text-slate-900 whitespace-nowrap tabular-nums">
                  {{ voucher.voucherNo }}
                </td>
                <td data-label="类型" class="px-2.5 py-2 text-slate-700 whitespace-nowrap">
                  {{ VOUCHER_TYPE_LABELS[voucher.type] }}
                </td>
                <td data-label="事由" class="px-2.5 py-2 text-slate-800 max-w-[180px] xl:max-w-[240px]">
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
                <td data-label="归档时间" class="px-2.5 py-2 text-slate-500 tabular-nums whitespace-nowrap">
                  {{ voucher.bossSignedAt || voucher.paidAt ? formatDateTimeShort(voucher.bossSignedAt || voucher.paidAt) : '—' }}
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
