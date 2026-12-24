import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeTravelNetPayable,
  formatCentsToYuan,
  type PaperSize,
  type VoucherDTO,
  type VoucherStatus,
} from '@caiwutong/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { chromium, type Browser } from 'playwright-core';
import { detectChromiumExecutablePath } from '../config.js';
import type { AppDb } from '../db/index.js';
import { approvalLogs, attachments, systemSettings, vouchers } from '../db/schema.js';
import { readPrivateFile } from './storage.service.js';

const MIN_DETAIL_ROWS = 5;
const DEFAULT_RENDER_TIMEOUT_MS = 30_000;
const SAFE_DATA_PNG_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

const PAPER_DIMENSIONS: Record<
  PaperSize,
  { widthMm: number; heightMm: number; marginCss: string; label: string; cssClass: string }
> = {
  A4_PORTRAIT: {
    widthMm: 210,
    heightMm: 297,
    marginCss: '12mm 14mm',
    label: 'A4 竖版 (210mm × 297mm)',
    cssClass: 'paper-a4-portrait',
  },
  A5_LANDSCAPE: {
    widthMm: 210,
    heightMm: 148,
    marginCss: '8mm 10mm',
    label: 'A5 横版 (210mm × 148mm)',
    cssClass: 'paper-a5-landscape',
  },
};

const STATUS_LABELS: Record<VoucherStatus, string> = {
  draft: '草稿',
  pending_finance: '待财务审',
  pending_boss: '待老板签',
  approved: '已批准',
  paid: '已打款',
  rejected: '已驳回',
  voided: '已作废',
};

const PAYMENT_TYPE_LABELS: Record<string, string> = {
  loan: '员工借款',
  员工借款: '员工借款',
  vendor_payment: '对公付款',
  对公付款: '对公付款',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank_transfer: '银行转账',
  online_banking: '网银支付',
  cash: '现金',
};

const PAYROLL_PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank_transfer: '银行代发',
  online_banking: '网银转账',
  cash: '现金发放',
};

const PERFORMANCE_CYCLE_LABELS: Record<string, string> = {
  monthly: '月度考核',
  quarterly: '季度考核',
  semi_annual: '半年度考核',
  annual: '年度考核',
};

const SALARY_ADJUSTMENT_TYPE_LABELS: Record<string, string> = {
  probation: '转正调薪',
  promotion: '晋升调薪',
  annual_review: '年度普调',
  special: '专项调整',
  demotion: '降职/岗位调整',
};

export interface PrintSettings {
  companyName: string;
  defaultPaperSize: PaperSize;
  showReprintWatermarkByDefault: boolean;
}

export interface RenderVoucherHtmlOptions {
  paperSize: PaperSize;
  showReprintWatermark: boolean;
  signatureDataUrl?: string;
  financeReviewedAtOverride?: string;
  bossSignedAtOverride?: string;
  dataDir?: string;
}

export interface AttachmentFilePayload {
  mimeType: string;
  buffer: Buffer;
  originalName?: string;
}

export interface ChromiumPoolOptions {
  executablePath?: string;
  renderTimeoutMs?: number;
}

export class PrintServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'PrintServiceError';
  }
}

/**
 * Escapes HTML special characters in user-controlled strings to prevent XSS in rendered templates.
 */
export function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function asText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value);
}

export function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.replace('T', ' ').slice(0, 16);
  }
  const timeZone = process.env.PRINT_TIMEZONE?.trim() || 'Asia/Shanghai';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const lookup = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? '';
    const hourRaw = lookup('hour');
    const hour = hourRaw === '24' ? '00' : hourRaw;
    return `${lookup('year')}-${lookup('month')}-${lookup('day')} ${hour}:${lookup('minute')}`;
  } catch {
    return iso.replace('T', ' ').slice(0, 16);
  }
}

function resolveBundledTemplatesDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const candidates = [
    path.resolve(currentDir, '../../templates/vouchers'),
    path.resolve(currentDir, '../templates/vouchers'),
    path.resolve(process.cwd(), 'templates/vouchers'),
    path.resolve(process.cwd(), 'apps/server/templates/vouchers'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'print-base.css'))) {
      return dir;
    }
  }

  return candidates[0]!;
}

async function loadTemplateFile(filename: string, dataDir?: string): Promise<string> {
  if (dataDir) {
    const overridePath = path.resolve(dataDir, 'templates', filename);
    if (fs.existsSync(overridePath)) {
      return fsp.readFile(overridePath, 'utf8');
    }
  }

  const bundledDir = resolveBundledTemplatesDir();
  const bundledPath = path.join(bundledDir, filename);
  return fsp.readFile(bundledPath, 'utf8');
}

