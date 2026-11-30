import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 解析 agy-connect 运行所需的目录与配置文件路径
 * @param {Record<string, string | undefined>} [env]
 */
export function resolvePaths(env = process.env) {
  const homeDir = os.homedir();
  const appDataDir = env.ANTIGRAVITY_APP_DATA_DIR || path.join(homeDir, '.gemini', 'antigravity');
  const configDir = path.join(homeDir, '.gemini', 'config');
  const sidecarRoot = path.join(configDir, 'sidecars', 'agy-connect');
  const sidecarBaseDir = path.join(appDataDir, 'sidecar_data', 'agy-connect');
  const dataDir = env.AGY_CONNECT_DATA_DIR || env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || path.join(sidecarBaseDir, 'data');
  const secretsPath = env.AGY_CONNECT_SECRETS_FILE || path.join(sidecarBaseDir, 'secrets.json');
  const projectsDir = path.join(configDir, 'projects');
  const backupsDir = path.join(configDir, '.backups');

  return {
    homeDir,
    appDataDir,
    configDir,
    configJsonPath: path.join(configDir, 'config.json'),
    sidecarRoot,
    sidecarJsonPath: path.join(sidecarRoot, 'sidecar.json'),
    sidecarBaseDir,
    dataDir,
    logsDir: path.join(sidecarBaseDir, 'logs'),
    secretsPath,
    projectsDir,
    backupsDir,
    agentapiPath: env.ANTIGRAVITY_AGENTAPI_EXE || path.join(appDataDir, 'bin', 'agentapi'),
  };
}

/**
 * 对敏感字符串进行脱敏，用于日志与诊断输出
 * @param {string | undefined | null} value
 * @returns {string}
 */
export function redact(value) {
  if (typeof value !== 'string' || value.length === 0) return '<未配置>';
  if (value.length <= 6) return '***';
  return `${value.slice(0, 3)}***${value.slice(-3)}`;
}

/**
 * 读取 secrets.json 文件（若不存在返回空对象）
 * @param {string} secretsPath
 * @returns {Record<string, any>}
 */
export function readSecretsFile(secretsPath) {
  if (!fs.existsSync(secretsPath)) return {};
  const raw = fs.readFileSync(secretsPath, 'utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

/**
 * 持久化保存凭据到 secrets.json 并限制为 0600 权限
 * @param {Record<string, any>} secretsObj
 * @param {string} [secretsPath]
 */
export function saveSecrets(secretsObj, secretsPath = resolvePaths().secretsPath) {
  const dir = path.dirname(secretsPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${secretsPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(secretsObj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, secretsPath);
  fs.chmodSync(secretsPath, 0o600);
}

function parseAllowedOpenIds(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  return String(raw)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePositiveInt(raw, fallback) {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

/**
 * 合并 secrets.json、环境变量与显式覆盖参数，生成完整运行配置
 * @param {Record<string, any>} [overrides]
 * @param {Record<string, string | undefined>} [env]
 */
export function loadConfig(overrides = {}, env = process.env) {
  const paths = resolvePaths(env);
  const secretsPath = overrides.secretsPath || paths.secretsPath;
  let stored = {};
  try {
    stored = readSecretsFile(secretsPath);
  } catch (err) {
    throw new Error(`读取凭据文件失败 (${secretsPath}): ${err.message}`);
  }

  const feishuStored = stored.feishu || {};
  const feishuOverride = overrides.feishu || {};

  const appId = feishuOverride.appId ?? env.FEISHU_APP_ID ?? feishuStored.appId ?? stored.appId ?? '';
  const appSecret = feishuOverride.appSecret ?? env.FEISHU_APP_SECRET ?? feishuStored.appSecret ?? stored.appSecret ?? '';
  const domain = String(feishuOverride.domain ?? env.FEISHU_DOMAIN ?? feishuStored.domain ?? 'feishu').toLowerCase();

  const allowedOpenIds = parseAllowedOpenIds(
    overrides.allowedOpenIds ?? env.AGY_CONNECT_ALLOWED_OPEN_IDS ?? stored.allowedOpenIds,
  );

  const defaultProjectId =
    overrides.defaultProjectId ?? env.AGY_CONNECT_DEFAULT_PROJECT_ID ?? stored.defaultProjectId ?? '';
  const defaultModel =
    overrides.defaultModel ?? env.AGY_CONNECT_DEFAULT_MODEL ?? stored.defaultModel ?? 'flash';

  const pollIntervalMs = parsePositiveInt(
    overrides.pollIntervalMs ?? env.AGY_CONNECT_POLL_INTERVAL_MS ?? stored.pollIntervalMs,
    800,
  );
  const cardPatchThrottleMs = parsePositiveInt(
    overrides.cardPatchThrottleMs ?? env.AGY_CONNECT_CARD_THROTTLE_MS ?? stored.cardPatchThrottleMs,
    900,
  );
  const turnTimeoutMs = parsePositiveInt(
    overrides.turnTimeoutMs ?? env.AGY_CONNECT_TURN_TIMEOUT_MS ?? stored.turnTimeoutMs,
    600_000,
  );

  return {
    paths: { ...paths, secretsPath },
    feishu: {
      appId: String(appId).trim(),
      appSecret: String(appSecret).trim(),
      domain: domain === 'lark' ? 'lark' : 'feishu',
    },
    allowedOpenIds,
    defaultProjectId: String(defaultProjectId).trim(),
    defaultModel: String(defaultModel).trim() || 'flash',
    pollIntervalMs,
    cardPatchThrottleMs,
    turnTimeoutMs,
  };
}
