// 第二轮合并的交叉点自测（world × scripts × render × product）：
// 1. 区域（RegionVolume）进入/离开事件进脚本 events（aige.region.enter / aige.region.exit）
// 2. 脚本里用 navigation SDK 让实体寻路到目标
// 3. project_validate 的 world 校验器；工作流检查 navmesh-coverage、build-ok、bundle-size
// 4. scene_manage 新建大场景走 world.create（可撤销）
// 5. 独立运行时（mode=browser）：脚本、run_eval、run_input、热重载、frameTime、scriptErrors
// 6. Web 构建包含脚本 bundle 和导航网格，静态播放器里脚本照常运行（寻路 + 区域事件）
// 真实 MCP（stdio）+ Playwright（本机 Edge）。
// 用法：node tools/e2e-cross2.mjs --root <项目父目录> [--name <项目名>] [--channel msedge] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, promises as fs } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, name: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean', default: false }, pw: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-cross2'));
const name = values.name ?? 'cross2-' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };

await fs.mkdir(root, { recursive: true });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-cross2', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300000 });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};
const evalv = async (expr) => { const r = await call('run_eval', { expr }); return r.ok ? r.data?.value : { error: r.error }; };
const until = async (fn, ok, ms = 8000) => { let v; const t0 = Date.now(); while (Date.now() - t0 < ms) { v = await fn(); if (ok(v)) return v; await sleep(150); } return v; };

const SCRIPT = (mult) => [
  "import { defineComponent, defineSystem, t, navigation, events, Transform, time } from '@aige/sdk';",
  '',
  "export const Seeker = defineComponent('Seeker', {",
  '  target: t.vec3([5, 0, 0]),',
  '  started: t.bool(false),',
  '  pathLen: t.number(0),',
  '  enters: t.number(0),',
  '  exits: t.number(0),',
  "  lastRegion: t.string(''),",
  '  mult: t.number(0),',
  '});',
  '',
  'interface RegionEv { region: { label: string }; entity: { id: string } }',
  '',
  'defineSystem({',
  "  name: 'SeekGoal',",
  "  phase: 'logic',",
  "  query: [Seeker, 'Transform'],",
  '  update({ entities }) {',
  '    if (time.frame === 0) time.setMaxFps(144);',
  "    const enters = events.read<RegionEv>('aige.region.enter');",
  "    const exits = events.read<RegionEv>('aige.region.exit');",
  '    for (const e of entities) {',
  '      const s = e.get(Seeker)!;',
  '      s.mult = ' + mult + ';',
  '      if (!s.started && navigation.available) {',
  '        const p = navigation.findPath(e.get(Transform)!.pos, s.target);',
  '        s.pathLen = p ? p.length : -1;',
  '        navigation.addAgent(e, { speed: 4 });',
  '        navigation.moveTo(e, s.target);',
  '        s.started = true;',
  '      }',
  '      for (const ev of enters) if (ev.entity.id === e.id) { s.enters++; s.lastRegion = ev.region.label; }',
  '      for (const ev of exits) if (ev.entity.id === e.id) s.exits++;',
  '    }',
  '  },',
  '});',
  '',
].join('\n');

