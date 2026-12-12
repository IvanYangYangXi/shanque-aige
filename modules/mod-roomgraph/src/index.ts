// mod-roomgraph：房间预制体规范、房间图、门和出入口、一局的流程（docs/09 第 4、6 节）。
// 房间预制体（prefabs/rooms/*.prefab.json）规范：根实体带 RoomBounds；子实体至少一个 RoomDoor、一个 PlayerSpawn、
//   若干 EnemySpawn（mod-encounter）；障碍物带 solid 标签。房间实例摆在地牢场景里（互不重叠），按房间图在它们之间传送。
// 一局的流程（RunState 记在玩家实体上，切换场景时跟着玩家走）：
//   RunGate（Hub 或野外的入口）→ 生成房间图（种子来自 rng.fork('run')，同一个运行种子得到同一张图）→ 进入第 0 个房间
//   → 战斗房：encounter.start → encounter.cleared → reward.offer（mod-reward 三选一）→ reward.closed → 开门
//   → 玩家走进门 → 下一个房间 … → Boss 房清场 → run.end { victory: true } → 回到出发点（Hub 或野外入口）。
//   玩家死亡 → run.end { victory: false } → 回到 Hub。
// 场景切换用 SDK 的 scene.load（keep 玩家）；没有这个能力或目标就是当前场景时，直接传送。
import * as sdk from '@aige/sdk';
import { defineComponent, defineSystem, events, rng, tables, t, debug, type Entity, type World, type Vec3 } from '@aige/sdk';
import { Health, worldPos, worldYaw } from '@aige/mod-combat';
import { generateRoomGraph, graphSignature, type BiomeRow, type GraphNode, type RoomGraph, type RoomRow } from './graph';

export * from './graph';

export const RoomBounds = defineComponent('RoomBounds', {
  room: t.rowRef('rooms', { label: '房间（rooms 表）' }),
  size: t.vec3([24, 4, 24], { label: '范围（米）', description: '以根实体为中心的可活动范围' }),
}, { label: '房间边界', category: '房间', description: '房间预制体的根实体必须带它；角色被限制在范围内' });

export const RoomDoor = defineComponent('RoomDoor', {
  dir: t.enum(['north', 'east', 'south', 'west'] as const, 'north', { label: '方向' }),
  kind: t.enum(['exit', 'entry'] as const, 'exit', { label: '类型', description: 'exit：清场后打开，通向下一个房间；entry：进门的位置（不会打开）' }),
  radius: t.number(1.6, { label: '触发半径', min: 0.2 }),
}, { label: '房间门', category: '房间', description: '清场后打开的门。编辑器里显示朝向箭头（门的手柄）' });

export const PlayerSpawn = defineComponent('PlayerSpawn', {
  note: t.string('', { label: '备注' }),
}, { label: '玩家进门点', category: '房间', description: '玩家进入房间时站的位置' });

export const RunGate = defineComponent('RunGate', {
  biome: t.rowRef('biomes', { label: '生物群系（biomes 表）' }),
  scene: t.string('', { label: '地牢场景', description: '房间所在的场景；为空表示就在当前场景' }),
  returnSpawn: t.string('', { label: '回来时的出生点', description: '结束后回到这个场景里这个名字的 SpawnPoint；为空时回 Hub' }),
  radius: t.number(1.8, { label: '触发半径', min: 0.2 }),
  label: t.string('进入地牢', { label: '提示文字' }),
}, { label: '地牢入口', category: '房间', description: '玩家走进来就开始一局（Hub 和野外区域的入口点）' });

