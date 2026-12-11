// Rapier 物理系统（docs/04 第 5 节）。逻辑部分，不依赖 DOM。
import RAPIER from '@dimforge/rapier3d-compat';
import { defineSystem, type SystemDef, type Vec3, type World } from '@aige/core';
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
export function createPhysicsSystem(R: typeof RAPIER, opts: PhysicsOptions = {}): SystemDef & { rapier: () => RAPIER.World | null } {
  let world: RAPIER.World | null = null;
  const bodies = new Map<string, { body: RAPIER.RigidBody; type: Rb['type'] }>();
  return Object.assign(defineSystem({
    name: 'aige.physics',
    phase: 'physics',
    init(w: World) {
      const g = opts.gravity ?? [0, -9.81, 0];
      world = new R.World({ x: g[0], y: g[1], z: g[2] });
      for (const e of w.query(['Transform'])) {
        const rb = e.get<Rb | undefined>('RigidBody');
        const col = e.get<Col | undefined>('Collider');
        if (!rb && !col) continue;
        if (e.record.parent) opts.onWarn?.('物理实体 ' + e.name + ' 有父实体，M1 按本地坐标处理');
        const tr = e.get<Tr>('Transform');
        const q = eulerDegToQuat(tr.rot);
        const type = rb?.type ?? 'fixed';
        const desc = type === 'dynamic' ? R.RigidBodyDesc.dynamic() : type === 'kinematic' ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.fixed();
        desc.setTranslation(tr.pos[0], tr.pos[1], tr.pos[2]).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
        if (rb) {
          desc.setLinearDamping(rb.linearDamping).setAngularDamping(rb.angularDamping).setGravityScale(rb.gravityScale);
          if (rb.lockRotation) desc.lockRotations();
        }
        const body = world.createRigidBody(desc);
        if (col) {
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
          if (rb && rb.type === 'dynamic') cd.setMass(Math.max(rb.mass, 0.0001));
          world.createCollider(cd, body);
        } else if (rb) {
          opts.onWarn?.('实体 ' + e.name + ' 有 RigidBody 但没有 Collider，不会发生碰撞');
        }
        bodies.set(e.id, { body, type });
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
      world?.free();
      world = null;
      bodies.clear();
    },
  }), { rapier: () => world });
}