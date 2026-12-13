// 精灵合批（docs/04 第 15.2 节）：按 贴图 + 排序层 + 混合模式（不透明裁剪 / 半透明）分组，每组一个 InstancedMesh。
// 每个精灵实体仍然有自己的网格（编辑器点选、包围盒、手柄、选中描边都按实体工作），但这个网格的材质不画（visible=false）；
// 画面由合批网格画：每个实例的变换（实体世界矩阵 × 四边形尺寸）、UV 区域（帧、翻转）、颜色写进实例属性，每次渲染前更新。
// 排序：组内按 Z（= 排序层 + 层内顺序 + 实体 Z），Z 相同再按 Y 从高到低（Y 大的先画、在后面）；组之间按排序层设 renderOrder。
import * as THREE from 'three/webgpu';
import { attribute, texture as texNode, uv } from 'three/tsl';

export interface BatchItem {
  /** 实体自己的网格（取世界矩阵、可见性） */
  mesh: THREE.Mesh;
  tex: THREE.Texture | null;
  layer: number;
  transparent: boolean;
  /** 四边形（本地）：左下角、宽高 */
  quad: [number, number, number, number];
  /** UV：起点和跨度（翻转时跨度为负） */
  uv: [number, number, number, number];
  /** 线性颜色 + 不透明度 */
  rgba: [number, number, number, number];
}

interface Group {
  key: string;
  mesh: THREE.InstancedMesh;
  uvAttr: THREE.InstancedBufferAttribute;
  colAttr: THREE.InstancedBufferAttribute;
  cap: number;
  tex: THREE.Texture | null;
}

const QUAD = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
})();

/** 世界矩阵 → 世界 Z / Y（排序用） */
const tmpM = new THREE.Matrix4(), quadM = new THREE.Matrix4();

function shown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

export class SpriteBatcher {
  readonly root = new THREE.Group();
  private groups = new Map<string, Group>();
  /** 上一次更新的统计 */
  stats = { groups: 0, instances: 0, drawn: 0 };

  constructor() {
    this.root.name = 'aige-sprite-batches';
    this.root.userData.spriteBatches = true;
  }

  private makeGroup(key: string, tex: THREE.Texture | null, transparent: boolean, layer: number, cap: number): Group {
    const geo = QUAD.clone();
    const uvAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    uvAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iUv', uvAttr);
    geo.setAttribute('iCol', colAttr);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent, depthWrite: !transparent, alphaTest: tex ? 0.5 : 0, side: THREE.DoubleSide });
    const iUv = attribute('iUv', 'vec4'), iCol = attribute('iCol', 'vec4');
    mat.colorNode = tex ? texNode(tex, uv().mul(iUv.zw).add(iUv.xy)).mul(iCol) : iCol;
    const mesh = new THREE.InstancedMesh(geo, mat, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.renderOrder = (layer + 2) * 10000 + (transparent ? 5000 : 0);
    mesh.name = 'sprites:' + key;
    this.root.add(mesh);
    return { key, mesh, uvAttr, colAttr, cap, tex };
  }

  private disposeGroup(g: Group): void {
    g.mesh.removeFromParent();
    g.mesh.geometry.dispose();
    (g.mesh.material as THREE.Material).dispose();
    g.mesh.dispose();
  }

  /** 每次渲染前调用：items 是这一帧要画的精灵（已经排除选中的、隐藏的） */
  update(items: Iterable<BatchItem>): void {
    const buckets = new Map<string, { items: { it: BatchItem; z: number; y: number }[]; tex: THREE.Texture | null; transparent: boolean; layer: number }>();
    let total = 0;
    for (const it of items) {
      if (!shown(it.mesh)) continue;
      const key = (it.tex?.uuid ?? 'none') + '|' + it.layer + '|' + (it.transparent ? 'blend' : 'cut');
      let b = buckets.get(key);
      if (!b) buckets.set(key, b = { items: [], tex: it.tex, transparent: it.transparent, layer: it.layer });
      const e = it.mesh.matrixWorld.elements;
      b.items.push({ it, z: e[14]!, y: e[13]! });
      total++;
    }
    for (const [key, g] of this.groups) if (!buckets.has(key)) { g.mesh.count = 0; if (g.mesh.userData.idle++ > 120) { this.disposeGroup(g); this.groups.delete(key); } }
    for (const [key, b] of buckets) {
      let g = this.groups.get(key);
      if (g && g.cap < b.items.length) { this.disposeGroup(g); g = undefined; }
      if (!g) { g = this.makeGroup(key, b.tex, b.transparent, b.layer, Math.max(16, 1 << Math.ceil(Math.log2(b.items.length)))); this.groups.set(key, g); }
      g.mesh.userData.idle = 0;
      b.items.sort((p, q) => (p.z - q.z) || (q.y - p.y));
      const uvA = g.uvAttr.array as Float32Array, colA = g.colAttr.array as Float32Array;
      b.items.forEach(({ it }, i) => {
        const [x0, y0, w, h] = it.quad;
        quadM.makeScale(w, h, 1).setPosition(x0, y0, 0);
        tmpM.multiplyMatrices(it.mesh.matrixWorld, quadM);
        g!.mesh.setMatrixAt(i, tmpM);
        uvA.set(it.uv, i * 4);
        colA.set(it.rgba, i * 4);
      });
      g.mesh.count = b.items.length;
      g.mesh.instanceMatrix.clearUpdateRanges();
      g.mesh.instanceMatrix.addUpdateRange(0, b.items.length * 16);
      g.mesh.instanceMatrix.needsUpdate = true;
      g.uvAttr.clearUpdateRanges(); g.uvAttr.addUpdateRange(0, b.items.length * 4); g.uvAttr.needsUpdate = true;
      g.colAttr.clearUpdateRanges(); g.colAttr.addUpdateRange(0, b.items.length * 4); g.colAttr.needsUpdate = true;
    }
    this.stats = { groups: buckets.size, instances: total, drawn: [...this.groups.values()].filter((g) => g.mesh.count > 0).length };
  }

  dispose(): void {
    for (const g of this.groups.values()) this.disposeGroup(g);
    this.groups.clear();
  }
}
