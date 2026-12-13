// Tilemap 的存储格式与编辑（docs/03 第 4.9 节）。纯逻辑，Core、运行时、编辑器、无头模拟共用。
//
// 存储（diff 友好）：每个图层的 rows 是对象，键 "y<行号>"（从上到下按 y 降序写），值 "<起始 x>: <格子> <格子> ..."，
// 格子是图块序号（tileset 里从左到右、从上到下数，0 开始）或 "."（空）。改一个格子只改一行。
//   "rows": { "y2": "4: 3 3 3", "y0": "-2: 1 1 1 1 . . 1 1" }
import type { Issue } from '../schema';
import { cellRandom, findRule, paintRule, pickWeighted } from './rules';
import type { TileShape, TilesetDoc } from './tileset';

export interface TileLayer {
  name: string;
  /** 本地 Z 偏移（排序用，越大越靠前） */
  z: number;
  /** 是否参与碰撞（每个图块的碰撞类型由 tileset 决定） */
  collide: boolean;
  visible: boolean;
  /** 颜色叠加 #RRGGBB */
  tint: string;
  rows: Record<string, string>;
}

export const DEFAULT_TILE_LAYER: TileLayer = { name: 'ground', z: 0, collide: true, visible: true, tint: '#ffffff', rows: {} };

export const tileKey = (x: number, y: number) => x + ',' + y;
export function parseTileKey(k: string): [number, number] { const i = k.indexOf(','); return [Number(k.slice(0, i)), Number(k.slice(i + 1))]; }

/** 一行字符串 → 格子 */
export function decodeRow(s: string, y: number, out: Map<string, number>, issues?: Issue[], path = ''): void {
  const m = /^\s*(-?\d+)\s*:(.*)$/.exec(s);
  if (!m) { issues?.push({ path, reason: '格式应为 "<起始 x>: <图块> <图块> ..."，空格子写 .' }); return; }
  let x = Number(m[1]);
  for (const tok of m[2]!.trim().split(/\s+/)) {
    if (tok === '') continue;
    if (tok !== '.') {
      const n = Number(tok);
      if (!Number.isInteger(n) || n < 0) issues?.push({ path, reason: '图块序号必须是 ≥0 的整数或 .：' + tok });
      else out.set(tileKey(x, y), n);
    }
    x++;
  }
}

/** 格子 → rows（按 y 降序；每行去掉首尾空格子） */
export function encodeRows(cells: Map<string, number>): Record<string, string> {
  const byY = new Map<number, Map<number, number>>();
  for (const [k, t] of cells) { const [x, y] = parseTileKey(k); (byY.get(y) ?? byY.set(y, new Map()).get(y)!).set(x, t); }
  const out: Record<string, string> = {};
  for (const y of [...byY.keys()].sort((a, b) => b - a)) {
    const row = byY.get(y)!;
    const xs = [...row.keys()].sort((a, b) => a - b);
    const x0 = xs[0]!, x1 = xs[xs.length - 1]!;
    const toks: string[] = [];
    for (let x = x0; x <= x1; x++) toks.push(row.has(x) ? String(row.get(x)) : '.');
    out['y' + y] = x0 + ': ' + toks.join(' ');
  }
  return out;
}

export function decodeLayer(l: Pick<TileLayer, 'rows'>, issues?: Issue[], path = ''): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of Object.entries(l.rows ?? {})) {
    const m = /^y(-?\d+)$/.exec(k);
    if (!m) { issues?.push({ path: path + '.' + k, reason: '行的键必须是 y<整数>，例如 y0、y-3' }); continue; }
    if (typeof v !== 'string') { issues?.push({ path: path + '.' + k, reason: '必须是字符串' }); continue; }
    decodeRow(v, Number(m[1]), out, issues, path + '.' + k);
  }
  return out;
}

