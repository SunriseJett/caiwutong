const FULL_MAX_EDGE = 1800;
const FULL_MAX_BYTES = 800 * 1024;
const FULL_INITIAL_QUALITY = 0.82;

const THUMB_MAX_EDGE = 480;
const THUMB_MAX_BYTES = 150 * 1024;
const THUMB_INITIAL_QUALITY = 0.72;

export interface CompressedInvoiceResult {
  fullBlob: Blob;
  thumbBlob: Blob;
}

interface DecodedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

/**
 * Returns true if the given file is a PDF document that should skip canvas compression.
 */
export function isPdfFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  return mime === 'application/pdf' || name.endsWith('.pdf');
}

function fitWithinMaxEdge(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= 0 || longest <= maxEdge) {
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    };
  }
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

async function decodeImageSource(file: File): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        if (typeof bitmap.close === 'function') {
          bitmap.close();
        }
      },
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取发票图片，请确认文件格式有效'));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('图片压缩导出失败'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality,
    );
  });
}

function drawWhiteAndImage(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  width: number,
  height: number,
): void {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
}

async function renderSizedJpeg(
  decoded: DecodedImageSource,
  maxEdge: number,
  initialQuality: number,
  maxBytes: number,
): Promise<Blob> {
  const dims = fitWithinMaxEdge(decoded.width, decoded.height, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器不支持 Canvas 2D 图片处理');
  }
  drawWhiteAndImage(ctx, decoded.source, dims.width, dims.height);

  let quality = initialQuality;
  let blob = await canvasToJpegBlob(canvas, quality);

  while (blob.size > maxBytes && quality > 0.45) {
    quality = Number(Math.max(0.45, quality - 0.1).toFixed(2));
    blob = await canvasToJpegBlob(canvas, quality);
  }

  // If still above target bytes on ultra-dense photos, downscale dimensions once more
  if (blob.size > maxBytes && Math.max(dims.width, dims.height) > 640) {
    const scaleDown = 0.75;
    canvas.width = Math.max(1, Math.round(dims.width * scaleDown));
    canvas.height = Math.max(1, Math.round(dims.height * scaleDown));
    const retryCtx = canvas.getContext('2d');
    if (retryCtx) {
      drawWhiteAndImage(retryCtx, decoded.source, canvas.width, canvas.height);
      blob = await canvasToJpegBlob(canvas, quality);
    }
  }

  return blob;
}

/**
 * Compresses an invoice image on an offscreen canvas into a full-resolution JPEG
 * (max edge <= 1800px, target <= 800KB) and a thumbnail JPEG (max edge <= 480px, target <= 150KB).
 */
export async function compressInvoiceImage(file: File): Promise<CompressedInvoiceResult> {
  if (isPdfFile(file)) {
    throw new Error('PDF 文件无需图片压缩，请直接上传原文件');
  }

  const decoded = await decodeImageSource(file);
  try {
    const fullBlob = await renderSizedJpeg(
      decoded,
      FULL_MAX_EDGE,
      FULL_INITIAL_QUALITY,
      FULL_MAX_BYTES,
    );
    const thumbBlob = await renderSizedJpeg(
      decoded,
      THUMB_MAX_EDGE,
      THUMB_INITIAL_QUALITY,
      THUMB_MAX_BYTES,
    );
    return { fullBlob, thumbBlob };
  } finally {
    decoded.cleanup();
  }
}
