<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { MIN_ALLOWED_DATE, getTodayDateString } from '@caiwutong/shared';
import {
  CALENDAR_WEEKDAYS,
  buildAvailableMonths,
  buildAvailableYears,
  buildCalendarCells,
  clampYearMonthToBounds,
  parseFlexibleDate,
  shiftCalendarMonth,
  type CalendarCell,
} from '../lib/calendar-grid';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    min?: string;
    max?: string;
    placeholder?: string;
    inputId?: string;
    testId?: string;
    ariaLabel?: string;
    size?: 'xs' | 'sm';
    disabled?: boolean;
  }>(),
  {
    min: MIN_ALLOWED_DATE,
    max: '',
    placeholder: '年/月/日',
    inputId: undefined,
    testId: undefined,
    ariaLabel: undefined,
    size: 'xs',
    disabled: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
  change: [value: string];
  open: [];
}>();

const rootRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);

const isOpen = ref(false);
const displayText = ref('');
const viewYear = ref(2026);
const viewMonth = ref(12);
const popoverStyle = ref<Record<string, string>>({});

const todayDate = computed(() => getTodayDateString());
const effectiveMin = computed(() => parseFlexibleDate(props.min) ?? MIN_ALLOWED_DATE);
const effectiveMax = computed(() => {
  const parsed = parseFlexibleDate(props.max);
  if (parsed && parsed >= effectiveMin.value) {
    return parsed;
  }
  const today = todayDate.value;
  return today >= effectiveMin.value ? today : effectiveMin.value;
});

const parsedValue = computed(() => parseFlexibleDate(props.modelValue));
const isTodaySelectable = computed(
  () => todayDate.value >= effectiveMin.value && todayDate.value <= effectiveMax.value,
);

const availableYears = computed(() => buildAvailableYears(effectiveMin.value, effectiveMax.value));
const availableMonths = computed(() =>
  buildAvailableMonths(viewYear.value, effectiveMin.value, effectiveMax.value),
);

const canGoPrevMonth = computed(
  () =>
    shiftCalendarMonth(viewYear.value, viewMonth.value, -1, effectiveMin.value, effectiveMax.value) !==
    null,
);
const canGoNextMonth = computed(
  () =>
    shiftCalendarMonth(viewYear.value, viewMonth.value, 1, effectiveMin.value, effectiveMax.value) !==
    null,
);

const calendarCells = computed(() =>
  buildCalendarCells({
    year: viewYear.value,
    month: viewMonth.value,
    selectedDate: parsedValue.value ?? '',
    minDate: effectiveMin.value,
    maxDate: effectiveMax.value,
    todayDate: todayDate.value,
  }),
);

function syncViewToDate(dateStr: string): void {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  if (!Number.isFinite(y) || !Number.isFinite(m)) return;
  const clamped = clampYearMonthToBounds(y, m, effectiveMin.value, effectiveMax.value);
  viewYear.value = clamped.year;
  viewMonth.value = clamped.month;
}

watch(
  () => props.modelValue,
  (val) => {
    const currentParsed = parseFlexibleDate(displayText.value);
    const nextParsed = parseFlexibleDate(val);
    if (nextParsed && currentParsed === nextParsed) {
      return;
    }
    displayText.value = nextParsed ?? val;
    if (nextParsed) {
      syncViewToDate(nextParsed);
    }
  },
  { immediate: true },
);

watch([viewYear, effectiveMin, effectiveMax], () => {
  const clamped = clampYearMonthToBounds(
    viewYear.value,
    viewMonth.value,
    effectiveMin.value,
    effectiveMax.value,
  );
  viewYear.value = clamped.year;
  viewMonth.value = clamped.month;
});

function handleTextInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value;
  displayText.value = raw;
  const trimmed = raw.trim();
  if (!trimmed) {
    emit('update:modelValue', '');
    return;
  }
  const parsed = parseFlexibleDate(trimmed);
  if (parsed) {
    syncViewToDate(parsed);
    emit('update:modelValue', parsed);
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
  const parsed = parseFlexibleDate(trimmed);
  if (parsed) {
    displayText.value = parsed;
    emit('change', parsed);
    return;
  }
  emit('change', trimmed);
}

function selectDay(cell: CalendarCell): void {
  if (cell.isDisabled) return;
  displayText.value = cell.date;
  syncViewToDate(cell.date);
  emit('update:modelValue', cell.date);
  emit('change', cell.date);
  closePopover(true);
}

function shiftMonth(delta: number): void {
  const next = shiftCalendarMonth(
    viewYear.value,
    viewMonth.value,
    delta,
    effectiveMin.value,
    effectiveMax.value,
  );
  if (!next) return;
  viewYear.value = next.year;
  viewMonth.value = next.month;
}

function selectToday(): void {
  if (!isTodaySelectable.value) return;
  const today = todayDate.value;
  displayText.value = today;
  syncViewToDate(today);
  emit('update:modelValue', today);
  emit('change', today);
  closePopover(true);
}

function clearValue(): void {
  displayText.value = '';
  emit('update:modelValue', '');
  emit('change', '');
  closePopover(true);
}

