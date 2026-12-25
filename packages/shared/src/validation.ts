import { z } from 'zod';
import {
  FIELD_MAX_LENGTH,
  MAX_VOUCHER_ITEMS,
  WECOM_USER_ID_REGEX,
  validateBankAccount,
  validateChinaMobile,
  validateHttpUrl,
  validatePayrollHeadcount,
  validatePerformanceCoefficient,
  validatePerformanceScore,
  validatePerformanceWeight,
  validateTravelDays,
} from './constraints.js';
import {
  validateDateRange,
  validateEffectiveMonth,
  validateExpectedRepayDate,
  validateHistoricalDate,
  validatePayrollMonth,
  validatePayrollPayDate,
} from './date.js';
import {
  MAX_AMOUNT_CENTS,
  MAX_AMOUNT_YUAN_LABEL,
} from './money.js';
import type { VoucherType } from './types.js';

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

function createHistoricalDateSchema(label: string) {
  return z
    .string()
    .trim()
    .superRefine((val, ctx) => {
      const err = validateHistoricalDate(val, label);
      if (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err,
        });
      }
    });
}

export const userRoleSchema = z.enum(['hr', 'rd', 'finance', 'boss', 'admin']);
export const voucherTypeSchema = z.enum([
  'expense',
  'travel',
  'payment',
  'corporate_transfer',
  'payroll',
  'performance_review',
  'salary_adjustment',
]);
export const paperSizeSchema = z.enum(['A4_PORTRAIT', 'A5_LANDSCAPE']);
export const notifyChannelSchema = z.enum(['mock', 'wecom', 'webhook']);

export const voucherItemSchema = z.object({
  category: z.string().trim().min(1, '费用类别不能为空').max(100),
  description: z.string().trim().min(1, '摘要说明不能为空').max(500),
  itemDate: createHistoricalDateSchema('明细发生日期'),
  quantity: z.number().positive().optional().nullable(),
  amountCents: z
    .number()
    .int('金额必须为整数分')
    .min(0, '明细金额不能为负数')
    .max(MAX_AMOUNT_CENTS, `单条明细金额不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`),
  extra: z.record(z.string(), z.unknown()).optional().nullable(),
});

function validateVoucherItemsForType(
  type: VoucherType | undefined,
  items: Array<z.infer<typeof voucherItemSchema>> | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!type || !items) {
    return;
  }

  if (type === 'performance_review') {
    let weightSum = 0;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      if (item.amountCents !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', i, 'amountCents'],
          message: '绩效考核单不计支出，明细金额必须为 0',
        });
      }

      const rawWeight = item.extra?.['weightPct'] ?? item.quantity;
      if (typeof rawWeight !== 'number') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', i, 'extra', 'weightPct'],
          message: `第 ${i + 1} 项指标权重必须为 1～100 的整数`,
        });
      } else {
        const wCheck = validatePerformanceWeight(rawWeight);
        if (wCheck.error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['items', i, 'extra', 'weightPct'],
            message: `第 ${i + 1} 项${wCheck.error}`,
          });
        } else {
          weightSum += wCheck.weight;
        }
      }

      const rawScore = item.extra?.['score'];
      if (typeof rawScore !== 'number') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', i, 'extra', 'score'],
          message: `第 ${i + 1} 项指标得分必须为 0～100 的数值（最多 1 位小数）`,
        });
      } else {
        const sCheck = validatePerformanceScore(rawScore, `第 ${i + 1} 项指标得分`);
        if (sCheck.error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['items', i, 'extra', 'score'],
            message: sCheck.error,
          });
        }
      }
    }

    if (items.length > 0 && weightSum !== 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: `考核指标权重合计必须为 100%（当前 ${weightSum}%）`,
      });
    }
    return;
  }

  if (type === 'salary_adjustment') {
    let beforeSum = 0;
    let afterSum = 0;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      const rawBefore = item.extra?.['beforeCents'];
      const rawAfter = item.extra?.['afterCents'] ?? item.amountCents;

      if (
        typeof rawBefore !== 'number' ||
        !Number.isInteger(rawBefore) ||
        rawBefore < 0 ||
        rawBefore > MAX_AMOUNT_CENTS
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', i, 'extra', 'beforeCents'],
          message: `第 ${i + 1} 项调薪前金额必须为 0～${MAX_AMOUNT_YUAN_LABEL} 元`,
        });
      } else {
        beforeSum += rawBefore;
      }

      if (
        typeof rawAfter !== 'number' ||
        !Number.isInteger(rawAfter) ||
        rawAfter < 0 ||
        rawAfter > MAX_AMOUNT_CENTS
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', i, 'extra', 'afterCents'],
          message: `第 ${i + 1} 项调薪后金额必须为 0～${MAX_AMOUNT_YUAN_LABEL} 元`,
        });
      } else {
        afterSum += rawAfter;
      }
    }

    if (beforeSum > MAX_AMOUNT_CENTS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: `调薪前月薪合计不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      });
    }
    if (afterSum > MAX_AMOUNT_CENTS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: `调薪后月薪合计不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      });
    }
    if (items.length > 0 && beforeSum + afterSum <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: '调薪前与调薪后月薪不能同时为 0',
      });
    }
    return;
  }

  for (let i = 0; i < items.length; i += 1) {
    if (items[i]!.amountCents <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items', i, 'amountCents'],
        message: '明细金额必须大于 0',
      });
    }
  }
}

