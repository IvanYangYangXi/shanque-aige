// PoC-2 野外压测（docs/10 第 2 节、docs/11）：256m×256m 地形 + 4 层贴图绘制 + 约 2 万株植被 + 约 3000 个静态物体 + 50 个导航代理。
// 通过真实 MCP 建场景，Playwright（本机 Edge）打开编辑器，测编辑器和运行时的帧时间（平均、P99）、Draw Call、JS 堆内存、区块加载耗时、导航烘焙耗时；
// 再按 T0 档的植被密度 0.3 倍测一遍。用法：node tools/poc2-world.mjs --root <项目父目录> [--backend webgl2] [--headed] [--project <已建好的项目目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, backend: { type: 'string' }, headed: { type: 'boolean' }, project: { type: 'string' }, seconds: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-world'));
const secs = Number(values.seconds ?? 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-poc2', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  if (!body.ok) throw new Error(name + '：' + JSON.stringify(body.error));
  return body;
};
const report = { at: new Date().toISOString() };
let dir = values.project ? path.resolve(values.project) : null;
if (!dir) {
  const t0 = Date.now();
  dir = (await call('project_create', { name: 'poc2-' + Date.now().toString(36), displayName: 'PoC-2 野外压测' })).data.path;
  await call('world_manage', { action: 'create', name: 'wild', chunks: [4, 4], noise: { amount: 6, scale: 60, seed: 11 } });
  await call('terrain_edit', { label: '地形', ops: [
    { op: 'raise', center: [60, 50], radius: 35, amount: 18, falloff: 0.9 },
    { op: 'raise', center: [-70, -60], radius: 25, amount: 10, falloff: 0.9 },
    { op: 'noise', region: { min: [-128, -128], max: [128, 128] }, amount: 1.5, scale: 12, seed: 5, falloff: 0 },
    { op: 'paint', center: [60, 50], radius: 25, layer: 2, strength: 1 },
    { op: 'paint', center: [-70, -60], radius: 18, layer: 2, strength: 1 },
    { op: 'paint', points: [[-120, 80], [-40, 20], [0, 0], [80, -90]], radius: 3, layer: 1, strength: 1 },
    { op: 'paint', region: { min: [80, -128], max: [128, -60] }, layer: 3, strength: 1, falloff: 0.3 },
  ] });
  const f = await call('foliage_scatter', {
    types: [{ id: 'oak', mesh: 'tree' }, { id: 'pine', mesh: 'pine' }, { id: 'bush', mesh: 'bush' }, { id: 'grass', mesh: 'grass' }, { id: 'stone', mesh: 'rock' }],
    rules: [
      { type: 'oak', density: 0.02, slope: [0, 20], minSpacing: 3.5, seed: 1 },
      { type: 'pine', density: 0.04, layer: { index: 2, min: 0.4 }, minSpacing: 2.5, seed: 2 },
      { type: 'bush', density: 0.04, slope: [0, 28], seed: 3 },
      { type: 'grass', density: 0.26, slope: [0, 22], seed: 4 },
      { type: 'stone', density: 0.006, seed: 5 },
    ],
  });
  report.foliage = { total: f.data.total, byType: Object.fromEntries(f.data.results.map((r) => [r.type, r.placed])) };
  // 3000 个静态物体：分 6 批（每批一个事务）
  const shapes = ['box', 'cylinder', 'sphere', 'cone'];
  const colors = ['#9c7a54', '#7d8a96', '#b08968', '#6b705c', '#a5a58d'];
  let n = 0;
  for (let b = 0; b < 6; b++) {
    const ops = [];
    for (let i = 0; i < 500; i++, n++) {
      const x = ((n * 37.17) % 250) - 125, z = ((n * 91.31) % 250) - 125;
      const s = 0.6 + ((n * 13) % 10) / 6;
      ops.push({ op: 'create', name: 'Prop_' + n, components: { Transform: { pos: [x, 0, z], rot: [0, (n * 29) % 360, 0] }, Primitive: { shape: shapes[n % 4], size: [s, s * 1.4, s], color: colors[n % 5] }, ...(n % 3 === 0 ? { Collider: {} } : {}) } });
    }
    await call('scene_edit', { label: '静态物体 ' + (b + 1) + '/6', ops });
  }
  // 物体贴地：按地形高度修正 y（用 world_manage info 不够，这里简单抬到 terrain 上：再发一次 update）
  const agents = Array.from({ length: 50 }, (_, i) => ({ op: 'create', name: 'Agent_' + i, tags: ['agent'], components: { Transform: { pos: [-30 + (i % 10) * 6, 3, -30 + Math.floor(i / 10) * 6] }, Primitive: { shape: 'capsule', size: [0.7, 1.8, 0.7], color: '#ff006e' } } }));
  await call('scene_edit', { label: '50 个角色 + 相机', ops: [...agents, { op: 'create', name: 'GameCam', components: { Transform: { pos: [0, 60, 70], rot: [-45, 0, 0] }, Camera: { fov: 55, far: 1000 } } }] });
  report.buildMs = Date.now() - t0;
  const nb = await call('navmesh_bake', {});
  let job = nb.data.job;
  while (job.status === 'running') job = (await call('job_status', { job_id: job.id, wait_ms: 3000 })).data.job;
  report.navmesh = { ...job.result?.stats, durationMs: job.durationMs, worker: job.result?.worker, error: job.error };
}
const open = await call('project_open', { path: dir });
const { chromium } = createRequire(import.meta.url)('C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core');
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-precise-memory-info', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(open.data.url + (values.backend ? '&backend=' + values.backend : ''));
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0 && window.__aige.state().scene === 'scenes/wild/scene.json', null, { timeout: 60000 });
await page.waitForFunction(() => (window.__aige.world.stats()?.edit?.loaded ?? 0) >= 16, null, { timeout: 60000 });
report.backend = await page.evaluate(() => window.__aige.state().stats.backend + ' / ' + window.__aige.state().stats.gpu);

