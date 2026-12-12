// 区域体的进入/离开检测（docs/05 第 6 节）：每个固定步检查被跟踪的实体是否在区域里，变化时通过 core 的 emitRegionEvent 回调（SDK：regions.onEnter / onExit），
// 同时发出脚本事件 aige.region.enter / aige.region.exit（events.read 读取，数据 { region, entity, frame }）。
import { compose, defineSystem, emitRegionEvent, invert, multiply, pointInPolygon, type Mat4, type RegionEvent, type SystemDef, type Vec3, type World } from '@aige/core';
import type { RegionData } from './gizmos';

function worldMatrix(w: World, id: string, guard = 0): Mat4 {
  const r = w.entities.get(id);
  if (!r) return compose({});
  const local = compose((r.components.get('Transform') ?? {}) as never);
  return r.parent && guard < 64 ? multiply(worldMatrix(w, r.parent, guard + 1), local) : local;
}

const apply = (m: Mat4, p: Vec3): Vec3 => [m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!, m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!, m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!];

/** 点（世界坐标）是否在区域里；区域的实体变换（含旋转和缩放）都考虑在内 */
export function insideRegion(r: RegionData, regionWorld: Mat4, p: Vec3): boolean {
  const l = apply(invert(regionWorld), p);
  if (l[1] < 0 || l[1] > r.size[1]) return false;
  if (r.shape === 'box') return Math.abs(l[0]) <= r.size[0] / 2 && Math.abs(l[2]) <= r.size[2] / 2;
  return pointInPolygon(l[0], l[2], r.points.map((q) => [q[0], q[2]] as [number, number]));
}

/** 区域事件同时走两条路：SDK 回调（regions.onEnter / onExit）和脚本事件系统（events.read('aige.region.enter' / 'aige.region.exit')） */
function emit(world: World, e: RegionEvent): void {
  emitRegionEvent(e);
  world.events.emit('aige.region.' + e.type, { region: e.region, entity: e.entity, frame: e.frame }, world.time.fixedFrame);
}

/** 被跟踪的实体：带 filterTag 标签的；filterTag 为空时为动态/运动学刚体和导航代理 */
export function createRegionSystem(isAgent: (id: string) => boolean = () => false): SystemDef {
  const inside = new Map<string, Set<string>>();
  return defineSystem({
    name: 'aige.regions',
    phase: 'post-logic',
    update: ({ world }) => {
      const regions = world.query(['RegionVolume', 'Transform']);
      if (!regions.length) return;
      const movers = [...world.entities.values()].filter((r) => {
        const rb = r.components.get('RigidBody') as { type?: string } | undefined;
        return (rb && rb.type !== 'fixed') || isAgent(r.id) || r.tags.includes('player');
      });
      for (const reg of regions) {
        const data = reg.get<RegionData>('RegionVolume');
        const m = worldMatrix(world, reg.id);
        const now = new Set<string>();
        const cands = data.filterTag ? [...world.entities.values()].filter((r) => r.tags.includes(data.filterTag)) : movers;
        for (const e of cands) {
          if (e.id === reg.id) continue;
          const wm = worldMatrix(world, e.id);
          if (insideRegion(data, m, [wm[12]!, wm[13]!, wm[14]!])) now.add(e.id);
        }
        const prev = inside.get(reg.id) ?? new Set<string>();
        const info = { id: reg.id, name: reg.name, kind: data.kind, label: data.label };
        for (const id of now) if (!prev.has(id)) emit(world, { type: 'enter', region: info, entity: { id, name: world.entities.get(id)?.name ?? '' }, frame: world.time.fixedFrame });
        for (const id of prev) if (!now.has(id)) emit(world, { type: 'exit', region: info, entity: { id, name: world.entities.get(id)?.name ?? '' }, frame: world.time.fixedFrame });
        inside.set(reg.id, now);
      }
    },
  });
}