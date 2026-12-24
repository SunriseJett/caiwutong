<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { formatCentsToYuan, type VoucherDTO } from '@caiwutong/shared';
import { ApiError, apiFetch } from '../lib/api';
import {
  VOUCHER_TYPE_LABELS,
  formatAdjustmentRatio,
  formatPayrollPaymentMethod,
  formatPerformanceCycle,
  formatSalaryAdjustmentType,
  formatSignedYuanDelta,
  getTravelNetPayableCents,
  isNegativeTravelSettlement,
  type VoucherListResponse,
} from '../lib/voucher-format';
import PaginationBar from '../components/PaginationBar.vue';

const items = ref<VoucherDTO[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const serverTotalAmountCents = ref<number | null>(null);
const loading = ref(false);
const errorMsg = ref('');

const totalPendingCents = computed(
  () => serverTotalAmountCents.value ?? items.value.reduce((sum, v) => sum + v.totalAmountCents, 0),
);

async function fetchPending(): Promise<void> {
  loading.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<VoucherListResponse>(
      `/api/vouchers?status=pending_boss&page=${page.value}&pageSize=${pageSize.value}`,
    );
    if (res.total > 0 && res.items.length === 0 && page.value > 1) {
      page.value = Math.max(1, Math.ceil(res.total / pageSize.value));
      void fetchPending();
      return;
    }
    items.value = res.items;
    total.value = res.total;
    serverTotalAmountCents.value =
      typeof res.totalAmountCents === 'number' ? res.totalAmountCents : null;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '加载待签单据失败';
  } finally {
    loading.value = false;
  }
}

function handlePageChange(nextPage: number): void {
  page.value = nextPage;
  void fetchPending();
}

function handlePageSizeChange(nextSize: number): void {
  pageSize.value = nextSize;
  page.value = 1;
  void fetchPending();
}

onMounted(() => {
  void fetchPending();
});
</script>

