// 临时诊断：区分「整机有显卡 / 页面拿到什么渲染器」「rAF 垂直同步天花板」「JS 逻辑 vs 光栅化」。
// 用法：node tools/prof-gpu.mjs <label> <URL 附加参数> -- <chromium args...>
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.join(engine, '..', 'wt', 'projects-gfx');
mkdirSync(root, { recursive: true });
const name = 'gfx-gpu-' + Date.now();
const pwDir = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
const { chromium } = createRequire(import.meta.url)(pwDir);

const sep = process.argv.indexOf('--');
const positional = sep < 0 ? process.argv.slice(2) : process.argv.slice(2, sep);
const label = positional[0] ?? 'default';
const extra = positional[1] ?? '';
const browserArgs = sep < 0 ? [] : process.argv.slice(sep + 1);

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-prof-gpu', version: '0.1.0' });
await client.connect(transport);
const call = async (n, args = {}) => { const r = await client.callTool({ name: n, arguments: args }); return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}'); };
const project = path.join(root, name);
await call('project_create', { name, dir: root });
const opened = await call('project_open', { path: project });
const url = opened.data?.url;
if (!url) throw new Error('打开项目失败');

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--force-device-scale-factor=1.65', ...browserArgs] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.goto(url + '&noguide=1' + extra);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => !!window.__aige?.gfx() && !!window.__aige?.state().stats.gpu, null, { timeout: 20000 });
await page.waitForTimeout(1200);

const info = () => page.evaluate(() => {
  const s = window.__aige.state().stats, g = window.__aige.gfx(), d = window.__aige.device();
  const rt = (g?.renderTimes ?? []).slice().sort((a, b) => a - b);
  const q = (p) => rt.length ? Math.round(rt[Math.min(rt.length - 1, Math.floor(rt.length * p))] * 100) / 100 : null;
  return { gpu: s.gpu, backend: s.backend, software: s.software, gfxMode: s.gfxMode, lowGfx: s.lowGfx, msaaSamples: g?.msaaSamples, shadowMapSize: g?.shadowMapSize, canvas: d.canvas, ratio: d.pixelRatio, renderN: rt.length, renderP50: q(0.5), renderP99: q(0.99), renderMax: q(1) };
});
const sample = (ms) => page.evaluate((duration) => new Promise((resolve) => {
  const ts = []; let last = performance.now(); const start = last;
  const tick = (now) => { ts.push(now - last); last = now; if (now - start < duration) requestAnimationFrame(tick); else {
    const v = ts.slice(2).sort((a, b) => a - b);
    const q = (p) => Math.round(v[Math.min(v.length - 1, Math.floor(v.length * p))] * 10) / 10;
    resolve({ fps: Math.round(v.length * 1000 / v.reduce((a, b) => a + b, 0)), p50: q(0.5), p99: q(0.99), frames: v.length });
  } };
  requestAnimationFrame(tick);
}), ms);
const drag = async (ms) => {
  const box = await page.locator('canvas').first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down({ button: 'right' });
  const p = sample(ms);
  const until = Date.now() + ms;
  while (Date.now() < until) { await page.mouse.move(x + Math.random() * 30 - 15, y + Math.random() * 30 - 15); await page.waitForTimeout(16); }
  const r = await p; await page.mouse.up({ button: 'right' });
  return r;
};

console.log('### ' + label + '  args=' + JSON.stringify(browserArgs) + '  url=' + (extra || '默认'));
console.log('环境 ' + JSON.stringify(await info()));
const idle = await sample(2000);
const moving = await drag(2500);
console.log('静止 ' + JSON.stringify(idle) + '\n拖动 ' + JSON.stringify(moving));
console.log('绘制 JS 耗时 ' + JSON.stringify(await info()));

await browser.close();
await client.close();
try { const s = JSON.parse(readFileSync(path.join(project, '.aige', 'session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
