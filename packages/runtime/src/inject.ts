// run_input：按固定步注入动作序列（docs/07 第 8.2 节）。纯逻辑，不依赖 DOM。
import { moveInputFor, services, worldMatrixOf, type ActionValue, type MoveSpace, type World } from '@aige/core';

/** 同时注入的其他动作：按钮写 true（第一个固定步按下一次）或 'hold'（整段按住），axis 写数字、axis2 写 [x, y]（整段保持） */
export type AlsoValue = true | 'hold' | number | [number, number];

export interface InputStep {
  do: 'hold' | 'press' | 'wait' | 'moveTo' | 'key' | 'pointer';
  action?: string;
  value?: boolean | number | [number, number];
  seconds?: number;
  entity?: string;
  to?: string | [number, number, number];
  tolerance?: number;
  timeout?: number;
  code?: string;
  /** hold / moveTo：同时注入的其他动作（例如跑动中起跳 { "jump": true }） */
  also?: Record<string, AlsoValue>;
  /** moveTo：world（默认，x → 世界 +X、y → 世界 -Z）或 camera（按 camera.yaw() 换算，第三人称角色用） */
  space?: MoveSpace;
  /** pointer：鼠标指向的世界坐标（null = 移出视口） */
  world?: [number, number, number] | null;
  /** 任意步骤：这一步开始时先把鼠标指向这个世界坐标 */
  pointer?: [number, number, number] | null;
}

export interface StepResult { i: number; do: InputStep['do']; status: 'done' | 'timeout' | 'aborted' | 'pending'; frames: number; finalDistance?: number }

export interface InputIssue { path: string; reason: string }

const FPS = 60;
const framesOf = (s: number | undefined) => Math.max(0, Math.round((s ?? 0) * FPS));
/** 实体的世界坐标（预制体实例的子实体按父子层级换算） */
const posOf = (w: World, nameOrId: string): [number, number, number] | null => {
  const e = w.find(nameOrId);
  if (!e?.record.components.get('Transform')) return null;
  const m = worldMatrixOf((id) => { const r = w.entities.get(id); return r ? { parent: r.parent ?? null, tr: r.components.get('Transform') as never } : undefined; }, e.id);
  return m ? [m[12]!, m[13]!, m[14]!] : null;
};

