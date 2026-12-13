// 图块集资产的加载和缓存（浏览器里按资产 URL 读取 *.tileset.json）。
import { parseTileset, type SceneDoc, type TilesetDoc } from '@aige/core';
import type { AssetLibrary } from '../assets';

const cache = new Map<string, { doc: TilesetDoc | null; p: Promise<TilesetDoc | null> }>();

/** 同步取（已加载的）；没加载完返回 undefined */
export function tilesetNow(lib: AssetLibrary | undefined, guid: string | null): TilesetDoc | undefined {
  if (!lib || !guid) return undefined;
  const a = lib.resolver.get(guid);
  return a ? cache.get(guid + '@' + a.version)?.doc ?? undefined : undefined;
}

export function loadTileset(lib: AssetLibrary | undefined, guid: string | null): Promise<TilesetDoc | null> {
  if (!lib || !guid) return Promise.resolve(null);
  const a = lib.resolver.get(guid);
  if (!a) return lib.resolver.refresh ? lib.resolver.refresh().then(() => (lib.resolver.get(guid) ? loadTileset(lib, guid) : null)) : Promise.resolve(null);
  if (a.type !== 'tileset') return Promise.resolve(null);
  const key = guid + '@' + a.version;
  let c = cache.get(key);
  if (!c) {
    const entry: { doc: TilesetDoc | null; p: Promise<TilesetDoc | null> } = { doc: null, p: Promise.resolve(null) };
    entry.p = fetch(lib.resolver.url(a)).then((r) => r.text()).then((t) => { entry.doc = parseTileset(t); return entry.doc; }).catch(() => null);
    cache.set(key, entry);
    c = entry;
  }
  return c.p;
}

/** Play 开始前加载场景里所有 Tilemap 用到的图块集（物理需要每格的碰撞类型） */
export async function preloadTilesets(lib: AssetLibrary | undefined, doc: SceneDoc): Promise<void> {
  const guids = new Set<string>();
  for (const e of doc.entities) { const g = (e.components.Tilemap as { tileset?: string | null } | undefined)?.tileset; if (g) guids.add(g); }
  await Promise.all([...guids].map((g) => loadTileset(lib, g)));
}
