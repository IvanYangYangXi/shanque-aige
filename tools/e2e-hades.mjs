// hades 车道自测（docs/10 M3；真实 MCP stdio + Playwright 打开编辑器页面，本机 Edge）：
// project_create(template=roguelike-hades) → 打开 → script_check 0 错误 → project_validate 0 错误 → 编辑器扩展（命令、面板、检视器、手柄）
// → run_start → 从 Hub 走进地牢入口（切换场景）→ 第一个房间清场 → 奖励三选一 → 选奖励 → 门打开 → 进入下一个房间
// → 同种子房间图相同（编辑器的房间图预览命令和运行中的结果一致）→ 对话式改造（table_write：换主角模型和数值、加敌人行、加技能行）后运行不报错
// → 最小闭环：把房间链缩短为 2（战斗 → Boss），打完 Boss 回到 Hub，局外货币增加。
// hades2 车道追加：navmesh_bake（地牢展开预制体、野外分块大场景）、prefab-nav 校验器（含反例）、换主角颜色、野外贴地和导航追击、
//   sim_run 100 局（通过率 60%～80%、0 超时、≤ 5 分钟）。
// 用法：node tools/e2e-hades.mjs [--root <项目父目录>] [--name hades-e2e] [--playwright <playwright-core 目录>] [--headed]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: path.resolve(engine, '../projects-hades') },
  name: { type: 'string', default: 'hades-e2e' },
  playwright: { type: 'string', default: 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/playwright/node_modules/playwright-core' },
  headed: { type: 'boolean', default: false },
} });
const { chromium } = createRequire(import.meta.url)(values.playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; return cond; };
const t0 = Date.now();

/** 一个白盒立方体 glb（“换主角模型”用） */
function makeGlb(color = [0.9, 0.3, 0.2]) {
  const P = [], N = [], I = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]];
  for (const [n, u, v] of faces) {
    const b = P.length / 3;
    for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) for (let k = 0; k < 3; k++) { P.push(0.5 * (n[k] + a * u[k] + c * v[k]) * (k === 1 ? 1.8 : 0.9)); N.push(n[k]); }
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const parts = [new Float32Array(P), new Float32Array(N), new Uint16Array(I)];
  const views = []; let off = 0; const bin = [];
  for (const p of parts) { const b = Buffer.from(p.buffer); const pad = (4 - (b.length % 4)) % 4; views.push({ buffer: 0, byteOffset: off, byteLength: b.length }); bin.push(b, Buffer.alloc(pad)); off += b.length + pad; }
  const gltf = {
    asset: { version: '2.0', generator: 'aige-e2e-hades' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Hero', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: 'HeroMat', pbrMetallicRoughness: { baseColorFactor: [...color, 1], roughnessFactor: 0.6, metallicFactor: 0 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-0.45, -0.9, -0.45], max: [0.45, 0.9, 0.45] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    bufferViews: views, buffers: [{ byteLength: off }],
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const body = Buffer.concat(bin);
  const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([header, ch(json.length, 0x4e4f534a), json, ch(body.length, 0x004e4942), body]);
}

// ---------- MCP ----------
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const projName = values.name + '-' + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
const dir = path.join(root, projName);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-hades', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  let body;
  try { body = JSON.parse(text); } catch { body = { ok: false, error: { code: 'MCP_INPUT', message: text } }; }
  return body;
};
const ev = async (expr) => { const r = await call('run_eval', { expr }); if (!r.ok) console.log('    run_eval 失败：' + expr + ' → ' + JSON.stringify(r.error).slice(0, 300)); return r.ok ? r.data.value : undefined; };
const input = async (steps, realtime = true) => { const r = await call('run_input', { steps, realtime }); if (!r.ok) console.log('    run_input 失败：' + JSON.stringify(r.error).slice(0, 300)); return r; };
const until = async (expr, ms = 8000, step = 200) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(step); } return v; };

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log('MCP 工具 ' + tools.length + ' 个');
check(tools.includes('editor_command'), '注册了 editor_command');

