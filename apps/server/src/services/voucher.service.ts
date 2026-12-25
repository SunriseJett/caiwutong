import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  FIELD_MAX_LENGTH,
  MAX_AMOUNT_CENTS,
  MAX_AMOUNT_YUAN_LABEL,
  PERFORMANCE_GRADE_COEFFICIENTS,
  canTransition,
  canUserActOnVoucher,
  centsToChineseUpper,
  computeSalaryAdjustmentRatioPct,
  computeTravelNetPayable,
  computeWeightedPerformanceScore,
  isNonExpenditureVoucherType,
  isRdOnlyRole,
  normalizeBankAccount,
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
  type ApprovalAction,
  type ApprovalLogDTO,
  type AttachmentDTO,
  type BossSignInput,
  type CreateVoucherInput,
  type PerformanceGrade,
  type ReviewActionInput,
  type UpdateVoucherInput,
  type UserDTO,
  type VoucherDTO,
  type VoucherItemDTO,
  type VoucherStatus,
  type VoucherType,
} from '@caiwutong/shared';
import { and, asc, desc, eq, gte, inArray, like, lte, or, sql, type SQL } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import {
  approvalLogs,
  attachments,
  systemSettings,
  users,
  voucherItems,
  vouchers,
  type VoucherRow,
} from '../db/schema.js';
import {
  decodeSignaturePng,
  saveSignaturePngSync,
  StorageValidationError,
} from './storage.service.js';

const VOUCHER_PREFIX_MAP: Record<VoucherType, string> = {
  expense: 'FY',
  travel: 'CL',
  payment: 'FK',
  corporate_transfer: 'DG',
  payroll: 'GZ',
  performance_review: 'JX',
  salary_adjustment: 'TX',
};

const VOUCHER_TYPE_LABELS: Record<VoucherType, string> = {
  expense: '费用报销',
  travel: '差旅报销',
  payment: '付款申请',
  corporate_transfer: '对公转账',
  payroll: '工资单',
  performance_review: '绩效考核',
  salary_adjustment: '薪资调整',
};

const VOUCHER_STATUS_LABELS: Record<VoucherStatus, string> = {
  draft: '草稿',
  pending_finance: '待财务审',
  pending_boss: '待老板签',
  approved: '已批准',
  paid: '已打款',
  rejected: '已驳回',
  voided: '已作废',
};

const ALL_STATUSES: readonly VoucherStatus[] = [
  'draft',
  'pending_finance',
  'pending_boss',
  'approved',
  'paid',
  'rejected',
  'voided',
];

const REMIND_THROTTLE_MS = 30 * 60 * 1000;
const REMINDABLE_STATUSES: ReadonlySet<VoucherStatus> = new Set<VoucherStatus>([
  'pending_finance',
  'pending_boss',
]);

export interface VoucherNotifyEvent {
  event: ApprovalAction;
  voucherId: string;
  voucherNo: string;
  fromStatus: VoucherStatus;
  toStatus: VoucherStatus;
  operatorId: string;
  comment?: string | null;
}

export type VoucherNotifyHook = (event: VoucherNotifyEvent) => void | Promise<void>;

export interface ListVouchersParams {
  status?: VoucherStatus;
  type?: VoucherType;
  q?: string;
  fromDate?: string;
  toDate?: string;
  mine?: boolean;
  page?: number;
  pageSize?: number;
}

export interface ListVouchersResult {
  items: VoucherDTO[];
  total: number;
  totalAmountCents: number;
  page: number;
  pageSize: number;
  statusCounts: Record<VoucherStatus, number>;
}

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export class VoucherError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'VoucherError';
  }
}

function resolveDrizzleDb(dbOrAppDb: AppDb | AppDb['db']): AppDb['db'] {
  return 'db' in dbOrAppDb ? dbOrAppDb.db : dbOrAppDb;
}

/**
 * Generates the next sequential voucher number (`FY/CL/FK-YYYYMMDD-001`) for the given type and date.
 * Must be invoked inside an active SQLite write transaction for atomic increment safety.
 */
