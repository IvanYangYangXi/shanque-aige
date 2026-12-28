// 大场景（分块）格式：docs/03 第 4.3 节。scene.json 的 settings.world 记录区块尺寸、区块索引、地形图层、植被类型、流式半径和导航参数。
import type { EntityData, SceneDoc } from '../scene';

export const WORLD_FORMAT = 'aige.world/1';
export const CHUNK_FORMAT = 'aige.chunk/1';
export const FOLIAGE_FORMAT = 'aige.foliage/1';
export const DEFAULT_CHUNK_SIZE = 256;
export const HEIGHT_RES = 129;

/** 每格不超过 0.5 米。按二倍细分，保留旧网格采样点和各档 LOD 的公共边。 */
export function terrainHeightRes(chunkSize: number): number {
  return chunkSize <= 64 ? HEIGHT_RES : chunkSize <= 128 ? 257 : 513;
}
export const SPLAT_RES = 256;
export const MAX_LAYERS = 16;

export interface TerrainLayer {
  name: string;
  /** 没有贴图时的颜色 */
  color: string;
  /** 贴图资产 GUID（可选） */
  texture: string | null;
  /** RG 切线空间法线，B 粗糙度，A 环境遮蔽 */
  packed?: string | null;
  /** 贴图每米重复次数的倒数：一张贴图覆盖多少米 */
  tiling: number;
}

/** 内置植被网格（不依赖资产即可使用）；model 不为空时用模型资产 */
export const FOLIAGE_MESHES = ['tree', 'pine', 'bush', 'grass', 'rock', 'flower'] as const;
export type FoliageMesh = (typeof FOLIAGE_MESHES)[number];

export interface FoliageType {
  id: string;
  name: string;
  mesh: FoliageMesh;
  model: string | null;
  material?: string | null;
  color: string;
  /** 随机缩放范围 */
  scale: [number, number];
  castShadow: boolean;
  /** 超过这个距离（米）不显示 */
  cullDistance: number;
  /** 从这个距离开始按比例减少实例数（远处变稀疏，直到 cullDistance 为 0） */
  fadeStart: number;
  /** 超过这个距离用低模 */
  lodDistance: number;
  /** 对导航和物理的阻挡半径（米），0 表示不阻挡（草、花） */
  obstacleRadius: number;
}

export interface HeightLayer {id:string; name:string; visible:boolean; opacity:number; owner?:string; detached?:boolean}

export interface WorldSettings {
  heightLayers?:HeightLayer[];
  format: typeof WORLD_FORMAT;
  chunkSize: number;
  heightRes: number;
  splatRes: number;
  /** 16 位高度值 0～65535 对应的米数范围 */
  heightRange: [number, number];
  /** 区块索引："x_z" */
  chunks: string[];
  layers: TerrainLayer[];
  foliage: FoliageType[];
  streaming: { loadRadius: number; unloadRadius: number };
  nav: NavSettings;
}

export interface NavSettings {
  cellSize: number;
  cellHeight: number;
  agentRadius: number;
  agentHeight: number;
  agentMaxClimb: number;
  agentMaxSlope: number;
  /** 导航 Tile 的边长（米），最多 64 个体素（cellSize × 64） */
  tileSize: number;
}

/** TileCache 的 Tile 最多 64×64 个体素（再大 recast 会构建失败），默认 0.25m × 64 = 16m，区块（64m）正好 4×4 个 Tile */
export const DEFAULT_NAV: NavSettings = { cellSize: 0.25, cellHeight: 0.2, agentRadius: 0.4, agentHeight: 1.8, agentMaxClimb: 0.5, agentMaxSlope: 40, tileSize: 16 };

export const DEFAULT_LAYERS: TerrainLayer[] = [
  { name: '草地', color: '#5b7f3a', texture: null, tiling: 4 },
  { name: '泥土', color: '#7a5f43', texture: null, tiling: 4 },
  { name: '岩石', color: '#7c7c78', texture: null, tiling: 6 },
  { name: '沙地', color: '#c8b48a', texture: null, tiling: 4 },
];

export function defaultFoliageType(id: string, mesh: FoliageMesh, over: Partial<FoliageType> = {}): FoliageType {
  const base: Record<FoliageMesh, Partial<FoliageType>> = {
    tree: { color: '#3f6b2a', scale: [0.8, 1.3], cullDistance: 220, fadeStart: 150, lodDistance: 60, obstacleRadius: 0.4 },
    pine: { color: '#2f5a32', scale: [0.8, 1.4], cullDistance: 220, fadeStart: 150, lodDistance: 60, obstacleRadius: 0.4 },
    bush: { color: '#4d7a33', scale: [0.6, 1.2], cullDistance: 120, fadeStart: 70, lodDistance: 40, obstacleRadius: 0 },
    grass: { color: '#6f9a3c', scale: [0.7, 1.3], cullDistance: 60, fadeStart: 30, lodDistance: 25, obstacleRadius: 0, castShadow: false },
    rock: { color: '#86847c', scale: [0.5, 1.6], cullDistance: 160, fadeStart: 100, lodDistance: 50, obstacleRadius: 0.5 },
    flower: { color: '#d8c04a', scale: [0.7, 1.2], cullDistance: 50, fadeStart: 25, lodDistance: 20, obstacleRadius: 0, castShadow: false },
  };
  return { id, name: id, mesh, model: null, color: '#5b7f3a', scale: [0.8, 1.2], castShadow: true, cullDistance: 150, fadeStart: 90, lodDistance: 50, obstacleRadius: 0, ...base[mesh], ...over };
}

