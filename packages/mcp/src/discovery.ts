import path from 'node:path';
import { pidAlive, probeSession, readRecentProjects, readSession } from '@aige/editor-core';
import { CoreClient } from './core-client';

export interface ProjectCandidate {
  path: string;
  name: string;
  running: boolean | null;
  editors: number | null;
}

// 只探测启动器最近项目，不用 ensureCore，避免唤醒已停止的工程。
export async function discoverProjects(root?: string): Promise<ProjectCandidate[]> {
  const recent = readRecentProjects().filter(r => {
    if (!root) return true;
    const rel = path.relative(root, r.path);
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  });
  return Promise.all(recent.map(async r => {
    const item: ProjectCandidate = { path: r.path, name: r.name, running: null, editors: null };
    let client: CoreClient | undefined;
    try {
      const s = await readSession(r.path);
      if (!s || !Number.isInteger(s.pid) || s.pid <= 0 || !pidAlive(s.pid)) {
        item.running = false;
        item.editors = 0;
      } else if (Number.isInteger(s.port) && s.port > 0 && s.port <= 65535 && await probeSession(s, 1000)) {
        client = await CoreClient.connect(s, 1500);
        const info = await client.call('core.info', {}, 1500);
        if (info.pid === s.pid && path.relative(r.path, info.project) === '' &&
            Number.isInteger(info.editors) && info.editors >= 0) {
          item.running = true;
          item.editors = info.editors;
        }
      }
    } catch {
      // 探测失败时保留未知状态，避免误判另一个工程为唯一候选。
    } finally { client?.close(); }
    return item;
  }));
}

export function uniqueEditor(projects: ProjectCandidate[]): string | undefined {
  if (projects.some(p => p.editors === null)) return;
  const active = projects.filter(p => p.running && p.editors);
  return active.length === 1 ? active[0]!.path : undefined;
}