function validatePaymentAndTravelFormData(
  type: VoucherType | undefined,
  formData: Record<string, unknown> | undefined,
  occurredDate: string | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!formData) {
    return;
  }

  for (const [key, label, maxLen] of FORM_DATA_TEXT_LIMITS) {
    const raw = formData[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', key],
        message: `${label}格式无效`,
      });
    } else if (raw.trim().length > maxLen) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', key],
        message: `${label}不能超过 ${maxLen} 字`,
      });
    }
  }

  const paymentType = formData['paymentType'];
  const isLoan = paymentType === 'loan' || paymentType === '员工借款';
  const isVendorPayment = paymentType === 'vendor_payment' || paymentType === '对公付款';

  if (type === 'payment' && isVendorPayment) {
    const payeeName = formData['payeeName'];
    if (typeof payeeName !== 'string' || payeeName.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'payeeName'],
        message: '对公付款单据必须填写收款人/单位名称',
      });
    }
  }

  const rawPaymentMethod = formData['paymentMethod'];
  if (
    type === 'payment' &&
    rawPaymentMethod !== undefined &&
    rawPaymentMethod !== null &&
    rawPaymentMethod !== ''
  ) {
    if (typeof rawPaymentMethod !== 'string' || !VALID_PAYMENT_METHODS.has(rawPaymentMethod)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'paymentMethod'],
        message: '付款方式无效',
      });
    } else if (rawPaymentMethod === 'bank_transfer' || rawPaymentMethod === 'online_banking') {
      const bankName = formData['bankName'];
      if (typeof bankName !== 'string' || bankName.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'bankName'],
          message: '对公转账/网银支付必须填写开户银行',
        });
      }
      const bankAccount = formData['bankAccount'];
      if (typeof bankAccount !== 'string' || bankAccount.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'bankAccount'],
          message: '对公转账/网银支付必须填写银行账号',
        });
      }
    }
  }

  if (type === 'corporate_transfer') {
    const payeeName = formData['payeeName'];
    if (typeof payeeName !== 'string' || payeeName.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'payeeName'],
        message: '对公转账单据必须填写收款单位全称',
      });
    }
    const bankName = formData['bankName'];
    if (typeof bankName !== 'string' || bankName.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'bankName'],
        message: '对公转账单据必须填写开户银行',
      });
    }
    const bankAccount = formData['bankAccount'];
    if (typeof bankAccount !== 'string' || bankAccount.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'bankAccount'],
        message: '对公转账单据必须填写对公银行账号',
      });
    }
  }

  const rawBankAccount = formData['bankAccount'];
  if (rawBankAccount !== undefined && rawBankAccount !== null && rawBankAccount !== '') {
    if (typeof rawBankAccount !== 'string') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'bankAccount'],
        message: '银行账号需为 8–30 位纯数字',
      });
    } else if (rawBankAccount.trim().length > 0) {
      const bankErr = validateBankAccount(rawBankAccount);
      if (bankErr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'bankAccount'],
          message: bankErr,
        });
      }
    }
  }

  if ((type === 'payment' || paymentType !== undefined) && isLoan) {
    const repayDate = formData['expectedRepayDate'];
    if (typeof repayDate !== 'string' || repayDate.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'expectedRepayDate'],
        message: '借款类型单据必须填写预计归还/冲账日期',
      });
    } else {
      const repayErr = validateExpectedRepayDate(repayDate.trim(), occurredDate);
      if (repayErr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'expectedRepayDate'],
          message: repayErr,
        });
      }
    }
  } else if (
    (type === 'payment' || formData['expectedRepayDate'] !== undefined) &&
    formData['expectedRepayDate'] !== undefined &&
    formData['expectedRepayDate'] !== null &&
    formData['expectedRepayDate'] !== ''
  ) {
    const repayDate = formData['expectedRepayDate'];
    if (typeof repayDate !== 'string') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'expectedRepayDate'],
        message: '预计归还/冲账日期不是有效的年月日（需为 YYYY-MM-DD）',
      });
    } else if (repayDate.trim().length > 0) {
      const repayErr = validateExpectedRepayDate(repayDate.trim(), occurredDate);
      if (repayErr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'expectedRepayDate'],
          message: repayErr,
        });
      }
    }
  }

  if (
    type === 'travel' ||
    formData['startDate'] !== undefined ||
    formData['endDate'] !== undefined
  ) {
    const rawStart = formData['startDate'];
    const rawEnd = formData['endDate'];
    let validStart: string | undefined;
    let validEnd: string | undefined;

    if (rawStart !== undefined && rawStart !== null && rawStart !== '') {
      if (typeof rawStart !== 'string') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'startDate'],
          message: '出发日期不是有效的年月日（需为 YYYY-MM-DD）',
        });
      } else {
        const trimmed = rawStart.trim();
        if (trimmed.length > 0) {
          const startErr = validateHistoricalDate(trimmed, '出发日期');
          if (startErr) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['formData', 'startDate'],
              message: startErr,
            });
          } else {
            validStart = trimmed;
          }
        }
      }
    }

    if (rawEnd !== undefined && rawEnd !== null && rawEnd !== '') {
      if (typeof rawEnd !== 'string') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'endDate'],
          message: '返回日期不是有效的年月日（需为 YYYY-MM-DD）',
        });
      } else {
        const trimmed = rawEnd.trim();
        if (trimmed.length > 0) {
          const endErr = validateHistoricalDate(trimmed, '返回日期');
          if (endErr) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['formData', 'endDate'],
              message: endErr,
            });
          } else {
            validEnd = trimmed;
          }
        }
      }
    }

    if (validStart && validEnd) {
      const rangeErr = validateDateRange(validStart, validEnd, {
        from: '出发日期',
        to: '返回日期',
      });
      if (rangeErr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'endDate'],
          message: rangeErr,
        });
      }
    }
  }

  if ((type === 'travel' || type === undefined) && formData['preBorrowedCents'] !== undefined) {
    const pre = formData['preBorrowedCents'];
    if (typeof pre !== 'number' || !Number.isInteger(pre) || pre < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'preBorrowedCents'],
        message: '预借旅费必须为非负整数分',
      });
    } else if (pre > MAX_AMOUNT_CENTS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'preBorrowedCents'],
        message: `预借旅费不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
      });
    }
  }

  if (
    type === 'travel' &&
    formData['days'] !== undefined &&
    formData['days'] !== null &&
    formData['days'] !== ''
  ) {
    const daysVal = formData['days'];
    if (typeof daysVal !== 'number') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'days'],
        message: '出差天数必须为 0.5 的倍数（0.5～365 天）',
      });
    } else {
      const daysCheck = validateTravelDays(daysVal);
      if (daysCheck.error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'days'],
          message: daysCheck.error,
        });
      }
    }
  }

  if (type === 'payroll') {
    const rawMonth = formData['payrollMonth'];
    if (typeof rawMonth !== 'string' || rawMonth.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'payrollMonth'],
        message: '工资单必须填写计薪月份',
      });
    } else {
      const monthErr = validatePayrollMonth(rawMonth);
      if (monthErr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'payrollMonth'],
          message: monthErr,
        });
      }
    }

    const rawHeadcount = formData['headcount'];
    if (rawHeadcount === undefined || rawHeadcount === null || rawHeadcount === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'headcount'],
        message: '工资单必须填写发薪人数',
      });
    } else if (typeof rawHeadcount !== 'number') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'headcount'],
        message: '发薪人数必须为 1～9999 的整数',
      });
    } else {
      const hcCheck = validatePayrollHeadcount(rawHeadcount);
      if (hcCheck.error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'headcount'],
          message: hcCheck.error,
        });
      }
    }

    const rawPaymentMethod = formData['paymentMethod'];
    if (rawPaymentMethod !== undefined && rawPaymentMethod !== null && rawPaymentMethod !== '') {
      if (typeof rawPaymentMethod !== 'string' || !VALID_PAYMENT_METHODS.has(rawPaymentMethod)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'paymentMethod'],
          message: '付款方式无效',
        });
      }
    }
  } else {
    const rawMonth = formData['payrollMonth'];
    if (rawMonth !== undefined && rawMonth !== null && rawMonth !== '') {
      if (typeof rawMonth !== 'string') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'payrollMonth'],
          message: '计薪月份格式无效（需为 YYYY-MM）',
        });
      } else {
        const monthErr = validatePayrollMonth(rawMonth);
        if (monthErr) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['formData', 'payrollMonth'],
            message: monthErr,
          });
        }
      }
    }

    const rawHeadcount = formData['headcount'];
    if (rawHeadcount !== undefined && rawHeadcount !== null && rawHeadcount !== '') {
      if (typeof rawHeadcount !== 'number') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'headcount'],
          message: '发薪人数必须为 1～9999 的整数',
        });
      } else {
        const hcCheck = validatePayrollHeadcount(rawHeadcount);
        if (hcCheck.error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['formData', 'headcount'],
            message: hcCheck.error,
          });
        }
      }
    }
  }

  if (type === 'payroll' || formData['payDate'] !== undefined) {
    const rawPayDate = formData['payDate'];
    if (rawPayDate !== undefined && rawPayDate !== null && rawPayDate !== '') {
      if (typeof rawPayDate !== 'string') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'payDate'],
          message: '计划发薪日期不是有效的年月日（需为 YYYY-MM-DD）',
        });
      } else if (rawPayDate.trim().length > 0) {
        const payDateErr = validatePayrollPayDate(rawPayDate.trim());
        if (payDateErr) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['formData', 'payDate'],
            message: payDateErr,
          });
        }
      }
    }
  }

  if (type === 'payroll' || type === undefined) {
    const payrollAmountFields: Array<[string, string]> = [
      ['grossAmountCents', '应发合计'],
      ['socialSecurityCents', '个人社保公积金代扣'],
      ['taxCents', '个人所得税代扣'],
      ['otherDeductionCents', '其他扣款'],
    ];
    for (const [key, label] of payrollAmountFields) {
      const val = formData[key];
      if (val === undefined || val === null) continue;
      if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', key],
          message: `${label}必须为非负整数分`,
        });
      } else if (val > MAX_AMOUNT_CENTS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', key],
          message: `${label}不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
        });
      }
    }
  }

  if (type === 'performance_review') {
    const rawEmp = formData['employeeName'];
    if (typeof rawEmp !== 'string' || rawEmp.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'employeeName'],
        message: '绩效考核单必须填写被考核员工姓名',
      });
    }

    const rawPeriod = formData['reviewPeriod'];
    if (typeof rawPeriod !== 'string' || rawPeriod.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'reviewPeriod'],
        message: '绩效考核单必须填写考核期间',
      });
    }

    const rawGrade = formData['grade'];
    if (typeof rawGrade !== 'string' || !VALID_PERF_GRADES.has(rawGrade)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'grade'],
        message: '请选择有效的考核等级（S/A/B/C/D）',
      });
    }

    const rawCycle = formData['cycleType'];
    if (rawCycle !== undefined && rawCycle !== null && rawCycle !== '') {
      if (typeof rawCycle !== 'string' || !VALID_PERF_CYCLE_TYPES.has(rawCycle)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'cycleType'],
          message: '考核周期类型无效',
        });
      }
    }

    const rawCoeff = formData['performanceCoefficient'];
    if (rawCoeff !== undefined && rawCoeff !== null && rawCoeff !== '') {
      if (typeof rawCoeff !== 'number') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'performanceCoefficient'],
          message: '绩效系数必须为 0～3 的数值（最多 2 位小数）',
        });
      } else {
        const cCheck = validatePerformanceCoefficient(rawCoeff);
        if (cCheck.error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['formData', 'performanceCoefficient'],
            message: cCheck.error,
          });
        }
      }
    }

    const rawBonus = formData['suggestedBonusCents'];
    if (rawBonus !== undefined && rawBonus !== null) {
      if (typeof rawBonus !== 'number' || !Number.isInteger(rawBonus) || rawBonus < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'suggestedBonusCents'],
          message: '参考绩效奖金必须为非负整数分',
        });
      } else if (rawBonus > MAX_AMOUNT_CENTS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'suggestedBonusCents'],
          message: `参考绩效奖金不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元`,
        });
      }
    }
  }

  if (type === 'salary_adjustment') {
    const rawEmp = formData['employeeName'];
    if (typeof rawEmp !== 'string' || rawEmp.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'employeeName'],
        message: '薪资调整单必须填写员工姓名',
      });
    }

    const rawAdjType = formData['adjustmentType'];
    if (typeof rawAdjType !== 'string' || !VALID_SALARY_ADJUSTMENT_TYPES.has(rawAdjType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'adjustmentType'],
        message: '请选择有效的调薪类型',
      });
    }

    const rawEffMonth = formData['effectiveMonth'];
    if (typeof rawEffMonth !== 'string' || rawEffMonth.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'effectiveMonth'],
        message: '薪资调整单必须填写生效月份',
      });
    } else {
      const effErr = validateEffectiveMonth(rawEffMonth);
      if (effErr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData', 'effectiveMonth'],
          message: effErr,
        });
      }
    }

    const rawReason = formData['adjustmentReason'];
    if (typeof rawReason !== 'string' || rawReason.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'adjustmentReason'],
        message: '薪资调整单必须填写调薪依据与说明',
      });
    }
  }
}

