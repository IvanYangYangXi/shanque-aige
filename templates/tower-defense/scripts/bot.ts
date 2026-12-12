// 塔防 Bot（docs/04 第 11.3 节的 defineBot；sim_run 的 bot.name = "td"）。只通过动作层操作：
//   move（把建造光标移到目标格）、build1～build4、upgrade、nextWave。编辑器里运行时不启用 Bot。
// 规则：
//   1. 按建造顺序 params.order（逗号分隔的 turrets id，循环使用）决定下一座塔；钱够就建，位置取“射程内路径格最多”的可建造空格，
//      分数相同时加一点 Bot 随机数（params.jitter），所以不同种子的布局不同；
//   2. 塔数 ≥ params.minTowers 以后，升级和建新塔交替：钱够升级时，优先升级覆盖路径最多的塔；
//   3. 场上威胁大的敌人（mod-bot 的 threats，按行为和离基地的距离排序）离基地很近时，新塔改建在终点附近；
//   4. params.rush = true 时，准备阶段直接按 nextWave 提前开波（拿提前奖励）。
import { defineBot, tables, type Entity, type World } from '@aige/sdk';
import { canPlace, cellCenter, cellsOfKind, flowOf, gridOf, isBuildable, kindAt, occupancy, pathFrom, specOf, upgradeRowOf, type Cell, type GridSpec } from '@aige/mod-build';
import { balance } from '@aige/mod-economy';
import { threats } from '@aige/mod-bot';
import { worldPos } from '@aige/mod-combat';

// params 的 default 只用于文档（sim_run 不会自动填），这里自己取默认值
const DEFAULTS = Object.freeze({ order: 'arrow,frost,arrow,cannon,ballista,arrow,cannon,frost,ballista,cannon', minTowers: 6, jitter: 1.5, rush: false as boolean });
const param = <K extends keyof typeof DEFAULTS>(p: Readonly<Record<string, unknown>>, k: K): (typeof DEFAULTS)[K] => (p[k] ?? DEFAULTS[k]) as (typeof DEFAULTS)[K];

interface Plan { c: number; r: number; act: string; at: number }
interface Mem { plan?: Plan | null; built?: number; ups?: number; path?: Cell[]; pathKey?: string; noise?: Record<string, number> }

/** 路径格（所有出怪点到终点的路线，去重） */
function pathCells(world: World, grid: Entity): Cell[] {
  const g = specOf(grid);
  const flow = flowOf(world, grid);
  const seen = new Set<number>();
  const out: Cell[] = [];
  for (const sp of cellsOfKind(g, 'spawn')) for (const c of pathFrom(g, flow, sp) ?? []) { const i = c[1] * g.cols + c[0]; if (!seen.has(i)) { seen.add(i); out.push(c); } }
  return out;
}

/** (c, r) 上一座射程 range 的塔能覆盖多少路径格；nearGoal 时离终点越近分越高 */
function coverage(g: GridSpec, path: readonly Cell[], c: number, r: number, range: number, nearGoal: boolean): number {
  const [x, z] = cellCenter(g, c, r);
  let n = 0;
  path.forEach(([pc, pr], i) => {
    const [px, pz] = cellCenter(g, pc, pr);
    if (Math.hypot(px - x, pz - z) <= range) n += nearGoal ? 1 + (i / path.length) * 2 : 1;
  });
  return n;
}

