// 游戏 UI（docs/04 第 9 节）：盖在画布上的 DOM 覆盖层 + HUD 基础组件——数值条（血条）、动作栏、选择卡片、对话框、文字、提示。
// 脚本通过 @aige/sdk 的 ui 调用；HudBar 组件由 hudBarSystem 自动同步。运行停止时整个覆盖层移除。
import * as THREE from 'three/webgpu';
import { defineSystem, type ActionSlot, type BarOptions, type CardOption, type DialogOptions, type SystemDef, type TextOptions, type UiApi, type Vec3 } from '@aige/core';

const CSS = `
.aige-ui{position:absolute;inset:0;pointer-events:none;overflow:hidden;font:14px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:#f2f2f2;z-index:5;user-select:none}
.aige-ui *{box-sizing:border-box}
.aige-ui .bar{position:absolute;height:10px;background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.35);border-radius:3px;transform:translate(-50%,-50%)}
.aige-ui .bar>i{display:block;height:100%;border-radius:2px;transition:width .12s}
.aige-ui .bar>span{position:absolute;inset:-3px 0 0;text-align:center;font-size:10px;line-height:14px;text-shadow:0 0 2px #000}
.aige-ui .actions{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);display:flex;gap:8px;pointer-events:auto}
.aige-ui .slot{position:relative;width:52px;height:52px;border-radius:8px;background:rgba(20,24,30,.8);border:1px solid rgba(255,255,255,.3);display:flex;align-items:center;justify-content:center;font-size:22px;cursor:pointer;overflow:hidden}
.aige-ui .slot.off{opacity:.45;cursor:default}
.aige-ui .slot img{width:100%;height:100%;object-fit:cover}
.aige-ui .slot .cd{position:absolute;inset:0;background:conic-gradient(rgba(0,0,0,.65) var(--p),transparent 0)}
.aige-ui .slot .k{position:absolute;left:3px;top:1px;font-size:10px;opacity:.85}
.aige-ui .slot .n{position:absolute;right:3px;bottom:1px;font-size:11px}
.aige-ui .slot .l{position:absolute;bottom:-1px;left:0;right:0;font-size:9px;text-align:center;background:rgba(0,0,0,.4)}
.aige-ui .modal{position:absolute;inset:0;background:rgba(0,0,0,.45);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;pointer-events:auto}
.aige-ui .modal h2{margin:0;font-size:22px;text-shadow:0 2px 4px #000}
.aige-ui .cards{display:flex;gap:16px;flex-wrap:wrap;justify-content:center}
.aige-ui .card{width:180px;min-height:240px;padding:14px;border-radius:12px;background:linear-gradient(#2a3140,#1a1e27);border:2px solid var(--c,#8aa4ff);cursor:pointer;display:flex;flex-direction:column;gap:8px;transition:transform .12s}
.aige-ui .card:hover{transform:translateY(-6px)}
.aige-ui .card .ic{font-size:40px;text-align:center}
.aige-ui .card .ic img{width:72px;height:72px;object-fit:cover}
.aige-ui .card b{font-size:16px}
.aige-ui .card small{color:var(--c,#8aa4ff)}
.aige-ui .dialog{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);width:min(720px,92%);padding:14px 18px;border-radius:10px;background:rgba(16,19,25,.92);border:1px solid rgba(255,255,255,.25);pointer-events:auto;display:flex;gap:14px}
.aige-ui .dialog img{width:72px;height:72px;border-radius:8px;object-fit:cover}
.aige-ui .dialog .sp{font-weight:600;color:#ffd166;margin-bottom:4px}
.aige-ui .dialog .bt{display:flex;gap:8px;margin-top:10px;justify-content:flex-end}
.aige-ui button{pointer-events:auto;background:#3a4560;color:#fff;border:1px solid rgba(255,255,255,.3);border-radius:6px;padding:5px 14px;cursor:pointer;font:inherit}
.aige-ui button:hover{background:#4c5a7d}
.aige-ui .txt{position:absolute;white-space:pre;text-shadow:0 1px 3px #000}
.aige-ui .toast{position:absolute;left:50%;top:14%;transform:translateX(-50%);padding:6px 16px;border-radius:16px;background:rgba(0,0,0,.7);transition:opacity .3s}
`;

interface Follow { el: HTMLElement; follow?: string; x?: number; y?: number; dy?: number }

export interface GameUiOptions {
  /** 实体 ID 或名称 → 世界坐标 */
  positionOf: (entity: string) => Vec3 | null;
  /** 图标：资产 GUID → URL（不是 GUID 时原样当作文字或 URL） */
  urlOf?: (guid: string) => string | null;
  /** 顶部安全区（像素，默认 0）：编辑器视口里是运行工具栏的高度。UI 层从这里往下排，x / y 百分比按剩下的区域算 */
  safeTop?: number;
}

/** 编辑器视口里运行工具栏（暂停 / 单步 / 倍速）占用的高度（像素）：top 8 + 高 34 + 6 像素间距 */
export const EDITOR_UI_SAFE_TOP = 48;

