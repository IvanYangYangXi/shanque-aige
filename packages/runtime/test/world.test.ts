import { describe, expect, it } from 'vitest';
import { applyTerrainOp, chunkKey, normalizeWorldSettings, TerrainChunk, TerrainField } from '@aige/core';
import { heightfieldDesc, initPhysics } from '@aige/runtime';

describe('地形高度场碰撞', () => {
  it('Rapier 高度场和地形数据的行列方向一致（斜坡上射线检测）', async () => {
    const R = await initPhysics();
    const s = normalizeWorldSettings({ chunkSize: 64, chunks: [chunkKey(0, 0), chunkKey(1, 0)] });
    const t = new Map(s.chunks.map((k) => [k, TerrainChunk.flat(k, s, 0)] as const));
    const field = new TerrainField(s, (k) => t.get(k));
    // 只在 x 方向有坡：(10, 50) 处抬高，(50, 10) 不动
    applyTerrainOp(field, { op: 'raise', center: [10, 50], radius: 8, amount: 6, falloff: 0.5 }, (k) => t.get(k)!);
    applyTerrainOp(field, { op: 'raise', center: [100, 20], radius: 10, amount: 3, falloff: 0.5 }, (k) => t.get(k)!);
    const world = new R.World({ x: 0, y: -9.81, z: 0 });
    for (const c of t.values()) world.createCollider(heightfieldDesc(R, s, c));
    world.step();
    for (const [x, z] of [[10, 50], [50, 10], [12, 47], [100, 20], [96, 25]] as const) {
      const hit = world.castRay(new R.Ray({ x, y: 100, z }, { x: 0, y: -1, z: 0 }), 200, true);
      expect(hit).not.toBeNull();
      expect(100 - hit!.timeOfImpact).toBeCloseTo(field.heightAt(x, z), 1);
    }
    world.free();
  });
});
