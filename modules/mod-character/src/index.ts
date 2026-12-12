// mod-character：俯视角移动、冲刺（无敌帧）、瞄准（docs/09 第 4 节）。
// 角色（玩家和敌人）统一用 ControlIntent 表达“想做什么”：玩家由 PlayerInput 系统从输入动作填写，
// 敌人由 mod-ai 填写，Bot 由 mod-bot 填写；Character.Move 和技能系统只读 ControlIntent，所以三者走同一条路径。
// 输入动作（settings/input.json）：move（axis2）、attack、special、cast、dash、interact、choose1～3（按钮）；缺少的动作视为没按。
// 碰撞：带 solid 标签的盒子（Primitive box × Transform.scale）做圆-矩形推出；场地边界由 mod-roomgraph 的 RoomBounds 限制。
import { defineComponent, defineSystem, input, physics, tables, t, debug, type Entity, type World, type Vec3 } from '@aige/sdk';
import { Health, Hitstop, Hurtbox, norm2, resolveSolids, worldPos, yawOf } from '@aige/mod-combat';

export const ControlIntent = defineComponent('ControlIntent', {
  move: t.vec2([0, 0], { label: '移动（x 向右，y 向前 -Z）' }),
  aim: t.vec2([0, -1], { label: '瞄准方向（XZ）' }),
  attack: t.bool(false, { label: '攻击' }),
  special: t.bool(false, { label: '特殊攻击' }),
  cast: t.bool(false, { label: '施法' }),
  dash: t.bool(false, { label: '冲刺' }),
  interact: t.bool(false, { label: '交互' }),
  choose: t.number(0, { label: '选择（1～3，0 = 没选）' }),
  driver: t.enum(['input', 'ai', 'bot', 'none'] as const, 'input', { label: '由谁控制' }),
}, { label: '操作意图', category: '角色', description: '这一帧角色想做的事；玩家由输入填写，敌人由 AI 填写，Bot 由 mod-bot 填写' });

export const CharacterMotor = defineComponent('CharacterMotor', {
  speed: t.number(6, { label: '移速（米/秒）', min: 0 }),
  dashSpeed: t.number(20, { label: '冲刺速度', min: 0 }),
  dashTime: t.number(0.16, { label: '冲刺时长（秒）', min: 0.01 }),
  dashCooldown: t.number(0.5, { label: '冲刺冷却（秒）', min: 0 }),
  dashInvuln: t.number(0.22, { label: '冲刺无敌（秒）', min: 0 }),
  dashCharges: t.number(1, { label: '冲刺次数', min: 1 }),
  radius: t.number(0.45, { label: '碰撞半径', min: 0.05 }),
  turnRate: t.number(900, { label: '转身速度（度/秒）', min: 0 }),
  autoAim: t.number(8, { label: '自动瞄准距离（米）', min: 0, description: '瞄准方向自动吸附到前方扇形内最近的敌对目标；0 表示关闭' }),
  followGround: t.bool(true, { label: '贴地', description: '移动时向下射线贴到地面（大场景地形、带 Collider 的地面）；没有碰到地面时保持高度' }),
}, { label: '角色移动', category: '角色', description: '俯视角移动、冲刺（无敌帧）、瞄准' });

/** 运行时状态（不在 Schema 里） */
export interface MotorState { dashLeft?: number; dashCd?: number; charges?: number; dashDir?: [number, number]; moving?: boolean; dashing?: boolean; dashCount?: number; slide?: number }
export type MotorData = ReturnType<typeof motorOf>;
export const motorOf = (e: Entity) => e.get(CharacterMotor) as (NonNullable<ReturnType<Entity['get']>> & { speed: number; dashSpeed: number; dashTime: number; dashCooldown: number; dashInvuln: number; dashCharges: number; radius: number; turnRate: number; autoAim: number; followGround?: boolean } & MotorState) | undefined;

/** 玩家角色的配表行（characters，docs/09 第 5 节） */
export interface CharacterRow { id: string; name?: string; model?: string | null; color?: string; height?: number; hp: number; speed: number; dashSpeed?: number; dashTime?: number; dashCooldown?: number; dashCharges?: number; abilities?: Record<string, string>; armor?: number }

const has = (a: string) => { try { input.held(a); return true; } catch { return false; } };
const held = (a: string) => { try { return input.held(a); } catch { return false; } };
const pressed = (a: string) => { try { return input.pressed(a); } catch { return false; } };

export { resolveSolids } from '@aige/mod-combat';

