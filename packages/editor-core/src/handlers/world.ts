// 大场景、地形、植被、导航的 Core RPC（docs/03 第 4.3 节、docs/04 第 6、8 节、docs/07）。
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DEFAULT_CHUNK_SIZE, roadOwner, entityMatrices, invert, transformPoint, type RoadData, fitRoad, applyTerrainOp, buildNavGeometry, chunkHeightRange, chunkKey, createScene, decodePng, defaultFoliageType, eraseFoliage, FOLIAGE_MESHES, foliageCount,
  importHeightmap, MAX_LAYERS, newId, normalizeWorldSettings, pngToGray01, reprojectFoliage, ruleRect, scatterFoliage, TerrainChunk, TerrainField, worldBounds, worldSettingsOf,
  type FoliageChunk, type FoliageType, type Issue, type SceneDoc, type ScatterRule, type TerrainOp, type WorldSettings,
} from '@aige/core';
import { CoreError } from '../errors';
import { atomicWrite, resolveInside, sha1 } from '../fsutil';
import type { ProjectService, SceneState } from '../project';
import type { CoreServer } from '../server';
import { isLargeScenePath, splitLargeScene } from '../world/large-scene';
import { tablesExt } from '../tables-ext';
import '../world/prefab-nav-check';
import { navBoundsOf } from '../world/nav-bounds';
import { bakeNav, type NavBakeInput, type NavBakeOutput } from '../world/nav-bake';
import { composeHeight, owners, refreshRoadLayers, replacePatch, sculpt } from '../world/height-layers';
import { WorldStore, zinflate } from '../world/store';

type Handler = (params: Record<string, unknown>, client: { role: string }) => Promise<unknown>;

const stores = new WeakMap<ProjectService, Map<string, WorldStore>>();

