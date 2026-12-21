<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  MIN_ALLOWED_DATE,
  formatDateTimeLocalString,
  validatePrintTimestampOverride,
  type PaperSize,
  type VoucherDTO,
} from '@caiwutong/shared';
import { ApiError, apiFetch, apiFetchRaw } from '../lib/api';
import { useAuthStore } from '../lib/auth-store';
import { extractDownloadFilename, triggerBlobDownload } from '../lib/voucher-format';

const props = withDefaults(
  defineProps<{
    open: boolean;
    voucher: VoucherDTO | null;
    defaultPaperSize?: PaperSize;
    defaultShowWatermark?: boolean;
  }>(),
  {
    defaultPaperSize: 'A4_PORTRAIT',
    defaultShowWatermark: true,
  },
);

const emit = defineEmits<{
  'update:open': [value: boolean];
  printed: [printCount: number];
}>();

const IFRAME_BASE_WIDTH = 860;

const auth = useAuthStore();
const dialogRef = ref<HTMLDialogElement | null>(null);
const stageRef = ref<HTMLDivElement | null>(null);
const iframeRef = ref<HTMLIFrameElement | null>(null);
const financeTimeInputRef = ref<HTMLInputElement | null>(null);
const bossTimeInputRef = ref<HTMLInputElement | null>(null);
const stageWidth = ref(0);
const stageHeight = ref(0);
const paperSize = ref<PaperSize>(props.defaultPaperSize);
const showReprintWatermark = ref(false);
const originalFinanceTime = ref('');
const originalBossTime = ref('');
const financeTimeInput = ref('');
const bossTimeInput = ref('');
const maxDateTimeLocal = ref(formatDateTimeLocalString(new Date()));
const previewHtml = ref('');
const loadingPreview = ref(false);
const exporting = ref(false);
const errorMsg = ref('');
const timeValidationError = ref('');
const previewDirty = ref(false);
let previewSeq = 0;
let timeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let stageObserver: ResizeObserver | null = null;

const minDateTimeLocal = `${MIN_ALLOWED_DATE}T00:00`;
const canEditPrintTimes = computed(
  () => auth.hasRole('finance') || auth.hasRole('admin'),
);
const isTimeModified = computed(
  () =>
    financeTimeInput.value !== originalFinanceTime.value ||
    bossTimeInput.value !== originalBossTime.value,
);

function clearTimeDebounce(): void {
  if (timeDebounceTimer !== null) {
    clearTimeout(timeDebounceTimer);
    timeDebounceTimer = null;
  }
}

function resolvePrintTimeOverrides(): {
  financeReviewedAtDisplay?: string;
  bossSignedAtDisplay?: string;
  error: string | null;
} {
  if (!canEditPrintTimes.value) {
    return { error: null };
  }
  const now = new Date();
  maxDateTimeLocal.value = formatDateTimeLocalString(now);

  if (financeTimeInputRef.value?.validity?.badInput) {
    return { error: '财务审核时间不是有效的日期时间' };
  }
  if (bossTimeInputRef.value?.validity?.badInput) {
    return { error: '总经理审批时间不是有效的日期时间' };
  }

  let financeReviewedAtDisplay: string | undefined;
  let bossSignedAtDisplay: string | undefined;

  const finVal = financeTimeInput.value.trim();
  if (finVal && finVal !== originalFinanceTime.value) {
    const check = validatePrintTimestampOverride(finVal, '财务审核时间', now);
    if (check.error || !check.value) {
      return { error: check.error ?? '财务审核时间格式无效' };
    }
    financeReviewedAtDisplay = check.value;
  }

  const bossVal = bossTimeInput.value.trim();
  if (bossVal && bossVal !== originalBossTime.value) {
    const check = validatePrintTimestampOverride(bossVal, '总经理审批时间', now);
    if (check.error || !check.value) {
      return { error: check.error ?? '总经理审批时间格式无效' };
    }
    bossSignedAtDisplay = check.value;
  }

  return { financeReviewedAtDisplay, bossSignedAtDisplay, error: null };
}

function syncTimeValidation(): {
  financeReviewedAtDisplay?: string;
  bossSignedAtDisplay?: string;
  error: string | null;
} {
  const result = resolvePrintTimeOverrides();
  timeValidationError.value = result.error ?? '';
  return result;
}

