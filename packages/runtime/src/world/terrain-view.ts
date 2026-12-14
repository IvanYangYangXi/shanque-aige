// 地形区块的网格和材质：高度网格（按距离 1/2/4 倍步长做 LOD，边缘加裙边防止裂缝），权重图混合最多 16 层（颜色或贴图）。
import * as THREE from 'three/webgpu';
import { cameraViewMatrix, dFdx, dFdy, float, int, mx_noise_float, normalWorld, positionWorld, texture, uv, vec3, vec4 } from 'three/tsl';
import { parseChunkKey, u16ToHeight, type TerrainChunk, type TerrainField, type WorldSettings } from '@aige/core';
import type { TerrainArrays } from './terrain-layers';

// 直接在高度网格上差分。只有边界需要查邻块，缺失邻块时改用单侧差分。
function gridNormal(field: TerrainField, c: TerrainChunk, cx: number, cz: number, i: number, j: number,
  out: Float32Array, offset: number): void {
  const s = field.s, r = s.heightRes, last = r - 1, h = c.heights, p = j * r + i;
  let dx: number, dz: number;
  if (i > 0 && i < last && j > 0 && j < last) {
    const scale = (s.heightRange[1] - s.heightRange[0]) / 65535;
    dx = (h[p - 1]! - h[p + 1]!) * scale;
    dz = (h[p - r]! - h[p + r]!) * scale;
  } else {
    const x = cx * last + i, z = cz * last + j, mid = u16ToHeight(s, h[p]!);
    const l = field.sample(x - 1, z), right = field.sample(x + 1, z);
    const top = field.sample(x, z - 1), bottom = field.sample(x, z + 1);
    dx = ((l ?? mid) - (right ?? mid)) * (l === null || right === null ? 2 : 1);
    dz = ((top ?? mid) - (bottom ?? mid)) * (top === null || bottom === null ? 2 : 1);
  }
  const y = 2 * field.step, inv = 1 / Math.sqrt(dx * dx + y * y + dz * dz);
  out[offset] = dx * inv; out[offset + 1] = y * inv; out[offset + 2] = dz * inv;
}

function edgeIndex(edge: number, k: number, n: number): number {
  if (edge === 0) return k;
  if (edge === 1) return (k + 1) * n - 1;
  if (edge === 2) return n * n - 1 - k;
  return (n - 1 - k) * n;
}

export function refreshTerrainEdges(g: THREE.BufferGeometry, field: TerrainField, c: TerrainChunk, step: number): void {
  const [cx, cz] = c.coords, n = (field.s.heightRes - 1) / step + 1;
  const normal = g.getAttribute('normal') as THREE.BufferAttribute;
  const data = normal.array as Float32Array;
  for (let edge = 0; edge < 4; edge++) for (let k = 0; k < n; k++) {
    const p = edgeIndex(edge, k, n);
    gridNormal(field, c, cx, cz, (p % n) * step, Math.floor(p / n) * step, data, p * 3);
    data.copyWithin((n * n + edge * n + k) * 3, p * 3, p * 3 + 3);
  }
  normal.needsUpdate = true;
}

