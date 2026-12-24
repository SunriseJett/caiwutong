import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AttachmentDTO, VoucherDTO } from '@caiwutong/shared';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { detectChromiumExecutablePath } from '../config.js';
import { attachments } from '../db/schema.js';
import { DEMO_SEED_ACCOUNTS } from '../db/seed.js';
import {
  ChromiumPool,
  escapeHtml,
  formatShortTimestamp,
  generateVoucherPdfBuffer,
  mergeVoucherWithAttachmentsPdf,
  renderVoucherHtml,
  type PrintSettings,
} from '../services/print.service.js';

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;
const VALID_WEBP_BYTES = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  'base64',
);

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caiwutong-print-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function createSamplePdfBuffer(pageCount = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([400, 400]);
    page.drawText(`Sample Invoice Attachment Page ${i + 1}`);
  }
  return Buffer.from(await doc.save());
}

async function loginAs(
  app: Awaited<ReturnType<typeof buildApp>>,
  username: string,
  password?: string,
): Promise<{ accessToken: string; userId: string }> {
  const seedAccount = DEMO_SEED_ACCOUNTS.find((a) => a.username === username);
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      username,
      password: password ?? seedAccount!.password,
      clientType: 'android',
    },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json<{ accessToken: string; user: { id: string } }>();
  return { accessToken: body.accessToken, userId: body.user.id };
}

function makeSampleVoucher(overrides: Partial<VoucherDTO> = {}): VoucherDTO {
  return {
    id: 'voucher-print-1',
    voucherNo: 'FY-20261218-001',
    type: 'expense',
    templateVersion: 'v1',
    status: 'approved',
    applicantId: 'demo-user-hr',
    applicantName: '张敏',
    department: '综合部',
    title: '日常办公采购报销',
    occurredDate: '2026-12-18',
    totalAmountCents: 68000,
    totalAmountUpper: '陆佰捌拾元整',
    formData: {
      actualClaimant: '张敏',
      attachmentCount: 2,
      remark: '12月办公采购',
    },
    financeReviewerId: 'demo-user-finance',
    financeReviewerName: '李会计',
    financeReviewedAt: '2026-12-18T10:00:00.000Z',
    financeRemark: '票据齐全',
    bossSignerId: 'demo-user-boss',
    bossSignerName: '王总',
    bossSignedAt: '2026-12-18T11:00:00.000Z',
    hasBossSignature: true,
    bossRemark: '同意报销',
    paidById: null,
    paidByName: null,
    paidAt: null,
    paymentRefNo: null,
    printCount: 0,
    lastPrintedAt: null,
    lastRemindedAt: null,
    version: 1,
    createdAt: '2026-12-18T09:00:00.000Z',
    updatedAt: '2026-12-18T11:00:00.000Z',
    items: [
      {
        id: 'item-1',
        sortOrder: 0,
        category: '办公费',
        description: 'A4打印纸',
        itemDate: '2026-12-17',
        quantity: 2,
        amountCents: 48000,
      },
      {
        id: 'item-2',
        sortOrder: 1,
        category: '快递费',
        description: '顺丰同城快递',
        itemDate: '2026-12-17',
        quantity: 1,
        amountCents: 20000,
      },
    ],
    attachments: [],
    approvalLogs: [],
    ...overrides,
  };
}

const DEFAULT_SETTINGS: PrintSettings = {
  companyName: '示例科技有限公司',
  defaultPaperSize: 'A4_PORTRAIT',
  showReprintWatermarkByDefault: true,
};

