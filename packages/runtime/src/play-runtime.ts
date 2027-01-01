// 运行时外壳：在 PlaySession 外面挂上渲染管线、性能档位、合批/LOD、相机跟随、动画、音频、游戏 UI、存档、
// 场景切换、Play 调试（暂停、单步、倍速、碰撞体可视化）和性能采集，并把服务注入 services（脚本通过 @aige/sdk 调用）。
// PlaySession 只负责 World + 物理 + 渲染同步（脚本车道维护）；这里不改它的逻辑，只往 world 里加系统。
import * as THREE from 'three/webgpu';
import { sequenceClips, defineSystem, provideServices, type EntityData, type UiDoc, type PerfApi, type SceneApi, type SceneDoc, type Tier, type Vec3, type World } from '@aige/core';
import { PlaySession, type PlayOptions } from './play';
import { initPhysics } from './physics';
import { RenderStack } from './post';
import { ShadowController } from './shadows';
import { Batcher } from './batching';
import { createCameraRig } from './camera-rig';
import { createAnimationModule } from './animation';
import { AudioEngine } from './audio';
import type { DamageHit } from './damage-numbers';
import { GameUI, hudBarSystem } from './game-ui';
export { EDITOR_UI_SAFE_TOP } from './game-ui';
import { IndexedDbSave } from './save';
import { PhysicsDebugDraw } from './physics-debug';
import { FrameProfiler, type PerfReport } from './profiler';
import { FramePacer } from './frame-pacer';
import { detectTier, loadStoredTier, PerfGovernor, saveStoredTier, TIER_SETTINGS, TIERS, type StoredTier, type TierSettings } from './perf';
import type { RendererInfo } from './renderer';
import { fitOrthoCamera } from './two-d/view2d';
import { TouchControls } from './touch-controls';
import { bindPointerLock } from './pointer-lock';

export interface PlayRuntimeOptions extends PlayOptions {
  renderer: RendererInfo;
  /** 游戏 UI 覆盖层的父元素（视口容器） */
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  /** 资产 GUID → URL（音频、UI 图标） */
  assetUrl: (guid: string) => string | null;
  /** 项目名：存档和档位按项目区分 */
  project: string;
  scene: string;
  /** 场景切换时读取场景数据 */
  loadScene?: (scene: string) => Promise<SceneDoc>;
  /** 强制档位（测试、perf_profile 用）；不传时用保存的档位或自动检测 */
  forceTier?: Tier;
  /** 档位变化、场景切换通知（编辑器显示提示） */
  onTierChange?: (tier: Tier, reason: string) => void;
  onSceneLoaded?: (scene: string) => void;
  /** 启动后停在第 0 个固定步（run_start paused=true）；run_control(pause=false) 或单步继续 */
  paused?: boolean;
  /** 游戏 UI 的顶部安全区（像素）：编辑器视口里留给运行工具栏，UI 层整体从这里往下排 */
  uiSafeTop?: number;
  /** 界面文件（ui/*.ui.json）；运行中用 setUiDocs 热重载 */
  uiDocs?: UiDoc[];
  /** 模拟的设备像素比（编辑器设备预览）；不传用 window.devicePixelRatio。最终像素比 = min(DPR, 档位上限) × 动态分辨率 */
  devicePixelRatio?: () => number;
  /** 绘制像素预算（软件渲染的低画质编辑，docs/05 第 3.0 节）；像素比再按 √(预算 / 画布面积) 封顶 */
  pixelBudget?: () => number | null;
  /** 一开始就显示触屏控件（编辑器“模拟触屏”、播放器 ?touch=1） */
  simulateTouch?: boolean;
}

interface AudioSrcData { clip: string | null; bus: 'sfx' | 'music' | 'ui'; volume: number; pitch: number; loop: boolean; autoplay: boolean; spatial: boolean; refDistance: number; maxDistance: number }
interface HighlightData { enabled: boolean; color: string; thickness: number; pulse: number }
interface PortalData { targetScene: string; spawn: string; radius: number; triggerTag: string }
interface Tr { pos: Vec3; rot: Vec3; scale: Vec3 }

export interface TierInfo { tier: Tier; auto: Tier; override: boolean; reasons: string[]; benchMs?: number; detecting: boolean }

