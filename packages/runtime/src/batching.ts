// 运行时合批与 LOD（docs/04 第 7 节）：
// - 实例化合批：几何体、材质、投影设置都相同的静态基础形体（没有动态/运动学刚体、角色控制器、高亮、动画）合成一个 InstancedMesh；
//   脚本移动了被合批的实体时只更新对应实例的矩阵。被高亮或淡出的实体会自动拆出合批。
// - LOD：曲面基础形体（球、圆柱、胶囊、圆锥）按距离换低面数几何体；模型里名为 xxx_LOD1 / xxx_LOD2 的网格按距离切换。
//   LOD 距离乘以 1 / (1 + 档位的 LOD 偏移)，T0 偏移 +2 时切换距离是 T2 的 1/3。
// - 视锥剔除：three 按对象包围球剔除；InstancedMesh 的包围球在实例矩阵变化后重新计算。
import * as THREE from 'three/webgpu';
import type { World } from '@aige/core';

interface Batch { mesh: THREE.InstancedMesh; ids: string[]; sources: THREE.Mesh[]; dirty: boolean }
interface Member { batch: Batch; index: number; key: string }

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const NON_STATIC = ['CharacterController', 'Highlight', 'Animator'];

export class Batcher {
  readonly batches: Batch[] = [];
  private members = new Map<string, Member>();
  private lods: THREE.LOD[] = [];
  minInstances = 2;
  lodScale = 1;

  constructor(readonly root: THREE.Object3D, readonly scene: THREE.Scene) {}

