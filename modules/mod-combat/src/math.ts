// 平面数学（XZ 平面，y 向上）。约定和 docs/04 第 13.2.6 节一致：朝向 yaw 以度为单位，0 指向 -Z。
import { navigation, type Entity, type World, type Vec3 } from '@aige/sdk';

export type V2 = [number, number];

export const len2 = (x: number, z: number) => Math.hypot(x, z);
export const norm2 = (x: number, z: number): V2 => { const l = Math.hypot(x, z); return l > 1e-6 ? [x / l, z / l] : [0, 0]; };
export const yawOf = (x: number, z: number) => (Math.atan2(-x, -z) * 180) / Math.PI;
export const dirOfYaw = (yaw: number): V2 => { const r = (yaw * Math.PI) / 180; return [-Math.sin(r), -Math.cos(r)]; };
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const distXZ = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** 实体的世界坐标（只考虑父链上的平移和绕 Y 旋转，玩法里的房间、刷怪点都满足这个条件） */
export function worldPos(world: World, e: Entity): Vec3 {
  const tr = e.get<{ pos: Vec3 }>('Transform');
  let p: Vec3 = tr ? [tr.pos[0], tr.pos[1], tr.pos[2]] : [0, 0, 0];
  let parentId = e.parent;
  for (let guard = 0; parentId && guard < 16; guard++) {
    const par = world.find(parentId);
    if (!par) break;
    const t = par.get<{ pos: Vec3; rot: Vec3; scale: Vec3 }>('Transform');
    if (t) {
      const r = ((t.rot?.[1] ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const sc = t.scale ?? [1, 1, 1];
      const x = p[0] * sc[0], y = p[1] * sc[1], z = p[2] * sc[2];
      p = [t.pos[0] + x * c + z * s, t.pos[1] + y, t.pos[2] - x * s + z * c];
    }
    parentId = par.parent;
  }
  return p;
}

/** 世界朝向（度，只累加 Y 轴） */
export function worldYaw(world: World, e: Entity): number {
  let yaw = e.get<{ rot: Vec3 }>('Transform')?.rot?.[1] ?? 0;
  let parentId = e.parent;
  for (let guard = 0; parentId && guard < 16; guard++) {
    const par = world.find(parentId);
    if (!par) break;
    yaw += par.get<{ rot: Vec3 }>('Transform')?.rot?.[1] ?? 0;
    parentId = par.parent;
  }
  return yaw;
}

/** 确定性的小随机数发生器（mulberry32）：生成器类的纯函数用（房间图、奖励抽取的单元测试不依赖运行中的世界） */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 字符串 → 32 位哈希（派生子种子） */
export function hashStr(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

/** 按权重抽取；weights 全为 0 时均匀抽取 */
export function weightedPick<T>(items: readonly T[], weight: (t: T) => number, r: () => number): T | undefined {
  if (!items.length) return undefined;
  const ws = items.map((t) => Math.max(0, weight(t)));
  const sum = ws.reduce((a, b) => a + b, 0);
  if (sum <= 0) return items[Math.floor(r() * items.length)];
  let x = r() * sum;
  for (let i = 0; i < items.length; i++) { x -= ws[i]!; if (x < 0) return items[i]; }
  return items[items.length - 1];
}

/** 圆和带 solid 标签的盒子之间的推出（XZ 平面），返回修正后的位置 */
export function resolveSolids(world: World, pos: Vec3, radius: number): Vec3 {
  let p: Vec3 = [pos[0], pos[1], pos[2]];
  for (const s of world.findAll({ tag: 'solid' })) {
    const sp = worldPos(world, s);
    const st = s.get<{ scale: Vec3; rot: Vec3 }>('Transform');
    const size = s.get<{ size: Vec3 }>('Primitive')?.size ?? [1, 1, 1];
    const hx = (size[0] * (st?.scale?.[0] ?? 1)) / 2, hz = (size[2] * (st?.scale?.[2] ?? 1)) / 2;
    const cx = Math.max(sp[0] - hx, Math.min(p[0], sp[0] + hx));
    const cz = Math.max(sp[2] - hz, Math.min(p[2], sp[2] + hz));
    const dx = p[0] - cx, dz = p[2] - cz;
    const d = Math.hypot(dx, dz);
    if (d >= radius) continue;
    if (d > 1e-5) p = [cx + (dx / d) * radius, p[1], cz + (dz / d) * radius];
    else {
      // 圆心在盒子里：从最近的边推出去
      const pen = [p[0] - (sp[0] - hx), sp[0] + hx - p[0], p[2] - (sp[2] - hz), sp[2] + hz - p[2]];
      const i = pen.indexOf(Math.min(...pen));
      p = i === 0 ? [sp[0] - hx - radius, p[1], p[2]] : i === 1 ? [sp[0] + hx + radius, p[1], p[2]] : i === 2 ? [p[0], p[1], sp[2] - hz - radius] : [p[0], p[1], sp[2] + hz + radius];
    }
  }
  return p;
}

/** 线段 a→b（XZ 平面）是否被带 solid 标签的盒子挡住；pad 是盒子向外扩的距离（角色半径） */
export function segmentBlocked(world: World, a: Vec3, b: Vec3, pad = 0): boolean {
  const dx = b[0] - a[0], dz = b[2] - a[2];
  for (const s of world.findAll({ tag: 'solid' })) {
    const sp = worldPos(world, s);
    const st = s.get<{ scale: Vec3 }>('Transform');
    const size = s.get<{ size: Vec3 }>('Primitive')?.size ?? [1, 1, 1];
    const hx = (size[0] * (st?.scale?.[0] ?? 1)) / 2 + pad, hz = (size[2] * (st?.scale?.[2] ?? 1)) / 2 + pad;
    // 粗筛：盒子不在线段的包围范围里
    if (Math.max(a[0], b[0]) < sp[0] - hx || Math.min(a[0], b[0]) > sp[0] + hx || Math.max(a[2], b[2]) < sp[2] - hz || Math.min(a[2], b[2]) > sp[2] + hz) continue;
    // slab 法
    let t0 = 0, t1 = 1;
    const slab = (o: number, d: number, lo: number, hi: number) => {
      if (Math.abs(d) < 1e-9) return o >= lo && o <= hi;
      let u = (lo - o) / d, v = (hi - o) / d;
      if (u > v) { const w = u; u = v; v = w; }
      t0 = Math.max(t0, u); t1 = Math.min(t1, v);
      return t0 <= t1;
    };
    if (slab(a[0], dx, sp[0] - hx, sp[0] + hx) && slab(a[2], dz, sp[2] - hz, sp[2] + hz)) return true;
  }
  return false;
}

/**
 * 从 from 走向 goal 的移动方向（XZ 单位向量）：直线没被挡住时直接走；被挡住且有导航网格时沿 navigation.findPath 的下一个路点走；
 * 都不行时直接朝目标（交给移动系统的绕障）。返回 [dx, dz]。
 */
export function steerToward(world: World, from: Vec3, goal: Vec3, radius = 0.4): V2 {
  const direct = norm2(goal[0] - from[0], goal[2] - from[2]);
  if (!segmentBlocked(world, from, goal, radius)) return direct;
  if (!navigation.available) return direct;
  try {
    const path = navigation.findPath(from, goal);
    if (!path || path.length < 2) return direct;
    for (let i = 1; i < path.length; i++) {
      const q = path[i]!;
      if (Math.hypot(q[0] - from[0], q[2] - from[2]) > 0.35) return norm2(q[0] - from[0], q[2] - from[2]);
    }
  } catch { /* 没有导航网格：直线 */ }
  return direct;
}
