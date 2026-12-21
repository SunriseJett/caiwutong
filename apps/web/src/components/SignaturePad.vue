<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

interface Point {
  x: number;
  y: number;
}

const props = withDefaults(
  defineProps<{
    open: boolean;
    title?: string;
    submitting?: boolean;
    errorMessage?: string;
    lastSignatureDataUrl?: string;
    lastSignatureHint?: string;
  }>(),
  {
    title: '手写签批确认',
    submitting: false,
    errorMessage: '',
    lastSignatureDataUrl: '',
    lastSignatureHint: '',
  },
);

const emit = defineEmits<{
  'update:open': [value: boolean];
  confirm: [signatureDataUrl: string];
  cancel: [];
  'clear-error': [];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const canvasWrapRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const hasInk = ref(false);
const usingLast = ref(false);
let activePointerId: number | null = null;
let strokePoints: Point[] = [];
let logicalWidth = 640;
let logicalHeight = 320;
let pixelRatio = 1;
let resizeObserver: ResizeObserver | null = null;

function syncDialogOpenState(isOpen: boolean): void {
  const dialog = dialogRef.value;
  if (!dialog) return;
  if (isOpen) {
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }
  } else if (dialog.open) {
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }
}

function setupCanvasDimensions(): void {
  const canvas = canvasRef.value;
  const wrap = canvasWrapRef.value;
  if (!canvas || !wrap) return;

  const rect = wrap.getBoundingClientRect();
  const nextWidth = Math.max(300, Math.floor(rect.width || 640));
  const nextHeight = Math.max(200, Math.floor(rect.height || 320));
  const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));

  if (
    canvas.width === Math.floor(nextWidth * dpr) &&
    canvas.height === Math.floor(nextHeight * dpr)
  ) {
    return;
  }

  // Preserve existing ink when orientation/viewport changes
  let snapshot: HTMLCanvasElement | null = null;
  if (hasInk.value && canvas.width > 0 && canvas.height > 0) {
    snapshot = document.createElement('canvas');
    snapshot.width = canvas.width;
    snapshot.height = canvas.height;
    snapshot.getContext('2d')?.drawImage(canvas, 0, 0);
  }

  logicalWidth = nextWidth;
  logicalHeight = nextHeight;
  pixelRatio = dpr;
  canvas.width = Math.floor(nextWidth * dpr);
  canvas.height = Math.floor(nextHeight * dpr);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0f172a';
  ctx.fillStyle = '#0f172a';
  ctx.lineWidth = 3.2;

  if (snapshot) {
    ctx.drawImage(snapshot, 0, 0, logicalWidth, logicalHeight);
  }
}

function getCanvasPoint(event: PointerEvent): Point {
  const canvas = canvasRef.value;
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  const width = rect.width || logicalWidth;
  const height = rect.height || logicalHeight;
  return {
    x: ((event.clientX - rect.left) / width) * logicalWidth,
    y: ((event.clientY - rect.top) / height) * logicalHeight,
  };
}

function configureStrokeStyle(ctx: CanvasRenderingContext2D): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0f172a';
  ctx.fillStyle = '#0f172a';
  ctx.lineWidth = 3.2;
}

function handlePointerDown(event: PointerEvent): void {
  if (props.submitting || usingLast.value) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;

  const canvas = canvasRef.value;
  if (!canvas) return;

  event.preventDefault();
  if (typeof canvas.setPointerCapture === 'function') {
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events without active pointerId can skip capture cleanly
    }
  }

  activePointerId = event.pointerId;
  const pt = getCanvasPoint(event);
  strokePoints = [pt];
  hasInk.value = true;

  const ctx = canvas.getContext('2d');
  if (ctx) {
    configureStrokeStyle(ctx);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
}

