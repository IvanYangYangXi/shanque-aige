// 大场景流式加载（docs/04 第 8 节）：按相机位置算区块距离，进入加载半径就加载，超出卸载半径才卸载（中间是滞回区间）。
// 每个区块的加载顺序：地形网格 → 高度场碰撞 → （导航整张导入，见 nav.ts）→ 静态物体 → 植被 → 动态实体（常驻在 scene.json，一直存在）。
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  chunkKey, chunkOfRootEntity, parseChunkKey, TerrainField, u16ToHeight, worldSettingsOf,
  type EntityData, type FoliageChunk, type SceneDoc, type TerrainChunk, type WorldSettings,
} from '@aige/core';
import type { AssetLibrary } from '../assets';
import { layerTextures, type TerrainArrays } from './terrain-layers';
import { FoliageBatch, foliageParts } from './foliage-view';
import { toTerrainChunk, type WorldDataSource } from './source';
import { buildTerrainGeometry, buildTerrainMaterial, refreshTerrainEdges, splatTexture } from './terrain-view';

export interface StreamerHost {
  scene: THREE.Scene;
  /** 真正创建/更新实体节点（不经过流式过滤） */
  upsertNode(e: EntityData): void;
  removeNode(id: string): void;
  assets?: AssetLibrary;
  onError?: (msg: string) => void;
}

interface ChunkState {
  key: string;
  state: 'loading' | 'loaded';
  token: number;
  terrain?: TerrainChunk;
  mesh?: THREE.Mesh;
  lod: number;
  tint?: THREE.DataTexture;
  splat?: THREE.DataTexture[];
  foliageRevision?: number;
  foliage: FoliageBatch[];
  foliageData?: FoliageChunk;
  collider?: RAPIER.Collider;
  rect: [number, number, number, number];
}

let globalDensity = 1;
/** 档位的植被密度倍率（T0 0.3，见 aige-render-perf/references/tiers.md） */
export function setFoliageDensityScale(k: number): void { globalDensity = Math.max(0, Math.min(1, k)); }
export function foliageDensityScale(): number { return globalDensity; }

export { heightfieldDesc } from './heightfield';
import { heightfieldDesc } from './heightfield';

export class WorldStreamer {
  settings: WorldSettings;
  readonly group = new THREE.Group();
  readonly chunks = new Map<string, ChunkState>();
  readonly field: TerrainField;
  private entities = new Map<string, EntityData>();
  private chunkOf = new Map<string, string | null>();
  private focus = new THREE.Vector3(0, 0, 0);
  private lastPlan = new THREE.Vector3(Infinity, 0, 0);
  private tokenSeq = 0;
  private inflight = new Set<Promise<void>>();
  private layerTex: Promise<TerrainArrays> | null = null;
  private physics: { R: typeof RAPIER; world: () => RAPIER.World | null } | null = null;
  private chunkKeys: Set<string>;
  private frame = 0;
  disposed = false;
  /** 统计：区块加载耗时（毫秒），PoC 和 perf 用 */
  readonly loadTimes: number[] = [];

  constructor(readonly host: StreamerHost, doc: SceneDoc, readonly source: WorldDataSource | null) {
    this.settings = worldSettingsOf(doc)!;
    this.chunkKeys = new Set(this.settings.chunks);
    this.group.name = 'aige-world';
    host.scene.add(this.group);
    this.field = new TerrainField(this.settings, (k) => this.chunks.get(k)?.terrain);
    if (!source) host.onError?.('大场景没有数据来源，地形和植被不会显示');
  }

  /** 设置初始焦点并开始加载（ready() 等这批加载结束） */
  prime(focus: THREE.Vector3): void { this.focus.copy(focus); this.plan(true); }

  async ready(): Promise<void> { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }

  // ---------- 实体过滤 ----------
  private resolveChunk(e: EntityData, guard = 0): string | null {
    if (e.parent && guard < 64) { const p = this.entities.get(e.parent); return p ? this.resolveChunk(p, guard + 1) : null; }
    return chunkOfRootEntity(this.settings, e);
  }

