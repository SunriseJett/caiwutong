import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { UserDTO, VoucherDTO } from '@caiwutong/shared';

const capacitorState = {
  native: false,
  prefs: new Map<string, string>(),
};

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => capacitorState.native,
  },
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: capacitorState.prefs.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      capacitorState.prefs.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      capacitorState.prefs.delete(key);
    },
  },
}));

import { apiFetchRaw, resetApiStateForTest } from '../lib/api';
import { resetAuthStoreForTest, useAuthStore } from '../lib/auth-store';
import DatePicker from '../components/DatePicker.vue';
import DateTimePicker from '../components/DateTimePicker.vue';
import InvoiceViewer from '../components/InvoiceViewer.vue';
import PrintPreviewModal from '../components/PrintPreviewModal.vue';
import VoucherDrawer from '../components/VoucherDrawer.vue';
import FinanceWorkbenchView from '../views/FinanceWorkbenchView.vue';
import LedgerView from '../views/LedgerView.vue';

function makeFinanceUser(): UserDTO {
  return {
    id: 'user-finance-1',
    username: 'finance',
    realName: '李会计',
    roles: ['finance'],
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeVoucher(overrides: Partial<VoucherDTO> = {}): VoucherDTO {
  return {
    id: 'voucher-1',
    voucherNo: 'BX-202612-0001',
    type: 'expense',
    templateVersion: '1.0',
    status: 'pending_finance',
    applicantId: 'user-hr-1',
    applicantName: '张敏',
    department: '综合部',
    title: '办公用品采购报销',
    occurredDate: '2026-12-18',
    totalAmountCents: 15800,
    totalAmountUpper: '壹佰伍拾捌元整',
    formData: {
      actualClaimant: '张敏',
      attachmentCount: 1,
      remark: '打印纸及签字笔',
    },
    printCount: 0,
    version: 1,
    createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    items: [
      {
        id: 'item-1',
        sortOrder: 0,
        category: '办公费',
        description: 'A4 打印纸 5 箱',
        itemDate: '2026-12-18',
        quantity: 5,
        amountCents: 15800,
      },
    ],
    attachments: [
      {
        id: 'att-1',
        voucherId: 'voucher-1',
        kind: 'invoice',
        originalName: 'office-invoice.png',
        mimeType: 'image/png',
        fileSize: 2048,
        fileHash: 'abc123',
        hasThumb: false,
        duplicateWarning: false,
        uploadedBy: 'user-hr-1',
        createdAt: '2026-12-18T08:01:00.000Z',
      },
    ],
    approvalLogs: [],
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Finance workbench, InvoiceViewer, PrintPreviewModal, VoucherDrawer, and LedgerView', () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    capacitorState.native = false;
    capacitorState.prefs.clear();
    resetApiStateForTest();
    resetAuthStoreForTest();

    // happy-dom may not implement HTMLDialogElement.showModal / close
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      };
    }

    URL.createObjectURL = vi.fn(() => 'blob:mock-object-url');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('InvoiceViewer rotates 90 degrees twice from 0 -> 90 -> 180 and shows duplicate warning badge', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(new Blob(['fake-png'], { type: 'image/png' }), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }) as typeof fetch;

    const wrapper = mount(InvoiceViewer, {
      props: {
        attachments: [
          {
            id: 'att-dup-1',
            voucherId: 'voucher-1',
            kind: 'invoice',
            originalName: 'dup-invoice.png',
            mimeType: 'image/png',
            fileSize: 4096,
            fileHash: 'hash-dup',
            hasThumb: false,
            duplicateWarning: true,
            uploadedBy: 'user-hr-1',
            createdAt: '2026-12-18T08:01:00.000Z',
          },
        ],
      },
    });

    await flushPromises();

    expect(wrapper.text()).toContain('疑似重复电子发票');

    const viewport = wrapper.get('[data-testid="invoice-media-transform"]');
    expect(viewport.attributes('data-rotation')).toBe('0');

    const rotateBtn = wrapper.get('[data-testid="rotate-cw-btn"]');
    await rotateBtn.trigger('click');
    expect(viewport.attributes('data-rotation')).toBe('90');
    expect(viewport.attributes('style')).toContain('rotate(90deg)');

    await rotateBtn.trigger('click');
    expect(viewport.attributes('data-rotation')).toBe('180');
    expect(viewport.attributes('style')).toContain('rotate(180deg)');
  });

  it('PrintPreviewModal shows reprint warning and watermark toggle when printCount >= 1', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/print-preview')) {
        return new Response('<html><body><h1>报销单预览</h1></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (url.includes('/export-pdf') && init?.method === 'POST') {
        return new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'X-Print-Count': '3',
          },
        });
      }
      return new Response('Not Found', { status: 404 });
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    const voucher = makeVoucher({ status: 'approved', printCount: 2 });

    const wrapper = mount(PrintPreviewModal, {
      props: {
        open: true,
        voucher,
      },
    });

    await flushPromises();

    expect(showModalSpy).toHaveBeenCalled();
    expect(wrapper.text()).toContain('该单据已打印 2 次，请注意核对防止重复报销');

    const watermarkCheckbox = wrapper.get<HTMLInputElement>(
      '[data-testid="reprint-watermark-checkbox"]',
    );
    expect(watermarkCheckbox.element.checked).toBe(true);

    // Preview fetch should request showReprintWatermark=true exactly once on open
    const initialPreviewCalls = fetchSpy.mock.calls.filter(([u]) =>
      String(u).includes('/print-preview'),
    );
    expect(initialPreviewCalls).toHaveLength(1);
    expect(String(initialPreviewCalls[0]?.[0])).toContain('showReprintWatermark=true');

    // Toggle watermark off -> should re-fetch preview with showReprintWatermark=false
    await watermarkCheckbox.setValue(false);
    await flushPromises();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('showReprintWatermark=false'),
      expect.anything(),
    );

    // Export merged PDF with attachments
    const exportMergedBtn = wrapper.get('[data-testid="export-merged-pdf-btn"]');
    await exportMergedBtn.trigger('click');
    await flushPromises();

    const exportCall = fetchSpy.mock.calls.find(([u]) => String(u).includes('/export-pdf'));
    expect(exportCall).toBeTruthy();
    const payload = JSON.parse(String(exportCall?.[1]?.body));
    expect(payload.includeAttachments).toBe(true);
    expect(payload.includeReprintWatermark).toBe(false);
    expect(wrapper.emitted('printed')?.[0]).toEqual([3]);
  });

  it('VoucherDrawer displays 「确认收款退回并归档」 for approved travel voucher with negative netPayableCents', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const negativeTravelVoucher = makeVoucher({
      id: 'voucher-travel-neg',
      voucherNo: 'CL-202612-0002',
      type: 'travel',
      status: 'approved',
      totalAmountCents: 80000,
      formData: {
        actualTraveler: '张敏',
        preBorrowedCents: 100000,
        netPayableCents: -20000,
        destination: '杭州',
      },
      attachments: [],
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/vouchers/voucher-travel-neg')) {
        return jsonResponse({ voucher: negativeTravelVoucher });
      }
      if (url.endsWith('/mark-paid')) {
        return jsonResponse({
          voucher: { ...negativeTravelVoucher, status: 'paid', version: 2 },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const wrapper = mount(VoucherDrawer, {
      props: {
        open: true,
        voucherId: 'voucher-travel-neg',
        initialVoucher: negativeTravelVoucher,
      },
    });

    await flushPromises();

    expect(wrapper.text()).toContain('应退回公司');
    expect(wrapper.text()).toContain('200.00');
    expect(wrapper.find('[data-testid="mark-paid-btn"]').exists()).toBe(false);
    expect(wrapper.find('#payment-ref-no').exists()).toBe(false);
    expect(wrapper.find('#payment-receipt-file').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('标记已打款');
    expect(wrapper.text()).not.toContain('确认收款退回并归档');
  });

  it('FinanceWorkbenchView defaults to pending_finance tab, switches tabs, and opens VoucherDrawer on row click', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const pendingFinanceVoucher = makeVoucher({
      id: 'v-pf-1',
      voucherNo: 'BX-202612-0010',
      title: '快递费报销',
      status: 'pending_finance',
    });
    const approvedVoucher = makeVoucher({
      id: 'v-ap-1',
      voucherNo: 'BX-202612-0011',
      title: '差旅补助报销',
      status: 'approved',
    });

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        const isApproved = url.includes('status=approved');
        return jsonResponse({
          items: isApproved ? [approvedVoucher] : [pendingFinanceVoucher],
          total: 1,
          statusCounts: {
            draft: 0,
            pending_finance: 1,
            pending_boss: 2,
            approved: 1,
            paid: 3,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-pf-1') {
        return jsonResponse({ voucher: pendingFinanceVoucher });
      }
      if (url.includes('/api/attachments/')) {
        return new Response(new Blob(['img'], { type: 'image/png' }), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const wrapper = mount(FinanceWorkbenchView);
    await flushPromises();

    // Default tab is pending_finance
    const defaultTab = wrapper.get('[data-testid="status-tab-pending_finance"]');
    expect(defaultTab.attributes('aria-selected')).toBe('true');
    expect(wrapper.text()).toContain('BX-202612-0010');

    // Click row -> opens VoucherDrawer without leaving page
    await wrapper.get('[data-testid="voucher-row-v-pf-1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('快递费报销');

    // Switch to merged approved archive tab (no 已批准待付 / 已打款归档 tabs)
    expect(wrapper.find('[data-testid="status-tab-paid"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('已批准待付');
    expect(wrapper.text()).not.toContain('已打款归档');
    const approvedTab = wrapper.get('[data-testid="status-tab-approved"]');
    expect(approvedTab.text()).toContain('已批准归档');
    // Merged badge count: approved (1) + legacy paid (3) = 4
    expect(approvedTab.text()).toContain('4');

    await approvedTab.trigger('click');
    await flushPromises();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('status=approved'),
      expect.anything(),
    );
    expect(wrapper.text()).toContain('BX-202612-0011');
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(false);
    expect(wrapper.find('section.lg\\:col-span-12').exists()).toBe(true);
  });

  it('LedgerView loads archive list and triggers CSV export via /api/ledger/export', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const paidVoucher = makeVoucher({
      id: 'v-paid-1',
      voucherNo: 'BX-202612-0099',
      status: 'paid',
      title: '年末团队聚餐报销',
      totalAmountCents: 120000,
    });

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers')) {
        return jsonResponse({
          items: [paidVoucher],
          total: 1,
          statusCounts: {
            draft: 0,
            pending_finance: 0,
            pending_boss: 0,
            approved: 0,
            paid: 1,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url.startsWith('/api/ledger/export')) {
        return new Response('\uFEFF单据号,事由\nBX-202612-0099,年末团队聚餐报销\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="caiwutong-ledger.csv"',
          },
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const wrapper = mount(LedgerView);
    await flushPromises();

    expect(wrapper.text()).toContain('BX-202612-0099');

    await wrapper.get('[data-testid="export-csv-btn"]').trigger('click');
    await flushPromises();

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/ledger/export'),
      expect.anything(),
    );
  });

  it('VoucherDrawer validates reject comment, approves pending_finance, and reminds pending_boss', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const pendingVoucher = makeVoucher({
      id: 'v-flow-1',
      status: 'pending_finance',
      attachments: [],
      version: 1,
    });

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/vouchers/v-flow-1') {
        return jsonResponse({ voucher: pendingVoucher });
      }
      if (url === '/api/vouchers/v-flow-1/finance-review' && init?.method === 'POST') {
        return jsonResponse({
          voucher: { ...pendingVoucher, status: 'pending_boss', version: 2 },
        });
      }
      if (url === '/api/vouchers/v-flow-1/remind' && init?.method === 'POST') {
        return jsonResponse({
          ok: true,
          lastRemindedAt: '2026-12-18T10:00:00.000Z',
          voucher: {
            ...pendingVoucher,
            status: 'pending_boss',
            version: 2,
            lastRemindedAt: '2026-12-18T10:00:00.000Z',
          },
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const wrapper = mount(VoucherDrawer, {
      props: {
        open: true,
        voucherId: 'v-flow-1',
        initialVoucher: pendingVoucher,
      },
    });
    await flushPromises();

    // Reject without comment -> inline validation message, no network call
    await wrapper.get('[data-testid="finance-reject-btn"]').trigger('click');
    expect(wrapper.text()).toContain('驳回单据必须填写驳回原因');
    expect(
      fetchSpy.mock.calls.some(([u]) => String(u).includes('/finance-review')),
    ).toBe(false);

    // Approve -> transitions to pending_boss and exposes remind button
    await wrapper.get('[data-testid="finance-approve-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('财务初审已通过');
    await wrapper.get('[data-testid="remind-boss-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('已向老板发送催办提醒');
  });

  it('VoucherDrawer omits mark-paid and supplementary receipt controls for approved and legacy paid vouchers', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const approvedVoucher = makeVoucher({
      id: 'v-ap-no-pay',
      status: 'approved',
      attachments: [],
      version: 3,
    });
    const paidVoucher = makeVoucher({
      id: 'v-paid-legacy',
      status: 'paid',
      paidAt: '2026-12-18T12:00:00.000Z',
      paidByName: '李会计',
      paymentRefNo: 'LEGACY-REF-01',
      attachments: [],
      version: 4,
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/vouchers/v-ap-no-pay') return jsonResponse({ voucher: approvedVoucher });
      if (url === '/api/vouchers/v-paid-legacy') return jsonResponse({ voucher: paidVoucher });
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const apWrapper = mount(VoucherDrawer, {
      props: { open: true, voucherId: 'v-ap-no-pay', initialVoucher: approvedVoucher },
    });
    await flushPromises();
    expect(apWrapper.text()).toContain('已批准归档');
    expect(apWrapper.find('[data-testid="mark-paid-btn"]').exists()).toBe(false);
    expect(apWrapper.find('#payment-ref-no').exists()).toBe(false);
    expect(apWrapper.find('[data-testid="upload-extra-receipt-btn"]').exists()).toBe(false);
    expect(apWrapper.find('[data-testid="open-print-preview-btn"]').exists()).toBe(true);

    const paidWrapper = mount(VoucherDrawer, {
      props: { open: true, voucherId: 'v-paid-legacy', initialVoucher: paidVoucher },
    });
    await flushPromises();
    expect(paidWrapper.text()).toContain('已批准归档');
    expect(paidWrapper.text()).toContain('LEGACY-REF-01');
    expect(paidWrapper.find('[data-testid="mark-paid-btn"]').exists()).toBe(false);
    expect(paidWrapper.find('[data-testid="upload-extra-receipt-btn"]').exists()).toBe(false);
  });

  it('InvoiceViewer preserves zoom and rotation when attachments array refreshes with same active ID', async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(new Blob(['img'], { type: 'image/png' }), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const att = {
      id: 'att-same-1',
      voucherId: 'v-1',
      kind: 'invoice' as const,
      originalName: 'invoice.png',
      mimeType: 'image/png',
      fileSize: 1024,
      fileHash: 'hash-1',
      hasThumb: false,
      duplicateWarning: false,
      uploadedBy: 'user-hr-1',
      createdAt: '2026-12-18T08:00:00.000Z',
    };

    const wrapper = mount(InvoiceViewer, {
      props: { attachments: [att] },
    });
    await flushPromises();

    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await wrapper.get('button[aria-label="放大发票"]').trigger('click');
    await wrapper.get('[data-testid="rotate-cw-btn"]').trigger('click');

    const viewport = wrapper.get('[data-testid="invoice-media-transform"]');
    expect(viewport.attributes('data-rotation')).toBe('90');
    expect(viewport.attributes('style')).toContain('scale(1.25)');

    // Parent refreshes voucher and passes a new array with cloned attachment object (same id)
    await wrapper.setProps({ attachments: [{ ...att }] });
    await flushPromises();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(viewport.attributes('data-rotation')).toBe('90');
    expect(viewport.attributes('style')).toContain('scale(1.25)');
  });

  it('PrintPreviewModal clears stale preview HTML when preview fetch fails or voucher switches', async () => {
    let shouldFail = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/print-preview')) {
        if (shouldFail) {
          return jsonResponse({ error: 'INTERNAL', message: '渲染失败' }, 500);
        }
        return new Response('<html><body><h1>第一张单据预览</h1></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const v1 = makeVoucher({ id: 'v-p-1', printCount: 0 });
    const v2 = makeVoucher({ id: 'v-p-2', printCount: 0 });

    const wrapper = mount(PrintPreviewModal, {
      props: { open: true, voucher: v1 },
    });
    await flushPromises();

    const iframe = wrapper.get('iframe');
    expect(iframe.attributes('srcdoc')).toContain('第一张单据预览');
    expect(wrapper.get<HTMLButtonElement>('[data-testid="direct-print-btn"]').element.disabled).toBe(false);

    // Switch to v2 while backend returns error -> stale v1 HTML must be cleared & direct-print disabled
    shouldFail = true;
    await wrapper.setProps({ voucher: v2 });
    await flushPromises();

    expect(wrapper.text()).toContain('渲染失败');
    expect(wrapper.get('iframe').attributes('srcdoc')).toBe('');
    expect(wrapper.get<HTMLButtonElement>('[data-testid="direct-print-btn"]').element.disabled).toBe(true);
  });

  it('FinanceWorkbenchView supports keyboard ArrowDown/ArrowUp row navigation', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const v1 = makeVoucher({ id: 'v-k-1', voucherNo: 'BX-001', title: '第一笔单据', attachments: [] });
    const v2 = makeVoucher({ id: 'v-k-2', voucherNo: 'BX-002', title: '第二笔单据', attachments: [] });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({
          items: [v1, v2],
          total: 2,
          statusCounts: {
            draft: 0,
            pending_finance: 2,
            pending_boss: 0,
            approved: 0,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-k-1') return jsonResponse({ voucher: v1 });
      if (url === '/api/vouchers/v-k-2') return jsonResponse({ voucher: v2 });
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const wrapper = mount(FinanceWorkbenchView);
    await flushPromises();

    const region = wrapper.get('[role="region"]');
    await region.trigger('keydown', { key: 'ArrowDown' });
    await flushPromises();
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('第一笔单据');

    await region.trigger('keydown', { key: 'ArrowDown' });
    await flushPromises();
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('第二笔单据');

    await region.trigger('keydown', { key: 'ArrowUp' });
    await flushPromises();
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('第一笔单据');
  });

  it('apiFetchRaw refreshes 401 and returns raw Response for binary endpoints', async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/refresh') {
        return jsonResponse({ user: makeFinanceUser() });
      }
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ error: 'UNAUTHORIZED', message: 'expired' }, 401);
      }
      return new Response(new Blob(['%PDF-1.4']), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }) as typeof fetch;

    const res = await apiFetchRaw('/api/vouchers/v-1/export-pdf', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(calls).toBe(2);
  });

  it('LedgerView renders — for unapproved voucher archive column and prefers bossSignedAt over legacy paidAt', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const unpaidVoucher = makeVoucher({
      id: 'v-unpaid-1',
      voucherNo: 'FY-20261219-010',
      status: 'pending_boss',
      bossSignedAt: null,
      paidAt: null,
      updatedAt: '2026-12-19T05:21:00.000Z',
    });
    const approvedVoucher = makeVoucher({
      id: 'v-approved-2',
      voucherNo: 'FY-20261219-011',
      status: 'approved',
      bossSignedAt: '2026-12-19T06:30:00.000Z',
      paidAt: null,
      updatedAt: '2026-12-19T06:30:00.000Z',
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers')) {
        return jsonResponse({
          items: [unpaidVoucher, approvedVoucher],
          total: 2,
          statusCounts: {
            draft: 0,
            pending_finance: 0,
            pending_boss: 1,
            approved: 1,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const wrapper = mount(LedgerView);
    await flushPromises();

    const rows = wrapper.findAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.find('td[data-label="归档时间"]').text()).toBe('—');
    expect(rows[1]!.find('td[data-label="归档时间"]').text()).not.toBe('—');
    expect(rows[1]!.find('td[data-label="归档时间"]').text()).toMatch(/2026-12-19 \d{2}:\d{2}/);
  });

  it('FinanceWorkbenchView keeps drawer open when voucher remains in all tab, closes when filtered out', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const pfVoucher = makeVoucher({
      id: 'v-keep-1',
      voucherNo: 'BX-202612-0201',
      title: '办公耗材报销',
      status: 'pending_finance',
      attachments: [],
    });
    const otherVoucher = makeVoucher({
      id: 'v-keep-2',
      voucherNo: 'BX-202612-0202',
      title: '快递邮寄报销',
      status: 'approved',
      attachments: [],
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        const params = new URLSearchParams(url.split('?')[1] ?? '');
        const status = params.get('status') ?? '';
        const q = params.get('q') ?? '';
        let list = [pfVoucher, otherVoucher];
        if (status) {
          list = list.filter((v) => v.status === status);
        }
        if (q) {
          list = list.filter((v) => v.title.includes(q) || v.voucherNo.includes(q));
        }
        return jsonResponse({
          items: list,
          total: list.length,
          statusCounts: {
            draft: 0,
            pending_finance: 1,
            pending_boss: 0,
            approved: 1,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-keep-1') {
        return jsonResponse({ voucher: pfVoucher });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const wrapper = mount(FinanceWorkbenchView);
    await flushPromises();

    // Open drawer on pending_finance row
    await wrapper.get('[data-testid="voucher-row-v-keep-1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('办公耗材报销');

    // Switch to all tab: voucher is still in result list -> drawer remains open
    await wrapper.get('[data-testid="status-tab-all"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('办公耗材报销');

    // Filter with keyword that excludes the selected voucher -> drawer closes and selection clears
    await wrapper.get('#wb-filter-q').setValue('快递');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="voucher-row-v-keep-2"]').attributes('data-selected')).toBe('false');
    expect(wrapper.find('section.lg\\:col-span-12').exists()).toBe(true);
  });

  it('FinanceWorkbenchView preserves drawer after approve refresh even when voucher leaves pending_finance tab', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    let currentVoucher = makeVoucher({
      id: 'v-approve-keep',
      voucherNo: 'CL-202612-0301',
      title: '杭州差旅费报销',
      status: 'pending_finance',
      attachments: [],
      version: 1,
    });
    const bossVoucher = makeVoucher({
      id: 'v-boss-other',
      voucherNo: 'FY-202612-0302',
      title: '招待费报销',
      status: 'pending_boss',
      attachments: [],
      version: 2,
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        const params = new URLSearchParams(url.split('?')[1] ?? '');
        const status = params.get('status') ?? '';
        const all = [currentVoucher, bossVoucher];
        const items = status
          ? all.filter((v) =>
              status === 'approved'
                ? v.status === 'approved' || v.status === 'paid'
                : v.status === status,
            )
          : all;
        return jsonResponse({
          items,
          total: items.length,
          statusCounts: {
            draft: 0,
            pending_finance: all.filter((v) => v.status === 'pending_finance').length,
            pending_boss: all.filter((v) => v.status === 'pending_boss').length,
            approved: 0,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-approve-keep') {
        return jsonResponse({ voucher: currentVoucher });
      }
      if (url === '/api/vouchers/v-approve-keep/finance-review' && init?.method === 'POST') {
        currentVoucher = { ...currentVoucher, status: 'pending_boss', version: 2 };
        return jsonResponse({ voucher: currentVoucher });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const wrapper = mount(FinanceWorkbenchView);
    await flushPromises();

    await wrapper.get('[data-testid="voucher-row-v-approve-keep"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);

    // Approve inside drawer: pending_finance refreshes without this voucher, but drawer stays open
    await wrapper.get('[data-testid="finance-approve-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('财务初审已通过');

    // Switch to approved tab (does not contain this pending_boss voucher) -> drawer closes
    await wrapper.get('[data-testid="status-tab-approved"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(false);
  });

  it('LedgerView closes drawer when filtered out and preserves drawer on in-drawer update refresh', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    let pfVoucher = makeVoucher({
      id: 'v-ledger-1',
      voucherNo: 'BX-202612-0401',
      title: '测试差旅台账',
      status: 'pending_finance',
      attachments: [],
      version: 1,
    });
    const paidVoucher = makeVoucher({
      id: 'v-ledger-2',
      voucherNo: 'BX-202612-0402',
      title: '已归档房租',
      status: 'paid',
      paidAt: '2026-12-19T06:30:00.000Z',
      attachments: [],
      version: 4,
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        const params = new URLSearchParams(url.split('?')[1] ?? '');
        const status = params.get('status') ?? '';
        const all = [pfVoucher, paidVoucher];
        const items = status
          ? all.filter((v) =>
              status === 'approved'
                ? v.status === 'approved' || v.status === 'paid'
                : v.status === status,
            )
          : all;
        return jsonResponse({
          items,
          total: items.length,
          statusCounts: {
            draft: 0,
            pending_finance: all.filter((v) => v.status === 'pending_finance').length,
            pending_boss: all.filter((v) => v.status === 'pending_boss').length,
            approved: 0,
            paid: all.filter((v) => v.status === 'paid').length,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-ledger-1') {
        return jsonResponse({ voucher: pfVoucher });
      }
      if (url === '/api/vouchers/v-ledger-1/finance-review' && init?.method === 'POST') {
        pfVoucher = { ...pfVoucher, status: 'pending_boss', version: 2 };
        return jsonResponse({ voucher: pfVoucher });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const wrapper = mount(LedgerView);
    await flushPromises();

    // Open drawer for pending_finance voucher
    await wrapper.findAll('tbody tr')[0]!.trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('BX-202612-0401');

    // Status dropdown omits legacy 'paid' option and uses '已批准归档' for 'approved'
    const statusOptions = wrapper.get('#ledger-status').findAll('option').map((o) => o.element.value);
    expect(statusOptions).not.toContain('paid');
    expect(wrapper.get('#ledger-status').text()).toContain('已批准归档');

    // Filter to approved status (backend matches both approved and legacy paid) -> selected voucher excluded, drawer auto-closes
    await wrapper.get('#ledger-status').setValue('approved');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(false);

    // Switch filter to pending_finance, open drawer, approve inside drawer -> drawer stays open
    await wrapper.get('#ledger-status').setValue('pending_finance');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await wrapper.findAll('tbody tr')[0]!.trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);

    await wrapper.get('[data-testid="finance-approve-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="voucher-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="voucher-drawer"]').text()).toContain('财务初审已通过');
  });

  it('FinanceWorkbenchView and LedgerView enforce linked date min/max and block invalid filter queries', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const { getTodayDateString } = await import('@caiwutong/shared');
    const today = getTodayDateString();

    const fetchSpy = vi.fn(async () =>
      jsonResponse({
        items: [],
        total: 0,
        statusCounts: {
          draft: 0,
          pending_finance: 0,
          pending_boss: 0,
          approved: 0,
          paid: 0,
          rejected: 0,
          voided: 0,
        },
      }),
    );
    globalThis.fetch = fetchSpy as typeof fetch;

    // FinanceWorkbenchView
    const wb = mount(FinanceWorkbenchView);
    await flushPromises();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const wbFrom = wb.get('#wb-from-date');
    const wbTo = wb.get('#wb-to-date');
    expect(wbFrom.attributes('min')).toBe('2018-01-01');
    expect(wbTo.attributes('max')).toBe(today);

    const setDateBypassingClamp = async (
      input: ReturnType<typeof wb.get>,
      value: string,
    ) => {
      const el = input.element as HTMLInputElement;
      const prevMin = el.getAttribute('min');
      const prevMax = el.getAttribute('max');
      el.removeAttribute('min');
      el.removeAttribute('max');
      el.value = value;
      await input.trigger('input');
      await input.trigger('change');
      if (prevMin !== null) el.setAttribute('min', prevMin);
      if (prevMax !== null) el.setAttribute('max', prevMax);
    };

    await wbFrom.setValue('2026-12-10');
    await wbTo.setValue('2026-12-15');
    expect(wbFrom.attributes('max')).toBe('2026-12-15');
    expect(wbTo.attributes('min')).toBe('2026-12-10');

    // Before 2018
    await setDateBypassingClamp(wbFrom, '2017-12-31');
    await wb.get('form').trigger('submit');
    await flushPromises();
    expect(wb.text()).toContain('2018-01-01');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Future toDate
    await setDateBypassingClamp(wbFrom, '2026-12-10');
    await setDateBypassingClamp(wbTo, '2099-01-01');
    await wb.get('form').trigger('submit');
    await flushPromises();
    expect(wb.text()).toContain('不能晚于今天');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // fromDate > toDate
    await setDateBypassingClamp(wbFrom, '2026-12-15');
    await setDateBypassingClamp(wbTo, '2026-12-10');
    await wb.get('form').trigger('submit');
    await flushPromises();
    expect(wb.text()).toContain('发生日期起不能晚于发生日期止');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // LedgerView
    fetchSpy.mockClear();
    const ledger = mount(LedgerView);
    await flushPromises();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const lFrom = ledger.get('#ledger-from');
    const lTo = ledger.get('#ledger-to');
    expect(lFrom.attributes('min')).toBe('2018-01-01');
    expect(lTo.attributes('max')).toBe(today);

    await setDateBypassingClamp(lFrom, '2026-12-15');
    await setDateBypassingClamp(lTo, '2026-12-10');
    await ledger.get('form').trigger('submit');
    await flushPromises();
    expect(ledger.text()).toContain('发生日期起不能晚于发生日期止');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await ledger.get('[data-testid="export-csv-btn"]').trigger('click');
    await flushPromises();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('PrintPreviewModal lets finance override approval timestamps for preview/export and reset to originals', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/print-preview')) {
        return new Response('<html><body><div>预览</div></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (url.includes('/export-pdf') && init?.method === 'POST') {
        return new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'X-Print-Count': '2',
          },
        });
      }
      return new Response('Not Found', { status: 404 });
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const voucher = makeVoucher({
      status: 'approved',
      financeReviewedAt: '2026-12-18T02:00:00.000Z', // 2026-12-18 10:00 Asia/Shanghai
      bossSignedAt: '2026-12-18T06:00:00.000Z', // 2026-12-18 14:00 Asia/Shanghai
    });

    const wrapper = mount(PrintPreviewModal, {
      props: { open: true, voucher },
    });
    await flushPromises();

    expect(wrapper.find('[data-testid="print-time-override-bar"]').exists()).toBe(true);
    const finInput = wrapper.get<HTMLInputElement>('[data-testid="print-finance-time-input"]');
    const bossInput = wrapper.get<HTMLInputElement>('[data-testid="print-boss-time-input"]');
    const resetBtn = wrapper.get<HTMLButtonElement>('[data-testid="print-reset-times-btn"]');

    expect(finInput.element.value).toBe('2026-12-18 10:00');
    expect(bossInput.element.value).toBe('2026-12-18 14:00');
    expect(resetBtn.element.disabled).toBe(true);

    // Reject future timestamp client-side and disable export button
    await finInput.setValue('2099-01-01 10:00');
    await flushPromises();
    expect(wrapper.text()).toContain('不能晚于当前时间');
    expect(wrapper.get<HTMLButtonElement>('[data-testid="export-voucher-pdf-btn"]').element.disabled).toBe(true);

    // Set valid override timestamps via text input -> sent in export-pdf body and debounced preview
    vi.useFakeTimers();
    await finInput.setValue('2026-12-18 09:30');
    await bossInput.setValue('2026-12-18 15:45');
    await vi.advanceTimersByTimeAsync(300);
    vi.useRealTimers();
    await flushPromises();

    // All footer buttons are re-enabled once valid timestamps are entered
    expect(wrapper.get<HTMLButtonElement>('[data-testid="export-voucher-pdf-btn"]').element.disabled).toBe(false);
    expect(wrapper.get<HTMLButtonElement>('[data-testid="export-merged-pdf-btn"]').element.disabled).toBe(false);
    expect(wrapper.get<HTMLButtonElement>('[data-testid="direct-print-btn"]').element.disabled).toBe(false);

    // Unparseable text input shows validation error and recovers cleanly when valid value returns
    await finInput.setValue('not-a-date');
    await flushPromises();
    expect(wrapper.get<HTMLButtonElement>('[data-testid="export-voucher-pdf-btn"]').element.disabled).toBe(true);
    await finInput.setValue('2026-12-18 09:30');
    await flushPromises();
    expect(wrapper.get<HTMLButtonElement>('[data-testid="export-voucher-pdf-btn"]').element.disabled).toBe(false);

    // Open embedded DateTimePicker popover: picking day/wheel updates draft only until confirm
    const previewCountBeforeOpen = fetchSpy.mock.calls.filter(([u]) =>
      String(u).includes('/print-preview'),
    ).length;
    await wrapper.get('[data-testid="print-finance-time-input-toggle"]').trigger('click');
    await flushPromises();
    const popover = wrapper.get('[data-testid="print-finance-time-input-popover"]');
    expect(popover.exists()).toBe(true);
    expect(popover.get('[data-date="2026-12-18"]').attributes('data-selected')).toBe('true');
    await popover.get('[data-date="2026-12-17"]').trigger('click');
    // Current time is 09:30 -> step hour +1 (10) and minute -1 (29)
    await popover.get('[data-testid="dtp-hour-next"]').trigger('click');
    await popover.get('[data-testid="dtp-minute-prev"]').trigger('click');
    await flushPromises();
    // Before confirm: trigger input value and preview call count are untouched
    expect(finInput.element.value).toBe('2026-12-18 09:30');
    expect(popover.get('[data-testid="dtp-hour-current"]').text()).toBe('10');
    expect(popover.get('[data-testid="dtp-minute-current"]').text()).toBe('29');
    expect(
      fetchSpy.mock.calls.filter(([u]) => String(u).includes('/print-preview')).length,
    ).toBe(previewCountBeforeOpen);

    // Click confirm -> commits value once and closes popover
    await popover.get('[data-testid="dtp-confirm-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="print-finance-time-input-popover"]').exists()).toBe(false);
    expect(finInput.element.value).toBe('2026-12-17 10:29');

    // Wait for debounce to flush updated preview URL
    vi.useFakeTimers();
    await finInput.setValue('2026-12-18 09:30');
    await vi.advanceTimersByTimeAsync(300);
    vi.useRealTimers();
    await flushPromises();

    const previewUrls = fetchSpy.mock.calls
      .map(([u]) => String(u))
      .filter((u) => u.includes('/print-preview'));
    expect(previewUrls[previewUrls.length - 1]).toContain('financeReviewedAtDisplay=2026-12-18+09%3A30');
    expect(previewUrls[previewUrls.length - 1]).toContain('bossSignedAtDisplay=2026-12-18+15%3A45');

    await wrapper.get('[data-testid="export-voucher-pdf-btn"]').trigger('click');
    await flushPromises();

    const exportCall = fetchSpy.mock.calls.find(([u]) => String(u).includes('/export-pdf'));
    expect(exportCall).toBeTruthy();
    expect(JSON.parse(String(exportCall?.[1]?.body))).toMatchObject({
      financeReviewedAtDisplay: '2026-12-18 09:30',
      bossSignedAtDisplay: '2026-12-18 15:45',
    });

    // Reset restores originals and clears override query params
    expect(resetBtn.element.disabled).toBe(false);
    await resetBtn.trigger('click');
    await flushPromises();
    expect(finInput.element.value).toBe('2026-12-18 10:00');
    expect(bossInput.element.value).toBe('2026-12-18 14:00');
    const latestPreviewUrl = fetchSpy.mock.calls
      .map(([u]) => String(u))
      .filter((u) => u.includes('/print-preview'))
      .pop()!;
    expect(latestPreviewUrl).not.toContain('financeReviewedAtDisplay');
    expect(latestPreviewUrl).not.toContain('bossSignedAtDisplay');
  });

  it('FinanceWorkbenchView paginates results, applies quick date presets, resets page on tab change, and scrolls rows into view on arrow keys', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const requestedUrls: string[] = [];
    const scrollSpy = vi.fn();
    const row1 = makeVoucher({ id: 'v-pg-1', voucherNo: 'FY-20261201-001', status: 'pending_finance' });
    const row2 = makeVoucher({ id: 'v-pg-2', voucherNo: 'FY-20261201-002', status: 'pending_finance' });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        requestedUrls.push(url);
        return jsonResponse({
          items: [row1, row2],
          total: 45,
          totalAmountCents: 99000,
          page: url.includes('page=2') ? 2 : 1,
          pageSize: url.includes('pageSize=50') ? 50 : 20,
          statusCounts: {
            draft: 0,
            pending_finance: 45,
            pending_boss: 2,
            approved: 10,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-pg-1' || url === '/api/vouchers/v-pg-2') {
        return jsonResponse({ voucher: url.endsWith('v-pg-1') ? row1 : row2 });
      }
      return jsonResponse({}, 200);
    }) as typeof fetch;

    const wrapper = mount(FinanceWorkbenchView);
    await flushPromises();

    expect(requestedUrls[0]).toContain('page=1');
    expect(requestedUrls[0]).toContain('pageSize=20');
    expect(wrapper.get('[data-testid="pagination-bar"]').text()).toContain('共 45 条');

    // Navigate to page 2
    await wrapper.get('[data-testid="pagination-page-2"]').trigger('click');
    await flushPromises();
    expect(requestedUrls[requestedUrls.length - 1]).toContain('page=2');

    // Switching status tab resets back to page 1
    await wrapper.get('[data-testid="status-tab-pending_boss"]').trigger('click');
    await flushPromises();
    expect(requestedUrls[requestedUrls.length - 1]).toContain('page=1');
    expect(requestedUrls[requestedUrls.length - 1]).toContain('status=pending_boss');

    // Changing page size resets back to page 1
    await wrapper.get('[data-testid="pagination-size-select"]').setValue('50');
    await flushPromises();
    expect(requestedUrls[requestedUrls.length - 1]).toContain('pageSize=50');
    expect(requestedUrls[requestedUrls.length - 1]).toContain('page=1');

    // Quick date preset fills range and fetches page 1
    await wrapper.get('[data-testid="wb-date-preset-this_month"]').trigger('click');
    await flushPromises();
    expect(requestedUrls[requestedUrls.length - 1]).toContain('fromDate=');
    expect(requestedUrls[requestedUrls.length - 1]).toContain('toDate=');

    // ArrowDown scrolls highlighted row into view
    const rowEl = wrapper.get('[data-testid="voucher-row-v-pg-1"]').element as HTMLElement;
    rowEl.scrollIntoView = scrollSpy;
    await wrapper.get('.cwt-table-wrapper').trigger('keydown', { key: 'ArrowDown' });
    await flushPromises();
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    wrapper.unmount();
  });

  it('LedgerView displays full-dataset server total & sum across pages and exports CSV without pagination params', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({
          items: [makeVoucher({ id: 'v-l-1', totalAmountCents: 10000 })],
          total: 35,
          totalAmountCents: 250000,
          page: 1,
          pageSize: 20,
          statusCounts: {
            draft: 0,
            pending_finance: 0,
            pending_boss: 0,
            approved: 35,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url.startsWith('/api/ledger/export')) {
        return new Response('\uFEFF单号\r\nFY-1\r\n', {
          status: 200,
          headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        });
      }
      return jsonResponse({}, 200);
    }) as typeof fetch;

    const wrapper = mount(LedgerView);
    await flushPromises();

    expect(wrapper.text()).toContain('35 笔单据');
    expect(wrapper.text()).toContain('¥2,500.00');
    expect(wrapper.get('[data-testid="pagination-bar"]').text()).toContain('共 35 条');

    await wrapper.get('[data-testid="export-csv-btn"]').trigger('click');
    await flushPromises();
    const exportUrl = requestedUrls.find((u) => u.startsWith('/api/ledger/export'));
    expect(exportUrl).toBeDefined();
    expect(exportUrl).not.toContain('page=');
    expect(exportUrl).not.toContain('pageSize=');

    wrapper.unmount();
  });

  it('DateTimePicker disables out-of-range dates/times, clamps time on max date, and closes on Escape', async () => {
    const onParentEsc = vi.fn();
    const wrapper = mount(DateTimePicker, {
      props: {
        modelValue: '2026-12-20T22:30',
        min: '2026-12-05T08:15',
        max: '2026-12-21T14:20',
        testId: 'dtp-test',
      },
      attrs: {
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Escape') onParentEsc();
        },
      },
    });

    await wrapper.get('[data-testid="dtp-test-toggle"]').trigger('click');
    await flushPromises();
    const popover = wrapper.get('[data-testid="dtp-test-popover"]');

    // Before min and after max days are disabled
    expect((popover.get('[data-date="2026-12-04"]').element as HTMLButtonElement).disabled).toBe(true);
    expect((popover.get('[data-date="2026-12-22"]').element as HTMLButtonElement).disabled).toBe(true);
    expect((popover.get('[data-date="2026-12-21"]').element as HTMLButtonElement).disabled).toBe(false);

    // Selecting max date clamps 22:30 -> 14:20 in draft without emitting until confirm
    await popover.get('[data-date="2026-12-21"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(popover.get('[data-testid="dtp-hour-prev"]').text()).toBe('13');
    expect(popover.get('[data-testid="dtp-hour-current"]').text()).toBe('14');
    expect(popover.get('[data-testid="dtp-hour-next"]').text()).toBe('00');
    expect(popover.get('[data-testid="dtp-minute-prev"]').text()).toBe('19');
    expect(popover.get('[data-testid="dtp-minute-current"]').text()).toBe('20');
    expect(popover.get('[data-testid="dtp-minute-next"]').text()).toBe('00');

    // Keyboard ArrowDown wraps hour 14 -> 00 cyclically in draft (still no emit)
    await popover.get('[data-testid="dtp-hour-wheel"]').trigger('keydown', { key: 'ArrowDown' });
    expect(popover.get('[data-testid="dtp-hour-current"]').text()).toBe('00');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();

    // Mouse wheel up wraps minute 20 -> 19 in draft (still no emit)
    await popover.get('[data-testid="dtp-minute-wheel"]').trigger('wheel', { deltaY: -24 });
    expect(popover.get('[data-testid="dtp-minute-current"]').text()).toBe('19');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();

    // Escape closes the popover without bubbling and discards uncommitted draft
    await popover.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('[data-testid="dtp-test-popover"]').exists()).toBe(false);
    expect(onParentEsc).not.toHaveBeenCalled();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();

    // Reopen, spin hour +1, and confirm -> emits once
    await wrapper.get('[data-testid="dtp-test-toggle"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="dtp-hour-next"]').trigger('click');
    await wrapper.get('[data-testid="dtp-confirm-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')).toEqual([['2026-12-20T23:30']]);

    // Clear stages clearing until confirm
    await wrapper.get('[data-testid="dtp-test-toggle"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="dtp-clear-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
    await wrapper.get('[data-testid="dtp-confirm-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['']);

    wrapper.unmount();
  });

  it('DatePicker enforces min/max across future years, picks a day and closes, supports today/clear and Escape', async () => {
    const onParentEsc = vi.fn();
    const wrapper = mount(DatePicker, {
      props: {
        modelValue: '2026-12-18',
        min: '2026-12-05',
        max: '2029-12-21',
        testId: 'dp-test',
        size: 'sm',
      },
      attrs: {
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Escape') onParentEsc();
        },
      },
    });

    await wrapper.get('[data-testid="dp-test-toggle"]').trigger('click');
    await flushPromises();
    const popover = wrapper.get('[data-testid="dp-test-popover"]');

    // Future year 2029 is selectable in year dropdown (for expected repay dates)
    const yearOptions = popover.get('[data-testid="dp-year-select"]').findAll('option').map((o) => o.text());
    expect(yearOptions).toContain('2029年');
    expect((popover.get('[data-date="2026-12-04"]').element as HTMLButtonElement).disabled).toBe(true);
    expect((popover.get('[data-date="2026-12-19"]').element as HTMLButtonElement).disabled).toBe(false);

    // Clicking a valid day emits value and closes popover immediately
    await popover.get('[data-date="2026-12-19"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2026-12-19']);
    expect(wrapper.find('[data-testid="dp-test-popover"]').exists()).toBe(false);

    // Escape closes without bubbling
    await wrapper.get('[data-testid="dp-test-toggle"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="dp-test-popover"]').trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('[data-testid="dp-test-popover"]').exists()).toBe(false);
    expect(onParentEsc).not.toHaveBeenCalled();

    // Clear resets value to empty string and closes
    await wrapper.get('[data-testid="dp-test-toggle"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="dp-clear-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['']);
    expect(wrapper.find('[data-testid="dp-test-popover"]').exists()).toBe(false);

    wrapper.unmount();
  });

  it('VoucherDrawer lets finance applicant withdraw, edit, or void own pending voucher while hiding for others', async () => {
    const auth = useAuthStore();
    const finUser = makeFinanceUser();
    auth.user.value = finUser;

    let ownVoucher = makeVoucher({
      id: 'v-fin-own-1',
      voucherNo: 'FY-20261221-088',
      applicantId: finUser.id,
      status: 'pending_finance',
      version: 2,
    });
    const otherVoucher = makeVoucher({
      id: 'v-other-1',
      voucherNo: 'FY-20261221-089',
      applicantId: 'u-someone-else',
      status: 'pending_finance',
      version: 2,
    });
    const calls: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push(`${method} ${url}`);
      if (url === '/api/vouchers/v-fin-own-1' && method === 'GET') {
        return jsonResponse({ voucher: ownVoucher });
      }
      if (url === '/api/vouchers/v-other-1' && method === 'GET') {
        return jsonResponse({ voucher: otherVoucher });
      }
      if (url === '/api/vouchers/v-fin-own-1/withdraw' && method === 'POST') {
        ownVoucher = { ...ownVoucher, status: 'draft', version: ownVoucher.version + 1 };
        return jsonResponse({ voucher: ownVoucher });
      }
      if (url === '/api/vouchers/v-fin-own-1/void' && method === 'POST') {
        ownVoucher = { ...ownVoucher, status: 'voided', version: ownVoucher.version + 1 };
        return jsonResponse({ voucher: ownVoucher });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/finance', component: { template: '<div />' } },
        { path: '/vouchers/:id/edit', component: { template: '<div />' } },
      ],
    });
    await router.push('/finance');
    await router.isReady();

    // Own pending voucher -> shows withdraw button, transitions to draft -> edit + void -> voided
    const ownWrap = mount(VoucherDrawer, {
      props: { open: true, voucherId: ownVoucher.id, initialVoucher: ownVoucher },
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(ownWrap.find('[data-testid="drawer-applicant-actions"]').exists()).toBe(true);
    expect(ownWrap.find('[data-testid="drawer-withdraw-btn"]').exists()).toBe(true);
    expect(ownWrap.find('[data-testid="drawer-edit-btn"]').exists()).toBe(false);

    await ownWrap.get('[data-testid="drawer-withdraw-btn"]').trigger('click');
    await flushPromises();
    expect(calls).toContain('POST /api/vouchers/v-fin-own-1/withdraw');
    expect(ownWrap.emitted('updated')?.length).toBeGreaterThanOrEqual(1);
    expect(ownWrap.find('[data-testid="drawer-withdraw-btn"]').exists()).toBe(false);
    expect(ownWrap.get('[data-testid="drawer-edit-btn"]').attributes('href')).toBe(
      '/vouchers/v-fin-own-1/edit',
    );
    expect(ownWrap.find('[data-testid="drawer-void-btn"]').exists()).toBe(true);

    await ownWrap.get('[data-testid="drawer-void-btn"]').trigger('click');
    await flushPromises();
    expect(calls).toContain('POST /api/vouchers/v-fin-own-1/void');
    expect(ownWrap.find('[data-testid="drawer-applicant-actions"]').exists()).toBe(false);
    ownWrap.unmount();

    // Someone else's voucher -> hides applicant actions card
    const otherWrap = mount(VoucherDrawer, {
      props: { open: true, voucherId: otherVoucher.id, initialVoucher: otherVoucher },
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(otherWrap.find('[data-testid="drawer-applicant-actions"]').exists()).toBe(false);
    otherWrap.unmount();
  });

  it('renders payroll metadata, breakdown summary, and headcount column inside VoucherDrawer', async () => {
    const payrollVoucher = makeVoucher({
      id: 'v-payroll-drawer-1',
      voucherNo: 'GZ-20261224-001',
      type: 'payroll',
      status: 'pending_finance',
      title: '2026年11月全员月度工资发放审批',
      totalAmountCents: 25900000,
      totalAmountUpper: '贰拾伍万玖仟元整',
      formData: {
        payrollMonth: '2026-11',
        headcount: 25,
        paymentMethod: 'bank_transfer',
        payDate: '2026-12-20',
        grossAmountCents: 28500000,
        socialSecurityCents: 2150000,
        taxCents: 450000,
        otherDeductionCents: 0,
        handlerName: '张敏',
        remark: '含11月绩效奖金',
      },
      items: [
        {
          id: 'item-pr-1',
          sortOrder: 0,
          category: '月度工资',
          description: '研发部工资',
          itemDate: '2026-11-30',
          quantity: 15,
          amountCents: 18000000,
        },
        {
          id: 'item-pr-2',
          sortOrder: 1,
          category: '月度工资',
          description: '综合部工资',
          itemDate: '2026-11-30',
          quantity: 10,
          amountCents: 7900000,
        },
      ],
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/vouchers/v-payroll-drawer-1') {
        return jsonResponse({ voucher: payrollVoucher });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/finance', component: { template: '<div />' } },
        { path: '/vouchers/:id/edit', component: { template: '<div />' } },
      ],
    });
    await router.push('/finance');
    await router.isReady();

    const wrapper = mount(VoucherDrawer, {
      props: { open: true, voucherId: payrollVoucher.id, initialVoucher: payrollVoucher },
      global: { plugins: [router] },
    });
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('工资发放审批单');
    expect(text).toContain('2026-11');
    expect(text).toContain('25 人');
    expect(text).toContain('银行代发');
    expect(text).toContain('2026-12-20');
    expect(text).toContain('应发合计');
    expect(text).toContain('285,000.00');
    expect(text).toContain('社保公积金代扣');
    expect(text).toContain('21,500.00');
    expect(text).toContain('个税代扣');
    expect(text).toContain('4,500.00');
    expect(text).toContain('薪资发放明细（2 项）');
    expect(text).toContain('部门/薪资项');
    expect(text).toContain('15 人');
    expect(text).toContain('10 人');
    wrapper.unmount();
  });

  it('renders performance_review and salary_adjustment in FinanceWorkbenchView, LedgerView, and VoucherDrawer', async () => {
    const auth = useAuthStore();
    auth.user.value = makeFinanceUser();
    auth.initialized.value = true;

    const perfVoucher = makeVoucher({
      id: 'v-perf-wb-1',
      voucherNo: 'JX-20261224-001',
      type: 'performance_review',
      status: 'pending_finance',
      title: '2026年Q4陈明绩效考核',
      totalAmountCents: 0,
      totalAmountUpper: '零元整',
      formData: {
        employeeName: '陈明',
        employeePosition: '高级工程师',
        cycleType: 'quarterly',
        reviewPeriod: '2026-Q4',
        totalScore: 92.4,
        grade: 'A',
        performanceCoefficient: 1.15,
        suggestedBonusCents: 500000,
        evaluatorName: '李总监',
        evaluationSummary: '整体优秀',
        handlerName: '张敏',
      },
      items: [
        {
          id: 'item-p-1',
          sortOrder: 0,
          category: '核心业绩',
          description: '完成年度版本',
          itemDate: '2026-12-24',
          quantity: 100,
          amountCents: 0,
          extra: { weightPct: 100, score: 92.4 },
        },
      ],
    });

    const salVoucher = makeVoucher({
      id: 'v-sal-wb-1',
      voucherNo: 'TX-20261224-001',
      type: 'salary_adjustment',
      status: 'pending_finance',
      title: '陈明晋升调薪审批',
      totalAmountCents: 0,
      totalAmountUpper: '零元整',
      formData: {
        employeeName: '陈明',
        employeePosition: '工程师',
        newPosition: '技术主管',
        adjustmentType: 'promotion',
        effectiveMonth: '2027-01',
        beforeMonthlyCents: 800000,
        afterMonthlyCents: 1200000,
        deltaMonthlyCents: 400000,
        adjustmentRatioPct: 50,
        adjustmentReason: '连续两季度A级',
        handlerName: '张敏',
      },
      items: [
        {
          id: 'item-s-1',
          sortOrder: 0,
          category: '基本工资',
          description: '晋升调档',
          itemDate: '2026-12-24',
          amountCents: 1200000,
          extra: { beforeCents: 800000, afterCents: 1200000, deltaCents: 400000 },
        },
      ],
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({
          items: [perfVoucher, salVoucher],
          total: 2,
          totalAmountCents: 0,
          statusCounts: {
            draft: 0,
            pending_finance: 2,
            pending_boss: 0,
            approved: 0,
            paid: 0,
            rejected: 0,
            voided: 0,
          },
        });
      }
      if (url === '/api/vouchers/v-perf-wb-1') return jsonResponse({ voucher: perfVoucher });
      if (url === '/api/vouchers/v-sal-wb-1') return jsonResponse({ voucher: salVoucher });
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/finance', component: { template: '<div />' } },
        { path: '/ledger', component: { template: '<div />' } },
        { path: '/vouchers/:id/edit', component: { template: '<div />' } },
      ],
    });
    await router.push('/finance');
    await router.isReady();

    // Workbench filter + non-expenditure cells + drawer inspection
    const wb = mount(FinanceWorkbenchView, { global: { plugins: [router] } });
    await flushPromises();
    const wbTypes = wb.get('#wb-filter-type').findAll('option').map((o) => o.element.value);
    expect(wbTypes).toContain('performance_review');
    expect(wbTypes).toContain('salary_adjustment');
    expect(wb.text()).toContain('A级 · 92.4分');
    expect(wb.text()).toContain('+¥4,000.00/月');
    expect(wb.text()).toContain('不计支出');

    await wb.get('[data-testid="voucher-row-v-perf-wb-1"]').trigger('click');
    await flushPromises();
    expect(wb.get('[data-testid="drawer-perf-summary"]').text()).toContain('A级 · 92.4分');
    expect(wb.text()).toContain('考核指标明细（1 项）');

    await wb.get('[data-testid="voucher-row-v-sal-wb-1"]').trigger('click');
    await flushPromises();
    expect(wb.get('[data-testid="drawer-sal-summary"]').text()).toContain('+¥4,000.00/月');
    expect(wb.text()).toContain('薪资构成调整明细（1 项）');
    wb.unmount();

    // Ledger filter + non-expenditure note
    const ledger = mount(LedgerView, { global: { plugins: [router] } });
    await flushPromises();
    const ledgerTypes = ledger.get('#ledger-type').findAll('option').map((o) => o.element.value);
    expect(ledgerTypes).toContain('performance_review');
    expect(ledgerTypes).toContain('salary_adjustment');
    expect(ledger.text()).toContain('汇总金额（仅支出）');
    expect(ledger.text()).toContain('绩效/调薪不计支出');
    ledger.unmount();
  });
});