function handlePointerMove(event: PointerEvent): void {
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  const canvas = canvasRef.value;
  if (!canvas) return;

  event.preventDefault();
  const nextPt = getCanvasPoint(event);
  const prevPt = strokePoints[strokePoints.length - 1];
  if (!prevPt) {
    strokePoints.push(nextPt);
    return;
  }

  const dx = nextPt.x - prevPt.x;
  const dy = nextPt.y - prevPt.y;
  if (dx * dx + dy * dy < 1) {
    return;
  }

  const ctx = canvas.getContext('2d');
  if (ctx) {
    configureStrokeStyle(ctx);
    ctx.beginPath();
    if (strokePoints.length >= 2) {
      const p0 = strokePoints[strokePoints.length - 2]!;
      const mid1 = { x: (p0.x + prevPt.x) / 2, y: (p0.y + prevPt.y) / 2 };
      const mid2 = { x: (prevPt.x + nextPt.x) / 2, y: (prevPt.y + nextPt.y) / 2 };
      ctx.moveTo(mid1.x, mid1.y);
      ctx.quadraticCurveTo(prevPt.x, prevPt.y, mid2.x, mid2.y);
    } else {
      const mid = { x: (prevPt.x + nextPt.x) / 2, y: (prevPt.y + nextPt.y) / 2 };
      ctx.moveTo(prevPt.x, prevPt.y);
      ctx.lineTo(mid.x, mid.y);
    }
    ctx.stroke();
  }

  strokePoints.push(nextPt);
}

function finishPointerStroke(event: PointerEvent): void {
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  const canvas = canvasRef.value;
  if (canvas && strokePoints.length >= 2) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      configureStrokeStyle(ctx);
      const p1 = strokePoints[strokePoints.length - 2]!;
      const p2 = strokePoints[strokePoints.length - 1]!;
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      ctx.beginPath();
      ctx.moveTo(mid.x, mid.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }
  activePointerId = null;
  strokePoints = [];
}

function clearCanvas(): void {
  const canvas = canvasRef.value;
  if (canvas) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.save?.();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    }
  }
  activePointerId = null;
  strokePoints = [];
  hasInk.value = false;
  usingLast.value = false;
  emit('clear-error');
}

function applyLastSignature(): void {
  if (props.submitting || !props.lastSignatureDataUrl) return;
  clearCanvas();
  usingLast.value = true;
  emit('clear-error');
}

/**
 * Exports a transparent-margin-trimmed PNG Data URL, returning null when the canvas has no ink.
 */
function exportTrimmedPngDataUrl(): string | null {
  if (!hasInk.value) return null;
  const canvas = canvasRef.value;
  if (!canvas) return null;

  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    return canvas.toDataURL('image/png');
  }

  const w = canvas.width;
  const h = canvas.height;
  const imageData = ctx.getImageData(0, 0, w, h);
  const pixels = imageData.data;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y += 1) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      const alpha = pixels[rowOffset + x * 4 + 3] ?? 0;
      if (alpha > 8) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  const pad = Math.round(12 * pixelRatio);
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const ex = Math.min(w, maxX + 1 + pad);
  const ey = Math.min(h, maxY + 1 + pad);
  const cropW = Math.max(1, ex - sx);
  const cropH = Math.max(1, ey - sy);

  const out = document.createElement('canvas');
  out.width = cropW;
  out.height = cropH;
  const outCtx = out.getContext('2d');
  if (!outCtx) {
    return canvas.toDataURL('image/png');
  }
  outCtx.drawImage(canvas, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
  return out.toDataURL('image/png');
}

function handleConfirm(): void {
  if (props.submitting) return;
  if (usingLast.value && props.lastSignatureDataUrl) {
    emit('confirm', props.lastSignatureDataUrl);
    return;
  }
  if (!hasInk.value) return;
  const dataUrl = exportTrimmedPngDataUrl();
  if (!dataUrl) {
    hasInk.value = false;
    return;
  }
  emit('confirm', dataUrl);
}

function handleCancel(): void {
  if (props.submitting) return;
  emit('cancel');
  emit('update:open', false);
}

function handleNativeClose(): void {
  if (props.open) {
    emit('update:open', false);
  }
}

function handleNativeCancel(event: Event): void {
  if (props.submitting) {
    event.preventDefault();
  }
}

