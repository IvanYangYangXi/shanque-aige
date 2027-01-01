// @aige/sdk 的类型声明（项目脚本的类型检查和 VS Code 补全用；构建时复制到 dist/types/index.d.ts）。
// API 说明见 docs/04 第 13.2 节。修改 SDK 的公开 API 时要同步修改这个文件。

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export interface FieldOptions { label?: string; description?: string; min?: number; max?: number; step?: number }
export interface Field<T> {
  readonly __type: T;
  optional(): Field<T | null>;
  describe(text: string): Field<T>;
}
export declare const t: {
  number(def?: number, o?: FieldOptions): Field<number>;
  string(def?: string, o?: FieldOptions): Field<string>;
  bool(def?: boolean, o?: FieldOptions): Field<boolean>;
  vec2(def?: Vec2, o?: FieldOptions): Field<Vec2>;
  vec3(def?: Vec3, o?: FieldOptions): Field<Vec3>;
  color(def?: string, o?: FieldOptions): Field<string>;
  enum<const O extends readonly string[]>(options: O, def: O[number], o?: FieldOptions): Field<O[number]>;
  assetRef(kind: string, o?: FieldOptions): Field<string | null>;
  assetMap(kind: string, o?: FieldOptions): Field<Record<string, string>>;
  rowRef(table: string, o?: FieldOptions): Field<string | null>;
  entityRef(o?: FieldOptions): Field<string | null>;
};

export interface ComponentMeta { label?: string; category?: string; description?: string }
/** 组件定义；V 是组件数据的类型 */
export interface ComponentType<V = Record<string, any>> {
  readonly name: string;
  readonly label: string;
  readonly __value?: V;
}
export type ValueOf<C> = C extends ComponentType<infer V> ? V : never;
type Values<F> = { [K in keyof F]: F[K] extends Field<infer T> ? T : never };

export declare function defineComponent<F extends Record<string, Field<any>>>(name: string, fields: F, meta?: ComponentMeta): ComponentType<Values<F>>;

export type Phase = 'logic' | 'post-logic';
type CompKey = ComponentType<any> | string;

export interface Entity {
  readonly id: string;
  readonly name: string;
  readonly tags: readonly string[];
  /** 父实体 ID（没有父实体时为 null）；预制体实例的子实体的父实体是实例本身 */
  readonly parent: string | null;
  /** destroy 之后为 false */
  readonly alive: boolean;
  /** 返回组件数据本身（直接修改就生效）；没有这个组件时返回 undefined */
  get<C extends ComponentType<any>>(c: C): ValueOf<C> | undefined;
  get<T = any>(c: string): T | undefined;
  has(c: CompKey): boolean;
  /** 按 Schema 补齐默认值；已有这个组件时合并 */
  add<C extends ComponentType<any>>(c: C, partial?: Partial<ValueOf<C>>): ValueOf<C>;
  remove(c: CompKey): void;
  destroy(): void;
}

export interface SpawnSpec {
  name?: string;
  /** 组件名 → 数据（缺的字段取默认值），例如 { Transform: { pos: [0, 0.5, 0] }, Primitive: { shape: 'sphere' } } */
  components?: Record<string, Record<string, unknown>>;
  tags?: string[];
  parent?: string | Entity | null;
}

export interface World {
  /** 模块/系统的运行时数据（键由模块自己命名）：随 World 生命周期走，脚本热重载不重置 */
  readonly runtimeData: Map<string, unknown>;
  query(comps?: CompKey[]): Entity[];
  /** 按 ID 或名称找第一个实体（按场景顺序）；找不到返回 undefined */
  find(nameOrId: string): Entity | undefined;
  findAll(filter?: { name?: string; tag?: string; components?: CompKey[] }): Entity[];
  /** 立即创建，马上能查询到；画面在本帧出现 */
  spawn(spec?: SpawnSpec): Entity;
  /** 立刻从查询结果里消失；当前固定步结束时真正移除 */
  destroy(e: Entity | string): void;
}

export interface SystemContext { world: World; entities: Entity[]; dt: number }
export interface SystemDef {
  name: string;
  phase: Phase;
  query?: CompKey[];
  before?: string[];
  after?: string[];
  init?(world: World): void;
  dispose?(world: World): void;
  update(ctx: SystemContext): void;
}
export declare function defineSystem<S extends SystemDef>(def: S): S;

