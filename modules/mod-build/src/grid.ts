// 放置网格的纯函数（不依赖运行中的世界，单元测试和编辑器扩展都能用）。
// 坐标约定：网格中心在 BuildGrid 实体的位置；列 c 沿 +X，行 r 沿 +Z；第 0 行在最远处（-Z，俯视时在画面上方），
// 所以 layout 的文字和俯视画面一致。
// layout：每行一个字符串，行之间用 '/' 或换行分隔；字符含义：
//   '.' 可建造（不可走）  '#' 路径（可走，不可建造）  'o' 空地（可走也可建造，建了会改路线）
//   'x' 障碍（都不行）    'S' 出怪点（可走）           'G' 终点（可走）
// 寻路：从全部终点出发做 4 邻接 BFS，得到每格到终点的步数（流场）；敌人每步走向步数更小的相邻格。
// 阻挡检查：在可走格上建造前，先假设这格被占，重新算流场，任何出怪点到不了终点就拒绝（blocks-path）。

export type CellKind = 'build' | 'path' | 'open' | 'block' | 'spawn' | 'goal';
export interface GridSpec { cols: number; rows: number; cellSize: number; layout: string; center?: [number, number] }
export type Cell = [number, number];

const KIND: Readonly<Record<string, CellKind>> = Object.freeze({ '.': 'build', '#': 'path', o: 'open', x: 'block', S: 'spawn', G: 'goal' });
export const KIND_CHAR: Readonly<Record<CellKind, string>> = Object.freeze({ build: '.', path: '#', open: 'o', block: 'x', spawn: 'S', goal: 'G' });

export const layoutRows = (layout: string): string[] => layout.split(/[\/\n]/).map((s) => s.trim()).filter((s) => s.length > 0);

export function kindAt(g: GridSpec, c: number, r: number): CellKind | null {
  if (c < 0 || r < 0 || c >= g.cols || r >= g.rows) return null;
  const ch = layoutRows(g.layout)[r]?.[c] ?? '.';
  return KIND[ch] ?? 'block';
}

export const isWalkable = (k: CellKind | null) => k === 'path' || k === 'open' || k === 'spawn' || k === 'goal';
export const isBuildable = (k: CellKind | null) => k === 'build' || k === 'open';
export const indexOf = (g: GridSpec, c: number, r: number) => r * g.cols + c;

/** 格子中心的世界坐标 [x, z] */
export function cellCenter(g: GridSpec, c: number, r: number): [number, number] {
  const cx = g.center?.[0] ?? 0, cz = g.center?.[1] ?? 0;
  return [cx + (c - g.cols / 2 + 0.5) * g.cellSize, cz + (r - g.rows / 2 + 0.5) * g.cellSize];
}

/** 世界坐标所在的格子；在网格外时返回 null */
export function cellAt(g: GridSpec, x: number, z: number): Cell | null {
  const cx = g.center?.[0] ?? 0, cz = g.center?.[1] ?? 0;
  const c = Math.floor((x - cx) / g.cellSize + g.cols / 2), r = Math.floor((z - cz) / g.cellSize + g.rows / 2);
  return c < 0 || r < 0 || c >= g.cols || r >= g.rows ? null : [c, r];
}

export function cellsOfKind(g: GridSpec, kind: CellKind): Cell[] {
  const out: Cell[] = [];
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) if (kindAt(g, c, r) === kind) out.push([c, r]);
  return out;
}

const N4: readonly Cell[] = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]] as Cell[]);

/** 流场：每格到最近终点的步数；不可走、被占或到不了的格子是 -1 */
export function flowField(g: GridSpec, occupied: ReadonlySet<number>): number[] {
  const dist: number[] = new Array(g.cols * g.rows).fill(-1);
  const q: number[] = [];
  for (const [c, r] of cellsOfKind(g, 'goal')) { const i = indexOf(g, c, r); dist[i] = 0; q.push(i); }
  for (let h = 0; h < q.length; h++) {
    const i = q[h]!, c = i % g.cols, r = (i - c) / g.cols;
    for (const [dc, dr] of N4) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= g.cols || nr >= g.rows) continue;
      const ni = indexOf(g, nc, nr);
      if (dist[ni] !== -1 || occupied.has(ni) || !isWalkable(kindAt(g, nc, nr))) continue;
      dist[ni] = dist[i]! + 1;
      q.push(ni);
    }
  }
  return dist;
}

/** 从 (c, r) 出发的下一格（步数更小的相邻格；同样小时按 右、左、下、上 的顺序，结果确定）；已经在终点或到不了时返回 null */
export function nextCell(g: GridSpec, dist: readonly number[], c: number, r: number): Cell | null {
  const here = dist[indexOf(g, c, r)] ?? -1;
  let best: Cell | null = null, bestD = here < 0 ? Infinity : here;
  for (const [dc, dr] of N4) {
    const nc = c + dc, nr = r + dr;
    if (nc < 0 || nr < 0 || nc >= g.cols || nr >= g.rows) continue;
    const d = dist[indexOf(g, nc, nr)]!;
    if (d >= 0 && d < bestD) { bestD = d; best = [nc, nr]; }
  }
  return best;
}

/** 从出怪点沿流场走到终点的格子序列（包含起点和终点）；到不了时返回 null */
export function pathFrom(g: GridSpec, dist: readonly number[], start: Cell): Cell[] | null {
  if ((dist[indexOf(g, start[0], start[1])] ?? -1) < 0) return null;
  const out: Cell[] = [start];
  let cur: Cell = start;
  for (let guard = 0; guard < g.cols * g.rows; guard++) {
    if (dist[indexOf(g, cur[0], cur[1])] === 0) return out;
    const n = nextCell(g, dist, cur[0], cur[1]);
    if (!n) return null;
    out.push(n);
    cur = n;
  }
  return null;
}

/** 全部出怪点都能到终点 */
export function allSpawnsReachable(g: GridSpec, dist: readonly number[]): boolean {
  const spawns = cellsOfKind(g, 'spawn');
  return spawns.length > 0 && spawns.every(([c, r]) => (dist[indexOf(g, c, r)] ?? -1) >= 0);
}

export type PlaceReason = 'ok' | 'out-of-bounds' | 'not-buildable' | 'occupied' | 'blocks-path';

/** 能不能在 (c, r) 建造 */
export function checkPlacement(g: GridSpec, occupied: ReadonlySet<number>, c: number, r: number): PlaceReason {
  const k = kindAt(g, c, r);
  if (k === null) return 'out-of-bounds';
  if (!isBuildable(k)) return 'not-buildable';
  const i = indexOf(g, c, r);
  if (occupied.has(i)) return 'occupied';
  if (isWalkable(k)) {
    const occ = new Set(occupied); occ.add(i);
    if (!allSpawnsReachable(g, flowField(g, occ))) return 'blocks-path';
  }
  return 'ok';
}

/** 改一格的类型，返回新的 layout（编辑器的“刷格子”工具用） */
export function setCellKind(g: GridSpec, c: number, r: number, kind: CellKind): string {
  const rows = layoutRows(g.layout);
  while (rows.length < g.rows) rows.push('.'.repeat(g.cols));
  const row = (rows[r] ?? '').padEnd(g.cols, '.').split('');
  row[c] = KIND_CHAR[kind];
  rows[r] = row.join('');
  return rows.join('/');
}
