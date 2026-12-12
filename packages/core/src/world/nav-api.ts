// 寻路和区域事件的后端插槽：运行时（packages/runtime）在 Play 开始时注册实现，SDK（packages/sdk/src/navigation.ts）通过这里调用。
// 这样 SDK 不依赖 runtime，脚本也不会接触 recast / three。
import type { Vec3 } from '../schema';

export interface NavAgentOptions {
  radius?: number;
  height?: number;
  /** 最大速度（米/秒） */
  speed?: number;
  /** 最大加速度（米/秒²） */
  acceleration?: number;
  /**
   * 只做转向（steer）：引擎不写回 Transform，而是每个固定步先把代理同步到实体当前位置，再算群体避让后的速度；
   * 脚本读 agentState().velocity 作为移动方向，自己的移动系统负责真正移动（角色有击退、冲刺等自定义移动时用）
   */
  steer?: boolean;
}

export interface NavAgentState {
  position: Vec3;
  velocity: Vec3;
  target: Vec3 | null;
  /** 已到达目标（距离 < 0.3m） */
  arrived: boolean;
}

export interface NavigationBackend {
  ready(): boolean;
  /** 两点之间的路径（含起点和终点，已贴到导航网格上）；不可达返回 null */
  findPath(from: Vec3, to: Vec3): Vec3[] | null;
  /** 离 p 最近的导航网格上的点 */
  closestPoint(p: Vec3, searchRadius?: number): Vec3 | null;
  /** 导航网格上的随机点（可以限定在 center 附近 radius 内） */
  randomPoint(center?: Vec3, radius?: number): Vec3 | null;
  /** 把实体加入群体避让（crowd），之后由引擎每个固定步移动它的 Transform */
  addAgent(entityId: string, o?: NavAgentOptions): boolean;
  setAgentTarget(entityId: string, to: Vec3): boolean;
  stopAgent(entityId: string): void;
  removeAgent(entityId: string): void;
  agentState(entityId: string): NavAgentState | null;
  /** 动态障碍（圆柱，TileCache），返回 id */
  addObstacle(pos: Vec3, radius: number, height: number): string | null;
  removeObstacle(id: string): void;
  stats(): { tiles: number; polygons: number; agents: number; obstacles: number };
}

export interface RegionEvent {
  type: 'enter' | 'exit';
  /** 区域实体 */
  region: { id: string; name: string; kind: string; label: string };
  /** 进入或离开的实体 */
  entity: { id: string; name: string };
  frame: number;
}

let backend: NavigationBackend | null = null;
const regionListeners = new Set<(e: RegionEvent) => void>();

export function setNavigationBackend(b: NavigationBackend | null): void { backend = b; }
export function getNavigationBackend(): NavigationBackend | null { return backend; }

export function onRegionEvent(fn: (e: RegionEvent) => void): () => void {
  regionListeners.add(fn);
  return () => regionListeners.delete(fn);
}
export function emitRegionEvent(e: RegionEvent): void {
  for (const fn of regionListeners) { try { fn(e); } catch { /* 回调异常不影响引擎 */ } }
}
export function clearRegionListeners(): void { regionListeners.clear(); }
