import { promises as fs } from 'node:fs';
import path from 'node:path';
import { atomicWrite, readTextIfExists } from './fsutil';

export const SESSION_FORMAT = 'aige.session/1';

export interface SessionInfo {
  format: typeof SESSION_FORMAT;
  pid: number;
  port: number;
  token: string;
  /** 编辑器地址（带一次性 token） */
  url: string;
  project: string;
  engineVersion: string;
  startedAt: string;
}

export const maintenancePath = (root:string) => path.join(path.dirname(root), '.'+path.basename(root)+'.shanque-maintenance');

export function sessionPath(projectRoot: string): string {
  return path.join(projectRoot, '.aige', 'session.json');
}

export async function readSession(projectRoot: string): Promise<SessionInfo | null> {
  const text = await readTextIfExists(sessionPath(projectRoot));
  if (!text) return null;
  try {
    const s = JSON.parse(text) as SessionInfo;
    return s.format === SESSION_FORMAT ? s : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** 会话是否真的可用：进程存活且健康检查通过。 */
export async function probeSession(s: SessionInfo, timeoutMs = 1500): Promise<boolean> {
  if (!pidAlive(s.pid)) return false;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch('http://127.0.0.1:' + s.port + '/api/health', { headers: { 'x-aige-token': s.token }, signal: ctl.signal });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

export async function writeSession(projectRoot: string, s: SessionInfo): Promise<void> {
  await atomicWrite(sessionPath(projectRoot), JSON.stringify(s, null, 2) + '\n');
}

export async function removeSession(projectRoot: string, pid: number): Promise<void> {
  const s = await readSession(projectRoot);
  if (s && s.pid === pid) await fs.rm(sessionPath(projectRoot), { force: true });
}
