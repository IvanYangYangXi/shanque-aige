// 塔防模板的项目脚本：开局、波次、漏怪、胜负、HUD（docs/09 第 11 节）。
// 玩法能力来自 project.json 引用的模块：
//   mod-build（放置网格、建造光标、敌人沿网格路径前进）、mod-economy（金币）、mod-turret（索敌、开火）——塔防新增；
//   mod-encounter（按 enemies 表生成敌人、击杀掉落金币）、mod-combat（伤害）、mod-status（减速、灼烧）、
//   mod-character（移动）、mod-ai（敌人的 AI 状态）、mod-bot（威胁排序，scripts/bot.ts 用）——复用，没有改动。
// 波次：waves 表每行一波，groups 里每组 { enemy, count, interval, delay } 从这一波开始后第 delay 秒起每 interval 秒出一个。
// 可以直接改这个文件，保存后运行中的游戏会热重载。
import { defineComponent, defineSystem, events, input, metrics, rng, t, tables, ui, type Entity, type Vec3, type World } from '@aige/sdk';
import { dealDamage, Health, worldPos } from '@aige/mod-combat';
import { spawnEnemy, EnemyTag } from '@aige/mod-encounter';
import { balance, earn, walletOf } from '@aige/mod-economy';
import { buildingAt, gridOf, PathAgent, selectSlot, upgradeRowOf } from '@aige/mod-build';

export interface EconomyRow { id: string; startGold: number; lives: number; sellRefund?: number; firstPrep?: number; wavePrep?: number; earlyBonus?: number; income?: number; bountyScale?: number }
export interface WaveGroup { enemy: string; count: number; interval?: number; delay?: number }
export interface WaveRow { id: string; name?: string; groups: WaveGroup[]; bonus?: number; prep?: number }
export interface TurretRowLite { id: string; name?: string; cost: number }

export const TdGame = defineComponent('TdGame', {
  economy: t.rowRef('economy', { label: '经济（economy 表）' }),
  phase: t.enum(['setup', 'prep', 'wave', 'won', 'lost'] as const, 'setup', { label: '阶段（只读）' }),
  wave: t.number(0, { label: '当前波次（只读，从 1 开始）' }),
  waves: t.number(0, { label: '总波数（只读）' }),
  timer: t.number(0, { label: '准备倒计时（只读）' }),
  pending: t.number(0, { label: '这一波还没出的敌人（只读）' }),
  alive: t.number(0, { label: '场上敌人（只读）' }),
  kills: t.number(0, { label: '击杀（只读）' }),
  leaked: t.number(0, { label: '漏怪（只读）' }),
}, { label: '塔防对局', category: '塔防', description: '对局状态：准备 → 波次 → … → 胜利 / 失败' });

type GameData = { economy: string | null; phase: string; wave: number; waves: number; timer: number; pending: number; alive: number; kills: number; leaked: number; clock?: number; queue?: { at: number; enemy: string }[] };

const waveRows = () => tables.rows<WaveRow>('waves');
const econ = (d: GameData) => tables.get<EconomyRow>('economy', d.economy ?? 'default') ?? tables.rows<EconomyRow>('economy')[0];
const pressed = (a: string) => { try { return input.pressed(a); } catch { return false; } };

export function gameOf(world: World): Entity | undefined { return world.query([TdGame])[0]; }
export const baseOf = (world: World): Entity | undefined => world.findAll({ tag: 'base' })[0];
const spawnPos = (world: World): Vec3 => { const s = world.findAll({ tag: 'spawn' })[0]; return s ? worldPos(world, s) : [0, 0, 0]; };

function startWave(world: World, game: Entity, d: GameData): void {
  const row = waveRows()[d.wave];
  if (!row) return;
  d.wave++;
  const q: { at: number; enemy: string }[] = [];
  for (const g of row.groups) for (let i = 0; i < g.count; i++) q.push({ at: (g.delay ?? 0) + i * (g.interval ?? 1), enemy: g.enemy });
  d.queue = q.sort((a, b) => a.at - b.at);
  d.clock = 0;
  d.phase = 'wave';
  d.pending = q.length;
  events.emit('td.wave_start', { wave: d.wave, enemies: q.length });
  metrics.set('td.wave', d.wave);
  ui.toast((row.name ?? '第 ' + d.wave + ' 波') + ' 来了', 2);
}

