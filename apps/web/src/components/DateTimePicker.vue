<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  DEFAULT_BUSINESS_TIMEZONE,
  MIN_ALLOWED_DATE,
  formatDateTimeLocalString,
  getTodayDateString,
  isValidCalendarDate,
} from '@caiwutong/shared';
import {
  CALENDAR_WEEKDAYS,
  buildAvailableMonths,
  buildAvailableYears,
  buildCalendarCells,
  clampYearMonthToBounds,
  pad2,
  shiftCalendarMonth,
  type CalendarCell,
} from '../lib/calendar-grid';
import TimeWheelColumn from './TimeWheelColumn.vue';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    min?: string;
    max?: string;
    placeholder?: string;
    inputId?: string;
    testId?: string;
    ariaLabel?: string;
    disabled?: boolean;
  }>(),
  {
    min: `${MIN_ALLOWED_DATE}T00:00`,
    max: '',
    placeholder: '年/月/日 --:--',
    inputId: undefined,
    testId: undefined,
    ariaLabel: undefined,
    disabled: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
  change: [value: string];
  open: [];
}>();

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

const rootRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);

const isOpen = ref(false);
const displayText = ref('');
const viewYear = ref(2026);
const viewMonth = ref(12); // 1..12
const popoverStyle = ref<Record<string, string>>({});
const draftDate = ref('');
const draftHour = ref('00');
const draftMinute = ref('00');
const draftCleared = ref(false);

interface ParsedDateTime {
  date: string; // YYYY-MM-DD
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: string; // 00..23
  minute: string; // 00..59
  normalized: string; // YYYY-MM-DDTHH:mm
}

