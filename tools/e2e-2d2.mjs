// 2d2 车道自测（docs/14、docs/04 第 15 节；真实 MCP stdio + Playwright 打开编辑器页面和 Web 构建，本机 Edge）：
// 模板内容（规则图块、斜坡、摆锤关节、金币触发器）→ tilemap_edit 的 rule / random → 编辑器：精灵合批统计、选中退出合批、规则笔刷一笔一个事务、
// 动画片段编辑器（新建片段、点帧追加、拖动排序、fps，每次一个事务，撤销）→ scene_edit 改片段 → 运行：摆锤绕枢轴摆动、碰撞事件收金币
// → sim_run 20 局 → 2D 工作流检查（Bot 通关、Tilemap 碰撞、出生点到终点可达，没有导航类 unavailable）
// → 精灵压测（2000 个动画精灵，perf_profile 对比合批开 / 关的 Draw Call 和帧率）→ Web 构建：静态服务打开、能跑能跳、像素风贴图 nearest。
// 用法：node tools/e2e-2d2.mjs [--root <项目父目录>] [--sprites 2000] [--sim-runs 20] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { createReadStream, promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-2d2') },
  name: { type: 'string', default: 'p2d2-e2e' },
  sprites: { type: 'string', default: '2000' },
  'sim-runs': { type: 'string', default: '20' },
  playwright: { type: 'string', default: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core' },
  headed: { type: 'boolean', default: false },
} });
const N_SPRITES = Number(values.sprites), SIM_RUNS = Number(values['sim-runs']);
const { chromium } = createRequire(import.meta.url)(values.playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; return cond; };
const t0 = Date.now();
const numbers = {};

const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const projName = values.name + '-' + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const dir = path.join(root, projName);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-2d2', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 900000 });
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  let j; try { j = JSON.parse(text); } catch { j = { ok: false, error: { code: 'MCP_INPUT', message: text } }; }
  j.images = r.content.filter((c) => c.type === 'image');
  return j;
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error).slice(0, 300)); return r.ok ? r.data.value : undefined; };
const sceneFile = path.join(dir, 'scenes/main.scene.json');
const readScene = async () => JSON.parse(await fs.readFile(sceneFile, 'utf8'));
const levelRows = async (layer = 0) => (await readScene()).entities.find((e) => e.name === 'Level').components.Tilemap.layers[layer].rows;
const waitFor = async (fn, pred, ms = 5000) => { const end = Date.now() + ms; let r; while (Date.now() < end) { r = await fn(); if (pred(r)) return r; await sleep(100); } return r; };
const rowCells = (s) => { const m = /^\s*(-?\d+)\s*:(.*)$/.exec(s ?? ''); if (!m) return []; let x = Number(m[1]); const out = []; for (const tok of m[2].trim().split(/\s+/)) { if (tok !== '.') out.push([x, Number(tok)]); x++; } return out; };
const tileAt = (rows, x, y) => rowCells(rows['y' + y]).find(([cx]) => cx === x)?.[1] ?? -1;

function serve(dirAbs) {
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm' };
  const srv = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const abs = path.join(dirAbs, rel.endsWith('/') ? rel + 'index.html' : rel);
    try { const st = await fs.stat(abs); res.writeHead(200, { 'content-type': MIME[path.extname(abs)] ?? 'application/octet-stream', 'content-length': st.size }); createReadStream(abs).pipe(res); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port + '/', close: () => srv.close() })));
}

/** 截图里相邻像素完全相同的比例（最近点采样放大的像素图很高，线性过滤会糊成渐变） */
async function crispness(page, buf, rect) {
  return page.evaluate(async ({ b64, rect }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const [x0, y0, w, h] = rect.map((v, i) => Math.round(v * (i % 2 ? img.height : img.width)));
    const d = g.getImageData(x0, y0, w, h).data;
    let same = 0, total = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) { const i = (y * w + x) * 4, j = i + 4; total++; if (d[i] === d[j] && d[i + 1] === d[j + 1] && d[i + 2] === d[j + 2]) same++; }
    return same / Math.max(1, total);
  }, { b64: buf.toString('base64'), rect });
}

