// Core RPC：2D（docs/07 第 3.12 节）——tilemap.edit（一次调用一个可撤销事务）、tilemap.get、tileset.get、project.dimension。
// server.ts 里一行合并进方法表。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { applyTileEdits, defaultsOf, dimensionOf, getComponentDef, normalizeComponent, parseTileset, pixelsPerUnitOf, TileEditError, TileGrid, type EditOp, type EntityData, type SceneDoc, type TileEditOp, type TileLayer, type TilesetDoc } from '@aige/core';
import { CoreError } from '../errors';
import type { TxnSource } from '../history';
import type { ProjectService } from '../project';
import '../workflow-2d'; // 注册 2D 项目的工作流检查（只在函数里用到本文件的 readTileset，循环引用无副作用）

type Handler = (params: Record<string, unknown>, client: { role: string }) => Promise<unknown>;
const src = (c: { role: string }, params: Record<string, unknown>): TxnSource => (c.role === 'mcp' || params.source === 'ai' ? 'ai' : 'user');
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/** 读取图块集资产 */
export async function readTileset(p: ProjectService, guid: string): Promise<TilesetDoc | null> {
  const rec = p.assets.index.get(guid);
  if (!rec || rec.type !== 'tileset') return null;
  try { return parseTileset(await fs.readFile(path.join(p.root, rec.path), 'utf8')); } catch { return null; }
}

/** 场景里 Tilemap 用到的全部图块集（无头模拟、tilemap_edit 校验用） */
export async function tilesetsForScene(p: ProjectService, doc: SceneDoc): Promise<Record<string, TilesetDoc>> {
  const out: Record<string, TilesetDoc> = {};
  for (const e of doc.entities) {
    const g = (e.components.Tilemap as { tileset?: string | null } | undefined)?.tileset;
    if (g && !out[g]) { const ts = await readTileset(p, g); if (ts) out[g] = ts; }
  }
  return out;
}

function findEntity(doc: SceneDoc, ref: string): EntityData | undefined {
  return doc.entities.find((e) => e.id === ref) ?? doc.entities.find((e) => e.name === ref);
}

const summary = (layers: TileLayer[]) => layers.map((l) => { const g = new TileGrid([l]); return { name: l.name, z: l.z, collide: l.collide, visible: l.visible, tiles: g.count(), bounds: g.bounds() }; });

