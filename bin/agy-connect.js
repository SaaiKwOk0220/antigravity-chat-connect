#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { AntigravityClient } from '../src/antigravity/client.js';
import { listProjects } from '../src/antigravity/projects.js';
import { FeishuAdapter } from '../src/channels/feishu/adapter.js';
import { loadConfig, redact, resolvePaths, saveSecrets } from '../src/config.js';
import { Bridge } from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function backupConfigJson(configJsonPath, backupsDir) {
  if (!fs.existsSync(configJsonPath)) return null;
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupsDir, `config.json.${stamp}.bak`);
  fs.copyFileSync(configJsonPath, backupPath);
  return backupPath;
}

function readConfigJson(configJsonPath) {
  if (!fs.existsSync(configJsonPath)) return {};
  const raw = fs.readFileSync(configJsonPath, 'utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function writeConfigJson(configJsonPath, data) {
  fs.mkdirSync(path.dirname(configJsonPath), { recursive: true });
  const tmpPath = `${configJsonPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, configJsonPath);
}

async function promptText(rl, question, defaultValue = '') {
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  const answer = await new Promise((resolve) => rl.question(`${question}${suffix}: `, resolve));
  const trimmed = String(answer || '').trim();
  return trimmed || defaultValue;
}

async function promptSecret(rl, setMuted, question) {
  process.stdout.write(`${question}（输入已隐藏）: `);
  setMuted(true);
  const answer = await new Promise((resolve) => rl.question('', resolve));
  setMuted(false);
  process.stdout.write('\n');
  return String(answer || '').trim();
}

async function runSetup() {
  const paths = resolvePaths();
  const projects = listProjects({ projectsDir: paths.projectsDir });
  let existing = {};
  try {
    existing = loadConfig();
  } catch {
    existing = { feishu: {}, allowedOpenIds: [], defaultProjectId: '', defaultModel: 'flash' };
  }

  console.log('\n🚀 antigravity-chat-connect 安装向导（Antigravity Native Sidecar + 飞书长连接卡片）\n');

  let muted = false;
  const mutableStdout = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: Boolean(process.stdin.isTTY),
  });
  const setMuted = (v) => {
    muted = v;
  };

  try {
    const appId = await promptText(rl, '1. 请输入飞书 App ID', existing.feishu?.appId || '');
    const appSecretInput = await promptSecret(
      rl,
      setMuted,
      existing.feishu?.appSecret
        ? `2. 请输入飞书 App Secret（留空保留现有 ${redact(existing.feishu.appSecret)}）`
        : '2. 请输入飞书 App Secret',
    );
    const appSecret = appSecretInput || existing.feishu?.appSecret || '';
    if (!appId || !appSecret) {
      throw new Error('App ID 与 App Secret 均不能为空。');
    }

    const domain = await promptText(rl, '3. 飞书平台域名（feishu 或 lark）', existing.feishu?.domain || 'feishu');
    const allowRaw = await promptText(
      rl,
      '4. 允许操作的飞书 open_id 白名单（多个用英文逗号分隔，留空不限制）',
      (existing.allowedOpenIds || []).join(','),
    );

    let defaultProjectId = existing.defaultProjectId || '';
    if (projects.length > 0) {
      console.log('\n已发现以下 Antigravity 工作区项目：');
      projects.forEach((p, idx) => {
        console.log(`  [${idx + 1}] ${p.name} (${p.folderPath})`);
      });
      const defaultIdx = Math.max(
        1,
        projects.findIndex((p) => p.id === defaultProjectId) + 1,
      );
      const choice = await promptText(rl, '5. 请选择默认绑定项目序号', String(defaultIdx));
      const picked = projects[Number(choice) - 1] || projects[0];
      defaultProjectId = picked.id;
    } else {
      console.log('\n⚠️ 暂未在 ~/.gemini/config/projects/ 发现项目，后续可在飞书里用 /projects 切换。');
    }

    const defaultModel = await promptText(
      rl,
      '6. 默认模型档位（flash / pro / flash_lite）',
      existing.defaultModel || 'flash',
    );

    const allowedOpenIds = allowRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    saveSecrets(
      {
        feishu: {
          appId,
          appSecret,
          domain: domain.toLowerCase() === 'lark' ? 'lark' : 'feishu',
        },
        allowedOpenIds,
        defaultProjectId,
        defaultModel,
      },
      paths.secretsPath,
    );

    fs.mkdirSync(paths.sidecarRoot, { recursive: true });
    const sidecarManifest = {
      display_name: 'Antigravity Connect (Feishu)',
      description: '通过飞书 WebSocket 长连接与交互卡片远程控制 Antigravity 本地会话',
      command: process.execPath,
      args: [__filename, 'start'],
      restart_policy: 'on-failure',
    };
    fs.writeFileSync(paths.sidecarJsonPath, JSON.stringify(sidecarManifest, null, 2) + '\n', 'utf8');

    const backupPath = backupConfigJson(paths.configJsonPath, paths.backupsDir);
    const configJson = readConfigJson(paths.configJsonPath);
    if (!configJson.sidecars || typeof configJson.sidecars !== 'object') {
      configJson.sidecars = {};
    }
    configJson.sidecars['agy-connect'] = {
      enabled: true,
      ...(defaultProjectId ? { projectId: defaultProjectId } : {}),
    };
    writeConfigJson(paths.configJsonPath, configJson);

    console.log('\n✅ 配置完成！');
    console.log(`- 凭据文件（0600 权限）: ${paths.secretsPath}`);
    console.log(`- Sidecar 定义文件: ${paths.sidecarJsonPath}`);
    if (backupPath) console.log(`- 原配置已备份至: ${backupPath}`);
    console.log(`- 已启用 Sidecar: ${paths.configJsonPath} -> sidecars["agy-connect"]`);
    console.log('\n下一步：');
    console.log('1) 重启 Antigravity 桌面端即可自动无感拉起 agy-connect Sidecar；');
    console.log('2) 也可以运行 `node bin/agy-connect.js doctor` 检查运行状态。');
  } finally {
    rl.close();
  }
}

async function runStart() {
  const config = loadConfig();
  if (!config.feishu.appId || !config.feishu.appSecret) {
    console.error('❌ 未配置飞书 App ID / App Secret。请先在终端运行: node bin/agy-connect.js setup');
    process.exit(1);
  }

  const adapter = new FeishuAdapter({
    appId: config.feishu.appId,
    appSecret: config.feishu.appSecret,
    domain: config.feishu.domain,
    allowedOpenIds: config.allowedOpenIds,
  });

  const bridge = new Bridge({ config, adapter });
  await bridge.start();

  const shutdown = async () => {
    await bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function runDoctor() {
  const paths = resolvePaths();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.log(`❌ 配置读取失败: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  console.log('🩺 agy-connect 环境与配置体检报告\n');
  console.log(`- Node.js 版本: ${process.version}`);

  let sdkOk = false;
  try {
    await import('@larksuiteoapi/node-sdk');
    sdkOk = true;
  } catch {}
  console.log(`- 飞书 SDK (@larksuiteoapi/node-sdk): ${sdkOk ? '✅ 已安装' : '❌ 未安装（请运行 npm install）'}`);

  const agentapiExists = fs.existsSync(paths.agentapiPath);
  console.log(`- agentapi 可执行文件: ${agentapiExists ? `✅ ${paths.agentapiPath}` : `❌ 未找到 (${paths.agentapiPath})`}`);

  const projects = listProjects({ projectsDir: paths.projectsDir });
  console.log(`- 已发现 Antigravity 项目: ${projects.length} 个`);
  for (const p of projects) {
    console.log(`  · ${p.name} [${p.id}] -> ${p.folderPath}`);
  }

  const secretsExists = fs.existsSync(paths.secretsPath);
  console.log(`- 凭据文件 (${paths.secretsPath}): ${secretsExists ? '✅ 已存在' : '⚪ 未配置（运行 setup 生成）'}`);
  console.log(`  · App ID: ${redact(config.feishu.appId)}`);
  console.log(`  · App Secret: ${redact(config.feishu.appSecret)}`);
  console.log(`  · 平台域名: ${config.feishu.domain}`);
  console.log(`  · open_id 白名单: ${config.allowedOpenIds.length > 0 ? `${config.allowedOpenIds.length} 个` : '未限制'}`);

  const sidecarExists = fs.existsSync(paths.sidecarJsonPath);
  let sidecarEnabled = false;
  try {
    const cfg = readConfigJson(paths.configJsonPath);
    sidecarEnabled = Boolean(cfg?.sidecars?.['agy-connect']?.enabled);
  } catch {}
  console.log(`- Sidecar 注册 (${paths.sidecarJsonPath}): ${sidecarExists ? '✅ 已写入' : '⚪ 未注册（运行 setup 注册）'}`);
  console.log(`- Sidecar 启用状态 (config.json): ${sidecarEnabled ? '✅ enabled=true' : '⚪ 未启用'}`);

  const client = new AntigravityClient({ agentapiPath: paths.agentapiPath });
  if (client.isAvailable()) {
    try {
      const res = await client.listConversations({ pageSize: 5, includeArchived: false });
      const count = Array.isArray(res?.conversations) ? res.conversations.length : 0;
      console.log(`- ConversationService 连通性: ✅ 正常（当前返回 ${count} 条活跃会话）`);
    } catch (err) {
      console.log(`- ConversationService 连通性: ❌ 调用失败 (${err.message})`);
    }
  } else {
    console.log('- ConversationService 连通性: ℹ️ 当前不在 Antigravity 环境变量上下文中（正常，Sidecar 启动后会自动注入）');
  }
}

async function runUninstall() {
  const paths = resolvePaths();
  const backupPath = backupConfigJson(paths.configJsonPath, paths.backupsDir);
  if (fs.existsSync(paths.configJsonPath)) {
    const cfg = readConfigJson(paths.configJsonPath);
    if (cfg?.sidecars && 'agy-connect' in cfg.sidecars) {
      delete cfg.sidecars['agy-connect'];
      writeConfigJson(paths.configJsonPath, cfg);
      console.log(`✅ 已从 config.json 移除 sidecars["agy-connect"]`);
    }
  }
  if (fs.existsSync(paths.sidecarRoot)) {
    fs.rmSync(paths.sidecarRoot, { recursive: true, force: true });
    console.log(`✅ 已删除 Sidecar 目录: ${paths.sidecarRoot}`);
  }
  if (backupPath) {
    console.log(`- 原配置已备份至: ${backupPath}`);
  }
  console.log(`- 仓库代码与凭据文件未删除（如需彻底清理凭据，请手动删除 ${paths.secretsPath}）。`);
}

const cmd = (process.argv[2] || 'help').toLowerCase();

if (cmd === 'setup') {
  await runSetup();
} else if (cmd === 'start') {
  await runStart();
} else if (cmd === 'doctor') {
  await runDoctor();
} else if (cmd === 'uninstall') {
  await runUninstall();
} else {
  console.log(`agy-connect — Antigravity 原生 Sidecar 飞书桥接工具

用法:
  node bin/agy-connect.js setup      交互式配置飞书 App 凭据并注册为 Antigravity Sidecar
  node bin/agy-connect.js start      前台启动飞书长连接桥接（Sidecar 自动调用此命令）
  node bin/agy-connect.js doctor     检查 Node、飞书 SDK、agentapi、项目与 Sidecar 状态
  node bin/agy-connect.js uninstall  注销 Sidecar 注册（保留本仓库与凭据文件）`);
}