export const createVoucherSchema = z
  .object({
    type: voucherTypeSchema,
    department: z.string().trim().min(1, '部门不能为空').max(100),
    title: z.string().trim().min(1, '事由摘要不能为空').max(200),
    occurredDate: createHistoricalDateSchema('发生日期'),
    items: z
      .array(voucherItemSchema)
      .min(1, '至少需要一条费用明细')
      .max(MAX_VOUCHER_ITEMS, `单张单据最多包含 ${MAX_VOUCHER_ITEMS} 条费用明细`),
    formData: z.record(z.string(), z.unknown()).optional().default({}),
    submitImmediately: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    validateVoucherItemsForType(data.type, data.items, ctx);
    validatePaymentAndTravelFormData(data.type, data.formData, data.occurredDate, ctx);
  });

export const updateVoucherSchema = z
  .object({
    type: voucherTypeSchema.optional(),
    department: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    occurredDate: createHistoricalDateSchema('发生日期').optional(),
    items: z
      .array(voucherItemSchema)
      .min(1, '至少需要一条费用明细')
      .max(MAX_VOUCHER_ITEMS, `单张单据最多包含 ${MAX_VOUCHER_ITEMS} 条费用明细`)
      .optional(),
    formData: z.record(z.string(), z.unknown()).optional(),
    version: z.number().int().positive().optional(),
  })
  .superRefine((data, ctx) => {
    validateVoucherItemsForType(data.type, data.items, ctx);
    validatePaymentAndTravelFormData(data.type, data.formData, data.occurredDate, ctx);
  });