/** 按 characters 表生成玩家实体（场景里没有带 player 标签的实体时，由 Character.EnsurePlayer 调用） */
export function spawnPlayer(world: World, characterId: string, at: Vec3, yaw = 0): Entity | null {
  const row = tables.get<CharacterRow>('characters', characterId);
  if (!row) { debug.error('characters 表里没有 ' + characterId); return null; }
  const h = row.height ?? 1.8;
  const comps: Record<string, Record<string, unknown>> = {
    Transform: { pos: [at[0], Math.max(at[1], h / 2), at[2]], rot: [0, yaw, 0], scale: [1, 1, 1] },
    Health: { max: row.hp, current: row.hp, team: 'player', armor: row.armor ?? 0, destroyOnDeath: false },
    Abilities: { attack: row.abilities?.attack ?? null, special: row.abilities?.special ?? null, cast: row.abilities?.cast ?? null, dashAttack: row.abilities?.dashAttack ?? null },
    StatusEffects: {},
    Stats: {},
    Hurtbox: { radius: 0.45, height: h },
    CharacterMotor: { speed: row.speed, dashSpeed: row.dashSpeed ?? 20, dashTime: row.dashTime ?? 0.16, dashCooldown: row.dashCooldown ?? 0.5, dashCharges: row.dashCharges ?? 1 },
    ControlIntent: { driver: 'input' },
    PlayerCharacter: { character: characterId },
  };
  if (row.model) comps.Model = { asset: row.model, castShadow: true };
  else comps.Primitive = { shape: 'capsule', size: [0.9, h, 0.9], color: row.color ?? '#4cc9f0', castShadow: true };
  return world.spawn({ name: 'Player', tags: ['player'], components: comps });
}

export const PlayerCharacter = defineComponent('PlayerCharacter', {
  character: t.rowRef('characters', { label: '角色（characters 表）' }),
}, { label: '玩家角色', category: '角色', description: '这个实体由 characters 表生成；改表里的模型和数值后，下一局（或回到 Hub）生效' });

/** 场景里放一个 PlayerStart：运行开始时如果没有玩家，就在这里按 characters 表生成 */
export const PlayerStart = defineComponent('PlayerStart', {
  character: t.rowRef('characters', { label: '角色（characters 表）' }),
}, { label: '玩家出生点', category: '角色', description: '场景里没有带 player 标签的实体时，在这里生成玩家（Hub、野外、直接运行地牢场景时都靠它）' });

defineSystem({
  name: 'Character.EnsurePlayer',
  phase: 'logic',
  query: [PlayerStart],
  update({ world, entities }) {
    if (!entities.length || world.findAll({ tag: 'player' }).length) return;
    const s = entities[0]!;
    const id = s.get(PlayerStart)!.character ?? tables.rows<CharacterRow>('characters')[0]?.id;
    if (id) spawnPlayer(world, id, worldPos(world, s), s.get<{ rot: Vec3 }>('Transform')?.rot?.[1] ?? 0);
  },
});

defineSystem({
  name: 'Character.PlayerInput',
  phase: 'logic',
  after: ['Character.EnsurePlayer'],
  query: [ControlIntent],
  update({ entities }) {
    for (const e of entities) {
      const c = e.get(ControlIntent)!;
      if (c.driver !== 'input') continue;
      const mv = has('move') ? input.axis2('move') : [0, 0];
      c.move = [mv[0], mv[1]];
      c.attack = held('attack');
      c.special = held('special');
      c.cast = pressed('cast');
      c.dash = pressed('dash');
      c.interact = pressed('interact');
      c.choose = pressed('choose1') ? 1 : pressed('choose2') ? 2 : pressed('choose3') ? 3 : 0;
      if (mv[0] !== 0 || mv[1] !== 0) c.aim = norm2(mv[0], -mv[1]);
    }
  },
});

