// project_validate 校验器 prefab-nav（docs/09 第 6 节“导航网格必须能烘焙通过”的通用形式）：
// 根实体带 nav-required 标签的预制体，单独用它自己的碰撞体（带 Collider 的静态物体）烘焙一次导航网格：
//   - 烘焙失败、或者可行走面积 < 1m² → 错误；
//   - 最大连通区域面积占比 < 70% → 警告（地面被障碍分成几块，角色可能走不过去）；
//   - 带 nav-point 标签的实体（出生点、出入口等）离可行走区域的包围范围太远 → 警告。
// 引擎不认识玩法概念：哪些预制体需要检查由项目用标签声明（例如肉鸽模板的房间预制体）。
import { buildNavGeometry, normalizeWorldSettings, type EntityData, type Vec3 } from '@aige/core';
import { registerValidator, type ValidationIssue } from '../validate';
import { tablesExt } from '../tables-ext';
import type { ProjectService } from '../project';
import { navBoundsOf, unresolvedModelColliders } from './nav-bounds';
import { bakeNav } from './nav-bake';

export const NAV_REQUIRED_TAG = 'nav-required';
export const NAV_POINT_TAG = 'nav-point';

/** 预制体实体的世界坐标（只累加平移，预制体里的标记点够用） */
function posOf(list: EntityData[], e: EntityData): Vec3 {
  const byId = new Map(list.map((x) => [x.id, x] as const));
  let p: Vec3 = [0, 0, 0];
  for (let cur: EntityData | undefined = e, g = 0; cur && g < 32; cur = cur.parent ? byId.get(cur.parent) : undefined, g++) {
    const t = (cur.components.Transform as { pos?: Vec3 } | undefined)?.pos ?? [0, 0, 0];
    p = [p[0] + t[0], p[1] + t[1], p[2] + t[2]];
  }
  return p;
}

export async function checkPrefabNav(p: ProjectService, file: string, entities: EntityData[]): Promise<ValidationIssue[]> {
  const out: ValidationIssue[] = [];
  const boundsOf = navBoundsOf(p, entities);
  const geo = buildNavGeometry(null, null, entities, null, 1, boundsOf);
  if (!geo.indices.length) { out.push({ severity: 'error', file, path: 'navmesh', reason: '预制体里没有带 Collider 的地面，导航网格烘焙不出来（给地面加 Collider）' }); return out; }
  const unresolved = unresolvedModelColliders(entities, boundsOf);
  if (unresolved.length) out.push({ severity: 'error', file, path: 'navmesh', reason: '这些模型实体用 Collider(auto) 但拿不到模型包围盒（资产还没做规范检查，或用了 pivot=origin）：' + unresolved.slice(0, 3).join('、') + '。请改成显式 shape=box + size，或先跑 asset_import / asset_validate 生成包围盒' });
  try {
    const r = await bakeNav({ positions: geo.positions, indices: geo.indices, nav: normalizeWorldSettings({}).nav, terrainArea: 0 });
    const s = r.stats;
    if (!(s.walkableArea >= 1)) out.push({ severity: 'error', file, path: 'navmesh', reason: '导航网格可行走面积只有 ' + s.walkableArea + 'm²：检查地面 Collider 和障碍物；模型实体请用显式 box 或等待模型包围盒解析' });
    else if (s.largestIslandRatio < 0.7) out.push({ severity: 'warning', file, path: 'navmesh', reason: '导航网格被分成 ' + s.islands + ' 块，最大一块只占 ' + Math.round(s.largestIslandRatio * 100) + '%：障碍物可能把地面隔开了' });
    const b = geo.bounds;
    for (const e of entities) {
      if (!e.tags?.includes(NAV_POINT_TAG)) continue;
      const p = posOf(entities, e);
      if (p[0] < b.min[0] - 0.5 || p[0] > b.max[0] + 0.5 || p[2] < b.min[2] - 0.5 || p[2] > b.max[2] + 0.5) out.push({ severity: 'warning', file, path: e.name, reason: '标记点（nav-point）在导航网格范围外：' + p.map((v) => Math.round(v * 10) / 10).join(', ') });
    }
  } catch (err) {
    out.push({ severity: 'error', file, path: 'navmesh', reason: '导航网格烘焙失败：' + String((err as Error)?.message ?? err) });
  }
  return out;
}

registerValidator({
  id: 'prefab-nav',
  label: '预制体导航烘焙（根实体带 nav-required 标签的预制体）',
  async run(p) {
    const ext = tablesExt(p);
    await ext.ready;
    const out: ValidationIssue[] = [];
    for (const { path: file, doc } of ext.prefabs.byId.values()) {
      const ents = (doc as { entities: EntityData[] }).entities;
      const root = ents.find((e) => !e.parent);
      if (!root?.tags?.includes(NAV_REQUIRED_TAG)) continue;
      out.push(...(await checkPrefabNav(p, file, ents)));
    }
    return out;
  },
});
