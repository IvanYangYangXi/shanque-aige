// 运行时寻路（recast-navigation）：导入 Core 烘焙的 TileCache，提供路径查询、群体避让（Crowd）和动态障碍；实现 core 的 NavigationBackend 插槽。
import { Crowd, getNavMeshPositionsAndIndices, importTileCache, init, NavMeshQuery, type CrowdAgent, type NavMesh, type TileCache } from 'recast-navigation';
import { createDefaultTileCacheMeshProcess } from 'recast-navigation/generators';
import { defineSystem, type NavAgentOptions, type NavAgentState, type NavigationBackend, type SystemDef, type Vec3, type World } from '@aige/core';

let ready: Promise<void> | null = null;
export function initNavigation(): Promise<void> { ready ??= init(); return ready; }

const v = (p: Vec3) => ({ x: p[0], y: p[1], z: p[2] });
const a = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y, p.z];

export class NavRuntime implements NavigationBackend {
  readonly query: NavMeshQuery;
  readonly crowd: Crowd;
  private agents = new Map<string, { agent: CrowdAgent; target: Vec3 | null; steer?: boolean }>();
  private obstacles = new Map<string, unknown>();
  private obstacleSeq = 0;
  private dirtyObstacles = false;
  /** 运行中的 ECS 世界（system() 注册后可用），addAgent 不给位置时从实体 Transform 取 */
  private world: World | null = null;

  private constructor(readonly navMesh: NavMesh, readonly tileCache: TileCache) {
    this.query = new NavMeshQuery(navMesh);
    this.query.defaultQueryHalfExtents = { x: 2, y: 8, z: 2 };
    this.crowd = new Crowd(navMesh, { maxAgents: 256, maxAgentRadius: 2 });
  }

  static async load(data: Uint8Array): Promise<NavRuntime> {
    await initNavigation();
    const r = importTileCache(data, createDefaultTileCacheMeshProcess());
    return new NavRuntime(r.navMesh, r.tileCache);
  }

  ready(): boolean { return true; }

  findPath(from: Vec3, to: Vec3): Vec3[] | null {
    const r = this.query.computePath(v(from), v(to), { maxPathPolys: 1024, maxStraightPathPoints: 512 });
    if (!r.success || !r.path.length) return null;
    // 终点不在网格上时 computePath 返回到最近点的部分路径；离目标太远视为不可达
    const last = r.path[r.path.length - 1]!;
    if (Math.hypot(last.x - to[0], last.z - to[2]) > 1.5) return null;
    return r.path.map(a);
  }

  closestPoint(p: Vec3, searchRadius = 4): Vec3 | null {
    const r = this.query.findClosestPoint(v(p), { halfExtents: { x: searchRadius, y: Math.max(8, searchRadius), z: searchRadius } });
    return r.success && r.polyRef ? a(r.point) : null;
  }

  randomPoint(center?: Vec3, radius = 10): Vec3 | null {
    if (center) {
      const r = this.query.findRandomPointAroundCircle(v(center), radius);
      return r.success ? a(r.randomPoint) : null;
    }
    const r = this.query.findRandomPoint();
    return r.success ? a(r.randomPoint) : null;
  }

  addAgent(entityId: string, o: NavAgentOptions = {}, at?: Vec3): boolean {
    if (this.agents.has(entityId)) return true;
    const pos = at ?? this.world?.handle(entityId)?.get<{ pos: Vec3 }>('Transform')?.pos;
    const start = pos ? this.closestPoint(pos, 6) : null;
    if (!start) return false;
    const agent = this.crowd.addAgent(v(start), { radius: o.radius ?? 0.4, height: o.height ?? 1.8, maxSpeed: o.speed ?? 3.5, maxAcceleration: o.acceleration ?? 12, collisionQueryRange: (o.radius ?? 0.4) * 12, pathOptimizationRange: 30, separationWeight: 2 });
    this.agents.set(entityId, { agent, target: null, steer: !!o.steer });
    return true;
  }

