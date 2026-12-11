// 最小 ECS：实体 = id + 组件表；系统按阶段和 before/after 拓扑排序；逻辑以固定步长 60Hz 运行（docs/04 第 2 节）。
import { deepClone } from './json';
import type { ComponentDef } from './schema';
import type { SceneDoc } from './scene';

export type Phase = 'input' | 'logic' | 'physics' | 'post-logic' | 'render-sync';
export const PHASES: readonly Phase[] = ['input', 'logic', 'physics', 'post-logic', 'render-sync'];
const FIXED_PHASES = new Set<Phase>(['logic', 'physics', 'post-logic']);

type CompKey = string | ComponentDef;
const keyOf = (c: CompKey) => (typeof c === 'string' ? c : c.name);

export interface EntityRecord {
  id: string;
  name: string;
  parent: string | null;
  tags: string[];
  components: Map<string, Record<string, unknown>>;
}

export class EntityHandle {
  constructor(readonly world: World, readonly record: EntityRecord) {}
  get id() { return this.record.id; }
  get name() { return this.record.name; }
  has(c: CompKey) { return this.record.components.has(keyOf(c)); }
  get<T = Record<string, unknown>>(c: CompKey): T { return this.record.components.get(keyOf(c)) as T; }
  set(c: CompKey, value: Record<string, unknown>) { this.record.components.set(keyOf(c), value); }
  remove(c: CompKey) { this.record.components.delete(keyOf(c)); }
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

/** 可设种子的随机数（mulberry32），逻辑里禁止用 Math.random。 */
export class Rng {
  private s: number;
  constructor(seed = 1) { this.s = seed >>> 0; }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number) { return min + (max - min) * this.next(); }
  int(min: number, maxInclusive: number) { return Math.floor(this.range(min, maxInclusive + 1)); }
}

export class World {
  readonly entities = new Map<string, EntityRecord>();
  readonly fixedDt = 1 / 60;
  readonly time = { elapsed: 0, frame: 0, fixedFrame: 0 };
  rng: Rng;
  private systems: SystemDef[] = [];
  private schedule = new Map<Phase, SystemDef[]>();
  private acc = 0;
  /** 单帧最多补几个固定步，防止卡顿后“死亡螺旋” */
  maxSubSteps = 5;

  constructor(seed = 1) { this.rng = new Rng(seed); }

  static fromScene(doc: SceneDoc, seed = 1): World {
    const w = new World(seed);
    for (const e of doc.entities) {
      const comps = new Map<string, Record<string, unknown>>();
      for (const [k, v] of Object.entries(e.components)) comps.set(k, deepClone(v) as Record<string, unknown>);
      w.entities.set(e.id, { id: e.id, name: e.name, parent: e.parent, tags: [...(e.tags ?? [])], components: comps });
    }
    return w;
  }

  handle(id: string): EntityHandle | undefined {
    const r = this.entities.get(id);
    return r && new EntityHandle(this, r);
  }

  query(comps: CompKey[] = []): EntityHandle[] {
    const keys = comps.map(keyOf);
    const out: EntityHandle[] = [];
    for (const r of this.entities.values()) if (keys.every((k) => r.components.has(k))) out.push(new EntityHandle(this, r));
    return out;
  }

  addSystem(def: SystemDef): void {
    if (this.systems.some((s) => s.name === def.name)) throw new Error('系统重名：' + def.name);
    this.systems.push(def);
    this.rebuild();
    def.init?.(this);
  }

  removeSystem(name: string): void {
    const s = this.systems.find((x) => x.name === name);
    if (!s) return;
    s.dispose?.(this);
    this.systems = this.systems.filter((x) => x !== s);
    this.rebuild();
  }

  dispose(): void {
    for (const s of [...this.systems].reverse()) s.dispose?.(this);
    this.systems = [];
    this.schedule.clear();
  }

  /** 每个阶段内按 before/after 做拓扑排序；有环时抛错。 */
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
      const ready = list.filter((s) => indeg.get(s.name) === 0).map((s) => s.name);
      const order: SystemDef[] = [];
      while (ready.length) {
        const n = ready.shift()!;
        order.push(list.find((s) => s.name === n)!);
        for (const to of edges.get(n)!) { indeg.set(to, indeg.get(to)! - 1); if (indeg.get(to) === 0) ready.push(to); }
      }
      if (order.length !== list.length) throw new Error('系统顺序存在循环依赖（阶段 ' + phase + '）');
      this.schedule.set(phase, order);
    }
  }

  private run(phase: Phase, dt: number, alpha: number): void {
    for (const s of this.schedule.get(phase) ?? []) s.update({ world: this, entities: this.query(s.query), dt, alpha });
  }

  /** 推进一帧（dt 为真实经过的秒数）。返回本帧执行的固定步数。 */
  frame(dt: number): number {
    this.run('input', dt, 0);
    this.acc += Math.min(dt, this.fixedDt * this.maxSubSteps);
    let steps = 0;
    while (this.acc >= this.fixedDt) {
      for (const p of FIXED_PHASES) this.run(p, this.fixedDt, 0);
      this.acc -= this.fixedDt;
      this.time.elapsed += this.fixedDt;
      this.time.fixedFrame++;
      steps++;
    }
    this.time.frame++;
    this.run('render-sync', dt, this.acc / this.fixedDt);
    return steps;
  }

  /** 无头推进：直接执行 n 个固定步（无头模拟和测试用）。 */
  stepFixed(n = 1): void {
    for (let i = 0; i < n; i++) {
      for (const p of FIXED_PHASES) this.run(p, this.fixedDt, 0);
      this.time.elapsed += this.fixedDt;
      this.time.fixedFrame++;
    }
  }
}
