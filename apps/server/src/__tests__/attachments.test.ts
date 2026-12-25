import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AttachmentDTO, VoucherDTO } from '@caiwutong/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { attachments } from '../db/schema.js';
import { DEMO_SEED_ACCOUNTS } from '../db/seed.js';
import {
  detectMagicMime,
  readPrivateFile,
  StorageValidationError,
} from '../services/storage.service.js';

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

const VALID_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  0x0e, 0x00, 0x00, 0x00,
]);

const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caiwutong-attachments-test-'));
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

interface MultipartPartInput {
  name: string;
  value?: string;
  filename?: string;
  contentType?: string;
  content?: Buffer;
}

function buildMultipartPayload(parts: MultipartPartInput[]): {
  payload: Buffer;
  contentType: string;
} {
  const boundary = '----CaiwutongTestBoundary7d9f2a';
  const chunks: Buffer[] = [];

  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (part.content !== undefined) {
      const filename = part.filename ?? 'upload.bin';
      const mime = part.contentType ?? 'application/octet-stream';
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${filename}"\r\n` +
            `Content-Type: ${mime}\r\n\r\n`,
        ),
      );
      chunks.push(part.content);
      chunks.push(Buffer.from('\r\n'));
    } else {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value ?? ''}\r\n`,
        ),
      );
    }
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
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

async function createExpenseDraft(
  app: Awaited<ReturnType<typeof buildApp>>,
  token: string,
  title = '测试报销附件单',
): Promise<VoucherDTO> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/vouchers',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      type: 'expense',
      department: '综合部',
      title,
      occurredDate: '2026-12-10',
      items: [
        {
          category: '办公费',
          description: '打印耗材',
          itemDate: '2026-12-10',
          amountCents: 25000,
        },
      ],
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ voucher: VoucherDTO }>().voucher;
}

describe('Private Attachments & Signature Storage Security', () => {
  it('detects magic bytes for JPEG, PNG, WebP, PDF and rejects invalid payloads', () => {
    expect(detectMagicMime(VALID_JPEG_BYTES)).toBe('image/jpeg');
    expect(detectMagicMime(VALID_PNG_BYTES)).toBe('image/png');
    expect(detectMagicMime(VALID_WEBP_BYTES)).toBe('image/webp');
    expect(detectMagicMime(VALID_PDF_BYTES)).toBe('application/pdf');

    expect(detectMagicMime(Buffer.from('<script>alert(1)</script>'))).toBeNull();
    expect(detectMagicMime(Buffer.from('GIF89a'))).toBeNull();
    expect(detectMagicMime(Buffer.alloc(0))).toBeNull();
  });

  it('guards readPrivateFile against path traversal and symlink escapes', async () => {
    const dataDir = createTempDir();
    const uploadsDir = path.join(dataDir, 'uploads', 'attachments');
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'outside.txt'), 'secret-data');
    fs.writeFileSync(path.join(uploadsDir, 'ok.png'), VALID_PNG_BYTES);

    const okBuf = await readPrivateFile(dataDir, 'attachments/ok.png');
    expect(okBuf.equals(VALID_PNG_BYTES)).toBe(true);

    await expect(readPrivateFile(dataDir, '../outside.txt')).rejects.toThrow(StorageValidationError);
    await expect(readPrivateFile(dataDir, 'attachments/../../outside.txt')).rejects.toThrow(
      StorageValidationError,
    );
    await expect(readPrivateFile(dataDir, '/etc/passwd')).rejects.toThrow(StorageValidationError);
    await expect(readPrivateFile(dataDir, 'attachments\\..\\outside.txt')).rejects.toThrow(
      StorageValidationError,
    );

    const symlinkPath = path.join(uploadsDir, 'escape-link.txt');
    fs.symlinkSync(path.join(dataDir, 'outside.txt'), symlinkPath);
    await expect(readPrivateFile(dataDir, 'attachments/escape-link.txt')).rejects.toThrow(
      StorageValidationError,
    );
  });

  it('rejects forged .jpg and .pdf uploads whose magic bytes fail validation (Review Focus #4)', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const voucher = await createExpenseDraft(app, hr.accessToken);

      const xssPayload = Buffer.from('<script>alert(1)</script>');

      const evilJpg = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'evil.jpg',
          contentType: 'image/jpeg',
          content: xssPayload,
        },
      ]);
      const resJpg = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': evilJpg.contentType,
        },
        payload: evilJpg.payload,
      });
      expect(resJpg.statusCode).toBe(400);

      const fakePdf = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'fake.pdf',
          contentType: 'application/pdf',
          content: xssPayload,
        },
      ]);
      const resPdf = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': fakePdf.contentType,
        },
        payload: fakePdf.payload,
      });
      expect(resPdf.statusCode).toBe(400);

      const mismatchPdf = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'disguised.pdf',
          contentType: 'application/pdf',
          content: VALID_PNG_BYTES,
        },
      ]);
      const resMismatch = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': mismatchPdf.contentType,
        },
        payload: mismatchPdf.payload,
      });
      expect(resMismatch.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('stores valid image + thumb and PDF to private uploads, and flags duplicate SHA-256 invoices', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const v1 = await createExpenseDraft(app, hr.accessToken, '报销单1');
      const v2 = await createExpenseDraft(app, hr.accessToken, '报销单2');

      // Upload PNG + JPEG thumb
      const imgMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: '发票照片.png',
          contentType: 'image/png',
          content: VALID_PNG_BYTES,
        },
        {
          name: 'thumb',
          filename: 'thumb.jpg',
          contentType: 'image/jpeg',
          content: VALID_JPEG_BYTES,
        },
      ]);
      const imgRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': imgMp.contentType,
        },
        payload: imgMp.payload,
      });
      expect(imgRes.statusCode).toBe(201);
      const imgBody = imgRes.json<{ attachment: AttachmentDTO; duplicateWarning: boolean }>();
      expect(imgBody.duplicateWarning).toBe(false);
      expect(imgBody.attachment.hasThumb).toBe(true);
      expect(imgBody.attachment.mimeType).toBe('image/png');

      // Verify private file and thumb download
      const fullDownload = await app.inject({
        method: 'GET',
        url: `/api/attachments/${imgBody.attachment.id}/file`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(fullDownload.statusCode).toBe(200);
      expect(fullDownload.headers['content-type']).toBe('image/png');
      expect(fullDownload.headers['x-content-type-options']).toBe('nosniff');
      expect(fullDownload.rawPayload.equals(VALID_PNG_BYTES)).toBe(true);

      const thumbDownload = await app.inject({
        method: 'GET',
        url: `/api/attachments/${imgBody.attachment.id}/file?thumb=true`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(thumbDownload.statusCode).toBe(200);
      expect(thumbDownload.headers['content-type']).toBe('image/jpeg');
      expect(thumbDownload.rawPayload.equals(VALID_JPEG_BYTES)).toBe(true);

      // Upload PDF #1
      const pdfMp1 = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'electronic-invoice.pdf',
          contentType: 'application/pdf',
          content: VALID_PDF_BYTES,
        },
      ]);
      const pdfRes1 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': pdfMp1.contentType,
        },
        payload: pdfMp1.payload,
      });
      expect(pdfRes1.statusCode).toBe(201);
      const pdfBody1 = pdfRes1.json<{ attachment: AttachmentDTO; duplicateWarning: boolean }>();
      expect(pdfBody1.duplicateWarning).toBe(false);
      expect(pdfBody1.attachment.mimeType).toBe('application/pdf');

      // Upload identical PDF #2 to another non-voided voucher -> duplicateWarning === true
      const pdfMp2 = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'duplicate-invoice.pdf',
          contentType: 'application/pdf',
          content: VALID_PDF_BYTES,
        },
      ]);
      const pdfRes2 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v2.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': pdfMp2.contentType,
        },
        payload: pdfMp2.payload,
      });
      expect(pdfRes2.statusCode).toBe(201);
      const pdfBody2 = pdfRes2.json<{ attachment: AttachmentDTO; duplicateWarning: boolean }>();
      expect(pdfBody2.duplicateWarning).toBe(true);
      expect(pdfBody2.attachment.duplicateWarning).toBe(true);
      expect(pdfBody2.attachment.fileHash).toBe(pdfBody1.attachment.fileHash);

      // Verify files actually exist inside `${dataDir}/uploads/`
      const uploadedFiles = fs.readdirSync(path.join(dataDir, 'uploads', 'attachments', v1.id));
      expect(uploadedFiles.length).toBeGreaterThanOrEqual(3); // png + thumb + pdf
    } finally {
      await app.close();
    }
  });

  it('enforces 401/403/200 isolation on attachments and signature PNG, plus role/status upload & delete rules', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const admin = await loginAs(app, 'admin');
      const hr1 = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // Create a second HR user to verify cross-HR isolation
      const createHr2 = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          username: 'hr2',
          password: 'Hr2Password!123',
          realName: '李四HR',
          roles: ['hr'],
        },
      });
      expect(createHr2.statusCode).toBe(201);
      const hr2 = await loginAs(app, 'hr2', 'Hr2Password!123');

      const voucher = await createExpenseDraft(app, hr1.accessToken, '审批全流程附件测试');

      // Upload invoice attachment as hr1
      const invMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'receipt.jpg',
          contentType: 'image/jpeg',
          content: VALID_JPEG_BYTES,
        },
      ]);
      const uploadRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr1.accessToken}`,
          'content-type': invMp.contentType,
        },
        payload: invMp.payload,
      });
      expect(uploadRes.statusCode).toBe(201);
      const invoiceAttId = uploadRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      // Non-owner HR or finance cannot upload invoice on hr1's voucher
      const hr2Upload = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr2.accessToken}`,
          'content-type': invMp.contentType,
        },
        payload: invMp.payload,
      });
      expect(hr2Upload.statusCode).toBe(403);

      const finUploadOtherInvoice = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${finance.accessToken}`,
          'content-type': invMp.contentType,
        },
        payload: invMp.payload,
      });
      expect(finUploadOtherInvoice.statusCode).toBe(403);

      const finDeleteOtherInvoice = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${invoiceAttId}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(finDeleteOtherInvoice.statusCode).toBe(403);

      // Finance CAN upload and delete invoice on their own draft voucher
      const finVoucher = await createExpenseDraft(app, finance.accessToken, '财务自提发票附件测试');
      const finOwnInvUpload = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${finVoucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${finance.accessToken}`,
          'content-type': invMp.contentType,
        },
        payload: invMp.payload,
      });
      expect(finOwnInvUpload.statusCode).toBe(201);
      const finOwnInvId = finOwnInvUpload.json<{ attachment: AttachmentDTO }>().attachment.id;
      const finOwnInvDelete = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${finOwnInvId}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(finOwnInvDelete.statusCode).toBe(200);

      // Finance cannot upload payment_receipt while voucher is still draft
      const receiptMp = buildMultipartPayload([
        { name: 'kind', value: 'payment_receipt' },
        {
          name: 'file',
          filename: 'bank-slip.png',
          contentType: 'image/png',
          content: VALID_PNG_BYTES,
        },
      ]);
      const earlyReceipt = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${finance.accessToken}`,
          'content-type': receiptMp.contentType,
        },
        payload: receiptMp.payload,
      });
      expect(earlyReceipt.statusCode).toBe(409);

      // Unauthenticated file access -> 401
      const unauthFile = await app.inject({
        method: 'GET',
        url: `/api/attachments/${invoiceAttId}/file`,
      });
      expect(unauthFile.statusCode).toBe(401);

      const unauthSig = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucher.id}/signature`,
      });
      expect(unauthSig.statusCode).toBe(401);

      // Non-owner HR file access -> 403
      const hr2File = await app.inject({
        method: 'GET',
        url: `/api/attachments/${invoiceAttId}/file`,
        headers: { authorization: `Bearer ${hr2.accessToken}` },
      });
      expect(hr2File.statusCode).toBe(403);

      // Owner HR, Finance, Boss file access -> 200
      for (const actor of [hr1, finance, boss]) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/attachments/${invoiceAttId}/file`,
          headers: { authorization: `Bearer ${actor.accessToken}` },
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('image/jpeg');
        expect(res.headers['x-content-type-options']).toBe('nosniff');
      }

      // Advance voucher: submit -> finance approve -> boss sign
      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/submit`,
        headers: { authorization: `Bearer ${hr1.accessToken}` },
        payload: { version: 1 },
      });
      expect(submitRes.statusCode).toBe(200);

      // Deleting invoice once submitted is blocked (409)
      const delSubmitted = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${invoiceAttId}`,
        headers: { authorization: `Bearer ${hr1.accessToken}` },
      });
      expect(delSubmitted.statusCode).toBe(409);

      const finApprove = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: 2 },
      });
      expect(finApprove.statusCode).toBe(200);

      const bossSign = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: { action: 'approve', version: 3, signatureDataUrl: VALID_PNG_DATA_URL },
      });
      expect(bossSign.statusCode).toBe(200);

      // Signature PNG access control: hr2 -> 403; hr1/finance/boss -> 200 image/png
      const hr2Sig = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${voucher.id}/signature`,
        headers: { authorization: `Bearer ${hr2.accessToken}` },
      });
      expect(hr2Sig.statusCode).toBe(403);

      for (const actor of [hr1, finance, boss]) {
        const sigRes = await app.inject({
          method: 'GET',
          url: `/api/vouchers/${voucher.id}/signature`,
          headers: { authorization: `Bearer ${actor.accessToken}` },
        });
        expect(sigRes.statusCode).toBe(200);
        expect(sigRes.headers['content-type']).toBe('image/png');
        expect(sigRes.headers['x-content-type-options']).toBe('nosniff');
        expect(sigRes.rawPayload.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(
          true,
        );
      }

      // Finance can upload payment_receipt once approved
      const finReceiptRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${finance.accessToken}`,
          'content-type': receiptMp.contentType,
        },
        payload: receiptMp.payload,
      });
      expect(finReceiptRes.statusCode).toBe(201);
      const receiptId = finReceiptRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      // HR cannot delete payment_receipt (403); Finance can delete it (200)
      const hrDelReceipt = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${receiptId}`,
        headers: { authorization: `Bearer ${hr1.accessToken}` },
      });
      expect(hrDelReceipt.statusCode).toBe(403);

      const finDelReceipt = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${receiptId}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(finDelReceipt.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('supports WebP, excludes voided vouchers from duplicate invoice check, and enforces 15MB limit', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const vVoid = await createExpenseDraft(app, hr.accessToken, '作废单据');
      const vFresh = await createExpenseDraft(app, hr.accessToken, '新单据');

      // Upload PDF to vVoid, then void vVoid
      const pdfMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'void-test.pdf',
          contentType: 'application/pdf',
          content: VALID_PDF_BYTES,
        },
      ]);
      const upVoid = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${vVoid.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': pdfMp.contentType,
        },
        payload: pdfMp.payload,
      });
      expect(upVoid.statusCode).toBe(201);
      expect(upVoid.json<{ duplicateWarning: boolean }>().duplicateWarning).toBe(false);

      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${vVoid.id}/void`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: 1 },
      });
      expect(voidRes.statusCode).toBe(200);

      // Same PDF on vFresh should NOT trigger duplicateWarning because vVoid is voided
      const upFresh = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${vFresh.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': pdfMp.contentType,
        },
        payload: pdfMp.payload,
      });
      expect(upFresh.statusCode).toBe(201);
      expect(upFresh.json<{ duplicateWarning: boolean }>().duplicateWarning).toBe(false);

      // WebP upload + serve
      const webpMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'scan.webp',
          contentType: 'image/webp',
          content: VALID_WEBP_BYTES,
        },
      ]);
      const webpRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${vFresh.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': webpMp.contentType,
        },
        payload: webpMp.payload,
      });
      expect(webpRes.statusCode).toBe(201);
      const webpId = webpRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      const webpGet = await app.inject({
        method: 'GET',
        url: `/api/attachments/${webpId}/file`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(webpGet.statusCode).toBe(200);
      expect(webpGet.headers['content-type']).toBe('image/webp');

      // Oversized (> 15MB) rejected
      const oversizedBuf = Buffer.concat([VALID_PDF_BYTES, Buffer.alloc(15 * 1024 * 1024 + 1024)]);
      const bigMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'huge.pdf',
          contentType: 'application/pdf',
          content: oversizedBuf,
        },
      ]);
      const bigRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${vFresh.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': bigMp.contentType,
        },
        payload: bigMp.payload,
      });
      expect([400, 413]).toContain(bigRes.statusCode);
    } finally {
      await app.close();
    }
  });

  it('rejects unauthorized or voided attachment uploads before buffering multipart body and handles DELETE StorageValidationError gracefully', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const boss = await loginAs(app, 'boss');
      const voucher = await createExpenseDraft(app, hr.accessToken, '早拦截与删除容错测试');

      // Upload valid attachment first
      const validMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'receipt.png',
          contentType: 'image/png',
          content: VALID_PNG_BYTES,
        },
      ]);
      const upRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': validMp.contentType,
        },
        payload: validMp.payload,
      });
      expect(upRes.statusCode).toBe(201);
      const attId = upRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      // Corrupt attachment storagePath in DB to trigger StorageValidationError on DELETE
      app.appDb.db
        .update(attachments)
        .set({ storagePath: '../outside.png' })
        .where(eq(attachments.id, attId))
        .run();

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${attId}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json()).toEqual({ deleted: true, id: attId });

      // Unauthorized caller (boss) with malformed multipart body is rejected 403 BEFORE parsing multipart
      const forbiddenEarly = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${boss.accessToken}`,
          'content-type': 'multipart/form-data; boundary=----broken',
        },
        payload: Buffer.from('not-valid-multipart-stream'),
      });
      expect(forbiddenEarly.statusCode).toBe(403);

      // Voided voucher with malformed multipart body is rejected 409 BEFORE parsing multipart
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/void`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: voucher.version },
      });
      expect(voidRes.statusCode).toBe(200);

      const voidedEarly = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': 'multipart/form-data; boundary=----broken',
        },
        payload: Buffer.from('not-valid-multipart-stream'),
      });
      expect(voidedEarly.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it('allows rd role to upload/read/delete own invoice attachment and blocks payment_receipt or other users assets', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const rd = await loginAs(app, 'rd');

      const rdVoucher = await createExpenseDraft(app, rd.accessToken, '研发部发票附件权限测试');
      const hrVoucher = await createExpenseDraft(app, hr.accessToken, '行政发票附件隔离测试');

      const invoiceMp = buildMultipartPayload([
        { name: 'kind', value: 'invoice' },
        {
          name: 'file',
          filename: 'rd-invoice.png',
          contentType: 'image/png',
          content: VALID_PNG_BYTES,
        },
      ]);

      // rd can upload own invoice
      const rdUpRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${rdVoucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${rd.accessToken}`,
          'content-type': invoiceMp.contentType,
        },
        payload: invoiceMp.payload,
      });
      expect(rdUpRes.statusCode).toBe(201);
      const rdAttId = rdUpRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      // rd can read own invoice file
      const rdReadRes = await app.inject({
        method: 'GET',
        url: `/api/attachments/${rdAttId}/file`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
      });
      expect(rdReadRes.statusCode).toBe(200);

      // rd cannot upload payment_receipt
      const receiptMp = buildMultipartPayload([
        { name: 'kind', value: 'payment_receipt' },
        {
          name: 'file',
          filename: 'receipt.png',
          contentType: 'image/png',
          content: VALID_PNG_BYTES,
        },
      ]);
      const rdReceiptRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${rdVoucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${rd.accessToken}`,
          'content-type': receiptMp.contentType,
        },
        payload: receiptMp.payload,
      });
      expect(rdReceiptRes.statusCode).toBe(403);

      // hr uploads on hrVoucher -> rd cannot read or delete hr's attachment, nor upload onto hrVoucher
      const hrUpRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrVoucher.id}/attachments`,
        headers: {
          authorization: `Bearer ${hr.accessToken}`,
          'content-type': invoiceMp.contentType,
        },
        payload: invoiceMp.payload,
      });
      expect(hrUpRes.statusCode).toBe(201);
      const hrAttId = hrUpRes.json<{ attachment: AttachmentDTO }>().attachment.id;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/vouchers/${hrVoucher.id}/attachments`,
            headers: {
              authorization: `Bearer ${rd.accessToken}`,
              'content-type': invoiceMp.contentType,
            },
            payload: invoiceMp.payload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/attachments/${hrAttId}/file`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/attachments/${hrAttId}`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
          })
        ).statusCode,
      ).toBe(403);

      // rd can delete own invoice
      const rdDelRes = await app.inject({
        method: 'DELETE',
        url: `/api/attachments/${rdAttId}`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
      });
      expect(rdDelRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
