import { translate, currentText, useText } from './i18n';
// UI 编辑模式（docs/05 第 6.4 节）：游戏界面 ui/*.ui.json 的可视化编辑。画布用运行时同一套渲染（ScreenView），所见即所得。
// 所有修改都走 Core 的 uiDoc.edit（一次操作 = 一个可撤销事务，撤销历史里区分 AI 和你）；拖动和缩放时只在本地预览，松开才提交。
import { useUiNavigation } from './ui-navigation';
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import {
  anchorAxes, anchorFromAxes, uiPreviewPresets, bindableKeys, fieldsOf, findWidget, getComponentDef, listComponentDefs, makeWidget, newWidgetId, rectToLayout, screenMetrics, walkWidgets,
  UI_ANCHORS, UI_CONTAINERS, UI_STYLE_FIELDS, UI_TYPE_FIELDS, UI_WIDGET_TYPES,
  type UiAnchor, type UiDoc, type UiEditOp, type UiFieldDef, type UiRect, type UiWidget, type UiWidgetType, type Vec4,
} from '@aige/core';
import { paintDom, ScreenView } from '@aige/runtime';
import * as A from './actions';
import { AssetPicker } from './assets-panel';
import { ask, openMenu } from './overlays';
import { ColorInput, NumberInput, TextInput } from './panels';
import { MotionPanel } from './motion-panel';
import { set as setMain, get as getMain, toast, useStore } from './store';

// ---------------- 状态 ----------------

/** 预览分辨率：和视口的设备预览共用 @aige/core 的设备表（devices.ts），手机平板 = 逻辑像素 × DPR */
export const UI_PRESETS: Record<string, { label: string; size: [number, number]; safe: Vec4 }> = uiPreviewPresets();

export interface ScreenInfo { name: string; path: string; widgets: number; visible: boolean; layer: number; error: string | null }
interface UiState {
  sceneBackdrop: boolean;
  mode: 'scene' | 'ui';
  screens: ScreenInfo[];
  open: string | null;
  doc: UiDoc | null;
  /** 拖动中的本地预览（松开后被 Core 的结果替换） */
  preview: UiDoc | null;
  sel: string[];
  preset: string;
  guides: boolean;
  clipboard: UiWidget[];
}
export const useUi = create<UiState>(() => ({
  sceneBackdrop: localStorage.getItem('aige.ui.sceneBackdrop') === '1',
  mode: 'scene', screens: [], open: localStorage.getItem('aige.ui.open'), doc: null, preview: null, sel: [],
  preset: localStorage.getItem('aige.ui.preset') ?? '16:9', guides: true, clipboard: [],
}));
const setUi = useUi.setState, getUi = useUi.getState;

export const uiModeActive = () => getUi().mode === 'ui';

export function setMode(mode: 'scene' | 'ui'): void {
  setUi({ mode });
  if (mode === 'ui') void refreshScreens(true);
}

export async function refreshScreens(openFirst = false): Promise<void> {
  const rpc = A.getRpc();
  if (!rpc) return;
  const r = await rpc.call<{ screens: ScreenInfo[] }>('uiDoc.list');
  setUi({ screens: r.screens });
  const open = getUi().open;
  if (open && r.screens.some((s) => s.name === open)) { if (!getUi().doc || getUi().doc!.name !== open) await openScreen(open); }
  else if (openFirst && r.screens[0]) await openScreen(r.screens[0].name);
  else if (open && !r.screens.some((s) => s.name === open)) setUi({ open: null, doc: null, sel: [] });
}

export async function openScreen(name: string): Promise<void> {
  const r = await A.getRpc().call<{ name: string; doc: UiDoc | null; error: string | null }>('uiDoc.get', { screen: name }).catch(() => null);
  if (!r) return;
  localStorage.setItem('aige.ui.open', r.name);
  const ids = new Set<string>();
  if (r.doc) walkWidgets(r.doc.widgets, (w) => ids.add(w.id));
  setUi({ open: r.name, doc: r.doc, preview: null, sel: getUi().open === r.name ? getUi().sel.filter((x) => ids.has(x)) : [] });
  if (r.error) toast(translate('界面文件有问题：') + r.error);
}

/** 一次修改 = 一个事务 */
export async function uiEdit(label: string, ops: UiEditOp[], extra: { create?: boolean; settings?: Record<string, unknown>; screen?: string } = {}): Promise<{ refs: Record<string, string> } | null> {
  const screen = extra.screen ?? getUi().open;
  if (!screen) return null;
  try {
    const r = await A.getRpc().call<{ refs: Record<string, string>; doc: UiDoc; screen: string }>('uiDoc.edit', { screen, ops, label, source: 'user', ...extra });
    if (r.screen === getUi().open || extra.create) setUi({ open: r.screen, doc: r.doc, preview: null });
    return r;
  } catch (e) {
    const err = e as { message?: string; details?: { path: string; reason: string }[] };
    toast((err.message ?? String(e)) + (err.details?.[0] ? '：' + err.details[0].path + ' ' + err.details[0].reason : ''));
    setUi({ preview: null });
    return null;
  }
}

export async function newScreen(): Promise<void> {
  const name = await ask({ title: '新建游戏界面', message: currentText()('界面名（文件 ui/<名字>.ui.json；脚本里 ui.screen(名字)）。例如 hud、pause、upgrade-choice'), input: 'hud', okLabel: '新建' });
  if (!name) return;
  setMode('ui');
  const r = await uiEdit('新建界面 ' + name, [], { create: true, screen: name.trim() });
  if (r) { await refreshScreens(); await openScreen(name.trim()); }
}

/** Core 推来的 uidoc.changed：刷新列表、当前界面；运行中的游戏热重载 */
export function onUiDocChanged(e: { name?: string | null; doc?: UiDoc | null; source?: string; label?: string }): void {
  void refreshScreens();
  // AI 的修改和撤销重做在界面模式里提示一下（撤销历史里 AI 的修改单独标出）
  if (uiModeActive() && e.label && e.source !== 'user') toast(e.label);
  if (e.name && e.name === getUi().open) {
    if (e.doc) {
      const ids = new Set<string>();
      walkWidgets(e.doc.widgets, (w) => ids.add(w.id));
      setUi({ doc: e.doc, preview: null, sel: getUi().sel.filter((x) => ids.has(x)) });
    } else void openScreen(e.name);
  }
  const rt = A.viewport()?.playRt;
  if (rt) void A.getRpc().call<{ docs: UiDoc[] }>('uiDoc.all').then((r) => rt.setUiDocs(r.docs)).catch(() => {});
}

const curDoc = () => getUi().preview ?? getUi().doc;

// ---------------- 绑定的预览值（编辑器里按场景数据求值） ----------------

function sceneComponent(kind: 'entity' | 'tag', target: string, comp: string): unknown {
  const doc = getMain().doc;
  const e = doc?.entities.find((x) => (kind === 'entity' ? x.id === target || x.name === target : (x.tags ?? []).includes(target)));
  return e?.components[comp];
}

// ---------------- 画布 ----------------

