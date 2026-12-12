// mod-build：放置网格、可建造区域、建造 / 升级 / 出售、预览与占用、网格寻路（docs/09 第 11 节）。
// 组件：
//   BuildGrid  —— 放置网格（layout 见 grid.ts）；网格中心 = 实体位置。
//   Builder    —— 建造光标（玩家或 Bot 用 move 动作移动它，一般同时带 mod-character 的 CharacterMotor + ControlIntent）；
//                 按 build1～build9 在光标所在格建造 slots 里对应的建筑，upgrade 升级、sell 出售光标下的建筑。
//                 鼠标（pointer = true）：光标跟着鼠标指着的格子走（input.pointerGround），按 place（一般配成 Mouse0）
//                 在空格上建造当前选中的一项（selected，按 build 键或点建造栏会改它），在建筑上升级。无头模拟里没有鼠标，不受影响。
//   Building   —— 建造出来的实体（定义 id、等级、所在格、累计投入）。
//   PathAgent  —— 沿网格流场走向终点（敌人）；到达终点发出 path.arrived 并（默认）移除自己。
// 建造数据来自配表（表名在 Builder 上配置）：建造表的行要有 cost（必需）、name、color、size（[宽, 高, 深]）、shape；
//   升级表的行：<upgradeKey 列> = 建筑定义 id、level（升到第几级）、cost，可选 color；同一定义最高等级 = 升级表里最大的 level。
// 建出来的实体除了 Building 还会加上 Builder.component 指定的组件，数据为 { def }；这个组件如果有 level 字段，升级时同步。
// 花钱和退款走 mod-economy（spend / earn）。
// 事件：build.placed / build.upgraded / build.sold { id, def, level, cell, cost }、build.rejected { def, cell, reason }、
//   path.arrived { id, name, leak, pos }。指标：build.placed / build.upgraded / build.sold（by 定义）、build.rejected（by 原因）。
import { defineComponent, defineSystem, debug, events, input, metrics, tables, t, type Entity, type Vec3, type World } from '@aige/sdk';
import { canAfford, earn, spend } from '@aige/mod-economy';
import { cellAt, cellCenter, checkPlacement, flowField, indexOf, kindAt, nextCell, type Cell, type GridSpec, type PlaceReason } from './grid';

export * from './grid';

export const BuildGrid = defineComponent('BuildGrid', {
  cols: t.number(16, { label: '列数', min: 1, step: 1 }),
  rows: t.number(10, { label: '行数', min: 1, step: 1 }),
  cellSize: t.number(2, { label: '格子边长（米）', min: 0.25 }),
  layout: t.string('', { label: '格子布局', description: "每行一个字符串，用 / 分隔：. 可建造  # 路径  o 空地（可走可建）  x 障碍  S 出怪点  G 终点" }),
}, { label: '放置网格', category: '建造', description: '塔防的地图：哪些格子能建造、敌人走哪些格子。编辑器里显示网格（扩展 ▾ → 刷格子 可以点格子改类型）。' });

export const Builder = defineComponent('Builder', {
  grid: t.entityRef({ label: '网格（空 = 场景里第一个）' }),
  table: t.string('turrets', { label: '建造表' }),
  slots: t.string('', { label: '建造栏', description: '逗号分隔的建造表 id；按 build1～build9 建对应的一项' }),
  upgradeTable: t.string('upgrades', { label: '升级表' }),
  upgradeKey: t.string('turret', { label: '升级表里指向建造定义的列' }),
  component: t.string('', { label: '附加组件', description: '建出来的实体加上这个组件，数据 { def }（例如 mod-turret 的 Turret）' }),
  refund: t.number(0.7, { label: '出售退款比例', min: 0, max: 1, step: 0.05 }),
  clamp: t.bool(true, { label: '光标限制在网格内' }),
  pointer: t.bool(true, { label: '鼠标指向移动光标', description: '鼠标指着网格时光标跟着走；place 动作（例如 Mouse0）在空格上建造选中的一项、在建筑上升级' }),
  selected: t.number(0, { label: '选中的建造栏序号', min: 0, step: 1, description: 'place 建造哪一项（从 0 开始）；按 build1～build9 或 selectSlot 会改它' }),
  cell: t.vec2([0, 0], { label: '光标所在格（只读）' }),
  status: t.string('', { label: '光标处状态（只读）', description: 'ok / not-buildable / occupied / blocks-path / out-of-bounds / building' }),
  last: t.string('', { label: '上一次操作结果（只读）' }),
}, { label: '建造光标', category: '建造', description: '建造、升级、出售都在光标所在的格子上做；光标用 move 动作移动' });

