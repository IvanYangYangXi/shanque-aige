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
import { Health, norm2, segmentBlocked, steerToward, worldPos } from '@aige/mod-combat';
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

/**
 * 是否需要冲刺躲避，返回躲避方向（XZ 单位向量）或 null：
 *   - 敌人近战前摇、自己在它的打击范围内：朝远离它的方向（径向）冲出范围；
 *   - 敌方投射物 0.45 秒内会打到自己（线段到自己的距离 < 0.9）：垂直于弹道、朝自己所在的一侧冲开。
 */
export function danger(world: sdk.World, me: Vec3): [number, number] | null {
  for (const e of world.query(['EnemyTag', 'Abilities'])) {
    const cur = e.get<{ cur?: { ability: string; t: number; yaw: number } | null }>('Abilities')?.cur;
    if (!cur) continue;
    const row = tables.get<{ range?: number; windup?: number; shape?: string; lunge?: number }>('abilities', cur.ability);
    if (!row || row.shape === 'projectile' || row.shape === 'self' || cur.t > (row.windup ?? 0.1)) continue;
    // 前摇快结束时才躲（太早冲刺会被冲刺冷却卡住）
    if ((row.windup ?? 0.1) - cur.t > 0.3) continue;
    const p = worldPos(world, e);
    const reach = (row.range ?? 2) + (row.lunge ?? 0) + 0.8;
    if (Math.hypot(p[0] - me[0], p[2] - me[2]) <= reach) return norm2(me[0] - p[0], me[2] - p[2]);
  }
  for (const pr of world.query(['Projectile'])) {
    const d = pr.get<{ team: string; dir: [number, number]; speed: number }>('Projectile')!;
    if (d.team === 'player') continue;
    const p = pr.get<{ pos: Vec3 }>('Transform')!.pos;
    const vx = d.dir[0] * d.speed * 0.45, vz = d.dir[1] * d.speed * 0.45, wx = me[0] - p[0], wz = me[2] - p[2];
    const t = Math.max(0, Math.min(1, (vx * wx + vz * wz) / (vx * vx + vz * vz || 1)));
    if (t <= 0) continue; // 已经飞过去了
    if (Math.hypot(p[0] + vx * t - me[0], p[2] + vz * t - me[2]) < 0.9) {
      // 垂直于弹道，朝自己相对弹道所在的一侧
      const side = d.dir[0] * wz - d.dir[1] * wx >= 0 ? 1 : -1;
      return [-d.dir[1] * side, d.dir[0] * side];
    }
  }
  return null;
}

/** 沿视线或导航路径走向目标（被柱子挡住时绕过去）；返回是否已经到达 */
function goTo(bot: BotCtx, pos: Vec3, goal: Vec3, tolerance: number): boolean {
  if (Math.hypot(goal[0] - pos[0], goal[2] - pos[2]) <= tolerance) return true;
  const d = steerToward(bot.world, pos, goal, 0.45);
  bot.hold('move', [d[0], -d[1]]);
  return false;
}

