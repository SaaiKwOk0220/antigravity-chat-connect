import * as lark from '@larksuiteoapi/node-sdk';
import { ChannelAdapter } from '../base.js';
import { buildStatusCard } from './cards.js';

const DEDUP_TTL_MS = 10 * 60 * 1000;
const DEDUP_MAX_SIZE = 2000;

/**
 * 提取文本消息正文并剥离飞书群聊中的 @_user_x 占位符
 * @param {string} rawContent
 * @param {Array<{ key?: string, name?: string }>} [mentions]
 */
export function extractFeishuText(rawContent, mentions = []) {
  let text = '';
  try {
    const parsed = JSON.parse(rawContent || '{}');
    text = typeof parsed.text === 'string' ? parsed.text : '';
  } catch {
    text = String(rawContent || '');
  }

  if (Array.isArray(mentions)) {
    for (const m of mentions) {
      if (m?.key) {
        text = text.split(m.key).join('');
      }
    }
  }

  return text.replace(/@_user_\d+/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * 飞书 WebSocket 长连接 + Card 2.0 适配器
 */
export class FeishuAdapter extends ChannelAdapter {
  /**
   * @param {{ appId: string, appSecret: string, domain?: 'feishu' | 'lark', allowedOpenIds?: string[], logger?: Console }} options
   */
  constructor(options) {
    super('feishu');
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.domain = options.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu;
    this.allowedOpenIds = new Set(options.allowedOpenIds || []);
    this.logger = options.logger || console;

    this.client = new lark.Client({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.domain,
      loggerLevel: lark.LoggerLevel.warn,
    });
    this.wsClient = null;
    this.botOpenId = '';
    this.seenMessageIds = new Map();
  }

  #isDuplicate(messageId) {
    if (!messageId) return false;
    const now = Date.now();
    const existing = this.seenMessageIds.get(messageId);
    if (existing && now - existing < DEDUP_TTL_MS) return true;

    this.seenMessageIds.set(messageId, now);
    if (this.seenMessageIds.size > DEDUP_MAX_SIZE) {
      for (const [k, ts] of this.seenMessageIds) {
        if (now - ts >= DEDUP_TTL_MS || this.seenMessageIds.size > DEDUP_MAX_SIZE) {
          this.seenMessageIds.delete(k);
        } else {
          break;
        }
      }
    }
    return false;
  }

  #isAuthorized(openId) {
    if (this.allowedOpenIds.size === 0) return true;
    return Boolean(openId && this.allowedOpenIds.has(openId));
  }

  async #fetchBotOpenId() {
    try {
      const res = await this.client.request({
        url: '/open-apis/bot/v3/info',
        method: 'GET',
      });
      this.botOpenId = res?.bot?.open_id || '';
    } catch (err) {
      this.logger.warn?.(`[feishu] 获取 bot open_id 失败（将回退通用 @ 检测）: ${err.message}`);
    }
  }

  #isBotMentioned(mentions = []) {
    if (!Array.isArray(mentions) || mentions.length === 0) return false;
    if (!this.botOpenId) return true;
    return mentions.some((m) => m?.id?.open_id === this.botOpenId);
  }

  async start() {
    if (!this.appId || !this.appSecret) {
      throw new Error('缺少飞书 App ID 或 App Secret，请先运行 setup。');
    }

    await this.#fetchBotOpenId();

    const dispatcher = new lark.EventDispatcher({}).register({
      'im.message.receive_v1': async (data) => {
        try {
          await this.#handleReceiveMessage(data);
        } catch (err) {
          this.logger.error?.('[feishu] 处理入站消息失败:', err);
        }
      },
      'card.action.trigger': async (data) => {
        try {
          return await this.#handleCardAction(data);
        } catch (err) {
          this.logger.error?.('[feishu] 处理卡片回调失败:', err);
          return {
            toast: { type: 'error', content: `操作失败: ${err.message}` },
          };
        }
      },
    });

    this.wsClient = new lark.WSClient({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.domain,
      loggerLevel: lark.LoggerLevel.info,
    });

    await this.wsClient.start({ eventDispatcher: dispatcher });
    this.logger.info?.('[feishu] WebSocket 长连接已启动');
  }

  async stop() {
    try {
      if (this.wsClient && typeof this.wsClient.close === 'function') {
        await this.wsClient.close();
      }
    } catch {
      // 忽略关闭阶段的连接清理报错
    } finally {
      this.wsClient = null;
    }
  }

  async #handleReceiveMessage(data) {
    const message = data?.message;
    const sender = data?.sender;
    if (!message || !sender) return;
    if (sender.sender_type === 'app') return;

    const messageId = message.message_id;
    if (this.#isDuplicate(messageId)) return;

    const openId = sender.sender_id?.open_id || '';
    if (!this.#isAuthorized(openId)) {
      this.logger.warn?.(`[feishu] 忽略未在白名单中的用户消息: ${openId || '<unknown>'}`);
      return;
    }

    const chatType = message.chat_type || 'p2p';
    const chatId = message.chat_id;
    const rootId = message.root_id || '';
    const mentions = message.mentions || [];

    if (chatType === 'group' && !this.#isBotMentioned(mentions)) {
      return;
    }

    if (message.message_type !== 'text') {
      await this.replyCard(
        messageId,
        buildStatusCard({
          status: 'info',
          title: 'ℹ️ 暂仅支持文本消息',
          content: '当前 MVP 版本仅支持接收文本指令，请直接发送文字或 `@机器人 + 文字`。',
          sessionKey: this.#buildSessionKey(chatType, chatId, rootId),
        }),
      );
      return;
    }

    const text = extractFeishuText(message.content, mentions);
    if (!text) return;

    const sessionKey = this.#buildSessionKey(chatType, chatId, rootId);
    if (this.messageHandler) {
      await this.messageHandler({
        channel: 'feishu',
        sessionKey,
        chatId,
        chatType,
        messageId,
        rootId,
        senderId: openId,
        text,
        raw: data,
      });
    }
  }

  #buildSessionKey(chatType, chatId, rootId) {
    if (chatType === 'p2p') return `feishu:p2p:${chatId}`;
    if (rootId) return `feishu:thread:${chatId}:${rootId}`;
    return `feishu:group:${chatId}`;
  }

  async #handleCardAction(data) {
    const openId = data?.operator?.open_id || '';
    if (!this.#isAuthorized(openId)) {
      return {
        toast: { type: 'warning', content: '当前账号无权操作此工作区卡片' },
      };
    }

    const value = data?.action?.value && typeof data.action.value === 'object' ? data.action.value : {};
    const chatId = data?.context?.open_chat_id || data?.open_chat_id || '';
    const messageId = data?.context?.open_message_id || data?.open_message_id || '';
    const sessionKey = value.sessionKey || (chatId ? `feishu:group:${chatId}` : '');

    if (!this.cardActionHandler) {
      return { toast: { type: 'info', content: '已收到操作' } };
    }

    return this.cardActionHandler({
      channel: 'feishu',
      sessionKey,
      chatId,
      messageId,
      operatorId: openId,
      action: value.action || '',
      value,
    });
  }

  async replyCard(messageId, card) {
    const res = await this.client.im.v1.message.reply({
      path: { message_id: messageId },
      data: {
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    });
    return res?.data?.message_id || null;
  }

  async sendCard(chatId, card) {
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    });
    return res?.data?.message_id || null;
  }

  async updateCard(messageId, card) {
    await this.client.im.v1.message.patch({
      path: { message_id: messageId },
      data: {
        content: JSON.stringify(card),
      },
    });
  }
}