export interface Rng {
  next(): number;
  range(min: number, max: number): number;
  int(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(arr: readonly T[]): T | undefined;
  fork(label: string): Rng;
}

/** 只能在系统的 init / update / dispose 里使用 */
export declare const time: {
  readonly dt: number; readonly elapsed: number; readonly frame: number;
  /** 渲染上限，默认 60，0 跟随设备。不改变 dt 和游戏速度。 */
  readonly maxFps: number;
  setMaxFps(fps: number): void;
};
export declare const rng: Rng;
/** 一个玩家的输入（联机：input.of(玩家 ID)） */
export interface PlayerInput {
  axis2(action: string): Vec2;
  axis(action: string): number;
  held(action: string): boolean;
  pressed(action: string): boolean;
  released(action: string): boolean;
  values(): Record<string, boolean | number | Vec2>;
}
export declare const input: {
  /** 某个玩家的输入：单机总是本地输入；联机服务器上是这个玩家客户端发来的输入；客户端上只有自己的，别人的全为 0 */
  of(playerId: string | null | undefined): PlayerInput;
  /** [x, y]，长度不超过 1；x 向右为正，y 向上（W）为正 */
  axis2(action: string): Vec2;
  axis(action: string): number;
  held(action: string): boolean;
  pressed(action: string): boolean;
  released(action: string): boolean;
  /** 鼠标在游戏视口里的像素坐标（左上角为原点）；鼠标不在视口里、无头模拟（sim_run）时为 null。run_input 注入的指针能投影到屏幕时也有值 */
  pointer(): Vec2 | null;
  /** 请求隐藏并锁定指针；传 false 交还鼠标。浏览器可能要求先单击视口。 */
  setPointerLock(on: boolean): void;
  /** 本固定步实际持有鼠标锁；无头和注入时为 false。 */
  pointerLocked(): boolean;
  /** 锁定时本固定步累计的相对鼠标位移 [dx, dy]（右 / 下为正）；未锁定时为 [0, 0]。 */
  pointerDelta(): Vec2;
  /** 从主相机穿过鼠标位置的世界射线（dir 是单位向量）；没有鼠标或没有主相机时为 null */
  pointerRay(): { origin: Vec3; dir: Vec3 } | null;
  /** 鼠标指着的地面位置：射线和水平面 y = planeY（默认 0）的交点；没有鼠标、看不到这个平面时为 null。点地面建造、点地面移动用它 */
  pointerGround(planeY?: number): Vec3 | null;
};
export declare const events: {
  emit(type: string, data?: unknown): void;
  read<T = any>(type: string): T[];
};
export declare const debug: {
  log(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  assert(cond: unknown, msg?: string): void;
  watch(key: string, value: unknown): void;
  line(from: Vec3, to: Vec3, color?: string, seconds?: number): void;
  sphere(center: Vec3, radius: number, color?: string, seconds?: number): void;
};

/** 配表的一行：id 必有，其余列按表的 Schema（docs/03 第 4.5 节） */
export type TableRow = Record<string, unknown> & { id: string };
/** 配表只读 API（docs/04 第 4 节 tables）。拿到的行是冻结的；配表热更新后要重新 get 才能拿到新数值，不要缓存到组件里 */
export declare const tables: {
  /** 按 id 取一行；表或行不存在时返回 undefined */
  get<T = TableRow>(table: string, id: string): T | undefined;
  /** 按 id 取一行；不存在时抛错 */
  require<T = TableRow>(table: string, id: string): T;
  /** 一张表的全部行（按 id 排序）；表不存在时返回空数组 */
  rows<T = TableRow>(table: string): readonly T[];
  has(table: string, id?: string): boolean;
  names(): string[];
  /** 数据版本：每次配表热更新加 1 */
  readonly version: number;
  /** 配表热更新时回调（参数是变化的表名）；返回取消函数 */
  onChange(fn: (tables: string[]) => void): () => void;
};
/** 曲线列 [[t, v], ...] 按 t 线性插值 */
export declare function evalCurve(curve: readonly (readonly number[])[], t: number): number;

// ---- 指标（docs/04 第 11.2 节）：只能在系统里使用 ----
export interface MetricsSnapshot {
  totals: Record<string, number>;
  by: Record<string, Record<string, number>>;
  values: Record<string, number>;
  samples: Record<string, number[]>;
  outcome: string | null;
  finishedAt: number | null;
  finishData: unknown;
}
export declare const metrics: {
  /** 计数（默认加 1）；by 是细分键（例如动作或来源的 id），汇总时给出各自的次数和占比 */
  count(name: string, n?: number, by?: string | number): void;
  /** 累加数值；by 同上 */
  sum(name: string, value: number, by?: string | number): void;
  /** 记录当前值（只保留最后一个） */
  set(name: string, value: number): void;
  /** 记录一个样本（汇总时给出分位数和分布） */
  observe(name: string, value: number): void;
  /** 本局结束（结局名由玩法定，例如 "win" / "lose"）；无头模拟收到后结束这一局 */
  finish(outcome: string, data?: unknown): void;
  snapshot(): MetricsSnapshot;
};

// ---- Bot（docs/04 第 11.3 节）：无头模拟 sim_run 用，编辑器里运行时不启用 ----
export type ActionValue = boolean | number | Vec2;
export type BotTarget = Vec3 | string | Entity;
export interface BotFilter { components?: string[]; tag?: string; name?: string; maxDistance?: number; where?: (e: Entity) => boolean }
export interface BotChoice { kind: string; title?: string; options: Array<{ title?: string; text?: string; tag?: string } | string> }
export interface BotContext {
  readonly world: World;
  readonly time: { readonly elapsed: number; readonly frame: number };
  /** Bot 专用随机流（不影响游戏的随机序列） */
  readonly rng: Rng;
  /** sim_run 的 bot.params */
  readonly params: Readonly<Record<string, unknown>>;
  /** Bot 自己的状态（每局独立） */
  readonly memory: Record<string, unknown>;
  /** 被控制的实体：params.entity，否则名为 Player 或带 player 标签的第一个实体 */
  self(): Entity | undefined;
  hold(action: string, value?: ActionValue): void;
  press(action: string): void;
  hasAction(action: string): boolean;
  position(): Vec3 | null;
  positionOf(target: BotTarget): Vec3 | null;
  distanceTo(target: BotTarget): number;
  nearest(filter?: BotFilter): Entity | undefined;
  all(filter?: BotFilter): Entity[];
  /** space：'world'（默认，俯视映射 x → +X、y → -Z）或 'camera'（按 camera.yaw() 换算，第三人称角色用） */
  moveTo(target: BotTarget, o?: { action?: string; tolerance?: number; space?: 'world' | 'camera' }): boolean;
  moveAway(target: BotTarget, o?: { action?: string; space?: 'world' | 'camera' }): void;
  keepDistance(target: BotTarget, min: number, max: number, o?: { action?: string; space?: 'world' | 'camera' }): 'closer' | 'away' | 'ok';
  attackNearest(filter?: BotFilter & { range?: number; action?: string; moveAction?: string; space?: 'world' | 'camera' }): Entity | undefined;
  wander(o?: { action?: string; interval?: number }): void;
  choose<T>(options: readonly T[], rule?: 'random' | 'first' | ((o: T, i: number) => number)): number;
}
export interface BotDef {
  name: string;
  description?: string;
  params?: Record<string, { default?: unknown; description?: string }>;
  init?(bot: BotContext): void;
  think(bot: BotContext): void;
  choose?(bot: BotContext, req: BotChoice): number;
}
export declare function defineBot<B extends BotDef>(def: B): B;

// ---- 内置组件 ----
export declare const Transform: ComponentType<{ pos: Vec3; rot: Vec3; scale: Vec3 }>;
export declare const Primitive: ComponentType<{ shape: 'box' | 'sphere' | 'cylinder' | 'capsule' | 'cone' | 'plane'; size: Vec3; color: string; roughness: number; metallic: number; castShadow: boolean; material: string | null }>;
export declare const Model: ComponentType<{ asset: string | null; material: string | null; slots: Record<string, string>; castShadow: boolean }>;
export declare const Light: ComponentType<{ type: 'directional' | 'point' | 'spot' | 'ambient' | 'hemisphere'; color: string; intensity: number; range: number; angle: number; castShadow: boolean }>;
export declare const Camera: ComponentType<{ fov: number; near: number; far: number; main: boolean }>;
export declare const RigidBody: ComponentType<{ type: 'fixed' | 'dynamic' | 'kinematic'; mass: number; linearDamping: number; angularDamping: number; gravityScale: number; lockRotation: boolean }>;
export declare const Collider: ComponentType<{ shape: 'auto' | 'box' | 'sphere' | 'capsule' | 'cylinder'; size: Vec3; offset: Vec3; friction: number; restitution: number; sensor: boolean }>;
export declare const HeightFog: ComponentType<{ color: string; density: number; falloff: number; start: number; maxOpacity: number }>;
export declare const LocalFog: ComponentType<{ color: string; density: number; radii: Vec3 }>;
export declare const WaterSurface: ComponentType<{ size: [number, number]; shallow: string; deep: string; absorption: number; rippleStrength: number; speed: number; reflection: number; glint: number; sun: Vec3; sunColor: string; foam: number }>;
export declare const SkyLight: ComponentType<Record<string, any>>;

// ---------------- 寻路与区域（docs/04 第 6 节，world 车道；合并时补的声明） ----------------
export interface NavAgentOptions { radius?: number; height?: number; /** 最大速度（米/秒） */ speed?: number; /** 最大加速度（米/秒²） */ acceleration?: number; /** 只转向：引擎不写回 Transform，每步把代理同步到实体位置，脚本读 agent().velocity 自己移动 */ steer?: boolean }
export interface NavAgentState { position: Vec3; velocity: Vec3; target: Vec3 | null; /** 已到达目标（距离 < 0.3m） */ arrived: boolean }
export interface RegionEvent {
  type: 'enter' | 'exit';
  region: { id: string; name: string; kind: string; label: string };
  entity: { id: string; name: string };
  frame: number;
}
type EntityLike = string | { id: string };
/** 寻路（需要先 navmesh_bake，运行中才可用；没有导航网格时调用会抛错，先看 available） */
export declare const navigation: {
  readonly available: boolean;
  findPath(from: Vec3, to: Vec3): Vec3[] | null;
  closestPoint(p: Vec3, searchRadius?: number): Vec3 | null;
  randomPoint(center?: Vec3, radius?: number): Vec3 | null;
  /** 把实体变成导航代理（群体避让），之后引擎每个固定步移动它的 Transform */
  addAgent(e: EntityLike, o?: NavAgentOptions): boolean;
  moveTo(e: EntityLike, to: Vec3): boolean;
  stop(e: EntityLike): void;
  removeAgent(e: EntityLike): void;
  agent(e: EntityLike): NavAgentState | null;
  addObstacle(pos: Vec3, radius: number, height?: number): string | null;
  removeObstacle(id: string): void;
};
/** 区域体（RegionVolume）进入/离开回调；返回取消订阅函数。同样的事件也以 events 的 aige.region.enter / aige.region.exit 发出（数据是 RegionEvent） */
export declare const regions: {
  onEnter(fn: (e: RegionEvent) => void): () => void;
  onExit(fn: (e: RegionEvent) => void): () => void;
};
export declare const Spline: ComponentType<{ points: Vec3[]; closed: boolean; tension: number; width: number; color: string }>;
export declare const RegionVolume: ComponentType<{ shape: 'box' | 'polygon'; size: Vec3; points: Vec3[]; kind: 'location' | 'spawn' | 'trigger' | 'custom'; label: string; filterTag: string; color: string }>;

// ---------------- 运行时能力（docs/04 第 9.1 节，render 车道；合并时补的声明） ----------------
export type AudioBus = 'master' | 'music' | 'sfx' | 'ui' | 'voice';
export interface SpeechOptions { offset?: number; duration?: number; volume?: number; duck?: number }
export interface PlayAudioOptions { bus?: Exclude<AudioBus, 'master'>; volume?: number; pitch?: number; loop?: boolean; /** 3D 位置，或跟随实体（ID 或名称） */ at?: Vec3 | string; refDistance?: number; maxDistance?: number }
export interface SoundHandle { readonly id: number; stop(): void; setVolume(v: number): void; readonly playing: boolean }
export declare const audio: {
  play(clip: string, o?: PlayAudioOptions): SoundHandle;
  /** 独占对白轨；offset、duration 为秒，duck 为对白期间的音乐增益。 */
  speak(clip: string, options?: SpeechOptions): void;
  pauseVoice(paused: boolean): void;
  stopAll(bus?: AudioBus): void;
  setBusVolume(bus: AudioBus, volume: number): void;
  getBusVolume(bus: AudioBus): number;
  setMuted(muted: boolean): void;
};
export interface BarOptions { value: number; max: number; color?: string; label?: string; x?: number; y?: number; follow?: string; width?: number }
export interface ActionSlot { key?: string; label: string; icon?: string; cooldown?: number; disabled?: boolean; count?: number }
export interface CardOption { title: string; text?: string; icon?: string; tag?: string; color?: string }
export interface DialogOptions { title?: string; speaker?: string; text: string; portrait?: string; buttons?: string[] }
export interface TextOptions { x?: number; y?: number; size?: number; color?: string; align?: 'left' | 'center' | 'right'; follow?: string }
/** 游戏界面（ui/<名字>.ui.json）的句柄：控件用 var:<变量> 绑定变量；按钮等被点击时发 'aige.ui.click' 事件 { screen, id, index?, item? }（用 events.read 读） */
export interface UiScreen {
  readonly name: string;
  set(key: string, value: unknown): UiScreen;
  set(values: Record<string, unknown>): UiScreen;
  get<T = unknown>(key: string): T | undefined;
  show(): UiScreen;
  hide(): UiScreen;
  toggle(on?: boolean): UiScreen;
  isVisible(): boolean;
}
/** aige.ui.click 事件的数据 */
export interface UiClickEvent { screen: string; id: string; index?: number; item?: unknown }
export declare const ui: {
  /** 取界面句柄，例如 ui.screen('hud').set('gold', 120)；ui.screen('pause').show() */
  screen(name: string): UiScreen;
  bar(id: string, o: BarOptions): void;
  actionBar(id: string, slots: ActionSlot[], onUse?: (index: number) => void): void;
  cards(o: { title?: string; options: CardOption[] }): Promise<number>;
  dialog(o: DialogOptions): Promise<number>;
  text(id: string, text: string, o?: TextOptions): void;
  toast(text: string, seconds?: number): void;
  remove(id: string): void;
  clear(): void;
};
export declare const save: {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<string[]>;
};
export interface RayHit { entity: string | null; point: Vec3; normal: Vec3; distance: number }
export interface QueryFilter { exclude?: string[]; sensors?: boolean }
export interface MoveResult { grounded: boolean; moved: Vec3; hits: string[] }
export declare const physics: {
  raycast(origin: Vec3, dir: Vec3, maxDistance?: number, filter?: QueryFilter): RayHit | null;
  overlapSphere(center: Vec3, radius: number, filter?: QueryFilter): string[];
  overlapBox(center: Vec3, halfExtents: Vec3, filter?: QueryFilter): string[];
  move(entity: string, delta: Vec3, dt?: number): MoveResult;
  setPosition(entity: string, pos: Vec3): void;
  /** 角色控制器：把竖直速度设成 speed（米/秒，向上为正），之后的 move 按重力减速；落地时调用一次就是跳跃 */
  jump(entity: string, speed: number): boolean;
};
export declare const scene: {
  current(): string;
  load(scene: string, o?: { spawn?: string; keep?: string[] }): Promise<void>;
  teleport(entity: string, to: string | Vec3): boolean;
  onLoaded(cb: (scene: string) => void): () => void;
  /** 大场景里 pos 所在区块是否已流式加载（普通场景、无头模拟返回 true） */
  chunkLoaded?(pos: Vec3): boolean;
};
export type AnimParamValue = number | boolean;
export declare const animation: {
  setParam(entity: string, name: string, value: AnimParamValue): void;
  getParam(entity: string, name: string): AnimParamValue | undefined;
  trigger(entity: string, name: string): void;
  play(entity: string, state: string, fade?: number): void;
  state(entity: string): string | null;
  onEvent(cb: (entity: string, name: string) => void): () => void;
  clips(entity: string): string[];
};
export declare const camera: {
  setAim(dir: Vec3 | null): void;
  orbit(dyaw: number, dpitch: number): void;
  shake(strength: number, seconds: number): void;
  /** 跟随相机当前的方位角（度）。水平前方 = [-sin(yaw), 0, -cos(yaw)]，右方 = [cos(yaw), 0, -sin(yaw)]（yaw 先换成弧度） */
  yaw(): number;
};
export type Tier = 'T0' | 'T1' | 'T2' | 'T3';
export declare const perf: {
  tier(): Tier;
  setTier(t: Tier | 'auto'): void;
  onTierChange(cb: (t: Tier, reason: string) => void): () => void;
  settings(): Record<string, unknown>;
};
export interface AnimCondition { param: string; op: '>' | '<' | '>=' | '<=' | '==' | '!=' | 'true' | 'false' | 'trigger'; value?: number | boolean }
export interface AnimStateDef { clip?: string; speed?: number; loop?: boolean; blend?: { param: string; clips: { clip: string; at: number }[] }; events?: { time: number; name: string }[] }
export interface AnimTransitionDef { from: string; to: string; when?: AnimCondition[]; exitTime?: number; duration?: number }
export interface AnimGraphDef { name: string; params?: Record<string, number | boolean | 'trigger'>; initial: string; states: Record<string, AnimStateDef>; transitions?: AnimTransitionDef[] }
export declare function defineAnimGraph(def: AnimGraphDef): AnimGraphDef;
export declare function getAnimGraph(name: string): AnimGraphDef | undefined;
export declare const CameraFollow: ComponentType<{ target: string; mode: 'topdown' | 'thirdPerson'; distance: number; pitch: number; yaw: number; height: number; lookAhead: number; smoothing: number; mouseOrbit: boolean; collide: boolean; fadeOccluders: boolean; fadeOpacity: number }>;
export declare const Highlight: ComponentType<{ enabled: boolean; color: string; thickness: number; pulse: number }>;
export declare const AudioSource: ComponentType<{ clip: string | null; bus: 'sfx' | 'music' | 'ui'; volume: number; pitch: number; loop: boolean; autoplay: boolean; spatial: boolean; refDistance: number; maxDistance: number }>;
export declare const Animator: ComponentType<{ graph: string; clip: string; speed: number; rootMotion: boolean }>;
export declare const CharacterController: ComponentType<{ maxSlope: number; stepHeight: number; snapToGround: number; gravity: number; skin: number }>;
export declare const SpawnPoint: ComponentType<{ name: string }>;
export declare const Portal: ComponentType<{ targetScene: string; spawn: string; radius: number; triggerTag: string }>;
export declare const HudBar: ComponentType<{ value: number; max: number; color: string; width: number; offset: number; label: string; hideWhenFull: boolean }>;
// ---------------- 2D（docs/04 第 15 节） ----------------
export interface RayHit2D { entity: string | null; point: Vec2; normal: Vec2; distance: number }
export interface QueryFilter2D { exclude?: string[]; sensors?: boolean }
export interface MoveResult2D { grounded: boolean; ceiling: boolean; /** -1 左墙、1 右墙、0 没有 */ wall: -1 | 0 | 1; moved: Vec2; hits: string[]; vy: number }
type Entity2D = string | { id: string };
export declare const physics2d: {
  raycast(origin: Vec2, dir: Vec2, maxDistance?: number, filter?: QueryFilter2D): RayHit2D | null;
  overlapBox(center: Vec2, halfExtents: Vec2, filter?: QueryFilter2D): string[];
  overlapCircle(center: Vec2, radius: number, filter?: QueryFilter2D): string[];
  /** 2D 角色控制器移动（需要 CharacterController2D + Collider2D）：delta 是这一步的期望位移（数字表示只横向），重力、斜坡、单向平台由引擎处理 */
  move(e: Entity2D, delta: Vec2 | number, dt?: number): MoveResult2D;
  /** 起跳：竖直速度设为 speed（米/秒） */
  jump(e: Entity2D, speed: number): boolean;
  /** 从脚下的单向平台落下（默认 0.25 秒内不和单向平台碰撞） */
  dropThrough(e: Entity2D, seconds?: number): void;
  grounded(e: Entity2D): boolean;
  velocity(e: Entity2D): Vec2;
  setVelocity(e: Entity2D, v: Vec2): void;
  applyImpulse(e: Entity2D, impulse: Vec2): void;
  setPosition(e: Entity2D, pos: Vec2): void;
  /** 当前和这个实体接触（含触发器重叠）的实体 ID（上一个固定步的结果） */
  contacts(e: Entity2D): string[];
};
export declare const sprites: {
  /** 播放 SpriteAnimator 的片段；restart=false 时正在播的同名片段不重来 */
  play(e: Entity2D, clip: string, restart?: boolean): boolean;
  stop(e: Entity2D): void;
  clip(e: Entity2D): string | null;
  finished(e: Entity2D): boolean;
  setFrame(e: Entity2D, frame: number): void;
  flip(e: Entity2D, x?: boolean, y?: boolean): void;
};
export declare const tilemap: {
  /** 图块序号，空格子 -1；layer 不写取第一个图层 */
  get(e: Entity2D, x: number, y: number, layer?: string | number): number;
  /** 设置图块（-1 擦除），碰撞和画面马上更新 */
  set(e: Entity2D, x: number, y: number, tile: number, layer?: string | number): boolean;
  fill(e: Entity2D, rect: [number, number, number, number], tile: number, layer?: string | number): number;
  cellAt(e: Entity2D, pos: Vec2): Vec2;
  cellCenter(e: Entity2D, cell: Vec2): Vec2;
  tags(e: Entity2D, tile: number): string[];
  find(e: Entity2D, tag: string, layer?: string | number): [number, number, number][];
};
export declare const camera2d: {
  follow(target: Entity2D | null): void;
  zoom(): number;
  setZoom(z: number): void;
  shake(strength: number, seconds: number): void;
  position(): Vec2;
  moveTo(p: Vec2): void;
};
/** 帧事件 { entity, name, clip, event, frame } 和片段播完 { entity, name, clip } 的事件类型 */
export declare const SPRITE_EVENT: 'aige.sprite.event';
export declare const SPRITE_END_EVENT: 'aige.sprite.end';
export interface SpriteClip { name: string; frames: number[]; fps: number; loop: boolean; events: { frame: number; name: string }[] }
export interface TileLayer { name: string; z: number; collide: boolean; visible: boolean; tint: string; rows: Record<string, string> }
export declare const Sprite: ComponentType<{ texture: string | null; grid: Vec2; frame: number; size: Vec2; pivot: Vec2; color: string; opacity: number; flipX: boolean; flipY: boolean; sortingLayer: 'background' | 'back' | 'default' | 'front' | 'foreground'; order: number }>;
export declare const SpriteAnimator: ComponentType<{ clips: SpriteClip[]; clip: string; playing: boolean; speed: number }>;
export declare const Tilemap: ComponentType<{ tileset: string | null; cellSize: Vec2; layers: TileLayer[] }>;
export declare const Camera2D: ComponentType<{ height: number; zoom: number; follow: string; offset: Vec2; smoothing: number; deadZone: Vec2; bounded: boolean; min: Vec2; max: Vec2; pixelSnap: boolean; main: boolean }>;
export declare const Parallax: ComponentType<{ factor: Vec2 }>;
export declare const RigidBody2D: ComponentType<{ type: 'fixed' | 'dynamic' | 'kinematic'; mass: number; linearDamping: number; gravityScale: number; lockRotation: boolean; ccd: boolean }>;
export declare const Collider2D: ComponentType<{ shape: 'box' | 'circle' | 'capsule' | 'polygon'; size: Vec2; offset: Vec2; points: Vec2[]; friction: number; restitution: number; sensor: boolean; oneWay: boolean }>;
export declare const CharacterController2D: ComponentType<{ gravity: number; maxFallSpeed: number; maxSlope: number; snapToGround: number; skin: number }>;/** 2D 碰撞事件：a、b 按 ID 排序；sensor 表示至少一方是仅触发碰撞体。脚本事件 aige.collision2d.enter / exit 的 data 也是 { a, b, sensor, frame } */
export interface Collision2DEvent { type: 'enter' | 'exit' | 'stay'; a: { id: string; name: string }; b: { id: string; name: string }; sensor: boolean; frame: number }
export declare const COLLISION2D_ENTER: 'aige.collision2d.enter';
export declare const COLLISION2D_EXIT: 'aige.collision2d.exit';
export declare const collisions2d: {
  /** entity 为 null 时收到所有碰撞对；返回取消订阅的函数 */
  onEnter(entity: Entity2D | null, fn: (e: Collision2DEvent) => void): () => void;
  onExit(entity: Entity2D | null, fn: (e: Collision2DEvent) => void): () => void;
  onStay(entity: Entity2D | null, fn: (e: Collision2DEvent) => void): () => void;
  /** 碰撞对里另一个实体的 ID */
  other(e: { a: { id: string }; b: { id: string } }, self: Entity2D): string | null;
};
export declare const Joint2D: ComponentType<{ type: 'fixed' | 'revolute' | 'spring' | 'prismatic' | 'rope'; target: string; anchor: Vec2; targetAnchor: Vec2; axis: Vec2; limitsEnabled: boolean; limits: Vec2; length: number; stiffness: number; damping: number; motorSpeed: number; collideConnected: boolean }>;

export declare const CharacterController2D: ComponentType<{ gravity: number; maxFallSpeed: number; maxSlope: number; snapToGround: number; skin: number }>;

// ---- 联机（docs/15）：同一份脚本单机和联机都能跑 ----
export type NetMode = 'offline' | 'server' | 'client';
export interface NetPlayer { id: string; name: string; index: number; host: boolean; connected: boolean }
export interface NetJoinEvent { playerId: string; name: string; index: number; host: boolean }
export interface NetLeaveEvent { playerId: string; reason: 'left' | 'timeout' | 'kicked' }
export interface NetMessageEvent<T = unknown> { from: string; data: T }
/** 玩家加入 / 离开的事件类型（等于 'aige.net.join' / 'aige.net.leave'） */
export declare const NET_JOIN: 'aige.net.join';
export declare const NET_LEAVE: 'aige.net.leave';
/** 网络同步：sync 是逗号分隔的“组件”或“组件.字段”；owner 是玩家 ID（空 = 服务器）；predict：归属玩家的客户端本地预测 */
export declare const Replicated: ComponentType<{ owner: string; sync: string; rate: number; predict: boolean; interest: number }>;
type NetEntity = string | Entity;
export declare const net: {
  /** offline（单机：编辑器运行、无头模拟、没开联机的网页）/ server / client */
  readonly mode: NetMode;
  readonly isServer: boolean;
  readonly isClient: boolean;
  readonly isOffline: boolean;
  /** 服务器或单机为 true：生成 / 销毁实体、加分、判胜负只在 authority 为 true 时做 */
  readonly authority: boolean;
  /** 本机玩家 ID（单机为 "local"，服务器为 null） */
  readonly localPlayer: string | null;
  /** 房主玩家 ID */
  readonly host: string | null;
  players(): NetPlayer[];
  player(id: string): NetPlayer | null;
  /** 本系统还没读过的加入事件（单机：开始时有一个 local 玩家加入） */
  joins(): NetJoinEvent[];
  /** 本系统还没读过的离开事件（掉线超过重连时限也算） */
  leaves(): NetLeaveEvent[];
  /** 这个世界是否推进这个实体：服务器、单机全部；客户端只推进归自己且开了本地预测的 */
  controls(e: NetEntity): boolean;
  ownerOf(e: NetEntity): string | null;
  /** 是否本机玩家的实体（单机：没有归属的也算） */
  isLocal(e: NetEntity): boolean;
  /** 归某个玩家的第一个实体 */
  entityOf(playerId: string): Entity | undefined;
  /** 设置归属（没有 Replicated 时加上） */
  setOwner(e: NetEntity, playerId: string | null): void;
  /** 远程事件：客户端 → 服务器；服务器 → 客户端（to 不写表示所有人）；单机在本地发出 */
  send(type: string, data?: unknown, to?: string): void;
  /** 收到的远程事件 { from, data } */
  messages<T = unknown>(type: string): NetMessageEvent<T>[];
  /** 客户端网络统计（rtt、corrections、snaps、snapshots、bytesIn…），单机为空对象 */
  stats(): Record<string, number>;
};


/** Browser-only bridge. Headless simulation and manifest discovery never acquire a browser. */
export interface WebHost {
  cloud?: { emailOnly?:boolean; gameId:string; endpoint:string; features:Record<string,boolean> };
  window: Window & typeof globalThis;
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  /** Native objects from the running renderer; never start a second render loop. */
  three: any;
  scene: any;
  camera(): any;
  object(id: string): any;
}

export interface GameUser { id: string; name: string; guest: boolean }
export interface CloudSlot<T> { revision: number; updatedAt: number; data: T | null }

export declare const web: { current(): WebHost | null };
export declare const clock: { now(): number; after(ms: number, fn: () => void): () => void };
export declare const http: { fetch(url: string, options?: RequestInit): Promise<Response>; socket(url: string, protocols?: string | string[]): WebSocket };
export declare class ServiceError extends Error { readonly status: number; readonly code?:string; constructor(status: number, message: string, code?:string) }
export declare const auth: {
  current(): Promise<GameUser | null>;
  register(name: string, password: string, confirmPath?:string): Promise<GameUser>;
  verifySignup(name:string,otp:string): Promise<GameUser>;
  resendSignup(name:string,confirmPath?:string): Promise<{ok:boolean}>;
  login(name: string, password: string): Promise<GameUser>;
  guest(): Promise<GameUser>;
  logout(): Promise<{ ok: boolean }>;
};
export declare const cloud: {
  load<T>(slot?: string): Promise<CloudSlot<T>>;
  save<T>(data: T, revision: number, slot?: string, keepalive?: boolean): Promise<{ revision: number; updatedAt: number }>;
};
export type PublicProfile = { id:string; nickname:string; avatar:string };
export type Friend = PublicProfile & { status:'sent'|'received'|'friend' };
export type Ranking = PublicProfile & { score:number; rank:number };
export type Badge = {id:string; at:number};
export type CheckIn = {day:string; claimed:boolean; days:number};
export type Counters = Record<string,number>;
export declare const leaderboard: {
  submit(board:string,score:number):Promise<Ranking>;
  top(board:string,limit?:number):Promise<Ranking[]>;
  me(board:string):Promise<Ranking|null>;
};
export declare const rewards: { checkIn():Promise<CheckIn> };
export declare const profile: { get():Promise<PublicProfile>; set(nickname:string,avatar?:string):Promise<PublicProfile> };
export declare const friends: { list():Promise<Friend[]>; add(id:string):Promise<Friend[]>; remove(id:string):Promise<Friend[]> };
export declare const achievements: { list():Promise<Badge[]>; unlock(badge:string):Promise<Badge[]> };
export declare const stats: { get():Promise<Counters>; track(metric:string,amount?:number):Promise<Counters> };
export declare function gameServices(base?: string): {
  auth: typeof auth; cloud: typeof cloud; leaderboard:typeof leaderboard; rewards:typeof rewards;
  profile:typeof profile; friends:typeof friends; achievements:typeof achievements; stats:typeof stats;
};

/** Managed save: one writer per slot; coalesces edits made while a write is in flight. */
export type SyncState = 'pending' | 'saved' | 'offline' | 'conflict' | 'expired' | 'rejected';
export interface SaveOptions {
  slot?: string;
  delayMs?: number;
  onState?: (state: SyncState) => void;
  service?: typeof cloud;
  /** Opt in with a separate, local-only service. Never upload an unverified guest slot. */
  offlineService?: typeof cloud;
  /** Bound the initial read when local play is available. */
  loadTimeoutMs?: number;
  /** Include the authenticated user, game and backend in the key. */
  journal?: {key:string; storage:Storage; validate:(value:unknown)=>boolean};
  onLocalError?:()=>void;
  onDraftConflict?:()=>void;
}
export interface ManagedSave<T> {
  data: T;
  changed(): void;
  flush(keepalive?: boolean): Promise<boolean>;
  dispose(): void;
}
export declare function openSave<T>(initial: () => T, options?: SaveOptions): Promise<ManagedSave<T>>;

export interface LocalUsageSample {
  at:number;app:string;kind:'cloud'|'asset'|'cache';name:string;ms:number;
  status:number;bytes:number|null;source:string;
}
export declare function startUsageLog(app:string): {
  report(): {schema:number;generatedAt:number;enabled:boolean;persistent:boolean;limit:number;rows:LocalUsageSample[];
    summary:{calls:number;failed:number;rpcFiveMinuteWindows:number;observedBytes:number;
      browserHits:number;memoryHits:number;unknownTransfers:number}};
  measure<T>(source:string,name:string,fn:()=>Promise<T>):Promise<T>;
  cache(name:string,source:string,ms?:number):void;
  clear():void;toggle(on:boolean):void;dispose():void;
};
export declare function createAssetCache<T>(options:{
  limit:number;
  dispose?:(value:T,key:string)=>void;
  log?:(key:string,event:string,ms:number)=>void;
}):{
  load(key:string,loader:()=>Promise<T>):Promise<T>;
  pin(keys:string[]):void;drop(key:string):void;clear():void;size():number;
};