export class PlayRuntime {
  session!: PlaySession;
  scene: string;
  paused = false;
  private stepQueue = 0;
  readonly profiler: FrameProfiler;
  readonly governor: PerfGovernor;
  readonly audio: AudioEngine;
  readonly ui: GameUI;
  /** 触屏控件（虚拟摇杆、按钮，settings/input.json 的 touch） */
  readonly touch: TouchControls;
  readonly save: IndexedDbSave;
  settings: TierSettings;
  tierInfo: TierInfo;
  stack!: RenderStack;
  shadows!: ShadowController;
  batcher!: Batcher;
  debug!: PhysicsDebugDraw;
  private rig!: ReturnType<typeof createCameraRig>;
  private anim!: ReturnType<typeof createAnimationModule>;
  private hud!: ReturnType<typeof hudBarSystem>;
  private restoreServices: (() => void) | null = null;
  private releasePointerLock: (() => void) | null = null;
  private tierListeners = new Set<(t: Tier, r: string) => void>();
  private sceneListeners = new Set<(s: string) => void>();
  private sounds = new Map<string, { stop(): void }>();
  private insidePortal = new Set<string>();
  private switching: Promise<void> | null = null;
  private basePixelRatio: number;
  private bench: { until: number; samples: number[] } | null = null;
  private lastNow = 0;
  private readonly pacer = new FramePacer();
  private lastDraw: number | undefined;
  private sampledLimit = -1;
  private R: Awaited<ReturnType<typeof initPhysics>> | null = null;
  readonly downgrades: PerfReport['downgrades'] = [];
  hasHighlight = false;

  private constructor(readonly o: PlayRuntimeOptions) {
    this.scene = o.scene;
    this.basePixelRatio = o.renderer.renderer.getPixelRatio();
    this.profiler = new FrameProfiler(o.renderer.renderer);
    const positionOf = (e: string) => this.positionOf(e);
    this.audio = new AudioEngine({ urlOf: o.assetUrl, positionOf, log: (l, m) => o.log?.(l, m) });
    this.ui = new GameUI(o.container, {
      positionOf, urlOf: o.assetUrl, safeTop: o.uiSafeTop, log: (l, m) => o.log?.(l, m),
      component: (kind, target, comp) => this.componentOf(kind, target, comp),
      emit: (type, data) => { const w = this.world; if (w) w.events.emit(type, data, w.time.fixedFrame); },
    });
    if (o.uiDocs) this.ui.setScreens(o.uiDocs);
    this.touch = new TouchControls(this.ui.root, { input: () => this.world?.input ?? null, safe: () => this.ui.safeInsets() });
    this.touch.simulate = !!o.simulateTouch;
    this.paused = !!o.paused;
    this.save = new IndexedDbSave(o.project);
    // 档位：强制 > 玩家设置 > 保存的自动结果 > 现场检测（再跑 1.5 秒基准）
    const dev = { backend: o.renderer.backend, gpu: o.renderer.gpu, memoryGB: (navigator as { deviceMemory?: number }).deviceMemory, touch: (navigator.maxTouchPoints ?? 0) > 0 && matchMedia?.('(pointer: coarse)').matches };
    const stored = loadStoredTier();
    const sameDevice = stored && stored.gpu === dev.gpu && stored.backend === dev.backend;
    if (o.forceTier) this.tierInfo = { tier: o.forceTier, auto: (sameDevice && stored!.auto) || detectTier(dev).tier, override: true, reasons: ['强制档位 ' + o.forceTier], detecting: false };
    else if (sameDevice) this.tierInfo = { tier: stored!.tier, auto: stored!.auto, override: !!stored!.override, reasons: stored!.reasons, detecting: false };
    else {
      const d = detectTier(dev);
      this.tierInfo = { tier: d.tier, auto: d.tier, override: false, reasons: d.reasons, detecting: true };
      this.bench = { until: 1500, samples: [] };
    }
    this.settings = TIER_SETTINGS[this.tierInfo.tier];
    this.governor = new PerfGovernor(this.settings, {
      onScale: (s) => this.applyPixelRatio(s),
      onDowngrade: (from, to, reason) => {
        this.downgrades.push({ from, to, reason, at: performance.now() });
        this.applyTier(to, '自动降档：' + reason, false);
        this.ui.toast('画面已自动降到 ' + to + '（' + reason + '）', 4);
      },
    }, !o.forceTier);
  }

