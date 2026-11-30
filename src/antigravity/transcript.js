import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 获取指定会话的 transcript 日志路径
 * @param {string} conversationId
 * @param {string} [appDataDir]
 */
export function getTranscriptPaths(conversationId, appDataDir = path.join(os.homedir(), '.gemini', 'antigravity')) {
  const logsDir = path.join(appDataDir, 'brain', conversationId, '.system_generated', 'logs');
  return {
    compactPath: path.join(logsDir, 'transcript.jsonl'),
    fullPath: path.join(logsDir, 'transcript_full.jsonl'),
  };
}

/**
 * 安全解析 JSONL 文件，忽略正在写入中的末尾半行或空行
 * @param {string} filePath
 * @returns {Array<Record<string, any>>}
 */
export function readJsonlSafe(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') entries.push(obj);
    } catch {
      // 忽略尚未写完的尾行，下一次轮询会重新读取完整行
    }
  }
  return entries;
}

/**
 * 获取当前会话已记录的最大 step_index（不存在日志时返回 -1）
 * @param {string} conversationId
 * @param {{ appDataDir?: string }} [options]
 */
export function getCurrentMaxStepIndex(conversationId, options = {}) {
  const { compactPath } = getTranscriptPaths(conversationId, options.appDataDir);
  const entries = readJsonlSafe(compactPath);
  let maxStep = -1;
  for (const entry of entries) {
    if (typeof entry.step_index === 'number' && entry.step_index > maxStep) {
      maxStep = entry.step_index;
    }
  }
  return maxStep;
}

/**
 * 当 compact transcript 中的字段被截断时，从 transcript_full.jsonl 回读完整内容
 * @param {string} fullPath
 * @param {number} stepIndex
 * @param {string} fieldName
 */
export function readFullStepField(fullPath, stepIndex, fieldName) {
  const entries = readJsonlSafe(fullPath);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.step_index === stepIndex && typeof entry[fieldName] === 'string') {
      return entry[fieldName];
    }
  }
  return null;
}

function summarizeToolCall(tc) {
  const name = String(tc?.name || tc?.tool_name || 'tool');
  const args = tc?.arguments || tc?.args || {};
  let hint = '';
  if (typeof args === 'object' && args !== null) {
    const rawHint =
      args.Path ||
      args.path ||
      args.CommandLine ||
      args.command ||
      args.query ||
      args.Description ||
      args.toolSummary ||
      '';
    if (rawHint) {
      hint = String(rawHint).replace(/\s+/g, ' ').trim();
      if (hint.length > 60) hint = `${hint.slice(0, 57)}...`;
    }
  }
  return { name, summary: hint ? `${name}: ${hint}` : name };
}

/**
 * 提取某轮对话（step_index > afterStepIndex）的增量执行进展与最新回复正文
 * @param {string} conversationId
 * @param {number} afterStepIndex
 * @param {{ appDataDir?: string }} [options]
 */
export function readTurnProgress(conversationId, afterStepIndex = -1, options = {}) {
  const { compactPath, fullPath } = getTranscriptPaths(conversationId, options.appDataDir);
  const entries = readJsonlSafe(compactPath).filter(
    (entry) => typeof entry.step_index === 'number' && entry.step_index > afterStepIndex,
  );

  const toolCalls = [];
  let latestContent = '';
  let latestModel = '';
  let latestThinking = '';
  let lastStepIndex = afterStepIndex;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const entry of entries) {
    if (entry.step_index > lastStepIndex) lastStepIndex = entry.step_index;
    if (entry.model) latestModel = String(entry.model);
    if (typeof entry.input_tokens === 'number') totalInputTokens += entry.input_tokens;
    if (typeof entry.output_tokens === 'number') totalOutputTokens += entry.output_tokens;

    if (entry.type === 'PLANNER_RESPONSE') {
      if (Array.isArray(entry.tool_calls)) {
        for (const tc of entry.tool_calls) {
          toolCalls.push(summarizeToolCall(tc));
        }
      }
      if (typeof entry.thinking === 'string' && entry.thinking.trim()) {
        latestThinking = entry.thinking.trim();
      }
      if (typeof entry.content === 'string' && entry.content.trim()) {
        let content = entry.content;
        if (Array.isArray(entry.truncated_fields) && entry.truncated_fields.includes('content')) {
          const fullContent = readFullStepField(fullPath, entry.step_index, 'content');
          if (fullContent) content = fullContent;
        }
        latestContent = content;
      }
    }
  }

  return {
    stepCount: entries.length,
    lastStepIndex,
    toolCalls,
    latestContent,
    latestModel,
    latestThinking,
    usage: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询会话运行状态与 transcript 增量进展，直到本轮完成或超时
 * @param {import('./client.js').AntigravityClient} client
 * @param {string} conversationId
 * @param {number} afterStepIndex
 * @param {{ appDataDir?: string, pollIntervalMs?: number, timeoutMs?: number, onProgress?: (p: any) => Promise<void> | void }} [options]
 */
export async function waitForTurnCompletion(client, conversationId, afterStepIndex = -1, options = {}) {
  const pollIntervalMs = options.pollIntervalMs || 800;
  const timeoutMs = options.timeoutMs || 600_000;
  const startTime = Date.now();

  let sawRunning = false;
  let idleWithContentSince = null;
  let lastDigest = '';
  let lastProgress = readTurnProgress(conversationId, afterStepIndex, { appDataDir: options.appDataDir });

  while (Date.now() - startTime < timeoutMs) {
    let runState = 'RUN_STATE_RUNNING';
    try {
      const conv = await client.getConversation(conversationId);
      runState = conv?.state?.runState || conv?.conversation?.state?.runState || 'RUN_STATE_RUNNING';
    } catch {
      // 单次状态查询波动不立即中断轮询，继续依赖下次重试与 transcript
    }

    const progress = readTurnProgress(conversationId, afterStepIndex, { appDataDir: options.appDataDir });
    lastProgress = progress;

    if (runState === 'RUN_STATE_RUNNING' || progress.stepCount > 0) {
      sawRunning = true;
    }

    const elapsedSec = Math.max(0, Math.round((Date.now() - startTime) / 1000));
    const digest = `${runState}|${progress.lastStepIndex}|${progress.toolCalls.length}|${progress.latestContent.length}`;
    if (options.onProgress && digest !== lastDigest) {
      lastDigest = digest;
      await options.onProgress({
        ...progress,
        runState,
        elapsedSec,
      });
    }

    if (runState === 'RUN_STATE_IDLE') {
      if (sawRunning) {
        // 等待短暂 flush，确保 transcript_full.jsonl 与最后一行已落盘
        await sleep(250);
        const flushed = readTurnProgress(conversationId, afterStepIndex, { appDataDir: options.appDataDir });
        return {
          status: 'done',
          runState,
          elapsedSec: Math.max(0, Math.round((Date.now() - startTime) / 1000)),
          ...flushed,
        };
      }
      if (progress.latestContent) {
        if (!idleWithContentSince) idleWithContentSince = Date.now();
        if (Date.now() - idleWithContentSince >= 5000) {
          return {
            status: 'done',
            runState,
            elapsedSec,
            ...progress,
          };
        }
      }
    } else {
      idleWithContentSince = null;
    }

    await sleep(pollIntervalMs);
  }

  return {
    status: 'timeout',
    runState: 'RUN_STATE_RUNNING',
    elapsedSec: Math.max(0, Math.round((Date.now() - startTime) / 1000)),
    ...lastProgress,
  };
}
