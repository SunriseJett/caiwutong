import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_SEGMENT_PATTERN = /^[a-zA-Z0-9_-]+$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_SIGNATURE_BYTES = 5 * 1024 * 1024;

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

/**
 * Persists a validated boss signature PNG to `${dataDir}/uploads/signatures/${voucherId}.png`
 * and returns the relative storage path `signatures/${voucherId}.png`.
 */
export async function saveSignaturePng(
  dataDir: string,
  voucherId: string,
  base64DataUrl: string,
): Promise<string> {
  if (!SAFE_SEGMENT_PATTERN.test(voucherId)) {
    throw new StorageValidationError('无效的单据标识，无法保存签名文件');
  }

  const pngBuffer = decodeSignaturePng(base64DataUrl);
  const signaturesDir = path.resolve(dataDir, 'uploads', 'signatures');
  fs.mkdirSync(signaturesDir, { recursive: true });

  const fileName = `${voucherId}.png`;
  const targetPath = path.join(signaturesDir, fileName);
  await fsp.writeFile(targetPath, pngBuffer);

  return `signatures/${fileName}`;
}