  static async start(doc: SceneDoc, o: PlayRuntimeOptions): Promise<PlayRuntime> {
    const r = new PlayRuntime(o);
    r.R = await initPhysics();
    await r.attach(doc);
    r.applyTier(r.tierInfo.tier, r.tierInfo.reasons.join('；'), false, true);
    return r;
  }

  get world(): World | null { return this.session?.world ?? null; }
  get maxFps(): number { return this.world?.maxFps ?? this.o.maxFps ?? 60; }
  set maxFps(n: number) { if (this.world) this.world.maxFps = n; }
  get timeScale(): number { return this.session?.timeScale ?? 1; }
  set timeScale(v: number) { if (this.session) this.session.timeScale = Math.max(0, Math.min(10, v)); }

  private resolve(idOrName: string): string | null {
    const w = this.world;
    if (!w) return null;
    if (w.entities.has(idOrName)) return idOrName;
    for (const r of w.entities.values()) if (r.name === idOrName) return r.id;
    return null;
  }

  private bindCache = new Map<string, string>();
  /** 界面绑定 entity:<名称或 id> / tag:<标签> 读组件数据（名称 → id 有缓存，实体没了或改名就重新找） */
  componentOf(kind: 'entity' | 'tag', target: string, comp: string): unknown {
    const w = this.world;
    if (!w) return undefined;
    const key = kind + ':' + target;
    let id = this.bindCache.get(key);
    let rec = id ? w.entities.get(id) : undefined;
    if (rec && (kind === 'entity' ? rec.id !== target && rec.name !== target : !rec.tags.includes(target))) rec = undefined;
    if (!rec) {
      rec = kind === 'entity' ? (w.entities.get(target) ?? [...w.entities.values()].find((r) => r.name === target)) : [...w.entities.values()].find((r) => r.tags.includes(target));
      if (rec) this.bindCache.set(key, rec.id); else this.bindCache.delete(key);
    }
    return rec?.components.get(comp);
  }

  /** 界面文件热重载（保留变量和显示状态） */
  setUiDocs(docs: UiDoc[]): void { this.ui.setScreens(docs); }

  positionOf(e: string): Vec3 | null {
    const id = this.resolve(e);
    const n = id ? this.session.view.nodes.get(id)?.node : undefined;
    if (!n) return null;
    n.updateWorldMatrix(true, false);
    const p = n.getWorldPosition(new THREE.Vector3());
    return [p.x, p.y, p.z];
  }

  /** 创建 PlaySession 并挂上所有运行时系统 */
  private async attach(doc: SceneDoc, maxFps = this.o.maxFps): Promise<void> {
    const o = this.o;
    const prevTimeScale = this.session?.timeScale ?? o.timeScale ?? 1;
    // 运行中切换场景：沿用热重载后的脚本版本
    this.session = await PlaySession.start(doc, { ...o, maxFps, timeScale: prevTimeScale, scripts: this.session?.latestBundle ?? o.scripts });
    this.session.audio=this.audio;
    const s = this.session;
    const world = s.world!;
    this.stack = new RenderStack(o.renderer.renderer, s.view.scene, s.view.volumes);
    this.shadows = new ShadowController(s.view.scene, s.view.root);
    this.batcher = new Batcher(s.view.root, s.view.scene);
    this.batcher.build(world, s.view.nodes);
    this.batcher.applyLods(s.view.nodes, this.settings.lodBias);
    this.debug ??= new PhysicsDebugDraw(s.view.scene);
    if (this.debug.lines.parent !== s.view.scene) s.view.scene.add(this.debug.lines);
    this.rig = createCameraRig({ view: s.view, dom: o.canvas, physics: () => s.physics?.api ?? null, batcher: this.batcher });
    this.releasePointerLock = bindPointerLock(o.canvas, world.input, () => !this.paused && !s.paused);
    this.anim = createAnimationModule(s.view, (l, m) => o.log?.(l, m));
    this.hud = hudBarSystem(this.ui);
    world.addSystem(this.rig.system);
    world.addSystem(this.anim.logic);
    world.addSystem(this.anim.sync);
    world.addSystem(this.hud);
    const damage = this.ui.damage;
    damage.clear();
    world.addSystem(defineSystem({
      name: 'aige.damage-numbers',
      phase: 'post-logic',
      update({ world, dt }) {
        damage.advance(dt);
        for (const type of ['combat.hit', 'ui.damage']) {
          for (const hit of world.events.read('aige.damage-numbers', type, world.time.fixedFrame)) {
            damage.push(hit as DamageHit);
          }
        }
      },
      dispose() { damage.clear(); },
    }));
    world.addSystem(this.audioSystem());
    world.addSystem(this.portalSystem());
    this.hasHighlight = [...world.entities.values()].some((r) => r.components.has('Highlight'));
    this.provide();
  }

