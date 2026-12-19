import crypto from 'node:crypto';
import {
  WECOM_USER_ID_REGEX,
  createUserSchema,
  userRoleSchema,
  validateChinaMobile,
} from '@caiwutong/shared';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { users } from '../db/schema.js';
import { authenticate, requireRole } from '../plugins/auth.js';
import { hashPassword, parseUserRoles, toUserDTO } from '../services/auth.service.js';

const updateUserSchema = z.object({
  realName: z.string().trim().min(1, '真实姓名不能为空').max(64).optional(),
  phone: z
    .string()
    .trim()
    .superRefine((val, ctx) => {
      if (val.length === 0) return;
      const err = validateChinaMobile(val);
      if (err) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
      }
    })
    .optional()
    .nullable(),
  wecomUserId: z
    .string()
    .trim()
    .max(64, '企业微信 UserID 不能超过 64 位')
    .superRefine((val, ctx) => {
      if (val.length === 0) return;
      if (!WECOM_USER_ID_REGEX.test(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '企业微信 UserID 仅支持字母、数字及 _.@-',
        });
      }
    })
    .optional()
    .nullable(),
  roles: z.array(userRoleSchema).min(1, '至少分配一个角色').optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(6, '密码至少 6 位').max(128).optional(),
});

class RouteError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

export async function usersRoutes(app: FastifyInstance): Promise<void> {
  const adminPreHandler = [authenticate, requireRole('admin')];

  app.get('/api/users', { preHandler: adminPreHandler }, async (_request, reply) => {
    const rows = app.appDb.db.select().from(users).orderBy(asc(users.createdAt)).all();
    return reply.code(200).send({ users: rows.map(toUserDTO) });
  });

  app.post('/api/users', { preHandler: adminPreHandler }, async (request, reply) => {
    const parsed = createUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '用户信息校验失败',
      });
    }

    const input = parsed.data;
    const existing = app.appDb.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, input.username))
      .get();

    if (existing) {
      return reply.code(409).send({
        error: 'CONFLICT',
        message: `用户名 "${input.username}" 已存在`,
      });
    }

    const nowIso = new Date().toISOString();
    const uniqueRoles = Array.from(new Set(input.roles));
    const passwordHash = await hashPassword(input.password);
    const id = crypto.randomUUID();

    try {
      const created = app.appDb.db
        .insert(users)
        .values({
          id,
          username: input.username,
          passwordHash,
          realName: input.realName,
          phone: input.phone ?? null,
          wecomUserId: input.wecomUserId ?? null,
          rolesJson: JSON.stringify(uniqueRoles),
          isActive: input.isActive,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning()
        .get();

      return reply.code(201).send({ user: toUserDTO(created) });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (
        code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        (code === 'SQLITE_CONSTRAINT' &&
          err instanceof Error &&
          err.message.includes('users.username'))
      ) {
        return reply.code(409).send({
          error: 'CONFLICT',
          message: `用户名 "${input.username}" 已存在`,
        });
      }
      throw err;
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/users/:id',
    { preHandler: adminPreHandler },
    async (request, reply) => {
      const parsed = updateUserSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '更新参数校验失败',
        });
      }

      const input = parsed.data;
      const newPasswordHash =
        input.password !== undefined ? await hashPassword(input.password) : undefined;

      try {
        const updated = app.appDb.sqlite.transaction(() => {
          const target = app.appDb.db
            .select()
            .from(users)
            .where(eq(users.id, request.params.id))
            .get();

          if (!target) {
            throw new RouteError(404, 'NOT_FOUND', '用户不存在');
          }

          const currentRoles = parseUserRoles(target.rolesJson);
          const nextRoles =
            input.roles !== undefined ? Array.from(new Set(input.roles)) : currentRoles;
          const nextIsActive = input.isActive ?? target.isActive;

          const wasActiveAdmin = target.isActive && currentRoles.includes('admin');
          const staysActiveAdmin = nextIsActive && nextRoles.includes('admin');

          if (wasActiveAdmin && !staysActiveAdmin) {
            const allUsers = app.appDb.db.select().from(users).all();
            const activeAdminCount = allUsers.filter(
              (u) => u.isActive && parseUserRoles(u.rolesJson).includes('admin'),
            ).length;

            if (activeAdminCount <= 1) {
              throw new RouteError(400, 'BAD_REQUEST', '不能禁用或降级最后一个管理员账号');
            }
          }

          const nowIso = new Date().toISOString();
          const row = app.appDb.db
            .update(users)
            .set({
              realName: input.realName ?? target.realName,
              phone: input.phone !== undefined ? input.phone : target.phone,
              wecomUserId: input.wecomUserId !== undefined ? input.wecomUserId : target.wecomUserId,
              rolesJson: JSON.stringify(nextRoles),
              isActive: nextIsActive,
              passwordHash: newPasswordHash ?? target.passwordHash,
              updatedAt: nowIso,
            })
            .where(eq(users.id, target.id))
            .returning()
            .get();

          if (!nextIsActive) {
            app.authService.revokeAllUserTokens(target.id);
          }

          return row;
        })();

        return reply.code(200).send({ user: toUserDTO(updated) });
      } catch (err) {
        if (err instanceof RouteError) {
          return reply.code(err.statusCode).send({
            error: err.errorCode,
            message: err.message,
          });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/users/:id/revoke-tokens',
    { preHandler: adminPreHandler },
    async (request, reply) => {
      const target = app.appDb.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, request.params.id))
        .get();

      if (!target) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '用户不存在',
        });
      }

      const revokedCount = app.authService.revokeAllUserTokens(target.id);
      return reply.code(200).send({ ok: true, revokedCount });
    },
  );
}
