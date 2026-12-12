// mod-combat：受击框、伤害管线、受击反馈、投射物（docs/09 第 4 节）。
// 伤害管线：基础伤害 × 攻击方 Stats.damageMul → 暴击（Stats.critChance / critMult）→ 目标抗性 Health.armor（0～0.9）
//   × 目标 Stats.damageTakenMul → 先扣护盾 Health.shield 再扣生命；无敌（Health.invuln > 0）时完全免疫。
// 受击反馈：顿帧（双方 Hitstop.t，期间移动和技能暂停）、击退（Knockback 速度衰减）、受击闪白（Primitive.color 短暂变白）。
// 事件：combat.hit { target, source, amount, crit, ability, pos }、combat.death { id, name, team, source, pos, tags }。
import { defineComponent, defineSystem, events, t, debug, type Entity, type World, type Vec3 } from '@aige/sdk';
import { clamp, norm2, resolveSolids, worldPos } from './math';

export * from './math';

export const Health = defineComponent('Health', {
  max: t.number(100, { label: '最大生命', min: 1 }),
  current: t.number(100, { label: '当前生命' }),
  armor: t.number(0, { label: '抗性', min: 0, max: 0.9, step: 0.05, description: '受到的伤害减少这个比例' }),
  shield: t.number(0, { label: '护盾', min: 0, description: '先扣护盾再扣生命' }),
  team: t.enum(['player', 'enemy', 'neutral'] as const, 'enemy', { label: '阵营' }),
  invuln: t.number(0, { label: '无敌剩余（秒）', min: 0 }),
  dead: t.bool(false, { label: '已死亡' }),
  destroyOnDeath: t.bool(true, { label: '死亡后移除' }),
}, { label: '生命', category: '战斗', description: '生命、护盾、抗性和阵营。伤害统一走 dealDamage（mod-combat）。' });

export const Hurtbox = defineComponent('Hurtbox', {
  radius: t.number(0.5, { label: '受击半径', min: 0.05 }),
  height: t.number(1.8, { label: '高度', min: 0.1 }),
}, { label: '受击框', category: '战斗', description: '圆柱形受击框（XZ 平面上的圆 + 高度），以实体位置为底面中心。' });

export const Knockback = defineComponent('Knockback', {
  vel: t.vec2([0, 0], { label: '速度（XZ）' }),
  resist: t.number(0, { label: '击退抗性', min: 0, max: 1, step: 0.05 }),
}, { label: '击退', category: '战斗' });

export const Hitstop = defineComponent('Hitstop', {
  t: t.number(0, { label: '剩余（秒）', min: 0 }),
}, { label: '顿帧', category: '战斗', description: '大于 0 时这个实体的移动和技能暂停（受击和命中时的停顿感）' });

export const Projectile = defineComponent('Projectile', {
  dir: t.vec2([0, -1], { label: '方向（XZ）' }),
  speed: t.number(14, { label: '速度', min: 0 }),
  life: t.number(1.5, { label: '剩余寿命（秒）' }),
  radius: t.number(0.3, { label: '半径', min: 0.05 }),
  damage: t.number(10, { label: '伤害' }),
  team: t.enum(['player', 'enemy', 'neutral'] as const, 'enemy', { label: '阵营' }),
  source: t.entityRef({ label: '发射者' }),
  ability: t.string('', { label: '技能 id' }),
  status: t.string('', { label: '附加状态 id' }),
  knockback: t.number(2, { label: '击退' }),
  pierce: t.number(0, { label: '穿透次数', min: 0 }),
}, { label: '投射物', category: '战斗' });

/** 受击闪白：记住原色，计时结束后还原 */
export const HitFlash = defineComponent('HitFlash', {
  t: t.number(0, { label: '剩余（秒）' }),
  base: t.color('#ffffff', { label: '原色' }),
}, { label: '受击闪白', category: '战斗' });

export interface DamageInfo {
  amount: number;
  source?: Entity | null;
  ability?: string;
  /** 额外暴击率（加在攻击方 Stats.critChance 上） */
  crit?: number;
  knockback?: number;
  /** 击退方向的原点（默认取攻击方位置） */
  from?: Vec3;
  hitstop?: number;
  /** 打穿无敌（例如掉出场地） */
  pure?: boolean;
  /** 0～1 的随机数（暴击判定），由调用方用 rng 提供，保证可复现 */
  roll?: number;
}

type StatsLike = { damageMul?: number; damageTakenMul?: number; critChance?: number; critMult?: number };
const statsOf = (e: Entity | null | undefined): StatsLike => (e?.get<StatsLike>('Stats') ?? {});

