import { isValidCalendarDate } from './date.js';
import type { PerformanceGrade } from './types.js';

export const PERFORMANCE_GRADE_COEFFICIENTS: Record<PerformanceGrade, number> = {
  S: 1.3,
  A: 1.15,
  B: 1.0,
  C: 0.8,
  D: 0,
};

export const MAX_VOUCHER_ITEMS = 50;
export const MAX_VOUCHER_ATTACHMENTS = 20;
export const MAX_PAYROLL_HEADCOUNT = 9999;
export const MAX_ATTACHMENT_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_VERIFY_FILE_BYTES = 64 * 1024;

export const FIELD_MAX_LENGTH = {
  title: 200,
  department: 100,
  itemCategory: 100,
  itemDescription: 500,
  personName: 64,
  destination: 100,
  payeeName: 100,
  bankName: 100,
  contractNo: 80,
  travelReason: 200,
  remark: 500,
  comment: 500,
  paymentRefNo: 120,
  searchQuery: 120,
  username: 64,
  password: 128,
  wecomUserId: 64,
  companyName: 120,
  wecomCorpId: 128,
  wecomAgentId: 64,
  wecomSecret: 256,
  url: 500,
  verifyFilename: 128,
  position: 64,
  reviewPeriod: 40,
  evaluationSummary: 500,
  adjustmentReason: 500,
} as const;

export const USERNAME_REGEX = /^[a-zA-Z0-9_.-]{2,64}$/;
export const WECOM_USER_ID_REGEX = /^[a-zA-Z0-9_.@-]{1,64}$/;
export const CHINA_MOBILE_REGEX = /^1[3-9]\d{9}$/;
export const BANK_ACCOUNT_DIGITS_REGEX = /^\d{8,30}$/;
export const VERIFY_FILENAME_REGEX = /^WW_verify_[A-Za-z0-9_-]+\.txt$/;

const ALLOWED_ATTACHMENT_EXT_REGEX = /\.(?:jpe?g|png|webp|gif|heic|heif|pdf)$/i;

function toHalfWidthDigitsAndDot(raw: string): string {
  return raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/。/g, '.');
}

export function sanitizeBankAccountInput(raw: string): string {
  const half = toHalfWidthDigitsAndDot(raw);
  const filtered = half.replace(/[^0-9 ]/g, '').replace(/^\s+/, '').replace(/ {2,}/g, ' ');
  let digitsCount = 0;
  let result = '';
  for (const ch of filtered) {
    if (ch === ' ') {
      if (digitsCount < 30 && result.length > 0 && !result.endsWith(' ')) {
        result += ch;
      }
    } else {
      if (digitsCount >= 30) {
        break;
      }
      digitsCount += 1;
      result += ch;
    }
  }
  return result;
}

export function normalizeBankAccount(raw: string): string {
  return toHalfWidthDigitsAndDot(raw).replace(/\s+/g, '');
}

export function validateBankAccount(raw: string): string | null {
  const normalized = normalizeBankAccount(raw);
  if (!BANK_ACCOUNT_DIGITS_REGEX.test(normalized)) {
    return '银行账号需为 8–30 位纯数字';
  }
  return null;
}

export function sanitizeChinaMobileInput(raw: string): string {
  return toHalfWidthDigitsAndDot(raw).replace(/\D/g, '').slice(0, 11);
}

export function validateChinaMobile(raw: string): string | null {
  const trimmed = raw.trim();
  if (!CHINA_MOBILE_REGEX.test(trimmed)) {
    return '手机号需为 11 位中国大陆手机号码';
  }
  return null;
}

export function validateHttpUrl(raw: string, label = '网址'): string | null {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > FIELD_MAX_LENGTH.url ||
    /\s/.test(trimmed)
  ) {
    return `${label}必须是有效的 http:// 或 https:// 地址`;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return `${label}必须是有效的 http:// 或 https:// 地址`;
    }
    return null;
  } catch {
    return `${label}必须是有效的 http:// 或 https:// 地址`;
  }
}

