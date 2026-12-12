// polish 车道自测（docs/开发报告/polish.md）：真实 MCP stdio + Playwright 打开编辑器页面，验证
// run_start(paused) 停在第 0 帧、暂停中实时输入的提示、realtime=false 推进后保持暂停、run_control 继续；
// run_input 的 also（移动的同时按跳跃）和 moveTo 校验；run_eval 的 camera；游戏 UI 避开运行工具栏；
// 扩展导入器（registerImporter）接入资产 Inbox 流水线（asset_import 一个 .csv）。
// 用法：node tools/e2e-polish.mjs [--root <项目父目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' }, playwright: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-polish'));
const name = 'polish-' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passed = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passed++; else failures++; return cond; };
const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;

const pwCandidates = [values.playwright, 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core', (() => { try { return path.join(execSync('npm root -g').toString().trim(), 'playwright/node_modules/playwright-core'); } catch { return null; } })()].filter(Boolean);
let chromium = null;
for (const p of pwCandidates) { try { chromium = createRequire(import.meta.url)(p).chromium; break; } catch { /* 下一个 */ } }
if (!chromium) { console.error('找不到 playwright-core，用 --playwright 指定目录'); process.exit(2); }

await fs.mkdir(root, { recursive: true });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-polish', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300000 });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error)); return r.data?.value; };

// 玩法脚本：角色按俯视映射移动、按跳跃起跳（数跳跃次数和起跳时的水平速度），HUD 文字放在左上角 y = 2%
const GAME = `import { defineComponent, defineSystem, input, t, Transform, CharacterController, physics, ui, time } from '@aige/sdk';
export const Hopper = defineComponent('Hopper', { jumps: t.number(0), takeoffSpeed: t.number(0), vx: t.number(0), vz: t.number(0) });
defineSystem({
  name: 'Hop', phase: 'logic', query: [Hopper, Transform, CharacterController],
  update({ entities, dt }) {
    for (const e of entities) {
      const h = e.get(Hopper)!;
      const [ix, iy] = input.axis2('move');
      h.vx = ix * 6; h.vz = -iy * 6;
      if (input.pressed('jump')) { if (physics.jump(e.id, 8)) { h.jumps += 1; h.takeoffSpeed = Math.hypot(h.vx, h.vz); } }
      physics.move(e.id, [h.vx * dt, 0, h.vz * dt], dt);
    }
    ui.text('hud', '时间 ' + time.elapsed.toFixed(1), { x: 2, y: 2 });
  },
});
`;
// 编辑器扩展：.csv（x,z 每行一个方块）导入成场景里的方块
const IMPORTER = `import { registerImporter } from '@aige/editor-sdk';
registerImporter({
  id: 'e2e.csv-boxes', label: 'CSV 方块', extensions: ['.csv'],
  async import(text, ctx) {
    const rows = text.trim().split(/\\r?\\n/).slice(1).map((l) => l.split(',').map(Number));
    const r = await ctx.edit('CSV 导入方块：' + ctx.file, rows.map(([x, z], i) => ({ op: 'create', name: 'CsvBox_' + (i + 1), components: { Transform: { pos: [x, 0.5, z] }, Primitive: { shape: 'box', size: [1, 1, 1], color: '#e07a5f' } } })));
    return { boxes: rows.length, txn: r?.txn ?? null };
  },
});
`;

let browser = null;
try {
  console.log('1. 建项目、写脚本和编辑器扩展、打开编辑器页面');
  const created = await call('project_create', { name, displayName: 'polish 自测' });
  if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) throw new Error('stop');
  const dir = created.data.path;
  await fs.mkdir(path.join(dir, 'scripts/editor'), { recursive: true });
  await fs.writeFile(path.join(dir, 'scripts/hop.ts'), GAME);
  await fs.writeFile(path.join(dir, 'scripts/editor/csv-importer.ts'), IMPORTER);
  const opened = await call('project_open', { path: dir });
  check(opened.ok, 'project_open');
  browser = await chromium.launch({ channel: values.channel, headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(opened.data.url);
  let editors = 0;
  for (let i = 0; i < 60 && !editors; i++) { await sleep(250); editors = (await call('project_status')).data?.editors ?? 0; }
  check(editors > 0, '编辑器页面已连接');
  const sc = await call('script_check');
  check(sc.ok && sc.data.errors === 0, 'script_check errors = ' + sc.data?.errors + (sc.data?.diagnostics?.length ? '：' + sc.data.diagnostics.slice(0, 3).map((d) => d.file + ':' + d.line + ' ' + d.message).join('；') : ''));
  const edit = await call('scene_edit', { label: '角色', ops: [
    { op: 'create', name: 'Player', components: { Transform: { pos: [0, 1, 0] }, Primitive: { shape: 'capsule', size: [0.8, 1.8, 0.8] }, Collider: { shape: 'capsule', size: [0.8, 1.8, 0.8] }, CharacterController: { gravity: 20 }, Hopper: {} } },
  ] });
  check(edit.ok, 'scene_edit 放角色' + (edit.ok ? '' : JSON.stringify(edit.error)));

  console.log('2. run_start(paused=true)：停在第 0 帧');
  const run = await call('run_start', { seed: 1, paused: true });
  check(run.ok && run.data.paused === true && run.data.frame === 0, 'run_start 返回 paused = ' + run.data?.paused + '、frame = ' + run.data?.frame + (run.ok ? '' : JSON.stringify(run.error)));
  check(run.hints?.next?.[0]?.includes('realtime=false') ?? JSON.stringify(run).includes('realtime=false'), 'hints 提示用 realtime=false 推进');
  await sleep(500);
  check(await ev('time.frame') === 0, '500ms 后 time.frame 仍是 0');
  const rt = await call('run_input', { steps: [{ do: 'wait', seconds: 0.5 }] });
  check(rt.ok && rt.data.paused === true && rt.data.completed === false, '暂停中实时 run_input 立即返回 paused（不等 2 秒 stalled）：' + JSON.stringify(rt.data?.reason ?? rt.error));
  const bad = await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [0, 1], seconds: 0.2, also: { fly: true } }] });
  check(!bad.ok && bad.error?.code === 'VALIDATION_FAILED' && JSON.stringify(bad.error).includes('also.fly'), 'also 里不存在的动作被拒绝（' + bad.error?.code + '）');

  console.log('3. realtime=false 推进，推进完保持暂停');
  const r1 = await call('run_input', { steps: [{ do: 'wait', seconds: 0.5 }], realtime: false });
  check(r1.ok && r1.data.frames === 30, 'wait 0.5 秒 = ' + r1.data?.frames + ' 个固定步');
  const f1 = await ev('time.frame');
  await sleep(400);
  const f2 = await ev('time.frame');
  check(f1 === 30 && f2 === 30, 'time.frame = ' + f1 + '，400ms 后仍是 ' + f2 + '（保持暂停）');
  check(near(await ev("find('Player').Transform.pos[1]"), 0.9, 0.08), '角色已落地');

  console.log('4. run_input also：按住移动的同时起跳');
  const p0 = await ev("find('Player').Transform.pos");
  const r2 = await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [1, 0], seconds: 0.5, also: { jump: true } }, { do: 'wait', seconds: 1.2 }], realtime: false });
  check(r2.ok && r2.data.steps?.every((s) => s.status === 'done'), 'run_input 完成：' + JSON.stringify(r2.data?.steps?.map((s) => s.status)));
  const hop = await ev("get('Player','Hopper')");
  const p1 = await ev("find('Player').Transform.pos");
  check(hop?.jumps === 1 && near(hop?.takeoffSpeed, 6, 0.01), '起跳 ' + hop?.jumps + ' 次，起跳那一步的水平速度 ' + hop?.takeoffSpeed + '（串行输入时是 0）');
  check(near(p1[0] - p0[0], 3, 0.15), '0.5 秒向 +X 移动 ' + (p1[0] - p0[0]).toFixed(2) + ' 米（期望 3）');

  console.log('5. run_eval 的 camera（模板的固定主相机）');
  const cam = await ev('camera');
  check(cam?.entity === 'MainCamera' && near(cam.pitch, 50, 0.01) && cam.yaw === 0, 'camera = ' + JSON.stringify(cam));
  check(JSON.stringify(cam?.position) === '[0,14,12]' && near(cam?.forward?.[1], -Math.sin(50 * Math.PI / 180), 0.001), 'position = [0, 14, 12]，forward 向下 50°');
  const ce = await call('run_eval', { expr: 'camera.yaw = 1' });
  check(!ce.ok && ce.error?.code === 'EVAL_REJECTED', '不能给 camera 赋值（' + ce.error?.code + '）');

  console.log('6. run_control 继续：实时推进');
  const rc = await call('run_control', { pause: false });
  check(rc.ok && rc.data.paused === false, 'run_control(pause=false)');
  await sleep(600);
  const f3 = await ev('time.frame');
  check(f3 > f2 + 10, '继续后 time.frame 推进到 ' + f3);

  console.log('7. 游戏 UI 避开运行工具栏');
  await sleep(300);
  const ui = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid=play-debug]')?.getBoundingClientRect();
    const layer = document.querySelector('.aige-ui');
    const txt = [...document.querySelectorAll('.aige-ui .txt')].find((e) => e.textContent?.startsWith('时间'))?.getBoundingClientRect();
    const host = layer?.parentElement?.getBoundingClientRect();
    return { barTop: bar?.top ?? null, barBottom: bar?.bottom ?? null, hostTop: host?.top ?? null, layerTop: layer ? getComputedStyle(layer).top : null, txtTop: txt?.top ?? null, text: !!txt };
  });
  console.log('    ' + JSON.stringify(ui));
  check(ui.layerTop === '48px', '游戏 UI 层 top = ' + ui.layerTop + '（安全区 48 像素）');
  check(ui.text && ui.barBottom !== null && ui.txtTop >= ui.barBottom, 'y = 2% 的 HUD 文字在工具栏下面：文字 top ' + ui.txtTop?.toFixed(1) + ' ≥ 工具栏 bottom ' + ui.barBottom?.toFixed(1));
  const shot = await call('run_observe', { screenshot: true });
  if (shot.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-polish-hud.png'), Buffer.from(shot.images[0].data, 'base64'));
  check((await call('run_stop')).ok, 'run_stop');

  console.log('8. 扩展导入器接入资产流水线：asset_import 一个 .csv');
  let ext = null;
  for (let i = 0; i < 40; i++) { ext = (await call('editor_command', { list: true })).data; if (ext?.registered?.importers?.length) break; await sleep(250); }
  check(ext?.registered?.importers?.some((x) => x.id === 'e2e.csv-boxes'), '编辑器里已登记导入器：' + JSON.stringify(ext?.registered?.importers));
  const csv = path.join(root, name + '-level.csv');
  await fs.writeFile(csv, 'x,z\n2,3\n-2,3\n0,6\n');
  const imp = await call('asset_import', { paths: [csv] });
  const ei = imp.data?.extImported?.[0];
  check(imp.ok && ei?.importer === 'e2e.csv-boxes' && ei?.result?.boxes === 3 && !!ei?.result?.txn, 'asset_import → extImported：' + JSON.stringify(imp.data?.extImported ?? imp.error));
  check(ei?.keptAs === 'assets/data/' + name + '-level.csv' && await fs.access(path.join(dir, ei.keptAs)).then(() => true, () => false), '原始文件保存在 ' + ei?.keptAs);
  check(imp.data?.skipped?.length === 0, 'skipped 为空');
  const boxes = await call('scene_query', { nameContains: 'CsvBox_', fields: ['name', 'components.Transform.pos'] });
  check(boxes.data?.items?.length === 3 && JSON.stringify(boxes.data.items.map((b) => b.components?.Transform?.pos ?? b['components.Transform.pos'])).includes('[0,0.5,6]'), '场景里多了 3 个方块：' + JSON.stringify(boxes.data?.items?.map((b) => b.name)));
  const und = await call('editor_undo', { txn: ei?.result?.txn });
  check(und.ok && (await call('scene_query', { nameContains: 'CsvBox_' })).data?.items?.length === 0, '导入是一个可撤销事务：editor_undo 后方块消失');
  await fs.rm(csv, { force: true });

  check(pageErrors.length === 0, '编辑器页面没有未捕获的异常' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));
  console.log('\n项目目录：' + dir);
} catch (e) {
  if (e?.message !== 'stop') { console.error(e); failures++; }
} finally {
  await browser?.close().catch(() => {});
  await client.close().catch(() => {});
}
console.log(failures ? '\n失败 ' + failures + ' 项（通过 ' + passed + ' 项）' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);