/** 组件字段 layers 的校验和规范化（schema.ts 的 tilelayers 类型调用） */
export function normalizeTileLayers(value: unknown, path: string, issues: Issue[]): TileLayer[] {
  if (!Array.isArray(value)) { issues.push({ path, reason: '必须是图层数组 [{ name, z, collide, visible, tint, rows }]' }); return [{ ...DEFAULT_TILE_LAYER, rows: {} }]; }
  const names = new Set<string>();
  return value.map((raw, i) => {
    const p = path + '[' + i + ']';
    const l = (raw && typeof raw === 'object' ? raw : {}) as Partial<TileLayer> & Record<string, unknown>;
    for (const k of Object.keys(l)) if (!['name', 'z', 'collide', 'visible', 'tint', 'rows'].includes(k)) issues.push({ path: p + '.' + k, reason: '未知字段；图层字段有：name、z、collide、visible、tint、rows' });
    const name = typeof l.name === 'string' && l.name ? l.name : 'layer' + i;
    if (names.has(name)) issues.push({ path: p + '.name', reason: '图层名重复：' + name });
    names.add(name);
    if (l.z !== undefined && (typeof l.z !== 'number' || !Number.isFinite(l.z))) issues.push({ path: p + '.z', reason: '必须是数字' });
    if (l.tint !== undefined && (typeof l.tint !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(l.tint))) issues.push({ path: p + '.tint', reason: '必须是 #RRGGBB' });
    const rowsIn = l.rows && typeof l.rows === 'object' && !Array.isArray(l.rows) ? l.rows : {};
    if (l.rows !== undefined && rowsIn !== l.rows) issues.push({ path: p + '.rows', reason: '必须是对象 { "y0": "0: 1 1 1" }' });
    const cells = decodeLayer({ rows: rowsIn as Record<string, string> }, issues, p + '.rows');
    return {
      name, z: typeof l.z === 'number' ? l.z : 0, collide: l.collide === undefined ? true : !!l.collide,
      visible: l.visible === undefined ? true : !!l.visible, tint: typeof l.tint === 'string' && /^#[0-9a-fA-F]{6}$/.test(l.tint) ? l.tint.toLowerCase() : '#ffffff',
      rows: encodeRows(cells),
    };
  });
}

// ---------------- 运行时 / 编辑用的格子数据 ----------------

