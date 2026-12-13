// 规则图块（自动拼接）和随机笔刷（docs/03 第 4.10 节）。纯逻辑：Core 的 tilemap.edit、编辑器笔刷预览、测试共用。
// 掩码约定（+Y 向上）：16 格模板 上 1、右 2、下 4、左 8；47 格模板 上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128，
// 角只在相邻两条边都相连时才计入（标准 blob 规整），规整后共 47 种，槽位 = 在 RULE47_MASKS 里的序号。
import type { TileRule, TilesetDoc } from './tileset';
import type { TileGrid } from './tilemap';

const N = 1, NE = 2, E = 4, SE = 8, S = 16, SW = 32, W = 64, NW = 128;

/** 8 位掩码规整：角只在两条相邻边都相连时保留 */
export function reduceMask47(m: number): number {
  let r = m & (N | E | S | W);
  if ((m & NE) && (m & N) && (m & E)) r |= NE;
  if ((m & SE) && (m & S) && (m & E)) r |= SE;
  if ((m & SW) && (m & S) && (m & W)) r |= SW;
  if ((m & NW) && (m & N) && (m & W)) r |= NW;
  return r;
}

/** 47 种规整后的掩码，从小到大；rule.tiles[i] 对应 RULE47_MASKS[i] */
export const RULE47_MASKS: readonly number[] = [...new Set(Array.from({ length: 256 }, (_, m) => reduceMask47(m)))].sort((a, b) => a - b);
const SLOT47 = new Map(RULE47_MASKS.map((m, i) => [m, i]));

/** 规则包含的全部图块（判断邻居是否“同一规则”） */
export function ruleMembers(rule: TileRule): Set<number> {
  const s = new Set(rule.tiles);
  for (const list of Object.values(rule.variants ?? {})) for (const [t] of list) s.add(t);
  return s;
}

/** 按邻居算槽位：same(dx, dy) 表示偏移处的格子属于同一规则 */
export function ruleSlot(rule: TileRule, same: (dx: number, dy: number) => boolean): number {
  if (rule.template === '16') return (same(0, 1) ? 1 : 0) | (same(1, 0) ? 2 : 0) | (same(0, -1) ? 4 : 0) | (same(-1, 0) ? 8 : 0);
  const m = (same(0, 1) ? N : 0) | (same(1, 1) ? NE : 0) | (same(1, 0) ? E : 0) | (same(1, -1) ? SE : 0)
    | (same(0, -1) ? S : 0) | (same(-1, -1) ? SW : 0) | (same(-1, 0) ? W : 0) | (same(-1, 1) ? NW : 0);
  return SLOT47.get(reduceMask47(m)) ?? 0;
}

/** 格子坐标 + 种子 → [0, 1) 的确定性随机数（同一格子重画结果不变，diff 稳定） */
export function cellRandom(x: number, y: number, seed = 0): number {
  let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 按权重随机选一个图块 */
export function pickWeighted(list: [number, number][], r: number): number {
  const total = list.reduce((a, [, w]) => a + Math.max(0, w), 0);
  if (!(total > 0)) return list[0]?.[0] ?? -1;
  let x = r * total;
  for (const [t, w] of list) { x -= Math.max(0, w); if (x < 0) return t; }
  return list[list.length - 1]![0];
}

/** 规则在某个槽位上的图块（有变体时按格子随机） */
export function ruleTile(rule: TileRule, slot: number, x: number, y: number, seed = 0): number {
  const v = rule.variants?.[String(slot)];
  return v?.length ? pickWeighted(v, cellRandom(x, y, seed + 7)) : rule.tiles[slot] ?? rule.tiles[rule.tiles.length - 1]!;
}

export function findRule(ts: TilesetDoc | null | undefined, name: string): TileRule | undefined {
  return ts?.rules?.find((r) => r.name === name);
}

/**
 * 在一个图层上画（或擦除）规则图块：先把 cells 设成规则成员（或擦掉），再把这些格子和它们 8 邻接里属于这条规则的格子按掩码重选图块。
 * 返回改动的格子数。
 */
export function paintRule(grid: TileGrid, layer: number, rule: TileRule, cells: Iterable<[number, number]>, erase = false, seed = 0): number {
  const members = ruleMembers(rule);
  const placeholder = rule.tiles[rule.tiles.length - 1]!;
  const touched = new Map<string, [number, number]>();
  const before = new Map<string, number>();
  for (const [x, y] of cells) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const k = (x + dx) + ',' + (y + dy); if (!touched.has(k)) { touched.set(k, [x + dx, y + dy]); before.set(k, grid.get(layer, x + dx, y + dy)); } }
    if (erase) { if (members.has(grid.get(layer, x, y))) grid.set(layer, x, y, -1); }
    else if (!members.has(grid.get(layer, x, y))) grid.set(layer, x, y, placeholder);
  }
  const same = (x: number, y: number) => members.has(grid.get(layer, x, y));
  // 先算好再写（写入只在成员之间换图块，不影响别的格子的掩码，但分两步更直观）
  const next: [number, number, number][] = [];
  for (const [x, y] of touched.values()) {
    if (!same(x, y)) continue;
    next.push([x, y, ruleTile(rule, ruleSlot(rule, (dx, dy) => same(x + dx, y + dy)), x, y, seed)]);
  }
  for (const [x, y, t] of next) grid.set(layer, x, y, t);
  let changed = 0;
  for (const [k, [x, y]] of touched) if (grid.get(layer, x, y) !== before.get(k)) changed++;
  return changed;
}

/** 整个图层按规则重新拼接一遍（规则改过、或导入的旧数据） */
export function retileLayer(grid: TileGrid, layer: number, rule: TileRule, seed = 0): number {
  const members = ruleMembers(rule);
  const cells: [number, number][] = [];
  for (const [k, t] of grid.layers[layer]?.cells ?? []) if (members.has(t)) { const i = k.indexOf(','); cells.push([Number(k.slice(0, i)), Number(k.slice(i + 1))]); }
  return paintRule(grid, layer, rule, cells, false, seed);
}