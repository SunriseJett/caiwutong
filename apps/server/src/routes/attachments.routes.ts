import type { AttachmentKind, UserDTO } from '@caiwutong/shared';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { attachments, vouchers, type VoucherRow } from '../db/schema.js';
import { authenticate, requireRole } from '../plugins/auth.js';
import {
  decodeSignaturePng,
  deletePrivateFile,
  detectMagicMime,
  readPrivateFile,
  saveAttachmentFile,
  StorageValidationError,
} from '../services/storage.service.js';

interface UploadedFilePart {
  filename: string;
  buffer: Buffer;
}

function canReadVoucherAssets(user: UserDTO, voucher: VoucherRow): boolean {
  return (
    user.roles.includes('finance') ||
    user.roles.includes('boss') ||
    voucher.applicantId === user.id
  );
}

function canManageOwnInvoice(user: UserDTO): boolean {
  return user.roles.includes('hr') || user.roles.includes('finance');
}

function authorizeAttachmentMutation(
  user: UserDTO,
  voucher: VoucherRow,
  kind: AttachmentKind,
): { statusCode: number; error: string; message: string } | null {
  if (kind === 'invoice') {
    if (!canManageOwnInvoice(user) || voucher.applicantId !== user.id) {
      return {
        statusCode: 403,
        error: 'FORBIDDEN',
        message: '仅单据申请人本人可维护发票附件',
      };
    }
    if (voucher.status !== 'draft' && voucher.status !== 'rejected') {
      return {
        statusCode: 409,
        error: 'CONFLICT',
        message: '仅草稿或已驳回状态的单据允许上传或删除发票附件',
      };
    }
    return null;
  }

  if (!user.roles.includes('finance')) {
    return {
      statusCode: 403,
      error: 'FORBIDDEN',
      message: '仅财务人员可维护打款回单附件',
    };
  }
  if (voucher.status !== 'approved' && voucher.status !== 'paid') {
    return {
      statusCode: 409,
      error: 'CONFLICT',
      message: '仅已批准或已打款状态的单据允许上传或删除打款回单',
    };
  }
  return null;
}

