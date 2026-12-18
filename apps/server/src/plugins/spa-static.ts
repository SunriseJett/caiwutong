import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

const VERIFY_PATH_REGEX = /^\/WW_verify_[A-Za-z0-9_-]+\.txt$/;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Resolves the built SPA directory if enabled and `index.html` exists.
 */
export function resolveWebDistDir(option?: string | false): string | null {
  if (option === false || option === '') {
    return null;
  }

  const defaultDistDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../web/dist',
  );
  const candidate = option?.trim() || process.env.WEB_DIST_DIR?.trim() || defaultDistDir;
  const resolved = path.resolve(candidate);
  if (!fs.existsSync(path.join(resolved, 'index.html'))) {
    return null;
  }

  return resolved;
}

/**
 * Registers production static asset serving and SPA history fallback via `setNotFoundHandler`.
 */
export function registerSpaStatic(app: FastifyInstance, webDistDir: string): void {
  const rootDir = path.resolve(webDistDir);
  const indexHtmlPath = path.join(rootDir, 'index.html');

  app.setNotFoundHandler(async (request, reply) => {
    const rawUrl = request.raw.url ?? request.url;
    const queryIdx = rawUrl.indexOf('?');
    const rawPath = queryIdx >= 0 ? rawUrl.slice(0, queryIdx) : rawUrl;

    if (rawPath === '/api' || rawPath.startsWith('/api/')) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: `Route ${request.method}:${rawPath} not found`,
        statusCode: 404,
      });
    }

    if (VERIFY_PATH_REGEX.test(rawPath)) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: '校验文件不存在',
      });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: `Route ${request.method}:${rawPath} not found`,
        statusCode: 404,
      });
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      return reply.code(400).send({
        error: 'BAD_REQUEST',
        message: '无效的请求路径',
      });
    }

    const relativePath = decodedPath.replace(/^\/+/, '');
    if (relativePath.length > 0 && !relativePath.includes('\0')) {
      const candidatePath = path.resolve(rootDir, relativePath);
      if (candidatePath !== rootDir && candidatePath.startsWith(`${rootDir}${path.sep}`)) {
        try {
          const stat = await fs.promises.stat(candidatePath);
          if (stat.isFile()) {
            const ext = path.extname(candidatePath).toLowerCase();
            const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
            const isImmutableAsset = decodedPath.startsWith('/assets/') && ext !== '.html';
            const cacheControl =
              ext === '.html'
                ? 'no-cache'
                : isImmutableAsset
                  ? 'public, max-age=31536000, immutable'
                  : 'public, max-age=3600';

            reply
              .code(200)
              .header('Content-Type', contentType)
              .header('Content-Length', String(stat.size))
              .header('Cache-Control', cacheControl)
              .header('X-Content-Type-Options', 'nosniff');

            if (request.method === 'HEAD') {
              return reply.send('');
            }
            return reply.send(fs.createReadStream(candidatePath));
          }
        } catch {
          // Not a static file on disk; continue to SPA fallback check
        }
      }
    }

    if (decodedPath.startsWith('/assets/')) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: '静态资源不存在',
      });
    }

    const indexStat = await fs.promises.stat(indexHtmlPath);
    reply
      .code(200)
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Length', String(indexStat.size))
      .header('Cache-Control', 'no-cache')
      .header('X-Content-Type-Options', 'nosniff');

    if (request.method === 'HEAD') {
      return reply.send('');
    }
    return reply.send(fs.createReadStream(indexHtmlPath));
  });
}
