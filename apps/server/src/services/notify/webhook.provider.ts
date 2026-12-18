import { resolveNotificationUrl, type NotificationProvider, type NotifyMessage } from './provider.js';

const REQUEST_TIMEOUT_MS = 10_000;

interface WebhookResponseBody {
  errcode?: number;
  errmsg?: string;
}

/**
 * Sends WeCom group-bot compatible Markdown messages to a configured Webhook URL.
 */
export class WebhookProvider implements NotificationProvider {
  readonly channel = 'webhook' as const;

  constructor(
    private readonly webhookUrl: string,
    private readonly fetchFn: typeof fetch = globalThis.fetch,
  ) {}

  async send(message: NotifyMessage): Promise<void> {
    const trimmedUrl = this.webhookUrl.trim();
    if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) {
      throw new Error('群机器人 Webhook 地址未配置或格式无效');
    }

    const targetUrl = resolveNotificationUrl(message.urlPath, message.publicBaseUrl);
    const recipientsText =
      message.targetUsers.length > 0
        ? message.targetUsers.map((u) => u.realName).join('、')
        : '相关处理人';

    const content = [
      `**${message.title}**`,
      `> 单据编号：${message.voucherNo}`,
      `> 处理人：${recipientsText}`,
      `> 详情：${message.description}`,
      `> [查看单据详情](${targetUrl})`,
    ].join('\n');

    const response = await this.fetchFn(trimmedUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: {
          content,
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Webhook 推送请求失败: HTTP ${response.status}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const data = (await response.json()) as WebhookResponseBody;
      if (typeof data.errcode === 'number' && data.errcode !== 0) {
        throw new Error(`Webhook 推送返回错误 (${data.errcode}): ${data.errmsg ?? '未知错误'}`);
      }
    }
  }
}
