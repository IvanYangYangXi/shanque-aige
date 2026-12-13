// 运行中的 Tilemap 数据（解码后的格子）：物理、渲染、脚本的 tilemap API 共用。逻辑部分，不依赖 three / DOM。
import { defaultsOf, getComponentDef, TileGrid, type TileLayer, type TilesetDoc, type Vec2, type World } from '@aige/core';

export interface TilemapEntry {
  id: string;
  grid: TileGrid;
  tileset: string | null;
  cellSize: [number, number];
  /** 已经写回组件数据的版本 */
  savedVersion: number;
}

interface TilemapData { tileset: string | null; cellSize: [number, number]; layers: TileLayer[] }

export function tilemapData(raw: unknown): TilemapData {
  return { ...(defaultsOf(getComponentDef('Tilemap')!) as unknown as TilemapData), ...(raw as object) };
}

export class TilemapStore {
  readonly maps = new Map<string, TilemapEntry>();
  constructor(private world: World, readonly tilesetOf: (guid: string | null) => TilesetDoc | undefined) {}

  /** 新出现的 Tilemap 实体建格子；消失的删掉 */
  sync(): void {
    for (const r of this.world.entities.values()) {
      if (!r.components.has('Tilemap') || this.maps.has(r.id) || r.alive === false) continue;
      const d = tilemapData(r.components.get('Tilemap'));
      this.maps.set(r.id, { id: r.id, grid: new TileGrid(Array.isArray(d.layers) ? d.layers : []), tileset: d.tileset, cellSize: [d.cellSize[0] || 1, d.cellSize[1] || 1], savedVersion: 0 });
    }
    for (const id of [...this.maps.keys()]) { const r = this.world.entities.get(id); if (!r || r.alive === false || !r.components.has('Tilemap')) this.maps.delete(id); }
  }

  resolve(idOrName: string): TilemapEntry | undefined {
    this.sync();
    const e = this.maps.get(idOrName);
    if (e) return e;
    for (const r of this.world.entities.values()) if (r.name === idOrName && this.maps.has(r.id)) return this.maps.get(r.id);
    return undefined;
  }

  /** 把改过的格子写回组件数据（run_eval / 存档能读到最新的格子）；每个固定步调用一次 */
  flush(): void {
    for (const e of this.maps.values()) {
      if (e.grid.version === e.savedVersion) continue;
      e.savedVersion = e.grid.version;
      const c = this.world.entities.get(e.id)?.components.get('Tilemap') as unknown as TilemapData | undefined;
      if (c) c.layers = e.grid.toLayers();
    }
  }

  /** Tilemap 实体的原点和缩放（2D 只看 XY） */
  originOf(id: string): { pos: Vec2; scale: Vec2 } {
    const tr = this.world.entities.get(id)?.components.get('Transform') as { pos?: number[]; scale?: number[] } | undefined;
    return { pos: [tr?.pos?.[0] ?? 0, tr?.pos?.[1] ?? 0], scale: [tr?.scale?.[0] ?? 1, tr?.scale?.[1] ?? 1] };
  }

  cellAt(e: TilemapEntry, p: Vec2): Vec2 {
    const o = this.originOf(e.id);
    return [Math.floor((p[0] - o.pos[0]) / (e.cellSize[0] * o.scale[0])), Math.floor((p[1] - o.pos[1]) / (e.cellSize[1] * o.scale[1]))];
  }

  cellCenter(e: TilemapEntry, c: Vec2): Vec2 {
    const o = this.originOf(e.id);
    return [o.pos[0] + (c[0] + 0.5) * e.cellSize[0] * o.scale[0], o.pos[1] + (c[1] + 0.5) * e.cellSize[1] * o.scale[1]];
  }
}
