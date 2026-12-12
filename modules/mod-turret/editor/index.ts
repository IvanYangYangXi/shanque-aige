// mod-turret 的编辑器扩展（docs/09 第 11 节）：射程显示。
//   - 编辑模式：选中的炮塔画出射程圈（数值按 turrets / upgrades 表和当前等级合成）；
//   - 运行中：每个炮塔画射程圈，有目标时画一条线指向目标。
import { registerGizmo } from '@aige/editor-sdk';
import { statsAt, type TurretRow, type TurretUpgrade } from '../src/targeting';

// 配表缓存：手柄每秒重画十几次，每画 30 次重新读一次表（改表后约 2 秒内生效）
type Cache = { n: number; rows: Map<string, TurretRow>; ups: (TurretUpgrade & { turret?: string })[]; loading: boolean };
const cache: Cache = Object.seal({ n: 0, rows: new Map<string, TurretRow>(), ups: [] as (TurretUpgrade & { turret?: string })[], loading: false });

function refresh(ctx: { tables: { rows(t: string): Promise<Record<string, any>[]> } }, table: string, upTable: string): void {
  if (cache.loading || cache.n++ % 30 !== 0) return;
  cache.loading = true;
  Promise.all([ctx.tables.rows(table), ctx.tables.rows(upTable)]).then(([rows, ups]) => {
    cache.rows = new Map(rows.map((r) => [String(r.id), r as TurretRow]));
    cache.ups = ups as (TurretUpgrade & { turret?: string })[];
  }).catch(() => undefined).finally(() => { cache.loading = false; });
}

registerGizmo({
  id: 'turret.range',
  component: 'Turret',
  when: 'edit',
  selectedOnly: true,
  draw(g, e, ctx) {
    const d = e.components.Turret as { def: string | null; level: number; table?: string; upgradeTable?: string };
    refresh(ctx, d.table ?? 'turrets', d.upgradeTable ?? 'upgrades');
    const row = d.def ? cache.rows.get(d.def) : undefined;
    if (!row) return;
    const st = statsAt(row, cache.ups.filter((u) => u.turret === d.def), d.level ?? 1);
    g.circle([e.worldPos[0], 0.1, e.worldPos[2]], st.range, row.color ?? '#ffd166', 48);
    if (st.splash > 0) g.circle([e.worldPos[0], 0.1, e.worldPos[2]], st.splash, '#ff7a59', 16);
  },
});

registerGizmo({
  id: 'turret.rangePlay',
  component: 'Turret',
  when: 'play',
  draw(g, e, ctx) {
    const d = e.components.Turret as { range: number; target: string | null };
    if (!(d.range > 0)) return;
    g.circle([e.worldPos[0], 0.1, e.worldPos[2]], d.range, '#8a7a3a', 40);
    if (d.target) {
      const t = ctx.runtimeEntities()?.find((x) => x.id === d.target);
      if (t) g.line([e.worldPos[0], 1.2, e.worldPos[2]], [t.worldPos[0], 0.8, t.worldPos[2]], '#ff4d6d');
    }
  },
});