export const Building = defineComponent('Building', {
  def: t.string('', { label: '定义 id' }),
  level: t.number(1, { label: '等级', min: 1, step: 1 }),
  cell: t.vec2([0, 0], { label: '所在格' }),
  invested: t.number(0, { label: '累计投入' }),
  grid: t.entityRef({ label: '网格' }),
}, { label: '建筑', category: '建造' });

export const PathAgent = defineComponent('PathAgent', {
  grid: t.entityRef({ label: '网格（空 = 场景里第一个）' }),
  speed: t.number(3, { label: '移速（没有 CharacterMotor 时用）', min: 0 }),
  leak: t.number(1, { label: '到达终点的损失', min: 0 }),
  destroyOnArrive: t.bool(true, { label: '到达后移除' }),
  progress: t.number(0, { label: '进度（只读，越大越接近终点）' }),
  remaining: t.number(0, { label: '剩余距离（只读，米）' }),
  arrived: t.bool(false, { label: '已到达（只读）' }),
}, { label: '沿路径前进', category: '建造', description: '沿放置网格的流场走向终点（敌人用）；塔挡住路线后自动换路' });

type GridData = { cols: number; rows: number; cellSize: number; layout: string; flowKey?: string; flow?: number[] };
type BuilderData = { grid: string | null; table: string; slots: string; upgradeTable: string; upgradeKey: string; component: string; refund: number; clamp: boolean; pointer?: boolean; selected?: number; cell: [number, number]; status: string; last: string; preview?: string | null; ptrLast?: [number, number] | null };
type BuildingData = { def: string; level: number; cell: [number, number]; invested: number; grid: string | null };
type AgentData = { grid: string | null; speed: number; leak: number; destroyOnArrive: boolean; progress: number; remaining: number; arrived: boolean };
export interface BuildRow { id: string; name?: string; cost: number; color?: string; size?: number[]; shape?: string }
export interface UpgradeRow { id: string; level: number; cost: number; color?: string; [k: string]: unknown }

const posOf = (e: Entity): Vec3 => e.get<{ pos: Vec3 }>('Transform')?.pos ?? [0, 0, 0];

/** 网格实体：按 id 找；没写时取场景里第一个 */
export function gridOf(world: World, ref?: string | null): Entity | undefined {
  if (ref) { const e = world.find(ref); if (e?.get(BuildGrid)) return e; }
  return world.query([BuildGrid])[0];
}

export function specOf(grid: Entity): GridSpec {
  const g = grid.get<GridData>('BuildGrid')!;
  const p = posOf(grid);
  return { cols: Math.round(g.cols), rows: Math.round(g.rows), cellSize: g.cellSize, layout: g.layout, center: [p[0], p[2]] };
}

/** 被建筑占用的格子 → 建筑实体 */
export function occupancy(world: World, grid: Entity): Map<number, Entity> {
  const g = specOf(grid);
  const out = new Map<number, Entity>();
  for (const b of world.query([Building])) {
    const d = b.get<BuildingData>('Building')!;
    if (d.grid && d.grid !== grid.id) continue;
    out.set(indexOf(g, d.cell[0], d.cell[1]), b);
  }
  return out;
}

/** 当前流场（占用变化时重算，结果缓存在网格实体上） */
export function flowOf(world: World, grid: Entity): number[] {
  const d = grid.get<GridData>('BuildGrid')!;
  const occ = [...occupancy(world, grid).keys()].sort((a, b) => a - b);
  const key = d.cols + 'x' + d.rows + ':' + d.layout + ':' + occ.join(',');
  if (d.flowKey !== key || !d.flow) { d.flow = flowField(specOf(grid), new Set(occ)); d.flowKey = key; }
  return d.flow;
}

export function canPlace(world: World, grid: Entity, c: number, r: number): PlaceReason {
  return checkPlacement(specOf(grid), new Set(occupancy(world, grid).keys()), c, r);
}

export function buildingAt(world: World, grid: Entity, c: number, r: number): Entity | undefined {
  return occupancy(world, grid).get(indexOf(specOf(grid), c, r));
}

/** 下一级的升级行；已满级时返回 undefined */
export function upgradeRowOf(table: string, key: string, def: string, level: number): UpgradeRow | undefined {
  return tables.rows<UpgradeRow>(table).find((u) => u[key] === def && u.level === level + 1);
}

