// 视口相机（操作方式和 UE 一致）：
//   按住右键：拖动鼠标转视角；同时 W/S 前后、A/D 左右、Q/E 下降/上升（世界坐标），Shift 加速；按住右键时滚轮调整飞行速度
//   中键拖动：平移；滚轮：推拉；Ctrl+右键：绕焦点环绕；Alt+右键：推拉；Alt+中键：平移
import * as THREE from 'three/webgpu';

const DEG = Math.PI / 180;
const MAX_PITCH = 89 * DEG;
const FLY_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);

/** 飞行速度（米/秒）的范围和默认值，记在 localStorage 的 aige.flySpeed（docs/05 第 3.0.4 节） */
export const CAM_SPEED_MIN = 0.25;
export const CAM_SPEED_MAX = 400;
export const CAM_SPEED_DEFAULT = 6;
/** 滑块用对数刻度：0～1000 均匀映射到 CAM_SPEED_MIN～CAM_SPEED_MAX，慢速段也能精细调 */
export const CAM_SPEED_SLIDER_MAX = 1000;
const SPEED_RATIO = Math.log(CAM_SPEED_MAX / CAM_SPEED_MIN);
export const camSpeedFromSlider = (t: number): number => CAM_SPEED_MIN * Math.exp(SPEED_RATIO * THREE.MathUtils.clamp(t, 0, CAM_SPEED_SLIDER_MAX) / CAM_SPEED_SLIDER_MAX);
export const camSpeedToSlider = (s: number): number => CAM_SPEED_SLIDER_MAX * Math.log(THREE.MathUtils.clamp(s, CAM_SPEED_MIN, CAM_SPEED_MAX) / CAM_SPEED_MIN) / SPEED_RATIO;
export const camSpeedLabel = (s: number): string => s < 10 ? s.toFixed(1) : String(Math.round(s));
/** 本地记忆的值无效时回落到默认速度 */
export function loadCamSpeed(): number {
  const n = Number(localStorage.getItem('aige.flySpeed'));
  return Number.isFinite(n) && n > 0 ? THREE.MathUtils.clamp(n, CAM_SPEED_MIN, CAM_SPEED_MAX) : CAM_SPEED_DEFAULT;
}

type DragMode = 'look' | 'pan' | 'orbit' | 'dolly';

export class EditorCamera {
  readonly target = new THREE.Vector3();
  /** 飞行速度（米/秒），记在本地；只作用于按住右键时的 WASDQE 飞行 */
  speed = loadCamSpeed();
  /** 正在按住的飞行键 → 上次结算的时间（ms） */
  private keys = new Map<string, number>();
  /** 已经松开但还没结算的按住时长（秒）：位移按按键实际按住的时间计算，和帧率无关 */
  private pendingKeys = new Map<string, number>();
  private drag: { mode: DragMode; pointerId: number; button: number } | null = null;
  private shift = false;
  /** source=wheel 是按住右键时滚轮调速，ui 是菜单里的滑块/按钮；两者都记在本地 */
  onSpeedChange: ((speed: number, source: 'wheel' | 'ui') => void) | null = null;
  onFinish: (() => void) | null = null;
  onChange: (() => void) | null = null;

  constructor(readonly camera: THREE.PerspectiveCamera, readonly dom: HTMLElement) {
    dom.addEventListener('pointerdown', this.onDown);
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('pointerup', this.onUp);
    dom.addEventListener('pointercancel', this.onUp);
    dom.addEventListener('lostpointercapture', this.onUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
  }

  dispose(): void {
    this.dom.removeEventListener('pointerdown', this.onDown);
    this.dom.removeEventListener('pointermove', this.onMove);
    this.dom.removeEventListener('pointerup', this.onUp);
    this.dom.removeEventListener('pointercancel', this.onUp);
    this.dom.removeEventListener('lostpointercapture', this.onUp);
    this.dom.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onBlur);
  }

  /** 正在按住右键飞行：这时 W/E/R/Q 等键不切换工具 */
  get flying(): boolean { return this.drag?.mode === 'look'; }
  /** 任何相机拖拽中（视口点选要忽略） */
  get busy(): boolean { return this.drag !== null; }

  private distance(): number { return Math.max(this.camera.position.distanceTo(this.target), 0.05); }

  /** 设置飞行速度：夹紧到 0.25～400 m/s、写进 localStorage、通知界面。返回实际生效的值 */
  setSpeed(value: number, source: 'wheel' | 'ui' = 'ui'): number {
    const next = THREE.MathUtils.clamp(value, CAM_SPEED_MIN, CAM_SPEED_MAX);
    if (!Number.isFinite(next) || next === this.speed) return this.speed;
    this.speed = next;
    localStorage.setItem('aige.flySpeed', String(next));
    this.onSpeedChange?.(next, source);
    return next;
  }