function updatePopoverPosition(): void {
  const root = rootRef.value;
  if (!root || typeof window === 'undefined') return;
  const rect = root.getBoundingClientRect();
  const viewportW = window.innerWidth || 1024;
  const viewportH = window.innerHeight || 768;

  const popoverW = Math.min(268, viewportW - 16);
  const estimatedH = 326;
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
  const fallback = isTodaySelectable.value ? todayDate.value : effectiveMax.value;
  syncViewToDate(parsedValue.value ?? fallback);
  updatePopoverPosition();
  isOpen.value = true;
}

function closePopover(restoreFocus = false): void {
  if (!isOpen.value) return;
  isOpen.value = false;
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

const toggleTestId = computed(() =>
  props.testId
    ? `${props.testId}-toggle`
    : props.inputId
      ? `${props.inputId}-toggle`
      : 'date-picker-toggle',
);

const popoverTestId = computed(() =>
  props.testId
    ? `${props.testId}-popover`
    : props.inputId
      ? `${props.inputId}-popover`
      : 'date-picker-popover',
);

defineExpose({
  focus: () => inputRef.value?.focus(),
  open: openPopover,
  close: () => closePopover(false),
});
</script>

<template>
  <div ref="rootRef" class="relative w-full">
    <div
      class="cwt-date-trigger w-full inline-flex items-center border rounded-sm bg-white transition-colors"
      :class="[
        size === 'sm' ? 'h-[38px]' : 'h-[30px]',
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
        :min="effectiveMin"
        :max="effectiveMax"
        :placeholder="placeholder"
        :disabled="disabled"
        :aria-label="ariaLabel"
        :aria-expanded="isOpen"
        aria-haspopup="dialog"
        :data-testid="testId"
        class="flex-1 min-w-0 h-full min-h-0 py-0 text-slate-800 bg-transparent border-0 outline-none tabular-nums placeholder:text-slate-400"
        :class="size === 'sm' ? 'px-3 text-sm' : 'px-2.5 text-xs'"
        @input="handleTextInput"
        @change="handleTextChange"
        @keydown.arrow-down.prevent="openPopover"
        @keydown.escape.stop="closePopover(true)"
      />
      <button
        type="button"
        :disabled="disabled"
        :aria-label="isOpen ? '收起日历选择器' : '展开日历选择器'"
        :data-testid="toggleTestId"
        class="shrink-0 h-full min-h-0 inline-flex items-center justify-center text-slate-500 hover:text-brand focus-visible:outline-offset-[-2px] rounded-r-sm transition-colors"
        :class="size === 'sm' ? 'px-2.5' : 'px-1.5'"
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
      aria-label="选择日期"
      :data-testid="popoverTestId"
      :style="popoverStyle"
      class="z-50 flex flex-col bg-white border border-surface-border rounded-md overflow-hidden shadow-[0_12px_32px_-8px_rgba(15,23,42,0.18),0_2px_8px_-2px_rgba(15,23,42,0.08)]"
      @keydown.escape.stop="closePopover(true)"
    >
      <div class="p-3 overflow-y-auto">
        <div class="flex items-center justify-between gap-1 mb-2.5">
          <button
            type="button"
            :disabled="!canGoPrevMonth"
            aria-label="上个月"
            data-testid="dp-prev-month"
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
              data-testid="dp-year-select"
              class="h-7 min-h-0 px-1.5 py-0 text-xs font-semibold text-slate-800 border border-surface-border rounded-sm bg-slate-50/70 tabular-nums"
            >
              <option v-for="y in availableYears" :key="y" :value="y">{{ y }}年</option>
            </select>
            <select
              v-model.number="viewMonth"
              aria-label="选择月份"
              data-testid="dp-month-select"
              class="h-7 min-h-0 px-1.5 py-0 text-xs font-semibold text-slate-800 border border-surface-border rounded-sm bg-slate-50/70 tabular-nums"
            >
              <option v-for="m in availableMonths" :key="m" :value="m">{{ m }}月</option>
            </select>
          </div>

          <button
            type="button"
            :disabled="!canGoNextMonth"
            aria-label="下个月"
            data-testid="dp-next-month"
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
            class="cwt-date-day mx-auto w-8 h-8 rounded text-xs tabular-nums transition-colors flex items-center justify-center"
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

      <div class="px-3 py-2 border-t border-surface-border bg-slate-50/80 flex items-center justify-between gap-2">
        <button
          type="button"
          data-testid="dp-clear-btn"
          class="min-h-0 px-1.5 py-0.5 text-xs text-slate-500 hover:text-slate-800 rounded-sm transition-colors"
          @click="clearValue"
        >
          清除
        </button>
        <button
          type="button"
          :disabled="!isTodaySelectable"
          data-testid="dp-today-btn"
          class="min-h-0 px-1.5 py-0.5 text-xs font-medium text-brand hover:underline disabled:opacity-40 disabled:no-underline rounded-sm transition-colors"
          @click="selectToday"
        >
          今天
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cwt-date-day {
  min-block-size: 28px;
}

@media (pointer: coarse) {
  .cwt-date-trigger {
    height: 44px;
  }

  .cwt-date-day {
    min-block-size: 36px;
  }
}
</style>
