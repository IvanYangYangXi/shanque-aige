// Bot 运行器（docs/04 第 11.3 节）：每个固定步开始时（world.beforeStep）调用 Bot 的 think，
// Bot 通过动作层注入输入（和 run_input 同一套 InputState.inject），不直接改游戏状态。纯逻辑，不依赖 Node 或 DOM。
import { moveInputFor, services, worldMatrixOf, type ActionValue, type BotChoice, type BotContext, type BotDef, type BotFilter, type BotTarget, type EntityHandle, type MoveSpace, type Rng, type Vec3, type World } from '@aige/core';

const isVec3 = (t: unknown): t is Vec3 => Array.isArray(t) && t.length === 3 && t.every((x) => typeof x === 'number');
/** 世界坐标（子实体按父子层级换算，和 run_input 的 moveTo 一致）；顶层实体直接取 Transform.pos */
const posOfHandle = (e: EntityHandle | undefined): Vec3 | null => {
  const p = e?.alive ? e.get<{ pos?: number[] } | undefined>('Transform')?.pos : undefined;
  if (!p) return null;
  if (!e!.parent) return [p[0]!, p[1]!, p[2]!];
  const w = e!.world;
  const m = worldMatrixOf((id) => { const r = w.entities.get(id); return r ? { parent: r.parent ?? null, tr: r.components.get('Transform') as never } : undefined; }, e!.id);
  return m ? [m[12]!, m[13]!, m[14]!] : [p[0]!, p[1]!, p[2]!];
};
const dist2 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export interface BotRunnerOptions {
  params?: Record<string, unknown>;
  /** 出错时回调（Bot 出错后本局停用 Bot） */
  onError?: (message: string, stack: string) => void;
}

/** 一局里的一个 Bot */
export class BotRunner implements BotContext {
  readonly memory: Record<string, unknown> = {};
  readonly params: Readonly<Record<string, unknown>>;
  readonly rng: Rng;
  /** 动作使用次数（汇总到 bot.actions） */
  readonly actionCounts: Record<string, number> = {};
  disabled = false;
  private pressedLast = new Set<string>();
  private pressedNow = new Set<string>();
  private selfId: string | null = null;
  private hook = () => this.tick();
  private started = false;

  constructor(readonly world: World, readonly def: BotDef, private opts: BotRunnerOptions = {}) {
    this.params = Object.freeze({ ...(opts.params ?? {}) });
    this.rng = world.rng.fork('aige.bot');
    world.input.beginInject();
    world.beforeStep.push(this.hook);
  }

  get time() { return { elapsed: this.world.time.elapsed, frame: this.world.time.fixedFrame }; }

  detach(): void {
    const k = this.world.beforeStep.indexOf(this.hook);
    if (k >= 0) this.world.beforeStep.splice(k, 1);
    this.world.input.endInject();
  }

  private guard(what: string, fn: () => void): void {
    if (this.disabled) return;
    const prev = this.world.currentSystem;
    // 让 Bot 里也能用 @aige/sdk 的 time / rng / events / input（events.read 以 aige.bot 为读者单独记位置）
    this.world.currentSystem = 'aige.bot';
    try { fn(); } catch (e) {
      this.disabled = true;
      const err = e as Error;
      this.opts.onError?.('Bot ' + this.def.name + ' 的 ' + what + ' 出错，本局停用 Bot：' + (err?.message ?? String(e)), String(err?.stack ?? ''));
    } finally { this.world.currentSystem = prev; }
  }

  private tick(): void {
    this.world.input.clearInjected();
    this.pressedLast = this.pressedNow;
    this.pressedNow = new Set();
    if (!this.started) { this.started = true; this.guard('init', () => this.def.init?.(this)); }
    this.guard('think', () => this.def.think(this));
  }

  /** 游戏要求做选择（ui.cards 等）：交给 Bot 的 choose，没有时随机 */
  decide(req: BotChoice): number {
    const n = req.options.length;
    if (n <= 0) return 0;
    let pick = -1;
    if (this.def.choose) this.guard('choose', () => { pick = this.def.choose!(this, req); });
    if (!(Number.isInteger(pick) && pick >= 0 && pick < n)) pick = Math.floor(this.rng.next() * n);
    this.actionCounts['choice:' + req.kind] = (this.actionCounts['choice:' + req.kind] ?? 0) + 1;
    return pick;
  }

  // ---------------- BotContext ----------------
  self(): EntityHandle | undefined {
    if (this.selfId) { const h = this.world.handle(this.selfId); if (h) return h; }
    const want = typeof this.params.entity === 'string' ? this.params.entity : null;
    const h = want ? this.world.find(want) : this.world.find('Player') ?? this.world.findAll({ tag: 'player' })[0];
    this.selfId = h?.id ?? null;
    return h;
  }

  hasAction(action: string): boolean { return !!this.world.input.actionType(action); }

  hold(action: string, value: ActionValue = true): void {
    this.world.input.inject(action, value);
    if (value !== false && !(Array.isArray(value) && value[0] === 0 && value[1] === 0) && value !== 0) this.pressedNow.add(action);
  }

