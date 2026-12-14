// 大场景的地形和植被数据（Core 内存里的唯一副本）：按块读、按块写（只写改过的区块），写盘防抖 300ms，flush 时立即写。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  decodePng, encodePng, refineHeights, foliageFromFile, foliageToFile, TerrainChunk, TerrainField, toFileText, worldSettingsOf,
  type FoliageChunk, type WorldSettings,
} from '@aige/core';
import { refreshRoadLayers } from './height-layers';
import { atomicWrite } from '../fsutil';
import { largeSceneDir } from './large-scene';
import type { SceneState } from '../project';

export const zinflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));
export const zdeflate = (d: Uint8Array) => new Uint8Array(deflateSync(d, { level: 6 }));

async function writeBinary(file: string, data: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  await fs.writeFile(tmp, data);
  for (let i = 0; ; i++) {
    try { await fs.rename(tmp, file); return; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) { await fs.rm(tmp, { force: true }); throw e; }
      await new Promise((r) => setTimeout(r, 20 * (i + 1)));
    }
  }
}

export class WorldStore {
  readonly terrain = new Map<string, TerrainChunk>();
  readonly foliage = new Map<string, FoliageChunk>();
  private dirtyT = new Set<string>();
  private dirtyF = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  /** 每个区块的地形版本号（编辑器按它判断要不要重新取数据） */
  readonly versions = new Map<string, number>();
  private writing: Promise<void> = Promise.resolve();

  constructor(readonly root: string, readonly st: SceneState) {}

  get dir(): string { return largeSceneDir(this.st.rel); }
  get settings(): WorldSettings {
    const s = worldSettingsOf(this.st.doc);
    if (!s) throw new Error('不是大场景：' + this.st.rel);
    return s;
  }
  field(): TerrainField { return new TerrainField(this.settings, (k) => this.terrain.get(k)); }

  terrainPath(key: string, kind: 'height' | 'tint' | 'splat0' | 'splat1' | 'splat2' | 'splat3'): string { return this.dir + '/terrain/' + key + '.' + kind + '.png'; }
  foliagePath(key: string): string { return this.dir + '/foliage/' + key + '.json'; }

  private loading?: Promise<void>;
  private flat?: TerrainChunk;

  // 未写盘的空地块共用只读缓冲。首次画笔修改时由事务复制，避免为整张地图预分配像素。
  loadAll(): Promise<void> {
    return this.loading ??= this.loadStored().catch(e => { this.loading = undefined; throw e; });
  }