function handleTimeInputEvent(): void {
  if (!canEditPrintTimes.value || suppressParamWatch || !props.open || !props.voucher) {
    return;
  }
  const result = syncTimeValidation();
  if (result.error) {
    errorMsg.value = result.error;
    previewDirty.value = true;
    clearTimeDebounce();
    return;
  }
  errorMsg.value = '';
}

async function resetPrintTimes(): Promise<void> {
  clearTimeDebounce();
  suppressParamWatch = true;
  financeTimeInput.value = originalFinanceTime.value;
  bossTimeInput.value = originalBossTime.value;
  errorMsg.value = '';
  timeValidationError.value = '';
  previewDirty.value = false;
  await nextTick();
  suppressParamWatch = false;
  if (props.open && props.voucher) {
    void fetchPreview();
  }
}

const previewScale = computed(() => {
  if (stageWidth.value <= 0 || stageWidth.value >= IFRAME_BASE_WIDTH) {
    return 1;
  }
  return Math.max(0.35, stageWidth.value / IFRAME_BASE_WIDTH);
});

const scaledWrapperStyle = computed(() => ({
  width: `${Math.round(IFRAME_BASE_WIDTH * previewScale.value)}px`,
  height: '100%',
  overflow: 'hidden',
  position: 'relative' as const,
  margin: '0 auto',
}));

const scaledIframeStyle = computed(() => ({
  width: `${IFRAME_BASE_WIDTH}px`,
  height: `${Math.max(420, Math.round((stageHeight.value || 520) / previewScale.value))}px`,
  transform: `scale(${previewScale.value})`,
  transformOrigin: 'top left',
}));

function measureStage(): void {
  const el = stageRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  stageWidth.value = rect.width || el.clientWidth;
  stageHeight.value = rect.height || el.clientHeight;
}

let pointerPressedOutside = false;
let removeFallbackListeners: (() => void) | null = null;