export interface BuildResult { ok: boolean; reason: PlaceReason | 'no-money' | 'unknown-def' | 'max-level' | 'no-building'; entity?: Entity }

/** 在 (c, r) 建造 def（建造表 table 的一行）：检查位置和金币，扣钱，生成实体 */
export function buildAt(world: World, grid: Entity, c: number, r: number, def: string, o: { table: string; component?: string }): BuildResult {
  const row = tables.get<BuildRow>(o.table, def);
  const fail = (reason: BuildResult['reason']): BuildResult => {
    events.emit('build.rejected', { def, cell: [c, r], reason });
    metrics.count('build.rejected', 1, reason);
    return { ok: false, reason };
  };
  if (!row) return fail('unknown-def');
  const reason = canPlace(world, grid, c, r);
  if (reason !== 'ok') return fail(reason);
  if (!canAfford(world, row.cost) || !spend(world, row.cost, 'build:' + def)) return fail('no-money');
  const g = specOf(grid);
  const [x, z] = cellCenter(g, c, r);
  const size = row.size ?? [g.cellSize * 0.7, 1.6, g.cellSize * 0.7];
  const comps: Record<string, Record<string, unknown>> = {
    Transform: { pos: [x, size[1]! / 2, z], rot: [0, 0, 0], scale: [1, 1, 1] },
    Primitive: { shape: row.shape ?? 'cylinder', size: [size[0]!, size[1]!, size[2]!], color: row.color ?? '#adb5bd', castShadow: true },
    Building: { def, level: 1, cell: [c, r], invested: row.cost, grid: grid.id },
  };
  if (o.component) comps[o.component] = { def };
  const n = world.query([Building]).length + 1;
  const e = world.spawn({ name: (row.name ?? def) + '_' + n, tags: ['building'], components: comps });
  events.emit('build.placed', { id: e.id, def, level: 1, cell: [c, r], cost: row.cost });
  metrics.count('build.placed', 1, def);
  return { ok: true, reason: 'ok', entity: e };
}

/** 升级到下一级（按升级表） */
export function upgradeBuilding(world: World, b: Entity, o: { table: string; key: string; component?: string }): BuildResult {
  const d = b.get<BuildingData>('Building');
  if (!d) return { ok: false, reason: 'no-building' };
  const up = upgradeRowOf(o.table, o.key, d.def, d.level);
  if (!up) return { ok: false, reason: 'max-level' };
  if (!spend(world, up.cost, 'upgrade:' + d.def)) { metrics.count('build.rejected', 1, 'no-money'); return { ok: false, reason: 'no-money' }; }
  d.level = up.level;
  d.invested += up.cost;
  if (o.component) { const comp = b.get<{ level?: number }>(o.component); if (comp && 'level' in comp) comp.level = up.level; }
  const tr = b.get<{ scale: Vec3 }>('Transform');
  if (tr) { const s = 1 + 0.15 * (up.level - 1); tr.scale = [s, s, s]; }
  const prim = b.get<{ color: string }>('Primitive');
  if (prim && typeof up.color === 'string') prim.color = up.color;
  events.emit('build.upgraded', { id: b.id, def: d.def, level: d.level, cell: d.cell, cost: up.cost });
  metrics.count('build.upgraded', 1, d.def);
  return { ok: true, reason: 'ok', entity: b };
}

/** 出售：退还累计投入 × refund，移除实体 */
export function sellBuilding(world: World, b: Entity, refund: number): number {
  const d = b.get<BuildingData>('Building');
  if (!d) return 0;
  const back = Math.floor(d.invested * refund);
  earn(world, back, 'sell');
  events.emit('build.sold', { id: b.id, def: d.def, level: d.level, cell: d.cell, cost: -back });
  metrics.count('build.sold', 1, d.def);
  b.destroy();
  return back;
}

const has = (a: string) => { try { input.pressed(a); return true; } catch { return false; } };
/** 鼠标指着的地面（y = planeY）；没有鼠标、无头模拟时为 null */
const pointerAt = (planeY: number): Vec3 | null => { try { return input.pointerGround(planeY); } catch { return null; } };

/** 选中建造栏的第 index 项（给 HUD 的建造栏点击用）；返回是否有这一项 */
export function selectSlot(builder: Entity, index: number): boolean {
  const b = builder.get<BuilderData>('Builder');
  if (!b) return false;
  const n = b.slots.split(',').map((s) => s.trim()).filter(Boolean).length;
  if (!(index >= 0 && index < n)) return false;
  b.selected = Math.floor(index);
  return true;
}
const pressed = (a: string) => { try { return input.pressed(a); } catch { return false; } };
const PREVIEW_COLOR: Readonly<Record<string, string>> = Object.freeze({ ok: '#3ddc97', building: '#ffd166' });