  /** 记下实体；返回现在是否应该显示（常驻实体、或所在区块已加载） */
  admit(e: EntityData): boolean {
    this.entities.set(e.id, e);
    const k = this.resolveChunk(e);
    this.chunkOf.set(e.id, k);
    return k === null || this.chunks.get(k)?.state === 'loaded';
  }

  /** 世界坐标 (x, z) 所在区块是否已加载；不在任何区块里时返回 true */
  loadedAt(x: number, z: number): boolean {
    const s = this.settings.chunkSize;
    const k = Math.floor(x / s) + '_' + Math.floor(z / s);
    if (!this.chunkKeys.has(k)) return true;
    return this.chunks.get(k)?.state === 'loaded';
  }

  forget(id: string): void { this.entities.delete(id); this.chunkOf.delete(id); }

  /** 设置变化（图层、植被类型、流式半径）：更新并重建受影响的部分 */
  updateSettings(doc: SceneDoc, changed: string[] = []): void {
    const s = worldSettingsOf(doc);
    if (!s) return;
    const prev = this.settings;
    this.settings = s;
    this.chunkKeys = new Set(s.chunks);
    (this.field as { s: WorldSettings }).s = s;
    if (JSON.stringify(prev.layers) !== JSON.stringify(s.layers) || s.layers.some(l => changed.includes(l.texture ?? "") || changed.includes(l.packed ?? ""))) {
      const old = this.layerTex;
      const pending = this.layerTex = layerTextures(s, this.host.assets, msg => this.host.onError?.(msg));
      const refresh = pending.then(tex => {
        void old?.then(t => t.dispose());
        if (this.disposed || this.layerTex !== pending) return;
        for (const c of this.chunks.values()) {
          if (!c.mesh || !c.splat) continue;
          const previous = c.mesh.material as THREE.Material;
          c.mesh.material = buildTerrainMaterial(s, c.splat, tex, c.tint);
          previous.dispose();
        }
      });
      this.inflight.add(refresh);
      void refresh.finally(() => this.inflight.delete(refresh));
    }
    if (JSON.stringify(prev.foliage) !== JSON.stringify(s.foliage) || s.foliage.some(f => changed.includes(f.model ?? "") || changed.includes(f.material ?? ""))) for (const c of this.chunks.values()) if (c.state === 'loaded') this.buildFoliage(c);
  }

  // ---------- 物理 ----------
  attachPhysics(R: typeof RAPIER, world: () => RAPIER.World | null): void {
    this.physics = { R, world };
    for (const c of this.chunks.values()) if (c.state === 'loaded') this.addCollider(c);
  }

  private addCollider(c: ChunkState): void {
    const w = this.physics?.world();
    if (!w || !c.terrain) return;
    this.removeCollider(c);
    c.collider = w.createCollider(heightfieldDesc(this.physics!.R, this.settings, c.terrain));
  }

  private removeCollider(c: ChunkState): void {
    const w = this.physics?.world();
    if (c.collider && w) { try { w.removeCollider(c.collider, false); } catch { /* 世界已释放 */ } }
    c.collider = undefined;
  }

  // ---------- 加载计划 ----------
  private distTo(rect: [number, number, number, number], p: THREE.Vector3): number {
    const dx = Math.max(rect[0] - p.x, 0, p.x - rect[2]);
    const dz = Math.max(rect[1] - p.z, 0, p.z - rect[3]);
    return Math.hypot(dx, dz);
  }

  private rectOf(k: string): [number, number, number, number] {
    const [x, z] = parseChunkKey(k);
    const s = this.settings.chunkSize;
    return [x * s, z * s, (x + 1) * s, (z + 1) * s];
  }

