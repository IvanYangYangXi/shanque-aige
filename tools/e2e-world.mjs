// world 车道自测：真实 MCP（stdio）+ Playwright（本机 Edge）打开编辑器页面。
// 新建大场景 → terrain_edit → foliage_scatter → 摆物体/区域/样条 → navmesh_bake（job_status 轮询）→ 编辑器流式加载截图 → 运行（高度场碰撞、流式加载、寻路、导航代理）→ 撤销
// 用法：node tools/e2e-world.mjs --root <项目父目录> [--backend webgl2] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, backend: { type: 'string' }, headed: { type: 'boolean' }, playwright: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-world'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (!cond) failures++; return cond; };

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-world', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const tools = (await client.listTools()).tools.map((t) => t.name);
check(['world_manage', 'terrain_edit', 'foliage_scatter', 'navmesh_bake', 'job_status'].every((t) => tools.includes(t)), 'MCP 工具已注册（共 ' + tools.length + ' 个）');

console.log('1. 新建项目和 4×4 大场景（256m×256m）');
const name = 'world-e2e-' + Date.now().toString(36);
const created = await call('project_create', { name, displayName: '野外自测' });
if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) process.exit(1);
const dir = created.data.path;
const w = await call('world_manage', { action: 'create', name: 'wild', chunks: [4, 4], chunkSize: 64, noise: { amount: 5, scale: 70, seed: 3 } });
check(w.ok && w.data.chunks === 16 && w.data.bounds.max[0] === 128, 'world_manage create：16 块，范围 ' + JSON.stringify(w.data?.bounds));
const S = 'scenes/wild/scene.json';
const cf = await call('world_manage', { action: 'configure', set: { streaming: { loadRadius: 80, unloadRadius: 110 } }, label: '流式半径' });
check(cf.ok && cf.data.streaming.loadRadius === 80, 'world_manage configure：加载半径 80m、卸载半径 110m（滞回 30m），txn=' + cf.txn);

console.log('2. terrain_edit：堆山、压平、平滑、绘制图层（一个事务）');
const te = await call('terrain_edit', { label: '山和平台', ops: [
  { op: 'raise', center: [50, 40], radius: 30, amount: 16, falloff: 0.9 },
  { op: 'flatten', region: { min: [-40, -40], max: [10, 10] }, height: 1, strength: 1, falloff: 0.2 },
  { op: 'smooth', center: [50, 40], radius: 34, strength: 0.6 },
  { op: 'paint', center: [50, 40], radius: 22, layer: 2, strength: 1, falloff: 0.4 },
  { op: 'paint', points: [[-100, 60], [-40, 20], [0, 0], [60, -60]], radius: 4, layer: 1, strength: 1 },
] });
check(te.ok && te.data.heightRange[1] > 14, 'terrain_edit：' + (te.ok ? te.data.chunks.length + ' 块，高度 ' + te.data.heightRange.join('～') + 'm，txn=' + te.txn : JSON.stringify(te.error)));
const bad = await call('terrain_edit', { ops: [{ op: 'paint', center: [0, 0], layer: 9 }] });
check(!bad.ok && bad.error.code === 'VALIDATION_FAILED', '非法图层被拒绝：' + bad.error?.details?.[0]?.reason);

console.log('3. foliage_scatter：定义 5 种植被，按坡度/高度/图层规则布置');
const fs1 = await call('foliage_scatter', {
  types: [{ id: 'oak', mesh: 'tree' }, { id: 'pine', mesh: 'pine' }, { id: 'bush', mesh: 'bush' }, { id: 'grass', mesh: 'grass' }, { id: 'stone', mesh: 'rock' }],
  rules: [
    { type: 'oak', density: 0.012, slope: [0, 18], minSpacing: 4, seed: 1 },
    { type: 'pine', density: 0.03, layer: { index: 2, min: 0.5 }, minSpacing: 3, seed: 2 },
    { type: 'bush', density: 0.03, slope: [0, 25], seed: 3 },
    { type: 'grass', density: 0.4, region: { min: [-60, -60], max: [60, 60] }, slope: [0, 20], seed: 4 },
    { type: 'stone', density: 0.008, slope: [10, 60], seed: 5 },
  ],
});
check(fs1.ok && fs1.data.total > 5000, 'foliage_scatter：共 ' + fs1.data?.total + ' 株（' + (fs1.data?.results ?? []).map((r) => r.type + ' ' + r.placed).join('，') + '）');

