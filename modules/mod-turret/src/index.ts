// mod-turret：炮塔（docs/09 第 11 节）。
// 数值来自配表（表名在 Turret 组件上配置，默认 turrets / upgrades）：
//   turrets：id、name、cost、damage、range（米）、fireRate（每秒发数）、mode（projectile 弹道 / hitscan 即时命中）、
//            projectileSpeed、splash（溅射半径，0 = 单体）、pierce（弹道穿透个数）、status（命中附加的状态，mod-status 的 status_effects）、
//            strategy（默认索敌策略）、color、projectileColor
//   upgrades：turret（指向 turrets 的 id）、level、cost，以及要覆盖的数值列（damage、range、fireRate、splash、pierce、status、projectileSpeed）
// 索敌：射程内的敌对受击框（mod-combat 的 overlapHurtboxes，阵营 ≠ Turret.team），按策略挑一个：
//   nearest 最近、first 最接近终点（目标的 PathAgent.progress，mod-build）、strongest 生命最高、weakest 生命最低。
// 伤害一律走 mod-combat 的 dealDamage / spawnProjectile（不顿帧、不击退），状态通过 combat.applyStatus 事件交给 mod-status。
// 运行中 Turret 上的 range / damage / fireRate 是当前等级合成后的数值（只读，编辑器显示射程用）。
// 事件：turret.fire { id, def, target }。指标：turret.damage（by 定义 id，来自 combat.hit 事件里 ability = "turret:<id>" 的伤害）、turret.shots（by 定义）。
import { defineComponent, defineSystem, debug, events, metrics, tables, t, type Entity, type Vec3, type World } from '@aige/sdk';
import { dealDamage, overlapHurtboxes, spawnProjectile, STATUS_APPLY_EVENT, worldPos, yawOf, Health } from '@aige/mod-combat';
import { leadPoint, pickTarget, statsAt, STRATEGIES, type Candidate, type Strategy, type TurretRow, type TurretStats, type TurretUpgrade } from './targeting';

export * from './targeting';

export const Turret = defineComponent('Turret', {
  def: t.rowRef('turrets', { label: '炮塔（turrets 表）' }),
  level: t.number(1, { label: '等级', min: 1, step: 1 }),
  strategy: t.enum(['default', 'nearest', 'first', 'strongest', 'weakest'] as const, 'default', { label: '索敌策略', description: 'default = 用表里的 strategy' }),
  team: t.enum(['player', 'enemy', 'neutral'] as const, 'player', { label: '阵营' }),
  table: t.string('turrets', { label: '炮塔表' }),
  upgradeTable: t.string('upgrades', { label: '升级表' }),
  range: t.number(0, { label: '射程（只读）' }),
  damage: t.number(0, { label: '伤害（只读）' }),
  fireRate: t.number(0, { label: '射速（只读，发/秒）' }),
  target: t.entityRef({ label: '当前目标（只读）' }),
}, { label: '炮塔', category: '炮塔', description: '射程内按索敌策略选目标，按射速开火；数值来自 turrets / upgrades 表。编辑器里选中时显示射程圈。' });

type TurretData = { def: string | null; level: number; strategy: string; team: string; table: string; upgradeTable: string; range: number; damage: number; fireRate: number; target: string | null; cd?: number };

/** 某个炮塔定义在某一级的数值；表里没有时返回 undefined */
export function turretStats(def: string, level: number, table = 'turrets', upgradeTable = 'upgrades'): TurretStats | undefined {
  const row = tables.get<TurretRow>(table, def);
  if (!row) return undefined;
  const ups = tables.rows<TurretUpgrade & { turret?: string }>(upgradeTable).filter((u) => u.turret === def);
  return statsAt(row, ups, level);
}

/** 射程内的候选目标（含 first 策略用的进度） */
export function candidates(world: World, center: Vec3, range: number, team: string): (Candidate & { e: Entity; pos: Vec3 })[] {
  return overlapHurtboxes(world, { center, radius: range }, team).map((e) => {
    const h = e.get(Health)!;
    const p = worldPos(world, e);
    return { e, pos: p, id: e.id, dist: Math.hypot(p[0] - center[0], p[2] - center[2]), hp: h.current + h.shield, maxHp: h.max, progress: e.get<{ progress?: number }>('PathAgent')?.progress ?? 0 };
  });
}