  private plan(force = false): void {
    if (!force && this.lastPlan.distanceTo(this.focus) < 2) return;
    this.lastPlan.copy(this.focus);
    const { loadRadius, unloadRadius } = this.settings.streaming;
    const want: { k: string; d: number }[] = [];
    const size = this.settings.chunkSize;
    for (let z = Math.floor((this.focus.z - loadRadius) / size) - 1; z <= Math.floor((this.focus.z + loadRadius) / size); z++)
      for (let x = Math.floor((this.focus.x - loadRadius) / size) - 1; x <= Math.floor((this.focus.x + loadRadius) / size); x++) {
        const k = chunkKey(x, z);
        if (!this.chunkKeys.has(k) || this.chunks.has(k)) continue;
        const d = this.distTo(this.rectOf(k), this.focus);
        if (d <= loadRadius) want.push({ k, d });
      }
    for (const [k, c] of this.chunks) if (!this.chunkKeys.has(k) || this.distTo(c.rect, this.focus) > unloadRadius) this.unload(k);
    want.sort((a, b) => a.d - b.d);
    for (const w of want) this.load(w.k);
  }

  private terrainLod(distance: number): number {
    // 256 米地块全精度约 53 万三角形，限制高精度半径。
    const blocks = distance / Math.min(64, this.settings.chunkSize);
    return blocks < 1 ? 1 : blocks < 2 ? 2 : blocks < 4 ? 4 : 8;
  }

  /** 每帧调用：pos 为相机（或玩家）的世界位置 */
  update(pos: THREE.Vector3): void {
    if (this.disposed) return;
    this.focus.set(pos.x, 0, pos.z);
    this.plan();
    this.frame++;
    let rebuilt = 0;
    for (const c of this.chunks.values()) {
      if (c.state !== 'loaded') continue;
      const d = this.distTo(c.rect, this.focus);
      // 地形 LOD：按地块距离使用 1、2、4、8 倍步长；每帧最多重建 1 块
      const lod = this.terrainLod(d);
      if (lod !== c.lod && rebuilt < 1) { this.buildMesh(c, lod); rebuilt++; }
      for (const b of c.foliage) b.update(d, globalDensity);
    }
  }