  private provide(): void {
    this.restoreServices?.();
    const s = this.session;
    const sceneApi: SceneApi = {
      current: () => this.scene,
      load: (scene, opt) => this.switchScene(scene, opt?.spawn, opt?.keep),
      teleport: (e, to) => this.teleport(e, to),
      onLoaded: (cb) => { this.sceneListeners.add(cb); return () => this.sceneListeners.delete(cb); },
      chunkLoaded: (p) => this.session?.view.world?.loadedAt(p[0], p[2]) ?? true,
    };
    const perf: PerfApi = {
      tier: () => this.settings.tier,
      setTier: (t) => this.setTier(t),
      onTierChange: (cb) => { this.tierListeners.add(cb); return () => this.tierListeners.delete(cb); },
      settings: () => ({ ...this.settings }),
    };
    this.restoreServices = provideServices({
      audio: this.audio, ui: this.ui, save: this.save, scene: sceneApi, perf,
      animation: this.anim.api, camera: this.rig.api,
      ...(s.physics ? { physics: s.physics.api } : {}),
    });
  }

  private audioSystem() {
    const sounds = this.sounds;
    const started = new Set<string>();
    const sequenced=new Set(sequenceClips(this.session.doc.settings.sequenceClips).flatMap(c=>c.kind==='audio' && c.entity?[c.entity]:[]));
    return defineSystem({
      name: 'aige.audio-source',
      phase: 'render-sync',
      query: ['AudioSource'],
      update: ({ entities }) => {
        const seen = new Set<string>();
        for (const e of entities) {
          const a = e.get<AudioSrcData>('AudioSource');
          seen.add(e.id);
          if (sequenced.has(e.id) || started.has(e.id) || !a.autoplay || !a.clip) continue;
          started.add(e.id);
          sounds.set(e.id, this.audio.play(a.clip, { bus: a.bus, volume: a.volume, pitch: a.pitch, loop: a.loop, at: a.spatial ? e.id : undefined, refDistance: a.refDistance, maxDistance: a.maxDistance }));
        }
        for (const id of [...sounds.keys()]) if (!seen.has(id)) { sounds.get(id)!.stop(); sounds.delete(id); started.delete(id); }
      },
      dispose: () => { for (const h of sounds.values()) h.stop(); sounds.clear(); started.clear(); },
    });
  }

  private portalSystem() {
    return defineSystem({
      name: 'aige.portal',
      phase: 'post-logic',
      query: ['Portal', 'Transform'],
      update: ({ world, entities }) => {
        if (this.switching) return;
        for (const p of entities) {
          const cfg = p.get<PortalData>('Portal');
          const pp = p.get<Tr>('Transform').pos;
          for (const r of world.entities.values()) {
            if (!r.tags.includes(cfg.triggerTag)) continue;
            const tp = (r.components.get('Transform') as Tr | undefined)?.pos;
            if (!tp) continue;
            const key = p.id + '>' + r.id;
            const inside = Math.hypot(tp[0] - pp[0], tp[2] - pp[2]) <= cfg.radius && Math.abs(tp[1] - pp[1]) < 3;
            if (!inside) { this.insidePortal.delete(key); continue; }
            if (this.insidePortal.has(key)) continue;
            this.insidePortal.add(key);
            if (cfg.targetScene) { void this.switchScene(cfg.targetScene, cfg.spawn, [r.id]); return; }
            if (!this.teleport(r.id, cfg.spawn)) this.o.log?.('warn', '传送点 ' + p.name + '：找不到出生点 ' + cfg.spawn);
          }
        }
      },
    });
  }

