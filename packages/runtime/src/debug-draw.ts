// debug.line / debug.sphere 的绘制（docs/04 第 13.2.8 节）：运行画面和截图里都能看到。
import * as THREE from 'three/webgpu';
import type { DebugShape } from '@aige/sdk/host';

export class DebugDraw {
  readonly group = new THREE.Group();
  private items: { obj: THREE.Object3D; expire: number }[] = [];
  private mats = new Map<string, THREE.LineBasicMaterial>();

  constructor() { this.group.name = 'aige.debug'; this.group.renderOrder = 999; }

  private mat(color: string): THREE.LineBasicMaterial {
    let m = this.mats.get(color);
    if (!m) { m = new THREE.LineBasicMaterial({ color: new THREE.Color(color), depthTest: false, transparent: true }); this.mats.set(color, m); }
    return m;
  }

  /** now：当前游戏时间；seconds 为 0 表示只画一帧（到下一个固定步） */
  add(s: DebugShape, now: number, dt: number): void {
    let obj: THREE.Object3D;
    if (s.kind === 'line') {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...s.from), new THREE.Vector3(...s.to)]);
      obj = new THREE.Line(g, this.mat(s.color));
    } else {
      const pts: THREE.Vector3[] = [];
      for (const axis of [0, 1, 2]) {
        for (let i = 0; i <= 32; i++) {
          const a = (i / 32) * Math.PI * 2, c = Math.cos(a) * s.radius, d = Math.sin(a) * s.radius;
          pts.push(axis === 0 ? new THREE.Vector3(c, d, 0) : axis === 1 ? new THREE.Vector3(c, 0, d) : new THREE.Vector3(0, c, d));
        }
      }
      obj = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.mat(s.color));
      obj.position.set(...s.center);
    }
    obj.renderOrder = 999;
    this.group.add(obj);
    this.items.push({ obj, expire: now + Math.max(s.seconds, dt) });
  }

  /** 删除过期的辅助线 */
  prune(now: number): void {
    if (!this.items.length) return;
    this.items = this.items.filter((it) => {
      if (it.expire > now + 1e-9) return true;
      this.group.remove(it.obj);
      (it.obj as THREE.Line).geometry.dispose();
      return false;
    });
  }

  get count(): number { return this.items.length; }

  dispose(): void {
    for (const it of this.items) (it.obj as THREE.Line).geometry.dispose();
    this.items = [];
    this.group.clear();
    for (const m of this.mats.values()) m.dispose();
  }
}
