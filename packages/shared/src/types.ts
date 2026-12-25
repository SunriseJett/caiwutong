export type UserRole = 'hr' | 'rd' | 'finance' | 'boss' | 'admin';

export function canCreateVoucherRole(roles: readonly UserRole[]): boolean {
  return roles.includes('hr') || roles.includes('finance') || roles.includes('rd');
}

export function isRdOnlyRole(roles: readonly UserRole[]): boolean {
  return roles.includes('rd') && !roles.includes('hr') && !roles.includes('finance');
}

export type VoucherType =
  | 'expense'
  | 'travel'
  | 'payment'
  | 'corporate_transfer'
  | 'payroll'
  | 'performance_review'
  | 'salary_adjustment';

export const NON_EXPENDITURE_VOUCHER_TYPES: readonly VoucherType[] = [
  'performance_review',
  'salary_adjustment',
];

export function isNonExpenditureVoucherType(type: VoucherType): boolean {
  return NON_EXPENDITURE_VOUCHER_TYPES.includes(type);
}

export const PAYROLL_FAMILY_TYPES: readonly VoucherType[] = [
  'payroll',
  'performance_review',
  'salary_adjustment',
];

export function isPayrollFamilyType(type: VoucherType): boolean {
  return PAYROLL_FAMILY_TYPES.includes(type);
}

export type PerformanceCycleType = 'monthly' | 'quarterly' | 'semi_annual' | 'annual';

export type PerformanceGrade = 'S' | 'A' | 'B' | 'C' | 'D';

export type SalaryAdjustmentType =
  | 'probation'
  | 'promotion'
  | 'annual_review'
  | 'special'
  | 'demotion';

export type VoucherStatus =
  | 'draft'
  | 'pending_finance'
  | 'pending_boss'
  | 'approved'
  | 'paid'
  | 'rejected'
  | 'voided';

export type PaperSize = 'A4_PORTRAIT' | 'A5_LANDSCAPE';

export type AttachmentKind = 'invoice' | 'payment_receipt';

export type ApprovalAction =
  | 'submit'
  | 'withdraw'
  | 'finance_approve'
  | 'finance_reject'
  | 'boss_sign'
  | 'boss_reject'
  | 'mark_paid'
  | 'print'
  | 'void'
  | 'remind';

export type NotificationChannel = 'mock' | 'wecom' | 'webhook' | 'wechat_mp';

export interface UserDTO {
  id: string;
  username: string;
  realName: string;
  phone?: string | null;
  wecomUserId?: string | null;
  roles: UserRole[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VoucherItemDTO {
  id?: string;
  sortOrder?: number;
  category: string;
  description: string;
  itemDate: string;
  quantity?: number | null;
  amountCents: number;
  extra?: Record<string, unknown> | null;
}

export interface AttachmentDTO {
  id: string;
  voucherId: string;
  kind: AttachmentKind;
  originalName: string;
  mimeType: string;
  fileSize: number;
  fileHash: string;
  hasThumb: boolean;
  duplicateWarning?: boolean;
  uploadedBy: string;
  createdAt: string;
}

export interface ApprovalLogDTO {
  id: string;
  voucherId: string;
  operatorId: string;
  operatorName?: string;
  action: ApprovalAction;
  fromStatus: VoucherStatus;
  toStatus: VoucherStatus;
  comment?: string | null;
  createdAt: string;
}

export interface ExpenseFormData {
  actualClaimant?: string;
  attachmentCount?: number;
  remark?: string;
}

export interface TravelFormData {
  actualTraveler?: string;
  reason?: string;
  startDate?: string;
  endDate?: string;
  days?: number;
  destination?: string;
  preBorrowedCents?: number;
  relatedLoanVoucherId?: string | null;
  netPayableCents?: number;
  attachmentCount?: number;
  remark?: string;
}

export interface PaymentFormData {
  paymentType?: 'loan' | 'vendor_payment' | '员工借款' | '对公付款';
  payeeName?: string;
  bankName?: string;
  bankAccount?: string;
  paymentMethod?: 'bank_transfer' | 'online_banking' | 'cash';
  expectedRepayDate?: string;
  remark?: string;
}

export interface CorporateTransferFormData {
  payeeName?: string;
  bankName?: string;
  bankAccount?: string;
  paymentMethod?: 'bank_transfer';
  contractNo?: string;
  remark?: string;
}

export interface PayrollFormData {
  payrollMonth?: string;
  headcount?: number;
  payDate?: string;
  paymentMethod?: 'bank_transfer' | 'online_banking' | 'cash';
  grossAmountCents?: number;
  socialSecurityCents?: number;
  taxCents?: number;
  otherDeductionCents?: number;
  handlerName?: string;
  attachmentCount?: number;
  remark?: string;
}

export interface PerformanceReviewFormData {
  employeeName?: string;
  employeePosition?: string;
  cycleType?: PerformanceCycleType;
  reviewPeriod?: string;
  totalScore?: number;
  grade?: PerformanceGrade;
  performanceCoefficient?: number;
  suggestedBonusCents?: number;
  evaluatorName?: string;
  evaluationSummary?: string;
  handlerName?: string;
  attachmentCount?: number;
  remark?: string;
}

export interface SalaryAdjustmentFormData {
  employeeName?: string;
  employeePosition?: string;
  newPosition?: string;
  adjustmentType?: SalaryAdjustmentType;
  effectiveMonth?: string;
  beforeMonthlyCents?: number;
  afterMonthlyCents?: number;
  deltaMonthlyCents?: number;
  adjustmentRatioPct?: number | null;
  adjustmentReason?: string;
  handlerName?: string;
  attachmentCount?: number;
  remark?: string;
}

export interface VoucherDTO {
  id: string;
  voucherNo: string;
  type: VoucherType;
  templateVersion: string;
  status: VoucherStatus;
  applicantId: string;
  applicantName?: string;
  department: string;
  title: string;
  occurredDate: string;
  totalAmountCents: number;
  totalAmountUpper: string;
  formData: Record<string, unknown>;
  financeReviewerId?: string | null;
  financeReviewerName?: string | null;
  financeReviewedAt?: string | null;
  financeRemark?: string | null;
  bossSignerId?: string | null;
  bossSignerName?: string | null;
  bossSignedAt?: string | null;
  hasBossSignature?: boolean;
  bossRemark?: string | null;
  paidById?: string | null;
  paidByName?: string | null;
  paidAt?: string | null;
  paymentRefNo?: string | null;
  printCount: number;
  lastPrintedAt?: string | null;
  lastRemindedAt?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  items?: VoucherItemDTO[];
  attachments?: AttachmentDTO[];
  approvalLogs?: ApprovalLogDTO[];
}

export interface SystemSettingsDTO {
  companyName: string;
  defaultPaperSize: PaperSize;
  allowSelfApproval: boolean;
  showReprintWatermarkByDefault: boolean;
  notifyChannel: NotificationChannel;
  wecomCorpId?: string;
  wecomAgentId?: string;
  wecomSecretConfigured?: boolean;
  wecomWebhookUrl?: string;
  publicBaseUrl?: string;
  overdueRemindHours: number;
  demoMode?: boolean;
}
