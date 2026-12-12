// mod-reward：奖励池、稀有度、三选一、前置条件（docs/09 第 4 节）。
// 配表 rewards：id、name、text、rarity（common / rare / epic / legendary）、weight、maxPicks（同一局最多拿几次，默认 1）、
//   requires（数组：先拿过这些奖励才会出现）、excludes（数组：拿过这些就不再出现）、minDepth、price（商店价格，默认按稀有度）、
//   kind 和参数：
//     stat        stat（Stats 的属性名）、value          —— 基础属性加成
//     status      status（status_effects 的 id）        —— 附加一个状态（通常是 duration = 0 的永久状态）
//     ability     slot、ability（abilities 的 id）       —— 换掉某个槽的技能
//     abilityMod  slot、status? / value?（伤害加成）      —— 某个槽命中时附加状态、加伤害
//     heal        value                                  —— 回复生命
//     gold        value                                  —— 本局金币
// 流程：收到 reward.offer → 生成 3 个选项（RewardState.offer）→ 显示选择卡片（ui.cards，有的话）→
//   玩家按 choose1～3（或点卡片、或 Bot 设置 ControlIntent.choose）→ 生效 → reward.picked { id } → reward.closed。
// 一局开始时记下角色的初始构筑（run.begin），一局结束（run.end）时还原：奖励只在一局里有效。
import * as sdk from '@aige/sdk';
import { defineComponent, defineSystem, events, rng, tables, t, debug, type Entity, type World } from '@aige/sdk';
import { heal } from '@aige/mod-combat';
import { addBaseStat, applyStatus, STAT_KEYS, type StatKey } from '@aige/mod-status';
import { ControlIntent } from '@aige/mod-character';
import type { AbilityMods, Slot } from '@aige/mod-ability';

export interface RewardRow {
  id: string; name: string; text?: string; rarity: 'common' | 'rare' | 'epic' | 'legendary'; weight?: number; maxPicks?: number;
  requires?: string[]; excludes?: string[]; minDepth?: number; price?: number;
  kind: 'stat' | 'status' | 'ability' | 'abilityMod' | 'heal' | 'gold';
  stat?: string; value?: number; status?: string; slot?: string; ability?: string; color?: string;
}

export const RARITY_WEIGHT: Readonly<Record<string, number>> = Object.freeze({ common: 1, rare: 0.45, epic: 0.18, legendary: 0.06 });
export const RARITY_COLOR: Readonly<Record<string, string>> = Object.freeze({ common: '#c9d1d9', rare: '#4cc9f0', epic: '#c77dff', legendary: '#ffd166' });
export const RARITY_PRICE: Readonly<Record<string, number>> = Object.freeze({ common: 25, rare: 45, epic: 70, legendary: 110 });

export const RewardState = defineComponent('RewardState', {
  open: t.bool(false, { label: '正在选择' }),
  source: t.string('', { label: '来源（房间类型）' }),
  picks: t.number(0, { label: '本局已选数量' }),
}, { label: '奖励', category: '奖励', description: 'offer（当前三个选项的 id）、picked（本局选过的 id）是运行时数据' });

type RewardData = { open: boolean; source: string; picks: number; offer?: string[]; picked?: string[]; uiChoice?: number; snapshot?: string | null; depth?: number };

/** 生成选项（纯函数）：按稀有度 × 权重抽取，不重复，满足前置条件和次数上限 */
export function rollOffer(rows: readonly RewardRow[], picked: readonly string[], depth: number, r: () => number, n = 3, luck = 0): string[] {
  const count = (id: string) => picked.filter((x) => x === id).length;
  const pool = rows.filter((x) => (x.requires ?? []).every((q) => picked.includes(q)) && !(x.excludes ?? []).some((q) => picked.includes(q)) && count(x.id) < (x.maxPicks ?? 1) && depth >= (x.minDepth ?? 0));
  const out: string[] = [];
  const left = [...pool];
  while (out.length < n && left.length) {
    const ws = left.map((x) => (x.weight ?? 1) * (RARITY_WEIGHT[x.rarity] ?? 1) * (x.rarity === 'common' ? 1 : 1 + luck + depth * 0.05));
    const sum = ws.reduce((s, w) => s + w, 0);
    let v = r() * sum, i = 0;
    for (; i < left.length - 1; i++) { v -= ws[i]!; if (v < 0) break; }
    out.push(left[i]!.id);
    left.splice(i, 1);
  }
  return out;
}

interface UiLike { cards(o: { title?: string; options: { title: string; text?: string; tag?: string; color?: string }[] }): Promise<number>; toast(text: string, s?: number): void }
const uiApi = (): UiLike | null => ((sdk as unknown as Record<string, unknown>).ui as UiLike | undefined) ?? null;

type AbilData = Record<Slot, string | null> & { mods?: AbilityMods; slots?: Record<string, unknown> };
type StatusData = { list?: unknown[]; base?: Partial<Record<StatKey, number>> };

