import {
  bossSignSchema,
  createVoucherSchema,
  reviewActionSchema,
  updateVoucherSchema,
  validateDateRange,
  validateHistoricalDate,
  voucherTypeSchema,
} from '@caiwutong/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../plugins/auth.js';
import { VoucherError } from '../services/voucher.service.js';

const voucherStatusSchema = z.enum([
  'draft',
  'pending_finance',
  'pending_boss',
  'approved',
  'paid',
  'rejected',
  'voided',
]);

function createOptionalHistoricalDateSchema(label: string) {
  return z
    .string()
    .trim()
    .superRefine((val, ctx) => {
      const err = validateHistoricalDate(val, label);
      if (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err,
        });
      }
    })
    .optional();
}

const DEFAULT_LIST_PAGE_SIZE = 20;
const MAX_LIST_PAGE_SIZE = 100;

function parseOptionalPositiveInt(
  value: unknown,
): number | unknown {
  if (value === '' || value === undefined || value === null) return undefined;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return value;
}

const listQuerySchema = z
  .object({
    status: z.preprocess((v) => (v === '' ? undefined : v), voucherStatusSchema.optional()),
    type: z.preprocess((v) => (v === '' ? undefined : v), voucherTypeSchema.optional()),
    q: z.string().trim().max(120).optional(),
    fromDate: z.preprocess(
      (v) => (v === '' ? undefined : v),
      createOptionalHistoricalDateSchema('发生日期起'),
    ),
    toDate: z.preprocess(
      (v) => (v === '' ? undefined : v),
      createOptionalHistoricalDateSchema('发生日期止'),
    ),
    mine: z
      .preprocess((v) => {
        if (v === 'true' || v === '1' || v === true) return true;
        if (v === 'false' || v === '0' || v === false || v === '' || v === undefined) return false;
        return v;
      }, z.boolean())
      .optional(),
    page: z.preprocess(parseOptionalPositiveInt, z.number().int().min(1).max(100_000).optional()),
    pageSize: z.preprocess(
      parseOptionalPositiveInt,
      z.number().int().min(1).max(MAX_LIST_PAGE_SIZE).optional(),
    ),
  })
  .superRefine((data, ctx) => {
    const rangeErr = validateDateRange(data.fromDate, data.toDate, {
      from: '发生日期起',
      to: '发生日期止',
    });
    if (rangeErr) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toDate'],
        message: rangeErr,
      });
    }
  });

const optionalVersionCommentSchema = z
  .object({
    version: z.number().int().positive().optional(),
    comment: z.string().trim().max(500).optional(),
  })
  .optional()
  .default({});

const remindBodySchema = z
  .object({
    comment: z.string().trim().max(500).optional(),
  })
  .optional()
  .default({});

function handleVoucherError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof VoucherError) {
    return reply.code(err.statusCode).send({
      error: err.errorCode,
      message: err.message,
    });
  }
  throw err;
}

export async function vouchersRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/vouchers', { preHandler: [authenticate] }, async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '查询参数格式错误',
      });
    }

    try {
      const result = app.voucherService.list(
        {
          ...parsed.data,
          page: parsed.data.page ?? 1,
          pageSize: parsed.data.pageSize ?? DEFAULT_LIST_PAGE_SIZE,
        },
        request.currentUser!,
      );
      return reply.code(200).send(result);
    } catch (err) {
      return handleVoucherError(reply, err);
    }
  });

  app.post(
    '/api/vouchers',
    { preHandler: [authenticate, requireRole('hr', 'finance', 'rd')] },
    async (request, reply) => {
    const parsed = createVoucherSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '报销单参数校验失败',
      });
    }

    try {
      const voucher = app.voucherService.create(parsed.data, request.currentUser!);
      return reply.code(201).send({ voucher });
    } catch (err) {
      return handleVoucherError(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>(
    '/api/vouchers/:id',
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        const voucher = app.voucherService.getById(request.params.id, request.currentUser!);
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/vouchers/:id',
    { preHandler: [authenticate, requireRole('hr', 'finance', 'rd')] },
    async (request, reply) => {
      const parsed = updateVoucherSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '报销单更新参数校验失败',
        });
      }

      try {
        const voucher = app.voucherService.update(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/submit',
    { preHandler: [authenticate, requireRole('hr', 'finance', 'rd')] },
    async (request, reply) => {
      const parsed = optionalVersionCommentSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '提交参数校验失败',
        });
      }

      try {
        const voucher = app.voucherService.submit(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/finance-review',
    { preHandler: [authenticate, requireRole('finance')] },
    async (request, reply) => {
      const parsed = reviewActionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '财务审核参数校验失败',
        });
      }

      try {
        const voucher = app.voucherService.financeReview(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/boss-sign',
    { preHandler: [authenticate, requireRole('boss')] },
    async (request, reply) => {
      const parsed = bossSignSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '老板签批参数校验失败',
        });
      }

      try {
        const voucher = await app.voucherService.bossSign(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/withdraw',
    { preHandler: [authenticate, requireRole('hr', 'finance', 'rd')] },
    async (request, reply) => {
      const parsed = optionalVersionCommentSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '撤回参数校验失败',
        });
      }

      try {
        const voucher = app.voucherService.withdraw(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/void',
    { preHandler: [authenticate, requireRole('hr', 'finance', 'rd')] },
    async (request, reply) => {
      const parsed = optionalVersionCommentSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '作废参数校验失败',
        });
      }

      try {
        const voucher = app.voucherService.voidVoucher(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send({ voucher });
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/remind',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const parsed = remindBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '催办参数校验失败',
        });
      }

      try {
        const result = app.voucherService.remind(
          request.params.id,
          parsed.data,
          request.currentUser!,
        );
        return reply.code(200).send(result);
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );

  app.get(
    '/api/ledger/export',
    { preHandler: [authenticate, requireRole('finance', 'boss', 'admin')] },
    async (request, reply) => {
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '导出参数格式错误',
        });
      }

      try {
        const { csv, filename } = app.voucherService.exportLedgerCsv(
          parsed.data,
          request.currentUser!,
        );
        return reply
          .code(200)
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="${filename}"`)
          .send(csv);
      } catch (err) {
        return handleVoucherError(reply, err);
      }
    },
  );
}