  private load(k: string): void {
    const c: ChunkState = { key: k, state: 'loading', token: ++this.tokenSeq, lod: 1, foliage: [], rect: this.rectOf(k) };
    this.chunks.set(k, c);
    const t0 = performance.now();
    const p = (async () => {
      if (!this.source) return;
      const [td] = await this.source.terrain([k]);
      if (this.chunks.get(k) !== c || this.disposed) return;
      if (!td) { this.chunks.delete(k); return; }
      c.terrain = toTerrainChunk(td);
      // 1 地形
      const d = this.distTo(c.rect, this.focus);
      await this.buildMesh(c, this.terrainLod(d));
      if (this.chunks.get(k) !== c || this.disposed) return;
      this.refreshNeighbors(k);
      // 2 碰撞
      this.addCollider(c);
      c.state = 'loaded';
      // 3 静态物体
      for (const [id, ck] of this.chunkOf) if (ck === k) { const e = this.entities.get(id); if (e) this.host.upsertNode(e); }
      // 4 植被
      const fol = await this.source.foliage([k]);
      if (this.chunks.get(k) !== c || this.disposed) return;
      c.foliageData = fol.get(k) ?? {};
      this.buildFoliage(c);
      this.loadTimes.push(performance.now() - t0);
      if (this.loadTimes.length > 200) this.loadTimes.shift();
    })().catch((e) => { this.host.onError?.('区块 ' + k + ' 加载失败：' + ((e as Error).message ?? e)); if (this.chunks.get(k) === c) this.unload(k); });
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private unload(k: string): void {
    const c = this.chunks.get(k);
    if (!c) return;
    this.chunks.delete(k);
    if (c.terrain && !this.disposed) this.refreshNeighbors(k);
    c.mesh?.removeFromParent();
    c.mesh?.geometry.dispose();
    (c.mesh?.material as THREE.Material | undefined)?.dispose();
    c.tint?.dispose();
    c.splat?.forEach((t) => t.dispose());
    this.removeCollider(c);
    for (const b of c.foliage) b.dispose();
    for (const [id, ck] of this.chunkOf) if (ck === k) this.host.removeNode(id);
  }

  private async buildMesh(c: ChunkState, lod: number): Promise<void> {
    if (!c.terrain) return;
    const s = this.settings;
    c.lod = lod;
    if (!c.mesh) {
      this.layerTex ??= layerTextures(s, this.host.assets, msg => this.host.onError?.(msg));
      let pending = this.layerTex;
      let tex = await pending;
      while (this.layerTex && pending !== this.layerTex) {
        pending = this.layerTex;
        tex = await pending;
      }
      if (this.chunks.get(c.key) !== c || this.disposed) return;
      const geo = buildTerrainGeometry(this.settings, c.terrain, this.field, lod);
      if (c.terrain.tint) c.tint = splatTexture(c.terrain.tint, s.splatRes);
      c.splat ??= c.terrain.splat.map(data => splatTexture(data, s.splatRes));
      const m = new THREE.Mesh(geo, buildTerrainMaterial(this.settings, c.splat, tex, c.tint));
      const [x, z] = parseChunkKey(c.key);
      m.position.set(x * s.chunkSize, 0, z * s.chunkSize);
      m.receiveShadow = true;
      m.castShadow = true;
      m.name = 'terrain_' + c.key;
      m.userData.terrainChunk = c.key;
      c.mesh = m;
      if (this.chunks.get(c.key) === c) this.group.add(m);
    } else {
      const geo = buildTerrainGeometry(s, c.terrain, this.field, lod);
      c.mesh.geometry.dispose();
      c.mesh.geometry = geo;
    }
  }

  private buildFoliage(c: ChunkState): void {
    for (const b of c.foliage) b.dispose();
    c.foliage = [];
    const revision = c.foliageRevision = (c.foliageRevision ?? 0) + 1;
    if (!c.foliageData) return;
    const [x, z] = parseChunkKey(c.key);
    const s = this.settings;
    for (const [id, data] of Object.entries(c.foliageData)) {
      const t = s.foliage.find((f) => f.id === id);
      if (!t || !data.length) continue;
      const active = () => !this.disposed && this.chunks.get(c.key) === c && revision === c.foliageRevision;
      const add = (part?: THREE.Mesh) => {
        const b = new FoliageBatch(t, data, x * s.chunkSize, z * s.chunkSize, part);
        if (t.material && this.host.assets) b.hi.material = b.lo.material = this.host.assets.material(t.material).material;
        b.hi.position.set(x * s.chunkSize, 0, z * s.chunkSize);
        b.lo.position.copy(b.hi.position);
        this.group.add(b.hi, b.lo);
        b.update(this.distTo(c.rect, this.focus), globalDensity);
        c.foliage.push(b);
      };
      if (!t.model || !this.host.assets) { add(); continue; }
      const loading = this.host.assets.model(t.model).then(model => {
        if (active()) foliageParts(model.root).forEach(part => add(part));
      }).catch(err => {
        if (!active()) return;
        this.host.onError?.('植被 ' + t.name + ' 改用内置模型：' + String(err));
        add();
      });
      this.inflight.add(loading);
      void loading.finally(() => this.inflight.delete(loading));
    }
  }

  /** 编辑器：地形被改了，重新取数据并重建网格、碰撞和材质 */
  async refreshTerrain(keys: string[]): Promise<void> {
    if (!this.source) return;
    const loaded = keys.filter((k) => this.chunks.get(k)?.state === 'loaded');
    if (!loaded.length) return;
    const data = await this.source.terrain(loaded);
    for (const d of data) {
      const c = this.chunks.get(d.key);
      if (!c || c.state !== 'loaded') continue;
      this.setTerrainData(c, toTerrainChunk(d));
    }
  }

  private refreshNeighbors(key: string): void {
    const [x, z] = parseChunkKey(key);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const neighbor = this.chunks.get(chunkKey(x + dx, z + dz));
      if (neighbor?.mesh && neighbor.terrain) {
        refreshTerrainEdges(neighbor.mesh.geometry, this.field, neighbor.terrain, neighbor.lod);
      }
    }
  }

