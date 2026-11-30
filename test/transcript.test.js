import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getCurrentMaxStepIndex,
  getTranscriptPaths,
  readTurnProgress,
  waitForTurnCompletion,
} from '../src/antigravity/transcript.js';

function makeTempAppData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-connect-tx-'));
}

test('readTurnProgress reads incremental steps, ignores incomplete line, and resolves truncated_fields', () => {
  const appDataDir = makeTempAppData();
  const convId = 'conv-123';
  const { compactPath, fullPath } = getTranscriptPaths(convId, appDataDir);
  fs.mkdirSync(path.dirname(compactPath), { recursive: true });

  const compactLines = [
    JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'old turn', model: 'flash' }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      tool_calls: [{ name: 'read_file', arguments: { Path: '/tmp/foo.js' } }],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      content: 'truncated preview...',
      truncated_fields: ['content'],
      input_tokens: 100,
      output_tokens: 50,
    }),
    '{"step_index": 3, "partial_line_still_writing',
  ];
  fs.writeFileSync(compactPath, compactLines.join('\n'), 'utf8');

  const fullLines = [
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', content: '完整不截断的最终 Markdown 回复' }),
  ];
  fs.writeFileSync(fullPath, fullLines.join('\n'), 'utf8');

  assert.equal(getCurrentMaxStepIndex(convId, { appDataDir }), 2);

  const progress = readTurnProgress(convId, 0, { appDataDir });
  assert.equal(progress.stepCount, 2);
  assert.equal(progress.lastStepIndex, 2);
  assert.equal(progress.toolCalls.length, 1);
  assert.equal(progress.toolCalls[0].summary, 'read_file: /tmp/foo.js');
  assert.equal(progress.latestContent, '完整不截断的最终 Markdown 回复');
  assert.equal(progress.usage.inputTokens, 100);
  assert.equal(progress.usage.outputTokens, 50);

  fs.rmSync(appDataDir, { recursive: true, force: true });
});

test('waitForTurnCompletion polls until RUN_STATE_IDLE and returns flushed transcript', async () => {
  const appDataDir = makeTempAppData();
  const convId = 'conv-poll';
  const { compactPath } = getTranscriptPaths(convId, appDataDir);
  fs.mkdirSync(path.dirname(compactPath), { recursive: true });

  let pollCount = 0;
  const mockClient = {
    async getConversation() {
      pollCount += 1;
      if (pollCount === 1) {
        fs.writeFileSync(
          compactPath,
          JSON.stringify({
            step_index: 0,
            type: 'PLANNER_RESPONSE',
            model: 'flash',
            tool_calls: [{ name: 'run_command', arguments: { CommandLine: 'npm test' } }],
          }) + '\n',
        );
        return { state: { runState: 'RUN_STATE_RUNNING' } };
      }
      fs.appendFileSync(
        compactPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          model: 'flash',
          content: '测试已全部通过。',
        }) + '\n',
      );
      return { state: { runState: 'RUN_STATE_IDLE' } };
    },
  };

  const progressUpdates = [];
  const res = await waitForTurnCompletion(mockClient, convId, -1, {
    appDataDir,
    pollIntervalMs: 20,
    timeoutMs: 3000,
    onProgress: (p) => progressUpdates.push(p),
  });

  assert.equal(res.status, 'done');
  assert.equal(res.latestContent, '测试已全部通过。');
  assert.equal(res.toolCalls.length, 1);
  assert.ok(progressUpdates.length >= 1);

  fs.rmSync(appDataDir, { recursive: true, force: true });
});