  /** 传送：目标是出生点名称或坐标 */
  teleport(entity: string, to: string | Vec3): boolean {
    const id = this.resolve(entity);
    const w = this.world;
    if (!id || !w) return false;
    let pos: Vec3 | null = null, rotY: number | null = null;
    if (typeof to === 'string') {
      for (const r of w.entities.values()) {
        const sp = r.components.get('SpawnPoint') as { name: string } | undefined;
        if (sp?.name === to) { const t = r.components.get('Transform') as unknown as Tr; pos = [...t.pos] as Vec3; rotY = t.rot[1]; break; }
      }
    } else pos = [to[0], to[1], to[2]];
    if (!pos) return false;
    if (this.session.physics) this.session.physics.api.setPosition(id, pos);
    const tr = w.entities.get(id)!.components.get('Transform') as unknown as Tr | undefined;
    if (tr) { tr.pos = pos; if (rotY !== null) tr.rot = [tr.rot[0], rotY, tr.rot[2]]; }
    // 跟随的相机立即跳过去，不做平滑
    return true;
  }

  /** 切换场景：重建 PlaySession（音频、UI、存档、档位保留）；keep 里的实体带到新场景；带 player 标签的实体放到出生点 */
  switchScene(scene: string, spawn?: string, keep: string[] = []): Promise<void> {
    if (this.switching) return this.switching;
    const load = this.o.loadScene;
    if (!load) return Promise.reject(new Error('当前运行环境不支持切换场景'));
    this.switching = (async () => {
      const doc = JSON.parse(JSON.stringify(await load(scene))) as SceneDoc;
      const w = this.world;
      for (const k of keep) {
        const id = this.resolve(k);
        const r = id ? w?.entities.get(id) : undefined;
        if (!r || doc.entities.some((e) => e.id === r.id)) continue;
        doc.entities.push({ id: r.id, name: r.name, parent: null, tags: [...r.tags], components: Object.fromEntries([...r.components].map(([c, v]) => [c, JSON.parse(JSON.stringify(v))])) } as EntityData);
      }
      const maxFps = this.maxFps;
      this.detach();
      this.scene = scene;
      this.insidePortal.clear();
      await this.attach(doc, maxFps);
      if (spawn) for (const r of this.world!.entities.values()) if (r.tags.includes('player') || keep.includes(r.id)) this.teleport(r.id, spawn);
      this.stack.configure(this.activeCamera(new THREE.PerspectiveCamera()), this.features());
      this.o.log?.('info', '切换场景：' + scene + (spawn ? '（出生点 ' + spawn + '）' : ''));
      for (const cb of this.sceneListeners) { try { cb(scene); } catch (e) { this.o.log?.('error', '场景切换回调出错：' + ((e as Error).stack ?? e)); } }
      this.o.onSceneLoaded?.(scene);
    })().finally(() => { this.switching = null; });
    return this.switching;
  }

  // ---------------- 档位 ----------------
  private features() {
    const s = this.settings;
    // 2D 场景不用 GTAO（阴影在 render 里跳过）
    const twoD = !!this.session?.twoD;
    // 档位 taa 已由 post.ts 的 TRAANode 打通，不再降级成 smaa
    return { ao: twoD ? 'off' as const : s.ao, bloom: s.bloom, aa: s.aa, outline: this.hasHighlight, contact: !twoD && s.shadow.contact };
  }

  private applyPixelRatio(scale: number): void {
    const cap = this.settings.dprCap ?? 2;
    const dpr = this.o.devicePixelRatio?.() ?? (globalThis.devicePixelRatio || 1);
    let pr = Math.min(dpr, cap) * scale;
    const budget = this.o.pixelBudget?.();
    if (budget) { const c = this.o.canvas; const area = Math.max(1, c.clientWidth * c.clientHeight); pr = Math.min(pr, Math.max(0.35, Math.sqrt(budget / area))); }
    this.o.renderer.renderer.setPixelRatio(pr);
  }

  /** 设备预览换了设备（DPR、画布大小变了）：重新算像素比 */
  refreshPixelRatio(): void { this.applyPixelRatio(this.governor.scale); }