function buildItemRowsHtml(voucher: VoucherDTO): string {
  const items = voucher.items ?? [];
  const totalRows = Math.max(MIN_DETAIL_ROWS, items.length);
  const rows: string[] = [];

  for (let i = 0; i < totalRows; i += 1) {
    const item = items[i];
    if (item) {
      const qtyText =
        item.quantity !== null && item.quantity !== undefined ? String(item.quantity) : '';
      rows.push(
        `<tr class="detail-row">` +
          `<td class="center-cell mono">${i + 1}</td>` +
          `<td class="center-cell mono">${escapeHtml(item.itemDate)}</td>` +
          `<td class="center-cell">${escapeHtml(item.category)}</td>` +
          `<td>${escapeHtml(item.description)}</td>` +
          `<td class="num-col">${escapeHtml(qtyText)}</td>` +
          `<td class="amount-col">${escapeHtml(formatCentsToYuan(item.amountCents))}</td>` +
          `</tr>`,
      );
    } else {
      rows.push(
        `<tr class="detail-row blank-row">` +
          `<td class="center-cell mono">&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `</tr>`,
      );
    }
  }

  return rows.join('\n');
}

function buildPerformanceItemRowsHtml(voucher: VoucherDTO): string {
  const items = voucher.items ?? [];
  const totalRows = Math.max(MIN_DETAIL_ROWS, items.length);
  const rows: string[] = [];

  for (let i = 0; i < totalRows; i += 1) {
    const item = items[i];
    if (item) {
      const weightRaw = item.extra?.['weightPct'] ?? item.quantity;
      const weightText =
        typeof weightRaw === 'number' && Number.isFinite(weightRaw) ? `${weightRaw}%` : '';
      const scoreRaw = item.extra?.['score'];
      const scoreText =
        typeof scoreRaw === 'number' && Number.isFinite(scoreRaw) ? `${scoreRaw} 分` : '';
      rows.push(
        `<tr class="detail-row">` +
          `<td class="center-cell mono">${i + 1}</td>` +
          `<td class="center-cell">${escapeHtml(item.category)}</td>` +
          `<td colspan="2">${escapeHtml(item.description)}</td>` +
          `<td class="num-col">${escapeHtml(weightText)}</td>` +
          `<td class="amount-col">${escapeHtml(scoreText)}</td>` +
          `</tr>`,
      );
    } else {
      rows.push(
        `<tr class="detail-row blank-row">` +
          `<td class="center-cell mono">&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td colspan="2">&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `</tr>`,
      );
    }
  }

  return rows.join('\n');
}

