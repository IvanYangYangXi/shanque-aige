// 画质与渲染调度自测（docs/05 第 3.0 节）：Edge 用 SwiftShader 模拟软件渲染，走真实 MCP 新建项目并打开编辑器。
// 验证：默认正常画质；三档可切且立即生效并记住；编辑视图静止时按需渲染（与画质档位无关）；
// 软件渲染下阴影贴图按后端能力降尺寸；不再有「复制地址到浏览器打开」提示；URL ?gfx= 只临时强制。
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
const stats = () => page.evaluate(() => {
  const s = window.__aige.state().stats, d = window.__aige.device(), g = window.__aige.gfx();
  return { gfxMode: s.gfxMode, lowGfx: s.lowGfx, software: s.software, gpu: s.gpu, canvas: d.canvas, ratio: d.pixelRatio, stored: localStorage.getItem('aige.gfx'), shadowMapSize: g?.shadowMapSize, draws: g?.draws, msaaSamples: g?.msaaSamples };
});
const wait = async (fn) => { await page.waitForFunction(fn, null, { timeout: 15000 }); };
const choose = async (mode) => { await page.getByRole('button', { name: '视口 ▾' }).click(); await page.locator('[data-gfx="' + mode + '"]').click(); await page.waitForTimeout(300); };
const moveMouse = async () => {
  const box = await page.locator('canvas').first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  for (let i = 0; i < 12; i++) { await page.mouse.move(x + i * 3, y + i * 2); await page.waitForTimeout(30); }
};

await page.goto(url + '&noguide=1');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode && !!window.__aige?.gfx());
await page.waitForTimeout(600);

console.log('1. 默认正常画质（不因为软件渲染自动降级）');
let a = await stats();
check(a.gfxMode === 'normal' && a.software === true && a.lowGfx === false, '默认 normal / 软件渲染下仍不是低画质：' + a.gpu);
check(a.canvas[0] * a.canvas[1] > 160000 * 2, '画布按设备分辨率：' + a.canvas.join('×'));
check(a.shadowMapSize === 512, '软件渲染下阴影贴图降到 512²（有显卡时 2048²）：' + a.shadowMapSize);
check(a.msaaSamples === 4, '正常画质保留 MSAA 4× 抗锯齿（软件渲染下也一样）：samples=' + a.msaaSamples);
check(await page.locator('.tag', { hasText: '画质：' }).count() === 1, '状态栏显示当前画质');
check(await page.getByText('复制地址到浏览器打开').count() === 0, '不再提示「复制地址到浏览器打开」');

console.log('2. 正常画质静止时按需渲染（不每帧重画）');
await page.waitForTimeout(1100);
const idle0 = (await stats()).draws;
await page.waitForTimeout(1200);
const idle1 = (await stats()).draws;
check(idle1 - idle0 <= 3, '静止 1.2 秒只画 ' + (idle1 - idle0) + ' 帧（保底每秒一次）');
const busyRatio = await (async () => {
  const box = await page.locator('canvas').first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  for (let i = 0; i < 6; i++) { await page.mouse.move(x + i * 3, y + i * 2); await page.waitForTimeout(30); }
  return (await stats()).ratio;
})();
check(busyRatio < a.ratio * 0.8, '交互期间动态分辨率临时降采样：' + a.ratio + ' → ' + busyRatio);
await moveMouse();
const moved = (await stats()).draws;
check(moved - idle1 >= 5, '有输入后恢复逐帧绘制：+' + (moved - idle1) + ' 帧');
await page.waitForTimeout(900);
const rested = await stats();
check(Math.abs(rested.ratio - a.ratio) < 0.01, '停下后立即恢复完整分辨率：' + rested.ratio);

console.log('3. 菜单切到低画质（立即生效）');
await choose('low');
let b = await stats();
check(b.gfxMode === 'low' && b.lowGfx === true, 'stats 变为 low / lowGfx=true');
check(b.canvas[0] * b.canvas[1] <= 160000 * 1.05, '画布降到 16 万像素预算内：' + a.canvas.join('×') + ' → ' + b.canvas.join('×'));
check(b.ratio < a.ratio, 'renderer 的 pixelRatio 降低：' + a.ratio + ' → ' + b.ratio);
check(b.stored === 'low', '选择写入 localStorage');
check(b.msaaSamples === 4, '切档不重建 WebGL 上下文，MSAA 4× 保持一致');

console.log('4. 刷新后记住选择');
await page.reload();
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode);
let c = await stats();
check(c.gfxMode === 'low' && c.lowGfx === true, '刷新后仍是低画质（用户选择优先）');
check(c.canvas[0] === b.canvas[0], '画布尺寸一致');

console.log('5. 切回正常画质（菜单只有两档）');
await choose('normal');
let d = await stats();
check(d.gfxMode === 'normal' && d.lowGfx === false, '正常画质档立即生效');
await page.waitForTimeout(800); // 菜单点击也算输入，等交互期动态分辨率结束
let d2 = await stats();
check(d2.canvas[0] === a.canvas[0], '交互期结束后恢复完整分辨率：' + d2.canvas.join('×'));
await page.getByRole('button', { name: '视口 ▾' }).click();
const items = await page.locator('[data-gfx]').evaluateAll((ns) => ns.map((n) => n.getAttribute('data-gfx')));
check(JSON.stringify(items) === JSON.stringify(['normal', 'low']), '菜单只有正常画质 / 低画质两档：' + items.join(', '));
await page.getByRole('button', { name: '视口 ▾' }).click();

console.log('6. URL ?gfx= 只临时强制，不覆盖用户选择');
await choose('normal');
await page.goto(url + '&noguide=1&gfx=low');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode);
let f = await stats();
check(f.lowGfx === true && f.stored === 'normal', '?gfx=low 强制生效，localStorage 仍是 normal');
await page.goto(url + '&noguide=1&gfx=auto');
await page.waitForSelector('.conn.open', { timeout: 30000 });
await wait(() => !!window.__aige?.state().stats.gfxMode);
check((await stats()).gfxMode === 'normal', '不再有 auto 档：?gfx=auto 被忽略，回到默认正常画质');
check(errors.length === 0, '编辑器页面 0 个未捕获错误' + (errors.length ? '：' + errors.slice(0, 2).join(' | ') : ''));

await browser.close();
await client.close();
try { const s = JSON.parse(readFileSync(path.join(project, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
console.log(failures ? '失败 ' + failures + ' 项' : '全部通过（项目 ' + project + '）');
process.exit(failures ? 1 : 0);
