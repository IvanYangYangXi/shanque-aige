// Play 会话：从场景数据复制出运行用的 World，编辑数据不受影响（docs/05 第 9 节）。
import * as THREE from 'three/webgpu';
import {sequenceCamera,SequencePlayer} from './sequence-player';
import type {AudioEngine} from './audio';
import { cameraCuts, sequenceClips, sampleProperties, decodeMotion, sampleMotion, motionTime, motionPose, type Motion, defineSystem, World, type EntityRecord, type InputConfig, type SceneDoc, type Vec3 } from '@aige/core';
import { DebugDraw } from './debug-draw';
import { evaluateExpr, type EvalResult } from './evaluate';
import { InputDriver, validateSteps, type InputIssue, type InputStep } from './inject';
import { ScriptHost, type ScriptBundle, type ScriptHostCallbacks } from './scripts';
import { createPhysicsSystem, initPhysics, type PhysicsSystem } from './physics';
import { SceneView } from './scene-view';
import type { AssetLibrary } from './assets';
import { attachWorldRuntime, type WorldRuntime } from './world/attach';
import { attach2D, type TwoDRuntime } from './two-d/attach';
import { preloadTilesets, tilesetNow } from './two-d/tilesets';
import { render2DSystem } from './two-d/play2d';

export interface PlayOptions {
  cloud?: import('@aige/core').CloudRuntimeConfig;
  container?: HTMLElement;
  canvas?: HTMLCanvasElement;
  seed?: number;
  timeScale?: number;
  maxFps?: number;
  gravity?: Vec3;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  assets?: AssetLibrary;
  /** 当前生效的脚本版本（没有脚本时为 null） */
  scripts?: ScriptBundle | null;
  /** settings/input.json */
  input?: InputConfig;
  /** 阴影贴图边长上限（软件渲染时按后端能力封顶）；不传时完全按档位 */
  shadowMapSizeCap?: number;
  /** 脚本报错、debug 日志（由 Core 映射成“文件:行”） */
  scriptEvents?: Pick<ScriptHostCallbacks, 'onError' | 'onLog' | 'onApplied'>;
}

const recordToData = (r: EntityRecord) => ({ id: r.id, name: r.name, parent: r.parent, tags: [...r.tags], components: Object.fromEntries(r.components) });

export class PlaySession {
  readonly view: SceneView;
  world: World | null = null;
  /** 物理系统（查询和角色控制器由 play-runtime 注入到 services.physics） */
  physics: PhysicsSystem | null = null;
  timeScale: number;
  scripts: ScriptHost | null = null;
  /** 最近一次加载（含热重载）的脚本 bundle；运行中切换场景时新会话用它 */
  latestBundle: ScriptBundle | null = null;
  readonly debugDraw = new DebugDraw();
  /** 无头推进（run_input realtime=false）期间暂停实时循环 */
  paused = false;
  driver: InputDriver | null = null;
  private pendingBundle: ScriptBundle | null = null;
  private startedAt = 0;
  /** 大场景：地形碰撞、导航、区域检测 */
  worldRuntime: WorldRuntime | null = null;
  /** 2D 运行时（场景里有 2D 组件时）：Rapier 2D、帧动画、Tilemap、2D 相机 */
  twoD: TwoDRuntime | null = null;

  private readonly cuts:ReturnType<typeof cameraCuts>;

  private readonly sections:ReturnType<typeof sequenceClips>;
  private readonly player=new SequencePlayer();
  audio?:AudioEngine;
  syncSections(paused=false){
    if(this.sections.length)this.player.update(this.view,this.sections,this.world?.time.elapsed??0,paused?undefined:this.audio,this.timeScale);
  }
  cutCamera(){
    return sequenceCamera(this.view,this.cuts,this.world?.time.elapsed??0);
  }

  private constructor(readonly doc: SceneDoc, readonly opts: PlayOptions) {
    this.cuts=cameraCuts(doc.settings.cameraCuts);
    this.sections=sequenceClips(doc.settings.sequenceClips);
    this.view = new SceneView({ editor: false, assets: opts.assets, onError: (m) => opts.log?.('error', m), shadowMapSize: opts.shadowMapSizeCap });
    this.timeScale = opts.timeScale ?? 1;
  }

  private browserHost() {
    const { container, canvas } = this.opts;
    if (!container || !canvas || typeof window === 'undefined') return undefined;
    return { window, canvas, container, cloud: this.opts.cloud, three: THREE, scene: this.view.scene,
      camera: () => this.cutCamera() ?? this.view.mainCamera(), object: (id: string) => this.view.nodes.get(id)?.node };
  }

