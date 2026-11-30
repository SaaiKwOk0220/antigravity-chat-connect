const HEADER_TEMPLATE_MAP = {
  running: 'blue',
  done: 'green',
  timeout: 'orange',
  error: 'red',
  info: 'wathet',
};

const HEADER_TITLE_MAP = {
  running: '⏳ Antigravity 思考与执行中...',
  done: '✅ Antigravity 执行完成',
  timeout: '⚠️ Antigravity 响应超时（后台可能仍在运行）',
  error: '❌ Antigravity 执行异常',
  info: 'ℹ️ Antigravity 会话助手',
};

/**
 * 将超长 Markdown 按段落 / 换行安全分片，尽量不截断围栏代码块
 * @param {string} text
 * @param {number} [maxLen]
 * @returns {string[]}
 */
export function splitMarkdownChunks(text, maxLen = 16000) {
  const normalized = String(text || '').trim();
  if (!normalized) return [''];
  if (normalized.length <= maxLen) return [normalized];

  const chunks = [];
  let remaining = normalized;

  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf('\n', maxLen);
    }
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = maxLen;
    }

    let head = remaining.slice(0, splitIdx).trimEnd();
    let tail = remaining.slice(splitIdx).trimStart();

    // 若切分点恰好落在未闭合的 ``` 代码块内，则在片尾补齐闭合并在下一片开头重开围栏
    const fenceMatches = head.match(/```/g);
    if (fenceMatches && fenceMatches.length % 2 === 1) {
      const lastFencePos = head.lastIndexOf('```');
      const fenceLineEnd = head.indexOf('\n', lastFencePos);
      const fenceLang =
        fenceLineEnd > lastFencePos ? head.slice(lastFencePos + 3, fenceLineEnd).trim() : '';
      head += '\n```';
      tail = `\`\`\`${fenceLang}\n${tail}`;
    }

    chunks.push(head);
    remaining = tail;
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

function buildActionButton(label, type, value) {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type,
    size: 'small',
    behaviors: [{ type: 'callback', value }],
  };
}

function buildQuickActionRow(sessionKey) {
  return {
    tag: 'column_set',
    flex_mode: 'none',
    background_style: 'default',
    columns: [
      {
        tag: 'column',
        width: 'auto',
        elements: [
          buildActionButton('✨ 新建会话', 'default', { action: 'new_conversation', sessionKey }),
        ],
      },
      {
        tag: 'column',
        width: 'auto',
        elements: [
          buildActionButton('📁 切换项目', 'default', { action: 'open_project_picker', sessionKey }),
        ],
      },
      {
        tag: 'column',
        width: 'auto',
        elements: [
          buildActionButton('📊 会话状态', 'default', { action: 'show_status', sessionKey }),
        ],
      },
    ],
  };
}

/**
 * 构建飞书 Card JSON 2.0 主状态 / 回复卡片
 * @param {object} opts
 */
export function buildStatusCard({
  status = 'running',
  title,
  projectName = '默认项目',
  model = 'flash',
  promptPreview = '',
  steps = [],
  content = '',
  elapsedSec = 0,
  conversationId = '',
  sessionKey = '',
  errorMessage = '',
  chunkInfo = null,
}) {
  const template = HEADER_TEMPLATE_MAP[status] || 'wathet';
  const headerTitle = title || HEADER_TITLE_MAP[status] || HEADER_TITLE_MAP.info;
  const elements = [];

  const metaParts = [`📁 **项目**：\`${projectName}\``, `🧠 **模型**：\`${model}\``];
  if (typeof elapsedSec === 'number' && elapsedSec > 0) {
    metaParts.push(`⏱️ **耗时**：${elapsedSec}s`);
  }
  if (conversationId) {
    metaParts.push(`🆔 \`${conversationId.slice(0, 8)}\``);
  }
  if (chunkInfo && chunkInfo.total > 1) {
    metaParts.push(`📄 分片 ${chunkInfo.index}/${chunkInfo.total}`);
  }

  elements.push({
    tag: 'markdown',
    content: metaParts.join('  ·  '),
  });

  if (promptPreview && (!chunkInfo || chunkInfo.index === 1)) {
    const clippedPrompt =
      promptPreview.length > 140 ? `${promptPreview.slice(0, 137)}...` : promptPreview;
    elements.push({
      tag: 'markdown',
      content: `> **指令**：${clippedPrompt.replace(/\n+/g, ' ')}`,
    });
  }

  if (Array.isArray(steps) && steps.length > 0 && (!chunkInfo || chunkInfo.index === 1)) {
    const recentSteps = steps.slice(-12);
    const stepLines = recentSteps.map((s, idx) => `${idx + 1}. \`${s.summary || s.name}\``);
    elements.push({
      tag: 'collapsible_panel',
      expanded: status === 'running',
      header: {
        title: {
          tag: 'plain_text',
          content: `🛠️ 工具执行轨迹（${steps.length} 步）`,
        },
      },
      border: { color: 'grey', corner_radius: '5px' },
      elements: [
        {
          tag: 'markdown',
          content: stepLines.join('\n'),
        },
      ],
    });
  }

  if (status === 'error' && errorMessage) {
    elements.push({
      tag: 'markdown',
      content: `**错误信息**：\n\`\`\`text\n${errorMessage}\n\`\`\``,
    });
  } else if (content && content.trim()) {
    elements.push({
      tag: 'markdown',
      content: content.trim(),
    });
  } else if (status === 'running') {
    elements.push({
      tag: 'markdown',
      content: '_正在等待 Antigravity 输出首段响应..._',
    });
  } else if (status === 'timeout') {
    elements.push({
      tag: 'markdown',
      content: '_等待超时，可在桌面端查看该会话最新状态，或发送新消息继续。_',
    });
  }

  if (!chunkInfo || chunkInfo.index === chunkInfo.total) {
    elements.push({ tag: 'hr' });
    elements.push(buildQuickActionRow(sessionKey));
  }

  return {
    schema: '2.0',
    config: {
      wide_screen_mode: true,
      update_multi: true,
    },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: headerTitle,
      },
    },
    body: {
      elements,
    },
  };
}