interface DragState {
  kind: 'move' | 'resize' | 'marquee';
  handle?: string;
  startX: number; startY: number;
  /** 拖动开始时各控件的绝对矩形（参考像素）和父容器内容区 */
  items: { id: string; rect: UiRect; parent: UiRect; flow: boolean }[];
  moved: boolean;
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function UiCanvas() {
  const tx = useText();
  const backdrop = useUi(s => s.sceneBackdrop);
  const host = useRef<HTMLDivElement>(null);
  const game = useRef<HTMLDivElement>(null);
  const viewRef = useRef<ScreenView | null>(null);
  const doc = useUi((s) => s.preview ?? s.doc);
  const sel = useUi((s) => s.sel);
  const preset = useUi((s) => s.preset);
  const guides = useUi((s) => s.guides);
  const screens = useUi((s) => s.screens);
  const sceneDoc = useStore((s) => s.doc);
  useEffect(() => {
    const preferred = doc?.vars.viewPreset;
    if (doc?.vars.viewTemplate && typeof preferred === 'string' && Object.hasOwn(UI_PRESETS, preferred))
      setUi({ preset: preferred });
  }, [doc?.name, doc?.vars.viewPreset]);
  const [box, setBox] = useState({ w: 800, h: 450 });
  const [tick, setTick] = useState(0);
  const [snap, setSnap] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const [marquee, setMarquee] = useState<UiRect | null>(null);
  const drag = useRef<DragState | null>(null);
  const P = UI_PRESETS[preset] ?? UI_PRESETS['16:9']!;
  const [devW, devH] = P.size;
  const nav = useUiNavigation(host, box, devW, devH, preset, drag);
  const zoom = nav.scale;
  const fx = (box.w - devW * zoom) / 2 + nav.x, fy = (box.h - devH * zoom) / 2 + nav.y;

  useEffect(() => {
    const ro = new ResizeObserver(() => { const r = host.current!.getBoundingClientRect(); setBox({ w: r.width, h: r.height }); });
    ro.observe(host.current!);
    return () => ro.disconnect();
  }, []);

  // ScreenView：文档变了就 setDoc，然后同步一次
  useEffect(() => {
    if (!doc) { viewRef.current?.dispose(); viewRef.current = null; return; }
    if (!viewRef.current) {
      viewRef.current = new ScreenView(doc, { editor: true, urlOf: (g) => { const a = getMain().assets.find((x) => x.guid === g); return a ? '/project/' + a.path + '?v=' + a.version : null; }, component: sceneComponent });
      game.current!.appendChild(viewRef.current.el);
    } else if (viewRef.current.doc !== doc) {
      viewRef.current.setDoc(doc);
      viewRef.current.vars = JSON.parse(JSON.stringify(doc.vars ?? {}));
    }
    viewRef.current.sync(devW, devH, P.safe);
    canvasView = viewRef.current;
    setTick((t) => t + 1);
  }, [doc, devW, devH, preset, sceneDoc]);
  useEffect(() => () => { viewRef.current?.dispose(); viewRef.current = null; canvasView = null; }, []);

  const v = viewRef.current;
  const m = v?.metrics ?? (doc ? screenMetrics(doc, devW, devH, P.safe) : null);
  /** 参考像素（相对界面根区域）→ 画布坐标（相对 host） */
  const toScreen = (r: UiRect): UiRect => {
    if (!m) return r;
    const k = m.scale * zoom;
    return { x: fx + (m.offsetX + r.x * m.scale) * zoom, y: fy + (m.offsetY + r.y * m.scale) * zoom, w: r.w * k, h: r.h * k };
  };
  const k = m ? m.scale * zoom : 1;
  const rects = v?.rects ?? new Map<string, UiRect>();

  /** 控件的父容器内容区（绝对，参考像素）和是否是横排 / 竖排（位置由父容器决定） */
  const parentOf = (id: string): { rect: UiRect; flow: boolean } => {
    const d = curDoc()!;
    const f = findWidget(d, id);
    const p = f?.parent;
    if (!p) return { rect: { x: 0, y: 0, w: m?.width ?? devW, h: m?.height ?? devH }, flow: false };
    const pr = rects.get(p.id) ?? { x: 0, y: 0, w: 0, h: 0 };
    if (p.type === 'List') {
      const size = (p.itemSize as [number, number]) ?? [200, 40];
      return { rect: { x: pr.x, y: pr.y, w: size[0], h: size[1] }, flow: false };
    }
    const pad = (p.padding as Vec4) ?? [0, 0, 0, 0];
    return { rect: { x: pr.x + pad[0], y: pr.y + pad[1], w: pr.w - pad[0] - pad[2], h: pr.h - pad[1] - pad[3] }, flow: !!p.layout && p.layout !== 'none' };
  };

  /** 点在哪个控件上（最上层、最深的） */
  const hits = (px: number, py: number): UiWidget[] => {
    const found: UiWidget[] = [];
    const visit = (list: UiWidget[]) => {
      for (const w of list) {
        const r = rects.get(w.id);
        if (!r || w.visible === false) continue;
        const s = toScreen(r);
        if (px >= s.x && px <= s.x + s.w && py >= s.y && py <= s.y + s.h) found.push(w);
        if (w.children) visit(w.children);
      }
    };
    visit(curDoc()?.widgets ?? []);
    return found.reverse();
  };
  const hit = (px: number, py: number) => hits(px, py)[0]?.id ?? null;

  const local = (e: { clientX: number; clientY: number }) => { const r = host.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };

  const onDown = (e: React.PointerEvent) => {
    if (nav.begin(e) || e.button !== 0 || !doc) return;
    host.current!.focus();
    const [px, py] = local(e);
    const handle = (e.target as HTMLElement).dataset.handle;
    let ids = getUi().sel;
    if (!handle && !(e.target as HTMLElement).dataset.moveSelection) {
      const id = hit(px, py);
      const add = e.ctrlKey || e.shiftKey || e.metaKey;
      if (!id) { if (!add) setUi({ sel: [] }); drag.current = { kind: 'marquee', startX: px, startY: py, items: [], moved: false }; (e.target as HTMLElement).setPointerCapture(e.pointerId); return; }
      if (add) { ids = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]; setUi({ sel: ids }); if (!ids.includes(id)) return; }
      else if (!ids.includes(id)) { ids = [id]; setUi({ sel: ids }); }
    }
    const items = ids.map((id) => ({ id, rect: rects.get(id)!, ...(() => { const p = parentOf(id); return { parent: p.rect, flow: p.flow }; })() })).filter((x) => x.rect);
    // 选中了父子两个时只移动父
    const top = items.filter((it) => !items.some((o) => o.id !== it.id && isAncestor(o.id, it.id)));
    drag.current = { kind: handle ? 'resize' : 'move', handle, startX: px, startY: py, items: handle ? items.slice(0, 1) : top, moved: false };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    if (nav.move(e)) return;
    const d = drag.current;
    if (!d || !doc) return;
    const [px, py] = local(e);
    const dx = (px - d.startX) / k, dy = (py - d.startY) / k;
    if (!d.moved && Math.hypot(px - d.startX, py - d.startY) < 3) return;
    d.moved = true;
    if (d.kind === 'marquee') {
      const r = { x: Math.min(px, d.startX), y: Math.min(py, d.startY), w: Math.abs(px - d.startX), h: Math.abs(py - d.startY) };
      setMarquee(r);
      const ids: string[] = [];
      walkWidgets(doc.widgets, (w, parent) => { const rr = rects.get(w.id); if (!rr || parent) return; const s = toScreen(rr); if (s.x >= r.x && s.y >= r.y && s.x + s.w <= r.x + r.w && s.y + s.h <= r.y + r.h) ids.push(w.id); });
      setUi({ sel: ids });
      return;
    }
    const next = JSON.parse(JSON.stringify(getUi().doc)) as UiDoc;
    const guidesX: number[] = [], guidesY: number[] = [];
    const tol = 6 / k;
    for (const it of d.items) {
      if (d.kind === 'move' && it.flow) continue;
      let r = { ...it.rect };
      if (d.kind === 'move') { r.x += dx; r.y += dy; }
      else {
        const h = d.handle!;
        if (h.includes('e')) r.w = Math.max(4, it.rect.w + dx);
        if (h.includes('s')) r.h = Math.max(4, it.rect.h + dy);
        if (h.includes('w')) { r.x = it.rect.x + Math.min(dx, it.rect.w - 4); r.w = it.rect.w - Math.min(dx, it.rect.w - 4); }
        if (h.includes('n')) { r.y = it.rect.y + Math.min(dy, it.rect.h - 4); r.h = it.rect.h - Math.min(dy, it.rect.h - 4); }
      }
      // 吸附：父容器边缘和中线、同级控件的边缘和中线（Alt 按住不吸附）
      if (!e.altKey && d.items.length === 1) {
        const cand = snapLines(it.id, it.parent);
        const sx = snapAxis(d.kind === 'move' ? [r.x, r.x + r.w / 2, r.x + r.w] : [d.handle!.includes('w') ? r.x : NaN, d.handle!.includes('e') ? r.x + r.w : NaN], cand.x, tol);
        if (sx) { if (d.kind === 'move') r.x += sx.delta; else if (d.handle!.includes('w')) { r.x += sx.delta; r.w -= sx.delta; } else r.w += sx.delta; guidesX.push(sx.line); }
        const sy = snapAxis(d.kind === 'move' ? [r.y, r.y + r.h / 2, r.y + r.h] : [d.handle!.includes('n') ? r.y : NaN, d.handle!.includes('s') ? r.y + r.h : NaN], cand.y, tol);
        if (sy) { if (d.kind === 'move') r.y += sy.delta; else if (d.handle!.includes('n')) { r.y += sy.delta; r.h -= sy.delta; } else r.h += sy.delta; guidesY.push(sy.line); }
      }
      if (!e.altKey) r = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
      const f = findWidget(next, it.id);
      if (!f) continue;
      const lay = rectToLayout(f.widget.anchor, { x: r.x - it.parent.x, y: r.y - it.parent.y, w: r.w, h: r.h }, it.parent.w, it.parent.h);
      const [ax, ay] = anchorAxes(f.widget.anchor);
      if (!it.flow) f.widget.pos = [ax === 'stretch' ? f.widget.pos[0] : lay.pos[0], ay === 'stretch' ? f.widget.pos[1] : lay.pos[1]];
      f.widget.size = [ax === 'stretch' ? f.widget.size[0] : lay.size[0], ay === 'stretch' ? f.widget.size[1] : lay.size[1]];
      if (ax === 'stretch' || ay === 'stretch') { const mg = f.widget.margin ?? [0, 0, 0, 0]; f.widget.margin = [ax === 'stretch' ? lay.margin[0] : mg[0], ay === 'stretch' ? lay.margin[1] : mg[1], ax === 'stretch' ? lay.margin[2] : mg[2], ay === 'stretch' ? lay.margin[3] : mg[3]]; }
    }
    setSnap({ x: guidesX, y: guidesY });
    setUi({ preview: next });
  };

