// run_input：按固定步注入动作序列（docs/07 第 8.2 节）。纯逻辑，不依赖 DOM。
import type { World } from '@aige/core';

export interface InputStep {
  do: 'hold' | 'press' | 'wait' | 'moveTo' | 'key';
  action?: string;
  value?: boolean | number | [number, number];
  seconds?: number;
  entity?: string;
  to?: string | [number, number, number];
  tolerance?: number;
  timeout?: number;
  code?: string;
}

export interface StepResult { i: number; do: InputStep['do']; status: 'done' | 'timeout' | 'aborted' | 'pending'; frames: number; finalDistance?: number }

export interface InputIssue { path: string; reason: string }

const FPS = 60;
const framesOf = (s: number | undefined) => Math.max(0, Math.round((s ?? 0) * FPS));
const posOf = (w: World, nameOrId: string): [number, number, number] | null => {
  const e = w.find(nameOrId);
  const p = e?.get<{ pos?: number[] } | undefined>('Transform')?.pos;
  return p ? [p[0]!, p[1]!, p[2]!] : null;
};

/** 校验步骤；返回问题列表（动作不存在、value 和动作类型不匹配、实体不存在、总时长超过 120 秒） */
export function validateSteps(w: World, steps: InputStep[]): InputIssue[] {
  const issues: InputIssue[] = [];
  const actions = w.input.actionNames();
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 100) return [{ path: 'steps', reason: '必须是 1～100 个步骤' }];
  let total = 0;
  steps.forEach((s, i) => {
    const p = 'steps[' + i + ']';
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
        total += s.seconds ?? 0;
        break;
      }
      case 'press': act(s.action); total += 1 / FPS; break;
      case 'wait': total += s.seconds ?? 0; break;
      case 'key': if (typeof s.code !== 'string') issues.push({ path: p + '.code', reason: '需要 KeyboardEvent.code，例如 KeyW' }); total += s.seconds ?? 0; break;
      case 'moveTo': {
        const t = act(s.action ?? 'move');
        if (t && t !== 'axis2') issues.push({ path: p + '.action', reason: 'moveTo 需要 axis2 类型的动作' });
        if (!s.entity || !w.find(s.entity)) issues.push({ path: p + '.entity', reason: '实体不存在：' + String(s.entity) });
        else if (!posOf(w, s.entity)) issues.push({ path: p + '.entity', reason: '实体没有 Transform' });
        if (typeof s.to === 'string') { if (!w.find(s.to)) issues.push({ path: p + '.to', reason: '目标实体不存在：' + s.to }); }
        else if (!(Array.isArray(s.to) && s.to.length === 3)) issues.push({ path: p + '.to', reason: 'to 必须是 [x, y, z] 或实体名 / ID' });
        total += s.timeout ?? 10;
        break;
      }
      default: issues.push({ path: p + '.do', reason: '必须是 hold / press / wait / moveTo / key' });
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

  private tick(): void {
    const inp = this.w.input;
    inp.clearInjected();
    while (this.i < this.steps.length) {
      const s = this.steps[this.i]!;
      const r = this.results[this.i]!;
      const next = (status: StepResult['status']) => { r.status = status; r.frames = this.stepFrames; this.i++; this.stepFrames = 0; this.lastTarget = null; };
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
        inp.inject(s.action ?? 'move', [dx / dist, -dz / dist]);
      } else {
        const n = s.do === 'press' ? 1 : framesOf(s.seconds);
        if (this.stepFrames >= n) { next('done'); continue; }
        if (s.do === 'hold') inp.inject(s.action!, s.value ?? true);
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
