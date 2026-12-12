// mod-ability：技能（docs/09 第 4 节）。技能定义在配表 abilities（docs/09 第 5 节），角色身上只记“哪个槽用哪个技能”。
// 时间轴：windup（前摇）→ active（判定，命中一次；lunge > 0 时这段时间里向前冲）→ recovery（后摇）。
// 槽：attack（左键）、special（右键）、cast（Q）、dashAttack（冲刺中按攻击）。连段：combo 指向下一段技能，comboWindow 秒内再按就接下一段。
// 冷却和充能：cooldown 秒恢复一次充能，最多 charges 次。
// 形状 shape：arc（扇形，range + angle）、circle（以自己为圆心）、line（矩形，range × width）、projectile（发射投射物，count + spread）、self（只给自己加状态）。
// 召唤：summon 填敌人 id 时发出 ability.summon 事件（mod-encounter 负责生成）。
// 事件：ability.used { source, ability, slot }。伤害统计看 combat.hit 的 ability 字段。
import { defineComponent, defineSystem, events, rng, tables, t, type Entity, type World, type Vec3 } from '@aige/sdk';
import { dealDamage, dirOfYaw, Health, Hitstop, overlapHurtboxes, spawnProjectile, worldPos } from '@aige/mod-combat';
import { applyStatus } from '@aige/mod-status';
import { ControlIntent, motorOf, resolveSolids } from '@aige/mod-character';

export interface AbilityRow {
  id: string; name?: string; type: 'attack' | 'special' | 'cast' | 'dash' | 'dashAttack';
  damage: number; cooldown?: number; charges?: number;
  shape: 'arc' | 'circle' | 'line' | 'projectile' | 'self';
  range?: number; angle?: number; width?: number;
  windup?: number; active?: number; recovery?: number;
  lunge?: number; knockback?: number; crit?: number;
  projectileSpeed?: number; count?: number; spread?: number;
  status?: string; selfStatus?: string;
  combo?: string; comboWindow?: number;
  summon?: string; summonCount?: number;
  anim?: string; vfx?: string; sfx?: string; color?: string; text?: string;
}

export type Slot = 'attack' | 'special' | 'cast' | 'dashAttack';
export const SLOTS: readonly Slot[] = Object.freeze(['attack', 'special', 'cast', 'dashAttack'] as Slot[]);

export const Abilities = defineComponent('Abilities', {
  attack: t.rowRef('abilities', { label: '攻击（左键）' }),
  special: t.rowRef('abilities', { label: '特殊（右键）' }),
  cast: t.rowRef('abilities', { label: '施法（Q）' }),
  dashAttack: t.rowRef('abilities', { label: '冲刺攻击' }),
  busy: t.number(0, { label: '出招剩余（秒）' }),
}, { label: '技能', category: '战斗', description: '各个槽用 abilities 表里的哪个技能；冷却、充能、连段状态在运行时记录' });

interface CastState { ability: string; slot: Slot; t: number; hit: boolean; total: number; yaw: number; lungeDir: [number, number] }
interface SlotState { charges: number; cd: number; comboNext: string | null; comboT: number }
/** mods：按槽的附加效果（奖励写这里）：命中附加状态、额外伤害 */
export type AbilityMods = Partial<Record<Slot, { status?: string; damageAdd?: number; damageMul?: number }>>;
type AbilityData = { attack: string | null; special: string | null; cast: string | null; dashAttack: string | null; busy: number; cur?: CastState | null; slots?: Record<string, SlotState>; mods?: AbilityMods };

export const abilityRow = (id: string | null | undefined) => (id ? tables.get<AbilityRow>('abilities', id) : undefined);
export const timeline = (r: AbilityRow) => ({ windup: r.windup ?? 0.08, active: r.active ?? 0.06, recovery: r.recovery ?? 0.18 });

/** 让某个实体立即使用某个技能（AI、Bot、测试用） */
export function useAbility(world: World, e: Entity, slot: Slot): boolean {
  const d = e.get<AbilityData>('Abilities');
  if (!d) return false;
  return tryStart(world, e, d, slot);
}

function slotState(d: AbilityData, slot: string, row: AbilityRow): SlotState {
  d.slots ??= {};
  return (d.slots[slot] ??= { charges: Math.max(1, row.charges ?? 1), cd: 0, comboNext: null, comboT: 0 });
}

function tryStart(world: World, e: Entity, d: AbilityData, slot: Slot): boolean {
  if (d.cur) return false;
  let id = d[slot];
  if (!id) return false;
  const base = abilityRow(id);
  if (!base) return false;
  const st = slotState(d, slot, base);
  // 连段：窗口内按下就用下一段（下一段共用这个槽的充能）
  if (st.comboNext && st.comboT > 0) id = st.comboNext;
  else if (st.charges <= 0) return false;
  const row = abilityRow(id) ?? base;
  if (id === d[slot]) { st.charges--; if (st.cd <= 0) st.cd = row.cooldown ?? 0; }
  const tl = timeline(row);
  const tr = e.get<{ rot: Vec3 }>('Transform');
  const aim = e.get(ControlIntent)?.aim ?? [0, -1];
  const yaw = aim[0] !== 0 || aim[1] !== 0 ? (Math.atan2(-aim[0], -aim[1]) * 180) / Math.PI : tr?.rot[1] ?? 0;
  if (tr) tr.rot = [tr.rot[0], yaw, tr.rot[2]];
  d.cur = { ability: id, slot, t: 0, hit: false, total: tl.windup + tl.active + tl.recovery, yaw, lungeDir: dirOfYaw(yaw) };
  st.comboNext = row.combo ?? null;
  st.comboT = 0;
  events.emit('ability.used', { source: e.id, ability: id, slot, team: e.get(Health)?.team ?? '' });
  if (row.selfStatus) applyStatus(world, e, row.selfStatus, e);
  return true;
}