export const RunState = defineComponent('RunState', {
  active: t.bool(false, { label: '在局内' }),
  seed: t.number(0, { label: '房间图种子' }),
  biome: t.string('', { label: '生物群系' }),
  node: t.number(-1, { label: '当前节点' }),
  depth: t.number(0, { label: '深度' }),
  phase: t.enum(['idle', 'enter', 'fight', 'reward', 'doors', 'travel', 'won', 'dead'] as const, 'idle', { label: '阶段' }),
  gold: t.number(0, { label: '本局金币' }),
  roomsCleared: t.number(0, { label: '已清房间' }),
  hubScene: t.string('', { label: 'Hub 场景' }),
  returnScene: t.string('', { label: '结束后回到的场景' }),
  returnSpawn: t.string('', { label: '结束后回到的出生点' }),
  dungeonScene: t.string('', { label: '地牢场景' }),
}, { label: '一局的状态', category: '房间', description: '记在玩家身上（切换场景时跟着走）；graph 是运行时数据（房间图）' });

type RunData = { active: boolean; seed: number; biome: string; node: number; depth: number; phase: string; gold: number; roomsCleared: number; hubScene: string; returnScene: string; returnSpawn: string; dungeonScene: string; graph?: RoomGraph; signature?: string; timer?: number; roomStart?: number; roomAnchor?: string | null; doors?: { id: string; node: number; pos: Vec3 }[]; history?: number[] };

interface SceneApiLike { current(): string; load(scene: string, o?: { spawn?: string; keep?: string[] }): Promise<void> }
const sceneApi = (): SceneApiLike | null => ((sdk as unknown as Record<string, unknown>).scene as SceneApiLike | undefined) ?? null;
const currentScene = () => { try { return sceneApi()?.current() ?? ''; } catch { return ''; } };

export const runOf = (p: Entity) => p.get<RunData>('RunState');
const playerOf = (world: World) => world.findAll({ tag: 'player' })[0];

/** 找到实现某个 rooms 行的房间实例（RoomBounds.room 相同；没有时用同类型的任意房间） */
export function roomInstance(world: World, roomId: string): Entity | undefined {
  const all = world.query([RoomBounds]);
  const exact = all.find((r) => r.get(RoomBounds)!.room === roomId);
  if (exact) return exact;
  const type = tables.get<RoomRow>('rooms', roomId)?.type;
  return all.find((r) => tables.get<RoomRow>('rooms', r.get(RoomBounds)!.room ?? '')?.type === type);
}

/** anchor 的子孙里带某个组件的实体 */
export function descendants(world: World, anchor: Entity, comp: string): Entity[] {
  return world.query([comp]).filter((e) => {
    let p = e.parent;
    for (let g = 0; p && g < 8; g++) { if (p === anchor.id) return true; p = world.find(p)?.parent ?? null; }
    return false;
  });
}

/** 把实体放到坐标（有物理时同时移动刚体） */
export function placeAt(e: Entity, pos: Vec3, yaw?: number): void {
  const tr = e.get<{ pos: Vec3; rot: Vec3 }>('Transform');
  if (!tr) return;
  tr.pos = [pos[0], pos[1], pos[2]];
  if (yaw !== undefined) tr.rot = [tr.rot[0], yaw, tr.rot[2]];
  const phys = (sdk as unknown as Record<string, { setPosition?: (id: string, p: Vec3) => void } | undefined>).physics;
  try { phys?.setPosition?.(e.id, tr.pos); } catch { /* 没有刚体 */ }
}

/** 按名字找出生点（引擎的 SpawnPoint 组件，或者同名实体） */
export function findSpawn(world: World, name: string): Entity | undefined {
  return world.query(['SpawnPoint']).find((e) => e.get<{ name: string }>('SpawnPoint')?.name === name) ?? world.find(name);
}

/** 去某个场景的某个出生点：场景不同时切换场景（带上玩家），否则直接传送 */
export function travel(world: World, player: Entity, scenePath: string, spawn: string): 'loading' | 'teleported' | 'failed' {
  const api = sceneApi();
  if (scenePath && api && scenePath !== currentScene()) {
    void api.load(scenePath, { spawn: spawn || undefined, keep: [player.id] }).catch((e: unknown) => debug.error('切换场景失败：' + String(e)));
    return 'loading';
  }
  const sp = spawn ? findSpawn(world, spawn) : undefined;
  if (!sp) return 'failed';
  placeAt(player, worldPos(world, sp), worldYaw(world, sp));
  return 'teleported';
}

