import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildProjectPickerCard,
  buildStatusCard,
  splitMarkdownChunks,
} from '../src/channels/feishu/cards.js';
import { extractFeishuText } from '../src/channels/feishu/adapter.js';

test('buildStatusCard generates valid Card JSON 2.0 across states', () => {
  const runningCard = buildStatusCard({
    status: 'running',
    projectName: 'Anti-gravity',
    model: 'flash',
    promptPreview: '请帮我检查构建状态',
    steps: [{ name: 'run_command', summary: 'run_command: npm test' }],
    elapsedSec: 3,
    conversationId: 'c8bb606c-6817-4f78-abce-f074695a5c95',
    sessionKey: 'feishu:p2p:oc_123',
  });

  assert.equal(runningCard.schema, '2.0');
  assert.equal(runningCard.header.template, 'blue');
  assert.ok(runningCard.body.elements.some((el) => el.tag === 'collapsible_panel' && el.expanded === true));
  const actionRow = runningCard.body.elements.find((el) => el.tag === 'column_set');
  assert.ok(actionRow);
  assert.equal(actionRow.columns.length, 3);

  const doneCard = buildStatusCard({
    status: 'done',
    projectName: 'Anti-gravity',
    model: 'pro',
    content: '全部测试通过！',
    steps: [{ name: 'run_command', summary: 'run_command: npm test' }],
    sessionKey: 'feishu:p2p:oc_123',
  });
  assert.equal(doneCard.header.template, 'green');
  assert.ok(doneCard.body.elements.some((el) => el.tag === 'collapsible_panel' && el.expanded === false));

  const errCard = buildStatusCard({
    status: 'error',
    errorMessage: 'Connection refused',
    sessionKey: 'feishu:p2p:oc_123',
  });
  assert.equal(errCard.header.template, 'red');
  assert.ok(errCard.body.elements.some((el) => el.tag === 'markdown' && el.content.includes('Connection refused')));
});

test('splitMarkdownChunks preserves fenced code blocks across splits', () => {
  const codeBody = Array.from({ length: 120 }, (_, i) => `const line_${i} = "value_${i}";`).join('\n');
  const doc = `说明段落\n\n\`\`\`js\n${codeBody}\n\`\`\`\n\n结尾总结`;
  const chunks = splitMarkdownChunks(doc, 600);

  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    const fences = chunk.match(/```/g) || [];
    assert.equal(fences.length % 2, 0, 'each split chunk must have balanced code fences');
  }
});

test('buildProjectPickerCard marks current project and encodes callback payload', () => {
  const card = buildProjectPickerCard({
    projects: [
      { id: 'p1', name: 'Anti-gravity', folderPath: '/tmp/ag' },
      { id: 'p2', name: 'jarvis-mac-agent', folderPath: '/tmp/jarvis' },
    ],
    currentProjectId: 'p1',
    sessionKey: 'feishu:group:oc_999',
  });

  assert.equal(card.schema, '2.0');
  const rows = card.body.elements.filter((e) => e.tag === 'column_set' && e.columns.length === 2);
  assert.equal(rows.length, 2);
  const firstBtn = rows[0].columns[1].elements[0];
  assert.equal(firstBtn.type, 'primary');
  assert.equal(firstBtn.behaviors[0].value.action, 'select_project');
  assert.equal(firstBtn.behaviors[0].value.projectId, 'p1');
});

test('extractFeishuText strips @_user mentions cleanly', () => {
  const text = extractFeishuText(
    JSON.stringify({ text: '@_user_1   /projects   帮我看下进度 @_user_2' }),
    [{ key: '@_user_1', name: 'AgyBot' }],
  );
  assert.equal(text, '/projects 帮我看下进度');
});
