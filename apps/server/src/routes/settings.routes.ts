import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_VERIFY_FILE_BYTES,
  VERIFY_FILENAME_REGEX,
  type NotificationChannel,
  type PaperSize,
  type SystemSettingsDTO,
  updateSettingsSchema,
  validateHttpUrl,
} from '@caiwutong/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { systemSettings } from '../db/schema.js';
import { authenticate, requireRole } from '../plugins/auth.js';

const verifyFileJsonSchema = z.object({
  filename: z.string().trim().min(1, '校验文件名不能为空').max(128),
  content: z
    .string()
    .min(1, '校验文件内容不能为空')
    .max(MAX_VERIFY_FILE_BYTES, '校验文件内容不能超过 64KB'),
});

const mockFeedQuerySchema = z.object({
  mine: z
    .preprocess((v) => {
      if (v === 'true' || v === '1' || v === true) return true;
      if (v === 'false' || v === '0' || v === false || v === '' || v === undefined) return false;
      return v;
    }, z.boolean())
    .optional(),
});

function loadSettingsMap(app: FastifyInstance): Map<string, string> {
  const rows = app.appDb.db.select().from(systemSettings).all();
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }
  return map;
}

function toSystemSettingsDTO(
  map: Map<string, string>,
  isAdmin: boolean,
  demoMode: boolean,
): SystemSettingsDTO {
  const rawPaperSize = map.get('defaultPaperSize');
  const defaultPaperSize: PaperSize =
    rawPaperSize === 'A5_LANDSCAPE' ? 'A5_LANDSCAPE' : 'A4_PORTRAIT';

  const rawChannel = map.get('notifyChannel');
  const notifyChannel: NotificationChannel =
    rawChannel === 'wecom' || rawChannel === 'webhook' || rawChannel === 'wechat_mp'
      ? rawChannel
      : 'mock';

  const rawOverdueHours = Number.parseInt(map.get('overdueRemindHours') ?? '24', 10);
  const overdueRemindHours =
    Number.isFinite(rawOverdueHours) && rawOverdueHours >= 0 ? rawOverdueHours : 24;

  const baseDto: SystemSettingsDTO = {
    companyName: map.get('companyName') || '示例科技有限公司',
    defaultPaperSize,
    allowSelfApproval: map.get('allowSelfApproval') === 'true',
    showReprintWatermarkByDefault: map.get('showReprintWatermarkByDefault') !== 'false',
    notifyChannel,
    wecomSecretConfigured: Boolean(map.get('wecomSecret')?.trim()),
    publicBaseUrl: map.get('publicBaseUrl') ?? '',
    overdueRemindHours,
    demoMode,
  };

  if (isAdmin) {
    baseDto.wecomCorpId = map.get('wecomCorpId') ?? '';
    baseDto.wecomAgentId = map.get('wecomAgentId') ?? '';
    baseDto.wecomWebhookUrl = map.get('wecomWebhookUrl') ?? '';
  }

  return baseDto;
}

function upsertSetting(app: FastifyInstance, key: string, value: string, nowIso: string): void {
  app.appDb.db
    .insert(systemSettings)
    .values({ key, value, updatedAt: nowIso })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value, updatedAt: nowIso },
    })
    .run();
}

interface ResolvedApkInfo {
  filename: string;
  filePath: string;
  sizeBytes: number;
}

async function resolveLatestAndroidApk(dataDir: string): Promise<ResolvedApkInfo | null> {
  const releasesDir = path.resolve(dataDir, 'releases', 'android');
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(releasesDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }

  const apkFiles: Array<{ filename: string; filePath: string; sizeBytes: number; mtimeMs: number }> =
    [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.apk')) {
      continue;
    }
    const filePath = path.resolve(releasesDir, entry.name);
    if (!filePath.startsWith(`${releasesDir}${path.sep}`)) {
      continue;
    }
    const stat = await fs.promises.stat(filePath);
    apkFiles.push({
      filename: entry.name,
      filePath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });
  }

  if (apkFiles.length === 0) {
    return null;
  }

  const preferred = apkFiles.find((f) => f.filename === 'caiwutong-latest.apk');
  if (preferred) {
    return {
      filename: preferred.filename,
      filePath: preferred.filePath,
      sizeBytes: preferred.sizeBytes,
    };
  }

  apkFiles.sort((a, b) => b.mtimeMs - a.mtimeMs || b.filename.localeCompare(a.filename));
  const newest = apkFiles[0]!;
  return {
    filename: newest.filename,
    filePath: newest.filePath,
    sizeBytes: newest.sizeBytes,
  };
}

