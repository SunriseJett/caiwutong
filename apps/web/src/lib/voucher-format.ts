import {
  MIN_ALLOWED_DATE,
  computeTravelNetPayable,
  formatCentsToYuan,
  isNonExpenditureVoucherType,
  type ApprovalAction,
  type VoucherDTO,
  type VoucherStatus,
  type VoucherType,
} from '@caiwutong/shared';

export const VOUCHER_TYPE_LABELS: Record<VoucherType, string> = {
  expense: '日常报销',
  travel: '差旅报销',
  payment: '借款/付款',
  corporate_transfer: '对公转账',
  payroll: '工资单',
  performance_review: '绩效考核',
  salary_adjustment: '薪资调整',
};

export const VOUCHER_TYPE_FULL_LABELS: Record<VoucherType, string> = {
  expense: '日常费用报销单',
  travel: '差旅费报销单',
  payment: '借款/付款申请单',
  corporate_transfer: '对公转账申请单',
  payroll: '工资发放审批单',
  performance_review: '绩效考核审批单',
  salary_adjustment: '薪资调整审批单',
};

export const PERFORMANCE_CYCLE_LABELS: Record<string, string> = {
  monthly: '月度考核',
  quarterly: '季度考核',
  semi_annual: '半年度考核',
  annual: '年度考核',
};

export const SALARY_ADJUSTMENT_TYPE_LABELS: Record<string, string> = {
  probation: '转正调薪',
  promotion: '晋升调薪',
  annual_review: '年度普调',
  special: '专项调整',
  demotion: '降职/岗位调整',
};

export function formatPerformanceCycle(raw: unknown): string {
  const key = String(raw ?? '').trim();
  return PERFORMANCE_CYCLE_LABELS[key] ?? (key || '季度考核');
}

export function formatSalaryAdjustmentType(raw: unknown): string {
  const key = String(raw ?? '').trim();
  return SALARY_ADJUSTMENT_TYPE_LABELS[key] ?? (key || '薪资调整');
}

export function formatSignedYuanDelta(deltaCents: number): string {
  if (deltaCents > 0) return `+¥${formatCentsToYuan(deltaCents)}`;
  if (deltaCents < 0) return `-¥${formatCentsToYuan(Math.abs(deltaCents))}`;
  return '¥0.00';
}

export function formatAdjustmentRatio(ratioPct: unknown): string {
  if (typeof ratioPct !== 'number' || !Number.isFinite(ratioPct)) {
    return '—';
  }
  return `${ratioPct > 0 ? '+' : ''}${ratioPct}%`;
}

export interface VoucherAmountCell {
  primary: string;
  secondary?: string;
  isNonExpenditure: boolean;
}

/**
 * Formats a voucher's primary summary figure for tables, cards, and lists.
 * Non-expenditure HR approval forms show domain metrics instead of `¥0.00`.
 */
export function formatVoucherAmountCell(voucher: VoucherDTO): VoucherAmountCell {
  const fd = voucher.formData ?? {};
  if (voucher.type === 'performance_review') {
    const grade = String(fd['grade'] ?? '').trim();
    const score =
      typeof fd['totalScore'] === 'number' && Number.isFinite(fd['totalScore'])
        ? `${fd['totalScore']}分`
        : '';
    const primaryParts = [grade ? `${grade}级` : '', score].filter(Boolean);
    const bonusCents =
      typeof fd['suggestedBonusCents'] === 'number' &&
      Number.isInteger(fd['suggestedBonusCents']) &&
      fd['suggestedBonusCents'] > 0
        ? fd['suggestedBonusCents']
        : 0;
    return {
      primary: primaryParts.length > 0 ? primaryParts.join(' · ') : '绩效考核',
      secondary: bonusCents > 0 ? `参考 ¥${formatCentsToYuan(bonusCents)} · 不计支出` : '不计支出',
      isNonExpenditure: true,
    };
  }
  if (voucher.type === 'salary_adjustment') {
    const beforeCents =
      typeof fd['beforeMonthlyCents'] === 'number' ? fd['beforeMonthlyCents'] : 0;
    const afterCents =
      typeof fd['afterMonthlyCents'] === 'number' ? fd['afterMonthlyCents'] : 0;
    const deltaCents =
      typeof fd['deltaMonthlyCents'] === 'number'
        ? fd['deltaMonthlyCents']
        : afterCents - beforeCents;
    return {
      primary: `${formatSignedYuanDelta(deltaCents)}/月`,
      secondary: `¥${formatCentsToYuan(beforeCents)}→¥${formatCentsToYuan(afterCents)} · 不计支出`,
      isNonExpenditure: true,
    };
  }
  return {
    primary: formatCentsToYuan(voucher.totalAmountCents),
    isNonExpenditure: isNonExpenditureVoucherType(voucher.type),
  };
}

export function formatPayrollPaymentMethod(raw: unknown): string {
  if (raw === 'online_banking') return '网银转账';
  if (raw === 'cash') return '现金发放';
  return '银行代发';
}

export const VOUCHER_STATUS_LABELS: Record<VoucherStatus, string> = {
  draft: '草稿',
  pending_finance: '待财务审',
  pending_boss: '待老板签',
  approved: '已批准归档',
  paid: '已批准归档',
  rejected: '已驳回',
  voided: '已作废',
};