  private async loadStored(): Promise<void> {
    const s = this.settings;
    const files = async (folder: string) => new Set((await fs.readdir(path.join(this.root, this.dir, folder))
      .catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return [] as string[]; throw e; })).map(f => f.split('.')[0]));
    const [land, plants] = await Promise.all([files('terrain'), files('foliage')]);
    const flat = this.flat = TerrainChunk.flat('', s);
    for (const k of s.chunks) {
      this.terrain.set(k, land.has(k) ? await this.readTerrain(s, k) : new TerrainChunk(k, flat.heights, flat.splat));
      if (plants.has(k)) this.foliage.set(k, await this.readFoliage(k));
    }
    refreshRoadLayers(this);
  }

  mutable(key: string): TerrainChunk {
    let c = this.terrain.get(key)!;
    if (c.heights === this.flat?.heights) this.terrain.set(key, c = c.clone());
    return c;
  }

  private async readTerrain(s: WorldSettings, key: string): Promise<TerrainChunk> {
    const abs = (kind: 'height' | 'tint' | 'splat0' | 'splat1' | 'splat2' | 'splat3') => path.join(this.root, this.terrainPath(key, kind));
    const c = TerrainChunk.flat(key, s, 0);
    try {
      const img = await decodePng(new Uint8Array(await fs.readFile(abs('height'))), zinflate);
      if (img.width !== img.height || img.bitDepth !== 16 || img.channels !== 1) throw new Error('无效的地形高度图：' + key);
      c.heights.set(refineHeights(img.data as Uint16Array, s.heightRes));
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    for (const n of [0, 1, 2, 3] as const) {
      try {
        const img = await decodePng(new Uint8Array(await fs.readFile(abs(`splat${n}`))), zinflate);
        if (img.width === s.splatRes && img.channels === 4 && img.bitDepth === 8) c.splat[n].set(img.data as Uint8Array);
      } catch { /* 没有文件：保持默认 */ }
    }
    try {
      const img = await decodePng(new Uint8Array(await fs.readFile(abs('tint'))), zinflate);
      if (img.width === s.splatRes && img.height === s.splatRes && img.channels === 4 && img.bitDepth === 8) c.tint = img.data as Uint8Array;
    } catch { /* 旧区块没有乘色图 */ }
    try {
      const raw=inflateSync(await fs.readFile(abs('height')+'.layers'));
      const {base,patches}=JSON.parse(raw.toString('utf8'));
      const bytes=Buffer.from(base,'base64');
      if(bytes.length!==c.heights.byteLength) throw new Error('高度层尺寸不匹配 '+key);
      c.stack={base:new Uint16Array(Uint8Array.from(bytes).buffer),patches};
    } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e; }
    return c;
  }

  private async readFoliage(key: string): Promise<FoliageChunk> {
    try { return foliageFromFile(JSON.parse(await fs.readFile(path.join(this.root, this.foliagePath(key)), 'utf8'))); } catch { return {}; }
  }

  markTerrain(keys: Iterable<string>): void {
    for (const k of keys) { this.dirtyT.add(k); this.versions.set(k, (this.versions.get(k) ?? 0) + 1); }
    this.schedule();
  }

  markFoliage(keys: Iterable<string>): void {
    for (const k of keys) this.dirtyF.add(k);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, 300);
  }

  /** 把改过的区块写盘（串行，避免同一个文件并发写） */
  flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const t = [...this.dirtyT], f = [...this.dirtyF];
    this.dirtyT.clear(); this.dirtyF.clear();
    if (!t.length && !f.length) return this.writing;
    this.writing = this.writing.then(async () => {
      const s = this.settings;
      for (const k of t) {
        const c = this.terrain.get(k);
        if (!c) continue;
        const layerFile=path.join(this.root,this.terrainPath(k,'height')+'.layers');
        const stack=c.stack;
        if(stack) {
          const base=Buffer.from(stack.base.buffer,stack.base.byteOffset,stack.base.byteLength).toString('base64');
          await writeBinary(layerFile,zdeflate(Buffer.from(JSON.stringify({base,patches:stack.patches}))));
        }
        await writeBinary(path.join(this.root, this.terrainPath(k, 'height')), encodePng({ width: s.heightRes, height: s.heightRes, channels: 1, bitDepth: 16, data: c.heights }, zdeflate));
        if(!stack) await fs.rm(layerFile,{force:true});
        await writeBinary(path.join(this.root, this.terrainPath(k, 'splat0')), encodePng({ width: s.splatRes, height: s.splatRes, channels: 4, bitDepth: 8, data: c.splat[0] }, zdeflate));
        const tintFile = path.join(this.root, this.terrainPath(k, 'tint'));
        if (c.tint?.some(v => v !== 255)) await writeBinary(tintFile, encodePng({ width: s.splatRes, height: s.splatRes, channels: 4, bitDepth: 8, data: c.tint }, zdeflate));
        else await fs.rm(tintFile, { force: true });
        for (const i of [1, 2, 3] as const) {
          const file = path.join(this.root, this.terrainPath(k, `splat${i}`));
          const data = c.splat[i];
          if (data.some(v => v !== 0)) await writeBinary(file, encodePng({ width: s.splatRes, height: s.splatRes, channels: 4, bitDepth: 8, data }, zdeflate));
          else await fs.rm(file, { force: true });
        }
      }
      for (const k of f) {
        const c = this.foliage.get(k) ?? {};
        const abs = path.join(this.root, this.foliagePath(k));
        if (!Object.values(c).some((a) => a.length)) { await fs.rm(abs, { force: true }); continue; }
        await atomicWrite(abs, toFileText(foliageToFile(k, c)));
      }
    }).catch(() => { /* 写盘错误下次再试 */ for (const k of t) this.dirtyT.add(k); for (const k of f) this.dirtyF.add(k); });
    return this.writing;
  }

  /** 编码给编辑器和运行时：高度（Uint16 小端）和最多四张权重图，都用 base64 */
  encodeChunk(key: string): { key: string; version: number; heights: string; splat0: string; splat1: string; splat2?: string; splat3?: string; tint?: string } | null {
    const c = this.terrain.get(key);
    if (!c) return null;
    const b64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
    return { key, version: this.versions.get(key) ?? 0, heights: b64(c.heights), tint: c.tint ? b64(c.tint) : undefined, splat0: b64(c.splat[0]), splat1: b64(c.splat[1]), splat2: c.splat[2].some(Boolean) ? b64(c.splat[2]) : undefined, splat3: c.splat[3].some(Boolean) ? b64(c.splat[3]) : undefined };
  }
}