/** 伤害管线。返回实际扣掉的生命（含护盾吸收）；目标无敌或已死亡时返回 0 */
export function dealDamage(world: World, target: Entity, info: DamageInfo): number {
  const h = target.get(Health);
  if (!h || h.dead) return 0;
  if (h.invuln > 0 && !info.pure) return 0;
  const src = info.source ?? null;
  let amount = info.amount * (statsOf(src).damageMul ?? 1);
  const critChance = (statsOf(src).critChance ?? 0) + (info.crit ?? 0);
  const crit = critChance > 0 && (info.roll ?? 1) < critChance;
  if (crit) amount *= statsOf(src).critMult ?? 2;
  amount *= 1 - clamp(h.armor, 0, 0.9);
  amount *= statsOf(target).damageTakenMul ?? 1;
  amount = Math.max(0, Math.round(amount * 10) / 10);
  if (amount <= 0) return 0;
  let rest = amount;
  if (h.shield > 0) { const a = Math.min(h.shield, rest); h.shield -= a; rest -= a; }
  h.current = Math.max(0, h.current - rest);
  const pos = worldPos(world, target);
  // 击退
  const kb = info.knockback ?? 0;
  if (kb > 0) {
    const from = info.from ?? (src ? worldPos(world, src) : pos);
    const [dx, dz] = norm2(pos[0] - from[0], pos[2] - from[2]);
    const k = target.get(Knockback) ?? target.add(Knockback);
    const f = kb * (1 - (k.resist ?? 0));
    k.vel = [dx * f * 6, dz * f * 6];
  }
  // 顿帧
  const hs = info.hitstop ?? 0.05;
  if (hs > 0) {
    (target.get(Hitstop) ?? target.add(Hitstop)).t = hs;
    if (src?.alive) (src.get(Hitstop) ?? src.add(Hitstop)).t = Math.max(src.get(Hitstop)?.t ?? 0, hs * 0.6);
  }
  // 闪白
  const prim = target.get<{ color: string }>('Primitive');
  if (prim) {
    const f = target.get(HitFlash);
    if (!f) target.add(HitFlash, { t: 0.1, base: prim.color });
    else if (f.t <= 0) { f.base = prim.color; f.t = 0.1; } else f.t = 0.1;
    prim.color = '#ffffff';
  }
  events.emit('combat.hit', { target: target.id, source: src?.id ?? null, amount, crit, ability: info.ability ?? '', pos, team: h.team });
  if (h.current <= 0) {
    h.dead = true;
    events.emit('combat.death', { id: target.id, name: target.name, team: h.team, source: src?.id ?? null, pos, tags: [...target.tags] });
  }
  return amount;
}

/** 治疗（不超过上限） */
export function heal(target: Entity, amount: number): number {
  const h = target.get(Health);
  if (!h || h.dead) return 0;
  const before = h.current;
  h.current = Math.min(h.max, h.current + amount);
  return h.current - before;
}

export interface AreaShape {
  center: Vec3;
  radius: number;
  /** 扇形：朝向（XZ 单位向量）和张角（度）；不写或 ≥ 360 时是整圆 */
  dir?: [number, number];
  angle?: number;
  /** 矩形（线形攻击）：沿 dir 的长度和宽度；有 width 时按矩形判定，radius 当作长度 */
  width?: number;
}

/** 落在区域里的敌对受击框（不含已死亡的），按距离排序 */
export function overlapHurtboxes(world: World, shape: AreaShape, team: string): Entity[] {
  const out: { e: Entity; d: number }[] = [];
  for (const e of world.query([Health, Hurtbox])) {
    const h = e.get(Health)!;
    if (h.dead || h.team === team || h.team === 'neutral') continue;
    const r = e.get(Hurtbox)!.radius;
    const p = worldPos(world, e);
    const dx = p[0] - shape.center[0], dz = p[2] - shape.center[2];
    const d = Math.hypot(dx, dz);
    if (shape.width && shape.dir) {
      const along = dx * shape.dir[0] + dz * shape.dir[1];
      const side = Math.abs(-dx * shape.dir[1] + dz * shape.dir[0]);
      if (along < -r || along > shape.radius + r || side > shape.width / 2 + r) continue;
    } else {
      if (d > shape.radius + r) continue;
      if (shape.dir && shape.angle !== undefined && shape.angle < 360 && d > r) {
        const cos = (dx * shape.dir[0] + dz * shape.dir[1]) / (d || 1);
        const ang = (Math.acos(clamp(cos, -1, 1)) * 180) / Math.PI;
        if (ang > shape.angle / 2 + (Math.atan2(r, d) * 180) / Math.PI) continue;
      }
    }
    out.push({ e, d });
  }
  return out.sort((a, b) => a.d - b.d).map((x) => x.e);
}

