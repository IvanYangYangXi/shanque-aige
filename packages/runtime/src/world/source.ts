// 大场景数据来源：编辑器里走 Core 的 RPC（拿到的是内存里最新的数据），发布后的游戏走 HTTP 读文件（PNG 用 DecompressionStream 解压）。
import { decodePng, refineHeights, foliageFromFile, TerrainChunk, type FoliageChunk } from '@aige/core';

export interface TerrainChunkData { key: string; heights: Uint16Array; tint?: Uint8Array; splat: TerrainChunk["splat"]; version: number }

export interface WorldDataSource {
  terrain(keys: string[]): Promise<TerrainChunkData[]>;
  foliage(keys: string[]): Promise<Map<string, FoliageChunk>>;
  /** 烘焙好的导航数据（TileCache 导出），没有时返回 null */
  navmesh(): Promise<Uint8Array | null>;
}

let defaultSource: WorldDataSource | null = null;
/** 编辑器在启动时注册默认数据源，PlaySession 创建的 SceneView 也会用它 */
export function setDefaultWorldSource(s: WorldDataSource | null): void { defaultSource = s; }
export function getDefaultWorldSource(): WorldDataSource | null { return defaultSource; }

export function toTerrainChunk(d: TerrainChunkData): TerrainChunk {
  const c = new TerrainChunk(d.key, d.heights, d.splat);
  c.tint = d.tint;
  return c;
}

/** base64 → Uint8Array */
export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function inflateBrowser(d: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([d as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 发布后的游戏：按文件读 scenes/<名字>/terrain/*.png 和 foliage/*.json */
export class HttpWorldSource implements WorldDataSource {
  constructor(readonly base: string, readonly sceneDir: string, readonly res = { height: 129, splat: 256 }) {}
  private index?: Promise<{ files: Set<string>; flat: number; heightRes?: number } | null>;
  private manifest() {
    return this.index ??= fetch(this.url('terrain/index.json')).then(async r => {
      if (!r.ok) return null;
      const data = await r.json() as { files: string[]; flat: number; heightRes?: number };
      return { files: new Set(data.files), flat: data.flat, heightRes: data.heightRes };
    }).catch(() => null);
  }
  private url(rel: string): string { return this.base.replace(/\/$/, '') + '/' + (this.sceneDir + '/' + rel).split('/').map(encodeURIComponent).join('/'); }
  private async png(rel: string): Promise<Uint8Array | Uint16Array | null> {
    const manifest = await this.manifest();
    if (manifest && !manifest.files.has(rel)) return null;
    const r = await fetch(this.url(rel));
    if (!r.ok) return null;
    return (await decodePng(new Uint8Array(await r.arrayBuffer()), inflateBrowser)).data;
  }
  async terrain(keys: string[]): Promise<TerrainChunkData[]> {
    return Promise.all(keys.map(async (key) => {
      const meta = await this.manifest();
      const height = meta?.heightRes ?? this.res.height;
      const raw = await this.png('terrain/' + key + '.height.png');
      const h = raw instanceof Uint16Array ? refineHeights(raw, height) : new Uint16Array(height ** 2).fill(meta?.flat ?? 16384);
      const s0 = ((await this.png('terrain/' + key + '.splat0.png')) as Uint8Array | null) ?? new Uint8Array(this.res.splat ** 2 * 4).map((_, i) => (i % 4 === 0 ? 255 : 0));
      const [s1, s2, s3] = await Promise.all(([1, 2, 3] as const).map(async n =>
        (await this.png('terrain/' + key + '.splat' + n + '.png') as Uint8Array | null) ?? new Uint8Array(s0.length)));
      const tint = await this.png('terrain/' + key + '.tint.png') as Uint8Array | null;
      return { key, heights: h, tint: tint ?? undefined, splat: [s0, s1!, s2!, s3!] as TerrainChunk['splat'], version: 0 };
    }));
  }
  async foliage(keys: string[]): Promise<Map<string, FoliageChunk>> {
    const out = new Map<string, FoliageChunk>();
    const manifest = await this.manifest();
    await Promise.all(keys.map(async (k) => {
      if (manifest && !manifest.files.has('foliage/' + k + '.json')) { out.set(k, {}); return; }
      const r = await fetch(this.url('foliage/' + k + '.json')); out.set(k, r.ok ? foliageFromFile(await r.json()) : {}); }));
    return out;
  }
  async navmesh(): Promise<Uint8Array | null> {
    const r = await fetch(this.url('navmesh.bin'));
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  }
}
