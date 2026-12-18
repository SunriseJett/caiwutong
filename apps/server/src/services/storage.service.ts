import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AttachmentDTO, AttachmentKind } from '@caiwutong/shared';
import { and, eq, ne } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import { attachments, vouchers } from '../db/schema.js';

const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_SEGMENT_PATTERN = /^[a-zA-Z0-9_-]+$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_SIGNATURE_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

export type AllowedAttachmentMime =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'application/pdf';

const MIME_TO_EXT: Record<AllowedAttachmentMime, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

const EXT_TO_MIME: Record<string, AllowedAttachmentMime> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

export interface SaveAttachmentFileOptions {
  appDb: AppDb;
  voucherId: string;
  uploadedBy: string;
  kind?: AttachmentKind;
  originalName: string;
  buffer: Buffer;
  thumbBuffer?: Buffer;
  thumbOriginalName?: string;
}

export interface SaveAttachmentResult {
  attachmentId: string;
  duplicateWarning: boolean;
  attachment: AttachmentDTO;
}

export class StorageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageValidationError';
  }
}

/**
 * Validates and decodes a Base64 PNG signature string (with optional `data:image/png;base64,` prefix).
 */
export function decodeSignaturePng(base64DataUrl: string): Buffer {
  const trimmed = base64DataUrl.trim();
  if (!trimmed) {
    throw new StorageValidationError('签名图片不能为空');
  }

  let base64Payload = trimmed;
  if (trimmed.startsWith('data:')) {
    const match = /^data:image\/png;base64,(.+)$/is.exec(trimmed);
    if (!match?.[1]) {
      throw new StorageValidationError('签名图片必须为 PNG 格式的 Base64 Data URL');
    }
    base64Payload = match[1];
  }

  const normalized = base64Payload.replace(/\s+/g, '');
  if (!normalized || normalized.length % 4 !== 0 || !BASE64_PATTERN.test(normalized)) {
    throw new StorageValidationError('签名图片 Base64 编码格式无效');
  }

  const buffer = Buffer.from(normalized, 'base64');
  if (buffer.length < PNG_MAGIC_BYTES.length || buffer.length > MAX_SIGNATURE_BYTES) {
    throw new StorageValidationError('签名图片尺寸或内容无效');
  }

  if (!buffer.subarray(0, PNG_MAGIC_BYTES.length).equals(PNG_MAGIC_BYTES)) {
    throw new StorageValidationError('签名图片文件头校验失败，仅支持标准 PNG 图片');
  }

  return buffer;
}

function prepareSignatureWrite(
  dataDir: string,
  voucherId: string,
  base64DataUrl: string,
): { pngBuffer: Buffer; signaturesDir: string; targetPath: string; relPath: string } {
  if (!SAFE_SEGMENT_PATTERN.test(voucherId)) {
    throw new StorageValidationError('无效的单据标识，无法保存签名文件');
  }

  const pngBuffer = decodeSignaturePng(base64DataUrl);
  const signaturesDir = path.resolve(dataDir, 'uploads', 'signatures');
  const fileName = `${voucherId}.png`;
  return {
    pngBuffer,
    signaturesDir,
    targetPath: path.join(signaturesDir, fileName),
    relPath: `signatures/${fileName}`,
  };
}

/**
 * Persists a validated boss signature PNG to `${dataDir}/uploads/signatures/${voucherId}.png`
 * and returns the relative storage path `signatures/${voucherId}.png`.
 */
export async function saveSignaturePng(
  dataDir: string,
  voucherId: string,
  base64DataUrl: string,
): Promise<string> {
  const { pngBuffer, signaturesDir, targetPath, relPath } = prepareSignatureWrite(
    dataDir,
    voucherId,
    base64DataUrl,
  );
  await fsp.mkdir(signaturesDir, { recursive: true });
  await fsp.writeFile(targetPath, pngBuffer);
  return relPath;
}

/**
 * Synchronously persists a validated boss signature PNG via temp-file + atomic rename
 * so callers inside SQLite write transactions roll back cleanly if disk write fails.
 */
