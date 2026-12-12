// mod-bot：肉鸽 Bot 策略和数值指标（docs/09 第 9 节）。
// Bot 用引擎的 Bot 框架（docs/04 第 11.3 节，SDK 的 defineBot；sim_run 的 bot.name = "rogue"）注册，只通过动作层操作：
//   move（axis2）、attack、special、cast、dash、choose1～3（按钮）。编辑器里运行时不启用 Bot。
// 策略：
//   1. 有奖励可选：按规则选（params.rewardRule：greedy 按稀有度和类型打分，random 随机）。
//   2. 不在局内：走向最近的地牢入口（RunGate）。
//   3. 门开着：走向门（params.prefer：按房间类型的偏好顺序，默认 reward > shop > combat > boss）。
//   4. 战斗：目标 = 威胁最大的敌人（Boss > 精英 > 召唤 > 远程 > 近战，越近越优先）；
//      保持安全距离（生命低于 params.lowHp 时拉开到 4～6 米并用施法），否则贴近到攻击距离按攻击；
//      周围 3 米内有 2 个以上敌人时用特殊攻击；敌人出招前摇指向自己、或投射物快要打到时冲刺躲开（params.dodge = false 关闭）。
// 指标（SDK 的 metrics，sim_run 汇总）：
//   rogue.room_seconds（每个房间用时，样本）、rogue.damage_taken（承受伤害，合计）、rogue.damage（造成伤害，by 技能 id → 各技能伤害占比）、
//   rogue.ability_use（by 技能 id）、rogue.reward_pick（by 奖励 id → 奖励选择率）、rogue.reward_offer（by 奖励 id）、rogue.rooms_cleared、
//   rogue.death_depth（死亡层数，样本）、rogue.depth（当前深度）；一局结束时 metrics.finish("win" | "lose", { depth, rooms, seconds })。
import * as sdk from '@aige/sdk';
import { defineSystem, events, tables, type Entity, type Vec3 } from '@aige/sdk';
import { Health, worldPos } from '@aige/mod-combat';
import { RARITY_WEIGHT, type RewardRow } from '@aige/mod-reward';

// ---- 和 Bot 框架约定的最小接口（完整类型见 @aige/sdk 的 BotContext）----
interface BotCtx {
  readonly world: sdk.World; readonly params: Readonly<Record<string, unknown>>; readonly memory: Record<string, unknown>;
  readonly time: { readonly elapsed: number; readonly frame: number }; readonly rng: sdk.Rng;
  self(): Entity | undefined; hold(action: string, value?: boolean | number | [number, number]): void; press(action: string): void; hasAction(a: string): boolean;
  position(): Vec3 | null; moveTo(t: Vec3 | string | Entity, o?: { tolerance?: number }): boolean; moveAway(t: Vec3 | string | Entity): void;
  keepDistance(t: Vec3 | string | Entity, min: number, max: number): 'closer' | 'away' | 'ok'; choose<T>(o: readonly T[], rule?: 'random' | 'first' | ((o: T, i: number) => number)): number;
}
interface BotChoiceReq { kind: string; options: Array<{ title?: string; text?: string; tag?: string } | string> }
type MetricsApi = { count(n: string, v?: number, by?: string | number): void; sum(n: string, v: number, by?: string | number): void; set(n: string, v: number): void; observe(n: string, v: number): void; finish(o: string, d?: unknown): void };
const metricsApi = (): MetricsApi | null => ((sdk as unknown as Record<string, unknown>).metrics as MetricsApi | undefined) ?? null;
const defineBotFn = (sdk as unknown as Record<string, unknown>).defineBot as ((def: { name: string; description?: string; params?: Record<string, { default?: unknown; description?: string }>; think(b: BotCtx): void; choose?(b: BotCtx, r: BotChoiceReq): number }) => unknown) | undefined;

const THREAT: Readonly<Record<string, number>> = Object.freeze({ boss: 4, elite: 2.5, summoner: 2, ranged: 1.5, charger: 1.3, melee: 1 });
const RARITY_RANK: Readonly<Record<string, number>> = Object.freeze({ common: 1, rare: 2, epic: 3, legendary: 4 });
const KIND_BONUS: Readonly<Record<string, number>> = Object.freeze({ ability: 0.6, abilityMod: 0.5, stat: 0.4, status: 0.3, heal: 0.2, gold: 0.1 });