function buildSalaryAdjustmentItemRowsHtml(voucher: VoucherDTO): string {
  const items = voucher.items ?? [];
  const totalRows = Math.max(MIN_DETAIL_ROWS, items.length);
  const rows: string[] = [];

  for (let i = 0; i < totalRows; i += 1) {
    const item = items[i];
    if (item) {
      const beforeCents =
        typeof item.extra?.['beforeCents'] === 'number' ? item.extra['beforeCents'] : 0;
      const afterCents =
        typeof item.extra?.['afterCents'] === 'number'
          ? item.extra['afterCents']
          : item.amountCents;
      const deltaCents = afterCents - beforeCents;
      const deltaText =
        deltaCents > 0
          ? `+${formatCentsToYuan(deltaCents)}`
          : deltaCents < 0
            ? `-${formatCentsToYuan(Math.abs(deltaCents))}`
            : '0.00';
      rows.push(
        `<tr class="detail-row">` +
          `<td class="center-cell mono">${i + 1}</td>` +
          `<td class="center-cell">${escapeHtml(item.category)}</td>` +
          `<td>${escapeHtml(item.description)}</td>` +
          `<td class="amount-col">${escapeHtml(formatCentsToYuan(beforeCents))}</td>` +
          `<td class="amount-col">${escapeHtml(formatCentsToYuan(afterCents))}</td>` +
          `<td class="amount-col">${escapeHtml(deltaText)}</td>` +
          `</tr>`,
      );
    } else {
      rows.push(
        `<tr class="detail-row blank-row">` +
          `<td class="center-cell mono">&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `<td>&nbsp;</td>` +
          `</tr>`,
      );
    }
  }

  return rows.join('\n');
}

function sanitizePngDataUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const compact = rawUrl.trim().replace(/\s+/g, '');
  if (!SAFE_DATA_PNG_PATTERN.test(compact)) {
    return null;
  }
  return compact;
}

/**
 * Loads print-related defaults from `system_settings`.
 */
export function loadPrintSettings(appDb: AppDb): PrintSettings {
  const rows = appDb.db.select().from(systemSettings).all();
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }

  const rawPaper = map.get('defaultPaperSize');
  const defaultPaperSize: PaperSize =
    rawPaper === 'A5_LANDSCAPE' ? 'A5_LANDSCAPE' : 'A4_PORTRAIT';

  return {
    companyName: map.get('companyName')?.trim() || '示例科技有限公司',
    defaultPaperSize,
    showReprintWatermarkByDefault: map.get('showReprintWatermarkByDefault') !== 'false',
  };
}

/**
 * Renders a self-contained HTML voucher document with inlined CSS and strict XSS escaping.
 */
export async function renderVoucherHtml(
  voucherDetail: VoucherDTO,
  settings: PrintSettings,
  opts: RenderVoucherHtmlOptions,
): Promise<string> {
  const templateName = `${voucherDetail.type}.html`;
  const [templateHtml, baseCss] = await Promise.all([
    loadTemplateFile(templateName, opts.dataDir),
    loadTemplateFile('print-base.css', opts.dataDir),
  ]);

  const paper = PAPER_DIMENSIONS[opts.paperSize];
  const pageSizeCss = `@page { size: ${paper.widthMm}mm ${paper.heightMm}mm; margin: ${paper.marginCss}; }`;
  const formData = voucherDetail.formData ?? {};

  const safeSigUrl = sanitizePngDataUrl(opts.signatureDataUrl);
  const bossSignatureHtml = safeSigUrl
    ? `<img class="boss-signature-img" src="${escapeHtml(safeSigUrl)}" alt="老板签字" />`
    : '';

  const reprintWatermark = opts.showReprintWatermark
    ? `<div class="reprint-watermark">复打件 · 第 ${voucherDetail.printCount + 1} 次</div>`
    : '';

  const realAttachmentCount = Array.isArray(voucherDetail.attachments)
    ? voucherDetail.attachments.length
    : null;
  const attachmentCountRaw = formData['attachmentCount'];
  const attachmentCount =
    realAttachmentCount !== null
      ? String(realAttachmentCount)
      : typeof attachmentCountRaw === 'number' && Number.isFinite(attachmentCountRaw)
        ? String(attachmentCountRaw)
        : '0';

  const preBorrowedCents =
    typeof formData['preBorrowedCents'] === 'number' &&
    Number.isInteger(formData['preBorrowedCents']) &&
    formData['preBorrowedCents'] >= 0
      ? formData['preBorrowedCents']
      : 0;
  const netPayableCents =
    typeof formData['netPayableCents'] === 'number' && Number.isInteger(formData['netPayableCents'])
      ? formData['netPayableCents']
      : voucherDetail.type === 'travel'
        ? computeTravelNetPayable(voucherDetail.totalAmountCents, preBorrowedCents)
        : voucherDetail.totalAmountCents;

  const netPayableLabel = netPayableCents < 0 ? '应退回公司' : '应补付净额';
  const netPayableYuan = formatCentsToYuan(Math.abs(netPayableCents));

  const startDate = asText(formData['startDate']).trim();
  const endDate = asText(formData['endDate']).trim();
  const travelDateRange =
    startDate || endDate ? [startDate || '-', endDate || '-'].join(' 至 ') : '-';
  const travelDays =
    typeof formData['days'] === 'number' || typeof formData['days'] === 'string'
      ? `${asText(formData['days'])} 天`
      : '-';

  const rawPaymentType = asText(formData['paymentType']).trim();
  const paymentTypeLabel = PAYMENT_TYPE_LABELS[rawPaymentType] ?? (rawPaymentType || '-');

  const rawPaymentMethod = asText(formData['paymentMethod']).trim();
  const paymentMethodLabel = PAYMENT_METHOD_LABELS[rawPaymentMethod] ?? (rawPaymentMethod || '-');

  const payrollHeadcount =
    typeof formData['headcount'] === 'number' &&
    Number.isInteger(formData['headcount']) &&
    formData['headcount'] > 0
      ? `${formData['headcount']} 人`
      : '-';

  const payrollSummaryParts: string[] = [];
  const payrollBreakdownSpecs: Array<[string, string]> = [
    ['grossAmountCents', '应发合计'],
    ['socialSecurityCents', '社保公积金代扣'],
    ['taxCents', '个税代扣'],
    ['otherDeductionCents', '其他扣款'],
  ];
  for (const [key, label] of payrollBreakdownSpecs) {
    const val = formData[key];
    if (typeof val === 'number' && Number.isInteger(val) && val > 0) {
      payrollSummaryParts.push(`${label}：¥ ${formatCentsToYuan(val)}`);
    }
  }
  const payrollSummaryText =
    payrollSummaryParts.length > 0 ? payrollSummaryParts.join(' ｜ ') : '详见所附薪资明细表';

  // Performance review tokens
  const perfCycleRaw = asText(formData['cycleType']).trim();
  const perfCycleLabel = PERFORMANCE_CYCLE_LABELS[perfCycleRaw] ?? (perfCycleRaw || '季度考核');
  const perfTotalScore =
    typeof formData['totalScore'] === 'number' && Number.isFinite(formData['totalScore'])
      ? `${formData['totalScore']} 分`
      : '-';
  const perfGrade = asText(formData['grade']).trim() || '-';
  const perfCoeff =
    typeof formData['performanceCoefficient'] === 'number' &&
    Number.isFinite(formData['performanceCoefficient'])
      ? String(formData['performanceCoefficient'])
      : '-';
  const perfBonusCents =
    typeof formData['suggestedBonusCents'] === 'number' &&
    Number.isInteger(formData['suggestedBonusCents']) &&
    formData['suggestedBonusCents'] > 0
      ? formData['suggestedBonusCents']
      : 0;
  const perfResultParts = [
    `综合评分：${perfTotalScore}`,
    `考核等级：${perfGrade}`,
    `绩效系数：${perfCoeff}`,
  ];
  if (perfBonusCents > 0) {
    perfResultParts.push(`参考绩效奖金：¥ ${formatCentsToYuan(perfBonusCents)}`);
  }
  perfResultParts.push('（审批依据单 · 不计入台账支出）');
  const perfResultSummary = perfResultParts.join(' ｜ ');

  // Salary adjustment tokens
  const salAdjTypeRaw = asText(formData['adjustmentType']).trim();
  const salAdjTypeLabel =
    SALARY_ADJUSTMENT_TYPE_LABELS[salAdjTypeRaw] ?? (salAdjTypeRaw || '薪资调整');
  const salBeforeCents =
    typeof formData['beforeMonthlyCents'] === 'number' &&
    Number.isInteger(formData['beforeMonthlyCents'])
      ? formData['beforeMonthlyCents']
      : 0;
  const salAfterCents =
    typeof formData['afterMonthlyCents'] === 'number' &&
    Number.isInteger(formData['afterMonthlyCents'])
      ? formData['afterMonthlyCents']
      : 0;
  const salDeltaCents =
    typeof formData['deltaMonthlyCents'] === 'number' &&
    Number.isInteger(formData['deltaMonthlyCents'])
      ? formData['deltaMonthlyCents']
      : salAfterCents - salBeforeCents;
  const salDeltaText =
    salDeltaCents > 0
      ? `+¥ ${formatCentsToYuan(salDeltaCents)}`
      : salDeltaCents < 0
        ? `-¥ ${formatCentsToYuan(Math.abs(salDeltaCents))}`
        : '¥ 0.00';
  const salRatioRaw = formData['adjustmentRatioPct'];
  const salRatioText =
    typeof salRatioRaw === 'number' && Number.isFinite(salRatioRaw)
      ? `调幅 ${salRatioRaw > 0 ? '+' : ''}${salRatioRaw}%`
      : '调幅 —';
  const salTotalSummary = `${salRatioText} ｜ 审批依据单 · 不计入台账支出`;

  const applicantName = voucherDetail.applicantName?.trim() || '-';
  const actualClaimant = asText(formData['actualClaimant']).trim() || applicantName;
  const actualTraveler = asText(formData['actualTraveler']).trim() || applicantName;

  const tokens: Record<string, string> = {
    PAGE_SIZE_CSS: pageSizeCss,
    PRINT_BASE_CSS: baseCss,
    PAPER_CLASS: paper.cssClass,
    PAPER_LABEL: escapeHtml(paper.label),
    REPRINT_WATERMARK: reprintWatermark,
    COMPANY_NAME: escapeHtml(settings.companyName),
    VOUCHER_NO: escapeHtml(voucherDetail.voucherNo),
    OCCURRED_DATE: escapeHtml(voucherDetail.occurredDate),
    DEPARTMENT: escapeHtml(voucherDetail.department),
    APPLICANT_NAME: escapeHtml(applicantName),
    ACTUAL_CLAIMANT: escapeHtml(actualClaimant),
    ACTUAL_TRAVELER: escapeHtml(actualTraveler),
    TITLE: escapeHtml(voucherDetail.title),
    STATUS_LABEL: escapeHtml(STATUS_LABELS[voucherDetail.status] ?? voucherDetail.status),
    ATTACHMENT_COUNT: escapeHtml(attachmentCount),
    ITEMS_ROWS: buildItemRowsHtml(voucherDetail),
    TOTAL_AMOUNT_UPPER: escapeHtml(voucherDetail.totalAmountUpper),
    TOTAL_AMOUNT_YUAN: escapeHtml(formatCentsToYuan(voucherDetail.totalAmountCents)),
    REMARK: escapeHtml(asText(formData['remark']).trim() || '-'),
    CREATED_AT_SHORT: escapeHtml(formatShortTimestamp(voucherDetail.createdAt)),
    FINANCE_REVIEWER_NAME: escapeHtml(voucherDetail.financeReviewerName?.trim() || '待审核'),
    FINANCE_REVIEWED_AT_SHORT: escapeHtml(
      opts.financeReviewedAtOverride !== undefined
        ? opts.financeReviewedAtOverride
        : formatShortTimestamp(voucherDetail.financeReviewedAt),
    ),
    FINANCE_REMARK: escapeHtml(voucherDetail.financeRemark?.trim() || ''),
    BOSS_SIGNATURE_HTML: bossSignatureHtml,
    BOSS_SIGNER_NAME: escapeHtml(voucherDetail.bossSignerName?.trim() || '待签批'),
    BOSS_SIGNED_AT_SHORT: escapeHtml(
      opts.bossSignedAtOverride !== undefined
        ? opts.bossSignedAtOverride
        : formatShortTimestamp(voucherDetail.bossSignedAt),
    ),
    BOSS_REMARK: escapeHtml(voucherDetail.bossRemark?.trim() || ''),
    PAID_BY_NAME: escapeHtml(voucherDetail.paidByName?.trim() || '待打款'),
    PAID_AT_SHORT: escapeHtml(formatShortTimestamp(voucherDetail.paidAt)),
    PAYMENT_REF_NO: escapeHtml(
      voucherDetail.paymentRefNo ? `流水: ${voucherDetail.paymentRefNo}` : '',
    ),
    PRINT_COUNT: String(voucherDetail.printCount),
    GENERATED_AT_SHORT: escapeHtml(formatShortTimestamp(new Date().toISOString())),
    DESTINATION: escapeHtml(asText(formData['destination']).trim() || '-'),
    TRAVEL_DATE_RANGE: escapeHtml(travelDateRange),
    TRAVEL_DAYS: escapeHtml(travelDays),
    TRAVEL_REASON: escapeHtml(asText(formData['reason']).trim() || voucherDetail.title),
    RELATED_LOAN_VOUCHER_ID: escapeHtml(asText(formData['relatedLoanVoucherId']).trim() || '-'),
    PRE_BORROWED_YUAN: escapeHtml(formatCentsToYuan(preBorrowedCents)),
    NET_PAYABLE_LABEL: escapeHtml(netPayableLabel),
    NET_PAYABLE_YUAN: escapeHtml(netPayableYuan),
    PAYMENT_TYPE_LABEL: escapeHtml(paymentTypeLabel),
    PAYMENT_METHOD_LABEL: escapeHtml(paymentMethodLabel),
    PAYEE_NAME: escapeHtml(asText(formData['payeeName']).trim() || '-'),
    BANK_NAME: escapeHtml(asText(formData['bankName']).trim() || '-'),
    BANK_ACCOUNT: escapeHtml(asText(formData['bankAccount']).trim() || '-'),
    CONTRACT_NO: escapeHtml(asText(formData['contractNo']).trim() || '-'),
    EXPECTED_REPAY_DATE: escapeHtml(asText(formData['expectedRepayDate']).trim() || '-'),
    HANDLER_NAME: escapeHtml(asText(formData['handlerName']).trim() || applicantName),
    PAYROLL_MONTH: escapeHtml(asText(formData['payrollMonth']).trim() || '-'),
    PAYROLL_HEADCOUNT: escapeHtml(payrollHeadcount),
    PAYROLL_PAYMENT_METHOD_LABEL: escapeHtml(
      PAYROLL_PAYMENT_METHOD_LABELS[rawPaymentMethod] ?? (rawPaymentMethod || '银行代发'),
    ),
    PAYROLL_PAY_DATE: escapeHtml(asText(formData['payDate']).trim() || '-'),
    PAYROLL_SUMMARY_TEXT: escapeHtml(payrollSummaryText),
    PERF_ITEMS_ROWS: buildPerformanceItemRowsHtml(voucherDetail),
    PERF_EMPLOYEE_NAME: escapeHtml(asText(formData['employeeName']).trim() || '-'),
    PERF_EMPLOYEE_POSITION: escapeHtml(asText(formData['employeePosition']).trim() || '-'),
    PERF_CYCLE_LABEL: escapeHtml(perfCycleLabel),
    PERF_REVIEW_PERIOD: escapeHtml(asText(formData['reviewPeriod']).trim() || '-'),
    PERF_EVALUATOR_NAME: escapeHtml(asText(formData['evaluatorName']).trim() || '-'),
    PERF_RESULT_SUMMARY: escapeHtml(perfResultSummary),
    PERF_EVALUATION_SUMMARY: escapeHtml(asText(formData['evaluationSummary']).trim() || '-'),
    SAL_ITEMS_ROWS: buildSalaryAdjustmentItemRowsHtml(voucherDetail),
    SAL_EMPLOYEE_NAME: escapeHtml(asText(formData['employeeName']).trim() || '-'),
    SAL_EMPLOYEE_POSITION: escapeHtml(asText(formData['employeePosition']).trim() || '-'),
    SAL_NEW_POSITION: escapeHtml(
      asText(formData['newPosition']).trim() || asText(formData['employeePosition']).trim() || '-',
    ),
    SAL_ADJUSTMENT_TYPE_LABEL: escapeHtml(salAdjTypeLabel),
    SAL_EFFECTIVE_MONTH: escapeHtml(asText(formData['effectiveMonth']).trim() || '-'),
    SAL_BEFORE_YUAN: escapeHtml(formatCentsToYuan(salBeforeCents)),
    SAL_AFTER_YUAN: escapeHtml(formatCentsToYuan(salAfterCents)),
    SAL_DELTA_YUAN: escapeHtml(salDeltaText),
    SAL_TOTAL_SUMMARY: escapeHtml(salTotalSummary),
    SAL_ADJUSTMENT_REASON: escapeHtml(asText(formData['adjustmentReason']).trim() || '-'),
  };

  return templateHtml.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) => {
    return Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key]! : match;
  });
}

function isBrowserDisconnectError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('Target page, context or browser has been closed') ||
    message.includes('Browser has been closed') ||
    message.includes('browser has disconnected') ||
    message.includes('Connection closed')
  );
}

/**
 * Persistent headless Chromium pool with lazy initialization, request-level SSRF blocking,
 * render timeouts, and automatic browser recreation after crashes or disconnects.
 */
export class ChromiumPool {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private closing = false;
  private readonly executablePath: string | undefined;
  private readonly renderTimeoutMs: number;

  constructor(opts: ChromiumPoolOptions = {}) {
    this.executablePath = opts.executablePath ?? detectChromiumExecutablePath();
    this.renderTimeoutMs = opts.renderTimeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
  }

  /**
   * Returns the active Playwright Browser instance, launching or recreating it on demand.
   */
  async getBrowser(): Promise<Browser> {
    if (this.closing) {
      throw new PrintServiceError(503, 'PRINT_POOL_CLOSED', '打印渲染引擎正在关闭');
    }

    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }

    this.browser = null;

    if (!this.launching) {
      this.launching = this.launchBrowser().finally(() => {
        this.launching = null;
      });
    }

    return this.launching;
  }

  private async launchBrowser(): Promise<Browser> {
    if (!this.executablePath) {
      throw new PrintServiceError(
        503,
        'CHROMIUM_NOT_FOUND',
        '未检测到可用的 Chromium / Google Chrome 可执行文件',
      );
    }

    const launched = await chromium.launch({
      executablePath: this.executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });

    launched.on('disconnected', () => {
      if (this.browser === launched) {
        this.browser = null;
      }
    });

    this.browser = launched;
    return launched;
  }

  private async renderWithBrowser(
    browser: Browser,
    html: string,
    paperSize: PaperSize,
  ): Promise<Buffer> {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(this.renderTimeoutMs);

      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url === 'about:blank' || url.startsWith('data:')) {
          await route.continue().catch(() => undefined);
          return;
        }
        await route.abort().catch(() => undefined);
      });

      const dims = PAPER_DIMENSIONS[paperSize];
      let timer: NodeJS.Timeout | undefined;

      try {
        const pdfPromise = (async () => {
          await page.setContent(html, {
            waitUntil: 'load',
            timeout: this.renderTimeoutMs,
          });
          const pdfBytes = await page.pdf({
            preferCSSPageSize: true,
            printBackground: true,
            width: `${dims.widthMm}mm`,
            height: `${dims.heightMm}mm`,
          });
          return Buffer.from(pdfBytes);
        })();

        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new PrintServiceError(504, 'PRINT_TIMEOUT', 'PDF 渲染超时'));
          }, this.renderTimeoutMs);
        });

        return await Promise.race([pdfPromise, timeoutPromise]);
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  /**
   * Renders an HTML string into a physical millimeter-sized PDF buffer,
   * automatically recovering once if the underlying browser crashed or disconnected.
   */
  async renderHtmlToPdf(html: string, paperSize: PaperSize): Promise<Buffer> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const browser = await this.getBrowser();
      try {
        return await this.renderWithBrowser(browser, html, paperSize);
      } catch (err) {
        if (attempt === 0 && (!browser.isConnected() || isBrowserDisconnectError(err))) {
          if (this.browser === browser) {
            this.browser = null;
          }
          continue;
        }
        throw err;
      }
    }

    throw new PrintServiceError(500, 'PRINT_RENDER_FAILED', 'PDF 渲染失败');
  }

  /**
   * Gracefully shuts down the underlying browser instance.
   */
  async close(): Promise<void> {
    this.closing = true;
    const pendingLaunch = this.launching;
    if (pendingLaunch) {
      await pendingLaunch.catch(() => undefined);
    }
    const active = this.browser;
    this.browser = null;
    if (active) {
      await active.close().catch(() => undefined);
    }
  }
}

/**
 * Renders a voucher DTO directly into a PDF buffer via `ChromiumPool`.
 */
export async function generateVoucherPdfBuffer(
  voucherDetail: VoucherDTO,
  settings: PrintSettings,
  opts: RenderVoucherHtmlOptions,
  pool: ChromiumPool,
): Promise<Buffer> {
  const html = await renderVoucherHtml(voucherDetail, settings, opts);
  return pool.renderHtmlToPdf(html, opts.paperSize);
}

function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

/**
 * Merges a rendered voucher PDF buffer with binary image (`png`/`jpeg`/`webp`) and multi-page PDF attachments.
 */
export async function mergeVoucherWithAttachmentsPdf(
  voucherPdfBuffer: Buffer,
  attachmentFiles: AttachmentFilePayload[],
  paperSize: PaperSize = 'A4_PORTRAIT',
  pool?: ChromiumPool,
): Promise<Buffer> {
  const merged = await PDFDocument.load(voucherPdfBuffer);
  const dims = PAPER_DIMENSIONS[paperSize];
  const pageWidthPt = mmToPt(dims.widthMm);
  const pageHeightPt = mmToPt(dims.heightMm);
  const marginPt = mmToPt(10);
  const maxContentW = pageWidthPt - marginPt * 2;
  const maxContentH = pageHeightPt - marginPt * 2;

  let localPool: ChromiumPool | undefined;

  try {
    for (const att of attachmentFiles) {
      try {
        if (att.mimeType === 'application/pdf') {
          const attPdf = await PDFDocument.load(att.buffer, { ignoreEncryption: true });
          const copied = await merged.copyPages(attPdf, attPdf.getPageIndices());
          for (const p of copied) {
            merged.addPage(p);
          }
          continue;
        }

        if (att.mimeType === 'image/png' || att.mimeType === 'image/jpeg') {
          const embedded =
            att.mimeType === 'image/png'
              ? await merged.embedPng(att.buffer)
              : await merged.embedJpg(att.buffer);
          const page = merged.addPage([pageWidthPt, pageHeightPt]);
          const scale = Math.min(maxContentW / embedded.width, maxContentH / embedded.height);
          const drawW = embedded.width * scale;
          const drawH = embedded.height * scale;
          page.drawImage(embedded, {
            x: (pageWidthPt - drawW) / 2,
            y: (pageHeightPt - drawH) / 2,
            width: drawW,
            height: drawH,
          });
          continue;
        }

        if (att.mimeType === 'image/webp') {
          const activePool = pool ?? (localPool ??= new ChromiumPool());
          const dataUrl = `data:image/webp;base64,${att.buffer.toString('base64')}`;
          const pageCss = `@page { size: ${dims.widthMm}mm ${dims.heightMm}mm; margin: 0; }`;
          const imgHtml =
            `<!DOCTYPE html><html><head><style>${pageCss}` +
            `*{box-sizing:border-box;}` +
            `html,body{margin:0;padding:10mm;width:${dims.widthMm}mm;height:${dims.heightMm}mm;overflow:hidden;display:flex;align-items:center;justify-content:center;background:#fff;}` +
            `img{max-width:100%;max-height:100%;object-fit:contain;}` +
            `</style></head><body><img src="${dataUrl}" alt="attachment" /></body></html>`;
          const singlePagePdf = await activePool.renderHtmlToPdf(imgHtml, paperSize);
          const webpPdf = await PDFDocument.load(singlePagePdf);
          const copied = await merged.copyPages(webpPdf, webpPdf.getPageIndices());
          for (const p of copied) {
            merged.addPage(p);
          }
        }
      } catch (err) {
        if (err instanceof PrintServiceError) {
          throw err;
        }
        const label = att.originalName?.trim() || 'attachment';
        throw new PrintServiceError(
          422,
          'UNPROCESSABLE_ATTACHMENT',
          `附件文件 "${label}" 已损坏或格式不受支持，无法合订导出`,
        );
      }
    }

    return Buffer.from(await merged.save());
  } finally {
    if (localPool) {
      await localPool.close();
    }
  }
}

