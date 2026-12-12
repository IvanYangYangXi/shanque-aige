// 植被：按区块存实例（foliage/x_z.json），批量布置规则（docs/07 foliage_scatter）。
import { Rng } from '../ecs';
import { roundNumber } from '../json';
import { chunkOfPoint, FOLIAGE_FORMAT, parseChunkKey, type WorldSettings } from './format';
import { chunksInRect, type Rect, type TerrainField } from './terrain';

/** 每个实例 5 个数：x, y, z, 绕 Y 旋转（度）, 缩放 */
export const FOLIAGE_STRIDE = 5;

/** 一个区块的植被：类型 id → 紧凑数组。实例顺序是随机的，运行时按距离只画前 N 个实现“远处变稀” */
export type FoliageChunk = Record<string, number[]>;

export interface FoliageFile {
  format: typeof FOLIAGE_FORMAT;
  chunk: [number, number];
  types: FoliageChunk;
}

export function foliageToFile(key: string, c: FoliageChunk): FoliageFile {
  const types: FoliageChunk = {};
  for (const id of Object.keys(c).sort()) if (c[id]!.length) types[id] = c[id]!.map((v, i) => (i % FOLIAGE_STRIDE === 4 ? Math.round(v * 1000) / 1000 : i % FOLIAGE_STRIDE === 3 ? Math.round(v) : Math.round(v * 100) / 100));
  return { format: FOLIAGE_FORMAT, chunk: parseChunkKey(key), types };
}

export function foliageFromFile(raw: unknown): FoliageChunk {
  const f = raw as Partial<FoliageFile>;
  const out: FoliageChunk = {};
  for (const [id, arr] of Object.entries(f?.types ?? {})) if (Array.isArray(arr)) out[id] = arr.map(Number);
  return out;
}

export function foliageCount(c: FoliageChunk | undefined, type?: string): number {
  if (!c) return 0;
  let n = 0;
  for (const [id, a] of Object.entries(c)) if (!type || id === type) n += a.length / FOLIAGE_STRIDE;
  return n;
}

export interface ScatterRule {
  /** 植被类型 id（必须在 settings.world.foliage 里） */
  type: string;
  /** 每平方米株数，例如树 0.02、灌木 0.1、草 2 */
  density: number;
  /** 区域：矩形 { min: [x, z], max: [x, z] }；不传为整个世界 */
  region?: { min: [number, number]; max: [number, number] };
  /** 多边形区域（XZ 平面上的顶点），和 region 同时给时取交集 */
  polygon?: [number, number][];
  /** 坡度范围（度） */
  slope?: [number, number];
  /** 高度范围（米） */
  height?: [number, number];
  /** 只在某个图层权重 ≥ min 的地方 */
  layer?: { index: number; min: number };
  /** 同类型实例之间的最小间距（米） */
  minSpacing?: number;
  /** 缩放范围，默认用类型的设置 */
  scale?: [number, number];
  seed?: number;
}

