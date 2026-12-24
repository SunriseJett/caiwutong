export const MIN_ALLOWED_DATE = '2018-01-01';
export const MAX_REPAY_YEARS_AHEAD = 3;
export const MAX_PAY_DATE_YEARS_AHEAD = 1;
export const MAX_EFFECTIVE_MONTH_YEARS_AHEAD = 1;
export const DEFAULT_BUSINESS_TIMEZONE = 'Asia/Shanghai';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function fallbackLocalDateString(now: Date): string {
  const y = String(now.getFullYear()).padStart(4, '0');
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayDateString(
  now: Date = new Date(),
  timeZone: string = DEFAULT_BUSINESS_TIMEZONE,
): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
  } catch {
    // Fallback to runtime local date if timezone lookup fails
  }
  return fallbackLocalDateString(now);
}

export function isValidCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

export function addYearsClamped(dateStr: string, years: number): string {
  const [yStr, mStr, dStr] = dateStr.split('-');
  const targetYear = Number(yStr) + years;
  const month = Number(mStr);
  const day = Number(dStr);
  const maxDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, maxDay)).padStart(2, '0')}`;
}

export function getMaxRepayDateString(
  now: Date = new Date(),
  timeZone: string = DEFAULT_BUSINESS_TIMEZONE,
): string {
  return addYearsClamped(getTodayDateString(now, timeZone), MAX_REPAY_YEARS_AHEAD);
}

export function getMaxPayrollPayDateString(
  now: Date = new Date(),
  timeZone: string = DEFAULT_BUSINESS_TIMEZONE,
): string {
  return addYearsClamped(getTodayDateString(now, timeZone), MAX_PAY_DATE_YEARS_AHEAD);
}

export function getMaxEffectiveMonthString(
  now: Date = new Date(),
  timeZone: string = DEFAULT_BUSINESS_TIMEZONE,
): string {
  return addYearsClamped(getTodayDateString(now, timeZone), MAX_EFFECTIVE_MONTH_YEARS_AHEAD).slice(
    0,
    7,
  );
}

export function validateEffectiveMonth(
  value: string,
  today: string = getTodayDateString(),
): string | null {
  const trimmed = value.trim();
  if (!ISO_MONTH_RE.test(trimmed)) {
    return '生效月份格式无效（需为 YYYY-MM）';
  }
  const minMonth = MIN_ALLOWED_DATE.slice(0, 7);
  if (trimmed < minMonth) {
    return `生效月份不能早于 ${minMonth}`;
  }
  const maxMonth = addYearsClamped(today, MAX_EFFECTIVE_MONTH_YEARS_AHEAD).slice(0, 7);
  if (trimmed > maxMonth) {
    return `生效月份不能晚于 ${maxMonth}`;
  }
  return null;
}

export function validatePayrollMonth(
  value: string,
  today: string = getTodayDateString(),
): string | null {
  const trimmed = value.trim();
  if (!ISO_MONTH_RE.test(trimmed)) {
    return '计薪月份格式无效（需为 YYYY-MM）';
  }
  const minMonth = MIN_ALLOWED_DATE.slice(0, 7);
  if (trimmed < minMonth) {
    return `计薪月份不能早于 ${minMonth}`;
  }
  const maxMonth = today.slice(0, 7);
  if (trimmed > maxMonth) {
    return `计薪月份不能晚于当前月份（${maxMonth}）`;
  }
  return null;
}

export function validatePayrollPayDate(
  value: string,
  today: string = getTodayDateString(),
): string | null {
  const trimmed = value.trim();
  if (!isValidCalendarDate(trimmed)) {
    return '计划发薪日期不是有效的年月日（需为 YYYY-MM-DD）';
  }
  if (trimmed < MIN_ALLOWED_DATE) {
    return `计划发薪日期不能早于 ${MIN_ALLOWED_DATE}`;
  }
  const maxDate = addYearsClamped(today, MAX_PAY_DATE_YEARS_AHEAD);
  if (trimmed > maxDate) {
    return `计划发薪日期不能晚于 ${maxDate}`;
  }
  return null;
}

export function validateHistoricalDate(
  value: string,
  label = '日期',
  today: string = getTodayDateString(),
): string | null {
  const trimmed = value.trim();
  if (!isValidCalendarDate(trimmed)) {
    return `${label}不是有效的年月日（需为 YYYY-MM-DD）`;
  }
  if (trimmed < MIN_ALLOWED_DATE) {
    return `${label}不能早于 ${MIN_ALLOWED_DATE}`;
  }
  if (trimmed > today) {
    return `${label}不能晚于今天（${today}）`;
  }
  return null;
}

export function validateExpectedRepayDate(
  value: string,
  occurredDate?: string,
  today: string = getTodayDateString(),
): string | null {
  const trimmed = value.trim();
  if (!isValidCalendarDate(trimmed)) {
    return '预计归还/冲账日期不是有效的年月日（需为 YYYY-MM-DD）';
  }
  if (trimmed < MIN_ALLOWED_DATE) {
    return `预计归还/冲账日期不能早于 ${MIN_ALLOWED_DATE}`;
  }
  if (occurredDate && isValidCalendarDate(occurredDate) && trimmed < occurredDate) {
    return `预计归还/冲账日期不能早于发生日期（${occurredDate}）`;
  }
  const maxDate = addYearsClamped(today, MAX_REPAY_YEARS_AHEAD);
  if (trimmed > maxDate) {
    return `预计归还/冲账日期不能晚于 ${maxDate}`;
  }
  return null;
}

export function validateDateRange(
  fromDate?: string,
  toDate?: string,
  labels: { from: string; to: string } = { from: '开始日期', to: '结束日期' },
): string | null {
  if (fromDate && toDate && fromDate > toDate) {
    return `${labels.from}不能晚于${labels.to}`;
  }
  return null;
}

const PRINT_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})$/;

function getDateTimeParts(
  date: Date,
  timeZone: string,
): { date: string; time: string } {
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
    const year = lookup('year').padStart(4, '0');
    const month = lookup('month').padStart(2, '0');
    const day = lookup('day').padStart(2, '0');
    const hourRaw = lookup('hour').padStart(2, '0');
    const hour = hourRaw === '24' ? '00' : hourRaw;
    const minute = lookup('minute').padStart(2, '0');
    if (year && month && day && hour && minute) {
      return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
    }
  } catch {
    // Fallback to runtime local time if timezone lookup fails
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: fallbackLocalDateString(date),
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

/**
 * Formats a Date or ISO timestamp into `YYYY-MM-DDTHH:mm` in the configured business timezone.
 */
export function formatDateTimeLocalString(
  input: string | Date | null | undefined,
  timeZone: string = DEFAULT_BUSINESS_TIMEZONE,
): string {
  if (!input) {
    return '';
  }
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const parts = getDateTimeParts(date, timeZone);
  return `${parts.date}T${parts.time}`;
}

/**
 * Validates a print-time override (`YYYY-MM-DD HH:mm` or `YYYY-MM-DDTHH:mm`) within allowed bounds
 * (`>= 2018-01-01 00:00` and `<= current minute` in business timezone).
 */
export function validatePrintTimestampOverride(
  raw: string,
  label = '审批时间',
  now: Date = new Date(),
  timeZone: string = DEFAULT_BUSINESS_TIMEZONE,
): { value: string | null; error: string | null } {
  const trimmed = raw.trim();
  const match = PRINT_DATETIME_RE.exec(trimmed);
  if (!match) {
    return {
      value: null,
      error: `${label}格式无效（需为 YYYY-MM-DD HH:mm）`,
    };
  }
  const datePart = match[1]!;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (!isValidCalendarDate(datePart) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return {
      value: null,
      error: `${label}不是有效的日期时间`,
    };
  }
  const normalized = `${datePart} ${match[2]!}:${match[3]!}`;
  if (datePart < MIN_ALLOWED_DATE) {
    return {
      value: null,
      error: `${label}不能早于 ${MIN_ALLOWED_DATE} 00:00`,
    };
  }
  const nowParts = getDateTimeParts(now, timeZone);
  const nowNormalized = `${nowParts.date} ${nowParts.time}`;
  if (normalized > nowNormalized) {
    return {
      value: null,
      error: `${label}不能晚于当前时间（${nowNormalized}）`,
    };
  }
  return { value: normalized, error: null };
}