/** 生成一个区块的网格：step = 1、2、4（采样间隔），skirt = 裙边下沉的米数 */
export function buildTerrainGeometry(s: WorldSettings, c: TerrainChunk, field: TerrainField, step = 1, skirt = 2): THREE.BufferGeometry {
  const [cx, cz] = parseChunkKey(c.key);
  const res = s.heightRes;
  const n = Math.floor((res - 1) / step) + 1;
  const sp = s.chunkSize / (res - 1);
  const vcount = n * n + 4 * n;
  const pos = new Float32Array(vcount * 3), nor = new Float32Array(vcount * 3), uvs = new Float32Array(vcount * 2);
  const Index = vcount > 65535 ? Uint32Array : Uint16Array;
  const idx = new Index(6 * (n - 1) * (n + 3));
  let t = 0;
  function quad(a: number, b: number, c: number, d: number) {
    idx[t++] = a; idx[t++] = b; idx[t++] = c;
    idx[t++] = c; idx[t++] = b; idx[t++] = d;
  }
  for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
    const p = b * n + a, i = a * step, j = b * step;
    pos[p * 3] = i * sp; pos[p * 3 + 1] = u16ToHeight(s, c.heights[j * res + i]!); pos[p * 3 + 2] = j * sp;
    gridNormal(field, c, cx, cz, i, j, nor, p * 3);
    uvs[p * 2] = i / (res - 1); uvs[p * 2 + 1] = j / (res - 1);
    if (a + 1 < n && b + 1 < n) quad(p, p + n, p + 1, p + n + 1);
  }
  for (let edge = 0; edge < 4; edge++) for (let k = 0; k < n; k++) {
    const p = edgeIndex(edge, k, n), v = n * n + edge * n + k;
    pos.copyWithin(v * 3, p * 3, p * 3 + 3);
    pos[v * 3 + 1] = pos[v * 3 + 1]! - skirt;
    nor.copyWithin(v * 3, p * 3, p * 3 + 3);
    uvs.copyWithin(v * 2, p * 2, p * 2 + 2);
    if (k + 1 < n) quad(p, v, edgeIndex(edge, k + 1, n), v + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

export function splatTexture(data: Uint8Array, res: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** 权重图先双线性过滤。排名项为 (权重、数组切片、每米重复次数)，不采样落选层。 */
export function buildTerrainMaterial(s: WorldSettings, splat: THREE.DataTexture[], maps: TerrainArrays, tint?: THREE.DataTexture): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  const weights = splat.map(t => texture(t, uv()));
  const best: THREE.Node<"vec3">[] = [vec3(-1, 0, 1), vec3(-1, 0, 1), vec3(-1, 0, 1)];
  for (const [i, layer] of s.layers.entries()) {
    const w = weights[i >> 2]!;
    let item: THREE.Node<"vec3"> = vec3([w.r, w.g, w.b, w.a][i & 3]!, float(i), float(1 / layer.tiling));
    for (let j = 0; j < Math.min(i + 1, 3); j++) {
      const prev = best[j]!;
      if (i === j) { best[j] = item; break; }
      const wins = item.x.greaterThan(prev.x);
      best[j] = wins.select(item, prev).toVar();
      item = wins.select(prev, item).toVar();
    }
  }
  const xz = positionWorld.xz;
  const dx = dFdx(xz), dy = dFdy(xz);
  const samples = best.slice(0, Math.min(3, s.layers.length)).map(rank => {
    const coord = xz.mul(rank.z);
    // 显式梯度防止相邻像素切换层号时选错 mip。
    const read = (t: THREE.DataArrayTexture) => texture(t, coord).depth(int(rank.y)).grad(dx.mul(rank.z), dy.mul(rank.z)).toVar();
    const color = read(maps.albedo);
    const surface = read(maps.packed);
    return { color, surface, weight: rank.x.mul(color.a.add(0.5)) };
  });
  const total = samples.reduce<THREE.Node<"float">>((v, p) => v.add(p.weight), float(0)).max(0.00001);
  const blend = (key: 'color' | 'surface') => samples.reduce<THREE.Node<"vec4">>((v, p) => v.add(p[key].mul(p.weight.div(total))), vec4(0));
  const color = blend('color'), surface = blend('surface');
  const noise = mx_noise_float(xz.mul(0.35)).mul(0.08).add(mx_noise_float(xz.mul(0.04)).mul(0.1)).add(1);
  // 未绘色区块不绑定乘色图，不增加片元采样。
  const albedo = tint ? color.rgb.mul(texture(tint, uv()).rgb) : color.rgb;
  m.colorNode = vec4(albedo.mul(noise), 1);
  m.roughnessNode = surface.b;
  m.aoNode = surface.a;
  const xy = surface.rg.mul(2).sub(1);
  const nz = float(1).sub(xy.dot(xy)).max(0).sqrt();
  const tangent = normalWorld.cross(vec3(0, 0, 1)).normalize();
  const bitangent = tangent.cross(normalWorld);
  const n = tangent.mul(xy.x).add(bitangent.mul(xy.y)).add(normalWorld.mul(nz)).normalize();
  m.normalNode = cameraViewMatrix.mul(vec4(n, 0)).xyz.normalize();
  return m;
}