export function twoDHandlers(server: { project: ProjectService }): Record<string, Handler> {
  const proj = () => server.project;
  return {
    /** 项目维度和 pixelsPerUnit */
    'project.dimension': async () => { const p = proj(); return { dimension: dimensionOf(p.manifest), pixelsPerUnit: pixelsPerUnitOf(p.manifest) }; },

    'tileset.get': async (params) => {
      const p = proj();
      const g = str(params.guid);
      if (!g) throw new CoreError('VALIDATION_FAILED', '缺少 guid');
      const ts = await readTileset(p, g);
      if (!ts) throw new CoreError('NOT_FOUND', '找不到图块集：' + g, [], ['用 asset_search(type="tileset") 列出图块集']);
      return { guid: g, tileset: ts };
    },

    'tilemap.get': async (params) => {
      const p = proj();
      const st = await p.getScene(str(params.scene));
      const ref = str(params.entity);
      const list = st.doc.entities.filter((e) => e.components.Tilemap && (!ref || e.id === ref || e.name === ref));
      if (ref && !list.length) throw new CoreError('NOT_FOUND', '场景里没有这个 Tilemap 实体：' + ref);
      return {
        scene: st.rel,
        tilemaps: list.map((e) => {
          const d = { ...(defaultsOf(getComponentDef('Tilemap')!) as object), ...(e.components.Tilemap as object) } as { tileset: string | null; cellSize: number[]; layers: TileLayer[] };
          return { id: e.id, name: e.name, tileset: d.tileset, cellSize: d.cellSize, layers: params.rows ? d.layers : summary(d.layers) };
        }),
      };
    },

    /**
     * 编辑 Tilemap：ops 见 core 的 TileEditOp；可以同时换 tileset、改 cellSize；entity 不存在且给了 create 时新建实体。
     * 整次调用一个事务（场景编辑事务，editor_undo 可撤销）。
     */
    'tilemap.edit': async (params, client) => {
      const p = proj();
      const st = await p.getScene(str(params.scene));
      const ops = (Array.isArray(params.ops) ? params.ops : []) as TileEditOp[];
      const ref = str(params.entity);
      const create = params.create && typeof params.create === 'object' ? params.create as { name?: string; pos?: number[]; tileset?: string; cellSize?: number[] } : null;
      let ent = ref ? findEntity(st.doc, ref) : st.doc.entities.find((e) => e.components.Tilemap);
      if (ent && !ent.components.Tilemap) throw new CoreError('VALIDATION_FAILED', '实体 ' + ent.name + ' 没有 Tilemap 组件', [], ['用 scene_edit 给它加 Tilemap，或 create 新建一个 Tilemap 实体']);
      if (!ent && !create) throw new CoreError('NOT_FOUND', ref ? '场景里没有这个实体：' + ref : '场景里还没有 Tilemap', [], ['传 create: { name: "Tilemap", tileset: "<图块集 GUID>" } 新建']);
      const tilesetGuid = str(params.tileset) ?? create?.tileset;
      if (tilesetGuid) {
        const rec = p.assets.index.get(tilesetGuid);
        if (!rec || rec.type !== 'tileset') throw new CoreError('VALIDATION_FAILED', '不是图块集资产：' + tilesetGuid, [], ['用 asset_search(type="tileset") 找图块集 GUID']);
      }
      const cur = ent ? ({ ...(defaultsOf(getComponentDef('Tilemap')!) as object), ...(ent.components.Tilemap as object) } as { tileset: string | null; cellSize: number[]; layers: TileLayer[] }) : { tileset: null, cellSize: [1, 1], layers: (defaultsOf(getComponentDef('Tilemap')!) as { layers: TileLayer[] }).layers };
      const next = { ...cur };
      if (tilesetGuid) next.tileset = tilesetGuid;
      const cs = (params.cellSize ?? create?.cellSize) as number[] | undefined;
      if (cs !== undefined) next.cellSize = cs;
      const ts = next.tileset ? await readTileset(p, next.tileset) : null;
      const grid = new TileGrid(cur.layers);
      let stats = { cells: 0, layers: 0 };
      try { stats = applyTileEdits(grid, ops, { tileCount: ts?.count, tileset: ts }); }
      catch (e) { if (e instanceof TileEditError) throw new CoreError('VALIDATION_FAILED', e.message, e.details, ['图块序号从 0 开始，范围看 tileset.count；矩形 rect = [x0, y0, x1, y1] 含两端；规则图块名看 tileset.get 的 rules']); throw e; }
      next.layers = grid.toLayers();
      const norm = normalizeComponent(getComponentDef('Tilemap')!, next, 'Tilemap');
      if (norm.issues.length) throw new CoreError('VALIDATION_FAILED', 'Tilemap 数据不合法', norm.issues);
      if (params.dryRun) return { dryRun: true, changedCells: stats.cells, layers: summary(next.layers) };
      const label = str(params.label) ?? ('Tilemap：' + (stats.cells ? stats.cells + ' 格' : '') + (stats.layers ? (stats.cells ? '，' : '') + stats.layers + ' 个图层改动' : '') || '设置');
      const op: EditOp = ent
        ? { op: 'update', id: ent.id, components: { Tilemap: norm.value } }
        : { op: 'create', ref: 'tm', name: create?.name ?? 'Tilemap', components: { Transform: { pos: [create?.pos?.[0] ?? 0, create?.pos?.[1] ?? 0, create?.pos?.[2] ?? 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Tilemap: norm.value } };
      const out = await p.edit(st.rel, [op], label, src(client, params));
      const id = ent?.id ?? out.refs.tm;
      return { txn: out.txn, scene: st.rel, entity: id, changedCells: stats.cells, layerChanges: stats.layers, layers: summary(next.layers), tileset: next.tileset, tileCount: ts?.count ?? null };
    },
  };
}