function resolveHit(world: World, e: Entity, base: AbilityRow, cur: CastState): void {
  const p = worldPos(world, e);
  const mod = e.get<AbilityData>('Abilities')?.mods?.[cur.slot];
  const row: AbilityRow = mod ? { ...base, damage: (base.damage + (mod.damageAdd ?? 0)) * (mod.damageMul ?? 1), status: base.status || mod.status } : base;
  const extraStatus = mod?.status && base.status && mod.status !== base.status ? mod.status : '';
  const team = e.get(Health)?.team ?? 'neutral';
  const dir = cur.lungeDir;
  const hitOne = (target: Entity) => {
    dealDamage(world, target, { amount: row.damage, source: e, ability: row.id, knockback: row.knockback ?? 1, crit: row.crit ?? 0, roll: rng.next(), hitstop: row.damage >= 30 ? 0.08 : 0.05 });
    if (row.status) applyStatus(world, target, row.status, e);
    if (extraStatus) applyStatus(world, target, extraStatus, e);
  };
  switch (row.shape) {
    case 'projectile': {
      const n = Math.max(1, row.count ?? 1), spread = row.spread ?? 0;
      for (let i = 0; i < n; i++) {
        const a = n === 1 ? cur.yaw : cur.yaw - spread / 2 + (spread * i) / (n - 1);
        spawnProjectile(world, { from: p, dir: dirOfYaw(a), speed: row.projectileSpeed ?? 14, damage: row.damage, team, source: e, ability: row.id, status: row.status ?? '', life: (row.range ?? 12) / (row.projectileSpeed ?? 14), color: row.color, knockback: row.knockback ?? 0.8 });
      }
      break;
    }
    case 'self': break;
    case 'circle': for (const t of overlapHurtboxes(world, { center: p, radius: row.range ?? 2.5 }, team)) hitOne(t); break;
    case 'line': for (const t of overlapHurtboxes(world, { center: p, radius: row.range ?? 4, dir, width: row.width ?? 1.2 }, team)) hitOne(t); break;
    default: for (const t of overlapHurtboxes(world, { center: p, radius: row.range ?? 2, dir, angle: row.angle ?? 100 }, team)) hitOne(t);
  }
  if (row.summon) events.emit('ability.summon', { source: e.id, enemy: row.summon, count: row.summonCount ?? 1, pos: p });
}

defineSystem({
  name: 'Ability.Run',
  phase: 'logic',
  after: ['Character.Move'],
  query: [Abilities],
  update({ world, entities, dt }) {
    for (const e of entities) {
      const d = e.get<AbilityData>('Abilities')!;
      const h = e.get(Health);
      if (h?.dead) { d.cur = null; d.busy = 0; continue; }
      // 冷却与连段窗口
      for (const [slot, st] of Object.entries(d.slots ?? {})) {
        const row = abilityRow(d[slot as Slot]);
        if (!row) continue;
        const max = Math.max(1, row.charges ?? 1);
        if (st.charges < max) { st.cd -= dt * (e.get<{ attackSpeedMul?: number }>('Stats')?.attackSpeedMul ?? 1); if (st.cd <= 0) { st.charges++; st.cd = st.charges < max ? row.cooldown ?? 0 : 0; } }
        if (st.comboT > 0) { st.comboT -= dt; if (st.comboT <= 0) st.comboNext = null; }
      }
      if ((e.get(Hitstop)?.t ?? 0) > 0) continue;
      const c = e.get(ControlIntent);
      // 出招中
      if (d.cur) {
        const cur = d.cur;
        const row = abilityRow(cur.ability);
        if (!row) { d.cur = null; d.busy = 0; continue; }
        const tl = timeline(row);
        const speed = e.get<{ attackSpeedMul?: number }>('Stats')?.attackSpeedMul ?? 1;
        cur.t += dt * speed;
        if (!cur.hit && cur.t >= tl.windup) { cur.hit = true; resolveHit(world, e, row, cur); }
        if (row.lunge && cur.t >= tl.windup && cur.t <= tl.windup + tl.active) {
          const tr = e.get<{ pos: Vec3 }>('Transform');
          const v = (row.lunge / Math.max(0.01, tl.active)) * dt * speed;
          if (tr) tr.pos = resolveSolids(world, [tr.pos[0] + cur.lungeDir[0] * v, tr.pos[1], tr.pos[2] + cur.lungeDir[1] * v], motorOf(e)?.radius ?? 0.45);
          // 冲锋：前进途中碰到的目标也受伤（只判一次，在 hit 时已判过）
        }
        d.busy = Math.max(0, cur.total - cur.t);
        if (cur.t >= cur.total) {
          const st = slotState(d, cur.slot, row);
          if (st.comboNext) st.comboT = abilityRow(st.comboNext)?.comboWindow ?? row.comboWindow ?? 0.45;
          d.cur = null; d.busy = 0;
        }
        continue;
      }
      if (!c) continue;
      const dashing = !!motorOf(e)?.dashing;
      if (c.attack && dashing && d.dashAttack) tryStart(world, e, d, 'dashAttack');
      else if (c.attack) tryStart(world, e, d, 'attack');
      else if (c.special) tryStart(world, e, d, 'special');
      else if (c.cast) tryStart(world, e, d, 'cast');
    }
  },
});