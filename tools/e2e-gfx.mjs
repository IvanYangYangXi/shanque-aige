// 画质切换自测（docs/05 第 3.0 节）：Edge 用 SwiftShader 模拟软件渲染，走真实 MCP 新建项目并打开编辑器，
// 验证 auto / normal / low 三档在「视口 ▾ → 画质」里可切、立即生效、记住选择，URL ?gfx= 只临时强制。
// 用法：node tools/e2e-gfx.mjs [--root <项目父目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, headed: { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'wt', 'projects-gfx'));
mkdirSync(root, { recursive: true });
const name = 'gfx-e2e-' + Date.now();
const pwDir = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);
let failures = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✕ ') + msg); if (!ok) failures++; };

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-gfx', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const created = await call('project_create', { name, dir: root });
const project = path.join(root, name);
const opened = await call('project_open', { path: project });
const url = opened.data?.url;
if (!created.ok || !url) throw new Error('新建/打开项目失败：' + JSON.stringify(created) + JSON.stringify(opened));

// 模拟 WorkBuddy 预览面板的软件渲染环境（SwiftShader）
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--use-angle=swiftshader', '--disable-features=WebGPU', '--force-device-scale-factor=1.65'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
const stats = () => page.evaluate(() => { const s = window.__aige.state().stats, d = window.__aige.device(); return { gfxMode: s.gfxMode, lowGfx: s.lowGfx, software: s.software, gpu: s.gpu, canvas: d.canvas, ratio: d.pixelRatio, stored: localStorage.getItem('aige.gfx') }; });
const wait = async (fn) => { await page.waitForFunction(fn, null, { timeout: 15000 }); };
const choose = async (mode) => { await page.getByRole('button', { name: '视口 ▾' }).click(); await page.locator('[data-gfx="' + mode + '"]').click(); await page.waitForTimeout(300); };

await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode);

console.log('1. 默认（软件渲染 → 自动低画质）');
let a = await stats();
check(a.gfxMode === 'auto' && a.software === true && a.lowGfx === true, 'auto 模式检测到软件渲染并自动低画质：' + a.gpu);
check(a.canvas[0] * a.canvas[1] <= 160000 * 1.05, '画布在 16 万像素预算内：' + a.canvas.join('×'));
check(await page.locator('.tag', { hasText: '画质：' }).count() === 1, '状态栏显示当前画质');

console.log('2. 菜单切到正常画质（立即生效）');
await choose('normal');
let b = await stats();
check(b.gfxMode === 'normal' && b.lowGfx === false, 'stats 变为 normal / lowGfx=false');
check(b.canvas[0] * b.canvas[1] > a.canvas[0] * a.canvas[1] * 2, '画布分辨率恢复：' + a.canvas.join('×') + ' → ' + b.canvas.join('×'));
check(b.ratio > a.ratio, 'renderer 的 pixelRatio 提高：' + a.ratio + ' → ' + b.ratio);
check(b.stored === 'normal', '选择写入 localStorage');

console.log('3. 刷新后记住选择（软件渲染下不再自动降画质）');
await page.reload();
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode);
let c = await stats();
check(c.gfxMode === 'normal' && c.software === true && c.lowGfx === false, '刷新后仍是正常画质（用户选择优先）');
check(c.canvas[0] === b.canvas[0], '画布尺寸一致');

console.log('4. 切到低画质 / 切回自动');
await choose('low');
let d = await stats();
check(d.gfxMode === 'low' && d.lowGfx === true && d.canvas[0] < c.canvas[0], '手动低画质立即生效：' + d.canvas.join('×'));
await choose('auto');
let e = await stats();
check(e.gfxMode === 'auto' && e.lowGfx === true, 'auto 在软件渲染下回到低画质');

console.log('5. URL ?gfx= 只临时强制，不覆盖用户选择');
await choose('normal');
await page.goto(url + '&noguide=1&gfx=low');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode);
let f = await stats();
check(f.lowGfx === true && f.stored === 'normal', '?gfx=low 强制生效，localStorage 仍是 normal');
check(errors.length === 0, '编辑器页面 0 个未捕获错误' + (errors.length ? '：' + errors.slice(0, 2).join(' | ') : ''));

await browser.close();
await client.close();
try { const s = JSON.parse(readFileSync(path.join(project, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
console.log(failures ? '失败 ' + failures + ' 项' : '全部通过（项目 ' + project + '）');
process.exit(failures ? 1 : 0);
