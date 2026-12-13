// 导航烘焙侧的「模型本地包围盒」（docs/04 第 6、7 节）：
// 运行时物理对 Collider(auto) + Model（无 Primitive）用 SceneView.boundsOf(id) 的模型包围盒生成盒；
// Core 没有加载 3D 对象，改用资产检查阶段实测写入 meta.validation.stats.size 的尺寸，
// 再套用与 packages/runtime/src/assets.ts finishModel 相同的单位换算 / 朝向 / 尺寸规范化 / 轴心规则。
// 这样 navmesh_bake、prefab-nav 校验和运行时物理消费同一份几何语义。
import { DEFAULT_MODEL_IMPORT, type EntityData, type NavBounds, type Vec3 } from '@aige/core';
import type { ProjectService } from '../project';

function boundsOfEntity(p: ProjectService, e: EntityData): NavBounds | undefined {
  const asset = (e.components.Model as { asset?: unknown } | undefined)?.asset;
  if (typeof asset !== 'string') return undefined;
  const rec = p.assets.index.get(asset);
  if (!rec || rec.type !== 'model') return undefined;
  const raw = (rec.meta.validation?.stats as { size?: unknown } | undefined)?.size;
  if (!Array.isArray(raw) || raw.length !== 3 || raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return undefined;
  const imp = { ...DEFAULT_MODEL_IMPORT, ...(rec.meta.import ?? {}) };
  // glTF 规范是米、OBJ 按米处理；FBX 常见 1 单位 = 1cm（文件里的 UnitScaleFactor 只有运行时加载器能读到，meta 没存）
  const unit = rec.path.toLowerCase().endsWith('.fbx') ? 0.01 : 1;
  let [x, y, z] = (raw as number[]).map((v) => Math.abs(v) * unit * imp.scale) as [number, number, number];
  const rad = ((imp.rotationY ?? 0) * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  [x, z] = [c * x + s * z, s * x + c * z];
  const norm = imp.normalize;
  if (norm && norm.value > 0) {
    let k = 1;
    if (norm.mode === 'height' && y > 1e-6) k = norm.value / y;
    else if (norm.mode === 'fit' && Math.max(x, z) > 1e-6) k = norm.value / Math.max(x, z);
    else if (norm.mode === 'grid') { const m = Math.max(x, z); if (m > 1e-6) k = Math.max(norm.value, Math.round(m / norm.value) * norm.value) / m; }
    x *= k; y *= k; z *= k;
  }
  let center: Vec3;
  if (imp.pivot === 'center') center = [0, 0, 0];
  else if (imp.pivot === 'bottom-center' || imp.pivot === 'bottom-corner') center = [0, y / 2, 0];
  else return undefined; // origin：meta 只存了 size 没存原始几何中心，不臆测，交给校验器提示显式 box
  return { center, size: [x, y, z] };
}

/** 按本次参与烘焙的实体建一次索引，返回给 buildNavGeometry 的 boundsOf 回调 */
export function navBoundsOf(p: ProjectService, entities: EntityData[]): (id: string) => NavBounds | undefined {
  const map = new Map<string, NavBounds>();
  for (const e of entities) {
    if (e.components.Primitive || !e.components.Model) continue;
    const b = boundsOfEntity(p, e);
    if (b) map.set(e.id, b);
  }
  return (id) => map.get(id);
}

/** 给 project_validate 的报错文案用：模型实体没有可用的包围盒时不再说「可行走面积 0m²」这种误导结论 */
export function unresolvedModelColliders(entities: EntityData[], boundsOf: (id: string) => NavBounds | undefined): string[] {
  return entities.filter((e) => {
    const col = e.components.Collider as { shape?: string } | undefined;
    return col && (col.shape === 'auto' || !col.shape) && !e.components.Primitive && e.components.Model && !boundsOf(e.id);
  }).map((e) => e.name);
}
