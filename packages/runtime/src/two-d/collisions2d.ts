// 2D 碰撞事件（docs/04 第 15.3 节）：每个固定步物理步进之后，对每个“会动的”碰撞体（dynamic / kinematic / 角色控制器）和每个触发器，
// 查询和它接触（实心外扩一点点：角色控制器和地面之间有 skin 间隙）或重叠（触发器）的碰撞体，和上一步比较，
// 发出 aige.collision2d.enter / exit（脚本事件，events.read 读取）和回调（collisions2d.onEnter / onExit / onStay）。
// 用几何查询而不是 Rapier 的接触事件：角色控制器是运动学刚体（和固定刚体之间默认不产生接触），这样所有组合都一致，无头模拟里也一样。
import type RAPIER from '@dimforge/rapier2d-compat';
import { COLLISION2D_ENTER, COLLISION2D_EXIT, emitCollision2D, hasCollision2DListeners, type Collision2DEvent, type World } from '@aige/core';
import type { BodyRec } from './physics2d';

/** 实心碰撞体外扩的距离（米）：大于角色控制器的 skin（默认 0.02） */
export const CONTACT_MARGIN = 0.04;

export interface TrackerHost {
  world: () => RAPIER.World | null;
  ecs: () => World | null;
  owners: Map<number, string>;
  bodies: Map<string, BodyRec>;
}

interface Pair { a: string; b: string; an: string; bn: string; sensor: boolean }

export function createCollisionTracker(R: typeof RAPIER, h: TrackerHost) {
  let pairs = new Map<string, Pair>();
  const byEntity = new Map<string, Set<string>>();

  function inflated(c: RAPIER.Collider, m: number): RAPIER.Shape {
    const t = c.shape.type;
    if (t === R.ShapeType.Cuboid) { const he = c.halfExtents()!; return new R.Cuboid(he.x + m, he.y + m); }
    if (t === R.ShapeType.Ball) return new R.Ball(c.radius() + m);
    if (t === R.ShapeType.Capsule) return new R.Capsule(c.halfHeight(), c.radius() + m);
    return c.shape;
  }

  function update(w: World): void {
    const world = h.world();
    if (!world) return;
    const now = new Map<string, Pair>();
    const nameOf = (id: string) => w.entities.get(id)?.name ?? '';
    const add = (a: string, b: string, sensor: boolean) => {
      if (a === b) return;
      const [x, y] = a < b ? [a, b] : [b, a];
      const k = x + '|' + y;
      const cur = now.get(k);
      if (cur) { cur.sensor ||= sensor; return; }
      now.set(k, { a: x, b: y, an: nameOf(x), bn: nameOf(y), sensor });
    };
    for (const [id, rec] of h.bodies) {
      const c = rec.collider;
      if (!c) continue;
      const sensor = c.isSensor();
      if (rec.type === 'fixed' && !sensor) continue;
      const pos = c.translation(), rot = c.rotation();
      // 重叠（含触发器）：原形状
      world.intersectionsWithShape(pos, rot, c.shape, (o) => { const oid = h.owners.get(o.handle); if (oid && o.handle !== c.handle) add(id, oid, sensor || o.isSensor()); return true; });
      // 接触（实心之间）：外扩 CONTACT_MARGIN
      if (!sensor) world.intersectionsWithShape(pos, rot, inflated(c, CONTACT_MARGIN), (o) => { const oid = h.owners.get(o.handle); if (oid && o.handle !== c.handle) add(id, oid, false); return true; }, R.QueryFilterFlags.EXCLUDE_SENSORS);
    }
    const frame = w.time.fixedFrame;
    const listen = hasCollision2DListeners();
    const ev = (type: Collision2DEvent['type'], p: Pair): Collision2DEvent => ({ type, a: { id: p.a, name: p.an }, b: { id: p.b, name: p.bn }, sensor: p.sensor, frame });
    for (const [k, p] of now) {
      const old = pairs.get(k);
      if (!old) {
        const e = ev('enter', p);
        w.events.emit(COLLISION2D_ENTER, { a: e.a, b: e.b, sensor: e.sensor, frame }, frame);
        if (listen) emitCollision2D(e);
      } else if (listen) emitCollision2D(ev('stay', p));
    }
    for (const [k, p] of pairs) {
      if (now.has(k)) continue;
      const e = ev('exit', p);
      w.events.emit(COLLISION2D_EXIT, { a: e.a, b: e.b, sensor: e.sensor, frame }, frame);
      if (listen) emitCollision2D(e);
    }
    pairs = now;
    byEntity.clear();
    for (const p of now.values()) {
      (byEntity.get(p.a) ?? byEntity.set(p.a, new Set()).get(p.a)!).add(p.b);
      (byEntity.get(p.b) ?? byEntity.set(p.b, new Set()).get(p.b)!).add(p.a);
    }
  }

  return {
    update,
    contactsOf: (id: string): string[] => [...(byEntity.get(id) ?? [])],
    pairCount: () => pairs.size,
    clear(): void { pairs.clear(); byEntity.clear(); },
  };
}