export function generateVoucherNo(
  dbOrAppDb: AppDb | AppDb['db'],
  type: VoucherType,
  dateStr: string,
): string {
  const db = resolveDrizzleDb(dbOrAppDb);
  const prefix = VOUCHER_PREFIX_MAP[type];
  const compactDate = dateStr.replace(/-/g, '').trim();
  if (!/^\d{8}$/.test(compactDate)) {
    throw new VoucherError(400, 'VALIDATION_ERROR', `无效的日期格式: ${dateStr}`);
  }

  const basePrefix = `${prefix}-${compactDate}-`;
  const existingRows = db
    .select({ voucherNo: vouchers.voucherNo })
    .from(vouchers)
    .where(like(vouchers.voucherNo, `${basePrefix}%`))
    .all();

  let maxSeq = 0;
  for (const row of existingRows) {
    const suffix = row.voucherNo.slice(basePrefix.length);
    const parsed = Number.parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }

  return `${basePrefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const FORM_DATA_TEXT_LIMITS: Array<[string, string, number]> = [
  ['actualClaimant', '实际报销人', FIELD_MAX_LENGTH.personName],
  ['actualTraveler', '实际出差人', FIELD_MAX_LENGTH.personName],
  ['destination', '出差地点', FIELD_MAX_LENGTH.destination],
  ['reason', '出差事由说明', FIELD_MAX_LENGTH.travelReason],
  ['remark', '备注', FIELD_MAX_LENGTH.remark],
  ['payeeName', '收款人/单位名称', FIELD_MAX_LENGTH.payeeName],
  ['bankName', '开户银行', FIELD_MAX_LENGTH.bankName],
  ['contractNo', '合同/对账单号', FIELD_MAX_LENGTH.contractNo],
  ['handlerName', '经办人', FIELD_MAX_LENGTH.personName],
  ['employeeName', '员工姓名', FIELD_MAX_LENGTH.personName],
  ['employeePosition', '岗位/职级', FIELD_MAX_LENGTH.position],
  ['newPosition', '调整后岗位/职级', FIELD_MAX_LENGTH.position],
  ['reviewPeriod', '考核期间', FIELD_MAX_LENGTH.reviewPeriod],
  ['evaluatorName', '考核评价人', FIELD_MAX_LENGTH.personName],
  ['evaluationSummary', '综合评语', FIELD_MAX_LENGTH.evaluationSummary],
  ['adjustmentReason', '调薪依据与说明', FIELD_MAX_LENGTH.adjustmentReason],
];

const VALID_PAYMENT_METHODS = new Set(['bank_transfer', 'online_banking', 'cash']);
const VALID_PERF_CYCLE_TYPES = new Set(['monthly', 'quarterly', 'semi_annual', 'annual']);
const VALID_PERF_GRADES = new Set(['S', 'A', 'B', 'C', 'D']);
const VALID_SALARY_ADJUSTMENT_TYPES = new Set([
  'probation',
  'promotion',
  'annual_review',
  'special',
  'demotion',
]);

interface NormalizedItemsResult {
  items: VoucherItemDTO[];
  totalAmountCents: number;
  perfTotalScore?: number;
  salaryTotals?: {
    beforeMonthlyCents: number;
    afterMonthlyCents: number;
    deltaMonthlyCents: number;
    adjustmentRatioPct: number | null;
  };
}

function normalizeItemsForType(
  type: VoucherType,
  rawItems: VoucherItemDTO[],
): NormalizedItemsResult {
  if (rawItems.length === 0) {
    throw new VoucherError(400, 'VALIDATION_ERROR', '至少需要一条明细');
  }

  if (type === 'performance_review') {
    const normalized: VoucherItemDTO[] = [];
    const scoreEntries: Array<{ weightPct: number; score: number }> = [];
    let weightSum = 0;

    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i]!;
      if (item.amountCents !== 0) {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '绩效考核单不计支出，明细金额必须为 0',
        );
      }

      const rawWeight = item.extra?.['weightPct'] ?? item.quantity;
      if (typeof rawWeight !== 'number') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          `第 ${i + 1} 项指标权重必须为 1～100 的整数`,
        );
      }
      const wCheck = validatePerformanceWeight(rawWeight);
      if (wCheck.error) {
        throw new VoucherError(400, 'VALIDATION_ERROR', `第 ${i + 1} 项${wCheck.error}`);
      }

      const rawScore = item.extra?.['score'];
      if (typeof rawScore !== 'number') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          `第 ${i + 1} 项指标得分必须为 0～100 的数值（最多 1 位小数）`,
        );
      }
      const sCheck = validatePerformanceScore(rawScore, `第 ${i + 1} 项指标得分`);
      if (sCheck.error) {
        throw new VoucherError(400, 'VALIDATION_ERROR', sCheck.error);
      }

      weightSum += wCheck.weight;
      scoreEntries.push({ weightPct: wCheck.weight, score: sCheck.score });
      normalized.push({
        ...item,
        quantity: wCheck.weight,
        amountCents: 0,
        extra: { weightPct: wCheck.weight, score: sCheck.score },
      });
    }

    if (weightSum !== 100) {
      throw new VoucherError(
        400,
        'VALIDATION_ERROR',
        `考核指标权重合计必须为 100%（当前 ${weightSum}%）`,
      );
    }

    return {
      items: normalized,
      totalAmountCents: 0,
      perfTotalScore: computeWeightedPerformanceScore(scoreEntries),
    };
  }

  if (type === 'salary_adjustment') {
    const normalized: VoucherItemDTO[] = [];
    let beforeSum = 0;
    let afterSum = 0;

    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i]!;
      const rawBefore = item.extra?.['beforeCents'];
      const rawAfter = item.extra?.['afterCents'] ?? item.amountCents;

      if (
        typeof rawBefore !== 'number' ||
        !Number.isInteger(rawBefore) ||
        rawBefore < 0 ||
        rawBefore > MAX_AMOUNT_CENTS
      ) {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          `第 ${i + 1} 项调薪前金额必须为 0～${MAX_AMOUNT_YUAN_LABEL} 元`,
        );
      }
      if (
        typeof rawAfter !== 'number' ||
        !Number.isInteger(rawAfter) ||
        rawAfter < 0 ||
        rawAfter > MAX_AMOUNT_CENTS
      ) {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          `第 ${i + 1} 项调薪后金额必须为 0～${MAX_AMOUNT_YUAN_LABEL} 元`,
        );
      }

      beforeSum += rawBefore;
      afterSum += rawAfter;
      normalized.push({
        ...item,
        quantity: null,
        amountCents: rawAfter,
        extra: {
          beforeCents: rawBefore,
          afterCents: rawAfter,
          deltaCents: rawAfter - rawBefore,
        },
      });
    }

    if (beforeSum > MAX_AMOUNT_CENTS) {
      throw new VoucherError(
        400,
        'VALIDATION_ERROR',
        `调薪前月薪合计不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      );
    }
    if (afterSum > MAX_AMOUNT_CENTS) {
      throw new VoucherError(
        400,
        'VALIDATION_ERROR',
        `调薪后月薪合计不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      );
    }
    if (beforeSum + afterSum <= 0) {
      throw new VoucherError(
        400,
        'VALIDATION_ERROR',
        '调薪前与调薪后月薪不能同时为 0',
      );
    }

    return {
      items: normalized,
      totalAmountCents: 0,
      salaryTotals: {
        beforeMonthlyCents: beforeSum,
        afterMonthlyCents: afterSum,
        deltaMonthlyCents: afterSum - beforeSum,
        adjustmentRatioPct: computeSalaryAdjustmentRatioPct(beforeSum, afterSum),
      },
    };
  }

  let total = 0;
  for (let i = 0; i < rawItems.length; i += 1) {
    if (rawItems[i]!.amountCents <= 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '明细金额必须大于 0');
    }
    total += rawItems[i]!.amountCents;
  }

  return {
    items: rawItems,
    totalAmountCents: total,
  };
}

function normalizeFormDataForType(
  type: VoucherType,
  formData: Record<string, unknown>,
  totalAmountCents: number,
  occurredDate: string,
  derived?: Pick<NormalizedItemsResult, 'perfTotalScore' | 'salaryTotals'>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...formData };

  for (const [key, label, maxLen] of FORM_DATA_TEXT_LIMITS) {
    const raw = next[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') {
      throw new VoucherError(400, 'VALIDATION_ERROR', `${label}格式无效`);
    }
    const trimmed = raw.trim();
    if (trimmed.length > maxLen) {
      throw new VoucherError(400, 'VALIDATION_ERROR', `${label}不能超过 ${maxLen} 字`);
    }
    next[key] = trimmed;
  }

  if (type === 'corporate_transfer') {
    const payeeName = next['payeeName'];
    if (typeof payeeName !== 'string' || payeeName.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '对公转账单据必须填写收款单位全称');
    }

    const bankName = next['bankName'];
    if (typeof bankName !== 'string' || bankName.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '对公转账单据必须填写开户银行');
    }

    const rawBankAccount = next['bankAccount'];
    if (typeof rawBankAccount !== 'string' || rawBankAccount.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '对公转账单据必须填写对公银行账号');
    }
    const bankErr = validateBankAccount(rawBankAccount);
    if (bankErr) {
      throw new VoucherError(400, 'VALIDATION_ERROR', bankErr);
    }
    next['bankAccount'] = normalizeBankAccount(rawBankAccount);
    next['paymentMethod'] = 'bank_transfer';
  }

  const paymentType = next['paymentType'];
  if (type === 'payment') {
    const isLoan = paymentType === 'loan' || paymentType === '员工借款';
    const isVendorPayment = paymentType === 'vendor_payment' || paymentType === '对公付款';

    if (isVendorPayment) {
      const payeeName = next['payeeName'];
      if (typeof payeeName !== 'string' || payeeName.trim().length === 0) {
        throw new VoucherError(400, 'VALIDATION_ERROR', '对公付款单据必须填写收款人/单位名称');
      }
    }

    const rawPaymentMethod = next['paymentMethod'];
    if (rawPaymentMethod !== undefined && rawPaymentMethod !== null && rawPaymentMethod !== '') {
      if (typeof rawPaymentMethod !== 'string' || !VALID_PAYMENT_METHODS.has(rawPaymentMethod)) {
        throw new VoucherError(400, 'VALIDATION_ERROR', '付款方式无效');
      }
      if (rawPaymentMethod === 'bank_transfer' || rawPaymentMethod === 'online_banking') {
        const bankName = next['bankName'];
        if (typeof bankName !== 'string' || bankName.trim().length === 0) {
          throw new VoucherError(400, 'VALIDATION_ERROR', '对公转账/网银支付必须填写开户银行');
        }
        const bankAccount = next['bankAccount'];
        if (typeof bankAccount !== 'string' || bankAccount.trim().length === 0) {
          throw new VoucherError(400, 'VALIDATION_ERROR', '对公转账/网银支付必须填写银行账号');
        }
      }
    }

    const rawBankAccount = next['bankAccount'];
    if (rawBankAccount !== undefined && rawBankAccount !== null && rawBankAccount !== '') {
      if (typeof rawBankAccount !== 'string') {
        throw new VoucherError(400, 'VALIDATION_ERROR', '银行账号需为 8–30 位纯数字');
      }
      if (rawBankAccount.trim().length > 0) {
        const bankErr = validateBankAccount(rawBankAccount);
        if (bankErr) {
          throw new VoucherError(400, 'VALIDATION_ERROR', bankErr);
        }
        next['bankAccount'] = normalizeBankAccount(rawBankAccount);
      } else {
        next['bankAccount'] = '';
      }
    }

    const repayDate = next['expectedRepayDate'];
    if (isLoan) {
      if (typeof repayDate !== 'string' || repayDate.trim().length === 0) {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '借款类型单据必须填写预计归还/冲账日期',
        );
      }
      const repayErr = validateExpectedRepayDate(repayDate.trim(), occurredDate);
      if (repayErr) {
        throw new VoucherError(400, 'VALIDATION_ERROR', repayErr);
      }
      next['expectedRepayDate'] = repayDate.trim();
    } else if (repayDate !== undefined && repayDate !== null && repayDate !== '') {
      if (typeof repayDate !== 'string') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '预计归还/冲账日期不是有效的年月日（需为 YYYY-MM-DD）',
        );
      }
      const trimmedRepay = repayDate.trim();
      if (trimmedRepay.length > 0) {
        const repayErr = validateExpectedRepayDate(trimmedRepay, occurredDate);
        if (repayErr) {
          throw new VoucherError(400, 'VALIDATION_ERROR', repayErr);
        }
        next['expectedRepayDate'] = trimmedRepay;
      }
    }
  }

  if (type === 'travel') {
    const rawPre = next['preBorrowedCents'] ?? 0;
    if (typeof rawPre !== 'number' || !Number.isInteger(rawPre) || rawPre < 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '预借旅费必须为非负整数分');
    }
    if (rawPre > MAX_AMOUNT_CENTS) {
      throw new VoucherError(
        400,
        'VALIDATION_ERROR',
        `预借旅费不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      );
    }
    next['preBorrowedCents'] = rawPre;
    next['netPayableCents'] = computeTravelNetPayable(totalAmountCents, rawPre);

    const rawDays = next['days'];
    if (rawDays !== undefined && rawDays !== null && rawDays !== '') {
      if (typeof rawDays !== 'number') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '出差天数必须为 0.5 的倍数（0.5～365 天）',
        );
      }
      const daysCheck = validateTravelDays(rawDays);
      if (daysCheck.error) {
        throw new VoucherError(400, 'VALIDATION_ERROR', daysCheck.error);
      }
      next['days'] = daysCheck.days;
    }

    const rawStart = next['startDate'];
    const rawEnd = next['endDate'];
    let validStart: string | undefined;
    let validEnd: string | undefined;

    if (rawStart !== undefined && rawStart !== null && rawStart !== '') {
      if (typeof rawStart !== 'string') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '出发日期不是有效的年月日（需为 YYYY-MM-DD）',
        );
      }
      const trimmedStart = rawStart.trim();
      if (trimmedStart.length > 0) {
        const startErr = validateHistoricalDate(trimmedStart, '出发日期');
        if (startErr) {
          throw new VoucherError(400, 'VALIDATION_ERROR', startErr);
        }
        validStart = trimmedStart;
        next['startDate'] = trimmedStart;
      }
    }

    if (rawEnd !== undefined && rawEnd !== null && rawEnd !== '') {
      if (typeof rawEnd !== 'string') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '返回日期不是有效的年月日（需为 YYYY-MM-DD）',
        );
      }
      const trimmedEnd = rawEnd.trim();
      if (trimmedEnd.length > 0) {
        const endErr = validateHistoricalDate(trimmedEnd, '返回日期');
        if (endErr) {
          throw new VoucherError(400, 'VALIDATION_ERROR', endErr);
        }
        validEnd = trimmedEnd;
        next['endDate'] = trimmedEnd;
      }
    }

    if (validStart && validEnd) {
      const rangeErr = validateDateRange(validStart, validEnd, {
        from: '出发日期',
        to: '返回日期',
      });
      if (rangeErr) {
        throw new VoucherError(400, 'VALIDATION_ERROR', rangeErr);
      }
    }
  }

  if (type === 'payroll') {
    const rawMonth = next['payrollMonth'];
    if (typeof rawMonth !== 'string' || rawMonth.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '工资单必须填写计薪月份');
    }
    const trimmedMonth = rawMonth.trim();
    const monthErr = validatePayrollMonth(trimmedMonth);
    if (monthErr) {
      throw new VoucherError(400, 'VALIDATION_ERROR', monthErr);
    }
    next['payrollMonth'] = trimmedMonth;

    const rawHeadcount = next['headcount'];
    if (rawHeadcount === undefined || rawHeadcount === null || rawHeadcount === '') {
      throw new VoucherError(400, 'VALIDATION_ERROR', '工资单必须填写发薪人数');
    }
    if (typeof rawHeadcount !== 'number') {
      throw new VoucherError(400, 'VALIDATION_ERROR', '发薪人数必须为 1～9999 的整数');
    }
    const hcCheck = validatePayrollHeadcount(rawHeadcount);
    if (hcCheck.error) {
      throw new VoucherError(400, 'VALIDATION_ERROR', hcCheck.error);
    }
    next['headcount'] = hcCheck.headcount;

    const rawPaymentMethod = next['paymentMethod'];
    if (rawPaymentMethod === undefined || rawPaymentMethod === null || rawPaymentMethod === '') {
      next['paymentMethod'] = 'bank_transfer';
    } else if (typeof rawPaymentMethod !== 'string' || !VALID_PAYMENT_METHODS.has(rawPaymentMethod)) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '付款方式无效');
    }

    const rawPayDate = next['payDate'];
    if (rawPayDate !== undefined && rawPayDate !== null && rawPayDate !== '') {
      if (typeof rawPayDate !== 'string') {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          '计划发薪日期不是有效的年月日（需为 YYYY-MM-DD）',
        );
      }
      const trimmedPayDate = rawPayDate.trim();
      if (trimmedPayDate.length > 0) {
        const payDateErr = validatePayrollPayDate(trimmedPayDate);
        if (payDateErr) {
          throw new VoucherError(400, 'VALIDATION_ERROR', payDateErr);
        }
        next['payDate'] = trimmedPayDate;
      } else {
        next['payDate'] = '';
      }
    } else {
      next['payDate'] = '';
    }

    const payrollAmountFields: Array<[string, string]> = [
      ['grossAmountCents', '应发合计'],
      ['socialSecurityCents', '个人社保公积金代扣'],
      ['taxCents', '个人所得税代扣'],
      ['otherDeductionCents', '其他扣款'],
    ];
    for (const [key, label] of payrollAmountFields) {
      const rawVal = next[key];
      if (rawVal === undefined || rawVal === null) continue;
      if (typeof rawVal !== 'number' || !Number.isInteger(rawVal) || rawVal < 0) {
        throw new VoucherError(400, 'VALIDATION_ERROR', `${label}必须为非负整数分`);
      }
      if (rawVal > MAX_AMOUNT_CENTS) {
        throw new VoucherError(
          400,
          'VALIDATION_ERROR',
          `${label}不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
        );
      }
    }
  }

  if (type === 'performance_review') {
    const rawEmp = next['employeeName'];
    if (typeof rawEmp !== 'string' || rawEmp.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '绩效考核单必须填写被考核员工姓名');
    }

    const rawPeriod = next['reviewPeriod'];
    if (typeof rawPeriod !== 'string' || rawPeriod.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '绩效考核单必须填写考核期间');
    }

    const rawGrade = next['grade'];
    if (typeof rawGrade !== 'string' || !VALID_PERF_GRADES.has(rawGrade)) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '请选择有效的考核等级（S/A/B/C/D）');
    }
    const grade = rawGrade as PerformanceGrade;

    const rawCycle = next['cycleType'];
    if (rawCycle === undefined || rawCycle === null || rawCycle === '') {
      next['cycleType'] = 'quarterly';
    } else if (typeof rawCycle !== 'string' || !VALID_PERF_CYCLE_TYPES.has(rawCycle)) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '考核周期类型无效');
    }

    const rawCoeff = next['performanceCoefficient'];
    if (rawCoeff === undefined || rawCoeff === null || rawCoeff === '') {
      next['performanceCoefficient'] = PERFORMANCE_GRADE_COEFFICIENTS[grade];
    } else if (typeof rawCoeff !== 'number') {
      throw new VoucherError(400, 'VALIDATION_ERROR', '绩效系数必须为 0～3 的数值（最多 2 位小数）');
    } else {
      const cCheck = validatePerformanceCoefficient(rawCoeff);
      if (cCheck.error) {
        throw new VoucherError(400, 'VALIDATION_ERROR', cCheck.error);
      }
      next['performanceCoefficient'] = cCheck.coefficient;
    }

    const rawBonus = next['suggestedBonusCents'];
    if (rawBonus === undefined || rawBonus === null) {
      next['suggestedBonusCents'] = 0;
    } else if (typeof rawBonus !== 'number' || !Number.isInteger(rawBonus) || rawBonus < 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '参考绩效奖金必须为非负整数分');
    } else if (rawBonus > MAX_AMOUNT_CENTS) {
      throw new VoucherError(
        400,
        'VALIDATION_ERROR',
        `参考绩效奖金不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      );
    }

    if (derived?.perfTotalScore !== undefined) {
      next['totalScore'] = derived.perfTotalScore;
    }
  }

  if (type === 'salary_adjustment') {
    const rawEmp = next['employeeName'];
    if (typeof rawEmp !== 'string' || rawEmp.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '薪资调整单必须填写员工姓名');
    }

    const rawAdjType = next['adjustmentType'];
    if (typeof rawAdjType !== 'string' || !VALID_SALARY_ADJUSTMENT_TYPES.has(rawAdjType)) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '请选择有效的调薪类型');
    }

    const rawEffMonth = next['effectiveMonth'];
    if (typeof rawEffMonth !== 'string' || rawEffMonth.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '薪资调整单必须填写生效月份');
    }
    const effErr = validateEffectiveMonth(rawEffMonth.trim());
    if (effErr) {
      throw new VoucherError(400, 'VALIDATION_ERROR', effErr);
    }
    next['effectiveMonth'] = rawEffMonth.trim();

    const rawReason = next['adjustmentReason'];
    if (typeof rawReason !== 'string' || rawReason.trim().length === 0) {
      throw new VoucherError(400, 'VALIDATION_ERROR', '薪资调整单必须填写调薪依据与说明');
    }

    if (derived?.salaryTotals) {
      next['beforeMonthlyCents'] = derived.salaryTotals.beforeMonthlyCents;
      next['afterMonthlyCents'] = derived.salaryTotals.afterMonthlyCents;
      next['deltaMonthlyCents'] = derived.salaryTotals.deltaMonthlyCents;
      next['adjustmentRatioPct'] = derived.salaryTotals.adjustmentRatioPct;
    }
  }

  return next;
}

