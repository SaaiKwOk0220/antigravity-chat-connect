import { AntigravityClient } from './antigravity/client.js';
import { listProjects } from './antigravity/projects.js';
import { getCurrentMaxStepIndex, waitForTurnCompletion } from './antigravity/transcript.js';
import {
  buildHelpCard,
  buildProjectPickerCard,
  buildSessionInfoCard,
  buildStatusCard,
  splitMarkdownChunks,
} from './channels/feishu/cards.js';
import { SessionStore } from './store.js';

const VALID_MODELS = new Set(['flash', 'pro', 'flash_lite']);

/**
 * agy-connect 核心桥接协调器：串联聊天渠道、会话映射、Antigravity API 与交互卡片更新
 */
export class Bridge {
  /**
   * @param {{
   *   config: ReturnType<import('./config.js').loadConfig>,
   *   adapter: import('./channels/base.js').ChannelAdapter,
   *   client?: AntigravityClient,
   *   store?: SessionStore,
   *   projectsLoader?: () => Array<any>,
   *   logger?: Console
   * }} opts
   */
  constructor({ config, adapter, client, store, projectsLoader, logger = console }) {
    this.config = config;
    this.adapter = adapter;
    this.client = client || new AntigravityClient({ agentapiPath: config.paths.agentapiPath });
    this.store = store || new SessionStore(config.paths.dataDir);
    this.projectsLoader = projectsLoader || (() => listProjects({ projectsDir: config.paths.projectsDir }));
    this.logger = logger;
    this.sessionQueues = new Map();

    this.adapter.onMessage((msg) => this.#enqueue(msg.sessionKey, () => this.handleMessage(msg)));
    this.adapter.onCardAction((evt) => this.handleCardAction(evt));
  }

  async start() {
    await this.adapter.start();
    this.logger.info?.('[agy-connect] 桥接服务已就绪');
  }

  async stop() {
    await this.adapter.stop();
  }

  #enqueue(sessionKey, task) {
    const prev = this.sessionQueues.get(sessionKey) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(task)
      .catch((err) => {
        this.logger.error?.(`[agy-connect] 会话 ${sessionKey} 处理失败:`, err);
      })
      .finally(() => {
        if (this.sessionQueues.get(sessionKey) === next) {
          this.sessionQueues.delete(sessionKey);
        }
      });
    this.sessionQueues.set(sessionKey, next);
    return next;
  }

