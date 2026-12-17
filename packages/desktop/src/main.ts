// 山雀 AIGE 桌面版主进程（docs/02 第 2 节：管理窗口和菜单、拉起 Core、安装 aige 命令行；不承载业务逻辑）。
// - 起始页：最近项目、按模板新建（首次启动直接选模板，docs/05 第 10 节）、打开文件夹；
// - 打开项目：用自带的 Node（ELECTRON_RUN_AS_NODE）运行 aige open，复用或拉起 Core，把编辑器地址加载到窗口；
// - --player <url>：Core 的 run_start(mode=window) 通过它在桌面版里打开独立运行窗口；
// - 托管启动器（docs/02 第 2.1 节）：拉起 aige launcher --standby --parent-pid，桌面版退出时它跟着退出；
// - aige://open?project=<目录>（安装器注册到 HKCU\Software\Classes\aige，指向 AIGE.exe "%1"）：打开这个项目；
// - 崩溃和渲染进程异常写入 ~/.aige/logs。
import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { addRecent, aigeLinkProject, appendLog, argvValue, cliEntry, defaultProjectsDir, engineHome, listTemplates, nextProjectName, parseEditorUrl, readRecent, userDir } from './engine';

app.commandLine.appendSwitch('enable-unsafe-webgpu');
const home = engineHome({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, distDir: __dirname });
let startWin: BrowserWindow | null = null;
let currentProject: string | null = null;
const editorWins = new Map<string, BrowserWindow>();

process.on('uncaughtException', (e) => { appendLog('fatal', 'desktop', '主进程崩溃：' + (e?.stack ?? String(e))); dialog.showErrorBox('AIGE 出错了', String(e?.message ?? e) + '\n\n日志：' + path.join(userDir(), 'logs')); });
app.on('render-process-gone', (_e, wc, details) => appendLog('error', 'desktop', '渲染进程退出：' + details.reason + '（' + wc.getURL() + '）'));
app.on('child-process-gone', (_e, details) => { if (details.reason !== 'clean-exit') appendLog('error', 'desktop', '子进程退出：' + details.type + ' ' + details.reason); });

/** 用自带的 Node 跑 aige 命令行 */
function runCli(args: string[], timeoutMs = 60000): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', AIGE_PLAYER_BROWSER: process.execPath, AIGE_PLAYER_BROWSER_KIND: 'desktop' };
    execFile(process.execPath, [cliEntry(home), ...args], { env, timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).trim()));
      else resolve(stdout);
    });
  });
}

function createStartWindow(): void {
  if (startWin && !startWin.isDestroyed()) { startWin.focus(); return; }
  startWin = new BrowserWindow({ icon: path.join(__dirname, 'shanque-128.png'),
    width: 980, height: 660, title: '山雀 AIGE', backgroundColor: '#16191e', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false },
  });
  startWin.once('ready-to-show', () => startWin?.show());
  startWin.on('closed', () => { startWin = null; });
  void startWin.loadFile(path.join(__dirname, 'start.html'));
}

async function openProject(dir: string): Promise<{ url: string }> {
  const abs = path.resolve(dir);
  const existing = editorWins.get(abs);
  if (existing && !existing.isDestroyed()) { existing.focus(); return { url: existing.webContents.getURL() }; }
  const out = await runCli(['open', abs, '--idle-exit', '900']);
  const url = parseEditorUrl(out);
  if (!url) throw new Error('没有拿到编辑器地址：' + out);
  let name = path.basename(abs);
  try { name = JSON.parse(readFileSync(path.join(abs, 'project.json'), 'utf8')).displayName ?? name; } catch { /* 用目录名 */ }
  await addRecent(abs, name);
  const win = new BrowserWindow({ icon: path.join(__dirname, 'shanque-128.png'), width: 1600, height: 960, title: name + ' · 山雀 AIGE', backgroundColor: '#16191e', webPreferences: { contextIsolation: true } });
  win.maximize();
  editorWins.set(abs, win);
  currentProject = abs;
  win.on('focus', () => { currentProject = abs; });
  win.on('closed', () => { editorWins.delete(abs); if (!editorWins.size && !startWin) createStartWindow(); });
  win.webContents.setWindowOpenHandler(({ url: u }) => { void shell.openExternal(u); return { action: 'deny' }; });
  await win.loadURL(url);
  startWin?.close();
  buildMenu();
  return { url };
}

/** 启动器：用自带的 Node 跑 aige launcher --standby（端口已被别的山雀进程托管时待命，对方退出后接手） */
let launcherChild: ReturnType<typeof spawn> | null = null;
function startLauncher(): void {
  if (launcherChild || process.env.AIGE_NO_LAUNCHER === '1') return;
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', AIGE_PLAYER_BROWSER: process.execPath, AIGE_PLAYER_BROWSER_KIND: 'desktop' };
  launcherChild = spawn(process.execPath, [cliEntry(home), 'launcher', '--standby', '--quiet', '--parent-pid', String(process.pid)], { env, stdio: 'ignore', windowsHide: true });
  launcherChild.on('exit', () => { launcherChild = null; });
  app.on('will-quit', () => { try { launcherChild?.kill(); } catch { /* 已退出 */ } });
}

function openPlayerWindow(url: string): void {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return; // 只打开本机 Core 的播放器地址
  const win = new BrowserWindow({ icon: path.join(__dirname, 'shanque-128.png'), width: 1280, height: 720, title: '运行 · 山雀 AIGE', backgroundColor: '#111317', autoHideMenuBar: true, webPreferences: { contextIsolation: true } });
  win.setMenu(null);
  void win.loadURL(url);
}

