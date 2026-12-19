import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SystemSettingsDTO, VoucherDTO } from '@caiwutong/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { notificationLogs, users, vouchers } from '../db/schema.js';
import { DEMO_SEED_ACCOUNTS } from '../db/seed.js';
import { scanOverdueVouchers } from '../services/notify/notify.queue.js';
import type { NotificationProvider, NotifyMessage } from '../services/notify/provider.js';
import { WeComProvider } from '../services/notify/wecom.provider.js';

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caiwutong-notify-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.WECOM_API_PROXY;
  delete process.env.APP_VERSION;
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
): Promise<{ accessToken: string; userId: string }> {
  const seedAccount = DEMO_SEED_ACCOUNTS.find((a) => a.username === username);
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      username,
      password: seedAccount!.password,
      clientType: 'android',
    },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json<{ accessToken: string; user: { id: string } }>();
  return { accessToken: body.accessToken, userId: body.user.id };
}

async function createDraftVoucher(
  app: Awaited<ReturnType<typeof buildApp>>,
  token: string,
  title = '推送测试报销单',
): Promise<VoucherDTO> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/vouchers',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      type: 'expense',
      department: '行政人事部',
      title,
      occurredDate: '2026-12-18',
      items: [
        {
          category: '办公费',
          description: '打印耗材',
          itemDate: '2026-12-18',
          amountCents: 25000,
        },
      ],
      formData: { actualClaimant: '张敏' },
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ voucher: VoucherDTO }>().voucher;
}

