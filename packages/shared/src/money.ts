const CHINESE_DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'] as const;
const SMALL_UNITS = ['', '拾', '佰', '仟'] as const;
const SECTION_UNITS = ['', '万', '亿', '万亿'] as const;

const DECIMAL_INPUT_PATTERN = /^([+-])?(?:(\d+)|(\d{1,3}(?:,\d{3})+))(?:\.(\d{1,2}))?$/;

/**
 * Parses a Yuan string or number into exact integer cents using string splitting
 * (never floating-point multiplication like `Number(str) * 100`).
 */
export function parseYuanToCents(input: string | number): number {
  let raw: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new Error('Invalid monetary amount: non-finite number');
    }
    raw = String(input);
  } else if (typeof input === 'string') {
    raw = input.trim();
  } else {
    throw new Error('Invalid monetary amount: expected string or number');
  }

  const match = DECIMAL_INPUT_PATTERN.exec(raw);
  if (!match) {
    throw new Error(`Invalid monetary amount format: "${raw}"`);
  }

  const signToken = match[1];
  const intGroupPlain = match[2];
  const intGroupComma = match[3];
  const fracGroup = match[4] ?? '';

  const intStr = (intGroupPlain ?? intGroupComma ?? '').replace(/,/g, '');
  const fracPadded = fracGroup.padEnd(2, '0');

  const yuanInt = Number.parseInt(intStr, 10);
  const fenInt = Number.parseInt(fracPadded, 10);
  const absCents = yuanInt * 100 + fenInt;

  if (!Number.isSafeInteger(absCents)) {
    throw new Error(`Monetary amount exceeds safe integer range: "${raw}"`);
  }

  if (absCents === 0) {
    return 0;
  }

  return signToken === '-' ? -absCents : absCents;
}

/**
 * Formats an integer cent value into a comma-separated Yuan string with 2 decimals.
 */
export function formatCentsToYuan(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new Error(`Expected integer cents, got: ${cents}`);
  }

  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const rem = abs % 100;

  const yuanFormatted = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const remFormatted = String(rem).padStart(2, '0');
  return `${sign}${yuanFormatted}.${remFormatted}`;
}

function convertFourDigitSection(
  sectionDigits: string,
  hasPrevSection: boolean,
  carryZeroFromPrev: boolean,
): {
  text: string;
  hasTrailingZero: boolean;
  isAllZero: boolean;
} {
  let out = '';
  let zeroPending = carryZeroFromPrev;
  let allZero = true;
  let hasTrailingZero = false;
  const len = sectionDigits.length;

  for (let i = 0; i < len; i += 1) {
    const ch = sectionDigits[i];
    if (ch === undefined) {
      continue;
    }
    const digit = ch.charCodeAt(0) - 48;
    const unitPos = len - 1 - i;

    if (digit === 0) {
      zeroPending = true;
      hasTrailingZero = true;
    } else {
      allZero = false;
      if (zeroPending && (out.length > 0 || hasPrevSection)) {
        out += '零';
      }
      zeroPending = false;
      hasTrailingZero = false;
      out += (CHINESE_DIGITS[digit] ?? '') + (SMALL_UNITS[unitPos] ?? '');
    }
  }

  return { text: out, hasTrailingZero, isAllZero: allZero };
}

/**
 * Converts integer cents into standard Chinese uppercase financial currency text.
 */
export function centsToChineseUpper(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new Error(`Expected integer cents, got: ${cents}`);
  }

  if (cents === 0) {
    return '零元整';
  }

  const prefix = cents < 0 ? '负' : '';
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const jiao = Math.floor((abs % 100) / 10);
  const fen = abs % 10;

  let result = '';

  if (yuan > 0) {
    const yuanStr = String(yuan);
    const sections: string[] = [];
    for (let end = yuanStr.length; end > 0; end -= 4) {
      const start = Math.max(0, end - 4);
      sections.unshift(yuanStr.slice(start, end));
    }

    let carryZero = false;
    let emittedAny = false;

    for (let i = 0; i < sections.length; i += 1) {
      const sec = sections[i] ?? '';
      const sectionUnitIdx = sections.length - 1 - i;
      const converted = convertFourDigitSection(sec, emittedAny, emittedAny && carryZero);

      if (converted.isAllZero) {
        if (emittedAny) {
          carryZero = true;
        }
      } else {
        result += converted.text + (SECTION_UNITS[sectionUnitIdx] ?? '');
        emittedAny = true;
        carryZero = converted.hasTrailingZero;
      }
    }

    result += '元';
  }

  if (jiao === 0 && fen === 0) {
    return `${prefix}${result}整`;
  }

  if (yuan > 0 && (jiao === 0 || yuan % 10 === 0)) {
    result += '零';
  }

  if (jiao > 0) {
    result += `${CHINESE_DIGITS[jiao] ?? ''}角`;
  }

  if (fen > 0) {
    result += `${CHINESE_DIGITS[fen] ?? ''}分`;
  } else {
    result += '整';
  }

  return `${prefix}${result}`;
}

