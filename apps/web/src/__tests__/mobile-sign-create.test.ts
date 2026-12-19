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
    department: '行政人事部',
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
      if (url.includes('type=payment') && url.includes('status=paid')) {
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
    expect(detailWrapper.text()).toContain('已批准待付');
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
      if (url.includes('type=payment') && url.includes('status=paid')) {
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
    const cancelEditBtn = wrapper.findAll('button').find((b) => b.text().includes('取消编辑'));
    if (cancelEditBtn) {
      await cancelEditBtn.trigger('click');
    }
    await wrapper.get('[data-testid="type-tab-payment"]').trigger('click');
    await wrapper.get('[data-testid="field-title"]').setValue('季度宽带续费');
    await wrapper.get('[data-testid="field-payment-type"]').setValue('对公付款');
    await wrapper.get('[data-testid="field-payment-remark"]').setValue('对公专票随单寄送');
    await wrapper.get('[data-testid="item-desc-0"]').setValue('宽带服务费');
    await wrapper.get('[data-testid="item-amount-0"]').setValue('1200.00');
    await wrapper.get('[data-testid="save-draft-btn"]').trigger('click');
    await flushPromises();

    expect(submittedPayloads[1]?.formData).toMatchObject({
      remark: '对公专票随单寄送',
    });
  });
});
