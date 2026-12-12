// 大场景流式加载（docs/04 第 8 节）：按相机位置算区块距离，进入加载半径就加载，超出卸载半径才卸载（中间是滞回区间）。
// 每个区块的加载顺序：地形网格 → 高度场碰撞 → （导航整张导入，见 nav.ts）→ 静态物体 → 植被 → 动态实体（常驻在 scene.json，一直存在）。
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  chunkOfRootEntity, parseChunkKey, TerrainField, u16ToHeight, worldSettingsOf,
  type EntityData, type FoliageChunk, type SceneDoc, type TerrainChunk, type WorldSettings,
} from '@aige/core';
import type { AssetLibrary } from '../assets';
import { FoliageBatch } from './foliage-view';
import { toTerrainChunk, type WorldDataSource } from './source';
import { buildTerrainGeometry, buildTerrainMaterial, layerTextures, splatTexture } from './terrain-view';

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
  splat?: [THREE.DataTexture, THREE.DataTexture];
  foliage: FoliageBatch[];
  foliageData?: FoliageChunk;
  collider?: RAPIER.Collider;
  rect: [number, number, number, number];
}

let globalDensity = 1;
/** 档位的植被密度倍率（T0 0.3，见 aige-render-perf/references/tiers.md） */
export function setFoliageDensityScale(k: number): void { globalDensity = Math.max(0, Math.min(1, k)); }
export function foliageDensityScale(): number { return globalDensity; }