defineBot({
  name: 'td',
  description: '塔防 Bot：按建造顺序在覆盖路径最多的位置建塔，攒够钱就升级（docs/09 第 11 节）',
  params: {
    order: { default: DEFAULTS.order, description: '建造顺序（turrets id，循环）' },
    minTowers: { default: DEFAULTS.minTowers, description: '塔数达到这个值以后才开始升级' },
    jitter: { default: 1.5, description: '选位置时的随机扰动（分数的加成上限）' },
    rush: { default: false, description: '准备阶段直接提前开波' },
  },
  think(bot) {
    const w = bot.world;
    const game = w.query(['TdGame'])[0];
    const phase = game?.get<{ phase: string }>('TdGame')?.phase ?? '';
    if (phase === 'won' || phase === 'lost' || phase === 'setup') return;
    const grid = gridOf(w, null);
    const me = bot.self();
    if (!grid || !me) return;
    const g = specOf(grid);
    const mem = bot.memory as Mem;
    const gold = balance(w);
    // 正在执行的计划：走到格子上按键
    if (mem.plan) {
      const [x, z] = cellCenter(g, mem.plan.c, mem.plan.r);
      const there = bot.moveTo([x, 0, z], { tolerance: 0.35 });
      const bd = me.get<{ cell: [number, number] }>('Builder');
      if (there && bd && bd.cell[0] === mem.plan.c && bd.cell[1] === mem.plan.r) {
        bot.press(mem.plan.act);
        if (mem.plan.act === 'upgrade') mem.ups = (mem.ups ?? 0) + 1; else mem.built = (mem.built ?? 0) + 1;
        mem.plan = null;
      } else if (bot.time.elapsed - mem.plan.at > 8) mem.plan = null; // 走不到就放弃
      return;
    }
    if (phase === 'prep' && param(bot.params, 'rush') === true) bot.press('nextWave');
    const occ = occupancy(w, grid);
    const order = String(param(bot.params, 'order')).split(',').map((s) => s.trim()).filter(Boolean);
    const towers = [...occ.values()];
    const builder = me.get<{ slots: string; table: string; upgradeTable: string; upgradeKey: string }>('Builder')!;
    const slots = builder.slots.split(',').map((s) => s.trim());
    // 升级：塔够多以后和建造交替
    const minTowers = Number(param(bot.params, 'minTowers'));
    const wantUpgrade = towers.length >= 14 || (towers.length >= minTowers && (mem.ups ?? 0) < (towers.length - minTowers + 1) * 1.5);
    const key = g.layout + ':' + [...occ.keys()].join(',');
    if (mem.pathKey !== key) { mem.path = pathCells(w, grid); mem.pathKey = key; }
    const path = mem.path ?? [];
    if (wantUpgrade) {
      let best: { e: Entity; score: number; cost: number } | null = null;
      for (const t of towers) {
        const b = t.get<{ def: string; level: number; cell: [number, number] }>('Building')!;
        const up = upgradeRowOf(builder.upgradeTable, builder.upgradeKey, b.def, b.level);
        if (!up) continue;
        const range = t.get<{ range?: number }>('Turret')?.range ?? 5;
        const score = coverage(g, path, b.cell[0], b.cell[1], range, false) - b.level * 2;
        if (!best || score > best.score) best = { e: t, score, cost: up.cost };
      }
      if (best && gold >= best.cost) {
        const cell = best.e.get<{ cell: [number, number] }>('Building')!.cell;
        mem.plan = { c: cell[0], r: cell[1], act: 'upgrade', at: bot.time.elapsed };
        return;
      }
      if (best && towers.length < 14) return; // 攒钱升级
    }
    // 建造
    const def = order[(mem.built ?? 0) % Math.max(1, order.length)] ?? slots[0]!;
    const slot = slots.indexOf(def);
    const row = tables.get<{ cost: number; range: number }>(builder.table, def);
    if (slot < 0 || !row || gold < row.cost) return;
    const base = w.findAll({ tag: 'base' })[0];
    const basePos = base ? worldPos(w, base) : null;
    const top = basePos ? threats(w, basePos)[0] : undefined;
    const nearGoal = !!top && top.d < 12 && top.behavior !== 'melee';
    mem.noise ??= {};
    let pick: { c: number; r: number; s: number } | null = null;
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
      if (!isBuildable(kindAt(g, c, r)) || occ.has(r * g.cols + c)) continue;
      const k = def + ':' + c + ',' + r;
      mem.noise[k] ??= bot.rng.range(0, Number(param(bot.params, 'jitter')));
      const s = coverage(g, path, c, r, row.range, nearGoal) + mem.noise[k]!;
      if (!pick || s > pick.s) pick = { c, r, s };
    }
    if (pick && canPlace(w, grid, pick.c, pick.r) === 'ok') mem.plan = { c: pick.c, r: pick.r, act: 'build' + (slot + 1), at: bot.time.elapsed };
  },
});