  const onUp = (e: React.PointerEvent) => {
    if (nav.end(e)) return;
    const d = drag.current;
    drag.current = null;
    setSnap({ x: [], y: [] });
    setMarquee(null);
    if (!d || !d.moved || d.kind === 'marquee') return;
    const pv = getUi().preview;
    if (!pv) return;
    const ops: UiEditOp[] = [];
    for (const it of d.items) {
      const w = findWidget(pv, it.id)?.widget;
      if (!w) continue;
      const set: Record<string, unknown> = { pos: w.pos, size: w.size };
      if (w.margin) set.margin = w.margin;
      ops.push({ op: 'update', id: it.id, set });
    }
    if (ops.length) void uiEdit((d.kind === 'move' ? '移动' : '缩放') + '控件 ' + d.items.map((x) => x.id).join('、'), ops);
  };

  const snapLines = (id: string, parent: UiRect) => {
    const x = [parent.x, parent.x + parent.w / 2, parent.x + parent.w], y = [parent.y, parent.y + parent.h / 2, parent.y + parent.h];
    const d = curDoc()!;
    const f = findWidget(d, id);
    for (const s of f?.list ?? []) {
      if (s.id === id) continue;
      const r = rects.get(s.id);
      if (r) { x.push(r.x, r.x + r.w / 2, r.x + r.w); y.push(r.y, r.y + r.h / 2, r.y + r.h); }
    }
    return { x, y };
  };

  const isAncestor = (a: string, b: string) => { const d = curDoc(); const f = d && findWidget(d, a); let found = false; if (f) walkWidgets(f.widget.children ?? [], (w) => { if (w.id === b) found = true; }); return found; };

  // 控件面板拖进来
  const onDrop = (e: React.DragEvent) => {
    const type = e.dataTransfer.getData('application/x-aige-ui-widget') as UiWidgetType;
    if (!type || !doc || !m) return;
    e.preventDefault();
    const [px, py] = local(e);
    const ref = { x: ((px - fx) / zoom - m.offsetX) / m.scale, y: ((py - fy) / zoom - m.offsetY) / m.scale };
    // 落在哪个容器里
    let parent: string | null = null;
    walkWidgets(doc.widgets, (w) => { const r = rects.get(w.id); if (r && UI_CONTAINERS.has(w.type) && ref.x >= r.x && ref.x <= r.x + r.w && ref.y >= r.y && ref.y <= r.y + r.h) parent = w.id; });
    const pr = parent ? parentOfContainer(parent) : { x: 0, y: 0 };
    const size = makeWidget(type, 'x').size;
    const id = newWidgetId((x) => !!findWidget(doc, x));
    void uiEdit('添加 ' + type, [{ op: 'create', type, id, parent, pos: [Math.round(ref.x - pr.x - size[0] / 2), Math.round(ref.y - pr.y - size[1] / 2)] } as UiEditOp]).then((r) => { if (r) setUi({ sel: [id] }); });
  };
  const parentOfContainer = (id: string) => {
    const r = rects.get(id)!;
    const w = findWidget(curDoc()!, id)!.widget;
    if (w.type === 'List') return { x: r.x, y: r.y };
    const pad = (w.padding as Vec4) ?? [0, 0, 0, 0];
    return { x: r.x + pad[0], y: r.y + pad[1] };
  };

  const onContext = (e: React.MouseEvent) => {
    const [px, py] = local(e);
    const id = hit(px, py);
    e.preventDefault();
    if(!id){
      if(doc && getUi().clipboard.length)openMenu(e,[{label:tx('粘贴到画布'),hint:'Ctrl+V',onClick:()=>{setUi({sel:[]});void paste();}}]);
      return;
    }
    if(!getUi().sel.includes(id))setUi({sel:[id]});
    const layers = hits(px, py);
    openMenu(e, [
      ...(layers.length > 1 ? [...layers.map(w => ({
        label: tx('选中 ·') + ' ' + (w.name || w.id), onClick: () => setUi({ sel: [w.id] }),
      })), 'sep' as const] : []),
      { label: tx('复制文本'), hint: 'Ctrl+C', onClick: () => copySel() },
      ...(getUi().clipboard.length?[{ label: tx('粘贴'), hint: 'Ctrl+V', onClick: () => void paste() }]:[]),
      { label: tx('创建副本'), hint: 'Ctrl+D', onClick: () => void duplicateSel() },
      'sep',
      { label: tx('移到最上层'), onClick: () => void reorder(1e6) },
      { label: tx('移到最下层'), onClick: () => void reorder(0) },
      'sep',
      { label: tx('删除'), hint: 'Delete', danger: true, onClick: () => void deleteSel() },
    ]);
  };