/** 卡住检测：想移动但 1.2 秒内走了不到 0.5 米，就朝侧面脱困 0.6 秒（必要时冲刺） */
function unstuck(bot: BotCtx, pos: Vec3): boolean {
  const m = bot.memory as { sp?: Vec3; st?: number; esc?: number; escDir?: [number, number] };
  const now = bot.time.elapsed;
  if (m.esc !== undefined && now < m.esc) { bot.hold('move', m.escDir!); return true; }
  if (!m.sp || now - (m.st ?? 0) > 1.2) {
    if (m.sp && Math.hypot(pos[0] - m.sp[0], pos[2] - m.sp[2]) < 0.5 && (m.st ?? 0) > 0) {
      const ang = bot.rng.next() * Math.PI * 2;
      m.escDir = [Math.cos(ang), Math.sin(ang)];
      m.esc = now + 0.6;
      m.sp = pos; m.st = now;
      bot.hold('move', m.escDir);
      bot.press('dash');
      return true;
    }
    m.sp = pos; m.st = now;
  }
  return false;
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
      if (!unstuck(bot, pos)) goTo(bot, pos, door.pos, 0.4);
      return;
    }
    // 4. 战斗
    const list = threats(w, pos);
    if (!list.length) { (bot.memory as { st?: number }).st = 0; return; }
    const mem = bot.memory as { lastDash?: number; lastCast?: number };
    const dodge = bot.params.dodge === false ? null : danger(w, pos);
    if (dodge && bot.time.elapsed - (mem.lastDash ?? -9) > 0.5) {
      bot.hold('move', [dodge[0], -dodge[1]]);
      bot.press('dash');
      mem.lastDash = bot.time.elapsed;
      return;
    }
    // 目标：威胁最大、而且看得见（被柱子挡住的排在后面）
    const visible = list.filter((x) => !segmentBlocked(w, pos, x.pos, 0.1));
    const target = visible[0] ?? list[0]!;
    const seen = visible.length > 0 && visible[0] === target;
    const near = list.filter((x) => x.d < 3).length;
    const low = hpFrac < Number(bot.params.lowHp ?? 0.35);
    const castReady = bot.time.elapsed - (mem.lastCast ?? -9) > 0.5;
    if (low && bot.hasAction('cast') && seen) {
      // 低血量：保持 4～6 米放魂弹；卡住时先脱困
      if (!unstuck(bot, pos)) {
        if (target.d < 4) { const a = norm2(pos[0] - target.pos[0], pos[2] - target.pos[2]); bot.hold('move', [a[0], -a[1]]); }
        else if (target.d > 6) goTo(bot, pos, target.pos, 6);
      }
      if (castReady) { bot.press('cast'); mem.lastCast = bot.time.elapsed; }
      return;
    }
    if (near >= 2 && bot.hasAction('special')) bot.hold('special');
    const reach = target.behavior === 'boss' ? 2.4 : 1.7;
    if (target.d > reach || !seen) { if (!unstuck(bot, pos)) goTo(bot, pos, target.pos, reach * 0.9); }
    else { (bot.memory as { st?: number }).st = 0; bot.hold('attack'); }
    if (seen && target.d < 9 && target.d > 3 && bot.hasAction('cast') && castReady && bot.rng.chance(0.08)) { bot.press('cast'); mem.lastCast = bot.time.elapsed; }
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
    const enters = events.read<{ depth: number; type: string }>('room.enter');
    if (!m) return;
    for (const h of hits) {
      if (h.team === 'player') { m.sum('rogue.damage_taken', h.amount); m.sum('rogue.hurt_by', h.amount, h.ability || 'other'); }
      else m.sum('rogue.damage', h.amount, h.ability || 'other');
    }
    for (const u of used) if (u.team === 'player') m.count('rogue.ability_use', 1, u.ability);
    for (const c of cleared) { m.observe('rogue.room_seconds', Math.round(c.seconds * 100) / 100); m.count('rogue.rooms_cleared'); }
    for (const p of picks) { m.count('rogue.reward_pick', 1, p.id); for (const o of p.offer ?? []) m.count('rogue.reward_offer', 1, o); }
    const player = world.findAll({ tag: 'player' })[0];
    const h = player?.get(Health);
    for (const e of enters) { m.set('rogue.depth', e.depth); if (e.type === 'boss' && h) m.observe('rogue.boss_enter_hp', Math.round((h.current / h.max) * 100) / 100); }
    if (h) m.set('rogue.hp', h.current);
    // 诊断（超时局看最后的状态）：存活敌人数、玩家和最近敌人的位置
    if (player) {
      const me = worldPos(world, player);
      const list = threats(world, me);
      m.set('rogue.dbg_alive', list.length);
      m.set('rogue.dbg_px', Math.round(me[0] * 10) / 10); m.set('rogue.dbg_pz', Math.round(me[2] * 10) / 10);
      if (list[0]) { m.set('rogue.dbg_ex', Math.round(list[0].pos[0] * 10) / 10); m.set('rogue.dbg_ez', Math.round(list[0].pos[2] * 10) / 10); m.set('rogue.dbg_ehp', list[0].e.get(Health)!.current); }
    }
    for (const e of ends) {
      if (!e.victory) {
        m.observe('rogue.death_depth', e.depth);
        for (const b of world.query(['EnemyTag', 'Health'])) {
          const bh = b.get(Health)!;
          if (b.get<{ behavior: string }>('AiBrain')?.behavior === 'boss') m.observe('rogue.boss_hp_left', Math.round((bh.current / bh.max) * 100) / 100);
        }
      }
      m.finish(e.victory ? 'win' : 'lose', { depth: e.depth, rooms: e.roomsCleared });
    }
  },
});