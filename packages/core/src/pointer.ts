// 鼠标指针 → 世界坐标（docs/04 第 13.2.6 节）：纯数学，不依赖 three / DOM，Node 里也能跑。
// 屏幕坐标是游戏视口左上角为原点的 CSS 像素；射线按主相机（Camera.main）实体的世界变换和垂直视野（fov）计算，
// 和 three 的 PerspectiveCamera 约定一致（相机看向本地 -Z，上方是本地 +Y）。
import type { Vec3 } from './schema';
import { worldMatrixOf, type Mat4 } from './transform';

export interface PointerRay { origin: Vec3; dir: Vec3 }
/** 计算射线需要的相机数据：世界矩阵（列主序）和垂直视野（度） */
export interface PointerCamera { matrix: Mat4; fov: number }

interface RecLike { parent?: string | null; alive?: boolean; components: Map<string, unknown> }

/** 场景里的主相机（第一个 Camera.main 不为 false 的实体）；没有时返回 null */
export function mainCameraOf(entities: ReadonlyMap<string, RecLike>): PointerCamera | null {
  for (const [id, r] of entities) {
    if (r.alive === false) continue;
    const c = r.components.get('Camera') as { main?: boolean; fov?: number } | undefined;
    if (!c || c.main === false) continue;
    const m = worldMatrixOf((x) => { const e = entities.get(x); return e ? { parent: e.parent ?? null, tr: e.components.get('Transform') as never } : undefined; }, id);
    return m ? { matrix: m, fov: typeof c.fov === 'number' ? c.fov : 50 } : null;
  }
  return null;
}

const norm = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const axes = (m: Mat4) => ({ right: norm([m[0]!, m[1]!, m[2]!]), up: norm([m[4]!, m[5]!, m[6]!]), back: norm([m[8]!, m[9]!, m[10]!]), pos: [m[12]!, m[13]!, m[14]!] as Vec3 });

/** 屏幕像素 (x, y)（视口大小 w × h）→ 世界射线 */
export function screenToRay(cam: PointerCamera, x: number, y: number, w: number, h: number): PointerRay | null {
  if (!(w > 0 && h > 0)) return null;
  const { right, up, back, pos } = axes(cam.matrix);
  const t = Math.tan((cam.fov * Math.PI) / 360);
  const nx = (x / w) * 2 - 1, ny = 1 - (y / h) * 2;
  const a = nx * t * (w / h), b = ny * t;
  return { origin: pos, dir: norm([-back[0] + right[0] * a + up[0] * b, -back[1] + right[1] * a + up[1] * b, -back[2] + right[2] * a + up[2] * b]) };
}

/** 世界坐标 → 屏幕像素；在相机后面时返回 null */
export function worldToScreen(cam: PointerCamera, p: Vec3, w: number, h: number): [number, number] | null {
  if (!(w > 0 && h > 0)) return null;
  const { right, up, back, pos } = axes(cam.matrix);
  const d: Vec3 = [p[0] - pos[0], p[1] - pos[1], p[2] - pos[2]];
  const z = -(d[0] * back[0] + d[1] * back[1] + d[2] * back[2]);
  if (!(z > 1e-6)) return null;
  const t = Math.tan((cam.fov * Math.PI) / 360);
  const nx = (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / (z * t * (w / h));
  const ny = (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / (z * t);
  return [((nx + 1) / 2) * w, ((1 - ny) / 2) * h];
}

/** 射线和水平面 y = planeY 的交点；平行或交点在射线后方时返回 null */
export function rayGround(ray: PointerRay, planeY = 0): Vec3 | null {
  const dy = ray.dir[1];
  if (Math.abs(dy) < 1e-9) return null;
  const t = (planeY - ray.origin[1]) / dy;
  if (!(t >= 0)) return null;
  return [ray.origin[0] + ray.dir[0] * t, planeY, ray.origin[2] + ray.dir[2] * t];
}