async function exportReport(): Promise<void> {
  if (!currentProject) { void dialog.showMessageBox({ message: '先打开一个项目，再导出问题报告' }); return; }
  try {
    const out = await runCli(['report', currentProject], 120000);
    const file = /问题报告：(.+?\.zip)/.exec(out)?.[1];
    if (file) shell.showItemInFolder(file);
    void dialog.showMessageBox({ message: '问题报告已导出', detail: (file ?? out) + '\n\n里面有日志、环境信息和项目摘要，不含资产文件。' });
  } catch (e) { dialog.showErrorBox('导出失败', (e as Error).message); }
}

/** 把 resources/bin 加进用户 PATH（安装包默认已经做了；这里给跳过的用户补一次） */
async function registerCli(): Promise<void> {
  if (process.platform !== 'win32' || !app.isPackaged) { void dialog.showMessageBox({ message: '开发环境请用 node tools/dev-link.mjs --bin 注册 aige 命令行' }); return; }
  const bin = path.join(process.resourcesPath, 'bin');
  const ok = await dialog.showMessageBox({ type: 'question', buttons: ['注册', '取消'], message: '把 aige 命令行加入用户 PATH？', detail: bin });
  if (ok.response !== 0) return;
  const ps = "$d='" + bin.replace(/'/g, "''") + "'; $p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $p){$p=''}; if(-not (($p -split ';') -contains $d)){ [Environment]::SetEnvironmentVariable('Path', (($p.TrimEnd(';') + ';' + $d).TrimStart(';')), 'User') }";
  spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true, stdio: 'ignore' }).on('exit', (code) => {
    void dialog.showMessageBox({ message: code === 0 ? '已注册，新开的终端里可以使用 aige 命令' : '注册失败（退出码 ' + code + '）' });
  });
}

function buildMenu(): void {
  const recent = readRecent().slice(0, 8);
  const tpl: MenuItemConstructorOptions[] = [
    { label: '文件', submenu: [
      { label: '起始页（新建 / 打开项目）', accelerator: 'CmdOrCtrl+Shift+N', click: () => createStartWindow() },
      { label: '打开项目文件夹…', accelerator: 'CmdOrCtrl+O', click: async () => { const r = await dialog.showOpenDialog({ properties: ['openDirectory'] }); if (!r.canceled && r.filePaths[0]) await openProject(r.filePaths[0]).catch((e) => dialog.showErrorBox('打开失败', (e as Error).message)); } },
      { label: '最近项目', submenu: recent.length ? recent.map((r) => ({ label: r.name + '  ' + r.path, click: () => { void openProject(r.path).catch((e) => dialog.showErrorBox('打开失败', (e as Error).message)); } })) : [{ label: '（无）', enabled: false }] },
      { type: 'separator' },
      { role: 'quit', label: '退出' },
    ] },
    { label: '编辑', submenu: [{ role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
    { label: '视图', submenu: [{ role: 'reload', label: '重新加载' }, { role: 'toggleDevTools', label: '开发者工具' }, { type: 'separator' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'togglefullscreen', label: '全屏' }] },
    { label: '帮助', submenu: [
      { label: '导出问题报告…', click: () => { void exportReport(); } },
      { label: '打开日志目录', click: () => { void shell.openPath(path.join(userDir(), 'logs')); } },
      { label: '注册 aige 命令行…', click: () => { void registerCli(); } },
      { type: 'separator' },
      { label: '关于山雀 AIGE', click: () => { void dialog.showMessageBox({ message: '山雀 AIGE ' + app.getVersion(), icon: path.join(__dirname, 'shanque-128.png'), detail: '山雀（Shanque）是游戏创作与发布工具的统一品牌。山雀 Hub 管理引擎和工程，AIGE 用于制作游戏，山雀云提供账号与存档，游戏馆供玩家试玩。\n\nElectron ' + process.versions.electron + ' · Node ' + process.versions.node + '\n引擎目录：' + home }); } },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

function handleArgv(argv: string[]): boolean {
  const link = aigeLinkProject(argv);
  if (link) { void openProject(link).catch((e) => dialog.showErrorBox('打开失败', (e as Error).message)); return true; }
  // second-instance 收到的 argv 里 Chromium 会插入自己的开关，"--player <url>" 两段可能被拆开，所以用 --player=<url>（也兼容两段写法）
  const player = argvValue(argv, '--player', (v) => /^http:\/\/127\.0\.0\.1:\d+\//.test(v));
  if (player) { openPlayerWindow(player); return true; }
  const project = argvValue(argv, '--project', (v) => !v.startsWith('--'));
  if (project) { void openProject(project).catch((e) => dialog.showErrorBox('打开失败', (e as Error).message)); return true; }
  return false;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => { if (!handleArgv(argv)) createStartWindow(); });
  app.whenReady().then(() => {
    buildMenu();
    ipcMain.handle('aige:info', () => ({ version: app.getVersion(), projectsDir: defaultProjectsDir(), recent: readRecent(), templates: listTemplates(home), firstRun: readRecent().length === 0 }));
    ipcMain.handle('aige:pickFolder', async () => { const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0] ?? null; });
    ipcMain.handle('aige:open', async (_e, dir: string) => openProject(dir));
    ipcMain.handle('aige:create', async (_e, o: { template: string; name?: string; displayName?: string; dir?: string }) => {
      const parent = o.dir || defaultProjectsDir();
      const name = o.name || nextProjectName(parent, o.template === 'blank-3d' ? 'my-game' : o.template);
      await runCli(['new', name, '--dir', parent, '--template', o.template, ...(o.displayName ? ['--display-name', o.displayName] : [])]);
      return openProject(path.join(parent, name));
    });
    ipcMain.handle('aige:report', async () => exportReport());
    startLauncher();
    if (!handleArgv(process.argv)) createStartWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