export function pointInPolygon(x: number, z: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

export function ruleRect(s: WorldSettings, r: { region?: ScatterRule['region']; polygon?: [number, number][] }, world: { min: [number, number]; max: [number, number] }): Rect {
  let x0 = world.min[0], z0 = world.min[1], x1 = world.max[0], z1 = world.max[1];
  if (r.region) { x0 = Math.max(x0, Math.min(r.region.min[0], r.region.max[0])); z0 = Math.max(z0, Math.min(r.region.min[1], r.region.max[1])); x1 = Math.min(x1, Math.max(r.region.min[0], r.region.max[0])); z1 = Math.min(z1, Math.max(r.region.min[1], r.region.max[1])); }
  if (r.polygon?.length) { x0 = Math.max(x0, Math.min(...r.polygon.map((p) => p[0]))); x1 = Math.min(x1, Math.max(...r.polygon.map((p) => p[0]))); z0 = Math.max(z0, Math.min(...r.polygon.map((p) => p[1]))); z1 = Math.min(z1, Math.max(...r.polygon.map((p) => p[1]))); }
  void s;
  return { x0, z0, x1, z1 };
}

export interface ScatterStats { candidates: number; placed: number; rejected: { slope: number; height: number; layer: number; spacing: number; outside: number } }

/**
 * 按规则布置植被。get/mutable 访问区块植被；结果按区块写入（追加），返回统计和被修改的区块。
 * 候选点用抖动网格生成（格子边长 = 1/√density），再按坡度、高度、图层、最小间距过滤；同一种子结果相同。
 */
export function scatterFoliage(field: TerrainField, rule: ScatterRule, world: { min: [number, number]; max: [number, number] }, get: (key: string) => FoliageChunk | undefined, mutable: (key: string) => FoliageChunk): { stats: ScatterStats; chunks: string[] } {
  const s = field.s;
  const rect = ruleRect(s, rule, world);
  const stats: ScatterStats = { candidates: 0, placed: 0, rejected: { slope: 0, height: 0, layer: 0, spacing: 0, outside: 0 } };
  if (rect.x1 <= rect.x0 || rect.z1 <= rect.z0 || !(rule.density > 0)) return { stats, chunks: [] };
  const type = s.foliage.find((f) => f.id === rule.type)!;
  const rng = new Rng((rule.seed ?? 1) * 7919 + 13);
  const cell = 1 / Math.sqrt(rule.density);
  const spacing = Math.max(0, rule.minSpacing ?? 0);
  const scale = rule.scale ?? type.scale;
  // 空间哈希：已有的同类型实例和本次放下的
  const hcell = Math.max(spacing, 0.5);
  const grid = new Map<string, [number, number][]>();
  const hk = (x: number, z: number) => Math.floor(x / hcell) + ',' + Math.floor(z / hcell);
  const addPt = (x: number, z: number) => { const k = hk(x, z); (grid.get(k) ?? grid.set(k, []).get(k)!).push([x, z]); };
  if (spacing > 0) {
    for (const k of chunksInRect(s, { x0: rect.x0 - spacing, z0: rect.z0 - spacing, x1: rect.x1 + spacing, z1: rect.z1 + spacing })) {
      const a = get(k)?.[rule.type];
      if (a) for (let i = 0; i < a.length; i += FOLIAGE_STRIDE) addPt(a[i]!, a[i + 2]!);
    }
  }
  const tooClose = (x: number, z: number) => {
    const gx = Math.floor(x / hcell), gz = Math.floor(z / hcell);
    const r = Math.ceil(spacing / hcell);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) for (const p of grid.get((gx + dx) + ',' + (gz + dz)) ?? []) if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < spacing * spacing) return true;
    return false;
  };
  const have = new Set(s.chunks);
  const touched = new Set<string>();
  for (let z = rect.z0; z < rect.z1; z += cell) for (let x = rect.x0; x < rect.x1; x += cell) {
    const px = x + rng.next() * cell, pz = z + rng.next() * cell;
    const rot = rng.next() * 360, sc = scale[0] + rng.next() * (scale[1] - scale[0]);
    stats.candidates++;
    if (px >= rect.x1 || pz >= rect.z1 || (rule.polygon?.length && !pointInPolygon(px, pz, rule.polygon))) { stats.rejected.outside++; continue; }
    const key = chunkOfPoint(s, px, pz);
    if (!have.has(key)) { stats.rejected.outside++; continue; }
    if (rule.slope) { const sl = field.slopeAt(px, pz); if (sl < rule.slope[0] || sl > rule.slope[1]) { stats.rejected.slope++; continue; } }
    const y = field.heightAt(px, pz);
    if (rule.height && (y < rule.height[0] || y > rule.height[1])) { stats.rejected.height++; continue; }
    if (rule.layer && field.layerWeight(px, pz, rule.layer.index) < rule.layer.min) { stats.rejected.layer++; continue; }
    if (spacing > 0) { if (tooClose(px, pz)) { stats.rejected.spacing++; continue; } addPt(px, pz); }
    const c = mutable(key);
    (c[rule.type] ??= []).push(roundNumber(px), roundNumber(y), roundNumber(pz), Math.round(rot), Math.round(sc * 1000) / 1000);
    touched.add(key);
    stats.placed++;
  }
  for (const k of touched) shuffleType(mutable(k), rule.type, k);
  return { stats, chunks: [...touched] };
}

/** 打乱一个区块里某类型的实例顺序（确定性），保证“只画前 N 个”时分布均匀 */
export function shuffleType(c: FoliageChunk, type: string, key: string): void {
  const a = c[type];
  if (!a) return;
  const n = a.length / FOLIAGE_STRIDE;
  let seed = 0;
  for (const ch of key + type) seed = (seed * 31 + ch.charCodeAt(0)) | 0;
  const rng = new Rng(seed);
  const tmp = new Array<number>(FOLIAGE_STRIDE);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    for (let k = 0; k < FOLIAGE_STRIDE; k++) { tmp[k] = a[i * FOLIAGE_STRIDE + k]!; a[i * FOLIAGE_STRIDE + k] = a[j * FOLIAGE_STRIDE + k]!; a[j * FOLIAGE_STRIDE + k] = tmp[k]!; }
  }
}

/** 擦除区域内的植被（types 为空表示所有类型），返回删除数量和被修改的区块 */
export function eraseFoliage(s: WorldSettings, rect: Rect, polygon: [number, number][] | undefined, types: string[] | undefined, get: (key: string) => FoliageChunk | undefined, mutable: (key: string) => FoliageChunk): { removed: number; chunks: string[] } {
  let removed = 0;
  const chunks: string[] = [];
  for (const k of chunksInRect(s, rect)) {
    const cur = get(k);
    if (!cur) continue;
    let changed = false;
    for (const id of Object.keys(cur)) {
      if (types?.length && !types.includes(id)) continue;
      const a = cur[id]!;
      const keep: number[] = [];
      for (let i = 0; i < a.length; i += FOLIAGE_STRIDE) {
        const x = a[i]!, z = a[i + 2]!;
        const inside = x >= rect.x0 && x <= rect.x1 && z >= rect.z0 && z <= rect.z1 && (!polygon?.length || pointInPolygon(x, z, polygon));
        if (inside) { removed++; changed = true; } else for (let q = 0; q < FOLIAGE_STRIDE; q++) keep.push(a[i + q]!);
      }
      if (changed) mutable(k)[id] = keep;
    }
    if (changed) chunks.push(k);
  }
  return { removed, chunks };
}

/** 地形改动后，把区块内植被的 y 贴回地面 */
export function reprojectFoliage(field: TerrainField, c: FoliageChunk): boolean {
  let changed = false;
  for (const a of Object.values(c)) for (let i = 0; i < a.length; i += FOLIAGE_STRIDE) {
    const y = roundNumber(field.heightAt(a[i]!, a[i + 2]!));
    if (Math.abs(y - a[i + 1]!) > 1e-3) { a[i + 1] = y; changed = true; }
  }
  return changed;
}
