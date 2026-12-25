<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import {
  FIELD_MAX_LENGTH,
  canCreateVoucherRole,
  formatCentsToYuan,
  isRdOnlyRole,
  type AttachmentDTO,
  type VoucherDTO,
} from '@caiwutong/shared';
import { ApiError, apiFetch, apiFetchRaw } from '../lib/api';
import { getDefaultRouteForUser, useAuthStore } from '../lib/auth-store';
import {
  APPROVAL_ACTION_LABELS,
  VOUCHER_STATUS_BADGE_CLASS,
  VOUCHER_STATUS_LABELS,
  VOUCHER_TYPE_FULL_LABELS,
  formatAdjustmentRatio,
  formatDateTimeShort,
  formatFileSize,
  formatPayrollPaymentMethod,
  formatPerformanceCycle,
  formatSalaryAdjustmentType,
  formatSignedYuanDelta,
  getTravelNetPayableCents,
  isNegativeTravelSettlement,
} from '../lib/voucher-format';
import InvoiceViewer from '../components/InvoiceViewer.vue';
import SignaturePad from '../components/SignaturePad.vue';

const route = useRoute();
const auth = useAuthStore();

const voucher = ref<VoucherDTO | null>(null);
const loading = ref(false);
const submitting = ref(false);
const errorMsg = ref('');
const successMsg = ref('');

const signaturePadOpen = ref(false);
const signError = ref('');
const rejectPanelOpen = ref(false);
const rejectComment = ref('');
const invoiceDialogRef = ref<HTMLDialogElement | null>(null);

const signatureImgUrl = ref('');
const lastSignature = ref<{
  signatureDataUrl: string;
  signedAt: string | null;
  voucherNo: string;
} | null>(null);
const thumbUrls = ref<Record<string, string>>({});

let loadSeq = 0;
let assetSeq = 0;
let lastSignatureLoaded = false;

const voucherId = computed(() => String(route.params.id ?? ''));
const isFromPush = computed(() => route.query.from === 'push');
const backRoute = computed(() =>
  auth.hasRole('boss') ? '/boss/pending' : getDefaultRouteForUser(auth.user.value),
);

const canBossSign = computed(
  () => auth.hasRole('boss') && voucher.value?.status === 'pending_boss',
);

const canApplicantEdit = computed(
  () =>
    canCreateVoucherRole(auth.user.value?.roles ?? []) &&
    voucher.value !== null &&
    voucher.value.applicantId === auth.user.value?.id &&
    (voucher.value.status === 'draft' || voucher.value.status === 'rejected') &&
    (!isRdOnlyRole(auth.user.value?.roles ?? []) || voucher.value.type === 'expense'),
);

const canApplicantWithdraw = computed(
  () =>
    canCreateVoucherRole(auth.user.value?.roles ?? []) &&
    voucher.value !== null &&
    voucher.value.applicantId === auth.user.value?.id &&
    (voucher.value.status === 'pending_finance' || voucher.value.status === 'pending_boss'),
);

const lastSignatureHint = computed(() => {
  if (!lastSignature.value) return '';
  if (!lastSignature.value.signedAt) return lastSignature.value.voucherNo;
  return `上次签于 ${formatDateTimeShort(lastSignature.value.signedAt)} · ${lastSignature.value.voucherNo}`;
});

const travelNetCents = computed(() =>
  voucher.value ? getTravelNetPayableCents(voucher.value) : null,
);

const isNegativeTravel = computed(() =>
  voucher.value ? isNegativeTravelSettlement(voucher.value) : false,
);

const duplicateCount = computed(() =>
  (voucher.value?.attachments ?? []).filter((a) => a.duplicateWarning).length,
);

function isPdfAttachment(att: AttachmentDTO): boolean {
  return (
    att.mimeType.toLowerCase() === 'application/pdf' ||
    att.originalName.toLowerCase().endsWith('.pdf')
  );
}

function revokeAllAssetUrls(): void {
  if (signatureImgUrl.value) {
    URL.revokeObjectURL(signatureImgUrl.value);
    signatureImgUrl.value = '';
  }
  for (const url of Object.values(thumbUrls.value)) {
    URL.revokeObjectURL(url);
  }
  thumbUrls.value = {};
}

