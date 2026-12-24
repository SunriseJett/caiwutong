import type { UserRole, VoucherStatus } from './types.js';

export const ALLOWED_TRANSITIONS: Record<VoucherStatus, readonly VoucherStatus[]> = {
  draft: ['pending_finance', 'voided'],
  pending_finance: ['pending_boss', 'rejected', 'draft'],
  pending_boss: ['approved', 'rejected', 'draft'],
  approved: [],
  rejected: ['pending_finance', 'voided'],
  paid: [],
  voided: [],
};

/**
 * Checks whether transitioning a voucher from `from` to `to` is valid.
 */
export function canTransition(from: VoucherStatus, to: VoucherStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

const APPROVAL_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['finance', 'boss']);

/**
 * Verifies role membership and enforces anti-self-approval rules for voucher actions.
 */
export function canUserActOnVoucher(params: {
  operatorId: string;
  operatorRoles: UserRole[];
  applicantId: string;
  allowSelfApproval: boolean;
  requiredRole: UserRole;
}): { ok: boolean; reason?: string } {
  const { operatorId, operatorRoles, applicantId, allowSelfApproval, requiredRole } = params;

  if (!operatorRoles.includes(requiredRole)) {
    return {
      ok: false,
      reason: `缺少所需角色权限: ${requiredRole}`,
    };
  }

  if (
    APPROVAL_ROLES.has(requiredRole) &&
    operatorId === applicantId &&
    !allowSelfApproval
  ) {
    return {
      ok: false,
      reason: '默认禁止自审自己提交的单据',
    };
  }

  return { ok: true };
}
