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
