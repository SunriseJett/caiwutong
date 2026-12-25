import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VoucherDTO, VoucherStatus } from '@caiwutong/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { DEMO_SEED_ACCOUNTS } from '../db/seed.js';
import { systemSettings, vouchers } from '../db/schema.js';
import { generateVoucherNo } from '../services/voucher.service.js';

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caiwutong-vouchers-test-'));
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

describe('Voucher Lifecycle, Optimistic Locking, Anti-Self-Approval & Ledger Export', () => {
  it('creates expense, travel, and payment vouchers with atomic sequential FY/CL/FK voucher numbers', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const occurredDate = '2026-12-10';

      // Direct unit check on generateVoucherNo
      const previewNo = generateVoucherNo(app.appDb, 'expense', occurredDate);
      expect(previewNo).toBe('FY-20261210-001');

      const exp1 = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '办公用品采购1',
          occurredDate,
          items: [
            {
              category: '办公费',
              description: '中性笔与打印纸',
              itemDate: occurredDate,
              amountCents: 12500,
            },
          ],
          formData: { actualClaimant: '张敏' },
        },
      });
      expect(exp1.statusCode).toBe(201);
      const vExp1 = exp1.json<{ voucher: VoucherDTO }>().voucher;
      expect(vExp1.voucherNo).toBe('FY-20261210-001');
      expect(vExp1.status).toBe('draft');
      expect(vExp1.totalAmountCents).toBe(12500);
      expect(vExp1.totalAmountUpper).toBe('壹佰贰拾伍元整');
      expect(vExp1.version).toBe(1);

      const exp2 = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '办公用品采购2',
          occurredDate,
          submitImmediately: true,
          items: [
            {
              category: '快递费',
              description: '同城闪送',
              itemDate: occurredDate,
              amountCents: 3500,
            },
          ],
        },
      });
      expect(exp2.statusCode).toBe(201);
      const vExp2 = exp2.json<{ voucher: VoucherDTO }>().voucher;
      expect(vExp2.voucherNo).toBe('FY-20261210-002');
      expect(vExp2.status).toBe('pending_finance');
      expect(vExp2.approvalLogs).toHaveLength(1);
      expect(vExp2.approvalLogs![0]!.action).toBe('submit');

      const travelRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'travel',
          department: '商务拓展部',
          title: '杭州出差',
          occurredDate,
          items: [
            {
              category: '高铁',
              description: '二等座往返',
              itemDate: occurredDate,
              amountCents: 45000,
            },
          ],
          formData: {
            actualTraveler: '张敏',
            destination: '杭州',
            preBorrowedCents: 10000,
          },
        },
      });
      expect(travelRes.statusCode).toBe(201);
      const vTravel = travelRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(vTravel.voucherNo).toBe('CL-20261210-001');
      expect(vTravel.formData['netPayableCents']).toBe(35000);

      // Payment loan without expectedRepayDate must fail validation
      const badPaymentRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'payment',
          department: '商务拓展部',
          title: '出差借款',
          occurredDate,
          items: [
            {
              category: '借款',
              description: '差旅备用金',
              itemDate: occurredDate,
              amountCents: 50000,
            },
          ],
          formData: {
            paymentType: 'loan',
            payeeName: '张敏',
          },
        },
      });
      expect(badPaymentRes.statusCode).toBe(400);

      const paymentRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'payment',
          department: '商务拓展部',
          title: '出差借款',
          occurredDate,
          items: [
            {
              category: '借款',
              description: '差旅备用金',
              itemDate: occurredDate,
              amountCents: 50000,
            },
          ],
          formData: {
            paymentType: 'loan',
            payeeName: '张敏',
            expectedRepayDate: '2026-12-31',
          },
        },
      });
      expect(paymentRes.statusCode).toBe(201);
      expect(paymentRes.json<{ voucher: VoucherDTO }>().voucher.voucherNo).toBe('FK-20261210-001');
    } finally {
      await app.close();
    }
  });

  it('prevents duplicate approval on concurrent boss-sign calls using optimistic locking (Review Focus #3)', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '市场部',
          title: '并发签批测试单',
          occurredDate: '2026-12-11',
          submitImmediately: true,
          items: [
            {
              category: '印刷费',
              description: '宣传册印刷',
              itemDate: '2026-12-11',
              amountCents: 88000,
            },
          ],
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json<{ voucher: VoucherDTO }>().voucher;

      const finRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${created.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          action: 'approve',
          version: created.version,
          comment: '审核通过',
        },
      });
      expect(finRes.statusCode).toBe(200);
      const pendingBossVoucher = finRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(pendingBossVoucher.status).toBe('pending_boss');

      // Invalid PNG signature must be rejected with 400
      const invalidSigRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${created.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'approve',
          version: pendingBossVoucher.version,
          signatureDataUrl: 'data:image/png;base64,bm90LWEtcG5n',
        },
      });
      expect(invalidSigRes.statusCode).toBe(400);

      // Concurrent boss-sign with identical version
      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/vouchers/${created.id}/boss-sign`,
          headers: { authorization: `Bearer ${boss.accessToken}` },
          payload: {
            action: 'approve',
            version: pendingBossVoucher.version,
            signatureDataUrl: VALID_PNG_DATA_URL,
            comment: '同意',
          },
        }),
        app.inject({
          method: 'POST',
          url: `/api/vouchers/${created.id}/boss-sign`,
          headers: { authorization: `Bearer ${boss.accessToken}` },
          payload: {
            action: 'approve',
            version: pendingBossVoucher.version,
            signatureDataUrl: VALID_PNG_DATA_URL,
            comment: '同意',
          },
        }),
      ]);

      const codes = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
      expect(codes).toEqual([200, 409]);

      const winner = r1.statusCode === 200 ? r1 : r2;
      const approvedVoucher = winner.json<{ voucher: VoucherDTO }>().voucher;
      expect(approvedVoucher.status).toBe('approved');
      expect(approvedVoucher.version).toBe(pendingBossVoucher.version + 1);
      expect(approvedVoucher.hasBossSignature).toBe(true);

      const sigFilePath = path.join(dataDir, 'uploads', 'signatures', `${created.id}.png`);
      expect(fs.existsSync(sigFilePath)).toBe(true);
      const bytes = fs.readFileSync(sigFilePath);
      expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    } finally {
      await app.close();
    }
  });

  it('returns the boss own latest signature for reuse via /api/me/last-signature', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // 1. Boss has no persisted signature file initially (seed vouchers have bossSignaturePath = null)
      const initialRes = await app.inject({
        method: 'GET',
        url: '/api/me/last-signature',
        headers: { authorization: `Bearer ${boss.accessToken}` },
      });
      expect(initialRes.statusCode).toBe(200);
      expect(initialRes.json<{ lastSignature: unknown }>().lastSignature).toBeNull();

      // 2. Finance -> 403, unauthenticated -> 401
      const finResForbidden = await app.inject({
        method: 'GET',
        url: '/api/me/last-signature',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(finResForbidden.statusCode).toBe(403);

      const unauthRes = await app.inject({
        method: 'GET',
        url: '/api/me/last-signature',
      });
      expect(unauthRes.statusCode).toBe(401);

      const createAndForward = async (title: string): Promise<VoucherDTO> => {
        const createRes = await app.inject({
          method: 'POST',
          url: '/api/vouchers',
          headers: { authorization: `Bearer ${hr.accessToken}` },
          payload: {
            type: 'expense',
            department: '行政部',
            title,
            occurredDate: '2026-12-12',
            submitImmediately: true,
            items: [
              {
                category: '办公费',
                description: title,
                itemDate: '2026-12-12',
                amountCents: 10000,
              },
            ],
          },
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json<{ voucher: VoucherDTO }>().voucher;

        const finRes = await app.inject({
          method: 'POST',
          url: `/api/vouchers/${created.id}/finance-review`,
          headers: { authorization: `Bearer ${finance.accessToken}` },
          payload: {
            action: 'approve',
            version: created.version,
            comment: '初审通过',
          },
        });
        expect(finRes.statusCode).toBe(200);
        return finRes.json<{ voucher: VoucherDTO }>().voucher;
      };

      // 3. Sign first voucher and verify /api/me/last-signature returns it
      const v1 = await createAndForward('上次签名测试单1');
      const sign1Res = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          version: v1.version,
          signatureDataUrl: VALID_PNG_DATA_URL,
        },
      });
      expect(sign1Res.statusCode).toBe(200);

      const after1Res = await app.inject({
        method: 'GET',
        url: '/api/me/last-signature',
        headers: { authorization: `Bearer ${boss.accessToken}` },
      });
      expect(after1Res.statusCode).toBe(200);
      const after1 = after1Res.json<{
        lastSignature: { signatureDataUrl: string; signedAt: string | null; voucherNo: string } | null;
      }>().lastSignature;
      expect(after1).not.toBeNull();
      expect(after1?.signatureDataUrl).toBe(VALID_PNG_DATA_URL);
      expect(after1?.voucherNo).toBe(v1.voucherNo);

      // Ensure strictly later bossSignedAt timestamp for deterministic fallback test
      await new Promise((resolve) => setTimeout(resolve, 10));

      // 4. Sign second voucher by reusing the returned signatureDataUrl
      const v2 = await createAndForward('上次签名测试单2');
      const sign2Res = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v2.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          version: v2.version,
          signatureDataUrl: after1!.signatureDataUrl,
        },
      });
      expect(sign2Res.statusCode).toBe(200);
      const v2Approved = sign2Res.json<{ voucher: VoucherDTO }>().voucher;
      expect(v2Approved.status).toBe('approved');
      const v2SigPath = path.join(dataDir, 'uploads', 'signatures', `${v2.id}.png`);
      expect(fs.existsSync(v2SigPath)).toBe(true);

      // 5. Removing v2's signature file causes graceful fallback to v1
      fs.rmSync(v2SigPath);
      const fallbackRes = await app.inject({
        method: 'GET',
        url: '/api/me/last-signature',
        headers: { authorization: `Bearer ${boss.accessToken}` },
      });
      expect(fallbackRes.statusCode).toBe(200);
      const fallback = fallbackRes.json<{
        lastSignature: { signatureDataUrl: string; signedAt: string | null; voucherNo: string } | null;
      }>().lastSignature;
      expect(fallback?.voucherNo).toBe(v1.voucherNo);
      expect(fallback?.signatureDataUrl).toBe(VALID_PNG_DATA_URL);
    } finally {
      await app.close();
    }
  });

  it('freezes PATCH after submit with 409 and allows applicant edit and resubmit after rejection (Review Focus #3)', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '行政部',
          title: '冻结测试报销单',
          occurredDate: '2026-12-11',
          items: [
            {
              category: '办公费',
              description: '初始明细',
              itemDate: '2026-12-11',
              amountCents: 10000,
            },
          ],
        },
      });
      const draftVoucher = createRes.json<{ voucher: VoucherDTO }>().voucher;

      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draftVoucher.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: draftVoucher.version },
      });
      expect(submitRes.statusCode).toBe(200);
      const pendingVoucher = submitRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(pendingVoucher.status).toBe('pending_finance');

      // PATCH while pending_finance must return 409
      const frozenPatch = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${draftVoucher.id}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          title: '试图篡改金额',
          items: [
            {
              category: '办公费',
              description: '篡改后',
              itemDate: '2026-12-11',
              amountCents: 999900,
            },
          ],
        },
      });
      expect(frozenPatch.statusCode).toBe(409);

      // Finance rejects back to rejected
      const rejectRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draftVoucher.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          action: 'reject',
          version: pendingVoucher.version,
          comment: '缺少明细说明，请补充',
        },
      });
      expect(rejectRes.statusCode).toBe(200);
      const rejectedVoucher = rejectRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(rejectedVoucher.status).toBe('rejected');

      // Non-applicant cannot PATCH rejected voucher
      const nonOwnerPatch = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${draftVoucher.id}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { title: '越权修改' },
      });
      expect(nonOwnerPatch.statusCode).toBe(403);

      // Applicant modifies rejected voucher
      const editRes = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${draftVoucher.id}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          title: '冻结测试报销单（已补充明细）',
          version: rejectedVoucher.version,
          items: [
            {
              category: '办公费',
              description: 'A4纸2箱',
              itemDate: '2026-12-11',
              amountCents: 20000,
            },
          ],
        },
      });
      expect(editRes.statusCode).toBe(200);
      const editedVoucher = editRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(editedVoucher.totalAmountCents).toBe(20000);
      expect(editedVoucher.totalAmountUpper).toBe('贰佰元整');

      // Applicant resubmits back to pending_finance
      const resubmitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draftVoucher.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: editedVoucher.version, comment: '已补充完成' },
      });
      expect(resubmitRes.statusCode).toBe(200);
      const resubmitted = resubmitRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(resubmitted.status).toBe('pending_finance');
      expect(resubmitted.approvalLogs!.map((l) => l.action)).toEqual([
        'submit',
        'finance_reject',
        'submit',
      ]);
    } finally {
      await app.close();
    }
  });

  it('forbids self-approval with 403 when user holds both hr and finance roles', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const admin = await loginAs(app, 'admin');

      // Create dual-role user (hr + finance)
      const createUserRes = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          username: 'hr_fin_dual',
          password: 'password123',
          realName: '双角色员工',
          roles: ['hr', 'finance'],
        },
      });
      expect(createUserRes.statusCode).toBe(201);

      const dualUser = await loginAs(app, 'hr_fin_dual', 'password123');

      const createVoucherRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${dualUser.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '自审拦截测试',
          occurredDate: '2026-12-11',
          submitImmediately: true,
          items: [
            {
              category: '差旅',
              description: '市内交通费',
              itemDate: '2026-12-11',
              amountCents: 5000,
            },
          ],
        },
      });
      expect(createVoucherRes.statusCode).toBe(201);
      const voucher = createVoucherRes.json<{ voucher: VoucherDTO }>().voucher;

      const selfReviewRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/finance-review`,
        headers: { authorization: `Bearer ${dualUser.accessToken}` },
        payload: {
          action: 'approve',
          version: voucher.version,
          comment: '尝试自审',
        },
      });
      expect(selfReviewRes.statusCode).toBe(403);

      // When allowSelfApproval is turned on in system_settings, self-approval is permitted
      app.appDb.db
        .update(systemSettings)
        .set({ value: 'true', updatedAt: new Date().toISOString() })
        .where(eq(systemSettings.key, 'allowSelfApproval'))
        .run();

      const allowedSelfReview = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${voucher.id}/finance-review`,
        headers: { authorization: `Bearer ${dualUser.accessToken}` },
        payload: {
          action: 'approve',
          version: voucher.version,
          comment: '开启自审后通过',
        },
      });
      expect(allowedSelfReview.statusCode).toBe(200);
      expect(allowedSelfReview.json<{ voucher: VoucherDTO }>().voucher.status).toBe('pending_boss');
    } finally {
      await app.close();
    }
  });

  it('completes negative net payable travel voucher lifecycle and exports UTF-8 BOM CSV ledger', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // 300.00 total, 500.00 pre-borrowed => -200.00 net payable
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'travel',
          department: '交付部',
          title: '=SUM(A1:A2) 差旅退余款测试',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '交通',
              description: '大巴车费',
              itemDate: '2026-12-12',
              amountCents: 12000,
            },
            {
              category: '住宿',
              description: '快捷酒店1晚',
              itemDate: '2026-12-12',
              amountCents: 18000,
            },
          ],
          formData: {
            actualTraveler: '张敏',
            destination: '苏州',
            preBorrowedCents: 50000,
            remark: '余款200元已退回公户',
          },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const v1 = createRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(v1.totalAmountCents).toBe(30000);
      expect(v1.formData['netPayableCents']).toBe(-20000);

      const finRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: v1.version, comment: '退余款核对无误' },
      });
      expect(finRes.statusCode).toBe(200);
      const v2 = finRes.json<{ voucher: VoucherDTO }>().voucher;

      const bossRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          version: v2.version,
          signatureDataUrl: VALID_PNG_DATA_URL,
          comment: '同意冲账并退回余款',
        },
      });
      expect(bossRes.statusCode).toBe(200);
      const v3 = bossRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(v3.status).toBe('approved');
      expect(v3.approvalLogs!.map((l) => l.action)).toEqual([
        'submit',
        'finance_approve',
        'boss_sign',
      ]);

      // mark-paid workflow route has been removed
      const paidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/mark-paid`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          version: v3.version,
          paymentRefNo: 'REFUND-20261222-001',
        },
      });
      expect(paidRes.statusCode).toBe(404);

      // HR cannot export full ledger
      const hrExportRes = await app.inject({
        method: 'GET',
        url: '/api/ledger/export',
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(hrExportRes.statusCode).toBe(403);

      // Finance exports CSV with UTF-8 BOM and exact numeric amounts
      const exportRes = await app.inject({
        method: 'GET',
        url: '/api/ledger/export?type=travel&status=approved',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(exportRes.statusCode).toBe(200);
      expect(exportRes.headers['content-type']).toContain('text/csv');
      expect(exportRes.headers['content-type']).toContain('utf-8');

      const csvText = exportRes.body;
      expect(csvText.startsWith('\uFEFF')).toBe(true);
      const lines = csvText.slice(1).trim().split(/\r?\n/);
      expect(lines.length).toBe(2);

      const header = lines[0]!;
      expect(header).toContain('费用总额');
      expect(header).toContain('预借抵扣');
      expect(header).toContain('实付/应退净额');
      expect(header).toContain('批准/归档时间');

      const dataRow = lines[1]!;
      expect(dataRow).toContain(v3.voucherNo);
      expect(dataRow).toContain('300.00');
      expect(dataRow).toContain('500.00');
      expect(dataRow).toContain('-200.00');
      // Formula injection in title is neutralized
      expect(dataRow).toContain("'=SUM(A1:A2)");
      // Negative net amount is NOT corrupted by formula neutralization
      expect(dataRow).not.toContain("'-200.00");
    } finally {
      await app.close();
    }
  });

  it('throttles remind calls within 30 minutes with 429 without bumping version, and supports ?type=payment&status=approved&mine=true', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // 1. Create a pending_finance voucher and test remind throttle
      const expRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '行政部',
          title: '催办节流测试',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '办公费',
              description: '办公设备维修',
              itemDate: '2026-12-12',
              amountCents: 15000,
            },
          ],
        },
      });
      const expVoucher = expRes.json<{ voucher: VoucherDTO }>().voucher;

      const remind1 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${expVoucher.id}/remind`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { comment: '请尽快审核' },
      });
      expect(remind1.statusCode).toBe(200);
      expect(remind1.json<{ voucher: VoucherDTO }>().voucher.version).toBe(expVoucher.version);

      const remind2 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${expVoucher.id}/remind`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {},
      });
      expect(remind2.statusCode).toBe(429);

      // Backdate lastRemindedAt by 31 minutes -> remind succeeds again
      const pastIso = new Date(Date.now() - 31 * 60 * 1000).toISOString();
      app.appDb.db
        .update(vouchers)
        .set({ lastRemindedAt: pastIso })
        .where(eq(vouchers.id, expVoucher.id))
        .run();

      const remind3 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${expVoucher.id}/remind`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(remind3.statusCode).toBe(200);

      // 2. Test approved loan voucher query ?type=payment&status=approved&mine=true and statusCounts
      const hrLoanCreate = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'payment',
          department: '行政部',
          title: '张敏备用金借款',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '借款',
              description: '项目差旅借款',
              itemDate: '2026-12-12',
              amountCents: 200000,
            },
          ],
          formData: {
            paymentType: 'loan',
            payeeName: '张敏',
            expectedRepayDate: '2027-01-15',
          },
        },
      });
      const hrLoan = hrLoanCreate.json<{ voucher: VoucherDTO }>().voucher;

      const finLoanReview = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrLoan.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: hrLoan.version },
      });
      const bossLoanSign = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrLoan.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'approve',
          version: finLoanReview.json<{ voucher: VoucherDTO }>().voucher.version,
          signatureDataUrl: VALID_PNG_DATA_URL,
        },
      });
      expect(bossLoanSign.statusCode).toBe(200);
      expect(bossLoanSign.json<{ voucher: VoucherDTO }>().voucher.status).toBe('approved');

      // Boss (not hr/finance) gets 403 on POST/PATCH/submit/void voucher endpoints
      const bossCreateBlocked = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          type: 'payment',
          department: '财务部',
          title: '老板直接建单应被拦截',
          occurredDate: '2026-12-12',
          items: [
            {
              category: '对公付款',
              description: '税控盘服务费',
              itemDate: '2026-12-12',
              amountCents: 28000,
            },
          ],
          formData: { paymentType: 'vendor_payment', payeeName: '航天信息' },
        },
      });
      expect(bossCreateBlocked.statusCode).toBe(403);

      const bossPatchBlocked = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${hrLoan.id}`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: { title: '越权修改' },
      });
      expect(bossPatchBlocked.statusCode).toBe(403);

      const bossSubmitBlocked = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrLoan.id}/submit`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
      });
      expect(bossSubmitBlocked.statusCode).toBe(403);

      const bossVoidBlocked = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrLoan.id}/void`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
      });
      expect(bossVoidBlocked.statusCode).toBe(403);

      // Finance can create/update/submit/void own vouchers, while ownership still blocks editing HR's voucher
      const finCreateRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          type: 'payment',
          department: '财务部',
          title: '财务新建税控盘费用',
          occurredDate: '2026-12-12',
          submitImmediately: false,
          items: [
            {
              category: '对公付款',
              description: '税控盘服务费',
              itemDate: '2026-12-12',
              amountCents: 28000,
            },
          ],
          formData: { paymentType: 'vendor_payment', payeeName: '航天信息' },
        },
      });
      expect(finCreateRes.statusCode).toBe(201);
      const finDraft = finCreateRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(finDraft.applicantId).toBe(finance.userId);

      const finPatchOwn = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${finDraft.id}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { title: '财务新建税控盘费用（已更新）', version: finDraft.version },
      });
      expect(finPatchOwn.statusCode).toBe(200);

      const finVoidOwn = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${finDraft.id}/void`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { version: finPatchOwn.json<{ voucher: VoucherDTO }>().voucher.version },
      });
      expect(finVoidOwn.statusCode).toBe(200);

      const finPatchHrBlocked = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${hrLoan.id}`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { title: '越权修改HR单据' },
      });
      expect(finPatchHrBlocked.statusCode).toBe(403);

      const finSubmitHrBlocked = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrLoan.id}/submit`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(finSubmitHrBlocked.statusCode).toBe(403);

      const finVoidHrBlocked = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrLoan.id}/void`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(finVoidHrBlocked.statusCode).toBe(403);

      const finCreateSubmitRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          type: 'expense',
          department: '财务部',
          title: '财务自提待审单',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '办公费',
              description: '凭证装订线',
              itemDate: '2026-12-12',
              amountCents: 3500,
            },
          ],
        },
      });
      expect(finCreateSubmitRes.statusCode).toBe(201);
      const finPending = finCreateSubmitRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(finPending.status).toBe('pending_finance');

      // Anti-self-approval remains enforced by default
      const finSelfApprove = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${finPending.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: finPending.version },
      });
      expect(finSelfApprove.statusCode).toBe(403);

      const hrLoansQuery = await app.inject({
        method: 'GET',
        url: '/api/vouchers?type=payment&status=approved&mine=true',
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(hrLoansQuery.statusCode).toBe(200);
      const hrLoansBody = hrLoansQuery.json<{
        items: VoucherDTO[];
        total: number;
        statusCounts: Record<VoucherStatus, number>;
      }>();
      expect(hrLoansBody.items).toHaveLength(1);
      expect(hrLoansBody.items[0]!.id).toBe(hrLoan.id);
      expect(hrLoansBody.statusCounts.approved).toBe(1);

      const financeMineLoansQuery = await app.inject({
        method: 'GET',
        url: '/api/vouchers?type=payment&status=approved&mine=true',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(financeMineLoansQuery.statusCode).toBe(200);
      expect(financeMineLoansQuery.json<{ items: VoucherDTO[] }>().items).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('supports voiding draft/rejected vouchers, enforces GET :id RBAC, filters list queries, and invokes notifyQueue hook safely', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });
    const capturedEvents: Array<{ event: string; voucherId: string; toStatus: string }> = [];
    app.notifyQueue = {
      enqueue: async (evt) => {
        capturedEvents.push({
          event: evt.event,
          voucherId: evt.voucherId,
          toStatus: evt.toStatus,
        });
        throw new Error('simulated queue failure');
      },
    };

    try {
      const admin = await loginAs(app, 'admin');
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');

      // Second HR user creates a voucher; HR-only cannot view it via GET /api/vouchers/:id
      const createHr2Res = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          username: 'hr2_scope',
          password: 'password123',
          realName: '二号行政',
          roles: ['hr'],
        },
      });
      expect(createHr2Res.statusCode).toBe(201);
      const hr2 = await loginAs(app, 'hr2_scope', 'password123');

      const hr2DraftRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr2.accessToken}` },
        payload: {
          type: 'expense',
          department: '研发部',
          title: '研发专属机票报销',
          occurredDate: '2026-12-15',
          items: [
            {
              category: '机票',
              description: '北京出差',
              itemDate: '2026-12-15',
              amountCents: 120000,
            },
          ],
        },
      });
      expect(hr2DraftRes.statusCode).toBe(201);
      const hr2Draft = hr2DraftRes.json<{ voucher: VoucherDTO }>().voucher;

      const hrGetOtherRes = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${hr2Draft.id}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(hrGetOtherRes.statusCode).toBe(403);

      // HR creates a draft voucher, voids it, and cannot void a submitted one
      const hrDraftRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '行政部',
          title: '误填报销单作废测试',
          occurredDate: '2026-12-16',
          items: [
            {
              category: '办公费',
              description: '测试',
              itemDate: '2026-12-16',
              amountCents: 5000,
            },
          ],
        },
      });
      const hrDraft = hrDraftRes.json<{ voucher: VoucherDTO }>().voucher;

      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${hrDraft.id}/void`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: hrDraft.version, comment: '填写重复，作废' },
      });
      expect(voidRes.statusCode).toBe(200);
      const voided = voidRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(voided.status).toBe('voided');
      expect(voided.approvalLogs!.map((l) => l.action)).toEqual(['void']);

      // Search with q and date range as finance
      const searchRes = await app.inject({
        method: 'GET',
        url: '/api/vouchers?q=研发专属机票&fromDate=2026-12-15&toDate=2026-12-15',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(searchRes.statusCode).toBe(200);
      const searchBody = searchRes.json<{ items: VoucherDTO[] }>();
      expect(searchBody.items).toHaveLength(1);
      expect(searchBody.items[0]!.id).toBe(hr2Draft.id);

      // Wait a microtask tick to ensure queueMicrotask hook executed without crashing
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(capturedEvents).toContainEqual({
        event: 'void',
        voucherId: hrDraft.id,
        toStatus: 'voided',
      });
    } finally {
      await app.close();
    }
  });

  it('does not commit approved status or bossSignaturePath when bossSign fails to write signature PNG to disk', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '行政部',
          title: '签名落盘原子性测试',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '办公费',
              description: '测试用品',
              itemDate: '2026-12-12',
              amountCents: 10000,
            },
          ],
        },
      });
      const v1 = createRes.json<{ voucher: VoucherDTO }>().voucher;

      const finRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: v1.version },
      });
      const v2 = finRes.json<{ voucher: VoucherDTO }>().voucher;

      // Replace uploads/signatures directory with a regular file so writing PNG fails synchronously
      const signaturesPath = path.join(dataDir, 'uploads', 'signatures');
      fs.rmSync(signaturesPath, { recursive: true, force: true });
      fs.writeFileSync(signaturesPath, 'not-a-directory');

      const signRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          version: v2.version,
          signatureDataUrl: VALID_PNG_DATA_URL,
        },
      });
      expect(signRes.statusCode).toBe(500);

      // DB must remain pending_boss without bossSignaturePath committed
      const afterRow = app.appDb.db
        .select()
        .from(vouchers)
        .where(eq(vouchers.id, v1.id))
        .get();
      expect(afterRow?.status).toBe('pending_boss');
      expect(afterRow?.bossSignaturePath).toBeNull();
      expect(afterRow?.version).toBe(v2.version);
    } finally {
      await app.close();
    }
  });

  it('enforces calendar date bounds on POST/PATCH vouchers and GET list/export queries', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');

      const basePayload = {
        type: 'expense',
        department: '行政部',
        title: '日期边界测试',
        occurredDate: '2026-12-10',
        items: [
          {
            category: '办公费',
            description: '测试用品',
            itemDate: '2026-12-10',
            amountCents: 1000,
          },
        ],
      };

      // Before 2018
      const beforeMinRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { ...basePayload, occurredDate: '2017-12-31' },
      });
      expect(beforeMinRes.statusCode).toBe(400);

      // Future occurredDate
      const futureRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { ...basePayload, occurredDate: '2099-01-01' },
      });
      expect(futureRes.statusCode).toBe(400);

      // Invalid calendar date
      const invalidCalRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { ...basePayload, occurredDate: '2026-02-30' },
      });
      expect(invalidCalRes.statusCode).toBe(400);

      // Travel startDate > endDate
      const badTravelRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'travel',
          formData: {
            startDate: '2026-12-15',
            endDate: '2026-12-12',
          },
        },
      });
      expect(badTravelRes.statusCode).toBe(400);

      // Loan expectedRepayDate before occurredDate
      const repayBeforeRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          formData: {
            paymentType: 'loan',
            expectedRepayDate: '2026-12-09',
          },
        },
      });
      expect(repayBeforeRes.statusCode).toBe(400);

      // Loan expectedRepayDate more than 3 years ahead
      const repayTooFarRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          formData: {
            paymentType: 'loan',
            expectedRepayDate: '2099-01-01',
          },
        },
      });
      expect(repayTooFarRes.statusCode).toBe(400);

      // PATCH cross-field inversion: move occurredDate past existing expectedRepayDate
      const validLoanRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          occurredDate: '2026-12-05',
          items: [{ ...basePayload.items[0]!, itemDate: '2026-12-05' }],
          formData: {
            paymentType: 'loan',
            expectedRepayDate: '2026-12-10',
          },
        },
      });
      expect(validLoanRes.statusCode).toBe(201);
      const loan = validLoanRes.json<{ voucher: VoucherDTO }>().voucher;

      const patchInvertRes = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${loan.id}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          occurredDate: '2026-12-12',
          version: loan.version,
        },
      });
      expect(patchInvertRes.statusCode).toBe(400);

      // GET /api/vouchers and /api/ledger/export date range validations
      const badQueries = [
        'fromDate=2026-12-15&toDate=2026-12-10',
        'toDate=2099-01-01',
        'fromDate=2017-12-31',
      ];
      for (const qs of badQueries) {
        const listRes = await app.inject({
          method: 'GET',
          url: `/api/vouchers?${qs}`,
          headers: { authorization: `Bearer ${finance.accessToken}` },
        });
        expect(listRes.statusCode).toBe(400);

        const exportRes = await app.inject({
          method: 'GET',
          url: `/api/ledger/export?${qs}`,
          headers: { authorization: `Bearer ${finance.accessToken}` },
        });
        expect(exportRes.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it('rejects oversized item amounts, negative/oversized preBorrowedCents, and out-of-range travel days', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const basePayload = {
        type: 'travel',
        department: '研发部',
        title: '金额与天数边界测试',
        occurredDate: '2026-12-10',
        items: [
          {
            category: '交通费',
            description: '高铁',
            itemDate: '2026-12-10',
            amountCents: 10000,
          },
        ],
      };

      const oversizedItemRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          items: [{ ...basePayload.items[0]!, amountCents: 10_000_000_000 }],
        },
      });
      expect(oversizedItemRes.statusCode).toBe(400);

      const negativePreRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          formData: { preBorrowedCents: -100, days: 1 },
        },
      });
      expect(negativePreRes.statusCode).toBe(400);

      const oversizedPreRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          formData: { preBorrowedCents: 10_000_000_000, days: 1 },
        },
      });
      expect(oversizedPreRes.statusCode).toBe(400);

      const badDaysRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          formData: { preBorrowedCents: 0, days: 366 },
        },
      });
      expect(badDaysRes.statusCode).toBe(400);

      const badStepDaysRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          formData: { preBorrowedCents: 0, days: 1.3 },
        },
      });
      expect(badStepDaysRes.statusCode).toBe(400);

      // Vendor payment missing payeeName & bank transfer missing bank info
      const vendorMissingPayeeRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          formData: { paymentType: 'vendor_payment', paymentMethod: 'cash' },
        },
      });
      expect(vendorMissingPayeeRes.statusCode).toBe(400);

      const transferMissingBankRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          formData: {
            paymentType: 'vendor_payment',
            payeeName: '供应商A',
            paymentMethod: 'bank_transfer',
          },
        },
      });
      expect(transferMissingBankRes.statusCode).toBe(400);

      const badBankAccRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          formData: {
            paymentType: 'vendor_payment',
            payeeName: '供应商A',
            paymentMethod: 'bank_transfer',
            bankName: '招商银行',
            bankAccount: '123-abc',
          },
        },
      });
      expect(badBankAccRes.statusCode).toBe(400);

      // Spaces in bank account are normalized to pure digits on save
      const okBankRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          ...basePayload,
          type: 'payment',
          formData: {
            paymentType: 'vendor_payment',
            payeeName: '供应商A',
            paymentMethod: 'bank_transfer',
            bankName: '招商银行',
            bankAccount: '6222 0210 0111 1234',
          },
        },
      });
      expect(okBankRes.statusCode).toBe(201);
      expect(okBankRes.json<{ voucher: VoucherDTO }>().voucher.formData['bankAccount']).toBe(
        '6222021001111234',
      );
    } finally {
      await app.close();
    }
  });

  it('supports corporate_transfer (DG) and payroll (GZ) voucher workflows, filtering, and CSV export', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');

      // 1. corporate_transfer rejects missing bank info
      const badTransferRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'corporate_transfer',
          department: '行政部',
          title: '缺账号对公转账',
          occurredDate: '2026-12-18',
          items: [
            {
              category: '采购货款',
              description: '办公桌采购',
              itemDate: '2026-12-18',
              amountCents: 250000,
            },
          ],
          formData: {
            payeeName: '远大办公家具有限公司',
            bankName: '建设银行科技园支行',
          },
        },
      });
      expect(badTransferRes.statusCode).toBe(400);

      // 2. Valid corporate_transfer creates DG-... voucher and normalizes bankAccount
      const transferRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'corporate_transfer',
          department: '行政部',
          title: '办公家具对公尾款',
          occurredDate: '2026-12-18',
          submitImmediately: true,
          items: [
            {
              category: '采购货款',
              description: '办公桌椅尾款',
              itemDate: '2026-12-18',
              amountCents: 250000,
            },
          ],
          formData: {
            payeeName: '远大办公家具有限公司',
            bankName: '建设银行科技园支行',
            bankAccount: '4420 1503 5000 5250',
            contractNo: 'HT-2026-019',
            remark: '验收通过后转账',
          },
        },
      });
      expect(transferRes.statusCode).toBe(201);
      const transferVoucher = transferRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(transferVoucher.voucherNo).toMatch(/^DG-20261218-\d{3}$/);
      expect(transferVoucher.type).toBe('corporate_transfer');
      expect(transferVoucher.formData['bankAccount']).toBe('4420150350005250');
      expect(transferVoucher.formData['paymentMethod']).toBe('bank_transfer');
      expect(transferVoucher.formData['contractNo']).toBe('HT-2026-019');

      // 3. payroll rejects missing payrollMonth / invalid headcount
      const invalidPayrollRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'payroll',
          department: '综合部',
          title: '2026年11月工资发放',
          occurredDate: '2026-12-18',
          items: [
            {
              category: '月度工资',
              description: '全员工资',
              itemDate: '2026-12-18',
              amountCents: 1000000,
            },
          ],
          formData: {
            handlerName: '张敏',
          },
        },
      });
      expect(invalidPayrollRes.statusCode).toBe(400);

      // 4. Valid payroll voucher creates GZ-... voucher cleanly
      const payrollRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'payroll',
          department: '综合部',
          title: '2026年11月全员月度工资发放审批',
          occurredDate: '2026-12-18',
          submitImmediately: true,
          items: [
            {
              category: '月度工资',
              description: '全员实发工资（含绩效）',
              itemDate: '2026-12-18',
              quantity: 25,
              amountCents: 25900000,
            },
          ],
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
        },
      });
      expect(payrollRes.statusCode).toBe(201);
      const payrollVoucher = payrollRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(payrollVoucher.voucherNo).toMatch(/^GZ-20261218-\d{3}$/);
      expect(payrollVoucher.type).toBe('payroll');
      expect(payrollVoucher.formData['payrollMonth']).toBe('2026-11');
      expect(payrollVoucher.formData['headcount']).toBe(25);
      expect(payrollVoucher.formData['grossAmountCents']).toBe(28500000);

      // 5. Filter by each new type returns only matching items
      const listTransfer = await app.inject({
        method: 'GET',
        url: '/api/vouchers?type=corporate_transfer',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(listTransfer.statusCode).toBe(200);
      const transferItems = listTransfer.json<{ items: VoucherDTO[] }>().items;
      expect(transferItems.map((v) => v.id)).toEqual([transferVoucher.id]);

      const listPayroll = await app.inject({
        method: 'GET',
        url: '/api/vouchers?type=payroll',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(listPayroll.statusCode).toBe(200);
      const payrollItems = listPayroll.json<{ items: VoucherDTO[] }>().items;
      expect(payrollItems.map((v) => v.id)).toEqual([payrollVoucher.id]);

      // 6. CSV export includes human-readable type labels & extracted payee/handler
      const csvRes = await app.inject({
        method: 'GET',
        url: '/api/ledger/export',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.body).toContain(transferVoucher.voucherNo);
      expect(csvRes.body).toContain('对公转账');
      expect(csvRes.body).toContain('远大办公家具有限公司');
      expect(csvRes.body).toContain(payrollVoucher.voucherNo);
      expect(csvRes.body).toContain(',工资单,');
    } finally {
      await app.close();
    }
  });

  it('supports performance_review (JX-) and salary_adjustment (TX-) full workflow without polluting ledger totals or CSV sums', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });
    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // 1. Baseline totalAmountCents before adding non-expenditure vouchers
      const baselineRes = await app.inject({
        method: 'GET',
        url: '/api/vouchers?page=1&pageSize=100',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(baselineRes.statusCode).toBe(200);
      const baselineTotal = baselineRes.json<{ totalAmountCents: number }>().totalAmountCents;

      // 2. Create performance_review as draft (JX-)
      const perfCreate = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'performance_review',
          department: '研发部',
          title: '2026年Q4陈明绩效考核',
          occurredDate: '2026-12-18',
          items: [
            {
              category: '核心业绩',
              description: '完成年度核心版本上线',
              itemDate: '2026-12-18',
              quantity: 60,
              amountCents: 0,
              extra: { weightPct: 60, score: 95 },
            },
            {
              category: '团队协作',
              description: '评审及时、主动带教',
              itemDate: '2026-12-18',
              quantity: 40,
              amountCents: 0,
              extra: { weightPct: 40, score: 88.5 },
            },
          ],
          formData: {
            employeeName: '陈明',
            employeePosition: '高级工程师',
            cycleType: 'quarterly',
            reviewPeriod: '2026-Q4',
            grade: 'A',
            performanceCoefficient: 1.15,
            suggestedBonusCents: 500000,
            evaluatorName: '李总监',
            evaluationSummary: '表现优异',
            handlerName: '张敏',
          },
        },
      });
      expect(perfCreate.statusCode).toBe(201);
      const perfVoucher = perfCreate.json<{ voucher: VoucherDTO }>().voucher;
      expect(perfVoucher.voucherNo).toMatch(/^JX-20261218-\d{3}$/);
      expect(perfVoucher.totalAmountCents).toBe(0);
      expect(perfVoucher.totalAmountUpper).toBe('零元整');
      expect(perfVoucher.formData['totalScore']).toBe(92.4);

      // Partial PATCH without items still recomputes/preserves totalScore cleanly
      const perfPatch = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${perfVoucher.id}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          title: '2026年Q4陈明绩效考核（终版）',
          version: perfVoucher.version,
        },
      });
      expect(perfPatch.statusCode).toBe(200);
      const perfUpdated = perfPatch.json<{ voucher: VoucherDTO }>().voucher;
      expect(perfUpdated.totalAmountCents).toBe(0);
      expect(perfUpdated.formData['totalScore']).toBe(92.4);

      // Full approval flow: submit -> finance-review -> boss-sign
      const perfSubmit = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${perfUpdated.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: perfUpdated.version },
      });
      expect(perfSubmit.statusCode).toBe(200);
      const perfPendingFin = perfSubmit.json<{ voucher: VoucherDTO }>().voucher;

      const perfFinApprove = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${perfPendingFin.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', comment: '系数核对无误', version: perfPendingFin.version },
      });
      expect(perfFinApprove.statusCode).toBe(200);
      const perfPendingBoss = perfFinApprove.json<{ voucher: VoucherDTO }>().voucher;

      const perfBossSign = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${perfPendingBoss.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'sign',
          comment: '同意评定为A级',
          signatureDataUrl: VALID_PNG_DATA_URL,
          version: perfPendingBoss.version,
        },
      });
      expect(perfBossSign.statusCode).toBe(200);
      expect(perfBossSign.json<{ voucher: VoucherDTO }>().voucher.status).toBe('approved');

      // 3. Create salary_adjustment directly submitted (TX-)
      const salCreate = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'salary_adjustment',
          department: '研发部',
          title: '陈明晋升调薪审批',
          occurredDate: '2026-12-18',
          submitImmediately: true,
          items: [
            {
              category: '基本工资',
              description: '晋升技术主管调档',
              itemDate: '2026-12-18',
              amountCents: 1000000,
              extra: { beforeCents: 800000, afterCents: 1000000 },
            },
            {
              category: '管理津贴',
              description: '新增团队管理津贴',
              itemDate: '2026-12-18',
              amountCents: 200000,
              extra: { beforeCents: 0, afterCents: 200000 },
            },
          ],
          formData: {
            employeeName: '陈明',
            employeePosition: '高级工程师',
            newPosition: '技术主管',
            adjustmentType: 'promotion',
            effectiveMonth: '2027-01',
            adjustmentReason: '连续两个季度绩效A，承担后端小组管理职责',
            handlerName: '张敏',
          },
        },
      });
      expect(salCreate.statusCode).toBe(201);
      const salVoucher = salCreate.json<{ voucher: VoucherDTO }>().voucher;
      expect(salVoucher.voucherNo).toMatch(/^TX-20261218-\d{3}$/);
      expect(salVoucher.totalAmountCents).toBe(0);
      expect(salVoucher.formData['beforeMonthlyCents']).toBe(800000);
      expect(salVoucher.formData['afterMonthlyCents']).toBe(1200000);
      expect(salVoucher.formData['deltaMonthlyCents']).toBe(400000);
      expect(salVoucher.formData['adjustmentRatioPct']).toBe(50);

      // 4. Filter by each new type
      const listPerf = await app.inject({
        method: 'GET',
        url: '/api/vouchers?type=performance_review',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(listPerf.statusCode).toBe(200);
      expect(listPerf.json<{ items: VoucherDTO[]; totalAmountCents: number }>().items.map((v) => v.id)).toEqual([perfVoucher.id]);
      expect(listPerf.json<{ totalAmountCents: number }>().totalAmountCents).toBe(0);

      const listSal = await app.inject({
        method: 'GET',
        url: '/api/vouchers?type=salary_adjustment',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(listSal.statusCode).toBe(200);
      expect(listSal.json<{ items: VoucherDTO[]; totalAmountCents: number }>().items.map((v) => v.id)).toEqual([salVoucher.id]);
      expect(listSal.json<{ totalAmountCents: number }>().totalAmountCents).toBe(0);

      // 5. Mixed-type list totalAmountCents remains equal to baseline
      const afterAllRes = await app.inject({
        method: 'GET',
        url: '/api/vouchers?page=1&pageSize=100',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(afterAllRes.statusCode).toBe(200);
      expect(afterAllRes.json<{ totalAmountCents: number }>().totalAmountCents).toBe(baselineTotal);

      // 6. CSV export outputs 0.00 monetary columns + [不计支出] summary + employeeName
      const csvRes = await app.inject({
        method: 'GET',
        url: '/api/ledger/export',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(csvRes.statusCode).toBe(200);
      const csvLines = csvRes.body.split(/\r?\n/);
      const perfLine = csvLines.find((l) => l.includes(perfVoucher.voucherNo));
      const salLine = csvLines.find((l) => l.includes(salVoucher.voucherNo));
      expect(perfLine).toBeTruthy();
      expect(perfLine).toContain(',绩效考核,');
      expect(perfLine).toContain(',陈明,');
      expect(perfLine).toContain(',0.00,0.00,0.00,');
      expect(perfLine).toContain('[不计支出] 考核期间 2026-Q4 / 得分 92.4 / 等级 A');
      expect(salLine).toBeTruthy();
      expect(salLine).toContain(',薪资调整,');
      expect(salLine).toContain(',陈明,');
      expect(salLine).toContain(',0.00,0.00,0.00,');
      expect(salLine).toContain('[不计支出] 调薪 8000.00→12000.00 (+4000.00) / 生效 2027-01');
    } finally {
      await app.close();
    }
  });

  it('paginates /api/vouchers via SQL, aggregates totals & statusCounts, omits items, escapes LIKE wildcards, and exports full CSV', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });
    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');

      const expectedTotalCents = Array.from({ length: 25 }, (_, i) => (i + 1) * 100).reduce(
        (sum, n) => sum + n,
        0,
      );

      for (let i = 0; i < 25; i += 1) {
        const title = i === 0 ? '特殊100%测试_报销单' : `批量报销单-${String(i + 1).padStart(2, '0')}`;
        const createRes = await app.inject({
          method: 'POST',
          url: '/api/vouchers',
          headers: { authorization: `Bearer ${hr.accessToken}` },
          payload: {
            type: 'expense',
            department: '综合部',
            title,
            occurredDate: '2026-11-15',
            submitImmediately: i < 22,
            items: [
              {
                category: '办公费',
                description: `明细-${i + 1}`,
                itemDate: '2026-11-15',
                amountCents: (i + 1) * 100,
              },
            ],
            formData: { actualClaimant: '张敏' },
          },
        });
        expect(createRes.statusCode).toBe(201);
      }

      // 1. Scoped date page 1 (pageSize=10)
      const p1Res = await app.inject({
        method: 'GET',
        url: '/api/vouchers?fromDate=2026-11-15&toDate=2026-11-15&page=1&pageSize=10',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(p1Res.statusCode).toBe(200);
      const p1 = p1Res.json<{
        items: VoucherDTO[];
        total: number;
        totalAmountCents: number;
        page: number;
        pageSize: number;
        statusCounts: Record<string, number>;
      }>();
      expect(p1.items).toHaveLength(10);
      expect(p1.total).toBe(25);
      expect(p1.totalAmountCents).toBe(expectedTotalCents);
      expect(p1.page).toBe(1);
      expect(p1.pageSize).toBe(10);
      expect(p1.statusCounts.pending_finance).toBe(22);
      expect(p1.statusCounts.draft).toBe(3);
      expect(p1.items[0]!.items).toBeUndefined();

      // 2. Last page (page=3&pageSize=10 -> 5 items)
      const p3Res = await app.inject({
        method: 'GET',
        url: '/api/vouchers?fromDate=2026-11-15&toDate=2026-11-15&page=3&pageSize=10',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(p3Res.statusCode).toBe(200);
      const p3 = p3Res.json<{ items: VoucherDTO[]; total: number }>();
      expect(p3.items).toHaveLength(5);
      expect(p3.total).toBe(25);

      // 3. Literal LIKE wildcards (% and _) match only the single matching voucher
      const wildcardRes = await app.inject({
        method: 'GET',
        url: '/api/vouchers?fromDate=2026-11-15&toDate=2026-11-15&q=100%25%E6%B5%8B%E8%AF%95_',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(wildcardRes.statusCode).toBe(200);
      const wildcardBody = wildcardRes.json<{ items: VoucherDTO[]; total: number }>();
      expect(wildcardBody.total).toBe(1);
      expect(wildcardBody.items[0]!.title).toBe('特殊100%测试_报销单');

      // 4. Reject pageSize > 100
      const tooBigRes = await app.inject({
        method: 'GET',
        url: '/api/vouchers?page=1&pageSize=101',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(tooBigRes.statusCode).toBe(400);

      // 5. CSV export ignores pagination and outputs all 25 matching rows
      const csvRes = await app.inject({
        method: 'GET',
        url: '/api/ledger/export?fromDate=2026-11-15&toDate=2026-11-15&page=1&pageSize=5',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(csvRes.statusCode).toBe(200);
      const dataLines = csvRes.body
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(dataLines).toHaveLength(26); // 1 header + 25 rows
    } finally {
      await app.close();
    }
  });

  it('allows applicants (hr & finance) to withdraw from pending_finance or pending_boss back to draft, then edit or void', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // 1. HR submits -> withdraws from pending_finance -> edits -> voids
      const createRes1 = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '待审撤回测试单',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '办公费',
              description: '打印纸',
              itemDate: '2026-12-12',
              amountCents: 10000,
            },
          ],
        },
      });
      expect(createRes1.statusCode).toBe(201);
      const v1 = createRes1.json<{ voucher: VoucherDTO }>().voucher;
      expect(v1.status).toBe('pending_finance');

      // Another user cannot withdraw HR's voucher
      const forbidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/withdraw`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { version: v1.version },
      });
      expect(forbidRes.statusCode).toBe(403);

      // Stale version fails with 409
      const staleRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/withdraw`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: v1.version + 99 },
      });
      expect(staleRes.statusCode).toBe(409);

      // HR withdraws from pending_finance
      const wd1Res = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/withdraw`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: v1.version, comment: '金额填错' },
      });
      expect(wd1Res.statusCode).toBe(200);
      const wd1 = wd1Res.json<{ voucher: VoucherDTO }>().voucher;
      expect(wd1.status).toBe('draft');
      expect(wd1.approvalLogs?.some((l) => l.action === 'withdraw' && l.fromStatus === 'pending_finance' && l.toStatus === 'draft')).toBe(true);

      // Draft cannot be withdrawn again
      const wdAgainRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/withdraw`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: wd1.version },
      });
      expect(wdAgainRes.statusCode).toBe(409);

      // After withdrawing, HR can edit and directly void
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${v1.id}`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { title: '撤回后修改单据', version: wd1.version },
      });
      expect(patchRes.statusCode).toBe(200);
      const patched = patchRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(patched.title).toBe('撤回后修改单据');

      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v1.id}/void`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: patched.version },
      });
      expect(voidRes.statusCode).toBe(200);
      expect(voidRes.json<{ voucher: VoucherDTO }>().voucher.status).toBe('voided');

      // 2. HR submits -> Finance approves to pending_boss -> HR withdraws from pending_boss
      // Prior finance approval metadata is cleared on voucher row while audit log keeps history
      const createRes2 = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '待老板签撤回测试单',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '招待费',
              description: '餐费',
              itemDate: '2026-12-12',
              amountCents: 20000,
            },
          ],
        },
      });
      const v2 = createRes2.json<{ voucher: VoucherDTO }>().voucher;

      const finApproveRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v2.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: v2.version, comment: '初审OK' },
      });
      expect(finApproveRes.statusCode).toBe(200);
      const v2Boss = finApproveRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(v2Boss.status).toBe('pending_boss');
      expect(v2Boss.financeReviewerId).toBe(finance.userId);

      const wd2Res = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v2.id}/withdraw`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: v2Boss.version },
      });
      expect(wd2Res.statusCode).toBe(200);
      const wd2 = wd2Res.json<{ voucher: VoucherDTO }>().voucher;
      expect(wd2.status).toBe('draft');
      expect(wd2.financeReviewerId).toBeNull();
      expect(wd2.financeReviewedAt).toBeNull();
      expect(wd2.financeRemark).toBeNull();
      expect(wd2.approvalLogs?.some((l) => l.action === 'finance_approve')).toBe(true);
      expect(wd2.approvalLogs?.some((l) => l.action === 'withdraw' && l.fromStatus === 'pending_boss')).toBe(true);

      await app.notifyQueue.drain();
      const bossFeed = app.notifyQueue.getMockFeed?.(boss.userId) ?? [];
      const financeFeed = app.notifyQueue.getMockFeed?.(finance.userId) ?? [];
      expect(bossFeed.some((item) => item.voucherId === v2.id && item.title.includes('撤回'))).toBe(true);
      expect(financeFeed.some((item) => item.voucherId === v2.id && item.title.includes('撤回'))).toBe(true);

      // 3. Finance can withdraw their own pending_finance voucher even with allowSelfApproval = false
      const finCreateRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: {
          type: 'expense',
          department: '财务部',
          title: '财务本人提单撤回',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [
            {
              category: '办公费',
              description: '凭证装订线',
              itemDate: '2026-12-12',
              amountCents: 3500,
            },
          ],
        },
      });
      const vFin = finCreateRes.json<{ voucher: VoucherDTO }>().voucher;
      const finWdRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${vFin.id}/withdraw`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { version: vFin.version },
      });
      expect(finWdRes.statusCode).toBe(200);
      expect(finWdRes.json<{ voucher: VoucherDTO }>().voucher.status).toBe('draft');

      // 4. Approved voucher cannot be withdrawn
      const v3Res = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '已归档不可撤回',
          occurredDate: '2026-12-12',
          submitImmediately: true,
          items: [{ category: '办公费', description: '墨盒', itemDate: '2026-12-12', amountCents: 5000 }],
        },
      });
      const v3 = v3Res.json<{ voucher: VoucherDTO }>().voucher;
      const v3Boss = (
        await app.inject({
          method: 'POST',
          url: `/api/vouchers/${v3.id}/finance-review`,
          headers: { authorization: `Bearer ${finance.accessToken}` },
          payload: { action: 'approve', version: v3.version },
        })
      ).json<{ voucher: VoucherDTO }>().voucher;
      const v3Approved = (
        await app.inject({
          method: 'POST',
          url: `/api/vouchers/${v3.id}/boss-sign`,
          headers: { authorization: `Bearer ${boss.accessToken}` },
          payload: { action: 'approve', version: v3Boss.version, signatureDataUrl: VALID_PNG_DATA_URL },
        })
      ).json<{ voucher: VoucherDTO }>().voucher;
      const wdApprovedRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${v3.id}/withdraw`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: v3Approved.version },
      });
      expect(wdApprovedRes.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it('enforces rd role permissions: expense-only create/edit, full own-voucher lifecycle, data isolation, and multi-role union', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const admin = await loginAs(app, 'admin');
      const hr = await loginAs(app, 'hr');
      const rd = await loginAs(app, 'rd');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      // 1. rd can create, edit, submit, withdraw, resubmit, and view print preview after approval
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: {
          type: 'expense',
          department: '研发部',
          title: '云服务器测试额度报销',
          occurredDate: '2026-12-12',
          items: [
            {
              category: '办公费',
              description: '联调测试域名与 SSL',
              itemDate: '2026-12-12',
              amountCents: 28000,
            },
          ],
          formData: { actualClaimant: '陈工', remark: '研发环境支出' },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const draft = createRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(draft.type).toBe('expense');
      expect(draft.voucherNo.startsWith('FY-')).toBe(true);

      // rd cannot PATCH own draft into a non-expense type
      const patchTravelRes = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${draft.id}`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: { type: 'travel', version: draft.version },
      });
      expect(patchTravelRes.statusCode).toBe(403);

      // rd can PATCH own expense draft
      const patchOkRes = await app.inject({
        method: 'PATCH',
        url: `/api/vouchers/${draft.id}`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: { title: '云服务器测试额度报销（已核）', version: draft.version },
      });
      expect(patchOkRes.statusCode).toBe(200);
      const updatedDraft = patchOkRes.json<{ voucher: VoucherDTO }>().voucher;

      // submit -> withdraw -> resubmit -> finance approve -> boss sign -> print preview
      const sub1 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${updatedDraft.id}/submit`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: { version: updatedDraft.version },
      });
      expect(sub1.statusCode).toBe(200);
      const pendingFin1 = sub1.json<{ voucher: VoucherDTO }>().voucher;

      const wdRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${pendingFin1.id}/withdraw`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: { version: pendingFin1.version },
      });
      expect(wdRes.statusCode).toBe(200);
      const withdrawn = wdRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(withdrawn.status).toBe('draft');

      const sub2 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${withdrawn.id}/submit`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: { version: withdrawn.version },
      });
      expect(sub2.statusCode).toBe(200);
      const pendingFin2 = sub2.json<{ voucher: VoucherDTO }>().voucher;

      const finApprove = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${pendingFin2.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: pendingFin2.version, comment: '研发票据合规' },
      });
      expect(finApprove.statusCode).toBe(200);
      const pendingBoss = finApprove.json<{ voucher: VoucherDTO }>().voucher;

      const bossSign = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${pendingBoss.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: {
          action: 'approve',
          version: pendingBoss.version,
          signatureDataUrl: VALID_PNG_DATA_URL,
        },
      });
      expect(bossSign.statusCode).toBe(200);

      const previewRes = await app.inject({
        method: 'GET',
        url: `/api/vouchers/${draft.id}/print-preview`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.body).toContain('云服务器测试额度报销（已核）');

      // rd can void own draft expense voucher
      const draftToVoidRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: {
          type: 'expense',
          department: '研发部',
          title: '待作废研发草稿',
          occurredDate: '2026-12-12',
          items: [{ category: '办公费', description: '数据线', itemDate: '2026-12-12', amountCents: 1500 }],
        },
      });
      expect(draftToVoidRes.statusCode).toBe(201);
      const draftToVoid = draftToVoidRes.json<{ voucher: VoucherDTO }>().voucher;
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draftToVoid.id}/void`,
        headers: { authorization: `Bearer ${rd.accessToken}` },
        payload: { version: draftToVoid.version },
      });
      expect(voidRes.statusCode).toBe(200);
      expect(voidRes.json<{ voucher: VoucherDTO }>().voucher.status).toBe('voided');

      // 2. rd cannot create ANY non-expense voucher type
      const forbiddenPayloads: Array<Record<string, unknown>> = [
        {
          type: 'travel',
          department: '研发部',
          title: '差旅 forbidden',
          occurredDate: '2026-12-12',
          items: [{ category: '交通费', description: '高铁', itemDate: '2026-12-12', amountCents: 50000 }],
          formData: { startDate: '2026-12-11', endDate: '2026-12-12', days: 2 },
        },
        {
          type: 'payment',
          department: '研发部',
          title: '借款 forbidden',
          occurredDate: '2026-12-12',
          items: [{ category: '员工借款', description: '备用金', itemDate: '2026-12-12', amountCents: 50000 }],
          formData: {
            paymentType: 'loan',
            payeeName: '陈工',
            paymentMethod: 'cash',
            expectedRepayDate: '2026-12-30',
          },
        },
        {
          type: 'corporate_transfer',
          department: '研发部',
          title: '对公 forbidden',
          occurredDate: '2026-12-12',
          items: [{ category: '服务外包费', description: '外包', itemDate: '2026-12-12', amountCents: 50000 }],
          formData: {
            payeeName: '测试公司',
            bankName: '招商银行',
            bankAccount: '755901234567890',
            paymentMethod: 'bank_transfer',
          },
        },
        {
          type: 'payroll',
          department: '研发部',
          title: '工资 forbidden',
          occurredDate: '2026-12-12',
          items: [{ category: '月度工资', description: '工资', itemDate: '2026-12-12', amountCents: 50000 }],
          formData: { payrollMonth: '2026-12', headcount: 2, paymentMethod: 'bank_transfer' },
        },
        {
          type: 'performance_review',
          department: '研发部',
          title: '绩效 forbidden',
          occurredDate: '2026-12-12',
          items: [
            {
              category: '核心业绩',
              description: '完成需求',
              itemDate: '2026-12-12',
              amountCents: 0,
              extra: { weightPct: 100, score: 90 },
            },
          ],
          formData: {
            employeeName: '陈工',
            cycleType: 'quarterly',
            reviewPeriod: '2026-Q4',
            grade: 'A',
            performanceCoefficient: 1.15,
          },
        },
        {
          type: 'salary_adjustment',
          department: '研发部',
          title: '调薪 forbidden',
          occurredDate: '2026-12-12',
          items: [
            {
              category: '基本工资',
              description: '调整',
              itemDate: '2026-12-12',
              amountCents: 1000000,
              extra: { beforeCents: 800000, afterCents: 1000000 },
            },
          ],
          formData: {
            employeeName: '陈工',
            adjustmentType: 'promotion',
            effectiveMonth: '2027-01',
            adjustmentReason: '晋升',
          },
        },
      ];
      for (const payload of forbiddenPayloads) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/vouchers',
          headers: { authorization: `Bearer ${rd.accessToken}` },
          payload,
        });
        expect(res.statusCode).toBe(403);
      }

      // 3. Isolation from hr's vouchers & forbidden admin/approval/export endpoints
      const hrVoucherRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: {
          type: 'expense',
          department: '综合部',
          title: '行政私有单据',
          occurredDate: '2026-12-12',
          items: [{ category: '办公费', description: '纸张', itemDate: '2026-12-12', amountCents: 2000 }],
        },
      });
      const hrVoucher = hrVoucherRes.json<{ voucher: VoucherDTO }>().voucher;

      const listRdRes = await app.inject({
        method: 'GET',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${rd.accessToken}` },
      });
      expect(listRdRes.statusCode).toBe(200);
      const listRdIds = listRdRes.json<{ items: VoucherDTO[] }>().items.map((v) => v.id);
      expect(listRdIds).toContain(draft.id);
      expect(listRdIds).toContain(draftToVoid.id);
      expect(listRdIds).not.toContain(hrVoucher.id);

      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/vouchers/${hrVoucher.id}`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/vouchers/${hrVoucher.id}`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
            payload: { title: '偷改' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/vouchers/${hrVoucher.id}/submit`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
            payload: { version: hrVoucher.version },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/vouchers/${hrVoucher.id}/withdraw`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
            payload: { version: hrVoucher.version },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/vouchers/${hrVoucher.id}/void`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
            payload: { version: hrVoucher.version },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/vouchers/${pendingFin2.id}/finance-review`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
            payload: { action: 'approve', version: pendingFin2.version },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/vouchers/${pendingBoss.id}/boss-sign`,
            headers: { authorization: `Bearer ${rd.accessToken}` },
            payload: { action: 'approve', version: pendingBoss.version, signatureDataUrl: VALID_PNG_DATA_URL },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/ledger/export',
            headers: { authorization: `Bearer ${rd.accessToken}` },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/users',
            headers: { authorization: `Bearer ${rd.accessToken}` },
          })
        ).statusCode,
      ).toBe(403);

      // 4. Multi-role user ['rd', 'hr'] keeps union permission and can create travel vouchers
      const createComboRes = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          username: 'rd_hr_combo',
          password: 'password123',
          realName: '双角色测试',
          roles: ['rd', 'hr'],
        },
      });
      expect(createComboRes.statusCode).toBe(201);

      const comboLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'rd_hr_combo', password: 'password123', clientType: 'android' },
      });
      const comboToken = comboLogin.json<{ accessToken: string }>().accessToken;

      const comboTravelRes = await app.inject({
        method: 'POST',
        url: '/api/vouchers',
        headers: { authorization: `Bearer ${comboToken}` },
        payload: {
          type: 'travel',
          department: '研发部',
          title: '双角色差旅允许',
          occurredDate: '2026-12-12',
          items: [{ category: '交通费', description: '高铁', itemDate: '2026-12-12', amountCents: 30000 }],
          formData: { startDate: '2026-12-11', endDate: '2026-12-12', days: 2 },
        },
      });
      expect(comboTravelRes.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });
});
