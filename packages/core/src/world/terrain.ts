// 地形数据与笔刷（docs/03 第 4.3 节、docs/05 第 6 节）。纯 TS：Core、编辑器预览、运行时共用。
// 高度：每块 129～513 边长的 16 位采样（64m 区块时每格 0.5m，边缘和相邻区块共用）；权重：每块 256×256，每张 RGBA 4 层，最多 4 张（16 层）。
import { MAX_LAYERS, chunkKey, parseChunkKey, type WorldSettings } from './format';

/** 旧高度图加载时双线性细分。端点包含两侧边界，原高度值在新网格中保持不变。 */
export function refineHeights(src: Uint16Array, res: number): Uint16Array {
  const n = Math.sqrt(src.length);
  if (n === res) return src;
  const factor = (res - 1) / (n - 1);
  if (!Number.isInteger(n) || !Number.isInteger(factor) || factor < 1) throw new Error('地形高度图尺寸不兼容');
  const dst = new Uint16Array(res * res);
  for (let z = 0; z < res; z++) {
    const row = Math.floor(z / factor) * n, next = Math.min(row + n, src.length - n);
    const v = (z % factor) / factor;
    for (let x = 0; x < res; x++) {
      const i = Math.floor(x / factor), j = Math.min(i + 1, n - 1), u = (x % factor) / factor;
      const a = src[row + i]! * (1 - u) + src[row + j]! * u;
      const b = src[next + i]! * (1 - u) + src[next + j]! * u;
      dst[z * res + x] = Math.round(a * (1 - v) + b * v);
    }
  }
  return dst;
}

export type SplatMaps = [Uint8Array, Uint8Array, Uint8Array, Uint8Array];

/** 不可变的分层快照。笔刷记录 [索引,增量]，道路记录 [索引,目标高度,权重]。 */
export interface HeightStack { base:Uint16Array; patches:Record<string,number[]> }
export class TerrainChunk {
  stack?:HeightStack;
  /** 线性 RGB 乘色，白色保持材质原色。仅绘色后分配。 */
  tint?: Uint8Array;
  readonly splat: SplatMaps;
  constructor(
    readonly key: string,
    readonly heights: Uint16Array,
    /** 4 张 RGBA 权重图，每张 splatRes² × 4 字节 */
    maps: SplatMaps | [Uint8Array, Uint8Array],
  ) {
    this.splat = maps.length === 4 ? maps : [maps[0], maps[1], new Uint8Array(maps[0].length), new Uint8Array(maps[0].length)];
  }

  static flat(key: string, s: WorldSettings, height = 0): TerrainChunk {
    const h = new Uint16Array(s.heightRes * s.heightRes).fill(heightToU16(s, height));
    const a = new Uint8Array(s.splatRes * s.splatRes * 4);
    for (let i = 0; i < a.length; i += 4) a[i] = 255;
    return new TerrainChunk(key, h, [a, new Uint8Array(s.splatRes * s.splatRes * 4)]);
  }

  clone(tintOnly = false): TerrainChunk {
    // 乘色预览不修改高度和权重，避免每次拖动复制约 1 MiB。
    const copy = tintOnly ? new TerrainChunk(this.key, this.heights, this.splat)
      : new TerrainChunk(this.key, this.heights.slice(), this.splat.map(map => map.slice()) as SplatMaps);
    copy.stack = this.stack;
    copy.tint = this.tint?.slice();
    return copy;
  }

  get coords(): [number, number] { return parseChunkKey(this.key); }
}

export function heightToU16(s: Pick<WorldSettings, 'heightRange'>, h: number): number {
  const [a, b] = s.heightRange;
  return Math.max(0, Math.min(65535, Math.round(((h - a) / (b - a)) * 65535)));
}

export function u16ToHeight(s: Pick<WorldSettings, 'heightRange'>, v: number): number {
  const [a, b] = s.heightRange;
  return a + (v / 65535) * (b - a);
}

/** 跨区块读取地形：高度（双线性）、法线、坡度、图层权重 */
export class TerrainField {
  constructor(readonly s: WorldSettings, readonly get: (key: string) => TerrainChunk | undefined) {}

