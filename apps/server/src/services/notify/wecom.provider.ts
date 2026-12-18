import { resolveNotificationUrl, type NotificationProvider, type NotifyMessage } from './provider.js';

const DEFAULT_WECOM_BASE_URL = 'https://qyapi.weixin.qq.com';
const REQUEST_TIMEOUT_MS = 10_000;

export interface WeComProviderConfig {
  corpId: string;
  agentId: string;
  secret: string;
  apiProxy?: string;
}

interface WeComTokenResponse {
  errcode?: number;
  errmsg?: string;
  access_token?: string;
  expires_in?: number;
}

interface WeComSendResponse {
  errcode?: number;
  errmsg?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

/**
 * Sends WeCom (Enterprise WeChat) `textcard` application notifications via `gettoken` + `message/send`.
 */
export class WeComProvider implements NotificationProvider {
  readonly channel = 'wecom' as const;
  private readonly tokenCache = new Map<string, CachedToken>();

  constructor(
    private readonly config: WeComProviderConfig,
    private readonly fetchFn: typeof fetch = globalThis.fetch,
  ) {}

  private getBaseUrl(): string {
    return (this.config.apiProxy?.trim() || DEFAULT_WECOM_BASE_URL).replace(/\/+$/, '');
  }

  private async getAccessToken(): Promise<string> {
    const corpId = this.config.corpId.trim();
    const secret = this.config.secret.trim();
    if (!corpId || !secret || !this.config.agentId.trim()) {
      throw new Error('企业微信推送配置不完整（缺少 CorpId / AgentId / Secret）');
    }

    const baseUrl = this.getBaseUrl();
    const cacheKey = `${baseUrl}|${corpId}|${secret}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.accessToken;
    }

    const tokenUrl = `${baseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(secret)}`;
    const response = await this.fetchFn(tokenUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`企业微信 gettoken 请求失败: HTTP ${response.status}`);
    }

    const data = (await response.json()) as WeComTokenResponse;
    if (data.errcode !== 0 || !data.access_token) {
      throw new Error(`企业微信 gettoken 返回错误 (${data.errcode ?? 'unknown'}): ${data.errmsg ?? '未知错误'}`);
    }

    const ttlSeconds = typeof data.expires_in === 'number' && data.expires_in > 60 ? data.expires_in - 60 : 60;
    this.tokenCache.set(cacheKey, {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });

    return data.access_token;
  }

  async send(message: NotifyMessage): Promise<void> {
    const recipients = message.targetUsers
      .map((u) => u.wecomUserId?.trim())
      .filter((id): id is string => Boolean(id));
    if (recipients.length === 0) {
      throw new Error('未找到可推送的企业微信接收人');
    }
    const touser = Array.from(new Set(recipients)).join('|');

    const token = await this.getAccessToken();
    const baseUrl = this.getBaseUrl();
    const sendUrl = `${baseUrl}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`;

    const trimmedAgentId = this.config.agentId.trim();
    const agentid = /^\d+$/.test(trimmedAgentId) ? Number.parseInt(trimmedAgentId, 10) : trimmedAgentId;
    const targetUrl = resolveNotificationUrl(message.urlPath, message.publicBaseUrl);

    const response = await this.fetchFn(sendUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        touser,
        msgtype: 'textcard',
        agentid,
        textcard: {
          title: message.title,
          description: message.description,
          url: targetUrl,
          btntxt: '查看详情',
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`企业微信 message/send 请求失败: HTTP ${response.status}`);
    }

    const data = (await response.json()) as WeComSendResponse;
    if (data.errcode !== 0) {
      if (data.errcode === 40014 || data.errcode === 42001) {
        this.tokenCache.clear();
      }
      throw new Error(`企业微信 message/send 返回错误 (${data.errcode ?? 'unknown'}): ${data.errmsg ?? '未知错误'}`);
    }
  }
}
