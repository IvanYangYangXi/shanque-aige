// 生成 templates/roguelike-hades/scenes/wilds/（野外区域：256m × 256m 分块大场景，docs/09 第 7 节）。
// 全部通过真实 MCP 工具完成（和 agent 在对话里做的一样）：world_manage → terrain_edit → foliage_scatter → scene_edit → navmesh_bake，
// 然后把项目里的 scenes/wilds/ 复制回模板。先运行 node templates/roguelike-hades.gen.mjs 和 pnpm build。
//   node templates/roguelike-hades.wilds.gen.mjs [--root <临时项目父目录>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const engine = path.resolve(here, '..');
const OUT = path.join(here, 'roguelike-hades');
const { values } = parseArgs({ options: { root: { type: 'string', default: path.resolve(engine, '../projects-hades2') } } });
const root = path.resolve(values.root);
await fs.mkdir(root, { recursive: true });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-wilds-gen', version: '0.1.0' });
await client.connect(transport);
const call = async (tool, args = {}) => {
  const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 600000 });
  const d = JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
  if (!d.ok) throw new Error(tool + ' 失败：' + JSON.stringify(d.error));
  return d.data;
};

const name = 'wilds-gen-' + Date.now().toString(36);
const created = await call('project_create', { name, template: 'roguelike-hades' });
const dir = created.path;
const SCENE = 'scenes/wilds/scene.json';
// 1. 大场景：4×4 块 × 64m = 256m，原点居中（-128～128），初始起伏 3m
await call('world_manage', { action: 'create', name: 'wilds', chunks: [4, 4], chunkSize: 64, noise: { amount: 3, scale: 55, seed: 7 } });
await call('world_manage', { action: 'configure', scene: SCENE, set: {
  layers: [{ name: '草地', color: '#4f7a3a' }, { name: '泥路', color: '#8a6f4a' }, { name: '岩地', color: '#77756d' }, { name: '暗草', color: '#3b5f30' }],
  streaming: { loadRadius: 96, unloadRadius: 128 },
}, label: '野外：图层和流式半径' });

// 关键地点（和场景实体一致）
const START = [0, 100], PORTAL = [0, 110];
const GATES = [['A', [-80, -60]], ['B', [90, -40]]];
const AREAS = [['Area_Ruins', [-40, 20], 'wild_pack'], ['Area_Bridge', [40, 30], 'wild_pack'], ['Area_Barrow', [-60, -20], 'wild_elite'], ['Area_Grove', [60, -10], 'wild_elite']];
const ROADS = [[[0, 112], [0, 60], [-40, 20], [-80, -55]], [[0, 60], [40, 30], [90, -35]]];

// 2. 地形：玩法区域压平到 0m，道路压平并刷成泥路，其余加一些丘陵
const flat = (c, r) => ({ op: 'flatten', center: c, radius: r, height: 0, strength: 1, falloff: 0.4 });
await call('terrain_edit', { scene: SCENE, label: '野外：压平入口、刷怪区和道路', ops: [
  flat(START, 14), flat(PORTAL, 6),
  ...GATES.map(([, p]) => flat(p, 14)), ...GATES.map(([, p]) => flat([p[0], p[1] + 5], 6)),
  ...AREAS.map(([, p]) => flat(p, 13)),
  ...ROADS.map((pts) => ({ op: 'flatten', points: pts, radius: 4.5, height: 0, strength: 1, falloff: 0.5 })),
  ...ROADS.map((pts) => ({ op: 'paint', points: pts, radius: 2.6, layer: 1, strength: 1, falloff: 0.3 })),
  { op: 'raise', center: [-100, 80], radius: 22, amount: 7, falloff: 0.8 }, { op: 'raise', center: [105, 70], radius: 25, amount: 9, falloff: 0.8 },
  { op: 'raise', center: [10, -105], radius: 30, amount: 8, falloff: 0.8 }, { op: 'paint', center: [10, -105], radius: 26, layer: 2, strength: 0.8, falloff: 0.6 },
  { op: 'paint', center: [-60, -20], radius: 16, layer: 3, strength: 0.7, falloff: 0.5 }, { op: 'paint', center: [60, -10], radius: 16, layer: 3, strength: 0.7, falloff: 0.5 },
] });