  static async start(doc: SceneDoc, opts: PlayOptions = {}): Promise<PlaySession> {
    const s = new PlaySession(JSON.parse(JSON.stringify(doc)) as SceneDoc, opts);
    s.view.load(s.doc);
    await s.view.ready(); // 模型加载完才能按包围盒生成碰撞体
    const R = await initPhysics();
    const world = World.fromScene(s.doc, opts.seed ?? 1);
    if (opts.maxFps !== undefined) world.maxFps = opts.maxFps;
    if (opts.input) world.input.setConfig(opts.input);
    s.physics = createPhysicsSystem(R, { gravity: opts.gravity, onWarn: (m) => opts.log?.('warn', m), boundsOf: (id) => s.view.boundsOf(id) });
    world.addSystem(s.physics);
    s.worldRuntime = await attachWorldRuntime(s.view, world, R, s.physics.rapier, opts.log);
    await preloadTilesets(opts.assets, s.doc);
    s.twoD = await attach2D(world, { doc: s.doc, tilesets: (g) => tilesetNow(opts.assets, g), gravity: opts.gravity ? -opts.gravity[1] : undefined, log: opts.log });
    // 运行中 spawn / destroy：画面在本帧 render-sync 出现 / 消失；spawn 出来的实体本步不生成刚体（只给警告）
    const tracks = new WeakMap<object, {raw: string; motion: Motion | null; start: number}>();
    // Authored tracks share the cut/media clock. Spawned and replaced tracks start when attached.
    for(const record of world.entities.values()){
      const data=record.components.get('KeyframeMotion') as {clip:string}|undefined;
      if(data?.clip)tracks.set(data,{raw:data.clip,motion:decodeMotion(data.clip),start:0});
    }
    const spawned: EntityRecord[] = [];
    world.onSpawn.push((r) => spawned.push(r));
    world.onRemove.push((r) => s.view.remove(r.id));
    s.view.scene.add(s.debugDraw.group);
    world.addSystem(defineSystem({
      name: 'aige.render-sync',
      phase: 'render-sync',
      query: ['Transform'],
      update: ({ entities }) => {
        for (const r of spawned.splice(0)) {
          if (world.entities.get(r.id) !== r) continue;
          s.view.upsert(recordToData(r) as never);
          if (r.components.has('RigidBody')) opts.log?.('warn', '运行中 spawn 的实体 ' + r.name + ' 带 RigidBody：本版本不会为它生成刚体');
        }
        for (const e of entities) {
          const base = e.get<Parameters<typeof motionPose>[0]>('Transform');
          const data = world.entities.get(e.id)?.components.get('KeyframeMotion') as {clip: string} | undefined;
          if (!data?.clip) { s.view.setTransform(e.id, base); continue; }
          let track = tracks.get(data);
          if (!track || track.raw !== data.clip) {
            track = {raw: data.clip, motion: decodeMotion(data.clip), start: world.time.elapsed};
            tracks.set(data, track);
          }
          const m = track.motion;
          const t=m?motionTime(m,world.time.elapsed-track.start):0;
          s.view.setTransform(e.id,m?motionPose(base,sampleMotion(m,t)):base);
          if(m?.properties)s.view.applyProperties(e.id,sampleProperties(m,t));
        }
        s.debugDraw.prune(world.time.elapsed);
      },
    }));
    if (s.twoD) world.addSystem(render2DSystem(s.view, s.twoD));
    s.world = world;
    if (opts.scripts) {
      s.scripts = new ScriptHost(world, {
        web: s.browserHost(),
        onError: (e) => opts.scriptEvents?.onError(e),
        onLog: (e) => opts.scriptEvents?.onLog(e),
        onApplied: (id) => opts.scriptEvents?.onApplied?.(id),
        onInfo: (level, msg) => opts.log?.(level, msg),
        onDraw: (shape) => s.debugDraw.add(shape, world.time.elapsed, world.fixedDt),
      });
      s.scripts.load(opts.scripts);
      s.latestBundle = opts.scripts;
    }
    s.startedAt = performance.now();
    opts.log?.('info', '运行开始：' + world.entities.size + ' 个实体');
    return s;
  }

  /** 新的脚本版本：在下一次 frame() 之前应用（不会在一个固定步中间替换） */
  reloadScripts(b: ScriptBundle): void {
    if (!this.world) return;
    this.latestBundle = b;
    if (this.paused) { this.pendingBundle = b; return; }
    this.applyReload(b);
  }