export const MAX_AMOUNT_INT_DIGITS = 8;
export const MAX_AMOUNT_CENTS = 9_999_999_999;
export const MAX_AMOUNT_YUAN_LABEL = '99,999,999.99';
export const MIN_TRAVEL_DAYS = 0.5;
export const MAX_TRAVEL_DAYS = 365;

/**
 * Sanitizes live user input or pasted currency strings for non-negative Yuan fields.
 * Allows digits and at most one decimal point with up to 2 fractional digits and 8 integer digits.
 */
export function sanitizeNonNegativeYuanInput(raw: string): string {
  const halfWidth = raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/。/g, '.');

  let cleaned = halfWidth.replace(/[^0-9.]/g, '');
  if (!cleaned) {
    return '';
  }

  const firstDot = cleaned.indexOf('.');
  if (firstDot >= 0) {
    const intRaw = cleaned.slice(0, firstDot);
    const fracRaw = cleaned.slice(firstDot + 1).replace(/\./g, '');
    const intNormalized = intRaw.replace(/^0+(?=\d)/, '').slice(0, MAX_AMOUNT_INT_DIGITS);
    const intPart = intNormalized || '0';
    const fracPart = fracRaw.slice(0, 2);
    return `${intPart}.${fracPart}`;
  }

  return cleaned.replace(/^0+(?=\d)/, '').slice(0, MAX_AMOUNT_INT_DIGITS);
}

/**
 * Formats a non-negative Yuan string to fixed 2 decimal places on input blur.
 */
export function normalizeNonNegativeYuanOnBlur(
  raw: string,
  options: { defaultEmpty?: string } = {},
): string {
  const sanitized = sanitizeNonNegativeYuanInput(raw);
  if (!sanitized || sanitized === '.') {
    return options.defaultEmpty ?? '';
  }
  const [intRaw = '0', fracRaw = ''] = sanitized.split('.');
  const intPart = intRaw.replace(/^0+(?=\d)/, '') || '0';
  const fracPart = fracRaw.padEnd(2, '0').slice(0, 2);
  return `${intPart}.${fracPart}`;
}

/**
 * Strictly parses a non-negative Yuan input string into integer cents with business error text.
 */
export function parseStrictNonNegativeYuanToCents(
  raw: string,
  options: { allowZero?: boolean; label?: string } = {},
): { cents: number; error: string | null } {
  const label = options.label ?? '金额';
  const trimmed = raw.trim();

  if (!trimmed) {
    if (options.allowZero) {
      return { cents: 0, error: null };
    }
    return { cents: 0, error: `${label}不能为空` };
  }

  if (trimmed.startsWith('-')) {
    return { cents: 0, error: `${label}不能为负数` };
  }

  if (trimmed.includes('+')) {
    return { cents: 0, error: `${label}必须为最多两位小数的有效金额数字` };
  }

  let cents: number;
  try {
    cents = parseYuanToCents(trimmed);
  } catch {
    return { cents: 0, error: `${label}必须为最多两位小数的有效金额数字` };
  }

  if (cents < 0) {
    return { cents: 0, error: `${label}不能为负数` };
  }

  if (!options.allowZero && cents <= 0) {
    return { cents: 0, error: `${label}必须大于 0` };
  }

  if (cents > MAX_AMOUNT_CENTS) {
    return { cents: 0, error: `${label}不能超过 ${MAX_AMOUNT_YUAN_LABEL} 元` };
  }

  return { cents, error: null };
}

/**
 * Computes net payable (positive) or refundable (negative) cents for travel vouchers.
 */
export function computeTravelNetPayable(totalCents: number, preBorrowedCents: number): number {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    throw new Error(`Invalid totalCents: ${totalCents}`);
  }
  if (!Number.isSafeInteger(preBorrowedCents) || preBorrowedCents < 0) {
    throw new Error(`Invalid preBorrowedCents: ${preBorrowedCents}`);
  }
  return totalCents - preBorrowedCents;
}