export function chunkKey(x: number, z: number): string {
  return x + '_' + z;
}

export function parseChunkKey(k: string): [number, number] {
  const m = /^(-?\d+)_(-?\d+)$/.exec(k);
  if (!m) throw new Error('区块编号格式应为 x_z：' + k);
  return [Number(m[1]), Number(m[2])];
}

/** 读取场景的大场景设置（补齐默认值）；不是大场景返回 null */
export function worldSettingsOf(doc: Pick<SceneDoc, 'settings'> | null | undefined): WorldSettings | null {
  const w = doc?.settings?.world as Partial<WorldSettings> | undefined;
  if (!w || typeof w !== 'object') return null;
  return normalizeWorldSettings(w);
}

export function normalizeWorldSettings(w: Partial<WorldSettings>): WorldSettings {
  // 缺少尺寸的历史文档仍按 64 米解释，新建场景显式写入默认边长。
  const chunkSize = Number(w.chunkSize) > 0 ? Number(w.chunkSize) : 64;
  return {
    format: WORLD_FORMAT,
    chunkSize,
    heightRes: terrainHeightRes(chunkSize),
    splatRes: SPLAT_RES,
    heightRange: Array.isArray(w.heightRange) && w.heightRange.length === 2 ? [Number(w.heightRange[0]), Number(w.heightRange[1])] : [-64, 192],
    chunks: Array.isArray(w.chunks) ? w.chunks.map(String) : [],
    heightLayers: Array.isArray(w.heightLayers)?w.heightLayers:[],
    layers: (Array.isArray(w.layers) && w.layers.length ? w.layers : DEFAULT_LAYERS).slice(0, MAX_LAYERS).map((l) => ({ name: String(l.name ?? ''), color: typeof l.color === 'string' ? l.color : '#808080', texture: l.texture ?? null, packed: l.packed ?? null, tiling: Number(l.tiling) > 0 ? Number(l.tiling) : 4 })),
    foliage: Array.isArray(w.foliage) ? w.foliage.map((f) => defaultFoliageType(String(f.id), (FOLIAGE_MESHES as readonly string[]).includes(f.mesh as string) ? (f.mesh as FoliageMesh) : 'bush', f)) : [],
    streaming: { loadRadius: Number(w.streaming?.loadRadius) || chunkSize * 2.5, unloadRadius: Number(w.streaming?.unloadRadius) || chunkSize * 3.2 },
    nav: { ...DEFAULT_NAV, ...(w.nav ?? {}) },
  };
}

/** 世界范围（米）：所有区块的外包矩形 */
export function worldBounds(s: WorldSettings): { min: [number, number]; max: [number, number] } {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const k of s.chunks) {
    const [x, z] = parseChunkKey(k);
    x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x + 1); z1 = Math.max(z1, z + 1);
  }
  if (!Number.isFinite(x0)) return { min: [0, 0], max: [0, 0] };
  return { min: [x0 * s.chunkSize, z0 * s.chunkSize], max: [x1 * s.chunkSize, z1 * s.chunkSize] };
}

export function chunkOfPoint(s: Pick<WorldSettings, 'chunkSize'>, x: number, z: number): string {
  return chunkKey(Math.floor(x / s.chunkSize), Math.floor(z / s.chunkSize));
}

const PERSISTENT_COMPONENTS = ['Light', 'SkyLight', 'PostProcessVolume', 'HeightFog', 'LocalFog', 'WaterSurface', 'Camera', 'RegionVolume', 'Spline', 'RoadJunction'];

/**
 * 实体存到哪个区块：根实体、带 Model 或 Primitive、不是动态/运动学刚体、没有 persistent 标签、
 * 不是灯光/天光/相机/区域/样条，按 Transform.pos 分到区块；其余的（以及它们的子实体跟随根）留在 scene.json（常驻）。
 * 返回 null 表示常驻。
 */
export function chunkOfRootEntity(s: Pick<WorldSettings, 'chunkSize'>, e: EntityData): string | null {
  if (e.parent) return null;
  if (e.tags?.includes('persistent')) return null;
  const c = e.components ?? {};
  if (!('Model' in c) && !('Primitive' in c)) return null;
  if (PERSISTENT_COMPONENTS.some((k) => k in c)) return null;
  const rb = c.RigidBody as { type?: string } | undefined;
  if (rb && rb.type !== 'fixed') return null;
  const pos = (c.Transform as { pos?: number[] } | undefined)?.pos ?? [0, 0, 0];
  return chunkOfPoint(s, pos[0] ?? 0, pos[2] ?? 0);
}

/** 每个实体所在的区块（子实体跟随根实体）；常驻实体为 null */
export function entityChunks(s: Pick<WorldSettings, 'chunkSize'>, entities: EntityData[]): Map<string, string | null> {
  const byId = new Map(entities.map((e) => [e.id, e] as const));
  const out = new Map<string, string | null>();
  const resolve = (e: EntityData, guard = 0): string | null => {
    if (out.has(e.id)) return out.get(e.id)!;
    let r: string | null;
    if (e.parent && guard < 64) { const p = byId.get(e.parent); r = p ? resolve(p, guard + 1) : null; }
    else r = chunkOfRootEntity(s, e);
    out.set(e.id, r);
    return r;
  };
  for (const e of entities) resolve(e);
  return out;
}