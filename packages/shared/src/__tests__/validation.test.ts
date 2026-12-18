import { describe, expect, it } from 'vitest';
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
});