console.log('4. scene_edit：静态物体（自动分区块）、玩家、相机、区域、样条');
const props = Array.from({ length: 40 }, (_, i) => ({ op: 'create', name: 'Crate_' + i, components: { Transform: { pos: [-100 + (i % 10) * 22, 3, -100 + Math.floor(i / 10) * 50], rot: [0, i * 17, 0] }, Primitive: { shape: 'box', size: [2, 2, 2], color: '#9c7a54' }, Collider: {} } }));
const ed = await call('scene_edit', { label: '野外布置', ops: [
  ...props,
  { op: 'create', name: 'Player', tags: ['player'], components: { Transform: { pos: [-20, 8, -20] }, Primitive: { shape: 'capsule', size: [0.8, 1.8, 0.8], color: '#3a86ff' }, RigidBody: { type: 'dynamic', lockRotation: true }, Collider: {} } },
  { op: 'create', name: 'Walker', components: { Transform: { pos: [-10, 2, -10] }, Primitive: { shape: 'cylinder', size: [0.8, 1.8, 0.8], color: '#ff006e' } } },
  { op: 'create', name: 'GameCam', components: { Transform: { pos: [-20, 40, 25], rot: [-50, 0, 0] }, Camera: { fov: 55, far: 800 } } },
  { op: 'create', name: 'Camp', components: { Transform: { pos: [-20, 0, -20] }, RegionVolume: { shape: 'box', size: [16, 20, 16], kind: 'location', label: '营地' } } },
  { op: 'create', name: 'Road', components: { Transform: { pos: [0, 0, 0] }, Spline: { points: [[-100, 1, 60], [-40, 1, 20], [0, 1, 0], [60, 1, -60]], width: 4 } } },
] });
check(ed.ok && ed.data.changed.length === 45, 'scene_edit：45 个实体，txn=' + ed.txn);
await sleep(600);
const chunkFiles = existsSync(path.join(dir, 'scenes/wild/chunks')) ? await fs.readdir(path.join(dir, 'scenes/wild/chunks')) : [];
check(chunkFiles.length >= 8, '静态物体按位置写进 ' + chunkFiles.length + ' 个区块文件');
const main = JSON.parse(await fs.readFile(path.join(dir, S), 'utf8'));
check(main.entities.some((e) => e.name === 'Player') && !main.entities.some((e) => e.name.startsWith('Crate_')), 'scene.json 只放常驻实体（玩家、相机、区域、样条、灯光）');

console.log('5. navmesh_bake（job）+ job_status 轮询');
const nb = await call('navmesh_bake', {});
check(nb.ok && nb.data.job.status === 'running', 'navmesh_bake 返回 job_id=' + nb.data?.job?.id);
let job = nb.data.job;
const t0 = Date.now();
for (let i = 0; i < 120 && job.status === 'running'; i++) { const r = await call('job_status', { job_id: job.id, wait_ms: 2000 }); job = r.data.job; if (job.status === 'running') console.log('    … ' + job.progress + '% ' + job.message); }
const st = job.result?.stats;
check(job.status === 'done' && st?.tiles > 0, '烘焙完成（' + (Date.now() - t0) + 'ms，worker=' + job.result?.worker + '）：' + JSON.stringify(st ?? job.error));
check(st?.coverage > 0.5 && st?.largestIslandRatio > 0.8, '覆盖率 ' + st?.coverage + '，孤岛 ' + st?.islands + '，最大连通区占比 ' + st?.largestIslandRatio);
const info = await call('world_manage', { action: 'info' });
check(info.ok && info.data.navmesh && info.data.navmesh.stale === false, 'world_manage info：导航网格未过期，植被 ' + info.data?.foliageTotal + ' 株');

