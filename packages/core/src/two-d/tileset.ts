// 图块集资产（*.tileset.json，docs/03 第 4.10 节）：一张贴图 + 格子尺寸 + 每格属性（碰撞、标签）。
import type { Issue } from '../schema';

export const TILESET_FORMAT = 'aige.tileset/1';
export type TileCollide = 'solid' | 'oneway' | 'none';
export const TILE_COLLIDE: readonly TileCollide[] = ['solid', 'oneway', 'none'];

/**
 * 图块的碰撞形状（格子本地坐标 0～1，左下角是原点）：
 * full 整格；slopeRight 往右升高的斜坡（左低右高，实心在对角线下方）；slopeLeft 往左升高的斜坡；
 * halfTop 上半格；halfBottom 下半格；也可以直接写凸多边形顶点 [[x, y], ...]（0～1）。
 */
export type TileShapeName = 'full' | 'slopeLeft' | 'slopeRight' | 'halfTop' | 'halfBottom';
export type TileShape = TileShapeName | [number, number][];
export const TILE_SHAPES: readonly TileShapeName[] = ['full', 'slopeLeft', 'slopeRight', 'halfTop', 'halfBottom'];

export interface TileProps { collide?: TileCollide; shape?: TileShape; tags?: string[]; name?: string }

/**
 * 规则图块（自动拼接）：按 8 邻接里“同一规则的图块”算位掩码，选出对应的图块。
 * template = '16'：只看上下左右 4 个邻居，掩码 = 上 1 + 右 2 + 下 4 + 左 8，tiles 按掩码 0～15 排 16 个图块；
 * template = '47'：看 8 个邻居（上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128，角只在相邻两条边都相连时才算），
 * 规整后共 47 种掩码，tiles 按掩码从小到大排 47 个图块（顺序见 RULE47_MASKS）。
 * variants：某个槽位的随机变体 { "<槽位序号>": [[图块, 权重], ...] }（按格子坐标做确定性随机，重画结果不变）。
 */
export interface TileRule { name: string; template: '16' | '47'; tiles: number[]; variants?: Record<string, [number, number][]> }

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
  /** 规则图块（自动拼接），可选 */
  rules?: TileRule[];
}

export function defaultTileset(): TilesetDoc {
  return { format: TILESET_FORMAT, texture: null, tileSize: [32, 32], columns: 1, count: 1, margin: 0, spacing: 0, collide: 'solid', tiles: {} };
}
/** defaultTileset 之外允许出现的可选字段 */
const OPTIONAL_KEYS = ['rules'];
function knownKey(k: string, d: TilesetDoc): boolean { return k in d || OPTIONAL_KEYS.includes(k);
}

const posInt = (v: unknown) => Number.isInteger(v) && (v as number) > 0;