  get step(): number { return this.s.chunkSize / (this.s.heightRes - 1); }

  /** 取采样点高度（全局采样坐标），落在缺失区块时返回 null */
  sample(gi: number, gj: number): number | null {
    const n = this.s.heightRes - 1;
    let cx = Math.floor(gi / n), cz = Math.floor(gj / n);
    let i = gi - cx * n, j = gj - cz * n;
    let c = this.get(chunkKey(cx, cz));
    if (!c) {
      // 落在区块的起始边上：也可以从左/下邻块的末尾边取
      if (i === 0 && (c = this.get(chunkKey(cx - 1, cz)))) { cx--; i = n; }
      else if (j === 0 && (c = this.get(chunkKey(cx, cz - 1)))) { cz--; j = n; }
      else if (i === 0 && j === 0 && (c = this.get(chunkKey(cx - 1, cz - 1)))) { i = n; j = n; }
      else return null;
    }
    return u16ToHeight(this.s, c.heights[j * this.s.heightRes + i]!);
  }

  heightAt(x: number, z: number): number {
    const st = this.step;
    const fx = x / st, fz = z / st;
    const i0 = Math.floor(fx), j0 = Math.floor(fz);
    const tx = fx - i0, tz = fz - j0;
    const h00 = this.sample(i0, j0), h10 = this.sample(i0 + 1, j0), h01 = this.sample(i0, j0 + 1), h11 = this.sample(i0 + 1, j0 + 1);
    const any = h00 ?? h10 ?? h01 ?? h11;
    if (any === null) return 0;
    const a = h00 ?? any, b = h10 ?? any, c = h01 ?? any, d = h11 ?? any;
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }

  normalAt(x: number, z: number): [number, number, number] {
    const e = this.step;
    const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const nx = -dx, ny = 2 * e, nz = -dz;
    const l = Math.hypot(nx, ny, nz);
    return [nx / l, ny / l, nz / l];
  }

  /** 坡度（度） */
  slopeAt(x: number, z: number): number {
    return (Math.acos(Math.min(1, this.normalAt(x, z)[1])) * 180) / Math.PI;
  }

  /** 图层权重 0～1 */
  layerWeight(x: number, z: number, layer: number): number {
    const s = this.s;
    const cx = Math.floor(x / s.chunkSize), cz = Math.floor(z / s.chunkSize);
    const c = this.get(chunkKey(cx, cz));
    if (!c || !Number.isInteger(layer) || layer < 0 || layer >= MAX_LAYERS) return 0;
    const r = s.splatRes;
    const i = Math.min(r - 1, Math.max(0, Math.floor(((x - cx * s.chunkSize) / s.chunkSize) * r)));
    const j = Math.min(r - 1, Math.max(0, Math.floor(((z - cz * s.chunkSize) / s.chunkSize) * r)));
    return c.splat[layer >> 2]![(j * r + i) * 4 + (layer & 3)]! / 255;
  }
}

export type TerrainOpKind = 'raise' | 'lower' | 'smooth' | 'flatten' | 'set' | 'noise' | 'paint' | 'tint';

export interface TerrainOp {
  op: TerrainOpKind;
  /** 圆形笔刷中心 [x, z]；可以给多个点（一笔），沿点依次作用 */
  center?: [number, number];
  points?: [number, number][];
  radius?: number;
  /** 矩形区域 { min: [x, z], max: [x, z] }，代替圆形笔刷 */
  region?: { min: [number, number]; max: [number, number] };
  /** 0～1：平滑、压平、绘制的力度 */
  strength?: number;
  /** 0～1：笔刷边缘衰减所占半径的比例（0 硬边，1 从中心开始衰减） */
  falloff?: number;
  /** raise / lower / noise 的幅度（米） */
  amount?: number;
  /** flatten / set 的目标高度（米）；flatten 不传时取笔刷中心当前高度 */
  height?: number;
  /** paint 的图层序号（0～15） */
  layer?: number;
  /** tint 使用的 sRGB 颜色，白色为中性 */
  color?: string;
  /** paint 可选坡度闭区间（度） */
  slope?: [number, number];
  /** noise 的特征尺寸（米）和种子 */
  scale?: number;
  seed?: number;
}