/** 采样 rAF 帧时间：平均 fps、P99 帧时间、最慢帧、JS 堆 */
async function measure(label, camPath) {
  if (camPath) await page.evaluate(([p, t]) => window.__aige.world.setCamera(p, t), camPath);
  await sleep(1500);
  const r = await page.evaluate(async (s) => {
    const d = [];
    let last = performance.now();
    await new Promise((res) => { const end = last + s * 1000; const f = (t) => { d.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
    d.sort((a, b) => a - b);
    const avg = d.reduce((a, b) => a + b, 0) / d.length;
    const mem = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
    return { frames: d.length, fps: Math.round(1000 / avg * 10) / 10, avgMs: Math.round(avg * 100) / 100, p99Ms: Math.round(d[Math.floor(d.length * 0.99)] * 100) / 100, maxMs: Math.round(d[d.length - 1] * 100) / 100, jsHeapMB: mem, render: window.__aige.world.renderInfo(), world: window.__aige.world.stats() };
  }, secs);
  console.log(label.padEnd(28), JSON.stringify({ fps: r.fps, p99Ms: r.p99Ms, maxMs: r.maxMs, heap: r.jsHeapMB, meshes: r.render?.visibleMeshes, instanced: r.render?.visibleInstanced }));
  return r;
}
report.editor = {
  overview: await measure('编辑器 全景俯视', [[0, 140, 160], [0, 0, 0]]),
  ground: await measure('编辑器 近地（2.5D）', [[-10, 25, 30], [0, 0, 0]]),
};
await call('run_start', {});
await sleep(2500);
await page.evaluate(() => {
  const s = window.__aige.state();
  const ids = s.doc.entities.filter((e) => e.name.startsWith('Agent_')).map((e) => e.id);
  ids.forEach((id, i) => window.__aige.world.agentMoveTo(id, [Math.cos(i) * 90, 1, Math.sin(i) * 90]));
});
report.runtime = { t3: await measure('运行 T3（密度 1.0）') };
await page.evaluate(() => window.__aige.world.setDensity(0.3));
report.runtime.t0Density = await measure('运行 T0 密度 0.3');
await page.evaluate(() => window.__aige.world.setDensity(1));
report.agents = await page.evaluate(() => window.__aige.world.nav());
await call('run_stop');
report.pageErrors = errors.slice(0, 5);
report.project = dir;
await fs.mkdir(path.join(dir, '.aige'), { recursive: true });
await fs.writeFile(path.join(dir, '.aige', 'poc2-report' + (values.backend ? '-' + values.backend : '') + '.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ backend: report.backend, foliage: report.foliage, navmesh: report.navmesh, buildMs: report.buildMs, agents: report.agents, chunkLoad: report.runtime.t3.world?.play?.chunkLoadMs, errors: report.pageErrors }, null, 1));
await browser.close();
await client.close();
process.exit(0);