defineSystem({
  name: 'Build.Input',
  phase: 'logic',
  after: ['Character.Move'],
  query: [Builder],
  update({ world, entities }) {
    for (const e of entities) {
      const b = e.get<BuilderData>('Builder')!;
      const grid = gridOf(world, b.grid);
      if (!grid) continue;
      const g = specOf(grid);
      const tr = e.get<{ pos: Vec3 }>('Transform');
      if (!tr) continue;
      // 鼠标：指着网格里的格子、并且鼠标动过（或者按了 place）时，光标移到那一格（键盘移动光标时鼠标不动，不会被拉回去）
      const clickPlace = has('place') && pressed('place');
      const gp = b.pointer !== false ? pointerAt(posOf(grid)[1]) : null;
      const pc = gp ? cellAt(g, gp[0], gp[2]) : null;
      let mouseCell = false;
      if (gp && pc) {
        const moved = !b.ptrLast || Math.hypot(gp[0] - b.ptrLast[0], gp[2] - b.ptrLast[1]) > 1e-3;
        if (moved || clickPlace) { const [cx, cz] = cellCenter(g, pc[0], pc[1]); tr.pos = [cx, tr.pos[1], cz]; mouseCell = true; }
        b.ptrLast = [gp[0], gp[2]];
      } else if (!gp) b.ptrLast = null;
      if (b.clamp) {
        const half = [(g.cols * g.cellSize) / 2 - 0.01, (g.rows * g.cellSize) / 2 - 0.01];
        const cx = g.center![0], cz = g.center![1];
        tr.pos = [Math.max(cx - half[0]!, Math.min(cx + half[0]!, tr.pos[0])), tr.pos[1], Math.max(cz - half[1]!, Math.min(cz + half[1]!, tr.pos[2]))];
      }
      const cell: Cell | null = cellAt(g, tr.pos[0], tr.pos[2]);
      if (!cell) { b.status = 'out-of-bounds'; continue; }
      b.cell = [cell[0], cell[1]];
      const here = buildingAt(world, grid, cell[0], cell[1]);
      b.status = here ? 'building' : canPlace(world, grid, cell[0], cell[1]);
      // 操作
      const slots = b.slots.split(',').map((s) => s.trim()).filter(Boolean);
      for (let i = 0; i < Math.min(9, slots.length); i++) {
        if (!has('build' + (i + 1)) || !pressed('build' + (i + 1))) continue;
        b.selected = i;
        const r = buildAt(world, grid, cell[0], cell[1], slots[i]!, { table: b.table, component: b.component || undefined });
        b.last = (r.ok ? 'build ' : 'reject ') + slots[i] + ' ' + r.reason;
      }
      // 鼠标点地面：空格建造选中的一项，建筑上升级（只在鼠标指着网格时生效）
      if (clickPlace && mouseCell) {
        if (here?.alive) {
          const r = upgradeBuilding(world, here, { table: b.upgradeTable, key: b.upgradeKey, component: b.component || undefined });
          b.last = (r.ok ? 'upgrade ' : 'reject upgrade ') + r.reason;
        } else if (slots.length) {
          const def = slots[Math.min(slots.length - 1, Math.max(0, Math.floor(b.selected ?? 0)))]!;
          const r = buildAt(world, grid, cell[0], cell[1], def, { table: b.table, component: b.component || undefined });
          b.last = (r.ok ? 'build ' : 'reject ') + def + ' ' + r.reason;
        }
      }
      if (here?.alive && has('upgrade') && pressed('upgrade')) {
        const r = upgradeBuilding(world, here, { table: b.upgradeTable, key: b.upgradeKey, component: b.component || undefined });
        b.last = (r.ok ? 'upgrade ' : 'reject upgrade ') + r.reason;
      }
      if (here?.alive && has('sell') && pressed('sell')) b.last = 'sell +' + sellBuilding(world, here, b.refund);
      // 预览：光标所在格上的半透明方块（绿 = 能建、黄 = 有建筑、红 = 不能建）+ 有建筑时画出它的射程
      const [x, z] = cellCenter(g, cell[0], cell[1]);
      let pv = b.preview ? world.find(b.preview) : undefined;
      if (!pv) {
        pv = world.spawn({ name: 'BuildPreview', tags: ['preview'], components: { Transform: { pos: [x, 0.06, z], rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'box', size: [g.cellSize * 0.96, 0.08, g.cellSize * 0.96], color: '#3ddc97', castShadow: false } } });
        b.preview = pv.id;
      }
      const ptr = pv.get<{ pos: Vec3 }>('Transform');
      if (ptr) ptr.pos = [x, 0.06, z];
      const prim = pv.get<{ color: string }>('Primitive');
      if (prim) prim.color = PREVIEW_COLOR[b.status] ?? '#ff4d6d';
      const range = here && b.component ? here.get<{ range?: number }>(b.component)?.range : undefined;
      if (range && range > 0) {
        for (let k = 0; k < 32; k++) {
          const a0 = (k / 32) * Math.PI * 2, a1 = ((k + 1) / 32) * Math.PI * 2;
          debug.line([x + Math.cos(a0) * range, 0.15, z + Math.sin(a0) * range], [x + Math.cos(a1) * range, 0.15, z + Math.sin(a1) * range], '#ffd166', 0);
        }
      }
    }
  },
});