function finish(d: GameData, outcome: 'won' | 'lost', world: World): void {
  if (d.phase === 'won' || d.phase === 'lost') return;
  d.phase = outcome;
  const lives = baseOf(world)?.get(Health)?.current ?? 0;
  metrics.observe('td.final_wave', d.wave);
  metrics.set('td.lives_left', lives);
  metrics.finish(outcome === 'won' ? 'win' : 'lose', { wave: d.wave, lives, gold: balance(world), towers: world.query(['Building']).length });
  events.emit('td.end', { victory: outcome === 'won', wave: d.wave, lives });
}

defineSystem({
  name: 'Td.Setup',
  phase: 'logic',
  before: ['Economy.Run'],
  query: [TdGame],
  update({ world, entities }) {
    for (const game of entities) {
      const d = game.get<GameData>('TdGame')!;
      if (d.phase && d.phase !== 'setup') continue;
      const e = econ(d);
      const w = walletOf(world)?.get<{ gold: number; income: number; rewardScale: number }>('Wallet');
      if (w && e) { w.gold = e.startGold; w.income = e.income ?? 0; w.rewardScale = e.bountyScale ?? 1; }
      const h = baseOf(world)?.get(Health);
      if (h && e) { h.max = e.lives; h.current = e.lives; h.dead = false; }
      for (const b of world.query(['Builder'])) { const bd = b.get<{ refund: number }>('Builder'); if (bd && e?.sellRefund !== undefined) bd.refund = e.sellRefund; }
      d.waves = waveRows().length;
      d.wave = 0;
      d.timer = e?.firstPrep ?? 10;
      d.phase = 'prep';
    }
  },
});

defineSystem({
  name: 'Td.Waves',
  phase: 'logic',
  after: ['Td.Setup'],
  query: [TdGame],
  update({ world, entities, dt }) {
    const game = entities[0];
    if (!game) return;
    const d = game.get<GameData>('TdGame')!;
    d.alive = world.query([EnemyTag, Health]).filter((e) => e.get(EnemyTag)!.anchor === game.id && !e.get(Health)!.dead).length;
    if (d.phase === 'prep') {
      d.timer -= dt;
      if (pressed('nextWave') && d.timer > 0) { const bonus = Math.floor(d.timer) * (econ(d)?.earlyBonus ?? 0); if (bonus > 0) earn(world, bonus, 'early'); d.timer = 0; }
      if (d.timer <= 0) startWave(world, game, d);
      return;
    }
    if (d.phase !== 'wave') return;
    d.clock = (d.clock ?? 0) + dt;
    const q = d.queue ?? [];
    const jitter = rng.fork('td.spawn');
    while (q.length && q[0]!.at <= d.clock) {
      const next = q.shift()!;
      const p = spawnPos(world);
      const e = spawnEnemy(world, next.enemy, [p[0] + jitter.range(-0.4, 0.4), 0, p[2] + jitter.range(-0.4, 0.4)], game.id);
      if (e) e.add(PathAgent, { leak: tables.get<{ leak?: number }>('enemies', next.enemy)?.leak ?? 1 });
    }
    d.pending = q.length;
    if (!q.length && d.alive === 0) {
      const row = waveRows()[d.wave - 1];
      if (row?.bonus) earn(world, row.bonus, 'wave');
      events.emit('td.wave_cleared', { wave: d.wave });
      metrics.count('td.waves_cleared');
      if (d.wave >= d.waves) { finish(d, 'won', world); return; }
      d.phase = 'prep';
      d.timer = waveRows()[d.wave]?.prep ?? econ(d)?.wavePrep ?? 8;
    }
  },
});

/** 漏怪扣生命（基地的 Health 就是生命），生命归零失败；击杀计数 */
defineSystem({
  name: 'Td.Leaks',
  phase: 'logic',
  after: ['Build.PathFollow'],
  query: [TdGame],
  update({ world, entities }) {
    const game = entities[0];
    const arrived = events.read<{ id: string; name: string; leak: number }>('path.arrived');
    const deaths = events.read<{ team: string; name: string }>('combat.death');
    if (!game) return;
    const d = game.get<GameData>('TdGame')!;
    const base = baseOf(world);
    for (const a of arrived) {
      d.leaked++;
      metrics.sum('td.leaked', a.leak, a.name);
      metrics.sum('td.wave_leaked', 1, 'w' + d.wave); // 按波次的漏怪个数（数值平衡用，tools/td-balance.mjs）
      if (base) dealDamage(world, base, { amount: a.leak, pure: true, hitstop: 0, ability: 'leak' });
    }
    for (const ev of deaths) if (ev.team === 'enemy') { d.kills++; metrics.count('td.kills', 1, ev.name); metrics.count('td.wave_kills', 1, 'w' + d.wave); }
    const h = base?.get(Health);
    if (h && (h.dead || h.current <= 0) && d.phase !== 'won') finish(d, 'lost', world);
  },
});

