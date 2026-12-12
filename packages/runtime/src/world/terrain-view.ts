// 地形区块的网格和材质：高度网格（按距离 1/2/4 倍步长做 LOD，边缘加裙边防止裂缝），权重图混合最多 8 层（颜色或贴图）。
import * as THREE from 'three/webgpu';
import { float, mx_noise_float, positionWorld, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import { parseChunkKey, u16ToHeight, type TerrainChunk, type TerrainField, type WorldSettings } from '@aige/core';
import type { AssetLibrary } from '../assets';

/** 生成一个区块的网格：step = 1、2、4（采样间隔），skirt = 裙边下沉的米数 */
export function buildTerrainGeometry(s: WorldSettings, c: TerrainChunk, field: TerrainField, step = 1, skirt = 2): THREE.BufferGeometry {
  const [cx, cz] = parseChunkKey(c.key);
  const res = s.heightRes;
  const n = Math.floor((res - 1) / step) + 1;
  const sp = s.chunkSize / (res - 1);
  const ox = cx * s.chunkSize, oz = cz * s.chunkSize;
  const vcount = n * n + 4 * n;
  const pos = new Float32Array(vcount * 3), nor = new Float32Array(vcount * 3), uvs = new Float32Array(vcount * 2);
  let v = 0;
  const put = (i: number, j: number, dy: number) => {
    const x = ox + i * sp, z = oz + j * sp;
    const y = u16ToHeight(s, c.heights[j * res + i]!) - dy;
    pos[v * 3] = x - ox; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z - oz;
    const nn = field.normalAt(x, z);
    nor[v * 3] = nn[0]; nor[v * 3 + 1] = nn[1]; nor[v * 3 + 2] = nn[2];
    uvs[v * 2] = i / (res - 1); uvs[v * 2 + 1] = j / (res - 1);
    return v++;
  };
  for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) put(a * step, b * step, 0);
  const idx: number[] = [];
  for (let b = 0; b < n - 1; b++) for (let a = 0; a < n - 1; a++) {
    const p = b * n + a;
    idx.push(p, p + n, p + 1, p + 1, p + n, p + n + 1);
  }
  // 裙边：四条边各复制一圈向下沉的顶点
  const edges: [number, number][][] = [
    Array.from({ length: n }, (_, k) => [k, 0] as [number, number]),
    Array.from({ length: n }, (_, k) => [n - 1, k] as [number, number]),
    Array.from({ length: n }, (_, k) => [n - 1 - k, n - 1] as [number, number]),
    Array.from({ length: n }, (_, k) => [0, n - 1 - k] as [number, number]),
  ];
  for (const e of edges) {
    const base = v;
    for (const [a, b] of e) put(a * step, b * step, skirt);
    for (let k = 0; k < n - 1; k++) {
      const t0 = e[k]![1] * n + e[k]![0], t1 = e[k + 1]![1] * n + e[k + 1]![0];
      const s0 = base + k, s1 = base + k + 1;
      idx.push(t0, s0, t1, t1, s0, s1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setIndex(idx);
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