function isPointerOutsideDialog(event: PointerEvent | MouseEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

function installLightDismissFallback(dialog: HTMLDialogElement): void {
  if ('closedBy' in HTMLDialogElement.prototype) {
    return;
  }
  const onPointerDown = (event: PointerEvent) => {
    pointerPressedOutside = isPointerOutsideDialog(event, dialog);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (pointerPressedOutside && isPointerOutsideDialog(event, dialog)) {
      dialog.close();
    }
    pointerPressedOutside = false;
  };
  dialog.addEventListener('pointerdown', onPointerDown);
  dialog.addEventListener('pointerup', onPointerUp);
  removeFallbackListeners = () => {
    dialog.removeEventListener('pointerdown', onPointerDown);
    dialog.removeEventListener('pointerup', onPointerUp);
  };
}

async function fetchPreview(): Promise<boolean> {
  const voucher = props.voucher;
  if (!props.open || !voucher) {
    return false;
  }
  const timeOverrides = syncTimeValidation();
  if (timeOverrides.error) {
    errorMsg.value = timeOverrides.error;
    return false;
  }
  const seq = ++previewSeq;
  loadingPreview.value = true;
  previewHtml.value = '';
  errorMsg.value = '';
  try {
    const query = new URLSearchParams({
      paperSize: paperSize.value,
      showReprintWatermark: String(showReprintWatermark.value),
    });
    if (timeOverrides.financeReviewedAtDisplay) {
      query.set('financeReviewedAtDisplay', timeOverrides.financeReviewedAtDisplay);
    }
    if (timeOverrides.bossSignedAtDisplay) {
      query.set('bossSignedAtDisplay', timeOverrides.bossSignedAtDisplay);
    }
    const html = await apiFetch<string>(
      `/api/vouchers/${encodeURIComponent(voucher.id)}/print-preview?${query.toString()}`,
    );
    if (seq !== previewSeq) return false;
    previewHtml.value = html;
    previewDirty.value = false;
    return true;
  } catch (err) {
    if (seq !== previewSeq) return false;
    previewHtml.value = '';
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '加载 1:1 打印预览失败';
    return false;
  } finally {
    if (seq === previewSeq) {
      loadingPreview.value = false;
    }
  }
}

function syncDialogOpenState(isOpen: boolean): void {
  const dialog = dialogRef.value;
  if (!dialog) return;
  if (isOpen) {
    if (!dialog.open) {
      dialog.showModal();
    }
  } else if (dialog.open) {
    dialog.close();
  }
}

let suppressParamWatch = false;

watch(
  () => [props.open, props.voucher?.id] as const,
  async ([isOpen]) => {
    clearTimeDebounce();
    previewSeq += 1;
    previewHtml.value = '';
    errorMsg.value = '';
    timeValidationError.value = '';
    previewDirty.value = false;
    if (isOpen && props.voucher) {
      suppressParamWatch = true;
      paperSize.value = props.defaultPaperSize;
      showReprintWatermark.value =
        props.voucher.printCount >= 1 && props.defaultShowWatermark !== false;
      maxDateTimeLocal.value = formatDateTimeLocalString(new Date());
      originalFinanceTime.value = formatDateTimeLocalString(props.voucher.financeReviewedAt);
      originalBossTime.value = formatDateTimeLocalString(props.voucher.bossSignedAt);
      financeTimeInput.value = originalFinanceTime.value;
      bossTimeInput.value = originalBossTime.value;
      syncDialogOpenState(true);
      void fetchPreview();
      await nextTick();
      measureStage();
      suppressParamWatch = false;
    } else {
      loadingPreview.value = false;
      syncDialogOpenState(false);
    }
  },
  { immediate: true },
);

watch([paperSize, showReprintWatermark], () => {
  if (suppressParamWatch) return;
  if (props.open && props.voucher) {
    clearTimeDebounce();
    void fetchPreview();
  }
});

watch([financeTimeInput, bossTimeInput], () => {
  if (suppressParamWatch || !props.open || !props.voucher || !canEditPrintTimes.value) {
    return;
  }
  clearTimeDebounce();
  const timeOverrides = syncTimeValidation();
  if (timeOverrides.error) {
    errorMsg.value = timeOverrides.error;
    previewDirty.value = true;
    return;
  }
  errorMsg.value = '';
  previewDirty.value = true;
  timeDebounceTimer = setTimeout(() => {
    timeDebounceTimer = null;
    void fetchPreview();
  }, 250);
});

onMounted(() => {
  const dialog = dialogRef.value;
  if (dialog) {
    installLightDismissFallback(dialog);
    if (props.open) {
      syncDialogOpenState(true);
    }
  }
  if (stageRef.value) {
    measureStage();
    if (typeof ResizeObserver !== 'undefined') {
      stageObserver = new ResizeObserver(() => measureStage());
      stageObserver.observe(stageRef.value);
    }
  }
});

onUnmounted(() => {
  clearTimeDebounce();
  stageObserver?.disconnect();
  stageObserver = null;
  removeFallbackListeners?.();
});

function handleNativeClose(): void {
  if (dialogRef.value) {
    dialogRef.value.returnValue = '';
  }
  emit('update:open', false);
}

function closeModal(): void {
  dialogRef.value?.close();
}

async function exportPdf(includeAttachments: boolean): Promise<void> {
  const voucher = props.voucher;
  if (!voucher || exporting.value) return;
  clearTimeDebounce();
  const timeOverrides = syncTimeValidation();
  if (timeOverrides.error) {
    errorMsg.value = timeOverrides.error;
    return;
  }
  exporting.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetchRaw(
      `/api/vouchers/${encodeURIComponent(voucher.id)}/export-pdf`,
      {
        method: 'POST',
        body: JSON.stringify({
          paperSize: paperSize.value,
          includeAttachments,
          includeReprintWatermark: showReprintWatermark.value,
          previewOnly: false,
          ...(timeOverrides.financeReviewedAtDisplay
            ? { financeReviewedAtDisplay: timeOverrides.financeReviewedAtDisplay }
            : {}),
          ...(timeOverrides.bossSignedAtDisplay
            ? { bossSignedAtDisplay: timeOverrides.bossSignedAtDisplay }
            : {}),
        }),
      },
    );
    const blob = await res.blob();
    const fallbackName = includeAttachments
      ? `${voucher.voucherNo}-合订附件.pdf`
      : `${voucher.voucherNo}.pdf`;
    const filename = extractDownloadFilename(res.headers.get('Content-Disposition'), fallbackName);
    triggerBlobDownload(blob, filename);

    const headerPrintCount = Number.parseInt(res.headers.get('X-Print-Count') ?? '', 10);
    const nextCount = Number.isFinite(headerPrintCount)
      ? headerPrintCount
      : voucher.printCount + 1;
    emit('printed', nextCount);
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '导出 PDF 失败';
  } finally {
    exporting.value = false;
  }
}

