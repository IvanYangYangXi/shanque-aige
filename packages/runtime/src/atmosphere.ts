import * as THREE from 'three/webgpu';
import { cameraPosition, float, fog, positionWorld, uniform, vec3, vec4 } from 'three/tsl';
import { defaultsOf, getComponentDef, type Vec3 } from '@aige/core';

interface Source { node: THREE.Object3D; components: Record<string, unknown> }
interface Height { density: number; falloff: number; start: number; maxOpacity: number; color: string }
interface Local { density: number; radii: Vec3; color: string }
const read = <T>(kind: string, src: Source) => ({ ...defaultsOf(getComponentDef(kind)!), ...src.components[kind] as object }) as T;
const makeLocal = () => ({
  color: uniform(new THREE.Color()), density: uniform(0), inverse: uniform(new THREE.Matrix4()),
});
const limit = 4;

/** 每个 SceneView 独立一套 uniform。变换、密度和雾色变化无需重编译材质。 */
export class Atmosphere {
  private sources = new Map<string, Source>();
  private height = { color: uniform(new THREE.Color()), density: uniform(0), y: uniform(0), start: uniform(0), falloff: uniform(0), cap: uniform(1) };
  private volumes = Array.from({ length: limit }, makeLocal);
  private signature = '';
  private scale = new THREE.Matrix4();

  constructor(private scene: THREE.Scene) {}

  set(id: string, src?: Source): void {
    if (src && (src.components.HeightFog || src.components.LocalFog)) this.sources.set(id, src);
    else if (!this.sources.delete(id)) return;
    this.update();
  }

  update(): void {
    let hasHeight = false, count = 0;
    for (const src of this.sources.values()) {
      let obj: THREE.Object3D | null = src.node;
      while (obj?.visible) obj = obj.parent;
      if (obj) continue;
      src.node.updateWorldMatrix(true, false);
      const matrix = src.node.matrixWorld;
      if (!hasHeight && src.components.HeightFog) {
        const data = read<Height>('HeightFog', src), h = this.height;
        h.color.value.set(data.color);
        h.y.value = matrix.elements[13];
        h.density.value = Math.max(0, data.density);
        h.falloff.value = Math.max(0, data.falloff);
        h.start.value = Math.max(0, data.start);
        h.cap.value = THREE.MathUtils.clamp(data.maxOpacity, 0, 1);
        hasHeight = true;
      }
      if (src.components.LocalFog && count < limit && Math.abs(matrix.determinant()) > 1e-10) {
        const data = read<Local>('LocalFog', src), v = this.volumes[count++]!;
        v.density.value = Math.max(0, data.density);
        v.color.value.set(data.color);
        const [x, y, z] = data.radii;
        v.inverse.value.copy(matrix).multiply(this.scale.makeScale(Math.max(.001, x), Math.max(.001, y), Math.max(.001, z))).invert();
      }
    }
    const signature = hasHeight || count ? [hasHeight, count].join('/') : '';
    if (signature === this.signature) return;
    this.signature = signature;
    this.scene.fogNode = signature ? this.build(hasHeight, count) : null;
  }

  private build(hasHeight: boolean, count: number) {
    const delta = positionWorld.sub(cameraPosition);
    const length = delta.length();
    let depth: THREE.Node<'float'> = float(0);
    let tint: THREE.Node<'vec3'> = vec3(0);
    if (hasHeight) {
      const h = this.height;
      const span = length.sub(h.start).max(0);
      const dy = delta.y.mul(span.div(length.max(.0001)));
      // 从较低端开始积分 rho(y)=density*exp(-falloff*(y-y0))。近水平时用极限，避免消减误差。
      const bottom = positionWorld.y.sub(dy.max(0));
      const base = h.y.sub(bottom).mul(h.falloff).clamp(-40, 15).exp().mul(h.density);
      const k = dy.abs().mul(h.falloff);
      const avg = k.lessThan(.001).select(float(1).sub(k.mul(.5)), k.negate().exp().oneMinus().div(k.max(.001)));
      depth = base.mul(span).mul(avg).min(h.cap.oneMinus().max(.000001).log().negate());
      tint = h.color.mul(depth);
    }
    for (const v of this.volumes.slice(0, count)) {
      // 变换到单位球。只积分相机与可见表面之间的弦，密度为 1-r²。
      const o = v.inverse.mul(vec4(cameraPosition, 1)).xyz;
      const d = v.inverse.mul(vec4(delta, 0)).xyz;
      const len = d.length().max(.000001);
      const dir = d.div(len);
      const center = dir.dot(o).negate();
      const perp = o.add(dir.mul(center));
      const r2 = perp.dot(perp).oneMinus().max(0);
      const radius = r2.sqrt();
      const a = center.negate().clamp(radius.negate(), radius);
      const b = len.sub(center).clamp(radius.negate(), radius);
      const integral = b.sub(a).mul(r2.sub(a.mul(a).add(a.mul(b)).add(b.mul(b)).div(3))).max(0);
      const tau = integral.mul(length.div(len)).mul(v.density);
      depth = depth.add(tau);
      tint = tint.add(v.color.mul(tau));
    }
    return fog(tint.div(depth.max(.000001)), depth.negate().exp().oneMinus());
  }

  dispose(): void {
    this.sources.clear();
    this.update();
  }
}