  const P2 = { x: fx, y: fy, w: devW * zoom, h: devH * zoom };
  useEffect(() => {
    if (!backdrop) return;
    const previous = getMain().gameView;
    setMain({gameView:true});
    return () => setMain({gameView:previous});
  }, [backdrop]);
  useLayoutEffect(() => {
    const viewport = host.current?.closest('.center')?.querySelector<HTMLElement>('.viewport');
    if (!backdrop || !viewport || !host.current) return;
    const top = host.current.offsetTop + fy;
    // Keep the GPU buffer at fit size even at high magnification.
    Object.assign(viewport.style, {position:'absolute', left:fx+'px', top:top+'px',
      width:devW*nav.fit+'px', height:devH*nav.fit+'px', transformOrigin:'0 0', transform:'scale('+zoom/nav.fit+')'});
    viewport.classList.add('ui-backdrop');
    A.viewport()?.poke();
    return () => {
      viewport.classList.remove('ui-backdrop');
      for (const prop of ['position','left','top','width','height','transform','transform-origin']) viewport.style.removeProperty(prop);
      A.viewport()?.poke();
    };
  }, [backdrop, fx, fy, devW, devH, nav.fit, zoom, box.h]);
  const safeR = m ? toScreen({ x: 0, y: 0, w: m.width, h: m.height }) : null;
  return (
    <div className={'ui-stage' + (backdrop ? ' live' : '')}>
      <UiStageBar nav={nav} />
      <div className="ui-host" ref={host} tabIndex={0} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onLostPointerCapture={nav.end} onContextMenu={onContext}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-aige-ui-widget')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }} onDrop={onDrop}>
        <div className="ui-frame" style={{ left: P2.x, top: P2.y, width: P2.w, height: P2.h }} />
        <div className="ui-game" ref={game} style={{ left: P2.x, top: P2.y, width: devW, height: devH, transform: 'scale(' + zoom + ')' }} data-tick={tick} />
        {guides && safeR && <div className="ui-safe" style={{ left: safeR.x, top: safeR.y, width: safeR.w, height: safeR.h }} title={tx('界面根区域（去掉安全区和 safePadding）')} />}
        {!doc && <div className="ui-empty-hint">{screens.length ? tx('在上方选择一个界面') : tx('还没有游戏界面：点「+ 新建界面」，或者在已连接山雀的 Agent 中说「帮我做一个血条和金币的 HUD」')}</div>}
        {doc && sel.map((id) => {
          const r = rects.get(id);
          if (!r) return null;
          const s = toScreen(r);
          const w = findWidget(doc, id)?.widget;
          const single = sel.length === 1;
          return (
            <div key={id} className="ui-sel" style={{ left: s.x, top: s.y, width: s.w, height: s.h }}>
              <span className="ui-sel-tag" data-move-selection="1" title={tx('拖动选中控件')} style={{ pointerEvents: "auto", cursor: "move" }}>{w?.name || id} · {w?.type}</span>
              {single && HANDLES.map((h) => <div key={h} className={'ui-handle ' + h} data-handle={h} />)}
              {single && guides && w && <AnchorLine w={w} parent={toScreen(parentOf(id).rect)} self={s} />}
            </div>
          );
        })}
        {snap.x.map((x, i) => { const s = toScreen({ x, y: 0, w: 0, h: m?.height ?? 0 }); return <div key={'x' + i} className="ui-snap v" style={{ left: s.x, top: s.y, height: s.h }} />; })}
        {snap.y.map((y, i) => { const s = toScreen({ x: 0, y, w: m?.width ?? 0, h: 0 }); return <div key={'y' + i} className="ui-snap h" style={{ left: s.x, top: s.y, width: s.w }} />; })}
        {marquee && <div className="ui-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        <div className="ui-help">{tx('左键选择 · 拖动移动 · 手柄缩放（Alt 不吸附）· Ctrl/Shift 多选 · 方向键微调（Shift ×10）· Ctrl+C / V / D · Delete 删除 · 把左侧控件拖进来')}</div>
      </div>
    </div>
  );
}

/** 锚点参考：父容器上的锚点位置（小菱形）和到控件的连线；拉伸方向画成父容器边线 */
function AnchorLine({ w, parent, self }: { w: UiWidget; parent: UiRect; self: UiRect }) {
  const [ax, ay] = anchorAxes(w.anchor);
  const pt = (mode: string, a: number, len: number) => (mode === 'start' ? a : mode === 'center' ? a + len / 2 : mode === 'end' ? a + len : a + len / 2);
  const px = pt(ax, parent.x, parent.w) - self.x, py = pt(ay, parent.y, parent.h) - self.y;
  const sx = pt(ax, 0, self.w), sy = pt(ay, 0, self.h);
  const len = Math.hypot(px - sx, py - sy), ang = Math.atan2(py - sy, px - sx);
  return <>
    <div className="ui-anchor-pt" style={{ left: px - 5, top: py - 5 }} />
    {len > 2 && <div className="ui-anchor-ln" style={{ left: sx, top: sy, width: len, transform: 'rotate(' + ang + 'rad)' }} />}
  </>;
}

function snapAxis(vals: number[], lines: number[], tol: number): { delta: number; line: number } | null {
  let best: { delta: number; line: number } | null = null;
  for (const v of vals) {
    if (Number.isNaN(v)) continue;
    for (const l of lines) { const d = l - v; if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, line: l }; }
  }
  return best;
}

function UiStageBar({nav}: {nav: ReturnType<typeof useUiNavigation>}) {
  const tx = useText();
  const backdrop = useUi(s => s.sceneBackdrop);
  const screens = useUi((s) => s.screens);
  const open = useUi((s) => s.open);
  const preset = useUi((s) => s.preset);
  const guides = useUi((s) => s.guides);
  const doc = useUi((s) => s.doc);
  return (
    <div className="ui-bar">
      <select value={open ?? ''} onChange={(e) => { if (e.target.value) void openScreen(e.target.value); }} title={tx('当前界面')}>
        {!open && <option value="">{tx('（选择界面）')}</option>}
        {screens.map((s) => <option key={s.name} value={s.name}>{s.name}{s.error ? tx('（有问题）') : ''}</option>)}
      </select>
      <button onClick={() => void newScreen()}>{tx('+ 新建界面')}</button>
      <span className="muted">{tx('预览')}</span>
      <select value={preset} onChange={(e) => { localStorage.setItem('aige.ui.preset', e.target.value); setUi({ preset: e.target.value }); }} title={tx('预览分辨率')}>
        {Object.entries(UI_PRESETS).map(([k, p]) => <option key={k} value={k}>{tx.label(p.label)}</option>)}
      </select>
      <div className="ui-zoom" title={tx('滚轮缩放 · 中键或空格＋左键拖动画布')}>
        <button aria-label={tx('缩小画布')} disabled={nav.scale <= nav.min} onClick={()=>nav.change(.8)}>−</button>
        <button title={tx('恢复 100% 原始尺寸')} onClick={nav.actual}>{Math.round(nav.scale*100)}%</button>
        <button aria-label={tx('放大画布')} disabled={nav.scale >= nav.max} onClick={()=>nav.change(1.25)}>＋</button>
        <button title={tx('居中并适配窗口')} onClick={nav.reset}>{tx('适配')}</button>
      </div>
      <label className="check" title={tx('显示当前场景视口，回到场景模式可调整视角')}><input type="checkbox" checked={backdrop} onChange={() => {
        localStorage.setItem('aige.ui.sceneBackdrop', backdrop ? '0' : '1');
        setUi({sceneBackdrop:!backdrop});
      }} /> {tx('场景背景')}</label>
      <label className="check" title={tx('显示安全区和锚点参考线')}><input type="checkbox" checked={guides} onChange={() => setUi({ guides: !guides })} /> {tx('参考线')}</label>
      {doc && <span className="muted">{tx('参考分辨率')} {doc.ref[0]}×{doc.ref[1]} {tx('· 按')}{doc.scale === 'height' ? tx('按高') : doc.scale === 'width' ? tx('宽') : tx('适配')}{tx('缩放后缀')}{doc.visible ? '' : ' ' + tx('· 开局隐藏')}</span>}
    </div>
  );
}

// ---------------- 编辑操作 ----------------

function topSel(): string[] {
  const d = curDoc();
  const s = getUi().sel;
  if (!d) return [];
  return s.filter((id) => !s.some((o) => o !== id && (() => { let f = false; const w = findWidget(d, o)?.widget; if (w) walkWidgets(w.children ?? [], (c) => { if (c.id === id) f = true; }); return f; })()));
}

export async function deleteSel(): Promise<void> {
  const ids = topSel();
  if (!ids.length) return;
  const r = await uiEdit('删除控件 ' + ids.join('、'), ids.map((id) => ({ op: 'delete', id }) as UiEditOp));
  if (r) setUi({ sel: [] });
}

export function copySel(): void {
  const d = curDoc();
  if (!d) return;
  const list = topSel().map((id) => findWidget(d, id)?.widget).filter((x): x is UiWidget => !!x);
  setUi({ clipboard: JSON.parse(JSON.stringify(list)) });
  try { void navigator.clipboard?.writeText(JSON.stringify({ aigeUi: list })); } catch { /* 剪贴板不可用 */ }
  toast(translate('已复制') + ' ' + list.length + ' ' + translate('个控件'));
}

export async function paste(): Promise<void> {
  const d = curDoc();
  const clip = getUi().clipboard;
  if (!d || !clip.length) return;
  const taken = new Set<string>();
  walkWidgets(d.widgets, (w) => taken.add(w.id));
  const fresh = (w: UiWidget): UiWidget => { const id = newWidgetId((x) => taken.has(x)); taken.add(id); return { ...w, id, children: w.children?.map(fresh) }; };
  // 粘到当前选中的容器里；否则和原控件同级
  const target = getUi().sel.length === 1 ? findWidget(d, getUi().sel[0]!) : null;
  const parent = target && UI_CONTAINERS.has(target.widget.type) ? target.widget.id : target?.parent?.id ?? null;
  const ops: UiEditOp[] = [];
  const ids: string[] = [];
  for (const w of clip) {
    const c = fresh(w);
    c.pos = [c.pos[0] + 20, c.pos[1] + 20];
    ids.push(c.id);
    const { type, id, ...props } = c;
    ops.push({ op: 'create', type, id, parent, props } as UiEditOp);
  }
  const r = await uiEdit('粘贴 ' + ops.length + ' 个控件', ops);
  if (r) setUi({ sel: ids });
}

