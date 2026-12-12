// 运行时服务注册表：音频、游戏 UI、存档、物理查询、场景切换、动画、相机、性能档位（docs/04 第 9 节）。
// 接口定义在 core（不依赖 three / DOM），客户端运行时在 Play 开始时注入实现，停止时恢复。
// 没有注入时使用无头默认实现：音频和 UI 只记录调用，存档存内存，物理查询返回空结果——无头模拟也能跑同一份脚本。
import type { Vec3 } from './schema';
import type { AnimParamValue } from './anim-graph';

export type AudioBus = 'master' | 'music' | 'sfx' | 'ui';
export interface PlayAudioOptions {
  bus?: Exclude<AudioBus, 'master'>;
  volume?: number;
  pitch?: number;
  loop?: boolean;
  /** 3D 位置，或者跟随某个实体（实体 ID 或名称） */
  at?: Vec3 | string;
  refDistance?: number;
  maxDistance?: number;
}
export interface SoundHandle { readonly id: number; stop(): void; setVolume(v: number): void; readonly playing: boolean }
export interface AudioApi {
  /** 播放音频资产（GUID）；返回句柄 */
  play(clip: string, o?: PlayAudioOptions): SoundHandle;
  stopAll(bus?: AudioBus): void;
  setBusVolume(bus: AudioBus, volume: number): void;
  getBusVolume(bus: AudioBus): number;
  setMuted(muted: boolean): void;
}

export interface BarOptions { value: number; max: number; color?: string; label?: string; /** 屏幕位置：left/top 百分比；或者跟随实体 */ x?: number; y?: number; follow?: string; width?: number }
export interface ActionSlot { key?: string; label: string; icon?: string; /** 剩余冷却 0～1 */ cooldown?: number; disabled?: boolean; count?: number }
export interface CardOption { title: string; text?: string; icon?: string; tag?: string; color?: string }
export interface DialogOptions { title?: string; speaker?: string; text: string; portrait?: string; buttons?: string[] }
export interface TextOptions { x?: number; y?: number; size?: number; color?: string; align?: 'left' | 'center' | 'right'; follow?: string }
export interface UiApi {
  /** 屏幕或跟随实体的数值条（血条、进度条）；同一个 id 再次调用就是更新 */
  bar(id: string, o: BarOptions): void;
  /** 底部动作栏（快捷键、图标、冷却遮罩、数量）；点击或按下 key 时回调 */
  actionBar(id: string, slots: ActionSlot[], onUse?: (index: number) => void): void;
  /** 选择卡片（例如三选一）；返回被选中的序号 */
  cards(o: { title?: string; options: CardOption[] }): Promise<number>;
  /** 对话框；返回按下的按钮序号（没有 buttons 时点击继续，返回 0） */
  dialog(o: DialogOptions): Promise<number>;
  /** 屏幕文字或跟随实体的飘字 */
  text(id: string, text: string, o?: TextOptions): void;
  /** 短暂提示 */
  toast(text: string, seconds?: number): void;
  remove(id: string): void;
  clear(): void;
}

export interface SaveApi {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<string[]>;
}

export interface RayHit { entity: string | null; point: Vec3; normal: Vec3; distance: number }
export interface QueryFilter { /** 忽略这些实体 */ exclude?: string[]; /** 是否包含仅触发（sensor）碰撞体，默认 false */ sensors?: boolean }
export interface MoveResult { grounded: boolean; /** 实际移动量 */ moved: Vec3; /** 碰到的实体 */ hits: string[] }
export interface PhysicsApi {
  raycast(origin: Vec3, dir: Vec3, maxDistance?: number, filter?: QueryFilter): RayHit | null;
  overlapSphere(center: Vec3, radius: number, filter?: QueryFilter): string[];
  overlapBox(center: Vec3, halfExtents: Vec3, filter?: QueryFilter): string[];
  /** 角色控制器：按期望位移移动实体（需要 CharacterController + Collider），重力由控制器处理 */
  move(entity: string, delta: Vec3, dt?: number): MoveResult;
  /** 直接设置刚体位置（传送） */
  setPosition(entity: string, pos: Vec3): void;
  /** 角色控制器：把竖直速度设成 speed（米/秒，向上为正），之后的 move 按 CharacterController.gravity 减速——跳跃就是在落地时调用一次。返回是否找到角色控制器 */
  jump(entity: string, speed: number): boolean;
}

export interface SceneApi {
  current(): string;
  /** 切换场景，可以指定目标场景里的出生点 */
  load(scene: string, o?: { spawn?: string; keep?: string[] }): Promise<void>;
  /** 把实体传送到出生点（名称）或坐标 */
  teleport(entity: string, to: string | Vec3): boolean;
  /** 场景切换完成后回调 */
  onLoaded(cb: (scene: string) => void): () => void;
  /** 大场景里 pos 所在的区块是否已经流式加载（普通场景、无头模拟、区块范围外都返回 true）；玩法用它把刷怪等逻辑和流式加载联动 */
  chunkLoaded?(pos: Vec3): boolean;
}

