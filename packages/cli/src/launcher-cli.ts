// aige launcher / aige protocol / aige open 的 aige:// 链接（docs/02 第 2.1 节、docs/08 第 1.2 节）。
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CoreError, pidAlive } from '@aige/editor-core';
import { hostLauncher, pingLauncher } from '@aige/mcp';

export interface LauncherCliEnv { cliPath: string; version: string }

/** 用默认浏览器打开地址 */
export function openInBrowser(url: string): void {
  if (!/^https?:\/\//.test(url) || process.env.AIGE_NO_BROWSER === '1') return; // AIGE_NO_BROWSER：自动化测试不弹浏览器
  const [cmd, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/** 解析 aige://open?project=<路径>；不是这个格式返回 null */
export function parseAigeUrl(raw: string): { action: 'open'; project: string } | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'aige:') return null;
  // aige://open?project=… 里 open 是主机名；也兼容 aige:open?project=…
  const action = (u.hostname || u.pathname.replace(/^\/+|\/+$/g, '')).toLowerCase();
  const project = u.searchParams.get('project');
  if (action !== 'open' || !project) return null;
  return { action: 'open', project };
}

/** aige launcher [--port N] [--open] [--standby] [--parent-pid N] */
export async function runLauncherCommand(rest: string[], env: LauncherCliEnv): Promise<void> {
  const { values } = parseArgs({ args: rest, options: { port: { type: 'string' }, open: { type: 'boolean' }, standby: { type: 'boolean' }, 'parent-pid': { type: 'string' }, quiet: { type: 'boolean' } } });
  const log = (m: string) => { if (!values.quiet) process.stdout.write('[' + new Date().toISOString() + '] ' + m + '\n'); };
  // 启动器派生的 Core 需将重启请求送回同一实例，避免默认端口上的旧版引擎接管。
  if (values.port) process.env.AIGE_LAUNCHER_PORT = values.port;
  const h = hostLauncher({ cliPath: env.cliPath, host: values['parent-pid'] ? 'desktop' : 'cli', version: env.version, port: values.port ? Number(values.port) : undefined, log });
  const first = await h.first;
  if (first !== 'hosting' && !values.standby) {
    h.stop();
    if (first === 'other-launcher') {
      const p = await pingLauncher(h.launcher.port);
      process.stdout.write('启动器已经在运行（' + (p?.host ?? '?') + ' pid ' + (p?.pid ?? '?') + '）：' + h.launcher.url + '\n');
      if (values.open) openInBrowser(h.launcher.url);
      return;
    }
    throw new CoreError('BUSY', '启动器端口 ' + h.launcher.port + ' 被别的程序占用', [], ['用 --port 换一个端口，或改 ~/.aige/launcher.json 的 port']);
  }
  if (first === 'hosting') process.stdout.write('启动器地址：' + h.launcher.url + '（Ctrl+C 结束）\n');
  else log('启动器已由别的进程托管，待命中（它退出后接手）');
  if (values.open) openInBrowser(h.launcher.url);
  const parent = values['parent-pid'] ? Number(values['parent-pid']) : 0;
  // 前台常驻：启动器的 HTTP 服务是 unref 的，这里用一个计时器保持进程；桌面版拉起时父进程退出就跟着退出
  setInterval(() => { if (parent && !pidAlive(parent)) { h.stop(); process.exit(0); } }, 3000);
  const bye = () => { h.stop(); process.exit(0); };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

const KEY = 'HKCU\\Software\\Classes\\aige';

/** 运行 reg.exe；reg.exe 本身起不来（被安全软件或沙箱禁止）时抛出说明，不当成“未注册” */
function reg(args: string[]): Promise<{ code: number; out: string }> {
  const cannot = (e: unknown) => new CoreError('INTERNAL', '无法运行 reg.exe（' + ((e as Error)?.message ?? e) + '）', [], ['可能被安全软件禁止；可以手动导入注册表或跳过 aige:// 链接（启动器不受影响）']);
  return new Promise((resolve, reject) => {
    try {
      execFile('reg.exe', args, { windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
        const code = (err as { code?: unknown } | null)?.code;
        if (typeof code === 'string') reject(cannot(err)); // spawn 失败（EPERM / ENOENT）
        else resolve({ code: err ? (typeof code === 'number' ? code : 1) : 0, out: (stdout || '') + (stderr || '') });
      });
    } catch (e) { reject(cannot(e)); }
  });
}

/** 注册表里 aige 协议的命令行；没有注册返回 null */
export async function protocolStatus(): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  const r = await reg(['query', KEY + '\\shell\\open\\command', '/ve']);
  if (r.code !== 0) return null;
  return /REG_SZ\s+(.+)$/m.exec(r.out)?.[1]?.trim() ?? '';
}

/** 协议处理命令：node + aige.mjs open --url "%1"（桌面版安装器注册的是 AIGE.exe "%1"） */
export function protocolCommand(cliPath: string, nodePath = process.execPath): string {
  return '"' + nodePath + '" "' + cliPath + '" open --url "%1"';
}

/** aige protocol install|uninstall|status（Windows：HKCU\Software\Classes\aige，不需要管理员） */
export async function runProtocolCommand(rest: string[], env: LauncherCliEnv): Promise<void> {
  const sub = rest[0] ?? 'status';
  if (process.platform !== 'win32') { process.stdout.write('aige:// 链接目前只在 Windows 上注册（当前系统：' + process.platform + '）\n'); return; }
  if (sub === 'status') {
    const cmd = await protocolStatus();
    process.stdout.write(cmd === null ? '未注册 aige:// 链接\n' : '已注册 aige:// 链接：' + cmd + '\n');
    return;
  }
  if (sub === 'install') {
    const cmd = protocolCommand(path.resolve(env.cliPath));
    const steps = [
      ['add', KEY, '/ve', '/d', 'URL:山雀 AIGE', '/f'],
      ['add', KEY, '/v', 'URL Protocol', '/d', '', '/f'],
      ['add', KEY + '\\shell\\open\\command', '/ve', '/d', cmd, '/f'],
    ];
    for (const s of steps) { const r = await reg(s); if (r.code !== 0) throw new CoreError('INTERNAL', '注册 aige:// 失败：' + r.out.trim()); }
    process.stdout.write('已注册 aige:// 链接（' + KEY + '）：' + cmd + '\n点 aige://open?project=<项目目录> 会启动这个项目的后台并在默认浏览器打开编辑器。\n');
    return;
  }
  if (sub === 'uninstall') {
    if ((await protocolStatus()) === null) { process.stdout.write('本来就没有注册 aige:// 链接\n'); return; }
    const r = await reg(['delete', KEY, '/f']);
    if (r.code !== 0) throw new CoreError('INTERNAL', '删除 aige:// 注册失败：' + r.out.trim());
    process.stdout.write('已删除 aige:// 链接注册\n');
    return;
  }
  throw new CoreError('VALIDATION_FAILED', '用法：aige protocol install|uninstall|status');
}
