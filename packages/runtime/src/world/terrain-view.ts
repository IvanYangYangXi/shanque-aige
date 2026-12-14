// 地形区块的网格和材质：高度网格（按距离 1/2/4 倍步长做 LOD，边缘加裙边防止裂缝），权重图混合最多 8 层（颜色或贴图）。
import * as THREE from 'three/webgpu';
import { float, mx_noise_float, positionWorld, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import { parseChunkKey, u16ToHeight, type TerrainChunk, type TerrainField, type WorldSettings } from '@aige/core';
import type { AssetLibrary } from '../assets';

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

/** 地形材质：每层颜色（或贴图，按世界坐标平铺）× 权重求和，再叠一点噪声避免大片纯色 */
export function buildTerrainMaterial(s: WorldSettings, splat: [THREE.DataTexture, THREE.DataTexture], layerTex: (THREE.Texture | null)[]): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  const w0 = texture(splat[0], uv()), w1 = texture(splat[1], uv());
  const ws = [w0.r, w0.g, w0.b, w0.a, w1.r, w1.g, w1.b, w1.a];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let col: any = vec3(0, 0, 0);
  s.layers.forEach((l, i) => {
    const tex = layerTex[i];
    const c = new THREE.Color(l.color);
    const layerCol = tex ? texture(tex, positionWorld.xz.div(float(l.tiling))).rgb : vec3(c.r, c.g, c.b);
    col = col.add(layerCol.mul(ws[i]!));
  });
  const n = mx_noise_float(positionWorld.xz.mul(0.35)).mul(0.08).add(mx_noise_float(positionWorld.xz.mul(0.04)).mul(0.1)).add(1);
  m.colorNode = vec4(col.mul(n), 1);
  void vec2;
  return m;
}

/** 按图层贴图 GUID 取贴图（缓存在 AssetLibrary 里） */
export async function layerTextures(s: WorldSettings, assets?: AssetLibrary): Promise<(THREE.Texture | null)[]> {
  return Promise.all(s.layers.map(async (l) => {
    if (!l.texture || !assets) return null;
    try {
      const t = await assets.texture(l.texture, true);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    } catch { return null; }
  }));
}