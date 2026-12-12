// 动画图（AnimationGraph）的逻辑部分：状态机、参数、一维混合、过渡淡入淡出、动画事件。
// 纯逻辑，不依赖 three，Node 里也能跑（无头模拟用）。客户端按 weights() 的结果驱动 AnimationMixer（docs/04 第 9 节）。

export type AnimParamValue = number | boolean;
export type AnimParamDecl = number | boolean | 'trigger';

export interface AnimCondition {
  param: string;
  /** trigger：触发器被置位；true / false：布尔参数；> < >= <= == !=：和 value 比较 */
  op: '>' | '<' | '>=' | '<=' | '==' | '!=' | 'true' | 'false' | 'trigger';
  value?: number | boolean;
}

export interface AnimStateDef {
  /** 播放的片段名；用 blend 时可以不填 */
  clip?: string;
  speed?: number;
  loop?: boolean;
  /** 一维混合：按参数值在相邻两个片段之间插值权重，例如 speed 0→Idle、1→Walk、3→Run */
  blend?: { param: string; clips: { clip: string; at: number }[] };
  /** 动画事件：归一化时间（0～1）到达时发出 */
  events?: { time: number; name: string }[];
}

export interface AnimTransitionDef {
  /** 起始状态名，'*' 表示任意状态 */
  from: string;
  to: string;
  /** 全部满足才过渡；为空时只看 exitTime */
  when?: AnimCondition[];
  /** 归一化时间到达这个值后才允许过渡（0～1，可以大于 1 表示播放多遍后） */
  exitTime?: number;
  /** 淡入淡出时长（秒），默认 0.2 */
  duration?: number;
}

export interface AnimGraphDef {
  name: string;
  params?: Record<string, AnimParamDecl>;
  initial: string;
  states: Record<string, AnimStateDef>;
  transitions?: AnimTransitionDef[];
}

export interface AnimWeight { clip: string; weight: number; /** 片段内的时间（秒） */ time: number; loop: boolean }

const graphs = new Map<string, AnimGraphDef>();

/** 注册动画图（脚本里调用；Animator.graph 填这里的 name）。同名覆盖，支持热重载。 */
export function defineAnimGraph(def: AnimGraphDef): AnimGraphDef {
  const issues = validateAnimGraph(def);
  if (issues.length) throw new Error('动画图 ' + def.name + ' 有问题：' + issues.join('；'));
  graphs.set(def.name, def);
  return def;
}

export function getAnimGraph(name: string): AnimGraphDef | undefined { return graphs.get(name); }

export function validateAnimGraph(def: AnimGraphDef): string[] {
  const out: string[] = [];
  if (!def.name) out.push('缺少 name');
  if (!def.states[def.initial]) out.push('initial 状态 ' + def.initial + ' 不存在');
  for (const [k, s] of Object.entries(def.states)) {
    if (!s.clip && !s.blend?.clips.length) out.push('状态 ' + k + ' 没有 clip 也没有 blend');
    if (s.blend && !(s.blend.param in (def.params ?? {}))) out.push('状态 ' + k + ' 的混合参数 ' + s.blend.param + ' 没有在 params 里声明');
  }
  for (const tr of def.transitions ?? []) {
    if (tr.from !== '*' && !def.states[tr.from]) out.push('过渡的 from ' + tr.from + ' 不存在');
    if (!def.states[tr.to]) out.push('过渡的 to ' + tr.to + ' 不存在');
    for (const c of tr.when ?? []) if (!(c.param in (def.params ?? {}))) out.push('过渡条件的参数 ' + c.param + ' 没有在 params 里声明');
  }
  return out;
}

/** 片段时长查询：客户端用真实片段，无头模拟默认 1 秒 */
export type ClipDuration = (clip: string) => number;

interface Playing { state: string; time: number }

/** 一个实体上的动画图运行状态 */
export class AnimGraphState {
  readonly params = new Map<string, AnimParamValue>();
  private triggers = new Set<string>();
  current: Playing;
  /** 正在淡出的上一个状态 */
  previous: Playing | null = null;
  private fade = { t: 0, duration: 0 };

  constructor(readonly def: AnimGraphDef, private duration: ClipDuration = () => 1) {
    for (const [k, v] of Object.entries(def.params ?? {})) if (v !== 'trigger') this.params.set(k, v);
    this.current = { state: def.initial, time: 0 };
  }

  setParam(name: string, v: AnimParamValue): void {
    const decl = this.def.params?.[name];
    if (decl === undefined) throw new Error('动画图 ' + this.def.name + ' 没有参数 ' + name);
    if (decl === 'trigger') { if (v) this.triggers.add(name); else this.triggers.delete(name); return; }
    this.params.set(name, v);
  }

  getParam(name: string): AnimParamValue | undefined { return this.triggers.has(name) ? true : this.params.get(name); }

  trigger(name: string): void { this.setParam(name, true); }

  /** 直接切到某个状态（可选淡入时长） */
  play(state: string, duration = 0.2): void {
    if (!this.def.states[state]) throw new Error('动画图 ' + this.def.name + ' 没有状态 ' + state);
    this.enter(state, duration);
  }

