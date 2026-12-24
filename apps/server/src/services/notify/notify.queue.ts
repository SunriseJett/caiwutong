import crypto from 'node:crypto';
import type {
  ApprovalAction,
  NotificationChannel,
  UserRole,
  VoucherStatus,
  VoucherType,
} from '@caiwutong/shared';
import { eq, inArray } from 'drizzle-orm';
import type { AppConfig } from '../../config.js';
import type { AppDb } from '../../db/index.js';
import { notificationLogs, systemSettings, users, vouchers } from '../../db/schema.js';
import { parseUserRoles } from '../auth.service.js';
import type { VoucherNotifyEvent } from '../voucher.service.js';
import { MockProvider } from './mock.provider.js';
import type { MockNotificationItem, NotificationProvider, NotifyMessage, NotifyTargetUser } from './provider.js';
import { WebhookProvider } from './webhook.provider.js';
import { WeComProvider } from './wecom.provider.js';

const REMINDABLE_STATUSES: VoucherStatus[] = ['pending_finance', 'pending_boss'];

function formatYuan(cents: number): string {
  return `¥${(cents / 100).toFixed(2)}`;
}

function buildEventTitle(event: ApprovalAction, voucherNo: string): string {
  switch (event) {
    case 'submit':
      return `待财务审核：${voucherNo}`;
    case 'withdraw':
      return `单据已被申请人撤回：${voucherNo}`;
    case 'finance_approve':
      return `待老板签批：${voucherNo}`;
    case 'finance_reject':
      return `单据已被财务驳回：${voucherNo}`;
    case 'boss_sign':
      return `单据已批准归档：${voucherNo}`;
    case 'boss_reject':
      return `单据已被老板驳回：${voucherNo}`;
    case 'mark_paid':
      return `单据已打款：${voucherNo}`;
    case 'remind':
      return `单据催办提醒：${voucherNo}`;
    case 'void':
      return `单据已作废：${voucherNo}`;
    default:
      return `单据状态更新：${voucherNo}`;
  }
}

function parseFormDataSafe(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function buildEventDescription(params: {
  type: VoucherType;
  formData: Record<string, unknown>;
  title: string;
  totalAmountCents: number;
  applicantName: string;
  operatorName: string;
  comment?: string | null;
}): string {
  const parts = [`事由：${params.title}`];
  if (params.type === 'performance_review') {
    const emp = String(params.formData['employeeName'] ?? '').trim() || '—';
    const period = String(params.formData['reviewPeriod'] ?? '').trim() || '—';
    const grade = String(params.formData['grade'] ?? '').trim() || '—';
    parts.push(`考核对象：${emp}（${period} · 等级 ${grade} · 不计支出）`);
  } else if (params.type === 'salary_adjustment') {
    const emp = String(params.formData['employeeName'] ?? '').trim() || '—';
    const beforeCents =
      typeof params.formData['beforeMonthlyCents'] === 'number'
        ? params.formData['beforeMonthlyCents']
        : 0;
    const afterCents =
      typeof params.formData['afterMonthlyCents'] === 'number'
        ? params.formData['afterMonthlyCents']
        : 0;
    const effMonth = String(params.formData['effectiveMonth'] ?? '').trim() || '—';
    parts.push(
      `调薪员工：${emp}（${formatYuan(beforeCents)} → ${formatYuan(afterCents)} · 生效 ${effMonth} · 不计支出）`,
    );
  } else {
    parts.push(`金额：${formatYuan(params.totalAmountCents)}`);
  }
  parts.push(`申请人：${params.applicantName || '未知'}`);
  if (params.operatorName) {
    parts.push(`操作人：${params.operatorName}`);
  }
  if (params.comment && params.comment.trim()) {
    parts.push(`备注：${params.comment.trim()}`);
  }
  return parts.join(' | ');
}

function loadSettingsMap(appDb: AppDb): Map<string, string> {
  const rows = appDb.db.select().from(systemSettings).all();
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }
  return map;
}

/**
 * Non-blocking in-memory notification queue that routes voucher workflow events
 * to the configured provider (`MockProvider`, `WeComProvider`, or `WebhookProvider`)
 * and records delivery outcomes in `notification_logs`.
 */
export class NotifyQueue {
  private readonly mockProvider = new MockProvider();
  private readonly pendingJobs = new Set<Promise<void>>();
  private cachedWeComKey: string | null = null;
  private cachedWeComProvider: WeComProvider | null = null;

  constructor(
    private readonly appDb: AppDb,
    private readonly config: Pick<AppConfig, 'wecomApiProxy'>,
    private readonly overrideProvider?: NotificationProvider,
  ) {}

