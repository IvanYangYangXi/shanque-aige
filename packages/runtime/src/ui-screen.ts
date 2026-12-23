// 游戏界面渲染（docs/04 第 9.2 节）：把 ui/<名字>.ui.json 渲染成 DOM（运行时覆盖层和编辑器 UI 画布共用，所见即所得）。
// 布局在 JS 里按 @aige/core 的 anchorRect / flowRects 计算，每个控件是绝对定位的 div；整个界面按参考分辨率排版后整体缩放。
// 每帧 sync()：求绑定的值 → 可见性和列表项数变了才重新布局 → 内容变了才改 DOM（按下和松开落在同一个元素上，点击才可靠）。
import { TemplateView } from './template-view';
import {
  anchorRect, flowOf, flowRects, formatTemplate, formatValue, listItemRects, parseBinding, resolveBinding, screenMetrics,
  type ActionSlot, type BindingContext, type CardOption, type ScreenMetrics, type UiDoc, type UiRect, type UiWidget, type Vec4,
} from '@aige/core';

export const UI_SCREEN_CSS = `
.aui-screen{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;font:20px/1.3 system-ui,"Microsoft YaHei",sans-serif;color:#fff}
.aui-screen .aui{position:absolute;box-sizing:border-box;pointer-events:none;overflow:visible}
.aui-screen .aui.clip{overflow:hidden}
.aui-screen .aui-tx{position:absolute;inset:0;display:flex;padding:0 6px;white-space:pre;overflow:hidden}
.aui-screen .aui-tx.wrap{white-space:pre-wrap;word-break:break-word}
.aui-screen .aui.sh .aui-tx,.aui-screen .aui.sh>.aui-lbl{text-shadow:0 1px 3px #000}
.aui-screen .aui-img{position:absolute;inset:0;width:100%;height:100%}
.aui-screen .aui-Button,.aui-screen .aui-ActionBar .slot,.aui-screen .aui-Cards .card,.aui-screen .aui-Dialog button{pointer-events:auto;cursor:pointer}
.aui-screen .aui-Button:hover{filter:brightness(1.18)}
.aui-screen .aui-Button.off{opacity:.45;cursor:default;filter:none}
.aui-screen .aui-ProgressBar>i{position:absolute;left:0;top:0;bottom:0;border-radius:inherit;transition:width .12s,height .12s}
.aui-screen .aui-ProgressBar>.aui-lbl{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;white-space:pre}
.aui-screen .aui-ActionBar{display:flex;justify-content:center;align-items:center}
.aui-screen .aui-ActionBar .slot{position:relative;flex:none;border-radius:10px;background:rgba(20,24,30,.82);border:1px solid rgba(255,255,255,.3);display:flex;align-items:center;justify-content:center;overflow:hidden}
.aui-screen .aui-ActionBar .slot.off{opacity:.45;cursor:default}
.aui-screen .aui-ActionBar .slot img{width:100%;height:100%;object-fit:cover}
.aui-screen .aui-ActionBar .slot .cd{position:absolute;inset:0;background:conic-gradient(rgba(0,0,0,.65) var(--p),transparent 0)}
.aui-screen .aui-ActionBar .slot .k{position:absolute;left:4px;top:2px;font-size:.42em;opacity:.85}
.aui-screen .aui-ActionBar .slot .n{position:absolute;right:4px;bottom:2px;font-size:.45em}
.aui-screen .aui-ActionBar .slot .l{position:absolute;bottom:0;left:0;right:0;font-size:.32em;text-align:center;background:rgba(0,0,0,.45);white-space:nowrap;overflow:hidden}
.aui-screen .aui-Cards{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px}
.aui-screen .aui-Cards h2{margin:0;font-size:1.3em;text-shadow:0 2px 4px #000}
.aui-screen .aui-Cards .row{display:flex;justify-content:center}
.aui-screen .aui-Cards .card{flex:none;padding:16px;border-radius:12px;background:linear-gradient(#2a3140,#1a1e27);border:2px solid var(--c,#8aa4ff);display:flex;flex-direction:column;gap:8px;transition:transform .12s;font-size:.8em}
.aui-screen .aui-Cards .card:hover{transform:translateY(-6px)}
.aui-screen .aui-Cards .card .ic{font-size:2.4em;text-align:center}
.aui-screen .aui-Cards .card .ic img{width:88px;height:88px;object-fit:cover}
.aui-screen .aui-Cards .card b{font-size:1.2em}
.aui-screen .aui-Cards .card small{color:var(--c,#8aa4ff)}
.aui-screen .aui-Dialog{display:flex;gap:16px;padding:16px 20px}
.aui-screen .aui-Dialog img{width:96px;height:96px;border-radius:8px;object-fit:cover;flex:none}
.aui-screen .aui-Dialog .sp{font-weight:600;color:#ffd166;margin-bottom:4px}
.aui-screen .aui-Dialog .bt{display:flex;gap:8px;margin-top:10px;justify-content:flex-end}
.aui-screen .aui-Dialog button{background:#3a4560;color:#fff;border:1px solid rgba(255,255,255,.3);border-radius:6px;padding:5px 16px;font:inherit}
.aui-screen .aui-empty{position:absolute;inset:0;border:1px dashed rgba(255,255,255,.35);display:flex;align-items:center;justify-content:center;font-size:14px;color:rgba(255,255,255,.55)}
`;