/** 解码后的 Tilemap：每个图层一张 Map("x,y" → 图块序号) */
export class TileGrid {
  layers: { meta: Omit<TileLayer, 'rows'>; cells: Map<string, number> }[];
  /** 每次修改加 1（渲染和碰撞据此重建） */
  version = 0;
  constructor(layers: TileLayer[]) {
    this.layers = layers.map((l) => { const { rows, ...meta } = l; return { meta: { ...meta }, cells: decodeLayer({ rows }) }; });
  }
  layerIndex(layer: string | number | undefined): number {
    if (layer === undefined || layer === null) return this.layers.length ? 0 : -1;
    if (typeof layer === 'number') return layer >= 0 && layer < this.layers.length ? layer : -1;
    return this.layers.findIndex((l) => l.meta.name === layer);
  }
  get(layer: number, x: number, y: number): number { return this.layers[layer]?.cells.get(tileKey(x, y)) ?? -1; }
  /** tile < 0 表示擦除；返回是否有变化 */
  set(layer: number, x: number, y: number, tile: number): boolean {
    const l = this.layers[layer];
    if (!l) return false;
    const k = tileKey(x, y);
    const prev = l.cells.get(k) ?? -1;
    if (prev === tile) return false;
    if (tile < 0) l.cells.delete(k); else l.cells.set(k, tile);
    this.version++;
    return true;
  }
  /** 全部图层的格子范围 [minX, minY, maxX, maxY]；没有格子时 null */
  bounds(layer?: number): [number, number, number, number] | null {
    let b: [number, number, number, number] | null = null;
    const ls = layer === undefined ? this.layers : [this.layers[layer]!].filter(Boolean);
    for (const l of ls) for (const k of l.cells.keys()) {
      const [x, y] = parseTileKey(k);
      if (!b) b = [x, y, x, y];
      else { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    }
    return b;
  }
  count(): number { return this.layers.reduce((n, l) => n + l.cells.size, 0); }
  toLayers(): TileLayer[] { return this.layers.map((l) => ({ ...l.meta, rows: encodeRows(l.cells) })); }
}

// ---------------- 编辑操作（tilemap_edit、编辑器笔刷） ----------------

export type TileRect = [number, number, number, number];
export type TileEditOp =
  /** 逐格设置：cells = [[x, y, 图块], ...]，图块 -1 或 null 表示擦除；给了 random 时忽略每格的图块，按权重随机 */
  | { op: 'set'; layer?: string | number; cells: [number, number, number | null][]; random?: [number, number][]; seed?: number }
  /** 矩形填充：rect = [x0, y0, x1, y1]（含两端）；random = [[图块, 权重], ...] 时每格按权重随机（按坐标确定，重画结果不变） */
  | { op: 'fill'; layer?: string | number; rect: TileRect; tile?: number; random?: [number, number][]; seed?: number }
  /** 规则图块（自动拼接）：在 cells 或 rect 上画 tileset.rules 里名为 rule 的规则，erase=true 时擦除；周围 8 邻接一起重新拼接 */
  | { op: 'rule'; layer?: string | number; rule: string; cells?: [number, number][]; rect?: TileRect; erase?: boolean; seed?: number }
  /** 擦除矩形或格子列表；都不写表示清空整个图层 */
  | { op: 'erase'; layer?: string | number; rect?: TileRect; cells?: [number, number][] }
  /** 油漆桶：把和 at 相连、图块相同的格子换成 tile（范围限制在全部图层的包围盒外扩 bound 格以内，默认 0） */
  | { op: 'flood'; layer?: string | number; at: [number, number]; tile: number; bound?: number }
  /** 图层：add（name、z、collide…，index 插入位置）/ remove / update（set）/ move（index） */
  | { op: 'layer'; action: 'add' | 'remove' | 'update' | 'move'; name: string; set?: Partial<Omit<TileLayer, 'rows'>>; index?: number };

export const MAX_TILE_EDIT_CELLS = 200_000;

export class TileEditError extends Error {
  constructor(message: string, readonly details: Issue[] = []) { super(message); this.name = 'TileEditError'; }
}

const rectOk = (r: unknown): r is TileRect => Array.isArray(r) && r.length === 4 && r.every((n) => Number.isInteger(n));
const tileOk = (t: unknown) => t === null || (Number.isInteger(t) && (t as number) >= -1);

/**
 * 在 TileGrid 上执行一批操作（原地修改）。返回改动的格子数和图层改动数。
 * 参数不合法时抛 TileEditError（调用方应在副本上执行，保证一批操作要么全部生效要么全部不生效）。
 */
export function applyTileEdits(grid: TileGrid, ops: TileEditOp[], o: { tileCount?: number; tileset?: TilesetDoc | null } = {}): { cells: number; layers: number } {
  let cells = 0, layers = 0;
  const count = o.tileCount ?? o.tileset?.count;
  const maxTile = count && count > 0 ? count - 1 : Infinity;
  const randomOk = (r: unknown, p: string): r is [number, number][] => {
    const ok = Array.isArray(r) && r.length > 0 && r.every((w) => Array.isArray(w) && w.length === 2 && Number.isInteger(w[0]) && (w[0] as number) >= 0 && typeof w[1] === 'number' && (w[1] as number) > 0);
    if (!ok) issues.push({ path: p + '.random', reason: '必须是 [[图块, 权重>0], ...]，例如 [[6, 3], [7, 1]]' });
    else for (const [tt] of r as [number, number][]) if (tt > maxTile) issues.push({ path: p + '.random', reason: '图块序号超出 tileset 范围（0～' + maxTile + '）：' + tt });
    return ok;
  };
  const issues: Issue[] = [];
  const layerOf = (l: string | number | undefined, p: string): number => {
    const i = grid.layerIndex(l);
    if (i < 0) issues.push({ path: p + '.layer', reason: grid.layers.length ? '没有这个图层：' + String(l) + '；现有图层：' + grid.layers.map((x) => x.meta.name).join('、') : 'Tilemap 还没有图层：先 { op: "layer", action: "add", name: "ground" }' });
    return i;
  };
  const checkTile = (t: number, p: string) => { if (t > maxTile) issues.push({ path: p, reason: '图块序号超出 tileset 范围（0～' + maxTile + '）：' + t }); };
  ops.forEach((op, i) => {
    const p = 'ops[' + i + ']';
    if (issues.length) return;
    switch (op?.op) {
      case 'set': {
        const li = layerOf(op.layer, p);
        if (!Array.isArray(op.cells)) { issues.push({ path: p + '.cells', reason: '必须是 [[x, y, 图块], ...]' }); return; }
        if (op.cells.length > MAX_TILE_EDIT_CELLS) { issues.push({ path: p + '.cells', reason: '一次最多 ' + MAX_TILE_EDIT_CELLS + ' 格' }); return; }
        const rnd = op.random !== undefined ? (randomOk(op.random, p) ? op.random : null) : null;
        if (op.random !== undefined && !rnd) return;
        if (rnd) {
          op.cells.forEach((c, j) => {
            if (!Array.isArray(c) || c.length < 2 || !Number.isInteger(c[0]) || !Number.isInteger(c[1])) { issues.push({ path: p + '.cells[' + j + ']', reason: '必须是 [x, y]（random 时第三项可省略）' }); return; }
            if (li >= 0 && !issues.length && grid.set(li, c[0], c[1], pickWeighted(rnd, cellRandom(c[0], c[1], op.seed ?? 0)))) cells++;
          });
          return;
        }
        op.cells.forEach((c, j) => {
          if (!Array.isArray(c) || c.length !== 3 || !Number.isInteger(c[0]) || !Number.isInteger(c[1]) || !tileOk(c[2])) { issues.push({ path: p + '.cells[' + j + ']', reason: '必须是 [x, y, 图块]，x、y 是整数，图块是 ≥0 的整数（-1 或 null 表示擦除）' }); return; }
          if (c[2] !== null) checkTile(c[2], p + '.cells[' + j + ']');
          if (li >= 0 && !issues.length && grid.set(li, c[0], c[1], c[2] ?? -1)) cells++;
        });
        return;
      }
      case 'fill': {
        const li = layerOf(op.layer, p);
        if (!rectOk(op.rect)) { issues.push({ path: p + '.rect', reason: '必须是 [x0, y0, x1, y1] 整数（含两端）' }); return; }
        const rnd = op.random !== undefined ? (randomOk(op.random, p) ? op.random : null) : null;
        if (op.random !== undefined && !rnd) return;
        if (!rnd && !tileOk(op.tile)) { issues.push({ path: p + '.tile', reason: '必须是 ≥0 的整数（-1 表示擦除），或者用 random: [[图块, 权重], ...]' }); return; }
        if (!rnd) checkTile(op.tile!, p + '.tile');
        const [x0, y0, x1, y1] = [Math.min(op.rect[0], op.rect[2]), Math.min(op.rect[1], op.rect[3]), Math.max(op.rect[0], op.rect[2]), Math.max(op.rect[1], op.rect[3])];
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILE_EDIT_CELLS) { issues.push({ path: p + '.rect', reason: '矩形太大（最多 ' + MAX_TILE_EDIT_CELLS + ' 格）' }); return; }
        if (li < 0 || issues.length) return;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (grid.set(li, x, y, rnd ? pickWeighted(rnd, cellRandom(x, y, op.seed ?? 0)) : (op.tile ?? -1))) cells++;
        return;
      }
      case 'rule': {
        const li = layerOf(op.layer, p);
        const rule = findRule(o.tileset, op.rule);
        if (!rule) { issues.push({ path: p + '.rule', reason: o.tileset ? '图块集里没有这个规则：' + String(op.rule) + (o.tileset.rules?.length ? '；现有规则：' + o.tileset.rules.map((r) => r.name).join('、') : '；图块集还没有 rules') : 'Tilemap 没有图块集，不能用规则图块' }); return; }
        for (const tt of rule.tiles) checkTile(tt, p + '.rule');
        const list: [number, number][] = [];
        if (op.rect !== undefined) {
          if (!rectOk(op.rect)) { issues.push({ path: p + '.rect', reason: '必须是 [x0, y0, x1, y1] 整数（含两端）' }); return; }
          const [x0, y0, x1, y1] = [Math.min(op.rect[0], op.rect[2]), Math.min(op.rect[1], op.rect[3]), Math.max(op.rect[0], op.rect[2]), Math.max(op.rect[1], op.rect[3])];
          if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILE_EDIT_CELLS) { issues.push({ path: p + '.rect', reason: '矩形太大（最多 ' + MAX_TILE_EDIT_CELLS + ' 格）' }); return; }
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) list.push([x, y]);
        }
        if (op.cells !== undefined) {
          if (!Array.isArray(op.cells) || !op.cells.every((c) => Array.isArray(c) && Number.isInteger(c[0]) && Number.isInteger(c[1]))) { issues.push({ path: p + '.cells', reason: '必须是 [[x, y], ...] 整数' }); return; }
          for (const c of op.cells) list.push([c[0], c[1]]);
        }
        if (!list.length) { issues.push({ path: p, reason: 'rule 需要 cells 或 rect' }); return; }
        if (li < 0 || issues.length) return;
        cells += paintRule(grid, li, rule, list, !!op.erase, op.seed ?? 0);
        return;
      }
      case 'erase': {
        const li = layerOf(op.layer, p);
        if (li < 0) return;
        if (op.rect !== undefined) {
          if (!rectOk(op.rect)) { issues.push({ path: p + '.rect', reason: '必须是 [x0, y0, x1, y1] 整数' }); return; }
          const [x0, y0, x1, y1] = [Math.min(op.rect[0], op.rect[2]), Math.min(op.rect[1], op.rect[3]), Math.max(op.rect[0], op.rect[2]), Math.max(op.rect[1], op.rect[3])];
          for (const k of [...grid.layers[li]!.cells.keys()]) { const [x, y] = parseTileKey(k); if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && grid.set(li, x, y, -1)) cells++; }
        }
        if (op.cells !== undefined) {
          if (!Array.isArray(op.cells)) { issues.push({ path: p + '.cells', reason: '必须是 [[x, y], ...]' }); return; }
          for (const c of op.cells) if (Array.isArray(c) && grid.set(li, c[0]!, c[1]!, -1)) cells++;
        }
        if (op.rect === undefined && op.cells === undefined) for (const k of [...grid.layers[li]!.cells.keys()]) { const [x, y] = parseTileKey(k); if (grid.set(li, x, y, -1)) cells++; }
        return;
      }
      case 'flood': {
        const li = layerOf(op.layer, p);
        if (!Array.isArray(op.at) || op.at.length !== 2 || !op.at.every(Number.isInteger)) { issues.push({ path: p + '.at', reason: '必须是 [x, y] 整数' }); return; }
        if (!tileOk(op.tile)) { issues.push({ path: p + '.tile', reason: '必须是 ≥0 的整数（-1 表示擦除）' }); return; }
        checkTile(op.tile, p + '.tile');
        if (li < 0 || issues.length) return;
        const pad = Math.max(0, Math.min(64, Math.floor(op.bound ?? 0)));
        const b = grid.bounds() ?? [op.at[0], op.at[1], op.at[0], op.at[1]];
        const [bx0, by0, bx1, by1] = [Math.min(b[0], op.at[0]) - pad, Math.min(b[1], op.at[1]) - pad, Math.max(b[2], op.at[0]) + pad, Math.max(b[3], op.at[1]) + pad];
        const from = grid.get(li, op.at[0], op.at[1]);
        const to = op.tile ?? -1;
        if (from === to) return;
        const stack: [number, number][] = [[op.at[0], op.at[1]]];
        const seen = new Set<string>();
        while (stack.length) {
          const [x, y] = stack.pop()!;
          const k = tileKey(x, y);
          if (seen.has(k) || x < bx0 || x > bx1 || y < by0 || y > by1 || grid.get(li, x, y) !== from) continue;
          seen.add(k);
          if (seen.size > MAX_TILE_EDIT_CELLS) { issues.push({ path: p, reason: '油漆桶范围太大' }); return; }
          stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
        }
        for (const k of seen) { const [x, y] = parseTileKey(k); if (grid.set(li, x, y, to)) cells++; }
        return;
      }
      case 'layer': {
        const name = op.name;
        if (typeof name !== 'string' || !name) { issues.push({ path: p + '.name', reason: '必须是图层名' }); return; }
        const idx = grid.layers.findIndex((l) => l.meta.name === name);
        const set = (op.set ?? {}) as Partial<Omit<TileLayer, 'rows'>>;
        for (const k of Object.keys(set)) if (!['name', 'z', 'collide', 'visible', 'tint'].includes(k)) issues.push({ path: p + '.set.' + k, reason: '只能改 name、z、collide、visible、tint' });
        if (issues.length) return;
        if (op.action === 'add') {
          if (idx >= 0) { issues.push({ path: p + '.name', reason: '图层已存在：' + name }); return; }
          const meta = { ...DEFAULT_TILE_LAYER, ...set, name };
          delete (meta as Partial<TileLayer>).rows;
          const at = Number.isInteger(op.index) ? Math.max(0, Math.min(grid.layers.length, op.index!)) : grid.layers.length;
          grid.layers.splice(at, 0, { meta: meta as Omit<TileLayer, 'rows'>, cells: new Map() });
        } else if (idx < 0) { issues.push({ path: p + '.name', reason: '没有这个图层：' + name }); return; }
        else if (op.action === 'remove') { cells += grid.layers[idx]!.cells.size; grid.layers.splice(idx, 1); }
        else if (op.action === 'update') {
          if (set.name && set.name !== name && grid.layers.some((l) => l.meta.name === set.name)) { issues.push({ path: p + '.set.name', reason: '图层名重复：' + set.name }); return; }
          Object.assign(grid.layers[idx]!.meta, set);
        } else if (op.action === 'move') {
          const [l] = grid.layers.splice(idx, 1);
          grid.layers.splice(Math.max(0, Math.min(grid.layers.length, op.index ?? 0)), 0, l!);
        } else { issues.push({ path: p + '.action', reason: '必须是 add / remove / update / move' }); return; }
        grid.version++;
        layers++;
        return;
      }
      default: issues.push({ path: p + '.op', reason: '必须是 set / fill / rule / erase / flood / layer' });
    }
  });
  if (issues.length) throw new TileEditError('tilemap 编辑参数有误：' + issues[0]!.path + ' ' + issues[0]!.reason, issues);
  return { cells, layers };
}