  /**
   * Enqueues a voucher workflow notification without blocking the caller.
   */
  enqueue(event: VoucherNotifyEvent): void {
    const job = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        void this.processEvent(event).finally(resolve);
      });
    });

    this.pendingJobs.add(job);
    void job.finally(() => {
      this.pendingJobs.delete(job);
    });
  }

  /**
   * Waits until all currently queued and in-flight notification jobs finish.
   */
  async drain(): Promise<void> {
    while (this.pendingJobs.size > 0) {
      await Promise.all(Array.from(this.pendingJobs));
    }
  }

  /**
   * Returns mock notification cards captured by `MockProvider`.
   */
  getMockFeed(targetUserId?: string): MockNotificationItem[] {
    return this.mockProvider.list(targetUserId);
  }

  private resolveTargetUsers(
    event: VoucherNotifyEvent,
    applicantId: string,
    allUsers: Array<{
      id: string;
      username: string;
      realName: string;
      wecomUserId: string | null;
      rolesJson: string;
      isActive: boolean;
    }>,
  ): NotifyTargetUser[] {
    const activeUsers = allUsers.filter((u) => u.isActive);
    const toTarget = (u: (typeof activeUsers)[number]): NotifyTargetUser => ({
      id: u.id,
      username: u.username,
      realName: u.realName,
      wecomUserId: u.wecomUserId,
    });

    const usersWithRole = (role: UserRole): NotifyTargetUser[] =>
      activeUsers.filter((u) => parseUserRoles(u.rolesJson).includes(role)).map(toTarget);

    const applicantTarget = (): NotifyTargetUser[] => {
      const found = activeUsers.find((u) => u.id === applicantId);
      return found ? [toTarget(found)] : [];
    };

    switch (event.event) {
      case 'submit':
        return usersWithRole('finance');
      case 'withdraw': {
        const merged = new Map<string, NotifyTargetUser>();
        if (event.fromStatus === 'pending_finance') {
          for (const u of usersWithRole('finance')) {
            if (u.id !== event.operatorId) merged.set(u.id, u);
          }
        } else if (event.fromStatus === 'pending_boss') {
          for (const u of usersWithRole('boss')) {
            if (u.id !== event.operatorId) merged.set(u.id, u);
          }
          for (const u of usersWithRole('finance')) {
            if (u.id !== event.operatorId) merged.set(u.id, u);
          }
        }
        return Array.from(merged.values());
      }
      case 'finance_approve':
        return usersWithRole('boss');
      case 'finance_reject':
      case 'boss_reject':
      case 'mark_paid':
        return applicantTarget();
      case 'boss_sign': {
        const merged = new Map<string, NotifyTargetUser>();
        for (const u of usersWithRole('finance')) {
          merged.set(u.id, u);
        }
        for (const u of applicantTarget()) {
          merged.set(u.id, u);
        }
        return Array.from(merged.values());
      }
      case 'remind': {
        if (event.toStatus === 'pending_finance') {
          return usersWithRole('finance');
        }
        if (event.toStatus === 'pending_boss') {
          return usersWithRole('boss');
        }
        return applicantTarget();
      }
      case 'void':
        return event.operatorId !== applicantId ? applicantTarget() : [];
      default:
        return [];
    }
  }

  private resolveProvider(settingsMap: Map<string, string>): NotificationProvider {
    if (this.overrideProvider) {
      return this.overrideProvider;
    }

    const rawChannel = (settingsMap.get('notifyChannel') ?? 'mock') as NotificationChannel;
    if (rawChannel === 'mock') {
      return this.mockProvider;
    }

    if (rawChannel === 'wecom') {
      const corpId = settingsMap.get('wecomCorpId') ?? '';
      const agentId = settingsMap.get('wecomAgentId') ?? '';
      const secret = settingsMap.get('wecomSecret') ?? '';
      const apiProxy = this.config.wecomApiProxy ?? '';
      const cacheKey = `${corpId}|${agentId}|${secret}|${apiProxy}`;

      if (!this.cachedWeComProvider || this.cachedWeComKey !== cacheKey) {
        this.cachedWeComProvider = new WeComProvider({
          corpId,
          agentId,
          secret,
          apiProxy: apiProxy || undefined,
        });
        this.cachedWeComKey = cacheKey;
      }
      return this.cachedWeComProvider;
    }

    if (rawChannel === 'webhook') {
      const webhookUrl = settingsMap.get('wecomWebhookUrl') ?? '';
      return new WebhookProvider(webhookUrl);
    }

    return {
      channel: rawChannel,
      async send() {
        throw new Error(`暂不支持的通知渠道: ${rawChannel}`);
      },
    };
  }

  private writeLogs(params: {
    voucherId: string;
    targetUsers: NotifyTargetUser[];
    channel: NotificationChannel;
    status: 'sent' | 'failed';
    errorMsg: string | null;
    createdAt: string;
  }): void {
    const userIds =
      params.targetUsers.length > 0 ? params.targetUsers.map((u) => u.id) : [null];

    for (const targetUserId of userIds) {
      this.appDb.db
        .insert(notificationLogs)
        .values({
          id: crypto.randomUUID(),
          voucherId: params.voucherId,
          targetUserId,
          channel: params.channel,
          status: params.status,
          errorMsg: params.errorMsg,
          createdAt: params.createdAt,
        })
        .run();
    }
  }

  private async processEvent(event: VoucherNotifyEvent): Promise<void> {
    let provider: NotificationProvider | undefined;
    let targetUsers: NotifyTargetUser[] = [];
    const createdAt = new Date().toISOString();

    try {
      const voucher = this.appDb.db
        .select({
          id: vouchers.id,
          voucherNo: vouchers.voucherNo,
          type: vouchers.type,
          formDataJson: vouchers.formDataJson,
          title: vouchers.title,
          totalAmountCents: vouchers.totalAmountCents,
          applicantId: vouchers.applicantId,
        })
        .from(vouchers)
        .where(eq(vouchers.id, event.voucherId))
        .get();

      if (!voucher) {
        return;
      }

      const allUsers = this.appDb.db
        .select({
          id: users.id,
          username: users.username,
          realName: users.realName,
          wecomUserId: users.wecomUserId,
          rolesJson: users.rolesJson,
          isActive: users.isActive,
        })
        .from(users)
        .all();

      targetUsers = this.resolveTargetUsers(event, voucher.applicantId, allUsers);
      if (event.event === 'void' && targetUsers.length === 0) {
        return;
      }

      const userNameMap = new Map(allUsers.map((u) => [u.id, u.realName]));
      const settingsMap = loadSettingsMap(this.appDb);
      provider = this.resolveProvider(settingsMap);

      const message: NotifyMessage = {
        voucherId: voucher.id,
        voucherNo: voucher.voucherNo,
        event: event.event,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        title: buildEventTitle(event.event, voucher.voucherNo),
        description: buildEventDescription({
          type: voucher.type,
          formData: parseFormDataSafe(voucher.formDataJson),
          title: voucher.title,
          totalAmountCents: voucher.totalAmountCents,
          applicantName: userNameMap.get(voucher.applicantId) ?? '',
          operatorName: userNameMap.get(event.operatorId) ?? '',
          comment: event.comment,
        }),
        urlPath: `/vouchers/${voucher.id}?from=push`,
        publicBaseUrl: settingsMap.get('publicBaseUrl')?.trim() || undefined,
        targetUsers,
        createdAt,
      };

      await provider.send(message);

      this.writeLogs({
        voucherId: voucher.id,
        targetUsers,
        channel: provider.channel,
        status: 'sent',
        errorMsg: null,
        createdAt,
      });
    } catch (err) {
      const errorMsg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      try {
        this.writeLogs({
          voucherId: event.voucherId,
          targetUsers,
          channel: provider?.channel ?? 'mock',
          status: 'failed',
          errorMsg,
          createdAt,
        });
      } catch {
        // Never allow logging failures (e.g., closed DB during teardown) to become unhandled rejections
      }
    }
  }
}