/** 校验 also：动作存在、值和动作类型匹配、不能和主动作重复 */
function checkAlso(w: World, s: InputStep, p: string, main: string | undefined, issues: InputIssue[]): void {
  if (s.also === undefined) return;
  if (!s.also || typeof s.also !== 'object' || Array.isArray(s.also)) { issues.push({ path: p + '.also', reason: 'also 必须是 { 动作名: 值 } 对象' }); return; }
  for (const [name, v] of Object.entries(s.also)) {
    const q = p + '.also.' + name;
    const t = w.input.actionType(name);
    if (!t) { issues.push({ path: q, reason: '动作不存在：' + name + '；input.json 里的动作有：' + w.input.actionNames().join('、') }); continue; }
    if (name === main) { issues.push({ path: q, reason: '和本步的主动作重复' }); continue; }
    if (t === 'button' && v !== true && v !== 'hold') issues.push({ path: q, reason: '按钮类动作写 true（第一个固定步按一下）或 "hold"（整段按住）' });
    if (t === 'axis' && typeof v !== 'number') issues.push({ path: q, reason: 'axis 类动作写 -1～1 的数字' });
    if (t === 'axis2' && !(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number'))) issues.push({ path: q, reason: 'axis2 类动作写 [x, y]' });
  }
}

/** 校验步骤；返回问题列表（动作不存在、value 和动作类型不匹配、实体不存在、总时长超过 120 秒） */
export function validateSteps(w: World, steps: InputStep[]): InputIssue[] {
  const issues: InputIssue[] = [];
  const actions = w.input.actionNames();
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 100) return [{ path: 'steps', reason: '必须是 1～100 个步骤' }];
  let total = 0;
  const vec3 = (v: unknown) => v === null || (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)));
  steps.forEach((s, i) => {
    const p = 'steps[' + i + ']';
    if (s && s.pointer !== undefined && !vec3(s.pointer)) issues.push({ path: p + '.pointer', reason: 'pointer 必须是世界坐标 [x, y, z] 或 null' });
    const act = (name: string | undefined, field = 'action') => {
      const type = name ? w.input.actionType(name) : undefined;
      if (!type) issues.push({ path: p + '.' + field, reason: '动作不存在：' + String(name) + '；input.json 里的动作有：' + actions.join('、') });
      return type;
    };
    switch (s?.do) {
      case 'hold': {
        const t = act(s.action);
        if (t === 'button' && s.value !== undefined && typeof s.value !== 'boolean') issues.push({ path: p + '.value', reason: '按钮类动作不写 value（或写 true）' });
        if (t === 'axis' && typeof s.value !== 'number') issues.push({ path: p + '.value', reason: 'axis 类动作的 value 必须是 -1～1 的数字' });
        if (t === 'axis2' && !(Array.isArray(s.value) && s.value.length === 2 && s.value.every((x) => typeof x === 'number'))) issues.push({ path: p + '.value', reason: 'axis2 类动作的 value 必须是 [x, y]' });
        checkAlso(w, s, p, s.action, issues);
        total += s.seconds ?? 0;
        break;
      }
      case 'press': act(s.action); total += 1 / FPS; break;
      case 'wait': total += s.seconds ?? 0; break;
      case 'pointer': if (s.world === undefined || !vec3(s.world)) issues.push({ path: p + '.world', reason: 'pointer 步骤需要 world：世界坐标 [x, y, z]（或 null 表示移出视口）' }); total += s.seconds ?? 0; break;
      case 'key': if (typeof s.code !== 'string') issues.push({ path: p + '.code', reason: '需要 KeyboardEvent.code，例如 KeyW' }); total += s.seconds ?? 0; break;
      case 'moveTo': {
        const t = act(s.action ?? 'move');
        if (t && t !== 'axis2') issues.push({ path: p + '.action', reason: 'moveTo 需要 axis2 类型的动作' });
        if (!s.entity || !w.find(s.entity)) issues.push({ path: p + '.entity', reason: '实体不存在：' + String(s.entity) });
        else if (!posOf(w, s.entity)) issues.push({ path: p + '.entity', reason: '实体没有 Transform' });
        if (typeof s.to === 'string') { if (!w.find(s.to)) issues.push({ path: p + '.to', reason: '目标实体不存在：' + s.to }); }
        else if (!(Array.isArray(s.to) && s.to.length === 3)) issues.push({ path: p + '.to', reason: 'to 必须是 [x, y, z] 或实体名 / ID' });
        if (s.space !== undefined && s.space !== 'world' && s.space !== 'camera') issues.push({ path: p + '.space', reason: 'space 必须是 world 或 camera' });
        checkAlso(w, s, p, s.action ?? 'move', issues);
        total += s.timeout ?? 10;
        break;
      }
      default: issues.push({ path: p + '.do', reason: '必须是 hold / press / wait / moveTo / key / pointer' });
    }
    if ((s?.seconds ?? 0) < 0) issues.push({ path: p + '.seconds', reason: '不能为负数' });
  });
  if (total > 120) issues.push({ path: 'steps', reason: '整段总时长不能超过 120 秒（当前约 ' + total.toFixed(1) + ' 秒）' });
  return issues;
}

/** 执行一段输入序列：挂在 world.beforeStep 上，每个固定步设置注入值 */
export class InputDriver {
  readonly results: StepResult[];
  frames = 0;
  private i = 0;
  private stepFrames = 0;
  private lastTarget: [number, number, number] | null = null;
  private finished = false;
  private resolve!: () => void;
  readonly done: Promise<void>;
  private hook = () => this.tick();

  constructor(private w: World, private steps: InputStep[]) {
    this.results = steps.map((s, i) => ({ i, do: s.do, status: 'pending', frames: 0 }));
    this.done = new Promise((r) => { this.resolve = r; });
    w.input.beginInject();
    w.beforeStep.push(this.hook);
  }

