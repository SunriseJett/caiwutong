<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import {
  FIELD_MAX_LENGTH,
  canCreateVoucherRole,
  formatCentsToYuan,
  type VoucherDTO,
} from '@caiwutong/shared';
import { ApiError, apiFetch, apiFetchRaw } from '../lib/api';
import { useAuthStore } from '../lib/auth-store';
import {
  APPROVAL_ACTION_LABELS,
  VOUCHER_STATUS_BADGE_CLASS,
  VOUCHER_STATUS_LABELS,
  VOUCHER_TYPE_FULL_LABELS,
  formatAdjustmentRatio,
  formatDateTimeShort,
  formatPayrollPaymentMethod,
  formatPerformanceCycle,
  formatSalaryAdjustmentType,
  formatSignedYuanDelta,
  getTravelNetPayableCents,
  isNegativeTravelSettlement,
} from '../lib/voucher-format';
import InvoiceViewer from './InvoiceViewer.vue';
import PrintPreviewModal from './PrintPreviewModal.vue';

const props = withDefaults(
  defineProps<{
    open: boolean;
    voucherId: string | null;
    initialVoucher?: VoucherDTO | null;
  }>(),
  {
    initialVoucher: null,
  },
);

const emit = defineEmits<{
  'update:open': [value: boolean];
  updated: [voucher: VoucherDTO];
}>();

const auth = useAuthStore();
const detail = ref<VoucherDTO | null>(props.initialVoucher ?? null);
const loading = ref(false);
const submitting = ref(false);
const errorMsg = ref('');
const successMsg = ref('');
const reviewComment = ref('');
const signatureUrl = ref('');
const printModalOpen = ref(false);

let fetchSeq = 0;
let sigSeq = 0;

const isFinanceUser = computed(() => auth.hasRole('finance'));

const canReview = computed(
  () => isFinanceUser.value && detail.value?.status === 'pending_finance',
);

const isOwnApplicantVoucher = computed(() =>
  Boolean(
    detail.value &&
      canCreateVoucherRole(auth.user.value?.roles ?? []) &&
      detail.value.applicantId === auth.user.value?.id,
  ),
);

const canApplicantWithdraw = computed(
  () =>
    isOwnApplicantVoucher.value &&
    (detail.value?.status === 'pending_finance' || detail.value?.status === 'pending_boss'),
);

const canApplicantEditOrVoid = computed(
  () =>
    isOwnApplicantVoucher.value &&
    (detail.value?.status === 'draft' || detail.value?.status === 'rejected'),
);

const canRemindBoss = computed(
  () =>
    (isFinanceUser.value || auth.hasRole('admin')) &&
    detail.value?.status === 'pending_boss',
);

const canPrint = computed(() => Boolean(detail.value && detail.value.status !== 'voided'));

const travelNetCents = computed(() =>
  detail.value ? getTravelNetPayableCents(detail.value) : null,
);

const isNegativeTravel = computed(() =>
  detail.value ? isNegativeTravelSettlement(detail.value) : false,
);

const duplicateAttachments = computed(() =>
  (detail.value?.attachments ?? []).filter((a) => a.duplicateWarning),
);

function revokeSignatureUrl(): void {
  if (signatureUrl.value) {
    URL.revokeObjectURL(signatureUrl.value);
    signatureUrl.value = '';
  }
}

async function loadSignature(voucher: VoucherDTO | null): Promise<void> {
  const seq = ++sigSeq;
  revokeSignatureUrl();
  if (!voucher?.hasBossSignature) {
    return;
  }
  try {
    const res = await apiFetchRaw(
      `/api/vouchers/${encodeURIComponent(voucher.id)}/signature`,
    );
    const blob = await res.blob();
    if (seq !== sigSeq) return;
    signatureUrl.value = URL.createObjectURL(blob);
  } catch {
    if (seq === sigSeq) {
      signatureUrl.value = '';
    }
  }
}