defineSystem({
  name: 'Build.PathFollow',
  phase: 'logic',
  after: ['Ai.Think'],
  before: ['Character.Move'],
  query: [PathAgent],
  update({ world, entities, dt }) {
    const ATTACKING = ['attack', 'shoot', 'special', 'cast', 'summon', 'charge'];
    // 同一帧里每个网格只取一次流场
    const cache = new Map<string, { g: GridSpec; flow: number[] }>();
    for (const e of entities) {
      const a = e.get<AgentData>('PathAgent')!;
      if (a.arrived) continue;
      if (e.get<{ dead: boolean }>('Health')?.dead) continue;
      const grid = gridOf(world, a.grid);
      if (!grid) continue;
      let gc = cache.get(grid.id);
      if (!gc) { gc = { g: specOf(grid), flow: flowOf(world, grid) }; cache.set(grid.id, gc); }
      const { g, flow } = gc;
      const p = posOf(e);
      const cell = cellAt(g, p[0], p[2]);
      if (!cell) continue;
      const dHere = flow[indexOf(g, cell[0], cell[1])] ?? -1;
      const next = dHere === 0 ? cell : nextCell(g, flow, cell[0], cell[1]);
      if (!next) continue;
      const [tx, tz] = cellCenter(g, next[0], next[1]);
      const dx = tx - p[0], dz = tz - p[2], dist = Math.hypot(dx, dz);
      const steps = dHere >= 0 ? dHere : (flow[indexOf(g, next[0], next[1])] ?? 0) + 1;
      a.remaining = Math.round(((dHere === 0 ? 0 : (steps - 1) * g.cellSize) + dist) * 100) / 100;
      a.progress = Math.round((10000 - a.remaining) * 100) / 100;
      if (dHere === 0 && dist < g.cellSize * 0.3) {
        a.arrived = true;
        events.emit('path.arrived', { id: e.id, name: e.name, leak: a.leak, pos: p });
        const c = e.get<{ move: [number, number] }>('ControlIntent');
        if (c) c.move = [0, 0];
        if (a.destroyOnArrive) e.destroy();
        continue;
      }
      const dir: [number, number] = dist > 1e-4 ? [dx / dist, dz / dist] : [0, 0];
      const ctl = e.get<{ move: [number, number]; attack?: boolean; special?: boolean; cast?: boolean }>('ControlIntent');
      if (ctl) {
        // AI（mod-ai）这一帧决定出招时不改它的移动
        const st = e.get<{ state?: string }>('AiBrain')?.state ?? '';
        if (ATTACKING.includes(st) && (ctl.attack || ctl.special || ctl.cast)) continue;
        ctl.move = [dir[0], -dir[1]];
      } else {
        const tr = e.get<{ pos: Vec3 }>('Transform');
        const sp = a.speed * (e.get<{ speedMul?: number }>('Stats')?.speedMul ?? 1);
        const step = Math.min(dist, sp * dt);
        if (tr) tr.pos = [tr.pos[0] + dir[0] * step, tr.pos[1], tr.pos[2] + dir[1] * step];
      }
    }
  },
});

/** 网格里格子类型的计数（调试和 HUD 用） */
export function gridSummary(grid: Entity): Record<string, number> {
  const g = specOf(grid);
  const out: Record<string, number> = {};
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) { const k = kindAt(g, c, r) ?? 'none'; out[k] = (out[k] ?? 0) + 1; }
  return out;
}