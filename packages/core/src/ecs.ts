// 最小 ECS：实体 = id + 组件表；系统按阶段和 before/after 拓扑排序；逻辑以固定步长 60Hz 运行（docs/04 第 2 节）。
// M2-1 增加：运行中 spawn / destroy、find / findAll、事件队列、输入动作状态、Rng.fork（docs/04 第 13.2 节）。
import { newId } from './ids';
import { deepClone } from './json';
import { defaultsOf, fillEntityDefaults, getComponentDef, type ComponentDef, type ComponentValue } from './schema';
import type { SceneDoc } from './scene';
import { EventQueue } from './events';
import { InputState } from './input';
import { mainCameraOf } from './pointer';

export type Phase = 'input' | 'logic' | 'physics' | 'post-logic' | 'render-sync';
export const PHASES: readonly Phase[] = ['input', 'logic', 'physics', 'post-logic', 'render-sync'];
const FIXED_PHASES: readonly Phase[] = ['logic', 'physics', 'post-logic'];

type CompKey = string | ComponentDef;
const keyOf = (c: CompKey) => (typeof c === 'string' ? c : c?.name);

export interface EntityRecord {
  id: string;
  name: string;
  parent: string | null;
  tags: string[];
  components: Map<string, Record<string, unknown>>;
  /** destroy 之后为 false：立刻从查询结果里消失，固定步结束时真正移除 */
  alive?: boolean;
}

export class EntityHandle {
  constructor(readonly world: World, readonly record: EntityRecord) {}
  get id() { return this.record.id; }
  get name() { return this.record.name; }
  /** 父实体 ID（没有父实体时为 null） */
  get parent(): string | null { return this.record.parent ?? null; }
  get tags(): readonly string[] { return this.record.tags; }
  get alive() { return this.record.alive !== false && this.world.entities.get(this.record.id) === this.record; }
  has(c: CompKey) { return this.record.components.has(keyOf(c)); }
  get<D extends ComponentDef<any>>(c: D): ComponentValue<D> | undefined;
  get<T = any>(c: string): T;
  get(c: CompKey): unknown { return this.record.components.get(keyOf(c)); }
  set(c: CompKey, value: Record<string, unknown>) { this.record.components.set(keyOf(c), value); }
  /** 按 Schema 补齐默认值；已有这个组件时合并。返回组件数据。 */
  add<D extends ComponentDef<any>>(c: D | string, partial: Partial<ComponentValue<D>> | Record<string, unknown> = {}): ComponentValue<D> {
    const def = typeof c === 'string' ? getComponentDef(c) : c;
    const name = keyOf(c);
    const cur = this.record.components.get(name);
    const value = cur ? Object.assign(cur, deepClone(partial)) : { ...(def ? defaultsOf(def) : {}), ...deepClone(partial as Record<string, unknown>) };
    this.record.components.set(name, value);
    return value as ComponentValue<D>;
  }
  remove(c: CompKey) { this.record.components.delete(keyOf(c)); }
  destroy() { this.world.destroy(this); }
}

export interface SystemContext {
  world: World;
  entities: EntityHandle[];
  dt: number;
  /** render-sync 阶段：上一逻辑帧到下一逻辑帧之间的插值系数 */
  alpha: number;
}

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

export function defineSystem(def: SystemDef): SystemDef {
  return def;
}

/** 字符串 → 32 位哈希（FNV-1a），fork 派生种子用 */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** 可设种子的随机数（mulberry32），逻辑里禁止用 Math.random。 */
export class Rng {
  private s: number;
  private forks = new Map<string, Rng>();
  constructor(readonly seed = 1) { this.s = seed >>> 0; }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number) { return min + (max - min) * this.next(); }
  int(min: number, maxInclusive: number) { return Math.floor(this.range(min, maxInclusive + 1)); }
  chance(p: number) { return this.next() < p; }
  pick<T>(arr: readonly T[]): T | undefined { return arr.length ? arr[Math.floor(this.next() * arr.length)] : undefined; }
  /** 由主种子和 label 派生的独立随机流；同一个 label 总是返回同一个流 */
  fork(label: string): Rng {
    let r = this.forks.get(label);
    if (!r) { r = new Rng(hash32(this.seed + ':' + label)); this.forks.set(label, r); }
    return r;
  }
  /** 内部状态（测试和确定性检查用） */
  state(): number { return this.s; }
}

export interface SpawnSpec {
  name?: string;
  components?: Record<string, Record<string, unknown>> | Array<[CompKey, Record<string, unknown>?]>;
  tags?: string[];
  parent?: string | EntityHandle | null;
}

export interface FindAllFilter { name?: string; tag?: string; components?: CompKey[] }

