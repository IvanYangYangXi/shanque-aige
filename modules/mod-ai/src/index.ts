// mod-ai：效用 AI（docs/09 第 4 节）。每次思考给几个候选动作打分，取最高分；结果写进 ControlIntent，
// 移动和出招走和玩家一样的路径（mod-character / mod-ability）。
// 行为 behavior：melee（近战追击）、ranged（远程拉扯：保持 preferredDistance，能打就打）、charger（冲锋：拉开后用 special 冲过去）、
//   summoner（召唤：远离玩家，cast 召唤小怪，近身时用 attack）、elite（近战 + 特殊攻击）、boss（按血量分阶段，阶段越高越频繁用 special / cast）。
// 感知：perception 米内看得到目标（玩家），超出后回到 idle；受到伤害立即发现。
// 移动（追击）：场景烘焙了导航网格时，敌人注册成“只转向”的导航代理（navigation.addAgent steer），移动方向取 Crowd 算出的速度
//   （沿导航路径 + 群体避让，互相不挤成一团）；代理速度太小时用 steerToward（直线被 solid 挡住就沿 findPath 的下一个路点）。
//   没有导航网格时：直线追击 + mod-character 的绕障。真正的移动仍由 mod-character 完成（击退、冲刺、出招减速都保留）。
// state 字段给编辑器的“AI 状态”显示用（运行中在视口里画出来）。
import { defineComponent, defineSystem, navigation, rng, t, debug, type Entity, type World, type Vec3 } from '@aige/sdk';
import { Health, Hitstop, norm2, steerToward, worldPos } from '@aige/mod-combat';
import { ControlIntent } from '@aige/mod-character';
import { abilityRow, timeline } from '@aige/mod-ability';

export const AiBrain = defineComponent('AiBrain', {
  behavior: t.enum(['melee', 'ranged', 'charger', 'summoner', 'elite', 'boss'] as const, 'melee', { label: '行为' }),
  perception: t.number(18, { label: '感知距离（米）', min: 0 }),
  attackRange: t.number(1.8, { label: '攻击距离（米）', min: 0 }),
  preferredDistance: t.number(0, { label: '保持距离（米）', min: 0, description: '远程和召唤类保持这个距离；0 表示贴身' }),
  think: t.number(0.2, { label: '思考间隔（秒）', min: 0.02 }),
  aggression: t.number(1, { label: '攻击欲望', min: 0, max: 3, step: 0.1 }),
  state: t.string('idle', { label: '当前状态（只读）' }),
  target: t.entityRef({ label: '目标（只读）' }),
}, { label: 'AI', category: 'AI', description: '效用 AI：每次思考给“追击、攻击、拉开距离、特殊攻击、召唤、游走”打分，取最高分。运行中编辑器视口里显示状态。' });

type BrainData = { behavior: string; perception: number; attackRange: number; preferredDistance: number; think: number; aggression: number; state: string; target: string | null; next?: number; strafe?: number; wander?: [number, number]; agent?: boolean | null };
type AbilData = { attack?: string | null; special?: string | null; cast?: string | null; slots?: Record<string, { charges: number }>; cur?: unknown };

const ready = (a: AbilData | undefined, slot: 'attack' | 'special' | 'cast') => !!a?.[slot] && (a.slots?.[slot]?.charges ?? 1) > 0 && !a.cur;

/** 找最近的敌对目标（玩家阵营） */
function findTarget(world: World, e: Entity, range: number): { t: Entity; d: number; p: Vec3 } | null {
  const h = e.get(Health)!;
  const p = worldPos(world, e);
  let best: { t: Entity; d: number; p: Vec3 } | null = null;
  for (const o of world.query([Health])) {
    const oh = o.get(Health)!;
    if (oh.dead || oh.team === h.team || oh.team === 'neutral') continue;
    const op = worldPos(world, o);
    const d = Math.hypot(op[0] - p[0], op[2] - p[2]);
    if (d <= range && (!best || d < best.d)) best = { t: o, d, p: op };
  }
  return best;
}

export interface Option { name: string; score: number; move: [number, number]; slot?: 'attack' | 'special' | 'cast' }

/** 打分（纯函数，便于单测）：dist 到目标距离、dir 指向目标的 XZ 单位向量 */
export function scoreOptions(b: Pick<BrainData, 'behavior' | 'attackRange' | 'preferredDistance' | 'aggression'>, dist: number, dir: [number, number], hpFrac: number, can: { attack: boolean; special: boolean; cast: boolean }, strafe: number): Option[] {
  const toward: [number, number] = [dir[0], -dir[1]]; // ControlIntent.move 的 y 是 -Z
  const away: [number, number] = [-dir[0], dir[1]];
  const side: [number, number] = [dir[1] * strafe, dir[0] * strafe];
  const ar = b.attackRange, pd = b.preferredDistance, ag = b.aggression;
  const o: Option[] = [];
  o.push({ name: 'chase', score: dist > ar ? 0.5 + Math.min(1, (dist - ar) / 6) * 0.3 : 0.05, move: toward });
  if (can.attack && dist <= ar && b.behavior !== 'ranged') o.push({ name: 'attack', score: 0.9 * ag, move: [0, 0], slot: 'attack' });
  if (pd > 0) {
    // 太近时后退（远程拉扯）；拉开一点后就边打边退
    if (dist < pd * 0.45) o.push({ name: 'retreat', score: 0.85, move: away });
    else if (dist < pd * 0.7) o.push({ name: 'retreat', score: 0.6, move: away });
    else if (dist <= pd * 1.3) o.push({ name: 'strafe', score: 0.45, move: side });
  }
  switch (b.behavior) {
    case 'ranged':
      if (can.attack && dist <= Math.max(ar, pd * 1.6)) o.push({ name: 'shoot', score: 0.8 * ag, move: [0, 0], slot: 'attack' });
      break;
    case 'charger':
      if (can.special && dist > 3 && dist < 11) o.push({ name: 'charge', score: 0.95 * ag, move: [0, 0], slot: 'special' });
      break;
    case 'summoner':
      if (can.cast) o.push({ name: 'summon', score: 0.92, move: [0, 0], slot: 'cast' });
      break;
    case 'elite':
      if (can.special && dist < 7) o.push({ name: 'special', score: 0.88 * ag, move: [0, 0], slot: 'special' });
      break;
    case 'boss': {
      const phase = hpFrac > 0.66 ? 1 : hpFrac > 0.33 ? 2 : 3;
      if (can.special && dist < 12) o.push({ name: 'special', score: 0.7 + 0.1 * phase, move: [0, 0], slot: 'special' });
      if (can.cast && phase >= 2) o.push({ name: 'cast', score: 0.75 + 0.08 * phase, move: [0, 0], slot: 'cast' });
      break;
    }
  }
  return o.sort((a, b2) => b2.score - a.score);
}

