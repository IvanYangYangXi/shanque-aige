import { describe, expect, it } from 'vitest';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  refineHeights, applyTerrainOp, buildNavGeometry, chunkKey, decodePng, encodePng, entityChunks, FOLIAGE_STRIDE, foliageCount, heightToU16, normalizeWorldSettings,
  scatterFoliage, TerrainChunk, TerrainField, u16ToHeight, worldBounds, eraseFoliage, defaultFoliageType, normalizeComponent, getComponentDef,
  type FoliageChunk,
} from '@aige/core';

const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));
const deflate = (d: Uint8Array) => new Uint8Array(deflateSync(d));

function world(n = 2) {
  const chunks: string[] = [];
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) chunks.push(chunkKey(x, z));
  const s = normalizeWorldSettings({ chunkSize: 64, chunks });
  const terrain = new Map(chunks.map((k) => [k, TerrainChunk.flat(k, s, 0)] as const));
  const field = new TerrainField(s, (k) => terrain.get(k));
  return { s, terrain, field };
}

describe('大场景数据', () => {
  it('PNG 16 位灰度和 RGBA 往返无损', async () => {
    const h = new Uint16Array(129 * 129).map((_, i) => (i * 37) & 0xffff);
    const png = encodePng({ width: 129, height: 129, channels: 1, bitDepth: 16, data: h }, deflate);
    const back = await decodePng(png, inflate);
    expect(back.bitDepth).toBe(16);
    expect(Array.from(back.data as Uint16Array)).toEqual(Array.from(h));
    const rgba = new Uint8Array(16 * 16 * 4).map((_, i) => (i * 13) & 255);
    const b2 = await decodePng(encodePng({ width: 16, height: 16, channels: 4, bitDepth: 8, data: rgba }, deflate), inflate);
    expect(Array.from(b2.data)).toEqual(Array.from(rgba));
  });

  it('高度换算精度 < 5mm', () => {
    const { s } = world();
    for (const h of [-10, 0, 3.1415, 77.7]) expect(Math.abs(u16ToHeight(s, heightToU16(s, h)) - h)).toBeLessThan(0.005);
  });

  it('跨区块雕刻：共用边缘一致，平滑、压平、绘制图层', () => {
    const { s, terrain, field } = world();
    const touched = applyTerrainOp(field, { op: 'raise', center: [64, 64], radius: 10, amount: 5, falloff: 0.3 }, (k) => terrain.get(k)!);
    expect(touched.sort()).toEqual(['0_0', '0_1', '1_0', '1_1']);
    // 区块 0_0 的右上角采样和 1_1 的左下角是同一点
    const a = terrain.get('0_0')!.heights[128 * 129 + 128]!, b = terrain.get('1_1')!.heights[0]!;
    expect(a).toBe(b);
    expect(field.heightAt(64, 64)).toBeGreaterThan(4.9);
    expect(field.heightAt(80, 80)).toBeCloseTo(0, 2);
    const slope = field.heightAt(72.5, 64);
    applyTerrainOp(field, { op: 'smooth', center: [64, 64], radius: 12, strength: 1 }, (k) => terrain.get(k)!);
    expect(Math.abs(field.heightAt(72.5, 64) - slope)).toBeGreaterThan(0.01);
    applyTerrainOp(field, { op: 'flatten', region: { min: [0, 0], max: [128, 128] }, height: 2, strength: 1, falloff: 0 }, (k) => terrain.get(k)!);
    expect(field.heightAt(30, 90)).toBeCloseTo(2, 2);
    applyTerrainOp(field, { op: 'paint', center: [20, 20], radius: 5, layer: 2, strength: 1, falloff: 0 }, (k) => terrain.get(k)!);
    expect(field.layerWeight(20, 20, 2)).toBeCloseTo(1, 2);
    expect(field.layerWeight(20, 20, 0)).toBeCloseTo(0, 2);
    expect(field.layerWeight(40, 40, 0)).toBeCloseTo(1, 2);
    void s;
  });

  it('植被布置：密度、坡度、最小间距、同种子可复现，擦除', () => {
    const { s, terrain, field } = world();
    applyTerrainOp(field, { op: 'raise', center: [32, 32], radius: 20, amount: 30, falloff: 1 }, (k) => terrain.get(k)!);
    s.foliage.push(defaultFoliageType('tree', 'tree'));
    const run = () => {
      const fol = new Map<string, FoliageChunk>();
      const r = scatterFoliage(field, { type: 'tree', density: 0.05, slope: [0, 20], minSpacing: 3, seed: 7 }, worldBounds(s), (k) => fol.get(k), (k) => fol.get(k) ?? fol.set(k, {}).get(k)!);
      return { fol, r };
    };
    const { fol, r } = run();
    expect(r.stats.placed).toBeGreaterThan(400);
    expect(r.stats.rejected.slope).toBeGreaterThan(0);
    const pts: number[][] = [];
    for (const c of fol.values()) { const a = c.tree!; for (let i = 0; i < a.length; i += FOLIAGE_STRIDE) pts.push([a[i]!, a[i + 1]!, a[i + 2]!]); }
    for (const p of pts.slice(0, 200)) {
      expect(field.slopeAt(p[0]!, p[2]!)).toBeLessThanOrEqual(20.5);
      expect(Math.abs(p[1]! - field.heightAt(p[0]!, p[2]!))).toBeLessThan(0.01);
      for (const q of pts) if (q !== p) expect(Math.hypot(p[0]! - q[0]!, p[2]! - q[2]!)).toBeGreaterThanOrEqual(2.99);
    }
    expect(run().r.stats.placed).toBe(r.stats.placed);
    const before = [...fol.values()].reduce((n, c) => n + foliageCount(c), 0);
    const e = eraseFoliage(s, { x0: 0, z0: 0, x1: 64, z1: 64 }, undefined, ['tree'], (k) => fol.get(k), (k) => fol.get(k)!);
    expect(e.removed).toBeGreaterThan(0);
    expect([...fol.values()].reduce((n, c) => n + foliageCount(c), 0)).toBe(before - e.removed);
  });

  it('实体按位置分到区块，子实体跟随根，灯光常驻', () => {
    const { s } = world();
    const ents = [
      { id: 'a', name: 'Rock', parent: null, components: { Transform: { pos: [70, 0, 10] }, Primitive: {} } },
      { id: 'b', name: 'Child', parent: 'a', components: { Transform: { pos: [0, 1, 0] }, Primitive: {} } },
      { id: 'c', name: 'Sun', parent: null, components: { Transform: { pos: [0, 10, 0] }, Light: {} } },
      { id: 'd', name: 'Ball', parent: null, components: { Transform: { pos: [1, 1, 1] }, Primitive: {}, RigidBody: { type: 'dynamic' } } },
    ];
    const m = entityChunks(s, ents as never);
    expect(m.get('a')).toBe('1_0');
    expect(m.get('b')).toBe('1_0');
    expect(m.get('c')).toBeNull();
    expect(m.get('d')).toBeNull();
  });

  it('导航输入几何：地形三角形 + 碰撞体盒子 + 植被阻挡', () => {
    const { s, field } = world(1);
    s.foliage.push(defaultFoliageType('tree', 'tree'));
    const fol = new Map<string, FoliageChunk>([['0_0', { tree: [10, 0, 10, 0, 1] }]]);
    const g = buildNavGeometry(s, field, [{ id: 'x', name: 'Wall', parent: null, components: { Transform: { pos: [5, 1, 5], rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'box', size: [4, 2, 1] }, Collider: { shape: 'auto' } } }] as never, fol, 2);
    expect(g.terrainTriangles).toBe(32 * 32 * 2);
    expect(g.obstacles).toBe(2);
    expect(g.indices.length).toBe((32 * 32 * 2 + 24) * 3);
  });

  it('导航输入几何：Collider(auto) + Model 用模型包围盒，与运行时物理同语义', () => {
    const e = { id: 'm', name: 'ModelGround', parent: null, components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Model: { asset: 'a_model' }, Collider: { shape: 'auto' } } } as never;
    const fallback = buildNavGeometry(null, null, [e], null);
    const resolved = buildNavGeometry(null, null, [e], null, 1, () => ({ center: [0, 1, 0], size: [8, 2, 8] }));
    // 没有包围盒时仍是 1m 立方体（旧行为），有包围盒时按 8×2×8 并叠 center 偏移
    expect(fallback.bounds.max[0] - fallback.bounds.min[0]).toBeCloseTo(1);
    expect(resolved.bounds.max[0] - resolved.bounds.min[0]).toBeCloseTo(8);
    expect(resolved.bounds.max[2] - resolved.bounds.min[2]).toBeCloseTo(8);
    expect(resolved.bounds.min[1]).toBeCloseTo(0);
    expect(resolved.bounds.max[1]).toBeCloseTo(2);
  });

  it('Spline / RegionVolume 组件校验点列表', () => {
    const ok = normalizeComponent(getComponentDef('Spline')!, { points: [[0, 0, 0], [1, 2, 3]] }, 'Spline');
    expect(ok.issues).toEqual([]);
    const bad = normalizeComponent(getComponentDef('RegionVolume')!, { points: [[0, 0]] }, 'RegionVolume');
    expect(bad.issues.length).toBe(1);
  });
});
it('坡度绘制跨区块筛选斜坡，保留平地、原高度与权重总和', () => {
  const { s, terrain, field } = world();
  for (const c of terrain.values()) {
    const [cx] = c.coords;
    for (let j = 0; j < s.heightRes; j++) for (let i = 0; i < s.heightRes; i++) {
      const x = cx * s.chunkSize + i * field.step;
      c.heights[j * s.heightRes + i] = heightToU16(s, Math.max(0, Math.min(12, x - 58)));
    }
  }
  const before = field.heightAt(64, 10);
  applyTerrainOp(field, { op: 'paint', layer: 1, center: [64, 10], radius: 10, falloff: 0, strength: 1, slope: [40, 50] }, k => terrain.get(k)!);
  for (const x of [55, 63.875, 64.125, 73]) {
    const w = field.layerWeight(x, 10, 1);
    expect(w).toBe(Math.abs(x - 64) < 1 ? 1 : 0);
    expect(w + field.layerWeight(x, 10, 0)).toBe(1);
  }
  expect(field.heightAt(64, 10)).toBe(before);
});

