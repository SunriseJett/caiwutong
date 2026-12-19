export const MIN_ALLOWED_DATE = '2018-01-01';
export const MAX_REPAY_YEARS_AHEAD = 3;
export const DEFAULT_BUSINESS_TIMEZONE = 'Asia/Shanghai';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