<template>
  <div class="space-y-3">
    <header class="bg-white border border-surface-border rounded p-4 flex flex-wrap items-center justify-between gap-3">
      <div class="space-y-1">
        <div class="flex items-center gap-2">
          <h1 class="text-base font-semibold text-slate-900">老板待签批单据</h1>
          <span class="px-2 py-0.5 text-xs font-semibold rounded-sm bg-brand-light text-brand tabular-nums">
            {{ total }} 笔
          </span>
        </div>
        <p class="text-xs text-slate-500">
          待签批总额：
          <span class="text-sm font-bold text-brand tabular-nums">
            ¥{{ formatCentsToYuan(totalPendingCents) }}
          </span>
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="min-h-[44px] md:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-50 disabled:opacity-50"
          :disabled="loading"
          @click="fetchPending"
        >
          {{ loading ? '刷新中...' : '刷新列表' }}
        </button>
        <RouterLink
          to="/ledger"
          class="min-h-[44px] md:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm"
        >
          台账归档
        </RouterLink>
      </div>
    </header>

    <div
      v-if="errorMsg"
      role="alert"
      class="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm"
    >
      {{ errorMsg }}
    </div>

    <div v-if="loading && items.length === 0" class="bg-white border border-surface-border rounded p-8 text-center text-sm text-slate-500">
      正在加载待签批单据...
    </div>

    <div
      v-else-if="items.length === 0"
      class="bg-white border border-surface-border rounded p-8 text-center space-y-2"
    >
      <p class="text-base font-semibold text-slate-800">当前暂无待签批单据</p>
      <p class="text-xs text-slate-500">所有财务已初审通过的单据已处理完毕。</p>
    </div>

    <ul v-else class="grid grid-cols-1 lg:grid-cols-2 gap-3">
      <li v-for="v in items" :key="v.id">
        <RouterLink
          :to="`/vouchers/${v.id}`"
          data-testid="boss-pending-card"
          class="h-full flex flex-col justify-between bg-white border border-surface-border hover:border-brand rounded p-4 transition-colors gap-3 shadow-sm"
        >
          <div class="space-y-3">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="space-y-1 min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="px-2 py-0.5 text-xs font-semibold rounded-sm bg-brand-light text-brand">
                    {{ VOUCHER_TYPE_LABELS[v.type] }}
                  </span>
                  <span class="font-mono text-xs text-slate-500">{{ v.voucherNo }}</span>
                  <span class="text-xs text-slate-500">{{ v.occurredDate }}</span>
                </div>
                <h2 class="text-base font-bold text-slate-900 leading-snug">{{ v.title }}</h2>
              </div>

              <div class="text-right shrink-0">
                <template v-if="v.type === 'performance_review'">
                  <div class="text-2xl font-extrabold text-brand tabular-nums tracking-tight">
                    {{ String(v.formData?.grade || '—') }}级 · {{ v.formData?.totalScore ?? '—' }}分
                  </div>
                  <div class="text-[11px] text-slate-500">审批依据 · 不计支出</div>
                </template>
                <template v-else-if="v.type === 'salary_adjustment'">
                  <div class="text-2xl font-extrabold text-brand tabular-nums tracking-tight">
                    {{ formatSignedYuanDelta(Number(v.formData?.deltaMonthlyCents ?? 0)) }}/月
                  </div>
                  <div class="text-[11px] text-slate-500">
                    调幅 {{ formatAdjustmentRatio(v.formData?.adjustmentRatioPct) }} · 不计支出
                  </div>
                </template>
                <template v-else>
                  <div class="text-2xl font-extrabold text-brand tabular-nums tracking-tight">
                    ¥{{ formatCentsToYuan(v.totalAmountCents) }}
                  </div>
                  <div class="text-[11px] text-slate-500">{{ v.totalAmountUpper }}</div>
                </template>
              </div>
            </div>

            <div
              v-if="v.type === 'payroll'"
              data-testid="boss-payroll-meta"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5 text-xs bg-slate-50 border border-surface-border rounded-sm text-slate-700"
            >
              <span>计薪月份：<strong class="font-mono text-slate-900">{{ String(v.formData?.payrollMonth || '—') }}</strong></span>
              <span>发薪人数：<strong class="tabular-nums text-slate-900">{{ v.formData?.headcount ? `${v.formData.headcount} 人` : '—' }}</strong></span>
              <span>发放方式：<strong class="text-slate-900">{{ formatPayrollPaymentMethod(v.formData?.paymentMethod) }}</strong></span>
              <span v-if="String(v.formData?.payDate ?? '').trim()">
                计划发薪：<strong class="font-mono text-slate-900">{{ String(v.formData?.payDate).trim() }}</strong>
              </span>
            </div>

            <div
              v-else-if="v.type === 'performance_review'"
              data-testid="boss-perf-meta"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5 text-xs bg-slate-50 border border-surface-border rounded-sm text-slate-700"
            >
              <span>被考核人：<strong class="text-slate-900">{{ String(v.formData?.employeeName || '—') }}</strong></span>
              <span>周期：<strong class="text-slate-900">{{ formatPerformanceCycle(v.formData?.cycleType) }}</strong></span>
              <span>期间：<strong class="font-mono text-slate-900">{{ String(v.formData?.reviewPeriod || '—') }}</strong></span>
              <span>系数：<strong class="tabular-nums text-slate-900">{{ v.formData?.performanceCoefficient ?? '—' }}</strong></span>
            </div>

            <div
              v-else-if="v.type === 'salary_adjustment'"
              data-testid="boss-sal-meta"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5 text-xs bg-slate-50 border border-surface-border rounded-sm text-slate-700"
            >
              <span>员工：<strong class="text-slate-900">{{ String(v.formData?.employeeName || '—') }}</strong></span>
              <span>类型：<strong class="text-slate-900">{{ formatSalaryAdjustmentType(v.formData?.adjustmentType) }}</strong></span>
              <span>生效：<strong class="font-mono text-slate-900">{{ String(v.formData?.effectiveMonth || '—') }}</strong></span>
              <span class="tabular-nums">
                ¥{{ formatCentsToYuan(Number(v.formData?.beforeMonthlyCents ?? 0)) }} →
                <strong class="text-slate-900">¥{{ formatCentsToYuan(Number(v.formData?.afterMonthlyCents ?? 0)) }}</strong>
              </span>
            </div>

            <div
              v-if="v.type === 'travel' && isNegativeTravelSettlement(v)"
              class="px-2.5 py-1.5 text-xs font-medium bg-amber-50 border border-amber-200 text-amber-900 rounded-sm"
            >
              差旅冲账应退回公司：¥{{ formatCentsToYuan(Math.abs(getTravelNetPayableCents(v) ?? 0)) }}
            </div>

            <p v-if="v.financeRemark" class="text-xs text-slate-600 bg-slate-50 px-2.5 py-1.5 rounded-sm">
              财务初审意见：{{ v.financeRemark }}
            </p>
          </div>

          <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>申请人：<strong class="text-slate-900">{{ v.applicantName || '—' }}</strong></span>
              <span>部门：{{ v.department }}</span>
              <span v-if="v.financeReviewerName">财务初审：{{ v.financeReviewerName }}</span>
            </div>
            <span class="inline-flex items-center px-3 py-1.5 text-xs font-semibold bg-brand text-white rounded-sm">
              核对并签批 →
            </span>
          </div>
        </RouterLink>
      </li>
    </ul>

    <div v-if="total > pageSize" class="bg-white border border-surface-border rounded overflow-hidden">
      <PaginationBar
        :total="total"
        :page="page"
        :page-size="pageSize"
        :disabled="loading"
        @update:page="handlePageChange"
        @update:page-size="handlePageSizeChange"
      />
    </div>
  </div>
</template>