  private applyReload(b: ScriptBundle): void {
    if (!this.world) return;
    if (!this.scripts) {
      this.scripts = new ScriptHost(this.world, {
        web: this.browserHost(),
        onError: (e) => this.opts.scriptEvents?.onError(e),
        onLog: (e) => this.opts.scriptEvents?.onLog(e),
        onApplied: (id) => this.opts.scriptEvents?.onApplied?.(id),
        onInfo: (level, msg) => this.opts.log?.(level, msg),
        onDraw: (shape) => this.debugDraw.add(shape, this.world!.time.elapsed, this.world!.fixedDt),
      });
      this.scripts.load(b);
      this.opts.scriptEvents?.onApplied?.(b.id);
      this.opts.log?.('info', '脚本已热重载：build ' + b.id + '，' + this.scripts.systemNames().length + ' 个系统');
      return;
    }
    this.scripts.reload(b);
  }

  setInputConfig(c: InputConfig): void { this.world?.input.setConfig(c); }

  /** run_input：校验后开始注入；返回问题列表（非空表示没有开始） */
  startInput(steps: InputStep[]): { issues: InputIssue[]; driver: InputDriver | null } {
    if (!this.world) return { issues: [{ path: 'run', reason: '没有在运行' }], driver: null };
    const issues = validateSteps(this.world, steps);
    if (issues.length) return { issues, driver: null };
    this.driver?.abort();
    this.driver = new InputDriver(this.world, steps);
    return { issues: [], driver: this.driver };
  }

  /** 不等真实时间，连续执行固定步直到注入序列结束（每 600 步让出一次主线程） */
  async runHeadless(driver: InputDriver, maxFrames = 120 * 60 + 10): Promise<void> {
    if (!this.world) return;
    this.paused = true;
    try {
      let n = 0;
      while (this.world && n < maxFrames) {
        driver.settle();
        if (driver.completed) break;
        this.world.stepFixed(1);
        n++;
        if (n % 600 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      this.world?.renderSync();
    } finally {
      this.paused = false;
      if (this.pendingBundle) { const b = this.pendingBundle; this.pendingBundle = null; this.applyReload(b); }
    }
  }

  evaluate(expr: string): EvalResult {
    if (!this.world) throw new Error('没有在运行');
    return evaluateExpr(this.world, expr);
  }

  frame(dt: number): void {
    if (!this.world || this.paused) return;
    if (this.pendingBundle) { const b = this.pendingBundle; this.pendingBundle = null; this.applyReload(b); }
    try {
      this.world.frame(dt * this.timeScale);
      this.syncSections();
    } catch (e) {
      this.opts.log?.('error', '运行时错误：' + ((e as Error).stack ?? String(e)));
      throw e;
    }
  }

  camera(fallback: THREE.Camera): THREE.Camera {
    return this.cutCamera() ?? this.view.mainCamera() ?? fallback;
  }

  /** 运行时阴影跟随游戏相机：焦点取相机视线和地面（y=0）的交点，没有交点时取前方 15 米 */
  fitShadows(camera: THREE.Camera, maxHalf = 80): void {
    camera.updateWorldMatrix(true, false); // 主相机挂在实体节点下，要把父链一起更新，否则世界矩阵是上一帧的
    const pos = camera.getWorldPosition(new THREE.Vector3());
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    const t = fwd.y < -0.05 ? -pos.y / fwd.y : 15;
    this.view.fitShadows(camera, pos.addScaledVector(fwd, Math.min(t, 80)), maxHalf);
  }

  /** 运行状态快照：给 run_observe 的 state 用 */
  snapshot(q: { ids?: string[]; names?: string[]; components?: string[] } = {}): { time: number; frame: number; entities: Record<string, unknown>[]; watches: Record<string, unknown> } {
    const w = this.world;
    if (!w) return { time: 0, frame: 0, entities: [], watches: {} };
    const comps = q.components ?? ['Transform'];
    const out: Record<string, unknown>[] = [];
    for (const r of w.entities.values()) {
      if (r.alive === false) continue;
      if (q.ids && !q.ids.includes(r.id)) continue;
      if (q.names && !q.names.includes(r.name)) continue;
      const c: Record<string, unknown> = {};
      for (const k of comps) if (r.components.has(k)) c[k] = r.components.get(k);
      out.push({ id: r.id, name: r.name, components: c });
    }
    return { time: w.time.elapsed, frame: w.time.fixedFrame, entities: out.slice(0, 500), watches: { ...w.watches } };
  }

  stop(): void {
    this.player.dispose();
    this.driver?.abort();
    this.driver = null;
    this.worldRuntime?.dispose();
    this.worldRuntime = null;
    this.twoD?.dispose();
    this.twoD = null;
    this.world?.dispose();
    this.scripts?.dispose();
    this.scripts = null;
    this.debugDraw.dispose();
    this.world = null;
    this.view.dispose();
    this.opts.log?.('info', '运行停止，用时 ' + ((performance.now() - this.startedAt) / 1000).toFixed(1) + ' 秒');
  }
}