export function injectUiCss(id: string, css: string): void {
  if (typeof document === 'undefined' || document.getElementById(id)) return;
  const s = document.createElement('style');
  s.id = id;
  s.textContent = css;
  document.head.appendChild(s);
}

export interface ScreenHost {
  documents?: (template: string) => UiDoc[] | undefined;
  /** 资产 GUID → URL */
  urlOf?: (guid: string) => string | null;
  /** entity: / tag: 绑定读组件数据 */
  component?: BindingContext['component'];
  /** 按钮、动作栏、卡片、对话框按钮被点击 */
  onClick?: (id: string, extra: { index?: number; item?: unknown }) => void;
  /** 编辑器画布：不发点击事件，空图片显示占位框 */
  editor?: boolean;
}

interface NodeState { el: HTMLElement; sig: string; pos: string }

const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const cssColor = (c: unknown): string => {
  if (typeof c !== 'string' || !c) return '';
  const m = /^#([0-9a-f]{3,8})$/i.exec(c);
  if (m && (m[1]!.length === 4 || m[1]!.length === 8)) {
    const h = m[1]!.length === 4 ? m[1]!.split('').map((x) => x + x).join('') : m[1]!;
    return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' + parseInt(h.slice(4, 6), 16) + ',' + (parseInt(h.slice(6, 8), 16) / 255).toFixed(3) + ')';
  }
  return c;
};

import { sampleMotion, motionTime, type MotionKey } from '@aige/core';

function applyUiMotion(el: HTMLElement, k: MotionKey | null) {
  el.style.transform = k ? 'translate('+k.x+'px,'+k.y+'px) rotate('+k.rz+'deg) scale('+k.scale+')' : '';
  const base = el.style.getPropertyValue('--motion-opacity');
  el.style.opacity = k ? String(Number(base || 1)*k.alpha) : base === '1' ? '' : base;
}

/** 一个界面（一份 .ui.json）的 DOM */
export class ScreenView {
  private previewKey?: {id:string; key:MotionKey};
  motionStart = performance.now();
  private motionSeconds = 0;
  previewMotion(id: string, key: MotionKey | null) {
    if (!key && this.previewKey?.id !== id) return;
    this.previewKey = key ? {id,key} : undefined;
    for (const n of this.nodes.values()) if (n.el.dataset.uid === id && (key || n.el.style.transform)) applyUiMotion(n.el, key);
  }
  readonly el: HTMLDivElement;
  doc: UiDoc;
  vars: Record<string, unknown>;
  metrics: ScreenMetrics | null = null;
  /** 最近一次布局：控件 id → 矩形（参考像素，相对界面根区域；List 模板里的控件取第 1 项） */
  rects = new Map<string, UiRect>();
  private nodes = new Map<string, NodeState>();
  private seen = new Set<string>();
  private template?: TemplateView;
  private sizeKey = '';