function fire(world: World, tw: Entity, d: TurretData, st: TurretStats, target: Entity, from: Vec3, tpos: Vec3, row: TurretRow): void {
  const ability = 'turret:' + (d.def ?? '');
  const color = row.projectileColor ?? row.color ?? '#ffd166';
  if (st.mode === 'hitscan') {
    const hits = st.splash > 0 ? overlapHurtboxes(world, { center: tpos, radius: st.splash }, d.team) : [target];
    for (const h of hits) {
      dealDamage(world, h, { amount: st.damage, source: tw, ability, hitstop: 0, knockback: 0 });
      if (st.status) events.emit(STATUS_APPLY_EVENT, { target: h.id, status: st.status, source: tw.id });
    }
    debug.line([from[0], 1.4, from[2]], [tpos[0], 0.8, tpos[2]], color, 0.08);
    if (st.splash > 0) debug.sphere([tpos[0], 0.4, tpos[2]], st.splash, color, 0.15);
  } else {
    // 弹道：按目标当前速度预判（目标速度来自上一帧的位置差，存在炮塔数据里）
    const vel = (target.get<{ move?: [number, number] }>('ControlIntent')?.move ?? [0, 0]);
    const sp = target.get<{ speed?: number }>('CharacterMotor')?.speed ?? 0;
    const mul = target.get<{ speedMul?: number }>('Stats')?.speedMul ?? 1;
    const aim = leadPoint([from[0], from[2]], [tpos[0], tpos[2]], [vel[0] * sp * mul, -vel[1] * sp * mul], st.projectileSpeed);
    const dx = aim[0] - from[0], dz = aim[1] - from[2], l = Math.hypot(dx, dz) || 1;
    spawnProjectile(world, { from: [from[0], 0.4, from[2]], dir: [dx / l, dz / l], speed: st.projectileSpeed, damage: st.damage, team: d.team, source: tw, ability, status: st.status ?? '', radius: 0.25, life: (st.range * 1.4) / st.projectileSpeed, color, knockback: 0, pierce: st.pierce });
  }
  events.emit('turret.fire', { id: tw.id, def: d.def, target: target.id });
  metrics.count('turret.shots', 1, d.def ?? '');
}

defineSystem({
  name: 'Turret.Fire',
  phase: 'logic',
  // 在 mod-encounter 的掉落系统之前：同一帧里被打死的敌人还在，掉落能读到它的金币
  before: ['Combat.Projectiles', 'Encounter.Drops'],
  query: [Turret],
  update({ world, entities, dt }) {
    for (const tw of entities) {
      const d = tw.get<TurretData>('Turret')!;
      if (!d.def) continue;
      const row = tables.get<TurretRow>(d.table, d.def);
      const st = turretStats(d.def, d.level, d.table, d.upgradeTable);
      if (!row || !st) continue;
      d.range = st.range; d.damage = st.damage; d.fireRate = st.fireRate;
      const rate = st.fireRate * (tw.get<{ attackSpeedMul?: number }>('Stats')?.attackSpeedMul ?? 1);
      d.cd = Math.max(0, (d.cd ?? 0) - dt);
      const from = worldPos(world, tw);
      const strategy: Strategy = (STRATEGIES as readonly string[]).includes(d.strategy) ? (d.strategy as Strategy) : row.strategy ?? 'first';
      const best = pickTarget(candidates(world, from, st.range, d.team), strategy);
      d.target = best?.id ?? null;
      if (!best) continue;
      const tr = tw.get<{ rot: Vec3 }>('Transform');
      if (tr) tr.rot = [0, yawOf(best.pos[0] - from[0], best.pos[2] - from[2]), 0];
      if (d.cd > 0 || rate <= 0) continue;
      d.cd = 1 / rate;
      fire(world, tw, d, st, best.e, from, best.pos, row);
    }
  },
});

defineSystem({
  name: 'Turret.Metrics',
  phase: 'post-logic',
  update() {
    for (const h of events.read<{ amount: number; ability: string }>('combat.hit')) {
      if (typeof h.ability === 'string' && h.ability.startsWith('turret:')) metrics.sum('turret.damage', h.amount, h.ability.slice(7));
    }
  },
});