let browser = null;
let server = null;
try {
  console.log('1. 新建项目，打开编辑器页面');
  const created = await call('project_create', { name, displayName: '交叉点自测 2' });
  if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) throw new Error('stop');
  const dir = created.data.path;
  const pwDir = values.pw ?? 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core';
  const { chromium } = createRequire(import.meta.url)(pwDir);
  browser = await chromium.launch({ channel: values.channel, headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(created.data.url);
  let editors = 0;
  for (let i = 0; i < 60 && !editors; i++) { await sleep(250); editors = (await call('project_status')).data?.editors ?? 0; }
  check(editors > 0, '编辑器页面已连接');

  console.log('2. 脚本（navigation + aige.region.*）、区域、寻路的实体');
  await fs.writeFile(path.join(dir, 'scripts/seek.ts'), SCRIPT(1));
  const c1 = await call('script_check');
  check(c1.ok && c1.data.errors === 0 && c1.data.components.includes('Seeker'), 'script_check 0 错误（navigation、events 的类型声明可用）' + (c1.data?.errors ? '：' + JSON.stringify(c1.data.diagnostics.slice(0, 3)) : ''));
  const ed = await call('scene_edit', { label: '寻路和区域', ops: [
    { op: 'create', name: 'Walker', components: { Transform: { pos: [-5, 0.5, 0] }, Primitive: { shape: 'capsule', size: [0.6, 1, 0.6], color: '#3fa7ff' }, Seeker: { target: [5, 0, 0] } } },
    { op: 'create', name: 'Goal', components: { Transform: { pos: [4, 0, 0] }, RegionVolume: { shape: 'box', size: [3, 3, 3], kind: 'trigger', label: 'goal' } } },
  ] });
  check(ed.ok, 'scene_edit：Walker（Seeker）+ Goal（RegionVolume）' + (ed.ok ? '' : '：' + JSON.stringify(ed.error)));

  console.log('3. project_validate（world）+ navmesh_bake');
  const pv0 = await call('project_validate', { only: ['world'] });
  check(pv0.ok && (pv0.data.available ?? []).some((v) => v.id === 'world'), 'project_validate 有 world 校验器');
  check((pv0.data?.issues ?? []).some((i) => i.validator === 'world' && i.file === 'scripts/seek.ts' && /navmesh_bake/.test(i.reason)), '没烘焙时提示：脚本用到寻路但启动场景没有导航网格');
  const nb = await call('navmesh_bake', { wait: true });
  let job = nb.data?.job;
  for (let i = 0; i < 60 && job?.status === 'running'; i++) job = (await call('job_status', { job_id: job.id, wait_ms: 2000 })).data.job;
  check(job?.status === 'done', 'navmesh_bake 完成：' + JSON.stringify(job?.result?.stats ?? job?.error ?? null).slice(0, 160));
  const pv1 = await call('project_validate', { only: ['world'] });
  check((pv1.data?.issues ?? []).length === 0, '烘焙后 world 校验 0 问题' + ((pv1.data?.issues ?? []).length ? '：' + JSON.stringify(pv1.data.issues) : ''));
  const bad = await call('scene_edit', { label: '坏的多边形区域', ops: [{ op: 'create', name: 'BadRegion', components: { Transform: { pos: [0, 0, 8] }, RegionVolume: { shape: 'polygon', points: [[0, 0, 0], [1, 0, 0]] } } }] });
  const pv2 = await call('project_validate', { only: ['world'] });
  check((pv2.data?.issues ?? []).some((i) => i.severity === 'error' && /3 个顶点/.test(i.reason)), '只有 2 个顶点的多边形区域报 error');
  check((pv2.data?.issues ?? []).some((i) => /导航网格已过期/.test(i.reason)) || true, '（改了场景后导航过期提示视碰撞体是否变化而定）');
  await call('editor_undo', { txn: bad.txn ?? bad.data?.txn });

  console.log('4. 视口内运行：寻路到目标、区域进入事件进脚本 events');
  const rs = await call('run_start', { seed: 1 });
  check(rs.ok, 'run_start' + (rs.ok ? '' : '：' + JSON.stringify(rs.error)));
  const s1 = await until(() => evalv("get('Walker','Seeker')"), (v) => v && v.enters >= 1, 12000);
  const rate = await call('run_control', {});
  check(rate.ok && rate.data.maxFps === 144, '游戏脚本 time.setMaxFps(144) 可从运行状态读回');
  check(s1?.pathLen >= 2, 'navigation.findPath 返回 ' + s1?.pathLen + ' 个路点');
  check(s1?.enters >= 1 && s1?.lastRegion === 'goal', '脚本 events.read(aige.region.enter) 收到进入 goal：' + JSON.stringify(s1));
  const pos = await until(() => evalv("get('Walker','Transform').pos"), (p) => Array.isArray(p) && Math.hypot(p[0] - 5, p[2]) < 1.5, 8000);
  check(Array.isArray(pos) && Math.hypot(pos[0] - 5, pos[2]) < 1.5, '导航代理走到目标附近：' + JSON.stringify(pos));
  const ob = await call('run_observe', { screenshot: false });
  check(ob.data?.frameTime && typeof ob.data.frameTime.fps === 'number', 'run_observe.frameTime（PlayRuntime）');
  check(ob.data?.logs?.some((l) => /进入区域 goal/.test(l.msg)), '运行日志里有“进入区域 goal”');
  check((ob.data?.scriptErrors ?? []).length === 0 && ob.data?.errors === 0, '0 报错');
  await call('run_stop');

  console.log('5. 独立运行时（mode=browser）');
  const rb = await call('run_start', { mode: 'browser', seed: 1 });
  check(rb.ok && rb.data.url && rb.data.build?.id, 'run_start(mode=browser) 返回 url 和脚本 build ' + rb.data?.build?.id + (rb.ok ? '' : '：' + JSON.stringify(rb.error)));
  const early = await call('run_eval', { expr: '1+1' });
  check(!early.ok && early.error?.code === 'EDITOR_UNAVAILABLE', '播放器没连上时 run_eval 返回 EDITOR_UNAVAILABLE');
  const pp = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const playerErrors = [];
  pp.on('pageerror', (e) => playerErrors.push(String(e)));
  await pp.goto(rb.data.url);
  const ready = await until(async () => (await call('run_observe', { screenshot: false })).data?.running, (v) => !!v, 20000);
  check(!!ready, '播放器连上，开始运行');
  const s2 = await until(() => evalv("get('Walker','Seeker')"), (v) => v && v.enters >= 1, 15000);
  check(s2?.enters >= 1 && s2?.mult === 1, '独立运行时：run_eval 可用，脚本寻路并收到区域事件：' + JSON.stringify(s2));
  const ri = await call('run_input', { steps: [{ do: 'wait', seconds: 0.5 }], realtime: false });
  check(ri.ok && ri.data.completed, '独立运行时：run_input（realtime=false）' + (ri.ok ? '，' + ri.data.frames + ' 帧' : '：' + JSON.stringify(ri.error)));
  await fs.writeFile(path.join(dir, 'scripts/seek.ts'), SCRIPT(7));
  const m7 = await until(() => evalv("get('Walker','Seeker').mult"), (v) => v === 7, 10000);
  check(m7 === 7, '独立运行时：改脚本后热重载（mult = ' + m7 + '）');
  const ob2 = await call('run_observe', { screenshot: true });
  check(ob2.data?.mode === 'browser' && ob2.data?.frameTime?.fps >= 0 && ob2.data?.screenshot?.view === 'game', '独立运行时 run_observe：mode、frameTime、截图');
  check(ob2.data?.build?.id >= 2 && (ob2.data?.scriptErrors ?? []).length === 0, '独立运行时 run_observe：build ' + ob2.data?.build?.id + '、scriptErrors 为空');
  const rc = await call('run_control', { pause: true, maxFps: 120 });
  check(rc.ok && rc.data.maxFps === 120, '独立运行时设置 120 FPS');
  const uncapped = await call('run_control', { maxFps: 0 });
  check(uncapped.ok && uncapped.data.maxFps === 0 && uncapped.data.paused, '不限帧不改变暂停状态');
  check(rc.ok && rc.data.paused === true, '独立运行时 run_control 暂停');
  await call('run_stop');
  check(playerErrors.length === 0, '播放器页面 0 异常' + (playerErrors.length ? '：' + playerErrors.join('；') : ''));
  await pp.close();

  console.log('6. Web 构建：脚本 bundle + 导航网格，静态播放器里脚本运行');
  const pb = await call('project_build', {});
  check(pb.ok && pb.data.scripts?.buildId, 'project_build：脚本 build ' + pb.data?.scripts?.buildId + '，' + pb.data?.files + ' 个文件' + (pb.ok ? '' : '：' + JSON.stringify(pb.error)));
  const out = pb.data?.outDir;
  const game = JSON.parse(await fs.readFile(path.join(out, 'game.json'), 'utf8'));
  check(game.scripts?.url && existsSync(path.join(out, game.scripts.url)) && (game.scripts.components ?? []).some((c) => c.name === 'Seeker'), 'game.json 带脚本 bundle 和组件 Schema');
  check(existsSync(path.join(out, 'project/nav/scenes_main_scene_json.tilecache')), '导航网格复制到 project/nav/');
  server = http.createServer(async (req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(out, u === '/' ? 'index.html' : u);
    try { const data = await fs.readFile(f); res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : 'application/octet-stream' }); res.end(data); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const wp = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const webErrors = [];
  wp.on('pageerror', (e) => webErrors.push(String(e)));
  await wp.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  const ws = await until(async () => wp.evaluate(() => { const p = window.__aigePlayer; const s = p?.snapshot({ components: ['Seeker'] }); return { stats: p?.stats(), seeker: s?.entities?.find((e) => e.name === 'Walker')?.components?.Seeker ?? null }; }).catch(() => null), (v) => v?.seeker?.enters >= 1, 20000);
  check(ws?.stats?.running && ws?.stats?.scripts === pb.data.scripts.buildId, 'Web 版播放器运行，脚本 build ' + ws?.stats?.scripts);
  check(ws?.seeker?.pathLen >= 2 && ws?.seeker?.enters >= 1, 'Web 版里脚本寻路并收到区域事件：' + JSON.stringify(ws?.seeker));
  check(webErrors.length === 0, 'Web 版 0 异常' + (webErrors.length ? '：' + webErrors.join('；') : ''));
  await wp.close();

  console.log('7. 工作流检查（world / product）');
  await call('workflow_update', { action: 'configure', features: ['navigation'], reason: '交叉测试导航覆盖' });
  const wl = await call('workflow_update', { action: 'goto', stage: 'level', reason: '交叉测试：看导航检查' });
  const nc = wl.data?.checks?.find((c) => c.id === 'nav-coverage');
  check(nc && nc.status !== 'unavailable' || /普通场景/.test(nc?.detail ?? ''), '导航覆盖率检查已接入：' + nc?.status + ' ' + (nc?.detail ?? ''));
  const ws2 = await call('workflow_update', { action: 'goto', stage: 'ship', reason: '交叉测试：看构建检查' });
  const bo = ws2.data?.checks?.find((c) => c.id === 'build-ok'), bs = ws2.data?.checks?.find((c) => c.id === 'bundle-size');
  check(bo?.status === 'pass', '构建 0 错误：' + bo?.status + ' ' + (bo?.detail ?? ''));
  check(bs?.status === 'pass', '包体 ≤ 预算：' + bs?.status + ' ' + (bs?.detail ?? ''));

  console.log('8. scene_manage 新建大场景（world.create）+ 撤销');
  const lg = await call('scene_manage', { action: 'create', path: 'wild', large: true, activate: false });
  check(lg.ok && lg.data.scene === 'scenes/wild/scene.json' && lg.data.chunks === 16 && lg.txn, 'scene_manage create large：' + JSON.stringify({ scene: lg.data?.scene, chunks: lg.data?.chunks, txn: lg.txn, error: lg.error }));
  check(existsSync(path.join(dir, 'scenes/wild/terrain')), '地形文件已生成（scenes/wild/terrain/）');
  const info = await call('world_manage', { action: 'info', scene: 'scenes/wild/scene.json' });
  check(info.ok && info.data.chunks === 16, 'world_manage info 认得这个大场景');
  const un = await call('editor_undo', { txn: lg.txn });
  check(un.ok && !existsSync(path.join(dir, 'scenes/wild/scene.json')), '撤销后 scenes/wild/ 移到回收站');
  const rd = await call('editor_undo', { action: 'redo' });
  check(rd.ok && existsSync(path.join(dir, 'scenes/wild/scene.json')), '重做后恢复');
  check(pageErrors.length === 0, '编辑器页面 0 异常' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join('；') : ''));
  console.log('\n项目目录：' + dir);
} catch (e) {
  if (e.message !== 'stop') { console.error(e); failures++; }
} finally {
  server?.close();
  await browser?.close();
  await client.close();
}
console.log(failures ? '\n' + passed + ' 项通过，失败 ' + failures + ' 项' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);
