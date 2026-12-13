// 触屏控件（docs/04 第 13.2.6 节）：虚拟摇杆 + 按钮，DOM 覆盖层，多点触控（每个控件各自跟踪一个 pointerId）。
// 值通过 InputState.setTouch 和键盘合并；run_input 注入期间 InputState 自己会屏蔽触屏值。
// 显示规则：input.json 的 touch.enabled = always 一直显示；auto（默认）在触屏设备上显示，或编辑器设备预览勾选“模拟触屏”时显示；off 不显示。
import { resolveTouch, stickValue, touchCenter, type InputConfig, type InputState, type ResolvedTouch, type ResolvedTouchControl, type Vec4 } from '@aige/core';

const CSS = `
.aige-touch{position:absolute;inset:0;pointer-events:none;z-index:8;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.aige-touch .tc{position:absolute;pointer-events:auto;touch-action:none;border-radius:50%;transform:translate(-50%,-50%);transition:opacity .15s}
.aige-touch .tc-stick{background:rgba(20,24,32,.35);border:2px solid rgba(255,255,255,.55)}
.aige-touch .tc-knob{position:absolute;left:50%;top:50%;width:44%;height:44%;border-radius:50%;background:rgba(255,255,255,.75);border:2px solid rgba(255,255,255,.95);transform:translate(-50%,-50%);pointer-events:none}
.aige-touch .tc-btn{background:rgba(20,24,32,.45);border:2px solid rgba(255,255,255,.7);color:#fff;display:flex;align-items:center;justify-content:center;font:600 15px/1 system-ui,"Microsoft YaHei",sans-serif;text-shadow:0 1px 2px #000}
.aige-touch .tc-btn.down{background:rgba(255,255,255,.55);color:#111;text-shadow:none}
`;

export interface TouchControlsOptions {
  /** 当前的输入状态（运行中的 World.input） */
  input: () => InputState | null;
  /** 安全区（左、上、右、下，CSS 像素） */
  safe: () => Vec4;
}

interface Live { c: ResolvedTouchControl; el: HTMLDivElement; knob?: HTMLDivElement; pointer: number | null; value: [number, number] | boolean }

/** 是不是触屏设备（手机、平板；带触摸屏的笔记本只有在主要指针是触摸时才算） */
export function isTouchDevice(): boolean {
  try { return (navigator.maxTouchPoints ?? 0) > 0 && !!globalThis.matchMedia?.('(pointer: coarse)').matches; } catch { return false; }
}

export class TouchControls {
  readonly el: HTMLDivElement;
  private live: Live[] = [];
  private cfgRef: InputConfig | null = null;
  private resolved: ResolvedTouch | null = null;
  /** 编辑器设备预览的“模拟触屏”（用鼠标操作虚拟摇杆和按钮） */
  simulate = false;
  /** auto 模式下：用过键盘后隐藏，下次触摸时出现 */
  private keyboardHidden = false;
  private lastSize = '';
  private onKey = () => { if (this.resolved?.autoHide && this.resolved.enabled === 'auto' && !this.simulate) this.keyboardHidden = true; };
  private onTouch = (e: PointerEvent) => { if (e.pointerType === 'touch') { this.keyboardHidden = false; this.sawTouch = true; } };
  private sawTouch = false;