export function saveSignaturePngSync(
  dataDir: string,
  voucherId: string,
  base64DataUrl: string,
): string {
  const { pngBuffer, signaturesDir, targetPath, relPath } = prepareSignatureWrite(
    dataDir,
    voucherId,
    base64DataUrl,
  );
  fs.mkdirSync(signaturesDir, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, pngBuffer);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
  return relPath;
}

/**
 * Detects file MIME type strictly from leading magic bytes.
 */
export function detectMagicMime(buf: Buffer): AllowedAttachmentMime | null {
  if (!Buffer.isBuffer(buf) || buf.length < 3) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47
  if (
    buf.length >= 4 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PDF: %PDF- (25 50 44 46 2D)
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  return null;
}

/**
 * Computes lowercase hex SHA-256 digest of a file buffer.
 */
export function computeSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sanitizeOriginalFileName(rawName: string | undefined): string {
  const base = path.basename((rawName ?? '').replace(/[\r\n\0]/g, '').trim());
  return base || 'attachment';
}

function validateMagicAndExtension(buf: Buffer, originalName: string): AllowedAttachmentMime {
  const detected = detectMagicMime(buf);
  if (!detected) {
    throw new StorageValidationError(
      '不支持的文件格式或文件头魔数校验失败，仅支持 JPG、PNG、WebP、PDF',
    );
  }

  const ext = path.extname(originalName).toLowerCase();
  if (ext) {
    const expectedMime = EXT_TO_MIME[ext];
    if (!expectedMime || expectedMime !== detected) {
      throw new StorageValidationError('文件扩展名与实际文件头类型不匹配');
    }
  }

  return detected;
}

function resolveSafeUploadPath(
  dataDir: string,
  relPath: string,
): { uploadsRoot: string; resolvedPath: string } {
  if (
    !relPath ||
    typeof relPath !== 'string' ||
    relPath.includes('\0') ||
    relPath.includes('\\') ||
    path.isAbsolute(relPath)
  ) {
    throw new StorageValidationError('非法的私有文件路径');
  }

  const segments = relPath.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new StorageValidationError('检测到非法路径穿越片段');
  }

  const uploadsRoot = path.resolve(dataDir, 'uploads');
  const resolvedPath = path.resolve(uploadsRoot, relPath);
  if (resolvedPath === uploadsRoot || !resolvedPath.startsWith(uploadsRoot + path.sep)) {
    throw new StorageValidationError('私有文件路径超出允许存储根目录');
  }

  return { uploadsRoot, resolvedPath };
}

/**
 * Safely reads a private file under `${dataDir}/uploads/`, rejecting path traversal and symlink escapes.
 */
export async function readPrivateFile(dataDir: string, relPath: string): Promise<Buffer> {
  const { uploadsRoot, resolvedPath } = resolveSafeUploadPath(dataDir, relPath);

  const realRoot = await fsp.realpath(uploadsRoot);
  const realTarget = await fsp.realpath(resolvedPath);
  if (realTarget === realRoot || !realTarget.startsWith(realRoot + path.sep)) {
    throw new StorageValidationError('检测到非法符号链接越权访问');
  }

  return fsp.readFile(realTarget);
}

/**
 * Safely deletes a private file under `${dataDir}/uploads/`, ignoring missing files.
 */