  get completed(): boolean { return this.finished; }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    const k = this.w.beforeStep.indexOf(this.hook);
    if (k >= 0) this.w.beforeStep.splice(k, 1);
    this.w.input.endInject();
    this.resolve();
  }

  /** 中止：没执行完的步骤记为 aborted */
  abort(): void {
    for (const r of this.results) if (r.status === 'pending') r.status = 'aborted';
    this.finish();
  }

  /**
   * 无头推进前调用：把已经用完固定步的计时步骤（hold / press / wait / key）结算掉，序列全部结束时立即完成。
   * 这样 wait 0.5 秒正好推进 30 个固定步，不会为了“发现结束”多跑一步（moveTo 要看位置，留给 tick 判断）。
   */
  settle(): void {
    if (this.finished) return;
    while (this.i < this.steps.length) {
      const s = this.steps[this.i]!;
      if (s.do === 'moveTo') return;
      const n = s.do === 'press' ? 1 : framesOf(s.seconds);
      if (this.stepFrames < n) return;
      // 0 帧的步骤（pointer 默认 0 秒）在这里结算时也要把指针设上
      if (this.stepFrames === 0) { if (s.do === 'pointer') this.w.input.injectPointer(s.world ?? null); else if (s.pointer !== undefined) this.w.input.injectPointer(s.pointer); }
      const r = this.results[this.i]!;
      r.status = 'done'; r.frames = this.stepFrames; this.i++; this.stepFrames = 0; this.lastTarget = null;
    }
    this.finish();
  }

  /** also：按钮 true 只在本步的第一个固定步按下（之后松开，游戏里 pressed 恰好一次），'hold' 和轴类整段保持 */
  private injectAlso(s: InputStep): void {
    if (!s.also) return;
    for (const [name, v] of Object.entries(s.also)) {
      if (v === true) { if (this.stepFrames === 0) this.w.input.inject(name, true); }
      else this.w.input.inject(name, (v === 'hold' ? true : v) as ActionValue);
    }
  }

  private tick(): void {
    const inp = this.w.input;
    inp.clearInjected();
    while (this.i < this.steps.length) {
      const s = this.steps[this.i]!;
      const r = this.results[this.i]!;
      const next = (status: StepResult['status']) => { r.status = status; r.frames = this.stepFrames; this.i++; this.stepFrames = 0; this.lastTarget = null; };
      // 指针：步骤开始时设置，之后保持（像鼠标停在那里）
      if (this.stepFrames === 0) {
        if (s.do === 'pointer') inp.injectPointer(s.world ?? null);
        else if (s.pointer !== undefined) inp.injectPointer(s.pointer);
      }
      if (s.do === 'moveTo') {
        const me = posOf(this.w, s.entity!);
        const tgt = typeof s.to === 'string' ? posOf(this.w, s.to) ?? this.lastTarget : (s.to as [number, number, number]);
        if (typeof s.to === 'string' && tgt) this.lastTarget = tgt;
        if (!me || !tgt) { next('timeout'); continue; }
        const dx = tgt[0] - me[0], dz = tgt[2] - me[2];
        const dist = Math.hypot(dx, dz);
        r.finalDistance = Math.round(dist * 1000) / 1000;
        if (dist <= (s.tolerance ?? 0.3)) { next('done'); continue; }
        if (this.stepFrames >= framesOf(s.timeout ?? 10)) { next('timeout'); continue; }
        inp.inject(s.action ?? 'move', moveInputFor(dx, dz, s.space === 'camera' ? services.camera.yaw() : 0));
        this.injectAlso(s);
      } else {
        const n = s.do === 'press' ? 1 : framesOf(s.seconds);
        if (this.stepFrames >= n) { next('done'); continue; }
        if (s.do === 'hold') { inp.inject(s.action!, s.value ?? true); this.injectAlso(s); }
        else if (s.do === 'press') inp.inject(s.action!, true);
        else if (s.do === 'key') inp.injectKey(s.code!, true);
      }
      this.stepFrames++;
      this.frames++;
      return;
    }
    this.finish();
  }
}