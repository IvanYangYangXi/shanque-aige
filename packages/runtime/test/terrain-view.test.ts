import { deflateSync } from 'node:zlib';
import { defaultFoliageType, encodePng } from '@aige/core';
import { layerTextures } from '../src/world/terrain-layers';
import { FoliageBatch, foliageParts } from '../src/world/foliage-view';
import type { AssetLibrary } from '../src/assets';
import { expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { chunkKey, heightToU16, normalizeWorldSettings, TerrainChunk, TerrainField, createScene } from '@aige/core';
import { splinePoint, splitSpline, splinePitch, pitchHandles, splineHandles, type CurveData } from "@aige/core";
import { makeRegionGizmo, makeRoad, makeJunction, makeSplineGizmo, projectRoadUV } from '../src/world/gizmos';
import { buildTerrainGeometry } from '../src/world/terrain-view';
import { WorldStreamer } from '../src/world/streamer';

it.each([1, 2, 4, 8])('LOD %i 保持索引、边缘法线、裙边与采样预算', step => {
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
  const colored = paint.clone();
  colored.tint = new Uint8Array(paint.splat[0].length).fill(120);
  stream.setTerrainData(left, colored);
  await Promise.resolve();
  expect(stream.chunks.get(left)!.tint!.image.data).toBe(colored.tint);
  expect(stream.chunks.get(left)!.mesh!.geometry).toBe(g);
  stream.setTerrainData(left, paint);
  await Promise.resolve();
  expect(stream.chunks.get(left)!.tint).toBeUndefined();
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

it.each([[1, 2], [2, 4], [4, 8]] as const)('相邻 LOD %i 和 %i 的共享采样点位置、法线及裙边底部一致', (fine, coarse) => {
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

it('地形贴图保留零高度、零 AO 的原始 RGB，仅颜色图使用 sRGB', async () => {
  const bytes = encodePng({ width: 1, height: 1, channels: 4, bitDepth: 8, data: Uint8Array.of(170, 122, 90, 0) }, deflateSync);
  const assets = { resolver: { get: () => ({ type: 'texture', path: 'test.png' }), url: () => 'data:image/png;base64,' + Buffer.from(bytes).toString('base64') } } as unknown as AssetLibrary;
  const s = normalizeWorldSettings({});
  s.layers[0]!.texture = s.layers[0]!.packed = 'test';
  const maps = await layerTextures(s, assets);
  for (const tex of [maps.albedo, maps.packed]) expect(Array.from(tex.image.data!.slice(0, 4))).toEqual([170, 122, 90, 0]);
  expect(maps.albedo.colorSpace).toBe(THREE.SRGBColorSpace);
  expect(maps.packed.colorSpace).toBe(THREE.NoColorSpace);
  maps.dispose();
});

it('替换植被保留实例变换和子网格偏移', () => {
  const root = new THREE.Group(), child = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  root.position.y = 2;
  child.position.x = 1;
  root.add(child);
  const batch = new FoliageBatch(defaultFoliageType('a', 'tree'), [66, 3, 4, 90, 2], 64, 0, foliageParts(root)[0]);
  const matrix = new THREE.Matrix4();
  batch.hi.getMatrixAt(0, matrix);
  expect(new THREE.Vector3().setFromMatrixPosition(matrix).toArray()).toEqual([expect.closeTo(2), 7, 2]);
  expect(batch.hi.geometry).toBe(child.geometry);
  expect(batch.lo.material).toBe(child.material);
  batch.dispose();
  child.geometry.dispose();
  child.material.dispose();
});

it('路面宽度和控制点高度可用，旧样条不生成路面', () => {
  const s = { points: [[0, 0, 0], [10, 2, 0]] as [number,number,number][], width: 4, closed: false, tension: 0.5, color: '#123456' };
  expect(makeRoad(s, 'r')).toBeNull();
  const road = makeRoad({ ...s, road: true }, 'r')!;
  const p = road.geometry.getAttribute('position');
  expect(Math.abs(p.getZ(1) - p.getZ(0))).toBeCloseTo(4);
  expect(p.getY(p.count-1) - p.getY(0)).toBeCloseTo(2);
  road.userData.disposeRoad();
});

it('多边形区域使用 WebGPU 支持的闭合折线', () => {
  const region = makeRegionGizmo({ shape: 'polygon', kind: 'custom', label: '', filterTag: '', size: [2, 3, 2], points: [[0,0,0], [2,0,0], [1,0,2]], color: '#aabbcc' }, 'zone');
  for (const line of region.children.slice(0, 2) as THREE.Line[]) {
    expect(line.type).toBe('Line');
    const p = line.geometry.getAttribute('position');
    expect(p.count).toBe(4);
    expect(new THREE.Vector3().fromBufferAttribute(p, 0)).toEqual(new THREE.Vector3().fromBufferAttribute(p, 3));
  }
});

it('256 米近景使用 32 位索引，远景保持同样的覆盖范围', () => {
  const s = normalizeWorldSettings({ chunkSize: 256, chunks: ['0_0'] });
  const c = TerrainChunk.flat('0_0', s);
  const field = new TerrainField(s, key => key === c.key ? c : undefined);
  for (const step of [1, 2, 4, 8]) {
    const g = buildTerrainGeometry(s, c, field, step);
    expect(g.boundingBox!.max.x).toBe(256);
    expect(g.getAttribute('position').getX(1)).toBe(0.5 * step);
    if (step === 1) expect(g.index!.array).toBeInstanceOf(Uint32Array);
    g.dispose();
  }
});

it('独立曲线和道路共享可编辑句柄，拆段不改变形状',()=>{
  const s:CurveData={points:[[0,0,0],[9,2,0]],outgoing:[[3,4,6]],incoming:[[0,0,0],[-1,-1,3]]};
  const split=splitSpline(s,0);
  for (const t of [0,.2,.5,.8,1]) {
    const j=t<.5?0:1;
    splinePoint(split,j,2*t-j).forEach((v,i)=>expect(v).toBeCloseTo(splinePoint(s,0,t)[i]!));
  }
  const data={...s,width:4,tension:.5,closed:false,color:'#999999'};
  const gizmo=makeSplineGizmo(data,'curve');
  expect(gizmo.children.filter(c=>c.userData.handle?.side)).toHaveLength(2);
  const mat=new THREE.MeshBasicNodeMaterial();
  const road=makeRoad({...data,road:true,startWidth:6},'road',mat)!;
  expect(road.material).toBe(mat);
  const position=road.geometry.getAttribute('position');
  expect(new THREE.Vector3().fromBufferAttribute(position,0).distanceTo(new THREE.Vector3().fromBufferAttribute(position,1))).toBeCloseTo(6);
  expect(road.geometry.getAttribute('uv').count).toBe(position.count);
  expect(road.geometry.getAttribute('normal').getY(0)).toBeGreaterThan(0);
});

it.each([true,false])('圆角路口保留入口截面且三角形朝上，丁字=%s',tee=>{
  const ports:[number,number,number][]=tee?[[6,4,0],[0,4,6],[-6,4,0]]:[[0,4,6],[-5.196,4,-3],[5.196,4,-3]];
  const mesh=makeJunction({ports,radius:2,color:'#999999'},'j')!;
  const g=mesh.geometry, p=g.getAttribute('position');
  expect(p.count).toBeGreaterThan(20);
  expect(g.index!.count).toBe((p.count-2)*3);
  for(let i=0;i<p.count;i++) expect(g.getAttribute('normal').getY(i)).toBeCloseTo(1);
  for(const [x,w,z] of ports) for(const sign of [1,-1]) {
    const k=sign*w/2/Math.hypot(x,z);
    expect(Array.from({length:p.count},(_,i)=>Math.hypot(p.getX(i)-x+z*k,p.getZ(i)-z-x*k)).some(d=>d<1e-5)).toBe(true);
  }
});

it('道路绕三维切线倾斜，法线与横截面垂直，闭合接缝连续',()=>{
  const s={points:[[0,0,0],[8,4,0],[6,6,9]] as [number,number,number][],width:4,tension:.5,closed:false,road:true,color:'#aaaaaa',roll:[30,0,-20]};
  const geo=makeRoad(s,'r')!.geometry;
  const v=(attr:string,i:number)=>new THREE.Vector3().fromBufferAttribute(geo.getAttribute(attr),i);
  expect(v('position',0).y).toBeLessThan(v('position',1).y);
  for(let i=0;i<geo.getAttribute('position').count;i+=2) {
    const edge=v('position',i).sub(v('position',i+1));
    expect(edge.length()).toBeCloseTo(4);
    expect(edge.dot(v('normal',i))).toBeCloseTo(0);
    expect(v('normal',i).length()).toBeCloseTo(1);
  }
  const closed=makeRoad({...s,closed:true},'c')!.geometry;
  for(const attr of ['position','normal']) {
    const a=closed.getAttribute(attr);
    expect(new THREE.Vector3().fromBufferAttribute(a,0).distanceTo(new THREE.Vector3().fromBufferAttribute(a,a.count-2))).toBeLessThan(1e-5);
  }
  expect(splitSpline(s,0).roll).toEqual([30,15,0,-20]);
  const gizmo=makeSplineGizmo(s,'r');
  gizmo.userData.selectAnchor(1);
  expect(new Set(gizmo.children.filter(o=>o.visible).map(o=>o.userData.handle?.axis))).toEqual(new Set([undefined,'y','roll','pitch']));
});

it('沿切线俯仰支持首尾与中间锚点，保持切线长度、侧倾、坐标与道路预览一致',()=>{
  const s={points:[[0,0,0],[6,2,4],[12,3,8]] as [number,number,number][],roll:[10,15,-5],road:true,width:4,tension:.5,closed:false,color:'#888888'};
  const old=splineHandles(s);
  for(const i of [0,1,2])for(const angle of [-42,0,37]){
    const h=pitchHandles(s,i,angle);
    expect(splinePitch({...s,...h},i)).toBeCloseTo(angle);
    for(const side of ['incoming','outgoing'] as const)for(let j=0;j<3;j++){
      expect(Math.hypot(...h[side][j]!)).toBeCloseTo(Math.hypot(...old[side][j]!));
      if(i!==j) expect(h[side][j]).toEqual(old[side][j]);
    }
  }
  const zero={...s,tension:0};
  expect(splinePitch({...zero,...pitchHandles(zero,1,18)},1)).toBeCloseTo(18);
  const road=makeRoad(s,'r')!, gizmo=makeSplineGizmo(s,'r');
  new THREE.Group().add(road,gizmo);
  gizmo.userData.selectAnchor(1);
  const knob=gizmo.children.find(c=>c.userData.pitchKnob)!;
  expect(knob.visible).toBe(true);
  const pos=road.geometry.getAttribute('position');
  for(const angle of [-30,32]){
    gizmo.userData.previewCurve(1,undefined,knob.position,undefined,angle);
    const expected=makeRoad({...s,...pitchHandles(s,1,angle)},'r')!;
    expect(pos.array).toEqual(expected.geometry.getAttribute('position').array);
    expect(gizmo.children.find(c=>c.userData.handle?.index===1 && !c.userData.handle.axis && !c.userData.handle.side)!.position.toArray()).toEqual([6,2,4]);
  }
  expect(s.roll).toEqual([10,15,-5]);
});

it('拖动旋转球不移动锚点，连续预览保留网格和顶点缓冲',()=>{
  const s={points:[[0,0,0],[6,2,0],[12,0,0]] as [number,number,number][],road:true,width:4,tension:.5,closed:false,color:'#888888'};
  const road=makeRoad(s,'r')!, gizmo=makeSplineGizmo(s,'r');
  new THREE.Group().add(road,gizmo);
  const geo=road.geometry,pos=geo.getAttribute('position');
  gizmo.userData.selectAnchor(1);
  const knob=gizmo.children.find(c=>c.userData.rollKnob)!;
  const anchor=gizmo.children.find(c=>c.userData.handle?.index===1 && !c.userData.handle.axis && !c.userData.handle.side)!;
  for(const angle of [5,15,30,0]) {
    gizmo.userData.previewCurve(1,undefined,knob.position,angle);
    expect(anchor.position.toArray()).toEqual([6,2,0]);
    expect(road.geometry).toBe(geo);
    expect(geo.getAttribute('position')).toBe(pos);
    expect((pos.getY(32)+pos.getY(33))/2).toBeCloseTo(2.035);
  }
});

it('不同局部坐标的道路和路口截面在世界投影中对齐',()=>{
  const road=makeRoad({points:[[0,0,0],[6,0,0]],road:true,width:4,tension:.5,closed:false,color:'#888888'},'r')!;
  const junction=makeJunction({ports:[[6,4,0],[0,4,6],[-6,4,0]],radius:2,color:'#888888'},'j')!;
  road.position.x=6;
  const group=new THREE.Group().add(road,junction);
  group.rotation.y=.8;
  group.position.set(7,2,9);
  group.updateMatrixWorld(true);
  projectRoadUV(road); projectRoadUV(junction);
  const a=road.geometry.getAttribute('uv'),b=junction.geometry.getAttribute('uv');
  for(const i of [0,1]) expect(Array.from({length:b.count},(_,j)=>
    Math.hypot(a.getX(i)-b.getX(j),a.getY(i)-b.getY(j))).some(d=>d<1e-5)).toBe(true);
});