  #resolveProject(session) {
    const projects = this.projectsLoader();
    const targetId = session?.projectId || this.config.defaultProjectId;
    let project = projects.find((p) => p.id === targetId) || projects[0] || null;
    return { projects, project };
  }

  async handleMessage(msg) {
    const text = (msg.text || '').trim();
    if (!text) return;

    if (text.startsWith('/')) {
      const handled = await this.#handleSlashCommand(msg, text);
      if (handled) return;
    }

    await this.#runPromptTurn(msg, text);
  }

  async #handleSlashCommand(msg, text) {
    const [rawCmd, ...rest] = text.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const argText = rest.join(' ').trim();
    const { sessionKey, messageId } = msg;

    if (cmd === '/help' || cmd === '/h') {
      await this.adapter.replyCard(messageId, buildHelpCard({ sessionKey }));
      return true;
    }

    if (cmd === '/new') {
      const next = this.store.resetConversation(sessionKey, { pendingTitle: argText || null });
      const { project } = this.#resolveProject(next);
      await this.adapter.replyCard(
        messageId,
        buildStatusCard({
          status: 'info',
          title: '✨ 已开启新会话',
          projectName: project?.name || '默认项目',
          model: next.model || this.config.defaultModel,
          content: argText
            ? `已准备好新会话（标题：\`${argText}\`），请直接发送你的第一条问题或需求。`
            : '已清空当前绑定会话，下一条消息将在 Antigravity 中创建全新会话。',
          sessionKey,
        }),
      );
      return true;
    }

    if (cmd === '/project' || cmd === '/projects') {
      const session = this.store.get(sessionKey);
      const { projects, project } = this.#resolveProject(session);
      await this.adapter.replyCard(
        messageId,
        buildProjectPickerCard({
          projects,
          currentProjectId: project?.id || '',
          sessionKey,
        }),
      );
      return true;
    }

    if (cmd === '/model') {
      if (!VALID_MODELS.has(argText)) {
        await this.adapter.replyCard(
          messageId,
          buildStatusCard({
            status: 'info',
            title: '🧠 模型档位说明',
            content: '请指定模型档位：`/model flash`、`/model pro` 或 `/model flash_lite`（对后续新建会话生效）。',
            sessionKey,
          }),
        );
        return true;
      }
      const next = this.store.setModel(sessionKey, argText);
      const { project } = this.#resolveProject(next);
      await this.adapter.replyCard(
        messageId,
        buildStatusCard({
          status: 'info',
          title: '🧠 已切换默认模型档位',
          projectName: project?.name || '默认项目',
          model: argText,
          content: `后续通过 \`/new\` 创建的新会话将默认使用 \`${argText}\`。`,
          sessionKey,
        }),
      );
      return true;
    }

    if (cmd === '/status') {
      const session = this.store.get(sessionKey);
      const projects = this.projectsLoader();
      await this.adapter.replyCard(
        messageId,
        buildSessionInfoCard({
          session,
          projects,
          sessionKey,
          defaultModel: this.config.defaultModel,
        }),
      );
      return true;
    }

    return false;
  }

  async handleCardAction(evt) {
    const { action, value, sessionKey, chatId } = evt;
    const targetSessionKey = value?.sessionKey || sessionKey;

    if (action === 'new_conversation') {
      const next = this.store.resetConversation(targetSessionKey);
      const { project } = this.#resolveProject(next);
      const infoCard = buildStatusCard({
        status: 'info',
        title: '✨ 已切换为新会话',
        projectName: project?.name || '默认项目',
        model: next.model || this.config.defaultModel,
        content: '下条发送的消息将在 Antigravity 创建全新会话。',
        sessionKey: targetSessionKey,
      });
      if (chatId) await this.adapter.sendCard(chatId, infoCard);
      return { toast: { type: 'success', content: '已开启新会话' } };
    }

    if (action === 'open_project_picker') {
      const session = this.store.get(targetSessionKey);
      const { projects, project } = this.#resolveProject(session);
      const pickerCard = buildProjectPickerCard({
        projects,
        currentProjectId: project?.id || '',
        sessionKey: targetSessionKey,
      });
      if (chatId) await this.adapter.sendCard(chatId, pickerCard);
      return { toast: { type: 'info', content: '已发送项目列表卡片' } };
    }

    if (action === 'select_project') {
      const projectId = String(value?.projectId || '');
      const projectName = String(value?.projectName || projectId);
      const next = this.store.setProject(targetSessionKey, projectId, projectName);
      const projects = this.projectsLoader();
      return {
        toast: { type: 'success', content: `已切换到项目: ${projectName}` },
        card: {
          type: 'raw',
          data: buildProjectPickerCard({
            projects,
            currentProjectId: next.projectId,
            sessionKey: targetSessionKey,
          }),
        },
      };
    }

    if (action === 'show_status') {
      const session = this.store.get(targetSessionKey);
      const projects = this.projectsLoader();
      const statusCard = buildSessionInfoCard({
        session,
        projects,
        sessionKey: targetSessionKey,
        defaultModel: this.config.defaultModel,
      });
      if (chatId) await this.adapter.sendCard(chatId, statusCard);
      return { toast: { type: 'info', content: '已发送会话状态' } };
    }

    return { toast: { type: 'info', content: '未知操作' } };
  }

  async #runPromptTurn(msg, promptText) {
    const { sessionKey, messageId, chatId } = msg;
    let session = this.store.get(sessionKey) || {};
    const { project } = this.#resolveProject(session);
    const model = session.model || this.config.defaultModel;
    const projectName = project?.name || '默认工作区';

    const cardMessageId = await this.adapter.replyCard(
      messageId,
      buildStatusCard({
        status: 'running',
        projectName,
        model,
        promptPreview: promptText,
        conversationId: session.conversationId || '',
        sessionKey,
      }),
    );

    try {
      let conversationId = session.conversationId || '';
      let afterStepIndex = -1;

      if (!conversationId) {
        const title =
          session.pendingTitle ||
          `[飞书] ${promptText.replace(/\s+/g, ' ').slice(0, 36)}`;
        const created = await this.client.createConversation({
          projectId: project?.id,
          title,
          model,
          tags: ['agy-connect', 'feishu'],
          promptText,
        });
        conversationId = created?.id || '';
        if (!conversationId) {
          throw new Error('CreateConversation 未返回有效的 conversationId');
        }
        session = this.store.set(sessionKey, {
          conversationId,
          projectId: project?.id || session.projectId || '',
          projectName,
          model,
          pendingTitle: null,
        });
      } else {
        afterStepIndex = getCurrentMaxStepIndex(conversationId, {
          appDataDir: this.config.paths.appDataDir,
        });
        await this.client.sendMessage(conversationId, promptText);
      }

      let lastPatchedAt = 0;
      const result = await waitForTurnCompletion(this.client, conversationId, afterStepIndex, {
        appDataDir: this.config.paths.appDataDir,
        pollIntervalMs: this.config.pollIntervalMs,
        timeoutMs: this.config.turnTimeoutMs,
        onProgress: async (progress) => {
          if (!cardMessageId) return;
          const now = Date.now();
          if (now - lastPatchedAt < this.config.cardPatchThrottleMs) return;
          lastPatchedAt = now;
          try {
            await this.adapter.updateCard(
              cardMessageId,
              buildStatusCard({
                status: 'running',
                projectName,
                model: progress.latestModel || model,
                promptPreview: promptText,
                steps: progress.toolCalls,
                content: progress.latestContent,
                elapsedSec: progress.elapsedSec,
                conversationId,
                sessionKey,
              }),
            );
          } catch (patchErr) {
            this.logger.warn?.(`[agy-connect] 更新运行中卡片失败: ${patchErr.message}`);
          }
        },
      });

      const finalStatus = result.status === 'timeout' ? 'timeout' : 'done';
      const chunks = splitMarkdownChunks(
        result.latestContent ||
          (finalStatus === 'timeout'
            ? ''
            : '_本轮未产生可展示的文本正文，可在 Antigravity 桌面端查看详情。_'),
      );

      if (cardMessageId) {
        await this.adapter.updateCard(
          cardMessageId,
          buildStatusCard({
            status: finalStatus,
            projectName,
            model: result.latestModel || model,
            promptPreview: promptText,
            steps: result.toolCalls,
            content: chunks[0],
            elapsedSec: result.elapsedSec,
            conversationId,
            sessionKey,
            chunkInfo: chunks.length > 1 ? { index: 1, total: chunks.length } : null,
          }),
        );
      }

      for (let i = 1; i < chunks.length; i += 1) {
        await this.adapter.sendCard(
          chatId,
          buildStatusCard({
            status: finalStatus,
            title: `📄 续篇回复（${i + 1}/${chunks.length}）`,
            projectName,
            model: result.latestModel || model,
            content: chunks[i],
            elapsedSec: result.elapsedSec,
            conversationId,
            sessionKey,
            chunkInfo: { index: i + 1, total: chunks.length },
          }),
        );
      }
    } catch (err) {
      this.logger.error?.('[agy-connect] 执行对话失败:', err);
      const errCard = buildStatusCard({
        status: 'error',
        projectName,
        model,
        promptPreview: promptText,
        conversationId: session.conversationId || '',
        errorMessage: err.message || String(err),
        sessionKey,
      });
      if (cardMessageId) {
        await this.adapter.updateCard(cardMessageId, errCard).catch(() => {});
      } else {
        await this.adapter.replyCard(messageId, errCard).catch(() => {});
      }
    }
  }
}
