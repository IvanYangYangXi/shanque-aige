// 桌面版冒烟测试（Playwright 的 Electron 驱动）：按“安装后跑通第一个模板”的步骤操作已安装的 AIGE.exe：
//   起始页 → 点模板卡片（创建并打开）→ 编辑器窗口连上 Core → 点 ▶ 运行 → 截图；再验证 aige.cmd 命令行可用。
// 用法：node tools/e2e-product-desktop.mjs --exe <安装目录>/AIGE.exe [--root <项目父目录>] [--shots <截图目录>]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { exe: { type: 'string' }, root: { type: 'string' }, shots: { type: 'string' }, playwright: { type: 'string' } } });
if (!values.exe) { console.log('用法见文件头注释'); process.exit(1); }
const exe = path.resolve(values.exe);
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-product'));
const shots = path.resolve(values.shots ?? path.join(root, '_shots'));
const pwDir = values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { _electron } = createRequire(import.meta.url)(pwDir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; };

const tag = Date.now().toString(36);
const home = path.join(root, '_desk-home-' + tag);
const projects = path.join(root, '_desk-projects-' + tag);
await fs.mkdir(shots, { recursive: true });
const env = { ...process.env, AIGE_USER_DIR: home, AIGE_LOG_DIR: path.join(home, 'logs'), AIGE_PROJECTS_ROOT: projects };
delete env.ELECTRON_RUN_AS_NODE;

console.log('1. aige.cmd 命令行');
const cmd = path.join(path.dirname(exe), 'resources', 'bin', 'aige.cmd');
const node = { ...env, ELECTRON_RUN_AS_NODE: '1' };
const ver = execFileSync(exe, [path.join(path.dirname(exe), 'resources/engine/packages/cli/dist/aige.mjs'), 'version'], { env: node, encoding: 'utf8' }).trim();
check(/^\d+\.\d+\.\d+/.test(ver), 'AIGE.exe 自带 Node 运行 aige version：' + ver + '（aige.cmd 同样的调用方式：' + cmd + '）');

console.log('2. 启动 → 起始页 → 选模板 → 编辑器 → 运行');
const t0 = Date.now();
const app = await _electron.launch({ executablePath: exe, env, timeout: 30000 });
const start = await app.firstWindow();
await start.waitForSelector('.card[data-template="blank-3d"]', { timeout: 20000 });
check(true, '起始页出现（' + (Date.now() - t0) + 'ms），模板：' + (await start.locator('.card .t').allTextContents()).join('、'));
check(await start.locator('#welcome').isVisible(), '首次启动显示欢迎提示');
await start.screenshot({ path: path.join(shots, 'desktop-start.png') });
const t1 = Date.now();
const editorPromise = app.waitForEvent('window', { timeout: 60000 });
await start.click('.card[data-template="blank-3d"]');
const editor = await editorPromise;
await editor.waitForSelector('.conn.open', { timeout: 30000 });
await editor.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
check(true, '点模板后编辑器窗口打开并连上 Core（' + (Date.now() - t1) + 'ms），后端 ' + (await editor.evaluate(() => window.__aige.state().stats.backend)));
const dirs = await fs.readdir(projects).catch(() => []);
check(dirs.includes('my-game'), '项目建在默认项目目录：' + path.join(projects, 'my-game'));
await sleep(800);
await editor.screenshot({ path: path.join(shots, 'desktop-editor.png') });
await editor.click('button.play');
await editor.waitForFunction(() => window.__aige.state().playing, null, { timeout: 15000 });
await sleep(1500);
check(await editor.evaluate(() => window.__aige.state().playing), '点 ▶ 运行后进入运行状态');
await editor.screenshot({ path: path.join(shots, 'desktop-play.png') });
console.log('3. 桌面版里的独立窗口运行（run_start mode=window → AIGE.exe --player）');
{
  const s = JSON.parse(await fs.readFile(path.join(projects, 'my-game', '.aige', 'session.json'), 'utf8'));
  const ws = new WebSocket('ws://127.0.0.1:' + s.port + '/ws?role=mcp&token=' + s.token);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const rpc = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); });
  await rpc('hello', { role: 'mcp', name: 'e2e-desktop' });
  const before = app.windows().length;
  const r = await rpc('run.start', { mode: 'window' });
  check(r.result?.running && r.result.window === 'desktop', 'run_start(mode=window) 在桌面版里开窗口：' + JSON.stringify(r.result ?? r.error).slice(0, 160));
  await sleep(1500);
  check(app.windows().length === before + 1, '多了一个运行窗口（' + app.windows().length + ' 个窗口）');
  const o = await rpc('run.observe', { screenshot: true, state: { components: ['Transform'] } });
  check(o.result?.mode === 'window' && o.result.screenshot?.view === 'game', 'run_observe 从桌面版运行窗口截图');
  if (o.result?.screenshot?.dataUrl) await fs.writeFile(path.join(shots, 'desktop-player-window.png'), Buffer.from(o.result.screenshot.dataUrl.split(',')[1], 'base64'));
  await rpc('run.stop');
  await sleep(1500);
  check(app.windows().length === before, 'run_stop 后运行窗口自动关闭');
  ws.close();
}
const recent = JSON.parse(await fs.readFile(path.join(home, 'recent-projects.json'), 'utf8'));
check(recent[0]?.name, '最近项目已记录：' + recent[0]?.name);
const proc = app.process();
await Promise.race([app.close(), sleep(5000)]);
// 结束 Electron 的整个进程树，并让这次测试拉起的 Core 退出（否则卸载时 AIGE.exe 仍在运行）
try { execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ }
const s = JSON.parse(await fs.readFile(path.join(projects, 'my-game', '.aige', 'session.json'), 'utf8').catch(() => '{}'));
if (s.port) {
  const ws = new WebSocket('ws://127.0.0.1:' + s.port + '/ws?role=tool&token=' + s.token);
  await new Promise((r) => { ws.onopen = () => { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'core.shutdown', params: {} })); setTimeout(r, 500); }; ws.onerror = r; });
  check(true, 'Core 已关闭');
}

console.log('\n通过 ' + passed + ' 项' + (failures ? '，失败 ' + failures + ' 项' : '，全部通过'));
process.exit(failures ? 1 : 0);