/** 校验并规范化（字段顺序固定，便于 diff） */
export function normalizeTileset(raw: unknown, issues: Issue[] = []): TilesetDoc {
  const d = defaultTileset();
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (raw === null || typeof raw !== 'object') issues.push({ path: '', reason: '图块集必须是对象' });
  for (const k of Object.keys(o)) if (!knownKey(k, d)) issues.push({ path: k, reason: '未知字段；图块集字段有：' + Object.keys(d).join('、') });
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
      for (const f of Object.keys(t)) if (!['collide', 'shape', 'tags', 'name'].includes(f)) issues.push({ path: p + '.' + f, reason: '未知字段；图块属性有 collide、shape、tags、name' });
      if (t.shape !== undefined) {
        if (typeof t.shape === 'string' && TILE_SHAPES.includes(t.shape as TileShapeName)) { if (t.shape !== 'full') out.shape = t.shape as TileShapeName; }
        else if (Array.isArray(t.shape) && t.shape.length >= 3 && t.shape.every((q) => Array.isArray(q) && q.length === 2 && q.every((n) => typeof n === 'number' && n >= 0 && n <= 1))) out.shape = t.shape.map((q) => [q[0], q[1]] as [number, number]);
        else issues.push({ path: p + '.shape', reason: '必须是 full / slopeLeft / slopeRight / halfTop / halfBottom，或凸多边形顶点 [[x, y], ...]（格子本地 0～1，至少 3 个点）' });
      }
      if (t.collide !== undefined) { if (TILE_COLLIDE.includes(t.collide as TileCollide)) out.collide = t.collide as TileCollide; else issues.push({ path: p + '.collide', reason: '必须是 solid / oneway / none' }); }
      if (t.tags !== undefined) { if (Array.isArray(t.tags) && t.tags.every((x) => typeof x === 'string')) out.tags = [...t.tags] as string[]; else issues.push({ path: p + '.tags', reason: '必须是字符串数组' }); }
      if (t.name !== undefined) { if (typeof t.name === 'string') out.name = t.name; else issues.push({ path: p + '.name', reason: '必须是字符串' }); }
      if (Object.keys(out).length) d.tiles[k] = out;
    }
  }
  if (o.rules !== undefined) {
    if (!Array.isArray(o.rules)) issues.push({ path: 'rules', reason: '必须是规则数组 [{ name, template: "16" | "47", tiles: [...], variants? }]' });
    else {
      const names = new Set<string>();
      d.rules = [];
      o.rules.forEach((raw, i) => {
        const p = 'rules[' + i + ']';
        const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        for (const k of Object.keys(r)) if (!['name', 'template', 'tiles', 'variants'].includes(k)) issues.push({ path: p + '.' + k, reason: '未知字段；规则字段有 name、template、tiles、variants' });
        if (typeof r.name !== 'string' || !r.name) { issues.push({ path: p + '.name', reason: '必须是非空字符串' }); return; }
        if (names.has(r.name)) issues.push({ path: p + '.name', reason: '规则名重复：' + r.name });
        names.add(r.name);
        const tpl = r.template === '47' || r.template === 47 ? '47' : r.template === '16' || r.template === 16 || r.template === undefined ? '16' : null;
        if (!tpl) { issues.push({ path: p + '.template', reason: '必须是 "16" 或 "47"' }); return; }
        const n = tpl === '16' ? 16 : 47;
        const tileOk = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (o.count === undefined || (x as number) < d.count);
        if (!Array.isArray(r.tiles) || r.tiles.length !== n || !r.tiles.every(tileOk)) { issues.push({ path: p + '.tiles', reason: 'template ' + tpl + ' 需要正好 ' + n + ' 个图块序号（按掩码槽位排列，范围 0～' + (d.count - 1) + '）' }); return; }
        const rule: TileRule = { name: r.name, template: tpl, tiles: [...r.tiles] as number[] };
        if (r.variants !== undefined) {
          const v = r.variants as Record<string, unknown>;
          if (!v || typeof v !== 'object' || Array.isArray(v)) issues.push({ path: p + '.variants', reason: '必须是 { "<槽位>": [[图块, 权重], ...] }' });
          else {
            rule.variants = {};
            for (const [k, list] of Object.entries(v)) {
              if (!/^\d+$/.test(k) || Number(k) >= n) { issues.push({ path: p + '.variants.' + k, reason: '槽位必须是 0～' + (n - 1) }); continue; }
              if (!Array.isArray(list) || !list.length || !list.every((w) => Array.isArray(w) && w.length === 2 && tileOk(w[0]) && typeof w[1] === 'number' && w[1] > 0)) { issues.push({ path: p + '.variants.' + k, reason: '必须是 [[图块, 权重>0], ...]' }); continue; }
              rule.variants[k] = list.map((w) => [w[0], w[1]] as [number, number]);
            }
          }
        }
        d.rules!.push(rule);
      });
    }
  }
  return d;
}

/** 图块的碰撞形状（没有设置时 full） */
export function tileShapeOf(ts: TilesetDoc | undefined | null, tile: number): TileShape {
  return ts?.tiles[String(tile)]?.shape ?? 'full';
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