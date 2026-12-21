<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { AttachmentDTO } from '@caiwutong/shared';
import { ApiError, apiFetchRaw } from '../lib/api';
import { formatFileSize, triggerBlobDownload } from '../lib/voucher-format';

const props = withDefaults(
  defineProps<{
    attachments: AttachmentDTO[];
    title?: string;
  }>(),
  {
    title: '发票与附件核验',
  },
);

const activeId = ref<string>('');
const objectUrl = ref<string>('');
const loading = ref(false);
const errorMsg = ref('');
const zoom = ref(1);
const rotationDeg = ref(0);
let loadSeq = 0;

const activeAttachment = computed<AttachmentDTO | null>(() => {
  if (props.attachments.length === 0) return null;
  return props.attachments.find((a) => a.id === activeId.value) ?? props.attachments[0] ?? null;
});

const isPdf = computed(() => {
  const mime = activeAttachment.value?.mimeType.toLowerCase() ?? '';
  return mime === 'application/pdf' || activeAttachment.value?.originalName.toLowerCase().endsWith('.pdf');
});

const duplicateCount = computed(() => props.attachments.filter((a) => a.duplicateWarning).length);

const transformStyle = computed(() => ({
  transform: `rotate(${rotationDeg.value}deg) scale(${zoom.value})`,
  transformOrigin: 'center center',
}));

function revokeActiveUrl(): void {
  if (objectUrl.value) {
    URL.revokeObjectURL(objectUrl.value);
    objectUrl.value = '';
  }
}