// 3. 植被：树和石头阻挡导航（obstacleRadius），灌木和草不阻挡；道路、入口、刷怪区周围擦掉
const types = [
  { id: 'tree', mesh: 'tree', color: '#2d6a4f', scale: [0.9, 1.4], obstacleRadius: 0.5 },
  { id: 'pine', mesh: 'pine', color: '#24523a', scale: [0.9, 1.5], obstacleRadius: 0.5 },
  { id: 'bush', mesh: 'bush', color: '#4d7a33', scale: [0.6, 1.2] },
  { id: 'rock', mesh: 'rock', color: '#6c757d', scale: [0.6, 1.6], obstacleRadius: 0.6 },
  { id: 'grass', mesh: 'grass', color: '#6f9a3c', scale: [0.7, 1.3] },
];
const all = { min: [-126, -126], max: [126, 126] };
await call('foliage_scatter', { scene: SCENE, label: '野外：树、灌木、石头、草', types, rules: [
  { type: 'tree', density: 0.006, region: all, slope: [0, 30], minSpacing: 4, seed: 1 },
  { type: 'pine', density: 0.004, region: all, slope: [0, 35], minSpacing: 4, seed: 2 },
  { type: 'bush', density: 0.01, region: all, minSpacing: 2, seed: 3 },
  { type: 'rock', density: 0.002, region: all, minSpacing: 5, seed: 4 },
  { type: 'grass', density: 0.05, region: all, layer: { index: 0, min: 0.5 }, seed: 5 },
] });
const ring = (c, r) => Array.from({ length: 10 }, (_v, i) => [Math.round((c[0] + Math.cos((i / 10) * Math.PI * 2) * r) * 10) / 10, Math.round((c[1] + Math.sin((i / 10) * Math.PI * 2) * r) * 10) / 10]);
const strip = (a, b, w) => { const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, nx = (-dz / l) * w, nz = (dx / l) * w; return [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]]; };
const holes = [ring(START, 14), ring(PORTAL, 6), ...GATES.map(([, p]) => ring(p, 14)), ...AREAS.map(([, p]) => ring(p, 13))];
for (const pts of ROADS) for (let i = 0; i + 1 < pts.length; i++) holes.push(strip(pts[i], pts[i + 1], 5));
await call('foliage_scatter', { scene: SCENE, label: '野外：清出道路和玩法区域', action: 'erase', erase: { polygons: holes, types: ['tree', 'pine', 'rock', 'bush'] } });

