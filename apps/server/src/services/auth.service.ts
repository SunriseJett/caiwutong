import crypto from 'node:crypto';
import type { UserDTO, UserRole } from '@caiwutong/shared';
import { userRoleSchema } from '@caiwutong/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { SignJWT, jwtVerify } from 'jose';
import type { AppDb } from '../db/index.js';
import { refreshTokens, users, type UserRow } from '../db/schema.js';

const SCRYPT_KEYLEN = 64;
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) {
        reject(err);
      } else {
        resolve(derivedKey);
      }
    });
  });
}

/**
 * Hashes a plaintext password using Node native scrypt with a random 16-byte salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored `scrypt$salt$hash` value in constant time.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = await scryptAsync(password, salt);
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Parses a serialized `roles_json` column into validated unique UserRole entries.
 */
export function parseUserRoles(rolesJson: string): UserRole[] {
  try {
    const parsed: unknown = JSON.parse(rolesJson);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const valid: UserRole[] = [];
    for (const item of parsed) {
      const checked = userRoleSchema.safeParse(item);
      if (checked.success && !valid.includes(checked.data)) {
        valid.push(checked.data);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

/**
 * Maps a database user row to a safe public `UserDTO` without password credentials.
 */
export function toUserDTO(row: UserRow): UserDTO {
  return {
    id: row.id,
    username: row.username,
    realName: row.realName,
    phone: row.phone,
    wecomUserId: row.wecomUserId,
    roles: parseUserRoles(row.rolesJson),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export interface AccessTokenPayload {
  userId: string;
  username: string;
  roles: UserRole[];
}

export class AuthService {
  private readonly secretKey: Uint8Array;

  constructor(
    private readonly appDb: AppDb,
    jwtSecret: string,
  ) {
    this.secretKey = new TextEncoder().encode(jwtSecret);
  }

  async signAccessToken(user: UserDTO): Promise<string> {
    return new SignJWT({
      username: user.username,
      roles: user.roles,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.secretKey);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    try {
      const { payload } = await jwtVerify(token, this.secretKey, {
        algorithms: ['HS256'],
      });
      if (typeof payload.sub !== 'string' || typeof payload['username'] !== 'string') {
        throw new AuthError(401, '无效的访问令牌');
      }
      const rawRoles = Array.isArray(payload['roles']) ? payload['roles'] : [];
      const roles: UserRole[] = [];
      for (const r of rawRoles) {
        const parsed = userRoleSchema.safeParse(r);
        if (parsed.success && !roles.includes(parsed.data)) {
          roles.push(parsed.data);
        }
      }
      return {
        userId: payload.sub,
        username: payload['username'],
        roles,
      };
    } catch (err) {
      if (err instanceof AuthError) {
        throw err;
      }
      throw new AuthError(401, '访问令牌已过期或无效');
    }
  }

  private createRefreshTokenRecord(userId: string, deviceName?: string): string {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);

    this.appDb.db
      .insert(refreshTokens)
      .values({
        id: crypto.randomUUID(),
        userId,
        tokenHash,
        deviceName: deviceName ?? null,
        expiresAt: expiresAt.toISOString(),
        revokedAt: null,
        createdAt: now.toISOString(),
      })
      .run();

    return rawToken;
  }

  async login(input: {
    username: string;
    password: string;
    deviceName?: string;
  }): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }> {
    const userRow = this.appDb.db
      .select()
      .from(users)
      .where(eq(users.username, input.username))
      .get();

    if (!userRow) {
      throw new AuthError(401, '用户名或密码错误');
    }

    const valid = await verifyPassword(input.password, userRow.passwordHash);
    if (!valid) {
      throw new AuthError(401, '用户名或密码错误');
    }

    if (!userRow.isActive) {
      throw new AuthError(401, '该账号已被停用，请联系管理员');
    }

    const user = toUserDTO(userRow);
    const accessToken = await this.signAccessToken(user);
    const refreshToken = this.createRefreshTokenRecord(user.id, input.deviceName);

    return { accessToken, refreshToken, user };
  }

  async refreshSession(
    rawRefreshToken: string,
    deviceName?: string,
  ): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }> {
    const tokenHash = sha256Hex(rawRefreshToken);
    const nowIso = new Date().toISOString();

    type RefreshTxResult =
      | { ok: true; userRow: UserRow; newRefreshToken: string }
      | { ok: false; message: string };

    const rotated = this.appDb.sqlite.transaction((): RefreshTxResult => {
      const tokenRow = this.appDb.db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, tokenHash))
        .get();

      if (!tokenRow) {
        return { ok: false, message: '刷新令牌无效' };
      }

      if (tokenRow.revokedAt !== null) {
        // Reuse detection: revoke every active refresh token for this user and commit.
        this.appDb.db
          .update(refreshTokens)
          .set({ revokedAt: nowIso })
          .where(and(eq(refreshTokens.userId, tokenRow.userId), isNull(refreshTokens.revokedAt)))
          .run();
        return { ok: false, message: '刷新令牌已被使用或吊销，请重新登录' };
      }

      if (new Date(tokenRow.expiresAt).getTime() <= Date.now()) {
        this.appDb.db
          .update(refreshTokens)
          .set({ revokedAt: nowIso })
          .where(eq(refreshTokens.id, tokenRow.id))
          .run();
        return { ok: false, message: '刷新令牌已过期，请重新登录' };
      }

      const revokeResult = this.appDb.db
        .update(refreshTokens)
        .set({ revokedAt: nowIso })
        .where(and(eq(refreshTokens.id, tokenRow.id), isNull(refreshTokens.revokedAt)))
        .run();

      if (revokeResult.changes !== 1) {
        this.appDb.db
          .update(refreshTokens)
          .set({ revokedAt: nowIso })
          .where(and(eq(refreshTokens.userId, tokenRow.userId), isNull(refreshTokens.revokedAt)))
          .run();
        return { ok: false, message: '刷新令牌已被使用，请重新登录' };
      }

      const userRow = this.appDb.db
        .select()
        .from(users)
        .where(eq(users.id, tokenRow.userId))
        .get();

      if (!userRow || !userRow.isActive) {
        return { ok: false, message: '账号不存在或已被停用' };
      }

      const newRefreshToken = this.createRefreshTokenRecord(
        userRow.id,
        deviceName ?? tokenRow.deviceName ?? undefined,
      );

      return { ok: true, userRow, newRefreshToken };
    })();

    if (!rotated.ok) {
      throw new AuthError(401, rotated.message);
    }

    const user = toUserDTO(rotated.userRow);
    const accessToken = await this.signAccessToken(user);

    return {
      accessToken,
      refreshToken: rotated.newRefreshToken,
      user,
    };
  }

  revokeSingleToken(rawRefreshToken: string): void {
    const tokenHash = sha256Hex(rawRefreshToken);
    const nowIso = new Date().toISOString();
    this.appDb.db
      .update(refreshTokens)
      .set({ revokedAt: nowIso })
      .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(refreshTokens.revokedAt)))
      .run();
  }

  revokeAllUserTokens(userId: string): number {
    const nowIso = new Date().toISOString();
    const res = this.appDb.db
      .update(refreshTokens)
      .set({ revokedAt: nowIso })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)))
      .run();
    return res.changes;
  }

  getActiveUserById(userId: string): UserDTO | null {
    const userRow = this.appDb.db.select().from(users).where(eq(users.id, userId)).get();
    if (!userRow || !userRow.isActive) {
      return null;
    }
    return toUserDTO(userRow);
  }
}
