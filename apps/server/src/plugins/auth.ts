import type { UserDTO, UserRole } from '@caiwutong/shared';
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/index.js';
import { AuthError, type AuthService } from '../services/auth.service.js';
import type { ChromiumPool } from '../services/print.service.js';
import type { MockNotificationItem, NotificationProvider } from '../services/notify/provider.js';
import type { VoucherNotifyEvent, VoucherService } from '../services/voucher.service.js';

export interface NotifyQueueLike {
  enqueue: (event: VoucherNotifyEvent) => void | Promise<void>;
  drain?: () => Promise<void>;
  getMockFeed?: (targetUserId?: string) => MockNotificationItem[];
}

declare module 'fastify' {
  interface FastifyInstance {
    appConfig: AppConfig;
    appDb: AppDb;
    authService: AuthService;
    voucherService: VoucherService;
    chromiumPool: ChromiumPool;
    notifyProvider?: NotificationProvider;
    notifyQueue?: NotifyQueueLike;
  }

  interface FastifyRequest {
    currentUser?: UserDTO;
  }
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Attempts to resolve an authenticated active user without sending a 401 response.
 * Returns `null` when credentials are missing, expired, or invalid.
 */
export async function resolveOptionalUser(request: FastifyRequest): Promise<UserDTO | null> {
  const bearerToken = extractBearerToken(request.headers.authorization);
  const cookieToken = request.cookies?.cwt_access;
  const token = bearerToken ?? cookieToken;

  if (!token) {
    return null;
  }

  try {
    const payload = await request.server.authService.verifyAccessToken(token);
    return request.server.authService.getActiveUserById(payload.userId) ?? null;
  } catch {
    return null;
  }
}

/**
 * Fastify preHandler that verifies either `Authorization: Bearer <token>` or `cwt_access` HttpOnly cookie.
 */
export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const bearerToken = extractBearerToken(request.headers.authorization);
  const cookieToken = request.cookies?.cwt_access;
  const token = bearerToken ?? cookieToken;

  if (!token) {
    return reply.code(401).send({
      error: 'UNAUTHORIZED',
      message: '未登录或登录凭证缺失',
    });
  }

  try {
    const payload = await request.server.authService.verifyAccessToken(token);
    const activeUser = request.server.authService.getActiveUserById(payload.userId);
    if (!activeUser) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: '账号不存在或已被停用',
      });
    }
    request.currentUser = activeUser;
  } catch (err) {
    const message = err instanceof AuthError ? err.message : '登录凭证无效或已过期';
    return reply.code(401).send({
      error: 'UNAUTHORIZED',
      message,
    });
  }
}

/**
 * Returns a Fastify preHandler ensuring the authenticated user holds at least one of `roles`.
 */
export function requireRole(...roles: UserRole[]): preHandlerHookHandler {
  return async (request, reply) => {
    const user = request.currentUser;
    if (!user) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: '请先登录',
      });
    }

    const allowed = roles.some((role) => user.roles.includes(role));
    if (!allowed) {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: '权限不足，无法执行此操作',
      });
    }
  };
}
