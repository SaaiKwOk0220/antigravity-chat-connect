import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * 封装 Antigravity ConversationService HTTP+JSON 接口与 agentapi CLI
 */
export class AntigravityClient {
  /**
   * @param {{ lsAddress?: string, csrfToken?: string, agentapiPath?: string, fetchImpl?: typeof fetch }} [options]
   */
  constructor(options = {}) {
    this.lsAddress = options.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? '';
    this.csrfToken = options.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? '';
    this.agentapiPath =
      options.agentapiPath ??
      process.env.ANTIGRAVITY_AGENTAPI_EXE ??
      path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  /**
   * 是否具备调用本地 Language Server ConversationService 的环境凭证
   */
  isAvailable() {
    return Boolean(this.lsAddress && this.csrfToken);
  }

  /**
   * @param {string} method
   * @param {Record<string, any>} body
   */
  async request(method, body = {}) {
    if (!this.isAvailable()) {
      throw new Error(
        '未检测到 ANTIGRAVITY_LS_ADDRESS 或 ANTIGRAVITY_CSRF_TOKEN，请以 Antigravity Sidecar 方式运行或从 Antigravity 环境启动。',
      );
    }
    const url = `http://${this.lsAddress}/product.v1.ConversationService/${method}`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': this.csrfToken,
      },
      body: JSON.stringify(body),
    });

    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    if (!res.ok) {
      const msg = data?.message || data?.error || res.statusText || `HTTP ${res.status}`;
      throw new Error(`ConversationService.${method} 调用失败 (${res.status}): ${msg}`);
    }
    return data;
  }

  /**
   * 创建新会话并可选投递首条提示词
   * @param {{ projectId?: string, title?: string, model?: string, tags?: string[], promptText?: string }} params
   */
  async createConversation({ projectId, title, model = 'flash', tags = ['agy-connect'], promptText } = {}) {
    const payload = {
      model,
      tags,
    };
    if (projectId) payload.projectId = projectId;
    if (title) payload.title = title;
    if (promptText) payload.prompt = [{ text: promptText }];

    const data = await this.request('CreateConversation', payload);
    return data.conversation || data;
  }

  /**
   * @param {string} conversationId
   */
  async getConversation(conversationId) {
    return this.request('GetConversation', { conversationId });
  }

  /**
   * @param {Record<string, any>} [params]
   */
  async listConversations(params = { pageSize: 20, includeArchived: false }) {
    return this.request('ListConversations', params);
  }

  /**
   * 通过内置 agentapi CLI 向已有会话发送追问消息
   * @param {string} conversationId
   * @param {string} content
   * @param {{ title?: string }} [options]
   */
  async sendMessage(conversationId, content, options = {}) {
    if (!fs.existsSync(this.agentapiPath)) {
      throw new Error(`未找到 agentapi 可执行文件: ${this.agentapiPath}`);
    }
    const args = ['send-message'];
    if (options.title) {
      args.push(`--title=${options.title}`);
    }
    args.push(conversationId, content);

    const { stdout, stderr } = await execFileAsync(this.agentapiPath, args, {
      env: process.env,
      timeout: 30_000,
    });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  }
}
