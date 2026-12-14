// 植被：内置网格（树、松树、灌木、草、石头、花）或模型资产，按区块合批成 InstancedMesh；
// 距离 LOD：近处全量 → fadeStart 之后按比例减少实例数（实例顺序随机，只画前 N 个，看起来是逐渐变稀）→ cullDistance 之外隐藏；超过 lodDistance 换低模。
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FOLIAGE_STRIDE, type FoliageMesh, type FoliageType } from '@aige/core';

function colored(g: THREE.BufferGeometry, color: THREE.Color, dark = 1): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  const n = ng.getAttribute('position').count;
  const c = new Float32Array(n * 3);
  const pos = ng.getAttribute('position');
  for (let i = 0; i < n; i++) {
    // 底部稍暗，模拟环境光遮蔽
    const k = dark < 1 ? dark + (1 - dark) * Math.min(1, Math.max(0, pos.getY(i) / 0.6)) : 1;
    c[i * 3] = color.r * k; c[i * 3 + 1] = color.g * k; c[i * 3 + 2] = color.b * k;
  }
  ng.setAttribute('color', new THREE.BufferAttribute(c, 3));
  ng.deleteAttribute('uv');
  return ng;
}

const TRUNK = new THREE.Color('#5a4030');

/** 内置网格：hi（近）和 lo（远）两档，颜色烘进顶点色 */
export function builtinFoliageGeometry(mesh: FoliageMesh, colorHex: string, lod: 'hi' | 'lo'): THREE.BufferGeometry {
  const col = new THREE.Color(colorHex);
  const hi = lod === 'hi';
  const parts: THREE.BufferGeometry[] = [];
  switch (mesh) {
    case 'tree':
      parts.push(colored(new THREE.CylinderGeometry(0.12, 0.18, 1.8, hi ? 6 : 4).translate(0, 0.9, 0), TRUNK));
      parts.push(colored(new THREE.IcosahedronGeometry(1.3, hi ? 1 : 0).scale(1, 1.15, 1).translate(0, 2.7, 0), col));
      if (hi) parts.push(colored(new THREE.IcosahedronGeometry(0.9, 0).translate(0.5, 3.4, 0.2), col.clone().multiplyScalar(1.1)));
      break;
    case 'pine':
      parts.push(colored(new THREE.CylinderGeometry(0.1, 0.16, 1.2, hi ? 6 : 4).translate(0, 0.6, 0), TRUNK));
      parts.push(colored(new THREE.ConeGeometry(1.3, 2.4, hi ? 8 : 5).translate(0, 2.1, 0), col));
      if (hi) parts.push(colored(new THREE.ConeGeometry(0.95, 2, 8).translate(0, 3.3, 0), col.clone().multiplyScalar(1.1)));
      break;
    case 'bush':
      parts.push(colored(new THREE.IcosahedronGeometry(0.7, hi ? 1 : 0).scale(1, 0.75, 1).translate(0, 0.45, 0), col, 0.6));
      break;
    case 'grass': {
      const blades = hi ? 3 : 2;
      for (let k = 0; k < blades; k++) parts.push(colored(new THREE.PlaneGeometry(0.7, 0.55).translate(0, 0.27, 0).rotateY((k * Math.PI) / blades), col, 0.45));
      break;
    }
    case 'rock':
      parts.push(colored(new THREE.DodecahedronGeometry(0.6, hi ? 1 : 0).scale(1.2, 0.7, 1).translate(0, 0.25, 0), col, 0.7));
      break;
    case 'flower':
      parts.push(colored(new THREE.CylinderGeometry(0.02, 0.02, 0.45, 3).translate(0, 0.22, 0), new THREE.Color('#4f7a32')));
      parts.push(colored(new THREE.IcosahedronGeometry(0.1, 0).translate(0, 0.48, 0), col));
      break;
  }
  const g = mergeGeometries(parts, false)!;
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

const geoCache = new Map<string, THREE.BufferGeometry>();
const matCache = new Map<string, THREE.Material>();

export function foliageGeometry(t: FoliageType, lod: 'hi' | 'lo'): THREE.BufferGeometry {
  const k = t.mesh + ':' + t.color + ':' + lod;
  let g = geoCache.get(k);
  if (!g) { g = builtinFoliageGeometry(t.mesh, t.color, lod); geoCache.set(k, g); }
  return g;
}

export function foliageMaterial(t: FoliageType): THREE.Material {
  const k = t.mesh === 'grass' || t.mesh === 'flower' ? 'double' : 'single';
  let m = matCache.get(k);
  if (!m) { m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: k === 'double' ? THREE.DoubleSide : THREE.FrontSide }); matCache.set(k, m); }
  return m;
}