  constructor(doc: UiDoc, readonly host: ScreenHost = {}, vars?: Record<string, unknown>) {
    injectUiCss('aige-ui-screen-css', UI_SCREEN_CSS);
    this.doc = doc;
    this.vars = vars ?? JSON.parse(JSON.stringify(doc.vars ?? {}));
    this.el = document.createElement('div');
    this.el.className = 'aui-screen';
    this.el.dataset.screen = doc.name;
  }

  /** 热重载：换文档，保留变量（文件里新增的变量补默认值） */
  setDoc(doc: UiDoc): void {
    for (const [k, v] of Object.entries(doc.vars ?? {})) if (!(k in this.vars)) this.vars[k] = JSON.parse(JSON.stringify(v));
    this.doc = doc;
    this.el.dataset.screen = doc.name;
    for (const n of this.nodes.values()) n.el.remove();
    this.nodes.clear();
    this.sizeKey = '';
  }

  private ctx(item?: unknown, index?: number): BindingContext {
    return { vars: this.vars, component: this.host.component, item, index };
  }

  private prop(w: UiWidget, key: string, c: BindingContext): unknown {
    const b = w.bind?.[key];
    if (b) { const v = resolveBinding(b, c); if (v !== undefined) return v; if (this.host.editor) return key === 'text' || key === 'label' ? '{' + b + '}' : w[key]; return undefined; }
    if (key.startsWith('style.')) return (w.style as Record<string, unknown> | undefined)?.[key.slice(6)];
    return w[key];
  }

  /** 每帧调用：w / h 是覆盖层大小（设备像素），safe 是安全区（左、上、右、下，设备像素） */
  sync(w: number, h: number, safe: Vec4 = [0, 0, 0, 0]): void {
    this.motionSeconds = (performance.now() - this.motionStart) / 1000;
    const m = screenMetrics(this.doc, w, h, safe);
    this.metrics = m;
    const key = m.scale.toFixed(5) + ',' + m.width.toFixed(2) + ',' + m.height.toFixed(2) + ',' + m.offsetX + ',' + m.offsetY;
    if (key !== this.sizeKey) {
      this.sizeKey = key;
      this.el.style.left = m.offsetX + 'px';
      this.el.style.top = m.offsetY + 'px';
      this.el.style.width = m.width + 'px';
      this.el.style.height = m.height + 'px';
      this.el.style.transform = 'scale(' + m.scale + ')';
    }
    this.seen.clear();
    this.rects.clear();
    const widgets = !this.host.editor && this.doc.vars.viewTemplate && this.doc.vars.viewRoot &&
      typeof this.vars.currentPage === 'string' && this.vars.currentPage !== this.doc.name ? [] : this.doc.widgets;
    this.place(widgets, this.el, '', m.width, m.height, null, 0, 0, this.ctx());
    for (const [k, n] of this.nodes) if (!this.seen.has(k)) { n.el.remove(); this.nodes.delete(k); }
    if (this.doc.vars.viewTemplate && (this.host.editor || this.doc.vars.viewRoot)) {
      this.template ??= new TemplateView(this.el, this.host);
      this.template.sync(this.doc, this.vars, w, h, m.scale, m.offsetX, m.offsetY);
    } else if (this.template) { this.template.dispose(); this.template = undefined; }
  }

  private visible(w: UiWidget, c: BindingContext): boolean {
    const v = this.prop(w, 'visible', c);
    return this.host.editor ? w.visible !== false : v !== false && v !== 0 && v !== null && v !== '';
  }

