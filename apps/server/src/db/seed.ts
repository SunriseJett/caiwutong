import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { centsToChineseUpper, type UserRole } from '@caiwutong/shared';
import { count, inArray } from 'drizzle-orm';
import type { AppDb } from './index.js';
import { approvalLogs, systemSettings, users, voucherItems, vouchers } from './schema.js';
import { hashPassword } from '../services/auth.service.js';
import { saveAttachmentFile } from '../services/storage.service.js';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildDemoInvoicePng(variant: 'travel' | 'expense'): Buffer {
  const width = 480;
  const height = 300;
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);

  const isTravel = variant === 'travel';
  const headerRgb: [number, number, number] = isTravel ? [30, 58, 95] : [15, 118, 110];
  const accentRgb: [number, number, number] = isTravel ? [2, 132, 199] : [185, 28, 28];

  const fillPixel = (x: number, y: number, r: number, g: number, b: number) => {
    const off = y * stride + 1 + x * 3;
    raw[off] = r;
    raw[off + 1] = g;
    raw[off + 2] = b;
  };

  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const isOuterBorder = x < 8 || x >= width - 8 || y < 8 || y >= height - 8;
      if (isOuterBorder) {
        fillPixel(x, y, 203, 213, 225);
        continue;
      }

      if (y >= 16 && y < 62 && x >= 16 && x < width - 16) {
        fillPixel(x, y, headerRgb[0], headerRgb[1], headerRgb[2]);
        continue;
      }

      const inStamp =
        x >= 352 &&
        x < 448 &&
        y >= (isTravel ? 82 : 76) &&
        y < (isTravel ? 124 : 118) &&
        (x < 356 || x >= 444 || y < (isTravel ? 86 : 80) || y >= (isTravel ? 120 : 114));
      if (inStamp) {
        fillPixel(x, y, accentRgb[0], accentRgb[1], accentRgb[2]);
        continue;
      }

      const inRule =
        x >= 28 &&
        x < width - 28 &&
        (y === 140 || y === 178 || y === 216 || y === 254);
      if (inRule) {
        fillPixel(x, y, 148, 163, 184);
        continue;
      }

      const inLeftLabelBar =
        x >= 32 &&
        x < 118 &&
        ((y >= 92 && y < 104) ||
          (y >= 152 && y < 164) ||
          (y >= 190 && y < 202) ||
          (y >= 228 && y < 240));
      if (inLeftLabelBar) {
        fillPixel(x, y, 71, 85, 105);
        continue;
      }

      const inValueBar =
        ((y >= 94 && y < 102 && x >= 134 && x < (isTravel ? 310 : 280)) ||
          (y >= 154 && y < 162 && x >= 134 && x < (isTravel ? 380 : 340)) ||
          (y >= 192 && y < 200 && x >= 134 && x < (isTravel ? 290 : 395)) ||
          (y >= 230 && y < 238 && x >= 134 && x < (isTravel ? 360 : 260)));
      if (inValueBar) {
        fillPixel(x, y, 100, 116, 139);
        continue;
      }

      const inTotalHighlight = y >= 264 && y < 282 && x >= 280 && x < width - 28;
      if (inTotalHighlight) {
        fillPixel(x, y, accentRgb[0], accentRgb[1], accentRgb[2]);
        continue;
      }

      fillPixel(x, y, 255, 255, 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface DemoAccountDef {
  id: string;
  username: string;
  realName: string;
  phone: string;
  roles: UserRole[];
  password: string;
}

const DEMO_DEFAULT_PASSWORD = process.env.DEMO_PASSWORD?.trim() || 'demo123456';

export const DEMO_SEED_ACCOUNTS: readonly DemoAccountDef[] = [
  {
    id: 'demo-user-hr',
    username: 'hr',
    realName: '张敏',
    phone: '13800000001',
    roles: ['hr'],
    password: DEMO_DEFAULT_PASSWORD,
  },
  {
    id: 'demo-user-rd',
    username: 'rd',
    realName: '陈工',
    phone: '13800000005',
    roles: ['rd'],
    password: DEMO_DEFAULT_PASSWORD,
  },
  {
    id: 'demo-user-finance',
    username: 'finance',
    realName: '李会计',
    phone: '13800000002',
    roles: ['finance'],
    password: DEMO_DEFAULT_PASSWORD,
  },
  {
    id: 'demo-user-boss',
    username: 'boss',
    realName: '王总',
    phone: '13800000003',
    roles: ['boss'],
    password: DEMO_DEFAULT_PASSWORD,
  },
  {
    id: 'demo-user-admin',
    username: 'admin',
    realName: '系统管理员',
    phone: '13800000004',
    roles: ['admin'],
    password: DEMO_DEFAULT_PASSWORD,
  },
];

function seedDefaultSettings(appDb: AppDb, demoMode: boolean, nowIso: string): void {
  const defaults: Array<[string, string]> = [
    ['companyName', '示例科技有限公司'],
    ['defaultPaperSize', 'A4_PORTRAIT'],
    ['allowSelfApproval', 'false'],
    ['showReprintWatermarkByDefault', 'true'],
    ['notifyChannel', 'mock'],
    ['overdueRemindHours', '24'],
  ];

  for (const [key, value] of defaults) {
    appDb.db
      .insert(systemSettings)
      .values({ key, value, updatedAt: nowIso })
      .onConflictDoNothing()
      .run();
  }

  const demoModeValue = demoMode ? 'true' : 'false';
  appDb.db
    .insert(systemSettings)
    .values({ key: 'demoMode', value: demoModeValue, updatedAt: nowIso })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: demoModeValue, updatedAt: nowIso },
    })
    .run();
}