function parseFlexibleDateTime(raw: string): ParsedDateTime | null {
  const trimmed = raw.trim();
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hasTime = match[4] !== undefined && match[5] !== undefined;
  const hourNum = hasTime ? Number(match[4]) : 0;
  const minuteNum = hasTime ? Number(match[5]) : 0;
  if (!hasTime) {
    return null;
  }
  if (hourNum < 0 || hourNum > 23 || minuteNum < 0 || minuteNum > 59) {
    return null;
  }
  const date = `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
  if (!isValidCalendarDate(date)) {
    return null;
  }
  const hour = pad2(hourNum);
  const minute = pad2(minuteNum);
  return {
    date,
    year,
    month,
    day,
    hour,
    minute,
    normalized: `${date}T${hour}:${minute}`,
  };
}

function formatDisplayFromValue(raw: string): string {
  const parsed = parseFlexibleDateTime(raw);
  return parsed ? `${parsed.date} ${parsed.hour}:${parsed.minute}` : raw;
}

function splitBound(bound: string | undefined): { date: string; time: string } | null {
  if (!bound) return null;
  const parsed = parseFlexibleDateTime(bound);
  if (!parsed) return null;
  return { date: parsed.date, time: `${parsed.hour}:${parsed.minute}` };
}

const minBound = computed(() => splitBound(props.min) ?? { date: MIN_ALLOWED_DATE, time: '00:00' });
const maxBound = computed(() => {
  const explicit = splitBound(props.max);
  if (explicit) return explicit;
  const nowStr = formatDateTimeLocalString(new Date(), DEFAULT_BUSINESS_TIMEZONE);
  return splitBound(nowStr) ?? { date: getTodayDateString(), time: '23:59' };
});

const todayDate = computed(() => getTodayDateString());
const parsedValue = computed(() => parseFlexibleDateTime(props.modelValue));

const availableYears = computed(() =>
  buildAvailableYears(minBound.value.date, maxBound.value.date),
);

const availableMonths = computed(() =>
  buildAvailableMonths(viewYear.value, minBound.value.date, maxBound.value.date),
);

const canGoPrevMonth = computed(
  () =>
    shiftCalendarMonth(viewYear.value, viewMonth.value, -1, minBound.value.date, maxBound.value.date) !==
    null,
);

const canGoNextMonth = computed(
  () =>
    shiftCalendarMonth(viewYear.value, viewMonth.value, 1, minBound.value.date, maxBound.value.date) !==
    null,
);

const defaultFallbackDate = computed(() => {
  const maxD = maxBound.value.date;
  const minD = minBound.value.date;
  const today = todayDate.value;
  if (today >= minD && today <= maxD) return today;
  return maxD;
});

const calendarCells = computed(() =>
  buildCalendarCells({
    year: viewYear.value,
    month: viewMonth.value,
    selectedDate: isOpen.value ? draftDate.value : (parsedValue.value?.date ?? ''),
    minDate: minBound.value.date,
    maxDate: maxBound.value.date,
    todayDate: todayDate.value,
  }),
);

const activeDateForTime = computed(() => {
  if (isOpen.value && draftDate.value) return draftDate.value;
  if (parsedValue.value && !draftCleared.value) return parsedValue.value.date;
  return defaultFallbackDate.value;
});

const selectedHour = computed(() =>
  isOpen.value ? draftHour.value : (parsedValue.value?.hour ?? maxBound.value.time.slice(0, 2)),
);
const selectedMinute = computed(() =>
  isOpen.value ? draftMinute.value : (parsedValue.value?.minute ?? maxBound.value.time.slice(3, 5)),
);

function isHourDisabled(hour: string): boolean {
  const d = activeDateForTime.value;
  if (d === minBound.value.date && hour < minBound.value.time.slice(0, 2)) {
    return true;
  }
  if (d === maxBound.value.date && hour > maxBound.value.time.slice(0, 2)) {
    return true;
  }
  return false;
}

function isMinuteDisabled(minute: string): boolean {
  const d = activeDateForTime.value;
  const hm = `${selectedHour.value}:${minute}`;
  if (d === minBound.value.date && hm < minBound.value.time) {
    return true;
  }
  if (d === maxBound.value.date && hm > maxBound.value.time) {
    return true;
  }
  return false;
}

function clampTimeForDate(date: string, hour: string, minute: string): { hour: string; minute: string } {
  let hm = `${hour}:${minute}`;
  if (date === minBound.value.date && hm < minBound.value.time) {
    hm = minBound.value.time;
  }
  if (date === maxBound.value.date && hm > maxBound.value.time) {
    hm = maxBound.value.time;
  }
  return { hour: hm.slice(0, 2), minute: hm.slice(3, 5) };
}

function syncViewToDate(dateStr: string): void {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  if (Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12) {
    viewYear.value = y;
    viewMonth.value = m;
  }
}

watch(
  () => props.modelValue,
  (val) => {
    const currentParsed = parseFlexibleDateTime(displayText.value);
    const nextParsed = parseFlexibleDateTime(val);
    if (nextParsed && currentParsed?.normalized === nextParsed.normalized) {
      return;
    }
    displayText.value = formatDisplayFromValue(val);
    if (nextParsed) {
      syncViewToDate(nextParsed.date);
    }
  },
  { immediate: true },
);

watch(viewYear, () => {
  const clamped = clampYearMonthToBounds(
    viewYear.value,
    viewMonth.value,
    minBound.value.date,
    maxBound.value.date,
  );
  viewYear.value = clamped.year;
  viewMonth.value = clamped.month;
});

function stageDraft(date: string, hour: string, minute: string): void {
  const clamped = clampTimeForDate(date, hour, minute);
  draftDate.value = date;
  draftHour.value = clamped.hour;
  draftMinute.value = clamped.minute;
  draftCleared.value = false;
  syncViewToDate(date);
}

function handleTextInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value;
  displayText.value = raw;
  const trimmed = raw.trim();
  if (!trimmed) {
    emit('update:modelValue', '');
    return;
  }
  const parsed = parseFlexibleDateTime(trimmed);
  if (parsed) {
    syncViewToDate(parsed.date);
    if (isOpen.value) {
      stageDraft(parsed.date, parsed.hour, parsed.minute);
    }
    emit('update:modelValue', parsed.normalized);
    return;
  }
  // Propagate unparseable raw text so parent validators report an error immediately
  emit('update:modelValue', trimmed);
}

function handleTextChange(): void {
  const trimmed = displayText.value.trim();
  if (!trimmed) {
    emit('change', '');
    return;
  }
  const parsed = parseFlexibleDateTime(trimmed);
  if (parsed) {
    displayText.value = `${parsed.date} ${parsed.hour}:${parsed.minute}`;
    emit('change', parsed.normalized);
    return;
  }
  emit('change', trimmed);
}

const allowedHours = computed(() => HOURS.filter((h) => !isHourDisabled(h)));
const allowedMinutes = computed(() => MINUTES.filter((m) => !isMinuteDisabled(m)));

function selectDay(cell: CalendarCell): void {
  if (cell.isDisabled) return;
  stageDraft(cell.date, draftHour.value, draftMinute.value);
}

function selectHour(hour: string): void {
  if (isHourDisabled(hour)) return;
  stageDraft(activeDateForTime.value, hour, draftMinute.value);
}

function selectMinute(minute: string): void {
  if (isMinuteDisabled(minute)) return;
  stageDraft(activeDateForTime.value, draftHour.value, minute);
}

function shiftMonth(delta: number): void {
  const next = shiftCalendarMonth(
    viewYear.value,
    viewMonth.value,
    delta,
    minBound.value.date,
    maxBound.value.date,
  );
  if (!next) return;
  viewYear.value = next.year;
  viewMonth.value = next.month;
}

function setNow(): void {
  const nowStr = formatDateTimeLocalString(new Date(), DEFAULT_BUSINESS_TIMEZONE);
  const parsed = parseFlexibleDateTime(nowStr);
  if (!parsed) return;
  const targetDate =
    parsed.date > maxBound.value.date
      ? maxBound.value.date
      : parsed.date < minBound.value.date
        ? minBound.value.date
        : parsed.date;
  stageDraft(targetDate, parsed.hour, parsed.minute);
}

function clearValue(): void {
  draftDate.value = '';
  draftCleared.value = true;
}

function confirmSelection(): void {
  if (draftCleared.value) {
    if (props.modelValue !== '') {
      displayText.value = '';
      emit('update:modelValue', '');
      emit('change', '');
    }
    closePopover(true);
    return;
  }
  const targetDate = draftDate.value || defaultFallbackDate.value;
  const clamped = clampTimeForDate(targetDate, draftHour.value, draftMinute.value);
  const value = `${targetDate}T${clamped.hour}:${clamped.minute}`;
  const formatted = `${targetDate} ${clamped.hour}:${clamped.minute}`;
  if (value !== parsedValue.value?.normalized) {
    displayText.value = formatted;
    emit('update:modelValue', value);
    emit('change', value);
  }
  closePopover(true);
}

function updatePopoverPosition(): void {
  const root = rootRef.value;
  if (!root || typeof window === 'undefined') return;
  const rect = root.getBoundingClientRect();
  const viewportW = window.innerWidth || 1024;
  const viewportH = window.innerHeight || 768;

  if (viewportW < 640) {
    const width = Math.min(viewportW - 24, 344);
    const left = Math.max(12, Math.round((viewportW - width) / 2));
    const top = Math.max(12, Math.min(Math.round(rect.bottom + 6), Math.max(12, viewportH - 440)));
    popoverStyle.value = {
      position: 'fixed',
      top: `${top}px`,
      left: `${left}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(240, viewportH - top - 12)}px`,
    };
    return;
  }

  const popoverW = 412;
  const estimatedH = 336;
  const spaceBelow = viewportH - rect.bottom - 10;
  const openAbove = spaceBelow < estimatedH && rect.top > estimatedH;
  const top = openAbove
    ? Math.max(8, Math.round(rect.top - estimatedH - 6))
    : Math.max(8, Math.min(Math.round(rect.bottom + 6), viewportH - 120));
  const left = Math.max(8, Math.min(Math.round(rect.left), viewportW - popoverW - 8));

  popoverStyle.value = {
    position: 'fixed',
    top: `${top}px`,
    left: `${left}px`,
    width: `${popoverW}px`,
    maxHeight: `${Math.max(240, viewportH - (openAbove ? 16 : top + 10))}px`,
  };
}

function openPopover(): void {
  if (props.disabled) return;
  emit('open');
  const initialDate = parsedValue.value?.date ?? '';
  const initialHour = parsedValue.value?.hour ?? maxBound.value.time.slice(0, 2);
  const initialMinute = parsedValue.value?.minute ?? maxBound.value.time.slice(3, 5);
  draftDate.value = initialDate;
  draftHour.value = initialHour;
  draftMinute.value = initialMinute;
  draftCleared.value = false;
  syncViewToDate(initialDate || defaultFallbackDate.value);
  updatePopoverPosition();
  isOpen.value = true;
}

function closePopover(restoreFocus = false): void {
  if (!isOpen.value) return;
  isOpen.value = false;
  draftCleared.value = false;
  if (restoreFocus) {
    inputRef.value?.focus();
  }
}

function togglePopover(): void {
  if (isOpen.value) {
    closePopover(false);
  } else {
    openPopover();
  }
}

function handleDocumentPointerDown(event: Event): void {
  if (!isOpen.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (rootRef.value?.contains(target) || popoverRef.value?.contains(target)) {
    return;
  }
  closePopover(false);
}

function handleViewportChange(): void {
  if (isOpen.value) {
    updatePopoverPosition();
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown, true);
  window.addEventListener('resize', handleViewportChange);
  window.addEventListener('scroll', handleViewportChange, true);
});

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
  window.removeEventListener('resize', handleViewportChange);
  window.removeEventListener('scroll', handleViewportChange, true);
});

defineExpose({
  focus: () => inputRef.value?.focus(),
  open: openPopover,
  close: () => closePopover(false),
});
</script>

<template>
  <div ref="rootRef" class="relative inline-flex items-center">
    <div
      class="cwt-dt-trigger inline-flex items-center h-[30px] border rounded-sm bg-white transition-colors"
      :class="[
        isOpen ? 'border-brand' : 'border-surface-border hover:border-slate-400',
        disabled ? 'opacity-60 cursor-not-allowed' : '',
      ]"
    >
      <input
        :id="inputId"
        ref="inputRef"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        :value="displayText"
        :placeholder="placeholder"
        :disabled="disabled"
        :aria-label="ariaLabel"
        :aria-expanded="isOpen"
        aria-haspopup="dialog"
        :data-testid="testId"
        class="w-[126px] h-full min-h-0 px-2 py-0 text-xs text-slate-800 bg-transparent border-0 outline-none tabular-nums placeholder:text-slate-400"
        @input="handleTextInput"
        @change="handleTextChange"
        @keydown.arrow-down.prevent="openPopover"
        @keydown.escape.stop="closePopover(true)"
      />
      <button
        type="button"
        :disabled="disabled"
        :aria-label="isOpen ? '收起日期时间选择器' : '展开日期时间选择器'"
        :data-testid="testId ? `${testId}-toggle` : 'datetime-picker-toggle'"
        class="h-full min-h-0 px-1.5 inline-flex items-center justify-center text-slate-500 hover:text-brand focus-visible:outline-offset-[-2px] rounded-r-sm transition-colors"
        @click="togglePopover"
      >
        <svg
          class="w-3.5 h-3.5"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="2" y="3" width="12" height="11" rx="1.5" />
          <path d="M2 6.5h12M5.5 1.75v2.5M10.5 1.75v2.5" />
        </svg>
      </button>
    </div>

    <div
      v-if="isOpen"
      ref="popoverRef"
      role="dialog"
      aria-label="选择日期和时间"
      :data-testid="testId ? `${testId}-popover` : 'datetime-picker-popover'"
      :style="popoverStyle"
      class="z-50 flex flex-col bg-white border border-surface-border rounded-md overflow-hidden shadow-[0_12px_32px_-8px_rgba(15,23,42,0.18),0_2px_8px_-2px_rgba(15,23,42,0.08)]"
      @keydown.escape.stop="closePopover(true)"
    >
      <div class="flex flex-col sm:flex-row min-h-0 overflow-y-auto sm:overflow-visible">
        <!-- Calendar pane -->
        <div class="flex-1 p-3 sm:w-[258px] shrink-0">
          <div class="flex items-center justify-between gap-1 mb-2.5">
            <button
              type="button"
              :disabled="!canGoPrevMonth"
              aria-label="上个月"
              data-testid="dtp-prev-month"
              class="w-7 h-7 min-h-0 inline-flex items-center justify-center rounded-sm text-slate-600 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              @click="shiftMonth(-1)"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10 3.5L5.5 8 10 12.5" />
              </svg>
            </button>

            <div class="inline-flex items-center gap-1">
              <select
                v-model.number="viewYear"
                aria-label="选择年份"
                data-testid="dtp-year-select"
                class="h-7 min-h-0 px-1.5 py-0 text-xs font-semibold text-slate-800 border border-surface-border rounded-sm bg-slate-50/70 tabular-nums"
              >
                <option v-for="y in availableYears" :key="y" :value="y">{{ y }}年</option>
              </select>
              <select
                v-model.number="viewMonth"
                aria-label="选择月份"
                data-testid="dtp-month-select"
                class="h-7 min-h-0 px-1.5 py-0 text-xs font-semibold text-slate-800 border border-surface-border rounded-sm bg-slate-50/70 tabular-nums"
              >
                <option v-for="m in availableMonths" :key="m" :value="m">{{ m }}月</option>
              </select>
            </div>

            <button
              type="button"
              :disabled="!canGoNextMonth"
              aria-label="下个月"
              data-testid="dtp-next-month"
              class="w-7 h-7 min-h-0 inline-flex items-center justify-center rounded-sm text-slate-600 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              @click="shiftMonth(1)"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M6 3.5L10.5 8 6 12.5" />
              </svg>
            </button>
          </div>

          <div class="grid grid-cols-7 mb-1 text-center">
            <span
              v-for="wd in CALENDAR_WEEKDAYS"
              :key="wd"
              class="text-[11px] font-medium text-slate-500 leading-6 select-none"
            >
              {{ wd }}
            </span>
          </div>

          <div class="grid grid-cols-7 gap-y-0.5 text-center" role="grid" aria-label="日历日期">
            <button
              v-for="cell in calendarCells"
              :key="cell.date"
              type="button"
              :disabled="cell.isDisabled"
              :data-date="cell.date"
              :aria-label="cell.date"
              :aria-pressed="cell.isSelected"
              :data-selected="cell.isSelected ? 'true' : undefined"
              class="cwt-dt-day mx-auto w-8 h-8 rounded text-xs tabular-nums transition-colors flex items-center justify-center"
              :class="[
                cell.isSelected
                  ? 'bg-brand text-white font-semibold hover:bg-brand-hover'
                  : cell.isDisabled
                    ? 'text-slate-300 cursor-not-allowed'
                    : cell.inCurrentMonth
                      ? cell.isToday
                        ? 'text-brand font-semibold ring-1 ring-inset ring-brand/40 hover:bg-brand-light'
                        : 'text-slate-700 hover:bg-slate-100'
                      : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700',
              ]"
              @click="selectDay(cell)"
            >
              {{ cell.day }}
            </button>
          </div>
        </div>

        <!-- Time pane (Apple-style 3-row cyclic wheel) -->
        <div class="border-t sm:border-t-0 sm:border-l border-surface-border sm:w-[154px] flex flex-col shrink-0 bg-white">
          <div class="px-3 py-2 border-b border-surface-border bg-slate-50/40 flex items-center justify-between gap-1 shrink-0">
            <span class="text-[11px] font-medium text-slate-500">时间</span>
            <span class="text-xs font-semibold text-brand bg-brand-light px-1.5 py-0.5 rounded-sm tabular-nums leading-none">
              {{ draftCleared ? '--:--' : `${selectedHour}:${selectedMinute}` }}
            </span>
          </div>

          <div class="flex-1 flex flex-col justify-center px-2.5 py-4 sm:py-0">
            <div class="grid grid-cols-[1fr_14px_1fr] items-center mb-1.5 text-center select-none">
              <span class="text-[10px] font-medium text-slate-500">时</span>
              <span aria-hidden="true" />
              <span class="text-[10px] font-medium text-slate-500">分</span>
            </div>

            <div class="relative grid grid-cols-[1fr_14px_1fr] items-center h-[120px]">
              <!-- Shared center selection band -->
              <div
                aria-hidden="true"
                class="pointer-events-none absolute inset-x-0 top-[40px] h-[40px] rounded bg-brand-light/70 border-y border-brand/15"
              />

              <TimeWheelColumn
                :values="allowedHours"
                :model-value="selectedHour"
                label="选择小时"
                test-id-prefix="dtp-hour"
                data-attr-name="data-hour"
                :disabled="disabled"
                @update:model-value="selectHour"
              />

              <span
                aria-hidden="true"
                class="relative z-10 text-center text-base font-semibold text-brand/70 select-none pb-0.5"
              >
                :
              </span>

              <TimeWheelColumn
                :values="allowedMinutes"
                :model-value="selectedMinute"
                label="选择分钟"
                test-id-prefix="dtp-minute"
                data-attr-name="data-minute"
                :disabled="disabled"
                @update:model-value="selectMinute"
              />

              <!-- Progressive top & bottom glassy fade overlays -->
              <div
                aria-hidden="true"
                class="pointer-events-none absolute inset-x-0 top-0 h-5 bg-gradient-to-b from-white/90 via-white/35 to-transparent"
              />
              <div
                aria-hidden="true"
                class="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-white/90 via-white/35 to-transparent"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- Footer -->
      <div class="px-3 py-2 border-t border-surface-border bg-slate-50/80 flex items-center justify-between gap-2">
        <div class="inline-flex items-center gap-3">
          <button
            type="button"
            data-testid="dtp-clear-btn"
            class="min-h-0 px-1.5 py-0.5 text-xs text-slate-500 hover:text-slate-800 rounded-sm transition-colors"
            @click="clearValue"
          >
            清除
          </button>
          <button
            type="button"
            data-testid="dtp-now-btn"
            class="min-h-0 px-1.5 py-0.5 text-xs font-medium text-brand hover:underline rounded-sm transition-colors"
            @click="setNow"
          >
            此刻
          </button>
        </div>

        <button
          type="button"
          data-testid="dtp-confirm-btn"
          class="min-h-0 px-3 py-1 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm transition-colors"
          @click="confirmSelection"
        >
          确定
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cwt-dt-day {
  min-block-size: 28px;
}

@media (pointer: coarse) {
  .cwt-dt-trigger {
    height: 44px;
  }

  .cwt-dt-day {
    min-block-size: 36px;
  }
}
</style>
