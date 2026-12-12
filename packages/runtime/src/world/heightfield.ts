// 地形高度场碰撞体（纯逻辑，不依赖 three）：流式加载（streamer.ts）和无头模拟（packages/sim）共用。
import type RAPIER from '@dimforge/rapier3d-compat';
import { parseChunkKey, u16ToHeight, type TerrainChunk, type WorldSettings } from '@aige/core';

/** 把一块地形做成 Rapier 高度场碰撞体（行 = Z，列 = X，列主序；高度场以区块中心为原点） */
export function heightfieldDesc(R: typeof RAPIER, s: WorldSettings, c: TerrainChunk): RAPIER.ColliderDesc {
  const res = s.heightRes, n = res - 1;
  const h = new Float32Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) h[j + i * res] = u16ToHeight(s, c.heights[j * res + i]!);
  const [cx, cz] = parseChunkKey(c.key);
  return R.ColliderDesc.heightfield(n, n, h, { x: s.chunkSize, y: 1, z: s.chunkSize }).setTranslation((cx + 0.5) * s.chunkSize, 0, (cz + 0.5) * s.chunkSize).setFriction(0.8);
}
