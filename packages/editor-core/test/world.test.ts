import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { buildWeb, createProject, startCore, type CoreServer } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');

class Rpc {
  private seq = 0;
  private pending = new Map<number, (m: { result?: unknown; error?: { message: string; data?: { code: string } } }) => void>();
  events: { type: string; [k: string]: unknown }[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.method === 'event') this.events.push(m.params);
      else if (m.id !== undefined && this.pending.has(m.id)) { this.pending.get(m.id)!(m); this.pending.delete(m.id); }
    });
  }
  static async connect(port: number, token: string) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?role=mcp&token=' + token);
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    return new Rpc(ws);
  }
  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => (m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code })) : resolve(m.result as T)));
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
}

let dir: string, core: CoreServer, ai: Rpc;
const S = 'scenes/wild/scene.json';

beforeAll(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-world-'));
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'w'), name: 'w' });
  core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui') });
  ai = await Rpc.connect(core.port, core.token);
});
afterAll(async () => { ai?.ws.close(); await core?.stop(); });

describe('大场景 Core', () => {
  it('新建 2×2 大场景：scene.json + 地形 PNG', async () => {
    const r = await ai.call('world.create', { name: 'wild', chunkSize: 64, chunks: [2, 2], noise: { amount: 3, seed: 2 } });
    expect(r.scene).toBe(S);
    expect(r.chunks).toBe(4);
    expect(r.bounds).toEqual({ min: [-64, -64], max: [64, 64] });
    expect(existsSync(path.join(dir, 'scenes/wild/terrain/-1_-1.height.png'))).toBe(true);
    const info = await ai.call('project.info');
    expect(info.scenes).toContain(S);
    expect(info.activeScene).toBe(S);
  });

  it('实体按区块写盘，撤销后区块文件删除', async () => {
    const ops = [{ op: 'create', name: 'RockA', components: { Transform: { pos: [10, 0, 10] }, Primitive: {} } }, { op: 'create', name: 'RockB', components: { Transform: { pos: [-10, 0, -10] }, Primitive: {} } }];
    const r = await ai.call('scene.edit', { scene: S, ops, label: '摆石头' });
    await ai.call('file.flush');
    const a = JSON.parse(await fs.readFile(path.join(dir, 'scenes/wild/chunks/0_0.json'), 'utf8'));
    expect(a.entities.map((e: { name: string }) => e.name)).toEqual(['RockA']);
    const main = JSON.parse(await fs.readFile(path.join(dir, S), 'utf8'));
    expect(main.entities.map((e: { name: string }) => e.name)).toEqual(['SkyLight', 'Sun']);
    await ai.call('history.undo', { txn: r.txn });
    await ai.call('file.flush');
    expect(existsSync(path.join(dir, 'scenes/wild/chunks/0_0.json'))).toBe(false);
  });

  it('terrain_edit：拒绝越界、倒序和格式错误的坡度', async () => {
    for (const slope of [[-1, 40], [30, 91], [40, 20], [0], ['0', 90]]) {
      await expect(ai.call('terrain.edit', { scene: S, ops: [{ op: 'paint', center: [0, 0], layer: 1, slope }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    }
  });

  it('terrain_edit：雕刻 + 绘制 + 导入高度图，可撤销', async () => {
    const r = await ai.call('terrain.edit', { scene: S, label: '堆山', ops: [{ op: 'raise', center: [0, 0], radius: 20, amount: 10 }, { op: 'paint', center: [0, 0], radius: 8, layer: 2, strength: 1 }] });
    expect(r.chunks.length).toBe(4);
    expect(r.heightRange[1]).toBeGreaterThan(9);
    const t = await ai.call('terrain.get', { scene: S, chunks: ['0_0'] });
    const h = new Uint16Array(Buffer.from(t.chunks[0].heights, 'base64').buffer.slice(0));
    expect(h.length).toBe(129 * 129);
    await ai.call('history.undo', { txn: r.txn });
    const info = await ai.call('world.info', { scene: S });
    expect(info.heightRange[1]).toBeLessThan(5);
    // 导入：2×2 的 16 位 PNG
    const { encodePng } = await import('@aige/core');
    const { deflateSync } = await import('node:zlib');
    const png = encodePng({ width: 2, height: 2, channels: 1, bitDepth: 16, data: new Uint16Array([0, 65535, 0, 65535]) }, (d) => new Uint8Array(deflateSync(d)));
    await fs.writeFile(path.join(dir, 'hm.png'), png);
    const imp = await ai.call('terrain.edit', { scene: S, ops: [{ op: 'import', file: 'hm.png', range: [0, 20] }] });
    expect(imp.heightRange[0]).toBeCloseTo(0, 1);
    expect(imp.heightRange[1]).toBeCloseTo(20, 1);
    await ai.call('file.flush');
    expect(existsSync(path.join(dir, 'scenes/wild/terrain/0_0.splat0.png'))).toBe(true);
  });

  it('foliage_scatter：定义类型 + 规则布置 + 撤销', async () => {
    const r = await ai.call('foliage.scatter', { scene: S, types: [{ id: 'tree', mesh: 'tree' }], rules: [{ type: 'tree', density: 0.02, minSpacing: 2, seed: 3 }] });
    expect(r.results[0].placed).toBeGreaterThan(100);
    expect(r.total).toBe(r.results[0].placed);
    await ai.call('file.flush');
    const files = await fs.readdir(path.join(dir, 'scenes/wild/foliage'));
    expect(files.length).toBe(4);
    const info = await ai.call('world.info', { scene: S });
    expect(info.foliageTypes.map((f: { id: string }) => f.id)).toEqual(['tree']);
    await ai.call('history.undo', { txn: r.txn });
    const info2 = await ai.call('world.info', { scene: S });
    expect(info2.foliageTotal).toBe(0);
    expect(info2.foliageTypes).toEqual([]);
    await ai.call('history.redo');
    expect((await ai.call('world.info', { scene: S })).foliageTotal).toBe(r.total);
  });

  it('navmesh_bake：任务 + 覆盖统计 + 缓存', async () => {
    const { job } = await ai.call('navmesh.bake', { scene: S });
    expect(job.status).toBe('running');
    let j = job;
    for (let i = 0; i < 200 && j.status === 'running'; i++) j = (await ai.call('job.status', { id: job.id, wait: 500 })).job;
    expect(j.error?.message ?? null).toBeNull();
    expect(j.status).toBe('done');
    expect(j.result.stats.tiles).toBeGreaterThan(0);
    expect(j.result.stats.coverage).toBeGreaterThan(0.5);
    expect(existsSync(path.join(dir, j.result.cache))).toBe(true);
    const nav = await ai.call('navmesh.get', { scene: S });
    expect(nav.data.length).toBeGreaterThan(100);
    const list = await ai.call('job.status', {});
    expect(list.jobs[0].id).toBe(job.id);
  });

  it('同一场景重复烘焙返回 BUSY；取消任务', async () => {
    const a = await ai.call('navmesh.bake', { scene: S });
    await expect(ai.call('navmesh.bake', { scene: S })).rejects.toMatchObject({ code: 'BUSY' });
    const c = await ai.call('job.status', { id: a.job.id, cancel: true, wait: 2000 });
    expect(['cancelled', 'done']).toContain(c.job.status);
  });
});

it('普通场景添加地形保留源文件，能切回目录场景并撤销第 16 层绘制', async () => {
  const sourceScene = 'scenes/plain.scene.json', scene = 'scenes/hills/scene.json';
  await ai.call('scene.manage', { action: 'create', path: 'plain' });
  await ai.call('file.flush');
  const original = await fs.readFile(path.join(dir, sourceScene), 'utf8');
  const hills = await ai.call('scene.manage', { action: 'create', large: true, path: 'hills', sourceScene, chunks: [1, 1] });
  expect(hills).toMatchObject({ chunkSize: 256, heightRes: 513, gridSpacing: 0.5 });
  const sculpt = await ai.call('terrain.edit', { scene, ops: [{ op: 'raise', center: [32.5, 32.5], radius: 0.4, amount: 4 }] });
  const raw = (await ai.call('terrain.get', { scene, chunks: ['0_0'] })).chunks[0];
  const pixels = Buffer.from(raw.heights, 'base64');
  expect(pixels.length).toBe(513 * 513 * 2);
  expect(pixels.readUInt16LE(2 * (65 * 513 + 65))).toBeGreaterThan(pixels.readUInt16LE(2 * (65 * 513 + 64)));
  await ai.call('history.undo', { txn: sculpt.txn });
  for (const target of [sourceScene, scene]) {
    await ai.call('scene.manage', { action: 'switch', path: target });
    expect((await ai.call('project.info')).activeScene).toBe(target);
  }
  expect(await fs.readFile(path.join(dir, sourceScene), 'utf8')).toBe(original);
  const layers = Array.from({ length: 16 }, (_, i) => ({ name: String(i), packed: 'map' + i }));
  await expect(ai.call('world.configure', { scene, set: { layers: [...layers, layers[0]] } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await ai.call('world.configure', { scene, set: { layers } });
  expect((await ai.call('world.info', { scene })).layers[15].packed).toBe('map15');
  const r = await ai.call('terrain.edit', { scene, ops: [{ op: 'paint', center: [32, 32], radius: 12, layer: 15, strength: 1 }] });
  const t = (await ai.call('terrain.get', { scene, chunks: ['0_0'] })).chunks[0];
  expect(Buffer.from(t.splat3, 'base64').some((v, i) => i % 4 === 3 && v > 240)).toBe(true);
  const file = path.join(dir, 'scenes/hills/terrain/0_0.splat3.png');
  await ai.call('file.flush');
  expect(existsSync(file)).toBe(true);
  await ai.call('history.undo', { txn: r.txn });
  await ai.call('file.flush');
  expect(existsSync(file)).toBe(false);
});

it('超出 32 块的空白场景延迟写盘，跨缝乘色不改动邻块或纹理层', async () => {
  const scene = 'scenes/long/scene.json';
  const r = await ai.call('scene.manage', { action: 'create', large: true, path: 'long', chunks: [65, 2], chunkSize: 32 });
  expect(r.chunks).toBe(130);
  expect(r.bounds).toEqual({ min: [-1024, -32], max: [1056, 32] });
  const file = (key: string, channel: string) => path.join(dir, 'scenes/long/terrain/' + key + '.' + channel + '.png');
  expect(existsSync(file('1_0', 'height'))).toBe(false);
  const op = { op: 'tint', color: '#ff0000', center: [0, 4], radius: 2, strength: 1 };
  await expect(ai.call('terrain.edit', { scene, ops: [{ ...op, color: 'abc' }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  const paint = await ai.call('terrain.edit', { scene, ops: [op] });
  await ai.call('file.flush');
  const { chunks } = await ai.call('terrain.get', { scene, chunks: ['-1_0', '0_0', '1_0'] });
  for (const c of chunks.slice(0, 2)) {
    expect(existsSync(file(c.key, 'tint'))).toBe(true);
    expect(Buffer.from(c.tint, 'base64').includes(0)).toBe(true);
    expect(c.splat0 === chunks[2].splat0 && c.heights === chunks[2].heights).toBe(true);
  }
  expect(chunks[2].tint).toBeUndefined();
  await ai.call('history.undo', { txn: paint.txn });
  await ai.call('file.flush');
  expect(existsSync(file('0_0', 'tint'))).toBe(false);
  await expect(ai.call('world.configure', { scene, set: { foliage: [{ id: 'b', scale: [2, 1] }] } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await ai.call('world.configure', { scene, set: { foliage: [{ id: 'b', scale: [1.6, 1.6] }] } });
  await ai.call('foliage.scatter', { scene, rules: [{ type: 'b', region: { min: [1,1], max: [8,8] }, density: 0.5, seed: 4 }] });
  const data = (await ai.call('foliage.get', { scene, chunks: ['0_0'] })).chunks[0].types.b;
  expect(data.length).toBeGreaterThan(0);
  for (let i = 4; i < data.length; i += 5) expect(data[i]).toBeCloseTo(1.6);
});

it('地形贴合起伏路面，跨四块边界，路肩只混合一次并支持撤销',async()=>{
  const scene='scenes/graded/scene.json';
  await ai.call('world.create',{name:'graded',chunks:[2,2],chunkSize:64});
  const chunks=['-1_-1','0_-1','-1_0','0_0'];
  const read=async()=> (await ai.call('terrain.get',{scene,chunks})).chunks.map((c:{heights:string})=>Buffer.from(c.heights,'base64'));
  const before=await read();
  const triangles=[[-4,2,-1,4,6,-1,4,6,1],[-4,2,-1,4,6,1,-4,2,1]];
  const r=await ai.call('terrain.fitRoad',{scene,triangles:[...triangles,...triangles],shoulder:2});
  const after=await read();
  const h=(x:number,z:number)=>after[3].readUInt16LE(2*(129*z+x));
  [129*129-1,128*129,128,0].forEach((i,j)=>expect(after[j].readUInt16LE(2*i)).toBe(h(0,0)));
  expect(h(4,0)).toBeGreaterThan(h(0,0));
  expect(h(0,4)).toBe(Math.round((h(0,0)+before[3].readUInt16LE(0))/2));
  expect(h(0,7)).toBe(before[3].readUInt16LE(0));
  await ai.call('history.undo',{txn:r.txn});
  expect((await read()).every((b:Buffer,i:number)=>b.equals(before[i]))).toBe(true);
});

it('道路逐点读取地形，转换父子坐标，跳过地图外锚点，撤销恢复高度',async()=>{
  const scene='scenes/roadsnap/scene.json';
  await ai.call('world.create',{name:'roadsnap',chunks:[2,2],chunkSize:64});
  await ai.call('terrain.edit',{scene,ops:[{op:'raise',center:[2,0],radius:1,amount:4}]});
  const {refs}=await ai.call('scene.edit',{scene,ops:[
    {op:'create',ref:'parent',components:{Transform:{pos:[2,3,0]}}},
    {op:'create',ref:'r',parent:'parent',components:{Transform:{pos:[0,1,0],scale:[1,2,1]},
      Spline:{road:true,points:[[-5,5,0],[0,6,0],[90,7,0]]}}}
  ]});
  const read=async()=> (await ai.call('scene.get',{scene})).doc.entities.find((e:{id:string})=>e.id===refs.r).components.Spline;
  const before=await read();
  const result=await ai.call('terrain.snapRoad',{scene,id:refs.r});
  expect(result).toMatchObject({snapped:2,outside:1});
  const {points}=await read();
  expect(points[0][1]).toBeCloseTo(-2,1);
  expect(points[1][1]).toBeCloseTo(0,1);
  expect(points[2]).toEqual([90,7,0]);
  await ai.call('history.undo',{txn:result.txn});
  expect(await read()).toEqual(before);
});

it('路口形状和变换联动两端，移除入口断开，贴地保留连接或主动断开',async()=>{
  const scene='scenes/roadlinks/scene.json';
  await ai.call('world.create',{name:'roadlinks',chunks:[2,2],chunkSize:64});
  const edit=(ops:unknown[])=>ai.call('scene.edit',{scene,ops});
  const id=(await edit([{op:'create',ref:'j',components:{Transform:{pos:[1,4,0]},RoadJunction:{}}}])).refs.j;
  const road=(await edit([{op:'create',ref:'r',components:{Transform:{},Spline:{road:true,startJunction:id,startPort:0,
    endJunction:id,endPort:3,points:[[0,0,0],[20,6,2],[30,5,2]]}}}])).refs.r;
  const read=async()=> (await ai.call('scene.get',{scene})).doc.entities.find((e:{id:string})=>e.id===road).components.Spline;
  expect((await read()).points).toEqual([[7,4,0],[20,6,2],[1,4,-6]]);
  const change=await edit([{op:'update',id,set:{'components.RoadJunction.ports':[[8,7,0],[0,4,6],[-6,4,0]],
    'components.Transform.rot':[0,90,0]}}]);
  const moved=await read();
  expect(moved.startWidth).toBe(7);
  expect(moved.points[0][2]).toBeCloseTo(-8);
  expect(moved.endJunction).toBeFalsy();
  await ai.call('history.undo',{txn:change.txn});
  expect((await read()).endJunction).toBe(id);
  expect(await ai.call('terrain.snapRoad',{scene,id:road})).toMatchObject({snapped:1,locked:2});
  expect((await read()).points[0]).toEqual([7,4,0]);
  expect(await ai.call('terrain.snapRoad',{scene,id:road,detach:true})).toMatchObject({snapped:3,locked:0});
  expect((await read()).startJunction).toBeFalsy();
});

it('分层高度保存重载，移线替换，删路和撤销不损失雕刻',async()=>{
  const scene='scenes/stack/scene.json';
  await ai.call('world.create',{name:'stack',chunks:[1,1],chunkSize:64});
  const height=async(x=4)=>{
    const r=await ai.call('terrain.get',{scene,chunks:['0_0']});
    return Buffer.from(r.chunks[0].heights,'base64').readUInt16LE(2*(8*129+x*2));
  };
  const base=await height();
  const layer=(action:string,id?:string,patch={})=>ai.call('terrain.heightLayer',{scene,action,id,...patch});
  const {id}=await layer('add');
  await ai.call('terrain.edit',{scene,heightLayer:id,ops:[{op:'raise',center:[4,4],radius:2,amount:4}]});
  const raised=await height();
  expect(raised).toBeGreaterThan(base);
  await layer('update',id,{visible:false});
  expect(await height()).toBe(base);
  await layer('update',id,{visible:true,opacity:.5});
  expect(await height()).toBe(Math.round((raised+base)/2));
  await layer('update',id,{opacity:1});
  const owner=(await ai.call('scene.edit',{scene,ops:[{op:'create',ref:'r',components:{Transform:{},Spline:{road:true}}}]})).refs.r;
  const fit=(x:number)=>ai.call('terrain.fitRoad',{scene,owners:[owner],triangles:[[x-2,10,2,x+2,10,2,x,10,7]],shoulder:1});
  await fit(4);
  const road=await height();
  expect(road).toBeGreaterThan(raised);
  await ai.call('file.flush');
  core.project.dropSceneState(scene);
  expect(await height()).toBe(road);
  await fit(14);
  expect(await height()).toBe(raised);
  expect(await height(14)).toBe(road);
  await fit(4);
  // 无视口、未调用 terrain.get 的工程也要同步写出删路后的合成高度。
  await ai.call('file.flush');
  core.project.dropSceneState(scene);
  const del=await ai.call('scene.edit',{scene,ops:[{op:'delete',id:owner}]});
  await ai.call('file.flush');
  expect((await core.project.getScene(scene)).onRoadChanges).toBeDefined();
  expect(await height()).toBe(raised);
  await ai.call('history.undo',{txn:del.txn});
  expect(await height()).toBe(road);
  await ai.call('history.redo',{txn:del.txn});
  expect(await height()).toBe(raised);
  const retained=async()=> (await ai.call('world.info',{scene})).heightLayers.find((l:{owner?:string})=>l.owner===owner);
  const kept=await retained();
  expect(kept).toMatchObject({visible:false,detached:true});
  await layer('update',kept.id,{visible:true});
  expect(await height()).toBe(road);
  await ai.call('file.flush');
  core.project.dropSceneState(scene);
  expect(await height()).toBe(road);
  await layer('update',kept.id,{visible:false});
  expect(await height()).toBe(raised);
  await layer('remove',id);
  expect(await height()).toBe(base);
  await layer('update',kept.id,{visible:true});
  expect(await height()).toBe(road);
  await ai.call('file.flush');
  const playerDir=path.join(dir,'.aige','test-player');
  await fs.mkdir(playerDir,{recursive:true});
  await fs.writeFile(path.join(playerDir,'player.js'),'// test');
  await fs.writeFile(path.join(playerDir,'index.html'),'<html></html>');
  const {outDir}=await buildWeb(core.project,{playerDir,scenes:[scene]});
  const sidecar='scenes/stack/terrain/0_0.height.png.layers';
  expect(existsSync(path.join(dir,sidecar))).toBe(true);
  expect(existsSync(path.join(outDir,'project',sidecar))).toBe(false);
  expect(JSON.parse(await fs.readFile(path.join(outDir,'project',scene),'utf8')).settings.world.heightLayers).toBeUndefined();
  expect((await retained()).visible).toBe(true);
});

it('重载后切换旧雕刻层，隐藏层拒绝笔画且不污染基础高度',async()=>{
  const scene='scenes/old-layers/scene.json';
  await ai.call('world.create',{name:'old-layers',chunks:[1,1],chunkSize:64});
  const layer=(action:string,id?:string,patch={})=>ai.call('terrain.heightLayer',{scene,action,id,...patch});
  const read=async()=>Buffer.from((await ai.call('terrain.get',{scene,chunks:['0_0']})).chunks[0].heights,'base64').readUInt16LE(2*8*130);
  const paint=(id:string,amount:number)=>ai.call('terrain.edit',{scene,heightLayer:id,ops:[{op:'raise',center:[4,4],radius:1,amount}]});
  const a=(await layer('add')).id,b=(await layer('add')).id,base=await read();
  await paint(a,2);
  const first=await read();
  await paint(b,5);
  await ai.call('file.flush');
  core.project.dropSceneState(scene);
  await paint(a,3);
  await layer('update',b,{visible:false});
  expect(await read()).toBeGreaterThan(first);
  await expect(paint(b,1)).rejects.toThrow('可见');
  await layer('update',a,{visible:false});
  expect(await read()).toBe(base);
  await layer('update',b,{visible:true});
  expect(await read()).toBeGreaterThan(first);
});