  press(action: string): void {
    if (this.pressedLast.has(action)) return; // 上一步按着：本步先松开
    this.world.input.inject(action, true);
    this.pressedNow.add(action);
    this.actionCounts[action] = (this.actionCounts[action] ?? 0) + 1;
  }

  position(): Vec3 | null { return posOfHandle(this.self()); }

  positionOf(target: BotTarget): Vec3 | null {
    if (isVec3(target)) return [target[0], target[1], target[2]];
    if (typeof target === 'string') return posOfHandle(this.world.find(target));
    return posOfHandle(target as EntityHandle);
  }

  distanceTo(target: BotTarget): number {
    const a = this.position(), b = this.positionOf(target);
    return a && b ? dist2(a, b) : Infinity;
  }

  all(filter: BotFilter = {}): EntityHandle[] {
    const me = this.self();
    const p = this.position();
    const list: { e: EntityHandle; d: number; i: number }[] = [];
    let i = 0;
    for (const e of this.world.query(['Transform', ...(filter.components ?? [])])) {
      i++;
      if (me && e.id === me.id) continue;
      if (filter.tag !== undefined && !e.tags.includes(filter.tag)) continue;
      if (filter.name !== undefined && e.name !== filter.name) continue;
      const q = posOfHandle(e);
      const d = p && q ? dist2(p, q) : Infinity;
      if (filter.maxDistance !== undefined && !(d <= filter.maxDistance)) continue;
      if (filter.where && !filter.where(e)) continue;
      list.push({ e, d, i });
    }
    list.sort((a, b) => a.d - b.d || a.i - b.i);
    return list.map((x) => x.e);
  }

  nearest(filter: BotFilter = {}): EntityHandle | undefined { return this.all(filter)[0]; }

  /** 世界 XZ 方向 → 移动输入；space=camera 时按 camera.yaw() 换算（和 run_input 的 moveTo 同一个公式） */
  private steer(dx: number, dz: number, action: string, space: MoveSpace = 'world'): void {
    this.hold(action, moveInputFor(dx, dz, space === 'camera' ? services.camera.yaw() : 0));
  }

  moveTo(target: BotTarget, o: { action?: string; tolerance?: number; space?: MoveSpace } = {}): boolean {
    const a = this.position(), b = this.positionOf(target);
    if (!a || !b) return false;
    const tol = o.tolerance ?? 0.3;
    if (dist2(a, b) <= tol) return true;
    this.steer(b[0] - a[0], b[2] - a[2], o.action ?? 'move', o.space);
    return false;
  }

  moveAway(target: BotTarget, o: { action?: string; space?: MoveSpace } = {}): void {
    const a = this.position(), b = this.positionOf(target);
    if (!a || !b) return;
    let dx = a[0] - b[0], dz = a[2] - b[2];
    if (Math.hypot(dx, dz) < 1e-6) { const ang = this.rng.next() * Math.PI * 2; dx = Math.cos(ang); dz = Math.sin(ang); }
    this.steer(dx, dz, o.action ?? 'move', o.space);
  }

  keepDistance(target: BotTarget, min: number, max: number, o: { action?: string; space?: MoveSpace } = {}): 'closer' | 'away' | 'ok' {
    const d = this.distanceTo(target);
    if (!Number.isFinite(d)) return 'ok';
    if (d < min) { this.moveAway(target, o); return 'away'; }
    if (d > max) { this.moveTo(target, { action: o.action, tolerance: max, space: o.space }); return 'closer'; }
    return 'ok';
  }

  attackNearest(filter: BotFilter & { range?: number; action?: string; moveAction?: string; space?: MoveSpace } = {}): EntityHandle | undefined {
    const t = this.nearest(filter);
    if (!t) return undefined;
    const range = filter.range ?? 1.5;
    if (this.distanceTo(t) <= range) this.press(filter.action ?? 'attack');
    else this.moveTo(t, { action: filter.moveAction, tolerance: range * 0.9, space: filter.space });
    return t;
  }

  wander(o: { action?: string; interval?: number } = {}): void {
    const m = this.memory as { __wanderDir?: [number, number]; __wanderUntil?: number };
    if (!m.__wanderDir || (m.__wanderUntil ?? 0) <= this.world.time.elapsed) {
      const ang = this.rng.next() * Math.PI * 2;
      m.__wanderDir = [Math.cos(ang), Math.sin(ang)];
      m.__wanderUntil = this.world.time.elapsed + (o.interval ?? 1.5);
    }
    this.hold(o.action ?? 'move', [m.__wanderDir[0], m.__wanderDir[1]]);
  }

  choose<T>(options: readonly T[], rule: 'random' | 'first' | ((o: T, i: number) => number) = 'random'): number {
    if (!options.length) return -1;
    if (rule === 'first') return 0;
    if (rule === 'random') return Math.floor(this.rng.next() * options.length);
    let best = 0, bestScore = -Infinity;
    options.forEach((o, i) => { const s = rule(o, i); if (s > bestScore) { bestScore = s; best = i; } });
    return best;
  }
}