describe('1:1 mm Print Engine, Security, ChromiumPool & pdf-lib Attachment Merge', () => {
  it('escapes XSS payloads in all user fields and blocks external/intranet HTTP requests in ChromiumPool (Review Focus #1)', async () => {
    const xssTitle = '<script>window.__xss=1</script><img src="http://127.0.0.1:9999/leak">';
    const xssVoucher = makeSampleVoucher({
      title: xssTitle,
      department: '<svg onload="alert(1)">行政部</svg>',
      financeRemark: '"><script>alert("fin")</script>',
      items: [
        {
          id: 'item-xss',
          sortOrder: 0,
          category: '<b>办公</b>',
          description: '<iframe src="http://127.0.0.1:9999/frame"></iframe>纸张',
          itemDate: '2026-12-18',
          amountCents: 10000,
        },
      ],
    });

    expect(escapeHtml('<script>x</script>')).toBe('&lt;script&gt;x&lt;/script&gt;');

    const html = await renderVoucherHtml(xssVoucher, DEFAULT_SETTINGS, {
      paperSize: 'A4_PORTRAIT',
      showReprintWatermark: false,
    });

    expect(html).toContain('&lt;script&gt;window.__xss=1&lt;/script&gt;');
    expect(html).toContain('&lt;img src=&quot;http://127.0.0.1:9999/leak&quot;&gt;');
    expect(html).toContain('&lt;svg onload=&quot;alert(1)&quot;&gt;');
    expect(html).toContain('&lt;iframe src=&quot;http://127.0.0.1:9999/frame&quot;&gt;');
    expect(html).not.toContain('<script>window.__xss');
    expect(html).not.toContain('<img src="http://127.0.0.1:9999/leak"');

    // Verify ChromiumPool route interceptor blocks any external/intranet HTTP request even with raw HTML
    const receivedUrls: string[] = [];
    const server = http.createServer((req, res) => {
      receivedUrls.push(req.url ?? '/');
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('leaked');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    expect(port).toBeGreaterThan(0);

    const pool = new ChromiumPool({
      executablePath: detectChromiumExecutablePath(),
    });

    try {
      const ssrfHtml = `<!DOCTYPE html><html><body>
        <h1>SSRF Test</h1>
        <img src="http://127.0.0.1:${port}/leak-img" />
        <script src="http://127.0.0.1:${port}/leak-js"></script>
      </body></html>`;

      const pdfBuf = await pool.renderHtmlToPdf(ssrfHtml, 'A4_PORTRAIT');
      expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(receivedUrls).toHaveLength(0);
    } finally {
      await pool.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30000);

  it('renders expense, travel, and payment templates in A4_PORTRAIT and A5_LANDSCAPE with >=5 rows, embedded PNG signature, and /data/templates override', async () => {
    const dataDir = createTempDir();

    // 1. Expense A4 with signature & <5 items (2 items -> padded to >=5 rows)
    const expenseHtmlA4 = await renderVoucherHtml(
      makeSampleVoucher({ type: 'expense' }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A4_PORTRAIT',
        showReprintWatermark: false,
        signatureDataUrl: VALID_PNG_DATA_URL,
        dataDir,
      },
    );
    expect(expenseHtmlA4).toContain('费用报销单');
    expect(expenseHtmlA4).toContain('size: 210mm 297mm');
    expect(expenseHtmlA4).toContain('break-inside: avoid');
    expect(expenseHtmlA4).toContain(VALID_PNG_DATA_URL);
    expect(expenseHtmlA4).not.toContain('复打件');
    const expenseDetailRows = expenseHtmlA4.match(/<tr class="detail-row[^"]*">/g) ?? [];
    expect(expenseDetailRows.length).toBeGreaterThanOrEqual(5);

    // 2. Travel A5_LANDSCAPE
    const travelHtmlA5 = await renderVoucherHtml(
      makeSampleVoucher({
        type: 'travel',
        voucherNo: 'CL-20261218-001',
        totalAmountCents: 342000,
        totalAmountUpper: '叁仟肆佰贰拾元整',
        formData: {
          actualTraveler: '王伟',
          reason: '上海客户拜访',
          startDate: '2026-12-14',
          endDate: '2026-12-16',
          days: 3,
          destination: '上海',
          preBorrowedCents: 100000,
          netPayableCents: 242000,
        },
        items: [
          {
            category: '高铁',
            description: '往返车票',
            itemDate: '2026-12-14',
            amountCents: 110600,
          },
        ],
      }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A5_LANDSCAPE',
        showReprintWatermark: true,
        dataDir,
      },
    );
    expect(travelHtmlA5).toContain('差旅费报销单');
    expect(travelHtmlA5).toContain('size: 210mm 148mm');
    expect(travelHtmlA5).toContain('上海');
    expect(travelHtmlA5).toContain('复打件');
    const travelDetailRows = travelHtmlA5.match(/<tr class="detail-row[^"]*">/g) ?? [];
    expect(travelDetailRows.length).toBeGreaterThanOrEqual(5);

    // 3. Payment A4_PORTRAIT
    const paymentHtmlA4 = await renderVoucherHtml(
      makeSampleVoucher({
        type: 'payment',
        voucherNo: 'FK-20261218-001',
        totalAmountCents: 1200000,
        totalAmountUpper: '壹万贰仟元整',
        formData: {
          paymentType: 'vendor_payment',
          payeeName: '星辰物业管理有限公司',
          bankName: '招商银行高新支行',
          bankAccount: '755901234567890',
          paymentMethod: 'bank_transfer',
        },
        items: [
          {
            category: '对公付款',
            description: 'Q4办公室物业管理费',
            itemDate: '2026-12-18',
            amountCents: 1200000,
          },
        ],
      }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A4_PORTRAIT',
        showReprintWatermark: false,
        dataDir,
      },
    );
    expect(paymentHtmlA4).toContain('付款申请单');
    expect(paymentHtmlA4).toContain('星辰物业管理有限公司');
    expect(paymentHtmlA4).toContain('755901234567890');
    const paymentDetailRows = paymentHtmlA4.match(/<tr class="detail-row[^"]*">/g) ?? [];
    expect(paymentDetailRows.length).toBeGreaterThanOrEqual(5);

    // Column widths widened so CJK labels never collide with cell borders
    for (const rendered of [expenseHtmlA4, travelHtmlA5, paymentHtmlA4]) {
      expect(rendered).toContain('width: 20mm');
      expect(rendered).toContain('width: 24mm');
    }

    // Actual uploaded attachments count wins over stale formData.attachmentCount
    expect(expenseHtmlA4).toContain('附单据：<strong class="mono">0</strong> 张');
    const twoAttVoucher = makeSampleVoucher({
      attachments: [
        {
          id: 'att-1',
          voucherId: 'voucher-print-1',
          kind: 'invoice',
          originalName: 'a.png',
          mimeType: 'image/png',
          fileSize: 100,
          fileHash: 'h1',
          hasThumb: false,
          uploadedBy: 'demo-user-hr',
          createdAt: '2026-12-18T16:20:00.000Z',
        },
        {
          id: 'att-2',
          voucherId: 'voucher-print-1',
          kind: 'invoice',
          originalName: 'b.png',
          mimeType: 'image/png',
          fileSize: 100,
          fileHash: 'h2',
          hasThumb: false,
          uploadedBy: 'demo-user-hr',
          createdAt: '2026-12-18T16:20:00.000Z',
        },
      ],
    });
    const twoAttHtml = await renderVoucherHtml(twoAttVoucher, DEFAULT_SETTINGS, {
      paperSize: 'A4_PORTRAIT',
      showReprintWatermark: false,
      dataDir,
    });
    expect(twoAttHtml).toContain('附单据：<strong class="mono">2</strong> 张');

    // Local Beijing timezone (+08:00) formatting instead of raw UTC slice
    expect(formatShortTimestamp('2026-12-18T16:20:00.000Z')).toBe('2026-12-19 00:20');

    // 4. Hot-override via ${dataDir}/templates/expense.html
    const overrideDir = path.join(dataDir, 'templates');
    fs.mkdirSync(overrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(overrideDir, 'expense.html'),
      `<!DOCTYPE html><html><head><style>{{PRINT_BASE_CSS}} {{PAGE_SIZE_CSS}}</style></head><body class="{{PAPER_CLASS}}"><div class="custom-override">CUSTOM_EXPENSE:{{VOUCHER_NO}}:{{TITLE}}</div><table>{{ITEMS_ROWS}}</table></body></html>`,
      'utf8',
    );
    const overriddenHtml = await renderVoucherHtml(
      makeSampleVoucher({ type: 'expense' }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A4_PORTRAIT',
        showReprintWatermark: false,
        dataDir,
      },
    );
    expect(overriddenHtml).toContain('CUSTOM_EXPENSE:FY-20261218-001:日常办公采购报销');
  });

  it('exports real PDF via HTTP routes, merges PNG + PDF attachments to 3 pages, tracks print_count & reprint watermark, and enforces access control', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // Create a second HR user who does NOT own the voucher
      const admin = await loginAs(app, 'admin');
      const createOtherHrRes = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          username: 'hr2',
          password: 'password123',
          realName: '赵丽',
          roles: ['hr'],
        },
      });
      expect(createOtherHrRes.statusCode).toBe(201);
      const hr2 = await loginAs(app, 'hr2', 'password123');

      // Create a draft expense voucher owned by hr
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '研发部',
          title: '服务器采购与测试发票',
          occurredDate: '2026-12-18',
          items: [
            {
              category: '设备费',
              description: '测试机采购',
              itemDate: '2026-12-18',
              amountCents: 250000,
            },
          ],
          formData: { actualClaimant: '张敏' },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const voucherId = createRes.json<{ voucher: VoucherDTO }>().voucher.id;

      // Upload 1 PNG invoice + 1 single-page PDF invoice
      const boundary = '----PrintAttachBoundary123';
      const uploadFile = async (filename: string, mime: string, buf: Buffer) => {
        const body = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\ninvoice\r\n` +
              `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
          ),
          buf,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);
        const upRes = await app.inject({
          method: 'POST',
          url: `/api/vouchers/${voucherId}/attachments`,
          headers: {
            authorization: `Bearer ${hr.accessToken}`,
            'content-type': `multipart/form-data; boundary=${boundary}`,
          },
          payload: body,
        });
        expect(upRes.statusCode).toBe(201);
      };

      await uploadFile('invoice.png', 'image/png', VALID_PNG_BYTES);
      await uploadFile('invoice.pdf', 'application/pdf', await createSamplePdfBuffer());

      // Submit -> Finance Approve -> Boss Sign (with PNG signature)
      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: 1 },
      });
      expect(submitRes.statusCode).toBe(200);

      const finRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: 2, comment: '核验无误' },
      });
      expect(finRes.statusCode).toBe(200);

      const bossRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          version: 3,
          signatureDataUrl: VALID_PNG_DATA_URL,
          comment: '同意',
        },
      });
      expect(bossRes.statusCode).toBe(200);

      // Access control check: unrelated HR2 gets 403
      const forbiddenPreview = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucherId}/print-preview`,
        headers: { authorization: `Bearer ${hr2.accessToken}` },
      });
      expect(forbiddenPreview.statusCode).toBe(403);

      const forbiddenExport = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/export-pdf`,
        headers: { authorization: `Bearer ${hr2.accessToken}` },
        payload: { paperSize: 'A4_PORTRAIT', previewOnly: true },
      });
      expect(forbiddenExport.statusCode).toBe(403);

      // Owner HR print-preview works and does NOT increment printCount
      const previewRes = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucherId}/print-preview?paperSize=A5_LANDSCAPE`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.headers['content-type']).toContain('text/html');
      expect(previewRes.headers['content-security-policy']).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:;",
      );
      expect(previewRes.body).toContain('size: 210mm 148mm');
      expect(previewRes.body).toContain(VALID_PNG_DATA_URL);
      expect(previewRes.body).not.toContain('复打件');

      // previewOnly: true export does NOT increment printCount
      const previewPdfRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/export-pdf`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          paperSize: 'A4_PORTRAIT',
          includeAttachments: false,
          includeReprintWatermark: false,
          previewOnly: true,
        },
      });
      expect(previewPdfRes.statusCode).toBe(200);
      expect(previewPdfRes.headers['content-type']).toContain('application/pdf');
      expect(previewPdfRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      const previewDoc = await PDFDocument.load(previewPdfRes.rawPayload);
      expect(previewDoc.getPageCount()).toBe(1);

      const checkAfterPreview = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucherId}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(checkAfterPreview.json<{ voucher: VoucherDTO }>().voucher.printCount).toBe(0);

      // 1st formal export (previewOnly: false, includeAttachments: true) -> 3 pages & print_count === 1
      const formal1Res = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/export-pdf`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          paperSize: 'A4_PORTRAIT',
          includeAttachments: true,
          includeReprintWatermark: false,
          previewOnly: false,
        },
      });
      expect(formal1Res.statusCode).toBe(200);
      expect(formal1Res.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      const mergedDoc = await PDFDocument.load(formal1Res.rawPayload);
      expect(mergedDoc.getPageCount()).toBe(3);

      const after1Res = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucherId}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      const vAfter1 = after1Res.json<{ voucher: VoucherDTO }>().voucher;
      expect(vAfter1.printCount).toBe(1);
      expect(vAfter1.lastPrintedAt).toBeTruthy();
      expect(vAfter1.approvalLogs?.some((l) => l.action === 'print')).toBe(true);

      // Preview after 1st print now shows reprint watermark by default
      const previewAfter1Res = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucherId}/print-preview`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(previewAfter1Res.statusCode).toBe(200);
      expect(previewAfter1Res.body).toContain('复打件');

      // 2nd formal export with includeReprintWatermark: true -> print_count === 2
      const formal2Res = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/export-pdf`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          paperSize: 'A5_LANDSCAPE',
          includeAttachments: false,
          includeReprintWatermark: true,
          previewOnly: false,
        },
      });
      expect(formal2Res.statusCode).toBe(200);
      const a5Doc = await PDFDocument.load(formal2Res.rawPayload);
      expect(a5Doc.getPageCount()).toBe(1);
      const a5Size = a5Doc.getPage(0).getSize();
      expect(a5Size.width).toBeGreaterThan(580);
      expect(a5Size.width).toBeLessThan(610);
      expect(a5Size.height).toBeGreaterThan(405);
      expect(a5Size.height).toBeLessThan(435);

      const after2Res = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucherId}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      const vAfter2 = after2Res.json<{ voucher: VoucherDTO }>().voucher;
      expect(vAfter2.printCount).toBe(2);
      expect(vAfter2.approvalLogs?.filter((l) => l.action === 'print')).toHaveLength(2);
    } finally {
      await app.close();
    }
  }, 60000);

  it('auto-recovers ChromiumPool after unexpected browser.close() crash (Review Focus #5)', async () => {
    const pool = new ChromiumPool({
      executablePath: detectChromiumExecutablePath(),
    });

    try {
      const voucher = makeSampleVoucher();
      const pdf1 = await generateVoucherPdfBuffer(
        voucher,
        DEFAULT_SETTINGS,
        { paperSize: 'A4_PORTRAIT', showReprintWatermark: false },
        pool,
      );
      expect(pdf1.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Simulate unexpected Chromium crash / disconnect
      const activeBrowser = await pool.getBrowser();
      await activeBrowser.close();

      // Next call must automatically rebuild the browser and produce a valid PDF
      const pdf2 = await generateVoucherPdfBuffer(
        voucher,
        DEFAULT_SETTINGS,
        { paperSize: 'A4_PORTRAIT', showReprintWatermark: false },
        pool,
      );
      expect(pdf2.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Also verify direct mergeVoucherWithAttachmentsPdf helper with PNG, WebP, and 2-page PDF
      const twoPagePdf = await createSamplePdfBuffer(2);
      const merged = await mergeVoucherWithAttachmentsPdf(
        pdf2,
        [
          { mimeType: 'image/png', buffer: VALID_PNG_BYTES, originalName: 'receipt.png' },
          { mimeType: 'image/webp', buffer: VALID_WEBP_BYTES, originalName: 'receipt.webp' },
          { mimeType: 'application/pdf', buffer: twoPagePdf, originalName: 'multi.pdf' },
        ],
        'A4_PORTRAIT',
        pool,
      );
      const doc = await PDFDocument.load(merged);
      expect(doc.getPageCount()).toBe(5);
    } finally {
      await pool.close();
    }
  }, 45000);

  it('maps missing attachment files (404) and corrupt PDF attachments (422) cleanly on /export-pdf', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '行政部',
          title: '损坏与缺失附件打印测试',
          occurredDate: '2026-12-10',
          items: [
            {
              category: '办公费',
              description: '测试',
              itemDate: '2026-12-10',
              amountCents: 1000,
            },
          ],
        },
      });
      expect(createRes.statusCode).toBe(201);
      const voucherId = createRes.json<{ voucher: VoucherDTO }>().voucher.id;

      // Upload a file with valid %PDF- header but corrupt PDF body
      const corruptPdfBuf = Buffer.from('%PDF-1.4\ncorrupt-not-a-valid-xref-or-trailer');
      const boundary = '----CorruptBoundary123';
      const mpBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\ninvoice\r\n` +
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="corrupt.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
        ),
        corruptPdfBuf,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const upRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: mpBody,
      });
      expect(upRes.statusCode).toBe(201);
      const attId = upRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      const corruptExport = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/export-pdf`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { paperSize: 'A4_PORTRAIT', includeAttachments: true, previewOnly: true },
      });
      expect(corruptExport.statusCode).toBe(422);
      expect(corruptExport.json()).toMatchObject({ error: 'UNPROCESSABLE_ATTACHMENT' });

      // Remove attachment file from disk -> ENOENT mapped to 404
      const attRow = app.appDb.db.select().from(attachments).where(eq(attachments.id, attId)).get()!;
      fs.rmSync(path.join(dataDir, 'uploads', attRow.storagePath), { force: true });

      const missingExport = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucherId}/export-pdf`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { paperSize: 'A4_PORTRAIT', includeAttachments: true, previewOnly: true },
      });
      expect(missingExport.statusCode).toBe(404);
      expect(missingExport.json()).toMatchObject({ error: 'NOT_FOUND' });
    } finally {
      await app.close();
    }
  }, 30000);

  it('renders corporate_transfer and payroll templates with XSS escaping and >=5 detail rows', async () => {
    const dataDir = createTempDir();

    const transferHtml = await renderVoucherHtml(
      makeSampleVoucher({
        type: 'corporate_transfer',
        voucherNo: 'DG-20261221-001',
        title: '供应商货款 <script>alert(1)</script>',
        totalAmountCents: 880000,
        totalAmountUpper: '捌仟捌佰元整',
        formData: {
          payeeName: '华星实业有限公司',
          bankName: '招商银行高新支行',
          bankAccount: '755901234567890',
          contractNo: 'HT-2026-099',
          remark: '季度结算',
        },
        items: [
          {
            category: '采购货款',
            description: '主材采购',
            itemDate: '2026-12-20',
            amountCents: 880000,
          },
        ],
      }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A4_PORTRAIT',
        showReprintWatermark: false,
        signatureDataUrl: VALID_PNG_DATA_URL,
        dataDir,
      },
    );
    expect(transferHtml).toContain('对公转账申请单');
    expect(transferHtml).toContain('华星实业有限公司');
    expect(transferHtml).toContain('HT-2026-099');
    expect(transferHtml).toContain(VALID_PNG_DATA_URL);
    expect(transferHtml).not.toContain('<script>alert(1)</script>');
    expect((transferHtml.match(/<tr class="detail-row[^"]*">/g) ?? []).length).toBeGreaterThanOrEqual(5);

    const payrollHtml = await renderVoucherHtml(
      makeSampleVoucher({
        type: 'payroll',
        voucherNo: 'GZ-20261221-001',
        title: '2026年12月全员月度工资发放审批',
        totalAmountCents: 25900000,
        totalAmountUpper: '贰拾伍万玖仟元整',
        formData: {
          payrollMonth: '2026-12',
          headcount: 25,
          paymentMethod: 'bank_transfer',
          payDate: '2026-12-25',
          grossAmountCents: 28500000,
          socialSecurityCents: 2150000,
          taxCents: 450000,
          otherDeductionCents: 0,
          handlerName: '张敏',
          remark: '含年终绩效<script>alert(1)</script>',
        },
        items: [
          {
            category: '月度工资',
            description: '全员实发工资',
            itemDate: '2026-12-20',
            quantity: 25,
            amountCents: 25900000,
          },
        ],
      }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A5_LANDSCAPE',
        showReprintWatermark: true,
        dataDir,
      },
    );
    expect(payrollHtml).toContain('工资发放审批单');
    expect(payrollHtml).toContain('2026-12');
    expect(payrollHtml).toContain('25 人');
    expect(payrollHtml).toContain('银行代发');
    expect(payrollHtml).toContain('2026-12-25');
    expect(payrollHtml).toContain('应发合计：¥ 285,000.00');
    expect(payrollHtml).toContain('社保公积金代扣：¥ 21,500.00');
    expect(payrollHtml).toContain('个税代扣：¥ 4,500.00');
    expect(payrollHtml).not.toContain('<script>alert(1)</script>');
    expect(payrollHtml).toContain('size: 210mm 148mm');
    expect(payrollHtml).toContain('复打件');
    expect((payrollHtml.match(/<tr class="detail-row[^"]*">/g) ?? []).length).toBeGreaterThanOrEqual(5);

    const perfHtml = await renderVoucherHtml(
      makeSampleVoucher({
        type: 'performance_review',
        voucherNo: 'JX-20261221-001',
        title: '2026年Q4绩效考核审批',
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
          evaluationSummary: '整体优秀<script>alert(1)</script>',
          handlerName: '张敏',
          remark: '季度归档',
        },
        items: [
          {
            category: '核心业绩',
            description: '核心版本按期上线',
            itemDate: '2026-12-20',
            quantity: 60,
            amountCents: 0,
            extra: { weightPct: 60, score: 95 },
          },
          {
            category: '团队协作',
            description: '跨组配合良好',
            itemDate: '2026-12-20',
            quantity: 40,
            amountCents: 0,
            extra: { weightPct: 40, score: 88.5 },
          },
        ],
      }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A4_PORTRAIT',
        showReprintWatermark: true,
        signatureDataUrl: VALID_PNG_DATA_URL,
        dataDir,
      },
    );
    expect(perfHtml).toContain('绩效考核审批单');
    expect(perfHtml).toContain('陈明');
    expect(perfHtml).toContain('2026-Q4');
    expect(perfHtml).toContain('综合评分：92.4 分');
    expect(perfHtml).toContain('考核等级：A');
    expect(perfHtml).toContain('参考绩效奖金：¥ 5,000.00');
    expect(perfHtml).toContain('不计入台账支出');
    expect(perfHtml).toContain(VALID_PNG_DATA_URL);
    expect(perfHtml).not.toContain('<script>alert(1)</script>');
    expect((perfHtml.match(/<tr class="detail-row[^"]*">/g) ?? []).length).toBeGreaterThanOrEqual(5);

    const salHtml = await renderVoucherHtml(
      makeSampleVoucher({
        type: 'salary_adjustment',
        voucherNo: 'TX-20261221-001',
        title: '陈明晋升调薪审批',
        totalAmountCents: 0,
        totalAmountUpper: '零元整',
        formData: {
          employeeName: '陈明',
          employeePosition: '高级工程师',
          newPosition: '技术主管',
          adjustmentType: 'promotion',
          effectiveMonth: '2027-01',
          beforeMonthlyCents: 800000,
          afterMonthlyCents: 1200000,
          deltaMonthlyCents: 400000,
          adjustmentRatioPct: 50,
          adjustmentReason: '晋升主管<script>alert(2)</script>',
          handlerName: '张敏',
        },
        items: [
          {
            category: '基本工资',
            description: '晋升调档',
            itemDate: '2026-12-20',
            amountCents: 1000000,
            extra: { beforeCents: 800000, afterCents: 1000000, deltaCents: 200000 },
          },
          {
            category: '管理津贴',
            description: '新增津贴',
            itemDate: '2026-12-20',
            amountCents: 200000,
            extra: { beforeCents: 0, afterCents: 200000, deltaCents: 200000 },
          },
        ],
      }),
      DEFAULT_SETTINGS,
      {
        paperSize: 'A5_LANDSCAPE',
        showReprintWatermark: false,
        dataDir,
      },
    );
    expect(salHtml).toContain('薪资调整审批单');
    expect(salHtml).toContain('晋升调薪');
    expect(salHtml).toContain('2027-01');
    expect(salHtml).toContain('8,000.00');
    expect(salHtml).toContain('12,000.00');
    expect(salHtml).toContain('+¥ 4,000.00');
    expect(salHtml).toContain('调幅 +50%');
    expect(salHtml).toContain('不计入台账支出');
    expect(salHtml).not.toContain('<script>alert(2)</script>');
    expect(salHtml).toContain('size: 210mm 148mm');
    expect((salHtml.match(/<tr class="detail-row[^"]*">/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });

  it('removes the cashier column across all 7 print templates and supports non-destructive timestamp overrides', async () => {
    const dataDir = createTempDir();

    // 1. All 7 templates have 3 signature columns and no cashier column text
    const templateCases: Array<{ type: VoucherDTO['type']; forbiddenLabel: string }> = [
      { type: 'expense', forbiddenLabel: '出纳/打款复核' },
      { type: 'travel', forbiddenLabel: '出纳/结算复核' },
      { type: 'payment', forbiddenLabel: '出纳/付款执行' },
      { type: 'corporate_transfer', forbiddenLabel: '出纳/转账执行' },
      { type: 'payroll', forbiddenLabel: '出纳/发放复核' },
      { type: 'performance_review', forbiddenLabel: '出纳/' },
      { type: 'salary_adjustment', forbiddenLabel: '出纳/' },
    ];
    for (const tc of templateCases) {
      const rendered = await renderVoucherHtml(
        makeSampleVoucher({ type: tc.type }),
        DEFAULT_SETTINGS,
        { paperSize: 'A4_PORTRAIT', showReprintWatermark: false, dataDir },
      );
      expect(rendered).not.toContain(tc.forbiddenLabel);
      expect(rendered).not.toContain('待打款');
      const sigTableMatch = /<table class="signature-table">([\s\S]*?)<\/table>/.exec(rendered);
      expect(sigTableMatch).toBeTruthy();
      const sigCols = sigTableMatch![1]!.match(/<col\s/g) ?? [];
      expect(sigCols).toHaveLength(3);
      const sigHeaders = sigTableMatch![1]!.match(/<th>/g) ?? [];
      expect(sigHeaders).toHaveLength(3);
    }

    // 2. Route-level authorization, validation, and non-destructive override rendering
    const dbPath = path.join(dataDir, 'db', 'finance.db');
    const app = await buildApp({
      dataDir,
      dbPath,
      demoSeed: true,
      cookieSecure: false,
      jwtSecret: 'test-print-override-secret-1234567890',
    });

    try {
      const hr = await loginAs(app, 'hr');
      const fin = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '打印时间覆盖测试',
          occurredDate: '2026-12-18',
          items: [
            {
              category: '办公费',
              description: '打印纸',
              itemDate: '2026-12-18',
              amountCents: 12000,
            },
          ],
          formData: { actualClaimant: '张敏' },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json<{ voucher: VoucherDTO }>().voucher;

      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${created.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: created.version },
      });
      expect(submitRes.statusCode).toBe(200);
      const submitted = submitRes.json<{ voucher: VoucherDTO }>().voucher;

      const finApproveRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${created.id}/finance-review`,
        headers: { authorization: `Bearer ${fin.accessToken}` },
        payload: { action: 'approve', comment: '发票齐全', version: submitted.version },
      });
      expect(finApproveRes.statusCode).toBe(200);
      const finApproved = finApproveRes.json<{ voucher: VoucherDTO }>().voucher;

      const bossSignRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${created.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          comment: '同意',
          signatureDataUrl: VALID_PNG_DATA_URL,
          version: finApproved.version,
        },
      });
      expect(bossSignRes.statusCode).toBe(200);
      const approved = bossSignRes.json<{ voucher: VoucherDTO }>().voucher;

      // HR cannot override approval timestamps (403)
      const hrForbidden = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${created.id}/print-preview?financeReviewedAtDisplay=2026-12-18%2009%3A30`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(hrForbidden.statusCode).toBe(403);

      // Future or invalid override rejected (400)
      const futureRes = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${created.id}/print-preview?bossSignedAtDisplay=2099-01-01%2010%3A00`,
        headers: { authorization: `Bearer ${fin.accessToken}` },
      });
      expect(futureRes.statusCode).toBe(400);

      // Valid finance override renders overridden timestamps in preview HTML
      const overridePreview = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${created.id}/print-preview?financeReviewedAtDisplay=2026-12-18%2009%3A30&bossSignedAtDisplay=2026-12-18%2014%3A15`,
        headers: { authorization: `Bearer ${fin.accessToken}` },
      });
      expect(overridePreview.statusCode).toBe(200);
      expect(overridePreview.body).toContain('2026-12-18 09:30');
      expect(overridePreview.body).toContain('2026-12-18 14:15');
      expect(overridePreview.body).not.toContain('出纳/打款复核');

      // Export PDF accepts override payload and succeeds without mutating DB timestamps
      const overrideExport = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${created.id}/export-pdf`,
        headers: { authorization: `Bearer ${fin.accessToken}` },
        payload: {
          paperSize: 'A4_PORTRAIT',
          includeAttachments: false,
          previewOnly: true,
          financeReviewedAtDisplay: '2026-12-18T09:30',
          bossSignedAtDisplay: '2026-12-18 14:15',
        },
      });
      expect(overrideExport.statusCode).toBe(200);
      expect(overrideExport.headers['content-type']).toBe('application/pdf');

      const afterRes = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${created.id}`,
        headers: { authorization: `Bearer ${fin.accessToken}` },
      });
      expect(afterRes.statusCode).toBe(200);
      const afterVoucher = afterRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(afterVoucher.financeReviewedAt).toBe(approved.financeReviewedAt);
      expect(afterVoucher.bossSignedAt).toBe(approved.bossSignedAt);
    } finally {
      await app.close();
    }
  }, 30000);
});