/** 开始一局：生成房间图，进入第 0 个房间 */
export function beginRun(world: World, player: Entity, o: { biome: string; scene?: string; returnScene?: string; returnSpawn?: string; seed?: number }): RoomGraph | null {
  const biome = tables.get<BiomeRow>('biomes', o.biome);
  if (!biome) { debug.error('biomes 表里没有 ' + o.biome); return null; }
  const seed = o.seed ?? rng.fork('run').int(1, 2147483646);
  const graph = generateRoomGraph(biome, tables.rows<RoomRow>('rooms'), seed);
  const run = (runOf(player) ?? player.add(RunState)) as RunData;
  const hub = run.hubScene || currentScene();
  Object.assign(run, {
    active: true, seed, biome: biome.id, node: 0, depth: 0, phase: 'enter', gold: 0, roomsCleared: 0,
    hubScene: hub, returnScene: o.returnScene ?? currentScene(), returnSpawn: o.returnSpawn ?? '', dungeonScene: o.scene ?? '',
    graph, signature: graphSignature(graph), history: [], doors: [], roomAnchor: null,
  });
  events.emit('run.begin', { seed, biome: biome.id, nodes: graph.nodes.length, signature: run.signature });
  debug.log('开始一局：' + biome.id + '，种子 ' + seed + '，' + graph.nodes.length + ' 个房间');
  if (o.scene && sceneApi() && o.scene !== currentScene()) { run.phase = 'travel'; travel(world, player, o.scene, ''); }
  return graph;
}

const DOOR_COLORS: Readonly<Record<string, string>> = Object.freeze({ combat: '#3ddc97', reward: '#7cc7ff', shop: '#ffd166', boss: '#ff4d6d', elite: '#c77dff' });

function enterNode(world: World, player: Entity, run: RunData, nodeId: number): void {
  const node = run.graph?.nodes[nodeId];
  if (!node) { debug.error('房间图里没有节点 ' + nodeId); return; }
  const room = roomInstance(world, node.room);
  if (!room) { debug.error('场景里没有房间 ' + node.room + '（rooms 表的预制体要在地牢场景里摆一个实例）'); run.phase = 'doors'; return; }
  run.node = nodeId; run.depth = node.depth; run.roomAnchor = room.id;
  run.history = [...(run.history ?? []), nodeId];
  run.roomStart = 0; run.timer = 0;
  // 关门、清掉上一次留在这个房间里的遭遇进度
  for (const d of descendants(world, room, 'RoomDoor')) setDoor(d, false, '#5c5f66');
  if (room.has('EncounterProgress')) room.remove('EncounterProgress');
  const sp = descendants(world, room, 'PlayerSpawn')[0];
  placeAt(player, sp ? worldPos(world, sp) : worldPos(world, room), sp ? worldYaw(world, sp) : 0);
  const h = player.get(Health);
  if (h) h.invuln = Math.max(h.invuln, 0.8);
  events.emit('room.enter', { node: nodeId, depth: node.depth, type: node.type, room: node.room, anchor: room.id });
  debug.log('进入房间 ' + node.room + '（' + node.type + '，深度 ' + node.depth + '）');
  if (node.type === 'combat' || node.type === 'boss' || node.type === 'elite') {
    const enc = pickEncounterFor(node, run.seed);
    if (enc) { events.emit('encounter.start', { anchor: room.id, encounter: enc }); run.phase = 'fight'; return; }
  }
  // 没有战斗的房间：直接给奖励（商店 / 奖励房）
  run.phase = 'reward';
  events.emit('reward.offer', { source: node.type, depth: node.depth, node: nodeId });
}