export const reviewActionSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    version: z.number().int().positive(),
    comment: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'reject' && (!data.comment || data.comment.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['comment'],
        message: '驳回单据必须填写审核意见',
      });
    }
  });

export const bossSignSchema = z
  .object({
    action: z.enum(['sign', 'approve', 'reject']),
    version: z.number().int().positive(),
    signatureDataUrl: z.string().trim().optional(),
    comment: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'reject') {
      if (!data.comment || data.comment.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['comment'],
          message: '驳回单据必须填写驳回原因',
        });
      }
    } else if (!data.signatureDataUrl || data.signatureDataUrl.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signatureDataUrl'],
        message: '老板签字通过必须提供手写签名图片',
      });
    }
  });

export const markPaidSchema = z.object({
  version: z.number().int().positive(),
  paymentRefNo: z.string().trim().max(120).optional(),
  comment: z.string().trim().max(500).optional(),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64),
  password: z.string().min(1, '请输入密码').max(128),
  clientType: z.enum(['web', 'android']).optional().default('web'),
  deviceName: z.string().trim().max(100).optional(),
});

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '用户名至少 2 位')
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, '用户名仅支持字母、数字及 _.-'),
  password: z.string().min(6, '密码至少 6 位').max(128),
  realName: z.string().trim().min(1, '真实姓名不能为空').max(64),
  phone: z
    .string()
    .trim()
    .superRefine((val, ctx) => {
      if (val.length === 0) return;
      const err = validateChinaMobile(val);
      if (err) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
      }
    })
    .optional()
    .nullable(),
  wecomUserId: z
    .string()
    .trim()
    .max(64, '企业微信 UserID 不能超过 64 位')
    .superRefine((val, ctx) => {
      if (val.length === 0) return;
      if (!WECOM_USER_ID_REGEX.test(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '企业微信 UserID 仅支持字母、数字及 _.@-',
        });
      }
    })
    .optional()
    .nullable(),
  roles: z.array(userRoleSchema).min(1, '至少分配一个角色'),
  isActive: z.boolean().optional().default(true),
});

