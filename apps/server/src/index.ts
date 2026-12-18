import path from 'node:path';
import { buildApp } from './app.js';
import { vacuumBackup } from './db/index.js';

const DAILY_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function main(): Promise<void> {
  const app = await buildApp({ logger: true });
  const { port, host, dataDir } = app.appConfig;
  const backupDir = path.join(dataDir, 'db', 'backups');

  const backupTimer = setInterval(() => {
    try {
      const backupPath = vacuumBackup(app.appDb, backupDir);
      app.log.info({ backupPath }, 'SQLite daily VACUUM INTO backup completed');
    } catch (err) {
      app.log.error({ err }, 'SQLite daily VACUUM INTO backup failed');
    }
  }, DAILY_BACKUP_INTERVAL_MS);
  backupTimer.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down server');
    clearInterval(backupTimer);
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