  /** 运行开始（模型加载完）后调用一次 */
  build(world: World, nodes: Map<string, { node: THREE.Group }>): void {
    this.dispose();
    const groups = new Map<string, { ids: string[]; meshes: THREE.Mesh[] }>();
    for (const r of world.entities.values()) {
      if (!r.components.has('Primitive')) continue;
      const rb = r.components.get('RigidBody') as { type?: string } | undefined;
      if (rb && rb.type !== 'fixed') continue;
      if (NON_STATIC.some((k) => r.components.has(k))) continue;
      const n = nodes.get(r.id);
      const mesh = n?.node.children.find((c) => (c as THREE.Mesh).isMesh && c.userData.pick === r.id && !c.userData.placeholder) as THREE.Mesh | undefined;
      if (!mesh || Array.isArray(mesh.material)) continue;
      const key = mesh.geometry.uuid + '|' + (mesh.material as THREE.Material).uuid + '|' + mesh.castShadow;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { ids: [], meshes: [] }));
      g.ids.push(r.id);
      g.meshes.push(mesh);
    }
    this.root.updateMatrixWorld(true);
    for (const g of groups.values()) {
      if (g.ids.length < this.minInstances) continue;
      const src = g.meshes[0]!;
      const inst = new THREE.InstancedMesh(src.geometry, src.material as THREE.Material, g.ids.length);
      inst.name = 'aige-batch';
      inst.castShadow = src.castShadow;
      inst.receiveShadow = true;
      inst.userData.batchIds = g.ids;
      const batch: Batch = { mesh: inst, ids: g.ids, sources: g.meshes, dirty: false };
      g.meshes.forEach((m, i) => {
        inst.setMatrixAt(i, m.matrixWorld);
        m.visible = false;
        this.members.set(g.ids[i]!, { batch, index: i, key: '' });
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.scene.add(inst);
      this.batches.push(batch);
    }
  }

  /** 每帧：被脚本移动的实体更新实例矩阵（只比较 Transform 数值） */
  sync(world: World): void {
    for (const [id, m] of this.members) {
      const rec = world.entities.get(id);
      // 运行中被 destroy（或去掉了 Primitive）的实体：隐藏它的实例（脚本车道的 world.destroy，合并时补）
      if (!rec || !rec.components.has('Primitive')) {
        m.batch.mesh.setMatrixAt(m.index, ZERO);
        m.batch.dirty = true;
        this.members.delete(id);
        continue;
      }
      const tr = rec.components.get('Transform') as { pos?: number[]; rot?: number[]; scale?: number[] } | undefined;
      if (!tr) continue;
      // 预制体实例展开出来的子实体可能只写了 pos（rot、scale 用默认值）
      const key = String(tr.pos ?? '') + '|' + String(tr.rot ?? '') + '|' + String(tr.scale ?? '');
      if (key === m.key) continue;
      const first = m.key === '';
      m.key = key;
      if (first) continue;
      const src = m.batch.sources[m.index]!;
      src.updateWorldMatrix(true, false);
      m.batch.mesh.setMatrixAt(m.index, src.matrixWorld);
      m.batch.dirty = true;
    }
    for (const b of this.batches) if (b.dirty) { b.dirty = false; b.mesh.instanceMatrix.needsUpdate = true; b.mesh.computeBoundingSphere(); }
  }

  /** 把实体拆出合批（高亮、淡出、换材质前调用） */
  unbatch(id: string): void {
    const m = this.members.get(id);
    if (!m) return;
    m.batch.mesh.setMatrixAt(m.index, ZERO);
    m.batch.mesh.instanceMatrix.needsUpdate = true;
    m.batch.sources[m.index]!.visible = true;
    this.members.delete(id);
  }

  isBatched(id: string): boolean { return this.members.has(id); }
  get instanceCount(): number { return this.members.size; }

  /** 给曲面基础形体和带 _LODn 网格的模型加 LOD */
  applyLods(nodes: Map<string, { node: THREE.Group }>, lodBias: number): number {
    this.lodScale = 1 / (1 + Math.max(0, lodBias));
    let n = 0;
    for (const [id, e] of nodes) {
      if (this.members.has(id)) continue;
      for (const c of [...e.node.children]) {
        const mesh = c as THREE.Mesh;
        if (mesh.isMesh && mesh.userData.pick === id && !mesh.userData.placeholder) { if (this.primitiveLod(mesh)) n++; }
        else if (c.userData.attachment === 'model') n += this.modelLods(c);
      }
    }
    return n;
  }

  setLodBias(lodBias: number): void {
    const k = (1 / (1 + Math.max(0, lodBias))) / this.lodScale;
    this.lodScale *= k;
    for (const lod of this.lods) for (const l of lod.levels) l.distance *= k;
  }

  private static lowGeo = new Map<string, THREE.BufferGeometry>();

  private primitiveLod(mesh: THREE.Mesh): boolean {
    const g = mesh.geometry as THREE.BufferGeometry & { parameters?: Record<string, number>; type: string };
    const p = g.parameters;
    if (!p) return false;
    const make = (level: number): THREE.BufferGeometry | null => {
      const key = g.uuid + ':' + level;
      let out = Batcher.lowGeo.get(key);
      if (out) return out;
      const seg = level === 1 ? 16 : 8;
      switch (g.type) {
        case 'SphereGeometry': out = new THREE.SphereGeometry(p.radius, seg, seg / 2); break;
        case 'CylinderGeometry': out = new THREE.CylinderGeometry(p.radiusTop, p.radiusBottom, p.height, seg); break;
        case 'ConeGeometry': out = new THREE.ConeGeometry(p.radius, p.height, seg); break;
        case 'CapsuleGeometry': out = new THREE.CapsuleGeometry(p.radius, p.height, level === 1 ? 4 : 2, seg); break;
        default: return null;
      }
      Batcher.lowGeo.set(key, out);
      return out;
    };
    const l1 = make(1), l2 = make(2);
    if (!l1 || !l2) return false;
    const size = Math.max(p.radius ?? 0, p.radiusTop ?? 0, (p.height ?? 0) / 2, 0.25);
    const lod = new THREE.LOD();
    lod.name = 'aige-lod';
    lod.userData.pick = mesh.userData.pick;
    const parent = mesh.parent!;
    parent.add(lod);
    lod.addLevel(mesh, 0);
    for (const [geo, d] of [[l1, 30], [l2, 70]] as const) {
      const m = new THREE.Mesh(geo, mesh.material);
      m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow; m.userData.pick = mesh.userData.pick;
      lod.addLevel(m, d * size * this.lodScale);
    }
    this.lods.push(lod);
    return true;
  }

  private modelLods(root: THREE.Object3D): number {
    const groups = new Map<string, THREE.Object3D[]>();
    root.traverse((o) => {
      const m = /^(.*)_LOD(\d)$/i.exec(o.name);
      if (!m || !(o as THREE.Mesh).isMesh) return;
      const arr = groups.get(m[1]!) ?? [];
      arr[Number(m[2])] = o;
      groups.set(m[1]!, arr);
    });
    let n = 0;
    for (const levels of groups.values()) {
      const l0 = levels[0];
      if (!l0 || levels.length < 2) continue;
      const parent = l0.parent!;
      const lod = new THREE.LOD();
      lod.position.copy(l0.position); lod.quaternion.copy(l0.quaternion); lod.scale.copy(l0.scale);
      parent.add(lod);
      levels.forEach((o, i) => { if (!o) return; o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); lod.addLevel(o, i * 15 * this.lodScale); });
      this.lods.push(lod);
      n++;
    }
    return n;
  }

  updateLods(camera: THREE.Camera): void { for (const l of this.lods) l.update(camera); }

  dispose(): void {
    for (const b of this.batches) { b.mesh.removeFromParent(); b.mesh.dispose(); for (const s of b.sources) s.visible = true; }
    this.batches.length = 0;
    this.members.clear();
    this.lods.length = 0;
  }
}