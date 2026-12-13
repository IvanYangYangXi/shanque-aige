// 导航网格烘焙的输入几何（docs/04 第 6 节）：地形三角形 + 静态碰撞体的盒子 + 植被阻挡。纯 TS，Core 和运行时都能用。
import type { EntityData } from '../scene';
import type { Vec3 } from '../schema';
import { compose, multiply, type Mat4 } from '../transform';
import { parseChunkKey, type WorldSettings } from './format';
import { FOLIAGE_STRIDE, type FoliageChunk } from './foliage';
import type { TerrainField } from './terrain';

export interface NavGeometry {
  positions: Float32Array;
  indices: Uint32Array;
  /** 统计 */
  terrainTriangles: number;
  obstacles: number;
  bounds: { min: Vec3; max: Vec3 };
}

/** 模型本地包围盒（与运行时 PhysicsOptions.boundsOf / SceneView.boundsOf 同语义，不含实体 Transform 缩放） */
export interface NavBounds { center: Vec3; size: Vec3 }

class Builder {
  pos: number[] = [];
  idx: number[] = [];
  min: Vec3 = [Infinity, Infinity, Infinity];
  max: Vec3 = [-Infinity, -Infinity, -Infinity];
  v(x: number, y: number, z: number): number {
    this.pos.push(x, y, z);
    if (x < this.min[0]) this.min[0] = x; if (y < this.min[1]) this.min[1] = y; if (z < this.min[2]) this.min[2] = z;
    if (x > this.max[0]) this.max[0] = x; if (y > this.max[1]) this.max[1] = y; if (z > this.max[2]) this.max[2] = z;
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  /** 按矩阵变换的单位盒（-0.5～0.5） */
  box(m: Mat4) {
    const base = this.pos.length / 3;
    for (let k = 0; k < 8; k++) {
      const x = (k & 1 ? 0.5 : -0.5), y = (k & 2 ? 0.5 : -0.5), z = (k & 4 ? 0.5 : -0.5);
      this.v(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!);
    }
    // 外法线朝外的 12 个三角形（recast 只看可行走面，朝向影响不大，但保持一致）
    const f = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    for (const [a, b, c, d] of f) { this.tri(base + a!, base + b!, base + c!); this.tri(base + a!, base + c!, base + d!); }
  }
}

function worldMatrices(entities: EntityData[]): Map<string, Mat4> {
  const byId = new Map(entities.map((e) => [e.id, e] as const));
  const out = new Map<string, Mat4>();
  const get = (e: EntityData, guard = 0): Mat4 => {
    const c = out.get(e.id);
    if (c) return c;
    const local = compose((e.components.Transform ?? {}) as never);
    const p = e.parent ? byId.get(e.parent) : undefined;
    const m = p && guard < 64 ? multiply(get(p, guard + 1), local) : local;
    out.set(e.id, m);
    return m;
  };
  for (const e of entities) get(e);
  return out;
}

/**
 * 生成烘焙输入。step 为地形取样间隔（米，默认 1）；静态碰撞体：带 Collider 且不是动态/运动学刚体的实体按盒子计入；
 * 植被：类型的 obstacleRadius > 0 时按 2r × 2r × 2.5m 的盒子计入。
 */
export function buildNavGeometry(s: WorldSettings | null, field: TerrainField | null, entities: EntityData[], foliage: Map<string, FoliageChunk> | null, step = 1, boundsOf?: (id: string) => NavBounds | undefined): NavGeometry {
  const b = new Builder();
  let terrainTriangles = 0;
  if (s && field) {
    const n = Math.max(1, Math.round(s.chunkSize / step));
    const st = s.chunkSize / n;
    for (const k of s.chunks) {
      const [cx, cz] = parseChunkKey(k);
      const base = b.pos.length / 3;
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        const x = cx * s.chunkSize + i * st, z = cz * s.chunkSize + j * st;
        b.v(x, field.heightAt(x, z), z);
      }
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const a = base + j * (n + 1) + i, c = a + n + 1;
        // 逆时针（从上往下看）：recast 要求可行走面朝上
        b.tri(a, c, a + 1); b.tri(a + 1, c, c + 1);
        terrainTriangles += 2;
      }
    }
  }
  let obstacles = 0;
  const mats = worldMatrices(entities);
  for (const e of entities) {
    const col = e.components.Collider as { shape?: string; size?: Vec3; offset?: Vec3; sensor?: boolean } | undefined;
    if (!col || col.sensor) continue;
    const rb = e.components.RigidBody as { type?: string } | undefined;
    if (rb && rb.type !== 'fixed') continue;
    const prim = e.components.Primitive as { shape?: string; size?: Vec3 } | undefined;
    let size: Vec3 = col.shape === 'auto' || !col.shape ? (prim?.size ?? [1, 1, 1]) : (col.size ?? [1, 1, 1]);
    let off: Vec3 = col.offset ?? [0, 0, 0];
    // Collider(auto) + Model 且没有 Primitive：运行时物理按模型包围盒生成盒，烘焙必须用同一语义，
    // 否则「白盒换正式模型」后烘焙得到的几何还是 1m 立方体（可行走面积 0m²）。
    if ((col.shape === 'auto' || !col.shape) && !prim && e.components.Model && boundsOf) {
      const b = boundsOf(e.id);
      if (b) {
        size = b.size;
        // 世界矩阵里已经含实体缩放，offset 保持在实体本地空间（物理侧的 body 不带缩放，才显式乘 tr.scale）
        off = [off[0] + b.center[0], off[1] + b.center[1], off[2] + b.center[2]];
      }
    }
    const m = multiply(mats.get(e.id)!, compose({ pos: off, scale: size }));
    b.box(m);
    obstacles++;
  }
  if (s && foliage) {
    const rad = new Map(s.foliage.filter((f) => f.obstacleRadius > 0).map((f) => [f.id, f.obstacleRadius] as const));
    for (const c of foliage.values()) for (const [id, a] of Object.entries(c)) {
      const r = rad.get(id);
      if (!r) continue;
      for (let i = 0; i < a.length; i += FOLIAGE_STRIDE) {
        const sc = a[i + 4]!;
        b.box(compose({ pos: [a[i]!, a[i + 1]! + 1.25, a[i + 2]!], scale: [2 * r * sc, 2.5, 2 * r * sc] }));
        obstacles++;
      }
    }
  }
  return { positions: new Float32Array(b.pos), indices: new Uint32Array(b.idx), terrainTriangles, obstacles, bounds: { min: b.min, max: b.max } };
}