export async function deletePrivateFile(dataDir: string, relPath: string): Promise<void> {
  const { uploadsRoot, resolvedPath } = resolveSafeUploadPath(dataDir, relPath);

  let stat: fs.Stats;
  try {
    stat = await fsp.lstat(resolvedPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    throw new StorageValidationError('拒绝通过符号链接删除文件');
  }

  const realRoot = await fsp.realpath(uploadsRoot);
  const realParent = await fsp.realpath(path.dirname(resolvedPath));
  if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
    throw new StorageValidationError('私有文件父目录超出允许存储根目录');
  }

  try {
    await fsp.unlink(resolvedPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}

/**
 * Validates magic bytes, size, and SHA-256 duplicate invoices, persists private files under
 * `${dataDir}/uploads/attachments/${voucherId}/`, and inserts the `attachments` DB record.
 */
export async function saveAttachmentFile(
  opts: SaveAttachmentFileOptions,
): Promise<SaveAttachmentResult> {
  const kind: AttachmentKind = opts.kind ?? 'invoice';
  if (kind !== 'invoice' && kind !== 'payment_receipt') {
    throw new StorageValidationError('无效的附件类型，仅支持 invoice 或 payment_receipt');
  }

  if (!SAFE_SEGMENT_PATTERN.test(opts.voucherId)) {
    throw new StorageValidationError('无效的单据标识，无法保存附件');
  }

  if (opts.buffer.length === 0) {
    throw new StorageValidationError('上传附件不能为空');
  }
  if (opts.buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new StorageValidationError('单个附件大小不能超过 15MB');
  }

  const safeOriginalName = sanitizeOriginalFileName(opts.originalName);
  const mimeType = validateMagicAndExtension(opts.buffer, safeOriginalName);

  let thumbMime: AllowedAttachmentMime | null = null;
  if (opts.thumbBuffer && opts.thumbBuffer.length > 0) {
    if (opts.thumbBuffer.length > MAX_ATTACHMENT_BYTES) {
      throw new StorageValidationError('缩略图大小不能超过 15MB');
    }
    const safeThumbName = opts.thumbOriginalName
      ? sanitizeOriginalFileName(opts.thumbOriginalName)
      : '';
    thumbMime = validateMagicAndExtension(opts.thumbBuffer, safeThumbName);
    if (thumbMime === 'application/pdf') {
      throw new StorageValidationError('缩略图必须为图片格式（JPG/PNG/WebP）');
    }
  }

  const fileHash = computeSha256(opts.buffer);

  let duplicateWarning = false;
  if (kind === 'invoice') {
    const existingDup = opts.appDb.db
      .select({ id: attachments.id })
      .from(attachments)
      .innerJoin(vouchers, eq(attachments.voucherId, vouchers.id))
      .where(
        and(
          eq(attachments.kind, 'invoice'),
          eq(attachments.fileHash, fileHash),
          ne(vouchers.status, 'voided'),
        ),
      )
      .get();
    duplicateWarning = Boolean(existingDup);
  }

  const attachmentId = crypto.randomUUID();
  const ext = MIME_TO_EXT[mimeType];
  const relStoragePath = `attachments/${opts.voucherId}/${attachmentId}${ext}`;
  const relThumbPath =
    thumbMime && opts.thumbBuffer
      ? `attachments/${opts.voucherId}/${attachmentId}_thumb${MIME_TO_EXT[thumbMime]}`
      : null;

  const voucherAttachDir = path.resolve(opts.appDb.dataDir, 'uploads', 'attachments', opts.voucherId);
  fs.mkdirSync(voucherAttachDir, { recursive: true });

  const absMainPath = path.resolve(opts.appDb.dataDir, 'uploads', relStoragePath);
  const absThumbPath = relThumbPath
    ? path.resolve(opts.appDb.dataDir, 'uploads', relThumbPath)
    : null;

  const writtenPaths: string[] = [];
  try {
    await fsp.writeFile(absMainPath, opts.buffer);
    writtenPaths.push(absMainPath);

    if (absThumbPath && opts.thumbBuffer) {
      await fsp.writeFile(absThumbPath, opts.thumbBuffer);
      writtenPaths.push(absThumbPath);
    }

    const nowIso = new Date().toISOString();
    opts.appDb.db
      .insert(attachments)
      .values({
        id: attachmentId,
        voucherId: opts.voucherId,
        kind,
        originalName: safeOriginalName,
        mimeType,
        fileSize: opts.buffer.length,
        fileHash,
        storagePath: relStoragePath,
        thumbPath: relThumbPath,
        uploadedBy: opts.uploadedBy,
        createdAt: nowIso,
      })
      .run();

    const attachment: AttachmentDTO = {
      id: attachmentId,
      voucherId: opts.voucherId,
      kind,
      originalName: safeOriginalName,
      mimeType,
      fileSize: opts.buffer.length,
      fileHash,
      hasThumb: Boolean(relThumbPath),
      duplicateWarning,
      uploadedBy: opts.uploadedBy,
      createdAt: nowIso,
    };

    return {
      attachmentId,
      duplicateWarning,
      attachment,
    };
  } catch (err) {
    await Promise.all(writtenPaths.map((p) => fsp.unlink(p).catch(() => undefined)));
    throw err;
  }
}
