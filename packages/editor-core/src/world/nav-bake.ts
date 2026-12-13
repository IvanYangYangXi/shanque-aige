// 导航网格烘焙（recast-navigation，TileCache：按 Tile 分块，支持动态障碍）。在 Worker 里运行（nav-worker.ts），找不到 Worker 文件时在 Core 进程内运行。
import { exportTileCache, getNavMeshPositionsAndIndices, init } from 'recast-navigation';
import { generateTileCache } from 'recast-navigation/generators';
import type { NavSettings } from '@aige/core';

export interface NavBakeInput {
  positions: Float32Array;
  indices: Uint32Array;
  nav: NavSettings;
  /** 地形面积（平方米），用来算覆盖率；小场景为 0 */
  terrainArea: number;
}

export interface NavBakeStats {
  tiles: number;
  polygons: number;
  /** 可行走面积（平方米，按 XZ 投影） */
  walkableArea: number;
  /** 可行走面积 / 地形面积（0～1）；小场景为 null */
  coverage: number | null;
  /** 互不连通的区域数和最大区域占可行走面积的比例（判断有没有走不到的孤岛） */
  islands: number;
  largestIslandRatio: number;
  /** 每个连通区域的 XZ 包围盒与面积（按面积降序）：工作流 spawn-to-exit 用它判出生点和出口是否同岛 */
  islandBounds: { min: [number, number]; max: [number, number]; area: number }[];
  inputTriangles: number;
  bakeMs: number;
}

export interface NavBakeOutput { data: Uint8Array; stats: NavBakeStats }

let ready: Promise<void> | null = null;

export async function bakeNav(input: NavBakeInput): Promise<NavBakeOutput> {
  ready ??= init();
  await ready;
  const t0 = performance.now();
  const n = input.nav;
  const cs = n.cellSize, ch = n.cellHeight;
  const cfg = {
    cs, ch,
    tileSize: Math.max(16, Math.min(64, Math.round(n.tileSize / cs))),
    walkableSlopeAngle: n.agentMaxSlope,
    walkableHeight: Math.ceil(n.agentHeight / ch),
    walkableClimb: Math.floor(n.agentMaxClimb / ch),
    walkableRadius: Math.ceil(n.agentRadius / cs),
    maxSimplificationError: 1.3,
    minRegionArea: 8,
    mergeRegionArea: 20,
    maxVertsPerPoly: 6,
    detailSampleDist: cs * 6,
    detailSampleMaxError: ch,
    expectedLayersPerTile: 4,
    maxObstacles: 512,
  };
  const r = generateTileCache(input.positions, input.indices, cfg);
  if (!r.success) throw Object.assign(new Error('导航网格烘焙失败：' + r.error), { code: 'VALIDATION_FAILED' });
  const data = exportTileCache(r.navMesh, r.tileCache);
  const [pos, idx] = getNavMeshPositionsAndIndices(r.navMesh);
  // 面积和连通区域：按共享顶点（四舍五入到 1cm）把三角形连起来
  const key = (i: number) => Math.round(pos[i * 3]! * 100) + ',' + Math.round(pos[i * 3 + 1]! * 10) + ',' + Math.round(pos[i * 3 + 2]! * 100);
  const vid = new Map<string, number>();
  const canon = new Int32Array(pos.length / 3);
  for (let i = 0; i < canon.length; i++) { const k = key(i); let v = vid.get(k); if (v === undefined) { v = vid.size; vid.set(k, v); } canon[i] = v; }
  const parent = new Int32Array(vid.size).map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; } return x; };
  const tris = idx.length / 3;
  const area = new Float64Array(tris);
  let walkableArea = 0;
  for (let t = 0; t < tris; t++) {
    const a = idx[t * 3]!, b = idx[t * 3 + 1]!, c = idx[t * 3 + 2]!;
    const ar = Math.abs((pos[b * 3]! - pos[a * 3]!) * (pos[c * 3 + 2]! - pos[a * 3 + 2]!) - (pos[c * 3]! - pos[a * 3]!) * (pos[b * 3 + 2]! - pos[a * 3 + 2]!)) / 2;
    area[t] = ar; walkableArea += ar;
    const ra = find(canon[a]!), rb = find(canon[b]!), rc = find(canon[c]!);
    parent[rb] = ra; parent[find(rc)] = find(ra);
  }
  const islands = new Map<number, { minX: number; maxX: number; minZ: number; maxZ: number; area: number }>();
  for (let t = 0; t < tris; t++) {
    const root = find(canon[idx[t * 3]!]!);
    let g = islands.get(root);
    if (!g) { g = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, area: 0 }; islands.set(root, g); }
    for (const k of [0, 1, 2]) {
      const v = idx[t * 3 + k]!;
      const x = pos[v * 3]!, z = pos[v * 3 + 2]!;
      if (x < g.minX) g.minX = x; if (x > g.maxX) g.maxX = x;
      if (z < g.minZ) g.minZ = z; if (z > g.maxZ) g.maxZ = z;
    }
    g.area += area[t]!;
  }
  const islandBounds = [...islands.values()].map((g) => ({ min: [g.minX, g.minZ] as [number, number], max: [g.maxX, g.maxZ] as [number, number], area: Math.round(g.area) })).sort((a, b) => b.area - a.area);
  const largest = Math.max(0, ...[...islands.values()].map((g) => g.area));
  let polygons = 0, tiles = 0;
  const nm = r.navMesh;
  for (let i = 0; i < nm.getMaxTiles(); i++) {
    const tile = nm.getTile(i);
    const h = tile.header();
    if (!h) continue;
    tiles++;
    polygons += h.polyCount();
  }
  const stats: NavBakeStats = {
    tiles, polygons,
    walkableArea: Math.round(walkableArea),
    coverage: input.terrainArea > 0 ? Math.round((walkableArea / input.terrainArea) * 1000) / 1000 : null,
    islands: islands.size,
    islandBounds,
    largestIslandRatio: walkableArea > 0 ? Math.round((largest / walkableArea) * 1000) / 1000 : 0,
    inputTriangles: input.indices.length / 3,
    bakeMs: Math.round(performance.now() - t0),
  };
  r.tileCache.destroy();
  r.navMesh.destroy();
  return { data, stats };
}