defineSystem({
  name: 'Character.Move',
  phase: 'logic',
  after: ['Character.PlayerInput'],
  query: [CharacterMotor, ControlIntent],
  update({ world, entities, dt }) {
    for (const e of entities) {
      const m = motorOf(e)!;
      const c = e.get(ControlIntent)!;
      const tr = e.get<{ pos: Vec3; rot: Vec3 }>('Transform');
      const h = e.get(Health);
      if (!tr || h?.dead) continue;
      const state = m as MotorState & typeof m;
      // 冲刺次数：每 dashCooldown 秒恢复一次
      state.charges ??= m.dashCharges;
      if (state.charges < m.dashCharges) { state.dashCd = (state.dashCd ?? 0) - dt; if (state.dashCd <= 0) { state.charges++; state.dashCd = state.charges < m.dashCharges ? m.dashCooldown : 0; } }
      if ((e.get(Hitstop)?.t ?? 0) > 0) continue;
      const stats = e.get<{ speedMul?: number }>('Stats');
      state.dashLeft = Math.max(0, (state.dashLeft ?? 0) - dt);
      if (c.dash && !state.dashLeft && state.charges > 0) {
        const [dx, dz] = c.move[0] !== 0 || c.move[1] !== 0 ? norm2(c.move[0], -c.move[1]) : [c.aim[0], c.aim[1]];
        state.dashDir = [dx, dz];
        state.dashLeft = m.dashTime;
        if (state.charges === m.dashCharges) state.dashCd = m.dashCooldown + m.dashTime;
        state.charges--;
        state.dashCount = (state.dashCount ?? 0) + 1;
        if (h) h.invuln = Math.max(h.invuln, m.dashInvuln);
      }
      // 瞄准：自动吸附到前方扇形内最近的敌对目标
      if (m.autoAim > 0 && h) {
        const p = worldPos(world, e);
        let best: [number, number] | null = null, bestD = m.autoAim;
        for (const o of world.query([Health, Hurtbox])) {
          const oh = o.get(Health)!;
          if (oh.dead || oh.team === h.team || oh.team === 'neutral') continue;
          const op = worldPos(world, o);
          const dx = op[0] - p[0], dz = op[2] - p[2], d = Math.hypot(dx, dz);
          if (d > bestD || d < 1e-4) continue;
          if ((dx * c.aim[0] + dz * c.aim[1]) / d < 0.5) continue;
          best = [dx / d, dz / d]; bestD = d;
        }
        if (best) c.aim = best;
      }
      let vx = 0, vz = 0;
      state.dashing = (state.dashLeft ?? 0) > 0;
      if (state.dashing && state.dashDir) { vx = state.dashDir[0] * m.dashSpeed; vz = state.dashDir[1] * m.dashSpeed; }
      else {
        const sp = m.speed * (stats?.speedMul ?? 1);
        const busy = (e.get<{ busy?: number }>('Abilities')?.busy ?? 0) > 0;
        const k = busy ? 0.35 : 1; // 出招时移动变慢
        vx = c.move[0] * sp * k; vz = -c.move[1] * sp * k;
      }
      state.moving = vx !== 0 || vz !== 0;
      if (state.moving) {
        const tryMove = (x: number, z: number) => resolveSolids(world, [tr.pos[0] + x * dt, tr.pos[1], tr.pos[2] + z * dt], m.radius);
        let np = tryMove(vx, vz);
        const want = Math.hypot(vx, vz) * dt;
        // 正面顶住障碍（柱子、柜台）时绕开：依次试着偏转 ±45° / ±80°，优先上次成功的方向
        if (!state.dashing && want > 0 && Math.hypot(np[0] - tr.pos[0], np[2] - tr.pos[2]) < want * 0.35) {
          const side = state.slide ?? 1;
          for (const deg of [45 * side, -45 * side, 80 * side, -80 * side]) {
            const r = (deg * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
            const cand = tryMove(vx * cs - vz * sn, vx * sn + vz * cs);
            if (Math.hypot(cand[0] - tr.pos[0], cand[2] - tr.pos[2]) > want * 0.6) { np = cand; state.slide = Math.sign(deg); break; }
          }
        }
        tr.pos = np;
        // 贴地：从头顶上方向下打射线（地形高度场、带 Collider 的地面），角色中心 = 地面 + 半身高
        if (m.followGround !== false) {
          try {
            const hit = physics.raycast([np[0], np[1] + 4, np[2]], [0, -1, 0], 12, { exclude: [e.id], sensors: false });
            if (hit) tr.pos = [np[0], hit.point[1] + (e.get(Hurtbox)?.height ?? 1.8) / 2, np[2]];
          } catch { /* 没有物理服务：保持高度 */ }
        }
      }
      // 朝向：转向瞄准方向（出招时）或移动方向
      const face = state.dashing && state.dashDir ? state.dashDir : (c.attack || c.special || c.cast || !state.moving) ? c.aim : norm2(vx, vz);
      if (face[0] !== 0 || face[1] !== 0) {
        const target = yawOf(face[0], face[1]);
        let diff = ((target - tr.rot[1] + 540) % 360) - 180;
        const maxTurn = m.turnRate * dt;
        if (Math.abs(diff) > maxTurn) diff = Math.sign(diff) * maxTurn;
        tr.rot = [tr.rot[0], tr.rot[1] + diff, tr.rot[2]];
      }
    }
  },
});