/** 让奖励生效 */
export function applyReward(world: World, player: Entity, row: RewardRow): void {
  switch (row.kind) {
    case 'stat': if (row.stat && (STAT_KEYS as readonly string[]).includes(row.stat)) addBaseStat(player, row.stat as StatKey, row.value ?? 0); break;
    case 'status': if (row.status) applyStatus(world, player, row.status, player); break;
    case 'ability': {
      const ab = player.get<AbilData>('Abilities');
      if (ab && row.slot && row.ability) { ab[row.slot as Slot] = row.ability; if (ab.slots) delete ab.slots[row.slot]; }
      break;
    }
    case 'abilityMod': {
      const ab = player.get<AbilData>('Abilities');
      if (ab && row.slot) {
        ab.mods ??= {};
        const m = (ab.mods[row.slot as Slot] ??= {});
        if (row.status) m.status = row.status;
        if (row.value) m.damageAdd = (m.damageAdd ?? 0) + row.value;
      }
      break;
    }
    case 'heal': heal(player, row.value ?? 0); break;
    case 'gold': events.emit('reward.gold', { amount: row.value ?? 0 }); break;
  }
}

const snapshotOf = (p: Entity) => JSON.stringify({ ab: p.get('Abilities') ?? null, st: p.get<StatusData>('StatusEffects')?.base ?? {} });

defineSystem({
  name: 'Reward.Offer',
  phase: 'logic',
  after: ['Room.Director'],
  update({ world }) {
    const player = world.findAll({ tag: 'player' })[0];
    if (!player) return;
    const st = (player.get<RewardData>('RewardState') ?? player.add(RewardState)) as RewardData;
    // 一局开始：记下初始构筑；一局结束：还原
    for (const _ of events.read('run.begin')) { st.snapshot = snapshotOf(player); st.picked = []; st.picks = 0; st.open = false; st.offer = []; }
    for (const _ of events.read('run.end')) {
      if (st.snapshot) {
        const s = JSON.parse(st.snapshot) as { ab: AbilData | null; st: StatusData['base'] };
        if (s.ab) { const ab = player.get<AbilData>('Abilities'); if (ab) { for (const k of Object.keys(ab)) delete (ab as Record<string, unknown>)[k]; Object.assign(ab, s.ab); } }
        const sd = player.get<StatusData>('StatusEffects');
        if (sd) { sd.base = s.st ?? {}; sd.list = []; }
      }
      st.open = false; st.offer = []; st.snapshot = null;
    }
    for (const ev of events.read<{ source: string; depth: number }>('reward.offer')) {
      const rows = tables.rows<RewardRow>('rewards');
      const r = rng.fork('reward');
      const luck = player.get<{ critChance?: number }>('Stats') ? 0 : 0;
      st.offer = rollOffer(rows, st.picked ?? [], ev.depth ?? 0, () => r.next(), 3, luck);
      st.source = ev.source;
      st.depth = ev.depth;
      st.uiChoice = 0;
      if (!st.offer.length) { events.emit('reward.closed', { id: null }); continue; }
      st.open = true;
      events.emit('reward.shown', { offer: st.offer, source: ev.source });
      const ui = uiApi();
      if (ui) {
        const opts = st.offer.map((id) => { const row = tables.get<RewardRow>('rewards', id)!; return { title: row.name, text: (row.text ?? '') + (ev.source === 'shop' ? '（' + (row.price ?? RARITY_PRICE[row.rarity] ?? 30) + ' 金币）' : ''), tag: row.rarity, color: row.color ?? RARITY_COLOR[row.rarity] }; });
        const offer = st.offer;
        ui.cards({ title: ev.source === 'shop' ? '商店：选一件（按 1 / 2 / 3）' : '选择一个祝福（按 1 / 2 / 3）', options: opts }).then((i) => { if (st.open && st.offer === offer && i >= 0) st.uiChoice = i + 1; }).catch(() => {});
      }
    }
  },
});

defineSystem({
  name: 'Reward.Choose',
  phase: 'logic',
  after: ['Reward.Offer'],
  query: [RewardState],
  update({ world, entities }) {
    for (const p of entities) {
      const st = p.get<RewardData>('RewardState')!;
      if (!st.open || !st.offer?.length) continue;
      const c = p.get(ControlIntent);
      const choice = (c?.choose ?? 0) || (st.uiChoice ?? 0);
      if (choice < 1 || choice > st.offer.length) continue;
      const id = st.offer[choice - 1]!;
      const row = tables.get<RewardRow>('rewards', id);
      if (row) {
        if (st.source === 'shop') {
          const run = p.get<{ gold: number }>('RunState');
          const price = row.price ?? RARITY_PRICE[row.rarity] ?? 30;
          if (run) run.gold = Math.max(0, run.gold - price);
        }
        applyReward(world, p, row);
        st.picked = [...(st.picked ?? []), id];
        st.picks = st.picked.length;
        events.emit('reward.picked', { id, rarity: row.rarity, kind: row.kind, choice, offer: st.offer, depth: st.depth ?? 0 });
        debug.log('选择奖励：' + row.name);
        // 用按键或 Bot 选的：关掉还开着的选择卡片
        try { const ui = uiApi() as (UiLike & { clear?: () => void }) | null; if (!st.uiChoice) ui?.clear?.(); ui?.toast('获得：' + row.name, 1.5); } catch { /* 无头 */ }
      }
      st.open = false;
      st.offer = [];
      st.uiChoice = 0;
      if (c) c.choose = 0;
      events.emit('reward.closed', { id });
    }
  },
});