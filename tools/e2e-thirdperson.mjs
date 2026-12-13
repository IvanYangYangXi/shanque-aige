// 第三人称小 demo 自测（docs/02 第 3 节第 3 条、docs/10 M3 的“检验分层”）：扮演 agent，只用真实 MCP 工具 + 写项目文件，
// 从 blank-3d 空白项目做出“第三人称平台跳跃 + 收集 + 终点计时 + HUD + 配表参数”的小游戏，并逐项验证。
// 脚本源文件取自 examples/third-person-demo/scripts（agent 写的就是这两份）。
// 用法：node tools/e2e-thirdperson.mjs [--root <项目父目录>] [--name third-person-x] [--export] [--headed]
//   --export：通过后把项目的 scripts、scenes、tables、settings、project.json 写回 examples/third-person-demo/
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const example = path.join(engine, 'examples/third-person-demo');
const { values } = parseArgs({ options: { root: { type: 'string' }, name: { type: 'string' }, playwright: { type: 'string' }, channel: { type: 'string', default: 'msedge' }, headed: { type: 'boolean' }, export: { type: 'boolean' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-demo'));
const name = values.name ?? 'third-person-' + Date.now().toString(36);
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
const client = new Client({ name: 'aige-e2e-thirdperson', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300000 });
  const body = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error)); return r.data?.value; };
const watches = async () => (await call('run_observe', { screenshot: false })).data?.watches ?? {};

// ---------------- 关卡（agent 用 scene_edit 摆的白盒） ----------------
const platforms = [
  { name: 'Platform_1', pos: [0, 0.4, -3.5], size: [3, 0.8, 4], color: '#8fa3b8' },
  { name: 'Platform_2', pos: [0, 1.2, -9.5], size: [3, 0.8, 4], color: '#8fa3b8' },
  { name: 'Platform_3', pos: [0, 2.0, -15.5], size: [3, 0.8, 4], color: '#8fa3b8' },
  { name: 'Platform_Goal', pos: [0, 2.8, -21.5], size: [5, 0.8, 5], color: '#6fae7a' },
];
const gems = [[0, 1.0, 1], [0, 1.9, -3.5], [0, 2.7, -9.5], [0, 3.5, -15.5], [0, 4.3, -20.5]];
const GOAL = [0, 3.25, -22.5];
const PLAYER_ROW = { id: 'default', moveSpeed: 6, jumpHeight: 1.6, turnSpeed: 120, groundAccel: 40, airAccel: 12, jumpBuffer: 0.15, coyoteTime: 0.1 };
// 跑完整个关卡的输入（realtime=false，固定步，可复现）：平台上用 moveTo 定位到起跳点（离边缘 0.8 米），再“起跳 + 前推 0.5 秒”。
// 注意 moveTo 按俯视映射（move 的 x → 世界 +X、y → 世界 -Z）推方向，所以只在相机方位角为 0 时可用（新开一局就是 0）。
const forward = (s) => ({ do: 'hold', action: 'move', value: [0, 1], seconds: s });
const to = (z, tolerance = 0.3) => ({ do: 'moveTo', entity: 'Player', to: [0, 0, z], tolerance, timeout: 5 });
const jump = [{ do: 'press', action: 'jump' }, forward(0.5)];
const COURSE = [
  to(-0.9, 0.35), ...jump,
  to(-4.7), ...jump,
  to(-10.7), ...jump,
  to(-16.7), ...jump,
  to(-20.5), to(GOAL[2]),
  { do: 'wait', seconds: 0.3 },
];

let browser = null;
try {
  console.log('1. project_create（blank-3d）、project_open，打开编辑器页面');
  const created = await call('project_create', { name, displayName: '第三人称小 demo' });
  if (!check(created.ok, 'project_create：' + (created.data?.path ?? JSON.stringify(created.error)))) throw new Error('stop');
  const dir = created.data.path;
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

  console.log('2. 输入映射加 turn（Q / E 转视角）');
  const inputPath = path.join(dir, 'settings/input.json');
  const inputJson = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  inputJson.actions.turn = { type: 'axis', keys: [{ positive: 'KeyE', negative: 'KeyQ' }] };
  await fs.writeFile(inputPath, JSON.stringify(inputJson, null, 2) + '\n');

  console.log('3. 配表：tables/player.schema.json + table_write');
  await fs.mkdir(path.join(dir, 'tables'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tables/player.schema.json'), JSON.stringify({
    format: 'aige.table-schema/1', title: '角色参数',
    properties: {
      id: { type: 'string' },
      moveSpeed: { type: 'number', minimum: 0, maximum: 30, title: '移速（米/秒）', default: 6 },
      jumpHeight: { type: 'number', minimum: 0, maximum: 10, title: '跳跃高度（米）', default: 1.6 },
      turnSpeed: { type: 'number', minimum: 0, title: '键盘转视角速度（度/秒）', default: 120 },
      groundAccel: { type: 'number', minimum: 1, title: '地面加速度（米/秒²）', default: 40 },
      airAccel: { type: 'number', minimum: 0, title: '空中加速度（米/秒²）', default: 12 },
      jumpBuffer: { type: 'number', minimum: 0, maximum: 1, title: '跳跃缓冲（秒）', default: 0.15 },
      coyoteTime: { type: 'number', minimum: 0, maximum: 1, title: '土狼时间（秒）', default: 0.1 },
    },
    required: ['id', 'moveSpeed', 'jumpHeight'],
  }, null, 2) + '\n');
  const tw = await call('table_write', { table: 'player', upsert: [PLAYER_ROW], label: '角色参数' });
  check(tw.ok && !!tw.txn, 'table_write player/default（txn ' + tw.txn + '）' + (tw.ok ? '' : JSON.stringify(tw.error)));
  const badRow = await call('table_write', { table: 'player', upsert: [{ id: 'bad', moveSpeed: -1, jumpHeight: 1 }] });
  check(!badRow.ok && badRow.error?.code === 'VALIDATION_FAILED', '越界的移速被表结构拒绝（' + badRow.error?.code + '）');

  console.log('4. 写脚本，script_check');
  await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
  for (const f of ['player.ts', 'course.ts']) await fs.copyFile(path.join(example, 'scripts', f), path.join(dir, 'scripts', f));
  const sc = await call('script_check');
  check(sc.ok && sc.data.errors === 0 && sc.data.warnings === 0, 'script_check：errors ' + sc.data?.errors + '、warnings ' + sc.data?.warnings + (sc.data?.diagnostics?.length ? '：' + sc.data.diagnostics.slice(0, 4).map((d) => d.file + ':' + d.line + ' ' + d.message).join('；') : ''));
  check(['ThirdPersonPlayer', 'PlayerState', 'Collectible', 'Goal', 'RunStats'].every((c) => sc.data?.components?.includes(c)), '项目组件：' + sc.data?.components?.join('、'));
  check(['PlayerControl', 'Collect', 'Course'].every((n) => sc.data?.systems?.some((s) => s.name === n)), '系统：' + sc.data?.systems?.map((s) => s.name).join('、'));
  // HUD：用 ui_edit 搭（和 examples/third-person-demo/ui/hud.ui.json 相同），用时和收集数绑定 Player 的 RunStats
  const hudDoc = JSON.parse(await fs.readFile(path.join(example, 'ui/hud.ui.json'), 'utf8'));
  const { widgets: hudWidgets, format: _f, name: _n, ...hudSettings } = hudDoc;
  const hudEdit = await call('ui_edit', { screen: 'hud', create: true, settings: hudSettings, label: 'HUD：用时、收集数、终点提示', ops: hudWidgets.map(({ type, ...props }) => ({ op: 'create', type, ...props })) });
  check(hudEdit.ok && hudEdit.data.widgets === hudWidgets.length && (hudEdit.warnings ?? []).length === 0, 'ui_edit 搭 HUD（' + hudWidgets.length + ' 个控件，绑定 entity:Player RunStats.*，0 警告）' + (hudEdit.ok ? '' : '：' + JSON.stringify(hudEdit.error).slice(0, 300)) + (hudEdit.warnings?.length ? JSON.stringify(hudEdit.warnings) : ''));
  const sdk = await call('sdk_docs', { topic: 'sdk' });
  check(sdk.ok && sdk.data.markdown.includes('jump(entity, speed)') && sdk.data.markdown.includes('yaw()'), 'sdk_docs(sdk) 写了 physics.jump 和 camera.yaw');

  console.log('5. scene_edit：第三人称相机、角色、平台、收集物、终点');
  const cam = await call('scene_query', { name: 'MainCamera', fields: ['name'] });
  const camId = cam.data?.items?.[0]?.id;
  check(!!camId, '模板自带 MainCamera（' + camId + '）');
  const edit = await call('scene_edit', { label: '第三人称平台关卡', ops: [
    { op: 'update', id: camId, components: { Camera: { fov: 60 }, CameraFollow: { target: 'Player', mode: 'thirdPerson', distance: 7, pitch: 22, yaw: 0, height: 1.2, smoothing: 12, mouseOrbit: true, collide: true, fadeOccluders: true } } },
    { op: 'create', ref: 'player', name: 'Player', tags: ['player'], components: {
      Transform: { pos: [0, 1, 4] }, Primitive: { shape: 'capsule', size: [0.8, 1.8, 0.8], color: '#4a90e2' },
      Collider: { shape: 'capsule', size: [0.8, 1.8, 0.8] }, CharacterController: { gravity: 20, stepHeight: 0.3 },
      ThirdPersonPlayer: { params: 'default', spawn: [0, 1, 4] }, PlayerState: {}, RunStats: {},
    } },
    { op: 'create', name: 'Visor', parent: 'player', components: { Transform: { pos: [0, 0.45, 0.32] }, Primitive: { shape: 'box', size: [0.5, 0.18, 0.2], color: '#1d2733', castShadow: false } } },
    ...platforms.map((p) => ({ op: 'create', name: p.name, tags: ['static'], components: { Transform: { pos: p.pos }, Primitive: { shape: 'box', size: p.size, color: p.color, roughness: 0.85 }, RigidBody: { type: 'fixed' }, Collider: {} } })),
    ...gems.map((pos, i) => ({ op: 'create', name: 'Gem_' + (i + 1), components: { Transform: { pos, rot: [0, 0, 0] }, Primitive: { shape: 'cylinder', size: [0.6, 0.12, 0.6], color: '#ffd400', metallic: 0.3, roughness: 0.4 }, Collectible: {} } })),
    { op: 'create', name: 'Goal', components: { Transform: { pos: GOAL }, Primitive: { shape: 'cylinder', size: [2.4, 0.1, 2.4], color: '#3ddc84', castShadow: false }, Goal: { radius: 1.2 } } },
  ] });
  check(edit.ok && edit.data.changed.length === 3 + platforms.length + gems.length + 1, 'scene_edit 一个事务改了 ' + edit.data?.changed?.length + ' 个实体' + (edit.ok ? '' : '：' + JSON.stringify(edit.error)));
  const val = await call('project_validate');
  check(val.ok && val.data.errors === 0, 'project_validate：errors ' + val.data?.errors + (val.data?.errors ? '：' + JSON.stringify(val.data.issues.slice(0, 3)) : ''));

  console.log('6. run_start，角色落地');
  const run = await call('run_start', { seed: 1 });
  if (!check(run.ok && run.data.actions?.includes('turn'), 'run_start（actions：' + run.data?.actions?.join('、') + '）' + (run.ok ? '' : JSON.stringify(run.error)))) throw new Error('stop');
  await call('run_input', { steps: [{ do: 'wait', seconds: 0.5 }], realtime: false });
  const shot0 = await call('run_observe', { screenshot: true });
  check(shot0.data?.scriptErrors?.length === 0, '没有脚本运行错误');
  const y0 = await ev("find('Player').Transform.pos[1]");
  check(near(y0, 0.9, 0.08), '角色站在地面上：y = ' + y0 + '（胶囊高 1.8，期望 ≈ 0.9）');
  check((await watches()).grounded === true, 'watches.grounded = true');
  check(await ev("get('Player','RunStats').total") === gems.length, 'RunStats.total = ' + gems.length + '（运行开始时自动统计）');

  console.log('7. 移动（相机方位角 0：W 向 -Z）');
  const p7 = await ev("find('Player').Transform.pos");
  await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [1, 0], seconds: 0.5 }, { do: 'wait', seconds: 0.3 }], realtime: false });
  const p7b = await ev("find('Player').Transform.pos");
  const dx7 = p7b[0] - p7[0], dz7 = p7b[2] - p7[2];
  check(dx7 > 2.2 && dx7 < 3.4 && Math.abs(dz7) < 0.05, '按 D 0.5 秒：Δx = ' + dx7.toFixed(2) + '、Δz = ' + dz7.toFixed(3) + '（移速 6，含加减速，期望 Δx ≈ 3）');
  const rotY = (await ev("find('Player').Transform.rot"))[1];
  check(near(rotY, 90, 1), '角色转向移动方向：rot.y = ' + rotY?.toFixed(1));

  console.log('8. 跳跃：高度来自配表，运行中 table_write 立即生效');
  await call('run_input', { steps: [{ do: 'press', action: 'jump' }, { do: 'wait', seconds: 1.2 }], realtime: false });
  const rise1 = await ev("get('Player','PlayerState').jumpRise");
  check(near(rise1, 1.6, 0.12), '跳跃高度 ' + rise1?.toFixed(3) + ' 米（配表 jumpHeight = 1.6）');
  check(near(await ev("find('Player').Transform.pos[1]"), y0, 0.05) && (await watches()).grounded === true, '落回地面');
  const tw2 = await call('table_write', { table: 'player', upsert: [{ id: 'default', jumpHeight: 2.6 }], label: '跳高一点' });
  check(tw2.ok, 'table_write jumpHeight = 2.6（运行中）');
  await sleep(300);
  check(await ev("tables.get('player','default').jumpHeight") === 2.6, '运行中的配表已替换');
  await call('run_input', { steps: [{ do: 'press', action: 'jump' }, { do: 'wait', seconds: 1.4 }], realtime: false });
  const rise2 = await ev("get('Player','PlayerState').jumpRise");
  check(near(rise2, 2.6, 0.15), '改表后跳跃高度 ' + rise2?.toFixed(3) + ' 米（不重启）');
  const und = await call('editor_undo', { txn: tw2.txn });
  check(und.ok, 'editor_undo 撤销改表');
  await sleep(300);
  check(await ev("tables.get('player','default').jumpHeight") === 1.6, '撤销后运行中的 jumpHeight 回到 1.6');
  check(await ev("get('Player','PlayerState').jumps") === 2, 'PlayerState.jumps = 2');
  // run_input 的 also：按住移动的同时起跳（串行 hold → press 时起跳那一步 move 是 0）
  const p8 = await ev("find('Player').Transform.pos");
  const r8 = await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [0, 1], seconds: 0.6, also: { jump: true } }, { do: 'wait', seconds: 1 }], realtime: false });
  const s8 = await ev("({ jumps: get('Player','PlayerState').jumps, rise: get('Player','PlayerState').jumpRise, pos: find('Player').Transform.pos })");
  check(r8.ok && s8?.jumps === 3 && near(s8.rise, 1.6, 0.15) && p8[2] - s8.pos[2] > 2.5, 'also：跑动中起跳（jumps = ' + s8?.jumps + '，高度 ' + s8?.rise?.toFixed(2) + '，向 -Z 跑了 ' + (p8[2] - s8?.pos?.[2]).toFixed(2) + ' 米）');

  console.log('9. 转视角：Q / E（camera.orbit），移动方向跟着相机');
  const yawA = (await watches()).camYaw;
  await call('run_input', { steps: [{ do: 'hold', action: 'turn', value: 1, seconds: 0.5 }, { do: 'wait', seconds: 0.1 }], realtime: false });
  const yawB = (await watches()).camYaw;
  check(near(yawB - yawA, -60, 3), '按 E 0.5 秒：camera.yaw ' + yawA + ' → ' + yawB + '（turnSpeed 120，期望 -60）');
  const p9 = await ev("find('Player').Transform.pos");
  await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [0, 1], seconds: 0.5 }, { do: 'wait', seconds: 0.3 }], realtime: false });
  const p9b = await ev("find('Player').Transform.pos");
  const yr = (yawB * Math.PI) / 180, fx = -Math.sin(yr), fz = -Math.cos(yr);
  const mx = p9b[0] - p9[0], mz = p9b[2] - p9[2], ml = Math.hypot(mx, mz);
  const cam9 = await ev('camera');
  check(near(cam9?.yaw, yawB, 0.06) && near(cam9?.pitch, 22, 0.5) && cam9?.entity === 'MainCamera' && Array.isArray(cam9?.position), 'run_eval camera：yaw ' + cam9?.yaw + '（= camYaw）、pitch ' + cam9?.pitch + '（CameraFollow.pitch 22）');
  check(ml > 2 && (mx * fx + mz * fz) / ml > 0.99, '按 W：位移 (' + mx.toFixed(2) + ', ' + mz.toFixed(2) + ')，和相机前方 (' + fx.toFixed(2) + ', ' + fz.toFixed(2) + ') 的夹角余弦 ' + ((mx * fx + mz * fz) / ml).toFixed(4));

  // moveTo space=camera：相机转过 60° 后仍能走到目标（按 camera.yaw() 换算方向）
  const p9c = await ev("find('Player').Transform.pos");
  const tgt9 = [Math.round((p9c[0] + 3) * 100) / 100, 0, Math.round((p9c[2] + 1) * 100) / 100];
  const m9 = await call('run_input', { steps: [{ do: 'moveTo', entity: 'Player', to: tgt9, tolerance: 0.3, timeout: 3, space: 'camera' }, { do: 'wait', seconds: 0.3 }], realtime: false });
  check(m9.ok && m9.data.steps[0].status === 'done', 'moveTo(space=camera) 在 camera.yaw = ' + yawB + ' 时到达目标（' + m9.data?.steps?.[0]?.status + '，剩余 ' + m9.data?.steps?.[0]?.finalDistance + ' 米）');

  console.log('10. 鼠标右键拖动转视角（真实鼠标，Playwright）');
  const box = await page.locator('canvas').first().boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const yawC = (await watches()).camYaw;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 10; i++) { await page.mouse.move(cx + i * 20, cy); await sleep(30); }
  await page.mouse.up({ button: 'right' });
  await sleep(200);
  const yawD = (await watches()).camYaw;
  check(yawD - yawC < -20, '向右拖 200 像素：camera.yaw ' + yawC + ' → ' + yawD + '（视角向右转）');

  console.log('11. 走出地面边缘掉下去，回到复活点（按相机方位角换算出朝世界 +X 的输入）');
  const yr11 = ((await watches()).camYaw * Math.PI) / 180;
  await call('run_input', { steps: [{ do: 'hold', action: 'move', value: [Math.cos(yr11), -Math.sin(yr11)], seconds: 3.5 }, { do: 'wait', seconds: 1.5 }], realtime: false });
  const fell = await ev("({ falls: get('Player','PlayerState').falls, pos: find('Player').Transform.pos })");
  check(fell?.falls === 1 && Math.abs(fell.pos[2] - 4) < 0.6 && fell.pos[1] < 1.5, '掉落 ' + fell?.falls + ' 次，回到复活点 z = 4（之后按键没松开，x 继续增加）：' + JSON.stringify(fell?.pos?.map((x) => Math.round(x * 100) / 100)));

  console.log('12. 重新运行，按固定输入跑完整个关卡（两遍，确定性）');
  const finals = [];
  for (let k = 0; k < 2; k++) {
    await call('run_stop');
    // paused=true：停在第 0 帧，之后全部用 realtime=false 推进，两遍的起点完全一样
    const rs = await call('run_start', { seed: 1, paused: true });
    if (!check(rs.ok && rs.data.paused === true && rs.data.frame === 0, '第 ' + (k + 1) + ' 遍 run_start(paused=true)：frame = ' + rs.data?.frame)) break;
    await call('run_input', { steps: [{ do: 'wait', seconds: 0.4 }], realtime: false });
    const ri = await call('run_input', { steps: COURSE, realtime: false });
    const st = await ev("({ stats: get('Player','RunStats'), pos: find('Player').Transform.pos, gems: count('Collectible'), falls: get('Player','PlayerState').falls, done: events('course.finished') })");
    console.log('    第 ' + (k + 1) + ' 遍：步骤 ' + ri.data?.steps?.map((s) => s.status + (s.finalDistance !== undefined ? '(' + s.finalDistance + ')' : '')).join(' ') + '；' + JSON.stringify(st));
    finals.push(st);
  }
  const f0 = finals[0];
  check(f0?.stats?.collected === gems.length && f0?.gems === 0, '收集 ' + f0?.stats?.collected + ' / ' + f0?.stats?.total + '，场上剩余 ' + f0?.gems);
  check(f0?.stats?.finished === true && f0?.stats?.time > 3 && f0?.stats?.time < 20, '到达终点，计时停止：' + f0?.stats?.time?.toFixed(3) + ' 秒');
  check(f0?.pos?.[1] > 3.9, '角色站在终点平台上（y = ' + f0?.pos?.[1]?.toFixed(2) + '）');
  check(f0?.falls === 0, '一次都没掉下去');
  // run_start(paused=true) 之后没有实时帧插进来：统计和终点位置都逐位相同
  const dpos = finals.length === 2 ? Math.max(...finals[0].pos.map((v, i) => Math.abs(v - finals[1].pos[i]))) : Infinity;
  check(finals.length === 2 && JSON.stringify(finals[0].stats) === JSON.stringify(finals[1].stats) && dpos === 0, '两遍统计逐位相同（用时 ' + finals.map((f) => f?.stats?.time).join(' / ') + '），终点位置差 ' + dpos + ' 米');

  console.log('13. HUD 和截图');
  await call('run_control', { pause: false });
  await sleep(300);
  const hud = await page.evaluate(() => [...document.querySelectorAll('.aige-ui .txt')].map((e) => e.textContent));
  check(hud.some((t) => /完成 \d+\.\d 秒/.test(t)) && hud.some((t) => t === '收集 5 / 5'), 'HUD：' + hud.join(' | '));
  const o13 = await call('run_observe', { screenshot: true });
  check(o13.images.length === 1 && o13.data.scriptErrors.length === 0, 'run_observe 截图（第三人称视角），无脚本错误');
  await fs.writeFile(path.join(dir, '.aige', 'e2e-thirdperson-final.png'), Buffer.from(o13.images[0].data, 'base64'));
  if (shot0.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-thirdperson-start.png'), Buffer.from(shot0.images[0].data, 'base64'));
  await page.screenshot({ path: path.join(dir, '.aige', 'e2e-thirdperson-page.png') });
  const errs = (await call('run_observe', { screenshot: false })).data.logs.filter((l) => l.level === 'error');
  check(errs.length === 0, '运行日志没有 error' + (errs.length ? '：' + errs.map((l) => l.msg).slice(0, 3).join('；') : ''));
  check((await call('run_stop')).ok, 'run_stop');
  check(pageErrors.length === 0, '编辑器页面没有未捕获的异常' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));
  console.log('\n项目目录：' + dir + '\n截图：' + path.join(dir, '.aige', 'e2e-thirdperson-*.png'));

  if (values.export && !failures) {
    for (const sub of ['scripts', 'scenes', 'tables', 'settings', 'ui']) {
      await fs.rm(path.join(example, sub), { recursive: true, force: true });
      await fs.cp(path.join(dir, sub), path.join(example, sub), { recursive: true });
    }
    const pj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
    pj.name = 'third-person-demo';
    await fs.writeFile(path.join(example, 'project.json'), JSON.stringify(pj, null, 2) + '\n');
    await fs.copyFile(path.join(dir, 'tsconfig.json'), path.join(example, 'tsconfig.json'));
    console.log('已导出到 ' + example);
  }
} catch (e) {
  if (e?.message !== 'stop') { console.error(e); failures++; }
} finally {
  await browser?.close().catch(() => {});
  await client.close().catch(() => {});
}
console.log(failures ? '\n失败 ' + failures + ' 项（通过 ' + passed + ' 项）' : '\n全部通过（' + passed + ' 项）');
process.exit(failures ? 1 : 0);