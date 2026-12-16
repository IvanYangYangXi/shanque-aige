/** +X 向右，+Z 向下。地面是 y=0。纯函数，可在 MCP 预览、编辑器和游戏里复用。 */
export interface LevelPlan {
  format: 'aige.level/1';
  id: string;
  rows: string[];
  cell: number;
  minWidth: number;
  origin: [number, number];
}
export type Point = [number, number];
export function samplePlan(): LevelPlan {
  return { format: 'aige.level/1', id: 'harbour', cell: 2.45, minWidth: 2.2, origin: [0, 0], rows: [
    '...##E##...', '.#########.', '###WW###M##', '###WW######', '###########',
    '#C#####WW##', '####M##WW##', '.#########.', '...##S##...',
  ] };
}
export function parsePlan(raw: unknown): LevelPlan {
  const p = raw as LevelPlan;
  if (p?.format !== 'aige.level/1' || typeof p.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(p.id)) throw Error('需要 aige.level/1 及小写英文开头的关卡 ID');
  if (!Array.isArray(p.rows) || p.rows.length < 3 || p.rows.length > 32 ||
      p.rows.some(row => typeof row !== 'string' || row.length !== p.rows[0].length || !/^[.#WSECMN]{3,32}$/.test(row))) throw Error('地图应为 3–32 行列等宽的 . # W S E C M N');
  if (!Number.isFinite(p.cell) || p.cell < .5 || p.cell > 20 || !Number.isFinite(p.minWidth) || p.minWidth < .2 || p.minWidth > 20) throw Error('格长需在 0.5–20 米，净宽需在 0.2–20 米');
  if (!Array.isArray(p.origin) || p.origin.length !== 2 || !p.origin.every(n => Number.isFinite(n) && Math.abs(n) <= 100000)) throw Error('origin 需要两个有效的 XZ 坐标');
  return { format: p.format, id: p.id, rows: p.rows.slice(), cell: p.cell, minWidth: p.minWidth, origin: [...p.origin] };
}
export function worldXZ(p: LevelPlan, [x, z]: Point): Point {
  return [p.origin[0] + (x - (p.rows[0].length - 1) / 2) * p.cell, p.origin[1] + (z - (p.rows.length - 1) / 2) * p.cell];
}
export function inspectLevel(raw: unknown) {
  const plan = parsePlan(raw);
  const { rows, cell, minWidth } = plan;
  const w = rows[0].length, h = rows.length;
  const open = (x: number, z: number) => /[#SECMN]/.test(rows[z]?.[x] ?? '');
  const blocked: Point[] = [], floor: Point[] = [], starts: Point[] = [], exits: Point[] = [];
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
    (open(x, z) ? floor : blocked).push([x, z]);
    if (rows[z][x] === 'S') starts.push([x, z]);
    if (rows[z][x] === 'E') exits.push([x, z]);
  }
  // Axis-aligned moves between centers: minimum distance to any full-cell obstacle
  // occurs at a segment endpoint. Include map perimeter in the same test.
  const narrow: Point[] = [], pass = new Set<number>();
  for (const [x, z] of floor) {
    let r = Math.min(x + .5, z + .5, w - .5 - x, h - .5 - z);
    for (const [u, v] of blocked) r = Math.min(r, Math.hypot(Math.max(0, Math.abs(x-u)-.5), Math.max(0, Math.abs(z-v)-.5)));
    if (2 * r * cell + 1e-8 < minWidth) narrow.push([x, z]);
    else pass.add(z*w + x);
  }
  const index = ([x, z]: Point) => z*w + x;
  const point = (i: number): Point => [i % w, Math.floor(i / w)];
  const prev = new Map<number, number>(), queue: number[] = [];
  if (starts.length === 1 && pass.has(index(starts[0]))) {
    queue.push(index(starts[0]));
    prev.set(queue[0], -1);
  }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    for (const j of [i-w, i+w, i%w ? i-1 : -1, i%w < w-1 ? i+1 : -1]) {
      if (!pass.has(j) || prev.has(j)) continue;
      prev.set(j, i);
      queue.push(j);
    }
  }
  const unreachable = floor.filter(p => !prev.has(index(p)));
  const goals = floor.filter(([x,z]) => /[ECMN]/.test(rows[z][x])).map(p => {
    const path: Point[] = [];
    for (let i = index(p); prev.has(i); i = prev.get(i)!) path.push(point(i));
    return { kind: rows[p[1]][p[0]], at: p, world: worldXZ(plan, p), path: path.reverse() };
  });
  const errors: string[] = [];
  if (starts.length !== 1) errors.push('必须有一个入口 S');
  else if (!queue.length) errors.push('入口净宽不足');
  if (!exits.length) errors.push('缺少出口 E');
  const lost = goals.filter(g => !g.path.length);
  if (lost.length) errors.push('无法到达：' + lost.slice(0, 5).map(g => g.kind + '(' + g.at + ')').join('、'));
  const islands = unreachable.filter(p => pass.has(index(p)));
  if (islands.length) errors.push('孤立通行格：' + islands.length);
  return { plan, ok: !errors.length, errors, narrow, unreachable, goals, reachable: queue.length, floor: floor.length };
}