console.log('6. 打开编辑器页面（Playwright + Edge）：流式加载、截图');
const open = await call('project_open', { path: dir });
const { chromium } = createRequire(import.meta.url)(values.playwright ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core');
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-precise-memory-info'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(open.data.url + (values.backend ? '&backend=' + values.backend : ''));
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0 && window.__aige.state().scene === 'scenes/wild/scene.json', null, { timeout: 30000 });
await page.waitForFunction(() => (window.__aige.world.stats()?.edit?.loaded ?? 0) >= 6, null, { timeout: 30000 });
const es = await page.evaluate(() => window.__aige.world.stats().edit);
check(es.loaded >= 6 && es.loaded < 16, '编辑器按相机位置流式加载：已加载 ' + es.loaded + '/16 块，植被可见 ' + es.foliageVisible + '/' + es.foliageTotal + '，地形 ' + es.terrainTriangles + ' 三角形');
const backend = await page.evaluate(() => window.__aige.state().stats.backend);
const v1 = await call('editor_view', { camera: 'topdown', screenshot: true });
check(v1.ok && v1.images.length === 1, '编辑器截图（' + backend + '）：' + v1.data?.screenshot?.absPath);
if (v1.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-world-editor.png'), Buffer.from(v1.images[0].data, 'base64'));
const nodes = await page.evaluate(() => { const s = window.__aige.state(); return s.doc.entities.filter((e) => e.name.startsWith('Crate_')).map((e) => window.__aige.nodeShown(e.id)); });
check(nodes.some((x) => x === true) && nodes.some((x) => x === null), '静态物体跟随区块：' + nodes.filter((x) => x).length + ' 个已显示，' + nodes.filter((x) => x === null).length + ' 个所在区块未加载');

console.log('7. 地形撤销 → 编辑器收到 terrain.changed 并刷新');
const h0 = await page.evaluate(() => window.__aige.world.heightAt(50, 40));
const und = await call('editor_undo', { action: 'undo', txn: te.txn });
await sleep(800);
const h1 = await page.evaluate(() => window.__aige.world.heightAt(50, 40));
check(und.ok && h0 > 10 && h1 < h0 - 5, '撤销地形：山顶高度 ' + h0?.toFixed(2) + ' → ' + h1?.toFixed(2) + '（撤销到 ' + te.txn + ' 为止，含之后的植被和摆放）');
await call('editor_undo', { action: 'redo', txn: ed.txn });
await sleep(800);
const h2 = await page.evaluate(() => window.__aige.world.heightAt(50, 40));
check(Math.abs(h2 - h0) < 0.01, '重做恢复：' + h2?.toFixed(2));

console.log('8. 运行：高度场碰撞、流式加载、寻路 API、导航代理');
const run = await call('run_start', {});
check(run.ok, 'run_start');
await sleep(3000);
const obs = await call('run_observe', { screenshot: true, state: { components: ['Transform'] } });
check(obs.ok && obs.images.length === 1 && obs.data.screenshot.view === 'game', '运行时截图：' + obs.data?.screenshot?.absPath);
if (obs.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-world-game.png'), Buffer.from(obs.images[0].data, 'base64'));
const player = obs.data.state.entities.find((e) => e.name === 'Player');
const ground = await page.evaluate(() => window.__aige.world.heightAt(-20, -20));
check(player && Math.abs(player.components.Transform.pos[1] - (ground + 0.9)) < 0.4, '玩家落在地形上（高度场碰撞）：y=' + player?.components.Transform.pos[1].toFixed(2) + '，地面 ' + ground.toFixed(2));
const ps = await page.evaluate(() => window.__aige.world.stats().play);
check(ps && ps.loaded >= 4, '运行时流式加载：' + ps?.loaded + ' 块，植被可见 ' + ps?.foliageVisible + '，区块加载 ' + JSON.stringify(ps?.chunkLoadMs));
const path1 = await page.evaluate(() => window.__aige.world.findPath([-20, 1, -20], [40, 1, -40]));
check(Array.isArray(path1) && path1.length >= 2, '寻路 findPath：' + (path1 ? path1.length + ' 个路点，终点 ' + path1.at(-1).map((n) => n.toFixed(1)).join(',') : 'null'));
const nav = await page.evaluate(() => window.__aige.world.nav());
check(nav && nav.tiles > 0, '运行时导航：' + JSON.stringify(nav));
// 导航代理：通过 core 的后端插槽（SDK 的 navigation.addAgent / moveTo 用的同一个）
const walkerId = await page.evaluate(() => window.__aige.state().doc.entities.find((e) => e.name === 'Walker').id);
const okMove = await page.evaluate((id) => window.__aige.world.agentMoveTo(id, [10, 1, -30]), walkerId);
await sleep(4000);
const ag = await page.evaluate((id) => window.__aige.world.agent(id), walkerId);
const obs2 = await call('run_observe', { screenshot: false, state: { ids: [walkerId], components: ['Transform'] } });
const wpos = obs2.data.state.entities[0]?.components.Transform.pos;
check(okMove && wpos && Math.hypot(wpos[0] - 10, wpos[2] + 30) < Math.hypot(-10 - 10, -10 + 30) - 5, '导航代理（crowd）向目标移动：' + wpos?.map((n) => n.toFixed(1)).join(',') + '，速度 ' + ag?.velocity.map((n) => n.toFixed(1)).join(','));
const regionLog = obs2.data.logs.find((l) => l.msg.includes('进入区域 营地：Player'));
check(!!regionLog, '区域进入事件：' + (regionLog?.msg ?? '没有收到'));
const errs = obs2.data.logs.filter((l) => l.level === 'error');
check(errs.length === 0, '运行日志 0 报错' + (errs.length ? '：' + errs.map((l) => l.msg).join(' | ') : ''));
await call('run_stop');

console.log('页面错误：' + (errors.length ? errors.slice(0, 5).join('\n') : '无'));
check(errors.length === 0, '页面 0 报错');
await browser.close();
await client.close();
console.log('\n项目目录：' + dir);
console.log(failures ? '\n失败 ' + failures + ' 项' : '\n全部通过');
process.exit(failures ? 1 : 0);