/** 追击的移动方向（ControlIntent.move，y 是 -Z）：导航代理的速度方向 → steerToward → 直线 */
function chaseMove(world: World, e: Entity, b: BrainData, p: Vec3, goal: Vec3): [number, number] {
  let dir: [number, number] | null = null;
  if (navigation.available) {
    try {
      if (b.agent === undefined) {
        const m = e.get<{ speed: number; radius: number }>('CharacterMotor');
        b.agent = navigation.addAgent(e, { steer: true, radius: m?.radius ?? 0.45, speed: m?.speed ?? 3.5, acceleration: 30 });
      }
      if (b.agent) {
        navigation.moveTo(e, goal);
        const st = navigation.agent(e);
        if (st && Math.hypot(st.velocity[0], st.velocity[2]) > 0.05) dir = norm2(st.velocity[0], st.velocity[2]);
      }
    } catch { b.agent = null; }
  }
  // 代理还没有速度（刚开始、刚被同步位置）或者没有导航：用路径 / 直线
  if (!dir) dir = steerToward(world, p, goal, 0.45);
  return [dir[0], -dir[1]];
}

defineSystem({
  name: 'Ai.Think',
  phase: 'logic',
  before: ['Character.Move'],
  after: ['Character.PlayerInput'],
  query: [AiBrain, ControlIntent],
  update({ world, entities, dt }) {
    const r = rng.fork('ai');
    for (const e of entities) {
      const b = e.get<BrainData>('AiBrain')!;
      const c = e.get(ControlIntent)!;
      if (c.driver !== 'ai') continue;
      c.attack = false; c.special = false; c.cast = false; c.dash = false;
      const h = e.get(Health);
      if (h?.dead) { c.move = [0, 0]; if (b.agent) { try { navigation.removeAgent(e); } catch { /* 无导航 */ } b.agent = null; } continue; }
      if ((e.get(Hitstop)?.t ?? 0) > 0) { c.move = [0, 0]; continue; }
      b.next = (b.next ?? r.range(0, b.think)) - dt;
      if (b.next > 0) continue;
      b.next = b.think;
      const found = findTarget(world, e, b.perception);
      if (!found) {
        b.state = 'idle'; b.target = null;
        b.wander ??= [0, 0];
        if (r.chance(0.2)) b.wander = r.chance(0.5) ? [0, 0] : [r.range(-1, 1) * 0.4, r.range(-1, 1) * 0.4];
        c.move = b.wander;
        continue;
      }
      const p = worldPos(world, e);
      const dir = norm2(found.p[0] - p[0], found.p[2] - p[2]);
      c.aim = dir;
      b.target = found.t.id;
      b.strafe ??= r.chance(0.5) ? 1 : -1;
      if (r.chance(0.05)) b.strafe = -b.strafe;
      const ab = e.get<AbilData>('Abilities');
      const opts = scoreOptions(b, found.d, dir, h ? h.current / h.max : 1, { attack: ready(ab, 'attack'), special: ready(ab, 'special'), cast: ready(ab, 'cast') }, b.strafe);
      const best = opts[0]!;
      b.state = best.name;
      c.move = best.name === 'chase' ? chaseMove(world, e, b, p, found.p) : best.move;
      if (best.slot) { c[best.slot] = true; }
    }
  },
});

/** 出招中的敌人：前摇阶段给一个“预警”颜色（玩家能看出要出招） */
defineSystem({
  name: 'Ai.Telegraph',
  phase: 'post-logic',
  query: [AiBrain],
  update({ world, entities }) {
    for (const e of entities) {
      const cur = e.get<{ cur?: { ability: string; t: number; yaw: number } | null }>('Abilities')?.cur;
      if (!cur) continue;
      const row = abilityRow(cur.ability);
      if (!row || cur.t >= timeline(row).windup) continue;
      const p = worldPos(world, e);
      const yaw = (cur.yaw * Math.PI) / 180;
      const reach = row.shape === 'projectile' ? 3 : row.range ?? 2;
      debug.line([p[0], 0.1, p[2]], [p[0] - Math.sin(yaw) * reach, 0.1, p[2] - Math.cos(yaw) * reach], '#ff4d4d', 0);
    }
  },
});