// ---------------- 碰撞合并 ----------------

/**
 * 碰撞形状（格子单位）：矩形左下角 [x, y]，宽 w、高 h 格（半格图块 y、h 是 0.5 的倍数）；
 * 斜坡 / 自定义形状带 poly（凸多边形顶点，格子单位，已经加上了格子坐标），这时 x、y、w、h 是它所在的格子。
 */
export interface TileRectCollider { x: number; y: number; w: number; h: number; kind: 'solid' | 'oneway'; poly?: [number, number][] }

/** 形状名 → 格子本地凸多边形（0～1）；full 返回 null */
export function tileShapePoly(shape: TileShape): [number, number][] | null {
  if (Array.isArray(shape)) return shape;
  switch (shape) {
    case 'slopeRight': return [[0, 0], [1, 0], [1, 1]];
    case 'slopeLeft': return [[0, 0], [1, 0], [0, 1]];
    case 'halfTop': return [[0, 0.5], [1, 0.5], [1, 1], [0, 1]];
    case 'halfBottom': return [[0, 0], [1, 0], [1, 0.5], [0, 0.5]];
    default: return null;
  }
}

/**
 * 把参与碰撞的格子合并成尽量少的矩形：先每行合并成横向连续段，再把上下相邻、左右对齐的段合并（单向平台只做横向合并，
 * 每一行都是一个独立的平台面）。kindOf 返回 null 表示这个图块不碰撞。
 */
