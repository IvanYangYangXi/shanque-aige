// 2D 项目的工作流检查（docs/08 第 3 节、docs/14）：dimension = "2d" 的项目把导航类检查换成 2D 的检查——
// 核心玩法：脚本 0 错误、运行 0 报错、Bot 能通关（读最近一次带 Bot 的 sim_run 报告）、用户试玩确认；
// 关卡白盒：Tilemap 碰撞存在、出生点到终点可达（按图块碰撞做的简单跳跃可达性检查）、用户确认关卡流程；
// 美术：精灵都有贴图（代替 3D 的模型替换率）、资产检查没有 fail。其他阶段沿用通用清单。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { defaultsOf, dimensionOf, getComponentDef, TileGrid, tileCollideOf, tileShapeOf, type SceneDoc, type TileLayer, type TilesetDoc } from '@aige/core';
import { readTileset } from './handlers/two-d';
import type { ProjectService } from './project';
import { registerStageChecks, registerWorkflowCheck, type CheckDef } from './workflow';

export const TWO_D_STAGE_CHECKS: Record<string, CheckDef[]> = {
  'core-gameplay': [
    { id: 'scripts-ok', label: '脚本构建 0 错误', kind: 'scripts-no-errors' },
    { id: 'run-no-errors', label: '最近一次运行 0 报错', kind: 'run-no-errors' },
    { id: 'bot-clear', label: 'Bot 能通关（最近一次 sim_run 有通关的局）', kind: 'bot-clear', seconds: 120 },
    { id: 'playtest-confirmed', label: '用户试玩确认', kind: 'manual' },
  ],
  level: [
    { id: 'tilemap-collision', label: 'Tilemap 有参与碰撞的图块', kind: 'tilemap-collision' },
    { id: 'spawn-to-goal', label: '出生点到终点可达（按图块碰撞的跳跃可达性）', kind: 'tile-reachable', jumpHeight: 3, jumpDistance: 4 },
    { id: 'level-flow', label: '用户确认关卡流程', kind: 'manual' },
  ],
  art: [
    { id: 'sprites-textured', label: '精灵都有贴图（占位精灵 ≤ 20%）', kind: 'sprites-textured', min: 0.8 },
    { id: 'assets-no-fail', label: '资产检查没有 fail', kind: 'assets-no-fail' },
  ],
};

registerStageChecks((p, stage) => (dimensionOf(p.manifest) === '2d' ? TWO_D_STAGE_CHECKS[stage.id] ?? null : null));

// ---------------- Bot 通关 ----------------
interface SimReport { at?: string; bot?: { name: string } | null; summary?: { runs?: number; outcomes?: Record<string, { count: number; rate: number }>; duration?: { mean?: number } } }

/** 最近一次带 Bot 的 sim_run 报告（.aige/sim/*.json，按修改时间） */
export async function lastBotSim(root: string): Promise<{ file: string; report: SimReport } | null> {
  const dir = path.join(root, '.aige/sim');
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  const stats = await Promise.all(files.filter((f) => f.endsWith('.json')).map(async (f) => ({ f, t: (await fs.stat(path.join(dir, f)).catch(() => null))?.mtimeMs ?? 0 })));
  for (const { f } of stats.sort((a, b) => b.t - a.t)) {
    try {
      const r = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as SimReport;
      if (r.bot) return { file: '.aige/sim/' + f, report: r };
    } catch { /* 坏文件跳过 */ }
  }
  return null;
}

registerWorkflowCheck('bot-clear', async (p, def) => {
  const last = await lastBotSim(p.root);
  if (!last) return { status: 'fail', detail: '还没有带 Bot 的无头模拟：sim_run(bot={ name: "<Bot 名>" }, runs=20)（Bot 列表用 sim_run(action="bots")）' };
  const s = last.report.summary ?? {};
  const win = s.outcomes?.win;
  const secs = typeof def.seconds === 'number' ? def.seconds : 120;
  const mean = s.duration?.mean ?? 0;
  const text = 'Bot ' + last.report.bot!.name + ' ' + (s.runs ?? 0) + ' 局，通关率 ' + Math.round((win?.rate ?? 0) * 100) + '%，平均 ' + Math.round(mean * 10) / 10 + ' 秒（' + last.file + '）';
  if (!win?.count) return { status: 'fail', detail: text + '：没有通关的局' };
  if (mean > secs) return { status: 'fail', detail: text + '：平均用时超过 ' + secs + ' 秒' };
  return { status: 'pass', detail: text };
});