export class GameUI implements UiApi {
  readonly root: HTMLDivElement;
  private items = new Map<string, Follow>();
  private keyHandlers = new Map<string, (e: KeyboardEvent) => void>();
  private modals = new Set<HTMLElement>();
  /** 计数：测试和调试面板用 */
  stats = { bars: 0, actionBars: 0, cards: 0, dialogs: 0, texts: 0 };

  constructor(readonly container: HTMLElement, readonly o: GameUiOptions) {
    if (!document.getElementById('aige-ui-css')) {
      const s = document.createElement('style');
      s.id = 'aige-ui-css';
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    this.root = document.createElement('div');
    this.root.className = 'aige-ui';
    if (o.safeTop && o.safeTop > 0) this.root.style.top = Math.round(o.safeTop) + 'px';
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.appendChild(this.root);
  }

  private icon(v: string | undefined): string {
    if (!v) return '';
    const url = /^a_/.test(v) ? this.o.urlOf?.(v) : /^(https?:|data:|\/)/.test(v) ? v : null;
    return url ? '<img src="' + esc(url) + '">' : esc(v);
  }

  private place(id: string, cls: string, f: Omit<Follow, 'el'>): HTMLElement {
    let it = this.items.get(id);
    if (!it || !it.el.classList.contains(cls)) {
      it?.el.remove();
      const el = document.createElement('div');
      el.className = cls;
      el.dataset.id = id;
      this.root.appendChild(el);
      it = { el };
      this.items.set(id, it);
    }
    Object.assign(it, f);
    if (!f.follow) { it.el.style.left = (f.x ?? 50) + '%'; it.el.style.top = (f.y ?? 50) + '%'; }
    return it.el;
  }

  bar(id: string, o: BarOptions): void {
    const el = this.place(id, 'bar', { follow: o.follow, x: o.x, y: o.y });
    el.style.width = (o.width ?? 60) + 'px';
    const k = Math.max(0, Math.min(1, o.value / Math.max(1e-6, o.max)));
    const html = '<i style="width:' + (k * 100).toFixed(1) + '%;background:' + esc(o.color ?? '#e5484d') + '"></i>' + (o.label ? '<span>' + esc(o.label) + '</span>' : '');
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } // 每帧调用时避免重建 DOM
    this.stats.bars = [...this.items.values()].filter((x) => x.el.classList.contains('bar')).length;
  }

  actionBar(id: string, slots: ActionSlot[], onUse?: (index: number) => void): void {
    const el = this.place(id, 'actions', {});
    el.style.left = ''; el.style.top = '';
    // 内容没变时不重建 DOM：每帧都调用 actionBar 的游戏里，按下和松开落在同一个元素上，点击才能生效
    const html = slots.map((s, i) => '<div class="slot' + (s.disabled ? ' off' : '') + '" data-i="' + i + '" title="' + esc(s.label) + '">' + this.icon(s.icon ?? s.label.slice(0, 1))
      + (s.cooldown && s.cooldown > 0 ? '<div class="cd" style="--p:' + (Math.min(1, s.cooldown) * 100).toFixed(1) + '%"></div>' : '')
      + (s.key ? '<span class="k">' + esc(s.key) + '</span>' : '') + (s.count !== undefined ? '<span class="n">' + s.count + '</span>' : '')
      + '<span class="l">' + esc(s.label) + '</span></div>').join('');
    if ((el as HTMLElement & { _html?: string })._html !== html) { el.innerHTML = html; (el as HTMLElement & { _html?: string })._html = html; }
    el.onclick = (e) => { const s = (e.target as HTMLElement).closest('.slot') as HTMLElement | null; const i = Number(s?.dataset.i); if (s && !slots[i]?.disabled) onUse?.(i); };
    const prev = this.keyHandlers.get(id);
    if (prev) window.removeEventListener('keydown', prev);
    const h = (e: KeyboardEvent) => { const i = slots.findIndex((s) => s.key && s.key.toLowerCase() === e.key.toLowerCase()); if (i >= 0 && !slots[i]!.disabled) onUse?.(i); };
    window.addEventListener('keydown', h);
    this.keyHandlers.set(id, h);
    this.stats.actionBars = this.keyHandlers.size;
  }

  cards(o: { title?: string; options: CardOption[] }): Promise<number> {
    this.stats.cards++;
    return new Promise((resolve) => {
      const m = document.createElement('div');
      m.className = 'modal';
      m.innerHTML = (o.title ? '<h2>' + esc(o.title) + '</h2>' : '') + '<div class="cards">' + o.options.map((c, i) => '<div class="card" data-i="' + i + '" style="--c:' + esc(c.color ?? '#8aa4ff') + '"><div class="ic">' + this.icon(c.icon) + '</div><b>' + esc(c.title) + '</b>' + (c.tag ? '<small>' + esc(c.tag) + '</small>' : '') + '<div>' + esc(c.text ?? '') + '</div></div>').join('') + '</div>';
      m.onclick = (e) => { const c = (e.target as HTMLElement).closest('.card') as HTMLElement | null; if (!c) return; this.closeModal(m); resolve(Number(c.dataset.i)); };
      (m as HTMLElement & { cancel?: () => void }).cancel = () => resolve(-1);
      this.modals.add(m);
      this.root.appendChild(m);
    });
  }