export interface Rect { x0: number; z0: number; x1: number; z1: number }

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 笔刷权重：点 (x, z) 在一次作用里受影响的程度 0～1 */
export function brushWeight(op: TerrainOp, cx: number, cz: number, x: number, z: number): number {
  const falloff = Math.max(0, Math.min(1, op.falloff ?? 0.5));
  if (op.region) {
    const { min, max } = op.region;
    const d = Math.min(x - min[0], max[0] - x, z - min[1], max[1] - z);
    if (d < 0) return 0;
    const margin = falloff * Math.min(max[0] - min[0], max[1] - min[1]) * 0.5;
    return margin <= 0 ? 1 : smoothstep(0, margin, d);
  }
  const r = op.radius ?? 5;
  const d = Math.hypot(x - cx, z - cz);
  if (d >= r) return 0;
  const inner = r * (1 - falloff);
  return d <= inner ? 1 : 1 - smoothstep(inner, r, d);
}

export function opBounds(op: TerrainOp): Rect {
  if (op.region) return { x0: Math.min(op.region.min[0], op.region.max[0]), z0: Math.min(op.region.min[1], op.region.max[1]), x1: Math.max(op.region.min[0], op.region.max[0]), z1: Math.max(op.region.min[1], op.region.max[1]) };
  const r = op.radius ?? 5;
  const pts = op.points?.length ? op.points : [op.center ?? [0, 0]];
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p[0] - r); z0 = Math.min(z0, p[1] - r); x1 = Math.max(x1, p[0] + r); z1 = Math.max(z1, p[1] + r); }
  return { x0, z0, x1, z1 };
}

/** 和矩形相交的区块（只返回已存在的） */
export function chunksInRect(s: WorldSettings, r: Rect): string[] {
  const out: string[] = [];
  const have = new Set(s.chunks);
  for (let cz = Math.floor(r.z0 / s.chunkSize); cz <= Math.floor(r.z1 / s.chunkSize); cz++)
    for (let cx = Math.floor(r.x0 / s.chunkSize); cx <= Math.floor(r.x1 / s.chunkSize); cx++) {
      const k = chunkKey(cx, cz);
      if (have.has(k)) out.push(k);
    }
  return out;
}

