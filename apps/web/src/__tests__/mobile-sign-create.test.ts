import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import type { SystemSettingsDTO, UserDTO, VoucherDTO } from '@caiwutong/shared';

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

vi.mock('@capacitor/camera', () => ({
  Camera: {
    getPhoto: vi.fn(),
  },
  CameraResultType: { Base64: 'base64', Uri: 'uri', DataUrl: 'dataUrl' },
  CameraSource: { Prompt: 'PROMPT', Camera: 'CAMERA', Photos: 'PHOTOS' },
}));

import { resetApiStateForTest } from '../lib/api';
import { resetAuthStoreForTest, useAuthStore } from '../lib/auth-store';
import { compressInvoiceImage, isPdfFile } from '../lib/image-compress';
import { createAppRouter } from '../router';
import SignaturePad from '../components/SignaturePad.vue';
import VoucherCreateView from '../views/VoucherCreateView.vue';
import BossSignListView from '../views/BossSignListView.vue';
import VoucherDetailSignView from '../views/VoucherDetailSignView.vue';
import SettingsView from '../views/SettingsView.vue';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeUser(overrides: Partial<UserDTO> = {}): UserDTO {
  return {
    id: 'user-hr-1',
    username: 'hr',
    realName: '张敏',
    phone: '13800138000',
    wecomUserId: 'zhangmin',
    roles: ['hr'],
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeVoucher(overrides: Partial<VoucherDTO> = {}): VoucherDTO {
  return {
    id: 'v-100',
    voucherNo: 'FY-20261218-001',
    type: 'expense',
    templateVersion: '1.0',
    status: 'pending_boss',
    applicantId: 'user-hr-1',
    applicantName: '张敏',
    department: '综合部',
    title: '办公用品采购报销',
    occurredDate: '2026-12-18',
    totalAmountCents: 15850,
    totalAmountUpper: '壹佰伍拾捌元伍角整',
    formData: {
      actualClaimant: '张敏',
      remark: '打印纸采购',
    },
    financeReviewerId: 'user-fin-1',
    financeReviewerName: '李会计',
    financeReviewedAt: '2026-12-18T09:00:00.000Z',
    financeRemark: '发票合规',
    printCount: 0,
    version: 2,
    createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T09:00:00.000Z',
    items: [
      {
        id: 'item-1',
        sortOrder: 0,
        category: '办公费',
        description: 'A4 打印纸',
        itemDate: '2026-12-18',
        quantity: 5,
        amountCents: 15850,
      },
    ],
    attachments: [],
    approvalLogs: [],
    ...overrides,
  };
}

function makeSettings(overrides: Partial<SystemSettingsDTO> = {}): SystemSettingsDTO {
  return {
    companyName: '示例科技有限公司',
    defaultPaperSize: 'A4_PORTRAIT',
    allowSelfApproval: false,
    showReprintWatermarkByDefault: true,
    notifyChannel: 'mock',
    wecomCorpId: '',
    wecomAgentId: '',
    wecomSecretConfigured: false,
    wecomWebhookUrl: '',
    publicBaseUrl: 'http://127.0.0.1:5173',
    overdueRemindHours: 24,
    demoMode: true,
    ...overrides,
  };
}

function mock2dCanvasEnvironment(options?: { oversizeFirstBlob?: boolean }): {
  drawnSizes: Array<{ width: number; height: number; quality: number }>;
  whiteFillCalls: Array<{ fillStyle: string; width: number; height: number }>;
} {
  const drawnSizes: Array<{ width: number; height: number; quality: number }> = [];
  const whiteFillCalls: Array<{ fillStyle: string; width: number; height: number }> = [];
  let blobCount = 0;

  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  }

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const ctxObj = {
      clearRect: vi.fn(),
      fillRect: vi.fn((_x: number, _y: number, w: number, h: number) => {
        whiteFillCalls.push({ fillStyle: ctxObj.fillStyle, width: w, height: h });
      }),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      drawImage: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        // Simulate non-transparent ink pixels in center region
        const cx = Math.floor(w / 2);
        const cy = Math.floor(h / 2);
        const idx = (cy * w + cx) * 4;
        data[idx] = 15;
        data[idx + 1] = 23;
        data[idx + 2] = 42;
        data[idx + 3] = 255;
        return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData;
      },
      lineCap: 'round',
      lineJoin: 'round',
      lineWidth: 3,
      strokeStyle: '#0f172a',
      fillStyle: '#0f172a',
    };
    return ctxObj as unknown as CanvasRenderingContext2D;
  });

  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  });

  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    cb: BlobCallback,
    type?: string,
    quality?: number,
  ) {
    blobCount += 1;
    const q = typeof quality === 'number' ? quality : 0.82;
    drawnSizes.push({ width: this.width, height: this.height, quality: q });
    if (options?.oversizeFirstBlob && this.width >= 1800) {
      cb(new Blob([new Uint8Array(850 * 1024)], { type: type || 'image/jpeg' }));
      return;
    }
    cb(new Blob(['fake-jpeg-bytes'], { type: type || 'image/jpeg' }));
  });

  return { drawnSizes, whiteFillCalls };
}