export async function duplicateSel(): Promise<void> {
  const ids = topSel();
  if (!ids.length) return;
  const ops = ids.map((id, i) => ({ op: 'duplicate', id, ref: 'd' + i }) as UiEditOp);
  const r = await uiEdit('创建副本 ' + ids.join('、'), ops);
  if (r) setUi({ sel: ids.map((_, i) => r.refs['d' + i]!).filter(Boolean) });
}

async function reorder(index: number): Promise<void> {
  const ids = topSel();
  if (ids.length) await uiEdit('调整层级', ids.map((id) => ({ op: 'move', id, index }) as UiEditOp));
}

async function nudge(dx: number, dy: number): Promise<void> {
  const ids = topSel();
  if (ids.length) await uiEdit('微调位置', ids.map((id) => ({ op: 'move', id, by: [dx, dy] }) as UiEditOp));
}

/** UI 模式的快捷键；处理了返回 true */
export function handleUiKey(e: KeyboardEvent): boolean {
  if (!uiModeActive()) return false;
  if (e.target instanceof HTMLInputElement && e.target.type === 'range') return false;
  const k = e.key.toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && k === 'c') { e.preventDefault(); copySel(); return true; }
  if (ctrl && k === 'v') { e.preventDefault(); void paste(); return true; }
  if (ctrl && k === 'd') { e.preventDefault(); void duplicateSel(); return true; }
  if (ctrl && k === 'a') { e.preventDefault(); const d = curDoc(); if (d) setUi({ sel: d.widgets.map((w) => w.id) }); return true; }
  if (ctrl) return false;
  if (k === 'delete' || k === 'backspace') { e.preventDefault(); void deleteSel(); return true; }
  if (k === 'escape') { setUi({ sel: [] }); return true; }
  const step = e.shiftKey ? 10 : 1;
  if (k === 'arrowleft') { e.preventDefault(); void nudge(-step, 0); return true; }
  if (k === 'arrowright') { e.preventDefault(); void nudge(step, 0); return true; }
  if (k === 'arrowup') { e.preventDefault(); void nudge(0, -step); return true; }
  if (k === 'arrowdown') { e.preventDefault(); void nudge(0, step); return true; }
  return ['q', 'w', 'e', 'r', 'f', 'g', 'h'].includes(k);
}

// ---------------- 左侧：控件面板 + 层级树 ----------------

const TYPE_LABEL: Record<UiWidgetType, string> = { Panel: '面板', Text: '文字', Image: '图片', Button: '按钮', ProgressBar: '进度条', ActionBar: '动作栏', List: '列表', Cards: '选择卡片', Dialog: '对话框' };
const TYPE_ICON: Record<UiWidgetType, string> = { Panel: '▭', Text: 'T', Image: '🖼', Button: '⏺', ProgressBar: '▬', ActionBar: '▦', List: '☰', Cards: '🂠', Dialog: '💬' };

export function UiLeft() {
  const tx = useText();
  return (
    <div className="panel ui-left">
      <div className="panel-title">{tx('控件（拖到画布上）')}</div>
      <div className="ui-palette">
        {UI_WIDGET_TYPES.map((t) => (
          <div key={t} className="ui-pal" draggable title={tx('拖到画布上添加') + tx.label(TYPE_LABEL[t]) + tx('；双击添加到选中的容器')}
            onDragStart={(e) => { e.dataTransfer.setData('application/x-aige-ui-widget', t); e.dataTransfer.effectAllowed = 'copy'; }}
            onDoubleClick={() => void addWidget(t)}>
            <span className="icon">{TYPE_ICON[t]}</span>{tx.label(TYPE_LABEL[t])}
          </div>
        ))}
      </div>
      <UiTree />
    </div>
  );
}

async function addWidget(type: UiWidgetType): Promise<void> {
  const d = curDoc();
  if (!d) { toast(translate('先新建或打开一个界面')); return; }
  const s = getUi().sel;
  const t = s.length === 1 ? findWidget(d, s[0]!) : null;
  const parent = t && UI_CONTAINERS.has(t.widget.type) ? t.widget.id : null;
  const id = newWidgetId((x) => !!findWidget(d, x));
  const r = await uiEdit('添加 ' + type, [{ op: 'create', type, id, parent, anchor: parent ? 'top-left' : 'center', pos: parent ? [0, 0] : [0, 0] } as UiEditOp]);
  if (r) setUi({ sel: [id] });
}