  private applyTier(t: Tier, reason: string, persist: boolean, initial = false): void {
    const base = TIER_SETTINGS[t];
    const cap = this.o.shadowMapSizeCap;
    // 软件渲染：档位里的 2048 / 4096 阴影贴图是给显卡定的，CPU 渲染按后端能力封顶（不改 TIER_SETTINGS）
    this.settings = cap ? { ...base, shadow: { ...base.shadow, mapSize: Math.min(base.shadow.mapSize, cap) } } : base;
    this.tierInfo.tier = t;
    if (this.governor.settings.tier !== t) this.governor.setTier(this.settings);
    this.applyPixelRatio(this.governor.scale);
    this.batcher?.setLodBias(this.settings.lodBias);
    if (persist) this.persistTier();
    if (!initial) {
      for (const cb of this.tierListeners) { try { cb(t, reason); } catch { /* 忽略脚本回调错误 */ } }
      this.o.onTierChange?.(t, reason);
      this.o.log?.('info', '性能档位：' + t + '（' + reason + '）');
    }
  }

  private persistTier(): void {
    const i = this.tierInfo;
    const s: StoredTier = { tier: i.tier, auto: i.auto, gpu: this.o.renderer.gpu, backend: this.o.renderer.backend, reasons: i.reasons, at: new Date().toISOString(), override: i.override };
    saveStoredTier(s);
  }

  /** 玩家或脚本设置档位；'auto' 恢复自动检测结果 */
  setTier(t: Tier | 'auto'): void {
    if (t === 'auto') {
      this.tierInfo.override = false;
      if (!this.governor.autoDowngrade) {
        this.governor.autoDowngrade = true;
        this.governor.setTier(this.settings); // 清掉指定档位期间的低帧计时。
      }
      this.applyTier(this.tierInfo.auto, '恢复自动档位', true);
      return;
    }
    if (!TIERS.includes(t)) throw new Error('档位必须是 T0～T3 或 auto');
    this.tierInfo.override = true;
    this.applyTier(t, '手动设置', true);
  }

  // ---------------- 帧循环 ----------------
  pause(on = true): void {
    this.paused = on;
    if (on) this.world?.input.setPointerLock(false);
  }
  /** 暂停状态下单步推进 n 个固定步（1/60 秒） */
  step(n = 1): void { this.pause(); this.stepQueue += Math.max(1, Math.floor(n)); }

  /** 每次 rAF 都推进逻辑和输入，仅当返回 true 时提交画面。 */
  frame(dt: number, now = performance.now()): boolean {
    const w = this.world;
    if (!w || this.switching) return false;
    const realMs = this.lastNow ? now - this.lastNow : dt * 1000;
    this.lastNow = now;
    if (this.sampledLimit !== w.maxFps) {
      this.profiler.reset();
      this.lastDraw = undefined;
      this.sampledLimit = w.maxFps;
    }
    const draw = this.pacer.due(now, w.maxFps) || this.stepQueue > 0;
    if (draw) {
      this.profiler.begin(this.lastDraw === undefined ? 0 : now - this.lastDraw, w.maxFps);
      this.lastDraw = now;
    }
    const t0 = performance.now();
    if (!this.paused) {
      this.session.frame(dt);
      this.governor.tick(realMs);
      if (this.bench) this.runBench(realMs);
    } else if (this.stepQueue > 0) {
      this.stepQueue--;
      w.frame(w.fixedDt);
    } else w.frame(0);
    if(this.paused)this.session.syncSections(true);
    this.profiler.logicTime(performance.now() - t0);
    return draw;
  }