async function waitForIframeLoad(): Promise<void> {
  await nextTick();
  const iframe = iframeRef.value;
  if (!iframe) return;
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 600);
    iframe.addEventListener(
      'load',
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function handleDirectPrint(): Promise<void> {
  const timeOverrides = syncTimeValidation();
  if (timeOverrides.error) {
    errorMsg.value = timeOverrides.error;
    return;
  }
  if (timeDebounceTimer !== null || previewDirty.value) {
    clearTimeDebounce();
    const ok = await fetchPreview();
    if (!ok) return;
    await waitForIframeLoad();
  }
  const win = iframeRef.value?.contentWindow;
  if (!win || typeof win.print !== 'function') {
    errorMsg.value = '当前环境无法直接调起打印，请点击导出 PDF 后打印。';
    return;
  }
  win.focus();
  win.print();
}
</script>

<template>
  <dialog
    ref="dialogRef"
    closedby="any"
    aria-labelledby="print-preview-dialog-title"
    class="p-0 m-auto rounded border border-surface-border bg-white text-slate-800 w-[min(96vw,1060px)] h-[min(92dvh,880px)] max-w-none max-h-none overflow-hidden backdrop:bg-slate-900/50"
    @close="handleNativeClose"
  >
    <div class="h-full flex flex-col">
      <header class="px-4 py-3 border-b border-surface-border flex flex-wrap items-center justify-between gap-3 bg-slate-50">
        <div class="min-w-0">
          <h1 id="print-preview-dialog-title" class="text-sm font-semibold text-slate-900 truncate">
            1:1 套打预览与 PDF 导出
            <span v-if="voucher" class="ml-2 font-mono text-xs text-slate-600 tabular-nums">
              {{ voucher.voucherNo }}
            </span>
          </h1>
        </div>

        <div class="flex flex-wrap items-center gap-3">
          <fieldset class="inline-flex rounded-sm border border-surface-border bg-white p-0.5">
            <legend class="visually-hidden">选择纸张规格</legend>
            <button
              type="button"
              data-testid="paper-size-a4"
              class="px-2.5 py-1 text-xs rounded-sm transition-colors"
              :class="
                paperSize === 'A4_PORTRAIT'
                  ? 'bg-brand text-white font-medium'
                  : 'text-slate-600 hover:bg-slate-100'
              "
              @click="paperSize = 'A4_PORTRAIT'"
            >
              A4 竖版
            </button>
            <button
              type="button"
              data-testid="paper-size-a5"
              class="px-2.5 py-1 text-xs rounded-sm transition-colors"
              :class="
                paperSize === 'A5_LANDSCAPE'
                  ? 'bg-brand text-white font-medium'
                  : 'text-slate-600 hover:bg-slate-100'
              "
              @click="paperSize = 'A5_LANDSCAPE'"
            >
              A5 横版
            </button>
          </fieldset>

          <label class="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none">
            <input
              v-model="showReprintWatermark"
              data-testid="reprint-watermark-checkbox"
              type="checkbox"
              class="rounded border-slate-300 text-brand focus:ring-brand"
            />
            <span>加印『复打件』水印</span>
          </label>

          <button
            type="button"
            autofocus
            class="px-2.5 py-1 text-xs text-slate-600 hover:text-slate-900 border border-surface-border rounded-sm bg-white"
            @click="closeModal"
          >
            关闭
          </button>
        </div>
      </header>

      <div
        v-if="canEditPrintTimes && voucher"
        data-testid="print-time-override-bar"
        class="px-4 py-2 border-b border-surface-border bg-white flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <div class="flex flex-wrap items-center gap-3">
          <label class="inline-flex items-center gap-1.5 text-slate-700">
            <span class="shrink-0 font-medium">财务审核时间</span>
            <input
              ref="financeTimeInputRef"
              v-model="financeTimeInput"
              type="datetime-local"
              :min="minDateTimeLocal"
              :max="maxDateTimeLocal"
              data-testid="print-finance-time-input"
              class="text-xs px-2 py-1 border border-surface-border rounded-sm bg-white tabular-nums"
              @input="handleTimeInputEvent"
              @change="handleTimeInputEvent"
            />
          </label>
          <label class="inline-flex items-center gap-1.5 text-slate-700">
            <span class="shrink-0 font-medium">总经理审批时间</span>
            <input
              ref="bossTimeInputRef"
              v-model="bossTimeInput"
              type="datetime-local"
              :min="minDateTimeLocal"
              :max="maxDateTimeLocal"
              data-testid="print-boss-time-input"
              class="text-xs px-2 py-1 border border-surface-border rounded-sm bg-white tabular-nums"
              @input="handleTimeInputEvent"
              @change="handleTimeInputEvent"
            />
          </label>
          <button
            type="button"
            data-testid="print-reset-times-btn"
            :disabled="!isTimeModified"
            class="px-2 py-1 text-xs text-slate-600 hover:text-slate-900 border border-surface-border rounded-sm bg-white hover:bg-slate-50 disabled:opacity-40"
            @click="resetPrintTimes"
          >
            恢复原时间
          </button>
        </div>
        <span class="text-[11px] text-slate-500">
          仅本次打印/导出生效，不改动系统审批记录
        </span>
      </div>

      <div
        v-if="voucher && voucher.printCount >= 1"
        role="alert"
        class="mx-4 mt-3 px-3 py-2 text-xs bg-amber-50 text-amber-900 border border-amber-300 rounded-sm flex items-center justify-between gap-2"
      >
        <span class="font-medium">
          该单据已打印 {{ voucher.printCount }} 次，请注意核对防止重复报销
        </span>
        <span class="text-[11px] text-amber-700 tabular-nums shrink-0">
          复打提醒
        </span>
      </div>

      <div
        v-if="errorMsg"
        role="alert"
        class="mx-4 mt-2 px-3 py-2 text-xs bg-red-50 text-red-700 border border-red-200 rounded-sm"
      >
        {{ errorMsg }}
      </div>

      <div class="flex-1 min-h-0 p-3 sm:p-4 bg-slate-100 overflow-hidden flex flex-col">
        <div ref="stageRef" class="flex-1 min-h-0 w-full flex flex-col">
          <div
            v-if="loadingPreview"
            class="flex-1 flex items-center justify-center text-xs text-slate-500 bg-white border border-surface-border rounded"
          >
            正在渲染 1:1 纸张预览...
          </div>
          <div
            v-else-if="previewScale < 1"
            :style="scaledWrapperStyle"
            class="bg-white border border-surface-border rounded shadow-sm"
          >
            <iframe
              ref="iframeRef"
              :srcdoc="previewHtml"
              title="报销单 1:1 打印预览"
              sandbox="allow-same-origin allow-modals"
              :style="scaledIframeStyle"
              class="block border-0 bg-white"
            />
          </div>
          <iframe
            v-else
            ref="iframeRef"
            :srcdoc="previewHtml"
            title="报销单 1:1 打印预览"
            sandbox="allow-same-origin allow-modals"
            class="flex-1 w-full h-full bg-white border border-surface-border rounded shadow-sm"
          />
        </div>
      </div>

      <footer class="px-4 py-3 border-t border-surface-border bg-white flex flex-wrap items-center justify-between gap-2">
        <span class="text-[11px] text-slate-500">
          支持 A4 竖版 / A5 横版财务凭证套打与合订导出（保留签字位与附件顺序）
        </span>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="export-voucher-pdf-btn"
            :disabled="exporting || !voucher || Boolean(timeValidationError)"
            class="px-3 py-1.5 text-xs font-medium text-brand bg-brand-light border border-brand/30 rounded-sm hover:bg-brand/15 disabled:opacity-50"
            @click="exportPdf(false)"
          >
            {{ exporting ? '导出中...' : '仅导出报销单 PDF' }}
          </button>
          <button
            type="button"
            data-testid="export-merged-pdf-btn"
            :disabled="exporting || !voucher || Boolean(timeValidationError)"
            class="px-3 py-1.5 text-xs font-medium text-white bg-brand hover:bg-brand-hover rounded-sm disabled:opacity-50"
            @click="exportPdf(true)"
          >
            合订导出（含发票附件）
          </button>
          <button
            type="button"
            data-testid="direct-print-btn"
            :disabled="loadingPreview || !previewHtml || Boolean(timeValidationError)"
            class="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-surface-border rounded-sm hover:bg-slate-50 disabled:opacity-50"
            @click="handleDirectPrint"
          >
            直接打印
          </button>
        </div>
      </footer>
    </div>
  </dialog>
</template>