  /** 状态的长度（秒）：混合状态取权重最大的片段 */
  stateLength(state: string): number {
    const s = this.def.states[state]!;
    const clips = this.clipWeights(s);
    let best = clips[0];
    for (const c of clips) if (c.w > (best?.w ?? -1)) best = c;
    return Math.max(1e-3, best ? this.duration(best.clip) : 1);
  }

  normalizedTime(p: Playing = this.current): number { return p.time / this.stateLength(p.state); }

  private clipWeights(s: AnimStateDef): { clip: string; w: number }[] {
    if (!s.blend?.clips.length) return s.clip ? [{ clip: s.clip, w: 1 }] : [];
    const v = Number(this.params.get(s.blend.param) ?? 0);
    const cs = [...s.blend.clips].sort((a, b) => a.at - b.at);
    if (v <= cs[0]!.at) return [{ clip: cs[0]!.clip, w: 1 }];
    if (v >= cs.at(-1)!.at) return [{ clip: cs.at(-1)!.clip, w: 1 }];
    for (let i = 0; i < cs.length - 1; i++) {
      const a = cs[i]!, b = cs[i + 1]!;
      if (v >= a.at && v <= b.at) { const k = (v - a.at) / Math.max(1e-6, b.at - a.at); return [{ clip: a.clip, w: 1 - k }, { clip: b.clip, w: k }]; }
    }
    return [];
  }

  private check(c: AnimCondition): boolean {
    if (c.op === 'trigger') return this.triggers.has(c.param);
    const v = this.params.get(c.param);
    switch (c.op) {
      case 'true': return v === true;
      case 'false': return v === false || v === undefined;
      case '>': return Number(v) > Number(c.value);
      case '<': return Number(v) < Number(c.value);
      case '>=': return Number(v) >= Number(c.value);
      case '<=': return Number(v) <= Number(c.value);
      case '==': return v === c.value;
      case '!=': return v !== c.value;
    }
  }

  private enter(state: string, duration: number): void {
    this.previous = duration > 0 ? { ...this.current } : null;
    this.current = { state, time: 0 };
    this.fade = { t: 0, duration };
  }

  /** 推进 dt 秒，返回本步发出的动画事件名 */
  update(dt: number, speed = 1): string[] {
    const events: string[] = [];
    // 过渡：按声明顺序取第一个满足条件的
    for (const tr of this.def.transitions ?? []) {
      if (tr.from !== '*' && tr.from !== this.current.state) continue;
      if (tr.from === '*' && tr.to === this.current.state) continue;
      if (tr.exitTime !== undefined && this.normalizedTime() < tr.exitTime) continue;
      if (!(tr.when ?? []).every((c) => this.check(c))) continue;
      if (!tr.when?.length && tr.exitTime === undefined) continue;
      for (const c of tr.when ?? []) if (c.op === 'trigger') this.triggers.delete(c.param);
      this.enter(tr.to, tr.duration ?? 0.2);
      break;
    }
    const s = this.def.states[this.current.state]!;
    const len = this.stateLength(this.current.state);
    const before = this.current.time / len;
    this.current.time += dt * speed * (s.speed ?? 1);
    const after = this.current.time / len;
    for (const ev of s.events ?? []) {
      // 循环片段每一遍都发；跨过 n + ev.time 就算到达
      const loop = s.loop ?? true;
      for (let k = Math.floor(before); k <= Math.floor(after); k++) {
        const at = k + ev.time;
        if (at > before && at <= after && (loop || k === 0)) events.push(ev.name);
      }
      if (before === 0 && ev.time === 0) events.push(ev.name);
    }
    if (this.previous) {
      const ps = this.def.states[this.previous.state]!;
      this.previous.time += dt * speed * (ps.speed ?? 1);
      this.fade.t += dt;
      if (this.fade.t >= this.fade.duration) this.previous = null;
    }
    return events;
  }

  /** 当前每个片段的权重和时间（客户端据此设置 AnimationAction） */
  weights(): AnimWeight[] {
    const out = new Map<string, AnimWeight>();
    const add = (p: Playing, k: number) => {
      const s = this.def.states[p.state]!;
      const loop = s.loop ?? true;
      for (const c of this.clipWeights(s)) {
        const d = Math.max(1e-3, this.duration(c.clip));
        // 混合状态里各片段按归一化时间同步（走和跑的步频对齐）
        const n = p.time / this.stateLength(p.state);
        const time = loop ? (n - Math.floor(n)) * d : Math.min(n, 1) * d;
        const prev = out.get(c.clip);
        if (prev) prev.weight += c.w * k;
        else out.set(c.clip, { clip: c.clip, weight: c.w * k, time, loop });
      }
    };
    const f = this.previous && this.fade.duration > 0 ? Math.min(1, this.fade.t / this.fade.duration) : 1;
    add(this.current, f);
    if (this.previous && f < 1) add(this.previous, 1 - f);
    return [...out.values()];
  }
}
