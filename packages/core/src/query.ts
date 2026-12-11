// scene_query：按名称、组件、标签、区域查询实体，可选择返回字段，分页。
import type { Vec3 } from './schema';
import type { EntityData, SceneDoc } from './scene';

export interface SceneQuery {
  ids?: string[];
  name?: string;
  nameContains?: string;
  components?: string[];
  tag?: string;
  parent?: string | null;
  /** 大纲文件夹（含子文件夹） */
  folder?: string;
  /** 按 Transform.pos（本地坐标）过滤的轴对齐包围盒 */
  region?: { min: Vec3; max: Vec3 };
  /** 返回哪些字段，例如 ["name", "components.Transform"]；不传返回完整实体 */
  fields?: string[];
  limit?: number;
  cursor?: string;
}

export interface SceneQueryResult {
  total: number;
  items: Record<string, unknown>[];
  nextCursor: string | null;
}

function pick(e: EntityData, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { id: e.id };
  for (const f of fields) {
    const seg = f.split('.');
    let src: unknown = e;
    for (const s of seg) src = src && typeof src === 'object' ? (src as Record<string, unknown>)[s] : undefined;
    if (src === undefined) continue;
    let dst = out;
    for (let i = 0; i < seg.length - 1; i++) dst = (dst[seg[i]!] ??= {}) as Record<string, unknown>;
    dst[seg[seg.length - 1]!] = src;
  }
  return out;
}

export function queryScene(doc: SceneDoc, q: SceneQuery = {}): SceneQueryResult {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 500);
  const offset = q.cursor ? Math.max(0, parseInt(q.cursor, 10) || 0) : 0;
  const nc = q.nameContains?.toLowerCase();
  const matched = doc.entities.filter((e) => {
    if (q.ids && !q.ids.includes(e.id)) return false;
    if (q.name !== undefined && e.name !== q.name) return false;
    if (nc && !e.name.toLowerCase().includes(nc)) return false;
    if (q.components && !q.components.every((c) => c in e.components)) return false;
    if (q.tag && !(e.tags ?? []).includes(q.tag)) return false;
    if (q.parent !== undefined && e.parent !== q.parent) return false;
    if (q.folder !== undefined && !(e.folder === q.folder || (e.folder ?? '').startsWith(q.folder + '/'))) return false;
    if (q.region) {
      const pos = (e.components.Transform as { pos?: Vec3 } | undefined)?.pos;
      if (!pos) return false;
      for (let k = 0; k < 3; k++) if (pos[k]! < q.region.min[k]! || pos[k]! > q.region.max[k]!) return false;
    }
    return true;
  });
  const page = matched.slice(offset, offset + limit);
  return {
    total: matched.length,
    items: page.map((e) => (q.fields ? pick(e, q.fields) : (JSON.parse(JSON.stringify(e)) as Record<string, unknown>))),
    nextCursor: offset + limit < matched.length ? String(offset + limit) : null,
  };
}