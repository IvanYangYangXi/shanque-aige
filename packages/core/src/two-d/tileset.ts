// 图块集资产（*.tileset.json，docs/03 第 4.10 节）：一张贴图 + 格子尺寸 + 每格属性（碰撞、标签）。
import type { Issue } from '../schema';

export const TILESET_FORMAT = 'aige.tileset/1';
export type TileCollide = 'solid' | 'oneway' | 'none';
export const TILE_COLLIDE: readonly TileCollide[] = ['solid', 'oneway', 'none'];

export interface TileProps { collide?: TileCollide; tags?: string[]; name?: string }

export interface TilesetDoc {
  format: typeof TILESET_FORMAT;
  /** 贴图资产 GUID */
  texture: string | null;
  /** 每格像素 [宽, 高] */
  tileSize: [number, number];
  /** 列数、总格数（按贴图尺寸算好写进来，运行时不用等贴图加载就知道范围） */
  columns: number;
  count: number;
  /** 贴图边缘留白、格子之间的间隔（像素） */
  margin: number;
  spacing: number;
  /** 没有单独设置的图块的碰撞类型 */
  collide: TileCollide;
  /** 单个图块的属性，键是图块序号 */
  tiles: Record<string, TileProps>;
}

export function defaultTileset(): TilesetDoc {
  return { format: TILESET_FORMAT, texture: null, tileSize: [32, 32], columns: 1, count: 1, margin: 0, spacing: 0, collide: 'solid', tiles: {} };
}

const posInt = (v: unknown) => Number.isInteger(v) && (v as number) > 0;

/** 校验并规范化（字段顺序固定，便于 diff） */
export function normalizeTileset(raw: unknown, issues: Issue[] = []): TilesetDoc {
  const d = defaultTileset();
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (raw === null || typeof raw !== 'object') issues.push({ path: '', reason: '图块集必须是对象' });
  for (const k of Object.keys(o)) if (!(k in d)) issues.push({ path: k, reason: '未知字段；图块集字段有：' + Object.keys(d).join('、') });
  if (o.format !== undefined && o.format !== TILESET_FORMAT) issues.push({ path: 'format', reason: '必须是 ' + TILESET_FORMAT });
  if (o.texture !== undefined && o.texture !== null && (typeof o.texture !== 'string' || !o.texture)) issues.push({ path: 'texture', reason: '必须是贴图资产 GUID 或 null' });
  else if (typeof o.texture === 'string') d.texture = o.texture;
  if (o.tileSize !== undefined) { if (Array.isArray(o.tileSize) && o.tileSize.length === 2 && o.tileSize.every(posInt)) d.tileSize = [o.tileSize[0], o.tileSize[1]]; else issues.push({ path: 'tileSize', reason: '必须是 [宽, 高] 正整数（像素）' }); }
  for (const k of ['columns', 'count'] as const) if (o[k] !== undefined) { if (posInt(o[k])) d[k] = o[k] as number; else issues.push({ path: k, reason: '必须是正整数' }); }
  for (const k of ['margin', 'spacing'] as const) if (o[k] !== undefined) { if (Number.isInteger(o[k]) && (o[k] as number) >= 0) d[k] = o[k] as number; else issues.push({ path: k, reason: '必须是 ≥0 的整数' }); }
  if (o.collide !== undefined) { if (TILE_COLLIDE.includes(o.collide as TileCollide)) d.collide = o.collide as TileCollide; else issues.push({ path: 'collide', reason: '必须是 solid / oneway / none' }); }
  if (o.tiles !== undefined) {
    if (!o.tiles || typeof o.tiles !== 'object' || Array.isArray(o.tiles)) issues.push({ path: 'tiles', reason: '必须是对象 { "图块序号": { collide, tags, name } }' });
    else for (const [k, v] of Object.entries(o.tiles as Record<string, unknown>).sort((a, b) => Number(a[0]) - Number(b[0]))) {
      const p = 'tiles.' + k;
      if (!/^\d+$/.test(k)) { issues.push({ path: p, reason: '键必须是图块序号（0 开始的整数）' }); continue; }
      if (Number(k) >= d.count && o.count !== undefined) issues.push({ path: p, reason: '图块序号超出 count' });
      const t = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      const out: TileProps = {};
      for (const f of Object.keys(t)) if (!['collide', 'tags', 'name'].includes(f)) issues.push({ path: p + '.' + f, reason: '未知字段；图块属性有 collide、tags、name' });
      if (t.collide !== undefined) { if (TILE_COLLIDE.includes(t.collide as TileCollide)) out.collide = t.collide as TileCollide; else issues.push({ path: p + '.collide', reason: '必须是 solid / oneway / none' }); }
      if (t.tags !== undefined) { if (Array.isArray(t.tags) && t.tags.every((x) => typeof x === 'string')) out.tags = [...t.tags] as string[]; else issues.push({ path: p + '.tags', reason: '必须是字符串数组' }); }
      if (t.name !== undefined) { if (typeof t.name === 'string') out.name = t.name; else issues.push({ path: p + '.name', reason: '必须是字符串' }); }
      if (Object.keys(out).length) d.tiles[k] = out;
    }
  }
  return d;
}

export function parseTileset(text: string, issues: Issue[] = []): TilesetDoc {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { issues.push({ path: '', reason: '不是合法 JSON：' + (e as Error).message }); return defaultTileset(); }
  return normalizeTileset(raw, issues);
}

/** 图块的碰撞类型（null = 不碰撞） */
export function tileCollideOf(ts: TilesetDoc | undefined, tile: number): 'solid' | 'oneway' | null {
  const c = ts?.tiles[String(tile)]?.collide ?? ts?.collide ?? 'solid';
  return c === 'none' ? null : c;
}

/** 图块在贴图里的像素矩形 [x, y, w, h]（y 从贴图顶部向下） */
export function tilePixelRect(ts: TilesetDoc, tile: number): [number, number, number, number] {
  const c = Math.max(1, ts.columns);
  const col = tile % c, row = Math.floor(tile / c);
  const [w, h] = ts.tileSize;
  return [ts.margin + col * (w + ts.spacing), ts.margin + row * (h + ts.spacing), w, h];
}

/** 按贴图尺寸算列数和总格数 */
export function tilesetGrid(texW: number, texH: number, tileSize: [number, number], margin = 0, spacing = 0): { columns: number; rows: number; count: number } {
  const columns = Math.max(1, Math.floor((texW - 2 * margin + spacing) / (tileSize[0] + spacing)));
  const rows = Math.max(1, Math.floor((texH - 2 * margin + spacing) / (tileSize[1] + spacing)));
  return { columns, rows, count: columns * rows };
}