export function sanitizeTravelDaysInput(raw: string): string {
  const half = toHalfWidthDigitsAndDot(raw);
  const cleaned = half.replace(/[^0-9.]/g, '');
  if (!cleaned) {
    return '';
  }
  const firstDot = cleaned.indexOf('.');
  if (firstDot >= 0) {
    const intRaw = cleaned.slice(0, firstDot).replace(/^0+(?=\d)/, '').slice(0, 3);
    const intPart = intRaw || '0';
    const fracPart = cleaned.slice(firstDot + 1).replace(/\./g, '').slice(0, 1);
    return `${intPart}.${fracPart}`;
  }
  return cleaned.replace(/^0+(?=\d)/, '').slice(0, 3);
}

export function validateTravelDays(raw: string | number): {
  days: number;
  error: string | null;
} {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return { days: 0, error: '出差天数必须为 0.5 的倍数（0.5～365 天）' };
    }
    num = Number(trimmed);
  }

  if (
    !Number.isFinite(num) ||
    num < 0.5 ||
    num > 365 ||
    Math.round(num * 2) !== num * 2
  ) {
    return { days: 0, error: '出差天数必须为 0.5 的倍数（0.5～365 天）' };
  }

  return { days: num, error: null };
}

export function calculateInclusiveDays(startDate: string, endDate: string): number | null {
  if (
    !isValidCalendarDate(startDate) ||
    !isValidCalendarDate(endDate) ||
    startDate > endDate
  ) {
    return null;
  }
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const startUtc = Date.UTC(sy!, sm! - 1, sd!);
  const endUtc = Date.UTC(ey!, em! - 1, ed!);
  const diffDays = Math.round((endUtc - startUtc) / 86_400_000) + 1;
  if (!Number.isFinite(diffDays) || diffDays < 1) {
    return null;
  }
  return Math.min(365, diffDays);
}

export function sanitizeIntegerInput(raw: string, maxDigits = 3): string {
  const digits = toHalfWidthDigitsAndDot(raw).replace(/\D/g, '');
  if (!digits) {
    return '';
  }
  return digits.replace(/^0+(?=\d)/, '').slice(0, maxDigits);
}

export function validateOverdueRemindHours(raw: string | number): {
  hours: number;
  error: string | null;
} {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      return { hours: 0, error: '超时自动催办阈值必须为 0 到 720 之间的整数' };
    }
    num = Number.parseInt(trimmed, 10);
  }

  if (!Number.isInteger(num) || num < 0 || num > 720) {
    return { hours: 0, error: '超时自动催办阈值必须为 0 到 720 之间的整数' };
  }

  return { hours: num, error: null };
}

export function validatePayrollHeadcount(raw: string | number): {
  headcount: number;
  error: string | null;
} {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      return { headcount: 0, error: `发薪人数必须为 1～${MAX_PAYROLL_HEADCOUNT} 的整数` };
    }
    num = Number.parseInt(trimmed, 10);
  }

  if (!Number.isInteger(num) || num < 1 || num > MAX_PAYROLL_HEADCOUNT) {
    return { headcount: 0, error: `发薪人数必须为 1～${MAX_PAYROLL_HEADCOUNT} 的整数` };
  }

  return { headcount: num, error: null };
}

export function suggestPerformanceGrade(score: number): PerformanceGrade {
  if (score >= 95) return 'S';
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 60) return 'C';
  return 'D';
}

export function sanitizeScoreInput(raw: string): string {
  const half = toHalfWidthDigitsAndDot(raw);
  const cleaned = half.replace(/[^0-9.]/g, '');
  if (!cleaned) {
    return '';
  }
  const firstDot = cleaned.indexOf('.');
  if (firstDot >= 0) {
    const intRaw = cleaned.slice(0, firstDot).replace(/^0+(?=\d)/, '').slice(0, 3);
    const intPart = intRaw || '0';
    const fracPart = cleaned.slice(firstDot + 1).replace(/\./g, '').slice(0, 1);
    return `${intPart}.${fracPart}`;
  }
  return cleaned.replace(/^0+(?=\d)/, '').slice(0, 3);
}

