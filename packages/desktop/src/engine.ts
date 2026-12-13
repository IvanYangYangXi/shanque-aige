// 桌面版主进程用到的纯逻辑（不依赖 electron，方便单元测试）：引擎目录、最近项目、模板列表、命令行脚本、本地日志。
import { appendFileSync, existsSync, mkdirSync, promises as fs, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface RecentProject { path: string; name: string; openedAt: string }
export interface TemplateInfo { id: string; displayName: string; description: string }

/** 用户级目录（和 Core 一致）：AIGE_USER_DIR，默认 ~/.aige */
export function userDir(): string {
  return process.env.AIGE_USER_DIR ? path.resolve(process.env.AIGE_USER_DIR) : path.join(os.homedir(), '.aige');
}

/** 默认项目目录（和命令行一致）：AIGE_PROJECTS_ROOT，默认 ~/AIGE/projects */
export function defaultProjectsDir(): string {
  return process.env.AIGE_PROJECTS_ROOT ? path.resolve(process.env.AIGE_PROJECTS_ROOT) : path.join(os.homedir(), 'AIGE', 'projects');
}

/**
 * 引擎目录：安装后是 resources/engine（含 packages/cli/dist/aige.mjs、packages/editor-ui/dist、templates）；
 * 开发时是仓库根目录（packages/desktop/dist 往上三级）。
 */
export function engineHome(o: { packaged: boolean; resourcesPath: string; distDir: string }): string {
  if (process.env.AIGE_HOME) return path.resolve(process.env.AIGE_HOME);
  return o.packaged ? path.join(o.resourcesPath, 'engine') : path.resolve(o.distDir, '..', '..', '..');
}

export const cliEntry = (home: string) => path.join(home, 'packages', 'cli', 'dist', 'aige.mjs');

const recentFile = () => path.join(userDir(), 'recent-projects.json');

export function readRecent(): RecentProject[] {
  try {
    const list = JSON.parse(readFileSync(recentFile(), 'utf8')) as RecentProject[];
    return list.filter((r) => r && typeof r.path === 'string' && existsSync(path.join(r.path, 'project.json')));
  } catch { return []; }
}

export async function addRecent(projectDir: string, name: string): Promise<RecentProject[]> {
  const abs = path.resolve(projectDir);
  const list = [{ path: abs, name, openedAt: new Date().toISOString() }, ...readRecent().filter((r) => path.resolve(r.path) !== abs)].slice(0, 12);
  await fs.mkdir(userDir(), { recursive: true });
  await fs.writeFile(recentFile(), JSON.stringify(list, null, 2) + '\n', 'utf8');
  return list;
}

export function listTemplates(home: string): TemplateInfo[] {
  const dir = path.join(home, 'templates');
  const out: TemplateInfo[] = [];
  for (const id of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
    try {
      const pj = JSON.parse(readFileSync(path.join(dir, id, 'project.json'), 'utf8')) as { displayName?: string };
      let description = '';
      try { description = readFileSync(path.join(dir, id, 'README.md'), 'utf8').split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.trim() ?? ''; } catch { /* 没有说明 */ }
      out.push({ id, displayName: pj.displayName ?? id, description });
    } catch { /* 不是模板 */ }
  }
  // 类哈迪斯模板（有的话）排在前面，空白 3D 其次（docs/05 第 10 节）
  const rank = (t: TemplateInfo) => (t.id.startsWith('roguelike') ? 0 : t.id === 'blank-3d' ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/** 下一个可用的项目名：my-game、my-game-2 …… */
export function nextProjectName(parent: string, base = 'my-game'): string {
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : base + '-' + i;
    if (!existsSync(path.join(parent, n))) return n;
  }
}

/** Windows 命令行脚本 resources/bin/aige.cmd：用 AIGE.exe 自带的 Node（ELECTRON_RUN_AS_NODE）运行 aige.mjs */
export function cliShimCmd(): string {
  return [
    '@echo off',
    'setlocal',
    'set ELECTRON_RUN_AS_NODE=1',
    '"%~dp0..\\..\\AIGE.exe" "%~dp0..\\engine\\packages\\cli\\dist\\aige.mjs" %*',
    '',
  ].join('\r\n');
}

/** 主进程的本地日志（格式和 Core 的错误日志一致，见 docs/05 第 11 节） */
export function appendLog(level: string, source: string, msg: string): void {
  try {
    const dir = process.env.AIGE_LOG_DIR ? path.resolve(process.env.AIGE_LOG_DIR) : path.join(userDir(), 'logs');
    mkdirSync(dir, { recursive: true });
    const d = new Date();
    const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    appendFileSync(path.join(dir, 'aige-' + day + '.log'), JSON.stringify({ at: d.toISOString(), level, source, msg: msg.slice(0, 8000) }) + '\n', 'utf8');
  } catch { /* 写日志失败不再抛 */ }
}

/** 取命令行参数值：--name=value，或 --name 后第一个满足 ok 的参数 */
export function argvValue(argv: string[], name: string, ok: (v: string) => boolean): string | null {
  for (const a of argv) if (a.startsWith(name + '=')) return a.slice(name.length + 1);
  const i = argv.indexOf(name);
  if (i < 0) return null;
  return argv.slice(i + 1).find(ok) ?? null;
}

/** 命令行参数里的 aige://open?project=<目录> 链接（系统按注册表把链接作为参数传给 AIGE.exe） */
export function aigeLinkProject(argv: string[]): string | null {
  for (const a of argv) {
    if (!/^aige:/i.test(a)) continue;
    try {
      const u = new URL(a);
      const action = (u.hostname || u.pathname.replace(/^\/+|\/+$/g, '')).toLowerCase();
      const p = u.searchParams.get('project');
      if (action === 'open' && p && existsSync(path.join(p, 'project.json'))) return path.resolve(p);
    } catch { /* 不是合法链接 */ }
  }
  return null;
}

/** 从 aige open 的输出里取编辑器地址 */
export function parseEditorUrl(stdout: string): string | null {
  return /编辑器地址：(\S+)/.exec(stdout)?.[1] ?? null;
}