/**
 * Loads the voucher's stored boss signature PNG as a Base64 Data URL when available.
 */
export async function loadVoucherSignatureDataUrl(
  dataDir: string,
  signaturePath: string | null | undefined,
): Promise<string | undefined> {
  if (!signaturePath) {
    return undefined;
  }
  try {
    const pngBuffer = await readPrivateFile(dataDir, signaturePath);
    return `data:image/png;base64,${pngBuffer.toString('base64')}`;
  } catch {
    return undefined;
  }
}

/**
 * Loads all private attachment buffers for a voucher ordered chronologically (invoices before receipts).
 */
export async function loadVoucherAttachmentFiles(
  appDb: AppDb,
  voucherId: string,
): Promise<AttachmentFilePayload[]> {
  const rows = appDb.db
    .select()
    .from(attachments)
    .where(eq(attachments.voucherId, voucherId))
    .orderBy(asc(attachments.kind), asc(attachments.createdAt))
    .all();

  const payloads: AttachmentFilePayload[] = [];
  for (const row of rows) {
    const buffer = await readPrivateFile(appDb.dataDir, row.storagePath);
    payloads.push({
      mimeType: row.mimeType,
      buffer,
      originalName: row.originalName,
    });
  }
  return payloads;
}

/**
 * Atomically increments `printCount`, sets `lastPrintedAt`, and inserts a `print` row in `approvalLogs`.
 */
