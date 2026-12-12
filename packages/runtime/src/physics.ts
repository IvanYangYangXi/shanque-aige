// Rapier 物理系统（docs/04 第 5 节）。逻辑部分，不依赖 DOM。
import RAPIER from '@dimforge/rapier3d-compat';
import { defineSystem, type MoveResult, type PhysicsApi, type QueryFilter, type RayHit, type SystemDef, type Vec3, type World } from '@aige/core';
import { eulerDegToQuat, quatToEulerDeg } from './math';

let ready: Promise<typeof RAPIER> | null = null;

/** 初始化 Rapier（wasm 只加载一次）。 */
export function initPhysics(): Promise<typeof RAPIER> {
  ready ??= RAPIER.init().then(() => RAPIER);
  return ready;
}

interface Tr { pos: Vec3; rot: Vec3; scale: Vec3 }
interface Rb { type: 'fixed' | 'dynamic' | 'kinematic'; mass: number; linearDamping: number; angularDamping: number; gravityScale: number; lockRotation: boolean }
interface Col { shape: string; size: Vec3; offset: Vec3; friction: number; restitution: number; sensor: boolean }
interface Prim { shape: string; size: Vec3 }
interface Cc { maxSlope: number; stepHeight: number; snapToGround: number; gravity: number; skin: number }

export interface PhysicsOptions {
  gravity?: Vec3;
  onWarn?: (msg: string) => void;
  /** 模型的本地包围盒（Collider.shape=auto 且没有 Primitive 时用它生成盒子） */
  boundsOf?: (id: string) => { center: Vec3; size: Vec3 } | undefined;
}

function colliderDesc(R: typeof RAPIER, col: Col, prim: Prim | undefined, scale: Vec3): RAPIER.ColliderDesc {
  const auto = col.shape === 'auto';
  const shape = auto ? (prim?.shape ?? 'box') : col.shape;
  const size: Vec3 = auto ? (prim?.size ?? [1, 1, 1]) : col.size;
  const sx = Math.abs(size[0] * scale[0]), sy = Math.abs(size[1] * scale[1]), sz = Math.abs(size[2] * scale[2]);
  const r = Math.max(sx, sz) / 2;
  switch (shape) {
    case 'sphere': return R.ColliderDesc.ball(Math.max(sx, sy, sz) / 2);
    case 'cylinder': return R.ColliderDesc.cylinder(sy / 2, r);
    case 'cone': return R.ColliderDesc.cone(sy / 2, r);
    case 'capsule': return R.ColliderDesc.capsule(Math.max(sy / 2 - r, 0.001), r);
    case 'plane': return R.ColliderDesc.cuboid(sx / 2, 0.01, sz / 2);
    default: return R.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2);
  }
}

/**
 * 创建物理系统。带 RigidBody 的实体按类型生成刚体；只有 Collider 的实体视为固定碰撞体。
 * M1 限制：物理实体按根节点处理（父子层级里的物理实体用本地坐标当世界坐标，并给出警告）。
 */
export type PhysicsSystem = SystemDef & {
  rapier: () => RAPIER.World | null;
  /** 物理查询和角色控制器（docs/04 第 5 节），注入到 services.physics */
  api: PhysicsApi;
  /** 碰撞体句柄 → 实体 ID */
  ownerOf: (collider: RAPIER.Collider) => string | null;
};

