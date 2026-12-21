import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export interface AppDb {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
  dataDir: string;
  close: () => void;
}

const INIT_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  real_name TEXT NOT NULL,
  phone TEXT,
  wecom_userid TEXT,
  roles_json TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  device_name TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS refresh_tokens_hash_idx ON refresh_tokens(token_hash);
CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS vouchers (
  id TEXT PRIMARY KEY,
  voucher_no TEXT NOT NULL,
  type TEXT NOT NULL,
  template_version TEXT NOT NULL DEFAULT 'v1',
  status TEXT NOT NULL,
  applicant_id TEXT NOT NULL REFERENCES users(id),
  department TEXT NOT NULL,
  title TEXT NOT NULL,
  occurred_date TEXT NOT NULL,
  total_amount_cents INTEGER NOT NULL,
  total_amount_upper TEXT NOT NULL,
  form_data_json TEXT NOT NULL DEFAULT '{}',
  finance_reviewer_id TEXT REFERENCES users(id),
  finance_reviewed_at TEXT,
  finance_remark TEXT,
  boss_signer_id TEXT REFERENCES users(id),
  boss_signed_at TEXT,
  boss_signature_path TEXT,
  boss_remark TEXT,
  paid_by_id TEXT REFERENCES users(id),
  paid_at TEXT,
  payment_ref_no TEXT,
  print_count INTEGER NOT NULL DEFAULT 0,
  last_printed_at TEXT,
  last_reminded_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS vouchers_no_unique ON vouchers(voucher_no);
CREATE INDEX IF NOT EXISTS vouchers_status_idx ON vouchers(status);
CREATE INDEX IF NOT EXISTS vouchers_status_created_idx ON vouchers(status, created_at, voucher_no);
CREATE INDEX IF NOT EXISTS vouchers_applicant_created_idx ON vouchers(applicant_id, created_at);
CREATE INDEX IF NOT EXISTS vouchers_occurred_date_idx ON vouchers(occurred_date);
CREATE INDEX IF NOT EXISTS vouchers_type_idx ON vouchers(type);
CREATE INDEX IF NOT EXISTS vouchers_created_idx ON vouchers(created_at, voucher_no);

CREATE TABLE IF NOT EXISTS voucher_items (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  item_date TEXT NOT NULL,
  quantity REAL,
  amount_cents INTEGER NOT NULL,
  extra_json TEXT
);
CREATE INDEX IF NOT EXISTS voucher_items_voucher_idx ON voucher_items(voucher_id);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_hash TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  thumb_path TEXT,
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_voucher_idx ON attachments(voucher_id);

CREATE TABLE IF NOT EXISTS approval_logs (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  operator_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  comment TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS approval_logs_voucher_idx ON approval_logs(voucher_id);

CREATE TABLE IF NOT EXISTS notification_logs (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  target_user_id TEXT REFERENCES users(id),
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  error_msg TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notification_logs_voucher_idx ON notification_logs(voucher_id);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const DATA_SUBDIRS = [
  'db',
  path.join('db', 'backups'),
  path.join('uploads', 'invoices'),
  path.join('uploads', 'signatures'),
  path.join('uploads', 'receipts'),
  'verify',
  'templates',
  path.join('releases', 'android'),
] as const;

const BACKUP_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DAILY_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Initializes the SQLite WAL database and ensures all required /data subdirectories and tables exist.
 */
export function initDb(dataDir: string): AppDb {
  const resolvedDir = path.resolve(dataDir);
  for (const sub of DATA_SUBDIRS) {
    fs.mkdirSync(path.join(resolvedDir, sub), { recursive: true });
  }

  const dbPath = path.join(resolvedDir, 'db', 'finance.db');
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  sqlite.exec(INIT_DDL);

  const db = drizzle(sqlite, { schema });
  let closed = false;

  return {
    sqlite,
    db,
    dataDir: resolvedDir,
    close: () => {
      if (!closed) {
        closed = true;
        sqlite.close();
      }
    },
  };
}

/**
 * Creates an online hot backup via SQLite `VACUUM INTO` and prunes backups older than 30 days.
 */
export function vacuumBackup(appDb: AppDb, backupDir: string): string {
  const resolvedBackupDir = path.resolve(backupDir);
  fs.mkdirSync(resolvedBackupDir, { recursive: true });

  const now = new Date();
  const stamp = [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0'),
    '-',
    String(now.getUTCHours()).padStart(2, '0'),
    String(now.getUTCMinutes()).padStart(2, '0'),
    String(now.getUTCSeconds()).padStart(2, '0'),
    '-',
    String(now.getUTCMilliseconds()).padStart(3, '0'),
  ].join('');
  const suffix = crypto.randomBytes(2).toString('hex');
  const backupPath = path.join(resolvedBackupDir, `finance-${stamp}-${suffix}.db`);
  const escapedPath = backupPath.replace(/'/g, "''");

  appDb.sqlite.exec(`VACUUM INTO '${escapedPath}'`);

  const cutoff = Date.now() - BACKUP_RETENTION_MS;
  for (const entry of fs.readdirSync(resolvedBackupDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith('finance-') || !entry.name.endsWith('.db')) {
      continue;
    }
    const fullPath = path.join(resolvedBackupDir, entry.name);
    const stat = fs.statSync(fullPath);
    if (stat.mtimeMs < cutoff) {
      fs.rmSync(fullPath, { force: true });
    }
  }

  return backupPath;
}

/**
 * Checks `backupDir` for any `.db` backup modified within the last 24 hours; if none exists,
 * triggers `vacuumBackup` immediately and returns its path, otherwise returns `null`.
 */
export function ensureDailyBackup(
  appDb: AppDb,
  backupDir: string,
  nowMs = Date.now(),
): string | null {
  const resolvedBackupDir = path.resolve(backupDir);
  if (fs.existsSync(resolvedBackupDir)) {
    const cutoff = nowMs - DAILY_BACKUP_INTERVAL_MS;
    for (const entry of fs.readdirSync(resolvedBackupDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.db')) {
        continue;
      }
      const stat = fs.statSync(path.join(resolvedBackupDir, entry.name));
      if (stat.mtimeMs >= cutoff) {
        return null;
      }
    }
  }

  return vacuumBackup(appDb, resolvedBackupDir);
}
