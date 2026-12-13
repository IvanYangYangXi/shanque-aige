// 2d 车道自测（docs/10、docs/14；真实 MCP stdio + Playwright 打开编辑器页面，本机 Edge）：
// project_create(template=platformer-2d) → script_check 0 错误 → 编辑器自动进入 2D 视图（正交、Tilemap 带贴图、精灵）→ editor_view 截图
// → tilemap_edit 画一段地面（一个事务）+ editor_undo → 编辑器里用鼠标在视口拖一笔 Tilemap 笔刷（一个事务）→ run_start
// → 运行中改图块（脚本同款 tilemap.set）碰撞和画面即时更新 → run_input 跑跳到终点 → run_eval 校验收集数和结算 → sim_run 20 局（Bot runner）。
// 用法：node tools/e2e-2d.mjs [--root <项目父目录>] [--name p2d-e2e] [--sim-runs 20] [--playwright <playwright-core 目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-2d') },
  name: { type: 'string', default: 'p2d-e2e' },
  'sim-runs': { type: 'string', default: '20' },
  playwright: { type: 'string', default: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core' },
  headed: { type: 'boolean', default: false },
} });
const SIM_RUNS = Number(values['sim-runs']);
const { chromium } = createRequire(import.meta.url)(values.playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; return cond; };
const t0 = Date.now();

const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const projName = values.name + '-' + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const dir = path.join(root, projName);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-2d', version: '0.1.0' });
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
const waitRows = async (pred, ms = 4000) => { const end = Date.now() + ms; let r; while (Date.now() < end) { r = await levelRows(); if (pred(r)) return r; await sleep(100); } return r; };
const levelRows = async () => { const doc = JSON.parse(await fs.readFile(sceneFile, 'utf8')); const lv = doc.entities.find((e) => e.name === 'Level'); return lv.components.Tilemap.layers[0].rows; };
const saveShot = async (img, file) => { if (img?.data) await fs.writeFile(path.join(dir, '.aige', file), Buffer.from(img.data, 'base64')); };
let browser = null;