// ---- 值噪声（确定性，带种子） ----
function hash2(i: number, j: number, seed: number): number {
  let h = (i * 374761393 + j * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function valueNoise(x: number, z: number, seed: number): number {
  const i = Math.floor(x), j = Math.floor(z);
  const tx = x - i, tz = z - j;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const a = hash2(i, j, seed), b = hash2(i + 1, j, seed), c = hash2(i, j + 1, seed), d = hash2(i + 1, j + 1, seed);
  return (a * (1 - sx) + b * sx) * (1 - sz) + (c * (1 - sx) + d * sx) * sz;
}
/** 分形噪声，返回约 -1～1 */
export function fbm(x: number, z: number, seed: number, octaves = 4): number {
  let v = 0, amp = 0.5, f = 1, norm = 0;
  for (let o = 0; o < octaves; o++) { v += amp * (valueNoise(x * f, z * f, seed + o * 17) * 2 - 1); norm += amp; amp *= 0.5; f *= 2; }
  return v / norm;
}

/**
 * 执行一个地形操作。mutable(key) 返回可以修改的区块（调用方负责事先备份用于撤销）。
 * 所有新值都先根据修改前的数据算好再统一写入，所以相邻区块共用的边缘采样结果一致、平滑也不受遍历顺序影响。
 * 返回被修改的区块。
 */
export function applyTerrainOp(field: TerrainField, op: TerrainOp, mutable: (key: string) => TerrainChunk): string[] {
  const s = field.s;
  const bounds = opBounds(op);
  const keys = chunksInRect(s, bounds);
  if (!keys.length) return [];
  // 一笔的点之间按半径的一半插值，稀疏的点（例如 agent 给的路线）也能连成连续的笔画
  const pts: [number, number][] = op.region ? [[0, 0]] : op.points?.length ? densify(op.points, Math.max(0.25, (op.radius ?? 5) * 0.5)) : [op.center ?? [0, 0]];
  const strength = Math.max(0, Math.min(1, op.strength ?? 0.5));
  if (op.op === 'paint' || op.op === 'tint') {
    const rgb = op.op === 'tint' ? [1, 3, 5].map(i => {
      const v = parseInt((op.color ?? '#ffffff').slice(i, i + 2), 16) / 255;
      return Math.round(255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    }) : null;
    const layer = Math.max(0, Math.min(MAX_LAYERS - 1, Math.floor(op.layer ?? 0)));
    const r = s.splatRes;
    for (const k of keys) {
      const [cx, cz] = parseChunkKey(k);
      const c = mutable(k);
      const ox = cx * s.chunkSize, oz = cz * s.chunkSize, tex = s.chunkSize / r;
      const i0 = Math.max(0, Math.floor((bounds.x0 - ox) / tex)), i1 = Math.min(r - 1, Math.ceil((bounds.x1 - ox) / tex));
      const j0 = Math.max(0, Math.floor((bounds.z0 - oz) / tex)), j1 = Math.min(r - 1, Math.ceil((bounds.z1 - oz) / tex));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = ox + (i + 0.5) * tex, z = oz + (j + 0.5) * tex;
        let w = 0;
        for (const p of pts) w = Math.max(w, brushWeight(op, p[0], p[1], x, z));
        if (w <= 0) continue;
        if (op.slope) {
          const slope = paintSlope(s, c, i, j);
          if (slope < op.slope[0] || slope > op.slope[1]) continue;
        }
        const offset = (j * r + i) * 4, mix = Math.min(1, strength * w);
        if (!rgb) paintTexel(c, offset, layer, mix);
        else if (mix > 0) {
          const tint = c.tint ??= new Uint8Array(r * r * 4).fill(255);
          for (let channel = 0; channel < 3; channel++) {
            const p = offset + channel;
            tint[p] = Math.round(tint[p]! * (1 - mix) + rgb[channel]! * mix);
          }
        }
      }
    }
    return keys;
  }
  const res = s.heightRes, st = field.step;
  // 仅平滑需要读取邻点的旧值。按块暂存，避免整图操作创建数百万个临时对象。
  const writes = new Map<TerrainChunk, Uint16Array>();
  let flatTarget = op.height;
  if (op.op === 'flatten' && flatTarget === undefined) {
    const p = op.region ? [(bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2] : pts[0]!;
    flatTarget = field.heightAt(p[0]!, p[1]!);
  }
  const amount = op.amount ?? 1;
  for (const k of keys) {
    const [cx, cz] = parseChunkKey(k);
    const c = mutable(k);
    const target = op.op === 'smooth' ? c.heights.slice() : c.heights;
    if (target !== c.heights) writes.set(c, target);
    const ox = cx * s.chunkSize, oz = cz * s.chunkSize;
    const i0 = Math.max(0, Math.floor((bounds.x0 - ox) / st)), i1 = Math.min(res - 1, Math.ceil((bounds.x1 - ox) / st));
    const j0 = Math.max(0, Math.floor((bounds.z0 - oz) / st)), j1 = Math.min(res - 1, Math.ceil((bounds.z1 - oz) / st));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = ox + i * st, z = oz + j * st;
      let w = 0;
      for (const p of pts) w = Math.max(w, brushWeight(op, p[0], p[1], x, z));
      if (w <= 0) continue;
      const gi = cx * (res - 1) + i, gj = cz * (res - 1) + j;
      const h = u16ToHeight(s, c.heights[j * res + i]!);
      let nh = h;
      switch (op.op) {
        case 'raise': nh = h + amount * w; break;
        case 'lower': nh = h - amount * w; break;
        case 'set': nh = h + ((op.height ?? 0) - h) * w; break;
        case 'flatten': nh = h + (flatTarget! - h) * strength * w; break;
        case 'noise': nh = h + fbm(x / (op.scale ?? 16), z / (op.scale ?? 16), op.seed ?? 1) * amount * w; break;
        case 'smooth': {
          let sum = 0, n = 0;
          for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) { const v = field.sample(gi + di, gj + dj); if (v !== null) { sum += v; n++; } }
          nh = h + (sum / n - h) * strength * w;
          break;
        }
      }
      target[j * res + i] = heightToU16(s, nh);
    }
  }
  for (const [chunk, data] of writes) chunk.heights.set(data);
  return keys;
}

function densify(points: [number, number][], spacing: number): [number, number][] {
  const out: [number, number][] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const n = Math.min(512, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

// 权重像素中心落在块内，用所在高度格的双线性曲面梯度。
// 只读四角，世界边缘不会把缺失区块误当作零海拔。
function paintSlope(s: WorldSettings, c: TerrainChunk, i: number, j: number): number {
  const r = s.heightRes, scale = (r - 1) / s.splatRes;
  const x = (i + 0.5) * scale, z = (j + 0.5) * scale;
  const a = Math.floor(x), b = Math.floor(z), p = b * r + a;
  const tx = x - a, tz = z - b, h = c.heights;
  const h00 = h[p]!, h10 = h[p + 1]!, h01 = h[p + r]!, h11 = h[p + r + 1]!;
  const dx = (1 - tz) * (h10 - h00) + tz * (h11 - h01);
  const dz = (1 - tx) * (h01 - h00) + tx * (h11 - h10);
  const unit = (s.heightRange[1] - s.heightRange[0]) * (r - 1) / (65535 * s.chunkSize);
  return Math.atan(Math.sqrt(dx * dx + dz * dz) * unit) * 180 / Math.PI;
}

/** 保留所有可编辑权重。累计舍入使 16 个通道的和始终为 255。 */
function paintTexel(c: TerrainChunk, o: number, layer: number, t: number): void {
  let sum = 0, rounded = 0;
  for (let l = 0; l < MAX_LAYERS; l++) {
    const map = c.splat[l >> 2]!, p = o + (l & 3);
    sum += map[p]! * (1 - t) + (l === layer ? 255 * t : 0);
    const next = Math.round(sum);
    map[p] = next - rounded;
    rounded = next;
  }
}

/**
 * 导入高度图：把 0～1 的灰度图双线性重采样到区域内的所有高度采样上。
 * region 默认整个世界；range 是灰度 0 和 1 对应的高度（米）。
 */
export function importHeightmap(field: TerrainField, gray: Float32Array, w: number, h: number, region: Rect, range: [number, number], mutable: (key: string) => TerrainChunk): string[] {
  const s = field.s;
  const keys = chunksInRect(s, region);
  const res = s.heightRes, st = field.step;
  const sampleImg = (u: number, v: number) => {
    const fx = Math.max(0, Math.min(w - 1, u * (w - 1))), fy = Math.max(0, Math.min(h - 1, v * (h - 1)));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    return (gray[y0 * w + x0]! * (1 - tx) + gray[y0 * w + x1]! * tx) * (1 - ty) + (gray[y1 * w + x0]! * (1 - tx) + gray[y1 * w + x1]! * tx) * ty;
  };
  for (const k of keys) {
    const [cx, cz] = parseChunkKey(k);
    const c = mutable(k);
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const x = cx * s.chunkSize + i * st, z = cz * s.chunkSize + j * st;
      if (x < region.x0 - 1e-6 || x > region.x1 + 1e-6 || z < region.z0 - 1e-6 || z > region.z1 + 1e-6) continue;
      const g = sampleImg((x - region.x0) / (region.x1 - region.x0 || 1), (z - region.z0) / (region.z1 - region.z0 || 1));
      c.heights[j * res + i] = heightToU16(s, range[0] + g * (range[1] - range[0]));
    }
  }
  return keys;
}

/** 区块的高度范围（米），用于包围盒和统计 */
export function chunkHeightRange(s: WorldSettings, c: TerrainChunk): [number, number] {
  let a = 65535, b = 0;
  for (const v of c.heights) { if (v < a) a = v; if (v > b) b = v; }
  return [u16ToHeight(s, a), u16ToHeight(s, b)];
}