it('高海拔平地的世界边缘仍可被零度笔刷选中', () => {
  const { s, terrain, field } = world(1);
  const key = chunkKey(0, 0);
  terrain.set(key, TerrainChunk.flat(key, s, 40));
  applyTerrainOp(field, { op: 'paint', layer: 1, center: [64, 64], radius: 2, strength: 1, slope: [0, 0] }, k => terrain.get(k)!);
  expect(field.layerWeight(63.875, 63.875, 1)).toBe(1);
});

it('跨四张权重图反复绘制后 16 个通道总和仍为 255', () => {
  const { s, terrain, field } = world(1);
  s.layers = Array.from({ length: 16 }, (_, i) => ({ ...s.layers[0]!, name: String(i) }));
  const c = terrain.get('0_0')!;
  for (let layer = 1; layer < 16; layer++) {
    applyTerrainOp(field, { op: 'paint', center: [32, 32], radius: 2, strength: 0.1, layer }, () => c);
  }
  const offset = (s.splatRes / 2 * s.splatRes + s.splatRes / 2) * 4;
  const weights = c.splat.flatMap(m => Array.from(m.subarray(offset, offset + 4)));
  expect(weights.filter(Boolean)).toHaveLength(16);
  expect(weights.reduce((a, b) => a + b)).toBe(255);
});

it('256 米旧地块细分保留所有高度点和边界，每格半米', () => {
  const s = normalizeWorldSettings({ chunkSize: 256, heightRes: 129 });
  expect(s.heightRes).toBe(513);
  expect(new TerrainField(s, () => undefined).step).toBe(0.5);
  const src = Uint16Array.from({ length: 129 * 129 }, (_, i) => i * 3);
  const dst = refineHeights(src, s.heightRes);
  expect(src.every((v, i) => dst[Math.floor(i / 129) * 4 * 513 + (i % 129) * 4] === v)).toBe(true);
  expect(dst[2 * 513 + 2]).toBe(195);
  expect(refineHeights(dst, 513)).toBe(dst);
  expect(normalizeWorldSettings({ chunkSize: 64 }).heightRes).toBe(129);
  expect(normalizeWorldSettings({ chunkSize: 128 }).heightRes).toBe(257);
});
