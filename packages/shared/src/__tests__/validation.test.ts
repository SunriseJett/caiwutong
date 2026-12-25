import { describe, expect, it } from 'vitest';
import {
  calculateInclusiveDays,
  computeSalaryAdjustmentRatioPct,
  computeWeightedPerformanceScore,
  normalizeBankAccount,
  sanitizeBankAccountInput,
  sanitizeChinaMobileInput,
  sanitizeCoefficientInput,
  sanitizeIntegerInput,
  sanitizeScoreInput,
  sanitizeTravelDaysInput,
  suggestPerformanceGrade,
  validateAttachmentFileMeta,
  validateBankAccount,
  validateChinaMobile,
  validateHttpUrl,
  validateOverdueRemindHours,
  validatePayrollHeadcount,
  validatePerformanceCoefficient,
  validatePerformanceScore,
  validatePerformanceWeight,
  validateTravelDays,
} from '../constraints.js';
import {
  addYearsClamped,
  formatDateTimeLocalString,
  getMaxRepayDateString,
  getTodayDateString,
  isValidCalendarDate,
  validateEffectiveMonth,
  validateExpectedRepayDate,
  validateHistoricalDate,
  validatePayrollMonth,
  validatePayrollPayDate,
  validatePrintTimestampOverride,
} from '../date.js';
import {
  bossSignSchema,
  createUserSchema,
  createVoucherSchema,
  loginSchema,
  markPaidSchema,
  reviewActionSchema,
  updateSettingsSchema,
  updateVoucherSchema,
  userRoleSchema,
} from '../validation.js';
import { canCreateVoucherRole, isRdOnlyRole } from '../types.js';

