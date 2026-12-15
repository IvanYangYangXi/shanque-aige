// 启动器的共享配置（docs/02 第 2.1 节）：Core、MCP、命令行、桌面版都读同一份。
// - ~/.aige/launcher.json：启动器端口、token（编辑器页面经 Core 拿到，用来调用启动器）、Core 空闲退出秒数；
// - ~/.aige/recent-projects.json：最近项目（和桌面版起始页共用一份）；
// - <项目>/.aige/last-exit.json：Core 最近一次正常退出的原因（idle / stopped / restart / shutdown），崩溃或被结束时没有。
// 用户目录可以用 AIGE_USER_DIR 改（自动化测试用），端口和空闲退出秒数可以用 AIGE_LAUNCHER_PORT、AIGE_IDLE_EXIT_SEC 覆盖。
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Engine versions may be identical across independent development checkouts.
export function engineFingerprint(uiDir:string):string | undefined {
  try {
    const hash=createHash('sha256');
    for(const file of [path.resolve(uiDir,'../../cli/dist/aige.mjs'),path.join(uiDir,'editor.js')])
      hash.update(readFileSync(file));
    return hash.digest('hex');
  } catch { return undefined; }
}

export const LAUNCHER_DEFAULT_PORT = 7210;
export const DEFAULT_IDLE_EXIT_SEC = 900;
export const LAUNCHER_NAME = 'aige-launcher';

export interface LauncherConfig {
  /** 启动器 HTTP 端口（只监听 127.0.0.1） */
  port: number;
  /** 调用启动器 /api/*（除 /api/ping）要带的 token：请求头 x-aige-launcher-token */
  token: string;
  /** MCP / 启动器拉起的 Core 没有任何客户端（编辑器页面、MCP）连着多少秒后退出；0 表示不退出 */
  idleExitSec: number;
}

export interface RecentProject { path: string; name: string; openedAt: string }

export type CoreExitReason = 'idle' | 'stopped' | 'restart' | 'shutdown';
export interface LastExit { reason: CoreExitReason; at: string; pid: number }

/** 用户级目录：AIGE_USER_DIR，默认 ~/.aige（和桌面版一致） */
export function aigeUserDir(): string {
  return process.env.AIGE_USER_DIR ? path.resolve(process.env.AIGE_USER_DIR) : path.join(os.homedir(), '.aige');
}

export const launcherConfigPath = () => path.join(aigeUserDir(), 'launcher.json');
export const recentProjectsPath = () => path.join(aigeUserDir(), 'recent-projects.json');

function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

const envInt = (name: string): number | undefined => {
  const v = process.env[name];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/**
 * 读启动器配置；文件不存在时生成（token 随机）。几个进程同时生成时用独占创建，后到的读先到的那份。
 * 环境变量 AIGE_LAUNCHER_PORT / AIGE_IDLE_EXIT_SEC 优先于文件。
 */
export function loadLauncherConfig(): LauncherConfig {
  const file = launcherConfigPath();
  let saved: Partial<LauncherConfig> = {};
  try { saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<LauncherConfig>; } catch { /* 没有或损坏 */ }
  if (typeof saved.token !== 'string' || saved.token.length < 16) {
    const fresh = { port: LAUNCHER_DEFAULT_PORT, idleExitSec: DEFAULT_IDLE_EXIT_SEC, ...saved, token: randomBytes(16).toString('hex') };
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      if (existsSync(file)) writeAtomic(file, JSON.stringify(fresh, null, 2) + '\n'); // 损坏：覆盖
      else writeFileSync(file, JSON.stringify(fresh, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      saved = fresh;
    } catch {
      try { saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<LauncherConfig>; } catch { saved = fresh; }
    }
  }
  const port = envInt('AIGE_LAUNCHER_PORT') ?? (Number.isInteger(saved.port) && saved.port! > 0 && saved.port! < 65536 ? saved.port! : LAUNCHER_DEFAULT_PORT);
  const idleExitSec = envInt('AIGE_IDLE_EXIT_SEC') ?? (Number.isInteger(saved.idleExitSec) && saved.idleExitSec! >= 0 ? saved.idleExitSec! : DEFAULT_IDLE_EXIT_SEC);
  return { port, token: saved.token!, idleExitSec };
}

/** 启动器页面地址；带 project 时页面把这个项目放在最上面 */
export function launcherUrl(port: number, project?: string): string {
  return 'http://127.0.0.1:' + port + '/' + (project ? '?project=' + encodeURIComponent(path.resolve(project)) : '');
}

/** 是否是本机来源（启动器 CORS 和 Origin 校验用）：http://127.0.0.1[:端口]、http://localhost[:端口] */
export function isLocalOrigin(origin: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(origin);
}

export function readRecentProjects(): RecentProject[] {
  try {
    const list = JSON.parse(readFileSync(recentProjectsPath(), 'utf8')) as RecentProject[];
    return Array.isArray(list) ? list.filter((r) => r && typeof r.path === 'string' && existsSync(path.join(r.path, 'project.json'))) : [];
  } catch { return []; }
}

/** 项目显示名：project.json 的 displayName，没有就用 name 或目录名 */
export function projectDisplayName(dir: string): string {
  try {
    const pj = JSON.parse(readFileSync(path.join(dir, 'project.json'), 'utf8')) as { displayName?: string; name?: string };
    return pj.displayName || pj.name || path.basename(dir);
  } catch { return path.basename(dir); }
}

/** 登记最近项目（最多 20 个，最新的在前）。写失败不抛错（只是少一条记录）。 */
export function addRecentProject(dir: string, name?: string): RecentProject[] {
  const abs = path.resolve(dir);
  const key = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const list = [{ path: abs, name: name ?? projectDisplayName(abs), openedAt: new Date().toISOString() }, ...readRecentProjects().filter((r) => key(r.path) !== key(abs))].slice(0, 20);
  try { writeAtomic(recentProjectsPath(), JSON.stringify(list, null, 2) + '\n'); } catch { /* 只读的用户目录 */ }
  return list;
}

export const lastExitPath = (projectRoot: string) => path.join(projectRoot, '.aige', 'last-exit.json');

export function readLastExit(projectRoot: string): LastExit | null {
  try { return JSON.parse(readFileSync(lastExitPath(projectRoot), 'utf8')) as LastExit; } catch { return null; }
}

export function writeLastExit(projectRoot: string, reason: CoreExitReason, pid = process.pid): void {
  try { writeAtomic(lastExitPath(projectRoot), JSON.stringify({ reason, at: new Date().toISOString(), pid } satisfies LastExit) + '\n'); } catch { /* 项目目录只读 */ }
}

export function clearLastExit(projectRoot: string): void {
  rmSync(lastExitPath(projectRoot), { force: true });
}