// ---------------- Tilemap 碰撞和可达性 ----------------
interface MapInfo { pos: number[]; cellSize: [number, number]; grid: TileGrid; collide: boolean[]; ts: TilesetDoc | null }

async function mapsOf(p: ProjectService, doc: SceneDoc): Promise<MapInfo[]> {
  const out: MapInfo[] = [];
  for (const e of doc.entities) {
    if (!e.components.Tilemap) continue;
    const d = { ...(defaultsOf(getComponentDef('Tilemap')!) as object), ...(e.components.Tilemap as object) } as { tileset: string | null; cellSize: [number, number]; layers: TileLayer[] };
    const ts = d.tileset ? await readTileset(p, d.tileset) : null;
    out.push({ pos: (e.components.Transform as { pos?: number[] } | undefined)?.pos ?? [0, 0, 0], cellSize: d.cellSize, grid: new TileGrid(d.layers), collide: d.layers.map((l) => l.collide), ts });
  }
  return out;
}

registerWorkflowCheck('tilemap-collision', async (p) => {
  const st = await p.getScene(p.manifest.startScene);
  const maps = await mapsOf(p, st.doc);
  if (!maps.length) return { status: 'fail', detail: '启动场景 ' + st.rel + ' 里没有 Tilemap：用 tilemap_edit(create=…) 画关卡' };
  let n = 0;
  for (const m of maps) m.grid.layers.forEach((l, i) => { if (m.collide[i]) for (const t of l.cells.values()) if (tileCollideOf(m.ts ?? undefined, t)) n++; });
  return n ? { status: 'pass', detail: maps.length + ' 个 Tilemap，' + n + ' 个参与碰撞的图块' } : { status: 'fail', detail: 'Tilemap 没有参与碰撞的图块（图层 collide=false，或图块集里都是 collide: none）' };
});

/**
 * 简单的跳跃可达性（格子单位，只看第一个 Tilemap）：能站的格子 = 自己是空的、脚下是实心 / 单向 / 斜坡图块；
 * 从一个能站的格子可以走 / 跳到横向不超过 jumpDistance、往上不超过 jumpHeight 的能站格子，往下落不限高度（横向距离随落差放宽）。
 * 起跳到落点经过的各列在某个高度上要全空（墙挡住的不算）；不考虑精确的抛物线和移动平台，结果是近似的：fail 时一定值得看一眼，pass 不代表一定能通关（用 Bot 检查补充）。
 */
export function tileReachable(grid: TileGrid, solidAt: (x: number, y: number) => boolean, start: [number, number], goal: [number, number], o: { jumpHeight?: number; jumpDistance?: number; maxCells?: number } = {}): { ok: boolean; visited: number; standable: number; nearest: number } {
  const jh = o.jumpHeight ?? 3, jd = o.jumpDistance ?? 4;
  const b = grid.bounds();
  if (!b) return { ok: false, visited: 0, standable: 0, nearest: Infinity };
  const [x0, y0, x1, y1] = [b[0] - 2, b[1] - 2, b[2] + 2, b[3] + 4];
  const stand: [number, number][] = [];
  const isStand = (x: number, y: number) => !solidAt(x, y) && solidAt(x, y - 1);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (isStand(x, y)) stand.push([x, y]);
  // 出生点往下落到第一个能站的格子
  let s: [number, number] | null = null;
  for (let y = start[1]; y >= y0; y--) if (isStand(start[0], y)) { s = [start[0], y]; break; }
  if (!s) return { ok: false, visited: 0, standable: stand.length, nearest: Infinity };
  const key = (c: [number, number]) => c[0] + ',' + c[1];
  const byX = new Map<number, [number, number][]>();
  for (const c of stand) (byX.get(c[0]) ?? byX.set(c[0], []).get(c[0])!).push(c);
  const seen = new Set([key(s)]);
  const queue: [number, number][] = [s];
  let nearest = Infinity;
  // 横向经过的每一列在某个高度（两端较高者 ～ 起点 + 跳高）都是空的：墙挡住的跳跃不算
  const clearArc = (a: [number, number], b2: [number, number]) => {
    const lo = Math.max(a[1], b2[1]), hi = Math.max(lo, a[1] + jh);
    const xa = Math.min(a[0], b2[0]), xb = Math.max(a[0], b2[0]);
    for (let h = lo; h <= hi; h++) {
      let free = true;
      for (let x = xa; x <= xb && free; x++) if (solidAt(x, h)) free = false;
      if (free) return true;
    }
    return false;
  };
  const close = (c: [number, number]) => Math.max(Math.abs(c[0] - goal[0]), Math.abs(c[1] - goal[1]));
  while (queue.length) {
    const c = queue.shift()!;
    nearest = Math.min(nearest, close(c));
    if (close(c) <= 1) return { ok: true, visited: seen.size, standable: stand.length, nearest: 0 };
    if (seen.size > (o.maxCells ?? 200_000)) break;
    for (let dx = -jd - 6; dx <= jd + 6; dx++) for (const n of byX.get(c[0] + dx) ?? []) {
      const dy = n[1] - c[1];
      const reach = dy >= 0 ? (dy <= jh && Math.abs(dx) <= jd) : Math.abs(dx) <= jd + Math.min(6, Math.ceil(-dy / 2));
      if (!reach || seen.has(key(n)) || !clearArc(c, n)) continue;
      seen.add(key(n));
      queue.push(n);
    }
  }
  return { ok: false, visited: seen.size, standable: stand.length, nearest };
}

