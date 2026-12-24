<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';

const props = defineProps<{
  values: string[];
  modelValue: string;
  label: string;
  testIdPrefix: string;
  dataAttrName: 'data-hour' | 'data-minute';
  disabled?: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

const ITEM_HEIGHT = 40;
const SLOT_OFFSETS = [-2, -1, 0, 1, 2] as const;
const WHEEL_THRESHOLD = 20;
const TAP_SLOP_PX = 6;

const dragOffsetPx = ref(0);
const isDragging = ref(false);

let activePointerId: number | null = null;
let pointerCaptured = false;
let startY = 0;
let maxMovedPx = 0;
let wheelAccum = 0;
let dragStepsEmitted = 0;

const count = computed(() => props.values.length);
const currentIndex = computed(() => {
  const idx = props.values.indexOf(props.modelValue);
  return idx >= 0 ? idx : 0;
});

function wrapIndex(idx: number): number {
  const len = count.value;
  if (len <= 0) return 0;
  return ((idx % len) + len) % len;
}

function stepBy(delta: number): void {
  if (props.disabled || count.value <= 1 || delta === 0) return;
  const nextVal = props.values[wrapIndex(currentIndex.value + delta)];
  if (nextVal !== undefined && nextVal !== props.modelValue) {
    emit('update:modelValue', nextVal);
  }
}

interface WheelSlot {
  key: string;
  offset: number;
  value: string;
  visible: boolean;
  style: Record<string, string>;
}

const slots = computed<WheelSlot[]>(() => {
  const len = count.value;
  if (len === 0) return [];
  const fracOffset = dragOffsetPx.value / ITEM_HEIGHT;

  return SLOT_OFFSETS.map((offset) => {
    const hideBecauseSingle = len === 1 && offset !== 0;
    const val = props.values[wrapIndex(currentIndex.value + offset)] ?? '';
    const d = offset + fracOffset;
    const absD = Math.min(2, Math.abs(d));
    const scale = 1 - absD * 0.12;
    const opacity = absD <= 1 ? 1 - absD * 0.38 : Math.max(0, 0.62 * (2 - absD));
    const blurPx = absD < 0.05 ? 0 : absD * 0.5;
    const rotateX = -d * 18;

    return {
      key: `${offset}`,
      offset,
      value: val,
      visible: !hideBecauseSingle,
      style: {
        height: `${ITEM_HEIGHT}px`,
        transform: `translateY(${(d * ITEM_HEIGHT).toFixed(2)}px) perspective(160px) rotateX(${rotateX.toFixed(1)}deg) scale(${scale.toFixed(3)})`,
        opacity: hideBecauseSingle ? '0' : opacity.toFixed(3),
        filter: blurPx > 0 ? `blur(${blurPx.toFixed(2)}px)` : 'none',
        pointerEvents: hideBecauseSingle || Math.abs(offset) > 1 ? 'none' : 'auto',
      },
    };
  });
});

function handleWheel(event: WheelEvent): void {
  if (props.disabled || count.value <= 1) return;
  event.preventDefault();
  wheelAccum += event.deltaY;
  while (Math.abs(wheelAccum) >= WHEEL_THRESHOLD) {
    if (wheelAccum > 0) {
      stepBy(1);
      wheelAccum -= WHEEL_THRESHOLD;
    } else {
      stepBy(-1);
      wheelAccum += WHEEL_THRESHOLD;
    }
  }
}

function handlePointerDown(event: PointerEvent): void {
  if (props.disabled || count.value <= 1) return;
  activePointerId = event.pointerId;
  pointerCaptured = false;
  startY = event.clientY;
  maxMovedPx = 0;
  dragStepsEmitted = 0;
  dragOffsetPx.value = 0;
  isDragging.value = true;
}

function handlePointerMove(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return;
  const dy = event.clientY - startY;
  maxMovedPx = Math.max(maxMovedPx, Math.abs(dy));
  if (!pointerCaptured && maxMovedPx >= TAP_SLOP_PX) {
    (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
    pointerCaptured = true;
  }
  // Dragging down pulls previous value into center; convert crossed slots immediately
  const totalSteps = Math.trunc(-dy / ITEM_HEIGHT);
  const deltaSteps = totalSteps - dragStepsEmitted;
  if (deltaSteps !== 0) {
    stepBy(deltaSteps);
    dragStepsEmitted = totalSteps;
  }
  dragOffsetPx.value = dy + dragStepsEmitted * ITEM_HEIGHT;
}

function finishPointer(event: PointerEvent): void {
  if (activePointerId !== event.pointerId) return;
  const remainder = dragOffsetPx.value;
  if (maxMovedPx >= TAP_SLOP_PX && Math.abs(remainder) > ITEM_HEIGHT * 0.45) {
    stepBy(remainder < 0 ? 1 : -1);
  }
  if (pointerCaptured) {
    (event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId);
    pointerCaptured = false;
  }
  activePointerId = null;
  dragOffsetPx.value = 0;
  isDragging.value = false;
}

function handleSlotClick(offset: number): void {
  if (maxMovedPx >= TAP_SLOP_PX || offset === 0) return;
  stepBy(offset);
}

function handleKeydown(event: KeyboardEvent): void {
  if (props.disabled || count.value <= 1) return;
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    stepBy(-1);
  } else if (event.key === 'ArrowDown') {
    event.preventDefault();
    stepBy(1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    const first = props.values[0];
    if (first !== undefined && first !== props.modelValue) {
      emit('update:modelValue', first);
    }
  } else if (event.key === 'End') {
    event.preventDefault();
    const last = props.values[props.values.length - 1];
    if (last !== undefined && last !== props.modelValue) {
      emit('update:modelValue', last);
    }
  }
}

onUnmounted(() => {
  activePointerId = null;
});
</script>

<template>
  <div
    role="spinbutton"
    tabindex="0"
    :aria-label="label"
    :aria-valuemin="values.length ? Number(values[0]) : 0"
    :aria-valuemax="values.length ? Number(values[values.length - 1]) : 0"
    :aria-valuenow="Number(modelValue)"
    :aria-valuetext="modelValue"
    :data-testid="`${testIdPrefix}-wheel`"
    class="cwt-wheel relative h-[120px] w-full overflow-hidden select-none touch-none cursor-ns-resize focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-[-2px] rounded-sm"
    @wheel="handleWheel"
    @pointerdown="handlePointerDown"
    @pointermove="handlePointerMove"
    @pointerup="finishPointer"
    @pointercancel="finishPointer"
    @keydown="handleKeydown"
  >
    <button
      v-for="slot in slots"
      :key="slot.key"
      type="button"
      tabindex="-1"
      :aria-hidden="slot.offset !== 0 || !slot.visible"
      :data-testid="
        slot.offset === -1
          ? `${testIdPrefix}-prev`
          : slot.offset === 1
            ? `${testIdPrefix}-next`
            : slot.offset === 0
              ? `${testIdPrefix}-current`
              : undefined
      "
      v-bind="slot.visible ? { [dataAttrName]: slot.value } : {}"
      :style="slot.style"
      class="cwt-wheel-slot absolute inset-x-0 top-[40px] flex items-center justify-center tabular-nums leading-none"
      :class="[
        isDragging ? '' : 'cwt-wheel-slot-smooth',
        slot.offset === 0
          ? 'text-[19px] font-semibold text-brand'
          : 'text-[16px] font-medium text-slate-600 hover:text-slate-900',
      ]"
      @click="handleSlotClick(slot.offset)"
    >
      {{ slot.visible ? slot.value : '' }}
    </button>
  </div>
</template>

<style scoped>
.cwt-wheel-slot {
  min-block-size: 0;
  will-change: transform, opacity;
  transform-origin: center center;
}

.cwt-wheel-slot-smooth {
  transition:
    transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 160ms ease,
    filter 160ms ease;
}

@media (prefers-reduced-motion: reduce) {
  .cwt-wheel-slot-smooth {
    transition: none;
  }
}
</style>