watch(
  () => props.open,
  async (isOpen) => {
    await nextTick();
    syncDialogOpenState(isOpen);
    if (isOpen) {
      await nextTick();
      clearCanvas();
      setupCanvasDimensions();
    }
  },
  { immediate: true },
);

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && canvasWrapRef.value) {
    resizeObserver = new ResizeObserver(() => {
      if (props.open) {
        setupCanvasDimensions();
      }
    });
    resizeObserver.observe(canvasWrapRef.value);
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<template>
  <dialog
    ref="dialogRef"
    aria-labelledby="signature-pad-title"
    class="cwt-sig-dialog p-0 m-auto rounded border border-surface-border bg-white text-slate-900 w-[calc(100%-1rem)] max-w-4xl h-[90dvh] sm:h-[82dvh] max-h-[680px] overflow-hidden backdrop:bg-slate-900/60"
    @close="handleNativeClose"
    @cancel="handleNativeCancel"
  >
    <div class="h-full flex flex-col">
      <header class="px-4 py-3 border-b border-surface-border flex items-center justify-between gap-3 bg-slate-50 shrink-0">
        <div>
          <h1 id="signature-pad-title" class="text-base font-semibold text-slate-900">
            {{ title }}
          </h1>
          <p class="text-xs text-slate-500">
            请在下方白色签名区手写签名（支持横屏大字书写，提交将自动裁剪透明空白边距）
          </p>
        </div>
      </header>

      <div
        v-if="lastSignatureDataUrl"
        data-testid="sig-last-card"
        class="mx-3 mt-3 px-3 py-2 flex items-center gap-3 border border-surface-border rounded-sm bg-slate-50 shrink-0"
      >
        <img
          :src="lastSignatureDataUrl"
          alt="上次签名"
          class="h-10 w-auto max-w-[140px] object-contain bg-white border border-surface-border rounded-sm"
        />
        <div class="min-w-0">
          <div class="text-xs font-semibold text-slate-800">上次签名</div>
          <div v-if="lastSignatureHint" class="text-[11px] text-slate-500 truncate">
            {{ lastSignatureHint }}
          </div>
        </div>
        <button
          type="button"
          data-testid="sig-use-last-btn"
          :aria-pressed="usingLast"
          :disabled="submitting"
          class="ml-auto min-h-[44px] px-4 py-2 text-sm font-semibold rounded-sm shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
          :class="
            usingLast
              ? 'text-white bg-brand border border-brand'
              : 'text-brand bg-white border border-brand hover:bg-brand-light'
          "
          @click="applyLastSignature"
        >
          {{ usingLast ? '已使用上次签字 ✓' : '使用上次签字' }}
        </button>
      </div>

      <div
        v-if="errorMessage"
        role="alert"
        data-testid="sig-error-alert"
        class="mx-3 mt-3 px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm shrink-0"
      >
        {{ errorMessage }}
      </div>

      <div
        ref="canvasWrapRef"
        class="relative flex-1 min-h-[220px] m-3 rounded border-2 border-dashed border-slate-300 bg-white overflow-hidden"
      >
        <div
          v-if="!hasInk && !usingLast"
          class="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400 select-none"
          aria-hidden="true"
        >
          请在此区域手写您的姓名签批
        </div>
        <canvas
          ref="canvasRef"
          data-testid="signature-canvas"
          class="cwt-sig-canvas block w-full h-full cursor-crosshair"
          aria-label="手写签名画布"
          @pointerdown="handlePointerDown"
          @pointermove="handlePointerMove"
          @pointerup="finishPointerStroke"
          @pointercancel="finishPointerStroke"
          @lostpointercapture="finishPointerStroke"
        />
        <div
          v-if="usingLast"
          data-testid="sig-last-preview"
          class="absolute inset-0 flex items-center justify-center bg-white p-6"
        >
          <img
            :src="lastSignatureDataUrl"
            alt="上次签名预览"
            class="max-w-full max-h-full object-contain"
          />
        </div>
      </div>

      <footer class="px-4 py-3 border-t border-surface-border bg-slate-50 flex flex-wrap items-center justify-between gap-3 shrink-0 safe-bottom-bar">
        <button
          type="button"
          data-testid="sig-clear-btn"
          class="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-100"
          :disabled="submitting"
          @click="clearCanvas"
        >
          重写
        </button>
        <div class="flex items-center gap-2 ml-auto">
          <button
            type="button"
            data-testid="sig-cancel-btn"
            class="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-600 bg-white border border-surface-border rounded-sm hover:bg-slate-100"
            :disabled="submitting"
            @click="handleCancel"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="sig-confirm-btn"
            class="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-sm disabled:opacity-45 disabled:cursor-not-allowed"
            :disabled="(!hasInk && !usingLast) || submitting"
            @click="handleConfirm"
          >
            {{ submitting ? '提交签字中...' : '确认签字' }}
          </button>
        </div>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.cwt-sig-canvas {
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.cwt-sig-dialog[open] {
  display: flex;
  flex-direction: column;
}

.cwt-sig-dialog:modal {
  overscroll-behavior: contain;
}

.cwt-sig-dialog::backdrop {
  overflow: hidden;
  overscroll-behavior: contain;
}
</style>