function createOptionalHttpUrlSchema(label: string) {
  return z
    .string()
    .trim()
    .superRefine((val, ctx) => {
      if (val.length === 0) return;
      const err = validateHttpUrl(val, label);
      if (err) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
      }
    })
    .optional();
}

export const updateSettingsSchema = z.object({
  companyName: z.string().trim().min(1, '公司抬头不能为空').max(120, '公司抬头不能超过 120 字').optional(),
  defaultPaperSize: paperSizeSchema.optional(),
  allowSelfApproval: z.boolean().optional(),
  showReprintWatermarkByDefault: z.boolean().optional(),
  notifyChannel: notifyChannelSchema.optional(),
  wecomCorpId: z.string().trim().max(128).optional(),
  wecomAgentId: z.string().trim().max(64).optional(),
  wecomSecret: z.string().trim().max(256).optional(),
  wecomWebhookUrl: createOptionalHttpUrlSchema('Webhook 地址'),
  publicBaseUrl: createOptionalHttpUrlSchema('公开访问地址'),
  overdueRemindHours: z
    .number({ invalid_type_error: '超时自动催办阈值必须为 0 到 720 之间的整数' })
    .int('超时自动催办阈值必须为 0 到 720 之间的整数')
    .min(0, '超时自动催办阈值必须为 0 到 720 之间的整数')
    .max(720, '超时自动催办阈值必须为 0 到 720 之间的整数')
    .optional(),
});

export type CreateVoucherInput = z.infer<typeof createVoucherSchema>;
export type UpdateVoucherInput = z.infer<typeof updateVoucherSchema>;
export type ReviewActionInput = z.infer<typeof reviewActionSchema>;
export type BossSignInput = z.infer<typeof bossSignSchema>;
export type MarkPaidInput = z.infer<typeof markPaidSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
