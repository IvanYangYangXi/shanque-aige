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
export declare const time: { readonly dt: number; readonly elapsed: number; readonly frame: number };
export declare const rng: Rng;
export declare const input: {
  /** [x, y]，长度不超过 1；x 向右为正，y 向上（W）为正 */
  axis2(action: string): Vec2;
  axis(action: string): number;
  held(action: string): boolean;
  pressed(action: string): boolean;
  released(action: string): boolean;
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
  get<T extends TableRow = TableRow>(table: string, id: string): T | undefined;
  /** 按 id 取一行；不存在时抛错 */
  require<T extends TableRow = TableRow>(table: string, id: string): T;
  /** 一张表的全部行（按 id 排序）；表不存在时返回空数组 */
  rows<T extends TableRow = TableRow>(table: string): readonly T[];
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
  moveTo(target: BotTarget, o?: { action?: string; tolerance?: number }): boolean;
  moveAway(target: BotTarget, o?: { action?: string }): void;
  keepDistance(target: BotTarget, min: number, max: number, o?: { action?: string }): 'closer' | 'away' | 'ok';
  attackNearest(filter?: BotFilter & { range?: number; action?: string; moveAction?: string }): Entity | undefined;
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
export declare const SkyLight: ComponentType<Record<string, any>>;