function UiTree() {
  const tx = useText();
  const doc = useUi((s) => s.preview ?? s.doc);
  const sel = useUi((s) => s.sel);
  const screens = useUi((s) => s.screens);
  const open = useUi((s) => s.open);
  const [over, setOver] = useState<{ id: string; where: 'in' | 'before' | 'after' } | null>(null);
  const rows: { w: UiWidget; depth: number; parent: UiWidget | null }[] = [];
  const [collapsed, setCollapsed] = useState(new Set<string>());
  useEffect(() => setCollapsed(new Set()), [open]);
  useEffect(() => {
    const d = curDoc();
    if (!d) return;
    setCollapsed(prev => {
      if (!prev.size) return prev;
      const next = new Set(prev);
      for (const id of sel) {
        let p = findWidget(d, id)?.parent;
        while (p) {
          next.delete(p.id);
          p = findWidget(d, p.id)?.parent;
        }
      }
      return next.size === prev.size ? prev : next;
    });
  }, [sel, open]);
  const visit = (list: UiWidget[], parent: UiWidget | null, depth: number) => {
    for (const w of list) {
      rows.push({ w, parent, depth });
      if (w.children && !collapsed.has(w.id)) visit(w.children, w, depth + 1);
    }
  };
  if (doc) visit(doc.widgets, null, 0);
  const click = (id: string, e: React.MouseEvent) => {
    const cur = getUi().sel;
    if (e.ctrlKey || e.metaKey) setUi({ sel: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
    else if (e.shiftKey && cur.length) {
      const ids = rows.map((r) => r.w.id);
      const a = ids.indexOf(cur[cur.length - 1]!), b = ids.indexOf(id);
      setUi({ sel: ids.slice(Math.min(a, b), Math.max(a, b) + 1) });
    } else setUi({ sel: [id] });
  };
  const drop = (target: UiWidget, parent: UiWidget | null, where: 'in' | 'before' | 'after', e: React.DragEvent) => {
    e.preventDefault();
    setOver(null);
    const id = e.dataTransfer.getData('application/x-aige-ui-node');
    const type = e.dataTransfer.getData('application/x-aige-ui-widget') as UiWidgetType;
    const d = curDoc();
    if (!d) return;
    const intoParent = where === 'in' ? target.id : parent?.id ?? null;
    const siblings = where === 'in' ? target.children ?? [] : parent ? parent.children ?? [] : d.widgets;
    let index = where === 'in' ? siblings.length : siblings.findIndex((s) => s.id === target.id) + (where === 'after' ? 1 : 0);
    if (type) { const nid = newWidgetId((x) => !!findWidget(d, x)); void uiEdit('添加 ' + type, [{ op: 'create', type, id: nid, parent: intoParent, index } as UiEditOp]).then((r) => { if (r) setUi({ sel: [nid] }); }); return; }
    if (!id || id === target.id) return;
    const f = findWidget(d, id);
    if (f && f.list === siblings && f.index < index) index--;
    void uiEdit('移动控件 ' + id, [{ op: 'reparent', id, parent: intoParent, index }]);
  };
  return (
    <div className="ui-tree">
      <div className="panel-title"><span>{tx('层级 ·')} {open ?? '—'}</span><button className="mini" title={tx('新建界面')} onClick={() => void newScreen()}>{tx('+ 界面')}</button></div>
      <div className="list">
        {!doc && <div className="empty">{screens.length ? tx('选择一个界面') : tx('还没有界面')}</div>}
        {doc && !rows.length && <div className="empty">{tx('界面是空的：把上面的控件拖到画布上')}</div>}
        {rows.map(({ w, depth, parent }) => (
          <div key={w.id} className={'row' + (sel.includes(w.id) ? ' sel' : '') + (over?.id === w.id ? ' drop-' + over.where : '') + (w.visible === false ? ' is-hidden' : '')} title={w.name || w.id} style={{ paddingLeft: 3 + depth * 9 }}
            draggable onDragStart={(e) => { e.dataTransfer.setData('application/x-aige-ui-node', w.id); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { e.preventDefault(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); const fy = (e.clientY - r.top) / r.height; setOver({ id: w.id, where: UI_CONTAINERS.has(w.type) && fy > 0.25 && fy < 0.75 ? 'in' : fy < 0.5 ? 'before' : 'after' }); }}
            onDragLeave={() => setOver(null)} onDrop={(e) => drop(w, parent, over?.where ?? 'after', e)}
            onClick={(e) => click(w.id, e)}
            onDoubleClick={async () => { const n = await ask({ title: tx('控件名称'), input: w.name ?? '', okLabel: tx('确定') }); if (n !== null) void uiEdit('重命名控件', [{ op: 'update', id: w.id, set: { name: n } }]); }}>
            {w.children?.length ? <button type="button" aria-expanded={!collapsed.has(w.id)}
              title={collapsed.has(w.id) ? tx('展开组合') : tx('折叠组合')}
              style={{ width: 16, padding: 0, color: 'inherit', background: 'transparent', border: 0 }}
              onDoubleClick={e => e.stopPropagation()} onClick={e => {
                e.stopPropagation();
                const next = new Set(collapsed);
                if (!next.delete(w.id)) next.add(w.id);
                setCollapsed(next);
              }}>{collapsed.has(w.id) ? '▸' : '▾'}</button> : <span style={{ width: 16 }} />}
            <span className="icon">{TYPE_ICON[w.type]}</span>
            <span className="name">{w.name || w.id}{w.name ? <span className="muted mono"> {w.id}</span> : null}</span>
            <span className={'eye' + (w.visible === false ? '' : ' all')} title={tx('可见（编辑器预览）')} onClick={(e) => { e.stopPropagation(); void uiEdit((w.visible === false ? '显示' : '隐藏') + '控件 ' + w.id, [{ op: 'update', id: w.id, set: { visible: w.visible === false } }]); }}>{w.visible === false ? '◌' : '●'}</span>
          </div>
        ))}
        {doc && rows.length > 0 && <div className="ui-tree-root" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData('application/x-aige-ui-node'); if (id) void uiEdit('移动控件 ' + id, [{ op: 'reparent', id, parent: null }]); }}>{tx('拖到这里：移到最外层')}</div>}
      </div>
    </div>
  );
}

// ---------------- 右侧：属性面板（按 Schema 自动生成） ----------------

export function UiProps() {
  const tx = useText();
  const doc = useUi((s) => s.doc);
  const sel = useUi((s) => s.sel);
  useStore((s) => s.componentsVersion);
  if (!doc) return <div className="panel"><div className="panel-title">{tx('界面属性')}</div><div className="empty">{tx('没有打开的界面')}</div></div>;
  if (sel.length > 1) return <div className="panel"><div className="panel-title">{tx('界面属性')}</div><div className="empty">{tx('已选中')} {sel.length} {tx('个控件（可以一起拖动、删除、复制）')}</div></div>;
  const f = sel.length === 1 ? findWidget(doc, sel[0]!) : null;
  if (!f) return <ScreenProps doc={doc} />;
  return <WidgetProps key={f.widget.id} w={f.widget} parent={f.parent} />;
}

function ScreenProps({ doc }: { doc: UiDoc }) {
  const tx = useText();
  const set = (k: string, v: unknown) => void uiEdit('界面设置 ' + k, [{ op: 'screen', set: { [k]: v } }]);
  return (
    <div className="panel">
      <div className="panel-title">{tx('界面 ·')} {doc.name}</div>
      <div className="details">
        <div className="field"><label>{tx('文件')}</label><span className="mono muted sel-text">ui/{doc.name}.ui.json</span></div>
        <div className="field"><label>{tx('参考分辨率')}</label><Vec min={100} max={10000} value={doc.ref} n={2} onCommit={(v) => set('ref', v)} /></div>
        <div className="field"><label>{tx('缩放')}</label><select value={doc.scale} onChange={(e) => set('scale', e.target.value)}><option value="height">{tx('按高（横屏推荐）')}</option><option value="width">{tx('按宽（竖屏）')}</option><option value="fit">{tx('完整显示')}</option></select></div>
        <div className="field"><label>{tx('开局显示')}</label><input type="checkbox" checked={doc.visible} onChange={() => set('visible', !doc.visible)} /></div>
        <div className="field"><label>{tx('层级')}</label><NumberInput integer value={doc.layer} onCommit={(v) => set('layer', Math.round(v))} /></div>
        <div className="field"><label>{tx('安全边距')}</label><Vec value={doc.safePadding} n={4} onCommit={(v) => set('safePadding', v)} /></div>
        <div className="field"><label>{tx('变量')}</label><JsonInput value={doc.vars} onCommit={(v) => set('vars', v)} /></div>
        <div className="muted ui-note">{tx('脚本：ui.screen(\'')}{doc.name}{tx('\').set(\'变量\', 值) / show() / hide()；按钮点击用 events.read(\'aige.ui.click\') 读。')}</div>
      </div>
    </div>
  );
}

function WidgetProps({ w, parent }: { w: UiWidget; parent: UiWidget | null }) {
  const tx = useText();
  const up = (k: string, v: unknown) => void uiEdit('修改 ' + w.id + '.' + k, [{ op: 'update', id: w.id, set: { [k]: v } }]);
  const unset = (k: string) => void uiEdit('清除 ' + w.id + '.' + k, [{ op: 'update', id: w.id, unset: [k] }]);
  const inFlow = parent?.type === 'Panel' && !!parent.layout && parent.layout !== 'none';
  const [styleOpen, setStyleOpen] = useState(true);
  const [ax, ay] = anchorAxes(w.anchor);
  const typeFields = UI_TYPE_FIELDS[w.type];
  return (
    <div className="panel">
      <div className="panel-title">{tx.label(TYPE_LABEL[w.type])} · {w.type}</div>
      <div className="details">
        <div className="field"><label>ID</label><TextInput value={w.id} onCommit={(v) => up('id', v)} /></div>
        <div className="field"><label>{tx('名称')}</label><TextInput value={w.name ?? ''} onCommit={(v) => up('name', v || null)} /></div>
        <div className="comp">
          <div className="comp-title">{tx('布局')}{inFlow ? <span className="muted">{tx('（父容器')} {String(parent!.layout)} {tx('排布：位置由父容器决定）')}</span> : null}</div>
          <div className="field"><label>{tx('锚点')}</label><AnchorPicker value={w.anchor} onCommit={(a) => {
            // 换锚点时保持控件在屏幕上的位置不变：按当前矩形重新换算
            const r = rectNow(w.id);
            const p = parentRectNow(w.id);
            if (r && p) { const lay = rectToLayout(a, { x: r.x - p.x, y: r.y - p.y, w: r.w, h: r.h }, p.w, p.h); void uiEdit('锚点 ' + w.id + ' → ' + a, [{ op: 'update', id: w.id, set: { anchor: a, pos: lay.pos, size: lay.size, margin: lay.margin } }]); }
            else up('anchor', a);
          }} /></div>
          {(ax !== 'stretch' || ay !== 'stretch') && <div className="field"><label>{tx('偏移')}</label><Vec value={w.pos} n={2} onCommit={(v) => up('pos', v)} /></div>}
          {(ax !== 'stretch' || ay !== 'stretch') && <div className="field"><label>{tx('尺寸')}</label><Vec value={w.size} n={2} onCommit={(v) => up('size', v)} /></div>}
          {(ax === 'stretch' || ay === 'stretch') && <div className="field" title={tx('左、上、右、下')}><label>{tx('拉伸边距')}</label><Vec value={w.margin ?? [0, 0, 0, 0]} n={4} onCommit={(v) => up('margin', v)} /></div>}
          <div className="field"><label>{tx('可见')}</label><input type="checkbox" checked={w.visible !== false} onChange={() => up('visible', w.visible === false)} /></div>
          <div className="field"><label>{tx('透明度')}</label><NumberInput min={0} max={1} value={Number(w.opacity ?? 1)} onCommit={(v) => up('opacity', Math.max(0, Math.min(1, v)))} /></div>
        </div>
        <div className="comp">
          <div className="comp-title">{tx('关键帧动画')}</div>
          <MotionPanel id={w.id} ui={true} motion={w.motion} save={m => up('motion',m)}
            remove={() => unset('motion')} preview={k => canvasView?.previewMotion(w.id,k)} />
        </div>
        {typeFields.length > 0 && <div className="comp">
          <div className="comp-title">{tx.label(TYPE_LABEL[w.type])}</div>
          {typeFields.map((f) => <UiField key={f.key} f={f} value={w[f.key]} onCommit={(v) => up(f.key, v)} />)}
        </div>}
        <div className="comp">
          <div className="comp-title" onClick={() => setStyleOpen(!styleOpen)}>{styleOpen ? '▾' : '▸'} {tx('样式')}</div>
          {styleOpen && UI_STYLE_FIELDS.map((f) => {
            const v = (w.style as Record<string, unknown> | undefined)?.[f.key];
            return <UiField key={f.key} f={f} value={v ?? f.default} dim={v === undefined} onCommit={(nv) => up('style.' + f.key, nv)} onReset={v !== undefined ? () => unset('style.' + f.key) : undefined} />;
          })}
        </div>
        <BindingsBox w={w} />
      </div>
    </div>
  );
}

/** 画布当前的 ScreenView（属性面板换锚点时按当前矩形换算） */
let canvasView: ScreenView | null = null;
const rectNow = (id: string): UiRect | null => canvasView?.rects.get(id) ?? null;
function parentRectNow(id: string): UiRect | null {
  const d = curDoc();
  if (!d || !canvasView) return null;
  const f = findWidget(d, id);
  if (!f?.parent) { const m = canvasView.metrics; return m ? { x: 0, y: 0, w: m.width, h: m.height } : null; }
  const r = canvasView.rects.get(f.parent.id);
  if (!r) return null;
  if (f.parent.type === 'List') { const s = (f.parent.itemSize as [number, number]) ?? [200, 40]; return { x: r.x, y: r.y, w: s[0], h: s[1] }; }
  const pad = (f.parent.padding as Vec4) ?? [0, 0, 0, 0];
  return { x: r.x + pad[0], y: r.y + pad[1], w: r.w - pad[0] - pad[2], h: r.h - pad[1] - pad[3] };
}

function UiField({ f, value, onCommit, dim, onReset }: { f: UiFieldDef; value: unknown; onCommit: (v: unknown) => void; dim?: boolean; onReset?: () => void }) {
  const tx = useText();
  let input: React.ReactNode;
  switch (f.kind) {
    case 'string': input = <TextInput value={String(value ?? '')} onCommit={onCommit} />; break;
    case 'text': input = <TextArea value={String(value ?? '')} onCommit={onCommit} />; break;
    case 'number': case 'int': input = <NumberInput integer={f.kind==='int'} min={f.min} max={f.max} value={Number(value ?? f.default)} onCommit={(v) => onCommit(f.kind === 'int' ? Math.round(v) : v)} />; break;
    case 'bool': input = <input type="checkbox" checked={!!value} onChange={() => onCommit(!value)} />; break;
    case 'enum': input = <select value={String(value)} onChange={(e) => onCommit(e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>; break;
    case 'color': input = <span className="color ui-color"><ColorInput value={String(value || '#000000').slice(0, 7)} onCommit={(v) => onCommit(v + (String(value ?? '').length === 9 ? String(value).slice(7) : ''))} /><TextInput value={String(value ?? '')} onCommit={onCommit} placeholder="#RRGGBBAA" /></span>; break;
    case 'asset': input = <AssetPicker kind="texture" value={(value as string | null) ?? null} onCommit={onCommit} />; break;
    case 'vec2': input = <Vec value={(value as number[]) ?? [0, 0]} n={2} onCommit={onCommit} />; break;
    case 'vec4': input = <Vec value={(value as number[]) ?? [0, 0, 0, 0]} n={4} onCommit={onCommit} />; break;
    case 'strings': input = <TextInput value={((value as string[]) ?? []).join('、')} onCommit={(v) => onCommit(v.split(/[、,，]/).map((s) => s.trim()).filter(Boolean))} placeholder={tx('用 、 分隔')} />; break;
    case 'json': input = <JsonInput value={value} onCommit={onCommit} />; break;
  }
  return <div className={'field' + (dim ? ' dim' : '')} title={f.help && tx.label(f.help)}><label>{tx.label(f.label)}{onReset && <span className="reset" title={tx('恢复默认')} onClick={onReset}> ↺</span>}</label>{input}</div>;
}

function Vec({ value, n, onCommit, min, max }: { min?: number; max?: number; value: number[]; n: number; onCommit: (v: number[]) => void }) {
  const tx = useText();
  const labels = n === 2 ? ['X', 'Y'] : [tx('左'), tx('上'), tx('右'), tx('下')];
  return <div className="vec3" style={{ gridTemplateColumns: 'repeat(' + n + ', 1fr)' }}>{Array.from({ length: n }, (_, i) => <NumberInput key={i} min={min} max={max} value={value[i] ?? 0} axis={n === 2 ? labels[i] : undefined} onCommit={(x) => { const c = [...value]; c[i] = x; onCommit(c); }} />)}</div>;
}

function TextArea({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  return <textarea className="ui-textarea" rows={Math.min(4, Math.max(1, t.split('\n').length))} value={t} onChange={(e) => setT(e.target.value)} onBlur={() => { if (t !== value) onCommit(t); }} />;
}

function JsonInput({ value, onCommit }: { value: unknown; onCommit: (v: unknown) => void }) {
  const text = JSON.stringify(value ?? null);
  const [t, setT] = useState(text);
  const [bad, setBad] = useState(false);
  useEffect(() => { setT(text); setBad(false); }, [text]);
  return <textarea className={'ui-textarea mono' + (bad ? ' bad' : '')} rows={2} value={t} onChange={(e) => setT(e.target.value)} onBlur={() => { if (t === text) return; try { onCommit(JSON.parse(t)); setBad(false); } catch { setBad(true); toast(translate('不是合法的 JSON')); } }} />;
}

/** 锚点：3×3 点 + 横向拉伸（行）+ 竖向拉伸（列）+ 全拉伸 */
export function AnchorPicker({ value, onCommit }: { value: UiAnchor; onCommit: (a: UiAnchor) => void }) {
  const [ax, ay] = anchorAxes(value);
  const cols = ['start', 'center', 'end', 'stretch'] as const;
  const rows = ['start', 'center', 'end', 'stretch'] as const;
  const name = (x: string, y: string) => anchorFromAxes(x as never, y as never);
  return (
    <div className="anchor-grid" title={value}>
      {rows.map((y) => cols.map((x) => {
        const a = name(x, y);
        const on = ax === x && ay === y;
        const stretch = x === 'stretch' || y === 'stretch';
        return <button key={x + y} className={'anchor-cell' + (on ? ' on' : '') + (stretch ? ' st' : '')} title={a} data-anchor={a} onClick={() => onCommit(a)}>
          <i style={{ left: x === 'start' ? 2 : x === 'center' ? 7 : x === 'end' ? 12 : 2, top: y === 'start' ? 2 : y === 'center' ? 7 : y === 'end' ? 12 : 2, width: x === 'stretch' ? 14 : 4, height: y === 'stretch' ? 14 : 4 }} />
        </button>;
      }))}
      <span className="muted mono anchor-name">{value}</span>
    </div>
  );
}

/** 绑定：每个可绑定属性一行；来源可选 变量 / 实体字段 / 标签字段 / 列表项 / 手写 */
function BindingsBox({ w }: { w: UiWidget }) {
  const tx = useText();
  const keys = bindableKeys(w.type);
  const [open, setOpen] = useState(true);
  const bound = Object.keys(w.bind ?? {});
  return (
    <div className="comp">
      <div className="comp-title" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {tx('数据绑定')}{bound.length ? <span className="muted">（{bound.length}）</span> : null}</div>
      {open && keys.map((k) => <BindingRow key={k} w={w} prop={k} expr={w.bind?.[k] ?? ''} />)}
      {open && <div className="muted ui-note">{tx('绑定后运行时每帧取值。文字也可以直接写')} {'{var:gold}'}、{'{entity:Player Health.current|int}'}。</div>}
    </div>
  );
}

function BindingRow({ w, prop, expr }: { w: UiWidget; prop: string; expr: string }) {
  const tx = useText();
  const sceneDoc = useStore((s) => s.doc);
  const kind = expr.startsWith('var:') ? 'var' : expr.startsWith('entity:') ? 'entity' : expr.startsWith('tag:') ? 'tag' : expr.startsWith('item:') || expr === 'index' ? 'item' : expr ? 'raw' : '';
  const commit = (v: string) => void uiEdit((v ? '绑定 ' : '取消绑定 ') + w.id + '.' + prop, [{ op: 'update', id: w.id, ...(v ? { set: { ['bind.' + prop]: v } } : { unset: ['bind.' + prop] }) } as UiEditOp]);
  const m = /^(entity|tag):(.*)\s+([A-Za-z_]\w*)\.(\S+)$/.exec(expr);
  const target = m?.[2]?.trim() ?? '', comp = m?.[3] ?? '', field = m?.[4] ?? '';
  const entities = useMemo(() => (sceneDoc?.entities ?? []).filter((e) => Object.keys(e.components).length > 1), [sceneDoc]);
  const tags = useMemo(() => [...new Set((sceneDoc?.entities ?? []).flatMap((e) => e.tags ?? []))].sort(), [sceneDoc]);
  const ent = kind === 'entity' ? sceneDoc?.entities.find((e) => e.name === target || e.id === target) : kind === 'tag' ? sceneDoc?.entities.find((e) => (e.tags ?? []).includes(target)) : undefined;
  const comps = ent ? Object.keys(ent.components) : listComponentDefs().map((d) => d.name);
  const def = comp ? getComponentDef(comp) : undefined;
  const fields = def ? def.order.filter((f) => ['number', 'int', 'string', 'bool', 'boolean', 'enum', 'color'].includes(String((def.fields[f] as { kind?: string }).kind ?? 'number'))) : [];
  const build = (k: string, t: string, c: string, f: string) => (t && c && f ? k + ':' + t + ' ' + c + '.' + f : '');
  return (
    <div className="field binding" title={expr}>
      <label>{prop}</label>
      <div className="bind-edit">
        <select value={kind} onChange={(e) => {
          const k = e.target.value;
          if (!k) commit('');
          else if (k === 'var') commit('var:' + prop.replace(/^style\./, ''));
          else if (k === 'entity') { const e0 = entities.find((x) => x.components.Health) ?? entities[0]; const c0 = e0 ? Object.keys(e0.components).find((c) => c !== 'Transform') : undefined; const d0 = c0 ? getComponentDef(c0) : undefined; if (e0 && c0 && d0?.order[0]) commit(build('entity', e0.name, c0, d0.order[0])); else toast(tx('场景里没有可绑定的实体')); }
          else if (k === 'tag') { if (tags[0]) commit('tag:' + tags[0] + ' Health.current'); else toast(tx('场景里没有带标签的实体')); }
          else if (k === 'item') commit('item:' + prop);
        }}>
          <option value="">{tx('（不绑定）')}</option><option value="var">{tx('变量')}</option><option value="entity">{tx('实体字段')}</option><option value="tag">{tx('标签字段')}</option><option value="item">{tx('列表项')}</option>
          {kind === 'raw' && <option value="raw">{tx('表达式')}</option>}
        </select>
        {kind === 'var' && <TextInput value={expr.slice(4)} onCommit={(v) => commit(v ? 'var:' + v : '')} placeholder={tx('变量名')} />}
        {kind === 'item' && <TextInput value={expr === 'index' ? 'index' : expr.slice(5)} onCommit={(v) => commit(v === 'index' ? 'index' : v ? 'item:' + v : '')} placeholder={tx('字段')} />}
        {(kind === 'entity' || kind === 'tag') && <>
          <select value={target} onChange={(e) => commit(build(kind, e.target.value, comp, field))}>
            {kind === 'entity' ? entities.map((e) => <option key={e.id} value={e.name}>{e.name}</option>) : tags.map((t) => <option key={t} value={t}>{t}</option>)}
            {target && !(kind === 'entity' ? entities.some((e) => e.name === target || e.id === target) : tags.includes(target)) && <option value={target}>{target}{tx('（场景里没有）')}</option>}
          </select>
          <select value={comp} onChange={(e) => { const d = getComponentDef(e.target.value); commit(build(kind, target, e.target.value, d?.order[0] ?? field)); }}>
            {comps.filter((c) => c !== 'Transform').map((c) => <option key={c} value={c}>{c}</option>)}
            {comp && !comps.includes(comp) && <option value={comp}>{comp}</option>}
          </select>
          <select value={field.split('|')[0]} onChange={(e) => commit(build(kind, target, comp, e.target.value))}>
            {fields.map((f) => <option key={f} value={f}>{f}</option>)}
            {field && !fields.includes(field.split('|')[0]!) && <option value={field.split('|')[0]}>{field}</option>}
          </select>
        </>}
        {kind === 'raw' && <TextInput value={expr} onCommit={commit} />}
      </div>
    </div>
  );
}

// ---------------- editor_view(ui=...) 和截图 ----------------

export async function uiView(p: { screen?: string; preset?: string; select?: string[]; guides?: boolean; mode?: 'ui' | 'scene' }): Promise<{ mode: string; screen: string | null; preset: string; selection: string[] }> {
  if (p.mode === 'scene') { setUi({ mode: 'scene' }); return { mode: 'scene', screen: getUi().open, preset: getUi().preset, selection: [] }; }
  setMode('ui');
  if (p.preset && UI_PRESETS[p.preset]) { localStorage.setItem('aige.ui.preset', p.preset); setUi({ preset: p.preset }); }
  if (typeof p.guides === 'boolean') setUi({ guides: p.guides });
  await refreshScreens(!p.screen);
  if (p.screen) await openScreen(p.screen.replace(/^ui\//, '').replace(/\.ui\.json$/, ''));
  if (p.select) setUi({ sel: p.select });
  return { mode: 'ui', screen: getUi().open, preset: getUi().preset, selection: getUi().sel };
}

/** UI 画布截图：界面按预览分辨率画到画布上（含选中框和安全区参考线） */
export function uiScreenshot(maxSize = 1280): { dataUrl: string; width: number; height: number; view: string } {
  const host = document.querySelector('.ui-host') as HTMLElement | null;
  const game = document.querySelector('.ui-game') as HTMLElement | null;
  const P = UI_PRESETS[getUi().preset] ?? UI_PRESETS['16:9']!;
  const [W, H] = P.size;
  const kk = Math.min(1, maxSize / Math.max(W, H));
  const c = document.createElement('canvas');
  c.width = Math.round(W * kk); c.height = Math.round(H * kk);
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, c.height);
  g.addColorStop(0, '#3b4656'); g.addColorStop(1, '#1d222b');
  ctx.fillStyle = g; ctx.fillRect(0, 0, c.width, c.height);
  const viewport = A.viewport();
  if (getUi().sceneBackdrop && viewport) {
    viewport.screenshot(maxSize);
    ctx.drawImage(viewport.canvas,0,0,c.width,c.height);
  }
  if (host && game) {
    const fr = game.getBoundingClientRect();
    const scale = c.width / fr.width;
    paintDom(ctx, game, { scale, originX: fr.left, originY: fr.top });
    // 参考线和选中框（编辑器叠加层）
    for (const el of host.querySelectorAll('.ui-safe, .ui-sel')) {
      const r = el.getBoundingClientRect();
      ctx.save();
      ctx.strokeStyle = el.classList.contains('ui-sel') ? '#4c8dff' : 'rgba(255,209,102,.7)';
      ctx.setLineDash(el.classList.contains('ui-sel') ? [] : [6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeRect((r.left - fr.left) * scale, (r.top - fr.top) * scale, r.width * scale, r.height * scale);
      ctx.restore();
    }
  }
  return { dataUrl: c.toDataURL('image/png'), width: c.width, height: c.height, view: 'ui:' + (getUi().open ?? '') + '@' + getUi().preset };
}

/** 画布的当前布局（测试用 window.__aige.ui） */
export function uiDebug() {
  const v = document.querySelector('.ui-game .aui-screen');
  return { ...getUi(), screenEl: !!v };
}