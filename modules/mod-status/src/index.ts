// mod-status：Buff / Debuff（docs/09 第 4 节）。
// 状态定义来自配表 status_effects（docs/09 第 5 节）：
//   id、duration（秒，0 = 永久，直到局结束）、maxStacks、stackRule（refresh 刷新时长 / add 叠层并刷新 / independent 每层单独计时）、
//   tags（数组）、excludeTags（数组：带这些标签的已有状态被移除）、modifiers（对象：属性 → 每层加成，见下）、tickDamage（每秒伤害，每层）、
//   color（可选：受影响时的描边颜色）。
// 属性（Stats 组件，每帧从基础值 + 全部状态重新计算）：
//   damageMul（造成伤害倍率，加法叠加）、damageTakenMul、speedMul、critChance（加法）、critMult、attackSpeedMul、maxHpBonus（加法，生命上限）。
// 事件：status.applied { target, status, stacks }、status.expired { target, status }。
// 别的模块用 applyStatus(world, target, id, source?) 或发出 combat.applyStatus 事件（投射物命中时）。
import { defineComponent, defineSystem, events, tables, t, type Entity, type World } from '@aige/sdk';
import { dealDamage, Health, STATUS_APPLY_EVENT } from '@aige/mod-combat';

export interface StatusRow {
  id: string; name?: string; duration: number; maxStacks?: number; stackRule?: 'refresh' | 'add' | 'independent';
  tags?: string[]; excludeTags?: string[]; modifiers?: Record<string, number>; tickDamage?: number; color?: string;
}
export interface StatusInstance { id: string; stacks: number; left: number; source: string | null; tick: number; timers?: number[] }

export type StatKey = 'damageMul' | 'damageTakenMul' | 'speedMul' | 'critChance' | 'critMult' | 'attackSpeedMul' | 'maxHpBonus';
export const STAT_KEYS: readonly StatKey[] = Object.freeze(['damageMul', 'damageTakenMul', 'speedMul', 'critChance', 'critMult', 'attackSpeedMul', 'maxHpBonus'] as StatKey[]);
const BASE: Readonly<Record<StatKey, number>> = Object.freeze({ damageMul: 1, damageTakenMul: 1, speedMul: 1, critChance: 0, critMult: 2, attackSpeedMul: 1, maxHpBonus: 0 });

export const Stats = defineComponent('Stats', {
  damageMul: t.number(1, { label: '伤害倍率' }),
  damageTakenMul: t.number(1, { label: '受伤倍率' }),
  speedMul: t.number(1, { label: '移速倍率' }),
  critChance: t.number(0, { label: '暴击率', min: 0, max: 1, step: 0.01 }),
  critMult: t.number(2, { label: '暴击倍率', min: 1 }),
  attackSpeedMul: t.number(1, { label: '攻速倍率' }),
  maxHpBonus: t.number(0, { label: '生命上限加成' }),
}, { label: '属性', category: '战斗', description: '由 mod-status 每帧按“基础属性 + 状态修饰”重新计算；基础属性在 StatusEffects.base 里（奖励、局外成长写这里）' });

/** 状态列表：list 是运行时数据（不在 Schema 里，不会写进场景文件） */
export const StatusEffects = defineComponent('StatusEffects', {
  immune: t.string('', { label: '免疫标签', description: '逗号分隔；带这些标签的状态不会附加' }),
}, { label: '状态', category: '战斗', description: 'Buff / Debuff 列表（运行时），定义在配表 status_effects' });

type StatusData = { immune: string; list?: StatusInstance[]; base?: Partial<Record<StatKey, number>> };

const rowOf = (id: string) => tables.get<StatusRow & { id: string }>('status_effects', id);
const dataOf = (e: Entity): StatusData => (e.get<StatusData>('StatusEffects') ?? (e.add(StatusEffects) as StatusData));

/** 基础属性加成（奖励、局外成长）：加到 base 上，状态修饰在此基础上叠加 */
export function addBaseStat(e: Entity, key: StatKey, delta: number): void {
  const d = dataOf(e);
  d.base ??= {};
  d.base[key] = (d.base[key] ?? 0) + delta;
}

export function statusList(e: Entity): StatusInstance[] { return dataOf(e).list ?? []; }
export function hasStatus(e: Entity, id: string): boolean { return statusList(e).some((s) => s.id === id); }