/** 奖励打分（贪心）：稀有度为主，类型加成；低血量时治疗优先 */
export function scoreReward(row: RewardRow | undefined, hpFrac: number): number {
  if (!row) return 0;
  let s = (RARITY_RANK[row.rarity] ?? 1) + (KIND_BONUS[row.kind] ?? 0);
  if (row.kind === 'heal') s += hpFrac < 0.5 ? 3 : -1;
  return s + (RARITY_WEIGHT[row.rarity] ?? 0) * 0.01;
}

export interface Threat { e: Entity; pos: Vec3; d: number; score: number; behavior: string }

/** 列出活着的敌人和威胁分（纯逻辑，供策略和单测使用） */
export function threats(world: sdk.World, me: Vec3): Threat[] {
  const out: Threat[] = [];
  for (const e of world.query(['EnemyTag', 'Health'])) {
    const h = e.get<{ dead: boolean }>('Health')!;
    if (h.dead) continue;
    const p = worldPos(world, e);
    const d = Math.hypot(p[0] - me[0], p[2] - me[2]);
    const behavior = e.get<{ behavior: string }>('AiBrain')?.behavior ?? 'melee';
    out.push({ e, pos: p, d, behavior, score: (THREAT[behavior] ?? 1) / (1 + d * 0.15) });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** 是否需要冲刺躲避：敌人前摇且自己在它的打击范围内，或者敌方投射物 0.35 秒内会打到 */
export function danger(world: sdk.World, me: Vec3): Vec3 | null {
  for (const e of world.query(['EnemyTag', 'Abilities'])) {
    const cur = e.get<{ cur?: { ability: string; t: number; yaw: number } | null }>('Abilities')?.cur;
    if (!cur) continue;
    const row = tables.get<{ range?: number; windup?: number; shape?: string; lunge?: number }>('abilities', cur.ability);
    if (!row || cur.t > (row.windup ?? 0.1)) continue;
    const p = worldPos(world, e);
    const reach = (row.range ?? 2) + (row.lunge ?? 0) + 0.8;
    if (row.shape !== 'projectile' && Math.hypot(p[0] - me[0], p[2] - me[2]) <= reach) return p;
  }
  for (const pr of world.query(['Projectile'])) {
    const d = pr.get<{ team: string; dir: [number, number]; speed: number }>('Projectile')!;
    if (d.team === 'player') continue;
    const p = pr.get<{ pos: Vec3 }>('Transform')!.pos;
    const fx = p[0] + d.dir[0] * d.speed * 0.35, fz = p[2] + d.dir[1] * d.speed * 0.35;
    // 线段到自己的距离
    const vx = fx - p[0], vz = fz - p[2], wx = me[0] - p[0], wz = me[2] - p[2];
    const t = Math.max(0, Math.min(1, (vx * wx + vz * wz) / (vx * vx + vz * vz || 1)));
    if (Math.hypot(p[0] + vx * t - me[0], p[2] + vz * t - me[2]) < 0.9) return p;
  }
  return null;
}

const DOOR_PREF: readonly string[] = Object.freeze(['reward', 'shop', 'combat', 'elite', 'boss']);

defineBotFn?.({
  name: 'rogue',
  description: '肉鸽 Bot：走位、按威胁选目标、冲刺躲避、按规则选奖励（docs/09 第 9 节）',
  params: {
    rewardRule: { default: 'greedy', description: 'greedy（按稀有度和类型打分）或 random' },
    lowHp: { default: 0.35, description: '生命低于这个比例时拉开距离' },
    dodge: { default: true, description: '是否冲刺躲避' },
    prefer: { default: DOOR_PREF.join(','), description: '选门时房间类型的偏好顺序' },
  },
  think(bot) {
    const me = bot.self();
    const pos = bot.position();
    if (!me || !pos) return;
    const w = bot.world;
    const hp = me.get<{ current: number; max: number; dead: boolean }>('Health');
    if (hp?.dead) return;
    const hpFrac = hp ? hp.current / hp.max : 1;
    // 1. 选奖励
    const rs = me.get<{ open: boolean; offer?: string[] }>('RewardState');
    if (rs?.open && rs.offer?.length) {
      const rows = rs.offer.map((id) => tables.get<RewardRow>('rewards', id));
      const i = bot.params.rewardRule === 'random' ? bot.choose(rows, 'random') : bot.choose(rows, (r) => scoreReward(r, hpFrac));
      bot.press('choose' + (i + 1));
      return;
    }
    const run = me.get<{ active: boolean; phase: string; doors?: { id: string; node: number; pos: Vec3 }[]; graph?: { nodes: { type: string }[] } }>('RunState');
    // 2. 不在局内：去入口
    if (!run?.active) {
      const gates = w.query(['RunGate']);
      if (gates.length) bot.moveTo(gates[0]!, { tolerance: 0.3 });
      return;
    }
    // 3. 门开着：选门
    if (run.phase === 'doors' && run.doors?.length) {
      const pref = String(bot.params.prefer ?? DOOR_PREF.join(',')).split(',');
      const rank = (n: number) => (n < 0 ? -1 : pref.indexOf(run.graph?.nodes[n]?.type ?? '') + 0);
      const door = [...run.doors].sort((a, b) => (rank(a.node) < 0 ? 99 : rank(a.node)) - (rank(b.node) < 0 ? 99 : rank(b.node)))[0]!;
      bot.moveTo(door.pos, { tolerance: 0.4 });
      return;
    }
    // 4. 战斗
    const list = threats(w, pos);
    if (!list.length) return;
    const mem = bot.memory as { lastDash?: number };
    const threat = bot.params.dodge === false ? null : danger(w, pos);
    if (threat && bot.time.elapsed - (mem.lastDash ?? -9) > 0.6) {
      const dx = pos[0] - threat[0], dz = pos[2] - threat[2];
      const l = Math.hypot(dx, dz) || 1;
      // 垂直方向侧闪（比直接后退更容易躲开直线攻击）
      bot.hold('move', [(-dz / l + dx / l) * 0.7, -((dx / l + dz / l) * 0.7)]);
      bot.press('dash');
      mem.lastDash = bot.time.elapsed;
      return;
    }
    const target = list[0]!;
    const near = list.filter((x) => x.d < 3).length;
    const low = hpFrac < Number(bot.params.lowHp ?? 0.35);
    if (low && bot.hasAction('cast')) {
      bot.keepDistance(target.e, 4, 6);
      const m2 = bot.memory as { lastCast?: number };
      if (bot.time.elapsed - (m2.lastCast ?? -9) > 0.5) { bot.press('cast'); m2.lastCast = bot.time.elapsed; }
      return;
    }
    if (near >= 2 && bot.hasAction('special')) bot.hold('special');
    if (target.d > 1.7) bot.moveTo(target.e, { tolerance: 1.5 });
    else bot.hold('attack');
    if (target.d < 6 && bot.hasAction('cast') && bot.rng.chance(0.03)) bot.press('cast');
  },
  choose(bot, req) {
    if (req.kind !== 'cards') return bot.choose(req.options, 'random');
    const me = bot.self();
    const hp = me?.get<{ current: number; max: number }>('Health');
    const frac = hp ? hp.current / hp.max : 1;
    if (bot.params.rewardRule === 'random') return bot.choose(req.options, 'random');
    return bot.choose(req.options, (o) => (typeof o === 'string' ? 0 : (RARITY_RANK[o.tag ?? ''] ?? 1) + (frac < 0.5 && /生命|治疗/.test(o.title ?? '') ? 3 : 0)));
  },
});

// ---- 指标 ----
defineSystem({
  name: 'Rogue.Metrics',
  phase: 'post-logic',
  update({ world }) {
    const m = metricsApi();
    const hits = events.read<{ target: string; source: string | null; amount: number; ability: string; team: string }>('combat.hit');
    const used = events.read<{ ability: string; team: string }>('ability.used');
    const cleared = events.read<{ seconds: number }>('room.cleared');
    const picks = events.read<{ id: string; offer: string[] }>('reward.picked');
    const ends = events.read<{ victory: boolean; depth: number; roomsCleared: number }>('run.end');
    const enters = events.read<{ depth: number }>('room.enter');
    if (!m) return;
    for (const h of hits) {
      if (h.team === 'player') m.sum('rogue.damage_taken', h.amount);
      else m.sum('rogue.damage', h.amount, h.ability || 'other');
    }
    for (const u of used) if (u.team === 'player') m.count('rogue.ability_use', 1, u.ability);
    for (const c of cleared) { m.observe('rogue.room_seconds', Math.round(c.seconds * 100) / 100); m.count('rogue.rooms_cleared'); }
    for (const p of picks) { m.count('rogue.reward_pick', 1, p.id); for (const o of p.offer ?? []) m.count('rogue.reward_offer', 1, o); }
    for (const e of enters) m.set('rogue.depth', e.depth);
    const player = world.findAll({ tag: 'player' })[0];
    const h = player?.get(Health);
    if (h) m.set('rogue.hp', h.current);
    for (const e of ends) {
      if (!e.victory) m.observe('rogue.death_depth', e.depth);
      m.finish(e.victory ? 'win' : 'lose', { depth: e.depth, rooms: e.roomsCleared });
    }
  },
});