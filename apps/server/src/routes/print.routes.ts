import type { PaperSize, UserDTO, VoucherDTO } from '@caiwutong/shared';
import { paperSizeSchema, validatePrintTimestampOverride } from '@caiwutong/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { vouchers } from '../db/schema.js';
import { authenticate } from '../plugins/auth.js';
import {
  generateVoucherPdfBuffer,
  loadPrintSettings,
  loadVoucherAttachmentFiles,
  loadVoucherSignatureDataUrl,
  mergeVoucherWithAttachmentsPdf,
  type PrintSettings,
  PrintServiceError,
  recordVoucherPrint,
  renderVoucherHtml,
} from '../services/print.service.js';
import { StorageValidationError } from '../services/storage.service.js';
import { VoucherError } from '../services/voucher.service.js';

const optionalBoolQuerySchema = z
  .preprocess((v) => {
    if (v === 'true' || v === '1' || v === true) return true;
    if (v === 'false' || v === '0' || v === false) return false;
    if (v === '' || v === undefined) return undefined;
    return v;
  }, z.boolean().optional());

const optionalTrimmedStringSchema = z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  const trimmed = v.trim();
  return trimmed === '' ? undefined : trimmed;
}, z.string().optional());

const printPreviewQuerySchema = z.object({
  paperSize: z.preprocess((v) => (v === '' ? undefined : v), paperSizeSchema.optional()),
  showReprintWatermark: optionalBoolQuerySchema,
  includeReprintWatermark: optionalBoolQuerySchema,
  financeReviewedAtDisplay: optionalTrimmedStringSchema,
  bossSignedAtDisplay: optionalTrimmedStringSchema,
});

const exportPdfBodySchema = z
  .object({
    paperSize: paperSizeSchema.optional(),
    includeAttachments: z.boolean().optional().default(false),
    includeReprintWatermark: z.boolean().optional(),
    previewOnly: z.boolean().optional().default(false),
    financeReviewedAtDisplay: optionalTrimmedStringSchema,
    bossSignedAtDisplay: optionalTrimmedStringSchema,
  })
  .optional()
  .default({});

function resolveTimestampOverrides(
  user: UserDTO,
  rawFinance: string | undefined,
  rawBoss: string | undefined,
): { financeReviewedAtOverride?: string; bossSignedAtOverride?: string } {
  if (rawFinance === undefined && rawBoss === undefined) {
    return {};
  }
  const canOverride = user.roles.includes('finance') || user.roles.includes('admin');
  if (!canOverride) {
    throw new PrintServiceError(403, 'FORBIDDEN', '仅财务或管理员可在打印前调整审批显示时间');
  }
  const timeZone = process.env.PRINT_TIMEZONE?.trim() || 'Asia/Shanghai';
  const now = new Date();
  let financeReviewedAtOverride: string | undefined;
  let bossSignedAtOverride: string | undefined;

  if (rawFinance !== undefined) {
    const finCheck = validatePrintTimestampOverride(rawFinance, '财务审核时间', now, timeZone);
    if (finCheck.error || !finCheck.value) {
      throw new PrintServiceError(400, 'VALIDATION_ERROR', finCheck.error ?? '财务审核时间格式错误');
    }
    financeReviewedAtOverride = finCheck.value;
  }

  if (rawBoss !== undefined) {
    const bossCheck = validatePrintTimestampOverride(rawBoss, '总经理审批时间', now, timeZone);
    if (bossCheck.error || !bossCheck.value) {
      throw new PrintServiceError(400, 'VALIDATION_ERROR', bossCheck.error ?? '总经理审批时间格式错误');
    }
    bossSignedAtOverride = bossCheck.value;
  }

  return { financeReviewedAtOverride, bossSignedAtOverride };
}

function isPdfLibParseError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const name = err.name || err.constructor?.name || '';
  if (/PDF|EncryptedPDF|MissingPDFHeader|InvalidPDF/i.test(name)) {
    return true;
  }
  return /Failed to parse PDF|No PDF header found|Invalid PDF|Encrypted PDF|Not a JPEG|SOI not found|Invalid PNG/i.test(
    err.message,
  );
}

function handlePrintError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof VoucherError || err instanceof PrintServiceError) {
    return reply.code(err.statusCode).send({
      error: err.errorCode,
      message: err.message,
    });
  }
  if (err instanceof StorageValidationError) {
    return reply.code(400).send({
      error: 'VALIDATION_ERROR',
      message: err.message,
    });
  }
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
    return reply.code(404).send({
      error: 'NOT_FOUND',
      message: '关联附件文件或打印模板不存在',
    });
  }
  if (isPdfLibParseError(err)) {
    return reply.code(422).send({
      error: 'UNPROCESSABLE_ATTACHMENT',
      message: '附件文件已损坏或无法解析，无法合订导出 PDF',
    });
  }
  throw err;
}