/** 把一块地形做成 Rapier 高度场碰撞体（行 = Z，列 = X，列主序；高度场以区块中心为原点） */
export function heightfieldDesc(R: typeof RAPIER, s: WorldSettings, c: TerrainChunk): RAPIER.ColliderDesc {
  const res = s.heightRes, n = res - 1;
  const h = new Float32Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) h[j + i * res] = u16ToHeight(s, c.heights[j * res + i]!);
  const [cx, cz] = parseChunkKey(c.key);
  return R.ColliderDesc.heightfield(n, n, h, { x: s.chunkSize, y: 1, z: s.chunkSize }).setTranslation((cx + 0.5) * s.chunkSize, 0, (cz + 0.5) * s.chunkSize).setFriction(0.8);
}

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
  private layerTex: Promise<(THREE.Texture | null)[]> | null = null;
  private physics: { R: typeof RAPIER; world: () => RAPIER.World | null } | null = null;
  private frame = 0;
  disposed = false;
  /** 统计：区块加载耗时（毫秒），PoC 和 perf 用 */
  readonly loadTimes: number[] = [];

  constructor(readonly host: StreamerHost, doc: SceneDoc, readonly source: WorldDataSource | null) {
    this.settings = worldSettingsOf(doc)!;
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

  forget(id: string): void { this.entities.delete(id); this.chunkOf.delete(id); }

  /** 设置变化（图层、植被类型、流式半径）：更新并重建受影响的部分 */
  updateSettings(doc: SceneDoc): void {
    const s = worldSettingsOf(doc);
    if (!s) return;
    const prev = this.settings;
    this.settings = s;
    (this.field as { s: WorldSettings }).s = s;
    if (JSON.stringify(prev.layers) !== JSON.stringify(s.layers)) { this.layerTex = null; void this.refreshTerrain([...this.chunks.keys()]); }
    if (JSON.stringify(prev.foliage) !== JSON.stringify(s.foliage)) for (const c of this.chunks.values()) if (c.state === 'loaded') this.buildFoliage(c);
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
    for (const k of this.settings.chunks) {
      const d = this.distTo(this.rectOf(k), this.focus);
      const c = this.chunks.get(k);
      if (!c && d <= loadRadius) want.push({ k, d });
      else if (c && d > unloadRadius) this.unload(k);
    }
    for (const c of [...this.chunks.keys()]) if (!this.settings.chunks.includes(c)) this.unload(c);
    want.sort((a, b) => a.d - b.d);
    for (const w of want) this.load(w.k);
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
      // 地形 LOD：96m 内全精度，192m 内 1/2，再远 1/4；每帧最多重建 1 块
      const lod = d < 96 ? 1 : d < 192 ? 2 : 4;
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
      if (!td) return;
      c.terrain = toTerrainChunk(td);
      // 1 地形
      const d = this.distTo(c.rect, this.focus);
      await this.buildMesh(c, d < 96 ? 1 : d < 192 ? 2 : 4);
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
    })().catch((e) => { this.host.onError?.('区块 ' + k + ' 加载失败：' + ((e as Error).message ?? e)); if (this.chunks.get(k) === c) this.chunks.delete(k); });
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private unload(k: string): void {
    const c = this.chunks.get(k);
    if (!c) return;
    this.chunks.delete(k);
    c.mesh?.removeFromParent();
    c.mesh?.geometry.dispose();
    (c.mesh?.material as THREE.Material | undefined)?.dispose();
    c.splat?.forEach((t) => t.dispose());
    this.removeCollider(c);
    for (const b of c.foliage) b.dispose();
    for (const [id, ck] of this.chunkOf) if (ck === k) this.host.removeNode(id);
  }

  private async buildMesh(c: ChunkState, lod: number): Promise<void> {
    if (!c.terrain) return;
    const s = this.settings;
    c.lod = lod;
    const geo = buildTerrainGeometry(s, c.terrain, this.field, lod);
    if (!c.mesh) {
      this.layerTex ??= layerTextures(s, this.host.assets);
      const tex = await this.layerTex;
      c.splat ??= [splatTexture(c.terrain.splat[0], s.splatRes), splatTexture(c.terrain.splat[1], s.splatRes)];
      const m = new THREE.Mesh(geo, buildTerrainMaterial(s, c.splat, tex));
      const [x, z] = parseChunkKey(c.key);
      m.position.set(x * s.chunkSize, 0, z * s.chunkSize);
      m.receiveShadow = true;
      m.castShadow = true;
      m.name = 'terrain_' + c.key;
      m.userData.terrainChunk = c.key;
      c.mesh = m;
      if (this.chunks.get(c.key) === c) this.group.add(m);
    } else {
      c.mesh.geometry.dispose();
      c.mesh.geometry = geo;
    }
  }

  private buildFoliage(c: ChunkState): void {
    for (const b of c.foliage) b.dispose();
    c.foliage = [];
    if (!c.foliageData) return;
    const [x, z] = parseChunkKey(c.key);
    const s = this.settings;
    for (const [id, data] of Object.entries(c.foliageData)) {
      const t = s.foliage.find((f) => f.id === id);
      if (!t || !data.length) continue;
      const b = new FoliageBatch(t, data, x * s.chunkSize, z * s.chunkSize);
      b.hi.position.set(x * s.chunkSize, 0, z * s.chunkSize);
      b.lo.position.copy(b.hi.position);
      this.group.add(b.hi, b.lo);
      b.update(this.distTo(c.rect, this.focus), globalDensity);
      c.foliage.push(b);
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
    // 邻块的法线也受影响：重建全部已加载区块的边缘太贵，只重建本批
  }

  /** 直接替换一块地形数据（编辑器笔刷的本地预览也用它） */
  setTerrainData(c: ChunkState | string, t: TerrainChunk): void {
    const st = typeof c === 'string' ? this.chunks.get(c) : c;
    if (!st || st.state !== 'loaded') return;
    st.terrain = t;
    if (st.splat) { st.splat[0].image.data = t.splat[0]; st.splat[1].image.data = t.splat[1]; st.splat[0].needsUpdate = st.splat[1].needsUpdate = true; }
    void this.buildMesh(st, st.lod);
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
      for (const b of c.foliage) { foliageTotal += b.total; if (b.hi.visible || b.lo.visible) foliageVisible += b.hi.count; }
    }
    const lt = this.loadTimes;
    return { chunks: this.settings.chunks.length, loaded, loading: this.chunks.size - loaded, terrainTriangles: tris, foliageVisible, foliageTotal, densityScale: globalDensity, chunkLoadMs: lt.length ? { avg: Math.round(lt.reduce((a, b) => a + b, 0) / lt.length), max: Math.round(Math.max(...lt)) } : null };
  }

  dispose(): void {
    this.disposed = true;
    for (const k of [...this.chunks.keys()]) this.unload(k);
    this.group.removeFromParent();
  }
}