export function validatePerformanceScore(
  raw: string | number,
  label = '单项得分',
): { score: number; error: string | null } {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return { score: 0, error: `${label}必须为 0～100 的数值（最多 1 位小数）` };
    }
    num = Number(trimmed);
  }

  if (
    !Number.isFinite(num) ||
    num < 0 ||
    num > 100 ||
    Math.abs(Math.round(num * 10) - num * 10) > 1e-6
  ) {
    return { score: 0, error: `${label}必须为 0～100 的数值（最多 1 位小数）` };
  }

  return { score: Math.round(num * 10) / 10, error: null };
}

export function validatePerformanceWeight(
  raw: string | number,
): { weight: number; error: string | null } {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      return { weight: 0, error: '指标权重必须为 1～100 的整数' };
    }
    num = Number.parseInt(trimmed, 10);
  }

  if (!Number.isInteger(num) || num < 1 || num > 100) {
    return { weight: 0, error: '指标权重必须为 1～100 的整数' };
  }

  return { weight: num, error: null };
}

export function sanitizeCoefficientInput(raw: string): string {
  const half = toHalfWidthDigitsAndDot(raw);
  const cleaned = half.replace(/[^0-9.]/g, '');
  if (!cleaned) {
    return '';
  }
  const firstDot = cleaned.indexOf('.');
  if (firstDot >= 0) {
    const intRaw = cleaned.slice(0, firstDot).replace(/^0+(?=\d)/, '').slice(0, 1);
    const intPart = intRaw || '0';
    const fracPart = cleaned.slice(firstDot + 1).replace(/\./g, '').slice(0, 2);
    return `${intPart}.${fracPart}`;
  }
  return cleaned.replace(/^0+(?=\d)/, '').slice(0, 1);
}

export function validatePerformanceCoefficient(
  raw: string | number,
): { coefficient: number; error: string | null } {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return { coefficient: 0, error: '绩效系数必须为 0～3 的数值（最多 2 位小数）' };
    }
    num = Number(trimmed);
  }

  if (
    !Number.isFinite(num) ||
    num < 0 ||
    num > 3 ||
    Math.abs(Math.round(num * 100) - num * 100) > 1e-6
  ) {
    return { coefficient: 0, error: '绩效系数必须为 0～3 的数值（最多 2 位小数）' };
  }

  return { coefficient: Math.round(num * 100) / 100, error: null };
}

export function computeWeightedPerformanceScore(
  items: Array<{ weightPct: number; score: number }>,
): number {
  const total = items.reduce((sum, it) => sum + it.weightPct * it.score, 0);
  return Math.round(total / 10) / 10;
}

export function computeSalaryAdjustmentRatioPct(
  beforeCents: number,
  afterCents: number,
): number | null {
  if (!Number.isFinite(beforeCents) || beforeCents <= 0) {
    return null;
  }
  return Math.round(((afterCents - beforeCents) / beforeCents) * 1000) / 10;
}

export function validateAttachmentFileMeta(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return `附件「${file.name || '未命名文件'}」为空文件，无法上传`;
  }
  if (file.size > MAX_ATTACHMENT_FILE_BYTES) {
    return `附件「${file.name || '未命名文件'}」超过 15MB 上限，请压缩或拆分后上传`;
  }
  const mime = (file.type || '').toLowerCase();
  const isAllowedMime = mime.startsWith('image/') || mime === 'application/pdf';
  const isAllowedExt = ALLOWED_ATTACHMENT_EXT_REGEX.test(file.name || '');
  if (!isAllowedMime && !isAllowedExt) {
    return `附件「${file.name || '未命名文件'}」格式不支持，请上传图片或 PDF 电子发票`;
  }
  return null;
}
