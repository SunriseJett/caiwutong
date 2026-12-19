import { loginSchema } from '@caiwutong/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, resolveOptionalUser } from '../plugins/auth.js';
import { AuthError } from '../services/auth.service.js';

const ACCESS_COOKIE_NAME = 'cwt_access';
const REFRESH_COOKIE_NAME = 'cwt_refresh';
const ACCESS_MAX_AGE_SECONDS = 15 * 60;
const REFRESH_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;

const refreshBodySchema = z
  .object({
    refreshToken: z.string().min(1).optional(),
    clientType: z.enum(['web', 'android']).optional(),
    deviceName: z.string().trim().max(100).optional(),
  })
  .optional()
  .default({});

function isSecureCookieRequest(
  request: FastifyRequest,
  nodeEnv: string,
  cookieSecureOverride?: boolean,
): boolean {
  if (cookieSecureOverride !== undefined) {
    return cookieSecureOverride;
  }
  const forwardedProto = request.headers['x-forwarded-proto'];
  const protoList = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  return (
    nodeEnv === 'production' ||
    request.protocol === 'https' ||
    protoList?.split(',')[0]?.trim().toLowerCase() === 'https'
  );
}

function setAuthCookies(
  request: FastifyRequest,
  reply: FastifyReply,
  accessToken: string,
  refreshToken: string,
  nodeEnv: string,
  cookieSecureOverride?: boolean,
): void {
  const secure = isSecureCookieRequest(request, nodeEnv, cookieSecureOverride);

  reply.setCookie(ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ACCESS_MAX_AGE_SECONDS,
    secure,
  });

  reply.setCookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: REFRESH_MAX_AGE_SECONDS,
    secure,
  });
}

function clearAuthCookies(
  request: FastifyRequest,
  reply: FastifyReply,
  nodeEnv: string,
  cookieSecureOverride?: boolean,
): void {
  const secure = isSecureCookieRequest(request, nodeEnv, cookieSecureOverride);
  reply.clearCookie(ACCESS_COOKIE_NAME, { path: '/', httpOnly: true, sameSite: 'lax', secure });
  reply.clearCookie(REFRESH_COOKIE_NAME, { path: '/', httpOnly: true, sameSite: 'lax', secure });
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请求参数错误',
      });
    }

    const { username, password, clientType, deviceName } = parsed.data;

    try {
      const session = await app.authService.login({
        username,
        password,
        deviceName: deviceName ?? (clientType === 'android' ? 'Android App' : 'Web Browser'),
      });

      if (clientType === 'web') {
        setAuthCookies(
          request,
          reply,
          session.accessToken,
          session.refreshToken,
          app.appConfig.nodeEnv,
          app.appConfig.cookieSecure,
        );
        return reply.code(200).send({ user: session.user });
      }

      return reply.code(200).send({
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        user: session.user,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(err.statusCode).send({
          error: 'AUTH_FAILED',
          message: err.message,
        });
      }
      throw err;
    }
  });

  app.post('/api/auth/refresh', async (request, reply) => {
    const parsed = refreshBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: '请求参数格式错误',
      });
    }

    const bodyToken = parsed.data.refreshToken;
    const cookieToken = request.cookies?.[REFRESH_COOKIE_NAME];
    const rawRefreshToken = bodyToken ?? cookieToken;

    if (!rawRefreshToken) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: '缺少刷新令牌',
      });
    }

    try {
      const session = await app.authService.refreshSession(
        rawRefreshToken,
        parsed.data.deviceName,
      );

      const useJsonMode = parsed.data.clientType === 'android' || Boolean(bodyToken && !cookieToken);
      if (!useJsonMode) {
        setAuthCookies(
          request,
          reply,
          session.accessToken,
          session.refreshToken,
          app.appConfig.nodeEnv,
          app.appConfig.cookieSecure,
        );
        return reply.code(200).send({ user: session.user });
      }

      return reply.code(200).send({
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        user: session.user,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        clearAuthCookies(request, reply, app.appConfig.nodeEnv, app.appConfig.cookieSecure);
        return reply.code(err.statusCode).send({
          error: 'AUTH_FAILED',
          message: err.message,
        });
      }
      throw err;
    }
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const parsed = refreshBodySchema.safeParse(request.body);
    const bodyToken = parsed.success ? parsed.data.refreshToken : undefined;
    const cookieToken = request.cookies?.[REFRESH_COOKIE_NAME];
    const token = bodyToken ?? cookieToken;

    if (token) {
      app.authService.revokeSingleToken(token);
    }

    clearAuthCookies(request, reply, app.appConfig.nodeEnv, app.appConfig.cookieSecure);
    return reply.code(200).send({ ok: true });
  });

  app.get('/api/auth/session', async (request, reply) => {
    const user = await resolveOptionalUser(request);
    const canRefresh = Boolean(request.cookies?.[REFRESH_COOKIE_NAME]);
    return reply.code(200).send({
      authenticated: Boolean(user),
      user,
      canRefresh,
    });
  });

  app.get('/api/auth/me', { preHandler: [authenticate] }, async (request, reply) => {
    return reply.code(200).send({ user: request.currentUser });
  });
}