  lookAt(target: THREE.Vector3): void {
    this.target.copy(target);
    this.camera.lookAt(target);
    this.onChange?.();
  }

  set(position: THREE.Vector3, target: THREE.Vector3): void {
    this.camera.position.copy(position);
    this.lookAt(target);
  }

  // ---------------- 指针 ----------------
  /** 2D 视图时关掉（平移缩放由 2D 视图自己处理） */
  disabled = false;

  private onDown = (e: PointerEvent) => {
    if(this.drag && e.pointerId===this.drag.pointerId)this.onBlur();
    if (this.drag || this.disabled || (e.target as Element).closest('select,button:not(.move-pin)')) return;
    let mode: DragMode | null = null;
    if (e.button === 2) mode = e.altKey ? 'dolly' : e.ctrlKey ? 'orbit' : 'look';
    else if (e.button === 1) mode = 'pan';
    if (!mode) return;
    e.preventDefault();
    this.dom.focus({preventScroll:true});
    this.drag = { mode, pointerId: e.pointerId, button: e.button };
    this.dom.setPointerCapture(e.pointerId);
    if (mode === 'look') { this.keys.clear(); this.pendingKeys.clear(); }
  };

  private onMove = (e: PointerEvent) => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    const dx = e.movementX, dy = e.movementY;
    if (!dx && !dy) return;
    switch (this.drag.mode) {
      case 'look': this.rotateInPlace(dx, dy); break;
      case 'orbit': this.orbit(dx, dy); break;
      case 'pan': this.pan(dx, dy); break;
      case 'dolly': this.dolly(Math.exp(dy * 0.01)); break;
    }
    this.onChange?.();
  };

  private onUp = (e: PointerEvent) => {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    if (e.type === 'pointerup' && e.button !== this.drag.button) return;
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
    this.drag = null;
    // 松开右键：已经按住的时长照常结算，之后不再移动
    const now = performance.now();
    for (const [code, since] of this.keys) this.pendingKeys.set(code, (this.pendingKeys.get(code) ?? 0) + (now - since) / 1000);
    this.keys.clear();
    this.update();
    this.onFinish?.();
  };

  private onWheel = (e: WheelEvent) => {
    if (this.disabled || (e.target as Element).closest('select,button:not(.move-pin)')) return;
    e.preventDefault();
    if (this.flying) {
      this.setSpeed(this.speed * (e.deltaY < 0 ? 1.25 : 0.8), 'wheel');
      return;
    }
    this.dolly(Math.pow(1.0015, e.deltaY));
    this.onChange?.();
  };

  // ---------------- 键盘（只在按住右键时生效） ----------------
  /** 运行期间关掉 WASD 飞行（键盘交给游戏的输入动作） */
  noFly = false;

  private onKeyDown = (e: KeyboardEvent) => {
    this.shift = e.shiftKey;
    if (this.noFly || !this.flying || !FLY_KEYS.has(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    // 用事件发生的时间（e.timeStamp），主线程忙、事件晚处理时也不会少算按住时长
    if (!this.keys.has(e.code)) this.keys.set(e.code, e.timeStamp || performance.now());
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.shift = e.shiftKey;
    const since = this.keys.get(e.code);
    if (since === undefined) return;
    this.keys.delete(e.code);
    // 可能为负：松开事件处理得比上一帧还晚时，上一帧已经多算了，这里退回去，保证总位移 = 实际按住时长 × 速度
    this.pendingKeys.set(e.code, (this.pendingKeys.get(e.code) ?? 0) + ((e.timeStamp || performance.now()) - since) / 1000);
  };

  private onBlur = () => {
    this.keys.clear();
    this.pendingKeys.clear();
    this.shift = false;
    this.drag = null;
    this.onFinish?.();
  };

  /** 每帧调用：结算 WASDQE 的按住时长并移动。帧率低或短按时也不会丢位移 */
  update(): void {
    const now = performance.now();
    const held = new Map(this.pendingKeys);
    this.pendingKeys.clear();
    for (const [code, since] of this.keys) {
      held.set(code, (held.get(code) ?? 0) + Math.max(0, now - since) / 1000);
      this.keys.set(code, now);
    }
    if (held.size === 0) return;
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(fwd, this.camera.up).normalize();
    const t = (code: string) => held.get(code) ?? 0;
    const move = new THREE.Vector3()
      .addScaledVector(fwd, t('KeyW') - t('KeyS'))
      .addScaledVector(right, t('KeyD') - t('KeyA'))
      .add(new THREE.Vector3(0, t('KeyE') - t('KeyQ'), 0));
    if (move.lengthSq() === 0) return;
    // 同时按两个方向键时按对角线走，速度不叠加
    const axes = (t('KeyW') || t('KeyS') ? 1 : 0) + (t('KeyD') || t('KeyA') ? 1 : 0) + (t('KeyE') || t('KeyQ') ? 1 : 0);
    if (axes > 1) move.multiplyScalar(1 / Math.sqrt(axes));
    move.multiplyScalar(this.speed * (this.shift ? 3 : 1));
    this.camera.position.add(move);
    this.target.add(move);
    this.onChange?.();
  }

  // ---------------- 基本动作 ----------------
  /** 原地转视角（右键拖动）：焦点跟着移到视线前方同样的距离 */
  private rotateInPlace(dx: number, dy: number): void {
    const dist = this.distance();
    const eul = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    eul.y -= dx * 0.0035;
    eul.x = THREE.MathUtils.clamp(eul.x - dy * 0.0035, -MAX_PITCH, MAX_PITCH);
    eul.z = 0;
    this.camera.quaternion.setFromEuler(eul);
    this.target.copy(this.camera.position).addScaledVector(this.camera.getWorldDirection(new THREE.Vector3()), dist);
  }

  /** 绕焦点环绕（Ctrl+右键） */
  private orbit(dx: number, dy: number): void {
    const off = this.camera.position.clone().sub(this.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    sph.theta -= dx * 0.005;
    sph.phi = THREE.MathUtils.clamp(sph.phi - dy * 0.005, 0.02, Math.PI - 0.02);
    off.setFromSpherical(sph);
    this.camera.position.copy(this.target).add(off);
    this.camera.lookAt(this.target);
  }

  /** 平移（中键）：按焦点距离换算，鼠标下的点跟手 */
  private pan(dx: number, dy: number): void {
    const h = Math.max(this.dom.clientHeight, 1);
    const k = (2 * this.distance() * Math.tan((this.camera.fov * DEG) / 2)) / h;
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
    const d = right.multiplyScalar(-dx * k).add(up.multiplyScalar(dy * k));
    this.camera.position.add(d);
    this.target.add(d);
  }

  /** 推拉：factor < 1 拉近。离焦点太近时把焦点往前推，避免卡住 */
  private dolly(factor: number): void {
    const dist = this.distance();
    let next = dist * factor;
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    if (next < 0.3) {
      this.target.addScaledVector(fwd, 0.3 - next + 0.5);
      next = 0.3;
    }
    this.camera.position.copy(this.target).addScaledVector(fwd, -Math.min(next, 2000));
  }

  /** 聚焦到包围盒 */
  frame(box: THREE.Box3): void {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const dist = (radius / Math.sin((this.camera.fov * DEG) / 2)) * 1.2;
    this.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, -dist);
    this.camera.lookAt(center);
    this.onChange?.();
  }

  preset(p: 'topdown' | 'top' | 'front' | 'home'): void {
    const t = this.target;
    const dist = Math.max(this.distance(), 8);
    if (p === 'home') this.set(new THREE.Vector3(0, 14, 14), new THREE.Vector3(0, 0, 0));
    else if (p === 'top') this.set(new THREE.Vector3(t.x, t.y + dist, t.z + 0.001), t.clone());
    else if (p === 'front') this.set(new THREE.Vector3(t.x, t.y + dist * 0.26, t.z + dist * 0.97), t.clone());
    else this.set(new THREE.Vector3(t.x, t.y + dist * 0.71, t.z + dist * 0.71), t.clone());
  }
}
// Scope browser gesture suppression to the drawing surface, leaving editor menus alone.
export function guardViewport(dom: HTMLElement) {
  const events = ['contextmenu','dragstart','selectstart','auxclick','gesturestart','gesturechange','gestureend','wheel'];
  const prevent = (e:Event) => {
    if ((e.target as Element).closest('select,button:not(.move-pin)')) return;
    if(e.cancelable)e.preventDefault();
  };
  const down=(e:PointerEvent)=>{
    if(e.button===1 || e.button===2)prevent(e);
  };
  for(const type of events)dom.addEventListener(type,prevent,{capture:true,passive:false});
  dom.addEventListener('pointerdown',down,true);
  return ()=>{
    for(const type of events)dom.removeEventListener(type,prevent,true);
    dom.removeEventListener('pointerdown',down,true);
  };
}
