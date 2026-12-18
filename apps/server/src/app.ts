import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig } from './config.js';
import { initDb } from './db/index.js';
import { seedDatabase } from './db/seed.js';
import { authRoutes } from './routes/auth.routes.js';
import { attachmentsRoutes } from './routes/attachments.routes.js';
import { printRoutes } from './routes/print.routes.js';
import { usersRoutes } from './routes/users.routes.js';
import { vouchersRoutes } from './routes/vouchers.routes.js';
import { AuthService } from './services/auth.service.js';
import { ChromiumPool } from './services/print.service.js';
import { VoucherService } from './services/voucher.service.js';

export interface BuildAppOptions {
  dataDir?: string;
  demoSeed?: boolean;
  notifyProvider?: unknown;
  jwtSecret?: string;
  logger?: boolean;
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
  const chromiumPool = new ChromiumPool({
    executablePath: config.chromiumExecutablePath,
  });

  app.decorate('appConfig', config);
  app.decorate('appDb', appDb);
  app.decorate('authService', authService);
  app.decorate('voucherService', voucherService);
  app.decorate('chromiumPool', chromiumPool);
  app.decorate('notifyProvider', opts.notifyProvider);

  app.addHook('onClose', async () => {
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

  app.get('/api/health', async () => ({ ok: true }));

  await app.register(authRoutes);
  await app.register(usersRoutes);
  await app.register(vouchersRoutes);
  await app.register(attachmentsRoutes);
  await app.register(printRoutes);

  return app;
}
