import type {
  ApprovalAction,
  AttachmentKind,
  NotificationChannel,
  VoucherStatus,
  VoucherType,
} from '@caiwutong/shared';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  realName: text('real_name').notNull(),
  phone: text('phone'),
  wecomUserId: text('wecom_userid'),
  rolesJson: text('roles_json').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const refreshTokens = sqliteTable(
  'refresh_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    deviceName: text('device_name'),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('refresh_tokens_hash_idx').on(table.tokenHash),
    index('refresh_tokens_user_idx').on(table.userId),
  ],
);

export const vouchers = sqliteTable(
  'vouchers',
  {
    id: text('id').primaryKey(),
    voucherNo: text('voucher_no').notNull(),
    type: text('type').$type<VoucherType>().notNull(),
    templateVersion: text('template_version').notNull().default('v1'),
    status: text('status').$type<VoucherStatus>().notNull(),
    applicantId: text('applicant_id')
      .notNull()
      .references(() => users.id),
    department: text('department').notNull(),
    title: text('title').notNull(),
    occurredDate: text('occurred_date').notNull(),
    totalAmountCents: integer('total_amount_cents').notNull(),
    totalAmountUpper: text('total_amount_upper').notNull(),
    formDataJson: text('form_data_json').notNull().default('{}'),
    financeReviewerId: text('finance_reviewer_id').references(() => users.id),
    financeReviewedAt: text('finance_reviewed_at'),
    financeRemark: text('finance_remark'),
    bossSignerId: text('boss_signer_id').references(() => users.id),
    bossSignedAt: text('boss_signed_at'),
    bossSignaturePath: text('boss_signature_path'),
    bossRemark: text('boss_remark'),
    paidById: text('paid_by_id').references(() => users.id),
    paidAt: text('paid_at'),
    paymentRefNo: text('payment_ref_no'),
    printCount: integer('print_count').notNull().default(0),
    lastPrintedAt: text('last_printed_at'),
    lastRemindedAt: text('last_reminded_at'),
    version: integer('version').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('vouchers_no_unique').on(table.voucherNo),
    index('vouchers_status_idx').on(table.status),
    index('vouchers_status_created_idx').on(table.status, table.createdAt, table.voucherNo),
    index('vouchers_applicant_created_idx').on(table.applicantId, table.createdAt),
    index('vouchers_occurred_date_idx').on(table.occurredDate),
    index('vouchers_type_idx').on(table.type),
    index('vouchers_created_idx').on(table.createdAt, table.voucherNo),
  ],
);

export const voucherItems = sqliteTable(
  'voucher_items',
  {
    id: text('id').primaryKey(),
    voucherId: text('voucher_id')
      .notNull()
      .references(() => vouchers.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    category: text('category').notNull(),
    description: text('description').notNull(),
    itemDate: text('item_date').notNull(),
    quantity: real('quantity'),
    amountCents: integer('amount_cents').notNull(),
    extraJson: text('extra_json'),
  },
  (table) => [index('voucher_items_voucher_idx').on(table.voucherId)],
);

export const attachments = sqliteTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    voucherId: text('voucher_id')
      .notNull()
      .references(() => vouchers.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<AttachmentKind>().notNull(),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    fileHash: text('file_hash').notNull(),
    storagePath: text('storage_path').notNull(),
    thumbPath: text('thumb_path'),
    uploadedBy: text('uploaded_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('attachments_voucher_idx').on(table.voucherId)],
);

export const approvalLogs = sqliteTable(
  'approval_logs',
  {
    id: text('id').primaryKey(),
    voucherId: text('voucher_id')
      .notNull()
      .references(() => vouchers.id, { onDelete: 'cascade' }),
    operatorId: text('operator_id')
      .notNull()
      .references(() => users.id),
    action: text('action').$type<ApprovalAction>().notNull(),
    fromStatus: text('from_status').$type<VoucherStatus>().notNull(),
    toStatus: text('to_status').$type<VoucherStatus>().notNull(),
    comment: text('comment'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('approval_logs_voucher_idx').on(table.voucherId)],
);

export const notificationLogs = sqliteTable(
  'notification_logs',
  {
    id: text('id').primaryKey(),
    voucherId: text('voucher_id')
      .notNull()
      .references(() => vouchers.id, { onDelete: 'cascade' }),
    targetUserId: text('target_user_id').references(() => users.id),
    channel: text('channel').$type<NotificationChannel>().notNull(),
    status: text('status').$type<'pending' | 'sent' | 'failed'>().notNull(),
    errorMsg: text('error_msg'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('notification_logs_voucher_idx').on(table.voucherId)],
);

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type RefreshTokenRow = typeof refreshTokens.$inferSelect;
export type VoucherRow = typeof vouchers.$inferSelect;
export type VoucherItemRow = typeof voucherItems.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
export type ApprovalLogRow = typeof approvalLogs.$inferSelect;
export type NotificationLogRow = typeof notificationLogs.$inferSelect;
export type SystemSettingRow = typeof systemSettings.$inferSelect;