  private runBench(ms: number): void {
    const b = this.bench!;
    b.samples.push(ms);
    b.until -= ms;
    if (b.until > 0) return;
    this.bench = null;
    const s = [...b.samples].sort((x, y) => x - y);
    const benchMs = s[Math.floor(s.length / 2)] ?? 16;
    const dev = { backend: this.o.renderer.backend, gpu: this.o.renderer.gpu, memoryGB: (navigator as { deviceMemory?: number }).deviceMemory, touch: (navigator.maxTouchPoints ?? 0) > 0 && matchMedia?.('(pointer: coarse)').matches, benchMs };
    const d = detectTier(dev);
    // 检测期间已经手动设置了档位（run_control / perf_profile / 设置菜单）：只记下自动检测结果，不覆盖手动档位
    const manual = this.tierInfo.override ? this.settings.tier : null;
    this.tierInfo = { tier: manual ?? d.tier, auto: d.tier, override: !!manual, reasons: d.reasons, benchMs: Math.round(benchMs * 100) / 100, detecting: false };
    this.persistTier();
    if (manual) this.o.log?.('info', '性能档位自动检测：' + d.tier + '（保持手动设置的 ' + manual + '）');
    else if (d.tier !== this.settings.tier) this.applyTier(d.tier, '首次运行自动检测：' + d.reasons.join('；'), false);
    else this.o.log?.('info', '性能档位自动检测：' + d.tier + '（' + d.reasons.join('；') + '）');
  }

  /** 渲染用的相机：带 CameraFollow 的主相机优先（场景里有多个主相机时，跟随相机才是游戏相机），否则第一个主相机 */
  activeCamera(fallback: THREE.Camera): THREE.Camera {
    const cut=this.session.cutCamera();
    if(cut)return cut;
    const w = this.world;
    if (w) for (const r of w.entities.values()) {
      if (!r.components.has('CameraFollow') || !(r.components.get('Camera') as { main?: boolean } | undefined)?.main) continue;
      const cam = this.session.view.nodes.get(r.id)?.node.children.find((c) => c.userData.attachment === 'camera');
      if (cam) return cam as THREE.Camera;
    }
    return this.session.camera(fallback);
  }