async function loadAttachmentBlob(att: AttachmentDTO | null): Promise<void> {
  const seq = ++loadSeq;
  revokeActiveUrl();
  errorMsg.value = '';

  if (!att) {
    loading.value = false;
    return;
  }

  loading.value = true;
  try {
    const res = await apiFetchRaw(`/api/attachments/${encodeURIComponent(att.id)}/file`);
    const blob = await res.blob();
    if (seq !== loadSeq) {
      return;
    }
    objectUrl.value = URL.createObjectURL(blob);
  } catch (err) {
    if (seq !== loadSeq) {
      return;
    }
    errorMsg.value =
      err instanceof ApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : '附件加载失败';
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

watch(
  () => props.attachments,
  (list) => {
    if (list.length === 0) {
      activeId.value = '';
      return;
    }
    const stillExists = list.some((a) => a.id === activeId.value);
    if (!stillExists) {
      activeId.value = list[0]!.id;
    }
  },
  { immediate: true },
);

watch(
  () => activeAttachment.value?.id ?? '',
  (nextId, prevId) => {
    if (nextId === prevId && nextId !== '') {
      return;
    }
    zoom.value = 1;
    rotationDeg.value = 0;
    void loadAttachmentBlob(activeAttachment.value);
  },
  { immediate: true },
);

onUnmounted(() => {
  loadSeq += 1;
  revokeActiveUrl();
});

function selectAttachment(id: string): void {
  activeId.value = id;
}

function zoomIn(): void {
  zoom.value = Math.min(3, Number((zoom.value + 0.25).toFixed(2)));
}

function zoomOut(): void {
  zoom.value = Math.max(0.5, Number((zoom.value - 0.25).toFixed(2)));
}

function resetTransform(): void {
  zoom.value = 1;
  rotationDeg.value = 0;
}

function rotateClockwise(): void {
  rotationDeg.value = (rotationDeg.value + 90) % 360;
}

function handleWheel(event: WheelEvent): void {
  if (event.deltaY < 0) {
    zoomIn();
  } else if (event.deltaY > 0) {
    zoomOut();
  }
}

async function downloadActive(): Promise<void> {
  const att = activeAttachment.value;
  if (!att) return;
  try {
    const res = await apiFetchRaw(`/api/attachments/${encodeURIComponent(att.id)}/file`);
    const blob = await res.blob();
    triggerBlobDownload(blob, att.originalName || 'attachment');
  } catch (err) {
    errorMsg.value =
      err instanceof ApiError ? err.message : '附件下载失败，请重试';
  }
}
</script>

<template>
  <section class="border border-surface-border rounded bg-slate-50 flex flex-col min-h-[340px] overflow-hidden">
    <header class="px-3 py-2 bg-white border-b border-surface-border flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <h3 class="text-xs font-semibold text-slate-900">{{ title }}</h3>
        <span class="text-[11px] text-slate-500 tabular-nums">
          共 {{ attachments.length }} 份
        </span>
        <span
          v-if="duplicateCount > 0"
          class="inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium rounded-sm bg-red-50 text-red-700 border border-red-200"
        >
          {{ duplicateCount }} 份疑似重复
        </span>
      </div>

      <div v-if="activeAttachment" class="flex items-center gap-1 flex-wrap">
        <button
          type="button"
          class="px-2 py-0.5 text-xs bg-white border border-surface-border rounded-sm hover:bg-slate-50"
          aria-label="缩小发票"
          @click="zoomOut"
        >
          -
        </button>
        <span class="px-1.5 text-[11px] text-slate-600 tabular-nums min-w-[44px] text-center">
          {{ Math.round(zoom * 100) }}%
        </span>
        <button
          type="button"
          class="px-2 py-0.5 text-xs bg-white border border-surface-border rounded-sm hover:bg-slate-50"
          aria-label="放大发票"
          @click="zoomIn"
        >
          +
        </button>
        <button
          type="button"
          data-testid="rotate-cw-btn"
          class="px-2 py-0.5 text-xs bg-white border border-surface-border rounded-sm hover:bg-slate-50 tabular-nums"
          @click="rotateClockwise"
        >
          旋转 90°（{{ rotationDeg }}°）
        </button>
        <button
          type="button"
          class="px-2 py-0.5 text-xs bg-white border border-surface-border rounded-sm hover:bg-slate-50"
          @click="resetTransform"
        >
          1:1
        </button>
        <button
          type="button"
          class="px-2 py-0.5 text-xs text-brand bg-brand-light border border-brand/20 rounded-sm hover:bg-brand/15"
          @click="downloadActive"
        >
          下载原件
        </button>
      </div>
    </header>

    <div
      v-if="attachments.length > 0"
      class="px-2 py-1.5 bg-white border-b border-slate-100 flex items-center gap-1.5 overflow-x-auto"
      role="tablist"
      aria-label="单据附件切换"
    >
      <button
        v-for="(att, idx) in attachments"
        :key="att.id"
        type="button"
        role="tab"
        :aria-selected="activeAttachment?.id === att.id ? 'true' : 'false'"
        class="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-sm border transition-colors"
        :class="
          activeAttachment?.id === att.id
            ? 'bg-brand-light text-brand border-brand/40 font-medium'
            : 'bg-white text-slate-600 border-surface-border hover:bg-slate-50'
        "
        @click="selectAttachment(att.id)"
      >
        <span class="tabular-nums">#{{ idx + 1 }}</span>
        <span class="max-w-[130px] truncate">{{ att.originalName }}</span>
        <span
          class="px-1 py-0.2 text-[10px] rounded-sm border"
          :class="
            att.kind === 'payment_receipt'
              ? 'bg-teal-50 text-teal-700 border-teal-200'
              : 'bg-slate-100 text-slate-600 border-slate-200'
          "
        >
          {{ att.kind === 'payment_receipt' ? '回单' : '发票' }}
        </span>
        <span
          v-if="att.duplicateWarning"
          class="px-1 py-0.2 text-[10px] font-semibold bg-red-100 text-red-700 rounded-sm"
        >
          重票警告
        </span>
      </button>
    </div>

    <div
      v-if="activeAttachment?.duplicateWarning"
      role="alert"
      class="mx-3 mt-2 px-3 py-1.5 text-xs bg-red-50 text-red-700 border border-red-200 rounded-sm flex items-center justify-between gap-2"
    >
      <span>
        疑似重复电子发票：该文件 SHA-256 与系统内其他单据附件一致，请仔细核对发票号以防重复报销。
      </span>
    </div>

    <div
      v-if="attachments.length === 0"
      class="flex-1 flex items-center justify-center p-6 text-xs text-slate-500"
    >
      暂无发票或回单附件
    </div>

    <div
      v-else
      class="flex-1 overflow-auto p-3 flex items-center justify-center min-h-[260px] max-h-[420px]"
      @wheel.prevent="handleWheel"
    >
      <div v-if="loading" class="text-xs text-slate-500">正在安全加载附件...</div>
      <div v-else-if="errorMsg" role="alert" class="text-xs text-red-700 bg-red-50 px-3 py-2 rounded border border-red-200">
        {{ errorMsg }}
      </div>
      <div
        v-else-if="objectUrl"
        data-testid="invoice-media-transform"
        :data-rotation="rotationDeg"
        :style="transformStyle"
        class="transition-transform duration-150 flex items-center justify-center"
      >
        <object
          v-if="isPdf"
          :data="objectUrl"
          type="application/pdf"
          class="w-[460px] h-[360px] border border-surface-border bg-white rounded-sm"
        >
          <p class="p-4 text-xs text-slate-600">
            当前浏览器不支持内嵌 PDF 预览，请点击上方「下载原件」查看。
          </p>
        </object>
        <img
          v-else
          :src="objectUrl"
          :alt="activeAttachment?.originalName || '发票附件预览'"
          class="max-w-full max-h-[360px] object-contain rounded-sm shadow-sm bg-white"
        />
      </div>
    </div>

    <footer
      v-if="activeAttachment"
      class="px-3 py-1.5 bg-white border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between gap-2"
    >
      <span class="truncate">{{ activeAttachment.originalName }}</span>
      <span class="tabular-nums shrink-0">{{ formatFileSize(activeAttachment.fileSize) }}</span>
    </footer>
  </section>
</template>
