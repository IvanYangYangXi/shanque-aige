// mod-meta：局外货币和成长、存档（docs/09 第 4 节）。
// 配表 meta_upgrades：id、name、text、cost（第 n 级的价格 = cost × n）、stat（Stats 的属性名）、value（每级加成）、max（等级上限）。
// 存档：SDK 的 save（Web 存 IndexedDB），键 meta：{ currency, levels: { 升级 id: 等级 }, runs, wins, bestDepth }。
// 局外货币：一局结束（run.end）时得到 本局金币 + 清掉的房间数 × roomBonus（通关再 × winMul）。
// Hub 里放 MetaShrine：玩家站在旁边按交互键（interact）买下一级；买完立刻生效并存档。
import * as sdk from '@aige/sdk';
import { defineComponent, defineSystem, events, tables, t, debug, type Entity } from '@aige/sdk';
import { worldPos } from '@aige/mod-combat';
import { addBaseStat, STAT_KEYS, type StatKey } from '@aige/mod-status';
import { ControlIntent } from '@aige/mod-character';

export interface MetaUpgradeRow { id: string; name: string; text?: string; cost: number; stat: string; value: number; max: number }
export interface MetaSave { currency: number; levels: Record<string, number>; runs: number; wins: number; bestDepth: number }

export const MetaProgress = defineComponent('MetaProgress', {
  currency: t.number(0, { label: '局外货币' }),
  runs: t.number(0, { label: '总局数' }),
  wins: t.number(0, { label: '通关次数' }),
  bestDepth: t.number(0, { label: '最深层数' }),
  roomBonus: t.number(5, { label: '每个房间的货币', min: 0 }),
  winMul: t.number(1.5, { label: '通关倍率', min: 1 }),
  saveKey: t.string('meta', { label: '存档键' }),
}, { label: '局外成长', category: '成长', description: 'levels（各项升级的等级）是运行时数据；读写存档 save（键 saveKey）' });

export const MetaShrine = defineComponent('MetaShrine', {
  upgrade: t.rowRef('meta_upgrades', { label: '升级（meta_upgrades 表）' }),
  radius: t.number(2, { label: '交互半径', min: 0.2 }),
}, { label: '成长祭坛', category: '成长', description: 'Hub 里的升级点：玩家站在旁边按交互键购买下一级' });

type MetaData = { currency: number; runs: number; wins: number; bestDepth: number; roomBonus: number; winMul: number; saveKey: string; levels?: Record<string, number>; loaded?: boolean; loading?: boolean; applied?: Record<string, number> };
interface SaveLike { get<T>(k: string): Promise<T | undefined>; set(k: string, v: unknown): Promise<void> }
const saveApi = (): SaveLike | null => ((sdk as unknown as Record<string, unknown>).save as SaveLike | undefined) ?? null;

/** 第 level+1 级的价格 */
export const priceOf = (row: MetaUpgradeRow, level: number) => Math.round(row.cost * (level + 1));

function persist(m: MetaData): void {
  const s: MetaSave = { currency: m.currency, levels: { ...(m.levels ?? {}) }, runs: m.runs, wins: m.wins, bestDepth: m.bestDepth };
  void saveApi()?.set(m.saveKey || 'meta', s).catch(() => {});
}

/** 把等级换成属性加成（只补差额：已经加过的不重复加） */
function applyLevels(p: Entity, m: MetaData): void {
  m.applied ??= {};
  for (const [id, lv] of Object.entries(m.levels ?? {})) {
    const row = tables.get<MetaUpgradeRow>('meta_upgrades', id);
    const done = m.applied[id] ?? 0;
    if (!row || lv <= done || !(STAT_KEYS as readonly string[]).includes(row.stat)) continue;
    addBaseStat(p, row.stat as StatKey, row.value * (lv - done));
    m.applied[id] = lv;
  }
}

/** 购买下一级；钱不够或满级时返回 false */
export function buyUpgrade(p: Entity, id: string): boolean {
  const m = p.get<MetaData>('MetaProgress');
  const row = tables.get<MetaUpgradeRow>('meta_upgrades', id);
  if (!m || !row) return false;
  const lv = m.levels?.[id] ?? 0;
  const price = priceOf(row, lv);
  if (lv >= row.max || m.currency < price) return false;
  m.currency -= price;
  m.levels = { ...(m.levels ?? {}), [id]: lv + 1 };
  applyLevels(p, m);
  persist(m);
  events.emit('meta.upgraded', { id, level: lv + 1, price });
  debug.log('局外升级：' + row.name + ' → ' + (lv + 1) + ' 级');
  return true;
}

defineSystem({
  name: 'Meta.Progress',
  phase: 'logic',
  after: ['Reward.Choose'],
  update({ world }) {
    const p = world.findAll({ tag: 'player' })[0];
    if (!p) return;
    const m = (p.get<MetaData>('MetaProgress') ?? p.add(MetaProgress)) as MetaData;
    // 读存档（异步）：读完之前也能玩，读完后补上加成
    if (!m.loaded && !m.loading) {
      m.loading = true;
      const api = saveApi();
      if (!api) { m.loaded = true; m.levels ??= {}; }
      else api.get<MetaSave>(m.saveKey || 'meta').then((s) => {
        if (s) { m.currency = s.currency ?? 0; m.levels = s.levels ?? {}; m.runs = s.runs ?? 0; m.wins = s.wins ?? 0; m.bestDepth = s.bestDepth ?? 0; }
        m.levels ??= {};
        m.loaded = true;
      }).catch(() => { m.levels ??= {}; m.loaded = true; });
    }
    if (m.loaded) applyLevels(p, m);
    for (const ev of events.read<{ victory: boolean; depth: number; gold: number; roomsCleared: number }>('run.end')) {
      const earned = Math.round((ev.gold + ev.roomsCleared * m.roomBonus) * (ev.victory ? m.winMul : 1));
      m.currency += earned;
      m.runs++;
      if (ev.victory) m.wins++;
      m.bestDepth = Math.max(m.bestDepth, ev.depth);
      persist(m);
      events.emit('meta.earned', { amount: earned, total: m.currency });
      try { (sdk as unknown as { ui?: { toast(t: string, s?: number): void } }).ui?.toast((ev.victory ? '通关！' : '倒下了…') + '获得 ' + earned + ' 魂晶（共 ' + m.currency + '）', 3); } catch { /* 无头 */ }
    }
    // 祭坛：站在旁边按交互键
    const c = p.get(ControlIntent);
    if (!c?.interact) return;
    const pp = worldPos(world, p);
    for (const s of world.query([MetaShrine])) {
      const d = s.get(MetaShrine)!;
      const sp = worldPos(world, s);
      if (!d.upgrade || Math.hypot(pp[0] - sp[0], pp[2] - sp[2]) > d.radius) continue;
      if (!buyUpgrade(p, d.upgrade)) {
        const row = tables.get<MetaUpgradeRow>('meta_upgrades', d.upgrade);
        try { (sdk as unknown as { ui?: { toast(t: string, s?: number): void } }).ui?.toast(row ? row.name + '：' + ((m.levels?.[row.id] ?? 0) >= row.max ? '已满级' : '需要 ' + priceOf(row, m.levels?.[row.id] ?? 0) + ' 魂晶') : '没有这个升级', 2); } catch { /* 无头 */ }
      }
      break;
    }
  },
});
