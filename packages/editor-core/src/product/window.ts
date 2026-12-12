// 独立窗口运行（run_start mode=window）：用本机 Edge / Chrome 的应用窗口模式（--app）打开播放器页面，
// 没有地址栏和标签页，用独立的用户数据目录，停止时可以整体关闭。桌面版里由 Electron 打开窗口（AIGE_PLAYER_BROWSER 指向 AIGE.exe）。
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { userDir } from './logs';

export interface AppWindow { pid: number | undefined; via: string; kill(): void }

/** 找可用的浏览器：AIGE_PLAYER_BROWSER 优先，其次 Edge、Chrome（Windows 常见安装位置） */
export function findBrowser(): string | null {
  const env = process.env.AIGE_PLAYER_BROWSER;
  if (env && existsSync(env)) return env;
  if (process.platform === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean) as string[];
    for (const r of roots) for (const rel of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
      const p = path.join(r, rel);
      if (existsSync(p)) return p;
    }
    return null;
  }
  if (process.platform === 'darwin') {
    for (const p of ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (existsSync(p)) return p;
    return null;
  }
  for (const p of ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(p)) return p;
  return null;
}

/** 是否是 AIGE 桌面版（Electron）：它接受 --player <url> 参数，在主进程里开窗口 */
const isDesktopExe = (exe: string) => /aige(\.exe)?$/i.test(path.basename(exe)) || process.env.AIGE_PLAYER_BROWSER_KIND === 'desktop';

export function openAppWindow(url: string, o: { width?: number; height?: number } = {}): AppWindow {
  const exe = findBrowser();
  const w = o.width ?? 1280, h = o.height ?? 720;
  let child: ChildProcess;
  let via: string;
  if (exe && isDesktopExe(exe)) {
    // Core 本身可能是 ELECTRON_RUN_AS_NODE 方式跑的，打开窗口时要去掉，否则 AIGE.exe 会当成 Node 运行
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(exe, ['--player=' + url], { detached: true, stdio: 'ignore', env });
    via = 'desktop';
  } else if (exe) {
    const profile = path.join(userDir(), 'player-profile');
    child = spawn(exe, ['--app=' + url, '--new-window', '--window-size=' + w + ',' + h, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--enable-unsafe-webgpu', '--disable-features=Translate',
      // 窗口被遮挡、最小化或锁屏时也继续运行（否则 requestAnimationFrame 停掉，run_observe 截图超时、物理不推进）
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], { detached: true, stdio: 'ignore' });
    via = path.basename(exe);
  } else {
    // 找不到浏览器：交给系统默认浏览器（普通标签页）
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    child = spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', windowsHide: true });
    via = 'default-browser';
  }
  child.on('error', () => { /* 启动失败由调用方的等待超时报告 */ });
  child.unref();
  return {
    pid: child.pid, via,
    kill: () => {
      if (!child.pid || via === 'desktop' || via === 'default-browser') return;
      try {
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).unref();
        else process.kill(-child.pid);
      } catch { /* 已经退出 */ }
    },
  };
}