function pickEncounterFor(node: GraphNode, seed: number): string | undefined {
  const list = tables.rows<{ id: string; roomTypes?: string[]; minDepth?: number; maxDepth?: number; weight?: number }>('encounters')
    .filter((e) => (!e.roomTypes?.length || e.roomTypes.includes(node.type)) && node.depth >= (e.minDepth ?? 0) && node.depth <= (e.maxDepth ?? 999));
  if (!list.length) return undefined;
  // 遭遇也由种子决定：同一张房间图、同一个节点总是同一个遭遇
  let h = (seed ^ Math.imul(node.id + 1, 2654435761)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  const sum = list.reduce((s, e) => s + (e.weight ?? 1), 0);
  let x = (h / 4294967296) * sum;
  for (const e of list) { x -= e.weight ?? 1; if (x < 0) return e.id; }
  return list[list.length - 1]!.id;
}

function setDoor(d: Entity, open: boolean, color: string): void {
  const dd = d.get<{ open?: boolean; target?: number }>('RoomDoor')!;
  dd.open = open;
  if (!open) dd.target = -1;
  const p = d.get<{ color: string }>('Primitive');
  if (p) p.color = color;
  const hl = d.get<{ enabled: boolean }>('Highlight');
  if (hl) hl.enabled = open;
}

function openDoors(world: World, run: RunData): void {
  const node = run.graph?.nodes[run.node];
  const room = run.roomAnchor ? world.find(run.roomAnchor) : undefined;
  if (!node || !room) return;
  const doors = descendants(world, room, 'RoomDoor').filter((d) => d.get<{ kind: string }>('RoomDoor')!.kind === 'exit');
  run.doors = [];
  const targets = node.next.length ? node.next : [-1]; // -1：最后一个房间的出口（结束本局）
  doors.forEach((d, i) => {
    const target = targets[i];
    if (target === undefined) { setDoor(d, false, '#5c5f66'); return; }
    const tn = target >= 0 ? run.graph!.nodes[target] : null;
    setDoor(d, true, tn ? DOOR_COLORS[tn.type] ?? '#3ddc97' : '#ffffff');
    d.get<{ target?: number }>('RoomDoor')!.target = target;
    const wp = worldPos(world, d);
    run.doors!.push({ id: d.id, node: target, pos: [Math.round(wp[0] * 100) / 100, Math.round(wp[1] * 100) / 100, Math.round(wp[2] * 100) / 100] });
  });
  run.phase = 'doors';
  events.emit('room.doors', { node: run.node, doors: run.doors.map((x) => x.node) });
}

/** 结束一局：发出 run.end，回到出发点 */
export function endRun(world: World, player: Entity, victory: boolean): void {
  const run = runOf(player) as RunData | undefined;
  if (!run?.active) return;
  events.emit('run.end', { victory, depth: run.depth, gold: run.gold, roomsCleared: run.roomsCleared, seed: run.seed, biome: run.biome });
  debug.log((victory ? '通关' : '死亡') + '：深度 ' + run.depth + '，清了 ' + run.roomsCleared + ' 个房间');
  run.active = false;
  run.phase = 'idle';
  const h = player.get(Health);
  if (h) { h.dead = false; h.current = h.max; h.invuln = 1; }
  const backScene = victory ? run.returnScene || run.hubScene : run.hubScene || run.returnScene;
  const backSpawn = victory ? run.returnSpawn || 'hub' : 'hub';
  const r = travel(world, player, backScene, backSpawn);
  if (r === 'failed') { const start = world.query(['PlayerStart'])[0]; if (start) placeAt(player, worldPos(world, start)); }
}

defineSystem({
  name: 'Room.Gates',
  phase: 'logic',
  after: ['Character.Move'],
  query: [RunGate],
  update({ world, entities }) {
    const player = playerOf(world);
    if (!player || player.get(Health)?.dead) return;
    const run = runOf(player) as RunData | undefined;
    if (run?.active) return;
    const pp = worldPos(world, player);
    for (const g of entities) {
      const gd = g.get(RunGate)!;
      const gp = worldPos(world, g);
      if (Math.hypot(pp[0] - gp[0], pp[2] - gp[2]) > gd.radius) continue;
      beginRun(world, player, { biome: gd.biome ?? tables.rows<BiomeRow>('biomes')[0]?.id ?? '', scene: gd.scene, returnScene: currentScene(), returnSpawn: gd.returnSpawn });
      break;
    }
  },
});

defineSystem({
  name: 'Room.Director',
  phase: 'logic',
  after: ['Room.Gates', 'Encounter.Run'],
  update({ world, dt }) {
    const player = playerOf(world);
    if (!player) return;
    let run = runOf(player) as RunData | undefined;
    // 直接运行地牢场景（没有经过 Hub）：场景里有房间、没有入口时自动开始一局
    if ((!run || (!run.active && run.phase === 'idle' && !run.biome)) && world.query([RoomBounds]).length && !world.query([RunGate]).length && tables.rows('biomes').length) {
      beginRun(world, player, { biome: tables.rows<BiomeRow>('biomes')[0]!.id });
      run = runOf(player) as RunData;
    }
    if (!run?.active) return;
    run.timer = (run.timer ?? 0) + dt;
    debug.watch('run.phase', run.phase);
    debug.watch('run.node', run.node);
    // 场景切换后（或开局）进入当前节点
    if (run.phase === 'enter' || (run.phase === 'travel' && world.query([RoomBounds]).length)) { enterNode(world, player, run, Math.max(0, run.node)); return; }
    for (const ev of events.read<{ amount: number }>('reward.gold')) run.gold += ev.amount;
    // 玩家死亡
    const h = player.get(Health);
    if (h?.dead) {
      if (run.phase !== 'dead') { run.phase = 'dead'; run.timer = 0; events.emit('run.death', { depth: run.depth, node: run.node }); }
      else if (run.timer > 1.5) endRun(world, player, false);
      return;
    }
    if (run.phase === 'fight') {
      for (const ev of events.read<{ anchor: string }>('encounter.cleared')) {
        if (ev.anchor !== run.roomAnchor) continue;
        run.roomsCleared++;
        const node = run.graph!.nodes[run.node]!;
        events.emit('room.cleared', { node: run.node, depth: run.depth, type: node.type, seconds: run.timer });
        if (node.type === 'boss') { run.phase = 'won'; run.timer = 0; events.emit('run.victory', { depth: run.depth }); }
        else { run.phase = 'reward'; events.emit('reward.offer', { source: node.type, depth: run.depth, node: run.node }); }
      }
      return;
    }
    if (run.phase === 'won') { if (run.timer > 1.2) openDoors(world, run); return; }
    if (run.phase === 'reward') {
      if (events.read('reward.closed').length) openDoors(world, run);
      return;
    }
    if (run.phase === 'doors') {
      const pp = worldPos(world, player);
      for (const d of run.doors ?? []) {
        const de = world.find(d.id);
        if (!de) continue;
        const dp = worldPos(world, de);
        if (Math.hypot(pp[0] - dp[0], pp[2] - dp[2]) > (de.get<{ radius: number }>('RoomDoor')?.radius ?? 1.6)) continue;
        if (d.node < 0) endRun(world, player, true);
        else enterNode(world, player, run, d.node);
        break;
      }
    }
  },
});

/** 角色限制在所在房间的范围里 */
defineSystem({
  name: 'Room.Bounds',
  phase: 'post-logic',
  query: [RoomBounds],
  update({ world, entities }) {
    if (!entities.length) return;
    const boxes = entities.map((r) => ({ p: worldPos(world, r), s: r.get(RoomBounds)!.size }));
    for (const a of world.query(['CharacterMotor'])) {
      const tr = a.get<{ pos: Vec3 }>('Transform');
      if (!tr) continue;
      const rad = a.get<{ radius: number }>('CharacterMotor')?.radius ?? 0.4;
      for (const b of boxes) {
        const hx = b.s[0] / 2, hz = b.s[2] / 2;
        if (Math.abs(tr.pos[0] - b.p[0]) > hx + 4 || Math.abs(tr.pos[2] - b.p[2]) > hz + 4) continue;
        tr.pos = [Math.min(b.p[0] + hx - rad, Math.max(b.p[0] - hx + rad, tr.pos[0])), tr.pos[1], Math.min(b.p[2] + hz - rad, Math.max(b.p[2] - hz + rad, tr.pos[2]))];
        break;
      }
    }
  },
});