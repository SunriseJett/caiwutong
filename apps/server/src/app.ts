import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig } from './config.js';
import { initDb } from './db/index.js';
import { seedDatabase } from './db/seed.js';
import { registerSpaStatic, resolveWebDistDir } from './plugins/spa-static.js';
import { authRoutes } from './routes/auth.routes.js';
import { attachmentsRoutes } from './routes/attachments.routes.js';
import { printRoutes } from './routes/print.routes.js';
import { settingsRoutes } from './routes/settings.routes.js';
import { usersRoutes } from './routes/users.routes.js';
import { vouchersRoutes } from './routes/vouchers.routes.js';
import { AuthService } from './services/auth.service.js';
import { NotifyQueue } from './services/notify/notify.queue.js';
import type { NotificationProvider } from './services/notify/provider.js';
import { ChromiumPool } from './services/print.service.js';
import { VoucherService } from './services/voucher.service.js';

export interface BuildAppOptions {
  dataDir?: string;
  demoSeed?: boolean;
  notifyProvider?: NotificationProvider;
  jwtSecret?: string;
  logger?: boolean;
  webDistDir?: string | false;
}

/**
 * Builds and configures the Fastify application instance, database, auth services, and routes.
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig({
    dataDir: opts.dataDir,
    demoSeed: opts.demoSeed,
    jwtSecret: opts.jwtSecret,
  });

  const appDb = initDb(config.dataDir);
  await seedDatabase(appDb, { demoSeed: config.demoSeed });

  const authService = new AuthService(appDb, config.jwtSecret);

  const app = Fastify({
    logger: opts.logger ?? false,
  });

  const voucherService = new VoucherService(appDb, (event) => app.notifyQueue?.enqueue(event));
  const notifyQueue = new NotifyQueue(appDb, config, opts.notifyProvider);
  const chromiumPool = new ChromiumPool({
    executablePath: config.chromiumExecutablePath,
  });

  app.decorate('appConfig', config);
  app.decorate('appDb', appDb);
  app.decorate('authService', authService);
  app.decorate('voucherService', voucherService);
  app.decorate('chromiumPool', chromiumPool);
  app.decorate('notifyProvider', opts.notifyProvider);
  app.decorate('notifyQueue', notifyQueue);

  app.addHook('onClose', async () => {
    await notifyQueue.drain();
    await chromiumPool.close();
    appDb.close();
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: {
      fileSize: 15 * 1024 * 1024,
      files: 4,
    },
  });

  const allowedCorsOrigins = new Set(config.corsOrigins);
  app.addHook('onRequest', async (request, reply) => {
    const rawUrl = request.raw.url ?? request.url;
    const queryIdx = rawUrl.indexOf('?');
    const rawPath = queryIdx >= 0 ? rawUrl.slice(0, queryIdx) : rawUrl;
    if (rawPath !== '/api' && !rawPath.startsWith('/api/')) {
      return;
    }

    const rawOrigin = request.headers.origin;
    const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
    if (origin) {
      reply.header('Vary', 'Origin');
      if (allowedCorsOrigins.has(origin)) {
        reply
          .header('Access-Control-Allow-Origin', origin)
          .header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
          .header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
          .header('Access-Control-Expose-Headers', 'Content-Disposition')
          .header('Access-Control-Max-Age', '86400');
      }
    }

    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  app.get('/api/health', async () => ({ ok: true, demoMode: config.demoSeed }));

  await app.register(authRoutes);
  await app.register(usersRoutes);
  await app.register(vouchersRoutes);
  await app.register(attachmentsRoutes);
  await app.register(printRoutes);
  await app.register(settingsRoutes);

  const webDistDir = resolveWebDistDir(opts.webDistDir);
  if (webDistDir) {
    registerSpaStatic(app, webDistDir);
  }

  return app;
}