/**
 * 构建工作区项目选择卡片
 * @param {{ projects: Array<{ id: string, name: string, folderPath: string }>, currentProjectId?: string, sessionKey: string }} opts
 */
export function buildProjectPickerCard({ projects = [], currentProjectId = '', sessionKey = '' }) {
  const elements = [];

  if (projects.length === 0) {
    elements.push({
      tag: 'markdown',
      content: '暂未在 `~/.gemini/config/projects/` 发现已注册的工作区项目。请在 Antigravity 桌面端打开任意项目文件夹后再试。',
    });
  } else {
    elements.push({
      tag: 'markdown',
      content: '点击下方按钮切换当前聊天绑定的 Antigravity 工作区（切换后将开启新会话，避免上下文混淆）：',
    });

    for (const proj of projects.slice(0, 15)) {
      const isCurrent = proj.id === currentProjectId;
      elements.push({
        tag: 'column_set',
        flex_mode: 'none',
        columns: [
          {
            tag: 'column',
            width: 'weighted',
            weight: 3,
            elements: [
              {
                tag: 'markdown',
                content: `${isCurrent ? '✅ ' : ''}**${proj.name}**\n\`${proj.folderPath}\``,
              },
            ],
          },
          {
            tag: 'column',
            width: 'auto',
            elements: [
              buildActionButton(isCurrent ? '当前项目' : '切换到此项目', isCurrent ? 'primary' : 'default', {
                action: 'select_project',
                projectId: proj.id,
                projectName: proj.name,
                sessionKey,
              }),
            ],
          },
        ],
      });
    }
  }

  elements.push({ tag: 'hr' });
  elements.push(buildQuickActionRow(sessionKey));

  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: 'wathet',
      title: { tag: 'plain_text', content: '📁 选择 Antigravity 工作区项目' },
    },
    body: { elements },
  };
}

/**
 * 构建会话状态详情卡片
 */
export function buildSessionInfoCard({ session, projects = [], sessionKey = '', defaultModel = 'flash' }) {
  const currentProj = projects.find((p) => p.id === session?.projectId);
  const lines = [
    `- **会话标识**：\`${sessionKey}\``,
    `- **当前绑定项目**：${currentProj ? `**${currentProj.name}** (\`${currentProj.folderPath}\`)` : '未指定（使用默认项目）'}`,
    `- **Antigravity 会话 ID**：${session?.conversationId ? `\`${session.conversationId}\`` : '尚未创建（下条消息自动新建）'}`,
    `- **模型档位**：\`${session?.model || defaultModel}\``,
    `- **可用斜杠命令**：\`/new [标题]\`、\`/projects\`、\`/model <flash|pro|flash_lite>\`、\`/status\`、\`/help\``,
  ];

  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: 'wathet',
      title: { tag: 'plain_text', content: '📊 当前连接与会话状态' },
    },
    body: {
      elements: [
        { tag: 'markdown', content: lines.join('\n') },
        { tag: 'hr' },
        buildQuickActionRow(sessionKey),
      ],
    },
  };
}

/**
 * 构建帮助卡片
 */
export function buildHelpCard({ sessionKey = '' }) {
  const helpText = [
    '直接发送文本消息即可向本地 Antigravity 发起对话（群聊需 `@机器人`）。',
    '',
    '**常用命令**：',
    '- `/new [标题]` — 开启一个全新会话（可选附带标题）',
    '- `/projects`（或 `/project`）— 弹出项目列表卡片并切换工作区',
    '- `/model <flash|pro|flash_lite>` — 切换新会话使用的模型档位',
    '- `/status` — 查看当前绑定的项目与会话 ID',
    '- `/help` — 显示本帮助卡片',
  ].join('\n');

  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: 'wathet',
      title: { tag: 'plain_text', content: '📖 agy-connect 使用指南' },
    },
    body: {
      elements: [
        { tag: 'markdown', content: helpText },
        { tag: 'hr' },
        buildQuickActionRow(sessionKey),
      ],
    },
  };
}