async function loadVoucherDetail(id: string | null): Promise<void> {
  const seq = ++fetchSeq;
  errorMsg.value = '';
  successMsg.value = '';
  reviewComment.value = '';

  if (!id || !props.open) {
    detail.value = null;
    revokeSignatureUrl();
    return;
  }

  if (props.initialVoucher && props.initialVoucher.id === id) {
    detail.value = props.initialVoucher;
  }

  loading.value = true;
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(id)}`,
    );
    if (seq !== fetchSeq) return;
    detail.value = res.voucher;
    void loadSignature(res.voucher);
  } catch (err) {
    if (seq !== fetchSeq) return;
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '加载单据详情失败';
  } finally {
    if (seq === fetchSeq) {
      loading.value = false;
    }
  }
}

watch(
  () => [props.open, props.voucherId] as const,
  ([isOpen, id]) => {
    if (isOpen && id) {
      void loadVoucherDetail(id);
    } else if (!isOpen) {
      fetchSeq += 1;
      sigSeq += 1;
      revokeSignatureUrl();
    }
  },
  { immediate: true },
);

function handleWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.open && !printModalOpen.value) {
    closeDrawer();
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleWindowKeydown);
  revokeSignatureUrl();
});

function closeDrawer(): void {
  emit('update:open', false);
}

async function submitFinanceReview(action: 'approve' | 'reject'): Promise<void> {
  if (!detail.value || submitting.value) return;
  const comment = reviewComment.value.trim();
  if (action === 'reject' && !comment) {
    errorMsg.value = '驳回单据必须填写驳回原因';
    return;
  }

  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(detail.value.id)}/finance-review`,
      {
        method: 'POST',
        body: JSON.stringify({
          action,
          version: detail.value.version,
          comment: comment || undefined,
        }),
      },
    );
    detail.value = res.voucher;
    reviewComment.value = '';
    successMsg.value =
      action === 'approve' ? '财务初审已通过，已流转至老板签批' : '已驳回单据并通知申请人';
    emit('updated', res.voucher);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '审核操作失败';
  } finally {
    submitting.value = false;
  }
}

async function handleRemindBoss(): Promise<void> {
  if (!detail.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ ok: boolean; voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(detail.value.id)}/remind`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    );
    detail.value = res.voucher;
    successMsg.value = '已向老板发送催办提醒';
    emit('updated', res.voucher);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '催办失败';
  } finally {
    submitting.value = false;
  }
}

async function handleWithdrawOwnVoucher(): Promise<void> {
  if (!detail.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(detail.value.id)}/withdraw`,
      {
        method: 'POST',
        body: JSON.stringify({ version: detail.value.version }),
      },
    );
    detail.value = res.voucher;
    successMsg.value = '已撤回为草稿，可点击「编辑草稿」修改或直接「作废」';
    emit('updated', res.voucher);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '撤回单据失败';
  } finally {
    submitting.value = false;
  }
}

