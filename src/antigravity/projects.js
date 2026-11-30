import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 枚举 ~/.gemini/config/projects/*.json 中的工作区项目（自动过滤内部 sidecar 项目）
 * @param {{ projectsDir?: string }} [options]
 * @returns {Array<{ id: string, name: string, folderUri: string, folderPath: string }>}
 */
export function listProjects(options = {}) {
  const projectsDir = options.projectsDir || path.join(os.homedir(), '.gemini', 'config', 'projects');
  if (!fs.existsSync(projectsDir)) return [];

  const results = [];
  for (const entry of fs.readdirSync(projectsDir)) {
    if (!entry.endsWith('.json')) continue;
    const fullPath = path.join(projectsDir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      if (!data || typeof data !== 'object') continue;
      // 跳过 sidecar 内部虚拟项目（如 swarm/swarm_board）
      if (data.sidecar) continue;

      const resources = data.projectResources?.resources;
      const firstFolderUri = Array.isArray(resources)
        ? resources.find((r) => typeof r?.folderUri === 'string' && r.folderUri.length > 0)?.folderUri
        : null;
      if (!firstFolderUri) continue;

      let folderPath = firstFolderUri;
      if (firstFolderUri.startsWith('file://')) {
        try {
          folderPath = decodeURIComponent(new URL(firstFolderUri).pathname);
        } catch {
          folderPath = firstFolderUri.replace(/^file:\/\//, '');
        }
      }

      results.push({
        id: String(data.id || path.basename(entry, '.json')),
        name: String(data.name || path.basename(folderPath) || data.id),
        folderUri: firstFolderUri,
        folderPath,
      });
    } catch {
      // 忽略损坏的单个项目配置，不影响其他项目加载
    }
  }

  results.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return results;
}