/** 静态模型每个子网格独立实例化，共享资产库的几何和材质。 */
export function foliageParts(root: THREE.Object3D): THREE.Mesh[] {
  root.updateMatrixWorld(true);
  const parts: THREE.Mesh[] = [];
  root.traverseVisible(o => {
    if ((o as THREE.Mesh).isMesh && !(o as THREE.SkinnedMesh).isSkinnedMesh && !(o as THREE.InstancedMesh).isInstancedMesh) parts.push(o as THREE.Mesh);
  });
  if (!parts.length) throw new Error('需要包含静态网格的植被模型');
  return parts;
}

/** 一个区块里一种植被：近模和远模两个 InstancedMesh 共用实例矩阵 */
export class FoliageBatch {
  readonly hi: THREE.InstancedMesh;
  readonly lo: THREE.InstancedMesh;
  readonly total: number;
  constructor(readonly type: FoliageType, data: number[], ox: number, oz: number, part?: THREE.Mesh) {
    this.total = data.length / FOLIAGE_STRIDE;
    const mat = foliageMaterial(type);
    this.hi = new THREE.InstancedMesh(part?.geometry ?? foliageGeometry(type, 'hi'), part?.material ?? mat, Math.max(1, this.total));
    this.lo = new THREE.InstancedMesh(part?.geometry ?? foliageGeometry(type, 'lo'), part?.material ?? mat, Math.max(1, this.total));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < this.total; i++) {
      const o = i * FOLIAGE_STRIDE;
      p.set(data[o]! - ox, data[o + 1]!, data[o + 2]! - oz);
      q.setFromAxisAngle(up, (data[o + 3]! * Math.PI) / 180);
      const s = data[o + 4]!;
      sc.set(s, s, s);
      m.compose(p, q, sc);
      if (part) m.multiply(part.matrixWorld);
      this.hi.setMatrixAt(i, m);
    }
    this.hi.instanceMatrix.needsUpdate = true;
    this.lo.instanceMatrix = this.hi.instanceMatrix;
    this.hi.computeBoundingSphere();
    this.lo.boundingSphere = this.hi.boundingSphere;
    for (const im of [this.hi, this.lo]) { im.castShadow = type.castShadow; im.receiveShadow = true; im.frustumCulled = true; im.userData.foliage = type.id; }
    this.hi.count = this.total;
    this.lo.visible = false;
  }

  /** 按区块到焦点的距离更新：可见性、近/远模、实例数。densityScale 是档位的植被密度倍率（T0 0.3） */
  update(dist: number, densityScale = 1): number {
    const t = this.type;
    if (dist > t.cullDistance || this.total === 0) { this.hi.visible = this.lo.visible = false; return 0; }
    const frac = dist <= t.fadeStart ? 1 : Math.max(0, 1 - (dist - t.fadeStart) / Math.max(1, t.cullDistance - t.fadeStart));
    const count = Math.ceil(this.total * Math.min(1, frac * densityScale));
    const far = dist > t.lodDistance;
    this.hi.visible = !far && count > 0;
    this.lo.visible = far && count > 0;
    this.hi.count = this.lo.count = count;
    return count;
  }

  dispose(): void { this.hi.removeFromParent(); this.lo.removeFromParent(); this.hi.dispose(); this.lo.dispose(); }
}
