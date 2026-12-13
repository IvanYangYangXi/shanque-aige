// 临时性能诊断：Edge + SwiftShader 下量各画质档静止 / 拖动的帧率，找出每帧开销来源。
// 用法：node tools/prof-gfx.mjs [url 附加参数...]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.join(engine, '..', 'wt', 'projects-gfx');
mkdirSync(root, { recursive: true });
const name = 'gfx-prof-' + Date.now();
const pwDir = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-prof-gfx', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const project = path.join(root, name);
await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: project });
const url = opened.data?.url;
if (!url) throw new Error('打开项目失败');

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--disable-features=WebGPU', '--force-device-scale-factor=1.65'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const extra = process.argv.slice(2).join('');
await page.goto(url + '&noguide=1' + extra);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => !!window.__aige?.state().stats.gfxMode, null, { timeout: 15000 });
await page.waitForTimeout(2000);

const info = () => page.evaluate(() => {
  const s = window.__aige.state().stats, d = window.__aige.device();
  return { gfxMode: s.gfxMode, lowGfx: s.lowGfx, software: s.software, canvas: d.canvas, ratio: d.pixelRatio, entities: window.__aige.state().doc?.entities.length };
});

// 采样 rAF 间隔：反映主线程是否被绘制阻塞
const sample = (ms) => page.evaluate((duration) => new Promise((resolve) => {
  const ts = []; let last = performance.now(); const start = last;
  const tick = (now) => { ts.push(now - last); last = now; if (now - start < duration) requestAnimationFrame(tick); else {
    const v = ts.slice(2).sort((a, b) => a - b);
    const q = (p) => Math.round(v[Math.min(v.length - 1, Math.floor(v.length * p))] * 10) / 10;
    resolve({ fps: Math.round(v.length * 1000 / v.reduce((a, b) => a + b, 0)), p50: q(0.5), p99: q(0.99), frames: v.length });
  } };
  requestAnimationFrame(tick);
}), ms);

const choose = async (mode) => { await page.getByRole('button', { name: '视口 ▾' }).click(); await page.locator('[data-gfx="' + mode + '"]').click(); await page.waitForTimeout(500); };
const drag = async (ms) => {
  const box = await page.locator('canvas').first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down({ button: 'right' });
  const step = () => page.mouse.move(x + Math.random() * 30 - 15, y + Math.random() * 30 - 15);
  const p = sample(ms);
  const until = Date.now() + ms;
  while (Date.now() < until) { await step(); await page.waitForTimeout(16); }
  const r = await p; await page.mouse.up({ button: 'right' });
  return r;
};

console.log('URL 附加参数：' + (extra || '（默认）'));
for (const mode of ['normal', 'low', 'auto']) {
  await choose(mode);
  const st = await info();
  const idle = await sample(2500);
  const moving = await drag(2500);
  console.log(mode.padEnd(7), '画质', JSON.stringify(st), '\n        静止', JSON.stringify(idle), '\n        拖动', JSON.stringify(moving));
}

await browser.close();
await client.close();
try { const s = JSON.parse(readFileSync(path.join(project, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