function buildContentDisposition(rawName: string): string {
  const cleaned = rawName.replace(/[\r\n\0"]/g, '').trim() || 'attachment';
  return `inline; filename*=UTF-8''${encodeURIComponent(cleaned)}`;
}

export async function attachmentsRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { id: string }; Querystring: { kind?: string } }>(
    '/api/vouchers/:id/attachments',
    { preHandler: [authenticate] },
    async (request, reply) => {
      if (!request.isMultipart()) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '请使用 multipart/form-data 上传附件',
        });
      }

      const voucher = app.appDb.db
        .select()
        .from(vouchers)
        .where(eq(vouchers.id, request.params.id))
        .get();

      if (!voucher) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '报销单不存在',
        });
      }

      const currentUser = request.currentUser!;
      const isFinance = currentUser.roles.includes('finance');
      const isApplicantCreator =
        canManageOwnInvoice(currentUser) && voucher.applicantId === currentUser.id;

      if (!isFinance && !isApplicantCreator) {
        return reply.code(403).send({
          error: 'FORBIDDEN',
          message: '无权为该单据上传附件',
        });
      }

      if (voucher.status === 'voided') {
        return reply.code(409).send({
          error: 'CONFLICT',
          message: '已作废状态的单据禁止上传附件',
        });
      }

      if (!isFinance && voucher.status !== 'draft' && voucher.status !== 'rejected') {
        return reply.code(409).send({
          error: 'CONFLICT',
          message: '仅草稿或已驳回状态的单据允许上传发票附件',
        });
      }

      const fields: Record<string, string> = {};
      let mainFile: UploadedFilePart | undefined;
      let thumbFile: UploadedFilePart | undefined;

      try {
        for await (const part of request.parts()) {
          if (part.type === 'field') {
            fields[part.fieldname] = String(part.value ?? '');
            continue;
          }

          const buffer = await part.toBuffer();
          if (part.file.truncated) {
            return reply.code(400).send({
              error: 'VALIDATION_ERROR',
              message: '单个附件大小不能超过 15MB',
            });
          }

          if (part.fieldname === 'thumb') {
            if (!thumbFile && buffer.length > 0) {
              thumbFile = {
                filename: part.filename || 'thumb',
                buffer,
              };
            }
          } else if (part.fieldname === 'file' || !mainFile) {
            mainFile = {
              filename: part.filename || 'attachment',
              buffer,
            };
          }
        }
      } catch (err) {
        const fastifyErr = err as { code?: string; statusCode?: number; message?: string };
        if (fastifyErr.code === 'FST_REQ_FILE_TOO_LARGE' || fastifyErr.statusCode === 413) {
          return reply.code(413).send({
            error: 'PAYLOAD_TOO_LARGE',
            message: '单个附件大小不能超过 15MB',
          });
        }
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: fastifyErr.message || '附件表单解析失败',
        });
      }

      const rawKind = (fields['kind'] ?? request.query?.kind ?? 'invoice').trim();
      if (rawKind !== 'invoice' && rawKind !== 'payment_receipt') {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '无效的附件类型，仅支持 invoice 或 payment_receipt',
        });
      }
      const kind: AttachmentKind = rawKind;

      const authFailure = authorizeAttachmentMutation(request.currentUser!, voucher, kind);
      if (authFailure) {
        return reply.code(authFailure.statusCode).send({
          error: authFailure.error,
          message: authFailure.message,
        });
      }

      if (!mainFile) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '请选择要上传的附件文件',
        });
      }

      try {
        const result = await saveAttachmentFile({
          appDb: app.appDb,
          voucherId: voucher.id,
          uploadedBy: request.currentUser!.id,
          kind,
          originalName: mainFile.filename,
          buffer: mainFile.buffer,
          thumbBuffer: thumbFile?.buffer,
          thumbOriginalName: thumbFile?.filename,
        });

        return reply.code(201).send({
          attachment: result.attachment,
          duplicateWarning: result.duplicateWarning,
        });
      } catch (err) {
        if (err instanceof StorageValidationError) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: err.message,
          });
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/attachments/:id',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const attachment = app.appDb.db
        .select()
        .from(attachments)
        .where(eq(attachments.id, request.params.id))
        .get();

      if (!attachment) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '附件不存在',
        });
      }

      const voucher = app.appDb.db
        .select()
        .from(vouchers)
        .where(eq(vouchers.id, attachment.voucherId))
        .get();

      if (!voucher) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '关联报销单不存在',
        });
      }

      const authFailure = authorizeAttachmentMutation(
        request.currentUser!,
        voucher,
        attachment.kind,
      );
      if (authFailure) {
        return reply.code(authFailure.statusCode).send({
          error: authFailure.error,
          message: authFailure.message,
        });
      }

      app.appDb.db.delete(attachments).where(eq(attachments.id, attachment.id)).run();

      const pathsToDelete = [attachment.storagePath, attachment.thumbPath].filter(
        (relPath): relPath is string => Boolean(relPath),
      );
      for (const relPath of pathsToDelete) {
        try {
          await deletePrivateFile(app.appDb.dataDir, relPath);
        } catch (err) {
          request.log.warn(
            { err, attachmentId: attachment.id, relPath },
            'Failed to delete private attachment file after DB removal',
          );
        }
      }

      return reply.code(200).send({
        deleted: true,
        id: attachment.id,
      });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { thumb?: string } }>(
    '/api/attachments/:id/file',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const attachment = app.appDb.db
        .select()
        .from(attachments)
        .where(eq(attachments.id, request.params.id))
        .get();

      if (!attachment) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '附件不存在',
        });
      }

      const voucher = app.appDb.db
        .select()
        .from(vouchers)
        .where(eq(vouchers.id, attachment.voucherId))
        .get();

      if (!voucher) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '关联报销单不存在',
        });
      }

      if (!canReadVoucherAssets(request.currentUser!, voucher)) {
        return reply.code(403).send({
          error: 'FORBIDDEN',
          message: '无权访问该单据的私有附件',
        });
      }

      const wantThumb = request.query?.thumb === 'true' || request.query?.thumb === '1';
      const servingThumb = wantThumb && Boolean(attachment.thumbPath);
      const targetRelPath = servingThumb ? attachment.thumbPath! : attachment.storagePath;

      try {
        const buffer = await readPrivateFile(app.appDb.dataDir, targetRelPath);
        const contentType = servingThumb
          ? (detectMagicMime(buffer) ?? 'image/jpeg')
          : attachment.mimeType;
        const dispName = servingThumb ? `thumb-${attachment.originalName}` : attachment.originalName;

        return reply
          .code(200)
          .header('Content-Type', contentType)
          .header('Content-Disposition', buildContentDisposition(dispName))
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'private, no-store')
          .send(buffer);
      } catch (err) {
        if (err instanceof StorageValidationError) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: err.message,
          });
        }
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reply.code(404).send({
            error: 'NOT_FOUND',
            message: '附件文件不存在',
          });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/vouchers/:id/signature',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const voucher = app.appDb.db
        .select()
        .from(vouchers)
        .where(eq(vouchers.id, request.params.id))
        .get();

      if (!voucher) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '报销单不存在',
        });
      }

      if (!canReadVoucherAssets(request.currentUser!, voucher)) {
        return reply.code(403).send({
          error: 'FORBIDDEN',
          message: '无权访问该单据的签名文件',
        });
      }

      if (!voucher.bossSignaturePath) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '该单据尚未签批或签名文件不存在',
        });
      }

      try {
        const buffer = await readPrivateFile(app.appDb.dataDir, voucher.bossSignaturePath);
        return reply
          .code(200)
          .header('Content-Type', 'image/png')
          .header('Content-Disposition', buildContentDisposition(`${voucher.voucherNo}-signature.png`))
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'private, no-store')
          .send(buffer);
      } catch (err) {
        if (err instanceof StorageValidationError) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: err.message,
          });
        }
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reply.code(404).send({
            error: 'NOT_FOUND',
            message: '签名文件不存在',
          });
        }
        throw err;
      }
    },
  );

  app.get(
    '/api/me/last-signature',
    { preHandler: [authenticate, requireRole('boss')] },
    async (request, reply) => {
      const rows = app.appDb.db
        .select({
          id: vouchers.id,
          voucherNo: vouchers.voucherNo,
          bossSignedAt: vouchers.bossSignedAt,
          bossSignaturePath: vouchers.bossSignaturePath,
        })
        .from(vouchers)
        .where(
          and(
            eq(vouchers.bossSignerId, request.currentUser!.id),
            isNotNull(vouchers.bossSignaturePath),
          ),
        )
        .orderBy(desc(vouchers.bossSignedAt))
        .limit(5)
        .all();

      for (const row of rows) {
        try {
          const buffer = await readPrivateFile(app.appDb.dataDir, row.bossSignaturePath!);
          const dataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
          decodeSignaturePng(dataUrl);
          return reply
            .code(200)
            .header('Cache-Control', 'private, no-store')
            .send({
              lastSignature: {
                signatureDataUrl: dataUrl,
                signedAt: row.bossSignedAt,
                voucherNo: row.voucherNo,
              },
            });
        } catch {
          // 文件缺失/损坏/非法 → 尝试下一条
        }
      }

      return reply
        .code(200)
        .header('Cache-Control', 'private, no-store')
        .send({ lastSignature: null });
    },
  );
}
