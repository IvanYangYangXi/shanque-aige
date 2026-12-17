// 输入动作状态（docs/04 第 13.2.6 节）：纯逻辑，Node 里也能跑。
// 按键来源：真实键盘鼠标（keyDown / keyUp）或 run_input 注入（inject）；注入期间屏蔽真实按键。
import { rayGround, screenToRay, worldToScreen, type PointerCamera, type PointerRay } from './pointer';
import type { Vec3 } from './schema';
import { validateTouch, type TouchConfig } from './touch';

export const INPUT_FORMAT = 'aige.input/1';

export type ActionType = 'button' | 'axis' | 'axis2';
export interface Axis2Keys { up: string; down: string; left: string; right: string }
export interface AxisKeys { negative: string; positive: string }
export interface ActionConfig { type: ActionType; keys: Array<string | Axis2Keys | AxisKeys> }
export interface InputConfig { format: typeof INPUT_FORMAT; actions: Record<string, ActionConfig>; /** 触屏操作（虚拟摇杆、按钮），见 touch.ts；不写时按动作自动生成 */ touch?: TouchConfig }

/** 项目里没有 settings/input.json 时使用（和 blank-3d 模板相同） */
export const DEFAULT_INPUT_CONFIG: InputConfig = {
  format: INPUT_FORMAT,
  actions: {
    move: { type: 'axis2', keys: [{ up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }] },
    jump: { type: 'button', keys: ['Space'] },
    interact: { type: 'button', keys: ['KeyE'] },
    attack: { type: 'button', keys: ['Mouse0'] },
    dash: { type: 'button', keys: ['ShiftLeft'] },
  },
};

/** 校验 input.json；返回规范化后的配置和问题列表 */
export function parseInputConfig(raw: unknown): { config: InputConfig; issues: string[] } {
  const issues: string[] = [];
  const r = raw as Partial<InputConfig> | null;
  if (!r || typeof r !== 'object' || typeof r.actions !== 'object' || r.actions === null) return { config: DEFAULT_INPUT_CONFIG, issues: ['input.json 必须是 { "format": "aige.input/1", "actions": { … } }'] };
  const actions: Record<string, ActionConfig> = {};
  for (const [name, a] of Object.entries(r.actions)) {
    if (!a || !['button', 'axis', 'axis2'].includes(a.type) || !Array.isArray(a.keys)) { issues.push('动作 ' + name + '：type 必须是 button / axis / axis2，keys 必须是数组'); continue; }
    actions[name] = { type: a.type, keys: a.keys };
  }
  const t = validateTouch((r as { touch?: unknown }).touch, actions);
  issues.push(...t.issues);
  return { config: t.touch ? { format: INPUT_FORMAT, actions, touch: t.touch } : { format: INPUT_FORMAT, actions }, issues };
}

export type ActionValue = boolean | number | [number, number];

interface ActionState { held: boolean; prevHeld: boolean; pressed: boolean; released: boolean; latchDown: boolean; latchUp: boolean; value: ActionValue }

const zero = (t: ActionType): ActionValue => (t === 'button' ? false : t === 'axis' ? 0 : [0, 0]);

export class InputState {
  private config: InputConfig = DEFAULT_INPUT_CONFIG;
  private down = new Set<string>();
  private states = new Map<string, ActionState>();
  /** 注入的动作值（run_input）；不为 null 时屏蔽真实按键 */
  private injected: Map<string, ActionValue> | null = null;
  /** 注入的原始按键（run_input 的 key 步骤） */
  private injectedKeys = new Set<string>();
  /** 真实鼠标：视口内的像素坐标和视口大小（离开视口时为 null） */
  private ptrScreen: [number, number] | null = null;
  private viewSize: [number, number] | null = null;
  /** run_input 注入的指针（指向的世界坐标）；整段序列内保持，序列结束时清除 */
  private injectedPointer: Vec3 | null = null;
  /** 本固定步的指针快照（step() 时计算，同一步里读到的值一致） */
  private ptr: { screen: [number, number] | null; ray: PointerRay | null } = { screen: null, ray: null };
  /** 锁定意图和实际状态分开：浏览器可拒绝请求，或由玩家用 Esc 主动退出。 */
  private wantsLock = false;
  private hasLock = false;
  private lockStep = false;
  private sumX = 0;
  private sumY = 0;
  private stepX = 0;
  private stepY = 0;
  private lockDriver: ((on: boolean) => void) | null = null;
  /** 触屏控件（虚拟摇杆、按钮）给的动作值；和键盘合并，注入期间屏蔽 */
  private touch = new Map<string, ActionValue>();
  /** 主相机（World 构造时接上；无头环境没有相机时返回 null） */
  camera: (() => PointerCamera | null) | null = null;