/** 取大场景的地形/植被数据（第一次访问时读入全部区块） */
export async function worldStore(p: ProjectService, scene?: string): Promise<WorldStore> {
  const st = await p.getScene(scene ?? p.activeScene);
  if (!st.large || !worldSettingsOf(st.doc)) throw new CoreError('VALIDATION_FAILED', st.rel + ' 不是大场景', [], ['用 world_manage(action="create") 新建大场景（scenes/<名字>/scene.json）']);
  let m = stores.get(p);
  if (!m) { m = new Map(); stores.set(p, m); }
  let s = m.get(st.rel);
  if (!s || s.st !== st) {
    s = new WorldStore(p.root, st);
    m.set(st.rel, s);
    const store = s;
    st.onRoadChanges=changes=>{
      const ids=new Set(changes.filter(c=>roadOwner(c.before??undefined)!==roadOwner(c.after??undefined)).map(c=>c.id));
      if(!ids.size) return;
      const chunks=refreshRoadLayers(store,ids);
      if(chunks.length) {
        p.notify({type:'terrain.changed',scene:st.rel,chunks});
        p.notify({type:'foliage.changed',scene:st.rel,chunks});
      }
    };
    p.flushHooks.add(() => store.flush());
  }
  await s.loadAll();
  return s;
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const vec2 = (v: unknown): [number, number] | undefined => (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number') ? [v[0], v[1]] : undefined);
const rectOf = (v: unknown): { min: [number, number]; max: [number, number] } | undefined => {
  const r = v as { min?: unknown; max?: unknown } | undefined;
  const a = vec2(r?.min), b = vec2(r?.max);
  return a && b ? { min: a, max: b } : undefined;
};

function setWorldSettings(p: ProjectService, st: SceneState, w: WorldSettings): void {
  st.doc.settings = { ...st.doc.settings, world: JSON.parse(JSON.stringify(w)) };
  p.touchScene(st);
  p.notify({ type: 'scene.settings', scene: st.rel, settings: st.doc.settings });
}

const OPS = ['raise', 'lower', 'smooth', 'flatten', 'set', 'noise', 'paint', 'tint', 'import'];

function validateTerrainOps(s: WorldSettings, ops: unknown): Issue[] {
  const issues: Issue[] = [];
  if (!Array.isArray(ops) || !ops.length) return [{ path: 'ops', reason: '至少需要一个操作' }];
  ops.forEach((o: Record<string, unknown>, i) => {
    const p = 'ops[' + i + ']';
    if (!OPS.includes(o?.op as string)) { issues.push({ path: p + '.op', reason: '必须是 ' + OPS.join(' / ') }); return; }
    if (o.op === 'tint' && (typeof o.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(o.color))) issues.push({ path: p + '.color', reason: '请选择 #RRGGBB 颜色' });
    if (o.slope !== undefined) {
      const range = o.slope;
      if (o.op !== 'paint' || !Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite)
        || range[0] < 0 || range[1] > 90 || range[0] > range[1]) {
        issues.push({ path: p + '.slope', reason: '仅 paint 支持坡度范围 [最小度数, 最大度数]，需满足 0 ≤ 最小值 ≤ 最大值 ≤ 90' });
      }
    }
    if (o.op === 'import') { if (typeof o.file !== 'string') issues.push({ path: p + '.file', reason: '缺少高度图文件（项目内相对路径或本机绝对路径，PNG 8/16 位）' }); return; }
    if (!o.region && !vec2(o.center) && !(Array.isArray(o.points) && o.points.length)) issues.push({ path: p, reason: '需要 center [x, z]、points [[x, z], ...] 或 region { min: [x, z], max: [x, z] }' });
    if (o.region && !rectOf(o.region)) issues.push({ path: p + '.region', reason: '格式：{ min: [x, z], max: [x, z] }' });
    if (o.radius !== undefined && !(typeof o.radius === 'number' && o.radius > 0 && o.radius <= 512)) issues.push({ path: p + '.radius', reason: '必须在 0～512 米之间' });
    for (const k of ['strength', 'falloff']) if (o[k] !== undefined && !(typeof o[k] === 'number' && (o[k] as number) >= 0 && (o[k] as number) <= 1)) issues.push({ path: p + '.' + k, reason: '必须在 0～1 之间' });
    if (o.op === 'paint' && !(Number.isInteger(o.layer) && (o.layer as number) >= 0 && (o.layer as number) < s.layers.length)) issues.push({ path: p + '.layer', reason: '图层序号必须在 0～' + (s.layers.length - 1) + ' 之间（' + s.layers.map((l, k) => k + '=' + l.name).join('，') + '）' });
    if (o.op === 'set' && typeof o.height !== 'number') issues.push({ path: p + '.height', reason: 'set 需要目标高度 height（米）' });
  });
  return issues;
}

export function worldHandlers(server: CoreServer): Record<string, Handler> {
  const p = server.project;
  p.prepareRoadLayers=scene=>worldStore(p,scene);
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const src = (c: { role: string }) => (c.role === 'mcp' ? 'ai' : 'user') as 'ai' | 'user';

  /** 地形 + 植被的可撤销事务：mutate 里通过 tmut/fmut 拿可修改的区块（第一次访问时备份） */
  async function worldTxn(store: WorldStore, label: string, source: 'ai' | 'user', mutate: (tmut: (k: string) => TerrainChunk, fmut: (k: string) => FoliageChunk) => Promise<void> | void, settingsAfter?: WorldSettings, brushLayer?:string) {
    const tBefore = new Map<string, TerrainChunk>();
    const fBefore = new Map<string, FoliageChunk>();
    const settingsBefore = store.settings;
    const tmut = (k: string) => { const c = store.mutable(k); if (!tBefore.has(k)) tBefore.set(k, c.clone()); return c; };
    const fmut = (k: string) => { let c = store.foliage.get(k); if (!c) { c = {}; store.foliage.set(k, c); } if (!fBefore.has(k)) fBefore.set(k, JSON.parse(JSON.stringify(c))); return c; };
    if (settingsAfter) setWorldSettings(p, store.st, settingsAfter);
    try {
      await mutate(tmut, fmut);
      if (brushLayer!==undefined) {
        const layers=settingsBefore.heightLayers??[], active=owners(store);
        const layer=layers.find(l=>l.id===brushLayer);
        if(brushLayer && (!layer || layer.owner || !layer.visible || !layer.opacity)) throw new CoreError('VALIDATION_FAILED','请选择可见的雕刻层');
        for(const [key,before] of tBefore) sculpt(store.terrain.get(key)!,before,layer,layers,active);
      }
    } catch (e) {
      for (const [k, c] of tBefore) store.terrain.set(k, c);
      for (const [k, c] of fBefore) store.foliage.set(k, c);
      if (settingsAfter) setWorldSettings(p, store.st, settingsBefore);
      throw e;
    }
    // 地形变了：植被贴回地面
    if (tBefore.size) {
      const field = store.field();
      for (const k of tBefore.keys()) {
        const c = store.foliage.get(k);
        if (!c || !foliageCount(c)) continue;
        const copy = JSON.parse(JSON.stringify(c)) as FoliageChunk;
        if (reprojectFoliage(field, copy)) Object.assign(fmut(k), copy);
      }
    }
    const tAfter = new Map([...tBefore.keys()].map((k) => [k, store.terrain.get(k)!.clone()] as const));
    const fAfter = new Map([...fBefore.keys()].map((k) => [k, JSON.parse(JSON.stringify(store.foliage.get(k) ?? {})) as FoliageChunk] as const));
    if (!tBefore.size && !fBefore.size && !settingsAfter) return { txn: null, terrain: [] as string[], foliage: [] as string[] };
    const apply = (t: Map<string, TerrainChunk>, f: Map<string, FoliageChunk>, s: WorldSettings | undefined) => {
      if (s) setWorldSettings(p, store.st, s);
      for (const [k, c] of t) store.terrain.set(k, c.clone());
      for (const [k, c] of f) store.foliage.set(k, JSON.parse(JSON.stringify(c)));
      store.markTerrain(t.keys());
      store.markFoliage(f.keys());
      if (t.size) p.notify({ type: 'terrain.changed', scene: store.st.rel, chunks: [...t.keys()] });
      if (f.size) p.notify({ type: 'foliage.changed', scene: store.st.rel, chunks: [...f.keys()] });
    };
    store.markTerrain(tBefore.keys());
    store.markFoliage(fBefore.keys());
    const fullLabel = source === 'ai' ? 'AI：' + label : label;
    const txn = p.history.push({
      label: fullLabel, source, scene: store.st.rel, changes: [],
      custom: { undo: async () => apply(tBefore, fBefore, settingsAfter ? settingsBefore : undefined), redo: async () => apply(tAfter, fAfter, settingsAfter), count: tBefore.size + fBefore.size + (settingsAfter ? 1 : 0) },
    });
    if (tBefore.size) p.notify({ type: 'terrain.changed', scene: store.st.rel, chunks: [...tBefore.keys()] });
    if (fBefore.size) p.notify({ type: 'foliage.changed', scene: store.st.rel, chunks: [...fBefore.keys()] });
    p.notify({ type: 'history.changed' });
    return { txn: txn.id, terrain: [...tBefore.keys()], foliage: [...fBefore.keys()] };
  }

  async function readHeightmap(file: string): Promise<{ gray: Float32Array; w: number; h: number }> {
    const abs = path.isAbsolute(file) ? file : resolveInside(p.root, file);
    let bytes: Buffer;
    try { bytes = await fs.readFile(abs); } catch { throw new CoreError('NOT_FOUND', '高度图文件不存在：' + file); }
    let img;
    try { img = await decodePng(new Uint8Array(bytes), zinflate); } catch (e) { throw new CoreError('VALIDATION_FAILED', '高度图读取失败：' + (e as Error).message, [], ['用 8 位或 16 位灰度 PNG']); }
    return { gray: pngToGray01(img), w: img.width, h: img.height };
  }

  function worldSummary(store: WorldStore) {
    const s = store.settings;
    const foliage: Record<string, number> = {};
    for (const c of store.foliage.values()) for (const [id, a] of Object.entries(c)) foliage[id] = (foliage[id] ?? 0) + a.length / 5;
    let h0 = Infinity, h1 = -Infinity;
    const seen = new Set<Uint16Array>();
    for (const c of store.terrain.values()) { if (seen.has(c.heights)) continue; seen.add(c.heights); const [a, b] = chunkHeightRange(s, c); h0 = Math.min(h0, a); h1 = Math.max(h1, b); }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return { heightLayers:s.heightLayers??[], chunkSize: s.chunkSize, heightRes: s.heightRes, gridSpacing: s.chunkSize / (s.heightRes - 1), chunks: s.chunks.length, bounds: worldBounds(s), heightRange: Number.isFinite(h0) ? [r2(h0), r2(h1)] : null, layers: s.layers.map((l, i) => ({ index: i, ...l })), foliageTypes: s.foliage, foliage, foliageTotal: Object.values(foliage).reduce((a, b) => a + b, 0), streaming: s.streaming, nav: s.nav };
  }

  // ---------- 导航烘焙 ----------
  const navCachePath = navCachePathOf;
  const workerFile = (() => { try { return path.join(path.dirname(fileURLToPath(import.meta.url)), 'nav-worker.mjs'); } catch { return ''; } })();

  function runBake(input: NavBakeInput, signal: AbortSignal): Promise<NavBakeOutput & { inWorker: boolean }> {
    if (!workerFile || !existsSync(workerFile)) return bakeNav(input).then((r) => ({ ...r, inWorker: false }));
    return new Promise((resolve, reject) => {
      const w = new Worker(workerFile);
      const done = () => { void w.terminate(); };
      signal.addEventListener('abort', () => { done(); reject(Object.assign(new Error('任务已取消'), { name: 'JobCancelled' })); });
      w.once('message', (m: { ok: boolean; error?: string } & NavBakeOutput) => { done(); if (m.ok) resolve({ data: m.data, stats: m.stats, inWorker: true }); else reject(Object.assign(new Error(m.error), { code: 'VALIDATION_FAILED' })); });
      w.once('error', (e) => { done(); reject(e); });
      w.postMessage(input, [input.positions.buffer as ArrayBuffer, input.indices.buffer as ArrayBuffer]);
    });
  }

  return {
    'world.create': async (params, c) => {
      const name = str(params.name);
      if (!name || !/^[a-z0-9_-]+$/i.test(name)) throw new CoreError('VALIDATION_FAILED', 'name 必须是字母、数字、- 或 _（作为 scenes/<name>/ 目录名）');
      if (Array.isArray(params.layers) && params.layers.length > MAX_LAYERS) throw new CoreError('VALIDATION_FAILED', '地形最多支持 ' + MAX_LAYERS + ' 层');
      const rel = 'scenes/' + name + '/scene.json';
      if (existsSync(path.join(p.root, rel))) throw new CoreError('CONFLICT', '场景已经存在：' + rel, [], ['换一个名字，或直接 project_open 后用这个场景']);
      const size = vec2(params.chunks) ?? [4, 4];
      const [nx, nz] = size;
      if (![nx, nz, nx * nz].every(v => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff)) throw new CoreError('VALIDATION_FAILED', '地块数必须为可表示的正整数');
      const chunkSize = num(params.chunkSize, DEFAULT_CHUNK_SIZE);
      if (chunkSize < 16 || chunkSize > 256) throw new CoreError('VALIDATION_FAILED', 'chunkSize 必须在 16～256 米之间');
      const x0 = -Math.floor(nx / 2), z0 = -Math.floor(nz / 2);
      const chunks: string[] = [];
      for (let z = z0; z < z0 + nz; z++) for (let x = x0; x < x0 + nx; x++) chunks.push(chunkKey(x, z));
      const settings = normalizeWorldSettings({ chunkSize, chunks, heightRange: (vec2(params.heightRange) as [number, number]) ?? undefined, layers: Array.isArray(params.layers) ? params.layers as never : undefined });
      const doc = createScene({ world: settings, navmesh: { agentRadius: settings.nav.agentRadius } });
      doc.entities.push(
        { id: newId('e'), name: 'SkyLight', parent: null, components: { Transform: { pos: [0, 8, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, SkyLight: {} } },
        { id: newId('e'), name: 'Sun', parent: null, components: { Transform: { pos: [0, 30, 0], rot: [-55, 35, 0], scale: [1, 1, 1] }, Light: { type: 'directional', color: '#fff4e0', intensity: 2.2, range: 0, angle: 45, castShadow: true } } },
      );
      const source = str(params.sourceScene);
      if (source) {
        const original = await p.getScene(source);
        if (original.large || original.doc.settings.world) throw new CoreError('VALIDATION_FAILED', '源场景已经包含地形');
        const copy = structuredClone(original.doc);
        doc.settings = { ...copy.settings, ...doc.settings };
        // 仅排除与默认地面完全相同且没有子物体的占位板，保留用户编辑过的地面。
        const { defaultSceneEntities } = await import('../scenes');
        const ground = defaultSceneEntities()[0]!;
        const { isDeepStrictEqual } = await import('node:util');
        doc.entities = copy.entities.filter(e => e.name !== 'Ground' || !isDeepStrictEqual({ ...e, id: ground.id }, ground)
          || copy.entities.some(child => child.parent === e.id));
      }
      // 补齐组件默认值
      const { normalizeComponent, getComponentDef } = await import('@aige/core');
      if (!source) for (const e of doc.entities) for (const [k, v] of Object.entries(e.components)) e.components[k] = normalizeComponent(getComponentDef(k)!, v, k).value;
      for (const [f, text] of splitLargeScene(rel, doc)) await atomicWrite(path.join(p.root, f), text);
      const store = await worldStore(p, rel);
      const base = num(params.baseHeight, 0);
      const noise = params.noise as { amount?: number; scale?: number; seed?: number } | undefined;
      const sparse = chunks.length > 64 && !base && !num(noise?.amount, 0);
      if (!sparse) for (const k of chunks) store.terrain.set(k, TerrainChunk.flat(k, settings, base));
      if (noise && num(noise.amount, 0) !== 0) {
        const b = worldBounds(settings);
        applyTerrainOp(store.field(), { op: 'noise', region: { min: b.min, max: b.max }, falloff: 0, amount: num(noise.amount, 4), scale: num(noise.scale, 48), seed: num(noise.seed, 1) }, (k) => store.terrain.get(k)!);
      }
      if (!sparse) store.markTerrain(chunks);
      await store.flush();
      if (params.setActive !== false) await p.setActiveScene(rel);
      void c;
      return { scene: rel, ...worldSummary(store) };
    },

    'world.info': async (params) => {
      const store = await worldStore(p, str(params.scene));
      const st = store.st;
      const nav = await fs.readFile(path.join(p.root, navCachePath(st.rel) + '.json'), 'utf8').then((t) => JSON.parse(t)).catch(() => null);
      return { scene: st.rel, entities: st.doc.entities.length, ...worldSummary(store), navmesh: nav ? { bakedAt: nav.bakedAt, stats: nav.stats, stale: nav.inputHash !== undefined && nav.inputHash !== navInputHash(store) } : null };
    },

    /** 修改地形图层、植被类型、流式半径、导航参数（可撤销） */
    'world.configure': async (params, c) => {
      const store = await worldStore(p, str(params.scene));
      const cur = store.settings;
      const set = (params.set ?? {}) as Partial<WorldSettings>;
      const issues: Issue[] = [];
      const next: WorldSettings = JSON.parse(JSON.stringify(cur));
      if (set.layers !== undefined) {
        if (!Array.isArray(set.layers) || !set.layers.length || set.layers.length > MAX_LAYERS) issues.push({ path: 'set.layers', reason: '1～' + MAX_LAYERS + ' 个图层' });
        else next.layers = normalizeWorldSettings({ layers: set.layers }).layers;
      }
      if (set.foliage !== undefined) {
        if (!Array.isArray(set.foliage)) issues.push({ path: 'set.foliage', reason: '必须是植被类型数组' });
        else next.foliage = set.foliage.map((f, i) => {
          if (f?.scale !== undefined && (!vec2(f.scale) || !f.scale.every(Number.isFinite) || f.scale[0] <= 0 || f.scale[1] < f.scale[0])) issues.push({ path: 'set.foliage[' + i + '].scale', reason: '缩放需满足 0 < 最小值 ≤ 最大值' });
          if (!f?.id) issues.push({ path: 'set.foliage[' + i + '].id', reason: '缺少 id' });
          return defaultFoliageType(String(f?.id), (FOLIAGE_MESHES as readonly string[]).includes(f?.mesh as string) ? f.mesh : 'bush', f);
        });
      }
      if (set.streaming) next.streaming = { ...next.streaming, ...set.streaming };
      if (set.nav) next.nav = { ...next.nav, ...set.nav };
      if (next.streaming.unloadRadius <= next.streaming.loadRadius) issues.push({ path: 'set.streaming', reason: 'unloadRadius 必须大于 loadRadius（两者之间是滞回区间）' });
      if (issues.length) throw new CoreError('VALIDATION_FAILED', '大场景设置无效', issues);
      const r = await worldTxn(store, str(params.label) ?? '修改大场景设置', src(c), () => {}, next);
      return { txn: r.txn, ...worldSummary(store) };
    },

    'terrain.snapRoad': async (params,c) => {
      const store=await worldStore(p,str(params.scene));
      const entities=store.st.doc.entities;
      const road=entities.find(e=>e.id===params.id);
      const s=road?.components.Spline as RoadData|undefined;
      if (!road || !s?.road) throw new CoreError('VALIDATION_FAILED','请选择一条道路');
      const m=entityMatrices(entities)(road.id), inverse=invert(m);
      const field=store.field(), size=store.settings.chunkSize, keys=new Set(store.settings.chunks);
      const detach=params.detach===true;
      let snapped=0, outside=0, locked=0;
      const points=s.points.map((point,i)=>{
        if (!detach && ((i===0 && s.startJunction) || (i===s.points.length-1 && s.endJunction))) {
          locked++; return point;
        }
        const [x,,z]=transformPoint(m,point);
        // 采样落在公共边时允许使用两侧任一地块，包括地图外沿。
        const xs=[Math.floor(x/size),Math.ceil(x/size)-1], zs=[Math.floor(z/size),Math.ceil(z/size)-1];
        if (!xs.some(a=>zs.some(b=>keys.has(chunkKey(a,b))))) { outside++; return point; }
        snapped++;
        return transformPoint(inverse,[x,field.heightAt(x,z),z]);
      });
      if (!snapped) return {snapped,outside,locked};
      const set:Record<string,unknown>={'components.Spline.points':points};
      if (detach) {
        set['components.Spline.startJunction']=null;
        set['components.Spline.endJunction']=null;
      }
      const result=await p.edit(store.st.rel,[{op:'update',id:road.id,set}],'道路控制点吸附地形',src(c));
      return {txn:result.txn,snapped,outside,locked};
    },

    'terrain.heightLayer':async(params,c)=>{
      const store=await worldStore(p,str(params.scene)), next=store.settings;
      const layers=next.heightLayers=structuredClone(next.heightLayers??[]);
      const i=layers.findIndex(l=>l.id===params.id);
      const name=str(params.name)?.trim().slice(0,64);
      let id:string;
      if(params.action==='add') {
        id=newId('e');
        layers.push({id,name:name||'雕刻层 '+(layers.length+1),visible:true,opacity:1});
      } else {
        const layer=layers[i];
        if(!layer) throw new CoreError('VALIDATION_FAILED','高度层不存在');
        id=layer.id;
        if(params.action==='remove') layers.splice(i,1);
        else if(params.action==='update') {
          if(name) layer.name=name;
          if(typeof params.visible==='boolean') layer.visible=params.visible;
          if(typeof params.opacity==='number' && Number.isFinite(params.opacity)) layer.opacity=Math.max(0,Math.min(1,params.opacity));
        } else throw new CoreError('VALIDATION_FAILED','未知高度层操作');
      }
      const r=await worldTxn(store,'编辑地形高度层',src(c),mutate=>{
        if(params.action==='add' || (params.action==='update' && params.visible===undefined && params.opacity===undefined)) return;
        const active=owners(store);
        for(const [key,chunk] of store.terrain) if(chunk.stack?.patches[id]) {
          const out=mutate(key);
          if(params.action==='remove') replacePatch(out,id,[]);
          composeHeight(out,layers,active);
        }
      },next);
      return {id,txn:r.txn};
    },

    'terrain.fitRoad': async (params, c) => {
      const store = await worldStore(p, str(params.scene));
      const { triangles, shoulder } = params;
      if (!Array.isArray(triangles) || !triangles.length || triangles.length > 32768 ||
          triangles.some(t => !Array.isArray(t) || t.length !== 9 || !t.every(Number.isFinite)) ||
          typeof shoulder !== 'number' || !(shoulder >= 0 && shoulder <= 32))
        throw new CoreError('VALIDATION_FAILED', '请选择有效路面（最多 32768 个三角形），路肩范围 0～32 米');
      const ids=params.owners;
      if(ids===undefined) {
        const legacy=await worldTxn(store,'地形贴合道路',src(c),mutate=>fitRoad(store.settings,triangles,shoulder,mutate),undefined,'');
        return {txn:legacy.txn,chunks:legacy.terrain};
      }
      const active=owners(store), next=store.settings, layers=next.heightLayers=structuredClone(next.heightLayers??[]);
      if(!Array.isArray(ids) || ids.length!==triangles.length || ids.some(k=>!active.has(k)))
        throw new CoreError('VALIDATION_FAILED','请选择有效的道路或路口');
      const groups=new Map<string,number[][]>();
      triangles.forEach((t,i)=>{
        const key=ids[i]!;
        if(!groups.has(key)) groups.set(key,[]);
        groups.get(key)!.push(t);
      });
      const byOwner=new Map(layers.filter(l=>l.owner && !l.detached).map(l=>[l.owner,l]));
      const names=new Map(store.st.doc.entities.map(e=>[e.id,e.name]));
      const patches=new Map<string,Map<string,number[]>>();
      for(const [key,group] of groups) {
        let layer=byOwner.get(key);
        if(!layer) {
          layer={id:newId('e'),owner:key,name:(names.get(key)??'道路')+' · '+key.slice(-4),visible:true,opacity:1};
          layers.push(layer);
        }
        const patch=new Map<string,number[]>();
        fitRoad(next,group,shoulder,k=>store.terrain.get(k)!,(k,index,target,weight)=>{
          if(!patch.has(k)) patch.set(k,[]);
          patch.get(k)!.push(index,target,weight);
        });
        if(patch.size || byOwner.has(key)) patches.set(layer.id,patch);
        else layers.splice(layers.indexOf(layer),1);
      }
      if(!patches.size) throw new CoreError('VALIDATION_FAILED','路面没有覆盖地形采样点');
      const r=await worldTxn(store,'更新道路高度层',src(c),mutate=>{
        for(const [key,chunk] of store.terrain) {
          // 一块地只复制一次补丁索引；未变化的数组继续由前后快照共享。
          let updated:Record<string,number[]>|undefined;
          for(const [id,patch] of patches) {
            const data=patch.get(key);
            if(!data && !chunk.stack?.patches[id]) continue;
            updated??={...chunk.stack?.patches};
            if(data) updated[id]=data; else delete updated[id];
          }
          if(updated) {
            const out=mutate(key);
            out.stack={base:chunk.stack?.base??chunk.heights.slice(),patches:updated};
            composeHeight(out,layers,active);
          }
        }
      },next);
      return {txn:r.txn,chunks:r.terrain};
    },

    'terrain.edit': async (params, c) => {
      const store = await worldStore(p, str(params.scene));
      const s = store.settings;
      const issues = validateTerrainOps(s, params.ops);
      if (issues.length) throw new CoreError('VALIDATION_FAILED', '地形操作无效（' + issues.length + ' 处）', issues);
      const ops = params.ops as (Omit<TerrainOp, 'op'> & { op: string; file?: string; range?: [number, number] })[];
      const imports = new Map<number, Awaited<ReturnType<typeof readHeightmap>>>();
      for (const [i, o] of ops.entries()) if (o.op === 'import') imports.set(i, await readHeightmap(o.file!));
      const label = str(params.label) ?? (ops.length === 1 ? '地形：' + ops[0]!.op : '地形：' + ops.length + ' 个操作');
      const r = await worldTxn(store, label, src(c), (tmut) => {
        for (const [i, o] of ops.entries()) {
          if (o.op === 'import') {
            const img = imports.get(i)!;
            const b = worldBounds(s);
            const reg = rectOf(o.region) ?? b;
            importHeightmap(store.field(), img.gray, img.w, img.h, { x0: reg.min[0], z0: reg.min[1], x1: reg.max[0], z1: reg.max[1] }, vec2(o.range) ?? [0, 50], tmut);
          } else applyTerrainOp(store.field(), o as TerrainOp, tmut);
        }
      },undefined,ops.some(o=>o.op!=='paint' && o.op!=='tint')?str(params.heightLayer)??'':undefined);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      let h0 = Infinity, h1 = -Infinity;
      for (const k of r.terrain) { const [a, b] = chunkHeightRange(s, store.terrain.get(k)!); h0 = Math.min(h0, a); h1 = Math.max(h1, b); }
      return { scene: store.st.rel, txn: r.txn, chunks: r.terrain, foliageReprojected: r.foliage.length, heightRange: r.terrain.length ? [r2(h0), r2(h1)] : null };
    },

    'foliage.scatter': async (params, c) => {
      const store = await worldStore(p, str(params.scene));
      const cur = store.settings;
      const issues: Issue[] = [];
      let nextSettings: WorldSettings | undefined;
      if (Array.isArray(params.types) && params.types.length) {
        const list = [...cur.foliage];
        (params.types as Partial<FoliageType>[]).forEach((t, i) => {
          if (!t?.id || !/^[a-z0-9_-]+$/i.test(t.id)) { issues.push({ path: 'types[' + i + '].id', reason: 'id 必须是字母、数字、- 或 _' }); return; }
          if (t.mesh && !(FOLIAGE_MESHES as readonly string[]).includes(t.mesh)) issues.push({ path: 'types[' + i + '].mesh', reason: '内置网格：' + FOLIAGE_MESHES.join(' / ') });
          const k = list.findIndex((x) => x.id === t.id);
          const merged = defaultFoliageType(t.id, (t.mesh ?? list[k]?.mesh ?? 'bush') as FoliageType['mesh'], { ...(k >= 0 ? list[k] : {}), ...t });
          if (k >= 0) list[k] = merged; else list.push(merged);
        });
        nextSettings = { ...cur, foliage: list };
      }
      const s = nextSettings ?? cur;
      const action = params.action === 'erase' ? 'erase' : params.action === 'replace' ? 'replace' : 'add';
      const rules = (Array.isArray(params.rules) ? params.rules : []) as ScatterRule[];
      if (action !== 'erase' && !rules.length) issues.push({ path: 'rules', reason: '至少一条布置规则' });
      rules.forEach((r, i) => {
        if (!s.foliage.some((f) => f.id === r?.type)) issues.push({ path: 'rules[' + i + '].type', reason: '植被类型不存在：' + r?.type + '；已有：' + (s.foliage.map((f) => f.id).join('、') || '无') + '（用 types 定义）' });
        if (!(typeof r?.density === 'number' && r.density > 0 && r.density <= 50)) issues.push({ path: 'rules[' + i + '].density', reason: '每平方米株数，0～50' });
        if (r?.region && !rectOf(r.region)) issues.push({ path: 'rules[' + i + '].region', reason: '格式：{ min: [x, z], max: [x, z] }' });
        if (r?.layer && !(Number.isInteger(r.layer.index) && r.layer.index >= 0 && r.layer.index < s.layers.length)) issues.push({ path: 'rules[' + i + '].layer.index', reason: '图层序号 0～' + (s.layers.length - 1) });
      });
      if (issues.length) throw new CoreError('VALIDATION_FAILED', '植被布置参数无效（' + issues.length + ' 处）', issues, ['用 world_manage(action="info") 查看植被类型和图层']);
      const results: unknown[] = [];
      let removed = 0;
      const label = str(params.label) ?? (action === 'erase' ? '擦除植被' : '布置植被：' + rules.map((r) => r.type).join('、'));
      const b = worldBounds(s);
      const field = () => new TerrainField(s, (k) => store.terrain.get(k));
      const r = await worldTxn(store, label, src(c), (_t, fmut) => {
        const get = (k: string) => store.foliage.get(k);
        if (action === 'erase') {
          const e = params.erase as { region?: unknown; polygon?: [number, number][]; polygons?: [number, number][][]; types?: string[] } | undefined;
          const polys = e?.polygons?.length ? e.polygons : [e?.polygon];
          for (const poly of polys) {
            const rect = ruleRect(s, { region: rectOf(e?.region), polygon: poly }, b);
            removed += eraseFoliage(s, rect, poly, e?.types, get, fmut).removed;
          }
          return;
        }
        for (const rule of rules) {
          if (action === 'replace') removed += eraseFoliage(s, ruleRect(s, { region: rule.region, polygon: rule.polygon }, b), rule.polygon, [rule.type], get, fmut).removed;
          const out = scatterFoliage(field(), rule, b, get, fmut);
          results.push({ type: rule.type, ...out.stats });
        }
      }, nextSettings);
      const total = [...store.foliage.values()].reduce((n, c2) => n + foliageCount(c2), 0);
      return { scene: store.st.rel, txn: r.txn, action, results, removed, chunks: r.foliage, total };
    },

    'terrain.get': async (params) => {
      const store = await worldStore(p, str(params.scene));
      const keys = Array.isArray(params.chunks) ? params.chunks.map(String) : store.settings.chunks;
      return { scene: store.st.rel, chunks: keys.map((k) => store.encodeChunk(k)).filter(Boolean) };
    },

    'foliage.get': async (params) => {
      const store = await worldStore(p, str(params.scene));
      const keys = Array.isArray(params.chunks) ? params.chunks.map(String) : store.settings.chunks;
      return { scene: store.st.rel, chunks: keys.map((k) => ({ key: k, types: store.foliage.get(k) ?? {} })) };
    },

    'navmesh.bake': async (params) => {
      const st = await p.getScene(str(params.scene) ?? p.activeScene);
      const large = !!(st.large && worldSettingsOf(st.doc));
      const job = server.jobs.start('navmesh_bake', '烘焙导航网格：' + st.rel, async (ctx) => {
        ctx.progress(5, '收集几何');
        const store = large ? await worldStore(p, st.rel) : null;
        const s = store ? store.settings : null;
        const nav = { ...(s?.nav ?? normalizeWorldSettings({}).nav), ...((params.nav as object) ?? {}) };
        // 预制体实例展开后再收集碰撞体（房间、建筑等预制体里的地面和墙也参与烘焙）
        const entities = await navEntities(p, st.rel, st.doc);
        const geo = buildNavGeometry(s, store ? store.field() : null, entities, store ? store.foliage : null, num(params.terrainStep, s ? (s.heightRes - 1) / 128 : 1), navBoundsOf(p, entities));
        if (!geo.indices.length) throw new CoreError('VALIDATION_FAILED', '场景里没有可以行走的表面', [], ['给地面加 Collider（例如平面 + Collider），或使用大场景地形']);
        const b = s ? worldBounds(s) : null;
        const terrainArea = b ? (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) : 0;
        const inputHash = store ? navInputHash(store) : sha1(JSON.stringify(entities.filter((e) => 'Collider' in e.components)));
        ctx.progress(20, '烘焙中（' + (geo.indices.length / 3) + ' 个三角形）');
        const out = await runBake({ positions: geo.positions, indices: geo.indices, nav, terrainArea }, ctx.signal);
        ctx.check();
        ctx.progress(90, '写入缓存');
        const rel = navCachePath(st.rel);
        await fs.mkdir(path.dirname(path.join(p.root, rel)), { recursive: true });
        await fs.writeFile(path.join(p.root, rel + '.tilecache'), out.data);
        const meta = { scene: st.rel, bakedAt: new Date().toISOString(), nav, stats: out.stats, inputHash, obstacles: geo.obstacles, terrainTriangles: geo.terrainTriangles, bytes: out.data.byteLength, worker: out.inWorker };
        await atomicWrite(path.join(p.root, rel + '.json'), JSON.stringify(meta, null, 2) + '\n');
        p.notify({ type: 'navmesh.changed', scene: st.rel });
        return { cache: rel + '.tilecache', ...meta };
      }, { key: 'navmesh:' + st.rel });
      if (params.wait === true) return { job: await server.jobs.wait(job.id) };
      return { job };
    },

    'navmesh.get': async (params) => {
      const rel = str(params.scene) ?? p.activeScene;
      const base = path.join(p.root, navCachePath(rel));
      try {
        const [data, meta] = await Promise.all([fs.readFile(base + '.tilecache'), fs.readFile(base + '.json', 'utf8')]);
        return { scene: rel, data: data.toString('base64'), meta: JSON.parse(meta) };
      } catch {
        return { scene: rel, data: null, meta: null };
      }
    },
  };
}

/** 烘焙用的实体：预制体实例展开后的列表（没有预制体服务时用原文档） */
async function navEntities(p: ProjectService, rel: string, doc: SceneDoc): Promise<SceneDoc['entities']> {
  // 预制体服务挂在配表扩展上（懒加载），先确保它已经就绪
  await tablesExt(p).ready.catch(() => undefined);
  return (p.docView ? p.docView(rel, doc) : doc).entities;
}

/** 导航缓存文件的路径前缀（.tilecache / .json） */
export const navCachePathOf = (rel: string) => '.aige/cache/nav/' + rel.replace(/[\/.]/g, '_');

/** 场景的导航网格状态（project_validate、工作流检查用；合并时补）：是否烘焙、是否过期、覆盖率（只有大场景有） */
export interface NavmeshInfo {
  baked: boolean; stale: boolean; coverage: number | null; bakedAt?: string; tiles?: number;
  islands?: number; largestIslandRatio?: number;
  islandBounds?: { min: [number, number]; max: [number, number]; area: number }[];
}

export async function navmeshStatus(p: ProjectService, rel: string): Promise<NavmeshInfo> {
  const meta = await fs.readFile(path.join(p.root, navCachePathOf(rel) + '.json'), 'utf8').then((t) => JSON.parse(t)).catch(() => null);
  if (!meta) return { baked: false, stale: false, coverage: null };
  const st = await p.getScene(rel);
  const hash = st.large && worldSettingsOf(st.doc) ? navInputHash(await worldStore(p, rel)) : sha1(JSON.stringify((await navEntities(p, rel, st.doc)).filter((e) => 'Collider' in e.components)));
  return {
    baked: true, stale: meta.inputHash !== undefined && meta.inputHash !== hash,
    coverage: meta.stats?.coverage ?? null, bakedAt: meta.bakedAt, tiles: meta.stats?.tiles,
    islands: meta.stats?.islands, largestIslandRatio: meta.stats?.largestIslandRatio, islandBounds: meta.stats?.islandBounds,
  };
}

/** 导航输入的指纹：地形版本 + 碰撞体 + 有阻挡的植被数量（用于判断缓存是否过期） */
function navInputHash(store: WorldStore): string {
  const s = store.settings;
  const parts = [JSON.stringify(s.nav), JSON.stringify(s.chunks)];
  for (const k of s.chunks) parts.push(k + ':' + sha1(Buffer.from(store.terrain.get(k)?.heights.buffer ?? new ArrayBuffer(0)).toString('base64')).slice(0, 8));
  parts.push(JSON.stringify(store.st.doc.entities.filter((e) => 'Collider' in e.components).map((e) => [e.id, e.components.Transform, e.components.Collider])));
  const obs = new Set(s.foliage.filter((f) => f.obstacleRadius > 0).map((f) => f.id));
  for (const c of store.foliage.values()) for (const [id, a] of Object.entries(c)) if (obs.has(id)) parts.push(id + a.length);
  return sha1(parts.join('|'));
}

export { isLargeScenePath };