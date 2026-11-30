# antigravity-chat-connect

> 通过 **Antigravity 原生 Sidecar + 飞书长连接 + Card JSON 2.0**，让你在飞书（以及后续扩展的聊天应用）里无感遥控本机 Antigravity —— **无需额外大模型 API Key、无需公网 IP、无需在飞书后台配置卡片模板**。

---

## 为什么选择这种方式？

| 对比维度 | 传统第三方桥接 | `antigravity-chat-connect`（原生 Sidecar） |
| :--- | :--- | :--- |
| **模型与费用** | 需要再配一个中间模型与 API Key | **零额外模型费用**，直连本机 Antigravity 真实会话并复用已有额度 |
| **网络要求** | 常需公网服务器或内网穿透 | 使用飞书 **WebSocket 长连接**，开机有网就能用 |
| **卡片维护** | 需在飞书后台拖卡片模板、配 `template_id` | **Card JSON 2.0 代码直出**，原地 `PATCH` 刷新进度，零后台卡片模板配置 |
| **后台驻留** | 需自己维护终端进程 | 注册为 **Antigravity 原生 Sidecar**，随 Antigravity 启动自动拉起、异常自动重启 |
| **会话一致性** | 聊天窗口与本地 IDE 割裂 | 飞书与 Antigravity 桌面端看到的是**同一条真实会话** |

---

## 整体架构

```text
+-------------------+       WebSocket 长连接        +-----------------------------+
|  飞书 / Lark 端   | <===========================> |     ChannelAdapter 抽象层   |
|  (私聊 / 群 @bot) |     Card JSON 2.0 实时刷新    |   (src/channels/feishu/...)   |
+-------------------+                               +--------------+--------------+
                                                                   |
                                                                   v
+-----------------------------+     ConversationService     +------+----------------------+
|   本地 Antigravity 运行时   | <-------------------------> |       Bridge 主控调度       |
|  - 真实会话 & 工作区项目    |     agentapi + transcript   |  - 会话排队 / 斜杠命令      |
|  - 模型与工具执行引擎       |                             |  - 卡片节流更新 / 分片续发  |
+-----------------------------+                             +-----------------------------+
```

- 渠道层抽象位于 [src/channels/base.js](src/channels/base.js)，方便社区协作者继续扩展企业微信、钉钉、Telegram、Slack 等适配器。

---

## 快速开始

### 1. 克隆并安装依赖

要求 **Node.js >= 22.0.0**（推荐 Node 22/24/26），仅依赖飞书官方 SDK `@larksuiteoapi/node-sdk`：

```bash
git clone https://github.com/SaaiKwOk0220/antigravity-chat-connect.git
cd antigravity-chat-connect
npm install
```

### 2. 配置飞书开放平台自建应用

前往 [飞书开放平台](https://open.feishu.cn/app)（国际版 Lark 前往 [Lark Developer Console](https://open.larksuite.com/app)）创建企业自建应用，并完成以下配置：

1. **开启机器人能力**：左侧 **「添加应用能力」** → 添加 **「机器人」**。
2. **获取凭据**：在 **「凭证与基础信息」** 页面获取 `App ID` 与 `App Secret`。
3. **开通权限**：在 **「权限管理」** 中搜索并开通以下 5 个权限：
   - `im:message`（获取与发送单聊、群组消息）
   - `im:message:send_as_bot`（以应用身份发消息）
   - `im:message.p2p_msg:readonly`（读取发给机器人的单聊消息）
   - `im:message.group_at_msg:readonly`（接收群聊中 `@机器人` 的消息）
   - `im:message:update`（更新已发送卡片消息，用于实时刷新执行状态）
4. **配置长连接事件与回调**：在 **「事件与回调」** 中：
   - **事件配置**：订阅方式选择 **「使用长连接接收事件」**，添加事件 **`im.message.receive_v1`**（接收消息 v2.0）。
   - **回调配置**：订阅方式选择 **「使用长连接接收回调」**，添加回调 **`card.action.trigger`**（卡片回传交互）。
   > 提示：若网页保存长连接时提示“未检测到长连接”，可先完成第 3 步 `setup` 后临时执行 `npm start` 保持数秒连接，待网页保存成功并发布版本后再 `Ctrl+C` 退出，由 Sidecar 接管即可。
5. **发布应用**：在 **「版本管理与发布」** 中创建版本并申请线上发布（自用范围一般可立即生效）。

### 3. 运行交互式配置向导

```bash
node bin/agy-connect.js setup
```

按提示输入飞书 `App ID`、`App Secret`（终端内自动隐藏输入）、可选 `open_id` 白名单、默认绑定项目与默认模型档位。向导会自动：
1. 将凭据以 `0600` 权限保存到仓库外部的 `~/.gemini/antigravity/sidecar_data/agy-connect/secrets.json`；
2. 写入 Antigravity Sidecar 清单 `~/.gemini/config/sidecars/agy-connect/sidecar.json`；
3. 自动备份 `~/.gemini/config/config.json` 并启用 `agy-connect` Sidecar。

### 4. 重启 Antigravity

完全重启一次 Antigravity 桌面客户端后，`agy-connect` 会自动作为后台 Sidecar 无感启动。在飞书私聊机器人或在群里 `@机器人` 发送问题即可使用。

---

## 飞书常用命令与交互卡片

直接发送文本消息即可向当前绑定的 Antigravity 项目提问（群聊需 `@机器人`），卡片内置状态顶栏、可折叠工具执行轨迹与底部快捷按钮：

- `/new [标题]` — 清空当前会话绑定，下一条消息在 Antigravity 中新建会话
- `/projects`（或 `/project`）— 弹出项目列表卡片，点击按钮一键切换工作区
- `/model <flash|pro|flash_lite>` — 切换后续新建会话使用的模型档位
- `/status` — 查看当前会话标识、绑定项目与 Antigravity 会话 ID
- `/help` — 显示帮助卡片

---

## 诊断、测试与卸载

```bash
# 运行完整环境与配置体检（自动脱敏凭据）
node bin/agy-connect.js doctor

# 运行单元测试
npm test

# 注销 Sidecar 注册（保留本仓库与本地凭据文件）
node bin/agy-connect.js uninstall
```

Sidecar 运行日志位于：
`~/.gemini/antigravity/sidecar_data/agy-connect/logs/`

---

## 安全与隐私说明

- **严禁提交凭据**：`App ID`、`App Secret` 与本地运行状态全部保存在用户目录 `~/.gemini/antigravity/sidecar_data/agy-connect/`（权限 `0600`），[`.gitignore`](.gitignore) 已忽略 `.env*`、`secrets.json` 与日志，任何情况下都不要把真实凭据写入仓库。
- **群聊权限控制**：若将机器人拉入多人工作群，强烈建议在 `setup` 时配置 `allowedOpenIds`（仅允许指定的飞书 `open_id` 触发本机操作）。

---

## 参与贡献（Roadmap）

欢迎提交 Issue 与 Pull Request 一起完善生态：

- **扩展新聊天渠道**：继承 [src/channels/base.js](src/channels/base.js) 中的 `ChannelAdapter`，实现 `start()`、`stop()`、`replyCard()`、`sendCard()`、`updateCard()` 并在收到消息/交互回调时调用 `this.messageHandler(...)` 与 `this.cardActionHandler(...)`，即可接入企业微信、钉钉、Telegram、Slack 等平台。
- **提交 PR 前请确认**：
  1. 已运行 `npm test` 全部通过；
  2. 新增配置或敏感字段不得包含真实 Token、个人路径或硬编码密钥。

## License

[MIT](LICENSE)