  constructor(parent: HTMLElement, readonly o: TouchControlsOptions) {
    if (!document.getElementById('aige-touch-css')) {
      const s = document.createElement('style');
      s.id = 'aige-touch-css';
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    this.el = document.createElement('div');
    this.el.className = 'aige-touch';
    this.el.style.display = 'none';
    parent.appendChild(this.el);
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('pointerdown', this.onTouch, true);
  }

  /** 是否显示 */
  get visible(): boolean {
    const r = this.resolved;
    if (!r || r.enabled === 'off' || !r.controls.length) return false;
    if (r.enabled === 'always' || this.simulate) return true;
    return (isTouchDevice() || this.sawTouch) && !this.keyboardHidden;
  }

  /** 每帧调用：配置变了重建，大小或安全区变了重新摆放 */
  update(): void {
    const inp = this.o.input();
    const cfg = inp?.getConfig() ?? null;
    if (cfg !== this.cfgRef) { this.cfgRef = cfg; this.build(cfg); }
    const show = this.visible;
    this.el.style.display = show ? '' : 'none';
    if (!show) { if (this.live.some((l) => l.pointer !== null)) this.releaseAll(); return; }
    const w = this.el.clientWidth, h = this.el.clientHeight;
    const safe = this.o.safe();
    const key = w + 'x' + h + ':' + safe.join(',');
    if (key === this.lastSize) return;
    this.lastSize = key;
    for (const l of this.live) {
      const [x, y] = touchCenter(l.c, w, h, safe);
      Object.assign(l.el.style, { left: x + 'px', top: y + 'px', width: l.c.size + 'px', height: l.c.size + 'px', borderRadius: l.c.size / 2 + 'px' }); // 像素圆角：截图（paintDom）也画成圆
    }
  }

  private build(cfg: InputConfig | null): void {
    this.releaseAll();
    this.el.textContent = '';
    this.live = [];
    this.lastSize = '';
    this.resolved = cfg ? resolveTouch(cfg) : null;
    if (!this.resolved) return;
    const op = String(this.resolved.opacity);
    for (const c of this.resolved.controls) {
      const el = document.createElement('div');
      el.className = 'tc ' + (c.type === 'stick' ? 'tc-stick' : 'tc-btn');
      el.dataset.action = c.action;
      el.style.opacity = op;
      const l: Live = { c, el, pointer: null, value: c.type === 'stick' ? [0, 0] : false };
      if (c.type === 'stick') { l.knob = document.createElement('div'); l.knob.className = 'tc-knob'; el.appendChild(l.knob); }
      else el.textContent = c.label;
      el.addEventListener('pointerdown', (e) => this.down(l, e));
      el.addEventListener('pointermove', (e) => this.move(l, e));
      el.addEventListener('pointerup', (e) => this.up(l, e));
      el.addEventListener('pointercancel', (e) => this.up(l, e));
      el.addEventListener('lostpointercapture', (e) => this.up(l, e));
      el.addEventListener('contextmenu', (e) => e.preventDefault());
      this.el.appendChild(el);
      this.live.push(l);
    }
  }

  private down(l: Live, e: PointerEvent): void {
    if (l.pointer !== null) return;
    e.preventDefault();
    e.stopPropagation();
    l.pointer = e.pointerId;
    try { l.el.setPointerCapture(e.pointerId); } catch { /* 合成事件没有真实指针 */ }
    l.el.style.opacity = '0.9';
    if (l.c.type === 'button') { l.el.classList.add('down'); this.set(l, true); }
    else this.move(l, e);
  }

  private move(l: Live, e: PointerEvent): void {
    if (l.pointer !== e.pointerId || l.c.type !== 'stick') return;
    e.preventDefault();
    const r = l.el.getBoundingClientRect();
    const radius = r.width / 2;
    const v = stickValue(e.clientX - (r.left + radius), e.clientY - (r.top + radius), radius);
    // 显示：圆盘按屏幕缩放（编辑器设备预览有 transform），knob 位置用百分比
    l.knob!.style.left = (50 + v[0] * 50) + '%';
    l.knob!.style.top = (50 - v[1] * 50) + '%';
    this.set(l, v);
  }

  private up(l: Live, e: PointerEvent): void {
    if (l.pointer !== e.pointerId) return;
    l.pointer = null;
    l.el.style.opacity = String(this.resolved?.opacity ?? 0.55);
    l.el.classList.remove('down');
    if (l.knob) { l.knob.style.left = '50%'; l.knob.style.top = '50%'; }
    this.set(l, l.c.type === 'stick' ? [0, 0] : false);
  }

  private set(l: Live, v: [number, number] | boolean): void {
    l.value = v;
    const inp = this.o.input();
    if (!inp) return;
    if (Array.isArray(v)) inp.setTouch(l.c.action, v[0] === 0 && v[1] === 0 ? null : v);
    else inp.setTouch(l.c.action, v);
  }

  releaseAll(): void {
    for (const l of this.live) if (l.pointer !== null) { l.pointer = null; l.el.classList.remove('down'); if (l.knob) { l.knob.style.left = '50%'; l.knob.style.top = '50%'; } }
    this.o.input()?.clearTouch();
  }

  /** 测试和 run_observe 用：控件位置（相对覆盖层，CSS 像素）和当前值 */
  state(): { visible: boolean; enabled: string; auto: boolean; controls: { type: string; action: string; label: string; x: number; y: number; size: number; active: boolean; value: [number, number] | boolean }[] } {
    const r = this.el.getBoundingClientRect();
    return {
      visible: this.visible, enabled: this.resolved?.enabled ?? 'off', auto: !!this.resolved?.auto,
      controls: this.live.map((l) => { const b = l.el.getBoundingClientRect(); return { type: l.c.type, action: l.c.action, label: l.c.label, x: Math.round(b.left + b.width / 2 - r.left), y: Math.round(b.top + b.height / 2 - r.top), size: Math.round(b.width), active: l.pointer !== null, value: l.value }; }),
    };
  }

  dispose(): void {
    this.releaseAll();
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('pointerdown', this.onTouch, true);
    this.el.remove();
  }
}