/**
 * Scans pending/approved vouchers that have exceeded `overdueRemindHours` without updates
 * or reminders and enqueues non-blocking reminder notifications.
 */
export function scanOverdueVouchers(
  appDb: AppDb,
  notifyQueue: Pick<NotifyQueue, 'enqueue'>,
  now: Date = new Date(),
): number {
  const settingRow = appDb.db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, 'overdueRemindHours'))
    .get();

  const overdueHours = Number.parseInt(settingRow?.value ?? '0', 10);
  if (!Number.isFinite(overdueHours) || overdueHours <= 0) {
    return 0;
  }

  const thresholdMs = now.getTime() - overdueHours * 60 * 60 * 1000;
  const nowIso = now.toISOString();

  const candidates = appDb.db
    .select({
      id: vouchers.id,
      voucherNo: vouchers.voucherNo,
      status: vouchers.status,
      applicantId: vouchers.applicantId,
      updatedAt: vouchers.updatedAt,
      lastRemindedAt: vouchers.lastRemindedAt,
    })
    .from(vouchers)
    .where(inArray(vouchers.status, REMINDABLE_STATUSES))
    .all();

  let remindedCount = 0;

  for (const row of candidates) {
    const updatedAtMs = Date.parse(row.updatedAt);
    if (!Number.isFinite(updatedAtMs) || updatedAtMs > thresholdMs) {
      continue;
    }

    if (row.lastRemindedAt) {
      const lastRemindedMs = Date.parse(row.lastRemindedAt);
      if (Number.isFinite(lastRemindedMs) && lastRemindedMs > thresholdMs) {
        continue;
      }
    }

    appDb.db
      .update(vouchers)
      .set({ lastRemindedAt: nowIso })
      .where(eq(vouchers.id, row.id))
      .run();

    notifyQueue.enqueue({
      event: 'remind',
      voucherId: row.id,
      voucherNo: row.voucherNo,
      fromStatus: row.status,
      toStatus: row.status,
      operatorId: row.applicantId,
      comment: `单据已超过 ${overdueHours} 小时未处理，系统自动提醒`,
    });

    remindedCount += 1;
  }

  return remindedCount;
}