export function createPhysicsSystem(R: typeof RAPIER, opts: PhysicsOptions = {}): PhysicsSystem {
  let world: RAPIER.World | null = null;
  let ecs: World | null = null;
  const bodies = new Map<string, { body: RAPIER.RigidBody; type: Rb['type']; collider?: RAPIER.Collider }>();
  const owners = new Map<number, string>();
  const controllers = new Map<string, { kcc: RAPIER.KinematicCharacterController; vy: number; cfg: Cc }>();
  const resolve = (idOrName: string): string | null => {
    if (!ecs) return null;
    if (ecs.entities.has(idOrName)) return idOrName;
    for (const r of ecs.entities.values()) if (r.name === idOrName) return r.id;
    return null;
  };
  const predicate = (f?: QueryFilter) => {
    const ex = new Set((f?.exclude ?? []).map((x) => resolve(x) ?? x));
    return ex.size ? (c: RAPIER.Collider) => !ex.has(owners.get(c.handle) ?? '') : undefined;
  };
  const flags = (f?: QueryFilter) => (f?.sensors ? undefined : R.QueryFilterFlags.EXCLUDE_SENSORS);
  const overlap = (shape: RAPIER.Shape, center: Vec3, f?: QueryFilter): string[] => {
    if (!world) return [];
    const out = new Set<string>();
    world.intersectionsWithShape({ x: center[0], y: center[1], z: center[2] }, { x: 0, y: 0, z: 0, w: 1 }, shape, (c) => { const o = owners.get(c.handle); if (o) out.add(o); return true; }, flags(f), undefined, undefined, undefined, predicate(f));
    return [...out];
  };
  const api: PhysicsApi = {
    raycast(origin, dir, maxDistance = 1000, f): RayHit | null {
      if (!world) return null;
      const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      const d = { x: dir[0] / len, y: dir[1] / len, z: dir[2] / len };
      const ray = new R.Ray({ x: origin[0], y: origin[1], z: origin[2] }, d);
      const hit = world.castRayAndGetNormal(ray, maxDistance, true, flags(f), undefined, undefined, undefined, predicate(f));
      if (!hit) return null;
      const t = hit.timeOfImpact;
      return { entity: owners.get(hit.collider.handle) ?? null, distance: t, point: [origin[0] + d.x * t, origin[1] + d.y * t, origin[2] + d.z * t], normal: [hit.normal.x, hit.normal.y, hit.normal.z] };
    },
    overlapSphere: (c, r, f) => overlap(new R.Ball(Math.max(r, 1e-4)), c, f),
    overlapBox: (c, h, f) => overlap(new R.Cuboid(Math.abs(h[0]), Math.abs(h[1]), Math.abs(h[2])), c, f),
    move(entity, delta, dt = 1 / 60): MoveResult {
      const id = resolve(entity);
      const b = id ? bodies.get(id) : undefined;
      const cc = id ? controllers.get(id) : undefined;
      if (!world || !id || !b || !cc || !b.collider) {
        opts.onWarn?.('physics.move：实体 ' + entity + ' 没有 CharacterController + Collider');
        return { grounded: false, moved: [0, 0, 0], hits: [] };
      }
      cc.vy = cc.cfg.gravity > 0 ? cc.vy - cc.cfg.gravity * dt : 0;
      const want = { x: delta[0], y: delta[1] + cc.vy * dt, z: delta[2] };
      cc.kcc.computeColliderMovement(b.collider, want, R.QueryFilterFlags.EXCLUDE_SENSORS);
      const m = cc.kcc.computedMovement();
      const grounded = cc.kcc.computedGrounded();
      if (grounded && cc.vy < 0) cc.vy = 0;
      const hits = new Set<string>();
      for (let i = 0; i < cc.kcc.numComputedCollisions(); i++) { const c = cc.kcc.computedCollision(i); const o = c?.collider ? owners.get(c.collider.handle) : undefined; if (o) hits.add(o); }
      const p = b.body.translation();
      const np = { x: p.x + m.x, y: p.y + m.y, z: p.z + m.z };
      b.body.setTranslation(np, true);
      const tr = ecs?.handle(id)?.get<Tr>('Transform');
      if (tr) tr.pos = [np.x, np.y, np.z];
      return { grounded, moved: [m.x, m.y, m.z], hits: [...hits] };
    },
    jump(entity, speed) {
      const id = resolve(entity);
      const cc = id ? controllers.get(id) : undefined;
      if (!cc) { opts.onWarn?.('physics.jump：实体 ' + entity + ' 没有 CharacterController + Collider'); return false; }
      cc.vy = Number.isFinite(speed) ? speed : 0;
      return true;
    },
    setPosition(entity, pos) {
      const id = resolve(entity);
      if (!id) return;
      const b = bodies.get(id);
      if (b) { b.body.setTranslation({ x: pos[0], y: pos[1], z: pos[2] }, true); if (b.type === 'dynamic') { b.body.setLinvel({ x: 0, y: 0, z: 0 }, true); b.body.setAngvel({ x: 0, y: 0, z: 0 }, true); } }
      const cc = controllers.get(id);
      if (cc) cc.vy = 0;
      const tr = ecs?.handle(id)?.get<Tr>('Transform');
      if (tr) tr.pos = [pos[0], pos[1], pos[2]];
    },
  };
  return Object.assign(defineSystem({
    name: 'aige.physics',
    phase: 'physics',
    init(w: World) {
      ecs = w;
      const g = opts.gravity ?? [0, -9.81, 0];
      world = new R.World({ x: g[0], y: g[1], z: g[2] });
      for (const e of w.query(['Transform'])) {
        const rb = e.get<Rb | undefined>('RigidBody');
        const col = e.get<Col | undefined>('Collider');
        const ccfg = e.get<Cc | undefined>('CharacterController');
        if (!rb && !col && !ccfg) continue;
        if (e.record.parent) opts.onWarn?.('物理实体 ' + e.name + ' 有父实体，M1 按本地坐标处理');
        const tr = e.get<Tr>('Transform');
        const q = eulerDegToQuat(tr.rot);
        // 角色控制器总是运动学刚体，由 physics.move 驱动
        const type: Rb['type'] = ccfg ? 'kinematic' : rb?.type ?? 'fixed';
        const desc = type === 'dynamic' ? R.RigidBodyDesc.dynamic() : type === 'kinematic' ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.fixed();
        desc.setTranslation(tr.pos[0], tr.pos[1], tr.pos[2]).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
        if (rb && !ccfg) {
          desc.setLinearDamping(rb.linearDamping).setAngularDamping(rb.angularDamping).setGravityScale(rb.gravityScale);
          if (rb.lockRotation) desc.lockRotations();
        }
        const body = world.createRigidBody(desc);
        let collider: RAPIER.Collider | undefined;
        const colEff: Col | undefined = col ?? (ccfg ? { shape: 'capsule', size: [0.8, 1.8, 0.8], offset: [0, 0.9, 0], friction: 0, restitution: 0, sensor: false } : undefined);
        if (ccfg && !col) opts.onWarn?.('角色 ' + e.name + ' 有 CharacterController 但没有 Collider，按 0.8×1.8 米胶囊处理');
        if (colEff) {
          const col = colEff;
          let prim = e.get<Prim | undefined>('Primitive');
          const off: Vec3 = [col.offset[0], col.offset[1], col.offset[2]];
          if (col.shape === 'auto' && !prim) {
            const b = opts.boundsOf?.(e.id);
            if (b) {
              prim = { shape: 'box', size: b.size };
              for (let k = 0; k < 3; k++) off[k] = off[k]! + b.center[k]! * tr.scale[k]!;
            } else if (e.has('Model')) opts.onWarn?.('模型 ' + e.name + ' 还没加载完，碰撞体先按 1m 立方体处理');
          }
          const cd = colliderDesc(R, col, prim, tr.scale)
            .setTranslation(off[0], off[1], off[2])
            .setFriction(col.friction).setRestitution(col.restitution).setSensor(col.sensor);
          if (rb && type === 'dynamic') cd.setMass(Math.max(rb.mass, 0.0001));
          collider = world.createCollider(cd, body);
          owners.set(collider.handle, e.id);
        } else if (rb) {
          opts.onWarn?.('实体 ' + e.name + ' 有 RigidBody 但没有 Collider，不会发生碰撞');
        }
        bodies.set(e.id, { body, type, collider });
        if (ccfg && collider) {
          const kcc = world.createCharacterController(ccfg.skin);
          kcc.setUp({ x: 0, y: 1, z: 0 });
          kcc.setMaxSlopeClimbAngle((ccfg.maxSlope * Math.PI) / 180);
          kcc.setMinSlopeSlideAngle((Math.min(89, ccfg.maxSlope + 5) * Math.PI) / 180);
          if (ccfg.stepHeight > 0) kcc.enableAutostep(ccfg.stepHeight, 0.1, false);
          if (ccfg.snapToGround > 0) kcc.enableSnapToGround(ccfg.snapToGround);
          kcc.setApplyImpulsesToDynamicBodies(true);
          controllers.set(e.id, { kcc, vy: 0, cfg: ccfg });
        }
      }
    },
    update({ world: w, dt }) {
      if (!world) return;
      for (const [id, b] of bodies) {
        if (b.type !== 'kinematic') continue;
        const tr = w.handle(id)?.get<Tr>('Transform');
        if (!tr) continue;
        const q = eulerDegToQuat(tr.rot);
        b.body.setNextKinematicTranslation({ x: tr.pos[0], y: tr.pos[1], z: tr.pos[2] });
        b.body.setNextKinematicRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
      }
      world.timestep = dt;
      world.step();
      for (const [id, b] of bodies) {
        if (b.type !== 'dynamic') continue;
        const h = w.handle(id);
        if (!h) continue;
        const tr = h.get<Tr>('Transform');
        const p = b.body.translation(), r = b.body.rotation();
        tr.pos = [p.x, p.y, p.z];
        tr.rot = quatToEulerDeg(r.x, r.y, r.z, r.w);
      }
    },
    dispose() {
      for (const c of controllers.values()) world?.removeCharacterController(c.kcc);
      controllers.clear();
      world?.free();
      world = null;
      ecs = null;
      bodies.clear();
      owners.clear();
    },
  }), { rapier: () => world, api, ownerOf: (c: RAPIER.Collider) => owners.get(c.handle) ?? null });
}