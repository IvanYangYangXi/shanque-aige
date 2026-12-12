// Play 调试可视化（docs/05 第 9 节）：碰撞体（绿色）、触发区（黄色：仅触发碰撞体和传送点范围）、角色控制器（青色）。
// 直接读 Rapier 世界里的碰撞体（位置是物理模拟后的真实位置），每帧重建线段。只在打开时有开销。
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { World } from '@aige/core';

const GREEN = new THREE.Color('#3ddc84'), YELLOW = new THREE.Color('#ffd400'), CYAN = new THREE.Color('#4cc9f0');

export class PhysicsDebugDraw {
  colliders = false;
  triggers = false;
  readonly lines: THREE.LineSegments;
  private pos: number[] = [];
  private col: number[] = [];
  /** 上一帧画出的数量（测试用） */
  counts = { colliders: 0, triggers: 0 };

  constructor(readonly scene: THREE.Scene) {
    const mat = new THREE.LineBasicNodeMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.85 });
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), mat);
    this.lines.name = 'aige-debug-draw';
    this.lines.renderOrder = 999;
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  private seg(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Color): void { this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z); this.col.push(c.r, c.g, c.b, c.r, c.g, c.b); }

  private circle(center: THREE.Vector3, r: number, axis: 'x' | 'y' | 'z', m: THREE.Matrix4, c: THREE.Color, n = 24): void {
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * Math.PI * 2, u = Math.cos(t) * r, v = Math.sin(t) * r;
      const p = center.clone().add(axis === 'y' ? new THREE.Vector3(u, 0, v) : axis === 'x' ? new THREE.Vector3(0, u, v) : new THREE.Vector3(u, v, 0)).applyMatrix4(m);
      if (prev) this.seg(prev, p, c);
      prev = p;
    }
  }

  update(R: typeof RAPIER | null, physics: RAPIER.World | null, ownerOf: (c: RAPIER.Collider) => string | null, world: World | null): void {
    const on = this.colliders || this.triggers;
    this.lines.visible = on;
    this.counts = { colliders: 0, triggers: 0 };
    if (!on) return;
    this.pos = []; this.col = [];
    if (R && physics) physics.colliders.forEach((c) => {
      const sensor = c.isSensor();
      if (sensor ? !this.triggers : !this.colliders) return;
      const owner = ownerOf(c);
      const isChar = !!(owner && world?.entities.get(owner)?.components.has('CharacterController'));
      const color = sensor ? YELLOW : isChar ? CYAN : GREEN;
      const t = c.translation(), q = c.rotation();
      const m = new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion(q.x, q.y, q.z, q.w), new THREE.Vector3(1, 1, 1));
      const s = c.shape as unknown as { type: number; halfExtents?: { x: number; y: number; z: number }; radius?: number; halfHeight?: number };
      const O = new THREE.Vector3();
      switch (s.type) {
        case R.ShapeType.Ball: this.circle(O, s.radius!, 'x', m, color); this.circle(O, s.radius!, 'y', m, color); this.circle(O, s.radius!, 'z', m, color); break;
        case R.ShapeType.Cuboid: {
          const h = s.halfExtents!;
          const v = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new THREE.Vector3(x * h.x, y * h.y, z * h.z).applyMatrix4(m))));
          for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) this.seg(v[i]!, v[i | bit]!, color);
          break;
        }
        case R.ShapeType.Capsule: case R.ShapeType.Cylinder: case R.ShapeType.Cone: {
          const hh = s.halfHeight!, r = s.radius!;
          const top = new THREE.Vector3(0, hh, 0), bot = new THREE.Vector3(0, -hh, 0);
          if (s.type !== R.ShapeType.Cone) this.circle(top, r, 'y', m, color);
          this.circle(bot, r, 'y', m, color);
          for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) this.seg(new THREE.Vector3(x * r, s.type === R.ShapeType.Cone ? hh : hh, z * r).multiply(s.type === R.ShapeType.Cone ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 1, 1)).applyMatrix4(m), new THREE.Vector3(x * r, -hh, z * r).applyMatrix4(m), color);
          if (s.type === R.ShapeType.Capsule) { this.circle(top, r, 'x', m, color); this.circle(bot, r, 'x', m, color); this.circle(top, r, 'z', m, color); this.circle(bot, r, 'z', m, color); }
          break;
        }
        default: break; // 其他形状（凸包、三角网格、高度场）暂不画
      }
      if (sensor) this.counts.triggers++; else this.counts.colliders++;
    });
    // 传送点的触发范围
    if (this.triggers && world) for (const r of world.entities.values()) {
      const p = r.components.get('Portal') as { radius: number } | undefined;
      const tr = r.components.get('Transform') as { pos: number[] } | undefined;
      if (!p || !tr) continue;
      const m = new THREE.Matrix4().makeTranslation(tr.pos[0]!, tr.pos[1]! + 0.05, tr.pos[2]!);
      this.circle(new THREE.Vector3(), p.radius, 'y', m, YELLOW, 40);
      this.counts.triggers++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    this.lines.geometry.dispose();
    this.lines.geometry = g;
  }

  dispose(): void { this.lines.removeFromParent(); this.lines.geometry.dispose(); (this.lines.material as THREE.Material).dispose(); }
}