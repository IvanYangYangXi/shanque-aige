// 2D 关节（Joint2D 组件，docs/04 第 15.3 节）：固定、转轴、弹簧、滑轨、绳索，用 Rapier 2D 的冲量关节实现。
// 每个固定步检查：两端刚体都在时创建，任意一端被删除时先删关节（Rapier 删刚体会连带删关节，避免重复释放）。
import type RAPIER from '@dimforge/rapier2d-compat';
import { defaultsOf, getComponentDef, type Joint2DType, type Vec2, type World } from '@aige/core';
import type { BodyRec } from './physics2d';

interface J2 { type: Joint2DType; target: string; anchor: Vec2; targetAnchor: Vec2; axis: Vec2; limitsEnabled: boolean; limits: Vec2; length: number; stiffness: number; damping: number; motorSpeed: number; collideConnected: boolean }
interface Tr { pos: number[]; rot: number[]; scale: number[] }
const DEG = Math.PI / 180;

export interface JointsHost {
  world: () => RAPIER.World | null;
  ecs: () => World | null;
  bodies: Map<string, BodyRec>;
  resolve: (idOrName: string) => string | null;
  warn: (key: string, msg: string) => void;
}

export function createJoints2D(R: typeof RAPIER, h: JointsHost) {
  const joints = new Map<string, { joint: RAPIER.ImpulseJoint; target: string | null }>();
  let ground: RAPIER.RigidBody | null = null;
  const groundBody = (w: RAPIER.World) => (ground ??= w.createRigidBody(R.RigidBodyDesc.fixed()));

  function create(id: string, j: J2, w: RAPIER.World): void {
    const ecs = h.ecs()!;
    const self = h.bodies.get(id);
    if (!self) return;
    const tr = ecs.entities.get(id)!.components.get('Transform') as unknown as Tr;
    const s1: Vec2 = [tr.scale?.[0] ?? 1, tr.scale?.[1] ?? 1];
    const a1 = { x: j.anchor[0] * s1[0], y: j.anchor[1] * s1[1] };
    const p1 = self.body.translation(), r1 = self.body.rotation();
    const toWorld = (p: { x: number; y: number }, r: number, a: { x: number; y: number }) => ({ x: p.x + a.x * Math.cos(r) - a.y * Math.sin(r), y: p.y + a.x * Math.sin(r) + a.y * Math.cos(r) });
    const w1 = toWorld(p1, r1, a1);
    let tid: string | null = null, body2: RAPIER.RigidBody, a2: { x: number; y: number }, r2 = 0;
    if (j.target) {
      tid = h.resolve(j.target);
      const other = tid ? h.bodies.get(tid) : undefined;
      if (!tid || !other) { h.warn('joint-t:' + id, '2D 关节：' + ecs.entities.get(id)!.name + ' 的连接对象 ' + j.target + ' 不存在或没有 2D 刚体 / 碰撞体，等它出现后再连接'); return; }
      if (tid === id) { h.warn('joint-self:' + id, '2D 关节不能连到自己：' + ecs.entities.get(id)!.name); return; }
      body2 = other.body;
      r2 = body2.rotation();
      const tr2 = ecs.entities.get(tid)!.components.get('Transform') as unknown as Tr;
      a2 = { x: j.targetAnchor[0] * (tr2.scale?.[0] ?? 1), y: j.targetAnchor[1] * (tr2.scale?.[1] ?? 1) };
      if (j.type === 'fixed') {
        // 固定：保持当前相对位置和角度
        const p2 = body2.translation(), dx = w1.x - p2.x, dy = w1.y - p2.y;
        a2 = { x: dx * Math.cos(-r2) - dy * Math.sin(-r2), y: dx * Math.sin(-r2) + dy * Math.cos(-r2) };
      }
    } else {
      body2 = groundBody(w);
      // 世界固定点 = 本实体锚点开始时的世界位置 + targetAnchor（偏移）
      a2 = j.type === 'fixed' ? w1 : { x: w1.x + j.targetAnchor[0], y: w1.y + j.targetAnchor[1] };
    }
    const w2 = j.target ? toWorld(body2.translation(), r2, a2) : a2;
    const dist = Math.hypot(w2.x - w1.x, w2.y - w1.y);
    let data: RAPIER.JointData;
    switch (j.type) {
      case 'fixed': data = R.JointData.fixed(a1, 0, a2, r1 - r2); break;
      case 'spring': data = R.JointData.spring(j.length > 0 ? j.length : dist, Math.max(0, j.stiffness), Math.max(0, j.damping), a1, a2); break;
      case 'rope': data = R.JointData.rope(j.length > 0 ? j.length : Math.max(dist, 1e-3), a1, a2); break;
      case 'prismatic': {
        const len = Math.hypot(j.axis[0], j.axis[1]) || 1;
        data = R.JointData.prismatic(a1, a2, { x: j.axis[0] / len, y: j.axis[1] / len });
        if (j.limitsEnabled) { data.limitsEnabled = true; data.limits = [Math.min(j.limits[0], j.limits[1]), Math.max(j.limits[0], j.limits[1])]; }
        break;
      }
      default: {
        data = R.JointData.revolute(a1, a2);
        if (j.limitsEnabled) { data.limitsEnabled = true; data.limits = [Math.min(j.limits[0], j.limits[1]) * DEG, Math.max(j.limits[0], j.limits[1]) * DEG]; }
      }
    }
    const joint = w.createImpulseJoint(data, self.body, body2, true);
    joint.setContactsEnabled(j.collideConnected);
    if ((j.type === 'revolute' || j.type === 'prismatic') && (j.stiffness > 0 || j.motorSpeed !== 0)) {
      const unit = joint as RAPIER.UnitImpulseJoint;
      const speed = j.type === 'revolute' ? j.motorSpeed * DEG : j.motorSpeed;
      unit.configureMotor(0, speed, Math.max(0, j.stiffness), j.damping > 0 ? j.damping : (j.motorSpeed ? 10 : 0));
    }
    joints.set(id, { joint, target: tid });
  }

  function remove(id: string): void {
    const w = h.world();
    const rec = joints.get(id);
    if (!rec) return;
    joints.delete(id);
    if (w && rec.joint.isValid()) w.removeImpulseJoint(rec.joint, true);
  }

  return {
    /** 创建缺少的关节，删除失效的关节 */
    sync(): void {
      const w = h.world(), ecs = h.ecs();
      if (!w || !ecs) return;
      for (const [id, rec] of [...joints]) {
        const r = ecs.entities.get(id);
        if (!r || r.alive === false || !r.components.has('Joint2D') || !h.bodies.has(id) || (rec.target && !h.bodies.has(rec.target))) remove(id);
      }
      for (const r of ecs.entities.values()) {
        if (r.alive === false || joints.has(r.id) || !r.components.has('Joint2D') || !h.bodies.has(r.id)) continue;
        const j = { ...(defaultsOf(getComponentDef('Joint2D')!) as object), ...(r.components.get('Joint2D') as object) } as J2;
        create(r.id, j, w);
      }
    },
    /** 刚体要被删除：先删掉连着它的关节 */
    forget(id: string): void {
      for (const [k, rec] of [...joints]) if (k === id || rec.target === id) remove(k);
    },
    count: () => joints.size,
    clear(): void { joints.clear(); ground = null; },
  };
}
