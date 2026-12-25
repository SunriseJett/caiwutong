<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import {
  FIELD_MAX_LENGTH,
  MAX_EFFECTIVE_MONTH_YEARS_AHEAD,
  MAX_PAY_DATE_YEARS_AHEAD,
  MAX_REPAY_YEARS_AHEAD,
  MAX_VOUCHER_ATTACHMENTS,
  MAX_VOUCHER_ITEMS,
  MIN_ALLOWED_DATE,
  PERFORMANCE_GRADE_COEFFICIENTS,
  addYearsClamped,
  calculateInclusiveDays,
  canCreateVoucherRole,
  centsToChineseUpper,
  computeSalaryAdjustmentRatioPct,
  computeTravelNetPayable,
  computeWeightedPerformanceScore,
  formatCentsToYuan,
  getTodayDateString,
  isPayrollFamilyType,
  isRdOnlyRole,
  isValidCalendarDate,
  normalizeBankAccount,
  normalizeNonNegativeYuanOnBlur,
  parseStrictNonNegativeYuanToCents,
  sanitizeBankAccountInput,
  sanitizeCoefficientInput,
  sanitizeIntegerInput,
  sanitizeNonNegativeYuanInput,
  sanitizeScoreInput,
  sanitizeTravelDaysInput,
  validateAttachmentFileMeta,
  validateBankAccount,
  validateDateRange,
  validateEffectiveMonth,
  validateExpectedRepayDate,
  validateHistoricalDate,
  validatePayrollHeadcount,
  validatePayrollMonth,
  validatePayrollPayDate,
  validatePerformanceCoefficient,
  validatePerformanceScore,
  validatePerformanceWeight,
  validateTravelDays,
  type AttachmentDTO,
  type PerformanceCycleType,
  type PerformanceGrade,
  type SalaryAdjustmentType,
  type VoucherDTO,
  type VoucherItemDTO,
  type VoucherStatus,
  type VoucherType,
} from '@caiwutong/shared';
import { ApiError, apiFetch, isNativeApp } from '../lib/api';
import DatePicker from '../components/DatePicker.vue';
import { useAuthStore } from '../lib/auth-store';
import { compressInvoiceImage, isPdfFile } from '../lib/image-compress';
import {
  DATE_RANGE_PRESETS,
  VOUCHER_STATUS_BADGE_CLASS,
  VOUCHER_STATUS_LABELS,
  VOUCHER_TYPE_LABELS,
  buildVoucherQueryString,
  formatAdjustmentRatio,
  formatDateTimeShort,
  formatFileSize,
  formatSignedYuanDelta,
  formatVoucherAmountCell,
  resolveDateRangePreset,
  type DateRangePreset,
  type VoucherListResponse,
} from '../lib/voucher-format';
import PaginationBar from '../components/PaginationBar.vue';

interface DraftItemRow {
  localId: string;
  category: string;
  description: string;
  itemDate: string;
  quantity: string;
  amountYuan: string;
  weightPct: string;
  score: string;
  beforeYuan: string;
  afterYuan: string;
}

interface QueuedAttachment {
  localId: string;
  filename: string;
  isPdf: boolean;
  originalSize: number;
  compressedSize: number;
  fullBlob: Blob;
  thumbBlob?: Blob;
  previewUrl?: string;
}

const DEPARTMENT_OPTIONS = ['综合部', '行政部', '财务部', '研发部'] as const;

const PAYROLL_SUBMODULE_TABS: Array<{ key: VoucherType; label: string }> = [
  { key: 'payroll', label: '月度工资单' },
  { key: 'performance_review', label: '绩效考核' },
  { key: 'salary_adjustment', label: '薪资调整' },
];

const DEFAULT_CATEGORIES: Record<VoucherType, string[]> = {
  expense: ['办公费', '招待费', '邮电通讯费', '水电物业费', '其他费用'],
  travel: ['交通费', '住宿费', '出差补贴', '餐饮费', '其他差旅费'],
  payment: ['员工借款', '采购货款', '服务外包费', '租金/押金', '其他付款'],
  corporate_transfer: ['采购货款', '服务外包费', '房租物业费', '广告推广费', '其他对公款项'],
  payroll: ['月度工资', '基本工资', '绩效奖金', '津贴补贴', '加班费'],
  performance_review: ['核心业绩', '项目交付', '工作质量', '团队协作', '行为规范'],
  salary_adjustment: ['基本工资', '岗位工资', '绩效基数', '交通餐饮补贴', '管理津贴'],
};

function getSuggestedReviewPeriod(cycle: PerformanceCycleType, today: string): string {
  const year = today.slice(0, 4);
  const month = Number(today.slice(5, 7)) || 1;
  if (cycle === 'monthly') return today.slice(0, 7);
  if (cycle === 'quarterly') return `${year}-Q${Math.ceil(month / 3)}`;
  if (cycle === 'semi_annual') return `${year}-${month <= 6 ? 'H1' : 'H2'}`;
  return year;
}

function getNextMonthParts(today: string): { year: string; month: string } {
  const y = Number(today.slice(0, 4)) || 2026;
  const m = Number(today.slice(5, 7)) || 1;
  if (m === 12) {
    return { year: String(y + 1), month: '01' };
  }
  return { year: String(y), month: String(m + 1).padStart(2, '0') };
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const todayDate = ref(getTodayDateString());
const minDate = MIN_ALLOWED_DATE;

let rowCounter = 0;
function nextLocalId(prefix: string): string {
  rowCounter += 1;
  return `${prefix}-${rowCounter}`;
}

function createEmptyItem(type: VoucherType, defaultWeight = '100'): DraftItemRow {
  return {
    localId: nextLocalId('item'),
    category: DEFAULT_CATEGORIES[type][0] ?? '费用',
    description: '',
    itemDate: getTodayDateString(),
    quantity: type === 'payroll' ? '' : '1',
    amountYuan: '',
    weightPct: type === 'performance_review' ? defaultWeight : '',
    score: '',
    beforeYuan: '',
    afterYuan: '',
  };
}

const activeType = ref<VoucherType>('expense');
const editingId = ref<string | null>(null);
const editingVersion = ref<number | null>(null);
const editingVoucherNo = ref('');
const editingStatus = ref<VoucherStatus | null>(null);
const editingRejectReason = ref('');

const routeEditId = computed(() => {
  if (typeof route.params.id === 'string' && route.params.id.trim()) {
    return route.params.id.trim();
  }
  if (typeof route.query.edit === 'string' && route.query.edit.trim()) {
    return route.query.edit.trim();
  }
  return '';
});

const isEditPage = computed(
  () => route.name === 'voucher-edit' || Boolean(routeEditId.value),
);

const activeView = ref<'form' | 'records'>(
  route.query.tab === 'records' && !isEditPage.value ? 'records' : 'form',
);

const isRdOnly = computed(() => isRdOnlyRole(auth.user.value?.roles ?? []));
const visibleTopVoucherTypes = computed<VoucherType[]>(() =>
  isRdOnly.value
    ? ['expense']
    : ['expense', 'travel', 'payment', 'corporate_transfer', 'payroll'],
);

function getDefaultDepartment(): string {
  if (auth.hasRole('finance')) return '财务部';
  if (isRdOnly.value) return '研发部';
  return DEPARTMENT_OPTIONS[0];
}

const title = ref('');
const department = ref<string>(getDefaultDepartment());
const departmentOptions = computed<string[]>(() => {
  const current = department.value.trim();
  if (current && !(DEPARTMENT_OPTIONS as readonly string[]).includes(current)) {
    return [current, ...DEPARTMENT_OPTIONS];
  }
  return [...DEPARTMENT_OPTIONS];
});
const occurredDate = ref(getTodayDateString());

// Expense specific
const actualClaimant = ref(auth.user.value?.realName ?? '');
const expenseRemark = ref('');

// Travel specific
const actualTraveler = ref(auth.user.value?.realName ?? '');
const destination = ref('');
const startDate = ref(getTodayDateString());
const endDate = ref(getTodayDateString());
const travelDays = ref('1');
const travelReason = ref('');
const relatedLoanVoucherId = ref('');
const preBorrowedYuan = ref('0.00');
const travelRemark = ref('');

// Payment specific
const paymentType = ref<'员工借款' | '对公付款'>('员工借款');
const payeeName = ref('');
const paymentMethod = ref<'bank_transfer' | 'online_banking' | 'cash'>('online_banking');
const hasLegacyBankTransferMethod = ref(false);
const bankName = ref('');
const bankAccount = ref('');
const expectedRepayDate = ref('');
const paymentRemark = ref('');

// Corporate transfer specific
const transferPayeeName = ref('');
const transferBankName = ref('');
const transferBankAccount = ref('');
const transferContractNo = ref('');
const transferRemark = ref('');

// Payroll specific
const payrollYear = ref(todayDate.value.slice(0, 4));
const payrollMonthNum = ref(todayDate.value.slice(5, 7));
const payrollMonth = computed(() => `${payrollYear.value}-${payrollMonthNum.value}`);
const payrollHeadcount = ref('');
const payrollPaymentMethod = ref<'bank_transfer' | 'online_banking' | 'cash'>('bank_transfer');
const payrollPayDate = ref('');
const payrollGrossYuan = ref('');
const payrollSocialSecurityYuan = ref('');
const payrollTaxYuan = ref('');
const payrollOtherDeductionYuan = ref('');
const payrollHandlerName = ref(auth.user.value?.realName ?? '');
const payrollRemark = ref('');

// Performance review specific
const perfEmployeeName = ref('');
const perfPosition = ref('');
const perfCycleType = ref<PerformanceCycleType>('quarterly');
const perfReviewPeriod = ref(getSuggestedReviewPeriod('quarterly', todayDate.value));
const perfPeriodTouched = ref(false);
const perfGrade = ref<PerformanceGrade>('B');
const perfCoefficient = ref('1');
const perfSuggestedBonusYuan = ref('');
const perfEvaluatorName = ref('');
const perfEvaluationSummary = ref('');
const perfHandlerName = ref(auth.user.value?.realName ?? '');
const perfRemark = ref('');

// Salary adjustment specific
const initialNextMonth = getNextMonthParts(todayDate.value);
const salEmployeeName = ref('');
const salPosition = ref('');
const salNewPosition = ref('');
const salAdjustmentType = ref<SalaryAdjustmentType>('promotion');
const salEffectiveYear = ref(initialNextMonth.year);
const salEffectiveMonthNum = ref(initialNextMonth.month);
const salEffectiveMonth = computed(() => `${salEffectiveYear.value}-${salEffectiveMonthNum.value}`);
const salAdjustmentReason = ref('');
const salHandlerName = ref(auth.user.value?.realName ?? '');
const salRemark = ref('');

const items = ref<DraftItemRow[]>([createEmptyItem('expense')]);
const uploadedAttachments = ref<AttachmentDTO[]>([]);
const queuedAttachments = ref<QueuedAttachment[]>([]);
const paidLoanVouchers = ref<VoucherDTO[]>([]);
const myVouchers = ref<VoucherDTO[]>([]);
const myTotal = ref(0);
const myAllTotal = ref(0);
const myPage = ref(1);
const myPageSize = ref(20);
const loadingMyVouchers = ref(false);
const myFilterStatus = ref<VoucherStatus | ''>('');
const myFilterType = ref<VoucherType | ''>('');
const myFilterQuery = ref('');
const myFromDate = ref('');
const myToDate = ref('');
let myFetchSeq = 0;

const hasActiveMyFilters = computed(() =>
  Boolean(
    myFilterStatus.value ||
      myFilterType.value ||
      myFilterQuery.value.trim() ||
      myFromDate.value ||
      myToDate.value,
  ),
);
const myFromDateMax = computed(() =>
  isValidCalendarDate(myToDate.value) && myToDate.value <= todayDate.value
    ? myToDate.value
    : todayDate.value,
);
const myToDateMin = computed(() =>
  isValidCalendarDate(myFromDate.value) && myFromDate.value >= MIN_ALLOWED_DATE
    ? myFromDate.value
    : MIN_ALLOWED_DATE,
);

const loadingInit = ref(false);
const compressing = ref(false);
const submitting = ref(false);
const withdrawingId = ref<string | null>(null);
const errorMsg = ref('');
const successMsg = ref('');
const duplicateWarning = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

const maxRepayDate = computed(() => addYearsClamped(todayDate.value, MAX_REPAY_YEARS_AHEAD));
const repayMinDate = computed(() =>
  isValidCalendarDate(occurredDate.value) && occurredDate.value >= MIN_ALLOWED_DATE
    ? occurredDate.value
    : MIN_ALLOWED_DATE,
);
const travelStartMaxDate = computed(() =>
  isValidCalendarDate(endDate.value) && endDate.value <= todayDate.value
    ? endDate.value
    : todayDate.value,
);
const travelEndMinDate = computed(() =>
  isValidCalendarDate(startDate.value) && startDate.value >= MIN_ALLOWED_DATE
    ? startDate.value
    : MIN_ALLOWED_DATE,
);
const maxPayrollPayDate = computed(() => addYearsClamped(todayDate.value, MAX_PAY_DATE_YEARS_AHEAD));
const payrollYearOptions = computed<string[]>(() => {
  const maxYear = Number(todayDate.value.slice(0, 4)) || 2026;
  const minYear = Number(MIN_ALLOWED_DATE.slice(0, 4)) || 2018;
  const list: string[] = [];
  for (let y = maxYear; y >= minYear; y -= 1) {
    list.push(String(y));
  }
  return list;
});
const payrollMonthOptions = computed<Array<{ value: string; label: string; disabled: boolean }>>(() => {
  const curYear = todayDate.value.slice(0, 4);
  const curMonth = todayDate.value.slice(5, 7);
  return Array.from({ length: 12 }, (_, idx) => {
    const value = String(idx + 1).padStart(2, '0');
    return {
      value,
      label: `${idx + 1}月`,
      disabled: payrollYear.value === curYear && value > curMonth,
    };
  });
});
const maxEffectiveMonth = computed(() =>
  addYearsClamped(todayDate.value, MAX_EFFECTIVE_MONTH_YEARS_AHEAD).slice(0, 7),
);
const salEffectiveYearOptions = computed<string[]>(() => {
  const maxYear = Number(maxEffectiveMonth.value.slice(0, 4)) || 2027;
  const minYear = Number(MIN_ALLOWED_DATE.slice(0, 4)) || 2018;
  const list: string[] = [];
  for (let y = maxYear; y >= minYear; y -= 1) {
    list.push(String(y));
  }
  return list;
});
const salEffectiveMonthOptions = computed<Array<{ value: string; label: string; disabled: boolean }>>(() => {
  const maxYear = maxEffectiveMonth.value.slice(0, 4);
  const maxMonth = maxEffectiveMonth.value.slice(5, 7);
  return Array.from({ length: 12 }, (_, idx) => {
    const value = String(idx + 1).padStart(2, '0');
    return {
      value,
      label: `${idx + 1}月`,
      disabled: salEffectiveYear.value === maxYear && value > maxMonth,
    };
  });
});

function refreshTodayDate(): void {
  todayDate.value = getTodayDateString();
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    refreshTodayDate();
  }
}

function handleMoneyKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  const key = event.key;
  if (key.length > 1) {
    return;
  }
  if (!/^[0-9０-９.。,，]$/.test(key)) {
    event.preventDefault();
  }
}

function handleItemAmountInput(row: DraftItemRow, event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeNonNegativeYuanInput(input.value);
  row.amountYuan = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleItemAmountBlur(row: DraftItemRow): void {
  row.amountYuan = normalizeNonNegativeYuanOnBlur(row.amountYuan);
}

function handlePreBorrowedInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeNonNegativeYuanInput(input.value);
  preBorrowedYuan.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handlePreBorrowedBlur(): void {
  preBorrowedYuan.value = normalizeNonNegativeYuanOnBlur(preBorrowedYuan.value, {
    defaultEmpty: '0.00',
  });
}

function handleTravelDaysKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  const key = event.key;
  if (key.length > 1) return;
  if (!/^[0-9０-９.。]$/.test(key)) {
    event.preventDefault();
  }
}

function handleTravelDaysInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeTravelDaysInput(input.value);
  travelDays.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleBankAccountKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  const key = event.key;
  if (key.length > 1) return;
  if (!/^[0-9０-９ ]$/.test(key)) {
    event.preventDefault();
  }
}

function handleBankAccountInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeBankAccountInput(input.value);
  bankAccount.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleBankAccountBlur(): void {
  bankAccount.value = sanitizeBankAccountInput(bankAccount.value).trim();
}

function handleTransferBankAccountInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeBankAccountInput(input.value);
  transferBankAccount.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleTransferBankAccountBlur(): void {
  transferBankAccount.value = sanitizeBankAccountInput(transferBankAccount.value).trim();
}

function handleIntegerKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  const key = event.key;
  if (key.length > 1) return;
  if (!/^[0-9０-９]$/.test(key)) {
    event.preventDefault();
  }
}

function handlePayrollHeadcountInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeIntegerInput(input.value, 4);
  payrollHeadcount.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleItemQuantityInput(row: DraftItemRow, event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeIntegerInput(input.value, 4);
  row.quantity = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

type PayrollMoneyField = 'gross' | 'social' | 'tax' | 'otherDeduction';

function getPayrollMoneyRef(field: PayrollMoneyField) {
  if (field === 'gross') return payrollGrossYuan;
  if (field === 'social') return payrollSocialSecurityYuan;
  if (field === 'tax') return payrollTaxYuan;
  return payrollOtherDeductionYuan;
}

function handlePayrollMoneyInput(field: PayrollMoneyField, event: Event): void {
  const targetRef = getPayrollMoneyRef(field);
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeNonNegativeYuanInput(input.value);
  targetRef.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handlePayrollMoneyBlur(field: PayrollMoneyField): void {
  const targetRef = getPayrollMoneyRef(field);
  const trimmed = targetRef.value.trim();
  if (!trimmed) {
    targetRef.value = '';
    return;
  }
  targetRef.value = normalizeNonNegativeYuanOnBlur(trimmed);
}

function handlePerfBonusInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeNonNegativeYuanInput(input.value);
  perfSuggestedBonusYuan.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handlePerfBonusBlur(): void {
  const trimmed = perfSuggestedBonusYuan.value.trim();
  perfSuggestedBonusYuan.value = trimmed ? normalizeNonNegativeYuanOnBlur(trimmed) : '';
}

function handleDecimalKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  const key = event.key;
  if (key.length > 1) return;
  if (!/^[0-9０-９.。]$/.test(key)) {
    event.preventDefault();
  }
}

function handlePerfCoeffInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeCoefficientInput(input.value);
  perfCoefficient.value = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleItemWeightInput(row: DraftItemRow, event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeIntegerInput(input.value, 3);
  row.weightPct = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleItemScoreInput(row: DraftItemRow, event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeScoreInput(input.value);
  row.score = sanitized;
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleSalItemMoneyInput(row: DraftItemRow, field: 'before' | 'after', event: Event): void {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeNonNegativeYuanInput(input.value);
  if (field === 'before') {
    row.beforeYuan = sanitized;
  } else {
    row.afterYuan = sanitized;
  }
  if (input.value !== sanitized) {
    input.value = sanitized;
  }
}

function handleSalItemMoneyBlur(row: DraftItemRow, field: 'before' | 'after'): void {
  if (field === 'before') {
    const trimmed = row.beforeYuan.trim();
    row.beforeYuan = trimmed ? normalizeNonNegativeYuanOnBlur(trimmed) : '';
  } else {
    const trimmed = row.afterYuan.trim();
    row.afterYuan = trimmed ? normalizeNonNegativeYuanOnBlur(trimmed) : '';
  }
}

function getSalRowCents(row: DraftItemRow): { beforeCents: number; afterCents: number; deltaCents: number } {
  const parseOpt = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    const parsed = parseStrictNonNegativeYuanToCents(trimmed, { allowZero: true });
    return parsed.error === null ? parsed.cents : 0;
  };
  const beforeCents = parseOpt(row.beforeYuan);
  const afterCents = parseOpt(row.afterYuan);
  return { beforeCents, afterCents, deltaCents: afterCents - beforeCents };
}

let hydratingForm = false;
watch(
  [payrollYear, todayDate],
  ([year, today]) => {
    if (hydratingForm) return;
    const curYear = today.slice(0, 4);
    const curMonth = today.slice(5, 7);
    if (year === curYear && payrollMonthNum.value > curMonth) {
      payrollMonthNum.value = curMonth;
    }
  },
  { flush: 'sync' },
);
watch(
  [salEffectiveYear, maxEffectiveMonth],
  ([year, maxM]) => {
    if (hydratingForm) return;
    const maxY = maxM.slice(0, 4);
    const maxMm = maxM.slice(5, 7);
    if (year === maxY && salEffectiveMonthNum.value > maxMm) {
      salEffectiveMonthNum.value = maxMm;
    }
  },
  { flush: 'sync' },
);
watch(
  perfCycleType,
  (cycle) => {
    if (hydratingForm || perfPeriodTouched.value) return;
    perfReviewPeriod.value = getSuggestedReviewPeriod(cycle, todayDate.value);
  },
  { flush: 'sync' },
);
watch(
  perfGrade,
  (grade) => {
    if (hydratingForm) return;
    perfCoefficient.value = String(PERFORMANCE_GRADE_COEFFICIENTS[grade]);
  },
  { flush: 'sync' },
);
watch(
  [startDate, endDate],
  ([nextStart, nextEnd]) => {
    if (hydratingForm) return;
    const calc = calculateInclusiveDays(nextStart, nextEnd);
    if (calc !== null) {
      travelDays.value = String(calc);
    }
  },
  { flush: 'sync' },
);

const safeItemParseResults = computed(() =>
  items.value.map((row) => {
    const parsed = parseStrictNonNegativeYuanToCents(row.amountYuan, { allowZero: false });
    return { valid: parsed.error === null, cents: parsed.error === null ? parsed.cents : 0 };
  }),
);

const totalAmountCents = computed(() =>
  safeItemParseResults.value.reduce((sum, r) => sum + r.cents, 0),
);

const totalAmountFormatted = computed(() => formatCentsToYuan(totalAmountCents.value));
const totalAmountUpper = computed(() => centsToChineseUpper(totalAmountCents.value));

const preBorrowedCents = computed(() => {
  const parsed = parseStrictNonNegativeYuanToCents(preBorrowedYuan.value, { allowZero: true });
  return parsed.error === null ? parsed.cents : 0;
});

const travelNetPayableCents = computed(() =>
  computeTravelNetPayable(totalAmountCents.value, preBorrowedCents.value),
);

const isNegativeTravelNet = computed(() => travelNetPayableCents.value < 0);

function parseOptionalPayrollCents(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const parsed = parseStrictNonNegativeYuanToCents(trimmed, { allowZero: true });
  return parsed.error === null ? parsed.cents : 0;
}

const hasPayrollGross = computed(() => payrollGrossYuan.value.trim().length > 0);
const payrollGrossCents = computed(() => parseOptionalPayrollCents(payrollGrossYuan.value));
const payrollSocialSecurityCents = computed(() =>
  parseOptionalPayrollCents(payrollSocialSecurityYuan.value),
);
const payrollTaxCents = computed(() => parseOptionalPayrollCents(payrollTaxYuan.value));
const payrollOtherDeductionCents = computed(() =>
  parseOptionalPayrollCents(payrollOtherDeductionYuan.value),
);
const payrollCalculatedNetCents = computed(
  () =>
    payrollGrossCents.value -
    payrollSocialSecurityCents.value -
    payrollTaxCents.value -
    payrollOtherDeductionCents.value,
);
const payrollNetDiffCents = computed(
  () => totalAmountCents.value - payrollCalculatedNetCents.value,
);

const perfWeightSum = computed(() =>
  items.value.reduce((sum, row) => {
    const trimmed = row.weightPct.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return sum;
    return sum + Number.parseInt(trimmed, 10);
  }, 0),
);

const perfTotalScorePreview = computed(() => {
  const entries = items.value
    .map((row) => {
      const wCheck = validatePerformanceWeight(row.weightPct);
      const sCheck = validatePerformanceScore(row.score);
      if (wCheck.error || sCheck.error) return null;
      return { weightPct: wCheck.weight, score: sCheck.score };
    })
    .filter((entry): entry is { weightPct: number; score: number } => entry !== null);
  if (entries.length === 0) return 0;
  return computeWeightedPerformanceScore(entries);
});

const perfBonusCentsPreview = computed(() => parseOptionalPayrollCents(perfSuggestedBonusYuan.value));

const salBeforeTotalCents = computed(() =>
  items.value.reduce((sum, row) => sum + getSalRowCents(row).beforeCents, 0),
);
const salAfterTotalCents = computed(() =>
  items.value.reduce((sum, row) => sum + getSalRowCents(row).afterCents, 0),
);
const salDeltaTotalCents = computed(() => salAfterTotalCents.value - salBeforeTotalCents.value);
const salRatioPctPreview = computed(() =>
  computeSalaryAdjustmentRatioPct(salBeforeTotalCents.value, salAfterTotalCents.value),
);

const isLoanPayment = computed(
  () => paymentType.value === '员工借款',
);

const isVendorPayment = computed(
  () => paymentType.value === '对公付款',
);

const requiresBankInfo = computed(
  () => paymentMethod.value === 'bank_transfer' || paymentMethod.value === 'online_banking',
);

function clearQueuedAttachments(): void {
  for (const item of queuedAttachments.value) {
    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
  queuedAttachments.value = [];
}

function switchType(nextType: VoucherType): void {
  if (editingId.value) return;
  if (isRdOnly.value && nextType !== 'expense') return;
  activeView.value = 'form';
  activeType.value = nextType;
  if (route.name === 'voucher-new' && route.query.tab === 'records') {
    const nextQuery = { ...route.query };
    delete nextQuery.tab;
    void router.replace({ path: '/vouchers/new', query: nextQuery });
  }
  const defaultCat = DEFAULT_CATEGORIES[nextType][0] ?? '费用';
  for (const row of items.value) {
    if (!DEFAULT_CATEGORIES[nextType].includes(row.category)) {
      row.category = defaultCat;
    }
  }
  if (nextType === 'travel' && !actualTraveler.value.trim()) {
    actualTraveler.value = auth.user.value?.realName ?? '';
  }
  if (nextType === 'expense' && !actualClaimant.value.trim()) {
    actualClaimant.value = auth.user.value?.realName ?? '';
  }
  if (nextType === 'payroll' && !payrollHandlerName.value.trim()) {
    payrollHandlerName.value = auth.user.value?.realName ?? '';
  }
  if (nextType === 'performance_review' && !perfHandlerName.value.trim()) {
    perfHandlerName.value = auth.user.value?.realName ?? '';
  }
  if (nextType === 'salary_adjustment' && !salHandlerName.value.trim()) {
    salHandlerName.value = auth.user.value?.realName ?? '';
  }
  if (items.value.length === 1 && !items.value[0]!.description.trim() && !items.value[0]!.amountYuan.trim()) {
    if (nextType === 'payroll' && items.value[0]!.quantity === '1') {
      items.value[0]!.quantity = '';
    } else if (nextType !== 'payroll' && nextType !== 'performance_review' && items.value[0]!.quantity === '') {
      items.value[0]!.quantity = '1';
    }
    if (nextType === 'performance_review' && !items.value[0]!.weightPct.trim()) {
      items.value[0]!.weightPct = '100';
    }
  }
}

function switchToRecords(): void {
  if (editingId.value || isEditPage.value) return;
  errorMsg.value = '';
  successMsg.value = '';
  activeView.value = 'records';
  if (route.name === 'voucher-new' && route.query.tab !== 'records') {
    void router.replace({ path: '/vouchers/new', query: { ...route.query, tab: 'records' } });
  }
  void loadMyVouchers();
}

function addItemRow(): void {
  if (items.value.length >= MAX_VOUCHER_ITEMS) {
    errorMsg.value = `单张单据最多添加 ${MAX_VOUCHER_ITEMS} 条明细`;
    return;
  }
  if (activeType.value === 'performance_review') {
    const remaining = Math.max(0, 100 - perfWeightSum.value);
    items.value.push(createEmptyItem(activeType.value, remaining > 0 ? String(remaining) : ''));
    return;
  }
  items.value.push(createEmptyItem(activeType.value));
}

function removeItemRow(index: number): void {
  if (items.value.length <= 1) return;
  items.value.splice(index, 1);
}

function handleLoanSelectionChange(): void {
  const selected = paidLoanVouchers.value.find((v) => v.id === relatedLoanVoucherId.value);
  if (selected) {
    const yuan = Math.floor(selected.totalAmountCents / 100);
    const fen = String(selected.totalAmountCents % 100).padStart(2, '0');
    preBorrowedYuan.value = `${yuan}.${fen}`;
  }
}

async function loadPaidLoanVouchers(): Promise<void> {
  const requestUserId = auth.user.value?.id;
  try {
    const res = await apiFetch<VoucherListResponse>(
      '/api/vouchers?type=payment&status=approved&mine=true&page=1&pageSize=100',
    );
    if (auth.user.value?.id !== requestUserId) return;
    paidLoanVouchers.value = res.items.filter((v) => {
      const pt = v.formData?.['paymentType'];
      return pt === 'loan' || pt === '员工借款' || pt === undefined;
    });
  } catch {
    // Non-blocking lookup
  }
}

function validateMyFilterDates(): boolean {
  const today = getTodayDateString();
  todayDate.value = today;

  const fromTrimmed = myFromDate.value.trim();
  const toTrimmed = myToDate.value.trim();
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

async function loadMyVouchers(options: { resetPage?: boolean } = {}): Promise<void> {
  if (!validateMyFilterDates()) {
    return;
  }
  if (options.resetPage) {
    myPage.value = 1;
  }
  const requestUserId = auth.user.value?.id;
  const seq = ++myFetchSeq;
  loadingMyVouchers.value = true;
  if (activeView.value === 'records') {
    errorMsg.value = '';
  }
  try {
    const qs = buildVoucherQueryString({
      status: myFilterStatus.value,
      type: myFilterType.value,
      q: myFilterQuery.value,
      fromDate: myFromDate.value,
      toDate: myToDate.value,
      page: myPage.value,
      pageSize: myPageSize.value,
    });
    const res = await apiFetch<VoucherListResponse>(
      `/api/vouchers?mine=true${qs ? `&${qs}` : ''}`,
    );
    if (seq !== myFetchSeq || auth.user.value?.id !== requestUserId) return;
    const itemsList = Array.isArray(res?.items) ? res.items : [];
    const totalCount = typeof res?.total === 'number' ? res.total : itemsList.length;
    if (totalCount > 0 && itemsList.length === 0 && myPage.value > 1) {
      myPage.value = Math.max(1, Math.ceil(totalCount / myPageSize.value));
      void loadMyVouchers();
      return;
    }
    myVouchers.value = itemsList;
    myTotal.value = totalCount;
    if (!hasActiveMyFilters.value) {
      myAllTotal.value = totalCount;
    }
  } catch (err) {
    if (seq !== myFetchSeq || auth.user.value?.id !== requestUserId) return;
    if (activeView.value === 'records') {
      errorMsg.value =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : '获取个人单据记录失败';
    }
  } finally {
    if (seq === myFetchSeq && auth.user.value?.id === requestUserId) {
      loadingMyVouchers.value = false;
    }
  }
}

function applyMyDatePreset(preset: DateRangePreset): void {
  const today = getTodayDateString();
  todayDate.value = today;
  const range = resolveDateRangePreset(preset, today);
  myFromDate.value = range.fromDate;
  myToDate.value = range.toDate;
  void loadMyVouchers({ resetPage: true });
}

function resetMyFilters(): void {
  myFilterStatus.value = '';
  myFilterType.value = '';
  myFilterQuery.value = '';
  myFromDate.value = '';
  myToDate.value = '';
  errorMsg.value = '';
  void loadMyVouchers({ resetPage: true });
}

function handleMyPageChange(nextPage: number): void {
  myPage.value = nextPage;
  void loadMyVouchers();
}

function handleMyPageSizeChange(nextSize: number): void {
  myPageSize.value = nextSize;
  myPage.value = 1;
  void loadMyVouchers();
}

function populateFromVoucher(v: VoucherDTO): void {
  hydratingForm = true;
  try {
    editingId.value = v.id;
    editingVersion.value = v.version;
    editingVoucherNo.value = v.voucherNo;
    editingStatus.value = v.status;
    editingRejectReason.value = (v.bossRemark || v.financeRemark || '').trim();
    activeView.value = 'form';
    activeType.value = v.type;
    title.value = v.title;
    department.value = v.department;
    occurredDate.value = v.occurredDate;

    const fd = v.formData ?? {};
    if (v.type === 'expense') {
      actualClaimant.value = String(fd['actualClaimant'] ?? v.applicantName ?? '');
      expenseRemark.value = String(fd['remark'] ?? '');
    } else if (v.type === 'travel') {
      actualTraveler.value = String(fd['actualTraveler'] ?? v.applicantName ?? '');
      destination.value = String(fd['destination'] ?? '');
      startDate.value = String(fd['startDate'] ?? v.occurredDate);
      endDate.value = String(fd['endDate'] ?? v.occurredDate);
      travelDays.value = fd['days'] !== undefined ? String(fd['days']) : '1';
      travelReason.value = String(fd['reason'] ?? '');
      relatedLoanVoucherId.value = String(fd['relatedLoanVoucherId'] ?? '');
      const preCents = typeof fd['preBorrowedCents'] === 'number' ? fd['preBorrowedCents'] : 0;
      preBorrowedYuan.value = `${Math.floor(preCents / 100)}.${String(preCents % 100).padStart(2, '0')}`;
      travelRemark.value = String(fd['remark'] ?? '');
    } else if (v.type === 'payment') {
      const rawPt = fd['paymentType'];
      paymentType.value = rawPt === 'vendor_payment' || rawPt === '对公付款' ? '对公付款' : '员工借款';
      payeeName.value = String(fd['payeeName'] ?? '');
      const rawPm = fd['paymentMethod'];
      if (rawPm === 'bank_transfer') {
        hasLegacyBankTransferMethod.value = true;
        paymentMethod.value = 'bank_transfer';
      } else {
        hasLegacyBankTransferMethod.value = false;
        paymentMethod.value = rawPm === 'cash' ? 'cash' : 'online_banking';
      }
      bankName.value = String(fd['bankName'] ?? '');
      bankAccount.value = String(fd['bankAccount'] ?? '');
      expectedRepayDate.value = String(fd['expectedRepayDate'] ?? '');
      paymentRemark.value = String(fd['remark'] ?? '');
    } else if (v.type === 'corporate_transfer') {
      transferPayeeName.value = String(fd['payeeName'] ?? '');
      transferBankName.value = String(fd['bankName'] ?? '');
      transferBankAccount.value = String(fd['bankAccount'] ?? '');
      transferContractNo.value = String(fd['contractNo'] ?? '');
      transferRemark.value = String(fd['remark'] ?? '');
    } else if (v.type === 'payroll') {
      const rawMonth = String(fd['payrollMonth'] ?? '').trim();
      const monthMatch = /^(\d{4})-(\d{2})$/.exec(rawMonth);
      payrollYear.value = monthMatch?.[1] ?? todayDate.value.slice(0, 4);
      payrollMonthNum.value = monthMatch?.[2] ?? todayDate.value.slice(5, 7);
      payrollHeadcount.value =
        typeof fd['headcount'] === 'number' && Number.isInteger(fd['headcount']) && fd['headcount'] > 0
          ? String(fd['headcount'])
          : '';
      const rawPm = fd['paymentMethod'];
      payrollPaymentMethod.value =
        rawPm === 'online_banking' || rawPm === 'cash' ? rawPm : 'bank_transfer';
      payrollPayDate.value = String(fd['payDate'] ?? '');
      const fmtOptCents = (val: unknown) =>
        typeof val === 'number' && Number.isInteger(val) && val > 0
          ? `${Math.floor(val / 100)}.${String(val % 100).padStart(2, '0')}`
          : '';
      payrollGrossYuan.value = fmtOptCents(fd['grossAmountCents']);
      payrollSocialSecurityYuan.value = fmtOptCents(fd['socialSecurityCents']);
      payrollTaxYuan.value = fmtOptCents(fd['taxCents']);
      payrollOtherDeductionYuan.value = fmtOptCents(fd['otherDeductionCents']);
      payrollHandlerName.value = String(fd['handlerName'] ?? v.applicantName ?? '');
      payrollRemark.value = String(fd['remark'] ?? '');
    } else if (v.type === 'performance_review') {
      perfEmployeeName.value = String(fd['employeeName'] ?? '');
      perfPosition.value = String(fd['employeePosition'] ?? '');
      const rawCycle = fd['cycleType'];
      perfCycleType.value =
        rawCycle === 'monthly' || rawCycle === 'semi_annual' || rawCycle === 'annual'
          ? rawCycle
          : 'quarterly';
      perfReviewPeriod.value = String(
        fd['reviewPeriod'] ?? getSuggestedReviewPeriod(perfCycleType.value, todayDate.value),
      );
      perfPeriodTouched.value = true;
      const rawGrade = fd['grade'];
      perfGrade.value =
        rawGrade === 'S' || rawGrade === 'A' || rawGrade === 'C' || rawGrade === 'D'
          ? rawGrade
          : 'B';
      perfCoefficient.value =
        typeof fd['performanceCoefficient'] === 'number' && Number.isFinite(fd['performanceCoefficient'])
          ? String(fd['performanceCoefficient'])
          : String(PERFORMANCE_GRADE_COEFFICIENTS[perfGrade.value]);
      const bonusCents = fd['suggestedBonusCents'];
      perfSuggestedBonusYuan.value =
        typeof bonusCents === 'number' && Number.isInteger(bonusCents) && bonusCents > 0
          ? `${Math.floor(bonusCents / 100)}.${String(bonusCents % 100).padStart(2, '0')}`
          : '';
      perfEvaluatorName.value = String(fd['evaluatorName'] ?? '');
      perfEvaluationSummary.value = String(fd['evaluationSummary'] ?? '');
      perfHandlerName.value = String(fd['handlerName'] ?? v.applicantName ?? '');
      perfRemark.value = String(fd['remark'] ?? '');
    } else if (v.type === 'salary_adjustment') {
      salEmployeeName.value = String(fd['employeeName'] ?? '');
      salPosition.value = String(fd['employeePosition'] ?? '');
      salNewPosition.value = String(fd['newPosition'] ?? '');
      const rawAdjType = fd['adjustmentType'];
      salAdjustmentType.value =
        rawAdjType === 'probation' ||
        rawAdjType === 'annual_review' ||
        rawAdjType === 'special' ||
        rawAdjType === 'demotion'
          ? rawAdjType
          : 'promotion';
      const rawEff = String(fd['effectiveMonth'] ?? '').trim();
      const effMatch = /^(\d{4})-(\d{2})$/.exec(rawEff);
      const nextParts = getNextMonthParts(todayDate.value);
      salEffectiveYear.value = effMatch?.[1] ?? nextParts.year;
      salEffectiveMonthNum.value = effMatch?.[2] ?? nextParts.month;
      salAdjustmentReason.value = String(fd['adjustmentReason'] ?? '');
      salHandlerName.value = String(fd['handlerName'] ?? v.applicantName ?? '');
      salRemark.value = String(fd['remark'] ?? '');
    }

    const fmtCentsPlain = (val: unknown) =>
      typeof val === 'number' && Number.isInteger(val) && val >= 0
        ? `${Math.floor(val / 100)}.${String(val % 100).padStart(2, '0')}`
        : '';

    items.value =
      v.items && v.items.length > 0
        ? v.items.map((item) => ({
            localId: nextLocalId('item'),
            category: item.category,
            description: item.description,
            itemDate: item.itemDate,
            quantity:
              item.quantity !== null && item.quantity !== undefined
                ? String(item.quantity)
                : v.type === 'payroll'
                  ? ''
                  : '1',
            amountYuan: `${Math.floor(item.amountCents / 100)}.${String(item.amountCents % 100).padStart(2, '0')}`,
            weightPct:
              v.type === 'performance_review'
                ? String(item.extra?.weightPct ?? item.quantity ?? '')
                : '',
            score:
              v.type === 'performance_review' && typeof item.extra?.score === 'number'
                ? String(item.extra.score)
                : '',
            beforeYuan:
              v.type === 'salary_adjustment' ? fmtCentsPlain(item.extra?.beforeCents ?? 0) : '',
            afterYuan:
              v.type === 'salary_adjustment'
                ? fmtCentsPlain(item.extra?.afterCents ?? item.amountCents)
                : '',
          }))
        : [createEmptyItem(v.type)];

    uploadedAttachments.value = v.attachments ?? [];
    duplicateWarning.value = uploadedAttachments.value.some((a) => a.duplicateWarning);
    clearQueuedAttachments();
  } finally {
    hydratingForm = false;
  }
}

async function loadVoucherForEdit(id: string): Promise<void> {
  loadingInit.value = true;
  errorMsg.value = '';
  successMsg.value = '';
  try {
    const res = await apiFetch<{ voucher: VoucherDTO }>(`/api/vouchers/${encodeURIComponent(id)}`);
    if (res.voucher.status !== 'draft' && res.voucher.status !== 'rejected') {
      errorMsg.value = '仅草稿或已驳回状态的单据允许编辑';
      return;
    }
    if (isRdOnly.value && res.voucher.type !== 'expense') {
      errorMsg.value = '研发部角色仅允许编辑日常报销单据';
      return;
    }
    populateFromVoucher(res.voucher);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '加载单据失败';
  } finally {
    loadingInit.value = false;
  }
}

function resetFormState(redirectToNew: boolean): void {
  hydratingForm = true;
  try {
    editingId.value = null;
    editingVersion.value = null;
    editingVoucherNo.value = '';
    editingStatus.value = null;
    editingRejectReason.value = '';
    title.value = '';
    department.value = getDefaultDepartment();
    occurredDate.value = getTodayDateString();
    actualClaimant.value = auth.user.value?.realName ?? '';
    expenseRemark.value = '';
    actualTraveler.value = auth.user.value?.realName ?? '';
    destination.value = '';
    startDate.value = getTodayDateString();
    endDate.value = getTodayDateString();
    travelDays.value = '1';
    travelReason.value = '';
    relatedLoanVoucherId.value = '';
    preBorrowedYuan.value = '0.00';
    travelRemark.value = '';
    paymentType.value = '员工借款';
    payeeName.value = '';
    paymentMethod.value = 'online_banking';
    hasLegacyBankTransferMethod.value = false;
    bankName.value = '';
    bankAccount.value = '';
    expectedRepayDate.value = '';
    paymentRemark.value = '';
    transferPayeeName.value = '';
    transferBankName.value = '';
    transferBankAccount.value = '';
    transferContractNo.value = '';
    transferRemark.value = '';
    payrollYear.value = todayDate.value.slice(0, 4);
    payrollMonthNum.value = todayDate.value.slice(5, 7);
    payrollHeadcount.value = '';
    payrollPaymentMethod.value = 'bank_transfer';
    payrollPayDate.value = '';
    payrollGrossYuan.value = '';
    payrollSocialSecurityYuan.value = '';
    payrollTaxYuan.value = '';
    payrollOtherDeductionYuan.value = '';
    payrollHandlerName.value = auth.user.value?.realName ?? '';
    payrollRemark.value = '';
    perfEmployeeName.value = '';
    perfPosition.value = '';
    perfCycleType.value = 'quarterly';
    perfReviewPeriod.value = getSuggestedReviewPeriod('quarterly', todayDate.value);
    perfPeriodTouched.value = false;
    perfGrade.value = 'B';
    perfCoefficient.value = '1';
    perfSuggestedBonusYuan.value = '';
    perfEvaluatorName.value = '';
    perfEvaluationSummary.value = '';
    perfHandlerName.value = auth.user.value?.realName ?? '';
    perfRemark.value = '';
    const nextParts = getNextMonthParts(todayDate.value);
    salEmployeeName.value = '';
    salPosition.value = '';
    salNewPosition.value = '';
    salAdjustmentType.value = 'promotion';
    salEffectiveYear.value = nextParts.year;
    salEffectiveMonthNum.value = nextParts.month;
    salAdjustmentReason.value = '';
    salHandlerName.value = auth.user.value?.realName ?? '';
    salRemark.value = '';
    if (isRdOnly.value && activeType.value !== 'expense') {
      activeType.value = 'expense';
    }
    items.value = [createEmptyItem(activeType.value)];
    uploadedAttachments.value = [];
    duplicateWarning.value = false;
    clearQueuedAttachments();
    if (redirectToNew && (route.name === 'voucher-edit' || Boolean(route.query.edit))) {
      void router.replace({ path: '/vouchers/new' });
    }
  } finally {
    hydratingForm = false;
  }
}

function resetForm(): void {
  activeView.value = 'form';
  resetFormState(true);
}

function cancelEdit(): void {
  errorMsg.value = '';
  successMsg.value = '';
  resetFormState(false);
  activeView.value = 'records';
  if (route.name === 'voucher-edit' || Boolean(route.query.edit)) {
    void router.replace({ path: '/vouchers/new', query: { tab: 'records' } });
  } else if (route.name === 'voucher-new' && route.query.tab !== 'records') {
    void router.replace({ path: '/vouchers/new', query: { ...route.query, tab: 'records' } });
  }
  void loadMyVouchers();
}

async function processIncomingFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  errorMsg.value = '';
  const currentTotal = uploadedAttachments.value.length + queuedAttachments.value.length;
  if (currentTotal + files.length > MAX_VOUCHER_ATTACHMENTS) {
    errorMsg.value = `单张单据最多上传 ${MAX_VOUCHER_ATTACHMENTS} 个附件`;
    return;
  }
  for (const file of files) {
    const fileErr = validateAttachmentFileMeta(file);
    if (fileErr) {
      errorMsg.value = fileErr;
      return;
    }
  }
  compressing.value = true;
  try {
    for (const file of files) {
      if (isPdfFile(file)) {
        queuedAttachments.value.push({
          localId: nextLocalId('att'),
          filename: file.name || 'invoice.pdf',
          isPdf: true,
          originalSize: file.size,
          compressedSize: file.size,
          fullBlob: file,
        });
      } else {
        const { fullBlob, thumbBlob } = await compressInvoiceImage(file);
        const previewUrl =
          typeof URL.createObjectURL === 'function' ? URL.createObjectURL(thumbBlob) : undefined;
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'invoice';
        queuedAttachments.value.push({
          localId: nextLocalId('att'),
          filename: `${baseName}.jpg`,
          isPdf: false,
          originalSize: file.size,
          compressedSize: fullBlob.size,
          fullBlob,
          thumbBlob,
          previewUrl,
        });
      }
    }
  } catch (err) {
    errorMsg.value =
      err instanceof Error ? err.message : '发票压缩处理失败，请重试或改选原图/PDF';
  } finally {
    compressing.value = false;
  }
}

async function handleFileSelect(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const list = input.files ? Array.from(input.files) : [];
  await processIncomingFiles(list);
  input.value = '';
}

async function handleNativeCameraCapture(): Promise<void> {
  if (!isNativeApp()) {
    fileInputRef.value?.click();
    return;
  }
  errorMsg.value = '';
  try {
    const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera');
    const photo = await Camera.getPhoto({
      quality: 90,
      resultType: CameraResultType.DataUrl,
      source: CameraSource.Prompt,
    });
    if (!photo.dataUrl) return;
    const response = await fetch(photo.dataUrl);
    const blob = await response.blob();
    const ext = photo.format || 'jpg';
    const file = new File([blob], `camera-invoice-${Date.now()}.${ext}`, {
      type: blob.type || `image/${ext}`,
    });
    await processIncomingFiles([file]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/cancel/i.test(msg)) {
      errorMsg.value = `拍照获取发票失败：${msg}`;
    }
  }
}

function removeQueuedAttachment(localId: string): void {
  const idx = queuedAttachments.value.findIndex((a) => a.localId === localId);
  if (idx === -1) return;
  const removed = queuedAttachments.value[idx]!;
  if (removed.previewUrl) {
    URL.revokeObjectURL(removed.previewUrl);
  }
  queuedAttachments.value.splice(idx, 1);
}

async function removeUploadedAttachment(attId: string): Promise<void> {
  errorMsg.value = '';
  try {
    await apiFetch(`/api/attachments/${encodeURIComponent(attId)}`, { method: 'DELETE' });
    uploadedAttachments.value = uploadedAttachments.value.filter((a) => a.id !== attId);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '删除附件失败';
  }
}

function buildValidatedPayload(): {
  type: VoucherType;
  department: string;
  title: string;
  occurredDate: string;
  items: VoucherItemDTO[];
  formData: Record<string, unknown>;
} | null {
  if (!title.value.trim()) {
    errorMsg.value = '请填写报销或付款事由';
    return null;
  }
  if (title.value.trim().length > FIELD_MAX_LENGTH.title) {
    errorMsg.value = `事由摘要不能超过 ${FIELD_MAX_LENGTH.title} 字`;
    return null;
  }
  if (!department.value.trim()) {
    errorMsg.value = '请选择所属部门';
    return null;
  }
  const today = getTodayDateString();
  todayDate.value = today;

  const occurredErr = validateHistoricalDate(occurredDate.value, '发生日期', today);
  if (occurredErr) {
    errorMsg.value = occurredErr;
    return null;
  }

  if (items.value.length > MAX_VOUCHER_ITEMS) {
    errorMsg.value = `单张单据最多包含 ${MAX_VOUCHER_ITEMS} 条费用明细`;
    return null;
  }

  const parsedItems: VoucherItemDTO[] = [];
  if (activeType.value === 'performance_review') {
    let weightSum = 0;
    for (let i = 0; i < items.value.length; i += 1) {
      const row = items.value[i]!;
      if (!row.category.trim() || !row.description.trim()) {
        errorMsg.value = `第 ${i + 1} 项考核维度和指标说明不能为空`;
        return null;
      }
      if (row.category.trim().length > FIELD_MAX_LENGTH.itemCategory) {
        errorMsg.value = `第 ${i + 1} 项考核维度不能超过 ${FIELD_MAX_LENGTH.itemCategory} 字`;
        return null;
      }
      if (row.description.trim().length > FIELD_MAX_LENGTH.itemDescription) {
        errorMsg.value = `第 ${i + 1} 项指标说明不能超过 ${FIELD_MAX_LENGTH.itemDescription} 字`;
        return null;
      }
      const wCheck = validatePerformanceWeight(row.weightPct);
      if (wCheck.error) {
        errorMsg.value = `第 ${i + 1} 项${wCheck.error}`;
        return null;
      }
      const sCheck = validatePerformanceScore(row.score, `第 ${i + 1} 项指标得分`);
      if (sCheck.error) {
        errorMsg.value = sCheck.error;
        return null;
      }
      weightSum += wCheck.weight;
      parsedItems.push({
        category: row.category.trim(),
        description: row.description.trim(),
        itemDate: occurredDate.value,
        quantity: wCheck.weight,
        amountCents: 0,
        extra: { weightPct: wCheck.weight, score: sCheck.score },
      });
    }
    if (weightSum !== 100) {
      errorMsg.value = `考核指标权重合计必须为 100%（当前 ${weightSum}%）`;
      return null;
    }
  } else if (activeType.value === 'salary_adjustment') {
    let beforeSum = 0;
    let afterSum = 0;
    for (let i = 0; i < items.value.length; i += 1) {
      const row = items.value[i]!;
      if (!row.category.trim() || !row.description.trim()) {
        errorMsg.value = `第 ${i + 1} 项薪资项目和调整说明不能为空`;
        return null;
      }
      if (row.category.trim().length > FIELD_MAX_LENGTH.itemCategory) {
        errorMsg.value = `第 ${i + 1} 项薪资项目不能超过 ${FIELD_MAX_LENGTH.itemCategory} 字`;
        return null;
      }
      if (row.description.trim().length > FIELD_MAX_LENGTH.itemDescription) {
        errorMsg.value = `第 ${i + 1} 项调整说明不能超过 ${FIELD_MAX_LENGTH.itemDescription} 字`;
        return null;
      }
      const beforeRaw = row.beforeYuan.trim();
      const afterRaw = row.afterYuan.trim();
      if (!beforeRaw && !afterRaw) {
        errorMsg.value = `第 ${i + 1} 项调薪前与调薪后金额不能同时为空`;
        return null;
      }
      const parsedBefore = beforeRaw
        ? parseStrictNonNegativeYuanToCents(beforeRaw, { allowZero: true, label: `第 ${i + 1} 项调薪前金额` })
        : { cents: 0, error: null };
      if (parsedBefore.error) {
        errorMsg.value = parsedBefore.error;
        return null;
      }
      const parsedAfter = afterRaw
        ? parseStrictNonNegativeYuanToCents(afterRaw, { allowZero: true, label: `第 ${i + 1} 项调薪后金额` })
        : { cents: 0, error: null };
      if (parsedAfter.error) {
        errorMsg.value = parsedAfter.error;
        return null;
      }
      beforeSum += parsedBefore.cents;
      afterSum += parsedAfter.cents;
      parsedItems.push({
        category: row.category.trim(),
        description: row.description.trim(),
        itemDate: occurredDate.value,
        amountCents: parsedAfter.cents,
        extra: {
          beforeCents: parsedBefore.cents,
          afterCents: parsedAfter.cents,
          deltaCents: parsedAfter.cents - parsedBefore.cents,
        },
      });
    }
    if (beforeSum + afterSum <= 0) {
      errorMsg.value = '调薪前与调薪后月薪合计不能同时为 0';
      return null;
    }
  } else {
    for (let i = 0; i < items.value.length; i += 1) {
      const row = items.value[i]!;
      if (!row.category.trim() || !row.description.trim()) {
        errorMsg.value = `第 ${i + 1} 条明细的类别和摘要说明不能为空`;
        return null;
      }
      if (row.category.trim().length > FIELD_MAX_LENGTH.itemCategory) {
        errorMsg.value = `第 ${i + 1} 条明细类别不能超过 ${FIELD_MAX_LENGTH.itemCategory} 字`;
        return null;
      }
      if (row.description.trim().length > FIELD_MAX_LENGTH.itemDescription) {
        errorMsg.value = `第 ${i + 1} 条明细摘要不能超过 ${FIELD_MAX_LENGTH.itemDescription} 字`;
        return null;
      }
      const itemDateValue = (row.itemDate || occurredDate.value).trim();
      const itemDateErr = validateHistoricalDate(
        itemDateValue,
        `第 ${i + 1} 条明细的发生日期`,
        today,
      );
      if (itemDateErr) {
        errorMsg.value = itemDateErr;
        return null;
      }
      const parsedAmount = parseStrictNonNegativeYuanToCents(row.amountYuan, {
        allowZero: false,
        label: `第 ${i + 1} 条明细金额`,
      });
      if (parsedAmount.error) {
        errorMsg.value = parsedAmount.error;
        return null;
      }
      let qtyVal: number | undefined;
      if (activeType.value === 'payroll') {
        const qtyTrimmed = row.quantity.trim();
        if (qtyTrimmed) {
          const qtyCheck = validatePayrollHeadcount(qtyTrimmed);
          if (qtyCheck.error) {
            errorMsg.value = `第 ${i + 1} 条明细的人数必须为 1～9999 的整数`;
            return null;
          }
          qtyVal = qtyCheck.headcount;
        }
      } else {
        const qtyNum = Number(row.quantity);
        if (Number.isFinite(qtyNum) && qtyNum > 0) {
          qtyVal = qtyNum;
        }
      }
      parsedItems.push({
        category: row.category.trim(),
        description: row.description.trim(),
        itemDate: itemDateValue,
        quantity: qtyVal,
        amountCents: parsedAmount.cents,
      });
    }
  }

  let formData: Record<string, unknown> = {};
  if (activeType.value === 'expense') {
    const claimant = actualClaimant.value.trim() || auth.user.value?.realName || '';
    if (claimant.length > FIELD_MAX_LENGTH.personName) {
      errorMsg.value = `实际报销人不能超过 ${FIELD_MAX_LENGTH.personName} 字`;
      return null;
    }
    if (expenseRemark.value.trim().length > FIELD_MAX_LENGTH.remark) {
      errorMsg.value = `报销备注不能超过 ${FIELD_MAX_LENGTH.remark} 字`;
      return null;
    }
    formData = {
      actualClaimant: claimant,
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: expenseRemark.value.trim(),
    };
  } else if (activeType.value === 'travel') {
    const startTrimmed = startDate.value.trim();
    const endTrimmed = endDate.value.trim();
    if (startTrimmed) {
      const startErr = validateHistoricalDate(startTrimmed, '出发日期', today);
      if (startErr) {
        errorMsg.value = startErr;
        return null;
      }
    }
    if (endTrimmed) {
      const endErr = validateHistoricalDate(endTrimmed, '返回日期', today);
      if (endErr) {
        errorMsg.value = endErr;
        return null;
      }
    }
    const travelRangeErr = validateDateRange(startTrimmed, endTrimmed, {
      from: '出发日期',
      to: '返回日期',
    });
    if (travelRangeErr) {
      errorMsg.value = travelRangeErr;
      return null;
    }
    const parsedPreBorrowed = parseStrictNonNegativeYuanToCents(preBorrowedYuan.value, {
      allowZero: true,
      label: '预借旅费',
    });
    if (parsedPreBorrowed.error) {
      errorMsg.value = parsedPreBorrowed.error;
      return null;
    }
    const daysCheck = validateTravelDays(travelDays.value);
    if (daysCheck.error) {
      errorMsg.value = daysCheck.error;
      return null;
    }
    const traveler = actualTraveler.value.trim() || auth.user.value?.realName || '';
    if (traveler.length > FIELD_MAX_LENGTH.personName) {
      errorMsg.value = `实际出差人不能超过 ${FIELD_MAX_LENGTH.personName} 字`;
      return null;
    }
    if (destination.value.trim().length > FIELD_MAX_LENGTH.destination) {
      errorMsg.value = `出差地点不能超过 ${FIELD_MAX_LENGTH.destination} 字`;
      return null;
    }
    if (travelReason.value.trim().length > FIELD_MAX_LENGTH.travelReason) {
      errorMsg.value = `出差事由说明不能超过 ${FIELD_MAX_LENGTH.travelReason} 字`;
      return null;
    }
    if (travelRemark.value.trim().length > FIELD_MAX_LENGTH.remark) {
      errorMsg.value = `差旅备注不能超过 ${FIELD_MAX_LENGTH.remark} 字`;
      return null;
    }
    formData = {
      actualTraveler: traveler,
      destination: destination.value.trim(),
      startDate: startTrimmed,
      endDate: endTrimmed,
      days: daysCheck.days,
      reason: travelReason.value.trim(),
      preBorrowedCents: parsedPreBorrowed.cents,
      relatedLoanVoucherId: relatedLoanVoucherId.value || null,
      netPayableCents: computeTravelNetPayable(totalAmountCents.value, parsedPreBorrowed.cents),
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: travelRemark.value.trim(),
    };
  } else if (activeType.value === 'payment') {
    const trimmedPayee = payeeName.value.trim();
    const trimmedBankName = bankName.value.trim();
    const trimmedBankAccount = bankAccount.value.trim();
    const normalizedBankAccount = trimmedBankAccount ? normalizeBankAccount(trimmedBankAccount) : '';

    if (isVendorPayment.value && !trimmedPayee) {
      errorMsg.value = '对公付款单据必须填写收款人/单位名称';
      return null;
    }
    if (trimmedPayee.length > FIELD_MAX_LENGTH.payeeName) {
      errorMsg.value = `收款人/单位名称不能超过 ${FIELD_MAX_LENGTH.payeeName} 字`;
      return null;
    }
    const methodLabel = paymentMethod.value === 'bank_transfer' ? '对公转账' : '网银支付';
    if (requiresBankInfo.value && !trimmedBankName) {
      errorMsg.value = `${methodLabel}必须填写开户银行`;
      return null;
    }
    if (trimmedBankName.length > FIELD_MAX_LENGTH.bankName) {
      errorMsg.value = `开户银行不能超过 ${FIELD_MAX_LENGTH.bankName} 字`;
      return null;
    }
    if (requiresBankInfo.value && !trimmedBankAccount) {
      errorMsg.value = `${methodLabel}必须填写银行账号`;
      return null;
    }
    if (trimmedBankAccount) {
      const bankErr = validateBankAccount(trimmedBankAccount);
      if (bankErr) {
        errorMsg.value = bankErr;
        return null;
      }
    }
    if (isLoanPayment.value) {
      const repayTrimmed = expectedRepayDate.value.trim();
      if (!repayTrimmed) {
        errorMsg.value = '「员工借款」单据必须填写预计归还/冲账日期';
        return null;
      }
      const repayErr = validateExpectedRepayDate(repayTrimmed, occurredDate.value, today);
      if (repayErr) {
        errorMsg.value = repayErr;
        return null;
      }
    }
    if (paymentRemark.value.trim().length > FIELD_MAX_LENGTH.remark) {
      errorMsg.value = `付款备注不能超过 ${FIELD_MAX_LENGTH.remark} 字`;
      return null;
    }
    formData = {
      paymentType: paymentType.value,
      payeeName: trimmedPayee,
      paymentMethod: paymentMethod.value,
      bankName: trimmedBankName,
      bankAccount: normalizedBankAccount,
      expectedRepayDate: isLoanPayment.value ? expectedRepayDate.value.trim() : '',
      remark: paymentRemark.value.trim(),
    };
  } else if (activeType.value === 'corporate_transfer') {
    const trimmedPayee = transferPayeeName.value.trim();
    const trimmedBankName = transferBankName.value.trim();
    const trimmedBankAccount = transferBankAccount.value.trim();
    const trimmedContractNo = transferContractNo.value.trim();
    const trimmedRemark = transferRemark.value.trim();

    if (!trimmedPayee) {
      errorMsg.value = '对公转账单据必须填写收款单位全称';
      return null;
    }
    if (trimmedPayee.length > FIELD_MAX_LENGTH.payeeName) {
      errorMsg.value = `收款单位全称不能超过 ${FIELD_MAX_LENGTH.payeeName} 字`;
      return null;
    }
    if (!trimmedBankName) {
      errorMsg.value = '对公转账单据必须填写开户银行';
      return null;
    }
    if (trimmedBankName.length > FIELD_MAX_LENGTH.bankName) {
      errorMsg.value = `开户银行不能超过 ${FIELD_MAX_LENGTH.bankName} 字`;
      return null;
    }
    if (!trimmedBankAccount) {
      errorMsg.value = '对公转账单据必须填写对公银行账号';
      return null;
    }
    const bankErr = validateBankAccount(trimmedBankAccount);
    if (bankErr) {
      errorMsg.value = bankErr;
      return null;
    }
    if (trimmedContractNo.length > FIELD_MAX_LENGTH.contractNo) {
      errorMsg.value = `合同/对账单号不能超过 ${FIELD_MAX_LENGTH.contractNo} 字`;
      return null;
    }
    if (trimmedRemark.length > FIELD_MAX_LENGTH.remark) {
      errorMsg.value = `转账备注不能超过 ${FIELD_MAX_LENGTH.remark} 字`;
      return null;
    }
    formData = {
      payeeName: trimmedPayee,
      bankName: trimmedBankName,
      bankAccount: normalizeBankAccount(trimmedBankAccount),
      paymentMethod: 'bank_transfer',
      contractNo: trimmedContractNo,
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: trimmedRemark,
    };
  } else if (activeType.value === 'payroll') {
    const monthErr = validatePayrollMonth(payrollMonth.value, today);
    if (monthErr) {
      errorMsg.value = monthErr;
      return null;
    }

    const headcountTrimmed = payrollHeadcount.value.trim();
    if (!headcountTrimmed) {
      errorMsg.value = '工资单必须填写发薪人数';
      return null;
    }
    const hcCheck = validatePayrollHeadcount(headcountTrimmed);
    if (hcCheck.error) {
      errorMsg.value = hcCheck.error;
      return null;
    }

    const payDateTrimmed = payrollPayDate.value.trim();
    if (payDateTrimmed) {
      const payDateErr = validatePayrollPayDate(payDateTrimmed, today);
      if (payDateErr) {
        errorMsg.value = payDateErr;
        return null;
      }
    }

    const parseOptYuan = (raw: string, label: string): number | null => {
      const trimmed = raw.trim();
      if (!trimmed) return 0;
      const parsed = parseStrictNonNegativeYuanToCents(trimmed, {
        allowZero: true,
        label,
      });
      if (parsed.error) {
        errorMsg.value = parsed.error;
        return null;
      }
      return parsed.cents;
    };

    const grossAmountCents = parseOptYuan(payrollGrossYuan.value, '应发合计');
    if (grossAmountCents === null) return null;
    const socialSecurityCents = parseOptYuan(payrollSocialSecurityYuan.value, '个人社保公积金代扣');
    if (socialSecurityCents === null) return null;
    const taxCents = parseOptYuan(payrollTaxYuan.value, '个人所得税代扣');
    if (taxCents === null) return null;
    const otherDeductionCents = parseOptYuan(payrollOtherDeductionYuan.value, '其他扣款');
    if (otherDeductionCents === null) return null;

    const handler = payrollHandlerName.value.trim() || auth.user.value?.realName || '';
    const trimmedRemark = payrollRemark.value.trim();
    if (handler.length > FIELD_MAX_LENGTH.personName) {
      errorMsg.value = `制表/经办人不能超过 ${FIELD_MAX_LENGTH.personName} 字`;
      return null;
    }
    if (trimmedRemark.length > FIELD_MAX_LENGTH.remark) {
      errorMsg.value = `薪资备注不能超过 ${FIELD_MAX_LENGTH.remark} 字`;
      return null;
    }
    formData = {
      payrollMonth: payrollMonth.value,
      headcount: hcCheck.headcount,
      paymentMethod: payrollPaymentMethod.value,
      payDate: payDateTrimmed,
      grossAmountCents,
      socialSecurityCents,
      taxCents,
      otherDeductionCents,
      handlerName: handler,
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: trimmedRemark,
    };
  } else if (activeType.value === 'performance_review') {
    const empName = perfEmployeeName.value.trim();
    if (!empName) {
      errorMsg.value = '绩效考核单必须填写被考核员工姓名';
      return null;
    }
    const reviewPeriodTrimmed = perfReviewPeriod.value.trim();
    if (!reviewPeriodTrimmed) {
      errorMsg.value = '绩效考核单必须填写考核期间';
      return null;
    }
    const coeffCheck = validatePerformanceCoefficient(perfCoefficient.value);
    if (coeffCheck.error) {
      errorMsg.value = coeffCheck.error;
      return null;
    }
    const bonusTrimmed = perfSuggestedBonusYuan.value.trim();
    let suggestedBonusCents = 0;
    if (bonusTrimmed) {
      const parsedBonus = parseStrictNonNegativeYuanToCents(bonusTrimmed, {
        allowZero: true,
        label: '参考绩效奖金',
      });
      if (parsedBonus.error) {
        errorMsg.value = parsedBonus.error;
        return null;
      }
      suggestedBonusCents = parsedBonus.cents;
    }
    const handler = perfHandlerName.value.trim() || auth.user.value?.realName || '';
    formData = {
      employeeName: empName,
      employeePosition: perfPosition.value.trim(),
      cycleType: perfCycleType.value,
      reviewPeriod: reviewPeriodTrimmed,
      totalScore: perfTotalScorePreview.value,
      grade: perfGrade.value,
      performanceCoefficient: coeffCheck.coefficient,
      suggestedBonusCents,
      evaluatorName: perfEvaluatorName.value.trim(),
      evaluationSummary: perfEvaluationSummary.value.trim(),
      handlerName: handler,
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: perfRemark.value.trim(),
    };
  } else {
    const empName = salEmployeeName.value.trim();
    if (!empName) {
      errorMsg.value = '薪资调整单必须填写员工姓名';
      return null;
    }
    const effErr = validateEffectiveMonth(salEffectiveMonth.value, today);
    if (effErr) {
      errorMsg.value = effErr;
      return null;
    }
    const adjReason = salAdjustmentReason.value.trim();
    if (!adjReason) {
      errorMsg.value = '薪资调整单必须填写调薪依据与说明';
      return null;
    }
    const handler = salHandlerName.value.trim() || auth.user.value?.realName || '';
    formData = {
      employeeName: empName,
      employeePosition: salPosition.value.trim(),
      newPosition: salNewPosition.value.trim(),
      adjustmentType: salAdjustmentType.value,
      effectiveMonth: salEffectiveMonth.value,
      beforeMonthlyCents: salBeforeTotalCents.value,
      afterMonthlyCents: salAfterTotalCents.value,
      deltaMonthlyCents: salDeltaTotalCents.value,
      adjustmentRatioPct: salRatioPctPreview.value,
      adjustmentReason: adjReason,
      handlerName: handler,
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: salRemark.value.trim(),
    };
  }

  return {
    type: activeType.value,
    department: department.value.trim(),
    title: title.value.trim(),
    occurredDate: occurredDate.value,
    items: parsedItems,
    formData,
  };
}

async function uploadQueuedAttachments(voucherId: string): Promise<void> {
  while (queuedAttachments.value.length > 0) {
    const att = queuedAttachments.value[0]!;
    const formData = new FormData();
    formData.append('kind', 'invoice');
    formData.append('file', att.fullBlob, att.filename);
    if (att.thumbBlob) {
      formData.append('thumb', att.thumbBlob, `thumb-${att.filename}`);
    }

    const res = await apiFetch<{ attachment: AttachmentDTO; duplicateWarning: boolean }>(
      `/api/vouchers/${encodeURIComponent(voucherId)}/attachments`,
      {
        method: 'POST',
        body: formData,
      },
    );
    uploadedAttachments.value.push(res.attachment);
    if (res.duplicateWarning || res.attachment.duplicateWarning) {
      duplicateWarning.value = true;
    }
    if (att.previewUrl) {
      URL.revokeObjectURL(att.previewUrl);
    }
    queuedAttachments.value.shift();
  }
}

async function persistVoucher(submitAfterSave: boolean): Promise<void> {
  if (submitting.value || compressing.value) return;
  errorMsg.value = '';
  successMsg.value = '';
  duplicateWarning.value = uploadedAttachments.value.some((a) => a.duplicateWarning);

  const payload = buildValidatedPayload();
  if (!payload) return;

  submitting.value = true;
  try {
    let saved: VoucherDTO;
    const isCreatingNew = !editingId.value;
    if (editingId.value) {
      const res = await apiFetch<{ voucher: VoucherDTO }>(
        `/api/vouchers/${encodeURIComponent(editingId.value)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...payload,
            version: editingVersion.value ?? undefined,
          }),
        },
      );
      saved = res.voucher;
    } else {
      const res = await apiFetch<{ voucher: VoucherDTO }>('/api/vouchers', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      saved = res.voucher;
    }

    editingId.value = saved.id;
    editingVersion.value = saved.version;

    await uploadQueuedAttachments(saved.id);

    if (submitAfterSave) {
      const submitted = await apiFetch<{ voucher: VoucherDTO }>(
        `/api/vouchers/${encodeURIComponent(saved.id)}/submit`,
        {
          method: 'POST',
          body: JSON.stringify({ version: saved.version }),
        },
      );
      saved = submitted.voucher;
      const hadDuplicate = duplicateWarning.value;
      resetForm();
      duplicateWarning.value = hadDuplicate;
      successMsg.value = `单据 ${saved.voucherNo} 已提交财务审核`;
    } else {
      editingVoucherNo.value = saved.voucherNo;
      editingStatus.value = saved.status;
      successMsg.value =
        saved.status === 'rejected'
          ? `单据 ${saved.voucherNo} 修改已保存（尚未重新提交审批）`
          : `单据 ${saved.voucherNo} 草稿已保存`;
    }

    if (isCreatingNew && hasActiveMyFilters.value) {
      myAllTotal.value += 1;
    }
    await loadMyVouchers();
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '单据保存失败';
  } finally {
    submitting.value = false;
  }
}

async function handleWithdrawVoucher(v: VoucherDTO): Promise<void> {
  if (withdrawingId.value) return;
  errorMsg.value = '';
  successMsg.value = '';
  withdrawingId.value = v.id;
  try {
    await apiFetch(`/api/vouchers/${encodeURIComponent(v.id)}/withdraw`, {
      method: 'POST',
      body: JSON.stringify({ version: v.version }),
    });
    successMsg.value = `单据 ${v.voucherNo} 已撤回为草稿，可修改或直接作废`;
    await loadMyVouchers();
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '撤回单据失败';
  } finally {
    withdrawingId.value = null;
  }
}

async function handleVoidVoucher(v: VoucherDTO): Promise<void> {
  errorMsg.value = '';
  successMsg.value = '';
  try {
    await apiFetch(`/api/vouchers/${encodeURIComponent(v.id)}/void`, {
      method: 'POST',
      body: JSON.stringify({ version: v.version }),
    });
    if (editingId.value === v.id) {
      resetForm();
    }
    successMsg.value = `单据 ${v.voucherNo} 已作废`;
    await loadMyVouchers();
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '作废单据失败';
  }
}

watch(
  routeEditId,
  (editId) => {
    if (editId) {
      void loadVoucherForEdit(editId);
    } else if (editingId.value) {
      resetForm();
    }
  },
  { immediate: true },
);

watch(isEditPage, (editing) => {
  if (editing) {
    activeView.value = 'form';
  } else {
    void loadMyVouchers();
  }
});

watch(
  () => route.query.tab,
  (tab) => {
    if (isEditPage.value || editingId.value) return;
    if (tab === 'records') {
      activeView.value = 'records';
      void loadMyVouchers();
    } else if (route.name === 'voucher-new' && activeView.value === 'records') {
      activeView.value = 'form';
    }
  },
);

watch(
  () => auth.user.value?.id,
  (nextUserId, prevUserId) => {
    if (!nextUserId || nextUserId === prevUserId) {
      return;
    }
    if (!prevUserId) {
      if (isRdOnly.value && !isEditPage.value && !editingId.value && activeType.value !== 'expense') {
        activeType.value = 'expense';
        items.value = [createEmptyItem('expense')];
      }
      if (!isEditPage.value && !editingId.value && department.value === DEPARTMENT_OPTIONS[0]) {
        department.value = getDefaultDepartment();
      }
      const realName = auth.user.value?.realName ?? '';
      if (!actualClaimant.value && realName) actualClaimant.value = realName;
      if (!actualTraveler.value && realName) actualTraveler.value = realName;
      if (!payrollHandlerName.value && realName) payrollHandlerName.value = realName;
      if (!perfHandlerName.value && realName) perfHandlerName.value = realName;
      if (!salHandlerName.value && realName) salHandlerName.value = realName;
      return;
    }
    errorMsg.value = '';
    successMsg.value = '';
    paidLoanVouchers.value = [];
    myVouchers.value = [];
    myTotal.value = 0;
    myAllTotal.value = 0;
    myPage.value = 1;
    myFilterStatus.value = '';
    myFilterType.value = '';
    myFilterQuery.value = '';
    myFromDate.value = '';
    myToDate.value = '';
    resetFormState(false);
    if (!isEditPage.value && canCreateVoucherRole(auth.user.value?.roles ?? [])) {
      if (!isRdOnly.value) {
        void loadPaidLoanVouchers();
      }
      void loadMyVouchers();
    }
  },
);

onMounted(() => {
  window.addEventListener('focus', refreshTodayDate);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  if (!actualClaimant.value && auth.user.value?.realName) {
    actualClaimant.value = auth.user.value.realName;
  }
  if (!actualTraveler.value && auth.user.value?.realName) {
    actualTraveler.value = auth.user.value.realName;
  }
  if (!payrollHandlerName.value && auth.user.value?.realName) {
    payrollHandlerName.value = auth.user.value.realName;
  }
  if (!perfHandlerName.value && auth.user.value?.realName) {
    perfHandlerName.value = auth.user.value.realName;
  }
  if (!salHandlerName.value && auth.user.value?.realName) {
    salHandlerName.value = auth.user.value.realName;
  }
  if (!isRdOnly.value) {
    void loadPaidLoanVouchers();
  }
  void loadMyVouchers();
});

onUnmounted(() => {
  window.removeEventListener('focus', refreshTodayDate);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  clearQueuedAttachments();
});
</script>

<template>
  <div class="space-y-3">
    <section
      class="bg-white border rounded p-4 space-y-4"
      :class="editingId ? 'border-brand/40' : 'border-surface-border'"
    >
      <header class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-base font-semibold text-slate-900">
              {{
                editingId
                  ? isRdOnly
                    ? '编辑报销单据'
                    : '编辑报销 / 付款单据'
                  : activeView === 'records'
                    ? '我的单据记录'
                    : isRdOnly
                      ? '新建报销单据'
                      : '新建报销 / 付款单据'
              }}
            </h1>
            <span
              v-if="editingVoucherNo"
              class="font-mono text-xs font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-sm"
            >
              {{ editingVoucherNo }}
            </span>
            <span
              v-if="editingStatus"
              class="px-1.5 py-0.5 text-[11px] font-medium rounded-sm border"
              :class="VOUCHER_STATUS_BADGE_CLASS[editingStatus]"
            >
              {{ VOUCHER_STATUS_LABELS[editingStatus] }}
            </span>
          </div>
          <p class="text-xs text-slate-500 mt-0.5">
            {{
              activeView === 'records' && !editingId
                ? '查看您提交的草稿、审批中、已驳回及历史单据，可随时编辑、作废或查看详情。'
                : isRdOnly
                  ? '支持日常费用报销填报与发票上传，提交后将自动进入财务初审队列。'
                  : '支持日常报销、差旅报销、借款/付款、对公转账及工资单五类单据，提交后将自动进入财务初审队列。'
            }}
          </p>
        </div>
        <button
          v-if="editingId || isEditPage"
          type="button"
          data-testid="cancel-edit-btn"
          class="min-h-[44px] md:min-h-0 px-3 py-1.5 text-xs font-medium border border-surface-border rounded-sm text-slate-700 bg-white hover:bg-slate-50"
          @click="cancelEdit"
        >
          ← 返回单据列表
        </button>
        <button
          v-else-if="activeView === 'records'"
          type="button"
          data-testid="refresh-my-vouchers-btn"
          :disabled="loadingMyVouchers"
          class="min-h-[44px] md:min-h-0 px-3 py-1.5 text-xs font-medium border border-surface-border rounded-sm text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-50"
          @click="loadMyVouchers()"
        >
          {{ loadingMyVouchers ? '刷新中...' : '刷新' }}
        </button>
      </header>

      <div
        role="tablist"
        aria-label="单据类型与记录切换"
        class="grid gap-1.5 bg-slate-100 p-1 rounded"
        :class="isRdOnly ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'"
      >
        <button
          v-for="t in visibleTopVoucherTypes"
          :key="t"
          type="button"
          role="tab"
          :data-testid="`type-tab-${t}`"
          :aria-selected="
            activeView === 'form' &&
            (t === 'payroll' ? isPayrollFamilyType(activeType) : activeType === t)
          "
          :disabled="Boolean(editingId)"
          class="min-h-[44px] px-2 py-2 text-xs sm:text-sm font-medium rounded-sm transition-colors disabled:opacity-60 whitespace-nowrap"
          :class="
            activeView === 'form' &&
            (t === 'payroll' ? isPayrollFamilyType(activeType) : activeType === t)
              ? 'bg-white text-brand shadow-sm font-semibold'
              : 'text-slate-600 hover:text-slate-900'
          "
          @click="switchType(t)"
        >
          {{ VOUCHER_TYPE_LABELS[t] }}
        </button>
        <button
          type="button"
          role="tab"
          data-testid="type-tab-records"
          :aria-selected="activeView === 'records'"
          :disabled="Boolean(editingId) || isEditPage"
          class="min-h-[44px] px-2 py-2 text-xs sm:text-sm font-medium rounded-sm transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-1 whitespace-nowrap"
          :class="
            activeView === 'records'
              ? 'bg-white text-brand shadow-sm font-semibold'
              : 'text-slate-600 hover:text-slate-900'
          "
          @click="switchToRecords"
        >
          <span>我的单据记录</span>
          <span
            v-if="myAllTotal > 0"
            data-testid="records-tab-count"
            class="px-1.5 py-0.5 text-[10px] leading-none rounded-sm tabular-nums"
            :class="
              activeView === 'records'
                ? 'bg-brand/10 text-brand'
                : 'bg-slate-200/80 text-slate-600'
            "
          >
            {{ myAllTotal }}
          </span>
        </button>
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
        class="px-3 py-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-sm"
      >
        {{ successMsg }}
      </div>

      <div v-if="activeView === 'form'" role="tabpanel" class="space-y-4">
        <div
          v-if="isPayrollFamilyType(activeType)"
          data-testid="payroll-submodule-tabs"
          role="tablist"
          aria-label="薪酬子模块切换"
          class="inline-flex flex-wrap gap-1 bg-slate-100/90 border border-surface-border p-1 rounded"
        >
          <button
            v-for="sub in PAYROLL_SUBMODULE_TABS"
            :key="sub.key"
            type="button"
            role="tab"
            :data-testid="`subtab-${sub.key}`"
            :aria-selected="activeType === sub.key ? 'true' : 'false'"
            :disabled="Boolean(editingId)"
            class="min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-sm transition-colors disabled:opacity-60 whitespace-nowrap"
            :class="
              activeType === sub.key
                ? 'bg-white text-brand shadow-sm font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            "
            @click="switchType(sub.key)"
          >
            {{ sub.label }}
          </button>
        </div>

        <p
          v-if="activeType === 'payroll'"
          data-testid="payroll-scope-hint"
          class="px-3 py-2 text-xs text-slate-600 bg-slate-50 border border-surface-border rounded-sm"
        >
          适用于公司月度工资、绩效奖金等集中发放审批，经财务核对与总经理手写签批后可 1:1 打印存档。建议上传薪资汇总表或代发清单 PDF / 图片作为附件。
        </p>
        <p
          v-else-if="activeType === 'performance_review'"
          data-testid="performance-scope-hint"
          class="px-3 py-2 text-xs text-slate-600 bg-sky-50/60 border border-sky-200 rounded-sm"
        >
          适用于员工月度/季度/年度绩效评定审批，经财务核对与总经理签批后可 1:1 打印存档。<strong>本单据仅作审批依据，不计入财务台账支出合计。</strong>
        </p>
        <p
          v-else-if="activeType === 'salary_adjustment'"
          data-testid="salary-adjustment-scope-hint"
          class="px-3 py-2 text-xs text-slate-600 bg-sky-50/60 border border-sky-200 rounded-sm"
        >
          适用于员工转正、晋升、普调及专项薪资调整审批，经财务核对与总经理签批后可 1:1 打印存档。<strong>本单据仅作调薪审批依据，不计入财务台账支出合计。</strong>
        </p>

        <div
          v-if="editingId && editingStatus === 'rejected'"
          role="alert"
          data-testid="editing-reject-banner"
          class="px-3 py-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-sm space-y-0.5"
        >
          <div class="font-semibold">该单据已被驳回，请修改后重新提交审批</div>
          <div>驳回原因：{{ editingRejectReason || '未填写具体原因' }}</div>
        </div>
        <div
          v-if="duplicateWarning"
          role="alert"
          class="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-sm"
        >
          警告：检测到疑似重复发票附件（相同文件指纹已在其他单据上传过），请财务与申请人复核！
        </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label class="sm:col-span-2 block space-y-1">
          <span class="block text-xs font-medium text-slate-700">事由摘要 *</span>
          <input
            v-model="title"
            type="text"
            :maxlength="FIELD_MAX_LENGTH.title"
            data-testid="field-title"
            :placeholder="
              activeType === 'payroll'
                ? '例如：2026年12月全员月度工资发放审批'
                : activeType === 'performance_review'
                  ? '例如：2026年Q4研发部绩效考核审批'
                  : activeType === 'salary_adjustment'
                    ? '例如：陈明晋升技术主管调薪审批'
                    : isRdOnly
                      ? '例如：研发测试耗材采购 / 办公用品报销'
                      : '例如：12 月办公耗材采购 / 杭州客户拜访'
            "
            class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
          />
        </label>
        <div class="block space-y-1">
          <label for="vc-occurred-date" class="block text-xs font-medium text-slate-700">发生日期 *</label>
          <DatePicker
            v-model="occurredDate"
            input-id="vc-occurred-date"
            :min="minDate"
            :max="todayDate"
            size="sm"
            aria-label="发生日期"
            test-id="field-occurred-date"
            @open="refreshTodayDate"
          />
        </div>
        <label class="block space-y-1">
          <span class="block text-xs font-medium text-slate-700">所属部门 *</span>
          <select
            v-model="department"
            data-testid="field-department"
            class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
          >
            <option v-for="dept in departmentOptions" :key="dept" :value="dept">
              {{ dept }}
            </option>
          </select>
        </label>

        <!-- Expense specific -->
        <template v-if="activeType === 'expense'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">实际报销人</span>
            <input
              v-model="actualClaimant"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-actual-claimant"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">报销备注</span>
            <input
              v-model="expenseRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              placeholder="选填补充说明"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>

        <!-- Travel specific -->
        <template v-else-if="activeType === 'travel'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">实际出差人</span>
            <input
              v-model="actualTraveler"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-actual-traveler"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">出差地点</span>
            <input
              v-model="destination"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.destination"
              placeholder="例如：上海 / 杭州"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <div class="block space-y-1">
            <label for="vc-travel-start-date" class="block text-xs font-medium text-slate-700">出发日期</label>
            <DatePicker
              v-model="startDate"
              input-id="vc-travel-start-date"
              :min="minDate"
              :max="travelStartMaxDate"
              size="sm"
              aria-label="出发日期"
              test-id="field-travel-start-date"
              @open="refreshTodayDate"
            />
          </div>
          <div class="block space-y-1">
            <label for="vc-travel-end-date" class="block text-xs font-medium text-slate-700">返回日期</label>
            <DatePicker
              v-model="endDate"
              input-id="vc-travel-end-date"
              :min="travelEndMinDate"
              :max="todayDate"
              size="sm"
              aria-label="返回日期"
              test-id="field-travel-end-date"
              @open="refreshTodayDate"
            />
          </div>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">出差天数（0.5 步长）</span>
            <input
              :value="travelDays"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              placeholder="1"
              data-testid="field-travel-days"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              @keydown="handleTravelDaysKeydown"
              @input="handleTravelDaysInput"
            />
          </label>
          <label class="sm:col-span-2 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">关联已批准员工借款（冲账选填）</span>
            <select
              v-model="relatedLoanVoucherId"
              data-testid="field-related-loan"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
              @change="handleLoanSelectionChange"
            >
              <option value="">不关联借款单 / 手动输入预借金额</option>
              <option v-for="loan in paidLoanVouchers" :key="loan.id" :value="loan.id">
                {{ loan.voucherNo }} · {{ loan.title }}（¥{{ formatCentsToYuan(loan.totalAmountCents) }}）
              </option>
            </select>
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">预借旅费（元）</span>
            <input
              :value="preBorrowedYuan"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              placeholder="0.00"
              data-testid="field-pre-borrowed"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              @keydown="handleMoneyKeydown"
              @input="handlePreBorrowedInput"
              @blur="handlePreBorrowedBlur"
            />
          </label>
          <label class="sm:col-span-2 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">出差事由说明</span>
            <input
              v-model="travelReason"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.travelReason"
              data-testid="field-travel-reason"
              placeholder="选填，默认同步事由摘要"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">差旅备注</span>
            <input
              v-model="travelRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-travel-remark"
              placeholder="选填补充说明"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>

        <!-- Payment specific -->
        <template v-else-if="activeType === 'payment'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">付款性质 *</span>
            <select
              v-model="paymentType"
              data-testid="field-payment-type"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="员工借款">员工借款</option>
              <option value="对公付款">对公付款</option>
            </select>
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">
              收款人 / 单位名称{{ isVendorPayment ? ' *' : '' }}
            </span>
            <input
              v-model="payeeName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.payeeName"
              data-testid="field-payee-name"
              :placeholder="isVendorPayment ? '必填：收款单位或收款人全称' : '例如：张敏 / 某供应商公司'"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">付款方式</span>
            <select
              v-model="paymentMethod"
              data-testid="field-payment-method"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="online_banking">网银支付</option>
              <option value="cash">现金</option>
              <option v-if="hasLegacyBankTransferMethod" value="bank_transfer">
                对公转账（历史记录）
              </option>
            </select>
          </label>
          <div v-if="isLoanPayment" class="block space-y-1">
            <label for="vc-expected-repay-date" class="block text-xs font-medium text-slate-700">预计归还 / 冲账日期 *</label>
            <DatePicker
              v-model="expectedRepayDate"
              input-id="vc-expected-repay-date"
              :min="repayMinDate"
              :max="maxRepayDate"
              size="sm"
              aria-label="预计归还/冲账日期"
              test-id="field-expected-repay-date"
              @open="refreshTodayDate"
            />
          </div>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">
              开户银行{{ requiresBankInfo ? ' *' : '' }}
            </span>
            <input
              v-model="bankName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.bankName"
              data-testid="field-bank-name"
              :placeholder="requiresBankInfo ? '必填：如招商银行高新支行' : '选填'"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">
              银行账号{{ requiresBankInfo ? ' *' : '' }}
            </span>
            <input
              :value="bankAccount"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              data-testid="field-bank-account"
              :placeholder="requiresBankInfo ? '必填：8–30 位数字（可用空格分隔）' : '选填：8–30 位数字'"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white font-mono"
              @keydown="handleBankAccountKeydown"
              @input="handleBankAccountInput"
              @blur="handleBankAccountBlur"
            />
          </label>
          <label class="sm:col-span-2 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">付款备注</span>
            <input
              v-model="paymentRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-payment-remark"
              placeholder="选填补充说明"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>

        <!-- Corporate transfer specific -->
        <template v-else-if="activeType === 'corporate_transfer'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">收款单位全称 *</span>
            <input
              v-model="transferPayeeName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.payeeName"
              data-testid="field-transfer-payee"
              placeholder="必填：收款公司或对公账户全称"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">开户银行 *</span>
            <input
              v-model="transferBankName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.bankName"
              data-testid="field-transfer-bank-name"
              placeholder="必填：如招商银行高新支行"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">对公银行账号 *</span>
            <input
              :value="transferBankAccount"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              data-testid="field-transfer-bank-account"
              placeholder="必填：8–30 位数字（可用空格分隔）"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white font-mono"
              @keydown="handleBankAccountKeydown"
              @input="handleTransferBankAccountInput"
              @blur="handleTransferBankAccountBlur"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">合同 / 对账单号</span>
            <input
              v-model="transferContractNo"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.contractNo"
              data-testid="field-transfer-contract-no"
              placeholder="选填：关联采购合同或对账单编号"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="sm:col-span-2 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">转账备注</span>
            <input
              v-model="transferRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-transfer-remark"
              placeholder="选填：如附言用途、开票进度说明"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>

        <!-- Payroll specific -->
        <template v-else-if="activeType === 'payroll'">
          <div class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">计薪月份 *</span>
            <div class="grid grid-cols-2 gap-1.5">
              <select
                v-model="payrollYear"
                aria-label="计薪年份"
                data-testid="field-payroll-year"
                class="field-input w-full px-2.5 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              >
                <option v-for="y in payrollYearOptions" :key="y" :value="y">{{ y }}年</option>
              </select>
              <select
                v-model="payrollMonthNum"
                aria-label="计薪月份"
                data-testid="field-payroll-month"
                class="field-input w-full px-2.5 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              >
                <option
                  v-for="m in payrollMonthOptions"
                  :key="m.value"
                  :value="m.value"
                  :disabled="m.disabled"
                >
                  {{ m.label }}
                </option>
              </select>
            </div>
          </div>

          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">发薪人数（人）*</span>
            <input
              :value="payrollHeadcount"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              data-testid="field-payroll-headcount"
              placeholder="例如：25"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              @keydown="handleIntegerKeydown"
              @input="handlePayrollHeadcountInput"
            />
          </label>

          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">发放方式</span>
            <select
              v-model="payrollPaymentMethod"
              data-testid="field-payroll-payment-method"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="bank_transfer">银行代发</option>
              <option value="online_banking">网银转账</option>
              <option value="cash">现金发放</option>
            </select>
          </label>

          <div class="block space-y-1">
            <label for="vc-payroll-pay-date" class="block text-xs font-medium text-slate-700">
              计划发薪日期
            </label>
            <DatePicker
              v-model="payrollPayDate"
              input-id="vc-payroll-pay-date"
              :min="minDate"
              :max="maxPayrollPayDate"
              size="sm"
              aria-label="计划发薪日期"
              test-id="field-payroll-pay-date"
              @open="refreshTodayDate"
            />
          </div>

          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">制表/经办人</span>
            <input
              v-model="payrollHandlerName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-payroll-handler"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>

          <div class="sm:col-span-3 p-3 rounded-sm bg-slate-50 border border-surface-border space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-semibold text-slate-800">
                薪资构成汇总（选填，用于财务与老板核对实发勾稽）
              </span>
              <span
                v-if="hasPayrollGross"
                data-testid="payroll-reconcile-hint"
                class="text-xs tabular-nums font-medium"
                :class="
                  payrollNetDiffCents === 0 ? 'text-emerald-700' : 'text-amber-800'
                "
              >
                <template v-if="payrollNetDiffCents === 0">
                  勾稽一致：应发 − 代扣/扣款 = ¥{{ formatCentsToYuan(payrollCalculatedNetCents) }}
                </template>
                <template v-else>
                  测算实发 ¥{{ formatCentsToYuan(payrollCalculatedNetCents) }}（与明细实发差额 {{ payrollNetDiffCents > 0 ? '+' : '-' }}¥{{ formatCentsToYuan(Math.abs(payrollNetDiffCents)) }}）
                </template>
              </span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <label class="block space-y-1">
                <span class="block text-[11px] text-slate-600">应发合计（元）</span>
                <input
                  :value="payrollGrossYuan"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  data-testid="field-payroll-gross"
                  placeholder="选填"
                  class="field-input w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleMoneyKeydown"
                  @input="handlePayrollMoneyInput('gross', $event)"
                  @blur="handlePayrollMoneyBlur('gross')"
                />
              </label>
              <label class="block space-y-1">
                <span class="block text-[11px] text-slate-600">社保公积金代扣（元）</span>
                <input
                  :value="payrollSocialSecurityYuan"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  data-testid="field-payroll-social"
                  placeholder="选填"
                  class="field-input w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleMoneyKeydown"
                  @input="handlePayrollMoneyInput('social', $event)"
                  @blur="handlePayrollMoneyBlur('social')"
                />
              </label>
              <label class="block space-y-1">
                <span class="block text-[11px] text-slate-600">个税代扣（元）</span>
                <input
                  :value="payrollTaxYuan"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  data-testid="field-payroll-tax"
                  placeholder="选填"
                  class="field-input w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleMoneyKeydown"
                  @input="handlePayrollMoneyInput('tax', $event)"
                  @blur="handlePayrollMoneyBlur('tax')"
                />
              </label>
              <label class="block space-y-1">
                <span class="block text-[11px] text-slate-600">其他扣款（元）</span>
                <input
                  :value="payrollOtherDeductionYuan"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  data-testid="field-payroll-other-deduction"
                  placeholder="选填"
                  class="field-input w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleMoneyKeydown"
                  @input="handlePayrollMoneyInput('otherDeduction', $event)"
                  @blur="handlePayrollMoneyBlur('otherDeduction')"
                />
              </label>
            </div>
          </div>

          <label class="sm:col-span-3 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">薪资备注</span>
            <input
              v-model="payrollRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-payroll-remark"
              placeholder="选填：如含年终绩效、入离职人员折算说明等"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>

        <!-- Performance review specific -->
        <template v-else-if="activeType === 'performance_review'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">被考核员工姓名 *</span>
            <input
              v-model="perfEmployeeName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-perf-employee-name"
              placeholder="填写员工姓名"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">岗位 / 职级</span>
            <input
              v-model="perfPosition"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.position"
              data-testid="field-perf-position"
              placeholder="选填：如高级工程师"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">考核周期</span>
            <select
              v-model="perfCycleType"
              data-testid="field-perf-cycle"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="monthly">月度考核</option>
              <option value="quarterly">季度考核</option>
              <option value="semi_annual">半年度考核</option>
              <option value="annual">年度考核</option>
            </select>
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">考核期间 *</span>
            <input
              v-model="perfReviewPeriod"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.reviewPeriod"
              data-testid="field-perf-period"
              placeholder="如：2026-Q4 / 2026-12"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white font-mono"
              @input="perfPeriodTouched = true"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">考核等级 *</span>
            <select
              v-model="perfGrade"
              data-testid="field-perf-grade"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="S">S 级（卓越 · 推荐系数 1.3）</option>
              <option value="A">A 级（优秀 · 推荐系数 1.15）</option>
              <option value="B">B 级（合格 · 推荐系数 1.0）</option>
              <option value="C">C 级（待改进 · 推荐系数 0.8）</option>
              <option value="D">D 级（不合格 · 推荐系数 0）</option>
            </select>
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">绩效系数</span>
            <input
              :value="perfCoefficient"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              data-testid="field-perf-coefficient"
              placeholder="0～3"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              @keydown="handleDecimalKeydown"
              @input="handlePerfCoeffInput"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">参考绩效奖金（元，选填）</span>
            <input
              :value="perfSuggestedBonusYuan"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              data-testid="field-perf-bonus"
              placeholder="仅作参考，不计入支出"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              @keydown="handleMoneyKeydown"
              @input="handlePerfBonusInput"
              @blur="handlePerfBonusBlur"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">考核评价人</span>
            <input
              v-model="perfEvaluatorName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-perf-evaluator"
              placeholder="选填：如直属主管姓名"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">制表/经办人</span>
            <input
              v-model="perfHandlerName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-perf-handler"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="sm:col-span-3 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">综合评语</span>
            <textarea
              v-model="perfEvaluationSummary"
              rows="2"
              :maxlength="FIELD_MAX_LENGTH.evaluationSummary"
              data-testid="field-perf-summary"
              placeholder="选填：本周期工作亮点、不足及后续改进计划"
              class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="sm:col-span-3 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">备注</span>
            <input
              v-model="perfRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-perf-remark"
              placeholder="选填补充说明"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>

        <!-- Salary adjustment specific -->
        <template v-else-if="activeType === 'salary_adjustment'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">员工姓名 *</span>
            <input
              v-model="salEmployeeName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-sal-employee-name"
              placeholder="填写调薪员工姓名"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">调薪类型 *</span>
            <select
              v-model="salAdjustmentType"
              data-testid="field-sal-type"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            >
              <option value="probation">转正调薪</option>
              <option value="promotion">晋升调薪</option>
              <option value="annual_review">年度普调</option>
              <option value="special">专项调整</option>
              <option value="demotion">降职/岗位调整</option>
            </select>
          </label>
          <div class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">生效月份 *</span>
            <div class="grid grid-cols-2 gap-1.5">
              <select
                v-model="salEffectiveYear"
                aria-label="生效年份"
                data-testid="field-sal-effective-year"
                class="field-input w-full px-2.5 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              >
                <option v-for="y in salEffectiveYearOptions" :key="y" :value="y">{{ y }}年</option>
              </select>
              <select
                v-model="salEffectiveMonthNum"
                aria-label="生效月份"
                data-testid="field-sal-effective-month"
                class="field-input w-full px-2.5 py-2 text-sm border border-surface-border rounded-sm bg-white tabular-nums"
              >
                <option
                  v-for="m in salEffectiveMonthOptions"
                  :key="m.value"
                  :value="m.value"
                  :disabled="m.disabled"
                >
                  {{ m.label }}
                </option>
              </select>
            </div>
          </div>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">现岗位 / 职级</span>
            <input
              v-model="salPosition"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.position"
              data-testid="field-sal-position"
              placeholder="选填：如工程师"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">调整后岗位 / 职级</span>
            <input
              v-model="salNewPosition"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.position"
              data-testid="field-sal-new-position"
              placeholder="选填：如技术主管"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">制表/经办人</span>
            <input
              v-model="salHandlerName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-sal-handler"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="sm:col-span-3 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">调薪依据与说明 *</span>
            <textarea
              v-model="salAdjustmentReason"
              rows="2"
              :maxlength="FIELD_MAX_LENGTH.adjustmentReason"
              data-testid="field-sal-reason"
              placeholder="必填：例如近两季度绩效表现、岗位职责变化或市场薪酬对标说明"
              class="w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="sm:col-span-3 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">备注</span>
            <input
              v-model="salRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-sal-remark"
              placeholder="选填补充说明"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>
      </div>

      <!-- Line Items -->
      <div class="space-y-2 pt-2 border-t border-slate-100">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-sm font-semibold text-slate-900">
              {{
                activeType === 'corporate_transfer'
                  ? '转账款项明细'
                  : activeType === 'payroll'
                    ? '薪资发放明细'
                    : activeType === 'performance_review'
                      ? '考核指标明细'
                      : activeType === 'salary_adjustment'
                        ? '薪资构成调整明细'
                        : '费用明细'
              }}
            </h2>
            <span
              v-if="activeType === 'performance_review'"
              data-testid="perf-weight-sum-hint"
              class="px-2 py-0.5 text-[11px] font-medium rounded-sm border tabular-nums"
              :class="
                perfWeightSum === 100
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              "
            >
              权重合计：{{ perfWeightSum }}%{{ perfWeightSum === 100 ? '' : '（需为 100%）' }}
            </span>
          </div>
          <button
            type="button"
            data-testid="add-item-btn"
            :disabled="items.length >= MAX_VOUCHER_ITEMS"
            class="min-h-[44px] md:min-h-0 px-3 py-1.5 text-xs font-medium text-brand bg-brand-light hover:bg-sky-100 border border-sky-200 rounded-sm disabled:opacity-50"
            @click="addItemRow"
          >
            {{
              activeType === 'performance_review'
                ? '+ 添加考核维度'
                : activeType === 'salary_adjustment'
                  ? '+ 添加薪资项'
                  : '+ 添加明细行'
            }}
          </button>
        </div>

        <div class="space-y-2">
          <div
            v-for="(row, idx) in items"
            :key="row.localId"
            class="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 bg-slate-50 border border-surface-border rounded-sm items-end"
          >
            <template v-if="activeType === 'performance_review'">
              <label class="sm:col-span-3 block space-y-1">
                <span class="block text-[11px] text-slate-600">考核维度 *</span>
                <input
                  v-model="row.category"
                  :data-testid="`item-category-${idx}`"
                  type="text"
                  :maxlength="FIELD_MAX_LENGTH.itemCategory"
                  placeholder="如：核心业绩"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
                />
              </label>
              <label class="sm:col-span-4 block space-y-1">
                <span class="block text-[11px] text-slate-600">考核指标及完成情况说明 *</span>
                <input
                  v-model="row.description"
                  :data-testid="`item-desc-${idx}`"
                  type="text"
                  :maxlength="FIELD_MAX_LENGTH.itemDescription"
                  placeholder="如：按期完成核心项目上线"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
                />
              </label>
              <label class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">权重（%）*</span>
                <input
                  :value="row.weightPct"
                  :data-testid="`item-weight-${idx}`"
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  placeholder="1～100"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleIntegerKeydown"
                  @input="handleItemWeightInput(row, $event)"
                />
              </label>
              <label class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">得分（0～100）*</span>
                <input
                  :value="row.score"
                  :data-testid="`item-score-${idx}`"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="如：92.5"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums font-medium"
                  @keydown="handleDecimalKeydown"
                  @input="handleItemScoreInput(row, $event)"
                />
              </label>
              <div class="sm:col-span-1 flex justify-end">
                <button
                  type="button"
                  class="px-2 py-1.5 text-xs text-red-600 hover:bg-red-50 rounded-sm disabled:opacity-40"
                  :disabled="items.length <= 1"
                  @click="removeItemRow(idx)"
                >
                  删
                </button>
              </div>
            </template>

            <template v-else-if="activeType === 'salary_adjustment'">
              <label class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">薪资项目 *</span>
                <input
                  v-model="row.category"
                  :data-testid="`item-category-${idx}`"
                  type="text"
                  :maxlength="FIELD_MAX_LENGTH.itemCategory"
                  placeholder="如：基本工资"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
                />
              </label>
              <label class="sm:col-span-3 block space-y-1">
                <span class="block text-[11px] text-slate-600">调整说明 *</span>
                <input
                  v-model="row.description"
                  :data-testid="`item-desc-${idx}`"
                  type="text"
                  :maxlength="FIELD_MAX_LENGTH.itemDescription"
                  placeholder="如：晋升主管调档"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
                />
              </label>
              <label class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">调薪前（元）</span>
                <input
                  :value="row.beforeYuan"
                  :data-testid="`item-before-${idx}`"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0.00"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleMoneyKeydown"
                  @input="handleSalItemMoneyInput(row, 'before', $event)"
                  @blur="handleSalItemMoneyBlur(row, 'before')"
                />
              </label>
              <label class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">调薪后（元）</span>
                <input
                  :value="row.afterYuan"
                  :data-testid="`item-after-${idx}`"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0.00"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums font-medium"
                  @keydown="handleMoneyKeydown"
                  @input="handleSalItemMoneyInput(row, 'after', $event)"
                  @blur="handleSalItemMoneyBlur(row, 'after')"
                />
              </label>
              <div class="sm:col-span-2 space-y-1">
                <span class="block text-[11px] text-slate-600">月差额</span>
                <div class="px-2.5 py-1.5 text-xs font-semibold text-brand tabular-nums bg-white border border-slate-200 rounded-sm">
                  {{ formatSignedYuanDelta(getSalRowCents(row).deltaCents) }}
                </div>
              </div>
              <div class="sm:col-span-1 flex justify-end">
                <button
                  type="button"
                  class="px-2 py-1.5 text-xs text-red-600 hover:bg-red-50 rounded-sm disabled:opacity-40"
                  :disabled="items.length <= 1"
                  @click="removeItemRow(idx)"
                >
                  删
                </button>
              </div>
            </template>

            <template v-else>
              <label
                class="block space-y-1"
                :class="activeType === 'payroll' ? 'sm:col-span-2' : 'sm:col-span-3'"
              >
                <span class="block text-[11px] text-slate-600">
                  {{
                    activeType === 'corporate_transfer'
                      ? '款项类别'
                      : activeType === 'payroll'
                        ? '部门 / 薪资项'
                        : '费用类别'
                  }}
                </span>
                <input
                  v-model="row.category"
                  :data-testid="`item-category-${idx}`"
                  type="text"
                  :maxlength="FIELD_MAX_LENGTH.itemCategory"
                  :placeholder="activeType === 'payroll' ? '如：研发部 / 月度工资' : '填写类别'"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
                />
              </label>
              <label
                class="block space-y-1"
                :class="activeType === 'payroll' ? 'sm:col-span-3' : 'sm:col-span-4'"
              >
                <span class="block text-[11px] text-slate-600">
                  {{ activeType === 'payroll' ? '发放说明 *' : '摘要说明 *' }}
                </span>
                <input
                  v-model="row.description"
                  :data-testid="`item-desc-${idx}`"
                  type="text"
                  :maxlength="FIELD_MAX_LENGTH.itemDescription"
                  :placeholder="activeType === 'payroll' ? '如：12月基本工资及绩效' : '具体事由说明'"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
                />
              </label>
              <label v-if="activeType === 'payroll'" class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">人数（选填）</span>
                <input
                  :value="row.quantity"
                  :data-testid="`item-qty-${idx}`"
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  placeholder="如：10"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums"
                  @keydown="handleIntegerKeydown"
                  @input="handleItemQuantityInput(row, $event)"
                />
              </label>
              <div class="sm:col-span-2 block space-y-1">
                <label :for="`vc-item-date-${idx}`" class="block text-[11px] text-slate-600">
                  {{ activeType === 'payroll' ? '日期' : '发生日期' }}
                </label>
                <DatePicker
                  v-model="row.itemDate"
                  :input-id="`vc-item-date-${idx}`"
                  :min="minDate"
                  :max="todayDate"
                  size="xs"
                  aria-label="明细发生日期"
                  :test-id="`item-date-${idx}`"
                  @open="refreshTodayDate"
                />
              </div>
              <label class="sm:col-span-2 block space-y-1">
                <span class="block text-[11px] text-slate-600">
                  {{ activeType === 'payroll' ? '实发金额（元）*' : '金额（元）*' }}
                </span>
                <input
                  :value="row.amountYuan"
                  :data-testid="`item-amount-${idx}`"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0.00"
                  class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white tabular-nums font-medium"
                  @keydown="handleMoneyKeydown"
                  @input="handleItemAmountInput(row, $event)"
                  @blur="handleItemAmountBlur(row)"
                />
              </label>
              <div class="sm:col-span-1 flex justify-end">
                <button
                  type="button"
                  class="px-2 py-1.5 text-xs text-red-600 hover:bg-red-50 rounded-sm disabled:opacity-40"
                  :disabled="items.length <= 1"
                  @click="removeItemRow(idx)"
                >
                  删
                </button>
              </div>
            </template>
          </div>
        </div>
      </div>

      <!-- Live Total & Uppercase Preview -->
      <div
        v-if="activeType === 'performance_review'"
        class="p-3.5 rounded bg-brand-light/70 border border-sky-200 flex flex-wrap items-center justify-between gap-3"
      >
        <div class="space-y-0.5">
          <div class="text-xs text-slate-600">加权综合评分与评定结果</div>
          <div class="flex flex-wrap items-baseline gap-2.5">
            <span class="text-xl font-bold text-brand tabular-nums" data-testid="perf-total-score-preview">
              {{ perfTotalScorePreview }} 分
            </span>
            <span class="text-sm font-medium text-slate-800">
              {{ perfGrade }} 级 · 系数 {{ perfCoefficient || '0' }}
            </span>
            <span v-if="perfBonusCentsPreview > 0" class="text-xs text-slate-600 tabular-nums">
              （参考奖金 ¥{{ formatCentsToYuan(perfBonusCentsPreview) }}）
            </span>
          </div>
        </div>
        <span class="px-2.5 py-1 rounded-sm border bg-white border-sky-200 text-slate-700 text-xs font-medium">
          审批依据单 · 不计入台账支出
        </span>
      </div>

      <div
        v-else-if="activeType === 'salary_adjustment'"
        class="p-3.5 rounded bg-brand-light/70 border border-sky-200 flex flex-wrap items-center justify-between gap-3"
      >
        <div class="space-y-0.5">
          <div class="text-xs text-slate-600">月度薪资调整测算</div>
          <div class="flex flex-wrap items-baseline gap-2.5 tabular-nums">
            <span class="text-xl font-bold text-brand" data-testid="sal-delta-preview">
              {{ formatSignedYuanDelta(salDeltaTotalCents) }}/月
            </span>
            <span class="text-sm font-medium text-slate-800">
              ¥{{ formatCentsToYuan(salBeforeTotalCents) }} → ¥{{ formatCentsToYuan(salAfterTotalCents) }}
            </span>
            <span class="text-xs text-slate-600" data-testid="sal-ratio-preview">
              调幅 {{ formatAdjustmentRatio(salRatioPctPreview) }}
            </span>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="px-2.5 py-1 rounded-sm border bg-white border-sky-200 text-slate-700 font-mono">
            生效 {{ salEffectiveMonth }}
          </span>
          <span class="px-2.5 py-1 rounded-sm border bg-white border-sky-200 text-slate-700 font-medium">
            审批依据单 · 不计入台账支出
          </span>
        </div>
      </div>

      <div v-else class="p-3.5 rounded bg-brand-light/70 border border-sky-200 flex flex-wrap items-center justify-between gap-3">
        <div class="space-y-0.5">
          <div class="text-xs text-slate-600">
            {{
              activeType === 'corporate_transfer'
                ? '合计对公转账金额'
                : activeType === 'payroll'
                  ? '实发工资合计'
                  : isRdOnly
                    ? '合计报销金额'
                    : '合计报销 / 付款金额'
            }}
          </div>
          <div class="flex flex-wrap items-baseline gap-2.5">
            <span class="text-xl font-bold text-brand tabular-nums">
              ¥{{ totalAmountFormatted }}
            </span>
            <span class="text-sm font-medium text-slate-800" data-testid="amount-upper-preview">
              {{ totalAmountUpper }}
            </span>
          </div>
        </div>

        <div
          v-if="activeType === 'travel'"
          class="px-3 py-2 rounded-sm border text-xs"
          :class="
            isNegativeTravelNet
              ? 'bg-amber-50 border-amber-300 text-amber-900'
              : 'bg-white border-sky-200 text-slate-800'
          "
        >
          <span class="font-medium">
            {{ isNegativeTravelNet ? '应退回公司：' : '应补付净额：' }}
          </span>
          <span class="text-sm font-bold tabular-nums">
            ¥{{ formatCentsToYuan(Math.abs(travelNetPayableCents)) }}
          </span>
        </div>
        <div
          v-else-if="activeType === 'payroll'"
          class="px-3 py-2 rounded-sm border bg-white border-sky-200 text-slate-800 text-xs flex flex-wrap items-center gap-x-3 gap-y-1"
        >
          <span>计薪 <strong class="font-mono text-slate-900">{{ payrollMonth }}</strong></span>
          <span v-if="payrollHeadcount.trim()">
            发薪 <strong class="tabular-nums text-slate-900">{{ payrollHeadcount }} 人</strong>
          </span>
        </div>
      </div>

      <!-- Invoice Attachments -->
      <div class="space-y-2 pt-2 border-t border-slate-100">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-sm font-semibold text-slate-900">
              {{ activeType === 'payroll' ? '工资明细表与凭证附件' : '发票与凭证附件' }}
            </h2>
            <p class="text-[11px] text-slate-500">
              {{
                activeType === 'payroll'
                  ? '支持上传薪资汇总表/银行代发清单 PDF 或图片；图片自动压缩至 1800px（≤800KB）。'
                  : '图片自动压缩至 1800px（≤800KB）并生成缩略图；电子发票 PDF 将直接原件上传。'
              }}
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="min-h-[44px] px-3 py-1.5 text-xs font-medium text-brand bg-white border border-brand rounded-sm hover:bg-brand-light"
              :disabled="compressing"
              @click="handleNativeCameraCapture"
            >
              拍照 / 相册选择
            </button>
            <label class="min-h-[44px] inline-flex items-center px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-50 cursor-pointer">
              <span>选择图片 / PDF</span>
              <input
                ref="fileInputRef"
                data-testid="invoice-file-input"
                type="file"
                accept="image/*,application/pdf"
                multiple
                class="sr-only"
                @change="handleFileSelect"
              />
            </label>
          </div>
        </div>

        <p v-if="compressing" class="text-xs text-brand">正在压缩处理发票图片...</p>

        <ul v-if="uploadedAttachments.length > 0 || queuedAttachments.length > 0" class="space-y-1.5">
          <li
            v-for="att in uploadedAttachments"
            :key="att.id"
            class="flex items-center justify-between gap-2 px-3 py-2 text-xs bg-slate-50 border border-surface-border rounded-sm"
          >
            <div class="min-w-0 flex items-center gap-2">
              <span class="px-1.5 py-0.5 text-[10px] rounded-sm bg-emerald-100 text-emerald-800">
                已上传
              </span>
              <span class="truncate font-medium text-slate-800">{{ att.originalName }}</span>
              <span class="text-slate-500 tabular-nums">{{ formatFileSize(att.fileSize) }}</span>
              <span
                v-if="att.duplicateWarning"
                class="px-1.5 py-0.5 text-[10px] rounded-sm bg-amber-100 text-amber-900"
              >
                疑似重复
              </span>
            </div>
            <button
              type="button"
              class="text-red-600 hover:underline shrink-0"
              @click="removeUploadedAttachment(att.id)"
            >
              删除
            </button>
          </li>

          <li
            v-for="q in queuedAttachments"
            :key="q.localId"
            class="flex items-center justify-between gap-2 px-3 py-2 text-xs bg-white border border-dashed border-sky-300 rounded-sm"
          >
            <div class="min-w-0 flex items-center gap-2">
              <img
                v-if="q.previewUrl"
                :src="q.previewUrl"
                :alt="q.filename"
                class="w-8 h-8 object-cover rounded-sm border border-surface-border shrink-0"
              />
              <span
                v-else
                class="px-1.5 py-0.5 text-[10px] rounded-sm bg-sky-100 text-sky-800 shrink-0"
              >
                PDF
              </span>
              <span class="truncate font-medium text-slate-800">{{ q.filename }}</span>
              <span class="text-slate-500 tabular-nums">
                {{ formatFileSize(q.compressedSize) }}
              </span>
            </div>
            <button
              type="button"
              class="text-red-600 hover:underline shrink-0"
              @click="removeQueuedAttachment(q.localId)"
            >
              移除
            </button>
          </li>
        </ul>
      </div>

      <!-- Actions -->
      <div class="flex flex-wrap items-center justify-end gap-3 pt-3 border-t border-slate-100">
        <button
          type="button"
          data-testid="save-draft-btn"
          class="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-50 disabled:opacity-50"
          :disabled="submitting || compressing"
          @click="persistVoucher(false)"
        >
          保存草稿
        </button>
        <button
          type="button"
          data-testid="submit-voucher-btn"
          class="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm disabled:opacity-50"
          :disabled="submitting || compressing"
          @click="persistVoucher(true)"
        >
          {{ submitting ? '提交中...' : editingStatus === 'rejected' ? '保存并重新提交' : '保存并提交审批' }}
        </button>
      </div>
      </div>

      <!-- My Vouchers List Tab Panel -->
      <div
        v-else-if="!isEditPage"
        data-testid="my-vouchers-panel"
        role="tabpanel"
        class="space-y-3"
      >
        <div class="p-3 bg-slate-50/70 border border-surface-border rounded-sm space-y-2.5">
          <form
            novalidate
            data-testid="my-vouchers-filter-form"
            class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-end"
            @submit.prevent="loadMyVouchers({ resetPage: true })"
          >
            <div class="lg:col-span-2">
              <label for="my-filter-status" class="block text-[11px] text-slate-600 mb-1">单据状态</label>
              <select
                id="my-filter-status"
                v-model="myFilterStatus"
                data-testid="my-filter-status"
                class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
              >
                <option value="">全部状态</option>
                <option value="pending_finance">待财务审</option>
                <option value="pending_boss">待老板签</option>
                <option value="approved">已批准归档</option>
                <option value="rejected">已驳回</option>
                <option value="draft">草稿</option>
                <option value="voided">已作废</option>
              </select>
            </div>

            <div v-if="!isRdOnly" class="lg:col-span-2">
              <label for="my-filter-type" class="block text-[11px] text-slate-600 mb-1">单据类型</label>
              <select
                id="my-filter-type"
                v-model="myFilterType"
                data-testid="my-filter-type"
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

            <div :class="isRdOnly ? 'sm:col-span-2 lg:col-span-4' : 'sm:col-span-2 lg:col-span-2'">
              <label for="my-filter-q" class="block text-[11px] text-slate-600 mb-1">关键字</label>
              <input
                id="my-filter-q"
                v-model="myFilterQuery"
                data-testid="my-filter-q"
                type="search"
                :maxlength="FIELD_MAX_LENGTH.searchQuery"
                placeholder="单号 / 事由 / 部门"
                class="w-full px-2.5 py-1.5 text-xs bg-white border border-surface-border rounded-sm"
              />
            </div>

            <div class="lg:col-span-2">
              <label for="my-from-date" class="block text-[11px] text-slate-600 mb-1">发生日期起</label>
              <DatePicker
                v-model="myFromDate"
                input-id="my-from-date"
                :min="minDate"
                :max="myFromDateMax"
                aria-label="发生日期起"
                test-id="my-from-date"
                size="xs"
                @open="refreshTodayDate"
              />
            </div>

            <div class="lg:col-span-2">
              <label for="my-to-date" class="block text-[11px] text-slate-600 mb-1">发生日期止</label>
              <DatePicker
                v-model="myToDate"
                input-id="my-to-date"
                :min="myToDateMin"
                :max="todayDate"
                aria-label="发生日期止"
                test-id="my-to-date"
                size="xs"
                @open="refreshTodayDate"
              />
            </div>

            <div class="sm:col-span-2 lg:col-span-2 flex items-center justify-center gap-2 pt-1 lg:pt-0">
              <button
                type="submit"
                data-testid="my-filter-submit"
                class="px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white bg-brand border border-brand hover:bg-brand-hover hover:border-brand-hover rounded-sm"
              >
                筛选
              </button>
              <button
                type="button"
                data-testid="my-filter-reset"
                class="px-3 py-1.5 text-xs font-medium whitespace-nowrap text-slate-600 bg-white border border-surface-border rounded-sm hover:bg-slate-50"
                @click="resetMyFilters"
              >
                重置
              </button>
            </div>
          </form>

          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <div class="flex flex-wrap items-center gap-1.5">
              <span>快捷日期：</span>
              <button
                v-for="preset in DATE_RANGE_PRESETS"
                :key="preset.key"
                type="button"
                :data-testid="`my-date-preset-${preset.key}`"
                class="px-2 py-0.5 border border-surface-border rounded-sm bg-white text-slate-700 hover:bg-slate-100 hover:border-slate-300"
                @click="applyMyDatePreset(preset.key)"
              >
                {{ preset.label }}
              </button>
            </div>
            <span v-if="hasActiveMyFilters" data-testid="my-filter-summary" class="tabular-nums text-slate-600">
              当前筛选：共 <strong class="text-slate-900">{{ myTotal }}</strong> 条
            </span>
          </div>
        </div>

        <div v-if="myVouchers.length === 0" class="text-xs text-slate-500 py-10 text-center space-y-2">
          <p>{{ hasActiveMyFilters ? '未找到符合筛选条件的单据' : '暂无个人提单记录' }}</p>
          <button
            v-if="hasActiveMyFilters"
            type="button"
            data-testid="my-empty-reset-btn"
            class="px-3 py-1 text-xs text-brand border border-brand rounded-sm hover:bg-brand-light"
            @click="resetMyFilters"
          >
            重置筛选
          </button>
        </div>

        <ul v-else class="divide-y divide-slate-100">
          <li
            v-for="v in myVouchers"
            :key="v.id"
            class="py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-mono text-xs font-semibold text-slate-800">{{ v.voucherNo }}</span>
                <span
                  class="px-1.5 py-0.5 text-[11px] font-medium rounded-sm border"
                  :class="VOUCHER_STATUS_BADGE_CLASS[v.status]"
                >
                  {{ VOUCHER_STATUS_LABELS[v.status] }}
                </span>
                <span class="text-xs text-slate-500">{{ VOUCHER_TYPE_LABELS[v.type] }}</span>
              </div>
              <p class="text-sm font-medium text-slate-900 truncate">{{ v.title }}</p>
              <p v-if="v.status === 'rejected' && (v.bossRemark || v.financeRemark)" class="text-xs text-red-700">
                驳回原因：{{ v.bossRemark || v.financeRemark }}
              </p>
              <p class="text-[11px] text-slate-500">
                发生日期 {{ v.occurredDate }} · 更新于 {{ formatDateTimeShort(v.updatedAt) }}
              </p>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <div class="text-right mr-2">
                <span class="block text-sm font-bold text-slate-900 tabular-nums">
                  {{ formatVoucherAmountCell(v).isNonExpenditure ? formatVoucherAmountCell(v).primary : `¥${formatVoucherAmountCell(v).primary}` }}
                </span>
                <span
                  v-if="formatVoucherAmountCell(v).secondary"
                  class="block text-[10px] text-slate-500 tabular-nums"
                >
                  {{ formatVoucherAmountCell(v).secondary }}
                </span>
              </div>
              <button
                v-if="v.status === 'pending_finance' || v.status === 'pending_boss'"
                type="button"
                :data-testid="`my-voucher-withdraw-${v.id}`"
                :disabled="withdrawingId === v.id"
                class="min-h-[44px] md:min-h-0 px-3 py-1 text-xs font-medium text-amber-800 border border-amber-300 rounded-sm hover:bg-amber-50 disabled:opacity-50"
                @click="handleWithdrawVoucher(v)"
              >
                {{ withdrawingId === v.id ? '撤回中...' : '撤回' }}
              </button>
              <RouterLink
                v-if="(v.status === 'draft' || v.status === 'rejected') && (!isRdOnly || v.type === 'expense')"
                :to="`/vouchers/${v.id}/edit`"
                :data-testid="`my-voucher-edit-${v.id}`"
                class="min-h-[44px] md:min-h-0 inline-flex items-center px-3 py-1 text-xs font-medium text-brand border border-brand rounded-sm hover:bg-brand-light"
              >
                编辑
              </RouterLink>
              <button
                v-if="v.status === 'draft' || v.status === 'rejected'"
                type="button"
                class="min-h-[44px] md:min-h-0 px-3 py-1 text-xs text-red-700 border border-red-200 rounded-sm hover:bg-red-50"
                @click="handleVoidVoucher(v)"
              >
                作废
              </button>
              <RouterLink
                :to="`/vouchers/${v.id}`"
                class="min-h-[44px] md:min-h-0 inline-flex items-center px-3 py-1 text-xs text-slate-700 border border-surface-border rounded-sm hover:bg-slate-50"
              >
                详情
              </RouterLink>
            </div>
          </li>
        </ul>

        <div class="-mx-4 -mb-4 pt-2 overflow-hidden rounded-b">
          <PaginationBar
            :total="myTotal"
            :page="myPage"
            :page-size="myPageSize"
            :disabled="loadingMyVouchers"
            @update:page="handleMyPageChange"
            @update:page-size="handleMyPageSizeChange"
          />
        </div>
      </div>
    </section>
  </div>
</template>