/** 发射投射物 */
export function spawnProjectile(world: World, o: { from: Vec3; dir: [number, number]; speed: number; damage: number; team: string; source?: Entity | null; ability?: string; status?: string; radius?: number; life?: number; color?: string; knockback?: number; pierce?: number }): Entity {
  return world.spawn({
    name: 'Projectile',
    tags: ['projectile'],
    components: {
      Transform: { pos: [o.from[0], Math.max(0.6, o.from[1] + 0.8), o.from[2]], rot: [0, 0, 0], scale: [1, 1, 1] },
      Primitive: { shape: 'sphere', size: [(o.radius ?? 0.3) * 2, (o.radius ?? 0.3) * 2, (o.radius ?? 0.3) * 2], color: o.color ?? (o.team === 'player' ? '#7cc7ff' : '#ff7a59'), castShadow: false },
      Projectile: { dir: o.dir, speed: o.speed, life: o.life ?? 1.6, radius: o.radius ?? 0.3, damage: o.damage, team: o.team, source: o.source?.id ?? null, ability: o.ability ?? '', status: o.status ?? '', knockback: o.knockback ?? 1.5, pierce: o.pierce ?? 0 },
    },
  });
}

/** 由别的模块（mod-status）提供“命中时附加状态”的实现：通过事件转交，避免 mod-combat 依赖 mod-status */
export const STATUS_APPLY_EVENT = 'combat.applyStatus';

defineSystem({
  name: 'Combat.Projectiles',
  phase: 'logic',
  query: [Projectile],
  update({ world, entities, dt }) {
    for (const p of entities) {
      const pr = p.get(Projectile)!;
      const tr = p.get<{ pos: Vec3 }>('Transform')!;
      pr.life -= dt;
      if (pr.life <= 0) { p.destroy(); continue; }
      tr.pos = [tr.pos[0] + pr.dir[0] * pr.speed * dt, tr.pos[1], tr.pos[2] + pr.dir[1] * pr.speed * dt];
      const hits = overlapHurtboxes(world, { center: tr.pos, radius: pr.radius }, pr.team);
      for (const h of hits) {
        const src = pr.source ? world.find(pr.source) ?? null : null;
        dealDamage(world, h, { amount: pr.damage, source: src, ability: pr.ability, knockback: pr.knockback, from: [tr.pos[0] - pr.dir[0], tr.pos[1], tr.pos[2] - pr.dir[1]], hitstop: 0.03 });
        if (pr.status) events.emit(STATUS_APPLY_EVENT, { target: h.id, status: pr.status, source: pr.source });
        if (pr.pierce > 0) pr.pierce--; else { p.destroy(); break; }
      }
      // 撞到实心物体（带 solid 标签的盒子）就消失
      for (const s of world.findAll({ tag: 'solid' })) {
        const sp = worldPos(world, s);
        const st = s.get<{ scale: Vec3 }>('Transform');
        const size = s.get<{ size: Vec3 }>('Primitive')?.size ?? [1, 1, 1];
        const hx = (size[0] * (st?.scale?.[0] ?? 1)) / 2, hz = (size[2] * (st?.scale?.[2] ?? 1)) / 2;
        if (Math.abs(tr.pos[0] - sp[0]) < hx && Math.abs(tr.pos[2] - sp[2]) < hz) { if (p.alive) p.destroy(); break; }
      }
    }
  },
});

defineSystem({
  name: 'Combat.Feedback',
  phase: 'logic',
  after: ['Combat.Projectiles'],
  update({ world, dt }) {
    for (const e of world.query([Knockback])) {
      const k = e.get(Knockback)!;
      if (k.vel[0] === 0 && k.vel[1] === 0) continue;
      const tr = e.get<{ pos: Vec3 }>('Transform');
      // 击退也不能把角色推进墙和柱子里
      if (tr) tr.pos = resolveSolids(world, [tr.pos[0] + k.vel[0] * dt, tr.pos[1], tr.pos[2] + k.vel[1] * dt], e.get(Hurtbox)?.radius ?? 0.4);
      const decay = Math.max(0, 1 - 10 * dt);
      k.vel = [k.vel[0] * decay, k.vel[1] * decay];
      if (Math.hypot(k.vel[0], k.vel[1]) < 0.05) k.vel = [0, 0];
    }
    for (const e of world.query([Hitstop])) { const h = e.get(Hitstop)!; if (h.t > 0) h.t = Math.max(0, h.t - dt); }
    for (const e of world.query([HitFlash])) {
      const f = e.get(HitFlash)!;
      if (f.t <= 0) continue;
      f.t -= dt;
      if (f.t <= 0) { const p = e.get<{ color: string }>('Primitive'); if (p) p.color = f.base; }
    }
    for (const e of world.query([Health])) {
      const h = e.get(Health)!;
      if (h.invuln > 0) h.invuln = Math.max(0, h.invuln - dt);
    }
  },
});

/** 死亡的处理放在 post-logic：先让本帧所有系统读到 combat.death 事件 */
defineSystem({
  name: 'Combat.Death',
  phase: 'post-logic',
  query: [Health],
  update({ entities }) {
    for (const e of entities) {
      const h = e.get(Health)!;
      if (h.dead && h.destroyOnDeath && e.alive) e.destroy();
    }
    debug.watch('combat.alive', entities.filter((e) => !e.get(Health)!.dead && e.get(Health)!.team === 'enemy').length);
  },
});