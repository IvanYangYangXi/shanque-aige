// 脚本用的寻路和区域 API（docs/04 第 4、6 节）。实现由运行时在 Play 开始时注册（@aige/core 的 NavigationBackend 插槽），
// 脚本不接触 recast / three。没有烘焙导航网格时调用会抛出带提示的错误。
import { getNavigationBackend, onRegionEvent, type NavAgentOptions, type NavAgentState, type NavigationBackend, type RegionEvent, type Vec3 } from '@aige/core';

export type { NavAgentOptions, NavAgentState, RegionEvent };

type EntityLike = string | { id: string };
const idOf = (e: EntityLike) => (typeof e === 'string' ? e : e.id);

function nav(): NavigationBackend {
  const b = getNavigationBackend();
  if (!b) throw new Error('导航网格不可用：先用 navmesh_bake 烘焙，再 run_start（运行中才能寻路）');
  return b;
}

export const navigation = {
  /** 是否已经加载了导航网格 */
  get available(): boolean { return !!getNavigationBackend(); },
  /** 两点之间的路径（含起点和终点）；不可达返回 null */
  findPath(from: Vec3, to: Vec3): Vec3[] | null { return nav().findPath(from, to); },
  /** 离 p 最近的可行走点 */
  closestPoint(p: Vec3, searchRadius?: number): Vec3 | null { return nav().closestPoint(p, searchRadius); },
  /** 可行走的随机点；给 center 时限定在 radius 内 */
  randomPoint(center?: Vec3, radius?: number): Vec3 | null { return nav().randomPoint(center, radius); },
  /** 把实体变成导航代理（群体避让），之后引擎每个固定步移动它的 Transform */
  addAgent(e: EntityLike, o?: NavAgentOptions): boolean { return nav().addAgent(idOf(e), o); },
  /** 让代理走到目标点 */
  moveTo(e: EntityLike, to: Vec3): boolean { return nav().setAgentTarget(idOf(e), to); },
  stop(e: EntityLike): void { nav().stopAgent(idOf(e)); },
  removeAgent(e: EntityLike): void { nav().removeAgent(idOf(e)); },
  agent(e: EntityLike): NavAgentState | null { return nav().agentState(idOf(e)); },
  /** 动态障碍（圆柱），返回 id；用 removeObstacle 移除 */
  addObstacle(pos: Vec3, radius: number, height = 2): string | null { return nav().addObstacle(pos, radius, height); },
  removeObstacle(id: string): void { nav().removeObstacle(id); },
};

/** 区域体（RegionVolume）的进入/离开回调；返回取消订阅的函数。同样的事件也以 events 的 aige.region.enter / aige.region.exit 发出（推荐：热重载后不会重复注册） */
export const regions = {
  onEnter(fn: (e: RegionEvent) => void): () => void { return onRegionEvent((e) => { if (e.type === 'enter') fn(e); }); },
  onExit(fn: (e: RegionEvent) => void): () => void { return onRegionEvent((e) => { if (e.type === 'exit') fn(e); }); },
};