console.log('1. 从模板新建项目');
const created = await call('project_create', { name: projName, displayName: '类哈迪斯自测', template: 'roguelike-hades' });
check(created.ok, 'project_create(template=roguelike-hades)' + (created.ok ? '' : '：' + JSON.stringify(created.error)));
const pj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
check(Object.keys(pj.modules).length === 10, 'project.json 引用 10 个玩法模块：' + Object.keys(pj.modules).join('、'));
const tq = await call('table_query', {});
check(tq.ok && tq.data.tables.length === 9, '9 张配表：' + tq.data?.tables?.map((t) => t.name + '(' + t.rows + ')').join('、'));
const rowsOf = (n) => tq.data.tables.find((t) => t.name === n)?.rows ?? 0;
check(rowsOf('rewards') === 20 && rowsOf('status_effects') === 6 && rowsOf('rooms') === 8 && rowsOf('characters') === 1, '内容数量：奖励 20、状态 6、房间 8、角色 1');
const abil = await call('table_query', { table: 'abilities', where: { type: { in: ['attack', 'special', 'cast', 'dashAttack'] } }, limit: 100 });
const playerAbilities = abil.data.rows.filter((r) => !/^(e|b)_/.test(r.id));
check(playerAbilities.length === 8 && playerAbilities.some((r) => r.type === 'dashAttack'), '玩家技能 8 个（含冲刺攻击）：' + playerAbilities.map((r) => r.id).join('、'));
const en = await call('table_query', { table: 'enemies', limit: 100 });
check(en.data.rows.filter((r) => !r.boss).length === 5 && en.data.rows.filter((r) => r.boss).length === 1, '普通敌人 5 种 + Boss 1 个');
const prefabs = (await fs.readdir(path.join(dir, 'prefabs/rooms'))).filter((f) => f.endsWith('.prefab.json'));
check(prefabs.length === 8, '房间预制体 8 个');

console.log('2. 脚本和校验');
const sc = await call('script_check', {});
check(sc.ok && sc.data.errors === 0, 'script_check 0 错误（warnings ' + sc.data?.warnings + '）' + (sc.data?.errors ? JSON.stringify(sc.data.diagnostics.slice(0, 3)) : ''));
check(sc.data.components.includes('RoomBounds') && sc.data.components.includes('Health') && sc.data.systems.some((s) => s.name === 'Room.Director'), '模块的组件和系统进了注册表（' + sc.data.components.length + ' 个组件，' + sc.data.systems.length + ' 个系统）');
check(sc.data.systems.find((s) => s.name === 'Room.Director')?.file?.startsWith('@aige/mod-roomgraph/'), '系统的定义位置显示为模块路径：' + sc.data.systems.find((s) => s.name === 'Room.Director')?.file);
// 导航网格（派生数据）：地牢（展开房间预制体的地面、墙、柱子）和野外大场景（地形 + 树石）
const navD = await call('navmesh_bake', { scene: 'scenes/dungeon.scene.json', wait: true });
const nsD = navD.data?.job?.result?.stats;
check(navD.ok && nsD && nsD.tiles >= 16 && navD.data.job.result.obstacles >= 80, '地牢 navmesh_bake：' + nsD?.tiles + ' Tile、' + nsD?.polygons + ' 多边形、' + navD.data?.job?.result?.obstacles + ' 个碰撞体（房间预制体展开后参与烘焙）');
const navW = await call('navmesh_bake', { scene: 'scenes/wilds/scene.json', wait: true });
const nsW = navW.data?.job?.result?.stats;
check(navW.ok && nsW && nsW.coverage > 0.8 && navW.data.job.result.terrainTriangles > 0, '野外大场景 navmesh_bake：' + nsW?.tiles + ' Tile，覆盖 ' + nsW?.coverage + '，树石阻挡 ' + navW.data?.job?.result?.obstacles);
const wi = await call('world_manage', { action: 'info', scene: 'scenes/wilds/scene.json' });
const folTotal = Object.values(wi.data?.foliage ?? {}).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
check(wi.ok && wi.data.chunks === 16 && wi.data.chunkSize === 64 && folTotal > 1000, '野外是 4×4 区块（256m×256m）分块大场景，植被 ' + folTotal + ' 株');
const pv = await call('project_validate', {});
check(pv.ok && pv.data.errors === 0, 'project_validate 0 错误' + (pv.data?.errors ? JSON.stringify(pv.data.issues.slice(0, 3)) : ''));
check(pv.data?.validators?.some((v) => v.id === 'prefab-nav' && v.errors === 0), '校验器 prefab-nav：8 个房间预制体的导航网格都能烘焙（' + pv.data?.validators?.find((v) => v.id === 'prefab-nav')?.ms + 'ms）');
// 反例：地面没有 Collider 的房间预制体 → prefab-nav 报错；去掉 nav-required 标签后不再检查
const hall = JSON.parse(await fs.readFile(path.join(dir, 'prefabs/rooms/r_hall.prefab.json'), 'utf8'));
const broken = { ...hall, id: 'a_' + '0'.repeat(23) + 'E2E', name: '坏房间', entities: hall.entities.map((e) => e.name === 'Floor' ? { ...e, components: { Transform: e.components.Transform, Primitive: e.components.Primitive } } : e).filter((e) => !(e.tags ?? []).includes('solid') || e.name.startsWith('Wall')) };
const brokenPath = path.join(dir, 'prefabs/rooms/_broken.prefab.json');
await fs.writeFile(brokenPath, JSON.stringify(broken, null, 2));
await sleep(600);
const pvBad = await call('project_validate', {});
check(pvBad.ok && pvBad.data.issues.some((i) => i.validator === 'prefab-nav' && i.severity === 'error' && i.file.includes('_broken')), '反例：地面没有 Collider 的房间预制体被 prefab-nav 报错：' + pvBad.data?.issues?.find((i) => i.validator === 'prefab-nav')?.reason);
broken.entities[0].tags = [];
await fs.writeFile(brokenPath, JSON.stringify(broken, null, 2));
await sleep(600);
const docs = await call('sdk_docs', { topic: 'components' });
check(docs.ok && docs.data.markdown.includes('RoomDoor') && docs.data.markdown.includes('@aige/mod-'), 'sdk_docs 列出模块组件（带来源）');