  dialog(o: DialogOptions): Promise<number> {
    this.stats.dialogs++;
    return new Promise((resolve) => {
      const d = document.createElement('div');
      d.className = 'dialog';
      const btns = o.buttons?.length ? o.buttons : null;
      d.innerHTML = (o.portrait ? this.icon(o.portrait) : '') + '<div style="flex:1">' + (o.title ? '<b>' + esc(o.title) + '</b><br>' : '') + (o.speaker ? '<div class="sp">' + esc(o.speaker) + '</div>' : '') + '<div>' + esc(o.text) + '</div>'
        + '<div class="bt">' + (btns ?? ['继续']).map((b, i) => '<button data-i="' + i + '">' + esc(b) + '</button>').join('') + '</div></div>';
      d.onclick = (e) => { const b = (e.target as HTMLElement).closest('button') as HTMLElement | null; if (!b) return; this.closeModal(d); resolve(Number(b.dataset.i)); };
      (d as HTMLElement & { cancel?: () => void }).cancel = () => resolve(-1);
      this.modals.add(d);
      this.root.appendChild(d);
    });
  }

  private closeModal(m: HTMLElement): void { m.remove(); this.modals.delete(m); }

  text(id: string, text: string, o: TextOptions = {}): void {
    const el = this.place(id, 'txt', { follow: o.follow, x: o.x, y: o.y, dy: 0 });
    el.textContent = text;
    el.style.fontSize = (o.size ?? 16) + 'px';
    el.style.color = o.color ?? '#ffffff';
    el.style.transform = o.align === 'right' ? 'translate(-100%,-50%)' : o.align === 'left' ? 'translate(0,-50%)' : 'translate(-50%,-50%)';
    this.stats.texts = [...this.items.values()].filter((x) => x.el.classList.contains('txt')).length;
  }

  toast(text: string, seconds = 2): void {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    this.root.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, seconds * 1000);
  }

  remove(id: string): void {
    this.items.get(id)?.el.remove();
    this.items.delete(id);
    const h = this.keyHandlers.get(id);
    if (h) { window.removeEventListener('keydown', h); this.keyHandlers.delete(id); this.stats.actionBars = this.keyHandlers.size; }
  }

  clear(): void {
    for (const id of [...this.items.keys()]) this.remove(id);
    for (const m of [...this.modals]) { (m as HTMLElement & { cancel?: () => void }).cancel?.(); this.closeModal(m); }
  }

  /** 每帧：跟随实体的元素按相机投影定位；在相机背后时隐藏 */
  update(camera: THREE.Camera | null, extraHeight: (id: string) => number = () => 0): void {
    if (!camera) return;
    const w = this.root.clientWidth, h = this.root.clientHeight;
    const v = new THREE.Vector3();
    for (const [id, it] of this.items) {
      if (!it.follow) continue;
      const p = this.o.positionOf(it.follow);
      if (!p) { it.el.style.display = 'none'; continue; }
      v.set(p[0], p[1] + extraHeight(id), p[2]).project(camera);
      const behind = v.z > 1;
      it.el.style.display = behind ? 'none' : '';
      it.el.style.left = ((v.x + 1) / 2) * w + 'px';
      it.el.style.top = ((1 - v.y) / 2) * h + 'px';
    }
  }

  snapshot(): { items: { id: string; kind: string; text: string }[]; modals: number; stats: GameUI['stats'] } {
    return { items: [...this.items].map(([id, it]) => ({ id, kind: it.el.className, text: it.el.textContent ?? '' })), modals: this.modals.size, stats: { ...this.stats } };
  }

  dispose(): void {
    this.clear();
    this.root.remove();
  }
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

interface HudBarData { value: number; max: number; color: string; width: number; offset: number; label: string; hideWhenFull: boolean }

/** HudBar 组件 → 跟随实体的数值条 */
export function hudBarSystem(ui: GameUI): SystemDef & { offsets: Map<string, number> } {
  const live = new Set<string>();
  const offsets = new Map<string, number>();
  return Object.assign(defineSystem({
    name: 'aige.hud-bar',
    phase: 'render-sync',
    query: ['HudBar'],
    update({ entities }) {
      const seen = new Set<string>();
      for (const e of entities) {
        const b = e.get<HudBarData>('HudBar');
        const id = 'hud:' + e.id;
        if (b.hideWhenFull && b.value >= b.max) { if (live.has(id)) { ui.remove(id); live.delete(id); } continue; }
        seen.add(id);
        live.add(id);
        offsets.set(id, b.offset);
        ui.bar(id, { value: b.value, max: b.max, color: b.color, width: b.width, label: b.label || undefined, follow: e.id });
      }
      for (const id of [...live]) if (!seen.has(id)) { ui.remove(id); live.delete(id); }
    },
    dispose() { for (const id of live) ui.remove(id); live.clear(); },
  }), { offsets });
}