import { z } from 'zod';

const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式需为 YYYY-MM-DD');

export const userRoleSchema = z.enum(['hr', 'finance', 'boss', 'admin']);
export const voucherTypeSchema = z.enum(['expense', 'travel', 'payment']);
export const paperSizeSchema = z.enum(['A4_PORTRAIT', 'A5_LANDSCAPE']);
export const notifyChannelSchema = z.enum(['mock', 'wecom', 'webhook']);

export const voucherItemSchema = z.object({
  category: z.string().trim().min(1, '费用类别不能为空').max(100),
  description: z.string().trim().min(1, '摘要说明不能为空').max(500),
  itemDate: z.string().trim().min(1, '发生日期不能为空').max(50),
  quantity: z.number().positive().optional().nullable(),
  amountCents: z.number().int('金额必须为整数分').positive('明细金额必须大于 0'),
  extra: z.record(z.string(), z.unknown()).optional().nullable(),
});

function validatePaymentAndTravelFormData(
  type: 'expense' | 'travel' | 'payment' | undefined,
  formData: Record<string, unknown> | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!formData) {
    return;
  }

  const paymentType = formData['paymentType'];
  const isLoan = paymentType === 'loan' || paymentType === '员工借款';

  if ((type === 'payment' || paymentType !== undefined) && isLoan) {
    const repayDate = formData['expectedRepayDate'];
    if (typeof repayDate !== 'string' || repayDate.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'expectedRepayDate'],
        message: '借款类型单据必须填写预计归还/冲账日期',
      });
    }
  }

  if ((type === 'travel' || type === undefined) && formData['preBorrowedCents'] !== undefined) {
    const pre = formData['preBorrowedCents'];
    if (typeof pre !== 'number' || !Number.isInteger(pre) || pre < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['formData', 'preBorrowedCents'],
        message: '预借旅费必须为非负整数分',
      });
    }
  }
}

export const createVoucherSchema = z
  .object({
    type: voucherTypeSchema,
    department: z.string().trim().min(1, '部门不能为空').max(100),
    title: z.string().trim().min(1, '事由摘要不能为空').max(200),
    occurredDate: dateStringSchema,
    items: z.array(voucherItemSchema).min(1, '至少需要一条费用明细'),
    formData: z.record(z.string(), z.unknown()).optional().default({}),
    submitImmediately: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    validatePaymentAndTravelFormData(data.type, data.formData, ctx);
  });

export const updateVoucherSchema = z
  .object({
    type: voucherTypeSchema.optional(),
    department: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    occurredDate: dateStringSchema.optional(),
    items: z.array(voucherItemSchema).min(1, '至少需要一条费用明细').optional(),
    formData: z.record(z.string(), z.unknown()).optional(),
    version: z.number().int().positive().optional(),
  })
  .superRefine((data, ctx) => {
    validatePaymentAndTravelFormData(data.type, data.formData, ctx);
  });

export const reviewActionSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    version: z.number().int().positive(),
    comment: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'reject' && (!data.comment || data.comment.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['comment'],
        message: '驳回单据必须填写审核意见',
      });
    }
  });

export const bossSignSchema = z
  .object({
    action: z.enum(['sign', 'approve', 'reject']),
    version: z.number().int().positive(),
    signatureDataUrl: z.string().trim().optional(),
    comment: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'reject') {
      if (!data.comment || data.comment.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['comment'],
          message: '驳回单据必须填写驳回原因',
        });
      }
    } else if (!data.signatureDataUrl || data.signatureDataUrl.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signatureDataUrl'],
        message: '老板签字通过必须提供手写签名图片',
      });
    }
  });

export const markPaidSchema = z.object({
  version: z.number().int().positive(),
  paymentRefNo: z.string().trim().max(120).optional(),
  comment: z.string().trim().max(500).optional(),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64),
  password: z.string().min(1, '请输入密码').max(128),
  clientType: z.enum(['web', 'android']).optional().default('web'),
  deviceName: z.string().trim().max(100).optional(),
});

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '用户名至少 2 位')
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, '用户名仅支持字母、数字及 _.-'),
  password: z.string().min(6, '密码至少 6 位').max(128),
  realName: z.string().trim().min(1, '真实姓名不能为空').max(64),
  phone: z.string().trim().max(32).optional().nullable(),
  wecomUserId: z.string().trim().max(64).optional().nullable(),
  roles: z.array(userRoleSchema).min(1, '至少分配一个角色'),
  isActive: z.boolean().optional().default(true),
});

export const updateSettingsSchema = z.object({
  companyName: z.string().trim().min(1, '公司抬头不能为空').max(120).optional(),
  defaultPaperSize: paperSizeSchema.optional(),
  allowSelfApproval: z.boolean().optional(),
  showReprintWatermarkByDefault: z.boolean().optional(),
  notifyChannel: notifyChannelSchema.optional(),
  wecomCorpId: z.string().trim().max(128).optional(),
  wecomAgentId: z.string().trim().max(64).optional(),
  wecomSecret: z.string().trim().max(256).optional(),
  wecomWebhookUrl: z.string().trim().url('Webhook 地址格式无效').or(z.literal('')).optional(),
  publicBaseUrl: z.string().trim().url('公开访问地址格式无效').or(z.literal('')).optional(),
  overdueRemindHours: z.number().int().min(0).max(720).optional(),
});

export type CreateVoucherInput = z.infer<typeof createVoucherSchema>;
export type UpdateVoucherInput = z.infer<typeof updateVoucherSchema>;
export type ReviewActionInput = z.infer<typeof reviewActionSchema>;
export type BossSignInput = z.infer<typeof bossSignSchema>;
export type MarkPaidInput = z.infer<typeof markPaidSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
