import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listProjects } from '../src/antigravity/projects.js';
import { loadConfig, redact, saveSecrets } from '../src/config.js';
import { SessionStore } from '../src/store.js';

test('SessionStore persists conversation bindings and resets on project switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-connect-store-'));
  const store = new SessionStore(dir);

  store.set('feishu:p2p:oc_1', {
    conversationId: 'conv-abc',
    projectId: 'proj-1',
    projectName: 'Project One',
    model: 'flash',
  });

  assert.equal(store.get('feishu:p2p:oc_1').conversationId, 'conv-abc');

  // 切换到新项目时应自动清空旧 conversationId
  const switched = store.setProject('feishu:p2p:oc_1', 'proj-2', 'Project Two');
  assert.equal(switched.projectId, 'proj-2');
  assert.equal(switched.conversationId, null);

  // 重新实例化验证落盘持久化
  const reloaded = new SessionStore(dir);
  assert.equal(reloaded.get('feishu:p2p:oc_1').projectName, 'Project Two');
  assert.equal(reloaded.get('feishu:p2p:oc_1').conversationId, null);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('listProjects excludes sidecar virtual projects and extracts folderPath', () => {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-connect-proj-'));
  fs.writeFileSync(
    path.join(projectsDir, 'a.json'),
    JSON.stringify({
      id: 'id-a',
      name: 'Alpha',
      projectResources: { resources: [{ folderUri: 'file:///tmp/Alpha%20App' }] },
    }),
  );
  fs.writeFileSync(
    path.join(projectsDir, 'sidecar.json'),
    JSON.stringify({
      id: 'id-s',
      name: 'swarm/swarm_board',
      sidecar: { sidecarId: 'swarm/swarm_board' },
    }),
  );

  const list = listProjects({ projectsDir });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'id-a');
  assert.equal(list[0].folderPath, '/tmp/Alpha App');

  fs.rmSync(projectsDir, { recursive: true, force: true });
});

test('saveSecrets writes 0600 file and loadConfig merges overrides safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-connect-cfg-'));
  const secretsPath = path.join(dir, 'secrets.json');
  saveSecrets(
    {
      feishu: { appId: 'cli_test_123456', appSecret: 'sec_very_secret_value', domain: 'feishu' },
      allowedOpenIds: ['ou_1', 'ou_2'],
    },
    secretsPath,
  );

  const mode = fs.statSync(secretsPath).mode & 0o777;
  assert.equal(mode, 0o600);

  const cfg = loadConfig({ secretsPath }, {});
  assert.equal(cfg.feishu.appId, 'cli_test_123456');
  assert.equal(cfg.allowedOpenIds.length, 2);
  assert.equal(redact(cfg.feishu.appSecret), 'sec***lue');

  fs.rmSync(dir, { recursive: true, force: true });
});