try {
  const tools = (await client.listTools()).tools;
  check(tools.some((t) => t.name === 'tilemap_edit'), 'MCP 有 tilemap_edit（共 ' + tools.length + ' 个工具）');
  check(JSON.stringify(tools.find((t) => t.name === 'project_create')?.inputSchema ?? {}).includes('platformer-2d'), 'project_create 的模板可选 platformer-2d');
  check(JSON.stringify(tools.find((t) => t.name === 'sdk_docs')?.inputSchema ?? {}).includes('"2d"'), 'sdk_docs 有 topic=2d');

  console.log('1. 新建 2D 项目');
  const created = await call('project_create', { name: projName, displayName: '2D 平台跳跃自测', template: 'platformer-2d' });
  check(created.ok, 'project_create(template=platformer-2d)' + (created.ok ? '' : '：' + JSON.stringify(created.error)));
  const pj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
  check(pj.dimension === '2d' && pj.pixelsPerUnit === 16, 'project.json：dimension=2d、pixelsPerUnit=16');
  const docs = await call('sdk_docs', { topic: '2d' });
  check(docs.ok && docs.data.markdown.includes('tilemap_edit') && docs.data.markdown.includes('physics2d.move'), 'sdk_docs(topic=2d)：格式、tilemap_edit、脚本 API');
  const comps = await call('sdk_docs', { topic: 'components' });
  check(['Sprite', 'SpriteAnimator', 'Tilemap', 'Camera2D', 'Parallax', 'RigidBody2D', 'Collider2D', 'CharacterController2D'].every((c) => comps.data?.markdown?.includes('## ' + c)), '组件文档里有 8 个 2D 组件');
  const assets = await call('asset_search', { type: 'tileset' });
  const tsAsset = assets.data?.items?.[0];
  check(assets.ok && tsAsset?.type === 'tileset', '资产库识别图块集（tileset）：' + tsAsset?.path);
  const tex = await call('asset_search', { type: 'texture', limit: 20 });
  const metas = await Promise.all((tex.data?.items ?? []).map((a) => fs.readFile(path.join(dir, a.path + '.meta'), 'utf8').then(JSON.parse).catch(() => null)));
  check(tex.ok && metas.length >= 7 && metas.every((m) => m?.import?.texture?.filter === 'nearest' && m.import.texture.compress === 'none'), '像素风贴图：' + metas.length + ' 张，导入设置 nearest、不压缩（不生成有损 KTX2）');

  console.log('2. 脚本');
  const sc = await call('script_check', {});
  check(sc.ok && sc.data.errors === 0 && sc.data.warnings === 0, 'script_check 0 错误 0 警告' + (sc.data?.errors || sc.data?.warnings ? JSON.stringify(sc.data.diagnostics.slice(0, 3)) : ''));
  check(['PlayerControl', 'Coin', 'Patrol', 'Goal'].every((c) => sc.data?.components?.includes(c)), '玩法组件：PlayerControl、Coin、Patrol、Goal');
  const pv = await call('project_validate', {});
  check(pv.ok && pv.data.errors === 0, 'project_validate 0 错误');

  console.log('3. 编辑器 2D 视图');
  const open = await call('project_status', {});
  browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(created.data.url ?? open.data.url);
  await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__aige.twoD.tilemaps()[0]?.textured, null, { timeout: 15000 }).catch(() => {});
  const st2 = await page.evaluate(() => window.__aige.twoD.state());
  check(st2.enabled && st2.project2D && st2.ppu === 16, '2D 项目打开时自动进入正交 2D 视图（pixelsPerUnit 16）');
  const tms = await page.evaluate(() => window.__aige.twoD.tilemaps());
  check(tms.length === 1 && tms[0].tiles > 400 && tms[0].textured && tms[0].meshes > 5, 'Tilemap 按 16×16 区块合成网格：' + tms[0]?.tiles + ' 个图块、' + tms[0]?.meshes + ' 个网格，带图块集贴图');
  const nSprites = await page.evaluate(() => window.__aige.twoD.sprites());
  check(nSprites >= 25, '精灵：' + nSprites + ' 个');
  const view = await call('editor_view', { camera: '2d', maxSize: 1280 });
  check(view.ok && view.data.view2d && view.images.length > 0, 'editor_view(camera=2d) 截图（2D 视图，视野 ' + view.data?.view2d?.viewH?.toFixed(1) + ' 米）');
  await saveShot(view.images[0], 'e2e-2d-editor.png');

  console.log('4. tilemap_edit 和撤销');
  const before = await levelRows();
  const te = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'fill', rect: [14, 5, 19, 5], tile: 3 }, { op: 'set', cells: [[14, 6, 9], [19, 6, 9]] }], label: '画一段砖块平台' });
  check(te.ok && te.data.changedCells === 8 && te.data.txn, 'tilemap_edit：一次调用 8 格，一个事务 ' + te.data?.txn);
  const after = await waitRows((r) => r.y5 !== before.y5);
  check(after.y5?.includes('3 3 3 3 3 3') && after.y6?.includes('9'), '场景文件按行更新（y5、y6 两行变化）');
  check(Object.keys(after).filter((k) => after[k] !== before[k]).length === 2, 'diff 友好：只改了 2 行');
  await page.waitForFunction((n) => window.__aige.twoD.tilemaps()[0]?.tiles === n, tms[0].tiles + 8, { timeout: 8000 }).catch(() => {});
  check((await page.evaluate(() => window.__aige.twoD.tilemaps()[0]?.tiles)) === tms[0].tiles + 8, '编辑器视口实时更新（+8 个图块）');
  const bad = await call('tilemap_edit', { entity: 'Level', ops: [{ op: 'set', cells: [[0, 9, 99]] }] });
  check(!bad.ok && bad.error?.code === 'VALIDATION_FAILED', '图块序号超出图块集范围被拒绝：' + bad.error?.message);
  const und = await call('editor_undo', { txn: te.data.txn });
  check(und.ok && JSON.stringify(await waitRows((r) => JSON.stringify(r) === JSON.stringify(before))) === JSON.stringify(before), 'editor_undo 撤销后场景文件恢复');

  console.log('5. 编辑器里拖一笔 Tilemap 笔刷');
  const histIds = await page.evaluate(() => window.__aige.state().history.map((h) => h.id));
  await page.evaluate(() => { window.__aige.twoD.setView(6, 4, 14); window.__aige.twoD.set({ tool: 'brush', tile: 9, layer: 0 }); });
  await page.waitForTimeout(200);
  const pts = await page.evaluate(() => [2.5, 3.5, 4.5, 5.5, 6.5].map((x) => window.__aige.twoD.toClient(x, 4.5)));
  await page.mouse.move(pts[0][0], pts[0][1]);
  await page.mouse.down();
  for (const p of pts.slice(1)) { await page.mouse.move(p[0], p[1], { steps: 3 }); await sleep(30); }
  await page.mouse.up();
  await page.waitForFunction((ids) => window.__aige.state().history.some((h) => !ids.includes(h.id)), histIds, { timeout: 8000 }).catch(() => {});
  await sleep(300);
  const fresh = await page.evaluate((ids) => window.__aige.state().history.filter((h) => !ids.includes(h.id)), histIds);
  const rowsBrush = await waitRows((r) => !!r.y4);
  check(rowsBrush.y4?.includes('9 9 9 9 9'), '笔刷画了 5 格（场景文件 y4 行）：' + rowsBrush.y4);
  check(fresh.length === 1 && /笔刷/.test(fresh[0]?.label ?? '') && fresh[0]?.source !== 'ai', '一笔 = 一个事务（用户）：' + JSON.stringify(fresh.map((h) => h.label + '/' + h.source)));
  await page.evaluate(() => window.__aige.twoD.set({ tool: 'none' }));
  const u2 = await call('editor_undo', {});
  check(u2.ok && !(await waitRows((r) => !r.y4)).y4, '撤销这一笔');

  console.log('6. 运行');
  // 暂停启动：run_input(realtime=false) 推进，两次输入之间游戏不走（结果可复现）
  const rs = await call('run_start', { paused: true });
  check(rs.ok, 'run_start（paused）');
  await page.waitForFunction(() => window.__aige.twoD.playTilemaps().length === 1, null, { timeout: 15000 }).catch(() => {});
  await call('run_input', { steps: [{ do: 'wait', seconds: 0.5 }], realtime: false });
  const sp0 = await ev("[get('Player','Transform').pos[1], get('Player','PlayerControl').coyote]");
  check(Math.abs(sp0?.[0]) < 0.05, '玩家落在 Tilemap 地面上（y=' + sp0?.[0]?.toFixed(3) + '）');
  // 运行中改图块：在 (3, 3) 放一块铁箱，向下的射线马上打到它；再挖掉
  const tv0 = await page.evaluate(() => window.__aige.twoD.playTilemaps()[0]);
  await page.evaluate(() => window.__aige.twoD.playSetTile('Level', 3, 3, 9, 'ground'));
  await call('run_input', { steps: [{ do: 'wait', seconds: 0.05 }], realtime: false });
  const hit = await page.evaluate(() => window.__aige.twoD.playRaycast([3.5, 10], [0, -1], 20));
  await page.waitForTimeout(150);
  const tv1 = await page.evaluate(() => window.__aige.twoD.playTilemaps()[0]);
  check(hit && Math.abs(hit.point[1] - 4) < 0.01, '运行中 tilemap.set：碰撞下一个固定步就更新（射线打到 y=' + hit?.point?.[1]?.toFixed(2) + '）');
  check(tv1.tiles === tv0.tiles + 1 && tv1.version > tv0.version, '运行中改图块：画面重建（图块 ' + tv0.tiles + ' → ' + tv1.tiles + '）');
  const lay = await ev("get('Level','Tilemap').layers[0].rows.y3");
  check(typeof lay === 'string' && lay.includes('9'), 'run_eval 读到写回组件的格子：y3 = ' + lay);
  await page.evaluate(() => window.__aige.twoD.playSetTile('Level', 3, 3, -1, 'ground'));

  // 跑跳到终点：每 0.1 秒读一次状态，按关卡布局（台阶、坑、尖刺）和史莱姆位置决定起跳（按住跳跃键 0.3 秒）
  const JUMP_AT = [[10.4, 11.4], [19.2, 20.4], [44.9, 46.2], [53.2, 54.4], [55.4, 56.4], [68.8, 70.2]];
  let done = false, steps = 0;
  for (; steps < 400 && !done; steps++) {
    const s = await ev("[get('Player','Transform').pos, get('Player','PlayerControl').coyote > 0.05, get('Player','PlayerControl').done, query('Patrol').map(e => e.Transform.pos)]");
    if (!s) break;
    const [[px, py], grounded, fin, slimes] = s;
    if (fin) { done = true; break; }
    const jump = grounded && (JUMP_AT.some(([a, b]) => px >= a && px <= b) || slimes.some((q) => q[0] > px && q[0] - px < 2.6 && Math.abs(q[1] - py) < 1));
    const r = await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [1, 0], seconds: jump ? 0.3 : 0.1, also: jump ? { jump: 'hold' } : undefined }], realtime: false });
    if (!r.ok) { console.log('    run_input 失败：' + JSON.stringify(r.error).slice(0, 200)); break; }
  }
  const res = await ev("({ pc: get('Player','PlayerControl'), goal: get('Goal','Goal'), coins: count('Coin'), pos: get('Player','Transform').pos, metrics })");
  check(res?.pc?.done && res?.goal?.reached, 'run_input 跑跳到终点（' + steps + ' 段输入，用时 ' + res?.pc?.time?.toFixed(1) + ' 秒，失误 ' + res?.pc?.deaths + ' 次）');
  check(res?.pc?.coins >= 8 && res.pc.coins + res.coins === res.pc.total, 'run_eval 校验收集数：' + res?.pc?.coins + ' / ' + res?.pc?.total + '（场上剩 ' + res?.coins + '）');
  check(res?.metrics?.outcome === 'win', 'metrics.finish("win")');
  const ob = await call('run_observe', { screenshot: true });
  check(ob.ok && (ob.data.scriptErrors?.length ?? 0) === 0, 'run_observe：0 个脚本错误');
  await saveShot(ob.images?.[0], 'e2e-2d-game.png');
  const uiSnap = await page.evaluate(() => window.__aige.state().playing && document.querySelector('.game-ui, [data-ui-screen]')?.textContent);
  check(!uiSnap || /到达终点/.test(uiSnap) || /金币/.test(uiSnap), 'HUD 显示（ui/hud.ui.json 绑定）');
  await call('run_stop', {});

  console.log('7. 无头模拟');
  const sim = await call('sim_run', { runs: SIM_RUNS, duration: 90, bot: { name: 'runner' } });
  let job = sim.data?.job;
  for (let i = 0; i < 300 && job?.status === 'running'; i++) { await sleep(1000); job = (await call('job_status', { job_id: job.id })).data?.job; }
  const sum = job?.result?.summary;
  check(job?.status === 'done' && sum?.runs === SIM_RUNS, 'sim_run ' + SIM_RUNS + ' 局（Bot runner）完成，用时 ' + job?.durationMs + 'ms');
  check(sum?.outcomes?.win?.count === SIM_RUNS, 'Bot 通关率 ' + (sum?.outcomes?.win?.rate ?? 0) * 100 + '%，平均 ' + sum?.duration?.mean + ' 秒');
  check(sum?.totals?.coins?.mean >= 8 && (sum?.scriptErrors?.length ?? 0) === 0, '平均收集 ' + sum?.totals?.coins?.mean + ' 枚金币，0 个脚本错误');
  check(pageErrors.length === 0, '页面 0 个未捕获错误' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join('；') : ''));
} catch (e) {
  check(false, '异常：' + (e.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  await client.close().catch(() => {});
  try { const s = JSON.parse(await fs.readFile(path.join(dir, '.aige/session.json'), 'utf8')); process.kill(s.pid); } catch { /* Core 已退出 */ }
}
console.log((failures ? '失败 ' + failures + ' 项，' : '全部通过，') + '通过 ' + passes + ' 项，用时 ' + ((Date.now() - t0) / 1000).toFixed(0) + ' 秒。项目：' + dir);
process.exit(failures ? 1 : 0);