  /** 直接替换一块地形数据（编辑器笔刷的本地预览也用它） */
  setTerrainData(c: ChunkState | string, t: TerrainChunk, tintOnly = false): void {
    const st = typeof c === 'string' ? this.chunks.get(c) : c;
    if (!st || st.state !== 'loaded') return;
    const previous = st.terrain?.heights;
    // 原地编辑可能已覆盖旧数据。仅对独立的高度副本判断是否为纯绘制。
    const paintOnly = tintOnly || previous && previous !== t.heights && previous.length === t.heights.length
      && previous.every((value, i) => value === t.heights[i]);
    const old = st.terrain;
    st.terrain = t;
    if (!!st.tint !== !!t.tint && st.mesh && st.splat && this.layerTex) {
      const removed = st.tint;
      st.tint = t.tint ? splatTexture(t.tint, this.settings.splatRes) : undefined;
      const pending = this.layerTex;
      void pending.then(tex => {
        removed?.dispose();
        if (this.disposed || this.chunks.get(st.key) !== st || !st.mesh || !st.splat || this.layerTex !== pending) return;
        (st.mesh.material as THREE.Material).dispose();
        st.mesh.material = buildTerrainMaterial(this.settings, st.splat, tex, st.tint);
      });
    } else if (st.tint && t.tint) {
      st.tint.image.data = t.tint;
      st.tint.needsUpdate = true;
    }
    if (tintOnly) return;
    st.splat?.forEach((map, i) => {
      const data = t.splat[i]!;
      if (old && old.splat[i] !== data && old.splat[i]!.length === data.length) {
        const prev = old.splat[i]!;
        let j = 0;
        while (j < data.length && prev[j] === data[j]) j++;
        if (j === data.length) return;
      }
      map.image.data = data; map.needsUpdate = true;
    });
    if (paintOnly) return;
    void this.buildMesh(st, st.lod);
    this.refreshNeighbors(st.key);
    this.addCollider(st);
  }

  async refreshFoliage(keys: string[]): Promise<void> {
    if (!this.source) return;
    const loaded = keys.filter((k) => this.chunks.get(k)?.state === 'loaded');
    if (!loaded.length) return;
    const fol = await this.source.foliage(loaded);
    for (const k of loaded) { const c = this.chunks.get(k); if (c?.state === 'loaded') { c.foliageData = fol.get(k) ?? {}; this.buildFoliage(c); } }
  }

  /** 射线和地形的交点（编辑器笔刷、放置物体用） */
  raycast(ray: THREE.Raycaster): THREE.Vector3 | null {
    const meshes = [...this.chunks.values()].map((c) => c.mesh).filter((m): m is THREE.Mesh => !!m);
    return ray.intersectObjects(meshes, false)[0]?.point ?? null;
  }

  terrainOf(k: string): TerrainChunk | undefined { return this.chunks.get(k)?.terrain; }

  stats() {
    let tris = 0, foliageVisible = 0, foliageTotal = 0, loaded = 0;
    for (const c of this.chunks.values()) {
      if (c.state === 'loaded') loaded++;
      if (c.mesh) tris += (c.mesh.geometry.index?.count ?? 0) / 3;
      const counted = new Set<string>();
      for (const b of c.foliage) {
        if (counted.has(b.type.id)) continue;
        counted.add(b.type.id);
        foliageTotal += b.total;
        if (b.hi.visible || b.lo.visible) foliageVisible += b.hi.count;
      }
    }
    const lt = this.loadTimes;
    return { chunks: this.settings.chunks.length, loaded, loading: this.chunks.size - loaded, terrainTriangles: tris, foliageVisible, foliageTotal, densityScale: globalDensity, chunkLoadMs: lt.length ? { avg: Math.round(lt.reduce((a, b) => a + b, 0) / lt.length), max: Math.round(Math.max(...lt)) } : null };
  }

  dispose(): void {
    this.disposed = true;
    void this.layerTex?.then(t => t.dispose());
    for (const k of [...this.chunks.keys()]) this.unload(k);
    this.group.removeFromParent();
  }
}