// 渲染车道自测（真实 MCP stdio + Playwright 打开编辑器页面，本机 Edge）：
// 两个后端（WebGPU / WebGL2）下：运行、截图、frameTime、档位切换（T0～T3 的阴影级联和后处理）、暂停/单步/倍速、
// 碰撞体和触发区可视化、合批和 LOD、相机跟随和遮挡淡出、HUD 数值条、动画（Animator）、音频（AudioSource）、
// 脚本 SDK 运行时服务（ui / save / physics / animation / camera / scene / audio）在运行时不报错。
// 用法：node tools/e2e-render.mjs [--root <项目父目录>] [--name render-e2e] [--backends webgpu,webgl2] [--playwright <playwright-core 目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-render') },
  name: { type: 'string', default: 'render-e2e' },
  backends: { type: 'string', default: 'webgpu,webgl2' },
  playwright: { type: 'string', default: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core' },
  headed: { type: 'boolean', default: false },
} });
const { chromium } = createRequire(import.meta.url)(values.playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; };

// ---------- 测试素材：带两个动画片段的 glb、一段 wav ----------
function makeAnimatedGlb() {
  const P = [], N = [], I = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]];
  for (const [n, u, v] of faces) {
    const b = P.length / 3;
    for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { for (let k = 0; k < 3; k++) { P.push(0.5 * (n[k] + a * u[k] + c * v[k])); N.push(n[k]); } }
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const t = [0, 0.5, 1];
  const bounce = [0, 0.5, 0, 0, 1.5, 0, 0, 0.5, 0];
  const idle = [0, 0.5, 0, 0, 0.6, 0, 0, 0.5, 0];
  const parts = [new Float32Array(P), new Float32Array(N), new Uint16Array(I), new Float32Array(t), new Float32Array(bounce), new Float32Array(idle)];
  const views = []; let off = 0;
  const bin = [];
  for (const p of parts) { const b = Buffer.from(p.buffer); const pad = (4 - (b.length % 4)) % 4; views.push({ buffer: 0, byteOffset: off, byteLength: b.length }); bin.push(b, Buffer.alloc(pad)); off += b.length + pad; }
  const gltf = {
    asset: { version: '2.0', generator: 'aige-e2e-render' },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Root', children: [1] }, { name: 'Body', mesh: 0, translation: [0, 0.5, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: 'Bouncy', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.7, 1, 1], roughnessFactor: 0.5, metallicFactor: 0 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 4, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 5, componentType: 5126, count: 3, type: 'VEC3' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: off }],
    animations: [
      { name: 'Bounce', samplers: [{ input: 3, output: 4, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] },
      { name: 'Idle', samplers: [{ input: 3, output: 5, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] },
    ],
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const body = Buffer.concat(bin);
  const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([header, ch(json.length, 0x4e4f534a), json, ch(body.length, 0x004e4942), body]);
}
function makeWav(seconds = 0.6, hz = 440, rate = 22050) {
  const n = Math.floor(seconds * rate), data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000 * Math.min(1, (n - i) / 2000)), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// ---------- MCP ----------
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
// 每次用新的项目目录（不删除旧目录：上一轮的 Core 可能还占着文件）
const projName = values.name + '-' + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const dir = path.join(root, projName);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-render', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  let body;
  try { body = JSON.parse(text); } catch { body = { ok: false, error: { code: 'MCP_INPUT', message: text } }; } // 参数没通过 MCP 的 schema 校验
  body.images = r.content.filter((c) => c.type === 'image');
  return body;
};
const tools = (await client.listTools()).tools.map((t) => t.name);
console.log('MCP 工具 ' + tools.length + ' 个');
check(tools.includes('run_control'), '注册了 run_control');

console.log('1. 新建项目、导入测试素材、摆场景');
const created = await call('project_create', { name: projName, displayName: '渲染车道自测' });
check(created.ok, 'project_create');
const src = path.join(root, '_e2e-src');
await fs.mkdir(src, { recursive: true });
await fs.writeFile(path.join(src, 'bouncy.glb'), makeAnimatedGlb());
await fs.writeFile(path.join(src, 'beep.wav'), makeWav());
const imp = await call('asset_import', { paths: [path.join(src, 'bouncy.glb'), path.join(src, 'beep.wav')] });
check(imp.ok && imp.data.imported.length === 2, '导入 glb（2 个动画片段）和 wav：' + JSON.stringify(imp.data?.imported?.map((x) => x.type ?? x)));
const guidOf = (ext) => imp.data.imported.find((x) => (x.path ?? '').endsWith(ext))?.guid;
const modelGuid = guidOf('.glb'), wavGuid = guidOf('.wav');
check(!!modelGuid && !!wavGuid, '拿到资产 GUID');

const ops = [
  // 空白模板自带 30×30 的 Ground（顶面 y=0）；大地面顶面放在 y=-0.02，避免两个顶面重合闪烁
  { op: 'create', name: 'BigGround', components: { Transform: { pos: [0, -0.27, 0] }, Primitive: { shape: 'box', size: [60, 0.5, 60], color: '#8a9a7a' }, RigidBody: { type: 'fixed' }, Collider: {} } },
  { op: 'create', name: 'Sun', components: { Transform: { pos: [0, 10, 0], rot: [-50, 30, 0] }, Light: { type: 'directional', intensity: 2.5, castShadow: true } } },
  { op: 'create', name: 'Sky', components: { Transform: { pos: [0, 5, 0] }, SkyLight: {} } },
  { op: 'create', name: 'Player', tags: ['player'], components: { Transform: { pos: [0, 1, 0] }, Primitive: { shape: 'capsule', size: [0.8, 1.8, 0.8], color: '#e76f51' }, Collider: { shape: 'capsule', size: [0.8, 1.8, 0.8] }, CharacterController: {}, HudBar: { value: 70, max: 100, label: '70/100' }, Highlight: { color: '#ffd166' } } },
  // 相机在玩家南侧（+Z）俯视，Wall 正好挡在中间 → 应被淡出
  { op: 'create', name: 'Wall', components: { Transform: { pos: [0, 3, 4] }, Primitive: { shape: 'box', size: [6, 6, 0.4], color: '#6d597a' }, Collider: {} } },
  { op: 'create', name: 'Cam', components: { Transform: { pos: [0, 12, 12] }, Camera: { main: true }, CameraFollow: { target: 'Player', mode: 'topdown', distance: 14, pitch: 35, lookAhead: 2 } } },
  { op: 'create', name: 'Bouncy', components: { Transform: { pos: [3, 0, -2] }, Model: { asset: modelGuid }, Animator: { clip: 'Bounce' } } },
  { op: 'create', name: 'Speaker', components: { Transform: { pos: [-3, 0.5, -2] }, Primitive: { shape: 'cylinder', size: [0.6, 1, 0.6], color: '#264653' }, AudioSource: { clip: wavGuid, loop: true, volume: 0.2 } } },
  { op: 'create', name: 'Zone', components: { Transform: { pos: [-6, 1, 3] }, Primitive: { shape: 'box', size: [2, 2, 2], color: '#ffd400' }, Collider: { sensor: true } } },
  { op: 'create', name: 'Spawn2', components: { Transform: { pos: [8, 1, -8], rot: [0, 90, 0] }, SpawnPoint: { name: 'east' } } },
  { op: 'create', name: 'Gate', components: { Transform: { pos: [-8, 0, -8] }, Portal: { spawn: 'east', radius: 1.5 } } },
];
// 40 个静态立方体（同材质 → 合批）+ 6 个球（LOD）
for (let i = 0; i < 40; i++) ops.push({ op: 'create', name: 'Crate_' + i, components: { Transform: { pos: [-18 + (i % 10) * 4, 0.5, -14 - Math.floor(i / 10) * 3] }, Primitive: { shape: 'box', size: [1, 1, 1], color: '#c9a66b' }, Collider: {} } });
for (let i = 0; i < 6; i++) ops.push({ op: 'create', name: 'Ball_' + i, components: { Transform: { pos: [-10 + i * 4, 0.6, 8] }, Primitive: { shape: 'sphere', size: [1.2, 1.2, 1.2], color: '#e9c46a', metallic: 0.6, roughness: 0.3 }, RigidBody: { type: 'dynamic' }, Collider: {} } });
const edit = await call('scene_edit', { label: '渲染自测场景', ops });
check(edit.ok, 'scene_edit 新组件（CameraFollow / Highlight / AudioSource / Animator / CharacterController / HudBar / SpawnPoint / Portal）通过校验' + (edit.ok ? '' : '：' + JSON.stringify(edit.error)));
const docs = await call('sdk_docs', { topic: 'components' });
check(['CameraFollow', 'Highlight', 'AudioSource', 'Animator', 'CharacterController', 'HudBar', 'Portal', 'SpawnPoint'].every((c) => docs.data.markdown.includes('## ' + c)), 'sdk_docs 列出新组件');
// 第二个场景（第三人称相机 + 传送回主场景的传送点），直接写文件（Core 读盘）
const T = (pos, rot = [0, 0, 0]) => ({ pos, rot, scale: [1, 1, 1] });
const prim = (shape, size, color) => ({ shape, size, color, roughness: 0.8, metallic: 0, castShadow: true, material: null });
const ent = (id, name, components, tags = []) => ({ id: 'e_3RDSCENE' + id, name, parent: null, tags, components });
await fs.writeFile(path.join(dir, 'scenes/third.scene.json'), JSON.stringify({ format: 'aige.scene/1', id: 's_3RDSCENE0000000000000000', settings: { background: '#202833' }, entities: [
  ent('01', 'Floor', { Transform: T([0, -0.25, 0]), Primitive: prim('box', [40, 0.5, 40], '#7a8a99'), Collider: { shape: 'auto', size: [1, 1, 1], offset: [0, 0, 0], friction: 0.5, restitution: 0, sensor: false } }),
  ent('02', 'Lamp', { Transform: T([0, 8, 0], [-60, 20, 0]), Light: { type: 'directional', color: '#ffffff', intensity: 2, range: 10, angle: 45, castShadow: true } }),
  ent('03', 'Hero', { Transform: T([0, 1, 0]), Primitive: prim('capsule', [0.8, 1.8, 0.8], '#2a9d8f'), Collider: { shape: 'capsule', size: [0.8, 1.8, 0.8], offset: [0, 0, 0], friction: 0, restitution: 0, sensor: false }, CharacterController: { maxSlope: 45, stepHeight: 0.3, snapToGround: 0.3, gravity: 20, skin: 0.02 } }, ['player']),
  ent('04', 'Cam3', { Transform: T([0, 3, 8]), Camera: { fov: 55, near: 0.1, far: 300, main: true }, CameraFollow: { target: 'Hero', mode: 'thirdPerson', distance: 6, pitch: 15, yaw: 0, height: 1.2, lookAhead: 0, smoothing: 0, mouseOrbit: true, collide: true, fadeOccluders: false, fadeOpacity: 0.25 } }),
  ent('07', 'Sky', { Transform: T([0, 5, 0]), SkyLight: {} }),
  ent('05', 'Start', { Transform: T([2, 1, 2]), SpawnPoint: { name: 'start' } }),
  ent('06', 'Back', { Transform: T([-6, 0, -6]), Portal: { targetScene: 'scenes/main.scene.json', spawn: 'east', radius: 1.5, triggerTag: 'player' } }),
] }, null, 2));
const open = await call('project_open', { path: dir });
const url = open.data.url;

// ---------- Playwright ----------
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--autoplay-policy=no-user-gesture-required'] });
const shotDir = path.join(dir, '.aige', 'e2e-render');
await fs.mkdir(shotDir, { recursive: true });
const saveShot = async (r, name) => { if (r.images?.[0]) await fs.writeFile(path.join(shotDir, name + '.png'), Buffer.from(r.images[0].data, 'base64')); };

for (const backend of values.backends.split(',')) {
  console.log('\n===== 后端 ' + backend + ' =====');
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push(m.text()); });
  await page.goto(url + (backend === 'webgl2' ? '&backend=webgl2' : ''));
  await page.waitForSelector('.conn.open', { timeout: 30000 });
  await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
  const be = await page.evaluate(() => window.__aige.state().stats.backend);
  check(be === (backend === 'webgl2' ? 'WebGL2' : 'WebGPU'), '渲染后端 ' + be);
  await page.mouse.click(640, 400); // 用户手势：解锁音频
  await sleep(500);
  const before = await call('run_observe', { screenshot: false, logLimit: 1 });
  const cursor = before.data.logCursor;

  console.log('2. 运行：frameTime、合批、相机跟随、遮挡淡出、HUD、动画、音频');
  const run = await call('run_start', {});
  check(run.ok, 'run_start');
  await sleep(2500);
  const obs = await call('run_observe', { screenshot: true, state: { ids: [], components: [] }, logsSince: cursor });
  await saveShot(obs, backend + '-run');
  check(obs.ok && obs.images.length === 1 && obs.data.screenshot.view === 'game', '运行时截图');
  const ft = obs.data.frameTime;
  check(ft && ft.samples > 30 && ft.avgMs > 0 && ft.p99Ms >= ft.avgMs * 0.5 && ft.drawCalls > 0 && ft.triangles > 0, 'run_observe.frameTime：' + JSON.stringify(ft && { avg: ft.avgMs, p99: ft.p99Ms, fps: ft.fps, dc: ft.drawCalls, tris: ft.triangles, tier: ft.tier }));
  let st = await page.evaluate(() => window.__aigePlay.state());
  check(st.maxFps === 60, '默认渲染上限 60 FPS');
  const cap = await call('run_control', { maxFps: 144 });
  check(cap.ok && cap.data.maxFps === 144, '运行时允许高刷 144 FPS');
  const picker = page.locator('[data-act="max-fps"]');
  await picker.selectOption('0');
  check((await page.evaluate(() => window.__aigePlay.state())).maxFps === 0, '运行栏可取消限帧');
  await call('run_control', { maxFps: 10 });
  await sleep(1200);
  const limited = await page.evaluate(() => window.__aigePlay.report().frameTime);
  check(limited.fps > 0 && limited.fps < 12, '按实际绘制统计 FPS：' + limited.fps);
  await picker.selectOption('60');
  await sleep(500);
  const rep = await page.evaluate(() => window.__aigePlay.report());
  check(rep.instancing.batches >= 1 && rep.instancing.instances >= 40, '静态立方体实例化合批：' + rep.instancing.batches + ' 批 ' + rep.instancing.instances + ' 个实例');
  check(st.faded.length >= 1, '挡在相机和玩家之间的墙被淡出（' + st.faded.length + ' 个）');
  check(st.highlights === 1 && st.post.outline, '高亮描边（Highlight）生效，后处理含描边');
  check(st.ui.items.some((x) => x.kind === 'bar' && x.text.includes('70/100')), 'HudBar 数值条显示 70/100');
  check(st.animation.length === 1 && st.animation[0].state === 'play' && st.animation[0].clips.includes('Bounce') && st.animation[0].time > 0.5, 'Animator 播放模型动画：' + JSON.stringify(st.animation[0]));
  check(st.audio.started >= 1 && st.audio.failed === 0, 'AudioSource 自动播放：' + JSON.stringify(st.audio));
  const camY = await page.evaluate(() => { const s = window.__aige.state(); return s; }).then(() => obs.data.state);
  void camY;

  console.log('3. 档位：T0～T3 的阴影、后处理、动态分辨率');
  for (const tier of ['T3', 'T2', 'T1', 'T0']) {
    const c = await call('run_control', { tier });
    await sleep(700);
    const r = await page.evaluate(() => window.__aigePlay.report());
    const s2 = await page.evaluate(() => window.__aigePlay.state());
    const wantCascades = { T0: 1, T1: 2, T2: 3, T3: 4 }[tier];
    const wantAo = { T0: 'off', T1: 'off', T2: 'half', T3: 'full' }[tier];
    check(c.ok && r.tier === tier && r.shadows.cascades === wantCascades && s2.post.ao === wantAo && s2.tierInfo.override, tier + '：阴影 ' + r.shadows.mode + ' ' + r.shadows.cascades + ' 级、AO ' + s2.post.ao + '、Bloom ' + s2.post.bloom + '、AA ' + s2.post.aa + '、分辨率 ' + r.resolutionScale + '、DC ' + r.drawCalls);
    if (tier === 'T3' || tier === 'T0') await saveShot(await call('run_observe', { screenshot: true }), backend + '-' + tier);
  }
  await call('run_control', { tier: 'auto' });
  st = await page.evaluate(() => window.__aigePlay.state());
  check(!st.tierInfo.override && st.tier === st.tierInfo.auto, '恢复自动档位：' + st.tier + '（' + st.tierInfo.reasons.join('；') + '）');

  console.log('4. 暂停、单步、倍速');
  await call('run_control', { pause: true });
  const f0 = (await page.evaluate(() => window.__aigePlay.state())).frame;
  await sleep(400);
  const f1 = (await page.evaluate(() => window.__aigePlay.state())).frame;
  check(f0 === f1, '暂停后逻辑帧不变（' + f0 + '）');
  const stepped = await call('run_control', { step: 5 });
  await sleep(400);
  const f2 = (await page.evaluate(() => window.__aigePlay.state())).frame;
  check(stepped.ok && f2 === f1 + 5, '单步 5 帧：' + f1 + ' → ' + f2);
  await page.locator('[data-testid=play-debug] [data-act=step]').click();
  await sleep(200);
  const f3 = (await page.evaluate(() => window.__aigePlay.state())).frame;
  check(f3 === f2 + 1, '调试栏“单步”按钮：' + f2 + ' → ' + f3);
  await call('run_control', { pause: false, timeScale: 2 });
  const t0 = (await page.evaluate(() => window.__aigePlay.state())).frame;
  await sleep(1000);
  const t1 = (await page.evaluate(() => window.__aigePlay.state())).frame;
  check(t1 - t0 > 70, '2 倍速：1 秒推进 ' + (t1 - t0) + ' 个逻辑帧（1 倍速约 60）');
  await call('run_control', { timeScale: 1 });
  let badMsg = '';
  try { const bad = await call('run_control', { step: 0 }); badMsg = bad.ok ? '' : bad.error.code + ' ' + bad.error.message; } catch (err) { badMsg = String(err.message ?? err); }
  check(/VALIDATION|Input validation/.test(badMsg), '非法参数被拒绝（' + badMsg.slice(0, 60) + '）');

  console.log('5. 碰撞体和触发区可视化');
  await call('run_control', { colliders: true, triggers: true });
  await sleep(300);
  st = await page.evaluate(() => window.__aigePlay.state());
  check(st.debugDraw.drawn.colliders >= 40 && st.debugDraw.drawn.triggers >= 2, '画出碰撞体 ' + st.debugDraw.drawn.colliders + ' 个、触发区 ' + st.debugDraw.drawn.triggers + ' 个（含传送点范围）');
  await saveShot(await call('run_observe', { screenshot: true }), backend + '-colliders');
  await call('run_control', { colliders: false, triggers: false });

  console.log('6. 脚本 SDK 运行时服务');
  const sdk = await page.evaluate(async () => {
    const s = window.__aigePlay.services;
    const out = {};
    s.ui.bar('hp', { value: 30, max: 100, x: 10, y: 5, label: '生命' });
    let used = -1;
    s.ui.actionBar('main', [{ key: '1', label: '冲刺', icon: '⚡' }, { key: '2', label: '格挡', icon: '🛡', cooldown: 0.5 }], (i) => { used = i; });
    s.ui.text('tip', '你好', { follow: 'Player' });
    s.ui.toast('提示');
    document.querySelector('.aige-ui .slot[data-i="0"]').click();
    out.used = used;
    const cardP = s.ui.cards({ title: '选择一个', options: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] });
    document.querySelectorAll('.aige-ui .card')[2].click();
    out.card = await cardP;
    const dlgP = s.ui.dialog({ speaker: '向导', text: '欢迎', buttons: ['好', '不'] });
    document.querySelectorAll('.aige-ui .dialog button')[1].click();
    out.dialog = await dlgP;
    await s.save.set('slot1', { lv: 3, items: ['a'] });
    out.save = await s.save.get('slot1');
    out.saveKeys = await s.save.list();
    out.ray = s.physics.raycast([0, 10, 0], [0, -1, 0], 50, { exclude: ['Player'] });
    out.move = s.physics.move('Player', [0.05, 0, 0]);
    out.overlap = s.physics.overlapSphere([-6, 1, 3], 0.5, { sensors: true }).length;
    s.animation.play('Bouncy', 'play');
    out.animState = s.animation.state('Bouncy');
    out.clips = s.animation.clips('Bouncy');
    s.camera.setAim([1, 0, 0]);
    s.camera.shake(0.2, 0.3);
    const h = s.audio.play(document.querySelector('[data-guid]')?.dataset.guid ?? 'none', { bus: 'ui' });
    h.stop();
    s.audio.setBusVolume('music', 0.5);
    out.music = s.audio.getBusVolume('music');
    out.teleport = s.scene.teleport('Player', 'east');
    out.scene = s.scene.current();
    out.tier = s.perf.tier();
    out.ui = window.__aigePlay.state().ui;
    return out;
  });
  check(sdk.used === 0 && sdk.card === 2 && sdk.dialog === 1, 'ui：动作栏点击、选择卡片、对话框按钮回调正确');
  check(sdk.ui.items.some((x) => x.id === 'hp') && sdk.ui.items.some((x) => x.id === 'tip'), 'ui：数值条、跟随文字');
  check(sdk.save?.lv === 3 && sdk.saveKeys.includes('slot1'), 'save：IndexedDB 读写');
  check(sdk.ray && sdk.ray.distance > 9.9 && sdk.ray.distance < 10.1, 'physics.raycast 命中地面（' + sdk.ray?.distance?.toFixed(2) + ' m，实体 ' + sdk.ray?.entity + '）');
  check(sdk.move && typeof sdk.move.grounded === 'boolean' && sdk.overlap === 1, 'physics.move（角色控制器）和 overlapSphere（触发区）');
  check(sdk.animState === 'play' && sdk.clips.includes('Idle'), 'animation：state / clips');
  check(sdk.music === 0.5 && sdk.teleport === true && sdk.tier, 'audio 总线音量、scene.teleport 到出生点、perf.tier');
  await sleep(500);
  const obs2 = await call('run_observe', { screenshot: true, state: { components: ['Transform'] }, logsSince: cursor });
  await saveShot(obs2, backend + '-sdk');
  const player = obs2.data.state.entities.find((e) => e.name === 'Player');
  check(player && Math.abs(player.components.Transform.pos[0] - 8) < 0.5, '传送后玩家在出生点附近（x=' + player?.components.Transform.pos[0].toFixed(2) + '）');
  const camE = obs2.data.state.entities.find((e) => e.name === 'Cam');
  check(camE && camE.components.Transform.pos[0] > 7 && camE.components.Transform.pos[2] < 5, '相机跟随到传送后的玩家（相机 ' + camE?.components.Transform.pos.map((x) => x.toFixed(1)).join(', ') + '）');
  const errs = obs2.data.logs.filter((l) => l.level === 'error');
  check(obs2.data.errors === 0, '运行日志 0 报错' + (errs.length ? '：' + errs.map((l) => l.msg).join(' | ').slice(0, 400) : ''));
  console.log('7. 场景切换、第三人称相机、传送点');
  await page.evaluate(() => window.__aigePlay.services.scene.load('scenes/third.scene.json', { spawn: 'start' }));
  await sleep(600);
  st = await page.evaluate(() => window.__aigePlay.state());
  let o3 = await call('run_observe', { screenshot: true, state: { components: ['Transform'] } });
  await saveShot(o3, backend + '-third');
  const hero = o3.data.state.entities.find((x) => x.name === 'Hero');
  const hp = hero?.components.Transform.pos ?? [0, 0, 0];
  check(st.scene === 'scenes/third.scene.json' && Math.abs(hp[0] - 2) < 0.3 && Math.abs(hp[2] - 2) < 0.3, 'scene.load 切到第二个场景，带 player 标签的实体放到出生点（' + hp.map((x) => x.toFixed(1)).join(', ') + '）');
  const c1 = st.camera;
  check(c1 && Math.abs(c1[0] - hp[0]) < 0.6 && c1[2] - hp[2] > 4.5 && c1[1] > hp[1] + 1.5, '第三人称相机在目标身后上方（相机 ' + c1 + '）');
  await page.evaluate(() => window.__aigePlay.services.camera.orbit(90, 0));
  await sleep(300);
  const c2 = (await page.evaluate(() => window.__aigePlay.state())).camera;
  check(c2 && c2[0] - hp[0] > 4.5 && Math.abs(c2[2] - hp[2]) < 0.8, 'camera.orbit(90°) 绕到目标侧面（相机 ' + c2 + '）');
  await page.evaluate(() => window.__aigePlay.services.scene.teleport('Hero', [-6, 1, -6]));
  await sleep(800);
  st = await page.evaluate(() => window.__aigePlay.state());
  o3 = await call('run_observe', { screenshot: false, state: { components: ['Transform'] } });
  const hero2 = o3.data.state.entities.find((x) => x.name === 'Hero');
  check(st.scene === 'scenes/main.scene.json' && hero2 && Math.abs(hero2.components.Transform.pos[0] - 8) < 0.5, '走进传送点回到主场景，Hero 被带过去并放到出生点 east（' + hero2?.components.Transform.pos.map((x) => x.toFixed(1)).join(', ') + '）');
  const o4 = await call('run_observe', { screenshot: false, logsSince: cursor });
  check(o4.data.errors === 0, '场景切换后运行日志 0 报错' + (o4.data.errors ? '：' + o4.data.logs.filter((l) => l.level === 'error').map((l) => l.msg).join(' | ').slice(0, 300) : ''));
  const prof = await page.evaluate(() => window.__aigePlay.profile(5));
  check(prof.byEntity.length > 0 && prof.byMaterial.length > 0 && prof.textures.count >= 1, '性能归因：按实体 ' + prof.byEntity.length + ' 行、按材质 ' + prof.byMaterial.length + ' 行、贴图 ' + prof.textures.count + ' 张 ≈ ' + prof.textures.estimatedMB + 'MB');
  console.log('    贴图前几名：' + JSON.stringify(prof.byTexture.slice(0, 3)));

  await call('run_stop');
  await sleep(300);
  const left = await page.evaluate(() => document.querySelectorAll('.aige-ui').length);
  check(left === 0, '停止运行后游戏 UI 覆盖层已移除');
  const q = await call('scene_query', { name: 'Player', fields: ['components.Transform.pos'] });
  check(q.data.items[0].components.Transform.pos[0] === 0, '停止后编辑数据未被运行改动');
  check(pageErrors.length === 0, '页面 0 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''));
  await page.close();
}
await browser.close();
await client.close();
console.log('\n截图目录：' + shotDir);
console.log(failures ? '\n通过 ' + passes + ' 项，失败 ' + failures + ' 项' : '\n全部通过（' + passes + ' 项）');
process.exit(failures ? 1 : 0);