export function mergeTileColliders(cells: Iterable<[number, number, number]>, kindOf: (tile: number) => 'solid' | 'oneway' | null, shapeOf?: (tile: number) => TileShape): TileRectCollider[] {
  const rows = new Map<string, Map<number, number[]>>(); // kind → y → xs
  const extra: TileRectCollider[] = [];
  // 半格：按行横向合并（上半格、下半格分开）
  const halves = new Map<string, Map<number, number[]>>();
  for (const [x, y, t] of cells) {
    const k = kindOf(t);
    if (!k) continue;
    const sh = shapeOf?.(t) ?? 'full';
    if (sh === 'halfTop' || sh === 'halfBottom') {
      const hk = k + ':' + sh;
      const m = halves.get(hk) ?? halves.set(hk, new Map()).get(hk)!;
      (m.get(y) ?? m.set(y, []).get(y)!).push(x);
      continue;
    }
    if (sh !== 'full') {
      const poly = tileShapePoly(sh);
      if (poly) { extra.push({ x, y, w: 1, h: 1, kind: k, poly: poly.map(([px, py]) => [x + px, y + py] as [number, number]) }); continue; }
    }
    const m = rows.get(k) ?? rows.set(k, new Map()).get(k)!;
    (m.get(y) ?? m.set(y, []).get(y)!).push(x);
  }
  const out: TileRectCollider[] = [...extra];
  for (const [hk, byY] of halves) {
    const [kind, sh] = hk.split(':') as ['solid' | 'oneway', string];
    for (const [y, xs] of byY) {
      xs.sort((a, b) => a - b);
      let start = xs[0]!, prev = xs[0]!;
      const flush = () => out.push({ x: start, y: y + (sh === 'halfTop' ? 0.5 : 0), w: prev - start + 1, h: 0.5, kind });
      for (const x of xs.slice(1)) { if (x === prev) continue; if (x === prev + 1) prev = x; else { flush(); start = prev = x; } }
      flush();
    }
  }
  for (const [kind, byY] of rows) {
    // 横向连续段：y → [[x0, x1], ...]
    const runs = new Map<number, [number, number][]>();
    for (const [y, xs] of byY) {
      xs.sort((a, b) => a - b);
      const list: [number, number][] = [];
      for (const x of xs) { const last = list[list.length - 1]; if (last && x === last[1] + 1) last[1] = x; else if (!last || x > last[1]) list.push([x, x]); }
      runs.set(y, list);
    }
    if (kind === 'oneway') { for (const [y, list] of runs) for (const [x0, x1] of list) out.push({ x: x0, y, w: x1 - x0 + 1, h: 1, kind }); continue; }
    // 纵向合并：从下往上，段 [x0,x1] 和上一行完全相同的段合并
    const open = new Map<string, TileRectCollider>();
    for (const y of [...runs.keys()].sort((a, b) => a - b)) {
      const next = new Map<string, TileRectCollider>();
      for (const [x0, x1] of runs.get(y)!) {
        const key = x0 + ':' + x1;
        const prev = open.get(key);
        if (prev && prev.y + prev.h === y) { prev.h++; next.set(key, prev); }
        else { const r: TileRectCollider = { x: x0, y, w: x1 - x0 + 1, h: 1, kind: 'solid' }; out.push(r); next.set(key, r); }
      }
      open.clear();
      for (const [k, v] of next) open.set(k, v);
    }
  }
  return out;
}

/** 世界坐标 → 格子（Tilemap 实体本地坐标，不含旋转缩放） */
export function worldToCell(local: [number, number], cellSize: [number, number]): [number, number] {
  return [Math.floor(local[0] / cellSize[0]), Math.floor(local[1] / cellSize[1])];
}