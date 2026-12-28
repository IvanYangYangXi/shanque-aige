// 渲染设置验收：视口 ▾ → 渲染分区（AO / AA / Bloom）立即生效、记在本机、0 报错、静止按需渲染不被破坏。
// 用法：node tools/e2e-render-settings.mjs [--root <项目父目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-render-settings'));
mkdirSync(root, { recursive: true });
const name = 'render-settings-' + Date.now();
const pwDir = process.env.PLAYWRIGHT_CORE || 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
let failures = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✕ ') + msg); if (!ok) failures++; };

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-render-settings', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: path.join(root, name) });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败');
const ops = [[-6, 2, -4], [5, 3, 6], [0, 2, 14]].map((pos, i) => ({ op: 'create', name: 'Prop_' + i,
  components: { Transform: { pos, rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'box', size: [4, 4, 4], color: '#e9c46a', roughness: 0.8, castShadow: true } } }));
await call('scene_edit', { label: '渲染设置验收场景', ops });

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--disable-features=WebGPU', '--force-device-scale-factor=1'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => !!window.__aige?.gfx?.(), null, { timeout: 15000 });
const menu = async () => {
  const m = page.locator('.menu-wrap .menu');
  if (!(await m.isVisible())) await page.getByRole('button', { name: '视口 ▾' }).click();
};
const choose = async (key, value) => { await menu(); await page.locator('[data-render="' + key + '"] select').selectOption(value); await page.waitForTimeout(600); };
const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem('aige.viewSettings') ?? '{}'));

console.log('1. 默认开启接触阴影，静止仍按需渲染');
await page.waitForTimeout(1600); // 页面刚加载时还在 500ms 交互期逐帧窗口
let before = await page.evaluate(() => window.__aige.gfx().draws);
await page.waitForTimeout(1300);
let after = await page.evaluate(() => window.__aige.gfx().draws);
check(after - before <= 3, '静止 1.2 秒只画 ' + (after - before) + ' 帧');
check((await settings()).ao === undefined || (await settings()).ao === 'off', '默认没有 AO 设置或为 off');

const sunEye = page.locator('.row[data-id]').filter({ has: page.getByText('Sun', { exact: true }) }).locator('.eye');
const shadowMode = () => window.__aige.shadow().editor.mode;
check(await page.evaluate(shadowMode) === 'csm', '太阳初始启用级联阴影');
await sunEye.click();
await page.waitForFunction(() => window.__aige.shadow().editor.mode === 'none');
await sunEye.click();
await page.waitForFunction(() => window.__aige.shadow().editor.mode === 'csm');
check(errors.length === 0, '大纲隐藏和恢复太阳，级联阴影同步开关');

console.log('2. 环境遮蔽：GTAO（优先）→ SSAO → 关闭，逐项无报错');
for (const v of ['gtao-half', 'gtao-full', 'ssao', 'off']) {
  const n = errors.length;
  await choose('ao', v);
  check((await settings()).ao === v, '切到 ' + v + ' 并写入 localStorage');
  check(errors.length === n, v + ' 渲染无报错：' + (errors.slice(n).join(' | ') || '无'));
}

console.log('2.5 接触阴影与 AO 共存（不再是互斥选项）、GTAO 降噪开关');
const toggle = async (label) => { await menu(); await page.locator('.menu .item.check').filter({ hasText: label }).locator('input').click(); await page.waitForTimeout(600); };
const pipeline = () => page.evaluate(() => window.__aige.gfx().pipelineKey.split('|'));
await choose('ao', 'gtao-half');
let n0 = errors.length;
check((await settings()).contact === true, '默认开启接触阴影，切换 AO 后仍保留');
let parts = await pipeline();
check(parts[0] === 'gtao-half' && parts[4] === 'true',
  'GTAO 与接触阴影同时在后处理栈里：' + parts.join('|'));
check(errors.length === n0, '两者叠加渲染无报错：' + (errors.slice(n0).join(' | ') || '无'));
await toggle('GTAO 降噪');
parts = await pipeline();
check((await settings()).aoDenoise === false && parts[5] === 'false', '降噪可单独关闭（软件渲染下省开销）');
await toggle('GTAO 降噪');
await choose('ao', 'off');
parts = await pipeline();
check(parts[0] === 'off' && parts[4] === 'true', '接触阴影也能单独开（AO 关闭时）');
check(errors.length === n0, '接触阴影单独渲染无报错');
await toggle('接触阴影');
check((await settings()).contact === false, '可手动关闭接触阴影');
await choose('ao', 'gtao-half');

console.log('3. 抗锯齿与 Bloom');
for (const v of ['fxaa', 'smaa', 'traa', 'msaa']) {
  const n = errors.length;
  await choose('aa', v);
  check((await settings()).aa === v && errors.length === n, 'AA ' + v + ' 生效且无报错：' + (errors.slice(n).join(' | ') || '无'));
  const samples = await page.evaluate(() => window.__aige.gfx().msaaSamples);
  check(samples === (v === 'traa' ? 0 : 4), 'AA ' + v + ' 时 MSAA samples = ' + samples + '（TRAA 与 MSAA 互斥，切回复原）');
}
// 时域 AA 需要连续帧历史，静止也应逐帧绘制；先把重的 AO 关掉，单独测 TRAA 调度（软件渲染下两者叠加拿不到 10 fps）
await choose('ao', 'off');
await choose('aa', 'traa');
const d0 = await page.evaluate(() => window.__aige.gfx().draws);
await page.waitForTimeout(1000);
const d1 = await page.evaluate(() => window.__aige.gfx().draws);
// 只需证明「连续渲染」而非每秒 1 帧兜底；SwiftShader 下 velocity MRT + 时域累积本身较重（实测约 16 fps）
check(d1 - d0 >= 10, 'TRAA 静止仍连续渲染：1 秒画 ' + (d1 - d0) + ' 帧（软件渲染下时域累积较重）');
await choose('aa', 'msaa');
await choose('ao', 'gtao-half');
for (const v of ['low', 'mid', 'high', 'off']) {
  const n = errors.length;
  await choose('bloom', v);
  check((await settings()).bloom === v && errors.length === n, 'Bloom ' + v + ' 生效且无报错');
}

console.log('4. 刷新后记住选择，MSAA 与按需渲染不受影响');
await choose('ao', 'gtao-half');
await page.reload();
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => !!window.__aige?.gfx?.(), null, { timeout: 15000 });
await page.waitForTimeout(700);
check((await pipeline())[4] === 'false', '刷新后保留手动关闭的接触阴影');
check((await settings()).ao === 'gtao-half', '刷新后 AO 仍是 gtao-half');
check((await page.evaluate(() => window.__aige.gfx().msaaSamples)) === 4, 'MSAA 4× 仍开启（画质档位与渲染设置分离）');
check(errors.length === 0, '编辑器页面 0 个未捕获错误：' + (errors.join(' | ') || '无'));

console.log('5. GTAO 开启后的呈现帧率（60Hz vsync 上限，仅作记录不做硬断言）');
await choose('ao', 'gtao-half');
for (let i = 0; i < 12; i++) { await page.mouse.move(500 + i * 8, 400 + i * 4); await page.waitForTimeout(80); }
const fps = await page.evaluate(() => window.__aige.state().stats.fps);
console.log('  GTAO 半分辨率交互期 ' + fps + ' fps');

await browser.close();
console.log(failures ? '失败 ' + failures + ' 项' : '全部通过（项目 ' + path.join(root, name) + '）');
process.exit(failures ? 1 : 0);