async function handleVoidOwnVoucher(): Promise<void> {
  if (!detail.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(detail.value.id)}/void`,
      {
        method: 'POST',
        body: JSON.stringify({ version: detail.value.version }),
      },
    );
    detail.value = res.voucher;
    successMsg.value = `单据 ${res.voucher.voucherNo} 已作废`;
    emit('updated', res.voucher);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '作废单据失败';
  } finally {
    submitting.value = false;
  }
}

function handlePrinted(nextCount: number): void {
  if (!detail.value) return;
  detail.value = {
    ...detail.value,
    printCount: nextCount,
  };
  emit('updated', detail.value);
}

function paymentTypeText(value: unknown): string {
  if (value === 'loan' || value === '员工借款') return '员工借款';
  if (value === 'vendor_payment' || value === '对公付款') return '对公付款';
  return String(value ?? '—');
}

function paymentMethodText(value: unknown): string {
  if (value === 'bank_transfer') return '对公转账';
  if (value === 'online_banking') return '网银支付';
  if (value === 'cash') return '现金';
  return String(value ?? '—');
}
</script>

<template>
  <aside
    v-if="open"
    data-testid="voucher-drawer"
    aria-label="单据审单抽屉"
    class="bg-white border border-surface-border rounded shadow-sm flex flex-col overflow-hidden lg:sticky lg:top-16"
  >
    <header class="px-4 py-3 border-b border-surface-border bg-slate-50 flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0 flex flex-wrap items-center gap-2">
        <span class="font-mono text-sm font-semibold text-slate-900 tabular-nums">
          {{ detail?.voucherNo ?? '加载中...' }}
        </span>
        <span
          v-if="detail"
          class="px-2 py-0.5 text-[11px] rounded-sm border bg-white text-slate-700 border-surface-border"
        >
          {{ VOUCHER_TYPE_FULL_LABELS[detail.type] }}
        </span>
        <span
          v-if="detail"
          class="px-2 py-0.5 text-[11px] font-medium rounded-sm border"
          :class="VOUCHER_STATUS_BADGE_CLASS[detail.status]"
        >
          {{ VOUCHER_STATUS_LABELS[detail.status] }}
        </span>
        <span
          v-if="detail && detail.printCount > 0"
          class="px-1.5 py-0.5 text-[11px] rounded-sm bg-amber-50 text-amber-800 border border-amber-200 tabular-nums"
        >
          已打印 {{ detail.printCount }} 次
        </span>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          v-if="canPrint"
          type="button"
          data-testid="open-print-preview-btn"
          class="px-2.5 py-1 text-xs font-medium text-brand bg-brand-light border border-brand/30 rounded-sm hover:bg-brand/15"
          @click="printModalOpen = true"
        >
          1:1 打印预览
        </button>
        <button
          type="button"
          data-testid="close-drawer-btn"
          class="px-2.5 py-1 text-xs text-slate-600 bg-white border border-surface-border rounded-sm hover:bg-slate-100"
          @click="closeDrawer"
        >
          关闭
        </button>
      </div>
    </header>

    <div v-if="loading && !detail" class="p-6 text-xs text-slate-500">
      正在加载单据详情与发票附件...
    </div>

    <div v-else-if="detail" class="p-4 space-y-4 overflow-y-auto max-h-[calc(100dvh-10rem)] scroll-pt-2">
      <div
        v-if="duplicateAttachments.length > 0"
        role="alert"
        class="px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200 rounded-sm"
      >
        注意：该单据包含 {{ duplicateAttachments.length }} 份疑似重复电子发票，请结合右侧核票区仔细核验！
      </div>

      <div
        v-if="errorMsg"
        role="alert"
        class="px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200 rounded-sm"
      >
        {{ errorMsg }}
      </div>

      <div
        v-if="successMsg"
        role="status"
        class="px-3 py-2 text-xs bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-sm"
      >
        {{ successMsg }}
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div class="xl:col-span-6 space-y-4">
          <section class="border border-surface-border rounded p-3 space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <h2 class="text-sm font-semibold text-slate-900">{{ detail.title }}</h2>
              <span class="text-[11px] text-slate-400 tabular-nums shrink-0">
                v{{ detail.version }}
              </span>
            </div>

            <dl class="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              <div>
                <dt class="text-slate-500 inline">申请人：</dt>
                <dd class="text-slate-900 font-medium inline">{{ detail.applicantName || '—' }}</dd>
              </div>
              <div>
                <dt class="text-slate-500 inline">部门：</dt>
                <dd class="text-slate-900 inline">{{ detail.department }}</dd>
              </div>
              <div>
                <dt class="text-slate-500 inline">发生日期：</dt>
                <dd class="text-slate-900 tabular-nums inline">{{ detail.occurredDate }}</dd>
              </div>
              <div>
                <dt class="text-slate-500 inline">提交时间：</dt>
                <dd class="text-slate-900 tabular-nums inline">{{ formatDateTimeShort(detail.createdAt) }}</dd>
              </div>

              <template v-if="detail.type === 'expense'">
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">实际报销人：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.actualClaimant || detail.applicantName || '—') }}
                  </dd>
                </div>
              </template>

              <template v-else-if="detail.type === 'travel'">
                <div>
                  <dt class="text-slate-500 inline">实际出差人：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.actualTraveler || detail.applicantName || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">目的地：</dt>
                  <dd class="text-slate-900 inline">{{ String(detail.formData?.destination || '—') }}</dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">预借旅费：</dt>
                  <dd class="text-slate-900 tabular-nums inline">
                    ¥{{ formatCentsToYuan(Number(detail.formData?.preBorrowedCents || 0)) }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">
                    {{ isNegativeTravel ? '应退回公司：' : '应补付净额：' }}
                  </dt>
                  <dd
                    class="font-semibold tabular-nums inline"
                    :class="isNegativeTravel ? 'text-amber-700' : 'text-brand'"
                  >
                    ¥{{ formatCentsToYuan(Math.abs(travelNetCents ?? 0)) }}
                  </dd>
                </div>
              </template>

              <template v-else-if="detail.type === 'payment'">
                <div>
                  <dt class="text-slate-500 inline">业务类型：</dt>
                  <dd class="text-slate-900 inline">{{ paymentTypeText(detail.formData?.paymentType) }}</dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">付款方式：</dt>
                  <dd class="text-slate-900 inline">{{ paymentMethodText(detail.formData?.paymentMethod) }}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">收款方：</dt>
                  <dd class="text-slate-900 font-medium inline">{{ String(detail.formData?.payeeName || '—') }}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">开户行 / 账号：</dt>
                  <dd class="text-slate-900 tabular-nums inline">
                    {{ String(detail.formData?.bankName || '—') }} / {{ String(detail.formData?.bankAccount || '—') }}
                  </dd>
                </div>
                <div v-if="detail.formData?.expectedRepayDate" class="col-span-2">
                  <dt class="text-slate-500 inline">预计归还/冲账日期：</dt>
                  <dd class="text-slate-900 tabular-nums inline">{{ String(detail.formData.expectedRepayDate) }}</dd>
                </div>
              </template>

              <template v-else-if="detail.type === 'corporate_transfer'">
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">收款单位：</dt>
                  <dd class="text-slate-900 font-medium inline">{{ String(detail.formData?.payeeName || '—') }}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">开户行 / 对公账号：</dt>
                  <dd class="text-slate-900 tabular-nums inline">
                    {{ String(detail.formData?.bankName || '—') }} / {{ String(detail.formData?.bankAccount || '—') }}
                  </dd>
                </div>
                <div v-if="String(detail.formData?.contractNo ?? '').trim()" class="col-span-2">
                  <dt class="text-slate-500 inline">合同/对账单号：</dt>
                  <dd class="text-slate-900 font-mono inline">{{ String(detail.formData?.contractNo).trim() }}</dd>
                </div>
              </template>

              <template v-else-if="detail.type === 'payroll'">
                <div>
                  <dt class="text-slate-500 inline">计薪月份：</dt>
                  <dd class="text-slate-900 font-mono font-medium inline">
                    {{ String(detail.formData?.payrollMonth || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">发薪人数：</dt>
                  <dd class="text-slate-900 tabular-nums font-medium inline">
                    {{ detail.formData?.headcount ? `${detail.formData.headcount} 人` : '—' }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">发放方式：</dt>
                  <dd class="text-slate-900 inline">
                    {{ formatPayrollPaymentMethod(detail.formData?.paymentMethod) }}
                  </dd>
                </div>
                <div v-if="String(detail.formData?.payDate ?? '').trim()">
                  <dt class="text-slate-500 inline">计划发薪日：</dt>
                  <dd class="text-slate-900 font-mono tabular-nums inline">
                    {{ String(detail.formData?.payDate).trim() }}
                  </dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">制表/经办人：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.handlerName || detail.applicantName || '—') }}
                  </dd>
                </div>
                <div
                  v-if="
                    (typeof detail.formData?.grossAmountCents === 'number' && detail.formData.grossAmountCents > 0) ||
                    (typeof detail.formData?.socialSecurityCents === 'number' && detail.formData.socialSecurityCents > 0) ||
                    (typeof detail.formData?.taxCents === 'number' && detail.formData.taxCents > 0) ||
                    (typeof detail.formData?.otherDeductionCents === 'number' && detail.formData.otherDeductionCents > 0)
                  "
                  class="col-span-2 flex flex-wrap gap-x-4 gap-y-1 px-2.5 py-2 bg-slate-50 border border-surface-border rounded-sm text-xs"
                >
                  <span v-if="typeof detail.formData?.grossAmountCents === 'number' && detail.formData.grossAmountCents > 0">
                    应发合计：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(detail.formData.grossAmountCents) }}</strong>
                  </span>
                  <span v-if="typeof detail.formData?.socialSecurityCents === 'number' && detail.formData.socialSecurityCents > 0">
                    社保公积金代扣：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(detail.formData.socialSecurityCents) }}</strong>
                  </span>
                  <span v-if="typeof detail.formData?.taxCents === 'number' && detail.formData.taxCents > 0">
                    个税代扣：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(detail.formData.taxCents) }}</strong>
                  </span>
                  <span v-if="typeof detail.formData?.otherDeductionCents === 'number' && detail.formData.otherDeductionCents > 0">
                    其他扣款：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(detail.formData.otherDeductionCents) }}</strong>
                  </span>
                </div>
              </template>

              <template v-else-if="detail.type === 'performance_review'">
                <div>
                  <dt class="text-slate-500 inline">被考核人：</dt>
                  <dd class="text-slate-900 font-medium inline">
                    {{ String(detail.formData?.employeeName || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">岗位/职级：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.employeePosition || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">考核周期：</dt>
                  <dd class="text-slate-900 inline">
                    {{ formatPerformanceCycle(detail.formData?.cycleType) }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">考核期间：</dt>
                  <dd class="text-slate-900 font-mono inline">
                    {{ String(detail.formData?.reviewPeriod || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">评价人：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.evaluatorName || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">经办人：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.handlerName || detail.applicantName || '—') }}
                  </dd>
                </div>
                <div v-if="String(detail.formData?.evaluationSummary ?? '').trim()" class="col-span-2">
                  <dt class="text-slate-500 inline">综合评语：</dt>
                  <dd class="text-slate-900 inline">{{ String(detail.formData?.evaluationSummary).trim() }}</dd>
                </div>
              </template>

              <template v-else-if="detail.type === 'salary_adjustment'">
                <div>
                  <dt class="text-slate-500 inline">员工姓名：</dt>
                  <dd class="text-slate-900 font-medium inline">
                    {{ String(detail.formData?.employeeName || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">调薪类型：</dt>
                  <dd class="text-slate-900 inline">
                    {{ formatSalaryAdjustmentType(detail.formData?.adjustmentType) }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">生效月份：</dt>
                  <dd class="text-slate-900 font-mono font-medium inline">
                    {{ String(detail.formData?.effectiveMonth || '—') }}
                  </dd>
                </div>
                <div>
                  <dt class="text-slate-500 inline">岗位变动：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.employeePosition || '—') }}
                    <template v-if="String(detail.formData?.newPosition ?? '').trim()">
                      → {{ String(detail.formData?.newPosition).trim() }}
                    </template>
                  </dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-slate-500 inline">经办人：</dt>
                  <dd class="text-slate-900 inline">
                    {{ String(detail.formData?.handlerName || detail.applicantName || '—') }}
                  </dd>
                </div>
                <div v-if="String(detail.formData?.adjustmentReason ?? '').trim()" class="col-span-2">
                  <dt class="text-slate-500 inline">调薪依据：</dt>
                  <dd class="text-slate-900 inline">{{ String(detail.formData?.adjustmentReason).trim() }}</dd>
                </div>
              </template>

              <div v-if="String(detail.formData?.remark ?? '').trim()" class="col-span-2">
                <dt class="text-slate-500 inline">备注：</dt>
                <dd class="text-slate-900 inline">{{ String(detail.formData?.remark).trim() }}</dd>
              </div>
            </dl>

            <div
              v-if="detail.type === 'performance_review'"
              data-testid="drawer-perf-summary"
              class="pt-2 border-t border-slate-100 flex flex-wrap items-baseline justify-between gap-2"
            >
              <div class="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span class="px-1.5 py-0.5 text-[10px] rounded-sm bg-slate-100 text-slate-600 border border-slate-200">
                  不计入支出
                </span>
                <span>系数：<strong class="tabular-nums text-slate-900">{{ detail.formData?.performanceCoefficient ?? '—' }}</strong></span>
                <span v-if="typeof detail.formData?.suggestedBonusCents === 'number' && detail.formData.suggestedBonusCents > 0">
                  参考奖金：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(detail.formData.suggestedBonusCents) }}</strong>
                </span>
              </div>
              <span class="text-base font-bold text-brand tabular-nums">
                {{ String(detail.formData?.grade || '—') }}级 · {{ detail.formData?.totalScore ?? '—' }}分
              </span>
            </div>
            <div
              v-else-if="detail.type === 'salary_adjustment'"
              data-testid="drawer-sal-summary"
              class="pt-2 border-t border-slate-100 flex flex-wrap items-baseline justify-between gap-2"
            >
              <div class="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span class="px-1.5 py-0.5 text-[10px] rounded-sm bg-slate-100 text-slate-600 border border-slate-200">
                  不计入支出
                </span>
                <span class="tabular-nums">
                  ¥{{ formatCentsToYuan(Number(detail.formData?.beforeMonthlyCents ?? 0)) }} →
                  <strong class="text-slate-900">¥{{ formatCentsToYuan(Number(detail.formData?.afterMonthlyCents ?? 0)) }}</strong>
                </span>
                <span class="tabular-nums">调幅 {{ formatAdjustmentRatio(detail.formData?.adjustmentRatioPct) }}</span>
              </div>
              <span class="text-base font-bold text-brand tabular-nums">
                {{ formatSignedYuanDelta(Number(detail.formData?.deltaMonthlyCents ?? 0)) }}/月
              </span>
            </div>
            <div v-else class="pt-2 border-t border-slate-100 flex items-baseline justify-between gap-2">
              <span class="text-xs text-slate-500">大写：{{ detail.totalAmountUpper }}</span>
              <span class="text-base font-bold text-slate-900 tabular-nums">
                ¥{{ formatCentsToYuan(detail.totalAmountCents) }}
              </span>
            </div>
          </section>

          <section class="border border-surface-border rounded overflow-hidden">
            <div class="px-3 py-2 bg-slate-50 border-b border-surface-border text-xs font-semibold text-slate-800">
              {{
                detail.type === 'payroll'
                  ? '薪资发放明细'
                  : detail.type === 'performance_review'
                    ? '考核指标明细'
                    : detail.type === 'salary_adjustment'
                      ? '薪资构成调整明细'
                      : '费用明细'
              }}（{{ detail.items?.length ?? 0 }} 项）
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-xs">
                <thead class="bg-slate-50 text-slate-600 border-b border-surface-border">
                  <tr v-if="detail.type === 'payroll'">
                    <th scope="col" class="text-left font-medium px-3 py-1.5">部门/薪资项</th>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">发放说明</th>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">人数</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">实发金额 (元)</th>
                  </tr>
                  <tr v-else-if="detail.type === 'performance_review'">
                    <th scope="col" class="text-left font-medium px-3 py-1.5">考核维度</th>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">指标说明</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">权重</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">得分</th>
                  </tr>
                  <tr v-else-if="detail.type === 'salary_adjustment'">
                    <th scope="col" class="text-left font-medium px-3 py-1.5">薪资项目</th>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">调整说明</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">调薪前</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">调薪后</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">月差额</th>
                  </tr>
                  <tr v-else>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">类别</th>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">摘要</th>
                    <th scope="col" class="text-left font-medium px-3 py-1.5">日期</th>
                    <th scope="col" class="text-right font-medium px-3 py-1.5">金额 (元)</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  <tr v-for="(item, idx) in detail.items ?? []" :key="item.id ?? idx">
                    <td class="px-3 py-1.5 text-slate-800 whitespace-nowrap">{{ item.category }}</td>
                    <td class="px-3 py-1.5 text-slate-700">{{ item.description }}</td>
                    <template v-if="detail.type === 'payroll'">
                      <td class="px-3 py-1.5 text-slate-500 tabular-nums whitespace-nowrap">
                        {{ item.quantity ? `${item.quantity} 人` : '—' }}
                      </td>
                      <td class="px-3 py-1.5 text-right font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {{ formatCentsToYuan(item.amountCents) }}
                      </td>
                    </template>
                    <template v-else-if="detail.type === 'performance_review'">
                      <td class="px-3 py-1.5 text-right text-slate-600 tabular-nums whitespace-nowrap">
                        {{ item.extra?.weightPct ?? item.quantity ?? '—' }}%
                      </td>
                      <td class="px-3 py-1.5 text-right font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {{ item.extra?.score ?? '—' }} 分
                      </td>
                    </template>
                    <template v-else-if="detail.type === 'salary_adjustment'">
                      <td class="px-3 py-1.5 text-right text-slate-600 tabular-nums whitespace-nowrap">
                        {{ formatCentsToYuan(Number(item.extra?.beforeCents ?? 0)) }}
                      </td>
                      <td class="px-3 py-1.5 text-right font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {{ formatCentsToYuan(Number(item.extra?.afterCents ?? item.amountCents)) }}
                      </td>
                      <td class="px-3 py-1.5 text-right font-medium text-brand tabular-nums whitespace-nowrap">
                        {{
                          formatSignedYuanDelta(
                            Number(item.extra?.afterCents ?? item.amountCents) -
                              Number(item.extra?.beforeCents ?? 0),
                          )
                        }}
                      </td>
                    </template>
                    <template v-else>
                      <td class="px-3 py-1.5 text-slate-500 tabular-nums whitespace-nowrap">{{ item.itemDate }}</td>
                      <td class="px-3 py-1.5 text-right font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {{ formatCentsToYuan(item.amountCents) }}
                      </td>
                    </template>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section
            v-if="detail.hasBossSignature || detail.paidAt"
            class="border border-surface-border rounded p-3 space-y-2 text-xs"
          >
            <div v-if="detail.hasBossSignature" class="flex items-center justify-between gap-3">
              <div>
                <p class="font-semibold text-slate-800">老板签批留痕</p>
                <p class="text-slate-500 tabular-nums mt-0.5">
                  {{ detail.bossSignerName || '老板' }} · {{ formatDateTimeShort(detail.bossSignedAt) }}
                </p>
                <p v-if="detail.bossRemark" class="text-slate-700 mt-0.5">意见：{{ detail.bossRemark }}</p>
              </div>
              <img
                v-if="signatureUrl"
                :src="signatureUrl"
                alt="老板手写签名"
                class="h-12 max-w-[140px] object-contain border border-surface-border rounded-sm bg-white p-1"
              />
            </div>

            <div v-if="detail.paidAt" class="pt-2 border-t border-slate-100 text-slate-600">
              <p>
                结算人：{{ detail.paidByName || '财务' }} ·
                <span class="tabular-nums">{{ formatDateTimeShort(detail.paidAt) }}</span>
              </p>
              <p v-if="detail.paymentRefNo" class="tabular-nums">
                流水/凭证号：{{ detail.paymentRefNo }}
              </p>
            </div>
          </section>

          <section
            v-if="(detail.approvalLogs?.length ?? 0) > 0"
            class="border border-surface-border rounded p-3 space-y-2"
          >
            <h3 class="text-xs font-semibold text-slate-800">审批与操作流水</h3>
            <ul class="space-y-1.5 text-xs">
              <li
                v-for="log in detail.approvalLogs"
                :key="log.id"
                class="flex items-start justify-between gap-2 text-slate-600 border-b border-slate-100 pb-1 last:border-b-0 last:pb-0"
              >
                <div>
                  <span class="font-medium text-slate-800">{{ log.operatorName || '系统' }}</span>
                  <span class="mx-1">·</span>
                  <span>{{ APPROVAL_ACTION_LABELS[log.action] ?? log.action }}</span>
                  <span v-if="log.comment" class="block text-slate-500 mt-0.5">
                    备注：{{ log.comment }}
                  </span>
                </div>
                <span class="text-[11px] text-slate-400 tabular-nums shrink-0">
                  {{ formatDateTimeShort(log.createdAt) }}
                </span>
              </li>
            </ul>
          </section>
        </div>

        <div class="xl:col-span-6 space-y-4">
          <InvoiceViewer :attachments="detail.attachments ?? []" />

          <section
            v-if="canApplicantWithdraw || canApplicantEditOrVoid"
            data-testid="drawer-applicant-actions"
            class="border border-surface-border rounded p-3 bg-amber-50/40 space-y-2"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-semibold text-slate-900">本人提交的单据</h3>
                <p class="text-[11px] text-slate-500 mt-0.5">
                  {{
                    canApplicantWithdraw
                      ? '如需修改或作废，可先撤回为草稿。'
                      : '当前单据可重新编辑提交或直接作废。'
                  }}
                </p>
              </div>
              <div class="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  v-if="canApplicantWithdraw"
                  type="button"
                  data-testid="drawer-withdraw-btn"
                  :disabled="submitting"
                  class="px-3 py-1.5 text-xs font-medium text-amber-800 bg-white border border-amber-300 rounded-sm hover:bg-amber-50 disabled:opacity-50"
                  @click="handleWithdrawOwnVoucher"
                >
                  {{ submitting ? '撤回中...' : '撤回为草稿' }}
                </button>
                <button
                  v-if="canApplicantEditOrVoid"
                  type="button"
                  data-testid="drawer-void-btn"
                  :disabled="submitting"
                  class="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-sm hover:bg-red-50 disabled:opacity-50"
                  @click="handleVoidOwnVoucher"
                >
                  作废
                </button>
                <RouterLink
                  v-if="canApplicantEditOrVoid"
                  :to="`/vouchers/${detail.id}/edit`"
                  data-testid="drawer-edit-btn"
                  class="inline-flex items-center px-3 py-1.5 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm"
                >
                  {{ detail.status === 'rejected' ? '去修改并重提' : '编辑草稿' }}
                </RouterLink>
              </div>
            </div>
          </section>

          <section
            v-if="canReview"
            class="border border-surface-border rounded p-3 bg-slate-50 space-y-2.5"
          >
            <h3 class="text-xs font-semibold text-slate-900">财务初审操作</h3>
            <div>
              <label for="finance-review-comment" class="block text-[11px] text-slate-600 mb-1">
                审核意见（通过可选，驳回必填）
              </label>
              <textarea
                id="finance-review-comment"
                v-model="reviewComment"
                rows="2"
                :maxlength="FIELD_MAX_LENGTH.comment"
                placeholder="填写核票备注或驳回原因..."
                class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
              />
            </div>
            <div class="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="finance-reject-btn"
                :disabled="submitting"
                class="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-300 rounded-sm hover:bg-red-50 disabled:opacity-50"
                @click="submitFinanceReview('reject')"
              >
                驳回退回
              </button>
              <button
                type="button"
                data-testid="finance-approve-btn"
                :disabled="submitting"
                class="px-3 py-1.5 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm disabled:opacity-50"
                @click="submitFinanceReview('approve')"
              >
                财务审核通过
              </button>
            </div>
          </section>

          <section
            v-if="canRemindBoss"
            class="border border-surface-border rounded p-3 bg-sky-50/50 space-y-2"
          >
            <div class="flex items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-semibold text-slate-900">等待老板签批</h3>
                <p class="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                  最近催办：{{ detail.lastRemindedAt ? formatDateTimeShort(detail.lastRemindedAt) : '尚未催办' }}
                </p>
              </div>
              <button
                type="button"
                data-testid="remind-boss-btn"
                :disabled="submitting"
                class="px-3 py-1.5 text-xs font-medium text-brand bg-white border border-brand/30 rounded-sm hover:bg-brand-light disabled:opacity-50"
                @click="handleRemindBoss"
              >
                催办老板签批
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>

    <PrintPreviewModal
      v-model:open="printModalOpen"
      :voucher="detail"
      :default-paper-size="auth.settings.value?.defaultPaperSize ?? 'A4_PORTRAIT'"
      :default-show-watermark="auth.settings.value?.showReprintWatermarkByDefault ?? true"
      @printed="handlePrinted"
    />
  </aside>
</template>