describe('Pluggable Async Notification Engine, Settings, WW_verify & APK Version', () => {
  it('never blocks voucher submit or approval when provider throws/rejects and logs failed rows (Review Focus #5)', async () => {
    const dataDir = createTempDir();
    const failingProvider: NotificationProvider = {
      channel: 'wecom',
      async send(_message: NotifyMessage): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, 20));
        throw new Error('simulated push timeout');
      },
    };

    const app = await buildApp({
      dataDir,
      demoSeed: true,
      notifyProvider: failingProvider,
    });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const draft = await createDraftVoucher(app, hr.accessToken, '失败推送隔离测试');

      const submitStart = Date.now();
      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: draft.version },
      });
      expect(submitRes.statusCode).toBe(200);
      expect(Date.now() - submitStart).toBeLessThan(200);
      const submitted = submitRes.json<{ voucher: VoucherDTO }>().voucher;
      expect(submitted.status).toBe('pending_finance');

      const approveRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: submitted.version, comment: '审核通过' },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json<{ voucher: VoucherDTO }>().voucher.status).toBe('pending_boss');

      await app.notifyQueue!.drain();

      const logs = app.appDb.db
        .select()
        .from(notificationLogs)
        .where(eq(notificationLogs.voucherId, draft.id))
        .all();

      expect(logs.length).toBeGreaterThanOrEqual(2);
      expect(logs.every((l) => l.status === 'failed')).toBe(true);
      expect(logs.every((l) => l.channel === 'wecom')).toBe(true);
      expect(logs.every((l) => l.errorMsg?.includes('simulated push timeout'))).toBe(true);
      expect(logs.some((l) => l.targetUserId === finance.userId)).toBe(true);

      const bossRow = app.appDb.db.select().from(users).where(eq(users.username, 'boss')).get();
      expect(logs.some((l) => l.targetUserId === bossRow!.id)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('routes MockProvider notifications by workflow action and exposes /api/notifications/mock-feed', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const finance = await loginAs(app, 'finance');
      const boss = await loginAs(app, 'boss');

      const unauthFeed = await app.inject({
        method: 'GET',
        url: '/api/notifications/mock-feed',
      });
      expect(unauthFeed.statusCode).toBe(401);

      const draft = await createDraftVoucher(app, hr.accessToken, 'Mock推送链路测试');

      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: draft.version },
      });
      expect(submitRes.statusCode).toBe(200);
      const v1 = submitRes.json<{ voucher: VoucherDTO }>().voucher;

      const finApproveRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: v1.version, comment: '同意' },
      });
      expect(finApproveRes.statusCode).toBe(200);
      const v2 = finApproveRes.json<{ voucher: VoucherDTO }>().voucher;

      const bossRejectRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: { action: 'reject', version: v2.version, comment: '补充说明' },
      });
      expect(bossRejectRes.statusCode).toBe(200);

      await app.notifyQueue!.drain();

      const feedRes = await app.inject({
        method: 'GET',
        url: '/api/notifications/mock-feed',
        headers: { authorization: `Bearer ${finance.accessToken}` },
      });
      expect(feedRes.statusCode).toBe(200);
      const feedBody = feedRes.json<{
        items: Array<{
          voucherId: string;
          event: string;
          urlPath: string;
          targetUserIds: string[];
        }>;
      }>();

      const voucherFeed = feedBody.items.filter((i) => i.voucherId === draft.id);
      expect(voucherFeed.length).toBe(3);
      for (const item of voucherFeed) {
        expect(item.urlPath).toBe(`/vouchers/${draft.id}?from=push`);
      }

      const submitItem = voucherFeed.find((i) => i.event === 'submit');
      expect(submitItem?.targetUserIds).toContain(finance.userId);

      const approveItem = voucherFeed.find((i) => i.event === 'finance_approve');
      expect(approveItem?.targetUserIds).toContain(boss.userId);

      const rejectItem = voucherFeed.find((i) => i.event === 'boss_reject');
      expect(rejectItem?.targetUserIds).toContain(hr.userId);

      // Resubmit, approve, boss sign, and test remind for pending_boss -> boss
      const v3 = rejectItem ? bossRejectRes.json<{ voucher: VoucherDTO }>().voucher : v2;
      const resubmitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: v3.version },
      });
      const v4 = resubmitRes.json<{ voucher: VoucherDTO }>().voucher;

      const finApprove2 = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/finance-review`,
        headers: { authorization: `Bearer ${finance.accessToken}` },
        payload: { action: 'approve', version: v4.version },
      });
      const v5 = finApprove2.json<{ voucher: VoucherDTO }>().voucher;

      const remindRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/remind`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { comment: '加急签字' },
      });
      expect(remindRes.statusCode).toBe(200);

      const bossSignRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/boss-sign`,
        headers: { authorization: `Bearer ${boss.accessToken}` },
        payload: { action: 'sign', version: v5.version, signatureDataUrl: VALID_PNG_DATA_URL },
      });
      expect(bossSignRes.statusCode).toBe(200);

      await app.notifyQueue!.drain();

      const mineBossFeed = await app.inject({
        method: 'GET',
        url: '/api/notifications/mock-feed?mine=true',
        headers: { authorization: `Bearer ${boss.accessToken}` },
      });
      expect(mineBossFeed.statusCode).toBe(200);
      const bossItems = mineBossFeed.json<{ items: Array<{ voucherId: string; event: string }> }>().items;
      expect(bossItems.some((i) => i.voucherId === draft.id && i.event === 'remind')).toBe(true);

      const logs = app.appDb.db
        .select()
        .from(notificationLogs)
        .where(eq(notificationLogs.voucherId, draft.id))
        .all();
      expect(logs.every((l) => l.status === 'sent' && l.channel === 'mock')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('WeComProvider calls gettoken and message/send with textcard and respects WECOM_API_PROXY', async () => {
    const fetchCalls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });

      if (url.includes('/cgi-bin/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'mock-wecom-token', expires_in: 7200 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({ errcode: 0, errmsg: 'ok', invaliduser: '' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new WeComProvider(
      {
        corpId: 'ww1234567890',
        agentId: '1000002',
        secret: 'super-secret-value',
        apiProxy: 'https://wecom-proxy.internal/',
      },
      fetchMock as unknown as typeof fetch,
    );

    await provider.send({
      voucherId: 'v-100',
      voucherNo: 'FY-20261218-009',
      event: 'submit',
      fromStatus: 'draft',
      toStatus: 'pending_finance',
      title: '待财务审核：FY-20261218-009',
      description: '申请人：张敏 金额：¥250.00',
      urlPath: '/vouchers/v-100?from=push',
      publicBaseUrl: 'https://caiwu.company.com',
      targetUsers: [
        {
          id: 'u-fin',
          username: 'finance',
          realName: '李会计',
          wecomUserId: 'LiKuaiJi',
        },
      ],
      createdAt: '2026-12-18T10:00:00.000Z',
    });

    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]!.url).toBe(
      'https://wecom-proxy.internal/cgi-bin/gettoken?corpid=ww1234567890&corpsecret=super-secret-value',
    );
    expect(fetchCalls[1]!.url).toBe(
      'https://wecom-proxy.internal/cgi-bin/message/send?access_token=mock-wecom-token',
    );
    expect(fetchCalls[1]!.method).toBe('POST');
    expect(fetchCalls[1]!.body).toEqual({
      touser: 'LiKuaiJi',
      msgtype: 'textcard',
      agentid: 1000002,
      textcard: {
        title: '待财务审核：FY-20261218-009',
        description: '申请人：张敏 金额：¥250.00',
        url: 'https://caiwu.company.com/vouchers/v-100?from=push',
        btntxt: '查看详情',
      },
    });
  });

  it('WeComProvider throws instead of broadcasting @all when targetUsers is empty or lacks wecomUserId, and NotifyQueue logs failed', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'tok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const provider = new WeComProvider(
      {
        corpId: 'ww1234567890',
        agentId: '1000002',
        secret: 'super-secret-value',
      },
      fetchMock as unknown as typeof fetch,
    );

    const baseMessage: NotifyMessage = {
      voucherId: 'v-101',
      voucherNo: 'FY-20261218-010',
      event: 'submit',
      fromStatus: 'draft',
      toStatus: 'pending_finance',
      title: '待财务审核：FY-20261218-010',
      description: '测试单据',
      urlPath: '/vouchers/v-101?from=push',
      targetUsers: [],
      createdAt: '2026-12-18T10:00:00.000Z',
    };

    await expect(provider.send(baseMessage)).rejects.toThrow('未找到可推送的企业微信接收人');
    await expect(
      provider.send({
        ...baseMessage,
        targetUsers: [
          {
            id: 'u-fin',
            username: 'finance',
            realName: '李会计',
            wecomUserId: null,
          },
        ],
      }),
    ).rejects.toThrow('未找到可推送的企业微信接收人');
    expect(fetchMock).not.toHaveBeenCalled();

    // End-to-end via NotifyQueue with notifyChannel = 'wecom' and no wecomUserId configured
    const dataDir = createTempDir();
    vi.stubGlobal('fetch', fetchMock);
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const admin = await loginAs(app, 'admin');
      const hr = await loginAs(app, 'hr');

      const putRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          notifyChannel: 'wecom',
          wecomCorpId: 'ww1234567890',
          wecomAgentId: '1000002',
          wecomSecret: 'super-secret-value',
        },
      });
      expect(putRes.statusCode).toBe(200);

      const draft = await createDraftVoucher(app, hr.accessToken, '企微无接收人日志测试');
      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: draft.version },
      });
      expect(submitRes.statusCode).toBe(200);

      await app.notifyQueue!.drain();

      expect(fetchMock).not.toHaveBeenCalled();
      const logs = app.appDb.db
        .select()
        .from(notificationLogs)
        .where(eq(notificationLogs.voucherId, draft.id))
        .all();
      expect(logs).toHaveLength(1);
      expect(logs[0]!.channel).toBe('wecom');
      expect(logs[0]!.status).toBe('failed');
      expect(logs[0]!.errorMsg).toContain('未找到可推送的企业微信接收人');
    } finally {
      await app.close();
    }
  });

  it('WebhookProvider sends WeCom markdown message dynamically when notifyChannel is webhook', async () => {
    const dataDir = createTempDir();
    const webhookRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        webhookRequests.push({
          url,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const app = await buildApp({ dataDir, demoSeed: true });
    try {
      const admin = await loginAs(app, 'admin');
      const hr = await loginAs(app, 'hr');

      const putRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          notifyChannel: 'webhook',
          wecomWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-bot-key',
          publicBaseUrl: 'https://oa.example.com',
        },
      });
      expect(putRes.statusCode).toBe(200);

      const draft = await createDraftVoucher(app, hr.accessToken, 'Webhook推送测试');
      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: draft.version },
      });
      expect(submitRes.statusCode).toBe(200);

      await app.notifyQueue!.drain();

      expect(webhookRequests).toHaveLength(1);
      expect(webhookRequests[0]!.url).toBe(
        'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-bot-key',
      );
      expect(webhookRequests[0]!.body['msgtype']).toBe('markdown');
      const markdown = webhookRequests[0]!.body['markdown'] as { content: string };
      expect(markdown.content).toContain(draft.voucherNo);
      expect(markdown.content).toContain(`https://oa.example.com/vouchers/${draft.id}?from=push`);
    } finally {
      await app.close();
    }
  });

  it('scans overdue vouchers cleanly via scanOverdueVouchers without repeating within overdueRemindHours', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const draft = await createDraftVoucher(app, hr.accessToken, '超时未审批测试');
      const submitRes = await app.inject({
        method: 'POST',
        url: `/api/vouchers/${draft.id}/submit`,
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { version: draft.version },
      });
      expect(submitRes.statusCode).toBe(200);
      await app.notifyQueue!.drain();

      const now = new Date('2026-12-20T12:00:00.000Z');
      const staleIso = new Date('2026-12-19T10:00:00.000Z').toISOString(); // 26h ago
      const freshIso = new Date('2026-12-20T10:00:00.000Z').toISOString(); // 2h ago

      // Make demo-voucher-2 fresh, and our newly submitted voucher stale
      app.appDb.db
        .update(vouchers)
        .set({ updatedAt: freshIso, lastRemindedAt: null })
        .where(eq(vouchers.id, 'demo-voucher-2'))
        .run();
      app.appDb.db
        .update(vouchers)
        .set({ updatedAt: freshIso, lastRemindedAt: null })
        .where(eq(vouchers.id, 'demo-voucher-3'))
        .run();
      app.appDb.db
        .update(vouchers)
        .set({ updatedAt: freshIso, lastRemindedAt: null })
        .where(eq(vouchers.id, 'demo-voucher-4'))
        .run();
      app.appDb.db
        .update(vouchers)
        .set({ updatedAt: staleIso, lastRemindedAt: null })
        .where(eq(vouchers.id, draft.id))
        .run();

      const count1 = scanOverdueVouchers(app.appDb, app.notifyQueue!, now);
      expect(count1).toBe(1);
      await app.notifyQueue!.drain();

      // Re-scanning 1 hour later should not repeat reminder
      const count2 = scanOverdueVouchers(
        app.appDb,
        app.notifyQueue!,
        new Date('2026-12-20T13:00:00.000Z'),
      );
      expect(count2).toBe(0);

      const feedRes = await app.inject({
        method: 'GET',
        url: '/api/notifications/mock-feed',
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      const feedItems = feedRes.json<{ items: Array<{ voucherId: string; event: string }> }>().items;
      expect(feedItems.filter((i) => i.voucherId === draft.id && i.event === 'remind')).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('enforces RBAC and masks wecomSecret on GET /api/settings and PUT /api/settings', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hr = await loginAs(app, 'hr');
      const admin = await loginAs(app, 'admin');

      const unauthRes = await app.inject({ method: 'GET', url: '/api/settings' });
      expect(unauthRes.statusCode).toBe(401);

      const hrPutRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { companyName: '非法修改' },
      });
      expect(hrPutRes.statusCode).toBe(403);

      const adminPutRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: {
          companyName: '财通实业有限公司',
          defaultPaperSize: 'A5_LANDSCAPE',
          allowSelfApproval: true,
          notifyChannel: 'wecom',
          wecomCorpId: 'ww-corp-id',
          wecomAgentId: '1000088',
          wecomSecret: 'very-secret-token-xyz',
          wecomWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-hook',
          publicBaseUrl: 'https://caiwutong.example.com',
          overdueRemindHours: 12,
        },
      });
      expect(adminPutRes.statusCode).toBe(200);
      const adminSettings = adminPutRes.json<SystemSettingsDTO & { wecomSecret?: string }>();
      expect(adminSettings.companyName).toBe('财通实业有限公司');
      expect(adminSettings.defaultPaperSize).toBe('A5_LANDSCAPE');
      expect(adminSettings.allowSelfApproval).toBe(true);
      expect(adminSettings.wecomSecretConfigured).toBe(true);
      expect(adminSettings.wecomSecret).toBeUndefined();
      expect(JSON.stringify(adminSettings)).not.toContain('very-secret-token-xyz');

      const hrGetRes = await app.inject({
        method: 'GET',
        url: '/api/settings',
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(hrGetRes.statusCode).toBe(200);
      const hrSettings = hrGetRes.json<SystemSettingsDTO & { wecomSecret?: string }>();
      expect(hrSettings.companyName).toBe('财通实业有限公司');
      expect(hrSettings.wecomSecretConfigured).toBe(true);
      expect(hrSettings.wecomSecret).toBeUndefined();
      expect(hrSettings.wecomWebhookUrl).toBeUndefined();
      expect(JSON.stringify(hrSettings)).not.toContain('very-secret-token-xyz');
      expect(JSON.stringify(hrSettings)).not.toContain('secret-hook');
    } finally {
      await app.close();
    }
  });

  it('hosts WW_verify_*.txt files safely and rejects invalid verify filenames with 400', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true, webDistDir: false });

    try {
      const hr = await loginAs(app, 'hr');
      const admin = await loginAs(app, 'admin');

      const hrUpload = await app.inject({
        method: 'POST',
        url: '/api/settings/verify-file',
        headers: { authorization: `Bearer ${hr.accessToken}` },
        payload: { filename: 'WW_verify_test123.txt', content: 'abc' },
      });
      expect(hrUpload.statusCode).toBe(403);

      for (const badName of ['../etc/passwd', 'index.html', 'WW_verify_.txt', 'WW_verify_a/b.txt']) {
        const badRes = await app.inject({
          method: 'POST',
          url: '/api/settings/verify-file',
          headers: { authorization: `Bearer ${admin.accessToken}` },
          payload: { filename: badName, content: 'test' },
        });
        expect(badRes.statusCode).toBe(400);
      }

      const uploadRes = await app.inject({
        method: 'POST',
        url: '/api/settings/verify-file',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: { filename: 'WW_verify_test123.txt', content: 'verify-content-hello-123' },
      });
      expect(uploadRes.statusCode).toBe(200);

      // Must be readable publicly without auth
      const getVerifyRes = await app.inject({
        method: 'GET',
        url: '/WW_verify_test123.txt',
      });
      expect(getVerifyRes.statusCode).toBe(200);
      expect(getVerifyRes.headers['content-type']).toContain('text/plain');
      expect(getVerifyRes.body).toBe('verify-content-hello-123');

      // Also verify multipart upload path
      const boundary = '----CaiWuTongVerifyBoundary';
      const multipartPayload = Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="file"; filename="WW_verify_multi_99.txt"\r\n` +
          `Content-Type: text/plain\r\n\r\n` +
          `multipart-verify-token-99\r\n` +
          `--${boundary}--\r\n`,
        'utf8',
      );
      const multipartUploadRes = await app.inject({
        method: 'POST',
        url: '/api/settings/verify-file',
        headers: {
          authorization: `Bearer ${admin.accessToken}`,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: multipartPayload,
      });
      expect(multipartUploadRes.statusCode).toBe(200);

      const getMultiRes = await app.inject({
        method: 'GET',
        url: '/WW_verify_multi_99.txt',
      });
      expect(getMultiRes.statusCode).toBe(200);
      expect(getMultiRes.body).toBe('multipart-verify-token-99');

      // Missing verify file and unrelated paths must return 404
      const missingRes = await app.inject({ method: 'GET', url: '/WW_verify_missing999.txt' });
      expect(missingRes.statusCode).toBe(404);

      const nonVerifyRes = await app.inject({ method: 'GET', url: '/some-spa-route' });
      expect(nonVerifyRes.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('serves /api/app/version and /api/app/download based on APK presence in releases/android', async () => {
    const dataDir = createTempDir();
    process.env.APP_VERSION = '1.2.3';
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const noApkVersion = await app.inject({ method: 'GET', url: '/api/app/version' });
      expect(noApkVersion.statusCode).toBe(200);
      expect(noApkVersion.json()).toEqual({
        version: '1.2.3',
        hasApk: false,
        filename: null,
        downloadUrl: null,
        sizeBytes: null,
      });

      const noApkDownload = await app.inject({ method: 'GET', url: '/api/app/download' });
      expect(noApkDownload.statusCode).toBe(404);

      const apkDir = path.join(dataDir, 'releases', 'android');
      fs.mkdirSync(apkDir, { recursive: true });
      const fakeApkBytes = Buffer.from('PK\x03\x04fake-android-apk-content');
      fs.writeFileSync(path.join(apkDir, 'caiwutong-latest.apk'), fakeApkBytes);

      const withApkVersion = await app.inject({ method: 'GET', url: '/api/app/version' });
      expect(withApkVersion.statusCode).toBe(200);
      expect(withApkVersion.json()).toEqual({
        version: '1.2.3',
        hasApk: true,
        filename: 'caiwutong-latest.apk',
        downloadUrl: '/api/app/download',
        sizeBytes: fakeApkBytes.length,
      });

      const downloadRes = await app.inject({ method: 'GET', url: '/api/app/download' });
      expect(downloadRes.statusCode).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('application/vnd.android.package-archive');
      expect(downloadRes.rawPayload).toEqual(fakeApkBytes);
    } finally {
      await app.close();
    }
  });

  it('overrides stale system_settings.demoMode when restarting an existing DB with demoSeed: false', async () => {
    const dataDir = createTempDir();

    // First boot with demoSeed: true
    const app1 = await buildApp({ dataDir, demoSeed: true });
    await app1.close();

    // Second boot on the same DB with demoSeed: false
    const app2 = await buildApp({ dataDir, demoSeed: false });
    try {
      const hr = await loginAs(app2, 'hr');
      const settingsRes = await app2.inject({
        method: 'GET',
        url: '/api/settings',
        headers: { authorization: `Bearer ${hr.accessToken}` },
      });
      expect(settingsRes.statusCode).toBe(200);
      expect(settingsRes.json<SystemSettingsDTO>().demoMode).toBe(false);
    } finally {
      await app2.close();
    }
  });

  it('rejects javascript URLs and incomplete wecom/webhook channel configurations in PUT /api/settings', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });
    try {
      const admin = await loginAs(app, 'admin');

      const jsUrlRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: { publicBaseUrl: 'javascript:alert(1)' },
      });
      expect(jsUrlRes.statusCode).toBe(400);

      const incompleteWecomRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: { notifyChannel: 'wecom' },
      });
      expect(incompleteWecomRes.statusCode).toBe(400);

      const incompleteWebhookRes = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: { notifyChannel: 'webhook', wecomWebhookUrl: '' },
      });
      expect(incompleteWebhookRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
