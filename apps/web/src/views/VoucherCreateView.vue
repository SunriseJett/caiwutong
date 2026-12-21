<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import {
  FIELD_MAX_LENGTH,
  MAX_REPAY_YEARS_AHEAD,
  MAX_VOUCHER_ATTACHMENTS,
  MAX_VOUCHER_ITEMS,
  MIN_ALLOWED_DATE,
  addYearsClamped,
  calculateInclusiveDays,
  centsToChineseUpper,
  computeTravelNetPayable,
  formatCentsToYuan,
  getTodayDateString,
  isValidCalendarDate,
  normalizeBankAccount,
  normalizeNonNegativeYuanOnBlur,
  parseStrictNonNegativeYuanToCents,
  sanitizeBankAccountInput,
  sanitizeNonNegativeYuanInput,
  sanitizeTravelDaysInput,
  validateAttachmentFileMeta,
  validateBankAccount,
  validateDateRange,
  validateExpectedRepayDate,
  validateHistoricalDate,
  validateTravelDays,
  type AttachmentDTO,
  type VoucherDTO,
  type VoucherItemDTO,
  type VoucherStatus,
  type VoucherType,
} from '@caiwutong/shared';
import { ApiError, apiFetch, isNativeApp } from '../lib/api';
import { useAuthStore } from '../lib/auth-store';
import { compressInvoiceImage, isPdfFile } from '../lib/image-compress';
import {
  VOUCHER_STATUS_BADGE_CLASS,
  VOUCHER_STATUS_LABELS,
  VOUCHER_TYPE_LABELS,
  formatDateTimeShort,
  formatFileSize,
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

const DEFAULT_CATEGORIES: Record<VoucherType, string[]> = {
  expense: ['办公费', '招待费', '邮电通讯费', '水电物业费', '其他费用'],
  travel: ['交通费', '住宿费', '出差补贴', '餐饮费', '其他差旅费'],
  payment: ['员工借款', '采购货款', '服务外包费', '租金/押金', '其他付款'],
  corporate_transfer: ['采购货款', '服务外包费', '房租物业费', '广告推广费', '其他对公款项'],
  other: ['杂项支出', '押金/保证金', '税费/规费', '补贴/福利', '其他事项'],
};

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

function createEmptyItem(type: VoucherType): DraftItemRow {
  return {
    localId: nextLocalId('item'),
    category: DEFAULT_CATEGORIES[type][0] ?? '费用',
    description: '',
    itemDate: getTodayDateString(),
    quantity: '1',
    amountYuan: '',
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

function getDefaultDepartment(): string {
  return auth.hasRole('finance') ? '财务部' : DEPARTMENT_OPTIONS[0];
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

// Other specific
const otherHandlerName = ref(auth.user.value?.realName ?? '');
const otherCategory = ref('');
const otherRemark = ref('');

const items = ref<DraftItemRow[]>([createEmptyItem('expense')]);
const uploadedAttachments = ref<AttachmentDTO[]>([]);
const queuedAttachments = ref<QueuedAttachment[]>([]);
const paidLoanVouchers = ref<VoucherDTO[]>([]);
const myVouchers = ref<VoucherDTO[]>([]);
const myTotal = ref(0);
const myPage = ref(1);
const myPageSize = ref(20);
const loadingMyVouchers = ref(false);

const loadingInit = ref(false);
const compressing = ref(false);
const submitting = ref(false);
const errorMsg = ref('');
const successMsg = ref('');
const duplicateWarning = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);
const occurredDateInputRef = ref<HTMLInputElement | null>(null);
const startDateInputRef = ref<HTMLInputElement | null>(null);
const endDateInputRef = ref<HTMLInputElement | null>(null);
const repayDateInputRef = ref<HTMLInputElement | null>(null);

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

let hydratingForm = false;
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
  activeType.value = nextType;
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
  if (nextType === 'other' && !otherHandlerName.value.trim()) {
    otherHandlerName.value = auth.user.value?.realName ?? '';
  }
}

function addItemRow(): void {
  if (items.value.length >= MAX_VOUCHER_ITEMS) {
    errorMsg.value = `单张单据最多添加 ${MAX_VOUCHER_ITEMS} 条费用明细`;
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

async function loadMyVouchers(): Promise<void> {
  const requestUserId = auth.user.value?.id;
  loadingMyVouchers.value = true;
  try {
    const res = await apiFetch<VoucherListResponse>(
      `/api/vouchers?mine=true&page=${myPage.value}&pageSize=${myPageSize.value}`,
    );
    if (auth.user.value?.id !== requestUserId) return;
    if (res.total > 0 && res.items.length === 0 && myPage.value > 1) {
      myPage.value = Math.max(1, Math.ceil(res.total / myPageSize.value));
      void loadMyVouchers();
      return;
    }
    myVouchers.value = res.items;
    myTotal.value = res.total;
  } catch {
    // Non-blocking lookup
  } finally {
    if (auth.user.value?.id === requestUserId) {
      loadingMyVouchers.value = false;
    }
  }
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
    } else {
      otherHandlerName.value = String(fd['handlerName'] ?? v.applicantName ?? '');
      otherCategory.value = String(fd['otherCategory'] ?? '');
      otherRemark.value = String(fd['remark'] ?? '');
    }

    items.value =
      v.items && v.items.length > 0
        ? v.items.map((item) => ({
            localId: nextLocalId('item'),
            category: item.category,
            description: item.description,
            itemDate: item.itemDate,
            quantity: item.quantity !== null && item.quantity !== undefined ? String(item.quantity) : '1',
            amountYuan: `${Math.floor(item.amountCents / 100)}.${String(item.amountCents % 100).padStart(2, '0')}`,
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
    otherHandlerName.value = auth.user.value?.realName ?? '';
    otherCategory.value = '';
    otherRemark.value = '';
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
  resetFormState(true);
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

  if (occurredDateInputRef.value?.validity?.badInput) {
    errorMsg.value = '发生日期不是有效的年月日（需为 YYYY-MM-DD）';
    return null;
  }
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
    const qtyNum = Number(row.quantity);
    parsedItems.push({
      category: row.category.trim(),
      description: row.description.trim(),
      itemDate: itemDateValue,
      quantity: Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : undefined,
      amountCents: parsedAmount.cents,
    });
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
    if (startDateInputRef.value?.validity?.badInput) {
      errorMsg.value = '出发日期不是有效的年月日（需为 YYYY-MM-DD）';
      return null;
    }
    if (endDateInputRef.value?.validity?.badInput) {
      errorMsg.value = '返回日期不是有效的年月日（需为 YYYY-MM-DD）';
      return null;
    }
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
      if (repayDateInputRef.value?.validity?.badInput) {
        errorMsg.value = '预计归还/冲账日期不是有效的年月日（需为 YYYY-MM-DD）';
        return null;
      }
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
  } else {
    const handler = otherHandlerName.value.trim() || auth.user.value?.realName || '';
    const trimmedCategory = otherCategory.value.trim();
    const trimmedRemark = otherRemark.value.trim();
    if (handler.length > FIELD_MAX_LENGTH.personName) {
      errorMsg.value = `经办人不能超过 ${FIELD_MAX_LENGTH.personName} 字`;
      return null;
    }
    if (trimmedCategory.length > FIELD_MAX_LENGTH.otherCategory) {
      errorMsg.value = `事项分类不能超过 ${FIELD_MAX_LENGTH.otherCategory} 字`;
      return null;
    }
    if (trimmedRemark.length > FIELD_MAX_LENGTH.remark) {
      errorMsg.value = `补充说明不能超过 ${FIELD_MAX_LENGTH.remark} 字`;
      return null;
    }
    formData = {
      handlerName: handler,
      otherCategory: trimmedCategory,
      attachmentCount: uploadedAttachments.value.length + queuedAttachments.value.length,
      remark: trimmedRemark,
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

    await loadMyVouchers();
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : err instanceof Error ? err.message : '单据保存失败';
  } finally {
    submitting.value = false;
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
  if (!editing) {
    void loadMyVouchers();
  }
});

watch(
  () => auth.user.value?.id,
  (nextUserId, prevUserId) => {
    if (!nextUserId || nextUserId === prevUserId) {
      return;
    }
    if (!prevUserId) {
      if (!isEditPage.value && !editingId.value && department.value === DEPARTMENT_OPTIONS[0]) {
        department.value = getDefaultDepartment();
      }
      const realName = auth.user.value?.realName ?? '';
      if (!actualClaimant.value && realName) actualClaimant.value = realName;
      if (!actualTraveler.value && realName) actualTraveler.value = realName;
      if (!otherHandlerName.value && realName) otherHandlerName.value = realName;
      return;
    }
    errorMsg.value = '';
    successMsg.value = '';
    paidLoanVouchers.value = [];
    myVouchers.value = [];
    myTotal.value = 0;
    myPage.value = 1;
    resetFormState(false);
    if (!isEditPage.value && (auth.hasRole('hr') || auth.hasRole('finance'))) {
      void loadPaidLoanVouchers();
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
  if (!otherHandlerName.value && auth.user.value?.realName) {
    otherHandlerName.value = auth.user.value.realName;
  }
  void loadPaidLoanVouchers();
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
              {{ editingId ? '编辑报销 / 付款单据' : '新建报销 / 付款单据' }}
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
            支持日常报销、差旅报销、借款/付款、对公转账及其他五类单据，提交后将自动进入财务初审队列。
          </p>
        </div>
        <button
          v-if="editingId || isEditPage"
          type="button"
          data-testid="cancel-edit-btn"
          class="min-h-[44px] md:min-h-0 px-3 py-1.5 text-xs font-medium border border-surface-border rounded-sm text-slate-700 bg-white hover:bg-slate-50"
          @click="resetForm"
        >
          ← 返回单据列表
        </button>
      </header>

      <div
        role="tablist"
        aria-label="单据类型切换"
        class="grid grid-cols-2 sm:grid-cols-5 gap-1.5 bg-slate-100 p-1 rounded"
      >
        <button
          v-for="t in (['expense', 'travel', 'payment', 'corporate_transfer', 'other'] as VoucherType[])"
          :key="t"
          type="button"
          role="tab"
          :data-testid="`type-tab-${t}`"
          :aria-selected="activeType === t"
          :disabled="Boolean(editingId)"
          class="min-h-[44px] px-2 py-2 text-xs sm:text-sm font-medium rounded-sm transition-colors disabled:opacity-60"
          :class="[
            activeType === t
              ? 'bg-white text-brand shadow-sm font-semibold'
              : 'text-slate-600 hover:text-slate-900',
            t === 'other' ? 'col-span-2 sm:col-span-1' : '',
          ]"
          @click="switchType(t)"
        >
          {{ VOUCHER_TYPE_LABELS[t] }}
        </button>
      </div>

      <p
        v-if="activeType === 'other'"
        data-testid="other-scope-hint"
        class="px-3 py-2 text-xs text-slate-600 bg-slate-50 border border-surface-border rounded-sm"
      >
        适用于日常报销、差旅报销、借款/付款及对公转账以外的杂项申请（如押金/保证金、税费规费、零星杂项等）。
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
            placeholder="例如：12 月办公耗材采购 / 杭州客户拜访"
            class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
          />
        </label>
        <label class="block space-y-1">
          <span class="block text-xs font-medium text-slate-700">发生日期 *</span>
          <input
            ref="occurredDateInputRef"
            v-model="occurredDate"
            type="date"
            :min="minDate"
            :max="todayDate"
            data-testid="field-occurred-date"
            class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
          />
        </label>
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
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">出发日期</span>
            <input
              ref="startDateInputRef"
              v-model="startDate"
              type="date"
              :min="minDate"
              :max="travelStartMaxDate"
              data-testid="field-travel-start-date"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">返回日期</span>
            <input
              ref="endDateInputRef"
              v-model="endDate"
              type="date"
              :min="travelEndMinDate"
              :max="todayDate"
              data-testid="field-travel-end-date"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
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
          <label v-if="isLoanPayment" class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">预计归还 / 冲账日期 *</span>
            <input
              ref="repayDateInputRef"
              v-model="expectedRepayDate"
              type="date"
              :min="repayMinDate"
              :max="maxRepayDate"
              data-testid="field-expected-repay-date"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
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

        <!-- Other specific -->
        <template v-else-if="activeType === 'other'">
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">经办人</span>
            <input
              v-model="otherHandlerName"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.personName"
              data-testid="field-other-handler"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="block space-y-1">
            <span class="block text-xs font-medium text-slate-700">事项分类</span>
            <input
              v-model="otherCategory"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.otherCategory"
              data-testid="field-other-category"
              placeholder="选填：如押金/保证金、税费规费、零星杂项"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
          <label class="sm:col-span-3 block space-y-1">
            <span class="block text-xs font-medium text-slate-700">补充说明</span>
            <input
              v-model="otherRemark"
              type="text"
              :maxlength="FIELD_MAX_LENGTH.remark"
              data-testid="field-other-remark"
              placeholder="选填：填写其他事项背景及处理要求"
              class="field-input w-full px-3 py-2 text-sm border border-surface-border rounded-sm bg-white"
            />
          </label>
        </template>
      </div>

      <!-- Line Items -->
      <div class="space-y-2 pt-2 border-t border-slate-100">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-slate-900">
            {{
              activeType === 'corporate_transfer'
                ? '转账款项明细'
                : activeType === 'other'
                  ? '事项 / 金额明细'
                  : '费用明细'
            }}
          </h2>
          <button
            type="button"
            data-testid="add-item-btn"
            :disabled="items.length >= MAX_VOUCHER_ITEMS"
            class="min-h-[44px] md:min-h-0 px-3 py-1.5 text-xs font-medium text-brand bg-brand-light hover:bg-sky-100 border border-sky-200 rounded-sm disabled:opacity-50"
            @click="addItemRow"
          >
            + 添加明细行
          </button>
        </div>

        <div class="space-y-2">
          <div
            v-for="(row, idx) in items"
            :key="row.localId"
            class="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 bg-slate-50 border border-surface-border rounded-sm items-end"
          >
            <label class="sm:col-span-3 block space-y-1">
              <span class="block text-[11px] text-slate-600">
                {{
                  activeType === 'corporate_transfer'
                    ? '款项类别'
                    : activeType === 'other'
                      ? '事项类别'
                      : '费用类别'
                }}
              </span>
              <input
                v-model="row.category"
                :data-testid="`item-category-${idx}`"
                type="text"
                :maxlength="FIELD_MAX_LENGTH.itemCategory"
                placeholder="填写类别"
                class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
              />
            </label>
            <label class="sm:col-span-4 block space-y-1">
              <span class="block text-[11px] text-slate-600">摘要说明 *</span>
              <input
                v-model="row.description"
                :data-testid="`item-desc-${idx}`"
                type="text"
                :maxlength="FIELD_MAX_LENGTH.itemDescription"
                placeholder="具体事由说明"
                class="w-full px-2.5 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
              />
            </label>
            <label class="sm:col-span-2 block space-y-1">
              <span class="block text-[11px] text-slate-600">发生日期</span>
              <input
                v-model="row.itemDate"
                type="date"
                :min="minDate"
                :max="todayDate"
                :data-testid="`item-date-${idx}`"
                class="w-full px-2 py-1.5 text-xs border border-surface-border rounded-sm bg-white"
              />
            </label>
            <label class="sm:col-span-2 block space-y-1">
              <span class="block text-[11px] text-slate-600">金额（元）*</span>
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
          </div>
        </div>
      </div>

      <!-- Live Total & Uppercase Preview -->
      <div class="p-3.5 rounded bg-brand-light/70 border border-sky-200 flex flex-wrap items-center justify-between gap-3">
        <div class="space-y-0.5">
          <div class="text-xs text-slate-600">
            {{
              activeType === 'corporate_transfer'
                ? '合计对公转账金额'
                : activeType === 'other'
                  ? '合计金额'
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
      </div>

      <!-- Invoice Attachments -->
      <div class="space-y-2 pt-2 border-t border-slate-100">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-sm font-semibold text-slate-900">发票与凭证附件</h2>
            <p class="text-[11px] text-slate-500">
              图片自动压缩至 1800px（≤800KB）并生成缩略图；电子发票 PDF 将直接原件上传。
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
    </section>

    <!-- My Vouchers List -->
    <section v-if="!isEditPage" class="bg-white border border-surface-border rounded overflow-hidden">
      <div class="p-4 space-y-3">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-slate-900">我的单据记录</h2>
          <button
            type="button"
            class="px-2.5 py-1 text-xs border border-surface-border rounded-sm text-slate-600 hover:bg-slate-50"
            @click="loadMyVouchers"
          >
            刷新
          </button>
        </div>

        <p v-if="myVouchers.length === 0" class="text-xs text-slate-500 py-4 text-center">
          暂无个人提单记录
        </p>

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
              <span class="text-sm font-bold text-slate-900 tabular-nums mr-2">
                ¥{{ formatCentsToYuan(v.totalAmountCents) }}
              </span>
              <RouterLink
                v-if="v.status === 'draft' || v.status === 'rejected'"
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
      </div>
      <PaginationBar
        :total="myTotal"
        :page="myPage"
        :page-size="myPageSize"
        :disabled="loadingMyVouchers"
        @update:page="handleMyPageChange"
        @update:page-size="handleMyPageSizeChange"
      />
    </section>
  </div>
</template>
