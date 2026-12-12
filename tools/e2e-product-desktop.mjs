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
const recent = JSON.parse(await fs.readFile(path.join(home, 'recent-projects.json'), 'utf8'));
check(recent[0]?.name, '最近项目已记录：' + recent[0]?.name);
const proc = app.process();
await Promise.race([app.close(), sleep(5000)]);
try { proc.kill(); } catch { /* 已退出 */ }
// 这次测试拉起的 Core 带 --idle-exit 900，没有客户端 15 分钟后自动退出

console.log('\n通过 ' + passed + ' 项' + (failures ? '，失败 ' + failures + ' 项' : '，全部通过'));
process.exit(failures ? 1 : 0);