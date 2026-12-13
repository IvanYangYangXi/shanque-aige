// 项目目录快捷方式自测（docs/03 第 3 节、docs/08 第 1.3 节）：真实 MCP 新建项目 → 快捷方式存在且属性正确 →
// 按快捷方式的命令行启动后台（AIGE_NO_BROWSER=1 不弹浏览器）→ CLI new 路径同样生成。
// 用法：node tools/e2e-shortcut.mjs [--root <项目父目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const run = promisify(execFile);
const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-shortcut'));
mkdirSync(root, { recursive: true });
const cli = path.join(engine, 'packages', 'cli', 'dist', 'aige.mjs');
const name = 'sc-e2e-' + Date.now();
const project = path.join(root, name);
const win = process.platform === 'win32';
const ext = win ? '.lnk' : process.platform === 'darwin' ? '.command' : '.sh';
const link = path.join(project, '打开山雀编辑器' + ext);
let failures = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✕ ') + msg); if (!ok) failures++; };
const psLiteral = (s) => "'" + s.replace(/'/g, "''") + "'";
/** 通过 WScript.Shell 读回 .lnk 的属性，验证快捷方式不是只建了个空文件 */
async function readLink(file) {
  const script = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$s=(New-Object -ComObject WScript.Shell).CreateShortcut(' + psLiteral(file) + ');[Console]::WriteLine((@{TargetPath=$s.TargetPath;Arguments=$s.Arguments;WorkingDirectory=$s.WorkingDirectory;IconLocation=$s.IconLocation;Description=$s.Description}|ConvertTo-Json -Compress))';
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  return JSON.parse(stdout.trim());
}

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-shortcut', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };

console.log('1. MCP project_create 在项目根目录生成快捷方式');
const created = await call('project_create', { name, dir: root });
check(created.ok && path.resolve(created.data?.path ?? '') === project, 'project_create 成功：' + (created.data?.path ?? JSON.stringify(created.error)));
check(!!created.data?.shortcut && path.resolve(created.data.shortcut) === link, '返回值带快捷方式路径：' + created.data?.shortcut);
check((created.hints?.next ?? []).some((h) => h.includes('快捷方式')), 'hints 提示可以双击快捷方式');
check(existsSync(link), '快捷方式文件存在：' + path.basename(link));
const gi = existsSync(path.join(project, '.gitignore')) ? readFileSync(path.join(project, '.gitignore'), 'utf8') : '';
check(gi.includes('打开山雀编辑器' + ext), '.gitignore 忽略快捷方式（路径含本机绝对路径，不进 Git）');

console.log('2. 快捷方式属性：启动后台 + 浏览器打开本项目');
let props = null;
if (win) {
  props = await readLink(link);
  check(path.resolve(props.TargetPath) === path.resolve(process.execPath) || props.TargetPath.endsWith('aige.cmd'), '目标是开发版 Node 或安装版 aige.cmd：' + props.TargetPath);
  check(props.Arguments.includes('open --browser') && props.Arguments.includes(project), '参数带 open --browser 和项目目录：' + props.Arguments);
  check(path.resolve(props.WorkingDirectory) === project, '工作目录是项目目录');
  check(/,0$/.test(props.IconLocation), '图标取运行时 exe：' + props.IconLocation);
  check(props.Description.includes('山雀'), '描述说明用途：' + props.Description);
} else {
  const script = readFileSync(link, 'utf8');
  check(script.includes('open --browser') && script.includes(project), '脚本带 open --browser 和项目目录');
}

console.log('3. 按快捷方式的命令行真的能打开编辑器（不弹浏览器）');
// 用 .lnk 读回的 TargetPath + Arguments 直接执行，等价于双击；AIGE_NO_BROWSER=1 只测输出，不弹浏览器
const splitArgs = (s) => (s.match(/"[^"]*"|\S+/g) ?? []).map((x) => x.replace(/^"|"$/g, ''));
const target = win ? props.TargetPath : process.execPath;
const argv = win ? splitArgs(props.Arguments) : [cli, 'open', '--browser', project];
const opened = await run(target, argv, { env: { ...env, AIGE_NO_BROWSER: '1' }, encoding: 'utf8', timeout: 60000, windowsHide: true });
check(/编辑器地址：http:\/\/127\.0\.0\.1:\d+\//.test(opened.stdout), '打印编辑器地址：' + opened.stdout.trim().split('\n').pop());
const status = await run(process.execPath, [cli, 'status', project], { encoding: 'utf8' });
check(/Core 运行中/.test(status.stdout), '后台确实在运行：' + status.stdout.trim().replace(/\r?\n/g, ' | '));

console.log('4. CLI aige new 同样生成快捷方式');
const cliName = 'sc-cli-' + Date.now();
const cliProject = path.join(root, cliName);
const out = await run(process.execPath, [cli, 'new', cliName, '--dir', root], { encoding: 'utf8' });
check(out.stdout.includes('快捷方式：'), 'CLI 输出提示快捷方式');
check(existsSync(path.join(cliProject, '打开山雀编辑器' + ext)), 'CLI 新建的项目里也有快捷方式');

await client.close();
for (const p of [project, cliProject]) {
  try { const s = JSON.parse(readFileSync(path.join(p, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
}
console.log(failures ? '失败 ' + failures + ' 项' : '全部通过（项目 ' + project + '）');
process.exit(failures ? 1 : 0);
