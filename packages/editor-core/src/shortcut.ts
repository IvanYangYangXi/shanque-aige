// 项目目录里的「打开山雀编辑器」快捷方式（docs/03 第 3 节、docs/08 第 1.3 节）。
// 双击 = 启动（或复用）这个项目的后台，再用默认浏览器打开编辑器；等价于 aige open --browser <项目目录>。
// 新建项目时直接 createProjectShortcut；打开已有项目时用 ensureProjectShortcut 幂等补建。
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';

export const SHORTCUT_NAME = '打开山雀编辑器';
const DESC = '打开山雀 AIGE 编辑器：启动后台并在默认浏览器打开本项目';

export interface ProjectShortcutOptions {
  /** 项目目录（绝对路径） */
  projectDir: string;
  /** aige 命令行入口 packages/cli/dist/aige.mjs 的绝对路径 */
  cliPath: string;
}

/** 快捷方式实际执行的命令：拆成 target / args 是为了让 .lnk 的属性可读、可自动化核对 */
export function shortcutCommand(o: ProjectShortcutOptions): { target: string; args: string; icon: string } {
  const project = path.resolve(o.projectDir);
  const cli = path.resolve(o.cliPath);
  // 安装版：resources/bin/aige.cmd 自带 ELECTRON_RUN_AS_NODE=1，用 AIGE.exe 里的 Node 跑命令行
  // cli 是 resources/engine/packages/cli/dist/aige.mjs，往上五级是 resources
  const resources = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(cli)))));
  const icon = path.resolve(path.dirname(cli), '../../../brand/shanque.ico');
  const useBrand = process.platform === 'win32' && existsSync(icon);
  const shim = path.join(resources, 'bin', 'aige.cmd');
  if (existsSync(shim)) {
    const exe = path.resolve(path.dirname(shim), '..', '..', 'AIGE.exe');
    return { target: shim, args: 'open --browser "' + project + '"', icon: useBrand ? icon : existsSync(exe) ? exe : shim };
  }
  // 开发版 / MCP：当前 Node 直接跑 aige.mjs
  const args = '"' + cli + '" open --browser "' + project + '"';
  return { target: process.execPath, args, icon: useBrand ? icon : process.execPath };
}

/** PowerShell 单引号字面量（路径里可能有空格和中文） */
function psLiteral(s: string): string { return "'" + s.replace(/'/g, "''") + "'"; }

/** 用 -EncodedCommand（UTF-16LE base64）传脚本，避开中文路径和嵌套引号的转义问题 */
function runPowerShell(script: string): Promise<void> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 20000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || stdout || String(err.message)).trim()));
        else resolve();
      });
  });
}

/** Windows：用 WScript.Shell 生成 .lnk（HKCU 注册和 aige:// 协议都不需要） */
async function windowsShortcut(o: ProjectShortcutOptions, file: string): Promise<void> {
  const c = shortcutCommand(o);
  const script = [
    "$ErrorActionPreference='Stop'",
    '$s=(New-Object -ComObject WScript.Shell).CreateShortcut(' + psLiteral(file) + ')',
    '$s.TargetPath=' + psLiteral(c.target),
    '$s.Arguments=' + psLiteral(c.args),
    '$s.WorkingDirectory=' + psLiteral(path.resolve(o.projectDir)),
    '$s.IconLocation=' + psLiteral(c.icon + ',0'),
    '$s.Description=' + psLiteral(DESC),
    '$s.Save()',
  ].join('\n');
  await runPowerShell(script);
  if (!existsSync(file)) throw new Error('PowerShell 没有报错但快捷方式文件不存在');
}

/** macOS / Linux：写一个可双击执行的脚本（开发版形态；安装版目前只有 Windows） */
async function scriptShortcut(o: ProjectShortcutOptions, file: string): Promise<void> {
  const c = shortcutCommand(o);
  const script = '#!/bin/sh\n# ' + DESC + '\ncd ' + JSON.stringify(path.resolve(o.projectDir)) + ' || exit 1\nexec ' + JSON.stringify(c.target) + ' ' + c.args + '\n';
  await fs.writeFile(file, script, 'utf8');
  await fs.chmod(file, 0o755);
}

/**
 * 在项目根目录生成快捷方式，返回文件路径；失败返回 null 并输出警告（不影响项目创建）。
 * Windows 是 打开山雀编辑器.lnk，macOS 是 .command，Linux 是 .sh。
 */
export function projectShortcutPath(projectDir: string): string {
  const ext = process.platform === 'win32' ? '.lnk' : process.platform === 'darwin' ? '.command' : '.sh';
  return path.join(path.resolve(projectDir), SHORTCUT_NAME + ext);
}

/** project_open 用：已有快捷方式就直接返回路径（幂等，不重复调 PowerShell），缺了才补建 */
export async function ensureProjectShortcut(o: ProjectShortcutOptions): Promise<string | null> {
  const file = projectShortcutPath(o.projectDir);
  return existsSync(file) ? file : createProjectShortcut(o);
}

export async function createProjectShortcut(o: ProjectShortcutOptions): Promise<string | null> {
  const file = projectShortcutPath(o.projectDir);
  try {
    if (process.platform === 'win32') await windowsShortcut(o, file);
    else await scriptShortcut(o, file);
    return file;
  } catch (e) {
    process.stderr.write('[aige] 项目快捷方式创建失败（不影响项目）：' + ((e as Error)?.message ?? String(e)) + '\n');
    return null;
  }
}
