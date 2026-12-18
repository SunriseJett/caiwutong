import path from 'node:path';
import { buildApp } from './app.js';
import { ensureDailyBackup, vacuumBackup } from './db/index.js';
import { scanOverdueVouchers } from './services/notify/notify.queue.js';

const DAILY_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const OVERDUE_SCAN_INTERVAL_MS = 60 * 60 * 1000;

async function main(): Promise<void> {
  const app = await buildApp({ logger: true });
  const { port, host, dataDir } = app.appConfig;
  const backupDir = path.join(dataDir, 'db', 'backups');

  try {
    const startupBackupPath = ensureDailyBackup(app.appDb, backupDir);
    if (startupBackupPath) {
      app.log.info({ backupPath: startupBackupPath }, 'SQLite startup VACUUM INTO backup completed');
    }
  } catch (err) {
    app.log.error({ err }, 'SQLite startup VACUUM INTO backup failed');
  }

  const backupTimer = setInterval(() => {
    try {
      const backupPath = vacuumBackup(app.appDb, backupDir);
      app.log.info({ backupPath }, 'SQLite daily VACUUM INTO backup completed');
    } catch (err) {
      app.log.error({ err }, 'SQLite daily VACUUM INTO backup failed');
    }
  }, DAILY_BACKUP_INTERVAL_MS);
  backupTimer.unref();

  const overdueTimer = setInterval(() => {
    try {
      if (app.notifyQueue) {
        const count = scanOverdueVouchers(app.appDb, app.notifyQueue);
        if (count > 0) {
          app.log.info({ count }, 'Overdue voucher reminder scan enqueued notifications');
        }
      }
    } catch (err) {
      app.log.error({ err }, 'Overdue voucher reminder scan failed');
    }
  }, OVERDUE_SCAN_INTERVAL_MS);
  overdueTimer.unref();

  app.addHook('onClose', async () => {
    clearInterval(backupTimer);
    clearInterval(overdueTimer);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down server');
    clearInterval(backupTimer);
    clearInterval(overdueTimer);
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.listen({ port, host });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
