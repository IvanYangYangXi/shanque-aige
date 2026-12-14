// 样条和区域体的显示（编辑器里可见，运行时隐藏）；样条取样函数运行时也能用。
import * as THREE from 'three/webgpu';
import type { Vec3 } from '@aige/core';

export interface SplineData { road?: boolean; points: Vec3[]; closed: boolean; tension: number; width: number; color: string }
export interface RegionData { shape: 'box' | 'polygon'; size: Vec3; points: Vec3[]; kind: string; label: string; filterTag: string; color: string }

/** 沿样条均匀取 n 个点（本地坐标） */
export function sampleSpline(s: SplineData, n = 64): Vec3[] {
  if (s.points.length < 2) return s.points.map((p) => [...p] as Vec3);
  const curve = new THREE.CatmullRomCurve3(s.points.map((p) => new THREE.Vector3(p[0], p[1], p[2])), s.closed, 'catmullrom', s.tension);
  return curve.getSpacedPoints(n).map((v) => [v.x, v.y, v.z] as Vec3);
}

function line(points: THREE.Vector3[], color: string, loop: boolean): THREE.Line {
  // WebGPU 不支持 LineLoop，显式重复起点闭合。
  const g = new THREE.BufferGeometry().setFromPoints(loop && points.length ? [...points, points[0]!] : points);
  const m = new THREE.LineBasicNodeMaterial({ color, depthTest: false, transparent: true, opacity: 0.9 });
  const l = new THREE.Line(g, m);
  l.renderOrder = 10;
  return l;
}

/** 样条路带使用控制点的高度。旧场景默认只显示辅助线。 */
export function makeRoad(s: SplineData, id: string): THREE.Mesh | null {
  if (!s.road || !s.width || s.points.length < 2) return null;
  const points = sampleSpline(s, Math.max(16, s.points.length * 12));
  const vertices: number[] = [], faces: number[] = [];
  const last = points.length - 1;
  for (const [i, [x, y, z]] of points.entries()) {
    const a = points[i ? i - 1 : s.closed ? last - 1 : 0]!;
    const b = points[i < last ? i + 1 : s.closed ? 1 : last]!;
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const k = s.width / (2 * Math.max(1e-6, Math.hypot(dx, dz)));
    vertices.push(x - dz*k, y + 0.035, z + dx*k, x + dz*k, y + 0.035, z - dx*k);
    const j = i * 2;
    if (i) faces.push(j-2, j-1, j, j, j-1, j+1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ color: s.color, side: THREE.DoubleSide, roughness: 0.95 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.userData.pick = id;
  mesh.userData.disposeRoad = () => { geo.dispose(); mat.dispose(); };
  return mesh;
}

export function makeSplineGizmo(s: SplineData, id: string): THREE.Object3D {
  const g = new THREE.Group();
  const pts = sampleSpline(s, Math.max(16, s.points.length * 12)).map((p) => new THREE.Vector3(p[0], p[1] + 0.05, p[2]));
  g.add(line(pts, s.color, false));
  const dot = new THREE.SphereGeometry(0.18, 8, 6);
  const mat = new THREE.MeshBasicNodeMaterial({ color: s.color, depthTest: false });
  s.points.forEach((p, i) => {
    const m = new THREE.Mesh(dot, mat);
    m.position.set(p[0], p[1], p[2]);
    m.renderOrder = 11;
    m.userData.pick = id;
    m.userData.handle = { id, component: 'Spline', index: i };
    g.add(m);
  });
  return g;
}

export function makeRegionGizmo(r: RegionData, id: string): THREE.Object3D {
  const g = new THREE.Group();
  const h = r.size[1];
  if (r.shape === 'box') {
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(r.size[0], r.size[1], r.size[2])), new THREE.LineBasicNodeMaterial({ color: r.color, depthTest: false, transparent: true, opacity: 0.9 }));
    box.position.y = h / 2;
    box.renderOrder = 10;
    g.add(box);
    const fill = new THREE.Mesh(new THREE.BoxGeometry(r.size[0], r.size[1], r.size[2]), new THREE.MeshBasicNodeMaterial({ color: r.color, transparent: true, opacity: 0.08, depthWrite: false }));
    fill.position.y = h / 2;
    fill.userData.pick = id;
    g.add(fill);
  } else {
    const bottom = r.points.map((p) => new THREE.Vector3(p[0], 0.05, p[2]));
    const top = r.points.map((p) => new THREE.Vector3(p[0], h, p[2]));
    g.add(line(bottom, r.color, true), line(top, r.color, true));
    for (let i = 0; i < bottom.length; i++) g.add(line([bottom[i]!, top[i]!], r.color, false));
    const dot = new THREE.SphereGeometry(0.18, 8, 6);
    const mat = new THREE.MeshBasicNodeMaterial({ color: r.color, depthTest: false });
    r.points.forEach((p, i) => {
      const m = new THREE.Mesh(dot, mat);
      m.position.set(p[0], 0.05, p[2]);
      m.renderOrder = 11;
      m.userData.pick = id;
      m.userData.handle = { id, component: 'RegionVolume', index: i };
      g.add(m);
    });
    if (bottom.length >= 3) {
      const shape = new THREE.Shape(r.points.map((p) => new THREE.Vector2(p[0], -p[2])));
      const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: r.color, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }));
      fill.position.y = 0.06;
      fill.userData.pick = id;
      g.add(fill);
    }
  }
  return g;
}