// 4. 实体：灯光、相机、出生点、回 Hub 的传送点、2 个地牢入口和回来点、4 个刷怪区、地点区域、道路样条
const T = (pos = [0, 0, 0], rot = [0, 0, 0]) => ({ pos, rot, scale: [1, 1, 1] });
const box = (size, color) => ({ shape: 'box', size, color, roughness: 0.9, metallic: 0, castShadow: false });
const ops = [
  { op: 'create', ref: 'sun', name: 'Sun', components: { Transform: T([0, 40, 0], [50, 30, 20]), Light: { type: 'directional', color: '#fff1dc', intensity: 2.6, castShadow: true } } },
  { op: 'create', ref: 'sky', name: 'SkyLight', components: { Transform: T([0, 8, 0]), SkyLight: { mode: 'colors', up: '#9fb3d9', down: '#3b3532', east: '#9aa59a', west: '#8f8a9e', south: '#b09a8a', north: '#8a8fb0', intensity: 1, background: false } } },
  { op: 'create', ref: 'cam', name: 'GameCamera', components: { Transform: T([0, 14, 112], [-55, 0, 0]), Camera: { fov: 50, near: 0.1, far: 800, main: true }, CameraFollow: { target: 'Player', mode: 'topdown', distance: 20, pitch: 55, yaw: 0, height: 1, lookAhead: 2, smoothing: 8, mouseOrbit: false, collide: false, fadeOccluders: true, fadeOpacity: 0.25 } } },
  { op: 'create', ref: 'start', name: 'WildStart', components: { Transform: T([START[0], 0.9, START[1]]), SpawnPoint: { name: 'wild_start' }, PlayerStart: { character: 'hero' } } },
  { op: 'create', ref: 'portal', name: 'HubPortal', components: { Transform: T([PORTAL[0], 0.1, PORTAL[1]]), Primitive: box([2.4, 0.2, 2.4], '#c77dff'), Portal: { targetScene: 'scenes/hub.scene.json', spawn: 'hub', radius: 1.4, triggerTag: 'player' } } },
];
for (const [g, p] of GATES) {
  ops.push({ op: 'create', name: 'CryptEntrance_' + g, components: { Transform: T([p[0], 0.1, p[1]]), Primitive: box([3, 0.2, 3], '#ff4d6d'), RunGate: { biome: 'crypt', scene: 'scenes/dungeon.scene.json', returnSpawn: 'gate_' + g + '_exit', radius: 1.8, label: '墓窟入口 ' + g }, Highlight: { enabled: true, color: '#ff4d6d', thickness: 2, pulse: 1 } } });
  ops.push({ op: 'create', name: 'CryptArch_' + g, tags: ['solid'], components: { Transform: T([p[0], 2, p[1] - 2]), Primitive: { ...box([5, 4, 0.8], '#2b2233'), castShadow: true }, Collider: { shape: 'auto' } } });
  ops.push({ op: 'create', name: 'Gate' + g + 'Exit', components: { Transform: T([p[0], 0.9, p[1] + 5]), SpawnPoint: { name: 'gate_' + g + '_exit' } } });
}
for (const [n, p, enc] of AREAS) ops.push({ op: 'create', name: n, folder: '刷怪区', components: { Transform: T([p[0], 0, p[1]]), SpawnArea: { encounter: enc, size: [14, 2, 14], activateDistance: 20, despawnDistance: 45, respawn: false, streamed: true }, RegionVolume: { shape: 'box', size: [14, 4, 14], points: [], kind: 'spawn', label: n, filterTag: 'player', color: '#ff7a59' } } });
for (const [n, p, s] of [['Loc_Ruins', [-40, 20], 30], ['Loc_Barrow', [-70, -45], 40], ['Loc_Grove', [70, -25], 40]]) ops.push({ op: 'create', name: n, folder: '地点', components: { Transform: T([p[0], 0, p[1]]), RegionVolume: { shape: 'box', size: [s, 6, s], points: [], kind: 'location', label: n.slice(4), filterTag: 'player', color: '#7cc7ff' } } });
ROADS.forEach((pts, i) => ops.push({ op: 'create', name: i ? 'Road_B' : 'Road', folder: '路径', components: { Transform: T(), Spline: { points: pts.map(([x, z]) => [x, 0.05, z]), closed: false, tension: 0.5, width: 4, color: '#a68a64' } } }));
await call('scene_edit', { scene: SCENE, label: '野外：入口、刷怪区、地点、道路', ops });

// 5. 导航网格（地形 + 拱门 + 树和石头）
const nb = await call('navmesh_bake', { scene: SCENE, wait: true });
const st = nb.job?.result?.stats;
console.log('导航：' + JSON.stringify(st));
const info = await call('world_manage', { action: 'info', scene: SCENE });
console.log('植被：' + JSON.stringify(info.foliage ?? info.foliageCount ?? '').slice(0, 300));

// 6. 等写盘后复制回模板
await new Promise((r) => setTimeout(r, 1500));
await client.close();
await fs.cp(path.join(dir, 'scenes/wilds'), path.join(OUT, 'scenes/wilds'), { recursive: true, force: true });
console.log('已生成 ' + path.join(OUT, 'scenes/wilds') + '（临时项目 ' + dir + '）');
process.exit(0);
