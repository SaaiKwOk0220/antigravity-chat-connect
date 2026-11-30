/**
 * 通用聊天渠道适配器抽象基类。
 * 后续扩展企业微信 / 钉钉 / Telegram / Slack 时，只需继承此类并实现对应方法即可。
 *
 * 标准化入站消息事件结构（InboundMessage）：
 * {
 *   channel: 'feishu' | string,
 *   sessionKey: string,
 *   chatId: string,
 *   chatType: 'p2p' | 'group' | string,
 *   messageId: string,
 *   rootId?: string,
 *   senderId: string,
 *   text: string,
 *   raw?: unknown,
 * }
 *
 * 标准化卡片回调事件结构（CardActionEvent）：
 * {
 *   channel: 'feishu' | string,
 *   sessionKey: string,
 *   chatId?: string,
 *   messageId?: string,
 *   operatorId: string,
 *   action: string,
 *   value: Record<string, any>,
 * }
 */
export class ChannelAdapter {
  /**
   * @param {string} name
   */
  constructor(name) {
    this.name = name;
    this.messageHandler = null;
    this.cardActionHandler = null;
  }

  /**
   * 注册标准入站消息处理器
   * @param {(msg: any) => Promise<void> | void} handler
   */
  onMessage(handler) {
    this.messageHandler = handler;
  }

  /**
   * 注册交互卡片动作回调处理器
   * @param {(event: any) => Promise<any> | any} handler
   */
  onCardAction(handler) {
    this.cardActionHandler = handler;
  }

  async start() {
    throw new Error(`${this.name}: start() 未实现`);
  }

  async stop() {
    throw new Error(`${this.name}: stop() 未实现`);
  }

  /**
   * 回复指定消息并发送卡片，返回新消息 ID
   * @param {string} _messageId
   * @param {Record<string, any>} _card
   * @returns {Promise<string | null>}
   */
  async replyCard(_messageId, _card) {
    throw new Error(`${this.name}: replyCard() 未实现`);
  }

  /**
   * 主动向会话发送卡片，返回新消息 ID
   * @param {string} _chatId
   * @param {Record<string, any>} _card
   * @returns {Promise<string | null>}
   */
  async sendCard(_chatId, _card) {
    throw new Error(`${this.name}: sendCard() 未实现`);
  }

  /**
   * 原地更新（PATCH）已有卡片消息
   * @param {string} _messageId
   * @param {Record<string, any>} _card
   */
  async updateCard(_messageId, _card) {
    throw new Error(`${this.name}: updateCard() 未实现`);
  }
}