describe('Task 9: Image compression, SignaturePad, VoucherCreateView, BossSignListView, VoucherDetailSignView, SettingsView', () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalCreateImageBitmap = globalThis.createImageBitmap;

  beforeEach(() => {
    capacitorState.native = false;
    capacitorState.prefs.clear();
    resetApiStateForTest();
    resetAuthStoreForTest();
    vi.restoreAllMocks();
    URL.createObjectURL = vi.fn(() => 'blob:mock-object-url');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.stubGlobal('fetch', originalFetch);
    if (originalCreateImageBitmap) {
      vi.stubGlobal('createImageBitmap', originalCreateImageBitmap);
    }
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('compresses large invoice images into full (<=1800px) and thumb (<=480px) JPEGs with white fill and detects PDFs', async () => {
    const { drawnSizes, whiteFillCalls } = mock2dCanvasEnvironment({ oversizeFirstBlob: true });
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({
        width: 3600,
        height: 2400,
        close: vi.fn(),
      })),
    );

    const imgFile = new File(['raw-image-bytes'], 'invoice.png', { type: 'image/png' });
    const pdfFile = new File(['%PDF-1.4'], 'e-invoice.pdf', { type: 'application/pdf' });

    expect(isPdfFile(pdfFile)).toBe(true);
    expect(isPdfFile(imgFile)).toBe(false);

    const { fullBlob, thumbBlob } = await compressInvoiceImage(imgFile);
    expect(fullBlob.type).toBe('image/jpeg');
    expect(thumbBlob.type).toBe('image/jpeg');
    expect(drawnSizes[0]).toEqual({ width: 1800, height: 1200, quality: 0.82 });
    // Downscale retry path (0.75 * 1800x1200 = 1350x900) + thumb (480x320)
    expect(drawnSizes.some((s) => s.width === 1350 && s.height === 900)).toBe(true);
    expect(drawnSizes[drawnSizes.length - 1]).toEqual({ width: 480, height: 320, quality: 0.72 });
    // White #ffffff fill before drawing on initial draw, downscale retry, and thumb
    expect(whiteFillCalls).toEqual([
      { fillStyle: '#ffffff', width: 1800, height: 1200 },
      { fillStyle: '#ffffff', width: 1350, height: 900 },
      { fillStyle: '#ffffff', width: 480, height: 320 },
    ]);
  });

  it('SignaturePad blocks empty confirm, allows stroke drawing, clear/rewrite, and emits trimmed PNG on confirm', async () => {
    mock2dCanvasEnvironment();

    const wrapper = mount(SignaturePad, {
      props: { open: true },
    });
    await flushPromises();

    const confirmBtn = wrapper.find('[data-testid="sig-confirm-btn"]');
    expect(confirmBtn.exists()).toBe(true);
    expect((confirmBtn.element as HTMLButtonElement).disabled).toBe(true);

    await confirmBtn.trigger('click');
    expect(wrapper.emitted('confirm')).toBeUndefined();

    const canvas = wrapper.find('canvas');
    expect(canvas.exists()).toBe(true);
    vi.spyOn(canvas.element, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    await canvas.trigger('pointerdown', { pointerId: 1, clientX: 40, clientY: 60, button: 0 });
    await canvas.trigger('pointermove', { pointerId: 1, clientX: 120, clientY: 90 });
    await canvas.trigger('pointerup', { pointerId: 1, clientX: 120, clientY: 90 });

    expect((confirmBtn.element as HTMLButtonElement).disabled).toBe(false);

    // Clear ("重写") resets empty guard
    await wrapper.find('[data-testid="sig-clear-btn"]').trigger('click');
    expect((confirmBtn.element as HTMLButtonElement).disabled).toBe(true);
    await confirmBtn.trigger('click');
    expect(wrapper.emitted('confirm')).toBeUndefined();

    // Draw again and confirm
    await canvas.trigger('pointerdown', { pointerId: 2, clientX: 30, clientY: 50, button: 0 });
    await canvas.trigger('pointermove', { pointerId: 2, clientX: 160, clientY: 110 });
    await canvas.trigger('pointerup', { pointerId: 2, clientX: 160, clientY: 110 });

    await confirmBtn.trigger('click');
    const emitted = wrapper.emitted('confirm');
    expect(emitted).toBeTruthy();
    expect(emitted?.[0]?.[0]).toMatch(/^data:image\/png;base64,/);
    expect(wrapper.find('[data-testid="sig-last-card"]').exists()).toBe(false);
  });

  it('SignaturePad supports applying and clearing the boss last signature', async () => {
    mock2dCanvasEnvironment();

    const wrapper = mount(SignaturePad, {
      props: {
        open: true,
        lastSignatureDataUrl: 'data:image/png;base64,TEST',
        lastSignatureHint: '上次签于 12-18 19:00 · FK-20261218-001',
      },
    });
    await flushPromises();

    const lastCard = wrapper.find('[data-testid="sig-last-card"]');
    const confirmBtn = wrapper.find('[data-testid="sig-confirm-btn"]');
    expect(lastCard.exists()).toBe(true);
    expect(lastCard.text()).toContain('上次签于 12-18 19:00 · FK-20261218-001');
    expect((confirmBtn.element as HTMLButtonElement).disabled).toBe(true);
    expect(wrapper.find('[data-testid="sig-last-preview"]').exists()).toBe(false);

    // Apply last signature
    const useLastBtn = wrapper.find('[data-testid="sig-use-last-btn"]');
    await useLastBtn.trigger('click');
    expect(wrapper.find('[data-testid="sig-last-preview"]').exists()).toBe(true);
    expect(useLastBtn.attributes('aria-pressed')).toBe('true');
    expect((confirmBtn.element as HTMLButtonElement).disabled).toBe(false);

    // Confirm emits the exact reused PNG Data URL
    await confirmBtn.trigger('click');
    expect(wrapper.emitted('confirm')?.[0]?.[0]).toBe('data:image/png;base64,TEST');

    // Clear ("重写") exits last-signature preview mode and disables confirm again
    await wrapper.find('[data-testid="sig-clear-btn"]').trigger('click');
    expect(wrapper.find('[data-testid="sig-last-preview"]').exists()).toBe(false);
    expect(useLastBtn.attributes('aria-pressed')).toBe('false');
    expect((confirmBtn.element as HTMLButtonElement).disabled).toBe(true);
  });

  it('VoucherCreateView switches 3 types, computes live Chinese uppercase, travel negative net refund, and submits with attachment duplicate warning', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    const paidLoan = makeVoucher({
      id: 'loan-paid-1',
      voucherNo: 'FK-20261210-001',
      type: 'payment',
      status: 'paid',
      title: '出差备用金借款',
      totalAmountCents: 50000,
      totalAmountUpper: '伍佰元整',
      formData: {
        paymentType: '员工借款',
        payeeName: '张敏',
        expectedRepayDate: '2026-12-30',
      },
    });
    const draftCreated = makeVoucher({
      id: 'v-new-1',
      voucherNo: 'CL-20261218-001',
      type: 'travel',
      status: 'draft',
      totalAmountCents: 32000,
      totalAmountUpper: '叁佰贰拾元整',
      version: 1,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.includes('type=payment') && url.includes('status=approved')) {
        return jsonResponse({ items: [paidLoan], total: 1, statusCounts: {} });
      }
      if (url.startsWith('/api/vouchers?mine=true')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url === '/api/vouchers' && method === 'POST') {
        return jsonResponse({ voucher: draftCreated }, 201);
      }
      if (url === '/api/vouchers/v-new-1/attachments' && method === 'POST') {
        return jsonResponse(
          {
            attachment: {
              id: 'att-pdf-1',
              voucherId: 'v-new-1',
              kind: 'invoice',
              originalName: 'train.pdf',
              mimeType: 'application/pdf',
              fileSize: 1024,
              fileHash: 'hash1',
              hasThumb: false,
              duplicateWarning: true,
              uploadedBy: hrUser.id,
              createdAt: '2026-12-18T10:00:00.000Z',
            },
            duplicateWarning: true,
          },
          201,
        );
      }
      if (url === '/api/vouchers/v-new-1/submit' && method === 'POST') {
        return jsonResponse({
          voucher: { ...draftCreated, status: 'pending_finance', version: 2 },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    // Default expense type renders actualClaimant
    expect(wrapper.find('[data-testid="field-actual-claimant"]').exists()).toBe(true);
    await wrapper.find('[data-testid="item-amount-0"]').setValue('158.50');
    await flushPromises();
    expect(wrapper.text()).toContain('壹佰伍拾捌元伍角整');

    // Switch to payment -> distinguishes 员工借款 vs 对公付款
    await wrapper.find('[data-testid="type-tab-payment"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="field-payment-type"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="field-expected-repay-date"]').exists()).toBe(true);
    await wrapper.find('[data-testid="field-payment-type"]').setValue('对公付款');
    await flushPromises();
    expect(wrapper.find('[data-testid="field-expected-repay-date"]').exists()).toBe(false);

    // Switch to travel -> renders actualTraveler, loan dropdown, and negative net calculation
    await wrapper.find('[data-testid="type-tab-travel"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="field-actual-traveler"]').exists()).toBe(true);
    const loanSelect = wrapper.find('[data-testid="field-related-loan"]');
    expect(loanSelect.text()).toContain('FK-20261210-001');
    await loanSelect.setValue('loan-paid-1');
    await wrapper.find('[data-testid="item-amount-0"]').setValue('320.00');
    await flushPromises();

    expect(wrapper.text()).toContain('应退回公司');
    expect(wrapper.text()).toContain('180.00');

    // Fill required fields + attach PDF + submit
    await wrapper.find('[data-testid="field-title"]').setValue('杭州客户拜访差旅');
    await wrapper.find('[data-testid="item-desc-0"]').setValue('高铁票');

    const pdf = new File(['%PDF-1.4'], 'train.pdf', { type: 'application/pdf' });
    const fileInput = wrapper.find('[data-testid="invoice-file-input"]');
    Object.defineProperty(fileInput.element, 'files', {
      value: [pdf],
      configurable: true,
    });
    await fileInput.trigger('change');
    await flushPromises();

    await wrapper.find('[data-testid="submit-voucher-btn"]').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('重复发票');
    // Form fields and uploadedAttachments are cleared after submission succeeds
    expect((wrapper.find('[data-testid="field-title"]').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('[data-testid="item-amount-0"]').element as HTMLInputElement).value).toBe('');
    expect(wrapper.text()).not.toContain('train.pdf');

    const postCalls = fetchMock.mock.calls.map(([u, init]) => [
      String(u),
      (init?.method ?? 'GET').toUpperCase(),
    ]);
    expect(postCalls).toContainEqual(['/api/vouchers', 'POST']);
    expect(postCalls).toContainEqual(['/api/vouchers/v-new-1/attachments', 'POST']);
    expect(postCalls).toContainEqual(['/api/vouchers/v-new-1/submit', 'POST']);
  });

  it('VoucherCreateView removes uploaded attachment #1 on partial failure and skips re-uploading #1 on retry', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    const draftCreated = makeVoucher({
      id: 'v-partial-1',
      voucherNo: 'FY-20261218-002',
      type: 'expense',
      status: 'draft',
      version: 1,
    });
    const uploadedFilenames: string[] = [];
    let failSecond = true;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.includes('type=payment')) return jsonResponse({ items: [], total: 0, statusCounts: {} });
      if (url.startsWith('/api/vouchers?mine=true')) return jsonResponse({ items: [], total: 0, statusCounts: {} });
      if (url === '/api/vouchers' && method === 'POST') return jsonResponse({ voucher: draftCreated }, 201);
      if (url === '/api/vouchers/v-partial-1' && method === 'PATCH') {
        return jsonResponse({ voucher: { ...draftCreated, version: 2 } }, 200);
      }
      if (url === '/api/vouchers/v-partial-1/attachments' && method === 'POST') {
        const fd = init?.body as FormData;
        const file = fd.get('file') as File;
        uploadedFilenames.push(file.name);
        if (file.name === 'second.pdf' && failSecond) {
          failSecond = false;
          return jsonResponse({ error: 'INTERNAL_ERROR', message: '第二个附件上传失败' }, 500);
        }
        return jsonResponse(
          {
            attachment: {
              id: `att-${uploadedFilenames.length}`,
              voucherId: 'v-partial-1',
              kind: 'invoice',
              originalName: file.name,
              mimeType: 'application/pdf',
              fileSize: 512,
              fileHash: `hash-${file.name}`,
              hasThumb: false,
              duplicateWarning: false,
              uploadedBy: hrUser.id,
              createdAt: '2026-12-18T10:00:00.000Z',
            },
            duplicateWarning: false,
          },
          201,
        );
      }
      if (url === '/api/vouchers/v-partial-1/submit' && method === 'POST') {
        return jsonResponse({ voucher: { ...draftCreated, status: 'pending_finance', version: 3 } });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    await wrapper.find('[data-testid="field-title"]').setValue('多附件报销测试');
    await wrapper.find('[data-testid="item-desc-0"]').setValue('快递费');
    await wrapper.find('[data-testid="item-amount-0"]').setValue('50.00');

    const pdf1 = new File(['%PDF-1.4'], 'first.pdf', { type: 'application/pdf' });
    const pdf2 = new File(['%PDF-1.4'], 'second.pdf', { type: 'application/pdf' });
    const fileInput = wrapper.find('[data-testid="invoice-file-input"]');
    Object.defineProperty(fileInput.element, 'files', {
      value: [pdf1, pdf2],
      configurable: true,
    });
    await fileInput.trigger('change');
    await flushPromises();

    // First attempt: first.pdf succeeds, second.pdf fails
    await wrapper.find('[data-testid="submit-voucher-btn"]').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('第二个附件上传失败');
    expect(wrapper.text()).toContain('first.pdf');
    expect(wrapper.text()).toContain('second.pdf');

    // Retry: only second.pdf is uploaded (first.pdf is NOT re-uploaded)
    await wrapper.find('[data-testid="submit-voucher-btn"]').trigger('click');
    await flushPromises();

    expect(uploadedFilenames).toEqual(['first.pdf', 'second.pdf', 'second.pdf']);
    expect(wrapper.text()).toContain('已提交财务审核');
  });

  it('BossSignListView lists pending vouchers and VoucherDetailSignView completes 3-step sign and reject validation', async () => {
    mock2dCanvasEnvironment();
    const bossUser = makeUser({ id: 'u-boss', username: 'boss', realName: '王总', roles: ['boss'] });
    const pendingVoucher = makeVoucher({
      id: 'v-boss-1',
      voucherNo: 'FY-20261218-009',
      status: 'pending_boss',
      totalAmountCents: 268000,
      totalAmountUpper: '贰仟陆佰捌拾元整',
      attachments: [
        {
          id: 'att-img-1',
          voucherId: 'v-boss-1',
          kind: 'invoice',
          originalName: 'hotel.jpg',
          mimeType: 'image/jpeg',
          fileSize: 102400,
          fileHash: 'h1',
          hasThumb: true,
          duplicateWarning: false,
          uploadedBy: 'user-hr-1',
          createdAt: '2026-12-18T08:00:00.000Z',
        },
      ],
    });

    const signedVoucher: VoucherDTO = {
      ...pendingVoucher,
      status: 'approved',
      version: 3,
      bossSignerId: bossUser.id,
      bossSignerName: bossUser.realName,
      bossSignedAt: '2026-12-18T11:00:00.000Z',
      hasBossSignature: true,
    };

    let bossSignAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') return jsonResponse({ authenticated: true, user: bossUser, canRefresh: true });
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.startsWith('/api/vouchers?status=pending_boss')) {
        return jsonResponse({
          items: [pendingVoucher],
          total: 1,
          statusCounts: { pending_boss: 1 },
        });
      }
      if (url === '/api/vouchers/v-boss-1' && method === 'GET') {
        return jsonResponse({ voucher: pendingVoucher });
      }
      if (url.startsWith('/api/attachments/att-img-1/file')) {
        return new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 });
      }
      if (url === '/api/vouchers/v-boss-1/signature') {
        return new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 });
      }
      if (url === '/api/me/last-signature') {
        return jsonResponse({ lastSignature: null });
      }
      if (url === '/api/vouchers/v-boss-1/boss-sign' && method === 'POST') {
        bossSignAttempts += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.action === 'reject') {
          return jsonResponse({
            voucher: { ...pendingVoucher, status: 'rejected', bossRemark: body.comment, version: 3 },
          });
        }
        if (bossSignAttempts === 1) {
          return jsonResponse({ error: 'CONFLICT', message: '单据版本冲突，请刷新后重试' }, 409);
        }
        return jsonResponse({ voucher: signedVoucher });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/boss/pending');
    await router.isReady();

    const listWrapper = mount(BossSignListView, {
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(listWrapper.text()).toContain('2,680.00');
    expect(listWrapper.text()).toContain('FY-20261218-009');

    // Deep-link push route to detail
    await router.push('/vouchers/v-boss-1?from=push');
    await flushPromises();

    const detailWrapper = mount(VoucherDetailSignView, {
      global: { plugins: [router] },
    });
    await flushPromises();
    expect(detailWrapper.text()).toContain('贰仟陆佰捌拾元整');
    expect(detailWrapper.text()).toContain('发票合规');

    // Reject without comment is blocked client-side
    await detailWrapper.find('[data-testid="boss-reject-toggle-btn"]').trigger('click');
    await detailWrapper.find('[data-testid="boss-reject-confirm-btn"]').trigger('click');
    await flushPromises();
    expect(detailWrapper.text()).toContain('驳回原因');
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('/boss-sign')),
    ).toBe(false);

    // Open signature pad, draw, and confirm
    await detailWrapper.find('[data-testid="boss-open-sign-btn"]').trigger('click');
    await flushPromises();
    const canvas = detailWrapper.find('canvas');
    vi.spyOn(canvas.element, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    await canvas.trigger('pointerdown', { pointerId: 3, clientX: 20, clientY: 20, button: 0 });
    await canvas.trigger('pointermove', { pointerId: 3, clientX: 140, clientY: 80 });
    await canvas.trigger('pointerup', { pointerId: 3, clientX: 140, clientY: 80 });

    // First sign attempt returns 409: error must render inside the open SignaturePad dialog
    await detailWrapper.find('[data-testid="sig-confirm-btn"]').trigger('click');
    await flushPromises();
    const sigAlert = detailWrapper.find('[data-testid="sig-error-alert"]');
    expect(sigAlert.exists()).toBe(true);
    expect(sigAlert.text()).toContain('单据版本冲突');
    expect(detailWrapper.find('dialog').attributes('open')).toBeDefined();

    // Retry sign attempt succeeds and closes dialog
    await detailWrapper.find('[data-testid="sig-confirm-btn"]').trigger('click');
    await flushPromises();

    const signCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/boss-sign'));
    expect(signCall).toBeTruthy();
    const payload = JSON.parse(String(signCall?.[1]?.body || '{}'));
    expect(payload.action).toBe('sign');
    expect(payload.signatureDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(detailWrapper.text()).toContain('已批准归档');
  });

  it('SettingsView manages users, token revocation, system/push settings, WW_verify upload, and APK info', async () => {
    const adminUser = makeUser({
      id: 'u-admin',
      username: 'admin',
      realName: '系统管理员',
      roles: ['admin'],
    });
    const hrUser = makeUser({ id: 'u-hr', username: 'hr', realName: '张敏', roles: ['hr'] });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') return jsonResponse({ authenticated: true, user: adminUser, canRefresh: true });
      if (url === '/api/settings' && method === 'GET') return jsonResponse(makeSettings());
      if (url === '/api/settings' && method === 'PUT') {
        const body = JSON.parse(String(init?.body || '{}'));
        return jsonResponse(makeSettings(body));
      }
      if (url === '/api/users' && method === 'GET') {
        return jsonResponse({ users: [adminUser, hrUser] });
      }
      if (url === '/api/users' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        return jsonResponse(
          {
            user: makeUser({
              id: 'u-new',
              username: body.username,
              realName: body.realName,
              roles: body.roles,
            }),
          },
          201,
        );
      }
      if (url === '/api/users/u-hr/revoke-tokens' && method === 'POST') {
        return jsonResponse({ ok: true, revokedCount: 2 });
      }
      if (url === '/api/settings/verify-file' && method === 'POST') {
        return jsonResponse({ ok: true, filename: 'WW_verify_abc123.txt', path: '/WW_verify_abc123.txt', sizeBytes: 16 });
      }
      if (url === '/api/app/version') {
        return jsonResponse({
          version: '1.0.0',
          hasApk: true,
          filename: 'caiwutong-latest.apk',
          downloadUrl: '/api/app/download',
          sizeBytes: 1234567,
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/settings');
    await router.isReady();

    const wrapper = mount(SettingsView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    // Users list & revoke tokens
    expect(wrapper.text()).toContain('张敏');
    await wrapper.find('[data-testid="revoke-tokens-u-hr"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('2');

    // Switch to System & Print tab and update companyName
    await wrapper.find('[data-testid="settings-tab-system"]').trigger('click');
    await flushPromises();
    await wrapper.find('[data-testid="setting-company-name"]').setValue('华东精密制造有限公司');
    await wrapper.find('[data-testid="save-system-settings-btn"]').trigger('click');
    await flushPromises();

    const putCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === '/api/settings' && (init?.method ?? 'GET').toUpperCase() === 'PUT',
    );
    expect(putCall).toBeTruthy();
    expect(JSON.parse(String(putCall?.[1]?.body || '{}')).companyName).toBe('华东精密制造有限公司');

    // Switch to Push & Verify tab and upload WW_verify_*.txt
    await wrapper.find('[data-testid="settings-tab-notify"]').trigger('click');
    await flushPromises();
    await wrapper.find('[data-testid="verify-filename-input"]').setValue('WW_verify_abc123.txt');
    await wrapper.find('[data-testid="verify-content-input"]').setValue('verify-token-xyz');
    await wrapper.find('[data-testid="upload-verify-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('/WW_verify_abc123.txt');
  });

  it('VoucherCreateView binds travelReason, travelRemark, and paymentRemark fields into submitted formData', async () => {
    const hrUser = makeUser({ id: 'u-hr', username: 'hr', realName: '张敏', roles: ['hr'] });
    const submittedPayloads: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.includes('type=payment') && url.includes('status=approved')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url.startsWith('/api/vouchers?mine=true')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url === '/api/vouchers' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        submittedPayloads.push(body);
        return jsonResponse(
          {
            voucher: makeVoucher({
              id: `v-new-${submittedPayloads.length}`,
              voucherNo: `CL-20261219-00${submittedPayloads.length}`,
              type: body.type as VoucherDTO['type'],
              status: 'draft',
              version: 1,
            }),
          },
          201,
        );
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    // Travel voucher fields
    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');
    await wrapper.get('[data-testid="field-title"]').setValue('杭州项目拜访');
    await wrapper.get('[data-testid="field-travel-reason"]').setValue('年度续约现场谈判');
    await wrapper.get('[data-testid="field-travel-remark"]').setValue('含往返高铁退改签凭据');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('高铁往返');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('520.00');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();

    expect(submittedPayloads[0]?.formData).toMatchObject({
      reason: '年度续约现场谈判',
      remark: '含往返高铁退改签凭据',
    });

    // Reset to blank payment voucher
    const cancelEditBtn = wrapper.find('[data-testid="cancel-edit-btn"]');
    if (cancelEditBtn.exists()) {
      await cancelEditBtn.trigger('click');
    }
    await wrapper.get('[data-testid="type-tab-payment"]').trigger('click');
    await wrapper.get('[data-testid="field-title"]').setValue('季度宽带续费');
    await wrapper.get('[data-testid="field-payment-type"]').setValue('对公付款');
    await wrapper.get('[data-testid="field-payee-name"]').setValue('中国电信某分公司');
    await wrapper.get('[data-testid="field-bank-name"]').setValue('招商银行高新支行');
    await wrapper.get('[data-testid="field-bank-account"]').setValue('6222 0210 0111 1234');
    await wrapper.get('[data-testid="field-payment-remark"]').setValue('对公专票随单寄送');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('宽带服务费');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('1200.00');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();

    expect(submittedPayloads[1]?.formData).toMatchObject({
      remark: '对公专票随单寄送',
      bankAccount: '6222021001111234',
    });
  });

  it('VoucherCreateView enforces min/max date bounds and blocks invalid dates before POST', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    const postUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      }
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url === '/api/vouchers' && method === 'POST') {
        postUrls.push(url);
        return jsonResponse(
          {
            voucher: makeVoucher({
              id: 'v-loan-ok',
              voucherNo: 'FK-20261219-001',
              type: 'payment',
              status: 'draft',
            }),
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const { getMaxRepayDateString, getTodayDateString } = await import('@caiwutong/shared');
    const today = getTodayDateString();
    const maxRepay = getMaxRepayDateString();

    const occurredInput = wrapper.get('[data-testid="field-occurred-date"]');
    const itemDateInput = wrapper.get('[data-testid="item-date-0"]');
    expect(occurredInput.attributes('min')).toBe('2018-01-01');
    expect(occurredInput.attributes('max')).toBe(today);
    expect(itemDateInput.attributes('min')).toBe('2018-01-01');
    expect(itemDateInput.attributes('max')).toBe(today);

    // Fill basic required fields
    await wrapper.get('[data-testid="field-title"]').setValue('日期校验单据');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('费用明细');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('100.00');

    const setDateBypassingClamp = async (
      input: ReturnType<typeof wrapper.get>,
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

    // Before 2018
    await setDateBypassingClamp(occurredInput, '2017-12-31');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('2018-01-01');
    expect(postUrls).toHaveLength(0);

    // Future occurredDate
    await setDateBypassingClamp(occurredInput, '2099-01-01');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('不能晚于今天');
    expect(postUrls).toHaveLength(0);

    // Restore valid occurredDate, test travel startDate > endDate
    await setDateBypassingClamp(occurredInput, today);
    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');
    const startInput = wrapper.get('[data-testid="field-travel-start-date"]');
    const endInput = wrapper.get('[data-testid="field-travel-end-date"]');
    expect(startInput.attributes('min')).toBe('2018-01-01');
    expect(endInput.attributes('max')).toBe(today);

    await setDateBypassingClamp(startInput, '2026-12-15');
    await setDateBypassingClamp(endInput, '2026-12-10');
    expect(startInput.attributes('max')).toBe('2026-12-10');
    expect(endInput.attributes('min')).toBe('2026-12-15');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('出发日期不能晚于返回日期');
    expect(postUrls).toHaveLength(0);

    // Switch to loan payment: test repayDate bounds (use cash so bank info is optional)
    await wrapper.get('[data-testid="type-tab-payment"]').trigger('click');
    await wrapper.get('[data-testid="field-payment-type"]').setValue('员工借款');
    await wrapper.get('[data-testid="field-payment-method"]').setValue('cash');
    const repayInput = wrapper.get('[data-testid="field-expected-repay-date"]');
    expect(repayInput.attributes('min')).toBe(today);
    expect(repayInput.attributes('max')).toBe(maxRepay);

    // Repay date before occurredDate
    await setDateBypassingClamp(occurredInput, '2026-12-15');
    await setDateBypassingClamp(repayInput, '2026-12-10');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('不能早于发生日期');
    expect(postUrls).toHaveLength(0);

    // Repay date more than 3 years ahead
    await setDateBypassingClamp(repayInput, '2099-01-01');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain(maxRepay);
    expect(postUrls).toHaveLength(0);

    // Valid future repay date submits POST
    await setDateBypassingClamp(repayInput, maxRepay);
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(postUrls).toHaveLength(1);
  });

  it('VoucherCreateView renders preset department select options and preserves legacy department when editing', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    const legacyVoucher = makeVoucher({
      id: 'v-legacy-dept',
      department: '市场部',
      status: 'draft',
    });
    const savedBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      }
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url === '/api/vouchers/v-legacy-dept' && method === 'GET') {
        return jsonResponse({ voucher: legacyVoucher });
      }
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url === '/api/vouchers' && method === 'POST') {
        savedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return jsonResponse(
          { voucher: makeVoucher({ id: 'v-new-dept', department: '研发部', status: 'draft' }) },
          201,
        );
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const deptSelect = wrapper.get('[data-testid="field-department"]');
    expect(deptSelect.element.tagName).toBe('SELECT');
    expect((deptSelect.element as HTMLSelectElement).value).toBe('综合部');
    expect(deptSelect.findAll('option').map((o) => o.text())).toEqual([
      '综合部',
      '行政部',
      '财务部',
      '研发部',
    ]);

    await deptSelect.setValue('研发部');
    await wrapper.get('[data-testid="field-title"]').setValue('部门下拉测试');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('测试明细');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('88.00');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(savedBodies[0]?.department).toBe('研发部');

    // Editing a legacy voucher whose department is outside presets keeps the legacy value selectable
    await router.push('/vouchers/new?edit=v-legacy-dept');
    await flushPromises();
    const editDeptSelect = wrapper.get('[data-testid="field-department"]');
    expect((editDeptSelect.element as HTMLSelectElement).value).toBe('市场部');
    expect(editDeptSelect.findAll('option').map((o) => o.text())).toEqual([
      '市场部',
      '综合部',
      '行政部',
      '财务部',
      '研发部',
    ]);
  });

  it('VoucherCreateView sanitizes non-negative yuan inputs, formats on blur, and validates travel days', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    const postUrls: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      }
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url === '/api/vouchers' && method === 'POST') {
        postUrls.push(url);
        return jsonResponse({ voucher: makeVoucher({ id: 'v-money-ok', status: 'draft' }) }, 201);
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const amountInput = wrapper.get('[data-testid="item-amount-0"]');
    const minusEvent = new KeyboardEvent('keydown', { key: '-', cancelable: true });
    amountInput.element.dispatchEvent(minusEvent);
    expect(minusEvent.defaultPrevented).toBe(true);

    const expEvent = new KeyboardEvent('keydown', { key: 'e', cancelable: true });
    amountInput.element.dispatchEvent(expEvent);
    expect(expEvent.defaultPrevented).toBe(true);

    // Pasting formatted currency cleans symbols and truncates beyond 2 decimals
    (amountInput.element as HTMLInputElement).value = '¥1,280.567';
    await amountInput.trigger('input');
    expect((amountInput.element as HTMLInputElement).value).toBe('1280.56');

    // Blur formats integer amount to 2 decimals
    (amountInput.element as HTMLInputElement).value = '12';
    await amountInput.trigger('input');
    await amountInput.trigger('blur');
    expect((amountInput.element as HTMLInputElement).value).toBe('12.00');

    // Zero item amount is blocked with clear Chinese message
    await wrapper.get('[data-testid="field-title"]').setValue('金额输入校验测试');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('办公用品');
    (amountInput.element as HTMLInputElement).value = '0';
    await amountInput.trigger('input');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('第 1 条明细金额必须大于 0');
    expect(postUrls).toHaveLength(0);

    // Restore valid amount and switch to travel tab
    (amountInput.element as HTMLInputElement).value = '200';
    await amountInput.trigger('input');
    await amountInput.trigger('blur');
    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');

    const preInput = wrapper.get('[data-testid="field-pre-borrowed"]');
    (preInput.element as HTMLInputElement).value = '';
    await preInput.trigger('input');
    await preInput.trigger('blur');
    expect((preInput.element as HTMLInputElement).value).toBe('0.00');

    // Out-of-range travel days rejected before POST
    const daysInput = wrapper.get('[data-testid="field-travel-days"]');
    await daysInput.setValue('400');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('出差天数必须为 0.5 的倍数（0.5～365 天）');
    expect(postUrls).toHaveLength(0);

    // Non-half-day step rejected before POST
    await daysInput.setValue('1.3');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('0.5 的倍数');
    expect(postUrls).toHaveLength(0);

    // Changing travel dates auto-calculates inclusive days
    const startInput = wrapper.get('[data-testid="field-travel-start-date"]');
    const endInput = wrapper.get('[data-testid="field-travel-end-date"]');
    await startInput.setValue('2026-12-10');
    await endInput.setValue('2026-12-12');
    expect((daysInput.element as HTMLInputElement).value).toBe('3');

    await daysInput.setValue('2.5');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(postUrls).toHaveLength(1);
  });

  it('VoucherCreateView and SettingsView enforce payment required fields, bank account, phone, overdue hours, and channel checks', async () => {
    const adminUser = makeUser({ id: 'u-admin', username: 'admin', realName: '系统管理员', roles: ['admin', 'hr'] });
    const postUrls: string[] = [];
    const putUrls: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') return jsonResponse({ authenticated: true, user: adminUser, canRefresh: true });
      if (url === '/api/settings' && method === 'GET') return jsonResponse(makeSettings());
      if (url === '/api/settings' && method === 'PUT') {
        putUrls.push(url);
        return jsonResponse(makeSettings(JSON.parse(String(init?.body || '{}'))));
      }
      if (url === '/api/users' && method === 'GET') return jsonResponse({ users: [adminUser] });
      if (url === '/api/users' && method === 'POST') {
        postUrls.push(url);
        return jsonResponse({ user: adminUser }, 201);
      }
      if (url === '/api/app/version') {
        return jsonResponse({ version: '1.0.0', hasApk: false, filename: null, downloadUrl: null, sizeBytes: null });
      }
      if (url.startsWith('/api/vouchers?')) return jsonResponse({ items: [], total: 0, statusCounts: {} });
      if (url === '/api/vouchers' && method === 'POST') {
        postUrls.push(url);
        return jsonResponse({ voucher: makeVoucher({ id: 'v-ok', type: 'payment', status: 'draft' }) }, 201);
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    // VoucherCreateView checks
    const createWrap = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();
    await createWrap.get('[data-testid="type-tab-payment"]').trigger('click');
    await createWrap.get('[data-testid="field-payment-type"]').setValue('对公付款');
    await createWrap.get('[data-testid="field-title"]').setValue('服务器采购款');
    await createWrap.get('[data-testid="item-desc-0"]').setValue('采购');
    await createWrap.get('[data-testid="item-amount-0"]').setValue('5000.00');

    await createWrap.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(createWrap.text()).toContain('必须填写收款人/单位名称');
    expect(postUrls).toHaveLength(0);

    await createWrap.get('[data-testid="field-payee-name"]').setValue('星辰设备有限公司');
    await createWrap.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(createWrap.text()).toContain('必须填写开户银行');
    expect(postUrls).toHaveLength(0);

    await createWrap.get('[data-testid="field-bank-name"]').setValue('招商银行');
    const bankInput = createWrap.get('[data-testid="field-bank-account"]');
    (bankInput.element as HTMLInputElement).value = '6222-abc 021';
    await bankInput.trigger('input');
    expect((bankInput.element as HTMLInputElement).value).toBe('6222 021');

    await createWrap.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(createWrap.text()).toContain('8–30 位纯数字');
    expect(postUrls).toHaveLength(0);
    createWrap.unmount();

    // SettingsView checks
    await router.push('/settings');
    await flushPromises();
    const setWrap = mount(SettingsView, { global: { plugins: [router] } });
    await flushPromises();

    // Invalid username / phone blocked
    await setWrap.get('[data-testid="open-new-user-btn"]').trigger('click');
    await setWrap.get('[data-testid="user-username-input"]').setValue('a');
    await setWrap.get('[data-testid="user-realname-input"]').setValue('李四');
    await setWrap.get('[data-testid="user-password-input"]').setValue('password123');
    await setWrap.get('[data-testid="save-user-btn"]').trigger('click');
    await flushPromises();
    expect(setWrap.text()).toContain('2–64 位');
    expect(postUrls).toHaveLength(0);

    await setWrap.get('[data-testid="user-username-input"]').setValue('lisi_hr');
    const phoneInput = setWrap.get('[data-testid="user-phone-input"]');
    (phoneInput.element as HTMLInputElement).value = '12345abc';
    await phoneInput.trigger('input');
    expect((phoneInput.element as HTMLInputElement).value).toBe('12345');
    await setWrap.get('[data-testid="save-user-btn"]').trigger('click');
    await flushPromises();
    expect(setWrap.text()).toContain('11 位中国大陆手机号码');
    expect(postUrls).toHaveLength(0);

    // Company name empty & overdue hours invalid blocked (no silent fallback to 0)
    await setWrap.get('[data-testid="settings-tab-system"]').trigger('click');
    await setWrap.get('[data-testid="setting-company-name"]').setValue('   ');
    await setWrap.get('[data-testid="save-system-settings-btn"]').trigger('click');
    await flushPromises();
    expect(setWrap.text()).toContain('公司抬头不能为空');
    expect(putUrls).toHaveLength(0);

    await setWrap.get('[data-testid="setting-company-name"]').setValue('星辰科技');
    await setWrap.get('[data-testid="settings-tab-notify"]').trigger('click');
    const overdueInput = setWrap.get('[data-testid="setting-overdue-hours"]');
    (overdueInput.element as HTMLInputElement).value = '999';
    await overdueInput.trigger('input');
    await setWrap.get('[data-testid="save-notify-settings-btn"]').trigger('click');
    await flushPromises();
    expect(setWrap.text()).toContain('0 到 720 之间的整数');
    expect(putUrls).toHaveLength(0);

    (overdueInput.element as HTMLInputElement).value = '24';
    await overdueInput.trigger('input');
    await setWrap.get('[data-testid="setting-notify-channel"]').setValue('wecom');
    await setWrap.get('[data-testid="save-notify-settings-btn"]').trigger('click');
    await flushPromises();
    expect(setWrap.text()).toContain('CorpID、AgentId 和 Secret 均不能为空');
    expect(putUrls).toHaveLength(0);

    // Invalid WW_verify filename blocked
    await setWrap.get('[data-testid="verify-filename-input"]').setValue('evil.txt');
    await setWrap.get('[data-testid="verify-content-input"]').setValue('abc');
    await setWrap.get('[data-testid="upload-verify-btn"]').trigger('click');
    await flushPromises();
    expect(setWrap.text()).toContain('WW_verify_');
    setWrap.unmount();
  });

  it('navigates rejected vouchers to dedicated /vouchers/:id/edit page and shows detail edit entry for HR applicant', async () => {
    const hrUser = makeUser({ id: 'u-hr-edit', username: 'hr', realName: '张敏', roles: ['hr'] });
    const rejectedVoucher = makeVoucher({
      id: 'v-rej-1',
      voucherNo: 'FY-20261219-002',
      applicantId: hrUser.id,
      department: '综合部',
      title: '测试驳回重提',
      status: 'rejected',
      version: 3,
      financeRemark: '发票没上传',
      totalAmountCents: 38045,
      items: [
        {
          id: 'item-rej-1',
          category: '办公费',
          description: '打印纸采购',
          itemDate: '2026-12-19',
          quantity: 1,
          amountCents: 38045,
        },
      ],
    });

    const apiCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      apiCalls.push(`${method} ${url}`);
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      }
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({ items: [rejectedVoucher], total: 1, statusCounts: { rejected: 1 } });
      }
      if (url === '/api/vouchers/v-rej-1' && method === 'GET') {
        return jsonResponse({ voucher: rejectedVoucher });
      }
      if (url === '/api/vouchers/v-rej-1' && method === 'PATCH') {
        return jsonResponse({ voucher: { ...rejectedVoucher, version: 4 } });
      }
      if (url === '/api/vouchers/v-rej-1/submit' && method === 'POST') {
        return jsonResponse({
          voucher: { ...rejectedVoucher, status: 'pending_finance', version: 5 },
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    // 1. Form view hides records panel; clicking the peer 我的单据记录 tab shows rejected item RouterLink
    const createWrap = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();
    expect(createWrap.find('[data-testid="my-vouchers-panel"]').exists()).toBe(false);
    expect(createWrap.get('[data-testid="records-tab-count"]').text()).toBe('1');
    await createWrap.get('[data-testid="type-tab-records"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query.tab).toBe('records');
    expect(createWrap.find('[data-testid="my-vouchers-panel"]').exists()).toBe(true);
    expect(createWrap.find('[data-testid="submit-voucher-btn"]').exists()).toBe(false);
    const editLink = createWrap.get('[data-testid="my-voucher-edit-v-rej-1"]');
    expect(editLink.element.tagName).toBe('A');
    expect(editLink.attributes('href')).toBe('/vouchers/v-rej-1/edit');

    // 2. Navigating to /vouchers/v-rej-1/edit shows reject banner, hides records panel, and disables records tab
    await router.push('/vouchers/v-rej-1/edit');
    await flushPromises();

    const rejectBanner = createWrap.get('[data-testid="editing-reject-banner"]');
    expect(rejectBanner.text()).toContain('发票没上传');
    expect(createWrap.find('[data-testid="my-vouchers-panel"]').exists()).toBe(false);
    expect((createWrap.get('[data-testid="type-tab-records"]').element as HTMLButtonElement).disabled).toBe(true);
    expect(createWrap.get('[data-testid="submit-voucher-btn"]').text()).toContain('保存并重新提交');

    await createWrap.get('[data-testid="submit-voucher-btn"]').trigger('click');
    await flushPromises();
    expect(apiCalls).toContain('PATCH /api/vouchers/v-rej-1');
    expect(apiCalls).toContain('POST /api/vouchers/v-rej-1/submit');
    expect(router.currentRoute.value.path).toBe('/vouchers/new');
    createWrap.unmount();

    // 3. HR applicant opening detail page sees "去修改并重提" pointing to /vouchers/v-rej-1/edit
    await router.push('/vouchers/v-rej-1');
    await flushPromises();
    const detailWrap = mount(VoucherDetailSignView, { global: { plugins: [router] } });
    await flushPromises();
    const detailEditBtn = detailWrap.get('[data-testid="detail-edit-voucher-btn"]');
    expect(detailEditBtn.text()).toContain('去修改并重提');
    expect(detailEditBtn.attributes('href')).toBe('/vouchers/v-rej-1/edit');
    detailWrap.unmount();
  });

  it('supports corporate_transfer and payroll tabs on VoucherCreateView with isolated fields and edit hydration', async () => {
    const hrUser = makeUser(['hr'], { id: 'u-hr', realName: '张敏' });
    const postedPayloads: Array<Record<string, unknown>> = [];
    const existingPayrollVoucher = makeVoucher({
      id: 'v-payroll-edit-1',
      voucherNo: 'GZ-20261221-001',
      type: 'payroll',
      status: 'draft',
      applicantId: 'u-hr',
      applicantName: '张敏',
      department: '综合部',
      title: '2026年11月全员月度工资发放审批',
      occurredDate: '2026-11-30',
      totalAmountCents: 25900000,
      totalAmountUpper: '贰拾伍万玖仟元整',
      formData: {
        payrollMonth: '2026-11',
        headcount: 25,
        paymentMethod: 'online_banking',
        payDate: '2026-12-20',
        grossAmountCents: 28500000,
        socialSecurityCents: 2150000,
        taxCents: 450000,
        otherDeductionCents: 0,
        handlerName: '张敏',
        remark: '含11月绩效',
      },
      items: [
        {
          id: 'item-payroll-1',
          category: '月度工资',
          description: '全员工资实发',
          itemDate: '2026-11-30',
          quantity: 25,
          amountCents: 25900000,
        },
      ],
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
      }
      if (url === '/api/settings') return jsonResponse(makeSettings());
      if (url.startsWith('/api/vouchers?')) {
        return jsonResponse({ items: [], total: 0, statusCounts: {} });
      }
      if (url === '/api/vouchers' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        postedPayloads.push(body);
        return jsonResponse(
          {
            voucher: makeVoucher({
              id: `v-new-${postedPayloads.length}`,
              voucherNo: body['type'] === 'corporate_transfer' ? 'DG-20261221-001' : 'GZ-20261221-002',
              type: body['type'] as VoucherDTO['type'],
              status: 'draft',
              title: String(body['title'] ?? ''),
              formData: (body['formData'] as Record<string, unknown>) ?? {},
            }),
          },
          201,
        );
      }
      if (url === '/api/vouchers/v-payroll-edit-1' && method === 'GET') {
        return jsonResponse({ voucher: existingPayrollVoucher });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();

    // 1. All 5 voucher type tabs + peer 我的单据记录 tab are rendered
    for (const t of ['expense', 'travel', 'payment', 'corporate_transfer', 'payroll', 'records']) {
      expect(wrapper.find(`[data-testid="type-tab-${t}"]`).exists()).toBe(true);
    }
    expect(wrapper.get('[data-testid="type-tab-payroll"]').text()).toBe('工资单');

    // 2. Corporate transfer tab validates required bank fields and submits normalized bankAccount
    await wrapper.get('[data-testid="type-tab-corporate_transfer"]').trigger('click');
    expect(wrapper.find('[data-testid="field-payment-type"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="field-transfer-payee"]').exists()).toBe(true);

    await wrapper.get('[data-testid="field-title"]').setValue('供应商货款结算');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('首批货款');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('8800.00');

    // Missing payee rejected client-side
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('对公转账单据必须填写收款单位全称');
    expect(postedPayloads).toHaveLength(0);

    await wrapper.get('[data-testid="field-transfer-payee"]').setValue('华星实业有限公司');
    await wrapper.get('[data-testid="field-transfer-bank-name"]').setValue('招商银行高新支行');
    await wrapper.get('[data-testid="field-transfer-bank-account"]').setValue('7559 0123 4567 890');
    await wrapper.get('[data-testid="field-transfer-contract-no"]').setValue('HT-2026-099');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();

    expect(postedPayloads).toHaveLength(1);
    expect(postedPayloads[0]).toMatchObject({
      type: 'corporate_transfer',
      formData: {
        payeeName: '华星实业有限公司',
        bankName: '招商银行高新支行',
        bankAccount: '755901234567890',
        paymentMethod: 'bank_transfer',
        contractNo: 'HT-2026-099',
      },
    });

    // 3. Payroll tab isolates fields, validates headcount, reconciles live, and submits type: 'payroll'
    await wrapper.get('[data-testid="cancel-edit-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="my-vouchers-panel"]').exists()).toBe(true);
    await wrapper.get('[data-testid="type-tab-payroll"]').trigger('click');
    expect(wrapper.find('[data-testid="my-vouchers-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="payroll-scope-hint"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="field-actual-claimant"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="field-actual-traveler"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="field-payment-type"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="field-transfer-payee"]').exists()).toBe(false);

    await wrapper.get('[data-testid="field-title"]').setValue('2026年11月全员月度工资发放审批');
    await wrapper.get('[data-testid="field-payroll-year"]').setValue('2026');
    await wrapper.get('[data-testid="field-payroll-month"]').setValue('11');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('全员实发工资');
    await wrapper.get('[data-testid="item-qty-0"]').setValue('25');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('259000.00');

    // Missing headcount rejected client-side
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('工资单必须填写发薪人数');
    expect(postedPayloads).toHaveLength(1);

    await wrapper.get('[data-testid="field-payroll-headcount"]').setValue('25');
    await wrapper.get('[data-testid="field-payroll-gross"]').setValue('285000.00');
    await wrapper.get('[data-testid="field-payroll-social"]').setValue('21500.00');
    await wrapper.get('[data-testid="field-payroll-tax"]').setValue('4500.00');
    await flushPromises();
    expect(wrapper.get('[data-testid="payroll-reconcile-hint"]').text()).toContain('勾稽一致');

    await wrapper.get('[data-testid="field-payroll-remark"]').setValue('含11月绩效');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();

    expect(postedPayloads).toHaveLength(2);
    expect(postedPayloads[1]).toMatchObject({
      type: 'payroll',
      items: [
        expect.objectContaining({
          quantity: 25,
          amountCents: 25900000,
        }),
      ],
      formData: {
        payrollMonth: '2026-11',
        headcount: 25,
        paymentMethod: 'bank_transfer',
        grossAmountCents: 28500000,
        socialSecurityCents: 2150000,
        taxCents: 450000,
        otherDeductionCents: 0,
        handlerName: '张敏',
        remark: '含11月绩效',
      },
    });

    // 4. Editing an existing 'payroll' voucher hydrates all fields properly
    await router.push('/vouchers/v-payroll-edit-1/edit');
    await flushPromises();
    expect((wrapper.get('[data-testid="field-payroll-year"]').element as HTMLSelectElement).value).toBe('2026');
    expect((wrapper.get('[data-testid="field-payroll-month"]').element as HTMLSelectElement).value).toBe('11');
    expect((wrapper.get('[data-testid="field-payroll-headcount"]').element as HTMLInputElement).value).toBe('25');
    expect((wrapper.get('[data-testid="field-payroll-payment-method"]').element as HTMLSelectElement).value).toBe('online_banking');
    expect((wrapper.get('[data-testid="field-payroll-gross"]').element as HTMLInputElement).value).toBe('285000.00');
    expect((wrapper.get('[data-testid="field-payroll-social"]').element as HTMLInputElement).value).toBe('21500.00');
    expect((wrapper.get('[data-testid="field-payroll-tax"]').element as HTMLInputElement).value).toBe('4500.00');
    expect((wrapper.get('[data-testid="field-payroll-other-deduction"]').element as HTMLInputElement).value).toBe('');
    expect((wrapper.get('[data-testid="field-payroll-remark"]').element as HTMLInputElement).value).toBe('含11月绩效');
    expect((wrapper.get('[data-testid="item-qty-0"]').element as HTMLInputElement).value).toBe('25');
    wrapper.unmount();
  });

  it('renders payroll metadata and breakdown on BossSignListView and VoucherDetailSignView', async () => {
    const bossUser = makeUser(['boss'], { id: 'u-boss', realName: '王总' });
    const payrollVoucher = makeVoucher({
      id: 'v-payroll-boss-1',
      voucherNo: 'GZ-20261224-001',
      type: 'payroll',
      status: 'pending_boss',
      applicantId: 'u-hr',
      applicantName: '张敏',
      department: '综合部',
      title: '2026年11月全员月度工资发放审批',
      occurredDate: '2026-11-30',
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
        remark: '含11月绩效',
      },
      items: [
        {
          id: 'item-pb-1',
          category: '月度工资',
          description: '全员实发工资',
          itemDate: '2026-11-30',
          quantity: 25,
          amountCents: 25900000,
        },
      ],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: bossUser, canRefresh: true });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url.startsWith('/api/vouchers?status=pending_boss')) {
          return jsonResponse({
            items: [payrollVoucher],
            total: 1,
            totalAmountCents: 25900000,
            statusCounts: {},
          });
        }
        if (url === '/api/vouchers/v-payroll-boss-1') {
          return jsonResponse({ voucher: payrollVoucher });
        }
        if (url === '/api/me/last-signature') {
          return jsonResponse({ hasSignature: false });
        }
        return jsonResponse({}, 404);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/boss/pending');
    await router.isReady();

    const listWrap = mount(BossSignListView, { global: { plugins: [router] } });
    await flushPromises();
    const meta = listWrap.get('[data-testid="boss-payroll-meta"]').text();
    expect(meta).toContain('2026-11');
    expect(meta).toContain('25 人');
    expect(meta).toContain('银行代发');
    expect(meta).toContain('2026-12-20');
    listWrap.unmount();

    await router.push('/vouchers/v-payroll-boss-1');
    await flushPromises();
    const detailWrap = mount(VoucherDetailSignView, { global: { plugins: [router] } });
    await flushPromises();
    const breakdown = detailWrap.get('[data-testid="detail-payroll-breakdown"]').text();
    expect(breakdown).toContain('应发合计');
    expect(breakdown).toContain('285,000.00');
    expect(breakdown).toContain('社保公积金代扣');
    expect(breakdown).toContain('21,500.00');
    expect(breakdown).toContain('个税代扣');
    expect(breakdown).toContain('4,500.00');
    expect(detailWrap.text()).toContain('工资明细表与凭证附件');
    expect(detailWrap.text()).toContain('薪资发放明细（1 项）');
    detailWrap.unmount();
  });

  it('excludes bank_transfer from payment method dropdown on new payment vouchers while preserving legacy edits', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    const legacyPaymentVoucher = makeVoucher({
      id: 'v-legacy-bank-transfer',
      voucherNo: 'FK-20261201-001',
      type: 'payment',
      status: 'rejected',
      applicantId: hrUser.id,
      title: '历史对公转账付款单',
      formData: {
        paymentType: '员工借款',
        payeeName: '张敏',
        paymentMethod: 'bank_transfer',
        bankName: '招商银行高新支行',
        bankAccount: '6222021001111234',
        expectedRepayDate: '2027-01-15',
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url === '/api/vouchers/v-legacy-bank-transfer') {
          return jsonResponse({ voucher: legacyPaymentVoucher });
        }
        if (url.startsWith('/api/vouchers?')) {
          return jsonResponse({ items: [], total: 0, statusCounts: {} });
        }
        return jsonResponse({}, 200);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();

    // New payment voucher: defaults to online_banking, no bank_transfer option
    await wrapper.get('[data-testid="type-tab-payment"]').trigger('click');
    const methodSelect = wrapper.get('[data-testid="field-payment-method"]');
    expect((methodSelect.element as HTMLSelectElement).value).toBe('online_banking');
    expect(methodSelect.findAll('option').map((o) => o.text().trim())).toEqual(['网银支付', '现金']);

    // Missing bank info uses 网银支付 wording (not 对公转账/网银支付)
    await wrapper.get('[data-testid="field-title"]').setValue('新网银借款单');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('备用金');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('500.00');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('网银支付必须填写开户银行');
    expect(wrapper.text()).not.toContain('对公转账/网银支付');

    // Editing a legacy payment voucher with bank_transfer preserves it
    await router.push('/vouchers/v-legacy-bank-transfer/edit');
    await flushPromises();
    const legacySelect = wrapper.get('[data-testid="field-payment-method"]');
    expect((legacySelect.element as HTMLSelectElement).value).toBe('bank_transfer');
    expect(legacySelect.findAll('option').map((o) => o.text().trim())).toEqual([
      '网银支付',
      '现金',
      '对公转账（历史记录）',
    ]);

    wrapper.unmount();
  });

  it('resets applicant defaults, draft inputs, and personal lists when switching accounts on /vouchers/new', async () => {
    const financeUser = makeUser({
      id: 'user-fin-1',
      username: 'finance',
      realName: '李会计',
      roles: ['finance'],
    });
    const hrUser = makeUser({
      id: 'user-hr-1',
      username: 'hr',
      realName: '张敏',
      roles: ['hr'],
    });
    const bossUser = makeUser({
      id: 'user-boss-1',
      username: 'boss',
      realName: '王总',
      roles: ['boss'],
    });

    const financeVoucher = makeVoucher({
      id: 'v-fin-own',
      voucherNo: 'FY-20261221-FIN',
      applicantId: financeUser.id,
      applicantName: financeUser.realName,
      title: '财务自己的报销单',
    });
    const hrVoucher = makeVoucher({
      id: 'v-hr-own',
      voucherNo: 'FY-20261221-HR',
      applicantId: hrUser.id,
      applicantName: hrUser.realName,
      title: '行政自己的报销单',
    });
    const financeLoan = makeVoucher({
      id: 'loan-fin-1',
      voucherNo: 'FK-20261220-FIN',
      type: 'payment',
      status: 'paid',
      applicantId: financeUser.id,
      applicantName: financeUser.realName,
      title: '财务借款单',
      formData: { paymentType: '员工借款' },
    });
    const hrLoan = makeVoucher({
      id: 'loan-hr-1',
      voucherNo: 'FK-20261220-HR',
      type: 'payment',
      status: 'paid',
      applicantId: hrUser.id,
      applicantName: hrUser.realName,
      title: '行政借款单',
      formData: { paymentType: '员工借款' },
    });

    let activeUser: UserDTO = financeUser;
    const voucherRequestsByUser: Array<{ userId: string; url: string }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: activeUser, canRefresh: true });
        }
        if (url === '/api/auth/login' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { username?: string };
          if (body.username === 'hr') activeUser = hrUser;
          else if (body.username === 'boss') activeUser = bossUser;
          else activeUser = financeUser;
          return jsonResponse({ user: activeUser });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url.startsWith('/api/vouchers?')) {
          voucherRequestsByUser.push({ userId: activeUser.id, url });
          if (url.includes('type=payment') && url.includes('status=approved')) {
            const loan = activeUser.id === financeUser.id ? financeLoan : hrLoan;
            return jsonResponse({ items: [loan], total: 1, statusCounts: {} });
          }
          const mine = activeUser.id === financeUser.id ? financeVoucher : hrVoucher;
          return jsonResponse({ items: [mine], total: 1, statusCounts: {} });
        }
        return jsonResponse({}, 200);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();

    // Initially logged in as finance (李会计)
    expect((wrapper.get('[data-testid="field-department"]').element as HTMLSelectElement).value).toBe('财务部');
    expect((wrapper.get('[data-testid="field-actual-claimant"]').element as HTMLInputElement).value).toBe('李会计');
    await wrapper.get('[data-testid="type-tab-records"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('财务自己的报销单');

    await wrapper.get('[data-testid="type-tab-expense"]').trigger('click');
    await wrapper.get('[data-testid="field-title"]').setValue('切换前未保存草稿');
    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');
    expect((wrapper.get('[data-testid="field-actual-traveler"]').element as HTMLInputElement).value).toBe('李会计');
    expect(wrapper.get('[data-testid="field-related-loan"]').text()).toContain('FK-20261220-FIN');
    await wrapper.get('[data-testid="type-tab-payroll"]').trigger('click');
    expect((wrapper.get('[data-testid="field-payroll-handler"]').element as HTMLInputElement).value).toBe('李会计');

    // Switch demo user from finance -> hr while staying on /vouchers/new
    await auth.loginDemo('hr');
    await flushPromises();

    expect((wrapper.get('[data-testid="field-title"]').element as HTMLInputElement).value).toBe('');
    expect((wrapper.get('[data-testid="field-department"]').element as HTMLSelectElement).value).toBe('综合部');
    expect((wrapper.get('[data-testid="field-payroll-handler"]').element as HTMLInputElement).value).toBe('张敏');
    await wrapper.get('[data-testid="type-tab-records"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('行政自己的报销单');
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).not.toContain('财务自己的报销单');

    await wrapper.get('[data-testid="type-tab-expense"]').trigger('click');
    expect((wrapper.get('[data-testid="field-actual-claimant"]').element as HTMLInputElement).value).toBe('张敏');

    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');
    expect((wrapper.get('[data-testid="field-actual-traveler"]').element as HTMLInputElement).value).toBe('张敏');
    const hrLoanText = wrapper.get('[data-testid="field-related-loan"]').text();
    expect(hrLoanText).toContain('FK-20261220-HR');
    expect(hrLoanText).not.toContain('FK-20261220-FIN');

    // Switching back to finance resets default department to 财务部
    await auth.loginDemo('finance');
    await flushPromises();
    expect((wrapper.get('[data-testid="field-department"]').element as HTMLSelectElement).value).toBe('财务部');

    // Switching to boss clears personal data without issuing voucher list fetches for boss
    const requestCountBeforeBoss = voucherRequestsByUser.length;
    await auth.loginDemo('boss');
    await flushPromises();
    expect(voucherRequestsByUser.length).toBe(requestCountBeforeBoss);
    expect(wrapper.text()).not.toContain('行政自己的报销单');

    wrapper.unmount();
  });

  it('VoucherCreateView renders item category as a plain text input without datalist dropdown', async () => {
    const hrUser = makeUser({ roles: ['hr'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url.startsWith('/api/vouchers?')) {
          return jsonResponse({ items: [], total: 0, statusCounts: {} });
        }
        return jsonResponse({}, 200);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();

    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');
    const categoryInput = wrapper.get('[data-testid="item-category-0"]');
    expect(categoryInput.attributes('type')).toBe('text');
    expect(categoryInput.attributes('list')).toBeUndefined();
    expect(wrapper.find('datalist').exists()).toBe(false);
    expect((categoryInput.element as HTMLInputElement).value).toBe('交通费');

    await categoryInput.setValue('城际打车费');
    expect((categoryInput.element as HTMLInputElement).value).toBe('城际打车费');

    wrapper.unmount();
  });

  it('filters personal records tab by status, type, keyword, date range, and quick presets while keeping badge total', async () => {
    const hrUser = makeUser({ roles: ['hr'], id: 'u-hr', realName: '张敏' });
    const allItems = [
      makeVoucher({
        id: 'v-my-1',
        voucherNo: 'FY-20261201-001',
        type: 'expense',
        status: 'rejected',
        title: '办公纸张采购',
        department: '综合部',
        occurredDate: '2026-12-01',
      }),
      makeVoucher({
        id: 'v-my-2',
        voucherNo: 'CL-20261215-002',
        type: 'travel',
        status: 'approved',
        title: '上海客户出差',
        department: '研发部',
        occurredDate: '2026-12-15',
      }),
    ];
    const requestUrls: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url.startsWith('/api/vouchers?')) {
          requestUrls.push(url);
          const qs = new URL(url, 'http://localhost').searchParams;
          if (qs.get('status') === 'approved' && qs.get('type') === 'payment') {
            return jsonResponse({ items: [], total: 0, statusCounts: {} });
          }
          const filtered = allItems.filter((item) => {
            if (qs.get('status') && item.status !== qs.get('status')) return false;
            if (qs.get('type') && item.type !== qs.get('type')) return false;
            const q = qs.get('q')?.trim();
            if (q && !item.title.includes(q) && !item.voucherNo.includes(q)) return false;
            if (qs.get('fromDate') && item.occurredDate < qs.get('fromDate')!) return false;
            if (qs.get('toDate') && item.occurredDate > qs.get('toDate')!) return false;
            return true;
          });
          return jsonResponse({ items: filtered, total: filtered.length, statusCounts: {} });
        }
        return jsonResponse({}, 200);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new?tab=records');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();

    // Initial unfiltered load shows both records and badge = 2
    expect(wrapper.get('[data-testid="records-tab-count"]').text()).toBe('2');
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('办公纸张采购');
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('上海客户出差');

    // Apply status + type + keyword filter
    await wrapper.get('[data-testid="my-filter-status"]').setValue('rejected');
    await wrapper.get('[data-testid="my-filter-type"]').setValue('expense');
    await wrapper.get('[data-testid="my-filter-q"]').setValue('纸张');
    await wrapper.get('[data-testid="my-vouchers-filter-form"]').trigger('submit');
    await flushPromises();

    const lastFilteredUrl = requestUrls.at(-1) ?? '';
    expect(lastFilteredUrl).toContain('status=rejected');
    expect(lastFilteredUrl).toContain('type=expense');
    expect(lastFilteredUrl).toContain('mine=true');
    expect(wrapper.get('[data-testid="my-filter-summary"]').text()).toContain('1');
    expect(wrapper.get('[data-testid="records-tab-count"]').text()).toBe('2');
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('办公纸张采购');
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).not.toContain('上海客户出差');

    // Invalid date range blocks API fetch and shows error alert
    const countBeforeInvalid = requestUrls.length;
    await wrapper.get('[data-testid="my-from-date"]').setValue('2026-12-10');
    await wrapper.get('[data-testid="my-to-date"]').setValue('2026-12-05');
    await wrapper.get('[data-testid="my-vouchers-filter-form"]').trigger('submit');
    await flushPromises();
    expect(requestUrls.length).toBe(countBeforeInvalid);
    expect(wrapper.get('[role="alert"]').text()).toContain('发生日期起');

    // Reset clears error + filters and restores full list
    await wrapper.get('[data-testid="my-filter-reset"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="my-filter-summary"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('办公纸张采购');
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('上海客户出差');

    // Quick date preset triggers fetch with range params
    await wrapper.get('[data-testid="my-date-preset-this_month"]').trigger('click');
    await flushPromises();
    const presetUrl = requestUrls.at(-1) ?? '';
    expect(presetUrl).toContain('fromDate=');
    expect(presetUrl).toContain('toDate=');

    // Unmatched keyword shows filtered empty state with reset button
    await wrapper.get('[data-testid="my-filter-q"]').setValue('不存在的关键词XYZ');
    await wrapper.get('[data-testid="my-vouchers-filter-form"]').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('未找到符合筛选条件的单据');
    await wrapper.get('[data-testid="my-empty-reset-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="my-vouchers-panel"]').text()).toContain('办公纸张采购');

    wrapper.unmount();
  });

  it('supports withdrawing pending_finance and pending_boss vouchers from records list and detail view, then editing or voiding', async () => {
    const hrUser = makeUser({ roles: ['hr'], id: 'u-hr', realName: '张敏' });
    let pendingFin = makeVoucher({
      id: 'v-wd-fin',
      voucherNo: 'FY-20261221-011',
      status: 'pending_finance',
      applicantId: 'u-hr',
      title: '待财务审测试单',
      version: 2,
    });
    let pendingBoss = makeVoucher({
      id: 'v-wd-boss',
      voucherNo: 'FY-20261221-012',
      status: 'pending_boss',
      applicantId: 'u-hr',
      title: '待老板签测试单',
      version: 3,
    });
    const apiCalls: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        apiCalls.push(`${method} ${url}`);
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url.startsWith('/api/vouchers?mine=true')) {
          if (url.includes('status=approved') && url.includes('type=payment')) {
            return jsonResponse({ items: [], total: 0, statusCounts: {} });
          }
          return jsonResponse({ items: [pendingFin, pendingBoss], total: 2, statusCounts: {} });
        }
        if (url === '/api/vouchers/v-wd-fin/withdraw' && method === 'POST') {
          pendingFin = { ...pendingFin, status: 'draft', version: pendingFin.version + 1 };
          return jsonResponse({ voucher: pendingFin });
        }
        if (url === '/api/vouchers/v-wd-boss' && method === 'GET') {
          return jsonResponse({ voucher: pendingBoss });
        }
        if (url === '/api/vouchers/v-wd-boss/withdraw' && method === 'POST') {
          pendingBoss = { ...pendingBoss, status: 'draft', version: pendingBoss.version + 1 };
          return jsonResponse({ voucher: pendingBoss });
        }
        if (url === '/api/vouchers/v-wd-boss/void' && method === 'POST') {
          pendingBoss = { ...pendingBoss, status: 'voided', version: pendingBoss.version + 1 };
          return jsonResponse({ voucher: pendingBoss });
        }
        return jsonResponse({}, 200);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new?tab=records');
    await router.isReady();

    // 1. Both pending_finance and pending_boss show 撤回 in 我的单据记录
    const createWrap = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();
    expect(createWrap.find('[data-testid="my-voucher-withdraw-v-wd-fin"]').exists()).toBe(true);
    expect(createWrap.find('[data-testid="my-voucher-withdraw-v-wd-boss"]').exists()).toBe(true);

    // Clicking 撤回 transitions to draft and reveals 编辑 + 作废
    await createWrap.get('[data-testid="my-voucher-withdraw-v-wd-fin"]').trigger('click');
    await flushPromises();
    expect(apiCalls).toContain('POST /api/vouchers/v-wd-fin/withdraw');
    expect(createWrap.find('[data-testid="my-voucher-withdraw-v-wd-fin"]').exists()).toBe(false);
    expect(createWrap.find('[data-testid="my-voucher-edit-v-wd-fin"]').exists()).toBe(true);
    createWrap.unmount();

    // 2. Detail view shows 撤回为草稿 for pending_boss; after withdraw, reveals 编辑草稿 + 作废
    await router.push('/vouchers/v-wd-boss');
    await flushPromises();
    const detailWrap = mount(VoucherDetailSignView, { global: { plugins: [router] } });
    await flushPromises();
    expect(detailWrap.find('[data-testid="detail-withdraw-voucher-btn"]').exists()).toBe(true);
    expect(detailWrap.find('[data-testid="detail-void-voucher-btn"]').exists()).toBe(false);

    await detailWrap.get('[data-testid="detail-withdraw-voucher-btn"]').trigger('click');
    await flushPromises();
    expect(apiCalls).toContain('POST /api/vouchers/v-wd-boss/withdraw');
    expect(detailWrap.find('[data-testid="detail-withdraw-voucher-btn"]').exists()).toBe(false);
    expect(detailWrap.find('[data-testid="detail-edit-voucher-btn"]').exists()).toBe(true);
    expect(detailWrap.find('[data-testid="detail-void-voucher-btn"]').exists()).toBe(true);

    await detailWrap.get('[data-testid="detail-void-voucher-btn"]').trigger('click');
    await flushPromises();
    expect(apiCalls).toContain('POST /api/vouchers/v-wd-boss/void');
    expect(detailWrap.text()).toContain('已作废');
    detailWrap.unmount();
  });

  it('supports performance_review and salary_adjustment sub-modules under 工资单 with validation, payload, hydration, and boss views', async () => {
    const hrUser = makeUser({ roles: ['hr'], id: 'u-hr', realName: '张敏' });
    const bossUser = makeUser({ roles: ['boss'], id: 'u-boss', realName: '王总' });
    const postedPayloads: Array<Record<string, unknown>> = [];

    const existingPerf = makeVoucher({
      id: 'v-perf-edit-1',
      voucherNo: 'JX-20261221-001',
      type: 'performance_review',
      status: 'pending_boss',
      title: '2026年Q4陈明绩效考核',
      totalAmountCents: 0,
      totalAmountUpper: '零元整',
      applicantId: 'u-hr',
      department: '研发部',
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
        remark: '季度存档',
      },
      items: [
        {
          id: 'item-p1',
          category: '核心业绩',
          description: '完成年度版本',
          itemDate: '2026-12-20',
          quantity: 60,
          amountCents: 0,
          extra: { weightPct: 60, score: 95 },
        },
        {
          id: 'item-p2',
          category: '团队协作',
          description: '评审配合积极',
          itemDate: '2026-12-20',
          quantity: 40,
          amountCents: 0,
          extra: { weightPct: 40, score: 88.5 },
        },
      ],
    });

    const existingSalDraft = makeVoucher({
      id: 'v-sal-edit-1',
      voucherNo: 'TX-20261221-001',
      type: 'salary_adjustment',
      status: 'draft',
      title: '陈明晋升调薪审批',
      totalAmountCents: 0,
      totalAmountUpper: '零元整',
      applicantId: 'u-hr',
      department: '研发部',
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
        adjustmentReason: '连续两季度绩效A',
        handlerName: '张敏',
      },
      items: [
        {
          id: 'item-s1',
          category: '基本工资',
          description: '晋升调档',
          itemDate: '2026-12-20',
          amountCents: 1000000,
          extra: { beforeCents: 800000, afterCents: 1000000, deltaCents: 200000 },
        },
        {
          id: 'item-s2',
          category: '管理津贴',
          description: '新增管理津贴',
          itemDate: '2026-12-20',
          amountCents: 200000,
          extra: { beforeCents: 0, afterCents: 200000, deltaCents: 200000 },
        },
      ],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: hrUser, canRefresh: true });
        }
        if (url === '/api/settings') return jsonResponse(makeSettings());
        if (url === '/api/vouchers' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          postedPayloads.push(body);
          return jsonResponse({
            voucher: makeVoucher({
              id: `v-new-${postedPayloads.length}`,
              voucherNo: body.type === 'performance_review' ? 'JX-20261224-001' : 'TX-20261224-001',
              type: body.type as VoucherDTO['type'],
              status: 'draft',
              totalAmountCents: 0,
            }),
          }, 201);
        }
        if (url === '/api/vouchers/v-sal-edit-1' && method === 'GET') {
          return jsonResponse({ voucher: existingSalDraft });
        }
        if (url === '/api/vouchers/v-perf-edit-1' && method === 'GET') {
          return jsonResponse({ voucher: existingPerf });
        }
        if (url.startsWith('/api/vouchers?status=pending_boss')) {
          return jsonResponse({
            items: [existingPerf, existingSalDraft],
            total: 2,
            totalAmountCents: 0,
            statusCounts: {},
          });
        }
        if (url.startsWith('/api/vouchers?')) {
          return jsonResponse({ items: [], total: 0, statusCounts: {} });
        }
        return jsonResponse({}, 200);
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();

    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();

    // 1. Submodule tabs only appear inside 工资单 family
    expect(wrapper.find('[data-testid="payroll-submodule-tabs"]').exists()).toBe(false);
    await wrapper.get('[data-testid="type-tab-payroll"]').trigger('click');
    expect(wrapper.find('[data-testid="payroll-submodule-tabs"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="payroll-scope-hint"]').exists()).toBe(true);

    // 2. Switch to 绩效考核 sub-tab: top tab stays highlighted
    await wrapper.get('[data-testid="subtab-performance_review"]').trigger('click');
    expect(wrapper.get('[data-testid="type-tab-payroll"]').attributes('aria-selected')).toBe('true');
    expect(wrapper.find('[data-testid="performance-scope-hint"]').exists()).toBe(true);

    // Weight != 100% blocked client-side
    await wrapper.get('[data-testid="field-title"]').setValue('2026年Q4绩效考核');
    await wrapper.get('[data-testid="field-perf-employee-name"]').setValue('陈明');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('核心交付');
    await wrapper.get('[data-testid="item-weight-0"]').setValue('60');
    await wrapper.get('[data-testid="item-score-0"]').setValue('95');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('权重合计必须为 100%');

    // Add second row: remaining weight 40% auto-filled, total score 92.4
    await wrapper.get('[data-testid="add-item-btn"]').trigger('click');
    expect((wrapper.get('[data-testid="item-weight-1"]').element as HTMLInputElement).value).toBe('40');
    await wrapper.get('[data-testid="item-desc-1"]').setValue('团队协作');
    await wrapper.get('[data-testid="item-score-1"]').setValue('88.5');
    expect(wrapper.get('[data-testid="perf-total-score-preview"]').text()).toContain('92.4');
    await wrapper.get('[data-testid="field-perf-grade"]').setValue('A');
    expect((wrapper.get('[data-testid="field-perf-coefficient"]').element as HTMLInputElement).value).toBe('1.15');
    await wrapper.get('[data-testid="field-perf-bonus"]').setValue('5000.00');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(postedPayloads[0]).toMatchObject({
      type: 'performance_review',
      formData: expect.objectContaining({
        employeeName: '陈明',
        grade: 'A',
        performanceCoefficient: 1.15,
        suggestedBonusCents: 500000,
        totalScore: 92.4,
      }),
    });

    // 3. Return from draft edit mode, then switch to 薪资调整 sub-tab
    await wrapper.get('[data-testid="cancel-edit-btn"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="type-tab-payroll"]').trigger('click');
    await wrapper.get('[data-testid="subtab-salary_adjustment"]').trigger('click');
    expect(wrapper.find('[data-testid="salary-adjustment-scope-hint"]').exists()).toBe(true);
    await wrapper.get('[data-testid="field-title"]').setValue('陈明晋升调薪');
    await wrapper.get('[data-testid="field-sal-employee-name"]').setValue('陈明');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('晋升调档');
    await wrapper.get('[data-testid="item-before-0"]').setValue('8000');
    await wrapper.get('[data-testid="item-after-0"]').setValue('10000');
    expect(wrapper.get('[data-testid="sal-delta-preview"]').text()).toContain('+¥2,000.00/月');
    expect(wrapper.get('[data-testid="sal-ratio-preview"]').text()).toContain('+25%');

    // Missing adjustmentReason blocks save
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('调薪依据与说明');

    await wrapper.get('[data-testid="field-sal-reason"]').setValue('连续两季度A级绩效');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(postedPayloads[1]).toMatchObject({
      type: 'salary_adjustment',
      formData: expect.objectContaining({
        employeeName: '陈明',
        beforeMonthlyCents: 800000,
        afterMonthlyCents: 1000000,
        deltaMonthlyCents: 200000,
        adjustmentRatioPct: 25,
        adjustmentReason: '连续两季度A级绩效',
      }),
    });

    // 4. Editing a salary_adjustment draft hydrates fields and locks sub-tabs
    await router.push('/vouchers/v-sal-edit-1/edit');
    await flushPromises();
    expect((wrapper.get('[data-testid="subtab-payroll"]').element as HTMLButtonElement).disabled).toBe(true);
    expect((wrapper.get('[data-testid="field-sal-employee-name"]').element as HTMLInputElement).value).toBe('陈明');
    expect((wrapper.get('[data-testid="field-sal-effective-year"]').element as HTMLSelectElement).value).toBe('2027');
    expect((wrapper.get('[data-testid="field-sal-effective-month"]').element as HTMLSelectElement).value).toBe('01');
    expect((wrapper.get('[data-testid="item-before-0"]').element as HTMLInputElement).value).toBe('8000.00');
    expect((wrapper.get('[data-testid="item-after-1"]').element as HTMLInputElement).value).toBe('2000.00');
    wrapper.unmount();

    // 5. BossSignListView and VoucherDetailSignView render domain summaries instead of ¥0.00
    auth.user.value = bossUser;
    await router.push('/boss/pending');
    await flushPromises();
    const listWrap = mount(BossSignListView, { global: { plugins: [router] } });
    await flushPromises();
    expect(listWrap.get('[data-testid="boss-perf-meta"]').text()).toContain('2026-Q4');
    expect(listWrap.get('[data-testid="boss-sal-meta"]').text()).toContain('2027-01');
    expect(listWrap.text()).toContain('A级 · 92.4分');
    expect(listWrap.text()).toContain('+¥4,000.00/月');
    listWrap.unmount();

    await router.push('/vouchers/v-perf-edit-1');
    await flushPromises();
    const detailWrap = mount(VoucherDetailSignView, { global: { plugins: [router] } });
    await flushPromises();
    expect(detailWrap.get('[data-testid="detail-perf-hero"]').text()).toContain('A级 · 92.4分');
    expect(detailWrap.text()).toContain('考核指标明细（2 项）');
    expect(detailWrap.text()).toContain('权重 60%');
    expect(detailWrap.text()).toContain('95 分');
    detailWrap.unmount();
  });

  it('restricts rd-only user to 日常报销 and 我的单据记录, supports demo role switching, detail actions, and SettingsView rd badge', async () => {
    const rdUser = makeUser({ id: 'u-rd', username: 'rd', realName: '陈工', roles: ['rd'] });
    const hrUser = makeUser({ id: 'u-hr', username: 'hr', realName: '张敏', roles: ['hr'] });
    const adminUser = makeUser({ id: 'u-admin', username: 'admin', realName: '系统管理员', roles: ['admin'] });
    const postedPayloads: Array<Record<string, unknown>> = [];
    let paidLoanFetchCount = 0;

    const rdDraft = makeVoucher({
      id: 'v-rd-draft',
      voucherNo: 'FY-20261224-010',
      type: 'expense',
      status: 'draft',
      applicantId: rdUser.id,
      applicantName: rdUser.realName,
      department: '研发部',
      title: '测试机配件报销',
      totalAmountCents: 15000,
    });
    const rdPending = makeVoucher({
      id: 'v-rd-pending',
      voucherNo: 'FY-20261224-011',
      type: 'expense',
      status: 'pending_finance',
      applicantId: rdUser.id,
      applicantName: rdUser.realName,
      department: '研发部',
      title: '开发工具续费',
      totalAmountCents: 30000,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/session') {
          return jsonResponse({ authenticated: true, user: rdUser, canRefresh: false });
        }
        if (url === '/api/settings') {
          return jsonResponse(makeSettings({ demoMode: true }));
        }
        if (url === '/api/auth/login' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { username?: string };
          return jsonResponse({ user: body.username === 'rd' ? rdUser : hrUser });
        }
        if (url.startsWith('/api/vouchers?type=payment&status=approved&mine=true')) {
          paidLoanFetchCount += 1;
          return jsonResponse({ items: [], total: 0, page: 1, pageSize: 100 });
        }
        if (url.startsWith('/api/vouchers?mine=true')) {
          return jsonResponse({ items: [rdDraft, rdPending], total: 2, page: 1, pageSize: 20 });
        }
        if (url === '/api/vouchers' && method === 'POST') {
          const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          postedPayloads.push(payload);
          return jsonResponse({ voucher: { ...rdDraft, id: 'v-rd-created', voucherNo: 'FY-20261224-012' } }, 201);
        }
        if (url === '/api/vouchers/v-rd-draft' && method === 'GET') {
          return jsonResponse({ voucher: rdDraft });
        }
        if (url === '/api/vouchers/v-rd-pending' && method === 'GET') {
          return jsonResponse({ voucher: rdPending });
        }
        if (url === '/api/users' && method === 'GET') {
          return jsonResponse({ users: [adminUser, rdUser] });
        }
        if (url === '/api/app/version') {
          return jsonResponse({ version: '0.1.0', hasApk: false, filename: null, downloadUrl: null, sizeBytes: null });
        }
        return jsonResponse({});
      }),
    );

    const auth = useAuthStore();
    await auth.initAuth();
    const router = createAppRouter(createMemoryHistory());
    await router.push('/vouchers/new');
    await router.isReady();

    // 1. rd-only sees only 日常报销 and 我的单据记录 tabs, defaults dept to 研发部, skips paid loan fetch
    const wrapper = mount(VoucherCreateView, { global: { plugins: [router] } });
    await flushPromises();
    expect(wrapper.find('[data-testid="type-tab-expense"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="type-tab-records"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="type-tab-travel"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="type-tab-payment"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="type-tab-corporate_transfer"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="type-tab-payroll"]').exists()).toBe(false);
    expect((wrapper.get('[data-testid="field-department"]').element as HTMLSelectElement).value).toBe('研发部');
    expect((wrapper.get('[data-testid="field-actual-claimant"]').element as HTMLInputElement).value).toBe('陈工');
    expect(paidLoanFetchCount).toBe(0);
    expect(wrapper.text()).toContain('新建报销单据');
    expect(wrapper.text()).toContain('合计报销金额');

    // Submit an expense voucher as rd
    await wrapper.get('[data-testid="field-title"]').setValue('研发部耗材报销');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('USB 调试线');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('120.50');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();
    expect(postedPayloads[0]).toMatchObject({
      type: 'expense',
      department: '研发部',
      title: '研发部耗材报销',
      formData: expect.objectContaining({ actualClaimant: '陈工' }),
    });

    // Exit edit mode into 我的单据记录 -> my-filter-type is hidden for rd-only
    await wrapper.get('[data-testid="cancel-edit-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="my-vouchers-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="my-filter-type"]').exists()).toBe(false);

    // 2. Switching demo user rd -> hr (on travel tab) -> rd resets activeType back to expense
    await auth.loginDemo('hr');
    await flushPromises();
    expect(wrapper.find('[data-testid="type-tab-travel"]').exists()).toBe(true);
    expect(paidLoanFetchCount).toBeGreaterThanOrEqual(1);
    await wrapper.get('[data-testid="type-tab-travel"]').trigger('click');
    expect((wrapper.get('[data-testid="type-tab-travel"]').element as HTMLButtonElement).getAttribute('aria-selected')).toBe('true');

    await auth.loginDemo('rd');
    await flushPromises();
    expect(wrapper.find('[data-testid="type-tab-travel"]').exists()).toBe(false);
    expect((wrapper.get('[data-testid="type-tab-expense"]').element as HTMLButtonElement).getAttribute('aria-selected')).toBe('true');
    expect((wrapper.get('[data-testid="field-department"]').element as HTMLSelectElement).value).toBe('研发部');
    wrapper.unmount();

    // 3. VoucherDetailSignView shows edit/void on rd draft and withdraw on rd pending
    await router.push('/vouchers/v-rd-draft');
    await flushPromises();
    const draftDetail = mount(VoucherDetailSignView, { global: { plugins: [router] } });
    await flushPromises();
    expect(draftDetail.find('[data-testid="detail-edit-voucher-btn"]').exists()).toBe(true);
    expect(draftDetail.text()).toContain('作废');
    draftDetail.unmount();

    await router.push('/vouchers/v-rd-pending');
    await flushPromises();
    const pendingDetail = mount(VoucherDetailSignView, { global: { plugins: [router] } });
    await flushPromises();
    expect(pendingDetail.find('[data-testid="detail-withdraw-voucher-btn"]').exists()).toBe(true);
    pendingDetail.unmount();

    // 4. SettingsView lists 研发报销 option and renders 研发报销 badge
    auth.user.value = adminUser;
    await router.push('/settings');
    await flushPromises();
    const settingsWrap = mount(SettingsView, { global: { plugins: [router] } });
    await flushPromises();
    expect(settingsWrap.text()).toContain('研发报销');
    await settingsWrap.get('[data-testid="open-new-user-btn"]').trigger('click');
    await flushPromises();
    expect(settingsWrap.text()).toContain('研发报销');
    settingsWrap.unmount();
  });
});