const PHASE_TEXT: Readonly<Record<string, string>> = Object.freeze({ setup: '准备中', prep: '准备', wave: '进攻中', won: '胜利！', lost: '失败' });

/** 点击事件的数据（ui/hud.ui.json 的动作栏 build 被点击、或按下格子的快捷键 1～4） */
interface UiClick { screen: string; id: string; index?: number }

// HUD 的样子在 ui/hud.ui.json（编辑器“界面”模式或 ui_edit 修改）；这里只设置变量、读点击事件
defineSystem({
  name: 'Td.Hud',
  phase: 'post-logic',
  update({ world }) {
    const game = gameOf(world);
    if (!game) return;
    const d = game.get<GameData>('TdGame')!;
    const base = baseOf(world);
    const h = base?.get(Health);
    // 跟随实体的血条（HudBar）跟着生命走
    for (const e of world.query(['HudBar', 'Health'])) {
      const hb = e.get<{ value: number; max: number }>('HudBar')!, hh = e.get(Health)!;
      hb.value = Math.max(0, Math.round(hh.current)); hb.max = hh.max;
    }
    const hud = ui.screen('hud');
    const gold = Math.floor(balance(world));
    const phase = PHASE_TEXT[d.phase] ?? d.phase;
    const extra = d.phase === 'prep' ? '  下一波 ' + Math.max(0, Math.ceil(d.timer)) + ' 秒（N 提前）' : d.phase === 'wave' ? '  剩余 ' + (d.pending + d.alive) : '';
    hud.set({ gold, lives: h ? Math.ceil(h.current) + ' / ' + h.max : '-', wave: d.wave, waves: d.waves, phase: phase + extra });
    // 建造栏
    const builder = world.query(['Builder'])[0];
    const bd = builder?.get<{ slots: string; table: string; upgradeTable: string; upgradeKey: string; cell: [number, number]; status: string; selected: number }>('Builder');
    const clicks = events.read<UiClick>('aige.ui.click');
    if (bd && builder) {
      for (const c of clicks) if (c.screen === 'hud' && c.id === 'build' && c.index !== undefined) selectSlot(builder, c.index);
      const ids = bd.slots.split(',').map((x) => x.trim()).filter(Boolean);
      // 建造栏：▶ 是鼠标左键要建的塔；点按钮选择
      hud.set('build', ids.map((id, i) => { const r = tables.get<TurretRowLite>(bd.table, id); return { key: String(i + 1), label: (i === bd.selected ? '▶' : '') + (r?.name ?? id) + ' ' + (r?.cost ?? 0), disabled: !r || gold < r.cost }; }));
      const grid = gridOf(world, null);
      const here = grid ? buildingAt(world, grid, bd.cell[0], bd.cell[1]) : undefined;
      let tip = '';
      if (here) {
        const b = here.get<{ def: string; level: number; invested: number }>('Building')!;
        const next = upgradeRowOf(bd.upgradeTable, bd.upgradeKey, b.def, b.level);
        tip = (tables.get<TurretRowLite>(bd.table, b.def)?.name ?? b.def) + ' Lv' + b.level + (next ? '   左键 / U 升级 ' + next.cost : '   已满级') + '   X 出售';
      } else tip = bd.status === 'ok' ? '左键建造' + (tables.get<TurretRowLite>(bd.table, ids[bd.selected] ?? '')?.name ?? '') + '，或按 1～4 在这里建造' : bd.status === 'not-buildable' ? '这里不能建造' : bd.status === 'blocks-path' ? '会堵死路线' : '';
      hud.set('tip', tip);
    }
    const ended = d.phase === 'won' || d.phase === 'lost';
    hud.set({ ended, endText: d.phase === 'won' ? '胜利！守住了全部 ' + d.waves + ' 波' : ended ? '失败：第 ' + d.wave + ' 波' : '', endColor: d.phase === 'won' ? '#3ddc97' : '#ff4d6d' });
  },
});