let browser = null;
try {
  console.log('1. 模板：规则图块、斜坡、摆锤关节、金币触发器');
  const created = await call('project_create', { name: projName, displayName: '2D 第二轮自测', template: 'platformer-2d' });
  check(created.ok, 'project_create(template=platformer-2d)' + (created.ok ? '' : '：' + JSON.stringify(created.error)));
  const tsRec = (await call('asset_search', { type: 'tileset' })).data.items[0];
  const ts = JSON.parse(await fs.readFile(path.join(dir, tsRec.path), 'utf8'));
  check(ts.rules?.[0]?.name === 'grass' && ts.rules[0].template === '16' && ts.rules[0].tiles.length === 16, '图块集有规则图块 grass（16 格模板）');
  check(ts.tiles['32']?.shape === 'slopeRight' && ts.tiles['33']?.shape === 'slopeLeft', '图块集有斜坡图块（slopeRight / slopeLeft）');
  const doc0 = await readScene();
  const ground0 = doc0.entities.find((e) => e.name === 'Level').components.Tilemap.layers[0].rows;
  const ruleTiles = Object.values(ground0).flatMap((r) => rowCells(r).map(([, t]) => t)).filter((t) => t >= 16 && t <= 31).length;
  check(ruleTiles > 300 && tileAt(ground0, 11, 0) === 32 && tileAt(ground0, 56, 1) === 32, '关卡地形用规则图块拼接（' + ruleTiles + ' 格），有 3 处斜坡');
  const mace = doc0.entities.find((e) => e.name === 'Mace');
  check(mace?.components.Joint2D?.type === 'revolute' && mace.components.RigidBody2D?.type === 'dynamic', '摆锤：dynamic 刚体 + Joint2D(revolute)');
  const coins = doc0.entities.filter((e) => e.components.Coin);
  check(coins.length === 17 && coins.every((c) => c.components.Collider2D?.sensor), '17 枚金币都有仅触发碰撞体（碰撞事件收集）');
  const sc = await call('script_check', {});
  check(sc.ok && sc.data.errors === 0 && sc.data.warnings === 0, 'script_check 0 错误 0 警告');

  console.log('2. tilemap_edit：规则图块、随机笔刷');
  const r1 = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'rule', rule: 'grass', rect: [100, 10, 104, 12] }], label: '规则图块画一块地' });
  check(r1.ok && r1.data.changedCells === 15, 'rule rect：15 格一个事务' + (r1.ok ? '' : '：' + JSON.stringify(r1.error)));
  let rows = await waitFor(() => levelRows(), (r) => !!r.y12);
  check(tileAt(rows, 102, 11) === 31 && tileAt(rows, 100, 10) === 16 + 1 + 2 && tileAt(rows, 104, 12) === 16 + 4 + 8, '按掩码选图块：中心 31、左下角 19、右上角 28');
  const r2 = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'rule', rule: 'grass', cells: [[102, 11]], erase: true }] });
  rows = await waitFor(() => levelRows(), (r) => tileAt(r, 102, 11) === -1);
  check(r2.ok && tileAt(rows, 102, 12) === 16 + 2 + 8 && tileAt(rows, 101, 11) === 16 + 1 + 4 + 8, '擦掉中心：周围按新邻居重新拼接');
  const bad = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'rule', rule: 'lava', cells: [[0, 20]] }] });
  check(!bad.ok && bad.error.code === 'VALIDATION_FAILED' && /grass/.test(bad.error.message), '规则不存在时报错并列出现有规则');
  const r3 = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'fill', layer: 'deco', rect: [100, 20, 119, 20], random: [[6, 3], [7, 1]] }] });
  const deco = await waitFor(() => levelRows(2), (r) => !!r.y20);
  const decoTiles = rowCells(deco.y20).map(([, t]) => t);
  check(r3.ok && decoTiles.length === 20 && decoTiles.every((t) => t === 6 || t === 7) && decoTiles.includes(6) && decoTiles.includes(7), '随机笔刷 fill：20 格按权重混合 6 / 7（' + decoTiles.filter((t) => t === 6).length + ' 个 6）');
  for (const tx of [r3, r2, r1]) await call('editor_undo', { txn: tx.data.txn });
  rows = await waitFor(() => levelRows(), (r) => !r.y12);
  check(!rows.y12 && !rows.y10, '撤销三次后恢复');

  console.log('3. 编辑器：精灵合批、规则笔刷、动画片段编辑器');
  browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(created.data.url ?? (await call('project_status', {})).data.url);
  await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__aige.twoD.tilemaps()[0]?.textured, null, { timeout: 15000 }).catch(() => {});
  await sleep(500);
  const bs = await page.evaluate(() => ({ n: window.__aige.twoD.sprites(), b: window.__aige.twoD.batches().editor }));
  check(bs.b && bs.b.instances === bs.n && bs.b.groups < bs.n / 2, '编辑视图精灵合批：' + bs.n + ' 个精灵 → ' + bs.b?.groups + ' 个合批网格');
  numbers.editorBatches = bs;
  const coinId = coins[0].id;
  await page.evaluate((id) => window.__aige.twoD.select([id]), coinId);
  await sleep(300);
  const bs2 = await page.evaluate(() => window.__aige.twoD.batches().editor);
  check(bs2.instances === bs.n - 1, '选中的精灵退出合批、自己画（描边用）：合批实例 ' + bs.n + ' → ' + bs2.instances);
  await page.evaluate(() => window.__aige.twoD.select([]));
  // 规则笔刷：选 grass，在视口里拖一笔
  const hist0 = await page.evaluate(() => window.__aige.state().history.map((h) => h.id));
  await page.evaluate(() => { window.__aige.twoD.setView(6, 6, 14); window.__aige.twoD.set({ tool: 'brush', rule: 'grass', random: null, layer: 0 }); });
  await sleep(200);
  const pts = await page.evaluate(() => [2.5, 3.5, 4.5, 5.5].map((x) => window.__aige.twoD.toClient(x, 6.5)));
  await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down();
  for (const p of pts.slice(1)) { await page.mouse.move(p[0], p[1], { steps: 3 }); await sleep(30); }
  await page.mouse.up();
  await page.waitForFunction((ids) => window.__aige.state().history.some((h) => !ids.includes(h.id)), hist0, { timeout: 8000 }).catch(() => {});
  const fresh = await page.evaluate((ids) => window.__aige.state().history.filter((h) => !ids.includes(h.id)), hist0);
  rows = await waitFor(() => levelRows(), (r) => !!r.y6);
  check(fresh.length === 1 && /规则图块 grass/.test(fresh[0]?.label ?? ''), '规则笔刷一笔 = 一个事务：' + fresh.map((h) => h.label).join('、'));
  check(tileAt(rows, 2, 6) === 16 + 2 && tileAt(rows, 3, 6) === 16 + 2 + 8 && tileAt(rows, 5, 6) === 16 + 8, '笔刷按规则拼接（两端是端头，中间是横条）：' + rows.y6);
  await page.evaluate(() => window.__aige.twoD.set({ tool: 'none', rule: null }));
  await call('editor_undo', {});
  // 动画片段编辑器
  await page.evaluate((id) => window.__aige.twoD.openAnim(id), coinId);
  await page.waitForSelector('[data-testid=anim-editor]', { timeout: 5000 });
  const clipsOf = async () => (await readScene()).entities.find((e) => e.id === coinId).components.SpriteAnimator.clips;
  const h1 = await page.evaluate(() => window.__aige.state().history.map((h) => h.id));
  await page.click('[data-testid=anim-add-clip]');
  let clips = await waitFor(clipsOf, (c) => c.length === 2);
  check(clips.length === 2 && clips[1].name === 'clip', '动画编辑器：新建片段（写进场景文件）');
  await sleep(300);
  for (const f of [3, 1]) { await page.click('[data-testid=anim-sheet] .anim-cell >> nth=' + f); await waitFor(clipsOf, (c) => c[1].frames.includes(f)); await sleep(150); }
  clips = await clipsOf();
  check(JSON.stringify(clips[1].frames) === '[0,3,1]', '点击图集里的帧追加到片段：' + JSON.stringify(clips[1].frames));
  await page.dragAndDrop('[data-testid=anim-strip] .anim-cell >> nth=0', '[data-testid=anim-strip] .anim-cell >> nth=2');
  clips = await waitFor(clipsOf, (c) => c[1].frames[0] !== 0);
  check(JSON.stringify(clips[1].frames) === '[3,1,0]', '拖动排序：' + JSON.stringify(clips[1].frames));
  await page.fill('[data-testid=anim-fps]', '15');
  await page.press('[data-testid=anim-fps]', 'Enter');
  clips = await waitFor(clipsOf, (c) => c[1].fps === 15);
  check(clips[1].fps === 15, '改 fps = 15');
  const newTx = await waitFor(() => page.evaluate((ids) => window.__aige.state().history.filter((h) => !ids.includes(h.id)).map((h) => h.label), h1), (l) => l.length >= 5, 4000);
  check(newTx.length === 5 && newTx.every((l) => l.startsWith('动画：')), '5 次修改 = 5 个事务：' + newTx.join('、'));
  await call('editor_undo', {});
  clips = await waitFor(clipsOf, (c) => c[1].fps !== 15);
  check(clips[1].fps === 8 && JSON.stringify(clips[1].frames) === '[3,1,0]', '撤销一次：只撤回 fps');
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 450);
  // MCP 也能改片段（scene_edit）
  const se = await call('scene_edit', { ops: [{ op: 'update', id: coinId, set: { 'components.SpriteAnimator.clips': [{ name: 'spin', frames: [0, 1, 2, 3], fps: 12, loop: true, events: [{ frame: 0, name: 'shine' }] }] } }], label: 'AI 改金币动画' });
  clips = await waitFor(clipsOf, (c) => c.length === 1 && c[0].fps === 12);
  check(se.ok && clips.length === 1 && clips[0].events[0]?.name === 'shine', 'scene_edit 改 SpriteAnimator.clips（一个事务，带帧事件）');
  const seBad = await call('scene_edit', { ops: [{ op: 'update', id: coinId, set: { 'components.SpriteAnimator.clips': [{ name: 'x', frames: [] }] } }], label: '坏片段' });
  check(!seBad.ok && seBad.error.code === 'VALIDATION_FAILED', '片段没有帧时被拒绝：' + (seBad.error?.details?.[0]?.reason ?? seBad.error?.message));

  console.log('4. 运行：摆锤关节、碰撞事件收金币、斜坡');
  const rs = await call('run_start', { paused: true });
  check(rs.ok, 'run_start（paused）');
  await page.waitForFunction(() => window.__aige.twoD.playTilemaps().length === 1, null, { timeout: 15000 }).catch(() => {});
  const piv = [27, 6.5];
  const samples = [];
  for (let i = 0; i < 6; i++) { await call('run_input', { steps: [{ do: 'wait', seconds: 0.25 }], realtime: false }); samples.push(await ev("get('Mace','Transform').pos")); }
  const dists = samples.map((p) => Math.hypot(p[0] - piv[0], p[1] - piv[1]));
  check(dists.every((d) => Math.abs(d - 2.6) < 0.08) && Math.max(...samples.map((p) => p[0])) - Math.min(...samples.map((p) => p[0])) > 1.5, '摆锤绕枢轴 (27, 6.5) 摆动：半径 ' + dists.map((d) => d.toFixed(2)).join(' / ') + '，x 范围 ' + Math.min(...samples.map((p) => p[0])).toFixed(1) + '～' + Math.max(...samples.map((p) => p[0])).toFixed(1));
  const c0 = await ev("count('Coin')");
  await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [1, 0], seconds: 1.3 }], realtime: false });
  const c1 = await ev("count('Coin')");
  const enters = (await ev("events('aige.collision2d.enter').map(e => [e.data.a.name, e.data.b.name])"))?.map((p) => [...p].sort().join('+'));
  check(c0 - c1 >= 3 && enters?.some((p) => /Coin\d+\+Player/.test(p)), '碰撞事件收金币：场上 ' + c0 + ' → ' + c1 + '，事件 ' + (enters ?? []).filter((p) => /Coin/.test(p)).join('、'));
  // 原地跳一下：离开地面发 exit、落地发 enter（Tilemap 的碰撞属于 Level 实体）
  await call('run_input', { steps: [{ do: 'hold', action: 'jump', seconds: 0.15 }, { do: 'wait', seconds: 0.8 }], realtime: false });
  const land = (await ev("[events('aige.collision2d.exit').map(e => [e.data.a.name, e.data.b.name]), events('aige.collision2d.enter').map(e => [e.data.a.name, e.data.b.name])]")) ?? [[], []];
  const has = (list) => list.some((p) => p.includes('Level') && p.includes('Player'));
  check(has(land[0]) && has(land[1]), '跳起落地：玩家和 Tilemap（Level）先发离开、再发进入');
  const pc = await ev("get('Player','PlayerControl').coins");
  check(pc === c0 - c1, 'PlayerControl.coins = ' + pc);
  await call('run_stop', {});

  console.log('5. 无头模拟和 2D 工作流检查');
  const sim = await call('sim_run', { runs: SIM_RUNS, duration: 90, bot: { name: 'runner' } });
  let job = sim.data?.job;
  for (let i = 0; i < 300 && job?.status === 'running'; i++) { await sleep(1000); job = (await call('job_status', { job_id: job.id })).data?.job; }
  const sum = job?.result?.summary;
  numbers.sim = { runs: sum?.runs, win: sum?.outcomes?.win?.rate, mean: sum?.duration?.mean, coins: sum?.totals?.coins?.mean, ms: job?.durationMs };
  check(sum?.outcomes?.win?.count === SIM_RUNS && (sum?.scriptErrors?.length ?? 0) === 0, 'sim_run ' + SIM_RUNS + ' 局 Bot 通关率 ' + (sum?.outcomes?.win?.rate ?? 0) * 100 + '%（斜坡、摆锤、碰撞事件金币），平均 ' + sum?.duration?.mean + ' 秒、' + sum?.totals?.coins?.mean + ' 枚金币');
  const st1 = await call('project_status', {});
  const wf = st1.data.workflow ?? st1.data;
  const checks1 = wf.checks ?? st1.data.workflow?.checks ?? [];
  const byId = (list, id) => list.find((c) => c.id === id);
  check(byId(checks1, 'bot-clear')?.status === 'pass' && byId(checks1, 'scripts-ok')?.status === 'pass', '核心玩法检查：Bot 通关 pass（' + byId(checks1, 'bot-clear')?.detail + '）、脚本 0 错误 pass');
  check(!checks1.some((c) => c.status === 'unavailable'), '没有 unavailable 的检查项：' + checks1.map((c) => c.id + '=' + c.status).join('、'));
  const go = await call('workflow_update', { action: 'goto', stage: 'level', reason: 'e2e：看关卡检查' });
  const st2 = await call('project_status', {});
  const checks2 = (st2.data.workflow ?? st2.data).checks ?? [];
  check(go.ok && byId(checks2, 'tilemap-collision')?.status === 'pass' && byId(checks2, 'spawn-to-goal')?.status === 'pass', '关卡检查：Tilemap 碰撞 pass、出生点到终点可达 pass（' + byId(checks2, 'spawn-to-goal')?.detail + '）');
  check(!checks2.some((c) => /nav/.test(c.kind)), '2D 项目没有导航类检查');
  // 挖一个 9 格宽的坑：可达性检查 fail
  const pit = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'erase', layer: 'ground', rect: [74, -4, 84, 0] }] });
  const st3 = await call('project_status', {});
  const reach3 = byId((st3.data.workflow ?? st3.data).checks ?? [], 'spawn-to-goal');
  check(reach3?.status === 'fail', '挖掉 74～84 的地面后可达性 fail：' + reach3?.detail);
  await call('editor_undo', { txn: pit.data.txn });
  await call('workflow_update', { action: 'goto', stage: 'core-gameplay', reason: 'e2e：回到原阶段' });

  console.log('6. 精灵压测：' + N_SPRITES + ' 个动画精灵');
  const texs = (await call('asset_search', { type: 'texture', limit: 20 })).data.items;
  const tex = (n) => texs.find((a) => a.path.endsWith(n + '.png')).guid;
  const kinds = [[tex('coin'), [4, 1], [0, 1, 2, 3]], [tex('slime'), [2, 1], [0, 1]], [tex('player'), [4, 2], [2, 3, 4, 5]], [tex('flag'), [2, 1], [0, 1]]];
  const mk = await call('scene_manage', { action: 'create', path: 'scenes/stress.scene.json', empty: true });
  check(mk.ok, 'scene_manage 新建压测场景' + (mk.ok ? '' : '：' + JSON.stringify(mk.error)));
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const ops = [{ op: 'create', name: 'Cam', components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Camera2D: { height: 40, zoom: 1, follow: '', main: true, pixelSnap: false } } }];
  for (let i = 0; i < N_SPRITES; i++) {
    const [g, grid, frames] = kinds[i % 4];
    ops.push({ op: 'create', name: 'S' + i, components: { Transform: { pos: [Math.round((rnd() * 70 - 35) * 100) / 100, Math.round((rnd() * 38 - 19) * 100) / 100, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Sprite: { texture: g, grid, size: [0.8, 0.8], pivot: [0.5, 0.5], sortingLayer: i % 2 ? 'front' : 'default', order: Math.floor(rnd() * 5) }, SpriteAnimator: { clips: [{ name: 'a', frames, fps: 6 + (i % 7), loop: true, events: [] }], clip: 'a', playing: true, speed: 1 } } });
  }
  for (let i = 0; i < ops.length; i += 1000) {
    const r = await call('scene_edit', { scene: 'scenes/stress.scene.json', ops: ops.slice(i, i + 1000), label: '压测精灵 ' + i });
    if (!r.ok) { check(false, 'scene_edit 压测精灵：' + JSON.stringify(r.error).slice(0, 300)); break; }
  }
  const sw = await call('scene_manage', { action: 'switch', path: 'scenes/stress.scene.json' });
  await page.waitForFunction((n) => window.__aige.twoD.sprites() >= n, N_SPRITES, { timeout: 60000 }).catch(() => {});
  check(sw.ok && (await page.evaluate(() => window.__aige.twoD.sprites())) >= N_SPRITES, '编辑器打开压测场景（' + N_SPRITES + ' 个精灵）');
  const perfOf = async () => {
    const p = await call('perf_profile', { scene: 'scenes/stress.scene.json', tiers: ['T3'], seconds: 4, warmup: 1.5 });
    let job = p.data?.job;
    for (let i = 0; i < 60 && job && job.status === 'running'; i++) job = (await call('job_status', { job_id: job.id, wait_ms: 5000 })).data?.job;
    const res = job?.result ?? p.data;
    const t = res?.tiers?.[0] ?? res?.results?.[0] ?? null;
    if (!t) console.log('    perf_profile：' + JSON.stringify(job ?? p).slice(0, 800));
    else if (!numbers.perfKeys) { numbers.perfKeys = Object.keys(t); console.log('    perf_profile 字段：' + JSON.stringify(t).slice(0, 500)); }
    return t;
  };
  const on = await perfOf();
  const playBatches = await page.evaluate(() => window.__aige.twoD.batches());
  await page.evaluate(() => window.__aige.twoD.setBatching(false));
  const off = await perfOf();
  await page.evaluate(() => window.__aige.twoD.setBatching(true));
  const dc = (t) => t?.drawCalls ?? t?.report?.drawCalls;
  const fps = (t) => t?.fps ?? t?.frameTime?.fps ?? t?.report?.frameTime?.fps;
  const pick = (t) => ({ drawCalls: dc(t), fps: fps(t), avgMs: t?.frameTime?.avg, p99: t?.frameTime?.p99, renderMs: t?.renderMs, logicMs: t?.logicMs });
  numbers.stress = { sprites: N_SPRITES, on: pick(on), off: pick(off), playBatches };
  console.log('    压测数字：' + JSON.stringify(numbers.stress));
  check(dc(on) > 0 && dc(on) <= 40, '合批开：Draw Call ' + dc(on) + '（4 张贴图 × 2 个排序层 = 8 组精灵 + 背景等）');
  check(dc(off) >= dc(on) * 20, '合批关（对比）：Draw Call ' + dc(off) + '（视野外的被视锥剔除）');
  check(fps(on) >= 55, '合批开：' + N_SPRITES + ' 个动画精灵 ' + fps(on) + ' fps（Edge，T3）');
  await call('scene_manage', { action: 'switch', path: 'scenes/main.scene.json' });

  console.log('7. Web 构建（2D）');
  const b = await call('project_build', {});
  check(b.ok, 'project_build：' + (b.data ? b.data.files + ' 个文件，' + (b.data.bytes / 1048576).toFixed(2) + ' MB' : JSON.stringify(b.error)));
  const srv = await serve(b.data.outDir);
  const wp = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const webErrors = [];
  wp.on('pageerror', (e) => webErrors.push(String(e)));
  wp.on('console', (m) => { if (m.type() === 'error') webErrors.push(m.text()); });
  await wp.goto(srv.url);
  await wp.waitForFunction(() => window.__aigePlayer?.stats().running && window.__aigePlayer.stats().frame > 60, null, { timeout: 30000 });
  await sleep(800);
  const pos = async () => (await wp.evaluate(() => window.__aigePlayer.snapshot({ components: ['Transform'] }).entities.find((e) => e.name === 'Player').components.Transform.pos));
  const p0 = await pos();
  await wp.keyboard.down('ArrowRight'); await sleep(1200); await wp.keyboard.up('ArrowRight');
  const p1 = await pos();
  check(p1[0] - p0[0] > 3, 'Web 版能跑：按住 → 1.2 秒，x ' + p0[0].toFixed(2) + ' → ' + p1[0].toFixed(2));
  await wp.keyboard.down('Space');
  let top = p1[1];
  for (let i = 0; i < 8; i++) { await sleep(60); top = Math.max(top, (await pos())[1]); }
  await wp.keyboard.up('Space');
  check(top - p1[1] > 1.2, 'Web 版能跳：最高升起 ' + (top - p1[1]).toFixed(2) + ' 米');
  const filt = await wp.evaluate(() => { const v = window.__aigePlayer.runtime().session.view.twoD; const sp = [...v.sprites.values()].filter((r) => r.tex); const tm = [...v.tilemaps.values()].filter((t) => t.tex); return { sprites: sp.length, nearest: sp.filter((r) => r.tex.magFilter === 1003 && r.tex.minFilter === 1003).length, tiles: tm.length, tilesNearest: tm.filter((t) => t.tex.magFilter === 1003).length, batches: v.batcher.stats }; });
  check(filt.sprites > 20 && filt.nearest === filt.sprites && filt.tiles === filt.tilesNearest && filt.tiles > 0, '像素风贴图都是最近点采样：精灵 ' + filt.nearest + ' / ' + filt.sprites + '、图块集 ' + filt.tilesNearest + ' / ' + filt.tiles + '；合批 ' + JSON.stringify(filt.batches));
  const shot = await wp.screenshot({ path: path.join(dir, '.aige/e2e-2d2-web.png') });
  const crisp = await crispness(wp, shot, [0.05, 0.62, 0.9, 0.3]);
  numbers.webCrisp = crisp;
  check(crisp > 0.6, '画面像素不糊：地面区域相邻像素相同的比例 ' + (crisp * 100).toFixed(0) + '%（线性过滤会明显变低）');
  check(webErrors.length === 0, 'Web 版 0 报错' + (webErrors.length ? '：' + webErrors.slice(0, 3).join(' | ') : ''));
  await wp.close(); srv.close();
  check(pageErrors.length === 0, '编辑器页面 0 个未捕获错误' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join('；') : ''));
} catch (e) {
  check(false, '异常：' + (e.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  await client.close().catch(() => {});
  try { const s = JSON.parse(await fs.readFile(path.join(dir, '.aige/session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
}
console.log('数字：' + JSON.stringify(numbers));
console.log((failures ? '失败 ' + failures + ' 项，' : '全部通过，') + '通过 ' + passes + ' 项，用时 ' + ((Date.now() - t0) / 1000).toFixed(0) + ' 秒。项目：' + dir);
process.exit(failures ? 1 : 0);