  private place(list: UiWidget[], parentEl: HTMLElement, prefix: string, pw: number, ph: number, parent: UiWidget | null, ax: number, ay: number, c: BindingContext): void {
    const vis = list.map((w) => this.visible(w, c));
    let rects: (UiRect | null)[];
    if (parent?.type === 'Panel' && parent.layout && parent.layout !== 'none') {
      const shown = list.filter((_, i) => vis[i]);
      const fr = flowRects(flowOf(parent), shown.map((w) => w.size), pw, ph);
      let j = 0;
      rects = list.map((_, i) => (vis[i] ? fr[j++]! : null));
    } else {
      const pad = parent?.type === 'Panel' ? ((parent.padding as Vec4) ?? [0, 0, 0, 0]) : [0, 0, 0, 0];
      rects = list.map((w) => { const r = anchorRect(w, pw - pad[0] - pad[2], ph - pad[1] - pad[3]); return { ...r, x: r.x + pad[0], y: r.y + pad[1] }; });
    }
    list.forEach((w, i) => {
      const r = rects[i];
      const key = prefix + w.id;
      if (!vis[i] || !r) { if (!this.rects.has(w.id) && r) this.rects.set(w.id, { x: ax + r.x, y: ay + r.y, w: r.w, h: r.h }); return; }
      if (!this.rects.has(w.id)) this.rects.set(w.id, { x: ax + r.x, y: ay + r.y, w: r.w, h: r.h });
      const n = this.node(key, w, parentEl);
      this.seen.add(key);
      const pos = r.x.toFixed(2) + ',' + r.y.toFixed(2) + ',' + r.w.toFixed(2) + ',' + r.h.toFixed(2);
      if (n.pos !== pos) { n.pos = pos; Object.assign(n.el.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }); }
      // Template nodes supply layout and picking. The frame draws their content.
      const targets = this.doc.vars.viewTemplate && this.doc.vars.targets;
      const mapped = !!targets && Object.hasOwn(targets, w.id);
      if (mapped) {
        n.el.style.visibility = 'hidden';
      } else {
        n.el.style.visibility = parent && targets && Object.hasOwn(targets, parent.id) ? 'visible' : '';
        this.content(n, w, c, key);
      }
      if (w.type === 'Panel' && w.children?.length) this.place(w.children, n.el, prefix, r.w, r.h, w, ax + r.x, ay + r.y, c);
      if (w.type === 'List' && w.children) {
        let items = this.prop(w, 'items', c);
        if (!Array.isArray(items)) items = [];
        const arr = items as unknown[];
        const ir = listItemRects(w, r.w, r.h, arr.length);
        arr.forEach((item, k) => {
          const ik = key + '#' + k;
          const box = this.node(ik, null, n.el);
          this.seen.add(ik);
          const p2 = ir[k]!.x + ',' + ir[k]!.y + ',' + ir[k]!.w + ',' + ir[k]!.h;
          if (box.pos !== p2) { box.pos = p2; Object.assign(box.el.style, { left: ir[k]!.x + 'px', top: ir[k]!.y + 'px', width: ir[k]!.w + 'px', height: ir[k]!.h + 'px' }); }
          this.place(w.children!, box.el, ik + '/', ir[k]!.w, ir[k]!.h, null, ax + r.x + ir[k]!.x, ay + r.y + ir[k]!.y, this.ctx(item, k));
        });
      }
    });
  }

  private node(key: string, w: UiWidget | null, parentEl: HTMLElement): NodeState {
    let n = this.nodes.get(key);
    if (n && n.el.parentElement !== parentEl) { n.el.remove(); this.nodes.delete(key); n = undefined; }
    if (n && w && n.el.dataset.type !== w.type) { n.el.remove(); this.nodes.delete(key); n = undefined; }
    if (!n) {
      const el = document.createElement('div');
      el.className = w ? 'aui aui-' + w.type + (w.type === 'Text' ? ' txt' : '') : 'aui aui-item';
      if (w) { el.dataset.uid = w.id; el.dataset.type = w.type; }
      parentEl.appendChild(el);
      n = { el, sig: '', pos: '' };
      this.nodes.set(key, n);
    }
    return n;
  }

  private icon(v: unknown): string {
    if (typeof v !== 'string' || !v) return '';
    const url = /^a_/.test(v) ? this.host.urlOf?.(v) : /^(https?:|data:|\/)/.test(v) ? v : null;
    return url ? '<img src="' + esc(url) + '">' : esc(v);
  }

  private click(id: string, extra: { index?: number; item?: unknown }): void {
    if (!this.host.editor) this.host.onClick?.(id, extra);
  }

  /** 内容和样式：签名没变就不动 DOM */
  private content(n: NodeState, w: UiWidget, c: BindingContext, key: string): void {
    const st = { ...(w.style ?? {}) } as Record<string, unknown>;
    for (const k of ['color', 'bg']) { const b = w.bind?.['style.' + k]; if (b) { const v = resolveBinding(b, c); if (typeof v === 'string') st[k] = v; } }
    const opacity = Number(this.prop(w, 'opacity', c) ?? 1);
    let html = '';
    let cls = 'aui aui-' + w.type + (w.type === 'Text' ? ' txt' : '') + (w.clip ? ' clip' : '') + (st.shadow !== false ? ' sh' : '');
    const text = (k: string, locals: Record<string, unknown> = {}) => { const v = this.prop(w, k, c); return v === undefined || v === null ? (w.bind?.[k] ? '—' : '') : formatTemplate(typeof v === 'string' ? v : formatValue(v, parseBinding(w.bind?.[k] ?? '')?.format ?? null), c, locals); };
    const flex = 'justify-content:' + (st.align === 'center' ? 'center' : st.align === 'right' ? 'flex-end' : 'flex-start') + ';align-items:' + (st.valign === 'top' ? 'flex-start' : st.valign === 'bottom' ? 'flex-end' : 'center') + ';text-align:' + (st.align ?? 'left');
    let onclick: ((e: MouseEvent) => void) | null = null;
    switch (w.type) {
      case 'Text': html = '<div class="aui-tx' + (w.wrap ? ' wrap' : '') + '" style="' + flex + '">' + esc(text('text')) + '</div>'; break;
      case 'Image': {
        const img = this.prop(w, 'image', c);
        const url = typeof img === 'string' && img ? (/^a_/.test(img) ? this.host.urlOf?.(img) : img) : null;
        html = url ? '<img class="aui-img" style="object-fit:' + (w.fit === 'stretch' ? 'fill' : w.fit === 'cover' ? 'cover' : 'contain') + '" src="' + esc(url) + '">' : this.host.editor ? '<div class="aui-empty">图片</div>' : '';
        break;
      }
      case 'Button': {
        const off = !!this.prop(w, 'disabled', c);
        if (off) cls += ' off';
        html = (w.image ? this.icon(w.image) : '') + '<div class="aui-tx" style="' + flex + '">' + esc(text('text')) + (w.key ? ' <small style="opacity:.6">[' + esc(String(w.key)) + ']</small>' : '') + '</div>';
        onclick = () => { if (!off) this.click(w.id, this.itemExtra(c)); };
        break;
      }
      case 'ProgressBar': {
        const v = Number(this.prop(w, 'value', c) ?? 0), mx = Number(this.prop(w, 'max', c) ?? 1);
        const k = Math.max(0, Math.min(1, v / Math.max(1e-6, mx))) * 100;
        const dir = String(w.direction ?? 'ltr');
        const fill = cssColor(this.prop(w, 'fill', c) ?? '#e5484d');
        const geo = dir === 'rtl' ? 'left:auto;right:0;width:' + k.toFixed(1) + '%' : dir === 'btt' ? 'top:auto;width:100%;height:' + k.toFixed(1) + '%' : dir === 'ttb' ? 'bottom:auto;width:100%;height:' + k.toFixed(1) + '%' : 'width:' + k.toFixed(1) + '%';
        const label = text('label', { value: v, max: mx, percent: k / 100 });
        html = '<i style="' + geo + ';background:' + esc(fill) + '"></i>' + (label ? '<span class="aui-lbl">' + esc(label) + '</span>' : '');
        break;
      }
      case 'ActionBar': {
        let slots = this.prop(w, 'slots', c);
        if (!Array.isArray(slots)) slots = [];
        const sz = Number(w.slotSize ?? 64), gap = Number(w.gap ?? 8);
        html = (slots as ActionSlot[]).map((s, i) => '<div class="slot' + (s.disabled ? ' off' : '') + '" data-i="' + i + '" title="' + esc(s.label ?? '') + '" style="width:' + sz + 'px;height:' + sz + 'px;font-size:' + Math.round(sz * 0.42) + 'px;margin:0 ' + gap / 2 + 'px">' + this.icon(s.icon ?? String(s.label ?? '').slice(0, 1))
          + (s.cooldown && s.cooldown > 0 ? '<div class="cd" style="--p:' + (Math.min(1, s.cooldown) * 100).toFixed(1) + '%"></div>' : '')
          + (s.key ? '<span class="k">' + esc(s.key) + '</span>' : '') + (s.count !== undefined ? '<span class="n">' + s.count + '</span>' : '')
          + '<span class="l">' + esc(s.label ?? '') + '</span></div>').join('');
        onclick = (e) => { const s = (e.target as HTMLElement).closest('.slot') as HTMLElement | null; const i = Number(s?.dataset.i); if (s && !(slots as ActionSlot[])[i]?.disabled) this.click(w.id, { index: i }); };
        break;
      }
      case 'Cards': {
        let opts = this.prop(w, 'options', c);
        if (!Array.isArray(opts)) opts = [];
        const size = (w.cardSize as number[]) ?? [220, 280];
        const title = text('title');
        html = (title ? '<h2>' + esc(title) + '</h2>' : '') + '<div class="row" style="gap:' + Number(w.gap ?? 16) + 'px">' + (opts as CardOption[]).map((o, i) => '<div class="card" data-i="' + i + '" style="width:' + size[0] + 'px;min-height:' + size[1] + 'px;--c:' + esc(o.color ?? '#8aa4ff') + '"><div class="ic">' + this.icon(o.icon) + '</div><b>' + esc(o.title ?? '') + '</b>' + (o.tag ? '<small>' + esc(o.tag) + '</small>' : '') + '<div>' + esc(o.text ?? '') + '</div></div>').join('') + '</div>';
        onclick = (e) => { const el = (e.target as HTMLElement).closest('.card') as HTMLElement | null; if (el) this.click(w.id, { index: Number(el.dataset.i) }); };
        break;
      }
      case 'Dialog': {
        let btns = this.prop(w, 'buttons', c);
        if (!Array.isArray(btns)) btns = ['继续'];
        const portrait = this.prop(w, 'portrait', c);
        const speaker = text('speaker');
        html = (portrait ? this.icon(portrait) : '') + '<div style="flex:1;display:flex;flex-direction:column">' + (speaker ? '<div class="sp">' + esc(speaker) + '</div>' : '') + '<div style="flex:1;white-space:pre-wrap">' + esc(text('text')) + '</div>'
          + '<div class="bt">' + (btns as string[]).map((b, i) => '<button data-i="' + i + '">' + esc(String(b)) + '</button>').join('') + '</div></div>';
        onclick = (e) => { const b = (e.target as HTMLElement).closest('button') as HTMLElement | null; if (b) this.click(w.id, { index: Number(b.dataset.i) }); };
        break;
      }
      case 'List': if (this.host.editor && !(w.children?.length)) html = '<div class="aui-empty">列表：把控件拖进来作为每一项的模板</div>'; break;
      case 'Panel': break;
    }
    const style: string[] = [];
    if (st.color) style.push('color:' + cssColor(st.color));
    if (st.fontSize) style.push('font-size:' + st.fontSize + 'px');
    if (st.bold) style.push('font-weight:700');
    if (st.bg) style.push('background-color:' + cssColor(st.bg));
    if (st.bgImage) { const u = this.host.urlOf?.(String(st.bgImage)) ?? (/^(https?:|data:|\/)/.test(String(st.bgImage)) ? String(st.bgImage) : null); if (u) style.push('background-image:url("' + u + '");background-size:100% 100%'); }
    if (st.radius) style.push('border-radius:' + st.radius + 'px');
    if (st.borderWidth) style.push('border:' + st.borderWidth + 'px solid ' + cssColor(st.borderColor ?? '#ffffff'));
    if (opacity !== 1 && Number.isFinite(opacity)) style.push('opacity:' + Math.max(0, Math.min(1, opacity)));
    if (w.motion) style.push('--motion-opacity:' + (Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1));
    const sig = cls + '|' + style.join(';') + '|' + html;
    if (n.sig !== sig) {
      n.sig = sig;
      n.el.className = cls;
      const keep = { left: n.el.style.left, top: n.el.style.top, width: n.el.style.width, height: n.el.style.height };
      n.el.setAttribute('style', style.join(';'));
      Object.assign(n.el.style, keep);
      // 容器的子控件是单独的节点，不能被 innerHTML 冲掉
      if (w.type === 'Panel' || w.type === 'List') {
        let own = n.el.querySelector(':scope > .aui-own') as HTMLElement | null;
        if (html) { if (!own) { own = document.createElement('div'); own.className = 'aui-own'; own.style.cssText = 'position:absolute;inset:0'; n.el.prepend(own); } own.innerHTML = html; }
        else own?.remove();
      } else n.el.innerHTML = html;
    }
    n.el.dataset.key = key;
    if (w.motion && !this.host.editor) applyUiMotion(n.el, sampleMotion(w.motion, motionTime(w.motion, this.motionSeconds)));
    else if (w.motion && this.previewKey?.id === w.id) applyUiMotion(n.el, this.previewKey.key);
    else if (n.el.style.transform) applyUiMotion(n.el, null);
    n.el.onclick = onclick;
  }

  private itemExtra(c: BindingContext): { index?: number; item?: unknown } {
    return c.index === undefined ? {} : { index: c.index, item: c.item };
  }

  /** 快捷键（Button.key、ActionBar 格子的 key）：返回是否处理 */
  key(k: string): boolean {
    const lk = k.toLowerCase();
    let hit = false;
    const visit = (list: UiWidget[]) => {
      for (const w of list) {
        if (hit || w.visible === false || this.prop(w, 'visible', this.ctx()) === false) continue;
        if (w.type === 'Button' && typeof w.key === 'string' && w.key && w.key.toLowerCase() === lk && !this.prop(w, 'disabled', this.ctx())) { this.click(w.id, {}); hit = true; return; }
        if (w.type === 'ActionBar') {
          const slots = this.prop(w, 'slots', this.ctx());
          if (Array.isArray(slots)) { const i = (slots as ActionSlot[]).findIndex((s) => s.key && s.key.toLowerCase() === lk); if (i >= 0 && !(slots as ActionSlot[])[i]!.disabled) { this.click(w.id, { index: i }); hit = true; return; } }
        }
        if (w.type === 'Panel' && w.children) visit(w.children);
      }
    };
    visit(this.doc.widgets);
    return hit;
  }

  /** 屏幕上的文字（测试和 run_observe 的 state 用） */
  texts(): string[] {
    return [...this.el.querySelectorAll('.aui')].filter((e) => !e.querySelector('.aui')).map((e) => (e.textContent ?? '').trim()).filter(Boolean);
  }

  dispose(): void {
    this.template?.dispose(); this.el.remove();
    this.nodes.clear();
  }
}