async function loadProtectedAssets(v: VoucherDTO): Promise<void> {
  const seq = ++assetSeq;
  revokeAllAssetUrls();

  if (v.hasBossSignature) {
    try {
      const res = await apiFetchRaw(`/api/vouchers/${encodeURIComponent(v.id)}/signature`);
      const blob = await res.blob();
      if (seq !== assetSeq) return;
      signatureImgUrl.value = URL.createObjectURL(blob);
    } catch {
      // Non-blocking if signature cannot load
    }
  }

  for (const att of v.attachments ?? []) {
    if (isPdfAttachment(att)) continue;
    try {
      const qs = att.hasThumb ? '?thumb=true' : '';
      const res = await apiFetchRaw(`/api/attachments/${encodeURIComponent(att.id)}/file${qs}`);
      const blob = await res.blob();
      if (seq !== assetSeq) return;
      thumbUrls.value = {
        ...thumbUrls.value,
        [att.id]: URL.createObjectURL(blob),
      };
    } catch {
      // Individual thumbnail errors should not block approval flow
    }
  }
}

async function fetchDetail(id: string): Promise<void> {
  if (!id) return;
  const seq = ++loadSeq;
  loading.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  rejectPanelOpen.value = false;
  rejectComment.value = '';

  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(`/api/vouchers/${encodeURIComponent(id)}`);
    if (seq !== loadSeq) return;
    voucher.value = res.voucher;
    void loadProtectedAssets(res.voucher);
  } catch (err) {
    if (seq !== loadSeq) return;
    voucher.value = null;
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '加载单据详情失败';
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

async function loadLastSignature(): Promise<void> {
  if (lastSignatureLoaded) return;
  try {
    const res = await apiFetch<{
      lastSignature: {
        signatureDataUrl: string;
        signedAt: string | null;
        voucherNo: string;
      } | null;
    }>('/api/me/last-signature');
    lastSignature.value = res.lastSignature;
    lastSignatureLoaded = true;
  } catch {
    // Non-blocking: failing to fetch previous signature must not affect hand signing
  }
}

function openSignaturePad(): void {
  signError.value = '';
  signaturePadOpen.value = true;
}

async function handleSignConfirm(signatureDataUrl: string): Promise<void> {
  if (!voucher.value || submitting.value) return;
  submitting.value = true;
  signError.value = '';
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(voucher.value.id)}/boss-sign`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'sign',
          version: voucher.value.version,
          signatureDataUrl,
        }),
      },
    );
    voucher.value = res.voucher;
    lastSignature.value = {
      signatureDataUrl,
      signedAt: res.voucher.bossSignedAt ?? null,
      voucherNo: res.voucher.voucherNo,
    };
    signaturePadOpen.value = false;
    successMsg.value = '签批完成！单据已批准归档。';
    void loadProtectedAssets(res.voucher);
  } catch (err) {
    signError.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '签批提交失败';
  } finally {
    submitting.value = false;
  }
}

async function handleRejectConfirm(): Promise<void> {
  if (!voucher.value || submitting.value) return;
  const comment = rejectComment.value.trim();
  if (!comment) {
    errorMsg.value = '驳回单据必须填写驳回原因';
    return;
  }
  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(voucher.value.id)}/boss-sign`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'reject',
          version: voucher.value.version,
          comment,
        }),
      },
    );
    voucher.value = res.voucher;
    rejectPanelOpen.value = false;
    successMsg.value = '已驳回该单据并通知申请人修改。';
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '驳回提交失败';
  } finally {
    submitting.value = false;
  }
}