async function prepareVoucherPrintContext(
  app: FastifyInstance,
  voucherId: string,
  currentUser: UserDTO,
  requestedPaperSize?: PaperSize,
  explicitWatermark?: boolean,
): Promise<{
  voucher: VoucherDTO;
  settings: PrintSettings;
  paperSize: PaperSize;
  showReprintWatermark: boolean;
  signatureDataUrl?: string;
}> {
  const voucher = app.voucherService.getById(voucherId, currentUser);
  const settings = loadPrintSettings(app.appDb);
  const paperSize = requestedPaperSize ?? settings.defaultPaperSize;
  const showReprintWatermark =
    explicitWatermark ?? (voucher.printCount >= 1 && settings.showReprintWatermarkByDefault);

  const row = app.appDb.db
    .select({ bossSignaturePath: vouchers.bossSignaturePath })
    .from(vouchers)
    .where(eq(vouchers.id, voucher.id))
    .get();

  const signatureDataUrl = await loadVoucherSignatureDataUrl(
    app.appConfig.dataDir,
    row?.bossSignaturePath,
  );

  return {
    voucher,
    settings,
    paperSize,
    showReprintWatermark,
    signatureDataUrl,
  };
}

export async function printRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>(
    '/api/vouchers/:id/print-preview',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const parsed = printPreviewQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '打印预览参数格式错误',
        });
      }

      try {
        const overrides = resolveTimestampOverrides(
          request.currentUser!,
          parsed.data.financeReviewedAtDisplay,
          parsed.data.bossSignedAtDisplay,
        );
        const ctx = await prepareVoucherPrintContext(
          app,
          request.params.id,
          request.currentUser!,
          parsed.data.paperSize,
          parsed.data.showReprintWatermark ?? parsed.data.includeReprintWatermark,
        );

        const html = await renderVoucherHtml(ctx.voucher, ctx.settings, {
          paperSize: ctx.paperSize,
          showReprintWatermark: ctx.showReprintWatermark,
          signatureDataUrl: ctx.signatureDataUrl,
          financeReviewedAtOverride: overrides.financeReviewedAtOverride,
          bossSignedAtOverride: overrides.bossSignedAtOverride,
          dataDir: app.appConfig.dataDir,
        });

        return reply
          .code(200)
          .header('Content-Type', 'text/html; charset=utf-8')
          .header(
            'Content-Security-Policy',
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:;",
          )
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'private, no-store')
          .send(html);
      } catch (err) {
        return handlePrintError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/vouchers/:id/export-pdf',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const parsed = exportPdfBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '导出 PDF 参数格式错误',
        });
      }

      try {
        const overrides = resolveTimestampOverrides(
          request.currentUser!,
          parsed.data.financeReviewedAtDisplay,
          parsed.data.bossSignedAtDisplay,
        );
        const ctx = await prepareVoucherPrintContext(
          app,
          request.params.id,
          request.currentUser!,
          parsed.data.paperSize,
          parsed.data.includeReprintWatermark,
        );

        let pdfBuffer = await generateVoucherPdfBuffer(
          ctx.voucher,
          ctx.settings,
          {
            paperSize: ctx.paperSize,
            showReprintWatermark: ctx.showReprintWatermark,
            signatureDataUrl: ctx.signatureDataUrl,
            financeReviewedAtOverride: overrides.financeReviewedAtOverride,
            bossSignedAtOverride: overrides.bossSignedAtOverride,
            dataDir: app.appConfig.dataDir,
          },
          app.chromiumPool,
        );

        if (parsed.data.includeAttachments) {
          const attachmentFiles = await loadVoucherAttachmentFiles(app.appDb, ctx.voucher.id);
          if (attachmentFiles.length > 0) {
            pdfBuffer = await mergeVoucherWithAttachmentsPdf(
              pdfBuffer,
              attachmentFiles,
              ctx.paperSize,
              app.chromiumPool,
            );
          }
        }

        let printCount = ctx.voucher.printCount;
        if (!parsed.data.previewOnly) {
          const printRecord = recordVoucherPrint(
            app.appDb,
            ctx.voucher.id,
            request.currentUser!.id,
            ctx.paperSize,
            parsed.data.includeAttachments,
          );
          printCount = printRecord.printCount;
        }

        const safeFileName = `${ctx.voucher.voucherNo}.pdf`.replace(/[\r\n\0"]/g, '');

        return reply
          .code(200)
          .header('Content-Type', 'application/pdf')
          .header(
            'Content-Disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(safeFileName)}`,
          )
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'private, no-store')
          .header('X-Print-Count', String(printCount))
          .send(pdfBuffer);
      } catch (err) {
        return handlePrintError(reply, err);
      }
    },
  );
}