/**
 * Seeds default settings, and when `users` is empty:
 * - if `demoSeed` is false, creates a single initial `admin` account (using `INITIAL_ADMIN_PASSWORD`
 *   or a generated 16-char password logged once to `console.info`) with 0 sample vouchers;
 * - if `demoSeed` is true, populates the 4 demo accounts and 4 sample vouchers across statuses.
 */
export async function seedDatabase(appDb: AppDb, opts: { demoSeed: boolean }): Promise<void> {
  const nowIso = new Date().toISOString();
  seedDefaultSettings(appDb, opts.demoSeed, nowIso);

  const existingUsers = appDb.db.select({ total: count() }).from(users).get();
  if ((existingUsers?.total ?? 0) > 0) {
    if (!opts.demoSeed) {
      return;
    }

    const legacyDemoIds = [
      'demo-user-hr',
      'demo-user-finance',
      'demo-user-boss',
      'demo-user-admin',
    ];
    const hasLegacyDemoUser = appDb.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, legacyDemoIds))
      .get();
    if (!hasLegacyDemoUser) {
      return;
    }

    const existingRows = appDb.db
      .select({ id: users.id, username: users.username })
      .from(users)
      .all();
    const existingIds = new Set(existingRows.map((r) => r.id));
    const existingUsernames = new Set(existingRows.map((r) => r.username));

    const missingAccounts = DEMO_SEED_ACCOUNTS.filter(
      (account) => !existingIds.has(account.id) && !existingUsernames.has(account.username),
    );
    if (missingAccounts.length === 0) {
      return;
    }

    const missingHashes = await Promise.all(
      missingAccounts.map((account) => hashPassword(account.password)),
    );

    appDb.sqlite.transaction(() => {
      for (let i = 0; i < missingAccounts.length; i += 1) {
        const account = missingAccounts[i]!;
        const passwordHash = missingHashes[i]!;
        appDb.db
          .insert(users)
          .values({
            id: account.id,
            username: account.username,
            passwordHash,
            realName: account.realName,
            phone: account.phone,
            wecomUserId: null,
            rolesJson: JSON.stringify(account.roles),
            isActive: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoNothing()
          .run();
      }
    })();
    return;
  }

  if (!opts.demoSeed) {
    const configuredPassword = process.env.INITIAL_ADMIN_PASSWORD?.trim();
    const initialPassword = configuredPassword || crypto.randomBytes(12).toString('base64url');
    const passwordHash = await hashPassword(initialPassword);

    appDb.db
      .insert(users)
      .values({
        id: 'initial-admin',
        username: 'admin',
        passwordHash,
        realName: '系统管理员',
        phone: null,
        wecomUserId: null,
        rolesJson: JSON.stringify(['admin']),
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    if (!configuredPassword) {
      console.info(
        `[CaiWuTong] Initialized admin account "admin" with generated password: ${initialPassword}`,
      );
    }
    return;
  }

  const passwordHashes = await Promise.all(
    DEMO_SEED_ACCOUNTS.map((account) => hashPassword(account.password)),
  );

  appDb.sqlite.transaction(() => {
    for (let i = 0; i < DEMO_SEED_ACCOUNTS.length; i += 1) {
      const account = DEMO_SEED_ACCOUNTS[i]!;
      const passwordHash = passwordHashes[i]!;
      appDb.db
        .insert(users)
        .values({
          id: account.id,
          username: account.username,
          passwordHash,
          realName: account.realName,
          phone: account.phone,
          wecomUserId: null,
          rolesJson: JSON.stringify(account.roles),
          isActive: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }

    interface SeedVoucherItem {
      category: string;
      description: string;
      itemDate: string;
      quantity?: number;
      amountCents: number;
    }

    const sampleVouchers: Array<{
      id: string;
      voucherNo: string;
      type: 'expense' | 'travel' | 'payment';
      status: 'draft' | 'pending_finance' | 'pending_boss' | 'approved';
      applicantId: string;
      department: string;
      title: string;
      occurredDate: string;
      totalAmountCents: number;
      formData: Record<string, unknown>;
      financeReviewerId: string | null;
      financeReviewedAt: string | null;
      financeRemark: string | null;
      bossSignerId: string | null;
      bossSignedAt: string | null;
      bossRemark: string | null;
      items: SeedVoucherItem[];
      logs: Array<{
        operatorId: string;
        action: 'submit' | 'finance_approve' | 'boss_sign';
        fromStatus: 'draft' | 'pending_finance' | 'pending_boss';
        toStatus: 'pending_finance' | 'pending_boss' | 'approved';
        comment: string | null;
      }>;
    }> = [
      {
        id: 'demo-voucher-1',
        voucherNo: 'FY-20261218-001',
        type: 'expense' as const,
        status: 'draft' as const,
        applicantId: 'demo-user-hr',
        department: '综合部',
        title: '办公耗材与顺丰快递费报销',
        occurredDate: '2026-12-18',
        totalAmountCents: 68000,
        formData: { actualClaimant: '张敏', attachmentCount: 0, remark: '12月日常办公采购' },
        financeReviewerId: null,
        financeReviewedAt: null,
        financeRemark: null,
        bossSignerId: null,
        bossSignedAt: null,
        bossRemark: null,
        items: [
          {
            category: '办公费',
            description: 'A4打印纸及墨盒采购',
            itemDate: '2026-12-17',
            amountCents: 48000,
          },
          {
            category: '快递费',
            description: '合同资料顺丰同城快递',
            itemDate: '2026-12-17',
            amountCents: 20000,
          },
        ],
        logs: [],
      },
      {
        id: 'demo-voucher-2',
        voucherNo: 'CL-20261218-001',
        type: 'travel' as const,
        status: 'pending_finance' as const,
        applicantId: 'demo-user-hr',
        department: '商务拓展部',
        title: '上海客户拜访差旅费报销',
        occurredDate: '2026-12-18',
        totalAmountCents: 342000,
        formData: {
          actualTraveler: '王伟',
          reason: '上海重点客户项目签约拜访',
          startDate: '2026-12-14',
          endDate: '2026-12-16',
          days: 3,
          destination: '上海',
          preBorrowedCents: 100000,
          netPayableCents: 242000,
          attachmentCount: 1,
        },
        financeReviewerId: null,
        financeReviewedAt: null,
        financeRemark: null,
        bossSignerId: null,
        bossSignedAt: null,
        bossRemark: null,
        items: [
          {
            category: '高铁',
            description: '往返二等座车票',
            itemDate: '2026-12-14',
            amountCents: 110600,
          },
          {
            category: '住宿',
            description: '虹桥商务区酒店2晚',
            itemDate: '2026-12-15',
            quantity: 2,
            amountCents: 196000,
          },
          {
            category: '出差补贴',
            description: '3天差旅餐补',
            itemDate: '2026-12-16',
            quantity: 3,
            amountCents: 35400,
          },
        ],
        logs: [
          {
            operatorId: 'demo-user-hr',
            action: 'submit' as const,
            fromStatus: 'draft' as const,
            toStatus: 'pending_finance' as const,
            comment: '提交财务审核',
          },
        ],
      },
      {
        id: 'demo-voucher-3',
        voucherNo: 'FK-20261218-001',
        type: 'payment' as const,
        status: 'pending_boss' as const,
        applicantId: 'demo-user-hr',
        department: '综合部',
        title: '第四季度写字楼物业及网络服务费',
        occurredDate: '2026-12-18',
        totalAmountCents: 1200000,
        formData: {
          paymentType: 'vendor_payment',
          payeeName: '星辰物业管理有限公司',
          bankName: '招商银行高新支行',
          bankAccount: '755901234567890',
          paymentMethod: 'bank_transfer',
          attachmentCount: 0,
          remark: '季度对公结算款',
        },
        financeReviewerId: 'demo-user-finance',
        financeReviewedAt: nowIso,
        financeRemark: '合同与增值税专票已核验无误',
        bossSignerId: null,
        bossSignedAt: null,
        bossRemark: null,
        items: [
          {
            category: '对公付款',
            description: 'Q4办公室物业管理及宽带费',
            itemDate: '2026-12-18',
            amountCents: 1200000,
          },
        ],
        logs: [
          {
            operatorId: 'demo-user-hr',
            action: 'submit' as const,
            fromStatus: 'draft' as const,
            toStatus: 'pending_finance' as const,
            comment: '请审批季度物业费',
          },
          {
            operatorId: 'demo-user-finance',
            action: 'finance_approve' as const,
            fromStatus: 'pending_finance' as const,
            toStatus: 'pending_boss' as const,
            comment: '票据齐全，同意呈报老板签字',
          },
        ],
      },
      {
        id: 'demo-voucher-4',
        voucherNo: 'FY-20261217-001',
        type: 'expense' as const,
        status: 'approved' as const,
        applicantId: 'demo-user-hr',
        department: '市场部',
        title: '客户答谢餐费报销',
        occurredDate: '2026-12-17',
        totalAmountCents: 158000,
        formData: { actualClaimant: '张敏', attachmentCount: 1, remark: '年底老客户答谢' },
        financeReviewerId: 'demo-user-finance',
        financeReviewedAt: nowIso,
        financeRemark: '发票合规',
        bossSignerId: 'demo-user-boss',
        bossSignedAt: nowIso,
        bossRemark: '同意报销',
        items: [
          {
            category: '招待费',
            description: '核心客户商务餐费',
            itemDate: '2026-12-16',
            amountCents: 158000,
          },
        ],
        logs: [
          {
            operatorId: 'demo-user-hr',
            action: 'submit' as const,
            fromStatus: 'draft' as const,
            toStatus: 'pending_finance' as const,
            comment: null,
          },
          {
            operatorId: 'demo-user-finance',
            action: 'finance_approve' as const,
            fromStatus: 'pending_finance' as const,
            toStatus: 'pending_boss' as const,
            comment: '发票合规',
          },
          {
            operatorId: 'demo-user-boss',
            action: 'boss_sign' as const,
            fromStatus: 'pending_boss' as const,
            toStatus: 'approved' as const,
            comment: '同意报销',
          },
        ],
      },
    ];

    for (const v of sampleVouchers) {
      appDb.db
        .insert(vouchers)
        .values({
          id: v.id,
          voucherNo: v.voucherNo,
          type: v.type,
          templateVersion: 'v1',
          status: v.status,
          applicantId: v.applicantId,
          department: v.department,
          title: v.title,
          occurredDate: v.occurredDate,
          totalAmountCents: v.totalAmountCents,
          totalAmountUpper: centsToChineseUpper(v.totalAmountCents),
          formDataJson: JSON.stringify(v.formData),
          financeReviewerId: v.financeReviewerId,
          financeReviewedAt: v.financeReviewedAt,
          financeRemark: v.financeRemark,
          bossSignerId: v.bossSignerId,
          bossSignedAt: v.bossSignedAt,
          bossSignaturePath: null,
          bossRemark: v.bossRemark,
          paidById: null,
          paidAt: null,
          paymentRefNo: null,
          printCount: 0,
          lastPrintedAt: null,
          lastRemindedAt: null,
          version: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      v.items.forEach((item, idx) => {
        appDb.db
          .insert(voucherItems)
          .values({
            id: crypto.randomUUID(),
            voucherId: v.id,
            sortOrder: idx,
            category: item.category,
            description: item.description,
            itemDate: item.itemDate,
            quantity: item.quantity ?? null,
            amountCents: item.amountCents,
            extraJson: null,
          })
          .run();
      });

      for (const log of v.logs) {
        appDb.db
          .insert(approvalLogs)
          .values({
            id: crypto.randomUUID(),
            voucherId: v.id,
            operatorId: log.operatorId,
            action: log.action,
            fromStatus: log.fromStatus,
            toStatus: log.toStatus,
            comment: log.comment,
            createdAt: nowIso,
          })
          .run();
      }
    }
  })();

  await saveAttachmentFile({
    appDb,
    voucherId: 'demo-voucher-2',
    uploadedBy: 'demo-user-hr',
    kind: 'invoice',
    originalName: '示例-上海差旅高铁电子票.png',
    buffer: buildDemoInvoicePng('travel'),
  });

  await saveAttachmentFile({
    appDb,
    voucherId: 'demo-voucher-4',
    uploadedBy: 'demo-user-hr',
    kind: 'invoice',
    originalName: '示例-客户答谢餐饮发票.png',
    buffer: buildDemoInvoicePng('expense'),
  });
}