export interface AnimationApi {
  setParam(entity: string, name: string, value: AnimParamValue): void;
  getParam(entity: string, name: string): AnimParamValue | undefined;
  trigger(entity: string, name: string): void;
  play(entity: string, state: string, fade?: number): void;
  state(entity: string): string | null;
  /** 动画事件（动画图里 events 声明的） */
  onEvent(cb: (entity: string, name: string) => void): () => void;
  clips(entity: string): string[];
}

export interface CameraApi {
  /** 俯视瞄准方向（世界 XZ，不需要归一化）；null 表示取目标移动方向 */
  setAim(dir: Vec3 | null): void;
  /** 第三人称：旋转视角（度） */
  orbit(dyaw: number, dpitch: number): void;
  /** 相机震动：强度（米）和时长（秒） */
  shake(strength: number, seconds: number): void;
  /** 跟随相机当前的方位角（度，含鼠标和 orbit 的旋转）。相机在注视点的 [sin(yaw), ·, cos(yaw)] 方向，所以水平前方 = [-sin(yaw), 0, -cos(yaw)]、右方 = [cos(yaw), 0, -sin(yaw)]。没有跟随相机时返回 0 */
  yaw(): number;
}

export type Tier = 'T0' | 'T1' | 'T2' | 'T3';
export interface PerfApi {
  tier(): Tier;
  /** 'auto' 恢复自动检测结果 */
  setTier(t: Tier | 'auto'): void;
  onTierChange(cb: (t: Tier, reason: string) => void): () => void;
  /** 植被密度倍率、LOD 偏移等，按 tiers.md */
  settings(): Record<string, unknown>;
}

export interface RuntimeServices {
  audio: AudioApi; ui: UiApi; save: SaveApi; physics: PhysicsApi; scene: SceneApi;
  animation: AnimationApi; camera: CameraApi; perf: PerfApi;
}

const noop = () => {};
let soundSeq = 0;

/** 无头默认实现 */
export function headlessServices(): RuntimeServices {
  const mem = new Map<string, string>();
  const bus: Record<AudioBus, number> = { master: 1, music: 1, sfx: 1, ui: 1 };
  const params = new Map<string, Map<string, AnimParamValue>>();
  let tier: Tier = 'T2';
  let camYaw = 0;
  return {
    audio: {
      play: () => ({ id: ++soundSeq, stop: noop, setVolume: noop, playing: false }),
      stopAll: noop, setBusVolume: (b, v) => { bus[b] = v; }, getBusVolume: (b) => bus[b], setMuted: noop,
    },
    ui: { bar: noop, actionBar: noop, cards: async () => 0, dialog: async () => 0, text: noop, toast: noop, remove: noop, clear: noop },
    save: {
      get: async <T>(k: string) => (mem.has(k) ? (JSON.parse(mem.get(k)!) as T) : undefined),
      set: async (k, v) => { mem.set(k, JSON.stringify(v)); },
      delete: async (k) => { mem.delete(k); },
      list: async () => [...mem.keys()].sort(),
    },
    physics: { raycast: () => null, overlapSphere: () => [], overlapBox: () => [], move: (_e, d) => ({ grounded: false, moved: d, hits: [] }), setPosition: noop, jump: () => false },
    scene: { current: () => '', load: async () => {}, teleport: () => false, onLoaded: () => noop, chunkLoaded: () => true },
    animation: {
      setParam: (e, n, v) => { if (!params.has(e)) params.set(e, new Map()); params.get(e)!.set(n, v); },
      getParam: (e, n) => params.get(e)?.get(n), trigger: noop, play: noop, state: () => null, onEvent: () => noop, clips: () => [],
    },
    camera: { setAim: noop, orbit: (dy) => { camYaw += dy; }, shake: noop, yaw: () => camYaw },
    perf: { tier: () => tier, setTier: (t) => { tier = t === 'auto' ? 'T2' : t; }, onTierChange: () => noop, settings: () => ({}) },
  };
}

const active: RuntimeServices = headlessServices();

/** 当前生效的服务（脚本通过 @aige/sdk 的 audio / ui / save … 访问，内部转到这里） */
export const services: RuntimeServices = active;

/** 注入实现（运行时在 Play 开始时调用）。返回恢复函数。 */
export function provideServices(impl: Partial<RuntimeServices>): () => void {
  const saved = { ...active };
  Object.assign(active, impl);
  return () => { Object.assign(active, saved); };
}
