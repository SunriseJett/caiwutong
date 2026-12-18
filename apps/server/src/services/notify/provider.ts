import type { ApprovalAction, NotificationChannel, VoucherStatus } from '@caiwutong/shared';

export interface NotifyTargetUser {
  id: string;
  username: string;
  realName: string;
  wecomUserId?: string | null;
}

export interface NotifyMessage {
  voucherId: string;
  voucherNo: string;
  event: ApprovalAction;
  fromStatus: VoucherStatus;
  toStatus: VoucherStatus;
  title: string;
  description: string;
  urlPath: string;
  publicBaseUrl?: string;
  targetUsers: NotifyTargetUser[];
  createdAt: string;
}

export interface MockNotificationItem {
  id: string;
  voucherId: string;
  voucherNo: string;
  event: ApprovalAction;
  fromStatus: VoucherStatus;
  toStatus: VoucherStatus;
  title: string;
  description: string;
  urlPath: string;
  targetUserIds: string[];
  targetUserNames: string[];
  createdAt: string;
}

export interface NotificationProvider {
  readonly channel: NotificationChannel;
  send(message: NotifyMessage): Promise<void>;
}

/**
 * Resolves a relative notification link path against `publicBaseUrl` when configured.
 */
export function resolveNotificationUrl(urlPath: string, publicBaseUrl?: string): string {
  const base = publicBaseUrl?.trim().replace(/\/+$/, '');
  if (!base) {
    return urlPath;
  }
  const normalizedPath = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
  return `${base}${normalizedPath}`;
}
