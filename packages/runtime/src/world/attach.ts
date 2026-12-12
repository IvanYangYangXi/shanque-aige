// 运行时把大场景能力挂到 Play 会话上：地形高度场碰撞（随区块流式增删）、导航（导入烘焙结果，注册 SDK 的寻路后端，群体移动系统）、区域进入/离开检测。
import type RAPIER from '@dimforge/rapier3d-compat';
import { clearRegionListeners, onRegionEvent, setNavigationBackend, type World } from '@aige/core';
import type { SceneView } from '../scene-view';
import { NavRuntime } from './nav';
import { createRegionSystem } from './regions';
import { getDefaultWorldSource } from './source';

export interface WorldRuntime { nav: NavRuntime | null; dispose(): void }

export async function attachWorldRuntime(view: SceneView, world: World, R: typeof RAPIER, rapier: () => RAPIER.World | null, log?: (level: 'info' | 'warn' | 'error', msg: string) => void): Promise<WorldRuntime> {
  view.world?.attachPhysics(R, rapier);
  let nav: NavRuntime | null = null;
  const src = view.world?.source ?? getDefaultWorldSource();
  try {
    const data = await src?.navmesh();
    if (data) {
      nav = await NavRuntime.load(data);
      setNavigationBackend(nav);
      world.addSystem(nav.system());
      const st = nav.stats();
      log?.('info', '导航网格已加载：' + st.tiles + ' 个 Tile，' + st.polygons + ' 个多边形');
    }
  } catch (e) {
    log?.('warn', '导航网格加载失败：' + ((e as Error).message ?? e) + '（用 navmesh_bake 重新烘焙）');
  }
  const agents = nav;
  clearRegionListeners();
  onRegionEvent((e) => log?.('info', (e.type === 'enter' ? '进入区域 ' : '离开区域 ') + (e.region.label || e.region.name) + '：' + e.entity.name));
  world.addSystem(createRegionSystem((id) => !!agents?.agentState(id)));
  return {
    nav,
    dispose() {
      setNavigationBackend(null);
      clearRegionListeners();
      nav?.dispose();
    },
  };
}