/** 0 取消软件限帧，显示仍受设备刷新率约束。 */
export function isMaxFps(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

export class World {
  readonly entities = new Map<string, EntityRecord>();
  readonly fixedDt = 1 / 60;
  private fpsLimit = 60;
  get maxFps(): number { return this.fpsLimit; }
  set maxFps(n: number) {
    if (!isMaxFps(n)) throw new RangeError('maxFps 必须是非负安全整数，0 表示不限帧');
    this.fpsLimit = n;
  }
  readonly time = { elapsed: 0, frame: 0, fixedFrame: 0 };
  rng: Rng;
  readonly events = new EventQueue();
  readonly input = new InputState();
  /** debug.watch 的值 */
  readonly watches: Record<string, unknown> = {};
  /** 模块/系统的运行时数据（键由模块自己命名，例如 mod-encounter:goldCaches）：随 World 走，脚本热重载不重置 */
  readonly runtimeData = new Map<string, unknown>();
  /** 正在执行的系统名（events.read 按系统记录读取位置；模块级 SDK 对象据此判断是否在系统里调用） */
  currentSystem: string | null = null;
  /** 每个固定步开始前调用（输入锁存、run_input 注入） */
  readonly beforeStep: Array<() => void> = [];
  /** 实体创建 / 真正移除时通知（渲染同步、物理） */
  readonly onSpawn: Array<(e: EntityRecord) => void> = [];
  readonly onRemove: Array<(e: EntityRecord) => void> = [];
  private pendingRemove: EntityRecord[] = [];
  private systems: SystemDef[] = [];
  private schedule = new Map<Phase, SystemDef[]>();
  private acc = 0;
  /** 单帧最多补几个固定步，防止卡顿后“死亡螺旋” */
  maxSubSteps = 5;

  constructor(seed = 1) { this.rng = new Rng(seed); this.input.camera = () => mainCameraOf(this.entities); }

  static fromScene(doc: SceneDoc, seed = 1): World {
    const w = new World(seed);
    for (const e of doc.entities) {
      const comps = new Map<string, Record<string, unknown>>();
      for (const [k, v] of Object.entries(e.components)) comps.set(k, deepClone(v) as Record<string, unknown>);
      fillEntityDefaults(comps); // 场景文件里没写的项目 / 模块组件字段按 Schema 补默认值
      w.entities.set(e.id, { id: e.id, name: e.name, parent: e.parent, tags: [...(e.tags ?? [])], components: comps });
    }
    return w;
  }

  /** 全部实体的项目 / 模块组件补默认值（脚本组件登记之后调用）；返回补了几个字段 */
  fillComponentDefaults(): number {
    let n = 0;
    for (const r of this.entities.values()) n += fillEntityDefaults(r.components);
    return n;
  }

  handle(id: string): EntityHandle | undefined {
    const r = this.entities.get(id);
    return r && r.alive !== false ? new EntityHandle(this, r) : undefined;
  }

  query(comps: CompKey[] = []): EntityHandle[] {
    const keys = comps.map(keyOf);
    const out: EntityHandle[] = [];
    for (const r of this.entities.values()) if (r.alive !== false && keys.every((k) => r.components.has(k))) out.push(new EntityHandle(this, r));
    return out;
  }

  /** 按 ID 或名称找第一个实体（按场景顺序）；找不到返回 undefined */
  find(nameOrId: string): EntityHandle | undefined {
    const byId = this.handle(nameOrId);
    if (byId) return byId;
    for (const r of this.entities.values()) if (r.alive !== false && r.name === nameOrId) return new EntityHandle(this, r);
    return undefined;
  }

  findAll(f: FindAllFilter = {}): EntityHandle[] {
    return this.query(f.components ?? []).filter((e) => (f.name === undefined || e.name === f.name) && (f.tag === undefined || e.record.tags.includes(f.tag)));
  }

  /** 立即创建实体，马上能查询到 */
  spawn(spec: SpawnSpec = {}): EntityHandle {
    const comps = new Map<string, Record<string, unknown>>();
    const list: Array<[CompKey, Record<string, unknown> | undefined]> = Array.isArray(spec.components)
      ? spec.components.map(([c, v]) => [c, v])
      : Object.entries(spec.components ?? {});
    for (const [c, v] of list) {
      const name = keyOf(c);
      const def = typeof c === 'string' ? getComponentDef(c) : c;
      comps.set(name, { ...(def ? defaultsOf(def) : {}), ...deepClone(v ?? {}) });
    }
    if (!comps.has('Transform')) comps.set('Transform', { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] });
    const parent = spec.parent instanceof EntityHandle ? spec.parent.id : spec.parent ?? null;
    const r: EntityRecord = { id: newId('e'), name: spec.name ?? 'Entity', parent, tags: [...(spec.tags ?? [])], components: comps, alive: true };
    this.entities.set(r.id, r);
    for (const fn of this.onSpawn) fn(r);
    return new EntityHandle(this, r);
  }

  /** 立刻从查询结果里消失；当前固定步结束时真正移除（包括子实体） */
  destroy(e: EntityHandle | string): void {
    const id = typeof e === 'string' ? e : e.id;
    const r = this.entities.get(id);
    if (!r || r.alive === false) return;
    r.alive = false;
    this.pendingRemove.push(r);
    for (const c of this.entities.values()) if (c.parent === id) this.destroy(c.id);
  }

  /** 把已 destroy 的实体真正移除（固定步结束时自动调用） */
  flushRemoved(): void {
    const list = this.pendingRemove;
    this.pendingRemove = [];
    for (const r of list) {
      if (this.entities.get(r.id) !== r) continue;
      this.entities.delete(r.id);
      for (const fn of this.onRemove) fn(r);
    }
  }

  hasSystem(name: string): boolean { return this.systems.some((s) => s.name === name); }
  listSystems(): readonly SystemDef[] { return this.systems; }

  addSystem(def: SystemDef): void {
    this.addSystems([def]);
  }

  /** 一次登记多个系统（先全部加入再排序，最后依次 init），用于热重载 */
  addSystems(defs: SystemDef[], init = true): void {
    for (const def of defs) {
      if (this.systems.some((s) => s.name === def.name)) throw new Error('系统重名：' + def.name);
      this.systems.push(def);
    }
    this.rebuild();
    if (init) for (const def of defs) this.callIn(def.name, () => def.init?.(this));
  }

  removeSystem(name: string): void {
    const s = this.systems.find((x) => x.name === name);
    if (!s) return;
    this.callIn(s.name, () => s.dispose?.(this));
    this.systems = this.systems.filter((x) => x !== s);
    this.rebuild();
  }

  dispose(): void {
    for (const s of [...this.systems].reverse()) this.callIn(s.name, () => s.dispose?.(this));
    this.systems = [];
    this.schedule.clear();
  }

  private callIn(name: string, fn: () => void): void {
    const prev = this.currentSystem;
    this.currentSystem = name;
    try { fn(); } finally { this.currentSystem = prev; }
  }

  /** 每个阶段内按 before/after 做拓扑排序；没有约束的按登记顺序；有环时抛错。 */
  private rebuild(): void {
    this.schedule.clear();
    for (const phase of PHASES) {
      const list = this.systems.filter((s) => s.phase === phase);
      const names = new Set(list.map((s) => s.name));
      const edges = new Map<string, Set<string>>(list.map((s) => [s.name, new Set<string>()]));
      for (const s of list) {
        for (const b of s.before ?? []) if (names.has(b)) edges.get(s.name)!.add(b);
        for (const a of s.after ?? []) if (names.has(a)) edges.get(a)!.add(s.name);
      }
      const indeg = new Map(list.map((s) => [s.name, 0]));
      for (const tos of edges.values()) for (const to of tos) indeg.set(to, indeg.get(to)! + 1);
      const order: SystemDef[] = [];
      const done = new Set<string>();
      // 每次取登记顺序里第一个入度为 0 的，保证顺序确定
      while (order.length < list.length) {
        const n = list.find((s) => !done.has(s.name) && indeg.get(s.name) === 0);
        if (!n) throw new Error('系统顺序存在循环依赖（阶段 ' + phase + '）');
        done.add(n.name);
        order.push(n);
        for (const to of edges.get(n.name)!) indeg.set(to, indeg.get(to)! - 1);
      }
      this.schedule.set(phase, order);
    }
  }

  private run(phase: Phase, dt: number, alpha: number): void {
    for (const s of this.schedule.get(phase) ?? []) {
      this.currentSystem = s.name;
      try { s.update({ world: this, entities: this.query(s.query), dt, alpha }); } finally { this.currentSystem = null; }
    }
  }

  /** 执行一个固定步：beforeStep → logic → physics → post-logic → 移除已 destroy 的实体 */
  private fixedStep(): void {
    for (const fn of this.beforeStep) fn();
    this.input.step();
    for (const p of FIXED_PHASES) this.run(p, this.fixedDt, 0);
    this.flushRemoved();
    this.time.elapsed += this.fixedDt;
    this.time.fixedFrame++;
    this.events.prune(this.time.fixedFrame);
  }

  /** 推进一帧（dt 为真实经过的秒数）。返回本帧执行的固定步数。 */
  frame(dt: number): number {
    this.run('input', dt, 0);
    this.acc += Math.min(dt, this.fixedDt * this.maxSubSteps);
    let steps = 0;
    while (this.acc >= this.fixedDt) {
      this.fixedStep();
      this.acc -= this.fixedDt;
      steps++;
    }
    this.time.frame++;
    this.run('render-sync', dt, this.acc / this.fixedDt);
    return steps;
  }

  /** 无头推进：直接执行 n 个固定步（无头模拟、run_input realtime=false 和测试用）。 */
  stepFixed(n = 1): void {
    for (let i = 0; i < n; i++) this.fixedStep();
  }

  /** 只执行 render-sync（无头推进之后刷新画面） */
  renderSync(): void {
    this.run('render-sync', 0, 0);
  }
}