console.log('3. 打开编辑器页面、编辑器扩展');
const open = await call('project_open', { path: dir });
const browser = await chromium.launch({ channel: 'msedge', headless: !values.headed, args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(open.data.url);
await page.waitForSelector('.conn.open', { timeout: 30000 });
await page.waitForFunction(() => window.__aige?.state().stats.fps > 0, null, { timeout: 30000 });
await sleep(800);
const list = await call('editor_command', { list: true });
const reg = list.data?.registered;
check(list.ok && reg && reg.errors.length === 0, '编辑器扩展加载成功（入口 ' + reg?.sources?.length + ' 个）' + (reg?.errors?.length ? '：' + reg.errors[0] : ''));
check(['ComboTimeline', 'Abilities'].some((c) => reg?.inspectors?.some((i) => i.id === c)), '检视器：技能时间轴');
check(reg?.panels?.some((p) => p.id === 'roomgraph.preview'), '面板：房间图预览');
check(['combat.hitboxes', 'ai.state', 'roomgraph.doors', 'encounter.spawns'].every((g) => reg?.gizmos?.some((x) => x.id === g)), '手柄：受击框、AI 状态、门的朝向、刷怪点：' + reg?.gizmos?.map((g) => g.id).join('、'));
check(reg?.tools?.some((t) => t.id === 'encounter.spawnTool'), '视口工具：刷怪点工具');
// 低成本模型曾把 rows 当作写入参数，导致成功返回但没有改动。
const emptyWrite = await call('table_write', { table: 'rooms', rows: [{ id: 'typo' }] });
check(!emptyWrite.ok && emptyWrite.error?.code === 'VALIDATION_FAILED' && emptyWrite.error.message.includes('upsert'), '空写入给出 upsert 修复提示');
const planned = await call('editor_command', { id: 'roomgraph.planRoute', args: { biome: 'crypt', route: ['combat', 'reward', 'boss'], seed: 7 } });
const routePlan = planned.data?.result;
check(planned.ok && routePlan.graph.nodes.map((n) => n.type).join('/') === 'combat/reward/boss' &&
  routePlan.tableWrite.table === 'biomes' && routePlan.tableWrite.upsert[0].branchChance === 0, '三房路线预览给出可写入补丁，不改变原来的七房路线');
const prev = await call('editor_command', { id: 'roomgraph.generate', args: { seed: 7 } });
const prev2 = await call('editor_command', { id: 'roomgraph.generate', args: { seed: 7 } });
const prev3 = await call('editor_command', { id: 'roomgraph.generate', args: { seed: 8 } });
check(prev.ok && prev.data.result.nodes >= 7, '房间图预览命令：种子 7 生成 ' + prev.data?.result?.nodes + ' 个房间');
check(prev.ok && prev.data.result.signature === prev2.data.result.signature && prev.data.result.signature !== prev3.data.result.signature, '同种子同结果、不同种子不同结果');
await page.click('text=房间图');
await sleep(300);
check(await page.locator('.ext-panel svg').count() > 0, '底部“房间图”面板画出了房间图');
// 刷怪点工具：选中工具后点视口，新建一个 EnemySpawn（可撤销）
const spawnTool = await call('editor_command', { id: 'encounter.addSpawn', args: { pos: [3, 0, 3] } });
const q = await call('scene_query', { components: ['EnemySpawn'] });
check(spawnTool.ok && q.data?.total === 1, '刷怪点命令新建了 EnemySpawn（' + q.data?.total + ' 个）' + (spawnTool.ok ? '' : JSON.stringify(spawnTool.error)));
await call('editor_undo', {});

console.log('4. 运行：Hub → 地牢入口 → 第一个房间');
const run = await call('run_start', { seed: 7 });
check(run.ok, 'run_start（seed 7）' + (run.ok ? '' : JSON.stringify(run.error)));
check(run.data?.actions?.includes('choose1') && run.data.actions.includes('dash'), '动作：' + run.data?.actions?.join('、'));
await until("count('PlayerCharacter') > 0", 5000);
check(await ev("find('Player') !== null && get('Player','Health').max === 100"), '在 Hub 按 characters 表生成了玩家（生命 100）');
await input([{ do: 'moveTo', entity: 'Player', to: 'DungeonGate', tolerance: 0.6, timeout: 10 }]);
const phase = await until("get('Player','RunState') && get('Player','RunState').phase === 'fight' && get('Player','RunState').phase", 10000);
check(phase === 'fight', '走进入口 → 切换到地牢场景，进入第一个房间开始战斗（phase=' + phase + '）');
const sig1 = await ev("get('Player','RunState').signature");
const runSeed = await ev("get('Player','RunState').seed");
const same = await call('editor_command', { id: 'roomgraph.generate', args: { seed: runSeed } });
check(!!sig1 && same.ok && same.data.result.signature === sig1, '编辑器预览（种子 ' + runSeed + '）和运行中的房间图一致');
check(await ev("tables.get('rooms', get('Player','RunState').graph.nodes[0].room).type === 'combat'"), '第一个房间是战斗房');

async function clearRoom(label, maxRounds = 40) {
  for (let i = 0; i < maxRounds; i++) {
    const ids = await ev("query('EnemyTag').filter(e => !e.Health.dead).map(e => e.id)");
    const ph = await ev("get('Player','RunState').phase");
    if (ph === 'dead' || ph === 'idle') { console.log('    ' + label + '：玩家倒下了（phase=' + ph + '）'); return false; }
    if ((!ids || !ids.length) && ph !== 'fight') return true;
    if (!ids || !ids.length) { await input([{ do: 'wait', seconds: 0.4 }]); continue; }
    // 走过去砍；远程敌人会拉开距离，每隔几轮补一发魂弹（施法会自动瞄准前方最近的敌人）
    const mv = await input([{ do: 'moveTo', entity: 'Player', to: ids[0], tolerance: 1.4, timeout: 3 }]);
    const far = (mv.data?.steps?.[0]?.finalDistance ?? 0) > 2;
    // 追不上（远程敌人拉开距离）就补一发魂弹（施法自动瞄准前方最近的敌人），贴身就砍，隔几轮用一次范围技能
    await input(far ? [{ do: 'press', action: 'cast' }, { do: 'wait', seconds: 0.35 }] : [{ do: 'hold', action: 'attack', seconds: 0.9 }, ...(i % 4 === 3 ? [{ do: 'hold', action: 'special', seconds: 0.5 }] : [])]);
    if (i === maxRounds - 1) console.log('    剩余敌人：' + JSON.stringify(await ev("query('EnemyTag').map(e => [e.EnemyTag.enemy, e.Transform.pos.map(v => Math.round(v * 10) / 10), e.Health.current, e.AiBrain.state])")) + ' 玩家：' + JSON.stringify(await ev("get('Player','Transform').pos")));
  }
  console.log('    ' + label + '：' + maxRounds + ' 轮后还没清场');
  return false;
}
check(await clearRoom('第一个房间'), '用 run_input 走位 + 攻击清场');
const offer = await until("get('Player','RewardState').open && get('Player','RewardState').offer", 5000);
check(Array.isArray(offer) && offer.length === 3 && new Set(offer).size === 3, '清场后出现奖励三选一：' + JSON.stringify(offer));
check(await ev("query('EnemyTag').length === 0 && get('Player','RunState').roomsCleared === 1"), '房间计入已清（roomsCleared = 1）');
await input([{ do: 'press', action: 'choose1' }, { do: 'wait', seconds: 0.2 }]);
const picked = await ev("get('Player','RewardState').picked");
check(Array.isArray(picked) && picked[0] === offer[0] && !(await ev("get('Player','RewardState').open")), '按 1 选了第一个奖励：' + picked?.[0]);
const doors = await until("get('Player','RunState').phase === 'doors' && get('Player','RunState').doors", 3000);
check(Array.isArray(doors) && doors.length >= 1, '门打开了（' + doors?.length + ' 扇，通向节点 ' + doors?.map((d) => d.node).join('、') + '）');
await input([{ do: 'moveTo', entity: 'Player', to: doors[0].pos, tolerance: 0.5, timeout: 10 }]);
const node1 = await until("get('Player','RunState').node !== 0 && get('Player','RunState').node", 3000);
check(node1 === doors[0].node, '走进门 → 进入下一个房间（节点 ' + node1 + '，深度 ' + (await ev("get('Player','RunState').depth")) + '）');
const obs1 = await call('run_observe', { logLimit: 50 });
check(obs1.ok && obs1.data.scriptErrors.length === 0, '运行中没有脚本报错' + (obs1.data?.scriptErrors?.length ? '：' + JSON.stringify(obs1.data.scriptErrors[0]) : ''));

console.log('5. 同种子 → 同一张房间图');
await call('run_stop', {});
await call('run_start', { seed: 7 });
await until("count('PlayerCharacter') > 0", 5000);
await input([{ do: 'moveTo', entity: 'Player', to: 'DungeonGate', tolerance: 0.6, timeout: 10 }]);
await until("get('Player','RunState') && get('Player','RunState').phase === 'fight'", 10000);
const sig2 = await ev("get('Player','RunState').signature");
check(sig2 === sig1, '重新 run_start(seed 7) 后房间图相同');
await call('run_stop', {});

console.log('6. 对话式改造（模拟 agent：table_write）');
const src = path.join(root, '_e2e-src'); await fs.mkdir(src, { recursive: true });
await fs.writeFile(path.join(src, 'hero_block.glb'), makeGlb());
const imp = await call('asset_import', { paths: [path.join(src, 'hero_block.glb')], wait: true });
const heroModel = imp.data?.imported?.[0]?.guid;
check(imp.ok && !!heroModel, '导入新的主角模型');
const w1 = await call('table_write', { table: 'characters', upsert: [{ id: 'hero', model: heroModel, hp: 150, speed: 8 }] });
check(w1.ok, '换主角模型和数值（hp 150、speed 8）' + (w1.ok ? '' : JSON.stringify(w1.error)));
const w2 = await call('table_write', { table: 'enemies', upsert: [{ id: 'wraith', name: '怨灵', color: '#9bf6ff', size: [0.8, 1.7, 0.8], hp: 24, armor: 0, speed: 4.2, behavior: 'ranged', attack: 'e_shot', special: null, cast: null, perception: 20, attackRange: 8, preferredDistance: 6, gold: 5, boss: false }] });
check(w2.ok, '加一个新敌人行（wraith）' + (w2.ok ? '' : JSON.stringify(w2.error)));
const w3 = await call('table_write', { table: 'encounters', upsert: [{ id: 'enc_intro', waves: [{ enemies: [{ enemy: 'husk', count: 1 }, { enemy: 'wraith', count: 1 }] }] }] });
check(w3.ok, '把新敌人放进第一个房间的遭遇');
const w4 = await call('table_write', { table: 'abilities', upsert: [{ id: 'frost_wave', name: '霜潮', text: '以自身为中心的冰霜冲击', type: 'special', damage: 20, shape: 'circle', range: 3.5, cooldown: 1.5, charges: 1, windup: 0.15, active: 0.06, recovery: 0.25, knockback: 1.5, status: 'chill', color: '#9bf6ff' }] });
check(w4.ok, '加一个新技能行（frost_wave）' + (w4.ok ? '' : JSON.stringify(w4.error)));
const w5 = await call('table_write', { table: 'characters', upsert: [{ id: 'hero', abilities: { attack: 'strike_1', special: 'frost_wave', cast: 'spirit_bolt', dashAttack: 'dash_strike' } }] });
check(w5.ok, '主角的特殊攻击换成新技能');
const pv2 = await call('project_validate', {});
check(pv2.ok && pv2.data.errors === 0, '改造后 project_validate 0 错误');
const sc2 = await call('script_check', {});
check(sc2.ok && sc2.data.errors === 0, '改造后 script_check 0 错误');
const run2 = await call('run_start', { seed: 11 });
check(run2.ok, 'run_start（seed 11）');
await until("count('PlayerCharacter') > 0", 5000);
check(await ev("get('Player','Health').max === 150 && get('Player','Model').asset === '" + heroModel + "' && get('Player','CharacterMotor').speed === 8"), '新角色数值和模型生效（生命 150、移速 8、Model）');
await input([{ do: 'moveTo', entity: 'Player', to: 'DungeonGate', tolerance: 0.6, timeout: 10 }]);
await until("get('Player','RunState') && get('Player','RunState').phase === 'fight'", 10000);
const kinds = await until("query('EnemyTag').length >= 2 && query('EnemyTag').map(e => e.EnemyTag.enemy)", 4000);
check(Array.isArray(kinds) && kinds.includes('wraith'), '第一个房间刷出了新敌人：' + JSON.stringify(kinds));
await input([{ do: 'hold', action: 'special', seconds: 0.4 }]);
check(await ev("events('ability.used').some(e => e.data.ability === 'frost_wave')"), '新技能可以释放（ability.used frost_wave）');
check(await clearRoom('改造后的第一个房间'), '改造后照样清场');
const obs2 = await call('run_observe', { logLimit: 100 });
check(obs2.ok && obs2.data.scriptErrors.length === 0 && !obs2.data.logs.some((l) => l.level === 'error'), '改造后运行 0 报错' + (obs2.data?.logs?.filter((l) => l.level === 'error').slice(0, 2).map((l) => l.msg).join('；') ?? ''));
await call('run_stop', {});

console.log('7. 最小闭环：Hub → 房间链（战斗 → Boss）→ 回 Hub，局外成长');
// 换主角颜色（白盒）：去掉模型后用表里的颜色
const wc = await call('table_write', { table: 'characters', upsert: [{ id: 'hero', model: null, color: '#ffb703' }] });
check(wc.ok, '换主角颜色（model 置空、color #ffb703）');
await call('table_write', { table: 'biomes', upsert: [{ id: 'crypt', length: 2, required: [{ type: 'boss', minDepth: 1, maxDepth: 1 }], branchChance: 0 }] });
await call('table_write', { table: 'enemies', upsert: [{ id: 'warden', hp: 60 }] });
await call('table_write', { table: 'encounters', upsert: [{ id: 'enc_boss', waves: [{ enemies: [{ enemy: 'warden', count: 1 }] }] }] });
await call('run_start', { seed: 3 });
await until("count('PlayerCharacter') > 0", 5000);
check(await ev("get('Player','Primitive') && get('Player','Primitive').color === '#ffb703' && get('Player','Health').max === 150"), '新颜色生效（白盒胶囊 #ffb703，生命仍是 150）');
const cur0 = await until("get('Player','MetaProgress') && get('Player','MetaProgress').currency + 1", 3000);
await input([{ do: 'moveTo', entity: 'Player', to: 'DungeonGate', tolerance: 0.6, timeout: 10 }]);
await until("get('Player','RunState') && get('Player','RunState').phase === 'fight'", 10000);
check(await clearRoom('闭环第 1 个房间'), '第 1 个房间清场');
await until("get('Player','RewardState').open", 3000);
await input([{ do: 'press', action: 'choose2' }, { do: 'wait', seconds: 0.2 }]);
const d1 = await until("get('Player','RunState').phase === 'doors' && get('Player','RunState').doors", 3000);
await input([{ do: 'moveTo', entity: 'Player', to: d1[0].pos, tolerance: 0.5, timeout: 10 }]);
const bossRoom = await until("get('Player','RunState').graph.nodes[get('Player','RunState').node].type === 'boss'", 3000);
check(bossRoom, '进入 Boss 房');
await until("count('EnemyTag') > 0", 3000);
check(await ev("query('EnemyTag').some(e => e.EnemyTag.enemy === 'warden')"), 'Boss 出现');
check(await clearRoom('Boss 房', 60), '打败 Boss');
const exit = await until("get('Player','RunState').phase === 'doors' && get('Player','RunState').doors", 4000);
check(Array.isArray(exit) && exit[0].node === -1, 'Boss 房的出口打开（结束本局）');
await input([{ do: 'moveTo', entity: 'Player', to: exit[0].pos, tolerance: 0.5, timeout: 10 }]);
const back = await until("count('RunGate') > 0 && !get('Player','RunState').active", 8000);
check(back, '回到 Hub');
const cur1 = await until("get('Player','MetaProgress').currency", 3000);
check((cur1 ?? 0) > (cur0 ?? 1) - 1, '局外货币增加：' + ((cur0 ?? 1) - 1) + ' → ' + cur1);
check(await ev("get('Player','MetaProgress').wins === 1 && get('Player','MetaProgress').runs === 1"), '局外记录：通关 1 次（runs 1、wins 1）');
const obs3 = await call('run_observe', { logLimit: 200 });
check(obs3.ok && obs3.data.scriptErrors.length === 0, '闭环中没有脚本报错');

console.log('8. 野外区域 ↔ 房间链');
await input([{ do: 'moveTo', entity: 'Player', to: 'WildsPortal', tolerance: 0.5, timeout: 10 }]);
const inWild = await until("count('SpawnArea') === 4 && count('PlayerCharacter') === 1", 8000);
check(inWild, 'Hub 的传送点 → 野外场景（4 个刷怪区）');
check(await ev("count('RunGate') === 2"), '野外有 2 个地牢入口');
check(await ev("query('SpawnArea').every(e => e.SpawnArea.streamed === true)"), '刷怪区跟随区块加载（SpawnArea.streamed）');
await input([{ do: 'moveTo', entity: 'Player', to: [-30, 0, 32], tolerance: 1, timeout: 30 }], false);
const act = await until("query('SpawnArea').filter(e => e.SpawnArea.active).map(e => e.name)", 3000);
const wildEnemies = await until("count('EnemyTag')", 3000);
check(Array.isArray(act) && act.includes('Area_Ruins') && wildEnemies > 0, '靠近刷怪区 → 激活并刷怪：' + JSON.stringify(act) + '，' + wildEnemies + ' 个敌人');
const py = await ev("get('Player','Transform').pos[1]");
check(typeof py === 'number' && py > 0.5 && py < 6, '角色贴着地形走（y = ' + (Math.round(py * 100) / 100) + '）');
const agents = await until("query('AiBrain').filter(e => e.AiBrain.state === 'chase' || e.AiBrain.state === 'attack' || e.AiBrain.state === 'shoot').length", 4000);
check(agents > 0, '野外敌人用导航网格追击（' + agents + ' 个在追击 / 攻击）');
await input([{ do: 'moveTo', entity: 'Player', to: [40, 0, 95], tolerance: 1, timeout: 30 }], false);
check(await until("!query('SpawnArea').some(e => e.SpawnArea.active) && count('EnemyTag') === 0", 3000), '走远 → 刷怪区回收');
await input([{ do: 'moveTo', entity: 'Player', to: 'CryptEntrance_A', tolerance: 0.6, timeout: 40 }], false);
const wildRun = await until("get('Player','RunState') && get('Player','RunState').active && get('Player','RunState').phase === 'fight' && get('Player','RunState').returnSpawn", 10000);
check(wildRun === 'gate_A_exit', '野外入口 A → 地牢（结束后回到 gate_A_exit）');
check(await clearRoom('野外进入的第 1 个房间'), '清场');
await until("get('Player','RewardState').open", 3000);
await input([{ do: 'press', action: 'choose3' }, { do: 'wait', seconds: 0.2 }]);
const wd = await until("get('Player','RunState').phase === 'doors' && get('Player','RunState').doors", 3000);
await input([{ do: 'moveTo', entity: 'Player', to: wd[0].pos, tolerance: 0.5, timeout: 10 }]);
await until("count('EnemyTag') > 0", 3000);
check(await clearRoom('Boss 房（第二次）', 60), '打败 Boss');
const wx = await until("get('Player','RunState').phase === 'doors' && get('Player','RunState').doors", 6000);
if (!check(Array.isArray(wx), 'Boss 房出口打开')) console.log('    状态：' + JSON.stringify(await ev("({ phase: get('Player','RunState').phase, hp: get('Player','Health').current, node: get('Player','RunState').node, enemies: count('EnemyTag') })")));
else await input([{ do: 'moveTo', entity: 'Player', to: wx[0].pos, tolerance: 0.5, timeout: 10 }]);
const backWild = await until("count('SpawnArea') === 4 && !get('Player','RunState').active && get('Player','Transform').pos", 8000);
check(Array.isArray(backWild) && Math.hypot(backWild[0] + 80, backWild[2] + 55) < 2, '通关后回到野外入口 A 外面：' + JSON.stringify(backWild?.map((v) => Math.round(v * 10) / 10)));
check(await ev("get('Player','MetaProgress').wins === 2"), '局外记录：通关 2 次');
const obs4 = await call('run_observe', { logLimit: 200, screenshot: true });
check(obs4.ok && obs4.data.scriptErrors.length === 0 && !obs4.data.logs.some((l) => l.level === 'error'), '野外流程 0 报错' + (obs4.data?.logs?.filter((l) => l.level === 'error').slice(0, 2).map((l) => l.msg).join('；') ?? ''));
const shot = obs4.data?.screenshot ?? null;
void shot;
await call('run_stop', {});
check(pageErrors.length === 0, '页面 0 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 2).join('；') : ''));

console.log('9. 数值回归：rogue Bot 跑 100 局（docs/09 第 9 节、docs/10 M3）');
// 恢复模板数值（上面的步骤改过主角、Boss、房间链长度和第一个遭遇）
for (const tn of ['characters', 'enemies', 'encounters', 'biomes', 'abilities']) await fs.copyFile(path.join(engine, 'templates/roguelike-hades/tables', tn + '.table.json'), path.join(dir, 'tables', tn + '.table.json'));
await sleep(800);
const simT0 = Date.now();
const sim = await call('sim_run', { scene: 'scenes/dungeon.scene.json', runs: 100, seed: 1, duration: 300, bot: { name: 'rogue' }, wait_ms: 300000 });
const simMs = Date.now() - simT0;
const sum = sim.data?.job?.result?.summary;
const win = sum?.outcomes?.win?.rate ?? 0, tout = sum?.outcomes?.timeout?.count ?? 0;
check(sim.ok && sum?.runs === 100, 'sim_run 100 局完成，用时 ' + (simMs / 1000).toFixed(1) + ' 秒（M3 要求 ≤ 300 秒）');
check(simMs <= 300000, 'Bot 跑 100 局 ≤ 5 分钟');
check(win >= 0.6 && win <= 0.8, '第一个生物群系通过率 ' + Math.round(win * 100) + '%（目标 60%～80%）');
check(tout === 0, '卡住超时 0 局（timeout ' + tout + '）');
check((sum?.scriptErrors?.length ?? 0) === 0, '模拟中没有脚本报错');

await page.close();
await browser.close();
await client.close();
console.log((failures ? '失败 ' + failures + ' 项，' : '全部通过，') + '通过 ' + passes + ' 项，用时 ' + Math.round((Date.now() - t0) / 1000) + ' 秒');
process.exit(failures ? 1 : 0);