const findEnt = (doc: SceneDoc, pred: (e: SceneDoc['entities'][number]) => boolean) => doc.entities.find(pred);

registerWorkflowCheck('tile-reachable', async (p, def) => {
  const st = await p.getScene(p.manifest.startScene);
  const maps = await mapsOf(p, st.doc);
  const m = maps[0];
  if (!m) return { status: 'fail', detail: '启动场景里没有 Tilemap' };
  const spawn = findEnt(st.doc, (e) => !!e.components.SpawnPoint) ?? findEnt(st.doc, (e) => (e.tags ?? []).includes('player') || e.name === 'Player');
  const goal = findEnt(st.doc, (e) => !!e.components.Goal) ?? findEnt(st.doc, (e) => (e.tags ?? []).includes('goal') || /^(goal|exit|终点|出口)/i.test(e.name));
  if (!spawn) return { status: 'fail', detail: '没有出生点：放一个带 SpawnPoint 组件（或 player 标签）的实体' };
  if (!goal) return { status: 'fail', detail: '没有终点：放一个带 Goal 组件、goal 标签或名为 Goal / 终点的实体' };
  const cell = (e: SceneDoc['entities'][number]): [number, number] => {
    const q = (e.components.Transform as { pos?: number[] } | undefined)?.pos ?? [0, 0, 0];
    return [Math.floor(((q[0] ?? 0) - (m.pos[0] ?? 0)) / (m.cellSize[0] || 1)), Math.floor(((q[1] ?? 0) - (m.pos[1] ?? 0) + 0.01) / (m.cellSize[1] || 1))];
  };
  const solidAt = (x: number, y: number) => m.grid.layers.some((l, i) => { if (!m.collide[i]) return false; const t = l.cells.get(x + ',' + y); return t !== undefined && !!tileCollideOf(m.ts ?? undefined, t) && tileShapeOf(m.ts, t) !== 'halfTop'; });
  const r = tileReachable(m.grid, solidAt, cell(spawn), cell(goal), { jumpHeight: typeof def.jumpHeight === 'number' ? def.jumpHeight : 3, jumpDistance: typeof def.jumpDistance === 'number' ? def.jumpDistance : 4 });
  const where = spawn.name + ' ' + JSON.stringify(cell(spawn)) + ' → ' + goal.name + ' ' + JSON.stringify(cell(goal));
  return r.ok ? { status: 'pass', detail: where + '：可达（搜索了 ' + r.visited + ' / ' + r.standable + ' 个能站的格子）' } : { status: 'fail', detail: where + '：按跳高 ' + (def.jumpHeight ?? 3) + ' 格、跳远 ' + (def.jumpDistance ?? 4) + ' 格到不了（最近还差 ' + r.nearest + ' 格）；检查坑是不是太宽、台阶是不是太高' };
});

registerWorkflowCheck('sprites-textured', async (p, def) => {
  const min = typeof def.min === 'number' ? def.min : 0.8;
  let total = 0, textured = 0;
  for (const rel of await p.listScenes()) {
    let st;
    try { st = await p.getScene(rel); } catch { continue; }
    for (const e of st.doc.entities) { const s = e.components.Sprite as { texture?: string | null } | undefined; if (!s) continue; total++; if (s.texture) textured++; }
  }
  if (!total) return { status: 'fail', detail: '场景里没有精灵' };
  const r = textured / total;
  return r >= min ? { status: 'pass', detail: textured + ' / ' + total + ' 个精灵有贴图' } : { status: 'fail', detail: '只有 ' + textured + ' / ' + total + ' 个精灵有贴图（目标 ≥ ' + Math.round(min * 100) + '%）' };
});