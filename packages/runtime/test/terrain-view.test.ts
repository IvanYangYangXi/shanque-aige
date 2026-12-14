import { expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { chunkKey, heightToU16, normalizeWorldSettings, TerrainChunk, TerrainField, createScene } from '@aige/core';
import { buildTerrainGeometry } from '../src/world/terrain-view';
import { WorldStreamer } from '../src/world/streamer';

it.each([1, 2, 4])('LOD %i 保持索引、边缘法线、裙边与采样预算', step => {
  const key = chunkKey(-1, 0), s = normalizeWorldSettings({ chunks: [key] });
  const c = TerrainChunk.flat(key, s, 12);
  let reads = 0;
  const field = new TerrainField(s, k => { reads++; return k === key ? c : undefined; });
  const g = buildTerrainGeometry(s, c, field, step);
  const n = (s.heightRes - 1) / step + 1;
  expect(g.index!.count).toBe(6 * (n - 1) * (n + 3));
  expect(g.index!.array.every(x => x < n * n + 4 * n)).toBe(true);
  expect(reads).toBeLessThan(40 * n);
  const normal = g.getAttribute('normal'), pos = g.getAttribute('position');
  expect(normal.array.every((x, i) => x === (i % 3 === 1 ? 1 : 0))).toBe(true);
  expect(pos.getY(0) - pos.getY(n * n)).toBeCloseTo(2);
  g.dispose();
});

it('跨块更新同步接缝及裙边，绘制权重保留网格，卸载恢复单侧法线', async () => {
  const left = chunkKey(-1, 0), right = chunkKey(0, 0);
  const s = normalizeWorldSettings({ chunks: [left, right], chunkSize: 64, streaming: { loadRadius: 70, unloadRadius: 100 } });
  const stream = new WorldStreamer({ scene: new THREE.Scene(), upsertNode() {}, removeNode() {} },
    createScene({ world: s }), {
      terrain: async keys => keys.map(k => ({ ...TerrainChunk.flat(k, s, 5), version: 1 })),
      foliage: async () => new Map(), navmesh: async () => null,
    });
  stream.prime(new THREE.Vector3());
  await stream.ready();
  const g = stream.chunks.get(left)!.mesh!.geometry, n = s.heightRes, mid = (n - 1) / 2;
  const at = mid * n + n - 1, normal = g.getAttribute('normal');
  const paint = stream.terrainOf(left)!.clone();
  paint.splat[0][0] = 0; paint.splat[0][1] = 255;
  stream.setTerrainData(left, paint);
  expect(stream.chunks.get(left)!.mesh!.geometry).toBe(g);
  expect(stream.chunks.get(left)!.splat![0].image.data).toBe(paint.splat[0]);
  const oldMaterial = stream.chunks.get(left)!.mesh!.material;
  stream.updateSettings(createScene({ world: { ...s, layers: s.layers.map(l => ({ ...l, color: '#889900' })) } }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(stream.chunks.get(left)!.mesh!.material).not.toBe(oldMaterial);
  expect(stream.chunks.get(left)!.mesh!.geometry).toBe(g);
  const c = stream.terrainOf(right)!.clone();
  c.heights[mid * n + 1] = heightToU16(s, 6);
  stream.setTerrainData(right, c);
  expect(normal.getX(at)).toBeCloseTo(-Math.SQRT1_2, 2);
  expect(normal.getX(at)).toBe(normal.getX(n * n + n + mid));
  expect(normal.getX(at)).toBe(stream.chunks.get(right)!.mesh!.geometry.getAttribute('normal').getX(mid * n));
  stream.update(new THREE.Vector3(-110, 0, 0));
  expect(stream.chunks.has(right)).toBe(false);
  expect(normal.getX(at)).toBeCloseTo(0);
  stream.dispose();
});

it.each([[1, 2], [2, 4]] as const)('相邻 LOD %i 和 %i 的共享采样点位置、法线及裙边底部一致', (fine, coarse) => {
  const keys = [chunkKey(-1, 0), chunkKey(0, 0)];
  const s = normalizeWorldSettings({ chunks: keys });
  const [left, right] = keys.map(key => TerrainChunk.flat(key, s)) as [TerrainChunk, TerrainChunk];
  for (const c of [left, right]) {
    const [cx] = c.coords;
    for (let j = 0; j < s.heightRes; j++) for (let i = 0; i < s.heightRes; i++) {
      c.heights[j * s.heightRes + i] = heightToU16(s, Math.sin(j / 9) + (i + cx * (s.heightRes - 1)) / 8);
    }
  }
  const field = new TerrainField(s, k => k === left.key ? left : k === right.key ? right : undefined);
  const a = buildTerrainGeometry(s, left, field, fine), b = buildTerrainGeometry(s, right, field, coarse);
  const na = (s.heightRes - 1) / fine + 1, nb = (s.heightRes - 1) / coarse + 1;
  for (let j = 0; j < nb; j++) {
    const row = j * coarse / fine;
    const p = (row + 1) * na - 1, q = j * nb;
    const pa = a.getAttribute('position'), pb = b.getAttribute('position');
    expect(pa.getX(p) - s.chunkSize).toBe(pb.getX(q));
    expect(pa.getZ(p)).toBe(pb.getZ(q));
    expect(pa.getY(p)).toBe(pb.getY(q));
    expect(pa.getY(na * na + na + row)).toBe(pb.getY(nb * nb + 4 * nb - 1 - j));
    expect(new THREE.Vector3().fromBufferAttribute(a.getAttribute('normal'), p))
      .toEqual(new THREE.Vector3().fromBufferAttribute(b.getAttribute('normal'), q));
  }
  a.dispose(); b.dispose();
});

it('地形加载中退出时不会继续请求植被或挂回场景', async () => {
  const key = chunkKey(0, 0), s = normalizeWorldSettings({ chunks: [key] });
  let requests = 0;
  const scene = new THREE.Scene();
  const stream = new WorldStreamer({ scene, upsertNode() {}, removeNode() {} }, createScene({ world: s }), {
    terrain: async () => [{ ...TerrainChunk.flat(key, s), version: 1 }],
    foliage: async () => { requests++; return new Map(); },
    navmesh: async () => null,
  });
  stream.prime(new THREE.Vector3());
  await Promise.resolve();
  expect(stream.terrainOf(key)).toBeDefined();
  stream.dispose();
  await stream.ready();
  expect(requests).toBe(0);
  expect(stream.group.children).toHaveLength(0);
  expect(scene.children).toHaveLength(0);
});