/**
 * Registers system settings, WeCom domain verification hosting, mock notification feed,
 * and Android APK release version/download routes.
 */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/settings', { preHandler: [authenticate] }, async (request, reply) => {
    const isAdmin = request.currentUser!.roles.includes('admin');
    const map = loadSettingsMap(app);
    return reply.code(200).send(toSystemSettingsDTO(map, isAdmin, app.appConfig.demoSeed));
  });

  app.put(
    '/api/settings',
    { preHandler: [authenticate, requireRole('admin')] },
    async (request, reply) => {
      const parsed = updateSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? '系统设置参数校验失败',
        });
      }

      const data = parsed.data;
      const existingMap = loadSettingsMap(app);
      const effectiveChannel =
        data.notifyChannel ?? existingMap.get('notifyChannel') ?? 'mock';
      const effectiveCorpId = (
        data.wecomCorpId !== undefined ? data.wecomCorpId : (existingMap.get('wecomCorpId') ?? '')
      ).trim();
      const effectiveAgentId = (
        data.wecomAgentId !== undefined
          ? data.wecomAgentId
          : (existingMap.get('wecomAgentId') ?? '')
      ).trim();
      const effectiveSecret = (
        data.wecomSecret !== undefined ? data.wecomSecret : (existingMap.get('wecomSecret') ?? '')
      ).trim();
      const effectiveWebhookUrl = (
        data.wecomWebhookUrl !== undefined
          ? data.wecomWebhookUrl
          : (existingMap.get('wecomWebhookUrl') ?? '')
      ).trim();

      if (effectiveChannel === 'wecom') {
        if (!effectiveCorpId || !effectiveAgentId || !effectiveSecret) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: '启用企业微信应用消息时，CorpID、AgentId 和 Secret 均不能为空',
          });
        }
      } else if (effectiveChannel === 'webhook') {
        if (!effectiveWebhookUrl) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: '启用企业微信群机器人 Webhook 时，Webhook 地址不能为空',
          });
        }
        const webhookErr = validateHttpUrl(effectiveWebhookUrl, 'Webhook 地址');
        if (webhookErr) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: webhookErr,
          });
        }
      }

      const nowIso = new Date().toISOString();

      app.appDb.sqlite.transaction(() => {
        if (data.companyName !== undefined) {
          upsertSetting(app, 'companyName', data.companyName, nowIso);
        }
        if (data.defaultPaperSize !== undefined) {
          upsertSetting(app, 'defaultPaperSize', data.defaultPaperSize, nowIso);
        }
        if (data.allowSelfApproval !== undefined) {
          upsertSetting(app, 'allowSelfApproval', String(data.allowSelfApproval), nowIso);
        }
        if (data.showReprintWatermarkByDefault !== undefined) {
          upsertSetting(
            app,
            'showReprintWatermarkByDefault',
            String(data.showReprintWatermarkByDefault),
            nowIso,
          );
        }
        if (data.notifyChannel !== undefined) {
          upsertSetting(app, 'notifyChannel', data.notifyChannel, nowIso);
        }
        if (data.wecomCorpId !== undefined) {
          upsertSetting(app, 'wecomCorpId', data.wecomCorpId, nowIso);
        }
        if (data.wecomAgentId !== undefined) {
          upsertSetting(app, 'wecomAgentId', data.wecomAgentId, nowIso);
        }
        if (data.wecomSecret !== undefined) {
          upsertSetting(app, 'wecomSecret', data.wecomSecret, nowIso);
        }
        if (data.wecomWebhookUrl !== undefined) {
          upsertSetting(app, 'wecomWebhookUrl', data.wecomWebhookUrl, nowIso);
        }
        if (data.publicBaseUrl !== undefined) {
          upsertSetting(app, 'publicBaseUrl', data.publicBaseUrl, nowIso);
        }
        if (data.overdueRemindHours !== undefined) {
          upsertSetting(app, 'overdueRemindHours', String(data.overdueRemindHours), nowIso);
        }
      })();

      const map = loadSettingsMap(app);
      return reply.code(200).send(toSystemSettingsDTO(map, true, app.appConfig.demoSeed));
    },
  );

  app.post(
    '/api/settings/verify-file',
    { preHandler: [authenticate, requireRole('admin')] },
    async (request, reply) => {
      let filename = '';
      let content = '';

      if (request.isMultipart()) {
        const fields: Record<string, string> = {};
        let uploadedFilename = '';
        let uploadedBuffer: Buffer | undefined;

        try {
          for await (const part of request.parts()) {
            if (part.type === 'field') {
              fields[part.fieldname] = String(part.value ?? '');
              continue;
            }
            const buffer = await part.toBuffer();
            if (part.file.truncated || buffer.length > MAX_VERIFY_FILE_BYTES) {
              return reply.code(400).send({
                error: 'VALIDATION_ERROR',
                message: '校验文件大小不能超过 64KB',
              });
            }
            if (!uploadedBuffer) {
              uploadedFilename = part.filename || '';
              uploadedBuffer = buffer;
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : '校验文件表单解析失败';
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message,
          });
        }

        if (!uploadedBuffer || uploadedBuffer.length === 0) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: '请上传有效的企微校验文本文件',
          });
        }

        filename = (fields['filename'] ?? uploadedFilename).trim();
        content = uploadedBuffer.toString('utf8');
      } else {
        const parsed = verifyFileJsonSchema.safeParse(request.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? '校验文件参数格式错误',
          });
        }
        filename = parsed.data.filename;
        content = parsed.data.content;
      }

      if (!VERIFY_FILENAME_REGEX.test(filename)) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '校验文件名必须符合 WW_verify_<字母数字下划线短横线>.txt 格式',
        });
      }

      const verifyDir = path.resolve(app.appConfig.dataDir, 'verify');
      const targetPath = path.resolve(verifyDir, filename);
      if (!targetPath.startsWith(`${verifyDir}${path.sep}`)) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '校验文件路径非法',
        });
      }

      await fs.promises.mkdir(verifyDir, { recursive: true });
      await fs.promises.writeFile(targetPath, content, 'utf8');

      return reply.code(200).send({
        ok: true,
        filename,
        path: `/${filename}`,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
      });
    },
  );

  app.get<{ Params: { verifyFilename: string } }>(
    '/:verifyFilename(^WW_verify_[A-Za-z0-9_-]+\\.txt$)',
    async (request, reply) => {
      const { verifyFilename } = request.params;
      if (!VERIFY_FILENAME_REGEX.test(verifyFilename)) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '校验文件不存在',
        });
      }

      const verifyDir = path.resolve(app.appConfig.dataDir, 'verify');
      const targetPath = path.resolve(verifyDir, verifyFilename);
      if (!targetPath.startsWith(`${verifyDir}${path.sep}`)) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: '校验文件不存在',
        });
      }

      try {
        const content = await fs.promises.readFile(targetPath, 'utf8');
        return reply
          .code(200)
          .header('Content-Type', 'text/plain; charset=utf-8')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'no-cache')
          .send(content);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reply.code(404).send({
            error: 'NOT_FOUND',
            message: '校验文件不存在',
          });
        }
        throw err;
      }
    },
  );

  app.get('/api/notifications/mock-feed', { preHandler: [authenticate] }, async (request, reply) => {
    const parsed = mockFeedQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: '查询参数格式错误',
      });
    }

    const filterUserId = parsed.data.mine ? request.currentUser!.id : undefined;
    const items = app.notifyQueue?.getMockFeed?.(filterUserId) ?? [];
    return reply.code(200).send({ items });
  });

  app.get('/api/app/version', async (_request, reply) => {
    const apk = await resolveLatestAndroidApk(app.appConfig.dataDir);
    return reply.code(200).send({
      version: app.appConfig.appVersion,
      hasApk: Boolean(apk),
      filename: apk?.filename ?? null,
      downloadUrl: apk ? '/api/app/download' : null,
      sizeBytes: apk?.sizeBytes ?? null,
    });
  });

  app.get('/api/app/download', async (_request, reply) => {
    const apk = await resolveLatestAndroidApk(app.appConfig.dataDir);
    if (!apk) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: '暂无可用的 Android 安装包',
      });
    }

    const stream = fs.createReadStream(apk.filePath);
    return reply
      .code(200)
      .header('Content-Type', 'application/vnd.android.package-archive')
      .header('Content-Length', String(apk.sizeBytes))
      .header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(apk.filename)}`,
      )
      .header('X-Content-Type-Options', 'nosniff')
      .send(stream);
  });
}
