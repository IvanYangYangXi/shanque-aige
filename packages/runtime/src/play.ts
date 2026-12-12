// Play 会话：从场景数据复制出运行用的 World，编辑数据不受影响（docs/05 第 9 节）。
import * as THREE from 'three/webgpu';
import { defineSystem, World, type SceneDoc, type Vec3 } from '@aige/core';
import { createPhysicsSystem, initPhysics } from './physics';
import { SceneView } from './scene-view';
import type { AssetLibrary } from './assets';
import { attachWorldRuntime, type WorldRuntime } from './world/attach';

export interface PlayOptions {
  seed?: number;
  timeScale?: number;
  gravity?: Vec3;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  assets?: AssetLibrary;
}

export class PlaySession {
  readonly view: SceneView;
  world: World | null = null;
  timeScale: number;
  private startedAt = 0;
  /** 大场景：地形碰撞、导航、区域检测 */
  worldRuntime: WorldRuntime | null = null;

  private constructor(readonly doc: SceneDoc, readonly opts: PlayOptions) {
    this.view = new SceneView({ editor: false, assets: opts.assets, onError: (m) => opts.log?.('error', m) });
    this.timeScale = opts.timeScale ?? 1;
  }

  static async start(doc: SceneDoc, opts: PlayOptions = {}): Promise<PlaySession> {
    const s = new PlaySession(JSON.parse(JSON.stringify(doc)) as SceneDoc, opts);
    s.view.load(s.doc);
    await s.view.ready(); // 模型加载完才能按包围盒生成碰撞体
    const R = await initPhysics();
    const world = World.fromScene(s.doc, opts.seed ?? 1);
    const physics = createPhysicsSystem(R, { gravity: opts.gravity, onWarn: (m) => opts.log?.('warn', m), boundsOf: (id) => s.view.boundsOf(id) });
    world.addSystem(physics);
    s.worldRuntime = await attachWorldRuntime(s.view, world, R, physics.rapier, opts.log);
    world.addSystem(defineSystem({
      name: 'aige.render-sync',
      phase: 'render-sync',
      query: ['Transform'],
      update: ({ entities }) => {
        for (const e of entities) s.view.setTransform(e.id, e.get('Transform'));
      },
    }));
    s.world = world;
    s.startedAt = performance.now();
    opts.log?.('info', '运行开始：' + world.entities.size + ' 个实体');
    return s;
  }

  frame(dt: number): void {
    if (!this.world) return;
    try {
      this.world.frame(dt * this.timeScale);
    } catch (e) {
      this.opts.log?.('error', '运行时错误：' + ((e as Error).stack ?? String(e)));
      throw e;
    }
  }

  camera(fallback: THREE.Camera): THREE.Camera {
    return this.view.mainCamera() ?? fallback;
  }

  /** 运行时阴影跟随游戏相机：焦点取相机视线和地面（y=0）的交点，没有交点时取前方 15 米 */
  fitShadows(camera: THREE.Camera): void {
    camera.updateMatrixWorld();
    const pos = camera.getWorldPosition(new THREE.Vector3());
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    const t = fwd.y < -0.05 ? -pos.y / fwd.y : 15;
    this.view.fitShadows(camera, pos.addScaledVector(fwd, Math.min(t, 80)));
  }

  /** 运行状态快照：给 run_observe 的 state 用 */
  snapshot(q: { ids?: string[]; components?: string[] } = {}): { time: number; frame: number; entities: Record<string, unknown>[] } {
    const w = this.world;
    if (!w) return { time: 0, frame: 0, entities: [] };
    const comps = q.components ?? ['Transform'];
    const out: Record<string, unknown>[] = [];
    for (const r of w.entities.values()) {
      if (q.ids && !q.ids.includes(r.id)) continue;
      const c: Record<string, unknown> = {};
      for (const k of comps) if (r.components.has(k)) c[k] = r.components.get(k);
      out.push({ id: r.id, name: r.name, components: c });
    }
    return { time: w.time.elapsed, frame: w.time.fixedFrame, entities: out.slice(0, 500) };
  }

  stop(): void {
    this.worldRuntime?.dispose();
    this.world?.dispose();
    this.world = null;
    this.view.dispose();
    this.opts.log?.('info', '运行停止，用时 ' + ((performance.now() - this.startedAt) / 1000).toFixed(1) + ' 秒');
  }
}