  /** 渲染一帧（视口和截图都调用它） */
  render(fallback: THREE.Camera): THREE.Camera {
    const s = this.session;
    const camera = this.activeCamera(fallback);
    const t0 = performance.now();
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const size = this.o.renderer.renderer.getSize(new THREE.Vector2());
      const aspect = size.x / Math.max(1, size.y);
      fitOrthoCamera(camera as THREE.OrthographicCamera, aspect);
      if (s.twoD) s.twoD.camera.aspect = aspect;
    }
    if (!s.twoD) this.shadows.update(camera, this.settings.shadow, (maxHalf) => s.fitShadows(camera, maxHalf));
    this.batcher.sync(s.world!);
    this.batcher.updateLods(camera);
    this.audio.update(camera);
    this.ui.update(camera, (id) => this.hud.offsets.get(id) ?? 0);
    this.touch.update();
    this.updateHighlights();
    this.debug.update(this.R, s.physics?.rapier() ?? null, (c) => s.physics?.ownerOf(c) ?? null, s.world);
    const features = this.features();
    // three 的 TRAANode 明确要求关闭 MSAA；T3 档位的 taa 生效时临时关，切档或退出运行后由编辑视口恢复 4×
    const rr = this.o.renderer.renderer as unknown as { _samples: number };
    const samples = features.aa === 'taa' ? 0 : 4;
    if (rr._samples !== samples) rr._samples = samples;
    this.stack.configure(camera, features);
    this.stack.render();
    this.profiler.renderTime(performance.now() - t0);
    return camera;
  }

  private updateHighlights(): void {
    const w = this.world;
    const list = this.stack.highlighted;
    list.length = 0;
    if (!w) return;
    let first: HighlightData | null = null;
    for (const r of w.entities.values()) {
      const h = r.components.get('Highlight') as HighlightData | undefined;
      if (!h?.enabled) continue;
      const n = this.session.view.nodes.get(r.id)?.node;
      if (!n) continue;
      list.push(n);
      first ??= h;
    }
    if (list.length && !this.hasHighlight) this.hasHighlight = true;
    if (first) { this.stack.highlightColor.value.set(first.color); this.stack.highlightThickness.value = first.thickness; this.stack.highlightPulse.value = first.pulse; }
  }

  // ---------------- 报告 ----------------
  report(): PerfReport {
    const f = this.profiler.summary();
    const b = this.settings.budget;
    const tex = (this.o.renderer.renderer.info.memory as { textures: number; geometries: number });
    const over: string[] = [];
    const last = this.profiler.last;
    if (last.drawCalls > b.drawCalls) over.push('Draw Call ' + last.drawCalls + ' > ' + b.drawCalls);
    if (last.triangles > b.triangles) over.push('三角形 ' + last.triangles + ' > ' + b.triangles);
    if (f.samples >= 60 && f.p99 > b.p99Ms) over.push('P99 帧时间 ' + f.p99 + 'ms > ' + b.p99Ms + 'ms');
    const size = this.o.renderer.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {
      tier: this.settings.tier, backend: this.o.renderer.backend, gpu: this.o.renderer.gpu,
      resolutionScale: this.governor.scale, pixelRatio: Math.round(this.o.renderer.renderer.getPixelRatio() * 1000) / 1000, size: [size.x, size.y],
      frameTime: f, logicMs: this.profiler.logicMs(), renderMs: this.profiler.renderMs(),
      drawCalls: last.drawCalls, triangles: last.triangles,
      textures: { count: tex.textures, estimatedMB: 0 }, geometries: tex.geometries,
      budget: b, over, paused: this.paused, timeScale: this.timeScale,
      instancing: { batches: this.batcher.batches.length, instances: this.batcher.instanceCount },
      shadows: { mode: this.shadows.mode, cascades: this.shadows.cascades },
      downgrades: this.downgrades,
    };
  }

  /** 完整采集：报告 + 按实体 / 材质归因（perf_profile 用） */
  profile(top = 10) {
    const s = this.session;
    const materialGuid = (m: THREE.Material) => { for (const [g, h] of this.o.assets?.materials ?? []) if (h.material === m) return g; return null; };
    const a = this.profiler.attribute(s.view.scene, { top, materialGuid, nameOf: (id) => this.world?.entities.get(id)?.name ?? id, shadowPasses: Math.max(1, this.shadows.cascades) });
    const rep = this.report();
    rep.textures.estimatedMB = a.textures.estimatedMB;
    if (a.textures.estimatedMB > rep.budget.textureMB) rep.over.push('贴图内存约 ' + a.textures.estimatedMB + 'MB > ' + rep.budget.textureMB + 'MB');
    return { ...rep, tierInfo: { ...this.tierInfo }, byEntity: a.byEntity, byMaterial: a.byMaterial, byTexture: a.byTexture };
  }

  /** 调试和测试用的状态快照 */
  debugState() {
    return {
      scene: this.scene, paused: this.paused, timeScale: this.timeScale, maxFps: this.maxFps, tier: this.settings.tier, tierInfo: { ...this.tierInfo },
      frame: this.world?.time.fixedFrame ?? 0,
      audio: { state: this.audio.state, voices: this.audio.activeVoices, ...this.audio.stats, buses: { master: this.audio.getBusVolume('master'), music: this.audio.getBusVolume('music'), sfx: this.audio.getBusVolume('sfx'), ui: this.audio.getBusVolume('ui') } },
      ui: this.ui.snapshot(),
      touch: this.touch.state(),
      animation: [...this.anim.rigs].map(([id, r]) => ({ id, state: r.graph.current.state, clips: [...r.clips.keys()], time: Math.round(r.graph.current.time * 1000) / 1000 })),
      debugDraw: { colliders: this.debug.colliders, triggers: this.debug.triggers, drawn: { ...this.debug.counts } },
      faded: this.rig.fader.fadedIds,
      camera: (() => { const c = this.activeCamera(new THREE.PerspectiveCamera()); c.updateWorldMatrix(true, false); return c.getWorldPosition(new THREE.Vector3()).toArray().map((x) => Math.round(x * 100) / 100); })(),
      highlights: this.stack.highlighted.length,
      post: { ...this.stack.features, pipeline: !!this.stack.pipeline },
    };
  }

  private detach(): void {
    this.releasePointerLock?.();
    this.releasePointerLock = null;
    this.restoreServices?.();
    this.restoreServices = null;
    this.rig?.dispose();
    this.anim?.dispose();
    this.shadows?.dispose();
    this.batcher?.dispose();
    this.stack?.dispose();
    this.debug?.lines.removeFromParent();
    this.session?.stop();
  }

  stop(): void {
    this.detach();
    this.touch.dispose();
    this.ui.dispose();
    this.audio.dispose();
    this.debug?.dispose();
    this.o.renderer.renderer.setPixelRatio(this.basePixelRatio);
    this.o.renderer.renderer.info.autoReset = true;
    this.tierListeners.clear();
    this.sceneListeners.clear();
  }
}