  constructor(config: InputConfig = DEFAULT_INPUT_CONFIG) { this.setConfig(config); }

  setConfig(config: InputConfig): void {
    this.config = config;
    for (const [name, a] of Object.entries(config.actions)) {
      const s = this.states.get(name);
      if (!s) this.states.set(name, { held: false, prevHeld: false, pressed: false, released: false, latchDown: false, latchUp: false, value: zero(a.type) });
      else if (typeof s.value !== typeof zero(a.type) || Array.isArray(s.value) !== Array.isArray(zero(a.type))) s.value = zero(a.type);
    }
    for (const k of [...this.states.keys()]) if (!(k in config.actions)) this.states.delete(k);
  }

  getConfig(): InputConfig { return this.config; }
  actionNames(): string[] { return Object.keys(this.config.actions); }
  actionType(name: string): ActionType | undefined { return this.config.actions[name]?.type; }

  private require(name: string): ActionState {
    const s = this.states.get(name);
    if (!s) throw new Error('输入动作不存在：' + name + '；settings/input.json 里的动作有：' + (this.actionNames().join('、') || '（无）'));
    return s;
  }

  // ---- 真实键盘鼠标 ----
  keyDown(code: string): void {
    if (this.down.has(code)) return;
    this.down.add(code);
    if (this.injected) return;
    for (const [name, a] of Object.entries(this.config.actions)) if (a.type === 'button' && a.keys.includes(code)) this.states.get(name)!.latchDown = true;
  }
  keyUp(code: string): void {
    if (!this.down.delete(code)) return;
    if (this.injected) return;
    for (const [name, a] of Object.entries(this.config.actions)) if (a.type === 'button' && a.keys.includes(code)) this.states.get(name)!.latchUp = true;
  }
  /** 鼠标在游戏视口里移动：x, y 是相对视口左上角的 CSS 像素，w, h 是视口大小 */
  setPointer(x: number, y: number, w: number, h: number): void { this.ptrScreen = [x, y]; this.viewSize = [w, h]; }
  /** 鼠标离开游戏视口 */
  clearPointer(): void { this.ptrScreen = null; }
  /** DOM 宿主在场景开始 / 结束时接入或移除。无头环境不依赖浏览器。 */
  bindPointerLock(driver: ((on: boolean) => void) | null): void {
    this.lockDriver = driver;
    if (this.wantsLock) driver?.(true);
  }
  setPointerLock(on: boolean): void {
    if (this.injected || this.wantsLock === on) return;
    this.wantsLock = on;
    this.lockDriver?.(on);
  }
  /** 只由宿主回写；任何锁定边界均丢弃前一段未采样的运动。 */
  reportPointerLock(on: boolean): void {
    this.hasLock = on;
    this.sumX = this.sumY = 0;
    this.clearPointer();
  }
  addPointerDelta(dx: number, dy: number): void {
    if (!this.hasLock || this.injected || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    this.sumX += dx;
    this.sumY += dy;
  }
  /** 触屏控件：设置一个动作的值（button 用 true / false，axis2 用 [x, y]）；null 表示松开 */
  setTouch(name: string, value: ActionValue | null): void {
    const a = this.config.actions[name];
    const s = this.states.get(name);
    if (!a || !s) return;
    const was = this.touch.get(name);
    if (value === null || value === false) this.touch.delete(name); else this.touch.set(name, value);
    if (this.injected || a.type !== 'button') return;
    if (value === true && was !== true) s.latchDown = true;
    if (value !== true && was === true) s.latchUp = true;
  }
  /** 松开全部触屏控件 */
  clearTouch(): void { for (const k of [...this.touch.keys()]) this.setTouch(k, null); }
  /** 当前触屏给的动作值（测试、调试用） */
  touchValues(): Record<string, ActionValue> { return Object.fromEntries(this.touch); }
  /** 失去焦点时松开全部按键 */
  releaseAll(): void { for (const c of [...this.down]) this.keyUp(c); }

  // ---- run_input 注入 ----
  /** 开始注入：屏蔽真实按键，所有动作归零 */
  beginInject(): void { this.injected = new Map(); this.injectedKeys.clear(); this.injectedPointer = null; this.sumX = this.sumY = 0; }
  /** 设置一个动作在接下来的固定步里的值（button 用 true/false） */
  inject(name: string, value: ActionValue): void {
    if (!this.injected) this.beginInject();
    this.require(name);
    this.injected!.set(name, value);
  }
  injectKey(code: string, down: boolean): void {
    if (!this.injected) this.beginInject();
    if (down) this.injectedKeys.add(code); else this.injectedKeys.delete(code);
  }
  /** 注入指针指向的世界坐标（null = 不指向任何地方）；在接下来的固定步里一直保持，直到再次设置或注入结束 */
  injectPointer(world: Vec3 | null): void {
    if (!this.injected) this.beginInject();
    this.injectedPointer = world ? [world[0], world[1], world[2]] : null;
  }
  /** 清掉本步注入的动作和按键（指针保持，像鼠标停在原处） */
  clearInjected(): void { this.injected?.clear(); this.injectedKeys.clear(); }
  /** 结束注入，恢复真实按键和鼠标 */
  endInject(): void { this.injected = null; this.injectedKeys.clear(); this.injectedPointer = null; }
  get injecting(): boolean { return this.injected !== null; }

  private keyHeld(code: string): boolean { return this.injected ? this.injectedKeys.has(code) : this.down.has(code); }

  private computeFromKeys(a: ActionConfig, name: string): ActionValue {
    const tv = this.injected ? undefined : this.touch.get(name);
    if (a.type === 'button') return tv === true || a.keys.some((k) => typeof k === 'string' && this.keyHeld(k));
    if (a.type === 'axis') {
      let v = typeof tv === 'number' ? tv : 0;
      for (const k of a.keys) if (typeof k === 'object' && 'positive' in k) v += (this.keyHeld(k.positive) ? 1 : 0) - (this.keyHeld(k.negative) ? 1 : 0);
      return Math.max(-1, Math.min(1, v));
    }
    let x = 0, y = 0;
    const kx = () => { x = Math.max(-1, Math.min(1, x)); y = Math.max(-1, Math.min(1, y)); };
    for (const k of a.keys) if (typeof k === 'object' && 'up' in k) { x += (this.keyHeld(k.right) ? 1 : 0) - (this.keyHeld(k.left) ? 1 : 0); y += (this.keyHeld(k.up) ? 1 : 0) - (this.keyHeld(k.down) ? 1 : 0); }
    kx();
    // 触屏摇杆：模拟量直接叠加（键盘同时按时以合成方向为准）
    if (Array.isArray(tv)) { x += tv[0]; y += tv[1]; kx(); }
    return normalize2([x, y]);
  }

  /**
   * 本步的指针：注入中用注入的世界坐标（射线从主相机射向它；没有相机时竖直向下穿过它），
   * 否则用真实鼠标位置和主相机算射线。无头环境（没有鼠标、没有注入）为 null。
   */
  private computePointer(): { screen: [number, number] | null; ray: PointerRay | null } {
    if (this.injected) {
      const p = this.injectedPointer;
      if (!p) return { screen: null, ray: null };
      const cam = this.camera?.() ?? null;
      const size = this.viewSize;
      const screen = cam && size ? worldToScreen(cam, p, size[0], size[1]) : null;
      if (cam) {
        const o: Vec3 = [cam.matrix[12]!, cam.matrix[13]!, cam.matrix[14]!];
        const d: Vec3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
        const l = Math.hypot(d[0], d[1], d[2]);
        if (l > 1e-6) return { screen, ray: { origin: o, dir: [d[0] / l, d[1] / l, d[2] / l] } };
      }
      return { screen, ray: { origin: [p[0], p[1] + 1000, p[2]], dir: [0, -1, 0] } };
    }
    if (!this.viewSize || (!this.ptrScreen && !this.hasLock)) return { screen: null, ray: null };
    const cam = this.camera?.() ?? null;
    const [w, h] = this.viewSize;
    const [x, y] = this.hasLock ? [w / 2, h / 2] : this.ptrScreen!;
    return { screen: [x, y], ray: cam ? screenToRay(cam, x, y, w, h) : null };
  }

  /** 每个固定步开始时调用：计算本步的动作值和按下 / 松开 */
  step(): void {
    this.lockStep = this.hasLock && !this.injected;
    this.stepX = this.lockStep ? this.sumX : 0;
    this.stepY = this.lockStep ? this.sumY : 0;
    this.sumX = this.sumY = 0;
    this.ptr = this.computePointer();
    for (const [name, a] of Object.entries(this.config.actions)) {
      const s = this.states.get(name)!;
      let v: ActionValue = this.injected?.has(name) ? this.injected.get(name)! : this.computeFromKeys(a, name);
      if (a.type === 'axis2' && Array.isArray(v)) v = normalize2(v);
      if (a.type === 'axis' && typeof v === 'number') v = Math.max(-1, Math.min(1, v));
      s.value = v;
      s.prevHeld = s.held;
      s.held = a.type === 'button' ? v === true : a.type === 'axis' ? v !== 0 : (v as number[])[0] !== 0 || (v as number[])[1] !== 0;
      s.pressed = (s.held && !s.prevHeld) || s.latchDown;
      s.released = (!s.held && s.prevHeld) || (s.latchUp && !s.held) || (s.latchDown && s.latchUp && !s.held);
      s.latchDown = s.latchUp = false;
    }
  }

  // ---- 脚本读取 ----
  axis2(name: string): [number, number] { const s = this.require(name); return Array.isArray(s.value) ? [s.value[0], s.value[1]] : [0, 0]; }
  axis(name: string): number { const s = this.require(name); return typeof s.value === 'number' ? s.value : 0; }
  held(name: string): boolean { return this.require(name).held; }
  pressed(name: string): boolean { return this.require(name).pressed; }
  released(name: string): boolean { return this.require(name).released; }

  /** 鼠标在游戏视口里的像素坐标（左上角为原点）；不在视口里、无头环境为 null。注入的指针能投影到屏幕时也有值 */
  pointer(): [number, number] | null { return this.ptr.screen ? [this.ptr.screen[0], this.ptr.screen[1]] : null; }
  pointerLocked(): boolean { return this.lockStep; }
  pointerDelta(): [number, number] { return [this.stepX, this.stepY]; }
  /** 从主相机穿过鼠标位置的世界射线（dir 是单位向量）；没有鼠标或没有主相机时为 null */
  pointerRay(): PointerRay | null { const r = this.ptr.ray; return r ? { origin: [...r.origin] as Vec3, dir: [...r.dir] as Vec3 } : null; }
  /** 鼠标射线和水平面 y = planeY（默认 0）的交点：鼠标指着的地面位置；没有鼠标、看不到这个平面时为 null */
  pointerGround(planeY = 0): Vec3 | null { return this.ptr.ray ? rayGround(this.ptr.ray, planeY) : null; }

  /** 当前各动作的值（run_eval 的 input） */
  values(): Record<string, ActionValue> {
    const out: Record<string, ActionValue> = {};
    for (const [k, s] of this.states) out[k] = Array.isArray(s.value) ? [s.value[0], s.value[1]] : s.value;
    return out;
  }
}

function normalize2(v: [number, number]): [number, number] {
  const len = Math.hypot(v[0], v[1]);
  return len > 1 ? [v[0] / len, v[1] / len] : [v[0], v[1]];
}

/** 移动输入的坐标空间：world = 俯视映射（x → 世界 +X、y → 世界 -Z）；camera = 按相机方位角（camera.yaw()）换算 */
export type MoveSpace = 'world' | 'camera';

/**
 * 世界 XZ 方向 → axis2 移动输入（单位向量）。camera 空间是第三人称移动公式的逆运算：
 * 游戏把输入 [x, y] 换算成世界方向 x·右方 + y·前方，前方 = [-sin(yaw), 0, -cos(yaw)]、右方 = [cos(yaw), 0, -sin(yaw)]，
 * 所以 x = d·右方、y = d·前方。yaw = 0 时和 world 空间相同。
 */
export function moveInputFor(dx: number, dz: number, yawDeg = 0): [number, number] {
  const len = Math.hypot(dx, dz);
  if (!(len > 1e-9)) return [0, 0];
  const ux = dx / len, uz = dz / len;
  if (!yawDeg) return [ux, -uz];
  const r = (yawDeg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
  return [ux * c - uz * sn, -ux * sn - uz * c];
}