async function handleWithdrawVoucher(): Promise<void> {
  if (!voucher.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(voucher.value.id)}/withdraw`,
      {
        method: 'POST',
        body: JSON.stringify({ version: voucher.value.version }),
      },
    );
    voucher.value = res.voucher;
    successMsg.value = '单据已撤回为草稿，可修改后重提或直接作废。';
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '撤回单据失败';
  } finally {
    submitting.value = false;
  }
}

async function handleVoidVoucher(): Promise<void> {
  if (!voucher.value || submitting.value) return;
  submitting.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(
      `/api/vouchers/${encodeURIComponent(voucher.value.id)}/void`,
      {
        method: 'POST',
        body: JSON.stringify({ version: voucher.value.version }),
      },
    );
    voucher.value = res.voucher;
    successMsg.value = `单据 ${res.voucher.voucherNo} 已作废。`;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '作废单据失败';
  } finally {
    submitting.value = false;
  }
}

function openInvoiceDialog(): void {
  const dlg = invoiceDialogRef.value;
  if (!dlg) return;
  if (typeof dlg.showModal === 'function') {
    dlg.showModal();
  } else {
    dlg.setAttribute('open', '');
  }
}

function closeInvoiceDialog(): void {
  const dlg = invoiceDialogRef.value;
  if (!dlg) return;
  if (typeof dlg.close === 'function') {
    dlg.close();
  } else {
    dlg.removeAttribute('open');
  }
}

function paymentTypeLabel(raw: unknown): string {
  if (raw === 'loan' || raw === '员工借款') return '员工借款';
  if (raw === 'vendor_payment' || raw === '对公付款') return '对公付款';
  return String(raw ?? '—');
}

watch(
  voucherId,
  (id) => {
    void fetchDetail(id);
  },
  { immediate: true },
);

watch(
  canBossSign,
  (ok) => {
    if (ok) void loadLastSignature();
  },
  { immediate: true },
);

onUnmounted(() => {
  loadSeq += 1;
  assetSeq += 1;
  revokeAllAssetUrls();
});
</script>

<template>
  <div class="space-y-3" :class="canBossSign ? 'pb-36 md:pb-28' : 'pb-8'">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <RouterLink
        :to="backRoute"
        class="min-h-[44px] md:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-50"
      >
        ← 返回列表
      </RouterLink>
      <div class="flex items-center gap-2">
        <span
          v-if="isFromPush"
          class="px-2 py-0.5 text-[11px] font-medium rounded-sm bg-emerald-50 text-emerald-700 border border-emerald-200"
        >
          推送直达签批
        </span>
        <button
          v-if="canApplicantWithdraw && voucher"
          type="button"
          data-testid="detail-withdraw-voucher-btn"
          :disabled="submitting"
          class="min-h-[44px] md:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-amber-800 bg-white border border-amber-300 hover:bg-amber-50 rounded-sm disabled:opacity-50"
          @click="handleWithdrawVoucher"
        >
          {{ submitting ? '撤回中...' : '撤回为草稿' }}
        </button>
        <button
          v-if="canApplicantEdit && voucher"
          type="button"
          data-testid="detail-void-voucher-btn"
          :disabled="submitting"
          class="min-h-[44px] md:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-sm disabled:opacity-50"
          @click="handleVoidVoucher"
        >
          作废
        </button>
        <RouterLink
          v-if="canApplicantEdit && voucher"
          :to="`/vouchers/${voucher.id}/edit`"
          data-testid="detail-edit-voucher-btn"
          class="min-h-[44px] md:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm"
        >
          {{ voucher.status === 'rejected' ? '去修改并重提' : '编辑草稿' }}
        </RouterLink>
      </div>
    </div>

    <div
      v-if="errorMsg"
      role="alert"
      class="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm"
    >
      {{ errorMsg }}
    </div>

    <div
      v-if="successMsg"
      role="status"
      class="px-3 py-2.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-sm flex flex-wrap items-center justify-between gap-2"
    >
      <span>{{ successMsg }}</span>
      <RouterLink
        v-if="auth.hasRole('boss')"
        to="/boss/pending"
        class="underline font-semibold text-emerald-900"
      >
        返回待签列表
      </RouterLink>
    </div>

    <div v-if="loading && !voucher" class="bg-white border border-surface-border rounded p-8 text-center text-sm text-slate-500">
      正在加载单据详情...
    </div>

    <template v-else-if="voucher">
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div class="lg:col-span-7 space-y-3 min-w-0">
          <!-- High-contrast summary card -->
          <section class="bg-white border border-surface-border rounded p-4 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-sm font-bold text-slate-900">{{ voucher.voucherNo }}</span>
            <span class="px-2 py-0.5 text-xs rounded-sm bg-slate-100 text-slate-700 border border-surface-border">
              {{ VOUCHER_TYPE_FULL_LABELS[voucher.type] }}
            </span>
          </div>
          <span
            class="px-2.5 py-0.5 text-xs font-semibold rounded-sm border"
            :class="VOUCHER_STATUS_BADGE_CLASS[voucher.status]"
          >
            {{ VOUCHER_STATUS_LABELS[voucher.status] }}
          </span>
        </div>

        <div class="space-y-1">
          <h1 class="text-lg font-bold text-slate-900">{{ voucher.title }}</h1>
          <div class="pt-2 flex flex-wrap items-baseline justify-between gap-2">
            <template v-if="voucher.type === 'performance_review'">
              <div data-testid="detail-perf-hero">
                <div class="text-3xl font-extrabold text-brand tabular-nums tracking-tight">
                  {{ String(voucher.formData?.grade || '—') }}级 · {{ voucher.formData?.totalScore ?? '—' }}分
                </div>
                <div class="text-sm font-medium text-slate-700 mt-0.5 flex flex-wrap items-center gap-2">
                  <span>绩效系数 {{ voucher.formData?.performanceCoefficient ?? '—' }}</span>
                  <span v-if="typeof voucher.formData?.suggestedBonusCents === 'number' && voucher.formData.suggestedBonusCents > 0">
                    · 参考奖金 ¥{{ formatCentsToYuan(voucher.formData.suggestedBonusCents) }}
                  </span>
                  <span class="px-1.5 py-0.5 text-[11px] rounded-sm bg-slate-100 text-slate-600 border border-slate-200">
                    审批依据 · 不计支出
                  </span>
                </div>
              </div>
            </template>
            <template v-else-if="voucher.type === 'salary_adjustment'">
              <div data-testid="detail-sal-hero">
                <div class="text-3xl font-extrabold text-brand tabular-nums tracking-tight">
                  {{ formatSignedYuanDelta(Number(voucher.formData?.deltaMonthlyCents ?? 0)) }}/月
                </div>
                <div class="text-sm font-medium text-slate-700 mt-0.5 flex flex-wrap items-center gap-2 tabular-nums">
                  <span>
                    ¥{{ formatCentsToYuan(Number(voucher.formData?.beforeMonthlyCents ?? 0)) }} →
                    ¥{{ formatCentsToYuan(Number(voucher.formData?.afterMonthlyCents ?? 0)) }}
                  </span>
                  <span>· 调幅 {{ formatAdjustmentRatio(voucher.formData?.adjustmentRatioPct) }}</span>
                  <span class="px-1.5 py-0.5 text-[11px] rounded-sm bg-slate-100 text-slate-600 border border-slate-200">
                    审批依据 · 不计支出
                  </span>
                </div>
              </div>
            </template>
            <template v-else>
              <div>
                <div class="text-3xl font-extrabold text-brand tabular-nums tracking-tight">
                  ¥{{ formatCentsToYuan(voucher.totalAmountCents) }}
                </div>
                <div class="text-sm font-medium text-slate-700 mt-0.5">
                  大写：{{ voucher.totalAmountUpper }}
                </div>
              </div>
              <div v-if="voucher.type === 'travel' && travelNetCents !== null" class="text-right">
                <div
                  class="px-3 py-1.5 rounded-sm border text-xs font-semibold"
                  :class="
                    isNegativeTravel
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-brand-light border-sky-200 text-brand'
                  "
                >
                  {{ isNegativeTravel ? '应退回公司：' : '应补付净额：' }}
                  <span class="tabular-nums">¥{{ formatCentsToYuan(Math.abs(travelNetCents)) }}</span>
                </div>
              </div>
            </template>
          </div>
        </div>

        <dl class="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-100 text-xs">
          <div>
            <dt class="text-slate-500">申请人</dt>
            <dd class="font-semibold text-slate-900 mt-0.5">{{ voucher.applicantName || '—' }}</dd>
          </div>
          <div>
            <dt class="text-slate-500">所属部门</dt>
            <dd class="font-medium text-slate-800 mt-0.5">{{ voucher.department }}</dd>
          </div>
          <div>
            <dt class="text-slate-500">发生日期</dt>
            <dd class="font-medium text-slate-800 mt-0.5 tabular-nums">{{ voucher.occurredDate }}</dd>
          </div>
          <div v-if="voucher.type === 'expense' && voucher.formData?.actualClaimant">
            <dt class="text-slate-500">实际报销人</dt>
            <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.actualClaimant) }}</dd>
          </div>
          <template v-if="voucher.type === 'travel'">
            <div v-if="voucher.formData?.actualTraveler">
              <dt class="text-slate-500">实际出差人</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.actualTraveler) }}</dd>
            </div>
            <div v-if="voucher.formData?.destination">
              <dt class="text-slate-500">出差地点</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.destination) }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">预借旅费</dt>
              <dd class="font-medium text-slate-800 mt-0.5 tabular-nums">
                ¥{{ formatCentsToYuan(Number(voucher.formData?.preBorrowedCents ?? 0)) }}
              </dd>
            </div>
          </template>
          <template v-if="voucher.type === 'payment'">
            <div>
              <dt class="text-slate-500">付款性质</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ paymentTypeLabel(voucher.formData?.paymentType) }}</dd>
            </div>
            <div v-if="voucher.formData?.payeeName">
              <dt class="text-slate-500">收款人/单位</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.payeeName) }}</dd>
            </div>
            <div v-if="voucher.formData?.expectedRepayDate">
              <dt class="text-slate-500">预计归还日期</dt>
              <dd class="font-medium text-slate-800 mt-0.5 tabular-nums">{{ String(voucher.formData.expectedRepayDate) }}</dd>
            </div>
          </template>
          <template v-if="voucher.type === 'corporate_transfer'">
            <div v-if="voucher.formData?.payeeName">
              <dt class="text-slate-500">收款单位</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.payeeName) }}</dd>
            </div>
            <div v-if="voucher.formData?.bankName">
              <dt class="text-slate-500">开户银行</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.bankName) }}</dd>
            </div>
            <div v-if="voucher.formData?.bankAccount">
              <dt class="text-slate-500">对公银行账号</dt>
              <dd class="font-medium text-slate-800 mt-0.5 font-mono tabular-nums">{{ String(voucher.formData.bankAccount) }}</dd>
            </div>
            <div v-if="String(voucher.formData?.contractNo ?? '').trim()">
              <dt class="text-slate-500">合同/对账单号</dt>
              <dd class="font-medium text-slate-800 mt-0.5 font-mono">{{ String(voucher.formData?.contractNo).trim() }}</dd>
            </div>
          </template>
          <template v-if="voucher.type === 'payroll'">
            <div>
              <dt class="text-slate-500">计薪月份</dt>
              <dd class="font-medium text-slate-800 mt-0.5 font-mono">
                {{ String(voucher.formData?.payrollMonth || '—') }}
              </dd>
            </div>
            <div>
              <dt class="text-slate-500">发薪人数</dt>
              <dd class="font-medium text-slate-800 mt-0.5 tabular-nums">
                {{ voucher.formData?.headcount ? `${voucher.formData.headcount} 人` : '—' }}
              </dd>
            </div>
            <div>
              <dt class="text-slate-500">发放方式</dt>
              <dd class="font-medium text-slate-800 mt-0.5">
                {{ formatPayrollPaymentMethod(voucher.formData?.paymentMethod) }}
              </dd>
            </div>
            <div v-if="String(voucher.formData?.payDate ?? '').trim()">
              <dt class="text-slate-500">计划发薪日期</dt>
              <dd class="font-medium text-slate-800 mt-0.5 font-mono tabular-nums">
                {{ String(voucher.formData?.payDate).trim() }}
              </dd>
            </div>
            <div v-if="voucher.formData?.handlerName">
              <dt class="text-slate-500">制表/经办人</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData.handlerName) }}</dd>
            </div>
            <div
              v-if="
                (typeof voucher.formData?.grossAmountCents === 'number' && voucher.formData.grossAmountCents > 0) ||
                (typeof voucher.formData?.socialSecurityCents === 'number' && voucher.formData.socialSecurityCents > 0) ||
                (typeof voucher.formData?.taxCents === 'number' && voucher.formData.taxCents > 0) ||
                (typeof voucher.formData?.otherDeductionCents === 'number' && voucher.formData.otherDeductionCents > 0)
              "
              data-testid="detail-payroll-breakdown"
              class="col-span-2 sm:col-span-3 p-2.5 rounded-sm bg-slate-50 border border-surface-border flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700"
            >
              <span v-if="typeof voucher.formData?.grossAmountCents === 'number' && voucher.formData.grossAmountCents > 0">
                应发合计：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(voucher.formData.grossAmountCents) }}</strong>
              </span>
              <span v-if="typeof voucher.formData?.socialSecurityCents === 'number' && voucher.formData.socialSecurityCents > 0">
                社保公积金代扣：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(voucher.formData.socialSecurityCents) }}</strong>
              </span>
              <span v-if="typeof voucher.formData?.taxCents === 'number' && voucher.formData.taxCents > 0">
                个税代扣：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(voucher.formData.taxCents) }}</strong>
              </span>
              <span v-if="typeof voucher.formData?.otherDeductionCents === 'number' && voucher.formData.otherDeductionCents > 0">
                其他扣款：<strong class="tabular-nums text-slate-900">¥{{ formatCentsToYuan(voucher.formData.otherDeductionCents) }}</strong>
              </span>
              <span>
                实发总额：<strong class="tabular-nums text-brand">¥{{ formatCentsToYuan(voucher.totalAmountCents) }}</strong>
              </span>
            </div>
          </template>
          <template v-if="voucher.type === 'performance_review'">
            <div>
              <dt class="text-slate-500">被考核人</dt>
              <dd class="font-semibold text-slate-900 mt-0.5">{{ String(voucher.formData?.employeeName || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">岗位/职级</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.employeePosition || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">考核周期</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ formatPerformanceCycle(voucher.formData?.cycleType) }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">考核期间</dt>
              <dd class="font-medium text-slate-800 mt-0.5 font-mono">{{ String(voucher.formData?.reviewPeriod || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">考核评价人</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.evaluatorName || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">制表/经办人</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.handlerName || voucher.applicantName || '—') }}</dd>
            </div>
            <div v-if="String(voucher.formData?.evaluationSummary ?? '').trim()" class="col-span-2 sm:col-span-3">
              <dt class="text-slate-500">综合评语</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.evaluationSummary).trim() }}</dd>
            </div>
          </template>
          <template v-if="voucher.type === 'salary_adjustment'">
            <div>
              <dt class="text-slate-500">员工姓名</dt>
              <dd class="font-semibold text-slate-900 mt-0.5">{{ String(voucher.formData?.employeeName || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">调薪类型</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ formatSalaryAdjustmentType(voucher.formData?.adjustmentType) }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">生效月份</dt>
              <dd class="font-medium text-slate-800 mt-0.5 font-mono">{{ String(voucher.formData?.effectiveMonth || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">现岗/职级</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.employeePosition || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">调整后岗位/职级</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.newPosition || '—') }}</dd>
            </div>
            <div>
              <dt class="text-slate-500">制表/经办人</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.handlerName || voucher.applicantName || '—') }}</dd>
            </div>
            <div v-if="String(voucher.formData?.adjustmentReason ?? '').trim()" class="col-span-2 sm:col-span-3">
              <dt class="text-slate-500">调薪依据与说明</dt>
              <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.adjustmentReason).trim() }}</dd>
            </div>
          </template>
          <div v-if="String(voucher.formData?.remark ?? '').trim()" class="col-span-2 sm:col-span-3">
            <dt class="text-slate-500">备注</dt>
            <dd class="font-medium text-slate-800 mt-0.5">{{ String(voucher.formData?.remark).trim() }}</dd>
          </div>
        </dl>

        <div
          v-if="voucher.financeReviewerName || voucher.financeRemark"
          class="p-3 rounded-sm bg-slate-50 border border-surface-border text-xs space-y-1"
        >
          <div class="font-semibold text-slate-800">
            财务初审：{{ voucher.financeReviewerName || '财务' }}
            <span v-if="voucher.financeReviewedAt" class="font-normal text-slate-500 ml-1">
              （{{ formatDateTimeShort(voucher.financeReviewedAt) }}）
            </span>
          </div>
          <p class="text-slate-700">{{ voucher.financeRemark || '初审通过，无补充备注' }}</p>
        </div>

        <div
          v-if="voucher.bossRemark"
          class="p-3 rounded-sm text-xs space-y-1"
          :class="voucher.status === 'rejected' ? 'bg-red-50 border border-red-200 text-red-800' : 'bg-slate-50 border border-surface-border text-slate-800'"
        >
          <div class="font-semibold">老板意见</div>
          <p>{{ voucher.bossRemark }}</p>
        </div>

        <div
          v-if="voucher.hasBossSignature && signatureImgUrl"
          class="p-3 rounded-sm bg-emerald-50/50 border border-emerald-200 space-y-2"
        >
          <div class="text-xs font-semibold text-emerald-900">
            老板电子手写签批（{{ voucher.bossSignerName || '老板' }} · {{ formatDateTimeShort(voucher.bossSignedAt) }}）
          </div>
          <img
            :src="signatureImgUrl"
            alt="老板手写签名"
            class="max-h-24 bg-white border border-surface-border rounded-sm p-1.5"
          />
        </div>
      </section>

      <!-- Collapsible Line Items -->
      <details open class="bg-white border border-surface-border rounded p-4">
        <summary class="cursor-pointer text-sm font-semibold text-slate-900 select-none">
          {{
            voucher.type === 'payroll'
              ? '薪资发放明细'
              : voucher.type === 'performance_review'
                ? '考核指标明细'
                : voucher.type === 'salary_adjustment'
                  ? '薪资构成调整明细'
                  : '费用明细'
          }}（{{ voucher.items?.length ?? 0 }} 项）
        </summary>
        <ul class="mt-3 divide-y divide-slate-100">
          <li
            v-for="item in voucher.items ?? []"
            :key="item.id || `${item.category}-${item.description}`"
            class="py-2.5 flex items-start justify-between gap-3 text-xs"
          >
            <div class="space-y-0.5 min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-1.5 py-0.5 rounded-sm bg-slate-100 text-slate-700 font-medium">
                  {{ item.category }}
                </span>
                <span
                  v-if="voucher.type === 'payroll' && item.quantity"
                  class="px-1.5 py-0.5 rounded-sm bg-brand-light text-brand font-medium tabular-nums"
                >
                  {{ item.quantity }} 人
                </span>
                <span
                  v-else-if="voucher.type === 'performance_review'"
                  class="px-1.5 py-0.5 rounded-sm bg-brand-light text-brand font-medium tabular-nums"
                >
                  权重 {{ item.extra?.weightPct ?? item.quantity ?? '—' }}%
                </span>
                <span class="text-slate-500 tabular-nums">{{ item.itemDate }}</span>
              </div>
              <p class="text-slate-900 font-medium">{{ item.description }}</p>
              <p v-if="voucher.type === 'salary_adjustment'" class="text-[11px] text-slate-500 tabular-nums">
                调薪前 ¥{{ formatCentsToYuan(Number(item.extra?.beforeCents ?? 0)) }} →
                调薪后 ¥{{ formatCentsToYuan(Number(item.extra?.afterCents ?? item.amountCents)) }}
              </p>
            </div>
            <span
              v-if="voucher.type === 'performance_review'"
              class="font-bold text-slate-900 tabular-nums shrink-0"
            >
              {{ item.extra?.score ?? '—' }} 分
            </span>
            <span
              v-else-if="voucher.type === 'salary_adjustment'"
              class="font-bold text-brand tabular-nums shrink-0"
            >
              {{
                formatSignedYuanDelta(
                  Number(item.extra?.afterCents ?? item.amountCents) -
                    Number(item.extra?.beforeCents ?? 0),
                )
              }}
            </span>
            <span v-else class="font-bold text-slate-900 tabular-nums shrink-0">
              ¥{{ formatCentsToYuan(item.amountCents) }}
            </span>
          </li>
        </ul>
      </details>
        </div>

        <div class="lg:col-span-5 space-y-3 min-w-0">
      <!-- Attachment Thumbnails -->
      <section class="bg-white border border-surface-border rounded p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-sm font-semibold text-slate-900">
            {{
              voucher.type === 'payroll'
                ? '工资明细表与凭证附件'
                : voucher.type === 'performance_review'
                  ? '考核佐证材料与附件'
                  : voucher.type === 'salary_adjustment'
                    ? '调薪审批依据与附件'
                    : '发票与凭证附件'
            }}（{{ voucher.attachments?.length ?? 0 }}）
          </h2>
          <button
            v-if="(voucher.attachments?.length ?? 0) > 0"
            type="button"
            class="min-h-[44px] md:min-h-0 px-3 py-1 text-xs font-medium text-brand border border-brand rounded-sm hover:bg-brand-light"
            @click="openInvoiceDialog"
          >
            大图缩放 / 查看 PDF
          </button>
        </div>

        <div
          v-if="duplicateCount > 0"
          role="alert"
          class="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-sm"
        >
          提示：包含 {{ duplicateCount }} 个疑似重复发票附件，请注意核对。
        </div>

        <p v-if="(voucher.attachments?.length ?? 0) === 0" class="text-xs text-slate-500">
          未上传附件
        </p>

        <div v-else class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-2 gap-2.5">
          <button
            v-for="att in voucher.attachments"
            :key="att.id"
            type="button"
            class="text-left p-2 rounded-sm border border-surface-border bg-slate-50 hover:border-brand space-y-1.5"
            @click="openInvoiceDialog"
          >
            <img
              v-if="thumbUrls[att.id]"
              :src="thumbUrls[att.id]"
              :alt="att.originalName"
              class="w-full h-24 object-cover rounded-sm border border-slate-200 bg-white"
            />
            <div
              v-else
              class="w-full h-24 flex items-center justify-center rounded-sm border border-slate-200 bg-white text-xs font-semibold text-slate-600"
            >
              {{ isPdfAttachment(att) ? 'PDF 电子发票' : '附件预览' }}
            </div>
            <div class="text-[11px] font-medium text-slate-800 truncate">{{ att.originalName }}</div>
            <div class="text-[10px] text-slate-500 tabular-nums">{{ formatFileSize(att.fileSize) }}</div>
          </button>
        </div>
      </section>

      <!-- Approval Logs -->
      <details v-if="(voucher.approvalLogs?.length ?? 0) > 0" class="bg-white border border-surface-border rounded p-4">
        <summary class="cursor-pointer text-sm font-semibold text-slate-900 select-none">
          审批流转日志（{{ voucher.approvalLogs?.length ?? 0 }}）
        </summary>
        <ul class="mt-3 space-y-2 text-xs">
          <li
            v-for="log in voucher.approvalLogs"
            :key="log.id"
            class="p-2.5 bg-slate-50 border border-slate-100 rounded-sm flex flex-wrap justify-between gap-2"
          >
            <div>
              <span class="font-semibold text-slate-800">{{ log.operatorName || '系统' }}</span>
              <span class="mx-1 text-slate-500">·</span>
              <span class="text-brand font-medium">{{ APPROVAL_ACTION_LABELS[log.action] || log.action }}</span>
              <p v-if="log.comment" class="text-slate-600 mt-0.5">{{ log.comment }}</p>
            </div>
            <span class="text-[11px] text-slate-500 tabular-nums">{{ formatDateTimeShort(log.createdAt) }}</span>
          </li>
        </ul>
      </details>
        </div>
      </div>

      <!-- Boss Reject Panel -->
      <section
        v-if="canBossSign && rejectPanelOpen"
        class="bg-red-50 border border-red-200 rounded p-4 space-y-3"
      >
        <label class="block space-y-1">
          <span class="block text-xs font-semibold text-red-900">填写驳回原因 *</span>
          <textarea
            v-model="rejectComment"
            data-testid="boss-reject-comment"
            rows="2"
            :maxlength="FIELD_MAX_LENGTH.comment"
            placeholder="请说明驳回原因，退回给申请人修改"
            class="w-full px-3 py-2 text-sm border border-red-300 rounded-sm bg-white"
          />
        </label>
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            class="min-h-[44px] px-3 py-1.5 text-xs text-slate-700 bg-white border border-surface-border rounded-sm"
            :disabled="submitting"
            @click="rejectPanelOpen = false"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="boss-reject-confirm-btn"
            class="min-h-[44px] px-4 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-sm disabled:opacity-50"
            :disabled="submitting"
            @click="handleRejectConfirm"
          >
            确认驳回
          </button>
        </div>
      </section>

      <!-- Sticky Bottom Boss Action Bar (3-step flow) -->
      <div
        v-if="canBossSign"
        class="fixed bottom-12 md:bottom-0 inset-x-0 z-20 bg-white/95 backdrop-blur border-t border-surface-border px-3 md:px-5 py-3 safe-bottom-bar"
      >
        <div class="max-w-7xl mx-auto flex items-center justify-between gap-3">
          <div class="hidden md:flex items-center gap-3 min-w-0 text-xs text-slate-600">
            <span class="font-mono font-semibold text-slate-800 shrink-0">{{ voucher.voucherNo }}</span>
            <span class="truncate">{{ voucher.title }}</span>
            <span class="font-bold text-sm text-brand tabular-nums shrink-0">
              ¥{{ formatCentsToYuan(voucher.totalAmountCents) }}
            </span>
          </div>
          <div class="flex items-center gap-3 w-full md:w-auto md:shrink-0">
            <button
              type="button"
              data-testid="boss-reject-toggle-btn"
              class="min-h-[44px] px-5 py-2.5 text-sm font-semibold text-red-700 bg-white border border-red-300 rounded-sm hover:bg-red-50"
              :disabled="submitting"
              @click="rejectPanelOpen = !rejectPanelOpen"
            >
              驳回
            </button>
            <button
              type="button"
              data-testid="boss-open-sign-btn"
              class="min-h-[44px] flex-1 md:flex-none md:min-w-[168px] px-6 py-2.5 text-sm font-bold text-white bg-brand hover:bg-brand-hover rounded-sm shadow-sm"
              :disabled="submitting"
              @click="openSignaturePad"
            >
              立即签字
            </button>
          </div>
        </div>
      </div>

      <!-- Fullscreen Signature Pad -->
      <SignaturePad
        v-model:open="signaturePadOpen"
        :submitting="submitting"
        :error-message="signError"
        :last-signature-data-url="lastSignature?.signatureDataUrl ?? ''"
        :last-signature-hint="lastSignatureHint"
        title="老板手写签批"
        @clear-error="signError = ''"
        @cancel="signError = ''"
        @confirm="handleSignConfirm"
      />

      <!-- Full Attachment Viewer Dialog -->
      <dialog
        ref="invoiceDialogRef"
        aria-labelledby="detail-invoice-dialog-title"
        class="p-0 m-auto rounded border border-surface-border bg-white w-[calc(100%-1rem)] max-w-4xl h-[85dvh] backdrop:bg-slate-900/50"
      >
        <div class="h-full flex flex-col">
          <div class="px-4 py-2.5 border-b border-surface-border bg-slate-50 flex items-center justify-between">
            <h2 id="detail-invoice-dialog-title" class="text-sm font-semibold text-slate-900">
              发票附件核验
            </h2>
            <button
              type="button"
              class="min-h-[44px] px-3 text-xs text-slate-600 border border-surface-border rounded-sm bg-white"
              @click="closeInvoiceDialog"
            >
              关闭
            </button>
          </div>
          <div class="flex-1 min-h-0 overflow-auto p-3">
            <InvoiceViewer :attachments="voucher.attachments ?? []" />
          </div>
        </div>
      </dialog>
    </template>
  </div>
</template>