export function recordVoucherPrint(
  appDb: AppDb,
  voucherId: string,
  operatorId: string,
  paperSize: PaperSize,
  includeAttachments: boolean,
): { printCount: number; lastPrintedAt: string } {
  return appDb.sqlite.transaction(() => {
    const existing = appDb.db
      .select({
        id: vouchers.id,
        status: vouchers.status,
        printCount: vouchers.printCount,
      })
      .from(vouchers)
      .where(eq(vouchers.id, voucherId))
      .get();

    if (!existing) {
      throw new PrintServiceError(404, 'NOT_FOUND', '报销单不存在');
    }

    const nowIso = new Date().toISOString();
    appDb.db
      .update(vouchers)
      .set({
        printCount: sql`${vouchers.printCount} + 1`,
        lastPrintedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(vouchers.id, voucherId))
      .run();

    const updated = appDb.db
      .select({ printCount: vouchers.printCount })
      .from(vouchers)
      .where(eq(vouchers.id, voucherId))
      .get();

    const paperLabel = paperSize === 'A5_LANDSCAPE' ? 'A5横版' : 'A4竖版';
    const attachLabel = includeAttachments ? '（含合订附件）' : '';
    appDb.db
      .insert(approvalLogs)
      .values({
        id: crypto.randomUUID(),
        voucherId,
        operatorId,
        action: 'print',
        fromStatus: existing.status,
        toStatus: existing.status,
        comment: `导出打印 PDF (${paperLabel})${attachLabel}`,
        createdAt: nowIso,
      })
      .run();

    return {
      printCount: updated?.printCount ?? existing.printCount + 1,
      lastPrintedAt: nowIso,
    };
  }).immediate();
}
