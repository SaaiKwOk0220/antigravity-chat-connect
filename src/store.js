import fs from 'node:fs';
import path from 'node:path';

/**
 * 持久化管理聊天会话（sessionKey）与 Antigravity 会话、项目、模型映射关系
 */
export class SessionStore {
  /**
   * @param {string} dataDir
   * @param {{ fileName?: string }} [options]
   */
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, options.fileName || 'sessions.json');
    this.sessions = {};
    this.#load();
  }

  #load() {
    if (!fs.existsSync(this.filePath)) {
      this.sessions = {};
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8').trim();
      const parsed = raw ? JSON.parse(raw) : {};
      this.sessions = parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      this.sessions = {};
    }
  }

  #save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.sessions, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  /**
   * @param {string} sessionKey
   */
  get(sessionKey) {
    return this.sessions[sessionKey] ? { ...this.sessions[sessionKey] } : null;
  }

  /**
   * @param {string} sessionKey
   * @param {Record<string, any>} patch
   */
  set(sessionKey, patch) {
    const prev = this.sessions[sessionKey] || {};
    const next = {
      ...prev,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.sessions[sessionKey] = next;
    this.#save();
    return { ...next };
  }

  /**
   * 清空当前绑定的 conversationId，使下一条消息自动开启全新会话
   * @param {string} sessionKey
   * @param {{ pendingTitle?: string }} [options]
   */
  resetConversation(sessionKey, options = {}) {
    const prev = this.sessions[sessionKey] || {};
    const next = {
      ...prev,
      conversationId: null,
      pendingTitle: options.pendingTitle || null,
      updatedAt: new Date().toISOString(),
    };
    this.sessions[sessionKey] = next;
    this.#save();
    return { ...next };
  }

  /**
   * 切换项目并重置当前会话，避免旧对话上下文串到新项目
   * @param {string} sessionKey
   * @param {string} projectId
   * @param {string} projectName
   */
  setProject(sessionKey, projectId, projectName) {
    const prev = this.sessions[sessionKey] || {};
    const changed = prev.projectId !== projectId;
    const next = {
      ...prev,
      projectId,
      projectName,
      conversationId: changed ? null : prev.conversationId || null,
      updatedAt: new Date().toISOString(),
    };
    this.sessions[sessionKey] = next;
    this.#save();
    return { ...next };
  }

  /**
   * @param {string} sessionKey
   * @param {string} model
   */
  setModel(sessionKey, model) {
    return this.set(sessionKey, { model });
  }

  all() {
    return structuredClone(this.sessions);
  }
}