describe('validation schemas', () => {
  it('enforces items >= 1 and amountCents > 0 on createVoucherSchema', () => {
    const emptyItems = createVoucherSchema.safeParse({
      type: 'expense',
      department: '综合部',
      title: '办公用品采购',
      occurredDate: '2026-12-18',
      items: [],
      formData: {},
    });
    expect(emptyItems.success).toBe(false);

    const zeroAmount = createVoucherSchema.safeParse({
      type: 'expense',
      department: '综合部',
      title: '办公用品采购',
      occurredDate: '2026-12-18',
      items: [
        {
          category: '办公费',
          description: '打印纸',
          itemDate: '2026-12-18',
          amountCents: 0,
        },
      ],
      formData: {},
    });
    expect(zeroAmount.success).toBe(false);

    const validExpense = createVoucherSchema.safeParse({
      type: 'expense',
      department: '综合部',
      title: '办公用品采购',
      occurredDate: '2026-12-18',
      items: [
        {
          category: '办公费',
          description: '打印纸',
          itemDate: '2026-12-18',
          amountCents: 12000,
        },
      ],
      formData: {},
    });
    expect(validExpense.success).toBe(true);
  });

  it('requires expectedRepayDate for loan payment vouchers', () => {
    const missingRepay = createVoucherSchema.safeParse({
      type: 'payment',
      department: '市场部',
      title: '备用金借款',
      occurredDate: '2026-12-18',
      items: [
        {
          category: '员工借款',
          description: '出差备用金',
          itemDate: '2026-12-18',
          amountCents: 50000,
        },
      ],
      formData: {
        paymentType: 'loan',
        payeeName: '王伟',
      },
    });
    expect(missingRepay.success).toBe(false);

    const validLoan = createVoucherSchema.safeParse({
      type: 'payment',
      department: '市场部',
      title: '备用金借款',
      occurredDate: '2026-12-18',
      items: [
        {
          category: '员工借款',
          description: '出差备用金',
          itemDate: '2026-12-18',
          amountCents: 50000,
        },
      ],
      formData: {
        paymentType: 'loan',
        payeeName: '王伟',
        expectedRepayDate: '2026-12-31',
      },
    });
    expect(validLoan.success).toBe(true);
  });

  it('requires non-empty comment when rejecting in reviewActionSchema and bossSignSchema', () => {
    expect(
      reviewActionSchema.safeParse({ action: 'reject', version: 1, comment: '   ' }).success,
    ).toBe(false);
    expect(
      reviewActionSchema.safeParse({ action: 'reject', version: 1, comment: '缺发票' }).success,
    ).toBe(true);
    expect(reviewActionSchema.safeParse({ action: 'approve', version: 1 }).success).toBe(true);

    expect(bossSignSchema.safeParse({ action: 'sign', version: 1 }).success).toBe(false);
    expect(
      bossSignSchema.safeParse({
        action: 'sign',
        version: 1,
        signatureDataUrl: 'data:image/png;base64,AAAA',
      }).success,
    ).toBe(true);
    expect(bossSignSchema.safeParse({ action: 'reject', version: 1, comment: '' }).success).toBe(
      false,
    );
  });

  it('validates updateVoucher, markPaid, login, createUser, and updateSettings schemas', () => {
    expect(
      updateVoucherSchema.safeParse({
        title: '修改后事由',
        items: [{ category: '办公费', description: '墨盒', itemDate: '2026-12-18', amountCents: 500 }],
      }).success,
    ).toBe(true);
    expect(markPaidSchema.safeParse({ version: 2, paymentRefNo: 'TXN-001' }).success).toBe(true);
    expect(loginSchema.safeParse({ username: 'finance', password: 'secret' }).success).toBe(true);
    expect(
      createUserSchema.safeParse({
        username: 'new_hr',
        password: 'password123',
        realName: '赵敏',
        roles: ['hr'],
      }).success,
    ).toBe(true);
    expect(
      updateSettingsSchema.safeParse({
        companyName: '星辰科技有限公司',
        defaultPaperSize: 'A4_PORTRAIT',
        allowSelfApproval: false,
      }).success,
    ).toBe(true);
  });

  it('validates calendar dates, leap years, clamping, and historical/repay bounds', () => {
    expect(isValidCalendarDate('2024-02-29')).toBe(true);
    expect(isValidCalendarDate('2026-02-29')).toBe(false);
    expect(isValidCalendarDate('2026-02-30')).toBe(false);
    expect(isValidCalendarDate('2026-04-31')).toBe(false);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);
    expect(addYearsClamped('2028-02-29', 3)).toBe('2031-02-28');

    expect(validateHistoricalDate('2017-12-31', '发生日期', '2026-12-19')).toContain('2018-01-01');
    expect(validateHistoricalDate('2018-01-01', '发生日期', '2026-12-19')).toBeNull();
    expect(validateHistoricalDate('2026-12-20', '发生日期', '2026-12-19')).toContain('不能晚于今天');
    expect(validateHistoricalDate('2026-12-19', '发生日期', '2026-12-19')).toBeNull();

    expect(validateExpectedRepayDate('2026-12-10', '2026-12-11', '2026-12-19')).toContain(
      '不能早于发生日期',
    );
    expect(validateExpectedRepayDate('2029-12-20', '2026-12-19', '2026-12-19')).toContain(
      '2029-12-19',
    );
    expect(validateExpectedRepayDate('2029-12-19', '2026-12-19', '2026-12-19')).toBeNull();

    const today = getTodayDateString();
    const maxRepay = getMaxRepayDateString();

    // Schema checks: before 2018, future occurredDate, invalid itemDate
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '行政部',
        title: '早于 2018',
        occurredDate: '2017-12-31',
        items: [{ category: '办公费', description: '笔', itemDate: '2026-12-18', amountCents: 100 }],
      }).success,
    ).toBe(false);
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '行政部',
        title: '未来发生日',
        occurredDate: '2099-01-01',
        items: [{ category: '办公费', description: '笔', itemDate: today, amountCents: 100 }],
      }).success,
    ).toBe(false);
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '行政部',
        title: '非法明细日',
        occurredDate: today,
        items: [{ category: '办公费', description: '笔', itemDate: '2026-02-30', amountCents: 100 }],
      }).success,
    ).toBe(false);

    // Travel startDate > endDate rejected
    expect(
      createVoucherSchema.safeParse({
        type: 'travel',
        department: '商务部',
        title: '差旅倒挂',
        occurredDate: '2026-12-18',
        items: [{ category: '交通费', description: '高铁', itemDate: '2026-12-18', amountCents: 100 }],
        formData: { startDate: '2026-12-18', endDate: '2026-12-17' },
      }).success,
    ).toBe(false);

    // Loan expectedRepayDate < occurredDate and > today + 3 years rejected; valid future allowed
    expect(
      createVoucherSchema.safeParse({
        type: 'payment',
        department: '商务部',
        title: '借款早于发生',
        occurredDate: '2026-12-18',
        items: [{ category: '借款', description: '备用金', itemDate: '2026-12-18', amountCents: 100 }],
        formData: { paymentType: 'loan', expectedRepayDate: '2026-12-17' },
      }).success,
    ).toBe(false);
    expect(
      createVoucherSchema.safeParse({
        type: 'payment',
        department: '商务部',
        title: '借款超三年',
        occurredDate: today,
        items: [{ category: '借款', description: '备用金', itemDate: today, amountCents: 100 }],
        formData: { paymentType: 'loan', expectedRepayDate: '2099-01-01' },
      }).success,
    ).toBe(false);
    expect(
      createVoucherSchema.safeParse({
        type: 'payment',
        department: '商务部',
        title: '合法未来归还日',
        occurredDate: today,
        items: [{ category: '借款', description: '备用金', itemDate: today, amountCents: 100 }],
        formData: { paymentType: 'loan', expectedRepayDate: maxRepay },
      }).success,
    ).toBe(true);
  });

  it('enforces max amount cents on items/preBorrowedCents and travel days bounds', () => {
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '财务部',
        title: '超大金额明细',
        occurredDate: '2026-12-18',
        items: [
          {
            category: '办公费',
            description: '超上限',
            itemDate: '2026-12-18',
            amountCents: 10_000_000_000,
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      createVoucherSchema.safeParse({
        type: 'travel',
        department: '研发部',
        title: '超大预借旅费',
        occurredDate: '2026-12-18',
        items: [{ category: '交通费', description: '高铁', itemDate: '2026-12-18', amountCents: 10000 }],
        formData: { preBorrowedCents: 10_000_000_000, days: 2 },
      }).success,
    ).toBe(false);

    expect(
      createVoucherSchema.safeParse({
        type: 'travel',
        department: '研发部',
        title: '出差天数过小',
        occurredDate: '2026-12-18',
        items: [{ category: '交通费', description: '高铁', itemDate: '2026-12-18', amountCents: 10000 }],
        formData: { days: 0.2 },
      }).success,
    ).toBe(false);

    expect(
      createVoucherSchema.safeParse({
        type: 'travel',
        department: '研发部',
        title: '出差天数过大',
        occurredDate: '2026-12-18',
        items: [{ category: '交通费', description: '高铁', itemDate: '2026-12-18', amountCents: 10000 }],
        formData: { days: 400 },
      }).success,
    ).toBe(false);
  });

  it('enforces constraints for bank accounts, mobiles, urls, travel days, payment required fields, and attachments', () => {
    expect(sanitizeBankAccountInput('6222 0210  0111 abc 1234')).toBe('6222 0210 0111 1234');
    expect(normalizeBankAccount('6222 0210 0111 1234')).toBe('6222021001111234');
    expect(validateBankAccount('1234567')).not.toBeNull();
    expect(validateBankAccount('6222 0210 0111 1234')).toBeNull();

    expect(sanitizeChinaMobileInput('138-0013-8000abc')).toBe('13800138000');
    expect(validateChinaMobile('12345')).not.toBeNull();
    expect(validateChinaMobile('13800138000')).toBeNull();

    expect(validateHttpUrl('javascript:alert(1)')).not.toBeNull();
    expect(validateHttpUrl('ftp://example.com')).not.toBeNull();
    expect(validateHttpUrl('https://cw.example.com/path')).toBeNull();

    expect(sanitizeTravelDaysInput('02.75')).toBe('2.7');
    expect(validateTravelDays('1.3').error).not.toBeNull();
    expect(validateTravelDays('1.5')).toEqual({ days: 1.5, error: null });
    expect(calculateInclusiveDays('2026-12-10', '2026-12-12')).toBe(3);
    expect(calculateInclusiveDays('2026-12-12', '2026-12-10')).toBeNull();

    expect(sanitizeIntegerInput('0024abc', 3)).toBe('24');
    expect(validateOverdueRemindHours('721').error).not.toBeNull();
    expect(validateOverdueRemindHours('0')).toEqual({ hours: 0, error: null });

    expect(validateAttachmentFileMeta({ name: 'bad.exe', type: 'application/octet-stream', size: 100 })).not.toBeNull();
    expect(validateAttachmentFileMeta({ name: 'big.pdf', type: 'application/pdf', size: 16 * 1024 * 1024 })).not.toBeNull();
    expect(validateAttachmentFileMeta({ name: 'ok.pdf', type: 'application/pdf', size: 1024 })).toBeNull();

    // Vendor payment requires payeeName; transfer/online banking requires bankName & bankAccount
    expect(
      createVoucherSchema.safeParse({
        type: 'payment',
        department: '财务部',
        title: '对公缺收款方',
        occurredDate: '2026-12-18',
        items: [{ category: '采购货款', description: '物料', itemDate: '2026-12-18', amountCents: 10000 }],
        formData: { paymentType: '对公付款', paymentMethod: 'cash' },
      }).success,
    ).toBe(false);

    expect(
      createVoucherSchema.safeParse({
        type: 'payment',
        department: '财务部',
        title: '转账缺银行信息',
        occurredDate: '2026-12-18',
        items: [{ category: '采购货款', description: '物料', itemDate: '2026-12-18', amountCents: 10000 }],
        formData: { paymentType: '对公付款', payeeName: '某供应商', paymentMethod: 'bank_transfer' },
      }).success,
    ).toBe(false);

    expect(
      createVoucherSchema.safeParse({
        type: 'payment',
        department: '财务部',
        title: '完整对公付款',
        occurredDate: '2026-12-18',
        items: [{ category: '采购货款', description: '物料', itemDate: '2026-12-18', amountCents: 10000 }],
        formData: {
          paymentType: '对公付款',
          payeeName: '某供应商',
          paymentMethod: 'bank_transfer',
          bankName: '招商银行',
          bankAccount: '6222 0210 0111 1234',
        },
      }).success,
    ).toBe(true);

    // Oversized items array (> 50) rejected
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '行政部',
        title: '超多明细',
        occurredDate: '2026-12-18',
        items: Array.from({ length: 51 }, (_, i) => ({
          category: '办公费',
          description: `项 ${i}`,
          itemDate: '2026-12-18',
          amountCents: 100,
        })),
      }).success,
    ).toBe(false);

    // Oversized formData remark (> 500) rejected
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '行政部',
        title: '超长备注',
        occurredDate: '2026-12-18',
        items: [{ category: '办公费', description: '笔', itemDate: '2026-12-18', amountCents: 100 }],
        formData: { remark: 'x'.repeat(501) },
      }).success,
    ).toBe(false);

    // Invalid user phone and non-http settings URL rejected
    expect(
      createUserSchema.safeParse({
        username: 'test_u',
        password: 'password123',
        realName: '测试',
        phone: '123456',
        roles: ['hr'],
      }).success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ publicBaseUrl: 'javascript:alert(1)' }).success,
    ).toBe(false);
  });

  it('validates corporate_transfer and payroll voucher types cleanly without affecting existing types', () => {
    const baseItem = {
      category: '采购货款',
      description: '服务器采购尾款',
      itemDate: '2026-12-18',
      amountCents: 500000,
    };

    // corporate_transfer missing payee/bank/account fails
    expect(
      createVoucherSchema.safeParse({
        type: 'corporate_transfer',
        department: '研发部',
        title: '缺对公收款信息',
        occurredDate: '2026-12-18',
        items: [baseItem],
        formData: {},
      }).success,
    ).toBe(false);

    expect(
      createVoucherSchema.safeParse({
        type: 'corporate_transfer',
        department: '研发部',
        title: '对公账号格式错误',
        occurredDate: '2026-12-18',
        items: [baseItem],
        formData: {
          payeeName: '星辰科技有限公司',
          bankName: '招商银行高新支行',
          bankAccount: '1234',
        },
      }).success,
    ).toBe(false);

    // Valid corporate_transfer passes
    expect(
      createVoucherSchema.safeParse({
        type: 'corporate_transfer',
        department: '研发部',
        title: '年度云服务器对公转账',
        occurredDate: '2026-12-18',
        items: [baseItem],
        formData: {
          payeeName: '星辰科技有限公司',
          bankName: '招商银行高新支行',
          bankAccount: '7559 0123 4567 890',
          contractNo: 'HT-2026-088',
          remark: '季度结算',
        },
      }).success,
    ).toBe(true);

    // Valid payroll voucher passes
    const basePayrollItem = {
      category: '月度工资',
      description: '研发部及综合部 11 月工资',
      itemDate: '2026-11-30',
      quantity: 25,
      amountCents: 25900000,
    };
    expect(
      createVoucherSchema.safeParse({
        type: 'payroll',
        department: '综合部',
        title: '2026年11月全员月度工资发放审批',
        occurredDate: '2026-11-30',
        items: [basePayrollItem],
        formData: {
          payrollMonth: '2026-11',
          headcount: 25,
          paymentMethod: 'bank_transfer',
          payDate: '2026-12-18',
          grossAmountCents: 28500000,
          socialSecurityCents: 2150000,
          taxCents: 450000,
          otherDeductionCents: 0,
          handlerName: '张敏',
          remark: '含11月绩效',
        },
      }).success,
    ).toBe(true);

    // Legacy 'other' type is rejected
    expect(
      createVoucherSchema.safeParse({
        type: 'other',
        department: '综合部',
        title: '已废弃类型',
        occurredDate: '2026-12-18',
        items: [basePayrollItem],
      }).success,
    ).toBe(false);

    // Missing or out-of-range payrollMonth rejected
    for (const badMonth of [undefined, '', '2017-12', '2099-01', '2026-13']) {
      expect(
        createVoucherSchema.safeParse({
          type: 'payroll',
          department: '综合部',
          title: '计薪月份异常',
          occurredDate: '2026-11-30',
          items: [basePayrollItem],
          formData: { payrollMonth: badMonth, headcount: 10 },
        }).success,
      ).toBe(false);
    }

    // Missing or invalid headcount rejected
    for (const badHeadcount of [undefined, 0, -1, 10000, 1.5, '10']) {
      expect(
        createVoucherSchema.safeParse({
          type: 'payroll',
          department: '综合部',
          title: '发薪人数异常',
          occurredDate: '2026-11-30',
          items: [basePayrollItem],
          formData: { payrollMonth: '2026-11', headcount: badHeadcount },
        }).success,
      ).toBe(false);
    }

    // Negative breakdown cents and invalid payDate rejected
    expect(
      createVoucherSchema.safeParse({
        type: 'payroll',
        department: '综合部',
        title: '扣款异常',
        occurredDate: '2026-11-30',
        items: [basePayrollItem],
        formData: { payrollMonth: '2026-11', headcount: 10, taxCents: -100 },
      }).success,
    ).toBe(false);
    for (const badPayDate of ['2017-12-31', '2099-01-01', '2026-02-30']) {
      expect(
        createVoucherSchema.safeParse({
          type: 'payroll',
          department: '综合部',
          title: '发薪日异常',
          occurredDate: '2026-11-30',
          items: [basePayrollItem],
          formData: { payrollMonth: '2026-11', headcount: 10, payDate: badPayDate },
        }).success,
      ).toBe(false);
    }

    // Pure helpers with fixed today
    const fixedToday = '2026-12-24';
    expect(validatePayrollMonth('2026-12', fixedToday)).toBeNull();
    expect(validatePayrollMonth('2018-01', fixedToday)).toBeNull();
    expect(validatePayrollMonth('2017-12', fixedToday)).toContain('2018-01');
    expect(validatePayrollMonth('2027-01', fixedToday)).toContain('2026-12');
    expect(validatePayrollPayDate('2027-12-24', fixedToday)).toBeNull();
    expect(validatePayrollPayDate('2027-12-25', fixedToday)).toContain('2027-12-24');
    expect(validatePayrollHeadcount('25')).toEqual({ headcount: 25, error: null });
    expect(validatePayrollHeadcount('0').error).toBeTruthy();
    expect(validatePayrollHeadcount(10000).error).toBeTruthy();
  });

  it('formats and validates print timestamp overrides within 2018-01-01..now', () => {
    const fixedNow = new Date('2026-12-21T03:00:00.000Z'); // 2026-12-21 11:00 Asia/Shanghai
    expect(formatDateTimeLocalString('2026-12-18T16:20:00.000Z', 'Asia/Shanghai')).toBe(
      '2026-12-19T00:20',
    );
    expect(formatDateTimeLocalString(null)).toBe('');

    expect(
      validatePrintTimestampOverride('2026-12-19T09:30', '财务审核时间', fixedNow, 'Asia/Shanghai'),
    ).toEqual({ value: '2026-12-19 09:30', error: null });
    expect(
      validatePrintTimestampOverride('2026-12-21 11:00', '总经理审批时间', fixedNow, 'Asia/Shanghai'),
    ).toEqual({ value: '2026-12-21 11:00', error: null });

    expect(
      validatePrintTimestampOverride('2026-12-21 11:01', '总经理审批时间', fixedNow, 'Asia/Shanghai')
        .error,
    ).toContain('不能晚于当前时间');
    expect(
      validatePrintTimestampOverride('2017-12-31 23:59', '财务审核时间', fixedNow, 'Asia/Shanghai')
        .error,
    ).toContain('不能早于 2018-01-01 00:00');
    expect(
      validatePrintTimestampOverride('2026-02-30 10:00', '财务审核时间', fixedNow, 'Asia/Shanghai')
        .error,
    ).not.toBeNull();
    expect(
      validatePrintTimestampOverride('2026-12-19 25:00', '财务审核时间', fixedNow, 'Asia/Shanghai')
        .error,
    ).not.toBeNull();
  });

  it('validates performance_review and salary_adjustment schemas and helpers', () => {
    // Expenditure types still reject zero amountCents
    expect(
      createVoucherSchema.safeParse({
        type: 'expense',
        department: '综合部',
        title: '零金额报销测试',
        occurredDate: '2026-12-18',
        items: [
          {
            category: '办公费',
            description: '无效零元',
            itemDate: '2026-12-18',
            amountCents: 0,
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      createVoucherSchema.safeParse({
        type: 'payroll',
        department: '综合部',
        title: '零金额工资单',
        occurredDate: '2026-12-18',
        items: [
          {
            category: '月度工资',
            description: '无效零元',
            itemDate: '2026-12-18',
            amountCents: 0,
          },
        ],
        formData: { payrollMonth: '2026-11', headcount: 10 },
      }).success,
    ).toBe(false);

    // Valid performance_review passes
    const validPerfPayload = {
      type: 'performance_review',
      department: '研发部',
      title: '2026年Q4绩效考核审批',
      occurredDate: '2026-12-18',
      items: [
        {
          category: '核心业绩',
          description: '完成年度核心需求交付',
          itemDate: '2026-12-18',
          quantity: 60,
          amountCents: 0,
          extra: { weightPct: 60, score: 95 },
        },
        {
          category: '团队协作',
          description: '跨部门评审配合积极',
          itemDate: '2026-12-18',
          quantity: 40,
          amountCents: 0,
          extra: { weightPct: 40, score: 88.5 },
        },
      ],
      formData: {
        employeeName: '陈明',
        employeePosition: '高级后端工程师',
        cycleType: 'quarterly',
        reviewPeriod: '2026-Q4',
        grade: 'A',
        performanceCoefficient: 1.15,
        suggestedBonusCents: 500000,
        evaluatorName: '李总监',
        evaluationSummary: '整体交付质量优秀',
        handlerName: '张敏',
      },
    };
    expect(createVoucherSchema.safeParse(validPerfPayload).success).toBe(true);

    // Weight sum != 100% rejected
    expect(
      createVoucherSchema.safeParse({
        ...validPerfPayload,
        items: [
          { ...validPerfPayload.items[0]!, extra: { weightPct: 50, score: 95 }, quantity: 50 },
          { ...validPerfPayload.items[1]!, extra: { weightPct: 40, score: 88.5 }, quantity: 40 },
        ],
      }).success,
    ).toBe(false);

    // Score > 100 rejected
    expect(
      createVoucherSchema.safeParse({
        ...validPerfPayload,
        items: [
          { ...validPerfPayload.items[0]!, extra: { weightPct: 60, score: 105 } },
          validPerfPayload.items[1]!,
        ],
      }).success,
    ).toBe(false);

    // Non-zero amountCents on performance_review rejected
    expect(
      createVoucherSchema.safeParse({
        ...validPerfPayload,
        items: [
          { ...validPerfPayload.items[0]!, amountCents: 100 },
          validPerfPayload.items[1]!,
        ],
      }).success,
    ).toBe(false);

    // Missing employeeName or invalid grade rejected
    expect(
      createVoucherSchema.safeParse({
        ...validPerfPayload,
        formData: { ...validPerfPayload.formData, employeeName: '  ' },
      }).success,
    ).toBe(false);
    expect(
      createVoucherSchema.safeParse({
        ...validPerfPayload,
        formData: { ...validPerfPayload.formData, grade: 'E' },
      }).success,
    ).toBe(false);

    // Valid salary_adjustment passes (including adjustmentReason up to 500 chars)
    const longReason = '调'.repeat(500);
    const validSalPayload = {
      type: 'salary_adjustment',
      department: '研发部',
      title: '陈明晋升调薪审批',
      occurredDate: '2026-12-18',
      items: [
        {
          category: '基本工资',
          description: '晋升调档',
          itemDate: '2026-12-18',
          amountCents: 1000000,
          extra: { beforeCents: 800000, afterCents: 1000000 },
        },
        {
          category: '管理津贴',
          description: '新增小组管理津贴',
          itemDate: '2026-12-18',
          amountCents: 200000,
          extra: { beforeCents: 0, afterCents: 200000 },
        },
      ],
      formData: {
        employeeName: '陈明',
        employeePosition: '工程师',
        newPosition: '技术主管',
        adjustmentType: 'promotion',
        effectiveMonth: '2027-01',
        adjustmentReason: longReason,
        handlerName: '张敏',
      },
    };
    expect(createVoucherSchema.safeParse(validSalPayload).success).toBe(true);

    // Both before and after zero rejected
    expect(
      createVoucherSchema.safeParse({
        ...validSalPayload,
        items: [
          {
            category: '基本工资',
            description: '无变化',
            itemDate: '2026-12-18',
            amountCents: 0,
            extra: { beforeCents: 0, afterCents: 0 },
          },
        ],
      }).success,
    ).toBe(false);

    // adjustmentReason > 500 chars rejected
    expect(
      createVoucherSchema.safeParse({
        ...validSalPayload,
        formData: { ...validSalPayload.formData, adjustmentReason: '调'.repeat(501) },
      }).success,
    ).toBe(false);

    // Out-of-range effectiveMonth rejected
    for (const badMonth of ['', '2017-12', '2099-01', '2027-13']) {
      expect(
        createVoucherSchema.safeParse({
          ...validSalPayload,
          formData: { ...validSalPayload.formData, effectiveMonth: badMonth },
        }).success,
      ).toBe(false);
    }

    // Pure helpers
    expect(suggestPerformanceGrade(96)).toBe('S');
    expect(suggestPerformanceGrade(88)).toBe('A');
    expect(suggestPerformanceGrade(75)).toBe('B');
    expect(suggestPerformanceGrade(62)).toBe('C');
    expect(suggestPerformanceGrade(59.9)).toBe('D');
    expect(sanitizeScoreInput('９５.５８')).toBe('95.5');
    expect(validatePerformanceScore(95.5)).toEqual({ score: 95.5, error: null });
    expect(validatePerformanceScore(101).error).toBeTruthy();
    expect(validatePerformanceScore(80.25).error).toBeTruthy();
    expect(validatePerformanceWeight(60)).toEqual({ weight: 60, error: null });
    expect(validatePerformanceWeight(0).error).toBeTruthy();
    expect(validatePerformanceWeight(101).error).toBeTruthy();
    expect(sanitizeCoefficientInput('１.１５９')).toBe('1.15');
    expect(validatePerformanceCoefficient(1.15)).toEqual({ coefficient: 1.15, error: null });
    expect(validatePerformanceCoefficient(3.1).error).toBeTruthy();
    expect(
      computeWeightedPerformanceScore([
        { weightPct: 60, score: 95 },
        { weightPct: 40, score: 88.5 },
      ]),
    ).toBe(92.4);
    expect(computeSalaryAdjustmentRatioPct(800000, 1000000)).toBe(25);
    expect(computeSalaryAdjustmentRatioPct(0, 500000)).toBeNull();
    const fixedToday = '2026-12-24';
    expect(validateEffectiveMonth('2018-01', fixedToday)).toBeNull();
    expect(validateEffectiveMonth('2027-12', fixedToday)).toBeNull();
    expect(validateEffectiveMonth('2017-12', fixedToday)).toContain('2018-01');
    expect(validateEffectiveMonth('2028-01', fixedToday)).toContain('2027-12');
  });

  it('accepts rd role in schemas and evaluates creator / rd-only role helpers', () => {
    expect(userRoleSchema.safeParse('rd').success).toBe(true);
    expect(
      createUserSchema.safeParse({
        username: 'rd_member',
        password: 'password123',
        realName: '陈工',
        roles: ['rd'],
      }).success,
    ).toBe(true);

    expect(canCreateVoucherRole(['rd'])).toBe(true);
    expect(canCreateVoucherRole(['rd', 'hr'])).toBe(true);
    expect(canCreateVoucherRole(['rd', 'finance'])).toBe(true);
    expect(canCreateVoucherRole(['rd', 'boss'])).toBe(true);
    expect(canCreateVoucherRole(['hr'])).toBe(true);
    expect(canCreateVoucherRole(['boss'])).toBe(false);
    expect(canCreateVoucherRole(['admin'])).toBe(false);

    expect(isRdOnlyRole(['rd'])).toBe(true);
    expect(isRdOnlyRole(['rd', 'boss'])).toBe(true);
    expect(isRdOnlyRole(['rd', 'admin'])).toBe(true);
    expect(isRdOnlyRole(['rd', 'hr'])).toBe(false);
    expect(isRdOnlyRole(['rd', 'finance'])).toBe(false);
    expect(isRdOnlyRole(['hr'])).toBe(false);
    expect(isRdOnlyRole(['boss'])).toBe(false);
    expect(isRdOnlyRole(['admin'])).toBe(false);
  });
});