export const VOUCHER_STATUS_BADGE_CLASS: Record<VoucherStatus, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200',
  pending_finance: 'bg-amber-50 text-amber-800 border-amber-200',
  pending_boss: 'bg-sky-50 text-sky-800 border-sky-200',
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  paid: 'bg-teal-50 text-teal-800 border-teal-200',
  rejected: 'bg-red-50 text-red-700 border-red-200',
  voided: 'bg-slate-100 text-slate-500 border-slate-200',
};

export const APPROVAL_ACTION_LABELS: Record<ApprovalAction, string> = {
  submit: '提交审批',
  withdraw: '撤回为草稿',
  finance_approve: '财务通过',
  finance_reject: '财务驳回',
  boss_sign: '老板签批',
  boss_reject: '老板驳回',
  mark_paid: '标记已打款',
  print: '打印/导出',
  void: '作废单据',
  remind: '发送催办',
};

export interface VoucherFilterParams {
  status?: VoucherStatus | '';
  type?: VoucherType | '';
  q?: string;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

export interface VoucherListResponse {
  items: VoucherDTO[];
  total: number;
  totalAmountCents?: number;
  page?: number;
  pageSize?: number;
  statusCounts: Record<VoucherStatus, number>;
}

export type DateRangePreset = 'this_month' | 'last_month' | 'last_3_months' | 'this_year';

export const DATE_RANGE_PRESETS: Array<{ key: DateRangePreset; label: string }> = [
  { key: 'this_month', label: '本月' },
  { key: 'last_month', label: '上月' },
  { key: 'last_3_months', label: '近3个月' },
  { key: 'this_year', label: '今年' },
];

/**
 * Computes a clamped `[fromDate, toDate]` pair (`YYYY-MM-DD`) for quick history filters.
 */
export function resolveDateRangePreset(
  preset: DateRangePreset,
  today: string,
): { fromDate: string; toDate: string } {
  const parts = today.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]); // 1..12
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return { fromDate: today, toDate: today };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const clampMin = (d: string) => (d < MIN_ALLOWED_DATE ? MIN_ALLOWED_DATE : d);

  if (preset === 'this_month') {
    return {
      fromDate: clampMin(`${year}-${pad(month)}-01`),
      toDate: today,
    };
  }
  if (preset === 'last_month') {
    const prevDate = new Date(Date.UTC(year, month - 2, 1));
    const py = prevDate.getUTCFullYear();
    const pm = prevDate.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const start = clampMin(`${py}-${pad(pm)}-01`);
    const end = `${py}-${pad(pm)}-${pad(lastDay)}`;
    return {
      fromDate: start,
      toDate: end < start ? start : end > today ? today : end,
    };
  }
  if (preset === 'last_3_months') {
    const startDate = new Date(Date.UTC(year, month - 3, 1));
    const sy = startDate.getUTCFullYear();
    const sm = startDate.getUTCMonth() + 1;
    return {
      fromDate: clampMin(`${sy}-${pad(sm)}-01`),
      toDate: today,
    };
  }
  return {
    fromDate: clampMin(`${year}-01-01`),
    toDate: today,
  };
}

/**
 * Builds a clean query string from active voucher filter parameters.
 */
export function buildVoucherQueryString(filters: VoucherFilterParams): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.type) params.set('type', filters.type);
  const q = filters.q?.trim();
  if (q) params.set('q', q);
  if (filters.fromDate) params.set('fromDate', filters.fromDate);
  if (filters.toDate) params.set('toDate', filters.toDate);
  if (filters.page && filters.page > 0) params.set('page', String(filters.page));
  if (filters.pageSize && filters.pageSize > 0) params.set('pageSize', String(filters.pageSize));
  return params.toString();
}

/**
 * Extracts integer net payable cents for travel vouchers (negative means employee refunds company).
 */
export function getTravelNetPayableCents(voucher: VoucherDTO): number | null {
  if (voucher.type !== 'travel') {
    return null;
  }
  const fd = voucher.formData ?? {};
  const explicitNet = fd['netPayableCents'];
  if (typeof explicitNet === 'number' && Number.isSafeInteger(explicitNet)) {
    return explicitNet;
  }
  const preBorrowed = fd['preBorrowedCents'];
  const preCents =
    typeof preBorrowed === 'number' && Number.isSafeInteger(preBorrowed) && preBorrowed >= 0
      ? preBorrowed
      : 0;
  return computeTravelNetPayable(voucher.totalAmountCents, preCents);
}

/**
 * Returns true when a travel voucher's pre-borrowed amount exceeds actual expenses.
 */
export function isNegativeTravelSettlement(voucher: VoucherDTO): boolean {
  const net = getTravelNetPayableCents(voucher);
  return net !== null && net < 0;
}

export function formatYuan(cents: number): string {
  return formatCentsToYuan(cents);
}

export function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Parses a filename from a Content-Disposition header if present.
 */
export function extractDownloadFilename(
  contentDisposition: string | null,
  fallback: string,
): string {
  if (!contentDisposition) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].replace(/["']/g, ''));
    } catch {
      return fallback;
    }
  }
  const plainMatch = /filename="?([^";]+)"?/i.exec(contentDisposition);
  return plainMatch?.[1]?.trim() || fallback;
}

/**
 * Triggers a browser file download from an in-memory Blob and revokes the temporary object URL.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 1000);
}
