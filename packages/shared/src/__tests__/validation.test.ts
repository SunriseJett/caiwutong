import { describe, expect, it } from 'vitest';
import {
  calculateInclusiveDays,
  normalizeBankAccount,
  sanitizeBankAccountInput,
  sanitizeChinaMobileInput,
  sanitizeIntegerInput,
  sanitizeTravelDaysInput,
  validateAttachmentFileMeta,
  validateBankAccount,
  validateChinaMobile,
  validateHttpUrl,
  validateOverdueRemindHours,
  validateTravelDays,
} from '../constraints.js';
import {
  addYearsClamped,
  getMaxRepayDateString,
  getTodayDateString,
  isValidCalendarDate,
  validateExpectedRepayDate,
  validateHistoricalDate,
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
} from '../validation.js';

describe('validation schemas', () => {
  it('enforces items >= 1 and amountCents > 0 on createVoucherSchema', () => {
    const emptyItems = createVoucherSchema.safeParse({
      type: 'expense',
      department: '行政人事',
      title: '办公用品采购',
      occurredDate: '2026-12-18',
      items: [],
      formData: {},
    });
    expect(emptyItems.success).toBe(false);

    const zeroAmount = createVoucherSchema.safeParse({
      type: 'expense',
      department: '行政人事',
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
      department: '行政人事',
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
});