  setAgentTarget(entityId: string, to: Vec3): boolean {
    const e = this.agents.get(entityId);
    if (!e) return false;
    const p = this.closestPoint(to, 6);
    if (!p) return false;
    e.target = p;
    return e.agent.requestMoveTarget(v(p));
  }

  stopAgent(entityId: string): void { const e = this.agents.get(entityId); if (e) { e.agent.resetMoveTarget(); e.target = null; } }

  removeAgent(entityId: string): void {
    const e = this.agents.get(entityId);
    if (!e) return;
    this.crowd.removeAgent(e.agent);
    this.agents.delete(entityId);
  }

  agentState(entityId: string): NavAgentState | null {
    const e = this.agents.get(entityId);
    if (!e) return null;
    const pos = a(e.agent.position());
    return { position: pos, velocity: a(e.agent.velocity()), target: e.target, arrived: !!e.target && Math.hypot(pos[0] - e.target[0], pos[2] - e.target[2]) < 0.3 };
  }

  addObstacle(pos: Vec3, radius: number, height: number): string | null {
    const r = this.tileCache.addCylinderObstacle(v(pos), radius, height);
    if (!r.success) return null;
    const id = 'o_' + ++this.obstacleSeq;
    this.obstacles.set(id, r.obstacle);
    this.dirtyObstacles = true;
    return id;
  }

  removeObstacle(id: string): void {
    const o = this.obstacles.get(id);
    if (!o) return;
    this.tileCache.removeObstacle(o as never);
    this.obstacles.delete(id);
    this.dirtyObstacles = true;
  }

  stats() {
    let tiles = 0, polygons = 0;
    for (let i = 0; i < this.navMesh.getMaxTiles(); i++) { const h = this.navMesh.getTile(i).header(); if (h) { tiles++; polygons += h.polyCount(); } }
    return { tiles, polygons, agents: this.agents.size, obstacles: this.obstacles.size };
  }

  /** 每个固定步：更新障碍（TileCache 重建受影响的 Tile）、群体移动，把位置写回实体 Transform */
  step(dt: number, world: World): void {
    if (this.dirtyObstacles) {
      for (let i = 0; i < 8; i++) { const r = this.tileCache.update(this.navMesh); if (r.upToDate) { this.dirtyObstacles = false; break; } }
    }
    if (!this.agents.size) return;
    // 只转向的代理：先同步到实体当前位置（实体由脚本自己的移动系统移动）
    for (const [id, e] of this.agents) {
      if (!e.steer) continue;
      const pos = world.handle(id)?.get<{ pos: Vec3 }>('Transform')?.pos;
      const cur = e.agent.position();
      if (pos && Math.hypot(pos[0] - cur.x, pos[2] - cur.z) > 0.3) { const p = this.closestPoint(pos, 2); if (p) e.agent.teleport(v(p)); if (e.target) e.agent.requestMoveTarget(v(e.target)); }
    }
    this.crowd.update(dt);
    for (const [id, e] of this.agents) {
      const h = world.handle(id);
      if (!h) { this.removeAgent(id); continue; }
      if (e.steer) continue;
      const tr = h.get<{ pos: Vec3; rot: Vec3 }>('Transform');
      if (!tr) continue;
      const p = e.agent.position(), vel = e.agent.velocity();
      tr.pos = [p.x, p.y, p.z];
      if (Math.hypot(vel.x, vel.z) > 0.05) tr.rot = [tr.rot[0], (Math.atan2(vel.x, vel.z) * 180) / Math.PI, tr.rot[2]];
    }
  }

  system(): SystemDef {
    return defineSystem({ name: 'aige.navigation', phase: 'post-logic', init: (w) => { this.world = w; }, update: ({ world, dt }) => this.step(dt, world) });
  }

  /** 导航网格的三角形（编辑器可视化用） */
  debugMesh(): { positions: Float32Array; indices: Uint32Array } {
    const [pos, idx] = getNavMeshPositionsAndIndices(this.navMesh);
    return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  }

  dispose(): void {
    this.crowd.destroy();
    this.query.destroy();
    this.tileCache.destroy();
    this.navMesh.destroy();
  }
}