/** 附加状态。返回当前层数；被免疫或表里没有时返回 0 */
export function applyStatus(world: World, target: Entity, id: string, source?: Entity | string | null): number {
  const row = rowOf(id);
  if (!row || !target.alive) return 0;
  const d = dataOf(target);
  const immune = d.immune ? d.immune.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if ((row.tags ?? []).some((tg) => immune.includes(tg))) return 0;
  d.list ??= [];
  // 标签互斥：移除带 excludeTags 的已有状态
  if (row.excludeTags?.length) {
    for (const s of [...d.list]) {
      const r = rowOf(s.id);
      if (s.id !== id && (r?.tags ?? []).some((tg) => row.excludeTags!.includes(tg))) removeStatus(target, s.id);
    }
  }
  const dur = row.duration > 0 ? row.duration : Infinity;
  const maxStacks = Math.max(1, row.maxStacks ?? 1);
  const srcId = typeof source === 'string' ? source : source?.id ?? null;
  let inst = d.list.find((s) => s.id === id);
  if (!inst) { inst = { id, stacks: 1, left: dur, source: srcId, tick: 1, timers: row.stackRule === 'independent' ? [dur] : undefined }; d.list.push(inst); }
  else {
    const rule = row.stackRule ?? 'refresh';
    if (rule === 'add') { inst.stacks = Math.min(maxStacks, inst.stacks + 1); inst.left = dur; }
    else if (rule === 'independent') { inst.timers = [...(inst.timers ?? []), dur].slice(-maxStacks); inst.stacks = inst.timers.length; inst.left = Math.max(...inst.timers); }
    else inst.left = dur;
    inst.source = srcId ?? inst.source;
  }
  events.emit('status.applied', { target: target.id, status: id, stacks: inst.stacks });
  return inst.stacks;
}

export function removeStatus(target: Entity, id: string): void {
  const d = target.get<StatusData>('StatusEffects');
  if (!d?.list) return;
  const i = d.list.findIndex((s) => s.id === id);
  if (i >= 0) { d.list.splice(i, 1); events.emit('status.expired', { target: target.id, status: id }); }
}

/** 按基础值 + 状态修饰算出属性（纯函数，单元测试用） */
export function computeStats(base: Partial<Record<StatKey, number>> | undefined, list: readonly StatusInstance[], rowOfId: (id: string) => StatusRow | undefined): Record<StatKey, number> {
  const out = { ...BASE };
  for (const k of STAT_KEYS) out[k] += base?.[k] ?? 0;
  for (const s of list) {
    const mods = rowOfId(s.id)?.modifiers ?? {};
    for (const [k, v] of Object.entries(mods)) if ((STAT_KEYS as readonly string[]).includes(k)) out[k as StatKey] += v * s.stacks;
  }
  out.damageTakenMul = Math.max(0.1, out.damageTakenMul);
  out.speedMul = Math.max(0.1, out.speedMul);
  out.critChance = Math.min(1, Math.max(0, out.critChance));
  return out;
}

defineSystem({
  name: 'Status.Tick',
  phase: 'logic',
  before: ['Combat.Projectiles'],
  update({ world, dt }) {
    // 投射物等发来的“附加状态”请求
    for (const ev of events.read<{ target: string; status: string; source?: string | null }>(STATUS_APPLY_EVENT)) {
      const tg = world.find(ev.target);
      if (tg) applyStatus(world, tg, ev.status, ev.source ?? null);
    }
    for (const e of world.query([StatusEffects])) {
      const d = e.get<StatusData>('StatusEffects')!;
      const list = d.list ?? [];
      for (const s of [...list]) {
        const row = rowOf(s.id);
        if (row?.tickDamage) {
          s.tick -= dt;
          if (s.tick <= 0) {
            s.tick += 1;
            const src = s.source ? world.find(s.source) ?? null : null;
            dealDamage(world, e, { amount: row.tickDamage * s.stacks, source: src, ability: 'status:' + s.id, hitstop: 0 });
          }
        }
        if (s.timers) { s.timers = s.timers.map((x) => x - dt).filter((x) => x > 0); s.stacks = s.timers.length; if (!s.stacks) { removeStatus(e, s.id); continue; } }
        s.left -= dt;
        if (s.left <= 0) removeStatus(e, s.id);
      }
      // 属性
      const st = computeStats(d.base, d.list ?? [], (id) => rowOf(id));
      const cur = e.get(Stats) ?? e.add(Stats);
      Object.assign(cur, st);
      const h = e.get(Health);
      if (h) {
        const hd = h as typeof h & { baseMax?: number };
        hd.baseMax ??= h.max;
        const newMax = Math.max(1, hd.baseMax + st.maxHpBonus);
        if (newMax !== h.max) { if (newMax > h.max) h.current += newMax - h.max; h.max = newMax; h.current = Math.min(h.current, h.max); }
      }
    }
  },
});