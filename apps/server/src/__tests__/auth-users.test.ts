import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { ensureDailyBackup, initDb, vacuumBackup } from '../db/index.js';
import { users, vouchers } from '../db/schema.js';
import { DEMO_SEED_ACCOUNTS } from '../db/seed.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caiwutong-auth-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.INITIAL_ADMIN_PASSWORD;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function parseSetCookies(header: string | string[] | undefined): Record<string, { value: string; raw: string }> {
  const list = Array.isArray(header) ? header : header ? [header] : [];
  const result: Record<string, { value: string; raw: string }> = {};
  for (const item of list) {
    const [pair] = item.split(';');
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    result[name] = { value, raw: item };
  }
  return result;
}

describe('Auth, Refresh Token Rotation, RBAC & SQLite Backup', () => {
  it('seeds demo accounts (admin, boss, finance, hr, rd) when demoSeed is enabled', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const adminSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin');
      expect(adminSeed).toBeDefined();

      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'admin',
          password: adminSeed!.password,
          clientType: 'android',
        },
      });
      expect(loginRes.statusCode).toBe(200);
      const { accessToken } = loginRes.json<{ accessToken: string }>();

      const usersRes = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: {
          authorization: `Bearer ${accessToken}`,
        },
      });
      expect(usersRes.statusCode).toBe(200);
      const { users } = usersRes.json<{ users: Array<{ username: string; roles: string[] }> }>();
      const usernames = users.map((u) => u.username);
      expect(usernames).toEqual(expect.arrayContaining(['admin', 'boss', 'finance', 'hr', 'rd']));

      // Verify each demo user can actually log in
      for (const account of DEMO_SEED_ACCOUNTS) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: {
            username: account.username,
            password: account.password,
            clientType: 'android',
          },
        });
        expect(res.statusCode).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it('supports web HttpOnly cookie login and android bearer login', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const bossSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'boss')!;

      // Web cookie mode
      const webRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'boss',
          password: bossSeed.password,
          clientType: 'web',
        },
      });
      expect(webRes.statusCode).toBe(200);
      const cookies = parseSetCookies(webRes.headers['set-cookie']);
      expect(cookies['cwt_access']?.value).toBeTruthy();
      expect(cookies['cwt_refresh']?.value).toBeTruthy();
      expect(cookies['cwt_access']?.raw).toContain('HttpOnly');
      expect(cookies['cwt_refresh']?.raw).toContain('HttpOnly');
      expect(cookies['cwt_access']?.raw).toContain('SameSite=Lax');

      const meCookieRes = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: {
          cookie: `cwt_access=${cookies['cwt_access']!.value}`,
        },
      });
      expect(meCookieRes.statusCode).toBe(200);
      expect(meCookieRes.json<{ user: { username: string } }>().user.username).toBe('boss');

      // Android bearer mode
      const androidRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'boss',
          password: bossSeed.password,
          clientType: 'android',
          deviceName: 'Xiaomi 14',
        },
      });
      expect(androidRes.statusCode).toBe(200);
      const body = androidRes.json<{ accessToken: string; refreshToken: string; user: { username: string } }>();
      expect(body.accessToken).toBeTruthy();
      expect(body.refreshToken).toBeTruthy();
      expect(body.user.username).toBe('boss');

      const meBearerRes = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: {
          authorization: `Bearer ${body.accessToken}`,
        },
      });
      expect(meBearerRes.statusCode).toBe(200);
      expect(meBearerRes.json<{ user: { username: string } }>().user.username).toBe('boss');
    } finally {
      await app.close();
    }
  });

  it('rotates refresh tokens, detects reuse with 401, and supports admin token revocation', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const bossSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'boss')!;
      const adminSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin')!;

      const bossLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'boss',
          password: bossSeed.password,
          clientType: 'android',
        },
      });
      const { refreshToken: rt1, user: bossUser } = bossLogin.json<{
        refreshToken: string;
        user: { id: string };
      }>();

      // Rotate rt1 -> rt2
      const refresh1 = await app.inject({
        method: 'POST',
        url: '/api/auth/refresh',
        payload: { refreshToken: rt1, clientType: 'android' },
      });
      expect(refresh1.statusCode).toBe(200);
      const { refreshToken: rt2 } = refresh1.json<{ refreshToken: string }>();
      expect(rt2).toBeTruthy();
      expect(rt2).not.toBe(rt1);

      // Reusing rt1 must return 401 and invalidate active chain
      const reuseRes = await app.inject({
        method: 'POST',
        url: '/api/auth/refresh',
        payload: { refreshToken: rt1, clientType: 'android' },
      });
      expect(reuseRes.statusCode).toBe(401);

      // rt2 is also invalidated after reuse detection
      const rt2AfterReuse = await app.inject({
        method: 'POST',
        url: '/api/auth/refresh',
        payload: { refreshToken: rt2, clientType: 'android' },
      });
      expect(rt2AfterReuse.statusCode).toBe(401);

      // Boss logs in again, then admin revokes boss tokens
      const bossLogin2 = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'boss',
          password: bossSeed.password,
          clientType: 'android',
        },
      });
      const { refreshToken: rt3 } = bossLogin2.json<{ refreshToken: string }>();

      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'admin',
          password: adminSeed.password,
          clientType: 'android',
        },
      });
      const { accessToken: adminToken } = adminLogin.json<{ accessToken: string }>();

      const revokeRes = await app.inject({
        method: 'POST',
        url: `/api/users/${bossUser.id}/revoke-tokens`,
        headers: {
          authorization: `Bearer ${adminToken}`,
        },
      });
      expect(revokeRes.statusCode).toBe(200);

      const refreshAfterRevoke = await app.inject({
        method: 'POST',
        url: '/api/auth/refresh',
        payload: { refreshToken: rt3, clientType: 'android' },
      });
      expect(refreshAfterRevoke.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('enforces RBAC 403 for non-admin on /api/users and prevents disabling or demoting last admin', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const hrSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'hr')!;
      const adminSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin')!;

      const hrLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'hr',
          password: hrSeed.password,
          clientType: 'android',
        },
      });
      const { accessToken: hrToken } = hrLogin.json<{ accessToken: string }>();

      const hrListUsers = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { authorization: `Bearer ${hrToken}` },
      });
      expect(hrListUsers.statusCode).toBe(403);

      const hrCreateUser = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${hrToken}` },
        payload: {
          username: 'newuser',
          password: 'password123',
          realName: '新员工',
          roles: ['hr'],
        },
      });
      expect(hrCreateUser.statusCode).toBe(403);

      // Admin tries to disable or demote the last active admin
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'admin',
          password: adminSeed.password,
          clientType: 'android',
        },
      });
      const { accessToken: adminToken, user: adminUser } = adminLogin.json<{
        accessToken: string;
        user: { id: string };
      }>();

      const disableLastAdmin = await app.inject({
        method: 'PATCH',
        url: `/api/users/${adminUser.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { isActive: false },
      });
      expect(disableLastAdmin.statusCode).toBe(400);

      const demoteLastAdmin = await app.inject({
        method: 'PATCH',
        url: `/api/users/${adminUser.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { roles: ['finance'] },
      });
      expect(demoteLastAdmin.statusCode).toBe(400);

      // Admin creates a second admin, then demoting first admin succeeds
      const createSecondAdmin = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          username: 'admin2',
          password: 'password123',
          realName: '二号管理员',
          roles: ['admin', 'finance'],
        },
      });
      expect(createSecondAdmin.statusCode).toBe(201);

      const demoteNow = await app.inject({
        method: 'PATCH',
        url: `/api/users/${adminUser.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { roles: ['finance'] },
      });
      expect(demoteNow.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('creates a valid readable SQLite backup via vacuumBackup', () => {
    const dataDir = createTempDir();
    const appDb = initDb(dataDir);

    try {
      const backupDir = path.join(dataDir, 'db', 'backups');
      const backupPath = vacuumBackup(appDb, backupDir);
      expect(fs.existsSync(backupPath)).toBe(true);

      const backupConn = new Database(backupPath, { readonly: true });
      try {
        const tables = backupConn
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all() as Array<{ name: string }>;
        const tableNames = tables.map((t) => t.name);
        expect(tableNames).toEqual(
          expect.arrayContaining([
            'users',
            'refresh_tokens',
            'vouchers',
            'voucher_items',
            'attachments',
            'approval_logs',
            'notification_logs',
            'system_settings',
          ]),
        );
      } finally {
        backupConn.close();
      }
    } finally {
      appDb.close();
    }
  });

  it('rotates and clears cookies on web refresh/logout and skips demo users when demoSeed is false', async () => {
    const dataDir = createTempDir();
    const appNoSeed = await buildApp({ dataDir, demoSeed: false });
    try {
      const hrSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'hr')!;
      const res = await appNoSeed.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'hr', password: hrSeed.password, clientType: 'web' },
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await appNoSeed.close();
    }

    const seededDir = createTempDir();
    const app = await buildApp({ dataDir: seededDir, demoSeed: true });
    try {
      const financeSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'finance')!;
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'finance', password: financeSeed.password, clientType: 'web' },
      });
      expect(loginRes.statusCode).toBe(200);
      const loginCookies = parseSetCookies(loginRes.headers['set-cookie']);

      const refreshRes = await app.inject({
        method: 'POST',
        url: '/api/auth/refresh',
        headers: {
          cookie: `cwt_refresh=${loginCookies['cwt_refresh']!.value}`,
        },
      });
      expect(refreshRes.statusCode).toBe(200);
      const refreshedCookies = parseSetCookies(refreshRes.headers['set-cookie']);
      expect(refreshedCookies['cwt_access']?.value).toBeTruthy();
      expect(refreshedCookies['cwt_refresh']?.value).toBeTruthy();
      expect(refreshedCookies['cwt_refresh']?.value).not.toBe(loginCookies['cwt_refresh']?.value);

      const logoutRes = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: {
          cookie: `cwt_refresh=${refreshedCookies['cwt_refresh']!.value}`,
        },
      });
      expect(logoutRes.statusCode).toBe(200);

      const refreshAfterLogout = await app.inject({
        method: 'POST',
        url: '/api/auth/refresh',
        headers: {
          cookie: `cwt_refresh=${refreshedCookies['cwt_refresh']!.value}`,
        },
      });
      expect(refreshAfterLogout.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('bootstraps only an initial admin user when demoSeed is false (respecting INITIAL_ADMIN_PASSWORD or generating a 16-char password) with 0 vouchers', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    // Case A: generated random password
    const dataDirRandom = createTempDir();
    delete process.env.INITIAL_ADMIN_PASSWORD;
    const appRandom = await buildApp({ dataDir: dataDirRandom, demoSeed: false });
    try {
      const logCall = infoSpy.mock.calls.find((args) =>
        String(args[0]).includes('Initialized admin account "admin" with generated password:'),
      );
      expect(logCall).toBeDefined();
      const match = /generated password:\s*(\S+)/.exec(String(logCall![0]));
      expect(match?.[1]).toBeTruthy();
      const generatedPassword = match![1]!;
      expect(generatedPassword).toHaveLength(16);

      const loginRes = await appRandom.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: generatedPassword, clientType: 'android' },
      });
      expect(loginRes.statusCode).toBe(200);
      const { accessToken } = loginRes.json<{ accessToken: string }>();

      const usersRes = await appRandom.inject({
        method: 'GET',
        url: '/api/users',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(usersRes.statusCode).toBe(200);
      const listedUsers = usersRes.json<{ users: Array<{ id: string; username: string; roles: string[] }> }>().users;
      expect(listedUsers).toHaveLength(1);
      expect(listedUsers[0]).toMatchObject({
        id: 'initial-admin',
        username: 'admin',
        roles: ['admin'],
      });

      const seededVouchers = appRandom.appDb.db.select().from(vouchers).all();
      expect(seededVouchers).toHaveLength(0);
    } finally {
      await appRandom.close();
    }

    // Case B: explicit INITIAL_ADMIN_PASSWORD
    infoSpy.mockClear();
    const dataDirExplicit = createTempDir();
    process.env.INITIAL_ADMIN_PASSWORD = 'StrongInitialPassword!99';
    const appExplicit = await buildApp({ dataDir: dataDirExplicit, demoSeed: false });
    try {
      expect(
        infoSpy.mock.calls.some((args) => String(args[0]).includes('StrongInitialPassword!99')),
      ).toBe(false);

      const loginRes = await appExplicit.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'admin',
          password: 'StrongInitialPassword!99',
          clientType: 'android',
        },
      });
      expect(loginRes.statusCode).toBe(200);

      const seededVouchers = appExplicit.appDb.db.select().from(vouchers).all();
      expect(seededVouchers).toHaveLength(0);
    } finally {
      await appExplicit.close();
    }
  });

  it('handles concurrent duplicate POST /api/users cleanly with 409 CONFLICT instead of 500', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const adminSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin')!;
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: adminSeed.password, clientType: 'android' },
      });
      const { accessToken: adminToken } = adminLogin.json<{ accessToken: string }>();

      const payload = {
        username: 'race_user',
        password: 'password123',
        realName: '并发测试用户',
        roles: ['hr'],
      };

      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/users',
          headers: { authorization: `Bearer ${adminToken}` },
          payload,
        }),
        app.inject({
          method: 'POST',
          url: '/api/users',
          headers: { authorization: `Bearer ${adminToken}` },
          payload,
        }),
      ]);

      const codes = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
      expect(codes).toEqual([201, 409]);
      const conflictRes = r1.statusCode === 409 ? r1 : r2;
      expect(conflictRes.json()).toMatchObject({ error: 'CONFLICT' });
    } finally {
      await app.close();
    }
  });

  it('ensureDailyBackup creates a startup backup if none exists within 24h and skips when recent backup exists', () => {
    const dataDir = createTempDir();
    const appDb = initDb(dataDir);

    try {
      const backupDir = path.join(dataDir, 'db', 'backups');
      const now = Date.now();

      const firstPath = ensureDailyBackup(appDb, backupDir, now);
      expect(firstPath).toBeTruthy();
      expect(fs.existsSync(firstPath!)).toBe(true);

      // Calling again within 24h skips creating a duplicate backup
      const secondPath = ensureDailyBackup(appDb, backupDir, now + 60 * 60 * 1000);
      expect(secondPath).toBeNull();

      // Backdate the existing backup by 25 hours -> creates a fresh backup
      const staleTime = new Date(now - 25 * 60 * 60 * 1000);
      fs.utimesSync(firstPath!, staleTime, staleTime);

      const thirdPath = ensureDailyBackup(appDb, backupDir, now);
      expect(thirdPath).toBeTruthy();
      expect(thirdPath).not.toBe(firstPath);
      expect(fs.existsSync(thirdPath!)).toBe(true);
    } finally {
      appDb.close();
    }
  });

  it('exposes GET /api/auth/session with 200 for unauthenticated, authenticated, and refresh-only states', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      // Unauthenticated -> 200 without 401 noise
      const anonRes = await app.inject({
        method: 'GET',
        url: '/api/auth/session',
      });
      expect(anonRes.statusCode).toBe(200);
      expect(anonRes.json()).toEqual({
        authenticated: false,
        user: null,
        canRefresh: false,
      });

      // Login with web cookie mode
      const bossSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'boss')!;
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'boss', password: bossSeed.password, clientType: 'web' },
      });
      expect(loginRes.statusCode).toBe(200);
      const cookies = parseSetCookies(loginRes.headers['set-cookie']);

      const authedRes = await app.inject({
        method: 'GET',
        url: '/api/auth/session',
        headers: {
          cookie: `cwt_access=${cookies['cwt_access']!.value}; cwt_refresh=${cookies['cwt_refresh']!.value}`,
        },
      });
      expect(authedRes.statusCode).toBe(200);
      const authedBody = authedRes.json<{
        authenticated: boolean;
        user: { username: string } | null;
        canRefresh: boolean;
      }>();
      expect(authedBody.authenticated).toBe(true);
      expect(authedBody.user?.username).toBe('boss');
      expect(authedBody.canRefresh).toBe(true);

      // Refresh-only cookie (e.g., expired/missing access cookie)
      const refreshOnlyRes = await app.inject({
        method: 'GET',
        url: '/api/auth/session',
        headers: {
          cookie: `cwt_refresh=${cookies['cwt_refresh']!.value}`,
        },
      });
      expect(refreshOnlyRes.statusCode).toBe(200);
      expect(refreshOnlyRes.json()).toEqual({
        authenticated: false,
        user: null,
        canRefresh: true,
      });
    } finally {
      await app.close();
    }
  });

  it('seeds readable sample PNG invoice attachments on demo-voucher-2 and demo-voucher-4', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });

    try {
      const finSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'finance')!;
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'finance', password: finSeed.password, clientType: 'android' },
      });
      const { accessToken } = loginRes.json<{ accessToken: string }>();

      for (const voucherId of ['demo-voucher-2', 'demo-voucher-4']) {
        const detailRes = await app.inject({
          method: 'GET',
          url: `/api/vouchers/${voucherId}`,
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(detailRes.statusCode).toBe(200);
        const detail = detailRes.json<{ voucher: { attachments: Array<{ id: string; mimeType: string }> } }>();
        expect(detail.voucher.attachments).toHaveLength(1);
        const att = detail.voucher.attachments[0]!;
        expect(att.mimeType).toBe('image/png');

        const fileRes = await app.inject({
          method: 'GET',
          url: `/api/attachments/${att.id}/file`,
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(fileRes.statusCode).toBe(200);
        expect(fileRes.headers['content-type']).toContain('image/png');
        expect(fileRes.rawPayload.subarray(0, 8)).toEqual(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        );
      }
    } finally {
      await app.close();
    }
  });

  it('rejects invalid china mobile phone numbers on POST and PATCH /api/users', async () => {
    const dataDir = createTempDir();
    const app = await buildApp({ dataDir, demoSeed: true });
    try {
      const adminSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin')!;
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: adminSeed.password, clientType: 'android' },
      });
      const { accessToken: adminToken } = adminLogin.json<{ accessToken: string }>();

      const badCreateRes = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          username: 'bad_phone_user',
          password: 'password123',
          realName: '手机测试',
          phone: '123456',
          roles: ['hr'],
        },
      });
      expect(badCreateRes.statusCode).toBe(400);

      const okCreateRes = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          username: 'good_phone_user',
          password: 'password123',
          realName: '手机测试',
          phone: '13912345678',
          roles: ['hr'],
        },
      });
      expect(okCreateRes.statusCode).toBe(201);
      const userId = okCreateRes.json<{ user: { id: string } }>().user.id;

      const badPatchRes = await app.inject({
        method: 'PATCH',
        url: `/api/users/${userId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { phone: 'abc12345678' },
      });
      expect(badPatchRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('backfills missing rd demo account in existing demo DBs without injecting into production DBs, and supports rd role CRUD', async () => {
    // 1. Existing demo DB missing demo-user-rd -> backfilled on restart with demoSeed: true
    const demoDir = createTempDir();
    const app1 = await buildApp({ dataDir: demoDir, demoSeed: true });
    app1.appDb.db.delete(users).where(eq(users.id, 'demo-user-rd')).run();
    expect(
      app1.appDb.db.select().from(users).where(eq(users.id, 'demo-user-rd')).get(),
    ).toBeUndefined();
    await app1.close();

    const app2 = await buildApp({ dataDir: demoDir, demoSeed: true });
    try {
      const rdSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'rd')!;
      const rdLogin = await app2.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'rd', password: rdSeed.password, clientType: 'android' },
      });
      expect(rdLogin.statusCode).toBe(200);
      expect(rdLogin.json<{ user: { roles: string[]; realName: string } }>().user.roles).toEqual([
        'rd',
      ]);
      expect(rdLogin.json<{ user: { roles: string[]; realName: string } }>().user.realName).toBe(
        '陈工',
      );

      // Admin can create and update a user with roles: ['rd']
      const adminSeed = DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin')!;
      const adminLogin = await app2.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: adminSeed.password, clientType: 'android' },
      });
      const { accessToken: adminToken } = adminLogin.json<{ accessToken: string }>();

      const createRdRes = await app2.inject({
        method: 'POST',
        url: '/api/users',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          username: 'rd_extra',
          password: 'password123',
          realName: '林研发',
          roles: ['rd'],
        },
      });
      expect(createRdRes.statusCode).toBe(201);
      const createdId = createRdRes.json<{ user: { id: string; roles: string[] } }>().user.id;
      expect(createRdRes.json<{ user: { roles: string[] } }>().user.roles).toEqual(['rd']);

      const patchRdRes = await app2.inject({
        method: 'PATCH',
        url: `/api/users/${createdId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { roles: ['rd', 'hr'] },
      });
      expect(patchRdRes.statusCode).toBe(200);
      expect(patchRdRes.json<{ user: { roles: string[] } }>().user.roles).toEqual(['rd', 'hr']);
    } finally {
      await app2.close();
    }

    // 2. Production DB (initial-admin only) restarted with demoSeed: true must NOT get demo users
    const prodDir = createTempDir();
    process.env.INITIAL_ADMIN_PASSWORD = 'prod-admin-password-1';
    const prodApp1 = await buildApp({ dataDir: prodDir, demoSeed: false });
    await prodApp1.close();

    const prodApp2 = await buildApp({ dataDir: prodDir, demoSeed: true });
    try {
      const allProdUsers = prodApp2.appDb.db.select({ username: users.username }).from(users).all();
      expect(allProdUsers.map((u) => u.username)).toEqual(['admin']);
    } finally {
      await prodApp2.close();
    }
  });
});
