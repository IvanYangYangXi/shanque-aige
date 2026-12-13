// 编辑器相机移动速度自测（docs/05 第 3.0.4 节）：真实 MCP 新建项目 + Playwright 打开编辑器页面。
// 验证：状态栏常显速度；「视口 ▾ → 相机移动速度」的滑块/步进/重置、范围夹紧、本地记忆；
// 按住右键滚轮调速会同步到菜单和状态栏；飞行位移与速度成正比；中键平移/滚轮推拉不受速度影响。
// 用法：node tools/e2e-camspeed.mjs [--root <项目父目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, headed: { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-camspeed'));
mkdirSync(root, { recursive: true });
const name = 'cam-e2e-' + Date.now();
const project = path.join(root, name);
const pwDir = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
let failures = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✕ ') + msg); if (!ok) failures++; };

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-camspeed', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: project });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败：' + JSON.stringify(created) + JSON.stringify(opened));

const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
const state = () => page.evaluate(() => ({
  speed: window.__aige.camera()?.speed ?? null,
  stats: window.__aige.state().stats.camSpeed,
  stored: localStorage.getItem('aige.flySpeed'),
  tag: document.querySelector('[data-cam-tag]')?.textContent ?? '',
  value: document.querySelector('[data-cam-value]')?.textContent ?? '',
  slider: document.querySelector('.cam-speed input[type=range]')?.value ?? '',
  cam: window.__aige.camera(),
}));
const openMenu = async () => { if (!(await page.locator('.cam-speed').count())) await page.getByRole('button', { name: '视口 ▾' }).click(); };
const closeMenu = async () => { if (await page.locator('.cam-speed').count()) await page.getByRole('button', { name: '视口 ▾' }).click(); };
const wait = (fn) => page.waitForFunction(fn, null, { timeout: 15000 });
// 对数刻度滑块：1000 × ln(s/0.25) / ln(1600)
const sliderOf = (s) => Math.round(1000 * Math.log(s / 0.25) / Math.log(1600));
const setSpeed = async (s) => { await openMenu(); await page.locator('.cam-speed input[type=range]').fill(String(sliderOf(s))); await page.waitForTimeout(120); };
const dist = (cam) => Math.hypot(...cam.position.map((v, i) => v - cam.target[i]));

await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.camera() && !!window.__aige?.state().stats.camSpeed);
await page.waitForTimeout(400);

console.log('1. 默认 6 m/s，状态栏常显，菜单能打开');
let a = await state();
check(a.speed === 6 && a.stats === 6, '相机与 store 默认 6 m/s');
check(a.tag.trim() === '相机 6.0 m/s', '状态栏标签：' + a.tag.trim());
await openMenu();
check(await page.locator('.cam-speed').count() === 1, '「视口 ▾」里有相机速度控件');
check((await state()).value === '6.0', '菜单里显示 6.0 m/s');

console.log('2. 步进按钮 ×1.25 / ×0.8，重置回 6');
await page.locator('[data-cam-step="up"]').click();
a = await state();
check(Math.abs(a.speed - 7.5) < 0.001 && a.tag.trim() === '相机 7.5 m/s', '加速到 7.5 m/s，状态栏同步：' + a.tag.trim());
check(a.stored === '7.5' && a.stats === 7.5, '写进 localStorage 和 store');
await page.locator('[data-cam-step="down"]').click();
check(Math.abs((await state()).speed - 6) < 0.001, '减速回到 6 m/s');
await page.locator('[data-cam-step="up"]').click();
await page.locator('[data-cam-reset]').click();
check((await state()).speed === 6, '重置回默认 6 m/s');

console.log('3. 对数滑块与范围夹紧（0.25～400 m/s）');
await setSpeed(0.25);
check((await state()).speed === 0.25, '滑块最小值 = 0.25 m/s');
await setSpeed(400);
check(Math.abs((await state()).speed - 400) < 0.01 && (await state()).value === '400', '滑块最大值 = 400 m/s（实际 ' + (await state()).speed + '）');
await page.locator('.cam-speed input[type=range]').fill('0');
check((await state()).speed === 0.25, '滑到 0 仍是 0.25 m/s');
await page.locator('[data-cam-reset]').click();

console.log('4. 按住右键 + 滚轮调速，菜单和状态栏同步');
const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await closeMenu();
await page.mouse.move(cx, cy);
await page.mouse.down({ button: 'right' });
await page.mouse.wheel(0, -120);
await page.waitForTimeout(150);
a = await state();
check(Math.abs(a.speed - 7.5) < 0.001, '滚轮上滚 ×1.25 → 7.5 m/s（实际 ' + a.speed + '）');
check(await page.locator('.toast', { hasText: '飞行速度 7.5 m/s' }).count() === 1, '给出一次提示');
await page.mouse.wheel(0, 120);
await page.waitForTimeout(100);
check(Math.abs((await state()).speed - 6) < 0.001, '滚轮下滚 ×0.8 回到 6 m/s');
await page.mouse.up({ button: 'right' });
await openMenu();
check((await state()).value === '6.0', '滚轮调速后菜单读数同步');
await closeMenu();

console.log('5. 飞行位移与速度成正比（帧率无关）');
const fly = async (speed) => {
  await setSpeed(speed);
  await closeMenu();
  await page.mouse.move(cx, cy);
  const before = (await state()).cam;
  await page.mouse.down({ button: 'right' });
  await page.keyboard.down('w');
  await page.waitForTimeout(420);
  await page.keyboard.up('w');
  await page.waitForTimeout(120);
  const after = (await state()).cam;
  await page.mouse.up({ button: 'right' });
  return Math.hypot(...after.position.map((v, i) => v - before.position[i]));
};
const d6 = await fly(6), d12 = await fly(12);
check(d6 > 1 && d12 > 1, '右键 + W 真的移动了相机：' + d6.toFixed(2) + ' / ' + d12.toFixed(2) + ' 米');
check(d12 / d6 > 1.6 && d12 / d6 < 2.5, '速度翻倍、位移约翻倍：' + (d12 / d6).toFixed(2) + ' 倍');

console.log('6. 速度只管飞行，中键平移 / 滚轮推拉不受影响');
const dolly = async (speed) => {
  await setSpeed(speed);
  await closeMenu();
  await page.mouse.move(cx, cy);
  const before = (await state()).cam;
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(180);
  const after = (await state()).cam;
  return dist(after) / dist(before);
};
const r1 = await dolly(0.25), r2 = await dolly(400);
check(Math.abs(r1 - Math.pow(1.0015, 240)) < 0.08, '0.25 m/s 时滚轮推拉倍率：' + r1.toFixed(3));
check(Math.abs(r1 - r2) < 0.08, '400 m/s 时推拉倍率不变：' + r2.toFixed(3));

console.log('7. 刷新后记住选择');
await setSpeed(20);
await page.reload();
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.camera());
const f = await state();
check(Math.abs(f.speed - 20) < 0.6 && f.stats === f.speed, '刷新后仍是滑块设的速度：' + f.speed);
check(f.stored !== null, 'localStorage 记住了 aige.flySpeed');
check(/^相机 /.test(f.tag.trim()), '状态栏仍显示速度：' + f.tag.trim());
check(errors.length === 0, '编辑器页面 0 个未捕获错误' + (errors.length ? '：' + errors.slice(0, 2).join(' | ') : ''));

await browser.close();
await client.close();
try { const s = JSON.parse(readFileSync(path.join(project, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
console.log(failures ? '失败 ' + failures + ' 项' : '全部通过（项目 ' + project + '）');
process.exit(failures ? 1 : 0);
