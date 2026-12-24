import { describe, expect, it } from 'vitest';
import { canTransition, canUserActOnVoucher } from '../state-machine.js';

describe('canTransition', () => {
  it('allows valid voucher lifecycle transitions', () => {
    expect(canTransition('draft', 'pending_finance')).toBe(true);
    expect(canTransition('pending_finance', 'pending_boss')).toBe(true);
    expect(canTransition('pending_finance', 'draft')).toBe(true);
    expect(canTransition('pending_boss', 'approved')).toBe(true);
    expect(canTransition('pending_boss', 'draft')).toBe(true);
    expect(canTransition('pending_finance', 'rejected')).toBe(true);
    expect(canTransition('pending_boss', 'rejected')).toBe(true);
    expect(canTransition('rejected', 'pending_finance')).toBe(true);
    expect(canTransition('draft', 'voided')).toBe(true);
    expect(canTransition('rejected', 'voided')).toBe(true);
  });

  it('rejects invalid voucher lifecycle transitions', () => {
    expect(canTransition('draft', 'approved')).toBe(false);
    expect(canTransition('approved', 'paid')).toBe(false);
    expect(canTransition('approved', 'draft')).toBe(false);
    expect(canTransition('paid', 'rejected')).toBe(false);
    expect(canTransition('paid', 'draft')).toBe(false);
    expect(canTransition('approved', 'pending_finance')).toBe(false);
    expect(canTransition('voided', 'pending_finance')).toBe(false);
    expect(canTransition('voided', 'draft')).toBe(false);
    expect(canTransition('pending_finance', 'approved')).toBe(false);
  });
});

describe('canUserActOnVoucher', () => {
  it('blocks self-approval when allowSelfApproval is false', () => {
    const res = canUserActOnVoucher({
      operatorId: 'user-1',
      operatorRoles: ['hr', 'finance'],
      applicantId: 'user-1',
      allowSelfApproval: false,
      requiredRole: 'finance',
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toBeTruthy();

    const bossRes = canUserActOnVoucher({
      operatorId: 'user-1',
      operatorRoles: ['hr', 'boss'],
      applicantId: 'user-1',
      allowSelfApproval: false,
      requiredRole: 'boss',
    });
    expect(bossRes.ok).toBe(false);
  });

  it('allows self-approval when allowSelfApproval is true', () => {
    const res = canUserActOnVoucher({
      operatorId: 'user-1',
      operatorRoles: ['hr', 'finance'],
      applicantId: 'user-1',
      allowSelfApproval: true,
      requiredRole: 'finance',
    });
    expect(res).toEqual({ ok: true });
  });

  it('rejects operator without required role', () => {
    const res = canUserActOnVoucher({
      operatorId: 'user-2',
      operatorRoles: ['hr'],
      applicantId: 'user-1',
      allowSelfApproval: false,
      requiredRole: 'finance',
    });
    expect(res.ok).toBe(false);
  });

  it('allows different operator with required role', () => {
    const res = canUserActOnVoucher({
      operatorId: 'user-2',
      operatorRoles: ['finance'],
      applicantId: 'user-1',
      allowSelfApproval: false,
      requiredRole: 'finance',
    });
    expect(res).toEqual({ ok: true });
  });

  it('allows applicant with hr role to act on own voucher regardless of allowSelfApproval', () => {
    const res = canUserActOnVoucher({
      operatorId: 'user-1',
      operatorRoles: ['hr'],
      applicantId: 'user-1',
      allowSelfApproval: false,
      requiredRole: 'hr',
    });
    expect(res).toEqual({ ok: true });
  });
});