function formatPlainYuan(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  return `${sign}${yuan}.${String(fen).padStart(2, '0')}`;
}

function escapeCsvTextCell(raw: string | null | undefined): string {
  const str = raw ?? '';
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function canViewAllVouchers(user: UserDTO): boolean {
  return user.roles.some((r) => r === 'finance' || r === 'boss' || r === 'admin');
}

function extractActualClaimant(
  type: VoucherType,
  formData: Record<string, unknown>,
  applicantName: string,
): string {
  if (type === 'expense' && typeof formData['actualClaimant'] === 'string' && formData['actualClaimant'].trim()) {
    return formData['actualClaimant'].trim();
  }
  if (type === 'travel' && typeof formData['actualTraveler'] === 'string' && formData['actualTraveler'].trim()) {
    return formData['actualTraveler'].trim();
  }
  if (
    (type === 'payment' || type === 'corporate_transfer') &&
    typeof formData['payeeName'] === 'string' &&
    formData['payeeName'].trim()
  ) {
    return formData['payeeName'].trim();
  }
  if (type === 'payroll' && typeof formData['handlerName'] === 'string' && formData['handlerName'].trim()) {
    return formData['handlerName'].trim();
  }
  if (isNonExpenditureVoucherType(type)) {
    if (typeof formData['employeeName'] === 'string' && formData['employeeName'].trim()) {
      return formData['employeeName'].trim();
    }
    if (typeof formData['handlerName'] === 'string' && formData['handlerName'].trim()) {
      return formData['handlerName'].trim();
    }
  }
  return applicantName;
}

export class VoucherService {
  constructor(
    private readonly appDb: AppDb,
    private readonly onNotify?: VoucherNotifyHook,
  ) {}

  private emitNotify(event: VoucherNotifyEvent): void {
    if (!this.onNotify) {
      return;
    }
    queueMicrotask(() => {
      try {
        const maybePromise = this.onNotify?.(event);
        if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
          (maybePromise as Promise<void>).catch(() => {
            // Notification errors must never disrupt committed voucher workflows
          });
        }
      } catch {
        // Ignore synchronous notification hook errors
      }
    });
  }

  private getAllowSelfApproval(): boolean {
    const row = this.appDb.db
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, 'allowSelfApproval'))
      .get();
    return row?.value === 'true';
  }

  private getUserNameMap(userIds: Iterable<string>): Map<string, string> {
    const ids = Array.from(new Set(Array.from(userIds).filter((id) => Boolean(id))));
    const map = new Map<string, string>();
    if (ids.length === 0) {
      return map;
    }
    const rows = this.appDb.db
      .select({ id: users.id, realName: users.realName })
      .from(users)
      .where(inArray(users.id, ids))
      .all();
    for (const row of rows) {
      map.set(row.id, row.realName);
    }
    return map;
  }

  private toVoucherDTO(
    row: VoucherRow,
    userNames: Map<string, string>,
    extras?: {
      items?: VoucherItemDTO[];
      attachments?: AttachmentDTO[];
      approvalLogs?: ApprovalLogDTO[];
    },
  ): VoucherDTO {
    const dto: VoucherDTO = {
      id: row.id,
      voucherNo: row.voucherNo,
      type: row.type,
      templateVersion: row.templateVersion,
      status: row.status,
      applicantId: row.applicantId,
      applicantName: userNames.get(row.applicantId) ?? '',
      department: row.department,
      title: row.title,
      occurredDate: row.occurredDate,
      totalAmountCents: row.totalAmountCents,
      totalAmountUpper: row.totalAmountUpper,
      formData: parseJsonRecord(row.formDataJson),
      financeReviewerId: row.financeReviewerId ?? null,
      financeReviewerName: row.financeReviewerId ? (userNames.get(row.financeReviewerId) ?? null) : null,
      financeReviewedAt: row.financeReviewedAt ?? null,
      financeRemark: row.financeRemark ?? null,
      bossSignerId: row.bossSignerId ?? null,
      bossSignerName: row.bossSignerId ? (userNames.get(row.bossSignerId) ?? null) : null,
      bossSignedAt: row.bossSignedAt ?? null,
      hasBossSignature: Boolean(row.bossSignaturePath),
      bossRemark: row.bossRemark ?? null,
      paidById: row.paidById ?? null,
      paidByName: row.paidById ? (userNames.get(row.paidById) ?? null) : null,
      paidAt: row.paidAt ?? null,
      paymentRefNo: row.paymentRefNo ?? null,
      printCount: row.printCount,
      lastPrintedAt: row.lastPrintedAt ?? null,
      lastRemindedAt: row.lastRemindedAt ?? null,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };

    if (extras?.items !== undefined) {
      dto.items = extras.items;
    }
    if (extras?.attachments !== undefined) {
      dto.attachments = extras.attachments;
    }
    if (extras?.approvalLogs !== undefined) {
      dto.approvalLogs = extras.approvalLogs;
    }

    return dto;
  }

  private loadVoucherOrThrow(id: string): VoucherRow {
    const row = this.appDb.db
      .select()
      .from(vouchers)
      .where(eq(vouchers.id, id))
      .get();

    if (!row) {
      throw new VoucherError(404, 'NOT_FOUND', '报销单不存在');
    }
    return row;
  }

  private insertApprovalLog(params: {
    voucherId: string;
    operatorId: string;
    action: ApprovalAction;
    fromStatus: VoucherStatus;
    toStatus: VoucherStatus;
    comment?: string | null;
    createdAt: string;
  }): void {
    this.appDb.db
      .insert(approvalLogs)
      .values({
        id: crypto.randomUUID(),
        voucherId: params.voucherId,
        operatorId: params.operatorId,
        action: params.action,
        fromStatus: params.fromStatus,
        toStatus: params.toStatus,
        comment: params.comment ?? null,
        createdAt: params.createdAt,
      })
      .run();
  }

  private mapItemRow(item: typeof voucherItems.$inferSelect): VoucherItemDTO {
    return {
      id: item.id,
      sortOrder: item.sortOrder,
      category: item.category,
      description: item.description,
      itemDate: item.itemDate,
      quantity: item.quantity ?? null,
      amountCents: item.amountCents,
      extra: item.extraJson ? parseJsonRecord(item.extraJson) : null,
    };
  }

  private getHydratedById(voucherId: string): VoucherDTO {
    const row = this.loadVoucherOrThrow(voucherId);

    const itemRows = this.appDb.db
      .select()
      .from(voucherItems)
      .where(eq(voucherItems.voucherId, voucherId))
      .orderBy(asc(voucherItems.sortOrder))
      .all();

    const attachmentRows = this.appDb.db
      .select()
      .from(attachments)
      .where(eq(attachments.voucherId, voucherId))
      .orderBy(asc(attachments.createdAt))
      .all();

    const logRows = this.appDb.db
      .select()
      .from(approvalLogs)
      .where(eq(approvalLogs.voucherId, voucherId))
      .orderBy(asc(approvalLogs.createdAt))
      .all();

    const userIds = [
      row.applicantId,
      row.financeReviewerId ?? '',
      row.bossSignerId ?? '',
      row.paidById ?? '',
      ...logRows.map((l) => l.operatorId),
    ];
    const userNames = this.getUserNameMap(userIds);

    const items: VoucherItemDTO[] = itemRows.map((item) => this.mapItemRow(item));

    const attachmentDtos: AttachmentDTO[] = attachmentRows.map((att) => ({
      id: att.id,
      voucherId: att.voucherId,
      kind: att.kind,
      originalName: att.originalName,
      mimeType: att.mimeType,
      fileSize: att.fileSize,
      fileHash: att.fileHash,
      hasThumb: Boolean(att.thumbPath),
      uploadedBy: att.uploadedBy,
      createdAt: att.createdAt,
    }));

    const logs: ApprovalLogDTO[] = logRows.map((log) => ({
      id: log.id,
      voucherId: log.voucherId,
      operatorId: log.operatorId,
      operatorName: userNames.get(log.operatorId) ?? '',
      action: log.action,
      fromStatus: log.fromStatus,
      toStatus: log.toStatus,
      comment: log.comment ?? null,
      createdAt: log.createdAt,
    }));

    return this.toVoucherDTO(row, userNames, {
      items,
      attachments: attachmentDtos,
      approvalLogs: logs,
    });
  }

  private buildListWhereConditions(
    params: ListVouchersParams,
    currentUser: UserDTO,
  ): { preStatusWhere: SQL | undefined; finalWhere: SQL | undefined } {
    const scopeMine = !canViewAllVouchers(currentUser) || params.mine === true;
    const preConditions: SQL[] = [];

    if (scopeMine) {
      preConditions.push(eq(vouchers.applicantId, currentUser.id));
    }
    if (params.type) {
      preConditions.push(eq(vouchers.type, params.type));
    }
    if (params.fromDate) {
      preConditions.push(gte(vouchers.occurredDate, params.fromDate));
    }
    if (params.toDate) {
      preConditions.push(lte(vouchers.occurredDate, params.toDate));
    }
    const keyword = params.q?.trim().toLowerCase() || '';
    if (keyword) {
      const escaped = keyword.replace(/[\\%_]/g, '\\$&');
      const pattern = `%${escaped}%`;
      const keywordCond = or(
        sql`lower(${vouchers.voucherNo}) like ${pattern} escape '\\'`,
        sql`lower(${vouchers.title}) like ${pattern} escape '\\'`,
        sql`lower(${vouchers.department}) like ${pattern} escape '\\'`,
        sql`lower(${vouchers.formDataJson}) like ${pattern} escape '\\'`,
        sql`exists (select 1 from ${users} u where u.id = ${vouchers.applicantId} and lower(u.real_name) like ${pattern} escape '\\')`,
      );
      if (keywordCond) {
        preConditions.push(keywordCond);
      }
    }

    const preStatusWhere = preConditions.length > 0 ? and(...preConditions) : undefined;
    const finalConditions = [...preConditions];

    if (params.status) {
      if (params.status === 'approved') {
        finalConditions.push(inArray(vouchers.status, ['approved', 'paid']));
      } else {
        finalConditions.push(eq(vouchers.status, params.status));
      }
    }

    const finalWhere = finalConditions.length > 0 ? and(...finalConditions) : undefined;
    return { preStatusWhere, finalWhere };
  }

  private queryVouchersInternal(
    params: ListVouchersParams,
    currentUser: UserDTO,
    paginate: boolean,
  ): ListVouchersResult {
    const { preStatusWhere, finalWhere } = this.buildListWhereConditions(params, currentUser);

    const statusRows = this.appDb.db
      .select({
        status: vouchers.status,
        cnt: sql<number>`count(*)`,
      })
      .from(vouchers)
      .where(preStatusWhere)
      .groupBy(vouchers.status)
      .all();

    const statusCounts: Record<VoucherStatus, number> = {
      draft: 0,
      pending_finance: 0,
      pending_boss: 0,
      approved: 0,
      paid: 0,
      rejected: 0,
      voided: 0,
    };

    for (const row of statusRows) {
      if (ALL_STATUSES.includes(row.status)) {
        statusCounts[row.status] = Number(row.cnt) || 0;
      }
    }

    const aggRow = this.appDb.db
      .select({
        total: sql<number>`count(*)`,
        totalAmountCents: sql<number>`coalesce(sum(case when ${vouchers.type} in ('performance_review', 'salary_adjustment') then 0 else ${vouchers.totalAmountCents} end), 0)`,
      })
      .from(vouchers)
      .where(finalWhere)
      .get();

    const total = Number(aggRow?.total) || 0;
    const totalAmountCents = Number(aggRow?.totalAmountCents) || 0;

    const rawPageSize = params.pageSize ?? DEFAULT_PAGE_SIZE;
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(rawPageSize)));
    const page = Math.max(1, Math.trunc(params.page ?? 1));

    const baseQuery = this.appDb.db
      .select()
      .from(vouchers)
      .where(finalWhere)
      .orderBy(desc(vouchers.createdAt), desc(vouchers.voucherNo));

    const rows = paginate
      ? baseQuery.limit(pageSize).offset((page - 1) * pageSize).all()
      : baseQuery.all();

    const userIds: string[] = [];
    for (const r of rows) {
      userIds.push(r.applicantId);
      if (r.financeReviewerId) userIds.push(r.financeReviewerId);
      if (r.bossSignerId) userIds.push(r.bossSignerId);
      if (r.paidById) userIds.push(r.paidById);
    }
    const userNames = this.getUserNameMap(userIds);

    const items = rows.map((row) => this.toVoucherDTO(row, userNames));

    return {
      items,
      total,
      totalAmountCents,
      page: paginate ? page : 1,
      pageSize: paginate ? pageSize : total || pageSize,
      statusCounts,
    };
  }

  /**
   * Lists vouchers scoped by caller role and query filters using SQL filtering,
   * pagination, and aggregated per-status counts (line items omitted for list performance).
   */
  list(params: ListVouchersParams, currentUser: UserDTO): ListVouchersResult {
    return this.queryVouchersInternal(params, currentUser, true);
  }

  /**
   * Retrieves a single voucher with items, attachments, and chronological approval logs.
   */
  getById(id: string, currentUser: UserDTO): VoucherDTO {
    const dto = this.getHydratedById(id);
    if (!canViewAllVouchers(currentUser) && dto.applicantId !== currentUser.id) {
      throw new VoucherError(403, 'FORBIDDEN', '无权查看他人提交的单据');
    }
    return dto;
  }

  /**
   * Creates a new voucher (as `draft` or immediately submitted as `pending_finance`).
   */
  create(input: CreateVoucherInput, currentUser: UserDTO): VoucherDTO {
    if (isRdOnlyRole(currentUser.roles) && input.type !== 'expense') {
      throw new VoucherError(403, 'FORBIDDEN', '研发部角色仅允许填报日常报销单据');
    }

    const normalizedItemsResult = normalizeItemsForType(input.type, input.items);
    const totalAmountCents = isNonExpenditureVoucherType(input.type)
      ? 0
      : normalizedItemsResult.totalAmountCents;
    const totalAmountUpper = centsToChineseUpper(totalAmountCents);
    const normalizedFormData = normalizeFormDataForType(
      input.type,
      input.formData ?? {},
      totalAmountCents,
      input.occurredDate,
      normalizedItemsResult,
    );

    const voucherId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const initialStatus: VoucherStatus = input.submitImmediately ? 'pending_finance' : 'draft';

    const createdNo = this.appDb.sqlite.transaction(() => {
      const voucherNo = generateVoucherNo(this.appDb, input.type, input.occurredDate);

      this.appDb.db
        .insert(vouchers)
        .values({
          id: voucherId,
          voucherNo,
          type: input.type,
          templateVersion: 'v1',
          status: initialStatus,
          applicantId: currentUser.id,
          department: input.department,
          title: input.title,
          occurredDate: input.occurredDate,
          totalAmountCents,
          totalAmountUpper,
          formDataJson: JSON.stringify(normalizedFormData),
          financeReviewerId: null,
          financeReviewedAt: null,
          financeRemark: null,
          bossSignerId: null,
          bossSignedAt: null,
          bossSignaturePath: null,
          bossRemark: null,
          paidById: null,
          paidAt: null,
          paymentRefNo: null,
          printCount: 0,
          lastPrintedAt: null,
          lastRemindedAt: null,
          version: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      normalizedItemsResult.items.forEach((item, idx) => {
        this.appDb.db
          .insert(voucherItems)
          .values({
            id: crypto.randomUUID(),
            voucherId,
            sortOrder: idx,
            category: item.category,
            description: item.description,
            itemDate: item.itemDate,
            quantity: item.quantity ?? null,
            amountCents: item.amountCents,
            extraJson: item.extra ? JSON.stringify(item.extra) : null,
          })
          .run();
      });

      if (input.submitImmediately) {
        this.insertApprovalLog({
          voucherId,
          operatorId: currentUser.id,
          action: 'submit',
          fromStatus: 'draft',
          toStatus: 'pending_finance',
          comment: null,
          createdAt: nowIso,
        });
      }

      return voucherNo;
    }).immediate();

    if (input.submitImmediately) {
      this.emitNotify({
        event: 'submit',
        voucherId,
        voucherNo: createdNo,
        fromStatus: 'draft',
        toStatus: 'pending_finance',
        operatorId: currentUser.id,
      });
    }

    return this.getHydratedById(voucherId);
  }

  /**
   * Updates a `draft` or `rejected` voucher owned by the caller, enforcing post-submit freeze and optimistic locking.
   */
  update(id: string, input: UpdateVoucherInput, currentUser: UserDTO): VoucherDTO {
    this.appDb.sqlite.transaction(() => {
      const existing = this.loadVoucherOrThrow(id);

      if (existing.applicantId !== currentUser.id) {
        throw new VoucherError(403, 'FORBIDDEN', '只有申请人本人可以修改单据');
      }

      if (existing.status !== 'draft' && existing.status !== 'rejected') {
        throw new VoucherError(409, 'CONFLICT', '单据已提交或锁定，当前状态禁止修改');
      }

      if (input.version !== undefined && input.version !== existing.version) {
        throw new VoucherError(409, 'CONFLICT', '单据版本已变更，请刷新后重试');
      }

      const nextType = input.type ?? existing.type;
      if (isRdOnlyRole(currentUser.roles) && nextType !== 'expense') {
        throw new VoucherError(403, 'FORBIDDEN', '研发部角色仅允许编辑日常报销单据');
      }
      const itemsToValidate: VoucherItemDTO[] =
        input.items !== undefined
          ? input.items
          : this.appDb.db
              .select()
              .from(voucherItems)
              .where(eq(voucherItems.voucherId, id))
              .orderBy(asc(voucherItems.sortOrder))
              .all()
              .map((item) => this.mapItemRow(item));

      const normalizedItemsResult = normalizeItemsForType(nextType, itemsToValidate);
      const nextTotalAmountCents = isNonExpenditureVoucherType(nextType)
        ? 0
        : normalizedItemsResult.totalAmountCents;
      const nextTotalAmountUpper = centsToChineseUpper(nextTotalAmountCents);

      const mergedFormData =
        input.formData !== undefined
          ? { ...parseJsonRecord(existing.formDataJson), ...input.formData }
          : parseJsonRecord(existing.formDataJson);

      const nextOccurredDate = input.occurredDate ?? existing.occurredDate;
      const normalizedFormData = normalizeFormDataForType(
        nextType,
        mergedFormData,
        nextTotalAmountCents,
        nextOccurredDate,
        normalizedItemsResult,
      );

      const nowIso = new Date().toISOString();
      const result = this.appDb.db
        .update(vouchers)
        .set({
          type: nextType,
          department: input.department ?? existing.department,
          title: input.title ?? existing.title,
          occurredDate: nextOccurredDate,
          totalAmountCents: nextTotalAmountCents,
          totalAmountUpper: nextTotalAmountUpper,
          formDataJson: JSON.stringify(normalizedFormData),
          version: sql`${vouchers.version} + 1`,
          updatedAt: nowIso,
        })
        .where(and(eq(vouchers.id, id), eq(vouchers.version, existing.version), eq(vouchers.status, existing.status)))
        .run();

      if (result.changes !== 1) {
        throw new VoucherError(409, 'CONFLICT', '单据已被他人修改，请刷新后重试');
      }

      if (input.items !== undefined) {
        this.appDb.db.delete(voucherItems).where(eq(voucherItems.voucherId, id)).run();
        normalizedItemsResult.items.forEach((item, idx) => {
          this.appDb.db
            .insert(voucherItems)
            .values({
              id: crypto.randomUUID(),
              voucherId: id,
              sortOrder: idx,
              category: item.category,
              description: item.description,
              itemDate: item.itemDate,
              quantity: item.quantity ?? null,
              amountCents: item.amountCents,
              extraJson: item.extra ? JSON.stringify(item.extra) : null,
            })
            .run();
        });
      }
    }).immediate();

    return this.getHydratedById(id);
  }

  /**
   * Submits a `draft` or `rejected` voucher for finance review.
   */
  submit(
    id: string,
    input: { version?: number; comment?: string },
    currentUser: UserDTO,
  ): VoucherDTO {
    const transitionInfo = this.appDb.sqlite.transaction(() => {
      const existing = this.loadVoucherOrThrow(id);

      if (existing.applicantId !== currentUser.id) {
        throw new VoucherError(403, 'FORBIDDEN', '只有申请人本人可以提交单据');
      }

      if (!canTransition(existing.status, 'pending_finance')) {
        throw new VoucherError(409, 'CONFLICT', '当前状态的单据不可提交审核');
      }

      if (input.version !== undefined && input.version !== existing.version) {
        throw new VoucherError(409, 'CONFLICT', '单据版本冲突，请刷新后重试');
      }

      const itemExists = this.appDb.db
        .select({ id: voucherItems.id })
        .from(voucherItems)
        .where(eq(voucherItems.voucherId, id))
        .get();

      if (!itemExists) {
        throw new VoucherError(400, 'VALIDATION_ERROR', '至少需要一条费用明细才能提交');
      }

      const nowIso = new Date().toISOString();
      const result = this.appDb.db
        .update(vouchers)
        .set({
          status: 'pending_finance',
          version: sql`${vouchers.version} + 1`,
          updatedAt: nowIso,
        })
        .where(and(eq(vouchers.id, id), eq(vouchers.version, existing.version), eq(vouchers.status, existing.status)))
        .run();

      if (result.changes !== 1) {
        throw new VoucherError(409, 'CONFLICT', '单据状态已变化，请刷新后重试');
      }

      this.insertApprovalLog({
        voucherId: id,
        operatorId: currentUser.id,
        action: 'submit',
        fromStatus: existing.status,
        toStatus: 'pending_finance',
        comment: input.comment ?? null,
        createdAt: nowIso,
      });

      return {
        voucherNo: existing.voucherNo,
        fromStatus: existing.status,
      };
    }).immediate();

    this.emitNotify({
      event: 'submit',
      voucherId: id,
      voucherNo: transitionInfo.voucherNo,
      fromStatus: transitionInfo.fromStatus,
      toStatus: 'pending_finance',
      operatorId: currentUser.id,
      comment: input.comment ?? null,
    });

    return this.getHydratedById(id);
  }

  /**
   * Withdraws a `pending_finance` or `pending_boss` voucher owned by the caller back to `draft`.
   * Clears prior finance review metadata on the voucher row while preserving the audit trail in `approval_logs`.
   */
  withdraw(
    id: string,
    input: { version?: number; comment?: string },
    currentUser: UserDTO,
  ): VoucherDTO {
    const transitionInfo = this.appDb.sqlite.transaction(() => {
      const existing = this.loadVoucherOrThrow(id);

      if (existing.applicantId !== currentUser.id) {
        throw new VoucherError(403, 'FORBIDDEN', '只有申请人本人可以撤回单据');
      }

      if (!canTransition(existing.status, 'draft')) {
        throw new VoucherError(409, 'CONFLICT', '只有待财务审或待老板签状态的单据可以撤回');
      }

      if (input.version !== undefined && input.version !== existing.version) {
        throw new VoucherError(409, 'CONFLICT', '单据版本冲突，请刷新后重试');
      }

      const nowIso = new Date().toISOString();
      const result = this.appDb.db
        .update(vouchers)
        .set({
          status: 'draft',
          financeReviewerId: null,
          financeReviewedAt: null,
          financeRemark: null,
          version: sql`${vouchers.version} + 1`,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(vouchers.id, id),
            eq(vouchers.version, existing.version),
            eq(vouchers.status, existing.status),
          ),
        )
        .run();

      if (result.changes !== 1) {
        throw new VoucherError(409, 'CONFLICT', '单据状态已变化，请刷新后重试');
      }

      this.insertApprovalLog({
        voucherId: id,
        operatorId: currentUser.id,
        action: 'withdraw',
        fromStatus: existing.status,
        toStatus: 'draft',
        comment: input.comment?.trim() || null,
        createdAt: nowIso,
      });

      return {
        voucherNo: existing.voucherNo,
        fromStatus: existing.status,
      };
    }).immediate();

    this.emitNotify({
      event: 'withdraw',
      voucherId: id,
      voucherNo: transitionInfo.voucherNo,
      fromStatus: transitionInfo.fromStatus,
      toStatus: 'draft',
      operatorId: currentUser.id,
      comment: input.comment?.trim() || null,
    });

    return this.getHydratedById(id);
  }

  /**
   * Executes finance review (`approve` -> `pending_boss` or `reject` -> `rejected`) with optimistic lock and anti-self-approval.
   */
  financeReview(id: string, input: ReviewActionInput, currentUser: UserDTO): VoucherDTO {
    const allowSelfApproval = this.getAllowSelfApproval();
    const targetStatus: VoucherStatus = input.action === 'approve' ? 'pending_boss' : 'rejected';
    const logAction: ApprovalAction =
      input.action === 'approve' ? 'finance_approve' : 'finance_reject';

    const transitionInfo = this.appDb.sqlite.transaction(() => {
      const existing = this.loadVoucherOrThrow(id);

      const permission = canUserActOnVoucher({
        operatorId: currentUser.id,
        operatorRoles: currentUser.roles,
        applicantId: existing.applicantId,
        allowSelfApproval,
        requiredRole: 'finance',
      });

      if (!permission.ok) {
        throw new VoucherError(403, 'FORBIDDEN', permission.reason ?? '无权审核该单据');
      }

      if (!canTransition(existing.status, targetStatus)) {
        throw new VoucherError(409, 'CONFLICT', '当前单据状态不允许财务审核');
      }

      if (existing.version !== input.version) {
        throw new VoucherError(409, 'CONFLICT', '单据已被更新，请刷新后重试');
      }

      const nowIso = new Date().toISOString();
      const result = this.appDb.db
        .update(vouchers)
        .set({
          status: targetStatus,
          financeReviewerId: currentUser.id,
          financeReviewedAt: nowIso,
          financeRemark: input.comment ?? null,
          version: sql`${vouchers.version} + 1`,
          updatedAt: nowIso,
        })
        .where(and(eq(vouchers.id, id), eq(vouchers.version, input.version), eq(vouchers.status, existing.status)))
        .run();

      if (result.changes !== 1) {
        throw new VoucherError(409, 'CONFLICT', '单据并发状态冲突，请刷新后重试');
      }

      this.insertApprovalLog({
        voucherId: id,
        operatorId: currentUser.id,
        action: logAction,
        fromStatus: existing.status,
        toStatus: targetStatus,
        comment: input.comment ?? null,
        createdAt: nowIso,
      });

      return {
        voucherNo: existing.voucherNo,
        fromStatus: existing.status,
      };
    }).immediate();

    this.emitNotify({
      event: logAction,
      voucherId: id,
      voucherNo: transitionInfo.voucherNo,
      fromStatus: transitionInfo.fromStatus,
      toStatus: targetStatus,
      operatorId: currentUser.id,
      comment: input.comment ?? null,
    });

    return this.getHydratedById(id);
  }

  /**
   * Executes boss sign-off (`sign`/`approve` -> `approved` with PNG signature persistence, or `reject` -> `rejected`).
   */
  async bossSign(id: string, input: BossSignInput, currentUser: UserDTO): Promise<VoucherDTO> {
    const isReject = input.action === 'reject';
    if (!isReject) {
      try {
        decodeSignaturePng(input.signatureDataUrl ?? '');
      } catch (err) {
        if (err instanceof StorageValidationError) {
          throw new VoucherError(400, 'VALIDATION_ERROR', err.message);
        }
        throw err;
      }
    }

    const allowSelfApproval = this.getAllowSelfApproval();
    const targetStatus: VoucherStatus = isReject ? 'rejected' : 'approved';
    const logAction: ApprovalAction = isReject ? 'boss_reject' : 'boss_sign';
    const plannedSignaturePath = isReject ? null : `signatures/${id}.png`;

    const sigTargetPath = path.resolve(this.appDb.dataDir, 'uploads', 'signatures', `${id}.png`);
    let wroteSigFile = false;
    let transitionInfo: { voucherNo: string; fromStatus: VoucherStatus };

    try {
      transitionInfo = this.appDb.sqlite.transaction(() => {
        const existing = this.loadVoucherOrThrow(id);

        const permission = canUserActOnVoucher({
          operatorId: currentUser.id,
          operatorRoles: currentUser.roles,
          applicantId: existing.applicantId,
          allowSelfApproval,
          requiredRole: 'boss',
        });

        if (!permission.ok) {
          throw new VoucherError(403, 'FORBIDDEN', permission.reason ?? '无权签批该单据');
        }

        if (!canTransition(existing.status, targetStatus)) {
          throw new VoucherError(409, 'CONFLICT', '当前单据状态不允许老板签批');
        }

        if (existing.version !== input.version) {
          throw new VoucherError(409, 'CONFLICT', '单据已被他人处理，请刷新后重试');
        }

        const nowIso = new Date().toISOString();
        const result = this.appDb.db
          .update(vouchers)
          .set({
            status: targetStatus,
            bossSignerId: currentUser.id,
            bossSignedAt: nowIso,
            bossSignaturePath: isReject ? existing.bossSignaturePath : plannedSignaturePath,
            bossRemark: input.comment ?? null,
            version: sql`${vouchers.version} + 1`,
            updatedAt: nowIso,
          })
          .where(and(eq(vouchers.id, id), eq(vouchers.version, input.version), eq(vouchers.status, existing.status)))
          .run();

        if (result.changes !== 1) {
          throw new VoucherError(409, 'CONFLICT', '单据并发签批冲突，请刷新后重试');
        }

        this.insertApprovalLog({
          voucherId: id,
          operatorId: currentUser.id,
          action: logAction,
          fromStatus: existing.status,
          toStatus: targetStatus,
          comment: input.comment ?? null,
          createdAt: nowIso,
        });

        if (!isReject) {
          saveSignaturePngSync(this.appDb.dataDir, id, input.signatureDataUrl!);
          wroteSigFile = true;
        }

        return {
          voucherNo: existing.voucherNo,
          fromStatus: existing.status,
        };
      }).immediate();
    } catch (err) {
      if (wroteSigFile) {
        fs.rmSync(sigTargetPath, { force: true });
      }
      throw err;
    }

    this.emitNotify({
      event: logAction,
      voucherId: id,
      voucherNo: transitionInfo.voucherNo,
      fromStatus: transitionInfo.fromStatus,
      toStatus: targetStatus,
      operatorId: currentUser.id,
      comment: input.comment ?? null,
    });

    return this.getHydratedById(id);
  }

  /**
   * Voids a `draft` or `rejected` voucher (allowed for applicant or admin).
   */
  voidVoucher(
    id: string,
    input: { version?: number; comment?: string },
    currentUser: UserDTO,
  ): VoucherDTO {
    const transitionInfo = this.appDb.sqlite.transaction(() => {
      const existing = this.loadVoucherOrThrow(id);

      if (existing.applicantId !== currentUser.id && !currentUser.roles.includes('admin')) {
        throw new VoucherError(403, 'FORBIDDEN', '只有申请人本人或管理员可以作废单据');
      }

      if (!canTransition(existing.status, 'voided')) {
        throw new VoucherError(409, 'CONFLICT', '只有草稿或已驳回状态的单据可以作废');
      }

      if (input.version !== undefined && input.version !== existing.version) {
        throw new VoucherError(409, 'CONFLICT', '单据版本冲突，请刷新后重试');
      }

      const nowIso = new Date().toISOString();
      const result = this.appDb.db
        .update(vouchers)
        .set({
          status: 'voided',
          version: sql`${vouchers.version} + 1`,
          updatedAt: nowIso,
        })
        .where(and(eq(vouchers.id, id), eq(vouchers.version, existing.version), eq(vouchers.status, existing.status)))
        .run();

      if (result.changes !== 1) {
        throw new VoucherError(409, 'CONFLICT', '单据状态已变化，请刷新后重试');
      }

      this.insertApprovalLog({
        voucherId: id,
        operatorId: currentUser.id,
        action: 'void',
        fromStatus: existing.status,
        toStatus: 'voided',
        comment: input.comment ?? null,
        createdAt: nowIso,
      });

      return {
        voucherNo: existing.voucherNo,
        fromStatus: existing.status,
      };
    }).immediate();

    this.emitNotify({
      event: 'void',
      voucherId: id,
      voucherNo: transitionInfo.voucherNo,
      fromStatus: transitionInfo.fromStatus,
      toStatus: 'voided',
      operatorId: currentUser.id,
      comment: input.comment ?? null,
    });

    return this.getHydratedById(id);
  }

  /**
   * Sends a reminder for an active pending/approved voucher with a 30-minute per-voucher throttle.
   */
  remind(
    id: string,
    input: { comment?: string },
    currentUser: UserDTO,
  ): { ok: true; lastRemindedAt: string; voucher: VoucherDTO } {
    const remindInfo = this.appDb.sqlite.transaction(() => {
      const existing = this.loadVoucherOrThrow(id);

      const canRemind =
        existing.applicantId === currentUser.id ||
        currentUser.roles.includes('finance') ||
        currentUser.roles.includes('admin');
      if (!canRemind) {
        throw new VoucherError(403, 'FORBIDDEN', '无权催办此单据');
      }

      if (!REMINDABLE_STATUSES.has(existing.status)) {
        throw new VoucherError(409, 'CONFLICT', '当前状态的单据无需催办');
      }

      const nowMs = Date.now();
      if (existing.lastRemindedAt) {
        const prevMs = Date.parse(existing.lastRemindedAt);
        if (Number.isFinite(prevMs) && nowMs - prevMs < REMIND_THROTTLE_MS) {
          throw new VoucherError(
            429,
            'TOO_MANY_REQUESTS',
            '30 分钟内已催办过该单据，请稍后再试',
          );
        }
      }

      const nowIso = new Date(nowMs).toISOString();
      this.appDb.db
        .update(vouchers)
        .set({
          lastRemindedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(vouchers.id, id))
        .run();

      const comment = input.comment?.trim() || '发起催办提醒';
      this.insertApprovalLog({
        voucherId: id,
        operatorId: currentUser.id,
        action: 'remind',
        fromStatus: existing.status,
        toStatus: existing.status,
        comment,
        createdAt: nowIso,
      });

      return {
        voucherNo: existing.voucherNo,
        status: existing.status,
        nowIso,
        comment,
      };
    }).immediate();

    this.emitNotify({
      event: 'remind',
      voucherId: id,
      voucherNo: remindInfo.voucherNo,
      fromStatus: remindInfo.status,
      toStatus: remindInfo.status,
      operatorId: currentUser.id,
      comment: remindInfo.comment,
    });

    return {
      ok: true,
      lastRemindedAt: remindInfo.nowIso,
      voucher: this.getHydratedById(id),
    };
  }

  /**
   * Exports filtered vouchers into a UTF-8 BOM CSV ledger with explicit gross, pre-borrowed, and net columns.
   */
  exportLedgerCsv(
    params: ListVouchersParams,
    currentUser: UserDTO,
  ): { csv: string; filename: string } {
    if (!canViewAllVouchers(currentUser)) {
      throw new VoucherError(403, 'FORBIDDEN', '权限不足，仅财务、老板或管理员可导出台账');
    }

    const { items } = this.queryVouchersInternal(params, currentUser, false);
    const headers = [
      '单号',
      '类型',
      '状态',
      '申请人',
      '实际报销人',
      '部门',
      '事由',
      '发生日期',
      '费用总额(元)',
      '预借抵扣(元)',
      '实付/应退净额(元)',
      '财务审核人',
      '老板签字人',
      '批准/归档时间',
      '备注',
    ];

    const lines: string[] = [headers.map((h) => escapeCsvTextCell(h)).join(',')];

    for (const v of items) {
      const formData = v.formData ?? {};
      const isNonExp = isNonExpenditureVoucherType(v.type);
      const grossAmountCents = isNonExp ? 0 : v.totalAmountCents;
      const preBorrowedCents =
        v.type === 'travel' && typeof formData['preBorrowedCents'] === 'number'
          ? formData['preBorrowedCents']
          : 0;
      const netPayableCents = isNonExp
        ? 0
        : v.type === 'travel'
          ? typeof formData['netPayableCents'] === 'number'
            ? formData['netPayableCents']
            : computeTravelNetPayable(v.totalAmountCents, preBorrowedCents)
          : v.totalAmountCents;

      const actualClaimant = extractActualClaimant(v.type, formData, v.applicantName ?? '');
      const remarkText = typeof formData['remark'] === 'string' ? formData['remark'].trim() : '';
      let nonExpSummary = '';
      if (v.type === 'performance_review') {
        const period = typeof formData['reviewPeriod'] === 'string' ? formData['reviewPeriod'].trim() : '—';
        const score = typeof formData['totalScore'] === 'number' ? formData['totalScore'] : '—';
        const grade = typeof formData['grade'] === 'string' ? formData['grade'].trim() : '—';
        nonExpSummary = `[不计支出] 考核期间 ${period} / 得分 ${score} / 等级 ${grade}`;
      } else if (v.type === 'salary_adjustment') {
        const beforeCents =
          typeof formData['beforeMonthlyCents'] === 'number' ? formData['beforeMonthlyCents'] : 0;
        const afterCents =
          typeof formData['afterMonthlyCents'] === 'number' ? formData['afterMonthlyCents'] : 0;
        const deltaCents =
          typeof formData['deltaMonthlyCents'] === 'number'
            ? formData['deltaMonthlyCents']
            : afterCents - beforeCents;
        const signedDelta = `${deltaCents >= 0 ? '+' : ''}${formatPlainYuan(deltaCents)}`;
        const effMonth =
          typeof formData['effectiveMonth'] === 'string' ? formData['effectiveMonth'].trim() : '—';
        nonExpSummary = `[不计支出] 调薪 ${formatPlainYuan(beforeCents)}→${formatPlainYuan(afterCents)} (${signedDelta}) / 生效 ${effMonth}`;
      }
      const paymentAndRemark = [nonExpSummary, v.paymentRefNo, remarkText].filter(Boolean).join(' / ');

      const rowCells = [
        escapeCsvTextCell(v.voucherNo),
        escapeCsvTextCell(VOUCHER_TYPE_LABELS[v.type]),
        escapeCsvTextCell(VOUCHER_STATUS_LABELS[v.status]),
        escapeCsvTextCell(v.applicantName),
        escapeCsvTextCell(actualClaimant),
        escapeCsvTextCell(v.department),
        escapeCsvTextCell(v.title),
        escapeCsvTextCell(v.occurredDate),
        formatPlainYuan(grossAmountCents),
        formatPlainYuan(preBorrowedCents),
        formatPlainYuan(netPayableCents),
        escapeCsvTextCell(v.financeReviewerName),
        escapeCsvTextCell(v.bossSignerName),
        escapeCsvTextCell(v.bossSignedAt ?? v.paidAt),
        escapeCsvTextCell(paymentAndRemark),
      ];

      lines.push(rowCells.join(','));
    }

    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return {
      csv: `\uFEFF${lines.join('\r\n')}\r\n`,
      filename: `ledger-${today}.csv`,
    };
  }
}
