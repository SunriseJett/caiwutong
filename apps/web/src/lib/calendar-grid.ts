import { isValidCalendarDate } from '@caiwutong/shared';

export const CALENDAR_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;

export interface CalendarCell {
  date: string;
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  isDisabled: boolean;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseFlexibleDate(raw: string): string | null {
  const trimmed = raw.trim();
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const date = `${match[1]!}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
  return isValidCalendarDate(date) ? date : null;
}

export function buildAvailableYears(minDate: string, maxDate: string): number[] {
  const minY = Number(minDate.slice(0, 4));
  const maxY = Math.max(minY, Number(maxDate.slice(0, 4)));
  const years: number[] = [];
  for (let y = maxY; y >= minY; y -= 1) {
    years.push(y);
  }
  return years;
}

export function buildAvailableMonths(
  viewYear: number,
  minDate: string,
  maxDate: string,
): number[] {
  const minY = Number(minDate.slice(0, 4));
  const minM = Number(minDate.slice(5, 7));
  const maxY = Number(maxDate.slice(0, 4));
  const maxM = Number(maxDate.slice(5, 7));
  const start = viewYear === minY ? minM : 1;
  const end = viewYear === maxY ? maxM : 12;
  const months: number[] = [];
  for (let m = start; m <= end; m += 1) {
    months.push(m);
  }
  return months;
}

export function shiftCalendarMonth(
  viewYear: number,
  viewMonth: number,
  delta: number,
  minDate: string,
  maxDate: string,
): { year: number; month: number } | null {
  let nextMonth = viewMonth + delta;
  let nextYear = viewYear;
  if (nextMonth < 1) {
    nextMonth = 12;
    nextYear -= 1;
  } else if (nextMonth > 12) {
    nextMonth = 1;
    nextYear += 1;
  }
  const ym = `${String(nextYear).padStart(4, '0')}-${pad2(nextMonth)}`;
  if (ym < minDate.slice(0, 7) || ym > maxDate.slice(0, 7)) {
    return null;
  }
  return { year: nextYear, month: nextMonth };
}

export function buildCalendarCells(params: {
  year: number;
  month: number;
  selectedDate: string;
  minDate: string;
  maxDate: string;
  todayDate: string;
}): CalendarCell[] {
  const { year, month, selectedDate, minDate, maxDate, todayDate } = params;
  const firstDayUtc = new Date(Date.UTC(year, month - 1, 1));
  const startOffset = (firstDayUtc.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prevMonthDate = new Date(Date.UTC(year, month - 1, 0));
  const prevYear = prevMonthDate.getUTCFullYear();
  const prevMonth = prevMonthDate.getUTCMonth() + 1;
  const daysInPrevMonth = prevMonthDate.getUTCDate();
  const nextMonthDate = new Date(Date.UTC(year, month, 1));
  const nextYear = nextMonthDate.getUTCFullYear();
  const nextMonth = nextMonthDate.getUTCMonth() + 1;

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    let cellYear = year;
    let cellMonth = month;
    let cellDay = i - startOffset + 1;
    let inCurrentMonth = true;

    if (cellDay <= 0) {
      cellYear = prevYear;
      cellMonth = prevMonth;
      cellDay = daysInPrevMonth + cellDay;
      inCurrentMonth = false;
    } else if (cellDay > daysInMonth) {
      cellYear = nextYear;
      cellMonth = nextMonth;
      cellDay -= daysInMonth;
      inCurrentMonth = false;
    }

    const dateStr = `${String(cellYear).padStart(4, '0')}-${pad2(cellMonth)}-${pad2(cellDay)}`;
    cells.push({
      date: dateStr,
      day: cellDay,
      inCurrentMonth,
      isToday: dateStr === todayDate,
      isSelected: dateStr === selectedDate,
      isDisabled: dateStr < minDate || dateStr > maxDate,
    });
  }
  return cells;
}

export function clampYearMonthToBounds(
  year: number,
  month: number,
  minDate: string,
  maxDate: string,
): { year: number; month: number } {
  const minY = Number(minDate.slice(0, 4));
  const maxY = Number(maxDate.slice(0, 4));
  const clampedYear = Math.min(Math.max(year, minY), maxY);
  const months = buildAvailableMonths(clampedYear, minDate, maxDate);
  const clampedMonth =
    months.length === 0
      ? month
      : months.includes(month)
        ? month
        : month < months[0]!
          ? months[0]!
          : months[months.length - 1]!;
  return { year: clampedYear, month: clampedMonth };
}
