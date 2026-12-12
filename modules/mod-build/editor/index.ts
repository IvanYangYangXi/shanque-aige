// mod-build 的编辑器扩展（docs/09 第 11 节）：
//   - 手柄“放置网格”：按格子类型画出每一格（运行中不画可建造格）（绿 = 可建造、土黄 = 路径、蓝 = 空地、灰 = 障碍、红 = 出怪点、金 = 终点），
//     再画出每个出怪点沿流场到终点的路线（运行中考虑已经建好的建筑）；
//   - 视口工具“刷格子”：点一个格子，类型按 可建造 → 路径 → 障碍 → 空地 → 可建造 循环（出怪点和终点不变），一次点击一个可撤销事务；
//   - 命令 build.setCell { c, r, kind }、build.gridInfo（格子计数、每个出怪点的路线长度）。
import { registerCommand, registerGizmo, registerTool, type EditorContext, type EntityView, type Vec3 } from '@aige/editor-sdk';
import { cellAt, cellCenter, cellsOfKind, flowField, indexOf, kindAt, pathFrom, setCellKind, type CellKind, type GridSpec } from '../src/grid';

const COLOR: Readonly<Record<CellKind, string>> = Object.freeze({ build: '#2f6f4f', path: '#c9a66b', open: '#4ea8de', block: '#6c757d', spawn: '#ff4d6d', goal: '#ffd166' });
const CYCLE: Readonly<Record<string, CellKind>> = Object.freeze({ build: 'path', path: 'block', block: 'open', open: 'build' });

const specOfView = (e: EntityView): GridSpec => {
  const g = e.components.BuildGrid as { cols: number; rows: number; cellSize: number; layout: string };
  return { cols: Math.round(g.cols), rows: Math.round(g.rows), cellSize: g.cellSize, layout: g.layout, center: [e.worldPos[0], e.worldPos[2]] };
};

function occupiedOf(ctx: EditorContext, grid: EntityView, g: GridSpec): Set<number> {
  const out = new Set<number>();
  for (const e of ctx.runtimeEntities() ?? []) {
    const b = e.components.Building as { cell: [number, number]; grid: string | null } | undefined;
    if (b && (!b.grid || b.grid === grid.id)) out.add(indexOf(g, b.cell[0], b.cell[1]));
  }
  return out;
}

registerGizmo({
  id: 'build.grid',
  component: 'BuildGrid',
  draw(g, e, ctx) {
    const s = specOfView(e);
    const y = 0.08;
    const running = ctx.running();
    for (let r = 0; r < s.rows; r++) {
      for (let c = 0; c < s.cols; c++) {
        const k = kindAt(s, c, r) ?? 'block';
        if (running && k === 'build') continue; // 运行中只画路径、障碍、出怪点和终点，画面不至于太花
        const [x, z] = cellCenter(s, c, r);
        g.box([x, y, z], [s.cellSize * 0.92, 0.02, s.cellSize * 0.92], COLOR[k]);
      }
    }
    const flow = flowField(s, occupiedOf(ctx, e, s));
    for (const sp of cellsOfKind(s, 'spawn')) {
      const path = pathFrom(s, flow, sp);
      if (!path) continue;
      for (let i = 1; i < path.length; i++) {
        const [x0, z0] = cellCenter(s, path[i - 1]![0], path[i - 1]![1]);
        const [x1, z1] = cellCenter(s, path[i]![0], path[i]![1]);
        g.line([x0, 0.25, z0], [x1, 0.25, z1], '#ff7a59');
      }
    }
  },
});

function gridEntity(ctx: EditorContext, id?: unknown): EntityView | undefined {
  const all = ctx.scene().entities.filter((x) => 'BuildGrid' in x.components);
  return (typeof id === 'string' ? all.find((x) => x.id === id) : undefined) ?? all[0];
}

async function setCell(ctx: EditorContext, grid: EntityView, c: number, r: number, kind: CellKind) {
  const s = specOfView(grid);
  const layout = setCellKind(s, c, r, kind);
  await ctx.edit('刷格子', [{ op: 'update', id: grid.id, set: { 'components.BuildGrid.layout': layout } }]);
  return { grid: grid.id, cell: [c, r], kind, layout };
}

registerTool({
  id: 'build.paintTool',
  label: '刷格子',
  hint: '点一个格子改它的类型：可建造 → 路径 → 障碍 → 空地 → 可建造（出怪点和终点不变）',
  async onClick(ctx) {
    const grid = gridEntity(ctx);
    if (!grid) { ctx.log('场景里没有 BuildGrid', 'warn'); return; }
    const s = specOfView(grid);
    const cell = cellAt(s, ctx.point[0], ctx.point[2]);
    if (!cell) return;
    const k = kindAt(s, cell[0], cell[1]) ?? 'build';
    const next = CYCLE[k];
    if (next) await setCell(ctx, grid, cell[0], cell[1], next);
  },
});

registerCommand({
  id: 'build.setCell',
  label: '改格子类型',
  description: '参数 { c, r, kind: build | path | open | block | spawn | goal, grid?: 实体 id }',
  async run(ctx, args) {
    const grid = gridEntity(ctx, args?.grid);
    if (!grid) throw new Error('场景里没有 BuildGrid');
    const kind = String(args?.kind ?? 'build') as CellKind;
    if (!(kind in COLOR)) throw new Error('kind 只能是 ' + Object.keys(COLOR).join(' / '));
    return setCell(ctx, grid, Number(args?.c ?? 0), Number(args?.r ?? 0), kind);
  },
});

registerCommand({
  id: 'build.gridInfo',
  label: '放置网格信息',
  menu: '建造',
  description: '格子计数、每个出怪点到终点的路线长度（格）',
  run(ctx, args) {
    const grid = gridEntity(ctx, args?.grid);
    if (!grid) return { grid: null };
    const s = specOfView(grid);
    const counts: Record<string, number> = {};
    for (let r = 0; r < s.rows; r++) for (let c = 0; c < s.cols; c++) { const k = kindAt(s, c, r) ?? 'none'; counts[k] = (counts[k] ?? 0) + 1; }
    const flow = flowField(s, new Set());
    const routes = cellsOfKind(s, 'spawn').map((sp) => ({ spawn: sp, length: pathFrom(s, flow, sp)?.length ?? null }));
    ctx.log('放置网格 ' + s.cols + '×' + s.rows + '：' + JSON.stringify(counts));
    return { grid: grid.id, cols: s.cols, rows: s.rows, cellSize: s.cellSize, counts, routes };
  },
});

export type { Vec3 };