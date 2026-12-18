import crypto from 'node:crypto';
import type { MockNotificationItem, NotificationProvider, NotifyMessage } from './provider.js';

const MAX_MOCK_FEED_ITEMS = 100;

/**
 * In-memory notification provider used in demo/local environments and surfaced via `/api/notifications/mock-feed`.
 */
export class MockProvider implements NotificationProvider {
  readonly channel = 'mock' as const;
  private readonly items: MockNotificationItem[] = [];

  async send(message: NotifyMessage): Promise<void> {
    const item: MockNotificationItem = {
      id: crypto.randomUUID(),
      voucherId: message.voucherId,
      voucherNo: message.voucherNo,
      event: message.event,
      fromStatus: message.fromStatus,
      toStatus: message.toStatus,
      title: message.title,
      description: message.description,
      urlPath: message.urlPath,
      targetUserIds: message.targetUsers.map((u) => u.id),
      targetUserNames: message.targetUsers.map((u) => u.realName),
      createdAt: message.createdAt,
    };

    this.items.unshift(item);
    if (this.items.length > MAX_MOCK_FEED_ITEMS) {
      this.items.length = MAX_MOCK_FEED_ITEMS;
    }
  }

  /**
   * Lists captured mock notifications, optionally filtered to a specific target user ID.
   */
  list(targetUserId?: string): MockNotificationItem[] {
    if (!targetUserId) {
      return [...this.items];
    }
    return this.items.filter((item) => item.targetUserIds.includes(targetUserId));
  }
}
