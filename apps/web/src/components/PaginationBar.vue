<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    total: number;
    page: number;
    pageSize: number;
    pageSizeOptions?: number[];
    disabled?: boolean;
  }>(),
  {
    pageSizeOptions: () => [20, 50, 100],
    disabled: false,
  },
);

const emit = defineEmits<{
  'update:page': [page: number];
  'update:pageSize': [pageSize: number];
}>();

const totalPages = computed(() => Math.max(1, Math.ceil(props.total / Math.max(1, props.pageSize))));

const pageTokens = computed<Array<number | 'ellipsis'>>(() => {
  const last = totalPages.value;
  const current = Math.min(Math.max(1, props.page), last);
  if (last <= 5) {
    return Array.from({ length: last }, (_, idx) => idx + 1);
  }
  const tokens: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(last - 1, current + 1);
  if (start > 2) {
    tokens.push('ellipsis');
  }
  for (let p = start; p <= end; p += 1) {
    tokens.push(p);
  }
  if (end < last - 1) {
    tokens.push('ellipsis');
  }
  tokens.push(last);
  return tokens;
});

function goToPage(target: number): void {
  if (props.disabled) return;
  const clamped = Math.min(totalPages.value, Math.max(1, target));
  if (clamped !== props.page) {
    emit('update:page', clamped);
  }
}

function handlePageSizeChange(event: Event): void {
  const raw = Number.parseInt((event.target as HTMLSelectElement).value, 10);
  if (Number.isFinite(raw) && raw > 0 && raw !== props.pageSize) {
    emit('update:pageSize', raw);
  }
}
</script>

<template>
  <nav
    v-if="total > 0"
    aria-label="分页导航"
    data-testid="pagination-bar"
    class="border-t border-surface-border bg-slate-50/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600"
  >
    <div class="flex items-center gap-2.5">
      <span class="tabular-nums">
        共 <strong class="text-slate-900">{{ total }}</strong> 条
      </span>
      <label class="inline-flex items-center gap-1">
        <span class="text-slate-500">每页</span>
        <select
          :value="pageSize"
          :disabled="disabled"
          data-testid="pagination-size-select"
          aria-label="每页显示条数"
          class="px-1.5 py-1 text-xs bg-white border border-surface-border rounded-sm tabular-nums disabled:opacity-50"
          @change="handlePageSizeChange"
        >
          <option v-for="opt in pageSizeOptions" :key="opt" :value="opt">
            {{ opt }}
          </option>
        </select>
        <span class="text-slate-500">条</span>
      </label>
    </div>

    <div class="flex items-center gap-1">
      <button
        type="button"
        data-testid="pagination-prev"
        :disabled="disabled || page <= 1"
        class="min-h-[36px] md:min-h-0 px-2 py-1 text-xs bg-white border border-surface-border rounded-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40"
        @click="goToPage(page - 1)"
      >
        上一页
      </button>

      <template v-for="(token, idx) in pageTokens" :key="token === 'ellipsis' ? `e-${idx}` : `p-${token}`">
        <span v-if="token === 'ellipsis'" class="px-1 text-slate-400 select-none">…</span>
        <button
          v-else
          type="button"
          :data-testid="`pagination-page-${token}`"
          :aria-current="token === page ? 'page' : undefined"
          :disabled="disabled"
          class="min-w-[28px] min-h-[36px] md:min-h-0 px-1.5 py-1 text-xs rounded-sm border tabular-nums transition-colors disabled:opacity-50"
          :class="
            token === page
              ? 'bg-brand text-white border-brand font-semibold'
              : 'bg-white text-slate-700 border-surface-border hover:bg-slate-50'
          "
          @click="goToPage(token)"
        >
          {{ token }}
        </button>
      </template>

      <button
        type="button"
        data-testid="pagination-next"
        :disabled="disabled || page >= totalPages"
        class="min-h-[36px] md:min-h-0 px-2 py-1 text-xs bg-white border border-surface-border rounded-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40"
        @click="goToPage(page + 1)"
      >
        下一页
      </button>
    </div>
  </nav>
</template>
