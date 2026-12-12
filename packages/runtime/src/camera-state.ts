// 运行时相机的只读状态（run_eval 的 camera）：纯逻辑，按 World 里的主相机实体（Camera.main）算出，不依赖 three。
import { services, worldMatrixOf, type Vec3, type World } from '@aige/core';

export interface CameraState {
  /** 主相机实体名（没有相机时为 null） */
  entity: string | null;
  /** camera.yaw()：脚本看到的跟随相机方位角（度）；没有跟随相机时为 0 */
  yaw: number;
  /** 主相机的俯仰角（度，向下看为正，和 CameraFollow.pitch 同号） */
  pitch: number;
  /** 主相机的世界坐标 */
  position: Vec3 | null;
  /** 主相机的视线方向（单位向量） */
  forward: Vec3 | null;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export function cameraState(w: World): CameraState {
  let cam: string | null = null;
  for (const r of w.entities.values()) {
    if (r.alive === false) continue;
    const c = r.components.get('Camera') as { main?: boolean } | undefined;
    if (c && c.main !== false) { cam = r.id; break; }
  }
  const yaw = r3(services.camera.yaw());
  if (!cam) return { entity: null, yaw, pitch: 0, position: null, forward: null };
  const m = worldMatrixOf((id) => { const r = w.entities.get(id); return r ? { parent: r.parent ?? null, tr: r.components.get('Transform') as never } : undefined; }, cam);
  if (!m) return { entity: w.entities.get(cam)!.name, yaw, pitch: 0, position: null, forward: null };
  // 相机看向本地 -Z
  let fx = -m[8]!, fy = -m[9]!, fz = -m[10]!;
  const len = Math.hypot(fx, fy, fz) || 1;
  fx /= len; fy /= len; fz /= len;
  return {
    entity: w.entities.get(cam)!.name,
    yaw,
    pitch: r3((Math.asin(Math.max(-1, Math.min(1, -fy))) * 180) / Math.PI),
    position: [r3(m[12]!), r3(m[13]!), r3(m[14]!)],
    forward: [r3(fx), r3(fy), r3(fz)],
  };
}
